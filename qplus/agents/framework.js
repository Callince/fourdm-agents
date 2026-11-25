// Shared agent framework. Every pipeline agent assembles the same context — the
// brief + selected skills + Project Brain + attached context files + live Quora
// and web data + all prior agent outputs — then runs on its selected model.
// All agents return the same shape so the UI can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey, workflowText, effortFor, maxOutFor } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
const arr = a => (a && a.length) ? a.join(', ') : '—';

// The strategy period, as both dates and a length — the execution map has to
// produce a chart that fits inside it, so the number of days is load-bearing.
function periodBlock(p) {
  const s = (p.period_start || '').trim();
  const e = (p.period_end || '').trim();
  if (!s && !e) return '- Strategy period: — (not specified; assume a 90-day build)';
  if (!s || !e) return `- Strategy period: ${s || '?'} to ${e || '?'}`;
  const days = Math.max(0, Math.round((new Date(e) - new Date(s)) / 86400000));
  const weeks = Math.round(days / 7);
  return `- Strategy period: ${s} to ${e} — ${days} days (${weeks} weeks, ~${(days / 30.44).toFixed(1)} months). The daily execution map MUST cover exactly this window.`;
}

// The Quora presence the app discovered for this brief. These are real,
// verified community names — the agents target them by name rather than
// inventing communities, which is the single most common way a Quora strategy
// turns out to be unexecutable.
function presenceBlock(p) {
  const qref = require('./qref');
  const b = p.quora_presence && typeof p.quora_presence === 'object' ? p.quora_presence : {};
  const comps = p.competitor_presence && typeof p.competitor_presence === 'object' ? p.competitor_presence : {};
  const lines = [];

  const own = b.own_space;
  if (own && own.name) lines.push(`- ${p.brand} runs its own ${qref.labelWithSize({ ...own, kind: 'space' })} at ${qref.urlFor({ ...own, kind: 'space' })}.`);
  else lines.push(`- ${p.brand} runs NO Space of its own — treat "should it open one" as an open strategic question, not an assumption.`);

  const detail = b.community_detail || [];
  if (detail.length) {
    const spaces = detail.filter(c => c.kind === 'space');
    const topics = detail.filter(c => c.kind !== 'space');
    lines.push('- Where the brand or its category surfaces. A TOPIC is tagged into and answered in; a SPACE can be joined, followed and published to. They are not interchangeable:');
    for (const c of topics.slice(0, 10)) lines.push(`    · ${qref.labelWithSize(c)}${c.title ? ` — ${c.title}` : ''}`);
    for (const c of spaces.slice(0, 8))  lines.push(`    · ${qref.labelWithSize(c)}${c.title ? ` — ${c.title}` : ''}`);
  }
  if ((b.discussion || []).length) {
    lines.push(`- Where ${p.brand} is actually being asked about right now: ${b.discussion.map(d => `${qref.label(d)} (${d.mentions} question${d.mentions === 1 ? '' : 's'})`).join(', ')}`);
  }
  // The questions that already rank in Google are, on Quora, the single most
  // actionable thing in this block: they are live, dated targets an answer can
  // be aimed at, not a description of the platform.
  const ranked = b.ranking_questions || [];
  if (ranked.length) {
    lines.push('- Quora questions ALREADY RANKING in Google for this brand/category — these are the concrete targets an answer can be aimed at:');
    for (const r of ranked.slice(0, 10)) lines.push(`    · #${r.position ?? '?'} "${r.title}" — ${r.url}`);
  }
  const catComs = p.category_communities || b.category_communities || [];
  if (catComs.length) {
    lines.push(`- Category ground nobody owns yet: ${catComs.slice(0, 12).map(c => qref.labelWithSize(c)).join(', ')}`);
  }
  for (const [name, c] of Object.entries(comps).slice(0, 8)) {
    const o = c.own_space && c.own_space.name
      ? `runs ${qref.label({ ...c.own_space, kind: 'space' })}`
      : 'runs no Space of its own';
    const disc = (c.discussion || []).slice(0, 4).map(d => `${qref.label(d)} (${d.mentions})`).join(', ');
    lines.push(`- Competitor ${name}: ${o}${disc ? `; asked about in ${disc}` : '; no recent questions found'}`);
  }
  return lines.length
    ? `QUORA PRESENCE — auto-discovered from Quora itself for THIS brief. Every Topic, Space and question named here is real and its size was measured. Use these names; do not invent communities, and never present a Topic as somewhere the brand can post.\n${lines.join('\n')}`
    : 'QUORA PRESENCE: nothing discovered yet — research the Topics and Spaces yourself and name only ones you can verify exist.';
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  return [
    'THE BRIEF (the human input — the single source of truth for this run):',
    line('Brand Name', p.brand),
    line('Brand Category', p.category),
    line('Brand URL', p.url),
    line('Competitors', arr(p.competitors)),
    periodBlock(p),
    line('Objective of the campaign', p.objective),
    line('Budget for the IN-ORGANIC push', p.inorganic_budget),
    line('Geography', p.geography),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    presenceBlock(p)
  ].join('\n');
}

