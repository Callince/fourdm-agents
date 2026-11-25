// Creator fee BENCHMARK. Real fees are negotiated and private, so this is a
// transparent, editable model — never presented as a quote:
//
//   fee per post = max(tier floor, expected views ÷ 1000 × platform CPM)
//                  × market index × engagement adjustment (× celebrity premium)
//
// expected views = the creator's MEASURED median views per post where the
// platform reports views, otherwise followers × the platform/tier reach rate.
// Every input is shown on the creator card and in the report appendix, and
// Settings → Rate card overrides any of it. A quote typed against a creator
// replaces the benchmark everywhere (optimiser included).
const db = require('../db');

const DEFAULT = {
  cpm_usd: { instagram: [8, 20], tiktok: [4, 12], youtube: [15, 35], facebook: [4, 10] },
  floor_usd: { emerging: [80, 600], nano: [50, 300], micro: [300, 2500], macro: [2500, 15000], celebrity: [15000, 150000] },
  celebrity_premium: [1.4, 2.6],
  // Share of followers who see a feed post, when the platform gives no views.
  reach_rate: { instagram: { emerging: 0.3, nano: 0.3, micro: 0.2, macro: 0.12, celebrity: 0.08 }, facebook: { emerging: 0.12, nano: 0.12, micro: 0.08, macro: 0.05, celebrity: 0.03 },
    tiktok: { emerging: 0.5, nano: 0.5, micro: 0.35, macro: 0.2, celebrity: 0.12 }, youtube: { emerging: 0.3, nano: 0.3, micro: 0.2, macro: 0.12, celebrity: 0.08 } },
  er_adjust: [0.7, 1.5],
  source: 'Benchmark ranges compiled from published 2024–2026 creator-pricing surveys (CPM per 1,000 views by platform; per-post floors by tier). Edit in Settings → Rate card.'
};

function card() {
  try { const o = JSON.parse(db.getSetting('rate_card') || '{}'); return { ...DEFAULT, ...o, cpm_usd: { ...DEFAULT.cpm_usd, ...(o.cpm_usd || {}) }, floor_usd: { ...DEFAULT.floor_usd, ...(o.floor_usd || {}) }, reach_rate: { ...DEFAULT.reach_rate, ...(o.reach_rate || {}) } }; }
  catch { return DEFAULT; }
}

// m: computed metrics; tier; marketIndex; benchER = population median ER for platform+tier.
function fee(c, tier, marketIndex, benchER, R = card()) {
  const p = c.platform;
  const reach = R.reach_rate[p] || R.reach_rate.instagram;
  const viewsMeasured = c.median_views != null && c.median_views > 0;
  const expViews = viewsMeasured ? c.median_views : Math.round((c.followers || 0) * (reach[tier] ?? 0.15));
  const cpm = R.cpm_usd[p] || [8, 20], floor = R.floor_usd[tier] || R.floor_usd.micro;
  const ratio = benchER && c.er != null ? c.er / benchER : 1;
  const adj = Math.max(R.er_adjust[0], Math.min(R.er_adjust[1], Math.sqrt(ratio || 1)));
  const prem = tier === 'celebrity' ? R.celebrity_premium : [1, 1];
  const mi = marketIndex || 1;
  const lo = Math.max(floor[0] * mi, expViews / 1000 * cpm[0] * mi * adj) * prem[0];
  const hi = Math.max(floor[1] * mi, expViews / 1000 * cpm[1] * mi * adj) * prem[1];
  const r = v => v >= 10000 ? Math.round(v / 500) * 500 : v >= 1000 ? Math.round(v / 50) * 50 : Math.round(v / 5) * 5;
  return { low: r(Math.min(lo, hi)), high: r(Math.max(lo, hi)), mid: r((lo + hi) / 2), expected_views: expViews, views_basis: viewsMeasured ? 'measured median views per post' : `followers × ${(reach[tier] ?? 0.15) * 100}% reach rate (${p}, ${tier})`,
    cpm_used: cpm, market_index: mi, er_adjustment: Math.round(adj * 100) / 100, basis: 'benchmark (not a quote)' };
}

module.exports = { DEFAULT, card, fee };
