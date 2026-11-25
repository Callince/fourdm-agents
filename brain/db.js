// The Brain — persistence layer (built-in node:sqlite, zero dependencies).
// Schema is modelled on human memory systems rather than on chat logs:
//   working memory  -> turns (bounded, decays out of context fast)
//   episodic memory -> memories(kind='episodic')  — "what happened, when"
//   semantic memory -> memories(kind='semantic')  — "what is true"
//   procedural memory -> memories(kind='procedural') — "how I do this"
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const { dataDir } = require('./paths');

// dataDir() is ./data in dev and the OS app-data folder in a packaged build, so
// the same database code works from a repo checkout or from a portable binary.
const db = new DatabaseSync(path.join(dataDir(), 'brain.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL DEFAULT 'New thought',
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Working memory: the running conversation. Only the most recent N turns are
  -- ever sent to a model; everything older must survive via consolidation.
  CREATE TABLE IF NOT EXISTS turns (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    role       TEXT NOT NULL,              -- user|brain
    content    TEXT NOT NULL,
    mode       TEXT,                       -- reflex|focused|deliberate|deep
    trace      TEXT,                       -- JSON: per-region outputs, timings, recalled memory ids
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Long-term memory. strength decays over time and is reinforced on recall,
  -- which is what produces a forgetting curve instead of a flat archive.
  CREATE TABLE IF NOT EXISTS memories (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT NOT NULL,           -- episodic|semantic|procedural
    content       TEXT NOT NULL,
    tags          TEXT DEFAULT '[]',       -- JSON array
    importance    REAL DEFAULT 0.5,        -- 0..1, set at encoding time
    strength      REAL DEFAULT 1.0,        -- decays; reinforced on recall
    access_count  INTEGER DEFAULT 0,
    session_id    INTEGER,
    origin        TEXT DEFAULT 'brain',    -- brain|user|consolidation
    consolidated  INTEGER DEFAULT 0,       -- episodic rows flip to 1 once distilled
    created_at    TEXT DEFAULT (datetime('now')),
    last_accessed TEXT DEFAULT (datetime('now'))
  );

  -- Identity / standing directives. Always injected, never decays. This is the
  -- closest thing the Brain has to a self-concept.
  CREATE TABLE IF NOT EXISTS identity (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    label      TEXT NOT NULL,
    content    TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id);
  CREATE INDEX IF NOT EXISTS idx_mem_kind ON memories(kind);
  CREATE INDEX IF NOT EXISTS idx_mem_strength ON memories(strength);
`);

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

module.exports = { db, getSetting, setSetting };
