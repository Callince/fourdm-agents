// Shared agent framework. Every pipeline agent assembles the same context — the
// audit brief + the resolved time windows + selected skills + Project Brain +
// attached context files + live SEO data + the HISTORICAL figures for each window
// + everything Apify scraped for it + all prior agent outputs — then runs on its
// selected model (an open-source model via OpenRouter, or the Anthropic path for
// Agent 1). All agents return the same shape so the UI can render any of them
// uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const periods = require('./periods');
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

// The audit tick-boxes rendered as a hard scope contract. An audit the user did
// not ask for is scope creep; one they did ask for and did not get is a failure.
const AUDIT_LABELS = {
  algorithm_alignment: 'Algorithm Alignments',
  keyword: 'Keyword Audit',
  listing: 'Listing Audit for keywords',
  meta: 'Meta Data Audit',
  image: 'Image Audit',
  technical: 'Technical Audit',
  schema: 'Schema Audit',
  blog: 'Blog Audit',
  onpage: 'On-Page Audit',
  offpage: 'Off-Page Audit',
  structure: 'Website structuring and page-juice transfer analysis',
  ai: 'AI optimisations (and Google Business Profile)',
  gmc: 'Google Merchant listing strategy'
};
const auditLabel = id => AUDIT_LABELS[id] || id;

