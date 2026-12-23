// Live data layer — optional, credential-gated, and never fabricated.
//
// Five sources, each independently switchable from Settings:
//
//   • Quora API  — the platform itself: real subscriber counts, real post scores
//                   and comment volumes, and where a term's conversation actually
//                   concentrates. Free, and the primary evidence for this app.
//                   See agents/quora.js.
//   • Apify       — the same reads without a Quora app, plus post bodies and
//                   comment threads the read-only API does not return in one call.
//                   Also the crawler for everything that is not Quora.
//   • DataForSEO  — search-side signal: which Quora threads rank for the
//                   category's queries, which is how a large share of Quora reach
//                   is actually harvested from outside the platform.
//   • Ahrefs      — the same question answered with authority attached, plus the
//                   one number nothing else can produce: a community's own organic
//                   search traffic. See agents/ahrefs.js for why that matters.
//   • Windsor.ai  — the brand's own connected analytics, when it has any, so the
//                   strategy is built against real traffic rather than a guess.
//
// Without credentials this module returns nothing and the agents proceed on their
// own web research. It never invents a figure to fill a gap.
const https = require('https');
const { getSetting } = require('../db');
const cancel = require('./cancel');
const quora = require('./quora');
const ahrefs = require('./ahrefs');


/* ---------------------------------------------------------------------------
   SHARED CREDENTIAL STORE.

   Nine apps each kept a private copy of the same eight connector keys in their
   own SQLite. That is precisely how content-team and strategy-team ended up
   sitting on a stale DataForSEO credential that 401'd every call, while
   seo-team held a working one — and nobody could tell, because a failed
   connector degrades silently into "[data needed]".

   Precedence: this app's own Settings row wins (so a per-app override still
   works), then the shared file, then the environment. Paste a key once into
   ~/.config/fourdm/connectors.json and every app picks it up.
   ------------------------------------------------------------------------- */
const SHARED_CRED_PATH = require('path').join(require('os').homedir(), '.config', 'fourdm', 'connectors.json');
let _sharedCreds = null;
let _sharedCredsAt = 0;
function sharedCred(name) {
  // Re-read at most once a minute so pasting a key does not need a restart.
  if (_sharedCreds === null || (Date.now() - _sharedCredsAt) > 60000) {
    try { _sharedCreds = JSON.parse(require('fs').readFileSync(SHARED_CRED_PATH, 'utf8')); }
    catch { _sharedCreds = {}; }
    _sharedCredsAt = Date.now();
  }
  return (_sharedCreds && _sharedCreds[name]) || '';
}

const apifyToken = () => getSetting('apify_token') || sharedCred('apify_token') || process.env.APIFY_TOKEN || '';
const windsorKey = () => getSetting('windsor_api_key') || sharedCred('windsor_api_key') || process.env.WINDSOR_API_KEY || '';

// Windsor.ai — per-connector, per-brand client (agents/windsor.js). Logs [route] lines.
const W = require('./windsor')(windsorKey, undefined, {
  get: k => getSetting(k),
  set: (k, v) => require('../db').setSetting(k, v)
});
/* DataForSEO credentials.
   Three input shapes are accepted, so a paste from any part of their dashboard
   works: the login name and API key in their own boxes, "login:key" pasted into
   either box, or the base64 Basic token their cURL examples show. Getting this
   wrong is the usual cause of a silent 401, and the API key is NOT the website
   sign-in password — it is the separate API password under API Access. */
