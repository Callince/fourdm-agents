// API-key checks — so a key pasted into the wrong box is caught at Save, not
// seventeen agents later.
//
// Two layers. The FORMAT check is instant and offline: every provider's keys
// have a recognisable shape (OpenRouter sk-or-…, Google AIza…, Apify
// apify_api_…, Merriam-Webster UUIDs), so a Google key in the OpenRouter box
// is refused with the name of the box it belongs in. The LIVE check asks each
// provider whether it accepts the key, using the cheapest call it offers (no
// model tokens, no PageSpeed run). Only a definite "rejected" blocks a save; a
// network failure is reported but never locks the user out.
const config = require('./config');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SPEC = {
  openrouter_key: { label: 'OpenRouter API key', re: /^sk-or-[A-Za-z0-9_-]{20,}$/, shape: 'starts with sk-or-' },
  apify_token: { label: 'Apify API token', re: /^apify_api_[A-Za-z0-9]{20,}$/, shape: 'starts with apify_api_' },
  psi_key: { label: 'Google PageSpeed Insights key', re: /^AIza[0-9A-Za-z_-]{35}$/, shape: 'starts with AIza, 39 characters' },
  mw_key: { label: 'Merriam-Webster Collegiate key', re: UUID, shape: 'a UUID like 1a2b3c4d-…' },
  mw_thesaurus_key: { label: 'Merriam-Webster Thesaurus key', re: UUID, shape: 'a UUID like 1a2b3c4d-…' },
  languagetool_user: { label: 'LanguageTool username', re: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, shape: 'the email address of your LanguageTool account' },
  languagetool_key: { label: 'LanguageTool Premium API key', re: /^[A-Za-z0-9_-]{8,64}$/, shape: 'letters and digits, from languagetool.org → Account → API key' }
};
const FIELDS = Object.keys(SPEC);

// What gets copied along with a key: "Bearer ", quotes, and stray text after a
// space (one saved key here carried a trailing " -"). If the first word is a
// well-formed key, that word is the key.
function clean(field, v) {
  let s = String(v || '').trim().replace(/^Bearer\s+/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
  const first = s.split(/\s+/)[0];
  if (SPEC[field] && !SPEC[field].re.test(s) && SPEC[field].re.test(first)) s = first;
  return s;
}

// What a pasted value looks like, whichever box it went into.
function identify(v) {
  if (/^sk-or-/.test(v)) return 'openrouter_key';
  if (/^apify_api_/.test(v)) return 'apify_token';
  if (/^AIza/.test(v)) return 'psi_key';
  if (/^sk-ant-/.test(v)) return 'anthropic';
  if (/^sk-/.test(v)) return 'openai';
  if (/@/.test(v)) return 'languagetool_user';
  return null;
}
const OTHER = { anthropic: 'an Anthropic key — WebTester+ uses OpenRouter, not Anthropic directly', openai: 'an OpenAI-style key — WebTester+ needs an OpenRouter key (sk-or-…)' };

function formatError(field, value) {
  const s = SPEC[field];
  if (!s || s.re.test(value)) return null;
  const like = identify(value);
  if (like && like !== field) {
    return SPEC[like] ? `That is not ${a(s.label)} — it looks like ${a(SPEC[like].label)}. Paste it in the "${SPEC[like].label}" box instead. (${s.label}: ${s.shape}.)`
      : `That is not ${a(s.label)} — it looks like ${OTHER[like]}.`;
  }
  if (/\s/.test(value)) return `The ${s.label} contains a space or line break — copy it again without surrounding text.`;
  return `That does not look like ${a(s.label)} (${s.shape}).`;
}
const a = label => (/^[AEIOU]/.test(label) ? 'an ' : 'a ') + label;

// --------------------------------------------------------------- live checks --
// Each returns { ok: true } | { ok: false, message } (definitely rejected) |
// { ok: null, message } (could not tell — offline, provider down).
async function hit(url, init = {}, ms = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...init, signal: ctl.signal }); return { status: r.status, text: await r.text() }; }
  finally { clearTimeout(t); }
}
const unsure = e => ({ ok: null, message: `could not reach the provider to check (${e.name === 'AbortError' ? 'timed out' : e.message})` });

