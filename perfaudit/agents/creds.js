// One credential resolver for every connector in the app.
//
// Precedence: this app's own Settings row → the fleet-wide shared store at
// ~/.config/fourdm/connectors.json → the environment. The shared store exists
// because nine sibling apps once kept private copies of the same keys, which is
// how two of them sat on a stale DataForSEO credential for weeks while a third
// held a working one. Paste a key once and every app picks it up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getSetting } = require('../db');

const SHARED = path.join(os.homedir(), '.config', 'fourdm', 'connectors.json');
let cache = null, cachedAt = 0;

function shared(name) {
  // Re-read at most once a minute, so a pasted key needs no restart.
  if (cache === null || Date.now() - cachedAt > 60000) {
    try { cache = JSON.parse(fs.readFileSync(SHARED, 'utf8')); } catch { cache = {}; }
    cachedAt = Date.now();
  }
  return (cache && typeof cache[name] === 'string') ? cache[name] : '';
}

// cred('windsor_api_key', 'WINDSOR_API_KEY')
function cred(key, envName) {
  const v = getSetting(key) || shared(key) || (envName ? process.env[envName] : '') || '';
  return String(v).trim();
}

module.exports = { cred, shared, SHARED };
