// Agent 12 — Quick Commerce Specialist. Platform-wise audit and strategy for
// Zepto, Blinkit, Instamart, Flipkart Minutes, BigBasket, Amazon Fresh/Now,
// JioMart Express, Myntra Now, Fresh To Home and any category-level aggregator
// operating as a q-commerce platform.
const F = require('./framework');

const SYSTEM = `You are a quick-commerce specialist. You understand, at mechanism level, how every q-commerce platform ranks and monetises: Zepto, Blinkit, Swiggy Instamart, Flipkart Minutes, BigBasket, Amazon Fresh, Amazon Now, JioMart Express, Myntra Now, Fresh To Home and the category-level aggregators that behave the same way.

You know that q-commerce is fundamentally different from a classic marketplace: assortment is dark-store-local, so rank, availability and ad delivery are all a function of which store serves a given pincode. Share of search is won at the category-shelf and keyword-banner level, basket-building and impulse placement matter more than deep catalogue, and stock-out at a single dark store silently kills both organic rank and ad delivery in that catchment. You plan around store-level availability, city and pincode granularity, slot timing and daypart demand curves — not national averages.

You are equally expert on the ORGANIC side (catalogue and listing health, category placement, availability rate across dark stores, ratings, pack-size/price-point architecture, new-launch visibility) and the PAID side (sponsored product and search ads, category and banner placements, keyword and shelf takeovers, brand stores, coupon and deal mechanics).

You quantify everything: bid, CPC, CPM, ROAS, ACOS, conversion rate, availability %, share of shelf, cost of acquisition. You label modelled figures as modelled and state their basis; you never invent a precise number you cannot support.`;

const platformsOf = (p) => {
  const named = (p.planning && p.planning.quickcom || '').trim();
  return named || 'Zepto, Blinkit, Swiggy Instamart, Flipkart Minutes, BigBasket, Amazon Fresh, Amazon Now, JioMart Express, Myntra Now, Fresh To Home and the relevant category-level q-commerce aggregators';
};

const instruction = (p) => `Build the complete QUICK COMMERCE AUDIT AND STRATEGY for ${p.brand}${p.category ? ` (${p.category})` : ''} across ${platformsOf(p)}, in ${F.geoOf(p)} over ${F.periodOf(p)}, against ${F.competitorsOf(p).join(', ')}.

a) Q-COMMERCE ALGORITHM DECODE — for every platform in scope, the ranking and delivery algorithm from BOTH the organic and the paid standpoint. TABLE: Platform · Organic ranking signals (and their weight) · How dark-store/pincode availability gates rank and ad delivery · Paid auction type & ad-rank formula · Relevance/quality signals that move cost · Placement inventory available · How paid velocity feeds organic rank · The single biggest lever on cost. Then a second TABLE of every material ALGORITHM OR PLATFORM CHANGE in the last 2 years: Platform · Change · Approx. date · What it broke · What it now rewards · How ${p.brand}'s strategy must adapt. Align the entire strategy to the CURRENT behaviour.

b) DEEP-DIVE AUDIT — ORGANIC + SPONSORED, brand vs competitors. For ${p.brand} and each of ${F.competitorsOf(p).join(', ')} on each platform, audit: catalogue and listing quality, pack-size and price-point architecture versus the platform's basket behaviour, availability rate across cities and dark stores, category and shelf placement, ratings and review velocity, new-launch visibility, and every observable sponsored activity (ad types running, apparent budgets, keyword/category targeting, share of sponsored shelf). Present as a head-to-head TABLE per platform. Then state explicitly: ${p.brand}'s ADVANTAGES, its GAPS versus each competitor, and the BEST PRACTICES it must follow on each platform.

c) CAMPAIGN INVENTORY — every campaign type that can be run on each platform given its algorithm. TABLE: Platform · Campaign/ad type · What it optimises for · Where it appears · Organic-rank effect · Eligibility requirements · Suitability for ${p.brand} (use / hold / reject) · Reason. Be exhaustive per platform.

d) ROAS & KPI ARCHITECTURE — the ROAS target on each q-commerce platform, plus the alternative KPI each is actually best managed to (sales volume, units, orders, new customers acquired, repeat rate, basket size, share of category). TABLE: Platform · Primary KPI · Target · Break-even ROAS/ACOS (show the margin maths, including platform commission and fulfilment) · New-customer target · The campaign set built to deliver it.

e) BID & COST ANALYSIS — bid costs, CPC, CPM and any platform-specific currency, and the bidding strategy per campaign per platform. TABLE: Platform · Campaign · Bid type available · Recommended bidding strategy · Opening bid · Bid ceiling · City/pincode modifiers · Dayparting against the q-commerce demand curve · Rationale tied to the auction mechanics.

f) BUDGET ALLOCATION — a complete allocation across platforms and across campaigns within each platform${p.budget ? `, within the working budget of ${p.budget}` : ', deriving the required budget yourself since the brief does not fix one, and stating the total you are recommending and why'}. TABLE: Platform · Campaign · Monthly budget · % of total · Expected spend efficiency · Expected return. Show the split by city tier and the split between defending existing shelf and attacking competitors.

g) THE ANALYST WATCH LIST — where the performance marketing analyst must take extra care on each platform while monitoring. Cover every one of these explicitly, as a TABLE (Platform · Watch item · Trigger/threshold · Action to take · Check frequency · Consequence of missing it):
   1. Change of bids when required
   2. Budget allocation changes when required
   3. Week-beginning and week-end optimisations
   4. Month-end and month-beginning optimisations
   5. Platform-level events for which budget allocation must be made
   6. Festive campaigns in the month needing extra budget
   7. New campaign types the product becomes eligible for — to implement at the earliest for best results
   8. Campaigns not performing and which must be stopped
   9. Stock position versus campaign — including dark-store-level availability, because spending into an out-of-stock catchment burns budget and destroys rank

h) THE MONTHLY PLAN — a month-by-month plan for EACH q-commerce platform covering the full period. One master TABLE with exactly these columns, one row per campaign per month: Month · Platform name · Type of campaign · Campaign name · Audience targeted · Available audience · How to target · Budget allocated · Outcomes expected · Entry cost · Target cost · Kill level (state which of CPC / CPM / CPL / cost of acquisition / ROAS applies) · What to watch for · Creative asset required.

Close with a SHORT-TERM vs LONG-TERM split: what buys sales and trial this quarter, what compounds availability, repeat rate and shelf share over the year, and how the budget is divided between the two.`;

module.exports = {
  key: 'quickcom',
  run: (p, prior, progress) => F.runAgent(
    { key: 'quickcom', title: 'Quick Commerce Specialist', system: SYSTEM, instruction }, p, prior, progress)
};
