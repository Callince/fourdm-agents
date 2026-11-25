import type { AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, mdTable, obj } from "../shared";
import { tx } from "../../db";
import { dfs } from "../../providers";
import { LOCAL_COLS, actionsMd, fitDoc, opt, brandTerms, builders, bulkInsert, coverage, directivesFor, ensureDemoRows, entities, narrate, narrativeMd, numS, ownCrawl, pathOf, pctS, planOf, providerGate, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 10 — Location SEO. A location × service grid from local / maps results pages into `local_rows`, scored in
 * pandas against competitors and the category average. Everything is a recommendation: the app never edits a
 * Business Profile, replies to a review or submits a citation.
 */

type Loc = { location: string; score: number | null; pack_presence: number | null; avg_rank: number | null; rating: number | null; reviews: number | null; has_page: boolean | null; gaps: string[]; demand_impressions?: number | null };
type Card = { entity: string; is_brand: boolean; score: number | null; components: Record<string, number | null>; raw: Rec };
type Out = { has_data: boolean; locations: Loc[]; scorecard: Card[]; category_avg: { score: number; entities: number; components: Record<string, number | null> } | null; missing_pages: Rec[]; grid: Rec[]; weights: Record<string, number>; keywords: string[]; presence_no_visibility: Rec[]; demand_no_page: Rec[]; cells?: number };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, t = ctx.tenantId;
  const cov = coverage();
  const B = builders("LO");
  const P = providerGate(ctx, cov);
  const { brand, competitors } = entities(ctx, 0);
  const months = campaignMonths(c);
  const capC = c.depth === "deep" ? 15 : 6, capK = c.depth === "deep" ? 6 : 4;
  const cities = ctx.geo.cities.slice(0, capC);
  if (ctx.geo.cities.length > capC) ctx.log(`Depth '${c.depth}': ${capC} of ${ctx.geo.cities.length} locations checked.`);
  if (!cities.length) cov.gap("The brief names no cities or areas, so there is no location grid to build. Add the priority locations to the geography in the brief (e.g. “India — Pune, Mumbai”).");
  const portfolio = asArr(obj(ctx.prior.keywords?.output).portfolio).map(obj);
  if (!ctx.prior.keywords) cov.gap("The keyword portfolio is not available, so the local services to check come from the seed keywords and the category.");

  // ── 1. collect ──
  let services: string[] = [];
  if (c.is_demo) {
    await ensureDemoRows(ctx, "local_rows");
    cov.source("demo local results derived from the demo world (synthetic)");
  } else if (cities.length) {
    services = await ctx.py<string[]>("local_keywords", { portfolio, cities: ctx.geo.cities, seeds: c.seed_keywords, category: c.category, cap: capK });
    ctx.log(`Location grid: ${cities.length} locations × ${services.length} services (${services.join(", ")}) — maps and local-pack results for each.`);
    const rows: Rec[] = [];
    const terms = brandTerms(c).map((x) => x.toLowerCase());
    const mine = (domain: string, title: string) => (!!brand.domain && (domain === brand.domain || domain.endsWith(`.${brand.domain}`))) || terms.some((x) => title.toLowerCase().includes(x));
    const dom = (v: unknown) => asStr(v).toLowerCase().replace(/^www\./, "");
    outer: for (const kw of services)
      for (const city of cities) {
        const q = `${kw} in ${city}`;
        const base = { location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code };
        const m = await P.call("dataforseo", "maps results", () => dfs<{ items?: Rec[] }>(t, "/v3/serp/google/maps/live/advanced", { keyword: q, ...base, depth: 20 }));
        if (P.down("dataforseo")) break outer;
        for (const it of m?.result?.[0]?.items ?? []) {
          const title = asStr(it.title, 200), d = dom(it.domain), rating = obj(it.rating);
          if (title) rows.push({ location: city, keyword: kw, kind: "maps", business: title, domain: d, is_brand: mine(d, title), rank: asNum(it.rank_absolute) ?? asNum(it.rank_group), rating: asNum(rating.value), reviews: asNum(rating.votes_count), source: "dataforseo" });
        }
        const o = await P.call("dataforseo", "local pack and organic results", () => dfs<{ items?: Rec[] }>(t, "/v3/serp/google/organic/live/advanced", { keyword: q, ...base, device: "mobile", depth: 20 }));
        for (const it of o?.result?.[0]?.items ?? []) {
          const type = asStr(it.type), title = asStr(it.title, 200), d = dom(it.domain), rating = obj(it.rating);
          if (type === "local_pack" && title) rows.push({ location: city, keyword: kw, kind: "pack", business: title, domain: d, is_brand: mine(d, title), rank: asNum(it.rank_group), rating: asNum(rating.value), reviews: asNum(rating.votes_count), source: "dataforseo" });
          else if (type === "organic" && d) rows.push({ location: city, keyword: kw, kind: "organic", business: title, domain: d, is_brand: mine(d, ""), rank: asNum(it.rank_group), rating: null, reviews: null, source: "dataforseo" });
        }
      }
    if (rows.length) {
      await tx([t], (q) => q.q(`delete from local_rows where campaign_id = $1 and source = 'dataforseo'`, [c.id]));
      await bulkInsert(t, "local_rows", LOCAL_COLS, rows, { campaign_id: c.id });
      ctx.log(`${rows.length} local result rows stored.`);
    }
  }
  cov.gap("Google Business Profile is not connected to this app, so profile completeness (categories, services, products, photos, posts, questions), review recency and reply rate are not measured — they are in the plan as checks for a person.");
  cov.gap("Consistency of name, address and phone across directories (citations) is not measured; the scorecard shows it as “—” and gives it no weight.");

  // ── 2. context: own location pages, demand by city ──
  const crawl = await ownCrawl(t, c.id);
  if (!crawl.pages) cov.gap("The site crawl has not run (Technical SEO agent), so whether a page exists for each location is not known.");
  else cov.source(`site crawl (${crawl.pages} pages)`);
  const demand = cities.length
    ? await tx([t], (q) => q.q<{ location: string; impressions: number; clicks: number; position: number | null }>(
        `select c.city "location", coalesce(sum(g.impressions), 0)::float8 impressions, coalesce(sum(g.clicks), 0)::float8 clicks, (sum(g.position * g.impressions) / nullif(sum(g.impressions), 0))::float8 "position"
         from unnest($2::text[]) c(city) left join gsc_rows g on g.tenant_id = $1 and g.search_type = 'web' and g.date >= current_date - 90 and g.query ~* ('(^|[^a-z])' || c.city || '([^a-z]|$)') group by 1`, [t, cities.map((x) => esc(x.toLowerCase()))]))
    : [];
  const gscN = (await tx([t], (q) => q.one<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1`, [t])))?.n ?? 0;
  if (!gscN) cov.gap("Search Console is not connected, so demand for queries naming each city is not known.");
  else cov.source("Search Console queries naming each city (last 90 days)");
  const demandBy = demand.map((d) => ({ ...d, location: cities.find((x) => esc(x.toLowerCase()) === d.location) ?? d.location, impressions: Math.round(d.impressions), clicks: Math.round(d.clicks) }));
  const { path, rows: nRows } = await ctx.csv(`select location, keyword, kind, business, domain, is_brand, rank, rating, reviews, source from local_rows where campaign_id = $1`, [c.id]);
  if (!nRows && !c.is_demo && cities.length) cov.gap(`Local and maps results could not be read for ${c.brand}${P.reason("dataforseo") ? ` (DataForSEO — ${P.reason("dataforseo")})` : ""}, so local pack presence, map rank, ratings and reviews are not measured and no location score is given.`);
  const a = await ctx.py<Out>("local_analyse", { path, brand: c.brand, brand_domain: brand.domain, competitors, cities, own_paths: crawl.pages ? crawl.ok.map((p) => pathOf(p.url)) : null, demand: gscN ? demandBy : [] });
  const basis = c.is_demo ? "synthetic demo results" : "results-page snapshot (DataForSEO)";
  const me = a.scorecard.find((s) => s.is_brand);
  const nServ = a.keywords.length || services.length;

  // ── 3. actions ──
  const eGrid = a.has_data ? B.ev("local", `local_rows where campaign_id = '${c.id}'`, `${nRows} result rows: ${a.locations.length} locations × ${nServ} services; ${basis}`) : null;
  const eCrawl = crawl.pages ? B.ev("crawl", "crawl_pages (own site) matched on the city name in the URL", `${a.locations.filter((l) => l.has_page).length} of ${a.locations.length} locations have a page`) : null;
  const eRule = directivesFor(ctx, "local")[0] ? B.ev("doc", "algorithms.directives.local", directivesFor(ctx, "local")[0]) : null;
  const evs = (...ids: (string | null)[]) => ids.filter((x): x is string => !!x);
  const weak = a.locations.filter((l) => l.pack_presence != null && l.pack_presence < 0.5);
  if (weak.length)
    B.act({
      title: `Audit and complete the Business Profile in ${weak.map((l) => l.location).join(", ")}`,
      detail: weak.map((l) => `${l.location}: in the local pack for ${pctS(l.pack_presence)} of services${l.avg_rank != null ? `, average map rank ${numS(l.avg_rank, 1)}` : ", no map listing in the first 20"}`).join("; ") + `. ${basis}.`,
      how_to: [
        "For each location open the Google Business Profile manager and confirm a verified profile exists at the real address (create and verify one where there is none — only for a real, staffed location).",
        "Set the primary category to the one the pack leaders use for the service, and add every secondary category that truly applies.",
        "Fill services and products with the names customers search for; add opening hours, phone, the location page URL (not the home page) and appointment link.",
        "Upload at least 10 real photos of the outlet, staff and products; add one post a week and answer every question in Q&A.",
        "Record the date of each change so the next run of this agent can be read against it. The app does not edit the profile — a person does.",
      ],
      workstream: "local", owner: "seo", effort_hours: weak.length * 2, priority: 1, journey_stage: "local action",
      impact: { metric: "locations in the local pack for under half the services", value: weak.length, basis: c.is_demo ? "estimated" : "observed" }, evidence_ids: evs(eGrid, eRule),
    });
  const lowRev = a.locations.filter((l) => l.gaps.some((g) => /reviews against|Rating/.test(g)));
  if (lowRev.length)
    B.act({
      title: `Start a review programme in ${lowRev.map((l) => l.location).join(", ")}`,
      detail: lowRev.map((l) => `${l.location}: ${l.gaps.filter((g) => /reviews against|Rating/.test(g)).join("; ")}`).join(". ") + ".",
      how_to: [
        "Create the short review link for each profile (Business Profile → Ask for reviews) and print it as a QR code for the counter and the delivery / service handover sheet.",
        "Ask every customer at the moment of delivery or service completion; follow up once by SMS or WhatsApp within 48 hours with the link.",
        "Never offer a discount or gift for a review and never ask only happy customers — both break Google's review policy.",
        "Have the outlet manager reply to every review within two working days: thank, answer the specific point, and for a complaint give a named contact. Draft replies are written by a person; the app does not post them.",
        "Track reviews gained per outlet per month against the pack leader's count in this document.",
      ],
      workstream: "local", owner: "seo", effort_hours: 6 + lowRev.length, priority: 2, journey_stage: "local action",
      impact: { metric: "locations behind the leader on reviews or rating", value: lowRev.length, basis: c.is_demo ? "estimated" : "observed" }, evidence_ids: evs(eGrid),
    });
  if (a.missing_pages.length)
    B.act({
      title: `Create a location page for ${a.missing_pages.map((m) => m.location).join(", ")}`,
      detail: a.missing_pages.map((m) => `${m.location}${asNum(m.demand_impressions) ? ` — ${numS(m.demand_impressions)} Search Console impressions in 90 days for queries naming the city` : ""}`).join("; ") + ". No page for these cities was found in the crawl.",
      how_to: [
        "Create one URL per location under the existing pattern (e.g. /dealers/<city>), linked from the store locator and the footer.",
        "Unique content on each: the outlet's address, phone, hours, map embed, staff or outlet photos, the services offered there, local offers, directions from two landmarks, and two or three local customer reviews.",
        "Title: “<Service> in <City> | <Brand>”; one H1 with the city; a short FAQ answering the questions asked in that city.",
        "Add the LocalBusiness markup from the local-schema action and link the page from the Business Profile.",
        "Do not publish a city page with only the city name swapped — that is a doorway page under Google's spam policies.",
      ],
      workstream: "local", owner: "writer", effort_hours: a.missing_pages.length * 4, priority: 1, journey_stage: "local action",
      impact: { metric: "search impressions for queries naming these cities (90 days)", value: a.missing_pages.reduce((s, m) => s + (asNum(m.demand_impressions) ?? 0), 0) || null, basis: "observed" }, evidence_ids: evs(eCrawl),
    });
  if (a.presence_no_visibility.length)
    B.act({
      title: `Strengthen the existing location pages for ${a.presence_no_visibility.map((p) => p.location).join(", ")}`,
      detail: `A page exists for ${a.presence_no_visibility.map((p) => p.location).join(", ")} but the brand is in no local pack there for the services checked.`,
      how_to: [
        "Open each page and check it against the unique-content list: address, phone, hours, map, photos, services at that outlet, local reviews, directions.",
        "Make the name, address and phone on the page identical — character for character — to the Business Profile.",
        "Link the page from the Business Profile's website field and from the nearest city-level pages on the site.",
        "Earn two or three local links per city: the local dealer association, a city news site covering the outlet opening, a local event or charging-point partner.",
      ],
      workstream: "local", owner: "writer", effort_hours: a.presence_no_visibility.length * 3, priority: 2, journey_stage: "local action",
      impact: { metric: "locations with a page and no pack visibility", value: a.presence_no_visibility.length, basis: c.is_demo ? "estimated" : "observed" }, evidence_ids: evs(eGrid, eCrawl),
    });
  if (cities.length) {
    B.act({
      title: "Add LocalBusiness markup to every location page",
      detail: `${cities.length} locations in scope. Markup that matches the Business Profile helps engines connect the page, the profile and the brand. Whether it is present today is in the Technical SEO agent's schema table.`,
      how_to: [
        `Add this JSON-LD to each location page, filled with that outlet's real details:\n<script type="application/ld+json">\n{"@context":"https://schema.org","@type":"LocalBusiness","name":"${c.brand} — <City>","url":"https://${brand.domain}/<location-page>","telephone":"<outlet phone>","address":{"@type":"PostalAddress","streetAddress":"<street>","addressLocality":"<City>","addressRegion":"<State>","postalCode":"<PIN>","addressCountry":"${ctx.geo.primary.code}"},"geo":{"@type":"GeoCoordinates","latitude":<lat>,"longitude":<lng>},"openingHoursSpecification":[{"@type":"OpeningHoursSpecification","dayOfWeek":["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"],"opens":"10:00","closes":"19:00"}],"parentOrganization":{"@type":"Organization","name":"${c.brand}","url":"https://${brand.domain}"}}\n</script>`,
        "Every value must match what is visible on the page and what the Business Profile shows.",
        "Validate each page in the Rich Results Test and fix any error before release.",
      ],
      workstream: "local", owner: "developer", effort_hours: 4, priority: 3, impact: { metric: "location pages with LocalBusiness markup", value: cities.length, basis: "assumed" }, evidence_ids: evs(eCrawl, eRule),
    });
    B.act({
      title: "Audit and correct name, address and phone across directories",
      detail: "Citation consistency is not measured by this app. A mismatch between the site, the Business Profile and the main directories is a common reason a real outlet does not show.",
      how_to: [
        "Write down the one correct name, address and phone for each outlet (as on the Business Profile).",
        "Search “<brand> <city>” and the outlet's phone number; list every directory and map listing that appears (Google, Bing Places, Apple Maps, Justdial, Sulekha, IndiaMART and category directories).",
        "Claim each listing and correct it; remove duplicates and closed outlets.",
        "Add Bing Places and Apple Business Connect listings where missing.",
      ],
      workstream: "local", owner: "seo", effort_hours: cities.length * 1.5, priority: 3, impact: null, evidence_ids: [],
    });
  }
  const nProg = portfolio.filter((p) => p.kw_type === "programmatic").length;
  if (ctx.geo.cities.length >= 8 || nProg >= 12)
    B.act({
      title: "Build location pages from one template with outlet-level data",
      detail: `${ctx.geo.cities.length} locations in the brief and ${nProg} programmatic keywords in the portfolio — too many pages to write by hand, so a template fed by real outlet data is the scalable route.`,
      how_to: [
        "Hold outlet data in one source (address, phone, hours, coordinates, services, stock or price where it differs, staff, photos, reviews).",
        "Design one template that prints only real, differing data per location; a page with no outlet data is not generated.",
        "Each page must carry at least three blocks that differ by city (outlet details, local reviews, local price or offer, directions) — otherwise it is a doorway page.",
        "Generate, review a sample of ten by hand, then release in batches and watch indexing in Search Console.",
      ],
      workstream: "local", owner: "developer", effort_hours: 24, priority: 3, impact: { metric: "locations covered by a page", value: ctx.geo.cities.length, basis: "assumed" }, evidence_ids: evs(eCrawl),
    });

  // ── 4. the reading + document ──
  const leadCard = [...a.scorecard].filter((s) => !s.is_brand && s.score != null).sort((x, y) => (y.score ?? 0) - (x.score ?? 0))[0];
  const rulesN: Narrative = a.has_data
    ? {
        summary: `${c.brand} scores ${numS(me?.score, 1)} out of 100 on location SEO across ${a.locations.length} locations and ${nServ} services, against a category average of ${numS(a.category_avg?.score, 1)}${leadCard ? ` and ${numS(leadCard.score, 1)} for ${leadCard.entity}, the strongest competitor` : ""} (${basis}). ` +
          `The score is a weighted mean of local pack presence (${a.weights.pack}), map rank (${a.weights.rank}), reviews (${a.weights.reviews}), rating (${a.weights.rating}) and location pages (${a.weights.pages}); citations are not measured.`,
        insights: [
          ...(me ? [`Brand components: pack ${numS(me.components.pack, 0)}, rank ${numS(me.components.rank, 0)}, reviews ${numS(me.components.reviews, 0)}, rating ${numS(me.components.rating, 0)}, pages ${numS(me.components.pages, 0)}; category average: pack ${numS(a.category_avg?.components.pack, 0)}, rank ${numS(a.category_avg?.components.rank, 0)}, reviews ${numS(a.category_avg?.components.reviews, 0)}, rating ${numS(a.category_avg?.components.rating, 0)}.`] : []),
          ...(a.locations.length ? [`Strongest location: ${a.locations[0].location} (${numS(a.locations[0].score, 1)}); weakest: ${a.locations[a.locations.length - 1].location} (${numS(a.locations[a.locations.length - 1].score, 1)}).`] : []),
          ...(a.presence_no_visibility.length ? [`A page exists but there is no pack visibility in ${a.presence_no_visibility.map((p) => p.location).join(", ")}.`] : []),
          ...(a.missing_pages.length ? [`No location page found for ${a.missing_pages.map((m) => m.location).join(", ")}.`] : []),
          ...a.locations.filter((l) => l.gaps.length).slice(0, 3).map((l) => `${l.location}: ${l.gaps.slice(0, 2).join("; ")}.`),
        ],
        risks: ["Local results differ by where the searcher stands; a city-level snapshot is an average view, not every searcher's.", "Templated city pages with no unique content are doorway pages under Google's spam policies."],
        next: B.actions.slice(0, 6).map((x) => x.title),
      }
    : { summary: cities.length ? `Local results could not be read for ${c.brand}, so no location score is given. ${cov.out().gaps.find((g) => /Local and maps/.test(g)) ?? ""} What is known: ${crawl.pages ? `${a.locations.filter((l) => l.has_page).length} of ${cities.length} locations have a page on the site` : "the site crawl has not run"}${gscN ? `; Search Console shows ${numS(demandBy.reduce((s, d) => s + d.impressions, 0))} impressions in 90 days for queries naming the cities` : ""}.` : "The brief names no cities, so there is no location grid.",
        insights: [...a.locations.map((l) => `${l.location}: ${l.has_page == null ? "page not checked" : l.has_page ? "has a page" : "no page found"}${l.demand_impressions != null ? `, ${numS(l.demand_impressions)} impressions for city queries` : ""}.`).slice(0, 6), "Connect DataForSEO to read the local pack and map results for each city."], risks: [], next: B.actions.slice(0, 5).map((x) => x.title) };
  const llm = a.has_data ? await narrate(ctx, "You are the location-SEO specialist. Everything is a recommendation for a person; the app never edits a profile or replies to a review.", {
    data_basis: basis, weights: a.weights, scorecard: a.scorecard.map((s) => ({ entity: s.entity, is_brand: s.is_brand, score: s.score, components: s.components })), category_average: a.category_avg, locations: a.locations, presence_but_no_visibility: a.presence_no_visibility, locations_without_page: a.missing_pages, directives_from_algorithm_agent: directivesFor(ctx, "local"),
  }) : null;
  const n = llm ?? rulesN;
  const output = {
    has_data: a.has_data, basis, locations: a.locations, scorecard: a.scorecard, category_avg: a.category_avg, missing_pages: a.missing_pages, grid: a.grid, weights: a.weights, services: a.keywords.length ? a.keywords : services,
    presence_no_visibility: a.presence_no_visibility, demand_no_page: a.demand_no_page, demand_by_city: gscN ? demandBy : [], not_measured: ["Business Profile completeness", "review recency and reply rate", "citation (name / address / phone) consistency", "local backlinks"],
    narrative: n, plan: planOf(B.actions, months), actions: B.actions, evidence: B.evidence, coverage: cov.out(),
  };
  const comp = (v: number | null | undefined) => (v == null ? "—" : numS(v, 0));
  const md = fitDoc([
    `# Location SEO — ${c.brand}`,
    narrativeMd(n),
    a.scorecard.length ? `## Scorecard: brand, competitors and the category average\n\n${mdTable(["", "Score", "Pack", "Map rank", "Reviews", "Rating", "Pages", "Citations"], [...a.scorecard.map((s) => [s.is_brand ? `**${s.entity}**` : s.entity, numS(s.score, 1), comp(s.components.pack), comp(s.components.rank), comp(s.components.reviews), comp(s.components.rating), comp(s.components.pages), "—"]), ...(a.category_avg ? [["Category average", numS(a.category_avg.score, 1), comp(a.category_avg.components.pack), comp(a.category_avg.components.rank), comp(a.category_avg.components.reviews), comp(a.category_avg.components.rating), comp(a.category_avg.components.pages), "—"]] : [])])}\n` +
      `Each component is 0–100. Pack = share of location × service searches where the entity is in the local pack; map rank = average rank in the first 20 map results (absent = 21); reviews = review volume on a log scale against the largest profile; rating = 3.0–5.0 stars mapped to 0–100; pages = locations with a page (for competitors: a page of theirs ranks for the city query). ${basis}.` : "",
    a.locations.length ? `## By location\n\n${mdTable(["Location", "Score", "In the pack", "Avg map rank", "Rating", "Reviews", "Page", "Search demand (90 d impressions)", "Gaps"], a.locations.map((l) => [l.location, numS(l.score, 1), pctS(l.pack_presence), numS(l.avg_rank, 1), numS(l.rating, 1), numS(l.reviews), l.has_page == null ? "not checked" : l.has_page ? "yes" : "no", numS(l.demand_impressions), l.gaps.slice(0, 2).join("; ") || "—"]))}` : "",
    opt(a.grid.length ? `## Location × service grid (brand's map rank; leader)\n\n${mdTable(["Location", ...a.keywords], a.locations.map((l) => [l.location, ...a.keywords.map((k) => { const g = a.grid.find((x) => x.location === l.location && x.keyword === k); return g ? `${g.brand_rank == null ? "not in top 20" : `#${g.brand_rank}`}${g.in_pack ? " (pack)" : ""} · ${asStr(g.leader)}` : "—"; })]))}` : "", 3),
    opt(a.presence_no_visibility.length || a.missing_pages.length ? `## Where to act first\n\n${[...a.presence_no_visibility.map((p) => `- **${p.location}** — ${p.why}.`), ...a.missing_pages.map((m) => `- **${m.location}** — ${m.why}${asNum(m.demand_impressions) ? ` (${numS(m.demand_impressions)} impressions for city queries in 90 days)` : ""}.`)].join("\n")}` : "", 1),
    `## Plan — every step is for a person to carry out\n\n${actionsMd(B.actions, 110) || "- Add the priority cities to the brief, then run this agent again."}`,
    `## Not measured\n\n${cov.out().gaps.map((g) => `- ${g}`).join("\n")}`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
