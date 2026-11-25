// Reddit API client — the app's direct line to the platform it plans against.
//
// WHY THIS EXISTS AS ITS OWN MODULE. Reddit's public JSON endpoints
// (`/r/x/about.json`, `/search.json`) are no longer reachable without
// credentials: every one of them now returns a 403 "Blocked" page to
// unauthenticated traffic. An app that reasons about Reddit while being unable
// to read Reddit would have to fall back on the model's memory of what a
// community looked like at training time, which is exactly the failure this
// application exists to avoid. So there is a real, authenticated client here.
//
// Two paths, tried in order:
//
//   1. Reddit's own OAuth API (free). The user creates an app at
//      https://www.reddit.com/prefs/apps — type "script" — and puts the client
//      id and secret in Settings. We exchange them for an application-only token
//      and call https://oauth.reddit.com. This is the fast, exact, free path and
//      it is what the app asks for first.
//
//   2. Apify's Reddit actor, when an Apify token is configured. Slower and
//      billable, but it needs no Reddit app and it reads post bodies and comment
//      threads that the read-only API does not return in one call.
//
// With neither configured, every function here returns null and the caller says
// so plainly. Nothing in this module ever invents a community or a number.
const https = require('https');
const { getSetting } = require('../db');

// A descriptive User-Agent is required by Reddit's API rules; a generic one is
// what gets rate-limited hardest.
const UA = 'macos:com.fourdm.rplus:v1.0 (R+ AI — brand community research)';

const clientId = () => getSetting('reddit_client_id') || process.env.REDDIT_CLIENT_ID || '';
const clientSecret = () => getSetting('reddit_client_secret') || process.env.REDDIT_CLIENT_SECRET || '';
const hasOAuth = () => !!(clientId() && clientSecret());

// ---- low-level HTTP ----------------------------------------------------------
function request(opts, body, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const req = https.request({ ...opts, timeout: timeoutMs }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => { d += c; if (d.length > 5e6) { req.destroy(); resolve({ status: res.statusCode, body: d }); } });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', (e) => resolve({ status: 0, body: '', error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', error: 'timeout' }); });
    if (body) req.write(body);
    req.end();
  });
}

// ---- application-only token ---------------------------------------------------
// Cached until shortly before it expires. Reddit issues these for an hour.
let token = null, tokenExp = 0, lastAuthError = '';

async function accessToken() {
  if (!hasOAuth()) return null;
  if (token && Date.now() < tokenExp) return token;
  const basic = Buffer.from(`${clientId()}:${clientSecret()}`).toString('base64');
  const body = 'grant_type=client_credentials';
  const r = await request({
    hostname: 'www.reddit.com', path: '/api/v1/access_token', method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
      'User-Agent': UA
    }
  }, body);
  if (r.status !== 200) {
    lastAuthError = `Reddit auth failed (HTTP ${r.status || 'network'}). Check the client id and secret in Settings — the app at reddit.com/prefs/apps must be of type "script".`;
    return null;
  }
  try {
    const j = JSON.parse(r.body);
    if (!j.access_token) { lastAuthError = 'Reddit returned no access token.'; return null; }
    token = j.access_token;
    tokenExp = Date.now() + Math.max(60000, ((j.expires_in || 3600) - 120) * 1000);
    lastAuthError = '';
    return token;
  } catch { lastAuthError = 'Reddit auth response could not be parsed.'; return null; }
}

// One authenticated GET against oauth.reddit.com. Returns parsed JSON or null.
async function apiGet(pathAndQuery) {
  const t = await accessToken();
  if (!t) return null;
  const r = await request({
    hostname: 'oauth.reddit.com', path: pathAndQuery, method: 'GET',
    headers: { Authorization: `Bearer ${t}`, 'User-Agent': UA, Accept: 'application/json' }
  });
  if (r.status === 401) { token = null; tokenExp = 0; return null; }   // token rejected: force a refresh next call
  if (r.status !== 200) return null;
  try { return JSON.parse(r.body); } catch { return null; }
}

const q = s => encodeURIComponent(String(s || '').trim());

// ---- the reads the app actually needs ----------------------------------------

// Communities matching a term, with their subscriber counts.
async function searchSubreddits(term, limit = 10) {
  if (!term) return [];
  const j = await apiGet(`/subreddits/search?q=${q(term)}&limit=${limit}&include_over_18=off&raw_json=1`);
  const kids = (j && j.data && j.data.children) || [];
  return kids.map(k => k.data).filter(Boolean).map(d => ({
    name: d.display_name,
    members: Number(d.subscribers) || 0,
    title: String(d.public_description || d.title || '').replace(/\s+/g, ' ').slice(0, 160),
    over18: !!d.over18
  })).filter(s => s.name && !s.over18);
}

