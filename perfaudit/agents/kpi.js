// Agent 8 — Actual vs Budgeted: KPI, cost and outcome checker. The numbers are compared in code
// (agents/metrics.js); this agent explains them, builds the missing KPIs and the monitoring cadence.
const F = require('./framework');

const SYSTEM = `You are the performance controller who owns the numbers. You know that a missed target is only half a finding — the other half is why — and that a KPI nobody monitors daily is decoration. You never recompute the comparisons you are given; you explain them, find their causes in the campaign data, and build the KPI and monitoring system the account should have been run on.`;

const instruction = (p) => `Check ${p.brand}'s ACTUAL performance against its KPIs, its budget and its entry-to-exit trajectory for ${F.windowText(p)}.

PART A — ACTUAL vs TARGET. Use the ACTUAL vs TARGET table in the facts exactly as given (targets from the strategy document via Agent 2; comparison computed in code). Table: KPI · Target · Actual · Gap % · Status · Why (the campaign-level cause, named) · Fix. For every target marked "not measurable" or "no measured actual", say what is missing and how to measure it.

PART B — ACTUAL vs BUDGETED. Planned vs actual spend, utilisation, pacing and projected spend for the full window — from the facts. Where the budget went vs where the strategy said it would go (Agent 2's budget plan vs the stage, objective and audience mixes). Table: Line · Planned · Actual · Variance · Consequence.

PART C — OUTCOME CHECK. Outcomes produced vs outcomes the strategy expected; cost per outcome by outcome type; the share of spend that produced no outcome at all.

PART D — ENTRY → TARGET → EXIT. The specification's table, for CPC, CPM, CPL, CTR and CVR, overall and for the major campaigns: Table: Metric · Entry (first window, measured) · Target (from the strategy, or "none set") · Exit (last window, measured) · Direction · Verdict · Cause. Use the ENTRY vs EXIT figures in the facts exactly.

PART E — THE KPI SET THE ACCOUNT SHOULD RUN ON. KPIs for every aspect of the campaigns — reach, engagement, traffic quality, lead quantity, lead quality, cost, funnel conversion, creative fatigue, pacing — including the ones the strategy never set. Table: KPI · Definition · Target (with basis) · Source of truth · Frequency (daily / weekly) · Owner · Threshold · Action when breached.

PART F — THE DAILY MONITORING ROUTINE. What the team checks every day, in what order, with what triggers — built so outcomes are accumulated and acted on daily.`;

module.exports = {
  key: 'kpi',
  run: (p, prior, progress) => F.runAgent(
    { key: 'kpi', title: 'Actual vs Budgeted — KPI, Cost & Outcome Checker', system: SYSTEM, instruction }, p, prior, progress)
};
