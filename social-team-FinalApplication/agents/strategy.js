// Agent 7 — Build Platform-wise Strategy (Fable 5). Synthesizes every prior
// agent's output into precise, exhaustive, executable per-platform strategies.
const F = require('./framework');

const SYSTEM = `You are a world-class social media and brand strategist. You synthesize research, objectives, audits and algorithm learnings into distinct, executable strategies for EACH platform — never one-size-fits-all. Your strategies are specific, creative, and grounded in the actual data provided; each names the platform's role, content pillars, formats, cadence, hooks, and how it advances the objective. You are exhaustive and practical.`;

const instruction = (p) => `Using ALL prior agent outputs, build a distinct strategy for EACH platform in ${F.platformsOf(p).join(', ')}. For every platform provide: role in the mix, primary objective, 3–4 content pillars, priority formats, posting cadence & day-parts, hook/first-frame approach, engagement mechanics, and the KPI. Then add a cross-platform integration section (how the platforms reinforce each other) and a 30/60/90 sequencing view. Tie all of it to ${F.objectiveOf(p)} and ${F.msgOf(p)}.`;

function demo(p) {
  const plats = F.platformsOf(p);
  const strat = (pl) => {
    const k = pl.toLowerCase();
    if (k.includes('insta')) return ['Hero engagement engine', 'Reels + carousels', 'Daily (5–7/wk)', 'Story-first Reels, saves-bait carousels'];
    if (k.includes('you')) return ['Depth & search', 'Shorts + long-form', '2–3/wk', 'Packaging + chapters; evergreen how-to'];
    if (k.includes('linked')) return ['Authority & founder voice', 'Docs + native video', '3–4/wk', 'POV posts, expertise, native docs'];
    if (k.includes('tiktok')) return ['Discovery & virality', 'Trend-native short video', 'Daily', 'Hook-first, sound-led, niche'];
    if (k.includes('face')) return ['Reach & community', 'Reels + community', '4–5/wk', 'Shareable reach video + groups'];
    if (k.includes('x') || k.includes('twitter')) return ['Conversation & culture', 'Threads + media', 'Daily', 'Topical, timely, reply-driven'];
    return ['Awareness & engagement', 'Short-form video', '4–5/wk', 'Platform-native storytelling'];
  };
  const sections = [
    F.text('Strategic spine', `Every platform executes one idea — ${F.msgOf(p)} — in its native language, for ${F.audienceOf(p)} in ${F.geoOf(p)}, laddering toward ${F.objectiveOf(p)}. Platforms are not clones: each has a distinct role, pillars, and cadence below.`),
    F.table('Platform roles at a glance', ['Platform', 'Role', 'Priority formats', 'Cadence', 'Hook approach'], plats.map(pl => { const s = strat(pl); return [pl, s[0], s[1], s[2], s[3]]; }))
  ];
  for (const pl of plats) {
    const s = strat(pl);
    sections.push(F.bullets(`${pl} — strategy`, [
      `Role: ${s[0]}.`,
      `Content pillars: (1) ${F.msgOf(p)} proof, (2) audience-useful/education, (3) culture & community, (4) product-in-context.`,
      `Priority formats: ${s[1]}. Cadence: ${s[2]}, posted at audience day-parts.`,
      `Hooks: ${s[3]}; design for saves/shares/comments over likes.`,
      `Engagement mechanic: one prompt per post + reply in first 60 minutes.`,
      `KPI: platform objective from Agent 3, measured weekly.`
    ]));
  }
  sections.push(F.text('Cross-platform integration', `Big ideas originate as hero video (Instagram/TikTok/YouTube), are extended into depth (YouTube/LinkedIn), and sparked into conversation (X/Facebook). UGC and best-performing organic get amplified. Each platform hands audiences to the next via consistent narrative and CTAs.`));
  sections.push(F.table('30 / 60 / 90 sequencing', ['Phase', 'Focus'], [
    ['0–30 days', 'Fix setup/metadata, launch format franchises, establish cadence'],
    ['30–60 days', 'Scale winners, begin creator/UGC seeding, optimize by data'],
    ['60–90 days', 'Double down on breakout formats, integrate campaigns, push conversion']
  ]));
  return {
    summary: `A distinct, executable strategy per platform (${plats.join(', ')}) — each with its own role, pillars, formats, cadence and hooks — unified by ${F.msgOf(p)} and sequenced across 30/60/90 days toward ${F.objectiveOf(p)}.`,
    sections
  };
}

module.exports = {
  key: 'strategy',
  run: (p, prior, progress) => F.runAgent({ key: 'strategy', title: 'Build Platform-wise Strategy', system: SYSTEM, instruction, demo }, p, prior, progress)
};
