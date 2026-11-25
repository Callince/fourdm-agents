// Live data-source seam for the SEO network. When credentials are configured,
// agents get real SEO signal injected into their prompts:
//
//   • Apify      — THE MASTER SCRAPER. Every page, SERP and open-web document the
//                  network reasons about is pulled through Apify (see crawlers.js).
//   • DataForSEO — keywords, SERPs (Google + Bing), ranked keywords, competitor
//                  domains, backlinks, spam score, on-page/Lighthouse.
//   • Ahrefs     — domain rating, backlink stats, organic keywords, referring
//                  domains, keyword difficulty/volume.
//   • Semrush    — cross-check layer: domain ranks, organic positions, backlink
//                  overview, competitor set.
//   • Windsor.ai — connected Google Search Console + GA4 for the brand.
//   • WordPress  — the live backend (REST) for the WordPress audit agent.
//
// Without credentials each source is skipped and agents proceed on the brief +
// Project Brain + context files — nothing breaks either way.
//
// The running Node app talks to these HTTP APIs directly with tokens; it does NOT
// use the Claude-session MCP tools. Configure everything in Settings.
const https = require('https');
const { getSetting } = require('../db');
const { mapLimit, LIMITS, singleFlight } = require('./pool');
let _db = null;
const dbHandle = () => (_db || (_db = require('../db').db));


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
const apifyToken  = () => getSetting('apify_token')   || sharedCred('apify_token') || process.env.APIFY_TOKEN   || '';
const windsorKey  = () => getSetting('windsor_api_key') || sharedCred('windsor_api_key') || process.env.WINDSOR_API_KEY || '';
// Ahrefs API v3 authenticates with a BEARER TOKEN only — the account login and
// password sign in to the web app and carry no API rights. Both are still stored
// (below) because the account they belong to is what the token is issued
// against, and having them on file with the workspace is useful; but only the
// token is ever sent to the API, and the UI says so rather than implying that
// filling in a password will make anything connect.
const ahrefsToken = () => (getSetting('ahrefs_api_key') || sharedCred('ahrefs_api_key') || getSetting('ahrefs_token') || sharedCred('ahrefs_token') || process.env.AHREFS_API_KEY || '').trim();
const ahrefsLogin = () => (getSetting('ahrefs_login') || sharedCred('ahrefs_login') || process.env.AHREFS_LOGIN || '').trim();
const ahrefsPassword = () => (getSetting('ahrefs_password') || sharedCred('ahrefs_password') || process.env.AHREFS_PASSWORD || '').trim();
const semrushKey  = () => getSetting('semrush_key')   || sharedCred('semrush_key') || process.env.SEMRUSH_API_KEY || '';
// DataForSEO authenticates with HTTP Basic using a LOGIN ID (the account email)
// and an API KEY (the API password shown in the dashboard, which is NOT the
// password used to sign in to the website — the commonest reason a key that
// "looks right" returns 401).
//
// Three input shapes are accepted so a paste from any part of their dashboard
// works: the two fields separately, "login:key" pasted into either field, or the
// base64 Basic-auth token DataForSEO shows in its cURL examples.
function dfsCreds() {
  let login = (getSetting('dfs_login') || sharedCred('dfs_login') || process.env.DATAFORSEO_LOGIN || '').trim();
  let key = (getSetting('dfs_api_key') || sharedCred('dfs_api_key') || getSetting('dfs_password') || sharedCred('dfs_password') || process.env.DATAFORSEO_API_KEY || process.env.DATAFORSEO_PASSWORD || '').trim();

  // "login:key" pasted into either box.
  const splitPair = s => {
    const i = s.indexOf(':');
    return i > 0 ? { login: s.slice(0, i).trim(), key: s.slice(i + 1).trim() } : null;
  };
  if (!key && login) { const p = splitPair(login); if (p) ({ login, key } = p); }
  if (key && !login) { const p = splitPair(key); if (p) ({ login, key } = p); }
  if (login && key && key.includes(':')) { const p = splitPair(key); if (p && p.login === login) key = p.key; }

  // A base64 Basic token pasted in place of the key. DataForSEO's own cURL
  // examples show the credentials ALREADY base64-encoded, so that blob is what
  // people copy — and they paste it while ALSO filling in the login field.
  // This must therefore NOT be gated on the login being empty: that gate meant
  // a filled-in login + a base64 blob sent the blob itself as the password, and
  // every single call came back 401 "not authorized" with credentials that were
  // in fact correct. The decoded pair always wins, because a blob that decodes
  // to "<email>:<key>" IS the credential; the login box is only a hint.
  if (key && key.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(key)) {
    try {
      const dec = Buffer.from(key, 'base64').toString('utf8');
      const p = splitPair(dec);
      // Only accept the decode when it yields a printable "<email>:<secret>" —
      // otherwise a plain key that happens to be base64-shaped gets mangled.
      if (p && /@/.test(p.login) && p.key && /^[\x20-\x7e]+$/.test(dec)) ({ login, key } = p);
    } catch { /* not base64 — leave as-is */ }
  }
  return login && key ? { login, password: key } : null;
}
function wpCreds() {
  const base = (getSetting('wp_url') || sharedCred('wp_url') || process.env.WP_URL || '').replace(/\/+$/, '');
  const user = getSetting('wp_user') || sharedCred('wp_user') || process.env.WP_USER || '';
  const pass = getSetting('wp_app_password') || sharedCred('wp_app_password') || process.env.WP_APP_PASSWORD || '';
  return base && user && pass ? { base, user, pass } : null;
}

const hasApify   = () => !!apifyToken();
const hasDFS     = () => !!dfsCreds();
const hasWindsor = () => !!windsorKey();
const hasAhrefs  = () => !!ahrefsToken();
const hasSemrush = () => !!semrushKey();
const hasWP      = () => !!wpCreds();
const configured = () => hasApify() || hasDFS() || hasWindsor() || hasAhrefs() || hasSemrush() || hasWP();

// ---- locale mapping ----------------------------------------------------------
const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840, 'united kingdom': 2826,
  'uk': 2826, 'canada': 2124, 'australia': 2036, 'germany': 2276, 'france': 2250,
  'singapore': 2702, 'uae': 2784, 'united arab emirates': 2784, 'japan': 2392,
  'brazil': 2076, 'spain': 2724, 'italy': 2380, 'indonesia': 2360, 'malaysia': 2458,
  'saudi': 2682, 'philippines': 2608, 'vietnam': 2704, 'thailand': 2764, 'nigeria': 2566,
  'sri lanka': 2144, 'bangladesh': 2050, 'nepal': 2524, 'qatar': 2634, 'kuwait': 2414
};
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [k, v] of Object.entries(COUNTRY_LOCATIONS)) if (g.includes(k)) return v;
  return 2840;
}
// ISO-2 country for Ahrefs / Semrush / Apify SERP country parameters.
const ISO2 = {
  2356: 'in', 2840: 'us', 2826: 'gb', 2124: 'ca', 2036: 'au', 2276: 'de', 2250: 'fr',
  2702: 'sg', 2784: 'ae', 2392: 'jp', 2076: 'br', 2724: 'es', 2380: 'it', 2360: 'id',
  2458: 'my', 2682: 'sa', 2608: 'ph', 2704: 'vn', 2764: 'th', 2566: 'ng', 2144: 'lk',
  2050: 'bd', 2524: 'np', 2634: 'qa', 2414: 'kw'
};
const iso2For = geo => ISO2[locationCode(geo)] || 'us';
// Semrush regional database code.
const SEMRUSH_DB = {
  in: 'in', us: 'us', gb: 'uk', ca: 'ca', au: 'au', de: 'de', fr: 'fr', sg: 'sg',
  ae: 'ae', jp: 'jp', br: 'br', es: 'es', it: 'it', id: 'id', my: 'my', sa: 'sa',
  ph: 'ph', vn: 'vn', th: 'th', ng: 'ng', lk: 'lk', bd: 'bd', np: 'np', qa: 'qa', kw: 'kw'
};
const semrushDb = geo => SEMRUSH_DB[iso2For(geo)] || 'us';

// ---- helpers ----------------------------------------------------------------
const num = v => (v === 0 || v ? Number(v).toLocaleString() : '?');
const money = v => (v === 0 || v ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 }) : '?');
const hostOf = u => {
  if (!u) return '';
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); }
  catch { return String(u).replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''); }
};
const today = () => new Date().toISOString().slice(0, 10);

// ---- low-level HTTP ---------------------------------------------------------
function httpRequest(opts, body, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const req = https.request({ ...opts, timeout: timeoutMs }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', d => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('request timed out')); });
    if (body) req.write(body);
    req.end();
  });
}
async function httpJSON(opts, bodyObj, timeoutMs = 120000) {
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  const headers = {
    'Content-Type': 'application/json',
    ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
    ...(opts.headers || {})
  };
  const r = await httpRequest({ ...opts, headers }, body, timeoutMs);
  try { return JSON.parse(r.body || 'null'); }
  catch { throw new Error(`bad JSON (HTTP ${r.status})`); }
}

/* ============================================================================
   APIFY — the master scraper
   ==========================================================================*/
// Run an actor synchronously and return its dataset items.
async function apifyRunSync(actorId, input, timeoutMs = 240000) {
  const token = apifyToken();
  if (!token || !actorId) return [];
  const secs = Math.max(30, Math.floor(timeoutMs / 1000) - 10);
  const path = `/v2/acts/${actorId.replace('/', '~')}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=${secs}`;
  const out = await httpJSON({ hostname: 'api.apify.com', path, method: 'POST' }, input, timeoutMs);
  return Array.isArray(out) ? out : (out && out.items) || [];
}

// The three Apify actors the whole network scrapes through (override in Settings).
const ACTOR_WEBSITE = () => getSetting('apify_actor_website_crawler') || sharedCred('apify_actor_website_crawler') || 'apify/website-content-crawler';
const ACTOR_RAG     = () => getSetting('apify_actor_rag_browser')     || sharedCred('apify_actor_rag_browser') || 'apify/rag-web-browser';
const ACTOR_SERP    = () => getSetting('apify_actor_serp')            || sharedCred('apify_actor_serp') || 'apify/google-search-scraper';

/* ============================================================================
   DATAFORSEO
   ==========================================================================*/
function dfsPost(endpoint, payload, timeoutMs = 120000) {
  const c = dfsCreds();
  if (!c) return Promise.reject(new Error('DataForSEO not configured'));
  const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  return httpJSON(
    { hostname: 'api.dataforseo.com', path: endpoint, method: 'POST', headers: { Authorization: `Basic ${auth}` } },
    payload, timeoutMs
  ).then(json => {
    if (!json || json.status_code !== 20000) throw new Error(`DataForSEO: ${json && json.status_message}`);
    return json.tasks?.[0]?.result || [];
  });
}
const dfsItems = r => (r && r[0] && (r[0].items || r[0].result)) || [];

// Category keyword demand — volume, difficulty, CPC, intent.
async function dfsKeywordIdeas(seeds, location, limit = 40) {
  const r = await dfsPost('/v3/dataforseo_labs/google/keyword_ideas/live', [{
    keywords: seeds.filter(Boolean).slice(0, 20), location_code: location, language_code: 'en',
    limit, order_by: ['keyword_info.search_volume,desc']
  }]);
  return dfsItems(r).map(i => ({
    keyword: i.keyword,
    volume: i.keyword_info?.search_volume || 0,
    cpc: i.keyword_info?.cpc || 0,
    competition: i.keyword_info?.competition_level || '',
    difficulty: i.keyword_properties?.keyword_difficulty ?? '',
    intent: i.search_intent_info?.main_intent || ''
  })).filter(k => k.keyword).slice(0, limit);
}

