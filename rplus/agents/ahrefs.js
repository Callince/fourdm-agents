// Ahrefs API v3 client.
//
// WHY AN SEO TOOL IS IN A REDDIT APP. A large share of Reddit's reach is not
// on Reddit. People search Google, land on a five-year-old thread, and read it —
// which is why "best X reddit" is one of the most-typed patterns in the category
// and why Reddit content ranks the way it does. A Reddit strategy that only
// looks at subscriber counts is measuring the smaller half of the platform.
//
// So Ahrefs is used here for four reads a Reddit strategist actually needs, none
// of which Reddit's own API can answer:
//
//   1. A COMMUNITY'S SEARCH FOOTPRINT. `site-explorer/metrics` in prefix mode
//      against `reddit.com/r/<name>` returns that subreddit's organic traffic and
//      keyword count. This is a completely different measure of a community's
//      reach from its subscriber count — a 40k-member community that pulls
//      200k/month from Google is a bigger opportunity than a 400k-member one that
//      pulls nothing, and nothing else in this app can see that.
//   2. WHICH REDDIT THREADS ALREADY RANK for the category's queries, and how
//      strong they are.
//   3. WHETHER REDDIT ALREADY LINKS TO THE BRAND — the referring-domain row for
//      reddit.com on the brand's own domain. Existing links mean existing
//      conversation, and they are the cheapest thing to build on.
//   4. Category keyword demand and the brand's and competitors' authority, for
//      sizing.
//
// AUTHENTICATION. Ahrefs API v3 takes a BEARER TOKEN and nothing else. The login
// name and password stored alongside it sign in to the Ahrefs web app and carry
// no API rights whatsoever; they are kept because the brief asked for all three
// and because it is useful to record which account a key belongs to, but this
// module authenticates with the key alone and says so.
const https = require('https');
const { getSetting } = require('../db');
const cancel = require('./cancel');

const token = () => (getSetting('ahrefs_api_key') || getSetting('ahrefs_token') || process.env.AHREFS_API_KEY || '').trim();
const login = () => (getSetting('ahrefs_login') || process.env.AHREFS_LOGIN || '').trim();
const password = () => (getSetting('ahrefs_password') || process.env.AHREFS_PASSWORD || '').trim();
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
  return 'us';   // Reddit's own centre of gravity, and Ahrefs' default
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

// A SUBREDDIT'S SEARCH FOOTPRINT. The read that has no substitute: how much
// organic traffic a community pulls from Google, and on how many keywords.
async function subredditSearchFootprint(subreddit, country = 'us') {
  const name = String(subreddit || '').replace(/^\/?r\//i, '').trim();
  if (!name) return null;
  const j = await get('site-explorer/metrics', {
    target: `reddit.com/r/${name}/`, mode: 'prefix', date: today(), country, volume_mode: 'monthly'
  });
  const m = j.metrics || j;
  if (!m) return null;
  return {
    subreddit: name,
    orgTraffic: m.org_traffic ?? null,
    orgKeywords: m.org_keywords ?? null,
    orgCostCents: m.org_cost ?? null
  };
}

// The Reddit URLs that pull the most search traffic for a community — i.e. the
// threads that are still working years after they were posted.
async function subredditTopPages(subreddit, country = 'us', limit = 15) {
  const name = String(subreddit || '').replace(/^\/?r\//i, '').trim();
  if (!name) return [];
  const j = await get('site-explorer/top-pages', {
    target: `reddit.com/r/${name}/`, mode: 'prefix', date: today(), country, limit,
    select: 'url,sum_traffic,keywords,top_keyword,top_keyword_volume',
    order_by: 'sum_traffic:desc'
  });
  return (j.pages || []).map(p => ({
    url: p.url, traffic: p.sum_traffic ?? null, keywords: p.keywords ?? null,
    topKeyword: p.top_keyword || '', topVolume: p.top_keyword_volume ?? null
  })).slice(0, limit);
}

// Who ranks for a category query, and which of them are Reddit.
async function serp(keyword, country = 'us', limit = 20) {
  if (!keyword) return null;
  const j = await get('serp-overview/serp-overview', {
    keyword, country, date: today(), top_positions: limit,
    select: 'position,url,title,domain_rating,traffic,backlinks'
  });
  const rows = (j.positions || j.serp_overview || []).map(r => ({
    position: r.position ?? null, url: r.url || '', title: r.title || '',
    dr: r.domain_rating ?? null, traffic: r.traffic ?? null,
    reddit: /(^|\/\/|\.)reddit\.com/i.test(r.url || '')
  })).slice(0, limit);
  return { keyword, rows, redditCount: rows.filter(r => r.reddit).length };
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

// Domain authority for the brand and its competitors — context for how much a
// Reddit link or mention is actually worth to each of them.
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
    paidTraffic: m.paid_traffic ?? null
  } : null;
}

// DOES REDDIT ALREADY LINK TO THIS BRAND? Existing links mean existing
// conversation — the cheapest thing a strategy can build on, and the fastest
// check on whether a brand is already being talked about.
async function redditBacklinks(target, limit = 60) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await get('site-explorer/refdomains', {
    target: host, mode: 'domain', date: today(), limit,
    select: 'domain,domain_rating,links_to_target,dofollow_links,first_seen,last_seen',
    order_by: 'links_to_target:desc'
  });
  const all = j.refdomains || [];
  const red = all.find(d => /(^|\.)reddit\.com$/i.test(String(d.domain || '')));
  return {
    domain: host,
    totalRefDomains: all.length,
    reddit: red ? {
      links: red.links_to_target ?? null, dofollow: red.dofollow_links ?? null,
      dr: red.domain_rating ?? null, firstSeen: red.first_seen || '', lastSeen: red.last_seen || ''
    } : null
  };
}

module.exports = {
  configured, token, login, password, countryCode, test, get, getLastError, hostOf,
  subredditSearchFootprint, subredditTopPages, serp, keywordOverview,
  domainRating, metrics, redditBacklinks
};
