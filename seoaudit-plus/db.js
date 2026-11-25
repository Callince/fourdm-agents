// SEOAudit++ storage. node:sqlite in WAL mode, one file: data/seoaudit.sqlite.
//
// Two layers, on purpose:
//   • normalised tables (pages, findings, keywords, rankings, sov, backlinks)
//     so any past run can be queried, filtered and compared without re-parsing;
//   • a `stages` table holding each pipeline stage's full JSON output, which is
//     what the dashboard, the agents and the exporters read.
// Plus an API-response cache so a re-run of the same brief does not re-bill
// DataForSEO / Ahrefs / Apify for data that cannot have changed.
//
// Never open this file from a second process while the server runs: on exit a
// second node:sqlite connection checkpoints and unlinks the live -wal/-shm.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.SP_DATA_DIR
  || (process.env.NODE_TEST_CONTEXT ? fs.mkdtempSync(path.join(require('os').tmpdir(), 'seoaudit-test-')) : path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'seoaudit.sqlite');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand TEXT NOT NULL, category TEXT, url TEXT NOT NULL, domain TEXT,
  geo TEXT DEFAULT 'India', language TEXT DEFAULT 'en',
  competitors TEXT DEFAULT '[]',   -- [{name, domain}]
  narrative TEXT DEFAULT '',       -- keyword narrative focus
  seeds TEXT DEFAULT '[]',         -- primary keywords parsed from the narrative
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'single',          -- single | compare
  period TEXT NOT NULL DEFAULT '{}',            -- {date} or {a:{from,to}, b:{from,to}}
  options TEXT NOT NULL DEFAULT '{}',
  brief TEXT NOT NULL DEFAULT '{}',             -- frozen copy of the project at deploy time
  status TEXT NOT NULL DEFAULT 'queued',        -- queued|running|done|error|stopped|interrupted
  stage TEXT DEFAULT '', progress REAL DEFAULT 0,
  health REAL, cost_usd REAL DEFAULT 0, error TEXT DEFAULT '',
  started_at TEXT, finished_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stages (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stage TEXT NOT NULL, json TEXT NOT NULL, ms INTEGER DEFAULT 0, at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, stage)
);

CREATE TABLE IF NOT EXISTS agent_runs (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  agent TEXT NOT NULL, provider TEXT, model TEXT, status TEXT, ms INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0, tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0,
  output TEXT DEFAULT '{}', error TEXT DEFAULT '', at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, agent)
);

CREATE TABLE IF NOT EXISTS pages (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  site TEXT NOT NULL, url TEXT NOT NULL, status INTEGER, depth INTEGER,
  title TEXT, meta_description TEXT, h1 TEXT, canonical TEXT, indexable INTEGER,
  words INTEGER, inlinks INTEGER, ttfb_ms INTEGER, bytes INTEGER, schema_types TEXT,
  data TEXT, PRIMARY KEY (run_id, site, url)
);

CREATE TABLE IF NOT EXISTS findings (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  id TEXT NOT NULL, audit TEXT NOT NULL, code TEXT NOT NULL, severity TEXT, title TEXT,
  affected INTEGER, total INTEGER, urls TEXT, evidence TEXT, fix TEXT, effort_h REAL,
  impact TEXT, status TEXT DEFAULT 'open', PRIMARY KEY (run_id, id)
);

CREATE TABLE IF NOT EXISTS keywords (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL, classes TEXT, cluster TEXT, volume INTEGER, kd REAL, cpc REAL,
  intent TEXT, trend REAL, source TEXT, data TEXT, PRIMARY KEY (run_id, keyword)
);

CREATE TABLE IF NOT EXISTS rankings (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  period TEXT NOT NULL, keyword TEXT NOT NULL, domain TEXT NOT NULL,
  position REAL, url TEXT, source TEXT, PRIMARY KEY (run_id, period, keyword, domain)
);

CREATE TABLE IF NOT EXISTS sov (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  period TEXT NOT NULL, cluster TEXT NOT NULL, domain TEXT NOT NULL,
  sov REAL, share REAL, est_clicks REAL, keywords INTEGER,
  PRIMARY KEY (run_id, period, cluster, domain)
);

CREATE TABLE IF NOT EXISTS api_cache (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  format TEXT, file TEXT, bytes INTEGER, design TEXT, at TEXT DEFAULT (datetime('now'))
);

