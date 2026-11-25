// "Sign in with Google" and "Continue with Facebook" — for as many logins as the
// agency needs, typically one per client.
//
// The person signing in types the account's email and password on Google's or
// Meta's OWN login page (with that account's 2-step check) and approves read-only
// access. This app never sees the password: it receives a token scoped to exactly
// what the audit reads — Analytics + Search Console for Google, ads_read for Meta
// — stores it as one row in `connections`, and refreshes it itself. Storing the
// passwords instead was ruled out: both platforms block automated password
// sign-in, 2-step verification would stop it anyway, and a stored password would
// unlock far more than an audit needs (Gmail, Drive, a personal Facebook account).
//
// OAuth needs ONE registered app on each side — a Google Cloud OAuth client and a
// Meta app, owned by the agency. Their ids and secrets are entered once in
// Settings; every client login then goes through the same app. The redirect URIs
// are fixed on localhost, which both platforms accept for this kind of local app.
//
// The CSRF state lives in this process, not in a cookie, so a sign-in link can be
// copied into a private browser window (so the client's login does not stay
// signed in in the agency's own browser) and still complete.
const https = require('https');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('../db');
const { cred } = require('./creds');

const PORT = process.env.PORT || 4950;
const BASE = process.env.APP_PUBLIC_URL || process.env.PUBLIC_URL || `http://localhost:${PORT}`;   // ponytail: set PUBLIC_URL when behind a proxy
const REDIRECT = { google: `${BASE}/oauth/google/callback`, meta: `${BASE}/oauth/meta/callback` };
const GOOGLE_SCOPES = ['openid', 'email',
  'https://www.googleapis.com/auth/analytics.readonly',
  'https://www.googleapis.com/auth/webmasters.readonly'];
const META_SCOPES = ['ads_read', 'business_management'];
// The newest Graph API version Meta recognised on 2026-09-14 (v27 is not yet a
// version). Overridable in Settings when Meta ships the next one.
const graphVersion = () => (getSetting('meta_graph_version') || 'v26.0').trim();

function call(method, hostname, path, { headers = {}, body = null, timeoutMs = 30000 } = {}) {
  return new Promise(resolve => {
    const req = https.request({ method, hostname, path, timeout: timeoutMs, headers: { ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch { /* */ } resolve({ status: res.statusCode, json: j, text: t }); });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null, error: 'timeout' }); });
    req.on('error', e => resolve({ status: 0, json: null, error: e.message }));
    if (body) req.write(body);
    req.end();
  });
}
const form = o => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

// ---- connections store ----------------------------------------------------------
const rowsOf = provider => db.prepare('SELECT * FROM connections WHERE provider = ? ORDER BY updated_at DESC, id DESC').all(provider);
const rowById = id => db.prepare('SELECT * FROM connections WHERE id = ?').get(Number(id));
function upsert(provider, subject, label, token, scopes, expires) {
  db.prepare(`INSERT INTO connections(provider, subject, label, token, scopes, expires) VALUES(?,?,?,?,?,?)
    ON CONFLICT(provider, subject) DO UPDATE SET label=excluded.label, token=excluded.token, scopes=excluded.scopes, expires=excluded.expires, updated_at=datetime('now')`)
    .run(provider, subject, label || '', token, scopes || '', expires || '');
  return db.prepare('SELECT id FROM connections WHERE provider = ? AND subject = ?').get(provider, subject).id;
}
const remove = id => db.prepare('DELETE FROM connections WHERE id = ?').run(Number(id));
let changes = 0;                                     // bumped on every connect/disconnect
const touched = () => { changes++; };

