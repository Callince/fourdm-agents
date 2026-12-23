import "server-only";
import { tx } from "../../db";
import { displayOf, type Cell } from "../../cells";
import { INDEX_CATALOGUE, PILLAR_LABEL, PILLAR_WEIGHTS, type Pillar } from "@/lib/audit";
import { categoryBenchmarks, writeDemoBenchmarks, type BenchmarkRow } from "../../benchmarks";
import { fragmentUnit, periods, withCleanup } from "../../features/fx";
import { benchmarkDisplay, cellUnit } from "../../indices";
import { marketInputs } from "../../indices/market";
import { ProviderUnavailable, pagespeed } from "../../providers";
import { asArr, bullets, mdTable, obj } from "../shared";
import { AGENT_META, type AgentCtx, type AgentResult, type Evidence, type Gate } from "../types";

/**
 * S5 · Measurement indices. Every index of the catalogue is a pure Python function (python/pam/indices/core.py, unit
 * tested); this stage hands Python the canonical layer as CSV, gets back one row per index × level × entity with both
 * benchmarks, a 0–100 score and a status, writes `index_values`, registers the figures, and builds the headline
 * Performance Audit Score from the objective's pillar weights. No model is called.
 */
type Row = {
  index_key: string; level: string; entity_key: string; platform: string; value: number | null; unit: string; score: number | null; status: string;
  ci_low: number | null; ci_high: number | null; significant: boolean | null; basis: string; reason_na: string | null; detail: Record<string, unknown>; computed: boolean;
  benchmark_own: number | null; benchmark_category: number | null; benchmark_note: string; label: string; pillar: string | null; cell_id?: string | null; display?: string;
};
type Camp = { entity_key: string; platform: string; campaign: string; funnel_stage: string; spend: number; impressions: number; clicks: number; results: number; cpa: number | null; cpm: number | null; ctr: number | null; cvr: number | null; score: number | null;
  pillars_used: string[]; indices: Record<string, { value: number | null; unit: string; status: string; score: number | null; display?: string }> };