// Long-tail expansion from a single seed — the phrases people actually type.
async function dfsKeywordSuggestions(seed, location, limit = 150) {
  if (!seed) return [];
  const r = await dfsPost('/v3/dataforseo_labs/google/keyword_suggestions/live', [{
    keyword: String(seed).toLowerCase(), location_code: location, language_code: 'en',
    limit, order_by: ['keyword_info.search_volume,desc']
  }]);
  return dfsItems(r).map(i => ({
    keyword: i.keyword,
    volume: i.keyword_info?.search_volume || 0,
    cpc: i.keyword_info?.cpc ?? null,
    difficulty: i.keyword_properties?.keyword_difficulty ?? null,
    intent: i.search_intent_info?.main_intent || ''
  })).filter(k => k.keyword);
}

// Semantically adjacent terms, expanded a couple of hops out from the seed.
async function dfsRelatedKeywords(seed, location, limit = 150) {
  if (!seed) return [];
  const r = await dfsPost('/v3/dataforseo_labs/google/related_keywords/live', [{
    keyword: String(seed).toLowerCase(), location_code: location, language_code: 'en',
    depth: 2, limit
  }]);
  return dfsItems(r).map(i => {
    const kd = i.keyword_data || i;
    return {
      keyword: kd.keyword,
      volume: kd.keyword_info?.search_volume || 0,
      cpc: kd.keyword_info?.cpc ?? null,
      difficulty: kd.keyword_properties?.keyword_difficulty ?? null,
      intent: kd.search_intent_info?.main_intent || ''
    };
  }).filter(k => k.keyword);
}

// Everything a domain is relevant for — wider than what it currently ranks for,
// which is what makes it useful for finding a competitor's whole territory.
async function dfsKeywordsForSite(domain, location, limit = 200) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await dfsPost('/v3/dataforseo_labs/google/keywords_for_site/live', [{
    target: host, location_code: location, language_code: 'en', limit,
    order_by: ['keyword_info.search_volume,desc']
  }]);
  return dfsItems(r).map(i => ({
    keyword: i.keyword,
    volume: i.keyword_info?.search_volume || 0,
    cpc: i.keyword_info?.cpc ?? null,
    difficulty: i.keyword_properties?.keyword_difficulty ?? null
  })).filter(k => k.keyword);
}

// Difficulty for a large keyword set in one call — used to backfill whatever the
// discovery endpoints did not return a KD for.
async function dfsBulkKeywordDifficulty(keywords, location) {
  const list = [...new Set((keywords || []).filter(Boolean).map(k => String(k).toLowerCase()))];
  if (!list.length) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 1000) {
    const r = await dfsPost('/v3/dataforseo_labs/google/bulk_keyword_difficulty/live', [{
      keywords: list.slice(i, i + 1000), location_code: location, language_code: 'en'
    }]);
    for (const it of dfsItems(r)) {
      if (it.keyword) out.push({ keyword: it.keyword, difficulty: it.keyword_difficulty ?? null });
    }
  }
  return out;
}

// Intent classification for a large keyword set — informational / navigational /
// commercial / transactional, which the SEO standard requires per keyword.
async function dfsSearchIntent(keywords, lang = 'en') {
  const list = [...new Set((keywords || []).filter(Boolean).map(k => String(k).toLowerCase()))];
  if (!list.length) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 1000) {
    const r = await dfsPost('/v3/dataforseo_labs/google/search_intent/live', [{
      keywords: list.slice(i, i + 1000), language_code: lang
    }]);
    for (const it of dfsItems(r)) {
      if (it.keyword) out.push({ keyword: it.keyword, intent: it.keyword_intent?.label || '' });
    }
  }
  return out;
}

// Search volume for an explicit keyword list — used to price keywords that were
// discovered from PAA, Trends or related searches and therefore arrive with no
// metrics of their own.
async function dfsSearchVolume(keywords, location, lang = 'en') {
  const list = [...new Set((keywords || []).filter(Boolean).map(k => String(k).toLowerCase()))].slice(0, 1000);
  if (!list.length) return [];
  const r = await dfsPost('/v3/keywords_data/google_ads/search_volume/live', [{
    keywords: list, location_code: location, language_code: lang
  }], 90000);
  return (r || []).map(i => ({
    keyword: i.keyword, volume: i.search_volume ?? 0, cpc: i.cpc ?? null,
    competition: i.competition ?? ''
  })).filter(k => k.keyword);
}

// Google Trends — the TOP queries for a term and, more usefully, the RISING
// ones. Rising queries are demand that is accelerating rather than established,
// which is what "future keywords that will rank" actually means: get there
// before the SERP consolidates.
async function dfsGoogleTrends(keywords, location, lang = 'en') {
  const list = (keywords || []).filter(Boolean).slice(0, 5);
  if (!list.length) return { top: [], rising: [] };
  const r = await dfsPost('/v3/keywords_data/google_trends/explore/live', [{
    keywords: list, location_code: location, language_code: lang,
    type: 'web', item_types: ['google_trends_queries_list']
  }]);
  const top = [], rising = [];
  for (const block of (r || [])) {
    for (const it of (block.items || [])) {
      for (const q of (it.data?.top || [])) if (q.query) top.push({ keyword: q.query, trendValue: q.value ?? null });
      for (const q of (it.data?.rising || [])) if (q.query) rising.push({ keyword: q.query, trendValue: q.value ?? null });
    }
  }
  return { top, rising };
}

// One live SERP, read for everything it can tell us about a keyword beyond its
// ranking: the People-Also-Ask questions, and whether an AI Overview fires.
// AI-Overview presence is the only reliable signal for which keywords are
// actually contested on the AI surface, so it is measured rather than guessed.
async function dfsSerpIntel(keyword, location, lang = 'en') {
  if (!keyword) return null;
  const r = await dfsPost('/v3/serp/google/organic/live/advanced', [{
    keyword, location_code: location, language_code: lang, depth: 20,
    people_also_ask_click_depth: 1
  }], 90000);
  const items = (r && r[0] && r[0].items) || [];
  const types = [...new Set(items.map(i => i.type))];
  const paa = items.filter(i => i.type === 'people_also_ask')
    .flatMap(p => (p.items || []).map(x => x.title))
    .filter(Boolean);
  return {
    keyword,
    features: types,
    hasAiOverview: types.includes('ai_overview'),
    paa: [...new Set(paa)].slice(0, 12),
    relatedSearches: items.filter(i => i.type === 'related_searches')
      .flatMap(i => i.items || []).filter(x => typeof x === 'string').slice(0, 12)
  };
}

// Ahrefs keyword expansion — terms containing the seed, and terms related to it.
async function ahrefsMatchingTerms(seed, country, limit = 200) {
  if (!seed) return [];
  const j = await ahrefsGet('keywords-explorer/matching-terms', {
    keywords: String(seed), country, limit,
    select: 'keyword,volume_monthly,difficulty,cpc', order_by: 'volume_monthly:desc'
  });
  return (j.keywords || j.matching_terms || []).map(k => ({
    keyword: k.keyword, volume: k.volume_monthly ?? null,
    difficulty: k.difficulty ?? null, cpc: k.cpc ?? null
  })).filter(k => k.keyword);
}

async function ahrefsRelatedTerms(seed, country, limit = 150) {
  if (!seed) return [];
  const j = await ahrefsGet('keywords-explorer/related-terms', {
    keywords: String(seed), country, limit,
    select: 'keyword,volume_monthly,difficulty', order_by: 'volume_monthly:desc'
  });
  return (j.keywords || j.related_terms || []).map(k => ({
    keyword: k.keyword, volume: k.volume_monthly ?? null, difficulty: k.difficulty ?? null
  })).filter(k => k.keyword);
}

// The keywords a domain actually ranks for, with position and traffic.
async function dfsRankedKeywords(domain, location, limit = 40) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await dfsPost('/v3/dataforseo_labs/google/ranked_keywords/live', [{
    target: host, location_code: location, language_code: 'en', limit,
    order_by: ['ranked_serp_element.serp_item.etv,desc']
  }]);
  return dfsItems(r).map(i => ({
    keyword: i.keyword_data?.keyword,
    volume: i.keyword_data?.keyword_info?.search_volume || 0,
    difficulty: i.keyword_data?.keyword_properties?.keyword_difficulty ?? '',
    position: i.ranked_serp_element?.serp_item?.rank_absolute ?? '',
    url: i.ranked_serp_element?.serp_item?.url || '',
    etv: Math.round(i.ranked_serp_element?.serp_item?.etv || 0)
  })).filter(k => k.keyword).slice(0, limit);
}

// Domain-level organic footprint.
async function dfsDomainOverview(domain, location) {
  const host = hostOf(domain);
  if (!host) return null;
  const r = await dfsPost('/v3/dataforseo_labs/google/domain_rank_overview/live', [{
    target: host, location_code: location, language_code: 'en', limit: 1
  }]);
  const m = dfsItems(r)[0]?.metrics || {};
  const org = m.organic || {};
  return {
    domain: host,
    organicKeywords: org.count || 0,
    organicTraffic: Math.round(org.etv || 0),
    organicCost: Math.round(org.estimated_paid_traffic_cost || 0),
    pos1_3: org.pos_1 != null ? (org.pos_1 + (org.pos_2_3 || 0)) : '',
    pos4_10: org.pos_4_10 || '',
    pos11_20: org.pos_11_20 || ''
  };
}

// The domains competing with this one in organic SERPs.
async function dfsOrganicCompetitors(domain, location, limit = 10) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await dfsPost('/v3/dataforseo_labs/google/competitors_domain/live', [{
    target: host, location_code: location, language_code: 'en', limit,
    order_by: ['intersections,desc']
  }]);
  return dfsItems(r).map(i => ({
    domain: i.domain,
    intersections: i.intersections || 0,
    keywords: i.full_domain_metrics?.organic?.count || i.metrics?.organic?.count || 0,
    traffic: Math.round(i.full_domain_metrics?.organic?.etv || i.metrics?.organic?.etv || 0)
  })).filter(d => d.domain).slice(0, limit);
}

// Backlink profile summary for a domain.
async function dfsBacklinkSummary(domain) {
  const host = hostOf(domain);
  if (!host) return null;
  const r = await dfsPost('/v3/backlinks/summary/live', [{ target: host, internal_list_limit: 1, backlinks_status_type: 'live' }]);
  const i = (r && r[0]) || {};
  return {
    domain: host,
    rank: i.rank ?? '',
    backlinks: i.backlinks || 0,
    referringDomains: i.referring_domains || 0,
    referringMainDomains: i.referring_main_domains || 0,
    dofollow: i.referring_links_types?.anchor || i.backlinks_spam_score != null ? i.backlinks : '',
    spamScore: i.backlinks_spam_score ?? '',
    brokenBacklinks: i.broken_backlinks || 0,
    newLost: `${i.referring_domains_nofollow || 0} nofollow refdomains`
  };
}

// Referring domains with their rank + spam score — the DA-tier table's raw input.
async function dfsReferringDomains(domain, limit = 40) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await dfsPost('/v3/backlinks/referring_domains/live', [{
    target: host, limit, order_by: ['rank,desc'], backlinks_status_type: 'live'
  }]);
  return dfsItems(r).map(i => ({
    domain: i.domain,
    rank: i.rank ?? '',
    backlinks: i.backlinks || 0,
    spamScore: i.backlinks_spam_score ?? '',
    dofollow: (i.referring_links_attributes && i.referring_links_attributes.nofollow) ? 'has nofollow' : 'dofollow'
  })).filter(d => d.domain).slice(0, limit);
}

// Anchor-text distribution — needed to judge over-optimisation and the
// brand/exact/generic mix, which the off-page prompt asks for by name.
async function dfsAnchors(domain, limit = 60) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await dfsPost('/v3/backlinks/anchors/live', [{
    target: host, limit, order_by: ['backlinks,desc'], backlinks_status_type: 'live'
  }]);
  return dfsItems(r).map(i => ({
    anchor: i.anchor, backlinks: i.backlinks || 0, refDomains: i.referring_domains || 0
  })).filter(a => a.anchor);
}

