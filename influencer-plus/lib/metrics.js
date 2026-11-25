// Every number about a creator, computed in code from their measured profile
// and recent posts. No model touches these.
//
//   engagement  platform convention: Instagram/Facebook per follower, TikTok and
//               YouTube per view (with per-follower alongside); medians, so one
//               viral post does not define a creator
//   reach       median views per post; view rate (views ÷ followers)
//   cadence     posts per 30 days, days since the last post
//   authenticity  anomaly flags against the run's OWN population median for the
//               same platform + tier (not a fixed rule of thumb)
//   sponsorship platform flags (TikTok isAd/isSponsored, YouTube paid product
//               placement, Instagram paid partnership) + disclosure words
//               (#ad, #sponsored, "paid partnership", "use code", …)
//   brands      accounts tagged / mentioned in sponsored posts, competitor and
//               own-brand mentions anywhere
//   geography   explicit country, post locations, bio place words, caption
//               language, the market query that found the creator
//   tier        follower bands + popularity, with the reason written out
const G = require('./geo');
const R = require('./regions');
const pricing = require('./pricing');
const db = require('../db');

const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const mean = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const r2 = x => x == null ? null : Math.round(x * 100) / 100;
const r4 = x => x == null ? null : Math.round(x * 10000) / 10000;
const DISCLOSE = /#(ad|ads|advert|sponsored|sponsor|paidpartnership|paidpromotion|partner|partnership|collab|gifted|brandpartner|werbung|anzeige|publicidad|publi|pub|sponsorise|إعلان)\b|paid partnership|in partnership with|sponsored by|thanks to .{2,40} for sponsoring|use (my )?code|promo code|discount code|affiliate link|ad\s?\|/i;
const SPONSOR_BY = /(?:sponsored by|in partnership with|partnered with|thanks to|brought to you by)\s+@?([A-Za-z0-9_.&' -]{2,40})/i;

function tierBands() {
  try { return { ...{ nano: 1000, micro: 10000, macro: 100000, celebrity: 1000000, emerging_max: 50000 }, ...JSON.parse(db.getSetting('tier_bands') || '{}') }; } catch { return { nano: 1000, micro: 10000, macro: 100000, celebrity: 1000000, emerging_max: 50000 }; }
}

function postsOf(c) {
  const seen = new Set();
  const all = [...(c.posts || []), ...(c.seedPosts || [])].filter(p => p && (p.id || p.url) && !seen.has(p.id || p.url) && seen.add(p.id || p.url));
  return all.filter(p => !p.pinned).sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || ''))).slice(0, 15);
}

