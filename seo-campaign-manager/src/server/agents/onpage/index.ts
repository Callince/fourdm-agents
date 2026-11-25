import "server-only";
import { tx } from "../../db";
import { brandDomain } from "../../campaigns";
import type { Action, AgentCtx, AgentResult } from "../types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, strList, STYLE } from "../shared";
import { PAGES_SQL, competitorTargets, crawlCaps, crawlCompetitorPages } from "../../crawl";
import { ensureCrawl, evidenceBook, fitDoc, ga4PagesCsv, gscPageQueryCsv, n0, pathOf, pc, planMonths, portfolioOf, seedsOf, siteLabel } from "../../crawl/agentkit";

/**
 * Agent 12 — On-page content, metadata, alt text and all other content.
 * Inventory joined to Search Console and GA4, keep / improve / merge / redirect / remove per page, content gaps against
 * the keyword portfolio, metadata and alt rewrites ready to apply, briefs, and a calendar sized to the team's capacity.
 * The model writes copy; code checks every length and keyword. Nothing on the site is changed.
 */

type R = Record<string, unknown>;
type Page = { url: string; path: string; page_type: string; cluster: string; target_keyword: string; words: number; traffic: R | null; issues: string[]; flags: string[]; decision: string; reason: string; merge_into: string | null;
  vs_top: R | null; impact: { metric: string; value: number; basis: "estimated"; method?: string } | null; indexable: boolean };
type Rewrite = { url: string; keyword: string | null; title_now: string; title_new: string | null; desc_now: string; desc_new: string | null; h1_now: string; h1_new: string | null; why: string[]; source: string; checks: R; excerpt?: string; page_type: string };
type Brief = { id: string; page: string | null; page_action: string; page_type: string; keyword: string; secondary_keywords: string[]; cluster: string; intent: string | null; outline: string[]; questions: string[]; proof: string[];
  internal_links: { url: string; anchor: string; direction: string }[]; schema: string[]; title: string; description: string | null; word_target: number | null; word_target_basis: string | null; words_now: number | null; issues: string[];
  impact: { metric: string; value: number | null; basis: "estimated" } | null; source: string; description_is_guidance?: boolean };
