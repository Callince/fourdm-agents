import "server-only";
import type { Action, AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, strList, STYLE } from "../shared";
import { PAGES_SQL } from "../../crawl";
import { ensureCrawl, evidenceBook, fitDoc, gscPageQueryCsv, n0, pathOf, portfolioOf, seedsOf, siteLabel } from "../../crawl/agentkit";

/**
 * Agent 14 — Site architecture and internal linking.
 * Click depth, internal authority (PageRank in numpy), orphans, cannibalisation with a decision, topic hubs, a specific
 * internal link list (from → to → anchor) and the redirect map. Computed from the stored crawl graph; recommends only.
 */

type R = Record<string, unknown>;
type Link = { from: string; to: string; anchor: string; why: string; priority: number; to_cluster: string };
type Cann = { keyword: string; impressions: number; clicks: number; urls: string[]; decision: string; keep: string; keep_why: string; others: { url: string; decision: string; why: string; clicks: number; impressions: number; position: number }[] };
type Hub = { cluster: string; pillar: string | null; pillar_exists: boolean; pillar_rank: number | null; pillar_depth: number | null; supporting: string[]; missing: string[]; pages_to_create: string[]; links_missing: number; note: string | null };
type Audit = {
  depth: { depth: string; pages: number }[]; deep_targets: R[]; targets: R[]; orphans: R[]; authority: R[]; cannibalisation: Cann[]; hubs: Hub[]; internal_links: Link[]; internal_links_total: number;
  fix_links: { link_to_now: string; change_to: string; anchor: string; pages: number; where: string }[]; redirects: { from: string; to: string | null; why: string; status_now: number | null; kind: string }[];
  navigation: R; url_structure: { issue: string; pages: number; sample_urls: string[]; fix: string }[]; graph: R; has_gsc: boolean; has_portfolio: boolean;
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const st = await ensureCrawl(ctx);
  const gaps = [...st.gaps];
  const sources = [...st.sources];
  const portfolio = portfolioOf(ctx);
  if (!ctx.prior.keywords) gaps.push("The keyword agent has not run: target pages are the brief's priority pages only, anchors come from Search Console queries or page headings, and hubs are built from the clusters Search Console shows.");
  else sources.push(`Keyword-to-page map: ${portfolio.length} portfolio keyword(s) (keyword agent)`);
  const gsc = await gscPageQueryCsv(ctx);
  if (gsc) sources.push(`Search Console page × query, 90 days to ${gsc.to} (first-party) — for cannibalisation and anchors`);
  else gaps.push("Search Console has no stored rows, so keyword cannibalisation (several pages on one query) cannot be measured.");
  const flows = asArr(obj(ctx.prior.past?.output?.flows).useful).map(obj).slice(0, 8);
  if (flows.length) sources.push(`Audience flows from the past-performance agent (${asStr(obj(ctx.prior.past?.output?.flows).source) || "GA4"})`);
  const { path } = await ctx.csv(PAGES_SQL, [c.id]);
  const a = await ctx.py<Audit>("architecture_audit", { pages_csv: path, gsc_csv: gsc?.path ?? null, portfolio, clusters: asArr(ctx.prior.keywords?.output?.clusters).slice(0, 80), seeds: seedsOf(ctx), brand_terms: c.brand_terms ?? [],
    priority_pages: c.priority_pages ?? [], start_url: st.site?.start_url || c.brand_url, depth: c.depth }, 240_000);
  const hasGraph = asNum(a.graph.pages) ? true : false;
  ctx.log(`Architecture: ${n0(a.graph.pages)} pages, ${n0(a.graph.links)} internal links; max depth ${n0(a.graph.max_depth)}; ${a.orphans.length} orphan(s); ${a.cannibalisation.length} cannibalised keyword(s); ${a.hubs.length} hub(s); ${a.internal_links_total} link(s) to add; ${a.redirects.length} redirect(s).`);
  if (a.internal_links_total > a.internal_links.length) gaps.push(`${a.internal_links_total} internal links are recommended; the ${a.internal_links.length} with the highest priority are listed (cap for the '${c.depth}' depth setting).`);

  const llm = hasGraph ? await ctx.llm({
    system: `${STYLE} You are writing the site-architecture section. Return JSON only: {"summary": string (2 short paragraphs: how authority flows now and what the structure should become), "findings": string[] (max 6, each naming pages), "hub_notes": [{"cluster": string, "note": string}] (max 6: what each hub is for and what it lacks), "navigation": string[] (max 4: navigation, breadcrumb, footer or URL-structure points), "risks": string[] (max 3)}. Use only the figures given.`,
    prompt: `Brief:\n${clip(briefBlock(c), 2200)}\n\nGraph: ${clip(a.graph, 600)}\nClick depth of indexable pages: ${clip(a.depth, 500)}\nTarget pages (depth, inlinks, internal rank 0–100): ${clip(a.targets, 3000, 20)}\nDeep or unreachable targets: ${clip(a.deep_targets, 2000, 12)}\nOrphans: ${clip(a.orphans, 1500, 10)}\nStrongest pages by internal PageRank: ${clip(a.authority.slice(0, 12), 1800, 12)}\nCannibalisation (first-party): ${clip(a.cannibalisation.map((x) => ({ keyword: x.keyword, impressions: x.impressions, urls: x.urls.map(pathOf), decision: x.decision, keep: pathOf(x.keep) })), 2500, 12)}\nHubs: ${clip(a.hubs.map((h) => ({ cluster: h.cluster, pillar: h.pillar ? pathOf(h.pillar) : null, supporting: h.supporting.map(pathOf), missing: h.missing })), 3500, 10)}\nNavigation: ${clip(a.navigation, 1800, 12)}\nURL structure issues: ${clip(a.url_structure, 800, 6)}\nAudience flows that convert (from the past-performance agent): ${clip(flows, 1200, 8)}\nGaps: ${clip(gaps, 1000, 6)}`,
    json: true,
  }) : null;
  const j = obj(llm?.json);
  const mode: "llm" | "rules" = llm && asStr(j.summary) ? "llm" : "rules";
  const deepest = a.depth.filter((d) => /^\d+$/.test(d.depth)).slice(-1)[0];
  const unreach = a.depth.find((d) => !/^\d+$/.test(d.depth));
  const top = a.authority[0];
  const summary = asStr(j.summary, 1600) || (!hasGraph
    ? `No page of ${siteLabel(ctx)} is stored, so the structure could not be mapped. ${gaps[0] ?? ""}`
    : `${siteLabel(ctx)} has ${n0(a.graph.pages)} pages joined by ${n0(a.graph.links)} internal links. The deepest indexable page sits ${deepest?.depth ?? "—"} clicks from the home page${unreach ? `, and ${unreach.pages} indexable page(s) cannot be reached by links at all` : ""}. ` +
      `Internal authority (PageRank over followed links) concentrates on ${a.authority.slice(0, 3).map((x) => pathOf(asStr(x.url))).join(", ")}${top ? "" : ""}; ${a.deep_targets.length} target page(s) are three or more clicks deep or unlinked.` +
      `\n\n${a.cannibalisation.length ? `${a.cannibalisation.length} keyword(s) are split between two or more pages in Search Console. ` : a.has_gsc ? "No keyword is split between pages on the thresholds used. " : ""}` +
      `The plan is ${a.internal_links_total} specific link(s) to add, ${a.fix_links.length} link(s) to repoint away from redirects, ${a.redirects.length} redirect(s) and ${a.hubs.length} topic hub(s) to complete.`);
  const hubNotes = new Map(asArr(j.hub_notes).map(obj).map((h) => [asStr(h.cluster), asStr(h.note, 400)]));
  const hubs = a.hubs.map((h) => ({ ...h, note: hubNotes.get(h.cluster) || h.note }));
  const findings = strList(j.findings, 6), navNotes = strList(j.navigation, 4), risks = strList(j.risks, 3);

  // ── evidence + actions
  const ev = evidenceBook("AE");
  const eGraph = ev.add("crawl", `crawl_pages.links where campaign_id = ${c.id} and is_own (${n0(a.graph.pages)} pages, ${n0(a.graph.links)} links)`, "The internal link graph depth, PageRank and orphans were computed from");
  const eGsc = gsc ? ev.add("gsc", `gsc_rows: page × query, web, 90 days to ${gsc.to}`, "First-party impressions and clicks per page for each query") : null;
  const eKw = portfolio.length ? ev.add("keyword", "agent_runs.keywords.output.portfolio (target_page per keyword)", "Which page each keyword should rank with") : null;
  const actions: Action[] = [];
  const id = () => `A-${String(actions.length + 1).padStart(3, "0")}`;
  if (a.fix_links.length) actions.push({
    id: id(), title: `Repoint ${a.fix_links.length} internal link(s) that go through a redirect`, detail: `${a.fix_links.map((f) => `${pathOf(f.link_to_now)} is linked from ${f.pages} page(s)`).slice(0, 4).join("; ")}. Each click and each crawl takes an extra hop.`,
    how_to: `Change the href of each link to the final URL:\n${a.fix_links.map((f) => `- ${f.link_to_now} → ${f.change_to}${f.anchor ? ` (anchor “${f.anchor}”)` : ""} — ${f.where}`).join("\n")}`,
    workstream: "architecture", owner: "developer", page: a.fix_links[0].where.startsWith("shared") ? "shared navigation / footer" : a.fix_links[0].link_to_now, effort_hours: Math.max(0.5, a.fix_links.length * 0.25),
    impact: { metric: "links repointed", value: a.fix_links.reduce((s, f) => s + f.pages, 0), basis: "observed" }, priority: 1, evidence_ids: [eGraph],
  });
  const byTo = new Map<string, Link[]>();
  for (const l of a.internal_links) byTo.set(l.to, [...(byTo.get(l.to) ?? []), l]);
  for (const [to, ls] of [...byTo.entries()].sort((x, y) => Math.min(...x[1].map((l) => l.priority)) - Math.min(...y[1].map((l) => l.priority))).slice(0, 40)) {
    const t = a.targets.find((x) => x.url === to) ?? a.authority.find((x) => x.url === to);
    const e = ev.add("crawl", `crawl_pages url=${to}: depth ${t?.depth ?? "unreachable"}, ${n0(t?.inlinks)} inlinks, internal rank ${t?.internal_rank ?? "—"}`, ls[0].why.slice(0, 200));
    actions.push({
      id: id(), title: `Add ${ls.length} internal link(s) to ${pathOf(to)}`, detail: ls[0].why,
      how_to: `Add a contextual link in the body copy of each page (not only in the footer):\n${ls.map((l) => `- On ${l.from} link the words “${l.anchor}” to ${l.to}`).join("\n")}\nKeep the anchor as written or a close natural variant; do not use “click here”.`,
      workstream: "architecture", owner: "seo", page: to, cluster: ls[0].to_cluster || undefined, keywords: [ls[0].anchor], effort_hours: Math.round(ls.length * 0.25 * 10) / 10, impact: { metric: "internal links added", value: ls.length, basis: "observed" },
      priority: Math.min(...ls.map((l) => l.priority)) as 1 | 2 | 3, evidence_ids: [e, eGraph, ...(eKw ? [eKw] : [])],
    });
  }
  for (const x of a.cannibalisation.slice(0, 15)) {
    const e = ev.add("gsc", `gsc_rows query="${x.keyword}" by page, 90 days`, `${n0(x.impressions)} impressions split across ${x.urls.map(pathOf).join(", ")}`);
    actions.push({
      id: id(), title: `Resolve cannibalisation on “${x.keyword}” — keep ${pathOf(x.keep)}`, detail: `${x.urls.length} pages share ${n0(x.impressions)} impressions and ${n0(x.clicks)} clicks for this query in 90 days (Search Console). Keep ${x.keep}: ${x.keep_why}.`,
      how_to: `${x.others.map((o) => `${o.decision.toUpperCase()} ${o.url}: ${o.why}`).join("\n")}\nThen link every remaining mention of “${x.keyword}” on the site to ${x.keep}.`,
      workstream: "architecture", owner: "seo", page: x.keep, keywords: [x.keyword], effort_hours: x.decision === "merge" ? 4 : 2, impact: { metric: "impressions consolidated (90 days)", value: x.impressions, basis: "observed" }, priority: 2, evidence_ids: [e, ...(eKw ? [eKw] : [])],
    });
  }
  if (a.redirects.length) actions.push({
    id: id(), title: `Implement the redirect map (${a.redirects.length} URL(s))`, detail: `${a.redirects.filter((r) => r.kind === "chain").length} chain(s) to collapse, ${a.redirects.filter((r) => r.kind === "broken").length} broken URL(s), ${a.redirects.filter((r) => r.kind === "cannibalisation").length} consolidation(s), ${a.redirects.filter((r) => r.kind === "url change").length} URL clean-up(s).`,
    how_to: `Add one permanent (301) redirect per line, each straight to its final URL; then update internal links and the sitemap in the same release:\n${a.redirects.slice(0, 80).map((r) => `- ${r.from} → ${r.to ?? "NO TARGET — restore the page or remove the links"}   [${r.why}]`).join("\n")}`.slice(0, 14000),
    workstream: "architecture", owner: "developer", page: `${a.redirects.length} URLs`, effort_hours: Math.max(1, Math.round(a.redirects.length * 0.2 * 10) / 10), impact: { metric: "URLs redirected", value: a.redirects.length, basis: "observed" }, priority: 2, evidence_ids: [eGraph, ...(eGsc ? [eGsc] : [])],
  });
  for (const h of hubs.filter((x) => !x.pillar_exists || x.pages_to_create.length).slice(0, 8)) actions.push({
    id: id(), title: `Complete the “${h.cluster}” topic hub`, detail: h.pillar_exists ? `Pillar ${h.pillar}; ${h.supporting.length} supporting page(s); missing: ${h.missing.slice(0, 4).join("; ")}.` : `No crawled page covers this cluster — the pillar itself has to be created.`,
    how_to: `${h.pillar_exists ? `Keep ${h.pillar} as the pillar.` : "Create a pillar page for the cluster's head term (brief in the on-page agent)."} ${h.pages_to_create.length ? `Create the supporting page(s): ${h.pages_to_create.join(", ")}.` : ""} Link the pillar to every supporting page from a 'related' block near the top, and link each supporting page back to the pillar in its first paragraph with the cluster's head term as anchor.`,
    workstream: "architecture", owner: "seo", page: h.pillar ?? undefined, cluster: h.cluster, effort_hours: 2, impact: null, priority: 3, evidence_ids: [eGraph, ...(eKw ? [eKw] : [])],
  });
  if (a.url_structure.length) actions.push({
    id: id(), title: "Clean up URL structure", detail: a.url_structure.map((u) => `${u.issue}: ${u.pages} page(s)`).join("; "),
    how_to: `${a.url_structure.map((u) => `- ${u.issue} (${u.sample_urls.slice(0, 3).join(", ")}): ${u.fix}`).join("\n")}\nEvery URL change needs its 301 (see the redirect map) in the same release.`,
    workstream: "architecture", owner: "developer", effort_hours: 4, impact: { metric: "URLs affected", value: a.url_structure.reduce((s, u) => s + u.pages, 0), basis: "observed" }, priority: 4, evidence_ids: [eGraph],
  });

  // ── document
  const md: string[] = [`# Site architecture and internal linking — ${siteLabel(ctx)}`, "", summary, ""];
  if (hasGraph) {
    if (findings.length) md.push("## What stands out", "", bullets(findings), "");
    md.push("## Click depth", "", mdTable(["Clicks from home", "Indexable pages"], a.depth.map((d) => [d.depth, d.pages])), "Depth is the shortest path through links found in the raw HTML — links that exist only after JavaScript do not count, exactly as for a crawler that does not render.", "");
    if (a.deep_targets.length) md.push("## Target pages that sit too deep", "", mdTable(["Page", "Depth", "Inlinks", "Internal rank", "Why it matters"], a.deep_targets.slice(0, 10).map((d) => [pathOf(asStr(d.url)), d.depth == null ? "unreachable" : n0(d.depth), n0(d.inlinks), asNum(d.internal_rank) ?? "—", asStr(d.why, 110)])), "");
    md.push("## Internal authority", "", mdTable(["Page", "Internal rank (0–100)", "Inlinks", "Depth", "Target page"], a.authority.slice(0, 10).map((x) => [pathOf(asStr(x.url)), asNum(x.internal_rank) ?? "—", n0(x.inlinks), x.depth == null ? "—" : n0(x.depth), x.is_target ? "yes" : ""])),
      `${asStr(a.graph.method)}. The rank is relative to the strongest page on the site.`, "");
    md.push("## Orphan pages", "", a.orphans.length ? mdTable(["Page", "Type", "In sitemap", "Link it from"], a.orphans.slice(0, 10).map((o) => [pathOf(asStr(o.url)), asStr(o.page_type), o.in_sitemap ? "yes" : "no", strList(o.link_from, 2).map(pathOf).join(", ") || "—"])) : "None found among the crawled pages.", "");
    md.push("## Keyword cannibalisation", "", a.cannibalisation.length ? mdTable(["Keyword", "Impressions 90d", "Pages", "Decision", "Keep"], a.cannibalisation.slice(0, 10).map((x) => [x.keyword, n0(x.impressions), x.urls.map(pathOf).join(", "), x.decision, pathOf(x.keep)]))
      : a.has_gsc ? "No query has two of the brand's pages each taking 20% or more of its impressions." : "Not assessed — Search Console is not connected.", a.cannibalisation.length ? "Figures are Search Console rows (first-party)." : "", "");
    md.push("## Topic hubs", "", hubs.length ? mdTable(["Cluster", "Pillar", "Supporting pages", "Missing"], hubs.slice(0, 10).map((h) => [h.cluster, h.pillar ? pathOf(h.pillar) : "to create", h.supporting.length, (h.missing[0] ?? "complete") + (h.missing.length > 1 ? ` (+${h.missing.length - 1})` : "")])) : "No cluster could be formed — neither a portfolio nor Search Console queries are available.", "");
    for (const h of hubs.filter((x) => x.note).slice(0, 4)) md.push(`- **${h.cluster}** — ${h.note}`);
    md.push("", "## Internal link list", "", a.internal_links.length ? mdTable(["From", "To", "Anchor", "Why"], a.internal_links.slice(0, 14).map((l) => [pathOf(l.from), pathOf(l.to), l.anchor, l.why.slice(0, 90)])) : "No link to add on the checks run.",
      a.internal_links_total > 14 ? `${a.internal_links_total - 14} more in the link sheet.` : "", "");
    if (a.fix_links.length) md.push("## Links to repoint", "", bullets(a.fix_links.slice(0, 8).map((f) => `${pathOf(f.link_to_now)} → ${pathOf(f.change_to)} — ${f.where}`)), "");
    md.push("## Redirect map", "", a.redirects.length ? mdTable(["From", "To", "Reason"], a.redirects.slice(0, 12).map((r) => [pathOf(r.from), r.to ? pathOf(r.to) : "no target", r.why.slice(0, 120)])) : "No redirect is needed on the checks run.", "");
    const nav = obj(a.navigation);
    md.push("## Navigation, breadcrumbs and URLs", "", bullets([
      `${asArr(nav.links).length} link(s) sit in the shared navigation or footer; ${asArr(nav.targets_not_in_nav).length} target page(s) are not among them${asArr(nav.targets_not_in_nav).length ? ` (${strList(nav.targets_not_in_nav, 4).map(pathOf).join(", ")})` : ""}.`,
      `${n0(obj(nav.breadcrumbs).pages_with)} of ${n0(obj(nav.breadcrumbs).pages)} indexable pages show a breadcrumb.`,
      ...(a.url_structure.length ? a.url_structure.map((u) => `${u.issue}: ${u.pages} page(s). ${u.fix}`) : ["URL paths are lower-case, hyphenated and within four folder levels."]),
      ...navNotes,
    ]), "");
    if (risks.length) md.push("## Risks", "", bullets(risks), "");
  }
  if (gaps.length) md.push("## What could not be assessed", "", bullets(gaps.slice(0, 8)), "");

  return {
    mode, markdown: fitDoc(md.join("\n"), ["Risks", "What stands out", "Links to repoint", "Navigation, breadcrumbs and URLs", "Orphan pages"]),
    output: { depth: a.depth, deep_targets: a.deep_targets, orphans: a.orphans, authority: a.authority, cannibalisation: a.cannibalisation, hubs, internal_links: a.internal_links, redirects: a.redirects,
      internal_links_total: a.internal_links_total, fix_links: a.fix_links, targets: a.targets, navigation: a.navigation, url_structure: a.url_structure, graph: a.graph, summary, findings, risks,
      actions, evidence: ev.list, coverage: { sources, gaps } },
  };
}