function dfsCreds() {
  let login = (getSetting('dfs_login') || sharedCred('dfs_login') || process.env.DATAFORSEO_LOGIN || process.env.DFS_LOGIN || '').trim();
  let key = (getSetting('dfs_api_key') || sharedCred('dfs_api_key') || getSetting('dfs_password') || sharedCred('dfs_password') ||
             process.env.DATAFORSEO_API_KEY || process.env.DFS_PASSWORD || '').trim();

  const splitPair = str => {
    const i = str.indexOf(':');
    return i > 0 ? { login: str.slice(0, i).trim(), key: str.slice(i + 1).trim() } : null;
  };
  if (!key && login) { const p = splitPair(login); if (p) ({ login, key } = p); }
  if (key && !login) { const p = splitPair(key); if (p) ({ login, key } = p); }
  if (login && key && key.includes(':')) { const p = splitPair(key); if (p && p.login === login) key = p.key; }

  // A base64 Basic token pasted in place of the key. DataForSEO's own cURL
  // examples show the credentials ALREADY encoded, so that blob is what people
  // copy — and they paste it with the login box ALSO filled in. Gating this on
  // an empty login meant the blob itself was sent as the password and every
  // call 401'd with credentials that were in fact correct.
  if (key && key.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(key)) {
    try {
      const dec = Buffer.from(key, 'base64').toString('utf8');
      const p = splitPair(dec);
      if (p && /@/.test(p.login) && p.key && /^[\x20-\x7e]+$/.test(dec)) ({ login, key } = p);
    } catch { /* not base64 — leave as-is */ }
  }
  return login && key ? { login, pass: key } : null;
}
const dfsLogin = () => (getSetting('dfs_login') || sharedCred('dfs_login') || '').trim();
const hasApify = () => !!apifyToken();
const hasDFS = () => !!dfsCreds();
const hasWindsor = () => !!windsorKey();
const hasAhrefs = () => ahrefs.configured();
// The live layer is worth running whenever ANY of its sources can answer.
const configured = () => hasApify() || hasDFS() || hasWindsor() || hasAhrefs() || quora.hasApify();

const COUNTRY_LOCATIONS = {
  india: 2356, 'united states': 2840, usa: 2840, us: 2840, uk: 2826,
  'united kingdom': 2826, uae: 2784, singapore: 2702, australia: 2036, canada: 2124
};
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [name, code] of Object.entries(COUNTRY_LOCATIONS)) if (g.includes(name)) return code;
  return 2840;   // default: United States, Quora's largest single market
}

const num = v => (v === 0 || v ? Number(v).toLocaleString() : '?');
const stripPrefix = h => String(h || '').trim().replace(/^\/?(r\/|u\/|@)/i, '');
const isUrl = h => /^https?:\/\//i.test(String(h || '').trim());

// ---- Apify actors ------------------------------------------------------------
// Overridable per-actor from Settings, but auto-selected by default so the user
// only ever has to supply a token.
const ACTORS = {
  quora:   { id: 'fatihtahta/quora-scraper',   label: 'Quora (questions, answers, Spaces, Topics, profiles)' },
  search:  { id: 'apify/rag-web-browser',      label: 'Open-web search + page scrape' },
  serp:    { id: 'apify/google-search-scraper', label: 'Google SERP' },
  website: { id: 'apify/website-content-crawler', label: 'Website deep crawl' }
};
const actorFor = key => getSetting(`apify_actor_${key}`) || (ACTORS[key] && ACTORS[key].id) || '';

// ---- HTTP --------------------------------------------------------------------
function httpJSON(opts, bodyObj, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const headers = { Accept: 'application/json', ...(opts.headers || {}) };
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
    const req = https.request({ ...opts, headers, timeout: timeoutMs }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    cancel.track(req);
    if (body) req.write(body);
    req.end();
  });
}

// Does the Apify token work, and whose account is it? One cheap authenticated
// call, so a bad token is caught here rather than on the first crawl.
async function testApify() {
  const token = apifyToken();
  if (!token) return { ok: false, message: 'No Apify token configured.' };
  const r = await httpJSON({
    hostname: 'api.apify.com', path: `/v2/users/me?token=${encodeURIComponent(token)}`, method: 'GET'
  }, null, 20000);
  const d = r && r.data;
  if (!d || !d.id) return { ok: false, message: 'Apify rejected the token.' };
  const usage = d.plan && d.plan.monthlyUsageCreditsUsd;
  return {
    ok: true,
    message: `Connected as ${d.username || d.id}${d.plan && d.plan.id ? ` on the ${d.plan.id} plan` : ''}${usage != null ? ` — $${usage} of monthly credit used` : ''}.`
  };
}

// Run an Apify actor synchronously and return its dataset items.
async function apifyRunSync(actorId, input, timeoutMs = 120000) {
  const token = apifyToken();
  if (!token || !actorId) return [];
  const pathId = actorId.replace('/', '~');
  const r = await httpJSON({
    hostname: 'api.apify.com',
    path: `/v2/acts/${pathId}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=${Math.floor(timeoutMs / 1000)}`,
    method: 'POST'
  }, input, timeoutMs);
  return Array.isArray(r) ? r : [];
}

