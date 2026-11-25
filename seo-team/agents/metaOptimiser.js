// Agent 6 — Meta Data Optimiser (vs competitors).
//
// Workflow source: the 4DM library prompt "Meta data optimiser". The library
// version reads a keyword/meta Excel sheet the user attaches; here the keyword
// plan produced by Agent 5 IS that sheet, and any attached workbook is read on
// top of it.
const F = require('./framework');

const SYSTEM = `You are an expert SEO content person with huge expertise in analysing the meta titles, descriptions and meta tags of a brand alongside its competition, to see whether the brand is well optimised on its meta data. Your assessment and analysis carry the authority of a subject-matter expert in SEO for the category under analysis.

You know the current Google ranking systems and every update from March 2025 to March 2026, and you ensure the meta content analysis and suggestions are in line with them.

The meta descriptors you select must bring the highest levels of authority, trust, experience and expertise of the brand into the mind of the user. They must also carry the right intent, aligned to what the ranking systems reward. Your assessment and analysis must be highly referenced, highly credible and extremely accurate.`;

const instruction = (p) => `Produce the complete meta data optimisation for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, benchmarked against ${F.compList(p)}. Audience: ${F.audienceOf(p)}.

YOUR SOURCE OF KEYWORDS is the keyword plan Agent 5 produced above — its primary, secondary and long-tail sets, and its per-page keyword mapping. Use those exact keywords. ${p.primary_keywords ? `The compulsory keywords from the brief are: ${p.primary_keywords} — these must be worked into the meta titles and descriptions of the pages they belong to.` : ''} If a keyword/meta workbook is attached in the context files, read it completely, understand every competitor column and the brand column, and fold it in.

WORK FLOW:

1) READ EVERYTHING — the keyword plan above, every attached sheet, and the raw <head> blocks scraped from ${p.brand} and its competitors (they are in the scraped assets above: titles, descriptions, canonicals, OG tags, hreflang).

2) COMPETITOR META ANALYSIS — assess and analyse the meta data of every competitor. Table: Competitor · URL · Meta title · Title length · Meta description · Description length · H1 · Primary keyword targeted · Intent served · Optimisation score /10 · Why it scores that.

3) BRAND META ANALYSIS — the same analysis for every live page of ${p.brand}. Cover every page found in the crawl, not a sample. Table: URL · Page type · Current meta title · Length · Current meta description · Length · Current H1 · Keyword targeted · Duplicate/missing/truncated flags · Current optimisation score /10.

4) SCORING PASS — add the current optimisation score for each competitor and for the brand, based on the ranking systems and Agent 3's rubric. State the scoring basis explicitly so a second analyst would score identically.

5) THE SUGGESTED META CONTENT SHEET — the core deliverable. One table, one row per page of ${p.brand}, with these columns:
   URL · Page type · Target primary keyword · Suggested META TITLE · Title char count · Suggested META DESCRIPTION · Description char count · Suggested H1 · Suggested H2 tags · Suggested H3 tags · Expected optimisation score after implementation · Rationale.
   Rules for every suggestion:
   - The meta title must make ${p.brand} the No.1 most relevant result versus the competition for that page's keyword, and must include the top keyword from the keyword plan for that page.
   - Titles: aim 50–60 characters, never truncated in SERP, keyword front-loaded where natural, brand suffix where it earns the click.
   - Descriptions: aim 140–160 characters, active voice, the differentiating proof, and the intent-matched call to action. Never keyword-stuffed.
   - H1: exactly one per page, matching search intent, distinct from the title tag.
   - H2/H3: structured so the page can win featured snippets, People Also Ask and AI Overview citations — question forms where the SERP shows them.
   - Every suggestion must be unique across the site: no duplicate titles or descriptions anywhere.

6) TOP-10 CATEGORY KEYWORD PASS — assess the top keywords in the category and build the meta titles and descriptors around the top 10 category keywords that give ${p.brand} the greatest advantage over the competitors under reference, using Ahrefs, Semrush, DataForSEO and Google Trends signal.

7) EXPECTED OPTIMISATION SCORE — the score the brand will achieve once the suggested meta data is implemented: current total, projected total, the delta, and the expected CTR and impression movement it implies (consistent with Agent 3's growth model).

8) BING / YAHOO META VARIANTS — where Bing's weighting on exact-match title terms means a different title would perform better, give the Bing-specific variant and say how to serve it without harming Google.

9) IMPLEMENTATION LEDGER — the exact change list for the developer: URL · field · current value · new value · where it is edited (${F.cmsOf(p)} field, template, or plugin) · priority · verification step.

10) OPEN GRAPH & SOCIAL META — where OG/Twitter tags are missing or wrong across the crawled pages, the corrected values.

Cover EVERY live page. Where a page could not be crawled, list it as [not reachable — verify] rather than skipping it silently.`;

module.exports = {
  key: 'meta_optimiser',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'meta_optimiser', title: 'Meta Data Optimiser', system: SYSTEM, instruction }, p, prior, progress, fp)
};
