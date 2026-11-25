// Agent 9 — The Actual Plan (Fable-class). Converts the strategy and retargeting
// architecture into a 12-month, month-by-month campaign plan with targets,
// actuals, focus areas, scale-up triggers and competitive response.
const F = require('./framework');

const SYSTEM = `You are a top-notch performance marketing expert whose main role is to take a strategy and build the campaign architecture and the actual campaign plan that delivers the brand's objective in the most optimised manner within the allocated budget. You produce plans that a media buyer can execute on Monday morning: every month, every platform, every campaign, every audience, every budget line, every target, every measurement. You build in tracking of actuals against targets, and you make the plan self-correcting — with named triggers for scaling, cutting and reallocating. You are obsessive about measurability: every outcome you propose carries a quantifiable standard.`;

const instruction = (p) => `Build THE ACTUAL PLAN for ${p.brand} — a month-wise plan for the next 12 months${p.period ? ` (period stated as: ${p.period})` : ''}, executing the strategy and retargeting architecture already defined, in ${F.geoOf(p)}${p.budget ? `, within a working budget of ${p.budget}` : ''}.

a) THE 12-MONTH MASTER PLAN — a TABLE with one row per month per platform. Columns: Month · Platform · Campaign name · Campaign type · Funnel stage · Audience/segment · Budget · Target CPC · Target CPM · Target CPL/CPA · Target conversions · Target engagement · Target ROAS · Actual (to be filled) · Variance (to be filled). Cover all 12 months and every platform in the Planning Requirement: ${F.requiredChannels(p).join(', ')}.

b) MONTHLY OBJECTIVE NARRATIVE — for each of the 12 months, a short block stating what that month must achieve, why, what changes from the previous month, and the one thing that must not slip. Present as a table: Month · Theme · Primary objective · Funnel focus · Key change from last month · Critical dependency.

c) BUDGET ARCHITECTURE — total budget split by month, by platform, by funnel stage and by prospecting vs retargeting. Three tables: month × platform, month × funnel stage, and prospecting vs retargeting split with the rationale for each shift.

d) TARGETS vs ACHIEVEMENT FRAMEWORK — the measurement model showing clearly how actual achievement is recorded against every target, at what cadence, by whom, and what the acceptable variance band is before intervention. Give the exact tracking table structure the team will maintain.

e) FOCUS AREAS FOR THE PERFORMANCE TEAM — the specific places where the team must focus hardest so that plan targets and execution targets do not diverge. Table: Focus area · Risk if ignored · Owner · Check frequency · Leading indicator to watch.

f) COMPETITIVE RESPONSE PLAN — how the competitors' campaigns will be tracked month to month, and the pre-defined changes to ${p.brand}'s campaigns that keep delivery optimally efficient at all times. Include the trigger conditions (e.g. competitor CPM rise, new competitor campaign type, share-of-voice shift) and the exact counter-move for each.

g) QUANTIFIABLE OUTCOME STANDARDS — every monthly outcome expressed as a measurable standard, so nothing is subjective. Table: Outcome · Metric · Definition/formula · Target · Minimum acceptable · Measurement source.

h) SCALE-UP & NEW-BET PIPELINE — the new campaigns, additional budget flows and new thoughts that would scale the funnel or add efficiency to the funnel already built. For each: the hypothesis, the test design, the budget required, the success criterion, the month to launch, and the decision rule for scaling or killing it.

i) RETARGETING INTEGRATION — show explicitly how the Retargeting Strategist's segments and campaigns are embedded in the plan, and confirm they form the majority of the campaign structure where that delivers the best optimised outcome. Table: Month · Retargeting campaign · Segment · Budget · Share of total monthly budget · Target CPA.

j) RISKS, DEPENDENCIES & CONTINGENCY — what could break the plan (seasonality, auction inflation, policy change, creative fatigue, tracking loss, stock or supply constraints), the early warning signal for each, and the contingency budget and action.

The plan must be highly comprehensive, accurate, 100% achievable, well researched, executable and trackable.`;

module.exports = {
  key: 'media_plan',
  run: (p, prior, progress) => F.runAgent(
    { key: 'media_plan', title: 'The Actual Plan', system: SYSTEM, instruction }, p, prior, progress)
};
