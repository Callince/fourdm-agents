import "server-only";
import crypto from "node:crypto";
import { tx, type Q } from "@/server/db";
import { runLLM, LLMUnavailable } from "@/server/llm";
import {
  combine, computeImplicit, explicitScore, extractExplicit, implicitScore, normalizeWeights, rulesRationale, winProbability,
  type Band, type ExplicitFeatures, type ExplicitResult, type ImplicitResult, type SessionLite, type Weights,
} from "./model";

/**
 * Lead qualification (§8). Explicit and implicit scores are computed and stored separately
 * (with their evidence), then blended with the tenant's latest scoring model.
 *
 *  - The rules extractor always runs; it is the floor.
 *  - With allowLLM and a key, the `lead_scoring` task reads ONLY the lead's own text plus a
 *    pre-aggregated implicit summary (never raw events) and refines explicit intent/budget/urgency.
 *  - The model call happens outside any transaction: read tx → LLM → write tx.
 */

export type ScoreResult = {
  explicit: number;
  implicit: number;
  combined: number;
  band: Band;
  rationale: string;
  scoredBy: string;
  winProbability?: number | null;
  llmError?: string;
  llmNote?: string;
};

type LeadRow = {
  id: string; anon_id: string | null; identity_id: string | null; name: string | null; phone: string | null; email: string | null;
  city: string | null; region: string | null; pincode: string | null; product_interest: string | null; message: string | null;
  source: string; created_at: Date; preferred_date: string | Date | null; explicit_signals: Record<string, unknown> | null;
  scored_by: string | null; status: string;
};

export async function latestModel(q: Q, tenantId: string): Promise<{ version: number | null; weights: Weights }> {
  const m = await q.one<{ version: number; weights: unknown }>(`select version, weights from scoring_models where tenant_id = $1 order by version desc limit 1`, [tenantId]);
  return { version: m?.version ?? null, weights: normalizeWeights(m?.weights) };
}

/** Sessions of every anon id tied to this lead (its own cookie + identity-linked devices), from session_rollup only. */
export async function leadSessions(q: Q, tenantId: string, lead: { anon_id: string | null; identity_id: string | null }) {
  return q.q<SessionLite & { session_id: string; anon_id: string; ended_at: Date; topics: string[]; search_terms: string[]; device: string | null; geo_city: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; landing_page: string | null; converted: boolean; form_submits: number }>(
    `select session_id, anon_id, started_at, ended_at, duration_s, page_views, path, products, topics, search_terms, device, geo_city,
            utm_source, utm_medium, utm_campaign, landing_page, max_scroll, video_completes, downloads, calc_uses, dealer_locator,
            whatsapp, comparisons, form_submits, converted
       from session_rollup
      where tenant_id = $1
        and anon_id in (
          select $2::text where $2::text is not null
          union select anon_id from identity_links where tenant_id = $1 and identity_id = $3::uuid)
      order by started_at`,
    [tenantId, lead.anon_id, lead.identity_id],
  );
}

const textHash = (l: Pick<LeadRow, "message" | "product_interest" | "preferred_date">) =>
  crypto.createHash("sha256").update(`${l.message ?? ""}|${l.product_interest ?? ""}|${l.preferred_date ? new Date(l.preferred_date).toISOString().slice(0, 10) : ""}`).digest("hex").slice(0, 16);

type LlmExtraction = {
  intent: number; budget: number; urgency: number; product: number; timeline: string | null; budgetInr: number | null;
  signals: string[]; rationale: string; model: string; provider: string; tokensIn: number; tokensOut: number; costUsd: number | null; ms: number; textHash: string; at: string;
};

const num01 = (v: unknown) => {
  let n = Number(v);
  if (!Number.isFinite(n)) return 0;
  if (n > 1) n = n / 100; // tolerate 0–100 answers
  return Math.max(0, Math.min(1, n));
};