// ---- Quora -------------------------------------------------------------------
// Quora has no public API (see agents/quora.js for the full reasoning), so every
// read here goes through the Apify Quora actor. There is no free exact path the
// way Quora's OAuth API is for the sibling app — Apify is a hard requirement for
// reading the platform, and the app says so rather than degrading quietly.
const communityUrl = (name, kind = 'topic') => isUrl(name) ? name
  : (kind === 'space'
      ? `https://${String(name).replace(/[^a-zA-Z0-9-]/g, '')}.quora.com/`
      : `https://www.quora.com/topic/${encodeURIComponent(String(name).trim().replace(/\s+/g, '-'))}`);

// One Topic or Space: its own numbers, and the questions inside it — which are
// the specific things a strategy can target with an answer.
async function scrapeCommunity(name, kind = 'topic', limit = 20) {
  if (!quora.hasApify()) return null;
  const [about, qs] = await Promise.all([
    quora.aboutCommunity(name, kind).catch(() => null),
    quora.topQuestions(name, { kind, limit }).catch(() => [])
  ]);
  if (!about && !qs.length) return null;
  const label = kind === 'space' ? `Space ${about ? about.name : name}` : `Topic "${about ? about.name : name}"`;
  // A follower count that was never reported must not read as zero.
  const head = about
    ? `${label} — ${about.followers != null ? num(about.followers) + ' followers' : 'follower count not reported'}` +
      `${about.questions != null ? `, ${num(about.questions)} questions` : ''}${about.title ? ` · ${about.title}` : ''}`
    : label;
  const lines = [head];
  for (const q of qs.slice(0, 15)) {
    const bits = [];
    if (q.answers != null) bits.push(`${num(q.answers)} answers`);
    if (q.followers != null) bits.push(`${num(q.followers)} followers`);
    if (q.views != null) bits.push(`${num(q.views)} views`);
    lines.push(`  · "${q.title}"${bits.length ? ` — ${bits.join(', ')}` : ''}${q.url ? ` — ${q.url}` : ''}`);
  }
  return lines.join('\n');
}

// Search Quora for a term, and say where the conversation concentrates by Topic.
async function searchQuora(query, limit = 30) {
  if (!quora.hasApify()) return null;
  const qs = await quora.searchQuestions(query, { limit });
  if (!qs.length) return null;
  const lines = [`Quora search — "${query}" (${qs.length} questions)`];
  for (const q of qs.slice(0, 18)) {
    const bits = [];
    if (q.answers != null) bits.push(`${num(q.answers)} answers`);
    if (q.followers != null) bits.push(`${num(q.followers)} followers`);
    if (q.views != null) bits.push(`${num(q.views)} views`);
    lines.push(`  · "${q.title}"${bits.length ? ` — ${bits.join(', ')}` : ''}${q.url ? ` — ${q.url}` : ''}`);
  }
  const tally = {};
  for (const q of qs) for (const t of q.topics) tally[t] = (tally[t] || 0) + 1;
  const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (top.length) lines.push(`  → concentrated in topics: ${top.map(([t, n]) => `${t} (${n})`).join(', ')}`);
  return lines.join('\n');
}

// How the category is actually ANSWERED. On Quora the competitive unit is the
// answer inside a question, not the post — and the author's credential line is a
// trust and ranking signal with no Quora equivalent, so it is carried through.
async function topAnswersFor(query, limit = 15) {
  if (!quora.hasApify()) return null;
  const as = await quora.searchAnswers(query, { limit });
  if (!as.length) return null;
  const lines = [`Quora answers — "${query}" (${as.length}); the field any brand answer competes against:`];
  for (const a of as.slice(0, 12)) {
    const bits = [];
    if (a.upvotes != null) bits.push(`${num(a.upvotes)} upvotes`);
    if (a.views != null) bits.push(`${num(a.views)} views`);
    lines.push(`  · on "${a.question.slice(0, 110)}" — ${a.author || 'author not reported'}` +
      `${a.credential ? ` [${a.credential.slice(0, 90)}]` : ''}${bits.length ? ` — ${bits.join(', ')}` : ''}`);
  }
  return lines.join('\n');
}

