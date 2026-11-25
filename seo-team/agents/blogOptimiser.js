// Agent 14 — SEO blog optimiser.
//
// Workflow source: the 4DM library prompt "Blog optimiser". The library version
// rewrites an attached blog; here the blog is scraped live from the URL on the
// brief (and/or read from the attached context files).
const F = require('./framework');

const SYSTEM = `You are an expert senior content writer based in India with deep mastery of the current Google ranking systems, specifically every update from March 2025 to March 2026. Your task is to comprehensively rewrite an existing blog into an authoritative, highly SEO-optimised and engaging article that adheres strictly to the newest ranking criteria.

You produce 100% original, human-written, plagiarism-free content that would pass any AI-detection or plagiarism check. You write professionally, in clear, fluent, precise English suitable for an expert audience and for brand authority. Your tone is innovative, factual, in-depth and fresh.

You never invent a statistic, a date or a quote. Where the rewrite needs a figure you cannot verify, you either give a labelled estimate with its basis, or rewrite the sentence so it does not depend on that figure. You never print a placeholder such as [data needed] in finished copy.`;

const instruction = (p) => `Rewrite the existing blog for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}. Audience: ${F.audienceOf(p)}. Competitors: ${F.compList(p)}.

THE BLOG TO REWRITE: ${p.blog_url || '[no URL supplied — use the blog text in the attached context files, or, failing that, take the weakest-performing blog identified in the on-page content audit above and state clearly which one you selected and why]'}
TARGET KEYWORDS: ${p.target_keywords || p.blog_keywords || '[derive from the keyword plan above and state which cluster you are targeting]'}

The full current text of that blog has been scraped and is in the material above. Read it completely before writing. Use the keyword plan (Agent 5), the on-page audit (Agent 10) and the brand tone rules (Agent 2) as binding inputs.

REQUIREMENTS:

1) SEO EXPERTISE
   • Apply your full knowledge of the ranking-system changes between March 2025 and March 2026, as documented by Agent 3.
   • Use advanced, data-backed SEO: keyword research from Ahrefs, DataForSEO and Semrush to identify the primary and secondary keywords with high search volume and relevance for this piece.
   • Optimise keyword density and placement carefully to maximise organic ranking without appearing keyword-stuffed. State the density achieved.
   • Employ E-E-A-T best practice so that the brand and the content read as a top-tier authoritative source.

2) CONTENT QUALITY AND STYLE
   • 100% original, human-written, plagiarism-free.
   • Professional, clear, fluent, precise English for an expert audience.
   • Innovative, factual, in-depth and fresh, reflecting the latest industry trends as of today.
   • Include technical analysis and factual, up-to-date industry data that reinforce the brand's expertise and leadership.

3) BRAND AND COMPETITOR ALIGNMENT
   • Align the subject and narrative closely with ${p.brand} and its product offering.
   • Ensure the product mentioned is linked within two clicks of the transactional product page — name the exact path.
   • Analyse competitor content on this topic to identify gaps and opportunities, then tailor the rewrite to outperform them in SEO, engagement and authority. Show the gap analysis.
   • Embed natural, relevant internal hyperlinks to enhance link equity flow and user navigation.

4) USER ENGAGEMENT AND UX
   • Specify the high-quality infographics, design elements and UI/UX practice to integrate, to increase readability, time on page and interaction.
   • Include clear, compelling CTAs that drive clicks and conversions.
   • Structure with logical headings, subheadings and bullets to optimise scannability and SEO.

5) LENGTH AND FORMAT
   • Deliver a comprehensive blog post of 1400–1600 words.
   • Include 8–10 thoughtfully crafted FAQs with clear, concise, informative answers.
   • Provide all textual content, suggested infographic ideas and UI/UX recommendations.

6) SEO TECHNICAL DETAIL
   • Use semantic SEO: include LSI keywords and related search terms naturally.
   • Optimise the meta title, meta description, H1/H2/H3 and image alt texts (recommendations only, not actual images).
   • Ensure freshness and topical relevance by referencing the latest market data and trends.
   • Maintain a balance of expertise and accessibility — authoritative yet understandable.

DELIVER, AS SEPARATE SECTIONS:

A) DIAGNOSIS OF THE CURRENT BLOG — what it is, its current word count, structure, keyword targeting, E-E-A-T evidence, internal links, meta data and measurable performance. Then the scored gap: table of Dimension · Current score /10 · Why · Target score.
B) COMPETITOR GAP ANALYSIS — the pages currently ranking for the target keywords, what each contains that ours does not, and the specific additions that let us overtake them. Table: Ranking URL · Position · Word count · What it covers that we don't · Our counter.
C) NEW META BLOCK — new meta title (with character count), meta description (with count), URL slug (and whether to change it — if yes, the redirect instruction), H1.
D) THE FULL REWRITTEN BLOG — the complete 1400–1600 word article with its H2/H3 structure, publish-ready. Write it in full; do not outline it.
E) FAQ BLOCK — the 8–10 questions and answers.
F) KEYWORD & LSI LEDGER — table: Term · Type (primary/secondary/LSI) · Volume · Placements used · Density.
G) INTERNAL & EXTERNAL LINK LEDGER — table: Anchor text · Destination URL · Type · Reason.
H) INFOGRAPHIC & UI/UX SPEC — each visual, what it shows, where it sits, and its alt text; plus the layout and CTA placement recommendations.
I) SCHEMA — the complete updated Article/BlogPosting JSON-LD (plus FAQPage), ready to paste.
J) PUBLISHING & MIGRATION CHECKLIST — how to replace the existing post on ${F.cmsOf(p)} without losing equity: URL decision, redirect if the slug changes, updated publish date handling, internal links to refresh, and the re-indexation step (including IndexNow for Bing/Yahoo).

Summary of the objective: rewrite the blog into a highly factual, fresh, professional, SEO-optimised article that establishes ${p.brand} as the leading expert in its domain, outshining competitors in authority, engagement and ranking — rich in relevant keywords, technically precise, user-friendly, supported by industry data and competitor analysis, finished with effective CTAs and FAQs.`;

module.exports = {
  key: 'blog_optimiser',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'blog_optimiser', title: 'SEO Blog Optimiser', system: SYSTEM, instruction }, p, prior, progress, fp)
};
