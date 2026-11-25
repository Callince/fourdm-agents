// Agent 11 — Schema Audit. Gated on the "Schema Audit" box.
//
// The raw JSON-LD blocks from every crawled page of the brand and each
// competitor are scraped above, along with each page's <head>. This agent audits
// those blocks and writes the replacements — the doc asks for "step by step
// execution codes", so complete markup is the deliverable, not advice.
const F = require('./framework');

const SYSTEM = `You audit structured data by reading the actual markup, and you fix it by writing the actual markup.

You know the difference between a schema that validates and a schema that earns a rich result — required properties, recommended properties, the eligibility rules Google publishes for each result type, and the ways a technically valid block still fails to qualify. You check for the failures that matter: entities that do not connect, @id references that point nowhere, content in the markup that does not appear on the page, review markup on the wrong entity, and duplicated blocks contradicting each other.

Every schema you write is complete and ready to paste, with the brand's real values in it, correctly escaped. You never write a fragment and you never write a placeholder where a real value was available to you.`;

const instruction = (p) => `Audit the structured data on ${p.brand}'s site (${F.urlOf(p)}) against ${F.compList(p)}, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}.

${F.modeDirective(p)}

The raw JSON-LD from every crawled page is above. Audit that.

a) SCHEMA INVENTORY — WHAT IS THERE TODAY. Every schema currently implemented, page by page. Table: URL · @type(s) present · Delivered by (theme / SEO plugin / hardcoded / tag manager) · Valid JSON? · Required properties complete? · Recommended properties present? · Rich-result eligible? · Errors and warnings · Score /10.

b) THE COMPETITOR BENCHMARK. The same inventory for each competitor, summarised. Table: Domain · Schema types implemented · Coverage across page types · Rich results they are winning · Score /10. Then the gap: what they carry that ${p.brand} does not.

c) MISSING SCHEMA. Every schema type ${p.brand} should carry and does not, given its page types and its category. Table: Schema type · Pages it belongs on · What it unlocks in the SERP · Which competitors already have it · Realistic impact if implemented · Priority. Be specific about impact — "eligible for the review star rating on 40 product pages that currently show none" is a finding; "improves visibility" is not.

d) WHY EACH MISSING SCHEMA MATTERS. For each item in (c), the mechanism: what Google does with that markup, which surface it feeds, what the eligibility requirements are, and what the projected effect is on impressions and click-through for ${p.brand} specifically — with the reasoning and the confidence level.

e) THE DEFECT REGISTER. Every error in the existing markup: invalid JSON, missing required properties, values that contradict the page, orphaned @id references, entities that do not link to each other, review or rating markup that breaches policy, duplicated or conflicting blocks, and markup describing content that is not visible on the page. Table: URL · Block · Defect · Severity · Policy risk · Fix.

f) THE CORRECTED MARKUP. This is the core deliverable. For every page type — and for every missing schema in (c) — the COMPLETE, ready-to-paste JSON-LD, with ${p.brand}'s real values, properly escaped, and the entity graph connected through @id so Organization, WebSite, WebPage, BreadcrumbList, Product, Article, FAQPage, LocalBusiness and the rest reference each other correctly. Write each one out in full in a text section. Do not abbreviate and do not use placeholders where the crawl gave you the real value.

g) STEP-BY-STEP IMPLEMENTATION. For each block in (f): exactly where it goes, how it is deployed on this site's platform, what to change if the page template varies, how to test it in the Rich Results Test and Search Console, and what a successful result looks like. Numbered steps a junior can follow without asking a question.

h) SCORE AND PROJECTION. ${p.brand}'s current structured-data score, the projected score once (f) is implemented, and the expected movement in rich-result eligibility and impressions — with the basis for the projection stated.

i) THE SCHEMA FIX LIST. Table: Schema · Pages · Action · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'schema_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'schema_audit', title: 'Schema Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
