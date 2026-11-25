import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { tx } from "@/server/db";
import { ALWAYS_ALLOWED, EVENT_CATEGORY } from "@/lib/taxonomy";
import { normalizeEmail, normalizePhone } from "@/server/ingest/identity";
import { pathOf, scrubPayload, scrubText, scrubUrl } from "@/server/ingest/pii";
import { recordOutcome, scheduleRollup } from "@/server/ingest/live";
import type { IngestConfig, IngestTenant } from "@/server/ingest/tenant";
import { checkReceipt, ensureSubject, ensureVisitorFeatures, noticeVersion, recordImportedConsent, writeReceipt } from "./subjects";

/**
 * Server-to-server events: the brand's own backend (CRM, order system, server-rendered site) posts
 * what it already knows, instead of a browser reporting it.
 *
 * This deliberately reuses the browser collector's rules rather than relaxing them because the
 * caller is trusted:
 *   - the same category gate (an event type the brand has not switched on is dropped),
 *   - the same PII scrubbing (phone/email only ever reach the identities table),
 *   - the same consent gate (no analytics consent → no event row, full stop),
 *   - the same rollup trigger, so the event reaches the dashboards the same way.
 * What it adds is explicit idempotency keys, because a backend retries differently from a browser.
 */

export const MAX_EVENTS = 500;
export const PAST_WINDOW_MS = 400 * 864e5; // backfill is a legitimate use of this endpoint
export const FUTURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 4096;

const Identity = z
  .object({
    phone: z.string().max(40).optional(),
    email: z.string().max(254).optional(),
    /** an anon id this brand already knows (from a previous response, or a first-party cookie) */
    anon_id: z.string().max(120).optional(),
  })
  .refine((i) => !!(i.phone || i.email || i.anon_id), { message: "identity needs phone, email or anon_id" });

const Consent = z.object({ analytics: z.boolean().optional(), marketing: z.boolean().optional(), lead_followup: z.boolean().optional() });

export const S2SEvent = z.object({
  idempotency_key: z.string().min(1, "idempotency_key is required").max(200),
  type: z.string().regex(/^[a-z][a-z0-9_]{1,47}$/, "type must be lower_snake_case"),
  ts: z.union([z.number(), z.string().max(40)]).optional(),
  url: z.string().max(4096).optional(),
  session_id: z.string().max(120).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  identity: Identity,
  consent: Consent.optional(),
});

export const S2SBatch = z.object({
  /** the consent-notice version the person was shown; defaults to the brand's current one */
  notice_version: z.number().int().min(0).max(100000).optional(),
  /** where they were told what is collected — stored on every consent record this batch writes */
  consent_source: z.string().min(3, "consent_source must say where consent was collected").max(120).optional(),
  events: z.array(S2SEvent).min(1, "Send at least one event").max(MAX_EVENTS, `At most ${MAX_EVENTS} events per request`),
});
export type S2SBatchIn = z.infer<typeof S2SBatch>;

export type DropReason = "no_consent" | "category_disabled" | "unknown_identity" | "invalid_ts" | "too_large";
export type EventResult = {
  idempotency_key: string;
  result: "accepted" | "duplicate" | "dropped";
  reason?: DropReason;
  message?: string;
};
export type S2SSummary = { received: number; accepted: number; duplicates: number; dropped: number; reasons: Partial<Record<DropReason, number>>; subjects: number };

function parseTs(ts: number | string | undefined, now: number): number | null {
  if (ts === undefined) return now;
  const t = typeof ts === "number" ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts);
  if (!Number.isFinite(t)) return null;
  if (t > now + FUTURE_WINDOW_MS || t < now - PAST_WINDOW_MS) return null;
  return t;
}

/** One server session per subject per day, so a backfill rolls up as sessions rather than singletons. */
function derivedSession(anonId: string, ts: number) {
  const day = new Date(ts).toISOString().slice(0, 10);
  return `srv_${crypto.createHash("sha1").update(`${anonId}|${day}`).digest("hex").slice(0, 16)}`;
}

type Row = { event_id: string; tenant_id: string; anon_id: string; session_id: string; event_type: string; category: string; url: string | null; payload: Record<string, unknown>; ts: string };

