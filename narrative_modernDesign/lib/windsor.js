// Windsor.ai: keys that open every account already connected on the agency's Windsor workspaces, so a
// brand's own pages, reviews, Search Console and GA4 need no developer app and no sign-in here. This is a
// layer ON TOP of public collection: the story's public social scrape runs for every subject as before, and
// what Windsor reads is merged into it (lib/scorecard.js mergeOwned), never a replacement for it.
//
//   facebook_organic   Facebook Page posts and the comments on them
//   instagram          Instagram posts and the comments on them
//   linkedin_organic   LinkedIn company posts
//   youtube            the channel's videos (Windsor passes no comment text)
//   google_my_business Google Business Profile reviews, stars and owner replies
//   searchconsole      searches for the brand's name, per day (read when a scorecard runs)
//   googleanalytics4   sessions per day and the sites that referred them (read when a scorecard runs)
//
// What the live API does, measured (see also perfaudit/agents/windsor.js):
//   - Ask one connector at a time (connectors.windsor.ai/<connector>), never /all: one field another
//     connector rejects fails a whole /all call.
//   - select_accounts is honoured server-side as bare ids, comma-separated. A workspace holds every
//     client's accounts, so nothing is ever read unscoped.
//   - filter is honoured server-side: Search Console asked for queries containing the brand returns only those.
//   - An unknown field comes back as code 'unknown_field' with "x -> y" corrections; they are applied once.
//   - A connector with nothing attached answers 'no_accounts_configured' with a connect_url: that is
//     "not connected", never "zero".
import { createHash, randomBytes } from 'node:crypto';
import { cred } from './llm.js';
import { q, now, getSetting, setSetting } from './db.js';

const BASE = 'https://connectors.windsor.ai';

// Windsor connector → the kind of connection it becomes here.
export const WINDSOR = {
  facebook_organic: { kind: 'facebook', label: 'Facebook Pages' },
  instagram: { kind: 'instagram', label: 'Instagram accounts' },
  linkedin_organic: { kind: 'linkedin', label: 'LinkedIn company pages' },
  youtube: { kind: 'youtube', label: 'YouTube channels' },
  google_my_business: { kind: 'gbp', label: 'Google Business Profile locations' },
  searchconsole: { kind: 'gsc', label: 'Search Console sites' },
  googleanalytics4: { kind: 'ga4', label: 'GA4 properties' },
};
export const connectorOf = (kind) => Object.keys(WINDSOR).find((k) => WINDSOR[k].kind === kind);
// Kinds read only when a scorecard runs: numbers, not mentions.
export const METRIC_KINDS = ['gsc', 'ga4'];

