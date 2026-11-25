// Connections: the brand's own accounts, signed in through each platform's official login, and the
// review listings it tracks. The client signs in in their own browser; no password ever passes through
// this app. Only the tokens each platform hands back are kept, on this machine, like every other key.
//
//   meta      Facebook Pages and the Instagram business accounts linked to them (Facebook Login)
//   linkedin  company pages the signer administers (Community Management API; LinkedIn must approve the app)
//   x         the brand's X account (OAuth 2.0 with PKCE; reads count against the X monthly cap)
//   google    Google Business Profile locations (business.manage) and Play Console apps (androidpublisher),
//             on the same Google OAuth client YouTube uses, so the same registered redirect works
//   apple     an App Store Connect API key (issuer ID, key ID, .p8 key) for the brand's own apps
//   youtube   a channel by handle or ID, read with the YouTube access already set
//   amazon, flipkart, nykaa   product listings, read through Apify (third-party collection, opt-in)
//   windsor   every account already connected on the agency's Windsor.ai workspace (lib/windsor.js): pages,
//             reviews, Search Console and GA4 with one key and no developer apps; picked, never imported blind
//
// One sign-in (a grant) can open several accounts (connections): one Facebook login lists every Page
// the person manages. Disconnecting a grant pauses its accounts and drops its tokens.
import { createHash, randomBytes, createPrivateKey, sign } from 'node:crypto';
import { db, q, now, getSetting, setSetting } from './db.js';
import { cred } from './llm.js';
import { redirectUri as googleRedirect } from './youtube-auth.js';
import { WINDSOR, workspaces } from './windsor.js';

db.exec(`CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, provider TEXT, label TEXT, token TEXT, refresh TEXT, expires INTEGER, scopes TEXT, status TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, provider TEXT, kind TEXT, grant_id TEXT, account TEXT, name TEXT, brand TEXT, token TEXT, options TEXT, status TEXT, last_sync INTEGER, last_error TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS owned_items (id TEXT PRIMARY KEY, connection_id TEXT, kind TEXT, platform TEXT, parent TEXT, author TEXT, text TEXT, url TEXT, posted INTEGER, rating REAL, engagement INTEGER, lang TEXT, place TEXT, extra TEXT, collected INTEGER);
CREATE INDEX IF NOT EXISTS owned_conn ON owned_items(connection_id, posted);`);

export const GRAPH = () => getSetting('meta_graph_version', 'v24.0');
export const LI_VERSION = () => getSetting('linkedin_version', '202509');

// What each kind of account is, where it comes from and what it reads.
export const KINDS = {
  facebook: { name: 'Facebook Page', provider: 'meta', reads: 'Posts, comments, tags and mentions, Page recommendations; Messenger conversations if allowed' },
  instagram: { name: 'Instagram business account', provider: 'meta', reads: 'Posts, comments and tags of the account; Instagram messages if allowed' },
  linkedin: { name: 'LinkedIn company page', provider: 'linkedin', reads: 'Company posts and the comments on them (LinkedIn offers no API for mentions or messages)' },
  x: { name: 'X account', provider: 'x', reads: 'The account’s posts and mentions of it; direct messages if allowed. Every post read counts against the X monthly cap' },
  youtube: { name: 'YouTube channel', provider: 'youtube', reads: 'The channel’s recent videos and their comments' },
  gbp: { name: 'Google Business Profile location', provider: 'google', reads: 'Reviews, star ratings and the owner’s replies' },
  play: { name: 'Google Play app', provider: 'google', reads: 'Reviews and ratings (Google’s API returns the last week only, so collection runs every few hours)' },
  appstore: { name: 'App Store app', provider: 'apple', reads: 'Customer reviews and ratings, every territory' },
  amazon: { name: 'Amazon India listings', provider: 'apify', reads: 'Product reviews and ratings through Apify (third-party collection; Amazon’s terms forbid scraping)', actor: 'amazon_reviews' },
  flipkart: { name: 'Flipkart listings', provider: 'apify', reads: 'Product reviews and ratings through Apify (third-party collection; Flipkart’s terms forbid scraping)', actor: 'flipkart_reviews' },
  gsc: { name: 'Search Console site', provider: 'windsor', reads: 'Searches for the brand’s name a day, read for each scorecard’s window' },
  ga4: { name: 'GA4 property', provider: 'windsor', reads: 'Sessions a day and the sites that sent them, read for each scorecard’s window' },
  nykaa: { name: 'Nykaa listings', provider: 'apify', reads: 'Verified product reviews through Apify (third-party collection; Nykaa’s terms forbid scraping)', actor: 'nykaa_reviews' },
};