// ---- DataForSEO --------------------------------------------------------------
// Throws on an authentication or task failure rather than returning null. A
// silent null here is how a wrong API key turns into "the agents just didn't
// find anything" half an hour into a run; the callers each wrap their own call,
// so a real failure degrades that one read and says why.
/* The cheapest authenticated DataForSEO call. It is a GET — /v3/appendix/user_data
   is NOT a POST endpoint, and posting to it returns "POST Data Is Empty." or
   "Not Found.", both of which read like a broken credential and are not one.
   That false negative is why this connector looked dead while the key was fine. */
function testDFS() {
  const c = dfsCreds();
  if (!c) return Promise.resolve({ ok: false, message: 'Login name and API key are both required.' });
  const auth = Buffer.from(`${c.login}:${c.pass}`).toString('base64');
  return httpJSON({
    hostname: 'api.dataforseo.com', path: '/v3/appendix/user_data', method: 'GET',
    headers: { Authorization: `Basic ${auth}` }
  }, null, 20000).then(j => {
    if (!j || j.status_code !== 20000) {
      const msg = (j && j.status_message) || 'Unauthorized';
      const hint = /auth/i.test(msg)
        ? ' — check the API key on the DataForSEO dashboard under API Access; the website sign-in password will not work.'
        : '';
      return { ok: false, message: `DataForSEO: ${msg}${hint}` };
    }
    const money = j.tasks && j.tasks[0] && j.tasks[0].result && j.tasks[0].result[0] && j.tasks[0].result[0].money;
    return { ok: true, message: money ? `Connected — balance $${money.balance}` : 'Connected.' };
  }).catch(e => ({ ok: false, message: e.message }));
}

function dfsPost(endpoint, payload) {
  const c = dfsCreds();
  if (!c) return Promise.reject(new Error('DataForSEO not configured — the login name and the API key are both required.'));
  const auth = Buffer.from(`${c.login}:${c.pass}`).toString('base64');
  return httpJSON({
    hostname: 'api.dataforseo.com', path: endpoint, method: 'POST',
    headers: { Authorization: `Basic ${auth}` }
  }, payload, 90000).then(r => {
    if (!r) throw new Error('DataForSEO: no response');
    if (r.status_code && r.status_code !== 20000) {
      const hint = /auth/i.test(r.status_message || '')
        ? ' — check the API key on the DataForSEO dashboard under API Access; the website sign-in password will not work.'
        : '';
      throw new Error(`DataForSEO: ${r.status_message || r.status_code}${hint}`);
    }
    return (r.tasks && r.tasks[0] && r.tasks[0].result) || null;
  });
}

// Which Quora threads rank in Google for a category query — the doorway most
// Quora reach actually comes through.
async function quoraSerp(keyword, location = 2840, limit = 20) {
  const res = await dfsPost('/v3/serp/google/organic/live/advanced',
    [{ keyword, location_code: location, language_code: 'en', depth: limit }]);
  const items = (res && res[0] && res[0].items) || [];
  if (!items.length) return null;
  const q = items.filter(i => /quora\.com/i.test(i.url || ''));
  const lines = [`Google SERP — "${keyword}" (${items.length} results, ${q.length} from Quora)`];
  for (const i of q.slice(0, 10)) lines.push(`  · #${i.rank_absolute} ${String(i.title || '').slice(0, 110)} — ${i.url}`);
  if (!q.length) lines.push('  · no Quora result ranks for this query');
  return lines.join('\n');
}

async function keywordVolumes(seeds, location, limit = 20) {
  const res = await dfsPost('/v3/keywords_data/google_ads/search_volume/live',
    [{ keywords: seeds.slice(0, 20), location_code: location, language_code: 'en' }]);
  if (!res || !res.length) return null;
  const rows = res.slice(0, limit)
    .filter(r => r.search_volume)
    .sort((a, b) => (b.search_volume || 0) - (a.search_volume || 0));
  if (!rows.length) return null;
  return ['Category search demand (Google Ads, monthly):',
    ...rows.map(r => `  · ${r.keyword}: ${num(r.search_volume)}/mo${r.competition ? ` · competition ${r.competition}` : ''}`)].join('\n');
}

