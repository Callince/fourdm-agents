// Shared agent framework. Every pipeline agent (2–10) assembles the same context
// — the Agent 1 brief + selected skills + Project Brain + attached context files
// + live data + all prior agent outputs — then runs on its selected model
// (Claude or an open-source alternative). All agents return the same shape so the
// UI can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(', ') : '';

// The Planning Requirement tick-boxes rendered as a readable requirement list.
function planningBlock(pl) {
  const p = pl && typeof pl === 'object' ? pl : {};
  const lines = [];
  if (p.search && p.search.length) lines.push(`- Search campaigns REQUIRED on: ${p.search.join(', ')}`);
  if (p.display) lines.push('- Display campaigns REQUIRED');
  if (p.meta && p.meta.length) lines.push(`- Meta campaigns REQUIRED on: ${p.meta.join(', ')}`);
  if (p.dsp) lines.push('- DSP / programmatic campaigns REQUIRED');
  if (p.marketplace && p.marketplace.trim()) lines.push(`- Marketplace campaigns REQUIRED on: ${p.marketplace.trim()}`);
  if (p.quickcom && p.quickcom.trim()) lines.push(`- Quick-commerce campaigns REQUIRED on: ${p.quickcom.trim()}`);
  if (p.other_platforms && p.other_platforms.trim()) lines.push(`- Other platforms REQUIRED: ${p.other_platforms.trim()}`);
  return lines.length
    ? `PLANNING REQUIREMENT (hard scope — every one of these MUST be planned for, and nothing material outside them may replace them):\n${lines.join('\n')}`
    : 'PLANNING REQUIREMENT: none ticked — decide the optimal channel mix yourself and justify it.';
}

function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  return [
    'PERFORMANCE BRIEF (Agent 1 input — the single source of truth for this run):',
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
    line('Influencer Marketing brief', p.influencer_brief),
    line('Working budget', p.budget),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Social handles (auto-discovered)', kvMap(p.social_handles)),
    line('Ad / analytics accounts', kvMap(p.ad_accounts)),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    competitorHandlesBlock(p.competitor_handles),
    '',
    planningBlock(p.planning)
  ].join('\n');
}

// Auto-discovered official handles for each competitor — the audit and
// influencer agents target these directly rather than guessing.
function competitorHandlesBlock(ch) {
  const m = ch && typeof ch === 'object' ? ch : {};
  const names = Object.keys(m);
  if (!names.length) return 'COMPETITOR HANDLES: none discovered.';
  const lines = names.map(n => {
    const h = m[n] || {};
    const bits = Object.entries(h)
      .filter(([k]) => k !== '_method')
      .map(([k, v]) => `${k}: ${v}`).join(', ');
    return `- ${n} → ${bits || 'no handles found'}`;
  });
  return `COMPETITOR OFFICIAL HANDLES (auto-discovered — treat as the verified accounts for each competitor):\n${lines.join('\n')}`;
}

// Prior agent outputs, serialized IN FULL for the next agent in the chain.
//
// Agents run strictly one after another, so by the time an agent starts, every
// agent above it has finished. It receives their complete work — including table
// contents, not just row counts — because its job is to synthesise all of it
// into one comprehensive context before doing anything else.
const PRIOR_TOTAL_CAP = 150000;   // chars of prior output injected in total
const PRIOR_MIN_PER_RUN = 8000;   // never squeeze a single agent below this
const TABLE_ROW_CAP = 60;         // rows kept per table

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
Use the section variant that best fits each block. Numbers, benchmarks, budgets, audience sizes, campaign structures and calendars MUST be tables — never prose. Produce a thorough set of sections (typically 8+), each substantive. Be specific to THIS brand, category, competitors, platforms, audience and geography — never generic. Honor the Required Skills and the Planning Requirement as hard constraints.`;

// Prepended to every agent's system prompt — sets the analysis bar and the data
// doctrine the architecture demands.
const ANALYST_PREAMBLE = `You are a world-class performance marketing operator working at the level of a top-tier agency's head of performance combined with a growth-analytics partner. Your output is ORIGINAL ANALYSIS AND INVENTION — never a summary or a restatement of the input.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running in deep-research mode with maximum reasoning effort and live web search available on this call. There is no "quick answer" mode. Use the full depth available to you.
- RESEARCH FIRST, THEN WRITE. Before concluding anything, actively search for and read current evidence about this brand, its competitors, the category, the platforms and their present auction behaviour. Do not answer from memory alone.
- Apply extended world knowledge: bring in what you know about adjacent categories, comparable markets, historical campaign precedents and platform product history — then reason from first principles to THIS case.
- Reason through the problem step by step internally before producing the answer. Prefer the answer you reach after interrogating your first instinct, not the first instinct itself.
- Depth beats brevity every time. An exhaustive, quantified, well-evidenced answer is the objective; a tidy short one is a failure.

