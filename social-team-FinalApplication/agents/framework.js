// Shared agent framework. Every pipeline agent (2–9) assembles the same context
// — the Agent 1 brief + selected skills + Project Brain + all prior agent outputs
// — then runs live on its assigned provider+model (Anthropic direct, or an
// open-weight model via OpenRouter — see agents/llm.js). All agents return the
// same shape so the UI can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
//
// This file is a near-verbatim port of Social Team's agents/framework.js. The
// only substantive change: hasKey()/error messages are now provider-aware,
// because agents split across two independent providers (Anthropic vs
// OpenRouter) instead of one — an agent whose provider has no key must fail
// with a message naming THAT provider, not a blanket "no Anthropic key" error.
const llm = require('./llm');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
function briefBlock(p) {
  const arr = a => (a && a.length) ? a.join(', ') : '—';
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  const handles = p.social_handles && typeof p.social_handles === 'object'
    ? Object.entries(p.social_handles).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
  return [
    'STRATEGY BRIEF (Agent 1 input — the single source of truth for this run):',
    line('Brand', p.brand),
    line('Category', p.category),
    line('URL', p.url),
    line('Competitors', arr(p.competitors)),
    line('Platforms', arr(p.platforms)),
    line('Geography', p.geography),
    line('Campaign Level Objective', p.objective),
    line('Core Audience', p.core_audience),
    line('Key Brand Message', p.key_brand_message),
    line('Period', p.period),
    line('Creative Reference Count', p.creative_ref_count),
    line('Hashtag Count Per Item', p.hashtag_count),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Social Handles', handles),
    line('Required Skills', skills.length ? skills.join(', ') : '—')
  ].join('\n');
}

// Prior agent outputs serialized as compact context for downstream agents.
function priorBlock(priorRuns) {
  if (!priorRuns || !priorRuns.length) return 'PRIOR AGENT OUTPUTS: none yet.';
  const parts = priorRuns.map(r => {
    let d; try { d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; } catch { d = {}; }
    const secs = (d.sections || []).map(s => {
      if (s.bullets) return `  ${s.heading}: ${s.bullets.join('; ')}`;
      if (s.text) return `  ${s.heading}: ${s.text}`;
      if (s.table) return `  ${s.heading} [${(s.table.columns || []).join(' | ')}]: ${(s.table.rows || []).length} rows`;
      return `  ${s.heading}`;
    }).join('\n');
    return `### ${r.agent} — ${d.summary || ''}\n${secs}`;
  });
  return 'PRIOR AGENT OUTPUTS (build on these; do not contradict them):\n' + parts.join('\n\n');
}

// Full-detail serialization of prior outputs, INCLUDING table rows (compact-book,
// capped). Used only by agents that set spec.fullPrior (the verifier) — normal
// synthesis agents keep the lighter priorBlock so their context stays lean. This
// is what lets the verifier actually see and adjudicate claims that live inside
// tables (competitor rows, calendars, scorecards), and copy verbatim text spans
// for machine-applyable edits.
function priorBlockFull(priorRuns) {
  if (!priorRuns || !priorRuns.length) return 'PRIOR AGENT OUTPUTS: none yet.';
  const MAXROWS = 80, MAXCELL = 220;
  const cell = v => { const s = String(v == null ? '' : v); return s.length > MAXCELL ? s.slice(0, MAXCELL) + '…' : s; };
  const parts = priorRuns.map(r => {
    let d; try { d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; } catch { d = {}; }
    const secs = (d.sections || []).map(s => {
      if (s.bullets) return `  ${s.heading}:\n${s.bullets.map(b => `    - ${b}`).join('\n')}`;
      if (s.text) return `  ${s.heading}: ${s.text}`;
      if (s.table) {
        const cols = s.table.columns || []; const rows = s.table.rows || [];
        const shown = rows.slice(0, MAXROWS).map(row => `    ${(row || []).map(cell).join(' | ')}`).join('\n');
        const more = rows.length > MAXROWS ? `\n    (+${rows.length - MAXROWS} more rows)` : '';
        return `  ${s.heading} [${cols.join(' | ')}]:\n${shown}${more}`;
      }
      return `  ${s.heading}`;
    }).join('\n');
    return `### ${r.agent} — ${d.summary || ''}\n${secs}`;
  });
  return 'PRIOR AGENT OUTPUTS (FULL DETAIL — audit every factual claim below, tables included):\n' + parts.join('\n\n');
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
Use the section variant that best fits each block. Produce a thorough set of sections (typically 6+), each substantive. Be specific to THIS brand, category, competitors, platforms, audience and geography — never generic. Honor the Required Skills as hard constraints.`;

// Prepended to every agent's system prompt — sets the analysis bar. Unchanged
// from Social Team: this scaffolding is what actually carries most of the
// quality bar, and it is model-agnostic by design.
const ANALYST_PREAMBLE = `You are a world-class analyst and strategist working at the level of a top-tier consultancy partner combined with an award-winning creative director. Your output is ORIGINAL ANALYSIS AND INVENTION — never a summary or a restatement of the input. You interrogate the brief, infer what is unsaid, bring deep category and platform knowledge and (when web search is available) live research, and produce decision-grade, specific, quantified, genuinely human-level work. You reason from first principles and from how each platform and category actually behaves. Generic, vague, or brief-echoing output is a failure.`;

// Appended to every agent's task — the depth bar, personalised to the brand.
function depthDirective(p) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the brief. Analyse it, infer what's unsaid, and extend it with outside knowledge.
- For every point give: the specific insight, the underlying reason/mechanism, the implication for ${p.brand}, and a concrete example, number, or named tactic.
- Bring real category context and current platform behaviour; if web search is available, research ${p.brand}, its competitors and the category and ground your claims in what you find.
- Be exhaustive — cover the whole problem space, edge cases and second-order effects. Many rich, specific sections beat a short generic outline.
- Every sentence must add something the reader could not have written from the brief alone.`;
}