function compute(c, brief) {
  const P = postsOf(c);
  const F = c.followers || 0;
  const per = p => (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0);
  const viewed = P.filter(p => p.views != null && p.views > 0);
  const er_follow = F ? median(P.filter(p => p.likes != null || p.comments != null).map(p => per(p) / F)) : null;
  const er_view = median(viewed.map(p => per(p) / p.views));
  const median_views = viewed.length >= 2 ? Math.round(median(viewed.map(p => p.views))) : null;
  const er = c.platform === 'tiktok' || c.platform === 'youtube' ? (er_view ?? er_follow) : er_follow;
  const times = P.map(p => p.timestamp && Date.parse(p.timestamp)).filter(Boolean).sort((a, b) => b - a);
  const span = times.length >= 2 ? (times[0] - times[times.length - 1]) / 864e5 : null;
  const posts_30d = span && span > 0 ? r2((times.length - 1) / span * 30) : null;
  const last_post_days = times.length ? Math.round((Date.now() - times[0]) / 864e5) : null;
  // momentum: recent 4 posts vs the older ones (views where measured, else engagement)
  // One unit for every post: views when most posts report them, else engagements.
  const useViews = viewed.length >= Math.max(6, P.length * 0.7);
  const S = useViews ? viewed : P.filter(p => p.likes != null || p.comments != null);
  const sig = p => useViews ? p.views : per(p);
  const recent = median(S.slice(0, 4).map(sig)), older = S.length >= 7 ? median(S.slice(4).map(sig)) : null;
  const momentum = recent != null && older ? r2(recent / older) : null;
  const cv = (() => { const v = S.map(sig).filter(x => x != null); const m = mean(v); if (!m || v.length < 3) return null; const sd = Math.sqrt(mean(v.map(x => (x - m) ** 2))); return r2(sd / m); })();
  const likes_med = median(P.map(p => p.likes)), comm_med = median(P.map(p => p.comments));
  const comment_like = likes_med ? r4(comm_med / likes_med) : null;

  // sponsorship + brands
  const comp = (brief.competitors || []).map(x => ({ name: x.name, keys: [x.name, x.handle].filter(Boolean).map(s => String(s).toLowerCase().replace(/^@/, '')) }));
  const brandKeys = [brief.brand, brief.brand_handle].filter(Boolean).map(s => String(s).toLowerCase().replace(/^@/, ''));
  const textOf = p => `${p.caption || ''} ${(p.hashtags || []).map(h => '#' + h).join(' ')} ${(p.mentions || []).map(m => '@' + m).join(' ')} ${(p.tagged || []).map(m => '@' + m).join(' ')}`.toLowerCase();
  const has = (t, k) => { const kk = k.replace(/[^\p{L}\p{N}]+/gu, ''); return kk.length >= 3 && (t.includes('@' + k) || t.includes('#' + kk) || new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'iu').test(t)); };
  const sponsored = [], brandsTagged = {};
  const compHits = {}, brandHits = [];
  for (const p of P) {
    const t = textOf(p);
    const flagged = p.sponsored === true || DISCLOSE.test(p.caption || '') || (p.hashtags || []).some(h => /^(ad|ads|sponsored|paidpartnership|gifted|collab|partner)$/.test(h)) || (p.sponsors || []).length > 0;
    if (flagged) {
      const names = [...(p.sponsors || []), ...(p.tagged || []), ...(p.mentions || [])].filter(Boolean);
      const by = (p.caption || '').match(SPONSOR_BY);
      if (by) names.push(by[1].trim().toLowerCase());
      sponsored.push({ url: p.url, timestamp: p.timestamp, via: p.sponsored === true ? 'platform flag' : 'disclosure words', names: [...new Set(names)].slice(0, 6) });
      for (const nm of new Set(names)) brandsTagged[nm] = (brandsTagged[nm] || 0) + 1;
    }
    for (const x of comp) if (x.keys.some(k => has(t, k))) (compHits[x.name] = compHits[x.name] || []).push({ url: p.url, sponsored: flagged });
    if (brandKeys.some(k => has(t, k))) brandHits.push({ url: p.url, sponsored: flagged });
  }

  // Geography: decided in the locate stage (lib/locator.js) from every signal; computed here only when missing.
  const geo = c.loc || require('./locate').locate(c, brief);
  const bio = String(c.bio || '').toLowerCase() + ' ' + String(c.address || '').toLowerCase();

  // category relevance (words of the category + campaign themes in bio/captions/hashtags)
  const themes = [brief.category, ...((brief.ctx || {}).themes || [])].filter(Boolean).flatMap(t => String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(w => w.length >= 4);
  const stem = w => w.replace(/(ing|ers|er|es|s)$/, '');
  const tset = [...new Set(themes.map(stem))];
  const postRel = P.filter(p => tset.some(w => textOf(p).includes(w))).length;
  const relevance = P.length ? r2((postRel / P.length) * 0.75 + (tset.some(w => bio.includes(w) || String(c.category || '').toLowerCase().includes(w)) ? 0.25 : 0)) : 0;

  return { posts_used: P.length, er: r4(er), er_followers: r4(er_follow), er_views: r4(er_view), median_views, view_rate: median_views && F ? r2(median_views / F) : null,
    median_likes: likes_med != null ? Math.round(likes_med) : null, median_comments: comm_med != null ? Math.round(comm_med) : null, comment_like, posts_30d, last_post_days, momentum, consistency_cv: cv,
    sponsored_posts: sponsored.length, sponsored_share: P.length ? r2(sponsored.length / P.length) : null, sponsored, brands_tagged: Object.entries(brandsTagged).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => ({ name: k, posts: v })),
    competitor_mentions: Object.entries(compHits).map(([k, v]) => ({ competitor: k, posts: v.length, sponsored: v.filter(x => x.sponsored).length, urls: v.map(x => x.url).slice(0, 4) })),
    brand_mentions: brandHits.length, geo, relevance, follower_following: c.following ? r2((c.followers || 0) / c.following) : null };
}

