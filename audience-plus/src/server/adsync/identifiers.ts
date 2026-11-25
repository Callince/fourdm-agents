import "server-only";
import crypto from "node:crypto";
import type { Q } from "@/server/db";

/**
 * Builds the hashed upload list for one segment → one platform.
 *
 * Guarantees:
 *  - Only SHA-256 hex digests leave this function. Raw email/phone are read in-process only to be
 *    normalised and hashed; they are never logged, returned or sent.
 *  - Only members whose consent covers marketing activation are included: the rollup flag
 *    visitor_features.has_marketing_consent AND the latest marketing consent record (so a withdrawal
 *    since the last rollup is honoured). Everyone else is counted in excluded_no_consent — flagged,
 *    never silently included.
 *  - Consented members with no usable identifier are counted in excluded_no_identifier.
 */

export type Platform = "google_ads" | "meta" | "linkedin";
export type HashedRow = { email?: string; phone?: string };
export type AudienceCounts = { members: number; eligible: number; excluded_no_consent: number; excluded_no_identifier: number; uploadable: number };

export const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const HEX64 = /^[a-f0-9]{64}$/;

/** Email per Google/Meta/LinkedIn spec: trim + lowercase. */
export function normEmail(e: string | null | undefined): string | null {
  const v = (e ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** Phone → E.164 digits (country code included, no '+', no leading zeros). */
export function normPhoneDigits(p: string | null | undefined, defaultCc = "91"): string | null {
  const raw = (p ?? "").trim();
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) {
    // already international
  } else if (d.startsWith("00")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = defaultCc + d.slice(1);
  else if (d.length === 10) d = defaultCc + d;
  d = d.replace(/^0+/, "");
  return d.length >= 8 && d.length <= 15 ? d : null;
}

type IdRow = { e: string | null; p: string | null; eh: string | null; ph: string | null };

/** Hash one identity for a platform. Google wants "+<digits>" hashed; Meta wants bare digits. */
export function hashIdentity(i: IdRow, platform: Platform, defaultCc = "91"): HashedRow {
  const out: HashedRow = {};
  const email = normEmail(i.e);
  if (email) out.email = sha256(email);
  else if (i.eh && HEX64.test(i.eh)) out.email = i.eh; // stored hash (computed from trimmed, lowercased email)
  if (platform === "linkedin") return out; // LinkedIn matched audiences: hashed email only
  const digits = normPhoneDigits(i.p, defaultCc);
  if (digits) out.phone = sha256(platform === "google_ads" ? `+${digits}` : digits);
  else if (platform === "google_ads" && i.ph && HEX64.test(i.ph)) out.phone = i.ph; // stored hash is of the E.164 "+…" form
  return out;
}

export async function buildAudience(q: Q, tenantId: string, segmentId: string, platform: Platform, defaultCc = "91"): Promise<{ rows: HashedRow[]; counts: AudienceCounts }> {
  const members = await q.q<{ anon_id: string; consent: boolean; ids: IdRow[] }>(
    `select sm.anon_id,
            (coalesce(vf.has_marketing_consent, false) and coalesce(mc.ok, false)) as consent,
            coalesce(json_agg(json_build_object('e', i.email, 'p', i.phone, 'eh', i.email_sha256, 'ph', i.phone_sha256))
                       filter (where i.id is not null), '[]'::json) as ids
       from segment_members sm
       left join visitor_features vf on vf.tenant_id = sm.tenant_id and vf.anon_id = sm.anon_id
       left join lateral (
         select c.granted and c.withdrawn_at is null as ok from consent_records c
          where c.tenant_id = sm.tenant_id and c.anon_id = sm.anon_id and c.category = 'marketing'
          order by c.granted_at desc limit 1) mc on true
       left join identity_links il on il.tenant_id = sm.tenant_id and il.anon_id = sm.anon_id
       left join identities i on i.id = il.identity_id
      where sm.tenant_id = $1 and sm.segment_id = $2
      group by sm.anon_id, vf.has_marketing_consent, mc.ok`,
    [tenantId, segmentId],
  );
  const counts: AudienceCounts = { members: members.length, eligible: 0, excluded_no_consent: 0, excluded_no_identifier: 0, uploadable: 0 };
  const seen = new Set<string>();
  const rows: HashedRow[] = [];
  for (const m of members) {
    if (!m.consent) {
      counts.excluded_no_consent++;
      continue;
    }
    const hashed = (m.ids ?? []).map((i) => hashIdentity(i, platform, defaultCc)).filter((h) => h.email || h.phone);
    if (!hashed.length) {
      counts.excluded_no_identifier++;
      continue;
    }
    counts.eligible++;
    for (const h of hashed) {
      const key = `${h.email ?? ""}|${h.phone ?? ""}`;
      if (seen.has(key)) continue; // several anon_ids can resolve to one person
      seen.add(key);
      rows.push(h);
    }
  }
  counts.uploadable = rows.length;
  assertHashedOnly(rows);
  return { rows, counts };
}

/** Last line of defence: nothing but 64-char hex digests may be in an upload payload. */
export function assertHashedOnly(rows: HashedRow[]) {
  for (const r of rows) {
    for (const v of [r.email, r.phone]) {
      if (v !== undefined && !HEX64.test(v)) throw new Error("Refusing to upload: a payload value is not a SHA-256 digest");
    }
  }
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
