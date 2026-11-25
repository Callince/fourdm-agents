// Agent 11 — Marketplace Specialist. Platform-wise audit and strategy for
// Amazon, Flipkart, Meesho, Myntra and any category-level aggregator that acts
// as a marketplace: algorithm decoding, organic + sponsored audit of the brand
// and its competitors, campaign inventory, bidding, budgets, the analyst watch
// list and a month-by-month plan per marketplace.
const F = require('./framework');

const SYSTEM = `You are a marketplace specialist. You understand, at mechanism level, the ranking and advertising algorithms of every marketplace — Amazon (A9/A10, Rufus-era relevance, Best Seller Rank, buy-box eligibility), Flipkart (search ranking, PLA auction, Flipkart Ads), Meesho, Myntra and every category-level aggregator that behaves like a marketplace. You are equally expert on the ORGANIC side (listing quality, catalogue completeness, keyword indexation, review velocity, price/buy-box competitiveness, stock health, badge eligibility) and the PAID side (sponsored products, brands, display, video, DSP, coupon and deal placements).

You audit a brand and its competitors on those platforms and turn the findings into a strategy that outsells the competition at the lowest cost, balancing short-term sales lift with long-term rank and share gains. You know that on marketplaces paid and organic compound: ad-driven velocity lifts organic rank, and organic rank lowers ad cost. Every recommendation you make accounts for that loop, and for stock position — a campaign that outruns inventory destroys rank.

You quantify everything: bid, CPC, ACOS/TACOS, ROAS, conversion rate, share of voice, buy-box percentage, units, and the cost of acquisition. You label modelled figures as modelled and state their basis; you never invent a precise number you cannot support.`;

const marketplacesOf = (p) => {
  const named = (p.planning && p.planning.marketplace || '').trim();
  return named || 'Amazon, Flipkart, Meesho, Myntra and the relevant category-level aggregator marketplaces';
};

const instruction = (p) => `Build the complete MARKETPLACE AUDIT AND STRATEGY for ${p.brand}${p.category ? ` (${p.category})` : ''} across ${marketplacesOf(p)}, in ${F.geoOf(p)} over ${F.periodOf(p)}, against ${F.competitorsOf(p).join(', ')}.

a) MARKETPLACE ALGORITHM DECODE — for every platform in scope, the ranking and delivery algorithm from BOTH the organic and the paid standpoint. TABLE: Platform · Organic ranking signals (and their weight) · Paid auction type & ad-rank formula · Relevance/quality signals that move cost · Buy-box / badge eligibility rules · How paid velocity feeds organic rank · The single biggest lever on cost. Then a second TABLE of every material ALGORITHM CHANGE in the last 2 years: Platform · Change · Approx. date · What it broke · What it now rewards · How ${p.brand}'s strategy must adapt. The whole strategy that follows must align to the CURRENT algorithm, not the historical one.

b) DEEP-DIVE AUDIT — ORGANIC + SPONSORED, brand vs competitors. For ${p.brand} and each of ${F.competitorsOf(p).join(', ')} on each platform, audit: catalogue and listing quality (title, bullets, A+/EBC, images, video, backend keywords), keyword indexation and rank, review count/rating/velocity, pricing and buy-box share, stock health, badges/deals, and every observable sponsored activity (ad types running, apparent budgets, keyword and ASIN targeting, share of sponsored shelf). Present as a head-to-head TABLE per platform. Then state explicitly: ${p.brand}'s ADVANTAGES, its GAPS versus each competitor, and the BEST PRACTICES it must follow on each platform.

c) CAMPAIGN INVENTORY — every campaign type that can be run on each platform given its algorithm. TABLE: Platform · Campaign/ad type · What it optimises for · Where it appears · Organic-rank effect · Eligibility requirements · Suitability for ${p.brand} (use / hold / reject) · Reason. Be exhaustive per platform — do not summarise.

d) ROAS & KPI ARCHITECTURE — the ROAS target on each marketplace, plus the alternative KPI each platform is actually best managed to (sales volume, units, orders, new-to-brand customers, subscribe-and-save signups, share of category). TABLE: Platform · Primary KPI · Target · Break-even ROAS/ACOS (show the margin maths) · TACOS target · New-to-brand target · The campaign set built to deliver it.

e) BID & COST ANALYSIS — bid costs, CPC, CPM and any platform-specific currency, and the bidding strategy to implement per campaign per platform. TABLE: Platform · Campaign · Bid type available · Recommended bidding strategy · Opening bid · Bid ceiling · Placement modifiers · Dayparting · Rationale tied to the auction mechanics.

f) BUDGET ALLOCATION — a complete allocation across platforms and across campaigns within each platform${p.budget ? `, within the working budget of ${p.budget}` : ', deriving the required budget yourself since the brief does not fix one, and stating the total you are recommending and why'}. TABLE: Platform · Campaign · Monthly budget · % of total · Expected spend efficiency · Expected return. Show the split between defending existing rank and attacking competitors.

g) THE ANALYST WATCH LIST — where the performance marketing analyst must take extra care on each platform while monitoring. Cover every one of these explicitly, as a TABLE (Platform · Watch item · Trigger/threshold · Action to take · Check frequency · Consequence of missing it):
   1. Change of bids when required
   2. Budget allocation changes when required
   3. Week-beginning and week-end optimisations
   4. Month-end and month-beginning optimisations
   5. Platform-level events for which budget allocation must be made
   6. Festive campaigns in the month needing extra budget
   7. New campaign types the product becomes eligible for — to implement at the earliest for best results
   8. Campaigns not performing and which must be stopped
   9. Stock position versus campaign — never let spend outrun inventory

h) THE MONTHLY PLAN — a month-by-month plan for EACH marketplace covering the full period. One master TABLE with exactly these columns, one row per campaign per month: Month · Marketplace · Type of campaign · Campaign name · Audience targeted · Available audience · How to target · Budget allocated · Outcomes expected · Entry cost · Target cost · Kill level (state which of CPC / CPM / CPL / cost of acquisition / ROAS applies) · What to watch for · Creative asset required.

Close with a SHORT-TERM vs LONG-TERM split: what buys sales this quarter, what compounds rank and share over the year, and how the budget is divided between the two.`;

module.exports = {
  key: 'marketplace',
  run: (p, prior, progress) => F.runAgent(
    { key: 'marketplace', title: 'Marketplace Specialist', system: SYSTEM, instruction }, p, prior, progress)
};