// The app credentials each sign-in needs, and where to get them.
export const PROVIDERS = {
  meta: { name: 'Meta (Facebook and Instagram)', creds: ['meta_app_id', 'meta_app_secret'], kinds: ['facebook', 'instagram'], messages: true,
    setup: 'Create an app at developers.facebook.com (type Business), add Facebook Login for Business, and add the redirect URI below to its Valid OAuth Redirect URIs. Until Meta reviews the app, only people with a role on it (admin, developer or tester) can sign in; that is enough for an agency reading its clients’ Pages.' },
  linkedin: { name: 'LinkedIn', creds: ['linkedin_client_id', 'linkedin_client_secret'], kinds: ['linkedin'],
    setup: 'Create an app at linkedin.com/developers tied to a company page, request the Community Management API product (LinkedIn reviews it), and add the redirect URI below under Auth.' },
  x: { name: 'X', creds: ['x_client_id', 'x_client_secret'], kinds: ['x'], messages: true,
    setup: 'In the X developer portal, set up User authentication on your app (OAuth 2.0, type Web App), and add the redirect URI below as a callback URL. Reads are billed by X.' },
  google: { name: 'Google (Business Profile and Play)', creds: ['youtube_client_id', 'youtube_client_secret'], kinds: ['gbp', 'play'],
    setup: 'Uses the Google OAuth client already set for YouTube. In its Cloud project enable the Google Play Android Developer API, and for Business Profile request access to the Business Profile APIs (Google approves it), then enable the My Business Account Management and Business Information APIs.' },
  apple: { name: 'App Store Connect', creds: ['asc_issuer_id', 'asc_key_id', 'asc_private_key'], kinds: ['appstore'], key: true,
    setup: 'In App Store Connect → Users and Access → Integrations → App Store Connect API, create a key with the Customer Support role, then paste the issuer ID, the key ID and the contents of the .p8 file.' },
};
export const CRED_NAMES = [...new Set(Object.values(PROVIDERS).flatMap((p) => p.creds).filter((k) => !k.startsWith('youtube_')))];

