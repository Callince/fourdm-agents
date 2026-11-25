import "server-only";
import { tx } from "../../db";
import type { Action, AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, strList, STYLE } from "../shared";
import { PAGES_SQL } from "../../crawl";
import { ensureCrawl, evidenceBook, fitDoc, n0, pathOf, pc, siteInfoOf, siteLabel } from "../../crawl/agentkit";

/**
 * Agent 13 — Technical SEO, schema, JavaScript, code, templates and platform.
 * Crawls the site (Scrapy + a Selenium render of one sample per template), runs every check in Python, and writes the
 * issue register with the exact change for each failure. Recommends only: nothing on the site is touched.
 */

type R = Record<string, unknown>;
type Issue = { id: string; area: string; check: string; severity: "critical" | "high" | "medium" | "low"; status: "fail" | "warn"; urls_affected: number; sample_urls: string[]; template: string; why: string; fix: string;
  effort_hours: number | null; risk: string; measured?: number | null; basis?: string };
type Audit = {
  score: number | null; areas: { area: string; score: number | null; pass: number; warn: number; fail: number; not_assessed: number }[]; issues: Issue[]; wins: { area: string; title: string; note: string }[];
  not_assessed: { area: string; check: string; why: string }[]; schema: { found: { type: string; pages: number }[]; missing: R[]; errors: R[] }; js: { templates: R[]; rendered: number; note: string | null };
  cwv: R; platform: R & { cms: string | null; detected_by: string; limits: string[]; suggestions: string[]; how: Record<string, string> }; vs_competitors: R[]; directives: R[]; templates: R[]; crawl: R; counts: R;
};
type CwvRow = { template: string; url: string; lcp: number | null; inp: number | null; cls: number | null; ttfb: number | null; source: string };

const SEV_PRIORITY: Record<string, 1 | 2 | 3 | 4> = { critical: 1, high: 1, medium: 2, low: 3 };

