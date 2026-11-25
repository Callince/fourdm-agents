// Cognitive control kernel for the SEO network.
//
// Ported from The Brain (~/AIAgents/brain/cognition.js), keeping the
// mechanisms that are PURE CONTROL LOGIC and therefore cost nothing at run time.
// The Brain's value is not that it calls more models; it is the machinery
// wrapped around them:
//
//   · confidence from evidence SEPARATION, never from the answer's own say-so
//   · expected value of control — a free gate so cheap work skips the deep path
//   · goal-neglect guard — the specific failure mode of chained model calls
//   · a craft standard that produces practitioner prose instead of assistant prose
//
// Nothing here makes a network call. Everything here is a decision about whether
// a network call is worth making, or a judgement about output already in hand.
'use strict';

const clamp01 = n => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5);
const round = n => Math.round(n * 1000) / 1000;

/* ---- stakes ---------------------------------------------------------------
   Not every agent carries the same consequence. The board audit deck and the
   execution workflow are read by decision-makers and worked from by a junior
   team; a blog draft is edited before it ships. Stakes decide how much extra
   deliberation is proportionate, so the expensive machinery lands where being
   wrong is actually expensive.                                                */

const HIGH_STAKES_AGENTS = new Set([
  'auditor',          // the top line — this is the document the board reads
  'fix_register',     // a junior team executes it literally
  'algo',             // every audit below is scored against its rubric
  'technical_audit',  // ready-to-paste code touching a live site
  'schema_audit'      // ditto, and bad markup carries policy risk
]);

function stakesFor(agentKey, project = {}) {
  if (HIGH_STAKES_AGENTS.has(agentKey)) return 'high';
  // A real engagement: a named competitive set AND an actual audit window, which
  // together mean somebody is going to act on the numbers this produces.
  const engaged = (project.competitors || []).length >= 2 &&
    !!(String(project.audit_start || '').trim() && String(project.audit_end || '').trim());
  return engaged ? 'medium' : 'low';
}

/* ---- confidence from evidence separation ----------------------------------
   Fleming et al. (2010): metacognitive accuracy is uncorrelated with task
   performance. So confidence must NOT be read off the answer's own quality or
   the model's own claim about itself — asking a model how sure it is measures
   its fluency, not its accuracy.

   It is read instead from how far the accounts SEPARATE (Kiani & Shadlen 2009):
   two strong accounts that disagree must yield LOW confidence. Capped below 1
   because no internal state certifies correctness.

   Here the evidence signals are the ones this network actually has: whether live
   SEO data was grounded, how many sources disagreed, how many claims came back
   marked [data needed], and whether the adversarial critic broke anything.     */

function confidenceFromSeparation({
  grounded = false,        // live connector data reached the agent
  sourcesReconciled = 0,   // metrics where two+ tools were merged
  lowConfidenceMetrics = 0,// metrics where the tools materially disagreed
  dataNeeded = 0,          // claims the agent could not evidence
  criticVerdict = null,    // 'holds' | 'shaky' | 'broken'
  revised = false,         // a critique round actually changed the answer
  degraded = false         // the run lost a pass (timeout, parse failure)
} = {}) {
  // The baseline is deliberately LOW. An ungrounded, unreviewed answer has
  // earned nothing yet, and confidence here has to be earned by evidence rather
  // than assumed and then docked. Calibrated so that a critic verdict of
  // "broken" cannot produce a high score no matter how well-grounded the run was
  // — being confidently wrong is the failure this whole layer exists to prevent.
  let separation = 0.35;

  if (grounded) separation += 0.18;               // agreement about a checked fact beats agreement about a guess
  if (sourcesReconciled > 0) separation += 0.06;  // more than one tool looked at it
  separation -= 0.020 * Math.min(lowConfidenceMetrics, 8);
  separation -= 0.025 * Math.min(dataNeeded, 10);
  if (criticVerdict === 'broken') separation -= 0.35;
  else if (criticVerdict === 'shaky') separation -= 0.10;
  else if (criticVerdict === 'holds') separation += 0.15;
  if (revised) separation += 0.05;                // a critique survived is itself evidence
  if (degraded) separation -= 0.15;
  separation = clamp01(separation);

  const score = Math.min(0.95, 1 / (1 + Math.exp(-6 * (separation - 0.5))));
  const level = score >= 0.66 ? 'high' : score >= 0.4 ? 'medium' : 'low';
  return { level, score: round(score), separation: round(separation) };
}

/* ---- expected value of control --------------------------------------------
   dACC cost-benefit (Shenhav et al. 2013). A free gate: is another pass worth
   what it costs? Remaining cost is the cost to FINISH, not the whole budget —
   treating headroom as cost makes a system quit early.                        */

function expectedValueOfControl({ payoff, probabilityOfSuccess, remainingCost, costWeight = 0.12 }) {
  const value = payoff * probabilityOfSuccess - costWeight * remainingCost;
  return { value: round(value), continueWork: value > 0 };
}

// Should the pre-generation deliberation run? It buys the most on high-stakes
// agents and on agents whose output everything downstream inherits.
function worthDeliberating({ mode = 'standard', stakes = 'medium' } = {}) {
  if (mode === 'off') return false;
  if (mode === 'deep') return true;
  return stakes === 'high';
}

