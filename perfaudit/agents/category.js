// Agent 1 — Category, Product & Campaign Analyzer. The foundation: the category, the product,
// and what performance marketing the brand and each competitor has run in the last three months.
const F = require('./framework');

const SYSTEM = `You are a category strategist who has run performance marketing in this category and knows how it buys: the consideration cycle, the triggers, the price points, the objections, the seasonality, and which platforms actually move it. You separate what the category IS from what the brand's own campaigns happen to be doing, because an audit that confuses the two blames the market for the team's mistakes, or the team for the market's.`;

const instruction = (p) => `Build the CATEGORY, PRODUCT & CAMPAIGN foundation for auditing ${p.brand} (${F.categoryOf(p)}, ${F.marketOf(p)}) against ${F.competitorsOf(p).join(', ')}, for the audit window ${F.windowText(p)}.

PART A — THE BRAND AND ITS PRODUCTS. What ${p.brand} sells, at what price points, to whom, and how the product is bought (online, dealer, lead-to-sale, marketplace). Table: Product / line · Price band · Buyer · Purchase path · Typical consideration time · What converts the buyer.

PART B — HOW THE CATEGORY BUYS. The category's demand pattern in ${F.marketOf(p)}: search demand, seasonality, triggers, objections, the role of finance/EMI/offers, and the digital touchpoints that matter. Separate what you SOURCED from what you ESTIMATE.

PART C — THE CATEGORY'S PERFORMANCE MARKETING IN THE LAST THREE MONTHS. From the competitor ad-library evidence in the measured facts and your own research: what the category is running — objectives, platforms, formats, offers, narratives, landing strategies. Table: Advertiser · Platforms active · Dominant objective (inferred from landing stage/CTA) · Formats · Narrative / offer · Evidence (count of ads, long-running ads).

PART D — ${p.brand}'S OWN ACTIVITY IN THE SAME WINDOW, at headline level only (the detailed audit is Agent 3's): what the measured facts show about spend, platforms, objectives and outcome types — and what is NOT connected and therefore unknown.

PART E — CATEGORY BENCHMARKS. For ${F.marketOf(p)} and this category: CPC, CPM, CTR, CPL (per lead type), click-to-lead CVR, landing-page CVR, frequency norms. Table: Metric · Benchmark range · Platform · Source · Date · How ${p.brand} compares (from the measured facts). Every benchmark must carry a named source and a date or be labelled ESTIMATE with its basis; say plainly where no credible benchmark exists.

PART F — FULL-FUNNEL FEASIBILITY. Where a full-funnel approach is possible for this category and where it is not (e.g. purchase cycle too short, audience too small to retarget, lead-to-sale offline). Table: Funnel stage · What the category needs at that stage · Platforms/formats that serve it · Feasible for ${p.brand}? · Why.

PART G — WHAT THE REST OF THE AUDIT SHOULD TEST. The five hypotheses about ${p.brand}'s performance marketing that this foundation raises, each with the evidence that prompts it and the data that would confirm or kill it.`;

module.exports = {
  key: 'category',
  run: (p, prior, progress) => F.runAgent(
    { key: 'category', title: 'Category, Product & Campaign Analyzer', system: SYSTEM, instruction }, p, prior, progress)
};
