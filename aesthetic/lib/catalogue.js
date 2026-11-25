// The live model catalogues — OpenRouter (open-weight) and Anthropic — and the
// per-agent "top 7".
//
// No model id is hardcoded as a choice. OpenRouter's public /api/v1/models
// (no key needed, so the pickers work before any credential is pasted) supplies
// the open-weight roster; Anthropic's /v1/models supplies its own, which needs
// the user's Anthropic key and is only fetched when they have one. Each roster
// is ranked separately for each KIND of work the agents do, using the
// third-party Artificial Analysis indices OpenRouter publishes, plus context,
// output ceiling, vision and price.
//
// Every agent therefore gets a shortlist of the SEVEN models best suited to its
// objective, with the leader pre-selected — and the same agent can be switched
// to Anthropic on the Models panel. A better model appearing next week enters
// the shortlists on the next refresh without a code change.
const https = require('https');
const { getSetting, setSetting } = require('../db');
const config = require('./config');
const online = require('./online');

const CACHE = 'openrouter_catalogue', ANTHROPIC_CACHE = 'anthropic_catalogue', TTL_HOURS = 12;
const VARIANT = /:(free|batch|extended|nitro|floor|online|thinking)$/;
const TOP_N = 7;                     // the brief: "selection of top 7 models"

