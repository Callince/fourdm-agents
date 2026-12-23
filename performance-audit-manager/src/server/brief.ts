import "server-only";
import { z } from "zod";
import { tx, sys } from "./db";
import { getCampaign, type Campaign } from "./campaigns";
import { findOrCreateTenant } from "./tenants";
import { COST_CAP_USD, OBJECTIVES, PLATFORMS, monthsOf } from "@/lib/audit";

const url = z.string().trim().max(500).refine((v) => !v || /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v), "Enter a web address like brand.com");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().optional();
const num = z.number().finite().nonnegative().nullable().optional();
const words = (max: number) => z.array(z.string().trim().min(1).max(160)).max(max).default([]);
const OBJ = OBJECTIVES.map((o) => o.key) as [string, ...string[]];
const PLAT = PLATFORMS.map((p) => p.key) as [string, ...string[]];

export const BriefInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().max(160).optional(),
  brand: z.string().trim().min(2, "Enter the brand name").max(120),
  category: z.string().trim().max(200).default(""),
  brand_url: url.default(""),
  landing_urls: z.array(z.string().trim().max(500)).max(20).default([]),
  start_date: date,
  end_date: date,
  geography: z.string().trim().max(600).default(""),
  languages: z.string().trim().max(200).default(""),
  competitors: z.array(z.object({ name: z.string().trim().max(160), url: z.string().trim().max(500).optional() })).max(10).default([]),
  objective: z.string().trim().max(6000).default(""),
  objective_type: z.enum(OBJ).default("leads"),
  kpis_promised: z.array(z.object({ kpi: z.string().trim().min(1).max(120), target: z.number().finite().nullable(), unit: z.string().trim().max(24).optional() })).max(20).default([]),
  audit_question: z.string().trim().max(3000).default(""),
  budget_text: z.string().trim().max(600).default(""),
  budget: z.object({ currency: z.string().trim().max(8).optional(), total: num }).default({}),
  business_value: z.object({ currency: z.string().trim().max(8).optional(), aov: num, lead_value: num, lead_to_sale_pct: z.number().min(0).max(100).nullable().optional() }).default({}),
  brand_terms: words(40),
  platforms: z.array(z.enum(PLAT)).max(PLAT.length).default([]),
  next_campaign: z.object({ start_date: date, end_date: date, budget: num, notes: z.string().trim().max(2000).optional() }).default({}),
  naming_hint: z.string().trim().max(600).default(""),
  depth: z.enum(["lite", "standard", "deep"]).default("standard"),
  cost_cap_usd: z.number().min(0.25).max(COST_CAP_USD).default(COST_CAP_USD),
  modelled_ok: z.boolean().nullable().optional(),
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

/** The planned spend spread evenly over the window's months by days — only to give pacing a plan to compare with; labelled "assumed even". */
function spreadBudget(total: number | null | undefined, start?: string | null, end?: string | null) {
  if (!total || !start || !end) return [];
  const s = +new Date(start + "T00:00:00Z"), e = +new Date(end + "T00:00:00Z");
  const days = Math.round((e - s) / 864e5) + 1;
  return monthsOf(start, end).map((m) => {
    const a = Math.max(s, Date.UTC(+m.slice(0, 4), +m.slice(5) - 1, 1)), b = Math.min(e, Date.UTC(+m.slice(0, 4), +m.slice(5), 0));
    return { month: m, amount: Math.round((total * (Math.round((b - a) / 864e5) + 1)) / days) };
  });
}

const FIELDS = ["name", "brand", "category", "brand_url", "landing_urls", "start_date", "end_date", "geography", "languages", "competitors", "objective", "objective_type", "kpis_promised", "audit_question",
  "budget_text", "budget", "business_value", "brand_terms", "platforms", "next_campaign", "naming_hint", "depth", "cost_cap_usd", "modelled_ok"] as const;

/**
 * Save the brief. First save creates (or reuses) the brand — a brand is a tenant — and the audit under it;
 * later saves update the same audit. Returns the brand to switch to.
 */
export async function saveBrief(agencyId: string, activeTenantId: string | null, input: BriefInput): Promise<{ tenantId: string; campaign: Campaign; createdBrand: boolean }> {
  if (input.start_date && input.end_date && input.end_date < input.start_date) throw new z.ZodError([{ code: "custom", path: ["end_date"], message: "End date is before the start date", input: input.end_date }]);
  const name = input.name?.trim() || `${input.brand} — performance audit ${input.end_date ? new Date(input.end_date).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" }) : ""}`.trim();
  const brandTerms = [...new Set([input.brand, ...input.brand_terms].map((s) => s.trim()).filter(Boolean))];
  const prev = input.id && activeTenantId ? await tx([activeTenantId], (q) => q.one<{ competitors: { name: string; url?: string; url_basis?: string }[] }>(`select competitors from campaigns where id = $1`, [input.id])) : null;
  const currency = (input.budget.currency || input.business_value.currency || "INR").toUpperCase();
  const vals: unknown[] = [
    name, input.brand, input.category, http(input.brand_url), JSON.stringify(input.landing_urls.filter(Boolean).map(http)), input.start_date ?? null, input.end_date ?? null, input.geography, input.languages,
    JSON.stringify(cleanCompetitors(input.competitors, prev?.competitors ?? [])), input.objective, input.objective_type, JSON.stringify(input.kpis_promised), input.audit_question, input.budget_text,
    JSON.stringify({ currency, total: input.budget.total ?? null, monthly: spreadBudget(input.budget.total, input.start_date, input.end_date), monthly_basis: "assumed even" }),
    JSON.stringify({ ...input.business_value, currency }), JSON.stringify(brandTerms), JSON.stringify(input.platforms), JSON.stringify(input.next_campaign), input.naming_hint, input.depth,
    Math.min(COST_CAP_USD, input.cost_cap_usd), input.modelled_ok ?? null,
  ];
  if (input.id && activeTenantId) {
    const existing = await tx([activeTenantId], (q) => q.one<{ id: string }>(`select id from campaigns where id = $1`, [input.id]));
    if (existing) {
      await tx([activeTenantId], (q) => q.q(`update campaigns set ${FIELDS.map((f, i) => `${f}=$${i + 2}`).join(", ")}, updated_at=now() where id=$1`, [input.id, ...vals]));
      await sys(`update tenants set name = $2 where id = $1 and not is_demo and (select count(*) from campaigns where tenant_id = $1) = 1 and name <> $2`, [activeTenantId, input.brand]).catch(() => {});
      return { tenantId: activeTenantId, campaign: await getCampaign(activeTenantId, input.id), createdBrand: false };
    }
  }
  const t = await findOrCreateTenant(agencyId, input.brand, input.brand_url || null, input.category || undefined);
  const row = await tx([t.id], (q) => q.one<{ id: string }>(
    `insert into campaigns (tenant_id, ${FIELDS.join(", ")}) values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(",")}) returning id`, [t.id, ...vals]));
  return { tenantId: t.id, campaign: await getCampaign(t.id, row!.id), createdBrand: t.created };
}
