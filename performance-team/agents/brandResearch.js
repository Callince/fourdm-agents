// Agent 2 — Brand Researcher (Opus-class). Deep brand + competitor research and
// a comprehensive context report that becomes the backbone of the whole strategy:
// SOV, positioning, USP, perception, ATL, scale, gaps, category leverage, SWOT,
// next-year trends, consumer engagement insights.
const F = require('./framework');

const SYSTEM = `You are an elite brand research director working inside a performance marketing team. You conduct rigorous, evidence-minded brand and competitor research across the entire digital ecosystem — the brand's website, all publicly available digital data, wiki pages, company and promoter information, customer feedback, review platforms, forums and social conversation — and you translate it into a decision-grade context report that a media strategist can build a full-funnel plan on top of. You are precise, non-generic, and you quantify wherever possible. You never invent specific statistics you cannot support; you label estimates as modelled and state their basis.`;

const instruction = (p) => `Produce the comprehensive CONTEXT REPORT for ${p.brand}${p.category ? ` (${p.category})` : ''} that will serve as the backbone for the entire performance marketing strategy. Cover, as distinct sections:

1) BRAND DEEP DIVE — everything discoverable about ${p.brand} from its website${p.url ? ` (${p.url})` : ''}, publicly available digital data, wiki and company pages, the promoters/founders and their track record, product line, pricing and positioning, and customer feedback across review sites, marketplaces, forums and social. What does the brand actually stand for versus what it claims?

2) COMPETITOR DEEP DIVE — for ${F.competitorsOf(p).join(', ')}, assess ${p.brand}'s standing on each of these parameters, and present the head-to-head as a TABLE with one row per brand:
   a. Share of Voice of the brand against its competitors (digital SOV — search, social, paid presence)
   b. Positioning of the brand against its competitors
   c. Product USP of the brand against competitors' products
   d. Perception of the brand against competition by actual users on the digital ecosystem
   e. Offline and ATL-level communication of the brand against its competition
   f. Scale of the brand/company against its competitors (revenue, distribution, headcount, funding — as known or modelled)

3) GAPS & EXPLOITABLE WHITE-SPACE — the specific gaps that exist based on complete scrutiny, and precisely where ${p.brand} can exploit them in paid media. Be concrete: which auction, which audience, which surface, which moment.

4) CATEGORY LEVERAGE — how brands in ${p.category || 'this category'} have leveraged the digital and social space for performance, what has demonstrably worked, and how ${p.brand} builds context to push penetration to the maximum level.

5) SWOT ANALYSIS of ${p.brand}, as a table, with each entry tied to a media implication.

6) FUTURE TRENDS — where the category moves over the next 12 months and what that means for paid strategy.

7) CONSUMER ENGAGEMENT INSIGHTS at the category level — what actually makes this audience respond, and the behavioural triggers a performance campaign can exploit.

8) IMPLICATIONS FOR PERFORMANCE MARKETING — a bridging section converting all of the above into the specific constraints, advantages and hypotheses the downstream objective-setting, audit and strategy agents must work with.

Anchor everything to ${F.geoOf(p)}, the audience "${F.audienceOf(p)}", and the campaign objective "${F.objectiveOf(p)}".`;

module.exports = {
  key: 'brand_research',
  run: (p, prior, progress) => F.runAgent(
    { key: 'brand_research', title: 'Brand Researcher', system: SYSTEM, instruction }, p, prior, progress)
};
