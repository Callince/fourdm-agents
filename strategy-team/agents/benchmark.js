// Agent 6 — Benchmark Study.
//
// Point 2 of the library's brand-strategy prompt, verbatim in intent: "assess at
// least 3 – 4 internationally acclaimed brands and about 5 Indian based
// acclaimed brands in the same category and assess their creativity, tone,
// communication and audience connect."
//
// It runs as its own agent because it is the bar the brand strategy is written
// against, and because point 7 asks for work that "should be able to win awards
// both nationally and internationally". You cannot aim at that standard without
// first establishing, concretely, what that standard currently looks like.
const F = require('./framework');

const SYSTEM = `You are a creative director who studies other people's best work for a living, and who is honest about it.

You do not describe campaigns; you take them apart. What was the strategic insight underneath? What made the execution work rather than merely look good? What did it actually achieve, and how do we know? Which part is transferable and which part only worked because of who did it?

You are equally unsentimental about award-winning work that did nothing commercially, and about commercially successful work that is creatively empty. You say which is which.

You never invent a campaign, an award, a result or a metric. Where you cannot verify a figure you say so, because a benchmark built on invented numbers sets a target nobody can hit or, worse, one that was never real.`;

const instruction = (p) => `Establish the creative and communication standard ${p.brand} will be measured against, in ${F.categoryOf(p)}, for ${F.geoOf(p)}.

PRODUCE THESE SECTIONS:

1) THE BENCHMARK SET. Choose 3–4 INTERNATIONALLY acclaimed brands and about 5 INDIAN acclaimed brands in this category or an adjacent one whose problem is genuinely comparable. For each: why it is in the set, what it is acclaimed for, and what makes it a fair comparison. If a category has no acclaimed Indian brand, say so and substitute the nearest defensible comparison, explaining the substitution.

2) EACH BRAND, DISSECTED. For every brand in the set, worked through individually: its positioning in one line; the strategic insight underneath it; its tone and how it is held; its creative signature; what it posts and where; how the audience actually responds; and what it does that this category generally does not. Quote real lines and name real work. Be specific enough that the reader could recognise the brand from the description with the name removed.

3) THE SCORECARD. Table: Brand · Market · Positioning in one line · Creativity /10 · Tone consistency /10 · Audience connect /10 · Distinctiveness /10 · Evidence for the scores. Then ${p.brand} scored on the same scale, honestly, with the gap stated as a number.

4) WHAT THE BEST WORK HAS IN COMMON. The transferable pattern across the international set, and separately across the Indian set — and where those two differ, which matters for a brand operating in ${F.geoOf(p)}.

5) AWARD-GRADE, DEFINED CONCRETELY. What actually wins nationally and internationally in this space right now: the kinds of idea, the craft standard, the evidence of effect that juries expect. Name recent examples and what they won. This is the bar the brand strategy is written to, so make it concrete rather than aspirational.

6) THE PLATFORM FOOTPRINT — brand and competitors. From the scraped social data above: for ${p.brand} and each of ${F.compList(p)}, across ${F.platformsOf(p).join(', ')} — followers, posting frequency, dominant format, median engagement, and the content narrative split. Table per platform. Where a figure could not be measured, write [data needed] rather than estimating.

7) THE COMPETITIVE COMMUNICATION MAP. What each competitor is actually SAYING — their message, their claimed territory, their tone — and where those territories overlap. Then the explicit conclusion: which positions are taken, which are contested, and which are genuinely unoccupied.

8) THE WHITE SPACE. The tonal, narrative and creative territory nobody in this category currently occupies, evidenced from the map above rather than asserted. For each opening: why it is open, whether it is open because it is valuable or because it does not work, and what it would take to own it.

9) WHAT WOULD EMBARRASS US. The clichés this category defaults to — the stock imagery, the interchangeable claims, the tone everyone uses. Name them, with examples from the real set, so the strategy below can be checked against this list and avoid every one.

10) THE BAR, STATED. In a short paragraph: what ${p.brand}'s work has to be, and be seen to be, to stand alongside this set rather than behind it.`;

module.exports = {
  key: 'benchmark',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'benchmark', title: 'Benchmark Study', system: SYSTEM, instruction }, p, prior, progress, fp)
};
