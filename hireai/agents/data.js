// Live data seam — the HTTP layer every crawler and talent source sits on.
//
// Credentials are read from Settings (or the environment). Nothing here is
// mandatory: with no credentials the agents still run on the mandate + Project
// Brain + attached context files, they simply lose the primary source material.
//
//   • Apify      — the crawler for everything: LinkedIn people search and
//                  profiles, company pages, job portals, the open web, SERPs
//   • DataForSEO — optional SERP / search-demand signal for talent-market reads
//
// The running Node app talks to these HTTP APIs directly with tokens; it does
// NOT use the Claude-session MCP tools.
const https = require('https');
const { getSetting } = require('../db');
const cancel = require('./cancel');
const net = require('./net');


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
function dfsCreds() {
  const login = getSetting('dfs_login') || sharedCred('dfs_login') || process.env.DATAFORSEO_LOGIN || '';
  const password = getSetting('dfs_password') || sharedCred('dfs_password') || process.env.DATAFORSEO_PASSWORD || '';
  return login && password ? { login, password } : null;
}
const hasApify = () => !!apifyToken();
const hasDFS = () => !!dfsCreds();
const configured = () => hasApify() || hasDFS();

const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840, 'united kingdom': 2826,
  'uk': 2826, 'canada': 2124, 'australia': 2036, 'germany': 2276, 'france': 2250,
  'singapore': 2702, 'uae': 2784, 'united arab emirates': 2784, 'dubai': 2784, 'japan': 2392,
  'brazil': 2076, 'spain': 2724, 'italy': 2380, 'indonesia': 2360, 'malaysia': 2458,
  'saudi': 2682, 'philippines': 2608, 'vietnam': 2704, 'thailand': 2764, 'nigeria': 2566,
  'hong kong': 2344, 'kenya': 2404, 'south africa': 2710
};
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [k, v] of Object.entries(COUNTRY_LOCATIONS)) if (g.includes(k)) return v;
  return 2840;
}
// Two-letter country for SERP / ad-library style calls.
function countryCode(geo) {
  const g = String(geo || '').toLowerCase();
  if (/india|bengaluru|bangalore|mumbai|delhi|ncr|hyderabad|chennai|pune|kolkata|gurgaon|noida/.test(g)) return 'in';
  if (/singapore/.test(g)) return 'sg';
  if (/uae|dubai|abu dhabi/.test(g)) return 'ae';
  if (/united kingdom|london|\buk\b/.test(g)) return 'gb';
  if (/australia|sydney|melbourne/.test(g)) return 'au';
  if (/canada|toronto/.test(g)) return 'ca';
  if (/philippines|manila/.test(g)) return 'ph';
  if (/malaysia|kuala lumpur/.test(g)) return 'my';
  if (/indonesia|jakarta/.test(g)) return 'id';
  return 'us';
}

// ---- HTTP -------------------------------------------------------------------
// Pooled keep-alive: a crawl fires dozens of calls at api.apify.com, and paying
// for a fresh TLS handshake on every one is latency for nothing.
const keepAlive = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 16, timeout: 120000 });
function httpJSON(opts, payload, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const headers = { Accept: 'application/json', ...(opts.headers || {}) };
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
    const req = https.request({ agent: keepAlive, ...opts, headers, timeout: timeoutMs }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}: ${d.slice(0, 200)}`));
        try { resolve(d ? JSON.parse(d) : null); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    cancel.track(req);            // Stop destroys this request
    if (body) req.write(body);
    req.end();
  });
}

// ---- Apify ------------------------------------------------------------------
// Run an actor synchronously and return its dataset items. `timeout=110` keeps
// the Apify side under its own sync ceiling; the client timeout is longer so a
// slow-but-alive run is not killed from this end first.
async function apifyRunSync(actorId, input, timeoutMs = 180000) {
  const token = apifyToken();
  if (!token || !actorId) return [];
  const path = `/v2/acts/${String(actorId).replace('/', '~')}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=170`;
  const out = await net.withNetworkRetry(
    () => httpJSON({ hostname: 'api.apify.com', path, method: 'POST' }, input, timeoutMs),
    { label: `Apify ${actorId}` });
  return Array.isArray(out) ? out : (out && out.items) || [];
}

// ---- DataForSEO (optional talent-market search signal) -----------------------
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

// Search demand around a role — a proxy for how hot the talent market is.
async function dfsSearchDemand(terms, geo) {
  if (!hasDFS() || !terms.length) return '';
  try {
    const res = await dfsPost('/v3/keywords_data/google_ads/search_volume/live', [{
      keywords: terms.slice(0, 12), location_code: locationCode(geo), language_code: 'en'
    }]);
    const rows = (res || []).filter(r => r && r.keyword);
    if (!rows.length) return '';
    return rows.slice(0, 12)
      .map(r => `  - "${r.keyword}": ${r.search_volume ?? '?'} searches/mo, competition ${r.competition ?? '?'}`)
      .join('\n');
  } catch { return ''; }
}

// Who ranks for a talent-market query — reveals the aggregators, salary sites
// and employer-review pages worth reading.
async function dfsSerp(query, geo) {
  if (!hasDFS() || !query) return '';
  try {
    const res = await dfsPost('/v3/serp/google/organic/live/advanced', [{
      keyword: query, location_code: locationCode(geo), language_code: 'en', depth: 10
    }]);
    const items = res?.[0]?.items || [];
    if (!items.length) return '';
    return items.filter(i => i.type === 'organic').slice(0, 10)
      .map(i => `  - ${i.title} — ${i.url}`).join('\n');
  } catch { return ''; }
}

// ---- assembled market context ------------------------------------------------
// A compact, live signal block appended to every agent prompt when credentials
// exist. Deliberately small: the heavy source material comes from crawlers.js
// and talent.js, this is the numeric backdrop.
async function gatherContext(m, progress = () => {}) {
  if (!configured()) return { text: '', sources: [] };
  const parts = [], sources = [];
  const geo = (m.locations || []).join(', ');
  const role = m.role_title || '';

  if (hasDFS() && role) {
    progress(19, 'Reading talent-market search demand…');
    const demand = await dfsSearchDemand([
      `${role} jobs`, `${role} salary`, `${role} jobs ${geo}`.trim(),
      `${role} ${m.company}`.trim(), `${m.company} careers`
    ].filter(Boolean), geo);
    if (demand) { parts.push(`TALENT-MARKET SEARCH DEMAND (DataForSEO, ${geo || 'default geo'}):\n${demand}`); sources.push('DataForSEO: search demand'); }

    const q = `${role} salary ${geo}`.trim();
    const serp = await dfsSerp(q, geo);
    if (serp) { parts.push(`WHO RANKS FOR "${q}" — the salary and employer-review sources worth reading:\n${serp}`); sources.push('DataForSEO: SERP'); }
  }

  return { text: parts.join('\n\n'), sources };
}

module.exports = {
  hasApify, hasDFS, configured, gatherContext,
  apifyRunSync, httpJSON, dfsPost, dfsSearchDemand, dfsSerp,
  locationCode, countryCode, apifyToken
};
