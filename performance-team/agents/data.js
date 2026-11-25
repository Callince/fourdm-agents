// Live data-source seam. When credentials are configured, agents get real signal
// injected into their prompts:
//   • Windsor.ai  — connected GA4, Google Search Console, Google Ads, Meta Ads,
//                   TikTok, LinkedIn, Amazon Ads and organic social metrics
//   • Apify       — per-platform social/profile scraping (handle-driven) plus
//                   competitor ad-library observation
//   • DataForSEO  — paid search / SERP / keyword signal for brand + competitors
// Without credentials each source is skipped and agents proceed on the brief +
// Project Brain + context files — nothing breaks either way.
//
// The running Node app talks to these HTTP APIs directly with tokens; it does NOT
// use the Claude-session MCP tools. Configure in Settings:
//   apify_token, apify_actor_<platform> (optional overrides), dfs_login,
//   dfs_password, windsor_api_key
const https = require('https');
const { getSetting } = require('../db');
const cancel = require('./cancel');


/* ---------------------------------------------------------------------------
   SHARED CREDENTIAL STORE.

   Nine apps each kept a private copy of the same eight connector keys in their
   own SQLite. That is precisely how content-team and strategy-team ended up
   sitting on a stale DataForSEO credential that 401'd every call, while
   seo-team held a working one — and nobody could tell, because a failed
   connector degrades silently into "[data needed]".

   Precedence: this app's own Settings row wins (so a per-app override still
   works), then the shared file, then the environment. Paste a key once into
   ~/.config/fourdm/connectors.json and every app picks it up.
   ------------------------------------------------------------------------- */
const SHARED_CRED_PATH = require('path').join(require('os').homedir(), '.config', 'fourdm', 'connectors.json');
let _sharedCreds = null;
let _sharedCredsAt = 0;
function sharedCred(name) {
  // Re-read at most once a minute so pasting a key does not need a restart.
  if (_sharedCreds === null || (Date.now() - _sharedCredsAt) > 60000) {
    try { _sharedCreds = JSON.parse(require('fs').readFileSync(SHARED_CRED_PATH, 'utf8')); }
    catch { _sharedCreds = {}; }
    _sharedCredsAt = Date.now();
  }
  return (_sharedCreds && _sharedCreds[name]) || '';
}

// ---- credential detection ---------------------------------------------------
const apifyToken = () => getSetting('apify_token') || sharedCred('apify_token') || process.env.APIFY_TOKEN || '';
const windsorKey = () => getSetting('windsor_api_key') || sharedCred('windsor_api_key') || process.env.WINDSOR_API_KEY || '';
function dfsCreds() {
  const login = getSetting('dfs_login') || sharedCred('dfs_login') || process.env.DATAFORSEO_LOGIN || '';
  const password = getSetting('dfs_password') || sharedCred('dfs_password') || process.env.DATAFORSEO_PASSWORD || '';
  return login && password ? { login, password } : null;
}
const hasApify = () => !!apifyToken();
const hasDFS = () => !!dfsCreds();
const hasWindsor = () => !!windsorKey();
const configured = () => hasApify() || hasDFS() || hasWindsor();

const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840, 'united kingdom': 2826,
  'uk': 2826, 'canada': 2124, 'australia': 2036, 'germany': 2276, 'france': 2250,
  'singapore': 2702, 'uae': 2784, 'united arab emirates': 2784, 'japan': 2392,
  'brazil': 2076, 'spain': 2724, 'italy': 2380, 'indonesia': 2360, 'malaysia': 2458,
  'saudi': 2682, 'philippines': 2608, 'vietnam': 2704, 'thailand': 2764, 'nigeria': 2566
};
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [k, v] of Object.entries(COUNTRY_LOCATIONS)) if (g.includes(k)) return v;
  return 2840;
}

// ---- helpers ----------------------------------------------------------------
const num = v => (v === 0 || v ? Number(v).toLocaleString() : '?');
const money = v => (v === 0 || v ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 }) : '?');
const stripAt = h => String(h || '').trim().replace(/^@/, '');
const isUrl = h => /^https?:\/\//i.test(String(h || '').trim());
// Normalize a brief platform label to a registry key.
function platformKey(name) {
  const k = String(name || '').toLowerCase();
  if (k.includes('insta')) return 'instagram';
  if (k.includes('tiktok')) return 'tiktok';
  if (k.includes('you')) return 'youtube';
  if (k.includes('linked')) return 'linkedin';
  if (k.includes('face') || k === 'fb' || k.includes('meta')) return 'facebook';
  if (k === 'x' || k.includes('twitter')) return 'x';
  if (k.includes('pinterest')) return 'pinterest';
  if (k.includes('reddit')) return 'reddit';
  return null;
}