/* Population benchmarks: median ER per platform + tier FROM THIS RUN's measured
   creators (≥ 12 of them), falling back to the whole platform. */
function benchmarks(rows) {
  const out = {};
  for (const p of ['instagram', 'tiktok', 'youtube', 'facebook']) {
    const rs = rows.filter(r => r.platform === p && r.m.er != null);
    out[p] = { all: median(rs.map(r => r.m.er)), n: rs.length, views: median(rs.map(r => r.m.median_views)), followers: median(rs.map(r => r.followers)) };
    for (const t of ['emerging', 'nano', 'micro', 'macro', 'celebrity']) { const s = rs.filter(r => r.band === t); out[p][t] = s.length >= 12 ? median(s.map(r => r.m.er)) : out[p].all; }
  }
  return out;
}

function band(f, B) { return f >= B.celebrity ? 'celebrity' : f >= B.macro ? 'macro' : f >= B.micro ? 'micro' : f >= B.nano ? 'nano' : 'below'; }

// Percentile of v among the platform's population (0–100).
function pct(arr, v) { if (v == null || !arr.length) return null; let k = 0; for (const x of arr) if (x <= v) k++; return Math.round(100 * k / arr.length); }



module.exports = { compute, classify: classifyAll, benchmarks, median, tierBands, postsOf };

/* Classify every measured creator: tier with the reason written out, popularity,
   authenticity flags against this run's own population, fee benchmark. */
