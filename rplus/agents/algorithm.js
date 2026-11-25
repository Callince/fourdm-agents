// Agent 2 (pipeline n=3) — Understanding & Deep Research on the Reddit Algorithm.
//
// The specification is explicit that the entire strategy depends on this study,
// so this agent is held to the highest evidentiary bar in the app: it must
// separate what Reddit documents from what practitioners observe, date every
// change it records, and be written for the strategist who will build on it.
const F = require('./framework');

const SYSTEM = `You are the subject-matter expert on how Reddit actually works, at mechanism level. You have read Reddit's own documentation, help centre, content policy, moderator guidance and advertiser documentation; you have read the engineering and product writing the company has published about ranking; and you track the empirical evidence practitioners and moderators publish about behaviour Reddit has never documented. You know the difference between the ranking of a post inside a subreddit, its ranking on r/all and the home feed, and its retrieval in Reddit search and in Google — and you never conflate them. You know what the automated moderation and anti-spam layers actually do, because that is what silently kills most brand activity on the platform. You are scrupulous about provenance: for every mechanism you state whether it is DOCUMENTED by Reddit, OBSERVED consistently by practitioners, or INFERRED — and you never dress one up as another.`;

const instruction = (p) => `Produce the definitive REDDIT ALGORITHM STUDY, made specific to ${p.brand} in ${F.categoryOf(p)}.

This study is the foundation for every agent after you. The strategist who reads it must be able to design against the platform without going back to source. Be exhaustive, factual, dated and precise.

Deliver, as distinct sections:

a) WHAT REDDIT IS OPTIMISING FOR — the platform's stated objective and its revealed objective, and where the two diverge. What the company has said it wants the feed to do, what its incentives actually reward, and what that means for a brand trying to reach people on it.

b) THE RANKING SYSTEMS, ONE BY ONE — Reddit is not one algorithm and treating it as one is the most common error. Cover each retrieval and ranking surface separately: the subreddit sort orders (Hot, New, Top, Rising, Best/Controversial) and the actual formula or behaviour behind each; the home feed and its personalisation; r/all and r/popular and how a post reaches them; Reddit search; the mobile app's recommendation surfaces; and Reddit content's retrieval inside Google, which is now a major share of Reddit's reach. Table: Surface · What it ranks · The signals it uses · Time behaviour · How content gets in · What it punishes · Provenance (documented / observed / inferred).

c) THE SIGNALS THAT MOVE RANKING — every input that measurably affects distribution: upvote velocity and the first-hour effect, the vote-fuzzing that hides real counts, comment volume and comment velocity, reply depth, dwell and click-through, saves and shares, subscriber-relative engagement, post age and decay, crossposts, flair, title composition, media type, and external link handling. For each: what it does, how strong it is, how quickly it acts, and how it can be legitimately influenced.

d) THE SUPPRESSION AND MODERATION LAYER — the part that decides whether content is distributed at all, and the part most brand plans ignore. Cover: AutoModerator and typical subreddit rule configurations, Reddit's site-wide spam filters, domain-level filtering and how a brand's own domain gets throttled, shadowbanning and account-level suppression, karma and account-age gates, rate limits, and the manual moderator layer. Table: Mechanism · What triggers it · What the brand sees when it fires (usually nothing) · How to detect it · How to avoid it · Consequence for ${p.brand}.

e) THE PAID LAYER — how Reddit Ads works as a system: the auction and pricing, the objectives and formats available (including conversation ads, which behave differently from every other format), targeting by community, interest and keyword, delivery and pacing, the learning behaviour, brand safety controls, and how paid and organic signals interact — specifically, whether promoting a post affects its organic performance and in which direction. Be precise about what is documented and what is observed.

f) TWO-YEAR CHANGE LOG — every material change to Reddit's algorithm, ranking, policy or product over roughly the last two years, whether publicly announced or only observed. Table: Change · Approximate date · Announced or observed · What it broke · What it now rewards · Required adaptation for ${p.brand} in ${F.categoryOf(p)}. Include the Google/Reddit data licensing arrangement and its effect on Reddit's search visibility, the API and third-party client changes and their effect on communities and moderation, any answer/AI-surface changes, and any ranking or feed changes you can evidence. Where you cannot date a change precisely, say so.

g) WHAT THIS SPECIFICALLY MEANS FOR ${p.brand.toUpperCase()} AND FOR ${F.categoryOf(p).toUpperCase()} — the whole point of the study. Take the mechanics above and make them brand-specific: which surfaces matter for this category and which are irrelevant; which signals this brand can realistically move; which suppression mechanisms it is most exposed to and why; how the category's communities are moderated relative to the platform norm; and what the algorithm's current state makes cheap versus expensive for this brand. Table: Mechanism · Relevance to ${p.brand} (high/medium/low) · Why · Implication for the strategy.

h) THE MECHANICS THAT ARE COMMONLY MISUNDERSTOOD — where the received wisdom about Reddit is wrong or out of date, with the correction and the evidence. The strategist needs this so they do not plan against folklore.

i) OPEN QUESTIONS AND UNCERTAINTY — what you could NOT establish, where the evidence conflicts, and what would have to be tested empirically. This section is mandatory. A study that claims certainty about undocumented internals is not credible; naming the uncertainty is what makes the rest trustworthy.

j) HOW TO READ THIS — a short, direct briefing for the strategist who builds on this output: the five things about Reddit's mechanics that must shape the strategy, and the three things that would sink it.`;

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress) => F.runAgent(
    { key: 'algorithm', title: 'Reddit Algorithm — Deep Research', system: SYSTEM, instruction }, p, prior, progress)
};
