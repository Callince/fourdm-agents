// SEO Avatar — SQLite persistence layer (uses Node's built-in node:sqlite, zero dependencies)
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'seo-avatar.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    brand       TEXT NOT NULL,
    category    TEXT NOT NULL,
    url         TEXT NOT NULL,
    competitors TEXT NOT NULL,   -- JSON array
    country     TEXT NOT NULL,   -- JSON {name, location_code, language_code}
    keywords    TEXT NOT NULL,   -- JSON array
    objective   TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    status      TEXT DEFAULT 'running',   -- running | complete | failed
    data_source TEXT DEFAULT 'demo',      -- demo | dataforseo
    started_at  TEXT DEFAULT (datetime('now')),
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS agent_results (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id    INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    agent_key TEXT NOT NULL,
    label     TEXT NOT NULL,
    status    TEXT DEFAULT 'queued',      -- queued | running | complete | failed
    progress  INTEGER DEFAULT 0,
    message   TEXT DEFAULT '',
    output    TEXT,                       -- JSON
    error     TEXT,
    UNIQUE(run_id, agent_key)
  );
`);

// ---------- settings ----------
function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
function saveSettings(obj) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(obj)) stmt.run(k, String(v ?? ''));
}

// ---------- projects ----------
function createProject(p) {
  const r = db.prepare(`INSERT INTO projects (brand, category, url, competitors, country, keywords, objective)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(p.brand, p.category, p.url, JSON.stringify(p.competitors), JSON.stringify(p.country), JSON.stringify(p.keywords), p.objective);
  return Number(r.lastInsertRowid);
}
function listProjects() {
  return db.prepare(`
    SELECT p.*, (SELECT r.id FROM runs r WHERE r.project_id = p.id ORDER BY r.id DESC LIMIT 1) AS last_run_id,
           (SELECT r.status FROM runs r WHERE r.project_id = p.id ORDER BY r.id DESC LIMIT 1) AS last_run_status
    FROM projects p ORDER BY p.id DESC`).all().map(hydrateProject);
}
function getProject(id) {
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  return row ? hydrateProject(row) : null;
}
function deleteProject(id) {
  db.prepare('DELETE FROM agent_results WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)').run(id);
  db.prepare('DELETE FROM runs WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
}
function hydrateProject(row) {
  return { ...row, competitors: JSON.parse(row.competitors), country: JSON.parse(row.country), keywords: JSON.parse(row.keywords) };
}

// ---------- runs / agents ----------
function createRun(projectId, dataSource) {
  const r = db.prepare('INSERT INTO runs (project_id, data_source) VALUES (?, ?)').run(projectId, dataSource);
  return Number(r.lastInsertRowid);
}
function finishRun(runId, status) {
  db.prepare(`UPDATE runs SET status = ?, finished_at = datetime('now') WHERE id = ?`).run(status, runId);
}
function getRun(runId) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  if (!run) return null;
  const agents = db.prepare('SELECT * FROM agent_results WHERE run_id = ? ORDER BY id').all(runId)
    .map(a => ({ ...a, output: a.output ? JSON.parse(a.output) : null }));
  return { ...run, agents, project: getProject(run.project_id) };
}
function initAgent(runId, key, label) {
  db.prepare('INSERT INTO agent_results (run_id, agent_key, label) VALUES (?, ?, ?)').run(runId, key, label);
}
function updateAgent(runId, key, fields) {
  const sets = []; const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    sets.push(`${k} = ?`);
    vals.push(k === 'output' ? JSON.stringify(v) : v);
  }
  vals.push(runId, key);
  db.prepare(`UPDATE agent_results SET ${sets.join(', ')} WHERE run_id = ? AND agent_key = ?`).run(...vals);
}

module.exports = { db, getSettings, saveSettings, createProject, listProjects, getProject, deleteProject, createRun, finishRun, getRun, initAgent, updateAgent };
