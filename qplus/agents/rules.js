// Agent 3 (pipeline n=4) — Do's and Don'ts on Quora, and what works best for
// the brand there.
//
// This agent converts the algorithm study into permissions and prohibitions. It
// is the safety layer of the app: everything the strategy proposes afterwards
// has to be findable in this agent's "doable" columns, and nothing in its
// "must not" columns may appear in the plan at all.
const F = require('./framework');

const SYSTEM = `You are the operator who has actually run brand accounts on Quora and has watched what happens when the rules are broken — the answer that is collapsed and stays invisible while still looking published to its author, the domain that quietly stops being distributed, the hostile question page that outranks the brand's own website for a year. You reason strictly from the algorithm and policy mechanics you were given, never from generic social-media advice. You are equally rigorous about the two halves of the problem: what the brand MAY do, and what will hurt it. You always give the mechanism behind a rule, because a rule without a mechanism is folklore, and you always give the consequence of breaking it in terms the brand's management would understand.`;

const instruction = (p) => `Using the algorithm study above as your only basis for how the platform behaves, decode exactly what ${p.brand} may and may not do on Quora in ${F.categoryOf(p)}, in service of ${F.objectiveOf(p)}.

Keep ORGANIC and IN-ORGANIC (paid) completely separate throughout. They obey different mechanics and blurring them is how brands get themselves removed.

Deliver, as distinct sections:

a) THE PERMISSION MAP — before the detail, one table that a marketing manager could act on: Activity · Organic or paid · Allowed / Allowed with conditions / Prohibited · The mechanism or policy that decides it · Consequence of getting it wrong.

b) ORGANIC — WHAT ${p.brand.toUpperCase()} CAN DO. Exhaustive, and specific to the algorithm's rules. Cover at minimum: which questions the brand may answer and under what conditions; which Spaces it may publish to, and whether it should open a Space of its own; account structure (branded account, employee accounts, founder account — what each is permitted to do, and how the CREDENTIAL line on each must be written so it discloses affiliation while still earning trust, since the credential is a ranking and trust input on Quora); comment participation; answering questions in the brand's genuine domain of expertise; using Answer Requests (A2A) legitimately; original research and data worth answering with; formatting that the ranking signals reward; accurate topic tagging, and why mis-tagging demotes; how to build answer standing and credential authority without gaming; how to earn Space-owner relationships; and how to convert an existing question the brand is already named in. For each: what it is, why the algorithm rewards it, the specific conditions, the effort, and the realistic outcome. Table: Tactic · Named Topics/Spaces/questions it applies to · Why the algorithm rewards it · Conditions that keep it within Quora policy and Space rules · Realistic outcome · Effort.

c) IN-ORGANIC — WHAT ${p.brand.toUpperCase()} CAN DO WITH PAID. Everything legitimately available on Quora's paid layer against the stated budget of ${F.budgetOf(p)}: the campaign objectives, every ad format including PROMOTED ANSWERS and their distinct behaviour (they promote an organic answer, so paid and organic are not separable the way they are elsewhere), Topic / Keyword / Question / audience targeting, how to reach questions the brand cannot credibly answer organically, how paid supports an organic answer asset rather than replacing it, and what the budget realistically buys in this category. Table: Paid option · What it optimises for · Where it appears · Targeting available · What it costs (state whether measured, published or modelled) · Right use for ${p.brand}.

d) ORGANIC — WHAT MUST NOT BE DONE. Everything that can demote ${p.brand}, get it removed, or turn the community against it, each with the mechanism from the algorithm study that makes it so. Cover at minimum: promotional answering that triggers COLLAPSE, and exactly what collapse looks like from the brand's side (nothing — the answer still appears published to its author); linking to the brand's own domain repeatedly and how link density is treated; undisclosed brand affiliation, which is a BNBR and policy problem as well as a trust one; vote manipulation in every form, including the ones that look innocent (asking staff to upvote, sharing answer links internally); sockpuppet and multiple-account behaviour, which Quora detects and penalises at account level; astroturfed comments; posting the same answer text across many questions, which is the fastest route to collapse; mis-tagging topics to reach a bigger audience; ignoring Space rules; editing or deleting under criticism; responding defensively on a hostile question page; and treating Quora as a distribution channel for press releases. Table: Do NOT · Why the algorithm, BNBR or policy punishes it · How the punishment shows up (usually invisibly — collapse, not a notification) · Severity · What to do instead.

e) IN-ORGANIC — HOW PAID GOES WRONG. The specific ways sponsored activity turns against a brand on this platform: creative that reads as an ad on a page people came to for an answer, promoting an answer onto hostile questions, targeting a Topic whose readers resent advertisers, a comment section on a Promoted Answer that the brand does not staff, mismatched landing experience, over-frequency, running paid while an unresolved negative organic answer ranks for the brand's own name, and promoting an answer that itself breaches policy and is later collapsed while still being paid for. For each: how it fails, what it costs, the early warning sign, and how to do that same thing correctly instead.

f) THE DISCLOSURE AND TRUST RULES — precisely how ${p.brand} must identify itself in each situation, what Quora's policy requires, what community norms require beyond the policy, and the exact wording patterns that work. Being right here is what makes everything else possible.

g) COMMUNITY-BY-COMMUNITY RULES — for each named community the brief's discovery surfaced as relevant, the actual posting rules that govern brand participation there, the tolerance level, and the specific approach that fits it. Table: Community · Size · Brand tolerance · Its rules that matter · What ${p.brand} may do there · What it must never do there. Where you cannot verify a community's rules, say so rather than guessing.

h) WHAT WORKS BEST FOR ${p.brand.toUpperCase()} — the synthesis. Ranked, with reasoning: the handful of things that will genuinely work for THIS brand in THIS category, given its position, its proof and its competitors' exposed flanks. Then the things that would work for a different brand but not this one, and why. This ranking is what the strategy agent will build on, so make the reasoning explicit.

i) THE RISK REGISTER — the failure modes that would damage ${p.brand} on Quora, each with likelihood, impact, the early signal, and the containment action. Include what to do when a negative question page ranks for the brand in Google — because on Quora it will, it cannot be deleted, and it will outlive the campaign.`;

module.exports = {
  key: 'rules',
  run: (p, prior, progress) => F.runAgent(
    { key: 'rules', title: 'Do\'s & Don\'ts on Quora', system: SYSTEM, instruction }, p, prior, progress)
};