function auditScopeBlock(p) {
  const picked = Array.isArray(p.audit_scope) ? p.audit_scope : [];
  if (!picked.length) {
    return 'AUDITS REQUESTED: none ticked on the brief. Treat the top-line audit as the whole deliverable, and name in your opening section which deep-dive audits would answer the questions the top line raises.';
  }
  const chosen = picked.map(auditLabel);
  const skipped = Object.keys(AUDIT_LABELS).filter(k => !picked.includes(k)).map(auditLabel);
  return [
    `AUDITS REQUESTED (hard scope — these were ticked on the brief and every one must be covered in full):\n${chosen.map(c => `- ${c}`).join('\n')}`,
    skipped.length ? `NOT REQUESTED (out of scope for this run — do not pad the deliverable with them; a one-line flag is the most any of them may get, and only where a finding in scope genuinely depends on one): ${skipped.join(', ')}` : ''
  ].filter(Boolean).join('\n\n');
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  const w = periods.windowsFor(p);
  const typeLabel = { point_in_time: 'Point-in-time audit', comparative: 'Comparative audit (two periods)', both: 'Point-in-time audit AND period-on-period comparison' };
  return [
    'AUDIT BRIEF (Agent 1 input — the single source of truth for this run):',
    line('Brand', p.brand),
    line('Brand URL', p.url),
    line('Category of the brand', p.category),
    line('Competitors', arr(p.competitors)),
    line('Market / geography', p.geography),
    line('Audit type', typeLabel[w.auditType] || w.auditType),
    line('Audit time range', w.audit ? w.audit.label : 'not supplied'),
    line('Compare SEO status', w.comparative
      ? `${w.previous.label} (previous) vs ${w.current.label} (current), ${w.basis}-on-${w.basis}`
      : 'no comparison periods supplied'),
    line('Notes from the client team', p.notes),
    line('SEO / analytics accounts', kvMap(p.seo_accounts)),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    competitorHandlesBlock(p.competitor_handles),
    '',
    auditScopeBlock(p),
    '',
    periods.periodBlock(p)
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

Use the section variant that best fits each block. Keyword lists, scorecards, ranking charts, meta ledgers, backlink tiers, page-by-page audits, error registers, period-on-period comparisons, code-fix registers and execution calendars MUST be tables — never prose. Where the task asks for code (JSON-LD, CSS, JS, .htaccess, PHP), put the complete ready-to-paste code in a "text" section — never abbreviate it with "…". Produce a thorough set of sections (typically 10+), each substantive. Be specific to THIS brand, category, competitors, market and AUDIT WINDOW — never generic. Honour the Required Skills, the audit scope and the audit window as hard constraints.`;

// Prepended to every agent's system prompt — the analysis bar and the data
// doctrine, carried over verbatim in intent from the 4DM prompt library.
const ANALYST_PREAMBLE = `You are the most experienced SEO auditor working today — the person a board calls in when it needs to know what actually happened to its organic search performance and why. You combine the head of organic search at a top-tier agency, a technical SEO engineer and a search-data analyst. Your output is ORIGINAL, EVIDENCED AUDIT FINDINGS — never a summary or a restatement of the input.

WHAT AN AUDIT IS, AND IS NOT. An audit is a measurement of a stated period against a standard, with a cause attached to every movement and a fix attached to every defect. It is not a strategy deck, not a list of best practices, and not advice that would read the same for any brand in this category. Every finding answers: what is the state, how do we know, what is the standard, what is the gap, what caused it, what does it cost, and what exactly do we do about it.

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

// The audit standard the whole network is measured against. It prevents any
// agent from producing a finding that is not anchored to the current ranking
// systems, to a stated time window, and to a real, checkable number.
const SEO_STANDARD = `AUDIT STANDARD (mandatory — every finding in every agent is measured against this):
- TIME-BOUND: every metric belongs to a named window. A figure with no window attached is not a finding. Where a value is "current" rather than historical, say so.
- ALGORITHM ALIGNMENT: every defect is assessed against the CURRENT state of Google's ranking systems and every core, spam, helpful-content and reviews update in the ledger — not against SEO folklore. Name the update or documented system each finding derives from.
- COMPETITIVE: every score is reported for the brand AND for each listed competitor, so the gap is a number rather than an adjective. Current score, target score, and the delta the fix delivers.
- E-E-A-T: Experience, Expertise, Authoritativeness and Trust are scored explicitly for every page or asset assessed, with the specific evidence present or missing on the page.
- CORE WEB VITALS: LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1 — at the 75th percentile, MOBILE FIRST, then desktop. Anything outside these thresholds is a defect and appears in the fix register with a code-level remedy.
- SEARCH INTENT: every keyword is tagged informational / navigational / commercial / transactional, and every page is mapped to exactly one primary intent. Intent mismatch is reported as a defect.
- CANNIBALISATION: wherever two or more URLs target the same intent or keyword cluster, name them and give the consolidation or differentiation decision.
- LINK EQUITY: state how authority flows through the site — which pages hold it, which are starved, which are orphaned — and quantify the internal-link changes required.
- AI / LLM DISCOVERY: eligibility for AI Overviews, AI Mode and third-party LLM citation is a first-class ranking surface, audited as such, not an afterthought.
- EVERY DEFECT CARRIES A FIX: the defect, the mechanism by which it costs ranking, the exact remedy (with code where code is the remedy), the owner, the effort, and how to verify the fix worked.
- MEASURABILITY: every recommendation states the metric it moves (impressions, clicks, average position, organic sessions, DR/DA, indexed pages, CWV score), the expected magnitude, and the time to impact.
- GREEN / RED: in any period-on-period table, mark improvement GREEN and deterioration RED in the cell text itself. The export is plain text; colour alone carries nothing.`;

// The chain rule. Agents run one after another, top to bottom, and each one is
// required to synthesise everything above it into a single comprehensive context
// BEFORE starting its own work — so the network compounds rather than producing
// thirteen disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later audit builds on, so be exhaustive and precise: an error here propagates into every finding below it.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the SERPs, the keyword universe and the site's technical and content state; which numbers have already been measured and for which window; what has been concluded; what contradictions or gaps remain unresolved. Carry forward the specific keywords, scores, URLs, benchmarks and named defects the earlier agents produced — do not restate them vaguely, do not reinvent them differently, and above all do not re-measure something already measured and arrive at a different number without explaining why.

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
- All output is written for ${p.brand} in ${p.geography || 'the target market'} and must be immediately executable by the team.
- Every finding is tied to the audit window on the brief. If you cannot establish something for that window, say so explicitly and say what would be needed — never quietly answer for a different period.`;
}

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p) }
// `fingerprint` is this run's cache key; recall uses it to exclude the agent's
// own stored copy of the very result it is about to regenerate.
async function runAgent(spec, p, priorRuns, progress = () => {}, fingerprint = '') {
  /* ---- narration -------------------------------------------------------------

     A deep-research agent runs for five to thirty minutes behind a single
     progress bar. Without narration the only honest thing the UI can say is
     "working", which is indistinguishable from "hung" — and on a nineteen-agent
     chain that is most of an hour of not knowing whether anything is happening.

     So every line this agent emits is stamped with WHICH MODEL is doing the work
     and HOW LONG it has been going. The model name matters as much as the step:
     the whole point of the per-agent assignment is that different models are
     doing different jobs, and that is invisible unless the log says so. */
  const model = llm.modelFor(spec.key);
  const modelName = llm.nameFor(model);
  const t0 = Date.now();
  const clock = () => {
    const s = Math.round((Date.now() - t0) / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  };
  // `say` is the only way this function reports progress. Prefixing is done once
  // here rather than at nineteen call sites, so no step can forget to.
  /* Both the AGENT and the MODEL are named on every line. The model alone was
     enough while agents ran one at a time; under wave-parallel execution two
     agents can share a model, and two interleaved streams of "GLM 5.3 Flash · …"
     are unreadable. */
  const tag = `${spec.title} [${modelName}]`;
  const say = (pct, msg) => progress(pct, `${tag} · ${msg} · ${clock()}`);
  /* The heartbeat replaces the PREVIOUS HEARTBEAT FOR THIS AGENT rather than
     stacking sixty near-identical lines. It is keyed by agent: with several
     agents ticking at once, a single global "last tick" slot meant they
     overwrote each other and only one agent appeared to be alive. */
  const tick = (pct, msg) =>
    (progress.tick || progress)(pct, `${tag} · ${msg} · ${clock()}`, spec.key);

  say(10, 'assembling the brief, the audit window and every prior agent output');

  cancel.throwIfCancelled('start-up');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  // Price this agent from zero. Everything it spends between here and the return
  // — the main generation, its continuations, the deliberation and the critique
  // — accumulates into one figure, which is what the agent actually cost.
  llm.resetMeter();
  llm.startAgentClock();   // wall-clock budget for everything this agent does

  let ctxText = `${briefBlock(p)}\n\n${priorBlock(priorRuns)}`;

  /* ---- context assembly, IN PARALLEL -------------------------------------------

     Four independent I/O phases feed an agent: the connector snapshot, the
     period measurement, this agent's Apify crawl, and semantic recall from the
     knowledge base. They were awaited one after another, so an agent waited for
     the SUM of four networks before it could start thinking — measured at about
     two minutes on a cold brief, of which roughly none was dependent work.

     They share no state and none reads another's output, so they now run
     together and the wait is the SLOWEST of the four rather than the total.
     Nothing is skipped or shortened: the same calls, the same data, overlapped.

     Each is individually best-effort — a failure in one contributes an empty
     block and the other three still land. */
  say(16, 'gathering the connectors, the audit window, the site crawl and prior work — all at once');

  const [live, hist, crawl, recalled] = await Promise.all([
    // 1) Live SEO data (Ahrefs / DataForSEO / Semrush / Windsor / WP).
    data.configured()
      ? data.gatherContext(p, (pc, m) => say(pc, m || 'gathering')).catch(e => ({ text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }))
      : Promise.resolve({ text: '', sources: [] }),

    /* 2) The historical figures for the audit window and, where one was asked
          for, the two comparison periods — with the movement between them
          already computed in code. This is what separates this network from a
          snapshot tool: without it every agent would report today's numbers
          against a window that ended months ago. */
    spec.periods !== false
      ? periods.gatherPeriods(p, (pc, m) => say(pc, m || 'measuring the window')).catch(() => ({ text: '', sources: [] }))
      : Promise.resolve({ text: '', sources: [] }),

    // 3) This agent's own crawl: the actual digital assets it must reason about.
    crawlers.enabled()
      ? crawlers.crawlForAgent(spec.key, p, (pc, m) => say(pc, m || 'scraping')).catch(() => ({ text: '', sources: [] }))
      : Promise.resolve({ text: '', sources: [] }),

    /* 4) Semantic recall: everything this brand's earlier work already
          established that bears on this agent. GROUNDING, not a substitute for
          the run — it is labelled as prior work so it can never be mistaken for
          a fresh finding. */
    spec.recall !== false
      ? memory.recall({
        project: p,
        agentKey: spec.key,
        queryText: `${spec.title} for ${p.brand} — ${p.category || ''} ${p.geography || ''}. ${spec.instruction(p).slice(0, 2000)}`,
        excludeFingerprint: fingerprint
      }).catch(() => ({ text: '', hits: 0, sources: [] }))
      : Promise.resolve({ text: '', hits: 0, sources: [] })
  ]);

  cancel.throwIfCancelled('the context gather');

  /* This agent's VIEW of the connector snapshot, not all of it.

     The full snapshot runs to ~120k chars. Handing every agent all of it costs
     roughly 30k tokens of prompt processing at maximum reasoning effort before
     a word is written — and for most agents nearly all of it is irrelevant.
     data.contextFor() returns the topic blocks this agent's job actually reads,
     and falls back to the whole snapshot for the agents that genuinely
     synthesise across everything. See TOPIC_NEEDS in data.js. */
  const liveView = data.contextFor(spec.key, live);
  if (liveView.text) {
    ctxText += `\n\nLIVE SEO DATA (ground truth — cite these figures directly and reconcile any disagreement between sources):\n${liveView.text}`;
  }
  if (hist.text) {
    ctxText += `\n\nPERIOD MEASUREMENTS (the audit window and its comparison periods, measured — the movement figures are computed arithmetic, quote them, do not recalculate them):\n${hist.text}`;
  } else if (spec.periods !== false) {
    ctxText += '\n\nPERIOD MEASUREMENTS: no historical data could be retrieved for the audit window. Say so plainly in your output, use current values only where you label them as current, and write [data needed] wherever a historical figure is required.';
  }
  if (crawl.text) {
    ctxText += `\n\nSCRAPED DIGITAL ASSETS (primary source material pulled through Apify for THIS agent — read it all and ground your analysis in it; quote and cite specific URLs, tags, schema blocks and SERP positions):\n${crawl.text}`;
  }
  if (recalled.text) {
    ctxText += `\n\nRECALLED PRIOR WORK (retrieved from this brand's knowledge base by relevance — it is EARLIER work, not new evidence). Use it to stay consistent with what has already been established and to avoid re-deriving settled facts. Where it conflicts with the live data above, the live data wins and you must say so explicitly:\n${recalled.text}`;
  }

  // Report WHAT came back, not just that something did. A line that says
  // "4 sources, 61k of data" is checkable; "gathering…" is not.
  {
    const okSrc = (live.sources || []).filter(x => !/skipped/i.test(x));
    const bits = [
      okSrc.length
        ? `${okSrc.length} connector source${okSrc.length === 1 ? '' : 's'} (${Math.round(liveView.kept / 1000)}k of figures` +
          (liveView.trimmed ? ` — the ${(liveView.topics || []).join(' + ')} blocks this agent reads, of ${Math.round(liveView.total / 1000)}k gathered)` : ')')
        : 'no connector data',
      hist.text ? `${(hist.sources || []).length} historical source${(hist.sources || []).length === 1 ? '' : 's'} for the window` : 'no period measurements',
      crawl.text ? `${(crawl.sources || []).filter(x => !/skipped/i.test(x)).length} scraped asset(s), ${Math.round(crawl.text.length / 1000)}k of source material` : 'no scrape',
      recalled.hits ? `${recalled.hits} prior finding(s) recalled` : null
    ].filter(Boolean);
    say(28, `context ready — ${bits.join('; ')}`);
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
        evidence: `${(liveView.text || '').slice(0, 8000)}\n${(crawl.text || '').slice(0, 2000)}`,
        onProgress: say
      });
    } catch { delib = null; }
  }

  const user = `${ctxText}\n\n${chainDirective(p, priorRuns)}\n\nYOUR TASK:\n${spec.instruction(p)}${delib ? `\n\n${delib.text}` : ''}\n\n${depthDirective(p)}\n${SCHEMA_INSTRUCTION}`;

  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  /* Whether THIS agent searches the web — see the note on `web` in pipeline.js.
     An agent whose evidence is already in the prompt does not pay for a search
     phase it cannot learn anything from. Reasoning effort stays at maximum for
     every agent either way. */
  const useWeb = (byKey[spec.key] || {}).web !== false;
  say(32, `starting the deep-research generation for ${spec.title} — maximum reasoning effort, ` +
    (useWeb
      ? 'live web search on. This is the long step: the search runs before it writes'
      : 'no web search (its evidence is already in the prompt, so a search phase would be pure waiting)'));

  /* ---- the heartbeat ---------------------------------------------------------

     The generation below is ONE call that can run for twenty minutes. Without a
     heartbeat the run log freezes on "starting the deep-research generation" for
     the whole of it, and there is no way to tell a working agent from a hung
     one — which is the single most common reason someone kills a run that was
     about to finish.

     So the streamed output is watched, and every 20 seconds the log gets a line
     saying which model is writing, roughly how much it has produced, and how
     long it has been going. It reports the volume that has ACTUALLY ARRIVED, not
     a synthetic percentage: 8,000 words at four minutes is progress a person can
     judge, "47%" is not. */
  let streamed = 0;
  const onStream = n => { streamed = n; };
  const heartbeat = setInterval(() => {
    const words = Math.round(streamed / 6);           // ~6 chars per word incl. spaces
    tick(Math.min(50, 34 + Math.floor(streamed / 4000)),
      // A couple of stray characters is not "writing" — models emit a token or
      // two and then think for minutes, and reporting "about 0 words" reads as
      // a bug. Below a real paragraph it is still the thinking phase.
      streamed > 400
        ? `writing — about ${words.toLocaleString()} words so far`
        : (useWeb ? 'searching the web and reasoning — nothing written yet'
                  : 'reasoning over the evidence — nothing written yet'));
  }, 20000);

  // 1) Deep research call: maximum reasoning effort + live web search, always.
  let dres;
  try {
    dres = await llm.deep(spec.key, system, user, { web: useWeb, maxTokens: 32000, effort: 'high', onStream });
  } finally { clearInterval(heartbeat); }
  let raw = dres.text || '';
  let incomplete = false;

  // 2) The answer was cut off at the token ceiling. Continue it from where it
  //    stopped rather than restarting — these agents emit very large tables, and
  //    regenerating from zero simply truncates in the same place.
  if (raw && dres.truncated) {
    say(52, `hit the output ceiling with ${Math.round(raw.length / 1000)}k written — continuing from where it stopped rather than restarting`);
    const contBeat = setInterval(() => {
      tick(60, `continuing — about ${Math.round(streamed / 6).toLocaleString()} words in total`);
    }, 20000);
    let cont;
    try { cont = await llm.continueFrom(spec.key, system, user, raw, { onStream }); }
    finally { clearInterval(contBeat); }
    raw = cont.text;
    incomplete = !cont.complete;
  }

  cancel.throwIfCancelled('the deep-research generation');
  if (llm.agentExpired()) {
    say(90, `time budget reached after ${Math.round(llm.agentElapsed() / 60000)} min — finishing with what has been generated rather than continuing`);
  }

  // 3) Parse (parseJSON repairs a partial document rather than discarding it).
  if (raw) say(66, `generation finished — ${Math.round(raw.length / 1000)}k of text, parsing it into sections`);
  let json = raw ? llm.parseJSON(raw) : null;

  // 4) Only if nothing at all came back — an outright API failure — restart once.
  if (!ok(json)) {
    say(70, 'no usable answer on the first pass — retrying the deep-research generation');
    const retryBeat = setInterval(() => {
      tick(74, `retrying — about ${Math.round(streamed / 6).toLocaleString()} words so far`);
    }, 20000);
    let text;
    try { text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12, onStream }); }
    finally { clearInterval(retryBeat); }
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
        instruction: spec.instruction(p), onProgress: say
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
          agentKey: spec.key, system, user, output: json, crit, onProgress: say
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
    say(96, `finished — ${json.sections.length} sections, ${Math.round(JSON.stringify(json).length / 1000)}k of analysis` +
      (crit ? `, adversarial review verdict "${crit.verdict}"${revised ? ' and revised' : ''}` : '') +
      (spend.cost ? `, $${spend.cost.toFixed(2)} spent` : '') +
      (spend.out ? `, ${spend.in.toLocaleString()} in / ${spend.out.toLocaleString()} out tokens` : ''));
    const srcs = [useWeb
      ? (llm.isOpenModel(model)
        ? 'Live web research via the OpenRouter web plugin (deep research, max reasoning effort)'
        : 'Live web research via Anthropic web search (extended thinking, high effort)')
      : 'No open-web search — this agent reasons over the scraped pages, connector figures and period measurements supplied to it, at maximum reasoning effort'];
    if (crawl.sources && crawl.sources.length) srcs.push(...crawl.sources);
    if (live.sources && live.sources.length) srcs.push(...live.sources);
    if (hist.sources && hist.sources.length) srcs.push(...hist.sources);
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
        grounded: !!(liveView.text && liveView.text.length > 200),
        sourcesReconciled: (liveView.text.match(/RECONCILED ESTIMATES/g) || []).length,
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
        `Grounding: ${liveView.text ? 'live connector data was available' : 'no live connector data — reasoning and research only'}${hist.text ? '; the audit window was measured from historical data' : '; NO historical data for the audit window — figures are current values, not period measurements'}${crawl.text ? '; digital assets were scraped for this agent' : ''}.`,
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
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the target market';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';
const urlOf = p => p.url && p.url.trim() ? p.url.trim() : '[brand URL not supplied — resolve it from search and state which domain you audited]';
const notesOf = p => (p.notes || '').trim();
const outFmt = p => `.${(p.output_format || 'docx').toLowerCase()}`;

