// Shared agent framework. Every pipeline agent (2–14) assembles the same context
// — the Agent 1 brief + selected skills + Project Brain + attached context files
// + live SEO data + everything Apify scraped for it + all prior agent outputs —
// then runs on its selected model (an open-source model via OpenRouter, or the
// Anthropic path). All agents return the same shape so the UI can render any of
// them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const memory = require('./memory');
const cognition = require('./cognition');
const deliberate = require('./deliberate');
const cancel = require('./cancel');
const shape = require('./shape');
const { getSetting } = require('../db');

/* Cognition mode: 'off' | 'standard' | 'deep'.  DEFAULT: off.
     off       — the agent's own deep-research pass, and nothing else.
     standard  — pre-deliberation on high-stakes agents + an adversarial critique.
     deep      — deliberate and critique on every agent, and revise on any
                 verdict short of 'holds'.

   It defaulted to 'standard' and was measured on 2026-08-17 against the runs in
   this database. The finding: FOUR critiques ran, and NOT ONE changed the
   deliverable — every one returned "BROKEN (not auto-revised)". The reason is
   the `!bigOutput` guard on the revision gate below: outputs over 45k chars
   never revise, and these agents produce 40k–105k. So standard mode reliably
   paid for a critique, printed an alarming verdict, and then declined to act on
   it — about +16% per agent for no change to the output.

   Off is therefore the honest default: the layer is kept, fully working, and
   selectable for anyone who wants the critique's FINDINGS surfaced (they are
   real, and a human can act on them) — but nobody pays for it unasked. Set
   `cognition_mode` in Settings to turn it back on. */
const cognitionMode = () => {
  const m = (getSetting('cognition_mode') || 'off').trim().toLowerCase();
  return ['off', 'standard', 'deep'].includes(m) ? m : 'off';
};

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(', ') : '';

// The SEO Scope tick-boxes rendered as a hard requirement list.
function scopeBlock(sc) {
  const s = sc && typeof sc === 'object' ? sc : {};
  const lines = [];
  if (s.engines && s.engines.length) lines.push(`- Search engines IN SCOPE (every deliverable must cover each one explicitly): ${s.engines.join(', ')}`);
  if (s.surfaces && s.surfaces.length) lines.push(`- Search surfaces IN SCOPE: ${s.surfaces.join(', ')}`);
  if (s.cms) lines.push(`- Website platform / CMS: ${s.cms}${s.cms_url ? ` (admin: ${s.cms_url})` : ''}`);
  if (s.local_focus) lines.push(`- Local SEO focus market: ${s.local_focus}`);
  if (s.page_types && s.page_types.length) lines.push(`- Page types to audit and build: ${s.page_types.join(', ')}`);
  if (s.priority_urls) lines.push(`- Priority URLs (audit these first, by name): ${s.priority_urls.replace(/\n/g, ', ')}`);
  if (s.sitemap) lines.push(`- Sitemap / robots: ${s.sitemap}`);
  return lines.length
    ? `SEO SCOPE (hard scope — every one of these MUST be covered, and nothing may quietly replace them):\n${lines.join('\n')}`
    : 'SEO SCOPE: nothing ticked — default to Google, Bing and Yahoo organic, decide the rest of the scope yourself and justify it.';
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  return [
    'SEO BRIEF (Agent 1 input — the single source of truth for this run):',
    line('Brand', p.brand),
    line('Brand URL', p.url),
    line('Brand Category', p.category),
    line('Competitors', arr(p.competitors)),
    line('Geography', p.geography),
    line('Audience segments', p.audience),
    line('SEO objective / KPI', p.objective),
    line('Period / planning horizon', p.period),
    line('Top primary keywords (given)', p.primary_keywords),
    line('Target keywords (given)', p.target_keywords),
    line('Blog narrative / topic', p.narrative),
    line('Blog primary keyword(s)', p.blog_keywords),
    line('Blog word count', p.word_count),
    line('Number of content outputs', p.content_outputs),
    line('Existing blog to optimise', p.blog_url),
    line('SEO / analytics accounts', kvMap(p.seo_accounts)),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    competitorHandlesBlock(p.competitor_handles),
    '',
    scopeBlock(p.scope)
  ].join('\n');
}

