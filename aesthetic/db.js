// Aesthetic+ — SQLite persistence (built-in node:sqlite, zero dependencies).
//
// What is stored:
//   brands   one row per Form 1 submission: name, category, site, competitors,
//            the brand's own font family, and the parsed brand-guideline doc.
//   runs     one pass of the network over a brand — which aspects were asked
//            for, the options, and where the harness evidence lives on disk.
//   results  one row per agent per run (the finished analysis as JSON).
//   options  the 5–6 design OPTIONS an aspect agent produced, one row each, so
//            a single option can be deep-dived, exported or pushed to Figma on
//            its own without re-running the aspect.
//   deepdives one row per option that has been taken to implementation depth.
//   refs     the reference corpus: every site the discovery engine found, why
//            it qualified, and what was measured on it. Cached across runs by
//            category so a second brand in the same category starts warm.
//
// Heavy evidence (harness JSON, screenshots, scraped reference pages) lives in
// data/runs/<id>/ — megabytes per run, only ever read whole.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

/* A test must never be able to write to the live database. `node --test` sets
   NODE_TEST_CONTEXT, so a test file that forgets to point AP_DATA_DIR
   somewhere disposable gets a throwaway directory instead of this app's real
   studies. (An empty, stopped study appeared in the live data during this
   build and could not be attributed to any deliberate action — once is enough.) */
const DATA_DIR = process.env.AP_DATA_DIR
  ? path.resolve(process.env.AP_DATA_DIR)
  : process.env.NODE_TEST_CONTEXT
    ? fs.mkdtempSync(path.join(require('os').tmpdir(), 'aesthetic-test-'))
    : path.join(__dirname, 'data');
const RUN_DIR = path.join(DATA_DIR, 'runs');
fs.mkdirSync(RUN_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'aesthetic.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

  CREATE TABLE IF NOT EXISTS brands (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    brand       TEXT NOT NULL,
    category    TEXT DEFAULT '',
    url         TEXT NOT NULL,
    competitors TEXT DEFAULT '[]',        -- JSON array of URLs
    font_family TEXT DEFAULT '',          -- the font family per the brand guidelines
    guideline   TEXT DEFAULT '{}',        -- JSON: parsed brand-guideline document
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    brand_id    INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    scope       TEXT DEFAULT '[]',        -- JSON array of agent keys
    options     TEXT DEFAULT '{}',        -- JSON run options
    status      TEXT DEFAULT 'queued',    -- queued|reading|referencing|designing|done|error|stopped
    phase       TEXT DEFAULT '',
    error       TEXT DEFAULT '',
    summary     TEXT DEFAULT '{}',
    cost        REAL DEFAULT 0,
    started_at  TEXT DEFAULT (datetime('now')),
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS results (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    agent       TEXT NOT NULL,
    model       TEXT DEFAULT '',
    provider    TEXT DEFAULT '',
    status      TEXT DEFAULT 'pending',   -- pending|running|done|error|skipped
    score       INTEGER,                  -- measured 0-100, computed in code
    data        TEXT DEFAULT '{}',
    cost        REAL DEFAULT 0,
    tokens_in   INTEGER DEFAULT 0,
    tokens_out  INTEGER DEFAULT 0,
    error       TEXT DEFAULT '',
    started_at  TEXT,
    finished_at TEXT,
    UNIQUE(run_id, agent)
  );

  CREATE TABLE IF NOT EXISTS options (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    agent       TEXT NOT NULL,            -- which of the six aspects
    ref         TEXT NOT NULL,            -- O1 … O6 within that aspect
    name        TEXT DEFAULT '',
    data        TEXT DEFAULT '{}',        -- the option as the agent described it
    chosen      INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now')),
    UNIQUE(run_id, agent, ref)
  );

  CREATE TABLE IF NOT EXISTS deepdives (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    option_id   INTEGER NOT NULL REFERENCES options(id) ON DELETE CASCADE,
    agent       TEXT DEFAULT '',
    model       TEXT DEFAULT '',
    provider    TEXT DEFAULT '',
    status      TEXT DEFAULT 'running',
    data        TEXT DEFAULT '{}',        -- implementation document + code
    cost        REAL DEFAULT 0,
    error       TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now'))
  );

  /* The user's choices. An aspect agent offers five or six options; the user
     picks the one they want to ship. picks is the second layer of choosing:
     once the Site Architect has proposed the pages a site of this kind needs
     and the sections each page should carry, the user ticks the ones they
     actually want, per page. Both are the input to the Design Visualiser —
     and to everything built from it (the website, the PDF, the Figma file). */
  CREATE TABLE IF NOT EXISTS picks (
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    page_key    TEXT NOT NULL,
    section_key TEXT NOT NULL DEFAULT '',   -- '' means the page itself
    on_         INTEGER DEFAULT 1,
    note        TEXT DEFAULT '',
    updated_at  TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (run_id, page_key, section_key)
  );

  /* Pages and sections the USER added on top of the Site Architect's plan.
     Kept apart from the architect's result so re-running the architect can
     never erase them; merged in wherever the architecture is read
     (lib/additions.js). section_key '' is a page of the user's own. */
  CREATE TABLE IF NOT EXISTS additions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    page_key    TEXT NOT NULL,
    section_key TEXT NOT NULL DEFAULT '',
    data        TEXT DEFAULT '{}',
    created_at  TEXT DEFAULT (datetime('now')),
    UNIQUE(run_id, page_key, section_key)
  );

  /* One row per thing built from a selection: the website, the design PDF, the
     Figma document. Kept because a build takes real time (Chrome renders every
     page) and because the user needs to come back to the link. */
  CREATE TABLE IF NOT EXISTS builds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,              -- site|pdf|figma
    status      TEXT DEFAULT 'running',     -- running|done|error
    data        TEXT DEFAULT '{}',
    error       TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS builds_run ON builds(run_id, kind, id DESC);

  CREATE TABLE IF NOT EXISTS refs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    category    TEXT DEFAULT '',          -- normalised category key
    url         TEXT NOT NULL,
    host        TEXT DEFAULT '',
    title       TEXT DEFAULT '',
    class       TEXT DEFAULT '',          -- leader|global|award|creative|awardlist|european|dev|other
    source      TEXT DEFAULT '',          -- where it was found (gallery/SERP/curated)
    why         TEXT DEFAULT '',
    award       TEXT DEFAULT '',
    region      TEXT DEFAULT '',
    score       REAL DEFAULT 0,
    measured    TEXT DEFAULT '{}',        -- design signals measured on it
    measured_at TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    UNIQUE(category, url)
  );
  CREATE INDEX IF NOT EXISTS refs_cat ON refs(category, score DESC);
