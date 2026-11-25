// Every external data source influencer++ reads, behind one module.
//
//   Apify       — Instagram (hashtag, search, profile), TikTok, YouTube,
//                 Facebook pages/posts and Google results-page actors. Every run
//                 is metered (its real usageTotalUsd) into the usage table.
//   YouTube API — Data API v3 with a plain key (no OAuth): search, channel
//                 statistics + country, uploads, video stats incl. the paid
//                 product placement flag, and comment threads.
//   Meta Graph  — Instagram Business Discovery with YOUR business token (no
//                 creator login): a second, official read of a creator's
//                 followers and recent media.
//   DataForSEO  — YouTube and Google results pages (optional route).
//   FX          — open.er-api.com daily rates (no key) to price in any currency.
//
// Every call is cached with a TTL. A source that is not configured returns null —
// callers record that as a gap, never as a zero.
const keys = require('./keys');
const db = require('../db');
const { request, cached, sleep } = require('./http');
const meter = require('./meter');

const DAY = 864e5;
const health = {};
const PERMANENT = /payment required|insufficient|balance|not authorized|unauthori[sz]ed|invalid api key|api key not valid|quota|monthly usage hard limit/i;
function trip(name, e) { if (PERMANENT.test(String(e && e.message))) health[name] = { ok: false, detail: e.message, at: Date.now() }; }

/* ============================================================================
   APIFY — start → poll → dataset, with a concurrency gate (account memory is
   shared by parallel runs) and the run's real cost recorded.
   ==========================================================================*/
const gate = { active: 0, queue: [] };
const MAX_PARALLEL = () => Math.max(1, Number(db.getSetting('apify_parallel')) || 6);
async function slot(fn) {
  if (gate.active >= MAX_PARALLEL()) await new Promise(r => gate.queue.push(r));
  gate.active++;
  try { return await fn(); } finally { gate.active--; const n = gate.queue.shift(); if (n) n(); }
}

