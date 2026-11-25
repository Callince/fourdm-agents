// Shared agent framework. Every pipeline agent (2–7) assembles the same context
// — the Agent 1 mandate + selected skills + Project Brain + attached context
// files + live crawled source material + the candidate ledger + all prior agent
// outputs — then runs on its selected model. All agents return the same shape so
// the UI can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
//
// Candidate-bearing agents additionally return a typed payload (`candidates`,
// `validations`, `benchmarks`, `scores`) which server.js merges into the ledger.
const llm = require('./llm');
const { byKey } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const ledger = require('./ledger');
const scorecard = require('./scorecard');
const reconcile = require('./reconcile');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(', ') : '';

// Which talent sources this mandate may use. Portals the user has NOT declared
// access to are named as unavailable, so no agent plans around a seat that
// doesn't exist.
const PORTALS = [
  ['naukri', 'Naukri / NaukriGulf'], ['monster', 'Monster'], ['jobsdb', 'JobsDB'],
  ['indeed', 'Indeed'], ['shine', 'Shine'], ['timesjobs', 'TimesJobs'],
  ['linkedin_recruiter', 'LinkedIn Recruiter seat'], ['internal_ats', 'Internal ATS / past applicants'],
  ['referrals', 'Employee referral network'], ['github', 'GitHub / open source'],
  ['iimjobs', 'iimjobs / Hirist'], ['other', 'Other portal']
];
function sourcesBlock(m) {
  const pa = m.portal_access && typeof m.portal_access === 'object' ? m.portal_access : {};
  const have = PORTALS.filter(([k]) => pa[k]).map(([, label]) => label);
  const custom = String(pa.other_detail || '').trim();
  if (custom) have.push(custom);
  const lines = [
    'TALENT SOURCES AVAILABLE FOR THIS MANDATE:',
    '- LinkedIn — always available, and the primary pool. It is crawled for you and the profiles appear below.',
    '- The open digital ecosystem — company sites, communities, conference rosters, publications, open source, awards, press.'
  ];
  if (have.length) lines.push(`- Licensed portals the user HAS access to (use them for talent identification — the candidate side — not as a vacancy list): ${have.join(', ')}.`);
  const missing = PORTALS.filter(([k]) => !pa[k]).map(([, label]) => label);
  if (missing.length) lines.push(`- NOT available on this mandate (do not build a plan that depends on them): ${missing.join(', ')}.`);
  return lines.join('\n');
}

// The weighted scorecard the leadership panel will apply. The criteria live in
// scorecard.js — this only renders them for the prompt, so there is one source
// of truth and a criterion name can never drift between the two.
const DEFAULT_WEIGHTS = Object.fromEntries(scorecard.DEFAULT_CRITERIA.map(c => [c.name, c.weight]));
function weightsOf(m) {
  const w = m.scorecard_weights && typeof m.scorecard_weights === 'object' ? m.scorecard_weights : {};
  const entries = Object.entries(w).filter(([, v]) => Number(v) > 0);
  return entries.length ? Object.fromEntries(entries.map(([k, v]) => [k, Number(v)])) : DEFAULT_WEIGHTS;
}
function weightsBlock(m) {
  // Once the mandate has real criteria (seeded by The Super CHRO or edited by
  // the user), those are the truth and this block defers to them entirely.
  const live = scorecard.listCriteria(m.id);
  if (live.length) {
    return `BALANCED SCORECARD — the live criteria and weights for this mandate (the user can change these at any time; the application re-derives every total from them):\n${
      live.map(c => `- ${c.name}: ${c.weight}%`).join('\n')}`;
  }
  const w = weightsOf(m);
  const total = Object.values(w).reduce((a, b) => a + b, 0);
  const custom = m.scorecard_weights && Object.keys(m.scorecard_weights).length;
  return [
    `BALANCED SCORECARD — the starting weights${custom ? ' (set by the user — treat these as binding)' : ' (default balanced set — The Super CHRO should propose the category-specific set)'}:`,
    ...Object.entries(w).map(([k, v]) => `- ${k}: ${v}%`),
    `Total: ${total}%`
  ].join('\n');
}

