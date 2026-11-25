// WebTester+ — SQLite persistence (built-in node:sqlite, zero dependencies).
//
// Four things are stored:
//   clients  one row per brand (Form 1): name, category, site, competitors.
//   audits   one run of the testing network against a client — which areas were
//            ticked, the options, and where its probe evidence lives on disk.
//   results  one row per agent per audit — the finished analysis as JSON.
//   builds   every Builder request and the code it produced.
//
// The heavy evidence (probe JSON, screenshots, link-check results) lives in
// data/audits/<id>/ rather than in the database: it runs to megabytes per audit
// and is only ever read whole.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

// WT_DATA_DIR moves all state (database, audits, screenshots) — e.g. to a
// mounted volume, or to a throwaway directory for the test suite.
const DATA_DIR = process.env.WT_DATA_DIR ? path.resolve(process.env.WT_DATA_DIR) : path.join(__dirname, 'data');
const AUDIT_DIR = path.join(DATA_DIR, 'audits');
fs.mkdirSync(AUDIT_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'webtester.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

  CREATE TABLE IF NOT EXISTS clients (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    brand       TEXT NOT NULL,
    category    TEXT DEFAULT '',
    url         TEXT NOT NULL,
    competitors TEXT DEFAULT '[]',          -- JSON array of URLs (up to 6)
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS audits (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id   INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    scope       TEXT DEFAULT '[]',          -- JSON array of agent keys (the ticked boxes)
    options     TEXT DEFAULT '{}',          -- JSON: pages, mobile, forms mode, language…
    status      TEXT DEFAULT 'queued',      -- queued|probing|analysing|done|error|stopped
    phase       TEXT DEFAULT '',
    error       TEXT DEFAULT '',
    summary     TEXT DEFAULT '{}',          -- JSON scorecard
    cost        REAL DEFAULT 0,
    started_at  TEXT DEFAULT (datetime('now')),
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS results (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_id    INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    agent       TEXT NOT NULL,
    model       TEXT DEFAULT '',
    status      TEXT DEFAULT 'pending',     -- pending|running|done|error|skipped
    score       INTEGER,                    -- measured score 0-100 (computed in code)
    data        TEXT DEFAULT '{}',          -- JSON analysis
    cost        REAL DEFAULT 0,
    tokens_in   INTEGER DEFAULT 0,
    tokens_out  INTEGER DEFAULT 0,
    error       TEXT DEFAULT '',
    started_at  TEXT,
    finished_at TEXT,
    UNIQUE(audit_id, agent)
  );

  CREATE TABLE IF NOT EXISTS builds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id   INTEGER REFERENCES clients(id) ON DELETE CASCADE,
    audit_id    INTEGER,
    agent       TEXT DEFAULT '',
    request     TEXT DEFAULT '',
    target_url  TEXT DEFAULT '',
    model       TEXT DEFAULT '',
    output      TEXT DEFAULT '{}',
    status      TEXT DEFAULT 'running',
    error       TEXT DEFAULT '',
    cost        REAL DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now'))
  );
`);

const getSetting = key => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key); return r ? r.value : null; };
const setSetting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value == null ? '' : String(value));
const allSettings = () => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));

const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const clientRow = r => r && ({ ...r, competitors: J(r.competitors, []) });
const auditRow = r => r && ({ ...r, scope: J(r.scope, []), options: J(r.options, {}), summary: J(r.summary, {}) });
const resultRow = r => r && ({ ...r, data: J(r.data, {}) });

const clients = {
  list: () => db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM audits a WHERE a.client_id = c.id) AS audits,
      (SELECT MAX(started_at) FROM audits a WHERE a.client_id = c.id) AS last_audit
      FROM clients c ORDER BY c.updated_at DESC`).all().map(clientRow),
  get: id => clientRow(db.prepare('SELECT * FROM clients WHERE id = ?').get(id)),
  findByUrl: url => clientRow(db.prepare('SELECT * FROM clients WHERE url = ? ORDER BY id DESC').get(url)),
  create: c => Number(db.prepare('INSERT INTO clients (brand, category, url, competitors) VALUES (?, ?, ?, ?)')
    .run(c.brand, c.category || '', c.url, JSON.stringify(c.competitors || [])).lastInsertRowid),
  update: (id, c) => db.prepare(`UPDATE clients SET brand = ?, category = ?, url = ?, competitors = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(c.brand, c.category || '', c.url, JSON.stringify(c.competitors || []), id),
  remove: id => db.prepare('DELETE FROM clients WHERE id = ?').run(id)
};

const audits = {
  list: clientId => db.prepare('SELECT * FROM audits WHERE client_id = ? ORDER BY id DESC').all(clientId).map(auditRow),
  recent: (n = 20) => db.prepare(`SELECT a.*, c.brand FROM audits a JOIN clients c ON c.id = a.client_id ORDER BY a.id DESC LIMIT ?`).all(n).map(auditRow),
  get: id => auditRow(db.prepare('SELECT * FROM audits WHERE id = ?').get(id)),
  create: (clientId, scope, options) => Number(db.prepare('INSERT INTO audits (client_id, scope, options) VALUES (?, ?, ?)')
    .run(clientId, JSON.stringify(scope), JSON.stringify(options || {})).lastInsertRowid),
  set: (id, fields) => {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE audits SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  },
  remove: id => db.prepare('DELETE FROM audits WHERE id = ?').run(id),
  dir: id => { const d = path.join(AUDIT_DIR, String(id)); fs.mkdirSync(d, { recursive: true }); return d; }
};

const results = {
  forAudit: id => db.prepare('SELECT * FROM results WHERE audit_id = ?').all(id).map(resultRow),
  get: (auditId, agent) => resultRow(db.prepare('SELECT * FROM results WHERE audit_id = ? AND agent = ?').get(auditId, agent)),
  upsert: (auditId, agent, fields) => {
    db.prepare('INSERT INTO results (audit_id, agent) VALUES (?, ?) ON CONFLICT(audit_id, agent) DO NOTHING').run(auditId, agent);
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE results SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE audit_id = ? AND agent = ?`).run(...vals, auditId, agent);
  }
};

