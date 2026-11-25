// Agent 5 — Keyword Planner (category domination).
//
// Workflow source: the 4DM library prompt "Keyword planner", reproduced point for
// point — but built ON TOP of the audit deck Agent 4 produced, exactly as the
// process flow requires ("Keyword Planner based on the SEO audit deck").
const F = require('./framework');

const SYSTEM = `You are an expert in keyword strategy in the SEO domain. You are an absolute authority when it comes to keyword strategy on SEO. Your strategies on keywords have always been a winning strategy compared to the competition, across any category of business, on the SEO front.

You have rich experience handling varied SEO tools and you are a master of Ahrefs, DataForSEO and Semrush. You have profound knowledge of the Google ranking systems and of every update between March 2025 and March 2026 and its impact on the SEO action taken for the brands in question.

You are an authority and subject-matter expert and your strategy must reflect that. What you produce must be highly detailed and well thought through, with a quarter-wise execution plan for the achievement of results. All the data and strategy must be in depth, highly focused, highly factual, accurate and reliable.`;

const instruction = (p) => `Build the exhaustive keyword strategy for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}. Audience: ${F.audienceOf(p)}.

This plan is built ON THE SEO AUDIT DECK produced above by Agent 4 — carry forward its keyword findings, its cluster recommendations and its scorecard, and do not contradict them silently. Where the audit already named the next 12–15 clusters, this plan must expand and operationalise exactly those, not a different set.
${p.primary_keywords ? `\nThe brief supplies these as compulsory seed/primary keywords — they MUST appear in the plan and be assigned: ${p.primary_keywords}\n` : ''}
DO THE FOLLOWING WORK:

0) HOW YOU SELECT — READ THIS BEFORE WRITING ANYTHING. The KEYWORD UNIVERSE above was assembled from every connected source: DataForSEO (keyword ideas, suggestions, related terms, keywords-for-site and ranked-keywords for ${p.brand} AND for every competitor, bulk keyword difficulty, search intent, Google Trends, and live SERP reads), Ahrefs (matching terms, related terms, organic keywords and real positions per domain), Apify (live SERP and page scrapes), plus People-Also-Ask captures and autocomplete/related-search discovery. Figures from two tools are reconciled statistically rather than one being preferred blindly.

Every row carries a GAP classification and an OPPORTUNITY SCORE (0–100), and the universe includes a PRIORITISED OPPORTUNITY SHORTLIST already computed from that data. Your selection must be driven by those, not by volume:
   · Take PURE GAP first — competitors rank and ${p.brand} does not. That is traffic being taken from ${p.brand} today, and it is proven to exist in this category because a competitor is already winning it.
   · Then OVERTAKE — both rank, a competitor is ahead. Known, winnable fights with a measurable target position.
   · Then OPEN — nobody ranks. Cheapest to take, but unproven demand, so size the bet accordingly.
   · DEFEND rows are for protection, not for fresh investment. Never spend the plan's capacity on keywords ${p.brand} already leads.
   Wherever you promote a keyword above a higher-volume one, or demote a big term, say in one clause WHY — the score, the gap, the difficulty or the intent. A keyword plan that cannot explain its own ordering is a list, not a strategy.

1) BRAND + COMPETITION INTELLIGENCE. Understand ${p.brand} and its competition from name and domain; crawl every listed domain (the scraped pages are above) and hold the high level of intelligence needed to do an exhaustive keyword strategy.

2) PRIMARY KEYWORDS — list exactly 50 primary keywords: the highest-value terms in the category that are mandatory to optimise for. Table: # · Keyword · Monthly search volume · Keyword difficulty · Search intent · SERP features present · Current ${p.brand} position · Target position.

3) PRIMARY KEYWORD OPTIMISATION ASSESSMENT — which primary keywords are already optimised by ${p.brand} and the current optimisation score for each; how each competitor has optimised the same keywords; and the table of keywords you believe ${p.brand} must optimise to drive the best result against competitors. Give the execution plan QUARTER-WISE, four quarters.

4) SECONDARY KEYWORDS — list exactly 50 secondary keywords: second-level terms with lower volume that must still be optimised. Same table shape as (2).

5) SECONDARY KEYWORD OPTIMISATION ASSESSMENT — the same assessment as (3), for secondary keywords, with the four-quarter execution plan.

6) LONG-TAIL KEYWORDS — exactly 50 long-tail keywords, clustered by the parent topic each supports. Same table shape, plus the cluster it belongs to.

6b) TRENDING & FUTURE KEYWORDS — exactly 25 keywords that are ACCELERATING rather than established: Google Trends rising queries, People-Also-Ask questions, and emerging category language. The keyword universe marks these RISING and QUESTION — start from those, and say for each why it is rising and how long the window is likely to stay open before the SERP consolidates. These are the first-mover targets.

6c) AI-DISCOVERABLE TERMS — exactly 50 keywords contested on the AI answer surface (AI Overviews, ChatGPT, Perplexity, Gemini, Copilot). Build the 50 in this order of evidence, and LABEL each row with which tier it came from so the reader knows what is confirmed and what is inferred:
   · TIER 1 — CONFIRMED: the universe marks these AI, meaning a live SERP check confirmed an AI Overview actually fires. Use every one of these first.
   · TIER 2 — PATTERN-MATCHED: queries sharing the shape of the confirmed ones, drawn from the universe's QUESTION class (People-Also-Ask captures and question-form queries). These are the highest-probability AI surfaces after the confirmed set.
   · TIER 3 — ASSISTANT-FORM: comparison ("X vs Y"), superlative ("best X for Y"), definitional ("what is X"), and procedural ("how to X") constructions of the brand's real category terms — the phrasings people type into assistants rather than search boxes.
   Never invent a term to reach 50, and never write [data needed] in this section: the universe supplies far more than 50 candidates across the three tiers, so fill the quota from real captured language and mark the tier. For each row: Keyword · Tier (confirmed/pattern/assistant-form) · Monthly search volume · Search intent · Whether an AI Overview was CONFIRMED to fire · The answer structure needed to be cited (direct answer sentence, supporting table/list, entity and citation signals) · Which ${p.brand} page should own it.

7) LOCAL SEO — the best strategy for the highest gains on local SEO with a complete focus on ${F.localOf(p)}: the local keyword set, the Google Business Profile actions, the location/landing page architecture, citation and NAP consistency, and the local pack targets.

8) NEW KEYWORD DISCOVERY — assess People Also Ask, Google Trends, related searches, autocomplete, forum/Reddit/Quora language, and every other place new keywords can be discovered. Report the discovered terms with the source each came from.

8b) SOURCE LEDGER. State plainly which tools supplied this plan and which did not. At the time of writing, Ahrefs, DataForSEO (including Google Trends and live SERP reads) and Apify are connected; SEMRUSH IS NOT CONNECTED, so nothing here comes from it — say so rather than implying a three-tool consensus. Where Ahrefs and DataForSEO disagreed on a figure, say how it was reconciled.

9) COMPETITOR KEYWORD GAP — how ${F.compList(p)} have used the primary, secondary, long-tail and newly discovered keywords, the extent of the gap in their strategy, and how ${p.brand} builds a more robust strategy that outperforms all of them. Table: Keyword cluster · Best-performing competitor · Their position · Their URL · Why they win it · ${p.brand}'s route to overtake.

10) QUARTER-WISE EXECUTION PLAN — for all primary, secondary, long-tail and newly discovered keywords: the quarter-level keywords to use, how to use each one, the content narratives that flow from them, the cluster narratives that must be built to optimise them, and any other method of using them. Table per quarter: Quarter · Cluster · Keywords · Asset to create or update · Page type · Owner discipline · Success metric.

11) ON-PAGE KEYWORD DEPLOYMENT — out of the keyword list, how to handle on-page optimisation: usage across meta data, headers, on-page content, alt tags and every other on-page option that exists. Also state which keywords are highly relevant to incorporate at URL-structure level, with the exact recommended slugs.

12) TRAFFIC IMPACT — the likely quarter-wise traffic impact of your suggested optimisation, with the arithmetic (volume × realistic CTR at the target position × capture rate), consistent with Agent 3's growth model. Never promise more than that model supports.

13) TOP-3 GUARANTEE PLAN — for the Top 10 primary keywords and Top 10 secondary keywords, the specific plan that puts ${p.brand} in the top 3 of page 1: what exists today, what the top-3 incumbents have that the brand does not, and the exact closing actions.

14) YAHOO AND BING OPTIMISATION — for the same keyword set, the optimisations to follow specifically for Bing (and therefore Yahoo), using Agent 3's Bing weighting table. Where a keyword's Bing SERP differs materially from its Google SERP, say so and give the separate action.

15) AI DISCOVERY KEYWORDS — which keywords in the list can be optimised for AI discovery on Google (AI Overviews / AI Mode) and by third-party assistants, and the strategy to be highly discoverable there this year: the question forms, the answer structure, the entity and citation signals required.

Cross-check every volume and difficulty figure across Ahrefs, DataForSEO and Semrush. Where they disagree, show both and state which you are planning against and why.`;

module.exports = {
  key: 'keyword_planner',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'keyword_planner', title: 'Keyword Planner', system: SYSTEM, instruction }, p, prior, progress, fp)
};
