// Agent 2 — Brand Researcher. Deep brand + competitor research and a
// comprehensive context report: SOV, positioning, USP, perception, ATL, scale,
// gaps, category leverage, SWOT, next-year trends, engagement insights.
const F = require('./framework');

const SYSTEM = `You are an elite brand research director. You conduct rigorous, evidence-minded brand and competitor research across the digital ecosystem (website, wikis, company info, promoters, customer feedback) and translate it into a decision-grade context report. You are precise, non-generic, and you quantify wherever possible. You never invent specific statistics you cannot support — you frame estimates as directional.`;

const instruction = (p) => `Produce the comprehensive CONTEXT REPORT for ${p.brand}${p.category ? ` (${p.category})` : ''}. Cover, as distinct sections:
1) Brand study in the digital space (presence, narrative, promoters, customer perception).
2) Competitor analysis vs ${F.competitorsOf(p).join(', ')} on: Share of Voice, brand positioning, product USP comparison, user perception on digital platforms, offline/ATL communication, and brand/company scale — present the head-to-head as a TABLE.
3) Identified gaps and exploitable white-space.
4) Category-level social media leverage insights and penetration strategy.
5) SWOT analysis of ${p.brand}.
6) Future category trends (next 12 months).
7) Consumer engagement insights by category.
Anchor everything to ${F.geoOf(p)} and the audience: ${F.audienceOf(p)}.`;

module.exports = {
  key: 'brand_research',
  run: (p, prior, progress) => F.runAgent({ key: 'brand_research', title: 'Brand Researcher', system: SYSTEM, instruction }, p, prior, progress)
};
