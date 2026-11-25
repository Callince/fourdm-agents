// The Brain — client for the companion scraping service.
//
// Talks to the Python Scrapy/Playwright service (default http://127.0.0.1:4791)
// over plain HTTP. It is the deep-crawl and JS-render arm of the research pass:
// where Apify owns the anti-bot open web, this owns exhaustive single-domain sweeps
// and pages the operator is allowed to scrape directly.
//
// Everything degrades: if the service is not running or a call fails, these return
// empty and the research pass carries on with Apify alone. The service being down
// never breaks a thought.
'use strict';
const http = require('http');
const { getSetting, setSetting } = require('./db');

const DEFAULT_URL = 'http://127.0.0.1:4791';
const baseUrl = () => (getSetting('scraper_url') || DEFAULT_URL).replace(/\/$/, '');
const enabled = () => getSetting('scraper_enabled') !== '0';   // default on (no-op if service is down)

// Cache the health probe: the research pass may ask "is the scraper up?" several
// times a run, and a dead port should fail fast, not add a socket wait each time.
let healthCache = { at: 0, value: null };

function request(path, body = null, timeoutMs = 190000) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(baseUrl() + path); } catch { return resolve({ error: 'bad scraper url' }); }
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: body ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      timeout: timeoutMs
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ error: 'bad response' }); } });
    });
    req.on('error', e => resolve({ error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    if (payload) req.write(payload);
    req.end();
  });
}

// Is the service reachable? Cached for 30s; returns the engine availability too.
async function available({ fresh = false } = {}) {
  if (!enabled()) return { ok: false, reason: 'disabled' };
  if (!fresh && Date.now() - healthCache.at < 30000 && healthCache.value) return healthCache.value;
  const h = await request('/health', null, 4000);
  const out = h && h.ok ? { ok: true, engines: h.engines, missing: h.missing } : { ok: false, reason: h?.error || 'unreachable' };
  healthCache = { at: Date.now(), value: out };
  return out;
}

// One page → clean main text. render:true uses Playwright for JS pages.
async function scrape(url, { render = false } = {}) {
  if (!enabled()) return { error: 'disabled' };
  return request('/scrape', { url, render }, 45000);
}

// A list of URLs, fetched in parallel — fast bulk retrieval of pages the research
// pass (or Apify) already discovered.
async function fetchMany(urls, { render = false, concurrency = 8 } = {}) {
  if (!enabled() || !urls?.length) return { pages: [] };
  return request('/fetch_many', { urls, render, concurrency }, 120000);
}

// Deep same-domain BFS crawl via the Scrapy spider.
async function crawl(url, { maxPages = 25, maxDepth = 2, sameDomain = true } = {}) {
  if (!enabled()) return { error: 'disabled', pages: [] };
  return request('/crawl', { url, max_pages: maxPages, max_depth: maxDepth, same_domain: sameDomain }, 190000);
}

// Compile crawled/scraped pages into an evidence block the regions can reason over,
// bounded so it never becomes the wall the input-standardiser exists to remove.
function toEvidence(pages, { maxChars = 24000 } = {}) {
  const good = (pages || []).filter(p => p && p.text && !p.error);
  if (!good.length) return '';
  let out = '', used = 0;
  for (const p of good) {
    const chunk = `--- ${p.title || p.url} (${p.url}) ---\n${p.text}`;
    if (used + chunk.length > maxChars) { out += `\n[+${good.length} pages, truncated to fit]`; break; }
    out += (out ? '\n\n' : '') + chunk; used += chunk.length;
  }
  return out;
}

function settings() {
  return { url: baseUrl(), enabled: enabled() };
}
function save(b = {}) {
  if (b.url !== undefined) setSetting('scraper_url', String(b.url).trim() || DEFAULT_URL);
  if (b.enabled !== undefined) setSetting('scraper_enabled', b.enabled ? '1' : '0');
  healthCache = { at: 0, value: null };
  return settings();
}

module.exports = { available, scrape, fetchMany, crawl, toEvidence, settings, save, DEFAULT_URL };
