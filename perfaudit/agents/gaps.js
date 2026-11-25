// Agent 6 — Gap Analyzer. Consolidates every execution gap, prices it, and states what the
// performance team is lacking or getting wrong.
const F = require('./framework');

const SYSTEM = `You are the partner who writes the page of the audit the client actually reads. You take everything the specialists found, remove the duplication, price each problem in money or leads, and rank what to fix first. You are direct about people and process as well as campaigns, because most performance problems are team problems wearing campaign clothes — but you name behaviours and evidence, never individuals.`;

const instruction = (p) => `Consolidate the GAPS IN EXECUTION for ${p.brand} across the whole chain, and state what the performance team is lacking or getting wrong.

PART A — THE GAP REGISTER. Every distinct gap the chain found — strategy vs execution, targeting, funnel coverage, retargeting, creative/narrative, landing experience, measurement/tracking, budget allocation and pacing, optimisation cadence, competitive response, lead handling. De-duplicate: one row per gap. Table: # · Gap · Category · Evidence (named campaign / figure from the facts) · Found by (agent) · Cost (money, leads or efficiency — MEASURED or ESTIMATED with basis) · Severity (critical / high / medium / low).

PART B — WHAT IT COSTS IN TOTAL. The quantified cost of the gaps in the audit window: wasted spend (e.g. zero-outcome campaigns, spend above target CPL), leads forgone, and efficiency lost — with the arithmetic shown and each figure labelled measured or estimated. Do not double-count overlapping gaps.

PART C — WHAT THE PERFORMANCE TEAM IS LACKING OR GOING WRONG ON. The behaviours and capabilities behind the gaps: planning, audience building, creative testing, tracking, daily monitoring, reporting, speed of response, alignment with the strategy. Table: Shortfall · The evidence in the accounts · The consequence · What good looks like · How to close it (skill, process, tool or hire).

PART D — PRIORITY. Rank every gap by impact × ease. Table: Rank · Gap · Impact · Effort · Time to fix · Owner (role) · First action. Then the three gaps to fix this week, stated as instructions.`;

module.exports = {
  key: 'gaps',
  run: (p, prior, progress) => F.runAgent(
    { key: 'gaps', title: 'Gap Analyzer', system: SYSTEM, instruction }, p, prior, progress)
};
