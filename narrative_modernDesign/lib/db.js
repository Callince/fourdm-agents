// SQLite store (node:sqlite, WAL). One process owns this file — never open it
// from a second process while the server runs (see sqlite-second-process-trap).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = process.env.NARRATIVE_DB || join(ROOT, 'data', 'narrative.sqlite');
mkdirSync(dirname(FILE), { recursive: true });

export const db = new DatabaseSync(FILE);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;`);

db.exec(`
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY, name TEXT, host TEXT, kind TEXT, owner TEXT, lean TEXT,
  language TEXT, region TEXT, country TEXT, factuality REAL, wire INTEGER DEFAULT 0,
  licence TEXT, robots TEXT, feeds TEXT, last_polled INTEGER, last_status TEXT
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT UNIQUE, host TEXT, source_id TEXT,
  title TEXT, summary TEXT, body TEXT, author TEXT, published INTEGER, fetched INTEGER,
  lang TEXT, hash TEXT, shingles TEXT, wire_credit TEXT, origin_id INTEGER,
  links TEXT, full INTEGER DEFAULT 0, via TEXT
);
CREATE INDEX IF NOT EXISTS documents_pub ON documents(published);
CREATE INDEX IF NOT EXISTS documents_host ON documents(host);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(title, summary, body, content='documents', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts(rowid,title,summary,body) VALUES (new.id,new.title,new.summary,new.body); END;
CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE OF title,summary,body ON documents BEGIN
  INSERT INTO documents_fts(documents_fts,rowid,title,summary,body) VALUES('delete',old.id,old.title,old.summary,old.body);
  INSERT INTO documents_fts(rowid,title,summary,body) VALUES (new.id,new.title,new.summary,new.body); END;

CREATE TABLE IF NOT EXISTS document_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER, seen INTEGER, title TEXT, hash TEXT
);

CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY, question TEXT, title TEXT, status TEXT, plan TEXT, created INTEGER,
  refreshed INTEGER, tier TEXT, mode TEXT, sensitive TEXT, data TEXT
);

CREATE TABLE IF NOT EXISTS story_documents (
  story_id TEXT, document_id INTEGER, role TEXT, score REAL, PRIMARY KEY(story_id, document_id)
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, story_id TEXT, text TEXT, speaker TEXT, numbers TEXT, quote TEXT,
  kind TEXT, stance TEXT, evidence TEXT, origins INTEGER, status TEXT, published INTEGER,
  sub_narrative TEXT, primary_source INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS claims_story ON claims(story_id);

CREATE TABLE IF NOT EXISTS social_items (
  id TEXT NOT NULL, story_id TEXT NOT NULL, platform TEXT, author TEXT, text TEXT, url TEXT,
  posted INTEGER, engagement INTEGER, sentiment REAL, stance TEXT, emotion TEXT, lang TEXT,
  geo_from TEXT, sample TEXT, collected INTEGER, PRIMARY KEY (story_id, id)
);
CREATE INDEX IF NOT EXISTS social_story ON social_items(story_id);

CREATE TABLE IF NOT EXISTS lenses (
  story_id TEXT, lens TEXT, version INTEGER, text TEXT, sentences TEXT, stats TEXT,
  writer TEXT, created INTEGER, cost REAL, PRIMARY KEY(story_id, lens)
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT, kind TEXT, started INTEGER,
  finished INTEGER, status TEXT, manifest TEXT, cost REAL DEFAULT 0, tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0, model TEXT
);

CREATE TABLE IF NOT EXISTS story_source_stats (
  story_id TEXT, platform TEXT, target INTEGER, collected INTEGER, zero_reason TEXT,
  last_collected INTEGER, geo_share REAL, PRIMARY KEY(story_id, platform)
);

CREATE TABLE IF NOT EXISTS item_geo (
  item_kind TEXT, item_id TEXT, story_id TEXT, axis TEXT, place_id TEXT, level TEXT, confidence TEXT
);
CREATE INDEX IF NOT EXISTS item_geo_story ON item_geo(story_id, axis);

CREATE TABLE IF NOT EXISTS fetch_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, host TEXT, url TEXT, decision TEXT, status INTEGER, ms INTEGER
);
-- Every outbound fetch logs a row here, forever, with no other pruning — the Sources page's two
-- gateStats() queries scan this table on every load, so it needs an index to stay fast as it grows.
CREATE INDEX IF NOT EXISTS fetch_log_ts ON fetch_log(ts);

CREATE TABLE IF NOT EXISTS tracked (
  id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT, story_id TEXT, created INTEGER, label TEXT
);

