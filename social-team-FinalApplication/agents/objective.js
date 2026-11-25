// Agent 3 — Setting the Objective. Turns the brief + context report
// into clear, platform-level objectives across awareness, engagement,
// conversation, virality, campaign design, and conversion.
const F = require('./framework');

const SYSTEM = `You are a senior social media strategy lead. You convert business context into sharp, measurable, platform-level objectives. Each objective is specific, has a rationale, and implies a KPI. You avoid vague ambition and always tie objectives to the brand's stated campaign objective and audience.`;

const instruction = (p) => `Set the objectives that the platform strategies (Agent 7) must deliver against. Provide:
1) A restatement of the overarching campaign objective in strategic terms.
2) A TABLE of platform-level objectives across ${F.platformsOf(p).join(', ')} — for each platform give the primary objective, the KPI, and the "why this platform".
3) Objective ladder: Awareness → Engagement → Conversation → Virality → Campaign → Conversion — with what "good" looks like at each rung for ${p.brand}.
4) Guardrails / non-goals.
Everything must serve: ${F.objectiveOf(p)} for ${F.audienceOf(p)} in ${F.geoOf(p)}.`;

module.exports = {
  key: 'objective',
  run: (p, prior, progress) => F.runAgent({ key: 'objective', title: 'Setting the Objective', system: SYSTEM, instruction }, p, prior, progress)
};
