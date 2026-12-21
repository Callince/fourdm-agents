import "server-only";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { runPy } from "@/server/py";
import type { Basis, Measured, Period } from "@/lib/measure";
import type { Curve, MatchedCampaign, MatchRules, Pace, UnplannedRow } from "./types";

/** What `funnelfill_compute` returns for one period (python/bmm/funnelfill). */
export type PySegment = {
  id: string; name: string; funnel_stage: string; platform: string;
  available: Measured; planned_reach: number | null; reached: Measured;
  fill: number | null; fill_low: number | null; fill_high: number | null; vs_plan: number | null;
  frequency: number | null; spend: number; impressions: number; clicks: number; link_clicks: number; conversions: number;
  cost_per_1000_reached: number | null; matched_entities: number; note: string; matched?: MatchedCampaign[];
};
export type PyStage = {
  stage: string; label: string; available: number | null; available_overlap: boolean; available_note: string;
  reached: Measured; fill: number | null; fill_low: number | null; fill_high: number | null; engaged: Measured; converted: Measured;
  spend: number; segments: number; impressions: number; clicks: number; link_clicks: number; conversions: number; leads: number; video_views: number; engagements: number;
  sessions: number | null; engaged_sessions: number | null; key_events: number | null; ga4_coverage: number | null; ga4_basis: Basis; frequency: number | null;
};
export type PyFill = {
  period: Period;
  total: { available: number | null; reached: Measured; fill: number | null; spend: number; impressions: number; clicks: number; conversions: number };
  top_of_funnel: { reach: Measured; impressions: number; frequency: number | null; available: number | null; fill: number | null; spend: number; cost_per_1000_reached: number | null };
  stages: PyStage[]; segments: PySegment[];
  unplanned: { spend: number; impressions: number; entities: number; clicks: number; conversions: number; rows: UnplannedRow[] };
  all_delivery: { spend: number; impressions: number; clicks: number; link_clicks: number; conversions: number };
};
export type PyResult = {
  now: PyFill; to_date: PyFill | null; before: PyFill | null;
  curves: Record<string, Curve>; stage_curves: Record<string, Curve>; pace: Record<string, Pace | null>;
  curve_period: Period; gaps: string[]; reach_rows: number;
};
export type PySegmentIn = { id: string; name: string; funnel_stage: string; platform: string; available_size: number | null; size_basis?: string; size_source?: string; planned_reach?: number | null; match: MatchRules; sort: number };

const minDate = (...d: (string | null | undefined)[]) => d.filter((x): x is string => !!x).sort()[0];

/**
 * Which dim_entity rows describe delivery, over alias `d` with $1 = the brief. Meta names every ad, so its rows are ad
 * level. Google Ads reports ad groups without ad names, and Performance Max (like every campaign-by-day connector)
 * reports the campaign only — those have no ad-level row at all. Reading ad level alone left every such campaign
 * without a funnel stage. This takes the finest level each campaign or ad group actually has.
 */
export const FINEST_LEVEL = `(d.level = 'ad'
  or (d.level = 'adset' and not exists (select 1 from dim_entity x where x.campaign_id = $1 and x.level = 'ad' and x.platform = d.platform and x.campaign = d.campaign and x.adset = d.adset))
  or (d.level = 'campaign' and not exists (select 1 from dim_entity x where x.campaign_id = $1 and x.level <> 'campaign' and x.platform = d.platform and x.campaign = d.campaign)))`;

/**
 * Hand the brief's delivery, the platforms' reach rows and the plan to Python and get the fill back.
 * Rows travel as temp CSVs (a real account has hundreds of thousands of daily rows); Python removes them.
 */
export async function runFill(
  tenantId: string, campaignId: string, segments: PySegmentIn[],
  periods: { now: Period; to_date?: Period | null; before?: Period | null }, opts: { curves?: boolean; onLog?: (l: string) => void } = {},
): Promise<PyResult> {
  const lo = minDate(periods.now.from, periods.to_date?.from, periods.before?.from)!;
  const hi = periods.now.to;
  const [entities, facts, reach, ga4] = await Promise.all([
    exportCsv(tenantId,
      `select platform, campaign, adset, max(funnel_stage) funnel_stage, max(audience) audience, max(audience_type) audience_type
         from dim_entity d where campaign_id = $1 and ${FINEST_LEVEL} group by 1,2,3`, [campaignId]),
    exportCsv(tenantId,
      `select platform, campaign, adset, to_char(date,'YYYY-MM-DD') date, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks,
              sum(link_clicks)::float8 link_clicks, sum(conversions)::float8 conversions, sum(leads)::float8 leads, sum(video_views)::float8 video_views, sum(engagements)::float8 engagements
         from fact_daily where campaign_id = $1 and date between $2 and $3 group by 1,2,3,4`, [campaignId, lo, hi]),
    exportCsv(tenantId,
      `select platform, level, campaign, adset, to_char(period_start,'YYYY-MM-DD') period_start, to_char(period_end,'YYYY-MM-DD') period_end, reach
         from ad_reach where tenant_id = $1 and level in ('campaign','adset') and reach is not null and period_end >= $2 and period_start <= $3 order by pulled_at, id`, [tenantId, lo, hi]),
    exportCsv(tenantId,
      `select platform, campaign, to_char(date,'YYYY-MM-DD') date, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
         from fact_ga4_daily where campaign_id = $1 and campaign <> '' and match <> 'unmatched' and date between $2 and $3 group by 1,2,3`, [campaignId, lo, hi]),
  ]);
  return withCleanup([entities.path, facts.path, reach.path, ga4.path], () =>
    runPy<PyResult>("funnelfill_compute", {
      segments, periods: { now: periods.now, to_date: periods.to_date ?? null, before: periods.before ?? null }, curves: opts.curves !== false,
      entities_path: entities.path, facts_path: facts.path, reach_path: reach.path, ga4_path: ga4.path,
    }, { timeoutMs: 240_000, onLog: opts.onLog }));
}
