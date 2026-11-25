// Pipeline registry — the single source of truth for the SEO Audit network.
// Each agent's `key` matches the model override setting in llm.js, the
// `runs.agent` column in db.js, and the module registered in server.js.
//
// The order below IS the process flow the network executes, top to bottom:
//
//   1  Form Builder            — collects and validates the audit brief (Sonnet 5)
//   2  Context Reader          — how the category behaves organically, 12 months back and forward
//   3  Algo Master             — the Google algorithm, read from the primary sources
//   4  The Auditor             — the top-line audit: brand vs competitors, period vs period
//   5-17 the deep-dive audits  — one per audit type the user ticked
//   18 Fix Register            — every finding turned into a junior-proof execution plan
//   19 Fact & Source Verifier  — an adversarial pass on a different model
//
// `core: true` marks the four MANDATORY agents (1–4). Together they establish
// who the brand is, how the category ranks, how the algorithm currently behaves
// and where the brand actually stands; nothing below them is trustworthy without
// them, and every deep-dive consumes at least one of their outputs.
//
// `scope` on an agent names the audit-type tick-box that switches it on. An agent
// whose scope was not ticked is simply not part of this run — it is shown as
// "not in scope" rather than run and thrown away. A run is therefore exactly the
// audit the user asked for, and the deliverable is assembled from the agents that
// actually produced output.
//
// EVERY agent runs on an OPEN-SOURCE model, selected for the job it actually
// does. `profile` is what that selection is made against — see catalogue.js:
//
//   synthesis   reads every prior agent in full and reconciles it
//   structured  emits 40-row tables repeatedly without losing the schema
//   code        writes ready-to-paste JSON-LD, CSS, redirect rules
//   research    long open-web reads with live search on every call
//   intake      a short, precise validation pass — speed over depth
//   adversarial checks other models' work, and must be a different mind
//
// No model id is hardcoded anywhere. The roster is the live list of open-weight
// models on OpenRouter, and the assignment is recomputed against it — so a
// better model appearing next month is picked up on the next catalogue refresh.
//
// `web: false` turns OFF live web search for an agent, and it is a LATENCY
// decision made per agent rather than a blanket setting. OpenRouter's web plugin
// searches before the model writes a word: measured at four minutes of silence
// on a single agent. That is worth paying where the answer genuinely lives on
// the open web — the category read, the algorithm ledger, link prospecting,
// merchant policy. It is pure waiting for the agents whose entire evidence base
// is ALREADY IN THE PROMPT: the meta ledger, image inventory, heading map and
// JSON-LD scraped by Apify, the keyword universe from DataForSEO and Ahrefs, the
// crawl graph, the Search Console figures. Those agents are auditing a site, not
// researching a topic, and searching the web first tells them nothing they were
// not handed. Every one of them still runs at maximum reasoning effort.

