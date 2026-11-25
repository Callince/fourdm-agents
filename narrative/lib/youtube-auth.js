// YouTube Data API access by either route Google offers:
//  - an API key (simplest; public search and comments need nothing more), or
//  - an OAuth client ID + secret: the owner signs in once with Google in their own
//    browser, and we keep only the refresh token. Read-only scope.
// PKCE + state guard the callback. Quota is charged to the client's Cloud project either way.
import { createHash, randomBytes } from 'node:crypto';
import { getSetting, setSetting, now } from './db.js';
import { cred } from './llm.js';
import { charge } from './ledger.js';

const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const pending = new Map();            // state -> { verifier, redirect, at }
let access = { token: null, exp: 0 };

export const ytMode = () => (cred('youtube_api_key') ? 'key' : cred('youtube_refresh_token') ? 'oauth' : null);
export const ytReady = () => !!ytMode();

// Google compares the redirect URI character for character with the one registered
// on the OAuth client, so the owner can set ours to exactly what they registered.
// Any path on this app's own port works: the callback is recognised by its state.
export const defaultRedirect = (port) => `http://localhost:${port}/oauth/youtube/callback`;
export function redirectUri(port) { return getSetting('youtube_redirect_uri') || defaultRedirect(port); }
export function checkRedirect(uri, port) {
  let u; try { u = new URL(uri); } catch { return 'That is not a URL.'; }
  if (u.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(u.hostname)) return 'It must start with http://localhost or http://127.0.0.1 so Google sends you back to this app.';
  if ((u.port || '80') !== String(port)) return `It must include this app’s port, ${port} (for example http://localhost:${port}/oauth/youtube/callback). Google sends you back to exactly that address, and nothing here listens on ${u.port || 'port 80'}.`;
  if (u.search || u.hash) return 'Leave out any ? or # part.';
  return null;
}
export const isPendingState = (state) => !!state && pending.has(state);

export function oauthStartUrl(port) {
  const id = cred('youtube_client_id'); if (!id || !cred('youtube_client_secret')) throw new Error('Save the YouTube client ID and client secret first.');
  const state = randomBytes(16).toString('hex'); const verifier = randomBytes(32).toString('base64url');
  const redirect = redirectUri(port);
  pending.set(state, { verifier, redirect, at: now() });
  for (const [k, v] of pending) if (now() - v.at > 15 * 60e3) pending.delete(k);
  const p = new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
}

export async function oauthCallback(params) {
  if (params.get('error')) throw new Error('Google returned: ' + params.get('error'));
  const st = pending.get(params.get('state')); if (!st) throw new Error('This sign-in link expired or did not start here. Press Connect again.');
  pending.delete(params.get('state'));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ code: params.get('code'), client_id: cred('youtube_client_id'), client_secret: cred('youtube_client_secret'), redirect_uri: st.redirect, grant_type: 'authorization_code', code_verifier: st.verifier }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'token exchange failed (' + r.status + ')');
  if (!j.refresh_token) throw new Error('Google did not return a refresh token. Remove Narrative’s access at myaccount.google.com/permissions and connect again.');
  setSetting('cred:youtube_refresh_token', j.refresh_token);
  access = { token: j.access_token, exp: now() + (j.expires_in - 60) * 1000 };
}

async function accessToken() {
  if (access.token && now() < access.exp) return access.token;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: cred('youtube_client_id'), client_secret: cred('youtube_client_secret'), refresh_token: cred('youtube_refresh_token'), grant_type: 'refresh_token' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('YouTube sign-in no longer valid (' + (j.error || r.status) + '). Connect again in Settings.');
  access = { token: j.access_token, exp: now() + (j.expires_in - 60) * 1000 };
  return access.token;
}