const LIVE = {
  async openrouter_key(k) {
    const r = await hit('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${k}` } });
    if (r.status === 200) {
      let d = {}; try { d = JSON.parse(r.text).data || {}; } catch { /* keep */ }
      if (d.limit_remaining != null && d.limit_remaining <= 0) return { ok: false, message: 'OpenRouter accepts this key but its credit limit is used up — raise the limit at openrouter.ai/keys' };
      return { ok: true, message: d.limit != null ? `credit left on this key: $${Number(d.limit_remaining).toFixed(2)}` : '' };
    }
    if (r.status === 401 || r.status === 403) return { ok: false, message: `OpenRouter rejected this key (HTTP ${r.status}: ${msgOf(r.text)})` };
    return { ok: null, message: `OpenRouter answered HTTP ${r.status}` };
  },
  async apify_token(k) {
    const r = await hit('https://api.apify.com/v2/users/me', { headers: { Authorization: `Bearer ${k}` } });
    if (r.status === 200) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, message: `Apify rejected this token (HTTP ${r.status})` };
    return { ok: null, message: `Apify answered HTTP ${r.status}` };
  },
  // A deliberately invalid URL: Google checks the key first, so a bad key says
  // API_KEY_INVALID and a good one says "invalid argument" — no PageSpeed run.
  async psi_key(k) {
    const r = await hit(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=not-a-url&key=${encodeURIComponent(k)}`);
    if (/API_KEY_INVALID|API key not valid/i.test(r.text)) return { ok: false, message: 'Google rejected this key (API key not valid)' };
    if (/SERVICE_DISABLED|has not been used|is disabled/i.test(r.text)) return { ok: false, message: 'The key is valid but the PageSpeed Insights API is not enabled for its Google Cloud project — enable it under APIs & Services' };
    if (/API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|API_KEY_SERVICE_BLOCKED/i.test(r.text)) return { ok: false, message: 'The key has restrictions that block this app — allow the PageSpeed Insights API (and no referrer restriction) in Google Cloud → Credentials' };
    if (r.status === 400 || r.status === 200) return { ok: true };
    return { ok: null, message: `Google answered HTTP ${r.status}` };
  },
  mw_key: k => mw(k, 'collegiate', 'thesaurus'),
  mw_thesaurus_key: k => mw(k, 'thesaurus', 'collegiate'),
  async languagetool_key(k, all) {
    const user = all.languagetool_user;
    if (!user) return { ok: null, message: 'add the LanguageTool username (email) too — the key is checked with it' };
    const body = new URLSearchParams({ text: 'Hello world.', language: 'en-US', username: user, apiKey: k });
    const r = await hit('https://api.languagetoolplus.com/v2/check', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (r.status === 200) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, message: `LanguageTool rejected this username + key (HTTP ${r.status}: ${r.text.slice(0, 120)})` };
    return { ok: null, message: `LanguageTool answered HTTP ${r.status}` };
  }
};
// Merriam-Webster issues one key per reference, and both are UUIDs — so a
// rejected key is tried on the other reference to say which box it belongs in.
async function mw(k, ref, other) {
  const probe = async r => { const x = await hit(`https://www.dictionaryapi.com/api/v3/references/${r}/json/test?key=${encodeURIComponent(k)}`); return /^\s*\[/.test(x.text) ? true : /Invalid API key|not subscribed/i.test(x.text) ? false : null; };
  const own = await probe(ref);
  if (own) return { ok: true };
  if (own === null) return { ok: null, message: 'Merriam-Webster gave an unexpected answer' };
  const alt = await probe(other).catch(() => null);
  const name = r => `Merriam-Webster ${r === 'collegiate' ? 'Collegiate' : 'Thesaurus'} key`;
  return { ok: false, message: alt ? `This is ${a(name(other))}, not ${a(name(ref))} — paste it in the "${name(other)}" box instead` : `Merriam-Webster rejected this key for the ${ref === 'collegiate' ? 'Collegiate dictionary' : 'Thesaurus'}` };
}
const msgOf = t => { try { const j = JSON.parse(t); return (j.error && (j.error.message || j.error.type)) || t.slice(0, 120); } catch { return t.slice(0, 120); } };

async function live(field, value, all = {}) {
  if (!LIVE[field]) return { ok: null, message: '' };
  try { return await LIVE[field](value, all); } catch (e) { return unsure(e); }
}

/* Validate a Settings save. `incoming` = only the fields the user typed.
   Returns { errors: {field: msg}, warnings: {field: msg}, checked: {field: result} }. */
async function validate(incoming) {
  const errors = {}, warnings = {};
  const merged = Object.fromEntries(FIELDS.map(f => [f, incoming[f] != null ? incoming[f] : config.get(f)]));
  for (const [f, v] of Object.entries(incoming)) { const e = formatError(f, v); if (e) errors[f] = e; }
  // The same secret in two boxes is always a paste mistake (or browser autofill).
  for (const [f, v] of Object.entries(incoming)) {
    if (errors[f]) continue;
    const twin = FIELDS.find(g => g !== f && merged[g] && merged[g] === v);
    if (twin) errors[f] = `The same value is already saved as the ${SPEC[twin].label} — each box needs its own key.`;
  }
  const checked = {};
  await Promise.all(Object.entries(incoming).filter(([f]) => !errors[f]).map(async ([f, v]) => {
    const r = await live(f, v, merged);
    checked[f] = r;
    if (r.ok === false) errors[f] = r.message;
    else if (r.ok === null && r.message) warnings[f] = r.message;
  }));
  return { errors, warnings, checked };
}

/* Status of every key currently in force, for the Settings badges. */
async function statusAll() {
  const all = Object.fromEntries(FIELDS.map(f => [f, config.get(f)]));
  const out = {};
  await Promise.all(FIELDS.map(async f => {
    const v = all[f];
    if (!v) { out[f] = { set: false }; return; }
    const fe = formatError(f, v);
    if (fe) { out[f] = { set: true, ok: false, message: fe, source: config.source(f) }; return; }
    if (f === 'languagetool_user') { out[f] = { set: true, ok: null, message: '', source: config.source(f) }; return; }
    out[f] = { set: true, ...(await live(f, v, all)), source: config.source(f) };
  }));
  // The username is checked together with the key.
  if (out.languagetool_user.set && out.languagetool_key.set && out.languagetool_user.ok !== false) out.languagetool_user = { ...out.languagetool_user, ok: out.languagetool_key.ok };
  return out;
}

/* Before an audit or a Re-analyse: is the OpenRouter key good? A good answer is
   cached for 10 minutes; a rejection is never cached (the user is about to fix it). */
let orCache = { key: '', at: 0 };
async function openrouterReady() {
  const k = config.get('openrouter_key');
  if (!k) return { ok: true, missing: true };
  if (orCache.key === k && Date.now() - orCache.at < 600000) return { ok: true };
  const fe = formatError('openrouter_key', k);
  if (fe) return { ok: false, message: `The saved OpenRouter key is wrong: ${fe} Open Settings and paste your OpenRouter key.` };
  const r = await live('openrouter_key', k);
  if (r.ok === false) return { ok: false, message: `${r.message}. Open Settings and paste a working OpenRouter key.` };
  if (r.ok) orCache = { key: k, at: Date.now() };
  return { ok: true, unsure: r.ok === null };
}

module.exports = { SPEC, FIELDS, clean, formatError, identify, live, validate, statusAll, openrouterReady };
