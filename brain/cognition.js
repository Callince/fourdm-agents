// The Brain — cognitive control kernel.
//
// A faithful port of the mechanisms in brain-engine (Architecture Spec v0.1,
// Fourth Dimension, 25 Jul 2026) — the parts that are pure control logic and
// therefore cost NOTHING at run time. The spec's ten stages are each an LLM
// call; running them literally would add ten round-trips to every request, which
// is the opposite of fast and cheap. So what is ported here is the machinery the
// spec wraps around the model, not the round-trips:
//
//   · affect as policy      pressure from stakes×time sets how hard to think
//   · confidence from        confidence read from how much the regions DIVERGE,
//     evidence separation     never from the winning answer's own say-so
//   · expected value of      a free stop/continue check, so low-stakes work does
//     control                 not pay for the deep path
//   · goal-neglect guard     the task is re-asserted and drift is checked, the
//                             specific failure that defeats chained model calls
//   · calibration            stated confidence vs the rating that comes back,
//                             scored by Brier
//
// Every formula, threshold and cap here matches the spec. Where the spec cites
// evidence, the citation is kept in the comment so the reason survives.
'use strict';

/* ---- affect: control variables, not feelings -----------------------------
   Acute pressure hands behaviour from reflective (model-based) control to
   habitual (cached) control (Arnsten 2009). Modelled as a hard mode switch at a
   threshold, exactly as the spec does. This is not simulated emotion; it is a
   scalar that measurably changes the branching.                              */

const PRESSURE_HABIT_THRESHOLD = 0.7;
const FRUSTRATION_RESTRUCTURE_THRESHOLD = 0.6;
const UNCERTAINTY_HELP_THRESHOLD = 0.55;

const clamp01 = n => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5);
const round = n => Math.round(n * 1000) / 1000;

// Stakes × time scarcity → pressure. Stakes and deadline are usually not stated
// in a chat message, so they are inferred: urgency words and an explicit "high
// stakes / for a client / board" register raise stakes; "now / today / asap /
// by <time>" raises time scarcity.
function initialAffect({ text = '', stakes = null, deadlineMinutes = null } = {}) {
  const t = String(text).toLowerCase();

  const stakeScore = stakes === 'high' ? 0.8 : stakes === 'medium' ? 0.5 : stakes === 'low' ? 0.2
    : /\b(board|ceo|client|pitch|launch|legal|revenue|budget|crisis|urgent|make or break|high stakes|deadline)\b/.test(t) ? 0.7
    : /\b(quick|just|simple|fyi|casual|rough)\b/.test(t) ? 0.3
    : 0.5;

  const timeScarcity = deadlineMinutes != null
    ? (deadlineMinutes <= 15 ? 1 : deadlineMinutes <= 60 ? 0.7 : deadlineMinutes <= 480 ? 0.4 : 0.2)
    : /\b(now|right now|asap|immediately|today|this hour|in \d+ ?(min|minutes|hours?))\b/.test(t) ? 0.85
    : /\b(this week|tomorrow|end of day|eod)\b/.test(t) ? 0.5
    : 0.3;

  const pressure = clamp01(0.5 * stakeScore + 0.5 * timeScarcity);
  return {
    uncertainty: 0.5,
    pressure,
    frustration: 0,
    curiosity: 0.5,
    effortSpent: 0,
    mode: pressure >= PRESSURE_HABIT_THRESHOLD ? 'habitual' : 'reflective'
  };
}

