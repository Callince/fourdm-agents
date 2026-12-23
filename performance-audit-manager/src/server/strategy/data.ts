import "server-only";
import { tx } from "../db";
import type { Campaign } from "../campaigns";

/** Which fact column is "the result" for the audit's objective (leads fall back to platform conversions when the lead column is empty). */
export type ResultCol = "leads" | "purchases" | "installs" | "conversions" | "impressions";
export const RESULT_LABEL: Record<ResultCol, { one: string; many: string; cost: string }> = {
  leads: { one: "lead", many: "leads", cost: "Cost per lead" },
  purchases: { one: "purchase", many: "purchases", cost: "Cost per purchase" },
  installs: { one: "install", many: "installs", cost: "Cost per install" },
  conversions: { one: "conversion", many: "conversions", cost: "Cost per conversion" },
  impressions: { one: "impression", many: "impressions", cost: "Cost per impression" },
};

export type Totals = { spend: number; impressions: number; clicks: number; link_clicks: number; results: number; days: number; from: string | null; to: string | null; col: ResultCol; campaigns: number };
export type Monthly = { month: string; spend: number; impressions: number; clicks: number; results: number };

const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);

export async function pickResultCol(tenantId: string, campaignId: string, objective: Campaign["objective_type"]): Promise<ResultCol> {
  const s = await tx([tenantId], (q) => q.one<Record<string, number>>(
    `select coalesce(sum(leads),0)::float8 leads, coalesce(sum(purchases),0)::float8 purchases, coalesce(sum(installs),0)::float8 installs, coalesce(sum(conversions),0)::float8 conversions
       from fact_daily where campaign_id = $1 and in_window`, [campaignId]));
  const has = (k: string) => n(s?.[k]) > 0;
  if (objective === "awareness") return "impressions";
  const want: ResultCol = objective === "sales" ? "purchases" : objective === "app_installs" ? "installs" : "leads";
  return has(want) ? want : has("conversions") ? "conversions" : want;
}

export async function windowTotals(tenantId: string, campaignId: string, col: ResultCol): Promise<Totals> {
  const r = await tx([tenantId], (q) => q.one<Record<string, unknown>>(
    `select coalesce(sum(spend),0)::float8 spend, coalesce(sum(impressions),0)::float8 impressions, coalesce(sum(clicks),0)::float8 clicks, coalesce(sum(link_clicks),0)::float8 link_clicks,
            coalesce(sum(${col}),0)::float8 results, count(distinct date)::int days, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to", count(distinct platform || '|' || campaign)::int campaigns
       from fact_daily where campaign_id = $1 and in_window`, [campaignId]));
  return { spend: n(r?.spend), impressions: n(r?.impressions), clicks: n(r?.clicks), link_clicks: n(r?.link_clicks), results: n(r?.results), days: n(r?.days), from: (r?.from as string) ?? null, to: (r?.to as string) ?? null, col, campaigns: n(r?.campaigns) };
}

export const monthly = (tenantId: string, campaignId: string, col: ResultCol) => tx([tenantId], (q) => q.q<Monthly>(
  `select to_char(date_trunc('month', date),'YYYY-MM') "month", sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(${col})::float8 results
     from fact_daily where campaign_id = $1 and in_window group by 1 order by 1`, [campaignId]));

/** Weekly spend and results per platform × funnel stage, window + history — the planner's input (SQL for ctx.csv). */
export const weeklySql = (col: ResultCol) =>
  `select to_char(date_trunc('week', f.date)::date,'YYYY-MM-DD') as week, f.platform, coalesce(nullif(d.funnel_stage,''),'unclassified') as funnel_stage,
          bool_and(f.in_window) as in_window, count(distinct f.date)::int as days, sum(f.spend)::float8 as spend, sum(f.${col})::float8 as results
     from fact_daily f
     left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign
    where f.campaign_id = $1
    group by 1, 2, 3 order by 1`;

export type StageRow = { platform: string; funnel_stage: string; spend: number; impressions: number; clicks: number; results: number; days: number };
export const byStage = (tenantId: string, campaignId: string, col: ResultCol) => tx([tenantId], (q) => q.q<StageRow>(
  `select f.platform, coalesce(nullif(d.funnel_stage,''),'unclassified') funnel_stage, sum(f.spend)::float8 spend, sum(f.impressions)::float8 impressions, sum(f.clicks)::float8 clicks, sum(f.${col})::float8 results, count(distinct f.date)::int days
     from fact_daily f left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign
    where f.campaign_id = $1 and f.in_window group by 1, 2 order by 3 desc`, [campaignId]));

