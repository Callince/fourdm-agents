import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { tx, type Q } from "@/server/db";
import { MIN_OUTCOMES, RETRAIN_EVERY, recordOutcome, scheduleRetrain } from "@/server/leads/outcomes";
import { normalizeEmail, normalizePhone, sha256 } from "@/server/ingest/identity";
import { bandForPrice, canonical, getOutcomeSettings, type OutcomeSettings } from "./settings";

/**
 * Shared matching + idempotency for externally-sourced outcomes (DMS/CRM webhook and CSV import).
 *   match order: lead_id (within the tenant) → normalized phone → normalized email (or their sha256),
 *   via identities (sha256) or the lead's own stored value; prefer an open lead, then one whose dealer
 *   matches dealer_ref, then the most recent. Idempotent on external_id (outcome_ingest). Rows that
 *   can't be matched land in outcome_inbox for a person to match by hand.
 * Every write goes through recordOutcome, so scoring retrains and Brand Uplift / Search-to-Sale see it.
 */

export const MAX_BATCH = 500;
const HEX64 = /^[0-9a-f]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (max: number) => z.union([z.string(), z.number()]).transform((v) => String(v).trim().slice(0, max)).optional().nullable();

export const OutcomeRow = z
  .object({
    lead_id: str(64),
    phone: str(40),
    email: str(254),
    phone_sha256: str(64),
    email_sha256: str(64),
    dealer_ref: str(120),
    status: z.string().trim().toLowerCase().pipe(z.enum(["won", "lost"], { message: "status must be 'won' or 'lost'" })),
    price: z.union([z.number(), z.string()]).optional().nullable(),
    price_band: str(60),
    closed_at: str(40),
    delivered_on: str(20),
    lost_reason: str(120),
    external_id: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1, "external_id is required").max(200)),
  })
  .refine((r) => !!(r.lead_id || r.phone || r.email || r.phone_sha256 || r.email_sha256), { message: "Needs lead_id, phone or email to match a lead", path: ["lead_id"] });
export type OutcomeRowIn = z.input<typeof OutcomeRow>;

export type RowResult = {
  index: number;
  externalId: string | null;
  result: "matched" | "unmatched" | "duplicate" | "invalid" | "error";
  leadId?: string | null;
  matchedBy?: string | null;
  message?: string;
  status?: "won" | "lost";
};

type Clean = {
  externalId: string; converted: boolean; priceBand: string | null; lostReason: string | null; closedAt: Date | null; deliveredOn: string | null;
  leadRef: string | null; phone: string | null; email: string | null; phoneSha: string | null; emailSha: string | null; dealerRef: string | null;
};

const parsePrice = (v: unknown) => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[₹,\s]/g, "").replace(/l(akh)?$/i, "e5"));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const parseDate = (v: string | null | undefined) => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && t < Date.now() + 864e5 && t > Date.now() - 3 * 365 * 864e5 ? new Date(t) : null;
};

function clean(r: z.output<typeof OutcomeRow>, s: OutcomeSettings): Clean | string {
  const won = r.status === "won";
  const price = parsePrice(r.price);
  if (r.price != null && r.price !== "" && price == null) return "price isn't a number";
  const band = won ? canonical(r.price_band, s.priceBands.map((b) => b.label)) ?? (price != null ? bandForPrice(price, s.priceBands) : null) : null;
  if (r.closed_at && !parseDate(r.closed_at)) return "closed_at isn't a valid recent date";
  if (r.delivered_on && !/^\d{4}-\d{2}-\d{2}$/.test(r.delivered_on)) return "delivered_on must be YYYY-MM-DD";
  const phone = normalizePhone(r.phone ?? "");
  const email = normalizeEmail(r.email ?? "");
  if (r.phone && !phone && !r.lead_id && !r.email) return "phone isn't a valid number";
  return {
    externalId: r.external_id,
    converted: won,
    priceBand: band,
    lostReason: won ? null : canonical(r.lost_reason, s.lostReasons),
    closedAt: parseDate(r.closed_at),
    deliveredOn: won && r.delivered_on ? r.delivered_on : null,
    leadRef: r.lead_id || null,
    phone, email,
    phoneSha: phone ? sha256(phone) : r.phone_sha256 && HEX64.test(r.phone_sha256) ? r.phone_sha256.toLowerCase() : null,
    emailSha: email ? sha256(email) : r.email_sha256 && HEX64.test(r.email_sha256) ? r.email_sha256.toLowerCase() : null,
    dealerRef: r.dealer_ref || null,
  };
}