// Translate the control variables into an actual policy — the part that makes
// affect load-bearing rather than ornamental. Under pressure the system drops to
// shallower simulation, fewer candidates, narrower association and cached
// precedent, and SAYS SO. That is the documented stress response, made visible.
function affectPolicy(a) {
  const warnings = [];
  let simulationDepth = 3, candidateCount = 4, associativeBreadth = 0.6, preferCachedPrecedent = false;

  if (a.mode === 'habitual') {
    simulationDepth = 1; candidateCount = 2; associativeBreadth = 0.25; preferCachedPrecedent = true;
    warnings.push('Working under pressure — leaning on what is already known and thinking shallower. ' +
      'This is the documented stress response, not a fault; genuinely novel angles may be missed here.');
  }
  if (a.uncertainty > 0.7) { candidateCount += 2; warnings.push('High uncertainty — widening the options rather than committing early.'); }
  if (a.frustration >= FRUSTRATION_RESTRUCTURE_THRESHOLD) {
    associativeBreadth = Math.max(associativeBreadth, 0.85);
    warnings.push('Impasse — reframing the problem is worth more than trying harder at the same framing.');
  }
  if (a.curiosity > 0.7) warnings.push('High curiosity — retaining incidental material at higher weight.');

  return { mode: a.mode, simulationDepth, candidateCount, preferCachedPrecedent, associativeBreadth, warnings };
}

/* ---- confidence from evidence separation ---------------------------------
   Fleming et al. (2010): metacognitive accuracy is UNCORRELATED with task
   performance and sits in different tissue. So confidence must not be read off
   the winning answer's quality or the model's own say-so. It is read from the
   separation between competing accounts (Kiani & Shadlen 2009): two strong
   answers that disagree must yield LOW confidence, and it is capped below 1
   because no internal state certifies correctness.                           */

function confidenceFromSeparation({
  regionCount = 0,     // how many specialist regions actually answered
  disagreements = 0,   // how many material conflicts the executive had to resolve
  unverified = 0,      // claims asserted without retrieved evidence behind them
  grounded = false,    // did live research / tools return real data
  degraded = false     // did the deliberation lose regions (timeout, outage)
} = {}) {
  // Separation starts high and is eroded by every sign the accounts did not
  // converge or the answer rests on air. Grounding in retrieved data restores
  // some, because agreement about a checked fact is worth more than agreement
  // about a guess.
  let separation = 0.6;
  separation -= 0.15 * disagreements;
  separation -= 0.08 * unverified;
  if (grounded) separation += 0.2;
  if (degraded) separation -= 0.2;
  if (regionCount <= 1) separation -= 0.1;   // one voice is not a consensus
  separation = clamp01(separation);

  // Logistic on separation, matching the spec's shape and 0.95 ceiling.
  const score = Math.min(0.95, 1 / (1 + Math.exp(-6 * (separation - 0.25))));
  const level = score >= 0.66 ? 'high' : score >= 0.4 ? 'medium' : 'low';
  return { level, score: round(score), separation: round(separation) };
}

/* ---- expected value of control -------------------------------------------
   dACC cost-benefit (Shenhav et al. 2013): is the payoff worth the effort left
   to finish? Used here as a free gate so a low-stakes, already-confident answer
   does not pay for an extra deep pass. Remaining cost is the cost to FINISH, not
   the whole remaining budget — treating headroom as a cost makes a system quit
   early, a real bug the spec calls out.                                       */

function expectedValueOfControl({ payoff, probabilityOfSuccess, remainingCost, costWeight = 0.12 }) {
  const value = payoff * probabilityOfSuccess - costWeight * remainingCost;
  return { value: round(value), continueWork: value > 0 };
}

// Should the standalone adversarial-verify pass run? Verification earns its one
// extra call on high-stakes, committed answers — where an OVERCONFIDENT error is
// the expensive failure (the spec's whole point about myside bias). It is
// pointless on casual chat, and it adds little to an answer already flagged soft,
// so both are skipped to keep the token cost off routine work.
function worthVerifying({ mode = 'deliberate', stakes = 'medium', pressure = 0.5,
                          matched = [], confidenceScore = 0.5 } = {}) {
  if (mode === 'reflex') return false;                 // one-pass replies are not decisions
  if (mode === 'execute') return confidenceScore >= 0.35;   // the flagship workflow always earns it

  // Choosing a heavy-reasoning path IS the stakes signal: a deliberate/deep/
  // comprehensive run is already several regions and several seconds (comprehensive
  // is a whole decompose+integrate), so the one extra adversarial call is
  // proportionate, and these are exactly the substantive answers worth breaking.
  // Skip only when the answer is already flagged soft.
  if (mode === 'deliberate' || mode === 'deep' || mode === 'comprehensive') return confidenceScore >= 0.4;

  // Focused / anything shorter: verify only when the stakes are otherwise real —
  // high pressure, or a known brand/client in play — and never on hedged answers.
  const highStakes = stakes === 'high' || pressure >= 0.6 || (matched && matched.length > 0);
  return highStakes && confidenceScore >= 0.4;
}

