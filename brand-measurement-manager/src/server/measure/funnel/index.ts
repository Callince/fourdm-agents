// Funnel fill (slice B2): unique people reached ÷ the audience available in each planned segment, for any period.
// The matching, the reach rule and the roll-ups are computed in python/bmm/funnelfill; this file gathers the rows,
// shapes the result and caches it per brief × period.
import "server-only";
import { tx } from "@/server/db";
import { currencyOf } from "@/server/campaigns";
import { STAGES, delta, type Delta, type FunnelFill, type Measured, type Period } from "@/lib/measure";
import type { Scope } from "../period";
import { cached } from "../cache";
import { runFill, type PyFill, type PyResult } from "./data";
import { listPlan } from "./plan";
import type { FunnelDetail, SegmentDetail, StageDetail } from "./types";

export type { FunnelDetail, SegmentDetail, StageDetail, PlanSegment, MatchRules, SegmentInput, Suggestion, Pace, Curve } from "./types";

export const FUNNEL_METHOD = [
  "Fill is the number of different people reached in the period divided by the audience that exists in the planned segment.",
  "Reach is never added up. A figure is “observed” only when the platform reported one reach row that lies inside the period and covers every day the campaign delivered in it.",
  "Otherwise it is “estimated”: the value is the floor (the largest reported sub-period) and the ceiling is the sum of sub-periods, never above impressions.",
  "A segment served by several campaigns or ad sets has no de-duplicated figure. Its floor is the largest of them and its ceiling their sum, capped at the available audience.",
  "A stage adds the available audience of its segments only across different platforms, or where the plan says they do not overlap. Otherwise it takes the largest and flags it.",
  "Engaged is link clicks and converted is conversions, as the platforms report them. Site sessions come from analytics where the campaign could be matched.",
  "Delivery belongs to the first planned segment, in plan order, whose rules all match. Delivery that matches none is shown as unplanned and left out of the fill.",
  "Pace fits a saturation curve to the weekly cumulative reach when there are at least 6 weekly points; with fewer it is a straight line over the last four weeks, and says so.",
];

const NONE: Measured = { value: null, basis: "estimated" };

function shape(s: Scope, r: PyResult, plan: Awaited<ReturnType<typeof listPlan>>, toDate: Period | null, dataRange: { from: string | null; to: string | null }): FunnelDetail {
  const now = r.now, td = r.to_date ?? (toDate ? r.now : null), bf = r.before;
  const planBy = new Map(plan.map((p) => [p.id, p]));
  const pick = (f: PyFill | null, id: string) => f?.segments.find((x) => x.id === id) ?? null;
  const segments: SegmentDetail[] = now.segments.map((x) => {
    const p = planBy.get(x.id);
    const t = pick(td, x.id), b = pick(bf, x.id);
    const curve = r.curves[x.id];
    return {
      id: x.id, name: x.name, funnel_stage: x.funnel_stage, platform: x.platform, available: x.available, planned_reach: x.planned_reach, reached: x.reached,
      fill: x.fill, vs_plan: x.vs_plan, frequency: x.frequency, spend: x.spend, impressions: x.impressions, clicks: x.clicks, conversions: x.conversions,
      cost_per_1000_reached: x.cost_per_1000_reached, matched_entities: x.matched_entities, note: x.note,
      fill_low: x.fill_low, fill_high: x.fill_high, link_clicks: x.link_clicks,
      planned_budget: p?.planned_budget ?? null, notes: p?.notes ?? "", sort: p?.sort ?? 0, origin: p?.origin ?? "manual", match: p?.match ?? {},
      matched: x.matched ?? [],
      to_date: t ? { reached: t.reached, fill: t.fill, spend: t.spend } : null,
      before: b ? { reached: b.reached, fill: b.fill, spend: b.spend } : null,
      curve: curve?.points?.length ? curve : null, pace: r.pace[x.id] ?? null,
    };
  });
  const stages: StageDetail[] = now.stages.map((x) => {
    const meta = STAGES.find((m) => m.key === x.stage)!;
    const t = td?.stages.find((y) => y.stage === x.stage) ?? null;
    const curve = r.stage_curves[x.stage];
    return { ...x, label: meta.label, short: meta.short, color: meta.color, curve: curve?.points?.length ? curve : null, to_date: t ? { reached: t.reached, fill: t.fill } : null };
  });

  const useTop = (now.stages.find((x) => x.stage === "awareness")?.segments ?? 0) > 0;
  const head = (f: PyFill | null) => {
    if (!f) return null;
    if (useTop) { const t = f.top_of_funnel; return { reach: t.reach, available: t.available, fill: t.fill, frequency: t.frequency, cp: t.cost_per_1000_reached, impressions: t.impressions }; }
    const v = f.total.reached.value;
    return { reach: f.total.reached, available: f.total.available, fill: f.total.fill, frequency: v ? f.total.impressions / v : null, cp: v ? (f.total.spend / v) * 1000 : null, impressions: f.total.impressions };
  };
  const h = head(now)!, hb = head(bf), ht = head(td);
  const d = (a: number | null | undefined, b: number | null | undefined): Delta => delta(a, bf ? b : null);
  const all = now.all_delivery;
  const gaps = [...r.gaps];
  if (!plan.length) gaps.unshift("No audience plan has been entered for this brief, so there is no available audience to measure fill against. Suggest one from the campaigns that ran, or import the media plan.");
  if (all.impressions <= 0)
    gaps.unshift(dataRange.from
      ? `No paid delivery is stored for ${s.period.from} to ${s.period.to}. The data pulled for this brief runs from ${dataRange.from} to ${dataRange.to}.`
      : "No paid delivery has been pulled for this brief yet. Connect an ad account and refresh the data.");
  else if (!r.reach_rows) gaps.push("The platforms' reach rows have not been pulled for these dates, so no reach can be shown. Refresh the data, or get exact reach for these dates.");
  if (s.compare && bf && bf.all_delivery.impressions <= 0) gaps.push(`There is no delivery in the comparison period (${s.compare.from} to ${s.compare.to}), so changes are not shown.`);

  return {
    period: s.period, compare: s.compare, to_date_period: toDate, curve_period: plan.length ? r.curve_period : null, currency: currencyOf(s.campaign), has_plan: plan.length > 0,
    total: { available: now.total.available, reached: now.total.reached, fill: now.total.fill, spend: now.total.spend },
    top_of_funnel: { reach: now.top_of_funnel.reach, impressions: now.top_of_funnel.impressions, frequency: now.top_of_funnel.frequency, available: now.top_of_funnel.available, fill: now.top_of_funnel.fill },
    stages, segments,
    unplanned: { ...now.unplanned, share: all.spend > 0 ? now.unplanned.spend / all.spend : null },
    headline: {
      scope: useTop ? "top_of_funnel" : "plan", label: useTop ? "Top of the funnel" : "All planned segments",
      reach: plan.length ? h.reach : NONE, reach_delta: d(h.reach.value, hb?.reach.value), available: h.available,
      fill: d(h.fill, hb?.fill), frequency: d(h.frequency, hb?.frequency), cost_per_1000_reached: d(h.cp, hb?.cp),
      spend: d(all.spend, bf?.all_delivery.spend), impressions: d(h.impressions, hb?.impressions),
      to_date: ht && toDate ? { reach: ht.reach, fill: ht.fill } : null,
    },
    all_delivery: { spend: all.spend, impressions: all.impressions, clicks: all.clicks, conversions: all.conversions },
    data: { ...dataRange, reach_rows: r.reach_rows },
    exact_reach_would_help: segments.some((x) => x.reached.basis === "estimated" && x.impressions > 0),
    gaps, method: FUNNEL_METHOD,
  };
}

