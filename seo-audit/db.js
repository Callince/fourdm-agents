// SEO Audit Team — SQLite persistence layer (built-in node:sqlite, zero
// dependencies). Node 22.5+ (uses DatabaseSync).
//
// The database is the backbone of the whole network: Agent 1 (the form builder)
// writes one reusable "audit brief" per brand, and EVERY agent output is recorded
// against that brief with an input fingerprint. An audit is never repeated for
// the same brand + same inputs unless the user explicitly asks for a re-run — the
// stored output is served back instead (no model call, no tokens).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* exists */ }

const db = new DatabaseSync(path.join(DATA_DIR, 'seo-audit.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- One row per client, written by the Agent 1 form. Every field the audit
  -- network needs lives here: who the brand is, who it is measured against, the
  -- window being audited, the two periods being compared, and which audits were
  -- ticked.
  CREATE TABLE IF NOT EXISTS projects (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    brand                TEXT NOT NULL,                 -- mandatory
    category             TEXT DEFAULT '',               -- category of the brand
    url                  TEXT DEFAULT '',               -- brand URL
    competitors          TEXT DEFAULT '[]',             -- JSON array (up to 6)
    geography            TEXT DEFAULT '',               -- market — drives every API locale
    -- Audit Type: 'point_in_time' | 'comparative' | 'both'. This is the single
    -- switch Agent 4 reads to decide whether it is auditing ONE window or
    -- measuring the delta between two.
    audit_type           TEXT DEFAULT 'point_in_time',
    audit_start          TEXT DEFAULT '',               -- YYYY-MM-DD
    audit_end            TEXT DEFAULT '',               -- YYYY-MM-DD
    -- Compare SEO status: month-on-month or year-on-year, previous vs current.
    compare_basis        TEXT DEFAULT 'month',          -- month | year
    compare_previous     TEXT DEFAULT '',               -- YYYY-MM (month basis) or YYYY (year basis)
    compare_current      TEXT DEFAULT '',               -- YYYY-MM or YYYY
    -- The tick-box audit matrix — JSON array of audit ids (see server.js
    -- AUDIT_TYPES). Every optional agent in the pipeline is gated on this.
    audit_scope          TEXT DEFAULT '[]',
    notes                TEXT DEFAULT '',               -- anything else the auditor should know
    seo_accounts         TEXT DEFAULT '{}',             -- JSON { source: id/url } (GSC, GA4, GBP, GMC…)
    competitor_handles   TEXT DEFAULT '{}',             -- JSON { competitor: { website, … } }, auto-discovered
    skills               TEXT DEFAULT '[]',             -- JSON array of selected skill ids
    output_format        TEXT DEFAULT 'docx',           -- pptx|docx|xlsx|pdf
    stage                TEXT DEFAULT 'brief',
    created_at           TEXT DEFAULT (datetime('now')),
    updated_at           TEXT DEFAULT (datetime('now'))
  );

  -- Every agent execution against a brief. data = JSON output blob for that
  -- agent, so each run is independently retrievable and updatable. cache_key is
  -- the input fingerprint that makes re-runs unnecessary.
  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    brand       TEXT DEFAULT '',                        -- denormalised for brand-level lookup
    agent       TEXT NOT NULL,                          -- agent key: form|context|algo|auditor|…
    model       TEXT DEFAULT '',                        -- resolved model id used for the run
    status      TEXT DEFAULT 'pending',                 -- pending|running|done|error
    mode        TEXT DEFAULT '',                        -- live|cached|degraded|verified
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
  -- injection into agent prompts — this is how an existing audit deck, a
  -- keyword sheet or a crawl export actually reaches the models.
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

  -- One assembled connector snapshot per brief. Gathering it means dozens of
  -- Ahrefs / DataForSEO / Semrush / SERP / Apify calls and takes ~10 minutes; it
  -- was held only in memory, so every service restart and every brief save threw
  -- it away and the next agent paid for it again. Keyed by brief + the inputs
  -- that change what gets fetched, and aged out by TTL so the numbers stay current.
  CREATE TABLE IF NOT EXISTS context_cache (
    cache_key   TEXT PRIMARY KEY,
    project_id  INTEGER NOT NULL,
    payload     TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_ctxcache_proj   ON context_cache(project_id);
  CREATE INDEX IF NOT EXISTS idx_ctx_project     ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_projects_brand  ON projects(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_project    ON runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_runs_brand      ON runs(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_cache      ON runs(cache_key);
  CREATE INDEX IF NOT EXISTS idx_outputs_project ON outputs(project_id);
`);

// --- migrations (add columns to already-created DBs; ignored if present) -----
for (const [table, col, def] of [
  ['projects', 'audit_type',        "TEXT DEFAULT 'point_in_time'"],
  ['projects', 'audit_start',       "TEXT DEFAULT ''"],
  ['projects', 'audit_end',         "TEXT DEFAULT ''"],
  ['projects', 'compare_basis',     "TEXT DEFAULT 'month'"],
  ['projects', 'compare_previous',  "TEXT DEFAULT ''"],
  ['projects', 'compare_current',   "TEXT DEFAULT ''"],
  ['projects', 'audit_scope',       "TEXT DEFAULT '[]'"],
  ['projects', 'notes',             "TEXT DEFAULT ''"],
  ['projects', 'seo_accounts',      "TEXT DEFAULT '{}'"],
  ['projects', 'competitor_handles', "TEXT DEFAULT '{}'"],
  ['projects', 'skills',            "TEXT DEFAULT '[]'"],
  ['runs',     'brand',             "TEXT DEFAULT ''"],
  ['runs',     'cache_key',         "TEXT DEFAULT ''"],
  // When this run was written to the vector knowledge base. NULL/'' means it
  // exists locally but not in Pinecone, which is what the backfill queue counts.
  ['runs',     'vector_synced',     "TEXT DEFAULT ''"],
  // What this run actually spent. Without it there is no way to tell an
  // expensive agent from a cheap one, or to prove a cache hit saved anything.
  ['runs',     'tokens_in',          'INTEGER DEFAULT 0'],
  ['runs',     'tokens_out',         'INTEGER DEFAULT 0'],
  ['runs',     'cost_usd',           'REAL DEFAULT 0'],
  ['runs',     'llm_calls',          'INTEGER DEFAULT 0']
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
