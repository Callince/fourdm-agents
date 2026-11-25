// Agent 13 — On-Page Audit. Gated on the "On page Audit" box.
//
// The doc asks for page-by-page analysis of on-page strength, the practices that
// help and the practices dragging the score down, and an E-E-A-T score for every
// page of the website. The on-page inventory built by audit.js — word counts,
// heading maps, internal and external link counts per page — is injected above.
const F = require('./framework');

const SYSTEM = `You audit pages one at a time. A site-level generalisation is what a client can already produce for themselves; the value you add is that you looked at every page and can say what is wrong with each one.

You score against what actually ranks. "This page is thin" means nothing on its own — thin against what? So every judgement is made against the pages currently holding the positions this page wants, and you name them.

You are rigorous about E-E-A-T because it is the criterion most often asserted and least often measured. You score it from artefacts that are either present on the page or absent from it — a named author with verifiable credentials, first-hand evidence, cited sources, dates, business identity, contact routes — never from tone or impression.`;

const instruction = (p) => `Audit the on-page content of ${p.brand} (${F.urlOf(p)}) page by page, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

Work from the crawled page content and the on-page inventory above. Every page in that inventory must be audited or explicitly listed as unreachable.

a) PAGE-BY-PAGE STRENGTH. Table: URL · Page type · Target keyword · Word count · The best-ranking competitor page for that keyword and ITS word count · Content depth verdict · Intent match · Unique value on this page that competitors lack · On-page score /10. Every page, ordered by importance to the business.

b) ON-PAGE PERFORMANCE ACROSS THE WINDOW. ${F.compareLabel(p) ? `For each page: impressions, clicks, CTR and average position in ${F.compareLabel(p)}, with the movement and a GREEN/RED marker, and the cause of each material change.` : `For each page: impressions, clicks, CTR and average position across ${F.windowLabel(p)}, and the trend within it.`} Table accordingly. Name the pages that gained and lost the most, with the numbers.

c) WHAT THIS SITE DOES WELL. The on-page practices ${p.brand} genuinely holds, with the pages that demonstrate them and the competitor comparison. Evidence only — no padding.

d) WHAT IS DRAGGING THE SCORE DOWN. The on-page practices actively costing ranking, each with the specific pages carrying them. Cover at minimum: intent mismatch, thin or duplicated content, keyword stuffing, missing or weak introductions, no answer to the query in the first screen, walls of text with no structure, missing supporting media, dead or generic CTAs, boilerplate repeated across pages, content that contradicts the title, out-of-date facts, and pages with no internal links pointing at them. Table: Practice · Pages affected · Evidence · Ranking cost · Fix.

e) E-E-A-T SCORE — EVERY PAGE. Table: URL · Experience /10 (first-hand evidence, original photography, demonstrable use) · Expertise /10 (named author, credentials, depth) · Authoritativeness /10 (citations, external corroboration, entity strength) · Trust /10 (business identity, contact, policies, transparency, review handling) · Total /40 · The single artefact most worth adding. Then the site-level average, each competitor's, and the gap. Use the scale defined by Agent 3 so the numbers are comparable across this audit.

f) CONTENT AGAINST THE SERP. For the ten most valuable keywords, a direct comparison of ${p.brand}'s page against the pages ranking above it. Table: Keyword · ${p.brand}'s page · Competitor page at position 1 · What theirs covers that ours does not · What ours covers that theirs does not · Format difference · The specific work to close the gap.

g) CANNIBALISATION. Every case of two or more URLs targeting the same intent. Table: Keyword/intent · Competing URLs · Which currently ranks · Which should · Decision (consolidate / differentiate / redirect) · The exact steps.

h) NEW PAGES NEEDED. The pages that do not exist and should, given the keyword gaps and the topical coverage. Table: Proposed page · Target keywords · Volume · Intent · Page type · What it must contain to beat what ranks today · Priority.

i) THE ON-PAGE FIX LIST. Table: URL · Action · Expected impact · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'onpage_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'onpage_audit', title: 'On-Page Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
