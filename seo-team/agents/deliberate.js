// Composite deliberation for the SEO network — the Brain's region model applied
// to agent output.
//
// A single model asked a single question produces a single account, and its
// confidence in that account is a measure of its own fluency rather than of the
// account's truth. The Brain's answer is to make several genuinely different
// minds contribute, then have an executive JUDGE between them rather than
// average them. Three mechanisms are ported here:
//
//   1. PRE-DELIBERATION — before the agent writes, two other models are asked
//      what the hard parts are (analytical) and what is being missed (creative).
//      Their findings go into the agent's prompt as constraints it must satisfy.
//
//   2. ADVERSARIAL CRITIQUE — after the agent writes, a DIFFERENT model attacks
//      the output. It is not asked to be balanced; agreement from it is worthless.
//
//   3. EXECUTIVE REVISION — the agent's own model revises against the critique,
//      accepting what is right and rejecting what is not. It is the executive,
//      not a rubber stamp.
//
// DIVERGENCE HAS TO BE REAL. A model critiquing itself mostly agrees with itself,
// so each role is deliberately assigned a different model from the roster. That
// is the whole reason this produces information rather than an echo.
//
// EVERY function here is best-effort: on any failure it returns null and the
// caller proceeds exactly as it would have without this module. Nothing in this
// file can fail a run.
'use strict';

const llm = require('./llm');
const shape = require('./shape');
const { deliberationPool, costOf, nameFor } = require('./models');
const cognition = require('./cognition');

/* ---- region assignment ------------------------------------------------------

   The agent's own model is the executive. The other two roles are filled from
   the rest of the roster so the critique genuinely comes from a different mind —
   a model reviewing itself mostly agrees with itself.

   COST RULE: these two are chosen BY THE APP, so they come from the cheap pool
   only, cheapest first. They used to be drawn from the entire roster, which
   meant an automatic pick could land on GPT-5.6 Sol Pro — and since the critique
   resends the agent's whole output as its prompt, that one unrequested call cost
   more than the agent it was reviewing. Premium models remain selectable in the
   dropdown, where a person picks them deliberately and sees the price.

   Divergence is preserved: the pool has five models, the agent's own is excluded,
   and the pick rotates by agent so the network does not lean on a single critic. */
function regionsFor(agentKey) {
  const own = llm.modelFor(agentKey);
  const pool = deliberationPool();
  const others = pool.filter(id => id !== own);
  // Rotate the pick by agent so the whole network does not lean on one critic.
  const seed = [...agentKey].reduce((a, c) => a + c.charCodeAt(0), 0);
  // Fall back to the agent's own model only if the pool cannot supply anyone
  // else — a same-model critique is weak, but it is better than no review at all
  // and it never costs more than the agent already does.
  const pick = i => others.length ? others[(seed + i) % others.length] : own;
  return {
    executive: own,          // judges, writes, revises
    analytical: pick(0),     // stress-tests the reasoning
    creative: pick(1)        // attacks the framing, finds the blind spot
  };
}

// What the two automatic roles will cost for one agent — used in the progress
// line so the extra spend is stated rather than discovered.
const regionCostFor = agentKey => {
  const r = regionsFor(agentKey);
  return (costOf(r.analytical) || 0) + (costOf(r.creative) || 0);
};

// One call on a specific model, bypassing the per-agent binding. Returns text or
// null — never throws.
async function callOn(model, system, user, maxTokens = 2200) {
  try { return await llm.askModel(model, system, user, maxTokens); }
  catch { return null; }
}

/* ---- 1. pre-deliberation ---------------------------------------------------
   Two short, cheap passes that run BEFORE the expensive generation, and whose
   findings become constraints on it. This is where most of the quality comes
   from: it is far cheaper to tell the writer what the hard parts are than to
   have it produce 30k tokens and then discover it flattened them.             */

