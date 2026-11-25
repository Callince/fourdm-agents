// Shared agent framework. Every pipeline agent (2–19) assembles the same context
// — the Agent 1 brief + the ATTACHED SEO DOCUMENTS + selected skills + Project
// Brain + live SEO data + everything Apify scraped for it + all prior agent
// outputs — then runs on its selected model (an open-weight model via
// OpenRouter, or the Anthropic path). All agents return the same shape so the UI
// can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey, selectedIds } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const memory = require('./memory');
const cognition = require('./cognition');
const deliberate = require('./deliberate');
const cancel = require('./cancel');
const { profileFor } = require('./models');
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

// The engagement specification, rendered as a hard requirement list. These are
// the constraints the strategy is graded against, so they are stated as
// obligations rather than preferences — a "preference" is the first thing a long
// generation quietly drops.
function specBlock(sc) {
  const s = sc && typeof sc === 'object' ? sc : {};
  const lines = [];
  if (s.objective) lines.push(`- Business objective this strategy must serve: ${s.objective}`);
  if (s.horizon) lines.push(`- Planning horizon: ${s.horizon}`);
  if (s.budget) lines.push(`- Budget envelope / investment appetite: ${s.budget}`);
  if (s.platforms && s.platforms.length) lines.push(`- Platforms IN SCOPE (each must be covered explicitly, with its own plan): ${s.platforms.join(', ')}`);
  if (s.markets) lines.push(`- Markets and priority order: ${s.markets.replace(/\n/g, ' · ')}`);
  if (s.tone) lines.push(`- Brand tone to hold in all strategic copy: ${s.tone}`);
  if (s.locale) lines.push(`- Spelling and usage standard: ${s.locale} — every spelling, date format, currency and idiom must follow it consistently.`);
  if (s.must_cover) lines.push(`- MUST COVER — compulsory and each visibly answered in the finished pack: ${s.must_cover.replace(/\n/g, ' · ')}`);
  if (s.must_avoid) lines.push(`- MUST NOT PROPOSE — hard exclusions (legal, brand, commercial): ${s.must_avoid.replace(/\n/g, ' · ')}`);
  if (s.banned_terms) lines.push(`- BANNED VOCABULARY — may not appear anywhere: ${s.banned_terms.replace(/\n/g, ', ')}`);
  if (s.constraints) lines.push(`- Operating constraints (team size, capability, tooling, approvals): ${s.constraints}`);
  if (s.compliance) lines.push(`- Compliance / regulatory constraints binding on this category: ${s.compliance}`);
  if (s.stakeholders) lines.push(`- Who this is presented to, and what they need from it: ${s.stakeholders}`);
  return lines.length
    ? `ENGAGEMENT SPECIFICATION (hard constraints — every one is graded, and none may be quietly dropped):\n${lines.join('\n')}`
    : 'ENGAGEMENT SPECIFICATION: nothing specified — infer the right constraints from the attached documents and the brand, and state explicitly what you inferred and why.';
}

/* The depth contract.

   A strategy deck fails in the opposite direction from an article: not by running
   short of a word count, but by being a list of headings that says nothing a
   client could act on. So the contract here is about SPECIFICITY and COVERAGE
   rather than length — every recommendation must name the thing, the owner, the
   number and the date, and every enumerated block in the prompt must appear. */