`);

const getSetting = key => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key); return r ? r.value : null; };
const setSetting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value == null ? '' : String(value));
const allSettings = () => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));

const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const brandRow = r => r && ({ ...r, competitors: J(r.competitors, []), guideline: J(r.guideline, {}) });
const runRow = r => r && ({ ...r, scope: J(r.scope, []), options: J(r.options, {}), summary: J(r.summary, {}) });
const resultRow = r => r && ({ ...r, data: J(r.data, {}) });
const optionRow = r => r && ({ ...r, data: J(r.data, {}) });
const refRow = r => r && ({ ...r, measured: J(r.measured, {}) });

const brands = {
  list: () => db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM runs r WHERE r.brand_id = b.id) AS runs,
      (SELECT MAX(started_at) FROM runs r WHERE r.brand_id = b.id) AS last_run
      FROM brands b ORDER BY b.updated_at DESC`).all().map(brandRow),
  get: id => brandRow(db.prepare('SELECT * FROM brands WHERE id = ?').get(id)),
  findByUrl: url => brandRow(db.prepare('SELECT * FROM brands WHERE url = ? ORDER BY id DESC').get(url)),
  create: b => Number(db.prepare('INSERT INTO brands (brand, category, url, competitors, font_family, guideline) VALUES (?, ?, ?, ?, ?, ?)')
    .run(b.brand, b.category || '', b.url, JSON.stringify(b.competitors || []), b.font_family || '', JSON.stringify(b.guideline || {})).lastInsertRowid),
  update: (id, b) => db.prepare(`UPDATE brands SET brand = ?, category = ?, url = ?, competitors = ?, font_family = ?, guideline = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(b.brand, b.category || '', b.url, JSON.stringify(b.competitors || []), b.font_family || '', JSON.stringify(b.guideline || {}), id),
  remove: id => db.prepare('DELETE FROM brands WHERE id = ?').run(id)
};

const runs = {
  list: brandId => db.prepare('SELECT * FROM runs WHERE brand_id = ? ORDER BY id DESC').all(brandId).map(runRow),
  recent: (n = 30) => db.prepare('SELECT r.*, b.brand, b.category FROM runs r JOIN brands b ON b.id = r.brand_id ORDER BY r.id DESC LIMIT ?').all(n).map(runRow),
  get: id => runRow(db.prepare('SELECT * FROM runs WHERE id = ?').get(id)),
  create: (brandId, scope, options) => Number(db.prepare('INSERT INTO runs (brand_id, scope, options) VALUES (?, ?, ?)')
    .run(brandId, JSON.stringify(scope), JSON.stringify(options || {})).lastInsertRowid),
  set: (id, fields) => {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE runs SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  },
  remove: id => db.prepare('DELETE FROM runs WHERE id = ?').run(id),
  dir: id => { const d = path.join(RUN_DIR, String(id)); fs.mkdirSync(d, { recursive: true }); return d; }
};

const results = {
  forRun: id => db.prepare('SELECT * FROM results WHERE run_id = ?').all(id).map(resultRow),
  get: (runId, agent) => resultRow(db.prepare('SELECT * FROM results WHERE run_id = ? AND agent = ?').get(runId, agent)),
  upsert: (runId, agent, fields) => {
    db.prepare('INSERT INTO results (run_id, agent) VALUES (?, ?) ON CONFLICT(run_id, agent) DO NOTHING').run(runId, agent);
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE results SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE run_id = ? AND agent = ?`).run(...vals, runId, agent);
  }
};

