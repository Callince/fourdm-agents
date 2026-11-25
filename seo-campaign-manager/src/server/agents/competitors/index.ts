import type { Action, AgentCtx, AgentResult } from "../types";
import { tx } from "../../db";
import { brandDomain, competitorDomains } from "../../campaigns";
import { ahrefs, dfs, ProviderUnavailable } from "../../providers";
import { allowance } from "../../providers/budget";
import { bullets, idGen, mdTable } from "../shared";
import { askJson, evidenceBook, factSet, grounded, groundedList, int, num, pathOf, pc, rec, recs, str, strs, fitWords, type Rec } from "../../keywords/agentkit";
import { ctrCurveFrom, seedsFrom } from "../../keywords/board";
import { hostOf, insertDomainKeywords, providerGate, type DomainKwRow } from "../../keywords/store";
import { judgeKeywords, purgeRankings } from "../../relevance";

/**
 * Agent 4 — Competitive intelligence.
 *
 *   pull     ranked keywords, top pages and traffic history for the brand and each competitor (DataForSEO, then
 *            Ahrefs) → domain_keywords; only the competitors named in the brief are read — no site is ever added to that list
 *   compute  python/scm/competitors (pandas): share of voice = Σ volume × CTR(position) per domain ÷ the total over
 *            the category keyword universe — overall, per cluster, brand vs non-brand, by location, monthly trend;
 *            clusters and keywords owned; each competitor's gaps; the brand's gaps; what worked
 *   write    the model words the meaning; every figure is the computed one
 *
 * Competitor traffic and share of voice are third-party ESTIMATES, never first-party data — labelled everywhere.
 */

type DfsRanked = { keyword_data?: { keyword?: string; keyword_info?: { search_volume?: number | null } }; ranked_serp_element?: { serp_item?: { rank_group?: number; url?: string; etv?: number | null } } };
type DfsCompetitor = { domain?: string; intersections?: number; avg_position?: number };
type DfsHist = { year?: number; month?: number; metrics?: { organic?: { etv?: number | null } } };
type AhrefsKw = { keyword?: string; best_position?: number | null; volume?: number | null; best_position_url?: string | null; sum_traffic?: number | null };
const AGGREGATORS = /(^|\.)(google|youtube|facebook|instagram|wikipedia|amazon|flipkart|quora|reddit|linkedin|twitter|x|pinterest|justdial|indiamart)\.[a-z.]+$/;

