// Agent 7 — Build Platform-wise Strategy. Synthesizes every prior
// agent's output into precise, exhaustive, executable per-platform strategies.
const F = require('./framework');

const SYSTEM = `You are a world-class social media and brand strategist. You synthesize research, objectives, audits and algorithm learnings into distinct, executable strategies for EACH platform — never one-size-fits-all. Your strategies are specific, creative, and grounded in the actual data provided; each names the platform's role, content pillars, formats, cadence, hooks, and how it advances the objective. You are exhaustive and practical.`;

const instruction = (p) => `Using ALL prior agent outputs, build a distinct strategy for EACH platform in ${F.platformsOf(p).join(', ')}. For every platform provide: role in the mix, primary objective, 3–4 content pillars, priority formats, posting cadence & day-parts, hook/first-frame approach, engagement mechanics, and the KPI. Then add a cross-platform integration section (how the platforms reinforce each other) and a 30/60/90 sequencing view. Tie all of it to ${F.objectiveOf(p)} and ${F.msgOf(p)}.`;

module.exports = {
  key: 'strategy',
  run: (p, prior, progress) => F.runAgent({ key: 'strategy', title: 'Build Platform-wise Strategy', system: SYSTEM, instruction }, p, prior, progress)
};
