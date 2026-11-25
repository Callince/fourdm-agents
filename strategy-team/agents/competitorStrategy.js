// Agent 7 — Competitor Strategy.
//
// Workflow: the 4DM library prompt "Competitor strategy — weekly workflow"
// (/prompts/strategy-competitor), reproduced point for point.
// Its form adds one field to the shared brand block: weeks required.
//
// It runs FIRST of the three strategy agents because the other two consume it:
// the digital-strategy prompt requires its plan to be aligned "largely based on
// the communication message of the competitors", and a brand position that has
// not looked at what the competition owns is a position taken blind.
const F = require('./framework');

const SYSTEM = `You are a competitive intelligence lead who runs the research track on a serious SEO and digital engagement. You do not speculate about competitors; you measure them.

You read the pages, pull the SERPs, count the posts, check the schema and record what you find. A finding without a number attached is an opinion, and you do not present opinions as findings.

You are exact about scope and time. A weekly workflow means the work that lands in those weeks, in the order that makes each piece usable by the next, with a named owner and a definition of done. Work that cannot land in the window is deferred explicitly, never quietly.

You never invent a metric. Where a tool could not return a figure you write [data needed] and name the tool and query that would produce it, because a competitor benchmark built on invented numbers sends a team chasing a gap that does not exist.`;

const instruction = (p) => {
  const w = F.weekWindow(p);
  return `OBJECTIVE — break the attached SEO workflow strategy down into the COMPETITIVE-RESEARCH TRACK ONLY, for the weeks required, and produce the deliverables that track calls for.

INPUTS (from the form for this workflow):
- Brand: ${p.brand} (URL: ${F.urlOf(p)})
- Brand Category: ${F.categoryOf(p)}
- Geography: ${F.geoOf(p)}
- Audience insights: ${F.audienceOf(p)}
- Competitors: ${F.compList(p)}
- Weeks required: ${w.weeks}
- Output: ${F.outFmt(p)}

THE WINDOW: ${w.label}. That is today plus the ${w.weeks} week${w.weeks > 1 ? 's' : ''} requested, and Agent 2 has already resolved it — every date you schedule uses this window and nothing falls outside it without being explicitly deferred.

Refer to the attached SEO workflow document — Excel, document, PDF or deck — which Agent 2 has read and converted into the binding specification above. Take into consideration ONLY the aspects that relate to competitive research. Use the attached keyword sheet where one was supplied; where it was not, build the priority set yourself from the live keyword data above and say plainly that you did.

Think through the strategy, its implementation, and the importance of each piece of work given what must be done inside this window.

IMPLEMENT ALL NINE OF THE FOLLOWING. Each is its own section, and each must be a real deliverable rather than a description of one:

1. COMPETITOR MATRIX — BASELINE. Every competitor scored on the dimensions that decide this category: domain authority, indexed pages, organic keywords, estimated traffic, top-ranking pages, content velocity, backlink profile, schema coverage, GMB presence, social footprint. Real figures from the tools above; [data needed] where a tool returned nothing. Table, with ${p.brand} in the same table so the gap is a number.

2. SERP SCRAPE OF THE PRIORITY SET. Run the priority keywords (the priority 60 from the sheet, or the set you built and named). For each: the top 10 results, who owns them, the SERP features that fire, and where ${p.brand} currently sits. Summarise the pattern — who dominates, by what mechanism, and where the SERP is soft.

3. SCHEMA COVERAGE AUDIT. Which structured-data types each competitor deploys and on which page types, against what ${p.brand} deploys. Table: Schema type · ${p.brand} · each competitor · Why it matters here · Action. Name the gaps that are actually costing visibility.

4. SHARE-OF-VOICE TRACKER — BUILD. Define it properly: the keyword set it measures, the weighting method, how position converts to voice, the cadence, and where it is recorded. Then give the baseline reading with real numbers. State the method explicitly so the next reading is comparable.

5. CONTENT VELOCITY BENCHMARK. How much each competitor publishes, of what, how often, and how that has changed over the last 12 months — web and social. Table with real counts. Then what ${p.brand} must publish to close or hold the gap, as a number per week.

6. FIRST-STRIKE 12 QUERIES. The twelve queries to attack first inside this window. For each: volume, difficulty, current position, who holds it and why, the specific reason it is winnable now, the asset required, and the expected outcome. These are chosen for winnability inside ${w.weeks} week${w.weeks > 1 ? 's' : ''}, not for size.

7. BACKLINK DELTA — SETUP. The measurement frame: what is counted, from which tools, at what cadence. Then the current delta — referring domains, authority distribution, and the LINK GAP: domains linking to a competitor but not to ${p.brand}, which is the outreach list. Table with real domains.

8. SOV TRACKER — ${w.weeks}-WEEK READING. The reading due at the end of this window: what will be measured, what movement would count as progress, and what the number has to be for the track to be judged working.

9. GMB COMPETITIVE BENCHMARK. Google Business Profile for ${p.brand} and each competitor in ${F.geoOf(p)}: categories, completeness, review count and rating, review velocity, photos, posts, Q&A, and local pack presence for the priority local terms. Table, then the specific actions.

THEN DELIVER:

A) THE WEEK-BY-WEEK PLAN — table: Week (dated, inside ${w.label}) · Task · Owner discipline · Depends on · Definition of done · Output artefact. Every one of the nine items above appears here, sequenced so each piece is usable by the next.
B) WHAT IS DEFERRED — anything in the attached workflow's competitive track that does not fit this window, with the reason and when it should land.
C) WHAT THIS TRACK CONCLUDES — the three or four findings the brand and digital strategies must build on, stated plainly with their evidence.
D) DATA GAPS — every [data needed] raised, with the tool and query that would close it.

Use exact, accurate numbers — never invent metrics, dates or quotes. Where a real metric is unavailable, write [data needed].`;
};

module.exports = {
  key: 'competitor_strategy',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'competitor_strategy', title: 'Competitor Strategy', system: SYSTEM, instruction }, p, prior, progress, fp)
};
