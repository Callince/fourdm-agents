// influencer++ storage. node:sqlite in WAL mode, one file: data/influencer.sqlite.
//
// Two layers, on purpose (the SEO++ pattern):
//   • normalised tables (influencers, posts, creators) so any past run can be
//     queried, filtered and compared without re-parsing;
//   • a `stages` table holding each pipeline stage's full JSON output, which is
//     what the dashboard, the agents and the exporters read.
// Plus an API-response cache and a creator memory (latest measured profile per
// platform + handle) so a re-run does not re-bill Apify for data that is fresh.
//
// Never open this file from a second process while the server runs: on exit a
// second node:sqlite connection checkpoints and unlinks the live -wal/-shm.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.IP_DATA_DIR
  || (process.env.NODE_TEST_CONTEXT ? fs.mkdtempSync(path.join(require('os').tmpdir(), 'influencerpp-test-')) : path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'influencer.sqlite');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand TEXT NOT NULL, category TEXT, website TEXT DEFAULT '',
  competitors TEXT DEFAULT '[]',     -- [{name, handle}]
  geos TEXT DEFAULT '[]',            -- ["United Arab Emirates", ...]
  platforms TEXT DEFAULT '[]',       -- ["instagram","youtube","tiktok","facebook"]
  budget REAL DEFAULT 0, currency TEXT DEFAULT 'USD',
  tiers TEXT DEFAULT '{}',           -- {celebrity:n, macro:n, micro:n, nano:n, emerging:n}
  objective TEXT DEFAULT 'awareness',
  period TEXT DEFAULT '{}',          -- {from, to}
  brief TEXT DEFAULT '',             -- free text: audience, content idea, must-haves
  uploads TEXT DEFAULT '[]',         -- upload ids
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  options TEXT NOT NULL DEFAULT '{}',
  brief TEXT NOT NULL DEFAULT '{}',             -- frozen copy of the project at Discover time
  status TEXT NOT NULL DEFAULT 'queued',        -- queued|running|done|error|stopped|interrupted
  stage TEXT DEFAULT '', progress REAL DEFAULT 0,
  found INTEGER DEFAULT 0, cost_usd REAL DEFAULT 0, error TEXT DEFAULT '',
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

-- One row per creator per run, with every number computed in code.
CREATE TABLE IF NOT EXISTS influencers (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,                 -- platform:handle
  platform TEXT NOT NULL, handle TEXT NOT NULL, name TEXT, url TEXT,
  followers INTEGER, median_views INTEGER, er REAL, posts_30d REAL,
  tier TEXT, tier_reason TEXT, reach_score REAL, popularity REAL,
  fee_low REAL, fee_high REAL, fit REAL, quality REAL, sentiment REAL, geo_match TEXT,
  status TEXT DEFAULT 'candidate',  -- candidate | shortlisted | selected | rejected
  data TEXT, PRIMARY KEY (run_id, id)
);
CREATE INDEX IF NOT EXISTS idx_inf_tier ON influencers(run_id, platform, tier);

-- Creator memory across runs: the latest measured profile per platform+handle.
CREATE TABLE IF NOT EXISTS creators (
  id TEXT PRIMARY KEY, platform TEXT, handle TEXT, profile TEXT NOT NULL, at INTEGER NOT NULL
);

-- THE INFLUENCER BASE: every creator any run discovered or any file imported,
-- merged per platform + handle. Measured numbers always win over imported ones;
-- a value is never overwritten by an empty one. Grows with every run.
CREATE TABLE IF NOT EXISTS base (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, handle TEXT NOT NULL, name TEXT, url TEXT,
  followers INTEGER, followers_src TEXT, er REAL, median_views INTEGER, posts_30d REAL, tier TEXT,
  country TEXT, markets TEXT DEFAULT '[]', categories TEXT DEFAULT '[]', bio TEXT,
  email TEXT, phone TEXT, contact TEXT, rate_note TEXT, verified INTEGER,
  page_class TEXT, synopsis TEXT, quality INTEGER, sentiment INTEGER, authenticity INTEGER,
  brands TEXT DEFAULT '[]', audience TEXT DEFAULT '{}', notes TEXT,
  sources TEXT DEFAULT '[]',        -- ["discovery","import:<file>", …]
  runs TEXT DEFAULT '[]',           -- run ids it appeared in
  briefs TEXT DEFAULT '[]',         -- "<brand> · <category>" it was found for
  measured_at TEXT, first_seen TEXT DEFAULT (datetime('now')), last_seen TEXT DEFAULT (datetime('now')),
  search TEXT DEFAULT ''            -- lower-case text for search: name, handle, bio, categories, country, markets
);
CREATE INDEX IF NOT EXISTS idx_base_pf ON base(platform, followers);
CREATE INDEX IF NOT EXISTS idx_base_tier ON base(tier);
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT, name TEXT, status TEXT DEFAULT 'preview',
  method TEXT, mapping TEXT DEFAULT '{}', records TEXT DEFAULT '[]', stats TEXT DEFAULT '{}', issues TEXT DEFAULT '[]',
  model TEXT, at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, mime TEXT, bytes INTEGER, file TEXT,
  text TEXT DEFAULT '', at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS api_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);

