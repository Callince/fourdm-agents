// SQLite persistence layer (built-in node:sqlite, zero dependencies)
const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const db = new DatabaseSync(path.join(__dirname, 'data', 'seo-avatar.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS projects (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    brand          TEXT NOT NULL,
    category       TEXT NOT NULL,
    url            TEXT NOT NULL,
    competitors    TEXT NOT NULL,          -- JSON array
    country        TEXT NOT NULL,
    keyword_target TEXT NOT NULL,
    objective      TEXT NOT NULL,
    stage          TEXT DEFAULT 'input',   -- input|discovery|selection|clusters|narratives
    created_at     TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS keywords (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    keyword      TEXT NOT NULL,
    type         TEXT NOT NULL,            -- primary|secondary|related|longtail|competitor|ai
    search_volume INTEGER DEFAULT 0,
    difficulty   INTEGER DEFAULT 0,
    cpc          REAL DEFAULT 0,
    intent       TEXT DEFAULT 'informational',
    brand_rank   INTEGER,                  -- current ranking position of the brand, NULL = not ranking
    optimization TEXT DEFAULT 'Not optimized',
    source       TEXT DEFAULT 'agent',     -- agent|manual
    selected     INTEGER DEFAULT 0,
    selection_score REAL DEFAULT 0,
    selection_reason TEXT,
    cluster_id   INTEGER,
    deleted      INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS clusters (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    name         TEXT NOT NULL,
    pillar       TEXT,
    logic        TEXT,
    reasoning    TEXT,
    total_volume INTEGER DEFAULT 0,
    est_traffic  INTEGER DEFAULT 0,
    sov_target_traffic INTEGER DEFAULT 0,
    sov_plan     TEXT
  );

  CREATE TABLE IF NOT EXISTS narratives (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    cluster_id INTEGER REFERENCES clusters(id),
    data       TEXT NOT NULL               -- JSON blob with narrative, subnarratives, hooks, CTAs, placements, scores
  );

  CREATE TABLE IF NOT EXISTS content_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    items      TEXT NOT NULL,               -- JSON: submitted content plan form
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS content_outputs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    cluster_id INTEGER,
    agent      TEXT NOT NULL,               -- meta|blogWriter|blogRewriter|clusterBlogs|homePage|productPage|landingPage|informativePage|categoryPage
    content_type TEXT NOT NULL,
    title      TEXT NOT NULL,
    format     TEXT NOT NULL,               -- docx|pdf|xlsx|pptx
    filename   TEXT NOT NULL,
    words      INTEGER DEFAULT 0,
    summary    TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_kw_project ON keywords(project_id);
  CREATE INDEX IF NOT EXISTS idx_cl_project ON clusters(project_id);
  CREATE INDEX IF NOT EXISTS idx_out_project ON content_outputs(project_id);

  -- Uploaded Project Brain documents (extracted text only). project_id NULL = shared base.
  CREATE TABLE IF NOT EXISTS brain_docs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id),
    name       TEXT NOT NULL,
    text       TEXT NOT NULL,
    chars      INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_brain_project ON brain_docs(project_id);
`);

// Columns added after the first release: existing databases get them on start.
const kwCols = new Set(db.prepare('PRAGMA table_info(keywords)').all().map(c => c.name));
if (!kwCols.has('competitor_rank')) db.exec('ALTER TABLE keywords ADD COLUMN competitor_rank INTEGER');
if (!kwCols.has('battleground')) db.exec('ALTER TABLE keywords ADD COLUMN battleground TEXT');

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value ?? ''));
}

module.exports = { db, getSetting, setSetting };