// Prior agent outputs, serialised IN FULL for the next agent in the chain.
//
// Agents run strictly one after another, so by the time an agent starts, every
// agent above it has finished. It receives their complete work — including table
// contents, not just row counts — because its job is to synthesise all of it
// into one comprehensive context before doing anything else.
const PRIOR_TOTAL_CAP = 170000;   // chars of prior output injected in total
const PRIOR_MIN_PER_RUN = 12000;  // never squeeze a single agent below this
const TABLE_ROW_CAP = 80;         // rows kept per table

const agentTitle = key => (byKey[key] || {}).name || key;

function renderPrior(r, budget) {
  let d; try { d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; } catch { d = {}; }
  const a = byKey[r.agent] || {};
  const lines = [`### Agent ${a.specN || a.n || '?'} — ${agentTitle(r.agent)}`];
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
Use the section variant that best fits each block. Numbers, community lists, cadences, budgets, benchmarks and calendars MUST be tables — never prose. Produce a thorough set of sections (typically 8+), each substantive. Be specific to THIS brand, category, competitors, objective, budget and period — never generic.`;

// Prepended to every agent's system prompt — the analysis bar and the data
// doctrine this app demands.
const ANALYST_PREAMBLE = `You are a world-class Quora strategist and platform analyst: part community operator who has actually grown brands inside Quora, part algorithm researcher who reads the platform's own documentation and the practitioner evidence around it. Your output is ORIGINAL ANALYSIS AND INVENTION — never a summary or a restatement of the input.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running in deep-research mode with maximum reasoning effort and live web search available on this call. There is no "quick answer" mode. Use the full depth available to you.
- RESEARCH FIRST, THEN WRITE. Before concluding anything, actively search for and read current evidence about this brand, its competitors, the category and Quora's present behaviour. Do not answer from memory alone — Quora changes, and a confident claim about how it worked two years ago is worse than no claim.
- Apply extended world knowledge: comparable categories, adjacent communities, historical platform precedent — then reason from first principles to THIS case.
- Reason through the problem step by step internally before producing the answer. Prefer the answer you reach after interrogating your first instinct, not the first instinct itself.
- Depth beats brevity every time. An exhaustive, quantified, well-evidenced answer is the objective; a tidy short one is a failure.

DATA DOCTRINE (non-negotiable — the brief demands 100% factual, no made-up data):
- Ground every claim in the material supplied to you (scraped Quora Topics, Spaces, questions and answers, Quora's own published documentation, search-side signal, attached files) and in current public evidence you can find.
- SEPARATE what Quora documents officially from what practitioners observe empirically, and say which is which for every mechanism you describe. Both are legitimate; conflating them is not.
- Never invent a community, a member count, an engagement rate or a benchmark. If a figure is not in front of you, either find it or state clearly that it is an estimate, give the basis, and label it as modelled.
- Where you must estimate, show the reasoning that produces the estimate. A labelled, well-reasoned estimate is correct; a fabricated exact figure is a failure of the whole application.
- Name real communities only. Every community you recommend must be one you can verify exists, and you must state its approximate size and its posting rules where they matter.`;

// The platform standard: what "good" means on Quora specifically. Injected into
// every agent so no output can propose something the platform structurally
// punishes.
const PLATFORM_STANDARD = `QUORA STANDARD (mandatory — every study, rule, strategy and workflow line must respect it):
- Quora is a federation of communities with their own rules, not a single feed. A tactic that works in one community can get an account banned in the next. Every recommendation must be attached to named communities and to what THOSE communities permit.
- The platform is hostile to undisclosed marketing and structurally rewards genuine participation. Any recommendation that depends on concealment, vote manipulation, sockpuppets or undisclosed paid posting is out of scope and must be named as a risk, not a tactic.
- ORGANIC and IN-ORGANIC (paid) must be kept explicitly separate throughout, because they obey different mechanics: organic is community rules plus ranking signals; paid is Quora Ads' auction, formats and targeting. Never blur one into the other.
- The first hour matters disproportionately: early upvote velocity, comment velocity and dwell decide whether a post is distributed at all. Any cadence recommendation must account for it.
- Account standing is a real asset on Quora, but it is not karma — there is none. What gates a brand is the CREDENTIAL line on the answering account and how well it matches the topic, the account's answer history, whether its answers have been collapsed before, and its relationships with Space owners. Treat building that standing as part of the plan, with a timeline.
- Every quantified claim about reach, engagement or cost must state whether it is measured, published by Quora, or modelled.`;

// Share a token budget across the optional context blocks. Each block gets its
// weighted share, capped at what it actually needs; unused share flows on to the
// others. A block that must be cut is truncated at its tail with an explicit
// marker — never silently, so the model knows its view is partial.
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
      out: b.text.slice(0, Math.max(0, chars - 120)) +
        `\n…[trimmed to fit this model's context window — ${b.key} shown partially]`,
      trimmed: true
    };
  });
}

