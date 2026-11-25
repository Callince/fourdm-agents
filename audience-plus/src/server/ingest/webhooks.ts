import "server-only";
import crypto from "node:crypto";
import { tx } from "@/server/db";
import { getCredential } from "@/server/vault";
import type { IngestConfig, IngestTenant } from "./tenant";
import { anonForIdentity, linkIdentity, normalizeEmail, normalizePhone, stableUuid } from "./identity";
import { recordOutcome, scheduleRollup } from "./live";
import { createLeadSafe, type LeadInput, type LeadOutcome } from "./leads";

/**
 * Server-to-server channels (WhatsApp Cloud API, IVR/missed-call providers, Meta lead ads, Google
 * lead forms) normalized into `communication` events on the same identity layer, plus a lead.
 * Deliveries are idempotent: each event id is derived from the provider's own message/lead id,
 * so a retried webhook neither duplicates the event nor creates a second lead.
 */

export type WebhookSource = "whatsapp" | "ivr" | "ads";

export type NormalizedItem = {
  providerId: string;
  eventType: string;
  ts: Date;
  payload: Record<string, unknown>;
  phone: string | null;
  email: string | null;
  lead: Omit<LeadInput, "anonId" | "phone" | "email"> | null;
  /** WhatsApp/IVR contacts repeat; only the first contact in this window opens a lead */
  leadDedupeDays: number;
};

// ───────────── signatures ─────────────

export function hmacHex(secret: string, raw: string) {
  return crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
}

/** Constant-time check of a "sha256=<hex>" header against HMAC-SHA256(secret, raw body). */
export function verifySignature(secret: string | null | undefined, raw: string, header: string | null): boolean {
  if (!secret || !header) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const want = Buffer.from(hmacHex(secret, raw), "hex");
  const got = Buffer.from(m[1].toLowerCase(), "hex");
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export function safeEqual(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false;
  const x = crypto.createHash("sha256").update(a).digest();
  const y = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

export async function whatsappSecrets(tenantId: string): Promise<{ verifyToken: string | null; appSecret: string | null }> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "whatsapp_bsp")).catch(() => null);
  return { verifyToken: c?.secret.verify_token || null, appSecret: c?.secret.app_secret || null };
}

// ───────────── normalizers (pure) ─────────────

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown, max = 300) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");
const tsOf = (v: unknown): Date => {
  if (typeof v === "number" || (typeof v === "string" && /^\d{9,13}$/.test(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n);
  }
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t) : new Date();
};

/** Meta WhatsApp Cloud API: entry[].changes[].value.{contacts, messages}. Status callbacks are ignored. */
export function normalizeWhatsApp(body: unknown): NormalizedItem[] {
  const out: NormalizedItem[] = [];
  for (const entry of arr(obj(body).entry)) {
    for (const change of arr(obj(entry).changes)) {
      const value = obj(obj(change).value);
      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) names.set(s(obj(c).wa_id), s(obj(obj(c).profile).name, 120));
      for (const m of arr(value.messages)) {
        const msg = obj(m);
        const from = s(msg.from, 20);
        const id = s(msg.id, 200);
        if (!from || !id) continue;
        const type = s(msg.type, 30) || "text";
        const text =
          type === "text" ? s(obj(msg.text).body, 1500)
          : type === "button" ? s(obj(msg.button).text, 300)
          : type === "interactive" ? s(obj(obj(msg.interactive).button_reply).title || obj(obj(msg.interactive).list_reply).title, 300)
          : "";
        const referral = obj(msg.referral); // click-to-WhatsApp ads carry the source ad here
        out.push({
          providerId: `wa:${id}`,
          eventType: "whatsapp_inbound",
          ts: tsOf(msg.timestamp),
          payload: {
            channel: "whatsapp", message_type: type, has_text: !!text,
            ...(referral.source_id ? { ad_id: s(referral.source_id, 60), ad_source: s(referral.source_type, 30) } : {}),
          },
          phone: normalizePhone(`+${from}`),
          email: null,
          lead: {
            name: names.get(from) || undefined,
            message: text || undefined,
            source: "whatsapp",
            utm: referral.source_id ? { utm_source: "meta", utm_medium: "click_to_whatsapp", utm_campaign: s(referral.source_id, 60) } : { utm_source: "whatsapp", utm_medium: "chat" },
            consentLeadFollowup: true,
          },
          leadDedupeDays: 7,
        });
      }
    }
  }
  return out;
}