CREATE TABLE IF NOT EXISTS editorial_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT, reason TEXT, status TEXT, created INTEGER
);
`);

// Additive migrations (ignored once applied).
for (const m of ['ALTER TABLE social_items ADD COLUMN source_type TEXT', 'ALTER TABLE tracked ADD COLUMN terms TEXT', 'ALTER TABLE tracked ADD COLUMN removed_terms TEXT',
  'ALTER TABLE tracked ADD COLUMN last_sweep INTEGER', 'ALTER TABLE tracked ADD COLUMN apify_last INTEGER',
  'ALTER TABLE social_items ADD COLUMN relevant INTEGER DEFAULT 1', 'ALTER TABLE social_items ADD COLUMN dup_of TEXT', 'ALTER TABLE social_items ADD COLUMN reposts INTEGER DEFAULT 0',
  'ALTER TABLE social_items ADD COLUMN ctype TEXT', 'ALTER TABLE social_items ADD COLUMN scored INTEGER DEFAULT 0', 'ALTER TABLE social_items ADD COLUMN about TEXT', 'ALTER TABLE social_items ADD COLUMN parent TEXT',
  'ALTER TABLE story_source_stats ADD COLUMN dropped INTEGER', 'ALTER TABLE claims ADD COLUMN relevance TEXT', 'ALTER TABLE claims ADD COLUMN roles TEXT', 'ALTER TABLE claims ADD COLUMN opinion INTEGER', 'ALTER TABLE claims ADD COLUMN rscore REAL', 'ALTER TABLE story_source_stats ADD COLUMN dupes INTEGER', 'ALTER TABLE tracked ADD COLUMN yt_last INTEGER', 'ALTER TABLE social_items ADD COLUMN total_comments INTEGER', 'ALTER TABLE story_source_stats ADD COLUMN meta TEXT', 'ALTER TABLE tracked ADD COLUMN start_at INTEGER', 'ALTER TABLE tracked ADD COLUMN end_at INTEGER', 'ALTER TABLE tracked ADD COLUMN from_date TEXT', 'ALTER TABLE tracked ADD COLUMN to_date TEXT']) { try { db.exec(m); } catch {} }
// A post is keyed by story and post, not by post alone: with a global key, a rebuilt story (or two
// stories sharing a post) silently failed to store posts and comments another story already held.
{
  const cols = db.prepare('PRAGMA table_info(social_items)').all();
  if (cols.filter((c) => c.pk > 0).length === 1) {
    const def = cols.map((c) => `${c.name} ${c.type || ''}${c.name === 'id' || c.name === 'story_id' ? ' NOT NULL' : ''}${c.dflt_value != null ? ' DEFAULT ' + c.dflt_value : ''}`).join(', ');
    const names = cols.map((c) => c.name).join(', ');
    db.exec(`BEGIN; CREATE TABLE social_items_v2 (${def}, PRIMARY KEY (story_id, id)); INSERT OR IGNORE INTO social_items_v2 (${names}) SELECT ${names} FROM social_items WHERE story_id IS NOT NULL;
      DROP TABLE social_items; ALTER TABLE social_items_v2 RENAME TO social_items; CREATE INDEX IF NOT EXISTS social_story ON social_items(story_id); CREATE INDEX IF NOT EXISTS social_parent ON social_items(parent); COMMIT;`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS social_parent ON social_items(parent)');
}
// Narrative desk watch: every mention found for a tracked narrative, and each sweep that found them.
db.exec(`CREATE TABLE IF NOT EXISTS watch_items (
  tracker_id INTEGER, ref TEXT, kind TEXT, type TEXT, title TEXT, url TEXT, source TEXT, category TEXT, platform TEXT,
  author TEXT, posted INTEGER, found INTEGER, reach INTEGER, matched TEXT, PRIMARY KEY(tracker_id, ref));
CREATE INDEX IF NOT EXISTS watch_t ON watch_items(tracker_id, posted);
CREATE TABLE IF NOT EXISTS watch_sweeps (id INTEGER PRIMARY KEY AUTOINCREMENT, tracker_id INTEGER, started INTEGER, finished INTEGER, found INTEGER, routes TEXT);`);

export const q = (sql) => db.prepare(sql);
export const now = () => Date.now();

export function getSetting(k, d = null) {
  const r = q('SELECT v FROM settings WHERE k=?').get(k);
  return r ? JSON.parse(r.v) : d;
}
export function setSetting(k, v) {
  q('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
}

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