const SCOPES = {
  meta: (o) => ['pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'business_management', 'instagram_basic', 'instagram_manage_comments', ...(o.messages ? ['pages_messaging', 'instagram_manage_messages'] : [])],
  linkedin: () => ['r_organization_social', 'r_organization_admin'],
  x: (o) => ['tweet.read', 'users.read', 'offline.access', ...(o.messages ? ['dm.read'] : [])],
  google: (o) => [...(o.gbp !== false ? ['https://www.googleapis.com/auth/business.manage'] : []), ...(o.play ? ['https://www.googleapis.com/auth/androidpublisher'] : [])],
};

export const credsReady = (p) => PROVIDERS[p].creds.filter((k) => !(p === 'x' && k === 'x_client_secret')).every((k) => cred(k));

// ---------- Redirects: Google must use exactly what the YouTube client registered; the others a path of their own.
export const defaultRedirect = (p, port) => `http://localhost:${port}/oauth/${p}/callback`;
export const redirectFor = (p, port) => (p === 'google' ? googleRedirect(port) : getSetting('oauth_redirect:' + p) || defaultRedirect(p, port));

// ---------- Sign-in
const pending = new Map();           // state -> { provider, verifier, redirect, options, at }
export const isConnectState = (s) => !!s && pending.has(s);

export function startUrl(provider, port, options = {}) {
  const P = PROVIDERS[provider]; if (!P || P.key) throw new Error('This platform does not sign in.');
  if (!credsReady(provider)) throw new Error(`Save the ${P.name} app credentials first.`);
  const scopes = SCOPES[provider](options); if (!scopes.length) throw new Error('Choose at least one thing to connect.');
  const state = randomBytes(16).toString('hex'); const verifier = randomBytes(32).toString('base64url');
  const redirect = redirectFor(provider, port);
  pending.set(state, { provider, verifier, redirect, options, at: now() });
  for (const [k, v] of pending) if (now() - v.at > 15 * 60e3) pending.delete(k);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  if (provider === 'meta') return `https://www.facebook.com/${GRAPH()}/dialog/oauth?` + new URLSearchParams({ client_id: cred('meta_app_id'), redirect_uri: redirect, state, response_type: 'code', scope: scopes.join(',') });
  if (provider === 'linkedin') return 'https://www.linkedin.com/oauth/v2/authorization?' + new URLSearchParams({ response_type: 'code', client_id: cred('linkedin_client_id'), redirect_uri: redirect, state, scope: scopes.join(' ') });
  if (provider === 'x') return 'https://x.com/i/oauth2/authorize?' + new URLSearchParams({ response_type: 'code', client_id: cred('x_client_id'), redirect_uri: redirect, scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256' });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: cred('youtube_client_id'), redirect_uri: redirect, response_type: 'code', scope: scopes.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state, code_challenge: challenge, code_challenge_method: 'S256' });
}

const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== ''));
async function jfetch(url, init = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout || 20000) });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch {}
  if (!r.ok) {
    const e = new Error(j.error?.message || j.error_description || j.message || j.detail || j.errors?.[0]?.detail || j.errors?.[0]?.message || (typeof j.error === 'string' ? j.error : '') || `HTTP ${r.status}`);
    e.status = r.status; e.code = j.error?.code; throw e;
  }
  return j;
}
const gid = (p, x) => p[0] + createHash('sha1').update(p + '|' + x).digest('hex').slice(0, 11);

// The callback: exchange the code, keep the grant, and list the accounts it opens.
export async function finishSignIn(params) {
  const st = pending.get(params.get('state')); if (!st) throw new Error('This sign-in link expired or did not start here. Press Sign in again.');
  pending.delete(params.get('state'));
  if (params.get('error')) throw new Error(`${PROVIDERS[st.provider].name} returned: ${params.get('error_description') || params.get('error')}`);
  const code = params.get('code');
  const fn = { meta: metaFinish, linkedin: linkedinFinish, x: xFinish, google: googleFinish }[st.provider];
  const added = await fn(code, st);
  return { provider: st.provider, added };
}

function saveGrant(provider, label, { token, refresh = null, expiresIn = null, scopes = [] }, key = label) {
  const id = gid(provider, key);
  q(`INSERT INTO grants(id,provider,label,token,refresh,expires,scopes,status,created) VALUES(?,?,?,?,?,?,?,'active',?)
     ON CONFLICT(id) DO UPDATE SET label=excluded.label, token=excluded.token, refresh=COALESCE(excluded.refresh, grants.refresh), expires=excluded.expires, scopes=excluded.scopes, status='active'`)
    .run(id, provider, label, token, refresh, expiresIn ? now() + (expiresIn - 60) * 1000 : null, scopes.join(' '), now());
  return id;
}
export function saveConnection({ provider, kind, grant = null, account, name, brand = '', token = null, options = {} }) {
  // The same Page reached through Windsor and through Facebook's own login is two connections, not one.
  const id = gid(provider === 'windsor' ? 'w' + kind : kind, account);
  const old = q('SELECT brand, options FROM connections WHERE id=?').get(id);
  const opts = { ...(old ? JSON.parse(old.options || '{}') : {}), ...options };
  q(`INSERT INTO connections(id,provider,kind,grant_id,account,name,brand,token,options,status,created) VALUES(?,?,?,?,?,?,?,?,?,'active',?)
     ON CONFLICT(id) DO UPDATE SET grant_id=excluded.grant_id, name=excluded.name, token=COALESCE(excluded.token, connections.token), options=excluded.options, status='active', last_error=NULL`)
    .run(id, provider, kind, grant, account, name, old?.brand || brand || name, token, JSON.stringify(opts), now());
  return id;
}

