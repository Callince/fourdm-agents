// The live link between Aesthetic+ and Figma.
//
// Figma gives an outside application no way to write into a file: the REST API
// cannot create nodes, the desktop MCP server is read-only, and the remote MCP
// server only admits the clients Figma has allow-listed (its registration
// endpoint answers this app with 403). So the one route that works for every
// account is a plugin running inside Figma.
//
// What this module adds is the part that makes that route feel like a button
// rather than a procedure. The plugin, while it is open, checks in here every
// couple of seconds. Pressing "Push to Figma" in the app queues a push; the
// plugin sees it on its next check-in, fetches the payload and the photographs,
// builds the file, and streams its progress back here, where the app shows it.
//
//   app ──POST /api/figma/push──▶ queue ◀──hello (poll)── plugin in Figma
//                                   │                        │
//                                   └──payload + images────▶ │ builds
//   app ◀──status (poll)── progress / done ◀─────────────────┘
//
// Pairing. The plugin runs in a sandboxed iframe whose origin is "null", so
// these routes must answer cross-origin requests — which means any web page the
// user has open could call them too. Every plugin-facing route therefore needs
// the pairing key, a random secret generated once per install and stamped into
// the plugin zip this app serves. A page elsewhere on the web cannot know it.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let store = null;      // { getSetting, setSetting } — injected so tests can use their own
let dataDir = null;
let onLog = () => {};  // (runId, text, kind) — wired to jobs.log by the server

const pushes = [];     // newest last; persisted so a restart does not lose the history
let nextId = 1;
const plugin = { lastSeen: 0, file: null, version: null, user: null, building: null };

const ONLINE_MS = 9000;          // the plugin checks in every 2s; 9s of silence = closed
const STALL_MS = 4 * 60000;      // a build that has said nothing for 4 minutes has stopped
const KEEP = 60;

function init({ settings, dir, log } = {}) {
  store = settings || store;
  dataDir = dir || dataDir;
  if (log) onLog = log;
  load();
}

const file = () => path.join(dataDir, 'figma-pushes.json');
function load() {
  if (!dataDir) return;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    pushes.splice(0, pushes.length, ...(j.pushes || []));
    nextId = Math.max(1, ...pushes.map(p => p.id + 1));
    // A push that was mid-build when the app stopped did not finish.
    for (const p of pushes) if (p.status === 'building') { p.status = 'stalled'; p.error = 'Aesthetic+ restarted while this was building.'; }
  } catch { /* first run */ }
}
function save() {
  if (!dataDir) return;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({ pushes: pushes.slice(-KEEP) }));
  } catch { /* the queue still works in memory */ }
}