const options = {
  forRun: id => db.prepare('SELECT * FROM options WHERE run_id = ? ORDER BY agent, ref').all(id).map(optionRow),
  forAgent: (id, agent) => db.prepare('SELECT * FROM options WHERE run_id = ? AND agent = ? ORDER BY ref').all(id, agent).map(optionRow),
  get: id => optionRow(db.prepare('SELECT * FROM options WHERE id = ?').get(id)),
  replace: (runId, agent, list) => {
    db.prepare('DELETE FROM options WHERE run_id = ? AND agent = ?').run(runId, agent);
    const ins = db.prepare('INSERT INTO options (run_id, agent, ref, name, data) VALUES (?, ?, ?, ?, ?)');
    list.forEach((o, i) => ins.run(runId, agent, o.ref || `O${i + 1}`, o.name || '', JSON.stringify(o)));
  },
  choose: (id, on) => db.prepare('UPDATE options SET chosen = ? WHERE id = ?').run(on ? 1 : 0, id),
  /* You ship ONE typography system, not three. Choosing within an aspect is
     therefore exclusive: the pick replaces whatever was picked before. */
  chooseOnly: id => {
    const row = db.prepare('SELECT run_id, agent FROM options WHERE id = ?').get(id);
    if (!row) return false;
    db.prepare('UPDATE options SET chosen = 0 WHERE run_id = ? AND agent = ?').run(row.run_id, row.agent);
    db.prepare('UPDATE options SET chosen = 1 WHERE id = ?').run(id);
    return true;
  },
  clearAspect: (runId, agent) => db.prepare('UPDATE options SET chosen = 0 WHERE run_id = ? AND agent = ?').run(runId, agent),
  chosenFor: runId => db.prepare('SELECT * FROM options WHERE run_id = ? AND chosen = 1 ORDER BY agent').all(runId).map(optionRow)
};

const picks = {
  forRun: runId => db.prepare('SELECT * FROM picks WHERE run_id = ?').all(runId),
  map: runId => Object.fromEntries(db.prepare('SELECT page_key, section_key, on_, note FROM picks WHERE run_id = ?').all(runId)
    .map(r => [`${r.page_key}::${r.section_key}`, { on: !!r.on_, note: r.note || '' }])),
  set: (runId, pageKey, sectionKey, on, note) => db.prepare(`INSERT INTO picks (run_id, page_key, section_key, on_, note) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(run_id, page_key, section_key) DO UPDATE SET on_ = excluded.on_, note = excluded.note, updated_at = datetime('now')`)
    .run(runId, pageKey, sectionKey || '', on ? 1 : 0, note == null ? '' : String(note).slice(0, 400)),
  setMany: (runId, list) => { for (const x of list) picks.set(runId, x.page, x.section || '', x.on !== false, x.note); },
  clear: runId => db.prepare('DELETE FROM picks WHERE run_id = ?').run(runId)
};

const additions = {
  forRun: runId => db.prepare('SELECT * FROM additions WHERE run_id = ? ORDER BY id').all(runId).map(r => ({ ...r, data: J(r.data, {}) })),
  add: (runId, pageKey, sectionKey, data) => db.prepare(`INSERT INTO additions (run_id, page_key, section_key, data) VALUES (?, ?, ?, ?)
      ON CONFLICT(run_id, page_key, section_key) DO UPDATE SET data = excluded.data`)
    .run(runId, pageKey, sectionKey || '', JSON.stringify(data || {})),
  // Removing a page removes its sections too; removing a section removes only it.
  remove: (runId, pageKey, sectionKey) => sectionKey
    ? db.prepare('DELETE FROM additions WHERE run_id = ? AND page_key = ? AND section_key = ?').run(runId, pageKey, sectionKey)
    : db.prepare('DELETE FROM additions WHERE run_id = ? AND page_key = ?').run(runId, pageKey)
};