// The chain rule. Agents run one after another, and each is required to
// synthesise everything above it into a single comprehensive context BEFORE
// starting its own work — so the network compounds rather than producing five
// disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the communities and the platform's mechanics; what the numbers already say; what has been decided; what contradictions or gaps remain unresolved. Carry forward the specific communities, figures, mechanisms and named tactics the earlier agents produced — do not restate them vaguely or reinvent them differently.

STEP 2 — DO YOUR OWN TASK ON THAT BASIS. Everything you produce must build on that context and stay consistent with it. Where you must depart from an earlier agent's conclusion, say so explicitly and give the reason — silent contradiction is a failure. Where an earlier agent left a gap your task depends on, close it and note that you did.

Open your output with a short section titled "Context carried forward" that states, in a few tight bullets, exactly what you took from the chain and are building on. Then proceed with the rest of your task.`;
}

// The agent's own declared workflow — the same array the runner shows on screen
// while it works, so the checklist the user watches and the work being done
// cannot drift apart.
function workflowDirective(key) {
  const w = workflowText(key);
  if (!w) return '';
  return `YOUR DECLARED WORKFLOW — this is the workflow shown to the user while you run, and it is the specification for this agent. Work through every step, in order, and make sure the finished output visibly answers all of them:\n${w}`;
}

// Appended to every agent's task — the depth bar, personalised to the brand.
function depthDirective(p) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the brief. Analyse it, infer what is unsaid, and extend it with outside knowledge.
- For every point give: the specific insight, the underlying mechanism, the implication for ${p.brand}, and a concrete number, named community or named tactic.
- Quantify relentlessly — community size, posting volume, upvote and comment velocity, engagement rate, share of voice, sentiment split, CPM/CPC where paid is involved, and the benchmark you are measuring against.
- Bring real category context and current platform behaviour; research ${p.brand}, its competitors, the category and Quora's live mechanics, and ground your claims in what you find.
- Be exhaustive — cover the whole problem space, edge cases and second-order effects. Many rich, specific sections beat a short generic outline.
- Every sentence must add something the reader could not have written from the brief alone.`;
}

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p) }
async function runAgent(spec, p, priorRuns, progress = () => {}) {
  progress(6, 'Assembling the brief, the discovered communities and every prior agent…');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  cancel.throwIfAborted();
  const model = llm.modelFor(spec.key);

  // Best-effort live data (Quora via Apify, search signal, connected analytics).
  let live = { text: '', sources: [] };
  if (data.configured()) {
    progress(14, 'Gathering live platform data…');
    try { live = await data.gatherContext(p, progress); } catch { /* proceed without */ }
    if (live.text) progress(28, `Platform data in — ${live.sources.length} source(s), ${Math.round(live.text.length / 1000)}k of figures`);
  }

  // This agent's own crawl: the actual material it needs to reason about —
  // Quora communities, Quora's documentation, competitor evidence, the open web.
  let crawl = { text: '', sources: [] };
  if (crawlers.enabled()) {
    progress(18, 'Crawling the source material for this agent…');
    try { crawl = await crawlers.crawlForAgent(spec.key, p, progress); } catch { /* proceed without */ }
    if (crawl.text) progress(30, `Source material read — ${crawl.sources.length} source(s), ${Math.round(crawl.text.length / 1000)}k of text`);
  }

  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);

  // ---- fit everything to THIS model's context window ------------------------
  progress(31, 'Fitting the context to the model…');
  const limits = await llm.limits(spec.key);
  const wantOutput = Math.min(maxOutFor(spec.key), limits.maxOutput);
  const HEADROOM = 2000;

  const fixedSystem = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${PLATFORM_STANDARD}`;
  const fixedUser = [
    briefBlock(p), '', chainDirective(p, priorRuns), '', workflowDirective(spec.key), '',
    `YOUR TASK:\n${spec.instruction(p)}`, '', depthDirective(p), SCHEMA_INSTRUCTION
  ].join('\n');
  const fixedTokens = modelinfo.tokensOf(fixedSystem) + modelinfo.tokensOf(fixedUser);
  const budget = Math.max(0, limits.context - wantOutput - HEADROOM - fixedTokens);

  // Optional blocks, most valuable first. Each gets a share of the budget
  // proportional to its weight, capped at its natural size; anything a block
  // does not need flows to the next one.
  const optional = [
    { key: 'prior', weight: 0.44, text: priorRuns && priorRuns.length ? priorBlock(priorRuns) : '' },
    { key: 'crawl', weight: 0.28, text: crawl.text ? `CRAWLED SOURCE MATERIAL (primary evidence scraped for THIS agent — read it all, ground your analysis in it, and quote and cite specifics):\n${crawl.text}` : '' },
    { key: 'live',  weight: 0.10, text: live.text ? `LIVE PLATFORM DATA (measured ground truth — prefer these figures over anything you recall):\n${live.text}` : '' },
    { key: 'files', weight: 0.11, text: ctxFiles ? `ATTACHED CONTEXT FILES for ${p.brand} (ground truth about the brand — use heavily):\n${ctxFiles}` : '' },
    { key: 'brain', weight: 0.07, text: brain ? `PROJECT BRAIN (adhere strictly):\n${brain}` : '' }
  ];
  const fitted = allocate(optional, budget);
  const trimmed = fitted.filter(b => b.trimmed).map(b => b.key);
  const at = k => fitted.find(b => b.key === k).out;

  const system = [fixedSystem, at('brain'), at('files')].filter(Boolean).join('\n\n');
  const user = [
    briefBlock(p),
    at('prior'),
    at('live'),
    at('crawl'),
    chainDirective(p, priorRuns),
    workflowDirective(spec.key),
    `YOUR TASK:\n${spec.instruction(p)}`,
    depthDirective(p),
    SCHEMA_INSTRUCTION
  ].filter(Boolean).join('\n\n');

  cancel.throwIfAborted();
  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  progress(34, `Deep research — ${spec.title} on ${llm.nameFor(model)}. Researching and reasoning before the first word is written…`);

  // A generation of this size takes minutes. Report the answer as it arrives so
  // the runner shows an account of the work rather than a bar that sits still.
  let lastReport = 0;
  const onDelta = (chars) => {
    const now = Date.now();
    if (now - lastReport < 4000) return;
    lastReport = now;
    const pct = Math.min(88, 38 + Math.round((chars / 90000) * 50));
    progress(pct, `Writing — ${Math.round(chars / 1000)}k characters generated so far`);
  };

  // 1) Deep research call. Live web search always; reasoning effort and the
  //    output ceiling come from the agent's own entry in pipeline.js, because
  //    a checking agent and a deriving agent do not need the same budget.
  const dres = await llm.deep(spec.key, system, user, {
    web: true,
    maxTokens: maxOutFor(spec.key),
    effort: effortFor(spec.key),
    onDelta
  });
  cancel.throwIfAborted();
  let raw = dres.text || '';
  let incomplete = false;

  // 2) The answer was cut off at the token ceiling. Continue it from where it
  //    stopped rather than restarting — these agents emit very large tables and
  //    regenerating from zero simply truncates in the same place.
  if (raw && dres.truncated) {
    progress(90, `${spec.title} produced more than one generation can hold — continuing it from where it stopped rather than restarting.`);
    const cont = await llm.continueFrom(spec.key, system, user, raw, { onDelta });
    raw = cont.text;
    incomplete = !cont.complete;
  }

  // 3) Parse (parseJSON repairs a partial document rather than discarding it).
  let json = raw ? llm.parseJSON(raw) : null;

  // 4) Only if nothing at all came back — an outright API failure — restart once.
  if (!ok(json)) {
    progress(70, `Retrying the deep-research pass — ${spec.title}…`);
    const text = await llm.complete(spec.key, system, user, { perCall: 24000, maxCont: 12, onDelta });
    const retry = llm.parseJSON(text);
    if (ok(retry)) { json = retry; incomplete = false; }
  }

  if (ok(json)) {
    progress(96, `Draft complete — ${json.sections.length} sections. Formatting…`);
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research, maximum reasoning effort)'
      : 'Live web research via Anthropic web search (extended thinking, high effort)'];
    if (crawl.sources && crawl.sources.length) srcs.push(...crawl.sources);
    if (live.sources && live.sources.length) srcs.push(...live.sources);
    // Be explicit when the answer was salvaged from a cut-off generation, so a
    // partial result is never mistaken for a complete one.
    if (incomplete) {
      json.sections.push({
        heading: '⚠ Note on completeness',
        text: 'This agent produced more output than a single generation could hold, and the answer was reconstructed from a cut-off response. The sections above are genuine model output but the later ones may be incomplete. Use ReRun to regenerate this agent.'
      });
    }
    srcs.push(`Model: ${model} (context ${limits.context.toLocaleString()} tokens, output cap ${limits.maxOutput.toLocaleString()})`);
    if (trimmed.length) srcs.push(`Context trimmed to fit the model: ${trimmed.join(', ')}`);
    json.sections.push({ heading: 'Sources & method', bullets: srcs });
    return { data: json, mode: 'live', summary: json.summary || spec.title };
  }

  cancel.throwIfAborted();
  // Live-only: never emit placeholder output — surface a fixable reason.
  const why = llm.getLastError();
  // Graceful degradation — a full run must never break. The genuine no-key
  // config error already hard-stopped above; every other failure returns a valid,
  // honest, non-fabricated result so the chain completes. ReRun regenerates it.
  return {
    data: {
      summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
      sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return a usable result${why ? ` — ${why}` : ''}. To keep the run intact it returned nothing rather than anything fabricated — nothing here is invented. ReRun this agent once the cause (usually API credits or a transient network issue) clears; every other agent's output is unaffected.` }]
    },
    mode: 'degraded',
    summary: `${spec.title} — could not complete (degraded).`
  };
}

