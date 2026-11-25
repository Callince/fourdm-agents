// Results pages for the whole app — fetched by the Python SERP module
// (probe/serp_dfs.py) from DataForSEO, never scraped. One request shape
// (mobile = Android), one on-disk cache (data/serpcache.json, 12 h; historical
// data/serphist.json, 30 days), and the same page shaping as before
// (organic, on-screen elements incl. carousels and local packs, features, PAA).
const fs = require('fs');
const os = require('os');
const path = require('path');
const probe = require('./probe');
const keys = require('./keys');
const db = require('../db');

const LIVE_CACHE = path.join(db.DATA_DIR, 'serpcache.json');
const HIST_CACHE = path.join(db.DATA_DIR, 'serphist.json');
// The same key the Python module uses, so results can be matched to jobs.
const jobKey = (j, loc, lang) => `${j.device || 'mobile'}|${j.location_name || j.location_code || loc}|${j.language || lang || 'en'}|${j.depth || 20}|${j.keyword}`;

async function call(input, { onLine, cancel, timeoutMs = 30 * 60e3 } = {}) {
  const c = keys.dfsCreds();
  if (!c) throw new Error('DataForSEO is not configured — results pages need it.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seoaudit-serp-'));
  const inF = path.join(dir, 'in.json'), outF = path.join(dir, 'out.json');
  fs.writeFileSync(inF, JSON.stringify(input));
  try {
    const store = require('./store');
    // Raw responses are kept by the Python module; each one becomes an ingestion_run.
    const line = l => {
      if (l && l.raw) return store.ingestFile({ source: input.mode === 'historical' ? 'dfs:historical_serps' : 'dfs:serp', endpoint: l.endpoint, params: l.params, uri: l.raw, bytes: l.bytes, cost: Number(l.cost) || 0, ok: l.status === 20000 });
      if (onLine) onLine(l);
    };
    const r = await probe.run('serp_dfs.py', ['--input', inF, '--out', outF], { onLine: line, cancel, timeoutMs, env: { DFS_LOGIN: c.login, DFS_PASSWORD: c.password, SA_RAW_DIR: path.join(db.DATA_DIR, 'raw') } });
    let res = null; try { res = JSON.parse(fs.readFileSync(outF, 'utf8')); } catch { /* none */ }
    if (!res) throw new Error(`SERP module failed: ${(r.stderr || '').split('\n').filter(Boolean).slice(-2).join(' | ')}`);
    return res;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// jobs: [{keyword, location_name?, device?, depth?}] → array of shaped pages
// (or {error}) in the same order.
async function live(jobs, { loc = 2356, lang = 'en', onLine, cancel } = {}) {
  if (!jobs.length) return [];
  const res = await call({ mode: 'live', jobs, location_code: loc, language: lang, cache: LIVE_CACHE, ttl_h: 3, workers: 30 }, { onLine, cancel });
  const http = require('./http');
  const out = jobs.map(j => res.results[jobKey(j, loc, lang)] || { error: 'no result' });
  for (const r of out) if (!r.error) http.count('live Google pages', !!r.cached, r.cached && r.fetched_at ? Date.now() - new Date(r.fetched_at) : 0);
  return out;
}
async function liveOne(keyword, opts = {}) {
  const [r] = await live([{ keyword, device: opts.device || 'mobile', depth: opts.depth || 20, ...(opts.location_name ? { location_name: opts.location_name } : {}) }], opts);
  return r && !r.error ? r : null;
}
// keywords → {keyword: [{date, serp}]}
async function historical(keywords, { loc = 2356, lang = 'en', from, to, onLine, cancel } = {}) {
  if (!keywords.length) return {};
  // Past pages never change: stored snapshots are reused for a year.
  const res = await call({ mode: 'historical', keywords, location_code: loc, language: lang, date_from: from, date_to: to, cache: HIST_CACHE, ttl_h: 24 * 365, workers: 10 }, { onLine, cancel });
  return res.results || {};
}

module.exports = { live, liveOne, historical, jobKey, LIVE_CACHE };
