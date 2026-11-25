// iCloud-resilient file reads.
//
// This app lives under ~/Desktop, which macOS syncs to iCloud. iCloud evicts the
// file bodies of anything it considers idle, leaving a 0-block "dataless" stub.
// Reading one triggers a download and, until it lands, the read fails with
// EAGAIN ("Unknown system error -11"). Left unhandled that surfaces as: the
// server accepts the connection but never answers, so the browser just hangs.
//
// Every read that matters therefore goes through here: on EAGAIN we wait briefly
// (the download is already in flight) and try again, so an evicted file
// self-heals instead of hanging the request.
const fs = require('fs');

const isEagain = e => e && (e.code === 'EAGAIN' || e.errno === -11 || /system error -11/i.test(e.message || ''));

// Synchronous sleep — needed because the callers are synchronous (getBrain, the
// text extractor). Atomics.wait blocks this thread without burning CPU.
const sleepSync = (ms) => {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const end = Date.now() + ms; while (Date.now() < end) { /* fallback spin */ } }
};

// readFileSync that survives an evicted file. Tries for up to ~2.5s.
function readFileSync(file, opts) {
  let waited = 0;
  for (let i = 0; ; i++) {
    try { return fs.readFileSync(file, opts); }
    catch (e) {
      if (!isEagain(e) || waited >= 2500) throw e;
      const wait = Math.min(400, 50 * (i + 1));
      sleepSync(wait); waited += wait;
    }
  }
}

// Async variant for request handlers.
async function readFile(file) {
  let waited = 0;
  for (let i = 0; ; i++) {
    try { return await fs.promises.readFile(file); }
    catch (e) {
      if (!isEagain(e) || waited >= 4000) throw e;
      const wait = Math.min(500, 60 * (i + 1));
      await new Promise(r => setTimeout(r, wait));
      waited += wait;
    }
  }
}

// Pull every file under a directory back from iCloud. Called at start-up so a
// run never begins against dataless files.
function warm(dir) {
  let touched = 0, failed = 0;
  const walk = (d) => {
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = `${d}/${e.name}`;
      if (e.name === 'node_modules' || e.name === 'backups') continue;
      if (e.isDirectory()) walk(p);
      else {
        try { readFileSync(p); touched++; } catch { failed++; }
      }
    }
  };
  walk(dir);
  return { touched, failed };
}

module.exports = { readFileSync, readFile, warm, isEagain };
