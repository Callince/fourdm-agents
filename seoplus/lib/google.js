// Direct Google data — one "Sign in with Google" for four first-party sources:
//
//   • Search Console API     — query / page / date rows straight from Google
//                              (searchAnalytics.query, paged to 200k rows);
//   • URL Inspection API     — Google's OWN view of each priority URL: indexed or
//                              not, the canonical Google chose, last crawl, fetch
//                              and robots state, rich-result verdicts;
//   • BigQuery bulk export   — the complete, unsampled Search Console export
//                              (searchdata_site_impression / _url_impression),
//                              used for every date range it covers;
//   • Business Profile       — locations, daily performance (searches, maps views,
//                              calls, website clicks, directions), reviews and
//                              the search terms people used to find them.
//
// Sign-in, as in Performance Audit+: the person types the account's password on
// GOOGLE'S page (with its 2-step check) and approves READ-ONLY access; this app
// receives a refresh token, never a password, and refreshes access itself. Any
// number of logins (one per client is typical); each property is read with the
// login that can see it. Business Profile needs Google's only GBP scope
// (business.manage), so it is asked for separately, only when its button is used;
// SEOAudit++ only ever READS with it.
//
// Setup (once): a Google Cloud OAuth client (type "Web application") with the
// redirect URI http://localhost:5010/oauth/google/callback, its id + secret in
// Settings, and these APIs enabled on that project: Search Console API, BigQuery
// API, and — for Business Profile — My Business Account Management, My Business
// Business Information, Business Profile Performance (GBP access is granted by
// Google on application).
const crypto = require('crypto');
const db = require('../db');
const keys = require('./keys');
const { cached } = require('./http');

const DAY = 864e5;
const PORT = process.env.PORT || 4995;
// SP_BASE_URL / APP_PUBLIC_URL (set by the dashboard gateway): a public deployment gets Google back to itself, not to localhost.
const REDIRECT = () => `${db.getSetting('public_base_url') || process.env.SP_BASE_URL || process.env.APP_PUBLIC_URL || `http://localhost:${PORT}`}/oauth/google/callback`;
const SCOPES = {
  base: ['openid', 'email', 'https://www.googleapis.com/auth/webmasters.readonly', 'https://www.googleapis.com/auth/bigquery.readonly'],
  gbp: ['https://www.googleapis.com/auth/business.manage'],
  merchant: ['https://www.googleapis.com/auth/content']
};
const SCOPE_NAMES = { 'https://www.googleapis.com/auth/webmasters.readonly': 'Search Console (read-only)', 'https://www.googleapis.com/auth/bigquery.readonly': 'BigQuery (read-only)', 'https://www.googleapis.com/auth/business.manage': 'Business Profile', 'https://www.googleapis.com/auth/content': 'Merchant Center' };

db.db.exec(`CREATE TABLE IF NOT EXISTS google_conn (
  id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE, token TEXT NOT NULL, scopes TEXT DEFAULT '', updated_at INTEGER);`);

const form = o => new URLSearchParams(o).toString();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clientId = () => keys.get('google_oauth_client_id');
const clientSecret = () => keys.get('google_oauth_client_secret');
const ready = () => !!(clientId() && clientSecret());
const rows = () => db.db.prepare('SELECT * FROM google_conn ORDER BY updated_at DESC').all();
const rowById = id => db.db.prepare('SELECT * FROM google_conn WHERE id = ?').get(Number(id));
const has = (row, scope) => String(row.scopes || '').split(' ').includes(scope);