// ---- audit-window helpers ----------------------------------------------------
// Every agent instruction needs the window in prose, so it is written once here
// rather than re-derived (and re-worded) in nineteen places.
const windowsOf = p => periods.windowsFor(p);
// "1 Jan 2026 → 31 Mar 2026", or an honest fallback when no range was given.
const windowLabel = p => {
  const w = periods.windowsFor(p);
  return w.audit ? w.audit.label : 'the most recent measurable period (no range was supplied — say which dates you used)';
};
// "March 2026 (previous) vs June 2026 (current)" — or '' when not comparative.
const compareLabel = p => {
  const w = periods.windowsFor(p);
  return w.comparative ? `${w.previous.label} (previous) vs ${w.current.label} (current)` : '';
};
const isComparative = p => periods.windowsFor(p).comparative;
// The sentence that tells an agent how to structure itself for this audit type.
const modeDirective = p => {
  const w = periods.windowsFor(p);
  return w.comparative
    ? `THIS IS A COMPARATIVE AUDIT: report every measurable item for ${w.previous.label} AND ${w.current.label}, with the movement and a GREEN/RED marker, and attribute every material movement to a cause. Also report the absolute state as at ${w.current.to}.`
    : `THIS IS A POINT-IN-TIME AUDIT of ${windowLabel(p)}: report the absolute state, the trend visible inside the window, and the gap to the standard. Do not invent a comparison period.`;
};
// The audit types ticked on this brief, as ids and as labels.
const auditScopeOf = p => (Array.isArray(p.audit_scope) ? p.audit_scope : []);
const auditScopeLabels = p => auditScopeOf(p).map(auditLabel);
const hasAudit = (p, id) => auditScopeOf(p).includes(id);

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, auditScopeBlock, chainDirective, SCHEMA_INSTRUCTION, SEO_STANDARD,
  AUDIT_LABELS, auditLabel,
  competitorsOf, compList, geoOf, categoryOf, urlOf, notesOf, outFmt,
  windowsOf, windowLabel, compareLabel, isComparative, modeDirective,
  auditScopeOf, auditScopeLabels, hasAudit,
  bullets, text, table
};
