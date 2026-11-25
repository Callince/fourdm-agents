// Agent 9 — Build Smaller Ideas (Fable 5). Small idea buckets supporting the big
// ideas: 15 small ideas per big idea, content buckets, a detailed 4-week
// calendar, creative references, hashtag strategy, and posting times.
const F = require('./framework');

const SYSTEM = `You are a creative specialist who turns big ideas into executable content. You generate clusters of small ideas (15 per big idea), organize them into content buckets, and build a designer- and executor-ready 4-week content calendar. You specify creative references per concept, a hashtag strategy per item (mixing trending, relevant and new tags), best posting times, and engagement hygiene. Everything is unique, human, award-worthy, on-message, and geography-aware.`;

const instruction = (p) => {
  const refs = p.creative_ref_count || 3;
  const tags = p.hashtag_count && String(p.hashtag_count).trim() ? p.hashtag_count : '8–12';
  return `From the big ideas, build the execution layer for ${p.brand}. Deliver: (1) 15 small ideas for the lead big idea (as a numbered list); (2) 4 content buckets that maximize Share of Voice (esp. on Instagram); (3) a detailed 4-WEEK content calendar TABLE (Week, Day, Platform, Bucket, Concept, Format, Hook, CTA); (4) ${refs} creative reference directions per concept; (5) a hashtag strategy of ${tags} tags per item mixing trending/relevant/new; (6) best posting times per platform; (7) engagement hygiene for organic virality. Align to ${F.geoOf(p)} and ${F.audienceOf(p)}.`;
};

function demo(p) {
  const refs = Number(p.creative_ref_count) || 3;
  const tags = p.hashtag_count && String(p.hashtag_count).trim() ? p.hashtag_count : '8–12';
  const plats = F.platformsOf(p);
  const primary = plats[0] || 'Instagram';
  const buckets = ['Proof & Truth', 'Useful/Education', 'Culture & Community', 'Product-in-Context'];
  const ideaSeeds = [
    'Origin-story micro-doc', 'Myth vs fact explainer', 'Day-in-the-life with the audience', 'Behind-the-craft reveal',
    'Before/after transformation', 'Rapid how-to / hack', 'User spotlight (UGC)', 'Founder POV hot-take',
    'This-or-that poll reel', 'Regional culture tie-in', 'Ask-me-anything reply reel', 'Trend-native remix',
    'Save-worthy checklist carousel', 'Community challenge kickoff', 'Celebration / gratitude moment'
  ];
  const smallIdeas = ideaSeeds.map((s, i) => `${i + 1}. ${s} — expresses ${F.msgOf(p)} for ${F.audienceOf(p)}.`);

  // Build a 4-week calendar: 3 posts/week cycling platforms/buckets/ideas.
  const days = ['Mon', 'Wed', 'Fri'];
  const rows = [];
  let idea = 0;
  for (let w = 1; w <= 4; w++) {
    for (let d = 0; d < days.length; d++) {
      const pl = plats[(w + d) % plats.length];
      const bucket = buckets[(w + d) % buckets.length];
      const seed = ideaSeeds[idea % ideaSeeds.length]; idea++;
      rows.push([`Week ${w}`, days[d], pl, bucket, seed, /reel|remix|doc|life|reveal|challenge/i.test(seed) ? 'Reel/Short' : 'Carousel', 'Pattern-interrupt in first 2s', 'Comment / Save / Share']);
    }
  }

  const timeFor = (pl) => {
    const k = pl.toLowerCase();
    if (k.includes('insta')) return 'Tue–Thu 12–1pm & 7–9pm';
    if (k.includes('you')) return 'Fri–Sun, early evening';
    if (k.includes('linked')) return 'Tue–Thu 8–10am';
    if (k.includes('tiktok')) return 'Daily 6–10pm';
    if (k.includes('face')) return 'Wed–Fri 1–4pm';
    return 'Weekdays, lunch & evening';
  };

  return {
    summary: `The execution layer for ${p.brand}: 15 small ideas for the lead big idea, 4 SoV-maximizing content buckets, and a ready-to-run 4-week calendar (${rows.length} posts) across ${plats.join(', ')} — each concept with ${refs} creative references, a ${tags}-tag hashtag mix, and posting times.`,
    sections: [
      F.bullets('15 small ideas (lead big idea cluster)', smallIdeas),
      F.table('Content buckets (maximize Share of Voice)', ['Bucket', 'Purpose', 'Primary platform'], [
        [buckets[0], `Dramatize ${F.msgOf(p)} with proof`, primary],
        [buckets[1], 'Save-worthy utility that earns follows', primary],
        [buckets[2], 'Community & culture for shares/conversation', plats[1] || primary],
        [buckets[3], 'Product in real context to drive intent', primary]
      ]),
      F.table('4-week content calendar', ['Week', 'Day', 'Platform', 'Bucket', 'Concept', 'Format', 'Hook', 'CTA'], rows),
      F.bullets(`Creative references (${refs} directions per concept)`, Array.from({ length: refs }, (_, i) => `Reference ${i + 1}: mood/format direction ${i + 1} — supply a benchmark asset for designers to match tone, framing and pace.`)),
      F.text('Hashtag strategy', `Per item, use ${tags} tags: ~40% high-relevance category tags, ~30% mid-tail/niche community tags, ~20% trending/topical tags, ~10% branded/new tags to seed ownership. Rotate to avoid staleness; keep branded tag consistent across every post.`),
      F.table('Best posting times', ['Platform', 'Window'], plats.map(pl => [pl, timeFor(pl)])),
      F.bullets('Engagement hygiene for organic virality', [
        'Reply to every comment within the first 60 minutes.',
        'Pin a comment that asks a follow-up question.',
        'Re-share best UGC to stories within 24 hours.',
        'One clear CTA per post; design each asset for saves/shares.'
      ])
    ]
  };
}

module.exports = {
  key: 'small_ideas',
  run: (p, prior, progress) => F.runAgent({ key: 'small_ideas', title: 'Build Smaller Ideas', system: SYSTEM, instruction, demo }, p, prior, progress)
};