// Should the extra, expensive deliberation step run at all? Yes when stakes are
// real or the answer is not yet separated; no when it is low-stakes and already
// clear. This is the token/latency saver.
function worthDeepPass({ stakes = 'medium', confidence = 0.5 } = {}) {
  const payoff = stakes === 'high' ? 1 : stakes === 'medium' ? 0.6 : 0.3;
  const evc = expectedValueOfControl({
    payoff,
    probabilityOfSuccess: Math.max(confidence, 0.2),
    remainingCost: 3            // an extra region round + a critique
  });
  // Continue when the payoff justifies it OR confidence is still poor.
  return { deep: evc.continueWork || confidence < 0.5, evc };
}

/* ---- goal-neglect guard --------------------------------------------------
   Fluid intelligence is tied specifically to goal neglect — failing to apply a
   rule you can perfectly well state, because it lost the competition for control
   (Duncan 2010, 2013). Chained model calls fail the same way. The task is
   re-asserted before synthesis and the output is checked for drift after. The
   default is lexical and blunt; what matters is that SOME check runs.         */

const GOAL_STOP = new Set(('the a an and or of to for in on at is are be with that this it as by from your you our their what which how why do does can will would should give me want need make'.split(' ')));
const goalTokens = s => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w => !GOAL_STOP.has(w)) || []);

function goalDrift(answer, goalFrame) {
  const a = goalTokens(answer), g = goalTokens(goalFrame);
  if (!a.size || !g.size) return { overlap: 1, drifted: false };
  let hit = 0; for (const w of g) if (a.has(w)) hit++;
  const overlap = round(hit / g.size);
  // A correct answer often shares few surface words with the question, so the
  // bar is deliberately low: this catches an answer that has wandered off the
  // problem entirely, not one that merely paraphrases.
  return { overlap, drifted: overlap < 0.08 };
}

/* ---- calibration ---------------------------------------------------------
   Expertise alone does not produce calibration; repeated scored prediction with
   feedback does (the spec's ledger). This app already collects that feedback as
   star ratings — a rating of 4-5 is an outcome of 1 (right), 1-2 is 0 (wrong),
   3 is discarded as ambiguous. Brier scores the stated confidence against it.  */

function ratingToOutcome(rating) {
  const r = Number(rating);
  if (r >= 4) return 1;
  if (r <= 2) return 0;
  return null;                 // 3/5 is "usable but not what I wanted" — no signal
}

function brier(records) {
  const scored = records.filter(r => r.outcome === 0 || r.outcome === 1);
  if (!scored.length) return null;
  const sum = scored.reduce((s, r) => s + Math.pow(r.predicted - r.outcome, 2), 0);
  return round(sum / scored.length);
}

// Positive means systematically overconfident.
function calibrationBias(records) {
  const scored = records.filter(r => r.outcome === 0 || r.outcome === 1);
  if (!scored.length) return null;
  const mp = scored.reduce((s, r) => s + r.predicted, 0) / scored.length;
  const mo = scored.reduce((s, r) => s + r.outcome, 0) / scored.length;
  return round(mp - mo);
}

module.exports = {
  PRESSURE_HABIT_THRESHOLD, FRUSTRATION_RESTRUCTURE_THRESHOLD, UNCERTAINTY_HELP_THRESHOLD,
  initialAffect, affectPolicy,
  confidenceFromSeparation,
  expectedValueOfControl, worthDeepPass, worthVerifying,
  goalDrift,
  ratingToOutcome, brier, calibrationBias
};