async function preDeliberate({ agentKey, title, brand, instruction, evidence = '', onProgress = () => {} }) {
  const r = regionsFor(agentKey);
  const brief = `TASK ABOUT TO BE PERFORMED for ${brand}:\n${String(instruction).slice(0, 4000)}` +
    (evidence ? `\n\nEVIDENCE AVAILABLE:\n${String(evidence).slice(0, 3000)}` : '');

  onProgress(24, 'Deliberating — two other models are stress-testing the approach before this agent writes (about 20 seconds).');
  const [analytical, creative] = await Promise.all([
    callOn(r.analytical,
      'You are the analytical region of a composite mind. You think slowly and refuse to be rushed. ' +
      'You are rigorous, sceptical, and comfortable saying a thing cannot be determined from what is ' +
      'available. You are NOT writing the deliverable — you are telling the writer where it will go wrong.',
      `${brief}\n\nBefore this is written, identify what is genuinely HARD about it:\n` +
      `- Which claims will be load-bearing, and what evidence does each actually require?\n` +
      `- Where will the available data NOT support a confident answer, so the writer must say [data needed] instead of guessing?\n` +
      `- What arithmetic or causal chain must be shown rather than asserted?\n` +
      `- What internal contradiction is this task likely to produce?\n\n` +
      `Answer in at most 10 tight bullets. No preamble. Be specific to this brand and task, not generic.`),
    callOn(r.creative,
      'You are the creative region of a composite mind — the part that refuses the first framing. ' +
      'You are contrarian by function, not temperament. Agreement from you is worthless.',
      `${brief}\n\nName what a competent-but-ordinary version of this deliverable will MISS:\n` +
      `- The angle nobody asks for but that changes the recommendation.\n` +
      `- The assumption everyone makes here that is probably wrong.\n` +
      `- The second-order effect that only shows up months later.\n` +
      `- The section that will be written generically and should not be.\n\n` +
      `At most 8 tight bullets. No preamble. Be specific to this brand and category.`)
  ]);

  if (!analytical && !creative) return null;
  const parts = [];
  if (analytical) parts.push(`WHERE THIS IS HARD (analytical pass — ${r.analytical}):\n${analytical.trim()}`);
  if (creative) parts.push(`WHAT AN ORDINARY VERSION WOULD MISS (divergent pass — ${r.creative}):\n${creative.trim()}`);

  return {
    regions: r,
    text: `DELIBERATION — two other minds examined this task before you began. Treat these as CONSTRAINTS you must satisfy, not suggestions. Where they identify a claim as unsupportable, write [data needed] rather than asserting it. Where they name something an ordinary version would miss, cover it explicitly.\n\n${parts.join('\n\n')}`,
    contributors: [analytical ? r.analytical : null, creative ? r.creative : null].filter(Boolean)
  };
}

/* ---- 2. adversarial critique ------------------------------------------------
   A different model attacks the finished output. It returns a verdict and, where
   it can, the specific checkable observation that would prove a claim wrong —
   a falsifier, not an opinion.                                                 */

function flatten(output, cap = 14000) {
  const out = [];
  if (output.summary) out.push(`SUMMARY: ${output.summary}`);
  for (const s of output.sections || []) {
    out.push(`\n## ${s.heading || ''}`);
    if (s.bullets) out.push(s.bullets.map(b => `• ${b}`).join('\n'));
    else if (s.text) out.push(s.text);
    else if (s.table) {
      out.push((s.table.columns || []).join(' | '));
      out.push(shape.table(s.table) ? shape.table(s.table).rows.slice(0, 25).map(r => r.join(' | ')).join('\n') : '');
    }
  }
  const t = out.join('\n');
  return t.length > cap ? t.slice(0, cap) + '\n…[truncated for review]' : t;
}

