import type { Depth, ObjectiveType } from "@/lib/audit";

/** The measurement brief as `/api/campaigns` and `/api/brief` return it (the `campaigns` row — see `Campaign` in src/server/campaigns.ts). */
export type BriefCompetitor = { name: string; url?: string; url_basis?: "found" | "not_found"; url_confidence?: string | null; url_why?: string };
export type AuditBrief = {
  id: string; tenant_id: string; name: string; brand: string; category: string; brand_url: string; landing_urls: string[];
  start_date: string | null; end_date: string | null; geography: string; languages: string; competitors: BriefCompetitor[];
  objective: string; objective_type: ObjectiveType; kpis_promised: { kpi: string; target: number | null; unit?: string }[]; audit_question: string;
  budget_text: string; budget: { currency?: string; total?: number | null; monthly?: { month: string; amount: number }[]; monthly_basis?: string };
  business_value: { currency?: string; aov?: number | null; lead_value?: number | null; lead_to_sale_pct?: number | null };
  brand_terms: string[]; platforms: string[]; next_campaign: { start_date?: string | null; end_date?: string | null; budget?: number | null; notes?: string }; naming_hint: string;
  depth: Depth; cost_cap_usd: number; modelled_ok: boolean | null;
  status: string; is_demo: boolean; created_at: string; updated_at: string;
};

export type BriefDoc = { id: string; kind: string; filename: string; size: number; status: string; analysis: Record<string, unknown> | null; error: string | null };

/** Minimum the cost cap can be lowered to (the server clamps to the same range; the ceiling is COST_CAP_USD). */
export const MIN_CAP_USD = 0.25;

/**
 * The planned spend spread over the window's calendar months in proportion to the days of each month that fall inside
 * the window — the same arithmetic the server stores as `budget.monthly` ("assumed even"), shown live while typing.
 */
export function evenSpread(total: number | null, start: string, end: string): { month: string; amount: number; days: number }[] {
  if (!total || !start || !end) return [];
  const s = +new Date(start + "T00:00:00Z"), e = +new Date(end + "T00:00:00Z");
  if (!isFinite(s) || !isFinite(e) || e < s) return [];
  const days = Math.round((e - s) / 864e5) + 1;
  const out: { month: string; amount: number; days: number }[] = [];
  const first = new Date(s);
  for (let d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1)); +d <= e && out.length < 60; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    const a = Math.max(s, +d), b = Math.min(e, Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    const n = Math.round((b - a) / 864e5) + 1;
    out.push({ month: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, amount: Math.round((total * n) / days), days: n });
  }
  return out;
}
export const monthLabel = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "2-digit", timeZone: "UTC" });
