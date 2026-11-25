// Every credential box, checked before it is saved.
//
// The hard lesson from WebTester+: a browser password manager will happily
// autofill a Google key into the OpenRouter box, and the app then runs a
// fourteen-minute job before every agent fails with "Missing Authentication
// header". So each box is checked three ways — the SHAPE of the value (and
// which box it actually belongs in), that it is not a duplicate of another box,
// and LIVE against the provider — and nothing is saved unless every box passes.
const https = require('https');
const config = require('./config');
const online = require('./online');

const SPEC = {
  openrouter_key: {
    label: 'OpenRouter API key', hint: 'starts sk-or-',
    shape: v => /^sk-or-[A-Za-z0-9._-]{20,}$/.test(v),
    looksLike: v => /^AIza[A-Za-z0-9._-]{20,}$/.test(v) ? 'a Google API key (that belongs in no box here — Aesthetic+ does not use Google APIs)'
      : /^sk-ant-/.test(v) ? 'an Anthropic key (paste it in the Anthropic box)'
      : /^(figd_|figu_)/.test(v) ? 'a Figma token (paste it in the Figma box)'
      : /^apify_api_/.test(v) ? 'an Apify token' : null
  },
  anthropic_key: {
    label: 'Anthropic API key', hint: 'starts sk-ant-',
    shape: v => /^sk-ant-[A-Za-z0-9._-]{20,}$/.test(v),
    looksLike: v => /^sk-or-/.test(v) ? 'an OpenRouter key (paste it in the OpenRouter box)'
      : /^(figd_|figu_)/.test(v) ? 'a Figma token (paste it in the Figma box)' : null
  },
  figma_token: {
    label: 'Figma personal access token', hint: 'starts figd_ or figu_',
    shape: v => /^(figd_|figu_)[A-Za-z0-9._-]{20,}$/.test(v),
    looksLike: v => /^sk-or-/.test(v) ? 'an OpenRouter key' : /^sk-ant-/.test(v) ? 'an Anthropic key' : null
  },
  figma_mcp_url: {
    label: 'Figma MCP server URL', hint: 'e.g. http://127.0.0.1:3845/mcp (Figma desktop, Dev Mode) or https://mcp.figma.com/mcp',
    optional: true,
    shape: v => /^https?:\/\/.+/i.test(v),
    looksLike: () => null
  }
};
const FIELDS = Object.keys(SPEC);

// A pasted key often arrives with a trailing word, a quote or a stray dash.
// Keep the first token when that token is a well-formed key on its own.
function clean(key, raw) {
  const v = String(raw || '').trim().replace(/^["']|["']$/g, '');
  const spec = SPEC[key];
  if (!spec || spec.shape(v)) return v;
  const first = v.split(/[\s,;]+/)[0];
  return spec.shape(first) ? first : v;
}

function formatError(key, value) {
  const spec = SPEC[key];
  if (!spec) return null;
  const v = String(value || '').trim();
  if (!v) return spec.optional ? null : 'is empty';
  if (spec.shape(v)) return null;
  const what = spec.looksLike(v);
  return what ? `this looks like ${what}` : `does not look like ${spec.label.toLowerCase()} (${spec.hint})`;
}

// ------------------------------------------------------------- live checks --
function req({ host, path: p, headers = {}, method = 'GET', body = null, timeout = 12000 }) {
  return new Promise(resolve => {
    const r = https.request({ hostname: host, path: p, method, headers: { 'User-Agent': 'aesthetic-plus/1.0', ...headers } }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', d => { b += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* text */ } resolve({ status: res.statusCode, body: b.slice(0, 900), json: j }); });
    });
    r.setTimeout(timeout, () => { r.destroy(); resolve({ status: 0, body: 'timed out' }); });
    r.on('error', e => resolve({ status: 0, body: e.message }));
    if (body) r.write(body);
    r.end();
  });
}

const LIVE = {
  async openrouter_key(v) {
    const r = await req({ host: 'openrouter.ai', path: '/api/v1/key', headers: { Authorization: `Bearer ${v}` } });
    if (r.status === 200) { const d = (r.json || {}).data || {}; return { ok: true, note: d.label ? `accepted (${d.label})` : 'accepted' }; }
    if (r.status === 401) return { ok: false, error: 'OpenRouter rejected this key' };
    if (!r.status) return { ok: null, note: `could not reach OpenRouter (${r.body})` };
    return { ok: false, error: `OpenRouter answered HTTP ${r.status}` };
  },
  async anthropic_key(v) {
    const r = await req({ host: 'api.anthropic.com', path: '/v1/models?limit=1', headers: { 'x-api-key': v, 'anthropic-version': '2023-06-01' } });
    if (r.status === 200) return { ok: true, note: 'accepted' };
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'Anthropic rejected this key' };
    if (!r.status) return { ok: null, note: `could not reach Anthropic (${r.body})` };
    return { ok: false, error: `Anthropic answered HTTP ${r.status}` };
  },
  async figma_token(v) {
    const r = await req({ host: 'api.figma.com', path: '/v1/me', headers: { 'X-Figma-Token': v } });
    if (r.status === 200) return { ok: true, note: `accepted (${((r.json || {}).email) || 'Figma account'})` };
    if (r.status === 403 || r.status === 401) return { ok: false, error: 'Figma rejected this token' };
    if (!r.status) return { ok: null, note: `could not reach Figma (${r.body})` };
    return { ok: false, error: `Figma answered HTTP ${r.status}` };
  },
  async figma_mcp_url() { return { ok: null, note: 'checked when the Figma panel connects' }; }
};