// One-time move of the single-login settings (before multi-account) into the table.
(function migrate() {
  const gr = getSetting('google_oauth_refresh');
  if (gr) {
    upsert('google', getSetting('google_oauth_email') || 'google-account', getSetting('google_oauth_email') || '', gr, getSetting('google_oauth_scopes') || '', '');
    for (const k of ['google_oauth_refresh', 'google_oauth_email', 'google_oauth_scopes', 'google_oauth_at']) setSetting(k, '');
  }
  const mt = getSetting('meta_oauth_token');
  if (mt) {
    upsert('meta', getSetting('meta_oauth_name') || 'facebook-user', getSetting('meta_oauth_name') || '', mt, getSetting('meta_oauth_scopes') || '', getSetting('meta_oauth_expires') || '');
    for (const k of ['meta_oauth_token', 'meta_oauth_name', 'meta_oauth_expires', 'meta_oauth_scopes']) setSetting(k, '');
  }
})();

// ---- CSRF state -----------------------------------------------------------------
// A random value bound to one sign-in attempt, valid for fifteen minutes (a
// client's 2-step code can take a while to arrive). The callback is refused
// unless it comes back unchanged, so another site cannot push its own
// authorisation code into this app.
const STATE_MS = 15 * 60 * 1000;
const states = new Map();
function newState(provider) {
  const s = crypto.randomBytes(18).toString('hex');
  states.set(s, { provider, at: Date.now() });
  for (const [k, v] of states) if (Date.now() - v.at > STATE_MS) states.delete(k);
  return s;
}
function takeState(s, provider) {
  const v = states.get(s); states.delete(s);
  return !!(v && v.provider === provider && Date.now() - v.at <= STATE_MS);
}

// =================================== GOOGLE ===================================
const gClientId = () => cred('google_oauth_client_id');
const gClientSecret = () => cred('google_oauth_client_secret');
const googleReady = () => !!(gClientId() && gClientSecret());
const googleConnections = () => rowsOf('google');
const googleConnected = () => googleConnections().length > 0;

function googleAuthUrl() {
  if (!googleReady()) throw new Error('Add the Google OAuth Client ID and Client Secret in Settings first (one-time setup).');
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + form({
    client_id: gClientId(), redirect_uri: REDIRECT.google, response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '), access_type: 'offline',
    // select_account: always show the account chooser, so "Use another account"
    // is one click away when adding the next client. consent: guarantees a
    // refresh token even when this account has signed in before.
    prompt: 'select_account consent', include_granted_scopes: 'true', state: newState('google')
  });
}

async function googleCallback(q) {
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'Access was not allowed on Google\'s page — sign in again and press Allow (tick both Analytics and Search Console).' : `Google sign-in was not completed: ${q.get('error')}`);
  if (!takeState(q.get('state'), 'google')) throw new Error('This sign-in link expired or did not start in this app — press "Sign in with Google" again.');
  const r = await call('POST', 'oauth2.googleapis.com', '/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ code: q.get('code'), client_id: gClientId(), client_secret: gClientSecret(), redirect_uri: REDIRECT.google, grant_type: 'authorization_code' })
  });
  if (r.status !== 200 || !r.json || !r.json.access_token) throw new Error(`Google refused the sign-in: ${(r.json && (r.json.error_description || r.json.error)) || r.error || r.status}`);
  if (!r.json.refresh_token) throw new Error('Google did not issue a refresh token. In that Google account open myaccount.google.com → Security → Third-party access, remove this app, then sign in again.');
  const granted = String(r.json.scope || '').split(' ');
  const missing = GOOGLE_SCOPES.filter(s => s.startsWith('https') && !granted.includes(s)).map(s => s.includes('analytics') ? 'Analytics (read-only)' : 'Search Console (read-only)');
  // Who signed in — from the ID token Google returned alongside.
  let email = '';
  try { email = JSON.parse(Buffer.from(String(r.json.id_token || '').split('.')[1] || '', 'base64url').toString('utf8')).email || ''; } catch { /* */ }
  const id = upsert('google', email || `google-${Date.now()}`, email, r.json.refresh_token, granted.join(' '), '');
  gTok.set(id, { token: r.json.access_token, exp: Date.now() + Math.max(60, (r.json.expires_in || 3600) - 120) * 1000 });
  gErr.delete(id);
  touched();
  return { id, email, missing };
}