async function metaFinish(code, st) {
  const v = GRAPH(), id = cred('meta_app_id'), secret = cred('meta_app_secret');
  const short = await jfetch(`https://graph.facebook.com/${v}/oauth/access_token?` + form({ client_id: id, client_secret: secret, redirect_uri: st.redirect, code }));
  // A long-lived user token (about 60 days); Page tokens taken from it do not expire.
  const long = await jfetch(`https://graph.facebook.com/${v}/oauth/access_token?` + form({ grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: short.access_token }));
  const me = await jfetch(`https://graph.facebook.com/${v}/me?fields=id,name&access_token=${encodeURIComponent(long.access_token)}`);
  const grant = saveGrant('meta', me.name || 'Facebook user', { token: long.access_token, expiresIn: long.expires_in, scopes: SCOPES.meta(st.options) }, me.id);
  const pages = await jfetch(`https://graph.facebook.com/${v}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=100&access_token=${encodeURIComponent(long.access_token)}`);
  const added = [];
  for (const p of pages.data || []) {
    const opts = { messages: !!st.options.messages };
    added.push(saveConnection({ provider: 'meta', kind: 'facebook', grant, account: p.id, name: p.name, token: p.access_token, options: opts }));
    const ig = p.instagram_business_account;
    if (ig) added.push(saveConnection({ provider: 'meta', kind: 'instagram', grant, account: ig.id, name: '@' + (ig.username || ig.name || ig.id), brand: p.name, token: p.access_token, options: { ...opts, page: p.id } }));
  }
  if (!added.length) throw new Error('Signed in, but this login manages no Facebook Pages. Sign in with a Page admin, or check the Pages chosen on Meta’s screen.');
  return added;
}

const liHeaders = (token) => ({ Authorization: 'Bearer ' + token, 'LinkedIn-Version': LI_VERSION(), 'X-Restli-Protocol-Version': '2.0.0' });
async function linkedinFinish(code, st) {
  const t = await jfetch('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ grant_type: 'authorization_code', code, redirect_uri: st.redirect, client_id: cred('linkedin_client_id'), client_secret: cred('linkedin_client_secret') }) });
  const acl = await jfetch('https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100', { headers: liHeaders(t.access_token) });
  const orgs = (acl.elements || []).map((e) => e.organization || e.organizationTarget).filter(Boolean);
  const grant = saveGrant('linkedin', 'LinkedIn admin of ' + orgs.length + ' page' + (orgs.length === 1 ? '' : 's'), { token: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in, scopes: SCOPES.linkedin() }, orgs.join(',') || t.access_token.slice(-12));
  const added = [];
  for (const urn of orgs) {
    const oid = String(urn).split(':').pop();
    const o = await jfetch(`https://api.linkedin.com/rest/organizations/${oid}`, { headers: liHeaders(t.access_token) }).catch(() => ({}));
    added.push(saveConnection({ provider: 'linkedin', kind: 'linkedin', grant, account: urn, name: o.localizedName || 'LinkedIn page ' + oid }));
  }
  if (!added.length) throw new Error('Signed in, but this LinkedIn member administers no company page.');
  return added;
}

const xBasic = () => (cred('x_client_secret') ? { Authorization: 'Basic ' + Buffer.from(cred('x_client_id') + ':' + cred('x_client_secret')).toString('base64') } : {});
async function xFinish(code, st) {
  const t = await jfetch('https://api.x.com/2/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...xBasic() },
    body: form({ code, grant_type: 'authorization_code', client_id: cred('x_client_id'), redirect_uri: st.redirect, code_verifier: st.verifier }) });
  const me = (await jfetch('https://api.x.com/2/users/me?user.fields=username,name', { headers: { Authorization: 'Bearer ' + t.access_token } })).data || {};
  const grant = saveGrant('x', '@' + me.username, { token: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in, scopes: SCOPES.x(st.options) }, me.id);
  return [saveConnection({ provider: 'x', kind: 'x', grant, account: me.id, name: '@' + me.username, brand: me.name, options: { messages: !!st.options.messages, username: me.username } })];
}