const AGENTS = [
  {
    n: 1, key: 'form', profile: 'intake',
    core: true, name: 'Form Builder',
    status: 'live',
    role: 'Validates and completes the audit brief the user typed in: resolves the real brand domain, fills a missing category, proposes the competitive set, sanity-checks the audit window and the two comparison periods, and states exactly what can and cannot be measured with the connectors that are live. Runs on Anthropic Sonnet 5.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'context', profile: 'research',
    core: true, name: 'Context Reader — Category & Brand',
    status: 'live',
    role: 'Deep read of how the category — and the brand inside it — is represented organically on Google: the keyword trends that moved it up and down over the last 12 months, what Google has been crediting and demoting, what actually drives organic traffic here, the impact of AI Overviews, and which SERP inventory the category owns. Then projects the next 12 months.',
    consumes: ['brief'], produces: 'category_context'
  },
  {
    n: 3, key: 'algo', profile: 'research',
    core: true, name: 'Algo Master — Google Ranking Systems',
    status: 'live',
    role: 'Reads every Google Search Central document, ranking-system page, spam policy and update announcement, reconstructs how the algorithm actually behaves now, ledgers every change of the last 24 months, projects where it is going, and converts all of it into the scoring rubric the whole audit is measured against — including the AI surfaces.',
    consumes: ['brief', 'category_context'], produces: 'algo_playbook'
  },
  {
    n: 4, key: 'auditor', profile: 'synthesis',
    core: true, name: 'The Auditor — Top-Line Findings',
    status: 'live',
    role: 'The head auditor. Establishes the top line for the audit window and, where a comparison was asked for, the delta between the two periods: organic traffic movement, organic SOV, branded vs non-branded split, the first-page keyword set, best practices held, top misses, and every gain (green) and loss (red) between the two periods — brand against every listed competitor.',
    consumes: ['brief', 'category_context', 'algo_playbook'], produces: 'topline_audit'
  },

  // ---- the deep dives, each gated on its tick-box ---------------------------
  {
    n: 5, key: 'algo_alignment', profile: 'research', name: 'Algorithm Alignment Audit',
    scope: 'algorithm_alignment',
    status: 'live',
    role: 'Scores the site against every live ranking system and every update in the ledger, one by one: where the brand is aligned, where it is exposed, which update caused which movement inside the audit window, and what has to change to come back into alignment.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'algo_alignment_audit'
  },
  {
    n: 6, key: 'keyword_audit', profile: 'structured', web: false, name: 'Keyword Audit',
    scope: 'keyword',
    status: 'live',
    role: 'Top performing keywords for the window (or across the two periods), the branded vs non-branded analysis, the narratives the brand has optimised and its SOV on each, ranked positions, the opportunity keywords it has lost, and the top hits and misses.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'keyword_audit'
  },
  {
    n: 7, key: 'listing_audit', profile: 'structured', web: false, name: 'Keyword Listing / SERP Position Audit',
    scope: 'listing',
    status: 'live',
    role: 'Keyword by keyword, where the brand actually lists on the SERP: the page and position it holds, which URL ranks, which SERP feature it occupies or misses, who holds the positions above it, and the movement in that listing across the audit period.',
    consumes: ['brief', 'topline_audit', 'keyword_audit'], produces: 'listing_audit'
  },
  {
    n: 8, key: 'meta_audit', profile: 'structured', web: false, name: 'Meta Data Audit',
    scope: 'meta',
    status: 'live',
    role: 'Page-by-page meta ledger: every title, description and H1–H6, scored as they stand, rewritten where they are not optimal, with the projected score after the change — plus every missing alt text.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'meta_audit'
  },
  {
    n: 9, key: 'image_audit', profile: 'structured', web: false, name: 'Image & Media Audit',
    scope: 'image',
    status: 'live',
    role: 'Every image and video asset on the site: format, compression, dimensions, lazy-loading, alt text, file naming, image sitemap and structured data — which assets are in the wrong format, what they cost in Core Web Vitals, and the exact replacement spec.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'image_audit'
  },
  {
    n: 10, key: 'technical_audit', profile: 'code', web: false, name: 'Technical Audit',
    scope: 'technical',
    status: 'live',
    role: 'Mobile-first technical audit against the documented standards: Core Web Vitals on mobile and desktop with pass/fail, UI/UX defects, the full 404 register with the page list, code-level optimisation issues, corrupted or broken files, wrong asset formats, and a how-to-fix guide for every issue found.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'technical_audit'
  },
  {
    n: 11, key: 'schema_audit', profile: 'code', name: 'Schema Audit',
    scope: 'schema',
    status: 'live',
    role: 'Every schema currently implemented, every schema missing, the importance and projected rich-result impact of each missing one, and complete ready-to-paste JSON-LD with step-by-step implementation for each.',
    consumes: ['brief', 'algo_playbook', 'technical_audit'], produces: 'schema_audit'
  },
  {
    n: 12, key: 'blog_audit', profile: 'structured', web: false, name: 'Blog Audit',
    scope: 'blog',
    status: 'live',
    role: 'Every blog published inside the audit window: what was added, how each performed on impressions, clicks, CTR and position, which are decaying, what is wrong with the ones that underperform, and exactly what to do about each.',
    consumes: ['brief', 'algo_playbook', 'topline_audit', 'keyword_audit'], produces: 'blog_audit'
  },
  {
    n: 13, key: 'onpage_audit', profile: 'synthesis', web: false, name: 'On-Page Audit',
    scope: 'onpage',
    status: 'live',
    role: 'Page-by-page content strength: on-page SEO performance across the window or between the two periods, the best practices held, the practices dragging the score down, and an E-E-A-T score for every page of the site.',
    consumes: ['brief', 'algo_playbook', 'topline_audit', 'meta_audit'], produces: 'onpage_audit'
  },
  {
    n: 14, key: 'offpage_audit', profile: 'structured', name: 'Off-Page / Backlink Audit',
    scope: 'offpage',
    status: 'live',
    role: 'Backlinks added during the audit period, their quality and relevance, the backlink score, the toxic score with the disavow list, the backlinking opportunities the brand missed, and the quality of the content those links point at.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'offpage_audit'
  },
  {
    n: 15, key: 'structure_audit', profile: 'code', web: false, name: 'Site Structure & Page-Juice Transfer',
    scope: 'structure',
    status: 'live',
    role: 'How authority actually flows through the site: the crawl-depth and hierarchy map, which pages hold link equity and which are starved or orphaned, where juice leaks, and the internal-link changes — link by link — that redistribute it.',
    consumes: ['brief', 'algo_playbook', 'topline_audit', 'onpage_audit'], produces: 'structure_audit'
  },
  {
    n: 16, key: 'ai_audit', profile: 'research', name: 'AI Optimisation & GMB Audit',
    scope: 'ai',
    status: 'live',
    role: 'AI citations recorded in the window, the keywords triggering AI Overviews for the brand, traffic and impressions derived from them, the missed AI-Overview opportunities, the brand\'s SOV on AI answers — and the Google Business Profile audit: what is optimised, what is missing, and the GMB score.',
    consumes: ['brief', 'algo_playbook', 'topline_audit', 'keyword_audit'], produces: 'ai_audit'
  },
  {
    n: 17, key: 'gmc_audit', profile: 'structured', name: 'Google Merchant Listing Strategy',
    scope: 'gmc',
    status: 'live',
    role: 'The Merchant Center and free-listing position: feed health, product data quality, disapprovals, the surfaces the brand qualifies for and is missing, and the right listing strategy for this category.',
    consumes: ['brief', 'algo_playbook', 'topline_audit'], produces: 'gmc_audit'
  },

  // ---- synthesis ------------------------------------------------------------
  {
    n: 18, key: 'fix_register', profile: 'synthesis', web: false,
    core: true, name: 'Fix Register & Execution Workflow',
    status: 'live',
    role: 'Turns every finding above into a junior-proof plan: each shortcoming, the SEO impact of leaving it, the exact execution steps and code, the owner, the effort, the sequence, the expected metric movement and the verification method — prioritised by impact per hour of work.',
    consumes: ['brief', 'topline_audit', 'algo_alignment_audit', 'keyword_audit', 'listing_audit',
      'meta_audit', 'image_audit', 'technical_audit', 'schema_audit', 'blog_audit',
      'onpage_audit', 'offpage_audit', 'structure_audit', 'ai_audit', 'gmc_audit'],
    produces: 'fix_register'
  },
  {
    n: 19, key: 'verify', profile: 'adversarial', name: 'Fact & Source Verifier',
    status: 'live',
    role: 'Independent adversarial pass on a different model: audits every factual and quantitative claim in the audit (traffic, SOV, volumes, DR/DA, backlink counts, positions, dates, update names) for source and date, downgrades to "directional" or deletes what cannot be verified, and rewrites the exported deliverable accordingly.',
    consumes: ['topline_audit', 'algo_alignment_audit', 'keyword_audit', 'listing_audit', 'meta_audit',
      'image_audit', 'technical_audit', 'schema_audit', 'blog_audit', 'onpage_audit',
      'offpage_audit', 'structure_audit', 'ai_audit', 'gmc_audit', 'fix_register'],
    produces: 'verification'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

// The agents that only run when their audit type was ticked, keyed by tick-box id.
const SCOPED = AGENTS.filter(a => a.scope);
const agentsForScope = scope => {
  const set = new Set((scope || []).map(s => String(s).toLowerCase()));
  return AGENTS.filter(a => !a.scope || set.has(a.scope));
};
// Is this agent part of a run with the given audit scope?
const inScope = (agentKey, scope) => {
  const a = byKey[agentKey];
  if (!a) return false;
  if (!a.scope) return true;
  return (scope || []).map(s => String(s).toLowerCase()).includes(a.scope);
};

module.exports = { AGENTS, byKey, SCOPED, agentsForScope, inScope };
