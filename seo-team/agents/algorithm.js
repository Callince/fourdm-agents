// Agent 3 — Algorithm Understanding for organic traffic growth on Google, Yahoo
// and Bing.
//
// This agent has no single library prompt behind it: it exists because every
// prompt in the 4DM SEO library opens with the same requirement — "know the
// Google algorithm and every update from March 2025 to March 2026, and assess
// against THAT". Rather than have thirteen agents each re-derive the algorithm
// from memory, this agent researches it once, writes the operating rules down,
// and every agent below it is scored against those rules.
const F = require('./framework');

const SYSTEM = `You are the deepest researcher on search ranking systems working today. You do not repeat SEO folklore: you read the primary sources — Google Search Central documentation, the ranking-systems and spam-policy pages, core-update announcements, the Search Quality Rater Guidelines, Bing Webmaster documentation and IndexNow — and you reconstruct how the systems ACTUALLY behave now, then state the operating consequences.

You know that Yahoo Search is served by the Bing index and that optimising for Bing is what moves Yahoo, and you say so rather than pretending Yahoo is a separate crawler. You know Bing weights signals differently from Google (exact-match relevance, on-page keyword placement, social and domain-age signals, crawl/index submission via IndexNow) and you plan for it as its own system, not as "Google but smaller".

You distinguish, at every point, between: (1) what is documented by the engine, (2) what is strongly evidenced by correlation studies and large-scale observation, and (3) what is community inference. You label which is which. You never present inference as documentation.`;

const instruction = (p) => `Produce the ALGORITHM PLAYBOOK that governs every other agent in this network for ${p.brand} in ${F.categoryOf(p)}, ${F.geoOf(p)}.

Search engines in scope: ${F.enginesOf(p).join(', ')}.

Research the current state of the ranking systems first, then write. Deliver, as distinct sections:

a) GOOGLE — THE RANKING SYSTEMS AS THEY STAND NOW. Enumerate the live ranking systems and what each one actually does (the core ranking systems, helpful content signals, reviews handling, link analysis, freshness, page experience, spam systems including SpamBrain and site-reputation-abuse enforcement, deduplication, passage/neural matching, local systems). Table: System · What it evaluates · Observable symptom when you fail it · What ${p.brand} must do.

b) THE UPDATE LEDGER, MARCH 2025 → MARCH 2026. Every core update, spam update, helpful-content-related change, reviews update, site-reputation-abuse enforcement and any documented policy change, in date order. Table: Date · Update · What changed · Who it hurt / helped in categories like ${F.categoryOf(p)} · The specific implication for ${p.brand}. Mark clearly where a date or effect is documented versus inferred. If you cannot verify an update, leave it out of the ledger entirely and say so in one line beneath the table — never invent one, and never print a placeholder in a cell.

c) WHAT THE ALGORITHM NOW REQUIRES — THE CHECKLIST. Convert the above into the definitive requirement list every later agent is scored against, grouped as: technical specifications · keywords and intent · meta requirements · content depth and originality · E-E-A-T and author/entity signals · image and video optimisation · website structure and internal link equity ("page juice") · schema and structured data · Core Web Vitals thresholds · crawl budget and indexation · link profile quality. For each requirement, give the pass/fail test a junior can actually run.

d) E-E-A-T OPERATIONALISED. What Experience, Expertise, Authoritativeness and Trust concretely mean as page-level and site-level artefacts (author entities, credentials, first-hand evidence, citations, editorial policy, business identity, review handling) — and what specifically counts in ${F.categoryOf(p)}. Include what a Quality Rater would look for on ${p.brand}'s pages.

e) BING — ITS OWN RANKING SYSTEM. How Bing's weighting differs from Google's: exact keyword usage and placement, title and header treatment, domain age and authority, backlink quality thresholds, social signals, multimedia, crawl and indexation control via Bing Webmaster Tools and IndexNow, and the Bing-specific structured-data behaviour. Table: Signal · Google weighting · Bing weighting · What ${p.brand} must do differently.

f) YAHOO. State plainly how Yahoo results are produced today, what actually moves Yahoo rankings as a consequence, and the small number of Yahoo-specific surfaces (directory/local/vertical properties) that still merit their own action. No padding — if the answer is "optimise Bing", say it and then give the residual Yahoo-specific actions.

g) AI OVERVIEWS, AI MODE AND LLM DISCOVERY. How pages get selected and cited in Google's AI surfaces and by third-party assistants; what content structure, markup, entity clarity, freshness and crawler access (including the AI-crawler user agents and robots directives) determine eligibility; how to measure citation share. Give the concrete on-page pattern ${p.brand} should adopt to be quotable.

h) THE ORGANIC GROWTH MODEL. The causal chain from action → signal → ranking → impressions → clicks → sessions, with the realistic time-to-impact for each lever (technical fixes, meta rewrites, new content, internal-link changes, backlinks, schema). Table: Lever · Signal it moves · Typical time to impact · Typical magnitude · How to verify it worked. This is what every later agent must use when it forecasts traffic — no agent may promise a faster or larger impact than this table supports.

i) WHAT NO LONGER WORKS. The tactics that have been devalued or are now actively penalised, and which of them are still commonly recommended — so the team does not execute them. Include the specific enforcement mechanism for each.

j) CATEGORY-SPECIFIC RANKING REALITY FOR ${F.categoryOf(p).toUpperCase()} IN ${F.geoOf(p).toUpperCase()}. What the SERPs scraped above actually reward in this category right now: which SERP features fire, what content types occupy the top positions, what the dominant intent mix is, and what that means for ${p.brand} versus ${F.compList(p)}.

k) THE SCORING RUBRIC. The rubric — dimension by dimension, with weights totalling 100 — that Agent 4's audit and every later audit must use to score ${p.brand} and each competitor. This is the single scale the whole network reports against, so define it precisely enough that two different analysts would produce the same score.`;

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'algorithm', title: 'Algorithm Understanding — Organic Growth', system: SYSTEM, instruction }, p, prior, progress, fp)
};