const builds = {
  create: b => Number(db.prepare('INSERT INTO builds (client_id, audit_id, agent, request, target_url, model) VALUES (?, ?, ?, ?, ?, ?)')
    .run(b.client_id || null, b.audit_id || null, b.agent || '', b.request || '', b.target_url || '', b.model || '').lastInsertRowid),
  set: (id, fields) => {
    const keys = Object.keys(fields);
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE builds SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  },
  get: id => { const r = db.prepare('SELECT * FROM builds WHERE id = ?').get(id); return r && { ...r, output: J(r.output, {}) }; },
  list: clientId => db.prepare('SELECT id, client_id, audit_id, agent, request, target_url, model, status, cost, created_at FROM builds WHERE client_id = ? ORDER BY id DESC').all(clientId)
};

// A run that was mid-flight when the SERVER died will never finish; say so
// rather than leaving it "probing" forever. Called by server.start() only —
// running it at require() time let any script that merely imported this module
// mark a live audit in the running server as interrupted.
function recoverInterrupted() {
  db.exec(`UPDATE audits SET status = 'error', error = 'Interrupted — the server restarted while this audit was running. Re-run it.'
           WHERE status IN ('queued', 'probing', 'analysing')`);
  db.exec(`UPDATE results SET status = 'error', error = 'Interrupted by a server restart' WHERE status = 'running'`);
  db.exec(`UPDATE builds SET status = 'error', error = 'Interrupted by a server restart' WHERE status = 'running'`);
}

module.exports = { db, getSetting, setSetting, allSettings, clients, audits, results, builds, recoverInterrupted, DATA_DIR, AUDIT_DIR };