// Domain-level spam score for several targets at once.
async function dfsBulkSpamScore(domains) {
  const list = (domains || []).map(hostOf).filter(Boolean);
  if (!list.length) return [];
  const r = await dfsPost('/v3/backlinks/bulk_spam_score/live', [{ targets: list }]);
  return dfsItems(r).map(i => ({ target: i.target, spamScore: i.spam_score ?? null }))
    .filter(x => x.target);
}

// Live on-page snapshot of a URL — the technical audit's ground truth.
async function dfsInstantPage(url) {
  if (!url) return null;
  const r = await dfsPost('/v3/on_page/instant_pages', [{
    url: /^https?:\/\//i.test(url) ? url : `https://${url}`,
    enable_javascript: true, load_resources: true, enable_browser_rendering: true
  }], 180000);
  const it = dfsItems(r)[0];
  if (!it) return null;
  const m = it.meta || {};
  const c = it.page_timing || {};
  return {
    url: it.url,
    statusCode: it.status_code,
    title: m.title || '',
    titleLength: (m.title || '').length,
    description: m.description || '',
    descriptionLength: (m.description || '').length,
    h1: (m.htags?.h1 || []).slice(0, 3).join(' | '),
    h2Count: (m.htags?.h2 || []).length,
    h3Count: (m.htags?.h3 || []).length,
    wordCount: m.content?.plain_text_word_count || 0,
    readability: m.content?.automated_readability_index ?? '',
    internalLinks: m.internal_links_count || 0,
    externalLinks: m.external_links_count || 0,
    imagesWithoutAlt: m.images_count != null ? `${m.images_count} images` : '',
    ttfb: c.time_to_interactive ?? c.connection_time ?? '',
    domComplete: c.dom_complete ?? '',
    lcp: c.largest_contentful_paint ?? '',
    onpageScore: it.onpage_score ?? '',
    checks: Object.entries(it.checks || {}).filter(([, v]) => v === true).map(([k]) => k).slice(0, 30)
  };
}

// Lighthouse — Core Web Vitals for the technical + WordPress agents.
//
// The `live/json` endpoint returns `result: [null]` for many URLs — a 20000 "Ok"
// with no data, which reads as success and silently yields nothing. (`typeof
// null === 'object'` hid this for a while.) So the live call is a fast path
// only, and the supported task-based flow is the real one: post a task, poll a
// bounded number of times, and give up cleanly so the caller can fall back to
// the on-page timing rather than the agent losing Core Web Vitals entirely.
function lighthouseFrom(result) {
  const lh = (result && result[0] && result[0].lighthouse_result) || null;
  return lh && lh.categories ? lh : null;
}

async function dfsLighthouse(url, strategy = 'mobile', { pollMs = 8000, maxPolls = 10 } = {}) {
  if (!url) return null;
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const body = {
    url: target,
    for_mobile: strategy === 'mobile',
    categories: ['performance', 'accessibility', 'best-practices', 'seo']
  };

  // Fast path.
  let lh = null;
  try { lh = lighthouseFrom(await dfsPost('/v3/on_page/lighthouse/live/json', [body], 120000)); }
  catch { /* fall through to the task flow */ }

  // Task flow.
  if (!lh) {
    const posted = await dfsPost('/v3/on_page/lighthouse/task_post', [body], 60000).catch(() => null);
    const id = posted && posted[0] && posted[0].id;
    // dfsPost unwraps to `result`, which is null for task_post — read the id off
    // the raw task instead.
    const taskId = id || (await (async () => {
      const c = dfsCreds();
      if (!c) return null;
      const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
      const j = await httpJSON({ hostname: 'api.dataforseo.com', path: '/v3/on_page/lighthouse/task_post',
        method: 'POST', headers: { Authorization: `Basic ${auth}` } }, [body], 60000).catch(() => null);
      return j && j.tasks && j.tasks[0] && j.tasks[0].id;
    })());
    if (!taskId) return null;

    const c = dfsCreds();
    const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
    for (let i = 0; i < maxPolls && !lh; i++) {
      await new Promise(r => setTimeout(r, pollMs));
      const j = await httpJSON({ hostname: 'api.dataforseo.com',
        path: `/v3/on_page/lighthouse/task_get/json/${taskId}`, method: 'GET',
        headers: { Authorization: `Basic ${auth}` } }, null, 60000).catch(() => null);
      const t = j && j.tasks && j.tasks[0];
      if (t && t.status_code === 20000) lh = lighthouseFrom(t.result);
      else if (t && t.status_code >= 40000 && t.status_code !== 40602) break;  // 40602 = still queued
    }
  }
  if (!lh) return null;
  const cat = lh.categories || {};
  const aud = lh.audits || {};
  const v = k => aud[k]?.displayValue || aud[k]?.numericValue || '';
  return {
    strategy,
    performance: cat.performance?.score != null ? Math.round(cat.performance.score * 100) : '',
    accessibility: cat.accessibility?.score != null ? Math.round(cat.accessibility.score * 100) : '',
    seo: cat.seo?.score != null ? Math.round(cat.seo.score * 100) : '',
    bestPractices: cat['best-practices']?.score != null ? Math.round(cat['best-practices'].score * 100) : '',
    lcp: v('largest-contentful-paint'), cls: v('cumulative-layout-shift'),
    tbt: v('total-blocking-time'), fcp: v('first-contentful-paint'), si: v('speed-index'),
    unusedCss: v('unused-css-rules'), unusedJs: v('unused-javascript'),
    nextGenImages: v('modern-image-formats'), textCompression: v('uses-text-compression')
  };
}

// Live SERP for a keyword — Google or Bing (Yahoo is served by Bing's index).
async function serpOrganic(keyword, location = 2840, engine = 'google', limit = 10) {
  const path = engine === 'bing'
    ? '/v3/serp/bing/organic/live/advanced'
    : '/v3/serp/google/organic/live/advanced';
  const r = await dfsPost(path, [{
    keyword, location_code: location, language_code: 'en', depth: limit, device: 'desktop'
  }]);
  const items = (r && r[0] && r[0].items) || [];
  return {
    engine,
    features: [...new Set(items.map(i => i.type))].slice(0, 12),
    organic: items.filter(i => i.type === 'organic')
      .map(i => ({ position: i.rank_absolute, title: i.title, url: i.url, snippet: i.description }))
      .slice(0, limit)
  };
}

/* ============================================================================
   AHREFS (API v3, bearer token)
   ==========================================================================*/
function ahrefsGet(endpoint, params, timeoutMs = 90000) {
  const token = ahrefsToken();
  if (!token) return Promise.reject(new Error('Ahrefs not configured'));
  const qs = new URLSearchParams(params).toString();
  return httpJSON({
    hostname: 'api.ahrefs.com', path: `/v3/${endpoint}?${qs}`, method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  }, null, timeoutMs).then(json => {
    if (json && json.error) throw new Error(`Ahrefs: ${json.error}`);
    return json || {};
  });
}

// Domain Rating + URL Rating — the authority number every audit is anchored on.
async function ahrefsDomainRating(target) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await ahrefsGet('site-explorer/domain-rating', { target: host, date: today() });
  const d = j.domain_rating || j;
  return d ? { domain: host, domainRating: d.domain_rating ?? '', ahrefsRank: d.ahrefs_rank ?? '' } : null;
}

// Backlink counts, referring domains, dofollow split.
async function ahrefsBacklinkStats(target) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await ahrefsGet('site-explorer/backlinks-stats', { target: host, mode: 'domain', date: today() });
  const m = j.metrics || j;
  return m ? {
    domain: host,
    liveBacklinks: m.live ?? '', allBacklinks: m.all_time ?? '',
    liveRefdomains: m.live_refdomains ?? '', allRefdomains: m.all_time_refdomains ?? ''
  } : null;
}

// Organic traffic / value / keyword count — the "are we growing?" number.
async function ahrefsMetrics(target, country) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await ahrefsGet('site-explorer/metrics', {
    target: host, mode: 'domain', date: today(), country, volume_mode: 'monthly'
  });
  const m = j.metrics || j;
  return m ? {
    domain: host,
    orgTraffic: m.org_traffic ?? '', orgKeywords: m.org_keywords ?? '',
    orgCostCents: m.org_cost ?? '', paidTraffic: m.paid_traffic ?? ''
  } : null;
}

// The top organic keywords a domain holds, with position and volume.
async function ahrefsOrganicKeywords(target, country, limit = 40) {
  const host = hostOf(target);
  if (!host) return [];
  const j = await ahrefsGet('site-explorer/organic-keywords', {
    target: host, mode: 'domain', date: today(), country, limit,
    select: 'keyword,best_position,volume,keyword_difficulty,best_position_url',
    order_by: 'volume:desc'
  });
  return (j.keywords || j.organic_keywords || []).map(k => ({
    keyword: k.keyword, position: k.best_position ?? '', volume: k.volume ?? '',
    difficulty: k.keyword_difficulty ?? '', url: k.best_position_url || ''
  })).slice(0, limit);
}

// Referring domains with DR — feeds the DA-tier classification the off-page
// prompt asks for (0-20, 20-40, 40-60, 60-80, 80-90, 90+).
async function ahrefsRefDomains(target, limit = 40) {
  const host = hostOf(target);
  if (!host) return [];
  const j = await ahrefsGet('site-explorer/refdomains', {
    target: host, mode: 'domain', date: today(), limit,
    select: 'domain,domain_rating,links_to_target,dofollow_links,traffic_domain',
    order_by: 'domain_rating:desc'
  });
  return (j.refdomains || []).map(d => ({
    domain: d.domain, dr: d.domain_rating ?? '', links: d.links_to_target ?? '',
    dofollow: d.dofollow_links ?? '', traffic: d.traffic_domain ?? ''
  })).slice(0, limit);
}

// Keyword difficulty + volume for a specific keyword set.
async function ahrefsKeywordOverview(keywords, country) {
  const list = (keywords || []).filter(Boolean).slice(0, 20);
  if (!list.length) return [];
  const j = await ahrefsGet('keywords-explorer/overview', {
    keywords: list.join(','), country,
    select: 'keyword,difficulty,volume_monthly,cpc,clicks,parent_topic'
  });
  return (j.keywords || []).map(k => ({
    keyword: k.keyword, difficulty: k.difficulty ?? '', volume: k.volume_monthly ?? '',
    cpc: k.cpc ?? '', clicks: k.clicks ?? '', parentTopic: k.parent_topic || ''
  }));
}

/* ============================================================================
   SEMRUSH (Analytics API — semicolon-separated CSV responses)
   ==========================================================================*/
async function semrushGet(params, timeoutMs = 60000) {
  const key = semrushKey();
  if (!key) throw new Error('Semrush not configured');
  const qs = new URLSearchParams({ key, ...params }).toString();
  const r = await httpRequest({ hostname: 'api.semrush.com', path: `/?${qs}`, method: 'GET' }, null, timeoutMs);
  const body = (r.body || '').trim();
  if (!body || /^ERROR/i.test(body)) throw new Error(`Semrush: ${body.slice(0, 90) || 'empty response'}`);
  const [head, ...rows] = body.split('\n');
  const cols = head.split(';').map(s => s.trim());
  return rows.filter(Boolean).map(line => {
    const cells = line.split(';');
    return Object.fromEntries(cols.map((c, i) => [c, (cells[i] || '').trim()]));
  });
}

// Domain overview — the Semrush cross-check on organic keywords & traffic.
async function semrushDomainRanks(domain, db) {
  const host = hostOf(domain);
  if (!host) return null;
  const rows = await semrushGet({
    type: 'domain_ranks', domain: host, database: db,
    export_columns: 'Db,Dn,Rk,Or,Ot,Oc,Ad,At,Ac'
  });
  const r = rows[0];
  return r ? {
    domain: host, rank: r.Rk, organicKeywords: r.Or, organicTraffic: r.Ot,
    organicCost: r.Oc, adwordsKeywords: r.Ad
  } : null;
}

