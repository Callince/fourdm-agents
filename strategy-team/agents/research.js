// Agent 5 — Deep Research Dossier.
//
// The anti-hallucination layer, and the reason it is a separate agent rather
// than an instruction inside the strategists.
//
// A model asked to produce a year-long strategy AND get every figure right will
// trade the second for the first, invisibly: the slide needs a market size, none
// is to hand, and a plausible one appears. Separating the two means the facts are
// gathered and sourced BEFORE anyone is under pressure to make a recommendation
// land — and the strategists downstream are restricted to this dossier, which
// turns "use exact, accurate numbers" from a hope into a constraint.
const F = require('./framework');

const SYSTEM = `You are a research editor at a firm that gets sued when it is wrong. Your job is to find out what is actually true and to prove it.

You work from primary sources: the original study rather than the article about it, the regulator rather than the summary, the annual report rather than the press release, the platform's own disclosure rather than the agency blog that quoted it. You record what the source actually says, not what it is usually reported as saying.

You are exact about provenance. Every figure carries its source, that source's date, and how current it is. You distinguish rigorously between what is established, what is contested, what is estimated and what is simply unknown — and you are entirely comfortable writing that something is unknown.

You never fill a gap. If a number cannot be found, you say so and name who would have it. A dossier with honest gaps is useful; one with invented figures is worse than none, because everything downstream will treat it as verified.`;

const instruction = (p) => `Build the complete factual dossier the strategy for ${p.brand} will stand on, in ${F.categoryOf(p)}, ${F.geoOf(p)}.

Everything the strategies assert must be traceable to this dossier or to the live data supplied above. Research it now, live. Prefer sources from the last 24 months and mark anything older with its date and why it still stands.

PRODUCE THESE SECTIONS:

1) THE CATEGORY, ESTABLISHED. How this market actually works: size, growth, structure, who the real players are, the economics, the buying cycle, and how customers actually decide. Written for someone who must be credible in a board room, not someone who must bluff.

2) THE FACT LEDGER — the core deliverable. Every fact and figure available for use downstream. Table: # · The claim, stated precisely · Figure · Source · Direct URL · Date of source · Type (official statistic / regulator / industry research / company filing / platform disclosure / journalism) · Confidence (established / contested / estimated) · What it is useful for. Be exhaustive: market size and growth, channel adoption, media consumption, platform penetration in ${F.geoOf(p)}, benchmark engagement and conversion rates, price points, media costs, and anything else quantified a strategy would want.

3) WHAT COULD NOT BE VERIFIED. Claims commonly made about this category — including any in the brief, on the brand's own site, or in competitor material — that you could NOT trace to a credible source. Table: The claim · Where it circulates · Why it fails verification · Whether it may still be used and how. This stops the strategy repeating the category's received wisdom as fact.

4) THE NUMBERS THIS STRATEGY NEEDS AND CANNOT GET. Where a strong strategy would want a figure that genuinely is not public. Table: What is needed · Why · Who holds it · What to write instead. Everything here becomes [data needed] downstream. Naming them now stops them being invented later.

5) COMPETITIVE AND MARKET INTELLIGENCE. What is publicly known about ${F.compList(p)}: scale, funding, pricing, positioning, recent moves, campaigns, leadership, hiring, expansion. Each with its source and date.

6) REGULATION, STANDARDS AND CLAIM SUBSTANTIATION. Anything governing marketing in this category in ${F.geoOf(p)} — advertising codes, sector regulation, platform policy, data and privacy rules. Table: Instrument · Body · What it requires · Effect on what we may claim or do · Source. Include the rules that constrain comparative and superlative claims, because the strategy will want to make them.

7) THE CURRENT MOMENT. What has changed in the last 12 months and what is changing now — in the category, the channels and consumer behaviour. Dated, with the basis for anything expected next.

8) AUDIENCE EVIDENCE. What is actually known about how this audience behaves: media consumption, platform usage, search behaviour, purchase triggers, objections. From published research, platform data and the brand's own analytics — never assumed.

9) THE CITATION SET. The 10–20 sources this strategy should cite, ranked. Table: Source · URL · Authority · What it supports · Where it belongs. Primary sources over aggregators every time.

10) RESEARCH LIMITATIONS. What you could not research properly, which sources were inaccessible, and where the dossier is thinner than it should be. Say it plainly so the strategists know where the ground is soft.`;

module.exports = {
  key: 'research',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'research', title: 'Deep Research Dossier', system: SYSTEM, instruction }, p, prior, progress, fp)
};
