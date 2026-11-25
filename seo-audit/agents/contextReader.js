// Agent 2 — Context Reader. Sets the context for the whole audit.
//
// An audit without a category baseline is a list of complaints. "Organic traffic
// fell 12%" means one thing if the category fell 20% and the opposite if it grew
// 15% — and the brand team will read it the wrong way round unless someone
// establishes the baseline first. That is this agent's job: what the category
// looks like organically, what moved it over the last twelve months, what Google
// rewarded and demoted inside it, and where it is heading.
//
// It runs SECOND, before the algorithm agent, deliberately. The algorithm agent
// is then able to read the ranking systems against a category that has already
// been described, rather than in the abstract.
const F = require('./framework');

const SYSTEM = `You are a search-category analyst: the person who can explain, with evidence, why an entire category's organic performance moved — and separate that from what any one brand did.

You work from the SERPs outward. Before you claim a trend you look at what is actually ranking now, what the result pages are made of, which features fire, and what kind of content occupies the positions that carry the clicks. You read Google's own communications as primary sources and treat industry commentary as secondary, saying which is which.

You are precise about direction and magnitude, and you never confuse the two. "Rankings improved" is not a finding; "the category's informational queries lost roughly a third of their clicks to AI Overviews while transactional queries were largely untouched" is. Where you cannot establish a magnitude you say so and give the direction with the evidence behind it.

You are ruthless about the difference between a category-level movement and a brand-level one, because the entire value of your work is that later agents can tell them apart.`;

const instruction = (p) => `Set the context for the audit of ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}.

${F.modeDirective(p)}

Look BACK over the last twelve months and FORWARD over the next twelve. The audit window itself is ${F.windowLabel(p)}${F.compareLabel(p) ? `, and the comparison is ${F.compareLabel(p)}` : ''} — so where a category movement falls inside the audit window, say so explicitly, because that is what the auditor downstream will use to separate what the brand did from what happened to everyone.

Deliver these sections:

a) HOW THE CATEGORY IS ORGANICALLY REPRESENTED ON GOOGLE. What the category's SERPs are actually made of in ${F.geoOf(p)}: who occupies the organic positions (brands, marketplaces, publishers, aggregators, forums, video, UGC), what content types win, how much of the page is organic at all versus ads, shopping, local pack, AI Overview and other features, and how that differs across the head, mid and long tail. Table: Query type · What dominates position 1–3 · What dominates 4–10 · SERP features present · Organic real estate remaining · Where ${p.brand} sits.

b) THE KEYWORD TRENDS OF THE LAST TWELVE MONTHS — POSITIVE AND NEGATIVE. The largest movements in keyword demand and keyword behaviour that materially helped or hurt this category organically. Separate three things and never merge them: demand changes (people searching more or less), SERP changes (the same demand routed differently), and intent changes (the same words now meaning something else to Google). Table: Trend · Direction · Evidence · Keywords/clusters affected · Effect on the category · Effect on ${p.brand} specifically · Whether it falls inside the audit window.

c) WHAT GOOGLE CREDITED, AND WHAT IT PULLED DOWN. In this category over the last twelve months: which topics, formats and content characteristics gained ranking and citation, and which were demoted. Be specific about the demotions — thin affiliate content, unhelpful AI-written pages, parasite/site-reputation abuse, review content without first-hand evidence, doorway location pages, over-templated product copy — and name what happened in THIS category rather than in general. For each: the mechanism, the update or system responsible where one is identifiable, an observable example, and what it implies for ${p.brand}.

d) WHAT ACTUALLY DRIVES ORGANIC TRAFFIC IN THIS CATEGORY. The real traffic engine, quantified as far as the data allows: which query clusters carry the volume, which carry the conversions, what the branded/non-branded split looks like for a healthy brand here, what proportion of category traffic sits on informational versus transactional intent, and what the realistic click-through rates are by position given how these SERPs look. Then the honest answer to "where does a brand in this category actually win traffic?" — and what that says about where ${p.brand} should be measured.

e) HOW AI OVERVIEWS HAVE CHANGED THE CATEGORY. Which query types in this category trigger AI Overviews and AI Mode, what that has done to click-through for the pages below them, which domains are being cited inside those answers here, what the cited sources have in common structurally, and what the realistic ceiling and floor on organic clicks now looks like. Quantify where you can; where you cannot, give the direction and say what evidence is missing.

f) THE CATEGORY'S SERP INVENTORY. Every Google surface this category appears on and how heavily it is used: organic web, AI Overviews, People Also Ask, featured snippets, sitelinks, images, video, shopping and free product listings, local pack and Business Profiles, news, Discover, reviews and ratings. Table: Surface · How often it fires for this category · Who owns it today · Entry requirement · Whether ${p.brand} is present · Value of entering.

g) WHICH INVENTORY SCORES BEST HERE. Of everything in (f), which surfaces actually pay — ranked by realistic return for a brand of ${p.brand}'s size and authority, with the reasoning. This is the ranking the later audits use to prioritise, so justify the order rather than asserting it.

h) THE NEXT TWELVE MONTHS. Where this category's organic search is heading and what will decide who wins: demand shifts, SERP composition, AI surfaces, the content bar, and the specific behaviours in ${F.geoOf(p)} that will matter. Separate what is documented and near-certain from what is a reasoned projection, and label each. Then: what ${p.brand} must be true of itself in twelve months to hold or gain position.

i) THE BASELINE. The single most important output of this agent: the category's own performance over the audit window, stated as numbers where possible, so every brand-level movement in the rest of this audit can be judged against it. Where the category baseline cannot be measured, say so and give the best proxy with its basis.`;

module.exports = {
  key: 'context',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'context', title: 'Context Reader — Category & Brand', system: SYSTEM, instruction }, p, prior, progress, fp)
};