const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)} ••••• •••${p.slice(-2)}` : null);
const maskEmail = (e: string | null) => (e ? e.replace(/^(.).*(@.*)$/, "$1•••$2") : null);

async function resolveDealer(q: Q, tenantId: string, ref: string | null): Promise<string | null> {
  if (!ref) return null;
  const r = await q.one<{ id: string }>(
    `select id from dealers where tenant_id = $1 and (id::text = $2 or lower(name) = lower($2) or lower(coalesce(email,'')) = lower($2)) order by active desc limit 1`,
    [tenantId, ref],
  );
  return r?.id ?? null;
}

/** Find the lead an outcome row belongs to (inside the caller's tx). */
export async function matchLead(q: Q, tenantId: string, c: Pick<Clean, "leadRef" | "phone" | "email" | "phoneSha" | "emailSha">, dealerId: string | null) {
  if (c.leadRef && UUID.test(c.leadRef)) {
    const l = await q.one<{ id: string }>(`select id from leads where tenant_id = $1 and id = $2`, [tenantId, c.leadRef]);
    if (l) return { leadId: l.id, by: "lead_id" };
  }
  const pick = (cond: string, clear: string | null, hash: string | null) =>
    q.one<{ id: string }>(
      `select l.id from leads l where l.tenant_id = $1 and l.created_at > now() - interval '400 days' and (${cond})
        order by (l.status not in ('won','lost')) desc, (l.dealer_id is not distinct from $3::uuid and $3::uuid is not null) desc, l.created_at desc limit 1`,
      [tenantId, clear, dealerId, hash],
    );
  if (c.phone || c.phoneSha) {
    const l = await pick(`($2::text is not null and l.phone = $2) or l.identity_id in (select id from identities where tenant_id = $1 and phone_sha256 = $4)
       or ($2::text is null and l.phone is not null and encode(sha256(convert_to(l.phone, 'UTF8')), 'hex') = $4)`, c.phone, c.phoneSha);
    if (l) return { leadId: l.id, by: "phone" };
  }
  if (c.email || c.emailSha) {
    const l = await pick(`($2::text is not null and lower(l.email) = $2) or l.identity_id in (select id from identities where tenant_id = $1 and email_sha256 = $4)
       or ($2::text is null and l.email is not null and encode(sha256(convert_to(lower(trim(l.email)), 'UTF8')), 'hex') = $4)`, c.email, c.emailSha);
    if (l) return { leadId: l.id, by: "email" };
  }
  return null;
}

/** Write one matched outcome through recordOutcome, plus the parts recordOutcome doesn't take (delivery date, real close date). */
async function writeOutcome(tenantId: string, leadId: string, c: Clean, actor: string, source: string) {
  // Batch mode: no per-row retrain (one scheduleRetrain after the batch); real close date for time-to-close.
  const r = await recordOutcome(
    tenantId, leadId,
    c.converted ? { converted: true, priceBand: c.priceBand, note: `${source} ${c.externalId}` } : { converted: false, lostReason: c.lostReason, note: `${source} ${c.externalId}` },
    actor,
    { retrain: false, closedAt: c.closedAt ?? null },
  );
  if (!r) return null;
  if (c.deliveredOn || c.closedAt) {
    await tx([tenantId], (q) =>
      q.q(
        // time_to_close from the DMS's own close date when it sent one (recordOutcome measures to "now").
        `update deal_outcomes o set delivered_on = coalesce($3::date, o.delivered_on),
                time_to_close_days = case when $4::timestamptz is null then o.time_to_close_days
                                          else round((greatest(0, extract(epoch from $4::timestamptz - l.created_at)) / 86400)::numeric, 1)::float end
           from leads l where o.tenant_id = $1 and o.lead_id = $2 and l.id = o.lead_id`,
        [tenantId, leadId, c.deliveredOn, c.closedAt?.toISOString() ?? null],
      ),
    );
  }
  return r;
}

export type BatchSummary = { received: number; matched: number; unmatched: number; duplicate: number; invalid: number; error: number; retrain: string | null };

/**
 * Process a batch. dryRun: validate + match only (CSV preview) — nothing is written.
 * `source` is "webhook" | "csv"; `actor` ends up on deal_outcomes.recorded_by and the lead_event.
 */
export async function ingestOutcomes(tenantId: string, rows: unknown[], opts: { source: "webhook" | "csv"; actor: string; dryRun?: boolean; externalIdPrefix?: string }) {
  if (rows.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} rows per request`);
  const settings = await tx([tenantId], (q) => getOutcomeSettings(q, tenantId));
  const results: RowResult[] = [];
  let retrain: string | null = null;
  let wrote = 0;
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    const p = OutcomeRow.safeParse(raw);
    const extRaw = raw && typeof raw === "object" ? (raw as Record<string, unknown>).external_id : null;
    if (!p.success) {
      const iss = p.error.issues[0];
      results.push({ index: i, externalId: extRaw == null ? null : String(extRaw).slice(0, 200), result: "invalid", message: `${iss.path.join(".") || "row"}: ${iss.message}` });
      continue;
    }
    const c = clean(p.data, settings);
    if (typeof c === "string") {
      results.push({ index: i, externalId: p.data.external_id, result: "invalid", message: c });
      continue;
    }
    if (opts.externalIdPrefix) c.externalId = `${opts.externalIdPrefix}${c.externalId}`.slice(0, 200);
    const base = { index: i, externalId: c.externalId, status: (c.converted ? "won" : "lost") as "won" | "lost" };
    if (seen.has(c.externalId)) {
      results.push({ ...base, result: "duplicate", message: "Same external_id earlier in this batch" });
      continue;
    }
    seen.add(c.externalId);

    // claim the external_id (or see that it was already processed)
    const step = await tx([tenantId], async (q) => {
      const prior = await q.one<{ result: string; lead_id: string | null }>(`select result, lead_id from outcome_ingest where tenant_id = $1 and external_id = $2`, [tenantId, c.externalId]);
      if (prior && prior.result !== "error") return { dup: prior };
      const dealerId = await resolveDealer(q, tenantId, c.dealerRef);
      const m = await matchLead(q, tenantId, c, dealerId);
      if (opts.dryRun) return { m, dealerId };
      const detail = JSON.stringify({ status: c.converted ? "won" : "lost", priceBand: c.priceBand, lostReason: c.lostReason, closedAt: c.closedAt, deliveredOn: c.deliveredOn, dealerRef: c.dealerRef });
      await q.q(
        `insert into outcome_ingest (tenant_id, external_id, source, result, lead_id, matched_by, detail)
         values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (tenant_id, external_id) do update set result = excluded.result, lead_id = excluded.lead_id, matched_by = excluded.matched_by,
           detail = excluded.detail, error = null, updated_at = now()`,
        [tenantId, c.externalId, opts.source, m ? "processing" : "unmatched", m?.leadId ?? null, m?.by ?? null, detail],
      );
      if (!m) {
        await q.q(
          `insert into outcome_inbox (tenant_id, external_id, source, converted, price_band, lost_reason, closed_at, delivered_on, dealer_ref, dealer_id, lead_ref,
                                      phone_sha256, email_sha256, phone_masked, email_masked, reason)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           on conflict (tenant_id, external_id) do update set attempts = outcome_inbox.attempts + 1`,
          [tenantId, c.externalId, opts.source, c.converted, c.priceBand, c.lostReason, c.closedAt?.toISOString() ?? null, c.deliveredOn, c.dealerRef, dealerId, c.leadRef,
            c.phoneSha, c.emailSha, maskPhone(c.phone), maskEmail(c.email),
            c.leadRef && !c.phone && !c.email ? "lead_id not found for this brand" : "No lead with this phone/email"],
        );
      }
      return { m, dealerId };
    });
    if ("dup" in step) {
      results.push({ ...base, result: "duplicate", leadId: step.dup!.lead_id, message: `Already received (${step.dup!.result})` });
      continue;
    }
    if (!step.m) {
      results.push({ ...base, result: "unmatched", message: opts.dryRun ? "No matching lead — would go to the inbox" : "No matching lead — kept in the inbox" });
      continue;
    }
    if (opts.dryRun) {
      results.push({ ...base, result: "matched", leadId: step.m.leadId, matchedBy: step.m.by });
      continue;
    }
    try {
      const r = await writeOutcome(tenantId, step.m.leadId, c, opts.actor, opts.source);
      if (r) wrote++;
      await tx([tenantId], (q) => q.q(`update outcome_ingest set result = 'matched', updated_at = now() where tenant_id = $1 and external_id = $2`, [tenantId, c.externalId]));
      results.push({ ...base, result: "matched", leadId: step.m.leadId, matchedBy: step.m.by });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      await tx([tenantId], (q) => q.q(`update outcome_ingest set result = 'error', error = $3, updated_at = now() where tenant_id = $1 and external_id = $2`, [tenantId, c.externalId, msg]));
      results.push({ ...base, result: "error", leadId: step.m.leadId, message: "Couldn't record this outcome — send it again" });
      console.error("[outcomes] ingest row failed:", e);
    }
  }
  if (wrote) {
    // One coalesced retrain for the whole batch (see scheduleRetrain in leads/outcomes.ts).
    const c = await tx([tenantId], (q) => q.one<{ n: number; trained: number | null }>(
      `select (select count(*)::int from deal_outcomes where tenant_id = $1) n, (select trained_on from scoring_models where tenant_id = $1 order by version desc limit 1) trained`, [tenantId]));
    if (c && c.n >= MIN_OUTCOMES && (c.trained == null || c.n - c.trained >= RETRAIN_EVERY)) {
      scheduleRetrain(tenantId, `${opts.source}_batch`);
      retrain = "scheduled";
    } else retrain = c && c.n < MIN_OUTCOMES ? "not_enough_outcomes" : "waiting_for_more";
  }
  const count = (k: RowResult["result"]) => results.filter((r) => r.result === k).length;
  const summary: BatchSummary = { received: rows.length, matched: count("matched"), unmatched: count("unmatched"), duplicate: count("duplicate"), invalid: count("invalid"), error: count("error"), retrain };
  return { summary, results };
}