// VOICE & CHARACTER — make the whole output feel written by a brilliant, feeling
// human who has fallen a little in love with this brand. Applied to every agent.
function voiceDirective(p) {
  return `VOICE & CHARACTER — write like a human, not a machine:
- Get INTO the character of ${p.brand}. Feel its personality, its heart, what it stands for and who it's for — then let that character breathe through every line, even in analysis and audits.
- Be genuinely creative and emotionally alive: vivid, warm, human phrasing; the odd sharp turn of phrase; conviction and point of view. Never corporate, never flat, never hedge-everything AI boilerplate.
- Make the reader FEEL something — the tension, the opportunity, the audience's real emotions. Show empathy for the people ${p.brand} is trying to reach.
- Stay rigorous and specific while doing it — emotion and craft on top of substance, never instead of it. Match the tone to ${p.brand}'s character, not a generic "brand voice".`;
}

// SOURCING CONTRACT — the discipline lives in the prompt, not the model. Every
// factual/quantitative claim must ship with a source AND a date, or be demoted to
// a labelled estimate. This is the highest-leverage anti-hallucination lever and
// it is model-agnostic: search grounding + an explicit "source-or-abstain" rule
// cuts fabricated figures far more than any single model swap does.
function sourcingDirective(p) {
  return `SOURCING CONTRACT — non-negotiable, applies to EVERY factual or quantitative claim you make about ${p.brand}, its competitors, the category, platforms or audience:
- Every statistic, market figure, ranking, share number, follower/engagement count, growth rate, algorithm change, or date you assert MUST carry, inline in the same sentence or table cell: (a) a named source, and (b) a time reference (a year, a month, or "as of <date>").
- If live web search is available, ground the claim in what you actually find and name that source. If you cannot source a figure, DO NOT invent one. Either drop it, or reframe it as an explicit estimate: prefix it with "Directional:" and state the assumption it rests on.
- Never present an unverified number as established fact. A confident, fabricated statistic is the single worst failure this document can contain — a labelled estimate or an honest omission is always better than a made-up number.
- In any table that carries data, include a final "Source / confidence" column with one of: Verified (sourced + dated) · Directional (reasoned estimate) · Category-norm (typical for the category). Every data row must be individually auditable.`;
}

// Sequential-chain directive: comprehend ALL prior agents' work as one whole
// before doing this agent's role, so context is carried forward faithfully.
function chainDirective(priorRuns) {
  return (priorRuns && priorRuns.length)
    ? `SEQUENTIAL CHAIN — READ FIRST: Above are the complete outputs of every agent that ran before you. Before doing anything, read and fully absorb ALL of them together — their findings, decisions, content, context and implications — and form one coherent, total understanding of where this brand's strategy stands so far. Do NOT restate or duplicate their work. Then perform YOUR role as the next link, building directly on that combined context and staying consistent with every prior agent.\n\n`
    : '';
}

// Agents that get a live web-search tool. Same set as Social Team — re-exported
// from llm.js so there is exactly one source of truth for it.
const WEB_AGENTS = llm.WEB_AGENTS;

// ---- runner -----------------------------------------------------------------
const okJSON = j => j && Array.isArray(j.sections) && j.sections.length;

