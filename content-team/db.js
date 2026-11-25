// Content - Team — SQLite persistence layer (built-in node:sqlite, zero
// dependencies). Node 22.5+ (uses DatabaseSync).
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

const db = new DatabaseSync(path.join(DATA_DIR, 'content-team.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- One row per Agent 1 submission (a "brief"). Auto-fill pulls the most recent
  -- brief for a given brand. Every field any of the eight Content workflows asks
  -- for lives here — the union of the eight library forms, plus the content
  -- specification that governs how the piece is written.
  CREATE TABLE IF NOT EXISTS projects (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    brand                TEXT NOT NULL,                 -- mandatory
    category             TEXT DEFAULT '',               -- brand category
    url                  TEXT DEFAULT '',               -- brand URL
    competitors          TEXT DEFAULT '[]',             -- JSON array (up to 6 used by the prompts)
    geography            TEXT DEFAULT '',
    audience             TEXT DEFAULT '',               -- audience segments
    -- WHICH WORKFLOW THIS BRIEF RUNS. One of the eight Content-group ids in
    -- pipeline.js (blog | blog_rewrite | cluster | home | category | product |
    -- landing | informative). It selects the writer agent, and therefore the
    -- form the UI renders and the chain the network executes.
    content_type         TEXT DEFAULT 'blog',
    -- Content specification — the constraints the piece is graded against.
    -- JSON: { page_type:'', work_type:'', tone:'', locale:'', reading_level:'',
    --         author_entity:'', must_cover:'', must_avoid:'', banned_terms:'',
    --         cta_goal:'', cta_url:'', internal_links:'', product_focus:'',
    --         compliance:'', cms:'', publish_url:'', surfaces:[..] }
    spec                 TEXT DEFAULT '{}',
    objective            TEXT DEFAULT '',               -- commercial objective for this content
    period               TEXT DEFAULT '',               -- publication period / freshness anchor
    -- Keyword + content inputs the eight library forms take directly.
    primary_keywords     TEXT DEFAULT '',               -- "Primary keyword(s)" / "Target keyword(s)"
    secondary_keywords   TEXT DEFAULT '',               -- cluster, category, product, landing, informative
    longtail_keywords    TEXT DEFAULT '',               -- category, product, landing, informative
    narrative            TEXT DEFAULT '',               -- "Narrative / topic"
    word_count           TEXT DEFAULT '1200',           -- words per piece
    content_outputs      TEXT DEFAULT '1',              -- number of pieces / blogs / pages
    source_content       TEXT DEFAULT '',               -- the blog/page to rewrite, pasted in full
    source_url           TEXT DEFAULT '',               -- …or its URL, which is crawled instead
    output_format        TEXT DEFAULT 'docx',           -- pptx|docx|xlsx|pdf
    skills               TEXT DEFAULT '[]',             -- JSON array of selected skill ids
    seo_accounts         TEXT DEFAULT '{}',             -- JSON { source: id/url } (GSC, GA4, Ahrefs project…)
    competitor_handles   TEXT DEFAULT '{}',             -- JSON { competitor: { website, … } }, auto-discovered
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
    agent       TEXT NOT NULL,                          -- agent key: brand|algorithm|audit_deck|...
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
  -- injection into agent prompts — this is how the keyword/meta Excel sheets and
  -- audit decks the library prompts refer to actually reach the models.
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
  -- Ahrefs / DataForSEO / SERP / Apify calls and takes ~10 minutes; it was held
  -- only in memory, so every service restart and every brief save threw it away
  -- and the next agent paid for it again. Keyed by brief + the inputs that
  -- change what gets fetched, and aged out by TTL so the numbers stay current.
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
  ['projects', 'content_type',       "TEXT DEFAULT 'blog'"],
  ['projects', 'spec',               "TEXT DEFAULT '{}'"],
  ['projects', 'audience',           "TEXT DEFAULT ''"],
  ['projects', 'primary_keywords',   "TEXT DEFAULT ''"],
  ['projects', 'secondary_keywords', "TEXT DEFAULT ''"],
  ['projects', 'longtail_keywords',  "TEXT DEFAULT ''"],
  ['projects', 'narrative',          "TEXT DEFAULT ''"],
  ['projects', 'word_count',         "TEXT DEFAULT '1200'"],
  ['projects', 'content_outputs',    "TEXT DEFAULT '1'"],
  ['projects', 'source_content',     "TEXT DEFAULT ''"],
  ['projects', 'source_url',         "TEXT DEFAULT ''"],
  ['projects', 'seo_accounts',       "TEXT DEFAULT '{}'"],
  ['projects', 'competitor_handles', "TEXT DEFAULT '{}'"],
  ['runs',     'brand',              "TEXT DEFAULT ''"],
  ['runs',     'cache_key',          "TEXT DEFAULT ''"],
  // When this run was written to the vector knowledge base. NULL/'' means it
  // exists locally but not in Pinecone, which is what the backfill queue counts.
  ['runs',     'vector_synced',      "TEXT DEFAULT ''"],
  // What this run actually spent. Without it there is no way to tell an
  // expensive agent from a cheap one, or to prove a cache hit saved anything.
  ['runs',     'tokens_in',           'INTEGER DEFAULT 0'],
  ['runs',     'tokens_out',          'INTEGER DEFAULT 0'],
  ['runs',     'cost_usd',            'REAL DEFAULT 0'],
  ['runs',     'llm_calls',           'INTEGER DEFAULT 0']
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
