import type { AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, mdTable, obj } from "../shared";
import { tx } from "../../db";
import { ahrefs, dfs } from "../../providers";
import { BACKLINK_COLS, actionsMd, fitDoc, opt, brandTerms, builders, bulkInsert, coverage, directivesFor, ensureDemoRows, entities, narrate, narrativeMd, numS, ownCrawl, pathOf, pctS, planOf, providerGate, type Entity, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 8 — Backlinks and authority. Ahrefs first, DataForSEO as the second source; rows go to `backlinks`,
 * pandas does every count. Link counts and Domain Rating are third-party estimates and are labelled so.
 * Paid links, link exchanges and private networks are flagged as risks and never recommended.
 */

type Out = {
  has_data: boolean;
  brand: Rec & { ref_domains: number | null; dr: number | null; dofollow_share: number | null; deep_link_share: number | null; new_lost_monthly: Rec[]; anchors: Rec[]; anchor_mix: Rec[]; link_types: Rec[]; toxic: Rec[]; reclaim: Rec[]; trend: Rec[]; toxic_count?: number; lost_total?: number; dr50_plus?: number | null; median_dr?: number | null };
  competitors: (Rec & { name: string; domain: string; ref_domains: number | null; dr: number | null; gap: number | null })[];
  category_patterns: Rec[]; intersect: Rec[]; targets: (Rec & { domain: string; dr: number; type: string; relevance: string; why: string; method: string; priority: number })[];
  velocity: Rec & { needed_per_month: number | null; basis: string }; risks: Rec[]; never?: string[]; intersect_total?: number; targets_total?: number;
};
const host = (u: string) => {
  try {
    return new URL(/^https?:\/\//.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Pull one domain's profile from the providers into `backlinks`. Returns its authority (DR) when a source gave one. */
async function collect(ctx: AgentCtx, P: ReturnType<typeof providerGate>, e: Entity, isBrand: boolean, limit: number): Promise<{ dr: number | null; dr_source: string | null }> {
  const t = ctx.tenantId, cid = ctx.campaign.id;
  let dr: number | null = null, drSource: string | null = null;
  const rows: Rec[] = [];
  const rating = await P.call("ahrefs", `Domain Rating of ${e.domain}`, () => ahrefs<{ domain_rating?: { domain_rating?: number } }>(t, "/v3/site-explorer/domain-rating", { target: e.domain, date: new Date().toISOString().slice(0, 10) }), "Domain Rating");
  if (rating && typeof rating.data?.domain_rating?.domain_rating === "number") { dr = rating.data.domain_rating.domain_rating; drSource = "ahrefs"; }
  const rd = await P.call("ahrefs", `referring domains of ${e.domain}`, () =>
    ahrefs<{ refdomains?: Rec[] }>(t, "/v3/site-explorer/refdomains", { target: e.domain, mode: "subdomains", history: "all_time", select: "domain,domain_rating,links_to_target,dofollow_links,first_seen,last_seen", order_by: "domain_rating:desc", limit }), "referring domains");
  if (rd?.data?.refdomains?.length) {
    // one backlink per referring domain gives the anchor and the linked URL (brand only — it is what the anchor mix and deep-link share need)
    const one = new Map<string, Rec>();
    if (isBrand) {
      const bl = await P.call("ahrefs", `backlinks of ${e.domain}`, () =>
        ahrefs<{ backlinks?: Rec[] }>(t, "/v3/site-explorer/all-backlinks", { target: e.domain, mode: "subdomains", history: "all_time", aggregation: "1_per_domain", select: "url_from,url_to,anchor,is_dofollow,domain_rating_source", order_by: "domain_rating_source:desc", limit }), "backlinks (anchors and linked pages)");
      for (const b of bl?.data?.backlinks ?? []) one.set(host(asStr(b.url_from, 2000)), b);
    }
    for (const r of rd.data.refdomains) {
      const ref = asStr(r.domain).toLowerCase();
      if (!ref) continue;
      const b = one.get(ref);
      const links = asNum(r.links_to_target), df = asNum(r.dofollow_links);
      rows.push({ domain: e.domain, is_brand: isBrand, ref_domain: ref, dr: asNum(r.domain_rating), links, dofollow: b ? b.is_dofollow === true : df == null ? null : df > 0, first_seen: day(r.first_seen), last_seen: day(r.last_seen), lost: !!day(r.last_seen),
        anchor: b ? asStr(b.anchor, 300) : "", target_url: b ? asStr(b.url_to, 1000) : "", spam_score: null, source: "ahrefs" });
    }
    if (isBrand) {
      const bb = await P.call("ahrefs", `broken backlinks of ${e.domain}`, () =>
        ahrefs<{ backlinks?: Rec[] }>(t, "/v3/site-explorer/broken-backlinks", { target: e.domain, mode: "subdomains", select: "url_from,url_to,anchor,domain_rating_source", order_by: "domain_rating_source:desc", limit: 200 }), "broken backlinks");
      for (const b of bb?.data?.backlinks ?? [])
        rows.push({ domain: e.domain, is_brand: true, ref_domain: host(asStr(b.url_from, 2000)), dr: asNum(b.domain_rating_source), links: 1, dofollow: null, first_seen: null, last_seen: null, lost: false, anchor: asStr(b.anchor, 300), target_url: asStr(b.url_to, 1000), spam_score: null, source: "ahrefs:broken" });
    }
  }
  // Second source: DataForSEO — the only source when Ahrefs is unavailable, and a cross-check on the brand otherwise.
  if (!rows.length || isBrand) {
    const d = await P.call("dataforseo", `referring domains of ${e.domain}`, () =>
      dfs<{ items?: Rec[] }>(t, "/v3/backlinks/referring_domains/live", { target: e.domain, limit: Math.min(limit, 1000), order_by: ["rank,desc"], backlinks_status_type: "all", exclude_internal_backlinks: true }), "referring domains");
    for (const r of d?.result?.[0]?.items ?? []) {
      const ref = asStr(r.domain).toLowerCase();
      if (!ref) continue;
      const rank = asNum(r.rank);
      rows.push({ domain: e.domain, is_brand: isBrand, ref_domain: ref, dr: rank == null ? null : Math.round(rank / 10), links: asNum(r.backlinks), dofollow: null, first_seen: day(r.first_seen), last_seen: day(r.lost_date), lost: !!day(r.lost_date),
        anchor: "", target_url: "", spam_score: asNum(r.backlinks_spam_score), source: "dataforseo" });
    }
    if (dr == null) {
      const s = await P.call("dataforseo", `authority of ${e.domain}`, () => dfs<Rec>(t, "/v3/backlinks/summary/live", { target: e.domain, include_subdomains: true }), "domain authority");
      const rank = asNum(s?.result?.[0]?.rank);
      if (rank != null) { dr = Math.round(rank / 10); drSource = "dataforseo (rank ÷ 10)"; }
    }
  }
  if (rows.length) {
    const srcs = [...new Set(rows.map((r) => asStr(r.source).split(":")[0]))];
    await tx([t], (q) => q.q(`delete from backlinks where campaign_id = $1 and domain = $2 and split_part(source, ':', 1) = any($3::text[])`, [cid, e.domain, srcs]));
    await bulkInsert(t, "backlinks", BACKLINK_COLS, rows, { campaign_id: cid });
    ctx.log(`${e.domain}: ${rows.length} rows stored (${srcs.join(" + ")})`);
  }
  return { dr, dr_source: drSource };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, t = ctx.tenantId;
  const cov = coverage();
  const B = builders("BL");
  const P = providerGate(ctx, cov);
  const { brand, competitors: allComps } = entities(ctx);
  const cap = c.depth === "deep" ? 6 : 4;
  const comps = allComps.slice(0, cap);
  if (allComps.length > cap) ctx.log(`Depth '${c.depth}': ${cap} of ${allComps.length} competitors analysed.`);
  const months = campaignMonths(c);

  // ── 1. collect ──
  const authority: Record<string, number | null> = {};
  let drSource: string | null = null;
  if (c.is_demo) {
    await ensureDemoRows(ctx, "backlinks");
    const d = await ctx.py<{ authority: Record<string, number> }>("backlinks_demo", {});
    for (const e of [brand, ...comps]) authority[e.domain] = d.authority[e.domain] ?? null;
    drSource = "demo";
    cov.source("demo link profile derived from the demo world (synthetic)");
  } else {
    const limit = c.depth === "deep" ? 3000 : 1000;
    ctx.log(`Reading link profiles for ${1 + comps.length} domains (up to ${limit} referring domains each).`);
    for (const [i, e] of [brand, ...comps].entries()) {
      if (!e.domain) continue;
      const r = await collect(ctx, P, e, i === 0, limit);
      authority[e.domain] = r.dr;
      drSource = drSource ?? r.dr_source;
      if (P.down("ahrefs") && P.down("dataforseo")) break;
    }
  }

  // ── 2. what is stored → pandas ──
  const stored = await tx([t], (q) => q.q<{ src: string; domain: string; n: number; live: number; is_brand: boolean }>(
    `select split_part(source, ':', 1) src, domain, bool_or(is_brand) is_brand, count(distinct ref_domain)::int n, count(distinct ref_domain) filter (where not lost and source not like '%:broken')::int live from backlinks where campaign_id = $1 group by 1, 2`, [c.id]));
  const brandSrcs = stored.filter((s) => s.domain === brand.domain);
  const primary = ["ahrefs", "dataforseo", "demo"].find((s) => brandSrcs.some((b) => b.src === s)) ?? stored[0]?.src ?? null;
  if (!stored.length) cov.gap(c.is_demo ? "No demo backlink rows could be seeded." : "No backlink data is stored for this brand: neither Ahrefs nor DataForSEO could be read. The link profile, the competitor gap, the target list and the velocity below are therefore empty — connect one of them and run this agent again.");
  else if (!brandSrcs.length) cov.gap(`No backlink rows are stored for ${brand.domain} itself; competitor rows only.`);
  const crawl = await ownCrawl(t, c.id);
  if (!crawl.pages) cov.gap("The site crawl has not run, so links pointing at URLs that no longer exist cannot be found from the crawl (only those the link index itself reports as broken).");
  else cov.source(`site crawl (${crawl.pages} pages) to check linked URLs`);
  const { path } = await ctx.csv(
    `select domain, is_brand, ref_domain, dr, links, dofollow, to_char(first_seen, 'YYYY-MM-DD') first_seen, to_char(last_seen, 'YYYY-MM-DD') last_seen, lost, anchor, target_url, spam_score, source
     from backlinks where campaign_id = $1 and split_part(source, ':', 1) = $2`, [c.id, primary ?? ""]);
  if (primary && primary !== "demo") cov.source(`backlinks table (${primary})`);
  const a = await ctx.py<Out>("backlinks_analyse", { path, brand_domain: brand.domain, brand_terms: brandTerms(c), competitors: comps, authority, months: Math.max(1, months.length), own_ok_paths: crawl.pages ? crawl.ok.map((p) => pathOf(p.url)) : [] });
  const basis = c.is_demo ? "synthetic demo data" : `third-party estimate (${primary ?? "no source"})`;
  const cross = primary === "ahrefs" ? brandSrcs.find((s) => s.src === "dataforseo") : null;
  const b = a.brand;

  // ── 3. actions ──
  const eProfile = a.has_data ? B.ev("backlink", `backlinks where domain = '${brand.domain}' and source = '${primary}'`, `${numS(b.ref_domains)} live referring domains; ${basis}`) : null;
  const eComp = a.competitors.some((x) => x.ref_domains != null) ? B.ev("backlink", `backlinks grouped by domain (${comps.map((x) => x.domain).join(", ")})`, `Competitor referring domains: ${a.competitors.map((x) => `${x.name} ${numS(x.ref_domains)}`).join("; ")}`) : null;
  const rules = directivesFor(ctx, "backlinks");
  const eRule = rules.length ? B.ev("doc", "algorithms.directives.backlinks", rules[0]) : null;
  const evs = (...ids: (string | null)[]) => ids.filter((x): x is string => !!x);
  const kwPages = asArr(obj(ctx.prior.keywords?.output).clusters).map((x) => obj(x)).filter((x) => asStr(x.target_page)).slice(0, 5);

  if (b.reclaim.length) {
    const broken = b.reclaim.filter((r) => r.kind !== "lost link"), lostL = b.reclaim.filter((r) => r.kind === "lost link");
    if (broken.length)
      B.act({
        title: `Redirect ${broken.length} linked URL(s) that no longer resolve`,
        detail: `${broken.length} referring domain(s) link to URLs on ${brand.domain} that are broken or missing from the crawl — authority already earned and currently wasted. Highest: ${broken.slice(0, 3).map((r) => `${r.ref_domain} (DR ${numS(r.dr)}) → ${pathOf(asStr(r.target_url))}`).join("; ")}.`,
        how_to: [
          `Open each of these URLs and confirm it returns 404 or redirects somewhere irrelevant:\n${broken.slice(0, 12).map((r) => `   - ${r.target_url}  (linked from ${r.ref_domain}, DR ${numS(r.dr)})`).join("\n")}`,
          "For each one choose the closest live page on the same subject (not the home page unless nothing closer exists).",
          "Ask the developer to add a single 301 redirect per URL at the server / CDN level — no redirect chains.",
          "Re-fetch each old URL and confirm one hop to a 200 page; record the date so the link index can be re-checked in 4–6 weeks.",
        ],
        workstream: "authority", owner: "developer", effort_hours: Math.max(1, Math.ceil(broken.length * 0.3)), priority: 1,
        impact: { metric: "referring domains recovered", value: broken.length, basis: "estimated" }, evidence_ids: evs(eProfile),
      });
    if (lostL.length)
      B.act({
        title: `Ask for ${lostL.length} lost link(s) back from DR 30+ sites`,
        detail: `${numS(b.lost_total)} referring domains have been lost in the stored history; ${lostL.length} of them are DR 30 or higher. ${lostL.slice(0, 4).map((r) => `${r.ref_domain} (DR ${numS(r.dr)})`).join(", ")}.`,
        how_to: [
          `For each domain find the page that used to link (search "site:<domain> ${c.brand}" or use the link tool's lost-links report):\n${lostL.slice(0, 10).map((r) => `   - ${r.ref_domain} → ${r.target_url || "(linked URL not recorded)"} — ${r.why}`).join("\n")}`,
          "Note why the link went: page deleted, article rewritten, the linked URL changed, or the site removed outbound links.",
          "Where the article still exists, email the author or editor with the current URL and one line on why the reference is still accurate. No payment, no exchange.",
          "Where the brand's URL changed, fix it with a redirect first (see the redirect action) — many 'lost' links return on their own.",
        ],
        workstream: "authority", owner: "pr", effort_hours: Math.max(2, Math.ceil(lostL.length * 0.5)), priority: 2,
        impact: { metric: "referring domains recovered", value: lostL.length, low: Math.round(lostL.length * 0.2), high: Math.round(lostL.length * 0.5), basis: "assumed" }, evidence_ids: evs(eProfile),
      });
  }
  const byType = new Map<string, Out["targets"]>();
  for (const x of a.targets.filter((x) => x.priority <= 2)) byType.set(x.type, [...(byType.get(x.type) ?? []), x]);
  for (const [type, list] of [...byType.entries()].sort((x, y) => y[1].length - x[1].length).slice(0, 4)) {
    B.act({
      title: `Earn links from ${list.length} ${type} site(s) that already link to competitors`,
      detail: `${list.length} ${type} domain(s) in the target list link to competitors and not to ${c.brand} (e.g. ${list.slice(0, 4).map((x) => `${x.domain} DR ${numS(x.dr)}`).join(", ")}). ${basis}.`,
      how_to: [
        `Work this list in order (DR, who they link to):\n${list.slice(0, 12).map((x) => `   - ${x.domain} — DR ${numS(x.dr)} — ${asArr(x.links_to).join(", ")}`).join("\n")}`,
        "Open each site, find the page that links to the competitor and note what earned it (a launch story, a data point, a listing, a review).",
        `Method for ${type} sites: ${list[0].method}.`,
        "Offer something that page lacks — a newer figure, an expert comment, a test unit, a complete listing — and name the exact page on the brand's site that it should reference.",
        "Never pay for the link or offer a link in return. If a site asks for payment, treat the placement as advertising: it must carry rel=\"sponsored\" and is not counted towards the target.",
        "Log every approach and outcome; re-read the link index monthly to count new referring domains.",
      ],
      workstream: "authority", owner: type === "media" ? "pr" : "seo", effort_hours: Math.ceil(list.length * 1.5), priority: list.some((x) => x.priority === 1) ? 1 : 2,
      impact: { metric: "new referring domains", value: Math.round(list.length * 0.25), low: Math.round(list.length * 0.1), high: Math.round(list.length * 0.4), basis: "assumed" }, evidence_ids: evs(eComp, eRule),
    });
  }
  const under = a.category_patterns.filter((p) => p.under_represented).slice(0, 3);
  if (under.length)
    B.act({
      title: `Close the gap in ${under.map((u) => u.type).join(", ")} links`,
      detail: under.map((u) => `${u.type}: ${numS(u.brand_ref_domains)} referring domains for the brand against an average of ${numS(u.avg_per_competitor, 1)} per competitor`).join("; ") + ".",
      how_to: [...under.map((u) => `${asStr(u.type)}: ${asStr(u.method)}.`), "Build one linkable asset per quarter that these sites would cite: an original data set, a calculator or a city-wise study drawn from the brand's own numbers.", "Publish it on a permanent URL in the cluster it supports, and pitch it to the sites in the target list of that type."],
      workstream: "authority", owner: "pr", effort_hours: 16, priority: 2, impact: { metric: "new referring domains", value: null, basis: "assumed" }, evidence_ids: evs(eComp),
    });
  if ((b.toxic_count ?? 0) > 0 || a.risks.length)
    B.act({
      title: "Review the risky links — investigate, do not disavow by routine",
      detail: a.risks.map((r) => `${r.risk}: ${r.detail}`).join(" ") || `${b.toxic_count} low-quality referring domain(s).`,
      how_to: [
        `Check how each of these was obtained (ask whoever handled SEO before):\n${b.toxic.slice(0, 10).map((x) => `   - ${x.ref_domain} — ${x.why}, ${numS(x.links)} link(s), anchor "${x.anchor}"`).join("\n") || "   - (see the risk list)"}`,
        "If any was bought, exchanged or placed through a network: ask the site to remove it or add rel=\"nofollow\"; keep the correspondence.",
        "Only if a manual action exists in Search Console, or removal fails for links the brand itself built, add those domains to a disavow file. Google's guidance is that most sites never need one.",
        "Stop any current activity that produces keyword-anchored links from unrelated sites.",
      ],
      workstream: "authority", owner: "seo", effort_hours: 4, priority: 2, impact: { metric: "link-spam risk removed (domains)", value: b.toxic_count ?? null, basis: "estimated" }, evidence_ids: evs(eProfile, eRule),
    });
  if (a.has_data)
    B.act({
      title: "Point new links and internal links at the pages the keyword plan depends on",
      detail: `${pctS(b.deep_link_share)} of the brand's referring domains link to a page other than the home page${a.competitors.some((x) => x.deep_link_share != null) ? ` (competitors: ${a.competitors.filter((x) => x.deep_link_share != null).map((x) => `${x.name} ${pctS(x.deep_link_share)}`).join(", ")})` : ""}. Authority that lands on the home page reaches target pages only through internal links.`,
      how_to: [
        kwPages.length ? `In every pitch, offer one of these as the page to reference:\n${kwPages.map((k) => `   - ${k.target_page} (${k.cluster})`).join("\n")}` : "In every pitch, offer the page that answers the topic — a guide, a data page or a product page — rather than the home page.",
        "From the home page and the three most-linked pages, add a contextual link to each target page with a descriptive anchor (the Architecture agent's internal link list has the exact pairs).",
        "Keep anchors natural: mostly the brand or the page title. Do not ask sites for exact-match keyword anchors.",
      ],
      workstream: "authority", owner: "seo", effort_hours: 3, priority: 3, impact: { metric: "share of links to deep pages", value: b.deep_link_share, basis: "estimated" }, evidence_ids: evs(eProfile),
    });

  // ── 4. roadmap + reading ──
  const need = a.velocity.needed_per_month;
  const roadmap = months.map((m, i) => ({ month: m, new_ref_domains_target: need, basis: "assumed" as const, focus: i === 0 ? "Reclaim broken and lost links; build the first linkable asset" : i === 1 ? "Outreach to priority-1 targets" : i % 2 === 0 ? "Digital PR push with a new data story" : "Priority-2 targets and partner / supplier mentions" }));
  const lead = [...a.competitors].filter((x) => x.ref_domains != null).sort((x, y) => (y.ref_domains ?? 0) - (x.ref_domains ?? 0))[0];
  const rulesN: Narrative = a.has_data
    ? {
        summary: `${c.brand} has ${numS(b.ref_domains)} live referring domains${b.dr != null ? ` and an authority score of ${numS(b.dr)}` : ""} (${basis}). ` +
          (lead ? `${lead.name} leads the set analysed with ${numS(lead.ref_domains)}${lead.dr != null ? ` (authority ${numS(lead.dr)})` : ""}; the gap to it is ${numS(lead.gap)} referring domains. ` : "No competitor profile could be read. ") +
          (need != null ? `Closing the gap to the median competitor inside the ${months.length || a.velocity.period_months}-month period needs about ${need} new referring domains a month; the brand has been gaining ${numS(asNum(a.velocity.current_new_per_month), 1)} and losing ${numS(asNum(a.velocity.current_lost_per_month), 1)}.` : ""),
        insights: [
          `${pctS(b.dofollow_share)} of referring domains are followed and ${pctS(b.deep_link_share)} link to a page other than the home page.`,
          ...(b.anchor_mix.length ? [`Anchor mix by referring domain: ${b.anchor_mix.map((m) => `${m.kind} ${pctS(m.share)}`).join(", ")}.`] : []),
          ...(b.link_types.length ? [`The profile is mostly ${b.link_types.slice(0, 3).map((x) => `${x.type} (${numS(x.ref_domains)})`).join(", ")}.`] : []),
          ...(a.intersect_total ? [`${a.intersect_total} domains link to two or more competitors and not to the brand — the shortest route to relevant links.`] : []),
          ...(b.reclaim.length ? [`${b.reclaim.length} link(s) can be reclaimed: broken linked URLs and lost links from DR 30+ sites.`] : []),
          ...(under.length ? [`Under-represented against the category: ${under.map((u) => u.type).join(", ")}.`] : []),
        ],
        risks: [...a.risks.map((r) => `${r.risk}: ${r.detail}`), "Paid links, link exchanges and private networks are link spam under the engines' policies; none is recommended here."],
        next: B.actions.map((x) => x.title),
      }
    : { summary: `No backlink data could be read for ${c.brand}, so the link profile, the competitor gap and the target list cannot be computed. ${cov.out().gaps[0] ?? ""}`, insights: ["Connect Ahrefs or DataForSEO on the Connect page and run this agent again.", "Nothing in this section is estimated in the meantime."], risks: [], next: ["Add an Ahrefs API key or DataForSEO login on the Connect page."] };
  const llm = a.has_data
    ? await narrate(ctx, "You are the link and authority specialist. Paid links, exchanges and private networks are risks to flag — never recommend them.", {
        data_basis: basis, brand_profile: { ref_domains: b.ref_domains, authority: b.dr, followed_share: b.dofollow_share, deep_link_share: b.deep_link_share, anchor_mix: b.anchor_mix, link_types: b.link_types.slice(0, 8), new_lost_monthly: b.new_lost_monthly, toxic: b.toxic_count, reclaimable: b.reclaim.length },
        competitors: a.competitors, category_patterns: a.category_patterns, intersect_count: a.intersect_total, top_targets: a.targets.slice(0, 15), velocity: a.velocity, risks: a.risks, link_policy_from_algorithm_agent: rules,
      })
    : null;
  const n = llm ?? rulesN;
  const output = {
    ...a, basis, source: primary, authority_source: drSource,
    cross_check: cross ? { ahrefs_ref_domains: brandSrcs.find((s) => s.src === "ahrefs")?.live ?? null, dataforseo_ref_domains: cross.live, note: "Live referring domains in each index. Two link indexes rarely agree; both are shown rather than averaged." } : null,
    roadmap, narrative: n, plan: planOf(B.actions, months), actions: B.actions, evidence: B.evidence, coverage: cov.out(),
  };

  const md = fitDoc([
    `# Backlinks and authority — ${c.brand}`,
    narrativeMd(n),
    a.has_data ? `## The brand's profile (${basis})\n\n${mdTable(["Measure", "Value"], [["Live referring domains", numS(b.ref_domains)], ["Authority (DR)", numS(b.dr)], ["Median DR of referring domains", numS(b.median_dr)], ["Referring domains DR 50+", numS(b.dr50_plus)], ["Followed share", pctS(b.dofollow_share)], ["Links to pages other than the home page", pctS(b.deep_link_share)], ["Referring domains lost (stored history)", numS(b.lost_total)], ["Low-quality referring domains", numS(b.toxic_count)]])}` : "",
    cross ? `Second source: DataForSEO counts ${numS(cross.live)} live referring domains against Ahrefs' ${numS(brandSrcs.find((s) => s.src === "ahrefs")?.live)} — shown side by side, not averaged.` : "",
    opt(b.new_lost_monthly.length ? `## New and lost referring domains by month\n\n${mdTable(["Month", "New", "Lost", "Live at month end"], b.new_lost_monthly.slice(-6).map((m, i, arr) => [asStr(m.month), numS(m.new), numS(m.lost), numS(b.trend[b.trend.length - arr.length + i]?.ref_domains)]))}` : "", 4),
    opt(b.anchor_mix.length ? `## Anchors and kinds of linking site\n\n${mdTable(["Anchor kind", "Referring domains", "Share"], b.anchor_mix.map((m) => [asStr(m.kind), numS(m.ref_domains), pctS(m.share)]))}\n${mdTable(["Kind of site", "Referring domains", "Share", "Median DR"], b.link_types.slice(0, 8).map((x) => [asStr(x.type), numS(x.ref_domains), pctS(x.share), numS(x.median_dr)]))}` : "", 3),
    a.competitors.length ? `## Competitors\n\n${mdTable(["Competitor", "Referring domains", "Authority", "Gap to the brand", "DR 50+ domains", "Deep-link share"], a.competitors.map((x) => [x.name, numS(x.ref_domains), numS(x.dr), x.gap == null ? "—" : `${x.gap > 0 ? "+" : ""}${numS(x.gap)}`, numS(x.dr50_plus), pctS(x.deep_link_share)]))}` : "",
    opt(a.category_patterns.length ? `## What kinds of sites link in this category\n\n${mdTable(["Kind of site", "Avg per competitor", "Brand", "Under-represented"], a.category_patterns.slice(0, 8).map((p) => [asStr(p.type), numS(p.avg_per_competitor, 1), numS(p.brand_ref_domains), p.under_represented ? "yes" : "no"]))}` : "", 5),
    opt(a.targets.length ? `## Target list (top ${Math.min(8, a.targets.length)} of ${numS(a.targets_total)})\n\n${mdTable(["Domain", "DR", "Kind", "Relevance", "Why", "Priority"], a.targets.slice(0, 8).map((x) => [x.domain, numS(x.dr), x.type, x.relevance, `links to ${asArr(x.links_to).length} competitor(s)`, x.priority]))}\nThe full list is in the structured output and the plan export. ${numS(a.intersect_total)} domains link to two or more competitors and not to the brand.` : "", 1),
    `## Velocity needed\n\n${need != null ? `**${need} new referring domains a month.** ` : ""}${a.velocity.basis}`,
    opt(roadmap.length && need != null ? mdTable(["Month", "New referring domains (target, assumed)", "Focus"], roadmap.map((r) => [r.month, numS(r.new_ref_domains_target), r.focus])) : "", 6),
    `## Risks — flagged, never recommended\n\n${[...a.risks.map((r) => `- **${r.risk}** (${r.severity}): ${r.detail}`), `- Never recommended: ${(a.never?.length ? a.never : ["Buying links", "link exchanges at scale", "private blog networks", "automated link building"]).join("; ").toLowerCase()}.`].join("\n") || "- Never: buying links, link exchanges at scale, private blog networks."}`,
    `## What to do\n\n${actionsMd(B.actions, 0) || "- Nothing can be recommended until a link source is connected."}`,
    `## What could not be read\n\n${cov.out().gaps.map((g) => `- ${g}`).join("\n") || "- Nothing: every source was read."}`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
