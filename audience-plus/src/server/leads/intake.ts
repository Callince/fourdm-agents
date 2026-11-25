import "server-only";
import crypto from "node:crypto";
import { tx } from "@/server/db";
import { providerKey, resolveRoute } from "@/server/llm";
import { scoreLead } from "./qualify";
import { attachBehaviourToLead } from "@/server/behaviour/lead-link";
import { routeLead } from "./routing";

/**
 * Lead intake (§8) — the one entry point for web forms, WhatsApp, IVR and manual entry.
 * normalise contact → identity (sha256 of normalised values) → dedupe repeat enquiries
 * (same identity within 7 days) → rules score (fast, synchronous) → route → async model re-score.
 */

export type LeadInput = {
  anonId?: string | null;
  name?: string;
  phone?: string;
  email?: string;
  city?: string;
  region?: string;
  pincode?: string;
  productInterest?: string;
  message?: string;
  source: string;
  utm?: Record<string, string | null>;
  consentLeadFollowup?: boolean;
  /** preferred test-ride / visit date (YYYY-MM-DD) */
  preferredDate?: string | null;
  /** who created it (manual entry): user email; defaults to the source */
  actor?: string;
};

export type LeadCreated = {
  id: string; combinedScore: number | null; band: string | null; dealerName: string | null; repeat?: boolean; routingFlag?: string | null;
  /** The behaviour layer's view of the session that produced this lead; null when capture is off. */
  behaviour?: { eqi: number | undefined; propensity: number | null | undefined; k: number | null | undefined } | null;
};

export class LeadInputError extends Error {
  constructor(message: string, public field?: string) {
    super(message);
  }
}

const sha = (s: string) => crypto.createHash("sha256").update(s.trim().toLowerCase()).digest("hex");

