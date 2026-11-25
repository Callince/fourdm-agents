import type { Action, AgentCtx, AgentResult, Evidence } from "../types";
import { STYLE, briefBlock, bullets, clip, idGen, mdTable } from "../shared";
import { brandDomain, competitorDomains } from "../../campaigns";
import { ProviderUnavailable, ahrefs, dfs } from "../../providers";
import { gateKeywords } from "../../relevance";
import { brandPattern, firstPartyMeta } from "../past/data";
import { RULES, dec, factsOf, groundedText, int, isRec, keepGrounded, num, pc, rec, recs, str, strs, words, type Rec } from "../past/util";

/**
 * Agent 1 — Brand and category intelligence. The brand site is crawled (python/scm/crawl), the category keyword set
 * and who ranks for it come from DataForSEO / Ahrefs (the demo world for the demo brand), and the organic universe is
 * sized in code (python/scm/brandintel). With no keyword source the agent still reports what the crawl and Search
 * Console show, and lists the gap — it never fills in a volume or a share.
 */
type Kw = { keyword: string; volume: number | null; monthly?: { month: number; volume: number }[]; intent?: string };
type Pos = { domain: string; keyword: string; position: number };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const domain = brandDomain(c);
  const listed = competitorDomains(c).filter((x) => x.domain);
  const gaps: string[] = [], sources: string[] = [];
  const deep = c.depth === "deep";

  // ───────────── 1. the brand's own site ─────────────
  let pack: Rec = {};
  if (c.brand_url || c.is_demo) {
    const maxPages = deep ? 80 : 40;
    ctx.log(c.is_demo ? "Reading the demo brand's bundled site" : `Crawling ${c.brand_url} (cap ${maxPages} pages for ${c.depth} depth) and the home pages of ${listed.length} listed competitors`);
    try {
      pack = await ctx.py<Rec>("brand_crawl", { brand: c.brand, brand_url: c.brand_url, landing_url: c.priority_pages?.[0] ?? null, peers: c.competitors.filter((x) => x.url).map((x) => ({ name: x.name, url: x.url })),
        max_pages: maxPages, budget_s: deep ? 600 : 300, demo: c.is_demo }, 45 * 60_000);
      const cov = rec(pack.coverage);
      gaps.push(...strs(cov.gaps, 12, 300));
      if (num(pack.pages_crawled)) sources.push(`crawl of ${c.is_demo ? "the bundled demo site" : c.brand_url} (${int(pack.pages_crawled)} pages, ${str(pack.method)})`);
      else gaps.push("The brand site could not be read — the description of the brand rests on the brief alone.");
    } catch (e) {
      ctx.log(`Crawl failed: ${(e as Error).message.slice(0, 200)}`);
      gaps.push(`The brand site crawl failed (${(e as Error).message.slice(0, 160)}) — nothing about the site is known.`);
    }
  } else gaps.push("The brief has no brand URL — the site was not crawled.");
  const site = rec(pack.site), peers = recs(pack.peers), home = rec(pack.home);

  // ───────────── 2. the brand's own Search Console (CTR curve + floor) ─────────────
  const meta = await firstPartyMeta(ctx);
  const paths: Record<string, string> = {};
  if (meta.gsc.rows > 0) {
    const bp = brandPattern(c.brand_terms);
    const src = c.is_demo ? "" : `and source <> 'demo'`;
    const isBrand = bp ? `(case when lower(query) ~ $2 then 1 else 0 end)::int` : `0::int`;
    paths.gsc_pos = (await ctx.csv(`select least(greatest(round(position)::int, 1), 50) pos, ${isBrand} is_brand, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions
      from gsc_rows where tenant_id = $1 and search_type = 'web' ${src} and query <> '' group by 1,2`, bp ? [ctx.tenantId, bp] : [ctx.tenantId])).path;
    paths.gsc_queries = (await ctx.csv(`select query, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions,
        (select count(distinct to_char(date,'YYYY-MM')) from gsc_rows where tenant_id = $1 and search_type = 'web' ${src})::int months
      from gsc_rows where tenant_id = $1 and search_type = 'web' ${src} and query <> '' group by 1 order by 3 desc limit 5000`, [ctx.tenantId])).path;
    paths.gsc_months = (await ctx.csv(`select to_char(date,'YYYY-MM') "month", sum(impressions)::float8 impressions, sum(clicks)::float8 clicks from gsc_rows where tenant_id = $1 and search_type = 'web' ${src} group by 1`, [ctx.tenantId])).path;
    sources.push(`Search Console (${int(meta.gsc.rows)} rows, ${meta.gsc.from} → ${meta.gsc.to})`);
  } else gaps.push("Search Console is not connected — the brand's own CTR curve and its current clicks on category keywords are not available.");

  // ───────────── 3. the category keyword set and who ranks for it ─────────────
  let world: Rec = { keywords: [], positions: [], source: "none" };
  if (c.is_demo) {
    world = await ctx.py<Rec>("brandintel_demo_world", {}, 60_000);
    sources.push("demo world keyword set and rankings (synthetic — demo brand only)");
  } else {
    const seeds = [...new Set([...(c.seed_keywords ?? []), c.category].map((s) => String(s ?? "").trim().toLowerCase()).filter(Boolean))].slice(0, 20);
    const cap = deep ? 400 : 200;
    if (!seeds.length) gaps.push("The brief has no seed keywords and no category — there is nothing to build the category keyword set from.");
    else {
      let kws: Kw[] = [];
      const positions: Pos[] = [];
      try {
        ctx.log(`DataForSEO: category keyword ideas for ${seeds.length} seed keywords in ${ctx.geo.primary.name} (cap ${cap} keywords for ${c.depth} depth)`);
        const r = await dfs<{ items?: Rec[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/keyword_ideas/live",
          { keywords: seeds, location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code, limit: cap, include_serp_info: false, order_by: ["keyword_info.search_volume,desc"] });
        kws = recs(r.result?.[0]?.items).map((i) => {
          const info = rec(i.keyword_info);
          return { keyword: str(i.keyword, 200).toLowerCase(), volume: num(info.search_volume), intent: str(rec(i.search_intent_info).main_intent),
            monthly: recs(info.monthly_searches).map((m) => ({ month: num(m.month) ?? 0, volume: num(m.search_volume) ?? 0 })).filter((m) => m.month >= 1 && m.month <= 12) };
        }).filter((k) => k.keyword && (k.volume ?? 0) > 0);
        world.source = "dataforseo";
        sources.push(`DataForSEO keyword ideas (${kws.length} keywords with volume, ${ctx.geo.primary.name}${r.cached ? ", cached" : ""}) — third-party estimates`);
        for (let i = 0; i < kws.length && i < cap; i += 200) {
          const batch = kws.slice(i, i + 200).map((k) => k.keyword);
          const s = await dfs<{ items?: Rec[] }>(ctx.tenantId, "/v3/dataforseo_labs/google/serp_competitors/live",
            { keywords: batch, location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code, limit: 40, item_types: ["organic"] });
          for (const it of recs(s.result?.[0]?.items)) {
            const d = str(it.domain, 200).toLowerCase().replace(/^www\./, "");
            for (const [kw, ps] of Object.entries(rec(it.keywords_positions))) {
              const p = Array.isArray(ps) ? Math.min(...ps.map((x) => Number(x)).filter((x) => Number.isFinite(x))) : Number(ps);
              if (d && Number.isFinite(p)) positions.push({ domain: d, keyword: kw.toLowerCase(), position: p });
            }
          }
        }
        if (positions.length) sources.push(`DataForSEO SERP competitors (${positions.length} domain × keyword positions)`);
        else gaps.push("DataForSEO returned the keyword set but no per-keyword positions by domain — leaders cannot be ranked.");
      } catch (e) {
        if (!(e instanceof ProviderUnavailable)) throw e;
        ctx.log(`DataForSEO unavailable (${e.reason}): ${e.message}`);
        gaps.push(`DataForSEO: ${e.message}${e.hint ? ` — ${e.hint}` : ""}`);
      }
      if (!kws.length) {
        try {
          ctx.log("Ahrefs: matching terms for the seed keywords (volumes only)");
          const r = await ahrefs<{ keywords?: Rec[] }>(ctx.tenantId, "/v3/keywords-explorer/matching-terms",
            { select: "keyword,volume", country: ctx.geo.primary.code.toLowerCase(), keywords: seeds.join(","), limit: cap, order_by: "volume:desc" });
          kws = recs(r.data?.keywords).map((k) => ({ keyword: str(k.keyword, 200).toLowerCase(), volume: num(k.volume) })).filter((k) => k.keyword && (k.volume ?? 0) > 0);
          if (kws.length) {
            world.source = "ahrefs";
            sources.push(`Ahrefs matching terms (${kws.length} keywords with volume) — third-party estimates`);
            gaps.push("Ahrefs supplied volumes only: per-keyword rankings by domain were not pulled, so leaders and shares are not computed from it.");
          }
        } catch (e) {
          if (!(e instanceof ProviderUnavailable)) throw e;
          ctx.log(`Ahrefs unavailable (${e.reason}): ${e.message}`);
          gaps.push(`Ahrefs: ${e.message}${e.hint ? ` — ${e.hint}` : ""}`);
        }
      }
      if (kws.length) {
        // keyword ideas are only "related" by the tool's reckoning: each must relate directly to the brand's category or product lines
        const g = await gateKeywords(ctx, kws.map((k) => k.keyword), { hints: kws.map((k) => k.keyword), weight: new Map(kws.map((k) => [k.keyword, k.volume ?? 0])), what: "category keyword set" });
        const n0 = kws.length;
        kws = kws.filter((k) => g.keep.has(k.keyword.trim().replace(/\s+/g, " ")));
        if (kws.length < n0) gaps.push(`${n0 - kws.length} keyword ideas from the keyword tool were left out of the category keyword set because they have no direct link to ${c.brand}'s category or product lines.`);
      }
      const kept = new Set(kws.map((k) => k.keyword));
      world.keywords = kws;
      world.positions = positions.filter((p) => kept.has(p.keyword));
    }
  }

  // ───────────── 4. size the universe in code ─────────────
  ctx.log("Sizing the organic universe in code (demand, available clicks, shares, headroom)");
  const u = await ctx.py<Rec>("brandintel_universe", { ...world, brand_domain: domain, brand_terms: c.brand_terms, listed, paths }, 120_000);
  gaps.push(...strs(u.gaps, 10, 400));
  const uni = rec(u.universe), leaders = recs(u.leaders), headroom = rec(u.headroom), subcats = recs(u.subcategories), behaviour = recs(u.search_behaviour), season = recs(u.seasonality);
  const hasUniverse = num(uni.available_clicks) != null;

  // peers (listed competitors' home pages) → what they do on site, attached to the matching leader
  const peerBy = new Map(peers.map((p) => [str(p.name).toLowerCase(), p]));
  for (const l of leaders) {
    const p = peerBy.get(str(l.name).toLowerCase());
    if (p && num(p.pages_crawled)) {
      const ww = strs(l.what_works, 8);
      if (p.has_store_locator) ww.push("Dealer / store locator linked from the home page (crawl)");
      if (num(p.lead_forms)) ww.push(`${int(p.lead_forms)} lead form(s) on the pages read (crawl)`);
      if (strs(p.ctas, 3).length) ww.push(`Calls to action on the home page: ${strs(p.ctas, 3, 40).join(", ")} (crawl)`);
      l.what_works = ww;
    }
  }

  // ───────────── computed (rules) narrative pieces ─────────────
  const products = recs(pack.products).slice(0, 12).map((p) => ({ name: str(p.name, 120), price: num(p.price), currency: str(p.currency) || null, url: str(p.url, 300), source: str(p.source) || "crawl" }));
  const pubShare = leaders.filter((l) => l.kind !== "competitor").reduce((s, l) => s + (num(l.share) ?? 0), 0);
  const compShare = leaders.filter((l) => l.kind === "competitor").reduce((s, l) => s + (num(l.share) ?? 0), 0);
  const peak = [...season].sort((a, b) => (num(b.index) ?? 0) - (num(a.index) ?? 0))[0], trough = [...season].sort((a, b) => (num(a.index) ?? 0) - (num(b.index) ?? 0))[0];
  const MONTH = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const mName = (m: unknown) => MONTH[Number(str(m))] ?? str(m);
  const dynamics: string[] = [];
  if (subcats[0]) dynamics.push(`The largest sub-category is “${str(subcats[0].cluster)}” with ${int(subcats[0].monthly_volume)} searches a month — ${pc(subcats[0].share_of_universe, 0)} of category demand (estimate).`);
  if (hasUniverse && leaders.length && pubShare > 0) dynamics.push(`Publishers, aggregators and marketplaces hold ${pc(pubShare)} of the available clicks against ${pc(compShare)} for brand competitors among the top ${leaders.length} domains (estimate).`);
  if (peak && trough && num(peak.index) != null) dynamics.push(`Demand peaks in ${mName(peak.month)} (index ${dec(peak.index, 2)}) and is lowest in ${mName(trough.month)} (index ${dec(trough.index, 2)}); 1.00 is an average month. Basis: ${str(u.seasonality_basis, 160)}.`);
  if (isRec(u.brand_demand)) dynamics.push(`Searches for the brand's own name add ${int(u.brand_demand.monthly_volume)} a month across ${int(u.brand_demand.keywords)} keywords — kept outside the category universe.`);
  const behaviourLines = behaviour.map((b) => `${str(b.type)[0]?.toUpperCase()}${str(b.type).slice(1)} searches: ${pc(b.share, 0)} of demand, ${int(b.monthly_volume)} a month across ${int(b.keywords)} keywords (for example ${strs(b.examples, 3, 60).map((e) => `“${e}”`).join(", ")}).`);
  const whatWorks: string[] = [];
  if (leaders[0]) whatWorks.push(`Coverage breadth: ${str(leaders[0].name)} ranks in the top 10 for ${int(leaders[0].top10)} of the ${int(uni.keywords)} category keywords and holds ${pc(leaders[0].share)} of available clicks.`);
  if (leaders.some((l) => l.kind === "publisher")) whatWorks.push(`Comparison and listing content: ${leaders.filter((l) => l.kind === "publisher").slice(0, 3).map((l) => str(l.name)).join(", ")} lead with pages that compare many products, which is what head-term searchers are shown first.`);
  const withLocator = peers.filter((p) => p.has_store_locator).length, withForm = peers.filter((p) => num(p.lead_forms)).length, readPeers = peers.filter((p) => num(p.pages_crawled)).length;
  if (readPeers) whatWorks.push(`On-site conversion basics: ${withLocator} of ${readPeers} listed competitors read link a dealer / store locator from the home page and ${withForm} carry a lead form on the pages read (crawl).`);
  const locLead = subcats.find((s) => /city|location|near|dealer|store/i.test(str(s.cluster)));
  if (locLead) whatWorks.push(`Location pages: “${str(locLead.cluster)}” carries ${int(locLead.monthly_volume)} searches a month and is led by ${str(locLead.leader) || "no single domain"} (${pc(locLead.leader_share)} of its available clicks).`);

  // ───────────── 5. the model: description and reading (never a number) ─────────────
  const tUni = hasUniverse ? mdTable(["Category keywords", "Monthly searches", "Clicks available", "Brand clicks (est.)", "Brand share", "Leader", "Leader share", "Median leader share"],
    [[int(uni.keywords), int(uni.monthly_volume), int(uni.available_clicks), int(uni.brand_clicks), pc(uni.brand_share, 2), str(uni.leader), pc(uni.leader_share), pc(uni.median_share)]]) : "";
  const tLeaders = mdTable(["Domain", "Kind", "Share of available clicks", "Est. clicks / month", "Top 3", "Top 10", "Sub-categories led"],
    leaders.map((l) => [str(l.domain), str(l.kind), pc(l.share), int(l.est_clicks), int(l.top3), int(l.top10), strs(l.clusters_led, 4, 40).join(", ") || "—"]));
  const tSub = mdTable(["Sub-category", "Keywords", "Monthly searches", "Share of demand", "Brand share", "Leader", "Leader share"],
    subcats.slice(0, 14).map((s) => [str(s.cluster), int(s.keywords), int(s.monthly_volume), pc(s.share_of_universe, 0), pc(s.brand_share, 2), str(s.leader), pc(s.leader_share)]));
  const docNotes = ctx.documents.map((d) => `${d.filename}: ${clip(d.analysis ?? d.excerpt ?? "", 1200)}`).join("\n");
  const prompt = [
    `BRIEF\n${clip(briefBlock(c), 3500)}`,
    docNotes ? `UPLOADED DOCUMENTS (analysed)\n${docNotes}` : "",
    num(pack.pages_crawled) ? `BRAND SITE (crawl: ${int(pack.pages_crawled)} pages, ${str(pack.method)})\nHome: ${str(home.title, 200)} — ${str(home.meta_description, 320)}\nProducts found: ${products.map((p) => `${p.name}${p.price != null ? ` (${p.currency ?? ""} ${int(p.price)})` : ""}`).join("; ") || "none"}\nSchema types: ${strs(site.schema_types, 12, 40).join(", ") || "none"}\nSITE COPY\n${str(pack.text_pack, 14000)}` : "BRAND SITE: not read.",
    peers.length ? `LISTED COMPETITORS' HOME PAGES (crawl)\n${peers.map((p) => `${str(p.name)}: ${str(p.title, 160)} | ${strs(p.h1, 2, 120).join(" / ")} | CTAs: ${strs(p.ctas, 5, 40).join(", ")}`).join("\n")}` : "",
    tUni ? `ORGANIC UNIVERSE (computed; third-party estimates)\n${tUni}\nHeadroom: +${int(headroom.to_median_clicks)} clicks a month at the median leader's share, +${int(headroom.to_leader_clicks)} at the top domain's share.` : "ORGANIC UNIVERSE: not available (no keyword-volume source).",
    tLeaders && `ORGANIC LEADERS (computed)\n${tLeaders}`,
    tSub && `SUB-CATEGORIES (computed)\n${tSub}`,
    behaviourLines.length ? `HOW PEOPLE SEARCH (computed)\n${bullets(behaviourLines)}` : "",
    dynamics.length ? `COMPUTED OBSERVATIONS\n${bullets([...dynamics, ...whatWorks])}` : "",
    `Return JSON with exactly these keys:
{"summary": "150-200 words: the brand, its category, who leads it in organic search and how large the organic opportunity is — written for the SEO team",
 "brand": {"what_it_sells": "", "to_whom": "", "where": "", "price_position": "", "self_description": "how the brand describes itself on its own site, in one or two sentences"},
 "audiences": ["3-5 audiences the brand's organic search should reach, each grounded in the site copy or the brief"],
 "dynamics": ["3-5 dynamics of the category in search (what drives demand, what is changing)"],
 "what_works": ["4-6 things that work on the organic front in this category: content formats, site structure, page types, tools, programmatic pages — each tied to a leader or a figure above"],
 "leader_notes": [{"domain": "exact domain from the leaders table", "what_works": ["1-2 points"]}]}`,
  ].filter(Boolean).join("\n\n");

  ctx.log("Asking the model to describe the brand and read the category (it writes description and reading, never a number)");
  const res = await ctx.llm({ json: true, system: `${STYLE}\nYou are writing the brand and category document for an SEO campaign. Use only the site copy, the brief and the computed tables supplied.\n${RULES}`, prompt });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let summary = "", audiences: string[] = [], dyn = dynamics, works = whatWorks;
  let brandDesc: Rec = {};
  if (j) {
    summary = groundedText(ctx, typeof j.summary === "string" ? str(j.summary, 2600) : "", facts, "the summary");
    if (words(summary) < 40) summary = "";
    const b = rec(j.brand);
    for (const k of ["what_it_sells", "to_whom", "where", "price_position", "self_description"]) {
      const v = typeof b[k] === "string" ? groundedText(ctx, str(b[k], 500), facts, `brand.${k}`) : "";
      if (words(v) >= 3) brandDesc[k] = v;
    }
    audiences = keepGrounded(ctx, strs(j.audiences, 6, 400), facts, "audiences");
    const d2 = keepGrounded(ctx, strs(j.dynamics, 6, 500), facts, "dynamics");
    const w2 = keepGrounded(ctx, strs(j.what_works, 8, 500), facts, "'what works' points");
    if (d2.length >= 2) dyn = [...dynamics, ...d2].slice(0, 8);
    if (w2.length >= 2) works = [...whatWorks, ...w2].slice(0, 9);
    const byDomain = new Map(leaders.map((l) => [str(l.domain), l]));
    for (const n of recs(j.leader_notes)) {
      const l = byDomain.get(str(n.domain).toLowerCase());
      const pts = keepGrounded(ctx, strs(n.what_works, 3, 300), facts, "leader notes");
      if (l && pts.length) l.what_works = [...strs(l.what_works, 8), ...pts];
    }
    if (summary || audiences.length || Object.keys(brandDesc).length) mode = "llm";
  }
  const band = recs(site.price_band)[0];
  if (!Object.keys(brandDesc).length) {
    brandDesc = {
      what_it_sells: products.length ? `${products.slice(0, 5).map((p) => p.name).join(", ")} (products found on the site)${c.category ? ` — category in the brief: ${c.category}` : ""}` : c.category ? `Category in the brief: ${c.category} (no product was identified on the site)` : "not available",
      to_whom: "not available — the model that reads the site copy was not used",
      where: c.geography || "not stated in the brief",
      price_position: band ? `Prices printed on the site run from ${str(band.currency)} ${int(band.min)} to ${str(band.currency)} ${int(band.max)} (${str(band.basis)})` : "no price was found on the pages read",
      self_description: str(home.meta_description, 320) || strs(home.h1, 1, 200)[0] || str(home.title, 200) || "not available — the home page was not read",
    };
  }
  if (!audiences.length) gaps.push("Audiences: a description of who the brand sells to needs the model to read the site copy — it was not available, so no audience is listed.");
  if (!summary) {
    summary = [
      `${c.brand} ${c.category ? `sits in ${c.category}` : "has no category stated in the brief"}${c.geography ? `, selling in ${c.geography}` : ""}.`,
      num(pack.pages_crawled) ? `Its site (${int(pack.pages_crawled)} pages read) describes itself as: “${str(brandDesc.self_description, 240)}”${products.length ? `; products found: ${products.slice(0, 4).map((p) => p.name).join(", ")}` : ""}.` : "Its site was not read.",
      hasUniverse ? `The category keyword set holds ${int(uni.keywords)} keywords with ${int(uni.monthly_volume)} searches a month in ${ctx.geo.primary.name}, of which about ${int(uni.available_clicks)} clicks a month reach an organic top-10 result (third-party estimate).` : "The size of the organic universe is not available: no keyword-volume source could be read.",
      hasUniverse && leaders[0] ? `${str(leaders[0].name)} (${str(leaders[0].kind)}) leads with ${pc(leaders[0].share)} of those clicks; the median among the top ${leaders.length} domains is ${pc(uni.median_share)}, and ${c.brand} holds ${pc(uni.brand_share, 2)}.` : "",
      hasUniverse && num(headroom.to_median_clicks) != null ? `Matching the median leader would add about ${int(headroom.to_median_clicks)} clicks a month; matching the top domain, about ${int(headroom.to_leader_clicks)}.` : "",
      leaders.some((l) => l.kind !== "competitor") ? `The category's head terms are held by publishers and aggregators rather than by the listed competitors, which shapes what kind of content can win.` : "",
    ].filter(Boolean).join(" ");
  }

  // ───────────── actions + evidence ─────────────
  const eid = idGen("BE"), aid = idGen("B");
  const evidence: Evidence[] = [];
  const ev = (kind: Evidence["kind"], ref: string, note: string) => { const id = eid(); evidence.push({ id, kind, ref, note }); return id; };
  const eCrawl = num(pack.pages_crawled) ? ev("crawl", c.brand_url || "bundled demo site", `${int(pack.pages_crawled)} pages read (${str(pack.method)}); home title “${str(home.title, 120)}”`) : null;
  const eKw = hasUniverse ? ev("keyword", `${str(uni.source)} category keyword set, ${ctx.geo.primary.name}`, `${int(uni.keywords)} keywords, ${int(uni.monthly_volume)} searches a month — third-party estimate`) : null;
  const eShare = leaders.length ? ev("computed", "brandintel_universe: volume × CTR at position per domain", `Curve: ${str(uni.curve_basis, 160)}`) : null;
  const ePeers = readPeers ? ev("crawl", peers.filter((p) => num(p.pages_crawled)).map((p) => str(p.url, 80)).join(", "), "home pages of the listed competitors") : null;
  const ids = (...x: (string | null)[]) => x.filter((v): v is string => !!v);
  const actions: Action[] = [];
  const gap = [...subcats].filter((s) => num(s.available_clicks) && num(s.leader_share) != null && num(s.brand_share) != null && str(s.cluster) !== "brand")
    .sort((a, b) => (num(b.available_clicks)! * (num(b.leader_share)! - num(b.brand_share)!)) - (num(a.available_clicks)! * (num(a.leader_share)! - num(a.brand_share)!)))[0];
  if (gap) {
    const kwsIn = recs(u.top_keywords).filter((k) => k.cluster === gap.cluster).slice(0, 6).map((k) => str(k.keyword));
    const add = Math.round(num(gap.available_clicks)! * Math.max(0, (num(uni.median_share) ?? 0) - num(gap.brand_share)!));
    actions.push({
      id: aid(), title: `Build the brand's presence in “${str(gap.cluster)}” — the largest gap to the leader`,
      detail: `“${str(gap.cluster)}” holds ${int(gap.monthly_volume)} searches a month (${pc(gap.share_of_universe, 0)} of category demand, estimate). ${str(gap.leader)} takes ${pc(gap.leader_share)} of its available clicks; ${c.brand} takes ${pc(gap.brand_share, 2)}.`,
      how_to: [
        `1. Search the head keywords of this sub-category${kwsIn.length ? ` (${kwsIn.map((k) => `“${k}”`).join(", ")})` : ""} in ${ctx.geo.primary.name} and record the page type that ranks in the top 5 for each (comparison list, category page, guide, tool).`,
        `2. Decide the hub page on ${domain || "the brand site"} for the sub-category and make it that page type — a category or comparison hub that covers the whole topic, not a single product page.`,
        "3. Brief supporting pages for each secondary and long-tail keyword in the sub-category, each linking to the hub with the keyword as anchor text.",
        "4. Add the proof the leaders show (specifications table, prices, reviews, FAQs with schema) to the hub.",
        "5. Hand the keyword list to the keyword-selection agent's output and the page plan to the on-page agent — they set the exact targets and briefs.",
      ].join("\n"),
      workstream: "content", owner: "seo", cluster: str(gap.cluster), keywords: kwsIn, effort_hours: 24,
      impact: { metric: "clicks per month if the brand reached the category median share in this sub-category", value: add, low: Math.round(add * 0.3), high: add, basis: "estimated" },
      priority: 1, journey_stage: "consideration", evidence_ids: ids(eKw, eShare),
    });
  }
  const pubs = leaders.filter((l) => l.kind === "publisher").slice(0, 4);
  if (pubs.length) {
    actions.push({
      id: aid(), title: `Get ${c.brand} properly represented on the publishers that hold the category's clicks`,
      detail: `${pubs.map((p) => `${str(p.domain)} (${pc(p.share)})`).join(", ")} together hold ${pc(pubs.reduce((s, p) => s + (num(p.share) ?? 0), 0))} of available category clicks (estimate). A searcher who never reaches the brand site still meets the brand there.`,
      how_to: [
        `1. On each of ${pubs.map((p) => str(p.domain)).join(", ")}: find the brand's product listing and comparison pages; note missing models, wrong prices or specifications, missing images and missing links to the brand site.`,
        "2. Send each publisher's editorial or listings team a corrected specification sheet, current prices, press images and the canonical product URL for every model.",
        "3. Offer what editors want: a review unit or sample, a named spokesperson, original data they can cite.",
        "4. Ask for inclusion in their ‘best’ and comparison lists where the brand qualifies, and for the brand name to link to the product page.",
        "5. Log each listing and link won; the backlinks agent tracks them.",
      ].join("\n"),
      workstream: "authority", owner: "pr", effort_hours: 16, impact: { metric: "share of available category clicks held by these publishers", value: Number(pubs.reduce((s, p) => s + (num(p.share) ?? 0), 0).toFixed(4)), basis: "estimated" },
      priority: 2, journey_stage: "consideration", evidence_ids: ids(eShare, eKw),
    });
  }
  const tracking = rec(site.tracking);
  if (num(pack.pages_crawled) && tracking.ga4 == null && tracking.gtm == null) {
    actions.push({
      id: aid(), title: "Install GA4 (or Tag Manager) on the brand site",
      detail: `No GA4 or Google Tag Manager signature was found in the HTML of the ${int(pack.pages_crawled)} pages read. Without it organic sessions, engagement and conversions cannot be measured for this campaign.`,
      how_to: "1. Create or open the GA4 property for the site and copy its measurement ID (G-XXXXXXXXXX).\n2. Add the Google tag to every page template's <head> (or publish it through Google Tag Manager).\n3. Mark the enquiry / purchase event as a key event.\n4. Check Realtime in GA4, then connect GA4 in Connect accounts.",
      workstream: "tracking", owner: "developer", effort_hours: 3, impact: null, priority: 1, evidence_ids: ids(eCrawl),
    });
  }
  if (readPeers && withLocator === readPeers && !recs(rec(site.key_pages).store_locator).length && num(pack.pages_crawled)) {
    actions.push({
      id: aid(), title: "Add a dealer / store locator that search engines can read",
      detail: `All ${readPeers} listed competitors read link a dealer or store locator from the home page; none was found among the ${int(pack.pages_crawled)} pages read on the brand site.`,
      how_to: "1. Create one indexable page per city or outlet (name, address, phone, opening hours, map, the products available there).\n2. Add a locator hub that links to every outlet page and link the hub from the main navigation.\n3. Mark each outlet page up with LocalBusiness schema.\n4. Submit the new URLs in the XML sitemap.",
      workstream: "local", owner: "developer", effort_hours: 20, impact: null, priority: 3, journey_stage: "local action", evidence_ids: ids(eCrawl, ePeers),
    });
  }
  if (!hasUniverse && !c.is_demo) {
    actions.push({
      id: aid(), title: "Add a keyword-volume source so the category can be sized",
      detail: "Neither DataForSEO nor Ahrefs could be read for this brand, so the organic universe, the category leaders and the brand's share are not available.",
      how_to: "1. Open Settings → Keys and add a DataForSEO login and API password (or an Ahrefs API key); check the account has credit and the plan includes the Labs / Keywords Explorer endpoints.\n2. Make sure the brief has 5–10 seed keywords that describe the category.\n3. Re-run this agent — every volume it then shows is labelled as a third-party estimate.",
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 1, evidence_ids: [],
    });
  }

  const cms = recs(site.cms);
  const output: Rec = {
    summary,
    brand: brandDesc,
    category: {
      name: c.category || "", dynamics: dyn, seasonality: season, seasonality_basis: u.seasonality_basis ?? null, search_behaviour: behaviourLines, search_types: behaviour, subcategories: subcats, top_keywords: recs(u.top_keywords),
      brand_demand: u.brand_demand ?? null,
    },
    products, audiences,
    universe: uni,
    leaders: leaders.map((l) => ({ ...l, what_works: strs(l.what_works, 8, 400) })),
    what_works: works,
    headroom,
    site: {
      pages_crawled: num(pack.pages_crawled) ?? 0, cms_detected: cms.length ? str(cms[0].name) : null, cms_note: cms.length ? `${cms.map((x) => `${str(x.name)} (${int(x.pages)} pages)`).join(", ")} — signature found in the HTML` : num(pack.pages_crawled) ? "no known platform signature in the HTML" : "site not read",
      cms_in_brief: c.platform?.cms ?? null, method: str(pack.method) || "none", home, schema_types: strs(site.schema_types, 20, 60), tracking, conversion_paths: recs(site.conversion_paths).slice(0, 8), key_pages: rec(site.key_pages),
      price_band: recs(site.price_band), link_graph: rec(site.link_graph), words_total: num(site.words_total), landing_page: rec(pack.landing_page),
    },
    peers: peers.map((p) => ({ name: p.name, url: p.url, pages_crawled: p.pages_crawled, title: p.title, h1: p.h1, ctas: p.ctas, has_store_locator: p.has_store_locator, lead_forms: p.lead_forms })),
    sources: recs(pack.sources).slice(0, 30).map((s) => ({ url: str(s.url, 300), title: str(s.title, 200) })),
    notes: strs(u.notes, 6, 400),
    is_demo_data: c.is_demo,
    narrative_mode: mode,
    actions, evidence,
    coverage: { sources, gaps: [...new Set(gaps)] },
  };

  const bd = brandDesc;
  const md = [
    `# Brand and category intelligence — ${c.brand}`,
    `_${c.category || "Category not stated"} · ${c.geography || "geography not stated"} · site: ${num(pack.pages_crawled) ? `${int(pack.pages_crawled)} pages read (${str(pack.method)})` : "not read"} · keyword set: ${hasUniverse ? `${str(uni.source)}${c.is_demo ? " (synthetic demo world)" : ""}` : "not available"}. Search volumes, competitor positions and every share built on them are third-party estimates; the crawl and Search Console are first-party._`,
    `## Summary\n${summary}`,
    `## The brand\n${bullets([`**What it sells:** ${str(bd.what_it_sells, 500)}`, `**To whom:** ${str(bd.to_whom, 500)}`, `**Where:** ${str(bd.where, 300)}`, `**Price position:** ${str(bd.price_position, 400)}`, `**How it describes itself:** ${str(bd.self_description, 500)}`])}`
      + (products.length ? `\n\n${mdTable(["Product", "Price on site", "Page"], products.slice(0, 6).map((p) => [p.name, p.price != null ? `${p.currency ?? ""} ${int(p.price)}` : "not shown", p.url]))}` : "")
      + (num(pack.pages_crawled) ? `\nSite facts from the crawl: platform ${str((output.site as Rec).cms_detected) || "not identified"}${c.platform?.cms ? ` (brief says ${c.platform.cms})` : ""}; schema types ${strs(site.schema_types, 8, 40).join(", ") || "none found"}; ${int(rec(site.forms).lead)} lead form(s); ${recs(site.conversion_paths).length} conversion path(s) found.` : ""),
    audiences.length ? `## Audiences for organic search\n${bullets(audiences.slice(0, 5))}` : "",
    `## The category in search\n${tSub ? mdTable(["Sub-category", "Monthly searches", "Share of demand", "Brand share", "Leader"], subcats.slice(0, 8).map((s) => [str(s.cluster), int(s.monthly_volume), pc(s.share_of_universe, 0), pc(s.brand_share, 2), str(s.leader)])) : "No category keyword set is available, so sub-categories and demand cannot be mapped.\n"}`
      + (behaviourLines.length ? `\n**How people search**\n\n${bullets(behaviourLines.slice(0, 6))}` : "")
      + (dyn.length ? `\n\n**Dynamics**\n\n${bullets(dyn.slice(0, 6))}` : ""),
    leaders.length ? `## Who leads the category in organic search\n${mdTable(["Domain", "Kind", "Share of available clicks", "Top 3", "Top 10"], leaders.slice(0, 8).map((l) => [str(l.domain), str(l.kind), pc(l.share), int(l.top3), int(l.top10)]))}\n${bullets(leaders.slice(0, 4).map((l) => `**${str(l.name)}** — ${strs(l.what_works, 3, 220).join("; ")}.`))}` : `## Who leads the category in organic search\nNot available: ${hasUniverse ? "the keyword source returned no rankings by domain." : "there is no category keyword set to rank domains on."}`,
    `## Size of the organic universe\n${hasUniverse ? `${tUni}\n${str(uni.method, 700)} CTR curve: ${str(uni.curve_basis, 220)}.${isRec(uni.brand_clicks_observed) ? ` For comparison, Search Console shows ${int(uni.brand_clicks_observed.monthly_clicks)} clicks a month on ${int(uni.brand_clicks_observed.keywords_matched)} of these keywords (observed).` : ""}`
      : `Not available. ${isRec(uni.gsc_floor) ? `What is known from Search Console alone: ${int(uni.gsc_floor.queries)} non-brand queries bring about ${int(uni.gsc_floor.monthly_clicks)} clicks from ${int(uni.gsc_floor.monthly_impressions)} impressions a month — a floor on demand, not its size.` : "Search Console is not connected either, so not even a floor can be stated."}`}`,
    hasUniverse ? `## Headroom\n${num(headroom.to_median_clicks) != null ? bullets([`At the category median share (${pc(uni.median_share)}): about **${int(headroom.to_median_clicks)}** more clicks a month.`, `At the leader's share (${pc(uni.leader_share)}): about **${int(headroom.to_leader_clicks)}** more clicks a month.`, "Both are estimates on today's demand; they are ceilings to plan against, not forecasts."]) : "Headroom cannot be computed without rankings by domain."}` : "",
    works.length ? `## What works on the organic front in this category\n${bullets(works.slice(0, 7))}` : "",
    `## Sources\n${bullets(sources) || "None could be read."}`,
    output.coverage && (output.coverage as { gaps: string[] }).gaps.length ? `## What could not be read\n${bullets((output.coverage as { gaps: string[] }).gaps.slice(0, 7))}` : "",
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode };
}
