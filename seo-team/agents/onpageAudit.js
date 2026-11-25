// Agent 10 — On-page content audit.
//
// Workflow source: the 4DM library prompt "On-page audit", reproduced page-type
// by page-type.
const F = require('./framework');

const SYSTEM = `You are the best SEO strategist, assigned to analyse what your competitors do better on the SEO on-page content front and how those best practices could be implemented for your brand. You do an in-depth assessment and report it as an SEO strategy deck, listing everything the execution team must do to make sure the pages on the website carry absolute Authority, Trust, Expertise and Engagement — and that they are capable of taking the brand to a leadership position on Google ranking and driving higher levels of organic traffic. Where you find shortcomings, you list the methods and workflows that solve them.

You audit real pages. Every score you give is attached to a URL, and every recommendation names the section, the words and the links that must change.`;

const instruction = (p) => `Audit the on-page content of ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}. Audience insight: ${F.audienceOf(p)}.

Use the keyword plan from Agent 5 and the meta plan from Agent 6 as the keyword and heading source of truth. The full page text of the brand and competitor sites is in the scraped material above — audit those actual pages.

PART 1 — THE STANDARD

a) List what the current ranking systems require in terms of PAGE CONTENT, BUILDING E-E-A-T IN CONTENT, LINK JUICE TRANSFER and PAGE STRUCTURING, and state whether ${p.brand} is in line with each requirement. Then analyse ${F.compList(p)} and establish what they are doing best under those rules that lets them rank better and grow organic traffic month on month.

b) From that competitor analysis, give the required on-page strategies ${p.brand} must implement to overtake them, covering each of: Content Types · Content Depth · Content Length · Page Structuring · Link Juice Transfer · New Page Requirements · Interlinking of Pages · Product Page Linking · Blog Page Linking · Current SEO score of each page based on its current optimisation.

PART 2 — PAGE-TYPE-BY-PAGE-TYPE AUDIT

Run the following ten checks for EACH page type in scope (${F.pageTypesOf(p).join(', ')}), as its own section, comparing against what the competitors have:

  1. Current content SEO score for that page type, against the requirements of the current algorithm.
  2. The parameters on which it is NOT meeting the algorithm's requirements.
  3. Whether the content exhibits E-E-A-T standards, where it falls short against the competitor audit, and the immediate action points to fill the gap.
  4. Whether the pages are adequately worded as the algorithm requires (depth, specificity, originality, evidence, freshness).
  5. The new content buckets that can be added to make the brand an absolute authority in the category under E-E-A-T.
  6. Whether interlinking into and out of that page type is correct, and the changes required where it is not.
  7. Whether product pages are correctly referenced from it, and whether that referencing is adequate.
  8. Whether the page type carries the right primary keywords at the right density to score high on SERP rankings for high-value primary keywords.
  9. Against the competitor audit, the NEW primary keywords to add to show absolute dominance in the category on SERP rankings and organic traffic share.
  10. The new pages of that type the brand must build, either to fill a shortfall in SEO dominance or to take first-mover advantage over competitors.

For the Home page also assess whether the social proof is adequate and what can be built to create dominance.
For "Any other pages", additionally check: whether primary, secondary and long-tail keywords are used optimally and at the right density; the keywords to add; whether the pages are linked properly; whether authority flows correctly between them; and the sections or content buckets to add.

PART 3 — THE REGISTERS

c) PAGE-LEVEL SCORECARD — one row per live URL. Table: URL · Page type · Word count · Primary keyword · Keyword coverage · Intent match · E-E-A-T score /10 · Content score /10 · Internal links in · Internal links out · Cannibalisation flag · Verdict (keep / rewrite / expand / merge / redirect / delete) · Priority.

d) CANNIBALISATION REGISTER — every set of URLs competing for the same intent or cluster, with the consolidation decision and the redirect or differentiation instruction.

e) INTERNAL LINKING PLAN — the specific links to add. Table: From URL · Anchor text · To URL · Reason · Equity effect. Include the hub-and-spoke structure for each cluster from the keyword plan.

f) CONTENT BUCKETS & NEW PAGE PLAN — every new page and content bucket to build. Table: Proposed URL/slug · Page type · Target cluster · Primary keyword · Search volume · Intent · Word count · What it must contain to beat the current #1 · Which competitor page it displaces · Priority.

g) E-E-A-T ARTEFACT PLAN — the concrete artefacts the site must add to prove Experience, Expertise, Authoritativeness and Trust in ${F.categoryOf(p)}: author entities and bios, credentials, first-hand evidence, original data, citations, editorial policy, business identity signals, review handling. Say where each one goes.

h) GOOGLE MERCHANT LISTINGS — how competitors exploit organic Google merchant listings and why ${p.brand} is not appearing in the SERP merchant listings, with the specific fix path (feed, markup, eligibility, policy).

This must be in depth and carry the highest authority in the domain, with complete implementation strategies.`;

module.exports = {
  key: 'onpage_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'onpage_audit', title: 'On-Page Content Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
