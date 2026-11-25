import "server-only";
import { z } from "zod";
import { tx, sys } from "./db";
import { getCampaign, type Campaign } from "./campaigns";
import { findOrCreateTenant } from "./tenants";
import { LLMUnavailable, runLLM } from "./llm";
import { CORE_SCOPE, SCOPE_CATALOG, type ScopeKey } from "@/lib/seo";

const url = z.string().trim().max(500).refine((v) => !v || /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v), "Enter a web address like brand.com");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().optional();
const num = z.number().finite().nonnegative().nullable().optional();
const words = (max: number) => z.array(z.string().trim().min(1).max(160)).max(max).default([]);
const SCOPE_KEYS = SCOPE_CATALOG.map((s) => s.key) as [ScopeKey, ...ScopeKey[]];

export const BriefInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().max(160).optional(),
  brand: z.string().trim().min(2, "Enter the brand name").max(120),
  category: z.string().trim().max(200).default(""),
  brand_url: url.default(""),
  site_scope: z.enum(["domain", "subdomain", "folder"]).default("domain"),
  priority_pages: z.array(z.string().trim().max(500)).max(60).default([]),
  start_date: date,
  end_date: date,
  geography: z.string().trim().max(600).default(""),
  languages: z.string().trim().max(200).default(""),
  competitors: z.array(z.object({ name: z.string().trim().max(160), url: z.string().trim().max(500).optional() })).max(30).default([]),
  objective: z.string().trim().max(6000).default(""),
  targets: z.object({ organic_sessions: num, non_brand_clicks: num, leads: num, sales: num, revenue: num, sov_pct: num, named_keywords: words(40).optional() }).default({}),
  business_value: z.object({ currency: z.string().trim().max(8).optional(), aov: num, lead_value: num, lead_to_sale_pct: z.number().min(0).max(100).nullable().optional() }).default({}),
  platform: z.object({ cms: z.string().trim().max(80).optional(), who_can_change: z.string().trim().max(300).optional(), content_per_month: num, dev_hours_per_month: num }).default({}),
  seed_keywords: words(200),
  brand_terms: words(40),
  negative_terms: words(60),
  scope: z.array(z.enum(SCOPE_KEYS)).max(SCOPE_KEYS.length).default([]),
  depth: z.enum(["standard", "deep"]).default("standard"),
});
export type BriefInput = z.infer<typeof BriefInput>;

