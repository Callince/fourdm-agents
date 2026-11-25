// Agent 11 — Cluster Blogs (topic SOV).
//
// Workflow: the 4DM library prompt "Cluster blogs (topic SOV)"
// (/prompts/content-cluster), reproduced point for point.
// Its form: main narrative, primary keyword(s), secondary keywords,
// word count per blog (800), number of blogs (5).
//
// Differs from the blog prompt in three ways the library is explicit about:
// each cluster narrative must align to the MAIN blog and link back to it,
// 4–5 FAQs rather than 8–10, and the whole set is planned as a set.
const F = require('./framework');
const W = require('./writerCore');

const instruction = (p) => {
  const n = F.piecesOf(p);
  return `OBJECTIVE — write the full set of ${n} cluster blogs around one main narrative, so that the set takes Share of Search for the topic and each individual blog scores the highest against Google's current standards under the latest algorithm, including every change from March 2025 to March 2026.

${W.inputs(p, [
  `Main narrative / topic: ${F.narrativeOf(p)}`,
  `Primary keyword(s): ${F.keywordsOf(p)}`,
  `Secondary keywords: ${F.secondaryOf(p)}`,
  `Number of blogs required: ${n}`
])}

PLAN THE SET BEFORE WRITING ANY OF IT. Open with a CLUSTER ARCHITECTURE section: the pillar this set supports, each blog's distinct narrative and primary keyword with its real search volume, what each one covers that the others do not, the internal link relationships in both directions (spoke → pillar and spoke → spoke), and the proof that no two blogs in the set cannibalise each other. Table: # · Working title · Narrative · Primary keyword · Volume · Difficulty · Intent · Links to · Linked from.

Then write all ${n} blogs in full, at ${F.wordTarget(p).toLocaleString()} words each. Every one of them is a finished, publishable piece — not an outline, not a summary, and not a shorter version because there are several of them. ${n} × ${F.wordTarget(p).toLocaleString()} words is the deliverable.

${W.KNOWLEDGE}

${W.requirements(p, 'blog', {
  faqs: '4 – 5',
  extra: [`Every cluster blog's narrative must align with the main blog and draw a product reference on the website, with that product no more than 2 clicks from the transactional page.`,
          `The set must collectively cover the topic so completely that a reader has no remaining question and a competitor has no remaining gap. State what the set covers that the current SERP does not.`]
})}

${W.writeDirective(p, 'blog')}

${W.deliverables(p, 'cluster blog', { schema: 'BlogPosting' })}

Then, once per set: the CLUSTER INTERNAL LINK MAP (table: From · To · Anchor text · Why), and the PUBLISHING ORDER with the reasoning for it.

${W.CLOSING(p)}`;
};

module.exports = {
  key: 'cluster_writer',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'cluster_writer', title: 'Cluster Blogs', system: W.SYSTEM, instruction }, p, prior, progress, fp)
};
