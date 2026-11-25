// Agent 6 — Algorithm Understanding & Learning (Opus 5). Platform algorithm
// mastery and the SOPs for awareness, engagement, virality, UGC, and metadata
// alignment, per platform.
const F = require('./framework');

const SYSTEM = `You are a platform-algorithm specialist who tracks how each major social platform ranks and distributes content, including the direction of changes over the last two years. You translate algorithm mechanics into concrete, do-this operating procedures for awareness, engagement (likes/shares/comments), organic growth, virality, UGC, and metadata optimization. You are practical and current, you distinguish durable principles from volatile tactics, and you tailor guidance per platform.`;

const instruction = (p) => `For each platform in ${F.platformsOf(p).join(', ')}, explain what the current algorithm rewards and how it has shifted recently, then give: a per-platform "ranking signals & recent shifts" TABLE, an SOP for massive awareness, an SOP for high engagement, a viral/UGC playbook, and a metadata-optimization checklist — all tuned to ${p.brand} and ${F.audienceOf(p)}.`;

function demo(p) {
  const plats = F.platformsOf(p);
  const signal = (pl) => {
    const k = pl.toLowerCase();
    if (k.includes('insta')) return ['Reels reach, sends/shares, watch-through, saves', 'Sends per reach now a top signal; original > reposted; trial reels to non-followers'];
    if (k.includes('you')) return ['Watch time, CTR, session time, satisfaction', 'Shorts feed favors retention & loops; chapters + packaging drive CTR'];
    if (k.includes('tiktok')) return ['Completion rate, rewatch, shares', 'Relevance > follower count; strong hook in first 2s; niche signals'];
    if (k.includes('linked')) return ['Dwell time, meaningful comments, early velocity', 'Rewards expertise & native docs; suppresses outbound links early'];
    if (k.includes('face')) return ['Meaningful interactions, shares, group activity', 'Reels + original video prioritized; groups/community weighted'];
    if (k.includes('x') || k.includes('twitter')) return ['Replies, reposts, dwell, early engagement', 'Rewards timely conversation; media & threads extend dwell'];
    return ['Watch-through, saves, shares, early velocity', 'Original short-form video and genuine interaction favored'];
  };
  return {
    summary: `Across ${plats.join(', ')} the durable truth is the same: original short-form video, strong hooks, and shares/saves/comments (not likes) drive distribution — while each platform has its own recent tilt. The SOPs below convert that into a repeatable operating system for ${p.brand}.`,
    sections: [
      F.table('Ranking signals & recent shifts', ['Platform', 'What it rewards now', 'Recent shift to exploit'], plats.map(pl => { const s = signal(pl); return [pl, s[0], s[1]]; })),
      F.bullets('SOP — massive awareness', [
        'Lead every video with a 1–2s pattern-interrupt hook.',
        'Design for shares & sends (a reason to tag a friend).',
        'Post original short-form consistently; ride sounds/formats early.',
        'Seed with creators for new-audience reach; avoid off-platform links in-post.'
      ]),
      F.bullets('SOP — high engagement (likes/shares/comments)', [
        'Ask one specific question or prompt per post.',
        'Reply to every comment in the first 60 minutes to spike early velocity.',
        'Use saves-bait (useful, reference-worthy content).',
        'Build serialized formats so viewers return and comment across episodes.'
      ]),
      F.bullets('Viral & UGC playbook', [
        'Create a branded, easy-to-replicate format or prompt.',
        'Run a repeatable creator/UGC seeding motion with clear briefs.',
        'Amplify best UGC as spark/whitelisted content.',
        `Give the audience a reason and a ritual to make content about ${p.brand}.`
      ]),
      F.bullets('Metadata optimization checklist', [
        'Keyword-optimize bios and captions for social-as-search.',
        'First line of caption = hook; front-load the key term.',
        'Consistent handle, category, contact, and link strategy across platforms.',
        'Alt text, on-screen text, and captions for accessibility + ranking.'
      ])
    ]
  };
}

module.exports = {
  key: 'algorithm',
  run: (p, prior, progress) => F.runAgent({ key: 'algorithm', title: 'Algorithm Understanding & Learning', system: SYSTEM, instruction, demo }, p, prior, progress)
};