const gTok = new Map(), gErr = new Map();
async function googleAccessToken(id) {
  const row = rowById(id);
  if (!row || row.provider !== 'google') return null;
  const c = gTok.get(row.id);
  if (c && Date.now() < c.exp) return c.token;
  if (!googleReady()) { gErr.set(row.id, 'The Google OAuth Client ID / secret is missing in Settings — add it back to use this login.'); return null; }
  const r = await call('POST', 'oauth2.googleapis.com', '/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: gClientId(), client_secret: gClientSecret(), refresh_token: row.token, grant_type: 'refresh_token' })
  });
  if (r.status !== 200 || !r.json || !r.json.access_token) {
    gErr.set(row.id, (r.json && r.json.error === 'invalid_grant')
      ? `The Google sign-in for ${row.label || 'this account'} has expired or was revoked (a password change does this) — sign in with it again.`
      : `Google token refresh failed for ${row.label}: ${(r.json && (r.json.error_description || r.json.error)) || r.error || r.status}`);
    return null;
  }
  gErr.delete(row.id);
  gTok.set(row.id, { token: r.json.access_token, exp: Date.now() + Math.max(60, (r.json.expires_in || 3600) - 120) * 1000 });
  return r.json.access_token;
}

async function googleDisconnect(id) {
  const rows = id == null ? googleConnections() : [rowById(id)].filter(r => r && r.provider === 'google');
  for (const row of rows) {
    await call('POST', 'oauth2.googleapis.com', '/revoke', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ token: row.token }) });
    remove(row.id); gTok.delete(row.id); gErr.delete(row.id);
  }
  touched();
}

// ==================================== META ====================================
const mAppId = () => cred('meta_app_id');
const mAppSecret = () => cred('meta_app_secret');
const metaReady = () => !!(mAppId() && mAppSecret());
// A System User token from Business Manager is the never-expiring alternative to
// the sign-in. It appears as one more connection (id 'system').
const metaSystemToken = () => cred('meta_system_token');
const metaConnections = () => rowsOf('meta');
const metaConnected = () => metaConnections().length > 0 || !!metaSystemToken();
const metaMode = () => metaConnections().length ? 'oauth' : (metaSystemToken() ? 'system_user' : null);
function metaToken(id) {
  if (id === 'system') return metaSystemToken() || '';
  const row = rowById(id);
  return row && row.provider === 'meta' ? row.token : '';
}
// Every Meta identity the app can read with: signed-in logins, then the System User.
function metaIdentities() {
  const out = metaConnections().map(r => ({ id: r.id, label: r.label || 'Facebook user', mode: 'oauth', expires: r.expires }));
  if (metaSystemToken()) out.push({ id: 'system', label: 'System User token', mode: 'system_user', expires: '' });
  return out;
}

function metaAuthUrl() {
  if (!metaReady()) throw new Error('Add the Meta App ID and App Secret in Settings first (one-time setup).');
  const p = { client_id: mAppId(), redirect_uri: REDIRECT.meta, state: newState('meta'), response_type: 'code' };
  // Business-type apps use "Facebook Login for Business", which takes a
  // configuration id in place of a scope list.
  const cfg = cred('meta_login_config_id');
  if (cfg) p.config_id = cfg; else p.scope = META_SCOPES.join(',');
  return `https://www.facebook.com/${graphVersion()}/dialog/oauth?` + form(p);
}