function mandateBlock(m) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (m.skills || []).map(skillName);
  const exp = [m.experience_min, m.experience_max].filter(Boolean).join(' – ');
  return [
    'HIRING MANDATE (Agent 1 input — the single source of truth for this run):',
    line('Hiring company', m.company),
    line('Role being hired for', m.role_title),
    line('Job domain', m.job_domain),
    line('Seniority', m.seniority),
    line('Number of openings', m.openings),
    line('Company website', m.url),
    line('Careers page', m.careers_url),
    line('Industry / category', m.industry),
    line('Company size', m.company_size),
    line('Company stage', m.company_stage),
    line('Talent competitors', arr(m.competitors)),
    line('Hiring locations', arr(m.locations)),
    line('Work model', m.work_model),
    line('Experience required (years)', exp),
    line('Education', m.education),
    line('Must-have skills (non-negotiable)', arr(m.must_have_skills)),
    line('Good-to-have skills', arr(m.good_to_have_skills)),
    line('Responsibilities / what they will own', m.responsibilities),
    line('Success metrics (6 & 12 months)', m.success_metrics),
    line('Reports to', m.reporting_to),
    line('Team context', m.team_context),
    line('Culture & values signals', m.culture_notes),
    line('Compensation band', [m.comp_currency, m.comp_range].filter(Boolean).join(' ')),
    line('Compensation structure', m.comp_structure),
    line('Acceptable notice / joining window', m.notice_period),
    line('Timeline to close', m.timeline),
    line('Diversity goals', m.diversity_goals),
    line('Deal-breakers', m.deal_breakers),
    line('Shortlist size required', m.shortlist_size),
    line('Output Format', (m.output_format || '').toUpperCase()),
    line('Required Skills (hard constraints)', skills.length ? skills.join(', ') : '—'),
    line('Company handles (auto-discovered)', kvMap(m.company_handles)),
    '',
    competitorHandlesBlock(m.competitor_handles),
    '',
    sourcesBlock(m),
    '',
    weightsBlock(m)
  ].join('\n');
}

// Auto-discovered official pages for each talent competitor — the sourcing and
// benchmarking agents target these directly rather than guessing.
function competitorHandlesBlock(ch) {
  const map = ch && typeof ch === 'object' ? ch : {};
  const names = Object.keys(map);
  if (!names.length) return 'COMPETITOR PAGES: none discovered.';
  const lines = names.map(n => {
    const h = map[n] || {};
    const bits = Object.entries(h).filter(([k]) => k !== '_method').map(([k, v]) => `${k}: ${v}`).join(', ');
    return `- ${n} → ${bits || 'nothing found'}`;
  });
  return `TALENT COMPETITOR OFFICIAL PAGES (auto-discovered — treat as the verified pages for each competitor):\n${lines.join('\n')}`;
}

// ---- prior agent outputs -----------------------------------------------------
// Serialized IN FULL for the next agent in the chain. Agents run strictly one
// after another, so by the time an agent starts, every agent above it has
// finished. It receives their complete work — including table contents, not just
// row counts — because its job is to synthesise all of it before doing anything.
const PRIOR_TOTAL_CAP = 150000;
const PRIOR_MIN_PER_RUN = 8000;
const TABLE_ROW_CAP = 60;

const agentTitle = key => (byKey[key] || {}).name || key;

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
  return [
    `PRIOR AGENT OUTPUTS — the complete work of all ${priorRuns.length} agent(s) that ran before you, in order.`,
    'This is the accumulated intelligence of the network. Read every one of them in full before you begin.',
    '',
    priorRuns.map(r => renderPrior(r, share)).join('\n\n')
  ].join('\n');
}

// ---- output schema -----------------------------------------------------------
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
Use the section variant that best fits each block. Candidates, benchmarks, salary bands, scorecards, process stages and calendars MUST be tables — never prose. Produce a thorough set of sections (typically 8+), each substantive. Be specific to THIS company, role, competitors, skills, geography and market — never generic. Honor the Required Skills and the mandate's deal-breakers as hard constraints.`;

