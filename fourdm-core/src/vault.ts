import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Q } from "./db";

/**
 * Envelope-encrypted secrets vault.
 *  KEK (key-encryption key) — from <PREFIX>_KMS_KEY (base64, 32 bytes; in production this is
 *  fetched from the cloud KMS) or, locally, ./data/vault.key (mode 600, created on first use).
 *  DEK (data key) — one per tenant per version, stored only wrapped by the KEK.
 *  Secrets — AES-256-GCM under the tenant's active DEK. Plaintext never touches the database.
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

export type Secret = Record<string, string>;

export function maskHint(s: Secret) {
  const v = Object.values(s).find((x) => typeof x === "string" && x.length > 6) || "";
  return v ? `••••${v.slice(-4)}` : "••••";
}

export type VaultOptions = {
  /** Upper-case app prefix: <PREFIX>_KMS_KEY holds the key-encryption key. */
  envPrefix: string;
  /** The app's data folder; vault.key lives here when no key is given in the environment. */
  dataDir: string;
  /** This app's name in the Brand Record. Given, and with DWF_VAULT_READ=on, a key missing here is looked up in the shared vault. */
  app?: string;
};

/** The vault for one app: its own key-encryption key, its own data folder. */
export function createVault(opts: VaultOptions) {
  const envName = `${opts.envPrefix}_KMS_KEY`;
  let kek: Buffer | null = null;
  function getKek(): Buffer {
    if (kek) return kek;
    const env = process.env[envName];
    if (env) {
      const k = Buffer.from(env, "base64");
      if (k.length !== 32) throw new Error(`${envName} must be 32 bytes, base64-encoded`);
      return (kek = k);
    }
    const file = path.join(opts.dataDir, "vault.key");
    if (!fs.existsSync(file)) {
      fs.mkdirSync(opts.dataDir, { recursive: true });
      fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
    }
    const k = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
    if (k.length !== 32) throw new Error("data/vault.key is corrupt (expected 32 bytes)");
    return (kek = k);
  }

  async function activeDek(q: Q, tenantId: string): Promise<{ version: number; key: Buffer }> {
    const row = await q.one<{ version: number; wrapped_dek: string }>(
      `select version, wrapped_dek from vault_keys where tenant_id = $1 and active order by version desc limit 1`,
      [tenantId],
    );
    if (row) return { version: row.version, key: open(getKek(), row.wrapped_dek) };
    const key = crypto.randomBytes(32);
    await q.q(`insert into vault_keys (tenant_id, version, wrapped_dek) values ($1, 1, $2)`, [tenantId, seal(getKek(), key)]);
    return { version: 1, key };
  }

  async function dekVersion(q: Q, tenantId: string, version: number) {
    const row = await q.one<{ wrapped_dek: string }>(`select wrapped_dek from vault_keys where tenant_id = $1 and version = $2`, [
      tenantId,
      version,
    ]);
    if (!row) throw new Error(`vault key v${version} missing for tenant`);
    return open(getKek(), row.wrapped_dek);
  }

  /** Seal/open any JSON under the tenant's active data key (used for OAuth tokens). */
  async function sealForTenant(q: Q, tenantId: string, obj: unknown) {
    const dek = await activeDek(q, tenantId);
    return { ciphertext: seal(dek.key, Buffer.from(JSON.stringify(obj))), keyVersion: dek.version };
  }
  async function openForTenant<T = Record<string, string>>(q: Q, tenantId: string, ciphertext: string, keyVersion: number): Promise<T> {
    return JSON.parse(open(await dekVersion(q, tenantId, keyVersion), ciphertext).toString("utf8")) as T;
  }
  /** Agency-level secrets (OAuth app credentials) are sealed directly under the KEK. */
  const sealAgency = (obj: unknown) => seal(getKek(), Buffer.from(JSON.stringify(obj)));
  const openAgency = <T = Record<string, string>>(blob: string) => JSON.parse(open(getKek(), blob).toString("utf8")) as T;

  async function putCredential(q: Q, tenantId: string, kind: string, secret: Secret, meta: Record<string, unknown> = {}) {
    const dek = await activeDek(q, tenantId);
    const ct = seal(dek.key, Buffer.from(JSON.stringify(secret)));
    await q.q(
      `insert into credentials (tenant_id, kind, ciphertext, key_version, meta, hint, status, updated_at)
       values ($1,$2,$3,$4,$5,$6,'untested',now())
       on conflict (tenant_id, kind) do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version,
         meta = excluded.meta, hint = excluded.hint, status = 'untested', last_test_message = null, updated_at = now()`,
      [tenantId, kind, ct, dek.version, JSON.stringify(meta), maskHint(secret)],
    );
  }

  async function getCredential(q: Q, tenantId: string, kind: string): Promise<{ secret: Secret; meta: Record<string, unknown>; status: string } | null> {
    const row = await q.one<{ ciphertext: string; key_version: number; meta: Record<string, unknown>; status: string }>(
      `select ciphertext, key_version, meta, status from credentials where tenant_id = $1 and kind = $2`,
      [tenantId, kind],
    );
    if (!row) {
      if (!opts.app || process.env.DWF_VAULT_READ !== "on") return null;
      try {
        const { getSharedCredential } = await import("./shared-vault");
        const shared = await getSharedCredential(opts.app, tenantId, kind);
        return shared ? { secret: shared.secret, meta: shared.meta, status: "untested" } : null;
      } catch (e) {
        console.error(`[vault] the shared vault could not be read: ${(e as Error).message}`);
        return null;
      }
    }
    const key = await dekVersion(q, tenantId, row.key_version);
    return { secret: JSON.parse(open(key, row.ciphertext).toString("utf8")), meta: row.meta, status: row.status };
  }

  /** Rotate the tenant's data key and re-encrypt every credential under it. */
  async function rotateTenantKey(q: Q, tenantId: string) {
    const cur = await activeDek(q, tenantId);
    const next = crypto.randomBytes(32);
    const version = cur.version + 1;
    await q.q(`update vault_keys set active = false where tenant_id = $1`, [tenantId]);
    await q.q(`insert into vault_keys (tenant_id, version, wrapped_dek) values ($1,$2,$3)`, [tenantId, version, seal(getKek(), next)]);
    const creds = await q.q<{ id: string; ciphertext: string; key_version: number }>(
      `select id, ciphertext, key_version from credentials where tenant_id = $1`,
      [tenantId],
    );
    for (const c of creds) {
      const plain = open(await dekVersion(q, tenantId, c.key_version), c.ciphertext);
      await q.q(`update credentials set ciphertext = $1, key_version = $2 where id = $3`, [seal(next, plain), version, c.id]);
    }
    // OAuth tokens live under the same key and rotate with it.
    const conns = await q.q<{ id: string; ciphertext: string; key_version: number }>(`select id, ciphertext, key_version from oauth_connections where tenant_id = $1`, [tenantId]);
    for (const c of conns) {
      const plain = open(await dekVersion(q, tenantId, c.key_version), c.ciphertext);
      await q.q(`update oauth_connections set ciphertext = $1, key_version = $2 where id = $3`, [seal(next, plain), version, c.id]);
    }
    return { version, reencrypted: creds.length + conns.length };
  }

  return { sealForTenant, openForTenant, sealAgency, openAgency, putCredential, getCredential, rotateTenantKey };
}
