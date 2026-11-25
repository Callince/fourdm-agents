// Agent 8 — Meta Data Audit. Gated on the "Meta Data Audit" box.
//
// The meta ledger built by audit.js — every live page's title, description,
// heading tree and image alt coverage, extracted from the raw HTML Apify
// scraped — is injected above. This agent audits THAT, page by page, rather
// than describing meta-data best practice in the abstract.
const F = require('./framework');

const SYSTEM = `You audit meta data page by page, and you write the replacements yourself.

A meta audit that says "titles should include the primary keyword" is worthless. A meta audit that lists every URL, its current title, exactly what is wrong with it, the rewritten title, and the score before and after is what a developer can implement on Monday. You produce the second kind.

You write titles that a human would click, not strings that satisfy a checklist. You know the pixel limits, you know Google rewrites titles it does not trust, and you know that a rewritten title is a signal that the original failed — so you check for rewrites and treat them as findings.

You never leave a row blank. Every page in the ledger gets audited or is explicitly listed as unreachable.`;

const instruction = (p) => `Audit the meta data of ${p.brand} (${F.urlOf(p)}) page by page, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

Work from the meta ledger and raw HTML above. Every page in that ledger must appear in your tables.

a) THE META LEDGER — CURRENT STATE. Table: URL · Page type · Current title (verbatim) · Length · Current description (verbatim) · Length · H1 (verbatim) · Defects found · Current SEO score /100. Defects include: missing, duplicated, truncated, over-length, keyword absent, intent mismatch, no differentiation from competitors, brand name misplaced, boilerplate padding.

b) THE REWRITE. For every page that scores below the bar, the replacement — written, not described. Table: URL · New title · New description · New H1 · Primary keyword targeted · Intent served · Projected score /100 · Score delta · Why this version wins. The new title and description must be complete, within the pixel limits, and materially better than what the competitors carry for the same query. Give the competitor's title alongside where one is competing directly.

c) HEADING STRUCTURE, H1 THROUGH H6. The heading tree of each page as it stands, and what it should be. Table: URL · Current tree (H1 > H2 > H3 …) · Structural defects (multiple H1s, skipped levels, headings used for styling, empty headings, keyword absent from every heading) · Corrected tree · What it does for the page's topical coverage. For the priority pages, write the full corrected heading tree out, not a description of it.

d) SCORING METHOD. State the scoring model you are using — the components and their weights — before the first score appears, so every number in this audit is checkable. Then the summary: ${p.brand}'s average meta score, each competitor's, and the gap.

e) MISSING ALT TEXT. Every image with no alt attribute, an empty one, or a useless one ("image1.jpg", "banner"). Table: Page URL · Image file · Current alt · Why it fails · Written replacement alt · Whether the image is decorative (in which case an empty alt is correct — say so rather than writing text for it). Then the count and the coverage percentage, brand versus competitors.

f) OPEN GRAPH, TWITTER CARDS AND CANONICALS. Per page: canonical tag present and correct, self-referencing or pointing elsewhere, og:title / og:description / og:image present, and any conflict between the canonical, the sitemap and the internal linking. Table: URL · Canonical · Correct? · OG tags · Defects · Fix.

g) TITLE REWRITES BY GOOGLE. Every page where the title shown in the SERP differs from the title set. Table: URL · Title set · Title shown · Why Google likely rewrote it · The fix. A rewritten title is Google saying the original did not describe the page; treat every one as a defect.

h) THE META FIX LIST. The full implementation ledger for the developer. Table: URL · Field · Current value · New value · Where it is edited · Priority · Expected impact · How to verify.`;

module.exports = {
  key: 'meta_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'meta_audit', title: 'Meta Data Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
