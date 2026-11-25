// Pipeline registry — the single source of truth for the Performance Audit+ network.
//
// Eleven agents, in exactly the order the specification lists them, preceded by
// the brief itself. Each agent's `workflow` is derived from the specification's
// objectives and expected outputs; it is rendered in the runner while the agent
// works AND injected into the agent's prompt, so the checklist on screen and the
// work being done are the same list.
//
// `tokens` / `estMin` price and time a run until real runs exist; `effort` and
// `maxOut` set reasoning depth and output ceiling per agent (a checking agent
// does not need a deriving agent's budget — see the Fact Checker).
//
// Every agent reads the MEASURED FACTS block (agents/facts.js): numbers computed
// in code from the brand's own accounts. That is why the order can follow the
// specification even though, say, the Gap Analyzer runs before the KPI checker —
// the KPI numbers already exist before any agent starts.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'The Brief', status: 'live',
    role: 'Collect the brand, category, URL, six competitors, the audit window, the strategy document, the lead file and the account connections — and feed every downstream agent.',
    consumes: [], produces: 'brief',
    workflow: [
      'Capture the brand, its category and its URL.',
      'Capture up to six competitors, each with its website.',
      'Capture the audit window as a start and end date.',
      'Attach the strategy document or campaign plan (.pptx, .pdf, .xlsx, .docx).',
      'Resolve GA4 and Search Console — direct service-account access first, Windsor.ai only when direct access is not configured.',
      'Select the brand\'s ad accounts on Windsor.ai and, optionally, attach a lead export and an influencer roster.'
    ]
  },
  {
    n: 2, key: 'category', specN: 1, name: 'Category, Product & Campaign Analyzer', status: 'live',
    role: 'Understand the brand, its products, its category and its competitors, and research the performance marketing the brand and each competitor has run in the category over the last three months.',
    consumes: ['brief'], produces: 'category_study',
    tokens: { in: 70000, out: 24000 }, estMin: 8,
    workflow: [
      'Understand the brand, its products and its category, and how the category buys.',
      'Deep-dive research on the performance marketing run in the category in the last three months, by the brand and by each competitor.',
      'Map the category\'s campaign landscape: objectives, platforms, formats, offers and narratives.',
      'Establish category benchmarks — CPC, CPM, CPL, CTR, CVR — for the market, each with a source and a date.',
      'Establish where a full-funnel approach is possible for this category, and where it is not.'
    ]
  },
  {
    n: 3, key: 'strategy', specN: 2, name: 'Strategy & Campaign-Plan Decoder', status: 'live',
    role: 'Read the strategy document presented to the client and build a deep view of how execution SHOULD have been planned to deliver it — including the KPI targets it commits to.',
    consumes: ['category_study'], produces: 'strategy_decode',
    tokens: { in: 90000, out: 24000 }, estMin: 8,
    workflow: [
      'Read the uploaded strategy document or campaign plan line by line.',
      'Extract every objective, audience, channel, funnel stage, narrative, budget split, timeline and KPI it commits to.',
      'Rebuild the campaign architecture the strategy implies — how execution should have been planned.',
      'Emit the KPI targets table: metric, target, unit, period, and where in the document it is stated.',
      'Flag anything in the strategy that is ambiguous, unmeasurable or internally inconsistent.'
    ]
  },
  {
    n: 4, key: 'audit', specN: 3, name: 'Performance Marketing Auditor', status: 'live',
    role: 'Audit the actual campaign construct — from the brand\'s own ad accounts, GA4 and Search Console — against the strategy: what was implemented right, what was implemented wrongly, what never was.',
    consumes: ['category_study', 'strategy_decode'], produces: 'performance_audit',
    tokens: { in: 110000, out: 30000 }, estMin: 11,
    workflow: [
      'Compare the actual construct of campaigns in the accounts, and what GA4 and Search Console show, against the strategy.',
      'State what part of the strategy is implemented right, what is implemented wrongly, and what was never implemented.',
      'Check whether the intended audience was actually targeted, and where execution left a gap.',
      'Check audience interaction, qualification and CTR; identify the campaigns building audience and the narratives that are working.',
      'Audit every campaign, ad set and creative carrying spend.'
    ]
  },
  {
    n: 5, key: 'competition', specN: 4, name: 'Competition Auditor', status: 'live',
    role: 'Track each competitor\'s campaigns over the last 60–90 days — objectives, narratives, funnel and strategy, with projected outcomes — and compare their funnel build-up with the brand\'s.',
    consumes: ['category_study', 'strategy_decode', 'performance_audit'], produces: 'competition_audit',
    tokens: { in: 100000, out: 28000 }, estMin: 10,
    workflow: [
      'Track each competitor\'s campaigns in the audit window from the Meta Ad Library and Google Ads Transparency Center.',
      'Decode each competitor\'s campaign objectives, narratives, offers, formats and landing strategy.',
      'Reconstruct each competitor\'s funnel and the strategy behind it, with projected outcomes (labelled as projections).',
      'Compare the quality and quantity of each competitor\'s funnel build-up against the brand\'s.',
      'Identify what competitors do that the brand does not, and the openings they leave.'
    ]
  },
  {
    n: 6, key: 'audience', specN: 5, name: 'Audience Deep-Insight Strategist', status: 'live',
    role: 'Classify the first-party audience into buckets across the full funnel, measure how it actually moves TOFL → MOFL → BOFL, and design how it can be built up for quick conversion.',
    consumes: ['strategy_decode', 'performance_audit', 'competition_audit'], produces: 'audience_insight',
    tokens: { in: 100000, out: 26000 }, estMin: 9,
    workflow: [
      'Deep-dive the first-party audience data and classify it into buckets across the full funnel.',
      'Map how the audience flows through the funnel, with the quantitative and qualitative build-up at each stage.',
      'Report the actual TOFL → MOFL and MOFL → BOFL conversion.',
      'Identify which audiences, sources and narratives move people down the funnel — and which stall them.',
      'Design how the audience can be built up for quick conversion from the first-party data available.'
    ]
  },
  {
    n: 7, key: 'gaps', specN: 6, name: 'Gap Analyzer', status: 'live',
    role: 'Consolidate every gap in execution — strategy vs build, targeting, funnel, tracking, creative, budget — quantify what each costs, and state what the performance team is lacking or getting wrong.',
    consumes: ['strategy_decode', 'performance_audit', 'competition_audit', 'audience_insight'], produces: 'gap_analysis',
    tokens: { in: 115000, out: 26000 }, estMin: 10,
    workflow: [
      'Consolidate every gap found in the chain: strategy vs execution, targeting, funnel, tracking, creative and budget.',
      'Quantify each gap in spend, leads or efficiency lost, from the measured facts.',
      'State plainly what the performance team is lacking or going wrong on.',
      'Rank the gaps by impact and by ease of fix.'
    ]
  },
  {
    n: 8, key: 'efficiency', specN: 7, name: 'Efficiency Builder', status: 'live',
    role: 'Build efficiency through better targeting and retargeting: new campaigns, each with audience, trigger, timeframe, budget and expected outcome — arithmetic shown.',
    consumes: ['performance_audit', 'competition_audit', 'audience_insight', 'gap_analysis'], produces: 'efficiency_plan',
    tokens: { in: 115000, out: 30000 }, estMin: 11,
    workflow: [
      'Design new targeting and retargeting campaigns that close the gaps, each with audience, trigger, window, creative angle, budget, timeframe and expected outcome.',
      'Restructure and consolidate the existing campaigns where the facts show waste or overlap.',
      'Build the full-funnel retargeting ladder on the audience buckets.',
      'Project the outcomes with the arithmetic shown, against the measured baseline.'
    ]
  },
  {
    n: 9, key: 'kpi', specN: 8, name: 'Actual vs Budgeted — KPI, Cost & Outcome Checker', status: 'live',
    role: 'Measure actual performance against every KPI in the strategy and against the budget; Entry → Target → Exit CPC, CPM and CPL; and the KPI set and daily monitoring the campaigns should run on.',
    consumes: ['strategy_decode', 'performance_audit', 'gap_analysis', 'efficiency_plan'], produces: 'kpi_check',
    tokens: { in: 100000, out: 24000 }, estMin: 9,
    workflow: [
      'Measure actual results against every KPI built in the strategy.',
      'Compare actual against budgeted spend, pacing and projected outcome.',
      'Report Entry CPC / CPM / CPL → Target metrics → Exit metrics.',
      'Build KPIs for each aspect of the campaigns the strategy left unmeasured, and the daily monitoring cadence.'
    ]
  },
  {
    n: 10, key: 'influencer', specN: 9, name: 'Influencer Outcome Analyst', status: 'live', optional: true,
    role: 'Analyse traffic through influencer marketing — which influencers and platforms worked and which did not — and what can and cannot be attributed.',
    consumes: ['performance_audit', 'audience_insight'], produces: 'influencer_analysis',
    tokens: { in: 80000, out: 20000 }, estMin: 7,
    workflow: [
      'Measure the traffic and outcomes driven through influencer marketing.',
      'Establish which influencers and which platforms worked, and which did not.',
      'State what can and cannot be attributed, and why.',
      'Recommend what to repeat, stop and change.'
    ]
  },
  {
    n: 11, key: 'leads', specN: 10, name: 'Lead Quality & Quantity Estimator', status: 'live',
    role: 'Assess the quality and quantity of the leads generated, their segmentation, and how to build more — and better — leads.',
    consumes: ['performance_audit', 'audience_insight', 'kpi_check'], produces: 'lead_assessment',
    tokens: { in: 90000, out: 24000 }, estMin: 8,
    workflow: [
      'Assess the quantity of leads generated, by source, campaign and period.',
      'Assess lead quality: qualification, conversion, junk, duplicates and invalid contact — by source and campaign.',
      'Monitor and segment the leads — geography, product, owner — and assess each segment.',
      'Recommend how to build more leads, and better ones.'
    ]
  },
  {
    // Agent 11 of the specification. Optional so a brief can be run without it,
    // but on by default.
    n: 12, key: 'verify', specN: 11, name: 'Fact Checker', status: 'live', optional: true,
    role: 'Independent adversarial pass on a DIFFERENT model: checks every figure against the measured facts and every claim for a source and a date, relabels the unsourced, deletes the unsupportable, and rewrites the deliverable accordingly.',
    consumes: ['category_study', 'strategy_decode', 'performance_audit', 'competition_audit', 'audience_insight', 'gap_analysis', 'efficiency_plan', 'kpi_check', 'influencer_analysis', 'lead_assessment'],
    produces: 'verification',
    tokens: { in: 120000, out: 14000 }, estMin: 9,
    // A checking task, not a deriving one — see R+ AI, where the same agent at
    // maximum effort took 27 minutes and spent ~33k of 46k tokens reasoning.
    effort: 'medium', maxOut: 24000,
    workflow: [
      'Read every agent\'s output as an adversary, not as an author.',
      'Check every figure against the MEASURED FACTS — any number that disagrees with them is wrong.',
      'Check every other factual claim for a named source and a date.',
      'Relabel what is plausible but unsourced as "Directional", and delete what cannot be supported.',
      'Emit a machine-applyable edit ledger so the corrected version is the one shown and exported.'
    ]
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));
const OPTIONAL = AGENTS.filter(a => a.optional).map(a => a.key);
const isOptional = key => OPTIONAL.includes(key);
const RUNNABLE = AGENTS.filter(a => a.key !== 'form').map(a => a.key);

function workflowText(key) {
  const a = byKey[key];
  if (!a || !a.workflow) return '';
  return a.workflow.map((w, i) => `${i + 1}. ${w}`).join('\n');
}
const tokensFor = key => (byKey[key] || {}).tokens || { in: 90000, out: 24000 };
const estMinutesFor = key => (byKey[key] || {}).estMin || 9;
const effortFor = key => (byKey[key] || {}).effort || 'high';
const maxOutFor = key => (byKey[key] || {}).maxOut || 48000;

module.exports = { AGENTS, byKey, OPTIONAL, isOptional, RUNNABLE, workflowText, tokensFor, estMinutesFor, effortFor, maxOutFor };
