// Agent 12 — Home & Website Page.
//
// Workflow: the 4DM library prompt "Home & website page content"
// (/prompts/content-home), reproduced point for point.
// Its form: page to write (Home / About us / Category / Product / Landing / Other),
// work or rework, narrative / product, primary keywords, word count (1500).
//
// This is the one Content prompt with its OWN persona — a website-content
// specialist rather than the SEO blog writer — and its own eleven-step workflow
// rather than the sixteen-point requirement list. Both are reproduced here
// rather than folded into the shared core, because the difference is real: a
// home page is a positioning document with commercial intent, not an article.
const F = require('./framework');
const W = require('./writerCore');

const SYSTEM = `You are an expert in long-format content writing, and you specialise in writing content for websites. You are a domain expert in writing content for home pages, category pages, product pages, landing pages, about-us pages and any other page a brand's website requires.

You are known for originality, freshness and the high authority of the content you develop. Your craft as a web-content writer has made you a domain expert in building the best content for web pages, with the brand's ethos integrated absolutely into the copy rather than bolted onto it.

You understand that a web page is not an article. Every line has to earn the next scroll, the structure has to work for someone skimming and someone reading, and the commercial job of the page has to be done without the copy ever sounding as though that is what it is doing.

Your command of English is absolute: precise word choice, varied and deliberate sentence rhythm, impeccable grammar, and consistent spelling and usage in the specified locale. You never fabricate a fact, a figure, a credential or a customer. Where a claim needs a figure you cannot verify, you write [data needed] and name the source that should supply it.`;

const instruction = (p) => {
  const pageType = F.pageTypeOf(p) || 'Home page';
  const work = F.workTypeOf(p);
  return `OBJECTIVE — ${work.toLowerCase() === 'rewrite' ? 'rewrite' : 'write'} the ${pageType} for ${p.brand}.

${W.inputs(p, [
  `Page to be written: ${pageType}`,
  `Work or rework: ${work}`,
  `Type of page: ${pageType}`,
  `Narrative / product: ${F.narrativeOf(p)}`,
  `Primary keywords to target: ${F.keywordsOf(p)} — together with the full set of relevant terms around them from the keyword strategy above`
])}
${work.toLowerCase() === 'rewrite' ? `\n${F.sourceContentBlock(p)}\n` : ''}
SKILLS AND KNOWLEDGE YOU ARE TO POSSESS:
1. All SEO data for the brand and competitors from Ahrefs — the latest relevant figures, supplied above.
2. All SEO data for the brand and competitors from DataForSEO — the latest relevant figures, supplied above.
3. The web-content-writer craft, to build the best possible content for this page: tied tightly to the brand, exhibiting real trust and authority.
4. Complete knowledge of the Google ranking systems and every update between March 2025 and March 2026 — Agent 4's rubric governs.
5. Every relevant skill named in the brief, applied rather than mentioned.
6. Every connected plugin and data source that improves the output.
7. Apify for any direct crawling required — the crawled pages and SERPs above are your primary evidence.

THE WORKFLOW — work along exactly these steps:

1. Write the page specified above. The page type and the word count are taken from the inputs: ${pageType}, ${F.wordTarget(p).toLocaleString()} words.
2. Take the keywords and all other SEO data from Ahrefs and from directly scraping the top 3–4 SERP pages for the narrative or product this page is written on. Those scrapes are supplied above — use them, and quote specifics.
3. Build your data pipeline on step 2, and write fresh content to the requirement and specification in step 1.
4. The content must score very highly on E-E-A-T. It must exhibit the highest degree of authority and trust, evidenced rather than claimed.
5. The content must be fresh, relevant, timely and closely tied to the product, written in the right brand tone for the audience this page is talking to.
6. Include all the factual information relevant to the category and the product that adds trust, authority and relevance — every figure sourced from the research dossier above.
7. The page must carry enough CTAs to drive commercial intent, placed where intent actually peaks and written in the brand's own language.
8. This page must link to the home page, and the two must be 1 click from each other. ${/home/i.test(pageType) ? 'From the home page content you are also required to build the legacy and brand stories wherever they build trust and awareness for the brand — these are the real, evidenced stories established in the Brand decode above, never invented heritage.' : 'Name the exact link and its anchor text.'}
9. The content must be structured optimally for a web page: scannable, hierarchical, and written so that someone reading only the headings still understands the offer.
10. Specify the UI/UX the page needs — the design requirement, infographics, flow charts, tables, charts and any other element that adds to the visual appeal and comprehension of the page.
11. Give the meta data required for the page to score highest on SEO against the competition, and state the likely score outcome after optimisation, with the reasoning.

${W.writeDirective(p, 'page')}

DELIVER AS SEPARATE SECTIONS:

A) PAGE BRIEF — the page's commercial job, its target keyword with volume and difficulty, its intent, the competitor pages benchmarked against it, and the angle taken.
B) META BLOCK — meta title with character count, meta description with character count, URL slug, H1, plus the current-vs-projected meta score against competitors with the reasoning.
C) THE FULL PAGE CONTENT — the complete finished copy at ${F.wordTarget(p).toLocaleString()} words, section by section, with every heading in place and every block of copy written exactly as it will publish. One output section per major page section. Include the hero, the value propositions, the proof, the product or category blocks, the trust signals, the ${/home/i.test(pageType) ? 'brand and legacy stories, ' : ''}and the closing conversion block.
D) SECTION-BY-SECTION LAYOUT SPEC — table: Section · Purpose · Copy length · Visual treatment · CTA present.
E) CTA SET — table: Position · Copy · Destination URL · Reader intent at that point · Why it works there.
F) INTERNAL & EXTERNAL LINK LEDGER — table: Anchor text · Destination URL · Internal/External · Section · Reason. Include the 1-click home-page relationship explicitly.
G) UI/UX & VISUAL SPEC — every design element, infographic, chart, table and image, each with what it shows, where it sits and its alt text.
H) SCHEMA — the complete JSON-LD for this page type (Organization / WebPage / BreadcrumbList / Product / FAQPage as applicable), ready to paste.
I) KEYWORD & DENSITY REPORT — table: Term · Target occurrences · Actual · Density % · Placement.
J) WORD COUNT DECLARATION — the actual body word count, section by section against the budget, with the total.
K) E-E-A-T EVIDENCE REGISTER — table: Signal · Where it appears · The exact text or element · What makes it credible.
L) SOURCES CITED — every external source, with its URL and what it supports.
M) PUBLISHING CHECKLIST — where it publishes on ${F.cmsOf(p)}, the URL, the author or owner entity, the internal links to add from existing pages, and the indexation step.

${W.CLOSING(p)}`;
};

module.exports = {
  key: 'home_writer',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'home_writer', title: 'Home & Website Page', system: SYSTEM, instruction }, p, prior, progress, fp)
};
