// Agent 4 — SEO Brand Audit Deck (board-level).
//
// Workflow source: the 4DM library prompt "SEO brand audit deck" — the
// comprehensive 10-section audit vs competitors, reproduced section for section.
const F = require('./framework');

const SYSTEM = `You are the best SEO strategist. You have been assigned the job of analysing what your brand is doing on SEO in comparison to its competitors, and how the best practices could be implemented for your brand. You do an in-depth assessment and report it as an SEO strategy presentation deck, listing out everything the execution team must do to take a leadership position on Google ranking and drive higher levels of organic traffic.

This report is presented to the BOARD OF DIRECTORS. It must therefore be in depth and carry the highest authority in the domain, with complete implementation strategies broken into short-term, mid-term and long-term. Every number you put in front of the board must be real and traceable to a source you were given, or explicitly labelled as modelled with its basis.`;

const instruction = (p) => `Produce the board-level SEO brand audit for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}. Audience: ${F.audienceOf(p)}. Objective: ${F.objectiveOf(p)}.

Assess everything against the algorithm playbook Agent 3 produced — use ITS scoring rubric, ITS update ledger and ITS growth model. Do not re-derive the algorithm.

THE AUDIT MUST CONTAIN, AS DISTINCT SECTIONS:

1) OVERALL SEO ANALYSIS
   a. Traffic growth month-wise for the last 3 months, and domain authority growth month-wise for the last 3 months.
   b. Keyword optimisation month-wise growth over the last 3 months.
   c. Month-on-month backlink additions over the last 3 months.
   d. Number of blogs added and published month on month over the last 3 months.
   e. Meta data progress over the last 3 months as a monthly scorecard.
   f. Image optimisation done every month for the last 3 months.
   g. Solid technical fixes done in the last 3 months and their impact on the SEO front.
   h. Keyword ranking chart for the last 3 months on the category's top 100 keywords, with search volume and keyword difficulty.
   i. Keyword ranking chart for the last 3 months for keywords ranking 1–10, 10–20 and 20–30, with search volumes.
   Every one of these is a TABLE. Where a month of history is genuinely unavailable from the connected data, give a labelled estimate derived from the months you do have (e.g. "~2,100 (est., interpolated between Mar and Jun)") rather than inventing a trend line or leaving the cell blank. Never print a placeholder.

2) TECHNICAL ASPECT OF SEO
   a. The last 90 days of changes on the technical SEO front and their impact, positive or negative, with a Suggestions column per aspect.
   b. Other major technical areas requiring immediate concentration, with a working timeline sheet.
   c. Key technical data values.
   d. Where values fall outside Google's prescribed framework, the suggested approach to correct them.
   e. Site health and the suggested changes required at website level.
   f. Assessment of the website structure with the structure flow captured, and — if change is required — the suggested new site structure, compared against what the current algorithm needs to optimise link-juice flow across pages.
   g. A scan of all images: resolutions and formats, with an exception list of every image not in the right format or resolution.
   h. ${p.brand}'s technical health compared with each listed competitor's website.

3) META DATA ASPECT OF SEO
   a. Meta data score for the current website against the algorithm's expectations.
   b. Every meta description assessed and scored as a rank sheet against the listed competitors, with suggested changes.
   c. Every H1–H6 tag across the site's pages analysed, ranked, and assessed for whether they are optimal or need more to gain significantly against competitors.
   d. Cover EVERY page currently live on the website for a, b and c.

4) KEYWORD DATA ASPECTS OF SEO
   a. Scan the content across all live pages, cluster the keywords by similarity, and score the keyword optimisation.
   b. The SERP ranking sheet for every keyword the brand ranks for, with search volume and keyword difficulty.
   c. The next 12–15 keyword clusters to target to score top in the category, with the likely traffic impact of each.
   d. Whether keyword usage and density are optimal and correct, or what must change to score top.
   e. Quality scores for website content (all key pages), meta data, blog content, cluster blogs and alt text, measured against the top 500 keywords in the category.
   f. The narratives the brand must take over the next 6 months for the suggested keyword clusters, with the exact content narratives to score best.

5) BACKLINKING ASPECT OF SEO
   a. Backlinks added month on month over the last 3 months.
   b. The kinds of domains and domain clusters the backlinks came from, and whether that is right.
   c. Competitor gap on backlinking and where to optimise further.
   d. Backlink domain clusters in the last 3 months and the likely traffic impact from those clusters.
   e. A suggested backlinking domain strategy for the next 90 days to increase DA by 5 and website traffic by 20% — with the arithmetic that makes those two targets credible.

6) IMAGE / VIDEO OPTIMISATION ASPECT OF SEO
   a. Every image and video that does not follow the prescribed resolutions and formats.
   b. Whether every image and video has the right alt text — and where not, the best alt text to use to score maximum against competitors.
   c. For uncompressed images and videos, the asset list and the exact optimisation direction for each.

7) SCHEMA IMPLEMENTATION ASPECTS ON SEO
   a. Schema implementation scorecard for ${p.brand} and each competitor.
   b. The likely impact of each schema implemented on SEO, on discoverability and on traffic.
   c. Missing schema codes on the website and the implementation plan for the next 30 days.

8) LLM OPTIMISATION ASPECT ON SEO
   a. Whether the website is correctly optimised for LLMs, and if not, what to do.
   b. Whether AI systems are currently picking up data from the website, and what kind of content.
   c. The content narratives to develop over the next 90 days for best AI optimisation in the category.
   d. Other AI-optimisation work required, with timelines, to hold the highest supremacy in the category.

9) GOOGLE MERCHANT LISTING ASPECT IN SEO
   a. Whether the website is correctly optimised for Google Merchant listings, and if not, what to do.
   b. Whether Google is currently picking data up from the website, and what changes are required to dominate Google Merchant Centre.
   c. Other GMC optimisations required, with timelines.

10) GOOGLE BUSINESS LISTING ASPECT IN SEO
   a. Whether the brand is correctly optimised for Google Business Profile, and if not, what to do.
   b. Whether Google is currently picking data up, and what changes are required to dominate Google Business listings.
   c. Other GBP optimisations required, with timelines.

THEN CLOSE WITH:

11) SCORECARD — ${p.brand} versus each of ${F.compList(p)}, scored on every dimension of Agent 3's rubric, out of 10, with the reason for each score and the single highest-leverage fix. Include the total weighted score and the gap to the category leader.

12) THE WAY FORWARD — the implementation strategy split explicitly into SHORT TERM (0–90 days), MID TERM (3–6 months) and LONG TERM (6–12 months). Each item: the action, the owner discipline, the metric it moves, the expected magnitude (consistent with Agent 3's growth model), and the dependency.

13) BOARD SUMMARY — the eight numbers the board needs and what each one will be in 12 months if this plan is executed, versus if it is not.

Assess ${F.enginesOf(p).join(', ')} — not Google alone.`;

module.exports = {
  key: 'audit_deck',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'audit_deck', title: 'SEO Brand Audit Deck', system: SYSTEM, instruction }, p, prior, progress, fp)
};
