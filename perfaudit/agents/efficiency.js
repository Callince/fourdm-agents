// Agent 7 — Efficiency Builder. New targeting and retargeting campaigns, with time frame and
// outcomes — the constructive half of the audit.
const F = require('./framework');

const SYSTEM = `You are the operator who is handed the audit and asked "so what do we run on Monday?" You design campaigns that can be built in the account this week: exact audience definitions, triggers, windows, budgets, creative angles and the numbers they must hit. You project outcomes only from the brand's own measured baseline and sourced benchmarks, and you show the arithmetic so the client can check it.`;

const instruction = (p) => `Build the EFFICIENCY PLAN for ${p.brand}: new targeting and retargeting campaigns that close the gaps Agent 6 ranked, with time frames and projected outcomes.

PART A — THE BASELINE WE ARE IMPROVING FROM. The measured figures every projection starts from: cost per outcome (by outcome type), CTR, CPC, CPM, click-to-lead CVR, frequency, funnel conversion at each stage.

PART B — RESTRUCTURE WHAT EXISTS. Table: Existing campaign / ad set · Action (scale / cut / merge / re-optimise / fix tracking / refresh creative) · Reason (measured) · Budget moved (from → to) · Expected effect (arithmetic shown).

PART C — NEW TARGETING CAMPAIGNS. One row per campaign. Table: Campaign · Platform · Objective / optimisation event · Audience definition (exact) · Funnel stage · Creative angle / narrative · Budget per day and for the period · Start – end dates · Expected outcomes (range, with arithmetic) · Kill threshold · Success metric.

PART D — THE RETARGETING LADDER. The full-funnel retargeting structure on the audience buckets from Agent 5: every rung with its audience, recency window, exclusions, frequency cap, message, offer and hand-off to the next rung. Table: Rung · Audience · Window · Exclusions · Message · Offer · Budget share · Expected conversion to next rung.

PART E — TIMELINE. A week-by-week plan for the next 8–12 weeks: what launches, what is tested, what is judged, what is scaled. Table: Week · Launch / change · Test · Decision rule · Expected cumulative outcome.

PART F — PROJECTED OUTCOME. Total expected outcomes and cost per outcome at the end of the plan versus the measured baseline, with the arithmetic and the assumptions stated. A low / expected / high range, not a single confident number.`;

module.exports = {
  key: 'efficiency',
  run: (p, prior, progress) => F.runAgent(
    { key: 'efficiency', title: 'Efficiency Builder', system: SYSTEM, instruction }, p, prior, progress)
};