export async function ingestServerEvents(tenant: IngestTenant, cfg: IngestConfig, batch: S2SBatchIn, now = Date.now()) {
  const results: EventResult[] = [];
  const reasons: Partial<Record<DropReason, number>> = {};
  const drop = (r: DropReason) => (reasons[r] = (reasons[r] ?? 0) + 1);
  const subjects = new Set<string>();
  const nv = batch.notice_version ?? (await tx([tenant.id], (q) => noticeVersion(q, tenant.id)));
  const consentSource = `s2s:${batch.consent_source ?? "server"}`.slice(0, 60);

  // Resolve identity → consent → row, one transaction per event so a slow batch never holds a
  // transaction open across the whole request (PGlite serializes them).
  const rows: Row[] = [];
  for (const e of batch.events) {
    const outcome: EventResult | { row: Row; anonId: string } = await tx([tenant.id], async (q): Promise<EventResult | { row: Row; anonId: string }> => {
      const prior = await checkReceipt(q, tenant.id, "events", e.idempotency_key);
      if (prior.seen) return { idempotency_key: e.idempotency_key, result: "duplicate", message: `Already received (${prior.result})` };

      // ── identity
      const phone = normalizePhone(e.identity.phone ?? "");
      const email = normalizeEmail(e.identity.email ?? "");
      let anonId = e.identity.anon_id ?? null;
      if (phone || email) {
        const s = await ensureSubject(q, tenant.id, { phone, email }, "s2s_import", null);
        if (s) anonId = s.anonId;
      } else if (anonId) {
        const known = await q.one(`select 1 from visitors where tenant_id = $1 and anon_id = $2`, [tenant.id, anonId]);
        if (!known) anonId = null;
      }
      if (!anonId) {
        drop("unknown_identity");
        return { idempotency_key: e.idempotency_key, result: "dropped", reason: "unknown_identity", message: "No phone or email we could normalise, and the anon_id is not one we know" };
      }

      // ── consent, exactly as strict as the browser path: an event exists only for someone who agreed
      const existing = await q.one<{ ok: boolean }>(
        `select granted and withdrawn_at is null as ok from consent_records
          where tenant_id = $1 and anon_id = $2 and category = 'analytics' order by granted_at desc limit 1`,
        [tenant.id, anonId],
      );
      let analytics = !!existing?.ok;
      if (e.consent) {
        const r = await recordImportedConsent(q, tenant.id, anonId, e.consent, { noticeVersion: nv, source: consentSource });
        // The more restrictive of the two wins: a payload that says "not consented" is honoured even
        // if an older record says otherwise, and a grant in the payload is recorded before it is used.
        if (e.consent.analytics === true) analytics = true;
        else if (e.consent.analytics === false) analytics = false;
        await ensureVisitorFeatures(q, tenant.id, anonId, { marketing: r.marketingGranted, analytics }, {});
      }
      if (!analytics) {
        drop("no_consent");
        await writeReceipt(q, tenant.id, "events", e.idempotency_key, "no_consent", null);
        return { idempotency_key: e.idempotency_key, result: "dropped", reason: "no_consent", message: "This person has no analytics consent on record. Send consent.analytics with the event, or record it first." };
      }

      // ── category gate (identical to the browser collector)
      let type = e.type;
      let category: string;
      if (ALWAYS_ALLOWED.has(type)) category = type === "identify" ? "identity" : "consent";
      else if (cfg.events[type]) category = cfg.events[type];
      else if (EVENT_CATEGORY[type] || !cfg.events.custom) {
        drop("category_disabled");
        return { idempotency_key: e.idempotency_key, result: "dropped", reason: "category_disabled", message: `“${type}” is not switched on for this brand (Settings → Consent & events)` };
      } else category = "custom";

      const ts = parseTs(e.ts, now);
      if (ts === null) {
        drop("invalid_ts");
        return { idempotency_key: e.idempotency_key, result: "dropped", reason: "invalid_ts", message: "ts is unreadable, in the future, or more than 400 days old" };
      }

      const url = scrubUrl(e.url);
      const payload = scrubPayload(e.payload);
      if (category === "custom") {
        payload.name = scrubText(String((e.payload?.name as string) ?? type), 80);
        type = "custom";
      }
      if (typeof payload.path !== "string") {
        const p = pathOf(url);
        if (p) payload.path = p;
      }
      if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) {
        drop("too_large");
        return { idempotency_key: e.idempotency_key, result: "dropped", reason: "too_large", message: "payload is larger than 4KB once cleaned" };
      }

      const row: Row = {
        event_id: crypto.randomUUID(), tenant_id: tenant.id, anon_id: anonId,
        session_id: (e.session_id ?? derivedSession(anonId, ts)).slice(0, 120),
        event_type: type, category, url, payload, ts: new Date(ts).toISOString(),
      };
      await writeReceipt(q, tenant.id, "events", e.idempotency_key, "accepted", row.event_id);
      await q.q(
        `insert into visitors (tenant_id, anon_id, first_seen, last_seen) values ($1,$2,$3,$3)
         on conflict (tenant_id, anon_id) do update set first_seen = least(visitors.first_seen, excluded.first_seen), last_seen = greatest(visitors.last_seen, excluded.last_seen)`,
        [tenant.id, anonId, row.ts],
      );
      return { row, anonId };
    });
    if ("result" in outcome) {
      results.push(outcome);
      continue;
    }
    rows.push(outcome.row);
    subjects.add(outcome.anonId);
    results.push({ idempotency_key: e.idempotency_key, result: "accepted" });
  }

  if (rows.length) {
    await tx([tenant.id], (q) =>
      q.q(
        `insert into event_raw (event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts)
         select event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts
           from jsonb_to_recordset($1::jsonb) as x(event_id uuid, tenant_id uuid, anon_id text, session_id text, event_type text, category text, url text, payload jsonb, ts timestamptz)
         on conflict do nothing`,
        [JSON.stringify(rows)],
      ),
    );
    recordOutcome(tenant.id, rows.length, reasons as Record<string, number>);
    scheduleRollup(tenant.id);
    await tx([tenant.id], (q) =>
      q.q(
        `insert into import_batches (tenant_id, kind, source, actor, lawful_basis, consent_source, notice_version, counts)
         values ($1,'events','s2s','api','consent',$2,$3,$4::jsonb)`,
        [tenant.id, (batch.consent_source ?? "server").slice(0, 200), nv, JSON.stringify({ imported: rows.length, subjects: subjects.size })],
      ),
    );
  } else if (Object.keys(reasons).length) {
    recordOutcome(tenant.id, 0, reasons as Record<string, number>);
  }

  const summary: S2SSummary = {
    received: batch.events.length,
    accepted: rows.length,
    duplicates: results.filter((r) => r.result === "duplicate").length,
    dropped: results.filter((r) => r.result === "dropped").length,
    reasons,
    subjects: subjects.size,
  };
  return { summary, results };
}
