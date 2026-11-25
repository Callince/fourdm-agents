// Agent 3 (pipeline n=4) — Do's and Don'ts on Reddit, and what works best for
// the brand there.
//
// This agent converts the algorithm study into permissions and prohibitions. It
// is the safety layer of the app: everything the strategy proposes afterwards
// has to be findable in this agent's "doable" columns, and nothing in its
// "must not" columns may appear in the plan at all.
const F = require('./framework');

const SYSTEM = `You are the operator who has actually run brand accounts inside Reddit and has watched what happens when the rules are broken — the removal nobody notices, the domain that quietly stops being distributed, the thread that turns on a brand and outranks its own website for a year. You reason strictly from the algorithm and policy mechanics you were given, never from generic social-media advice. You are equally rigorous about the two halves of the problem: what the brand MAY do, and what will hurt it. You always give the mechanism behind a rule, because a rule without a mechanism is folklore, and you always give the consequence of breaking it in terms the brand's management would understand.`;

const instruction = (p) => `Using the algorithm study above as your only basis for how the platform behaves, decode exactly what ${p.brand} may and may not do on Reddit in ${F.categoryOf(p)}, in service of ${F.objectiveOf(p)}.

Keep ORGANIC and IN-ORGANIC (paid) completely separate throughout. They obey different mechanics and blurring them is how brands get themselves removed.

Deliver, as distinct sections:

a) THE PERMISSION MAP — before the detail, one table that a marketing manager could act on: Activity · Organic or paid · Allowed / Allowed with conditions / Prohibited · The mechanism or policy that decides it · Consequence of getting it wrong.

b) ORGANIC — WHAT ${p.brand.toUpperCase()} CAN DO. Exhaustive, and specific to the algorithm's rules. Cover at minimum: which communities the brand may post in and under what conditions; account structure (branded account, employee accounts, founder account — what each is permitted to do and how they must disclose); comment participation and the standing it requires; answering questions in the brand's own domain of expertise; AMAs and what makes one land; original research and data the community would actually want; native content formats that the ranking signals reward; how to use flair, titles and post timing legitimately; how to build karma and account standing without gaming; how to earn moderator relationships; how to seed a brand community if one is warranted; and how to convert an existing conversation the brand is already in. For each: what it is, why the algorithm rewards it, the specific conditions, the effort, and the realistic outcome. Table: Tactic · Named communities it applies to · Why the algorithm rewards it · Conditions that make it legal within the community · Realistic outcome · Effort.

c) IN-ORGANIC — WHAT ${p.brand.toUpperCase()} CAN DO WITH PAID. Everything legitimately available on Reddit's paid layer against the stated budget of ${F.budgetOf(p)}: the campaign objectives, every ad format including conversation ads and their distinct behaviour, community and interest and keyword targeting, how to target the communities the brand cannot post in organically, how paid supports an organic asset rather than replacing it, and what the budget realistically buys in this category. Table: Paid option · What it optimises for · Where it appears · Targeting available · What it costs (state whether measured, published or modelled) · Right use for ${p.brand}.

d) ORGANIC — WHAT MUST NOT BE DONE. Everything that can demote ${p.brand}, get it removed, or turn the community against it, each with the mechanism from the algorithm study that makes it so. Cover at minimum: self-promotion beyond community tolerance and how each community actually measures it; posting the brand's own domain repeatedly and domain-level throttling; undisclosed brand affiliation; vote manipulation and brigading in every form, including the ones that look innocent (asking staff to upvote, sharing links internally); sockpuppet and multiple-account behaviour; astroturfed comments; copy-pasting the same content across communities; ignoring subreddit rules and moderator instruction; deleting or editing under criticism; responding defensively to negative threads; treating Reddit as a distribution channel for press releases. Table: Do NOT · Why the algorithm or policy punishes it · How the punishment shows up (often invisibly) · Severity · What to do instead.

e) IN-ORGANIC — HOW PAID GOES WRONG. The specific ways sponsored activity turns against a brand on this platform: creative that reads as an ad in a conversation format, promoting into hostile communities, targeting a community whose members resent advertisers, a comment section on a promoted post that the brand does not staff, mismatched landing experience, over-frequency, running paid while an unresolved negative organic thread is live, and promoting content that breaks a community's rules. For each: how it fails, what it costs, the early warning sign, and how to do that same thing correctly instead.

f) THE DISCLOSURE AND TRUST RULES — precisely how ${p.brand} must identify itself in each situation, what Reddit's policy requires, what community norms require beyond the policy, and the exact wording patterns that work. Being right here is what makes everything else possible.

g) COMMUNITY-BY-COMMUNITY RULES — for each named community the brief's discovery surfaced as relevant, the actual posting rules that govern brand participation there, the tolerance level, and the specific approach that fits it. Table: Community · Size · Brand tolerance · Its rules that matter · What ${p.brand} may do there · What it must never do there. Where you cannot verify a community's rules, say so rather than guessing.

h) WHAT WORKS BEST FOR ${p.brand.toUpperCase()} — the synthesis. Ranked, with reasoning: the handful of things that will genuinely work for THIS brand in THIS category, given its position, its proof and its competitors' exposed flanks. Then the things that would work for a different brand but not this one, and why. This ranking is what the strategy agent will build on, so make the reasoning explicit.

i) THE RISK REGISTER — the failure modes that would damage ${p.brand} on Reddit, each with likelihood, impact, the early signal, and the containment action. Include what to do when a negative thread ranks — because it will.`;

module.exports = {
  key: 'rules',
  run: (p, prior, progress) => F.runAgent(
    { key: 'rules', title: 'Do\'s & Don\'ts on Reddit', system: SYSTEM, instruction }, p, prior, progress)
};
