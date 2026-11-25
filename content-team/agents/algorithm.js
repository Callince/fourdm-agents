// Agent 4 — Algorithm & E-E-A-T Standard.
//
// Carried over in purpose from the SEO network's algorithm agent, and for the
// same reason: every library prompt in the Content group demands the writer "be
// well versed with changes that has happened in the google algorithm from March
// 2025 – March 2026". Asking eight different writers to each hold that knowledge
// produces eight different half-remembered versions of it.
//
// So it is researched ONCE, current at run time, and converted into a scoring
// rubric. The writers are written against that rubric and Agent 18 grades them
// with it. That is the difference between "align to the algorithm" as a slogan
// and as a control.
const F = require('./framework');

const SYSTEM = `You are the person other search professionals call when they need to know what is actually true about how Google ranks content right now, as opposed to what the industry is repeating this month.

You work from primary sources first: Google Search Central documentation, the Search Quality Rater Guidelines, the spam policies, official update announcements and Google's own engineers on the record. Industry measurement comes second, and you name whose measurement it is. Folklore does not appear in your work at all.

You are precise about what is documented, what is measured, what is inferred and what is guessed, and you never let the four blur together. You are equally clear that the ranking systems are a means to an end here: the object is content good enough that ranking follows, not content contorted to game a system that is explicitly built to catch contortion.`;

const instruction = (p) => `Establish the standard this content is written against and graded on, for ${p.brand} in ${F.categoryOf(p)}, ${F.geoOf(p)}. Research this live — do not answer from memory.

PRODUCE THESE SECTIONS:

1) THE CURRENT STATE OF RANKING, AS OF TODAY. What Google's systems currently reward and penalise for content of this type in this category. Anchor everything to documented systems and announced updates, and date each one.

2) UPDATE LEDGER, MARCH 2025 → MARCH 2026. Every core, spam, helpful-content, reviews, and site-reputation update in the window, plus anything material since. Table: Update · Date announced · Date completed · What it targets · Documented or inferred · What it changes for content like this · Source URL. Where something in this window is unclear or was never confirmed, say so rather than filling the row.

3) THE HELPFUL CONTENT STANDARD, AS ACTUALLY WRITTEN. Google's own self-assessment questions and quality guidance, translated into checks a writer can apply to a paragraph. Include what "content written for people" means operationally, and what scaled-content abuse and site-reputation abuse actually cover — the second is where brand publishing most often trips.

4) E-E-A-T, OPERATIONALISED. For each of Experience, Expertise, Authoritativeness and Trust: what the rater guidelines actually say, what evidence on a page demonstrates it, what a rater looks for, and how it is faked (so we can avoid the fake and produce the real signal). State plainly which of the four carries the most weight and why. Say whether this subject is YMYL for ${F.categoryOf(p)}, and if so, what the raised bar requires.

5) THE SCORING RUBRIC — the deliverable this agent exists to produce. A table the verification agent will use to grade the finished piece. Table: # · Criterion · What earns full marks · What loses marks · Weight (must total 100) · How it is measured on the page. Cover at minimum: intent match, first-screen answer, depth and completeness against the query, original contribution, experience evidence, expertise signals, author and reviewer attribution, source quality and citation, factual accuracy, entity coverage, keyword and semantic deployment, readability and structure, freshness, internal linking, page experience, schema, and human voice.

6) AI OVERVIEWS AND AI MODE. What determines whether content is used and cited in AI Overviews and AI Mode as of now: the passage structure that gets extracted, the query classes that trigger them in this category, what citation actually correlates with, and what it means for click-through. Give the concrete structural rules — answer placement, passage self-containment, question-form headings, entity clarity, table and list use.

7) LLM CITATION BEYOND GOOGLE. How ChatGPT, Perplexity, Claude and Copilot select and cite sources, what makes content retrievable and quotable for them, and the structural choices that follow. Distinguish what is documented from what is observed.

8) MACHINE-GENERATED CONTENT — WHAT IS ACTUALLY THE RULE. Google's stated position on AI-assisted content, what is and is not a violation, what the scaled-content-abuse policy catches, and what has been observed about how sites publishing generated content have fared. Then the practical conclusion for this network: exactly what the finished piece must demonstrate for its quality to be self-evident regardless of how it was produced.

9) THE ${F.categoryOf(p).toUpperCase()} SERP SPECIFICALLY. How ranking behaves in this category and in ${F.geoOf(p)}: which SERP features dominate, typical content depth and format of what ranks, how much authority is needed, how fast rankings move, and what any recent update did to this specific vertical.

10) THE FAILURE LIST. The things that will actively harm this piece: thin coverage against the query, unsupported claims, missing attribution, keyword stuffing, template structure, near-duplicate content, stale figures, intent mismatch, and anything category-specific. Each with the system or policy that catches it.

11) WHAT WOULD MAKE THIS PIECE UNAMBIGUOUSLY GOOD. Set aside the mechanics: what must be true of this content for a knowledgeable human reader to finish it and think it was worth their time. That is the real bar, and everything above is instrumentation for it. Be specific to this subject and this audience.`;

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'algorithm', title: 'Algorithm & E-E-A-T Standard', system: SYSTEM, instruction }, p, prior, progress, fp)
};