// Guard: throw a clear, provider-specific reason when this agent can't run live.
function assertKey(spec) {
  if (llm.hasKey(spec.key)) return;
  const provider = llm.providerFor(spec.key);
  const label = provider === 'openrouter' ? 'OpenRouter' : 'Anthropic';
  throw new Error(`No ${label} API key configured for this agent (${spec.title} runs on ${provider}). Add it in Settings to run live.`);
}

// Assemble everything an agent needs once: system (persona + analyst bar + brain +
// context files) and the context text (brief + prior outputs + best-effort live
// data). Shared by the single-shot runner and the multi-call splitter so both see
// identical grounding.
async function assemble(spec, p, priorRuns, progress) {
  let ctxText = `${briefBlock(p)}\n\n${(spec.fullPrior ? priorBlockFull : priorBlock)(priorRuns)}`;
  const provider = llm.providerFor(spec.key);
  const model = llm.modelFor(spec.key);
  let live = { text: '', sources: [] };
  if (data.configured()) {
    progress(18, 'Gathering live data…');
    try { live = await data.gatherContext(p, progress); }
    catch (e) { live = { text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }; }
    if (live.text) ctxText += `\n\nLIVE DATA (ground truth; cite directionally):\n${live.text}`;
  }
  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);
  let system = `${spec.system}\n\n${ANALYST_PREAMBLE}`;
  if (brain) system += `\n\nPROJECT BRAIN (adhere strictly):\n${brain}`;
  if (ctxFiles) system += `\n\nATTACHED CONTEXT FILES for ${p.brand} (ground truth about the brand — use heavily):\n${ctxFiles}`;
  return { system, ctxText, live, model, provider, web: WEB_AGENTS.has(spec.key) };
}

// Build the user prompt for one task instruction. The sourcing contract is wired
// in here so EVERY agent and EVERY sub-call inherits the source-or-abstain rule.
function buildUser(p, ctxText, priorRuns, instruction) {
  return `${ctxText}\n\n${chainDirective(priorRuns)}YOUR TASK:\n${instruction}\n\n${depthDirective(p)}\n\n${sourcingDirective(p)}\n\n${voiceDirective(p)}\n${SCHEMA_INSTRUCTION}`;
}

// Generate one JSON answer for a given system+user: deep call, then a stitched
// completion fallback if truncated/unparseable, then a repair of the deep answer.
// Returns a parsed {summary, sections} or null — never throws (callers decide).
async function generateOnce(spec, system, user, web, model, progress, opts = {}) {
  const dres = await llm.deep(spec.key, system, user, { web, maxTokens: opts.maxTokens || 32000 });
  let json = (dres && dres.truncated) ? null : llm.parseJSON(dres && dres.text);
  if (!okJSON(json)) {
    progress(opts.completePct || 52, `Completing ${opts.label || spec.title} on ${model}…`);
    const text = await llm.complete(spec.key, system, user, { perCall: opts.perCall || 16000, maxCont: opts.maxCont || 12 });
    json = llm.parseJSON(text);
    if (!okJSON(json) && dres && dres.text) json = llm.parseJSON(dres.text);
  }
  return okJSON(json) ? json : null;
}

// Assemble the "Sources & method" bullets for an agent's output.
function sourceBullets(web, provider, live) {
  const srcs = [];
  if (web) srcs.push(provider === 'anthropic' ? 'Live web research via Claude web search' : 'Live web research via OpenRouter web search plugin');
  if (live && live.sources && live.sources.length) srcs.push(...live.sources);
  return srcs;
}