async function compute(s: Scope): Promise<FunnelDetail> {
  const [plan, range] = await Promise.all([
    listPlan(s.tenantId, s.campaignId),
    tx([s.tenantId], (q) => q.one<{ from: string | null; to: string | null }>(
      `select to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to" from fact_daily where campaign_id = $1`, [s.campaignId])),
  ]);
  const start = s.campaign.start_date;
  // "Achievement to date": the flight so far, brief start → the end of the chosen period.
  const toDate: Period | null = start && start <= s.period.to ? { from: start, to: s.period.to } : null;
  const same = !!toDate && toDate.from === s.period.from;
  const r = await runFill(s.tenantId, s.campaignId,
    plan.map((p) => ({ id: p.id, name: p.name, funnel_stage: p.funnel_stage, platform: p.platform, available_size: p.available_size, size_basis: p.size_basis, size_source: p.size_source, planned_reach: p.planned_reach, match: p.match ?? {}, sort: p.sort })),
    { now: s.period, to_date: same ? null : toDate, before: s.compare });
  return shape(s, r, plan, toDate, { from: range?.from ?? null, to: range?.to ?? null });
}

/** The full result the Funnel fill page shows (cached per brief × period × comparison). */
export const funnelDetail = (s: Scope, opts: { fresh?: boolean } = {}): Promise<FunnelDetail> => cached(s, "funnel", `fill|${s.compareMode}`, () => compute(s), opts);

/** Funnel fill of a brief in a period. The contract other slices import. */
export async function funnelFill(s: Scope): Promise<FunnelFill> {
  return funnelDetail(s);
}

/** Headline figures for an overview: each against the comparison period. Cheap once the page's result is cached. */
export async function funnelSummary(s: Scope): Promise<{
  scope: "top_of_funnel" | "plan"; reach: Delta; reach_basis: Measured["basis"]; reach_low: number | null; reach_high: number | null;
  available: number | null; fill: Delta; frequency: Delta; cost_per_1000_reached: Delta; spend: Delta; unplanned_share: number | null; segments: number; gaps: string[];
}> {
  const f = await funnelDetail(s);
  const h = f.headline;
  return {
    scope: h.scope, reach: h.reach_delta, reach_basis: h.reach.basis, reach_low: h.reach.low ?? null, reach_high: h.reach.high ?? null, available: h.available,
    fill: h.fill, frequency: h.frequency, cost_per_1000_reached: h.cost_per_1000_reached, spend: h.spend, unplanned_share: f.unplanned.share, segments: f.segments.length, gaps: f.gaps,
  };
}
export { funnelSummary as summary };