type Audit = {
  inventory: R; pages: Page[]; pages_total: number; gaps: R[]; metadata: { counts: Record<string, number>; rewrites: Rewrite[]; limits: R; listed: number; candidates: number }; alt: R & { rewrites: R[]; images: number; missing: number };
  other: R; briefs: Brief[]; calendar: { month: string; items: R[]; pieces: number; capacity: number }[]; backlog: R[]; backlog_total: number; capacity: R; cannibalisation: R[]; ctr_curve: R[]; has_gsc: boolean; has_ga4: boolean;
  competitor_pages: number; taken_titles: string[];
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const st = await ensureCrawl(ctx);
  const gaps = [...st.gaps];
  const sources = [...st.sources];
  const portfolio = portfolioOf(ctx);
  if (!ctx.prior.keywords) gaps.push("The keyword agent has not run, so there is no portfolio: content gaps cannot be listed and target keywords fall back to each page's top Search Console query.");
  else sources.push(`Keyword portfolio: ${portfolio.length} keyword(s) with target pages (keyword agent)`);
  if (!ctx.prior.technical) gaps.push("The technical agent has not run in this build (or is out of scope); the crawl was read directly.");

  // competitor pages that rank for the portfolio and are not stored yet (real brands only; public pages, robots obeyed)
  if (!c.is_demo && st.site?.pages) {
    try {
      const want = await competitorTargets(ctx.tenantId, c.id, crawlCaps(c.depth).competitorUrls, brandDomain(c));
      const have = new Set((await tx([ctx.tenantId], (q) => q.q<{ url: string }>(`select url from crawl_pages where campaign_id = $1 and not is_own`, [c.id]))).map((r) => r.url.replace(/\/+$/, "")));
      const todo = want.filter((w) => !have.has(w.url.replace(/\/+$/, "")));
      if (todo.length) {
        ctx.log(`Reading ${todo.length} competitor page(s) that rank for target keywords (capped at ${crawlCaps(c.depth).competitorUrls} for the '${c.depth}' depth setting).`);
        const r = await crawlCompetitorPages(ctx.tenantId, c.id, todo, ctx.log);
        gaps.push(...r.gaps);
      } else if (!want.length && !have.size) gaps.push("No results-page or ranked-keyword rows are stored for competitors, so no competitor page was read: pages are judged on their own, not against the page that outranks them.");
    } catch (e) {
      gaps.push(`Competitor pages could not be read (${(e as Error).message}); pages are judged on their own.`);
    }
  }
  const gsc = await gscPageQueryCsv(ctx);
  const ga4 = await ga4PagesCsv(ctx);
  if (gsc) sources.push(`Search Console page × query, 90 days to ${gsc.to} against the 90 before (${n0(gsc.rows)} rows, first-party)`);
  else gaps.push("Search Console has no stored rows for this brand — traffic, decay, CTR and cannibalisation are not assessed, and no page is marked for removal on traffic grounds.");
  if (ga4) sources.push(`GA4 organic sessions by page, last 90 days (${n0(ga4.rows)} pages, first-party)`);
  else gaps.push("GA4 page data is not stored — sessions, engagement and conversions per page are absent.");
  const { months, basis: monthsBasis } = planMonths(ctx);
  const { path } = await ctx.csv(PAGES_SQL, [c.id]);
  const a = await ctx.py<Audit>("onpage_audit", { pages_csv: path, gsc_csv: gsc?.path ?? null, ga4_csv: ga4?.path ?? null, portfolio, seeds: seedsOf(ctx), brand: c.brand, brand_terms: c.brand_terms ?? [],
    capacity: c.platform?.content_per_month ?? null, months, depth: c.depth }, 240_000);
  if (a.capacity.basis === "assumed") gaps.push(`The brief gives no content capacity, so the calendar assumes ${a.capacity.content_per_month} pieces a month (assumed).`);
  if (monthsBasis === "assumed") gaps.push("The brief has no campaign dates, so the calendar covers the next three months (assumed).");
  if (st.site?.pages && !a.competitor_pages) gaps.push("No competitor page is stored, so 'against the page that outranks it' is empty.");
  const dec = (d: string) => a.pages.filter((p) => p.decision === d);
  ctx.log(`On-page: ${a.pages_total} page(s) — ${["improve", "merge", "redirect", "remove", "keep"].map((d) => `${dec(d).length} ${d}`).join(", ")}; ${a.gaps.length} content gap(s); ${a.metadata.rewrites.length} metadata rewrite(s); ${a.alt.rewrites.length} alt text(s); ${a.briefs.length} brief(s).`);

  // ── model pass 1: the copy for titles, descriptions and H1s — every field re-checked in code, rule draft kept on any failure
  let mode: "llm" | "rules" = "rules";
  const batch = a.metadata.rewrites.slice(0, 25);
  if (batch.length) {
    const l = await ctx.llm({
      system: `${STYLE} You write search-result copy. For each page return a title (30–60 characters, target keyword near the start, brand at the end only if it fits, unique across the set), a meta description (120–155 characters, says what the page gives and the next step, no claims that are not in the page excerpt) and, only where 'need' lists h1, one H1. Never invent a price, number, offer or fact. Return JSON only: {"items":[{"url": string, "title": string|null, "description": string|null, "h1": string|null}]}. Use null for a field not listed in 'need'.`,
      prompt: `Brand: ${c.brand}. Category: ${c.category}. Geography: ${c.geography}.\n\nPages:\n${clip(batch.map((r) => ({ url: r.url, page_type: r.page_type, keyword: r.keyword, need: [r.title_new ? "title" : "", r.desc_new ? "description" : "", r.h1_new ? "h1" : ""].filter(Boolean), title_now: r.title_now, description_now: r.desc_now, h1_now: r.h1_now, excerpt: (r.excerpt ?? "").slice(0, 260) })), 14000, 25)}`,
      json: true,
    });
    const items = asArr(obj(l?.json).items).map(obj).filter((x) => typeof x.url === "string");
    if (items.length) {
      const by = new Map(batch.map((r) => [r.url, r]));
      const cand = items.filter((x) => by.has(String(x.url))).map((x) => { const r = by.get(String(x.url))!; return { url: r.url, keyword: r.keyword ?? "", title: r.title_new ? asStr(x.title, 200) : "", description: r.desc_new ? asStr(x.description, 400) : "", h1: r.h1_new ? asStr(x.h1, 200) : "" }; });
      try {
        // each field is checked on its own so one bad field does not discard the others
        const chk = async (field: "title" | "description" | "h1") => (await ctx.py<{ results: { url: string; ok: boolean; problems: string[] }[] }>("onpage_check_copy", { items: cand.filter((x) => x[field]).map((x) => ({ url: x.url, keyword: x.keyword, [field]: x[field] })),
          taken_titles: field === "title" ? a.taken_titles.filter((t) => !batch.some((b) => (b.title_new ?? "").toLowerCase() === t)) : [] })).results;
        const [tOk, dOk, hOk] = await Promise.all([chk("title"), chk("description"), chk("h1")]);
        const pass = (rs: { url: string; ok: boolean }[]) => new Set(rs.filter((r) => r.ok).map((r) => r.url));
        const [tp, dp, hp] = [pass(tOk), pass(dOk), pass(hOk)];
        let used = 0, rejected = 0;
        for (const x of cand) {
          const r = by.get(x.url)!;
          let any = false;
          if (x.title) { if (tp.has(x.url)) { r.title_new = x.title; any = true; } else rejected++; }
          if (x.description) { if (dp.has(x.url)) { r.desc_new = x.description; any = true; } else rejected++; }
          if (x.h1) { if (hp.has(x.url)) { r.h1_new = x.h1; any = true; } else rejected++; }
          if (any) { r.source = "model, checked in code"; used++; }
        }
        ctx.log(`Metadata copy: ${used} page(s) use the model's wording; ${rejected} field(s) failed the length / keyword / uniqueness check and keep the rule-built draft.`);
        if (used) mode = "llm";
      } catch (e) {
        ctx.log(`The copy check failed (${(e as Error).message}); the rule-built drafts are kept.`);
      }
    }
  }
  for (const r of a.metadata.rewrites) { r.checks = { ...r.checks, title_len: (r.title_new ?? r.title_now)?.length ?? null, desc_len: (r.desc_new ?? r.desc_now)?.length ?? null }; delete r.excerpt; }
  for (const b of a.briefs) if (!b.description) { b.description = `Write 140–155 characters: open with “${b.keyword}”, say what the page gives the reader, end with the next step. No claim that is not on the page.`; b.description_is_guidance = true; }

  // ── model pass 2: what it means, and sharper briefs
  const directives = strList(obj(ctx.prior.algorithms?.output?.directives).content, 12, 300);
  const l2 = a.pages.length ? await ctx.llm({
    system: `${STYLE} You are writing the on-page content section. Return JSON only: {"summary": string (2 short paragraphs), "findings": string[] (max 6, each naming pages or templates), "calendar_logic": string (why the work is in this order), "briefs": [{"id": string, "outline": string[] (6–10 headings, "H2: …"), "questions": string[] (max 8), "proof": string[] (max 5 — what evidence, data or first-hand detail the page must carry), "description": string (140–155 characters)}]}. Improve only the briefs given; keep their ids. Never invent a fact about the brand.`,
    prompt: `Brief:\n${clip(briefBlock(c), 2500)}\n\nInventory: ${clip(a.inventory, 1500)}\nDecisions (computed): ${clip(a.pages.filter((p) => p.decision !== "keep").slice(0, 25).map((p) => ({ url: pathOf(p.url), type: p.page_type, cluster: p.cluster, words: p.words, clicks_90d: asNum(obj(p.traffic).clicks), decision: p.decision, issues: p.issues.slice(0, 4), vs_top: p.vs_top ? { competitor_words: obj(p.vs_top).competitor_words, headings_missing: obj(p.vs_top).headings_missing } : null })), 7000, 25)}\n\nContent gaps: ${clip(a.gaps, 2000, 12)}\nMetadata counts: ${clip(a.metadata.counts, 800)}\nAlt text: ${clip({ images: a.alt.images, missing: a.alt.missing }, 300)}\nOther content: ${clip(a.other, 1800, 8)}\n\nBriefs to sharpen: ${clip(a.briefs.slice(0, 6).map((b) => ({ id: b.id, page: b.page, action: b.page_action, type: b.page_type, keyword: b.keyword, secondary: b.secondary_keywords, intent: b.intent, outline: b.outline, questions: b.questions, word_target: b.word_target, issues: b.issues })), 6000, 6)}\n\nContent directives from the algorithm agent: ${clip(directives, 1500, 12)}\nGaps in the data: ${clip(gaps, 1200, 8)}`,
    json: true,
  }) : null;
  const j = obj(l2?.json);
  if (l2 && asStr(j.summary)) mode = "llm";
  for (const x of asArr(j.briefs).map(obj)) {
    const b = a.briefs.find((y) => y.id === asStr(x.id));
    if (!b) continue;
    const outline = strList(x.outline, 12, 160), questions = strList(x.questions, 8, 200), proof = strList(x.proof, 5, 240), d = asStr(x.description, 300);
    if (outline.length >= 4) b.outline = outline;
    if (questions.length) b.questions = questions;
    if (proof.length) b.proof = proof;
    if (d.length >= 70 && d.length <= 160) { b.description = d; b.description_is_guidance = false; }
    b.source = "rules + model";
  }
  const counts = a.metadata.counts;
  const summary = asStr(j.summary, 1600) || (!a.pages.length
    ? `No page of ${siteLabel(ctx)} is stored, so the content could not be audited. ${gaps[0] ?? ""}`
    : `${a.pages_total} pages of ${siteLabel(ctx)} were audited (${n0(a.inventory.indexable)} indexable, ${n0(a.inventory.words_total)} words in all). ` +
      `${dec("improve").length} need work, ${dec("merge").length + dec("redirect").length} should be merged or redirected, ${dec("remove").length} removed and ${dec("keep").length} stay as they are. ` +
      `${a.gaps.length ? `${a.gaps.length} group(s) of portfolio keywords have no page at all. ` : ""}` +
      `On metadata, ${counts.missing_desc} indexable page(s) have no description, ${counts.dup_title} share a title and ${counts.long_title} titles are too long; ${n0(a.alt.missing)} of ${n0(a.alt.images)} images have no alt text.` +
      `\n\n${a.has_gsc ? "Traffic figures are the brand's own Search Console and GA4 rows for the last 90 days." : "Search Console is not connected, so the decisions rest on the crawl alone and no page is marked for removal."} The calendar holds ${a.capacity.content_per_month} pieces a month${a.capacity.basis === "assumed" ? " (assumed)" : ""}, highest expected impact first.`);
  const findings = strList(j.findings, 6);

  // ── evidence + actions
  const ev = evidenceBook("OE");
  const eCrawl = ev.add("crawl", `crawl_pages where campaign_id = ${c.id} (${a.pages_total} own pages, ${a.competitor_pages} competitor pages)`, "The stored crawl the inventory, metadata and alt audits were computed from");
  const eGsc = gsc ? ev.add("gsc", `gsc_rows: page × query, web, 90 days to ${gsc.to} vs previous 90`, "First-party clicks, impressions and position per page") : null;
  const eKw = portfolio.length ? ev.add("keyword", "agent_runs.keywords.output.portfolio", "Target keyword and target page for each portfolio keyword") : null;
  const pageEv = (p: Page) => [ev.add("crawl", `crawl_pages url=${p.url}`, `${p.words} words; ${p.issues.slice(0, 2).join("; ") || "no issue"}`), ...(eGsc && p.traffic ? [eGsc] : []), ...(p.vs_top ? [ev.add("crawl", `crawl_pages url=${asStr(obj(p.vs_top).competitor_url)}`, `Competitor page ranking for “${asStr(obj(p.vs_top).keyword)}”: ${n0(obj(p.vs_top).competitor_words)} words`)] : [])];
  const actions: Action[] = [];
  const id = () => `O-${String(actions.length + 1).padStart(3, "0")}`;
  const abs = (p: string) => (/^https?:/.test(p) ? p : `${(st.site?.start_url ?? "").replace(/\/+$/, "")}${p}`);
  for (const p of a.pages.filter((x) => ["merge", "redirect", "remove"].includes(x.decision)).slice(0, 25)) {
    const to = p.merge_into ? abs(p.merge_into) : null;
    actions.push({
      id: id(), title: p.decision === "remove" ? `Remove ${pathOf(p.url)}` : `${p.decision === "merge" ? "Merge" : "Redirect"} ${pathOf(p.url)} into ${p.merge_into}`, detail: p.reason,
      how_to: p.decision === "remove"
        ? `1. Check the page has no backlinks worth keeping (backlink agent). 2. If it has none, return HTTP 410 for ${p.url} and remove it from the sitemap and from internal links. 3. If it has backlinks, 301 it to the closest relevant page instead.`
        : `1. Copy anything on ${p.url} that is still correct and not already on ${to} into ${to}${p.decision === "merge" ? " as its own section" : ""}. 2. Add a 301 redirect ${p.url} → ${to}. 3. Change internal links that point to the old URL. 4. Remove the old URL from the sitemap. 5. Check ${to} in Search Console after two weeks.`,
      workstream: "content", owner: "seo", page: p.url, cluster: p.cluster || undefined, keywords: p.target_keyword ? [p.target_keyword] : undefined, effort_hours: p.decision === "merge" ? 4 : 1.5,
      impact: asNum(obj(p.traffic).impressions) != null ? { metric: "impressions consolidated (90 days)", value: asNum(obj(p.traffic).impressions), basis: "observed" } : null, priority: 2, evidence_ids: pageEv(p),
    });
  }
  for (const b of a.briefs) {
    const p = a.pages.find((x) => x.url === b.page);
    actions.push({
      id: id(), title: `${b.page_action === "create" ? "Write a new page" : "Rewrite"} for “${b.keyword}”${b.page ? ` — ${pathOf(b.page)}` : ""}`.slice(0, 200),
      detail: b.page_action === "create" ? `No page targets ${b.secondary_keywords.length + 1} portfolio keyword(s) in the “${b.cluster}” cluster.` : (p?.reason || b.issues.join("; ")).slice(0, 500),
      how_to: [`Brief ${b.id}. Target keyword: “${b.keyword}”${b.secondary_keywords.length ? `; also cover: ${b.secondary_keywords.join(", ")}` : ""}. Intent: ${b.intent ?? "not classified"}.${b.word_target ? ` Length guide: about ${n0(b.word_target)} words (${b.word_target_basis}); now ${b.words_now ?? "—"}.` : ""}`,
        `Structure:\n${b.outline.map((o) => `- ${o}`).join("\n")}`, b.questions.length ? `Questions to answer:\n${b.questions.map((q) => `- ${q}`).join("\n")}` : "", `Proof to include:\n${b.proof.map((q) => `- ${q}`).join("\n")}`,
        b.internal_links.length ? `Internal links:\n${b.internal_links.map((x) => `- ${x.direction} ${x.url} with the anchor “${x.anchor}”`).join("\n")}` : "", `Schema: ${b.schema.join(", ") || "none beyond the template's"}. Title: ${b.title}. Description: ${b.description}`].filter(Boolean).join("\n\n"),
      workstream: "content", owner: "writer", page: b.page ?? undefined, cluster: b.cluster || undefined, keywords: [b.keyword, ...b.secondary_keywords].slice(0, 10), effort_hours: b.page_action === "create" ? 8 : 5,
      impact: b.impact?.value ? { metric: b.impact.metric, value: b.impact.value, basis: "estimated" } : null, priority: b.impact?.value ? 1 : 2, journey_stage: b.intent === "transactional" ? "decision" : b.intent === "commercial" ? "consideration" : "awareness",
      evidence_ids: [...(p ? pageEv(p) : [eCrawl]), ...(eKw ? [eKw] : [])],
    });
  }
  if (a.metadata.rewrites.length) actions.push({
    id: id(), title: `Apply the rewritten titles, descriptions and H1s to ${a.metadata.rewrites.length} page(s)`,
    detail: `${counts.missing_desc} page(s) without a description, ${counts.dup_title} duplicate titles, ${counts.long_title} over-long titles, ${counts.missing_title} without a title, ${counts.dup_desc} duplicate descriptions, ${counts.missing_h1} without an H1 and ${counts.multi_h1} with several (of ${counts.pages_checked} indexable pages).`,
    how_to: `Replace each field exactly as written (limits: title ≤ 60 characters, description 70–160):\n\n${a.metadata.rewrites.map((r) => [`${r.url}`, r.title_new ? `  Title: “${r.title_now || "(none)"}” → “${r.title_new}”` : "", r.desc_new ? `  Description: “${(r.desc_now || "(none)").slice(0, 80)}” → “${r.desc_new}”` : "", r.h1_new ? `  H1: “${r.h1_now || "(none)"}” → “${r.h1_new}”` : ""].filter(Boolean).join("\n")).join("\n")}`.slice(0, 14000),
    workstream: "content", owner: "writer", page: `${a.metadata.rewrites.length} pages`, effort_hours: Math.round(a.metadata.rewrites.length * 0.25 * 10) / 10, impact: { metric: "pages with corrected metadata", value: a.metadata.rewrites.length, basis: "observed" }, priority: 2,
    evidence_ids: [eCrawl, ...(eGsc ? [eGsc] : [])],
  });
  if (a.alt.rewrites.length) actions.push({
    id: id(), title: `Add alt text to ${n0(a.alt.missing)} image(s)`, detail: `${n0(a.alt.missing)} of ${n0(a.alt.images)} images have no alt text (${pc(asNum(a.alt.missing_share))}). ${asStr(a.alt.note)}`,
    how_to: `Set the alt attribute for each image; look at the picture first and correct the draft where it does not describe what is shown (drafts come from the file name and the page heading):\n\n${a.alt.rewrites.map((x) => `${pathOf(asStr(x.url))} — ${asStr(x.src)} → alt="${asStr(x.alt_new)}"${/nothing/.test(asStr(x.basis)) ? "  (file name gives no clue — write from the image)" : ""}`).join("\n")}${a.alt.missing > a.alt.rewrites.length ? `\n\n${a.alt.missing - a.alt.rewrites.length} more image(s) on the same templates follow the same pattern.` : ""}`.slice(0, 12000),
    workstream: "content", owner: "writer", page: `${asArr(a.alt.by_template).map((t) => asStr(obj(t).template)).slice(0, 3).join(", ")}`, effort_hours: Math.max(1, Math.round(a.alt.missing * 0.08 * 10) / 10), impact: { metric: "images given alt text", value: a.alt.missing, basis: "observed" }, priority: 3, evidence_ids: [eCrawl],
  });
  const faq = asArr(a.other.faq_candidates).map(obj);
  if (faq.length) actions.push({
    id: id(), title: `Turn the question-and-answer sections on ${faq.length} page(s) into marked-up FAQs`, detail: "These pages already answer three or more questions under question headings but carry no FAQPage markup.",
    how_to: `For each page keep every question as an H2/H3 with a two- or three-sentence answer directly under it, then add FAQPage JSON-LD built from exactly those questions and answers (the technical agent's schema pack has the ready block):\n${faq.map((f) => `- ${asStr(f.url)}: ${strList(f.questions, 4).join(" · ")}`).join("\n")}`,
    workstream: "content", owner: "writer", page: asStr(faq[0].url), effort_hours: faq.length * 1, impact: { metric: "pages gaining FAQ markup", value: faq.length, basis: "observed" }, priority: 3, evidence_ids: [eCrawl],
  });
  const unanswered = asArr(a.other.questions_unanswered).map(obj);
  if (unanswered.length) actions.push({
    id: id(), title: `Answer ${unanswered.length} portfolio question(s) that no page heading covers`, detail: "These question keywords are in the portfolio but no heading on the site asks or answers them.",
    how_to: `Add each as a heading with a direct answer in the first sentence on the page shown:\n${unanswered.map((q) => `- “${asStr(q.keyword)}” → ${asStr(q.suggested_page) || "the cluster's pillar page"}`).join("\n")}`,
    workstream: "content", owner: "writer", effort_hours: unanswered.length * 0.75, impact: null, priority: 3, keywords: unanswered.map((q) => asStr(q.keyword)).slice(0, 10), evidence_ids: [eCrawl, ...(eKw ? [eKw] : [])],
  });
  const ga = asArr(a.other.generic_anchor_pages).map(obj);
  if (ga.length) actions.push({
    id: id(), title: `Replace “click here” / “read more” anchors on ${ga.length} page(s)`, detail: "Generic anchor text tells neither readers nor engines what the linked page is about.",
    how_to: `Rewrite each generic anchor so it names the destination (use the target keyword of the linked page): ${ga.map((g) => `${pathOf(asStr(g.url))} (${n0(g.generic_anchors)})`).join(", ")}.`,
    workstream: "content", owner: "writer", effort_hours: Math.max(0.5, ga.length * 0.25), impact: null, priority: 4, evidence_ids: [eCrawl],
  });

  // ── document
  const md: string[] = [`# On-page content — ${siteLabel(ctx)}`, "", summary, ""];
  if (a.pages.length) {
    if (findings.length) md.push("## What stands out", "", bullets(findings), "");
    md.push("## Content inventory", "", mdTable(["Page type", "Pages", "Median words"], asArr(a.inventory.by_type).map(obj).map((t) => [asStr(t.page_type), n0(t.pages), n0(t.median_words)])),
      `${n0(a.inventory.pages)} pages, ${n0(a.inventory.indexable)} indexable${a.has_gsc ? `, ${n0(a.inventory.with_traffic)} with at least one Search Console click in 90 days` : ""}. Word counts use the rendered page where a template was opened in a browser.`, "");
    md.push("## Page decisions", "", mdTable(["Decision", "Pages", "What it means"], [["improve", dec("improve").length, "Rewrite or extend — a brief or a calendar slot exists for it"], ["merge", dec("merge").length, "Fold into the stronger page for the same search, then 301"],
      ["redirect", dec("redirect").length, "Out of date or thin duplicate — 301 to the stronger page"], ["remove", dec("remove").length, "No traffic, no links, no target keyword"], ["keep", dec("keep").length, "Leave the copy; metadata fixes only where listed"]]), "");
    const act = a.pages.filter((p) => p.decision !== "keep").slice(0, 12);
    if (act.length) md.push(mdTable(["Page", "Type", "Words", a.has_gsc ? "Clicks 90d" : "Clicks", "Decision", "Why"], act.map((p) => [pathOf(p.url), p.page_type, p.words, a.has_gsc ? n0(obj(p.traffic).clicks) : "not connected", p.decision, (p.issues[0] ?? p.reason).slice(0, 110)])), "");
    const vs = a.pages.filter((p) => p.vs_top && obj(p.vs_top).verdict === "thinner").slice(0, 6);
    if (vs.length) md.push("## Against the pages that rank", "", mdTable(["Page", "Words", "Competitor page", "Its words", "Sections it has that this page lacks"], vs.map((p) => [pathOf(p.url), p.words, asStr(obj(p.vs_top).domain), n0(obj(p.vs_top).competitor_words), strList(obj(p.vs_top).headings_missing, 3).join("; ") || "—"])), "Competitor figures are from the crawl of the public page that ranks for the cluster.", "");
    md.push("## Content gaps", "", a.gaps.length ? mdTable(["Cluster", "Keywords", "Page to create", "Search volume (estimate)"], a.gaps.slice(0, 10).map((g) => [asStr(g.cluster), strList(g.keywords, 3).join(", "), asStr(g.page_to_create) || "to be decided", n0(g.volume)]))
      : portfolio.length ? "Every portfolio keyword has a crawled target page." : "Not assessed — the keyword agent's portfolio is needed to know which keywords have no page.", "");
    md.push("## Metadata", "", mdTable(["Check", "Pages"], [["No title", counts.missing_title], ["Duplicate title", counts.dup_title], ["Title over 60 characters", counts.long_title], ["No meta description", counts.missing_desc], ["Duplicate description", counts.dup_desc],
      ["No H1", counts.missing_h1], ["More than one H1", counts.multi_h1], ["Target keyword in neither title nor H1", counts.keyword_not_in_title], ["Low CTR for the position held", a.has_gsc ? counts.low_ctr : "not assessed"]]),
      `Of ${counts.pages_checked} indexable pages. ${a.metadata.rewrites.length} rewrite(s) are ready to apply${mode === "llm" ? "; the model wrote the copy and code checked every length and keyword" : " (rule-built drafts)"}.`, "");
    if (a.metadata.rewrites.length) md.push(mdTable(["Page", "Title now", "Title new"], a.metadata.rewrites.filter((r) => r.title_new).slice(0, 6).map((r) => [pathOf(r.url), r.title_now.slice(0, 60) || "(none)", r.title_new])), "");
    md.push("## Alt text and other content", "", bullets([
      `${n0(a.alt.missing)} of ${n0(a.alt.images)} images have no alt text (${pc(asNum(a.alt.missing_share))}); ${a.alt.rewrites.length} draft(s) are listed, each to be confirmed against the picture.`,
      ...(faq.length ? [`${faq.length} page(s) answer questions under question headings without FAQ markup.`] : []),
      ...(unanswered.length ? [`${unanswered.length} portfolio question(s) are not answered under any heading.`] : []),
      ...(asArr(a.other.thin_product_category_copy).length ? [`${asArr(a.other.thin_product_category_copy).length} product or category page(s) carry under 300 words of copy.`] : []),
      ...(asArr(a.other.pdfs).length ? [`${asArr(a.other.pdfs).length} PDF(s) are linked from the site; anything a searcher needs from them should also exist as an HTML page.`] : []),
      ...(asStr(a.other.video_note) ? [asStr(a.other.video_note)] : []),
      ...(ga.length ? [`${ga.length} page(s) use generic anchors such as “click here”.`] : []),
    ]), "");
    if (a.briefs.length) md.push("## Content briefs", "", mdTable(["Brief", "Action", "Target keyword", "Page", "Length guide"], a.briefs.slice(0, 10).map((b) => [b.id, b.page_action, b.keyword, b.page ? pathOf(b.page) : "new", b.word_target ? `${n0(b.word_target)} words` : "—"])),
      `Each brief gives the structure, the questions to answer, the proof to include, internal links, schema, title and description. ${a.briefs.length > 10 ? `${a.briefs.length - 10} more in the briefs view.` : ""}`, "");
    md.push("## Content calendar", "", mdTable(["Month", "Pieces", "Capacity", "Work"], a.calendar.map((m) => [m.month, m.pieces, m.capacity, Object.entries(m.items.reduce<Record<string, number>>((s, i) => { const t = asStr(i.type); s[t] = (s[t] ?? 0) + 1; return s; }, {})).map(([t, n]) => `${n} × ${t}`).join(", ") || "—"])),
      `${asStr(j.calendar_logic, 500) || `Ordered by expected clicks (the keyword agent's estimate where it exists, otherwise the headroom on the site's own CTR curve). Metadata and alt text batches sit in month one and do not use writing capacity.`}${a.backlog_total ? ` ${a.backlog_total} item(s) do not fit the period and are held in the backlog.` : ""}`, "");
  }
  if (gaps.length) md.push("## What could not be assessed", "", bullets(gaps.slice(0, 10)), "");

  const { taken_titles: _t, ...rest } = a;
  void _t;
  return { mode, markdown: fitDoc(md.join("\n"), ["What stands out", "Against the pages that rank", "Alt text and other content", "Content inventory"]), output: { ...rest, summary, findings, actions, evidence: ev.list, coverage: { sources, gaps } } };
}