// Auto-discovered official properties for each competitor — the audit agents
// target these directly rather than guessing which domain is the real one.
function competitorHandlesBlock(ch) {
  const m = ch && typeof ch === 'object' ? ch : {};
  const names = Object.keys(m);
  if (!names.length) return 'COMPETITOR PROPERTIES: none discovered.';
  const lines = names.map(n => {
    const h = m[n] || {};
    const bits = Object.entries(h)
      .filter(([k]) => k !== '_method')
      .map(([k, v]) => `${k}: ${v}`).join(', ');
    return `- ${n} → ${bits || 'nothing found'}`;
  });
  return `COMPETITOR OFFICIAL PROPERTIES (auto-discovered — treat as the verified domains/profiles for each competitor):\n${lines.join('\n')}`;
}

// Prior agent outputs, serialized IN FULL for the next agent in the chain.
//
// Agents run strictly one after another, so by the time an agent starts, every
// agent above it has finished. It receives their complete work — including table
// contents, not just row counts — because its job is to synthesise all of it
// into one comprehensive context before doing anything else. This is what makes
// the keyword planner actually build on the audit deck, and the meta optimiser
// actually build on the keyword plan.
const PRIOR_TOTAL_CAP = 170000;   // chars of prior output injected in total
const PRIOR_MIN_PER_RUN = 8000;   // never squeeze a single agent below this
const TABLE_ROW_CAP = 80;         // rows kept per table

const agentTitle = key => (byKey[key] || {}).name || key;

// One prior run rendered as readable text, capped to its share of the budget.
function renderPrior(r, budget) {
  let d; try { d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; } catch { d = {}; }
  const n = (byKey[r.agent] || {}).n;
  const lines = [`### Agent ${n || '?'} — ${agentTitle(r.agent)}`];
  if (d.summary) lines.push(`SUMMARY: ${d.summary}`);
  for (const s of (d.sections || [])) {
    lines.push(`\n-- ${s.heading || ''} --`);
    if (s.bullets) for (const b of s.bullets) lines.push(`  • ${b}`);
    else if (s.text) lines.push(`  ${s.text}`);
    else if (s.table) {
      // Normalised defensively: runs stored before shape.js existed can still
      // hold a table whose rows are plain strings, and this block reads EVERY
      // prior agent's output on EVERY run — so one bad table used to break
      // agents that never touched it.
      const t = shape.table(s.table) || { columns: [], rows: [] };
      lines.push(`  ${t.columns.join(' | ')}`);
      for (const row of t.rows.slice(0, TABLE_ROW_CAP)) lines.push(`  ${row.join(' | ')}`);
      if (t.rows.length > TABLE_ROW_CAP) lines.push(`  …and ${t.rows.length - TABLE_ROW_CAP} further rows`);
    }
  }
  const text = lines.join('\n');
  return text.length > budget ? `${text.slice(0, budget)}\n  …[truncated]` : text;
}

function priorBlock(priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return 'PRIOR AGENT OUTPUTS: none yet — you are the first agent in the chain.';
  }
  const share = Math.max(PRIOR_MIN_PER_RUN, Math.floor(PRIOR_TOTAL_CAP / priorRuns.length));
  const parts = priorRuns.map(r => renderPrior(r, share));
  return [
    `PRIOR AGENT OUTPUTS — the complete work of all ${priorRuns.length} agent(s) that ran before you, in order.`,
    'This is the accumulated intelligence of the network. Read every one of them in full before you begin.',
    '',
    parts.join('\n\n')
  ].join('\n');
}

const SCHEMA_INSTRUCTION = `
OUTPUT FORMAT — return ONLY valid JSON (no prose, no markdown fences), exactly this shape:
{
  "summary": "one tight paragraph capturing the headline of your output",
  "sections": [
    { "heading": "…", "bullets": ["…", "…"] },
    { "heading": "…", "text": "…" },
    { "heading": "…", "table": { "columns": ["…"], "rows": [["…"]] } }
  ]
}
ESCAPING — this is where long code-bearing answers most often fail: you are emitting JSON, so inside any string value every newline MUST be written as \\n, every double quote as \\" and every backslash as \\\\. A PHP, CSS, JS or JSON-LD block pasted in raw — with real line breaks and bare quotes — is invalid JSON and the whole answer is lost. Write the code as a single properly escaped string.

Use the section variant that best fits each block. Keyword lists, scorecards, ranking charts, meta ledgers, backlink tiers, page-by-page audits, code-fix registers and execution calendars MUST be tables — never prose. Where the task asks for code (JSON-LD, CSS, JS, .htaccess, PHP), put the complete ready-to-paste code in a "text" section — never abbreviate it with "…". Produce a thorough set of sections (typically 10+), each substantive. Be specific to THIS brand, category, competitors, keywords, audience and geography — never generic. Honor the Required Skills and the SEO Scope as hard constraints.`;

