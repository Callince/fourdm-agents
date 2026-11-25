import "server-only";
import { tx } from "../../db";
import type { Action, AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, strList, STYLE } from "../shared";
import { PAGES_SQL } from "../../crawl";
import { ensureCrawl, evidenceBook, fitDoc, n0, pathOf, pc, siteLabel } from "../../crawl/agentkit";

/**
 * Agent 18 — International and multilingual SEO. The pipeline runs it only when the brief's scope includes it.
 * Market structure and hreflang are read from the crawl; clicks by country are the brand's own Search Console rows.
 */

type R = Record<string, unknown>;
type Market = { market: string; code: string; language: string; hreflang_code: string; clicks: number | null; impressions: number | null; position: number | null; share: number | null; has_section: boolean; section: string | null; has_hreflang: boolean; proposed_url: string };
type Issue = { issue: string; severity: string; pages: number; sample_urls: string[]; fix: string };
type Plan = { title: string; detail: string; how_to: string; effort_hours: number; kind: string };
type Audit = { in_scope: boolean; markets: Market[]; other_countries: R[]; structure: { current: string; recommended: string; why: string; languages: number; evidence: R }; hreflang: { found: number; pages: number; languages: R[]; issues: Issue[]; snippet: string };
  localisation: { market: string; notes: string[] }[]; engines: R[]; plan: Plan[]; has_gsc_country: boolean };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const st = await ensureCrawl(ctx);
  const gaps = [...st.gaps];
  const sources = [...st.sources];
  if (!ctx.geo.multi_market) gaps.push(`The brief's geography (“${c.geography}”) and languages (“${c.languages}”) name one market; the audit below still checks hreflang and language tags, but a per-market structure only matters once a second market is added.`);
  const max = await tx([ctx.tenantId], (q) => q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from gsc_rows where tenant_id = $1 and country <> ''`, [ctx.tenantId])).catch(() => null);
  let gscPath: string | null = null;
  if (max?.d) {
    const r = await ctx.csv(`select upper(country) country, sum(clicks)::float clicks, sum(impressions)::float impressions, (sum(position * impressions) / nullif(sum(impressions), 0))::float position
                             from gsc_rows where tenant_id = $1 and country <> '' and search_type = 'web' and date > $2::date - 90 group by 1 order by 2 desc limit 300`, [ctx.tenantId, max.d]);
    gscPath = r.path;
    sources.push(`Search Console clicks by country, 90 days to ${max.d} (first-party)`);
  } else gaps.push("Search Console has no rows split by country, so demand per market is not shown.");
  const { path } = await ctx.csv(PAGES_SQL, [c.id]);
  const a = await ctx.py<Audit>("international_audit", { pages_csv: path, gsc_country_csv: gscPath, countries: ctx.geo.countries.map((x) => ({ name: x.name, code: x.code, language_code: x.language_code })), engines: ctx.geo.engines,
    languages: c.languages, brand_url: /^https?:/i.test(c.brand_url) ? c.brand_url : c.brand_url ? `https://${c.brand_url}` : st.site?.start_url ?? "" }, 180_000);
  if (!ctx.prior.keywords) gaps.push("The keyword agent has not run, so there is no portfolio to localise per market yet.");
  gaps.push("Search demand per market for keywords the site does not rank for yet needs market keyword data (DataForSEO / Ahrefs per country); this agent reads only the crawl and first-party clicks.");
  ctx.log(`International: ${a.markets.length} market(s); structure today — ${a.structure.current}; hreflang on ${a.hreflang.found} of ${a.hreflang.pages} page(s); ${a.hreflang.issues.length} issue type(s).`);

  const hasPages = a.hreflang.pages > 0;
  const llm = hasPages ? await ctx.llm({
    system: `${STYLE} You are writing the international SEO section. Return JSON only: {"summary": string (2 short paragraphs), "structure_note": string (why the recommended structure fits this brand), "market_notes": [{"market": string, "note": string}] (what to localise for each market — currency, units, terms, competitors to expect — without inventing figures), "risks": string[] (max 4)}.`,
    prompt: `Brief:\n${clip(briefBlock(c), 2200)}\n\nMarkets (clicks are first-party Search Console): ${clip(a.markets, 2500, 12)}\nOther countries sending clicks: ${clip(a.other_countries, 800, 8)}\nStructure now: ${clip(a.structure, 1500)}\nhreflang: ${clip({ found: a.hreflang.found, pages: a.hreflang.pages, languages: a.hreflang.languages, issues: a.hreflang.issues.map((i) => ({ issue: i.issue, severity: i.severity, pages: i.pages })) }, 2000)}\nEngines that matter in these markets (assumed weights): ${clip(a.engines, 1200, 6)}\nGaps: ${clip(gaps, 1000, 6)}`,
    json: true,
  }) : null;
  const j = obj(llm?.json);
  const mode: "llm" | "rules" = llm && asStr(j.summary) ? "llm" : "rules";
  const summary = asStr(j.summary, 1500) || (!hasPages
    ? `No page of ${siteLabel(ctx)} is stored, so the international set-up could not be read. ${gaps[0] ?? ""}`
    : `The brief covers ${a.markets.length} market(s) — ${a.markets.map((m) => m.market).join(", ")} — in ${a.structure.languages} language(s). Today the site is ${a.structure.current}: ${a.markets.filter((m) => m.has_section).length} of ${a.markets.length} markets have a section of their own and ${a.hreflang.found} of ${a.hreflang.pages} pages carry hreflang. ` +
      `${a.has_gsc_country ? `Search Console shows ${a.markets.filter((m) => m.clicks != null).map((m) => `${n0(m.clicks)} clicks from ${m.market}`).join(", ") || "no clicks from the briefed markets"} in the last 90 days.` : "Clicks by country are not available."}` +
      `\n\nThe recommendation is ${a.structure.recommended}. ${a.structure.why}`);
  const notes = new Map(asArr(j.market_notes).map(obj).map((m) => [asStr(m.market), asStr(m.note, 500)]));
  const localisation = a.localisation.map((l) => ({ ...l, notes: notes.get(l.market) ? [...l.notes, notes.get(l.market)!] : l.notes }));
  const risks = strList(j.risks, 4);

  const ev = evidenceBook("IE");
  const eCrawl = ev.add("crawl", `crawl_pages.hreflang, facts.lang and URL structure where campaign_id = ${c.id} and is_own (${a.hreflang.pages} pages)`, "hreflang, lang attributes and market sections as crawled");
  const eGsc = a.has_gsc_country ? ev.add("gsc", `gsc_rows by country, web, 90 days to ${max?.d}`, "First-party clicks and impressions per country") : null;
  const actions: Action[] = a.plan.map((p, n) => ({
    id: `I-${String(n + 1).padStart(3, "0")}`, title: p.title.slice(0, 200), detail: p.detail, how_to: p.how_to, workstream: p.kind === "localisation" ? "content" : "technical", owner: p.kind === "localisation" ? "writer" : p.kind === "structure" ? "developer" : "developer",
    effort_hours: p.effort_hours, impact: null, priority: (p.kind === "structure" ? 1 : p.kind === "hreflang" ? 2 : 3) as 1 | 2 | 3, evidence_ids: [eCrawl, ...(eGsc && p.kind !== "hreflang" ? [eGsc] : [])],
  }));

  const md: string[] = [`# International and multilingual SEO — ${siteLabel(ctx)}`, "", summary, ""];
  if (hasPages) {
    md.push("## Markets in the brief", "", mdTable(["Market", "Language", "hreflang code", "Clicks 90d", "Share of clicks", "Avg position", "Own section today"], a.markets.map((m) => [m.market, m.language, m.hreflang_code, m.clicks == null ? "no rows" : n0(m.clicks), pc(m.share), m.position ?? "—", m.has_section ? `yes (${m.section})` : "no"])),
      a.has_gsc_country ? "Clicks and positions are the brand's own Search Console rows (first-party); a market with no rows sends no measured demand to the site yet." : "Clicks by country are not available.", "");
    if (a.other_countries.length) md.push(`Other countries sending clicks, not in the brief: ${a.other_countries.slice(0, 6).map((o) => `${asStr(o.country)} (${n0(o.clicks)})`).join(", ")}.`, "");
    md.push("## Structure", "", `**Today:** ${a.structure.current}.`, "", `**Recommended:** ${a.structure.recommended}. ${asStr(j.structure_note, 600) || a.structure.why}`, "",
      mdTable(["Option", "When it fits", "Cost"], [["Folders on the main domain (/en-in/, /de-de/)", "Default: one domain's authority serves every market", "Lowest — one site, one link profile"], ["Sub-domains (de.example.com)", "Separate teams or platforms per market", "Each sub-domain earns authority largely on its own"],
        ["Country domains (example.de)", "Markets that expect a local domain, or a separate engine such as Baidu or Yandex", "Highest — hosting, links and brand per domain"]]), "");
    md.push("## hreflang audit", "", `${a.hreflang.found} of ${a.hreflang.pages} crawled pages carry hreflang${a.hreflang.languages.length ? ` (${a.hreflang.languages.slice(0, 8).map((l) => `${asStr(l.code)}: ${n0(l.pages)}`).join(", ")})` : ""}.`, "",
      a.hreflang.issues.length ? mdTable(["Issue", "Severity", "Pages", "Fix"], a.hreflang.issues.map((i) => [i.issue, i.severity, i.pages, i.fix.slice(0, 150)])) : "No hreflang issue found on the checks run.", "");
    if (a.hreflang.snippet) md.push("The set to print on the home page of every version (sections that do not exist yet are proposals):", "", "```html", a.hreflang.snippet, "```", "", "Every version lists all versions including itself, each URL returns 200 and is self-canonical, and the set is generated from one table of equivalent URLs so return links cannot go missing.", "");
    md.push("## Localisation by market", "", ...localisation.flatMap((l) => [`**${l.market}**`, "", bullets(l.notes), ""]));
    if (a.engines.length) md.push("## Engines beyond Google", "", bullets(a.engines.map((e) => `${asStr(e.engine)} (planning weight ${pc(asNum(e.weight))}, ${asStr(e.basis)}): ${asStr(e.note)}`)), "");
    md.push("## Plan", "", mdTable(["Step", "Kind", "Hours"], a.plan.map((p) => [p.title, p.kind, p.effort_hours])), "");
    md.push("Each step is written out in the change document with the exact code or procedure; nothing is changed on the site by this application.", "");
    if (risks.length) md.push("## Risks", "", bullets(risks), "");
    const sample = a.hreflang.issues[0]?.sample_urls ?? [];
    if (sample.length) md.push(`Sample pages checked: ${sample.slice(0, 5).map(pathOf).join(", ")}.`, "");
  }
  md.push("## What could not be assessed", "", bullets(gaps.slice(0, 8)), "");

  return { mode, markdown: fitDoc(md.join("\n"), ["Risks", "Engines beyond Google", "Localisation by market"]), output: { in_scope: true, markets: a.markets, structure: a.structure, hreflang: a.hreflang, plan: a.plan, other_countries: a.other_countries, localisation, engines: a.engines, summary, risks,
    actions, evidence: ev.list, coverage: { sources, gaps } } };
}