// Top organic positions — cross-check for the keyword planner.
async function semrushOrganicPositions(domain, db, limit = 30) {
  const host = hostOf(domain);
  if (!host) return [];
  const rows = await semrushGet({
    type: 'domain_organic', domain: host, database: db, display_limit: limit,
    export_columns: 'Ph,Po,Nq,Kd,Cp,Ur,Tr'
  });
  return rows.map(r => ({
    keyword: r.Ph, position: r.Po, volume: r.Nq, difficulty: r.Kd,
    cpc: r.Cp, url: r.Ur, trafficShare: r.Tr
  }));
}

// Backlink overview — Semrush Authority Score cross-check.
async function semrushBacklinkOverview(domain) {
  const host = hostOf(domain);
  if (!host) return null;
  const rows = await semrushGet({
    type: 'backlinks_overview', target: host, target_type: 'root_domain',
    export_columns: 'ascore,total,domains_num,urls_num,follows_num,nofollows_num'
  });
  const r = rows[0];
  return r ? {
    domain: host, authorityScore: r.ascore, backlinks: r.total,
    refDomains: r.domains_num, follow: r.follows_num, nofollow: r.nofollows_num
  } : null;
}

/* ============================================================================
   WINDSOR.AI — connected Google Search Console + GA4
   ==========================================================================*/
async function windsorFetch(fields, datePreset = 'last_28d', opts = {}) {
  const key = windsorKey();
  if (!key) return [];
  const p = { api_key: key, date_preset: datePreset, fields: fields.join(',') };
  // Windsor DOES honour a datasource filter (googleanalytics4 → 19 rows rather
  // than the whole workspace). It does NOT honour account_name/accounts — those
  // were measured returning the identical unfiltered row count — so the brand
  // scoping below has to happen client-side.
  if (opts.datasource) p.datasource = opts.datasource;
  const params = new URLSearchParams(p);
  // 28 days of Search Console across every connected account is ~300k rows and
  // took 85s measured; the old 60s ceiling turned that into a silent skip.
  const json = await httpJSON({ hostname: 'connectors.windsor.ai', path: `/all?${params.toString()}`, method: 'GET' }, null, opts.timeoutMs || 180000);
  return (json && (json.data || json)) || [];
}

/* The workspace-wide pull is IDENTICAL for every brand — only the filtering
   differs — so it is fetched once and reused. Without this each brief re-paid
   the ~85s Search Console download to then throw most of it away. */
const _windsorRawCache = new Map();
const WINDSOR_TTL_MS = 30 * 60 * 1000;

async function windsorRaw(datePreset = 'last_28d') {
  const hit = _windsorRawCache.get(datePreset);
  if (hit && (Date.now() - hit.at) < WINDSOR_TTL_MS) return hit.rows;

  // Per-datasource pulls: each asks only for the fields that datasource
  // actually populates, and one failing source cannot lose the others.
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
// Roll rows up per source into the organic metrics the SEO agents audit on.
function windsorSummary(rows) {
  const bySource = {};
  for (const r of rows) {
    const s = r.source || r.data_source || 'source';
    const b = bySource[s] || (bySource[s] = { impressions: 0, clicks: 0, position: 0, n: 0, sessions: 0, users: 0, conversions: 0, spend: 0, revenue: 0, reach: 0, engagement: 0 });
    b.impressions += Number(r.impressions || 0);
    b.clicks += Number(r.clicks || 0);
    if (r.position != null && r.position !== '') { b.position += Number(r.position); b.n += 1; }
    b.sessions += Number(r.sessions || 0);
    b.users += Number(r.users || r.total_users || 0);
    b.conversions += Number(r.conversions || 0);
  }
  return Object.entries(bySource).map(([s, b]) => {
    const ctr = b.impressions ? ((b.clicks / b.impressions) * 100).toFixed(2) + '%' : '—';
    const pos = b.n ? (b.position / b.n).toFixed(1) : '—';
    return `  - ${s}: ${num(b.impressions)} impressions · ${num(b.clicks)} clicks · CTR ${ctr} · avg position ${pos} · ${num(b.sessions)} sessions · ${num(b.users)} users · ${num(b.conversions)} conversions`;
  });
}
// Top Search Console queries and pages — the brand's actual organic footprint.
async function windsorSearchConsole(datePreset = 'last_28d') {
  const key = windsorKey();
  if (!key) return { queries: [], pages: [] };
  const pull = async fields => {
    try {
      const params = new URLSearchParams({ api_key: key, date_preset: datePreset, fields: fields.join(','), source: 'google_search_console' });
      const j = await httpJSON({ hostname: 'connectors.windsor.ai', path: `/all?${params.toString()}`, method: 'GET' }, null, 60000);
      return (j && (j.data || j)) || [];
    } catch { return []; }
  };
  const agg = (rows, keyField) => {
    const m = {};
    for (const r of rows) {
      const k = r[keyField];
      if (!k) continue;
      const b = m[k] || (m[k] = { impressions: 0, clicks: 0, position: 0, n: 0 });
      b.impressions += Number(r.impressions || 0);
      b.clicks += Number(r.clicks || 0);
      if (r.position) { b.position += Number(r.position); b.n += 1; }
    }
    return Object.entries(m)
      .map(([k, b]) => ({ key: k, impressions: b.impressions, clicks: b.clicks, position: b.n ? (b.position / b.n).toFixed(1) : '' }))
      .sort((a, b) => b.impressions - a.impressions).slice(0, 30);
  };
  const [q, p] = await Promise.all([
    pull(['query', 'impressions', 'clicks', 'position']),
    pull(['page', 'impressions', 'clicks', 'position'])
  ]);
  return { queries: agg(q, 'query'), pages: agg(p, 'page') };
}

/* Date-ranged Windsor pulls — the audit needs a SPECIFIC window, not a preset.

   Every other app in this family asks Windsor for "last 28 days", because it is
   planning forward. This one is auditing a window the user typed into the form,
   and comparing two of them, so the range has to be explicit or the numbers
   answer a different question from the one asked. */
async function windsorRange(fields, from, to, source = '') {
  const key = windsorKey();
  if (!key || !from || !to) return [];
  const params = new URLSearchParams({ api_key: key, date_from: from, date_to: to, fields: fields.join(',') });
  if (source) params.set('source', source);
  const json = await httpJSON({ hostname: 'connectors.windsor.ai', path: `/all?${params.toString()}`, method: 'GET' }, null, 60000);
  return (json && (json.data || json)) || [];
}

// Search Console queries + pages for one explicit window — the brand's own truth
// for the period being audited.
async function windsorSearchConsoleRange(from, to, limit = 30) {
  const key = windsorKey();
  if (!key || !from || !to) return { queries: [], pages: [], totals: null };
  const pull = async fields => {
    try { return await windsorRange(fields, from, to, 'google_search_console'); }
    catch { return []; }
  };
  const agg = (rows, keyField) => {
    const m = {};
    for (const r of rows) {
      const k = r[keyField];
      if (!k) continue;
      const b = m[k] || (m[k] = { impressions: 0, clicks: 0, position: 0, n: 0 });
      b.impressions += Number(r.impressions || 0);
      b.clicks += Number(r.clicks || 0);
      if (r.position) { b.position += Number(r.position); b.n += 1; }
    }
    return Object.entries(m)
      .map(([k, b]) => ({
        key: k, impressions: b.impressions, clicks: b.clicks,
        ctr: b.impressions ? ((b.clicks / b.impressions) * 100).toFixed(2) : '',
        position: b.n ? (b.position / b.n).toFixed(1) : ''
      }))
      .sort((a, b) => b.impressions - a.impressions).slice(0, limit);
  };
  const [q, pg] = await Promise.all([
    pull(['query', 'impressions', 'clicks', 'position']),
    pull(['page', 'impressions', 'clicks', 'position'])
  ]);
  const totals = q.reduce((a, r) => ({
    impressions: a.impressions + Number(r.impressions || 0),
    clicks: a.clicks + Number(r.clicks || 0)
  }), { impressions: 0, clicks: 0 });
  return { queries: agg(q, 'query'), pages: agg(pg, 'page'), totals };
}

/* ============================================================================
   WORDPRESS — the live backend for the WordPress audit agent
   ==========================================================================*/
async function wpGet(route, timeoutMs = 45000) {
  const c = wpCreds();
  if (!c) throw new Error('WordPress not configured');
  const u = new URL(`${c.base}/wp-json/${route}`);
  const auth = Buffer.from(`${c.user}:${c.pass}`).toString('base64');
  return httpJSON({
    hostname: u.hostname, path: `${u.pathname}${u.search}`, method: 'GET',
    headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }
  }, null, timeoutMs);
}
// A compact picture of the WordPress install: themes, plugins, post/page counts.
async function wpSnapshot() {
  if (!hasWP()) return null;
  const safe = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };
  const [site, plugins, themes, pages, posts, media] = await Promise.all([
    safe(() => wpGet('wp/v2/settings'), null),
    safe(() => wpGet('wp/v2/plugins'), []),
    safe(() => wpGet('wp/v2/themes'), []),
    safe(() => wpGet('wp/v2/pages?per_page=30&_fields=id,link,title,slug,status'), []),
    safe(() => wpGet('wp/v2/posts?per_page=30&_fields=id,link,title,slug,date'), []),
    safe(() => wpGet('wp/v2/media?per_page=50&_fields=id,source_url,mime_type,media_details'), [])
  ]);
  const mediaArr = Array.isArray(media) ? media : [];
  const byMime = {};
  let noAlt = 0;
  for (const m of mediaArr) {
    byMime[m.mime_type] = (byMime[m.mime_type] || 0) + 1;
    if (!m.alt_text) noAlt += 1;
  }
  return {
    site: site ? { title: site.title, description: site.description, url: site.url, language: site.language } : null,
    activePlugins: (Array.isArray(plugins) ? plugins : []).filter(p => p.status === 'active').map(p => `${p.name} ${p.version || ''}`.trim()),
    inactivePlugins: (Array.isArray(plugins) ? plugins : []).filter(p => p.status !== 'active').map(p => p.name),
    activeTheme: (Array.isArray(themes) ? themes : []).filter(t => t.status === 'active').map(t => `${t.name?.rendered || t.name} ${t.version || ''}`.trim()).join(', '),
    pages: (Array.isArray(pages) ? pages : []).map(p => ({ title: p.title?.rendered || p.slug, url: p.link, status: p.status })),
    posts: (Array.isArray(posts) ? posts : []).map(p => ({ title: p.title?.rendered || p.slug, url: p.link, date: (p.date || '').slice(0, 10) })),
    mediaMix: Object.entries(byMime).map(([k, v]) => `${k} ×${v}`).join(', '),
    mediaSampled: mediaArr.length,
    mediaWithoutAlt: noAlt
  };
}

/* ============================================================================
   CONNECTIVITY TESTS — does the credential actually WORK?
   ==========================================================================*/
// Everything above only knows whether a credential is PRESENT. A present but
// invalid key looks identical to a working one: the health pill goes green, the
// agent's data block comes back empty, and the run silently proceeds on less
// evidence than the user believes it has. These probes make the difference
// visible by issuing the cheapest real call each API offers.
// The last verified result, so availability can be judged on what actually
// WORKS rather than on what merely has a credential. Persisted through the
// settings table so it survives a restart.
/* ---------------------------------------------------------------------------
   BRAND SCOPING FOR WINDSOR.

   Windsor returns EVERY connected account on the workspace in a single
   response — 32 of them here, across searchconsole, googleanalytics4, facebook
   and facebook_organic. The original code pulled that entire set, summed it,
   and labelled the total "the brand's OWN Search Console + GA4 truth". For a
   brief about one brand that silently reported every other client's traffic as
   this brand's own first-party data. A confidently wrong number is far worse
   than a labelled gap, so rows are now scoped to the brief's brand, and a brand
   with no connected account says so plainly instead of inheriting the total.
   ------------------------------------------------------------------------- */
const normAcct = s => String(s || '')
  .toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

function brandMatcher(project) {
  const host = hostOf(project && project.url);   // healthbasix.com
  const label = host.split('.')[0];              // healthbasix
  const brandNorm = normAcct(project && project.brand);
  const tokens = brandNorm.split(' ').filter(t => t.length >= 3);
  return { host, label, brandNorm, tokens };
}