-- Every paid call metered (Apify usage, model cost), per run.
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, source TEXT, what TEXT, items INTEGER DEFAULT 0,
  usd REAL DEFAULT 0, ms INTEGER DEFAULT 0, at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  format TEXT, file TEXT, bytes INTEGER, design TEXT, at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id);
`);

// Columns added after the first release (states / cities): added in place, data kept.
for (const [t, c, def] of [['projects', 'regions', "TEXT DEFAULT '{}'"], ['base', 'state', 'TEXT'], ['base', 'city', 'TEXT'], ['base', 'contacts', "TEXT DEFAULT '{}'"], ['usage', 'stage', "TEXT DEFAULT ''"], ['usage', 'kind', "TEXT DEFAULT 'data'"], ['usage', 'model', 'TEXT'], ['usage', 'reused', 'INTEGER DEFAULT 0'], ['projects', 'geo_text', "TEXT DEFAULT ''"]]) {
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_base_state ON base(state)');

const q = sql => db.prepare(sql);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

function getSetting(key) { const r = q('SELECT value FROM settings WHERE key = ?').get(key); return r ? r.value : ''; }
function setSetting(key, value) { q('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value ?? '')); }
function allSettings() { return Object.fromEntries(q('SELECT key, value FROM settings').all().map(r => [r.key, r.value])); }

// ---- projects ---------------------------------------------------------------
function projectRow(r) {
  if (!r) return null;
  return { ...r, competitors: j(r.competitors, []), geos: j(r.geos, []), regions: j(r.regions, {}), platforms: j(r.platforms, []), tiers: j(r.tiers, {}), period: j(r.period, {}), uploads: j(r.uploads, []) };
}
function listProjects() {
  return q(`SELECT p.*, (SELECT COUNT(*) FROM runs r WHERE r.project_id = p.id) AS runs,
            (SELECT MAX(r.id) FROM runs r WHERE r.project_id = p.id) AS last_run FROM projects p ORDER BY p.updated_at DESC`).all().map(projectRow);
}
const getProject = id => projectRow(q('SELECT * FROM projects WHERE id = ?').get(id));
function saveProject(p) {
  const vals = [p.brand, p.category || '', p.website || '', JSON.stringify(p.competitors || []), JSON.stringify(p.geos || []), JSON.stringify(p.platforms || []),
    Number(p.budget) || 0, p.currency || 'USD', JSON.stringify(p.tiers || {}), p.objective || 'awareness', JSON.stringify(p.period || {}), p.brief || '', JSON.stringify(p.uploads || []), JSON.stringify(p.regions || {}), p.geo_text || ''];
  if (p.id) {
    q(`UPDATE projects SET brand=?, category=?, website=?, competitors=?, geos=?, platforms=?, budget=?, currency=?, tiers=?, objective=?, period=?, brief=?, uploads=?, regions=?, geo_text=?,
       updated_at=datetime('now') WHERE id=?`).run(...vals, p.id);
    return getProject(p.id);
  }
  const r = q(`INSERT INTO projects(brand, category, website, competitors, geos, platforms, budget, currency, tiers, objective, period, brief, uploads, regions, geo_text)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...vals);
  return getProject(Number(r.lastInsertRowid));
}
const deleteProject = id => q('DELETE FROM projects WHERE id = ?').run(id);

