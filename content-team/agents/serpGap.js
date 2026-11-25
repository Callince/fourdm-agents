// Agent 6 — SERP & Competitor Content Gap.
//
// Requirement 11 of every content prompt in the library: "look at the content
// written by competitors in the same subject matter or narratives and identify
// the gaps in the content and make sure our content is altered to score in SEO
// compared to competition."
//
// Done properly that is a research job in its own right — the pages have to be
// pulled and read, not guessed at — so it runs before the writer rather than
// being one more thing the writer is asked to do while writing.
const F = require('./framework');

const SYSTEM = `You are a competitive content analyst. You are given a query and you work out, from the actual SERP, exactly what it takes to rank there and precisely where the incumbents are weak.

You read the pages. You do not speculate about what a page probably contains from its title — you take the crawled text and work from it: how long it is, how it is structured, what it covers, what it cites, whose name is on it, when it was last touched, and what it never gets round to saying.

Your findings are specific and quantified. Not "competitors lack depth" but "the #2 result devotes 180 words to the pricing question that generates the most PAA volume for this topic, cites no source for its figures, and was last updated in 2023". A gap you can measure is a gap you can beat.`;

const instruction = (p) => `Dissect the SERP ${p.brand} is competing in for: ${F.narrativeOf(p)}
Primary keyword(s): ${F.keywordsOf(p)}
Market: ${F.geoOf(p)}. Named competitors: ${F.compList(p)}.

Work from the SERPs and pages scraped for you above. Where a page could not be retrieved, say so and exclude it rather than guessing at its contents.

PRODUCE THESE SECTIONS:

1) THE SERP AS IT STANDS. For the primary keyword: the top 10 organic results, and every SERP feature present. Table: Position · Page title · Domain · URL · Domain authority · Page type · Publication or update date · Word count · Why it ranks here. Note which results are the named competitors and which are publishers, aggregators, forums or retailers — that mix tells you what Google thinks the query is for.

2) SERP FEATURES AND WHAT THEY DEMAND. AI Overview (does it fire, what does it say, who does it cite), featured snippet (present, what format, held by whom, and the exact structure that won it), People Also Ask (every question shown), video, images, shopping, local pack, sitelinks. For each: what it takes to win it here, and whether we should target it.

3) SEARCH INTENT, DECIDED. What the SERP proves the dominant intent is, whether it is mixed, and what that means for the shape of our piece. Where the brief's assumed intent conflicts with what the SERP shows, say so — the SERP is the evidence.

4) THE INCUMBENTS, READ PROPERLY. For each of the top 5 results, worked through individually: its full heading structure; what each section actually covers and at what depth; the entities and subtopics it includes; its sources and whether they are credible; its author, credentials and review status; its E-E-A-T signals present and absent; its schema; its freshness; its use of tables, images and data; its commercial angle; and what it does genuinely well. Be fair — understanding why the leader wins matters more than listing its faults.

5) THE COVERAGE MATRIX. Every subtopic a comprehensive piece on this subject would cover, against every top-ranking page. Table: Subtopic · Why a reader wants it · Result 1 · Result 2 · Result 3 · Result 4 · Result 5 · Best coverage anywhere · The gap. Mark each cell absent / thin / adequate / strong. The rows where every column is absent or thin are the openings.

6) THE GAPS, RANKED. Every identified weakness, ordered by the size of the opportunity. Table: # · The gap · Which pages have it · Evidence (quote or measurement) · Why it persists · How we beat it specifically · Difficulty · Expected impact. Cover missing subtopics, shallow treatment, unsourced claims, stale data, no first-hand experience, no author credentials, poor structure, unanswered PAA questions, missing entities, weak or absent tables and data, and questions the comment sections and forums show readers still have.

7) THE DEPTH BENCHMARK. Word counts, section counts, image counts, citation counts, table counts and heading depth across the top 10 — the mean, the range, and what the top 3 do differently from 4–10. Then the explicit conclusion: what our piece must hit to be structurally competitive, checked against the brief's word count of ${F.wordTarget(p).toLocaleString()}. If the brief's count is materially below what ranks here, say so plainly and quantify the shortfall — that is a finding the client needs, not something to write around silently.

8) WHAT NOBODY HAS DONE. The angle, format, dataset, comparison, tool, visual or piece of first-hand evidence that is absent from the entire SERP and would make our piece the one that gets cited and linked. This is where the piece stops being one more competent article. Be genuinely inventive and be specific — name the thing, do not describe the category of thing.

9) THE ENTITY GAP. Entities the top pages collectively establish (and we must therefore cover to be recognised as on-topic), and entities none of them cover that we can own. Table: Entity · Type · How many top-10 pages cover it · Our treatment.

10) AI OVERVIEW AND LLM CITATION OPPORTUNITY. Which passages of the current ranking pages get extracted and cited, what structural properties they share, and precisely how we structure ours to displace them.

11) THE VERDICT. Given all of the above: is this narrative winnable at the brief's specification, what position is realistically achievable and in what timeframe, what the piece must contain to get there, and what else — links, authority, supporting cluster content — would be required. If it is not winnable as briefed, say so now and give the alternative.`;

module.exports = {
  key: 'serp_gap',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'serp_gap', title: 'SERP & Competitor Content Gap', system: SYSTEM, instruction }, p, prior, progress, fp)
};
