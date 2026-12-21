import "server-only";
import { tx, type Q } from "./db";
import { notFound } from "./http";
import type { Depth, ObjectiveType } from "@/lib/audit";

/** One brief of a brand: the brief and its window. (The table is still called `campaigns` — the shared foundation's name.) */
export type Competitor = { name: string; url?: string; /** "found" = looked up and verified from the name; "not_found" = no site could be verified */ url_basis?: "found" | "not_found"; url_confidence?: "high" | "medium" | "low" | null; url_why?: string };
export type PromisedKpi = { kpi: string; target: number | null; unit?: string };
export type BusinessValue = { currency?: string; aov?: number | null; lead_value?: number | null; lead_to_sale_pct?: number | null };
export type Budget = { currency?: string; total?: number | null; monthly?: { month: string; amount: number }[] };
export type NextCampaign = { start_date?: string | null; end_date?: string | null; budget?: number | null; notes?: string };
export type Campaign = {
  id: string; tenant_id: string; name: string; brand: string; category: string; brand_url: string; landing_urls: string[];
  /** The measurement window. */
  start_date: string | null; end_date: string | null;
  geography: string; languages: string; competitors: Competitor[];
  objective: string; objective_type: ObjectiveType; kpis_promised: PromisedKpi[]; audit_question: string;
  /** What was planned to be spent in the window (pacing) — exactly as typed, and parsed. */
  budget_text: string; budget: Budget; business_value: BusinessValue;
  brand_terms: string[]; platforms: string[]; next_campaign: NextCampaign; naming_hint: string;
  depth: Depth; cost_cap_usd: number; modelled_ok: boolean | null;
  status: string; is_demo: boolean; run_state: Record<string, unknown> | null; last_run: Record<string, unknown> | null; created_at: string; updated_at: string;
};

export const CAMPAIGN_COLS = `id, tenant_id, name, brand, category, brand_url, landing_urls, to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date,
  geography, languages, competitors, objective, objective_type, kpis_promised, audit_question, budget_text, budget, business_value, brand_terms, platforms, next_campaign, naming_hint,
  depth, cost_cap_usd::float8 cost_cap_usd, modelled_ok, status, is_demo, run_state, last_run, created_at, updated_at`;
const COLS = CAMPAIGN_COLS;

export async function getCampaign(tenantId: string, id: string): Promise<Campaign> {
  const c = await tx([tenantId], (q) => q.one<Campaign>(`select ${COLS} from campaigns where id = $1`, [id]));
  if (!c) throw notFound("Measurement brief");
  return c;
}
export const listCampaigns = (tenantId: string) => tx([tenantId], (q) => q.q<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc`, [tenantId]));
export async function latestCampaign(tenantId: string, q?: Q): Promise<Campaign | null> {
  const f = (qq: Q) => qq.one<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc limit 1`, [tenantId]);
  return q ? f(q) : tx([tenantId], f);
}

/** The brief a request works on: ?c=<id> when given, else the brand's newest. 404 when the brand has none. */
export async function activeCampaign(tenantId: string, id?: string | null): Promise<Campaign> {
  if (id && /^[0-9a-f-]{36}$/i.test(id)) return getCampaign(tenantId, id);
  const c = await latestCampaign(tenantId);
  if (!c) throw notFound("Measurement brief");
  return c;
}

const host = (u?: string | null) => {
  try {
    return u ? new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch {
    return "";
  }
};
/** Registrable host of the brand site, lower-case, no www. */
export const brandDomain = (c: Pick<Campaign, "brand_url">): string => host(c.brand_url);
export const competitorDomains = (c: Pick<Campaign, "competitors">): { name: string; domain: string }[] => c.competitors.map((x) => ({ name: x.name, domain: host(x.url) }));
/** Stable key for the shared market stores: the domain when known, else the normalised name. */
export const competitorKey = (x: { name: string; url?: string }): string => host(x.url) || x.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The brief's currency (brief → business value → INR). */
export const currencyOf = (c: Pick<Campaign, "budget" | "business_value">): string => (c.budget?.currency || c.business_value?.currency || "INR").toUpperCase();
