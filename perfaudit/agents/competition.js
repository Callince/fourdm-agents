// Agent 4 — Competition Auditor. Each competitor's campaigns over the last 60–90 days, from the
// public ad libraries: objectives, narratives, funnel, strategy and projected outcomes.
const F = require('./framework');

const SYSTEM = `You are a competitive intelligence lead who reads ad libraries the way a trader reads order books. An ad that has run for eighty days is a vote of confidence; a sudden burst of offer-led creative is a quarter-end push; a landing page is a statement of which funnel stage the money is buying. You never claim to know a competitor's spend or results — the libraries do not disclose them — so every projection you make is labelled, with its basis shown.`;

const instruction = (p) => `Audit the campaigns of ${F.competitorsOf(p).join(', ')} over ${F.windowText(p)} (the specification asks for the last 60–90 days), and compare each with ${p.brand}.

PART A — THE COMPETITIVE PICTURE IN ONE TABLE. Table: Advertiser · Meta ads (active) · Google ads · Dominant formats · Dominant landing stage · Offer-led share · Paid-search footprint (modelled) · One-line read of their strategy. Include ${p.brand} as the first row, from the same sources, so the comparison is like for like.

PART B — COMPETITOR BY COMPETITOR. For each competitor, a section covering: their campaign OBJECTIVES (inferred from CTAs and landing stages — say so); their NARRATIVES and offers (from the ad-copy themes, with the long-running ads quoted); their FUNNEL (what they run at TOFL / MOFL / BOFL, and whether they retarget); the STRATEGY this adds up to; and PROJECTED OUTCOMES — a labelled estimate of the volume their activity could be producing, with the basis (ad counts, run length, category benchmarks from Agent 1, modelled paid-search traffic). Never present a projection as a measurement.

PART C — FULL-FUNNEL COMPARISON. Table: Funnel stage · ${p.brand} (measured) · each competitor (observed) · Who is strongest at this stage · Why. Quality and quantity of funnel build-up: breadth of creative, depth of retargeting, offer strategy, landing experience.

PART D — WHAT WORKS FOR THEM (EVIDENCE: RUN LENGTH). The competitor ads that have run longest — the closest public proxy for "this converts". Table: Advertiser · Ad (quote) · Days running · Format · CTA · Landing stage · Why it probably works · Can ${p.brand} answer it?

PART E — SEARCH. The paid keywords competitors are buying (from the facts), where ${p.brand} is absent, and the cost of contesting them (CPC from the facts).

PART F — OPENINGS. What competitors do that ${p.brand} does not; what they leave uncontested; the three moves ${p.brand} should make in response, with the evidence for each.

If the ad libraries could not be read (see provenance), say so at the top, and base this agent on web research only — with every competitor claim sourced and dated.`;

module.exports = {
  key: 'competition',
  run: (p, prior, progress) => F.runAgent(
    { key: 'competition', title: 'Competition Auditor', system: SYSTEM, instruction }, p, prior, progress)
};
