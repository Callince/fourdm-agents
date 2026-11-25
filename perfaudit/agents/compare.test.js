// Google vs Meta verdicts. `node agents/compare.test.js`
// ponytail: asserts only. Each case is a real shape seen on a client account.
const assert = require('assert');
const { comparePlatforms } = require('./metrics');

const snap = ({ clicks, outcomes = 0, cvr = 0, paidSocial, paidSocialKE = 0, organicSocial = 0, siteKE = 0 }) => ({
  paid: [{ platform: 'facebook', total: { link_clicks: clicks, outcome: outcomes, cvr } }],
  site: {
    total: { conversions: siteKE },
    channels: [
      { channel: 'Paid Social', sessions: paidSocial, conversions: paidSocialKE },
      { channel: 'Organic Social', sessions: organicSocial, conversions: 0 },
      { channel: 'Paid Search', sessions: 500, conversions: 3 }
    ]
  }
});
const visits = c => c.rows.find(r => r.key === 'visits');
const conv = c => c.rows.find(r => r.key === 'conversions');

// Wagg n Dine: clicks vanish from Paid Social and turn up as Organic Social.
let c = comparePlatforms(snap({ clicks: 12637, outcomes: 284, paidSocial: 39, organicSocial: 5782 }));
assert.strictEqual(visits(c).verdict, 'broken');
assert.match(visits(c).note, /without a paid utm_medium/, 'large organic social points at a missing paid medium');

// The real Wagg n Dine shape: tags present, audience name used as the medium.
const tagged = snap({ clicks: 12637, outcomes: 284, paidSocial: 39, organicSocial: 5782 });
tagged.site.source_medium = [
  { source_medium: 'ig / WnD-Traffic-Sec-Aud', channel: 'Organic Social', sessions: 3931 },
  { source_medium: 'fb / WnD-Traffic-Sec-Aud', channel: 'Organic Social', sessions: 1620 },
  { source_medium: 'instagram.com / referral', channel: 'Organic Social', sessions: 121 }
];
c = comparePlatforms(tagged);
assert.match(visits(c).note, /5,551 sessions from fb\/ig arrive tagged utm_medium "WnD-Traffic-Sec-Aud"/, 'names the misfiled medium and counts only ad-tagged sessions');
assert.match(visits(c).note, /The tags exist/, 'never claims the tags are missing when they are present');
assert.strictEqual(conv(c).verdict, 'unmeasured', 'zero site key events means GA4 cannot confirm anything');
assert.strictEqual(c.worst.key, 'visits');

// Broken, but NOT an organic-social problem: must not blame UTMs.
c = comparePlatforms(snap({ clicks: 10000, paidSocial: 100, organicSocial: 50 }));
assert.strictEqual(visits(c).verdict, 'broken');
assert.doesNotMatch(visits(c).note, /utm_medium/, 'no organic spike, so no UTM accusation');

// Komaki: GA4 counts more visits than Meta sent.
c = comparePlatforms(snap({ clicks: 357118, outcomes: 5076, paidSocial: 433300, paidSocialKE: 4097, siteKE: 9732 }));
assert.strictEqual(visits(c).verdict, 'over');
assert.match(visits(c).note, /1\.21×/, 'ratio shown to two decimals');
assert.strictEqual(conv(c).verdict, 'aligned', '81% confirmed is within the expected gap');

// The bands.
assert.strictEqual(visits(comparePlatforms(snap({ clicks: 1000, paidSocial: 500 }))).verdict, 'lossy');
assert.strictEqual(visits(comparePlatforms(snap({ clicks: 1000, paidSocial: 850 }))).verdict, 'aligned');
assert.strictEqual(visits(comparePlatforms(snap({ clicks: 1000, paidSocial: 1150 }))).verdict, 'aligned', '1.15 is the inclusive edge');
assert.strictEqual(visits(comparePlatforms(snap({ clicks: 0, paidSocial: 20 }))).verdict, 'none', 'no clicks: nothing to compare, never divide by zero');