const http = (u?: string | null) => (u ? (/^https?:\/\//i.test(u) ? u : `https://${u}`) : "");

/** Competitors may be typed as a name or a URL — keep both forms usable. */
function cleanCompetitors(list: BriefInput["competitors"], previous: { name: string; url?: string; url_basis?: string; url_confidence?: string | null; url_why?: string }[] = []) {
  // A website found earlier for a name stays with that name when the brief is saved again (unless the user typed one).
  const before = new Map(previous.filter((p) => p.url && p.url_basis === "found").map((p) => [p.name.trim().toLowerCase(), p]));
  return list
    .map((c) => {
      const raw = c.name.trim();
      const looksUrl = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(raw);
      const u = c.url?.trim() || (looksUrl ? raw : "");
      const name = looksUrl ? raw.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/.*$/, "") : raw;
      const kept = !u ? before.get(name.trim().toLowerCase()) : undefined;
      return kept ? { name, url: kept.url, url_basis: "found", url_confidence: kept.url_confidence ?? null, url_why: kept.url_why ?? "" } : { name, ...(u ? { url: http(u) } : {}) };
    })
    .filter((c) => c.name);
}

const SET = `name=$2, brand=$3, category=$4, brand_url=$5, site_scope=$6, priority_pages=$7, start_date=$8, end_date=$9, geography=$10, languages=$11, competitors=$12, objective=$13,
  targets=$14, business_value=$15, platform=$16, seed_keywords=$17, brand_terms=$18, negative_terms=$19, scope=$20, depth=$21`;

/**
 * Save the brief. First save creates (or reuses) the brand — a brand is a tenant — and the
 * campaign under it; later saves update the same campaign. Returns the brand to switch to.
 */
export async function saveBrief(agencyId: string, activeTenantId: string | null, input: BriefInput): Promise<{ tenantId: string; campaign: Campaign; createdBrand: boolean }> {
  if (input.start_date && input.end_date && input.end_date < input.start_date) throw new z.ZodError([{ code: "custom", path: ["end_date"], message: "End date is before the start date", input: input.end_date }]);
  const name = input.name?.trim() || `${input.brand} — SEO ${input.start_date ? new Date(input.start_date).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" }) : "campaign"}`;
  // The brand name is always one of its own brand terms.
  const brandTerms = [...new Set([input.brand, ...input.brand_terms].map((s) => s.trim()).filter(Boolean))];
  const prev = input.id && activeTenantId ? await tx([activeTenantId], (q) => q.one<{ competitors: { name: string; url?: string; url_basis?: string }[] }>(`select competitors from campaigns where id = $1`, [input.id])) : null;
  const vals = [
    name, input.brand, input.category, http(input.brand_url), input.site_scope, JSON.stringify(input.priority_pages.filter(Boolean).map(http)), input.start_date ?? null, input.end_date ?? null,
    input.geography, input.languages, JSON.stringify(cleanCompetitors(input.competitors, prev?.competitors ?? [])), input.objective, JSON.stringify(input.targets), JSON.stringify(input.business_value), JSON.stringify(input.platform),
    JSON.stringify(input.seed_keywords), JSON.stringify(brandTerms), JSON.stringify(input.negative_terms), JSON.stringify(input.scope.length ? input.scope : CORE_SCOPE), input.depth,
  ];
  if (input.id && activeTenantId) {
    const existing = await tx([activeTenantId], (q) => q.one<{ id: string }>(`select id from campaigns where id = $1`, [input.id]));
    if (existing) {
      await tx([activeTenantId], (q) => q.q(`update campaigns set ${SET}, updated_at=now() where id=$1`, [input.id, ...vals]));
      // A brand with one campaign follows the brief's brand name.
      await sys(`update tenants set name = $2 where id = $1 and not is_demo and (select count(*) from campaigns where tenant_id = $1) = 1 and name <> $2`, [activeTenantId, input.brand]).catch(() => {});
      return { tenantId: activeTenantId, campaign: await getCampaign(activeTenantId, input.id), createdBrand: false };
    }
  }
  const t = await findOrCreateTenant(agencyId, input.brand, input.brand_url || null, input.category || undefined);
  const row = await tx([t.id], (q) => q.one<{ id: string }>(
    `insert into campaigns (tenant_id, name, brand, category, brand_url, site_scope, priority_pages, start_date, end_date, geography, languages, competitors, objective, targets, business_value, platform,
       seed_keywords, brand_terms, negative_terms, scope, depth)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning id`, [t.id, ...vals]));
  return { tenantId: t.id, campaign: await getCampaign(t.id, row!.id), createdBrand: t.created };
}

export type ScopeSuggestion = { key: ScopeKey; label: string; what: string; why: string; fit: "high" | "medium" | "low"; recommended: boolean };
export type ScopeSuggestions = { items: ScopeSuggestion[]; source: "model" | "catalogue"; model?: string; note?: string; at: string };

function catalogueScope(note: string): ScopeSuggestions {
  return { source: "catalogue", note, at: new Date().toISOString(), items: SCOPE_CATALOG.map((s) => ({ key: s.key, label: s.label, what: s.what, why: "", fit: s.core ? "high" : "medium", recommended: s.core })) };
}

/** Suggest which SEO scope items apply to this brief (strong model via OpenRouter). The catalogue is the floor. */
export async function suggestScope(tenantId: string, campaignId: string): Promise<ScopeSuggestions> {
  const c = await getCampaign(tenantId, campaignId);
  const docs = await tx([tenantId], (q) => q.q<{ filename: string; analysis: { summary?: string } | null }>(`select filename, analysis from documents where campaign_id = $1 and kind = 'brief' and status = 'analysed'`, [campaignId]));
  let out: ScopeSuggestions;
  try {
    const r = await runLLM({
      tenantId, campaignId, task: "scope_suggest", json: true,
      system:
        "You are a senior SEO strategist. Given a campaign brief, judge which areas of SEO work apply to THIS brand, category, geography, objective and period. " +
        "Use only the catalogue keys supplied — do not invent keys. Judge fit honestly: a single-country brand does not need international SEO; a brand with no physical or service locations does not need location SEO; " +
        "recommend only what the period and the team's stated capacity can carry. " +
        'Return JSON: {"items":[{"key":string (a catalogue key),"why":string (why it does or does not apply to this brief, ≤26 words, specific),"fit":"high"|"medium"|"low","recommended":boolean}]}',
      prompt: JSON.stringify({
        brief: { brand: c.brand, category: c.category, brand_url: c.brand_url, period: [c.start_date, c.end_date], geography: c.geography, languages: c.languages, competitors: c.competitors.map((x) => x.name),
          objective: c.objective, targets: c.targets, platform_and_capacity: c.platform, seed_keywords: c.seed_keywords.slice(0, 40) },
        uploaded_documents: docs.map((d) => ({ file: d.filename, summary: d.analysis?.summary })).filter((d) => d.summary),
        catalogue: SCOPE_CATALOG.map((s) => ({ key: s.key, label: s.label, what: s.what })),
      }),
    });
    const got = Array.isArray((r.json as { items?: unknown })?.items) ? ((r.json as { items: unknown[] }).items as Record<string, unknown>[]) : [];
    const by = new Map(got.map((x) => [String(x.key ?? ""), x]));
    if (!SCOPE_CATALOG.some((s) => by.has(s.key))) throw new Error("The model returned no usable scope list");
    out = {
      source: "model", model: r.model, at: new Date().toISOString(), note: r.fallback ? "No OpenRouter key — suggested with the Anthropic model instead." : undefined,
      items: SCOPE_CATALOG.map((s) => {
        const x = by.get(s.key);
        const fit = x?.fit === "high" || x?.fit === "medium" || x?.fit === "low" ? x.fit : s.core ? "high" : "low";
        return { key: s.key, label: s.label, what: s.what, why: String(x?.why ?? "").slice(0, 300), fit, recommended: x ? x.recommended === true : s.core };
      }),
    };
  } catch (e) {
    out = catalogueScope(e instanceof LLMUnavailable ? `${e.message}. Showing the standard scope list, not suggestions tailored to this brief.` : `The suggestion model failed (${(e as Error).message}). Showing the standard scope list.`);
  }
  await tx([tenantId], (q) => q.q(`update campaigns set scope_suggestions = $2, updated_at = now() where id = $1`, [campaignId, JSON.stringify(out)]));
  return out;
}
