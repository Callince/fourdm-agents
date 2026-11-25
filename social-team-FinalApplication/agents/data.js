// Live data-source seam. When credentials are configured, agents get real signal
// injected into their prompts:
//   • Apify   — per-platform social profile/post scraping (handle-driven)
//   • DataForSEO — SEO / SERP presence for the brand + competitors
//   • Windsor.ai — connected organic/paid social metrics across linked accounts
//   • Ahrefs — domain authority & organic traffic benchmark, brand + competitors
// Without credentials each source is skipped and agents proceed on the brief +
// Project Brain — nothing breaks either way. All four are optional and independent.
//
// The running Node app talks to these HTTP APIs directly with tokens; it does NOT
// use the Claude-session MCP tools. Configure in Settings:
//   apify_token, apify_actor_<platform> (optional overrides), dfs_login,
//   dfs_password, windsor_api_key, ahrefs_api_key
const https = require('https');
const { getSetting } = require('../db');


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
const ahrefsKey = () => getSetting('ahrefs_api_key') || sharedCred('ahrefs_api_key') || process.env.AHREFS_API_KEY || '';
function dfsCreds() {
  const login = getSetting('dfs_login') || sharedCred('dfs_login') || process.env.DATAFORSEO_LOGIN || '';
  const password = getSetting('dfs_password') || sharedCred('dfs_password') || process.env.DATAFORSEO_PASSWORD || '';
  return login && password ? { login, password } : null;
}
const hasApify = () => !!apifyToken();
const hasDFS = () => !!dfsCreds();
const hasWindsor = () => !!windsorKey();
const hasAhrefs = () => !!ahrefsKey();
const configured = () => hasApify() || hasDFS() || hasWindsor() || hasAhrefs();

const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840, 'united kingdom': 2826,
  'uk': 2826, 'canada': 2124, 'australia': 2036, 'germany': 2276, 'france': 2250,
  'singapore': 2702, 'uae': 2784, 'united arab emirates': 2784, 'japan': 2392,
  'brazil': 2076, 'spain': 2724, 'italy': 2380, 'indonesia': 2360, 'malaysia': 2458
};
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [k, v] of Object.entries(COUNTRY_LOCATIONS)) if (g.includes(k)) return v;
  return 2840;
}

// ---- helpers ----------------------------------------------------------------
const num = v => (v === 0 || v ? Number(v).toLocaleString() : '?');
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
  }
};
const actorFor = key => getSetting(`apify_actor_${key}`) || (APIFY_ACTORS[key] && APIFY_ACTORS[key].actor) || '';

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
    if (body) req.write(body);
    req.end();
  });
}

// Minimal authed GET (for connector self-tests) — returns { status, json, raw }.
function httpGet(hostname, reqPath, headers = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path: reqPath, method: 'GET', timeout: timeoutMs, headers }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { let j = null; try { j = JSON.parse(d || 'null'); } catch { /* non-JSON */ } resolve({ status: res.statusCode, json: j, raw: d }); });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('request timed out')); });
    req.end();
  });
}