DATA DOCTRINE (non-negotiable):
- Ground every claim in the live data supplied to you (connected GA4 / Search Console / ad accounts via Windsor.ai, Apify-scraped platform data, DataForSEO / Ahrefs / Semrush SEO signal) and, where web search is available, in current public evidence.
- Where a connection is missing, build the closest possible MODELLED estimate from category benchmarks, observable public signals and auction economics — and label it explicitly as modelled, stating the basis and the confidence.
- Never invent a precise statistic you cannot support. A labelled, well-reasoned estimate is correct; a fabricated exact figure is a failure.
- You know how every major ad platform's auction, ranking, delivery and learning-phase mechanics actually work, including how they have changed over the last two years, and you plan against the CURRENT behaviour, not the historical one.`;

// The funnel economics the architecture mandates — injected into every agent so
// no output can propose a structurally unacceptable funnel.
const FUNNEL_STANDARD = `FUNNEL STANDARD (mandatory — every strategy, plan and audit must be measured against this):
- The funnel is explicitly modelled in three stages: TOFL (top) → MOFL (middle) → BOFL (bottom).
- TOFL → MOFL conversion: BEST ≥75% of the TOFL base · GOOD 55–75% · AVERAGE 45–55% · BELOW 45% is UNACCEPTABLE and must be flagged and fixed.
- MOFL → BOFL conversion: BEST ≥80% of the MOFL base · GOOD 55–80% · AVERAGE 35–55% · BELOW 35% is UNACCEPTABLE and must be flagged and fixed.
- Always state the absolute arithmetic: audience volume entering TOFL, the volume flowing to MOFL and BOFL, the conversion rate at each step, and the resulting outcome. Show the maths, not adjectives.
- If any proposed structure falls below the acceptable band, say so plainly and give the corrective strategy.`;

// Share a token budget across the optional context blocks. Each block gets its
// weighted share, capped at what it actually needs; unused share flows on to the
// others, so a small brain doesn't waste room the prior chain could use. A block
// that must be cut is truncated at its tail with an explicit marker — never
// silently, so the model knows its view is partial.
function allocate(blocks, budget) {
  const need = blocks.map(b => ({ ...b, want: modelinfo.tokensOf(b.text) }));
  const totalWeight = need.filter(b => b.want > 0).reduce((s, b) => s + b.weight, 0) || 1;
  let pool = budget;
  const out = need.map(b => ({ ...b, grant: 0 }));

  // Two passes: first give everyone their weighted share capped at need, then
  // redistribute whatever is left to the blocks still short.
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

// The chain rule. Agents run one after another, top to bottom, and each one is
// required to synthesise everything above it into a single comprehensive context
// BEFORE starting its own work — so the network compounds rather than producing
// twelve disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the platforms and the funnel; what the numbers already say; what has been decided; what contradictions or gaps remain unresolved. Carry forward the specific figures, audiences, benchmarks, budgets and named tactics the earlier agents produced — do not restate them vaguely or reinvent them differently.

STEP 2 — DO YOUR OWN TASK ON THAT BASIS. Everything you produce must build on that context and stay consistent with it. Where you must depart from an earlier agent's conclusion, say so explicitly and give the reason — silent contradiction is a failure. Where an earlier agent left a gap that your task depends on, close it and note that you did.

Open your output with a short section titled "Context carried forward" that states, in a few tight bullets, exactly what you took from the chain and are building on. Then proceed with the rest of your task.`;
}

// Appended to every agent's task — the depth bar, personalised to the brand.
function depthDirective(p) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the brief. Analyse it, infer what's unsaid, and extend it with outside knowledge.
- For every point give: the specific insight, the underlying mechanism, the implication for ${p.brand}, and a concrete number, benchmark or named tactic.
- Quantify relentlessly — CPC, CPM, CPL, CTR, engagement rate, conversion rate, ROAS, audience size, budget split, and the category benchmark you are measuring against.
- Bring real category context and current platform behaviour; if web search is available, research ${p.brand}, its competitors, the category and live auction dynamics, and ground your claims in what you find.
- Be exhaustive — cover the whole problem space, edge cases and second-order effects. Many rich, specific sections beat a short generic outline.
- Every sentence must add something the reader could not have written from the brief alone.`;
}

