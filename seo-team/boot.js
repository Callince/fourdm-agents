// Boot wrapper — warm the app's own files before Node tries to require them.
//
// THE PROBLEM THIS SOLVES. This app lives under ~/Desktop, inside iCloud Drive's
// Desktop sync. iCloud evicts idle files to zero-block placeholders, and a read
// of an evicted file either blocks for minutes or fails outright with
// `Error: Unknown system error -11` (EAGAIN).
//
// server.js already serves public/ from a verified in-memory buffer, so an
// eviction can no longer break a REQUEST. But that protection is written in
// JavaScript, which means it only exists once the module has loaded — and the
// failure that keeps happening is EARLIER than that: `require('./agents/…')`
// hits an evicted module during boot, throws EAGAIN, and the process dies before
// a single line of our own code runs. launchd then respawns it into the same
// wall (seen 2026-08-17 and again 2026-08-23, with agents/audit.js,
// agents/blogOptimiser.js, public/index.html and public/styles.css evicted).
//
// So the warm-up has to happen in a file that requires NOTHING from the app.
// This one uses only node builtins, walks the project, and touches every file
// with a retrying read. By the time it requires server.js, every module the
// server will pull in is resident, and the normal boot proceeds untouched.
//
// This is a workaround for the environment, not a fix for it. The real fix is
// Finder → right-click "AI Agents" → Keep Downloaded, or moving the apps off the
// synced Desktop. Until then, this keeps the service starting reliably.
'use strict';

const fs = require('fs');
const path = require('path');

const SKIP = new Set(['.git', 'node_modules', '.DS_Store']);
// Data files are read lazily by SQLite and are large; the code is what must be
// resident before require() runs. The database is warmed separately, once.
const CODE = /\.(js|json|html|css|mjs|cjs)$/i;

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (CODE.test(e.name)) out.push(full);
  }
  return out;
}

// A synchronous sleep. The event loop has nothing to do at this point — the
// server has not started — and setTimeout would not help a synchronous read.
function pause(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const until = Date.now() + ms; while (Date.now() < until) { /* spin */ } }
}

function warm(file, tries = 8) {
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const stat = fs.statSync(file);
      const body = fs.readFileSync(file);
      // A short read is the silent form of this failure: the read SUCCEEDS but
      // returns a stub. Treat it as not-yet-materialised and try again.
      if (body.length >= stat.size) return true;
    } catch { /* EAGAIN or a transient provider error — retry below */ }
    pause(250 * (attempt + 1));
  }
  return false;
}

const started = Date.now();
const files = walk(__dirname);
const failed = files.filter(f => !warm(f));

if (failed.length) {
  console.error(`[boot] ${failed.length} file(s) could not be materialised from iCloud after retrying:`);
  for (const f of failed.slice(0, 10)) console.error(`  - ${path.relative(__dirname, f)}`);
  console.error('[boot] Starting anyway — the server may fail on one of these. ' +
    'Fix: Finder → right-click the "AI Agents" folder → Keep Downloaded.');
} else {
  console.log(`[boot] ${files.length} files resident in ${Date.now() - started}ms — starting server`);
}

// start() rather than a bare require: server.js only self-starts when it IS the
// entry point, and here boot.js is. Calling it explicitly is what makes the
// difference between a running service and a process that exits 0 in silence.
require('./server.js').start();
