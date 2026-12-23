import "server-only";
import { z } from "zod";
import { tx, sys } from "./db";
import { campaignMonths, getCampaign, parseBudget, type Campaign } from "./campaigns";
import { findOrCreateTenant } from "./tenants";
import { LLMUnavailable, runLLM } from "./llm";
import { MEDIUM_CATALOG, goalsFromObjective } from "@/lib/mediums";

const url = z.string().trim().max(500).refine((v) => !v || /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v), "Enter a web address like brand.com");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().optional();

export const BriefInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().max(160).optional(),
  brand: z.string().trim().min(2, "Enter the brand name").max(120),
  category: z.string().trim().max(200).default(""),
  brand_url: url.default(""),
  landing_url: url.optional().nullable(),
  start_date: date,
  end_date: date,
  geography: z.string().trim().max(600).default(""),
  competitors: z.array(z.object({ name: z.string().trim().max(160), url: z.string().trim().max(500).optional() })).max(30).default([]),
  budget_text: z.string().max(4000).default(""),
  objective: z.string().trim().max(6000).default(""),
  mediums: z.array(z.object({ platform: z.string().max(80), sub: z.string().max(160) })).max(200).default([]),
});
export type BriefInput = z.infer<typeof BriefInput>;

/** What the Budget and Cost-benchmark agents cannot work without (the same checks as python/pcm/budget/plan.py). */
export function briefGaps(c: Pick<Campaign, "start_date" | "end_date" | "budget" | "mediums">): string[] {
  const months = c.budget?.monthly ?? [];
  const gaps: string[] = [];
  if ((!c.start_date || !c.end_date) && !months.length) gaps.push("the campaign start and end dates");
  else if (c.start_date && c.end_date && c.end_date < c.start_date) gaps.push("an end date after the start date");
  if (!((c.budget?.total ?? 0) > 0) && !months.some((m) => m.amount > 0)) gaps.push("a budget figure");
  if (!(c.mediums ?? []).some((m) => m.platform?.trim())) gaps.push("at least one platform / medium");
  return gaps;
}

