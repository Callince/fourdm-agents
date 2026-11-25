// The Brain — runtime path resolution.
//
// The app runs in two shapes and they need different answers about "where do
// files live":
//
//   dev      — `node server.js` from the repo. Data sits in ./data, static files
//              are read from ./public. Unchanged from how it has always worked.
//
//   packaged — a single self-contained binary. Nothing next to the executable is
//              writable or even guaranteed to exist (it may be run from a
//              read-only volume or a USB stick), so the database moves to the
//              OS's per-user application-data directory and the static files are
//              read out of the blob embedded in the binary itself.
const path = require('path');
const fs = require('fs');
const os = require('os');

let sea = null;
try { sea = require('node:sea'); } catch { /* older Node, or not packaged */ }

const isPackaged = !!(sea && sea.isSea && sea.isSea());

// Per-OS convention for user application data.
function appDataRoot() {
  if (process.platform === 'win32') {
    return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support');
  }
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}

// Where brain.sqlite lives. Packaged builds keep it beside the user's other app
// data so the binary itself stays disposable — delete and replace it freely and
// your memory, keys and connectors survive.
function dataDir() {
  const dir = isPackaged
    ? path.join(appDataRoot(), 'TheBrain')
    : path.join(__dirname, 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Static file lookup. Packaged builds read from the embedded asset table; dev
// reads from ./public exactly as before.
function readStatic(relPath) {
  const clean = relPath.replace(/^\/+/, '');
  if (isPackaged) {
    // getRawAsset THROWS on an unknown key rather than returning null, so an
    // unembedded path — /favicon.ico is the one every browser asks for — would
    // otherwise take the whole server down. A miss must be a 404, not a crash.
    try {
      const buf = sea.getRawAsset(clean);
      return buf ? Buffer.from(buf) : null;
    } catch { return null; }
  }
  try { return fs.readFileSync(path.join(__dirname, 'public', clean)); }
  catch { return null; }
}

module.exports = { isPackaged, dataDir, readStatic, appDataRoot };
