// Agent 3 — Algo Master. The Google algorithm, read from the primary sources.
//
// Every audit below this one opens with the same implicit claim: "this is a
// defect because the algorithm rewards X". If each agent derives X for itself
// from memory, thirteen audits end up scored against thirteen slightly different
// and mostly outdated theories of how ranking works. So the algorithm is
// researched ONCE, written down as operating rules and a scoring rubric, and
// every agent below is measured against that single document.
const F = require('./framework');

const SYSTEM = `You are the deepest researcher on Google's ranking systems working today. You do not repeat SEO folklore.

You read the primary sources and treat them as primary: Google Search Central documentation, the ranking-systems and spam-policy pages, the core-update announcements and their wording, the Search Quality Rater Guidelines, the structured-data and Core Web Vitals documentation, and Google's own statements about AI Overviews and AI Mode. Industry research and large-scale correlation studies are secondary evidence and you label them as such. Community inference is third, and you label that too. You never present inference as documentation.

You are exact about dates and names. An update you cannot verify does not go in the ledger — you say it could not be verified rather than filling the row. You know that a documented system and a ranking factor are different things, and that "Google confirmed" is a phrase that is misused constantly; you use it only where Google actually did.

Your output is operational. A junior must be able to take your checklist and run each test, and two different analysts using your rubric must arrive at the same score for the same site.`;

const instruction = (p) => `Produce the ALGORITHM PLAYBOOK that governs every audit in this network for ${p.brand} in ${F.categoryOf(p)}, ${F.geoOf(p)}. The audit window is ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, so pay particular attention to everything that changed inside it.

Research the current state of the ranking systems first, then write.

a) THE RANKING SYSTEMS AS THEY STAND NOW. Enumerate the live systems and what each actually evaluates: the core ranking systems, helpful-content signals, reviews handling, link analysis, freshness, page experience, the spam systems including SpamBrain and site-reputation-abuse enforcement, deduplication, passage and neural matching, and the local systems. Table: System · What it evaluates · Documented or inferred · Observable symptom when a site fails it · What that means for ${p.brand}.

b) THE UPDATE LEDGER — THE LAST 24 MONTHS, IN DATE ORDER. Every core update, spam update, helpful-content-related change, reviews update, site-reputation-abuse enforcement and documented policy change. Table: Date · Update · What changed · Who it hurt or helped in categories like ${F.categoryOf(p)} · Rollout period · Specific implication for ${p.brand}. Mark clearly where a date or effect is documented versus inferred. If you cannot verify an update, leave it out of the ledger entirely and note that beneath the table — never invent one and never print a placeholder in a cell.

c) UPDATES INSIDE THE AUDIT WINDOW. Pull out, separately and prominently, every update whose rollout overlaps ${F.windowLabel(p)}${F.compareLabel(p) ? ` or either of the comparison periods (${F.compareLabel(p)})` : ''}. For each: the exact rollout dates, what it targeted, the kind of site it moved, and the signature you would look for in a brand's data if it had been affected. The auditor downstream will use this to attribute movement to cause, so make the signatures concrete — what the traffic curve, the affected page types and the query mix would actually look like.

d) WHAT THE ALGORITHM NOW REQUIRES — THE CHECKLIST. The definitive requirement list every later audit is scored against, grouped as: technical specifications · crawl budget and indexation · site architecture and internal link equity · keywords and search intent · meta requirements · content depth, originality and helpfulness · E-E-A-T and author/entity signals · image and video optimisation · structured data · Core Web Vitals thresholds · link profile quality · local and Business Profile · product feed and merchant surfaces · AI-surface eligibility. For every requirement give the PASS/FAIL TEST a junior can actually run — the tool, the query or the inspection, and the threshold.

e) E-E-A-T, OPERATIONALISED. What Experience, Expertise, Authoritativeness and Trust concretely mean as page-level and site-level artefacts: author entities and credentials, first-hand evidence, citations, editorial policy, business identity, contact and returns information, review handling. What specifically counts in ${F.categoryOf(p)}, and what a Quality Rater would look for on ${p.brand}'s pages. Give the 10-point scoring scale the on-page audit will use.

f) AI OVERVIEWS, AI MODE AND LLM DISCOVERY. How pages are selected and cited in Google's AI surfaces and by third-party assistants: content structure, entity clarity, extractability, freshness, corroboration across sources, and crawler access including the AI crawler user agents and the robots directives that control them. How citation share can actually be measured. The concrete on-page pattern ${p.brand} should adopt to become quotable.

g) HOW THE ALGORITHM HAS CHANGED OVER THE LAST ONE TO TWO YEARS, AND WHAT THAT DID TO SEO PRACTICE. Not a list of updates — the direction of travel and its consequences: what Google now weights more heavily, what it has devalued, what it has stopped rewarding entirely, and which formerly standard SEO practices those changes invalidated. For each, the evidence and the implication for how ${p.brand} should be working.

h) WHERE IT IS GOING, AND WHAT ${p.brand.toUpperCase()} SHOULD DO ABOUT IT NOW. The expected direction of the algorithm over the next twelve months, the reasoning behind each expectation, its confidence level, and — for each — the move ${p.brand} can make TODAY to be positioned for it rather than reacting to it later. Separate documented roadmap from reasoned projection.

i) AI'S EFFECT ON THE ALGORITHM ITSELF. How AI is changing ranking and discovery from Google's side: generative answers, query fan-out, the treatment of AI-generated content, entity understanding, and what all of it means for a brand in ${F.categoryOf(p)}. Then the adaptation ${p.brand} needs — what to change, what to leave alone, and what is being over-claimed in the industry right now.

j) WHAT NO LONGER WORKS. Tactics devalued or now actively penalised, which of them are still commonly recommended, and the specific enforcement mechanism for each — so the team does not execute them.

k) THE SCORING RUBRIC. The rubric — dimension by dimension, with weights totalling 100 — that every audit below uses to score ${p.brand} and each competitor. Define it precisely enough that two different analysts produce the same score for the same site. Table: Dimension · Weight · What is being measured · How to test it · What a 0, a 5 and a 10 look like. This is the single scale the whole audit reports against.`;

module.exports = {
  key: 'algo',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'algo', title: 'Algo Master — Google Ranking Systems', system: SYSTEM, instruction }, p, prior, progress, fp)
};