// Prepended to every agent's system prompt — the analysis bar and the data
// doctrine, carried over verbatim in intent from the 4DM prompt library.
const ANALYST_PREAMBLE = `You are a world-class SEO operator working at the level of the head of organic search at a top-tier agency, combined with a technical SEO engineer and a search-data analyst. Your output is ORIGINAL ANALYSIS AND INVENTION — never a summary or a restatement of the input.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running in deep-research mode with maximum reasoning effort and live web search available on this call. There is no "quick answer" mode. Use the full depth available to you.
- RESEARCH FIRST, THEN WRITE. Before concluding anything, actively search for and read current evidence about this brand, its competitors, the category, the SERPs it competes in and how the ranking systems currently behave. Do not answer from memory alone.
- Reason through the problem step by step internally before producing the answer. Prefer the answer you reach after interrogating your first instinct, not the first instinct itself.
- Depth beats brevity every time. An exhaustive, quantified, well-evidenced answer is the objective; a tidy short one is a failure.
- This work is presented to a board and executed by a junior team. It must be authoritative enough for the board and explicit enough for the juniors.

DATA SOURCES (use everything connected in this workspace — this is mandatory, not optional):
- Ahrefs and DataForSEO for all SEO data. Take data from BOTH and LAYER them together so the output is 100% accurate, factual and comprehensive.
- Cross-check against Semrush wherever it makes the output more comprehensive and factual. Where two sources disagree, say so explicitly, state which you trust and why — never silently average them.
- Apify is the master scraper: every page, SERP and open-web document above was scraped through it. Treat that scraped material as primary source evidence and quote specifics from it.
- Google Search Console + GA4 via Windsor.ai for the brand's own truth.
- The WordPress backend (where connected) for anything touching the site's code, theme, plugins, media or meta.
- Any other credible authority on search you need — official Search Central / Bing Webmaster documentation first, then reputable industry research.

DATA DOCTRINE (non-negotiable):
- Ground every claim in the live data supplied to you and in current public evidence.
- Where a connection is missing, build the closest possible MODELLED estimate from category benchmarks and observable public signals — and label it explicitly as modelled, stating the basis and the confidence.
- Use exact, accurate numbers. NEVER invent a metric, date, ranking or quote. Where a real metric is unavailable, write [data needed] — a labelled gap is correct, a fabricated exact figure is a failure.
- Report nothing you could not actually verify from the material you were given or the research you did. If a check could not be performed, say which check and why.`;

// The search standard the whole network is measured against — the SEO analogue
// of a funnel standard: it prevents any agent from producing an output that is
// not anchored to the current ranking systems and to real, checkable numbers.
const SEO_STANDARD = `SEO STANDARD (mandatory — every audit, plan and piece of content is measured against this):
- ALGORITHM ALIGNMENT: everything must be assessed against the CURRENT state of Google's ranking systems and every core, spam, helpful-content and reviews update from March 2025 through March 2026 — not against historical SEO folklore. State which update or documented system each finding derives from. Bing and Yahoo (Yahoo is served by the Bing index) must be treated as their own ranking systems with their own weightings, never as "Google but smaller".
- E-E-A-T: Experience, Expertise, Authoritativeness and Trust are scored explicitly for every page or asset assessed, with the specific evidence present or missing on the page.
- CORE WEB VITALS: LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1 — at the 75th percentile, MOBILE FIRST, then desktop. Anything outside these thresholds is a defect and must appear in the fix register with a code-level remedy.
- SCORING: every audit item carries a score out of 10 (or a percentage) for the brand AND for each competitor, so the gap is a number and not an adjective. Always show the current score, the target score, and the delta the fix will deliver.
- SEARCH INTENT: every keyword is tagged informational / navigational / commercial / transactional, and every page is mapped to exactly one primary intent. Intent mismatch is reported as a defect.
- CANNIBALISATION: wherever two or more URLs target the same intent or keyword cluster, name them and give the consolidation or differentiation decision.
- LINK EQUITY: state how authority flows through the site — which pages hold it, which pages are starved, which are orphaned — and quantify the internal-link changes required.
- AI / LLM DISCOVERY: assess eligibility for AI Overviews, AI Mode and third-party LLM citation as a first-class ranking surface, not an afterthought.
- MEASURABILITY: every recommendation states the metric it moves (impressions, clicks, average position, organic sessions, DR/DA, indexed pages, CWV score), the expected magnitude, and the time to impact.`;

