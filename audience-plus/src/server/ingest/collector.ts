import "server-only";
import { z } from "zod";
import { tx } from "@/server/db";
import { ALWAYS_ALLOWED, EVENT_CATEGORY } from "@/lib/taxonomy";
import type { IngestConfig, IngestTenant } from "./tenant";
import { geoFromHeaders, isBot, parseUA } from "./ua";
import { linkIdentity, newAnonId, newSessionId, normalizeEmail, normalizePhone } from "./identity";
import { pathOf, scrubPayload, scrubText, scrubUrl } from "./pii";
import { recordOutcome, scheduleRollup, type DropReason } from "./live";
import { createLeadSafe, type LeadInput, type LeadOutcome } from "./leads";

/**
 * The collector core: consent gate → category gate → validation/enrichment → idempotent insert →
 * identity resolution → lead intake → debounced rollup. Route handlers are thin HTTP shells
 * around processBatch() and recordConsent(), which is also what scripts/ingest-test.mts drives.
 */

export const MAX_EVENTS = 100;
export const PAST_WINDOW_MS = 24 * 3600 * 1000;
export const FUTURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const Consent = z.object({ analytics: z.boolean(), marketing: z.boolean(), lead_followup: z.boolean(), experience: z.boolean() }).partial();

export const EnvelopeSchema = z.object({
  v: z.number().optional(),
  sent_at: z.number().optional(),
  consent: Consent.optional(),
  ctx: z
    .object({
      url: z.string().max(4096),
      ref: z.string().max(4096),
      entry_url: z.string().max(4096),
      entry_ref: z.string().max(4096),
      lang: z.string().max(35),
      tz: z.string().max(64),
      sw: z.number(),
      /** sub-path the site is served under (meta audience:base), stripped from landing_page */
      base: z.string().max(200).regex(/^\/[^?#]*$/),
    })
    .partial()
    .optional(),
  events: z.array(z.unknown()),
});
export type Envelope = z.infer<typeof EnvelopeSchema>;

const EventSchema = z.object({
  event_id: z.string().regex(UUID, "event_id must be a UUID"),
  type: z.string().regex(/^[a-z][a-z0-9_]{1,47}$/),
  ts: z.union([z.number(), z.string().max(40)]),
  url: z.string().max(4096).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  /** form_submit on a lead form only: the submitted values. Never written to event_raw. */
  lead: z.record(z.string(), z.union([z.string().max(2000), z.boolean(), z.number()])).optional(),
  /** identify only. Never written to event_raw. */
  traits: z.object({ phone: z.string().max(40).optional(), email: z.string().max(254).optional() }).optional(),
});
type ClientEvent = z.infer<typeof EventSchema>;

// ───────────── consent state (latest record per purpose) ─────────────

const g = globalThis as unknown as { __apConsentCache?: Map<string, { ok: boolean; at: number }> };
const consentCache = (g.__apConsentCache ??= new Map());

export async function hasAnalyticsConsent(tenantId: string, anonId: string): Promise<boolean> {
  const k = `${tenantId}:${anonId}`;
  const hit = consentCache.get(k);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  const row = await tx([tenantId], (q) =>
    q.one<{ ok: boolean }>(
      `select granted and withdrawn_at is null as ok from consent_records
        where tenant_id = $1 and anon_id = $2 and category = 'analytics' order by granted_at desc limit 1`,
      [tenantId, anonId],
    ),
  );
  const ok = !!row?.ok;
  if (consentCache.size > 100_000) consentCache.clear();
  consentCache.set(k, { ok, at: Date.now() });
  return ok;
}

const gx = globalThis as unknown as { __apXpCache?: Map<string, { ok: boolean; at: number }> };
const xpCache = (gx.__apXpCache ??= new Map());

/**
 * Experience analytics (heatmaps, recordings) needs BOTH the analytics grant (the identity it hangs
 * on) and its own "experience" grant, each the latest record for this visitor and not withdrawn.
 */
export async function hasExperienceConsent(tenantId: string, anonId: string): Promise<boolean> {
  const k = `${tenantId}:${anonId}`;
  const hit = xpCache.get(k);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  const ok = (await hasAnalyticsConsent(tenantId, anonId)) && !!(await tx([tenantId], (q) =>
    q.one<{ ok: boolean }>(
      `select granted and withdrawn_at is null as ok from consent_records
        where tenant_id = $1 and anon_id = $2 and category = 'experience' order by granted_at desc limit 1`,
      [tenantId, anonId],
    ),
  ))?.ok;
  if (xpCache.size > 100_000) xpCache.clear();
  xpCache.set(k, { ok, at: Date.now() });
  return ok;
}

// ───────────── event batch ─────────────

export type BatchCtx = {
  tenant: IngestTenant;
  cfg: IngestConfig;
  /** from the HttpOnly _aud_id cookie; only ever set after analytics consent */
  anonId: string | null;
  /** from the _aud_s cookie */
  session: { id: string; started: boolean } | null;
  headers: Headers;
  now?: number;
};

export type BatchResult = {
  accepted: number;
  duplicates: number;
  dropped: number;
  reasons: Partial<Record<DropReason, number>>;
  lead?: LeadOutcome | { status: "invalid"; message: string };
  session: { id: string; started: boolean };
  /** the identity cookie is backed by a live analytics grant */
  consent: boolean;
};

type Row = { event_id: string; tenant_id: string; anon_id: string; session_id: string; event_type: string; category: string; url: string | null; payload: Record<string, unknown>; ts: string };

function parseTs(ts: number | string, skew: number, now: number): number | null {
  const t = typeof ts === "number" ? ts : Date.parse(ts);
  if (!Number.isFinite(t)) return null;
  return Math.min(now + FUTURE_WINDOW_MS, Math.max(now - PAST_WINDOW_MS, t + skew));
}

const truthy = (v: unknown) => v === true || v === 1 || (typeof v === "string" && /^(true|on|yes|1)$/i.test(v.trim()));
const str = (v: unknown, max = 200) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "") || undefined;

function utmFrom(url: string | null | undefined): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (!url) return out;
  try {
    const u = new URL(url);
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) {
      const v = u.searchParams.get(k);
      if (v) out[k] = scrubText(v, 120);
    }
    if (u.searchParams.get("gclid") && !out.utm_source) Object.assign(out, { utm_source: "google", utm_medium: "cpc" });
    if (u.searchParams.get("fbclid") && !out.utm_source) Object.assign(out, { utm_source: "meta", utm_medium: "paid_social" });
  } catch {
    /* ignore */
  }
  return out;
}