/** Lab / field speed data for one sample URL per rendered template: PageSpeed when a key works, else what the crawl measured. */
async function speedData(ctx: AgentCtx, gaps: string[]): Promise<{ source: string; basis: string; note: string; rows: CwvRow[]; field: R | null }> {
  const limit = ctx.campaign.depth === "deep" ? 10 : 5;
  const samples = await tx([ctx.tenantId], (q) => q.q<{ url: string; template: string; load_ms: number | null; lab: R | null }>(
    `select url, template, load_ms, facts->'lab' lab from crawl_pages where campaign_id = $1 and is_own and status = 200 and render_diff is not null
     order by coalesce((render_diff->>'words_rendered')::int, 0) - coalesce((render_diff->>'words_raw')::int, 0) desc, inlinks desc nulls last, url limit $2`, [ctx.campaign.id, limit]));
  const fromCrawl = (label: string, basis: string, note: string) => ({
    source: label, basis, note, field: null,
    rows: samples.filter((s) => s.lab).map((s) => ({ template: s.template, url: s.url, lcp: asNum(obj(s.lab).lcp), inp: asNum(obj(s.lab).inp), cls: asNum(obj(s.lab).cls), ttfb: asNum(obj(s.lab).ttfb), source: label })),
  });
  if (ctx.campaign.is_demo) {
    ctx.log("Demo brand: speed figures are synthetic lab values from the demo site — PageSpeed is not called for a site that is not on the web.");
    return fromCrawl("demo lab values (synthetic)", "lab", "synthetic lab values for the demo site, not Core Web Vitals field data");
  }
  if (!samples.length) return { source: "none", basis: "lab", note: "No template was rendered, so there is no page to measure.", rows: [], field: null };
  try {
    const { pagespeed } = await import("../../providers");
    const rows: CwvRow[] = [];
    let field: R | null = null;
    for (const s of samples) {
      const r = await pagespeed(ctx.tenantId, s.url, "mobile");
      rows.push({ template: s.template, url: s.url, lcp: asNum(r.lab.lcp), inp: asNum(r.field?.inp), cls: asNum(r.lab.cls), ttfb: asNum(r.lab.ttfb), source: "PageSpeed Insights (mobile lab)" });
      if (r.field && !field) field = { url: s.url, ...r.field, source: "Chrome UX Report (field, 75th percentile)" };
      ctx.log(`PageSpeed: ${pathOf(s.url)} — LCP ${n0(r.lab.lcp)} ms${r.cached ? " (cached)" : ""}`);
    }
    return { source: "PageSpeed Insights, mobile, lab" + (field ? " + Chrome UX Report field data" : ""), basis: "lab", note: field ? "lab values per template; field data (real Chrome users) where Google has enough" : "lab values; Google has no field data for these URLs", rows, field };
  } catch (e) {
    const err = e as Error & { reason?: string; hint?: string };
    const why = err.reason ? `PageSpeed is not available (${err.reason}${err.hint ? ` — ${err.hint}` : ""})` : `PageSpeed could not be read (${err.message})`;
    ctx.log(`${why}. Falling back to the timings measured by the crawl's own headless Chrome.`);
    const fb = fromCrawl("this crawl's headless Chrome (desktop, unthrottled)", "lab", "measured once per template by the crawler's own browser on this machine's connection — a lab reading, not Core Web Vitals field data; INP cannot be measured without real interactions");
    gaps.push(`${why}. ${fb.rows.length ? "Speed figures are lab readings from the crawl's own browser, labelled as such" : "No lab or field speed data is available, so Core Web Vitals are not assessed"}; server response time is the crawl's own timing.`);
    return fb;
  }
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const st = await ensureCrawl(ctx, { refresh: true, maxAgeHours: 6 });
  const gaps = [...st.gaps];
  const sources = [...st.sources];
  const directives = strList(obj(ctx.prior.algorithms?.output?.directives).technical, 30, 400);
  if (!ctx.prior.algorithms) gaps.push("The algorithm agent has not run, so checks are not marked against its directives (they are still marked pass / warn / fail on their own thresholds).");
  else sources.push(`${directives.length} technical directive(s) from the algorithm agent`);

  const cwv = st.site?.pages ? await speedData(ctx, gaps) : { source: "none", basis: "lab", note: "The site was not crawled.", rows: [], field: null };
  if (cwv.rows.length) sources.push(`Speed: ${cwv.source}`);
  const { path } = await ctx.csv(PAGES_SQL, [c.id]);
  const a = await ctx.py<Audit>("technical_audit", { pages_csv: path, site_info: siteInfoOf(st.site), brand: c.brand, brand_url: /^https?:/i.test(c.brand_url) ? c.brand_url : `https://${c.brand_url}`,
    cms_brief: c.platform?.cms ?? "", directives, cwv }, 240_000);
  for (const n of a.not_assessed) if (!gaps.some((g) => g.includes(n.check))) gaps.push(`Not assessed — ${n.check}: ${n.why}`);
  if (obj(a.crawl).capped) gaps.push(`The crawl stopped at its ${n0(obj(a.crawl).max_pages)}-page cap for the '${c.depth}' depth setting; pages beyond it are not assessed.`);
  ctx.log(`Technical health ${a.score ?? "—"}/100 — ${a.issues.length} issue(s): ${n0(a.counts.critical)} critical, ${n0(a.counts.high)} high, ${n0(a.counts.medium)} medium, ${n0(a.counts.low)} low.`);

  // platform suggestions (rules): where each failing family is fixed on this platform
  const fam = (re: RegExp) => a.issues.filter((i) => re.test(i.check)).length;
  const how = a.platform.how ?? {};
  const cms = a.platform.cms;
  const rules: string[] = [];
  if (fam(/raw HTML|server-rendered|after JavaScript/i)) rules.push(`Rendering — ${how.js}`);
  if (a.schema.missing.length || fam(/Structured data/i)) rules.push(`Structured data — ${how.schema}`);
  if (fam(/sitemap/i)) rules.push(`Sitemap — ${how.sitemap}`);
  if (fam(/Redirect|redirects|missing pages/i)) rules.push(`Redirects and links — ${how.redirect}`);
  if (fam(/HTML is delivered|Paint|Layout Shift|cached|render-blocking/i)) rules.push(`Speed — ${how.perf}`);
  if (fam(/<title>|H1|Open Graph|canonical|head tags/i)) rules.push(`Head tags — ${how.meta}`);
  if (fam(/robots\.txt/i)) rules.push(`robots.txt — ${how.robots}`);
  a.platform.suggestions = rules;

  // ── evidence + actions
  const ev = evidenceBook("TE");
  const eCrawl = ev.add("crawl", `crawl_pages where campaign_id = ${c.id} and is_own (${n0(a.crawl.pages)} URLs, ${asStr(a.crawl.method) || "crawl"})`, "The stored crawl every check below was computed from");
  const actions: Action[] = a.issues.slice(0, 60).map((i, n) => {
    const e = ev.add("crawl", `crawl_pages: check “${i.check}” — ${i.urls_affected} URL(s): ${i.sample_urls.slice(0, 5).join(", ")}`, `${i.status === "fail" ? "Fails" : "Warning"}: ${i.check}`);
    return {
      id: `T-${String(n + 1).padStart(3, "0")}`, title: `${i.status === "fail" ? "Fix" : "Improve"}: ${i.check.charAt(0).toLowerCase()}${i.check.slice(1)}`.slice(0, 200),
      detail: `${i.why} Affects ${i.urls_affected} URL(s)${i.template ? ` — template(s): ${i.template}` : ""}. Severity ${i.severity}; risk of the change ${i.risk}. Register id ${i.id}.`,
      how_to: i.fix, workstream: "technical", owner: /sitemap|robots|anchor|canonicalised/i.test(i.check) ? "seo" : "developer", page: i.template || i.sample_urls[0] || undefined,
      effort_hours: i.effort_hours, impact: { metric: "URLs affected", value: i.urls_affected, basis: "observed" }, priority: SEV_PRIORITY[i.severity] ?? 3, evidence_ids: [e, eCrawl],
    };
  });
  for (const r of asArr(a.js.templates).map(obj).filter((r) => r.risk !== "low")) ev.add("crawl", `crawl_pages.render_diff for ${asStr(r.sample_url)}`, `Raw HTML ${n0(r.words_raw)} words / ${n0(r.links_raw)} links; rendered ${n0(r.words_rendered)} words / ${n0(r.links_rendered)} links`);
  if (st.site) ev.add("crawl", `crawl_sites: robots.txt (HTTP ${st.site.robots_status ?? "—"}) and ${asArr(st.site.sitemaps).length} sitemap file(s)`, "robots.txt and sitemap as fetched");
  for (const r of cwv.rows.slice(0, 5)) ev.add(cwv.source.startsWith("PageSpeed") ? "web" : "crawl", `${cwv.source}: ${r.url}`, `LCP ${n0(r.lcp)} ms, CLS ${r.cls ?? "—"}, TTFB ${n0(r.ttfb)} ms`);

  // ── model: meaning and order of work (never a number)
  const top = a.issues.slice(0, 18).map((i) => ({ id: i.id, severity: i.severity, area: i.area, check: i.check, urls: i.urls_affected, template: i.template, why: i.why.slice(0, 260) }));
  const llm = a.issues.length || a.wins.length ? await ctx.llm({
    system: `${STYLE} You are writing the technical SEO section. Return JSON only: {"summary": string (2 short paragraphs: the state of the site and what it costs the objective), "where_we_win": string[] (max 5), "where_we_lack": string[] (max 6, each naming the template or URL pattern), "sequence": string[] (max 6: the order to do the work in and why, referring to register ids), "platform_suggestions": string[] (max 5, specific to the detected platform), "risks": string[] (max 4)}. Do not restate scores or counts other than those given.`,
    prompt: `Brief:\n${clip(briefBlock(c), 2500)}\n\nHealth: ${clip({ score: a.score, areas: a.areas, counts: a.counts, crawl: a.crawl }, 2500)}\n\nIssue register (most severe first):\n${clip(top, 7000, 18)}\n\nPassed checks:\n${clip(a.wins.map((w) => w.title), 1800, 30)}\n\nJavaScript raw vs rendered:\n${clip(a.js.templates, 1800, 10)}\n\nSchema: found ${clip(a.schema.found, 600, 12)}; missing ${clip(asArr(a.schema.missing).map(obj).map((m) => ({ type: m.type, page_type: m.page_type, pages: m.pages })), 900, 12)}\n\nPlatform: ${clip({ cms: a.platform.cms, detected_by: a.platform.detected_by, limits: a.platform.limits }, 1500)}\n\nSpeed (${cwv.source}; ${cwv.note}): ${clip(cwv.rows, 1200, 8)}\n\nAgainst competitors (crawl): ${clip(a.vs_competitors, 1500, 8)}\n\nAlgorithm directives and status: ${clip(a.directives, 2000, 12)}\n\nGaps: ${clip(gaps, 1200, 8)}`,
    json: true,
  }) : null;
  const j = obj(llm?.json);
  const mode: "llm" | "rules" = llm && asStr(j.summary) ? "llm" : "rules";
  const worst = [...a.areas].filter((x) => x.score != null).sort((x, y) => (x.score ?? 0) - (y.score ?? 0))[0];
  const best = [...a.areas].filter((x) => x.score != null).sort((x, y) => (y.score ?? 0) - (x.score ?? 0))[0];
  const summary = mode === "llm" ? asStr(j.summary, 1600) : !st.site?.pages
    ? `The site ${siteLabel(ctx)} could not be read, so there is no technical assessment yet. ${gaps[0] ?? ""}`
    : `${siteLabel(ctx)} scores ${a.score ?? "—"} out of 100 on the checks that could be run: ${n0(a.crawl.pages)} URLs crawled, ${n0(a.crawl.indexable)} indexable, ${a.js.rendered} template(s) rendered in a browser. ` +
      `${a.issues.length} issue(s) are open — ${n0(a.counts.critical)} critical, ${n0(a.counts.high)} high, ${n0(a.counts.medium)} medium and ${n0(a.counts.low)} low — with about ${n0(a.counts.effort_hours)} hours of work in total.` +
      (worst && best && worst.area !== best.area ? `\n\nThe weakest area is ${worst.area} (${worst.score}/100) and the strongest is ${best.area} (${best.score}/100). The first fixes are ${a.issues.slice(0, 3).map((i) => `${i.id} (${i.check.toLowerCase()})`).join("; ")}.` : "");
  const win = mode === "llm" && strList(j.where_we_win, 5).length ? strList(j.where_we_win, 5) : a.wins.slice(0, 6).map((w) => `${w.title}${w.note ? ` — ${w.note}` : ""}`);
  const lack = mode === "llm" && strList(j.where_we_lack, 6).length ? strList(j.where_we_lack, 6) : a.issues.slice(0, 6).map((i) => `${i.status === "fail" ? "Fails" : "Warning"}: ${i.check.charAt(0).toLowerCase()}${i.check.slice(1)} — ${i.urls_affected} URL(s)${i.template ? `, ${i.template}` : ""}`);
  const sequence = mode === "llm" && strList(j.sequence, 6).length ? strList(j.sequence, 6) : [
    ...(a.issues.some((i) => i.severity === "critical") ? [`First, the critical items (${a.issues.filter((i) => i.severity === "critical").map((i) => i.id).join(", ")}): they stop pages being crawled or indexed at all.`] : []),
    ...(a.issues.some((i) => /redirect|missing pages|navigation/i.test(i.check + i.template)) ? ["Then links and redirects that sit in shared templates — one edit fixes every page."] : []),
    ...(a.issues.some((i) => i.area === "JavaScript" && i.status === "fail") ? ["Then server-side rendering of the templates whose copy and links exist only after JavaScript: until that is done, content and schema work on those templates is invisible to crawlers that do not render."] : []),
    ...(a.schema.missing.length ? ["Then the structured data build pack, template by template, highest-value page types first."] : []),
    "Then head-tag and template hygiene, and last the low-severity warnings.",
  ];
  if (mode === "llm") a.platform.suggestions = [...new Set([...strList(j.platform_suggestions, 5), ...rules])].slice(0, 8);
  const risks = mode === "llm" ? strList(j.risks, 4) : [];

  const md: string[] = [`# Technical SEO — ${siteLabel(ctx)}`, "", summary, ""];
  if (st.site?.pages) {
    md.push("## Health score by area", "", mdTable(["Area", "Score /100", "Pass", "Warning", "Fail", "Not assessed"], a.areas.map((x) => [x.area, x.score ?? "not assessed", x.pass, x.warn, x.fail, x.not_assessed])),
      `Overall **${a.score ?? "—"}/100**, weighted by area. A check that could not be run is left out of the score, never counted as a pass.`, "");
    md.push("## What was read", "", bullets([
      `${n0(a.crawl.pages)} URLs on ${siteLabel(ctx)} (${n0(a.crawl.html_pages)} HTML pages, ${n0(a.crawl.indexable)} indexable, ${n0(a.crawl.redirects)} redirects) — ${asStr(a.crawl.method) || "crawl"}${obj(a.crawl).capped ? `, stopped at the ${n0(a.crawl.max_pages)}-page cap` : ""}.`,
      `robots.txt answered HTTP ${a.crawl.robots_status ?? "—"}; ${a.crawl.sitemap_urls != null ? `${n0(a.crawl.sitemap_urls)} URL(s) in the XML sitemap` : "no sitemap read"}.`,
      st.site?.source === "demo" ? `${a.js.rendered} template(s) compared raw against rendered (demo brand: the rendered documents are generated, no browser was opened).`
        : `${a.js.rendered} template(s) opened in headless Chrome to compare raw HTML with the rendered page${a.js.note ? ` — ${a.js.note}` : ""}.`,
      ...(asNum(a.crawl.competitor_pages) ? [`${n0(a.crawl.competitor_pages)} competitor page(s) that rank for target keywords, for the like-for-like comparison.`] : []),
    ]), "");
    md.push("## Where the site wins", "", bullets(win.length ? win : ["No check passed on the pages that could be read."]), "");
    md.push("## Where it lacks", "", bullets(lack.length ? lack : ["No failing check."]), "");
    if (a.issues.length) md.push("## Issue register", "", mdTable(["Id", "Severity", "Result", "Area", "Check", "URLs", "Hours"], a.issues.slice(0, 12).map((i) => [i.id, i.severity, i.status === "fail" ? "fails" : "warning", i.area, i.check, i.urls_affected, i.effort_hours])),
      a.issues.length > 12 ? `${a.issues.length - 12} more in the register view. Every row carries the exact change in the change document.` : "Every row carries the exact change in the change document.", "");
    if (a.issues.length) md.push("## The first three fixes", "", ...a.issues.slice(0, 3).flatMap((i) => [`**${i.id} — ${i.check}** (${i.severity}, ${i.urls_affected} URL(s))`, "", `${i.why}`, "", `*How:* ${i.fix.split("\n\n<script")[0].slice(0, 320)}${i.fix.length > 320 ? "… (full steps in the change document)" : ""}`, ""]));
    md.push("## Order of work", "", sequence.map((s, n) => `${n + 1}. ${s}`).join("\n"), "");
    const jt = asArr(a.js.templates).map(obj);
    if (jt.length) md.push("## JavaScript: raw HTML against the rendered page", "", mdTable(["Template", "Words raw", "Words rendered", "Links raw", "Links rendered", "Risk"], jt.slice(0, 10).map((r) => [asStr(r.template), n0(r.words_raw), n0(r.words_rendered), n0(r.links_raw), n0(r.links_rendered), asStr(r.risk)])), "");
    md.push("## Structured data", "", a.schema.found.length ? `Found: ${a.schema.found.slice(0, 10).map((f) => `${f.type} (${f.pages})`).join(", ")}.` : "No structured data was found on the site.", "");
    const sm = asArr(a.schema.missing).map(obj);
    if (sm.length) md.push(mdTable(["Missing type", "Where", "Pages", "Placeholders to fill"], sm.slice(0, 10).map((m) => [asStr(m.type), asStr(m.page_type), n0(m.pages), n0(m.placeholders)])), "Ready JSON-LD for each is in the schema build pack; values the crawl could not know are marked “REPLACE:”.", "");
    if (cwv.rows.length) md.push("## Speed", "", `Source: ${cwv.source} — ${cwv.note}.`, "", mdTable(["Template", "LCP ms", "INP ms", "CLS", "TTFB ms"], cwv.rows.slice(0, 8).map((r) => [r.template, n0(r.lcp), r.inp == null ? "not measured" : n0(r.inp), r.cls ?? "—", n0(r.ttfb)])), "");
    md.push("## Platform", "", `Detected: **${cms ?? "not identified"}** (${a.platform.detected_by}).${a.platform.matches_brief === false ? ` The brief says “${asStr(a.platform.brief_cms)}”.` : ""}`, "", bullets([...a.platform.limits.slice(0, 3), ...a.platform.suggestions.slice(0, 4)]), "");
    const vs = a.vs_competitors.map(obj);
    if (vs.length) md.push("## Against the competitor pages that rank", "", mdTable(["Check (crawl)", "Brand", "Competitor median", "Verdict"], vs.map((v) => [asStr(v.check), v.unit === "%" ? pc(v.brand) : n0(v.brand), v.unit === "%" ? pc(v.competitor_median) : n0(v.competitor_median), asStr(v.verdict) || "—"])), "");
    const dr = a.directives.map(obj);
    if (dr.length) md.push("## Against the algorithm directives", "", mdTable(["Directive", "Status"], dr.slice(0, 10).map((d) => [asStr(d.directive, 140), asStr(d.status)])), "");
    if (risks.length) md.push("## Risks", "", bullets(risks), "");
  }
  if (gaps.length) md.push("## What could not be assessed", "", bullets(gaps.slice(0, 10)), "");

  return {
    mode, markdown: fitDoc(md.join("\n"), ["Against the algorithm directives", "Risks", "Against the competitor pages that rank", "Order of work", "The first three fixes", "Speed", "Where it lacks"]),
    output: {
      score: a.score, areas: a.areas, issues: a.issues, wins: a.wins, schema: a.schema, js: a.js, cwv: a.cwv, platform: a.platform, vs_competitors: a.vs_competitors,
      crawl: { ...a.crawl, crawled_at: st.site?.crawled_at ?? null, site: st.site?.site ?? null, source: st.site?.source ?? null },
      directives: a.directives, templates: a.templates, not_assessed: a.not_assessed, counts: a.counts, summary, where_we_win: win, where_we_lack: lack, sequence, risks, notes: st.notes,
      actions, evidence: ev.list, coverage: { sources, gaps },
    },
  };
}
