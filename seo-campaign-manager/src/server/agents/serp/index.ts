import type { Action, AgentCtx, AgentResult } from "../types";
import { tx } from "../../db";
import { brandDomain } from "../../campaigns";
import { dfs } from "../../providers";
import { allowance } from "../../providers/budget";
import { bullets, idGen, mdTable } from "../shared";
import { askJson, evidenceBook, factSet, grounded, groundedList, int, num, pathOf, pc, pos, rec, recs, str, strs, fitWords, type Rec } from "../../keywords/agentkit";
import { ctrCurveFrom } from "../../keywords/board";
import { hostOf, insertSerpRows, providerGate, type SerpRow } from "../../keywords/store";

/**
 * Agent 15 — SERP features and search intent.
 *
 *   read     the stored results page of every target keyword (serp_rows; DataForSEO live results for a real brand,
 *            capped by depth and cached)
 *   compute  python/scm/serp: features present, who holds them, the page type the engine rewards, the click
 *            opportunity left after features (measured from the brand's own click-through where it has enough
 *            impressions, otherwise stated assumed weights), and the features the brand can win and how
 */

type DfsItem = { type?: string; rank_group?: number; rank_absolute?: number; domain?: string; url?: string; title?: string; references?: { domain?: string; url?: string }[]; items?: { domain?: string; url?: string; title?: string; references?: { domain?: string; url?: string }[] }[] };
const KIND: Record<string, string> = { organic: "organic", ai_overview: "ai_overview", featured_snippet: "featured_snippet", people_also_ask: "people_also_ask", local_pack: "local_pack", video: "video", images: "images", shopping: "shopping", popular_products: "shopping", top_stories: "news", knowledge_graph: "knowledge_panel" };
const FEATURE_LABEL: Record<string, string> = { ai_overview: "AI overview", featured_snippet: "Featured snippet", people_also_ask: "People also ask", local_pack: "Local pack", shopping: "Shopping", images: "Images", video: "Video", news: "News", knowledge_panel: "Knowledge panel", sitelinks: "Sitelinks", reviews: "Reviews" };
const FEATURE_OWNER: Record<string, Action["owner"]> = { video: "designer", images: "designer", local_pack: "seo", knowledge_panel: "developer", shopping: "developer" };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const brand = brandDomain(c);
  const geo = ctx.geo.primary;
  const sources: string[] = [], gaps: string[] = [];
  const gate = providerGate(ctx.log, gaps);

  // ── target keywords: the portfolio; failing that, the tracked list ──
  let targets = recs(rec(ctx.prior.keywords?.output).portfolio).map((p) => ({ keyword: str(p.keyword).toLowerCase(), cluster: str(p.cluster), kw_type: str(p.kw_type), intent: str(p.intent), volume: num(p.volume), position: num(p.position), target_position: num(p.target_position), target_page: str(p.target_page), page_action: str(p.page_action) })).filter((t) => t.keyword);
  if (!targets.length) {
    const tk = await tx([ctx.tenantId], (q) => q.q<{ keyword: string; cluster: string; kw_type: string; target_url: string; target_position: number | null }>(`select keyword, cluster, kw_type, target_url, target_position from tracked_keywords where campaign_id = $1 order by priority, id limit 150`, [c.id]));
    targets = tk.map((t) => ({ keyword: t.keyword, cluster: t.cluster, kw_type: t.kw_type, intent: "", volume: null, position: null, target_position: t.target_position, target_page: t.target_url, page_action: t.target_url ? "improve" : "" }));
    gaps.push(tk.length ? "The keyword-selection agent's portfolio was not available; the tracked keywords are used as targets instead." : "There are no target keywords yet — the keyword-selection agent has not produced a portfolio and nothing is tracked.");
  }
  const cap = c.depth === "deep" ? 150 : 60;

  // ── results pages ──
  if (c.is_demo) {
    ctx.log("Demo brand: results pages come from the synthetic demo world — no paid tool is called.");
    sources.push("synthetic results pages (serp_rows, source demo)");
  } else if (targets.length) {
    const have = new Set((await tx([ctx.tenantId], (q) => q.q<{ keyword: string }>(`select distinct keyword from serp_rows where campaign_id = $1 and source = 'dataforseo' and fetched_at > now() - interval '7 days'`, [c.id]))).map((r) => r.keyword));
    let todo = targets.filter((t) => !have.has(t.keyword)).slice(0, cap);
    const al = allowance();
    if (al) {
      const fit = Math.floor((al.left * 0.97) / 0.004); // one results page to depth 20 is about $0.004
      if (fit < todo.length) {
        gaps.push(`To stay inside the DataForSEO limit for one run (${"$" + al.budget.toFixed(2)}), results pages were read for ${fit} of ${todo.length} target keywords; the rest are read on the next run (stored pages are reused).`);
        todo = todo.slice(0, fit);
      }
    }
    ctx.log(`Depth ${c.depth}: results pages for up to ${cap} target keywords (${have.size} already stored this week, ${todo.length} to fetch).`);
    if (targets.length > cap) gaps.push(`Results pages are read for the ${cap} highest-scoring target keywords at ${c.depth} depth; ${targets.length - cap} are left for a deep run.`);
    const rows: SerpRow[] = [];
    let fetched = 0;
    for (const t of todo) {
      const r = await gate("results pages for the target keywords", () => dfs<{ items?: DfsItem[] }>(ctx.tenantId, "/v3/serp/google/organic/live/advanced", { keyword: t.keyword, location_code: geo.dfs_location_code, language_code: geo.language_code, device: "mobile", depth: 20 }));
      if (!r) break;
      fetched++;
      for (const it of r.result?.[0]?.items ?? []) {
        const kind = KIND[it.type ?? ""];
        if (!kind) continue;
        const base = { keyword: t.keyword, geo: geo.code, device: "mobile", kind, source: "dataforseo" };
        if (kind === "organic") rows.push({ ...base, rank: it.rank_group ?? null, domain: hostOf(it.url ?? it.domain ?? ""), url: it.url ?? "", title: it.title ?? "" });
        else {
          const refs = kind === "ai_overview" ? [...(it.references ?? []), ...(it.items ?? []).flatMap((x) => x.references ?? [])] : kind === "featured_snippet" || kind === "knowledge_panel" ? [{ domain: it.domain, url: it.url }] : (it.items ?? []).map((x) => ({ domain: x.domain, url: x.url }));
          const list = refs.filter((x) => x.domain || x.url).slice(0, 8);
          if (!list.length) rows.push({ ...base, rank: 1, domain: "", url: "", title: "" });
          list.forEach((x, i) => rows.push({ ...base, rank: i + 1, domain: hostOf(x.url ?? x.domain ?? ""), url: x.url ?? "", title: "" }));
        }
      }
      if (fetched % 20 === 0) ctx.log(`results pages read: ${fetched}/${todo.length}`);
    }
    if (rows.length) {
      const kws = [...new Set(rows.map((r) => r.keyword))];
      await tx([ctx.tenantId], (q) => q.q(`delete from serp_rows where campaign_id = $1 and source = 'dataforseo' and keyword = any($2::text[])`, [c.id, kws]));
      await insertSerpRows(ctx.tenantId, c.id, rows);
      sources.push(`live results pages for ${kws.length} keywords from DataForSEO (mobile, ${geo.name})`);
    }
  }

  const names = targets.map((t) => t.keyword);
  const [serpCsv, ctxRows] = await Promise.all([
    ctx.csv(`select keyword, kind, rank, domain, url from serp_rows where campaign_id = $1 ${c.is_demo ? "" : "and source <> 'demo'"} and keyword = any($2::text[])`, [c.id, names]),
    tx([ctx.tenantId], async (q) => ({
      gsc: await q.q<{ k: string; clicks: number; impressions: number; position: number }>(
        `select query k, sum(clicks)::float clicks, sum(impressions)::float impressions, (sum(position * greatest(impressions,1)) / sum(greatest(impressions,1)))::float "position"
           from gsc_rows where tenant_id = $1 and search_type = 'web' and query = any($2::text[]) and date > coalesce((select max(date) from gsc_rows where tenant_id = $1 and search_type = 'web'), current_date) - 90 group by 1`, [ctx.tenantId, names]),
      feats: await q.q<{ keyword: string; serp_features: string[] | null }>(`select distinct on (keyword) keyword, serp_features from kw_metrics where tenant_id = $1 and keyword = any($2::text[]) and serp_features is not null ${c.is_demo ? "" : "and source <> 'demo'"} order by keyword, fetched_at desc`, [ctx.tenantId, names]),
    })),
  ]);
  if (ctxRows.gsc.length) sources.push("the brand's own click-through by keyword, last 90 days (Search Console)");
  const curve = ctrCurveFrom(ctx.prior);
  const s = await ctx.py<Rec>("serp_features", {
    path: serpCsv.path, keywords: targets, brand_domain: brand, brand_terms: c.brand_terms, ctr_curve: curve, ecommerce: (c.scope ?? []).includes("ecommerce"),
    gsc: Object.fromEntries(ctxRows.gsc.map((g) => [g.k, { clicks: g.clicks, impressions: g.impressions, position: g.position }])),
    metric_features: Object.fromEntries(ctxRows.feats.map((f) => [f.keyword, f.serp_features ?? []])),
  }, 120_000);
  const keywords = recs(s.keywords), counts = recs(s.feature_counts), winnable = recs(s.winnable), totals = rec(s.totals);
  const measured = num(s.measured) ?? 0;
  if (targets.length && !measured) gaps.push(c.is_demo ? "No results pages are stored for the target keywords." : "No results page could be read for any target keyword (no DataForSEO access): features, the rewarded page type and winnable features are not measured, and none are assumed. Click opportunity is shown only where the brand's own Search Console click-through measures it.");
  else if (measured < keywords.length) gaps.push(`Results pages are stored for ${measured} of ${keywords.length} target keywords; the rest show "not measured".`);
  if (str(s.ctr_basis) !== "observed") gaps.push("The brand's own click-through curve was not available; click opportunity leans on the default curve (assumed).");
  const assumedN = keywords.filter((k) => k.basis === "assumed" && k.click_opportunity != null).length;
  if (assumedN) gaps.push(`For ${assumedN} keywords the brand is not on the first page (or has too few impressions) to measure click-through, so click opportunity uses stated assumed feature weights.`);

  // ── actions ──
  const ev = evidenceBook("S");
  const next = idGen("S");
  const actions: Action[] = [];
  const byFeature = new Map<string, Rec[]>();
  for (const w of winnable) (byFeature.get(str(w.feature)) ?? byFeature.set(str(w.feature), []).get(str(w.feature))!).push(w);
  for (const [feature, list] of [...byFeature.entries()].sort((x, y) => y[1].reduce((a, r) => a + (num(r.volume) ?? 0), 0) - x[1].reduce((a, r) => a + (num(r.volume) ?? 0), 0)).slice(0, 7)) {
    const vol = list.reduce((a, r) => a + (num(r.volume) ?? 0), 0);
    const ids = list.slice(0, 5).map((w) => ev.add("serp", `serp_rows keyword="${str(w.keyword)}" kind=${feature}`, `${FEATURE_LABEL[feature] ?? feature} is on the results page and ${c.brand} does not hold it; ${c.brand} ${num(w.position) != null ? `at position ${pos(num(w.position))}` : "not ranking"}`));
    const pages = [...new Set(list.map((w) => str(w.target_page)).filter(Boolean))];
    actions.push({
      id: next(), title: `Win the ${FEATURE_LABEL[feature] ?? feature} on ${list.length} target keyword${list.length === 1 ? "" : "s"}`,
      detail: `${list.length} target keyword${list.length === 1 ? "" : "s"}${vol ? ` (${int(vol)} estimated monthly searches)` : ""} show a ${FEATURE_LABEL[feature] ?? feature} that ${c.brand} does not hold: ${list.slice(0, 6).map((w) => `${str(w.keyword)}${num(w.position) != null ? ` (position ${pos(num(w.position))})` : ""}`).join(", ")}.`,
      how_to: `1. ${str(list[0].how)}\n2. Apply it on ${pages.length ? pages.slice(0, 6).map(pathOf).join(", ") : "the target page of each keyword"} — one page per keyword, as mapped in the keyword portfolio.\n3. Keywords, in order of search volume: ${list.slice(0, 10).map((w) => str(w.keyword)).join("; ")}.\n4. Validate any markup with the Rich Results Test before release.\n5. Re-run this agent after four weeks to see whether ${c.brand} now appears in the feature.`,
      workstream: feature === "local_pack" ? "local" : feature === "ai_overview" ? "ai" : feature === "knowledge_panel" || feature === "shopping" ? "technical" : "content", owner: FEATURE_OWNER[feature] ?? "writer", page: pages[0], keywords: list.slice(0, 15).map((w) => str(w.keyword)),
      effort_hours: Math.min(30, 3 + list.length * 1.5), impact: { metric: "estimated monthly searches whose results page carries this feature", value: vol || null, basis: "estimated" }, priority: actions.length < 2 ? 2 : 3, evidence_ids: ids,
    });
  }
  const mism = keywords.filter((k) => k.mismatch === true);
  for (const m of mism.slice(0, 3)) {
    const id = ev.add("serp", `serp_rows keyword="${str(m.keyword)}" kind=organic rank<=5`, `${pc(num(m.page_type_share), 0)} of the top five results are ${str(m.page_type)} pages; ${c.brand}'s target page is a ${str(m.brand_page_type)} page`);
    const t = targets.find((x) => x.keyword === m.keyword);
    actions.push({
      id: next(), title: `Serve "${str(m.keyword)}" with a ${str(m.page_type)} page, the format the results reward`,
      detail: `${pc(num(m.page_type_share), 0)} of the top five results for "${str(m.keyword)}" are ${str(m.page_type)} pages, while the page mapped to it (${pathOf(t?.target_page ?? "")}) is a ${str(m.brand_page_type)} page.`,
      how_to: `1. Open the top three results for "${str(m.keyword)}" and note the format they share (${str(m.page_type)}).\n2. Either re-shape ${pathOf(t?.target_page ?? "")} into that format, or create a ${str(m.page_type)} page and re-map the keyword to it in the portfolio (one page per keyword).\n3. Link the old and new pages to each other so neither competes.\n4. Re-check the position after four weeks.`,
      workstream: "content", owner: "seo", page: t?.target_page || undefined, cluster: str(m.cluster), keywords: [str(m.keyword)], effort_hours: 8, impact: { metric: "position", value: null, basis: "assumed" }, priority: 3, evidence_ids: [id],
    });
  }

  // ── wording ──
  const tables = { targets: keywords.length, measured, feature_counts: counts, totals, winnable: winnable.slice(0, 25).map((w) => ({ keyword: w.keyword, feature: w.feature, position: w.position, volume: w.volume })),
    lowest_click_opportunity: [...keywords].filter((k) => k.click_opportunity != null).sort((x, y) => (num(x.click_opportunity) ?? 1) - (num(y.click_opportunity) ?? 1)).slice(0, 12).map((k) => ({ keyword: k.keyword, features: k.features, click_opportunity: k.click_opportunity, basis: k.basis, position: k.position })), mismatches: mism.slice(0, 8).map((m) => ({ keyword: m.keyword, rewarded: m.page_type, brand_page: m.brand_page_type })) };
  const facts = factSet(tables);
  const j = measured ? await askJson(ctx, "You are writing the SERP-features and search-intent section of an SEO campaign strategy.",
    `Return {"summary": "4-5 sentences on what the target results pages look like and what that means for clicks", "adjustments": ["4-6 specific adjustments to the keyword portfolio or the content briefs, each naming a keyword or feature and its figure"]}. Click opportunity marked assumed is an assumption — say so.`, tables) : null;
  const summaryLLM = j && grounded(str(j.summary, 1200), facts) ? str(j.summary, 1200) : "";
  const adjLLM = j ? groundedList(j.adjustments, facts, 6) : [];
  const mode: "llm" | "rules" = j && (summaryLLM || adjLLM.length) ? "llm" : "rules";
  const aio = num(totals.ai_overview_keywords) ?? 0, aioCited = num(totals.ai_overview_brand_cited) ?? 0;
  const plain = num(totals.est_clicks_plain), after = num(totals.est_clicks_after_features);
  const summaryRules = measured
    ? `Results pages were read for ${measured} of ${keywords.length} target keywords. ${counts.slice(0, 4).map((f) => `${FEATURE_LABEL[str(f.feature)] ?? str(f.feature)} appears on ${int(num(f.keywords))} (${pc(num(f.share), 0)})`).join("; ")}. ${aio ? `An AI overview shows on ${aio} target keywords and cites ${c.brand} on ${aioCited}. ` : ""}${plain != null && after != null ? `If every target were reached, the plain position-based estimate is ${int(plain)} clicks a month; after features it is ${int(after)} — ${plain ? pc(after / plain, 0) : "—"} of it. ` : ""}${winnable.length ? `${int(num(s.winnable_total))} feature openings are within reach.` : "No feature is within reach from the brand's current positions."}`
    : "No results page is stored for the target keywords, so features, rewarded page types and winnable features are not measured.";
  const adjRules = [
    ...[...keywords].filter((k) => k.click_opportunity != null && (num(k.click_opportunity) ?? 1) < 0.75).sort((x, y) => (num(y.volume) ?? 0) - (num(x.volume) ?? 0)).slice(0, 3).map((k) => `"${str(k.keyword)}": only ${pc(num(k.click_opportunity), 0)} of the usual clicks remain (${str(k.basis)}) because of ${strs(k.features, 3).map((f) => FEATURE_LABEL[f] ?? f).join(", ") || "the results layout"} — count its expected clicks at that rate and aim for the feature, not only the blue link.`),
    ...mism.slice(0, 2).map((m) => `"${str(m.keyword)}": the results reward ${str(m.page_type)} pages; re-map it from the ${str(m.brand_page_type)} page or re-shape that page.`),
    ...(aio ? [`${aio} target keywords carry an AI overview (${c.brand} cited on ${aioCited}); their content briefs need a short sourced answer block at the top.`] : []),
    ...(byFeature.get("local_pack")?.length ? [`${byFeature.get("local_pack")!.length} target keywords show a local pack ${c.brand} is not in — these belong with the location pages and the Business Profile work, not with articles.`] : []),
  ];

  const md: string[] = [`# SERP features and search intent — ${c.brand}`, "", summaryLLM || summaryRules, ""];
  if (!measured) {
    md.push("## What is missing", bullets(gaps), "",
      "## What this agent needs", bullets([
        "A DataForSEO key on the Connect page: the agent then reads the live mobile results page for each target keyword in the campaign's primary market and stores it, once per brand and keyword per week.",
        "A keyword portfolio from the keyword-selection agent, so that the results pages read are the ones the campaign is trying to win.",
      ]), "",
      "## What it will produce",
      "For every target keyword: the features present on the results page — AI overview, featured snippet, people also ask, local pack, shopping, images, video, news, knowledge panel, sitelinks and reviews — and whether the brand holds each of them; the search intent and the page type the engine rewards, read from the top five organic results; the click opportunity left once the features have taken their share; and the features the brand can win from its current position, with the format, schema or media needed for each.", "",
      "## Click opportunity without results pages",
      keywords.some((k) => k.click_opportunity != null)
        ? `Where ${c.brand} ranks on the first page for a target keyword with enough Search Console impressions, its real click-through at its position is compared with the click-through curve, which measures how much of the usual click share the results page leaves:` + "\n\n" +
          mdTable(["Keyword", "Position", "Click opportunity", "Basis"], keywords.filter((k) => k.click_opportunity != null).slice(0, 12).map((k) => [str(k.keyword), pos(num(k.position)), pc(num(k.click_opportunity), 0), str(k.basis)]))
        : "No target keyword has enough Search Console impressions to measure click-through either, so no click opportunity is shown.", "",
      "## Target keywords awaiting their results pages", keywords.length
        ? mdTable(["Keyword", "Type", "Intent (from the wording)", "Position", "Features"], keywords.slice(0, 15).map((k) => [str(k.keyword), str(k.kw_type).replace("_", " ") || "—", str(k.intent), pos(num(k.position)), "not measured"])) + (keywords.length > 15 ? `\n${keywords.length - 15} more target keywords are in the structured output.` : "")
        : "There are no target keywords yet.", "",
      "## Why nothing is assumed here",
      "Which features appear on a results page changes by keyword, device, location and week. Guessing them from the wording of a keyword would put invented rows into the feature map, the content briefs and the forecast. Until the pages are read, each target keyword is listed with its features marked \"not measured\".", "");
  } else {
    md.push(`> Features are read from stored results pages${c.is_demo ? " (synthetic for this demo brand)" : " (DataForSEO, mobile)"}. Click opportunity is the share of the usual click-through left after features: measured from the brand's own Search Console click-through where it ranks on the first page with enough impressions, otherwise built from stated assumed weights and labelled assumed.`, "",
      "## Features on the target results pages", mdTable(["Feature", "Target keywords", "Share"], counts.map((f) => [FEATURE_LABEL[str(f.feature)] ?? str(f.feature), int(num(f.keywords)), pc(num(f.share), 0)])),
      "## Feature opportunity map (largest keywords)", mdTable(["Keyword", "Intent", "Rewarded page", "Features", "Brand holds", "Pos.", "Click opp.", "Basis"],
        [...keywords].sort((x, y) => (num(y.volume) ?? 0) - (num(x.volume) ?? 0)).slice(0, 16).map((k) => [str(k.keyword), str(k.intent), str(k.page_type) || "—", strs(k.features, 6).map((f) => FEATURE_LABEL[f] ?? f).join(", ") || "none", strs(k.brand_holds, 4).map((f) => FEATURE_LABEL[f] ?? f).join(", ") || "—", pos(num(k.position)), pc(num(k.click_opportunity), 0), str(k.basis)])),
      "## Features the brand can win", winnable.length ? mdTable(["Keyword", "Feature", "Brand pos.", "How"], winnable.slice(0, 10).map((w) => [str(w.keyword), FEATURE_LABEL[str(w.feature)] ?? str(w.feature), pos(num(w.position)), str(w.how, 170)])) : "None from the brand's current positions: snippets and AI overviews draw on pages already on the first page.",
      mism.length ? "## Intent mismatches\n" + mdTable(["Keyword", "Results reward", "Share of top 5", "Brand's mapped page"], mism.slice(0, 8).map((m) => [str(m.keyword), str(m.page_type), pc(num(m.page_type_share), 0), str(m.brand_page_type)])) : "",
      "## Adjustments to the portfolio and the briefs", bullets(adjLLM.length >= 3 ? adjLLM : adjRules.length ? adjRules : ["No adjustment follows from the results pages read."]), "",
      "## Recommended actions", actions.length ? bullets(actions.map((a) => `**${a.title}** — ${a.detail}`)) : "No action follows.", "",
      "## Assumed weights used where click-through could not be measured", `Share of organic clicks taken by a feature the brand does not hold: ${Object.entries(rec(s.assumed_feature_loss)).map(([f, v]) => `${FEATURE_LABEL[f] ?? f} ${pc(num(v), 0)}`).join(", ")}. These are planning assumptions, not measurements.`, "",
      "## What could not be read", bullets(gaps.length ? gaps : ["Nothing was missing."]), "");
  }
  const markdown = fitWords(md.join("\n"), ["Recommended actions", "Intent mismatches", "Assumed weights"]);

  const output = {
    has_data: measured > 0,
    keywords, feature_counts: counts, winnable, winnable_total: num(s.winnable_total) ?? winnable.length, measured, targets: keywords.length, totals,
    assumed_feature_loss: s.assumed_feature_loss ?? {}, ctr_basis: s.ctr_basis ?? "assumed", mismatches: mism.map((m) => ({ keyword: m.keyword, rewarded: m.page_type, brand_page_type: m.brand_page_type, share: m.page_type_share })),
    adjustments: adjLLM.length >= 3 ? adjLLM : adjRules, feature_labels: FEATURE_LABEL,
    actions, evidence: ev.list, coverage: { sources, gaps },
  };
  return { output, markdown, mode };
}