async function metaCallback(q) {
  if (q.get('error')) throw new Error(`Facebook sign-in was not completed: ${q.get('error_description') || q.get('error')}`);
  if (!takeState(q.get('state'), 'meta')) throw new Error('This sign-in link expired or did not start in this app — press "Continue with Facebook" again.');
  const v = graphVersion();
  const a = await call('GET', 'graph.facebook.com', `/${v}/oauth/access_token?` + form({ client_id: mAppId(), client_secret: mAppSecret(), redirect_uri: REDIRECT.meta, code: q.get('code') }));
  if (!a.json || !a.json.access_token) throw new Error(`Facebook refused the sign-in: ${(a.json && a.json.error && a.json.error.message) || a.error || a.status}`);
  // Exchange the one-hour token for a long-lived (~60 day) one.
  const b = await call('GET', 'graph.facebook.com', `/${v}/oauth/access_token?` + form({ grant_type: 'fb_exchange_token', client_id: mAppId(), client_secret: mAppSecret(), fb_exchange_token: a.json.access_token }));
  const token = (b.json && b.json.access_token) || a.json.access_token;
  const info = await metaDebug(token);
  const me = await call('GET', 'graph.facebook.com', `/${v}/me?` + form({ fields: 'id,name', access_token: token }));
  const fbId = (me.json && me.json.id) || info.user_id || `facebook-${Date.now()}`;
  const name = (me.json && me.json.name) || '';
  const expires = info.expires_at ? new Date(info.expires_at * 1000).toISOString() : '';
  const id = upsert('meta', String(fbId), name, token, (info.scopes || []).join(','), expires);
  touched();
  return { id, name, expires: info.expires_at, scopes: info.scopes || [], missing: (info.scopes || []).length && !(info.scopes || []).includes('ads_read') ? ['ads_read'] : [] };
}

// What a token is, who it belongs to, when it expires and what it may do.
async function metaDebug(token) {
  if (!token || !metaReady()) return {};
  const r = await call('GET', 'graph.facebook.com', `/${graphVersion()}/debug_token?` + form({ input_token: token, access_token: `${mAppId()}|${mAppSecret()}` }));
  const d = (r.json && r.json.data) || {};
  return { valid: !!d.is_valid, expires_at: d.expires_at || 0, scopes: d.scopes || [], type: d.type || '', app: d.application || '', user_id: d.user_id || '', error: d.error && d.error.message };
}

async function metaDisconnect(id) {
  const rows = id == null ? metaConnections() : [rowById(id)].filter(r => r && r.provider === 'meta');
  for (const row of rows) {
    await call('DELETE', 'graph.facebook.com', `/${graphVersion()}/me/permissions?` + form({ access_token: row.token }));
    remove(row.id);
  }
  touched();
}

const daysLeft = exp => exp ? Math.round((new Date(exp) - Date.now()) / 86400000) : null;
function status() {
  return {
    redirect: REDIRECT,
    changes,
    google: {
      ready: googleReady(), connected: googleConnected(), client_id_set: !!gClientId(), client_secret_set: !!gClientSecret(),
      connections: googleConnections().map(r => ({ id: r.id, email: r.label, since: r.created_at, updated: r.updated_at, error: gErr.get(r.id) || '' }))
    },
    meta: {
      ready: metaReady(), connected: metaConnected(), mode: metaMode(),
      app_id: mAppId(), app_secret_set: !!mAppSecret(), system_token_set: !!metaSystemToken(), config_id: cred('meta_login_config_id'), graph_version: graphVersion(),
      connections: metaConnections().map(r => ({ id: r.id, name: r.label, since: r.created_at, updated: r.updated_at, expires: r.expires, days_left: daysLeft(r.expires) }))
    }
  };
}

module.exports = {
  REDIRECT, GOOGLE_SCOPES, META_SCOPES, graphVersion, status, changes: () => changes,
  googleReady, googleConnected, googleConnections, googleAuthUrl, googleCallback, googleAccessToken, googleDisconnect, googleError: id => gErr.get(Number(id)) || '',
  metaReady, metaConnected, metaConnections, metaIdentities, metaMode, metaToken, metaAuthUrl, metaCallback, metaDebug, metaDisconnect
};
