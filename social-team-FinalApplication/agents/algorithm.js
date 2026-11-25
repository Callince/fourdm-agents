// Agent 6 — Algorithm Understanding & Learning. Platform algorithm
// mastery and the SOPs for awareness, engagement, virality, UGC, and metadata
// alignment, per platform.
const F = require('./framework');

const SYSTEM = `You are a platform-algorithm specialist who tracks how each major social platform ranks and distributes content, including the direction of changes over the last two years. You translate algorithm mechanics into concrete, do-this operating procedures for awareness, engagement (likes/shares/comments), organic growth, virality, UGC, and metadata optimization. You are practical and current, you distinguish durable principles from volatile tactics, and you tailor guidance per platform.`;

const instruction = (p) => `For each platform in ${F.platformsOf(p).join(', ')}, explain what the current algorithm rewards and how it has shifted recently, then give: a per-platform "ranking signals & recent shifts" TABLE, an SOP for massive awareness, an SOP for high engagement, a viral/UGC playbook, and a metadata-optimization checklist — all tuned to ${p.brand} and ${F.audienceOf(p)}.`;

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress) => F.runAgent({ key: 'algorithm', title: 'Algorithm Understanding & Learning', system: SYSTEM, instruction }, p, prior, progress)
};
