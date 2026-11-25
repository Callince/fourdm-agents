import "server-only";
import crypto from "node:crypto";
import type { Q } from "@/server/db";

/**
 * Deterministic identity resolution. Phone and email are normalized (E.164, lowercase), hashed
 * with SHA-256, and stored on `identities`; the anonymous browser id is linked to that identity.
 * Only the identities table ever holds the clear value — never event payloads.
 */

export const sha256 = (s: string) => crypto.createHash("sha256").update(s.trim().toLowerCase()).digest("hex");

/** E.164. Bare 10-digit Indian mobiles (and 0/91-prefixed forms) default to +91. */
export function normalizePhone(raw: unknown, defaultCountry = "91"): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  if (!s) return null;
  const plus = s.startsWith("+") || s.startsWith("00");
  let d = s.replace(/\D/g, "");
  if (s.startsWith("00")) d = d.slice(2);
  if (plus) return d.length >= 8 && d.length <= 15 && d[0] !== "0" ? `+${d}` : null;
  if (defaultCountry === "91") {
    if (d.length === 10 && /^[6-9]/.test(d)) return `+91${d}`;
    if (d.length === 11 && d[0] === "0" && /^[6-9]/.test(d.slice(1))) return `+91${d.slice(1)}`;
    if (d.length === 12 && d.startsWith("91") && /^[6-9]/.test(d.slice(2))) return `+${d}`;
    return null;
  }
  return d.length >= 8 && d.length <= 15 ? `+${defaultCountry}${d}` : null;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return EMAIL.test(e) ? e : null;
}

/**
 * Upsert the identity for (phone, email), link anonId to it and stamp visitors.identity_id.
 * Phone is the stronger key: when phone and email point at different identities, phone wins.
 */
export async function linkIdentity(
  q: Q,
  tenantId: string,
  anonId: string | null,
  ids: { phone?: string | null; email?: string | null },
  source: string,
): Promise<string | null> {
  const phone = ids.phone ?? null;
  const email = ids.email ?? null;
  if (!phone && !email) return null;
  const byPhone = phone
    ? await q.one<{ id: string; email: string | null }>(`select id, email from identities where tenant_id = $1 and phone = $2`, [tenantId, phone])
    : null;
  const byEmail = email
    ? await q.one<{ id: string; phone: string | null }>(`select id, phone from identities where tenant_id = $1 and email = $2`, [tenantId, email])
    : null;
  let id: string;
  if (byPhone) {
    id = byPhone.id;
    if (email && !byPhone.email && !byEmail)
      await q.q(`update identities set email = $2, email_sha256 = $3 where id = $1`, [id, email, sha256(email)]);
  } else if (byEmail) {
    id = byEmail.id;
    if (phone && !byEmail.phone) await q.q(`update identities set phone = $2, phone_sha256 = $3 where id = $1`, [id, phone, sha256(phone)]);
  } else {
    const row = await q.one<{ id: string }>(
      `insert into identities (tenant_id, phone, email, phone_sha256, email_sha256) values ($1,$2,$3,$4,$5) returning id`,
      [tenantId, phone, email, phone ? sha256(phone) : null, email ? sha256(email) : null],
    );
    id = row!.id;
  }
  if (anonId) {
    await q.q(`insert into identity_links (tenant_id, identity_id, anon_id, source) values ($1,$2,$3,$4) on conflict do nothing`, [
      tenantId, id, anonId, source,
    ]);
    await q.q(
      `insert into visitors (tenant_id, anon_id, identity_id) values ($1,$2,$3)
       on conflict (tenant_id, anon_id) do update set identity_id = excluded.identity_id, last_seen = greatest(visitors.last_seen, now())`,
      [tenantId, anonId, id],
    );
  }
  return id;
}

/** Most recent browser linked to an identity (so webhook events join the same visitor). */
export async function anonForIdentity(q: Q, tenantId: string, identityId: string): Promise<string | null> {
  const r = await q.one<{ anon_id: string }>(
    `select anon_id from identity_links where tenant_id = $1 and identity_id = $2 order by linked_at desc limit 1`,
    [tenantId, identityId],
  );
  return r?.anon_id ?? null;
}

/** Deterministic UUID (v5-shaped) from a string — idempotency keys for webhook deliveries. */
export function stableUuid(s: string): string {
  const h = crypto.createHash("sha1").update(s).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

export function newAnonId() {
  return `a_${crypto.randomBytes(10).toString("hex")}`;
}
export function newSessionId() {
  return `s_${crypto.randomBytes(8).toString("hex")}`;
}
