// Ahrefs API v3 — the authority and search-side view of the brand and each
// competitor: domain rating, organic traffic and keywords, and — the part a
// performance audit needs — Ahrefs' estimate of each domain's PAID search
// traffic, paid keyword count and paid traffic cost. Those are modelled
// estimates from Ahrefs' own crawl of the ad auction, not spend figures, and the
// agents are told to label them that way.
//
// Ahrefs API v3 authenticates with a bearer token only. The login name and
// password sign in to the web app and carry no API rights; they are stored for
// reference because the user supplies them, and Settings says so.
const https = require('https');
const { cred } = require('./creds');
const cancel = require('./cancel');

const token = () => cred('ahrefs_api_key', 'AHREFS_API_KEY') || cred('ahrefs_token');
const login = () => cred('ahrefs_login', 'AHREFS_LOGIN');
const password = () => cred('ahrefs_password', 'AHREFS_PASSWORD');
// Only the key decides whether Ahrefs can be called. The other two are reference.
const configured = () => !!token();

const today = () => new Date().toISOString().slice(0, 10);
const hostOf = u => {
  const s = String(u || '').trim();
  if (!s) return '';
  try { return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, ''); }
  catch { return s.replace(/^www\./, '').split('/')[0]; }
};

// Ahrefs wants a two-letter country code; DataForSEO wants a numeric location.
// They are kept separate rather than derived from each other so neither silently
// takes the other's default.
const COUNTRIES = {
  india: 'in', 'united states': 'us', usa: 'us', us: 'us', uk: 'gb',
  'united kingdom': 'gb', uae: 'ae', singapore: 'sg', australia: 'au',
  canada: 'ca', germany: 'de', france: 'fr', japan: 'jp', brazil: 'br'
};
function countryCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [name, code] of Object.entries(COUNTRIES)) if (g.includes(name)) return code;
  return 'us';   // Ahrefs' default market
}

let lastError = '';
const getLastError = () => lastError;

function get(endpoint, params, timeoutMs = 90000) {
  const t = token();
  if (!t) return Promise.reject(new Error('Ahrefs not configured'));
  const qs = new URLSearchParams(params).toString();
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.ahrefs.com', path: `/v3/${endpoint}?${qs}`, method: 'GET',
      timeout: timeoutMs,
      headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' }
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => { d += c; if (d.length > 8e6) { req.destroy(); reject(new Error('Ahrefs: response too large')); } });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(d); } catch { /* fall through */ }
        if (res.statusCode === 401 || res.statusCode === 403) {
          lastError = `Ahrefs rejected the API key (HTTP ${res.statusCode}). Generate one under Account settings → API keys — the web sign-in password will not work.`;
          return reject(new Error(lastError));
        }
        if (res.statusCode !== 200) {
          lastError = `Ahrefs: HTTP ${res.statusCode}${j && j.error ? ` — ${j.error}` : ''}`;
          return reject(new Error(lastError));
        }
        if (j && j.error) { lastError = `Ahrefs: ${j.error}`; return reject(new Error(lastError)); }
        lastError = '';
        resolve(j || {});
      });
    });
    req.on('error', e => { lastError = `Ahrefs: ${e.message}`; reject(new Error(lastError)); });
    req.on('timeout', () => { req.destroy(); lastError = 'Ahrefs: timed out'; reject(new Error(lastError)); });
    cancel.track(req);
    req.end();
  });
}

// Does the key work, and what is left on the quota? Used by "Save & test".
async function test() {
  if (!configured()) return { ok: false, message: 'No Ahrefs API key configured.' };
  try {
    const j = await get('subscription-info/limits-and-usage', {}, 30000);
    const u = j.limits_and_usage || j;
    const used = u.units_usage_api_key ?? u.units_usage_workspace ?? null;
    const limit = u.units_limit_workspace ?? null;
    return {
      ok: true,
      message: `Connected${limit != null ? ` — ${Number(used || 0).toLocaleString()} of ${Number(limit).toLocaleString()} units used${u.subscription ? ` on the ${u.subscription} plan` : ''}` : '.'}`,
      units_used: used, units_limit: limit
    };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// ---- the reads --------------------------------------------------------------



// Who ranks for a category query, with authority and traffic per result.
async function serp(keyword, country = 'us', limit = 20) {
  if (!keyword) return null;
  const j = await get('serp-overview/serp-overview', {
    keyword, country, date: today(), top_positions: limit,
    select: 'position,url,title,domain_rating,traffic,backlinks'
  });
  const rows = (j.positions || j.serp_overview || []).map(r => ({
    position: r.position ?? null, url: r.url || '', title: r.title || '',
    dr: r.domain_rating ?? null, traffic: r.traffic ?? null,
  })).slice(0, limit);
  return { keyword, rows };
}

// Category keyword demand and difficulty.
async function keywordOverview(keywords, country = 'us') {
  const list = (keywords || []).filter(Boolean).slice(0, 20);
  if (!list.length) return [];
  const j = await get('keywords-explorer/overview', {
    keywords: list.join(','), country,
    select: 'keyword,difficulty,volume_monthly,cpc,clicks,parent_topic'
  });
  return (j.keywords || []).map(k => ({
    keyword: k.keyword, difficulty: k.difficulty ?? null, volume: k.volume_monthly ?? null,
    cpc: k.cpc ?? null, clicks: k.clicks ?? null, parentTopic: k.parent_topic || ''
  }));
}

// Domain rating — the authority scale Ahrefs uses.
async function domainRating(target) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await get('site-explorer/domain-rating', { target: host, date: today() });
  const d = j.domain_rating || j;
  return d ? { domain: host, dr: d.domain_rating ?? null, rank: d.ahrefs_rank ?? null } : null;
}

async function metrics(target, country = 'us') {
  const host = hostOf(target);
  if (!host) return null;
  const j = await get('site-explorer/metrics', {
    target: host, mode: 'domain', date: today(), country, volume_mode: 'monthly'
  });
  const m = j.metrics || j;
  return m ? {
    domain: host, orgTraffic: m.org_traffic ?? null, orgKeywords: m.org_keywords ?? null,
    orgCostCents: m.org_cost ?? null, paidTraffic: m.paid_traffic ?? null,
    paidKeywords: m.paid_keywords ?? null, paidCostCents: m.paid_cost ?? null
  } : null;
}


module.exports = {
  configured, token, login, password, countryCode, test, get, getLastError, hostOf,
  serp, keywordOverview, domainRating, metrics
};