/**
 * IVR / missed-call providers (generic JSON; one object or { calls: [...] }):
 * { call_id, caller, called?, status: "answered"|"missed"|…, duration_s?, started_at?, city?, product?, keypress? }
 */
export function normalizeIvr(body: unknown): NormalizedItem[] {
  const b = obj(body);
  const calls = Array.isArray(b.calls) ? b.calls : [b];
  const out: NormalizedItem[] = [];
  for (const c of calls) {
    const call = obj(c);
    const id = s(call.call_id ?? call.id ?? call.uuid, 200);
    const phone = normalizePhone(s(call.caller ?? call.from ?? call.caller_number, 40));
    if (!id || !phone) continue;
    const status = s(call.status, 30).toLowerCase() || "unknown";
    out.push({
      providerId: `ivr:${id}`,
      eventType: "callback_request",
      ts: tsOf(call.started_at ?? call.timestamp ?? call.start_time),
      payload: { channel: "ivr", call_status: status, duration_s: Number(call.duration_s ?? call.duration) || 0, keypress: s(call.keypress, 10) || undefined, product: s(call.product, 80) || undefined },
      phone,
      email: null,
      lead: {
        city: s(call.city, 80) || undefined,
        productInterest: s(call.product, 120) || undefined,
        message: `${status === "missed" ? "Missed call" : "IVR call"}${call.keypress ? ` (pressed ${s(call.keypress, 10)})` : ""}`,
        source: "ivr",
        utm: { utm_source: "ivr", utm_medium: "phone", utm_campaign: s(call.called ?? call.campaign, 60) || null },
        consentLeadFollowup: true,
      },
      leadDedupeDays: 7,
    });
  }
  return out;
}

const FIELD_ALIASES: Record<string, keyof Omit<LeadInput, "source" | "utm" | "anonId" | "consentLeadFollowup"> | "phone" | "email" | "first" | "last"> = {
  full_name: "name", name: "name", first_name: "first", last_name: "last", phone_number: "phone", phone: "phone", mobile: "phone",
  email: "email", city: "city", state: "region", province: "region", region: "region", zip_code: "pincode", post_code: "pincode",
  postal_code: "pincode", pincode: "pincode", vehicle: "productInterest", model: "productInterest", product: "productInterest",
  message: "message", comments: "message",
};

function mapFields(pairs: [string, string][]) {
  const o: Record<string, string> = {};
  const extra: string[] = [];
  for (const [kRaw, v] of pairs) {
    if (!v) continue;
    const k = kRaw.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const t = FIELD_ALIASES[k];
    if (t) o[t] = o[t] ? o[t] : v;
    else if (extra.length < 6) extra.push(`${kRaw}: ${v}`.slice(0, 200));
  }
  if (!o.name && (o.first || o.last)) o.name = [o.first, o.last].filter(Boolean).join(" ");
  return { o, extra };
}

/**
 * Lead ads. Google lead form webhook ({ lead_id, user_column_data: [{ column_id, string_value }], campaign_id, gcl_id, google_key })
 * and Meta leads with field_data ({ leadgen_id | id, field_data: [{ name, values: [] }], ad_id, form_id, campaign_name }).
 * A raw Meta page notification (entry[].changes[] field "leadgen") only carries leadgen_id — see pendingMetaLeadIds().
 */
