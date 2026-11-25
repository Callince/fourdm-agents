// Social Team — SQLite persistence layer (built-in node:sqlite, zero dependencies).
// Node 22.5+ (uses DatabaseSync). Stores Agent 1 form input as reusable "briefs",
// keeps a per-brand history for auto-fill, and records every agent run so pipeline
// output is retrievable and updatable across sessions.
// node:sqlite (DatabaseSync) landed in Node 22.5.0. package.json's "engines" is
// only advisory — this app has no dependencies, so `npm install` never runs to
// enforce it. Fail here with the actual requirement instead of a bare
// "Cannot find module 'node:sqlite'" from the require below.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`Power Social needs Node 22.5+ (found ${process.versions.node}) — it uses the built-in node:sqlite module.`);
  process.exit(1);
}
const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const db = new DatabaseSync(path.join(__dirname, 'data', 'social-team-open.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- One row per Agent 1 submission (a "brief"). Auto-fill pulls the most recent
  -- brief for a given brand. Every field from the Agent 1 form lives here.
  CREATE TABLE IF NOT EXISTS projects (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    brand                TEXT NOT NULL,                 -- mandatory
    category             TEXT DEFAULT '',               -- optional
    url                  TEXT DEFAULT '',               -- optional
    competitors          TEXT DEFAULT '[]',             -- JSON array
    platforms            TEXT DEFAULT '[]',             -- JSON array
    geography            TEXT DEFAULT '',
    objective            TEXT DEFAULT '',               -- Campaign Level Objective
    core_audience        TEXT DEFAULT '',
    key_brand_message    TEXT DEFAULT '',
    period               TEXT DEFAULT '',
    creative_ref_count   INTEGER DEFAULT 3,             -- Creative Reference Count
    hashtag_count        TEXT DEFAULT '',               -- Hashtag Count Per Item
    output_format        TEXT DEFAULT 'pptx',           -- pptx|docx|xlsx|pdf
    skills               TEXT DEFAULT '[]',             -- JSON array of selected Claude skill ids
    social_handles       TEXT DEFAULT '{}',             -- JSON map { platform: handle|url } for scraping
    competitor_handles   TEXT DEFAULT '{}',             -- JSON map { competitor: { platform: handle|url } }
    stage                TEXT DEFAULT 'brief',          -- brief|research|objective|audit_brand|audit_comp|algorithm|strategy|big_ideas|small_ideas
    created_at           TEXT DEFAULT (datetime('now')),
    updated_at           TEXT DEFAULT (datetime('now'))
  );

  -- Every agent execution against a project. data = JSON output blob for that
  -- agent, so each run is independently retrievable and updatable.
  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    agent       TEXT NOT NULL,                          -- agent key: brand_research|objective|...
    model       TEXT DEFAULT '',                        -- resolved model id used for the run
    status      TEXT DEFAULT 'pending',                 -- pending|running|done|error
    mode        TEXT DEFAULT '',                        -- live|cached
    summary     TEXT DEFAULT '',
    data        TEXT DEFAULT '{}',                      -- JSON output
    error       TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  -- Generated deliverables (populated once the pipeline is wired end-to-end).
  CREATE TABLE IF NOT EXISTS outputs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    agent        TEXT NOT NULL,
    title        TEXT NOT NULL,
    format       TEXT NOT NULL,                         -- pptx|docx|xlsx|pdf
    filename     TEXT NOT NULL,
    summary      TEXT,
    created_at   TEXT DEFAULT (datetime('now'))
  );

  -- Per-brief context files (any extension). Raw bytes live on disk under
  -- data/context/<project_id>/; extracted text (capped) is stored here for
  -- injection into agent prompts.
  CREATE TABLE IF NOT EXISTS context_files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    filename    TEXT NOT NULL,
    ext         TEXT DEFAULT '',
    kind        TEXT DEFAULT 'binary',                  -- text|office|pdf|binary
    bytes       INTEGER DEFAULT 0,
    chars       INTEGER DEFAULT 0,
    text        TEXT DEFAULT '',                        -- extracted text (capped)
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_ctx_project ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_projects_brand ON projects(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_project   ON runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_outputs_project ON outputs(project_id);
`);

// --- migrations (add columns to already-created DBs; ignored if present) -----
for (const [col, def] of [
  ['social_handles', "TEXT DEFAULT '{}'"],
  // Auto-discovered (or manually entered) per-competitor handles — { "Competitor Name": { platform: handle } }.
  // Populated by POST /api/handles/lookup when the brief's brand + competitors are typed in.
  ['competitor_handles', "TEXT DEFAULT '{}'"]
]) {
  try { db.exec(`ALTER TABLE projects ADD COLUMN ${col} ${def}`); } catch { /* column exists */ }
}
// Input fingerprint per run — enables reuse of a prior output when the client +
// all inputs are unchanged (saves re-running the model / tokens).
for (const [col, def] of [['cache_key', "TEXT DEFAULT ''"]]) {
  try { db.exec(`ALTER TABLE runs ADD COLUMN ${col} ${def}`); } catch { /* column exists */ }
}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_runs_cache ON runs(cache_key)'); } catch { /* exists */ }

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

module.exports = { db, getSetting, setSetting };