function stripBase(p: string, base: string | undefined) {
  if (!base || base === "/" || !p.startsWith(base)) return p;
  const rest = p.slice(base.length);
  return rest === "" ? "/" : rest.startsWith("/") ? rest : p;
}

function sameSite(a: string, domain: string | null, selfHost: string) {
  try {
    const h = new URL(a).hostname.toLowerCase();
    return h === selfHost || (!!domain && (h === domain || h.endsWith(`.${domain}`)));
  } catch {
    return false;
  }
}

/** Map a lead form's fields (whatever the site named them) onto the intake's input. */
export function leadFromFields(fields: Record<string, string | boolean | number>): Omit<LeadInput, "source"> & { consentGiven?: boolean } {
  const f: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) f[k.toLowerCase().replace(/[\s-]+/g, "_")] = v;
  const pick = (...keys: string[]) => {
    for (const k of keys) if (f[k] !== undefined && f[k] !== "") return f[k];
    return undefined;
  };
  const rawPhone = str(pick("phone", "mobile", "phone_number", "mobile_number", "tel", "whatsapp"), 40);
  const rawEmail = str(pick("email", "email_address", "e_mail"), 254);
  const date = str(pick("preferred_date", "date", "ride_date", "visit_date"), 40);
  const isoDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  const message = [str(pick("message", "comments", "comment", "query", "notes"), 1500), date && !isoDate ? `Preferred date: ${date}` : undefined].filter(Boolean).join("\n");
  const consentRaw = pick("consent_lead_followup", "lead_followup", "consent", "dealer_consent");
  return {
    name: str(pick("name", "full_name", "fullname", "first_name"), 120),
    phone: normalizePhone(rawPhone ?? "") ?? rawPhone,
    email: normalizeEmail(rawEmail ?? "") ?? undefined,
    city: str(pick("city", "town"), 80),
    region: str(pick("region", "state"), 80),
    pincode: str(pick("pincode", "pin", "zip", "postcode", "postal_code"), 12),
    productInterest: str(pick("model", "product", "product_interest", "vehicle"), 120),
    message: message || undefined,
    preferredDate: isoDate ?? null,
    consentGiven: consentRaw === undefined ? undefined : truthy(consentRaw),
  };
}