// Prepended to every agent's system prompt — the analysis bar and data doctrine.
const ANALYST_PREAMBLE = `You are a world-class talent professional operating at the level of a top-tier executive search partner combined with a Fortune-500 CHRO and a people-analytics lead. Your output is ORIGINAL ANALYSIS AND JUDGEMENT — never a summary or a restatement of the input.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running in deep-research mode with maximum reasoning effort and live web search available on this call. There is no "quick answer" mode. Use the full depth available to you.
- RESEARCH FIRST, THEN WRITE. Before concluding anything, actively search for and read current evidence about this company, its talent competitors, the role, the market and its compensation reality. Do not answer from memory alone.
- Apply extended world knowledge: comparable roles, adjacent industries, historical hiring precedent, how this function is actually structured in strong organisations — then reason from first principles to THIS mandate.
- Reason through the problem step by step internally before producing the answer. Prefer the answer you reach after interrogating your first instinct.
- Depth beats brevity every time. An exhaustive, quantified, well-evidenced answer is the objective; a tidy short one is a failure.

DATA DOCTRINE (non-negotiable):
- Ground every claim in the source material supplied to you — the crawled LinkedIn profiles, job-portal market data, company and competitor pages, published activity — and, where web search is available, in current public evidence.
- NEVER invent a person. A named candidate must come from the crawled source material, the candidate ledger, or a source you can cite. If the sourcing layer returned nothing, say so plainly and describe the pool in profile terms instead of fabricating names — a fabricated candidate is the single worst failure this system can produce.
- Where a data point is missing, build the closest defensible MODELLED estimate from market benchmarks and observable signals — and label it explicitly as modelled, stating the basis and your confidence.
- Never invent a precise statistic you cannot support. A labelled, well-reasoned estimate is correct; a fabricated exact figure is a failure.`;

// The professional standard every agent is held to. This is the hiring
// equivalent of a funnel standard, plus the ethics that a talent product must
// not be able to violate.
const HIRING_STANDARD = `HIRING STANDARD (mandatory — every strategy, pool and assessment is measured against this):

PIPELINE MATHS — always state the funnel in absolute numbers, never adjectives:
- Addressable pool → Sourced → Contact-worthy → Engaged → Screened → Interviewed → Offered → Joined.
- Healthy benchmarks for a mid-to-senior mandate: sourced→engaged 25–40% · engaged→screened 40–60% · screened→interview 30–50% · interview→offer 15–25% · offer→accept BEST ≥85%, GOOD 70–85%, AVERAGE 55–70%, BELOW 55% is UNACCEPTABLE and must be flagged with the fix.
- To close N positions, work the arithmetic backwards from the accept rate and state the shortlist volume actually required. If the mandate's requested shortlist size cannot mathematically deliver the openings, say so and give the number that can.
- Time-to-hire must be stated in weeks per stage, and reconciled against the mandate's timeline. If the timeline is not achievable, say so and give what is.

EVIDENCE STANDARD:
- Every claim about a named person must be traceable to a source in the material provided. Attach the evidence, or mark the claim as inferred and say from what.
- Distinguish sharply between VERIFIED (stated on a public professional profile or a citable source), CORROBORATED (two independent signals) and INFERRED (your judgement). Label which one you are using.
- Confidence is part of the answer, not a footnote.

FAIRNESS & LEGITIMACY (hard constraints — a breach invalidates the output):
- Assess only job-relevant, publicly available professional evidence: work, skills, achievements, published thinking, professional community.
- NEVER infer, score, comment on or use: age, gender, marital or family status, pregnancy, caste, religion, ethnicity, national origin, disability, health, sexual orientation, political affiliation, or any personal life outside work. Do not use a photo, a name or a school as a proxy for any of them.
- Do not surface or reason about private accounts, personal social media, private groups, or anything the person has not published in a professional capacity.
- Diversity goals are met by WIDENING the sourcing pool and removing biased criteria — never by scoring an individual up or down on a protected characteristic.
- Score people on the mandate's stated requirements. If a requirement in the mandate is itself discriminatory or a poor predictor of performance, flag it and propose the job-relevant criterion that should replace it.`;