// ---- Apify per-platform actor registry --------------------------------------
// Each entry: default actor id (override via setting `apify_actor_<key>`), an
// input builder from a handle/url, and a normalizer for a scraped item. These
// are widely-used public actors; swap actor ids in Settings if yours differ.
const APIFY_ACTORS = {
  instagram: {
    actor: 'apify/instagram-scraper',
    url: h => isUrl(h) ? h : `https://www.instagram.com/${stripAt(h)}/`,
    input: (url, limit) => ({ directUrls: [url], resultsType: 'details', resultsLimit: limit, addParentData: false }),
    normalize: it => `${it.username || it.fullName || it.name || 'profile'}: ${num(it.followersCount)} followers, ${num(it.postsCount)} posts`
  },
  tiktok: {
    actor: 'clockworks/free-tiktok-scraper',
    url: h => isUrl(h) ? h : `https://www.tiktok.com/@${stripAt(h)}`,
    input: (url, limit) => ({ profiles: [stripAt(url.split('@').pop())], resultsPerPage: limit }),
    normalize: it => `${it.authorMeta?.name || it.name || 'profile'}: ${num(it.authorMeta?.fans)} followers, ${num(it.authorMeta?.heart)} likes`
  },
  youtube: {
    actor: 'streamers/youtube-scraper',
    url: h => isUrl(h) ? h : `https://www.youtube.com/@${stripAt(h)}`,
    input: (url, limit) => ({ startUrls: [{ url }], maxResults: limit, maxResultsShorts: 0 }),
    normalize: it => `${it.channelName || it.title || 'channel'}: ${num(it.numberOfSubscribers)} subscribers`
  },
  facebook: {
    actor: 'apify/facebook-pages-scraper',
    url: h => isUrl(h) ? h : `https://www.facebook.com/${stripAt(h)}`,
    input: (url) => ({ startUrls: [{ url }] }),
    normalize: it => `${it.title || it.name || 'page'}: ${num(it.likes || it.followers)} followers`
  },
  linkedin: {
    actor: 'apimaestro/linkedin-company-detail',
    url: h => isUrl(h) ? h : `https://www.linkedin.com/company/${stripAt(h)}`,
    input: (url) => ({ identifier: url }),
    normalize: it => `${it.name || 'company'}: ${num(it.followerCount || it.followers)} followers`
  },
  x: {
    actor: 'apidojo/tweet-scraper',
    url: h => stripAt(h),
    input: (handle, limit) => ({ twitterHandles: [handle], maxItems: limit }),
    normalize: it => `@${it.author?.userName || it.username || 'account'}: ${num(it.author?.followers)} followers`
  },
  pinterest: {
    actor: 'epctex/pinterest-scraper',
    url: h => isUrl(h) ? h : `https://www.pinterest.com/${stripAt(h)}/`,
    input: (url, limit) => ({ startUrls: [url], maxItems: limit }),
    normalize: it => `${it.username || it.title || 'profile'}: ${num(it.followerCount)} followers`
  },
  reddit: {
    actor: 'trudax/reddit-scraper-lite',
    url: h => isUrl(h) ? h : `https://www.reddit.com/r/${stripAt(h)}/`,
    input: (url, limit) => ({ startUrls: [{ url }], maxItems: limit }),
    normalize: it => `${it.communityName || it.title || 'community'}: ${num(it.numberOfMembers || it.upVotes)} members/upvotes`
  }
};
const actorFor = key => getSetting(`apify_actor_${key}`) || (APIFY_ACTORS[key] && APIFY_ACTORS[key].actor) || '';

// Competitor ad-library observation — the paid-media equivalent of a profile
// scrape. Driven by brand/competitor names rather than handles.
const AD_LIBRARY_ACTOR = () => getSetting('apify_actor_ad_library') || 'curious_coder/facebook-ads-library-scraper';

