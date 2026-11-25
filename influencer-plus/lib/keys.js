// Credentials: where they come from, what shape each one must have, and the
// "import from my other fourdm apps" path.
//
// Precedence for every key: this app's Settings → ~/.config/fourdm/connectors.json
// → environment variable. Re-read on every call (cheap), so a paste takes effect
// without a restart.
//
// Lessons carried over from the sibling apps:
//   • browsers autofill password boxes — a PageSpeed key ended up in the
//     OpenRouter box once — so every key has a FORMAT check and the same value
//     may not sit in two boxes;
//   • "configured" is not "working" — every key has a LIVE probe (connectors.js);
//   • sibling databases are read from COPIES in a temp dir, never in place: a
//     second node:sqlite connection unlinks the live server's WAL on exit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getSetting, setSetting } = require('../db');

const SHARED = path.join(os.homedir(), '.config', 'fourdm', 'connectors.json');
const AGENTS_DIR = process.env.SP_SIBLINGS_DIR || path.join(os.homedir(), 'AIAgents');

// The registry. `match` finds a sibling's setting by NAME; `shape` validates
// the VALUE. Both must pass for an import candidate to be considered.
const KEYS = {
  openrouter_key: { label: 'OpenRouter API key', group: 'Models', secret: true, env: 'OPENROUTER_API_KEY',
    match: /openrouter/i, shape: v => /^sk-or-[A-Za-z0-9_-]{20,}$/.test(v), hint: 'starts sk-or-' },
  anthropic_key: { label: 'Anthropic API key', group: 'Models', secret: true, env: 'ANTHROPIC_API_KEY',
    match: /anthropic|claude/i, shape: v => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(v), hint: 'starts sk-ant-' },
  apify_token: { label: 'Apify API token (Instagram, TikTok, YouTube, Facebook crawlers)', group: 'Crawlers', secret: true, env: 'APIFY_TOKEN',
    match: /apify.*(token|key)|apify$/i, shape: v => /^apify_api_[A-Za-z0-9]{20,}$/.test(v), hint: 'starts apify_api_' },
  youtube_api_key: { label: 'YouTube Data API v3 key (free, no OAuth)', group: 'Platform APIs', secret: true, env: 'YOUTUBE_API_KEY',
    match: /youtube.*(key|api)/i, shape: v => /^AIza[0-9A-Za-z_-]{30,}$/.test(v), hint: 'starts AIza — console.cloud.google.com → APIs → YouTube Data API v3 → Credentials → API key' },
  meta_access_token: { label: 'Meta Graph token (Instagram Business Discovery, optional)', group: 'Platform APIs', secret: true, env: 'META_ACCESS_TOKEN',
    match: /meta.*token|facebook.*token|graph.*token/i, shape: v => /^EA[A-Za-z0-9]{40,}$/.test(v), hint: 'starts EAA — a long-lived token of YOUR business account; no creator login needed' },
  meta_ig_user_id: { label: 'Your Instagram Business account id (for Business Discovery)', group: 'Platform APIs', secret: false, env: 'META_IG_USER_ID',
    match: /ig_user_id|instagram.*business.*id/i, shape: v => /^\d{8,22}$/.test(v), hint: 'numeric id of the Instagram professional account linked to the token' },
  dfs_login: { label: 'DataForSEO login (YouTube + Google results pages, optional)', group: 'Search data', secret: false, env: 'DATAFORSEO_LOGIN',
    match: /(dfs|dataforseo).*(login|user|email)/i, shape: v => /@/.test(v) || /^[A-Za-z0-9+/]+={0,2}$/.test(v), hint: 'the account email' },
  dfs_api_key: { label: 'DataForSEO API password', group: 'Search data', secret: true, env: 'DATAFORSEO_API_KEY',
    match: /(dfs|dataforseo).*(key|pass)/i, shape: v => v.length >= 8, hint: 'API password from the dashboard (not the website password)' }
};

function sharedFile() {
  try { return JSON.parse(fs.readFileSync(SHARED, 'utf8')) || {}; } catch { return {}; }
}

