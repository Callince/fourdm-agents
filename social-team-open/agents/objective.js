// Agent 3 — Setting the Objective (Sonnet 5). Turns the brief + context report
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

function demo(p) {
  const plats = F.platformsOf(p);
  const roleFor = (pl) => {
    const k = pl.toLowerCase();
    if (k.includes('insta')) return ['Awareness + Engagement', 'Reach, saves, share rate', 'Visual storytelling & Reels virality'];
    if (k.includes('you')) return ['Consideration', 'Watch time, subscribers', 'Depth, education, evergreen search'];
    if (k.includes('linked')) return ['Authority + Trust', 'Engagement rate, followers', 'B2B credibility & founder voice'];
    if (k.includes('tiktok')) return ['Virality + Discovery', 'Video views, completion', 'Trend-native reach with new audiences'];
    if (k.includes('face')) return ['Reach + Community', 'Reach, group activity', 'Broad reach & community depth'];
    if (k.includes('x') || k.includes('twitter')) return ['Conversation', 'Replies, reposts', 'Real-time culture & topical relevance'];
    return ['Awareness + Engagement', 'Reach, engagement rate', 'Platform-native storytelling'];
  };
  return {
    summary: `The campaign objective — ${F.objectiveOf(p)} — is laddered into platform-specific objectives across ${plats.join(', ')}, each with a KPI and a clear reason to exist, moving ${F.audienceOf(p)} from awareness through to conversation, virality and conversion.`,
    sections: [
      F.text('Overarching objective (strategic restatement)', `For ${p.brand}: ${F.objectiveOf(p)}. Strategically, win disproportionate share of attention and conversation among ${F.audienceOf(p)} in ${F.geoOf(p)} by dramatizing ${F.msgOf(p)}, then convert that attention into measurable action.`),
      F.table('Platform-level objectives', ['Platform', 'Primary objective', 'KPI', 'Why this platform'], plats.map(pl => { const r = roleFor(pl); return [pl, r[0], r[1], r[2]]; })),
      F.table('Objective ladder — what "good" looks like', ['Rung', `Target for ${p.brand}`], [
        ['Awareness', 'Consistent reach growth vs a defined baseline; +X% new-audience share'],
        ['Engagement', 'Above-category engagement rate; rising saves & shares'],
        ['Conversation', 'Meaningful comment volume & reply depth; branded prompts spread'],
        ['Virality', 'At least 1 breakout asset per month exceeding 5× median reach'],
        ['Campaign', 'Interlinked monthly narratives with measurable lift per burst'],
        ['Conversion', 'Qualified clicks / DMs / actions tied to social, tracked end-to-end']
      ]),
      F.bullets('Guardrails & non-goals', [
        'Not chasing vanity likes at the expense of saves/shares/conversation.',
        'No one-size-fits-all reposting — every asset is platform-native.',
        `Stay on ${F.msgOf(p)}; avoid diluting into unrelated trends.`,
        'Protect brand safety and reply hygiene as reach scales.'
      ])
    ]
  };
}

module.exports = {
  key: 'objective',
  run: (p, prior, progress) => F.runAgent({ key: 'objective', title: 'Setting the Objective', system: SYSTEM, instruction, demo }, p, prior, progress)
};