// GET a YouTube Data API URL with whichever credential is configured.
// Built to Google's reference (developers.google.com/youtube/v3/docs):
//  - search.list has its own "Search Queries" bucket of 100 calls a day per
//    project (1 per call); everything else draws on the 10,000-unit daily quota
//    at 1 unit per call. Both reset at midnight Pacific.
//  - Calls run one at a time with a short gap; 5xx and short-term 429s are retried
//    with back-off. A per-day limit (429 or 403 naming a daily quota) is never
//    retried: that bucket is marked spent until the reset and callers fall back.
//  - Every failure is kept in a small log (method, status, reason, message) that
//    Settings shows, so a 400 or 403 is never silent.
const isSearch = (url) => /\/youtube\/v3\/search\?/.test(url);
const method = (url) => (url.match(/\/youtube\/v3\/(\w+)/) || [])[1] || 'unknown';
const pacificDay = (t = now()) => new Date(t - 8 * 3600e3).toISOString().slice(0, 10);
export const SEARCH_DAILY = 100;
export const ytUnitsToday = () => getSetting('yt_units:' + pacificDay(), 0);
export const ytSearchesToday = () => getSetting('yt_search:' + pacificDay(), 0);
export const ytQuotaOut = () => (getSetting('yt_quota_out', 0) || 0) > now();
export const ytSearchOut = () => (getSetting('yt_search_out', 0) || 0) > now() || ytSearchesToday() >= SEARCH_DAILY - 2 || ytQuotaOut();
export const ytSearchesLeft = () => (ytSearchOut() ? 0 : Math.max(0, SEARCH_DAILY - 2 - ytSearchesToday()));
const nextReset = () => { const d = new Date(now() - 8 * 3600e3); d.setUTCHours(24, 0, 0, 0); return d.getTime() + 8 * 3600e3; };
export const ytErrors = () => getSetting('yt_errors', []);
const logError = (e) => setSetting('yt_errors', [{ at: now(), ...e }, ...ytErrors()].slice(0, 30));
let chain = Promise.resolve(); let last = 0;
const GAP = 400;
async function once(url) {
  const mode = ytMode(); if (!mode) throw new Error('YouTube access not configured');
  if (mode === 'key') return fetch(url + (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(cred('youtube_api_key')), { signal: AbortSignal.timeout(15000) });
  return fetch(url, { headers: { Authorization: 'Bearer ' + (await accessToken()) }, signal: AbortSignal.timeout(15000) });
}
export function ytFetch(url) {
  const run = async () => {
    if (isSearch(url) && ytSearchOut()) return new Response(JSON.stringify({ error: { code: 429, message: `The daily search limit (${SEARCH_DAILY} searches) is used up; it resets at midnight Pacific (1.30 pm IST)`, errors: [{ reason: 'searchQuotaSpent' }] } }), { status: 429 });
    if (ytQuotaOut()) return new Response(JSON.stringify({ error: { code: 403, message: 'The daily 10,000-unit quota is used up; it resets at midnight Pacific (1.30 pm IST)', errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 });
    let r;
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + GAP - now(); if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
      last = now(); r = await once(url);
      if (isSearch(url)) setSetting('yt_search:' + pacificDay(), ytSearchesToday() + 1); else setSetting('yt_units:' + pacificDay(), ytUnitsToday() + 1);
      charge('youtube', method(url), { units: 1 });
      if (r.ok) return r;
      // Read the error body once and hand callers a fresh response carrying it.
      const text = await r.text().catch(() => ''); r = new Response(text, { status: r.status, headers: { 'Content-Type': 'application/json' } });
      let body = {}; try { body = JSON.parse(text); } catch {}
      const reason = body.error?.errors?.[0]?.reason || body.error?.status || ''; const msg = String(body.error?.message || '').replace(/<[^>]+>/g, '').slice(0, 200);
      logError({ method: method(url), status: r.status, reason, message: msg });
      const daily = /per day|daily|quotaExceeded|dailyLimitExceeded/i.test(reason + ' ' + msg);
      if (daily) { setSetting(isSearch(url) || /Search Queries/i.test(msg) ? 'yt_search_out' : 'yt_quota_out', nextReset()); return r; }
      if (r.status !== 429 && r.status < 500) return r;
      await new Promise((ok) => setTimeout(ok, [2000, 6000, 15000][attempt] || 15000));
    }
    return r;
  };
  const p = chain.then(run, run); chain = p.catch(() => {}); return p;
}
// A readable reason from a failed response.
export async function ytReason(r) { const b = await r.json().catch(() => ({})); const e = b.error?.errors?.[0]; return `HTTP ${r.status}${e?.reason ? ' ' + e.reason : ''}${b.error?.message ? ': ' + String(b.error.message).replace(/<[^>]+>/g, '').slice(0, 160) : ''}`; }
// RFC 3339 without fractional seconds, as the reference shows (1970-01-01T00:00:00Z).
export const rfc3339 = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function disconnect() { setSetting('cred:youtube_refresh_token', null); access = { token: null, exp: 0 }; }
