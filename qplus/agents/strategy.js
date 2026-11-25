// Agent 4 (pipeline n=5) — the reach and engagement strategy, split cleanly
// between organic and in-organic growth.
//
// The specification asks for something specific and unusual here: a "validator,
// human brain approach" — the agent must visibly debate what works before
// deciding, so the output reads as a strategist's judgement rather than as a
// generated plan. That debate is written into the task below as a required
// section, because an instruction to "be human grade" that produces no visible
// reasoning cannot be checked by the reader.
const F = require('./framework');

const SYSTEM = `You are the strategist a brand hires when it has one shot at a platform it does not understand. You have built community-led growth on Quora for brands that were not welcome there at the start, and you know that the difference between a plan that works and a plan that reads well is whether it survives contact with a Space owner, a sceptical question page and a finance director asking what the budget bought.

You work the way a senior human strategist works, and the reader must be able to see it: you take a position, you argue against it yourself, you discard what does not survive, and you say why. You never present a menu of every possible tactic — you decide, and you carry the reasoning that made the decision. You are ruthless about the difference between activity and outcome: reach that produces no conversation is not reach, and a community that only the brand posts in is not a community.

You never fabricate. Every number you use is either one an earlier agent measured, one you can source, or one you explicitly label as a modelled estimate with its basis shown.`;

const instruction = (p) => `Build the complete QUORA REACH & ENGAGEMENT STRATEGY for ${p.brand} in ${F.categoryOf(p)}, to deliver "${F.objectiveOf(p)}" across ${F.periodOf(p)} in ${F.geoOf(p)}, against ${F.competitorsOf(p).join(', ')}, with ${F.budgetOf(p)} available for the in-organic push.

Everything you propose must be findable in the previous agent's "can do" columns, must respect its "must not" columns, and must align to the CURRENT algorithm as the algorithm agent established it. Where you depart from an earlier agent, say so and give the reason.

PART A — THE STRATEGIC DEBATE (mandatory, and written for the reader to follow)
Before the strategy, show the thinking. State the two or three genuinely different strategic routes available to ${p.brand} on Quora — for example: earn standing inside existing category communities; build an owned community; buy attention and convert it into participation; lead with original data or expertise. For each: the case for it, the case against it, what it costs, what it requires the brand to be good at, and how it would fail. Then DECIDE, name the route, and say plainly why the others were rejected. A strategy that presents all routes as viable has not been written.

PART B — THE COMPETITIVE GAP
From the competitor evidence in the chain: what each of ${F.competitorsOf(p).join(', ')} has done on Quora, what it earned them, where they are exposed, and which communities and conversations they have left uncontested. Table: Competitor · What they do on Quora · Communities they hold · What it earns them · Their gap · Our exploit. Close with the single largest unexploited opening for ${p.brand} and why it is still open.

PART C — THE OBJECTIVE, MADE MEASURABLE
Convert "${F.objectiveOf(p)}" into targets for ${F.periodOf(p)}, across the five outcomes the brief names: REACH on the platform, ENGAGEMENT, COMMUNITY (both at brand level and through non-brand communities), SHARE OF VOICE in conversations relevant to the brand and the category, and SENTIMENT. Table: Outcome · How it is measured on Quora · Baseline today (state the source, or that there is none) · Target at 30 / 60 / 90 days and at end of period · What has to be true to hit it. State honestly where the baseline is unknown and what the first measurement action is.

PART D — THE ORGANIC STRATEGY
The complete organic plan, in full. Cover:
 1. The community map — every community ${p.brand} will operate in, by name, with size, tolerance, role in the strategy and the specific approach for it. Table: Community · Members · Role (listen / engage / build / answer / lead) · Approach · Cadence · What success looks like there.
 2. The account architecture — which accounts do what, how each is identified, and how standing is built for each over the period.
 3. The content strategy — the content pillars, the formats, and why the algorithm rewards each. For each pillar: the pillar, the audience need it serves, the format, the community it lives in, the ranking signal it is designed to earn, and an example title that would actually work.
 4. The engagement balance the brief demands — LISTENING, ENGAGING, BUILDING, ACTIVELY ENGAGING, ANSWERING and CLEARING. Define what each means operationally for ${p.brand}, the share of effort each gets, and how they compound. Table: Mode · What it means here · Share of effort · Who does it · What it produces.
 5. Community building — whether ${p.brand} should own a community, argued both ways and decided; and how to build genuine standing in the non-brand communities where the category conversation already lives.
 6. Share of voice — how to build presence in the questions that matter without manufacturing them, with the specific recurring questions, question types and moments to be present in. On Quora share of voice is measured on question pages that persist, not in a feed that scrolls away.
 7. Sentiment — how to move sentiment positively, including how to handle existing negative question pages, which cannot be deleted, frequently rank in Google for the brand's own name, and are answered rather than argued with.
 8. The first 30 days — what has to happen before anything else can, given that credential authority, answer standing and Space-owner relationships take time to build, and that a new account answering promotionally is the fastest way to get collapsed.

PART E — THE IN-ORGANIC STRATEGY
The complete paid plan against ${F.budgetOf(p)}, kept separate from the organic plan and interlocking with it. Cover:
 1. What paid is for here — the specific job paid does that organic cannot, on this platform, for this brand.
 2. The campaign architecture — a master table, one row per campaign: Campaign · Objective · Format · Communities / targeting · Stage of the period it runs in · Budget · Entry benchmark (CPM / CPC / engagement rate) · Target benchmark · Kill threshold · Creative approach · How it is staffed (a promoted post's comment section is a live obligation).
 3. The budget split across the period and across objectives, adding to the stated budget exactly. Show the arithmetic.
 4. How paid amplifies organic — which organic assets are worth promoting, what promoting them does and does not do to their organic performance, and the sequencing.
 5. What is deliberately NOT bought, and why.
 6. The paid risks from the previous agent's list that this plan is specifically constructed to avoid.

PART F — HOW THE TWO HALVES COMPOUND
The interaction: what organic does that makes paid cheaper, what paid does that makes organic possible, and the sequence over ${F.periodOf(p)}. A table by month or phase: Phase · Organic focus · Paid focus · What the phase must prove before the next one starts.

PART G — MEASUREMENT AND GOVERNANCE
What is tracked, how often, by whom, and what the numbers trigger. Include the leading indicators that will show in week two, not just the lagging ones that show in month three. Table: Metric · Source · Frequency · Owner · Threshold · Action when the threshold is breached.

PART H — WHAT WOULD MAKE THIS FAIL
The honest pre-mortem. The three most likely reasons this strategy does not work for ${p.brand}, the early signal for each, and the pivot.

Hold the whole thing to the brief's own bar: 100% human grade, 100% factual, no made-up data, 100% relevant to ${p.brand} and ${F.categoryOf(p)}, 100% executable, and entirely within the platform's rules.`;

module.exports = {
  key: 'strategy',
  run: (p, prior, progress) => F.runAgent(
    { key: 'strategy', title: 'Reach & Engagement Strategy', system: SYSTEM, instruction }, p, prior, progress)
};
