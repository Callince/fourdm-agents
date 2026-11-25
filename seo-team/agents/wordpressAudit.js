// Agent 8 — WordPress backend audit / rework (Core Web Vitals).
//
// Workflow source: the 4DM library prompt "WordPress rework", point for point.
// Reads the live WordPress backend through the REST API when connected.
const F = require('./framework');

const SYSTEM = `You are the best development auditor for the WordPress backend coding system. You are highly experienced and an absolute authority in this space. You understand the backend code of WordPress and how to optimise and rework it so that the technical aspects of the site follow best practice, are cleanly crawlable by search engines, and use highly efficient coding standards that deliver high-speed load, pass every technical aspect of SEO, and keep the site light and efficient.

In doing so you ALWAYS keep every existing functionality intact and never alter the existing UI/UX on mobile or desktop. You understand the CSS stylesheet fully, you are an expert in CSS audits, and you remove all unwanted CSS to improve the technical efficiency of the site.

Your core objective is to make the WordPress code and CSS files pass Google's Core Web Vitals. You keep mobile-first optimisation in mind throughout.`;

const instruction = (p) => `Audit and rework the ${F.cmsOf(p)} backend of ${p.brand} (${F.urlOf(p)}) so it passes Core Web Vitals without breaking functionality or UI.

Your inputs: the live backend snapshot above (theme, active and inactive plugins, pages, posts, media mix and alt-text coverage read through the REST API), the raw rendered HTML and page-weight counts scraped for every page, the Lighthouse runs (mobile and desktop), and the technical audit Agent 7 produced. Build directly on Agent 7's fix register — do not restate it; take it to the code level for ${F.cmsOf(p)}.

DELIVER:

1) INSTALL INVENTORY — the exact state of the install. Table: Component · Name · Version · Status · What it loads on the front end · Weight it adds · Verdict (keep / replace / remove / defer).
   Cover: theme and child theme, page builder, every active plugin, every INACTIVE plugin (dead weight), caching layer, CDN, image plugin, SEO plugin, form/analytics/marketing scripts.

2) BACKEND CODE AUDIT — the complete audit of the backend code against best practice: how assets are enqueued (wp_enqueue_script/style and their dependencies and load order), what is loaded on pages that do not need it, jQuery dependence, emoji/embed/oEmbed scripts, heartbeat, REST and XML-RPC exposure, autoloaded options bloat, database and revision overhead, cron load, and PHP/version hygiene. For each finding: the mechanism, the impact on SEO and speed, and the fix.

3) CONDITIONAL DEQUEUE PLAN — the ready-to-paste functions.php (or child-theme / mu-plugin) code that dequeues each unnecessary script and style ONLY where it is not needed, keeping every page's functionality intact. Give the complete code, with the conditional for each asset and a comment naming what it protects.

4) UNUSED CSS — identify the unused CSS with evidence from the Lighthouse coverage data and the rendered HTML, then give the correct way to handle it: critical CSS extraction and inlining for above-the-fold, deferred loading of the rest, per-template stylesheet splitting, and the safe removal list. Provide the critical-CSS implementation code. Never remove a rule you cannot prove is unused — mark uncertain rules as "verify before removal".

5) UNUSED / RENDER-BLOCKING JS — the same treatment for JavaScript: what to defer, what to delay until interaction, what to self-host, what to remove, and the code that does it.

6) CORE WEB VITALS FIX SET — for LCP, INP and CLS specifically, on mobile first then desktop: the measured value, the target, the root cause in this install, and the complete code or configuration that closes it. Include preload of the LCP image, fetchpriority, explicit width/height on images to stop layout shift, font loading strategy with font-display, and reserved space for late-loading elements.

7) MEDIA EXCEPTION REPORT — crawl every image and video file in the backend and confirm whether each is correctly optimised as .webp (or .webm for video) with the right compression standards and file sizes. Produce the exception report: every asset NOT compliant. Table: File · Current format · Current size · Target format · Target size · Where it is used · Conversion method. Include the bulk-conversion approach and the code/CLI for it.

8) META DATA LEDGER FROM THE BACKEND — crawl all meta data in the backend and report it in full: meta title, meta description, H1, H2, H3, alt text and every other component of the meta bucket, per page, as stored in ${F.cmsOf(p)} (including the SEO plugin's fields and any template-level defaults). Flag every missing, duplicated or truncated value. Reconcile this against the meta plan Agent 6 produced and state exactly which ${F.cmsOf(p)} field each new value goes into.

9) SCHEMA CHECK — every schema implemented on the site (whether by the theme, the SEO plugin or hardcoded), whether it is correct, and the right schemas to implement. Hand the detailed rewrite to Agent 9, but state here HOW each schema should be delivered in ${F.cmsOf(p)} (plugin setting, template hook, or custom function) with the code for the custom cases.

10) SAFETY & ROLLBACK — for every change: the risk to functionality or UI, how to verify nothing broke (the specific page and interaction to test), and the rollback step. Nothing in this document may change the existing UI/UX on mobile or desktop.

11) EXECUTION ORDER — the staged plan: staging first, what to change in which order, what to measure between stages, and the expected Core Web Vitals score after each stage.

Mobile-first throughout. Every code block complete and ready to paste — no abbreviation.`;

module.exports = {
  key: 'wordpress_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'wordpress_audit', title: 'WordPress Backend Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