type Computed = {
  rows: Row[]; score: { value: number | null; pillars: { pillar: Pillar; score: number; weight: number; indices: string[] }[]; dropped: string[] }; campaigns: Camp[]; result_name: string;
  totals: Record<string, number | null>; platform_totals: (Record<string, number | null> & { platform: string })[]; history_days: number; lqi_target: { value: number | null; basis: string | null };
  models: { kind: string; status: string; method: string; minimum_rule: string; fallback: string | null; metrics: Record<string, unknown> }[]; thresholds: Record<string, unknown>;
  demo_category: (BenchmarkRow & { is_demo: boolean })[];
};
const LEVEL_ORDER = ["account", "platform", "campaign", "adset", "creative"];

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const { tenantId, campaign: c, currency } = ctx;
  const cid = c.id, gateName = AGENT_META.indices.gate;
  const p = periods(c);
  const have = p ? (await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from fact_daily where campaign_id = $1 and in_window`, [cid])))?.n ?? 0 : 0;
  if (!p || !have) {
    const reason = "The canonical daily facts are empty for this audit — S4 (Normalise & build features) has not produced them. Run S4, then run this stage again.";
    await tx([tenantId], (q) => q.q(`delete from index_values where campaign_id = $1`, [cid]));
    const na = INDEX_CATALOGUE.map((x) => ({ index_key: x.key, label: x.label, reason }));
    return { output: { score: { value: null, objective_type: c.objective_type, pillars: [], cell_id: "S5.score.account" }, account: [], by_platform: [], campaigns: [], na, benchmarks: { own: p?.history ?? null, category: { available: false, brands: 0, note: "not read" } }, recipes: [], actions: [], evidence: [], coverage: { sources: [], gaps: [reason] } },
      markdown: reason, mode: "rules", gate: { name: gateName, passed: false, hard: false, reason, checks: [{ check: "Canonical facts present", passed: false, value: 0 }] } };
  }
  const { window: win, history: hist } = p;
  const gaps: string[] = [];

  // ── inputs: aggregates in SQL → CSV for pandas ──
  ctx.log("Exporting the canonical layer for the index functions…");
  const between = [cid, hist.from, win.to];
  const [facts, dim, ga4, reach, terms, kws, ish, gsc, crm] = [
    await ctx.csv(`select to_char(date,'YYYY-MM-DD') date, platform, campaign, adset, ad, in_window, spend, impressions, clicks, link_clicks, conversions, leads, purchases, installs, revenue from fact_daily where campaign_id = $1`, [cid]),
    await ctx.csv(`select platform, campaign, adset, ad, level, entity_key, campaign_type, objective, funnel_stage, audience, audience_type, geo, format, left(theme, 120) theme, parse_method from dim_entity where campaign_id = $1`, [cid]),
    await ctx.csv(`select to_char(date,'YYYY-MM-DD') date, platform, campaign, max(match) "match", in_window, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(users)::float8 users, sum(new_users)::float8 new_users,
                          sum(views)::float8 views, sum(engagement_seconds)::float8 engagement_seconds, sum(key_events)::float8 key_events from fact_ga4_daily where campaign_id = $1 group by date, platform, campaign, in_window`, [cid]),
    await ctx.csv(`select r.platform, r.level, r.campaign, r.adset, r.ad, to_char(r.period_start,'YYYY-MM-DD') period_start, to_char(r.period_end,'YYYY-MM-DD') period_end, r.reach, r.frequency, r.impressions, r.spend
                     from ad_reach r where r.tenant_id = (select tenant_id from campaigns where id = $1) and r.level in ('campaign','ad') and r.period_start >= $2::date and r.period_end <= $3::date`, between),
    await ctx.csv(`select platform, campaign, search_term, to_char(month,'YYYY-MM-DD') "month", sum(spend)::float8 spend, sum(clicks)::float8 clicks, sum(conversions)::float8 conversions
                     from ad_search_terms where tenant_id = (select tenant_id from campaigns where id = $1) and month >= date_trunc('month', $2::date) and month <= $3::date group by 1,2,3,4`, between),
    await ctx.csv(`select platform, campaign, keyword, to_char(month,'YYYY-MM-DD') "month", avg(quality_score)::float8 quality_score, sum(spend)::float8 spend, sum(impressions)::float8 impressions
                     from ad_keywords where tenant_id = (select tenant_id from campaigns where id = $1) and month >= date_trunc('month', $2::date) and month <= $3::date group by 1,2,3,4`, between),
    await ctx.csv(`select platform, campaign, to_char(date,'YYYY-MM-DD') date, impression_share, lost_budget, lost_rank, impressions, spend
                     from ad_impression_share where tenant_id = (select tenant_id from campaigns where id = $1) and date between $2::date and $3::date`, between),
    c.brand_terms.length
      ? await ctx.csv(`select to_char(date,'YYYY-MM-DD') date, sum(case when lower(query) ~ $2 then impressions else 0 end)::float8 brand_impressions, sum(case when lower(query) ~ $2 then 0 else impressions end)::float8 nonbrand_impressions
                         from gsc_rows where tenant_id = (select tenant_id from campaigns where id = $1) and query <> '' and date <= $3::date group by date`, [cid, brandRegex(c.brand_terms), win.to])
      : { path: "", rows: 0 },
    await ctx.csv(`select to_char(lead_date,'YYYY-MM-DD') lead_date, platform, utm_source, utm_campaign, count(*)::int n, count(qualified)::int known, count(*) filter (where qualified)::int qualified, count(*) filter (where won)::int won
                     from crm_leads where tenant_id = (select tenant_id from campaigns where id = $1) and lead_date between $2::date and $3::date group by 1,2,3,4`, between),
  ];
  const sources = ["fact_daily", "dim_entity", ...(ga4.rows ? ["fact_ga4_daily"] : []), ...(reach.rows ? ["ad_reach"] : []), ...(terms.rows ? ["ad_search_terms"] : []), ...(kws.rows ? ["ad_keywords"] : []), ...(ish.rows ? ["ad_impression_share"] : []), ...(gsc.rows ? ["gsc_rows"] : []), ...(crm.rows ? ["crm_leads"] : [])];

  // ── category medians (real brands only; the demo brand gets synthetic ones derived inside the Python step) ──
  const geo = ctx.geo.primary.code;
  const category = c.is_demo ? [] : await categoryBenchmarks(c.category, geo, { currency });
  const brandsBehind = category.length ? Math.max(...category.map((b) => b.brands)) : 0;
  const categoryNote = c.is_demo ? "demo category medians — synthetic, derived from the demo world" : category.length ? `category median across ${brandsBehind} brand(s) of "${c.category}" in ${geo}` : "no category benchmark yet (fewer than three brands of this category have been audited here)";

  // ── S1's machine checks → thresholds for learning, fragmentation and algorithm alignment ──
  const checks = asArr(ctx.prior.algorithms?.output?.checks_for_s5).map(obj).filter((k) => k.metric && k.op && k.threshold != null);
  if (!checks.length) gaps.push("The S1 rule base returned no machine checks, so Learning Health, Fragmentation and Algorithm Alignment use the documented defaults (labelled as assumed).");

  // ── market stores → share of voice ──
  const market = await marketInputs(c, win, ctx.caps).catch((e) => { ctx.log(`Market stores could not be read: ${(e as Error).message}`); return null; });

  // ── landing pages → Core Web Vitals (PageSpeed, mobile, 75th percentile field data when Google has it) ──
  const urls = c.landing_urls.filter(Boolean).slice(0, 5);
  let lp: { pages: { url: string; lcp_ms: number | null; inp_ms: number | null; cls: number | null; source: string }[]; reason?: string } = { pages: [] };
  if (!urls.length) lp.reason = "the brief lists no landing pages — data needed";
  else if (c.is_demo) {
    lp = await ctx.py<typeof lp>("indices_demo_lp", { urls });
    ctx.log("Demo brand: landing-page vitals are synthetic, derived from the demo world (PageSpeed is not called).");
  } else {
    let why = "";
    for (const url of urls) {
      try {
        const r = await pagespeed(tenantId, url, "mobile");
        const f = r.field ?? {}, l = r.lab ?? {};
        const pick = (keys: string[], o: Record<string, number | null>) => keys.map((k) => o[k]).find((v) => v != null) ?? null;
        const field = { lcp: pick(["lcp_ms", "lcp", "LARGEST_CONTENTFUL_PAINT_MS"], f), inp: pick(["inp_ms", "inp", "INTERACTION_TO_NEXT_PAINT"], f), cls: pick(["cls", "CUMULATIVE_LAYOUT_SHIFT_SCORE"], f) };
        const hasField = field.lcp != null || field.inp != null || field.cls != null;
        lp.pages.push(hasField ? { url, lcp_ms: field.lcp, inp_ms: field.inp, cls: field.cls, source: "field" } : { url, lcp_ms: pick(["lcp_ms", "lcp"], l), inp_ms: pick(["inp_ms", "inp"], l), cls: pick(["cls"], l), source: "lab" });
      } catch (e) {
        if (!(e instanceof ProviderUnavailable)) throw e;
        if (!why) { why = e.message; ctx.log(`PageSpeed could not be read: ${e.message}`); }
        if (e.reason !== "error") break;
      }
    }
    if (!lp.pages.length) { lp.reason = `PageSpeed could not be read for the landing pages (${why || "no result"}) — data needed`; gaps.push(lp.reason); }
  }

  // ── reviewed recipes run as extra indices ──
  const recipes = await runRecipes(tenantId, ctx);

  const unit = fragmentUnit(currency);
  ctx.log("Running the index functions (window and the six months before it)…");
  const res = await withCleanup([facts, dim, ga4, reach, terms, kws, ish, gsc, crm].map((x) => x.path), () => ctx.py<Computed>("indices_compute", {
    window: win, history: hist, currency, objective_type: c.objective_type, demo: c.is_demo,
    facts_csv: facts.path, dim_csv: dim.path, ga4_csv: ga4.path, reach_csv: reach.path, terms_csv: terms.path, keywords_csv: kws.path, is_csv: ish.path, gsc_csv: gsc.path || null, crm_csv: crm.path,
    budget: c.budget, brand: { name: c.brand, terms: c.brand_terms, category: c.category, geography: c.geography }, kpis_promised: c.kpis_promised, checks,
    category, category_note: categoryNote, market: market ? { ad: market.ad, social: market.social, serp: market.serp.slice(0, 5000), brand_domain: market.brand_domain, competitor_domains: market.competitor_domains, reasons: market.reasons } : { reasons: {} },
    lp, catalogue: INDEX_CATALOGUE, pillar_weights: PILLAR_WEIGHTS[c.objective_type] ?? PILLAR_WEIGHTS.leads, fragment_unit: unit.amount, max_creatives: 400,
  }, 300_000));
  if (c.is_demo && res.demo_category.length) await writeDemoBenchmarks(c.category, geo, currency, res.demo_category);

  // ── rows → display strings, cells, index_values ──
  const tells = new Map<string, string>(INDEX_CATALOGUE.map((x) => [x.key, x.tells]));
  const rows = res.rows.sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level));
  for (const r of recipes) rows.push({ index_key: r.key, level: "account", entity_key: "", platform: "", value: r.value, unit: r.unit, score: null, status: "na", ci_low: null, ci_high: null, significant: null, basis: "observed",
    reason_na: r.value == null ? r.note : null, detail: { label: r.label, recipe: true, higher_is_better: r.higher_is_better }, computed: r.value != null, benchmark_own: null, benchmark_category: null, benchmark_note: "a saved recipe — no benchmark", label: r.label, pillar: null });
  const cells: Cell[] = [];
  const textOf = (r: Row) => (r.value != null ? null : r.computed && r.index_key === "freq_sat" ? "not reached" : "not available");
  for (const r of rows) {
    r.display = displayOf({ value: r.value, text: textOf(r), unit: cellUnit(r) }, currency);
    if (r.level === "account" || r.level === "platform" || r.level === "campaign") {
      r.cell_id = `S5.${r.index_key}.${r.level === "account" ? "account" : r.entity_key}`;
      cells.push({ id: r.cell_id, label: `${r.label}${r.level === "account" ? "" : ` — ${r.entity_key}`}`, value: r.value, text: textOf(r), unit: cellUnit(r), basis: r.basis as Cell["basis"], low: r.ci_low, high: r.ci_high, source: "index_values", as_of: win.to });
      if (r.level === "account" && r.benchmark_own != null && !["mei", "cpa_decomp", "funnel_leak", "pacing"].includes(r.index_key))
        cells.push({ id: `${r.cell_id}.own`, label: `${r.label} — the brand's own trailing six months`, value: r.benchmark_own, unit: cellUnit(r), source: "index_values", as_of: hist.to });
      if (r.level === "account" && r.benchmark_category != null && r.index_key !== "mei")
        cells.push({ id: `${r.cell_id}.category`, label: `${r.label} — category median`, value: r.benchmark_category, unit: cellUnit(r), basis: c.is_demo ? "assumed" : "observed", source: "category_benchmarks" });
    }
  }
  const scoreCell = "S5.score.account";
  cells.push({ id: scoreCell, label: "Performance Audit Score", value: res.score.value, unit: "score", source: "index_values", as_of: win.to });
  const pillars = res.score.pillars.map((x) => ({ ...x, label: PILLAR_LABEL[x.pillar] ?? x.pillar }));
  for (const x of pillars) cells.push({ id: `S5.pillar.${x.pillar}`, label: `Pillar score — ${x.label}`, value: x.score, unit: "score", source: "index_values" }, { id: `S5.weight.${x.pillar}`, label: `Pillar weight — ${x.label}`, value: x.weight * 100, unit: "pct", source: "pillar weights" });
  const money = (id: string, label: string, t: Record<string, number | null>) => cells.push(
    { id: `S5.spend.${id}`, label: `Spend — ${label}`, value: t.spend, unit: "currency", source: "fact_daily" }, { id: `S5.results.${id}`, label: `Results — ${label}`, value: t.results, unit: "count", source: "fact_daily" },
    { id: `S5.cpa.${id}`, label: `Cost per result — ${label}`, value: t.cpa, unit: "currency", source: "fact_daily" }, { id: `S5.cpm.${id}`, label: `CPM — ${label}`, value: t.cpm, unit: "currency", source: "fact_daily" },
    { id: `S5.ctr.${id}`, label: `Click-through rate — ${label}`, value: t.ctr == null ? null : t.ctr * 100, unit: "pct", source: "fact_daily" }, { id: `S5.cvr.${id}`, label: `Conversion rate — ${label}`, value: t.cvr == null ? null : t.cvr * 100, unit: "pct", source: "fact_daily" });
  money("account", "account", res.totals);
  for (const t of res.platform_totals) money(t.platform, t.platform, t);
  for (const k of res.campaigns) {
    money(k.entity_key, k.campaign, k as unknown as Record<string, number | null>);
    cells.push({ id: `S5.score.${k.entity_key}`, label: `Campaign score — ${k.campaign}`, value: k.score, unit: "score", source: "index_values" });
    for (const [key, v] of Object.entries(k.indices)) v.display = displayOf({ value: v.value, text: v.value == null ? "—" : null, unit: cellUnit({ index_key: key, unit: v.unit }) }, currency);
  }
  await ctx.cells(cells);

  await tx([tenantId], (q) => q.q(`delete from index_values where campaign_id = $1`, [cid]));
  for (let i = 0; i < rows.length; i += 1000)
    await tx([tenantId], (q) => q.q(
      `insert into index_values (tenant_id, campaign_id, index_key, level, entity_key, platform, value, unit, benchmark_own, benchmark_category, benchmark_note, score, status, ci_low, ci_high, significant, basis, reason_na, detail, cell_id)
       select $1, $2, x.index_key, x.level, x.entity_key, x.platform, x.value, x.unit, x.benchmark_own, x.benchmark_category, coalesce(x.benchmark_note, ''), x.score, x.status, x.ci_low, x.ci_high, x.significant, x.basis, x.reason_na, x.detail, x.cell_id
         from jsonb_to_recordset($3::jsonb) as x(index_key text, level text, entity_key text, platform text, value float8, unit text, benchmark_own float8, benchmark_category float8, benchmark_note text, score float8, status text,
              ci_low float8, ci_high float8, significant boolean, basis text, reason_na text, detail jsonb, cell_id text)
       on conflict (campaign_id, index_key, level, entity_key) do nothing`,
      [tenantId, cid, JSON.stringify(rows.slice(i, i + 1000))]));
  await tx([tenantId], async (q) => {
    await q.q(`delete from ml_models where campaign_id = $1 and kind = any($2::text[])`, [cid, res.models.map((m) => m.kind)]);
    for (const m of res.models) await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`, [tenantId, cid, m.kind, m.status, m.method, m.minimum_rule, m.fallback, JSON.stringify(m.metrics ?? {})]);
    await q.q(`analyze index_values`);
  });
  for (const m of res.models) if (m.status === "below_minimum") gaps.push(`${m.kind === "causal_impact" ? "Brand Search Lift" : "Creative Fatigue"} is below its minimum data rule (${m.minimum_rule}): ${m.fallback}.`);

  // ── output ──
  const view = (r: Row) => ({ index_key: r.index_key, label: r.label, value: r.value, unit: r.unit, display: r.display, benchmark_own: r.benchmark_own, benchmark_category: r.benchmark_category, benchmark_note: r.benchmark_note, score: r.score, status: r.status,
    ci_low: r.ci_low, ci_high: r.ci_high, significant: r.significant, basis: r.basis, reason_na: r.reason_na, cell_id: r.cell_id ?? null, tells: tells.get(r.index_key) ?? "", pillar: r.pillar,
    vs_own: (r.detail?.vs_own as number | null) ?? null, vs_category: (r.detail?.vs_category as number | null) ?? null, own_display: benchmarkDisplay(r, "own", currency), category_display: benchmarkDisplay(r, "category", currency) });
  const account = rows.filter((r) => r.level === "account" && !r.index_key.startsWith("recipe:")).sort((a, b) => order(a.index_key) - order(b.index_key)).map(view);
  const byPlatform = rows.filter((r) => r.level === "platform").sort((a, b) => a.platform.localeCompare(b.platform) || order(a.index_key) - order(b.index_key)).map((r) => ({ platform: r.entity_key, ...view(r) }));
  const na = rows.filter((r) => r.level === "account" && !r.computed).map((r) => ({ index_key: r.index_key, label: r.label, reason: r.reason_na ?? "could not be computed" }));
  for (const x of na) if (/data needed|not connected/.test(x.reason)) gaps.push(`${x.label}: ${x.reason}`);
  const missing = INDEX_CATALOGUE.filter((x) => !rows.some((r) => r.index_key === x.key && r.level === "account"));
  const gate: Gate = {
    name: gateName, hard: false, passed: missing.length === 0 && rows.every((r) => r.computed || !!r.reason_na),
    reason: missing.length ? `These indices produced neither a value nor a reason: ${missing.map((x) => x.label).join(", ")}.` : na.length ? `${na.length} of ${INDEX_CATALOGUE.length} indices could not be computed and say why: ${na.map((x) => x.label).join(", ")}.` : "",
    checks: [
      { check: "Every catalogue index is computed or carries the reason it could not be", passed: missing.length === 0, value: `${INDEX_CATALOGUE.length - na.length} computed, ${na.length} with a reason`, limit: `${INDEX_CATALOGUE.length} indices` },
      { check: "The brand's own trailing six months are available as a benchmark", passed: res.history_days >= 60, value: `${res.history_days} days`, limit: "60 days" },
      { check: "A category benchmark exists", passed: c.is_demo || category.length > 0, value: categoryNote },
      { check: "Pillars in the headline score", passed: res.score.dropped.length === 0, value: `${pillars.length} of ${pillars.length + res.score.dropped.length}`, note: res.score.dropped.length ? `left out for lack of data and the rest re-weighted: ${res.score.dropped.map((x) => PILLAR_LABEL[x as Pillar] ?? x).join(", ")}` : "" },
    ],
  };
  const evidence: Evidence[] = [
    { id: "E-001", kind: "computed", ref: "index_values", note: `${rows.length} index values at account, platform, campaign, ad-set and creative level, window ${win.from} to ${win.to}` },
    { id: "E-002", kind: "computed", ref: "fact_daily (in_window = false)", note: `own benchmark: ${hist.from} to ${hist.to}, ${res.history_days} days with delivery` },
    { id: "E-003", kind: "computed", ref: "category_benchmarks", note: categoryNote },
  ];
  const keep = new Set([...res.campaigns].sort((x, y) => (y.spend || 0) - (x.spend || 0)).slice(0, 300).map((k) => k.entity_key));
  const listed = res.campaigns.filter((k) => keep.has(k.entity_key));
  const output = {
    score: { value: res.score.value, objective_type: c.objective_type, pillars, cell_id: scoreCell, dropped: res.score.dropped },
    account, by_platform: byPlatform,
    // The 300 largest campaigns BY SPEND are carried forward one by one (in score order); `campaigns_all` says what that
    // leaves out. (The list is ranked by score, so cutting it as it stood dropped the worst campaigns, however large.)
    campaigns_all: { count: res.campaigns.length, listed: listed.length, spend: res.campaigns.reduce((s, k) => s + (k.spend || 0), 0), listed_spend: listed.reduce((s, k) => s + (k.spend || 0), 0) },
    campaigns: listed.map((k) => ({ entity_key: k.entity_key, platform: k.platform, campaign: k.campaign, funnel_stage: k.funnel_stage, spend: k.spend, results: k.results, cpa: k.cpa, cpm: k.cpm, ctr: k.ctr, cvr: k.cvr, impressions: k.impressions, clicks: k.clicks, score: k.score,
      indices: Object.fromEntries(Object.entries(k.indices).map(([key, v]) => [key, { value: v.value, display: v.display, status: v.status, score: v.score }])) })),
    na,
    benchmarks: { own: { from: hist.from, to: hist.to, days_with_data: res.history_days }, category: { available: c.is_demo ? res.demo_category.length > 0 : category.length > 0, brands: c.is_demo ? (res.demo_category[0]?.brands ?? 0) : brandsBehind, note: categoryNote, is_demo: c.is_demo } },
    recipes: recipes.map((r) => ({ key: r.key, label: r.label, value: r.value, note: r.note })),
    result_name: res.result_name, totals: res.totals, platform_totals: res.platform_totals, lqi_target: res.lqi_target, thresholds: res.thresholds, models: res.models, rows: rows.length,
    levels: Object.fromEntries(LEVEL_ORDER.map((l) => [l, rows.filter((r) => r.level === l).length])),
    market_source: market?.source ?? null, lp_pages: lp.pages,
    actions: [], evidence,
    coverage: { sources: [...sources, ...(market?.ad || market?.social || market?.serp.length ? ["market stores"] : []), ...(lp.pages.length ? [c.is_demo ? "demo landing-page vitals" : "PageSpeed Insights"] : [])], gaps: [...new Set(gaps)] },
  };

  const st = (s: string) => ({ good: "Good", watch: "Watch", poor: "Poor", na: "Data needed" } as Record<string, string>)[s] ?? s;
  const top = res.campaigns.filter((k) => k.score != null);
  const markdown = [
    `## Performance Audit Score: {{${scoreCell}}} out of 100`,
    `The score weights nine pillars by the brief's objective (${c.objective_type.replace("_", " ")}). ${res.score.dropped.length ? `${res.score.dropped.map((x) => PILLAR_LABEL[x as Pillar] ?? x).join(", ")} had no data and ${res.score.dropped.length === 1 ? "was" : "were"} left out; the remaining weights were scaled up to total 100%.` : "Every pillar had data."} A pillar's score is the mean of its indices' scores at account level.`,
    mdTable(["Pillar", "Score", "Weight", "Indices behind it"], pillars.map((x) => [x.label, displayOf({ value: x.score, unit: "score" }), displayOf({ value: x.weight * 100, unit: "pct" }), x.indices.map((k) => INDEX_CATALOGUE.find((i) => i.key === k)?.label ?? k).join(", ")])),
    `## The indices, each against two benchmarks`,
    `Every index is read against the brand's own trailing six months (${hist.from} to ${hist.to}, ${res.history_days} days with delivery) and against the category: ${categoryNote}. Rates and changes carry an interval; a change whose interval includes zero is not significant.`,
    mdTable(["Index", "Value", "Own 6 months", "Category", "Score", "Status", "What it tells you"], account.map((r) => [r.label, r.reason_na ? "data needed" : `${r.display}${r.ci_low != null && r.ci_high != null ? ` (${displayOf({ value: r.ci_low, unit: cellUnit(r) }, currency)} to ${displayOf({ value: r.ci_high, unit: cellUnit(r) }, currency)})` : ""}${r.significant === false ? ", not significant" : ""}`,
      r.own_display, r.category_display, r.score == null ? "—" : displayOf({ value: r.score, unit: "score" }), st(r.status), r.tells])),
    na.length ? `## What could not be computed, and why\n${bullets(na.map((x) => `**${x.label}** — ${x.reason}`))}` : "",
    `## By platform`,
    mdTable(["Platform", "Spend", "Results", "Cost per result", "Media Efficiency", "Click-to-Session", "Intent Depth"], res.platform_totals.map((t) => [t.platform, displayOf({ value: t.spend, unit: "currency" }, currency), displayOf({ value: t.results, unit: "count" }), displayOf({ value: t.cpa, unit: "currency" }, currency),
      ...["mei", "csi", "ids"].map((k) => rows.find((r) => r.level === "platform" && r.entity_key === t.platform && r.index_key === k)?.display ?? "—")])),
    `## Campaigns by score`,
    `The same pillar weights are applied to each campaign's own index scores. S6 turns these into verdicts.`,
    mdTable(["Campaign", "Platform", "Funnel stage", "Spend", "Results", "Cost per result", "Score"], top.slice(0, 20).map((k) => [k.campaign, k.platform, k.funnel_stage || "—", displayOf({ value: k.spend, unit: "currency" }, currency), displayOf({ value: k.results, unit: "count" }), displayOf({ value: k.cpa, unit: "currency" }, currency), displayOf({ value: k.score, unit: "score" })])),
    `## How to read these`,
    bullets([
      `Results are the platform's "${res.result_name}" for this objective. Cost per result, click-through and conversion rate use link clicks where the platform reports them.`,
      `The Media Efficiency Index is a ratio to the benchmark: above parity means media was bought cheaper than the benchmark.`,
      `Brand Search Lift is a difference-in-differences on weekly Search Console impressions (brand against non-brand queries) with a bootstrap interval — not a Bayesian structural time-series model. It needs eight weeks without an awareness flight.`,
      `Creative Fatigue is a two-segment regression of daily click-through rate on cumulative exposure, for creatives with at least seven days of delivery.`,
      `The Lead Quality Index is scored against ${res.lqi_target.basis ?? "no target"}.`,
      ...(checks.length ? [] : ["Learning Health, Fragmentation and Algorithm Alignment use documented default thresholds because the S1 rule base supplied no machine checks."]),
    ]),
  ].filter(Boolean).join("\n\n");

  return { output, markdown, mode: "rules", gate };
}

