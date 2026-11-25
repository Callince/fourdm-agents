// Apify connector: public posts from Instagram, Facebook and Reddit, collected by
// Apify actors on Apify's infrastructure. This is third-party collection, outside
// our own compliance gate, so it is opt-in per platform in Settings, runs only
// with the owner's Apify token, is capped per run (maxTotalChargeUsd) and per
// month, and keeps only what the app needs: minimised text, and authors
// anonymised unless their reach marks them as public figures.
import { createHash } from 'node:crypto';
import { q, getSetting, setSetting, now } from './db.js';
import { cred } from './llm.js';
import { stripTags, detectLang } from './text.js';
import { storyMatcher } from './pulse.js';
import { charge, costScope, storyCost } from './ledger.js';
import { depthOf, DEPTHS, SC_EXTRA } from './depth.js';

// Actors and their published per-result prices (Apify Store, checked 2026-11-07).
export const APIFY_PLATFORMS = {
  instagram: { name: 'Instagram', actor: 'apify/instagram-hashtag-scraper', perResult: 0.0023, start: 0, note: 'Public posts by keyword and hashtag. No Stories, no private accounts.' },
  facebook: { name: 'Facebook', actor: 'scraper_one/facebook-posts-search', perResult: 0.004, start: 0, note: 'Public posts from keyword search. Reach is limited without a login; no groups or private profiles.' },
  reddit: { name: 'Reddit', actor: 'harshmaur/reddit-scraper', perResult: 0.0018, start: 0.02, note: 'Posts and comments from Reddit search. Used when the official Reddit API has no keys.' },
  google: { name: 'Google', actor: 'apify/google-search-scraper', perResult: 0.0025, start: 0, perPage: true, note: 'Google web results for the story (India, story window), 10 a page. Forums, blogs and Q&A pages count as conversation; news and other sites count toward volume only.' },
  quora: { name: 'Quora', actor: 'fatihtahta/quora-scraper', perResult: 0.00099, start: 0, note: 'Public Quora questions, answers and posts from Quora search. No private Spaces.' },
  // Comments under the most-discussed on-story posts (run as part of Facebook and Instagram).
  facebook_comments: { name: 'Facebook comments', actor: 'apify/facebook-comments-scraper', perResult: 0.002, start: 0.001, sub: 'facebook', note: '' },
  instagram_comments: { name: 'Instagram comments', actor: 'apify/instagram-comment-scraper', perResult: 0.0023, start: 0, sub: 'instagram', note: '' },
  // Paid media, for scorecards (checked 2026-11-08).
  meta_ads: { name: 'Meta Ad Library', actor: 'automation-lab/facebook-ads-library', perResult: 0.0005, start: 0.005, note: 'Ads on Facebook, Instagram, Messenger and Audience Network that name the subject, from Meta\'s public Ad Library (India). Used by scorecards.' },
  google_ads: { name: 'Google Ads Transparency', actor: 'scrapesage/google-ads-transparency-scraper', perResult: 0.002, start: 0, note: 'Search, YouTube, Shopping and Display ads by the subject\'s advertisers, from Google\'s Ads Transparency Center (India, last 12 months). Used by scorecards at Extended depth and deeper.' },
  // Marketplace reviews for connected listings (lib/owned.js; checked 2026-11-08). Run only for listings the user adds.
  amazon_reviews: { name: 'Amazon reviews', actor: 'axesso_data/amazon-reviews-scraper', perResult: 0.0009, start: 0, group: 'reviews', note: 'Reviews of the Amazon India products you list (ASINs or links). Third-party collection; Amazon\'s terms forbid scraping.' },
  flipkart_reviews: { name: 'Flipkart reviews', actor: 'shahidirfan/flipkart-reviews-scraper', perResult: 0.002, start: 0.0005, group: 'reviews', note: 'Reviews of the Flipkart products you list. Third-party collection through residential proxies; Flipkart\'s terms forbid scraping.' },
  // A brand's dealers and showrooms on Google Maps, with star ratings (lib/dealers.js; checked 2026-11-09). Run only on request.
  play_reviews: { name: 'Google Play reviews', actor: 'neatrat/google-play-store-reviews-scraper', perResult: 0.00013, start: 0, group: 'reviews', note: 'Public reviews of the subject\'s own Android app, for news, media and app-led brands: talk addressed to the subject itself. The app is found through Play\'s own search and must carry the subject\'s name.' },
  maps: { name: 'Google Maps dealers', actor: 'compass/crawler-google-places', perResult: 0.004, start: 0.0001, group: 'dealers', note: 'A brand\'s showrooms and service centres on Google Maps, with their ratings; run from a scorecard on request, kept for 30 days.' },
  nykaa_reviews: { name: 'Nykaa reviews', actor: 'automation_craft/nykaa-scraper', perResult: 0.00243, start: 0.006, group: 'reviews', note: 'Verified reviews of the Nykaa products you list. Third-party collection; Nykaa\'s terms forbid scraping.' },
};
const DEFAULTS = { enabled: { instagram: false, facebook: false, reddit: false, google: true, quora: true, meta_ads: true, google_ads: true, play_reviews: true }, perStory: 150, monthlyCap: 10, accuracyRounds: 1 };
export function apifyConfig() {
  const c = getSetting('apify_config', null) || {};
  // 60 posts a run was the old default; balanced collection needs more per platform.
  if (c.perStory === 60 && !c.perStoryChosen) { c.perStory = DEFAULTS.perStory; setSetting('apify_config', c); }
  return { ...DEFAULTS, ...c, enabled: { ...DEFAULTS.enabled, ...(c.enabled || {}) } };
}
export function setApifyConfig(b) {
  const c = apifyConfig();
  if (b.enabled) for (const k of Object.keys(APIFY_PLATFORMS)) if (k in b.enabled) c.enabled[k] = !!b.enabled[k];
  if (b.perStory != null) { c.perStory = Math.max(10, Math.min(5000, +b.perStory || DEFAULTS.perStory)); c.perStoryChosen = true; }
  // A blank or zero cap means no monthly cap.
  if ('monthlyCap' in b) c.monthlyCap = b.monthlyCap === null || b.monthlyCap === '' || +b.monthlyCap <= 0 ? null : Math.min(100000, +b.monthlyCap);
  if (b.accuracyRounds != null) c.accuracyRounds = Math.max(0, Math.min(24, Math.round(+b.accuracyRounds || 0)));
  setSetting('apify_config', c); return c;
}
const month = () => new Date().toISOString().slice(0, 7);
export const apifySpend = () => getSetting('apify_spend:' + month(), 0);
export const apifyRuns = () => getSetting('apify_runs', []);
export const apifyReady = (platform) => !!cred('apify_token') && apifyConfig().enabled[platform];

