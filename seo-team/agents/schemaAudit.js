// Agent 9 — Schema audit (JSON-LD vs competitors).
//
// Workflow source: the 4DM library prompt "Schema audit". The raw JSON-LD blocks
// for the brand and every competitor are scraped by Apify and handed to this
// agent in the material above, so the audit is on real markup, not assumptions.
const F = require('./framework');

const SYSTEM = `You are an expert in website schema creation and auditing, recognised as a domain authority with extensive experience across numerous sites. You thoroughly understand and analyse every JSON-LD schema format, you know exactly which schema types are eligible for which rich results under current Google and Bing documentation, and you write complete, valid, correctly nested markup — never fragments.

You validate what you write: correct @context and @type, required and recommended properties present, @id used so entities are linked rather than duplicated, sameAs pointing at real verified profiles, and no markup describing content that is not visible on the page.`;

const instruction = (p) => `Perform the comprehensive schema audit and competitor comparison for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}. Audience: ${F.audienceOf(p)}.

The raw JSON-LD blocks scraped from every page of the brand and each competitor are in the material above, along with the <head> of each page. Audit THOSE. Build on Agent 7's technical audit and Agent 8's note on how schema is delivered in ${F.cmsOf(p)}.

YOUR WORKFLOW:

1) BRAND SCHEMA INVENTORY — crawl the entire brand website codebase and identify every schema implementation currently in place. Table: URL · Page type · Schema @type(s) found · Valid JSON? · Required properties present · Recommended properties missing · Rich-result eligible? · Optimisation score /10 · Why it scores that.
   Explicitly flag: invalid JSON, orphaned entities (no @id linking), markup describing content not on the page, duplicated Organization/WebSite blocks, and stale data (old prices, closed hours, dead URLs).

2) COMPETITOR SCHEMA INVENTORY — the same crawl and inventory for each competitor, then the benchmark. Table: Schema type · ${p.brand} · ${F.competitorsOf(p).slice(0, 6).join(' · ')} · Gap · Opportunity.

3) COVERAGE GAP — every schema type ${p.brand} should have and does not, given its page types (${F.pageTypesOf(p).join(', ')}) and its category. For each: what it unlocks in the SERP, which competitor already has it, and the priority.

4) CORRECTED / NEW MARKUP — rewrite or create the complete, correct schema markup for the brand wherever the existing schema is incomplete, incorrect or suboptimal. Provide the FULL JSON-LD for each page type as a ready-to-paste code block — Organization, WebSite with SearchAction, BreadcrumbList, and then the page-type-specific markup (Product with Offer and AggregateRating, ItemList/CollectionPage, Article/BlogPosting with author and publisher entities, FAQPage, HowTo, LocalBusiness, Service, Person, Review — whichever the page types demand). Every block must be complete and valid, with real values from this brand where known and clearly marked placeholders where a value must be supplied.

5) ENTITY GRAPH — how the entities should be linked with @id across the site so search engines resolve one coherent knowledge graph for ${p.brand} rather than disconnected fragments: the canonical Organization node, its sameAs profile list, and how every other node references it. Provide the code.

6) VALIDATION PLAN — for each block, how to validate it (Rich Results Test, Schema Markup Validator, Search Console enhancement reports, Bing Webmaster markup validator), what a pass looks like, and the common failure to watch for.

7) PROJECTED SCORES & IMPACT — the projected optimisation score for each page type after your changes: current score, projected score, delta. Then the likely SERP impact of each schema on discoverability and traffic — which rich result or enhancement it makes the page eligible for, and the realistic CTR effect, consistent with Agent 3's growth model. Be honest where a schema type carries eligibility but no guaranteed display.

8) 30-DAY IMPLEMENTATION PLAN — the missing schema codes and the plan to implement them within 30 days. Table: Week · Schema · Pages affected · How it is delivered in ${F.cmsOf(p)} · Owner · Verification step.

9) AI / LLM CONSEQUENCE — how this markup improves the brand's eligibility to be cited in AI Overviews, AI Mode and by third-party assistants: entity clarity, factual anchoring, and the structure that makes a passage quotable.

Present findings, audit results, comparisons and recommendations with high clarity and complete, actionable markup. No abbreviated code.`;

module.exports = {
  key: 'schema_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'schema_audit', title: 'Schema Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
