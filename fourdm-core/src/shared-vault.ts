import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PoolClient } from "pg";
import { corePool, coreTx, schemaSql } from "./brand-record";
import type { Q } from "./db";
import { maskHint, type Secret } from "./vault";

/**
 * The one vault (step 0.6): every app's stored keys, sealed under one key, filed by brand in the Brand Record.
 *
 *  DWF_KMS_KEY — the one key-encryption key (base64, 32 bytes). From the environment, or the file
 *                ~/.config/fourdm/dwf-kms.key (mode 600, created on first use). Lose it and the shared copies
 *                cannot be read; the apps' own vaults are not touched by any of this.
 *  A data key per brand, stored only wrapped by that key; each stored key is sealed under its brand's data key.
 *
 * An app copies its keys in (it decrypts them with its own vault, in its own process). The app's own rows stay.
 * Sign-in tokens that refresh themselves (OAuth connections) are not copied: a copy would go stale.
 * No value is ever logged or returned by the copy or the list.
 */

function seal(key: Buffer, plain: Buffer) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function open(key: Buffer, blob: string) {
  const b = Buffer.from(blob, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

export const kmsKeyFile = () => process.env.DWF_KMS_KEY_FILE || path.join(os.homedir(), ".config", "fourdm", "dwf-kms.key");
let kek: Buffer | null = null;
function getKek(): Buffer {
  if (kek) return kek;
  const env = process.env.DWF_KMS_KEY;
  if (env) {
    const k = Buffer.from(env, "base64");
    if (k.length !== 32) throw new Error("DWF_KMS_KEY must be 32 bytes, base64-encoded");
    return (kek = k);
  }
  const file = kmsKeyFile();
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // "wx": two apps starting at once cannot each write a different key.
    try { fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  if ((fs.statSync(file).mode & 0o077) !== 0) throw new Error(`${file} must be readable by your account only (mode 600)`);
  const k = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
  if (k.length !== 32) throw new Error(`${file} is corrupt (expected 32 bytes)`);
  return (kek = k);
}

async function activeDek(c: PoolClient, brandId: string) {
  const row = (await c.query(`select version, wrapped_dek from core.vault_keys where brand_id = $1 and active order by version desc limit 1`, [brandId])).rows[0] as { version: number; wrapped_dek: string } | undefined;
  if (row) return { version: row.version, key: open(getKek(), row.wrapped_dek) };
  const key = crypto.randomBytes(32);
  await c.query(`insert into core.vault_keys (brand_id, version, wrapped_dek) values ($1, 1, $2)`, [brandId, seal(getKek(), key)]);
  return { version: 1, key };
}
type Runner = { query: PoolClient["query"] };
async function readRow(c: Runner, brandId: string, kind: string) {
  const row = (await c.query(
    `select c.ciphertext, c.meta, c.source_app, k.wrapped_dek from core.credentials c join core.vault_keys k on k.brand_id = c.brand_id and k.version = c.key_version
      where c.brand_id = $1 and c.kind = $2`, [brandId, kind])).rows[0] as { ciphertext: string; meta: Record<string, unknown>; source_app: string; wrapped_dek: string } | undefined;
  if (!row) return null;
  return { secret: JSON.parse(open(open(getKek(), row.wrapped_dek), row.ciphertext).toString("utf8")) as Secret, meta: row.meta, sourceApp: row.source_app };
}

export type VaultCopyResult = {
  app: string;
  /** Stored keys found in this app for this agency. */
  found: number;
  /** Written to the shared vault and read back identical. */
  copied: number;
  /** Already there with the same value. */
  unchanged: number;
  /** The shared vault holds a newer value from another app; left as it is. */
  keptNewer: number;
  /** The app's brand is not in the Brand Record yet (copy the accounts first). */
  noBrand: number;
  /** The app could not decrypt its own row. */
  unreadable: number;
  kinds: Record<string, number>;
};

/**
 * Copy one agency's stored keys from an app into the shared vault. Safe to run again.
 * Each key written is read back and compared before the copy is committed; one mismatch undoes the whole copy.
 */
export async function copyVaultToCore(opts: {
  app: string; appAgencyId: string; actor: string;
  sysTx: <T>(fn: (q: Q) => Promise<T>) => Promise<T>;
  getCredential: (q: Q, tenantId: string, kind: string) => Promise<{ secret: Secret; meta: Record<string, unknown> } | null>;
}): Promise<VaultCopyResult> {
  const res: VaultCopyResult = { app: opts.app, found: 0, copied: 0, unchanged: 0, keptNewer: 0, noBrand: 0, unreadable: 0, kinds: {} };
  // 1. The app reads and decrypts its own rows, in its own process. Values stay in memory.
  const mine = await opts.sysTx(async (q) => {
    const rows = await q.q<{ tenant_id: string; kind: string; updated_at: string }>(
      `select c.tenant_id, c.kind, c.updated_at from credentials c join tenants t on t.id = c.tenant_id where t.agency_id = $1 order by c.updated_at`, [opts.appAgencyId]);
    const out: { tenantId: string; kind: string; updatedAt: string; secret: Secret; meta: Record<string, unknown> }[] = [];
    for (const r of rows) {
      res.found++;
      try {
        const c = await opts.getCredential(q, r.tenant_id, r.kind);
        if (c) out.push({ tenantId: r.tenant_id, kind: r.kind, updatedAt: new Date(r.updated_at).toISOString(), secret: c.secret, meta: c.meta ?? {} });
        else res.unreadable++;
      } catch { res.unreadable++; }
    }
    return out;
  });
  // 2. One transaction in the record: write, read back, compare.
  await coreTx(async (c) => {
    await c.query(schemaSql());
    for (const m of mine) {
      const brandId = (await c.query(`select brand_id from core.brand_links where app = $1 and app_tenant_id = $2::uuid`, [opts.app, m.tenantId])).rows[0]?.brand_id as string | undefined;
      if (!brandId) { res.noBrand++; continue; }
      const plain = JSON.stringify(m.secret);
      const had = (await c.query(`select source_app, source_updated_at from core.credentials where brand_id = $1 and kind = $2`, [brandId, m.kind])).rows[0] as { source_app: string; source_updated_at: Date } | undefined;
      if (had) {
        const cur = await readRow(c, brandId, m.kind);
        if (cur && JSON.stringify(cur.secret) === plain) { res.unchanged++; continue; }
        if (new Date(had.source_updated_at).getTime() > new Date(m.updatedAt).getTime()) { res.keptNewer++; continue; }
      }
      const dek = await activeDek(c, brandId);
      await c.query(
        `insert into core.credentials (brand_id, kind, ciphertext, key_version, meta, hint, source_app, source_updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (brand_id, kind) do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version, meta = excluded.meta,
           hint = excluded.hint, source_app = excluded.source_app, source_updated_at = excluded.source_updated_at, updated_at = now()`,
        [brandId, m.kind, seal(dek.key, Buffer.from(plain)), dek.version, JSON.stringify(m.meta), maskHint(m.secret), opts.app, m.updatedAt]);
      const back = await readRow(c, brandId, m.kind);
      if (!back || JSON.stringify(back.secret) !== plain) throw new Error(`A stored key (${m.kind}) did not read back the same from the shared vault; nothing was copied`);
      res.copied++;
      res.kinds[m.kind] = (res.kinds[m.kind] ?? 0) + 1;
    }
    await c.query(`insert into core.audit_log (app, actor, action, detail) values ($1,$2,'vault.copy',$3)`, [opts.app, opts.actor, JSON.stringify({ ...res, app: undefined })]);
  });
  return res;
}

export type SharedKeyRow = { brand: string; kind: string; hint: string | null; sourceApp: string; updatedAt: string };
/** What the shared vault holds for one agency: which brand, which kind, the last four characters, and where it came from. Never a value. */
export async function listSharedKeys(scope: { app: string; appAgencyId: string }): Promise<SharedKeyRow[]> {
  return coreTx(async (c) => {
    await c.query(schemaSql());
    return (await c.query(
      `select b.name as brand, c.kind, c.hint, c.source_app as "sourceApp", c.source_updated_at as "updatedAt"
         from core.credentials c join core.brands b on b.id = c.brand_id
        where b.agency_id = (select agency_id from core.agency_links where app = $1 and app_agency_id = $2::uuid)
        order by lower(b.name), c.kind`, [scope.app, scope.appAgencyId])).rows as SharedKeyRow[];
  });
}

/** Reading from the shared vault is off unless DWF_VAULT_READ=on: until then every app uses only the keys entered in it. */
export const sharedVaultRead = () => process.env.DWF_VAULT_READ === "on";

const misses = new Map<string, number>();
/** A brand's stored key from the shared vault, for the app tenant that belongs to that brand. Null when there is none. */
export async function getSharedCredential(app: string, appTenantId: string, kind: string): Promise<{ secret: Secret; meta: Record<string, unknown>; sourceApp: string } | null> {
  const k = `${app}|${appTenantId}|${kind}`;
  if ((misses.get(k) ?? 0) > Date.now()) return null;
  const pool = await corePool();
  const brandId = (await pool.query(`select brand_id from core.brand_links where app = $1 and app_tenant_id = $2::uuid`, [app, appTenantId]).catch(() => ({ rows: [] }))).rows[0]?.brand_id as string | undefined;
  const got = brandId ? await readRow(pool as unknown as Runner, brandId, kind) : null;
  if (!got) misses.set(k, Date.now() + 30_000);
  return got;
}