/* Validate a batch of incoming values. Nothing is saved unless this passes. */
async function validate(incoming) {
  const errors = {}, warnings = [];
  for (const [k, v] of Object.entries(incoming)) {
    const e = formatError(k, v);
    if (e) errors[k] = e;
  }
  const seen = new Map();
  for (const [k, v] of Object.entries(incoming)) {
    if (!v) continue;
    if (seen.has(v)) errors[k] = `is the same value as ${SPEC[seen.get(v)].label} — one of the two boxes has the wrong key in it`;
    else seen.set(v, k);
  }
  const live = await Promise.all(Object.entries(incoming).filter(([k]) => !errors[k] && LIVE[k]).map(async ([k, v]) => [k, await LIVE[k](v)]));
  for (const [k, r] of live) {
    if (r.ok === false) errors[k] = r.error;
    else if (r.ok === null && r.note) warnings.push(`${SPEC[k].label}: ${r.note}`);
  }
  return { errors, warnings };
}

async function statusAll() {
  const out = {};
  for (const k of FIELDS) {
    const v = config.get(k);
    if (!v) { out[k] = { set: false }; continue; }
    const fmt = formatError(k, v);
    out[k] = fmt ? { set: true, ok: false, error: fmt } : { set: true, ...(LIVE[k] ? await LIVE[k](v) : { ok: true }) };
  }
  return out;
}

/* Pre-flight before anything that will spend model tokens: a run that is going
   to fail on the very first model call should fail in the form, not fourteen
   minutes in. `provider` is 'openrouter' | 'anthropic' | 'both'. */
async function providerReady(provider = 'openrouter') {
  const need = provider === 'both' ? ['openrouter_key', 'anthropic_key'] : [provider === 'anthropic' ? 'anthropic_key' : 'openrouter_key'];
  for (const k of need) {
    const v = config.get(k);
    if (!v) return { ok: false, message: `No ${SPEC[k].label} — add it in Settings (or import it from your other fourdm apps).` };
    const fmt = formatError(k, v);
    if (fmt) return { ok: false, message: `The ${SPEC[k].label} in Settings ${fmt}. Fix it in Settings before running.` };
    const live = await LIVE[k](v);
    // ok === null means we could not REACH the provider. That is the network,
    // not the key, and it must never stop a study from starting — the run will
    // wait for the network when it gets to its first model call.
    if (live.ok === null) return { ok: true, warning: `${SPEC[k].label} could not be checked (${live.note || 'the provider was unreachable'}). Starting anyway — the study waits for the network rather than failing.` };
    if (live.ok === false) return { ok: false, message: `${SPEC[k].label}: ${live.error}. Fix it in Settings before running.` };
  }
  return { ok: true };
}

module.exports = { SPEC, FIELDS, clean, formatError, validate, statusAll, providerReady };