// ---- sign-in ------------------------------------------------------------------------------------
// CSRF state lives in this process (15 min), so a sign-in link can be opened in a
// private window — the client's Google login then never stays in the agency browser.
const states = new Map();
function newState(feature) {
  const s = crypto.randomBytes(18).toString('hex');
  states.set(s, { feature, at: Date.now() });
  for (const [k, v] of states) if (Date.now() - v.at > 15 * 60e3) states.delete(k);
  return s;
}
function authUrl({ gbp = false, merchant = false } = {}) {
  if (!ready()) throw new Error('Add the Google OAuth Client ID and Client Secret in Settings first (one-time setup).');
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + form({
    client_id: clientId(), redirect_uri: REDIRECT(), response_type: 'code',
    scope: [...SCOPES.base, ...(gbp ? SCOPES.gbp : []), ...(merchant ? SCOPES.merchant : [])].join(' '), access_type: 'offline',
    prompt: 'select_account consent', include_granted_scopes: 'true', state: newState(merchant ? 'merchant' : gbp ? 'gbp' : 'base')
  });
}
const tok = new Map(), errs = new Map();
async function tokenCall(body) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(body), signal: AbortSignal.timeout(30000) });
      const j = await r.json().catch(() => ({}));
      if (r.status >= 500) { await sleep(1500 * (i + 1)); continue; }
      return { status: r.status, json: j };
    } catch (e) { if (i === 2) return { status: 0, json: { error: e.message } }; await sleep(1500 * (i + 1)); }
  }
  return { status: 0, json: {} };
}
async function callback(q) {
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'Access was not allowed on Google\'s page — sign in again and press Allow.' : `Google sign-in was not completed: ${q.get('error')}`);
  const st = states.get(q.get('state')); states.delete(q.get('state'));
  if (!st || Date.now() - st.at > 15 * 60e3) throw new Error('This sign-in link expired or did not start in this app — press "Sign in with Google" again.');
  const r = await tokenCall({ code: q.get('code'), client_id: clientId(), client_secret: clientSecret(), redirect_uri: REDIRECT(), grant_type: 'authorization_code' });
  if (r.status !== 200 || !r.json.access_token) throw new Error(`Google refused the sign-in: ${r.json.error_description || r.json.error || r.status}`);
  let email = '';
  try { email = JSON.parse(Buffer.from(String(r.json.id_token || '').split('.')[1] || '', 'base64url').toString('utf8')).email || ''; } catch { /* no id token */ }
  const granted = String(r.json.scope || '').split(' ').filter(Boolean);
  const prev = db.db.prepare('SELECT * FROM google_conn WHERE email = ?').get(email || '');
  // Re-consent for one more feature keeps the old refresh token if Google did not send a new one.
  const refresh = r.json.refresh_token || (prev && prev.token);
  if (!refresh) throw new Error('Google did not issue a refresh token. In that Google account open myaccount.google.com → Security → Third-party access, remove this app, then sign in again.');
  const scopes = [...new Set([...(prev ? String(prev.scopes).split(' ') : []), ...granted])].filter(Boolean).join(' ');
  db.db.prepare('INSERT INTO google_conn(email, token, scopes, updated_at) VALUES(?,?,?,?) ON CONFLICT(email) DO UPDATE SET token=excluded.token, scopes=excluded.scopes, updated_at=excluded.updated_at')
    .run(email || `google-${Date.now()}`, refresh, scopes, Date.now());
  const row = db.db.prepare('SELECT * FROM google_conn WHERE email = ?').get(email || '');
  if (row) { tok.set(row.id, { token: r.json.access_token, exp: Date.now() + Math.max(60, (r.json.expires_in || 3600) - 120) * 1000 }); errs.delete(row.id); }
  const wanted = [...SCOPES.base, ...(st.feature === 'gbp' ? SCOPES.gbp : []), ...(st.feature === 'merchant' ? SCOPES.merchant : [])].filter(s => s.startsWith('https'));
  const missing = wanted.filter(s => !scopes.split(' ').includes(s)).map(s => SCOPE_NAMES[s] || s);
  siteCache.clear();
  return { email, missing, feature: st.feature };
}
async function accessToken(id) {
  const row = rowById(id); if (!row) return null;
  const c = tok.get(row.id);
  if (c && Date.now() < c.exp) return c.token;
  if (!ready()) { errs.set(row.id, 'The Google OAuth Client ID / secret is missing in Settings.'); return null; }
  const r = await tokenCall({ client_id: clientId(), client_secret: clientSecret(), refresh_token: row.token, grant_type: 'refresh_token' });
  if (r.status !== 200 || !r.json.access_token) {
    errs.set(row.id, r.json.error === 'invalid_grant' ? `The Google sign-in for ${row.email} expired or was revoked (a password change does this) — sign in with it again.` : `Google token refresh failed for ${row.email}: ${r.json.error_description || r.json.error || r.status}`);
    return null;
  }
  errs.delete(row.id);
  tok.set(row.id, { token: r.json.access_token, exp: Date.now() + Math.max(60, (r.json.expires_in || 3600) - 120) * 1000 });
  return r.json.access_token;
}
async function disconnect(id) {
  const row = rowById(id); if (!row) return;
  fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ token: row.token }), signal: AbortSignal.timeout(15000) }).catch(() => {});
  db.db.prepare('DELETE FROM google_conn WHERE id = ?').run(row.id); tok.delete(row.id); errs.delete(row.id); siteCache.clear();
}
function status() {
  return {
    ready: ready(), redirect_uri: REDIRECT(),
    accounts: rows().map(r => ({ id: r.id, email: r.email, search_console: has(r, SCOPES.base[2]), bigquery: has(r, SCOPES.base[3]), business_profile: has(r, SCOPES.gbp[0]), merchant_center: has(r, SCOPES.merchant[0]), error: errs.get(r.id) || null })),
    bigquery: { project: db.getSetting('bq_project') || '', dataset: db.getSetting('bq_dataset') || 'searchconsole', location: db.getSetting('bq_location') || '' }
  };
}
const connected = scope => rows().some(r => has(r, scope));

