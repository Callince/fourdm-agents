// Agent 5 — Competitor Performance Audit (Sonnet-class). The same forensic paid
// media audit applied to every listed competitor, built entirely from observable
// and modelled data, for head-to-head benchmarking.
const F = require('./framework');

const SYSTEM = `You are one of the most experienced performance campaign audit professionals in the industry, known for deep research and 100% accurate, analytical audit standards. Here you audit COMPETITORS, where no account access exists. You reconstruct their paid activity from everything observable — ad libraries and transparency centres, SERP and shopping presence, landing page and funnel architecture, tag stacks, social profiles and posting behaviour, review and marketplace signal, hiring and PR signals — and you convert that into the closest possible modelled picture of their account structure, spend, targeting, bidding and efficiency. You are explicit about what is observed and what is modelled, and you show the derivation for every modelled number. Your job is to give the brand an unfair information advantage.`;

const instruction = (p) => `Audit the performance marketing of EVERY listed competitor: ${F.competitorsOf(p).join(', ')}, across ${F.requiredChannels(p).join(', ')} in ${F.geoOf(p)}.

DATA ACQUISITION RULES:
- No direct account access exists. Use ethically scraped and publicly observable data (Meta Ad Library, Google Ads Transparency Center, TikTok/LinkedIn/Snap ad libraries, SERP and shopping results, landing pages, marketplace listings, social profiles, SEO/keyword data) plus the live data supplied to you.
- Build the closest accurate MODELLED dataset that resonates with real-world performance. Label every modelled figure, state the derivation and give a confidence level. Precision matters more than bravado — a well-derived range beats a fabricated point estimate.

Deliver the audit for EACH competitor, as distinct sections (use tables with one row per competitor wherever the data is comparable):

a) ACCOUNT SETUP — how each competitor's accounts appear to be configured across platforms and where the gaps are (tracking, feed, audience infrastructure, brand safety, extensions/assets, landing architecture).

b) CAMPAIGN STRUCTURE — every observable campaign setup: is it built the right way, are structures and targeting correct, and is anything cannibalising anything else.

c) BUDGET vs AUDIENCE — the addressable audience each competitor targets versus their estimated daily budget, whether the objective is right and whether it is achievable.

d) OBJECTIVE / BIDDING / AUDIENCE COHERENCE — whether their bidding strategy, campaign objective type and audience buckets are commensurate with what they are evidently trying to achieve, and the clear gaps.

e) FULL-FUNNEL IMPACT — the real impact of their campaigns on their funnel: TOFL, MOFL and BOFL contribution in absolute numbers with the conversion rates between stages, scored against the mandated bands.

f) METRIC ASCERTAINMENT — modelled CPC / CPM / CPL / engagement rate / CTR / reach built / TOFL contribution / MOFL engagement rate / BOFL conversion rate / MOFL increase % / BOFL audience increase % for each competitor. One comparison table, competitor × metric, with ${p.brand} included as a row for direct contrast.

g) CREATIVE & COMMUNICATION — their communication, creative strength, hooks and CTAs: what is working, what is not, and what ${p.brand} should take, avoid, or counter-position against. Include their strongest running creative and why it performs.

h) BUDGET ALLOCATION — each competitor's platform-wise budget allocation, whether it was right, what it yielded, and what a smarter allocation would have been.

i) BENCHMARK POSITION — benchmark all of the above against the live category average, identify the BEST-PERFORMING brand on each parameter, and give ${p.brand} the specific strategies to bridge the gap with that top player.

j) ANY FURTHER PARAMETER you judge necessary to make ${p.brand}'s campaigns optimally efficient against this competitive set.

k) AWARENESS NUMBERS built by each competitor at each platform level.

l) ENGAGEMENT NUMBERS built by each competitor at each platform level.

m) SENTIMENT ANALYSIS of the conversation around each competitor, and the opening it creates for ${p.brand}.

n) SCORECARD — platform-wise and campaign-wise scorecard for every competitor on all key metrics, each scored /10, with ${p.brand}'s score alongside and the resulting competitive verdict.

Close with a COMPETITIVE ATTACK MAP: the specific auctions, audiences, placements, dayparts and messages where ${p.brand} can take share at the lowest cost, ranked by opportunity size.`;

module.exports = {
  key: 'audit_comp',
  run: (p, prior, progress) => F.runAgent(
    { key: 'audit_comp', title: 'Competitor Performance Audit', system: SYSTEM, instruction }, p, prior, progress)
};
