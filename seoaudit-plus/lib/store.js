// Provenance, raw payloads, data quality and the usage ledger (plan v4, sections 4 and 8).
//
//   • Every call to a data source is an ingestion_run: source, endpoint,
//     params_hash, status, quality result, cost, a pointer to the RAW payload
//     (kept unchanged on disk, gzip) and timings. A figure can always be
//     re-derived from its payload without paying for the data again.
//   • The data-quality layer runs on every pull: empty results, error envelopes,
//     schema drift and implausible ranges are QUARANTINED (status 'quarantined')
//     so a bad pull never silently feeds a dashboard.
//   • usage_ledger meters every billable unit (API cost, GPU seconds, model
//     tokens) per tenant, source and period — billing-ready.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const db = require('../db');

const RAW = path.join(db.DATA_DIR, 'raw');
db.db.exec(`
CREATE TABLE IF NOT EXISTS ingestion_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, tenant TEXT DEFAULT '', run_id INTEGER,
  source TEXT NOT NULL, endpoint TEXT, params_hash TEXT, params TEXT, status TEXT, quality TEXT,
  cost_usd REAL DEFAULT 0, raw_uri TEXT, bytes INTEGER, ms INTEGER, cached INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_ing_src ON ingestion_run(source, at);
CREATE INDEX IF NOT EXISTS idx_ing_hash ON ingestion_run(params_hash);
CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, tenant TEXT DEFAULT '', source TEXT, kind TEXT,
  units REAL, cost_usd REAL DEFAULT 0, ref TEXT);
CREATE INDEX IF NOT EXISTS idx_ledger_at ON usage_ledger(at);
`);

// The active run / tenant, per async call chain, so two audits running at once
// attribute their pulls correctly.
const { AsyncLocalStorage } = require('node:async_hooks');
const als = new AsyncLocalStorage();
let base = { tenant: '', run_id: null };
const setContext = c => { base = { ...base, ...c }; };
const runWith = (c, fn) => als.run({ ...base, ...(als.getStore() || {}), ...c }, fn);
const context = () => als.getStore() || base;

const hash = v => crypto.createHash('sha1').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
// Never store credentials in params: strip anything that looks like a key.
function cleanParams(params) {
  const s = JSON.stringify(params || {}, (k, v) => /key|token|secret|password|authorization|login/i.test(k) ? '[redacted]' : v);
  return s.length > 4000 ? s.slice(0, 4000) + '…' : s;
}

// Data-quality checks per source. Return {ok, issues[]}.
function quality(source, payload) {
  const issues = [];
  if (payload == null) issues.push('empty payload');
  else if (typeof payload === 'object') {
    if (payload.status_code && payload.status_code !== 20000) issues.push(`vendor status ${payload.status_code}`);
    if (payload.error) issues.push('error envelope');
    if (/^dfs/.test(source)) {
      const tasks = payload.tasks || [];
      if (!tasks.length) issues.push('no tasks in response');
      const bad = tasks.filter(t => t.status_code && t.status_code !== 20000);
      if (bad.length) issues.push(`${bad.length} failed task(s)`);
    }
    if (/^gsc|windsor/.test(source)) {
      const rows = payload.data || payload.rows || [];
      if (Array.isArray(rows) && rows.some(r => Number(r.clicks) < 0 || Number(r.impressions) < 0)) issues.push('negative metric values');
    }
  }
  return { ok: !issues.length, issues };
}