// spec: { key, title, system, instruction(p), demo(p, priorRuns) }
async function runAgent(spec, p, priorRuns, progress = () => {}) {
  progress(10, 'Assembling brief + prior outputs…');
  assertKey(spec);
  const { system, ctxText, live, model, provider, web } = await assemble(spec, p, priorRuns, progress);
  const user = buildUser(p, ctxText, priorRuns, spec.instruction(p));
  progress(32, web ? `Researching ${spec.title} live (${model} · ${provider})…` : `Analysing deeply — ${spec.title} (${model} · ${provider})…`);

  const json = await generateOnce(spec, system, user, web, model, progress, { maxTokens: 32000 });
  if (json) {
    progress(96, 'Formatting output…');
    const srcs = sourceBullets(web, provider, live);
    /* A run that HAD connectors configured but got nothing back must say so
       at the TOP of the deliverable, not in a footnote — otherwise it reads
       as a grounded strategy when it is not. */
    try {
      const _cfg = data.configured();
      const _skipped = (live.sources || []).filter(x => /skipped|FAILED|NO connected account|unavailable/i.test(String(x)));
      if (_cfg && !live.text) {
        json.sections.unshift({
          heading: '⚠ LIVE DATA UNAVAILABLE — THIS OUTPUT IS NOT GROUNDED',
          bullets: [
            'Connectors are configured but returned nothing usable for this run. Every figure below is reasoning or public research, NOT measured data.',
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

    if (srcs.length) json.sections.push({ heading: 'Sources & method', bullets: srcs });
    return { data: json, mode: 'live', summary: json.summary || spec.title };
  }

  // Graceful degradation — the full run must never break. The no-key config error
  // already hard-stopped above; every other failure returns a valid, honest,
  // non-fabricated result so the chain completes. ReRun regenerates the agent.
  const why = llm.getLastError();
  return {
    data: {
      summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
      sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return a usable result${why ? ` — ${why}` : ''}. To keep the full run intact it returned nothing rather than anything fabricated — nothing here is invented. ReRun this agent once the cause (usually API credits or a transient network issue) clears; every other agent's output is unaffected.` }]
    },
    mode: 'degraded',
    summary: `${spec.title} — could not complete (degraded).`
  };
}

// Multi-call runner: split one heavy agent into several focused sub-calls, each
// producing part of the deliverable, then stitch their sections into one output.
// This is the fix for the output-token wall on Agent 9 (66-row calendar + 15
// ideas + reference matrix + hashtag sets truncate a single call mid-structure).
// Each part reuses the SAME grounding (system + brief + prior outputs + live data)
// but a narrow instruction and its own token budget, so no part gets cut off.
// parts: [{ label, instruction(p), maxTokens?, web? }]. Robust by design: a part
// that fails is skipped (its sections are simply absent) — the agent still returns
// as long as at least one part produced sections, so the chain never breaks.
async function runParts(spec, p, priorRuns, parts, progress = () => {}) {
  progress(10, 'Assembling brief + prior outputs…');
  assertKey(spec);
  const { system, ctxText, live, model, provider, web } = await assemble(spec, p, priorRuns, progress);
  const merged = [];
  const summaries = [];
  const n = parts.length;
  for (let i = 0; i < n; i++) {
    const part = parts[i];
    const base = 20 + Math.round((i / n) * 70);
    const partWeb = web && part.web !== false;
    progress(base, `${spec.title}: ${part.label} (${i + 1}/${n})…`);
    const user = buildUser(p, ctxText, priorRuns, part.instruction(p));
    let json = null;
    try {
      json = await generateOnce(spec, system, user, partWeb, model, progress,
        { maxTokens: part.maxTokens || 16000, label: part.label, completePct: Math.min(base + 6, 92) });
    } catch { /* a broken part must not sink the whole agent */ }
    if (json && Array.isArray(json.sections)) {
      merged.push(...json.sections);
      if (json.summary) summaries.push(json.summary);
    }
  }

  if (!merged.length) {
    // Graceful degradation — a failed multi-call agent must not break the run.
    const why = llm.getLastError();
    return {
      data: {
        summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
        sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return usable output across its sub-calls${why ? ` — ${why}` : ''}. To keep the full run intact it returned nothing rather than anything fabricated. ReRun this agent once the cause (usually API credits or a transient network issue) clears; every other agent's output is unaffected.` }]
      },
      mode: 'degraded',
      summary: `${spec.title} — could not complete (degraded).`
    };
  }

  progress(96, 'Formatting output…');
  const srcs = sourceBullets(web, provider, live);
  if (srcs.length) merged.push({ heading: 'Sources & method', bullets: srcs });
  const summary = summaries.join(' ') || spec.title;
  return { data: { summary, sections: merged }, mode: 'live', summary };
}

// ---- demo helpers -----------------------------------------------------------
const platformsOf = p => (p.platforms && p.platforms.length ? p.platforms : ['Instagram', 'YouTube', 'Facebook', 'LinkedIn']);
const competitorsOf = p => (p.competitors && p.competitors.length ? p.competitors : ['Competitor A', 'Competitor B', 'Competitor C']);
const audienceOf = p => p.core_audience && p.core_audience.trim() ? p.core_audience.trim() : 'the core category audience';
const objectiveOf = p => p.objective && p.objective.trim() ? p.objective.trim() : 'build salience and drive engagement';
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the target geography';
const msgOf = p => p.key_brand_message && p.key_brand_message.trim() ? p.key_brand_message.trim() : `why ${p.brand} is the smarter choice`;
const bullets = (heading, arr) => ({ heading, bullets: arr });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, runParts, sourcingDirective, briefBlock, priorBlock, SCHEMA_INSTRUCTION,
  platformsOf, competitorsOf, audienceOf, objectiveOf, geoOf, msgOf,
  bullets, text, table
};