async function apifyRun(actor, input, { capMs = 300000, limit = 1000, ttl = DAY, memory = 2048, runId = null, what = '', cancel = null } = {}) {
  const token = keys.get('apify_token');
  if (!token) return null;
  if (health.apify && health.apify.ok === false) throw new Error(`Apify unavailable: ${health.apify.detail}`);
  let fresh = false;
  const got = await cached('apify', [actor, input, limit], ttl, () => slot(async () => {
    fresh = true;
    const base = 'https://api.apify.com/v2', t = encodeURIComponent(token);
    const t0 = Date.now();
    const start = await request(`${base}/acts/${actor.replace('/', '~')}/runs?token=${t}&memory=${memory}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: input, timeoutMs: 60000 });
    const run = start.json && start.json.data;
    if (!run) { const e = new Error(`Apify ${actor}: could not start (${start.status} ${((start.json || {}).error || {}).message || ''})`); trip('apify', e); throw e; }
    let st = run;
    while (!/SUCCEEDED|FAILED|ABORTED|TIMED-OUT/.test(st.status)) {
      if (Date.now() - t0 > capMs || (cancel && cancel.cancelled)) {
        await request(`${base}/actor-runs/${run.id}/abort?token=${t}`, { method: 'POST', timeoutMs: 30000 }).catch(() => {});
        break;
      }
      await sleep(4000);
      const s = await request(`${base}/actor-runs/${run.id}?token=${t}`, { timeoutMs: 30000 }).catch(() => null);
      if (s && s.json && s.json.data) st = s.json.data;
    }
    const d = await request(`${base}/datasets/${run.defaultDatasetId}/items?clean=true&limit=${limit}&token=${t}`, { timeoutMs: 120000 });
    const items = Array.isArray(d.json) ? d.json : [];
    // The cost the run actually billed (pay-per-result events + compute).
    let usd = 0;
    try { const f = await request(`${base}/actor-runs/${run.id}?token=${t}`, { timeoutMs: 20000 }); usd = Number((f.json && f.json.data && f.json.data.usageTotalUsd) || 0); } catch { /* best effort */ }
    meter.log({ runId, source: 'apify', what: what || actor, items: items.length, usd, ms: Date.now() - t0, kind: 'data', model: actor });
    return items;
  }));
  if (!fresh) meter.log({ runId, source: 'apify', what: `${what || actor} (fetched within the last day — reused, not billed again)`, items: (got || []).length, usd: 0, kind: 'data', model: actor, reused: true });
  return got;
}

// Google results pages through Apify. `queries` is ONE string, one query per line.
async function googleSerp(queries, { country = 'us', lang = 'en', pages = 1, runId, what = 'google results' } = {}) {
  if (!queries.length) return [];
  const rows = await apifyRun('apify/google-search-scraper', { queries: queries.join('\n'), countryCode: country, languageCode: lang, maxPagesPerQuery: pages, mobileResults: false, saveHtmlToKeyValueStore: false },
    { runId, what, limit: queries.length * pages + 5, memory: 1024 });
  return (rows || []).map(r => ({ query: ((r.searchQuery || {}).term || ''), results: (r.organicResults || []).map(o => ({ url: o.url, title: o.title || '', description: o.description || '' })) }));
}

/* ============================================================================
   YOUTUBE DATA API v3 (key only). Quota: search = 100 units, list calls = 1.
   ==========================================================================*/
const YT = 'https://www.googleapis.com/youtube/v3';
async function ytGet(endpoint, params, ttl = DAY) {
  const key = keys.get('youtube_api_key');
  if (!key) return null;
  if (health.youtube && health.youtube.ok === false) throw new Error(`YouTube API unavailable: ${health.youtube.detail}`);
  return cached('yt', [endpoint, params], ttl, async () => {
    const qs = new URLSearchParams({ ...params, key }).toString();
    const r = await request(`${YT}/${endpoint}?${qs}`, { timeoutMs: 30000, retries: 2 });
    if (r.status !== 200) { const e = new Error(`YouTube ${endpoint}: ${((r.json || {}).error || {}).message || 'HTTP ' + r.status}`); trip('youtube', e); throw e; }
    meter.log({ source: 'youtube-api', what: `YouTube API ${endpoint} (${endpoint === 'search' ? 100 : 1} quota units, free)`, items: ((r.json || {}).items || []).length, usd: 0, kind: 'data' });
    return r.json;
  });
}
const youtube = {
  // Videos about the topic in the market → the channels that make them.
  async searchVideos(q, { regionCode, lang, max = 50, order = 'relevance', after } = {}) {
    const out = []; let pageToken = '';
    for (let i = 0; i < Math.ceil(max / 50); i++) {
      const j = await ytGet('search', { part: 'snippet', type: 'video', q, maxResults: 50, order, ...(regionCode ? { regionCode: regionCode.toUpperCase() } : {}), ...(lang ? { relevanceLanguage: lang } : {}), ...(after ? { publishedAfter: after } : {}), ...(pageToken ? { pageToken } : {}) });
      if (!j) return null;
      out.push(...(j.items || []).map(x => ({ videoId: x.id.videoId, channelId: x.snippet.channelId, channel: x.snippet.channelTitle, title: x.snippet.title, query: q })));
      pageToken = j.nextPageToken; if (!pageToken) break;
    }
    return out;
  },
  async searchChannels(q, { regionCode, lang, max = 50 } = {}) {
    const j = await ytGet('search', { part: 'snippet', type: 'channel', q, maxResults: Math.min(50, max), ...(regionCode ? { regionCode: regionCode.toUpperCase() } : {}), ...(lang ? { relevanceLanguage: lang } : {}) });
    return j ? (j.items || []).map(x => ({ channelId: x.snippet.channelId || x.id.channelId, channel: x.snippet.channelTitle, query: q })) : null;
  },
  async channels(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await ytGet('channels', { part: 'snippet,statistics,brandingSettings,topicDetails,contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 }, 3 * DAY);
      if (!j) return null;
      out.push(...(j.items || []));
    }
    return out;
  },
  async uploads(playlistId, max = 15) {
    const j = await ytGet('playlistItems', { part: 'contentDetails', playlistId, maxResults: Math.min(50, max) });
    return j ? (j.items || []).map(x => x.contentDetails.videoId) : [];
  },
  async videos(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await ytGet('videos', { part: 'snippet,statistics,contentDetails,paidProductPlacementDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
      if (!j) return null;
      out.push(...(j.items || []));
    }
    return out;
  },
  async comments(videoId, max = 40) {
    try { const j = await ytGet('commentThreads', { part: 'snippet', videoId, maxResults: Math.min(100, max), order: 'relevance', textFormat: 'plainText' }); return j ? (j.items || []).map(x => x.snippet.topLevelComment.snippet.textDisplay) : []; }
    catch { return []; }   // comments disabled on the video
  }
};

/* ============================================================================
   META GRAPH — Instagram Business Discovery (your own business token).
   ==========================================================================*/
async function igBusinessDiscovery(username) {
  const token = keys.get('meta_access_token'), me = keys.get('meta_ig_user_id');
  if (!token || !me) return null;
  return cached('igbd', [username], 3 * DAY, async () => {
    const fields = `business_discovery.username(${username}){username,name,biography,website,followers_count,follows_count,media_count,media.limit(25){caption,like_count,comments_count,timestamp,media_type,media_product_type,permalink}}`;
    const r = await request(`https://graph.facebook.com/v21.0/${me}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`, { timeoutMs: 30000, retries: 1 });
    if (r.status !== 200) { const msg = ((r.json || {}).error || {}).message || `HTTP ${r.status}`; if (/token|session|permission/i.test(msg)) trip('meta', new Error('not authorized: ' + msg)); return { error: msg }; }
    return (r.json || {}).business_discovery || null;
  });
}

/* ============================================================================
   DATAFORSEO — YouTube results pages (optional, when no YouTube key).
   ==========================================================================*/
async function dfsYoutube(keyword, locationCode, lang = 'en', depth = 40) {
  const c = keys.dfsCreds();
  if (!c) return null;
  return cached('dfs-yt', [keyword, locationCode, lang, depth], DAY, async () => {
    const r = await request('https://api.dataforseo.com/v3/serp/youtube/organic/live/advanced', { method: 'POST', timeoutMs: 120000,
      headers: { Authorization: `Basic ${Buffer.from(`${c.login}:${c.password}`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: [{ keyword, location_code: locationCode, language_code: lang, device: 'desktop', block_depth: depth }] });
    const task = ((r.json || {}).tasks || [])[0] || {};
    if (task.status_code && task.status_code >= 40000) { const e = new Error(`DataForSEO: ${task.status_message}`); trip('dataforseo', e); throw e; }
    meter.log({ source: 'dataforseo', what: 'YouTube results page', items: 1, usd: Number(task.cost || 0), kind: 'data' });
    return (((task.result || [])[0] || {}).items || []).filter(i => i.type === 'youtube_video').map(i => ({ videoId: i.video_id, channelId: i.channel_id, channel: i.channel_name, title: i.title, views: i.views_count, query: keyword }));
  });
}

/* ============================================================================
   FX — live daily rates, USD base.
   ==========================================================================*/
const FX_FALLBACK = { USD: 1, EUR: 0.92, GBP: 0.78, INR: 84, AED: 3.67, SAR: 3.75, SGD: 1.34, AUD: 1.52, CAD: 1.37 };
async function fx() {
  try {
    return await cached('fx', ['USD'], 12 * 36e5, async () => {
      const r = await request('https://open.er-api.com/v6/latest/USD', { timeoutMs: 15000, retries: 1 });
      if (!r.json || r.json.result !== 'success') throw new Error('fx unavailable');
      return { rates: r.json.rates, at: r.json.time_last_update_utc, source: 'open.er-api.com' };
    });
  } catch { return { rates: FX_FALLBACK, at: null, source: 'built-in fallback rates' }; }
}
async function toUSD(amount, currency) { const f = await fx(); const r = f.rates[String(currency || 'USD').toUpperCase()]; return r ? amount / r : amount; }

/* Google's public query-suggestion endpoint — seeds for hashtags / searches. */
async function googleSuggest(q, hl = 'en', gl = 'us') {
  return cached('suggest', [q, hl, gl], 7 * DAY, async () => {
    const r = await request(`https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(q)}`, { timeoutMs: 15000, retries: 1 });
    return Array.isArray(r.json) && Array.isArray(r.json[1]) ? r.json[1].map(x => String(x).toLowerCase()) : [];
  }).catch(() => []);
}

/* ============================================================================
   LIVE CONNECTION TESTS — "configured" is not "working"
   ==========================================================================*/
async function probe(name, fn) {
  const t0 = Date.now();
  try { const r = await fn(); return { name, ok: r.ok !== false, detail: r.detail || '', ms: Date.now() - t0 }; }
  catch (e) { return { name, ok: false, detail: e.message, ms: Date.now() - t0 }; }
}
const TESTS = {
  openrouter: async () => {
    const k = keys.get('openrouter_key'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${k}` }, timeoutMs: 20000, retries: 1 });
    if (r.status !== 200) return { ok: false, detail: (r.json && r.json.error && r.json.error.message) || `HTTP ${r.status}` };
    const d = r.json.data || {};
    return { ok: true, detail: `key "${d.label || 'unnamed'}" · used $${Number(d.usage || 0).toFixed(2)}${d.limit ? ` of $${d.limit}` : ''}` };
  },
  anthropic: async () => {
    const k = keys.get('anthropic_key'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request('https://api.anthropic.com/v1/models?limit=50', { headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' }, timeoutMs: 20000, retries: 1 });
    if (r.status !== 200) return { ok: false, detail: (r.json && r.json.error && r.json.error.message) || `HTTP ${r.status}` };
    const ids = (r.json.data || []).map(m => m.id);
    return { ok: true, detail: `${ids.length} models · ${ids.filter(i => /sonnet/.test(i)).slice(0, 2).join(', ')}` };
  },
  apify: async () => {
    const k = keys.get('apify_token'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(k)}`, { timeoutMs: 20000, retries: 1 });
    if (r.status !== 200) return { ok: false, detail: `HTTP ${r.status}` };
    const u = r.json.data, lim = await request(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(k)}`, { timeoutMs: 20000, retries: 0 }).catch(() => null);
    const L = lim && lim.json && lim.json.data, used = L ? Number(L.current && L.current.monthlyUsageUsd || 0) : null, cap = L ? Number(L.limits && L.limits.maxMonthlyUsageUsd || 0) : null;
    return { ok: !(cap && used >= cap), detail: `user ${u.username} · plan ${(u.plan || {}).id || '?'}${used != null ? ` · this month $${used.toFixed(2)}${cap ? ` of $${cap}` : ''}` : ''}` };
  },
  youtube: async () => {
    const k = keys.get('youtube_api_key'); if (!k) return { ok: false, detail: 'not set (YouTube then comes from Apify)' };
    const r = await request(`${YT}/channels?part=id&id=UC_x5XG1OV2P6uZZ5FSM9Ttw&key=${encodeURIComponent(k)}`, { timeoutMs: 20000, retries: 1 });
    return r.status === 200 ? { ok: true, detail: 'key accepted · 10,000 quota units/day' } : { ok: false, detail: ((r.json || {}).error || {}).message || `HTTP ${r.status}` };
  },
  meta: async () => {
    const k = keys.get('meta_access_token'), me = keys.get('meta_ig_user_id'); if (!k || !me) return { ok: false, detail: 'not set (optional — Instagram then comes from Apify only)' };
    const r = await request(`https://graph.facebook.com/v21.0/${me}?fields=username,followers_count&access_token=${encodeURIComponent(k)}`, { timeoutMs: 20000, retries: 1 });
    return r.status === 200 ? { ok: true, detail: `business account @${r.json.username}` } : { ok: false, detail: ((r.json || {}).error || {}).message || `HTTP ${r.status}` };
  },
  dataforseo: async () => {
    const c = keys.dfsCreds(); if (!c) return { ok: false, detail: 'not set (optional)' };
    const r = await request('https://api.dataforseo.com/v3/appendix/user_data', { headers: { Authorization: `Basic ${Buffer.from(`${c.login}:${c.password}`).toString('base64')}` }, timeoutMs: 20000, retries: 1 });
    const j = r.json || {};
    if (j.status_code !== 20000) return { ok: false, detail: j.status_message || `HTTP ${r.status}` };
    const bal = Number((((j.tasks || [])[0] || {}).result || [])[0]?.money?.balance || 0);
    return { ok: bal > 0, detail: `balance $${bal.toFixed(2)}` };
  }
};
async function testAll(only) {
  const names = only ? [].concat(only) : Object.keys(TESTS);
  const out = await Promise.all(names.map(n => probe(n, TESTS[n])));
  for (const r of out) if (!/not set/.test(r.detail)) health[r.name] = { ok: r.ok, detail: r.detail, at: Date.now() };
  return Object.fromEntries(out.map(r => [r.name, r]));
}
function available() {
  const up = n => !(health[n] && health[n].ok === false);
  return {
    apify: keys.has('apify_token') && up('apify'), youtube: keys.has('youtube_api_key') && up('youtube'), meta: keys.has('meta_access_token') && keys.has('meta_ig_user_id') && up('meta'),
    dfs: !!keys.dfsCreds() && up('dataforseo'), openrouter: keys.has('openrouter_key') && up('openrouter'), anthropic: keys.has('anthropic_key') && up('anthropic')
  };
}

module.exports = { apifyRun, googleSerp, youtube, igBusinessDiscovery, dfsYoutube, fx, toUSD, googleSuggest, testAll, TESTS, available, health };