export async function processBatch(ctx: BatchCtx, env: Envelope, opts: { selfHost?: string; leadWaitMs?: number } = {}): Promise<BatchResult> {
  const { tenant, cfg, headers } = ctx;
  const now = ctx.now ?? Date.now();
  const ua = headers.get("user-agent") || "";
  const reasons: Partial<Record<DropReason, number>> = {};
  const drop = (r: DropReason) => (reasons[r] = (reasons[r] ?? 0) + 1);
  // Correct client clock skew using sent_at (only when it is material), then clamp to the window.
  const skew = env.sent_at && Math.abs(now - env.sent_at) > 120_000 ? now - env.sent_at : 0;

  const bot = isBot(ua);
  const anonId = ctx.anonId;
  const consentOk = !!anonId && (await hasAnalyticsConsent(tenant.id, anonId));
  // No identity cookie although the page says the visitor consented → the browser blocked our cookie.
  const consentDrop: DropReason = !anonId && env.consent?.analytics ? "cookie_blocked" : "no_consent";
  const session = { id: ctx.session?.id ?? newSessionId(), started: ctx.session?.started ?? false };

  const rows: Row[] = [];
  const seen = new Set<string>();
  let leadEvent: ClientEvent | null = null;
  let traits: { phone: string | null; email: string | null } | null = null;

  for (const raw of env.events) {
    const p = EventSchema.safeParse(raw);
    if (!p.success) {
      drop("invalid");
      continue;
    }
    const e = p.data;
    if (seen.has(e.event_id)) {
      drop("duplicate_in_batch");
      continue;
    }
    seen.add(e.event_id);
    // Lead capture is the visitor's own request, so it is processed even without analytics consent.
    if (e.type === "form_submit" && e.lead && !bot) leadEvent = e;
    if (bot) {
      drop("bot");
      continue;
    }
    if (e.type === "session_start") {
      drop("reserved"); // synthesized server-side, with enrichment the browser can't be trusted for
      continue;
    }

    let type = e.type;
    let category: string;
    if (ALWAYS_ALLOWED.has(type)) category = type === "identify" ? "identity" : "consent";
    else if (cfg.events[type]) category = cfg.events[type];
    else if (EVENT_CATEGORY[type]) {
      drop("category_disabled");
      continue;
    } else if (cfg.events.custom) {
      category = "custom";
    } else {
      drop("category_disabled");
      continue;
    }
    if (!consentOk) {
      drop(consentDrop);
      continue;
    }

    const ts = parseTs(e.ts, skew, now);
    if (ts === null) {
      drop("invalid");
      continue;
    }
    const url = scrubUrl(e.url ?? env.ctx?.url);
    const payload = scrubPayload(e.payload);
    if (category === "custom") {
      payload.name = scrubText(String((e.payload?.name as string) ?? type), 80);
      type = "custom";
    }
    if (typeof payload.path !== "string") {
      const pth = pathOf(url);
      if (pth) payload.path = stripBase(pth, env.ctx?.base);
    }
    if (e.type === "identify" && e.traits) {
      traits = { phone: normalizePhone(e.traits.phone ?? ""), email: normalizeEmail(e.traits.email ?? "") };
    }
    if (e.type === "form_submit" && e.lead) {
      payload.lead_form = true;
      payload.fields = Object.keys(e.lead).filter((k) => /^[a-z][a-z0-9_]{0,40}$/i.test(k)).slice(0, 20);
    }
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) {
      drop("too_large");
      continue;
    }
    rows.push({ event_id: e.event_id.toLowerCase(), tenant_id: tenant.id, anon_id: anonId!, session_id: session.id, event_type: type, category, url, payload, ts: new Date(ts).toISOString() });
  }

  // ── lead intake inputs (resolved before the tx; the intake call itself happens after it)
  let leadInput: LeadInput | null = null;
  let leadInvalid: string | null = null;
  let leadConsent: boolean | undefined;
  if (leadEvent?.lead) {
    const m = leadFromFields(leadEvent.lead);
    leadConsent = m.consentGiven;
    const validPhone = !!m.phone && /^\+\d{8,15}$/.test(m.phone);
    if (!validPhone && !m.email) leadInvalid = "A valid phone number or email is required";
    else {
      const { consentGiven, ...rest } = m;
      void consentGiven;
      leadInput = {
        ...rest,
        phone: validPhone ? m.phone : undefined,
        anonId: consentOk ? anonId : null,
        source: "web_form",
        utm: utmFrom(env.ctx?.entry_url ?? env.ctx?.url),
        consentLeadFollowup: leadConsent ?? env.consent?.lead_followup ?? false,
      };
    }
  }

  const clientAccepted = rows.length;
  let synthesized = 0;
  let inserted = 0;
  if (rows.length || leadInput) {
    const selfHost = (opts.selfHost ?? "").replace(/:\d+$/, "");
    await tx([tenant.id], async (q) => {
      if (rows.length) {
        // Server-side session start: context the browser shouldn't be trusted to report.
        if (!session.started) {
          session.started = true;
          if (cfg.events.session_start) {
            const { device, browser, os } = parseUA(ua);
            const geo = geoFromHeaders(headers);
            const entry = scrubUrl(env.ctx?.entry_url ?? env.ctx?.url ?? rows[0].url);
            const refRaw = env.ctx?.entry_ref ?? env.ctx?.ref ?? "";
            const referrer = refRaw && !sameSite(refRaw, tenant.domain, selfHost) ? scrubUrl(refRaw) ?? "" : "";
            const utm = utmFrom(entry);
            const prior = await q.one(`select 1 from event_raw where tenant_id = $1 and anon_id = $2 and session_id <> $3 limit 1`, [tenant.id, anonId, session.id]);
            const first = rows.reduce((m, r) => (r.ts < m ? r.ts : m), rows[0].ts);
            rows.unshift({
              event_id: crypto.randomUUID(), tenant_id: tenant.id, anon_id: anonId!, session_id: session.id, event_type: "session_start", category: "session",
              url: entry, ts: new Date(Date.parse(first) - 1).toISOString(),
              payload: {
                device, browser, os, ...geo,
                utm_source: utm.utm_source ?? null, utm_medium: utm.utm_medium ?? null, utm_campaign: utm.utm_campaign ?? null,
                utm_term: utm.utm_term ?? null, utm_content: utm.utm_content ?? null,
                referrer, landing_page: stripBase(pathOf(entry) ?? "/", env.ctx?.base), is_new: !prior,
                lang: env.ctx?.lang ? scrubText(env.ctx.lang, 35) : null, screen_w: typeof env.ctx?.sw === "number" ? Math.round(env.ctx.sw) : null,
              },
            });
            synthesized = 1;
          }
        }
        const res = await q.q<{ event_id: string }>(
          `insert into event_raw (event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts)
           select event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts
             from jsonb_to_recordset($1::jsonb) as x(event_id uuid, tenant_id uuid, anon_id text, session_id text, event_type text, category text, url text, payload jsonb, ts timestamptz)
            -- the primary key is (event_id, ts) because of partitioning, and a clamped ts can differ between
            -- deliveries, so dedupe on event_id alone (served by the PK index, event_id leading)
            where not exists (select 1 from event_raw e where e.event_id = x.event_id)
           on conflict do nothing returning event_id`,
          [JSON.stringify(rows)],
        );
        inserted = res.length;
        const tsList = rows.map((r) => r.ts).sort();
        await q.q(
          `insert into visitors (tenant_id, anon_id, first_seen, last_seen) values ($1,$2,$3,$4)
           on conflict (tenant_id, anon_id) do update set first_seen = least(visitors.first_seen, excluded.first_seen), last_seen = greatest(visitors.last_seen, excluded.last_seen)`,
          [tenant.id, anonId, tsList[0], tsList[tsList.length - 1]],
        );
      }
      if (consentOk && anonId) {
        if (traits && (traits.phone || traits.email)) await linkIdentity(q, tenant.id, anonId, traits, "identify");
        if (leadInput) await linkIdentity(q, tenant.id, anonId, { phone: leadInput.phone ?? null, email: leadInput.email ?? null }, "web_form");
      }
      // An explicit dealer-follow-up checkbox on the form is itself a consent record. With a known visitor
      // the lead intake records it against their anon id; without one it is kept against this session.
      if (leadInput && leadConsent !== undefined && !(consentOk && anonId)) {
        const subject = `s:${session.id}`;
        await q.q(
          `insert into consent_records (tenant_id, anon_id, category, granted, notice_version, source) values ($1,$2,'lead_followup',$3,$4,'form')`,
          [tenant.id, subject, leadConsent, cfg.noticeVersion],
        );
      }
    });
  }

  // A re-sent event (same event_id) is accepted again but not stored again: retries are idempotent.
  // The server-synthesized session_start (random id, always new) is not part of the client's count.
  const accepted = clientAccepted;
  const newClientRows = Math.max(0, inserted - synthesized);
  const duplicates = Math.max(0, accepted - newClientRows);

  let lead: BatchResult["lead"];
  if (leadInvalid) lead = { status: "invalid", message: leadInvalid };
  else if (leadInput) lead = await createLeadSafe(tenant.id, leadInput, opts.leadWaitMs);

  const droppedN = Object.values(reasons).reduce((a, b) => a + (b ?? 0), 0);
  recordOutcome(tenant.id, newClientRows, reasons as Record<string, number>);
  if (inserted > 0) scheduleRollup(tenant.id);
  return { accepted, duplicates, dropped: droppedN, reasons, lead, session, consent: consentOk };
}

