import "server-only";
import { tx } from "@/server/db";
import { currencyOf } from "@/server/campaigns";
import { addDays, daysIn, delta, expectedShare, iso, ratio, type Delta, type LensRow, type Period } from "@/lib/measure";
import { campaignKey, dayLabel, platformLabel, type CampaignRow, type Concentration, type DayPoint, type DeltaRow, type Kpi, type KpiKey, type Pacing, type PerfSummary, type Trend } from "@/components/measure/perf/shared";
import type { Scope } from "../period";
import { lensRows } from "./lens";
import { reachFor } from "./reach";
import { concentrationOf, trendOf } from "./stats";

/** Conversions a campaign needs on both sides before a change in its cost per conversion is listed as a mover. */
export const MIN_CONV_MOVER = 10;

export const METHOD =
  "Spend, impressions, clicks and conversions are sums of the daily platform rows held for this brief (fact_daily, in the brief's currency). " +
  "CTR is clicks ÷ impressions, CPM is spend per thousand impressions, cost per conversion is spend ÷ conversions, ROAS is platform-reported revenue ÷ spend; a ratio with a zero denominator is shown as a dash. " +
  "Reach is taken as the platform reported it for exactly this period; when no such row exists the largest reported sub-period is shown as a floor with its range, because reach cannot be added up. " +
  "Medium, placement and device come from the platforms' breakdown rows (ad_rows), converted to the brief's currency at the app's reference rate. " +
  "GA4 sessions are those GA4 traffic rows that were matched to a platform campaign. Changes compare the period with the comparison period chosen in the header. " +
  `A campaign counts as started in the period when its first stored delivery falls inside it, and as ended when its last delivery is more than two days before the end of the period. A change in cost per conversion is listed only with at least ${MIN_CONV_MOVER} conversions on both sides.`;

export async function dailySeries(s: Scope, period: Period, only?: { platform: string; campaign: string }): Promise<{ days: DayPoint[]; range: { a: string | null; b: string | null } }> {
  const { rows, range } = await tx([s.tenantId], async (q) => ({
    rows: await q.q<{ date: string; spend: number; impressions: number; clicks: number; conversions: number }>(
      `select to_char(date, 'YYYY-MM-DD') date, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(conversions)::float8 conversions
         from fact_daily where campaign_id = $1 and date between $2::date and $3::date ${only ? "and platform = $4 and campaign = $5" : ""} group by 1`,
      only ? [s.campaignId, period.from, period.to, only.platform, only.campaign] : [s.campaignId, period.from, period.to]),
    range: (await q.one<{ a: string | null; b: string | null }>(`select to_char(min(date), 'YYYY-MM-DD') a, to_char(max(date), 'YYYY-MM-DD') b from fact_daily where campaign_id = $1`, [s.campaignId])) ?? { a: null, b: null },
  }));
  const by = new Map(rows.map((r) => [r.date, r]));
  const days: DayPoint[] = [];
  const n = Math.min(daysIn(period), 800);
  for (let i = 0; i < n; i++) {
    const d = addDays(period.from, i), r = by.get(d);
    // A day inside what was pulled with no row is a day with no delivery (0). A day outside it is unknown (null).
    const known = !!range.a && !!range.b && d >= range.a && d <= range.b;
    days.push(r ? { date: d, spend: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions } : known ? { date: d, spend: 0, impressions: 0, clicks: 0, conversions: 0 } : { date: d, spend: null, impressions: null, clicks: null, conversions: null });
  }
  return { days, range };
}