function classifyAll(profiles, brief) {
  const B = tierBands();
  const rows = profiles.map(c => { const m = compute(c, brief); return { c, m, followers: c.followers || 0, platform: c.platform, band: band(c.followers || 0, B) }; });
  const bench = benchmarks(rows);
  const pop = {};
  for (const p of ['instagram', 'tiktok', 'youtube', 'facebook']) { const rs = rows.filter(r => r.platform === p); pop[p] = { f: rs.map(r => r.followers).sort((a, b) => a - b), v: rs.map(r => r.m.median_views).filter(x => x != null).sort((a, b) => a - b), e: rs.map(r => r.m.er).filter(x => x != null).sort((a, b) => a - b) }; }
  const markets = (brief.geos || []).map(G.market).filter(Boolean);
  const out = rows.map(({ c, m, band: b }) => {
    const P = pop[c.platform];
    const pf = pct(P.f, c.followers), pv = pct(P.v, m.median_views), pe = pct(P.e, m.er);
    const popularity = Math.min(100, Math.round((pf ?? 0) * 0.45 + (pv ?? pf ?? 0) * 0.35 + (pe ?? 50) * 0.2 + (c.verified ? 8 : 0)));
    const be = (bench[c.platform] || {})[b === 'below' ? 'nano' : b] || (bench[c.platform] || {}).all;
    const flags = [];
    if (m.er != null && be && m.er < be * 0.25 && (c.followers || 0) > 5000) flags.push(`engagement ${(m.er * 100).toFixed(2)}% is under a quarter of the ${c.platform} ${b} median (${(be * 100).toFixed(2)}%)`);
    if (m.er != null && be && m.er > be * 6) flags.push(`engagement ${(m.er * 100).toFixed(1)}% is over 6× the ${b} median — check for engagement pods or giveaways`);
    if (m.comment_like != null && m.comment_like > 0.25 && (m.median_comments || 0) > 20) flags.push(`comments are ${Math.round(m.comment_like * 100)}% of likes (unusually high — giveaway or comment pods)`);
    if (m.follower_following != null && c.platform === 'instagram' && m.follower_following < 1.2 && (c.followers || 0) > 3000) flags.push(`follows almost as many accounts as follow it (ratio ${m.follower_following})`);
    if (m.view_rate != null && c.platform === 'tiktok' && m.view_rate < 0.02 && (c.followers || 0) > 20000) flags.push(`median views are ${Math.round(m.view_rate * 100)}% of followers — the audience no longer sees the videos`);
    if (m.last_post_days != null && m.last_post_days > 60) flags.push(`no post in ${m.last_post_days} days`);
    const authenticity = Math.max(0, 100 - flags.length * 18 - (m.posts_used < 4 ? 15 : 0));
    let tier = b, reason;
    const f = (c.followers || 0).toLocaleString('en-US');
    if (b === 'celebrity' && popularity < 60 && !c.verified) { tier = 'macro'; reason = `${f} followers, but recent reach is below celebrity level (popularity ${popularity}/100, median views ${m.median_views ?? 'n/a'}) — classed Macro`; }
    else if (b === 'macro' && c.verified && popularity >= 92 && (c.followers || 0) >= B.celebrity * 0.5) { tier = 'celebrity'; reason = `verified, ${f} followers and in the top ${100 - popularity + 1}% of ${c.platform} reach found for this brief — classed Celebrity`; }
    else if ((b === 'nano' || b === 'micro' || b === 'below') && (c.followers || 0) <= B.emerging_max && (c.followers || 0) >= 300 && ((m.momentum != null && m.momentum >= 1.8 && m.posts_used >= 6) || (m.view_rate != null && m.view_rate >= 1.5 && (m.median_views || 0) >= 5000) || (m.er != null && be && m.er >= be * 2.2 && (m.posts_30d || 0) >= 3 && flags.length === 0))) {
      tier = 'emerging'; reason = `${f} followers with rising reach: ${[m.momentum >= 1.8 ? `recent posts ${m.momentum}× the older ones` : null, m.view_rate >= 1.5 ? `views ${m.view_rate}× followers` : null, m.er && be && m.er >= be * 2.2 ? `engagement ${(m.er / be).toFixed(1)}× the ${b} median` : null].filter(Boolean).join(', ')} — classed Small & Emerging`;
    } else if (b === 'below') { tier = 'below'; reason = `${f} followers — below the ${B.nano.toLocaleString('en-US')}-follower floor`; }
    else reason = `${f} followers (${b} band: ${b === 'nano' ? '1k–10k' : b === 'micro' ? '10k–100k' : b === 'macro' ? '100k–1M' : '1M+'}) · popularity ${popularity}/100${m.median_views ? ` · median ${m.median_views.toLocaleString('en-US')} views/post` : ''}`;
    const mkt = G.market(m.geo.market) || markets[0] || null;
    const fee = tier === 'below' ? null : pricing.fee({ ...c, ...m }, tier, mkt ? mkt.cost : 1, (bench[c.platform] || {})[tier] || be);
    const { seedPosts, ...rest } = c;
    return { ...rest, posts: postsOf(c), metrics: m, er: m.er, median_views: m.median_views, posts_30d: m.posts_30d, tier, band: b, tier_reason: reason, popularity, authenticity, auth_flags: flags,
      reach_score: Math.round(m.median_views || (fee && fee.expected_views) || 0), fee, geo: m.geo, relevance: m.relevance, bench_er: be };
  });
  return { rows: out, bench, bands: B };
}