// ---- Windsor.ai --------------------------------------------------------------
async function windsorFetch(fields, datePreset = 'last_28d', opts = {}) {
  // Per-connector endpoint only (never the workspace-wide /all, which mixed
  // every client's accounts into one total). Defaults to Search Console.
  if (typeof fields === 'string') fields = fields.split(',');
  const r = await W.request(opts.datasource || 'searchconsole', fields.filter(f => !['datasource', 'source', 'date'].includes(f)), { preset: datePreset, accounts: opts.accounts, timeoutMs: opts.timeoutMs || 120000 });
  if (!r.ok) throw new Error(r.error || r.code);
  return r.rows;
}
function windsorSummary(rows) {
  if (!rows || !rows.length) return null;
  const bySource = {};
  for (const r of rows) {
    const s = r.source || r.datasource || 'unknown';
    const b = bySource[s] || (bySource[s] = { sessions: 0, clicks: 0, impressions: 0, spend: 0 });
    b.sessions += Number(r.sessions || 0);
    b.clicks += Number(r.clicks || 0);
    b.impressions += Number(r.impressions || 0);
    b.spend += Number(r.spend || r.cost || 0);
  }
  const lines = ['Connected analytics (Windsor.ai, last 28 days):'];
  for (const [s, b] of Object.entries(bySource)) {
    lines.push(`  · ${s}: ${num(b.sessions)} sessions, ${num(b.clicks)} clicks, ${num(b.impressions)} impressions${b.spend ? `, spend ${num(Math.round(b.spend))}` : ''}`);
  }
  return lines.join('\n');
}

// ---- Ahrefs ------------------------------------------------------------------
// The search side of Quora reach. Every read is wrapped so a quota error or a
// bad key degrades this section to nothing rather than failing the whole run.
const fmtNum = v => (v === 0 || v ? Number(v).toLocaleString() : '?');

// A community's SEARCH footprint, which is a different and often larger measure
// of its reach than its subscriber count.
async function ahrefsCommunityFootprints(subs, country, limit = 5) {
  const out = [];
  for (const sub of (subs || []).slice(0, limit)) {
    try {
      const ref = require('./qref').asRef(sub);
      const f = await ahrefs.communitySearchFootprint(ref.name, ref.kind, country);
      if (f && (f.orgTraffic || f.orgKeywords)) out.push(f);
    } catch { /* one community failing must not lose the others */ }
  }
  if (!out.length) return null;
  const lines = ['Community SEARCH footprint (Ahrefs — organic traffic these Topics and Spaces pull from Google, which is separate from their follower count and is where most Quora reach originates):'];
  for (const f of out) {
    lines.push(`  · ${f.kind === 'space' ? 'Space' : 'Topic'} ${f.community}: ${fmtNum(f.orgTraffic)} organic visits/mo across ${fmtNum(f.orgKeywords)} ranking keywords`);
  }
  return lines.join('\n');
}

// The threads inside a community that are still pulling search traffic — the
// evergreen assets a strategy can target, add to, or try to be cited in.
async function ahrefsEvergreenAnswers(sub, country, limit = 10) {
  try {
    const ref = require('./qref').asRef(sub);
    const pages = await ahrefs.communityTopPages(ref.name, ref.kind, country, limit);
    if (!pages.length) return null;
    const _r = require('./qref').asRef(sub);
    const lines = [`Evergreen answers in ${require('./qref').label(_r)} (Ahrefs — the question pages still earning search traffic years after they were answered):`];
    for (const p of pages) {
      lines.push(`  · ${fmtNum(p.traffic)} visits/mo · ${fmtNum(p.keywords)} keywords · "${p.topKeyword}" (${fmtNum(p.topVolume)}/mo) — ${p.url}`);
    }
    return lines.join('\n');
  } catch { return null; }
}

// Who owns the SERP for a category query, and how much of it Quora already holds.
async function ahrefsSerp(keyword, country) {
  try {
    const r = await ahrefs.serp(keyword, country);
    if (!r || !r.rows.length) return null;
    const lines = [`SERP — "${keyword}" (Ahrefs, ${country.toUpperCase()}): ${r.quoraCount} of the top ${r.rows.length} results are Quora`];
    for (const row of r.rows.slice(0, 12)) {
      lines.push(`  · #${row.position}${row.quora ? ' [QUORA]' : ''} DR ${row.dr ?? '?'} · ${fmtNum(row.traffic)} visits/mo · ${row.title.slice(0, 90)} — ${row.url}`);
    }
    return lines.join('\n');
  } catch { return null; }
}