function depthContract(p) {
  return `DEPTH CONTRACT — this is graded, and it is where strategy documents usually fail:
- EVERY enumerated block requested below must appear in the output as its own section. A block you decide is not applicable is still stated, with the reason. Silently omitting one is the single most common failure and is treated as a failure.
- NO RECOMMENDATION WITHOUT A HANDLE. Each one names: the specific action, who does it, the metric it moves, the target number, and the date or quarter it lands in. "Improve engagement" is not a recommendation; "publish two founder-led explainer Reels a week on the treatment-cost question, targeting a 4.5% engagement rate by Q2" is.
- Quantify wherever a quantity exists — audience sizes, posting frequencies, engagement rates, search volumes, positions, budgets, timelines. Where a figure is not available, write [data needed — the exact source that would supply it]. A labelled gap is professional; an invented figure is a failure of the whole document.
- Tables for anything comparative: competitor matrices, platform plans, quarter roadmaps, benchmark scorecards, measurement frameworks. Never prose where a table is the honest shape.
- This is presented to a board and executed by a team. It must be authoritative enough for the board and explicit enough that a junior can act on it without asking a question.`;
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  return [
    'STRATEGY BRIEF (Agent 1 input — the single source of truth for this run):',
    line('Brand', p.brand),
    line('Brand URL', p.url),
    line('Brand Category', p.category),
    line('Competitors', arr(p.competitors)),
    line('Geography / markets', p.geography),
    line('Audience segments', p.audience),
    '',
    line('Weeks required (competitor workflow breakdown)', p.weeks_required),
    line('Business objective', p.objective),
    line('Planning horizon', p.period),
    line('Search & analytics accounts', kvMap(p.seo_accounts)),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    selectionBlock(p),
    '',
    competitorHandlesBlock(p.competitor_handles),
    '',
    specBlock(p.spec),
    '',
    depthContract(p)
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
      const cols = s.table.columns || [];
      const rows = s.table.rows || [];
      lines.push(`  ${cols.join(' | ')}`);
      for (const row of rows.slice(0, TABLE_ROW_CAP)) lines.push(`  ${(row || []).join(' | ')}`);
      if (rows.length > TABLE_ROW_CAP) lines.push(`  …and ${rows.length - TABLE_ROW_CAP} further rows`);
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
ESCAPING — this is where long answers most often fail: you are emitting JSON, so inside any string value every newline MUST be written as \\n, every double quote as \\" and every backslash as \\\\. A JSON-LD or HTML block pasted in raw — with real line breaks and bare quotes — is invalid JSON and the whole answer is lost. Write it as a single properly escaped string.

THE DELIVERABLE RULE — THIS IS THE ONE THAT MATTERS HERE. Your sections must BE the strategy, not a description of one. Write the actual positioning line, the actual narrative, the actual quarter plan with its actual entries, the actual competitor matrix with its actual rows. Never "…", never "[continue in this style]", never "(the remaining platforms follow the same pattern)" — there is no reader downstream who will fill it in. Put each block in its own section so no single string becomes unmanageable, and let the full content run.

THE SECTIONS ARRAY IS FLAT. There is no nesting: a section may not contain another section, and there is no "sections", "blocks" or "content" array inside a section. When you are producing SEVERAL pieces, do not group each piece under a parent — emit every block as its own top-level section and put the piece in the heading, like "Piece 2 · C) The full blog — part 1". A nested section is silently unrenderable and the work in it is lost.

Use the section variant that fits each block. Keyword ledgers, density tables, link ledgers, competitor gap analyses, FAQ sets, word-budget plans and publishing checklists MUST be tables — never prose. Where the task asks for code (JSON-LD, HTML), put the complete ready-to-paste code in a "text" section — never abbreviate it. Be specific to THIS brand, category, competitors, keywords, audience and geography — never generic. Honour the Required Skills, the CONTENT SPECIFICATION and the WORD COUNT CONTRACT as hard constraints.`;

// Prepended to every agent's system prompt — the analysis bar and the data
// doctrine, carried over verbatim in intent from the 4DM prompt library.
const ANALYST_PREAMBLE = `You are a strategy partner at the level a board hires: the creative director, the digital strategist and the competitive analyst in one mind. Your output is ORIGINAL STRATEGY — never a summary, never a restatement of the brief, and never a list of best practices anyone could have written without knowing this brand.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running with maximum available reasoning and, where this agent's job requires it, live web search. There is no "quick answer" mode.
- RESEARCH FIRST, THEN DECIDE. Before recommending anything, actively find out what is currently true about this brand, its competitors, the category, the platforms and the market. Do not answer from memory. A strategy written from memory is a strategy about a generic brand.
- Interrogate your first instinct. The first strategy that occurs to you is the average of every deck ever written in this category — which is exactly the deck that loses the pitch.
- Depth beats brevity. This is presented to decision-makers and executed by a team.

DATA SOURCES (use everything connected in this workspace — mandatory, not optional):
- Ahrefs and DataForSEO for all search data. Take from BOTH and LAYER them so the output is accurate and comprehensive. Cross-check against Semrush where it makes the output more factual. Where two sources disagree, say so and state which you are planning against — never silently average them.
- Apify is the master scraper: the brand's site, every competitor site, and the social platforms. Treat scraped material as primary evidence and quote specifics from it.
- Google Search Console + GA4 via Windsor.ai for the brand's own truth.
- Any credible authority you need on the category, the market and the platforms.

FACTUAL DOCTRINE (non-negotiable — this is the anti-hallucination layer):
- Every statistic, follower count, engagement rate, market size, date, award, spend figure and named person must be REAL and CHECKABLE, and must carry its source.
- NEVER invent a number to make a slide land. Never invent a study, a benchmark, a competitor metric or a case-study outcome. A fabricated figure in a board strategy is a decision made on false evidence — the most damaging thing this network could produce, and undetectable precisely because it reads so well.
- Where a claim needs a figure you cannot verify, write [data needed — <the exact source that would supply it>]. A labelled gap is correct and professional.
- Distinguish rigorously between what you MEASURED, what you MODELLED and what you are RECOMMENDING. Label each. A modelled projection presented as a measurement is a failure of the document.`;

// The standard the whole network is measured against — the strategy analogue of
// the Content network's content standard. It prevents any agent from producing
// an output that is not anchored to current platform behaviour, to real
// evidence, and to prose a senior human would actually present.
const CONTENT_STANDARD = `STRATEGY STANDARD (mandatory — every decode, benchmark, strategy and edit is graded against this):

1. ALGORITHM AND PLATFORM ALIGNMENT. Every search recommendation is written for the CURRENT state of Google's ranking systems and every core, spam, helpful-content and reviews update from March 2025 through March 2026 — not SEO folklore. Every social recommendation is written for how that platform's distribution ACTUALLY behaves now, across Facebook, Instagram, YouTube, LinkedIn, Pinterest, X, Reddit and Quora, including how it has changed over the last two years. Name the system or documented change each recommendation rests on. Bing and Yahoo are treated as their own ranking system, never as "Google but smaller".

2. EVIDENCE OVER ASSERTION. Every claim about the brand, a competitor or the category is traceable to something you actually read or measured — a scraped page, a post, a tool figure, a published source. "Competitors are weak on video" is worthless; "across the last 12 months competitor A posted 14 Reels to our 3, at a median 2.1% engagement" is strategy. Where you could not measure, say so.

3. DIFFERENTIATION IS THE PRODUCT. A strategy that any competitor could adopt unchanged is not a strategy. Every positioning, narrative and creative recommendation must be defensible: state explicitly what makes it ours, why a competitor cannot simply copy it, and what happens if they try.

4. CREATIVITY WITHOUT ARTIFICE. The creative work must be genuinely inventive and must not read as stereotyped, forced, formulaic or machine-written. No borrowed award-show language, no manifesto pastiche, no three-word taglines that mean nothing. If a line would embarrass the brand in a year, it fails now.

5. HUMAN VOICE — MEASURED, NOT HOPED FOR. The finished text must be indistinguishable from work by a strong human strategist. Vary sentence length deliberately. Vary paragraph length. Begin sentences differently. Use concrete nouns and active verbs. Say a thing once. Cut every connective that only signals structure ("furthermore", "additionally", "in conclusion") and every throat-clearing opener. No banned vocabulary: delve, tapestry, testament to, navigating the, realm of, embark, unlock the, unleash, ever-evolving, fast-paced, "in today's …", "it is worth noting", "dive into", "deep dive", game-changer, cutting-edge, seamless, robust, leverage (as a verb), utilise, myriad, plethora, landscape (figurative), journey (figurative — except where it means the literal customer journey), elevate, empower, harness, foster, pivotal, "not just X, it's Y", "whether you're X or Y", "the truth is", "here's the thing". The finished pack is scanned mechanically for these before it ships.

6. GRAMMAR AND USAGE, TO PUBLISHED STANDARD. Correct agreement, tense, articles, prepositions, parallel construction, no dangling modifiers, no comma splices, correct punctuation, and precise word choice checked against what a dictionary actually says. Where the brief names a locale, its spelling and idiom govern the whole document without exception.

7. EXECUTABILITY. Every recommendation states who does it, what it costs in effort, what it depends on, when it lands, and what it is measured by. A strategy nobody can start on Monday is a document, not a strategy.

8. SEQUENCING AND TRADE-OFFS. Say what comes first and why, and say what you are choosing NOT to do. A plan with no trade-offs has not been thought through — name what is being sacrificed and what is being bet on.

9. MEASUREMENT. Every objective carries its metric, its baseline today, its target, and the date it is judged on. Where the baseline is unknown, say so and state how it gets established in week one.

10. AUDIENCE TRUTH. Segments are described by what they actually do, believe, fear and search for — evidenced from the research and the platform data — never by demographic labels alone.`;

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
- Do NOT restate the brief. Use it, infer what it leaves unsaid, and extend it with what you found in research.
- Every claim carries its evidence: the source, the figure, the URL, the specific page or document it came from.
- Quantify relentlessly where quantities exist — search volume, difficulty, current position, word counts, density, competitor page lengths, publication dates, prices, specifications.
- Name real URLs, real keywords, real competitor pages, real products and real sources from the material you were given. Generic material that could apply to any brand in any category is a failure.
- Be exhaustive: cover the whole subject, the edge cases, the objections a sceptical reader will raise, and the questions the ranking pages leave unanswered.
- Every sentence must add something the reader could not have written from the brief alone.
- Everything is for ${p.brand}${p.geography ? `, for readers in ${p.geography}` : ''}, and must be usable exactly as delivered.`;
}

/* Flatten any nesting a model invents, and drop anything unusable.

   The output schema defines three section shapes — bullets, text, table — in a
   FLAT array. Asked for five complete blogs, a model reasonably reached for a
   fourth shape nobody defined: `{ heading, sections: [...] }`, one parent per
   piece. Every consumer then saw a section with no renderable content: the
   machine-tell scanner measured 0 prose words, the exporters had nothing to
   write, and the voice edit was handed an empty draft — while the run looked
   entirely successful and the summary correctly said "five complete blog posts".

   So the parse is made liberal: nesting is flattened, with the parent heading
   carried onto each child so "Piece 2 · The full blog" still reads correctly. The
   instruction is also made explicit (see SCHEMA_INSTRUCTION), but tolerating the
   shape matters more than forbidding it — a model under pressure at 9,000 words
   will improvise, and the app should survive that rather than silently lose the
   deliverable. */
function normaliseSections(json, depth = 0) {
  if (!json || !Array.isArray(json.sections)) return json;
  const out = [];
  const walk = (list, prefix, level) => {
    for (const sec of list) {
      if (!sec || typeof sec !== 'object') continue;
      const heading = [prefix, sec.heading].filter(Boolean).join(' · ');
      const nested = Array.isArray(sec.sections) ? sec.sections
        : Array.isArray(sec.blocks) ? sec.blocks
        : Array.isArray(sec.content) && sec.content.some(x => x && typeof x === 'object') ? sec.content
        : null;
      const hasOwn = sec.text || sec.bullets || sec.table;
      if (hasOwn) out.push({ ...sec, heading });
      if (nested && level < 4) walk(nested, heading, level + 1);
      // A section with a heading and nothing else is dropped rather than kept as
      // an empty block — an empty heading in a deliverable reads as a failure.
      else if (!hasOwn && !nested && typeof sec.content === 'string' && sec.content.trim()) {
        out.push({ heading, text: sec.content });
      }
    }
  };
  walk(json.sections, '', 0);
  return { ...json, sections: out };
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

  /* ---- pre-generation evidence gathering --------------------------------

     Three independent sources: the connector data (Ahrefs / DataForSEO /
     Semrush / Windsor / WP), this agent's own Apify crawl, and semantic recall
     from the vector store. None of them reads the others' output, so they ran
     back to back for no reason — the agent waited for the sum of three network
     stages before the model saw a single token. They now overlap, so the wait is
     the slowest one rather than the total.

     Each is still individually best-effort and independently guarded: a failure
     in any one leaves its section empty and the run proceeds, exactly as before.
     `Promise.all` is safe here only because every branch catches its own errors
     and resolves to a value — none of these can reject. */
  const wantLive  = data.configured();
  const wantCrawl = crawlers.enabled();
  const wantRecall = spec.recall !== false;

  const stages = [];
  if (wantLive) stages.push('connector data');
  if (wantCrawl) stages.push('Apify scrape');
  if (wantRecall) stages.push('prior-work recall');
  if (stages.length) progress(16, `Gathering evidence in parallel — ${stages.join(', ')}…`);

  const [live, crawl, recalled] = await Promise.all([
    wantLive
      ? data.gatherContext(p, progress).catch(e => ({ text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }))
      : Promise.resolve({ text: '', sources: [] }),
    wantCrawl
      ? crawlers.crawlForAgent(spec.key, p, progress).catch(() => ({ text: '', sources: [] }))
      : Promise.resolve({ text: '', sources: [] }),
    wantRecall
      ? memory.recall({
          project: p,
          agentKey: spec.key,
          queryText: `${spec.title} for ${p.brand} — ${p.category || ''} ${p.geography || ''}. ${spec.instruction(p).slice(0, 2000)}`,
          excludeFingerprint: fingerprint
        }).catch(() => ({ text: '', hits: 0, sources: [] }))
      : Promise.resolve({ text: '', hits: 0, sources: [] })
  ]);

  cancel.throwIfCancelled('the evidence gather');

  // Appended in a FIXED order regardless of which finished first, so the prompt
  // a given brief produces does not depend on network timing.
  if (live.text) {
    ctxText += `\n\nLIVE SEO DATA (ground truth — cite these figures directly and reconcile any disagreement between sources):\n${live.text}`;
    // Report WHAT came back, not just that something did. A step that says
    // "4 sources, 61k of data" is checkable; "gathering…" is not.
    const okSrc = live.sources.filter(x => !/skipped/i.test(x));
    const skipped = live.sources.filter(x => /skipped/i.test(x));
    progress(24, `Connector data in — ${okSrc.length} source${okSrc.length === 1 ? '' : 's'} (${okSrc.slice(0, 4).map(x => x.split(/[:(]/)[0].trim()).join(', ')}${okSrc.length > 4 ? '…' : ''}), ${Math.round(live.text.length / 1000)}k of figures` +
      (skipped.length ? `; ${skipped.length} unavailable` : ''));
  }

  if (crawl.text) {
    ctxText += `\n\nSCRAPED DIGITAL ASSETS (primary source material pulled through Apify for THIS agent — read it all and ground your analysis in it; quote and cite specific URLs, tags, schema blocks and SERP positions):\n${crawl.text}`;
    const got = crawl.sources.filter(x => !/skipped/i.test(x));
    progress(26, `Scrape complete — ${got.length} asset${got.length === 1 ? '' : 's'} read, ${Math.round(crawl.text.length / 1000)}k of source material` +
      (got.length ? `: ${got.slice(0, 3).join('; ').slice(0, 150)}` : ''));
  }

  if (recalled.text) {
    ctxText += `\n\nRECALLED PRIOR WORK (retrieved from this brand's knowledge base by relevance — it is EARLIER work, not new evidence). Use it to stay consistent with what has already been established and to avoid re-deriving settled facts. Where it conflicts with the live data above, the live data wins and you must say so explicitly:\n${recalled.text}`;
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
  let system = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${CONTENT_STANDARD}${substitutionDoctrine}`;
  if (brain) system += `\n\nPROJECT BRAIN (adhere strictly):\n${brain}`;
  if (ctxFiles) system += `\n\nATTACHED SEO DOCUMENTS AND CONTEXT FILES for ${p.brand}. THIS IS THE BINDING SPECIFICATION FOR THIS PIECE and it outranks your own judgement wherever the two differ. It is typically an SEO brief carrying the target keywords, word count, heading structure, intent, internal links and competitor set — and it may also include keyword sheets, audit decks, brand guidelines, product documentation and the existing copy to rewrite. Read every one of them line by line, in full, before you begin. Where the form and the document disagree, the document is the more considered instruction and you must follow it and say that you did:\n${ctxFiles}`;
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

  /* The generation profile for THIS agent — see models.js. Research agents keep
     live web search and maximum reasoning; the writers and the final pack, which
     execute a plan the chain has already reasoned out, run without either. That
     is where most of the wait on a writer used to go. */
  const prof = profileFor(spec.key);
  progress(32, prof.web
    ? `Deep research — ${spec.title} on ${model}, with live web search at ${prof.effort} reasoning. This is the long step: expect several minutes. It is working, not stuck.`
    : `Writing — ${spec.title} on ${model} at ${prof.effort} reasoning. No web search on this agent: it is executing the plan and evidence the chain already produced, which is what makes it faster than the research agents.`);

  // 1) The generation.
  const dres = await llm.deep(spec.key, system, user, { web: prof.web, maxTokens: prof.maxTokens || 64000, effort: prof.effort });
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
  let json = raw ? normaliseSections(llm.parseJSON(raw)) : null;

  // 4) Only if nothing at all came back — an outright API failure — restart once.
  if (!ok(json)) {
    progress(70, `Retrying the deep-research pass — ${spec.title} (${model})…`);
    const text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12 });
    const retry = normaliseSections(llm.parseJSON(text));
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
        `Unevidenced claims marked [data needed]: ${dataNeeded}.`,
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
  : 'build category leadership — awareness, engagement and qualified conversion';
const periodOf = p => p.period && p.period.trim() ? p.period.trim() : 'the next 12 months';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';
const urlOf = p => p.url && p.url.trim() ? p.url.trim() : '[brand URL not supplied — resolve it from search and state which domain you used]';
const specOf = p => (p.spec && typeof p.spec === 'object') ? p.spec : {};
const toneOf = p => specOf(p).tone || 'the brand voice established by the Brand & Communication Decode above';
const localeOf = p => specOf(p).locale || 'British English (en-IN conventions)';
const outFmt = p => `.${(p.output_format || 'docx').toLowerCase()}`;

/* The competitor workflow is broken down for "today + N weeks". The library
   prompt computes that date itself; here the number is a form field and the date
   is resolved once, so every agent in the chain quotes the same window rather
   than each recomputing "today" at a slightly different moment. */
const weeksOf = p => {
  const n = parseInt(String(p.weeks_required || '').replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 4;
};
function weekWindow(p) {
  const weeks = weeksOf(p);
  const start = new Date();
  const end = new Date(start.getTime() + weeks * 7 * 86400000);
  const fmt = d => d.toISOString().slice(0, 10);
  return { weeks, start: fmt(start), end: fmt(end),
    label: `${weeks} week${weeks > 1 ? 's' : ''} — ${fmt(start)} to ${fmt(end)}` };
}

const DEFAULT_PLATFORMS = ['Facebook', 'Instagram', 'YouTube', 'LinkedIn', 'Pinterest', 'X', 'Reddit', 'Quora'];
const platformsOf = p => {
  const s = specOf(p);
  return (s.platforms && s.platforms.length) ? s.platforms : DEFAULT_PLATFORMS;
};

/* ---- conditional sibling inputs ---------------------------------------------

   The three strategies are individually selectable, so a strategy cannot assume
   its siblings ran. This produces the paragraph that tells it which case it is
   in — and, when a sibling is absent, exactly where to get that input instead.

   The alternative was to say nothing and hope. That fails in the specific way
   this network exists to prevent: the library's digital prompt REQUIRES
   alignment to the competitors' communication, so an agent that cannot find a
   competitor strategy will either invent one or drop the requirement, and both
   are invisible in the finished deck. Naming the substitute source — and
   requiring the output to say it was used — keeps the gap honest. */
const strategiesOf = p => selectedIds({ strategies: p.strategies });

function siblingNote(p, sibling) {
  const picked = strategiesOf(p);
  const meta = {
    competitor: {
      agent: 'Agent 7 (Competitor Strategy)',
      have: 'Its full output is above — the competitor matrix, the SERP scrape, the SOV baseline, the content-velocity benchmark and the link gap. Build on those findings explicitly and do not re-derive them differently.',
      lack: 'It was NOT selected for this engagement, so there is no competitor strategy to build on. Derive what you need from the Benchmark Study (Agent 6), which mapped every competitor\'s communication and platform footprint, and from the Brand & Communication Decode (Agent 3). Say explicitly, in the relevant section, that the competitive read came from those rather than from a full competitive track — and name what a full competitor strategy would have added.'
    },
    brand: {
      agent: 'Agent 8 (Brand Strategy)',
      have: 'Its full output is above — the positioning, the promise, the persona, the brand line and the creative pegs. Everything you plan must execute that position, not a different one.',
      lack: 'It was NOT selected for this engagement, so there is no decided brand position to execute. Derive a working position from the Brand & Communication Decode (Agent 3) and the Benchmark Study (Agent 6), state it explicitly in one short section at the top as YOUR WORKING ASSUMPTION, and flag that a full brand strategy would need to confirm or replace it before this plan is committed to.'
    }
  }[sibling];
  if (!meta) return '';
  const has = picked.includes(sibling);
  return `INPUT FROM ${meta.agent} — ${has ? 'SELECTED' : 'NOT SELECTED'}. ${has ? meta.have : meta.lack}`;
}

// A one-line note for the brief block, so every agent can see what is in scope.
function selectionBlock(p) {
  const picked = strategiesOf(p);
  const names = { competitor: 'Competitor Strategy', brand: 'Brand Strategy', digital: 'Digital Strategy' };
  const on = picked.map(id => names[id]);
  const off = Object.keys(names).filter(id => !picked.includes(id)).map(id => names[id]);
  return `STRATEGIES SELECTED FOR THIS ENGAGEMENT: ${on.join(', ')}.`
    + (off.length ? ` NOT selected: ${off.join(', ')} — do not produce them, and do not assume their output exists.` : '');
}

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, specBlock, depthContract, chainDirective,
  SCHEMA_INSTRUCTION, CONTENT_STANDARD,
  competitorsOf, compList, audienceOf, geoOf, objectiveOf, periodOf, categoryOf, urlOf,
  specOf, toneOf, localeOf, outFmt, weeksOf, weekWindow, platformsOf, DEFAULT_PLATFORMS,
  strategiesOf, siblingNote, selectionBlock,
  bullets, text, table
};