/* The pairing key: created on first use and kept in settings. */
function key() {
  let k = store && store.getSetting('figma_link_key');
  if (!k || k.length < 32) {
    k = crypto.randomBytes(24).toString('hex');
    if (store) store.setSetting('figma_link_key', k);
  }
  return k;
}
function rotateKey() {
  const k = crypto.randomBytes(24).toString('hex');
  if (store) store.setSetting('figma_link_key', k);
  return k;
}
function checkKey(given) {
  const a = Buffer.from(String(given || '')), b = Buffer.from(key());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------------------------------------------------------------- pushes */
function sweep() {
  const now = Date.now();
  for (const p of pushes) {
    if (p.status === 'building' && now - (p.touched || p.claimed || now) > STALL_MS) {
      p.status = 'stalled';
      p.error = 'The plugin stopped reporting — Figma may have been closed mid-build. Push again to rebuild.';
      onLog(p.run, `Figma push #${p.id} stalled: ${p.error}`, 'warn');
      save();
    }
  }
}

function create({ run, brand, pages = null, replace = true }) {
  sweep();
  // One waiting push per study: pressing the button twice must not build twice.
  const waiting = pushes.find(p => p.run === run && p.status === 'waiting');
  if (waiting) {
    waiting.pages = pages; waiting.replace = replace; waiting.created = Date.now();
    save();
    return waiting;
  }
  const p = { id: nextId++, run, brand: brand || '', pages: pages && pages.length ? pages : null, replace: replace !== false,
    status: 'waiting', created: Date.now(), log: [], result: null, error: null };
  pushes.push(p);
  if (pushes.length > KEEP) pushes.splice(0, pushes.length - KEEP);
  save();
  onLog(run, connected()
    ? `Pushed to Figma — the plugin in “${(plugin.file || {}).name || 'your file'}” will pick it up in a moment.`
    : 'Queued for Figma — open the Aesthetic+ plugin in Figma and it will build this automatically.');
  return p;
}

function cancel(id) {
  const p = get(id);
  if (!p) return null;
  if (p.status === 'waiting' || p.status === 'building') {
    p.status = 'cancelled'; p.finished = Date.now(); save();
  }
  return p;
}

const get = id => pushes.find(p => p.id === Number(id)) || null;

function next() {
  sweep();
  return pushes.find(p => p.status === 'waiting') || null;
}

function claim(id) {
  const p = get(id);
  if (!p) return null;
  if (p.status === 'cancelled') return p;
  p.status = 'building'; p.claimed = Date.now(); p.touched = Date.now();
  p.file = plugin.file;
  p.log = [];
  plugin.building = p.id;
  save();
  onLog(p.run, `Figma: building push #${p.id} into “${(plugin.file || {}).name || 'the open file'}”…`);
  return p;
}

function progress(id, { text, bad } = {}) {
  const p = get(id);
  if (!p) return null;
  const line = String(text || '').replace(/<[^>]+>/g, '').slice(0, 400);
  if (!line) return p;
  p.touched = Date.now();
  p.log.push({ t: Date.now(), text: line, bad: !!bad });
  if (p.log.length > 400) p.log.shift();
  onLog(p.run, `Figma: ${line}`, bad ? 'warn' : 'info');
  return p;
}

function done(id, { ok = true, text = '', file: f = null, pages = [], counts = null, error = null } = {}) {
  const p = get(id);
  if (!p) return null;
  // The plugin reports a cancelled build as a failure (it was stopped). It was
  // cancelled HERE, and that is what it stays — not an error.
  if (p.status === 'cancelled') { p.finished = p.finished || Date.now(); save(); return p; }
  p.status = ok ? 'done' : 'error';
  p.finished = Date.now();
  p.error = ok ? null : String(error || text || 'The build failed.').slice(0, 500);
  const fileKey = f && f.key ? String(f.key).replace(/[^A-Za-z0-9]/g, '') : null;
  p.result = ok ? {
    summary: String(text || '').replace(/<[^>]+>/g, '').slice(0, 300),
    file: f ? { name: String(f.name || '').slice(0, 200), key: fileKey } : null,
    url: fileKey ? `https://www.figma.com/design/${fileKey}` : null,
    pages: (pages || []).slice(0, 80).map(x => ({ key: String(x.key || ''), name: String(x.name || ''),
      nodeId: String(x.nodeId || ''),
      url: fileKey && x.nodeId ? `https://www.figma.com/design/${fileKey}?node-id=${encodeURIComponent(String(x.nodeId).replace(':', '-'))}` : null })),
    counts
  } : null;
  if (plugin.building === p.id) plugin.building = null;
  save();
  onLog(p.run, ok ? `Figma: done — ${p.result.summary}` : `Figma push failed: ${p.error}`, ok ? 'info' : 'error');
  return p;
}

/* ---------------------------------------------------------------- plugin */
function hello({ file: f = null, version = null, user = null } = {}) {
  plugin.lastSeen = Date.now();
  if (f) plugin.file = { name: String(f.name || '').slice(0, 200), key: f.key ? String(f.key).replace(/[^A-Za-z0-9]/g, '') : null };
  if (version) plugin.version = String(version).slice(0, 20);
  if (user) plugin.user = String(user).slice(0, 80);
  return next();
}

const connected = () => Date.now() - plugin.lastSeen < ONLINE_MS;

function status(run = null) {
  sweep();
  const list = pushes.filter(p => run == null || p.run === Number(run)).slice(-10).reverse()
    .map(p => ({ ...p, log: p.log.slice(-60) }));
  return {
    plugin: { connected: connected(), lastSeen: plugin.lastSeen || null, file: plugin.file, version: plugin.version,
      user: plugin.user, building: plugin.building },
    pushes: list
  };
}

/* The plugin, zipped, with this install's pairing key and address stamped in. */
function stampPlugin(text, { origin }) {
  return String(text)
    .replace(/__AP_LINK_KEY__/g, key())
    .replace(/__AP_ORIGIN__/g, origin);
}

function _reset() { pushes.length = 0; nextId = 1; Object.assign(plugin, { lastSeen: 0, file: null, version: null, user: null, building: null }); }

module.exports = { init, key, rotateKey, checkKey, create, cancel, get, next, claim, progress, done, hello, connected, status, stampPlugin, sweep, ONLINE_MS, _reset };