async function pacingOf(s: Scope, currency: string): Promise<Pacing> {
  const c = s.campaign;
  const planned = c.budget?.total != null && isFinite(c.budget.total) && c.budget.total > 0 ? c.budget.total : null;
  if (!c.start_date || !c.end_date) return { planned, spent: 0, pct: null, expected_pct: null, window: null, through: null, note: "The brief has no measurement window, so pacing cannot be worked out." };
  const window = { from: c.start_date, to: c.end_date };
  const now = new Date(), day = now.toISOString().slice(0, 10);
  const yesterday = iso(new Date(Date.now() - 864e5));
  const [{ spent, today }] = await tx([s.tenantId], (q) => q.q<{ spent: number; today: boolean }>(
    `select coalesce(sum(spend), 0)::float8 spent, coalesce(bool_or(date = $4::date and spend > 0), false) today from fact_daily where campaign_id = $1 and date between $2::date and $3::date`,
    [s.campaignId, window.from, window.to, day]));
  // Today's spend is in (the five-minute refresh): the part of today that has passed counts, so pacing is not run ahead of.
  const partDay = today && day >= window.from && day <= window.to;
  const through = partDay ? day : yesterday < window.from ? null : yesterday > window.to ? window.to : yesterday;
  const expected_pct = expectedShare(window, now, partDay);
  const note = planned == null ? "No planned budget is set in the brief. Add it there to see pacing."
    : (c.budget?.currency && c.budget.currency.toUpperCase() !== currency) ? `The budget is in ${c.budget.currency}; spend is shown in ${currency}.`
    : partDay ? `Counted to today, ${now.toISOString().slice(11, 16)} UTC — today is still changing.`
    : through === window.to ? "The measurement window has ended: this is the final position." : through ? `Counted to ${dayLabel(through)}.` : "The measurement window has not started yet.";
  return { planned, spent, pct: ratio(spent, planned), expected_pct, window, through, note };
}

const d4 = (now: LensRow, before: LensRow | undefined | null, hasCompare: boolean): DeltaRow["d"] => {
  const b = hasCompare ? before : null;
  // A row with no delivery in the comparison period has 0 there (the period was pulled) — but only when a comparison exists at all.
  const z = (v: number | null | undefined) => (hasCompare ? v ?? 0 : null);
  return { spend: delta(now.spend, z(b?.spend)), cpa: delta(now.cpa, b?.cpa ?? null), ctr: delta(now.ctr, b?.ctr ?? null), conversions: delta(now.conversions, z(b?.conversions)) };
};

