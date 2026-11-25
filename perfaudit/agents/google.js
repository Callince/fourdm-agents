// Direct Google access — GA4 Data API and the Search Console API. The PREFERRED
// path for first-party data; Windsor.ai is consulted only when it is not set up.
//
// Identities, in this order:
//   1. Every "Sign in with Google" login (agents/oauth.js) — typically one per
//      client, typed on Google's own page. Each sees what that account can see.
//   2. A service-account key — the unattended alternative.
//
// A brief never names the login. At audit time `discoverAll()` lists what every
// identity can see, and the property / site on the brief is read with whichever
// identity has access to it.
//
// WHY NOT A LOGIN + PASSWORD. Google does not let an application read Analytics
// or Search Console with an account email and password: programmatic password
// sign-in is blocked, and 2-step verification would stop it regardless. Storing
// a person's Google password would also be the single most dangerous thing this
// app could hold. The sign-in button gets the same access with the password
// typed on Google's page instead.
//
// Zero dependencies: the service-account JWT is signed with node:crypto (RS256).
const https = require('https');
const crypto = require('crypto');
const { cred } = require('./creds');
const oauth = require('./oauth');

const SCOPES = [
  'https://www.googleapis.com/auth/analytics.readonly',
  'https://www.googleapis.com/auth/webmasters.readonly'
].join(' ');

function serviceAccount() {
  const raw = cred('google_sa_json', 'GOOGLE_SERVICE_ACCOUNT_JSON');
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (j.type === 'service_account' && j.client_email && j.private_key) return j;
  } catch { /* fall through */ }
  return null;
}
// Every identity the app can read Google data with.
function identities() {
  const out = oauth.googleConnections().map(r => ({ id: r.id, label: r.label || 'Google account', mode: 'oauth' }));
  const sa = serviceAccount();
  if (sa) out.push({ id: 'sa', label: sa.client_email, mode: 'service_account' });
  return out;
}
const configured = () => identities().length > 0;
const mode = () => oauth.googleConnected() ? 'oauth' : (serviceAccount() ? 'service_account' : null);
const labelOf = conn => (identities().find(i => String(i.id) === String(conn)) || {}).label || 'Google account';
const viaOf = conn => conn === 'sa' ? `service account ${labelOf(conn)}` : `Google sign-in ${labelOf(conn)}`;
// Summary for status lines.
function clientEmail() {
  const ids = identities();
  if (!ids.length) return '';
  return ids.length === 1 ? ids[0].label : `${ids.length} Google identities`;
}

// ---- transport ---------------------------------------------------------------
function call(method, hostname, path, { headers = {}, body = null, timeoutMs = 120000 } = {}) {
  return new Promise(resolve => {
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = https.request({
      method, hostname, path, timeout: timeoutMs,
      headers: {
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(payload && typeof body !== 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json: j, text });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null, text: '', error: 'timeout' }); });
    req.on('error', e => resolve({ status: 0, json: null, text: '', error: e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

// ---- token -------------------------------------------------------------------
let saToken = null, saTokenExp = 0;
const lastErr = new Map();
const b64url = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function accessToken(conn) {
  if (conn !== 'sa') {
    const t = await oauth.googleAccessToken(conn);
    if (!t) lastErr.set(String(conn), oauth.googleError(conn) || 'This Google login is no longer connected.');
    return t;
  }
  const sa = serviceAccount();
  if (!sa) { lastErr.set('sa', 'No service-account key configured.'); return null; }
  if (saToken && Date.now() < saTokenExp) return saToken;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email, scope: SCOPES, aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600
  }));
  let sig;
  try {
    sig = crypto.createSign('RSA-SHA256').update(`${header}.${claims}`).sign(sa.private_key);
  } catch (e) { lastErr.set('sa', `The service-account private key could not be used to sign: ${e.message}`); return null; }
  const assertion = `${header}.${claims}.${b64url(sig)}`;
  const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}`;
  const r = await call('POST', 'oauth2.googleapis.com', '/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body
  });
  if (r.status !== 200 || !r.json || !r.json.access_token) {
    lastErr.set('sa', `Google token exchange failed (HTTP ${r.status || 'network'}): ${(r.json && (r.json.error_description || r.json.error)) || r.error || 'no detail'}`);
    return null;
  }
  saToken = r.json.access_token;
  saTokenExp = Date.now() + Math.max(60, (r.json.expires_in || 3600) - 120) * 1000;
  lastErr.delete('sa');
  return saToken;
}

async function authed(conn, method, hostname, path, body) {
  const t = await accessToken(conn);
  if (!t) return { ok: false, error: lastErr.get(String(conn)) };
  const r = await call(method, hostname, path, { headers: { Authorization: `Bearer ${t}` }, body });
  if (r.status === 200) return { ok: true, json: r.json };
  const msg = (r.json && r.json.error && (r.json.error.message || r.json.error.status)) || r.error || `HTTP ${r.status}`;
  // The commonest failure by far: the identity works but has no access to this
  // property. Say that, with the account to use.
  const hint = r.status === 403
    ? (conn !== 'sa'
      ? ` — the Google account ${labelOf(conn)} has no access to this property/site. Sign in with the client's account that does.`
      : ` — add ${labelOf(conn)} as a Viewer on the GA4 property / a user on the Search Console property.`)
    : '';
  return { ok: false, status: r.status, error: `${msg}${hint}` };
}