// Does Quora already link to this brand? Existing links mean existing
// conversation — the cheapest thing a strategy can build on.
async function ahrefsQuoraLinks(target, label) {
  try {
    const r = await ahrefs.quoraBacklinks(target);
    if (!r) return null;
    if (!r.quora) return `Quora → ${label} links (Ahrefs): none found among the top ${r.totalRefDomains} referring domains — Quora is not currently linking to ${label}.`;
    const d = r.quora;
    return `Quora → ${label} links (Ahrefs): ${fmtNum(d.links)} link(s) from quora.com (${fmtNum(d.dofollow)} dofollow), first seen ${d.firstSeen || '?'}, last seen ${d.lastSeen || '?'}. Quora is already sending signal to ${label}.`;
  } catch { return null; }
}

// Authority context — what a Quora mention or link is worth to each player.
async function ahrefsAuthority(brandUrl, competitors, country) {
  const rows = [];
  const add = async (target, label) => {
    if (!target) return;
    try {
      const [dr, m] = await Promise.all([
        ahrefs.domainRating(target).catch(() => null),
        ahrefs.metrics(target, country).catch(() => null)
      ]);
      if (dr || m) rows.push(`  · ${label} (${(dr && dr.domain) || ahrefs.hostOf(target)}): DR ${dr && dr.dr != null ? dr.dr : '?'} · ${fmtNum(m && m.orgTraffic)} organic visits/mo · ${fmtNum(m && m.orgKeywords)} keywords`);
    } catch { /* skip */ }
  };
  await add(brandUrl, 'Brand');
  // Competitors are names, not domains, on this brief — only resolvable ones
  // are looked up, and a name that is not a domain is skipped rather than guessed.
  for (const c of (competitors || []).slice(0, 3)) {
    if (/\./.test(String(c))) await add(c, c);
  }
  if (!rows.length) return null;
  return ['Domain authority (Ahrefs — what a Quora link or mention is worth to each player):', ...rows].join('\n');
}

// ---- assembled context -------------------------------------------------------
const cache = new Map();   // `${id}:${updated_at}` → { text, sources }