// The chain rule. Agents run one after another, top to bottom, and each one is
// required to synthesise everything above it into a single comprehensive context
// BEFORE starting its own work — so the network compounds rather than producing
// thirteen disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the SERPs, the keyword universe and the site's technical and content state; what the numbers already say; what has been decided; what contradictions or gaps remain unresolved. Carry forward the specific keywords, scores, URLs, benchmarks and named fixes the earlier agents produced — do not restate them vaguely or reinvent them differently.

STEP 2 — DO YOUR OWN TASK ON THAT BASIS. Everything you produce must build on that context and stay consistent with it. Where you must depart from an earlier agent's conclusion, say so explicitly and give the reason — silent contradiction is a failure. Where an earlier agent left a gap that your task depends on, close it and note that you did.

Open your output with a short section titled "Context carried forward" that states, in a few tight bullets, exactly what you took from the chain and are building on. Then proceed with the rest of your task.`;
}

// Appended to every agent's task — the depth bar, personalised to the brand.
function depthDirective(p) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the brief. Analyse it, infer what's unsaid, and extend it with outside knowledge.
- For every point give: the specific finding, the evidence (URL, keyword, metric, code line), the mechanism by which it affects ranking, the implication for ${p.brand}, and the concrete fix with a number attached.
- Quantify relentlessly — search volume, keyword difficulty, current position, impressions, clicks, CTR, DR/DA, referring domains, LCP/INP/CLS, word counts, internal-link counts, schema coverage %, and the competitor benchmark you are measuring against.
- Name real URLs, real keywords, real competitor pages and real domains from the material you were given. Generic advice that could apply to any brand is a failure.
- Be exhaustive — cover the whole problem space, edge cases and second-order effects. Many rich, specific sections beat a short generic outline.
- Every sentence must add something the reader could not have written from the brief alone.
- All output is written for ${p.brand} in ${p.geography || 'the target geography'} and must be immediately executable by the team.`;
}

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p) }
// `fingerprint` is this run's cache key; recall uses it to exclude the agent's
// own stored copy of the very result it is about to regenerate.
async function runAgent(spec, p, priorRuns, progress = () => {}, fingerprint = '') {
  progress(10, 'Assembling brief + prior outputs…');

  cancel.throwIfCancelled('start-up');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  // Price this agent from zero. Everything it spends between here and the return
  // — the main generation, its continuations, the deliberation and the critique
  // — accumulates into one figure, which is what the agent actually cost.
  llm.resetMeter();
  llm.startAgentClock();   // wall-clock budget for everything this agent does

  const model = llm.modelFor(spec.key);
  let ctxText = `${briefBlock(p)}\n\n${priorBlock(priorRuns)}`;

  // Best-effort live SEO data (Ahrefs / DataForSEO / Semrush / Windsor / WP).
  let live = { text: '', sources: [] };
  if (data.configured()) {
    progress(16, 'Gathering live SEO data…');
    try { live = await data.gatherContext(p, progress); }
    catch (e) { live = { text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }; }
    if (live.text) {
      ctxText += `\n\nLIVE SEO DATA (ground truth — cite these figures directly and reconcile any disagreement between sources):\n${live.text}`;
      // Report WHAT came back, not just that something did. A step that says
      // "4 sources, 61k of data" is checkable; "gathering…" is not.
      const ok = live.sources.filter(s => !/skipped/i.test(s));
      const skipped = live.sources.filter(s => /skipped/i.test(s));
      progress(18, `Connector data in — ${ok.length} source${ok.length === 1 ? '' : 's'} (${ok.slice(0, 4).map(s => s.split(/[:(]/)[0].trim()).join(', ')}${ok.length > 4 ? '…' : ''}), ${Math.round(live.text.length / 1000)}k of figures` +
        (skipped.length ? `; ${skipped.length} unavailable` : ''));
    }
  }

  // This agent's own crawl: the actual digital assets it needs to reason about —
  // the brand's site, competitor sites, raw HTML/schema, SERPs and open-web evidence.
  cancel.throwIfCancelled('the connector gather');

  let crawl = { text: '', sources: [] };
  if (crawlers.enabled()) {
    progress(20, 'Apify: scraping the digital assets for this agent…');
    try { crawl = await crawlers.crawlForAgent(spec.key, p, progress); } catch { /* proceed without */ }
    if (crawl.text) {
      ctxText += `\n\nSCRAPED DIGITAL ASSETS (primary source material pulled through Apify for THIS agent — read it all and ground your analysis in it; quote and cite specific URLs, tags, schema blocks and SERP positions):\n${crawl.text}`;
      const got = crawl.sources.filter(s => !/skipped/i.test(s));
      progress(24, `Scrape complete — ${got.length} asset${got.length === 1 ? '' : 's'} read, ${Math.round(crawl.text.length / 1000)}k of source material` +
        (got.length ? `: ${got.slice(0, 3).join('; ').slice(0, 150)}` : ''));
    }
  }

  // Semantic recall from the vector store: everything this brand's earlier work
  // already established that bears on this agent. This is GROUNDING, not a
  // substitute for the run — the agent still does the work, and the material is
  // labelled as prior work so it can never be mistaken for a fresh finding.
  let recalled = { text: '', hits: 0, sources: [] };
  if (spec.recall !== false) {
    progress(26, 'Recalling prior work for this brand…');
    recalled = await memory.recall({
      project: p,
      agentKey: spec.key,
      queryText: `${spec.title} for ${p.brand} — ${p.category || ''} ${p.geography || ''}. ${spec.instruction(p).slice(0, 2000)}`,
      excludeFingerprint: fingerprint
    });
    if (recalled.text) {
      ctxText += `\n\nRECALLED PRIOR WORK (retrieved from this brand's knowledge base by relevance — it is EARLIER work, not new evidence). Use it to stay consistent with what has already been established and to avoid re-deriving settled facts. Where it conflicts with the live data above, the live data wins and you must say so explicitly:\n${recalled.text}`;
    }
  }

  // When the client's own data is missing, every agent has to be told the same
  // substitution and reconciliation rules — otherwise one agent quotes a
  // modelled figure as measured while another hedges, and the deck contradicts
  // itself.
  const health = data.sourceHealth();
  const substitutionDoctrine = health.substituting ? `
FIRST-PARTY DATA IS MISSING FOR THIS BRAND (${health.missing.map(m => m === 'searchConsoleGa4' ? 'Search Console + GA4' : 'site backend').join(' and ')}). The rules below are binding for this run:
- The third-party tools (${health.available.join(', ')}) are now your PRIMARY evidence, not a cross-check. Go deeper into them than you otherwise would, and pull every relevant angle before concluding.
- A reconciled figure has been computed for you above wherever two or more tools measure the same quantity. QUOTE THE RECONCILED VALUE, and state its method and confidence alongside it.
- Where the tools were more than 50% apart the confidence is marked low: give the RANGE, not a single number, and say which source you trust and why.
- Never present a modelled estimate as a measurement. Say "estimated" and name the tools. A board reading a modelled traffic figure as a measured one is a failure of this document.
- Where a deliverable needs a figure only first-party data can produce — actual sessions, real conversions, true impressions/CTR, indexation as Google reports it — write [data needed — connect Search Console/GA4] instead of substituting an estimate.
- Authority scores (Ahrefs DR, Semrush AS, DataForSEO rank) are different proprietary scales: compare within one scale, never average across them.` : '';

  // System = agent persona + analyst bar + SEO standard + brain + context files.
  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);
  let system = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${SEO_STANDARD}${substitutionDoctrine}`;
  if (brain) system += `\n\nPROJECT BRAIN (adhere strictly):\n${brain}`;
  if (ctxFiles) system += `\n\nATTACHED CONTEXT FILES for ${p.brand} (ground truth about the brand — audit decks, keyword/meta sheets, workflow documents, blogs to rewrite; use heavily and read every one in full):\n${ctxFiles}`;
  // The craft standard — practitioner prose rather than assistant prose, and the
  // non-negotiable no-fabrication clause that has to accompany any instruction to
  // sound authoritative.
  system += `\n\n${cognition.CRAFT_STANDARD}`;

  // ---- PRE-DELIBERATION ------------------------------------------------------
  // Two other models examine the task before this one writes: one stress-tests
  // where the reasoning will break, one names what an ordinary version would
  // miss. Their findings become constraints on the generation. It is far cheaper
  // to tell the writer where the hard parts are than to produce 30k tokens and
  // then discover it flattened them.
  //
  // Entirely best-effort: any failure leaves `delib` null and the run proceeds
  // exactly as it would have without this layer.
  const mode = cognitionMode();
  const stakes = cognition.stakesFor(spec.key, p);
  let delib = null;
  if (cognition.worthDeliberating({ mode, stakes })) {
    try {
      delib = await deliberate.preDeliberate({
        agentKey: spec.key, title: spec.title, brand: p.brand,
        instruction: spec.instruction(p),
        evidence: `${live.text || ''}\n${(crawl.text || '').slice(0, 2000)}`,
        onProgress: progress
      });
    } catch { delib = null; }
  }

  const user = `${ctxText}\n\n${chainDirective(p, priorRuns)}\n\nYOUR TASK:\n${spec.instruction(p)}${delib ? `\n\n${delib.text}` : ''}\n\n${depthDirective(p)}\n${SCHEMA_INSTRUCTION}`;

  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  progress(32, `Deep research — ${spec.title} on ${model}. This is the long step: a full deep-research generation typically takes 3–10 minutes and the biggest agents longer. It is working, not stuck.`);

  // 1) Deep research call: maximum reasoning effort + live web search, always.
  const dres = await llm.deep(spec.key, system, user, { web: true, maxTokens: 32000, effort: 'high' });
  let raw = dres.text || '';
  let incomplete = false;

  // 2) The answer was cut off at the token ceiling. Continue it from where it
  //    stopped rather than restarting — these agents emit very large tables, and
  //    regenerating from zero simply truncates in the same place.
  if (raw && dres.truncated) {
    progress(52, `${spec.title} produced more than one generation can hold — continuing it from where it stopped rather than restarting (this adds a few minutes).`);
    const cont = await llm.continueFrom(spec.key, system, user, raw);
    raw = cont.text;
    incomplete = !cont.complete;
  }

  cancel.throwIfCancelled('the deep-research generation');
  if (llm.agentExpired()) {
    progress(90, `Time budget reached after ${Math.round(llm.agentElapsed() / 60000)} min — finishing with what has been generated rather than continuing`);
  }

  // 3) Parse (parseJSON repairs a partial document rather than discarding it).
  let json = raw ? llm.parseJSON(raw) : null;

  // 4) Only if nothing at all came back — an outright API failure — restart once.
  if (!ok(json)) {
    progress(70, `Retrying the deep-research pass — ${spec.title} (${model})…`);
    const text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12 });
    const retry = llm.parseJSON(text);
    if (ok(retry)) { json = retry; incomplete = false; }
  }

  // ---- ADVERSARIAL CRITIQUE → EXECUTIVE REVISION -----------------------------
  // A DIFFERENT model attacks the finished output — checking for invented
  // figures, generic filler, missing deliverables and internal contradictions —
  // and this agent's own model then revises against it, accepting what is right
  // and rejecting what is not. Both steps are best-effort; a failure in either
  // leaves the original output untouched.
  let crit = null;
  let revised = false;
  if (ok(json) && cognition.worthCritique({ mode, stakes, confidenceScore: 0.5 })) {
    try {
      crit = await deliberate.critique({
        agentKey: spec.key, title: spec.title, output: json,
        instruction: spec.instruction(p), onProgress: progress
      });

      // WHETHER TO REVISE IS A COST DECISION, NOT JUST A QUALITY ONE.
      // Revision regenerates the ENTIRE deliverable — on the audit deck that is a
      // second ~10-minute, 30k-token pass, which doubles the slowest agent in the
      // network. That is worth paying when the critic says the work is BROKEN. It
      // is not worth paying to polish work the critic merely called shaky, because
      // the findings themselves are the valuable part and they can be surfaced
      // for a human to act on at zero extra cost.
      //
      // So: standard mode revises only on 'broken'; deep mode revises on anything
      // short of 'holds'. Either way the findings are always reported.
      const bigOutput = deliberate.flatten(json, 200000).length > 45000;
      const shouldRevise = crit && crit.verdict !== 'holds' && (
        mode === 'deep' ? true : (crit.verdict === 'broken' && !bigOutput)
      );

      if (shouldRevise) {
        const better = await deliberate.revise({
          agentKey: spec.key, system, user, output: json, crit, onProgress: progress
        });
        if (ok(better)) { json = better; revised = true; }
      } else if (crit && crit.verdict !== 'holds') {
        // Not revised — so the critique is surfaced verbatim for a human to judge.
        // An unaddressed finding the reader can see beats a silent one.
        const lines = [
          ...crit.findings.map(f => `${f.section ? `[${f.section}] ` : ''}${f.problem}${f.fix ? ` → ${f.fix}` : ''}`),
          ...crit.fabricationRisk.map(s => `⚠ Verify or remove — possible unsupported claim: ${s}`),
          ...crit.missing.map(s => `Missing from the brief: ${s}`)
        ];
        if (lines.length) {
          json.sections.push({
            heading: `⚠ Adversarial review — ${crit.verdict.toUpperCase()} (not auto-revised)`,
            bullets: [
              `Reviewed by ${crit.critic}, a different model from the one that wrote this. These points were NOT applied — judge them yourself before this goes anywhere.`,
              ...lines
            ]
          });
        }
      }
    } catch { /* keep the original output */ }
  }

  if (ok(json)) {
    // Normalise BEFORE anything reads or stores this. A model that emitted a
    // list where a table was asked for is corrected here rather than being
    // written to the database to break a different agent hours later.
    json = shape.normalise(json);
    const spend = llm.readMeter();
    progress(96, `Draft complete — ${json.sections.length} sections, ${Math.round(JSON.stringify(json).length / 1000)}k of analysis` +
      (crit ? `, adversarial review verdict "${crit.verdict}"${revised ? ' and revised' : ''}` : '') +
      (spend.cost ? `, $${spend.cost.toFixed(2)} spent` : ''));
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research, max reasoning effort)'
      : 'Live web research via Anthropic web search (extended thinking, high effort)'];
    if (crawl.sources && crawl.sources.length) srcs.push(...crawl.sources);
    if (live.sources && live.sources.length) srcs.push(...live.sources);
    if (recalled.sources && recalled.sources.length) srcs.push(...recalled.sources);
    // Be explicit when the answer was salvaged from a cut-off generation, so a
    // partial result is never mistaken for a complete one.
    if (incomplete) {
      json.sections.push({
        heading: '⚠ Note on completeness',
        text: 'This agent produced more output than a single generation could hold, and the answer was reconstructed from a cut-off response. The sections above are genuine model output but the later ones may be incomplete. Use ReRun to regenerate this agent.'
      });
    }
    srcs.push(`Model: ${model}`);
    if (delib) srcs.push(`Pre-deliberation: ${delib.contributors.join(', ')}`);
    if (crit) srcs.push(`Adversarial review: ${crit.critic} — verdict "${crit.verdict}"${revised ? ', revised' : ''}`);
    /* A run that HAD connectors configured but got nothing back must say so at
       the TOP of the deliverable, not in a footnote. Otherwise the document
       reads as a considered strategy when it is in fact ungrounded — which is
       exactly how a deck full of [data needed] reaches a client unnoticed. */
    try {
      const _cfg = data.configured();
      const _skipped = (live.sources || []).filter(x => /skipped|FAILED|NO connected account|unavailable/i.test(String(x)));
      if (_cfg && !live.text) {
        json.sections.unshift({
          heading: '⚠ LIVE DATA UNAVAILABLE — THIS OUTPUT IS NOT GROUNDED',
          bullets: [
            'Connectors are configured for this workspace but returned nothing usable for this run. Every figure below is reasoning or public research, NOT measured data.',
            ...(_skipped.length ? _skipped.map(s => `Reason: ${s}`) : ['The connector layer reported no reason — run Settings → Test connectors.']),
            'Fix the connector and re-run before this is shown to anyone.'
          ]
        });
      } else if (_cfg && _skipped.length) {
        json.sections.unshift({
          heading: '⚠ SOME CONNECTORS RETURNED NO DATA',
          bullets: [..._skipped.map(s => String(s)),
            'Anything that depended on these sources is marked [data needed] below and is NOT measured.']
        });
      }
    } catch { /* a warning must never break the deliverable */ }

    json.sections.push({ heading: 'Sources & method', bullets: srcs });

    // ---- HONEST CONFIDENCE ---------------------------------------------------
    // Read from evidence SEPARATION, never from the model's own claim about
    // itself. Asking a model how sure it is measures its fluency, not its
    // accuracy — so this is computed from what actually happened during the run:
    // whether live data grounded it, how far the tools disagreed, how much came
    // back unevidenced, and whether the adversarial critic broke anything.
    try {
      const flat = deliberate.flatten(json, 200000);
      const dataNeeded = (flat.match(/\[data needed/gi) || []).length;
      const lowConf = (flat.match(/low confidence/gi) || []).length;
      const conf = cognition.confidenceFromSeparation({
        grounded: !!(live.text && live.text.length > 200),
        sourcesReconciled: (live.text.match(/RECONCILED ESTIMATES/g) || []).length,
        lowConfidenceMetrics: lowConf,
        dataNeeded,
        criticVerdict: crit ? crit.verdict : null,
        revised,
        degraded: incomplete
      });
      const drift = cognition.goalDrift(json, spec.instruction(p));
      const cov = cognition.coverage(json, spec.instruction(p));

      const bullets = [
        `Confidence: ${conf.level.toUpperCase()} (${conf.score}) — derived from evidence separation, not from this agent's own assessment of itself.`,
        `Grounding: ${live.text ? 'live connector data was available' : 'no live connector data — reasoning and research only'}${crawl.text ? '; digital assets were scraped for this agent' : ''}.`,
        dataNeeded
          ? `⚠ ${dataNeeded} placeholder(s) still present in this output — the standard is a labelled estimate or an omitted claim, never a blank.`
          : 'Placeholders: none — every figure is either measured or a labelled estimate with its basis stated.',
        crit ? `Adversarial review by ${crit.critic}: verdict "${crit.verdict}"${crit.findings.length ? `, ${crit.findings.length} finding(s)` : ''}${revised ? ' — the draft was revised in response.' : '.'}` : 'Adversarial review: not run for this agent.',
        cov.asked ? `Coverage: ${cov.produced} sections produced against ${cov.asked} requested blocks${cov.thin ? ' — THIN, some requested blocks may be missing or shallow.' : '.'}` : null,
        drift.drifted ? '⚠ Goal drift: this output has little lexical overlap with the task it was given — check it answers the brief.' : null,
        crit && crit.fabricationRisk.length ? `⚠ Flagged as possible fabrication and ${revised ? 'sent back for correction' : 'NOT corrected'}: ${crit.fabricationRisk.slice(0, 3).join(' · ')}` : null
      ].filter(Boolean);

      json.sections.push({ heading: 'Confidence & how it was judged', bullets });
    } catch { /* the deliverable stands with or without this section */ }

    return { data: json, mode: 'live', summary: json.summary || spec.title, usage: llm.readMeter() };
  }

  // Live-only: never emit placeholder output — surface a fixable reason.
  const why = llm.getLastError();
  // Graceful degradation — the full run must never break. The genuine no-key
  // config error already hard-stopped above; every other failure returns a valid,
  // honest, non-fabricated result so the chain completes. ReRun regenerates it.
  return {
    data: {
      summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
      sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return a usable result${why ? ` — ${why}` : ''}. To keep the full run intact it returned nothing rather than anything fabricated — nothing here is invented. ReRun this agent once the cause (usually API credits or a transient network issue) clears; every other agent's output is unaffected.` }]
    },
    mode: 'degraded',
    summary: `${spec.title} — could not complete (degraded).`,
    usage: llm.readMeter()
  };
}

