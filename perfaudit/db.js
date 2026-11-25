// Performance Audit+ — SQLite persistence (built-in node:sqlite, zero dependencies).
//
// Every brief is stored against the brand; every agent output is stored with a
// fingerprint of its inputs, so the same audit is never paid for twice; and the
// measured snapshot — the one set of numbers the whole audit quotes — is stored
// per brief so the dashboard, the agents and the exports cannot disagree.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* exists */ }

// PERFAUDIT_DB lets a test point at a scratch database. Unset — always, in
// normal use — this is the real one, unchanged.
const DB_FILE = process.env.PERFAUDIT_DB || path.join(DATA_DIR, 'perfaudit.sqlite');
try { fs.mkdirSync(path.dirname(DB_FILE), { recursive: true }); } catch { /* exists */ }

const db = new DatabaseSync(DB_FILE);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

  CREATE TABLE IF NOT EXISTS projects (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    brand             TEXT NOT NULL,
    category          TEXT DEFAULT '',
    url               TEXT DEFAULT '',
    competitors       TEXT DEFAULT '[]',     -- JSON [{name, url}] — up to 6
    geography         TEXT DEFAULT '',       -- market; drives ad-library country + DataForSEO location
    audit_start       TEXT DEFAULT '',       -- ISO date — audit window start
    audit_end         TEXT DEFAULT '',       -- ISO date — audit window end
    objective         TEXT DEFAULT '',
    planned_budget    TEXT DEFAULT '',       -- planned spend for the window, free text ("12 lakh")
    ga4_property      TEXT DEFAULT '',       -- GA4 property id, used with the direct service-account path
    gsc_site          TEXT DEFAULT '',       -- Search Console site, used with the direct path
    windsor_accounts  TEXT DEFAULT '{}',     -- JSON {connector: [account ids]} — explicit selection
    meta_ad_accounts  TEXT DEFAULT '[]',     -- JSON [ad account ids] for the direct Meta path
    influencer_roster TEXT DEFAULT '',       -- one influencer per line: name | platform | handle | fee
    output_format     TEXT DEFAULT 'docx',
    skills            TEXT DEFAULT '[]',
    agents_enabled    TEXT DEFAULT NULL,     -- JSON array of optional agents switched on; NULL = all
    stage             TEXT DEFAULT 'brief',
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    brand        TEXT DEFAULT '',
    agent        TEXT NOT NULL,
    model        TEXT DEFAULT '',
    status       TEXT DEFAULT 'pending',
    mode         TEXT DEFAULT '',            -- live|cached|degraded|verified|sharpened
    summary      TEXT DEFAULT '',
    data         TEXT DEFAULT '{}',
    cache_key    TEXT DEFAULT '',
    elapsed_ms   INTEGER DEFAULT 0,
    tokens_in    INTEGER DEFAULT 0,
    tokens_out   INTEGER DEFAULT 0,
    cost_usd     REAL    DEFAULT 0,
    error        TEXT,
    created_at   TEXT DEFAULT (datetime('now')),
    updated_at   TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS outputs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    agent       TEXT NOT NULL,
    title       TEXT NOT NULL,
    format      TEXT NOT NULL,
    filename    TEXT NOT NULL,
    summary     TEXT,
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS context_files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    filename    TEXT NOT NULL,
    ext         TEXT DEFAULT '',
    kind        TEXT DEFAULT 'binary',
    bytes       INTEGER DEFAULT 0,
    chars       INTEGER DEFAULT 0,
    text        TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now'))
  );

  -- The measured snapshot: one row per build. The latest is the audit's numbers.
  CREATE TABLE IF NOT EXISTS snapshots (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    window_from  TEXT DEFAULT '',
    window_to    TEXT DEFAULT '',
    data         TEXT DEFAULT '{}',
    built_at     TEXT DEFAULT (datetime('now'))
  );

  -- Signed-in Google / Facebook logins — one row per account (typically one per
  -- client). Holds the provider's token, never a password. A brief does not name
  -- a connection: at audit time the app uses whichever login can see the brand's
  -- GA4 property, Search Console site or ad account.
  CREATE TABLE IF NOT EXISTS connections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    provider    TEXT NOT NULL,             -- google | meta
    subject     TEXT NOT NULL,             -- Google email / Facebook user id
    label       TEXT DEFAULT '',           -- what the user sees (email / Facebook name)
    token       TEXT NOT NULL,             -- Google refresh token / Meta long-lived token
    scopes      TEXT DEFAULT '',
    expires     TEXT DEFAULT '',           -- ISO; Meta only (Google refresh tokens do not expire)
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now')),
    UNIQUE(provider, subject)
  );

  CREATE INDEX IF NOT EXISTS idx_ctx_project     ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_projects_brand  ON projects(brand);
  CREATE INDEX IF NOT EXISTS idx_runs_project    ON runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_runs_cache      ON runs(cache_key);
  CREATE INDEX IF NOT EXISTS idx_runs_agentmodel ON runs(agent, model);
  CREATE INDEX IF NOT EXISTS idx_outputs_project ON outputs(project_id);
  CREATE INDEX IF NOT EXISTS idx_snap_project    ON snapshots(project_id);
`);

// Migrations for databases created before a column existed.
for (const [table, col, def] of [
  ['projects', 'meta_ad_accounts', "TEXT DEFAULT '[]'"],
  // A snapshot belongs to a BRAND, not just to a project row. Without this, a
  // brief edited from one brand to another served the previous brand's measured
  // numbers under the new brand's name.
  ['snapshots', 'brand', "TEXT DEFAULT ''"],
  // 1 when the provider sent no usage frame and the tokens were estimated from
  // the text, so a guessed cost is never shown as a measured one.
  ['runs', 'usage_estimated', 'INTEGER DEFAULT 0']
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); } catch { /* exists */ }
}

// Backfill snapshots.brand from the brand recorded inside each stored snapshot,
// so rows written before the column existed stay findable by their own brand.
try {
  const stale = db.prepare("SELECT id, data FROM snapshots WHERE brand IS NULL OR brand = ''").all();
  const set = db.prepare('UPDATE snapshots SET brand = ? WHERE id = ?');
  for (const r of stale) {
    let b = ''; try { b = String(JSON.parse(r.data).brand || ''); } catch { /* unreadable */ }
    if (b) set.run(b, r.id);
  }
} catch { /* nothing to backfill */ }

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

// ---- keep committed writes in the main database file ----------------------------
// In WAL mode a write lands in perfaudit.sqlite-wal and reaches perfaudit.sqlite
// only at a checkpoint, which SQLite runs on its own only once the WAL passes
// ~1000 pages. On 2026-09-16 the live server's WAL was unlinked from disk while
// the process still held it open: 21 agent runs, 3 snapshots and 3 exports existed
// only in a deleted file, one restart away from gone. They were recovered from
// /proc/<pid>/fd.
//
// A checkpoint writes into the main file, which stays on disk even if the WAL is
// orphaned, so checkpointing on a timer bounds what any such event can cost.
// PASSIVE never waits on a reader or writer. unref() so a test or one-off script
// that loads this module still exits.
//
// ponytail: a 60-second exposure window. Checkpoint after each write if even a
// minute of agent output is too much to risk.
const checkpoint = (mode = 'PASSIVE') => { try { db.exec(`PRAGMA wal_checkpoint(${mode})`); } catch { /* busy: next tick */ } };
setInterval(checkpoint, 60000).unref();

module.exports = { db, getSetting, setSetting, checkpoint };