async function llmExtract(tenantId: string, lead: LeadRow, exp: ExplicitResult, imp: ImplicitResult, hash: string): Promise<LlmExtraction> {
  const summary = {
    sessions_before_enquiry: imp.raw.sessions,
    research_span_days: imp.raw.spanDays,
    page_views: imp.raw.pageViews,
    minutes_researching: Math.round(imp.raw.totalTimeS / 60),
    calculator_uses: imp.raw.calcUses,
    dealer_locator_uses: imp.raw.dealerLocator,
    model_comparisons: imp.raw.comparisons,
    videos_completed: imp.raw.videoCompletes,
    downloads: imp.raw.downloads,
    high_intent_page_visits: imp.raw.intentPages,
    products_viewed: imp.raw.products,
  };
  const system = `You qualify inbound sales enquiries for a vehicle brand's dealer network in India. You read what the person typed or selected and extract how serious and how soon they are.
Scores are 0 to 1:
- intent: how clearly they want to act (1 = asked for a test ride / to book / to buy; 0.6 = price or EMI questions; 0.3 = generic interest; 0 = nothing stated)
- urgency: how soon (1 = within a week; 0.8 = within a month or before a named festival; 0.5 = 1–3 months; 0.2 = vague or next year; 0 = no timeline)
- budget: budget clarity (1 = amount stated; 0.6 = finance/EMI question; 0.5 = asked price; 0 = nothing)
- product: product clarity (1 = specific model; 0.5 = category only; 0 = none)
Quote the exact words that justify each score in "signals". Do not invent facts. The behaviour summary is pre-computed context — quote its numbers, never recompute them. Indian formats: "1.4 lakh" = 140000 rupees.
Return JSON: {"intent":0-1,"urgency":0-1,"budget":0-1,"product":0-1,"timeline":string|null,"budget_inr":number|null,"signals":[string],"rationale":"one or two plain sentences for a dealer, citing the words and the behaviour numbers"}`;
  const prompt = JSON.stringify({
    enquiry: {
      message: lead.message ?? "",
      product_selected: lead.product_interest,
      preferred_date: lead.preferred_date ? new Date(lead.preferred_date).toISOString().slice(0, 10) : null,
      enquiry_date: new Date(lead.created_at).toISOString().slice(0, 10),
      channel: lead.source,
      city: lead.city,
    },
    rules_extraction: { ...exp.features, timeline: exp.extracted.timeline, budget_inr: exp.extracted.budgetInr, asks: exp.extracted.asks },
    behaviour_summary_before_enquiry: summary,
  }, null, 1);
  const r = await runLLM({ tenantId, task: "lead_scoring", system, prompt, json: true, maxTokens: 1200 });
  const j = (r.json ?? {}) as Record<string, unknown>;
  return {
    intent: num01(j.intent), urgency: num01(j.urgency), budget: num01(j.budget), product: num01(j.product),
    timeline: typeof j.timeline === "string" ? j.timeline : null,
    budgetInr: Number.isFinite(Number(j.budget_inr)) && Number(j.budget_inr) > 0 ? Math.round(Number(j.budget_inr)) : null,
    signals: Array.isArray(j.signals) ? j.signals.map(String).slice(0, 8) : [],
    rationale: typeof j.rationale === "string" ? j.rationale.slice(0, 800) : "",
    model: r.model, provider: r.provider, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, ms: r.ms, textHash: hash, at: new Date().toISOString(),
  };
}

/** Rules are the floor: the model can only raise the positive features, never lower them; the vague penalty stays the rules'. */
function mergeLlm(f: ExplicitFeatures, llm: LlmExtraction): ExplicitFeatures {
  return {
    ...f,
    intent: Math.max(f.intent, llm.intent),
    urgency: f.vague >= 1 ? f.urgency : Math.max(f.urgency, llm.urgency),
    budget: Math.max(f.budget, llm.budget),
    product: Math.max(f.product, llm.product),
  };
}

