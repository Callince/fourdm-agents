import "server-only";
import crypto from "node:crypto";
import type { Q } from "@/server/db";
import { anonForIdentity, linkIdentity } from "@/server/ingest/identity";

/**
 * Turning an off-site contact into a first-class subject of the identity layer, without a tag ever
 * having run for them.
 *
 * One person → one identity (phone is the stronger key; `linkIdentity` owns that) → one anon id →
 * one `visitors` row → one `identity_links` row → one `visitor_features` row. Everything downstream
 * — segmentation, activation, erasure, retention — keys off exactly those tables, so an imported
 * person behaves like a collected one everywhere except in the columns that describe behaviour.
 *
 * Two rules this file exists to enforce:
 *  1. `identity_links` is always written. Activation reads identities through identity_links, and so
 *     does cascading erasure; a subject without that row is invisible to both.
 *  2. Consent is recorded, never inferred. A row that does not grant marketing consent gets an
 *     explicit `granted = false` record — unless the person already has a real grant from the web
 *     banner, in which case an absent CSV cell must not silently withdraw it.
 */

export const PURPOSES = ["analytics", "marketing", "lead_followup"] as const;
export type Purpose = (typeof PURPOSES)[number];

/** The anon id an identity gets when no browser was ever linked to it (same shape the webhooks use). */
export function identityAnon(identityId: string) {
  return `i_${identityId.replace(/-/g, "").slice(0, 20)}`;
}

export type Subject = { identityId: string; anonId: string; /** an existing browser was reused */ linked: boolean };

/**
 * Resolve (or create) the identity for a phone/email pair and make sure it has a visitor to hang
 * data on. Reuses the browser id of a consented web visitor when the identity already has one, so
 * an imported customer who has also been on the site stays a single visitor rather than two.
 */
export async function ensureSubject(
  q: Q,
  tenantId: string,
  ids: { phone?: string | null; email?: string | null },
  source: string,
  seenAt?: Date | null,
): Promise<Subject | null> {
  const identityId = await linkIdentity(q, tenantId, null, ids, source);
  if (!identityId) return null;
  const existing = await anonForIdentity(q, tenantId, identityId);
  const anonId = existing ?? identityAnon(identityId);
  const at = seenAt ? seenAt.toISOString() : null;
  await q.q(
    `insert into visitors (tenant_id, anon_id, identity_id, first_seen, last_seen)
     values ($1,$2,$3, coalesce($4::timestamptz, now()), coalesce($4::timestamptz, now()))
     on conflict (tenant_id, anon_id) do update set identity_id = coalesce(visitors.identity_id, excluded.identity_id),
       first_seen = least(visitors.first_seen, excluded.first_seen), last_seen = greatest(visitors.last_seen, excluded.last_seen)`,
    [tenantId, anonId, identityId, at],
  );
  // Written explicitly (not via linkIdentity, which only links when it already knows the anon id):
  // buildAudience() and eraseSubject() both traverse identity_links, so this row is load-bearing.
  await q.q(`insert into identity_links (tenant_id, identity_id, anon_id, source) values ($1,$2,$3,$4) on conflict do nothing`, [
    tenantId, identityId, anonId, source,
  ]);
  return { identityId, anonId, linked: !!existing };
}

export type ConsentDecision = {
  /** undefined = the file said nothing; never treated as a grant */
  marketing?: boolean;
  analytics?: boolean;
  lead_followup?: boolean;
};

export type ConsentOutcome = { written: Purpose[]; keptExisting: Purpose[]; marketingGranted: boolean };

async function latestGrant(q: Q, tenantId: string, anonId: string, purpose: Purpose): Promise<boolean | null> {
  const r = await q.one<{ ok: boolean }>(
    `select granted and withdrawn_at is null as ok from consent_records
      where tenant_id = $1 and anon_id = $2 and category = $3 order by granted_at desc limit 1`,
    [tenantId, anonId, purpose],
  );
  return r ? !!r.ok : null;
}

/**
 * Record what the import actually knows about this person's consent.
 *
 *  granted        → a `granted = true` record with the declared notice version and source.
 *  not granted    → a `granted = false` record, so activation excludes them explicitly …
 *  … unless       the person already holds a live grant from the web banner: an absent or negative
 *                 cell in a CRM export is not evidence of withdrawal, and silently withdrawing a real
 *                 consent would be as wrong as inventing one. Those are reported as keptExisting.
 */
