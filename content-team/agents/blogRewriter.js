// Agent 10 — Blog Rewriter (rewrite to rank).
//
// Workflow: the 4DM library prompt "Blog rewriter (rewrite to rank)"
// (/prompts/content-blog-rewrite), reproduced point for point.
// Its form: the blog to rewrite (pasted or by URL), target keyword(s),
// word count (1500), number of rewrites.
//
// Two points differ from the new-blog prompt and both matter: the keyword work
// is to FILTER and readjust what is already in the copy rather than build a set
// from scratch, and there is no cluster-narrative deliverable.
const F = require('./framework');
const W = require('./writerCore');

const instruction = (p) => {
  const n = F.piecesOf(p);
  return `OBJECTIVE — rewrite the blog supplied below so that it scores the highest against Google's current standards under the latest algorithm, including every change from March 2025 to March 2026.

${W.inputs(p, [
  `Target keyword(s): ${F.keywordsOf(p)}`,
  `Narrative / topic: ${F.narrativeOf(p)}`,
  `Number of rewrites: ${n}`
])}

${F.sourceContentBlock(p)}

BEFORE YOU REWRITE — audit what you were given. Open your output with a section that states: what the existing piece does well and must keep, what is factually wrong or out of date in it (with the correction and its source), what it is missing against the SERP gap analysis, where its keyword deployment is wrong, and where it reads as machine-written. The rewrite then fixes exactly those things. A rewrite that discards the original's genuine strengths is not a rewrite; a rewrite that preserves its errors is worse.

THE REWRITE MUST BE A REWRITE. Every sentence is rewritten in our voice — this is not an edit pass over the original's phrasing, and it must not retain the original's sentence structures closely enough to register as derivative. It must be 100% original and pass any plagiarism check against the source.

${W.KNOWLEDGE}

${W.requirements(p, 'blog', {
  keywordPoint: `Filter every keyword currently in the content using Ahrefs, DataForSEO and Semrush. Add the further relevant keywords that match the target term and carry real search volume. READJUST the keyword density so the rewritten blog scores maximum under the current ranking systems without reading as stuffed — the density plan from the Keyword & Entity Map above is binding, and you must report both the original density and the density you landed on.`,
  extra: [`Give the UI/UX recommendations for the republished piece: layout, visual assets, table of contents, internal-link placement and mobile reading experience.`]
})}

${W.writeDirective(p, 'blog')}

${W.deliverables(p, 'blog', {
  schema: 'BlogPosting',
  extra: [`L2) BEFORE / AFTER — table: What changed · Why · The ranking or reader effect expected. Cover structure, facts corrected, keywords, E-E-A-T signals added, and voice.`,
          `L3) REPUBLISHING PLAN — whether to keep the URL (and why), the redirect decision if not, the updated-date handling, and how to signal a substantive update rather than a cosmetic one.`]
})}

${W.CLOSING(p)}`;
};

module.exports = {
  key: 'blog_rewriter',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'blog_rewriter', title: 'Blog Rewriter', system: W.SYSTEM, instruction }, p, prior, progress, fp)
};
