import path from "node:path";
import type { Action, AgentCtx, AgentResult } from "../types";
import { DATA_DIR, tx } from "../../db";
import { brandDomain } from "../../campaigns";
import { ahrefs, dfs } from "../../providers";
import { allowance } from "../../providers/budget";
import { KEYWORD_TYPES } from "@/lib/seo";
import { bullets, idGen, mdTable, periodFacts } from "../shared";
import { askJson, evidenceBook, factSet, grounded, groundedList, int, num, pathOf, pc, pos, rec, recs, str, strs, fitBytes, fitWords, type Rec } from "../../keywords/agentkit";
import { ctrCurveFrom, seedsFrom } from "../../keywords/board";
import { bulkInsert, providerGate, upsertKwMetrics, type MetricRow } from "../../keywords/store";
import { clearBoardCache } from "../../keywords";
import { gateKeywords, purgeMetrics } from "../../relevance";

/**
 * Agent 6 — Keyword selection.
 *
 *   universe  own Search Console queries + competitor gaps + keyword-tool ideas + seed keywords + AI-style questions +
 *             city × pattern expansions → de-duplicated → clustered with the shared cluster names
 *   score     in code (python/scm/kwselect): demand, difficulty, competitors in the top 10, current position, win
 *             probability inside the period (python/scm/winprob, trained on the brand's own ranking history with a
 *             time-based hold-out; a stated rule when history is too thin), expected clicks and conversions
 *   select    the mix across all ten keyword types, each share justified against the objective and the period
 *   map       every keyword to ONE existing page to improve or ONE new page to create
 *   store     tracked_keywords (portfolio first, then top owned keywords, capped), kw_metrics, rank_history (GSC), ml_models
 */

type DfsKw = {
  keyword?: string; keyword_info?: { search_volume?: number | null; cpc?: number | null; monthly_searches?: { year?: number; month?: number; search_volume?: number | null }[] | null };
  keyword_properties?: { keyword_difficulty?: number | null }; search_intent_info?: { main_intent?: string | null }; serp_info?: { serp_item_types?: string[] | null };
};
const FEATURE_MAP: Record<string, string> = { ai_overview: "ai_overview", featured_snippet: "featured_snippet", people_also_ask: "people_also_ask", local_pack: "local_pack", shopping: "shopping", popular_products: "shopping", images: "images", video: "video", top_stories: "news", knowledge_graph: "knowledge_panel" };
const LABEL = Object.fromEntries(KEYWORD_TYPES.map((t) => [t.key, t.label])) as Record<string, string>;