-- Repeatable AI labels: one row per (task, scope, item) so a keyword gets the
-- same brand / off-category label on every run, and project memory such as
-- the brand lexicon and the narrative buckets.
CREATE TABLE IF NOT EXISTS labels (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, at TEXT DEFAULT (datetime('now'))
);
-- Our own rank history: every live observation, per day, so competitor trends
-- never depend on third-party snapshots taken every two months.
CREATE TABLE IF NOT EXISTS rank_history (
  scope TEXT NOT NULL, day TEXT NOT NULL, keyword TEXT NOT NULL, domain TEXT NOT NULL,
  position REAL, products TEXT, local INTEGER, device TEXT, source TEXT,
  PRIMARY KEY (scope, day, keyword, domain, device)
);
CREATE INDEX IF NOT EXISTS idx_rh_kw ON rank_history(scope, keyword, day);

CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id);
CREATE INDEX IF NOT EXISTS idx_rank_kw ON rankings(keyword);
CREATE INDEX IF NOT EXISTS idx_findings_audit ON findings(run_id, audit);
`);

const q = sql => db.prepare(sql);

function getSetting(key) {
  const r = q('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : '';
}
function setSetting(key, value) {
  q('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value ?? ''));
}
function allSettings() {
  return Object.fromEntries(q('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
}

const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

// ---- projects ---------------------------------------------------------------
function projectRow(r) {
  if (!r) return null;
  return { ...r, competitors: j(r.competitors, []), seeds: j(r.seeds, []) };
}
function listProjects() {
  return q(`SELECT p.*, (SELECT COUNT(*) FROM runs r WHERE r.project_id = p.id) AS runs,
            (SELECT MAX(r.id) FROM runs r WHERE r.project_id = p.id) AS last_run
            FROM projects p ORDER BY p.updated_at DESC`).all().map(projectRow);
}
const getProject = id => projectRow(q('SELECT * FROM projects WHERE id = ?').get(id));
function saveProject(p) {
  const vals = [p.brand, p.category || '', p.url, p.domain || '', p.geo || 'India', p.language || 'en',
    JSON.stringify(p.competitors || []), p.narrative || '', JSON.stringify(p.seeds || [])];
  if (p.id) {
    q(`UPDATE projects SET brand=?, category=?, url=?, domain=?, geo=?, language=?, competitors=?, narrative=?, seeds=?,
       updated_at=datetime('now') WHERE id=?`).run(...vals, p.id);
    return getProject(p.id);
  }
  const r = q(`INSERT INTO projects(brand, category, url, domain, geo, language, competitors, narrative, seeds)
               VALUES(?,?,?,?,?,?,?,?,?)`).run(...vals);
  return getProject(Number(r.lastInsertRowid));
}
const deleteProject = id => q('DELETE FROM projects WHERE id = ?').run(id);

// ---- runs ---------------------------------------------------------------------
function runRow(r) {
  if (!r) return null;
  return { ...r, period: j(r.period, {}), options: j(r.options, {}), brief: j(r.brief, {}) };
}
function createRun(projectId, mode, period, options, brief) {
  const r = q('INSERT INTO runs(project_id, mode, period, options, brief) VALUES(?,?,?,?,?)')
    .run(projectId, mode, JSON.stringify(period), JSON.stringify(options || {}), JSON.stringify(brief));
  return getRun(Number(r.lastInsertRowid));
}
const getRun = id => runRow(q('SELECT * FROM runs WHERE id = ?').get(id));
const listRuns = projectId => q('SELECT * FROM runs WHERE project_id = ? ORDER BY id DESC').all(projectId).map(runRow);
const recentRuns = (limit = 30) => q(`SELECT r.*, p.brand FROM runs r JOIN projects p ON p.id = r.project_id ORDER BY r.id DESC LIMIT ?`).all(limit).map(runRow);
function updateRun(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  q(`UPDATE runs SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]), id);
}
const deleteRun = id => q('DELETE FROM runs WHERE id = ?').run(id);

// A server restart mid-run leaves rows saying "running". Called once at boot —
// never at require() time, or a test script importing this file would mark a
// live run interrupted.
function recoverInterrupted() {
  return q(`UPDATE runs SET status='interrupted', error='The server restarted while this run was in progress. Press Resume to finish the stages that did not complete.'
            WHERE status IN ('running','queued')`).run().changes;
}

// ---- stages -------------------------------------------------------------------
function saveStage(runId, stage, obj, ms = 0) {
  q(`INSERT INTO stages(run_id, stage, json, ms) VALUES(?,?,?,?)
     ON CONFLICT(run_id, stage) DO UPDATE SET json = excluded.json, ms = excluded.ms, at = datetime('now')`)
    .run(runId, stage, JSON.stringify(obj), ms);
}
function getStage(runId, stage) {
  const r = q('SELECT json FROM stages WHERE run_id = ? AND stage = ?').get(runId, stage);
  return r ? j(r.json, null) : null;
}
const stageList = runId => q('SELECT stage, ms, at, length(json) AS bytes FROM stages WHERE run_id = ?').all(runId);
const clearStage = (runId, stage) => q('DELETE FROM stages WHERE run_id = ? AND stage = ?').run(runId, stage);

