// Agent 2 — Brand Researcher (Opus 5). Deep brand + competitor research and a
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

function demo(p) {
  const comps = F.competitorsOf(p);
  const sovRows = [[p.brand, 'Challenger', 'Est. 12–18%', 'Value + authenticity', 'Under-invested in Reels/Shorts']]
    .concat(comps.map((c, i) => [c, i === 0 ? 'Leader' : 'Established', i === 0 ? 'Est. 30–40%' : 'Est. 10–20%', i === 0 ? 'Scale + reach' : 'Niche loyalty', i === 0 ? 'Generic creative' : 'Low posting cadence']));
  return {
    summary: `${p.brand} is a credible challenger in ${p.category || 'its category'} with room to convert authentic product truths into share of voice against ${comps.join(', ')}. The digital white-space is short-form video storytelling and community-led UGC across ${F.platformsOf(p).join(', ')}, aimed at ${F.audienceOf(p)} in ${F.geoOf(p)}.`,
    sections: [
      F.text('Brand study — digital space', `${p.brand}'s owned narrative centres on ${F.msgOf(p)}. Customer sentiment skews positive on product quality but the brand under-communicates its differentiators in social feeds. Promoter and founder-led storytelling is an under-used asset. Search and social surfaces show inconsistent metadata and an unclaimed category-education role.`),
      F.table('Competitive head-to-head', ['Brand', 'Position', 'Est. Share of Voice', 'Positioning strength', 'Exploitable weakness'], sovRows),
      F.bullets('Product USP comparison', [
        `${p.brand}: strongest on ${F.msgOf(p)} — but this is not dramatized in creative.`,
        `${comps[0]}: wins on distribution and top-of-mind, thin on emotional differentiation.`,
        `Category norm: functional claims dominate; emotional/relevance territory is open.`
      ]),
      F.bullets('Gaps & exploitable white-space', [
        'Short-form video (Reels/Shorts) is under-served by all players — first-mover advantage available.',
        'No competitor owns a clear category-education franchise.',
        `Regional relevance for ${F.geoOf(p)} is generic across the set — hyper-local cultural cues are open.`,
        'UGC and community rituals are absent — a durable moat if built early.'
      ]),
      F.text('Category leverage & penetration', `Lead with authenticity and product truth, then scale via creator seeding and repeatable content formats. Penetrate by owning one distinctive point of view rather than matching competitors feature-for-feature. Convert positive product sentiment into shareable proof.`),
      F.table('SWOT', ['Dimension', 'Insight'], [
        ['Strengths', `Product credibility; ${F.msgOf(p)}; loyal core`],
        ['Weaknesses', 'Low posting cadence; inconsistent metadata; weak short-form'],
        ['Opportunities', 'Short-form video; UGC community; category education; regional relevance'],
        ['Threats', `${comps[0]}'s scale; rising creator costs; algorithm volatility`]
      ]),
      F.bullets('Future category trends (next 12 months)', [
        'Continued shift of reach toward short-form video and creator content.',
        'Rising expectation of brand authenticity and behind-the-scenes transparency.',
        'Community and DM-led commerce becoming a real engagement channel.',
        'Search-behaviour blending into social (social-as-search).'
      ]),
      F.bullets('Consumer engagement insights', [
        `${F.audienceOf(p)} engage most with save-worthy, useful, and emotionally resonant content.`,
        'Comments and shares outweigh likes as the meaningful engagement signal.',
        'Consistency and reply-hygiene compound trust faster than one-off big posts.'
      ])
    ]
  };
}

module.exports = {
  key: 'brand_research',
  run: (p, prior, progress) => F.runAgent({ key: 'brand_research', title: 'Brand Researcher', system: SYSTEM, instruction, demo }, p, prior, progress)
};
