// The Brain — MCP OAuth 2.1 client.
//
// Implements the MCP authorization spec so a connector can be authorised by
// clicking "Connect" instead of pasting an API key:
//
//   1. Call the MCP server unauthenticated. A compliant server answers 401 with a
//      WWW-Authenticate header pointing at its protected-resource metadata.
//   2. Fetch that metadata (RFC 9728) to find the authorization server.
//   3. Fetch the authorization server metadata (RFC 8414).
//   4. Register this app as a client on the fly (RFC 7591 dynamic registration),
//      because we have no pre-agreed client_id with these vendors.
//   5. Send the user to the vendor's consent page with PKCE. THIS is the screen
//      where "Sign in with Google" appears — if that vendor supports Google as an
//      identity provider. Google is signing you into the vendor; it is not
//      granting access to the vendor's API. Only the vendor can do that.
//   6. The vendor redirects back to our loopback callback with a code.
//   7. Exchange code + verifier for an access token, and store it.
//
// Tokens are per-connector and refreshed automatically when they expire.
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { db } = require('./db');

// Additive migrations — the connectors table already exists.
for (const col of [
  'oauth_client_id TEXT', 'oauth_client_secret TEXT', 'oauth_meta TEXT',
  'oauth_tokens TEXT', 'oauth_state TEXT', 'oauth_verifier TEXT'
]) {
  try { db.exec(`ALTER TABLE connectors ADD COLUMN ${col}`); } catch { /* already present */ }
}

const REDIRECT_URI = `http://localhost:${process.env.PORT || 4790}/oauth/callback`;

// Pending authorisations live in their own table rather than on the connector row.
// Storing one state per connector meant a second "Connect" click silently
// invalidated the first browser window — the user approves, and the callback is
// rejected as unknown state with no clue why. Multiple attempts can now be open
// at once; each is matched on its own state and expires on its own clock.
db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_pending (
    state        TEXT PRIMARY KEY,
    connector_id INTEGER NOT NULL,
    verifier     TEXT NOT NULL,
    created_at   TEXT DEFAULT (datetime('now'))
  );
