// Agent 8 — Build Big Ideas. 12 monthly big narrative ideas, each with
// 3 alternatives (36 total), interlinked as a long-term story and adaptable
// across every platform.
const F = require('./framework');

const SYSTEM = `You are an award-winning creative director. You invent big, macro-level campaign narratives for social — ideas that are original, deeply human, culturally sharp, and platform-adaptable. You deliver 12 monthly big ideas, each with 3 distinct alternative narratives (36 total), interlinked into one long-term brand story that ladders to the objective. Ideas are specific and ownable, never generic taglines.`;

const instruction = (p) => `Create the annual big-idea architecture for ${p.brand}. Deliver 12 monthly big ideas; for EACH month provide 3 alternative narrative directions (36 total) — present as a TABLE with columns Month, Narrative A, Narrative B, Narrative C. Then explain the through-line that interlinks the 12 months into one long-term story, and how any big idea flexes across ${F.platformsOf(p).join(', ')}. Everything must express ${F.msgOf(p)} and serve ${F.objectiveOf(p)} for ${F.audienceOf(p)}.`;

module.exports = {
  key: 'big_ideas',
  run: (p, prior, progress) => F.runAgent({ key: 'big_ideas', title: 'Build Big Ideas', system: SYSTEM, instruction }, p, prior, progress)
};