// True when a Windsor row belongs to the brief's brand.
function rowMatchesBrand(row, m) {
  // Strongest signal: a Search Console page on the brand's own domain.
  const ph = hostOf(row.page || row.url || '');
  if (ph && m.host && (ph === m.host || ph.endsWith('.' + m.host))) return true;

  const acct = normAcct(row.account_name || row.account || '');
  if (!acct) return false;
  if (m.label && m.label.length >= 4 && acct.replace(/ /g, '').includes(m.label)) return true;
  if (m.host && acct.includes(normAcct(m.host))) return true;
  // Every significant brand token present in the account name.
  if (m.tokens.length && m.tokens.every(t => acct.includes(t))) return true;
  return false;
}

// One scoped pull covering GSC, GA4 and the social datasources.
async function windsorScoped(project, datePreset = 'last_28d') {
  const m = brandMatcher(project);
  const rows = await windsorRaw(datePreset);
  const allAccounts = [...new Set(rows.map(r => r.account_name || r.account).filter(Boolean))];
  const mine = rows.filter(r => rowMatchesBrand(r, m));
  const matchedAccounts = [...new Set(mine.map(r => r.account_name || r.account).filter(Boolean))];
  return { rows: mine, allAccounts, matchedAccounts, totalRows: rows.length, matcher: m };
}

// Summarise the brand's rows split by the PLATFORM that produced them, not by
// referrer — searchconsole and googleanalytics4 answer different questions and
// adding them together produces a number that means nothing.
function windsorByDatasource(rows) {
  const by = {};
  for (const r of rows) {
    const ds = r.datasource || r.data_source || 'unknown';
    const b = by[ds] || (by[ds] = { impressions: 0, clicks: 0, position: 0, n: 0, sessions: 0, users: 0, conversions: 0 });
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

// Top queries / pages from the brand's OWN Search Console rows only.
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

function lastTest() {
  try { return JSON.parse(getSetting('connector_test') || 'null'); } catch { return null; }
}
function rememberTest(results) {
  try {
    const { setSetting } = require('../db');
    setSetting('connector_test', JSON.stringify({ at: new Date().toISOString(), results }));
  } catch { /* non-fatal */ }
}
// A connector counts as usable if it has a credential AND is not KNOWN to be
// failing. Untested is treated as usable — we assume good faith until a probe
// says otherwise — but a connector that has been proven dead is excluded, so the
// agents are never told a broken tool is part of their evidence base.
function verifiedOk(name, present) {
  if (!present) return false;
  const t = lastTest();
  const r = t && t.results && t.results[name];
  return r ? !!r.ok : true;
}

/* Probe every credential with a REAL call.

   "A key is saved" and "a key works" are different states, and only one of them
   can be observed. An invalid key looks connected on every settings screen right
   up to the moment a twenty-minute run comes back with no data in it — so this
   asks each API to answer, and reports what it actually said.

   The two MODEL providers are tested here as well. They were the obvious gap:
   the app would happily start a nineteen-agent chain and fail on the first
   generation with an auth error, when one cheap call up front says so. */
async function testConnectors() {
  const out = {};
  const probe = async (name, present, fn) => {
    if (!present) { out[name] = { configured: false, ok: false, detail: 'No credential set' }; return; }
    try { out[name] = { configured: true, ok: true, detail: await fn() }; }
    catch (e) { out[name] = { configured: true, ok: false, detail: e.message.slice(0, 200) }; }
  };

  const openrouterKey = () => getSetting('openrouter_key') || process.env.OPENROUTER_API_KEY || '';
  const anthropicKey = () => getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY || '';

  await Promise.all([
    // OpenRouter — /key reports the credential's own limits, so a valid key
    // answers and an invalid one 401s. It costs nothing and needs no model.
    probe('openrouter', !!openrouterKey(), async () => {
      const j = await httpJSON({
        hostname: 'openrouter.ai', path: '/api/v1/key', method: 'GET',
        headers: { Authorization: `Bearer ${openrouterKey()}`, Accept: 'application/json' }
      }, null, 20000);
      const d = (j && j.data) || {};
      if (!j || j.error) throw new Error((j && j.error && j.error.message) || 'Unauthorized');
      const limit = d.limit == null ? 'no per-key limit' : `limit $${d.limit}`;
      const used = d.usage != null ? `, $${Number(d.usage).toFixed(2)} used` : '';
      return `authorised — ${limit}${used}`;
    }),
    // Anthropic — a 1-token call on the cheapest model. There is no free auth
    // probe on the Messages API, so this is the honest minimum.
    probe('anthropic', !!anthropicKey(), async () => {
      const j = await httpJSON({
        hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST',
        headers: { 'x-api-key': anthropicKey(), 'anthropic-version': '2023-06-01' }
      }, { model: 'claude-haiku-4-5-20251001', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }, 25000);
      if (j && j.error) throw new Error(`${j.error.type}: ${j.error.message}`);
      if (!j || !j.type) throw new Error('Unexpected response');
      return 'authorised';
    }),
    probe('apify', hasApify(), async () => {
      const j = await httpJSON({ hostname: 'api.apify.com', path: `/v2/users/me?token=${encodeURIComponent(apifyToken())}`, method: 'GET' }, null, 20000);
      if (!j || !j.data) throw new Error('Unexpected response');
      return `user ${j.data.username || j.data.id}`;
    }),
    probe('dataforseo', hasDFS(), async () => {
      const c = dfsCreds();
      const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
      const j = await httpJSON({ hostname: 'api.dataforseo.com', path: '/v3/appendix/user_data', method: 'GET', headers: { Authorization: `Basic ${auth}` } }, null, 20000);
      if (!j || j.status_code !== 20000) throw new Error(j && j.status_message || 'Unauthorized');
      const money = j.tasks?.[0]?.result?.[0]?.money;
      return money ? `balance $${money.balance}` : 'authorised';
    }),
    probe('ahrefs', hasAhrefs(), async () => {
      const j = await ahrefsGet('subscription-info/limits-and-usage', {});
      const u = j.limits_and_usage || j;
      return u.units_limit_workspace != null
        ? `units ${u.units_usage_workspace ?? '?'}/${u.units_limit_workspace}`
        : 'authorised';
    }),
    probe('semrush', hasSemrush(), async () => {
      const rows = await semrushGet({ type: 'domain_ranks', domain: 'semrush.com', database: 'us', export_columns: 'Dn,Rk' });
      return rows.length ? 'authorised' : 'authorised (no rows)';
    }),
    probe('windsor', hasWindsor(), async () => {
      const rows = await windsorFetch(['source', 'clicks'], 'last_7d');
      return `${rows.length} row(s) across connected accounts`;
    }),
    probe('wordpress', hasWP(), async () => {
      const s = await wpGet('wp/v2/settings');
      return s && s.title ? `site "${s.title}"` : 'authorised';
    })
  ]);
  rememberTest(out);
  return out;
}

/* ============================================================================
   FIRST-PARTY SUBSTITUTION — what to do when the client's own data is missing
   ==========================================================================*/
// Google Search Console / GA4 (via Windsor) and the site's own backend are
// FIRST-PARTY: they are measurements of what actually happened. Ahrefs,
// DataForSEO and Semrush are THIRD-PARTY: they are models of it, each with its
// own crawl, index and extrapolation. When first-party data is absent the
// network must not go quiet — it substitutes the third-party estimates, but it
// has to be explicit that it is now publishing an estimate rather than a
// measurement, or a board reads a modelled number as a measured one.
// Competitors are captured on the brief as NAMES ("Social Beat"), but every SEO
// API takes a DOMAIN. Passing the name straight through returns zeros, and a
// zero is far worse than a gap here: "Social Beat — 0 backlinks" reads as a
// finding and would be benchmarked against. So names are resolved to real
// domains first, and anything that cannot be resolved is reported as unresolved
// rather than measured as empty.
const looksLikeDomain = s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(String(s || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, ''));

// Multi-part public suffixes where the apex is three labels, not two.
const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac)\.[a-z]{2}$/i;
function preferApex(host, name) {
  if (!host) return host;
  const labels = host.split('.');
  const apexLen = MULTI_TLD.test(host) ? 3 : 2;
  if (labels.length <= apexLen) return host;
  const apex = labels.slice(-apexLen).join('.');
  // Only climb to the apex if it still identifies the same brand. Without this a
  // subdomain on a shared host (someone.wordpress.com) would be replaced by
  // something entirely unrelated.
  const brand = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const apexLabel = apex.split('.')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!brand || !apexLabel) return host;
  const sameEntity = brand.includes(apexLabel) || apexLabel.includes(brand);
  return sameEntity ? apex : host;
}

async function resolveCompetitorDomains(project, limit = 4) {
  const handles = (project.competitor_handles && typeof project.competitor_handles === 'object') ? project.competitor_handles : {};
  const names = (project.competitors || []).slice(0, limit);
  const out = [];
  for (const name of names) {
    // 1) the site discovery already found and stored on the brief
    let site = (handles[name] && handles[name].website) || '';
    // 2) the user typed a domain rather than a name
    if (!site && looksLikeDomain(name)) site = name;
    // 3) resolve it by search, the same way discovery does
    if (!site) {
      try {
        const { findOfficialSite } = require('./discover');
        site = await findOfficialSite(name, { category: project.category, geography: project.geography });
      } catch { /* leave unresolved */ }
    }
    // Search often surfaces a regional subdomain (cl.havas.com, za.havas.com)
    // rather than the main site. For a competitive benchmark the apex is almost
    // always what is meant, and it is a superset of the subdomain's footprint —
    // so drop a leading label when the apex still carries the brand's name.
    out.push({ name, host: preferApex(hostOf(site), name), resolved: !!hostOf(site) });
  }
  return out;
}

function sourceHealth() {
  const firstParty = { searchConsoleGa4: hasWindsor(), siteBackend: hasWP() };
  // Configured vs actually usable are different questions. A key that is present
  // but proven dead must not be counted as evidence, or the agents are told to
  // treat a tool as primary that will return nothing.
  const thirdParty = {
    ahrefs: verifiedOk('ahrefs', hasAhrefs()),
    dataforseo: verifiedOk('dataforseo', hasDFS()),
    semrush: verifiedOk('semrush', hasSemrush())
  };
  const firstPartyVerified = {
    searchConsoleGa4: verifiedOk('windsor', firstParty.searchConsoleGa4),
    siteBackend: verifiedOk('wordpress', firstParty.siteBackend)
  };
  const missing = Object.entries(firstPartyVerified).filter(([, v]) => !v).map(([k]) => k);
  const available = Object.entries(thirdParty).filter(([, v]) => v).map(([k]) => k);
  return {
    firstParty: firstPartyVerified, thirdParty, missing, available,
    // Substitution mode is on whenever ANY first-party source is missing and we
    // have at least one third-party source to stand in for it.
    substituting: missing.length > 0 && available.length > 0,
    // With no third-party source either, there is nothing to substitute WITH.
    blind: missing.length > 0 && available.length === 0
  };
}

// ---- reconciling two or three independent estimates --------------------------
// Divergence bands. These are the tool-noise thresholds the whole policy turns
// on, so they are named constants rather than magic numbers.
const CONCORDANT = 0.15;   // ≤15% apart — inside normal tool-to-tool noise
const WIDE = 0.50;         // >50% apart — the tools materially disagree