// ---- one API call: token, retries on 429/5xx (Retry-After), one refresh on 401 -------------------
async function gapi(id, url, { method = 'GET', body, timeoutMs = 60000 } = {}) {
  let refreshed = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const t = await accessToken(id);
    if (!t) throw new Error(errs.get(Number(id)) || 'Google login unavailable');
    let r;
    try {
      r = await fetch(url, { method, headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) { if (attempt === 4) throw new Error(`Google API unreachable: ${e.message}`); await sleep(1500 * 2 ** attempt); continue; }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && !refreshed) { tok.delete(Number(id)); refreshed = true; continue; }
    if (r.status === 429 || r.status >= 500) { const ra = Number(r.headers.get('retry-after')); await sleep(ra > 0 ? Math.min(ra, 60) * 1000 : 2000 * 2 ** attempt); continue; }
    if (!r.ok) { const e = new Error(`Google ${new URL(url).hostname}: ${(j.error && (j.error.message || j.error.status)) || `HTTP ${r.status}`}`); e.status = r.status; throw e; }
    return j;
  }
  throw new Error(`Google ${new URL(url).hostname}: still rate-limited after 5 tries`);
}

// ---- Search Console: which login sees which property ----------------------------------------------
const normName = s => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^sc-domain:/, '').replace(/^www\./, '').replace(/\/$/, '');
const siteCache = new Map();
async function sites() {
  if (siteCache.has('all') && Date.now() - siteCache.get('all').at < 6 * 36e5) return siteCache.get('all').list;
  const list = [];
  await Promise.all(rows().filter(r => has(r, SCOPES.base[2])).map(async r => {
    try {
      const j = await gapi(r.id, 'https://www.googleapis.com/webmasters/v3/sites', { timeoutMs: 30000 });
      for (const s of j.siteEntry || []) if (s.permissionLevel !== 'siteUnverifiedUser') list.push({ conn: r.id, email: r.email, siteUrl: s.siteUrl, permission: s.permissionLevel, key: normName(s.siteUrl) });
    } catch { /* that login's error is shown in Settings */ }
  }));
  siteCache.set('all', { at: Date.now(), list });
  return list;
}
// Map Windsor-style account ids (site URLs) to properties a Google login can read.
// Every id needs an exact property match or the call stays on the old source — sources
// are never mixed inside one range. A domain property already covers its subdomains, so
// a subdomain id beside it is dropped (summing both would double-count).
async function resolveSites(ids) {
  const all = await sites();
  const out = [];
  for (const id of ids || []) {
    const k = normName(id);
    const exact = all.filter(s => s.key === k);
    const pick = exact.find(s => s.siteUrl === id) || exact.find(s => !s.siteUrl.startsWith('sc-domain:')) || exact[0];
    // No property of its own, but a domain property of a parent covers it (sc-domain:x holds shop.x).
    const parent = !pick && all.find(s => s.siteUrl.startsWith('sc-domain:') && k.endsWith('.' + s.key));
    if (!pick && !parent) return null;
    if (!out.includes(pick || parent)) out.push(pick || parent);
  }
  return out.filter(s => !out.some(o => o !== s && o.siteUrl.startsWith('sc-domain:') && s.key !== o.key && s.key.endsWith('.' + o.key)));
}
const DIMS = { query: ['query'], page: ['page'], both: ['query', 'page'], date: ['date'], querydate: ['date', 'query'] };
async function searchAnalytics(site, from, to, dims) {
  const closed = to && (Date.now() - new Date(to + 'T00:00:00Z').getTime()) > 4 * DAY;
  return cached('gsc-api', [site.siteUrl, from, to, dims], closed ? 365 * DAY : DAY / 4, async () => {
    const d = DIMS[dims] || DIMS.query, out = [];
    for (let start = 0; start < 200000; start += 25000) {
      const j = await gapi(site.conn, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site.siteUrl)}/searchAnalytics/query`, { method: 'POST', body: { startDate: from, endDate: to, dimensions: d, rowLimit: 25000, startRow: start, dataState: 'final' }, timeoutMs: 120000 });
      for (const r of j.rows || []) { const o = { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }; d.forEach((k, i) => { o[k] = r.keys[i]; }); out.push(o); }
      if (!j.rows || j.rows.length < 25000) break;
    }
    return out;
  });
}

// ---- BigQuery bulk export ------------------------------------------------------------------------
const bqConf = () => ({ project: db.getSetting('bq_project') || '', dataset: db.getSetting('bq_dataset') || 'searchconsole', location: db.getSetting('bq_location') || '' });
let bqConn = null;
async function bq(sql, params = {}) {
  const c = bqConf();
  if (!c.project) throw new Error('BigQuery project not set');
  const cands = bqConn ? [bqConn] : rows().filter(r => has(r, SCOPES.base[3])).map(r => r.id);
  if (!cands.length) throw new Error('No Google login with BigQuery access');
  const queryParameters = Object.entries(params).map(([name, v]) => Array.isArray(v)
    ? { name, parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } }, parameterValue: { arrayValues: v.map(x => ({ value: String(x) })) } }
    : { name, parameterType: { type: /^\d{4}-\d\d-\d\d$/.test(v) ? 'DATE' : 'STRING' }, parameterValue: { value: String(v) } });
  let last;
  for (const id of cands) {
    try {
      let j = await gapi(id, `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(c.project)}/queries`, { method: 'POST', timeoutMs: 120000,
        body: { query: sql, useLegacySql: false, parameterMode: 'NAMED', queryParameters, timeoutMs: 60000, maxResults: 50000, ...(c.location ? { location: c.location } : {}) } });
      const jobId = j.jobReference && j.jobReference.jobId, loc = (j.jobReference && j.jobReference.location) || c.location;
      const fields = () => (j.schema && j.schema.fields || []).map(f => f.name);
      let names = fields(), out = [];
      for (let polls = 0; !j.jobComplete && polls < 60; polls++) {
        await sleep(2000);
        j = await gapi(id, `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(c.project)}/queries/${jobId}?maxResults=50000${loc ? `&location=${loc}` : ''}`, { timeoutMs: 60000 });
        names = fields();
      }
      if (!j.jobComplete) throw new Error('BigQuery query did not finish in 2 minutes');
      for (;;) {
        for (const r of j.rows || []) out.push(Object.fromEntries(r.f.map((x, i) => [names[i], x.v])));
        if (!j.pageToken || out.length >= 400000) break;
        j = await gapi(id, `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(c.project)}/queries/${jobId}?maxResults=50000&pageToken=${encodeURIComponent(j.pageToken)}${loc ? `&location=${loc}` : ''}`, { timeoutMs: 60000 });
      }
      bqConn = id;
      return out;
    } catch (e) { last = e; }
  }
  throw last;
}
const T = name => { const c = bqConf(); return `\`${c.project}.${c.dataset}.${name}\``; };
// The export's site_url is the property as written in Search Console.
// Which export properties hold the brand's data. The export says which properties it
// contains: per id, the domain property (sc-domain:x) when exported, else its URL-prefix
// properties. A subdomain is dropped only when its parent is read as a DOMAIN property
// (which already contains it) — summing both would double-count.
const variants = k => [`sc-domain:${k}`, `https://${k}/`, `https://www.${k}/`, `http://${k}/`, `http://www.${k}/`];
async function bqCoverage(ids) {
  return cached('gsc-bq-cov', [bqConf(), ids], DAY / 4, async () => {
    const keysOf = [...new Set(ids.map(normName))];
    const r = await bq(`SELECT site_url, MIN(data_date) AS first, MAX(data_date) AS last FROM ${T('searchdata_site_impression')} WHERE site_url IN UNNEST(@sites) GROUP BY site_url`, { sites: keysOf.flatMap(variants) });
    const have = new Map(r.map(x => [x.site_url, x]));
    const chosen = [];
    for (const k of keysOf) {
      const dom = have.get(`sc-domain:${k}`);
      const pick = dom ? [dom] : variants(k).slice(1).map(v => have.get(v)).filter(Boolean);
      if (!pick.length) return null;                                   // one id not exported → not this source
      for (const p of pick) chosen.push({ ...p, key: k, domain: !!dom });
    }
    const sites = chosen.filter(c => !chosen.some(o => o.domain && o.key !== c.key && c.key.endsWith('.' + o.key)));
    return { sites: sites.map(c => c.site_url), first: sites.reduce((a, c) => (!a || c.first > a ? c.first : a), ''), last: sites.reduce((a, c) => (!a || c.last < a ? c.last : a), '') };
  });
}
async function bqRange(cov, from, to, dims) {
  const closed = to && (Date.now() - new Date(to + 'T00:00:00Z').getTime()) > 4 * DAY;
  return cached('gsc-bq', [bqConf(), cov.sites, from, to, dims], closed ? 365 * DAY : DAY / 4, async () => {
    const p = { sites: cov.sites, from, to };
    // Position = sum of (top) positions ÷ impressions + 1 (zero-based in the export).
    const site = T('searchdata_site_impression'), url = T('searchdata_url_impression');
    const sql = {
      query: `SELECT query, SUM(clicks) clicks, SUM(impressions) impressions, SAFE_DIVIDE(SUM(clicks), SUM(impressions)) ctr, SAFE_DIVIDE(SUM(sum_top_position), SUM(impressions)) + 1 position FROM ${site} WHERE site_url IN UNNEST(@sites) AND data_date BETWEEN @from AND @to AND NOT is_anonymized_query AND search_type = 'WEB' GROUP BY query ORDER BY clicks DESC, impressions DESC LIMIT 200000`,
      page: `SELECT url page, SUM(clicks) clicks, SUM(impressions) impressions, SAFE_DIVIDE(SUM(clicks), SUM(impressions)) ctr, SAFE_DIVIDE(SUM(sum_position), SUM(impressions)) + 1 position FROM ${url} WHERE site_url IN UNNEST(@sites) AND data_date BETWEEN @from AND @to AND search_type = 'WEB' GROUP BY url ORDER BY clicks DESC LIMIT 200000`,
      both: `SELECT query, url page, SUM(clicks) clicks, SUM(impressions) impressions, SAFE_DIVIDE(SUM(sum_position), SUM(impressions)) + 1 position FROM ${url} WHERE site_url IN UNNEST(@sites) AND data_date BETWEEN @from AND @to AND NOT is_anonymized_query AND search_type = 'WEB' GROUP BY query, url ORDER BY clicks DESC LIMIT 200000`,
      date: `SELECT CAST(data_date AS STRING) date, SUM(clicks) clicks, SUM(impressions) impressions, SAFE_DIVIDE(SUM(sum_top_position), SUM(impressions)) + 1 position FROM ${site} WHERE site_url IN UNNEST(@sites) AND data_date BETWEEN @from AND @to AND search_type = 'WEB' GROUP BY data_date ORDER BY data_date`,
      querydate: `SELECT CAST(data_date AS STRING) date, query, SUM(clicks) clicks, SUM(impressions) impressions, SAFE_DIVIDE(SUM(sum_top_position), SUM(impressions)) + 1 position FROM ${site} WHERE site_url IN UNNEST(@sites) AND data_date BETWEEN @from AND @to AND NOT is_anonymized_query AND search_type = 'WEB' GROUP BY data_date, query HAVING impressions > 0 ORDER BY data_date LIMIT 400000`
    }[dims] || null;
    if (!sql) return null;
    const r = await bq(sql, p);
    return r.map(x => ({ ...x, clicks: Number(x.clicks) || 0, impressions: Number(x.impressions) || 0, ctr: x.ctr == null ? undefined : Number(x.ctr), position: x.position == null ? null : Math.round(Number(x.position) * 10) / 10 }));
  });
}