const anon = (s) => 'user:' + createHash('sha256').update(String(s || '')).digest('hex').slice(0, 10);
const minimise = (t) => stripTags(String(t || '')).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
const num = (...v) => { for (const x of v) { const n = Number(x); if (Number.isFinite(n)) return n; } return 0; };
const when = (...v) => { for (const x of v) { if (x == null || x === '') continue; const t = typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(x); if (Number.isFinite(t)) return t; } return null; };

// Start a run, poll until it ends or the deadline passes, read its dataset (a
// timed-out run still keeps what it collected).
// Identical requests (same actor, same input) within six hours re-use the stored result at no cost:
// rebuilds, the accuracy round right after a build, and desk sweeps often ask the same question.
q(`CREATE TABLE IF NOT EXISTS apify_cache (key TEXT PRIMARY KEY, actor TEXT, items TEXT, spent REAL, at INTEGER)`).run();
const CACHE_MS = 6 * 3600e3;
// The budget for one run (a story: its build plus every later top-up), in dollars; null = none.
export const runBudget = () => { const v = getSetting('run_budget_usd', 0.10); return v == null || v === '' ? null : +v; };
// A story's budget follows the depth it was built at; Standard uses the budget set in Settings.
const planOf = (story) => { try { return JSON.parse(q('SELECT plan FROM stories WHERE id=?').get(story)?.plan || '{}'); } catch { return {}; } };
export function budgetFor(story) {
  const d = depthOf(planOf(story)); const base = d.id === 'standard' ? runBudget() : d.budget;
  // A story built for a scorecard carries the scorecard's extra channels in its budget.
  let extra = 0; try { if (q('SELECT 1 FROM scorecards WHERE story_id=?').get(story)) extra = SC_EXTRA[d.id] || 0; } catch {}
  return base == null ? null : +(base + extra).toFixed(4);
}
// Kept back for model calls after collection: reading every mention twice (more tokens for Indian scripts), the
// written reading and the accuracy audit. At 0.025 a Tamil channel's run spent it all on social posts and lost its reading.
const MODEL_RESERVE = 0.045;
const reserved = new Map();
// Ring-fence part of a run's budget for a call that comes later (the search page waits for the story build,
// whose social collectors would otherwise reserve all of it first). Returns the release; runActor({ held })
// releases it just before sizing itself.
export function holdBudget(story, amount) {
  reserved.set(story, (reserved.get(story) || 0) + amount); let done = false;
  return () => { if (!done) { done = true; reserved.set(story, Math.max(0, (reserved.get(story) || 0) - amount)); } };
}
const cacheKey = (actor, input, maxItems) => createHash('sha1').update(actor + '|' + maxItems + '|' + JSON.stringify(input, Object.keys(input).sort())).digest('hex');
// The Apify account itself: its monthly usage against its limit (GET /v2/users/me/limits), checked at most every ten
// minutes. At the limit Apify refuses every run with a 403; knowing it first, every collector says so at once and the
// search page moves to its fallback, instead of each run failing on its own.
let acct = { at: 0, v: null };
export async function apifyAccount({ fresh = false } = {}) {
  if (!fresh && acct.v && now() - acct.at < 10 * 60e3) return acct.v;
  const token = cred('apify_token'); if (!token) return (acct = { at: now(), v: { ok: false, atLimit: false, reason: 'No Apify token' } }).v;
  try {
    const r = await fetch('https://api.apify.com/v2/users/me/limits', { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    const d = (await r.json()).data || {}; const max = d.limits?.maxMonthlyUsageUsd ?? null, cur = d.current?.monthlyUsageUsd ?? null;
    const atLimit = max != null && cur != null && cur >= max - 0.05;
    acct = { at: now(), v: { ok: r.ok, atLimit, current: cur, max, resets: d.monthlyUsageCycle?.endAt || null,
      reason: atLimit ? `the Apify account is at its monthly limit ($${cur.toFixed(2)} of $${max}; it resets ${String(d.monthlyUsageCycle?.endAt || '').slice(0, 10) || 'next cycle'}, or raise the limit in Apify)` : null } };
  } catch { acct = { at: now() - 9 * 60e3, v: { ok: false, atLimit: false, reason: null } }; }   // unknown: let the run try, ask again in a minute
  return acct.v;
}
// Apify's refusal at the limit, wherever it comes from, marks the account as at its limit for the next ten minutes.
const noteLimit = (msg) => { if (/monthly usage limit/i.test(msg)) acct = { at: now(), v: { ok: true, atLimit: true, reason: 'the Apify account is at its monthly usage limit (raise it in Apify, or wait for the cycle to reset)' } }; };

export async function runActor(platform, input, { maxItems, deadlineMs = 150000, held = null } = {}) {
  held?.();
  const token = cred('apify_token'); if (!token) throw new Error('No Apify token');
  const P = APIFY_PLATFORMS[platform]; const cfg = apifyConfig();
  const key = cacheKey(P.actor, input, maxItems);
  const hit = q('SELECT items, spent, at FROM apify_cache WHERE key=?').get(key);
  if (hit && now() - hit.at < CACHE_MS) { charge('apify', P.actor + ' (cached)', { units: 0, cost: 0, saved: hit.spent || 0 }); return { items: JSON.parse(hit.items), status: 'CACHED', spent: 0 }; }
  // Per-run budget: a story's whole cost (Apify and models, build and every top-up) stays within it.
  // Each paid call is sized to what is left (Apify bills at most maxItems results), keeping a reserve
  // for the model calls still to come; parallel calls reserve their estimate first.
  const ac = await apifyAccount(); if (ac.atLimit) { held?.(); throw new Error(ac.reason); }
  const story = costScope().story; const budget = story ? budgetFor(story) : runBudget(); let est; let budgetLeft = null;
  if (story && budget != null) {
    const left = budget - storyCost(story).total - (reserved.get(story) || 0) - MODEL_RESERVE;
    // 15% margin: Apify can bill a little above the listed per-result price (replies, run time).
    const afford = Math.floor((left - P.start * 1.15) / (P.perResult * 1.15));
    budgetLeft = left;
    if (afford < 1) { charge('apify', P.actor + ' (skipped: run budget)', {}); throw new Error(`the run budget of $${budget.toFixed(2)} is used`); }
    if (afford < maxItems) maxItems = afford;
  }
  est = P.start + P.perResult * maxItems;
  if (story) reserved.set(story, (reserved.get(story) || 0) + est);
  try { return await go2(); } finally { if (story) reserved.set(story, Math.max(0, (reserved.get(story) || 0) - est)); }
  async function go2() {
  if (cfg.monthlyCap != null && apifySpend() + est > cfg.monthlyCap) throw new Error(`monthly Apify cap of $${cfg.monthlyCap} would be passed (spent $${apifySpend().toFixed(2)})`);
  const H = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, base = 'https://api.apify.com/v2';
  const timeout = Math.ceil(deadlineMs / 1000);
  // maxTotalChargeUsd is a ceiling, not a charge (these actors bill per result). Some actors refuse a
  // ceiling below their own minimum; that minimum is learned from the refusal and used from then on.
  const floors = getSetting('apify_min_charge', {});
  const go = (ceil) => fetch(`${base}/acts/${P.actor.replace('/', '~')}/runs?timeout=${timeout}&memory=1024&maxItems=${maxItems}&maxTotalChargeUsd=${ceil.toFixed(3)}`, { method: 'POST', headers: H, body: JSON.stringify(input), signal: AbortSignal.timeout(20000) });
  // Inside a budgeted run the hard ceiling Apify enforces is what is left of the budget, where the
  // actor accepts one that low; otherwise the billed-results cap (maxItems) holds the cost.
  const ceiling = budgetLeft != null ? Math.max(Math.min(est * 1.2 + 0.02, budgetLeft), floors[P.actor] || 0) : Math.max(est * 1.2 + 0.02, floors[P.actor] || 0);
  let start = await go(ceiling);
  let sj = await start.json().catch(() => ({}));
  const floor = String(sj.error?.message || '').match(/minimum of \$([\d.]+)/);
  if (!start.ok && floor) { floors[P.actor] = +floor[1]; setSetting('apify_min_charge', floors); start = await go(+floor[1]); sj = await start.json().catch(() => ({})); }
  if (!start.ok || !sj.data?.id) { noteLimit(sj.error?.message || ''); throw new Error(`Apify ${P.actor} did not start (${start.status} ${sj.error?.message || ''})`.trim()); }
  let run = sj.data; const t0 = now();
  while (!['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'].includes(run.status) && now() - t0 < deadlineMs + 15000) {
    await new Promise((r) => setTimeout(r, 3000));
    const r = await fetch(`${base}/actor-runs/${run.id}`, { headers: H, signal: AbortSignal.timeout(15000) }).then((x) => x.json()).catch(() => null); if (r?.data) run = r.data;
  }
  const items = await fetch(`${base}/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=${maxItems}`, { headers: H, signal: AbortSignal.timeout(30000) }).then((x) => x.json()).catch(() => []);
  const spent = Number(run.usageTotalUsd) > 0 ? Math.max(Number(run.usageTotalUsd), P.start + P.perResult * items.length) : P.start + P.perResult * items.length;
  setSetting('apify_spend:' + month(), +(apifySpend() + spent).toFixed(4));
  charge('apify', P.actor, { units: Array.isArray(items) ? items.length : 0, cost: spent });
  if (Array.isArray(items) && items.length) { q('INSERT OR REPLACE INTO apify_cache(key,actor,items,spent,at) VALUES(?,?,?,?,?)').run(key, P.actor, JSON.stringify(items), spent, now()); q('DELETE FROM apify_cache WHERE at < ?').run(now() - 2 * CACHE_MS); }
  // A log of every run and its cost, shown in Settings.
  setSetting('apify_runs', [{ at: now(), actor: P.actor, items: Array.isArray(items) ? items.length : 0, spent: +spent.toFixed(4), status: run.status }, ...getSetting('apify_runs', [])].slice(0, 60));
  if (['FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status) && !items.length) {
    // The actor's own log says why; keep its last error line.
    const log = await fetch(`${base}/actor-runs/${run.id}/log`, { headers: H, signal: AbortSignal.timeout(15000) }).then((x) => x.text()).catch(() => '');
    const why = log.split('\n').filter((l) => /error|fail|exception|invalid|not allowed|proxy/i.test(l)).slice(-2).join(' ').replace(/\s+/g, ' ').slice(0, 260);
    setSetting('apify_last_error:' + platform, { at: now(), status: run.status, why, run: run.id });
    throw new Error(`Apify ${P.actor} run ${run.status.toLowerCase()}${why ? ': ' + why : ''}`);
  }
  return { items: Array.isArray(items) ? items : [], status: run.status, spent };
  }
}

// ---------- adapters: same shape as the other social collectors
// Facebook and Instagram return posts; most public reaction sits in the comments under them,
// as on YouTube. So each takes about 40% of its budget as posts and the rest as comments under
// its most-discussed on-story posts. Each post keeps its own comment count (the model's anchor:
// comments read under a post stand for all of that post's comments).
const normUrl = (u) => String(u || '').toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.|m\.|web\.)?/, '');
async function commentsUnder(kind, posts, budget, plan) {
  const match = storyMatcher(plan);
  // Posts found through Google carry no comment count yet: they are eligible, and sized as average threads.
  const size = (p) => (p.total_comments > 0 ? p.total_comments : 20);
  const top = posts.filter((p) => p.src && (p.total_comments > 0 || p.total_comments == null) && match(p.text)).sort((a, b) => size(b) - size(a)).slice(0, 12);
  if (!top.length || budget < 5) return [];
  // Probability-proportional-to-size: each thread's share of the comment budget follows its share
  // of the comments (every thread gets at least 5), so a post holding most of a platform's comments
  // is read most deeply. Threads above 15% get a run of their own; the rest share one run.
  const total = top.reduce((a, p) => a + size(p), 0);
  const quota0 = (p) => Math.max(5, Math.min(size(p), Math.round((budget * size(p)) / total)));
  // Comments already read under a post (for this or an earlier build) are re-used, not bought again;
  // only the shortfall against the post's quota is fetched.
  const prefix = kind === 'facebook' ? 'fbc:' : 'igc:';
  const have = new Map(top.map((p) => [p.id, q(`SELECT id, parent, author, text, posted, engagement, lang FROM social_items WHERE parent=? AND id LIKE ? GROUP BY id`).all(p.id, prefix + '%')]));
  const reused = []; for (const p of top) for (const c of have.get(p.id).slice(0, quota0(p))) reused.push({ platform: kind, id: c.id, parent: p.id, author: c.author, public_figure: false, text: c.text, url: null, posted: c.posted, engagement: c.engagement || 0, lang: c.lang, profile: '', source_type: 'audience', reused: true });
  if (reused.length) charge('apify', (kind === 'facebook' ? 'apify/facebook-comments-scraper' : 'apify/instagram-comment-scraper') + ' (re-used)', { saved: reused.length * APIFY_PLATFORMS[kind + '_comments'].perResult });
  const quota = (p) => Math.max(0, quota0(p) - have.get(p.id).length);
  const need = top.filter((p) => quota(p) >= 5);
  if (!need.length) return reused;
  const big = need.filter((p) => size(p) / total >= 0.15).slice(0, 3); const rest = need.filter((p) => !big.includes(p));
  const groups = [...big.map((p) => [p]), ...(rest.length ? [rest] : [])];
  const byUrl = new Map(top.map((p) => [normUrl(p.src), p]));
  const runOne = (grp) => { const per = Math.max(...grp.map(quota)); const lim = grp.length === 1 ? quota(grp[0]) : Math.max(5, Math.round(grp.reduce((a, p) => a + quota(p), 0) / grp.length));
    return kind === 'facebook'
      ? runActor('facebook_comments', { startUrls: grp.map((p) => ({ url: p.src })), resultsLimit: lim, includeNestedComments: false, viewOption: 'RANKED_UNFILTERED' }, { maxItems: Math.min(per, lim) * grp.length })
      : runActor('instagram_comments', { directUrls: grp.map((p) => p.src), resultsLimit: lim, includeNestedComments: false }, { maxItems: lim * grp.length }); };
  const out = [...reused];
  for (const res of await Promise.allSettled(groups.map(runOne))) {
    if (res.status !== 'fulfilled') continue;
    for (const c of res.value.items) {
      const text = minimise(c.text || c.comment || c.body || ''); if (!text) continue;
      const parent = byUrl.get(normUrl(c.facebookUrl || c.postUrl || c.inputUrl || c.url || c.postLink)) || (top.length === 1 ? top[0] : null); if (!parent) continue;
      const who = c.profileName || c.ownerUsername || c.username || c.authorName || c.profileId || '';
      out.push({ platform: kind, id: (kind === 'facebook' ? 'fbc:' : 'igc:') + (c.id || c.commentId || createHash('sha1').update(parent.id + text).digest('hex').slice(0, 16)), parent: parent.id,
        author: anon(who), public_figure: false, text, url: null, posted: when(c.date, c.timestamp, c.createdAt, c.created_time) || parent.posted || now(),
        engagement: num(c.likesCount, c.likes, c.reactionsCount) + num(c.repliesCount, c.commentsCount), lang: detectLang(text), profile: '', source_type: 'audience' });
    }
  }
  return out;
}

export async function instagram(plan, target) {
  const n = Math.min(target, plan.depthPerPlatform || apifyConfig().perStory); const nPosts = Math.max(10, Math.ceil(n * 0.4));
  const kw = plan.keywords.slice(0, 4).join(' '); const tags = (plan.hashtags || []).slice(0, 3).map((h) => h.replace(/^#/, '').replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean);
  // Posts and reels by keyword, and posts by hashtag.
  const runs = [runActor('instagram', { hashtags: [kw], keywordSearch: true, resultsType: 'posts', resultsLimit: Math.ceil(nPosts / 3) }, { maxItems: Math.ceil(nPosts / 3) }),
    runActor('instagram', { hashtags: [kw], keywordSearch: true, resultsType: 'reels', resultsLimit: Math.ceil(nPosts / 3) }, { maxItems: Math.ceil(nPosts / 3) })];
  if (tags.length) runs.push(runActor('instagram', { hashtags: tags, resultsType: 'posts', resultsLimit: Math.ceil(nPosts / 3 / tags.length) }, { maxItems: Math.ceil(nPosts / 3) }));
  const out = []; const seen = new Set(); let calls = 0; let firstErr = null;
  for (const r of await Promise.allSettled(runs)) {
    calls++; if (r.status !== 'fulfilled') { firstErr ||= r.reason; continue; }
    for (const p of r.value.items) {
      const id = p.id || p.shortCode; if (!id || seen.has(id)) continue; seen.add(id);
      const text = minimise(p.caption || p.text || ''); if (!text) continue;
      const likes = num(p.likesCount, p.likes); const big = likes >= 5000 || num(p.videoPlayCount, p.videoViewCount) >= 100000;
      const src = p.url || (p.shortCode ? `https://www.instagram.com/p/${p.shortCode}/` : null);
      out.push({ platform: 'instagram', id: 'ig:' + id, author: big && p.ownerUsername ? '@' + p.ownerUsername : anon(p.ownerUsername || p.ownerId), public_figure: big, text,
        url: big ? src : null, src, posted: when(p.timestamp, p.takenAtTimestamp) || now(), total_comments: num(p.commentsCount, p.comments),
        engagement: likes + 2 * num(p.commentsCount, p.comments), lang: detectLang(text), profile: p.locationName || '' });
    }
  }
  if (!out.length && firstErr) throw firstErr;
  const comments = await commentsUnder('instagram', out, n - out.length, plan).catch(() => []);
  return { items: [...out, ...comments], calls: calls + (comments.length ? 1 : 0), meta: { sort: 'mixed', requested: nPosts } };
}

export async function facebook(plan, target, since) {
  const n = Math.min(target, plan.depthPerPlatform || apifyConfig().perStory); const nPosts = Math.max(10, Math.ceil(n * 0.4));
  const input = { query: plan.keywords.slice(0, 4).join(' '), resultsCount: nPosts, searchType: 'latest' };
  const after = Math.max(since || 0, plan.sliceAfter || 0), before = Math.min(plan.to && plan.to < now() ? plan.to : Infinity, plan.sliceBefore || Infinity);
  if (after) input.startDate = new Date(after).toISOString().slice(0, 10);
  if (before !== Infinity) input.endDate = new Date(before).toISOString().slice(0, 10);
  const r = await runActor('facebook', input, { maxItems: nPosts });
  const out = [];
  for (const p of r.items) {
    const text = minimise(p.text || p.postText || p.message || p.content || ''); if (!text) continue;
    const reactions = num(p.reactionsCount, p.reactions_count, p.likes, p.reactions?.total);

    const author = p.author?.name || p.user?.name || p.pageName || p.authorName || '';
    const isPage = !!(p.pageName || p.author?.type === 'page' || p.user?.isPage); const big = isPage || reactions >= 1000;
    const src = p.url || p.postUrl || p.link || null;
    out.push({ platform: 'facebook', id: 'fb:' + (p.postId || p.id || p.url || createHash('sha1').update(text).digest('hex').slice(0, 12)), author: big && author ? '@' + author : anon(author || p.author?.id),
      public_figure: big, text, url: big ? src : null, src, total_comments: num(p.commentsCount, p.comments_count, p.comments), posted: when(p.timestamp, p.time, p.date, p.publishedAt, p.createdAt) || now(),
      engagement: reactions + 2 * num(p.commentsCount, p.comments_count, p.comments) + 3 * num(p.sharesCount, p.shares_count, p.shares), lang: detectLang(text), profile: '' });
  }
  const comments = await commentsUnder('facebook', out, n - out.length, plan).catch(() => []);
  return { items: [...out, ...comments], calls: 1 + (comments.length ? 1 : 0), meta: { sort: 'latest', requested: nPosts, exhausted: r.items.length < nPosts } };
}

// harshmaur/reddit-scraper (input per its published schema): keyword search for
// posts and comments, newest relevant first, from the story's window.
export async function reddit(plan, target, since) {
  const n = Math.min(target, plan.depthPerPlatform || apifyConfig().perStory);
  const input = { searchTerms: [plan.keywords.slice(0, 4).join(' ')], searchPosts: true, searchComments: true, searchCommunities: false, searchSort: 'relevance', searchTime: 'week',
    maxPostsCount: Math.ceil(n / 2), maxCommentsCount: Math.floor(n / 2), crawlCommentsPerPost: false, includeNSFW: false, aiAnalysis: false };
  const after = Math.max(since || 0, plan.sliceAfter || 0), before = Math.min(plan.to && plan.to < now() ? plan.to : Infinity, plan.sliceBefore || Infinity);
  if (after) input.postedAfter = new Date(after).toISOString().slice(0, 10);
  if (before !== Infinity) input.postedBefore = new Date(before).toISOString().slice(0, 10);
  const r = await runActor('reddit', input, { maxItems: n });
  const out = [];
  for (const p of r.items) {
    const kind = String(p.dataType || p.type || (p.title ? 'post' : 'comment')).toLowerCase();
    if (!/post|comment/.test(kind)) continue;
    const text = minimise([p.title, p.body || p.text || p.selftext].filter(Boolean).join('. ')); if (!text) continue;
    const url = p.postUrl || p.url || p.permalink || null;
    out.push({ platform: 'reddit', id: 'rd:' + (p.id || p.postId || p.parsedId || url || createHash('sha1').update(text).digest('hex').slice(0, 12)), author: anon(p.authorName || p.username || p.author || p.userId), public_figure: false, text,
      url: /post/.test(kind) ? url : null, posted: when(p.createdAt, p.created_utc, p.createdUtc) || now(), engagement: num(p.upVotes, p.score, p.ups) + 2 * num(p.commentsCount, p.numberOfComments, p.num_comments),
      lang: detectLang(text), profile: p.communityName || p.subreddit || p.parsedCommunityName || '' });
  }
  return { items: out, calls: 1, meta: { sort: 'relevance', requested: n, exhausted: r.items.length < n } };
}

// apify/google-search-scraper (input per its published schema): Google India results for the
// story window. Each page item carries resultsTotal (Google's "about N results"), the model's
// anchor for this source, and up to ten organic results.
const COMMUNITY = /(^|\.)(quora\.com|reddit\.com|x\.com|twitter\.com|facebook\.com|instagram\.com|youtube\.com|medium\.com|substack\.com|blogspot\.|wordpress\.|tumblr\.com|threads\.net|linkedin\.com|sharechat\.com|kooapp\.com|mouthshut\.com|team-bhp\.com|forum|community|discuss)/i;
// The Google query for a plan: anchored subjects by name (every spelling, OR'd) plus the place.
export function googleQuery(plan) {
  // Talk about the subject itself: any of its names with any about-term.
  if (plan.about) return `(${plan.about.names.map((n) => `"${n}"`).join(' OR ')}) (${plan.about.terms.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ')})`;
  // The subject's name in its own script (subject profile) is searched beside the English spellings.
  const native = (plan.profile?.native_names || []).map((n) => n.name).slice(0, 1);
  if (plan.anchors?.length) { const names = [...plan.anchors.filter((a) => !native.includes(a)).slice(0, native.length ? 3 : 4), ...native].map((a) => `"${a}"`).join(' OR '); const place = (plan.entities || []).find((e) => /chennai|mumbai|delhi|bengaluru|bangalore|kolkata|hyderabad|pune|ahmedabad|india|tamil nadu|karnataka|kerala/i.test(e)); return `(${names})${place ? ' ' + place : ''}`; }
  return plan.keywords.slice(0, 5).join(' ');
}
export function googleInput(plan, pages, since) {
  const input = { queries: googleQuery(plan), maxPagesPerQuery: pages, countryCode: 'in', mobileResults: false, includeUnfilteredResults: false, saveHtml: false, saveHtmlToKeyValueStore: false, focusOnPaidAds: false };
  const after = Math.max(since || 0, plan.sliceAfter || 0), before = Math.min(plan.to && plan.to < now() ? plan.to + 86400e3 : Infinity, plan.sliceBefore || Infinity);
  if (after) input.afterDate = new Date(after).toISOString().slice(0, 10);
  if (before !== Infinity) input.beforeDate = new Date(before).toISOString().slice(0, 10);
  return input;
}
// Discovery for the crawl: the same Google search the social collector makes (so one of the two
// is a free cache hit), returning the result URLs.
export async function googleDiscover(plan, since, pages = 5) {
  // Web results (projects, official pages, portals) and Google News (the reporting), both for the window.
  const news = (() => {
    const fmtD = (t) => { const d = new Date(t); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`; };
    const end = plan.to && plan.to < now() ? plan.to : now();
    const tbs = since ? `&tbs=cdr:1,cd_min:${encodeURIComponent(fmtD(since))},cd_max:${encodeURIComponent(fmtD(end))}` : '';
    // News is searched by name only (a place beside it drops reports that do not repeat the state), in the
    // subject's primary language (subject profile): Google News in Tamil for a Tamil-first channel.
    const names = (plan.anchors?.length ? googleQuery({ ...plan, entities: [] }) : googleQuery(plan));
    const hl = plan.profile?.primary_language && plan.profile.primary_language !== 'en' ? plan.profile.primary_language : 'en';
    return { queries: `https://www.google.com/search?q=${encodeURIComponent(names)}&tbm=nws&gl=in&hl=${hl}${tbs}`, maxPagesPerQuery: Math.min(5, pages), countryCode: 'in', saveHtml: false, saveHtmlToKeyValueStore: false, focusOnPaidAds: false };
  })();
  // The subject's category and trade press (auto portals, gadget sites, trade dailies), one page: they carry the
  // launches and reviews that general news leaves out for consumer brands.
  const trade = plan.tradeHosts?.length && plan.anchors?.length ? { ...googleInput(plan, 1, since), queries: `${googleQuery(plan)} (${plan.tradeHosts.slice(0, 8).map((h) => 'site:' + h).join(' OR ')})` } : null;
  const [web, nws, trd] = await Promise.allSettled([runActor('google', googleInput(plan, pages, since), { maxItems: pages }), runActor('google', news, { maxItems: Math.min(5, pages) }), trade ? runActor('google', trade, { maxItems: 1 }) : Promise.resolve({ items: [] })]);
  const items = [web, nws, trd].flatMap((x) => (x.status === 'fulfilled' ? x.value.items : []));
  if (!items.length && web.status === 'rejected') throw web.reason;
  return items.flatMap((pg) => [...(pg.organicResults || []), ...(pg.newsResults || [])]).filter((o) => o.url).map((o) => ({ url: o.url, title: o.title || '', description: o.description || o.snippet || '', date: when(o.date, o.publishedAt) }));
}
export async function google(plan, target, since, { isNews = () => false } = {}) {
  const pages = plan.about ? 2 : 5;   // the about search: two pages
  const input = googleInput(plan, pages, since);
  const r = await runActor('google', input, { maxItems: pages });
  const out = []; let hits = null, organic = 0;
  for (const pg of r.items) {
    if (pg.resultsTotal != null) hits = Math.max(hits || 0, num(pg.resultsTotal));
    for (const o of pg.organicResults || []) {
      organic++; if (!o.url) continue; const host = (() => { try { return new URL(o.url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
      const text = minimise([o.title, o.description].filter(Boolean).join('. ')); if (!text) continue;
      const kind = COMMUNITY.test(host) ? 'web post' : isNews(host) ? 'news account' : 'web page';
      out.push({ platform: 'google', id: 'gg:' + createHash('sha1').update(o.url).digest('hex').slice(0, 16), author: '@' + host, public_figure: true, text, url: o.url,
        posted: when(o.date, o.publishedAt) || now(), engagement: Math.max(1, 11 - num(o.position, 10)), lang: detectLang(text), profile: '', source_type: kind });
    }
  }
  return { items: out, calls: pages, meta: { sort: 'relevance', hitsTotal: hits, requested: pages * 10, exhausted: organic < pages * 10 } };
}

// fatihtahta/quora-scraper (input per its published schema): questions, answers and posts from
// Quora search for the story window. Output fields are not published, so common names are accepted.
export async function quora(plan, target, since) {
  const n = Math.min(target, plan.depthPerPlatform || apifyConfig().perStory);
  const days = since ? (now() - since) / 86400e3 : 7;
  const input = { queries: [plan.keywords.slice(0, 4).join(' ')], searchType: 'All types', timeFilter: days <= 1.5 ? 'Past Day' : days <= 8 ? 'Past Week' : days <= 32 ? 'Past Month' : 'Past Year', maxItemsPerQuery: n };
  const r = await runActor('quora', input, { maxItems: n });
  const out = [];
  for (const p of r.items) {
    const kind = String(p.type || p.contentType || p.resultType || p.itemType || '').toLowerCase();
    if (/profile|topic|space/.test(kind)) continue;
    const q = p.question?.text || p.questionText || p.question || p.title || '';
    const a = p.answer?.text || p.answerText || p.answer || p.content || p.text || p.body || '';
    const text = minimise([typeof q === 'string' ? q : '', typeof a === 'string' ? a : ''].filter(Boolean).join('. ')); if (!text) continue;
    const views = num(p.views, p.viewCount, p.numViews); const up = num(p.upvotes, p.upvoteCount, p.numUpvotes, p.likes);
    const author = p.author?.name || p.authorName || (typeof p.author === 'string' ? p.author : '') || '';
    const big = views >= 100000;
    out.push({ platform: 'quora', id: 'qr:' + (p.id || p.answerId || p.questionId || createHash('sha1').update(p.url || text).digest('hex').slice(0, 16)), author: big && author ? '@' + author : anon(author || p.url),
      public_figure: big, text, url: p.url || p.answerUrl || p.questionUrl || null, posted: when(p.createdAt, p.creationTime, p.timestamp, p.date, p.publishedAt) || now(),
      engagement: up + 2 * num(p.comments, p.commentCount, p.numComments) + Math.round(views / 100), lang: detectLang(text), profile: '' });
  }
  return { items: out, calls: 1, meta: { sort: 'relevance', requested: n, exhausted: r.items.length < n } };
}

// ---------- Lean collection (the default): find, then pay only for what is on-topic.
// Keyword search on Facebook, Instagram and Reddit returned about 95% posts that were not about the
// subject, each one billed. Google ranks by relevance first: one Google run searches each platform
// (site:instagram.com, site:facebook.com, site:reddit.com, site:quora.com) for the subject within the
// window, about $0.0025 a page of ten. The posts it finds are kept, Google's count per platform
// anchors the universe model, and the rest of the run's budget buys comments under the on-topic posts
// and threads only.
const SITES = { instagram: 'instagram.com', facebook: 'facebook.com', reddit: 'reddit.com', quora: 'quora.com', youtube: 'youtube.com' };
const siteMemo = new Map();
function siteSearch(plan, since, pages = depthOf(plan).sitePages) {
  const base = googleQuery(plan); const key = base + '|' + since + '|' + (plan.to || '') + '|' + pages;
  const hit = siteMemo.get(key); if (hit && now() - hit.at < 10 * 60e3) return hit.p;
  const queries = Object.entries(SITES).map(([, d]) => `${base} site:${d}`).join('\n');
  const input = { ...googleInput({ ...plan, anchors: [] }, pages, since), queries };
  const p = runActor('google', input, { maxItems: pages * Object.keys(SITES).length }).then((r) => r.items);
  siteMemo.set(key, { at: now(), p }); p.catch(() => siteMemo.delete(key));
  return p;
}
const host = (u) => { try { return new URL(u).hostname.replace(/^(www|m|web|old|np)\./, ''); } catch { return ''; } };
export async function lean(platform, plan, target, since) {
  const pagesOut = await siteSearch(plan, since);
  const dom = SITES[platform]; let hits = null; const out = []; let organic = 0;
  for (const pg of pagesOut) {
    const term = String(pg.searchQuery?.term || ''); if (!term.includes('site:' + dom)) continue;
    if (pg.resultsTotal != null) hits = Math.max(hits || 0, num(pg.resultsTotal));
    for (const o of pg.organicResults || []) {
      organic++; if (!o.url || !host(o.url).endsWith(dom)) continue;
      const text = minimise([o.title, o.description].filter(Boolean).join('. ')); if (!text) continue;
      const thread = platform === 'reddit' || platform === 'quora';
      out.push({ platform, id: platform.slice(0, 2) + 'g:' + createHash('sha1').update(o.url).digest('hex').slice(0, 16), author: anon(o.url), public_figure: false, text,
        url: thread ? o.url : null, src: o.url, posted: when(o.date, o.publishedAt) || null, engagement: 0, lang: detectLang(text), profile: '', total_comments: null, source_type: 'audience' });
    }
  }
  const D = depthOf(plan); const n = out.length + D.comments;   // comments to buy at this depth
  let comments = [];
  if (D.comments && (platform === 'facebook' || platform === 'instagram')) comments = await commentsUnder(platform, out, Math.max(0, n - out.length), plan).catch(() => []);
  if (D.comments && platform === 'reddit') comments = await redditThreads(out, Math.max(0, Math.min(60, n - out.length)), plan).catch(() => []);
  // Google limits results to the window; an undated one is dated to the window's end.
  return { items: [...out.map((x) => ({ ...x, viaGoogle: true, posted: x.posted || Math.min(now(), plan.to || now()) })), ...comments], calls: 1, meta: { sort: 'relevance', source: 'google-site', hitsTotal: hits, requested: 20, exhausted: organic < 20 } };
}
// Comments from the on-topic Reddit threads Google found (harshmaur/reddit-scraper by URL).
async function redditThreads(threads, budget, plan) {
  const match = storyMatcher(plan); const top = threads.filter((t) => t.src && /\/comments\//.test(t.src) && match(t.text)).slice(0, 6);
  if (!top.length || budget < 5) return [];
  const per = Math.max(5, Math.floor(budget / top.length));
  const r = await runActor('reddit', { startUrls: top.map((t) => ({ url: t.src })), searchPosts: false, crawlCommentsPerPost: true, maxCommentsPerPost: per, maxPostsCount: 1, includeNSFW: false }, { maxItems: per * top.length + top.length });
  const out = [];
  for (const c of r.items) {
    const kind = String(c.dataType || c.type || '').toLowerCase(); if (kind && !/comment/.test(kind)) continue;
    const text = minimise(c.body || c.text || ''); if (!text) continue;
    const u = String(c.url || c.postUrl || ''); const parent = top.find((t) => u && normUrl(u).startsWith(normUrl(t.src).split('/').slice(0, 5).join('/'))) || (top.length === 1 ? top[0] : null); if (!parent) continue;
    out.push({ platform: 'reddit', id: 'rdc:' + (c.id || createHash('sha1').update(parent.id + text).digest('hex').slice(0, 16)), parent: parent.id, author: anon(c.username || c.authorName || c.author), public_figure: false, text, url: null,
      posted: when(c.createdAt, c.created_utc) || now(), engagement: num(c.upVotes, c.score), lang: detectLang(text), profile: '', source_type: 'audience' });
  }
  return out;
}
// YouTube videos Google found for the subject in the window (from the shared site search).
export async function googleVideos(plan, since) {
  const pages = await siteSearch(plan, since); const out = [];
  for (const pg of pages) {
    if (!String(pg.searchQuery?.term || '').includes('site:youtube.com')) continue;
    for (const o of pg.organicResults || []) {
      const m = String(o.url || '').match(/(?:v=|youtu\.be\/|\/shorts\/)([\w-]{11})/); if (!m) continue;
      out.push({ id: m[1], title: o.title || '', description: o.description || '', date: when(o.date, o.publishedAt) });
    }
  }
  return out;
}
export const collectionMode = () => getSetting('social_collection_mode', 'lean');

// Settings test: validates the token without spending anything.
export async function testApify() {
  const token = cred('apify_token'); if (!token) return { ok: false, message: 'Save the Apify token first.' };
  const r = await fetch('https://api.apify.com/v2/users/me', { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, message: 'Apify rejected the token (' + r.status + ').' };
  return { ok: true, message: `Connected as ${j.data?.username || 'your account'}${j.data?.plan?.id ? ` (${j.data.plan.id} plan)` : ''}. No run was started, so nothing was charged.` };
}