// ---------- Windsor accounts (keys). An agency may hold several: one per business unit, or a client's own.
// 'main' is the key saved as windsor_api_key (Settings or the shared store); others are added on Settings or
// Connections and kept like every other key, in the local database. Every imported account remembers which
// Windsor account it came from, and every pull checks that it is still there before reading.
const LIST = 'windsor_workspaces';
export function workspaces() {
  const out = [];
  const main = cred('windsor_api_key');
  if (main) out.push({ id: 'main', label: getSetting('windsor_label:main') || 'Main Windsor account', key: main, local: !!getSetting('cred:windsor_api_key') });
  for (const w of getSetting(LIST) || []) { const key = getSetting('cred:windsor_key:' + w.id); if (key) out.push({ id: w.id, label: w.label, key, local: true }); }
  return out;
}
export const windsorReady = () => workspaces().length > 0;
export const maskKey = (k) => (k ? '…' + String(k).slice(-4) : '');
export function addWorkspace(label, key) {
  key = String(key || '').trim(); label = String(label || '').trim().slice(0, 60);
  if (!key) throw new Error('Paste the Windsor API key.');
  if (workspaces().some((w) => w.key === key)) throw new Error('That key is already added.');
  if (!workspaces().length) { setSetting('cred:windsor_api_key', key); if (label) setSetting('windsor_label:main', label); return 'main'; }
  const id = 'k' + randomBytes(4).toString('hex');
  setSetting(LIST, [...(getSetting(LIST) || []), { id, label: label || 'Windsor account ' + ((getSetting(LIST) || []).length + 2) }]);
  setSetting('cred:windsor_key:' + id, key);
  return id;
}
export function updateWorkspace(id, { label, key } = {}) {
  if (id === 'main') { if (label != null) setSetting('windsor_label:main', String(label).trim().slice(0, 60) || null); if (key) setSetting('cred:windsor_api_key', String(key).trim()); }
  else {
    const list = getSetting(LIST) || []; const w = list.find((x) => x.id === id); if (!w) throw new Error('No such Windsor account.');
    if (label != null) { w.label = String(label).trim().slice(0, 60) || w.label; setSetting(LIST, list); }
    if (key) setSetting('cred:windsor_key:' + id, String(key).trim());
  }
  found.delete(id);
}
// Removing a key does not remove the accounts imported through it: each is looked up in the remaining keys
// on its next pull, and marked if none of them holds it.
export function removeWorkspace(id) {
  if (id === 'main') {
    if (!getSetting('cred:windsor_api_key')) throw new Error('This key comes from the shared key store (~/.config/fourdm/connectors.json); remove it there.');
    setSetting('cred:windsor_api_key', null); setSetting('windsor_label:main', null);
  } else { setSetting(LIST, (getSetting(LIST) || []).filter((x) => x.id !== id)); setSetting('cred:windsor_key:' + id, null); }
  found.delete(id);
}