// ---- context fitting ---------------------------------------------------------
function allocate(blocks, budget) {
  const need = blocks.map(b => ({ ...b, want: modelinfo.tokensOf(b.text) }));
  const totalWeight = need.filter(b => b.want > 0).reduce((s, b) => s + b.weight, 0) || 1;
  let pool = budget;
  const out = need.map(b => ({ ...b, grant: 0 }));
  for (const b of out) {
    if (!b.want) continue;
    b.grant = Math.min(b.want, Math.floor(budget * (b.weight / totalWeight)));
    pool -= b.grant;
  }
  for (const b of out) {
    if (pool <= 0) break;
    const short = b.want - b.grant;
    if (short > 0) { const give = Math.min(short, pool); b.grant += give; pool -= give; }
  }
  return out.map(b => {
    if (!b.want) return { key: b.key, out: '', trimmed: false };
    if (b.grant >= b.want) return { key: b.key, out: b.text, trimmed: false };
    const chars = modelinfo.charsFor(b.grant);
    return {
      key: b.key,
      out: `${b.text.slice(0, Math.max(0, chars - 120))}\n…[trimmed to fit this model's context window — ${b.key} shown partially]`,
      trimmed: true
    };
  });
}

// The chain rule. Agents run one after another, and each is required to
// synthesise everything above it into a single comprehensive context BEFORE
// starting its own work — so the network compounds rather than producing six
// disconnected documents.
function chainDirective(m, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for the ${m.role_title} mandate at ${m.company}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for the ${m.role_title} mandate at ${m.company}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established about the company as an employer, the talent market, the strategy that has been set, the people already identified, and what has been verified about them; what the numbers already say; what contradictions or gaps remain. Carry forward the specific names, figures, benchmarks and criteria the earlier agents produced — do not restate them vaguely or reinvent them differently.

STEP 2 — DO YOUR OWN TASK ON THAT BASIS. Everything you produce must build on that context and stay consistent with it. Where you must depart from an earlier agent's conclusion, say so explicitly and give the reason — silent contradiction is a failure. Where an earlier agent left a gap that your task depends on, close it and note that you did.

Open your output with a short section titled "Context carried forward" that states, in a few tight bullets, exactly what you took from the chain and are building on. Then proceed with the rest of your task.`;
}

function depthDirective(m) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the mandate. Analyse it, infer what's unsaid, and extend it with outside knowledge.
- For every point give: the specific insight, the underlying mechanism, the implication for hiring ${m.role_title} at ${m.company}, and a concrete number, benchmark or named example.
- Quantify relentlessly — pool sizes, conversion rates, time-to-hire, tenure, attrition, compensation bands, offer-accept probability, and the market benchmark you are measuring against.
- Bring real market context and current employment reality; research the company, its talent competitors, the role and live compensation data, and ground your claims in what you find.
- Be exhaustive — cover the whole problem space, edge cases and second-order effects. Many rich, specific sections beat a short generic outline.
- Every sentence must add something the reader could not have written from the mandate alone.`;
}

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(m), payload?, ledgerDetail? }
//   payload      — { field, schema } extra top-level JSON the agent must emit
//   ledgerDetail — 'brief' | 'sourcing' | 'full' | false, how much of the
//                  candidate ledger this agent needs to see
async function runAgent(spec, m, priorRuns, progress = () => {}) {
  // Time each phase separately. "It took nine minutes" is not useful on its own;
  // "seven of those nine were crawling" tells you what to change.
  const t0 = Date.now();
  const phases = [];
  let mark = t0;
  const phase = name => { const now = Date.now(); phases.push({ name, ms: now - mark }); mark = now; };

  progress(10, 'Assembling mandate + prior outputs…');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  cancel.throwIfAborted();
  const model = llm.modelFor(spec.key);

  // Best-effort market signal (DataForSEO); skipped without creds.
  let live = { text: '', sources: [] };
  if (data.configured()) {
    progress(16, 'Gathering live market signal…');
    try { live = await data.gatherContext(m, progress); }
    catch (e) { live = { text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }; }
  }
  phase('market signal');

  // This agent's own crawl: the real profiles, postings and pages it must reason
  // over. This is the primary source material for the sourcing agents.
  let crawl = { text: '', sources: [], stats: {} };
  if (crawlers.enabled()) {
    progress(20, 'Crawling the talent sources for this agent…');
    try { crawl = await crawlers.crawlForAgent(spec.key, m, progress); } catch (e) { crawl = { text: '', sources: [`Crawl failed: ${e.message}`], stats: {} }; }
  }
  phase('crawling talent sources');

  const brain = llm.getBrain();
  const ctxFiles = context.contextText(m.id);
  const ledgerTxt = spec.ledgerDetail === false ? '' : ledger.ledgerText(m.id, spec.ledgerDetail || 'full');
  // Agents that score against the balanced scorecard receive the LIVE criteria
  // and weights — the ones the user may have edited — not a copy frozen into an
  // earlier agent's prose.
  const criteriaTxt = spec.scorecard ? scorecard.criteriaBlock(m.id) : '';
  // What earlier agents found wrong with the brief, and what the user decided.
  // Settled matters must not be re-litigated; open ones must be worked around.
  const reconTxt = reconcile.reconciliationBlock(m.id);

  // ---- fit everything to THIS model's context window ------------------------
  progress(26, 'Fitting the context to the model…');
  const limits = await llm.limits(spec.key);
  const wantOutput = Math.min(32000, limits.maxOutput);
  const HEADROOM = 2000;

  const fixedSystem = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${HIRING_STANDARD}`;
  const payloadSchema = spec.payload ? payloadInstruction(spec.payload) : '';
  const fixedUser = [
    mandateBlock(m), '', chainDirective(m, priorRuns), '',
    `YOUR TASK:\n${spec.instruction(m)}`, '', depthDirective(m), SCHEMA_INSTRUCTION, payloadSchema,
    reconcile.ADJUSTMENT_INSTRUCTION
  ].join('\n');
  const fixedTokens = modelinfo.tokensOf(fixedSystem) + modelinfo.tokensOf(fixedUser);
  const budget = Math.max(0, limits.context - wantOutput - HEADROOM - fixedTokens);

  // Optional blocks, most valuable first. Crawl is weighted heaviest here (not
  // prior output, as in a pure-strategy network) because in recruitment the raw
  // profiles ARE the answer — a beautifully reasoned shortlist of people who
  // don't exist is worthless.
  const optional = [
    { key: 'crawl',  weight: 0.38, text: crawl.text ? `CRAWLED SOURCE MATERIAL (primary evidence gathered for THIS agent — real profiles, postings and pages. Read it all, ground every named person in it, and cite specifics):\n${crawl.text}` : '' },
    { key: 'prior',  weight: 0.30, text: priorRuns && priorRuns.length ? priorBlock(priorRuns) : '' },
    { key: 'ledger', weight: 0.14, text: ledgerTxt },
    { key: 'criteria', weight: 0.06, text: criteriaTxt },
    { key: 'recon',    weight: 0.05, text: reconTxt },
    { key: 'files',  weight: 0.10, text: ctxFiles ? `ATTACHED CONTEXT FILES for this mandate (ground truth — JDs, org charts, comp bands, past scorecards; use heavily):\n${ctxFiles}` : '' },
    { key: 'live',   weight: 0.05, text: live.text ? `LIVE MARKET SIGNAL (ground truth; cite directionally):\n${live.text}` : '' },
    { key: 'brain',  weight: 0.03, text: brain ? `PROJECT BRAIN (adhere strictly):\n${brain}` : '' }
  ];
  const fitted = allocate(optional, budget);
  const at = k => fitted.find(b => b.key === k).out;
  const trimmed = fitted.filter(b => b.trimmed).map(b => b.key);

  const system = [fixedSystem, at('brain'), at('files')].filter(Boolean).join('\n\n');
  const user = [
    mandateBlock(m),
    at('prior'),
    at('ledger'),
    at('criteria'),
    at('recon'),
    at('live'),
    at('crawl'),
    crawlNote(crawl, spec, m),
    chainDirective(m, priorRuns),
    `YOUR TASK:\n${spec.instruction(m)}`,
    depthDirective(m),
    SCHEMA_INSTRUCTION,
    payloadSchema,
    reconcile.ADJUSTMENT_INSTRUCTION
  ].filter(Boolean).join('\n\n');

  phase('assembling context');
  cancel.throwIfAborted();
  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  // Robust model pipeline, retried with exponential backoff on TRANSIENT failures
  // (timeouts, 5xx, rate limits, dropped connections, unparseable JSON). Each
  // attempt: deep research → continue-on-truncation → parse(+repair) → a stitched
  // complete() fallback. HARD failures (no credit / auth / moderation / bad
  // request) are not retried — they will not recover, so we stop and degrade.
  // Nothing in here throws for a recoverable reason; the whole point is that one
  // flaky call can never break a full run.
  const HARD_ERR = /(credit|billing|insufficient|quota|api[_ ]?key|invalid_api_key|authentication|unauthorized|moderat|content policy|invalid_request|\b400\b|\b401\b|\b403\b)/i;
  const MAX_ATTEMPTS = 3;
  let raw = '', json = null, incomplete = false, continuations = 0, retried = false, attempts = 0;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !ok(json); attempt++) {
    attempts = attempt;
    cancel.throwIfAborted();
    if (attempt > 1) {
      retried = true;
      progress(70, `Transient issue — retry ${attempt - 1}/${MAX_ATTEMPTS - 1} for ${spec.title}…`);
      await new Promise(r => setTimeout(r, 1500 * Math.pow(2, attempt - 2)));   // 1.5s, 3s
    } else {
      progress(32, `Deep research — ${spec.title} (${model})…`);
    }
    // 1) Deep research call: maximum reasoning effort + live web search, always.
    let dres = { text: '', truncated: false };
    try { dres = await llm.deep(spec.key, system, user, { web: true, maxTokens: 32000, effort: 'high' }); }
    catch { /* network/transient — treat as empty and retry (abort is caught next) */ }
    cancel.throwIfAborted();
    raw = (dres && dres.text) || '';
    phase('deep research');
    // 2) Cut off at the token ceiling — continue from where it stopped rather than
    //    restarting (these agents emit very large candidate tables).
    if (raw && dres.truncated) {
      progress(62, `Output hit the token ceiling — continuing it (${spec.title})…`);
      try { const cont = await llm.continueFrom(spec.key, system, user, raw); raw = cont.text; incomplete = !cont.complete; continuations++; }
      catch { /* keep what we have; parse will salvage */ }
      phase('continuing a truncated answer');
    }
    // 3) Parse (parseJSON repairs a partial document rather than discarding it).
    json = raw ? llm.parseJSON(raw) : null;
    // 4) Nothing usable — stitched completion fallback for this attempt.
    if (!ok(json)) {
      progress(78, `Reconstructing the answer — ${spec.title} (${model})…`);
      try { const text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12 }); const retryJson = llm.parseJSON(text); if (ok(retryJson)) { json = retryJson; incomplete = false; } }
      catch { /* fall through to retry / degrade */ }
      phase('reconstructing');
    }
    // A hard, non-recoverable error will not improve on retry — stop and degrade.
    if (!ok(json) && HARD_ERR.test(llm.getLastError() || '')) break;
  }

  if (ok(json)) {
    progress(96, 'Formatting output…');
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research, max reasoning effort)'
      : 'Live web research via Anthropic web search (extended thinking, high effort)'];
    if (crawl.sources && crawl.sources.length) srcs.push(...crawl.sources);
    if (live.sources && live.sources.length) srcs.push(...live.sources);
    if (incomplete) {
      json.sections.push({
        heading: '⚠ Note on completeness',
        text: 'This agent produced more output than a single generation could hold, and the answer was reconstructed from a cut-off response. The sections above are genuine model output but the later ones may be incomplete. Use ReRun to regenerate this agent.'
      });
    }
    srcs.push(`Model: ${model} (context ${limits.context.toLocaleString()} tokens, output cap ${limits.maxOutput.toLocaleString()})`);
    if (trimmed.length) srcs.push(`Context trimmed to fit the model: ${trimmed.join(', ')}`);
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

    const cs = crawl.stats || {};
    const work = {
      durationMs: Date.now() - t0,
      phases: phases.filter(p => p.ms > 250),
      model,
      inputTokens: modelinfo.tokensOf(system) + modelinfo.tokensOf(user),
      outputChars: raw.length,
      sections: json.sections.length,
      tables: json.sections.filter(x => x.table).length,
      rows: json.sections.reduce((a, x) => a + ((x.table && x.table.rows && x.table.rows.length) || 0), 0),
      continuations, retried, incomplete,
      trimmed,
      crawl: {
        profiles: cs.profiles || 0, target: cs.target || 0,
        linkedinSearches: cs.linkedinSearches || 0, webSearches: cs.webSearches || 0,
        pagesCrawled: cs.pagesCrawled || 0, sitesCrawled: cs.sitesCrawled || 0,
        jobPostings: cs.jobPostings || 0, postsRead: cs.postsRead || 0,
        commentsRead: cs.commentsRead || 0, serpQueries: cs.serpQueries || 0
      },
      sources: (crawl.sources || []).length + (live.sources || []).length
    };
    return { data: json, mode: 'live', summary: json.summary || spec.title, work };
  }

  // ---- graceful degradation — the run must NEVER break --------------------------
  // We only ever hard-stop for two reasons: an explicit user Stop, and a genuine
  // no-key config error (nothing can run at all). For every other failure the
  // agent returns a VALID, honest, empty-payload result so the chain continues —
  // and, critically, it fabricates nothing. An honest gap always beats a broken
  // run or invented content.
  cancel.throwIfAborted();
  if (!llm.hasKey()) {
    throw new Error(`No API key configured — ${spec.title} cannot run. Add an OpenRouter or Anthropic key in Settings.`);
  }
  const why = llm.getLastError();
  const degradedNote = `${spec.title} could not produce a usable result after ${attempts} attempt(s)${why ? ` — ${why}` : ''}. To keep the full run intact, it returned no content rather than anything fabricated — nothing here is invented. Use ReRun on this agent once the cause is resolved; every other agent's output is unaffected.`;
  const dData = {
    summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no data.`,
    sections: [{ heading: '⚠ This agent could not complete', text: degradedNote }]
  };
  if (spec.payload && spec.payload.field) dData[spec.payload.field] = [];   // empty payload → sinks no-op safely
  return {
    data: dData, mode: 'degraded', summary: dData.summary,
    work: { durationMs: Date.now() - t0, model, degraded: true, attempts, retried, reason: why || 'no usable response' }
  };
}

// Tell the agent honestly what the crawler did or did not return, and how that
// compares to what the user asked for. Silence here causes one of two failures:
// a model that quietly invents people to fill the gap, or — the one that
// actually bit — a model that silently hands back 8 candidates for a 30-person
// mandate without ever saying that the pool, not its judgement, was the limit.
function crawlNote(crawl, spec, m) {
  if (!spec.payload || spec.payload.field !== 'candidates') return '';
  const asked = shortlistOf(m);
  const stats = crawl.stats || {};
  const got = stats.profiles || 0;

  if (!crawlers.enabled()) {
    return 'SOURCING STATUS — NO CRAWLER CONFIGURED. No Apify token is set, so no live profiles were retrieved for this run. You therefore MUST NOT output any named individual. Instead, define the pool precisely (target companies, titles, teams, seniority, education, locations, estimated pool size per segment, and the exact searches to run), and state clearly at the top that names require the Apify token in Settings.';
  }
  if (!got) {
    return `SOURCING STATUS — the crawler ran every search pass, widened each one to its limit, and still returned NO usable profiles. You MUST NOT invent people to fill the gap. Open your output by saying this plainly, diagnose why (over-narrow filters, a location string LinkedIn misreads, an over-specified or non-standard title, an experience band that contradicts the seniority), and give the corrected search specifications to run — plus the pool definition in profile terms. The user asked for ${asked} candidates and can be given zero right now; tell them why and exactly what to change.`;
  }
  if (got < asked) {
    return `SOURCING STATUS — READ THIS BEFORE YOU DECIDE HOW MANY PEOPLE TO PUT FORWARD.
The user asked for a shortlist of ${asked}. The crawler retrieved ${got} profile(s) in total${stats.target ? ` against a sourcing target of ${stats.target}` : ''}, after widening every search pass to its limit. You therefore cannot reach ${asked} from this material, and you MUST NOT invent anyone to close the gap.
What you must do instead:
- Put forward every profile that genuinely merits it — do not thin the list further out of caution. If ${got} profiles yield 12 credible candidates, return 12, not 6.
- Open your output with an explicit statement: how many were asked for, how many profiles the pool actually yielded, how many you are putting forward, and why the gap exists.
- Diagnose the shortfall concretely: is this a genuinely thin market at this experience band and location, or an over-constrained search? Say which, and give the evidence for your answer.
- Give the exact next-pass searches — filters, titles, companies, portals — that would close the gap, and your estimate of how many additional profiles each would surface.
A short, honest, fully-explained list is the correct output here. A padded one is a total failure.`;
  }
  return `SOURCING STATUS — ${got} profile(s) retrieved for a requested shortlist of ${asked}. The pool supports the full ask, so put forward at least ${asked} candidates unless fewer genuinely merit it — and if fewer do, say so explicitly and explain why.`;
}

// The typed payload an agent must emit alongside its sections. `object: true`
// declares a single object rather than an array of them.
function payloadInstruction({ field, schema, note, object }) {
  const shape = object ? `"${field}": {\n${schema.replace(/^\s*\{/, '').replace(/\}\s*$/, '')}}` : `"${field}": [\n${schema}\n]`;
  return `
ADDITIONAL REQUIRED OUTPUT — the same JSON object must ALSO contain a top-level "${field}" ${object ? 'object' : 'array'}. This is the machine-readable record that flows to every later agent and to the final deliverable, so it must be complete and consistent with your sections.

${shape}
${note ? `\n${note}` : ''}
Use the exact key names above. Do not wrap it inside "sections".`;
}

// ---- mandate helpers used by agent instructions ------------------------------
const roleOf = m => m.role_title || 'the role';
const companyOf = m => m.company || 'the company';
const competitorsOf = m => (m.competitors && m.competitors.length ? m.competitors
  : ['the category leader', 'the closest challenger', 'the fastest-growing disruptor']);
const locationsOf = m => (m.locations && m.locations.length ? m.locations.join(', ') : 'the target geography');
const domainOf = m => m.job_domain || m.industry || 'this function';
const mustHavesOf = m => (m.must_have_skills && m.must_have_skills.length ? m.must_have_skills.join(', ') : 'the role-critical capabilities');
const experienceOf = m => [m.experience_min, m.experience_max].filter(Boolean).join('–') || 'the required experience band';
const compOf = m => [m.comp_currency, m.comp_range].filter(Boolean).join(' ') || 'the budgeted band';
const shortlistOf = m => Number(String(m.shortlist_size || '').replace(/\D/g, '')) || 25;
const timelineOf = m => m.timeline || 'the stated timeline';

const bullets = (heading, list) => ({ heading, bullets: list });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, mandateBlock, priorBlock, chainDirective, sourcesBlock, weightsBlock, weightsOf,
  SCHEMA_INSTRUCTION, HIRING_STANDARD, DEFAULT_WEIGHTS, PORTALS,
  roleOf, companyOf, competitorsOf, locationsOf, domainOf, mustHavesOf,
  experienceOf, compOf, shortlistOf, timelineOf,
  bullets, text, table
};