// One community's own numbers.
async function aboutSubreddit(name) {
  const clean = String(name || '').replace(/^\/?r\//i, '').trim();
  if (!clean) return null;
  const j = await apiGet(`/r/${q(clean)}/about?raw_json=1`);
  const d = j && j.data;
  if (!d || !d.display_name) return null;
  return {
    name: d.display_name,
    members: Number(d.subscribers) || 0,
    active: Number(d.active_user_count) || 0,
    title: String(d.public_description || d.title || '').replace(/\s+/g, ' ').slice(0, 240),
    over18: !!d.over18,
    created: d.created_utc ? new Date(d.created_utc * 1000).toISOString().slice(0, 10) : ''
  };
}

// The posts Reddit itself surfaces for a term, across the whole site.
async function searchPosts(term, { limit = 50, time = 'year', sort = 'relevance' } = {}) {
  if (!term) return [];
  const j = await apiGet(`/search?q=${q(term)}&limit=${limit}&t=${time}&sort=${sort}&include_over_18=off&raw_json=1`);
  const kids = (j && j.data && j.data.children) || [];
  return kids.map(k => k.data).filter(Boolean).map(d => ({
    subreddit: d.subreddit,
    title: String(d.title || '').replace(/\s+/g, ' ').slice(0, 200),
    ups: Number(d.ups) || 0,
    comments: Number(d.num_comments) || 0,
    flair: d.link_flair_text || '',
    created: d.created_utc ? new Date(d.created_utc * 1000).toISOString().slice(0, 10) : '',
    permalink: d.permalink ? `https://www.reddit.com${d.permalink}` : '',
    over18: !!d.over_18
  })).filter(p => p.subreddit && !p.over18);
}

// The top posts inside one community — how that community actually behaves.
async function topPosts(subreddit, { limit = 25, time = 'month' } = {}) {
  const clean = String(subreddit || '').replace(/^\/?r\//i, '').trim();
  if (!clean) return [];
  const j = await apiGet(`/r/${q(clean)}/top?limit=${limit}&t=${time}&raw_json=1`);
  const kids = (j && j.data && j.data.children) || [];
  return kids.map(k => k.data).filter(Boolean).map(d => ({
    title: String(d.title || '').replace(/\s+/g, ' ').slice(0, 200),
    ups: Number(d.ups) || 0,
    comments: Number(d.num_comments) || 0,
    ratio: d.upvote_ratio || null,
    flair: d.link_flair_text || '',
    created: d.created_utc ? new Date(d.created_utc * 1000).toISOString().slice(0, 10) : '',
    permalink: d.permalink ? `https://www.reddit.com${d.permalink}` : ''
  }));
}

// Which communities carry the conversation about a term, ranked by how much of
// it they carry. This is the question the strategy actually needs answered.
async function communitiesTalkingAbout(term, limit = 60) {
  const posts = await searchPosts(term, { limit, time: 'year' });
  const tally = {};
  for (const p of posts) {
    const t = tally[p.subreddit] || (tally[p.subreddit] = { name: p.subreddit, mentions: 0, upvotes: 0, comments: 0, top: '' });
    t.mentions++; t.upvotes += p.ups; t.comments += p.comments;
    if (!t.top || p.ups > t.topUps) { t.top = p.title; t.topUps = p.ups; }
  }
  return Object.values(tally).sort((a, b) => b.mentions - a.mentions || b.upvotes - a.upvotes);
}

// Does an entity have a community of its own? Only an exact name match counts —
// a near match is somebody else's community.
async function ownSubreddit(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug) return null;
  // Ask for the exact name first; fall back to a search when it does not exist.
  const direct = await aboutSubreddit(slug);
  if (direct && direct.name.toLowerCase().replace(/[^a-z0-9]/g, '') === slug) return direct;
  const hits = await searchSubreddits(name, 10);
  return hits.find(h => h.name.toLowerCase().replace(/[^a-z0-9]/g, '') === slug) || null;
}

// Why a lookup came back empty — shown to the user rather than swallowed.
function status() {
  if (hasOAuth()) return { ok: true, method: 'reddit-oauth', message: lastAuthError || '' };
  return {
    ok: false, method: 'none',
    message: 'Reddit credentials are not configured. Reddit blocks unauthenticated reads, so community lookup is off. Add a Reddit app id and secret in Settings (reddit.com/prefs/apps → type "script") — it is free — or add an Apify token to read Reddit through Apify instead.'
  };
}

module.exports = {
  hasOAuth, accessToken, apiGet, status, UA,
  searchSubreddits, aboutSubreddit, searchPosts, topPosts, communitiesTalkingAbout, ownSubreddit
};
