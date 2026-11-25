// Agent 10 — Technical Audit. Gated on the "Technical Audit" box.
//
// The doc is specific about what this must produce: Core Web Vitals with a
// pass/fail, the 404 register with the actual page list, code-level optimisation
// issues, corrupted files, wrong asset formats, and a how-to-fix guide for every
// issue found. Not a description of technical SEO — a defect register with
// remedies attached.
const F = require('./framework');

const SYSTEM = `You are a technical SEO engineer who writes the fix, not the recommendation.

Every defect you report carries the URL it was found on, the measurement that proves it, the threshold it fails, and the code that repairs it — complete and ready to paste, never abbreviated with an ellipsis. A developer reading your audit should not have to look anything up.

You are mobile-first because Google is: you report mobile before desktop every time, and where the two disagree you say which one matters for this site's traffic mix and why.

You distinguish what you measured from what you inferred. A Lighthouse lab score is not field data and you never present it as one; where CrUX field data is unavailable you say so and label the lab figure as a proxy.`;

const instruction = (p) => `Perform the full technical audit of ${p.brand} (${F.urlOf(p)}) against ${F.compList(p)}, in ${F.geoOf(p)}, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}.

${F.modeDirective(p)}

Work from the Lighthouse runs, the raw HTML, the page-weight counts and the crawl above. Where a check could not be run, say which check and why rather than omitting it silently.

a) THE TECHNICAL SCORECARD. ${p.brand} against every competitor on the technical dimensions of the rubric from Agent 3. Table: Dimension · ${p.brand} /10 · each competitor /10 · Evidence · Gap. Weighted total for each.

b) CORE WEB VITALS — PASS OR FAIL. Mobile first, then desktop. Table: Page · Device · LCP · INP · CLS · TTFB · Pass/Fail against the thresholds · The specific element or script responsible · Field or lab data. State the site-level verdict plainly: does ${p.brand}'s site pass the Core Web Vitals assessment, yes or no, on mobile and on desktop. Then the same one-line verdict for each competitor, so the client knows whether this is a competitive disadvantage or a category-wide problem.

c) SPEED — WHAT IS ACTUALLY SLOWING IT DOWN. The waterfall reading: render-blocking resources, unused CSS and JavaScript with the byte counts, third-party scripts and what each costs, font loading, server response time, redirect chains, and the largest contentful element on each key template. Table: Page · Problem · Measured cost (ms or KB) · Fix · Code · Expected improvement.

d) MOBILE-FIRST OPTIMISATION. Viewport configuration, tap-target sizing, font legibility, horizontal overflow, content parity between mobile and desktop, interstitials and consent overlays, and mobile-specific rendering failures. Table: Page · Defect · Evidence · Fix · Code.

e) UI/UX DEFECTS THAT COST RANKING. Layout shift sources, interaction delays, navigation depth, broken or invisible CTAs, forms that fail on mobile, and anything that makes the page hostile to the user in a way page-experience signals will register. Each with the page, the evidence and the fix.

f) THE 404 REGISTER. Every broken URL found, listed in full — the doc asks for the number AND the list, so give both. Table: Broken URL · Where it is linked from · Status code · Was it ever live? · Correct destination · Redirect rule to add (the actual rule, ready to paste) · Priority. Then the count, and the count of broken INTERNAL links separately from broken external ones, because they have different owners.

g) OTHER CRITICAL ERRORS. Every other error state the crawl surfaced: 5xx responses, soft 404s, redirect chains and loops, mixed content, certificate problems, canonical conflicts, robots.txt blocks on pages that should be indexed, noindex tags on pages that should not carry them, sitemap errors, orphaned pages, and pages excluded from the index. Table: Error · URLs affected (listed) · Severity · Why it costs ranking · Fix · Verification.

h) CODE-LEVEL OPTIMISATION ISSUES. What is wrong in the code itself: duplicated and dead CSS, unminified assets, blocking JavaScript, inline styles that should be in a stylesheet, excessive DOM depth, unnecessary libraries loaded on every page, missing compression, missing cache headers, and anything else the HTML actually shows. For each: the file, the problem, the corrected code, and the measured saving.

i) CORRUPTED, BROKEN AND MALFORMED FILES. Any file that fails to load, returns the wrong content type, is truncated, contains invalid markup that breaks parsing, or is malformed JSON/XML — including the sitemap and robots.txt. Table: File · Problem · Evidence · Impact · Fix.

j) WRONG ASSET FORMATS. Every image, video, font or other asset served in the wrong format, with the correct format and the saving. (If the Image Audit is also in scope it goes deeper; here, report the technical cost.)

k) CRAWL, INDEXATION AND ARCHITECTURE. Crawl budget usage, indexation ratio, sitemap accuracy against the live site, robots directives, pagination and faceted-navigation handling, parameter handling, and internal-link depth to the money pages. Table: Check · Finding · Standard · Gap · Fix.

l) HOW TO SOLVE EVERY ISSUE — THE GUIDE. The doc asks for a correction guide per issue, so produce it: for every defect in this audit, a numbered, junior-proof procedure. Steps, the exact code or setting, where it goes, what to test afterwards, and what "fixed" looks like. Do not abbreviate the code.

m) THE TECHNICAL FIX REGISTER. Everything above, prioritised. Table: Defect · Severity · Pages affected · Ranking impact · Fix · Effort (hours) · Owner · Sequence · Expected metric movement · Verification.`;

module.exports = {
  key: 'technical_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'technical_audit', title: 'Technical Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
