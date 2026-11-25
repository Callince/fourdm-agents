// Credentials and tunables.
//
// Precedence for every key: this app's own Settings row → the fourdm shared
// credential store (~/.config/fourdm/connectors.json, shared by the whole app
// family and re-read every 60s so a paste there needs no restart) → an
// environment variable. A key saved in WebTester+'s Settings always wins.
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
  openrouter_key: 'OPENROUTER_API_KEY', apify_token: 'APIFY_TOKEN', psi_key: 'PAGESPEED_API_KEY',
  mw_key: 'MERRIAM_WEBSTER_KEY', mw_thesaurus_key: 'MERRIAM_WEBSTER_THESAURUS_KEY',
  languagetool_user: 'LANGUAGETOOL_USER', languagetool_key: 'LANGUAGETOOL_KEY'
};

function get(key) {
  const own = getSetting(key);
  if (own) return own;
  const s = sharedStore()[key];
  if (s) return s;
  return ENV[key] ? (process.env[ENV[key]] || '') : '';
}
const source = key => getSetting(key) ? 'this app' : sharedStore()[key] ? 'shared store' : (ENV[key] && process.env[ENV[key]]) ? 'environment' : '';

// Numeric tunables with their defaults. Settings stores them as strings.
const TUNABLES = {
  deep_pages: 10,          // pages the Selenium harness tests in depth
  inventory_pages: 300,    // pages the fast crawler lists for the architecture map
  competitor_pages: 3,     // pages tested per competitor
  mobile_pages: 3,         // pages re-tested on the throttled phone profile
  coverage_pages: 4,       // pages with CSS/JS code coverage
  link_limit: 1500,        // unique links checked for breakage
  agent_width: 4,          // agents analysed in parallel
  psi_pages: 6,            // brand pages measured by PageSpeed Insights / Lighthouse (mobile + desktop)
  responsive_pages: 5,     // pages checked on all 10 devices
  ocr_images: 24,          // images/banners/video frames read by the vision model
  sweep_pages: 300,        // pages the site sweep checks in Chrome (every page up to this many)
  sweep_minutes: 4,        // time cap for the sweep in fast mode (x3 in thorough)
  agent_budget_minutes: 12 // wall-clock ceiling for one agent's model calls
};
function num(key) {
  const v = Number(getSetting(key));
  return Number.isFinite(v) && v > 0 ? v : TUNABLES[key];
}

/* Keys that already exist in the sibling fourdm apps on this machine.

   Every one of them keeps its own copy of the same OpenRouter and Apify keys
   in its SQLite settings. Rather than asking for a fourth paste, Settings
   offers to import them — read-only on the sibling databases, and only when
   the user presses the button. */
function siblingKeys() {
  const root = path.join(os.homedir(), 'AIAgents');
  const found = {};
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'webtester').map(d => d.name); } catch { return found; }
  const { DatabaseSync } = require('node:sqlite');
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(root, d, 'data')).filter(f => f.endsWith('.sqlite')); } catch { continue; }
    for (const f of files) {
      let conn;
      try {
        conn = new DatabaseSync(path.join(root, d, 'data', f), { readOnly: true });
        const rows = conn.prepare("SELECT key, value FROM settings WHERE key IN ('openrouter_key','apify_token') AND length(value) > 10").all();
        for (const r of rows) if (!found[r.key] && (r.key !== 'openrouter_key' || /^\s*sk-or-/.test(r.value)) && (r.key !== 'apify_token' || /^\s*apify_api_/.test(r.value))) found[r.key] = { value: r.value.trim(), from: d };
      } catch { /* not this app's schema */ }
      finally { try { conn && conn.close(); } catch { /* closed */ } }
    }
  }
  return found;
}
// Imports into an empty box, or over a value that is not that kind of key at
// all (a Google key sitting in the OpenRouter box). Never over a good key.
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

module.exports = { get, source, num, TUNABLES, importSiblingKeys, siblingKeys };
