'use strict';
// Credential resolution, in the same precedence the other fourdm apps use:
//   1. this app's own Settings row
//   2. the shared store at ~/.config/fourdm/connectors.json
//   3. an environment variable
//
// Values are never logged and never returned to the browser. The Settings API
// reports only whether a key is set and where it came from.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setting } = require('../db');

const SHARED = path.join(os.homedir(), '.config', 'fourdm', 'connectors.json');

const KEYS = {
  anthropic_key: { env: 'ANTHROPIC_API_KEY', label: 'Anthropic API key', used_for: 'the programme assessment agent (Claude)' },
  apify_token: { env: 'APIFY_TOKEN', label: 'Apify token', used_for: 'web search and YouTube research' },
  youtube_api_key: { env: 'YOUTUBE_API_KEY', label: 'YouTube Data API key', used_for: 'YouTube research (preferred over Apify when set)' },
};

let sharedCache = { at: 0, data: {} };
function shared() {
  // Re-read at most once a minute, so a key pasted into the shared file needs no restart.
  if (Date.now() - sharedCache.at < 60000) return sharedCache.data;
  try { sharedCache = { at: Date.now(), data: JSON.parse(fs.readFileSync(SHARED, 'utf8')) }; }
  catch { sharedCache = { at: Date.now(), data: {} }; }
  return sharedCache.data;
}

function resolve(name) {
  const own = (setting(name) || '').trim();
  if (own) return { value: own, source: 'settings' };
  const sh = String(shared()[name] || '').trim();
  if (sh) return { value: sh, source: 'shared store' };
  const env = KEYS[name] && process.env[KEYS[name].env];
  if (env && env.trim()) return { value: env.trim(), source: 'environment' };
  return { value: '', source: null };
}

function get(name) { return resolve(name).value; }

function status() {
  return Object.entries(KEYS).map(([name, meta]) => {
    const r = resolve(name);
    return { name, label: meta.label, used_for: meta.used_for, set: !!r.value, source: r.source };
  });
}

function save(name, value) {
  if (!KEYS[name]) throw new Error('unknown key ' + name);
  setting(name, String(value || '').trim());
  return status().find((s) => s.name === name);
}

module.exports = { get, resolve, status, save, KEYS, SHARED };
