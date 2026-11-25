import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/server/db";
import { sealAgency } from "@/server/vault";

/**
 * Keyed pseudonyms for the benchmark pool. The contribution table never holds a tenant or agency
 * id — only HMAC-SHA256(key, id). The key never enters the database:
 *   1. AUDIENCE_BENCH_SECRET (any string of 32+ chars) when set — use this in production, from the KMS/secret store;
 *   2. otherwise derived from the vault KEK (AUDIENCE_KMS_KEY or data/vault.key) with a domain-separation
 *      label, so the raw KEK is never used as an HMAC key.
 * Rotating the key orphans existing rows: recomputeAggregates() sweeps them and the next nightly
 * run rewrites every opted-in tenant under the new pseudonym.
 */

let key: Buffer | null = null;

function benchKey(): Buffer {
  if (key) return key;
  const env = process.env.AUDIENCE_BENCH_SECRET;
  if (env) {
    if (env.length < 32) throw new Error("AUDIENCE_BENCH_SECRET must be at least 32 characters");
    return (key = crypto.createHash("sha256").update(env, "utf8").digest());
  }
  let kek: Buffer;
  if (process.env.AUDIENCE_KMS_KEY) kek = Buffer.from(process.env.AUDIENCE_KMS_KEY, "base64");
  else {
    const file = path.join(DATA_DIR, "vault.key");
    if (!fs.existsSync(file)) sealAgency({}); // creates the KEK file exactly as the vault would
    kek = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
  }
  if (kek.length !== 32) throw new Error("Vault KEK is not 32 bytes — cannot derive the benchmark key");
  return (key = crypto.createHmac("sha256", kek).update("audience-plus/benchmarks/pseudonym-key/v1").digest());
}

const hmac = (label: string) => crypto.createHmac("sha256", benchKey()).update(label, "utf8").digest("hex");

/** Pseudonymous contributor id for one tenant (64 hex chars). */
export const contributorId = (tenantId: string) => hmac(`tenant:${tenantId}`);
/** Pseudonymous cohort for one agency — lets a viewer's own agency be left out of its peer pool. */
export const cohortId = (agencyId: string) => hmac(`agency:${agencyId}`);
/** Deterministic pseudonyms for synthetic demo peers (idempotent re-seeding). */
export const syntheticId = (label: string) => hmac(`synthetic:${label}`);
