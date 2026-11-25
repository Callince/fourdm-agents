// Performance Marketing - Team — SQLite persistence layer (built-in node:sqlite,
// zero dependencies). Node 22.5+ (uses DatabaseSync).
//
// The database is the backbone of the whole network: every Agent 1 submission is
// stored as a reusable "brief" keyed by brand, and EVERY agent output is recorded
// against that brief with an input fingerprint. A run is never repeated for the
// same brand + same inputs unless the user explicitly asks for a re-run — the
// stored output is served back instead (no model call, no tokens).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* exists */ }

const db = new DatabaseSync(path.join(DATA_DIR, 'performance-team.sqlite'));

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
    -- Planning Requirement — the tick-box matrix + free-text market places.
    -- JSON: { search:[..], display:bool, meta:[..], dsp:bool,
    --         marketplace:'', quickcom:'', other_platforms:'' }
    planning             TEXT DEFAULT '{}',
    key_brand_message    TEXT DEFAULT '',
    period               TEXT DEFAULT '',
    influencer_brief     TEXT DEFAULT '',               -- Influencer Marketing brief
    budget               TEXT DEFAULT '',               -- optional working budget
    output_format        TEXT DEFAULT 'pptx',           -- pptx|docx|xlsx|pdf
    skills               TEXT DEFAULT '[]',             -- JSON array of selected Claude skill ids
    social_handles       TEXT DEFAULT '{}',             -- JSON map { platform: handle|url }, auto-discovered
    competitor_handles   TEXT DEFAULT '{}',             -- JSON { competitor: { platform: handle } }, auto-discovered
    ad_accounts          TEXT DEFAULT '{}',             -- JSON map { source: account id/url } (GA4, GSC, Meta…)
    -- Which OPTIONAL agents this brief runs. JSON array of agent keys; absent /
    -- null means "all optional agents on" (the default for an existing brief).
    agents_enabled       TEXT DEFAULT NULL,
    stage                TEXT DEFAULT 'brief',
    created_at           TEXT DEFAULT (datetime('now')),
    updated_at           TEXT DEFAULT (datetime('now'))
  );

  -- Every agent execution against a project. data = JSON output blob for that
  -- agent, so each run is independently retrievable and updatable. cache_key is
  -- the input fingerprint that makes re-runs unnecessary.
  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    brand       TEXT DEFAULT '',                        -- denormalised for brand-level lookup
    agent       TEXT NOT NULL,                          -- agent key: brand_research|objective|...
    model       TEXT DEFAULT '',                        -- resolved model id used for the run
    status      TEXT DEFAULT 'pending',                 -- pending|running|done|error
    mode        TEXT DEFAULT '',                        -- live|cached
    summary     TEXT DEFAULT '',
    data        TEXT DEFAULT '{}',                      -- JSON output
    cache_key   TEXT DEFAULT '',
    error       TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  -- Generated deliverables.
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

  CREATE INDEX IF NOT EXISTS idx_ctx_project    ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_projects_brand ON projects(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_project   ON runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_runs_brand     ON runs(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_cache     ON runs(cache_key);
  CREATE INDEX IF NOT EXISTS idx_outputs_project ON outputs(project_id);
`);

// --- migrations (add columns to already-created DBs; ignored if present) -----
for (const [table, col, def] of [
  ['projects', 'planning',         "TEXT DEFAULT '{}'"],
  ['projects', 'influencer_brief', "TEXT DEFAULT ''"],
  ['projects', 'budget',           "TEXT DEFAULT ''"],
  ['projects', 'ad_accounts',        "TEXT DEFAULT '{}'"],
  ['projects', 'competitor_handles', "TEXT DEFAULT '{}'"],
  ['projects', 'agents_enabled',     'TEXT DEFAULT NULL'],
  ['runs',     'brand',            "TEXT DEFAULT ''"],
  ['runs',     'cache_key',        "TEXT DEFAULT ''"]
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); } catch { /* column exists */ }
}

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

module.exports = { db, getSetting, setSetting };
