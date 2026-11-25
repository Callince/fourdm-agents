import type { AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, mdTable, obj } from "../shared";
import { tx } from "../../db";
import { dfs } from "../../providers";
import { actionsMd, fitDoc, opt, brandTerms, builders, coverage, directivesFor, entities, narrate, narrativeMd, numS, planOf, providerGate, short, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 16 — E-E-A-T, entity and brand reputation. Trust signals are read from the stored site crawl
 * (`crawl_pages`, filled by the Technical agent — it may be empty), the brand results page from stored SERP
 * rows, reviews from the local results. A signal that could not be read is "not measured", never a fail.
 */

type Signal = { signal: string; status: "pass" | "warn" | "fail"; note: string; urls: string[]; weight: number };
type Check = { check: string; status: "pass" | "warn" | "fail"; note: string; profiles?: string[] };
type SerpKw = { keyword: string; results: { rank: number; domain: string; title: string; kind: string; negative: boolean }[]; own_top10: number; owns_position_1: boolean; competitors_top10: number; negative_results: { rank: number; domain: string; title: string; kind: string; negative: boolean }[]; knowledge_panel: boolean | null; features: string[] };
type Out = { site_signals: Signal[]; entity: Check[]; crawl_pages: number; brand_serp: { measured: boolean; keywords: SerpKw[] }; reviews: (Rec & { platform: string; rating: number | null; count: number | null; vs_competitors: Rec[] })[]; scorecard: { entity: string; is_brand: boolean; score: number | null; signals: Record<string, number | null>; signals_measured: number; signals_total: number }[]; site_score: number | null };

const FIX: Record<string, { owner: "writer" | "developer" | "seo" | "pr"; hours: number; steps: string[] }> = {
  "About page": { owner: "writer", hours: 4, steps: ["Publish /about: who founded the company and when, where it operates, registration and licence details, leadership with photos and short bios, and what the company is known for.", "Link it from the footer of every page.", "Add the facts that third parties can verify (awards, certifications, press) with links to the source."] },
  "Contact page with address or phone": { owner: "writer", hours: 2, steps: ["Publish /contact with the registered address, a staffed phone number, a support email and response hours.", "Use the same name, address and phone as the Business Profile.", "Link it from the header or footer of every page."] },
  "Named authors on content": { owner: "writer", hours: 10, steps: ["Give every guide and article a visible byline and a 'reviewed by' line where a specialist checked it.", "Create an author page per person at /authors/<name>: role, qualifications, years of experience, links to their profiles.", "Add Person markup (name, jobTitle, sameAs) on the author page and reference it as `author` in each article's Article markup.", "Do not invent authors — use the people who actually write and review the content."] },
  "Editorial or review policy": { owner: "writer", hours: 3, steps: ["Publish a short page stating how content is researched, who reviews it, how often it is updated and how to report an error.", "For product or comparison content, state how products are tested and whether the brand's own products are included.", "Link it from every article footer."] },
  "Privacy policy and terms": { owner: "seo", hours: 2, steps: ["Publish current privacy policy, terms, warranty and refund pages.", "Link them from the footer of every page."] },
  "Certifications, awards or approvals": { owner: "writer", hours: 4, steps: ["Collect every certification, approval and award the company holds, with the issuing body and date.", "Publish them on one page and repeat the relevant ones on product pages, each linking to the issuer's listing where one exists.", "Claim only what is current and can be verified."] },
  "Case studies, testimonials or owner stories": { owner: "writer", hours: 8, steps: ["Publish real customer stories: name (with permission), city, product, how long they have owned it, and a specific result.", "Use original photos — no stock images.", "Place two or three on each product and location page."] },
  "Review or rating markup": { owner: "developer", hours: 4, steps: ["Show real customer ratings on product pages (collected on the brand's own site or through a review provider).", "Add AggregateRating and Review markup that matches the visible ratings exactly.", "Never mark up reviews copied from other sites or written by the brand — it breaks Google's structured-data rules."] },
  "Organization markup": { owner: "developer", hours: 2, steps: ["Add Organization JSON-LD to the home page (see the entity action for the block)."] },
  "Press or newsroom": { owner: "pr", hours: 4, steps: ["Publish a /press page listing announcements and third-party coverage with links and dates.", "Add a named media contact and a downloadable brand kit."] },
  "HTTPS on every page": { owner: "developer", hours: 2, steps: ["301-redirect every http:// URL to its https:// version and update internal links that still point to http."] },
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, t = ctx.tenantId;
  const cov = coverage();
  const B = builders("EE");
  const P = providerGate(ctx, cov);
  const { brand, competitors } = entities(ctx, 0);
  const months = campaignMonths(c);
  const terms = brandTerms(c);

  // ── 1. the crawl (own site, and competitor pages when the Technical agent stored any) ──
  const pages = await ctx.csv(
    `select site, is_own, url, status, page_type, title, h1, schema_types::text schema_types, left(schema_raw::text, 6000) schema_raw, left(text_excerpt, 1500) text_excerpt
     from crawl_pages where campaign_id = $1 order by is_own desc limit 6000`, [c.id]);
  const ownN = (await tx([t], (q) => q.one<{ n: number }>(`select count(*)::int n from crawl_pages where campaign_id = $1 and is_own`, [c.id])))?.n ?? 0;
  if (!ownN) cov.gap("The site crawl has not run (Technical SEO agent) or stored no pages, so the on-site trust signals and the entity checks are not measured — they are listed in the plan as checks for a person, not as failures.");
  else cov.source(`site crawl (${ownN} own pages)`);

  // ── 2. the brand results page ──
  const lower = terms.map((x) => x.toLowerCase());
  let serp = await tx([t], (q) => q.q<Rec>(`select keyword, kind, rank, domain, url, title from serp_rows where campaign_id = $1 and lower(keyword) = any($2::text[]) order by keyword, rank limit 400`, [c.id, lower]));
  if (serp.length) cov.source(`stored results pages for ${[...new Set(serp.map((r) => r.keyword))].length} brand search(es)`);
  else if (!c.is_demo) {
    const r = await P.call("dataforseo", "the brand results page", () => dfs<{ items?: Rec[] }>(t, "/v3/serp/google/organic/live/advanced", { keyword: c.brand, location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code, device: "mobile", depth: 20 }));
    serp = asArr(r?.result?.[0]?.items).map(obj).map((it) => ({ keyword: c.brand.toLowerCase(), kind: asStr(it.type) === "knowledge_graph" ? "knowledge_panel" : asStr(it.type), rank: asNum(it.rank_group), domain: asStr(it.domain).replace(/^www\./, ""), url: asStr(it.url, 800), title: asStr(it.title, 200) }));
  }
  if (!serp.length) cov.gap(`The results page for the brand name could not be read${P.reason("dataforseo") ? ` (DataForSEO — ${P.reason("dataforseo")})` : c.is_demo ? " (no stored results for the brand terms)" : ""}, so the brand SERP — sitelinks, knowledge panel, negative results — is not measured.`);

  // ── 3. reviews (Google Maps listings from the local results) ──
  const rv = await tx([t], (q) => q.q<{ is_brand: boolean; domain: string; rating: number | null; reviews: number | null; locations: number; source: string }>(
    `with x as (select is_brand, domain, location, max(reviews) reviews, (array_agg(rating order by reviews desc nulls last))[1] rating, min(source) source from local_rows where campaign_id = $1 and kind = 'maps' and (is_brand or domain <> '') group by 1, 2, 3)
     select is_brand, domain, avg(rating)::float8 rating, sum(reviews)::int reviews, count(*)::int locations, min(source) source from x group by 1, 2`, [c.id]));
  const nameOf = new Map(competitors.map((x) => [x.domain, x.name]));
  const reviews = rv.filter((r) => r.is_brand || nameOf.has(r.domain)).map((r) => ({ entity: r.is_brand ? c.brand : nameOf.get(r.domain)!, is_brand: r.is_brand, platform: "Google Maps", rating: r.rating == null ? null : Math.round(r.rating * 100) / 100, count: r.reviews, locations: r.locations, source: r.source }));
  if (!reviews.length) cov.gap("No review data is stored (the Location SEO agent reads Google Maps ratings and review counts), so reviews are not compared with competitors.");
  else cov.source(`Google Maps ratings and review counts for ${reviews.length} entities (local_rows)`);
  cov.gap("Review platforms other than Google Maps, third-party mentions and review sentiment are not read (an Apify review crawler is not wired for this brand).");

  const bl = obj(ctx.prior.backlinks?.output);
  const authority: Record<string, number | null> = { [brand.domain]: asNum(obj(bl.brand).dr) };
  for (const x of asArr(bl.competitors).map(obj)) authority[asStr(x.domain)] = asNum(x.dr);
  const a = await ctx.py<Out>("eeat_analyse", { pages_path: pages.path, brand: c.brand, brand_domain: brand.domain, brand_terms: terms, negative_terms: c.negative_terms, competitors, serp_rows: serp, reviews, authority });
  const me = a.scorecard.find((s) => s.is_brand);

  // ── 4. actions ──
  const eCrawl = ownN ? B.ev("crawl", `crawl_pages where campaign_id = '${c.id}' and is_own`, `${a.crawl_pages} pages read for trust signals: ${a.site_signals.filter((s) => s.status === "pass").length} pass, ${a.site_signals.filter((s) => s.status === "warn").length} partial, ${a.site_signals.filter((s) => s.status === "fail").length} missing`) : null;
  const eSerp = serp.length ? B.ev("serp", `results page for “${a.brand_serp.keywords[0]?.keyword ?? c.brand}”`, a.brand_serp.keywords.map((k) => `${k.keyword}: ${k.own_top10} own result(s) in the top 10`).join("; ")) : null;
  const eRev = reviews.length ? B.ev("local", "local_rows where kind = 'maps' grouped by business", reviews.map((r) => `${r.entity}: ${numS(r.rating, 1)}★, ${numS(r.count)} reviews`).join("; ")) : null;
  const eRule = directivesFor(ctx, "eeat")[0] ? B.ev("doc", "algorithms.directives.eeat", directivesFor(ctx, "eeat")[0]) : null;
  const evs = (...ids: (string | null)[]) => ids.filter((x): x is string => !!x);
  for (const s of a.site_signals.filter((x) => x.status !== "pass" && x.signal !== "Organization markup").sort((x, y) => y.weight - x.weight)) {
    const f = FIX[s.signal];
    if (!f) continue;
    B.act({ title: `${s.status === "fail" ? "Add" : "Strengthen"}: ${s.signal.toLowerCase()}`, detail: s.note, how_to: f.steps, workstream: f.owner === "developer" ? "technical" : "content", owner: f.owner, page: s.urls[0], effort_hours: f.hours, priority: s.weight >= 3 ? 1 : s.weight === 2 ? 2 : 3,
      impact: { metric: "trust signals present on the site", value: 1, basis: "observed" }, evidence_ids: evs(eCrawl, eRule) });
  }
  const entBad = a.entity.filter((x) => x.status !== "pass");
  if (entBad.length || !ownN)
    B.act({
      title: "Declare the organisation as one consistent entity (Organization markup with sameAs)",
      detail: ownN ? entBad.map((x) => `${x.check}: ${x.note}`).join(" ") : "Not measured — the crawl has not run. Check the home page source for Organization markup before doing this.",
      how_to: [
        `Add this JSON-LD to the home page, with the real values:\n<script type="application/ld+json">\n{"@context":"https://schema.org","@type":"Organization","name":"${c.brand}","url":"https://${brand.domain}/","logo":"https://${brand.domain}/<logo.png>","description":"<one sentence saying what the company is and does>","sameAs":["https://www.linkedin.com/company/<handle>","https://www.youtube.com/@<handle>","https://www.instagram.com/<handle>","https://x.com/<handle>","https://www.facebook.com/<handle>"],"contactPoint":{"@type":"ContactPoint","telephone":"<phone>","contactType":"customer service"}}\n</script>`,
        `Use exactly one form of the name — “${c.brand}” — in the markup, the title tag of the home page, the footer and every profile.`,
        "List only official profiles in sameAs, and make each profile link back to the site.",
        "Search wikidata.org for the brand: if an entry exists, add its URL to sameAs and correct its website and logo; if not, do not create one until independent sources exist to cite.",
        "Validate with the Rich Results Test, then check the brand search after two to four weeks for the knowledge panel and logo.",
      ],
      workstream: "technical", owner: "developer", page: `https://${brand.domain}/`, effort_hours: 3, priority: 1, impact: { metric: "entity checks failing or partial", value: ownN ? entBad.length : null, basis: "observed" }, evidence_ids: evs(eCrawl, eRule),
    });
  const neg = a.brand_serp.keywords.flatMap((k) => k.negative_results.map((r) => ({ ...r, keyword: k.keyword })));
  const weakSerp = a.brand_serp.keywords.filter((k) => !k.owns_position_1 || k.own_top10 < 2);
  if (neg.length)
    B.act({
      title: `Respond to ${neg.length} negative result(s) on the brand search`,
      detail: neg.slice(0, 4).map((r) => `“${short(r.title, 80)}” (${r.domain}, position ${r.rank} for “${r.keyword}”)`).join("; ") + ".",
      how_to: ["Read each result and establish the facts: is the complaint accurate, current and resolved?", "Where it is a review or forum thread, have a named person reply once, factually, with what was done and a contact — a person writes and posts it; the app does not.", "Publish the brand's own clear page on the subject (what happened, what changed) so searchers find the first-hand account.", "Do not attempt to suppress results with fake reviews or duplicate pages — both break the engines' policies."],
      workstream: "content", owner: "pr", effort_hours: 6, priority: 1, impact: { metric: "negative results in the brand top 10", value: neg.length, basis: "observed" }, evidence_ids: evs(eSerp),
    });
  if (weakSerp.length)
    B.act({
      title: `Own more of the first page for “${weakSerp[0].keyword}”`,
      detail: weakSerp.map((k) => `“${k.keyword}”: ${k.owns_position_1 ? "position 1 is the brand's" : "position 1 is not the brand's site"}, ${k.own_top10} own result(s) and ${k.competitors_top10} competitor result(s) in the top 10`).join("; ") + ".",
      how_to: ["Make sure the home page title starts with the brand name and the site has clear top-level sections (products, dealers, support) so sitelinks can form.", "Complete and link the official profiles (LinkedIn, YouTube, Instagram) — they usually rank for the brand name.", "Claim the brand's listings on the review and comparison sites that already appear on the page and complete them.", "Publish a press / about page that independent sites can cite."],
      workstream: "content", owner: "seo", effort_hours: 6, priority: 2, impact: { metric: "own results in the brand top 10", value: weakSerp[0].own_top10, basis: "observed" }, evidence_ids: evs(eSerp),
    });
  const g = a.reviews.find((r) => r.platform === "Google Maps");
  const med = asNum(g?.median_competitor_count);
  if (g && g.count != null && med != null && g.count < med)
    B.act({
      title: "Close the review gap with competitors",
      detail: `${c.brand}: ${numS(g.count)} Google reviews at ${numS(g.rating, 1)}★ across ${numS(asNum(g.locations))} location(s); competitors: ${g.vs_competitors.slice(0, 4).map((x) => `${x.entity} ${numS(x.count)} at ${numS(x.rating, 1)}★`).join(", ")}.`,
      how_to: ["Follow the review programme in the Location SEO plan (ask every customer at handover, QR code, one follow-up).", "Reply to every review; quote specific, recent reviews (with permission) on product and location pages.", "Never buy, incentivise or gate reviews."],
      workstream: "local", owner: "seo", effort_hours: 4, priority: 2, impact: { metric: "reviews behind the median competitor", value: med - g.count, basis: c.is_demo ? "estimated" : "observed" }, evidence_ids: evs(eRev),
    });
  if (!B.actions.length)
    B.act({ title: "Keep the trust signals current", detail: "Every signal that could be read is in place.", how_to: ["Review the about, author and policy pages each quarter and update dates, people and certifications.", "Re-run this agent after any site redesign."], workstream: "content", owner: "seo", effort_hours: 2, priority: 4, impact: null, evidence_ids: evs(eCrawl) });

  // ── 5. the reading + document ──
  const pass = a.site_signals.filter((s) => s.status === "pass").length, fail = a.site_signals.filter((s) => s.status === "fail");
  const k0 = a.brand_serp.keywords[0];
  const rulesN: Narrative = {
    summary: (ownN ? `${pass} of ${a.site_signals.length} trust signals are in place on ${brand.domain} (${a.crawl_pages} pages read)${a.site_score != null ? `, a weighted site-trust score of ${numS(a.site_score, 0)} out of 100` : ""}. ` : "The on-site trust signals are not measured because the site crawl has not run. ") +
      (k0 ? `For the search “${k0.keyword}” the brand holds ${k0.own_top10} of the top 10 results${k0.owns_position_1 ? ", including position 1" : ", and not position 1"}${k0.knowledge_panel == null ? "" : k0.knowledge_panel ? "; a knowledge panel is shown" : "; no knowledge panel is shown"}. ` : "The brand results page is not measured. ") +
      (g ? `On Google Maps the brand has ${numS(g.count)} reviews at ${numS(g.rating, 1)}★${med != null ? ` against a competitor median of ${numS(med)}` : ""}.` : "Reviews are not measured."),
    insights: [
      ...(fail.length ? [`Missing on the site: ${fail.map((s) => s.signal.toLowerCase()).join("; ")}.`] : ownN ? ["No trust signal is missing outright on the pages crawled."] : []),
      ...a.entity.filter((x) => x.status !== "pass").slice(0, 3).map((x) => `${x.check}: ${x.note}`),
      ...(neg.length ? [`${neg.length} result(s) on the brand search carry a negative term.`] : k0 ? ["No result in the brand top 10 carries a negative term from the brief or the standard list."] : []),
      ...(me ? [`Scorecard: ${c.brand} ${me.score == null ? "has no score" : numS(me.score, 0)} on ${me.signals_measured} of ${me.signals_total} signals measured; ${a.scorecard.filter((s) => !s.is_brand && s.score != null).map((s) => `${s.entity} ${numS(s.score, 0)} (${s.signals_measured} signals)`).join(", ") || "no competitor signal could be measured"}.`] : []),
      ...(a.scorecard.some((x) => !x.is_brand && x.score != null) ? ["Competitor scores rest on fewer signals than the brand's (their sites are not crawled in full), so compare signal by signal rather than total to total."] : []),
      ...(!ownN && !serp.length && !reviews.length ? ["Nothing could be measured in this run: run the Technical SEO agent (site crawl) and connect DataForSEO, then run this agent again. Nothing here is estimated in the meantime."] : []),
    ],
    risks: ["Trust signals are read from page URLs, titles, markup and text: a signal present only in an image or a PDF is reported as missing — confirm by eye before commissioning work."],
    next: B.actions.slice(0, 6).map((x) => x.title),
  };
  const llm = ownN || serp.length || reviews.length ? await narrate(ctx, "You are the trust, entity and reputation specialist.", {
    site_signals: a.site_signals.map((s) => ({ signal: s.signal, status: s.status, note: s.note })), entity_checks: a.entity, brand_results_page: a.brand_serp.keywords.map((k) => ({ keyword: k.keyword, own_top10: k.own_top10, owns_position_1: k.owns_position_1, competitors_top10: k.competitors_top10, negative: k.negative_results.length, knowledge_panel: k.knowledge_panel, top: k.results.slice(0, 10) })),
    reviews: a.reviews, scorecard: a.scorecard, quality_directives_from_algorithm_agent: directivesFor(ctx, "eeat"),
  }) : null;
  const n = llm ?? rulesN;
  const output = { scorecard: a.scorecard, site_signals: a.site_signals, site_score: a.site_score, crawl_pages: a.crawl_pages, brand_serp: a.brand_serp, entity: a.entity, reviews: a.reviews,
    not_measured: ["review platforms other than Google Maps", "third-party mentions and sentiment", "whether a Wikidata / Wikipedia entry exists"], narrative: n, plan: planOf(B.actions, months), actions: B.actions, evidence: B.evidence, coverage: cov.out() };
  const sg = (v: number | null | undefined) => (v == null ? "—" : numS(v, 0));
  const md = fitDoc([
    `# E-E-A-T, entity and reputation — ${c.brand}`,
    narrativeMd(n),
    `## Scorecard against competitors\n\n${mdTable(["", "Score", "Signals measured", "Site trust", "Review rating", "Review volume", "Authority", "Brand SERP", "Entity"], a.scorecard.map((s) => [s.is_brand ? `**${s.entity}**` : s.entity, sg(s.score), `${s.signals_measured} of ${s.signals_total}`, sg(s.signals.site_trust), sg(s.signals.review_rating), sg(s.signals.review_volume), sg(s.signals.authority), sg(s.signals.brand_serp), sg(s.signals.entity)]))}\nEach signal is 0–100 where it could be measured; “—” means not measured. The score is the mean of the measured signals only.`,
    `## Trust signals on the site\n\n${a.site_signals.length ? mdTable(["Signal", "Status", "Finding"], a.site_signals.map((s) => [s.signal, s.status === "pass" ? "in place" : s.status === "warn" ? "partial" : "missing", short(s.note, 150)])) : "Not measured — the site crawl has not run. Nothing here is assumed."}`,
    opt(`## Entity consistency\n\n${a.entity.length ? mdTable(["Check", "Status", "Finding"], a.entity.map((x) => [x.check, x.status, short(x.note, 170)])) : "Not measured — the site crawl has not run."}`, 2),
    opt(`## The brand results page\n\n${a.brand_serp.keywords.length ? a.brand_serp.keywords.slice(0, 1).map((k) => `**“${k.keyword}”** — ${k.own_top10} own result(s) in the top 10; ${k.competitors_top10} competitor result(s); knowledge panel ${k.knowledge_panel == null ? "not checked" : k.knowledge_panel ? "shown" : "not shown"}; negative results: ${k.negative_results.length}.\n\n${mdTable(["#", "Domain", "Kind", "Title"], k.results.slice(0, 8).map((r) => [r.rank, r.domain, r.kind, short(r.title, 70)]))}`).join("\n\n") : "Not measured — no results page is stored for the brand name."}`, 3),
    opt(`## Reviews against competitors\n\n${reviews.length ? mdTable(["", "Platform", "Rating", "Reviews", "Locations"], [...reviews].sort((x, y) => Number(y.is_brand) - Number(x.is_brand) || (y.count ?? 0) - (x.count ?? 0)).map((r) => [r.is_brand ? `**${r.entity}**` : r.entity, r.platform, numS(r.rating, 1), numS(r.count), numS(r.locations)])) + `\n${c.is_demo ? "Synthetic demo data." : "From the stored Google Maps results."}` : "Not measured — no review data is stored."}`, 1),
    `## What to do\n\n${actionsMd(B.actions, 80)}`,
    `## Not measured\n\n${cov.out().gaps.map((x) => `- ${x}`).join("\n")}`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