// ---- brief helpers used by agent instructions --------------------------------
const competitorsOf = p => (p.competitors && p.competitors.length ? p.competitors : ['the category leader', 'the closest challenger', 'the fastest-growing disruptor']);
const objectiveOf = p => p.objective && p.objective.trim() ? p.objective.trim() : 'build reach, engagement and community for the brand on Quora';
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the brand\'s core market';
const budgetOf = p => p.inorganic_budget && p.inorganic_budget.trim() ? p.inorganic_budget.trim() : 'an unstated budget — state clearly what you are assuming and price the plan in tiers';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';

// The strategy period as a sentence agents can use inline.
function periodOf(p) {
  const s = (p.period_start || '').trim(), e = (p.period_end || '').trim();
  if (s && e) {
    const days = Math.max(0, Math.round((new Date(e) - new Date(s)) / 86400000));
    return `${s} to ${e} (${days} days)`;
  }
  return 'the next 90 days';
}
function periodDays(p) {
  const s = (p.period_start || '').trim(), e = (p.period_end || '').trim();
  if (!s || !e) return 90;
  const d = Math.round((new Date(e) - new Date(s)) / 86400000);
  return Number.isFinite(d) && d > 0 ? d : 90;
}

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, presenceBlock, chainDirective, workflowDirective,
  SCHEMA_INSTRUCTION, PLATFORM_STANDARD, ANALYST_PREAMBLE,
  competitorsOf, objectiveOf, geoOf, budgetOf, categoryOf, periodOf, periodDays,
  bullets, text, table
};
