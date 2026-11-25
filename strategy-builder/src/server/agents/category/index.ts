import "server-only";
import type { Block } from "@/lib/strategy";
import { dfs, ProviderUnavailable } from "../../providers";
import type { AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { kpi, nf, pc, sList } from "../kit";
import type { BrandPack } from "../brand";
import type { Rival } from "../competitors";

type Demand = { months: { month: string; index: number }[]; keywords: number; yearly?: { year: string; months: number; avg_index: number }[]; yoy?: number | null; cagr_2y?: number | null; seasonality?: { month: string; index: number }[]; peak_months?: string[]; low_months?: string[];
  forecast?: { month: string; h: number; expected: number; low: number; high: number }[]; horizons?: { months_ahead: number; month: string; expected_index: number; low: number; high: number; change_vs_year_before: number | null; change_low: number | null; change_high: number | null }[];
  by_keyword?: { keyword: string; avg_last_12m: number; yoy: number | null }[]; method?: string; note?: string; basis?: string };
type News = { series: { window: string; articles: number; capped: boolean }[]; headlines: { title: string; source: string; date: string | null; url: string; window: string }[]; headline_count: number; top_sources: { source: string; articles: number }[];
  brand_voice: { brand: string; articles_12m: number; capped: boolean; share_of_voice: number | null; top_sources: string[]; recent: { title: string; source: string; date: string | null }[] }[]; basis: string; brand_basis?: string };
type ScanOut = { news: News | null; demand: Demand | null; cloud: { text: string; weight: number }[]; news_cloud: { text: string; weight: number }[]; gaps: string[] };

const TERMS = `For the category, brands and country given, list the search terms real customers type when they look for this category (not brand names), and two short news-search phrases a trade journalist would use for the category in that country.
Return JSON: {"head_terms": [string] (8–12, lower-case, 1–4 words each, the generic category terms with the highest demand first), "news_queries": [string] (2), "brand_hint": string (one generic category word that disambiguates the brand names in a news search, e.g. "coffee")}`;

const SYSTEM = `${STYLE}

You are a category analyst. You are given: a search-demand history for the category (an index, with year-on-year growth, seasonality and a statistical projection with a range), news coverage counts and recent headlines, each brand's share of news voice, the category's vocabulary from every site read, the competitive set with scores, and what is known of the brief's brand(s).
You may use your general knowledge of the category for QUALITATIVE points only (who the players are, what drives purchase, how the category has moved) and must mark each such point "(general knowledge, not measured here)". Never state a market size, market share, revenue or growth percentage that is not in the input — write [data needed — industry report] instead.
The outlook at each horizon must start from the supplied projection (quote its expected change and range and call it an estimate) and then say what could move it.
Return JSON:
{"definition": string (what the category is and where its edges are, 50–90 words),
 "key_players": [{"name": string, "role": string (leader / challenger / regional / premium / value / new entrant …), "basis": string (measured figure from the input, or "general knowledge")}],
 "performance": string (120–200 words: how the category has performed over the last 2–3 years, from the demand history and coverage),
 "outlook": [{"horizon": "3 months"|"6 months"|"12 months"|"18 months"|"24 months", "view": string (40–80 words), "confidence": "high"|"medium"|"low"}] (all five),
 "drivers": [{"driver": string, "evidence": string}], "winning_narratives": [{"narrative": string, "who_uses_it": string, "why_it_works": string}],
 "not_worked": [{"what": string, "evidence": string}], "audience_buckets": [{"bucket": string, "who": string, "need": string, "where_they_are": string}] (4–7),
 "growth_projection": string (80–140 words: the projection in plain words with its range and its limits),
 "brand_fit": [{"brand": string, "standing": string (where it stands in the category today, with figures), "fit": string (how well its current position matches where the category is going)}] (one per brand of the brief),
 "missing_elements": [string — something the category lacks that customers visibly look for or that no player provides, with the evidence]}`;

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const packs = asArr(ctx.prior.brand?.output?.brands) as BrandPack[];
  const rivals = asArr(ctx.prior.competitors?.output?.competitors) as Rival[];
  const scores = asArr(ctx.prior.competitors?.output?.scores).map(obj);
  const category = c.category || packs[0]?.category || "";
  if (!category) ctx.log("The brief gives no category — the category is taken from the brand's own site copy where possible.");
  let head: string[] = [], newsQ: string[] = [], hint = "";
  const t = await ctx.llm({ task: "lookup", system: TERMS, json: true, prompt: JSON.stringify({ category, country: ctx.geo.primary.name, brands: c.brands.map((b) => ({ name: b.name, products: b.products })), site_terms: packs[0]?.scan.narrative?.top_terms?.slice(0, 20).map((x) => x.text) }) });
  if (t) {
    head = sList(obj(t.json).head_terms, 12, 60).map((s) => s.toLowerCase());
    newsQ = sList(obj(t.json).news_queries, 2, 80);
    hint = asStr(obj(t.json).brand_hint, 30);
  }
  if (!head.length && category) head = [category.toLowerCase()];
  if (!newsQ.length && category) newsQ = [`${category} ${ctx.geo.primary.name}`, `${category} market`];

  // Search demand: monthly volumes for the category terms, three years back — one call, cached for a week.
  let demandIn: { keyword: string; monthly: { month: string; value: number }[] }[] = [];
  const gaps: string[] = [];
  let demandBasis = "";
  if (head.length) {
    try {
      const from = new Date(Date.UTC(new Date().getUTCFullYear() - 3, new Date().getUTCMonth(), 1)).toISOString().slice(0, 10);
      const r = await dfs<Record<string, unknown>>(ctx.tenantId, "/v3/keywords_data/google_ads/search_volume/live", { keywords: head.slice(0, 12), location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code, date_from: from });
      demandIn = r.result.map((x) => ({ keyword: asStr(x.keyword, 80), monthly: asArr(x.monthly_searches).map(obj).map((m) => ({ month: `${asNum(m.year)}-${String(asNum(m.month) ?? 0).padStart(2, "0")}`, value: asNum(m.search_volume) ?? NaN })).filter((m) => /^\d{4}-\d{2}$/.test(m.month) && isFinite(m.value)) })).filter((x) => x.keyword && x.monthly.length >= 6);
      demandBasis = `Google Ads monthly search volumes for ${demandIn.length} category terms in ${ctx.geo.primary.name}, read through DataForSEO — third-party estimates`;
      ctx.log(`Search demand: ${demandIn.length} of ${head.length} category terms have a monthly history${r.cached ? " (from cache)" : ""}`);
      if (!demandIn.length) gaps.push("The search-data tool returned no monthly history for the category terms.");
    } catch (e) {
      gaps.push(`Search-demand history was not read — ${e instanceof ProviderUnavailable ? `${e.message}${e.hint ? ` ${e.hint}` : ""}` : (e as Error).message}`);
      ctx.log(gaps[gaps.length - 1]);
    }
  }
  const corpora: Record<string, string> = {};
  for (const p of packs) if (p.scan.corpus) corpora[p.name] = p.scan.corpus.slice(0, 15000);
  for (const x of rivals) if (x.scan?.narrative?.headlines?.length) corpora[x.name] = [...x.scan.narrative.headlines, ...(x.scan.narrative.meta_descriptions ?? []), ...(x.scan.narrative.top_terms ?? []).map((w) => w.text)].join(". ");
  const names = [...c.brands.map((b) => b.name), ...rivals.filter((x) => x.tier !== "global").map((x) => x.name)].slice(0, 16);
  const scan = await ctx.py<ScanOut>("sb_category_scan", { category, country_code: ctx.geo.primary.code, lang: "en", queries: newsQ, brands: names, brand_hint: hint, years: 3, demand: demandIn, demand_basis: demandBasis, corpora }, 420_000)
    .catch((e) => { if (ctx.signal?.aborted) throw e; ctx.log(`The category scan failed (${(e as Error).message.slice(0, 200)}) — writing from the competitive data alone`); return { news: null, demand: null, cloud: [], news_cloud: [], gaps: [`News coverage and the demand model were not computed — ${(e as Error).message.slice(0, 160)}`] } as ScanOut; });
  gaps.push(...scan.gaps);
  const d = scan.demand, n = scan.news;
  const hasModel = !!d?.horizons?.length;

  const r = await ctx.llm({ system: SYSTEM, json: true, prompt: clip({
    brief: briefBlock(c), category, country: ctx.geo.primary.name,
    search_demand: d ? { basis: d.basis, terms: d.keywords, yearly_average_index: d.yearly, year_on_year_change: d.yoy, two_year_compound_change: d.cagr_2y, peak_months: d.peak_months, low_months: d.low_months, last_12_months: d.months.slice(-12),
      projection: d.horizons, by_term: d.by_keyword?.slice(0, 12), method: d.method, note: d.note } : "no search-demand history was available",
    news: n ? { half_yearly_article_counts: n.series, recent_headlines: n.headlines.slice(0, 40).map((h) => `${h.date ?? ""} · ${h.source} · ${h.title}`), top_sources: n.top_sources.slice(0, 8), brand_share_of_news_voice: n.brand_voice.map((v) => ({ brand: v.brand, articles_12m: v.articles_12m, share: v.share_of_voice, capped: v.capped })), basis: n.basis, brand_basis: n.brand_basis } : "news coverage was not read",
    category_vocabulary: scan.cloud.slice(0, 50).map((w) => `${w.text} (${w.weight})`), news_vocabulary: scan.news_cloud.slice(0, 25).map((w) => w.text),
    competitive_set: scores.map((s) => ({ name: s.name, tier: s.tier, is_brief_brand: s.is_brand, score: s.score, rank: s.rank })),
    competitor_readings: rivals.filter((x) => x.reading).slice(0, 15).map((x) => ({ name: x.name, tier: x.tier, positioning: x.reading!.positioning, narrative: x.reading!.narrative })),
    our_brands: packs.map((p) => ({ name: p.name, summary: p.understanding?.summary, promise: p.understanding?.promise_as_communicated, narratives: p.understanding?.narratives_used.map((x) => x.narrative), who_it_talks_to: p.understanding?.who_it_talks_to })),
    white_space_seen_by_competitive_track: obj(ctx.prior.competitors?.output?.insight).white_space, not_available: gaps.slice(0, 8) }, 90_000, 45) });
  const j = obj(r?.json);
  const ins = r && asStr(j.definition, 2000) ? {
    definition: asStr(j.definition, 1200), performance: asStr(j.performance, 2400), growth_projection: asStr(j.growth_projection, 2000),
    key_players: asArr(j.key_players).map(obj).map((x) => ({ name: asStr(x.name, 120), role: asStr(x.role, 160), basis: asStr(x.basis, 240) })).filter((x) => x.name).slice(0, 18),
    outlook: asArr(j.outlook).map(obj).map((x) => ({ horizon: asStr(x.horizon, 20), view: asStr(x.view, 900), confidence: asStr(x.confidence, 10) })).filter((x) => x.view).slice(0, 5),
    drivers: asArr(j.drivers).map(obj).map((x) => ({ driver: asStr(x.driver, 240), evidence: asStr(x.evidence, 400) })).filter((x) => x.driver).slice(0, 10),
    winning_narratives: asArr(j.winning_narratives).map(obj).map((x) => ({ narrative: asStr(x.narrative, 240), who_uses_it: asStr(x.who_uses_it, 200), why_it_works: asStr(x.why_it_works, 400) })).filter((x) => x.narrative).slice(0, 10),
    not_worked: asArr(j.not_worked).map(obj).map((x) => ({ what: asStr(x.what, 300), evidence: asStr(x.evidence, 400) })).filter((x) => x.what).slice(0, 8),
    audience_buckets: asArr(j.audience_buckets).map(obj).map((x) => ({ bucket: asStr(x.bucket, 120), who: asStr(x.who, 300), need: asStr(x.need, 300), where_they_are: asStr(x.where_they_are, 300) })).filter((x) => x.bucket).slice(0, 8),
    brand_fit: asArr(j.brand_fit).map(obj).map((x) => ({ brand: asStr(x.brand, 120), standing: asStr(x.standing, 700), fit: asStr(x.fit, 700) })).filter((x) => x.brand).slice(0, 6),
    missing_elements: sList(j.missing_elements, 10, 500) } : null;

  const display: Block[] = [{ type: "kpis", items: [
    kpi("Search demand, year on year", d?.yoy == null ? "—" : `${d.yoy >= 0 ? "+" : ""}${pc(d.yoy)}`, d ? "last 12 months vs the 12 before — estimate" : "no demand history", d?.yoy == null ? undefined : d.yoy >= 0 ? "good" : "bad"),
    kpi("Two-year compound change", d?.cagr_2y == null ? "—" : `${d.cagr_2y >= 0 ? "+" : ""}${pc(d.cagr_2y)} a year`),
    ...(hasModel ? [12, 24].map((h) => { const x = d!.horizons!.find((y) => y.months_ahead === h)!; return kpi(`Projected at ${h} months`, x.change_vs_year_before == null ? "—" : `${x.change_vs_year_before >= 0 ? "+" : ""}${pc(x.change_vs_year_before)}`, x.change_low == null ? "estimate" : `range ${pc(x.change_low)} to ${pc(x.change_high)} vs the same months a year before`, "info"); }) : []),
    kpi("Peak months", d?.peak_months?.join(", ") || "—"), kpi("News items read", nf(n?.headline_count), n ? `${n.series.length} half-years` : "not read") ] }];
  if (d?.months.length) {
    const fc = new Map((d.forecast ?? []).map((f) => [f.month, f]));
    display.push({ type: "chart", title: "Category search demand — history and projection", note: `${d.basis ?? ""}. ${d.method ?? d.note ?? ""}`, spec: { type: "line",
      data: [...d.months.slice(-36).map((m) => ({ month: m.month, history: m.index })), ...[...fc.values()].map((f) => ({ month: f.month, projected: f.expected, low: f.low, high: f.high }))], x: "month",
      series: [{ key: "history", label: "History (index)" }, { key: "projected", label: "Projected" }, { key: "low", label: "Low" }, { key: "high", label: "High" }] } });
    if (d.horizons?.length) display.push({ type: "table", title: "Where the category is poised", note: "Change is against the same three months one year earlier, so seasonality does not pose as growth. A statistical estimate from search demand — not a market-size forecast.",
      columns: ["Horizon", "Around", "Expected change", "Range (≈80%)", ...(ins ? ["View", "Confidence"] : [])], rows: d.horizons.map((h) => { const o = ins?.outlook.find((x) => x.horizon.startsWith(String(h.months_ahead))); return [`${h.months_ahead} months`, h.month, h.change_vs_year_before == null ? "—" : `${h.change_vs_year_before >= 0 ? "+" : ""}${pc(h.change_vs_year_before)}`, h.change_low == null ? "—" : `${pc(h.change_low)} to ${pc(h.change_high)}`, ...(ins ? [o?.view ?? "", o?.confidence ?? ""] : [])]; }) });
    if (d.seasonality?.length) display.push({ type: "chart", title: "Seasonality of demand", note: "100 = an average month.", spec: { type: "bar", data: d.seasonality.map((s) => ({ month: s.month, index: s.index })), x: "month", series: [{ key: "index", label: "Index" }] } });
  } else if (ins?.outlook.length) display.push({ type: "table", title: "Where the category is poised", note: "No search-demand history was available, so this outlook is qualitative.", columns: ["Horizon", "View", "Confidence"], rows: ins.outlook.map((o) => [o.horizon, o.view, o.confidence]) });
  if (scan.cloud.length) display.push({ type: "cloud", title: "The word cloud of the category", note: "From the copy of every brand site read and the category's news headlines; brand names removed.", words: scan.cloud.slice(0, 70) });
  if (n?.brand_voice.length) display.push({ type: "chart", title: "Share of news voice — last 12 months", note: n.brand_basis, spec: { type: "hbar", data: n.brand_voice.filter((v) => v.articles_12m > 0).map((v) => ({ name: v.brand, articles: v.articles_12m })), x: "name", series: [{ key: "articles", label: "Articles" }] } });
  if (n?.series.length) display.push({ type: "chart", title: "Category news coverage by half-year", note: n.basis, spec: { type: "bar", data: n.series.map((s) => ({ window: s.window, articles: s.articles })), x: "window", series: [{ key: "articles", label: "Articles found" }] } });
  if (ins) {
    display.push({ type: "table", title: "Key players", columns: ["Player", "Role", "Basis"], rows: ins.key_players.map((p) => [p.name, p.role, p.basis]) });
    if (ins.winning_narratives.length) display.push({ type: "table", title: "Winning narratives", columns: ["Narrative", "Who uses it", "Why it works"], rows: ins.winning_narratives.map((x) => [x.narrative, x.who_uses_it, x.why_it_works]) });
    if (ins.audience_buckets.length) display.push({ type: "table", title: "Audience buckets", columns: ["Bucket", "Who", "Need", "Where they are"], rows: ins.audience_buckets.map((x) => [x.bucket, x.who, x.need, x.where_they_are]) });
    if (ins.missing_elements.length) display.push({ type: "list", title: "What the category is missing", items: ins.missing_elements, tone: "good" });
  } else display.push({ type: "note", tone: "warn", text: "No model was available, so the category tables are computed but the reading is not written." });

  let md = `# Category tracker — ${category || c.brand}\n\n`;
  if (ins) md += `${ins.definition}\n\n## Key players\n\n${mdTable(["Player", "Role", "Basis"], ins.key_players.map((p) => [p.name, p.role, p.basis]))}\n## How the category has performed in the last 2–3 years\n\n${ins.performance}\n\n`;
  if (d?.yearly?.length) md += `${mdTable(["Year", "Months of data", "Average demand index"], d.yearly.map((y) => [y.year, y.months, y.avg_index]))}\n_${d.basis}. Year on year: ${d.yoy == null ? "—" : pc(d.yoy)}; two-year compound: ${d.cagr_2y == null ? "—" : pc(d.cagr_2y)} a year. Peak months: ${d.peak_months?.join(", ")}; low months: ${d.low_months?.join(", ")}._\n\n`;
  md += `## Where the category is poised\n\n`;
  if (d?.horizons?.length) md += `${mdTable(["Horizon", "Around", "Expected change vs a year before", "Range"], d.horizons.map((h) => [`${h.months_ahead} months`, h.month, h.change_vs_year_before == null ? null : pc(h.change_vs_year_before), h.change_low == null ? null : `${pc(h.change_low)} to ${pc(h.change_high)}`]))}\n_${d.method}_\n\n`;
  else md += `No search-demand history was available, so no projection is computed.\n\n`;
  if (ins) {
    md += ins.outlook.map((o) => `**${o.horizon}** (${o.confidence} confidence) — ${o.view}`).join("\n\n") + `\n\n## Category growth projection\n\n${ins.growth_projection}\n\n`;
    if (ins.drivers.length) md += `## Key drivers\n\n${mdTable(["Driver", "Evidence"], ins.drivers.map((x) => [x.driver, x.evidence]))}\n`;
  }
  if (scan.cloud.length) md += `## The word cloud that works in the category\n\n${scan.cloud.slice(0, 45).map((w) => w.text).join(", ")}.\n\n`;
  if (ins) {
    if (ins.winning_narratives.length) md += `## Winning narratives\n\n${mdTable(["Narrative", "Who uses it", "Why it works"], ins.winning_narratives.map((x) => [x.narrative, x.who_uses_it, x.why_it_works]))}\n`;
    if (ins.not_worked.length) md += `## What has not worked\n\n${mdTable(["What", "Evidence"], ins.not_worked.map((x) => [x.what, x.evidence]))}\n`;
    if (ins.audience_buckets.length) md += `## Audience buckets\n\n${mdTable(["Bucket", "Who", "Need", "Where they are"], ins.audience_buckets.map((x) => [x.bucket, x.who, x.need, x.where_they_are]))}\n`;
    if (ins.brand_fit.length) md += `## How the brand fits the category today\n\n${ins.brand_fit.map((b) => `**${b.brand}** — ${b.standing} ${b.fit}`).join("\n\n")}\n\n`;
    if (ins.missing_elements.length) md += `## What is missing in the category\n\n${bullets(ins.missing_elements)}\n`;
  }
  if (n?.brand_voice.length) md += `\n## Share of news voice (last 12 months)\n\n${mdTable(["Brand", "Articles", "Share", "Leading sources"], n.brand_voice.map((v) => [v.brand, `${v.articles_12m}${v.capped ? "+" : ""}`, pc(v.share_of_voice, 0), v.top_sources.slice(0, 3).join(", ")]))}_${n.brand_basis}. ${n.basis}._\n`;
  if (gaps.length) md += `\n## Not available\n\n${bullets(gaps.slice(0, 10))}\n`;
  return { output: { category, head_terms: head, demand: d ? { ...d, forecast: d.forecast?.slice(0, 24) } : null, news: n ? { ...n, headlines: n.headlines.slice(0, 40) } : null, cloud: scan.cloud, news_cloud: scan.news_cloud, insight: ins, display,
    coverage: { sources: [...(d ? [d.basis ?? "search demand"] : []), ...(n ? [`Google News feed: ${n.headline_count} category headlines, ${n.brand_voice.length} brand searches`] : [])], gaps } }, markdown: md, mode: ins ? "llm" : "rules" };
}