async function googleFinish(code, st) {
  const t = await jfetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ code, client_id: cred('youtube_client_id'), client_secret: cred('youtube_client_secret'), redirect_uri: st.redirect, grant_type: 'authorization_code', code_verifier: st.verifier }) });
  if (!t.refresh_token) throw new Error('Google did not return a refresh token. Remove this app’s access at myaccount.google.com/permissions and sign in again.');
  const scopes = String(t.scope || SCOPES.google(st.options).join(' ')).split(' ');
  const who = await jfetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + t.access_token } }).catch(() => ({}));
  const grant = saveGrant('google', who.email || 'Google account', { token: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in, scopes }, who.sub || t.refresh_token.slice(-16));
  const added = [];
  if (scopes.some((s) => s.endsWith('business.manage'))) {
    const H = { Authorization: 'Bearer ' + t.access_token };
    const accts = await jfetch('https://mybusinessaccountmanagement.googleapis.com/v1/accounts', { headers: H });
    for (const a of accts.accounts || []) {
      let page = '';
      do {
        const L = await jfetch(`https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?readMask=name,title,storefrontAddress&pageSize=100${page ? '&pageToken=' + page : ''}`, { headers: H });
        for (const l of L.locations || []) added.push(saveConnection({ provider: 'google', kind: 'gbp', grant, account: `${a.name}/${l.name}`, name: l.title + (l.storefrontAddress?.locality ? ', ' + l.storefrontAddress.locality : ''), brand: l.title, options: { place: l.storefrontAddress?.locality || null } }));
        page = L.nextPageToken || '';
      } while (page);
    }
  }
  return added;
}

