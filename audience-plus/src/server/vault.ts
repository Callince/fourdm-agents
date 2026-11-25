import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, type Q } from "./db";

/**
 * Envelope-encrypted secrets vault.
 *  KEK (key-encryption key) — from AUDIENCE_KMS_KEY (base64, 32 bytes; in production this is
 *  fetched from the cloud KMS) or, locally, ./data/vault.key (mode 600, created on first use).
 *  DEK (data key) — one per tenant per version, stored only wrapped by the KEK.
 *  Secrets — AES-256-GCM under the tenant's active DEK. Plaintext never touches the database.
 */

let kek: Buffer | null = null;
function getKek(): Buffer {
  if (kek) return kek;
  const env = process.env.AUDIENCE_KMS_KEY;
  if (env) {
    const k = Buffer.from(env, "base64");
    if (k.length !== 32) throw new Error("AUDIENCE_KMS_KEY must be 32 bytes, base64-encoded");
    return (kek = k);
  }
  const file = path.join(DATA_DIR, "vault.key");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
  }
  const k = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
  if (k.length !== 32) throw new Error("data/vault.key is corrupt (expected 32 bytes)");
  return (kek = k);
}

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

export type Secret = Record<string, string>;

/** Seal/open any JSON under the tenant's active data key (used for OAuth tokens). */
export async function sealForTenant(q: Q, tenantId: string, obj: unknown) {
  const dek = await activeDek(q, tenantId);
  return { ciphertext: seal(dek.key, Buffer.from(JSON.stringify(obj))), keyVersion: dek.version };
}
export async function openForTenant<T = Record<string, string>>(q: Q, tenantId: string, ciphertext: string, keyVersion: number): Promise<T> {
  return JSON.parse(open(await dekVersion(q, tenantId, keyVersion), ciphertext).toString("utf8")) as T;
}
/**
 * Binary variant for large blobs (session-replay chunks): raw iv | tag | ciphertext, no base64.
 * The caller stores keyVersion next to the blob so a key rotation never orphans it.
 */
export async function sealBytesForTenant(q: Q, tenantId: string, plain: Buffer): Promise<{ bytes: Buffer; keyVersion: number }> {
  const dek = await activeDek(q, tenantId);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", dek.key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { bytes: Buffer.concat([iv, c.getAuthTag(), ct]), keyVersion: dek.version };
}
export async function openBytesForTenant(q: Q, tenantId: string, bytes: Buffer, keyVersion: number): Promise<Buffer> {
  const key = await dekVersion(q, tenantId, keyVersion);
  const d = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  d.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([d.update(bytes.subarray(28)), d.final()]);
}
/** Agency-level secrets (OAuth app credentials) are sealed directly under the KEK. */
export const sealAgency = (obj: unknown) => seal(getKek(), Buffer.from(JSON.stringify(obj)));
export const openAgency = <T = Record<string, string>>(blob: string) => JSON.parse(open(getKek(), blob).toString("utf8")) as T;

export function maskHint(s: Secret) {
  const v = Object.values(s).find((x) => typeof x === "string" && x.length > 6) || "";
  return v ? `••••${v.slice(-4)}` : "••••";
}

export async function putCredential(q: Q, tenantId: string, kind: string, secret: Secret, meta: Record<string, unknown> = {}) {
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

export async function getCredential(q: Q, tenantId: string, kind: string): Promise<{ secret: Secret; meta: Record<string, unknown>; status: string } | null> {
  const row = await q.one<{ ciphertext: string; key_version: number; meta: Record<string, unknown>; status: string }>(
    `select ciphertext, key_version, meta, status from credentials where tenant_id = $1 and kind = $2`,
    [tenantId, kind],
  );
  if (!row) return null;
  const key = await dekVersion(q, tenantId, row.key_version);
  return { secret: JSON.parse(open(key, row.ciphertext).toString("utf8")), meta: row.meta, status: row.status };
}

/** Rotate the tenant's data key and re-encrypt every credential under it. */
export async function rotateTenantKey(q: Q, tenantId: string) {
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