// Only like with like: total sessions must never stand in for Paid Social.
c = comparePlatforms(snap({ clicks: 1000, paidSocial: 900 }));
assert.strictEqual(visits(c).google, 900);
assert.deepStrictEqual(c.google_only.map(x => x.channel), ['Paid Search'], 'Google-only traffic kept separate');

// Missing a platform: say which, never crash.
assert.strictEqual(comparePlatforms({ site: { channels: [] } }).available, false);
assert.match(comparePlatforms({ paid: [{ platform: 'facebook', total: {} }] }).reason, /GA4/);

// ---- the agents' headline never blends platforms into one platform's figures ----
// Wagg n Dine's agents were handed "impressions 11,00,021 · link clicks 54,027":
// Meta's 7,18,246 and 12,637 summed with Google Ads', and quoted as Meta's.
const { factsFor } = require('./facts');
const two = {
  window: { from: '2026-09-01', to: '2026-09-14', days: 14 },
  headline: { spend: 39848.02, impressions: 1100021, reach: 324251, clicks: 54027, leads: 287, cpm: 36.22, cpl: 138.84 },
  paid: [
    { platform: 'facebook', total: { spend: 23412.08, impressions: 718246, reach: 324251, link_clicks: 12637, link_ctr: 1.76, clicks: 13643, cpc: 1.85, cpm: 32.6, outcome: 284, cpl: 82.44 }, campaigns: [], stage_mix: [], targeting_mix: [] },
    { platform: 'google_ads', total: { spend: 16435.94, impressions: 381775, clicks: 41390, ctr: 10.84, cpc: 0.4, cpm: 43.05, outcome: 3, cpl: 5478.65 }, campaigns: [], stage_mix: [], targeting_mix: [] }
  ]
};
const hl = factsFor(two, 'strategy');
assert.match(hl, /Meta Ads: spend 23,412\.08 · impressions 7,18,246/, 'Meta gets its own line with its own impressions');
assert.match(hl, /Meta Ads:.*link clicks 12,637/, 'Meta link clicks are Meta\'s alone');
assert.doesNotMatch(hl, /link clicks 54,027/, 'combined clicks must never be called link clicks');
const combinedLine = hl.split('ALL PLATFORMS COMBINED')[1].split('\n')[1];
assert.doesNotMatch(combinedLine, /reach|link clicks|CTR|CPC/, 'the combined line holds only totals that add up');
assert.match(hl, /Google Ads:.*reach not reported/, 'Google Ads reach is stated as absent, not borrowed');
const one = factsFor({ ...two, paid: [two.paid[0]], headline: { ...two.headline, clicks: 12637 } }, 'strategy');
assert.match(one, /Meta Ads only/, 'a single platform keeps the simple headline');

// ---- the media funnel never crosses platforms --------------------------------
// It read reach 3,24,251 (Meta only) → clicks 54,027 (Meta + Google Ads) = 16.66%.
const { funnel } = require('./metrics');
const fun = funnel(two.paid, { total: { sessions: 32202, engaged_sessions: 7279, conversions: 0 }, paid_social_sessions: 39,
  channels: [{ channel: 'Paid Social', sessions: 39 }, { channel: 'Paid Search', sessions: 24678 }] });
const fMeta = fun.by_platform.find(x => x.platform === 'facebook');
const fGads = fun.by_platform.find(x => x.platform === 'google_ads');
assert.strictEqual(fMeta.TOFL_to_MOFL_pct, 3.9, 'Meta: its own link clicks over its own reach');
assert.strictEqual(fGads.TOFL, 381775, 'Google Ads has no reach, so its funnel starts at impressions');
assert.strictEqual(fGads.MOFL, 41390);
assert.strictEqual(fun.stages.media.MOFL, 12637, 'the primary funnel is Meta alone, never the sum');
assert.notStrictEqual(fun.stages.media.TOFL_to_MOFL_pct, 16.66, 'the cross-platform 16.66% is gone');
assert.ok(fMeta.stages.some(x => x.stage === 'Paid Social sessions (GA4)' && x.value === 39), 'Meta pairs with Paid Social');
assert.ok(fGads.stages.some(x => x.stage === 'Paid Search sessions (GA4)' && x.value === 24678), 'Google Ads pairs with Paid Search');

console.log('google vs meta: all checks passed');
