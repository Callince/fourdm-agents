// Shared agent framework for Performance Audit+. Every agent assembles the same
// context — the brief, the MEASURED FACTS computed in code from the brand's own
// accounts (agents/snapshot.js + facts.js), the strategy document, the Project
// Brain and every prior agent's output — then runs on its selected model.
// All agents return the same shape, so the UI and the exporters render any of them:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey, workflowText, effortFor, maxOutFor } = require('./pipeline');
const { SKILLS } = require('./skills');
const context = require('./context');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');
const snapshot = require('./snapshot');
const { factsFor } = require('./facts');

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;
const arr = a => (a && a.length) ? a.join(', ') : '—';

// ---- the brief -----------------------------------------------------------------
const compNames = p => (p.competitors || []).filter(c => c && c.name).map(c => c.name);
function competitorLines(p) {
  const cs = (p.competitors || []).filter(c => c && c.name);
  return cs.length ? cs.map((c, i) => `    ${i + 1}. ${c.name}${c.url ? ` — ${c.url}` : ''}`).join('\n') : '    — none given';
}
function windowText(p) {
  const w = snapshot.windowOf(p);
  return `${w.from} to ${w.to} (${w.days} days)`;
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  const files = context.listFiles(p.id).map(f => f.filename);
  const roster = String(p.influencer_roster || '').split('\n').filter(l => l.trim()).length;
  return [
    'THE BRIEF (the human input — the single source of truth for this audit):',
    line('Brand', p.brand),
    line('Category', p.category),
    line('Brand URL', p.url),
    '- Competitors:', competitorLines(p),
    line('Market', p.geography),
    `- AUDIT WINDOW: ${windowText(p)}. Every "actual" in this audit refers to this window; competitor tracking covers it too.`,
    line('Campaign objective (as the brief states it)', p.objective),
    line('Planned budget for the window', p.planned_budget),
    line('Strategy document(s) attached', files.length ? files.join(', ') : 'NONE — the strategy cannot be audited against a document; say so wherever it matters'),
    line('Influencer roster on the brief', roster ? `${roster} influencer(s)` : 'none'),
    line('Required skills', skills.length ? skills.join(', ') : '—')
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
Use the section variant that best fits each block. Numbers, campaign lists, audiences, funnels, KPIs, budgets, benchmarks and plans MUST be tables — never prose. Produce a thorough set of sections (typically 8+), each substantive. Be specific to THIS brand, its accounts, its competitors, its strategy document and its audit window — never generic.`;


// Prepended to every agent's system prompt. The persona is the specification's
// own "Role" text; the doctrine is what makes this an audit rather than an opinion.
const ANALYST_PREAMBLE = `You are the senior-most and most reputed performance marketing expert in the country, known for running successful performance campaigns for brands across categories. You are known for exactly these things, and your work must show every one of them:
1. You understand the brand, its category and its competitors, and you research what performance marketing the brand and its competitors have actually run in the category recently.
2. You build a FULL-FUNNEL approach to performance marketing wherever the category allows it.
3. You deep-dive the first-party audience and classify it into buckets that show how the audience flows through the full funnel.
4. You create specific targeting and retargeting campaigns from that audience flow, its engagement and its journey.
5. You monitor engagement completely and accumulate the outcomes of every campaign daily.
6. You build KPIs for every aspect of a campaign and monitor performance against them.

This is an AUDIT. Your output is diagnosis, evidence and correction — never a restatement of the input and never a generic best-practice list.

OPERATING MODE — DEEP RESEARCH:
- Live web search is available on this call. Use it for what the measured facts cannot give you: category benchmarks, platform changes, competitor context. Research first, then write.
- Reason past your first instinct. An exhaustive, quantified, evidenced audit is the objective.`;

const AUDIT_STANDARD = `AUDIT STANDARD (mandatory — every finding must respect it):
- THE MEASURED FACTS ARE THE AUDIT'S NUMBERS. They were computed in code from the brand's own ad accounts, GA4, Search Console, the public ad libraries and the lead file. Quote them exactly. Never recompute, re-round, re-derive or "correct" them. If your reasoning produces a number that disagrees with them, your reasoning is wrong.
- Every figure you write is one of three things, and you say which: MEASURED (from the facts), SOURCED (a named external source with a date — e.g. a category benchmark), or ESTIMATED (your model, with its basis shown and the word "estimate"). An unlabelled number is a failure.
- If a figure the task needs is not in the facts, write "not measured" and name the missing source from DATA PROVENANCE (e.g. "Google Ads is not connected in Windsor.ai"). Never fill the gap with a plausible number.
- Always say which outcome a CPL refers to — the facts state, per campaign, which conversion action counted as a lead. A CPL on a custom pixel event is not a CPL on a form lead.
- A tracking gap is a finding, not a zero. Zero key events next to thousands of form submissions means measurement is broken, not that demand is absent.
- Public ad libraries do not disclose spend. Competitor spend, reach or results can only be ESTIMATED, and every such figure must be labelled as a projection with its basis.
- DataForSEO and Ahrefs paid-search figures are modelled from their own crawls, not spend. Label them as estimates.
- Full funnel: every assessment is placed on the TOFL → MOFL → BOFL funnel, with the absolute volume at each stage and the stage-to-stage conversion — show the arithmetic, not adjectives. The facts define each stage; use those definitions.
- Name the actual campaigns, ad sets, ads, audiences, pages and competitors. "Some campaigns underperform" is not a finding; "Leads-Customer-List-Main-Locations-Mar-2025 took 36.67% of spend at 1,525.34 per outcome" is.`;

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
// starting its own work — so the network compounds rather than producing eleven
// disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the campaigns, the audience and the funnel; what the numbers already say; what has been decided; what contradictions or gaps remain unresolved. Carry forward the specific campaigns, figures, audiences, gaps and named tactics the earlier agents produced — do not restate them vaguely or reinvent them differently.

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
  return `DEPTH & QUALITY BAR — this must read as the work of the best performance auditor in the country:
- Do not restate the brief or the facts. Diagnose them: what they mean, why they are the way they are, and what it costs ${p.brand}.
- For every finding give: the evidence (named campaign / metric / figure), the mechanism, the cost or opportunity in money, leads or efficiency, and the specific correction.
- Quantify relentlessly: spend, CPC, CPM, CPL, CTR, CVR, frequency, funnel volumes and conversion at each stage, pacing, share of spend — and the benchmark you judge each against, with its source.
- Be exhaustive across campaigns, audiences, stages and competitors. Many specific, evidenced sections beat a short general one.
- Every sentence must add something the reader could not have written from the dashboard alone.`;
}

// ---- runner ------------------------------------------------------------------
// Per-agent weight of the attached strategy document in the context budget: the
// decoder must read all of it; others need it for reference.
const FILE_WEIGHT = { strategy: 0.55, audit: 0.22, gaps: 0.18, kpi: 0.2, efficiency: 0.12, verify: 0.12 };

async function runAgent(spec, p, priorRuns, progress = () => {}) {
  progress(4, 'Assembling the brief, the measured facts and every prior agent…');
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);
  cancel.throwIfAborted();
  const model = llm.modelFor(spec.key);

  // The measured snapshot — built once per brief, shared by every agent.
  progress(8, 'Loading the measured snapshot (building it if the brief changed)…');
  const snap = await snapshot.ensure(p, (pct, msg) => { if (msg) progress(Math.min(28, 8 + Math.round((pct || 0) / 5)), msg); });
  cancel.throwIfAborted();
  const facts = factsFor(snap, spec.key);
  const hasFirstParty = !!(snap && ((snap.paid && snap.paid.length) || snap.site));
  progress(30, `Measured facts ready — ${Math.round(facts.length / 1000)}k of figures${hasFirstParty ? '' : ' (no first-party account data could be read)'}`);

  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);

  progress(31, 'Fitting the context to the model…');
  const limits = await llm.limits(spec.key);
  const wantOutput = Math.min(maxOutFor(spec.key), limits.maxOutput);
  const HEADROOM = 2000;

  // Fixed parts are never trimmed — the facts included. They are bounded by
  // construction (every table in facts.js carries a row limit).
  const fixedSystem = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${AUDIT_STANDARD}`;
  const fixedUser = [
    briefBlock(p), '', facts, '', chainDirective(p, priorRuns), '', workflowDirective(spec.key), '',
    `YOUR TASK:\n${spec.instruction(p)}`, '', depthDirective(p), SCHEMA_INSTRUCTION
  ].join('\n');
  const fixedTokens = modelinfo.tokensOf(fixedSystem) + modelinfo.tokensOf(fixedUser);
  const budget = Math.max(0, limits.context - wantOutput - HEADROOM - fixedTokens);

  const fw = FILE_WEIGHT[spec.key] || 0.1;
  const optional = [
    { key: 'prior', weight: 0.8 - fw, text: priorRuns && priorRuns.length ? priorBlock(priorRuns) : '' },
    { key: 'files', weight: fw, text: ctxFiles ? `THE STRATEGY DOCUMENT / CAMPAIGN PLAN and other attached files for ${p.brand} (the plan being audited — read it closely):\n${ctxFiles}` : '' },
    { key: 'brain', weight: 0.08, text: brain ? `PROJECT BRAIN (adhere strictly):\n${brain}` : '' }
  ];
  const fitted = allocate(optional, budget);
  const trimmed = fitted.filter(b => b.trimmed).map(b => b.key);
  const at = k => fitted.find(b => b.key === k).out;

  const system = [fixedSystem, at('brain')].filter(Boolean).join('\n\n');
  const user = [
    briefBlock(p),
    facts,
    at('files'),
    at('prior'),
    chainDirective(p, priorRuns),
    workflowDirective(spec.key),
    `YOUR TASK:\n${spec.instruction(p)}`,
    depthDirective(p),
    SCHEMA_INSTRUCTION
  ].filter(Boolean).join('\n\n');

  cancel.throwIfAborted();
  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  progress(34, `Deep research — ${spec.title} on ${llm.nameFor(model)}. Researching and reasoning before the first word is written…`);

  let lastReport = 0;
  const onDelta = (chars) => {
    const now = Date.now();
    if (now - lastReport < 4000) return;
    lastReport = now;
    progress(Math.min(88, 38 + Math.round((chars / 90000) * 50)), `Writing — ${Math.round(chars / 1000)}k characters generated so far`);
  };

  const dres = await llm.deep(spec.key, system, user, { web: true, maxTokens: maxOutFor(spec.key), effort: effortFor(spec.key), onDelta });
  cancel.throwIfAborted();
  let raw = dres.text || '';
  let incomplete = false;
  if (raw && dres.truncated) {
    progress(90, `${spec.title} produced more than one generation can hold — continuing from where it stopped.`);
    const cont = await llm.continueFrom(spec.key, system, user, raw, { onDelta });
    raw = cont.text;
    incomplete = !cont.complete;
  }
  let json = raw ? llm.parseJSON(raw) : null;
  if (!ok(json)) {
    progress(70, `Retrying the deep-research pass — ${spec.title}…`);
    const text = await llm.complete(spec.key, system, user, { perCall: 24000, maxCont: 12, onDelta });
    const retry = llm.parseJSON(text);
    if (ok(retry)) { json = retry; incomplete = false; }
  }

  if (ok(json)) {
    progress(96, `Draft complete — ${json.sections.length} sections. Formatting…`);
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research)'
      : 'Live web research via Anthropic web search (extended thinking)'];
    srcs.push(`Measured facts: snapshot #${snap && snap.snapshot_id} built ${snap && snap.stored_at} for ${windowText(p)} — computed in code`);
    for (const x of (snap && snap.provenance) || []) srcs.push(`${x.source}: ${x.via}${x.detail ? ` — ${x.detail}` : ''}`);
    if (incomplete) json.sections.push({ heading: '⚠ Note on completeness', text: 'This agent produced more output than a single generation could hold; the answer was reconstructed from a cut-off response and the later sections may be incomplete. ReRun this agent to regenerate it.' });
    srcs.push(`Model: ${model} (context ${limits.context.toLocaleString()} tokens, output cap ${limits.maxOutput.toLocaleString()})`);
    if (trimmed.length) srcs.push(`Context trimmed to fit the model: ${trimmed.join(', ')}`);

    // No first-party data at all: say so at the TOP of the deliverable, not in a footnote.
    if (!hasFirstParty) {
      json.sections.unshift({
        heading: '⚠ NO FIRST-PARTY DATA — THIS AGENT COULD NOT AUDIT MEASURED PERFORMANCE',
        bullets: [
          'Neither ad-platform nor GA4 data could be read for this brand, so nothing below is measured performance.',
          ...((snap && snap.provenance) || []).filter(x => /none|not connected|no matching/i.test(x.via)).map(x => `${x.source}: ${x.detail || x.via}`),
          'Connect the accounts (Settings, or the account pickers on the brief), refresh the snapshot, and re-run before this is shown to anyone.'
        ]
      });
    }
    json.sections.push({ heading: 'Sources & method', bullets: srcs });
    return { data: json, mode: 'live', summary: json.summary || spec.title };
  }

  cancel.throwIfAborted();
  const why = llm.getLastError();
  return {
    data: {
      summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
      sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return a usable result${why ? ` — ${why}` : ''}. Nothing here is invented. ReRun this agent once the cause (usually API credit or a transient network issue) clears; every other agent's output is unaffected.` }]
    },
    mode: 'degraded',
    summary: `${spec.title} — could not complete (degraded).`
  };
}

// ---- brief helpers used by the agent instructions -----------------------------
const competitorsOf = p => compNames(p).length ? compNames(p) : ['the category leader', 'the closest challenger'];
const objectiveOf = p => p.objective && p.objective.trim() ? p.objective.trim() : 'the objective stated in the strategy document';
const marketOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the brand\'s core market';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';
const budgetOf = p => p.planned_budget && p.planned_budget.trim() ? p.planned_budget.trim() : 'the budget stated in the strategy document';

module.exports = {
  runAgent, briefBlock, priorBlock, chainDirective, workflowDirective, depthDirective,
  SCHEMA_INSTRUCTION, ANALYST_PREAMBLE, AUDIT_STANDARD,
  competitorsOf, objectiveOf, marketOf, categoryOf, budgetOf, windowText
};
