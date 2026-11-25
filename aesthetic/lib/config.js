// Credentials and tunables.
//
// Precedence for every key: this app's own Settings row → the fourdm shared
// credential store (~/.config/fourdm/connectors.json, shared by the whole app
// family and re-read every 60s so a paste there needs no restart) → an
// environment variable. A key saved in Aesthetic+'s Settings always wins.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getSetting, setSetting } = require('../db');

const SHARED = path.join(os.homedir(), '.config', 'fourdm', 'connectors.json');
let shared = {}, sharedAt = 0;
function sharedStore() {
  if (Date.now() - sharedAt > 60000) {
    sharedAt = Date.now();
    try { shared = JSON.parse(fs.readFileSync(SHARED, 'utf8')) || {}; } catch { shared = {}; }
  }
  return shared;
}

const ENV = {
  openrouter_key: 'OPENROUTER_API_KEY',
  anthropic_key: 'ANTHROPIC_API_KEY',
  figma_token: 'FIGMA_TOKEN',
  figma_mcp_url: 'FIGMA_MCP_URL'
};

function get(key) {
  const own = getSetting(key);
  if (own) return own;
  const s = sharedStore()[key];
  if (s) return s;
  return ENV[key] ? (process.env[ENV[key]] || '') : '';
}
const source = key => getSetting(key) ? 'this app' : sharedStore()[key] ? 'shared store' : (ENV[key] && process.env[ENV[key]]) ? 'environment' : '';

/* Numeric tunables with their defaults. Settings stores them as strings.

   The reference corpus numbers are the heart of the brief: "about 50–60 best
   sites in the category". `ref_target` is that number; `ref_measure` is how
   many of them the Selenium harness opens and measures in full (the rest stay
   in the corpus as catalogued references with their award/source provenance).  */
const TUNABLES = {
  brand_pages: 8,            // pages of the brand site the harness measures in depth
  competitor_pages: 3,       // pages measured per competitor
  ref_target: 55,            // reference sites to assemble for the category (the brief's 50–60)
  ref_measure: 24,           // of those, how many are opened and measured by the harness
  ref_pages: 2,              // pages measured per reference site
  options_per_aspect: 6,     // design options each aspect agent must produce (brief: 5–6)
  agent_width: 3,            // aspect agents analysed in parallel
  harness_workers: 2,        // parallel Chrome workers (memory-bound on an 8 GB Mac)
  agent_budget_minutes: 14,  // wall-clock ceiling for one agent's model calls
  scroll_steps: 12,          // scroll positions sampled when recording section transitions
  gallery_pages: 3           // pages of each award gallery the spider walks
};
function num(key) {
  const v = Number(getSetting(key));
  return Number.isFinite(v) && v > 0 ? v : TUNABLES[key];
}

/* Keys that already exist in the sibling fourdm apps on this machine. Every one
   of them keeps its own copy of the same OpenRouter / Anthropic keys in its
   SQLite settings; rather than asking for another paste, Settings offers to
   import them — only on the button.

   A sibling's LIVE database is never opened. Every fourdm app runs node:sqlite
   in WAL mode, and a second process that closes what it thinks is the last
   connection checkpoints and unlinks the live server's -wal/-shm underneath it
   (it has happened). So each database is copied, with its journal, into a
   private temp folder and the COPY is read. The last scan is remembered so the
   Settings page can say where keys were found without scanning again. */
let lastScan = null;     // { at, found: { key: app } }
function readCopy(dbFile, sql) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-sib-'));
  try {
    const copy = path.join(tmp, 'db.sqlite');
    fs.copyFileSync(dbFile, copy);
    for (const ext of ['-wal', '-shm']) {
      try { fs.copyFileSync(dbFile + ext, copy + ext); } catch { /* no journal */ }
    }
    const { DatabaseSync } = require('node:sqlite');
    const conn = new DatabaseSync(copy);
    try { return conn.prepare(sql).all(); } finally { try { conn.close(); } catch { /* closed */ } }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function siblingKeys() {
  const root = path.join(os.homedir(), 'AIAgents');
  const found = {};
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'aesthetic').map(d => d.name); } catch { return found; }
  const shapeOk = { openrouter_key: /^\s*sk-or-/, anthropic_key: /^\s*sk-ant-/, figma_token: /^\s*(figd_|figu_)/ };
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(root, d, 'data')).filter(f => f.endsWith('.sqlite')); } catch { continue; }
    for (const f of files) {
      try {
        const rows = readCopy(path.join(root, d, 'data', f),
          "SELECT key, value FROM settings WHERE key IN ('openrouter_key','anthropic_key','figma_token') AND length(value) > 10");
        for (const r of rows) if (!found[r.key] && shapeOk[r.key].test(r.value)) found[r.key] = { value: r.value.trim(), from: d };
      } catch { /* not this app's schema, or unreadable */ }
    }
  }
  lastScan = { at: new Date().toISOString(), found: Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.from])) };
  return found;
}
/* Where keys were found last time the button was pressed — no scan. */
const siblingSummary = () => lastScan;
// Imports into an empty box, or over a value that is not that kind of key at
// all. Never over a good key.
function importSiblingKeys() {
  const { formatError, clean } = require('./keys');
  const found = siblingKeys();
  const imported = [];
  for (const [k, v] of Object.entries(found)) {
    const val = clean(k, v.value);
    if (formatError(k, val)) continue;
    const own = getSetting(k);
    if (!own || formatError(k, own)) { setSetting(k, val); imported.push({ key: k, from: v.from }); }
  }
  return { imported, available: Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.from])) };
}

module.exports = { get, source, num, TUNABLES, importSiblingKeys, siblingKeys, siblingSummary, SHARED };
