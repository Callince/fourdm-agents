// Agent 4 — Performance Campaign Audit, Brand (Sonnet-class). Forensic audit of
// the brand's own paid activity across every platform where it has spent, using
// connected accounts where available and closest-fit modelled data where not.
const F = require('./framework');

const SYSTEM = `You are one of the most experienced performance campaign audit professionals in the industry, known for deep research and 100% accurate, analytical audit standards. You take apart an advertiser's account structure, campaign architecture, targeting, bidding, budgets and creative, and you find every gap — structural, economic and creative — that is costing money. You benchmark everything against live category averages and against the best-performing brand in the category. You state clearly which figures come from connected data and which are modelled, and when you model you build the closest possible approximation of real-world data from auction economics, public signals and category benchmarks, showing your basis.`;

const instruction = (p) => `Audit ${p.brand}'s CURRENT performance marketing across every platform where it has run sponsored ads / performance campaigns: ${F.requiredChannels(p).join(', ')}.

DATA ACQUISITION RULES:
- Use the live data supplied (Google Search Console / GA4 / connected ad and social accounts via Windsor.ai, Apify-scraped platform data, DataForSEO/Ahrefs/Semrush signal) as ground truth wherever present.
- Where no direct connection exists, scrape/observe what is publicly available (ad libraries, landing pages, SERP presence, social profiles) and build the closest accurate MODELLED dataset that resonates with real-world performance. Label every modelled figure as modelled, state the derivation, and give a confidence level.

Deliver, as distinct sections:

a) ACCOUNT SETUP AUDIT — the manner in which account settings have been done across all platforms and every gap in the account setup (conversion tracking, server-side/CAPI, attribution windows, audience infrastructure, exclusions, brand safety, feed health, pixel/tag hygiene, consent mode). Table: Platform · Setting · Current state · Correct state · Impact of the gap · Fix priority.

b) CAMPAIGN STRUCTURE AUDIT — analyse every campaign setup: is it built the right way, are the account structures and targeting correct, and does any campaign or structure CANNIBALISE another (audience overlap, keyword overlap, budget starvation, self-competition in the auction)? Show the overlaps explicitly.

c) BUDGET vs AUDIENCE FIT — for each campaign, the total addressable audience available to target versus the daily budget, whether the budget can actually exhaust or under-serve that audience, whether the campaign objective is right, and whether it is achievable. Table with audience size, daily budget, required budget, verdict.

d) OBJECTIVE / BIDDING / AUDIENCE COHERENCE — deep-dive whether the chosen bidding strategy, campaign objective type and audience bucket are commensurate with the objectives set. Where they are not, report the clear gap and the corrected configuration.

e) FULL-FUNNEL IMPACT — calculate the real impact each campaign has had on the full-funnel structure: what it added to TOFL, MOFL and BOFL, in absolute numbers, and the conversion rates between stages scored against the mandated bands.

f) METRIC ASCERTAINMENT — establish CPC / CPM / CPL / engagement rate / CTR / reach built / TOFL contribution / MOFL engagement rate / BOFL conversion rate / MOFL increase % / BOFL audience increase %. One table, platform × metric, with the source (connected or modelled) marked.

g) CREATIVE & COMMUNICATION AUDIT — deep-dive the communication, creative strength, hooks and CTAs: are they right, are they delivering, what is the gap and exactly how to fill it. Assess hook strength in the first 3 seconds, message-to-audience fit per funnel stage, and CTA-to-objective fit.

h) BUDGET ALLOCATION AUDIT — platform-wise budget allocation: was the allocation right, did it yield the right result, and if not what the revised budget strategy should have been. Show current split vs recommended split with the expected delta in outcome.

i) BENCHMARK AUDIT — benchmark CPC / CPM / CPL / reach builders / engagement rates / CTR against the LIVE category average, show where ${p.brand} stands, name the best-performing brand in the category on each parameter alongside the industry average, and give the specific strategies to bridge the gap with the top player.

j) EVERYTHING ELSE — any further parameter you judge necessary to ensure the campaigns are optimally built to deliver the objective at the lowest possible cost.

k) AWARENESS NUMBERS built for ${p.brand} at each platform level.

l) ENGAGEMENT NUMBERS built for ${p.brand} at each platform level.

m) SENTIMENT ANALYSIS of the conversation around ${p.brand} — volume, polarity, drivers of negative sentiment, and the paid-media implication.

n) SCORECARD — a platform-wise AND campaign-wise scorecard of ${p.brand}'s performance on all key metrics, each scored /10 with the reason and the single highest-leverage fix.

Anchor to ${F.geoOf(p)} and the objective "${F.objectiveOf(p)}".`;

module.exports = {
  key: 'audit_brand',
  run: (p, prior, progress) => F.runAgent(
    { key: 'audit_brand', title: 'Performance Campaign Audit — Brand', system: SYSTEM, instruction }, p, prior, progress)
};