// ---- agents -------------------------------------------------------------------
function saveAgent(runId, a) {
  q(`INSERT INTO agent_runs(run_id, agent, provider, model, status, ms, cost_usd, tokens_in, tokens_out, output, error)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(run_id, agent) DO UPDATE SET provider=excluded.provider, model=excluded.model, status=excluded.status,
       ms=excluded.ms, cost_usd=excluded.cost_usd, tokens_in=excluded.tokens_in, tokens_out=excluded.tokens_out,
       output=excluded.output, error=excluded.error, at=datetime('now')`)
    .run(runId, a.agent, a.provider || '', a.model || '', a.status || '', a.ms || 0, a.cost_usd || 0,
      a.tokens_in || 0, a.tokens_out || 0, JSON.stringify(a.output || {}), a.error || '');
}
const listAgents = runId => q('SELECT * FROM agent_runs WHERE run_id = ?').all(runId).map(r => ({ ...r, output: j(r.output, {}) }));
const getAgent = (runId, agent) => { const r = q('SELECT * FROM agent_runs WHERE run_id = ? AND agent = ?').get(runId, agent); return r ? { ...r, output: j(r.output, {}) } : null; };

// ---- normalised writes (one transaction each) --------------------------------
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function savePages(runId, site, pages) {
  const st = q(`INSERT OR REPLACE INTO pages(run_id, site, url, status, depth, title, meta_description, h1, canonical, indexable, words, inlinks, ttfb_ms, bytes, schema_types, data)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  tx(() => {
    q('DELETE FROM pages WHERE run_id = ? AND site = ?').run(runId, site);
    for (const p of pages) st.run(runId, site, p.url, p.status ?? null, p.depth ?? null, p.title ?? null, p.meta_description ?? null,
      (p.h1 || [])[0] ?? null, p.canonical ?? null, p.indexable ? 1 : 0, p.words ?? null, p.inlinks ?? null,
      p.ttfb_ms ?? null, p.bytes ?? null, JSON.stringify(p.schema_types || []), JSON.stringify(p.compact || {}));
  });
}
function saveFindings(runId, findings) {
  const st = q(`INSERT OR REPLACE INTO findings(run_id, id, audit, code, severity, title, affected, total, urls, evidence, fix, effort_h, impact)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  tx(() => {
    q('DELETE FROM findings WHERE run_id = ?').run(runId);
    for (const f of findings) st.run(runId, f.id, f.audit, f.code, f.severity, f.title, f.affected ?? 0, f.total ?? 0,
      JSON.stringify(f.urls || []), JSON.stringify(f.evidence || {}), f.fix || '', f.effort_h ?? 0, JSON.stringify(f.impact || {}));
  });
}
function setFindingStatus(runId, id, status) {
  q('UPDATE findings SET status = ? WHERE run_id = ? AND id = ?').run(status, runId, id);
}
const findingStatuses = runId => Object.fromEntries(q('SELECT id, status FROM findings WHERE run_id = ?').all(runId).map(r => [r.id, r.status]));
function saveKeywords(runId, rows) {
  const st = q(`INSERT OR REPLACE INTO keywords(run_id, keyword, classes, cluster, volume, kd, cpc, intent, trend, source, data)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  tx(() => {
    q('DELETE FROM keywords WHERE run_id = ?').run(runId);
    for (const k of rows) st.run(runId, k.keyword, JSON.stringify(k.classes || []), k.cluster || '', k.volume ?? null, k.kd ?? null,
      k.cpc ?? null, k.intent || '', k.trend ?? null, (k.sources || []).join(','), JSON.stringify({ monthly: k.monthly || null, serp: k.serp_features || null }));
  });
}
function saveRankings(runId, rows) {
  const st = q('INSERT OR REPLACE INTO rankings(run_id, period, keyword, domain, position, url, source) VALUES(?,?,?,?,?,?,?)');
  tx(() => {
    q('DELETE FROM rankings WHERE run_id = ?').run(runId);
    for (const r of rows) st.run(runId, r.period, r.keyword, r.domain, r.position ?? null, r.url || '', r.source || '');
  });
}
function saveSov(runId, rows) {
  const st = q('INSERT OR REPLACE INTO sov(run_id, period, cluster, domain, sov, share, est_clicks, keywords) VALUES(?,?,?,?,?,?,?,?)');
  tx(() => {
    q('DELETE FROM sov WHERE run_id = ?').run(runId);
    for (const r of rows) st.run(runId, r.period, r.cluster, r.domain, r.sov, r.share, r.est_clicks, r.keywords);
  });
}
// Every past observation of a keyword for a domain, across all runs — lets a
// later comparison reuse a ranking the app itself measured on that date.
const rankingHistory = (keyword, domain) => q(`SELECT rk.*, r.period AS run_period, r.created_at FROM rankings rk JOIN runs r ON r.id = rk.run_id
  WHERE rk.keyword = ? AND rk.domain = ? ORDER BY rk.run_id`).all(keyword, domain);

// ---- API cache ----------------------------------------------------------------
function cacheGet(key, ttlMs) {
  const r = q('SELECT value, at FROM api_cache WHERE key = ?').get(key);
  if (!r) return undefined;
  if (ttlMs && Date.now() - r.at > ttlMs) return undefined;
  return j(r.value, undefined);
}
function cacheGetRow(key, ttlMs) {
  const r = q('SELECT value, at FROM api_cache WHERE key = ?').get(key);
  if (!r || (ttlMs && Date.now() - r.at > ttlMs)) return null;
  const v = j(r.value, undefined);
  return v === undefined ? null : { value: v, at: r.at };
}
function cacheSet(key, value) {
  q('INSERT INTO api_cache(key, value, at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, at=excluded.at')
    .run(key, JSON.stringify(value), Date.now());
}
const cacheStats = () => q('SELECT COUNT(*) AS n, COALESCE(SUM(length(value)),0) AS bytes FROM api_cache').get();
const cacheClear = () => q('DELETE FROM api_cache').run();

function saveExport(runId, format, file, bytes, design) {
  q('INSERT INTO exports(run_id, format, file, bytes, design) VALUES(?,?,?,?,?)').run(runId, format, file, bytes, JSON.stringify(design || {}));
}
function getLabels(keys) {
  const out = {};
  const st = q('SELECT value FROM labels WHERE key = ?');
  for (const k of keys) { const r = st.get(k); if (r) { try { out[k] = JSON.parse(r.value); } catch { /* */ } } }
  return out;
}
function labelsLike(prefix) {
  const out = {};
  for (const r of q('SELECT key, value FROM labels WHERE key LIKE ?').all(`${prefix}%`)) { try { out[r.key] = JSON.parse(r.value); } catch { /* */ } }
  return out;
}
function setLabels(map) {
  const st = q('INSERT INTO labels(key, value, at) VALUES(?, ?, datetime(\'now\')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at');
  db.exec('BEGIN'); try { for (const [k, v] of Object.entries(map)) st.run(k, JSON.stringify(v)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function saveRankHistory(scope, rows) {
  if (!rows.length) return 0;
  const st = q('INSERT OR REPLACE INTO rank_history(scope, day, keyword, domain, position, products, local, device, source) VALUES(?,?,?,?,?,?,?,?,?)');
  db.exec('BEGIN'); try { for (const r of rows) st.run(scope, r.day, r.keyword, r.domain, r.position ?? null, r.products ?? null, r.local ? 1 : 0, r.device || 'mobile', r.source || ''); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return rows.length;
}
function rankHistoryFor(scope, keywords, from, to, device = 'mobile') {
  const st = q('SELECT day, keyword, domain, position, products, local FROM rank_history WHERE scope = ? AND keyword = ? AND day BETWEEN ? AND ? AND device = ?');
  const out = [];
  for (const k of keywords) out.push(...st.all(scope, k, from, to, device));
  return out;
}
const listExports = runId => q('SELECT * FROM exports WHERE run_id = ? ORDER BY id DESC').all(runId);

module.exports = {
  db, DATA_DIR, DB_PATH, getSetting, setSetting, allSettings,
  listProjects, getProject, saveProject, deleteProject,
  cacheGetRow, getLabels, labelsLike, setLabels, saveRankHistory, rankHistoryFor,
  createRun, getRun, listRuns, recentRuns, updateRun, deleteRun, recoverInterrupted,
  saveStage, getStage, stageList, clearStage,
  saveAgent, listAgents, getAgent,
  savePages, saveFindings, setFindingStatus, findingStatuses, saveKeywords, saveRankings, saveSov, rankingHistory,
  cacheGet, cacheSet, cacheStats, cacheClear, saveExport, listExports
};