export async function recordImportedConsent(
  q: Q,
  tenantId: string,
  anonId: string,
  decision: ConsentDecision,
  meta: { noticeVersion: number; source: string; at?: Date | null },
): Promise<ConsentOutcome> {
  const written: Purpose[] = [];
  const keptExisting: Purpose[] = [];
  let marketingGranted = false;
  for (const purpose of PURPOSES) {
    const want = decision[purpose];
    if (want === undefined && purpose !== "marketing") continue; // only marketing is mandatory per row
    const grant = want === true;
    if (!grant) {
      const prior = await latestGrant(q, tenantId, anonId, purpose);
      if (prior === true) {
        keptExisting.push(purpose);
        if (purpose === "marketing") marketingGranted = true;
        continue;
      }
    }
    await q.q(
      `insert into consent_records (tenant_id, anon_id, category, granted, notice_version, source, granted_at)
       values ($1,$2,$3,$4,$5,$6, coalesce($7::timestamptz, now()))`,
      [tenantId, anonId, purpose, grant, meta.noticeVersion, meta.source.slice(0, 60), meta.at ? meta.at.toISOString() : null],
    );
    written.push(purpose);
    if (purpose === "marketing" && grant) marketingGranted = true;
  }
  return { written, keptExisting, marketingGranted };
}

/**
 * Give an imported person a feature vector so segmentation and activation can see them.
 *
 * Behavioural columns stay at zero — that is the truth, and every report that reads them is marked
 * in no-tag mode rather than quietly averaging imported people in. An existing row (a real web
 * visitor) is never overwritten; only the consent flags are refreshed, to exactly the values the
 * Rollup Engine would derive from the records just written.
 */
export async function ensureVisitorFeatures(
  q: Q,
  tenantId: string,
  anonId: string,
  consent: { marketing: boolean; analytics: boolean },
  seen: { firstSeen?: Date | null; lastSeen?: Date | null; geoRegion?: string | null; geoCity?: string | null; firstSource?: string | null } = {},
) {
  const first = seen.firstSeen ? seen.firstSeen.toISOString() : null;
  const last = seen.lastSeen ? seen.lastSeen.toISOString() : first;
  await q.q(
    `insert into visitor_features (tenant_id, anon_id, first_seen, last_seen, recency_days, funnel_stage,
                                   geo_region, geo_city, first_source, has_marketing_consent, has_analytics_consent, updated_at)
     values ($1,$2, coalesce($3::timestamptz, now()), coalesce($4::timestamptz, now()),
             greatest(0, extract(day from now() - coalesce($4::timestamptz, now())))::int, 'aware', $5, $6, $7, $8, $9, now())
     on conflict (tenant_id, anon_id) do update set
       has_marketing_consent = excluded.has_marketing_consent,
       has_analytics_consent = excluded.has_analytics_consent,
       geo_region = coalesce(visitor_features.geo_region, excluded.geo_region),
       geo_city = coalesce(visitor_features.geo_city, excluded.geo_city),
       first_source = coalesce(visitor_features.first_source, excluded.first_source),
       updated_at = now()`,
    [tenantId, anonId, first, last, seen.geoRegion ?? null, seen.geoCity ?? null, seen.firstSource ?? null, consent.marketing, consent.analytics],
  );
}

/** sha256 of a caller-supplied idempotency key — the key itself is never stored. */
export const idemHash = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export type ReceiptState = { seen: true; result: string; ref: string | null } | { seen: false };

export async function checkReceipt(q: Q, tenantId: string, kind: string, key: string): Promise<ReceiptState> {
  const r = await q.one<{ result: string; ref: string | null }>(
    `select result, ref from import_receipts where tenant_id = $1 and kind = $2 and idem_sha256 = $3`,
    [tenantId, kind, idemHash(key)],
  );
  return r ? { seen: true, result: r.result, ref: r.ref } : { seen: false };
}

export async function writeReceipt(q: Q, tenantId: string, kind: string, key: string, result: string, ref: string | null) {
  await q.q(
    `insert into import_receipts (tenant_id, kind, idem_sha256, result, ref) values ($1,$2,$3,$4,$5)
     on conflict (tenant_id, kind, idem_sha256) do update set result = excluded.result, ref = coalesce(excluded.ref, import_receipts.ref)`,
    [tenantId, kind, idemHash(key), result.slice(0, 40), ref],
  );
}

/** The tenant's current consent-notice version — what an imported row is stamped with by default. */
export async function noticeVersion(q: Q, tenantId: string): Promise<number> {
  const r = await q.one<{ v: number }>(`select coalesce(notice_version, 0) v from tenant_event_config where tenant_id = $1`, [tenantId]);
  return r?.v ?? 0;
}