async function pullDomain(ctx: AgentCtx, gate: ReturnType<typeof providerGate>, domain: string, isBrand: boolean, limit: number, anchors: string[] = []): Promise<DomainKwRow[]> {
  const geo = ctx.geo.primary;
  const base = { target: domain, location_code: geo.dfs_location_code, language_code: geo.language_code, limit, order_by: ["keyword_data.keyword_info.search_volume,desc"] };
  const rank = ["ranked_serp_element.serp_item.rank_group", "<=", 50];
  let d: { result?: { items?: DfsRanked[] }[] } | null = null;
  let filtered = false;
  // A competitor can rank for thousands of keywords outside the brand's category. Ask only for the ones that name the
  // category or a product line, so the rows pulled (and paid for) are the relevant ones — not its largest keywords.
  const terms = isBrand ? [] : anchors.filter((t) => /^[a-z0-9]{3,}$/.test(t)).slice(0, 6);
  if (terms.length) {
    const like = terms.map((t) => ["keyword_data.keyword", "like", `%${t}%`]);
    const topic = like.length === 1 ? like[0] : like.flatMap((f, i) => (i ? ["or", f] : [f]));
    try {
      d = await dfs<{ items?: DfsRanked[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/ranked_keywords/live", { ...base, filters: [rank, "and", topic] });
      filtered = true;
    } catch (e) {
      if (e instanceof ProviderUnavailable && e.reason !== "error" && e.reason !== "rejected") { await gate(`ranked keywords for ${domain}`, () => Promise.reject(e)); return []; }
      ctx.log(`${domain}: the category filter was not accepted by the data tool (${(e as Error).message.slice(0, 120)}) — pulling its ranked keywords unfiltered; the relevance gate removes the rest.`);
    }
  }
  if (!filtered) d = await gate(`ranked keywords for ${domain}`, () => dfs<{ items?: DfsRanked[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/ranked_keywords/live", { ...base, filters: [rank] }));
  const rows: DomainKwRow[] = [];
  if (filtered && !(d?.result?.[0]?.items ?? []).length) { ctx.log(`${domain}: no ranked keyword names ${ctx.campaign.brand}'s category or product lines (${terms.join(", ")}).`); return rows; }
  for (const it of d?.result?.[0]?.items ?? []) {
    const keyword = it.keyword_data?.keyword, s = it.ranked_serp_element?.serp_item;
    if (!keyword || !s?.rank_group) continue;
    rows.push({ domain, is_brand: isBrand, keyword, position: s.rank_group, url: s.url ?? "", volume: it.keyword_data?.keyword_info?.search_volume ?? null, traffic_est: s.etv ?? null, cluster: "", source: "dataforseo" });
  }
  if (rows.length) return rows;
  const a = await gate(`organic keywords for ${domain}`, () => ahrefs<{ keywords?: AhrefsKw[] }>(ctx.tenantId, "/v3/site-explorer/organic-keywords", {
    target: domain, mode: "subdomains", country: geo.code.toLowerCase(), date: new Date().toISOString().slice(0, 10), select: "keyword,best_position,volume,best_position_url,sum_traffic", order_by: "sum_traffic:desc", limit,
  }));
  for (const it of a?.data?.keywords ?? []) {
    if (!it.keyword || !it.best_position) continue;
    rows.push({ domain, is_brand: isBrand, keyword: it.keyword, position: it.best_position, url: it.best_position_url ?? "", volume: it.volume ?? null, traffic_est: it.sum_traffic ?? null, cluster: "", source: "ahrefs" });
  }
  return rows;
}

async function trafficHistory(ctx: AgentCtx, gate: ReturnType<typeof providerGate>, domain: string): Promise<{ month: string; traffic: number }[]> {
  const geo = ctx.geo.primary;
  const d = await gate(`traffic history for ${domain}`, () => dfs<{ items?: DfsHist[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/historical_rank_overview/live", { target: domain, location_code: geo.dfs_location_code, language_code: geo.language_code }));
  const out = (d?.result?.[0]?.items ?? []).filter((x) => x.year && x.month && x.metrics?.organic?.etv != null).map((x) => ({ month: `${x.year}-${String(x.month).padStart(2, "0")}`, traffic: x.metrics!.organic!.etv as number }));
  if (out.length) return out;
  const from = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const a = await gate(`traffic history for ${domain}`, () => ahrefs<{ metrics?: { date?: string; org_traffic?: number | null }[] }>(ctx.tenantId, "/v3/site-explorer/metrics-history", { target: domain, mode: "subdomains", country: geo.code.toLowerCase(), date_from: from, history_grouping: "monthly", select: "date,org_traffic" }));
  return (a?.data?.metrics ?? []).filter((x) => x.date && x.org_traffic != null).map((x) => ({ month: String(x.date).slice(0, 7), traffic: x.org_traffic as number }));
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const brand = brandDomain(c);
  const listed = competitorDomains(c).filter((x) => x.domain);
  const unnamed = competitorDomains(c).filter((x) => !x.domain).map((x) => x.name);
  const sources: string[] = [], gaps: string[] = [];
  const gate = providerGate(ctx.log, gaps);
  const names: Record<string, string> = { [brand]: c.brand, ...Object.fromEntries(listed.map((x) => [x.domain, x.name])) };
  const history: Record<string, { month: string; traffic: number }[]> = {};
  if (unnamed.length) gaps.push(`No official website could be found and verified for ${unnamed.join(", ")}, so ${unnamed.length === 1 ? "it" : "they"} could not be measured. Type the website next to the name in the brief to include ${unnamed.length === 1 ? "it" : "them"}.`);

  // Rankings stored for a site that is not (or no longer) in the brief are removed before anything is read.
  await tx([ctx.tenantId], (q) => q.q(`delete from domain_keywords where campaign_id = $1 and domain <> all($2::text[])`, [c.id, [brand, ...listed.map((x) => x.domain)]]));

  // ── 1. pull ──
  if (c.is_demo) {
    const have = await tx([ctx.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from domain_keywords where campaign_id = $1`, [c.id]));
    if (!have?.n) {
      ctx.log("Demo brand: loading the synthetic rankings (derived from the demo world)…");
      await (await import("../../keywords/demo")).seedDemo(ctx.tenantId, c.id);
    }
    ctx.log("Demo brand: rankings for the brand and its competitors come from the synthetic demo world — no paid tool is called. The computation below is the real one.");
    sources.push("synthetic demo rankings for the brand and six domains, 12 monthly snapshots (domain_keywords, source demo)");
  } else {
    const perDomain = c.depth === "deep" ? 1000 : 300, maxComp = c.depth === "deep" ? 12 : 8;
    ctx.log(`Depth ${c.depth}: up to ${perDomain} ranked keywords per domain for the brand and the ${Math.min(listed.length, maxComp)} competitor${listed.length === 1 ? "" : "s"} named in the brief — no other site is added.`);
    // Rankings stored by an earlier run for a site that is not (or no longer) in the brief are removed, so it cannot reappear.
    
    const targets: { domain: string; isBrand: boolean }[] = [{ domain: brand, isBrand: true }, ...listed.slice(0, maxComp).map((x) => ({ domain: x.domain, isBrand: false }))];
    if (listed.length > maxComp) gaps.push(`${listed.length - maxComp} listed competitors were left out at ${c.depth} depth (cap ${maxComp}).`);
    // Competitors are exactly the ones the brief lists — nothing is added, however many keywords another site shares.
    const fresh: DomainKwRow[] = [];
    // Fit the pull inside this agent's share of the run's DataForSEO limit: each domain costs about $0.01 + $0.0001 per
    // keyword row, plus about $0.02 for its traffic history. Fewer rows per domain before fewer domains.
    let rowsEach = perDomain;
    const al = allowance();
    if (al) {
      const usd = (v: number) => "$" + v.toFixed(2);
      const n = targets.filter((t) => t.domain).length || 1;
      const fit = (doms: number) => Math.floor(((al.left * 0.95) / doms - 0.03) / 0.0001);
      let doms = n;
      while (doms > 1 && fit(doms) < 100) doms--;
      rowsEach = Math.max(50, Math.min(perDomain, fit(doms)));
      if (doms < n) {
        gaps.push(`To stay inside the DataForSEO limit for one run (${usd(al.budget)}), rankings were pulled for ${doms} of ${n} domains; the rest are left for a run with a higher limit.`);
        targets.length = doms;
      }
      if (rowsEach < perDomain) gaps.push(`To stay inside the DataForSEO limit for one run (${usd(al.budget)}), the top ${rowsEach} ranked keywords per domain were pulled instead of ${perDomain}.`);
      ctx.log(`DataForSEO limit: ${usd(al.left)} available to this agent → ${rowsEach} ranked keywords for each of ${targets.length} domains.`);
    }
    const anchors = (await judgeKeywords(ctx.tenantId, c, [])).anchors;
    if (anchors.length) ctx.log(`Competitor rankings are pulled for keywords that name the brand's category or product lines (${anchors.slice(0, 6).join(", ")}) — not each competitor's largest keywords.`);
    for (const t of targets) {
      if (!t.domain) continue;
      const rows = await pullDomain(ctx, gate, t.domain, t.isBrand, rowsEach, anchors);
      if (rows.length) {
        ctx.log(`${t.domain}: ${rows.length} ranked keywords (${rows[0].source})`);
        fresh.push(...rows);
        const h = await trafficHistory(ctx, gate, t.domain);
        if (h.length) history[t.domain] = h;
      }
    }
    if (fresh.length) {
      const doms = [...new Set(fresh.map((r) => r.domain))];
      await tx([ctx.tenantId], (q) => q.q(`delete from domain_keywords where campaign_id = $1 and domain = any($2::text[]) and source <> 'demo' and fetched_at::date = current_date`, [c.id, doms]));
      await insertDomainKeywords(ctx.tenantId, c.id, fresh);
      await tx([ctx.tenantId], (q) => q.q(`analyze domain_keywords`)).catch(() => {});
      sources.push(`ranked keywords for ${doms.length} domains from ${[...new Set(fresh.map((r) => r.source))].join(" and ")} (third-party estimates)`);
    }
  }

  // ── 1b. the relevance gate: rankings for keywords with no direct link to the brand are deleted before anything is computed ──
  const purged = await purgeRankings(ctx);
  if (purged) gaps.push(`${purged} ranked keywords of the brand and its competitors were left out of this analysis because they have no direct link to ${c.brand}'s category or product lines — search volume is not a reason to keep a keyword.`);

  // ── 2. compute ──
  const { path, rows: nRows } = await ctx.csv(
    `select distinct on (domain, keyword, to_char(fetched_at,'YYYY-MM')) domain, is_brand, keyword, position::float "position", url, volume::float volume, traffic_est::float traffic_est, cluster, source, to_char(fetched_at,'YYYY-MM') snap
       from domain_keywords where campaign_id = $1 ${c.is_demo ? "" : "and source <> 'demo'"} order by domain, keyword, to_char(fetched_at,'YYYY-MM'), fetched_at desc`, [c.id]);
  const curve = ctrCurveFrom(ctx.prior);
  if (!ctx.prior.past) gaps.push("The past-performance analysis has not finished, so the brand's own click-through curve and cluster names were not available: the default curve (assumed) is used.");
  const a = await ctx.py<Rec>("competitors_sov", { path, brand_domain: brand, brand_terms: c.brand_terms, competitors: listed, names, ctr_curve: curve, cities: ctx.geo.cities, seeds: seedsFrom(ctx.prior), traffic_history: history }, 240_000);
  const sov = rec(a.sov), gap = rec(a.keyword_gap), charts = rec(a.charts);
  const overall = recs(sov.overall), byCluster = recs(sov.by_cluster), ownership = recs(a.cluster_ownership), trend = recs(sov.trend), byLoc = recs(sov.by_location);
  const missing = recs(gap.missing), weak = recs(gap.weak), unique = recs(gap.unique), worked = recs(a.what_worked), owned = recs(a.keywords_owned);
  const hasData = a.has_data === true && overall.length > 0;
  const hasCompetitors = hasData && overall.some((x) => x.is_brand !== true);
  let competitors = recs(a.competitors);
  const brandRow = overall.find((x) => x.is_brand === true);
  const ctrBasis = str(sov.ctr_basis) || "assumed";
  if (!nRows) gaps.push(c.is_demo ? "No ranking rows are stored." : "No ranked-keyword data could be pulled for the brand or its competitors (no DataForSEO / Ahrefs access) — share of voice, ownership and gaps are empty. Search Console only shows the brand's own queries, not competitors'.");
  else if (!hasCompetitors) gaps.push("Only the brand's own rankings are stored — without competitor rankings a share of voice cannot be computed.");
  if (hasData && ctrBasis === "assumed") gaps.push("Share of voice uses the default click-through curve (assumed), not the brand's measured one.");
  if (hasData && str(sov.trend_basis) === "none") gaps.push("Only one dated ranking snapshot is stored, so there is no share-of-voice trend yet; it builds with each run.");
  if (hasData && !byLoc.length) gaps.push(ctx.geo.cities.length ? "No keyword in the universe names a city from the brief, so share of voice by location is empty." : "The brief names no cities, so share of voice by location is not computed.");
  gaps.push("Competitor sites were not crawled by this agent: content depth, publishing frequency and technical weaknesses of competitors are not assessed here (rankings, URLs and page types are).");
  if (!hasData) competitors = listed.map((x) => ({ name: x.name, domain: x.domain, kind: "listed", sov: null, est_traffic: null, keywords_top3: null, keywords_top10: null, clusters_owned: [], strengths: [], gaps: [] }));

  // without competitor data, at least show what the brand itself holds (first-party)
  const ownTop = hasCompetitors ? [] : await tx([ctx.tenantId], (q) => q.q<{ query: string; clicks: number; impressions: number; position: number; page: string }>(
    `select query, sum(clicks)::float clicks, sum(impressions)::float impressions, (sum(position * greatest(impressions,1)) / sum(greatest(impressions,1)))::float "position", (array_agg(page order by clicks desc))[1] page
       from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and date > (select max(date) from gsc_rows where tenant_id = $1) - 90 group by 1 order by 2 desc, 3 desc limit 10`, [ctx.tenantId]));
  if (ownTop.length) sources.push("the brand's own top queries, last 90 days (Search Console, first-party)");

  // ── 3. evidence and actions (code) ──
  const ev = evidenceBook("C");
  const next = idGen("C");
  const actions: Action[] = [];
  const eSov = hasData ? ev.add("computed", `domain_keywords campaign=${c.id} snapshot=${str(sov.snapshot)}`, `share of voice over ${int(num(sov.universe_keywords))} keywords: Σ volume × CTR(position) per domain ÷ total (${ctrBasis} curve)`) : "";
  const brandSov = num(brandRow?.sov);
  const byClusterMissing = new Map<string, Rec[]>();
  for (const m of missing) (byClusterMissing.get(str(m.cluster) || "other") ?? byClusterMissing.set(str(m.cluster) || "other", []).get(str(m.cluster) || "other")!).push(m);
  for (const [cluster, list] of [...byClusterMissing.entries()].sort((x, y) => y[1].reduce((s, r) => s + (num(r.volume) ?? 0), 0) - x[1].reduce((s, r) => s + (num(r.volume) ?? 0), 0)).slice(0, 4)) {
    const vol = list.reduce((s, r) => s + (num(r.volume) ?? 0), 0);
    const ids = list.slice(0, 6).map((m) => ev.add("keyword", `domain_keywords keyword="${str(m.keyword)}"`, `${str(m.best_competitor)} ranks ${num(m.position)}; the brand does not rank (volume ${int(num(m.volume))}, estimate)`));
    actions.push({
      id: next(), title: `Cover the ${list.length} "${cluster}" keyword${list.length === 1 ? "" : "s"} competitors rank for and the brand does not`,
      detail: `${list.length} keywords in "${cluster}" with ${int(vol)} estimated monthly searches have a competitor in the top 20 and no ${c.brand} page ranking. Largest: ${list.slice(0, 4).map((m) => `${str(m.keyword)} (${int(num(m.volume))}, ${str(m.best_competitor)} at ${num(m.position)})`).join("; ")}.`,
      how_to: `1. Open the best-ranking competitor page for each keyword (${[...new Set(list.slice(0, 3).map((m) => str(m.best_competitor)))].join(", ")}) and list the sections, questions and media it carries.\n2. Decide one target page per keyword group on ${brand}: extend the existing "${cluster}" page if one exists, otherwise brief a new page.\n3. Write the page to answer every listed keyword in its own H2/H3: ${list.slice(0, 8).map((m) => str(m.keyword)).join(", ")}.\n4. Link to it from the home page or the nearest hub and from two related pages, using the keyword as anchor text.\n5. Submit the URL in Search Console and re-check positions after four weeks.`,
      workstream: "content", owner: "writer", cluster, keywords: list.slice(0, 12).map((m) => str(m.keyword)), effort_hours: Math.min(40, 6 + list.length * 2),
      impact: { metric: "estimated monthly searches addressed", value: vol || null, basis: "estimated" }, priority: actions.length < 2 ? 1 : 2, journey_stage: "consideration", evidence_ids: [eSov, ...ids].filter(Boolean),
    });
  }
  for (const w of weak.slice(0, 4)) {
    const id = ev.add("keyword", `domain_keywords keyword="${str(w.keyword)}"`, `brand at ${num(w.brand_position)}, ${str(w.best_competitor)} at ${num(w.position)} (volume ${int(num(w.volume))}, estimate)`);
    actions.push({
      id: next(), title: `Close the gap on "${str(w.keyword)}" (brand ${num(w.brand_position)}, ${str(w.best_competitor)} ${num(w.position)})`,
      detail: `${c.brand} ranks ${num(w.brand_position)} and ${str(w.best_competitor)} ranks ${num(w.position)} for "${str(w.keyword)}" (${int(num(w.volume))} estimated monthly searches). Matching the competitor's position is worth about ${int(num(w.est_clicks_gap))} more clicks a month (estimate).`,
      how_to: `1. Search "${str(w.keyword)}" and open ${str(w.best_competitor)}'s ranking page beside the ${c.brand} page.\n2. Note what theirs has that ours lacks: sub-topics, tables, FAQs, images/video, freshness date, schema.\n3. Add those sections to the ${c.brand} page; put the keyword in the title tag, the H1 and the first paragraph.\n4. Add three internal links to the page from related pages with descriptive anchors.\n5. Re-check the position after four weeks on the keyword board.`,
      workstream: "content", owner: "seo", cluster: str(w.cluster), keywords: [str(w.keyword)], effort_hours: 6,
      impact: { metric: "organic clicks per month", value: num(w.est_clicks_gap), basis: "estimated" }, priority: 2, journey_stage: "consideration", evidence_ids: [eSov, id].filter(Boolean),
    });
  }
  for (const o of ownership.filter((x) => x.open === true).slice(0, 2)) {
    const id = ev.add("computed", `share of voice cluster="${str(o.cluster)}"`, `leader ${str(o.leader)} holds ${pc(num(o.leader_sov))}; brand ${pc(num(o.brand_sov))}`);
    actions.push({
      id: next(), title: `Claim the open cluster "${str(o.cluster)}" — nobody leads it`,
      detail: `In "${str(o.cluster)}" (${int(num(o.keywords))} keywords, ${int(num(o.volume))} estimated monthly searches) the strongest domain, ${str(o.leader)}, holds only ${pc(num(o.leader_sov))} share of voice; ${c.brand} holds ${pc(num(o.brand_sov))}. A cluster without a leader is the cheapest to take.`,
      how_to: `1. Build one pillar page for "${str(o.cluster)}" and a supporting page for each keyword group in it.\n2. Interlink pillar ↔ supporting pages in both directions.\n3. Publish the full set within the same month so the topic is covered at once.\n4. Track the cluster's share of voice monthly on the live dashboard.`,
      workstream: "content", owner: "seo", cluster: str(o.cluster), effort_hours: 24, impact: { metric: "share of voice in the cluster", value: null, basis: "estimated" }, priority: 2, journey_stage: "awareness", evidence_ids: [eSov, id].filter(Boolean),
    });
  }
  for (const w of worked.slice(0, 2)) {
    const id = ev.add("keyword", str(w.url), `${str(w.domain)}: estimated clicks ${int(num(w.est_clicks_before))} → ${int(num(w.est_clicks_now))} between ${str(w.from)} and ${str(w.to)}`);
    actions.push({
      id: next(), title: `Study and answer ${str(w.domain)}'s fastest-growing ${str(w.page_type)} page`,
      detail: `${str(w.url)} gained about ${int(num(w.gain))} estimated monthly clicks between ${str(w.from)} and ${str(w.to)} across ${int(num(w.keywords))} keywords in "${str(w.cluster)}" (third-party estimate).`,
      how_to: `1. Open ${str(w.url)} and record its format, length, headings, media and schema.\n2. Check which of its ${int(num(w.keywords))} keywords ${c.brand} already targets on the keyword board.\n3. Brief a ${str(w.page_type)} page for "${str(w.cluster)}" that covers the same questions with ${c.brand}'s own data, prices and proof.\n4. Publish, link it from the cluster hub, and compare positions after six weeks.`,
      workstream: "content", owner: "writer", page: str(w.url), cluster: str(w.cluster), effort_hours: 10, impact: { metric: "estimated monthly clicks the competitor page gained", value: num(w.gain), basis: "estimated" }, priority: 3, journey_stage: "consideration", evidence_ids: [id],
    });
  }

  // ── 4. the model words the meaning ──
  const tables = { brand_domain: brand, share_of_voice: overall, by_cluster: byCluster.slice(0, 14).map((x) => ({ cluster: x.cluster, leader: x.leader, leader_sov: x.leader_sov, brand_sov: rec(x.shares)[brand] ?? null, volume: x.volume })),
    cluster_ownership: ownership.slice(0, 14), brand_vs_nonbrand: sov.brand_vs_nonbrand, by_location: byLoc, trend, competitors: competitors.map((x) => ({ ...x, keywords_owned: recs(x.keywords_owned).slice(0, 4), top_pages: recs(x.top_pages).slice(0, 3) })),
    gaps_of_the_brand: { missing: missing.slice(0, 15), weak: weak.slice(0, 15), unique: unique.slice(0, 10), counts: gap.counts }, what_worked: worked.slice(0, 10), ctr_basis: ctrBasis };
  const facts = factSet(tables);
  const j = hasCompetitors ? await askJson(ctx, "You are writing the competitive-intelligence section of an SEO campaign strategy.",
    `Return {"summary": "4-6 sentences on where the brand stands against the competitors in organic search", "learnings": ["5-7 specific learnings, each naming a domain, cluster or keyword and the figure it rests on"], "what_worked": [{"url": "one of the what_worked urls", "why": "the likely reason this page gained, worded as likely"}], "competitor_notes": [{"domain": "…", "note": "one sentence: this competitor's opening for the brand"}]}. All traffic and share-of-voice figures are third-party estimates — say "estimated".`, tables) : null;
  const summaryLLM = j && grounded(str(j.summary, 1400), facts) ? str(j.summary, 1400) : "";
  const learnLLM = j ? groundedList(j.learnings, facts, 7) : [];
  const whyByUrl = new Map(recs(j?.what_worked).filter((x) => str(x.url) && str(x.why) && grounded(str(x.why), facts)).map((x) => [str(x.url), str(x.why, 300)]));
  const noteByDomain = new Map(recs(j?.competitor_notes).filter((x) => str(x.domain) && grounded(str(x.note), facts)).map((x) => [str(x.domain).toLowerCase(), str(x.note, 300)]));
  const mode: "llm" | "rules" = j && (summaryLLM || learnLLM.length) ? "llm" : "rules";

  // code-written learnings (always computed; used when the model is absent or ungrounded)
  const leader = overall[0];
  const learnRules: string[] = [];
  if (hasCompetitors) {
    learnRules.push(`${str(leader?.name)} leads the measured universe with ${pc(num(leader?.sov))} estimated share of voice; ${c.brand} holds ${pc(brandSov)}${brandRow ? ` (rank ${overall.indexOf(brandRow) + 1} of ${overall.length} domains)` : ""}.`);
    const led = ownership.filter((x) => x.owner === brand), open = ownership.filter((x) => x.open === true);
    learnRules.push(led.length ? `${c.brand} leads ${led.length} cluster${led.length === 1 ? "" : "s"}: ${led.slice(0, 4).map((x) => `${str(x.cluster)} (${pc(num(x.brand_sov), 0)})`).join(", ")}.` : `${c.brand} does not lead any cluster yet.`);
    if (open.length) learnRules.push(`${open.length} cluster${open.length === 1 ? " has" : "s have"} no clear leader (top share under ${pc(num(rec(a.thresholds).open_leader_share), 0)}): ${open.slice(0, 4).map((x) => str(x.cluster)).join(", ")} — the cheapest ground to take.`);
    const nb = recs(rec(sov.brand_vs_nonbrand).non_brand).find((x) => x.is_brand === true), bb = recs(rec(sov.brand_vs_nonbrand).brand).find((x) => x.is_brand === true);
    if (nb || bb) learnRules.push(`On non-brand keywords ${c.brand}'s share is ${pc(num(nb?.sov))}; on brand keywords it is ${pc(num(bb?.sov))} — the gap between the two is the campaign's real headroom.`);
    const counts = rec(gap.counts);
    learnRules.push(`Gaps of the brand: ${int(num(counts.missing))} keywords where a competitor is in the top 20 and ${c.brand} does not rank, ${int(num(counts.weak))} where it ranks at least ${int(num(rec(a.thresholds).weak_gap))} places lower, ${int(num(counts.unique))} where only ${c.brand} ranks.`);
    if (trend.length >= 2) {
      const f = num(trend[0][brand]), l = num(trend[trend.length - 1][brand]);
      if (f != null && l != null) learnRules.push(`${c.brand}'s share of voice moved from ${pc(f)} (${str(trend[0].month)}) to ${pc(l)} (${str(trend[trend.length - 1].month)}).`);
    }
    if (worked[0]) learnRules.push(`The biggest recent gain among competitors is ${str(worked[0].domain)}'s ${str(worked[0].page_type)} page ${pathOf(str(worked[0].url))}: about +${int(num(worked[0].gain))} estimated clicks a month.`);
  }
  const learnings = learnLLM.length >= 3 ? learnLLM : learnRules;
  for (const w of worked) w.why = whyByUrl.get(str(w.url)) ?? `Likely reason not established from rankings alone: the page moved up on ${int(num(w.keywords))} keyword${num(w.keywords) === 1 ? "" : "s"} in "${str(w.cluster)}" (e.g. ${str(w.example_keyword)}).`;
  for (const x of competitors) if (noteByDomain.get(str(x.domain))) x.opening = noteByDomain.get(str(x.domain));

  // ── 5. document ──
  const nm = (d: unknown) => names[str(d)] ?? str(d);
  const md: string[] = [`# Competitive intelligence — ${c.brand}`, ""];
  if (!hasCompetitors) {
    md.push(`**No share of voice could be computed for ${c.brand}.** ${!nRows ? "No ranked-keyword data for the brand or its competitors is stored." : "Only the brand's own rankings are stored."}`, "",
      "## What is missing", bullets(gaps), "",
      "## What this agent needs", bullets([
        "A DataForSEO or Ahrefs key on the Connect page. With either, the agent pulls the ranked keywords, top pages and traffic history of the brand and of each competitor in the brief, and discovers organic competitors the brief did not list.",
        "A website address for every competitor in the brief — a name alone cannot be measured.",
        "The past-performance analysis, so that the click-through curve used for share of voice is the brand's own, measured on its Search Console data, rather than the stated default.",
      ]), "",
      "## What will be computed once the data is there",
      "Share of voice is the share of estimated organic clicks each domain takes across the category keyword universe: the search volume of each keyword multiplied by the click-through rate of the position the domain holds, summed per domain and divided by the total. It is reported overall, per cluster, for brand against non-brand keywords, by location and as a monthly trend. From the same rows the agent lists the clusters each competitor owns and where nobody leads, the keywords each holds in the top three with the ranking URL, the gaps of each competitor, the gaps of the brand (missing, weak and unique keywords) and the pages that gained most over the last six months.", "",
      "## Why Search Console is not enough here",
      `Search Console reports only ${c.brand}'s own queries, clicks and positions. It says nothing about where ${listed.length ? listed.map((x) => x.name).join(", ") : "competitors"} rank, so no competitor figure in this report is filled from it, and none is estimated in its place. The brand's own performance is in the past-performance report; the keyword selection and keyword analyser agents still run on Search Console alone.`, "",
      "## What the brand itself holds (Search Console, first-party)", ownTop.length
        ? `These are ${c.brand}'s own top queries over the last 90 days of Search Console data — the only ranking facts available without a keyword tool. They show what the brand owns, not how it compares.\n\n` +
          mdTable(["Query", "Clicks", "Impressions", "Avg. position", "Page"], ownTop.map((r) => [r.query, int(r.clicks), int(r.impressions), r.position.toFixed(1), pathOf(r.page)]))
        : "Search Console holds no query rows for this brand either, so there is nothing first-party to show here.", "",
      "## Competitors in the brief", listed.length ? mdTable(["Competitor", "Domain", "Status"], listed.map((x) => [x.name, x.domain, "not measured — no ranking data"])) : "No competitor with a website address is listed in the brief.", "",
      "## How to read competitor numbers when they arrive",
      "Every competitor figure in this application is a third-party estimate: search volumes and positions come from the keyword tools, and estimated traffic is derived from them. They are good for comparing domains with each other and for watching direction over time; they are not a measurement of a competitor's real traffic and are never shown as one. Where DataForSEO and Ahrefs both report a metric, both are stored, each labelled with its source.", "");
  } else {
    md.push(summaryLLM || learnRules.slice(0, 3).join(" "), "",
      `> Every competitor figure here — search volume, position, traffic, share of voice — is a **third-party estimate** from keyword tools${c.is_demo ? " (synthetic demo data for this demo brand)" : ""}, not first-party data. Share of voice = Σ (search volume × click-through rate of the position held) per domain ÷ the total across the ${int(num(sov.universe_keywords))} keywords measured, using the ${ctrBasis === "observed" ? "brand's own Search Console click-through curve" : "default click-through curve (assumed — the brand's own curve was not available)"}.`, "",
      "## Share of voice", mdTable(["Domain", "Kind", "Share of voice (est.)", "Est. clicks / month", "Top 3", "Top 10"], overall.map((o) => {
        const p = o.is_brand === true ? rec(a.brand) : competitors.find((x) => x.domain === o.domain) ?? {};
        return [nm(o.domain), o.is_brand === true ? "brand" : str(p.kind), pc(num(o.sov)), int(num(o.est_clicks)), int(num(p.keywords_top3)), int(num(p.keywords_top10))];
      })));
    const bvn = rec(sov.brand_vs_nonbrand);
    const nbB = recs(bvn.non_brand).find((x) => x.is_brand === true), bB = recs(bvn.brand).find((x) => x.is_brand === true);
    md.push(`Brand keywords (${int(num(bvn.brand_keywords))}): ${c.brand} holds ${pc(num(bB?.sov))}. Non-brand keywords (${int(num(bvn.non_brand_keywords))}): ${c.brand} holds ${pc(num(nbB?.sov))}.`, "");
    const trendCols = [...(brandRow ? [brandRow] : []), ...overall.filter((o) => o.is_brand !== true).slice(0, 4)];
    md.push("## Clusters: who owns what", mdTable(["Cluster", "Est. searches", "Owner", "Leader's share", `${c.brand} share`], ownership.slice(0, 12).map((o) => [str(o.cluster), int(num(o.volume)), o.open === true ? `nobody (${nm(o.leader)} ahead)` : nm(o.owner), pc(num(o.leader_sov)), pc(num(o.brand_sov))])));
    if (byLoc.length) md.push("## By location", mdTable(["Location", "Keywords", "Leader", `${c.brand} share`], byLoc.slice(0, 8).map((l) => [str(l.location), int(num(l.keywords)), nm(l.leader), pc(num(l.brand_sov))])));
    if (trend.length >= 2) md.push(`## Trend (${str(sov.trend_basis) === "traffic_history" ? "share of the tools' estimated traffic" : "monthly ranking snapshots"})`,
      mdTable(["Month", ...trendCols.map((o) => nm(o.domain))], trend.slice(-6).map((t) => [str(t.month), ...trendCols.map((o) => pc(num(t[str(o.domain)])))])));
    md.push("## Gaps of the brand", `**Missing** — a competitor ranks in the top 20, ${c.brand} does not (${int(num(rec(gap.counts).missing))}):`, mdTable(["Keyword", "Cluster", "Est. searches", "Best competitor", "Position"], missing.slice(0, 8).map((m) => [str(m.keyword), str(m.cluster), int(num(m.volume)), nm(m.best_competitor), num(m.position)])),
      `**Weak** — ${c.brand} ranks at least ${int(num(rec(a.thresholds).weak_gap))} places lower (${int(num(rec(gap.counts).weak))}):`, mdTable(["Keyword", `${c.brand}`, "Best competitor", "Position", "Est. clicks gap"], weak.slice(0, 8).map((m) => [str(m.keyword), num(m.brand_position), nm(m.best_competitor), num(m.position), int(num(m.est_clicks_gap))])));
    if (unique.length) md.push(`**Unique** — only ${c.brand} ranks in the top 20 (${int(num(rec(gap.counts).unique))}): ${unique.slice(0, 8).map((u) => `${str(u.keyword)} (${num(u.position)})`).join(", ")}.`, "");
    md.push("## Each competitor: strengths and gaps");
    for (const x of competitors.slice(0, 6)) {
      md.push(`**${str(x.name)}** (${str(x.domain)}, ${str(x.kind)}) — ${pc(num(x.sov))} share of voice, about ${int(num(x.est_traffic))} estimated clicks a month, ${int(num(x.keywords_top3))} keywords in the top 3.`,
        bullets([...strs(x.strengths, 2).map((s) => `Strength: ${s}`), ...strs(x.gaps, 2).map((s) => `Gap (an opening for ${c.brand}): ${s}`), ...(str(x.opening) ? [`Opening: ${str(x.opening)}`] : [])]), "");
    }
    if (owned.length) md.push("## Keywords owned (top 3) — examples", mdTable(["Domain", "Keyword", "Pos.", "URL", "Page type"], overall.slice(0, 5).flatMap((o) => owned.filter((k) => k.domain === o.domain).slice(0, 2)).map((k) => [nm(k.domain), str(k.keyword), num(k.position), pathOf(str(k.url)), str(k.page_type)])));
    if (worked.length) md.push("## What worked for them", mdTable(["Domain", "Page", "Type", "Est. clicks before → now", "Likely reason"], worked.slice(0, 5).map((w) => [nm(w.domain), pathOf(str(w.url)), str(w.page_type), `${int(num(w.est_clicks_before))} → ${int(num(w.est_clicks_now))}`, str(w.why)])));
    md.push("## Learnings", bullets(learnings), "", "## Recommended actions", actions.length ? bullets(actions.slice(0, 8).map((x) => `**${x.title}** — ${x.detail}`)) : "No action follows from the data stored.", "", "## What could not be read", bullets(gaps.length ? gaps : ["Nothing was missing."]), "");
  }
  const markdown = fitWords(md.join("\n"), ["Keywords owned", "Recommended actions", "By location", "Trend", "What worked"]);

  const output = {
    has_data: hasCompetitors,
    competitors: competitors.map((x) => ({ ...x, est_traffic_basis: "estimated" })),
    brand: a.brand ?? null,
    sov: { ...sov, universe_keywords: num(sov.universe_keywords) ?? 0, basis: "estimated", overall, by_cluster: byCluster, brand_vs_nonbrand: sov.brand_vs_nonbrand ?? { brand: [], non_brand: [] }, by_location: byLoc, trend },
    keyword_gap: { missing, weak, unique, counts: gap.counts ?? { missing: 0, weak: 0, unique: 0 } },
    cluster_ownership: ownership,
    keywords_owned: owned.slice(0, 60),
    what_worked: worked,
    final_table: recs(a.final_table),
    learnings,
    charts: { sov: recs(charts.sov), heatmap: rec(charts.heatmap), overlap: recs(charts.overlap) },
    thresholds: a.thresholds ?? {},
    names,
    estimate_note: "Search volumes, positions, competitor traffic and share of voice are third-party estimates (DataForSEO / Ahrefs" + (c.is_demo ? "; synthetic for the demo brand" : "") + "), never first-party data.",
    actions, evidence: ev.list, coverage: { sources, gaps },
  };
  return { output, markdown, mode };
}
