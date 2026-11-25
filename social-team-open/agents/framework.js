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

// Agents that get a live web-search tool. Same set as Social Team — re-exported
// from llm.js so there is exactly one source of truth for it.
const WEB_AGENTS = llm.WEB_AGENTS;

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p), demo(p, priorRuns) }
async function runAgent(spec, p, priorRuns, progress = () => {}) {
  progress(10, 'Assembling brief + prior outputs…');
  let ctxText = `${briefBlock(p)}\n\n${priorBlock(priorRuns)}`;

  const provider = llm.providerFor(spec.key);
  if (llm.hasKey(spec.key)) {
    const model = llm.modelFor(spec.key);
    // Best-effort live data (Apify / DataForSEO / Windsor); skipped without creds.
    let live = { text: '', sources: [] };
    if (data.configured()) {
      progress(18, 'Gathering live data…');
      try { live = await data.gatherContext(p, progress); }
    catch (e) { live = { text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }; }
      if (live.text) ctxText += `\n\nLIVE DATA (ground truth; cite directionally):\n${live.text}`;
    }
    // System = agent persona + analyst bar + Project Brain + attached context files.
    const brain = llm.getBrain();
    const ctxFiles = context.contextText(p.id);
    let system = `${spec.system}\n\n${ANALYST_PREAMBLE}`;
    if (brain) system += `\n\nPROJECT BRAIN (adhere strictly):\n${brain}`;
    if (ctxFiles) system += `\n\nATTACHED CONTEXT FILES for ${p.brand} (ground truth about the brand — use heavily):\n${ctxFiles}`;
    // Sequential-chain directive: comprehend ALL prior agents' work as one whole
    // before doing this agent's role, so context is carried forward faithfully.
    const chainDirective = (priorRuns && priorRuns.length)
      ? `SEQUENTIAL CHAIN — READ FIRST: Above are the complete outputs of every agent that ran before you. Before doing anything, read and fully absorb ALL of them together — their findings, decisions, content, context and implications — and form one coherent, total understanding of where this brand's strategy stands so far. Do NOT restate or duplicate their work. Then perform YOUR role as the next link, building directly on that combined context and staying consistent with every prior agent.\n\n`
      : '';
    const user = `${ctxText}\n\n${chainDirective}YOUR TASK:\n${spec.instruction(p)}\n\n${depthDirective(p)}\n${SCHEMA_INSTRUCTION}`;

    const web = WEB_AGENTS.has(spec.key);
    const ok = j => j && Array.isArray(j.sections) && j.sections.length;
    // Manual-Stop signal rides on the progress callback (set by the job runner).
    const signal = progress && progress.signal;
    const stopped = () => signal && signal.aborted;
    const STOP = new Error('Run stopped by user.');
    progress(32, web ? `Researching ${spec.title} live (${model} · ${provider})…` : `Analysing deeply — ${spec.title} (${model} · ${provider})…`);

    // 1) Deep call: extended reasoning + (for research agents) live web search.
    const dres = await llm.deep(spec.key, system, user, { web, maxTokens: 32000, effort: 'high', signal });
    if (stopped()) throw STOP;
    // Use the deep answer only if it completed (not cut off at max_tokens).
    let json = dres.truncated ? null : llm.parseJSON(dres.text);

    // 2) If deep was truncated / unavailable / unparseable, fall back to a
    //    stitched completion that continues until the JSON is complete — no
    //    truncation, full comprehensive output (a live model call, without web).
    if (!ok(json)) {
      progress(52, `Completing ${spec.title} on ${model}…`);
      const text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12, signal });
      if (stopped()) throw STOP;
      json = llm.parseJSON(text);
      // Last resort: repair the (partial) deep answer.
      if (!ok(json) && dres.text) json = llm.parseJSON(dres.text);
    }

    if (ok(json)) {
      progress(96, 'Formatting output…');
      const srcs = [];
      if (web) srcs.push(provider === 'anthropic' ? 'Live web research via Claude web search' : 'Live web research via OpenRouter web search plugin');
      if (live.sources && live.sources.length) srcs.push(...live.sources);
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
  }

  // Live-only: never fall back to demo (its output would not meet the objective).
  // Surface a clear, provider-specific reason so the user can fix the gap and re-run.
  if (!llm.hasKey(spec.key)) {
    const label = provider === 'openrouter' ? 'OpenRouter' : 'Anthropic';
    throw new Error(`No ${label} API key configured for this agent (${spec.title} runs on ${provider}). Add it in Settings to run live.`);
  }
  const why = llm.getLastError();
  throw new Error(why
    ? `Live run failed — ${why}`
    : `Live run failed — ${spec.title} did not return a usable response. Check your ${provider === 'openrouter' ? 'OpenRouter' : 'Anthropic'} API credits and try again.`);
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
  runAgent, briefBlock, priorBlock, SCHEMA_INSTRUCTION,
  platformsOf, competitorsOf, audienceOf, objectiveOf, geoOf, msgOf,
  bullets, text, table
};