/** Deterministic external id for a CSV row that has none — re-uploading the same file is a no-op. */
export function csvRowId(r: Record<string, unknown>) {
  const k = ["lead_id", "phone", "email", "status", "price", "price_band", "closed_at", "lost_reason", "dealer_ref"].map((f) => String(r[f] ?? "").trim().toLowerCase()).join("|");
  return `csv_${crypto.createHash("sha1").update(k).digest("hex").slice(0, 20)}`;
}

// ───────────── inbox ─────────────

export async function listInbox(q: Q, tenantId: string, state: "pending" | "all" = "pending") {
  const items = await q.q<{ id: string; dealerId: string | null; closedAt: Date | null; createdAt: Date }>(
    `select i.id, i.external_id "externalId", i.source, i.converted, i.price_band "priceBand", i.lost_reason "lostReason", i.closed_at "closedAt",
            i.delivered_on::text "deliveredOn", i.dealer_ref "dealerRef", i.dealer_id "dealerId", d.name "dealerName", i.lead_ref "leadRef",
            i.phone_masked "phone", i.email_masked "email", i.reason, i.state, i.matched_lead_id "matchedLeadId", i.resolved_by "resolvedBy",
            i.resolved_at "resolvedAt", i.attempts, i.created_at "createdAt"
       from outcome_inbox i left join dealers d on d.id = i.dealer_id
      where i.tenant_id = $1 and ($2 = 'all' or i.state = 'pending')
      order by i.created_at desc limit 200`,
    [tenantId, state],
  );
  // Suggestions: the dealer's open leads created before the close date (most recent first).
  const out = [];
  for (const it of items.slice(0, 50)) {
    const sugg = it.dealerId
      ? await q.q(
          `select l.id, l.name, l.product_interest "productInterest", l.city, l.status, l.created_at "createdAt"
             from leads l where l.tenant_id = $1 and l.dealer_id = $2 and l.status not in ('won','lost') and l.created_at <= coalesce($3::timestamptz, now())
            order by l.created_at desc limit 5`,
          [tenantId, it.dealerId, it.closedAt],
        )
      : [];
    out.push({ ...it, suggestions: sugg });
  }
  const counts = await q.one<{ pending: number; matched: number; dismissed: number }>(
    `select count(*) filter (where state = 'pending')::int pending, count(*) filter (where state = 'matched')::int matched, count(*) filter (where state = 'dismissed')::int dismissed
       from outcome_inbox where tenant_id = $1`,
    [tenantId],
  );
  return { items: [...out, ...items.slice(50).map((i) => ({ ...i, suggestions: [] }))], counts };
}

