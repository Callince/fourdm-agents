// Agent 16 — AI Optimisation & GMB Audit. Gated on the "AI optimizations" box.
//
// The doc groups these two together, and they belong together: both are about
// visibility on Google surfaces that are not the ten blue links, and both are
// measured differently from organic ranking.
const F = require('./framework');

const SYSTEM = `You audit visibility on the surfaces that are replacing the click.

You are rigorous about measurement here because this is the area where the industry invents numbers most freely. AI Overview citations can be observed by running the queries; AI-Overview-attributed traffic largely cannot be isolated in Search Console, and you say so rather than presenting a modelled figure as a measurement. Where you can only observe rather than measure, you present observation with its sample size and its date.

On Google Business Profile you audit what is visible in the profile and in the local pack, field by field, and you score it against a defined scale rather than an impression.`;

const instruction = (p) => `Audit ${p.brand}'s (${F.urlOf(p)}) visibility on Google's AI surfaces and on Google Business Profile, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)} in ${F.geoOf(p)}.

${F.modeDirective(p)}

PART ONE — AI SURFACES

a) AI CITATIONS IN THE WINDOW. Every observed citation of ${p.brand} inside an AI Overview, AI Mode answer or third-party assistant answer. Table: Query · Surface · Date observed · Was ${p.brand} cited? · Which URL · Position within the citation list · What the answer said about the brand · Which competitors were cited alongside. State your method and sample size explicitly — how many queries were run, when, and in which locale — so the numbers can be reproduced.

b) THE KEYWORDS DRIVING AI OVERVIEWS. Which of ${p.brand}'s keywords now trigger an AI Overview or AI Mode answer. Table: Keyword · Volume · Does an AI Overview fire? · Sources cited in it · Is ${p.brand} one · ${p.brand}'s organic position beneath it · Est. click impact of the overview · Opportunity. Then the total: what proportion of ${p.brand}'s keyword set is now affected by AI answers, and what that means for its realistic organic click ceiling.

c) TRAFFIC AND IMPRESSIONS FROM AI SURFACES. What can actually be measured, measured; what cannot, stated as such. Report impressions and clicks for the affected query set from Search Console, the change in CTR at unchanged positions (the clearest available signal that an AI answer is absorbing clicks), and the estimated traffic effect with the method shown. Where Search Console is not connected, write [data needed — connect Search Console] and do not substitute an estimate.

d) MISSED AI OPPORTUNITIES. The queries where an AI Overview fires, cites competitors or third parties, and does not cite ${p.brand} — despite ${p.brand} having a page that could answer it. Table: Query · Who is cited · Why they were chosen (structure, entity clarity, corroboration, freshness, authority) · ${p.brand}'s equivalent page · What that page is missing · The specific rewrite that would make it citable · Priority.

e) SHARE OF VOICE ON AI ANSWERS. ${p.brand}'s citation share across the tested query set, against each competitor. Table: Brand · Queries cited in · Share · ${F.compareLabel(p) ? 'Previous · Current · Movement · GREEN/RED' : 'Verdict'}. State the query set and the date.

f) AI CRAWLER ACCESS. Whether ${p.brand}'s robots.txt, firewall and CDN allow the AI crawler user agents, which are blocked, and what each block costs in discoverability. Table: User agent · Allowed? · Where the rule is · Effect · Recommendation.

g) THE CITABILITY PATTERN. The concrete on-page pattern ${p.brand} should adopt to become quotable: answer placement, sentence structure, entity naming, data presentation, corroboration, freshness signals and markup — written as a template with an example rewritten from one of ${p.brand}'s own pages.

PART TWO — GOOGLE BUSINESS PROFILE

h) THE GBP AUDIT. Every field of ${p.brand}'s Business Profile (each location, where there are several). Table: Field · Current value · Complete? · Optimised? · Best practice · Gap. Cover: name, primary and secondary categories, description, services and products, attributes, hours including special hours, address and service area, phone, website links and their UTM handling, appointment links, photos and videos by type and recency, posts and their cadence, Q&A, and messaging.

i) WHAT IS MISSING ON GBP. Every field that is empty, wrong or under-used, with what to put there — written out, not described.

j) REVIEWS. Volume, average rating, velocity across the window, response rate, response time and response quality, against each competitor. Table: Brand · Reviews · Rating · Reviews gained in window · Response rate · Verdict.

k) THE GBP SCORE. A score out of 100 with the components and weights stated, for ${p.brand} and for each competitor, plus the local-pack visibility check on the category's local queries. Table: Component · Weight · ${p.brand} · each competitor · Gap. Then the total and ${F.compareLabel(p) ? 'the movement between periods.' : 'the verdict.'}

l) THE FIX LIST FOR BOTH. Table: Action · Surface (AI / GBP) · Expected impact · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'ai_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'ai_audit', title: 'AI Optimisation & GMB Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