const builds = {
  forRun: runId => db.prepare('SELECT * FROM builds WHERE run_id = ? ORDER BY id DESC').all(runId).map(r => ({ ...r, data: J(r.data, {}) })),
  latest: (runId, kind) => { const r = db.prepare('SELECT * FROM builds WHERE run_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(runId, kind); return r && { ...r, data: J(r.data, {}) }; },
  get: id => { const r = db.prepare('SELECT * FROM builds WHERE id = ?').get(id); return r && { ...r, data: J(r.data, {}) }; },
  create: (runId, kind) => Number(db.prepare('INSERT INTO builds (run_id, kind) VALUES (?, ?)').run(runId, kind).lastInsertRowid),
  set: (id, fields) => {
    const keys = Object.keys(fields);
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE builds SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  }
};

const deepdives = {
  forRun: id => db.prepare('SELECT d.*, o.agent AS aspect, o.ref, o.name FROM deepdives d JOIN options o ON o.id = d.option_id WHERE d.run_id = ? ORDER BY d.id DESC').all(id).map(r => ({ ...r, data: J(r.data, {}) })),
  forOption: optionId => db.prepare('SELECT * FROM deepdives WHERE option_id = ? ORDER BY id DESC').all(optionId).map(r => ({ ...r, data: J(r.data, {}) })),
  get: id => { const r = db.prepare('SELECT * FROM deepdives WHERE id = ?').get(id); return r && { ...r, data: J(r.data, {}) }; },
  create: d => Number(db.prepare('INSERT INTO deepdives (run_id, option_id, agent, model, provider) VALUES (?, ?, ?, ?, ?)')
    .run(d.run_id, d.option_id, d.agent || '', d.model || '', d.provider || '').lastInsertRowid),
  set: (id, fields) => {
    const keys = Object.keys(fields);
    const vals = keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null) ? JSON.stringify(fields[k]) : fields[k]);
    db.prepare(`UPDATE deepdives SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  }
};

const refs = {
  forCategory: (cat, n = 200) => db.prepare('SELECT * FROM refs WHERE category = ? ORDER BY score DESC LIMIT ?').all(cat, n).map(refRow),
  measured: cat => db.prepare('SELECT * FROM refs WHERE category = ? AND measured_at IS NOT NULL ORDER BY score DESC').all(cat).map(refRow),
  get: id => refRow(db.prepare('SELECT * FROM refs WHERE id = ?').get(id)),
  upsert: r => {
    db.prepare(`INSERT INTO refs (category, url, host, title, class, source, why, award, region, score) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(category, url) DO UPDATE SET title = COALESCE(NULLIF(excluded.title, ''), refs.title),
        class = excluded.class, source = excluded.source, why = excluded.why, award = excluded.award,
        -- created_at is when discovery last CONFIRMED this site: the corpus is
        -- judged fresh by it, and leaving it at first-seen meant a category
        -- older than the TTL was rediscovered on every study, for ever.
        region = excluded.region, score = MAX(refs.score, excluded.score),
        created_at = datetime('now')`)
      .run(r.category || '', r.url, r.host || '', r.title || '', r.class || '', r.source || '', r.why || '', r.award || '', r.region || '', r.score || 0);
    return Number((db.prepare('SELECT id FROM refs WHERE category = ? AND url = ?').get(r.category || '', r.url) || {}).id || 0);
  },
  setMeasured: (id, measured) => db.prepare(`UPDATE refs SET measured = ?, measured_at = datetime('now') WHERE id = ?`).run(JSON.stringify(measured || {}), id),
  count: cat => Number((db.prepare('SELECT COUNT(*) AS n FROM refs WHERE category = ?').get(cat) || {}).n || 0),
  countMeasured: cat => Number((db.prepare('SELECT COUNT(*) AS n FROM refs WHERE category = ? AND measured_at IS NOT NULL').get(cat) || {}).n || 0),
  purge: cat => db.prepare('DELETE FROM refs WHERE category = ?').run(cat)
};

// A run that was mid-flight when the SERVER died will never finish. Called from
// server.start() only — importing this module must never touch a live run.
function recoverInterrupted() {
  // "Run it again" was the wrong advice once Resume existed: the measurements
  // are on disk, so only the agents that did not finish need running.
  db.exec(`UPDATE runs SET status = 'error', phase = 'interrupted',
             error = 'Interrupted — the server restarted while this study was in progress. Press Resume: the measurements are still on disk, so only the agents that did not finish will run.'
           WHERE status IN ('queued','reading','referencing','designing')`);
  db.exec(`UPDATE results SET status = 'error', error = 'Interrupted by a server restart' WHERE status = 'running'`);
  db.exec(`UPDATE deepdives SET status = 'error', error = 'Interrupted by a server restart' WHERE status = 'running'`);
  db.exec(`UPDATE builds SET status = 'error', error = 'Interrupted by a server restart — press Build again' WHERE status = 'running'`);
}

module.exports = { db, getSetting, setSetting, allSettings, brands, runs, results, options, picks, additions, builds, deepdives, refs, recoverInterrupted, DATA_DIR, RUN_DIR };