async function critique({ agentKey, title, output, instruction, onProgress = () => {} }) {
  const r = regionsFor(agentKey);
  onProgress(88, `Adversarial review — a different model is attacking the output (about 40 seconds).`);

  const text = await callOn(r.creative,
    'You are an adversarial reviewer whose only job is to find where a deliverable is wrong, ' +
    'overconfident, generic, or resting on an unverified assumption. You did not write it and you ' +
    'are not rewarded for agreeing. Do not be balanced. Do not restate it. Output raw JSON only.',
    `THE DELIVERABLE UNDER REVIEW:\n${flatten(output)}\n\n` +
    `WHAT IT WAS ASKED TO DO:\n${String(instruction).slice(0, 3000)}\n\n` +
    `Attack it. Specifically check:\n` +
    `- Any figure, ranking, date or benchmark stated as fact — is it evidenced, or invented?\n` +
    `- Any section that could have been written for any brand in any category (generic filler).\n` +
    `- Anything the task explicitly asked for that is missing or handled in one thin line.\n` +
    `- Internal contradictions between sections.\n` +
    `- Recommendations with no number, owner, or way to verify they worked.\n\n` +
    `Return STRICT JSON only, no prose, no fence. At most 6 findings, each one sentence:\n` +
    `{"findings":[{"section":"which section","problem":"what is wrong, one sentence","fix":"the specific correction"}],` +
    `"fabricationRisk":["any figure or claim that looks invented — quote it"],` +
    `"missing":["anything the task asked for that is absent"],` +
    `"verdict":"holds|shaky|broken"}`,
    2600);

  const parsed = llm.parseJSON(text || '');
  if (!parsed) return null;
  const arr = (v, n) => (Array.isArray(v) ? v : []).slice(0, n);
  return {
    critic: r.creative,
    findings: arr(parsed.findings, 6)
      .filter(f => f && f.problem)
      .map(f => ({
        section: String(f.section || '').slice(0, 160),
        problem: String(f.problem || '').slice(0, 400),
        fix: String(f.fix || '').slice(0, 400)
      })),
    fabricationRisk: arr(parsed.fabricationRisk, 6).map(s => String(s).slice(0, 300)),
    missing: arr(parsed.missing, 8).map(s => String(s).slice(0, 240)),
    verdict: ['holds', 'shaky', 'broken'].includes(parsed.verdict) ? parsed.verdict : 'shaky'
  };
}

/* ---- 3. executive revision --------------------------------------------------
   The agent's OWN model revises against the critique. It keeps authorship — it
   accepts what is right and rejects what is not, because a writer that accepts
   every criticism produces worse work than one that argues back.              */

async function revise({ agentKey, system, user, output, crit, onProgress = () => {} }) {
  if (!crit || !crit.findings.length && !crit.missing.length && !crit.fabricationRisk.length) return null;
  onProgress(92, 'The critic found material problems — regenerating the full deliverable to fix them. This repeats the long generation step.');

  const notes = [
    crit.findings.length ? `FINDINGS:\n${crit.findings.map(f => `- [${f.section}] ${f.problem} → ${f.fix}`).join('\n')}` : '',
    crit.fabricationRisk.length ? `POSSIBLE FABRICATION — verify or replace with [data needed]:\n${crit.fabricationRisk.map(s => `- ${s}`).join('\n')}` : '',
    crit.missing.length ? `MISSING FROM THE BRIEF:\n${crit.missing.map(s => `- ${s}`).join('\n')}` : ''
  ].filter(Boolean).join('\n\n');

  const text = await llm.deep(agentKey, system,
    `${user}\n\n=== YOUR DRAFT ===\n${flatten(output, 20000)}\n\n=== ADVERSARIAL CRITIQUE (verdict: ${crit.verdict}) ===\n${notes}\n\n` +
    `Revise your draft. You are the executive here, not a rubber stamp: accept each point where it is ` +
    `right and reject it where it is not — but if you reject one, the revised output must make plain why ` +
    `the original stands. Any figure flagged as possible fabrication must either be evidenced from the ` +
    `data you were given or replaced with [data needed]. Anything flagged missing must be added properly, ` +
    `not in one thin line.\n\nReturn the COMPLETE revised deliverable as valid JSON in the same shape as before — ` +
    `every section, not just the changed ones.`,
    { web: false, maxTokens: 32000, effort: 'high' }
  ).catch(() => ({ text: null }));

  let raw = text && text.text;
  if (raw && text.truncated) {
    const cont = await llm.continueFrom(agentKey, system, user, raw).catch(() => null);
    if (cont) raw = cont.text;
  }
  const revised = raw ? llm.parseJSON(raw) : null;
  // Only accept a revision that is at least as complete as what it replaces —
  // a "revision" that silently drops half the sections is a regression.
  if (revised && Array.isArray(revised.sections) &&
      revised.sections.length >= Math.floor((output.sections || []).length * 0.8)) {
    return revised;
  }
  return null;
}

module.exports = { regionsFor, preDeliberate, critique, revise, flatten, cognition };