/** Manually match an inbox row to a lead → recordOutcome. */
export async function matchInboxItem(tenantId: string, id: string, leadId: string, actor: string) {
  const it = await tx([tenantId], (q) =>
    q.one<{ external_id: string; source: string; converted: boolean; price_band: string | null; lost_reason: string | null; closed_at: Date | null; delivered_on: string | null; state: string }>(
      `select external_id, source, converted, price_band, lost_reason, closed_at, delivered_on::text, state from outcome_inbox where tenant_id = $1 and id = $2`, [tenantId, id]),
  );
  if (!it) return { error: "not_found" as const };
  if (it.state !== "pending") return { error: "resolved" as const };
  const lead = await tx([tenantId], (q) => q.one<{ id: string }>(`select id from leads where tenant_id = $1 and id = $2`, [tenantId, leadId]));
  if (!lead) return { error: "no_lead" as const };
  const c: Clean = {
    externalId: it.external_id, converted: it.converted, priceBand: it.price_band, lostReason: it.lost_reason, closedAt: it.closed_at ? new Date(it.closed_at) : null,
    deliveredOn: it.delivered_on, leadRef: null, phone: null, email: null, phoneSha: null, emailSha: null, dealerRef: null,
  };
  const r = await writeOutcome(tenantId, leadId, c, actor, `${it.source} (matched by hand)`);
  await tx([tenantId], async (q) => {
    await q.q(`update outcome_inbox set state = 'matched', matched_lead_id = $3, resolved_by = $4, resolved_at = now() where tenant_id = $1 and id = $2`, [tenantId, id, leadId, actor]);
    await q.q(`update outcome_ingest set result = 'matched', lead_id = $3, matched_by = 'manual', updated_at = now() where tenant_id = $1 and external_id = $2`, [tenantId, it.external_id, leadId]);
  });
  return { ok: true as const, outcome: r };
}