// Pasted values often carry a trailing " -" or a label; keep the first token
// when that token is itself well-formed.
function clean(name, v) {
  let s = String(v || '').trim().replace(/^["']|["']$/g, '');
  const def = KEYS[name];
  if (def && def.secret && /\s/.test(s)) {
    const first = s.split(/\s+/)[0];
    if (!def.shape || def.shape(first)) s = first;
  }
  return s;
}

function get(name) {
  if (process.env.IP_OFFLINE) return '';   // tests: never reach a paid API
  const own = getSetting(name);
  if (own) return clean(name, own);
  const sh = sharedFile()[name];
  if (sh) return clean(name, sh);
  const def = KEYS[name];
  return def && def.env && process.env[def.env] ? clean(name, process.env[def.env]) : '';
}
function source(name) {
  if (getSetting(name)) return 'settings';
  if (sharedFile()[name]) return 'shared file';
  const def = KEYS[name];
  if (def && def.env && process.env[def.env]) return 'environment';
  return '';
}
const has = name => !!get(name);

// DataForSEO: login + API password, "login:key" in either box, or the base64
// Basic blob from their cURL examples (decoded whenever it decodes to email:secret).
function dfsCreds() {
  let login = get('dfs_login'), key = get('dfs_api_key');
  const split = s => { const i = s.indexOf(':'); return i > 0 ? { login: s.slice(0, i).trim(), key: s.slice(i + 1).trim() } : null; };
  if (!key && login.includes(':')) ({ login, key } = split(login));
  if (key && !login && key.includes(':')) ({ login, key } = split(key));
  for (const cand of [key, login]) {
    if (cand && cand.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(cand) && cand.length > 20) {
      try {
        const dec = Buffer.from(cand, 'base64').toString('utf8');
        const p = split(dec);
        if (p && /@/.test(p.login) && /^[\x20-\x7e]+$/.test(dec)) ({ login, key } = p);
      } catch { /* not base64 */ }
    }
  }
  return login && key ? { login, password: key } : null;
}

// Validate a proposed settings change BEFORE writing anything.
function validate(changes) {
  const errors = [];
  const final = {};
  for (const name of Object.keys(KEYS)) final[name] = name in changes ? clean(name, changes[name]) : get(name);
  for (const [name, v] of Object.entries(changes)) {
    const def = KEYS[name];
    if (!def) continue;
    const c = clean(name, v);
    if (c && def.shape && !def.shape(c) && !(name === 'dfs_api_key' || name === 'dfs_login')) {
      errors.push(`${def.label}: that does not look like one (${def.hint || 'unexpected format'}).`);
    }
  }
  // The same secret in two boxes is always a paste/autofill mistake.
  const seen = {};
  for (const [name, v] of Object.entries(final)) {
    if (!v || !KEYS[name].secret) continue;
    if (seen[v]) errors.push(`${KEYS[name].label} holds the same value as ${KEYS[seen[v]].label} — one of them is in the wrong box.`);
    else seen[v] = name;
  }
  return errors;
}
function save(changes) {
  const errors = validate(changes);
  if (errors.length) return { ok: false, errors };
  for (const [name, v] of Object.entries(changes)) if (KEYS[name]) setSetting(name, clean(name, v));
  return { ok: true };
}

function masked(v) {
  if (!v) return '';
  return v.length <= 10 ? '•'.repeat(v.length) : `${v.slice(0, 6)}…${v.slice(-4)}`;
}
function status() {
  return Object.entries(KEYS).map(([name, d]) => {
    const v = get(name);
    return { name, label: d.label, group: d.group, secret: d.secret, hint: d.hint || '', set: !!v,
      source: source(name), preview: d.secret ? masked(v) : v };
  });
}

/* ---- import from sibling apps -------------------------------------------------
   Finds candidate values in the other apps' settings tables, by key NAME, keeps
   only those whose VALUE has the right shape, and returns them ranked by how
   many apps agree. The caller live-tests candidates before saving any. */
function siblingDatabases() {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(AGENTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return out; }
  for (const app of dirs) {
    if (app === path.basename(path.join(__dirname, '..'))) continue;
    const dataDir = path.join(AGENTS_DIR, app, 'data');
    let files = [];
    try { files = fs.readdirSync(dataDir).filter(f => /\.(sqlite|db)$/i.test(f)); } catch { continue; }
    for (const f of files) out.push({ app, file: path.join(dataDir, f) });
  }
  return out;
}

function readSiblingSettings() {
  const { DatabaseSync } = require('node:sqlite');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'influencerpp-import-'));
  const found = [];   // { app, setting, value }
  try {
    for (const { app, file } of siblingDatabases()) {
      const base = path.join(tmp, `${app}-${path.basename(file)}`);
      try {
        fs.copyFileSync(file, base);
        for (const ext of ['-wal', '-shm']) if (fs.existsSync(file + ext)) fs.copyFileSync(file + ext, base + ext);
        const sdb = new DatabaseSync(base);
        let rows = [];
        try { rows = sdb.prepare("SELECT key, value FROM settings WHERE length(value) > 0").all(); } catch { /* no settings table */ }
        sdb.close();
        for (const r of rows) found.push({ app, setting: r.key, value: String(r.value) });
      } catch { /* unreadable copy — skip */ }
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return found;
}

function importCandidates() {
  const rows = readSiblingSettings();
  const out = {};
  for (const [name, def] of Object.entries(KEYS)) {
    const tally = new Map();
    for (const r of rows) {
      if (!def.match.test(r.setting)) continue;
      if (/model|catalog|actor|_at$|error|enabled|mode|url_/i.test(r.setting) && name !== 'wp_url') continue;
      
      const v = clean(name, r.value);
      if (!v || (def.shape && !def.shape(v))) continue;
      const t = tally.get(v) || { value: v, apps: new Set() };
      t.apps.add(r.app);
      tally.set(v, t);
    }
    out[name] = [...tally.values()].sort((a, b) => b.apps.size - a.apps.size)
      .map(t => ({ value: t.value, apps: [...t.apps], preview: def.secret ? masked(t.value) : t.value }));
  }
  return out;
}

module.exports = { KEYS, get, has, source, dfsCreds, clean, validate, save, status, importCandidates, masked, SHARED };