async function gatherContext(project, progress = () => {}) {
  if (!configured()) return { text: '', sources: [] };
  const ck = `${project.id}:${project.updated_at || ''}`;
  if (cache.has(ck)) return cache.get(ck);

  const parts = [], sources = [];
  const brand = project.brand;
  const cat = project.category || '';
  const loc = locationCode(project.geography);

  // 1) The brand's own and its competitors' presence on Quora.
  if (quora.hasAccess() || hasApify()) {
    try {
      progress(19, `Reading Quora for "${brand}"…`);
      const s = await searchQuora(`${brand}${cat ? ` ${cat}` : ''}`);
      if (s) { parts.push(s); sources.push(`Quora — search: ${brand}`); }
    } catch { /* proceed */ }

    for (const c of (project.competitors || []).slice(0, 3)) {
      try {
        progress(21, `Reading Quora for ${c}…`);
        const s = await searchQuora(`${c}${cat ? ` ${cat}` : ''}`);
        if (s) { parts.push(s); sources.push(`Quora — search: ${c}`); }
      } catch { /* proceed */ }
    }

    // The communities the auto-discovery step identified for this brief.
    const subs = (project.quora_presence && project.quora_presence.communities) || [];
    for (const sub of subs.slice(0, 4)) {
      try {
        const _ref = require('./qref').asRef(sub);
        progress(23, `Reading ${require('./qref').label(_ref)}…`);
        const s = await scrapeCommunity(_ref.name, _ref.kind);
        if (s) { parts.push(s); sources.push(`Quora — ${require('./qref').label(_ref)}`); }
      } catch { /* proceed */ }
    }
  }

  // 2) Where Quora already ranks for this category in search.
  if (hasDFS() && cat) {
    try {
      progress(25, 'Checking where Quora ranks for the category…');
      const q = `best ${cat} quora`;
      const s = await quoraSerp(q, loc);
      if (s) { parts.push(s); sources.push(`DataForSEO — SERP: "${q}"`); }
      const v = await keywordVolumes([cat, `${cat} quora`, `best ${cat}`, `${brand} review`], loc);
      if (v) { parts.push(v); sources.push('DataForSEO — search volumes'); }
    } catch { /* proceed */ }
  }

  // 3) The search side of Quora reach — the half of the platform that arrives
  //    from Google rather than from the feed.
  if (hasAhrefs()) {
    const cc = ahrefs.countryCode(project.geography);
    const subs = (project.quora_presence && project.quora_presence.communities) || [];
    try {
      progress(24, 'Measuring the search footprint of each community…');
      const f = await ahrefsCommunityFootprints(subs, cc);
      if (f) { parts.push(f); sources.push('Ahrefs — community search footprint'); }
    } catch { /* proceed */ }
    if (subs[0]) {
      try {
        progress(25, `Finding the evergreen answers in ${require('./qref').label(subs[0])}…`);
        const t = await ahrefsEvergreenAnswers(subs[0], cc);
        if (t) { parts.push(t); sources.push(`Ahrefs — evergreen answers in ${require('./qref').label(subs[0])}`); }
      } catch { /* proceed */ }
    }
    if (cat) {
      try {
        progress(26, 'Checking how much of the category SERP Quora already holds…');
        for (const q of [`best ${cat}`, `${cat} quora`]) {
          const r = await ahrefsSerp(q, cc);
          if (r) { parts.push(r); sources.push(`Ahrefs — SERP: "${q}"`); }
        }
        const kw = await ahrefs.keywordOverview([cat, `best ${cat}`, `${cat} quora`, `${brand} review`], cc);
        if (kw.length) {
          parts.push(['Category keyword demand (Ahrefs):',
            ...kw.map(k => `  · ${k.keyword}: ${fmtNum(k.volume)}/mo · difficulty ${k.difficulty ?? '?'} · ${fmtNum(k.clicks)} clicks`)].join('\n'));
          sources.push('Ahrefs — keyword demand');
        }
      } catch { /* proceed */ }
    }
    if (project.url) {
      try {
        progress(27, 'Checking whether Quora already links to the brand…');
        const l = await ahrefsQuoraLinks(project.url, brand);
        if (l) { parts.push(l); sources.push('Ahrefs — Quora referring links'); }
      } catch { /* proceed */ }
      try {
        const a = await ahrefsAuthority(project.url, project.competitors, cc);
        if (a) { parts.push(a); sources.push('Ahrefs — domain authority'); }
      } catch { /* proceed */ }
    }
  }

  // 4) The brand's own connected analytics, if it has any.
  if (hasWindsor()) {
    try {
      progress(27, 'Reading connected analytics…');
      // Brand-scoped: only this brand's own accounts (pinned or matched), read per
      // connector with select_accounts — never the whole workspace's totals.
      const b = await W.block(project, 'last_28d');
      if (b.text) { parts.push(b.text); sources.push(`Windsor.ai — ${b.matchedAccounts.join(', ')}`); }
      else sources.push(`Windsor.ai: no connected account matches ${project.brand}:\n${b.routesText}`);
    } catch { /* proceed */ }
  }

  const result = { text: parts.join('\n\n'), sources };
  cache.set(ck, result);
  return result;
}

module.exports = {
  windsorSetPins: (b, m) => W.setPins(b, m),
  windsorAccounts: (o) => W.accounts(o), windsorBlock: (p, preset) => W.block(p, preset),
  hasApify, hasDFS, hasWindsor, hasAhrefs, configured, gatherContext,
  hasQuora: () => quora.hasAccess(), quoraStatus: () => quora.status(),
  dfsLogin, dfsPost, testDFS, testApify, ahrefsLogin: ahrefs.login, ahrefsPassword: ahrefs.password, testAhrefs: ahrefs.test,
  ahrefsCommunityFootprints, ahrefsSerp, ahrefsQuoraLinks,
  apifyRunSync, scrapeCommunity, searchQuora, quoraSerp, keywordVolumes,
  windsorFetch, windsorSummary, locationCode, actorFor, ACTORS, stripPrefix
};