export function normalizeAds(body: unknown): NormalizedItem[] {
  const b = obj(body);
  const out: NormalizedItem[] = [];
  const push = (network: "google" | "meta", id: string, pairs: [string, string][], ts: unknown, meta: Obj) => {
    const { o, extra } = mapFields(pairs);
    const phone = normalizePhone(o.phone ?? "");
    const email = normalizeEmail(o.email ?? "");
    if (!id || (!phone && !email)) return;
    out.push({
      providerId: `${network}_lead:${id}`,
      eventType: "ad_lead_submit",
      ts: tsOf(ts),
      payload: { channel: network === "google" ? "google_lead_form" : "meta_lead_ads", form_id: s(meta.form_id, 60) || undefined, campaign: s(meta.campaign, 120) || undefined, ad_id: s(meta.ad_id, 60) || undefined, is_test: meta.is_test === true || undefined },
      phone,
      email,
      lead: {
        name: o.name, city: o.city, region: o.region, pincode: o.pincode, productInterest: o.productInterest,
        message: [o.message, ...extra].filter(Boolean).join("\n") || undefined,
        source: network === "google" ? "google_lead_form" : "meta_lead_ads",
        utm: { utm_source: network, utm_medium: network === "google" ? "cpc" : "paid_social", utm_campaign: s(meta.campaign, 120) || null },
        consentLeadFollowup: true,
      },
      leadDedupeDays: 0,
    });
  };
  if (Array.isArray(b.user_column_data)) {
    const pairs = b.user_column_data.map((c) => {
      const col = obj(c);
      return [s(col.column_id || col.column_name, 60), s(col.string_value, 500)] as [string, string];
    });
    push("google", s(b.lead_id, 120), pairs, Date.now(), { form_id: b.form_id, campaign: b.campaign_id, ad_id: b.creative_id, is_test: b.is_test });
  }
  const metaLeads = Array.isArray(b.leads) ? b.leads : Array.isArray(b.field_data) ? [b] : [];
  for (const l of metaLeads) {
    const lead = obj(l);
    const pairs = arr(lead.field_data).map((f) => [s(obj(f).name, 60), s(arr(obj(f).values)[0], 500)] as [string, string]);
    push("meta", s(lead.leadgen_id ?? lead.id, 120), pairs, lead.created_time, { form_id: lead.form_id, campaign: lead.campaign_name ?? lead.campaign_id, ad_id: lead.ad_id });
  }
  return out;
}

/** Raw Meta leadgen notifications that need a Graph API fetch for their field data. */
export function pendingMetaLeadIds(body: unknown): { leadgenId: string; formId: string; adId: string }[] {
  const ids: { leadgenId: string; formId: string; adId: string }[] = [];
  for (const entry of arr(obj(body).entry))
    for (const change of arr(obj(entry).changes)) {
      const c = obj(change);
      if (c.field !== "leadgen") continue;
      const v = obj(c.value);
      if (v.leadgen_id) ids.push({ leadgenId: s(v.leadgen_id, 60), formId: s(v.form_id, 60), adId: s(v.ad_id, 60) });
    }
  return ids;
}