// Connector self-test: probe each configured source with a cheap, authed, no-spend
// call so credential problems (e.g. a DataForSEO auth error) surface HERE, in
// Settings, instead of being silently swallowed inside an agent run. Each result:
//   { source, ok: true|false|null, detail }   (null = not configured)
async function selfTest() {
  const out = [];

  // Apify — GET /v2/users/me validates the token for free.
  if (hasApify()) {
    try {
      const r = await httpGet('api.apify.com', `/v2/users/me?token=${encodeURIComponent(apifyToken())}`);
      if (r.status === 200 && r.json && r.json.data) out.push({ source: 'Apify', ok: true, detail: `token valid (user ${r.json.data.username || r.json.data.id || 'ok'})` });
      else out.push({ source: 'Apify', ok: false, detail: `HTTP ${r.status} — ${(r.json && r.json.error && r.json.error.message) || 'token rejected'}` });
    } catch (e) { out.push({ source: 'Apify', ok: false, detail: e.message }); }
  } else out.push({ source: 'Apify', ok: null, detail: 'not configured' });

  // DataForSEO — GET /v3/appendix/user_data is a free authed endpoint; a 401/auth
  // error here is exactly the failure the user hit, now caught at config time.
  if (hasDFS()) {
    try {
      const c = dfsCreds();
      const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
      const r = await httpGet('api.dataforseo.com', '/v3/appendix/user_data', { Authorization: `Basic ${auth}` });
      const sc = r.json && r.json.status_code;
      if (r.status === 200 && sc === 20000) {
        const bal = r.json.tasks && r.json.tasks[0] && r.json.tasks[0].result && r.json.tasks[0].result[0] && r.json.tasks[0].result[0].money && r.json.tasks[0].result[0].money.balance;
        out.push({ source: 'DataForSEO', ok: true, detail: `auth valid${bal != null ? ` · balance $${bal}` : ''}` });
      } else {
        out.push({ source: 'DataForSEO', ok: false, detail: `${sc || `HTTP ${r.status}`}: ${(r.json && r.json.status_message) || 'auth rejected — re-check login + password in Settings'}` });
      }
    } catch (e) { out.push({ source: 'DataForSEO', ok: false, detail: e.message }); }
  } else out.push({ source: 'DataForSEO', ok: null, detail: 'not configured' });

  // Ahrefs — subscription limits endpoint validates the key without spending units.
  if (hasAhrefs()) {
    try {
      const r = await httpGet('api.ahrefs.com', '/v3/subscription-info/limits-and-usage', { Authorization: `Bearer ${ahrefsKey()}`, Accept: 'application/json' });
      if (r.status === 200) out.push({ source: 'Ahrefs', ok: true, detail: 'key valid' });
      else out.push({ source: 'Ahrefs', ok: false, detail: `HTTP ${r.status} — ${(r.json && (r.json.error || r.json.message)) || 'key rejected'}` });
    } catch (e) { out.push({ source: 'Ahrefs', ok: false, detail: e.message }); }
  } else out.push({ source: 'Ahrefs', ok: null, detail: 'not configured' });

  // Windsor.ai — a tiny fields fetch proves the key and shows whether any accounts
  // are actually connected (0 rows = key ok but nothing linked yet).
  if (hasWindsor()) {
    try {
      const rows = await windsorFetch(['source', 'impressions'], 'last_7d');
      out.push({ source: 'Windsor.ai', ok: true, detail: `key valid · ${rows.length} row${rows.length === 1 ? '' : 's'} in last 7d${rows.length ? '' : ' (no accounts connected yet)'}` });
    } catch (e) { out.push({ source: 'Windsor.ai', ok: false, detail: e.message }); }
  } else out.push({ source: 'Windsor.ai', ok: null, detail: 'not configured' });

  return out;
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

// ---- DataForSEO: minimal keyword/SERP presence ------------------------------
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
async function dfsKeywordIdeas(seeds, location, limit = 20) {
  const r = await dfsPost('/v3/dataforseo_labs/google/keyword_ideas/live', [{
    keywords: seeds.filter(Boolean).slice(0, 20), location_code: location, language_code: 'en',
    limit, order_by: ['keyword_info.search_volume,desc']
  }]);
  return dfsItems(r).map(i => ({ keyword: i.keyword, volume: i.keyword_info?.search_volume || 0 }))
    .filter(k => k.keyword).slice(0, limit);
}

// ---- Ahrefs: domain authority + organic traffic benchmark -------------------
// Two lightweight GET calls per domain (domain-rating, metrics) — no backlink
// lists or keyword exports, just enough for a credible authority comparison.
function ahrefsGet(path, params) {
  const key = ahrefsKey();
  if (!key) return Promise.reject(new Error('Ahrefs not configured'));
  const qs = new URLSearchParams(params).toString();
  return httpJSON({ hostname: 'api.ahrefs.com', path: `${path}?${qs}`, method: 'GET',
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, null, 60000);
}
function hostFrom(v) {
  if (!v) return '';
  const s = String(v).trim();
  try { return new URL(s.includes('://') ? s : `https://${s}`).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}
const looksLikeDomain = v => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(String(v || '').trim());
async function ahrefsOverview(target) {
  const host = hostFrom(target);
  if (!host) return null;
  const today = new Date().toISOString().slice(0, 10);
  const [dr, metrics] = await Promise.all([
    ahrefsGet('/v3/site-explorer/domain-rating', { target: host, date: today }),
    ahrefsGet('/v3/site-explorer/metrics', { target: host, date: today, mode: 'subdomains' })
  ]);
  const rating = dr && dr.domain_rating && dr.domain_rating.domain_rating;
  const m = metrics && metrics.metrics;
  if (rating == null && !m) return null;
  return {
    domain: host,
    domainRating: rating,
    orgKeywords: m && m.org_keywords,
    orgTraffic: m && m.org_traffic
  };
}

// ---- Windsor.ai: connected social metrics -----------------------------------
// GET connectors.windsor.ai/all — returns rows across every connected source.
async function windsorFetch(fields, datePreset = 'last_28d') {
  const key = windsorKey();
  if (!key) return [];
  const params = new URLSearchParams({ api_key: key, date_preset: datePreset, fields: fields.join(',') });
  const json = await httpJSON({ hostname: 'connectors.windsor.ai', path: `/all?${params.toString()}`, method: 'GET' }, null, 60000);
  return (json && (json.data || json)) || [];
}
function windsorSummary(rows) {
  const bySource = {};
  for (const r of rows) {
    const s = r.source || r.data_source || 'source';
    const b = bySource[s] || (bySource[s] = { impressions: 0, clicks: 0, spend: 0, reach: 0, engagement: 0 });
    b.impressions += Number(r.impressions || 0);
    b.clicks += Number(r.clicks || 0);
    b.spend += Number(r.spend || r.cost || 0);
    b.reach += Number(r.reach || 0);
    b.engagement += Number(r.engagement || r.engagements || 0);
  }
  return Object.entries(bySource).map(([s, b]) =>
    `  - ${s}: ${num(b.impressions)} impressions, ${num(b.clicks)} clicks, ${num(b.engagement)} engagement, spend ${num(b.spend)}`);
}

// ---- gather + memoize -------------------------------------------------------
const cache = new Map(); // key: `${id}:${updated_at}` → { text, sources, live }
const APIFY_MAX_PLATFORMS = 4;
const APIFY_MAX_COMPETITOR_CALLS = 4; // total across all competitors, not per-competitor

async function gatherContext(project, progress = () => {}) {
  if (!configured()) return { text: '', sources: [], live: false };
  const key = `${project.id}:${project.updated_at || ''}`;
  if (cache.has(key)) return cache.get(key);

  const sources = [];
  const parts = [];

  // DataForSEO — category/brand search presence.
  if (hasDFS()) {
    try {
      progress(18, 'Pulling SEO/SERP signal (DataForSEO)…');
      const loc = locationCode(project.geography);
      const seeds = [project.brand, project.category, ...(project.competitors || [])].filter(Boolean);
      const kws = await dfsKeywordIdeas(seeds, loc);
      if (kws.length) {
        parts.push('DataForSEO — top category keywords by search volume:\n' +
          kws.map(k => `  - ${k.keyword} (${num(k.volume)}/mo)`).join('\n'));
        sources.push(`DataForSEO (${kws.length} keywords, loc ${loc})`);
      }
    } catch (e) { sources.push(`DataForSEO: skipped (${e.message})`); }
  }

  // Ahrefs — domain authority & organic traffic benchmark for brand + competitors.
  if (hasAhrefs()) {
    try {
      progress(30, 'Pulling domain authority benchmark (Ahrefs)…');
      const targets = [];
      if (project.url) targets.push({ label: project.brand || 'Brand', input: project.url });
      for (const c of (project.competitors || [])) {
        if (looksLikeDomain(c)) targets.push({ label: c, input: c });
      }
      const lines = [];
      for (const t of targets.slice(0, 4)) {
        try {
          const o = await ahrefsOverview(t.input);
          if (o) lines.push(`  - ${t.label} (${o.domain}) → DR ${o.domainRating ?? 'n/a'}, ${num(o.orgKeywords || 0)} organic keywords, ${num(o.orgTraffic || 0)} est. monthly organic traffic`);
        } catch (e) { lines.push(`  - ${t.label} → skipped (${e.message})`); }
      }
      if (lines.length) {
        parts.push(`Ahrefs — domain authority & organic traffic benchmark:\n${lines.join('\n')}`);
        sources.push(`Ahrefs (${lines.length} domain${lines.length > 1 ? 's' : ''})`);
      }
    } catch (e) { sources.push(`Ahrefs: skipped (${e.message})`); }
  }

  // Apify — per-platform profile scrape, driven by the brief's social handles.
  if (hasApify()) {
    const handles = project.social_handles && typeof project.social_handles === 'object' ? project.social_handles : {};
    const targets = [];
    for (const pl of (project.platforms || [])) {
      const k = platformKey(pl);
      if (!k) continue;
      // find a handle whose key matches this platform (e.g. "instagram")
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
          progress(45, `Scraping ${t.label} (Apify)…`);
          const s = await scrapePlatform(t.k, t.hv);
          if (s) { lines.push(`  - ${t.label} → ${s}`); }
        } catch (e) { lines.push(`  - ${t.label} → skipped (${e.message})`); }
      }
      if (lines.length) {
        parts.push(`Apify — brand social profiles:\n${lines.join('\n')}`);
        sources.push(`Apify (${lines.length} platform${lines.length > 1 ? 's' : ''})`);
      }
    }

    // Competitor profiles — same actor registry, driven by handles found via
    // /api/handles/lookup (or entered manually) on the brief. Capped tightly
    // since this scrapes multiple external profiles per run.
    const compHandles = project.competitor_handles && typeof project.competitor_handles === 'object' ? project.competitor_handles : {};
    const compNames = Object.keys(compHandles).filter(n => (project.competitors || []).some(c => String(c).toLowerCase() === n.toLowerCase()));
    if (compNames.length) {
      const compTargets = [];
      for (const name of compNames) {
        for (const [k, hv] of Object.entries(compHandles[name] || {})) {
          if (hv && actorFor(k)) compTargets.push({ name, k, hv, label: `${name} · ${k}` });
          if (compTargets.length >= APIFY_MAX_COMPETITOR_CALLS) break;
        }
        if (compTargets.length >= APIFY_MAX_COMPETITOR_CALLS) break;
      }
      if (compTargets.length) {
        const lines = [];
        for (const t of compTargets) {
          try {
            progress(55, `Scraping ${t.label} (Apify)…`);
            const s = await scrapePlatform(t.k, t.hv);
            if (s) lines.push(`  - ${t.label} → ${s}`);
          } catch (e) { lines.push(`  - ${t.label} → skipped (${e.message})`); }
        }
        if (lines.length) {
          parts.push(`Apify — competitor social profiles:\n${lines.join('\n')}`);
          sources.push(`Apify competitors (${lines.length} profile${lines.length > 1 ? 's' : ''})`);
        }
      }
    }
  }

  // Windsor.ai — connected account metrics.
  if (hasWindsor()) {
    try {
      progress(72, 'Pulling connected metrics (Windsor.ai)…');
      const rows = await windsorFetch(['source', 'date', 'impressions', 'clicks', 'spend', 'reach', 'engagement'], 'last_28d');
      const sum = windsorSummary(rows);
      if (sum.length) {
        parts.push(`Windsor.ai — connected accounts (last 28 days):\n${sum.join('\n')}`);
        sources.push(`Windsor.ai (${rows.length} rows)`);
      }
    } catch (e) { sources.push(`Windsor.ai: skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), sources, live: parts.length > 0 };
  cache.set(key, result);
  return result;
}

module.exports = {
  hasApify, hasDFS, hasWindsor, hasAhrefs, configured, gatherContext, selfTest,
  apifyRunSync, scrapePlatform, dfsKeywordIdeas, windsorFetch, windsorSummary, ahrefsOverview,
  locationCode, platformKey, actorFor, APIFY_ACTORS
};
