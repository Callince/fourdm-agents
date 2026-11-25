import type { AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, mdTable, obj } from "../shared";
import { tx } from "../../db";
import { dfs } from "../../providers";
import { PROBE_COLS, actionsMd, fitDoc, opt, brandTerms, builders, bulkInsert, coverage, countRows, directivesFor, ensureDemoRows, entities, narrate, narrativeMd, numS, pctS, planOf, providerGate, short, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 9 — AI visibility. Answers vary between runs, so every figure is a RATE with its number of runs; an
 * engine that could not be measured has null rates ("not measured"), never 0. Readiness checks and GA4
 * referrals from AI engines are reported even when no measurement source is connected.
 */

type EngineRow = { engine: string; label: string; prompts: number; runs: number; mention_rate: number | null; citation_rate: number | null; sov: number | null; mention_ci: number[] | null; basis: string; sources: string[]; note?: string };
type Analysis = {
  has_data: boolean; engines: EngineRow[]; prompts: Rec[]; sov_by_cluster: Rec[]; sov_by_engine: Rec[]; trusted_sources: Rec[]; gaps: Rec[]; unmeasured_prompts: string[]; by_stage: Rec[]; sentiment: Rec[];
  overall: { runs: number; prompts: number; mention_rate: number | null; citation_rate: number | null; sov: number | null; mention_ci?: number[] | null }; competitor_mentions?: Rec[];
};
type Readiness = { checks: { check: string; status: "pass" | "warn" | "fail"; note: string; value: number | null }[]; bots: { bot: string; operator: string; purpose: string; allowed: boolean | null; rule: string }[]; pages: number };
type Prompt = { prompt: string; cluster: string; stage: string; from: string };

const AI_REF = String.raw`(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)`;
/** DataForSEO LLM-responses endpoints. Model names are the providers' current small models; override with SCM_AI_MODEL_<ENGINE>. */
const DFS_ENGINES: { engine: string; slug: string; model: string }[] = [
  { engine: "chatgpt", slug: "chat_gpt", model: process.env.SCM_AI_MODEL_CHATGPT ?? "gpt-4.1-mini" },
  { engine: "claude", slug: "claude", model: process.env.SCM_AI_MODEL_CLAUDE ?? "claude-haiku-4-5" },
  { engine: "gemini", slug: "gemini", model: process.env.SCM_AI_MODEL_GEMINI ?? "gemini-2.5-flash" },
  { engine: "perplexity", slug: "perplexity", model: process.env.SCM_AI_MODEL_PERPLEXITY ?? "sonar" },
];

async function probe(ctx: AgentCtx, P: ReturnType<typeof providerGate>, prompts: Prompt[], runs: number, comps: { name: string; domain: string }[]) {
  const c = ctx.campaign, t = ctx.tenantId;
  const answers: Rec[] = [];
  // Round-robin: run 1 of every prompt on every engine before any run 2, so a spend limit thins the sample evenly
  // instead of leaving whole engines unasked.
  const gotBy = new Map<string, number>();
  const dead = new Set<string>();
  for (let run = 1; run <= runs; run++) {
    for (const p of prompts) {
      for (const e of DFS_ENGINES) {
        if (P.down("dataforseo")) break;
        if (dead.has(e.engine)) continue;
        {
        // `tag` makes each run a distinct request, so the cache keeps every run instead of returning the first one again.
        const r = await P.call("dataforseo", `${e.engine} answers`, () =>
          dfs<{ items?: Rec[] }>(t, `/v3/ai_optimization/${e.slug}/llm_responses/live`, { user_prompt: p.prompt, model_name: e.model, web_search: true, max_output_tokens: 700, tag: `scm-run-${run}` }, { ttlHours: 24 * 25 }), `${e.engine} answers (model ${e.model})`);
        if (!r) { dead.add(e.engine); continue; }
        const sections = asArr(r.result?.[0]?.items).flatMap((it) => asArr(obj(it).sections)).map(obj);
        const answer = sections.map((s) => asStr(s.text, 6000)).filter(Boolean).join("\n");
        if (!answer) continue;
        answers.push({ engine: e.engine, prompt: p.prompt, cluster: p.cluster, run, answer, urls: sections.flatMap((s) => asArr(s.annotations).map((a) => asStr(obj(a).url, 1000))).filter(Boolean), source: "dataforseo" });
        gotBy.set(e.engine, (gotBy.get(e.engine) ?? 0) + 1);
        }
      }
    }
  }
  for (const e of DFS_ENGINES) if (gotBy.get(e.engine)) ctx.log(`${e.engine}: ${gotBy.get(e.engine)} answers read (up to ${prompts.length} prompts × ${runs} runs asked)`);
  if (!answers.length) return 0;
  const scored = await ctx.py<{ rows: Rec[] }>("aivis_score_many", { answers, brand_terms: brandTerms(c), brand_domain: entities(ctx).brand.domain, competitors: comps });
  const engines = [...new Set(scored.rows.map((r) => asStr(r.engine)))];
  await tx([t], (q) => q.q(`delete from ai_probes where campaign_id = $1 and source = 'dataforseo' and engine = any($2::text[])`, [c.id, engines]));
  await bulkInsert(t, "ai_probes", PROBE_COLS, scored.rows, { campaign_id: c.id });
  return scored.rows.length;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, t = ctx.tenantId;
  const cov = coverage();
  const B = builders("AI");
  const P = providerGate(ctx, cov);
  const { brand, competitors } = entities(ctx, 0);
  const months = campaignMonths(c);

  // ── 1. the prompt set ──
  const kwOut = obj(ctx.prior.keywords?.output);
  const portfolio = asArr(kwOut.portfolio).map(obj);
  const aiKw = portfolio.filter((p) => p.kw_type === "ai").map((p) => ({ keyword: asStr(p.keyword), cluster: asStr(p.cluster) }));
  let clusters = asArr(kwOut.clusters).map(obj).map((x) => ({ cluster: asStr(x.cluster), head: portfolio.filter((p) => p.cluster === x.cluster).sort((a, b) => (asNum(b.volume) ?? 0) - (asNum(a.volume) ?? 0))[0]?.keyword ?? asStr(x.cluster) }));
  if (!clusters.length) clusters = asArr(obj(ctx.prior.past?.output).clusters).map(obj).slice(0, 8).map((x) => ({ cluster: asStr(x.cluster), head: asStr(asArr(x.top_queries)[0]) || asStr(x.cluster) }));
  if (!ctx.prior.keywords) cov.gap("The keyword portfolio is not available (Keyword selection has not finished), so the prompt set is built from the category, the seed keywords and the competitors only.");
  const pset = await ctx.py<Prompt[]>("aivis_prompts", {
    ai_keywords: aiKw.length ? aiKw : c.seed_keywords.filter((k) => /^(how|what|which|why|is|are|can|does|do|should|where|when)\b/i.test(k)).map((k) => ({ keyword: k, cluster: "" })),
    clusters: clusters.length ? clusters : c.seed_keywords.slice(0, 6).map((k) => ({ cluster: k, head: k })), category: c.category, brand: c.brand, competitors: competitors.map((x) => x.name), cities: ctx.geo.cities, country: ctx.geo.primary.name, cap: c.depth === "deep" ? 30 : 20,
  });
  ctx.log(`Prompt set: ${pset.length} buyer questions (${aiKw.length} from AI-type keywords).`);

  // ── 2. measure ──
  if (c.is_demo) {
    await ensureDemoRows(ctx, "ai_probes");
    cov.source("demo AI probes derived from the demo world (synthetic; 5 runs per prompt per engine)");
  } else {
    const runs = 3, askN = c.depth === "deep" ? 20 : 10;
    ctx.log(`Depth '${c.depth}': asking ${Math.min(askN, pset.length)} of ${pset.length} prompts, ${runs} runs each, on ChatGPT, Claude, Gemini and Perplexity.`);
    const n = await probe(ctx, P, pset.slice(0, askN), runs, competitors);
    if (n) cov.source(`DataForSEO LLM responses (${n} answers)`);
    cov.gap("Microsoft Copilot and Google AI Mode are not measured: no connected source covers them for a custom prompt set (an Ahrefs Brand Radar report or an Apify probe would be needed).");
  }
  const nProbes = await countRows(t, "ai_probes", `campaign_id = $1`, [c.id]);
  if (!nProbes) cov.gap(`AI visibility cannot be measured for ${c.brand} without a data source: ${P.reason("dataforseo") ? `DataForSEO — ${P.reason("dataforseo")}` : "no engine answer could be read"}. Mention and citation rates are therefore "not measured" (not zero). Readiness checks and GA4 referrals from AI engines are still reported below.`);
  const hasBl = await countRows(t, "backlinks", `campaign_id = $1 and is_brand and not lost`, [c.id]);
  const refs = hasBl ? (await tx([t], (q) => q.q<{ d: string }>(`select distinct ref_domain d from backlinks where campaign_id = $1 and is_brand and not lost`, [c.id]))).map((r) => r.d) : null;
  if (!hasBl) cov.gap("No backlink data is stored, so whether the brand is present on each third-party source the engines cite is not checked.");
  const { path } = await ctx.csv(`select engine, prompt, cluster, run, mentioned, cited, cited_url, sentiment, competitors, sources, source from ai_probes where campaign_id = $1`, [c.id]);
  const a = await ctx.py<Analysis>("aivis_analyse", { path, brand: c.brand, brand_domain: brand.domain, competitors, prompt_set: pset, brand_ref_domains: refs });

  // ── 3. AI overviews on the target keywords ──
  const ovRows = await tx([t], (q) => q.q<{ keyword: string; has_overview: boolean; brand_cited: boolean; sources: number; clicks: number | null; impressions: number | null; position: number | null }>(
    `with s as (select keyword, bool_or(kind = 'ai_overview') has_overview, bool_or(kind = 'ai_overview' and (domain = $2 or domain like '%.' || $2)) brand_cited, count(*) filter (where kind = 'ai_overview')::int sources
                from serp_rows where campaign_id = $1 group by keyword),
          g as (select query, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, (sum(position * impressions) / nullif(sum(impressions), 0))::float8 position
                from gsc_rows where tenant_id = $3 and search_type = 'web' and date >= current_date - 90 group by query)
     select s.keyword, s.has_overview, s.brand_cited, s.sources, g.clicks, g.impressions, g.position from s left join g on g.query = s.keyword order by s.has_overview desc, g.impressions desc nulls last limit 400`, [c.id, brand.domain, t]));
  const checked = ovRows.length;
  const withOv = ovRows.filter((r) => r.has_overview);
  const cited = withOv.filter((r) => r.brand_cited);
  if (!checked) cov.gap("No results pages are stored for the target keywords (SERP features agent / DataForSEO SERP), so AI Overview presence is not measured.");
  else cov.source(`serp_rows (${checked} keywords; ${c.is_demo ? "demo" : "DataForSEO"})`);
  const ctrOf = (rs: typeof ovRows) => { const i = rs.reduce((s, r) => s + (r.impressions ?? 0), 0); return i ? rs.reduce((s, r) => s + (r.clicks ?? 0), 0) / i : null; };
  const overviews = ovRows.slice(0, 120).map((r) => ({ keyword: r.keyword, has_overview: r.has_overview, brand_cited: r.has_overview ? r.brand_cited : null, sources: r.sources, clicks_90d: r.clicks, impressions_90d: r.impressions, position: r.position == null ? null : Math.round(r.position * 10) / 10 }));
  const ovSummary = { keywords_checked: checked, with_overview: withOv.length, brand_cited: cited.length, cited_rate: withOv.length ? cited.length / withOv.length : null, ctr_with_overview: ctrOf(withOv), ctr_without_overview: ctrOf(ovRows.filter((r) => !r.has_overview)),
    note: "One results-page snapshot per keyword. CTR is the brand's own Search Console CTR over 90 days for keywords with and without an overview — positions differ between the two groups, so it is context, not a measured click loss." };
  // AI Overviews as an engine row when it has no probe runs: one snapshot per keyword, citation only.
  const engines = a.engines.map((e) => (e.engine === "google_ai_overview" && !e.runs && withOv.length
    ? { ...e, prompts: withOv.length, runs: withOv.length, citation_rate: cited.length / withOv.length, basis: "observed", sources: ["serp_rows"], note: "From results-page snapshots (one per keyword): citation only; mentions in the overview text are not read." } : e));

  // ── 4. readiness ──
  let robotsText: string | null = null, robotsNote = "";
  if (c.is_demo) robotsText = (await ctx.py<{ text: string }>("aivis_demo_robots", {})).text;
  else {
    const tech = obj(ctx.prior.technical?.output);
    robotsText = asStr(obj(tech.site_info).robots_txt ?? obj(tech.crawl).robots_txt ?? tech.robots_txt, 20000) || null;
    if (!robotsText && process.env.SCM_PROVIDERS !== "off" && brand.domain) {
      try {
        const r = await fetch(`https://${brand.domain}/robots.txt`, { signal: AbortSignal.timeout(10_000), headers: { "user-agent": "Mozilla/5.0 (compatible; scm-readiness/1.0)" } });
        if (r.ok) robotsText = (await r.text()).slice(0, 20000);
        else robotsNote = `robots.txt returned HTTP ${r.status}, so crawler access is not verified.`;
      } catch (e) {
        robotsNote = `robots.txt could not be fetched (${(e as Error).message.slice(0, 80)}), so crawler access is not verified.`;
      }
    } else if (!robotsText) robotsNote = "robots.txt was not read in this run (network reads switched off), so crawler access is not verified.";
    if (!robotsText) cov.gap(robotsNote);
  }
  const crawlN = await countRows(t, "crawl_pages", `campaign_id = $1 and is_own`, [c.id]);
  if (!crawlN) cov.gap("The site crawl has not run (Technical SEO agent), so the readiness checks that read pages — JavaScript, answer-first passages, entity markup, schema, freshness — are not verified.");
  else cov.source(`site crawl (${crawlN} pages)`);
  const pages = await ctx.csv(`select url, page_type, title, headings::text headings, schema_types::text schema_types, left(schema_raw::text, 6000) schema_raw, render_diff::text render_diff from crawl_pages where campaign_id = $1 and is_own and coalesce(status, 200) = 200 limit 3000`, [c.id]);
  const rd = await ctx.py<Readiness>("aivis_readiness", { pages_path: pages.path, robots_text: robotsText, robots_note: robotsNote, technical_js: asArr(obj(obj(ctx.prior.technical?.output).js).templates), brand_terms: brandTerms(c) });
  const readiness = rd.checks.map((x) => ({ check: x.check, status: x.status, note: x.note, value: x.value }));

  // ── 5. GA4 referrals from AI engines ──
  const refRows = await tx([t], (q) => q.q<{ engine: string; sessions: number; engaged_sessions: number; key_events: number }>(
    `select case when source_medium ~* 'chatgpt\\.com|chat\\.openai\\.com' then 'chatgpt' when source_medium ~* 'perplexity\\.ai' then 'perplexity' when source_medium ~* 'claude\\.ai' then 'claude'
                 when source_medium ~* 'gemini\\.google\\.com' then 'gemini' else 'copilot' end engine,
            sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
     from ga4_rows where tenant_id = $1 and source_medium ~* $2 and date >= current_date - 90 group by 1 order by 2 desc`, [t, AI_REF]));
  const refMonthly = await tx([t], (q) => q.q<{ month: string; sessions: number }>(`select to_char(date, 'YYYY-MM') "month", sum(sessions)::float8 sessions from ga4_rows where tenant_id = $1 and source_medium ~* $2 group by 1 order by 1`, [t, AI_REF]));
  const ga4N = (await tx([t], (q) => q.one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1`, [t])))?.n ?? 0;
  if (!ga4N) cov.gap("GA4 is not connected (no stored rows), so referral sessions from AI engines cannot be read.");
  else cov.source("GA4 sessions by source / medium (last 90 days)");
  const referrals = refRows.map((r) => ({ engine: r.engine, sessions: Math.round(r.sessions), engaged_sessions: Math.round(r.engaged_sessions), key_events: Math.round(r.key_events), cvr: r.sessions ? r.key_events / r.sessions : null, basis: "observed", source: "ga4", window: "last 90 days" }));
  const refTotal = referrals.reduce((s, r) => s + r.sessions, 0);

  // ── 6. actions ──
  const basis = c.is_demo ? "synthetic demo probes" : "observed engine answers";
  const ov = a.overall;
  const eProbe = a.has_data ? B.ev("ai", `ai_probes where campaign_id = '${c.id}'`, `${ov.runs} runs over ${ov.prompts} prompts; brand named in ${pctS(ov.mention_rate, 1)} and cited in ${pctS(ov.citation_rate, 1)} (${basis})`) : null;
  const eOv = withOv.length ? B.ev("serp", "serp_rows where kind = 'ai_overview'", `${withOv.length} of ${checked} target keywords show an AI Overview; the brand is a cited source on ${cited.length}`) : null;
  const eReady = B.ev("crawl", crawlN ? `crawl_pages (own site, ${crawlN} pages) + robots.txt` : "robots.txt", readiness.map((r) => `${r.check}: ${r.status}`).join("; "));
  const eRef = ga4N ? B.ev("ga4", `ga4_rows where source_medium ~* '${AI_REF}'`, `${refTotal} sessions from AI engines in the last 90 days`) : null;
  const evs = (...ids: (string | null)[]) => ids.filter((x): x is string => !!x);
  const blocked = rd.bots.filter((b) => b.allowed === false);
  const stageOf = (s: unknown) => (["awareness", "consideration", "decision", "local action", "retention"].includes(asStr(s)) ? (asStr(s) as "awareness") : undefined);

  if (blocked.length)
    B.act({
      title: `Decide on the ${blocked.length} AI crawler(s) robots.txt blocks: ${blocked.map((b) => b.bot).join(", ")}`,
      detail: blocked.map((b) => `${b.bot} (${b.operator}; ${b.purpose}) — ${b.rule}`).join(". ") + ". A blocked crawler cannot read the brand's own pages, so the engine answers from third-party sources instead.",
      how_to: [
        "Open /robots.txt and find the group for each blocked user-agent.",
        `To allow citation while still deciding on training separately, replace the block with:\n${blocked.filter((b) => !/GPTBot|Google-Extended/.test(b.bot)).map((b) => `   User-agent: ${b.bot}\n   Allow: /`).join("\n") || "   (the bots that fetch pages for citations are already allowed)"}`,
        "GPTBot and Google-Extended govern use for model training / Gemini grounding: allowing them is a business decision — record who decided and why.",
        "Deploy, then fetch /robots.txt and confirm the new rules are served; re-run this agent to re-check.",
      ],
      workstream: "ai", owner: "developer", page: `https://${brand.domain}/robots.txt`, effort_hours: 1, priority: blocked.some((b) => /OAI-SearchBot|ChatGPT-User|PerplexityBot|ClaudeBot|Bingbot/.test(b.bot)) ? 1 : 3,
      impact: { metric: "AI crawlers able to read the site", value: blocked.length, basis: "observed" }, evidence_ids: [eReady],
    });
  for (const g of a.gaps.slice(0, c.depth === "deep" ? 8 : 5)) {
    const named = asArr(g.named_instead).map(obj);
    B.act({
      title: `Publish an answer-first page for “${short(g.prompt, 90)}”`,
      detail: `Across ${g.runs} runs the brand was named in ${pctS(g.brand_mention_rate)}; ${named.map((x) => `${x.name} in ${pctS(x.rate)}`).join(", ")} (${basis}).`,
      how_to: [
        `Use the question as the H1 or an H2, word for word: “${g.prompt}”.`,
        "Answer it in the first 40–60 words under that heading, naming the brand and the product in full and giving the figure with its date — a passage that still makes sense when quoted alone.",
        "Follow with the evidence: a comparison table, the test or data behind the figure, and a named author with credentials.",
        "Add FAQPage or Article markup that matches the visible text, with datePublished and dateModified.",
        "Link to the page from the cluster's hub page and from the product page so crawlers reach it in one hop.",
        "After publishing, re-run the prompt set (5 runs per engine) and record the mention and citation rate for this prompt.",
      ],
      workstream: "ai", owner: "writer", cluster: asStr(g.cluster) || undefined, keywords: [asStr(g.prompt)], effort_hours: 5, priority: 2, journey_stage: stageOf(g.stage),
      impact: { metric: "brand mention rate on this prompt", value: asNum(g.brand_mention_rate), basis: c.is_demo ? "estimated" : "observed" }, evidence_ids: evs(eProbe),
    });
  }
  const absent = a.trusted_sources.filter((s) => s.kind === "third party" && s.brand_present === false).slice(0, 8);
  const unknownPresence = a.trusted_sources.filter((s) => s.kind === "third party" && s.brand_present == null).slice(0, 8);
  const srcList = absent.length ? absent : unknownPresence;
  if (srcList.length)
    B.act({
      title: `Get ${c.brand} onto the ${srcList.length} third-party sources the engines cite most`,
      detail: `${srcList.slice(0, 5).map((s) => `${s.domain} (cited in ${pctS(s.share_of_runs)} of runs)`).join(", ")}. ${absent.length ? "The brand's backlink profile shows no link from these domains." : "Whether the brand is already present on them is not checked (no backlink data)."}`,
      how_to: [
        `Work this list in order of how often the engines cite it:\n${srcList.map((s) => `   - ${s.domain} — cited in ${numS(s.citations)} runs`).join("\n")}`,
        "For comparison / aggregator sites: make sure every product and dealer is listed with complete, current specifications and prices.",
        "For publications: offer original data or a named expert for the pieces that already rank for the category questions.",
        "For forums and Q&A sites: have a named brand expert answer the existing questions factually, disclosing the affiliation. No anonymous promotion.",
        "For video: publish a clear answer video per question with a full transcript and chapters, and embed it on the matching page.",
        "Nothing is paid for and nothing is posted by this app — each step is for a person to carry out.",
      ],
      workstream: "ai", owner: "pr", effort_hours: srcList.length * 3, priority: 2, impact: { metric: "third-party sources carrying the brand", value: srcList.length, basis: "assumed" }, evidence_ids: evs(eProbe),
    });
  const notCited = withOv.filter((r) => !r.brand_cited).slice(0, 10);
  if (notCited.length)
    B.act({
      title: `Add a quotable answer passage for ${notCited.length} keyword(s) that show an AI Overview without the brand`,
      detail: `${withOv.length} of ${checked} target keywords show an AI Overview; the brand is a cited source on ${cited.length}. Largest by impressions: ${notCited.slice(0, 4).map((r) => `${r.keyword}${r.impressions ? ` (${numS(r.impressions)} impressions in 90 days)` : ""}`).join(", ")}.`,
      how_to: [
        `For each keyword, open the page that should rank for it:\n${notCited.map((r) => `   - ${r.keyword}`).join("\n")}`,
        "Search the keyword, read the overview and list the sub-questions it answers and the sources it cites.",
        "Add a short section per sub-question on the brand's page: question as the heading, a two-sentence answer first, then detail.",
        "Check the page is indexed and has no nosnippet / max-snippet restriction — an overview can only cite a snippet-eligible page.",
      ],
      workstream: "ai", owner: "writer", keywords: notCited.map((r) => r.keyword), effort_hours: notCited.length * 1.5, priority: 2,
      impact: { metric: "AI Overviews citing the brand", value: notCited.length, basis: "estimated" }, evidence_ids: evs(eOv),
    });
  for (const r of readiness.filter((x) => x.status === "fail" && !/robots/i.test(x.check) && x.value != null)) {
    const how: Record<string, string[]> = {
      "Content readable without JavaScript": ["Ask the developer to render the main content, headings and links on the server (SSR or static generation) for the affected templates.", "Test with: curl -A \"GPTBot\" <url> | grep -c \"<h1\" — the heading and body text must be in the response.", "The Technical SEO agent's JavaScript table lists the templates and sample URLs."],
      "Answer-first passages": ["On each content page, rewrite the main headings as the questions buyers ask.", "Put a direct 40–60 word answer immediately under each question heading, then the detail.", "Start with the pages in the clusters where the brand's AI share of voice is lowest."],
      "Entity consistency (Organization markup and sameAs)": ["Add Organization JSON-LD to the home page with name, url, logo and sameAs.", "List every official profile in sameAs: LinkedIn, YouTube, Instagram, X, Facebook, Wikidata if an entry exists.", "Use exactly the same brand name on the site, in the markup and on each profile."],
      "Structured data coverage": ["Add the missing types named in the note to the matching templates (FAQPage on FAQ sections, Article on guides, Product on product pages, BreadcrumbList site-wide).", "Mark up only what is visible on the page; validate with the Rich Results Test."],
      "Freshness signals": ["Show a visible 'Last updated' date on every guide and add datePublished / dateModified to its Article markup.", "Change the date only when the content changes."],
    };
    B.act({
      title: `Fix AI readiness: ${r.check.toLowerCase()}`, detail: r.note, how_to: how[r.check] ?? ["Fix the issue described and re-run this agent to re-check."],
      workstream: /JavaScript|Structured|Entity/.test(r.check) ? "technical" : "ai", owner: /JavaScript|Structured|Entity/.test(r.check) ? "developer" : "writer", effort_hours: /JavaScript/.test(r.check) ? 16 : 6, priority: /JavaScript/.test(r.check) ? 1 : 3,
      impact: { metric: r.check, value: r.value, basis: "observed" }, evidence_ids: [eReady],
    });
  }
  B.act({
    title: a.has_data ? "Run the measurement loop every month: same prompts, five runs per engine" : "Connect a measurement source so AI visibility can be measured",
    detail: a.has_data ? `This run: ${ov.runs} runs over ${ov.prompts} prompts on ${engines.filter((e) => e.runs).length} engines. AI answers vary, so a change is only real when the rate moves outside the interval shown (overall mention rate ${pctS(ov.mention_rate, 1)}, 95% interval ${ov.mention_ci ? `${pctS(ov.mention_ci[0], 0)}–${pctS(ov.mention_ci[1], 0)}` : "—"}).`
      : `No engine answer could be read for ${c.brand}, so mention rate, citation rate and AI share of voice are not measured. ${pset.length} buyer questions are ready to ask.`,
    how_to: a.has_data
      ? ["On the first working day of each month, press 'Run' on this agent (the campaign must be live for the paid probes).", "Compare each engine's mention and citation rate with the monthly target in this document.", "For any prompt where the brand's rate fell and a competitor's rose, open the stored answers, note the sources cited and add them to the third-party source list.", "Record what was published or changed that month next to the result."]
      : ["Open Connect → DataForSEO and save the API login and password (the AI Optimization API must be enabled on the account).", "Run this agent again: it asks the prompt set on ChatGPT, Claude, Gemini and Perplexity, three runs each at standard depth.", "Until then, use the readiness checks and the GA4 referral table in this document; nothing else here is estimated."],
    workstream: "tracking", owner: "seo", effort_hours: 2, priority: a.has_data ? 3 : 1, impact: null, evidence_ids: evs(eProbe, eRef),
  });

  // ── 7. strategy and monthly targets ──
  const lowCl = [...a.sov_by_cluster].filter((x) => asNum(x.brand_sov) != null && x.cluster !== "brand" && x.cluster !== "(general)").sort((x, y) => (asNum(x.brand_sov) ?? 0) - (asNum(y.brand_sov) ?? 0)).slice(0, 3);
  const strategy = [
    { pillar: "Answer-led content for the prompt set", what: `One answer-first page or section per buyer question — ${pset.length} questions, starting with the ${a.gaps.length} where competitors are named and the brand is not.`, measure: "mention and citation rate per prompt", scale: "Reuse the page pattern for every new question the keyword agent adds." },
    { pillar: "Question hubs by cluster", what: lowCl.length ? `Hub pages for ${lowCl.map((x) => `${x.cluster} (AI share of voice ${pctS(x.brand_sov)})`).join(", ")} linking every answer page in the cluster.` : "A hub page per cluster linking every answer page in it.", measure: "AI share of voice per cluster", scale: "One hub per cluster; each new answer page is linked from its hub." },
    { pillar: "Original data and named experts", what: "Publish figures only the brand has (ownership cost, range in city use, service intervals) with a named expert quote — engines cite sources that say something others repeat.", measure: "citations of the brand's own domain", scale: "One data release per quarter feeds content, PR and AI answers at once." },
    { pillar: "Presence on the sources the engines trust", what: srcList.length ? `Listings, expert answers and coverage on ${srcList.slice(0, 5).map((s) => s.domain).join(", ")}.` : "Listings, expert answers and coverage on the publications, comparison sites, forums and video channels the engines cite for the category.", measure: "trusted sources carrying the brand", scale: "The source list is re-read from the engines' citations every month." },
    { pillar: "Entity and technical readiness", what: `Crawler access, server-rendered content, Organization markup with sameAs, dated content. ${readiness.filter((r) => r.status === "pass").length} of ${readiness.length} checks pass now.`, measure: "readiness checks passing", scale: "Fixed once at template level." },
    { pillar: "Monthly measurement loop", what: "The same prompt set, at least five runs per engine, every month; rates with their run counts, never a single answer.", measure: "rates against the monthly targets", scale: "Automated by this agent once the campaign is live." },
  ];
  const leaderRate = Math.max(0, ...(a.competitor_mentions ?? []).map((x) => asNum(x.mention_rate) ?? 0));
  const cur = ov.mention_rate, curC = ov.citation_rate;
  const goal = cur == null ? null : Math.max(cur, cur + (leaderRate - cur) * 0.5);
  const nGap = a.gaps.length, nSrc = srcList.length;
  const targets_by_month = months.map((m, i) => {
    const f = (i + 1) / months.length;
    return { month: m, mention_rate_target: cur == null || goal == null ? null : Math.round((cur + (goal - cur) * f) * 1000) / 1000, citation_rate_target: curC == null || cur == null || goal == null || !cur ? null : Math.round(curC * (1 + ((goal - cur) / cur) * f) * 1000) / 1000,
      answer_pages_cumulative: Math.ceil((a.has_data ? Math.max(nGap, Math.min(pset.length, 6)) : pset.length) * f), third_party_sources_cumulative: Math.ceil(nSrc * f), basis: "assumed" as const };
  });
  const targetRule = cur == null ? "No mention-rate target is set because nothing has been measured; the targets are the pages and sources to complete each month." : `Planning target (assumed): close half the gap between the brand's overall mention rate (${pctS(cur, 1)}) and the most-named competitor's (${pctS(leaderRate, 1)}) by the end of the period, in equal monthly steps; the citation rate rises in proportion.`;

  // ── 8. the reading + document ──
  const measured = engines.filter((e) => e.runs > 0), unmeasured = engines.filter((e) => !e.runs);
  const best = [...measured].filter((e) => e.mention_rate != null).sort((x, y) => (y.mention_rate ?? 0) - (x.mention_rate ?? 0));
  const rulesN: Narrative = {
    summary: a.has_data
      ? `Across ${ov.runs} runs of ${ov.prompts} buyer questions on ${measured.length} engines, ${c.brand} was named in ${pctS(ov.mention_rate, 1)} of answers and cited with a link in ${pctS(ov.citation_rate, 1)}; its AI share of voice against the competitors is ${pctS(ov.sov, 1)} (${basis}). ` +
        ((a.competitor_mentions ?? []).length ? `The most-named competitor is ${asStr(a.competitor_mentions![0].name)}, in ${pctS(a.competitor_mentions![0].mention_rate, 1)} of runs. ` : "") + (unmeasured.length ? `${unmeasured.map((e) => e.label).join(" and ")} could not be measured.` : "")
      : `AI visibility could not be measured for ${c.brand}: no engine answer was read, so mention rate, citation rate and share of voice are "not measured" — not zero. What can be reported is readiness (${readiness.some((r) => r.value != null) ? `${readiness.filter((r) => r.status === "pass").length} of ${readiness.length} checks pass` : `none of the ${readiness.length} checks could be verified in this run`}) and GA4 referrals from AI engines (${ga4N ? `${numS(refTotal)} sessions in the last 90 days` : "GA4 not connected"}).`,
    insights: [
      ...(best.length ? [`Strongest engine: ${best[0].label}, named in ${pctS(best[0].mention_rate, 1)} of ${best[0].runs} runs; weakest: ${best[best.length - 1].label} at ${pctS(best[best.length - 1].mention_rate, 1)} of ${best[best.length - 1].runs} runs.`] : []),
      ...(lowCl.length ? [`Lowest AI share of voice by cluster: ${lowCl.map((x) => `${x.cluster} ${pctS(x.brand_sov)} (leader ${asStr(x.leader)})`).join("; ")}.`] : []),
      ...(a.gaps.length ? [`${a.gaps.length} question(s) where a competitor is named in at least half the runs and the brand in under 20%.`] : []),
      ...(a.trusted_sources.length ? [`The engines lean on ${a.trusted_sources.slice(0, 4).map((s) => `${s.domain} (${pctS(s.share_of_runs)} of runs)`).join(", ")}.`] : []),
      ...(checked ? [`${withOv.length} of ${checked} target keywords show an AI Overview; the brand is a cited source on ${cited.length}.`] : []),
      readiness.some((r) => r.value != null) ? `Readiness: ${readiness.filter((r) => r.status === "pass").length} of ${readiness.length} checks pass; failing: ${readiness.filter((r) => r.status === "fail").map((r) => r.check.split(" (")[0].toLowerCase()).join(", ") || "none"}; not verified: ${readiness.filter((r) => r.value == null).length}.` : `Readiness: none of the ${readiness.length} checks could be verified — robots.txt was not read and the site crawl has not run.`,
      ga4N ? `GA4 records ${numS(refTotal)} sessions from AI engines in the last 90 days${referrals.length ? ` (${referrals.slice(0, 3).map((r) => `${r.engine} ${numS(r.sessions)}`).join(", ")})` : ""}.` : "GA4 is not connected, so AI referral sessions are unknown.",
    ],
    risks: [...(blocked.length ? [`robots.txt blocks ${blocked.map((b) => b.bot).join(", ")}.`] : []), "Answers differ by run, user and day: a rate on few runs has a wide interval, so compare month on month only with the same prompts and run counts."],
    next: B.actions.slice(0, 6).map((x) => x.title),
  };
  const llm = await narrate(ctx, "You are the AI-visibility specialist. Every measurement is a rate over a number of runs — always quote the runs. If an engine was not measured, say so; never read it as zero.", {
    data_basis: basis, measured: a.has_data, overall: ov, engines: engines.map((e) => ({ engine: e.label, prompts: e.prompts, runs: e.runs, mention_rate: e.mention_rate, citation_rate: e.citation_rate, sov: e.sov })),
    sov_by_cluster: a.sov_by_cluster, by_stage: a.by_stage, competitor_mentions: a.competitor_mentions, questions_where_competitors_win: a.gaps.slice(0, 10), trusted_sources: a.trusted_sources.slice(0, 12),
    ai_overviews: ovSummary, readiness, ga4_ai_referrals_90d: referrals, directives_from_algorithm_agent: directivesFor(ctx, "ai"),
  });
  const n = llm ?? rulesN;
  const output = {
    has_data: a.has_data, basis, engines, prompts: a.prompts, overviews, overview_summary: ovSummary, sov_by_cluster: a.sov_by_cluster, sov_by_engine: a.sov_by_engine, by_stage: a.by_stage, overall: ov, competitor_mentions: a.competitor_mentions ?? [],
    trusted_sources: a.trusted_sources, gaps: a.gaps, sentiment: a.sentiment, prompt_set: pset, unmeasured_prompts: a.unmeasured_prompts, readiness, crawlers: rd.bots, referrals, referrals_monthly: refMonthly.map((r) => ({ month: r.month, sessions: Math.round(r.sessions) })),
    strategy, targets_by_month, target_rule: targetRule, accuracy_note: "Whether what an engine says about the brand is accurate is not judged by code; `accurate` is null until a person reviews the stored answers.",
    narrative: n, plan: planOf(B.actions, months), actions: B.actions, evidence: B.evidence, coverage: cov.out(),
  };
  const md = fitDoc([
    `# AI visibility — ${c.brand}`,
    narrativeMd(n),
    `## By engine — rates with the number of runs\n\n${mdTable(["Engine", "Prompts", "Runs", "Named in", "Cited in", "AI share of voice", "95% interval (named)"], engines.map((e) => [e.label, e.runs ? e.prompts : "—", e.runs || "not measured", pctS(e.mention_rate, 1), pctS(e.citation_rate, 1), pctS(e.sov, 1), e.mention_ci ? `${pctS(e.mention_ci[0], 0)}–${pctS(e.mention_ci[1], 0)}` : "—"]))}\n` +
      `AI share of voice = the brand's namings as a share of all brand and competitor namings in the same answers. ${a.has_data ? `Data: ${basis}.` : ""}`,
    opt(a.sov_by_cluster.length ? `## AI share of voice by cluster\n\n${mdTable(["Cluster", "Runs", "Brand named in", "Brand share of voice", "Leader"], a.sov_by_cluster.map((x) => [asStr(x.cluster), numS(x.runs), pctS(x.mention_rate), pctS(x.brand_sov), asStr(x.leader)]))}` : "", 3),
    opt(a.gaps.length ? `## Questions where competitors are named and the brand is not\n\n${mdTable(["Question", "Stage", "Runs", "Brand named in", "Named instead"], a.gaps.slice(0, 6).map((g) => [short(g.prompt, 80), asStr(g.stage), numS(g.runs), pctS(g.brand_mention_rate), asArr(g.named_instead).map(obj).slice(0, 2).map((x) => `${x.name} ${pctS(x.rate)}`).join(", ")]))}` : "", 1),
    opt(a.trusted_sources.length ? `## Sources the engines trust\n\n${mdTable(["Source", "Kind", "Cited in runs", "Share of runs", "Brand present"], a.trusted_sources.slice(0, 7).map((s) => [asStr(s.domain), asStr(s.kind), numS(s.citations), pctS(s.share_of_runs), s.brand_present == null ? "not checked" : s.brand_present ? "yes" : "no"]))}\n"Brand present" means the brand's backlink profile lists a link from that domain.` : "", 4),
    `## AI Overviews on the target keywords\n\n${checked ? `${withOv.length} of ${checked} keywords checked show an AI Overview; ${c.brand} is a cited source on ${cited.length}${withOv.length ? ` (${pctS(ovSummary.cited_rate)})` : ""}. ${ovSummary.ctr_with_overview != null && ovSummary.ctr_without_overview != null ? `The brand's Search Console CTR over 90 days is ${pctS(ovSummary.ctr_with_overview, 1)} on keywords with an overview and ${pctS(ovSummary.ctr_without_overview, 1)} on those without — context, not a measured loss.` : ""}` : "Not measured — no results pages are stored for the target keywords."}`,
    opt(withOv.length ? mdTable(["Keyword", "Brand cited", "Sources in the overview", "Impressions (90 d)", "Position"], withOv.slice(0, 5).map((r) => [r.keyword, r.brand_cited ? "yes" : "no", numS(r.sources), numS(r.impressions), numS(r.position, 1)])) : "", 9),
    `## Readiness\n\n${mdTable(["Check", "Status", "Finding"], readiness.map((r) => [r.check, r.status, short(r.note, 110)]))}`,
    `## Referrals from AI engines (GA4, last 90 days)\n\n${!ga4N ? "GA4 is not connected — this section is empty." : referrals.length ? mdTable(["Engine", "Sessions", "Engaged sessions", "Key events", "Conversion rate"], referrals.map((r) => [r.engine, numS(r.sessions), numS(r.engaged_sessions), numS(r.key_events), pctS(r.cvr, 1)])) : "GA4 is connected and records no session from ChatGPT, Perplexity, Claude, Gemini or Copilot in the last 90 days."}`,
    opt(`## Strategy\n\n${strategy.map((s) => `- **${s.pillar}.** ${short(s.what, 130)} *Measured by:* ${s.measure}.`).join("\n")}`, 5),
    opt(months.length ? `## Targets by month\n\n${mdTable(["Month", "Named in (target)", "Cited in (target)", "Answer pages (cumulative)", "Third-party sources (cumulative)"], targets_by_month.map((x) => [x.month, pctS(x.mention_rate_target, 1), pctS(x.citation_rate_target, 1), x.answer_pages_cumulative, x.third_party_sources_cumulative]))}\n${targetRule}` : "", 2),
    `## What to do\n\n${actionsMd(B.actions, 0)}\n\nThe exact steps for each are in the work plan and the change document.`,
    `## What could not be measured\n\n${cov.out().gaps.map((g) => `- ${g}`).join("\n") || "- Nothing: every source was read."}`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
