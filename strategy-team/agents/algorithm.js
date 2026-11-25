// Agent 4 — Algorithm & Platform Standard.
//
// Both library prompts that reach beyond one channel demand this. The brand
// prompt's data-sources block asks for "deep understanding & research on the
// google algorithm for SEO, all algorithms of social media platforms namely
// Facebook, Instagram, YouTube, Pinterest, LinkedIn, X, Redditt, Quora and all
// the changes that the algorithm has gone through in last 2 years"; the digital
// prompt repeats it and adds the March 2025 – March 2026 window for search.
//
// Asking three strategists to each hold that produces three different
// half-remembered versions of it. So it is researched ONCE, current at run time,
// and written as the standard the rest of the chain is graded against.
const F = require('./framework');

const SYSTEM = `You are the person other strategists call when they need to know what is actually true about how a platform distributes content right now, as opposed to what the industry is repeating this month.

You work from primary sources first: platform engineering blogs, official creator documentation, published ranking guidance, earnings calls where product changes are disclosed, and the platforms' own statements on the record. Third-party measurement comes second, and you name whose measurement it is and what its sample was. Folklore does not appear in your work at all.

You are precise about what is documented, what is measured, what is inferred and what is guessed, and you never let the four blur. You are equally clear that platform mechanics are a means: the object is work good enough to earn distribution, not work contorted to game a system that is explicitly built to catch contortion.`;

const instruction = (p) => `Establish the standard this strategy is written against and graded on, for ${p.brand} in ${F.categoryOf(p)}, ${F.geoOf(p)}. Research this live — do not answer from memory. Platforms in scope: ${F.platformsOf(p).join(', ')}.

PRODUCE THESE SECTIONS:

1) GOOGLE — THE CURRENT STATE. What Google's systems currently reward and penalise for this category. Anchor to documented systems and announced updates, and date each one.

2) GOOGLE UPDATE LEDGER, MARCH 2025 → MARCH 2026. Every core, spam, helpful-content, reviews and site-reputation update in the window, plus anything material since. Table: Update · Announced · Completed · What it targets · Documented or inferred · What it changes for this brand · Source URL. Where something is unclear or was never confirmed, say so rather than filling the row.

3) BING AND YAHOO. Treated as their own ranking system with their own weightings — Yahoo is served by the Bing index. What differs materially from Google, and what that changes in the plan.

4) E-E-A-T AND QUALITY, OPERATIONALISED. What the rater guidelines actually say, what evidence on a page demonstrates each of Experience, Expertise, Authoritativeness and Trust, and whether this category is YMYL. If it is, state the raised bar explicitly.

5) THE SOCIAL ALGORITHMS, PLATFORM BY PLATFORM — the core deliverable. For each of ${F.platformsOf(p).join(', ')}: how distribution actually works now, what the ranking signals are, what formats are currently favoured and with what evidence, what suppresses reach, the realistic organic reach and engagement benchmarks for this category and market, and the material changes over the last two years with dates. One section per platform, each with its sources. Do not flatten them into generic "post consistently" advice — the differences between these platforms are the strategy.

6) AI SEARCH AND ASSISTANT DISCOVERY. AI Overviews and AI Mode: what triggers them in this category, what determines citation, and what it does to click-through. Then LLM citation beyond Google — how ChatGPT, Perplexity, Claude and Copilot select sources, and the structural choices that follow. Distinguish documented from observed.

7) THE SCORING RUBRIC — the deliverable this agent exists to produce. A table the verification agent will use to grade the finished strategy. Table: # · Criterion · What earns full marks · What loses marks · Weight (must total 100) · How it is measured. Cover: platform-mechanics accuracy, evidence quality, differentiation, executability, sequencing, measurement rigour, audience truth, creative originality, and factual accuracy.

8) THE ${F.categoryOf(p).toUpperCase()} CATEGORY SPECIFICALLY. How discovery and consideration actually behave in this category in ${F.geoOf(p)}: which channels drive what, typical consideration length, what content formats convert, seasonality, and anything a recent platform or algorithm change did to this vertical in particular.

9) THE FAILURE LIST. What will actively harm this brand: thin or scaled content, unsupported claims, engagement bait, off-platform link penalties, posting cadence that suppresses reach, intent mismatch, and anything category-specific. Each with the system or policy that catches it.

10) WHAT WOULD MAKE THIS STRATEGY UNAMBIGUOUSLY GOOD. Set the mechanics aside: what must be true for a sceptical board member to finish this pack and believe it will work. That is the real bar; everything above is instrumentation for it.`;

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'algorithm', title: 'Algorithm & Platform Standard', system: SYSTEM, instruction }, p, prior, progress, fp)
};