const order = (key: string) => { const i = INDEX_CATALOGUE.findIndex((x) => x.key === key); return i < 0 ? 99 : i; };
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Postgres regex matching any brand term as a whole word (queries are lower-cased first). */
const brandRegex = (terms: string[]) => `(^|[^a-z0-9])(${terms.map((t) => escapeRe(t.trim().toLowerCase())).filter(Boolean).join("|")})([^a-z0-9]|$)`;

/** Reviewed recipes ("ask the data" queries a person has reviewed) run as extra account-level indices. Read-only, one statement, one number. */
async function runRecipes(tenantId: string, ctx: AgentCtx) {
  const list = await tx([tenantId], (q) => q.q<{ id: string; name: string; sql: string; index_def: { label?: string; unit?: string; higher_is_better?: boolean } | null }>(
    `select id, name, sql, index_def from recipes where tenant_id = $1 and status = 'reviewed' order by created_at limit 25`, [tenantId])).catch(() => []);
  const out: { key: string; label: string; value: number | null; unit: string; higher_is_better: boolean | null; note: string }[] = [];
  for (const r of list) {
    const label = r.index_def?.label || r.name, base = { key: `recipe:${r.id}`, label, unit: r.index_def?.unit || "", higher_is_better: r.index_def?.higher_is_better ?? null };
    const sql = r.sql.trim().replace(/;\s*$/, "");
    if (!/^(select|with)\b/i.test(sql) || sql.includes(";")) { out.push({ ...base, value: null, note: "not run: a recipe must be a single read-only query" }); continue; }
    try {
      const row = (await tx([tenantId], async (q) => { await q.q(`set local transaction read only`); return q.q<Record<string, unknown>>(`select * from (${sql.replace(/:campaign_id\b/g, `'${ctx.campaign.id}'`)}) _r limit 1`); }))[0];
      const v = row ? Object.values(row).map((x) => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" && isFinite(Number(x)) ? Number(x) : null)).find((x) => x != null) ?? null : null;
      out.push({ ...base, value: v, note: v == null ? "the recipe returned no number" : "" });
    } catch (e) {
      out.push({ ...base, value: null, note: `the recipe failed: ${(e as Error).message.slice(0, 160)}` });
    }
  }
  if (out.length) ctx.log(`Ran ${out.length} reviewed recipe(s) as extra indices.`);
  return out;
}
