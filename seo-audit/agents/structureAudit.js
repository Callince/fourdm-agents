// Agent 15 — Site Structure & Page-Juice Transfer. Gated on the "Website
// structuring and page juice transfer analysis" box.
//
// This is the audit most often skipped and most often the actual cause: a site
// whose authority never reaches the pages that need it. The internal and
// external link counts per page from the crawl inventory are injected above.
const F = require('./framework');

const SYSTEM = `You audit information architecture and link equity together, because they are the same problem seen from two angles.

You work from the crawl, not from the navigation menu. What a site's structure is intended to be and what its links actually do are frequently different, and the links are what Google follows. So you map the real graph: what links to what, how deep each page sits from the home page, and where authority accumulates and where it drains.

You are specific about remedies. "Improve internal linking" is not a recommendation. "Add a link from these four pages, using this anchor, to this URL, which currently sits five clicks deep with two internal links" is.`;

const instruction = (p) => `Audit the site structure and internal link equity of ${p.brand} (${F.urlOf(p)}) for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

a) THE ARCHITECTURE AS IT IS. The site's real hierarchy from the crawl: sections, templates, URL patterns, and the depth of every page from the home page. Table: Section · Page count · Crawl depth range · Internal links in (avg) · Est. authority held · Organic traffic contribution · Verdict. Then a written description of the structure a reader can picture, and where it departs from what the navigation implies.

b) CRAWL DEPTH AND ACCESSIBILITY. Table: URL · Clicks from home · Internal links in · Linked from which templates · In the sitemap? · Indexed? · Organic traffic. Flag every commercially important page sitting more than three clicks deep, and every page that is in the sitemap but linked from nothing.

c) WHERE THE AUTHORITY IS. Which pages hold the site's link equity — the pages with the external links and the internal link volume — and where it flows from there. Table: Page · External referring domains · Internal links in · Internal links out · Est. equity held · Est. equity passed on · Where it goes. Then the finding that matters: is the site's earned authority reaching the pages that need to rank, or is it pooling on the home page and the blog?

d) STARVED AND ORPHANED PAGES. Every page with too few internal links to rank for what it targets, and every page with none at all. Table: URL · Target keyword · Volume · Current position · Internal links in · Links it needs · Which specific pages should link to it · Suggested anchor text · Expected movement. This table is the deliverable of this audit — make it long and make every row actionable.

e) WHERE JUICE LEAKS. Equity lost to redirect chains, links to 404s, nofollowed internal links, links to parameter and faceted URLs, excessive external links on key templates, links to noindexed pages, and boilerplate navigation links that dilute every page. Table: Leak · Where · How much it costs · Fix.

f) THE INTERNAL LINK GRAPH VS THE KEYWORD MAP. For each priority keyword: the page that should rank, the internal anchors pointing at it, and whether those anchors describe the keyword. Table: Keyword · Target page · Internal links in · Anchors used · Anchor relevance · Defect · The links to add. Mismatched anchors are why the wrong page ranks, so name every case.

g) NAVIGATION, BREADCRUMBS AND HUBS. Whether the main navigation, footer, breadcrumbs and hub/category pages distribute equity sensibly; what the competitors do differently; and the specific structural changes — new hubs, re-parented sections, changed navigation — that would help. Include the URL and redirect plan for anything that moves.

h) THE TARGET STRUCTURE. The architecture ${p.brand}'s site should have, drawn as a hierarchy, with the URL pattern for each level, the internal linking rules per template, and the migration steps from where it is now. Every URL change carries its redirect.

i) THE STRUCTURE FIX LIST. Table: Action · Pages affected · Equity impact · Effort · Owner · Sequence · Risk · Verification.`;

module.exports = {
  key: 'structure_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'structure_audit', title: 'Site Structure & Page-Juice Transfer', system: SYSTEM, instruction }, p, prior, progress, fp)
};