const http = (u?: string | null) => (u ? (/^https?:\/\//i.test(u) ? u : `https://${u}`) : "");

/** Competitors may be typed as a name or a URL — keep both forms usable. */
function cleanCompetitors(list: BriefInput["competitors"]) {
  return list
    .map((c) => {
      const raw = c.name.trim();
      const looksUrl = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(raw);
      const u = c.url?.trim() || (looksUrl ? raw : "");
      const name = looksUrl ? raw.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/.*$/, "") : raw;
      return { name, ...(u ? { url: http(u) } : {}) };
    })
    .filter((c) => c.name);
}

/**
 * Save the brief. First save creates (or reuses) the brand — a brand is a tenant — and the
 * campaign under it; later saves update the same campaign. Returns the brand to switch to.
 */
export async function saveBrief(agencyId: string, activeTenantId: string | null, input: BriefInput): Promise<{ tenantId: string; campaign: Campaign; createdBrand: boolean }> {
  if (input.start_date && input.end_date && input.end_date < input.start_date) throw new z.ZodError([{ code: "custom", path: ["end_date"], message: "End date is before the start date", input: input.end_date }]);
  const months = campaignMonths({ start_date: input.start_date ?? null, end_date: input.end_date ?? null });
  const budget = parseBudget(input.budget_text, months);
  const vals = {
    name: input.name?.trim() || `${input.brand} — ${input.start_date ? new Date(input.start_date).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" }) : "campaign"}`,
    competitors: JSON.stringify(cleanCompetitors(input.competitors)),
    budget: JSON.stringify(budget),
    mediums: JSON.stringify(input.mediums),
  };
  if (input.id && activeTenantId) {
    const existing = await tx([activeTenantId], (q) => q.one<{ id: string }>(`select id from campaigns where id = $1`, [input.id]));
    if (existing) {
      await tx([activeTenantId], (q) => q.q(
        `update campaigns set name=$2, brand=$3, category=$4, brand_url=$5, landing_url=$6, start_date=$7, end_date=$8, geography=$9, competitors=$10, budget_text=$11, budget=$12,
           objective=$13, mediums=$14, updated_at=now() where id=$1`,
        [input.id, vals.name, input.brand, input.category, http(input.brand_url), input.landing_url ? http(input.landing_url) : null, input.start_date ?? null, input.end_date ?? null,
          input.geography, vals.competitors, input.budget_text, vals.budget, input.objective, vals.mediums]));
      // A brand with one campaign follows the brief's brand name.
      await sys(`update tenants set name = $2 where id = $1 and not is_demo and (select count(*) from campaigns where tenant_id = $1) = 1 and name <> $2`, [activeTenantId, input.brand]).catch(() => {});
      return { tenantId: activeTenantId, campaign: await getCampaign(activeTenantId, input.id), createdBrand: false };
    }
  }
  const t = await findOrCreateTenant(agencyId, input.brand, input.brand_url || null, input.category || undefined);
  const row = await tx([t.id], (q) => q.one<{ id: string }>(
    `insert into campaigns (tenant_id, name, brand, category, brand_url, landing_url, start_date, end_date, geography, competitors, budget_text, budget, objective, mediums)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [t.id, vals.name, input.brand, input.category, http(input.brand_url), input.landing_url ? http(input.landing_url) : null, input.start_date ?? null, input.end_date ?? null,
      input.geography, vals.competitors, input.budget_text, vals.budget, input.objective, vals.mediums]));
  return { tenantId: t.id, campaign: await getCampaign(t.id, row!.id), createdBrand: t.created };
}

export type SuggestedOption = { sub: string; what: string; why: string; fit: "high" | "medium" | "low"; recommended: boolean };
export type Suggestions = { groups: { platform: string; why: string; options: SuggestedOption[] }[]; source: "model" | "catalogue"; model?: string; note?: string; at: string };

function catalogueSuggestions(c: Campaign, note: string): Suggestions {
  const goals = goalsFromObjective(c.objective);
  return {
    source: "catalogue", note, at: new Date().toISOString(),
    groups: MEDIUM_CATALOG.map((g) => ({
      platform: g.platform, why: "",
      options: g.options.map((o) => {
        const hit = o.goals.some((x) => goals.includes(x));
        return { sub: o.sub, what: o.what, why: hit ? `Serves a ${o.goals.filter((x) => goals.includes(x)).join(" / ")} objective` : "", fit: hit ? "medium" : "low", recommended: false } as SuggestedOption;
      }),
    })),
  };
}

/** Suggest every available medium and sub-placement for this brief (strong model via OpenRouter). */
export async function suggestMediums(tenantId: string, campaignId: string): Promise<Suggestions> {
  const c = await getCampaign(tenantId, campaignId);
  const docs = await tx([tenantId], (q) => q.q<{ filename: string; analysis: { summary?: string } | null }>(`select filename, analysis from documents where campaign_id = $1 and kind = 'brief' and status = 'analysed'`, [campaignId]));
  let out: Suggestions;
  try {
    const r = await runLLM({
      tenantId, campaignId, task: "medium_suggest", json: true,
      system:
        "You are a senior paid-media planner with deep, current knowledge of every digital advertising platform and its sub-placements, especially for the campaign's geography. " +
        "Given a campaign brief, list the paid mediums available and judge each one's fit for THIS brand, category, objective, budget, period and geography. " +
        "Start from the supplied catalogue (keep every platform group; keep an option even when fit is low so the user can still choose it) and ADD options the catalogue lacks when they genuinely exist and suit the brief. " +
        "Do not invent placements that do not exist. Judge fit honestly: recommend only what the budget can meaningfully fund — a thin budget spread across many platforms is a planning error. " +
        'Return JSON: {"groups":[{"platform":string,"why":string (one sentence on the platform\'s role for this brief),"options":[{"sub":string,"what":string (what it is, ≤14 words),"why":string (why it does or does not fit this brief, ≤24 words, specific),"fit":"high"|"medium"|"low","recommended":boolean}]}]}',
      prompt: JSON.stringify({
        brief: { brand: c.brand, category: c.category, brand_url: c.brand_url, landing_url: c.landing_url, period: [c.start_date, c.end_date], geography: c.geography,
          competitors: c.competitors.map((x) => x.name), budget: c.budget, budget_as_typed: c.budget_text, objective: c.objective },
        uploaded_documents: docs.map((d) => ({ file: d.filename, summary: d.analysis?.summary })).filter((d) => d.summary),
        catalogue: MEDIUM_CATALOG.map((g) => ({ platform: g.platform, options: g.options.map((o) => ({ sub: o.sub, what: o.what })) })),
      }),
    });
    const j = r.json as { groups?: unknown };
    const groups = Array.isArray(j?.groups) ? j.groups : [];
    const clean = groups
      .map((g) => {
        const gg = g as { platform?: unknown; why?: unknown; options?: unknown };
        const options = (Array.isArray(gg.options) ? gg.options : [])
          .map((o) => {
            const oo = o as Record<string, unknown>;
            const fit = oo.fit === "high" || oo.fit === "medium" || oo.fit === "low" ? oo.fit : "medium";
            return { sub: String(oo.sub ?? "").slice(0, 160), what: String(oo.what ?? "").slice(0, 200), why: String(oo.why ?? "").slice(0, 300), fit, recommended: oo.recommended === true } as SuggestedOption;
          })
          .filter((o) => o.sub);
        return { platform: String(gg.platform ?? "").slice(0, 80), why: String(gg.why ?? "").slice(0, 300), options };
      })
      .filter((g) => g.platform && g.options.length);
    if (!clean.length) throw new Error("The model returned no usable medium list");
    // The catalogue is the floor: a platform or option the model dropped is put back (fit low).
    for (const g of MEDIUM_CATALOG) {
      let t = clean.find((x) => x.platform.toLowerCase() === g.platform.toLowerCase());
      if (!t) clean.push((t = { platform: g.platform, why: "", options: [] }));
      for (const o of g.options) if (!t.options.some((x) => x.sub.toLowerCase() === o.sub.toLowerCase())) t.options.push({ sub: o.sub, what: o.what, why: "", fit: "low", recommended: false });
    }
    out = { groups: clean, source: "model", model: r.model, at: new Date().toISOString(), note: r.fallback ? "No OpenRouter key — suggested with the Anthropic model instead." : undefined };
  } catch (e) {
    out = catalogueSuggestions(c, e instanceof LLMUnavailable ? `${e.message}. Showing the standard catalogue, not suggestions tailored to this brief.` : `The suggestion model failed (${(e as Error).message}). Showing the standard catalogue.`);
  }
  await tx([tenantId], (q) => q.q(`update campaigns set medium_suggestions = $2, updated_at = now() where id = $1`, [campaignId, JSON.stringify(out)]));
  return out;
}