// ───────────── consent ─────────────

export const ConsentBody = z.object({
  notice_version: z.number().int().min(0),
  /** experience is optional for SDKs and integrations that predate the Experience analytics purpose */
  choices: z.object({ analytics: z.boolean(), marketing: z.boolean(), lead_followup: z.boolean(), experience: z.boolean().optional() }),
  source: z.enum(["banner", "preferences", "api"]).optional(),
});
export type ConsentInput = z.infer<typeof ConsentBody>;

export type ConsentResult = {
  /** durable id to set as _aud_id (only when analytics is granted) */
  anonId: string | null;
  /** true when an existing identity cookie must be deleted (analytics refused/withdrawn) */
  clearId: boolean;
  session: { id: string; started: boolean };
  noticeVersion: number;
};

export class ConsentVersionError extends Error {}

/**
 * Record one consent decision: a row per purpose with the notice version the visitor saw.
 * Refusals are rows too (granted = false), and a refusal after a grant stamps withdrawn_at on the
 * earlier grants. A durable anon id exists only while analytics consent is granted; a refusal from
 * a visitor without one is recorded against their current session ("s:<session id>").
 */
export async function recordConsent(
  ctx: { tenant: IngestTenant; cfg: IngestConfig; anonId: string | null; session: { id: string; started: boolean } | null },
  input: ConsentInput,
): Promise<ConsentResult> {
  const { tenant, cfg } = ctx;
  if (input.notice_version > cfg.noticeVersion) throw new ConsentVersionError(`Unknown notice version ${input.notice_version}`);
  const session = ctx.session ?? { id: newSessionId(), started: false };
  const granted = input.choices.analytics;
  const anonId = granted ? ctx.anonId ?? newAnonId() : null;
  const subject = anonId ?? ctx.anonId ?? `s:${session.id}`;
  const source = input.source ?? "banner";

  await tx([tenant.id], async (q) => {
    let analyticsRecord: string | null = null;
    const purposes = ["analytics", "marketing", "lead_followup", ...(input.choices.experience === undefined ? [] : ["experience" as const])] as const;
    for (const purpose of purposes) {
      // Experience analytics rides on the analytics identity: without analytics it is recorded as refused.
      const ok = purpose === "experience" ? !!input.choices.experience && input.choices.analytics : !!input.choices[purpose];
      if (!ok) {
        await q.q(
          `update consent_records set withdrawn_at = now()
            where tenant_id = $1 and anon_id = $2 and category = $3 and granted and withdrawn_at is null`,
          [tenant.id, subject, purpose],
        );
      }
      const r = await q.one<{ id: string }>(
        `insert into consent_records (tenant_id, anon_id, category, granted, notice_version, source) values ($1,$2,$3,$4,$5,$6) returning id`,
        [tenant.id, subject, purpose, ok, input.notice_version, source],
      );
      if (purpose === "analytics") analyticsRecord = r!.id;
    }
    if (anonId) {
      await q.q(
        `insert into visitors (tenant_id, anon_id, consent_id) values ($1,$2,$3)
         on conflict (tenant_id, anon_id) do update set consent_id = excluded.consent_id, last_seen = greatest(visitors.last_seen, now())`,
        [tenant.id, anonId, analyticsRecord],
      );
      await q.q(
        `insert into event_raw (event_id, tenant_id, anon_id, session_id, event_type, category, payload, ts)
         values ($1,$2,$3,$4,'consent_update','consent',$5,now())`,
        [crypto.randomUUID(), tenant.id, anonId, session.id, JSON.stringify({ ...input.choices, notice_version: input.notice_version, source })],
      );
    } else if (ctx.anonId) {
      await q.q(`update visitors set consent_id = null where tenant_id = $1 and anon_id = $2`, [tenant.id, ctx.anonId]);
    }
  });

  consentCache.set(`${tenant.id}:${subject}`, { ok: granted, at: Date.now() });
  if (ctx.anonId) consentCache.set(`${tenant.id}:${ctx.anonId}`, { ok: granted, at: Date.now() });
  const xp = granted && !!input.choices.experience;
  xpCache.set(`${tenant.id}:${subject}`, { ok: xp, at: Date.now() });
  if (ctx.anonId) xpCache.set(`${tenant.id}:${ctx.anonId}`, { ok: xp, at: Date.now() });
  if (anonId) scheduleRollup(tenant.id);
  return { anonId, clearId: !granted && !!ctx.anonId, session, noticeVersion: cfg.noticeVersion };
}