function getJSON({ host, path: p, headers = {}, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host, path: p, method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'aesthetic-plus/1.0', ...headers } }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`${host}: HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error(`${host}: timed out`)); });
    req.on('error', reject);
    req.end();
  });
}

const usdPerM = v => Math.round((Number(v) || 0) * 1e6 * 1000) / 1000;
function normalise(m) {
  const sp = new Set(m.supported_parameters || []);
  const aa = ((m.benchmarks || {}).artificial_analysis) || {};
  const arch = m.architecture || {}, tp = m.top_provider || {};
  return {
    id: m.id, name: (m.name || m.id).replace(/^[^:]+:\s*/, ''), vendor: String(m.id).split('/')[0],
    provider: 'openrouter',
    openWeight: !!m.hugging_face_id, hf: m.hugging_face_id || '',
    context: m.context_length || tp.context_length || 0, maxOut: tp.max_completion_tokens || 0,
    usd: [usdPerM(m.pricing && m.pricing.prompt), usdPerM(m.pricing && m.pricing.completion)],
    intel: aa.intelligence_index || null, code: aa.coding_index || null, agentic: aa.agentic_index || null,
    reasoning: sp.has('reasoning') || sp.has('reasoning_effort'), structured: sp.has('structured_outputs') || sp.has('response_format'),
    temperature: sp.has('temperature'),
    vision: (arch.input_modalities || []).includes('image'),
    textOut: (arch.output_modalities || ['text']).includes('text')
  };
}

// Open weights, text out, priced (a $0 price is a queued free variant), not a
// routing-variant slug, and at least 128k context — the reference-corpus
// prompts here run to ~70k tokens.
const eligible = m => m.openWeight && m.textOut && m.context >= 128000 && m.usd[0] > 0 && m.usd[1] > 0 && !VARIANT.test(m.id);

let memo = null;
function readCache() {
  if (memo) return memo;
  try { const j = JSON.parse(getSetting(CACHE) || 'null'); if (j && j.models && j.models.length) memo = j; } catch { /* none */ }
  return memo;
}
const ageHours = () => { const c = readCache(); return c ? (Date.now() - c.at) / 3.6e6 : Infinity; };

async function refresh({ force = false } = {}) {
  if (!force && ageHours() < TTL_HOURS) return { ok: true, cached: true, count: readCache().models.length };
  try {
    const raw = await getJSON({ host: 'openrouter.ai', path: '/api/v1/models' });
    if (!Array.isArray(raw.data)) throw new Error('unexpected catalogue shape');
    const models = raw.data.map(normalise).filter(eligible);
    if (!models.length) throw new Error('no eligible open-weight models in the catalogue');
    memo = { at: Date.now(), models, scanned: raw.data.length };
    setSetting(CACHE, JSON.stringify(memo));
    setSetting('catalogue_error', '');
    return { ok: true, count: models.length, scanned: raw.data.length };
  } catch (e) {
    // Offline is not a catalogue error: the cached roster stands, and the next
    // refresh (or the first one after the network returns) picks it up.
    const offline = online.looksLikeNetwork(e) && !(await online.check({ force: true }));
    setSetting('catalogue_error', offline ? '' : e.message);
    return { ok: false, error: e.message, offline };
  }
}

// Used only until the first successful fetch (a machine with no network).
const FALLBACK = [
  ['moonshotai/kimi-k3', 'Kimi K3', 1048576, 262144, [2.65, 13], 43.8, 60, 50, true],
  ['z-ai/glm-5.3', 'GLM 5.3', 1310720, 131072, [1.4, 4.4], 45, 62, 52, false],
  ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 1310720, 131072, [0.15, 0.6], 41.9, 55, 45, true],
  ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1048576, 262144, [0.15, 0.5], 39.5, 58, 42, true],
  ['qwen/qwen3.8-27b', 'Qwen3.8 27B', 1000000, 131072, [0.21, 1.3], 33.9, 52, 40, true],
  ['minimax/minimax-m3', 'MiniMax M3', 1048576, 262144, [0.3, 1.2], 29.6, 45, 35, true],
  ['xiaomi/mimo-v2.5', 'MiMo V2.5', 1050000, 131072, [0.14, 0.6], 22.3, 38, 25, true],
  ['thinkingmachines/inkling', 'Inkling', 1048576, 131072, [1, 4], 25.5, 40, 30, true]
].map(([id, name, context, maxOut, usd, intel, code, agentic, vision]) => ({ id, name, vendor: id.split('/')[0], provider: 'openrouter',
  openWeight: true, context, maxOut, usd, intel, code, agentic, reasoning: true, structured: true, temperature: true, vision, textOut: true }));

const models = () => { const c = readCache(); return c ? c.models : FALLBACK; };

/* ---- Anthropic ---------------------------------------------------------------
   The brief asks for Anthropic models "where the user decides to use that". The
   list is read live from Anthropic's own /v1/models so a newly released model
   is offered the day it ships; the ranking hints (intelligence, price, vision)
   come from the model family in its id, because Anthropic publishes no index.  */
/* Prices are per million tokens (input, output), as Anthropic publishes them.
   The most specific pattern wins. The 4.6-and-later generations have a 1M
   context and a 128K output ceiling; Anthropic's /v1/models also reports
   both (max_input_tokens, max_tokens) and those win when present. The old
   flat table priced every Opus at $15/$75 — three to four times what Opus 5.5
   costs — so every Anthropic run reported a cost it had not incurred. */
const ANTHROPIC_TIERS = [
  [/fable|mythos/i,          { intel: 50, code: 66, agentic: 58, usd: [10, 50], context: 1000000, maxOut: 128000 }],
  [/opus-5-5/i,              { intel: 48, code: 66, agentic: 57, usd: [4, 20],  context: 1000000, maxOut: 128000 }],
  [/opus-(5|4-[678])/i,      { intel: 47, code: 65, agentic: 56, usd: [5, 25],  context: 1000000, maxOut: 128000 }],
  [/opus/i,                  { intel: 45, code: 62, agentic: 54, usd: [15, 75], context: 200000,  maxOut: 32000 }],
  [/sonnet-5/i,              { intel: 45, code: 63, agentic: 54, usd: [2, 10],  context: 1000000, maxOut: 128000 }],
  [/sonnet-4-6/i,            { intel: 43, code: 61, agentic: 52, usd: [3, 15],  context: 1000000, maxOut: 128000 }],
  [/sonnet/i,                { intel: 41, code: 58, agentic: 50, usd: [3, 15],  context: 200000,  maxOut: 64000 }],
  [/haiku/i,                 { intel: 33, code: 45, agentic: 36, usd: [1, 5],   context: 200000,  maxOut: 64000 }]
];
function normaliseAnthropic(m) {
  const id = m.id || '';
  const tier = (ANTHROPIC_TIERS.find(([re]) => re.test(id)) || [null, ANTHROPIC_TIERS[6][1]])[1];
  return { id, name: m.display_name || id, vendor: 'anthropic', provider: 'anthropic', openWeight: false,
    context: Number(m.max_input_tokens) || tier.context, maxOut: Number(m.max_tokens) || tier.maxOut,
    usd: tier.usd, intel: tier.intel, code: tier.code, agentic: tier.agentic,
    // Sampling settings (temperature) were removed from Claude Opus 4.7 onwards,
    // Opus 5/5.5, Sonnet 5/5.5 and Fable/Mythos: sending one is a 400. They are
    // never sent to those models, rather than learned from the error each time.
    reasoning: true, structured: true, temperature: !/fable|mythos|opus-(5|4-[789])|sonnet-5/i.test(id), vision: true, textOut: true };
}
const ANTHROPIC_FALLBACK = [
  { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5', display_name: 'Claude Opus 5' },
  { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' },
  { id: 'claude-fable-5-1', display_name: 'Claude Fable 5.1' },
  { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5' }
].map(normaliseAnthropic);

let aMemo = null;
function readAnthropicCache() {
  if (aMemo) return aMemo;
  try {
    const j = JSON.parse(getSetting(ANTHROPIC_CACHE) || 'null');
    if (j && j.models && j.models.length) {
      // A cache written before the price table was corrected carries the old
      // prices: re-derive every entry from its id (keeping the API's limits).
      if (j.v !== 3) j.models = j.models.map(m => normaliseAnthropic({ id: m.id, display_name: m.name }));
      aMemo = j;
    }
  } catch { /* none */ }
  return aMemo;
}
async function refreshAnthropic({ force = false } = {}) {
  const key = config.get('anthropic_key');
  if (!key) return { ok: false, error: 'no Anthropic key' };
  const c = readAnthropicCache();
  if (!force && c && (Date.now() - c.at) / 3.6e6 < TTL_HOURS) return { ok: true, cached: true, count: c.models.length };
  try {
    const raw = await getJSON({ host: 'api.anthropic.com', path: '/v1/models?limit=100', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
    const list = (raw.data || []).map(normaliseAnthropic).filter(m => m.id);
    if (!list.length) throw new Error('no models returned');
    aMemo = { v: 3, at: Date.now(), models: list };
    setSetting(ANTHROPIC_CACHE, JSON.stringify(aMemo));
    return { ok: true, count: list.length };
  } catch (e) { return { ok: false, error: e.message }; }
}
const anthropicModels = () => { const c = readAnthropicCache(); return (c ? c.models : (config.get('anthropic_key') ? ANTHROPIC_FALLBACK : [])); };

const byId = id => models().find(m => m.id === id) || anthropicModels().find(m => m.id === id) || null;

function status() {
  const c = readCache(), a = readAnthropicCache();
  return {
    live: !!c, count: models().length, scanned: c ? c.scanned : 0, fetchedAt: c ? new Date(c.at).toISOString() : '',
    ageHours: c ? Math.round(ageHours() * 10) / 10 : null, error: getSetting('catalogue_error') || '',
    source: c ? 'OpenRouter live catalogue' : 'built-in fallback',
    anthropic: { available: !!config.get('anthropic_key'), count: anthropicModels().length, live: !!a, fetchedAt: a ? new Date(a.at).toISOString() : '' }
  };
}

/* ---- profiles ---------------------------------------------------------------
   What each kind of agent in Aesthetic+ needs from a model:
     design      — the six aspect agents. They read a whole design system's
                   measurements plus a reference corpus and invent six credible
                   directions. Raw intelligence and context first; vision is a
                   strong bonus because they are also shown screenshots.
     synthesis   — brand reading and the final art-direction. Intelligence and
                   context, long output.
     code        — the implementation deep dive: real CSS, tokens, components,
                   motion. Coding index first, output ceiling close behind.
     research    — classifying and ranking the reference corpus. Runs often on
                   small inputs, so price matters and raw intelligence less.
     vision      — reading screenshots of the brand and the references. Must
                   accept images; cheap, because it runs per screenshot.        */
const PROFILES = {
  design:     { intel: 1.0, code: 0.25, agentic: 0.4, context: 0.35, maxOut: 0.4, cheap: 0.2, vision: 0.35, effort: 'high' },
  synthesis:  { intel: 1.0, code: 0.15, agentic: 0.45, context: 0.4, maxOut: 0.3, cheap: 0.25, vision: 0.2, effort: 'high' },
  code:       { intel: 0.55, code: 1.0, agentic: 0.35, context: 0.25, maxOut: 0.5, cheap: 0.2, vision: 0.1, effort: 'high' },
  research:   { intel: 0.7, code: 0.1, agentic: 0.45, context: 0.2, maxOut: 0.2, cheap: 0.7, vision: 0, effort: 'medium' },
  vision:     { intel: 0.7, code: 0.0, agentic: 0.1, context: 0.1, maxOut: 0.15, cheap: 0.8, vision: 1.0, effort: 'low', needVision: true }
};
// A typical AGENT call here: ~55k of evidence and reference records in, and an
// aspect agent's five specified options out. Under-stating the output made the
// Models panel quote about half the true price.
const RUN_IN = 55000, RUN_OUT = 25000;
const runCost = m => (m.usd[0] * RUN_IN + m.usd[1] * RUN_OUT) / 1e6;

function ranked(profile, list = models()) {
  const w = PROFILES[profile] || PROFILES.design;
  const pool = list.filter(m => (w.needVision ? m.vision : true));
  if (!pool.length) return [];
  // Normalise across THIS roster, not against fixed numbers — the benchmark
  // scales drift as Artificial Analysis re-bases its indices.
  const span = k => { const v = pool.map(m => m[k]).filter(x => x != null); return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1]; };
  const S = { intel: span('intel'), code: span('code'), agentic: span('agentic') };
  const costs = pool.map(runCost), lo = Math.min(...costs), hi = Math.max(...costs);
  const n = (v, [a, b]) => (v == null || b <= a) ? 0.35 : Math.max(0, Math.min(1, (v - a) / (b - a)));
  return pool.map(m => {
    const s = w.intel * n(m.intel, S.intel) + w.code * n(m.code, S.code) + w.agentic * n(m.agentic, S.agentic) +
      w.context * Math.min(1, m.context / 1000000) + w.maxOut * Math.min(1, (m.maxOut || 16384) / 128000) +
      w.cheap * (hi > lo ? 1 - (Math.log(runCost(m)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : 1) +
      (w.vision || 0) * (m.vision ? 1 : 0) + (m.reasoning ? 0.1 : 0);
    return { ...m, score: Math.round(s * 1000) / 1000, runUsd: Math.round(runCost(m) * 1000) / 1000 };
  }).sort((a, b) => b.score - a.score);
}

/* The seven for one profile: best first, at most two per lab, so the shortlist
   is genuinely seven different options and not one vendor's model family. */
function top7(profile, provider = 'openrouter') {
  const list = provider === 'anthropic' ? anthropicModels() : models();
  const out = [], per = {};
  const cap = provider === 'anthropic' ? TOP_N : 2;
  for (const m of ranked(profile, list)) {
    if ((per[m.vendor] || 0) >= cap) continue;
    per[m.vendor] = (per[m.vendor] || 0) + 1;
    out.push(m);
    if (out.length === TOP_N) break;
  }
  return out;
}

module.exports = { refresh, refreshAnthropic, models, anthropicModels, byId, status, ranked, top7, PROFILES, runCost, TOP_N };
