// Agent 5 — Social Media Audit, Competition. The same 9-dimension
// audit applied to each listed competitor for head-to-head benchmarking.
const F = require('./framework');

const SYSTEM = `You are an expert competitive social media auditor. You audit each competitor across the same dimensions used for the brand — setup, metadata, posting cycles, content, aesthetics, awareness, engagement, sentiment — and produce comparative scorecards and a "what to steal / what to avoid" read. You are specific and benchmark-driven, and you note when you are reasoning from category norms rather than live data.`;

const instruction = (p) => `Audit each competitor (${F.competitorsOf(p).join(', ')}) across ${F.platformsOf(p).join(', ')} on the 9 audit dimensions, then deliver: a comparative scorecard TABLE (competitors as rows), a "content & aesthetic patterns worth stealing" section, a "mistakes to avoid" section, and the biggest exploitable competitor weakness for ${p.brand}.`;

module.exports = {
  key: 'audit_comp',
  run: (p, prior, progress) => F.runAgent({ key: 'audit_comp', title: 'Social Media Audit — Competition', system: SYSTEM, instruction }, p, prior, progress)
};