/** E.164 with +91 as the default country. Returns null when it can't be a phone number. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const plus = s.startsWith("+") || s.startsWith("00");
  let d = s.replace(/\D/g, "");
  if (s.startsWith("00")) d = d.slice(2);
  if (plus) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10 && /^[6-9]/.test(d)) return `+91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `+91${d.slice(1)}`;
  if (d.length === 12 && d.startsWith("91")) return `+${d}`;
  if (d.length === 10) return `+91${d}`;
  return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = String(raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null;
}

const clean = (s: string | null | undefined, max = 200) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

export async function createLead(tenantId: string, input: LeadInput): Promise<LeadCreated> {
  const phone = normalizePhone(input.phone);
  const email = normalizeEmail(input.email);
  if (input.phone && !phone && !email) throw new LeadInputError("That phone number doesn't look valid", "phone");
  if (input.email && !email && !phone) throw new LeadInputError("That email address doesn't look valid", "email");
  if (!phone && !email) throw new LeadInputError("A lead needs a phone number or an email", "phone");
  const anonId = clean(input.anonId, 120);
  const source = clean(input.source, 40) ?? "web_form";
  const actor = input.actor ?? source;
  const message = clean(input.message, 2000);
  const preferredDate = input.preferredDate && /^\d{4}-\d{2}-\d{2}/.test(input.preferredDate) ? input.preferredDate.slice(0, 10) : null;
  const pincode = clean(input.pincode, 10)?.replace(/\D/g, "") || null;

  // 1 ── identity, consent, dedupe, insert — one tx
  const res = await tx([tenantId], async (q) => {
    let identity = await q.one<{ id: string }>(
      `select id from identities where tenant_id = $1 and ((phone = $2::text and $2::text is not null) or (email = $3::text and $3::text is not null))
        order by (phone = $2::text) desc nulls last limit 1`,
      [tenantId, phone, email],
    );
    if (!identity) {
      identity = await q.one<{ id: string }>(
        `insert into identities (tenant_id, phone, email, phone_sha256, email_sha256) values ($1,$2,$3,$4,$5)
         on conflict (tenant_id, phone) where phone is not null do update set email = coalesce(identities.email, excluded.email), email_sha256 = coalesce(identities.email_sha256, excluded.email_sha256)
         returning id`,
        [tenantId, phone, email, phone ? sha(phone) : null, email ? sha(email) : null],
      );
    } else {
      // fill in whichever identifier was missing, unless another identity already owns it
      await q.q(
        `update identities i set
           phone = coalesce(i.phone, case when not exists (select 1 from identities x where x.tenant_id = $1 and x.phone = $3::text) then $3::text end),
           phone_sha256 = coalesce(i.phone_sha256, case when not exists (select 1 from identities x where x.tenant_id = $1 and x.phone = $3::text) then $4::text end),
           email = coalesce(i.email, case when not exists (select 1 from identities x where x.tenant_id = $1 and x.email = $5::text) then $5::text end),
           email_sha256 = coalesce(i.email_sha256, case when not exists (select 1 from identities x where x.tenant_id = $1 and x.email = $5::text) then $6::text end)
         where i.tenant_id = $1 and i.id = $2`,
        [tenantId, identity.id, phone, phone ? sha(phone) : null, email, email ? sha(email) : null],
      );
    }
    const identityId = identity!.id;
    if (anonId) {
      await q.q(`insert into identity_links (tenant_id, identity_id, anon_id, source) values ($1,$2,$3,$4) on conflict do nothing`, [tenantId, identityId, anonId, source]);
      await q.q(`update visitors set identity_id = $3 where tenant_id = $1 and anon_id = $2`, [tenantId, anonId, identityId]);
    }
    if (input.consentLeadFollowup != null && anonId) {
      const nv = await q.one<{ v: number }>(`select coalesce(notice_version, 0) v from tenant_event_config where tenant_id = $1`, [tenantId]);
      await q.q(
        `insert into consent_records (tenant_id, anon_id, category, granted, notice_version, source) values ($1,$2,'lead_followup',$3,$4,$5)`,
        [tenantId, anonId, input.consentLeadFollowup, nv?.v ?? 0, `lead_${source}`],
      );
    }

    // Repeat enquiry from the same person within 7 days → bump the open lead instead of duplicating it.
    const dup = await q.one<{ id: string; message: string | null; status: string }>(
      `select id, message, status from leads
        where tenant_id = $1 and identity_id = $2 and created_at >= now() - interval '7 days' and status not in ('won','lost')
        order by created_at desc limit 1`,
      [tenantId, identityId],
    );
    if (dup) {
      await q.q(
        `update leads set repeat_count = repeat_count + 1, last_enquiry_at = now(), updated_at = now(),
                message = case when coalesce(message, '') = '' then $3::text when $3::text is null or position($3::text in message) > 0 then message else message || E'\n— ' || $3::text end,
                product_interest = coalesce(product_interest, $4::text), preferred_date = coalesce($5::date, preferred_date),
                anon_id = coalesce(anon_id, $6::text), city = coalesce(city, $7::text), region = coalesce(region, $8::text), pincode = coalesce(pincode, $9::text),
                email = coalesce(email, $10::text), phone = coalesce(phone, $11::text),
                followup_consent = coalesce($12::boolean, followup_consent)
          where tenant_id = $1 and id = $2`,
        [tenantId, dup.id, message, clean(input.productInterest, 120), preferredDate, anonId, clean(input.city, 80), clean(input.region, 80), pincode, email, phone, input.consentLeadFollowup ?? null],
      );
      await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'repeat_enquiry',$3,$4)`, [
        tenantId, dup.id, JSON.stringify({ source, message, productInterest: input.productInterest ?? null, anonId }), actor,
      ]);
      return { id: dup.id, repeat: true, status: dup.status };
    }

    const lead = await q.one<{ id: string }>(
      `insert into leads (tenant_id, anon_id, identity_id, name, phone, email, city, region, pincode, product_interest, message, source, utm,
                          followup_consent, preferred_date, last_enquiry_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date, now()) returning id`,
      [tenantId, anonId, identityId, clean(input.name, 120), phone, email, clean(input.city, 80), clean(input.region, 80), pincode,
        clean(input.productInterest, 120), message, source, JSON.stringify(input.utm ?? {}), input.consentLeadFollowup ?? null, preferredDate],
    );
    await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'created',$3,$4)`, [
      tenantId, lead!.id, JSON.stringify({ source, utm: input.utm ?? {}, hasAnon: !!anonId }), actor,
    ]);
    return { id: lead!.id, repeat: false, status: "new" };
  });

  // 2 ── rules score (fast; no network). The behaviour layer's view of the session is attached
  // first so it is on the lead before anyone reads it; it never blocks or fails intake.
  const behaviour = await attachBehaviourToLead(tenantId, res.id);
  const score = await scoreLead(tenantId, res.id, { allowLLM: false });

  // 3 ── route (new leads, or a repeat that is still parked)
  const routed = await tx([tenantId], async (q) => {
    const cur = await q.one<{ status: string; dealer_id: string | null; routing_flag: string | null }>(`select status, dealer_id, routing_flag from leads where tenant_id = $1 and id = $2`, [tenantId, res.id]);
    if (cur && cur.status === "new") return routeLead(q, tenantId, res.id, { actor: "system" });
    return null;
  });
  const dealerName = routed?.routed
    ? routed.dealerName
    : (await tx([tenantId], (q) => q.one<{ name: string }>(`select d.name from leads l join dealers d on d.id = l.dealer_id where l.tenant_id = $1 and l.id = $2`, [tenantId, res.id])))?.name ?? null;

  // 4 ── model re-score in the background when a key exists (updates the lead when done)
  void rescoreInBackground(tenantId, res.id);

  return {
    id: res.id,
    combinedScore: score.combined,
    band: score.band,
    behaviour: behaviour.attached ? { eqi: behaviour.eqi, propensity: behaviour.propensity, k: behaviour.k } : null,
    dealerName,
    repeat: res.repeat,
    routingFlag: routed && !routed.routed ? routed.flag : null,
  };
}

async function rescoreInBackground(tenantId: string, leadId: string) {
  try {
    const route = await resolveRoute(tenantId, "lead_scoring");
    if (!(await providerKey(tenantId, route.provider))) return;
    const r = await scoreLead(tenantId, leadId, { allowLLM: true });
    if (r.llmError) console.warn(`[leads] model re-score failed for ${leadId}: ${r.llmError}`);
  } catch (e) {
    console.error(`[leads] background re-score failed for ${leadId}:`, e);
  }
}