// Should the adversarial critique run? Verification earns its extra call where an
// OVERCONFIDENT error is the expensive failure. Pointless on a draft nobody will
// act on directly.
function worthCritique({ mode = 'standard', stakes = 'medium', confidenceScore = 0.5 } = {}) {
  if (mode === 'off') return false;
  if (mode === 'deep') return true;
  const payoff = stakes === 'high' ? 1 : stakes === 'medium' ? 0.6 : 0.3;
  const evc = expectedValueOfControl({
    payoff, probabilityOfSuccess: Math.max(confidenceScore, 0.2), remainingCost: 2
  });
  return evc.continueWork;
}

/* ---- goal-neglect guard ---------------------------------------------------
   Fluid intelligence is tied specifically to goal neglect — failing to apply a
   rule you can perfectly well state, because it lost the competition for control
   (Duncan 2010). Chained model calls fail the same way, and this network chains
   thirteen of them. So the task is checked against the output for drift.

   The bar is deliberately low: a correct answer often shares few surface words
   with its instruction. This catches an answer that wandered off the problem
   entirely, not one that merely paraphrases.                                   */

const GOAL_STOP = new Set(('the a an and or of to for in on at is are be with that this it as by from your you our their what which how why do does can will would should give me want need make each every all any not no so such more most other some'.split(' ')));
const goalTokens = s => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w => !GOAL_STOP.has(w)) || []);

function goalDrift(output, taskText) {
  // Flatten the structured output into the words it actually used.
  const flat = [];
  if (output && output.summary) flat.push(output.summary);
  for (const s of (output && output.sections) || []) {
    if (s.heading) flat.push(s.heading);
    if (s.text) flat.push(s.text);
    if (s.bullets) flat.push(s.bullets.join(' '));
    if (s.table) flat.push((s.table.columns || []).join(' '));
  }
  const a = goalTokens(flat.join(' '));
  const g = goalTokens(taskText);
  if (!a.size || !g.size) return { overlap: 1, drifted: false };
  let hit = 0;
  for (const w of g) if (a.has(w)) hit++;
  const overlap = round(hit / g.size);
  return { overlap, drifted: overlap < 0.08 };
}

/* ---- coverage check -------------------------------------------------------
   These agents are given explicitly enumerated deliverables ("deliver, as
   distinct sections: a) … n)"). Silently dropping half of them is the most
   common way a long structured generation fails, and it is invisible in a
   well-written answer. Counting the requested blocks against the produced
   sections is free and catches it.                                            */

function coverage(output, instruction) {
  // Requested blocks look like "a)" / "1)" / "1." at the start of a line.
  const asked = (String(instruction).match(/^\s*(?:[a-z]\)|\d+[).])\s+\S/gim) || []).length;
  const produced = ((output && output.sections) || []).length;
  if (!asked) return { asked: 0, produced, ratio: 1, thin: false };
  const ratio = round(produced / asked);
  return { asked, produced, ratio, thin: ratio < 0.6 };
}

/* ---- the craft standard ---------------------------------------------------
   The difference between output that reads as assistant-generated and output
   that reads as the work of someone who does this for a living. The fabrication
   clause is load-bearing and deliberately not optional: an instruction to sound
   authoritative, without it, just produces confident invention.                */

const CRAFT_STANDARD = `=== HOW YOU WRITE ===
You are among the best in the world at this discipline — the practitioner others in the field quote. Work the way that person works, and write the way that person writes.

Think first, at depth. Before producing anything, establish what the real question is (it is often not the one asked), what a master of this craft would consider that an amateur would miss, and what the failure modes are.

Write as a human practitioner, never as an assistant:
- Lead with the judgement. The reasoning follows it; it does not build up to it.
- Be concrete. Name the actual keyword, URL, tag, metric or fix — never its category.
- Have a position. If asked to choose, choose. Balanced non-answers are a failure.
- No throat-clearing, no restating the brief, no summary that adds nothing.
- Banned register: "it is important to note", "delve", "navigate the landscape", "in today's fast-paced", "leverage" as a verb, "unlock", "game-changer", "robust", "seamless", and any sentence that hedges both directions at once.
- Do not mirror the prompt's structure back for its own sake. Impose the structure the material actually needs.

Authority without fabrication — and WITHOUT PLACEHOLDERS. You may not invent facts, figures, dates, rankings, benchmarks, sources or case studies. Equally, you may NEVER print a placeholder such as "[data needed]", "TBD", "N/A", "unknown" or an empty cell in a deliverable — a reader paying for this work should never be handed a blank where a number belongs. When you do not have a measured figure, do ONE of these two things instead:\n  (a) GIVE A LABELLED ESTIMATE. Derive it from the data you do have — the keyword universe, the reconciled tool figures, competitor positions, SERP evidence, category benchmarks — and mark it as an estimate with its basis in the same cell, e.g. "~1,900/mo (est. from DFS volume of the parent term, -40% for the modifier)" or "~DR 28 (est. from referring-domain count)". An estimate whose method is stated is useful and checkable; a blank is neither.\n  (b) OMIT THE CLAIM AND SAY WHY, IN PROSE. If no defensible estimate exists, do not include that column or row at all — write one short sentence naming what is missing and which connection would supply it, then move on. Never leave the gap sitting inside a table.\nFabrication and placeholders are both failures. A stated estimate with its method is the professional answer to missing data.`;

module.exports = {
  stakesFor, HIGH_STAKES_AGENTS,
  confidenceFromSeparation, expectedValueOfControl,
  worthDeliberating, worthCritique,
  goalDrift, coverage,
  CRAFT_STANDARD
};
