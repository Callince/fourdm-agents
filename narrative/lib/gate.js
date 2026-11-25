// Compliance gate + polite fetcher (spec 4.1, 7.2 layer 2).
// Every outbound request passes here: ToS register check, robots.txt (cached per
// host, longest-match Allow/Disallow, crawl-delay honoured), per-host pacing with
// concurrency 1, conditional requests, back-off on 429/503. An honest user agent
// with a contact URL — no disguise, no rotation. Hosts that refuse are logged and
// routed to licensing, never retried around.
import { q, now, getSetting, setSetting } from './db.js';

export const BOT = 'NarrativeAI';
export const UA = `${BOT}/1.0 (+https://fourdm.com/narrative-bot; narrative intelligence; contact bharath@fourdm.com)`;

const robots = new Map();      // host -> { rules, delay, at, status }
const hostState = new Map();   // host -> { next, chain, backoffUntil, fails }
const etags = new Map();       // url -> { etag, modified, body }
const DEFAULT_GAP = 2000;      // one request every 2 s per host (spec 4.1)
const API_GAP = { 'api.gdeltproject.org': 5500, 'mastodon.social': 1100 };

// Hosts we will never fetch, whatever robots says (spec 4.3 policy).
const BLOCK = [/(^|\.)facebook\.com$/, /(^|\.)instagram\.com$/, /(^|\.)linkedin\.com$/, /(^|\.)tiktok\.com$/,
  /(^|\.)x\.com$/, /(^|\.)twitter\.com$/, /(^|\.)whatsapp\.com$/, /(^|\.)snapchat\.com$/];
const blocked = (host) => BLOCK.some((r) => r.test(host));

function parseRobots(txt) {
  // Collect groups; pick the group for our bot, else '*'.
  const groups = []; let cur = null; let lastWasAgent = false;
  for (let line of txt.split(/\r?\n/)) {
    line = line.replace(/#.*/, '').trim(); if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue;
    }
    lastWasAgent = false; if (!cur) continue;
    if (key === 'allow' || key === 'disallow') cur.rules.push({ allow: key === 'allow', path: val });
    else if (key === 'crawl-delay') cur.delay = parseFloat(val) || null;
  }
  const me = BOT.toLowerCase();
  const g = groups.find((x) => x.agents.some((a) => a !== '*' && me.includes(a))) || groups.find((x) => x.agents.includes('*'));
  return g ? { rules: g.rules.filter((r) => r.path !== '' || !r.allow), delay: g.delay } : { rules: [], delay: null };
}

function ruleMatches(path, pattern) {
  if (pattern === '') return false;
  const anchored = pattern.endsWith('$');
  const re = '^' + pattern.replace(/\$$/, '').replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + (anchored ? '$' : '');
  return new RegExp(re).test(path);
}

