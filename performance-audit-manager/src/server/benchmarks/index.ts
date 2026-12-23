import "server-only";
import { sys } from "../db";
import { geoOf } from "../geo";
import { fxRate } from "../features/fx";

/**
 * Category benchmarks: the median of each media rate and each index across the REAL brands of a category in this
 * install. Only aggregates of three or more brands are ever stored (`category_benchmarks`, a shared store — it holds
 * no brand's own figure and names no brand). Money metrics are held in INR and converted to the audit's currency when
 * read. Demo rows (`is_demo`) are synthetic, written by the demo brand's own S5 run, and are read only for the demo brand.
 */
export type Benchmark = { median: number; p25: number | null; p75: number | null; brands: number };
export type BenchmarkRow = Benchmark & { platform: string; funnel_stage: string; metric: string };
const MONEY = new Set(["cpm", "cpc", "cpa", "cpl"]);
export const MIN_BRANDS = 3;
const PERIOD = "trailing_6m";

export const categoryKey = (category: string) => (category || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const geoKey = (geo: string) => (geo || "").toUpperCase().slice(0, 8);

const quantile = (sorted: number[], q: number) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/** Rebuild the category medians from every real brand's most recent audit (aggregates of three or more brands only). */
export async function refreshCategoryBenchmarks(): Promise<{ categories: number; rows: number }> {
  // one audit per brand: its newest one that has canonical facts
  const audits = await sys<{ id: string; tenant_id: string; category: string; geography: string; languages: string; objective_type: string; budget: { currency?: string } | null; business_value: { currency?: string } | null }>(
    `select distinct on (c.tenant_id) c.id, c.tenant_id, c.category, c.geography, c.languages, c.objective_type, c.budget, c.business_value
       from campaigns c join tenants t on t.id = c.tenant_id
      where not c.is_demo and not t.is_demo and c.category <> '' and exists (select 1 from fact_daily f where f.campaign_id = c.id and f.in_window)
      order by c.tenant_id, c.created_at desc`);
  type Pt = { category: string; geo: string; platform: string; stage: string; metric: string; value: number; brand: string };
  const pts: Pt[] = [];
  for (const a of audits) {
    const cat = categoryKey(a.category), geo = geoKey(geoOf(a).primary.code);
    const cur = (a.budget?.currency || a.business_value?.currency || "INR").toUpperCase();
    const toInr = fxRate(cur, "INR");
    const res = a.objective_type === "sales" ? "purchases" : a.objective_type === "app_installs" ? "installs" : "leads";
    const rows = await sys<{ platform: string; stage: string; spend: number; impressions: number; clicks: number; results: number }>(
      `with f as (
         select f.platform, coalesce(d.funnel_stage, '') stage, sum(f.spend)::float8 spend, sum(f.impressions)::float8 impressions,
                sum(case when f.link_clicks > 0 then f.link_clicks else f.clicks end)::float8 clicks, sum(f.${res})::float8 r1, sum(f.conversions)::float8 r2
           from fact_daily f left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.entity_key = lower(f.platform || '|' || f.campaign)
          where f.campaign_id = $1 and f.in_window group by 1, 2)
       select platform, stage, spend, impressions, clicks, case when (select sum(r1) from f) > 0 then r1 else r2 end results from f`, [a.id]);
    const add = (platform: string, stage: string, r: { spend: number; impressions: number; clicks: number; results: number }) => {
      const put = (metric: string, v: number | null) => {
        if (v == null || !isFinite(v) || v <= 0) return;
        if (MONEY.has(metric)) { if (toInr == null) return; v *= toInr; }
        pts.push({ category: cat, geo, platform, stage, metric, value: v, brand: a.tenant_id });
      };
      put("cpm", r.impressions > 0 ? (r.spend / r.impressions) * 1000 : null);
      put("cpc", r.clicks > 0 ? r.spend / r.clicks : null);
      put("ctr", r.impressions > 0 ? r.clicks / r.impressions : null);
      put("cvr", r.clicks > 0 ? r.results / r.clicks : null);
      put("cpa", r.results > 0 ? r.spend / r.results : null);
    };
    const sum = (xs: typeof rows) => xs.reduce((s, r) => ({ spend: s.spend + r.spend, impressions: s.impressions + r.impressions, clicks: s.clicks + r.clicks, results: s.results + r.results }), { spend: 0, impressions: 0, clicks: 0, results: 0 });
    add("all", "", sum(rows));
    for (const p of new Set(rows.map((r) => r.platform))) {
      add(p, "", sum(rows.filter((r) => r.platform === p)));
      for (const r of rows.filter((x) => x.platform === p && x.stage)) add(p, r.stage, r);
    }
    const idx = await sys<{ index_key: string; level: string; entity_key: string; value: number }>(
      `select index_key, level, entity_key, value::float8 value from index_values where campaign_id = $1 and level in ('account','platform') and value is not null and index_key not like 'recipe:%'`, [a.id]);
    for (const r of idx) pts.push({ category: cat, geo, platform: r.level === "account" ? "all" : r.entity_key, stage: "", metric: `idx:${r.index_key}`, value: r.value, brand: a.tenant_id });
  }
  const groups = new Map<string, Pt[]>();
  for (const p of pts) { const k = [p.category, p.geo, p.platform, p.stage, p.metric].join("\u0001"); (groups.get(k) ?? groups.set(k, []).get(k)!).push(p); }
  const out: { category_key: string; geo: string; platform: string; funnel_stage: string; metric: string; median: number; p25: number | null; p75: number | null; brands: number }[] = [];
  for (const g of groups.values()) {
    const brands = new Set(g.map((x) => x.brand)).size;
    if (brands < MIN_BRANDS) continue;                    // never store a figure that could be traced to one or two brands
    const v = g.map((x) => x.value).sort((a, b) => a - b);
    out.push({ category_key: g[0].category, geo: g[0].geo, platform: g[0].platform, funnel_stage: g[0].stage, metric: g[0].metric, median: quantile(v, 0.5)!, p25: quantile(v, 0.25), p75: quantile(v, 0.75), brands });
  }
  await sys(`delete from category_benchmarks where not is_demo and period = $1`, [PERIOD]);
  await writeRows(out, false);
  return { categories: new Set(out.map((r) => `${r.category_key}|${r.geo}`)).size, rows: out.length };
}

async function writeRows(rows: { category_key: string; geo: string; platform: string; funnel_stage: string; metric: string; median: number; p25: number | null; p75: number | null; brands: number }[], demo: boolean) {
  for (let i = 0; i < rows.length; i += 1500)
    await sys(
      `insert into category_benchmarks (category_key, geo, platform, funnel_stage, metric, period, median, p25, p75, brands, currency, is_demo, updated_at)
       select x.category_key, x.geo, x.platform, x.funnel_stage, x.metric, $2, x.median, x.p25, x.p75, x.brands, 'INR', $3, now()
         from jsonb_to_recordset($1::jsonb) as x(category_key text, geo text, platform text, funnel_stage text, metric text, median float8, p25 float8, p75 float8, brands int)
       on conflict (category_key, geo, platform, funnel_stage, metric, period, is_demo) do update set median = excluded.median, p25 = excluded.p25, p75 = excluded.p75, brands = excluded.brands, updated_at = now()`,
      [JSON.stringify(rows.slice(i, i + 1500)), PERIOD, demo]);
}

/** Store the demo brand's SYNTHETIC category medians (values in `currency`; held in INR like the real ones). */
export async function writeDemoBenchmarks(category: string, geo: string, currency: string, rows: { platform: string; funnel_stage: string; metric: string; median: number; p25: number | null; p75: number | null; brands: number }[]) {
  const cat = categoryKey(category), g = geoKey(geo), toInr = fxRate(currency, "INR") ?? 1;
  await sys(`delete from category_benchmarks where is_demo and category_key = $1 and geo = $2`, [cat, g]);
  const k = (m: string, v: number | null) => (v == null ? null : MONEY.has(m) ? v * toInr : v);
  await writeRows(rows.map((r) => ({ category_key: cat, geo: g, platform: r.platform, funnel_stage: r.funnel_stage, metric: r.metric, median: k(r.metric, r.median)!, p25: k(r.metric, r.p25), p75: k(r.metric, r.p75), brands: r.brands })), true);
}

type Opts = { demo?: boolean; currency?: string };
const conv = (metric: string, v: number | null, currency?: string) => (v == null ? null : MONEY.has(metric) && currency && currency !== "INR" ? (fxRate("INR", currency) == null ? null : v * fxRate("INR", currency)!) : v);

/** The category median for one metric (`cpm | cpc | ctr | cvr | cpa`, or `idx:<index key>`), or null when fewer than three brands back it. `platform` 'all' = the whole account; `funnel_stage` '' = every stage. */
export async function categoryBenchmark(category: string, geo: string, platform: string, funnel_stage: string, metric: string, opts: Opts = {}): Promise<Benchmark | null> {
  const r = (await sys<{ median: number | null; p25: number | null; p75: number | null; brands: number }>(
    `select median::float8 median, p25::float8 p25, p75::float8 p75, brands from category_benchmarks
      where category_key = $1 and geo = $2 and platform = $3 and funnel_stage = $4 and metric = $5 and period = $6 and is_demo = $7 and brands >= $8`,
    [categoryKey(category), geoKey(geo), platform || "all", funnel_stage || "", metric, PERIOD, !!opts.demo, MIN_BRANDS]))[0];
  const median = r ? conv(metric, r.median, opts.currency) : null;
  return r && median != null ? { median, p25: conv(metric, r.p25, opts.currency), p75: conv(metric, r.p75, opts.currency), brands: r.brands } : null;
}

/** Every category median for a category and market, in the audit's currency (one read for a whole S5 run). */
export async function categoryBenchmarks(category: string, geo: string, opts: Opts = {}): Promise<BenchmarkRow[]> {
  const rows = await sys<BenchmarkRow & { median: number | null }>(
    `select platform, funnel_stage, metric, median::float8 median, p25::float8 p25, p75::float8 p75, brands from category_benchmarks
      where category_key = $1 and geo = $2 and period = $3 and is_demo = $4 and brands >= $5`, [categoryKey(category), geoKey(geo), PERIOD, !!opts.demo, MIN_BRANDS]);
  return rows.flatMap((r) => { const m = conv(r.metric, r.median, opts.currency); return m == null ? [] : [{ ...r, median: m, p25: conv(r.metric, r.p25, opts.currency), p75: conv(r.metric, r.p75, opts.currency) }]; });
}