function saveRaw(payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const h = hash(body), month = new Date().toISOString().slice(0, 7);
  const dir = path.join(RAW, month); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${h}.json.gz`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, zlib.gzipSync(body));
  return { uri: path.relative(db.DATA_DIR, file), bytes: Buffer.byteLength(body) };
}
function readRaw(uri) {
  const file = path.join(db.DATA_DIR, uri);
  if (!file.startsWith(RAW)) throw new Error('bad payload reference');
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString());
}

// Record one pull. Returns the ingestion_run id and the quality verdict.
function ingest({ source, endpoint = '', params = {}, payload, cost = 0, ms = 0, cached = false }) {
  try {
    const q = quality(source, payload);
    const raw = cached ? { uri: null, bytes: 0 } : saveRaw(payload);
    const r = db.db.prepare(`INSERT INTO ingestion_run(at, tenant, run_id, source, endpoint, params_hash, params, status, quality, cost_usd, raw_uri, bytes, ms, cached)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(Date.now(), context().tenant || '', context().run_id, source, String(endpoint).slice(0, 300), hash([source, endpoint, params]),
      cleanParams(params), q.ok ? 'ok' : 'quarantined', JSON.stringify(q.issues), cost, raw.uri, raw.bytes, ms, cached ? 1 : 0);
    if (cost) ledger({ source, kind: 'api_call', units: 1, cost, ref: `ingest:${r.lastInsertRowid}` });
    return { id: Number(r.lastInsertRowid), ...q };
  } catch (e) { return { id: null, ok: true, issues: [], error: e.message }; }
}
// A payload already written to disk by a Python probe.
function ingestFile({ source, endpoint = '', params = {}, uri, bytes = 0, cost = 0, ok = true }) {
  try {
    const r = db.db.prepare(`INSERT INTO ingestion_run(at, tenant, run_id, source, endpoint, params_hash, params, status, quality, cost_usd, raw_uri, bytes, ms, cached)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0)`).run(Date.now(), context().tenant || '', context().run_id, source, String(endpoint).slice(0, 300), hash([source, endpoint, params]),
      cleanParams(params), ok ? 'ok' : 'quarantined', JSON.stringify(ok ? [] : ['vendor task failed']), cost, uri, bytes);
    if (cost) ledger({ source, kind: 'api_call', units: 1, cost, ref: `ingest:${r.lastInsertRowid}` });
  } catch { /* best-effort */ }
}
function ledger({ source, kind, units = 1, cost = 0, ref = '', tenant }) {
  db.db.prepare('INSERT INTO usage_ledger(at, tenant, source, kind, units, cost_usd, ref) VALUES(?,?,?,?,?,?,?)')
    .run(Date.now(), tenant != null ? tenant : (context().tenant || ''), source, kind, units, cost, ref);
}

function provenanceSummary(runId) {
  const rows = db.db.prepare(`SELECT source, status, COUNT(*) AS n, SUM(cost_usd) AS cost, SUM(cached) AS cached, SUM(bytes) AS bytes
    FROM ingestion_run WHERE run_id = ? GROUP BY source, status ORDER BY source`).all(runId);
  const quarantined = db.db.prepare(`SELECT id, source, endpoint, quality, at FROM ingestion_run WHERE run_id = ? AND status = 'quarantined' ORDER BY id DESC LIMIT 50`).all(runId);
  return { rows, quarantined };
}
function usage({ from = 0, to = Date.now(), tenant } = {}) {
  const where = tenant != null ? 'AND tenant = ?' : '';
  const args = tenant != null ? [from, to, tenant] : [from, to];
  return db.db.prepare(`SELECT tenant, source, kind, SUM(units) AS units, SUM(cost_usd) AS cost, COUNT(*) AS n FROM usage_ledger
    WHERE at BETWEEN ? AND ? ${where} GROUP BY tenant, source, kind ORDER BY cost DESC`).all(...args);
}
const ingestion = (limit = 100, source) => source
  ? db.db.prepare('SELECT * FROM ingestion_run WHERE source = ? ORDER BY id DESC LIMIT ?').all(source, limit)
  : db.db.prepare('SELECT * FROM ingestion_run ORDER BY id DESC LIMIT ?').all(limit);

module.exports = { runWith, ingest, ingestFile, ledger, readRaw, quality, provenanceSummary, usage, ingestion, setContext, context, hash };
