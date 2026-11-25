// Agent 8 — Build Big Ideas (Fable 5). 12 monthly big narrative ideas, each with
// 3 alternatives (36 total), interlinked as a long-term story and adaptable
// across every platform.
const F = require('./framework');

const SYSTEM = `You are an award-winning creative director. You invent big, macro-level campaign narratives for social — ideas that are original, deeply human, culturally sharp, and platform-adaptable. You deliver 12 monthly big ideas, each with 3 distinct alternative narratives (36 total), interlinked into one long-term brand story that ladders to the objective. Ideas are specific and ownable, never generic taglines.`;

const instruction = (p) => `Create the annual big-idea architecture for ${p.brand}. Deliver 12 monthly big ideas; for EACH month provide 3 alternative narrative directions (36 total) — present as a TABLE with columns Month, Narrative A, Narrative B, Narrative C. Then explain the through-line that interlinks the 12 months into one long-term story, and how any big idea flexes across ${F.platformsOf(p).join(', ')}. Everything must express ${F.msgOf(p)} and serve ${F.objectiveOf(p)} for ${F.audienceOf(p)}.`;

function demo(p) {
  const months = ['Month 1', 'Month 2', 'Month 3', 'Month 4', 'Month 5', 'Month 6', 'Month 7', 'Month 8', 'Month 9', 'Month 10', 'Month 11', 'Month 12'];
  const themes = ['Origin & truth', 'Everyday ritual', 'Community heroes', 'Myth-busting', 'Behind the craft', 'Regional pride', 'The upgrade', 'Shared moments', 'Bold challenge', 'Gratitude', 'Future-forward', 'Celebration'];
  const b = p.brand;
  const rows = months.map((m, i) => {
    const t = themes[i];
    return [
      `${m} — ${t}`,
      `"${t}, ${b} way": documentary-style proof of ${F.msgOf(p)}.`,
      `"${t} unscripted": real ${F.audienceOf(p)} voices & UGC.`,
      `"${t}, remixed": a playful, trend-native creator take.`
    ];
  });
  return {
    summary: `A 12-month big-idea architecture for ${b} — 36 narrative directions (3 per month) — woven into one long-term story: from origin truth to celebration, each month advancing ${F.msgOf(p)} and building compounding salience for ${F.audienceOf(p)}.`,
    sections: [
      F.text('The long-term story (through-line)', `The year is one arc: ${b} earns belief by starting with truth (origin & craft), embedding into everyday ritual, elevating community, then challenging the category and celebrating the audience. Each month is a chapter that references the last, so the audience experiences a continuous story rather than disconnected campaigns — all expressing ${F.msgOf(p)}.`),
      F.table('12 months × 3 narratives (36 big ideas)', ['Month / Theme', 'Narrative A', 'Narrative B', 'Narrative C'], rows),
      F.bullets('How each big idea flexes across platforms', [
        'Instagram/TikTok: hero short-form film + Reels cut-downs.',
        'YouTube: long-form depth + Shorts trailer.',
        'LinkedIn: founder/craft POV version.',
        'Facebook/X: community + conversation extensions.',
        `All adaptable to ${F.geoOf(p)} with local cultural cues.`
      ]),
      F.text('Selection guidance', `For each month, choose the narrative (A/B/C) that best fits the moment's cultural context and the prior month's momentum. The 3 alternatives de-risk approval and keep the arc intact whichever is picked.`)
    ]
  };
}

module.exports = {
  key: 'big_ideas',
  run: (p, prior, progress) => F.runAgent({ key: 'big_ideas', title: 'Build Big Ideas', system: SYSTEM, instruction, demo }, p, prior, progress)
};