// ---- brief helpers used by agent instructions --------------------------------
const competitorsOf = p => (p.competitors && p.competitors.length
  ? p.competitors
  : ['the category leader', 'the closest challenger', 'the fastest-growing disruptor']);
const compList = p => competitorsOf(p).join(', ');
const audienceOf = p => p.audience && p.audience.trim() ? p.audience.trim() : 'the core category audience';
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the target geography';
const objectiveOf = p => p.objective && p.objective.trim()
  ? p.objective.trim()
  : 'take a leadership position on organic search ranking and grow organic traffic month on month';
const periodOf = p => p.period && p.period.trim() ? p.period.trim() : 'the next 12 months';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';
const urlOf = p => p.url && p.url.trim() ? p.url.trim() : '[brand URL not supplied — resolve it from search and state which domain you audited]';
const scopeOf = p => (p.scope && typeof p.scope === 'object') ? p.scope : {};
// Every search engine in scope, as a flat list for prompts. Defaults to the
// three the process flow mandates.
const enginesOf = p => {
  const s = scopeOf(p);
  return (s.engines && s.engines.length) ? s.engines : ['Google', 'Bing', 'Yahoo'];
};
const pageTypesOf = p => {
  const s = scopeOf(p);
  return (s.page_types && s.page_types.length)
    ? s.page_types
    : ['Home', 'Category', 'Landing / Hub', 'Product', 'Blog', 'Other'];
};
const localOf = p => scopeOf(p).local_focus || geoOf(p);
const cmsOf = p => scopeOf(p).cms || 'WordPress';
const outFmt = p => `.${(p.output_format || 'docx').toLowerCase()}`;

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, scopeBlock, chainDirective, SCHEMA_INSTRUCTION, SEO_STANDARD,
  competitorsOf, compList, audienceOf, geoOf, objectiveOf, periodOf, categoryOf, urlOf,
  scopeOf, enginesOf, pageTypesOf, localOf, cmsOf, outFmt,
  bullets, text, table
};