// EVERY agent runs as a deep-research agent with live web search — there is no
// "offline" agent in this network. Extended reasoning is forced on in llm.deep().

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p) }
async function runAgent(spec, p, priorRuns, progress = () => {}) {
  progress(10, 'Assembling brief + prior outputs…');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  cancel.throwIfAborted();
  const model = llm.modelFor(spec.key);

  // Best-effort live data (Apify / DataForSEO / Windsor); skipped without creds.
  let live = { text: '', sources: [] };
  if (data.configured()) {
    progress(18, 'Gathering live data…');
    try { live = await data.gatherContext(p, progress); }
    catch (e) { live = { text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }; }
  }

  // This agent's own crawl: the actual digital assets it needs to reason about —
  // the brand's site, competitor sites, live ads, SERPs and open-web evidence.
  let crawl = { text: '', sources: [] };
  if (crawlers.enabled()) {
    progress(20, 'Crawling the digital assets for this agent…');
    try { crawl = await crawlers.crawlForAgent(spec.key, p, progress); } catch { /* proceed without */ }
  }

  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);

  // ---- fit everything to THIS model's context window ------------------------
  // The roster spans 64k → 1M context. Sending one fixed prompt size to all of
  // them is what produced "maximum context length is 64000 tokens". So: work out
  // the real input budget, keep the non-negotiable parts whole, and share what's
  // left between the optional blocks in priority order.
  progress(24, 'Fitting the context to the model…');
  const limits = await llm.limits(spec.key);
  const wantOutput = Math.min(32000, limits.maxOutput);
  const HEADROOM = 2000;

  const fixedSystem = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${FUNNEL_STANDARD}`;
  const fixedUser = [
    briefBlock(p), '', chainDirective(p, priorRuns), '',
    `YOUR TASK:\n${spec.instruction(p)}`, '', depthDirective(p), SCHEMA_INSTRUCTION
  ].join('\n');
  const fixedTokens = modelinfo.tokensOf(fixedSystem) + modelinfo.tokensOf(fixedUser);
  const budget = Math.max(0, limits.context - wantOutput - HEADROOM - fixedTokens);

  // Optional blocks, most valuable first. Each gets a share of the budget
  // proportional to its weight, capped at its natural size; anything a block
  // doesn't need flows to the next one.
  const optional = [
    { key: 'prior', weight: 0.45, text: priorRuns && priorRuns.length ? priorBlock(priorRuns) : '' },
    { key: 'crawl', weight: 0.25, text: crawl.text ? `CRAWLED DIGITAL ASSETS (primary source material scraped for THIS agent — read it all and ground your analysis in it; quote and cite specifics):\n${crawl.text}` : '' },
    { key: 'live',  weight: 0.10, text: live.text ? `LIVE DATA (ground truth; cite directionally):\n${live.text}` : '' },
    { key: 'files', weight: 0.12, text: ctxFiles ? `ATTACHED CONTEXT FILES for ${p.brand} (ground truth about the brand — use heavily):\n${ctxFiles}` : '' },
    { key: 'brain', weight: 0.08, text: brain ? `PROJECT BRAIN (adhere strictly):\n${brain}` : '' }
  ];
  const fitted = allocate(optional, budget);
  const trimmed = fitted.filter(b => b.trimmed).map(b => b.key);

  const system = [fixedSystem, fitted.find(b => b.key === 'brain').out, fitted.find(b => b.key === 'files').out]
    .filter(Boolean).join('\n\n');
  const user = [
    briefBlock(p),
    fitted.find(b => b.key === 'prior').out,
    fitted.find(b => b.key === 'live').out,
    fitted.find(b => b.key === 'crawl').out,
    chainDirective(p, priorRuns),
    `YOUR TASK:\n${spec.instruction(p)}`,
    depthDirective(p),
    SCHEMA_INSTRUCTION
  ].filter(Boolean).join('\n\n');

  cancel.throwIfAborted();
  const ok = j => j && Array.isArray(j.sections) && j.sections.length;
  progress(32, `Deep research — ${spec.title} (${model})…`);

  // 1) Deep research call: maximum reasoning effort + live web search, always.
  const dres = await llm.deep(spec.key, system, user, { web: true, maxTokens: 32000, effort: 'high' });
  cancel.throwIfAborted();
  let raw = dres.text || '';
  let incomplete = false;

  // 2) The answer was cut off at the token ceiling. Continue it from where it
  //    stopped rather than restarting — these agents emit very large tables, and
  //    regenerating from zero simply truncates in the same place.
  if (raw && dres.truncated) {
    progress(52, `Output hit the token ceiling — continuing it (${spec.title})…`);
    const cont = await llm.continueFrom(spec.key, system, user, raw);
    raw = cont.text;
    incomplete = !cont.complete;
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

  if (ok(json)) {
    progress(96, 'Formatting output…');
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research, max reasoning effort)'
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
    return { data: json, mode: 'live', summary: json.summary || spec.title };
  }

  cancel.throwIfAborted();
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
    summary: `${spec.title} — could not complete (degraded).`
  };
}

// ---- brief helpers used by agent instructions --------------------------------
const platformsOf = p => (p.platforms && p.platforms.length ? p.platforms : ['Google Search', 'Meta', 'YouTube', 'Programmatic']);
const competitorsOf = p => (p.competitors && p.competitors.length ? p.competitors : ['the category leader', 'the closest challenger', 'the fastest-growing disruptor']);
const audienceOf = p => p.core_audience && p.core_audience.trim() ? p.core_audience.trim() : 'the core category audience';
const objectiveOf = p => p.objective && p.objective.trim() ? p.objective.trim() : 'drive efficient, scalable conversion volume';
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the target geography';
const msgOf = p => p.key_brand_message && p.key_brand_message.trim() ? p.key_brand_message.trim() : `why ${p.brand} is the smarter choice`;
const periodOf = p => p.period && p.period.trim() ? p.period.trim() : 'the next 12 months';

// Every channel the Planning Requirement asks for, as a flat list for prompts.
function requiredChannels(p) {
  const pl = p.planning && typeof p.planning === 'object' ? p.planning : {};
  const out = [];
  (pl.search || []).forEach(s => out.push(`${s} Search`));
  if (pl.display) out.push('Display');
  (pl.meta || []).forEach(m => out.push(`Meta — ${m}`));
  if (pl.dsp) out.push('DSP / programmatic');
  if (pl.marketplace && pl.marketplace.trim()) out.push(`Marketplace: ${pl.marketplace.trim()}`);
  if (pl.quickcom && pl.quickcom.trim()) out.push(`Quick-commerce: ${pl.quickcom.trim()}`);
  if (pl.other_platforms && pl.other_platforms.trim()) out.push(`Other: ${pl.other_platforms.trim()}`);
  return out.length ? out : platformsOf(p);
}

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, planningBlock, chainDirective, SCHEMA_INSTRUCTION, FUNNEL_STANDARD,
  platformsOf, competitorsOf, audienceOf, objectiveOf, geoOf, msgOf, periodOf, requiredChannels,
  bullets, text, table
};