const geoMean = vals => Math.exp(vals.reduce((a, v) => a + Math.log(v), 0) / vals.length);
const median = vals => {
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Reconcile the same real-world quantity as estimated by several tools.
//
// Policy, in order:
//   • one source            → publish it, flagged as unreconciled
//   • three sources         → MEDIAN. With three independent estimates the median
//                             is robust to a single outlier in a way no two-source
//                             method can be, so it beats any pairwise rule.
//   • two, ≤15% apart       → the HIGHER of the two. At this distance the tools
//                             are effectively agreeing and the difference is
//                             crawl coverage, where the larger index is usually
//                             the more complete one — so the higher figure is the
//                             better estimate, not merely the more flattering.
//   • two, 15–50% apart     → GEOMETRIC MEAN. SEO quantities (traffic, volumes,
//                             backlinks) are ratio-scale and roughly log-normal,
//                             and tools differ multiplicatively — one runs ~1.8×
//                             another — not additively. The geometric mean is the
//                             unbiased centre under multiplicative error and, unlike
//                             the arithmetic mean, is not dragged by the larger value.
//   • two, >50% apart       → geometric mean AS A POINT ESTIMATE, published WITH the
//                             full range and marked low confidence. At this spread
//                             a single number would be false precision, and the
//                             agent is required to say which source it trusts and why.
//
// Deliberately NOT applied to authority scores: Ahrefs DR, Semrush Authority
// Score and DataForSEO rank are different proprietary 0–100 scales measuring
// different things. Averaging them produces a number that means nothing. Those
// are reported side by side instead — see authorityBlock().
function reconcile(label, inputs, unit = '') {
  const present = Object.entries(inputs)
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && isFinite(Number(v)) && Number(v) >= 0)
    .map(([k, v]) => [k, Number(v)]);
  if (!present.length) return null;

  // Every raw figure is always reported, whatever is done with it.
  const detail = present.map(([k, v]) => `${k} ${num(v)}`).join(' vs ');

  // A ZERO alongside a non-zero is a COVERAGE GAP, not a measurement. Ahrefs
  // returning 0 organic traffic for a domain it has not indexed in this country,
  // while DataForSEO returns 10,417, does not mean the truth is about 5,200 — it
  // means one tool has no data there. Averaging them would invent a number
  // neither tool reported. So zeros are set aside when any source has a real
  // figure, and only the sources with coverage are reconciled.
  let usable = present;
  let zeroDropped = [];
  if (present.some(([, v]) => v > 0) && present.some(([, v]) => v === 0)) {
    zeroDropped = present.filter(([, v]) => v === 0).map(([k]) => k);
    usable = present.filter(([, v]) => v > 0);
  }
  const zeroNote = zeroDropped.length
    ? ` · ${zeroDropped.join(', ')} reported 0 and ${zeroDropped.length > 1 ? 'were' : 'was'} treated as no coverage rather than as a measurement`
    : '';

  const names = usable.map(([k]) => k);
  const values = usable.map(([, v]) => v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const divergence = max > 0 ? (max - min) / max : 0;
  const out = (value, method, confidence, range) =>
    ({ label, unit, value: Math.round(value), sources: names, detail, divergence, method: method + zeroNote, confidence, range });

  // Only one source has coverage — publish it, unreconciled.
  if (values.length === 1) {
    return out(values[0], zeroDropped.length
      ? 'single source with coverage'
      : 'single source — no cross-check available', 'medium', null);
  }

  // Three or more: the median is robust to a single outlier in a way no pairwise
  // rule can be, so it beats every two-source method available here.
  if (values.length >= 3) {
    return out(median(values), `median of ${values.length} sources (robust to a single outlier)`,
      divergence <= WIDE ? 'high' : 'medium', [min, max]);
  }

  // Two sources, effectively agreeing: the gap is crawl coverage, and the larger
  // index is usually the more complete one.
  if (divergence <= CONCORDANT) {
    return out(max, `sources concordant (${(divergence * 100).toFixed(0)}% apart) — higher of the two published, the larger index being the more complete`,
      'high', null);
  }

  // Two sources that disagree. These quantities are ratio-scale and roughly
  // log-normal, and tools differ multiplicatively rather than additively, so the
  // geometric mean is the unbiased centre and is not dragged by the larger value.
  // All values here are strictly positive (zeros were removed above).
  const point = geoMean(values);
  return divergence <= WIDE
    ? out(point, `geometric mean (sources ${(divergence * 100).toFixed(0)}% apart — moderated rather than taking either extreme)`, 'medium', [min, max])
    : out(point, `geometric mean published WITH range — sources ${(divergence * 100).toFixed(0)}% apart, which is a material disagreement`, 'low', [min, max]);
}

// Render a set of reconciled metrics as a table the agents must quote from.
function reconciledBlock(title, rows) {
  const live = rows.filter(Boolean);
  if (!live.length) return '';
  const lines = live.map(r => {
    const rangeTxt = r.range ? ` · range ${num(r.range[0])}–${num(r.range[1])}` : '';
    return `  - ${r.label}: ${num(r.value)}${r.unit ? ' ' + r.unit : ''} [${r.confidence} confidence] — ${r.method}. Raw: ${r.detail}${rangeTxt}`;
  });
  return `${title}\n${lines.join('\n')}`;
}

// Authority scores are NOT reconciled — different proprietary scales.
function authorityBlock(rows) {
  const live = rows.filter(r => r && (r.dr != null || r.as != null || r.rank != null));
  if (!live.length) return '';
  const lines = live.map(r => `  - ${r.domain}: Ahrefs DR ${r.dr ?? '—'} · Semrush AS ${r.as ?? '—'} · DataForSEO rank ${r.rank ?? '—'}`);
  return `Authority scores — reported SIDE BY SIDE, never averaged (Ahrefs DR, Semrush Authority Score and DataForSEO rank are different proprietary 0–100 scales measuring different things; a blended figure would be meaningless). Compare each brand to its competitors WITHIN one scale, never across scales:\n${lines.join('\n')}`;
}

/* ============================================================================
   gather + memoize — the block injected into every agent prompt
   ==========================================================================*/
const cache = new Map(); // `${id}:${updated_at}` → { text, sources, live }
const MAX_COMPETITORS = 4;

/* Assembling this snapshot is the single slowest thing the app does — dozens of
   Ahrefs, DataForSEO, SERP and Apify calls, around ten minutes. It was memoized
   in memory only, so a service restart or any edit to the brief threw it away
   and the next agent to run paid for all of it again. That is most of why a run
   "takes too long": the agent itself was not slow, its context was being rebuilt
   from scratch.

   It is now also written to the database, so the cost survives a restart. The
   TTL keeps the figures current — past it, the snapshot is rebuilt rather than
   served stale, because an SEO number that is a week old is worse than a slow
   run. CONTEXT_TTL_HOURS in Settings overrides the default. */
const CONTEXT_TTL_HOURS = () => {
  const raw = Number(getSetting('context_ttl_hours'));
  return Number.isFinite(raw) && raw > 0 ? raw : 6;
};

function contextFromDb(key) {
  try {
    const row = dbHandle().prepare(
      `SELECT payload FROM context_cache
        WHERE cache_key = ? AND created_at > datetime('now', ?)`
    ).get(key, `-${CONTEXT_TTL_HOURS()} hours`);
    return row ? JSON.parse(row.payload) : null;
  } catch { return null; }
}

function contextToDb(key, projectId, result) {
  try {
    dbHandle().prepare(
      `INSERT INTO context_cache(cache_key, project_id, payload, created_at)
       VALUES(?, ?, ?, datetime('now'))
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`
    ).run(key, projectId, JSON.stringify(result));
  } catch { /* a cache write must never fail a run */ }
}

/* Bump when the SHAPE of the gathered snapshot changes — new columns, new
   scoring, a new source. The cache is keyed on the brief, so without this a
   change to the universe builder would sit invisible behind snapshots gathered
   by the previous version until their TTL happened to expire. Code changes must
   invalidate their own cache; waiting six hours to see your own fix is not a
   cache, it is a trap. */
// v3: blocks are topic-tagged so each agent can be handed only what it reads.
const SNAPSHOT_VERSION = 'v3-topic-blocks';

async function gatherContext(project, progress = () => {}) {
  if (!configured()) return { text: '', sources: [], live: false };
  // Keyed on the brief's own id and last edit, so editing a brief still
  // re-gathers — the snapshot depends on the URL, competitors and geography.
  const key = `${SNAPSHOT_VERSION}:${project.id}:${project.updated_at || ''}`;
  if (cache.has(key)) return cache.get(key);
  // Agents now run concurrently, so several can arrive here before the first
  // has finished. They share one gather rather than each starting their own.
  return singleFlight(`ctx:${key}`, () => gatherContextUncached(project, progress, key));
}

async function gatherContextUncached(project, progress, key) {
  const stored = contextFromDb(key);
  if (stored) {
    progress(70, 'Reusing this brand’s connector snapshot — no re-fetch needed.');
    cache.set(key, stored);
    return stored;
  }

  const sources = [];
  /* The snapshot is assembled as TOPIC-TAGGED BLOCKS rather than one string.

     It grew to ~123k chars — a 700-keyword universe, a 120-row link gap,
     backlink tables, the AI-discoverable supply — and every one of the nineteen
     agents was handed all of it. That is roughly 30k tokens of prompt for each
     agent to process at maximum reasoning effort before it writes a word, and
     for most of them nearly all of it is irrelevant: the Form Builder validates
     a date range, the Image Audit inspects file formats, and neither has any use
     for the link gap.

     Tagging each block lets contextFor() hand an agent the blocks its job
     actually reads. Nothing is discarded — the full snapshot is still assembled,
     cached and available; agents that genuinely synthesise across everything
     (the top-line audit, the fix register, the verifier) still receive all of
     it. See TOPIC_NEEDS below. */
  const parts = [];
  const blocks = [];
  const push = (topic, text) => { if (text) { parts.push(text); blocks.push({ topic, text }); } };
  const loc = locationCode(project.geography);
  const cc = iso2For(project.geography);
  const sdb = semrushDb(project.geography);
  const comps = (project.competitors || []).slice(0, MAX_COMPETITORS);
  // Resolve competitor NAMES to real domains before any API call — see
  // resolveCompetitorDomains(). Unresolved competitors are excluded from every
  // measurement rather than queried as if their name were a hostname.
  progress(8, 'Resolving competitor domains…');
  const resolved = await resolveCompetitorDomains(project, MAX_COMPETITORS);
  // Persist what was resolved back onto the brief. Search results shift between
  // runs — "Social Beat" resolved to socialbeat.in one run and socialbeat.vn the
  // next — and benchmarking a different domain each time makes the numbers
  // incomparable. Pinning the first resolution keeps every later run measuring
  // the same competitor, and the user can correct it on the brief.
  try {
    const handles = { ...(project.competitor_handles || {}) };
    let changed = false;
    for (const r of resolved) {
      if (!r.resolved) continue;
      if (!handles[r.name] || !handles[r.name].website) {
        handles[r.name] = { ...(handles[r.name] || {}), website: r.host, _method: 'auto-resolved for measurement' };
        changed = true;
      }
    }
    if (changed && project.id) {
      dbHandle().prepare('UPDATE projects SET competitor_handles = ? WHERE id = ?')
        .run(JSON.stringify(handles), project.id);
      project.competitor_handles = handles;
    }
  } catch { /* pinning is an optimisation, never fatal */ }
  const unresolved = resolved.filter(r => !r.resolved).map(r => r.name);
  const compDomains = resolved.filter(r => r.resolved).map(r => r.host);
  const domains = [project.url, ...compDomains].filter(Boolean);
  const labelFor = host => {
    const m = resolved.find(r => r.host === hostOf(host));
    return m ? `${m.name} (${m.host})` : hostOf(host);
  };
  if (unresolved.length) {
    push('domains', `⚠ COMPETITOR DOMAINS NOT RESOLVED: ${unresolved.join(', ')}. No website could be established for ${unresolved.length > 1 ? 'these competitors' : 'this competitor'}, so NO metrics are reported for ${unresolved.length > 1 ? 'them' : 'it'} — treat them as [data needed — competitor domain unknown] and never as zero. Add the domain to the brief to include ${unresolved.length > 1 ? 'them' : 'it'} in the benchmark.`);
    sources.push(`Unresolved competitor domains: ${unresolved.join(', ')}`);
  }

  // --- Windsor.ai: the brand's OWN Search Console + GA4 truth ----------------
  if (hasWindsor()) {
    try {
      progress(14, 'Pulling Search Console & GA4 (Windsor.ai)…');
      const w = await windsorScoped(project, 'last_28d');
      if (!w.rows.length) {
        // No account on the Windsor workspace belongs to this brand. Say so.
        // Never fall back to the workspace-wide total — that is other clients'
        // traffic, and presenting it here is how a deck ends up quoting a
        // competitor's sessions as the brand's own.
        sources.push(`Windsor.ai: NO connected account matches ${project.brand}${w.matcher.host ? ' / ' + w.matcher.host : ''} — ${w.allAccounts.length} other accounts on the workspace. First-party GSC/GA4 unavailable for this brand.`);
      } else {
        const sum = windsorByDatasource(w.rows);
        if (sum.length) {
          push('gsc', `Windsor.ai — FIRST-PARTY data for ${project.brand} ONLY (matched accounts: ${w.matchedAccounts.join(', ')}), last 28 days, split by platform:\n${sum.join('\n')}`);
          sources.push(`Windsor.ai (${w.rows.length} of ${w.totalRows} rows scoped to ${w.matchedAccounts.length} account(s) for this brand)`);
        }
        const wq = windsorTop(w.rows, 'query');
        if (wq.length) {
          push('gsc', 'Google Search Console — top queries for THIS brand (impressions · clicks · avg position):\n' +
            wq.map(q => `  - ${q.key}: ${num(q.impressions)} · ${num(q.clicks)} · pos ${q.position}`).join('\n'));
          sources.push(`GSC queries (${wq.length})`);
        }
        const wp = windsorTop(w.rows, 'page');
        if (wp.length) {
          push('gsc', 'Google Search Console — top pages for THIS brand (impressions · clicks · avg position):\n' +
            wp.map(p => `  - ${p.key}: ${num(p.impressions)} · ${num(p.clicks)} · pos ${p.position}`).join('\n'));
          sources.push(`GSC pages (${wp.length})`);
        }
      }
    } catch (e) { sources.push(`Windsor.ai: skipped (${e.message})`); }
  }

  // --- Ahrefs: authority, backlinks, organic keywords ------------------------
  if (hasAhrefs()) {
    progress(28, 'Pulling authority & backlink profile (Ahrefs)…');
    // Domains fan out concurrently — one competitor's Ahrefs pull has no bearing
    // on another's, and queuing them was costing a minute for nothing.
    const lines = (await mapLimit(domains, LIMITS.domains, async (d) => {
      try {
        const [dr, bl, mt] = await Promise.all([
          ahrefsDomainRating(d).catch(() => null),
          ahrefsBacklinkStats(d).catch(() => null),
          ahrefsMetrics(d, cc).catch(() => null)
        ]);
        const bits = [];
        if (dr) bits.push(`DR ${dr.domainRating}`);
        if (bl) bits.push(`${num(bl.liveBacklinks)} live backlinks / ${num(bl.liveRefdomains)} referring domains`);
        if (mt) bits.push(`${num(mt.orgTraffic)} est. organic traffic across ${num(mt.orgKeywords)} keywords`);
        return bits.length ? `  - ${hostOf(d)}: ${bits.join(' · ')}` : null;
      } catch (e) { return `  - ${hostOf(d)}: skipped (${e.message})`; }
    })).filter(Boolean);
    if (lines.length) {
      push('authority', `Ahrefs — brand vs competitor authority:\n${lines.join('\n')}`);
      sources.push(`Ahrefs authority (${lines.length} domains)`);
    }
    if (project.url) {
      try {
        const kws = await ahrefsOrganicKeywords(project.url, cc, 30);
        if (kws.length) {
          push('keywords', `Ahrefs — ${hostOf(project.url)} top organic keywords (position · volume · KD):\n` +
            kws.map(k => `  - ${k.keyword}: #${k.position} · ${num(k.volume)}/mo · KD ${k.difficulty} · ${k.url}`).join('\n'));
          sources.push(`Ahrefs organic keywords (${kws.length})`);
        }
        const rds = await ahrefsRefDomains(project.url, 30);
        if (rds.length) {
          push('backlinks', `Ahrefs — ${hostOf(project.url)} referring domains by DR (feeds the DA-tier table):\n` +
            rds.map(r => `  - ${r.domain}: DR ${r.dr} · ${num(r.links)} links · ${num(r.dofollow)} dofollow`).join('\n'));
          sources.push(`Ahrefs referring domains (${rds.length})`);
        }
      } catch (e) { sources.push(`Ahrefs detail: skipped (${e.message})`); }
    }
  }

  // --- DataForSEO: keywords, rankings, backlinks, on-page -------------------
  if (hasDFS()) {
    try {
      progress(44, 'Pulling keyword demand (DataForSEO)…');
      const seeds = [project.brand, project.category, ...comps].filter(Boolean);
      const kws = await dfsKeywordIdeas(seeds, loc, 40);
      if (kws.length) {
        push('keywords', 'DataForSEO — category keyword demand (volume · KD · intent · CPC):\n' +
          kws.map(k => `  - ${k.keyword}: ${num(k.volume)}/mo · KD ${k.difficulty} · ${k.intent || 'n/a'} · CPC ${k.cpc || '?'}`).join('\n'));
        sources.push(`DataForSEO keywords (${kws.length}, loc ${loc})`);
      }
    } catch (e) { sources.push(`DataForSEO keywords: skipped (${e.message})`); }

    // Concurrent per-domain overviews; results appended in input order so the
    // report reads brand-first exactly as before.
    const overviews = await mapLimit(domains, LIMITS.domains, async (d) => {
      try {
        const ov = await dfsDomainOverview(d, loc);
        return ov ? `DataForSEO — ${ov.domain} organic footprint: ${num(ov.organicKeywords)} keywords · ~${num(ov.organicTraffic)} est. monthly traffic · ~${money(ov.organicCost)} traffic value · top-3 ${ov.pos1_3} · 4-10 ${ov.pos4_10} · 11-20 ${ov.pos11_20}` : null;
      } catch { return null; }
    });
    for (const line of overviews) if (line) push('authority', line);
    if (domains.length) sources.push(`DataForSEO domain overviews (${domains.length})`);

    if (project.url) {
      try {
        const ranked = await dfsRankedKeywords(project.url, loc, 30);
        if (ranked.length) {
          push('keywords', `DataForSEO — ${hostOf(project.url)} ranked keywords (position · volume · KD · est. traffic):\n` +
            ranked.map(k => `  - ${k.keyword}: #${k.position} · ${num(k.volume)}/mo · KD ${k.difficulty} · ETV ${num(k.etv)} · ${k.url}`).join('\n'));
          sources.push(`DataForSEO ranked keywords (${ranked.length})`);
        }
        const bl = await dfsBacklinkSummary(project.url);
        if (bl) {
          push('backlinks', `DataForSEO — ${bl.domain} backlink summary: rank ${bl.rank} · ${num(bl.backlinks)} backlinks · ${num(bl.referringDomains)} referring domains · spam score ${bl.spamScore} · ${num(bl.brokenBacklinks)} broken`);
          sources.push('DataForSEO backlink summary');
        }
        const comp = await dfsOrganicCompetitors(project.url, loc, 10);
        if (comp.length) {
          push('domains', 'DataForSEO — actual organic SERP competitors (who really competes, not who we assume):\n' +
            comp.map(c => `  - ${c.domain}: ${num(c.intersections)} shared keywords · ${num(c.keywords)} total keywords · ~${num(c.traffic)} traffic`).join('\n'));
          sources.push(`DataForSEO SERP competitors (${comp.length})`);
        }
      } catch (e) { sources.push(`DataForSEO detail: skipped (${e.message})`); }
    }
  }

  // --- Semrush: the cross-check layer ---------------------------------------
  if (hasSemrush()) {
    progress(62, 'Cross-checking with Semrush…');
    const lines = [];
    for (const d of domains) {
      try {
        const [dr, bl] = await Promise.all([
          semrushDomainRanks(d, sdb).catch(() => null),
          semrushBacklinkOverview(d).catch(() => null)
        ]);
        const bits = [];
        if (dr) bits.push(`${num(dr.organicKeywords)} organic keywords · ~${num(dr.organicTraffic)} traffic`);
        if (bl) bits.push(`AS ${bl.authorityScore} · ${num(bl.backlinks)} backlinks / ${num(bl.refDomains)} refdomains`);
        if (bits.length) lines.push(`  - ${hostOf(d)}: ${bits.join(' · ')}`);
      } catch (e) { lines.push(`  - ${hostOf(d)}: skipped (${e.message})`); }
    }
    if (lines.length) {
      push('authority', `Semrush — cross-check (reconcile against Ahrefs/DataForSEO above; where they disagree, say so and state which you trust and why):\n${lines.join('\n')}`);
      sources.push(`Semrush cross-check (${lines.length} domains)`);
    }
  }

  // --- FIRST-PARTY SUBSTITUTION ---------------------------------------------
  // No Search Console / GA4, or no site backend? Then the third-party tools are
  // not a cross-check any more — they are the primary evidence, so pull them
  // harder and reconcile them into one publishable set of figures rather than
  // leaving three contradictory numbers for the agent to pick from.
  const health = sourceHealth();
  if (health.substituting) {
    progress(70, 'First-party data missing — deep-diving Ahrefs + DataForSEO…');
    const missingLabel = health.missing
      .map(m => m === 'searchConsoleGa4' ? 'Google Search Console + GA4' : 'the site backend')
      .join(' and ');

    const reconciled = [];
    const authority = [];
    for (const d of domains) {
      const host = hostOf(d);
      if (!host) continue;
      // Pull the same quantity from every connected tool, in parallel.
      const [ahMetrics, ahBacklinks, ahDr, dfsOv, dfsBl, smRanks, smBl] = await Promise.all([
        hasAhrefs() ? ahrefsMetrics(d, cc).catch(() => null) : null,
        hasAhrefs() ? ahrefsBacklinkStats(d).catch(() => null) : null,
        hasAhrefs() ? ahrefsDomainRating(d).catch(() => null) : null,
        hasDFS() ? dfsDomainOverview(d, loc).catch(() => null) : null,
        hasDFS() ? dfsBacklinkSummary(d).catch(() => null) : null,
        hasSemrush() ? semrushDomainRanks(d, sdb).catch(() => null) : null,
        hasSemrush() ? semrushBacklinkOverview(d).catch(() => null) : null
      ]);

      const isBrand = host === hostOf(project.url);
      const tag = isBrand ? `${host} (BRAND)` : labelFor(host);
      reconciled.push(
        reconcile(`${tag} — est. monthly organic traffic`, {
          ahrefs: ahMetrics && ahMetrics.orgTraffic,
          dataforseo: dfsOv && dfsOv.organicTraffic,
          semrush: smRanks && smRanks.organicTraffic
        }, 'visits/mo'),
        reconcile(`${tag} — organic keywords ranked`, {
          ahrefs: ahMetrics && ahMetrics.orgKeywords,
          dataforseo: dfsOv && dfsOv.organicKeywords,
          semrush: smRanks && smRanks.organicKeywords
        }, 'keywords'),
        reconcile(`${tag} — referring domains`, {
          ahrefs: ahBacklinks && ahBacklinks.liveRefdomains,
          dataforseo: dfsBl && dfsBl.referringDomains,
          semrush: smBl && smBl.refDomains
        }, 'domains'),
        reconcile(`${tag} — total backlinks`, {
          ahrefs: ahBacklinks && ahBacklinks.liveBacklinks,
          dataforseo: dfsBl && dfsBl.backlinks,
          semrush: smBl && smBl.backlinks
        }, 'links')
      );
      authority.push({
        domain: host,
        dr: ahDr && ahDr.domainRating,
        as: smBl && smBl.authorityScore,
        rank: dfsBl && dfsBl.rank
      });
    }

    const table = reconciledBlock(
      `RECONCILED ESTIMATES (${health.available.join(' + ')}) — brand and competitors:`, reconciled);
    const auth = authorityBlock(authority);

    push('reconciliation', [
      `⚠ FIRST-PARTY DATA UNAVAILABLE — ${missingLabel} ${health.missing.length > 1 ? 'are' : 'is'} not connected for this brand.`,
      '',
      `These figures are therefore MODELLED ESTIMATES from third-party tools (${health.available.join(', ')}), not measurements of what actually happened. Every number below must be reported as an estimate, with its confidence, and never presented as Search Console or analytics truth. Where a deliverable calls for a figure only first-party data can give (actual sessions, conversions, real CTR, real impressions, indexation as Google reports it), give the third-party MODELLED ESTIMATE and label it as such in the cell (e.g. "~2,435/mo (est., Ahrefs+DFS reconciled — not GSC)"), and state once, in prose, that connecting Search Console and GA4 would replace these estimates with measurements. Never print a placeholder in a cell.`,
      '',
      'HOW THESE WERE RECONCILED. Each quantity was pulled from every connected tool and combined by an explicit rule: three sources → median (robust to one outlier); two sources within 15% → the higher figure, the larger index being the more complete; two sources 15–50% apart → geometric mean, because these quantities are ratio-scale and tools differ multiplicatively rather than additively; two sources more than 50% apart → geometric mean published with the full range and marked low confidence. Quote the reconciled value, state the method and confidence, and where confidence is low give the range rather than a single number.',
      '',
      table,
      auth ? `\n${auth}` : '',
      health.firstParty.siteBackend ? '' : '\nNO SITE BACKEND CONNECTION: derive every technical, template, media and meta finding from the rendered HTML scraped by Apify, the on-page snapshots and the Lighthouse runs above. State plainly which checks could NOT be performed without backend access (server config, plugin/theme internals, database, redirects defined server-side) rather than guessing at them.'
    ].filter(Boolean).join('\n'));

    sources.push(`First-party substitution: ${health.missing.join(', ')} missing → reconciled ${reconciled.filter(Boolean).length} metrics from ${health.available.join('+')}`);
  } else if (health.blind) {
    push('health', '⚠ NEITHER first-party data (Search Console / GA4 / site backend) NOR any third-party SEO tool (Ahrefs / DataForSEO / Semrush) is connected. This run therefore cannot carry measured figures. Do not estimate them from general knowledge and do not print placeholders: write the analysis qualitatively, state plainly in one paragraph which connections are missing and what each would supply, and keep every table to columns you can actually fill.');
    sources.push('No data sources connected — quantitative claims blocked');
  }

  // --- THE KEYWORD UNIVERSE ---------------------------------------------------
  // The keyword planner is asked for 300+ keywords with metrics; a handful of
  // ideas is not an input for that. This pulls the full universe from every
  // connected tool, merges and reconciles it, and hands the agents a real
  // dataset instead of a sample they would have to write [data needed] around.
  if (hasDFS() || hasAhrefs()) {
    try {
      const kw = require('./keywords');
      const uni = await kw.buildUniverse(project, module.exports, {
        loc, cc, lang: 'en', competitorDomains: compDomains, progress
      });
      if (uni.text) { push('keywords', uni.text); sources.push(...uni.sources); }
      else if (uni.sources) sources.push(...uni.sources);
    } catch (e) { sources.push(`Keyword universe: skipped (${e.message})`); }
  }

  // --- BACKLINK UNIVERSE ------------------------------------------------------
  // The DA-tier table, anchors, toxic candidates and the link gap — all of which
  // the off-page prompt asks for as tables, and none of which can be produced
  // from a summary count.
  if (hasDFS() || hasAhrefs()) {
    try {
      const audit = require('./audit');
      const bl = await audit.backlinkUniverse(project, module.exports, { competitorDomains: compDomains, progress });
      if (bl && bl.text) { push('backlinks', bl.text); sources.push(...bl.sources); }
    } catch (e) { sources.push(`Backlink universe: skipped (${e.message})`); }
  }

  // --- WordPress backend snapshot -------------------------------------------
  if (hasWP()) {
    try {
      progress(76, 'Reading the WordPress backend…');
      const wp = await wpSnapshot();
      if (wp) {
        const bits = [
          wp.site ? `Site: ${wp.site.title} (${wp.site.url}) · lang ${wp.site.language || 'n/a'}` : '',
          `Active theme: ${wp.activeTheme || 'unknown'}`,
          `Active plugins (${wp.activePlugins.length}): ${wp.activePlugins.join(', ') || 'none readable'}`,
          wp.inactivePlugins.length ? `Inactive plugins (dead weight): ${wp.inactivePlugins.join(', ')}` : '',
          `Media sampled: ${wp.mediaSampled} · mix: ${wp.mediaMix || 'n/a'} · ${wp.mediaWithoutAlt} without alt text`,
          `Pages (${wp.pages.length}): ${wp.pages.map(p => p.url).slice(0, 20).join(', ')}`,
          `Recent posts (${wp.posts.length}): ${wp.posts.map(p => `${p.title} [${p.date}]`).slice(0, 15).join(' | ')}`
        ].filter(Boolean);
        push('onpage', `WordPress backend (live, read via the REST API):\n${bits.map(b => `  - ${b}`).join('\n')}`);
        sources.push('WordPress backend (REST)');
      }
    } catch (e) { sources.push(`WordPress: skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), blocks, sources, live: parts.length > 0 };
  cache.set(key, result);
  // Only worth persisting if something actually came back; caching an empty
  // snapshot would lock in a transient connector outage for the whole TTL.
  if (result.live) contextToDb(key, project.id, result);
  return result;
}

/* ---- what each agent actually reads -----------------------------------------

   Which topics from the snapshot an agent is given. This is a LATENCY control
   with a quality floor: handing an agent 30k tokens it has no use for costs
   minutes of prompt processing at maximum reasoning effort and buys nothing,
   but under-feeding one is far worse than over-feeding it, so anything that
   genuinely synthesises across the audit gets everything.

   `null` means "every block" — used for the agents whose job IS the whole
   picture: the top-line audit, the fix register and the verifier. */
const ALL = null;
const TOPIC_NEEDS = {
  // Validating a brief needs to know what is connected and which domains
  // resolved. It does not need the keyword universe.
  // 'authority' is the brand-vs-competitor domain footprint — always present,
  // and precisely what an intake check reads. Listing only topics that are
  // OPTIONALLY present (health fires only when nothing is connected) would make
  // the selection empty and trip the fallback below, handing this agent the
  // whole snapshot — the opposite of the intent.
  form:            ['health', 'domains', 'authority'],
  context:         ['keywords', 'domains', 'authority'],
  algo:            ['health', 'authority'],
  auditor:         ALL,
  algo_alignment:  ['authority', 'domains', 'health'],
  keyword_audit:   ['keywords', 'domains', 'gsc', 'reconciliation'],
  listing_audit:   ['keywords', 'domains'],
  meta_audit:      ['onpage', 'keywords', 'gsc'],
  image_audit:     ['onpage', 'health'],
  technical_audit: ['onpage', 'health'],
  schema_audit:    ['onpage'],
  blog_audit:      ['gsc', 'keywords', 'onpage'],
  onpage_audit:    ['onpage', 'keywords', 'gsc'],
  offpage_audit:   ['backlinks', 'authority', 'domains'],
  structure_audit: ['onpage', 'domains'],
  ai_audit:        ['keywords', 'gsc', 'domains'],
  gmc_audit:       ['domains', 'keywords', 'health'],
  fix_register:    ALL,
  verify:          ALL
};

/* The snapshot as ONE agent should see it.

   Falls back to the whole text whenever the shape is unfamiliar — an older
   cached snapshot with no blocks, or an agent key with no entry — because a
   slower agent is always better than an under-evidenced one. */
function contextFor(agentKey, snapshot) {
  if (!snapshot || !snapshot.text) return { text: '', trimmed: false, kept: 0, total: 0 };
  const need = Object.prototype.hasOwnProperty.call(TOPIC_NEEDS, agentKey) ? TOPIC_NEEDS[agentKey] : ALL;
  const blocks = Array.isArray(snapshot.blocks) ? snapshot.blocks : null;
  if (need === ALL || !blocks || !blocks.length) {
    return { text: snapshot.text, trimmed: false, kept: snapshot.text.length, total: snapshot.text.length };
  }
  const want = new Set(need);
  // Empty blocks are dropped as well as absent ones. A topic can exist and carry
  // nothing — an Ahrefs section that failed on a units limit, a Search Console
  // block with no rows — and selecting only those would hand the agent an empty
  // prompt while looking like a successful selection.
  const kept = blocks.filter(b => want.has(b.topic) && b.text && b.text.trim().length > 40);
  /* Too little to work with on the topics this agent asked for — they were
     absent, or thin because a connector failed (an Ahrefs block that hit a units
     limit still exists, it just has almost nothing in it).

     Give it a CAPPED headline slice rather than either nothing or everything.
     Nothing under-evidences it; everything hands the smallest agent the largest
     prompt, which is exactly the latency this function exists to remove. */
  const keptChars = kept.reduce((n, b) => n + b.text.length, 0);
  const MIN_USEFUL = 4000;
  if (keptChars < MIN_USEFUL) {
    const FALLBACK_CAP = 24000;
    const text = snapshot.text.length > FALLBACK_CAP
      ? `${snapshot.text.slice(0, FALLBACK_CAP)}\n\n…[the remainder of the connector snapshot is omitted for this agent — none of it is on the topics this agent audits. Say so if you need a figure that is missing.]`
      : snapshot.text;
    return { text, trimmed: text.length < snapshot.text.length, kept: text.length,
             total: snapshot.text.length, topics: ['headline figures only'] };
  }
  const text = kept.map(b => b.text).join('\n\n');
  return { text, trimmed: text.length < snapshot.text.length, kept: text.length, total: snapshot.text.length,
           topics: [...new Set(kept.map(b => b.topic))] };
}

module.exports = {
  // credentials / health
  hasApify, hasDFS, hasWindsor, hasAhrefs, hasSemrush, hasWP, configured,
  // the per-agent view of the snapshot
  contextFor, TOPIC_NEEDS,
  // connectivity + first-party substitution + statistical reconciliation
  testConnectors, lastTest, verifiedOk, sourceHealth, resolveCompetitorDomains, looksLikeDomain, ahrefsLogin, ahrefsPassword, reconcile, reconciledBlock, authorityBlock, CONCORDANT, WIDE,
  // the injected block
  gatherContext,
  // apify
  apifyRunSync, ACTOR_WEBSITE, ACTOR_RAG, ACTOR_SERP,
  // raw transports — periods.js builds the historical calls on top of these
  dfsPost, ahrefsGet, semrushGet,
  // dataforseo
  dfsKeywordIdeas, dfsKeywordSuggestions, dfsRelatedKeywords, dfsKeywordsForSite,
  dfsBulkKeywordDifficulty, dfsSearchIntent, dfsGoogleTrends, dfsSerpIntel, dfsSearchVolume,
  dfsRankedKeywords, dfsDomainOverview, dfsOrganicCompetitors,
  dfsBacklinkSummary, dfsReferringDomains, dfsAnchors, dfsBulkSpamScore,
  dfsInstantPage, dfsLighthouse, serpOrganic,
  // ahrefs
  ahrefsDomainRating, ahrefsBacklinkStats, ahrefsMetrics, ahrefsOrganicKeywords,
  ahrefsRefDomains, ahrefsKeywordOverview, ahrefsMatchingTerms, ahrefsRelatedTerms,
  // semrush
  semrushDomainRanks, semrushOrganicPositions, semrushBacklinkOverview,
  // windsor
  windsorFetch, windsorSummary, windsorSearchConsole,
  windsorScoped, windsorByDatasource, windsorTop, brandMatcher, rowMatchesBrand, windsorRaw, windsorRange, windsorSearchConsoleRange,
  // wordpress
  wpGet, wpSnapshot,
  // helpers
  locationCode, iso2For, semrushDb, hostOf
};