export async function perfSummary(s: Scope): Promise<PerfSummary> {
  const currency = currencyOf(s.campaign);
  const cmp = s.compare;
  const [now, prev, campNow, campPrev, med, reachNow, reachPrev, series, seriesPrev, pacing, meta] = await Promise.all([
    lensRows(s, { lens: "platform", by2: "funnel_stage" }),
    cmp ? lensRows(s, { lens: "platform", period: cmp }) : null,
    lensRows(s, { lens: "campaign", limit: 2000 }),
    cmp ? lensRows(s, { lens: "campaign", period: cmp, limit: 2000 }) : null,
    lensRows(s, { lens: "medium" }),
    reachFor(s, s.period),
    cmp ? reachFor(s, cmp) : null,
    dailySeries(s, s.period),
    cmp ? dailySeries(s, cmp) : null,
    pacingOf(s, currency),
    tx([s.tenantId], async (q) => ({
      dims: await q.q<{ platform: string; campaign: string; campaign_type: string; objective: string; funnel_stage: string; audience_type: string; geo: string }>(
        `select platform, campaign, campaign_type, objective, funnel_stage, audience_type, geo from dim_entity where campaign_id = $1 and level = 'campaign'`, [s.campaignId]),
      flights: await q.q<{ platform: string; campaign: string; a: string; b: string }>(
        `select platform, campaign, to_char(min(date), 'YYYY-MM-DD') a, to_char(max(date), 'YYYY-MM-DD') b from fact_daily where campaign_id = $1 and (spend > 0 or impressions > 0) group by 1, 2`, [s.campaignId]),
      mediums: await q.q<{ platform: string; campaign: string; medium: string }>(
        `select a.platform, a.campaign, a.medium from ad_rows a join dim_entity ec on ec.campaign_id = $1 and ec.level = 'campaign' and ec.platform = a.platform and ec.campaign = a.campaign
          where a.tenant_id = $2 and a.date between $3::date and $4::date and a.medium <> '' group by 1, 2, 3 order by sum(a.spend) desc`, [s.campaignId, s.tenantId, s.period.from, s.period.to]),
    })),
  ]);
  const gaps: string[] = [...now.gaps, ...med.gaps.filter((g) => g.startsWith("Rows billed"))];
  const hasCmp = !!prev && prev.coverage.days_with_data > 0;
  if (cmp && !hasCmp) gaps.push(`No delivery is stored for the comparison period (${dayLabel(cmp.from)} – ${dayLabel(cmp.to)}), so changes are not shown.`);

  // ── headline figures ──
  const t = now.total, p = hasCmp ? prev!.total : null;
  const has = now.coverage.days_with_data > 0;
  const v = (x: number | null) => (has ? x : null);
  const k = (a: number | null, b: number | null | undefined): Kpi => delta(v(a), p ? b ?? null : null);
  const kpis: Record<KpiKey, Kpi> = {
    spend: k(t.spend, p?.spend), impressions: k(t.impressions, p?.impressions), clicks: k(t.clicks, p?.clicks), ctr: k(t.ctr, p?.ctr), cpm: k(t.cpm, p?.cpm), cpc: k(t.cpc, p?.cpc),
    conversions: k(t.conversions, p?.conversions), cpa: k(t.cpa, p?.cpa), revenue: k(t.revenue > 0 ? t.revenue : null, p && p.revenue > 0 ? p.revenue : null), roas: k(t.roas, p?.roas),
    sessions: k(t.sessions, p?.sessions), engaged_rate: k(ratio(t.engaged_sessions, t.sessions), p ? ratio(p.engaged_sessions, p.sessions) : null),
    reach: { ...delta(reachNow.value, hasCmp ? reachPrev?.value ?? null : null), basis: reachNow.basis, note: reachNow.note, low: reachNow.low, high: reachNow.high },
  };
  if (has && reachNow.value == null) gaps.push(`Reach: ${reachNow.note ?? "not reported"}`);
  if (has && t.revenue <= 0) gaps.push("The ad platforms recorded no revenue for these campaigns, so revenue and ROAS cannot be shown. Conversions are counted instead.");
  if (pacing.planned == null) gaps.push(pacing.note);

  // ── platforms, with change ──
  const prevPlat = new Map((prev?.rows ?? []).map((r) => [r.key, r]));
  const platforms: DeltaRow[] = now.rows.map((r) => ({ ...r, d: d4(r, prevPlat.get(r.key), hasCmp) }));
  const stages = now.by2?.keys ?? [];
  const stage_split = { stages, rows: now.rows.map((r) => ({ platform: r.key, label: platformLabel(r.key), total: r.spend, by: Object.fromEntries(stages.map((st) => [st, now.by2?.cells[r.key]?.[st]?.spend ?? 0])) })) };

  // ── every campaign that ran ──
  const dim = new Map(meta.dims.map((d) => [campaignKey(d.platform, d.campaign), d]));
  const flight = new Map(meta.flights.map((f) => [campaignKey(f.platform, f.campaign), f]));
  const mediumsOf = new Map<string, string[]>();
  for (const m of meta.mediums) { const key = campaignKey(m.platform, m.campaign); mediumsOf.set(key, [...(mediumsOf.get(key) ?? []), m.medium]); }
  const prevCamp = new Map((campPrev?.rows ?? []).map((r) => [r.key, r]));
  const dataMin = series.range.a, dataMax = series.range.b;
  const edge = dataMax && dataMax < s.period.to ? dataMax : s.period.to;
  const liveFrom = addDays(edge, -2);
  const campaigns: CampaignRow[] = campNow.rows.map((r) => {
    const d = dim.get(r.key), f = flight.get(r.key);
    const [platform, ...rest] = r.key.split("::");
    const first = f?.a ?? null, last = f?.b ?? null;
    return {
      ...r, d: d4(r, prevCamp.get(r.key), hasCmp),
      platform: d?.platform ?? platform, campaign: d?.campaign ?? rest.join("::"), campaign_type: d?.campaign_type ?? "", objective: d?.objective ?? "", funnel_stage: d?.funnel_stage ?? "", audience_type: d?.audience_type ?? "", geo: d?.geo ?? "",
      mediums: mediumsOf.get(r.key) ?? [], first_date: first, last_date: last,
      started: !!first && first >= s.period.from && first <= s.period.to && !!dataMin && first > dataMin,
      ended: !!last && last >= s.period.from && last < liveFrom,
      active: !!last && last >= liveFrom,
    };
  });
  const campaigns_run = { count: campaigns.length, active_now: campaigns.filter((c) => c.active).length, started_in_period: campaigns.filter((c) => c.started).length, ended_in_period: campaigns.filter((c) => c.ended).length };

  // ── movers: the biggest absolute changes ──
  const movers: PerfSummary["movers"] = { spend: [], cpa: [] };
  if (hasCmp) {
    const keys = new Set([...campNow.rows.map((r) => r.key), ...(campPrev?.rows ?? []).map((r) => r.key)]);
    const nowBy = new Map(campNow.rows.map((r) => [r.key, r]));
    const all = [...keys].map((key) => {
      const a = nowBy.get(key), b = prevCamp.get(key);
      const [platform] = key.split("::");
      return { key, label: (a ?? b)!.label, platform, a, b };
    });
    movers.spend = all.map((x) => ({ key: x.key, label: x.label, platform: x.platform, delta: delta(x.a?.spend ?? 0, x.b?.spend ?? 0), diff: (x.a?.spend ?? 0) - (x.b?.spend ?? 0) }))
      .filter((x) => x.diff !== 0).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)).slice(0, 6);
    movers.cpa = all.filter((x) => x.a?.cpa != null && x.b?.cpa != null && x.a.conversions >= MIN_CONV_MOVER && x.b.conversions >= MIN_CONV_MOVER)
      .map((x) => ({ key: x.key, label: x.label, platform: x.platform, delta: delta(x.a!.cpa, x.b!.cpa), diff: x.a!.cpa! - x.b!.cpa! }))
      .filter((x) => x.diff !== 0).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)).slice(0, 6);
  }

  // ── statistics (Python) ──
  let trend: Trend | null = null, concentration: Concentration | null = null;
  if (has) {
    try { [trend, concentration] = await Promise.all([trendOf(series.days), concentrationOf(campNow.rows)]); }
    catch (e) { gaps.push(`The trend and concentration statistics could not be computed (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}).`); }
  }

  return {
    currency, period: s.period, compare: cmp, kpis, pacing, platforms, mediums: med.rows, stage_split, campaigns_run,
    daily: series.days, compare_daily: hasCmp ? seriesPrev!.days : [],
    top_campaigns: campaigns.slice(0, 10), campaigns, movers, trend, concentration, coverage: now.coverage,
    method: METHOD + (trend ? ` ${trend.method}` : "") + (concentration ? ` ${concentration.method}` : ""),
    gaps: [...new Set(gaps.filter((g) => !g.startsWith("GA4 sessions are matched to a campaign")))],
  };
}