// ---- low-level HTTP ---------------------------------------------------------
function httpJSON(opts, bodyObj, timeoutMs = 120000) {
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  return new Promise((resolve, reject) => {
    const req = https.request({ ...opts, timeout: timeoutMs, headers: {
      'Content-Type': 'application/json',
      ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
      ...(opts.headers || {})
    } }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => { try { resolve(JSON.parse(data || 'null')); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('request timed out')); });
    cancel.track(req);   // Stop destroys this request
    if (body) req.write(body);
    req.end();
  });
}

// ---- Apify: run an actor synchronously and get dataset items -----------------
async function apifyRunSync(actorId, input, timeoutMs = 120000) {
  const token = apifyToken();
  if (!token || !actorId) return [];
  const path = `/v2/acts/${actorId.replace('/', '~')}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=110`;
  const out = await httpJSON({ hostname: 'api.apify.com', path, method: 'POST' }, input, timeoutMs);
  return Array.isArray(out) ? out : (out && out.items) || [];
}

// Scrape the brand's profile for one platform given a handle/url. Returns a
// one-line summary string, or null on skip/failure.
async function scrapePlatform(key, handle, limit = 12) {
  const reg = APIFY_ACTORS[key]; const actor = actorFor(key);
  if (!reg || !actor || !handle) return null;
  const url = reg.url(handle);
  const items = await apifyRunSync(actor, reg.input(url, limit));
  if (!items.length) return null;
  return reg.normalize(items[0]);
}

// Observe live ads a brand/competitor is running (Meta Ad Library). Returns a
// short summary line, or null.
async function scrapeAdLibrary(brandName, country = 'US', limit = 25) {
  if (!apifyToken() || !brandName) return null;
  const items = await apifyRunSync(AD_LIBRARY_ACTOR(), {
    urls: [{ url: `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=${country}&q=${encodeURIComponent(brandName)}` }],
    count: limit
  });
  if (!items.length) return null;
  const fmts = {};
  for (const it of items) {
    const f = it.display_format || it.ad_creative_type || (it.videos && it.videos.length ? 'video' : 'image');
    fmts[f] = (fmts[f] || 0) + 1;
  }
  const mix = Object.entries(fmts).map(([k, v]) => `${k}×${v}`).join(', ');
  return `${items.length} live ads observed (${mix})`;
}

// ---- DataForSEO: keyword / paid-search presence ------------------------------
function dfsPost(endpoint, payload) {
  const c = dfsCreds();
  if (!c) return Promise.reject(new Error('DataForSEO not configured'));
  const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  return httpJSON({ hostname: 'api.dataforseo.com', path: endpoint, method: 'POST', headers: { Authorization: `Basic ${auth}` } }, payload, 90000)
    .then(json => {
      if (!json || json.status_code !== 20000) throw new Error(`DataForSEO: ${json && json.status_message}`);
      return json.tasks?.[0]?.result || [];
    });
}
const dfsItems = r => (r && r[0] && (r[0].items || r[0].result)) || [];

// Category keyword demand with the paid-competition signal performance planning
// actually needs: volume, competition and CPC.
async function dfsKeywordIdeas(seeds, location, limit = 25) {
  const r = await dfsPost('/v3/dataforseo_labs/google/keyword_ideas/live', [{
    keywords: seeds.filter(Boolean).slice(0, 20), location_code: location, language_code: 'en',
    limit, order_by: ['keyword_info.search_volume,desc']
  }]);
  return dfsItems(r).map(i => ({
    keyword: i.keyword,
    volume: i.keyword_info?.search_volume || 0,
    cpc: i.keyword_info?.cpc || 0,
    competition: i.keyword_info?.competition_level || i.keyword_info?.competition || ''
  })).filter(k => k.keyword).slice(0, limit);
}

// Live Google SERP — used to resolve an entity's official site when no URL is
// on the brief, and to see who actually ranks and advertises for a term.
async function serpOrganic(keyword, location = 2840, limit = 10) {
  const r = await dfsPost('/v3/serp/google/organic/live/advanced', [{
    keyword, location_code: location, language_code: 'en', depth: limit, device: 'desktop'
  }]);
  return ((r && r[0] && r[0].items) || [])
    .filter(i => i.type === 'organic')
    .map(i => ({ title: i.title, url: i.url, snippet: i.description }))
    .slice(0, limit);
}