// ---- runs ---------------------------------------------------------------------
function runRow(r) { return r ? { ...r, options: j(r.options, {}), brief: j(r.brief, {}) } : null; }
function createRun(projectId, options, brief) {
  const r = q('INSERT INTO runs(project_id, options, brief) VALUES(?,?,?)').run(projectId, JSON.stringify(options || {}), JSON.stringify(brief));
  return getRun(Number(r.lastInsertRowid));
}
const getRun = id => runRow(q('SELECT * FROM runs WHERE id = ?').get(id));
const listRuns = projectId => q('SELECT * FROM runs WHERE project_id = ? ORDER BY id DESC').all(projectId).map(runRow);
const recentRuns = (limit = 30) => q('SELECT r.*, p.brand FROM runs r JOIN projects p ON p.id = r.project_id ORDER BY r.id DESC LIMIT ?').all(limit).map(runRow);
function updateRun(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  q(`UPDATE runs SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]), id);
}
const deleteRun = id => q('DELETE FROM runs WHERE id = ?').run(id);
// Called once at boot — never at require() time (a test importing this file
// would otherwise mark a live run interrupted).
function recoverInterrupted() {
  return q(`UPDATE runs SET status='interrupted', error='The server restarted while this run was in progress. Press Resume to finish the stages that did not complete.'
            WHERE status IN ('running','queued')`).run().changes;
}

// ---- stages -------------------------------------------------------------------
function saveStage(runId, stage, obj, ms = 0) {
  q(`INSERT INTO stages(run_id, stage, json, ms) VALUES(?,?,?,?)
     ON CONFLICT(run_id, stage) DO UPDATE SET json = excluded.json, ms = excluded.ms, at = datetime('now')`).run(runId, stage, JSON.stringify(obj), ms);
}
function getStage(runId, stage) { const r = q('SELECT json FROM stages WHERE run_id = ? AND stage = ?').get(runId, stage); return r ? j(r.json, null) : null; }
const stageList = runId => q('SELECT stage, ms, at, length(json) AS bytes FROM stages WHERE run_id = ?').all(runId);
const clearStage = (runId, stage) => q('DELETE FROM stages WHERE run_id = ? AND stage = ?').run(runId, stage);

// ---- agents -------------------------------------------------------------------
function saveAgent(runId, a) {
  q(`INSERT INTO agent_runs(run_id, agent, provider, model, status, ms, cost_usd, tokens_in, tokens_out, output, error)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(run_id, agent) DO UPDATE SET provider=excluded.provider, model=excluded.model, status=excluded.status,
       ms=excluded.ms, cost_usd=excluded.cost_usd, tokens_in=excluded.tokens_in, tokens_out=excluded.tokens_out,
       output=excluded.output, error=excluded.error, at=datetime('now')`)
    .run(runId, a.agent, a.provider || '', a.model || '', a.status || '', a.ms || 0, a.cost_usd || 0, a.tokens_in || 0, a.tokens_out || 0, JSON.stringify(a.output || {}), a.error || '');
}
const listAgents = runId => q('SELECT * FROM agent_runs WHERE run_id = ?').all(runId).map(r => ({ ...r, output: j(r.output, {}) }));

// ---- influencers --------------------------------------------------------------
function tx(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }
function saveInfluencers(runId, rows) {
  const st = q(`INSERT OR REPLACE INTO influencers(run_id, id, platform, handle, name, url, followers, median_views, er, posts_30d, tier, tier_reason, reach_score, popularity,
                fee_low, fee_high, fit, quality, sentiment, geo_match, status, data) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  tx(() => {
    q('DELETE FROM influencers WHERE run_id = ?').run(runId);
    for (const c of rows) st.run(runId, c.id, c.platform, c.handle, c.name || '', c.url || '', c.followers ?? null, c.median_views ?? null, c.er ?? null, c.posts_30d ?? null,
      c.tier || '', c.tier_reason || '', c.reach_score ?? null, c.popularity ?? null, c.fee ? (c.fee.low ?? null) : null, c.fee ? (c.fee.high ?? null) : null,
      c.correlation ?? null, c.scan ? (c.scan.quality ?? null) : null, c.scan && c.scan.sentiment ? (c.scan.sentiment.score ?? null) : null, c.geo ? (c.geo.match || '') : '', c.status || 'candidate', JSON.stringify(c));
  });
}
function influencerRows(runId, { platform, tier, status, q: text, limit = 2000 } = {}) {
  const where = ['run_id = ?'], args = [runId];
  if (platform) { where.push('platform = ?'); args.push(platform); }
  if (tier) { where.push('tier = ?'); args.push(tier); }
  if (status) { where.push('status = ?'); args.push(status); }
  if (text) { where.push('(handle LIKE ? OR name LIKE ?)'); args.push(`%${text}%`, `%${text}%`); }
  return q(`SELECT data, status FROM influencers WHERE ${where.join(' AND ')} ORDER BY COALESCE(fit, 0) DESC, followers DESC LIMIT ?`).all(...args, limit)
    .map(r => ({ ...j(r.data, {}), status: r.status }));
}
const setInfluencerStatus = (runId, id, status) => q('UPDATE influencers SET status = ? WHERE run_id = ? AND id = ?').run(status, runId, id);
const influencerStatuses = runId => Object.fromEntries(q('SELECT id, status FROM influencers WHERE run_id = ?').all(runId).map(r => [r.id, r.status]));

// ---- creator memory -----------------------------------------------------------
function getCreator(id, ttlMs) { const r = q('SELECT profile, at FROM creators WHERE id = ?').get(id); return r && (!ttlMs || Date.now() - r.at <= ttlMs) ? { ...j(r.profile, {}), _at: r.at } : null; }
function saveCreators(list) {
  const st = q('INSERT INTO creators(id, platform, handle, profile, at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET profile = excluded.profile, at = excluded.at');
  tx(() => { for (const c of list) st.run(c.id, c.platform, c.handle, JSON.stringify(c), Date.now()); });
}
const creatorCount = () => q('SELECT platform, COUNT(*) n FROM creators GROUP BY platform').all();

// ---- uploads ------------------------------------------------------------------
function saveUpload(u) { const r = q('INSERT INTO uploads(name, mime, bytes, file, text) VALUES(?,?,?,?,?)').run(u.name, u.mime || '', u.bytes || 0, u.file, u.text || ''); return getUpload(Number(r.lastInsertRowid)); }
const getUpload = id => q('SELECT * FROM uploads WHERE id = ?').get(id) || null;
const setUploadText = (id, text) => q('UPDATE uploads SET text = ? WHERE id = ?').run(text, id);

// ---- cache, usage, exports ---------------------------------------------------
function cacheGet(key, ttlMs) { const r = q('SELECT value, at FROM api_cache WHERE key = ?').get(key); if (!r || (ttlMs && Date.now() - r.at > ttlMs)) return undefined; return j(r.value, undefined); }
function cacheGetRow(key, ttlMs) { const r = q('SELECT value, at FROM api_cache WHERE key = ?').get(key); if (!r || (ttlMs && Date.now() - r.at > ttlMs)) return null; const v = j(r.value, undefined); return v === undefined ? null : { value: v, at: r.at }; }
function cacheSet(key, value) { q('INSERT INTO api_cache(key, value, at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, at=excluded.at').run(key, JSON.stringify(value), Date.now()); }
const cacheStats = () => q('SELECT COUNT(*) AS n, COALESCE(SUM(length(value)),0) AS bytes FROM api_cache').get();
const cacheClear = () => q('DELETE FROM api_cache').run();
const logUsage = (runId, u) => q('INSERT INTO usage(run_id, source, what, items, usd, ms, stage, kind, model, reused) VALUES(?,?,?,?,?,?,?,?,?,?)').run(runId ?? null, u.source, u.what || '', u.items || 0, u.usd || 0, u.ms || 0, u.stage || '', u.kind || 'data', u.model || null, u.reused ? 1 : 0);
const usageRows = runId => q('SELECT * FROM usage WHERE run_id = ? ORDER BY id').all(runId);
const usageOf = runId => q('SELECT source, what, SUM(items) items, ROUND(SUM(usd), 4) usd, SUM(ms) ms, COUNT(*) calls FROM usage WHERE run_id = ? GROUP BY source, what ORDER BY usd DESC').all(runId);
function saveExport(runId, format, file, bytes, design) { q('INSERT INTO exports(run_id, format, file, bytes, design) VALUES(?,?,?,?,?)').run(runId, format, file, bytes, JSON.stringify(design || {})); }
const listExports = runId => q('SELECT * FROM exports WHERE run_id = ? ORDER BY id DESC').all(runId);

module.exports = {
  db, DATA_DIR, DB_PATH, getSetting, setSetting, allSettings,
  listProjects, getProject, saveProject, deleteProject,
  createRun, getRun, listRuns, recentRuns, updateRun, deleteRun, recoverInterrupted,
  saveStage, getStage, stageList, clearStage, saveAgent, listAgents,
  saveInfluencers, influencerRows, setInfluencerStatus, influencerStatuses,
  getCreator, saveCreators, creatorCount, saveUpload, getUpload, setUploadText,
  cacheGet, cacheGetRow, cacheSet, cacheStats, cacheClear, logUsage, usageOf, usageRows, saveExport, listExports
};
