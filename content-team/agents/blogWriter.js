// Agent 9 — Blog Writer (new, SEO-first).
//
// Workflow: the 4DM library prompt "Blog writer (new, SEO-first)"
// (/prompts/content-blog), reproduced point for point.
// Its form: narrative, primary keyword(s), word count (1200), number of outputs.
const F = require('./framework');
const W = require('./writerCore');

const instruction = (p) => {
  const n = F.piecesOf(p);
  return `OBJECTIVE — write ${n} brand-new SEO blog${n > 1 ? 's' : ''} for ${p.brand} (${F.urlOf(p)}), in such a way that ${n > 1 ? 'each one scores' : 'it scores'} the highest against Google's current standards under the latest algorithm, including every change from March 2025 to March 2026.

${W.inputs(p, [
  `Narrative / topic: ${F.narrativeOf(p)}`,
  `Primary keyword(s): ${F.keywordsOf(p)}`,
  `Number of content outputs: ${n}`
])}

${W.KNOWLEDGE}

${W.requirements(p, 'blog', {
  extra: [`Suggest the SECONDARY NARRATIVES that follow from this blog's narrative. These become cluster blogs of 700–900 words each. Do NOT write them — give the cluster narratives, each with its own working title, primary keyword, search volume and the link relationship back to this pillar.`]
})}

${W.writeDirective(p, 'blog')}

${W.deliverables(p, 'blog', { schema: 'BlogPosting', clusters: true })}

${W.CLOSING(p)}`;
};

module.exports = {
  key: 'blog_writer',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'blog_writer', title: 'Blog Writer', system: W.SYSTEM, instruction }, p, prior, progress, fp)
};