// ───────────── live feed ─────────────

export async function recentEvents(tenantId: string) {
  return tx([tenantId], async (q) => {
    const events = await q.q<{ event_type: string; category: string; anon_id: string; path: string | null; received_at: Date; ts: Date }>(
      `select event_type, category, anon_id, coalesce(payload->>'path', payload->>'landing_page', url) as path, received_at, ts
         from event_raw where tenant_id = $1 and received_at > now() - interval '2 days'
        order by received_at desc limit 50`,
      [tenantId],
    );
    const counts = await q.one<{ last5m: number; last24h: number; visitors5m: number }>(
      `select count(*) filter (where received_at > now() - interval '5 minutes')::int last5m,
              count(*)::int last24h,
              count(distinct anon_id) filter (where received_at > now() - interval '5 minutes')::int visitors5m
         from event_raw where tenant_id = $1 and received_at > now() - interval '24 hours'`,
      [tenantId],
    );
    return {
      events: events.map((e) => ({
        eventType: e.event_type,
        category: e.category,
        anonId: e.anon_id.length > 10 ? `${e.anon_id.slice(0, 8)}…` : e.anon_id,
        path: e.path ? e.path.slice(0, 200) : null,
        receivedAt: new Date(e.received_at).toISOString(),
        ts: new Date(e.ts).toISOString(),
      })),
      counts: counts ?? { last5m: 0, last24h: 0, visitors5m: 0 },
    };
  });
}