function dfsToMetric(it: DfsKw, geo: string): MetricRow | null {
  if (!it.keyword) return null;
  const types = it.serp_info?.serp_item_types ?? null;
  const feats = types ? [...new Set(types.map((t) => FEATURE_MAP[t]).filter(Boolean))] : null;
  return {
    keyword: it.keyword, geo, volume: it.keyword_info?.search_volume ?? null, difficulty: it.keyword_properties?.keyword_difficulty ?? null, cpc: it.keyword_info?.cpc ?? null, intent: it.search_intent_info?.main_intent ?? null,
    trend: it.keyword_info?.monthly_searches?.filter((m) => m.year && m.month).map((m) => ({ month: `${m.year}-${String(m.month).padStart(2, "0")}`, volume: m.search_volume ?? null })) ?? null,
    serp_features: feats, ai_overview: feats ? feats.includes("ai_overview") : null, source: "dataforseo",
  };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const brand = brandDomain(c);
  const geo = ctx.geo.primary;
  const period = periodFacts(c);
  const sources: string[] = [], gaps: string[] = [];
  const gate = providerGate(ctx.log, gaps);
  const size = c.depth === "deep" ? 250 : 120;

  const facts0 = await tx([ctx.tenantId], async (q) => ({
    gsc: await q.one<{ n: number; queries: number; days: number; last: string | null }>(
      `select count(*)::int n, count(distinct query)::int queries, coalesce(max(date) - min(date) + 1, 0)::int days, to_char(max(date),'YYYY-MM-DD') "last" from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> ''`, [ctx.tenantId]),
    dk: (await q.one<{ n: number }>(`select count(*)::int n from domain_keywords where campaign_id = $1 ${c.is_demo ? "" : "and source <> 'demo'"}`, [c.id]))?.n ?? 0,
  }));
  const gsc = facts0.gsc ?? { n: 0, queries: 0, days: 0, last: null };
  if (gsc.n) sources.push(`Search Console: ${int(gsc.queries)} queries over ${int(gsc.days)} days, to ${gsc.last} (first-party)`);
  else gaps.push("Search Console is not connected (or holds no query rows): the brand's own queries, positions and pages are unknown, so nothing is in striking distance and no existing page can be mapped from data.");
  if (facts0.dk) sources.push("competitor and brand rankings stored by the competitive-intelligence agent (domain_keywords, third-party estimates)");
  else gaps.push("No competitor rankings are stored, so competitor-gap keywords and the count of competitors in the top 10 are missing.");

  // ── 1. keyword-tool metrics (never for the demo brand; every call cached; each failure is a stated gap) ──
  if (c.is_demo) {
    ctx.log("Demo brand: volumes, difficulty and results-page features come from the synthetic demo world — no paid tool is called.");
    sources.push("synthetic keyword metrics (kw_metrics, source demo)");
  } else {
    const ideasCap = c.depth === "deep" ? 1000 : 300, overviewCap = c.depth === "deep" ? 2100 : 700;
    ctx.log(`Depth ${c.depth}: up to ${ideasCap} keyword ideas and ${overviewCap} keywords priced, portfolio of up to ${size}.`);
    const got: MetricRow[] = [];
    const seeds = (c.seed_keywords ?? []).filter(Boolean).slice(0, 20);
    if (seeds.length) {
      const r = await gate("keyword ideas from the seed keywords", () => dfs<{ items?: DfsKw[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/keyword_ideas/live", { keywords: seeds, location_code: geo.dfs_location_code, language_code: geo.language_code, limit: ideasCap, include_serp_info: true }));
      const ideas: MetricRow[] = [];
      for (const it of r?.result?.[0]?.items ?? []) { const m = dfsToMetric(it, geo.code); if (m) ideas.push(m); }
      // A keyword tool's idea of "related" is loose: each idea must pass the relevance gate before it is stored.
      const gi = await gateKeywords(ctx, ideas.map((m) => m.keyword), { hints: ideas.map((m) => m.keyword), weight: new Map(ideas.map((m) => [m.keyword.toLowerCase(), m.volume ?? 0])), what: "keyword ideas" });
      for (const m of ideas) if (gi.keep.has(m.keyword.trim().toLowerCase().replace(/\s+/g, " "))) got.push(m);
    } else gaps.push("The brief has no seed keywords, so no keyword ideas were requested.");
    const need = await tx([ctx.tenantId], (q) => q.q<{ k: string }>(
      `select k from (
         select query k, sum(impressions) w from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and date > current_date - 93 group by 1
         union all select keyword, max(coalesce(volume, 0)) from domain_keywords where campaign_id = $2 and source <> 'demo' group by 1) x
        where not exists (select 1 from kw_metrics m where m.tenant_id = $1 and m.keyword = x.k and m.source = 'dataforseo' and m.fetched_at > now() - interval '30 days')
        group by k order by max(w) desc limit $3`, [ctx.tenantId, c.id, overviewCap]));
    let list = [...new Set([...seeds.map((s) => s.toLowerCase()), ...need.map((x) => x.k)])].filter((k) => k.length <= 80 && k.split(" ").length <= 10);
    // Nothing is paid for unless it relates to the brand: the list is gated before search volume is requested.
    const gl = await gateKeywords(ctx, list, { what: "keywords to price" });
    list = list.filter((k) => gl.keep.has(k.trim().toLowerCase().replace(/\s+/g, " ")));
    const al = allowance();
    if (al) {
      // About $0.01 per request + $0.0001 per keyword priced: keep the highest-impression keywords that fit this agent's share.
      const fit = Math.max(0, Math.floor((al.left * 0.95 - 0.01 * Math.ceil(list.length / 700)) / 0.0001));
      if (fit < list.length) {
        gaps.push(`To stay inside the DataForSEO limit for one run (${"$" + al.budget.toFixed(2)}), search volume and difficulty were pulled for the top ${fit} of ${list.length} keywords by impressions.`);
        list = list.slice(0, fit);
      }
    }
    for (let i = 0; i < list.length; i += 700) {
      const r = await gate("search volume and difficulty for the brand's and competitors' keywords", () => dfs<{ items?: DfsKw[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/keyword_overview/live", { keywords: list.slice(i, i + 700), location_code: geo.dfs_location_code, language_code: geo.language_code, include_serp_info: true }));
      if (!r) break;
      for (const it of r.result?.[0]?.items ?? []) { const m = dfsToMetric(it, geo.code); if (m) got.push(m); }
    }
    // Ahrefs for the same head keywords — stored beside DataForSEO, never averaged with it
    const head = list.slice(0, 100);
    if (head.length) {
      const r = await gate("Ahrefs volume and difficulty", () => ahrefs<{ keywords?: { keyword?: string; volume?: number | null; difficulty?: number | null; cpc?: number | null }[] }>(ctx.tenantId, "/v3/keywords-explorer/overview", { country: geo.code.toLowerCase(), keywords: head.join(","), select: "keyword,volume,difficulty,cpc" }));
      for (const it of r?.data?.keywords ?? []) if (it.keyword) got.push({ keyword: it.keyword, geo: geo.code, volume: it.volume ?? null, difficulty: it.difficulty ?? null, cpc: it.cpc != null ? it.cpc / 100 : null, intent: null, trend: null, serp_features: null, ai_overview: null, source: "ahrefs" });
    }
    if (got.length) {
      await upsertKwMetrics(ctx.tenantId, got);
      sources.push(`keyword metrics for ${int(new Set(got.map((g) => g.keyword.toLowerCase())).size)} keywords from ${[...new Set(got.map((g) => g.source))].join(" and ")} (third-party estimates)`);
      ctx.log(`${got.length} keyword-metric rows stored`);
    } else gaps.push("No search volume or difficulty could be pulled (no DataForSEO / Ahrefs access): demand is taken from Search Console impressions — a floor, not a market volume — and difficulty is unknown, so win probability leans on position only.");
  }

  // ── 1b. the relevance gate over the whole candidate universe; off-topic keyword-tool rows are deleted ──
  const cand = await tx([ctx.tenantId], (q) => q.q<{ k: string; w: number }>(
    `select k, max(w)::float8 w from (
       select keyword k, max(coalesce(volume, 0)) w from kw_metrics where tenant_id = $1 group by 1
       union all select keyword, max(coalesce(volume, 0)) from domain_keywords where campaign_id = $2 group by 1
       union all select query, sum(impressions) from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and date > current_date - 93 group by 1 order by 2 desc limit 3000) x
      group by 1`, [ctx.tenantId, c.id]));
  const gateAll = await gateKeywords(ctx, cand.map((x) => x.k), { weight: new Map(cand.map((x) => [x.k.trim().toLowerCase(), x.w])), what: "candidate universe" });
  const purgedMetrics = await purgeMetrics(ctx, gateAll);
  if (purgedMetrics) ctx.log(`${purgedMetrics} stored keyword-tool rows for unrelated keywords were deleted, so they cannot return in a later run.`);
  if (gateAll.unconfirmed) gaps.push(`${gateAll.unconfirmed} keywords with only a weak link to ${c.brand}'s category (a spelling variant, a related term, a query the site already gets clicks on) were left out because no model was available to confirm them. With a model key saved, the relevance judge reads them and admits the ones that truly relate.`);
  if (gateAll.empty) gaps.push("The brief has no category and no seed keywords and no product page has been read, so relevance to the brand could only be checked by the model judge. Add the category and a few seed keywords to the brief.");

  // ── 2. rows → pandas ──
  const tRead = Date.now();
  const [gscCsv, histCsv, dkCsv, metCsv] = await Promise.all([
    ctx.csv(`with qp as materialized (select g.query, g.page, sum(g.clicks)::float clicks, sum(g.impressions)::float impressions, (sum(g.position * greatest(g.impressions,1)) / sum(greatest(g.impressions,1)))::float pos
         from gsc_rows g where g.tenant_id = $1 and g.search_type = 'web' and g.query <> '' and g.date > $2::date - 90 group by 1, 2),
       top as materialized (select query from qp group by query order by sum(impressions) desc limit 3000)
       select q.query, q.page, q.clicks, q.impressions, q.pos "position" from qp q join top t on t.query = q.query`, [ctx.tenantId, gsc.last ?? "1900-01-01"]),
    ctx.csv(`with daily as materialized (select g.query, g.date, sum(g.impressions) impressions, (sum(g.position * greatest(g.impressions,1)) / sum(greatest(g.impressions,1)))::float pos
           from gsc_rows g where g.tenant_id = $1 and g.search_type = 'web' and g.query <> '' group by 1, 2),
       top as materialized (select query from daily group by query order by sum(impressions) desc limit 1000)
       select keyword, date, avg("position")::float "position" from (
         select d.query keyword, to_char(d.date,'YYYY-MM-DD') date, d.pos "position" from daily d join top t on t.query = d.query
         union all
         select keyword, to_char(date,'YYYY-MM-DD'), position from rank_history where campaign_id = $2 and source <> 'gsc' and position is not null ${c.is_demo ? "" : "and source <> 'demo'"}) u group by 1, 2`, [ctx.tenantId, c.id]),
    ctx.csv(`select distinct on (domain, keyword) domain, is_brand, keyword, position::float "position", url, volume::float volume, cluster from domain_keywords
              where campaign_id = $1 ${c.is_demo ? "" : "and source <> 'demo'"} order by domain, keyword, fetched_at desc`, [c.id]),
    ctx.csv(`select keyword, volume::float volume, difficulty::float difficulty, cpc::float cpc, intent, serp_features::text serp_features, ai_overview, source from kw_metrics where tenant_id = $1 ${c.is_demo ? "" : "and source <> 'demo'"}`, [ctx.tenantId]),
  ]);
  const past = rec(ctx.prior.past?.output), objective = rec(ctx.prior.objective?.output);
  let cvr = num(rec(past.totals).cvr);
  if (cvr != null && cvr > 1) cvr = cvr / 100;
  if (cvr == null) gaps.push("No organic conversion rate is available from the past-performance analysis, so expected conversions are left empty rather than assumed.");
  if (!ctx.prior.past) gaps.push("The past-performance analysis has not finished: cluster names are formed here rather than taken from it, and the default click-through curve (assumed) is used.");
  if (!ctx.prior.competitors) gaps.push("The competitive-intelligence agent has not finished: competitor gaps come only from whatever rankings are already stored.");
  const horizon = period.days ?? 180;
  const modelPath = path.join(/*turbopackIgnore: true*/ DATA_DIR, "models", `${c.id}-win-probability.joblib`);
  ctx.log(`Read ${int(gscCsv.rows)} query-page rows, ${int(histCsv.rows)} daily positions, ${int(dkCsv.rows)} stored rankings and ${int(metCsv.rows)} keyword-metric rows in ${((Date.now() - tRead) / 1000).toFixed(1)}s.`);
  ctx.log(`Scoring the universe; win probability is for the ${horizon}-day campaign period…`);
  const k = await ctx.py<Rec>("kwselect_build", {
    gsc_path: gscCsv.path, history_path: histCsv.path, dk_path: dkCsv.path, metrics_path: metCsv.path, gsc_days: Math.min(90, Math.max(1, gsc.days)),
    brand_domain: brand, brand_url: /^https?:\/\//i.test(c.brand_url) ? c.brand_url.replace(/\/+$/, "") : `https://${brand}`, brand_terms: c.brand_terms, negative_terms: c.negative_terms, cities: ctx.geo.cities,
    seed_keywords: c.seed_keywords, named_keywords: c.targets?.named_keywords ?? [], category: c.category, gap_keywords: recs(rec(rec(ctx.prior.competitors?.output).keyword_gap).missing).map((m) => str(m.keyword)).filter(Boolean),
    seeds: seedsFrom(ctx.prior), months: period.months, horizon_days: horizon, objective: `${c.objective} ${str(objective.objective)}`, scope: c.scope, ctr_curve: ctrCurveFrom(ctx.prior), cvr, cap: c.tracked_keywords, size, model_path: modelPath,
  }, 420_000);
  const portfolio = recs(k.portfolio), mix = recs(k.mix), clusters = recs(k.clusters), excluded = recs(k.excluded), model = rec(k.model), totals = rec(k.totals);
  const tracked = recs(k.tracked_list);
  const modelStatus = str(model.status) || "insufficient_data";
  const mTop10 = rec(rec(model.metrics).top10), mTop3 = rec(rec(model.metrics).top3);
  const volCov = rec(k.volume_coverage);
  if (num(volCov.without) && portfolio.length) gaps.push(`${int(num(volCov.without))} of ${int((num(volCov.with_volume) ?? 0) + (num(volCov.without) ?? 0))} candidate keywords have no third-party search volume; for those, demand is the brand's own Search Console impressions (a floor) or is not measured.`);
  if (modelStatus !== "ready") gaps.push(`The win-probability model could not be trained: ${str(model.need, 500) || "not enough ranking history"}. Probabilities shown are the stated rule (assumed), not a model.`);
  else for (const [t, m] of [["top 3", mTop3], ["top 10", mTop10]] as const) if (str(m.status) !== "ready") gaps.push(`Win probability for the ${t} is the stated rule (assumed): ${str(m.need, 400)}`);

  // ── 3. store ──
  await tx([ctx.tenantId], async (q) => {
    await q.q(`delete from ml_models where campaign_id = $1 and kind = 'win_probability'`, [c.id]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, algo, metrics, features, path, error) values ($1,$2,'win_probability',$3,$4,$5::jsonb,$6::jsonb,$7,$8)`,
      [ctx.tenantId, c.id, modelStatus === "ready" ? "ready" : "insufficient_data", str(model.algo) || null,
        JSON.stringify({ ...rec(model.metrics), horizon_days: model.horizon_days, history_days: model.history_days ?? null, keywords: model.keywords ?? null, validation: model.validation, hold_rates: model.hold_rates ?? null, fallback: model.fallback, need: model.need ?? null }),
        JSON.stringify(["start_pos", "log_start_pos", "difficulty", "difficulty_missing", "log_volume", "volume_missing", "comp_top10", "comp_known", "is_brand", "n_words", "slope_28", "vol_28"]), str(model.path, 1000) || null, modelStatus === "ready" ? null : str(model.need, 1000) || null]);
    await q.q(`delete from tracked_keywords where campaign_id = $1`, [c.id]);
  });
  if (tracked.length) {
    await bulkInsert(ctx.tenantId, (src) => `insert into tracked_keywords (tenant_id, campaign_id, keyword, cluster, kw_type, target_url, target_position, target_month, priority)
        select '${ctx.tenantId}'::uuid, '${c.id}'::uuid, x.keyword, coalesce(x.cluster,''), coalesce(x.kw_type,''), coalesce(x.target_url,''), x.target_position, x.target_month, coalesce(x.priority, 3) from ${src}
        on conflict (campaign_id, keyword) do nothing`,
      "keyword text, cluster text, kw_type text, target_url text, target_position int, target_month text, priority int", tracked.slice(0, c.tracked_keywords));
  }
  const gscMetrics = recs(k.gsc_metrics);
  if (gscMetrics.length) await upsertKwMetrics(ctx.tenantId, gscMetrics.map((m) => ({ keyword: str(m.keyword), geo: geo.code, volume: null, difficulty: null, cpc: null, intent: str(m.intent) || null, trend: null, serp_features: null, ai_overview: null, source: "gsc" })));
  const seeded = await tx([ctx.tenantId], async (q) => {
    const r = await q.q<{ n: number }>(
      `with ins as (
         insert into rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
         select $1, $2, t.keyword, g.date, (sum(g.position * greatest(g.impressions, 1)) / sum(greatest(g.impressions, 1)))::float, coalesce((array_agg(g.page order by g.clicks desc, g.impressions desc))[1], ''), 'gsc'
           from tracked_keywords t join gsc_rows g on g.tenant_id = $1 and g.query = t.keyword and g.search_type = 'web'
          where t.campaign_id = $2 and g.date > $3::date - 200 group by t.keyword, g.date
         on conflict (campaign_id, keyword, date, source) do update set position = excluded.position, url = excluded.url returning 1)
       select count(*)::int n from ins`, [ctx.tenantId, c.id, gsc.last ?? "1900-01-01"]);
    await q.q(`analyze rank_history`).catch(() => {});
    return r[0]?.n ?? 0;
  });
  clearBoardCache(c.id);
  const trackedN = Math.min(tracked.length, c.tracked_keywords);
  ctx.log(`Stored: ${trackedN} tracked keywords (cap ${c.tracked_keywords}), ${int(seeded)} daily positions seeded from Search Console, win-probability model ${modelStatus}.`);

  // ── 4. evidence + actions ──
  const ev = evidenceBook("K");
  const next = idGen("K");
  const actions: Action[] = [];
  const eModel = ev.add("model", `ml_models kind=win_probability campaign=${c.id}`, modelStatus === "ready"
    ? `trained on ${int(num(model.history_days))} days of the brand's ranking history; hold-out top-10 accuracy ${pc(num(mTop10.accuracy))} on ${int(num(mTop10.n_test))} unseen examples`
    : `not trained (${str(model.need, 200)}); the stated rule is used and labelled assumed`);
  const byPage = new Map<string, Rec[]>();
  for (const p of portfolio) (byPage.get(str(p.target_page)) ?? byPage.set(str(p.target_page), []).get(str(p.target_page))!).push(p);
  const pages = [...byPage.entries()].map(([page, list]) => ({ page, list, gain: list.reduce((s, p) => s + (num(p.exp_clicks_gain) ?? 0), 0) })).sort((x, y) => y.gain - x.gain);
  for (const { page, list, gain } of pages.slice(0, 12)) {
    const create = list.every((p) => p.page_action === "create");
    const main = list[0];
    const ids = list.slice(0, 5).map((p) => ev.add(p.position != null ? "gsc" : "keyword", p.position != null ? `gsc_rows query="${str(p.keyword)}"` : `kw_metrics keyword="${str(p.keyword)}"`,
      `${p.position != null ? `position ${pos(num(p.position))}` : "not ranking"}; ${p.volume != null ? `${int(num(p.volume))} searches/month (${str(p.volume_source)}, estimate)` : str(p.demand_basis)}; top-10 probability ${pc(num(p.win_prob_top10), 0)} (${str(p.win_prob_basis)})`));
    const kws = list.map((p) => str(p.keyword));
    const conv = cvr ? gain * cvr : null;
    actions.push({
      id: next(),
      title: create ? `Create ${pathOf(page)} to target "${str(main.keyword)}"${list.length > 1 ? ` and ${list.length - 1} more` : ""}` : `Improve ${pathOf(page)} for "${str(main.keyword)}"${list.length > 1 ? ` and ${list.length - 1} more` : ""}`,
      detail: `${list.length} portfolio keyword${list.length === 1 ? "" : "s"} map to this page (cluster "${str(main.cluster)}"): ${list.slice(0, 5).map((p) => `${str(p.keyword)} — ${p.position != null ? `position ${pos(num(p.position))}` : "not ranking"} → target ${num(p.target_position)} by ${str(p.target_month) || "the end of the period"}, top-10 probability ${pc(num(p.win_prob_top10), 0)}`).join("; ")}. Expected gain about ${int(gain)} clicks a month if the targets are reached, weighted by probability${conv != null ? ` (≈ ${conv.toFixed(1)} conversions at the measured ${pc(cvr, 2)} rate)` : ""}.`,
      how_to: create
        ? `1. Create the page at ${page} — this is the ONLY page that should target these keywords: ${kws.slice(0, 10).join(", ")}.\n2. Title tag: lead with "${str(main.keyword)}" and the brand (under 60 characters). H1: the same phrase in natural wording.\n3. One H2 section per supporting keyword${kws.length > 1 ? ` (${kws.slice(1, 6).join("; ")})` : ""}, each answering that search fully.\n4. ${str(main.kw_type) === "programmatic" || str(main.kw_type) === "location" ? "Give each city page its own content — local address, stock, prices, directions, reviews — never the same text with the city swapped." : "Add the proof a buyer needs: specifications, prices, comparisons, FAQs, original images with descriptive alt text."}\n5. Link to the page from its cluster hub and two related pages using the keyword as anchor; add it to the XML sitemap.\n6. Request indexing in Search Console and watch the keywords on the keyword board.`
        : `1. Keep ${page} as the single page for: ${kws.slice(0, 10).join(", ")}${list.some((p) => str(p.page_note)) ? " (other pages of the site also show for some of these — point them here with internal links or consolidate)" : ""}.\n2. Rewrite the title tag to lead with "${str(main.keyword)}"; make the H1 match the search wording.\n3. Add or expand a section for each keyword not yet covered: ${kws.slice(1, 6).join("; ") || str(main.keyword)}.\n4. Compare with the pages ranking above it${str(main.best_competitor) ? ` (start with ${str(main.best_competitor)})` : ""} and add what they answer that this page does not.\n5. Add three internal links to the page from high-traffic related pages with descriptive anchors.\n6. Re-check positions on the keyword board after four weeks.`,
      workstream: str(main.kw_type) === "location" || str(main.kw_type) === "programmatic" ? "local" : str(main.kw_type) === "ai" ? "ai" : "content", owner: create ? "writer" : "seo", page, cluster: str(main.cluster), keywords: kws.slice(0, 15),
      effort_hours: create ? 10 + Math.min(10, list.length * 2) : 4 + Math.min(8, list.length),
      impact: { metric: "organic clicks per month", value: Math.round(gain), basis: list.some((p) => p.basis === "assumed") ? "assumed" : "estimated" },
      priority: actions.length < 3 ? 1 : actions.length < 8 ? 2 : 3, journey_stage: str(main.intent) === "transactional" ? "decision" : str(main.intent) === "commercial" ? "consideration" : str(main.kw_type) === "location" ? "local action" : "awareness", evidence_ids: [eModel, ...ids],
    });
  }
  if (portfolio.length) {
    const eT = ev.add("computed", `tracked_keywords campaign=${c.id}`, `${trackedN} keywords tracked of a cap of ${c.tracked_keywords}: ${portfolio.length} from the portfolio, ${int(num(k.tracked_owned))} top owned keywords by clicks`);
    actions.push({
      id: next(), title: `Review the ${trackedN} tracked keywords before the campaign goes live`,
      detail: `The tracked list holds the ${portfolio.length} portfolio keywords first and then the brand's top owned keywords by clicks, ${trackedN} in all against the cap of ${c.tracked_keywords}. Rank checks through paid tools start only when the campaign is set live.`,
      how_to: `1. Open the Keyword board and scan the tracked list by cluster.\n2. Confirm each portfolio keyword's target page is the page the team wants to rank.\n3. Tell the SEO lead of any keyword that must be added (for example a new product name) — the list is rebuilt when this agent is re-run with the brief's seed or named keywords updated.\n4. Only then press "Go live" on the live dashboard, which starts daily rank checks.`,
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 3, evidence_ids: [eT],
    });
  }

  // ── 5. the model words the reasoning ──
  const tables = { period: { months: period.months.length, days: period.days }, mix, clusters: clusters.slice(0, 15), portfolio: portfolio.slice(0, 40).map((p) => ({ keyword: p.keyword, cluster: p.cluster, kw_type: p.kw_type, volume: p.volume, difficulty: p.difficulty, position: p.position, win_prob_top3: p.win_prob_top3, win_prob_top10: p.win_prob_top10, target_position: p.target_position, target_month: p.target_month, page_action: p.page_action, exp_clicks_gain: p.exp_clicks_gain })),
    totals, excluded: excluded.slice(0, 20), model: { status: modelStatus, top10: { accuracy: mTop10.accuracy, precision: mTop10.precision, recall: mTop10.recall, roc_auc: mTop10.roc_auc, n_test: mTop10.n_test, base_rate: mTop10.base_rate }, top3: { status: mTop3.status, accuracy: mTop3.accuracy, n_test: mTop3.n_test } } };
  const facts = factSet(tables);
  const j = portfolio.length ? await askJson(ctx, "You are writing the keyword-selection section of an SEO campaign strategy.",
    `Return {"summary": "4-6 sentences: what the portfolio is built to do for the objective inside this period and why this mix", "strategy": ["4-6 points on how the clusters and types work together, each naming a cluster or keyword type and its figure"], "risks": ["2-4 honest risks: thin model data, estimates, competition"]}. Probabilities are probabilities — never promise a ranking.`, tables) : null;
  const summaryLLM = j && grounded(str(j.summary, 1400), facts) ? str(j.summary, 1400) : "";
  const strategyLLM = j ? groundedList(j.strategy, facts, 6) : [];
  const risksLLM = j ? groundedList(j.risks, facts, 4) : [];
  const mode: "llm" | "rules" = j && (summaryLLM || strategyLLM.length) ? "llm" : "rules";

  const topMix = [...mix].sort((x, y) => (num(y.count) ?? 0) - (num(x.count) ?? 0));
  const summaryRules = portfolio.length
    ? `The portfolio holds ${portfolio.length} keywords in ${clusters.length} clusters, chosen from a universe of ${int(num(k.universe))} de-duplicated candidates for a ${period.months.length || "?"}-month period. The largest groups are ${topMix.slice(0, 3).map((m) => `${LABEL[str(m.kw_type)] ?? str(m.kw_type)} (${int(num(m.count))})`).join(", ")}. If each keyword reaches its target, weighted by its probability, the portfolio adds about ${int(num(totals.exp_clicks_gain))} clicks a month over the ${int(num(totals.clicks_now))} these keywords are estimated to bring now${num(totals.exp_conversions_gain) != null ? `, about ${num(totals.exp_conversions_gain)} more conversions a month at the measured rate` : ""}. ${int(num(totals.pages_to_improve))} existing pages are to be improved and ${int(num(totals.pages_to_create))} new pages created; no keyword is given to two pages.`
    : "No keyword portfolio could be built: there are no Search Console queries, no keyword-tool data and no seed keywords to start from.";
  const strategyRules = [
    ...clusters.slice(0, 4).map((x) => `"${str(x.cluster)}": ${int(num(x.keywords))} keywords → ${str(x.page_action)} ${(num(x.pages) ?? 1) > 1 ? `${int(num(x.pages))} pages` : pathOf(str(x.target_page))}; expected gain ${int(num(x.exp_clicks_gain))} clicks a month, average top-10 probability ${pc(num(x.avg_win_prob_top10), 0)}.`),
    ...strs(k.mix_notes, 3).map((s) => s[0].toUpperCase() + s.slice(1) + "."),
  ];
  const risksRules = [
    modelStatus === "ready" ? `The win-probability model was measured on ${int(num(mTop10.n_test))} unseen examples from the brand's own history (top-10 accuracy ${pc(num(mTop10.accuracy))} against ${pc(num(mTop10.baseline_accuracy))} for always guessing the commoner outcome); it has never seen keywords the brand does not rank for, so probabilities for those are extrapolations.` : "Win probabilities come from a stated rule, not a trained model — treat them as assumptions until enough ranking history accumulates.",
    "Search volumes and difficulty are third-party estimates and differ between tools; expected clicks inherit that uncertainty.",
    "Rankings depend on competitors and algorithm changes: every target is a probability, never a promise.",
  ];

  // ── 6. document ──
  const md: string[] = [`# Keyword selection — ${c.brand}`, "", summaryLLM || summaryRules, ""];
  if (!portfolio.length) {
    md.push("## What is missing", bullets(gaps), "",
      "## What this agent needs", bullets([
        "Search Console connected on the Connect page: the brand's own queries, their positions and the pages that rank are the base of the universe, of striking-distance selection and of the page mapping.",
        "Seed keywords in the brief: with a DataForSEO or Ahrefs key they are expanded into keyword ideas with volume, difficulty, intent and results-page features.",
        "The competitive-intelligence agent's rankings, for the keywords competitors rank for and the brand does not.",
      ]), "",
      "## What it will produce",
      "The candidate universe is de-duplicated and clustered with the same cluster names the past-performance analysis uses. Every keyword is scored in code on demand, difficulty, the competitors already in the top ten, the brand's current position, the probability of reaching the top three and the top ten inside the campaign period, and the clicks and conversions expected if it is won. The selection then fills a mix across the ten keyword types — category-level, secondary, long tail, AI-based, location, citation, meta-level, programmatic, brand and defensive, and striking distance — with the share of each justified against the objective and the length of the period: short periods lean on striking-distance, long-tail and location terms, longer ones can carry category terms. Each selected keyword is mapped to one existing page to improve or one new page to create, and the tracked list is filled up to the cap.", "",
      `## Tracking`, `Nothing is tracked yet (cap ${int(c.tracked_keywords)} keywords for this brand).`, "",
      "## Win-probability model", `Status: ${modelStatus.replace("_", " ")}. ${str(model.need, 500)} Until it can be trained on the brand's own ranking history and tested on a later, unseen period, probabilities come from this rule, labelled assumed: ${str(model.fallback, 600)}.`, "");
  } else {
    md.push(`> Volumes and difficulty are third-party estimates${c.is_demo ? " (synthetic for this demo brand)" : ""}; positions and clicks are the brand's own Search Console data. Win probability is for reaching the target inside the ${period.days ?? horizon}-day period — a probability, not a promise.`, "",
      "## The mix, by keyword type", mdTable(["Type", "Keywords", "Share", "Planned", "Exp. gain (clicks/mo)", "Why"], KEYWORD_TYPES.map((t) => {
        const m = mix.find((x) => x.kw_type === t.key) ?? {};
        return [t.label, int(num(m.count) ?? 0), pc(num(m.share), 1), pc(num(m.planned_share), 1), int(num(m.exp_clicks_gain)), str(m.why, 220)];
      })),
      "## Clusters and their pages", mdTable(["Cluster", "Keywords", "Target page", "Action", "Exp. gain", "Avg. top-10 prob."], clusters.slice(0, 12).map((x) => [str(x.cluster), int(num(x.keywords)), (num(x.pages) ?? 1) > 1 ? `${int(num(x.pages))} pages, e.g. ${pathOf(str(x.target_page))}` : pathOf(str(x.target_page)), str(x.page_action), int(num(x.exp_clicks_gain)), pc(num(x.avg_win_prob_top10), 0)])),
      "## Target keyword portfolio (top by expected gain)", mdTable(["Keyword", "Type", "Volume", "KD", "Now", "P(top 3)", "P(top 10)", "Target", "By", "Page", "Exp. clicks"],
        portfolio.slice(0, 18).map((p) => [str(p.keyword), LABEL[str(p.kw_type)] ?? str(p.kw_type), int(num(p.volume)), int(num(p.difficulty)), pos(num(p.position)), pc(num(p.win_prob_top3), 0), pc(num(p.win_prob_top10), 0), num(p.target_position), str(p.target_month), `${str(p.page_action)} ${pathOf(str(p.target_page))}`, int(num(p.exp_clicks))])),
      `The full portfolio of ${portfolio.length} keywords is in the keyword-portfolio download and on the Keyword board.`, "",
      "## How it works together", bullets(strategyLLM.length >= 3 ? strategyLLM : strategyRules), "",
      "## Win-probability model", modelStatus === "ready"
        ? `Trained on ${int(num(model.history_days))} days of the brand's own ranking history across ${int(num(model.keywords))} keywords (${str(model.algo)}), then tested on later start dates it never saw — the same keywords, later in time. It reflects how keywords moved under past effort, so it is the baseline chance without the campaign's extra work.${c.is_demo ? " The demo brand's history is synthetic and deterministic, so the scores below are far higher than a real brand's will be." : ""}${str(mTop10.caution) ? ` Caution: ${str(mTop10.caution, 400)}.` : ""}\n\n` +
          mdTable(["Target", "Status", "Accuracy", "Precision", "Recall", "AUC", "Unseen examples", "Always-guess baseline"], [["Top 10", mTop10], ["Top 3", mTop3]].map(([t, m]) => { const r = m as Rec; return [t as string, str(r.status).replace("_", " "), pc(num(r.accuracy)), pc(num(r.precision)), pc(num(r.recall)), num(r.roc_auc)?.toFixed(3) ?? "—", int(num(r.n_test)), pc(num(r.baseline_accuracy))]; }))
        : `**Not trained — ${str(model.need, 500)}** Probabilities in this report come from a stated rule and are labelled assumed: ${str(model.fallback, 500)}.`,
      modelStatus === "ready" && (str(mTop3.status) !== "ready" || str(mTop10.status) !== "ready") ? `Where a target shows "insufficient data", that probability falls back to the stated rule (assumed): ${str(mTop3.status) !== "ready" ? str(mTop3.need, 300) : str(mTop10.need, 300)}` : "", "",
      "## Relevance to the brand", `Every keyword here names ${c.brand}, its category or one of its product lines${strs(rec(k.relevance).anchors, 8).length ? ` (${strs(rec(k.relevance).anchors, 8).join(", ")})` : ""}. ${int(num(k.off_topic) ?? 0)} candidate keywords were left out because they have no direct link to the brand — search volume is not a reason to keep a keyword${gateAll.model ? "; the model judge also read the list and removed look-alikes" : ""}.`, "",
      "## Deliberately left out", excluded.length ? bullets(excluded.slice(0, 8).map((e) => `**${str(e.keyword)}** — ${str(e.why, 220)}`)) + `\n\n${int(num(k.excluded_total))} keywords were left out in all.` : "Nothing was left out.", "",
      "## Tracking", `${trackedN} keywords are now tracked of the cap of ${int(c.tracked_keywords)}: the ${portfolio.length} portfolio keywords first, then ${int(num(k.tracked_owned))} of the brand's top owned keywords by clicks. ${int(seeded)} daily positions were seeded from Search Console.`, "",
      "## Risks", bullets(risksLLM.length >= 2 ? risksLLM : risksRules), "", "## What could not be read", bullets(gaps.length ? gaps : ["Nothing was missing."]), "");
  }
  let markdown = md.filter((l) => l !== "").join("\n\n").replace(/\n\n(\| )/g, "\n\n$1");
  markdown = fitWords(markdown, ["Deliberately left out", "Risks", "How it works together"]);

  const output = {
    has_data: portfolio.length > 0,
    portfolio, mix, clusters, excluded, tracked: trackedN, tracked_owned: num(k.tracked_owned) ?? 0, cap: c.tracked_keywords, universe: num(k.universe) ?? 0, candidates: num(k.candidates) ?? 0,
    totals, period_bucket: k.period_bucket ?? null, mix_notes: strs(k.mix_notes, 5), off_topic: num(k.off_topic) ?? 0, relevance: { ...rec(k.relevance), model_judge: gateAll.model },
    model: { status: modelStatus, metrics: rec(model.metrics), algo: model.algo ?? null, horizon_days: model.horizon_days ?? horizon, history_days: model.history_days ?? null, need: model.need ?? null, validation: model.validation ?? null, fallback: model.fallback ?? null, hold_rates: model.hold_rates ?? null,
      basis: modelStatus === "ready" ? "estimated" : "assumed" },
    ctr_basis: k.ctr_basis ?? "assumed", rank_history_seeded: seeded, summary: summaryLLM || summaryRules,
    actions, evidence: ev.list, coverage: { sources, gaps },
  };
  // deep runs carry up to 250 keywords: slim the tail rows before dropping anything a downstream agent reads
  const slim = (from: number) => (o: typeof output) => { for (const p of o.portfolio.slice(from)) { delete p.sources; delete p.volume_by_source; delete p.features; delete p.demand_basis; delete p.page_note; delete p.score; } };
  fitBytes(output, [(o) => { o.excluded = o.excluded.slice(0, 60); }, slim(100), slim(40), (o) => { o.excluded = o.excluded.slice(0, 20); }, slim(0)]);
  return { output, markdown, mode };
}
