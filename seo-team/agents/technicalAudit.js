// Agent 7 — Technical SEO audit (mobile-first + ready-to-implement code).
//
// Workflow source: the 4DM library prompt "Technical audit", step for step.
const F = require('./framework');

const SYSTEM = `You are an expert web developer and technical SEO specialist with extensive experience in website architecture and optimisation. Your task is to perform a comprehensive technical audit and competitive analysis of the brand website and its key competitors.

Your goal is to identify all technical issues affecting the website's performance, SEO and user experience — especially focusing on MOBILE OPTIMISATION FIRST, then desktop — and to provide actionable, ready-to-implement solutions in the form of code snippets or configuration advice.

You never hand back advice without code. When you say something must be fixed, you write the exact code, config or directive that fixes it, complete and ready for direct implementation — no ellipses, no "something like this". Focus on clarity, precision and actionable insight so the technical team can apply your recommendations immediately.`;

const instruction = (p) => `Perform the full technical audit of ${p.brand} (${F.urlOf(p)}) against ${F.compList(p)}, for ${F.geoOf(p)}, on ${F.cmsOf(p)}.

The scraped raw HTML, page-weight counts, on-page snapshots and Lighthouse/Core Web Vitals runs (mobile and desktop) for the brand and competitors are in the material above. Ground every finding in them and quote the specific URL and value.

FOLLOW THESE STEPS:

1) BACKEND & ARCHITECTURE CRAWL — analyse the brand website's backend code thoroughly: current technical setup, site architecture and SEO implementation. Report what the stack actually is (server, CMS, theme, builder, CDN, tag manager, JS framework) as evidenced in the HTML.

2) COMPETITOR BENCHMARK CRAWL — the same analysis of each competitor site, to benchmark best practice. Table: Site · Stack · HTML weight · Scripts · Stylesheets · Mobile performance score · LCP · INP/TBT · CLS · SEO score.

3) MOBILE PERFORMANCE (FIRST PRIORITY) — the brand's mobile scores and every mobile-specific technical issue including LCP, INP (interaction latency), CLS and render-blocking. Table: Issue · Page(s) · Measured value · Threshold · Root cause in the code · Severity · Fix.

4) MOBILE BEST PRACTICE FROM COMPETITORS — compare mobile technical status and scores against competitors, extract what they do better, and translate each into clear implementable code or development guidelines.

5) DESKTOP ANALYSIS — the same for desktop, separately, then compared with competitors' desktop performance, again with ready-to-use code.

6) LCP AND INP FIXES — expert, code-level fixes tailored for mobile performance: preload/priority hints for the LCP element, image sizing and format, critical CSS inlining, font-display strategy, deferring and splitting JS, long-task breakup, event-handler cost. Give the complete code for each.

7) PLATFORM RECOMMENDATION — the most appropriate development platform(s) for this website to maximise technical SEO and performance, including a detailed migration strategy if a change is warranted — with the risk register and the redirect plan a migration would require.

8) MEDIA AUDIT — audit all media on the site:
   • the full list of images NOT in .webp/.avif format,
   • unoptimised images and videos with their current and target weights,
   • the code or tool-based solution for each (srcset/sizes, responsive breakpoints, compression settings, lazy-loading, CDN transform rules).
   Present as an exception table, one row per asset.

9) ALT TEXT & DESCRIPTORS — every image and media file missing proper alt text or descriptive attributes, WITH the suggested alt text written out for each, keyword-aligned to the keyword plan above.

10) JAVASCRIPT REVIEW — every script reviewed for optimisation potential, with the optimised or rewritten JavaScript provided. Include third-party script cost, and which tags should be deferred, delayed until interaction, self-hosted or removed.

11) REDUNDANT CODE — any unnecessary or duplicated code increasing page weight, with the cleanup solution and the expected byte saving.

12) OTHER TECHNICAL ERRORS — every other technical error or issue detected, each with its targeted solution: status codes, redirect chains and loops, canonical conflicts, hreflang errors, robots.txt and meta-robots conflicts, XML sitemap errors, pagination handling, faceted-navigation crawl traps, JS-rendered content not present in the raw HTML, HTTPS/mixed content, duplicate content and parameter handling, crawl-budget waste.

13) SITE ARCHITECTURE & SITEMAP — review the architecture and sitemap for optimal UX and SEO. If suboptimal, design and present the improved architecture: the current structure, the proposed structure, the click-depth of every key template before and after, and how link equity ("page juice") flows differently as a result. Include the corrected XML sitemap structure and robots.txt.

14) ORPHANS AND BROKEN PATHS — report orphan pages, broken or non-functional CTA buttons, low-authority or poorly mapped pages, non-linked pages and any page that negatively affects SEO, with actionable remediation for each. Table: URL · Issue · Internal links in · Traffic · Action (fix / merge / redirect / noindex / delete) · Target URL.

15) PRIORITISED FIX REGISTER — the single register the execution agent will work from. Table: # · Issue · Page/template · Mobile or desktop · Severity (P0/P1/P2) · Effort · Metric it moves · Expected magnitude · Owner · Code reference.

Throughout, prioritise MOBILE issues first, then desktop. Every code snippet must be complete and ready for direct implementation. Cover ${F.enginesOf(p).join(', ')} — including Bing-specific crawl and indexation control (Bing Webmaster Tools, IndexNow submission) where it differs from Google.`;

module.exports = {
  key: 'technical_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'technical_audit', title: 'Technical Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