const ymd = (t) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);
function corrections(msg) { const m = {}; for (const x of String(msg || '').matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)) m[x[1]] = x[2]; return m; }
function unknown(msg) { const m = String(msg || '').match(/Unexpected field\(s\):\s*\{([^}]*)\}/i); return m ? m[1].split(',').map((s) => s.replace(/['"\s]/g, '')).filter(Boolean) : []; }

// One call, with one Windsor account's key (ws; the first account when not given).
// Throws with .code ('no_key', 'no_accounts_configured', 'unauthorized', ...) and .connectUrl.
export async function windsorGet(connector, fields, { ws, from, to, preset, accounts, filter, timeoutMs = 180000 } = {}, retried = false) {
  const all = workspaces(); const w = ws ? all.find((x) => x.id === ws) : all[0];
  if (!w) throw Object.assign(new Error(ws && all.length ? 'That Windsor account’s key was removed.' : 'Add a Windsor.ai API key in Settings first.'), { code: 'no_key' });
  const p = new URLSearchParams({ api_key: w.key, fields: fields.join(',') });
  if (from && to) { p.set('date_from', from); p.set('date_to', to); } else p.set('date_preset', preset || 'last_30d');
  if (accounts?.length) p.set('select_accounts', accounts.join(','));
  if (filter) p.set('filter', JSON.stringify(filter));
  const r = await fetch(`${BASE}/${connector}?${p}`, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  if (!j) throw Object.assign(new Error(`Windsor ${connector}: HTTP ${r.status}, unreadable answer`), { code: 'bad_response', status: r.status });
  if (j.error) {
    if (j.code === 'unknown_field' && !retried) {
      const fix = corrections(j.error); const bad = new Set(unknown(j.error));
      const next = [...new Set(fields.map((f) => fix[f] || (bad.has(f) ? null : f)).filter(Boolean))];
      if (next.length && next.join() !== fields.join()) return windsorGet(connector, next, { ws, from, to, preset, accounts, filter, timeoutMs }, true);
    }
    const msg = j.code === 'unauthorized' ? `Windsor did not accept the key for “${w.label}”.` : j.code === 'no_accounts_configured' ? 'No account is connected to this on Windsor.' : String(j.error).slice(0, 300);
    throw Object.assign(new Error(msg), { code: j.code || 'error', status: r.status, connectUrl: j.details?.connect_url || null });
  }
  return Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : [];
}

// ---------- Which client accounts each Windsor account holds, per connector (cheap calls: no dates, no breakdown)
// Measured: facebook_organic returns NO rows for account fields alone (it needs a page metric), and
// Instagram's account_name is the bare username, so its display name is asked for too.
const DISCOVER_EXTRA = { facebook_organic: ['page_follows'], instagram: ['name'] };
const found = new Map(); // ws id → { at, connectors, error, code }
async function discoverOne(w) {
  try {
    const connectors = await Promise.all(Object.entries(WINDSOR).map(async ([connector, d]) => {
      try {
        const rows = await windsorGet(connector, ['account_id', 'account_name', ...(DISCOVER_EXTRA[connector] || [])], { ws: w.id, preset: 'last_90d', timeoutMs: 90000 });
        const by = new Map();
        for (const x of rows) { const id = String(x.account_id || '').trim(); if (!id || by.has(id)) continue;
          const user = String(x.account_name || '').trim(), disp = String(x.name || '').trim();
          by.set(id, { id, name: disp && user && disp.toLowerCase() !== user.toLowerCase() ? `${disp} (${user})` : disp || user || id }); }
        return { connector, ...d, connected: true, accounts: [...by.values()].sort((a, b) => a.name.localeCompare(b.name)) };
      } catch (e) {
        if (e.code === 'unauthorized') throw e;
        return { connector, ...d, connected: false, accounts: [], code: e.code, error: e.message, connectUrl: e.connectUrl };
      }
    }));
    return { at: now(), connectors };
  } catch (e) { return { at: now(), connectors: [], error: e.message, code: e.code }; }
}
// Every Windsor account with what it holds. maxAge: how old a cached listing may be.
export async function discoverWindsor({ force = false, maxAge = 10 * 60e3 } = {}) {
  const ws = workspaces();
  for (const id of [...found.keys()]) if (!ws.some((w) => w.id === id)) found.delete(id);
  await Promise.all(ws.map(async (w) => { const f = found.get(w.id); if (force || !f || now() - f.at > maxAge) found.set(w.id, await discoverOne(w)); }));
  return ws.map((w) => ({ id: w.id, label: w.label, masked: maskKey(w.key), local: w.local, ...found.get(w.id) }));
}
export const forgetDiscovery = () => found.clear();
const holds = (d, connector, account) => !!d?.connectors?.find((c) => c.connector === connector)?.accounts.some((a) => a.id === String(account));

// The Windsor account to read a client account through: the one it was imported from while that still holds it,
// else whichever account holds it now (the connection is updated). Listings are trusted for six hours, and
// looked at again before giving up, so an account moved between Windsor accounts is followed.
export async function resolveWs(connector, account, preferred) {
  for (const maxAge of [6 * 3600e3, 0]) {
    const all = await discoverWindsor({ maxAge: maxAge || 1 });
    const pref = all.find((w) => w.id === preferred);
    if (pref && holds(pref, connector, account)) return pref.id;
    const other = all.find((w) => holds(w, connector, account));
    if (other) return other.id;
  }
  throw Object.assign(new Error(`None of the Windsor accounts in Settings holds ${WINDSOR[connector]?.label.replace(/s$/, '') || connector} ${account} any more.`), { code: 'not_found' });
}
async function wsForConnection(c) {
  const connector = connectorOf(c.kind);
  const ws = await resolveWs(connector, c.account, c.options?.ws);
  if (ws !== c.options?.ws && c.id) { c.options = { ...(c.options || {}), ws }; q('UPDATE connections SET options=? WHERE id=?').run(JSON.stringify(c.options), c.id); }
  return ws;
}

// ---------- Collection into owned_items (called by lib/owned.js for connections with provider 'windsor')
const anon = (s) => 'user:' + createHash('sha256').update('narrative:' + s).digest('hex').slice(0, 12);
const n = (v) => +v || 0;
const when = (v) => { if (!v) return NaN; const s = String(v); return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T12:00:00+05:30' : s.replace(/\+0000$/, 'Z')); };
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

export async function windsorCollect(c, since) {
  const connector = connectorOf(c.kind);
  const span = { ws: await wsForConnection(c), from: ymd(since), to: ymd(now()), accounts: [c.account] };
  const out = [];
  if (c.kind === 'facebook') {
    const posts = await windsorGet(connector, ['post_id', 'post_message', 'post_created_time', 'permalink_url', 'post_reactions_like_total', 'post_comments_total', 'post_activity_by_action_type_share'], span);
    const seen = new Set();
    for (const p of posts) { if (!p.post_id || seen.has(p.post_id)) continue; seen.add(p.post_id);
      out.push({ id: 'wfb:' + p.post_id, kind: 'post', platform: 'facebook', author: c.name, text: p.post_message, url: p.permalink_url, posted: when(p.post_created_time),
        engagement: n(p.post_reactions_like_total) + n(p.post_comments_total) + 2 * n(p.post_activity_by_action_type_share) }); }
    // Windsor does not say who wrote a Facebook comment. The Page's own answers sit in reply threads, so
    // replies are left out and only top-level comments count as people's voices.
    const cms = await windsorGet(connector, ['post_id', 'comment_id', 'comment_text', 'comment_timestamp', 'comment_like_count', 'comment_parent_id', 'permalink_url'], span).catch((e) => soft(c, e));
    for (const m of cms) if (m.comment_id && m.comment_text && (!m.comment_parent_id || m.comment_parent_id === m.post_id))
      out.push({ id: 'wfbc:' + m.comment_id, kind: 'comment', platform: 'facebook', parent: m.post_id ? 'wfb:' + m.post_id : null, author: anon(m.comment_id), text: m.comment_text, url: m.permalink_url, posted: when(m.comment_timestamp), engagement: n(m.comment_like_count) });
  } else if (c.kind === 'instagram') {
    const rows = await windsorGet(connector, ['account_name', 'media_id', 'media_caption', 'timestamp', 'media_permalink', 'media_like_count', 'media_comments_count', 'comment_id', 'comment_text', 'comment_timestamp', 'comment_username', 'comment_like_count'], span);
    const seen = new Set();
    for (const x of rows) {
      if (x.media_id && !seen.has(x.media_id)) { seen.add(x.media_id);
        out.push({ id: 'wig:' + x.media_id, kind: 'post', platform: 'instagram', author: c.name, text: x.media_caption, url: x.media_permalink, posted: when(x.timestamp), engagement: n(x.media_like_count) + n(x.media_comments_count) }); }
      // The account's own replies are not customers' voices.
      if (x.comment_id && x.comment_text && String(x.comment_username || '').toLowerCase() !== String(x.account_name || '').toLowerCase())
        out.push({ id: 'wigc:' + x.comment_id, kind: 'comment', platform: 'instagram', parent: x.media_id ? 'wig:' + x.media_id : null, author: anon(x.comment_username || x.comment_id), text: x.comment_text, url: x.media_permalink, posted: when(x.comment_timestamp), engagement: n(x.comment_like_count) });
    }
  } else if (c.kind === 'linkedin') {
    const rows = await windsorGet(connector, ['share_id', 'share_text', 'share_created_time', 'share_url', 'share_like_count', 'share_comment_count', 'share_count', 'share_impression_count'], span);
    const seen = new Set();
    for (const x of rows) { if (!x.share_id || seen.has(x.share_id)) continue; seen.add(x.share_id);
      out.push({ id: 'wli:' + x.share_id, kind: 'post', platform: 'linkedin', author: c.name, text: x.share_text, url: x.share_url, posted: when(x.share_created_time), engagement: n(x.share_like_count) + n(x.share_comment_count) + 2 * n(x.share_count), extra: { impressions: n(x.share_impression_count) } }); }
  } else if (c.kind === 'youtube') {
    const rows = await windsorGet(connector, ['videourl', 'video_title', 'video_description', 'published_at', 'video_view_count', 'video_like_count', 'video_comment_count'], span);
    const seen = new Set();
    for (const x of rows) { const u = x.videourl; if (!u || seen.has(u)) continue; seen.add(u);
      out.push({ id: 'wyt:' + createHash('sha1').update(u).digest('hex').slice(0, 14), kind: 'post', platform: 'youtube', author: c.name, text: [x.video_title, String(x.video_description || '').slice(0, 600)].filter(Boolean).join('. '), url: u, posted: when(x.published_at),
        engagement: n(x.video_like_count) + n(x.video_comment_count), extra: { views: n(x.video_view_count) } }); }
  } else if (c.kind === 'gbp') {
    const rows = await windsorGet(connector, ['review_id', 'review_comment', 'review_star_rating', 'review_create_time', 'review_reviewer', 'review_reply_comment', 'location_title', 'location_address_locality'], span);
    const seen = new Set();
    for (const x of rows) { if (!x.review_id || seen.has(x.review_id)) continue; seen.add(x.review_id);
      const t = when(x.review_create_time); if (t < since) continue;
      out.push({ id: 'wgbp:' + x.review_id, kind: 'review', platform: 'google reviews', author: anon(x.review_reviewer || x.review_id), text: x.review_comment || '', posted: t,
        rating: STARS[x.review_star_rating] || n(x.review_star_rating) || null, place: x.location_address_locality || c.options.place || null, engagement: 0, extra: { replied: !!x.review_reply_comment, location: x.location_title || c.name } }); }
  }
  return out;
}
function soft(c, e) { (c.soft ||= []).push(e.message); return []; }

// ---------- First-party numbers for a scorecard window: brand searches and site traffic
// names: the subject's names; hosts: outlets that wrote about it in the window (to mark referrals).
// gsc, ga4: accounts as { account, ws } (or bare ids, read through whichever Windsor account holds them).
export async function firstParty({ gsc = [], ga4 = [] }, W, names, hosts = new Set()) {
  const span = { from: ymd(W.from), to: ymd(Math.min(W.to ?? now(), now())) };
  // Each Windsor account is asked only for the client accounts it holds; the rows are summed afterwards.
  const groups = async (connector, list) => { const by = new Map();
    for (const x of list) { const a = typeof x === 'string' ? { account: x } : x; const ws = await resolveWs(connector, a.account, a.ws); by.set(ws, [...(by.get(ws) || []), a.account]); }
    return [...by]; };
  const pull = async (connector, gs, fields, extra = {}) => (await Promise.all(gs.map(([ws, accounts]) => windsorGet(connector, fields, { ...span, ...extra, ws, accounts })))).flat();
  const terms = [...new Set(names.map((s) => String(s).toLowerCase().trim()).filter((s) => s.length >= 3))];
  const isBrand = (qy) => { const s = String(qy || '').toLowerCase(); const c = s.replace(/[^a-z0-9]/g, ''); return terms.some((t) => s.includes(t) || c.includes(t.replace(/[^a-z0-9]/g, ''))); };
  const out = { search: null, traffic: null, notes: [] };
  const jobs = [];
  if (gsc.length && terms.length) jobs.push((async () => {
    const filter = terms.flatMap((t, i) => (i ? ['or', ['query', 'contains', t]] : [['query', 'contains', t]]));
    const gs = await groups('searchconsole', gsc);
    const [rows, site] = await Promise.all([
      pull('searchconsole', gs, ['date', 'query', 'clicks', 'impressions'], { filter }),
      pull('searchconsole', gs, ['date', 'clicks', 'impressions']).catch(() => []),
    ]);
    const day = new Map(), qs = new Map();
    for (const x of rows) { if (!isBrand(x.query)) continue;
      const d = day.get(x.date) || { date: x.date, impressions: 0, clicks: 0 }; d.impressions += n(x.impressions); d.clicks += n(x.clicks); day.set(x.date, d);
      const k = String(x.query).toLowerCase(); const v = qs.get(k) || { query: k, impressions: 0, clicks: 0 }; v.impressions += n(x.impressions); v.clicks += n(x.clicks); qs.set(k, v); }
    const siteClicks = site.reduce((a, x) => a + n(x.clicks), 0), siteImpr = site.reduce((a, x) => a + n(x.impressions), 0);
    const daily = [...day.values()].sort((a, b) => a.date.localeCompare(b.date));
    const tot = daily.reduce((a, d) => ({ impressions: a.impressions + d.impressions, clicks: a.clicks + d.clicks }), { impressions: 0, clicks: 0 });
    out.search = { daily, ...tot, siteClicks, siteImpressions: siteImpr, brandShareOfClicks: siteClicks ? tot.clicks / siteClicks : null, terms,
      queries: [...qs.values()].sort((a, b) => b.impressions - a.impressions).slice(0, 15), sites: gs.flatMap(([, a]) => a) };
  })().catch((e) => out.notes.push('Search Console: ' + e.message)));
  if (ga4.length) jobs.push((async () => {
    const gs = await groups('googleanalytics4', ga4);
    const [daily, src] = await Promise.all([pull('googleanalytics4', gs, ['date', 'sessions']), pull('googleanalytics4', gs, ['source', 'medium', 'sessions'])]);
    const day = new Map(); for (const x of daily) day.set(x.date, (day.get(x.date) || 0) + n(x.sessions));
    const ref = new Map();
    for (const x of src) { if (String(x.medium || '').toLowerCase() !== 'referral') continue; const s = String(x.source || '').toLowerCase().replace(/^www\./, ''); if (!s) continue; ref.set(s, (ref.get(s) || 0) + n(x.sessions)); }
    const covered = (s) => [...hosts].some((h) => h === s || h.endsWith('.' + s) || s.endsWith('.' + h));
    const referrals = [...ref].map(([source, sessions]) => ({ source, sessions, covered: covered(source) })).sort((a, b) => b.sessions - a.sessions);
    const ser = [...day].map(([date, sessions]) => ({ date, sessions })).sort((a, b) => a.date.localeCompare(b.date));
    out.traffic = { daily: ser, sessions: ser.reduce((a, d) => a + d.sessions, 0), referrals: referrals.slice(0, 20),
      fromCoverage: referrals.filter((r) => r.covered).reduce((a, r) => a + r.sessions, 0), properties: gs.flatMap(([, a]) => a) };
  })().catch((e) => out.notes.push('GA4: ' + e.message)));
  await Promise.all(jobs);
  return out;
}

// The daily series the analysis reads beside mention volume.
export function firstPartySeries(fp) {
  if (!fp) return null;
  const by = new Map();
  for (const d of fp.search?.daily || []) by.set(d.date, { date: d.date, brand_searches: d.impressions });
  for (const d of fp.traffic?.daily || []) by.set(d.date, { ...(by.get(d.date) || { date: d.date }), sessions: d.sessions });
  const s = [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
  return s.length ? s : null;
}

// A first guess at the brand an account belongs to, from its name: "SGR 777 Foods (sgr777food)" → "SGR 777 Foods",
// "https://komaki.in/" → "komaki", "Komaki Dealership - 2" → "Komaki Dealership". The user can change it.
export function brandGuess(name) {
  let s = String(name || '').trim();
  if (/^(https?:\/\/|sc-domain:)/i.test(s) || /^[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(s)) return s.replace(/^(https?:\/\/|sc-domain:)/i, '').replace(/^www\./, '').replace(/\/.*$/, '').split('.').slice(0, -1).pop() || s;
  s = s.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*[-–]\s*(ga4|\d+)\s*$/i, '').replace(/\s+(ga4|ad account|ad acc)$/i, '').trim();
  return s || String(name);
}