`);

const PENDING_TTL_MIN = 30;
const sweepPending = () =>
  db.prepare(`DELETE FROM oauth_pending WHERE created_at < datetime('now', '-${PENDING_TTL_MIN} minutes')`).run();

/* ---- small HTTP helpers --------------------------------------------------- */

function request(url, { method = 'GET', headers = {}, body = null } = {}) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise(resolve => {
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method,
      headers: { Accept: 'application/json', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      timeout: 30000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    req.on('error', e => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
    if (body) req.write(body);
    req.end();
  });
}

const form = obj => new URLSearchParams(obj).toString();

/* ---- discovery ------------------------------------------------------------ */

// Ask the MCP server who authorises it. A 401 with WWW-Authenticate is the
// documented path; we fall back to well-known probing for servers that skip it.
async function discover(mcpUrl) {
  const u = new URL(mcpUrl);
  const origin = u.origin;

  const probe = await request(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'the-brain', version: '1.0.0' } } })
  });

  if (probe.status && probe.status !== 401) {
    return { error: `Server did not ask for authorization (HTTP ${probe.status}). It likely uses an API key instead — use the header field.` };
  }

  // RFC 9728: WWW-Authenticate: Bearer resource_metadata="https://…"
  let resourceMetaUrl = null;
  const wa = probe.headers?.['www-authenticate'];
  if (wa) {
    const m = /resource_metadata="?([^",]+)"?/i.exec(wa);
    if (m) resourceMetaUrl = m[1];
  }

  const candidates = [
    resourceMetaUrl,
    `${origin}/.well-known/oauth-protected-resource${u.pathname === '/' ? '' : u.pathname}`,
    `${origin}/.well-known/oauth-protected-resource`
  ].filter(Boolean);

  let issuer = null;
  for (const c of candidates) {
    const r = await request(c);
    if (r.json?.authorization_servers?.length) { issuer = r.json.authorization_servers[0]; break; }
  }
  if (!issuer) issuer = origin; // many servers are their own authorization server

  const iss = new URL(issuer);
  const asCandidates = [
    `${iss.origin}/.well-known/oauth-authorization-server${iss.pathname === '/' ? '' : iss.pathname}`,
    `${iss.origin}/.well-known/oauth-authorization-server`,
    `${iss.origin}/.well-known/openid-configuration`
  ];

  for (const c of asCandidates) {
    const r = await request(c);
    if (r.json?.authorization_endpoint && r.json?.token_endpoint) {
      return { meta: { ...r.json, issuer: r.json.issuer || issuer } };
    }
  }
  return { error: `Could not find OAuth metadata for ${issuer}. This server may not support OAuth — use an API key header instead.` };
}

/* ---- dynamic client registration (RFC 7591) ------------------------------- */

async function register(meta) {
  if (!meta.registration_endpoint) {
    return { error: 'This server requires a pre-registered client and does not support dynamic registration. You will need a client_id from the vendor.' };
  }
  const r = await request(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'The Brain',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',   // public client + PKCE
      application_type: 'native'
    })
  });
  if (!r.json?.client_id) {
    return { error: `Client registration failed (HTTP ${r.status}): ${String(r.body || r.error).slice(0, 250)}` };
  }
  return { clientId: r.json.client_id, clientSecret: r.json.client_secret || null };
}

/* ---- the flow ------------------------------------------------------------- */

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

// Step 1: build the consent URL the user visits.
async function begin(connectorId) {
  const conn = db.prepare('SELECT * FROM connectors WHERE id = ?').get(connectorId);
  if (!conn) throw new Error('unknown connector');
  if (conn.transport !== 'http') throw new Error('OAuth applies to HTTP connectors only. stdio servers authenticate with environment variables.');

  const d = await discover(conn.url);
  if (d.error) throw new Error(d.error);

  let clientId = conn.oauth_client_id;
  let clientSecret = conn.oauth_client_secret;
  if (!clientId) {
    const reg = await register(d.meta);
    if (reg.error) throw new Error(reg.error);
    clientId = reg.clientId;
    clientSecret = reg.clientSecret;
  }

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  db.prepare('UPDATE connectors SET oauth_client_id=?, oauth_client_secret=?, oauth_meta=? WHERE id=?')
    .run(clientId, clientSecret, JSON.stringify(d.meta), connectorId);
  sweepPending();
  db.prepare('INSERT INTO oauth_pending(state, connector_id, verifier) VALUES(?,?,?)')
    .run(state, connectorId, verifier);

  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  };
  // The resource parameter (RFC 8707) tells the AS which API the token is for.
  params.resource = conn.url;
  if (d.meta.scopes_supported?.length) params.scope = d.meta.scopes_supported.join(' ');

  return { url: `${d.meta.authorization_endpoint}?${form(params)}`, issuer: d.meta.issuer };
}

// Step 2: the vendor redirects back here with ?code&state.
async function complete(code, state) {
  if (!code) throw new Error('The provider redirected without an authorization code.');
  const pending = db.prepare('SELECT * FROM oauth_pending WHERE state = ?').get(state);
  if (!pending) {
    throw new Error(
      'This authorization link is no longer valid — it was either already used, started more than ' +
      `${PENDING_TTL_MIN} minutes ago, or begun before the app last restarted. Press Connect again ` +
      'and complete the sign-in without restarting the app.'
    );
  }
  const conn = db.prepare('SELECT * FROM connectors WHERE id = ?').get(pending.connector_id);
  if (!conn) throw new Error('The connector this authorization belonged to no longer exists.');

  const meta = JSON.parse(conn.oauth_meta || '{}');
  const body = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: conn.oauth_client_id,
    code_verifier: pending.verifier,
    resource: conn.url
  };
  if (conn.oauth_client_secret) body.client_secret = conn.oauth_client_secret;

  const r = await request(meta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form(body)
  });
  if (!r.json?.access_token) {
    throw new Error(`Token exchange failed (HTTP ${r.status}): ${String(r.body || r.error).slice(0, 250)}`);
  }
  db.prepare('DELETE FROM oauth_pending WHERE state = ?').run(state);

  const tokens = {
    access_token: r.json.access_token,
    refresh_token: r.json.refresh_token || null,
    expires_at: r.json.expires_in ? Date.now() + (r.json.expires_in - 60) * 1000 : null
  };
  db.prepare('UPDATE connectors SET oauth_tokens=?, last_error=NULL WHERE id=?')
    .run(JSON.stringify(tokens), conn.id);

  return { connectorId: conn.id, name: conn.name };
}

async function refresh(conn) {
  const tokens = JSON.parse(conn.oauth_tokens || '{}');
  const meta = JSON.parse(conn.oauth_meta || '{}');
  if (!tokens.refresh_token || !meta.token_endpoint) return null;

  const body = {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: conn.oauth_client_id,
    resource: conn.url
  };
  if (conn.oauth_client_secret) body.client_secret = conn.oauth_client_secret;

  const r = await request(meta.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(body)
  });
  if (!r.json?.access_token) return null;

  const next = {
    access_token: r.json.access_token,
    refresh_token: r.json.refresh_token || tokens.refresh_token,
    expires_at: r.json.expires_in ? Date.now() + (r.json.expires_in - 60) * 1000 : null
  };
  db.prepare('UPDATE connectors SET oauth_tokens=? WHERE id=?').run(JSON.stringify(next), conn.id);
  return next.access_token;
}

// Returns a Bearer header for a connector, refreshing first if the token expired.
async function bearer(conn) {
  if (!conn.oauth_tokens) return null;
  let tokens = JSON.parse(conn.oauth_tokens);
  if (tokens.expires_at && Date.now() > tokens.expires_at) {
    const fresh = await refresh(conn);
    if (!fresh) return null;
    return fresh;
  }
  return tokens.access_token;
}

function status(conn) {
  if (!conn.oauth_tokens) return { authorized: false };
  const t = JSON.parse(conn.oauth_tokens);
  return {
    authorized: true,
    expiresAt: t.expires_at,
    expired: !!(t.expires_at && Date.now() > t.expires_at),
    canRefresh: !!t.refresh_token
  };
}

function revoke(connectorId) {
  db.prepare('UPDATE connectors SET oauth_tokens=NULL WHERE id=?').run(connectorId);
  db.prepare('DELETE FROM oauth_pending WHERE connector_id = ?').run(connectorId);
}

module.exports = { begin, complete, bearer, status, revoke, REDIRECT_URI };
