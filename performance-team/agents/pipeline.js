// Pipeline registry — the single source of truth for the 12-agent network.
// Each agent's `key` matches the AGENT_MODELS map in claude.js, the `runs.agent`
// column in db.js, and the module registered in server.js.
//
// EVERY agent runs at the deep-research bar on the same roster of five
// open-weight models (see models.js), with extended reasoning and live web
// research on every run. There is no lighter tier.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation',
    status: 'live',
    role: 'Collect and persist the performance brief; auto-fill known brands; feed every downstream prompt.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'brand_research', name: 'Brand Researcher',
    status: 'live',
    role: 'Deep brand + competitor research: SOV, positioning, USP, perception, ATL, scale, gaps, SWOT, category trends, engagement insights.',
    consumes: ['brief'], produces: 'context_report'
  },
  {
    n: 3, key: 'objective', name: 'Setting the Objective',
    status: 'live',
    role: 'Platform-level, funnel-based objectives with TOFL→MOFL→BOFL conversion thresholds and per-platform roles.',
    consumes: ['brief', 'context_report'], produces: 'objectives'
  },
  {
    n: 4, key: 'audit_brand', name: 'Performance Campaign Audit — Brand',
    status: 'live',
    role: 'Forensic audit of the brand\'s own paid activity: account/campaign setup, cannibalisation, bidding, budgets, CPC/CPM/CPL/CTR/ROAS vs category, funnel contribution, creative, sentiment, scorecards.',
    consumes: ['brief'], produces: 'brand_audit'
  },
  {
    n: 5, key: 'audit_comp', name: 'Competitor Performance Audit',
    status: 'live',
    role: 'The same forensic paid-media audit applied to every listed competitor for head-to-head benchmarking.',
    consumes: ['brief'], produces: 'competitor_audit'
  },
  {
    n: 6, key: 'algorithm', name: 'Algorithm Understanding & Learning',
    status: 'live',
    role: 'Decode every ad platform\'s auction, ranking and delivery algorithm plus 2 years of changes; SOPs for awareness, engagement, virality and metadata alignment.',
    consumes: ['brief'], produces: 'algorithm_playbook'
  },
  {
    n: 7, key: 'strategy', name: 'Platform-wise Performance Strategy',
    status: 'live',
    role: 'Full-funnel blueprint plus an exhaustive platform-by-platform campaign strategy: campaign types, audiences, budgets, entry/target/exit benchmarks, bidding and creative narrative.',
    consumes: ['context_report', 'objectives', 'brand_audit', 'competitor_audit', 'algorithm_playbook'], produces: 'strategy'
  },
  {
    n: 8, key: 'retargeting', name: 'Retargeting Strategist', optional: true,
    status: 'live',
    role: 'Segment-level retargeting architecture across the funnel — zero waste, zero spillover, every audience covered with triggers and platform mechanics.',
    consumes: ['strategy', 'objectives'], produces: 'retargeting'
  },
  {
    n: 9, key: 'media_plan', name: 'The Actual Plan',
    status: 'live',
    role: '12-month, month-by-month campaign architecture with targets vs actuals for CPC/CPM/CPL/ROAS, focus areas, scale-up triggers and embedded retargeting.',
    consumes: ['strategy', 'retargeting'], produces: 'media_plan'
  },
  {
    n: 10, key: 'influencer', name: 'Influencer Intelligence', optional: true,
    status: 'live',
    role: 'Full influencer team: strategy, three alternative plans, exhaustive creator lists with reach, engagement, genre, geography, cost and brands worked with.',
    consumes: ['strategy', 'media_plan'], produces: 'influencer_plan'
  },
  {
    n: 11, key: 'marketplace', name: 'Marketplace Specialist', optional: true,
    status: 'live',
    role: 'Marketplace algorithm decode plus organic + sponsored audit on Amazon, Flipkart, Meesho, Myntra and category aggregators; campaign inventory, ROAS/KPI targets, bidding, budgets, analyst watch list and a monthly plan per marketplace.',
    consumes: ['brief', 'context_report', 'algorithm_playbook', 'strategy'], produces: 'marketplace_plan'
  },
  {
    n: 12, key: 'quickcom', name: 'Quick Commerce Specialist', optional: true,
    status: 'live',
    role: 'Q-commerce algorithm decode plus organic + sponsored audit on Zepto, Blinkit, Instamart, Flipkart Minutes, BigBasket, Amazon Fresh/Now, JioMart Express and peers; dark-store availability economics, campaign inventory, bidding, budgets, watch list and a monthly plan per platform.',
    consumes: ['brief', 'context_report', 'algorithm_playbook', 'strategy'], produces: 'quickcom_plan'
  },
  {
    n: 13, key: 'verify', name: 'Fact & Source Verifier',
    status: 'live',
    role: 'Independent adversarial pass on a different model: audits every factual/quantitative claim (benchmarks, budgets, ROAS, competitor metrics) for source + date, downgrades to "directional" or deletes what cannot be verified, and rewrites the exported deliverable accordingly.',
    consumes: ['context_report', 'objectives', 'brand_audit', 'competitor_audit', 'algorithm_playbook', 'strategy', 'media_plan'], produces: 'verification'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

// Agents the user may switch off for a given brief. Everything else is
// compulsory: the context the whole chain reasons from (brand research, both
// audits, the algorithm playbook), the objectives, the platform strategy and the
// plan built on it. Turning any of those off would leave later agents reasoning
// from a hole, which is exactly what the chain exists to prevent.
const OPTIONAL = AGENTS.filter(a => a.optional).map(a => a.key);
const isOptional = key => OPTIONAL.includes(key);

module.exports = { AGENTS, byKey, OPTIONAL, isOptional };