/** Fetch field data for raw Meta leadgen ids with the tenant's Marketing API token (outside any tx). */
export async function fetchMetaLeads(tenantId: string, ids: { leadgenId: string; formId: string; adId: string }[]) {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "meta_ads"));
  if (!cred?.secret.access_token) {
    await tx([tenantId], (q) =>
      q.q(
        `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'ingest','warning',$2,$3,'/settings','ingest:meta_leadgen_token')
         on conflict do nothing`,
        [tenantId, "Meta lead ads can't be fetched", "A Meta lead-ads webhook arrived without field data and no Meta Marketing API token is saved. Add it in Settings → Credentials."],
      ),
    );
    return { leads: [] as Obj[], error: "Meta Marketing API token missing — add it in Settings → Credentials" };
  }
  const v = cred.secret.api_version || "v21.0";
  const leads: Obj[] = [];
  const errors: string[] = [];
  for (const id of ids.slice(0, 20)) {
    try {
      const r = await fetch(`https://graph.facebook.com/${v}/${encodeURIComponent(id.leadgenId)}?fields=created_time,field_data,ad_id,form_id,campaign_name`, {
        headers: { authorization: `Bearer ${cred.secret.access_token}` },
        signal: AbortSignal.timeout(8000),
      });
      const j = obj(await r.json().catch(() => ({})));
      if (!r.ok) errors.push(s(obj(j.error).message, 200) || `HTTP ${r.status}`);
      else leads.push({ ...j, leadgen_id: id.leadgenId, form_id: j.form_id ?? id.formId, ad_id: j.ad_id ?? id.adId });
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { leads, error: errors.length ? errors.join("; ") : null };
}

// ───────────── ingest ─────────────

export type WebhookResult = { received: number; stored: number; duplicates: number; leads: (LeadOutcome & { providerId: string })[]; skippedCategory: boolean };

export async function ingestWebhookItems(tenant: IngestTenant, cfg: IngestConfig, items: NormalizedItem[]): Promise<WebhookResult> {
  const storeEvents = cfg.enabled.includes("communication");
  const toLead: { item: NormalizedItem; anonId: string | null }[] = [];
  let stored = 0;
  let fresh = 0;
  await tx([tenant.id], async (q) => {
    for (const it of items) {
      const identityId = await linkIdentity(q, tenant.id, null, { phone: it.phone, email: it.email }, it.lead?.source ?? "webhook");
      const linked = identityId ? await anonForIdentity(q, tenant.id, identityId) : null;
      // Offline contacts without a consented web visitor get an identity-anchored id, never a new cookie.
      const anon = linked ?? (identityId ? `i_${identityId.replace(/-/g, "").slice(0, 20)}` : `x_${stableUuid(it.providerId).slice(0, 8)}`);
      // Record the identity → anon link for the identity-anchored id we just invented. Both
      // eraseSubject and buildAudience traverse identity_links, so without this row a WhatsApp or
      // IVR-only contact's events survive an erasure by phone and the contact can never be
      // activated. Cheap and idempotent.
      if (!linked && identityId) {
        await q.q(`insert into identity_links (tenant_id, identity_id, anon_id, source) values ($1,$2,$3,$4) on conflict do nothing`, [
          tenant.id,
          identityId,
          anon,
          it.lead?.source ?? "webhook",
        ]);
      }
      const eventId = stableUuid(`${tenant.id}|${it.providerId}`);
      let isNew = true;
      if (storeEvents) {
        const r = await q.q(
          `insert into event_raw (event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts)
           select $1::uuid,$2::uuid,$3,$4,$5,'communication',null,$6::jsonb,$7::timestamptz
            where not exists (select 1 from event_raw e where e.event_id = $1::uuid)
           on conflict do nothing returning event_id`,
          [eventId, tenant.id, anon, `wh_${it.providerId.split(":")[0]}_${it.ts.toISOString().slice(0, 10)}_${anon.slice(-6)}`, it.eventType,
            JSON.stringify(Object.fromEntries(Object.entries(it.payload).filter(([, v]) => v !== undefined))), it.ts.toISOString()],
        );
        isNew = r.length > 0;
        stored += r.length;
      } else {
        // Category off: no event row, so idempotency falls back to "has this lead's phone/email come in before".
        isNew = !(await q.one(`select 1 from leads where tenant_id = $1 and source = $2 and (phone = $3 or email = $4) and created_at > now() - interval '1 day' limit 1`,
          [tenant.id, it.lead?.source ?? "", it.phone, it.email]));
      }
      if (isNew) fresh++;
      if (!isNew || !it.lead) continue;
      if (it.leadDedupeDays > 0 && it.phone) {
        const recent = await q.one(
          `select 1 from leads where tenant_id = $1 and phone = $2 and created_at > now() - make_interval(days => $3) limit 1`,
          [tenant.id, it.phone, it.leadDedupeDays],
        );
        if (recent) continue;
      }
      toLead.push({ item: it, anonId: linked });
    }
  });
  const leads: WebhookResult["leads"] = [];
  for (const { item, anonId } of toLead) {
    const r = await createLeadSafe(tenant.id, { ...item.lead!, anonId, phone: item.phone ?? undefined, email: item.email ?? undefined }, 10_000);
    leads.push({ ...r, providerId: item.providerId });
  }
  recordOutcome(tenant.id, stored, {});
  if (stored) scheduleRollup(tenant.id);
  return { received: items.length, stored, duplicates: items.length - fresh, leads, skippedCategory: !storeEvents };
}