// ---- the Search Console source router ------------------------------------------------------------
// Per date range: BigQuery export when it covers the WHOLE range (complete, unsampled),
// else the Search Console API through a Google login, else null (the caller keeps using
// Windsor). One source per range — never a mix — and the source is named on the result.
async function gscRange(ids, from, to, dims) {
  if (!rows().length || !ids || !ids.length) return null;
  if (bqConf().project && connected(SCOPES.base[3])) {
    try {
      const cov = await bqCoverage(ids);
      if (cov && cov.first <= from && cov.last >= to) { const r = await bqRange(cov, from, to, dims); if (r) return { ok: true, rows: r, source: 'Search Console bulk export (BigQuery)' }; }
    } catch (e) { console.error(`[google] BigQuery: ${String(e.message).slice(0, 200)}`); }
  }
  if (connected(SCOPES.base[2])) {
    try {
      const ss = await resolveSites(ids);
      if (ss && ss.length) { const parts = await Promise.all(ss.map(s => searchAnalytics(s, from, to, dims))); return { ok: true, rows: parts.flat(), source: 'Search Console API (Google sign-in)' }; }
    } catch (e) { console.error(`[google] Search Console API: ${String(e.message).slice(0, 200)}`); }
  }
  return null;
}
async function gscAccounts() {
  if (!connected(SCOPES.base[2])) return [];
  return (await sites()).map(s => ({ id: s.siteUrl, name: s.siteUrl, volume: 0, via: 'google' }));
}