// ---- discovery: what this key can see ----------------------------------------
async function listGa4Properties(conn) {
  const r = await authed(conn, 'GET', 'analyticsadmin.googleapis.com', '/v1beta/accountSummaries?pageSize=200');
  if (!r.ok) return { ok: false, error: r.error, properties: [] };
  const out = [];
  for (const acc of (r.json.accountSummaries || [])) {
    for (const p of (acc.propertySummaries || [])) {
      out.push({ id: String(p.property || '').replace('properties/', ''), name: p.displayName || p.property, account: acc.displayName || '' });
    }
  }
  return { ok: true, properties: out };
}
async function listGscSites(conn) {
  const r = await authed(conn, 'GET', 'www.googleapis.com', '/webmasters/v3/sites');
  if (!r.ok) return { ok: false, error: r.error, sites: [] };
  return { ok: true, sites: (r.json.siteEntry || []).map(s => ({ id: s.siteUrl, name: s.siteUrl, permission: s.permissionLevel })) };
}

// Everything every identity can see, cached for five minutes (and dropped on
// every connect / disconnect). Properties and sites visible to several logins
// are listed once, with the first login that sees them.
let discCache = null;
async function discoverAll({ force = false } = {}) {
  const key = `${oauth.changes()}|${identities().map(i => i.id).join(',')}`;
  if (!force && discCache && discCache.key === key && Date.now() - discCache.at < 300000) return discCache.value;
  const ids = identities();
  const per = await Promise.all(ids.map(async i => {
    const [p, s] = await Promise.all([listGa4Properties(i.id), listGscSites(i.id)]);
    return { ...i, properties: p.properties || [], sites: s.sites || [], errors: [...new Set([p.error, s.error].filter(Boolean))] };
  }));
  const properties = [], sites = [], seenP = new Set(), seenS = new Set();
  for (const i of per) {
    for (const p of i.properties) if (!seenP.has(p.id)) { seenP.add(p.id); properties.push({ ...p, conn: i.id, via: i.label }); }
    for (const s of i.sites) if (!seenS.has(s.id)) { seenS.add(s.id); sites.push({ ...s, conn: i.id, via: i.label }); }
  }
  const value = { identities: per.map(i => ({ id: i.id, label: i.label, mode: i.mode, properties: i.properties.length, sites: i.sites.length, errors: i.errors })), properties, sites };
  discCache = { key, at: Date.now(), value };
  return value;
}
// Which identity to read a property / site with. Falls back to the first
// identity when nothing lists it (the listing itself may have failed).
async function connFor(kind, id) {
  const d = await discoverAll();
  const want = String(id || '').replace(/^properties\//, '').trim();
  const hit = (kind === 'ga4' ? d.properties : d.sites).find(x => x.id === want);
  if (hit) return { conn: hit.conn, listed: true };
  const first = identities()[0];
  return { conn: first ? first.id : null, listed: false };
}

// ---- GA4 Data API --------------------------------------------------------------
// Rows are normalised to the SAME field names Windsor uses, so the metrics
// engine never needs to know which path the data came from.
const ymd = s => /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s;

async function ga4Report(conn, propertyId, { from, to }, dims, mets, limit = 100000) {
  const pid = String(propertyId || '').replace(/^properties\//, '').trim();
  const body = {
    dateRanges: [{ startDate: from, endDate: to }],
    dimensions: dims.map(name => ({ name })),
    metrics: mets.map(name => ({ name })),
    limit
  };
  let r = await authed(conn, 'POST', 'analyticsdata.googleapis.com', `/v1beta/properties/${encodeURIComponent(pid)}:runReport`, body);
  // GA4 renamed "conversions" to "keyEvents" in 2024; older properties and
  // client libraries still differ, so try the other name once.
  if (!r.ok && /keyEvents|conversions/i.test(r.error || '')) {
    const swapped = mets.map(m => m === 'keyEvents' ? 'conversions' : (m === 'conversions' ? 'keyEvents' : m));
    r = await authed(conn, 'POST', 'analyticsdata.googleapis.com', `/v1beta/properties/${encodeURIComponent(pid)}:runReport`, { ...body, metrics: swapped.map(name => ({ name })) });
    if (r.ok) mets = swapped;
  }
  if (!r.ok) return { ok: false, error: r.error, rows: [] };
  const dh = (r.json.dimensionHeaders || []).map(h => h.name);
  const mh = (r.json.metricHeaders || []).map(h => h.name);
  const rows = (r.json.rows || []).map(row => {
    const o = {};
    (row.dimensionValues || []).forEach((v, i) => { o[dh[i]] = v.value; });
    (row.metricValues || []).forEach((v, i) => { o[mh[i]] = Number(v.value); });
    return o;
  });
  return { ok: true, rows, rowCount: r.json.rowCount || rows.length };
}

const RENAME = {
  date: 'date', sessionSource: 'source', sessionMedium: 'medium', sessionCampaignName: 'campaign',
  sessions: 'sessions', totalUsers: 'totalusers', newUsers: 'newusers', engagedSessions: 'engaged_sessions',
  keyEvents: 'conversions', conversions: 'conversions', eventName: 'event_name', eventCount: 'event_count',
  landingPage: 'landing_page'
};
const toWindsorShape = (rows, account) => rows.map(r => {
  const o = { account_name: account };
  for (const [k, v] of Object.entries(r)) o[RENAME[k] || k] = k === 'date' ? ymd(v) : v;
  return o;
});

async function ga4Datasets(conn, propertyId, window, label) {
  const acct = label || `GA4 property ${propertyId}`;
  const [traffic, totals, events, landing] = await Promise.all([
    ga4Report(conn, propertyId, window, ['date', 'sessionSource', 'sessionMedium', 'sessionCampaignName'],
      ['sessions', 'totalUsers', 'newUsers', 'engagedSessions', 'keyEvents']),
    // No dimensions: GA4's own de-duplicated user count for the period.
    ga4Report(conn, propertyId, window, [], ['sessions', 'totalUsers', 'newUsers', 'engagedSessions', 'keyEvents']),
    ga4Report(conn, propertyId, window, ['eventName'], ['eventCount']),
    ga4Report(conn, propertyId, window, ['landingPage'], ['sessions', 'engagedSessions', 'keyEvents'], 500)
  ]);
  const diagnostics = [
    ['traffic', traffic], ['totals', totals], ['events', events], ['landing', landing]
  ].map(([n, r]) => r.ok
    ? { source: `GA4 (direct, ${viaOf(conn)}) · ${n}`, ok: true, rows: r.rows.length }
    : { source: `GA4 (direct, ${viaOf(conn)}) · ${n}`, ok: false, error: r.error });
  return {
    datasets: {
      'googleanalytics4.traffic': traffic.ok ? toWindsorShape(traffic.rows, acct) : [],
      'googleanalytics4.totals': totals.ok ? toWindsorShape(totals.rows, acct) : [],
      'googleanalytics4.events': events.ok ? toWindsorShape(events.rows, acct) : [],
      'googleanalytics4.landing': landing.ok ? toWindsorShape(landing.rows, acct) : []
    },
    diagnostics,
    ok: traffic.ok
  };
}

// ---- Search Console API ---------------------------------------------------------
async function gscQuery(conn, siteUrl, { from, to }, dimensions, rowLimit = 25000) {
  const r = await authed(conn, 'POST', 'www.googleapis.com',
    `/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { startDate: from, endDate: to, dimensions, rowLimit, dataState: 'final' });
  if (!r.ok) return { ok: false, error: r.error, rows: [] };
  return {
    ok: true,
    rows: (r.json.rows || []).map(x => {
      const o = { account_name: siteUrl, clicks: x.clicks, impressions: x.impressions, ctr: x.ctr, position: x.position };
      dimensions.forEach((d, i) => { o[d] = x.keys[i]; });
      return o;
    })
  };
}

async function gscDatasets(conn, siteUrl, window) {
  const [daily, queries, pages] = await Promise.all([
    gscQuery(conn, siteUrl, window, ['date']),
    gscQuery(conn, siteUrl, window, ['query'], 5000),
    gscQuery(conn, siteUrl, window, ['page'], 5000)
  ]);
  const diagnostics = [['daily', daily], ['queries', queries], ['pages', pages]].map(([n, r]) => r.ok
    ? { source: `Search Console (direct, ${viaOf(conn)}) · ${n}`, ok: true, rows: r.rows.length }
    : { source: `Search Console (direct, ${viaOf(conn)}) · ${n}`, ok: false, error: r.error });
  return {
    datasets: {
      'searchconsole.daily': daily.rows,
      'searchconsole.queries': queries.rows,
      'searchconsole.pages': pages.rows
    },
    diagnostics,
    ok: daily.ok
  };
}

// Save & test: prove each identity signs in and can see something. `conn`
// tests one login; without it, every identity is tested.
async function testOne(conn) {
  const label = labelOf(conn);
  const t = await accessToken(conn);
  if (!t) return { ok: false, message: `${label}: ${lastErr.get(String(conn))}` };
  const [p, s] = await Promise.all([listGa4Properties(conn), listGscSites(conn)]);
  const bits = [];
  bits.push(p.ok ? `${p.properties.length} GA4 propert${p.properties.length === 1 ? 'y' : 'ies'}` : `GA4: ${p.error}`);
  bits.push(s.ok ? `${s.sites.length} Search Console site(s)` : `Search Console: ${s.error}`);
  const nothing = p.ok && s.ok && !p.properties.length && !s.sites.length;
  return {
    ok: p.ok || s.ok,
    message: `${label} — ${bits.join(' · ')}.` +
      (nothing ? (conn !== 'sa' ? ' This account has no GA4 or Search Console access — sign in with the client account that owns them.' : ` The key works but has not been added to any property yet — add ${label} as a Viewer in GA4 and as a user in Search Console.`) : '')
  };
}
async function test(conn) {
  if (!configured()) return { ok: false, message: 'Not connected — press "Sign in with Google", or save a service-account key.' };
  if (conn != null && conn !== '') return testOne(conn === 'sa' ? 'sa' : Number(conn));
  const rs = await Promise.all(identities().map(i => testOne(i.id)));
  discCache = null;
  return { ok: rs.some(r => r.ok), message: rs.map(r => r.message).join('\n') };
}

module.exports = {
  configured, mode, identities, clientEmail, labelOf, viaOf, accessToken, test,
  listGa4Properties, listGscSites, discoverAll, connFor, ga4Datasets, gscDatasets, ga4Report, gscQuery
};
