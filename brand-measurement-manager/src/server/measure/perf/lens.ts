import "server-only";
import { tx } from "@/server/db";
import { currencyOf } from "@/server/campaigns";
import { fx, fxRate } from "@/server/features/fx";
import { LENSES, ratio, type LensKey, type LensRow, type Period } from "@/lib/measure";
import { AD_ROWS_LENSES, GA4_LENSES, TIME_LENSES, dayLabel, lensLabel, type LensResult } from "@/components/measure/perf/shared";
import type { Scope } from "../period";

/**
 * The lens engine: paid delivery of a brief and a period grouped by any lens, optionally crossed with a second lens and
 * filtered by any number of others. One base relation `b` (a day × ad row with every attribute) is built either from
 * fact_daily (brief currency) or — when medium / device is involved — from ad_rows (account currency, converted at the
 * same reference rate the features stage uses). A lens is a whitelisted SQL expression over `b`; nothing from the
 * request is ever put into the SQL text.
 */

const EXPR: Record<LensKey, string> = {
  platform: "b.platform",
  medium: "b.medium",
  device: "b.device",
  geo: "b.geo",
  campaign: "(b.platform || '::' || b.campaign)",
  campaign_type: "b.campaign_type",
  objective: "b.objective",
  funnel_stage: "b.funnel_stage",
  adset: "(b.platform || '::' || b.campaign || '::' || b.adset)",
  audience: "b.audience",
  audience_type: "b.audience_type",
  theme: "b.theme",
  sub_theme: "b.sub_theme",
  hook: "b.hook",
  offer: "b.offer",
  format: "b.format",
  ad: "(b.platform || '::' || b.campaign || '::' || b.adset || '::' || b.ad)",
  month: "to_char(b.date, 'YYYY-MM')",
  week: "to_char(date_trunc('week', b.date), 'YYYY-MM-DD')",
  weekday: "(extract(isodow from b.date)::int)::text",
};
const GA4_EXPR: Partial<Record<LensKey, string>> = Object.fromEntries(GA4_LENSES.map((k) => [k, EXPR[k]]));
export const isLens = (k: unknown): k is LensKey => typeof k === "string" && LENSES.some((l) => l.key === k);
export const lensName = (k: LensKey) => LENSES.find((l) => l.key === k)?.label ?? k;