// Domain-level ranked-keyword overview — used to size a competitor's search footprint.
async function dfsDomainOverview(domain, location) {
  if (!domain) return null;
  const host = String(domain).replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const r = await dfsPost('/v3/dataforseo_labs/google/domain_rank_overview/live', [{
    target: host, location_code: location, language_code: 'en', limit: 1
  }]);
  const m = dfsItems(r)[0]?.metrics || {};
  const org = m.organic || {}; const paid = m.paid || {};
  return {
    domain: host,
    organicKeywords: org.count || 0, organicTraffic: org.etv || 0,
    paidKeywords: paid.count || 0, paidTraffic: paid.etv || 0, paidCost: paid.estimated_paid_traffic_cost || 0
  };
}

// ---- Windsor.ai: connected account metrics -----------------------------------
// GET connectors.windsor.ai/all — returns rows across every connected source
// (GA4, Search Console, Google Ads, Meta Ads, TikTok, LinkedIn, Amazon Ads…).
async function windsorFetch(fields, datePreset = 'last_28d', opts = {}) {
  const key = windsorKey();
  if (!key) return [];
  const p = { api_key: key, date_preset: datePreset, fields: fields.join(',') };
  // Windsor honours a datasource filter; it does NOT honour account_name /
  // accounts (measured: identical unfiltered row counts), so brand scoping has
  // to happen client-side below.
  if (opts.datasource) p.datasource = opts.datasource;
  const params = new URLSearchParams(p);
  // 28 days of Search Console across every connected account is ~300k rows and
  // took 85s measured; the old 60s ceiling turned that into a silent skip.
  const json = await httpJSON({ hostname: 'connectors.windsor.ai', path: `/all?${params.toString()}`, method: 'GET' }, null, opts.timeoutMs || 180000);
  return (json && (json.data || json)) || [];
}

/* ---------------------------------------------------------------------------
   BRAND SCOPING FOR WINDSOR.

   Windsor returns EVERY connected account on the workspace in one response —
   32 of them here, across searchconsole, googleanalytics4, facebook and
   facebook_organic. This module previously pulled that whole set, summed it,
   and presented the total as the brief's brand. A plan for one brand was being
   built on the combined spend, revenue, sessions and conversions of every other
   client on the workspace. Rows are now scoped to the brand, and a brand with
   no connected account says so plainly rather than inheriting the total.
   ------------------------------------------------------------------------- */
const _wHost = u => {
  if (!u) return '';
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); }
  catch { return String(u).replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''); }
};
const normAcct = s => String(s || '')
  .toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

function brandMatcher(project) {
  const host = _wHost(project && project.url);
  const label = host.split('.')[0];
  const brandNorm = normAcct(project && project.brand);
  const tokens = brandNorm.split(' ').filter(t => t.length >= 3);
  return { host, label, brandNorm, tokens };
}

function rowMatchesBrand(row, m) {
  const ph = _wHost(row.page || row.url || '');
  if (ph && m.host && (ph === m.host || ph.endsWith('.' + m.host))) return true;
  const acct = normAcct(row.account_name || row.account || '');
  if (!acct) return false;
  if (m.label && m.label.length >= 4 && acct.replace(/ /g, '').includes(m.label)) return true;
  if (m.host && acct.includes(normAcct(m.host))) return true;
  if (m.tokens.length && m.tokens.every(t => acct.includes(t))) return true;
  return false;
}

/* The workspace-wide pull is IDENTICAL for every brand — only the filtering
   differs — so fetch it once and reuse it. */
const _windsorRawCache = new Map();
const WINDSOR_TTL_MS = 30 * 60 * 1000;

async function windsorRaw(datePreset = 'last_28d') {
  const hit = _windsorRawCache.get(datePreset);
  if (hit && (Date.now() - hit.at) < WINDSOR_TTL_MS) return hit.rows;
  const pulls = [
    windsorFetch(['datasource', 'account_name', 'page', 'query', 'impressions', 'clicks', 'position'],
      datePreset, { datasource: 'searchconsole', timeoutMs: 240000 }).catch(() => []),
    windsorFetch(['datasource', 'account_name', 'source', 'sessions', 'users', 'conversions', 'revenue'],
      datePreset, { datasource: 'googleanalytics4', timeoutMs: 120000 }).catch(() => []),
    windsorFetch(['datasource', 'account_name', 'impressions', 'clicks', 'reach', 'engagement'],
      datePreset, { datasource: 'facebook_organic', timeoutMs: 90000 }).catch(() => []),
    windsorFetch(['datasource', 'account_name', 'impressions', 'clicks', 'spend', 'reach', 'engagement', 'conversions', 'revenue'],
      datePreset, { datasource: 'facebook', timeoutMs: 90000 }).catch(() => [])
  ];
  const rows = (await Promise.all(pulls)).flat();
  _windsorRawCache.set(datePreset, { at: Date.now(), rows });
  return rows;
}

