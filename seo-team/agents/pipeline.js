// Pipeline registry — the single source of truth for the 14-agent SEO network.
// Each agent's `key` matches the model override setting in llm.js, the
// `runs.agent` column in db.js, and the module registered in server.js.
//
// The order below IS the process flow the network executes, top to bottom:
//   1  Form / brief
//   2  Brand Understanding
//   3  Algorithm Understanding (Google · Bing · Yahoo organic growth)
//   4  SEO Brand Audit Deck
//   5  Keyword Planner            (built on the audit deck)
//   6  Meta Data Optimiser        (built on the keyword plan)
//   7  Technical Audit
//   8  WordPress Backend Audit
//   9  Schema Audit
//  10  On-Page Content Audit
//  11  Off-Page / Backlink Audit
//  12  SEO Execution Workflow     (turns every audit above into a fix plan)
//  13  SEO Blog Writer
//  14  SEO Blog Optimiser
//
// EVERY agent runs at the deep-research bar on the same roster of models
// (see models.js), with extended reasoning and live web research on every run.
//
// `core: true` marks the FOUR MANDATORY agents — Brand Understanding, Algorithm
// Understanding, the SEO Brand Audit Deck and the Keyword Planner. Together they
// establish who the brand is, how the engines rank, where it stands today and
// what it should be targeting; nothing downstream is trustworthy without them,
// and every other agent consumes at least one of their outputs. They always run.
//
// The remaining nine are OPTIONAL and chosen per run by tick-box. A run is
// therefore whatever the user selected, and the deliverable is assembled from
// the agents that actually produced output rather than from a fixed list.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation',
    status: 'live',
    role: 'Collect and persist the SEO brief; auto-fill known brands; feed every downstream prompt in the chain.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'brand',
    core: true, name: 'Brand Understanding',
    status: 'live',
    role: 'Creative-director grade brand decode: what the brand stands for, promise, ethos, persona, audience segments, positioning pegs and category benchmarks — the narrative foundation every SEO decision is measured against.',
    consumes: ['brief'], produces: 'brand_understanding'
  },
  {
    n: 3, key: 'algorithm',
    core: true, name: 'Algorithm Understanding — Organic Growth',
    status: 'live',
    role: 'Decode the ranking systems of Google, Bing and Yahoo plus every core/spam/helpful-content update from Mar 2025 → Mar 2026, and convert them into the operating rules the whole audit chain is scored against — including AI Overviews / LLM discovery.',
    consumes: ['brief', 'brand_understanding'], produces: 'algorithm_playbook'
  },
  {
    n: 4, key: 'audit_deck',
    core: true, name: 'SEO Brand Audit Deck',
    status: 'live',
    role: 'The board-level 10-section SEO audit vs competitors — overall, technical, meta, keywords, backlinks, media, schema, LLM, GMC, GBP — with short / mid / long-term plans.',
    consumes: ['brief', 'brand_understanding', 'algorithm_playbook'], produces: 'audit_deck'
  },
  {
    n: 5, key: 'keyword_planner',
    core: true, name: 'Keyword Planner',
    status: 'live',
    role: '50 primary + 50 secondary + 50 long-tail + 50 AI-discoverable + 25 trending/future keywords, each scored 0–100 for opportunity and classified by competitive gap (pure gap / overtake / open), from Ahrefs + DataForSEO + Google Trends + live SERP reads, with the four-quarter execution plan.',
    consumes: ['brief', 'algorithm_playbook', 'audit_deck'], produces: 'keyword_plan'
  },
  {
    n: 6, key: 'meta_optimiser', name: 'Meta Data Optimiser',
    status: 'live',
    role: 'Page-by-page meta titles, descriptions and H1–H3 written to beat every listed competitor, each scored before and after against the current algorithm, from the keyword plan above.',
    consumes: ['brief', 'algorithm_playbook', 'keyword_plan'], produces: 'meta_plan'
  },
  {
    n: 7, key: 'technical_audit', name: 'Technical Audit',
    status: 'live',
    role: 'Mobile-first technical audit vs competitors with ready-to-implement code: LCP/INP/CLS, media formats, JS weight, redundant code, site architecture, sitemaps, orphan pages and broken CTAs.',
    consumes: ['brief', 'algorithm_playbook', 'audit_deck'], produces: 'technical_audit'
  },
  {
    n: 8, key: 'wordpress_audit', name: 'WordPress Backend Audit',
    status: 'live',
    role: 'WordPress + CSS backend rework to pass Core Web Vitals — unused code/CSS removal, media format and compression exceptions, meta ledger and schema coverage — without breaking functionality or UI.',
    consumes: ['brief', 'technical_audit'], produces: 'wordpress_audit'
  },
  {
    n: 9, key: 'schema_audit', name: 'Schema Audit',
    status: 'live',
    role: 'Crawls brand + competitor JSON-LD, scores every implementation, rewrites or creates the correct markup, and projects the improved optimisation score and rich-result impact.',
    consumes: ['brief', 'algorithm_playbook', 'technical_audit'], produces: 'schema_audit'
  },
  {
    n: 10, key: 'onpage_audit', name: 'On-Page Content Audit',
    status: 'live',
    role: 'Page-type-by-page-type content, E-E-A-T, interlinking, link-juice and keyword audit vs competitors — home, category, landing/hub, product and every other page — with the new content buckets and pages to build.',
    consumes: ['brief', 'algorithm_playbook', 'keyword_plan', 'meta_plan'], produces: 'onpage_audit'
  },
  {
    n: 11, key: 'offpage_audit', name: 'Off-Page / Backlink Audit',
    status: 'live',
    role: 'Backlink profile by DA tier, competitor gap, 15 winning strategies, toxic-domain disavow list, outreach and free + paid digital-PR pipeline with budgets.',
    consumes: ['brief', 'algorithm_playbook', 'audit_deck'], produces: 'offpage_audit'
  },
  {
    n: 12, key: 'execution', name: 'SEO Execution Workflow',
    status: 'live',
    role: 'Turns every audit above into a junior-proof, step-by-step fix plan: each shortcoming, its SEO impact, the exact execution steps, owner, timeline and verification method — plus GMB and Google Merchant strategy.',
    consumes: ['brief', 'audit_deck', 'keyword_plan', 'meta_plan', 'technical_audit', 'wordpress_audit', 'schema_audit', 'onpage_audit', 'offpage_audit'],
    produces: 'execution_workflow'
  },
  {
    n: 13, key: 'blog_writer', name: 'SEO Blog Writer',
    status: 'live',
    role: 'Writes brand-new, E-E-A-T compliant, plagiarism-proof SEO blogs engineered to win Share of Search — with meta data, H1–H3, FAQs, internal links and the cluster narratives that follow.',
    consumes: ['brief', 'keyword_plan', 'onpage_audit'], produces: 'blogs'
  },
  {
    n: 14, key: 'blog_optimiser', name: 'SEO Blog Optimiser',
    status: 'live',
    role: 'Rewrites an existing blog into an authoritative, E-E-A-T, plagiarism-free article aligned to the current algorithm — with LSI coverage, meta rewrite, FAQs, CTAs and UI/UX recommendations.',
    consumes: ['brief', 'keyword_plan', 'blogs'], produces: 'optimised_blogs'
  },
  {
    n: 15, key: 'verify', name: 'Fact & Source Verifier',
    status: 'live',
    role: 'Independent adversarial pass on a different model: audits every factual/quantitative claim (search volumes, DA/DR, backlinks, traffic estimates, rankings, algorithm dates) for source + date, downgrades to "directional" or deletes what cannot be verified, and rewrites the exported deliverable accordingly.',
    consumes: ['brand_understanding', 'algorithm_playbook', 'audit_deck', 'keyword_plan', 'meta_plan', 'technical_audit', 'wordpress_audit', 'schema_audit', 'onpage_audit', 'offpage_audit', 'execution_workflow'], produces: 'verification'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

module.exports = { AGENTS, byKey };