/** By creative format, conversion-stage campaigns only: a format is never compared across funnel stages. */
export type FormatRow = { format: string; spend: number; impressions: number; clicks: number; results: number; ads: number };
export const byFormat = (tenantId: string, campaignId: string, col: ResultCol) => tx([tenantId], (q) => q.q<FormatRow>(
  `select d.format, sum(f.spend)::float8 spend, sum(f.impressions)::float8 impressions, sum(f.clicks)::float8 clicks, sum(f.${col})::float8 results, count(distinct d.entity_key)::int ads
     from fact_daily f join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'ad' and d.platform = f.platform and d.campaign = f.campaign and d.adset = f.adset and d.ad = f.ad
     join dim_entity k on k.campaign_id = f.campaign_id and k.level = 'campaign' and k.platform = f.platform and k.campaign = f.campaign and k.funnel_stage in ('conversion', 'retargeting')
    where f.campaign_id = $1 and f.in_window and d.format <> '' group by 1 having sum(f.spend) > 0 order by 2 desc limit 8`, [campaignId]));

export type Ga4Totals = { sessions: number; engaged: number; key_events: number; days: number };
export async function ga4Totals(tenantId: string, campaignId: string): Promise<Ga4Totals> {
  const r = await tx([tenantId], (q) => q.one<Record<string, unknown>>(
    `select coalesce(sum(sessions),0)::float8 sessions, coalesce(sum(engaged_sessions),0)::float8 engaged, coalesce(sum(key_events),0)::float8 key_events, count(distinct date)::int days
       from fact_ga4_daily where campaign_id = $1 and in_window`, [campaignId]));
  return { sessions: n(r?.sessions), engaged: n(r?.engaged), key_events: n(r?.key_events), days: n(r?.days) };
}

export type CrmTotals = { leads: number; qualified: number; won: number; known: number };
export async function crmTotals(tenantId: string, c: Campaign): Promise<CrmTotals> {
  const r = await tx([tenantId], (q) => q.one<Record<string, unknown>>(
    `select count(*)::int leads, count(*) filter (where qualified)::int qualified, count(*) filter (where won)::int won, count(*) filter (where qualified is not null)::int known
       from crm_leads where (campaign_id = $1 or campaign_id is null) and ($2::date is null or lead_date >= $2::date) and ($3::date is null or lead_date <= $3::date)`, [c.id, c.start_date, c.end_date]));
  return { leads: n(r?.leads), qualified: n(r?.qualified), won: n(r?.won), known: n(r?.known) };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Weekly brand-search clicks (outcome), non-brand clicks (control) and awareness-stage spend — the causal read's input. */
export async function brandSearchWeekly(tenantId: string, c: Campaign): Promise<{ week: string; outcome: number; control: number; spend: number }[]> {
  const terms = [...new Set([c.brand, ...(c.brand_terms ?? [])].map((t) => t.trim().toLowerCase()).filter((t) => t.length > 2))];
  if (!terms.length) return [];
  const re = `(${terms.map(esc).join("|")})`;
  return tx([tenantId], async (q) => {
    const g = await q.q<{ week: string; outcome: number; control: number; days: number }>(
      `select to_char(date_trunc('week', date)::date,'YYYY-MM-DD') week, sum(case when lower(query) ~ $2 then clicks else 0 end)::float8 outcome,
              sum(case when lower(query) ~ $2 then 0 else clicks end)::float8 control, count(distinct date)::int days
         from gsc_rows where tenant_id = $1 and query <> '' and ($3::date is null or date <= $3::date) group by 1 order by 1`, [tenantId, re, c.end_date]);
    if (!g.length) return [];
    const s = await q.q<{ week: string; spend: number }>(
      `select to_char(date_trunc('week', f.date)::date,'YYYY-MM-DD') week, sum(f.spend)::float8 spend
         from fact_daily f join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign
        where f.campaign_id = $1 and d.funnel_stage = 'awareness' group by 1`, [c.id]);
    const sp = new Map(s.map((r) => [r.week, n(r.spend)]));
    return g.filter((r) => r.days >= 7).map((r) => ({ week: r.week, outcome: n(r.outcome), control: n(r.control), spend: sp.get(r.week) ?? 0 }));
  });
}

export type PrevAudit = { campaign_id: string; finished_at: string; window_end: string | null; score: number | null; lessons: { lesson: string }[] };
/** The brand's previous audit (not this one), so a new audit starts from what was learned last time. */
export const previousAudit = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.one<PrevAudit>(
  `select campaign_id, to_char(finished_at,'YYYY-MM-DD') finished_at, to_char(window_end,'YYYY-MM-DD') window_end, score, coalesce(lessons,'[]'::jsonb) lessons
     from audit_history where tenant_id = $1 and campaign_id <> $2 order by finished_at desc limit 1`, [tenantId, campaignId]));

export type SegmentRow = { key: string; name: string; definition: string; size: number | null; size_basis: string; recency_days: number | null; destination: string; use_next: string; overlap: { with?: string; pct?: number; rule?: string }[] | null };
export const storedSegments = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q<SegmentRow>(
  `select key, name, definition, size, size_basis, recency_days, destination, use_next, overlap from segments where campaign_id = $1 order by size desc nulls last`, [campaignId]));