// ---------- Tokens
export function grantOf(id) { return id ? q('SELECT * FROM grants WHERE id=?').get(id) : null; }
// A usable access token for a grant, refreshed when the platform allows it.
export async function accessToken(grantId) {
  const g = grantOf(grantId); if (!g || g.status !== 'active') throw new Error('This account was disconnected. Sign in again on the Connections page.');
  if (g.token && (!g.expires || now() < g.expires)) return g.token;
  if (!g.refresh) { q("UPDATE grants SET status='expired' WHERE id=?").run(g.id); throw new Error(`The ${PROVIDERS[g.provider].name} sign-in has expired. Sign in again on the Connections page.`); }
  let t;
  if (g.provider === 'google') t = await jfetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: cred('youtube_client_id'), client_secret: cred('youtube_client_secret'), refresh_token: g.refresh, grant_type: 'refresh_token' }) });
  else if (g.provider === 'x') t = await jfetch('https://api.x.com/2/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...xBasic() }, body: form({ refresh_token: g.refresh, grant_type: 'refresh_token', client_id: cred('x_client_id') }) });
  else if (g.provider === 'linkedin') t = await jfetch('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'refresh_token', refresh_token: g.refresh, client_id: cred('linkedin_client_id'), client_secret: cred('linkedin_client_secret') }) });
  else throw new Error('Sign in again on the Connections page.');
  // X rotates its refresh token on every use.
  q('UPDATE grants SET token=?, refresh=COALESCE(?, refresh), expires=? WHERE id=?').run(t.access_token, t.refresh_token || null, now() + ((t.expires_in || 3600) - 60) * 1000, g.id);
  return t.access_token;
}

// App Store Connect: a 20-minute ES256 token signed with the brand's own key.
export function normalisePem(s) {
  const raw = String(s || '').trim(); if (!raw) return '';
  const body = raw.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}
export function ascToken(t = now()) {
  if (!cred('asc_issuer_id') || !cred('asc_key_id') || !cred('asc_private_key')) throw new Error('Save the App Store Connect issuer ID, key ID and private key first.');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'ES256', kid: cred('asc_key_id'), typ: 'JWT' });
  const body = b64({ iss: cred('asc_issuer_id'), iat: Math.floor(t / 1000), exp: Math.floor(t / 1000) + 1200, aud: 'appstoreconnect-v1' });
  const sig = sign('sha256', Buffer.from(head + '.' + body), { key: createPrivateKey(normalisePem(cred('asc_private_key'))), dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${head}.${body}.${sig}`;
}

// ---------- Accounts added by hand (no sign-in of their own)
export async function addManual({ kind, value, brand = '', options = {} }) {
  const v = String(value || '').trim(); if (!v) throw new Error('Enter what to connect.');
  if (kind === 'youtube') {
    const { ytFetch } = await import('./youtube-auth.js');
    const m = v.match(/(?:youtube\.com\/)?(@[\w.-]+)|(?:channel\/)?(UC[\w-]{20,})/);
    if (!m) throw new Error('Enter a channel handle such as @brand, a channel ID starting UC, or the channel’s link.');
    const r = await ytFetch(`https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&${m[1] ? 'forHandle=' + encodeURIComponent(m[1]) : 'id=' + m[2]}`);
    const j = await r.json().catch(() => ({})); const c = j.items?.[0];
    if (!r.ok) throw new Error('YouTube: ' + (j.error?.message || 'HTTP ' + r.status)); if (!c) throw new Error('No YouTube channel found for ' + v);
    return saveConnection({ provider: 'youtube', kind, account: c.id, name: c.snippet.title, brand: brand || c.snippet.title, options: { uploads: c.contentDetails?.relatedPlaylists?.uploads, handle: m[1] || null } });
  }
  if (kind === 'play') {
    const pkg = (v.match(/[?&]id=([\w.]+)/) || [, v])[1];
    if (!/^[a-zA-Z][\w]*(\.[\w]+)+$/.test(pkg)) throw new Error('Enter the app’s package name, such as com.brand.app, or its Play Store link.');
    const g = q("SELECT id FROM grants WHERE provider='google' AND status='active' AND scopes LIKE '%androidpublisher%' ORDER BY created DESC").get();
    if (!g) throw new Error('Sign in with Google with “Play Console apps” ticked first; the person signing in needs access to the app in Play Console.');
    return saveConnection({ provider: 'google', kind, grant: g.id, account: pkg, name: pkg, brand, options });
  }
  if (kind === 'appstore') {
    const path = /^\d+$/.test(v) ? `/v1/apps/${v}` : `/v1/apps?filter[bundleId]=${encodeURIComponent(v)}`;
    const j = await jfetch('https://api.appstoreconnect.apple.com' + path, { headers: { Authorization: 'Bearer ' + ascToken() } });
    const app = Array.isArray(j.data) ? j.data[0] : j.data; if (!app) throw new Error('No app with that bundle ID in this App Store Connect account.');
    return saveConnection({ provider: 'apple', kind, account: app.id, name: app.attributes?.name || v, brand: brand || app.attributes?.name, options: { bundle: app.attributes?.bundleId } });
  }
  if (['amazon', 'flipkart', 'nykaa'].includes(kind)) {
    const products = v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    const bad = products.filter((p) => !productOk(kind, p)); if (bad.length) throw new Error(`Not a ${KINDS[kind].name.replace(' listings', '')} product: ${bad.slice(0, 3).join(', ')}`);
    const label = brand || products[0];
    return saveConnection({ provider: 'apify', kind, account: kind + ':' + createHash('sha1').update(products.sort().join('|')).digest('hex').slice(0, 10), name: `${label} · ${products.length} product${products.length === 1 ? '' : 's'}`, brand, options: { products, max: Math.max(10, Math.min(2000, +options.max || 100)), auto: !!options.auto } });
  }
  throw new Error('This kind of account is added by signing in.');
}
export const asinOf = (p) => (String(p).match(/(?:\/dp\/|\/product-reviews\/|\/gp\/product\/)([A-Z0-9]{10})/i) || String(p).match(/^([A-Z0-9]{10})$/i) || [])[1]?.toUpperCase() || null;
function productOk(kind, p) {
  if (kind === 'amazon') return !!asinOf(p);
  if (kind === 'flipkart') return /^https?:\/\/(www\.)?flipkart\.com\/.+/i.test(p);
  return /^https?:\/\/(www\.)?nykaa\.com\/.+\/p\/\d+/i.test(p) || /^\d+$/.test(p);
}

// ---------- Listing, editing, removing
export function connectionsView(port) {
  const counts = new Map(q('SELECT connection_id c, kind, COUNT(*) n, MAX(posted) last FROM owned_items GROUP BY connection_id, kind').all().reduce((m, r) => { const x = m.get(r.c) || {}; x[r.kind] = r.n; x._last = Math.max(x._last || 0, r.last || 0); return m.set(r.c, x); }, new Map()));
  return {
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, ...p, ready: credsReady(id), redirect: p.key ? null : redirectFor(id, port), defaultRedirect: p.key ? null : defaultRedirect(id, port), creds: p.creds.map((k) => ({ name: k, set: !!cred(k) })) })),
    kinds: KINDS,
    windsor: workspaces().map(({ id, label }) => ({ id, label })),
    grants: q('SELECT id, provider, label, scopes, status, expires, created FROM grants ORDER BY created DESC').all(),
    connections: q('SELECT id, provider, kind, grant_id, account, name, brand, options, status, last_sync, last_error, created FROM connections ORDER BY kind, name').all()
      .map((c) => ({ ...c, options: JSON.parse(c.options || '{}'), counts: counts.get(c.id) || {} })),
  };
}
export function updateConnection(id, { brand, options } = {}) {
  const c = q('SELECT * FROM connections WHERE id=?').get(id); if (!c) throw new Error('No such connection');
  const o = { ...JSON.parse(c.options || '{}') };
  if (options) for (const k of ['messages', 'auto', 'paused']) if (k in options) o[k] = !!options[k];
  if (options?.max != null) o.max = Math.max(10, Math.min(2000, +options.max || 100));
  q('UPDATE connections SET brand=COALESCE(?, brand), options=? WHERE id=?').run(brand != null ? String(brand).trim() || c.name : null, JSON.stringify(o), id);
}
// Removing an account deletes what was collected from it (the dashboard confirms first).
export function removeConnection(id) { q('DELETE FROM owned_items WHERE connection_id=?').run(id); q('DELETE FROM connections WHERE id=?').run(id); }
export function disconnectGrant(id) {
  q("UPDATE connections SET status='disconnected', token=NULL WHERE grant_id=?").run(id);
  q('DELETE FROM grants WHERE id=?').run(id);
}
export function setRedirect(provider, uri) {
  if (provider === 'google' || !PROVIDERS[provider]) throw new Error('Google uses the redirect set under YouTube in Settings.');
  if (!uri) return setSetting('oauth_redirect:' + provider, null);
  let u; try { u = new URL(uri); } catch { throw new Error('That is not a URL.'); }
  if (u.search || u.hash) throw new Error('Leave out any ? or # part.');
  setSetting('oauth_redirect:' + provider, uri);
}

// ---------- Windsor.ai: the accounts the user ticked, each labelled with its brand
export function importWindsor(picks = []) {
  const ids = [];
  for (const p of picks) {
    const w = WINDSOR[p.connector]; if (!w || !p.id) continue;
    // ws: the Windsor account (key) the client account was listed under; pulls check it is still there.
    ids.push(saveConnection({ provider: 'windsor', kind: w.kind, account: String(p.id), name: String(p.name || p.id).slice(0, 120), brand: String(p.brand || '').trim().slice(0, 80), options: { ws: p.ws || 'main' } }));
  }
  return ids;
}