export type Headline = { key: string; label: string; delta: Delta; unit: "money" | "int" | "pct"; good: "up" | "down" };

/** Headline figures for the overview: one query, no Python. */
export async function summary(s: Scope): Promise<Headline[]> {
  const sums = (p: Period | null) => p ? tx([s.tenantId], (q) => q.one<{ n: number; spend: number; impressions: number; clicks: number; conversions: number }>(
    `select count(*)::int n, coalesce(sum(spend), 0)::float8 spend, coalesce(sum(impressions), 0)::float8 impressions, coalesce(sum(clicks), 0)::float8 clicks, coalesce(sum(conversions), 0)::float8 conversions
       from fact_daily where campaign_id = $1 and date between $2::date and $3::date`, [s.campaignId, p.from, p.to])) : Promise.resolve(null);
  const [a0, b0] = await Promise.all([sums(s.period), sums(s.compare)]);
  const a = a0?.n ? a0 : null, b = b0?.n ? b0 : null;   // no stored rows = not measured, never zero
  return [
    { key: "spend", label: "Spend", delta: delta(a?.spend, b?.spend), unit: "money", good: "up" },
    { key: "impressions", label: "Impressions", delta: delta(a?.impressions, b?.impressions), unit: "int", good: "up" },
    { key: "clicks", label: "Clicks", delta: delta(a?.clicks, b?.clicks), unit: "int", good: "up" },
    { key: "ctr", label: "CTR", delta: delta(a ? ratio(a.clicks, a.impressions) : null, b ? ratio(b.clicks, b.impressions) : null), unit: "pct", good: "up" },
    { key: "conversions", label: "Conversions", delta: delta(a?.conversions, b?.conversions), unit: "int", good: "up" },
    { key: "cpa", label: "Cost per conversion", delta: delta(a ? ratio(a.spend, a.conversions) : null, b ? ratio(b.spend, b.conversions) : null), unit: "money", good: "down" },
  ];
}
