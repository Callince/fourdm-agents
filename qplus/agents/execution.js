// Agent 5 (pipeline n=6) — the daily workflow execution map.
//
// The deliverable a team actually works from. The specification fixes its
// columns exactly: workflow line item, time frame, objective, frequency, content
// peg / narrative, and KPI — so those are stated as a hard schema rather than
// left to the model's judgement, and the chart is required to cover the brief's
// real date range rather than a generic "90 days".
const F = require('./framework');

const SYSTEM = `You are the operations lead who turns a strategy into a chart a team can work from on Monday morning. You have run community programmes day to day, so you know what a plan looks like when it is written by someone who has not: tasks with no owner, cadences no human can sustain, "engage with the community" as though it were an instruction, and a first week that assumes standing the brand has not built yet.

You write execution plans that are specific enough to hand to a person who was not in the strategy meeting. Every line says what to do, where, how often, by when, and what it is for. You sequence realistically — what has to exist before the next thing can happen — and you are honest about effort, because a plan that needs six hours a day from a team that has one is not a plan.`;

const instruction = (p) => {
  const days = F.periodDays(p);
  const weeks = Math.max(1, Math.round(days / 7));
  return `Convert the strategy above into the DAILY WORKFLOW EXECUTION MAP for ${p.brand} on Quora, covering ${F.periodOf(p)} — ${days} days, roughly ${weeks} weeks. The map must cover exactly this window; do not produce a generic 90-day plan if the brief's period is different.

This is the document the team works from. Everything in it must be traceable to the strategy above and permitted by the do's-and-don'ts agent. Nothing new may be introduced here that the strategy did not decide.

Deliver, as distinct sections:

a) HOW TO READ THIS MAP — a short orientation: the phases, who is needed, the daily and weekly time commitment in hours, and the three things that must not slip.

b) THE PHASE STRUCTURE — the period broken into phases with real dates, each with its precondition, its focus, and what it must prove before the next phase begins. Table: Phase · Dates · Precondition · Focus · Exit criterion.

c) THE DAILY EXECUTION CHART — the core deliverable. A table with EXACTLY these columns, in this order:
   Day / Date · Detailed workflow line item · Time frame for execution · Objective (Reach / Engagement / Community build-up) · Frequency of work · Content peg / narrative · KPI
   Rules for this table:
   - Cover the full period. Give every day individually for the first 30 days, because that is where the standing is built and where a wrong move is most expensive. After day 30, you may group into repeating weekly patterns — but state the pattern explicitly and give the dated exceptions (launches, AMAs, campaign starts, review points) as their own rows.
   - "Detailed workflow line item" means an instruction a person can execute without interpretation: which community by name, what action, what content, what to say if X. "Post in the community" is not acceptable.
   - "Time frame for execution" is the actual slot — the time of day and how long it takes — not a due date. Tie posting times to the first-hour ranking effect the algorithm agent established, and to the audience's time zone in ${F.geoOf(p)}.
   - "Objective" must be one of Reach, Engagement or Community build-up, so the balance across the period can be counted.
   - "Content peg / narrative" must name the specific angle, drawn from the strategy's content pillars — not the pillar name alone.
   - "KPI" must be a number with a target, measurable that day or that week.

d) THE ORGANIC WORKSTREAM, BROKEN OUT — the recurring organic operating rhythm underneath the chart: the daily listening routine (which communities, which searches, what to look for), the daily engagement quota, the weekly content production, the monthly community review. Table: Ritual · Frequency · Time required · Owner · What it feeds.

e) THE IN-ORGANIC WORKSTREAM, BROKEN OUT — the paid operating rhythm: campaign launch dates, the comment-monitoring obligation on every live promoted post, budget pacing checks, creative rotation, and the optimisation review cadence. Table: Paid activity · Dates · Frequency · Owner · Budget checkpoint · KPI.

f) THE CONTENT PRODUCTION SCHEDULE — everything that has to be made, working backwards from its publish date. Table: Asset · For which line item · Owner · Draft due · Review due · Publish date · Community.

g) RESOURCING — the honest answer to what this takes. Roles, hours per week per role across the phases, and what to cut first if the resource is not there. Table: Role · Responsibility · Hours/week by phase · What breaks without it.

h) THE KPI SUMMARY — every KPI used in the chart, rolled up. Table: KPI · Definition · How it is measured on Quora · Weekly target · Period target · Owner. The period targets must reconcile with the strategy's targets — if they cannot, say so and explain the gap rather than quietly changing the number.

i) ESCALATION AND EXCEPTIONS — what the team does when something goes wrong: an answer is collapsed, a question page turns negative, a Space owner objects, an account is restricted or answer-banned, a campaign underdelivers. Table: Situation · Who decides · Response within · Action · What must not be done (deleting the answer, arguing in comments, editing under pressure).

j) THE FIRST WEEK, IN FULL — day by day, hour by hour, for days 1 to 7 specifically. This is the week that most Quora programmes get wrong, and it is worth its own section at higher resolution than the main chart.

Keep every line accurate, readable, human grade and immediately executable, with real dates from ${p.period_start || 'the start of the period'} to ${p.period_end || 'its end'}.`;
};

module.exports = {
  key: 'execution',
  run: (p, prior, progress) => F.runAgent(
    { key: 'execution', title: 'Daily Workflow Execution Map', system: SYSTEM, instruction }, p, prior, progress)
};