const SUMS = ["spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "purchases", "revenue", "video_views", "thruplays", "engagements"] as const;
type Sums = Record<(typeof SUMS)[number], number> & { entities: number; days: number };
type Ga4 = { sessions: number; engaged_sessions: number; key_events: number };
const SORTABLE = new Set<string>(["key", "label", ...SUMS, "sessions", "engaged_sessions", "key_events", "ctr", "cpm", "cpc", "cvr", "cpa", "roas", "engagement_rate", "view_rate", "spend_share", "entities", "days"]);

/** Sums → the row every lens returns. A ratio whose denominator is zero is null. ROAS is null when no revenue is recorded. */
export function toLensRow(key: string, label: string, m: Sums, ga4: Ga4 | null, allSpend: number | null): LensRow {
  return {
    key, label,
    spend: m.spend, impressions: m.impressions, clicks: m.clicks, link_clicks: m.link_clicks, conversions: m.conversions, leads: m.leads, purchases: m.purchases, revenue: m.revenue,
    video_views: m.video_views, thruplays: m.thruplays, engagements: m.engagements,
    sessions: ga4 ? ga4.sessions : null, engaged_sessions: ga4 ? ga4.engaged_sessions : null, key_events: ga4 ? ga4.key_events : null,
    ctr: ratio(m.clicks, m.impressions), cpm: ((v) => (v == null ? null : v * 1000))(ratio(m.spend, m.impressions)), cpc: ratio(m.spend, m.clicks), cvr: ratio(m.conversions, m.clicks),
    cpa: ratio(m.spend, m.conversions), roas: m.revenue > 0 ? ratio(m.revenue, m.spend) : null,
    engagement_rate: ratio(m.engagements, m.impressions), view_rate: ratio(m.video_views, m.impressions), spend_share: ratio(m.spend, allSpend),
    entities: m.entities, days: m.days,
  };
}
const ZERO: Sums = { spend: 0, impressions: 0, clicks: 0, link_clicks: 0, conversions: 0, leads: 0, purchases: 0, revenue: 0, video_views: 0, thruplays: 0, engagements: 0, entities: 0, days: 0 };
export const emptyRow = (key = "", label = "Total"): LensRow => toLensRow(key, label, ZERO, null, null);

export type LensOpts = { lens: LensKey; by2?: LensKey; filters?: Partial<Record<LensKey, string[]>>; period?: Period; limit?: number; sort?: keyof LensRow };

type Base = { sql: string; params: unknown[]; source: "fact_daily" | "ad_rows"; classified: boolean; gaps: string[] };

const ATTRS = (classified: boolean) => `
  coalesce(nullif(e.geo, ''), ec.geo, '') geo, coalesce(nullif(e.campaign_type, ''), ec.campaign_type, '') campaign_type, coalesce(nullif(e.objective, ''), ec.objective, '') objective,
  coalesce(nullif(e.funnel_stage, ''), ec.funnel_stage, '') funnel_stage, coalesce(nullif(e.audience, ''), ec.audience, '') audience, coalesce(nullif(e.audience_type, ''), ec.audience_type, '') audience_type,
  coalesce(nullif(e.format, ''), ec.format, '') format,
  ${classified
    ? `coalesce(nullif(n.theme, ''), nullif(nc.theme, ''), 'other') theme, coalesce(nullif(n.sub_theme, ''), nc.sub_theme, '') sub_theme, coalesce(nullif(n.hook, ''), nc.hook, '') hook, coalesce(nullif(n.offer, ''), nc.offer, '') offer`
    : `coalesce(nullif(e.theme, ''), ec.theme, '') theme, ''::text sub_theme, ''::text hook, ''::text offer`}`;
const NARR = (classified: boolean) => classified
  ? `left join narrative_map n on n.campaign_id = $1 and n.entity_key = e.entity_key left join narrative_map nc on nc.campaign_id = $1 and nc.entity_key = ec.entity_key`
  : "";

/** The base relation for a period. Parameters $1 brief, $2 from, $3 to (and, for ad_rows, $4 tenant, $5 rates, $6 brief currency). */
async function baseFor(s: Scope, period: Period, lenses: LensKey[]): Promise<Base> {
  const classified = ((await tx([s.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from narrative_map where campaign_id = $1`, [s.campaignId])))?.n ?? 0) > 0;
  const gaps: string[] = [];
  if (!lenses.some((l) => AD_ROWS_LENSES.includes(l))) {
    return {
      source: "fact_daily", classified, gaps, params: [s.campaignId, period.from, period.to],
      sql: `select f.date, f.platform, f.campaign, f.adset, f.ad, f.spend, f.impressions, f.clicks, f.link_clicks, f.conversions, f.leads, f.purchases, f.revenue, f.video_views, f.thruplays, f.engagements,
                   ''::text medium, ''::text device, ${ATTRS(classified)}
              from fact_daily f
              left join dim_entity e on e.campaign_id = f.campaign_id and e.level = 'ad' and e.platform = f.platform and e.campaign = f.campaign and e.adset = f.adset and e.ad = f.ad
              left join dim_entity ec on ec.campaign_id = f.campaign_id and ec.level = 'campaign' and ec.platform = f.platform and ec.campaign = f.campaign
              ${NARR(classified)}
             where f.campaign_id = $1 and f.date between $2::date and $3::date`,
    };
  }
  // Medium / device live only on ad_rows, in the account's currency: convert exactly as the features stage does, or leave the rows out and say so.
  const currency = currencyOf(s.campaign);
  const cur = await tx([s.tenantId], (q) => q.q<{ currency: string; spend: number }>(
    `select case when a.currency = '' then $4 else upper(a.currency) end currency, sum(a.spend)::float8 spend
       from ad_rows a join dim_entity ec on ec.campaign_id = $1 and ec.level = 'campaign' and ec.platform = a.platform and ec.campaign = a.campaign
      where a.tenant_id = $5 and a.date between $2::date and $3::date group by 1`, [s.campaignId, period.from, period.to, currency, s.tenantId]));
  const table = await fx();
  const rates = cur.map((c) => ({ currency: c.currency, rate: fxRate(c.currency, currency, table), spend: c.spend }));
  const noRate = rates.filter((r) => r.rate == null);
  if (noRate.length) gaps.push(`Rows billed in ${noRate.map((r) => r.currency).join(", ")} are left out: the app holds no reference rate to convert them to ${currency}.`);
  const usable = rates.filter((r) => r.rate != null).map((r) => ({ currency: r.currency, rate: r.rate }));
  return {
    source: "ad_rows", classified, gaps, params: [s.campaignId, period.from, period.to, s.tenantId, JSON.stringify(usable), currency],
    sql: `select a.date, a.platform, a.campaign, a.adset, a.ad, a.spend * r.rate spend, a.impressions, a.clicks, a.link_clicks, a.conversions, a.leads, a.purchases, a.revenue * r.rate revenue, a.video_views, a.thruplays, a.engagements,
                 case when a.placement <> '' and a.placement <> a.medium then a.medium || ' · ' || a.placement else a.medium end medium, a.device, ${ATTRS(classified)}
            from ad_rows a
            join jsonb_to_recordset($5::jsonb) as r(currency text, rate float8) on r.currency = case when a.currency = '' then $6 else upper(a.currency) end
            join dim_entity ec on ec.campaign_id = $1 and ec.level = 'campaign' and ec.platform = a.platform and ec.campaign = a.campaign
            left join dim_entity e on e.campaign_id = $1 and e.level = 'ad' and e.platform = a.platform and e.campaign = a.campaign and e.adset = a.adset and e.ad = a.ad
            ${NARR(classified)}
           where a.tenant_id = $4 and a.date between $2::date and $3::date`,
  };
}

/** `where` text and parameters for value filters: AND across lenses, OR inside one lens. */
function filterSql(filters: Partial<Record<LensKey, string[]>> | undefined, expr: Partial<Record<LensKey, string>>, params: unknown[]): string {
  const parts: string[] = [];
  for (const [k, vals] of Object.entries(filters ?? {})) {
    if (!isLens(k) || !Array.isArray(vals) || !vals.length) continue;
    const e = expr[k];
    if (!e) continue;
    params.push(vals.map(String));
    parts.push(`${e} = any($${params.length}::text[])`);
  }
  return parts.length ? `where ${parts.join(" and ")}` : "";
}
const activeFilters = (f: LensOpts["filters"]) => Object.entries(f ?? {}).filter(([k, v]) => isLens(k) && Array.isArray(v) && v.length).map(([k]) => k as LensKey);

type AggRow = Sums & { k: string | null; k2: string | null; gk: number; g2: number; all_spend: number | null; first: string | null; last: string | null };
const SUM_COLS = SUMS.map((c) => `coalesce(sum(x.${c}), 0)::float8 ${c}`).join(", ");

export async function lensRows(s: Scope, opts: LensOpts): Promise<LensResult> {
  if (!isLens(opts.lens)) throw new Error(`Unknown lens "${String(opts.lens)}"`);
  const by2 = opts.by2 && isLens(opts.by2) && opts.by2 !== opts.lens ? opts.by2 : undefined;
  const period = opts.period ?? s.period;
  const currency = currencyOf(s.campaign);
  const fl = activeFilters(opts.filters);
  const involved = [opts.lens, ...(by2 ? [by2] : []), ...fl];
  const base = await baseFor(s, period, involved);
  const gaps = [...base.gaps];

  const params = [...base.params];
  const where = filterSql(opts.filters, EXPR, params);
  const sets = by2 ? "((k), (k, k2), ())" : "((k), ())";
  const agg = await tx([s.tenantId], (q) => q.q<AggRow>(
    `with b as (${base.sql}),
          x as (select ${EXPR[opts.lens]} k, ${by2 ? EXPR[by2] : "''::text"} k2, b.* from b ${where})
     select x.k, ${by2 ? "x.k2" : "null::text k2"}, grouping(x.k)::int gk, ${by2 ? "grouping(x.k2)::int" : "1"} g2, ${SUM_COLS},
            count(distinct x.platform || '|' || x.campaign || '|' || x.adset || '|' || x.ad)::int entities, count(distinct x.date)::int days,
            (select sum(b.spend)::float8 from b) all_spend, to_char(min(x.date), 'YYYY-MM-DD') first, to_char(max(x.date), 'YYYY-MM-DD') last
       from x group by grouping sets ${sets}`, params));
  const range = await tx([s.tenantId], (q) => q.one<{ a: string | null; b: string | null }>(
    `select to_char(min(date), 'YYYY-MM-DD') a, to_char(max(date), 'YYYY-MM-DD') b from fact_daily where campaign_id = $1`, [s.campaignId]));

  // GA4 behaviour: only where every lens in play exists at campaign level or above.
  const ga4Ok = base.source === "fact_daily" && involved.every((l) => GA4_LENSES.includes(l));
  const ga4Rows = new Map<string, Ga4>();
  let ga4Total: Ga4 | null = null;
  if (ga4Ok) {
    const gp: unknown[] = [s.campaignId, period.from, period.to];
    const gw = filterSql(opts.filters, GA4_EXPR, gp);
    const g = await tx([s.tenantId], (q) => q.q<Ga4 & { k: string | null; k2: string | null; gk: number; g2: number; n: number }>(
      `with b as (select g.date, g.platform, g.campaign, coalesce(ec.campaign_type, '') campaign_type, coalesce(ec.objective, '') objective, coalesce(ec.funnel_stage, '') funnel_stage,
                         g.sessions, g.engaged_sessions, g.key_events
                    from fact_ga4_daily g
                    left join dim_entity ec on ec.campaign_id = g.campaign_id and ec.level = 'campaign' and ec.platform = g.platform and ec.campaign = g.campaign
                   where g.campaign_id = $1 and g.date between $2::date and $3::date),
            x as (select ${GA4_EXPR[opts.lens]} k, ${by2 ? GA4_EXPR[by2] : "''::text"} k2, b.* from b ${gw})
       select x.k, ${by2 ? "x.k2" : "null::text k2"}, grouping(x.k)::int gk, ${by2 ? "grouping(x.k2)::int" : "1"} g2, count(*)::int n,
              coalesce(sum(x.sessions), 0)::float8 sessions, coalesce(sum(x.engaged_sessions), 0)::float8 engaged_sessions, coalesce(sum(x.key_events), 0)::float8 key_events
         from x group by grouping sets ${sets}`, gp));
    for (const r of g) {
      const v = { sessions: r.sessions, engaged_sessions: r.engaged_sessions, key_events: r.key_events };
      if (r.gk === 1) { if (r.n > 0) ga4Total = v; }
      else ga4Rows.set(r.g2 === 1 ? `1|${r.k}` : `2|${r.k}|${r.k2}`, v);
    }
    if (!ga4Total) gaps.push("No GA4 sessions are matched to these campaigns in this period, so the GA4 columns are empty.");
  } else {
    const why = base.source === "ad_rows" ? "medium or device" : involved.filter((l) => !GA4_LENSES.includes(l)).map((l) => lensName(l).toLowerCase()).join(", ");
    gaps.push(`GA4 sessions are matched to a campaign, not to ${why}, so the GA4 columns are empty for this view.`);
  }

  const totalAgg = agg.find((r) => r.gk === 1);
  const allSpend = agg[0]?.all_spend ?? null;
  const label = (lens: LensKey, key: string) => lensLabel(lens, key, base.classified);
  let rows = agg.filter((r) => r.gk === 0 && r.g2 === 1).map((r) => toLensRow(r.k ?? "", label(opts.lens, r.k ?? ""), r, ga4Ok && ga4Total ? ga4Rows.get(`1|${r.k}`) ?? { sessions: 0, engaged_sessions: 0, key_events: 0 } : null, allSpend));
  const total = toLensRow("", "Total", totalAgg && totalAgg.days > 0 ? totalAgg : ZERO, ga4Ok ? ga4Total : null, allSpend);
  total.entities = totalAgg?.entities ?? 0;

  // Order: the chosen metric, largest first (missing values last); time lenses run in calendar order unless a metric is asked for.
  const sort = opts.sort && SORTABLE.has(String(opts.sort)) ? String(opts.sort) : TIME_LENSES.includes(opts.lens) ? "key" : "spend";
  rows.sort((a, b) => {
    if (sort === "key" || sort === "label") return String(a[sort]).localeCompare(String(b[sort]), "en", { numeric: true });
    const x = a[sort as keyof LensRow] as number | null, y = b[sort as keyof LensRow] as number | null;
    return x == null ? (y == null ? 0 : 1) : y == null ? -1 : y - x || a.key.localeCompare(b.key);
  });
  const limit = Math.max(1, Math.min(2000, Math.round(opts.limit ?? 500) || 500));
  const more = Math.max(0, rows.length - limit);
  rows = rows.slice(0, limit);

  let by2Out: LensResult["by2"];
  if (by2) {
    const kept = new Set(rows.map((r) => r.key));
    const spendBy = new Map<string, number>();
    const cells: Record<string, Record<string, LensRow>> = {};
    for (const r of agg) {
      if (r.gk !== 0 || r.g2 !== 0 || !kept.has(r.k ?? "")) continue;
      const k = r.k ?? "", k2 = r.k2 ?? "";
      (cells[k] ??= {})[k2] = toLensRow(k2, label(by2, k2), r, ga4Ok && ga4Total ? ga4Rows.get(`2|${k}|${k2}`) ?? { sessions: 0, engaged_sessions: 0, key_events: 0 } : null, allSpend);
      spendBy.set(k2, (spendBy.get(k2) ?? 0) + r.spend);
    }
    const keys = [...spendBy.keys()].sort((a, b) => (TIME_LENSES.includes(by2) ? a.localeCompare(b, "en", { numeric: true }) : (spendBy.get(b) ?? 0) - (spendBy.get(a) ?? 0) || a.localeCompare(b)));
    by2Out = { lens: by2, keys, labels: Object.fromEntries(keys.map((k) => [k, label(by2, k)])), cells };
  }

  // What could not be shown, in plain words.
  const narrative = involved.filter((l) => ["theme", "sub_theme", "hook", "offer"].includes(l));
  if (narrative.length && !base.classified) {
    gaps.push(narrative.every((l) => l === "theme")
      ? "Narratives have not been classified yet — the grouping shows the message read from each ad's name. Open Narratives to classify them."
      : "Narratives have not been classified yet — open Narratives to classify them.");
  }
  const coverage = { first: totalAgg?.first ?? null, last: totalAgg?.last ?? null, days_with_data: totalAgg?.days ?? 0 };
  if (!coverage.days_with_data) {
    gaps.unshift(!range?.a
      ? "No paid delivery is stored for this brief yet. Connect the ad accounts and run Refresh data."
      : fl.length && (period.to >= range.a && period.from <= (range.b ?? range.a))
        ? "Nothing was delivered that matches these filters in this period."
        : `No paid delivery is stored for ${dayLabel(period.from)} – ${dayLabel(period.to)}. Data is held from ${dayLabel(range.a)} to ${dayLabel(range.b ?? range.a)}: pick dates inside that range, or widen the brief window and run Refresh data.`);
  } else if (range?.a && range.b && (period.from < range.a || period.to > range.b)) {
    gaps.push(`Delivery is stored from ${dayLabel(range.a)} to ${dayLabel(range.b)}; the part of this period outside those dates has no data.`);
  }
  if (more) gaps.push(`${more} more ${lensName(opts.lens).toLowerCase()} rows are not listed; the total still includes them.`);

  return { lens: opts.lens, rows, total, by2: by2Out, gaps: [...new Set(gaps)], currency, coverage, more, source: base.source, period };
}

/**
 * The same grouping by day, as SQL for `exportCsv` (columns key, date, spend, impressions, clicks, conversions) — the
 * input of the day-resampling significance test.
 */
export async function lensDailySql(s: Scope, opts: Pick<LensOpts, "lens" | "filters" | "period">): Promise<{ sql: string; params: unknown[] }> {
  if (!isLens(opts.lens)) throw new Error(`Unknown lens "${String(opts.lens)}"`);
  const base = await baseFor(s, opts.period ?? s.period, [opts.lens, ...activeFilters(opts.filters)]);
  const params = [...base.params];
  const where = filterSql(opts.filters, EXPR, params);
  return {
    params,
    sql: `with b as (${base.sql})
          select ${EXPR[opts.lens]} as key, to_char(b.date, 'YYYY-MM-DD') as date, sum(b.spend)::float8 spend, sum(b.impressions)::float8 impressions, sum(b.clicks)::float8 clicks, sum(b.conversions)::float8 conversions
            from b ${where} group by 1, 2`,
  };
}

/** Parse `f.<lens>=a|b` query parameters into filters (unknown lenses are ignored). */
export function filtersFromQuery(sp: URLSearchParams): Partial<Record<LensKey, string[]>> {
  const out: Partial<Record<LensKey, string[]>> = {};
  for (const [k, v] of sp.entries()) {
    if (!k.startsWith("f.")) continue;
    const lens = k.slice(2);
    if (!isLens(lens)) continue;
    const vals = v.split("|").map((x) => x.trim()).slice(0, 200);
    out[lens] = [...new Set([...(out[lens] ?? []), ...vals])];   // an empty value is a real value: "not classified"
  }
  return out;
}
/** A stable text of the filters for cache variants. */
export const filtersKey = (f: Partial<Record<LensKey, string[]>>) => Object.keys(f).sort().map((k) => `${k}=${[...(f[k as LensKey] ?? [])].sort().join("|")}`).join("&");