// ---- URL Inspection ------------------------------------------------------------------------------
// Google's quota: 2,000 inspections per property per day, 600 per minute. A run inspects
// up to `inspect_max` (200) priority URLs, 8 at a time (≈ 5/s, well under 10/s); each result
// is reused for 24 h; the day's count per property is tracked so the quota is never hit.
async function inspectUrls(domain, urls, { max = 200, say = () => {}, cancel } = {}) {
  if (!connected(SCOPES.base[2])) return { ok: false, error: 'No Google login with Search Console access' };
  const all = await sites();
  const own = all.filter(s => s.key === normName(domain) || normName(domain).endsWith('.' + s.key));
  const site = own.find(s => s.siteUrl.startsWith('sc-domain:')) || own[0];
  if (!site) return { ok: false, error: `${domain} is not a Search Console property any connected Google login can read` };
  const dayKey = `inspect_quota:${site.siteUrl}:${new Date().toISOString().slice(0, 10)}`;
  const used = Number(db.getSetting(dayKey) || 0);
  const list = [...new Set(urls)].slice(0, Math.max(0, Math.min(max, 1900 - used)));
  if (!list.length) return { ok: false, error: 'Today\'s URL Inspection quota for this property is used up (2,000/day)' };
  const out = [], q = list.slice(); let n = 0, fresh = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (q.length && !(cancel && cancel.cancelled)) {
      const u = q.shift();
      try {
        const r = await cached('gsc-inspect', [site.siteUrl, u], DAY, async () => {
          fresh++;
          const j = await gapi(site.conn, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { method: 'POST', body: { inspectionUrl: u, siteUrl: site.siteUrl, languageCode: 'en-US' }, timeoutMs: 45000 });
          const ir = (j.inspectionResult || {}).indexStatusResult || {}, rr = (j.inspectionResult || {}).richResultsResult || null;
          return { url: u, verdict: ir.verdict || null, coverage: ir.coverageState || null, indexing: ir.indexingState || null, robots: ir.robotsTxtState || null, fetch: ir.pageFetchState || null,
            last_crawl: ir.lastCrawlTime || null, crawled_as: ir.crawledAs || null, google_canonical: ir.googleCanonical || null, user_canonical: ir.userCanonical || null, in_sitemaps: (ir.sitemap || []).length,
            referring: (ir.referringUrls || []).length, rich: rr ? { verdict: rr.verdict, types: (rr.detectedItems || []).map(d => ({ type: d.richResultType, issues: (d.items || []).flatMap(i => (i.issues || []).map(x => `${x.severity}: ${x.issueMessage}`)).slice(0, 5) })) } : null,
            link: (j.inspectionResult || {}).inspectionResultLink || null };
        });
        out.push(r);
      } catch (e) { out.push({ url: u, error: String(e.message).slice(0, 160) }); }
      if (++n % 25 === 0) say(`URL Inspection ${n}/${list.length}…`);
    }
  }));
  db.setSetting(dayKey, String(used + fresh));
  return { ok: true, site: site.siteUrl, login: site.email, inspected: out.filter(x => !x.error).length, failed: out.filter(x => x.error).length, results: out, quota_used_today: used + fresh, source: 'Search Console URL Inspection API' };
}