export async function dismissInboxItem(q: Q, tenantId: string, id: string, actor: string) {
  const r = await q.q(`update outcome_inbox set state = 'dismissed', resolved_by = $3, resolved_at = now() where tenant_id = $1 and id = $2 and state = 'pending' returning id`, [tenantId, id, actor]);
  return r.length > 0;
}

/** Nightly: try the pending inbox again — the lead may have arrived after the DMS closed the deal. */
export async function rematchInbox(tenantId: string) {
  const pending = await tx([tenantId], (q) =>
    q.q<{ id: string; lead_ref: string | null; phone_sha256: string | null; email_sha256: string | null; dealer_id: string | null }>(
      `select id, lead_ref, phone_sha256, email_sha256, dealer_id from outcome_inbox where tenant_id = $1 and state = 'pending' and created_at > now() - interval '90 days' order by created_at limit 200`,
      [tenantId],
    ),
  );
  let matched = 0;
  for (const p of pending) {
    const m = await tx([tenantId], (q) => matchLead(q, tenantId, { leadRef: p.lead_ref, phone: null, email: null, phoneSha: p.phone_sha256, emailSha: p.email_sha256 }, p.dealer_id));
    if (!m) continue;
    const r = await matchInboxItem(tenantId, p.id, m.leadId, "system:inbox_rematch");
    if ("ok" in r) matched++;
  }
  return { pending: pending.length, matched };
}
