// R+ AI — SQLite persistence layer (built-in node:sqlite, zero dependencies).
// Node 22.5+ (uses DatabaseSync).
//
// The database is the backbone of the network: every brief submission is stored
// as a reusable row keyed by brand, and EVERY agent output is recorded against
// that brief with an input fingerprint. A run is never repeated for the same
// brand + same inputs unless the user explicitly asks for it — the stored output
// is served back instead (no model call, no tokens, no cost).
//
// Runs also record what they actually COST and how long they actually TOOK, so
// the cost and runtime the UI shows before a run stop being estimates as soon as
// there is real history for that agent + model.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* exists */ }

const db = new DatabaseSync(path.join(DATA_DIR, 'rplus.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- One row per brief. Auto-fill pulls the most recent brief for a given brand.
  -- Every field on the R+ form lives here.
  CREATE TABLE IF NOT EXISTS projects (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    brand               TEXT NOT NULL,              -- Brand Name (mandatory)
    category            TEXT DEFAULT '',            -- Brand Category
    url                 TEXT DEFAULT '',            -- Brand URL
    competitors         TEXT DEFAULT '[]',          -- JSON array
    period_start        TEXT DEFAULT '',            -- ISO date — strategy build-up start
    period_end          TEXT DEFAULT '',            -- ISO date — strategy build-up end
    objective           TEXT DEFAULT '',            -- Objective of the campaign
    inorganic_budget    TEXT DEFAULT '',            -- Budgets for in-organic push
    geography           TEXT DEFAULT '',            -- optional; sharpens subreddit + audience work
    output_format       TEXT DEFAULT 'docx',        -- pptx|docx|xlsx|pdf
    skills              TEXT DEFAULT '[]',          -- JSON array of selected skill ids
    reddit_presence     TEXT DEFAULT '{}',          -- JSON, auto-discovered brand presence
    competitor_presence TEXT DEFAULT '{}',          -- JSON { competitor: {...} }, auto-discovered
    agents_enabled      TEXT DEFAULT NULL,          -- JSON array of optional agent keys; NULL = all on
    stage               TEXT DEFAULT 'brief',
    created_at          TEXT DEFAULT (datetime('now')),
    updated_at          TEXT DEFAULT (datetime('now'))
  );

  -- Every agent execution against a brief. data = the JSON output blob, so each
  -- run is independently retrievable and updatable. cache_key is the input
  -- fingerprint that makes re-runs unnecessary.
  CREATE TABLE IF NOT EXISTS runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    brand        TEXT DEFAULT '',                   -- denormalised for brand-level lookup
    agent        TEXT NOT NULL,                     -- brand|algorithm|rules|strategy|execution|verify
    model        TEXT DEFAULT '',                   -- resolved model id used for the run
    status       TEXT DEFAULT 'pending',            -- pending|running|done|error
    mode         TEXT DEFAULT '',                   -- live|cached|degraded|verified|sharpened
    summary      TEXT DEFAULT '',
    data         TEXT DEFAULT '{}',                 -- JSON output
    cache_key    TEXT DEFAULT '',
    elapsed_ms   INTEGER DEFAULT 0,                 -- measured wall-clock for the run
    tokens_in    INTEGER DEFAULT 0,                 -- measured prompt tokens (provider-reported)
    tokens_out   INTEGER DEFAULT 0,                 -- measured completion tokens
    cost_usd     REAL    DEFAULT 0,                 -- measured cost of the run
    error        TEXT,
    created_at   TEXT DEFAULT (datetime('now')),
    updated_at   TEXT DEFAULT (datetime('now'))
  );

  -- Generated deliverables.
  CREATE TABLE IF NOT EXISTS outputs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    agent        TEXT NOT NULL,
    title        TEXT NOT NULL,
    format       TEXT NOT NULL,                     -- pptx|docx|xlsx|pdf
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
    kind        TEXT DEFAULT 'binary',              -- text|office|pdf|binary
    bytes       INTEGER DEFAULT 0,
    chars       INTEGER DEFAULT 0,
    text        TEXT DEFAULT '',                    -- extracted text (capped)
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_ctx_project     ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_projects_brand  ON projects(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_project    ON runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_runs_brand      ON runs(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_cache      ON runs(cache_key);
  CREATE INDEX IF NOT EXISTS idx_runs_agentmodel ON runs(agent, model);
  CREATE INDEX IF NOT EXISTS idx_outputs_project ON outputs(project_id);
`);

// --- migrations (add columns to already-created DBs; ignored if present) -----
for (const [table, col, def] of [
  ['projects', 'geography',           "TEXT DEFAULT ''"],
  ['projects', 'reddit_presence',     "TEXT DEFAULT '{}'"],
  ['projects', 'competitor_presence', "TEXT DEFAULT '{}'"],
  ['projects', 'agents_enabled',      'TEXT DEFAULT NULL'],
  ['runs',     'elapsed_ms',          'INTEGER DEFAULT 0'],
  ['runs',     'tokens_in',           'INTEGER DEFAULT 0'],
  ['runs',     'tokens_out',          'INTEGER DEFAULT 0'],
  ['runs',     'cost_usd',            'REAL DEFAULT 0']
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
