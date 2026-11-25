// One HTTP helper for every connector: timeouts that actually fire, bounded
// retries on transient failures only, honest errors, and an optional DB cache.
const crypto = require('crypto');
const db = require('../db');

const TRANSIENT = /timeout|timed out|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ECONNREFUSED|socket hang up|fetch failed|network/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 90000, retries = 2, raw = false } = {}) {
  let last;
  for (let attempt = 0; attempt <= Math.max(retries, 4); attempt++) {
    try {
      const res = await fetch(url, {
        method, headers: { 'User-Agent': 'SEOplusplus/1.0', ...headers },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = await res.text();
      // 429 / 5xx are retried with back-off (Retry-After honoured); 4xx are not.
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {  // provider-side: bounded by `retries`
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 1500 * Math.pow(2, attempt));
        last = new Error(`HTTP ${res.status}`);
        continue;
      }
      if (raw) return { status: res.status, headers: Object.fromEntries(res.headers), text };
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
      return { status: res.status, ok: res.ok, json, text };
    } catch (e) {
      last = e;
      const msg = (e && (e.cause && e.cause.code)) || (e && e.message) || String(e);
      // DNS / connection failures are usually OUR network blinking, not the
      // provider refusing: wait longer (up to ~45 s total) before giving up.
      const network = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|socket hang up/i.test(msg);
      if (network && attempt < Math.max(retries, 4)) { await sleep(3000 * Math.pow(2, attempt)); continue; }
      if (attempt < retries && (TRANSIENT.test(msg) || e.name === 'TimeoutError' || e.name === 'AbortError')) {
        await sleep(1200 * Math.pow(2, attempt));
        continue;
      }
      throw new Error(`${new URL(url).hostname}: ${e.name === 'TimeoutError' ? `timed out after ${Math.round(timeoutMs / 1000)}s` : msg}`);
    }
  }
  throw last;
}

// Cached wrapper. `key` is hashed with the request so changing a parameter
// can never return another request's answer.
// Every reuse is counted (per source, with the age of the oldest copy used) so
// the dashboard can say exactly what was fetched now and what was reused.
const STATS = {};
const statsReset = () => { for (const k of Object.keys(STATS)) delete STATS[k]; };
const stats = () => JSON.parse(JSON.stringify(STATS));
function count(ns, hit, ageMs) {
  const s = STATS[ns] || (STATS[ns] = { fetched: 0, reused: 0, oldest_reused_h: 0 });
  if (hit) { s.reused++; s.oldest_reused_h = Math.max(s.oldest_reused_h, Math.round(ageMs / 36e5 * 10) / 10); } else s.fetched++;
}
async function cached(namespace, parts, ttlMs, fn) {
  const key = `${namespace}:${crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex')}`;
  let row = db.cacheGetRow ? db.cacheGetRow(key, ttlMs) : null;
  // An audit is an audit of TODAY: anything that can still change (TTL up to 8 days — PageSpeed,
  // DataForSEO, Apify, an open Search Console window) is reused within the day, never across it.
  // Facts that cannot change (closed periods, past snapshots) keep their long TTLs.
  if (row && ttlMs <= 8 * 864e5) { const m = new Date(); m.setHours(0, 0, 0, 0); if (row.at < m.getTime()) row = null; }
  const hit = row ? row.value : (db.cacheGetRow ? undefined : db.cacheGet(key, ttlMs));
  if (hit !== undefined) { count(namespace, true, row ? Date.now() - row.at : 0); return hit; }
  const value = await fn();
  count(namespace, false);
  // A failure ({ok:false}, e.g. a Windsor 502 or rate limit) is never cached: with the
  // 365-day TTL on closed periods it would hide that data from every later audit.
  if (value !== undefined && value !== null && value.ok !== false) db.cacheSet(key, value);
  return value;
}

// SSRF guard for URLs a public visitor supplies: refuse loopback, private, link-local
// (cloud metadata 169.254.169.254), CGNAT and IPv6 local/mapped addresses.
// ponytail: checks at resolve time; a DNS-rebinding race remains, acceptable here.
const dns = require('dns').promises, net = require('net');
const PRIVATE_V4 = /^(0|10|127)\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const isPrivate = ip => net.isIPv4(ip) ? PRIVATE_V4.test(ip) : /^(::1?|::ffff:.*|f[cd]..:.*|fe[89ab].:.*)$/i.test(ip);
async function assertPublic(url) {
  const x = new URL(url);
  if (!/^https?:$/.test(x.protocol)) throw new Error('Only http(s) addresses can be audited.');
  const h = x.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(h) ? [h] : (await dns.lookup(h, { all: true })).map(a => a.address);
  if (!ips.length || ips.some(isPrivate)) throw new Error(`${h} is not a public address.`);
}

// Content-Disposition for any file name. Node throws on non-Latin-1 header text (a brand's "–" did),
// so filename= gets a plain-ASCII copy and filename* (RFC 6266/5987) the real name, which browsers prefer.
const attachment = name => `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;

module.exports = { request, cached, sleep, stats, statsReset, count, assertPublic, isPrivate, attachment };
