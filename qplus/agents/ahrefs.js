// Ahrefs API v3 client.
//
// WHY AN SEO TOOL IS IN A QUORA APP. A large share of Quora's reach is not
// on Quora. People search Google, land on a five-year-old question page, and read it —
// which is why "best X quora" is one of the most-typed patterns in the category
// and why Quora content ranks the way it does. A Quora strategy that only
// looks at follower counts is measuring the smaller half of the platform.
//
// So Ahrefs is used here for four reads a Quora strategist actually needs, none
// of which Quora's own API can answer:
//
//   1. A COMMUNITY'S SEARCH FOOTPRINT. `site-explorer/metrics` in prefix mode
//      against `quora.com/topic/<name>` (or `<space>.quora.com`) returns that
//      community's organic traffic and
//      keyword count. This is a completely different measure of a community's
//      reach from its follower count — a 40k-follower community that pulls
//      200k/month from Google is a bigger opportunity than a 400k-member one that
//      pulls nothing, and nothing else in this app can see that.
//   2. WHICH QUORA QUESTIONS ALREADY RANK for the category's queries, and how
//      strong they are.
//   3. WHETHER QUORA ALREADY LINKS TO THE BRAND — the referring-domain row for
//      quora.com on the brand's own domain. Existing links mean existing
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
  return 'us';   // Quora's own centre of gravity, and Ahrefs' default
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

// A COMMUNITY'S SEARCH FOOTPRINT. The read that has no substitute: how much
// organic traffic a community pulls from Google, and on how many keywords.
async function communitySearchFootprint(name, kind = 'topic', country = 'us') {
  const clean = String(name || '').trim();
  if (!clean) return null;
  // Quora Spaces live on a SUBDOMAIN (humanity.quora.com) while Topics live on a
  // PATH (quora.com/topic/X). They therefore need different Ahrefs targets and
  // modes — asking for a Space in prefix mode against quora.com/topic returns
  // nothing, which reads exactly like a community with no search traffic.
  const target = kind === 'space'
    ? `${clean.replace(/[^a-zA-Z0-9-]/g, '')}.quora.com`
    : `quora.com/topic/${clean.replace(/\s+/g, '-')}`;
  const mode = kind === 'space' ? 'subdomains' : 'prefix';
  const j = await get('site-explorer/metrics', {
    target, mode, date: today(), country, volume_mode: 'monthly'
  });
  const m = j.metrics || j;
  if (!m) return null;
  return {
    community: clean, kind, target,
    orgTraffic: m.org_traffic ?? null,
    orgKeywords: m.org_keywords ?? null,
    orgCostCents: m.org_cost ?? null
  };
}

// The Quora URLs that pull the most search traffic for a community — i.e. the
// question pages that are still working years after they were answered.
async function communityTopPages(name, kind = 'topic', country = 'us', limit = 15) {
  const clean = String(name || '').trim();
  if (!clean) return [];
  const target = kind === 'space'
    ? `${clean.replace(/[^a-zA-Z0-9-]/g, '')}.quora.com`
    : `quora.com/topic/${clean.replace(/\s+/g, '-')}`;
  const mode = kind === 'space' ? 'subdomains' : 'prefix';
  const j = await get('site-explorer/top-pages', {
    target, mode, date: today(), country, limit,
    select: 'url,sum_traffic,keywords,top_keyword,top_keyword_volume',
    order_by: 'sum_traffic:desc'
  });
  return (j.pages || []).map(p => ({
    url: p.url, traffic: p.sum_traffic ?? null, keywords: p.keywords ?? null,
    topKeyword: p.top_keyword || '', topVolume: p.top_keyword_volume ?? null
  })).slice(0, limit);
}

// Who ranks for a category query, and which of them are Quora.
async function serp(keyword, country = 'us', limit = 20) {
  if (!keyword) return null;
  const j = await get('serp-overview/serp-overview', {
    keyword, country, date: today(), top_positions: limit,
    select: 'position,url,title,domain_rating,traffic,backlinks'
  });
  const rows = (j.positions || j.serp_overview || []).map(r => ({
    position: r.position ?? null, url: r.url || '', title: r.title || '',
    dr: r.domain_rating ?? null, traffic: r.traffic ?? null,
    quora: /(^|\/\/|\.)quora\.com/i.test(r.url || '')
  })).slice(0, limit);
  return { keyword, rows, quoraCount: rows.filter(r => r.quora).length };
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
// Quora link or mention is actually worth to each of them.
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

// DOES QUORA ALREADY LINK TO THIS BRAND? Existing links mean existing
// conversation — the cheapest thing a strategy can build on, and the fastest
// check on whether a brand is already being talked about.
async function quoraBacklinks(target, limit = 60) {
  const host = hostOf(target);
  if (!host) return null;
  const j = await get('site-explorer/refdomains', {
    target: host, mode: 'domain', date: today(), limit,
    select: 'domain,domain_rating,links_to_target,dofollow_links,first_seen,last_seen',
    order_by: 'links_to_target:desc'
  });
  const all = j.refdomains || [];
  // Quora Spaces are subdomains, so a link can arrive from quora.com OR from
  // <space>.quora.com — matching only the apex would under-report the brand's
  // existing Quora footprint.
  const rows = all.filter(d => /(^|\.)quora\.com$/i.test(String(d.domain || '')));
  if (!rows.length) return { domain: host, totalRefDomains: all.length, quora: null };
  const sum = (k) => rows.reduce((a, d) => a + (Number(d[k]) || 0), 0);
  const dates = rows.map(d => d.first_seen).filter(Boolean).sort();
  const last = rows.map(d => d.last_seen).filter(Boolean).sort();
  return {
    domain: host,
    totalRefDomains: all.length,
    quora: {
      domains: rows.length,
      links: sum('links_to_target'),
      dofollow: sum('dofollow_links'),
      dr: rows[0].domain_rating ?? null,
      firstSeen: dates[0] || '',
      lastSeen: last[last.length - 1] || ''
    }
  };
}

module.exports = {
  configured, token, login, password, countryCode, test, get, getLastError, hostOf,
  communitySearchFootprint, communityTopPages, serp, keywordOverview,
  domainRating, metrics, quoraBacklinks
};