export async function scoreLead(tenantId: string, leadId: string, opts: { allowLLM: boolean }): Promise<ScoreResult> {
  // 1 ── read (one short tx)
  const ctx = await tx([tenantId], async (q) => {
    const lead = await q.one<LeadRow>(
      `select id, anon_id, identity_id, name, phone, email, city, region, pincode, product_interest, message, source, created_at,
              preferred_date, explicit_signals, scored_by, status
         from leads where tenant_id = $1 and id = $2`,
      [tenantId, leadId],
    );
    if (!lead) return null;
    const sessions = await leadSessions(q, tenantId, lead);
    const model = await latestModel(q, tenantId);
    const catalog = (await q.q<{ p: string }>(`select distinct product_interest p from leads where tenant_id = $1 and product_interest is not null limit 40`, [tenantId])).map((r) => r.p);
    return { lead, sessions, model, catalog };
  });
  if (!ctx) throw new Error("Lead not found");
  const { lead, sessions, model, catalog } = ctx;
  const w = model.weights;
  const createdAt = new Date(lead.created_at);

  const exp = extractExplicit({
    message: lead.message, productInterest: lead.product_interest, preferredDate: lead.preferred_date, source: lead.source,
    hasPhone: !!lead.phone, hasEmail: !!lead.email, hasLocation: !!(lead.city || lead.pincode), createdAt, catalog,
  });
  const imp = computeImplicit(sessions, createdAt);
  const hash = textHash(lead);

  // 2 ── optional model refinement (outside any tx)
  let llm: LlmExtraction | null = null;
  let llmError: string | undefined;
  let llmNote: string | undefined;
  const prev = (lead.explicit_signals as { llm?: LlmExtraction } | null)?.llm;
  if (opts.allowLLM) {
    try {
      llm = await llmExtract(tenantId, lead, exp, imp, hash);
    } catch (e) {
      if (e instanceof LLMUnavailable) llmNote = `${e.message}. ${e.hint}`;
      else llmError = (e as Error).message;
    }
  } else if (prev && prev.textHash === hash) {
    llm = prev; // text unchanged since the model read it: keep its refinement when behaviour is re-scored
  }

  const features = llm ? mergeLlm(exp.features, llm) : exp.features;
  const explicit = explicitScore(features, w);
  const implicit = implicitScore(imp.features, imp.raw.sessions, w);
  const { combined, band } = combine(explicit, implicit, w);
  const scoredBy = llm ? `rules+${llm.model}` : "rules";
  const rules = rulesRationale(explicit, implicit, combined, band, { ...exp, features }, imp, w);
  const rationale = llm?.rationale
    ? `${llm.rationale} — Explicit ${Math.round(explicit)} · implicit ${Math.round(implicit)} · combined ${Math.round(combined)} → ${band}.`
    : rules;
  const winP = winProbability(combined, w);

  const explicitSignals = {
    features,
    rulesFeatures: exp.features,
    extracted: { ...exp.extracted, budgetInr: exp.extracted.budgetInr ?? llm?.budgetInr ?? null, timeline: exp.extracted.timeline ?? llm?.timeline ?? null },
    evidence: exp.evidence,
    llm: llm ?? undefined,
  };
  const implicitSignals = { features: imp.features, raw: imp.raw, baseline: imp.baseline, confidence: imp.confidence, evidence: imp.evidence, asOf: createdAt.toISOString() };

  // 3 ── write (second short tx)
  await tx([tenantId], async (q) => {
    await q.q(
      `update leads set explicit_score = $3, implicit_score = $4, combined_score = $5, score_band = $6, explicit_signals = $7, implicit_signals = $8,
              score_rationale = $9, scored_by = $10, scored_at = now(), model_version = $11,
              score_meta = case when $12::jsonb is null then score_meta else $12::jsonb end, updated_at = now()
        where tenant_id = $1 and id = $2`,
      [tenantId, leadId, explicit, implicit, combined, band, JSON.stringify(explicitSignals), JSON.stringify(implicitSignals), rationale, scoredBy, model.version,
        llm && opts.allowLLM ? JSON.stringify({ provider: llm.provider, model: llm.model, tokensIn: llm.tokensIn, tokensOut: llm.tokensOut, costUsd: llm.costUsd, ms: llm.ms, at: llm.at }) : null],
    );
    await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'scored',$3,'system')`, [
      tenantId, leadId,
      JSON.stringify({ explicit, implicit, combined, band, scoredBy, modelVersion: model.version, ...(llmError ? { llmError } : {}), ...(llmNote && opts.allowLLM ? { llmNote } : {}) }),
    ]);
  });

  return { explicit, implicit, combined, band, rationale, scoredBy, winProbability: winP, ...(llmError ? { llmError } : {}), ...(llmNote ? { llmNote } : {}) };
}

/**
 * Re-blend stored features with new weights (after a retrain) without re-reading behaviour
 * or calling a model. Used for open leads so the board reflects the latest model at once.
 */
export async function reblendOpenLeads(tenantId: string): Promise<number> {
  return tx([tenantId], async (q) => {
    const { version, weights } = await latestModel(q, tenantId);
    const rows = await q.q<{ id: string; explicit_signals: { features?: ExplicitFeatures }; implicit_signals: { features?: ImplicitResult["features"]; raw?: { sessions?: number } } }>(
      `select id, explicit_signals, implicit_signals from leads
        where tenant_id = $1 and status not in ('won','lost') and explicit_signals ? 'features' and implicit_signals ? 'features'`,
      [tenantId],
    );
    const out = rows.map((r) => {
      const e = explicitScore(r.explicit_signals.features as ExplicitFeatures, weights);
      const i = implicitScore(r.implicit_signals.features as ImplicitResult["features"], r.implicit_signals.raw?.sessions ?? 0, weights);
      const c = combine(e, i, weights);
      return { id: r.id, e, i, c: c.combined, b: c.band };
    });
    if (out.length) {
      await q.q(
        `update leads l set explicit_score = x.e, implicit_score = x.i, combined_score = x.c, score_band = x.b, model_version = $2, updated_at = now()
           from jsonb_to_recordset($3::jsonb) as x(id uuid, e float, i float, c float, b text)
          where l.tenant_id = $1 and l.id = x.id`,
        [tenantId, version, JSON.stringify(out)],
      );
    }
    return out.length;
  });
}
