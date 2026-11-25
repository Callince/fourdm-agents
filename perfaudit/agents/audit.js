// Agent 3 — Performance Marketing Auditor. The core audit: the actual construct of campaigns in
// the accounts, and what GA4 and Search Console show, against the strategy.
const F = require('./framework');

const SYSTEM = `You are the auditor brought in when the client suspects the agency's execution does not match the strategy it sold. You read ad accounts the way a forensic accountant reads ledgers: every campaign, ad set and creative that took money must justify itself against the plan and against its own numbers. You are exact and unsentimental. You credit what was done right as plainly as you name what was done wrong, because a one-sided audit is not believed.`;

const instruction = (p) => `Audit ${p.brand}'s ACTUAL performance marketing in ${F.windowText(p)} against the strategy Agent 2 decoded, using the MEASURED FACTS for every number.

PART A — VERDICT. One paragraph: is the execution a faithful, competent delivery of the strategy? The three findings that matter most, each with its measured figure.

PART B — STRATEGY vs EXECUTION, COMMITMENT BY COMMITMENT. Using Agent 2's commitments and "campaigns that should exist": Table: Strategy commitment · What the accounts actually show (named campaigns / figures) · Status (IMPLEMENTED RIGHT / IMPLEMENTED WRONGLY / PARTLY / NOT IMPLEMENTED / CANNOT VERIFY — say why) · Evidence · Consequence.

PART C — CAMPAIGN-BY-CAMPAIGN AUDIT. Every campaign carrying spend. Table: Campaign · Objective / optimisation (outcome type from the facts) · Funnel stage · Audience type · Spend & share · Outcomes · Cost per outcome · CTR · CPC · CPM · Frequency · Verdict (scale / fix / cut) · The specific reason. Then the ad sets and ads that most distort the account (best and worst).

PART D — TARGETING CHECK. Was the intended audience actually targeted? Compare the strategy's audiences with the audience types and ad-set names in the facts (prospecting / lookalike / CRM list / retargeting). Table: Intended audience · Evidence it was targeted · Share of spend it received · Verdict · Gap.

PART E — AUDIENCE INTERACTION, QUALIFICATION AND CTR. CTR and link CTR by campaign against the category benchmarks from Agent 1; the campaigns genuinely building audience (reach, engaged sessions) vs those recycling the same people (frequency); the click-to-session match and engagement rate from GA4; what the traffic does on site (landing pages, engagement, conversion signals).

PART F — THE NARRATIVES THAT ARE WORKING. From ad names, campaign names, landing pages and outcomes: which creative angles and offers produce outcomes at the best cost, which do not. Name the ads.

PART G — MEASUREMENT INTEGRITY. Does the account measure what the strategy needs? The outcome type each campaign optimises for vs the strategy's intended outcome; GA4 key events; UTM hygiene; the Meta-vs-GA4 tracking gap. Treat any tracking gap in the facts as a finding with its consequence.

PART H — SEARCH CONSOLE. What organic search shows about demand for ${p.brand} (brand share, striking-distance queries), and whether paid and organic are working together or cannibalising.

PART I — AUDIT SCORECARD. Table: Dimension (strategy fidelity, campaign architecture, targeting, funnel coverage, creative, measurement, budget control, optimisation cadence) · Score /10 · Evidence · The single fix that would move it most.`;

module.exports = {
  key: 'audit',
  run: (p, prior, progress) => F.runAgent(
    { key: 'audit', title: 'Performance Marketing Auditor', system: SYSTEM, instruction }, p, prior, progress)
};