// Windsor accounts pinned on the brief by the onboarding hub, stored under the
// "windsor accounts" key of seo_accounts / ad_accounts as "name | name | id".
function pinnedAccounts(project) {
  const out = new Set();
  for (const f of ['seo_accounts', 'ad_accounts']) {
    let a = project && project[f];
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
    const v = a && typeof a === 'object' ? (a['windsor accounts'] || a.windsor_accounts) : null;
    if (!v) continue;
    for (const s of (Array.isArray(v) ? v : String(v).split('|'))) { const n = normAcct(s); if (n) out.add(n); }
  }
  return out.size ? out : null;
}
function rowIsPinned(row, pins, m) {
  if (pins.has(normAcct(row.account_name || row.account || ''))) return true;
  const u = String(row.page || row.url || '');
  if (!u || !m.host) return false;
  let ph = '';
  try { ph = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch { return false; }
  return ph === m.host || ph.endsWith('.' + m.host);
}

async function windsorScoped(project, datePreset = 'last_28d') {
  const m = brandMatcher(project);
  const rows = await windsorRaw(datePreset);
  const allAccounts = [...new Set(rows.map(r => r.account_name || r.account).filter(Boolean))];
  // Accounts pinned at onboarding win over name-guessing: when the brief names
  // its Windsor accounts, ONLY those accounts (plus Search Console pages on the
  // brand's own domain) count as this brand's first-party data.
  const pins = pinnedAccounts(project);
  const mine = rows.filter(r => pins ? rowIsPinned(r, pins, m) : rowMatchesBrand(r, m));
  const matchedAccounts = [...new Set(mine.map(r => r.account_name || r.account).filter(Boolean))];
  return { rows: mine, allAccounts, matchedAccounts, totalRows: rows.length, matcher: m, pinned: !!pins };
}

// Split by the PLATFORM that produced the row, never by referrer — searchconsole
// and googleanalytics4 answer different questions and must not be added up.
function windsorByDatasource(rows) {
  const by = {};
  for (const r of rows) {
    const ds = r.datasource || r.data_source || 'unknown';
    const b = by[ds] || (by[ds] = { impressions: 0, clicks: 0, position: 0, n: 0, sessions: 0, users: 0, conversions: 0, spend: 0, revenue: 0, reach: 0, engagement: 0 });
    b.impressions += Number(r.impressions || 0);
    b.clicks += Number(r.clicks || 0);
    if (r.position != null && r.position !== '') { b.position += Number(r.position); b.n += 1; }
    b.sessions += Number(r.sessions || 0);
    b.users += Number(r.users || r.total_users || 0);
    b.conversions += Number(r.conversions || 0);
    b.spend += Number(r.spend || 0);
    b.revenue += Number(r.revenue || 0);
    b.reach += Number(r.reach || 0);
    b.engagement += Number(r.engagement || 0);
  }
  const out = [];
  for (const [ds, b] of Object.entries(by)) {
    const bits = [];
    if (b.impressions) bits.push(`${num(b.impressions)} impressions`);
    if (b.clicks) bits.push(`${num(b.clicks)} clicks`);
    if (b.impressions) bits.push(`CTR ${((b.clicks / b.impressions) * 100).toFixed(2)}%`);
    if (b.n) bits.push(`avg position ${(b.position / b.n).toFixed(1)}`);
    if (b.sessions) bits.push(`${num(b.sessions)} sessions`);
    if (b.users) bits.push(`${num(b.users)} users`);
    if (b.conversions) bits.push(`${num(b.conversions)} conversions`);
    if (b.spend) bits.push(`${num(b.spend)} spend`);
    if (b.revenue) bits.push(`${num(b.revenue)} revenue`);
    if (b.reach) bits.push(`${num(b.reach)} reach`);
    if (b.engagement) bits.push(`${num(b.engagement)} engagement`);
    if (bits.length) out.push(`  - ${ds}: ${bits.join(' · ')}`);
  }
  return out;
}

function windsorTop(rows, keyField, limit = 30) {
  const m = {};
  for (const r of rows) {
    if ((r.datasource || r.data_source) !== 'searchconsole') continue;
    const k = r[keyField];
    if (!k) continue;
    const b = m[k] || (m[k] = { impressions: 0, clicks: 0, position: 0, n: 0 });
    b.impressions += Number(r.impressions || 0);
    b.clicks += Number(r.clicks || 0);
    if (r.position) { b.position += Number(r.position); b.n += 1; }
  }
  return Object.entries(m)
    .map(([k, b]) => ({ key: k, impressions: b.impressions, clicks: b.clicks, position: b.n ? (b.position / b.n).toFixed(1) : '' }))
    .sort((a, b) => b.impressions - a.impressions).slice(0, limit);
}
// Roll rows up per source and derive the performance metrics the agents audit on.
function windsorSummary(rows) {
  const bySource = {};
  for (const r of rows) {
    const s = r.source || r.data_source || 'source';
    const b = bySource[s] || (bySource[s] = { impressions: 0, clicks: 0, spend: 0, reach: 0, engagement: 0, conversions: 0, revenue: 0, sessions: 0 });
    b.impressions += Number(r.impressions || 0);
    b.clicks += Number(r.clicks || 0);
    b.spend += Number(r.spend || r.cost || 0);
    b.reach += Number(r.reach || 0);
    b.engagement += Number(r.engagement || r.engagements || 0);
    b.conversions += Number(r.conversions || r.total_conversions || 0);
    b.revenue += Number(r.revenue || r.conversion_value || 0);
    b.sessions += Number(r.sessions || 0);
  }
  const rate = (n, d, dp = 2) => d ? (n / d).toFixed(dp) : '—';
  return Object.entries(bySource).map(([s, b]) => {
    const ctr = b.impressions ? ((b.clicks / b.impressions) * 100).toFixed(2) + '%' : '—';
    const cpc = rate(b.spend, b.clicks);
    const cpm = b.impressions ? ((b.spend / b.impressions) * 1000).toFixed(2) : '—';
    const cpa = rate(b.spend, b.conversions);
    const roas = b.spend ? (b.revenue / b.spend).toFixed(2) : '—';
    return `  - ${s}: ${num(b.impressions)} impr · ${num(b.clicks)} clicks · CTR ${ctr} · spend ${money(b.spend)} · CPC ${cpc} · CPM ${cpm} · ${num(b.conversions)} conv · CPA ${cpa} · ROAS ${roas} · ${num(b.engagement)} eng · reach ${num(b.reach)}`;
  });
}

// ---- gather + memoize -------------------------------------------------------
const cache = new Map(); // key: `${id}:${updated_at}` → { text, sources, live }
const APIFY_MAX_PLATFORMS = 4;
const AD_LIB_MAX_BRANDS = 3;

async function gatherContext(project, progress = () => {}) {
  if (!configured()) return { text: '', sources: [], live: false };
  const key = `${project.id}:${project.updated_at || ''}`;
  if (cache.has(key)) return cache.get(key);

  const sources = [];
  const parts = [];
  const loc = locationCode(project.geography);

  // Windsor.ai — connected GA4 / Search Console / ad-account metrics. This is the
  // highest-value source for the audit agents, so it runs first.
  if (hasWindsor()) {
    try {
      progress(20, 'Pulling connected account metrics (Windsor.ai)…');
      const w = await windsorScoped(project, 'last_28d');
      if (!w.rows.length) {
        // No account on the workspace belongs to this brand. Say so — never
        // fall back to the workspace-wide total, which is other clients.
        sources.push(`Windsor.ai: NO connected account matches ${project.brand}${w.matcher.host ? ' / ' + w.matcher.host : ''} — ${w.allAccounts.length} other accounts on the workspace. First-party data unavailable for this brand.`);
      } else {
        const sum = windsorByDatasource(w.rows);
        if (sum.length) {
          parts.push(`Windsor.ai — FIRST-PARTY connected-account data (GA4 / Search Console / ad platforms) for ${project.brand} ONLY (matched accounts: ${w.matchedAccounts.join(', ')}), last 28 days, split by platform:\n${sum.join('\n')}`);
          sources.push(`Windsor.ai (${w.rows.length} of ${w.totalRows} rows scoped to ${w.matchedAccounts.length} account(s) for this brand)`);
        }
        const wq = windsorTop(w.rows, 'query');
        if (wq.length) {
          parts.push('Google Search Console — top queries for THIS brand (impressions · clicks · avg position):\n' +
            wq.map(q => `  - ${q.key}: ${num(q.impressions)} · ${num(q.clicks)} · pos ${q.position}`).join('\n'));
          sources.push(`GSC queries (${wq.length})`);
        }
      }
    } catch (e) { sources.push(`Windsor.ai: skipped (${e.message})`); }
  }
  // DataForSEO — paid-search demand, CPC and competitive search footprint.
  if (hasDFS()) {
    try {
      progress(38, 'Pulling search demand & CPC signal (DataForSEO)…');
      const seeds = [project.brand, project.category, ...(project.competitors || [])].filter(Boolean);
      const kws = await dfsKeywordIdeas(seeds, loc);
      if (kws.length) {
        parts.push('DataForSEO — category keyword demand (volume · CPC · competition):\n' +
          kws.map(k => `  - ${k.keyword}: ${num(k.volume)}/mo · CPC ${k.cpc || '?'} · ${k.competition || 'n/a'}`).join('\n'));
        sources.push(`DataForSEO keywords (${kws.length}, loc ${loc})`);
      }
    } catch (e) { sources.push(`DataForSEO keywords: skipped (${e.message})`); }
    if (project.url) {
      try {
        const ov = await dfsDomainOverview(project.url, loc);
        if (ov) {
          parts.push(`DataForSEO — ${ov.domain} search footprint: ${num(ov.organicKeywords)} organic keywords (~${num(Math.round(ov.organicTraffic))} est. monthly traffic), ${num(ov.paidKeywords)} paid keywords (~${money(Math.round(ov.paidCost))} est. monthly paid traffic cost)`);
          sources.push('DataForSEO domain overview');
        }
      } catch (e) { sources.push(`DataForSEO domain: skipped (${e.message})`); }
    }
  }

  // Apify — per-platform profile scrape, driven by the brief's social handles.
  if (hasApify()) {
    const handles = project.social_handles && typeof project.social_handles === 'object' ? project.social_handles : {};
    const targets = [];
    for (const pl of (project.platforms || [])) {
      const k = platformKey(pl);
      if (!k) continue;
      const hv = handles[k] || handles[String(pl).toLowerCase()];
      if (hv && actorFor(k)) targets.push({ k, hv, label: pl });
      if (targets.length >= APIFY_MAX_PLATFORMS) break;
    }
    if (!targets.length) {
      sources.push('Apify: token set, no matching social handles on the brief (add handles to scrape)');
    } else {
      const lines = [];
      for (const t of targets) {
        try {
          progress(55, `Scraping ${t.label} (Apify)…`);
          const s = await scrapePlatform(t.k, t.hv);
          if (s) lines.push(`  - ${t.label} → ${s}`);
        } catch (e) { lines.push(`  - ${t.label} → skipped (${e.message})`); }
      }
      if (lines.length) {
        parts.push(`Apify — brand social profiles:\n${lines.join('\n')}`);
        sources.push(`Apify profiles (${lines.length} platform${lines.length > 1 ? 's' : ''})`);
      }
    }

    // Ad-library observation for the brand + competitors — the competitor audit's
    // ground truth on what is actually running.
    try {
      const country = String(project.geography || '').toLowerCase().includes('india') ? 'IN' : 'US';
      const brands = [project.brand, ...(project.competitors || [])].filter(Boolean).slice(0, AD_LIB_MAX_BRANDS);
      const lines = [];
      for (const b of brands) {
        progress(72, `Observing live ads for ${b}…`);
        try { const s = await scrapeAdLibrary(b, country); if (s) lines.push(`  - ${b}: ${s}`); }
        catch (e) { lines.push(`  - ${b}: skipped (${e.message})`); }
      }
      if (lines.length) {
        parts.push(`Apify — Meta Ad Library observation (${country}):\n${lines.join('\n')}`);
        sources.push(`Apify ad library (${lines.length} brands)`);
      }
    } catch (e) { sources.push(`Apify ad library: skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), sources, live: parts.length > 0 };
  cache.set(key, result);
  return result;
}

module.exports = {
  hasApify, hasDFS, hasWindsor, configured, gatherContext,
  apifyRunSync, scrapePlatform, scrapeAdLibrary, dfsKeywordIdeas, dfsDomainOverview, serpOrganic,
  windsorFetch, windsorSummary, windsorScoped, windsorRaw, windsorByDatasource, windsorTop, brandMatcher, rowMatchesBrand, locationCode, platformKey, actorFor, APIFY_ACTORS
};