export function robotsAllows(rules, path) {
  let best = null;
  for (const r of rules) {
    if (!ruleMatches(path, r.path)) continue;
    const len = r.path.replace(/[*$]/g, '').length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

// At most this many connections open at once across all hosts. Firing every
// feed together overloads the local network and reads as failures (measured:
// 85 of 150 sources failed at full concurrency, 46 of those worked in batches).
export const MAX_CONNECTIONS = 16;
let open = 0; const waiting = [];
// Live story crawls jump the queue ahead of background feed polling.
const acquire = (high) => (open < MAX_CONNECTIONS ? (open++, Promise.resolve()) : new Promise((r) => (high ? waiting.unshift(r) : waiting.push(r))));
const release = () => { const next = waiting.shift(); if (next) next(); else open--; };
export const gateLoad = () => ({ open, waiting: waiting.length });

async function loadRobots(origin, host) {
  const c = robots.get(host);
  if (c && now() - c.at < 6 * 3600e3) return c;
  let entry = { rules: [], delay: null, at: now(), status: 'none' };
  await acquire(true);
  try {
    // 20 s: some hosts answer slowly (GDELT's API takes about 11 s to return its robots.txt 404); one retry on a timeout.
    const get = () => fetch(origin + '/robots.txt', { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    const r = await get().catch((e) => (e?.name === 'TimeoutError' ? get() : Promise.reject(e)));
    if (r.status >= 200 && r.status < 300) {
      const txt = await r.text();
      entry = { ...parseRobots(txt), sitemaps: [...txt.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]), at: now(), status: 'ok' };
    }
    else if (r.status === 401 || r.status === 403) entry = { rules: [{ allow: false, path: '/' }], delay: null, at: now(), status: 'forbidden' };
    else entry.status = 'absent';      // 404 etc: no restrictions
  } catch {
    // Could not read the rules. The last rules read from this host in the past 30 days stand in (as large crawlers do
    // when robots.txt is briefly unreachable; GDELT's API often takes longer than any sensible limit to answer it);
    // with none known, the host is treated as closed and asked again in a minute, never as open.
    const known = getSetting('robots:' + host, null);
    entry = known && now() - known.at < 30 * 86400e3
      ? { rules: known.rules, delay: known.delay ?? null, sitemaps: known.sitemaps || [], at: now() - 6 * 3600e3 + 10 * 60e3, status: known.status + ' (last known)' }
      : { rules: [{ allow: false, path: '/' }], delay: null, at: now() - 6 * 3600e3 + 60e3, status: 'unreachable' };
  } finally { release(); }
  // Rules read successfully are remembered for that fallback.
  if (entry.status === 'ok' || entry.status === 'absent' || entry.status === 'forbidden') setSetting('robots:' + host, { rules: entry.rules, delay: entry.delay, sitemaps: entry.sitemaps || [], status: entry.status, at: now() });
  robots.set(host, entry);
  q('UPDATE sources SET robots=? WHERE host=?').run(entry.status, host);
  return entry;
}

// Sitemaps a host lists in robots.txt (news sitemaps give an outlet's last 48 hours).
export async function robotsSitemaps(origin) {
  const host = new URL(origin).hostname.toLowerCase();
  if (blocked(host)) return [];
  return (await loadRobots(new URL(origin).origin, host)).sitemaps || [];
}

const log = (host, url, decision, status = 0, ms = 0) =>
  q('INSERT INTO fetch_log(ts,host,url,decision,status,ms) VALUES(?,?,?,?,?,?)').run(now(), host, url.slice(0, 500), decision, status, ms);

export async function check(url) {
  let u; try { u = new URL(url); } catch { return { ok: false, reason: 'bad-url' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'protocol' };
  const host = u.hostname.toLowerCase();
  if (blocked(host)) return { ok: false, reason: 'policy: platform prohibits automated collection' };
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return { ok: false, reason: 'private address' };
  const rb = await loadRobots(u.origin, host);
  if (!robotsAllows(rb.rules, u.pathname + u.search)) return { ok: false, reason: rb.status === 'unreachable' ? 'the site did not answer (its robots.txt could not be read, so it is not fetched)' : 'robots.txt disallows', host };
  return { ok: true, host, delay: rb.delay };
}

// Serialise requests per host and space them. Different hosts run in parallel.
function schedule(host, gap, fn, high = false) {
  const st = hostState.get(host) || { next: 0, chain: Promise.resolve(), backoffUntil: 0, fails: 0 };
  hostState.set(host, st);
  const run = st.chain.then(async () => {
    const wait = Math.max(st.next, st.backoffUntil) - now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    await acquire(high);
    try { return await fn(st); } finally { release(); st.next = now() + gap; }
  });
  st.chain = run.catch(() => {});
  return run;
}

export async function politeFetch(url, { timeout = 10000, accept, maxBytes = 2_500_000, conditional = true, gap, priority } = {}) {
  const c = await check(url);
  if (!c.ok) { log(c.host || '', url, 'refused: ' + c.reason); return { ok: false, refused: true, reason: c.reason, status: 0 }; }
  const host = c.host;
  const spacing = gap ?? Math.max(API_GAP[host] || DEFAULT_GAP, (c.delay || 0) * 1000);
  const st0 = hostState.get(host);
  if (st0 && st0.backoffUntil - now() > 30000) { log(host, url, 'skipped: backing off'); return { ok: false, status: 429, reason: 'host asked us to slow down' }; }
  return schedule(host, spacing, async (st) => {
    const t0 = now();
    const headers = { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' };
    if (accept) headers.Accept = accept;
    const prev = conditional ? etags.get(url) : null;
    if (prev?.etag) headers['If-None-Match'] = prev.etag;
    if (prev?.modified) headers['If-Modified-Since'] = prev.modified;
    try {
      const r = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
      const ms = now() - t0;
      if (r.status === 304 && prev) { log(host, url, 'not-modified', 304, ms); return { ok: true, status: 304, text: prev.body, url: r.url, notModified: true }; }
      if (r.status === 429 || r.status === 503) {
        st.fails++; const ra = parseInt(r.headers.get('retry-after') || '0', 10);
        st.backoffUntil = now() + Math.min(600e3, (ra > 0 ? ra * 1000 : 0) || 5000 * 2 ** st.fails);
        log(host, url, 'backoff', r.status, ms); return { ok: false, status: r.status, reason: 'rate limited by host' };
      }
      // A redirect could land on another host: re-check the final URL.
      if (r.url && new URL(r.url).hostname !== host) {
        const c2 = await check(r.url);
        if (!c2.ok) { log(host, url, 'refused after redirect: ' + c2.reason); return { ok: false, refused: true, reason: c2.reason, status: 0 }; }
      }
      const reader = r.body?.getReader(); let size = 0; const chunks = [];
      if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > maxBytes) { reader.cancel(); break; } chunks.push(value); }
      const text = Buffer.concat(chunks.map((x) => Buffer.from(x))).toString('utf8');
      st.fails = 0;
      log(host, url, r.ok ? 'fetched' : 'error', r.status, ms);
      if (r.ok && conditional) {
        const etag = r.headers.get('etag'), modified = r.headers.get('last-modified');
        if (etag || modified) { etags.set(url, { etag, modified, body: text }); if (etags.size > 3000) etags.delete(etags.keys().next().value); }
      }
      return { ok: r.ok, status: r.status, text, url: r.url || url, type: r.headers.get('content-type') || '' };
    } catch (e) {
      log(host, url, 'error: ' + (e.name === 'TimeoutError' ? 'timeout' : e.message), 0, now() - t0);
      return { ok: false, status: 0, reason: e.name === 'TimeoutError' ? 'timeout' : e.message };
    }
  }, priority === 'high');
}

export function gateStats(sinceMs = 3600e3) {
  const rows = q(`SELECT decision, COUNT(*) n FROM fetch_log WHERE ts>? GROUP BY decision`).all(now() - sinceMs);
  const refusedHosts = q(`SELECT host, decision, COUNT(*) n, MAX(ts) last FROM fetch_log WHERE decision LIKE 'refused%' GROUP BY host, decision ORDER BY last DESC LIMIT 40`).all();
  return { decisions: rows, refusedHosts };
}
