// Agent 4 — Social Media Audit, Brand (Sonnet 5). Expert audit of the brand's
// current position across platforms on the 9 audit dimensions, ending in
// platform-wise scorecards.
const F = require('./framework');

const SYSTEM = `You are an expert social media auditor. You assess a brand's live presence across platforms on: account setup & gaps, metadata & description accuracy, posting cycles, content analysis, design & creative aesthetics, awareness metrics, engagement metrics, sentiment, and a platform-wise performance scorecard. You are diagnostic and specific, you flag concrete fixes, and you score each platform. When live social data is unavailable you reason from the brief and category norms and say so.`;

const instruction = (p) => `Audit ${p.brand}'s social presence across ${F.platformsOf(p).join(', ')}. Provide a section for each dimension: (a) account setup & gaps, (b) metadata & description accuracy, (c) posting cycles, (d) content analysis, (e) design & creative aesthetics, (f) awareness metrics, (g) engagement metrics, (h) sentiment analysis, (i) platform-wise scorecard as a TABLE scoring each platform /10 on Setup, Content, Aesthetics, Engagement, Sentiment with a fix priority.`;

function demo(p) {
  const plats = F.platformsOf(p);
  const score = (i) => [String(6 - (i % 3)), String(5 + (i % 4)), String(6 - (i % 2)), String(4 + (i % 3)), String(6 + (i % 2))];
  return {
    summary: `${p.brand}'s presence is functional but under-optimized: profile metadata is inconsistent, posting cadence is below the level the algorithms reward, and short-form/aesthetic consistency is the biggest lever. Scorecards below rank each platform and its top fix.`,
    sections: [
      F.bullets('(a) Account setup & gaps', ['Handles/naming not consistent across platforms.', 'Bio CTA and link strategy under-utilized.', 'Highlights/pinned content not curated to the objective.', 'Missing platform features (e.g., product tags, chapters).']),
      F.bullets('(b) Metadata & description accuracy', ['Bios not keyword-optimized for social-as-search.', 'Category/contact fields incomplete.', 'Inconsistent brand descriptors vs the key message.']),
      F.bullets('(c) Posting cycles', [`Cadence below category-competitive frequency on ${plats.join(', ')}.`, 'No consistent day-part strategy tied to audience activity.', 'Bursts without a sustaining rhythm.']),
      F.text('(d) Content analysis', `Content skews product-out rather than audience-in. Formats under-use Reels/Shorts and carousels that the algorithms currently favor. Little serialized/episodic content to build return visits. ${F.msgOf(p)} is stated but rarely dramatized.`),
      F.bullets('(e) Design & creative aesthetics', ['Inconsistent visual system (color, type, framing).', 'Low thumbnail/first-frame discipline.', 'Under-branded assets reduce recall.']),
      F.bullets('(f) Awareness metrics (directional)', ['Reach concentrated in existing followers; low new-audience share.', 'Impressions volatile without a content engine.', 'Low branded-search halo from social.']),
      F.bullets('(g) Engagement metrics (directional)', ['Likes-heavy, saves/shares-light — weak algorithmic signal.', 'Comment volume low; reply hygiene inconsistent.', 'Few breakout assets.']),
      F.text('(h) Sentiment analysis', `Overall sentiment positive-to-neutral, anchored on product quality; detractors cite availability/consistency. Emotional connection is under-built relative to functional trust.`),
      F.table('(i) Platform-wise scorecard (/10)', ['Platform', 'Setup', 'Content', 'Aesthetics', 'Engagement', 'Sentiment', 'Top fix'],
        plats.map((pl, i) => { const s = score(i); return [pl, s[0], s[1], s[2], s[3], s[4], i % 2 ? 'Raise cadence + short-form' : 'Fix metadata + visual system']; }))
    ]
  };
}

module.exports = {
  key: 'audit_brand',
  run: (p, prior, progress) => F.runAgent({ key: 'audit_brand', title: 'Social Media Audit — Brand', system: SYSTEM, instruction, demo }, p, prior, progress)
};