// ---- Business Profile ----------------------------------------------------------------------------
const GBP_METRICS = ['BUSINESS_IMPRESSIONS_DESKTOP_SEARCH', 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH', 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS', 'BUSINESS_IMPRESSIONS_MOBILE_MAPS', 'CALL_CLICKS', 'WEBSITE_CLICKS', 'BUSINESS_DIRECTION_REQUESTS', 'BUSINESS_CONVERSATIONS', 'BUSINESS_BOOKINGS'];
const ymdParts = (k, s) => { const [y, m, d] = s.split('-').map(Number); return { [`dailyRange.${k}Date.year`]: y, [`dailyRange.${k}Date.month`]: m, [`dailyRange.${k}Date.day`]: d }; };
async function gbpLocations() {
  const conns = rows().filter(r => has(r, SCOPES.gbp[0]));
  if (!conns.length) return { ok: false, error: 'No Google login has approved Business Profile access yet — use "Connect Business Profile" in Settings.' };
  return cached('gbp-locations', conns.map(c => c.id), DAY / 2, async () => {
    const locs = [];
    for (const c of conns) {
      let accts;
      try { accts = await gapi(c.id, 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20'); }
      catch (e) { if (e.status === 403) throw new Error('Google has not granted Business Profile API access to this Cloud project yet (apply at developers.google.com/my-business, then enable the three Business Profile APIs).'); throw e; }
      for (const a of accts.accounts || []) {
        let token = '';
        for (let page = 0; page < 20; page++) {
          const j = await gapi(c.id, `https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?pageSize=100&readMask=name,title,websiteUri,storefrontAddress,metadata,categories${token ? `&pageToken=${token}` : ''}`);
          for (const l of j.locations || []) locs.push({ conn: c.id, account: a.name, account_name: a.accountName, name: l.name, title: l.title, website: l.websiteUri || '', city: (l.storefrontAddress || {}).locality || '', verified: !!((l.metadata || {}).hasVoiceOfMerchant), maps: (l.metadata || {}).mapsUri || '', category: ((l.categories || {}).primaryCategory || {}).displayName || '' });
          if (!(token = j.nextPageToken)) break;
        }
      }
    }
    return { ok: true, locations: locs };
  });
}
// The brand's locations: its website on the location (or a subdomain), or the brand
// name in the title. Read for both periods; dealers with their own sites only count
// when their title carries the brand.
async function gbpFor(domain, brand, periods = [], { cap = 120 } = {}) {
  const L = await gbpLocations();
  if (!L.ok) return L;
  const host = normName(domain), words = String(brand || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
  const mine = L.locations.filter(l => { const w = normName(l.website).split('/')[0]; return (w && (w === host || w.endsWith('.' + host))) || (words.length && words.every(x => String(l.title).toLowerCase().includes(x))); });
  if (!mine.length) return { ok: false, error: `None of the ${L.locations.length} Business Profile locations these logins manage belong to ${domain}.` };
  const take = mine.slice(0, cap), per = [], q = take.slice();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (q.length) {
      const l = q.shift();
      const rec = { title: l.title, city: l.city, verified: l.verified, maps: l.maps, periods: {} };
      for (const p of periods) {
        try {
          const qs = new URLSearchParams({ ...ymdParts('start', p.from), ...ymdParts('end', p.to) });
          for (const m of GBP_METRICS) qs.append('dailyMetrics', m);
          const j = await cached('gbp-perf', [l.name, p.from, p.to], (Date.now() - new Date(p.to).getTime()) > 7 * DAY ? 365 * DAY : DAY / 2,
            () => gapi(l.conn, `https://businessprofileperformance.googleapis.com/v1/${l.name}:fetchMultiDailyMetricsTimeSeries?${qs}`));
          const tot = {};
          for (const s of j.multiDailyMetricTimeSeries || []) for (const t of s.dailyMetricTimeSeries || []) tot[t.dailyMetric] = (t.timeSeries && t.timeSeries.datedValues || []).reduce((a, v) => a + (Number(v.value) || 0), 0);
          rec.periods[p.key] = tot;
        } catch (e) { rec.periods[p.key] = { error: String(e.message).slice(0, 120) }; }
      }
      try {
        const rv = await cached('gbp-reviews', [l.name], DAY / 2, () => gapi(l.conn, `https://mybusiness.googleapis.com/v4/${l.account}/${l.name}/reviews?pageSize=50`));
        const list = rv.reviews || [];
        rec.reviews = { rating: rv.averageRating || null, count: rv.totalReviewCount || 0, replied_pct: list.length ? Math.round(list.filter(x => x.reviewReply).length / list.length * 100) : null, sampled: list.length };
      } catch (e) { rec.reviews = { error: String(e.message).slice(0, 120) }; }
      per.push(rec);
    }
  }));
  const sum = (key, m) => per.reduce((a, r) => a + (Number((r.periods[key] || {})[m]) || 0), 0);
  const totals = Object.fromEntries(periods.map(p => [p.key, {
    searches: sum(p.key, 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH') + sum(p.key, 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH'),
    maps_views: sum(p.key, 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS') + sum(p.key, 'BUSINESS_IMPRESSIONS_MOBILE_MAPS'),
    calls: sum(p.key, 'CALL_CLICKS'), website_clicks: sum(p.key, 'WEBSITE_CLICKS'), directions: sum(p.key, 'BUSINESS_DIRECTION_REQUESTS'),
    conversations: sum(p.key, 'BUSINESS_CONVERSATIONS'), bookings: sum(p.key, 'BUSINESS_BOOKINGS')
  }]));
  const rated = per.filter(r => r.reviews && r.reviews.rating);
  return {
    ok: true, locations: mine.length, read: per.length, capped: mine.length > cap, unverified: mine.filter(l => !l.verified).length, totals,
    reviews: { avg_rating: rated.length ? Math.round(rated.reduce((a, r) => a + r.reviews.rating * (r.reviews.count || 1), 0) / rated.reduce((a, r) => a + (r.reviews.count || 1), 0) * 100) / 100 : null,
      total: per.reduce((a, r) => a + ((r.reviews || {}).count || 0), 0),
      replied_pct: (() => { const s = per.filter(r => r.reviews && r.reviews.replied_pct != null); return s.length ? Math.round(s.reduce((a, r) => a + r.reviews.replied_pct, 0) / s.length) : null; })() },
    per_location: per.sort((a, b) => ((b.periods.B || {}).WEBSITE_CLICKS || 0) - ((a.periods.B || {}).WEBSITE_CLICKS || 0)).slice(0, 200),
    source: 'Google Business Profile APIs (performance, information, reviews)'
  };
}

// ---- Merchant Center (Merchant API v1 — the Content API for Shopping was retired in 2026) ---------
// Read-only use of the `content` scope: the account whose homepage is the brand's site, its
// products' item-level issues (Google's own disapprovals / warnings, with resolution and
// documentation), destination statuses, and free-listing performance for each period.
const MAPI = 'https://merchantapi.googleapis.com';
async function merchantFor(domain, periods = []) {
  const conns = rows().filter(r => has(r, SCOPES.merchant[0]));
  if (!conns.length) return { ok: false, error: 'No Google login has approved Merchant Center access yet — use "Connect Merchant Center" in Settings.' };
  const host = normName(domain);
  return cached('merchant', [conns.map(c => c.id), host, periods], DAY / 4, async () => {
    let acct = null;
    for (const c of conns) {
      let list;
      try { list = await gapi(c.id, `${MAPI}/accounts/v1/accounts?pageSize=250`); } catch (e) { continue; }
      for (const a of list.accounts || []) {
        let hp = {};
        try { hp = await gapi(c.id, `${MAPI}/accounts/v1/${a.name}/homepage`); } catch { /* no homepage set */ }
        const h = normName(hp.uri || '').split('/')[0];
        if (h && (h === host || h.endsWith('.' + host))) { acct = { conn: c.id, name: a.name, label: a.accountName || a.name, homepage: hp.uri, claimed: !!hp.claimed }; break; }
      }
      if (acct) break;
    }
    if (!acct) return { ok: false, error: `No Merchant Center account these logins can read has ${domain} as its homepage.` };
    const products = [];
    let token = '';
    for (let page = 0; page < 40; page++) {
      const j = await gapi(acct.conn, `${MAPI}/products/v1/${acct.name}/products?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, { timeoutMs: 120000 });
      for (const p of j.products || []) {
        const at = p.productAttributes || p.attributes || {}, st = p.productStatus || {};
        products.push({ offer: p.offerId, title: (at.title || '').slice(0, 120), link: at.link || '', gtin: (at.gtins || at.gtin || []).length > 0, brand: !!at.brand, price: at.price ? `${Number(at.price.amountMicros || 0) / 1e6} ${at.price.currencyCode || ''}` : '',
          disapproved: (st.destinationStatuses || []).some(x => (x.disapprovedCountries || []).length), issues: (st.itemLevelIssues || []).map(i => ({ code: i.code, severity: i.severity, attribute: i.attribute || '', description: i.description || '', resolution: i.resolution || '', doc: i.documentation || '' })) });
      }
      if (!(token = j.nextPageToken)) break;
    }
    const byIssue = {};
    for (const p of products) for (const i of p.issues) { const k = `${i.code}|${i.severity}`; const b = byIssue[k] || (byIssue[k] = { ...i, products: 0, examples: [] }); b.products++; if (b.examples.length < 6) b.examples.push(p.link || p.offer); }
    const perf = {};
    for (const p of periods) {
      try {
        const j = await gapi(acct.conn, `${MAPI}/reports/v1/${acct.name}/reports:search`, { method: 'POST', body: { query: `SELECT offer_id, clicks, impressions FROM product_performance_view WHERE date BETWEEN '${p.from}' AND '${p.to}'` }, timeoutMs: 120000 });
        const rs = (j.results || []).map(r => r.productPerformanceView || {});
        perf[p.key] = { clicks: rs.reduce((a, r) => a + Number(r.clicks || 0), 0), impressions: rs.reduce((a, r) => a + Number(r.impressions || 0), 0), products: rs.length };
      } catch (e) { perf[p.key] = { error: String(e.message).slice(0, 120) }; }
    }
    return { ok: true, account: acct.label, homepage: acct.homepage, homepage_claimed: acct.claimed, products: products.length, disapproved: products.filter(p => p.disapproved).length,
      with_issues: products.filter(p => p.issues.length).length, missing_gtin: products.filter(p => !p.gtin).length, missing_brand: products.filter(p => !p.brand).length,
      issues: Object.values(byIssue).sort((a, b) => (a.severity === 'DISAPPROVED' ? -1 : 0) - (b.severity === 'DISAPPROVED' ? -1 : 0) || b.products - a.products).slice(0, 40),
      performance: perf, source: 'Google Merchant API (products, item-level issues, free-listing performance)' };
  });
}

const resetSiteCache = () => siteCache.clear();
module.exports = { resetSiteCache, merchantFor, authUrl, callback, disconnect, status, connected, SCOPES, gscRange, gscAccounts, inspectUrls, gbpFor, gbpLocations, bqCoverage, normName, ready };
