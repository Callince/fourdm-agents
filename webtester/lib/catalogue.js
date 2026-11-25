// The live OpenRouter model catalogue and the per-agent "top 8".
//
// No model id is hardcoded as a choice anywhere in WebTester+. This module reads
// OpenRouter's public /api/v1/models (no key needed, so the pickers work before
// any credential is pasted), keeps the OPEN-WEIGHT models — those OpenRouter
// links to published weights on Hugging Face — and ranks them separately for
// each kind of work the agents do, using the third-party Artificial Analysis
// indices OpenRouter publishes (intelligence, coding, agentic), context window,
// output ceiling and price.
//
// Every agent therefore gets its own shortlist of the eight models best suited
// to ITS objective, drawn from at least five different labs, with the leader
// pre-selected. A better model appearing on OpenRouter next week enters the
// shortlists on the next refresh without a code change.
const https = require('https');
const { getSetting, setSetting } = require('../db');

const CACHE = 'openrouter_catalogue', TTL_HOURS = 12;
const VARIANT = /:(free|batch|extended|nitro|floor|online|thinking)$/;

function fetchModels(timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: 'openrouter.ai', path: '/api/v1/models', method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'webtester-plus/1.0' } }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`OpenRouter catalogue: HTTP ${res.statusCode}`));
        try { const j = JSON.parse(body); Array.isArray(j.data) ? resolve(j.data) : reject(new Error('unexpected catalogue shape')); }
        catch (e) { reject(e); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error('OpenRouter catalogue: timed out')); });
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
// routing-variant slug, and at least 128k context — the largest agent prompt
// here (architecture, with the page inventory) runs to ~60k tokens.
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
    const raw = await fetchModels();
    const models = raw.map(normalise).filter(eligible);
    if (!models.length) throw new Error('no eligible open-weight models in the catalogue');
    memo = { at: Date.now(), models, scanned: raw.length };
    setSetting(CACHE, JSON.stringify(memo));
    setSetting('catalogue_error', '');
    return { ok: true, count: models.length, scanned: raw.length };
  } catch (e) {
    setSetting('catalogue_error', e.message);
    return { ok: false, error: e.message };
  }
}

// Used only until the first successful fetch (a machine with no network).
// Verified against the live catalogue on 2026-09-13.
const FALLBACK = [
  ['moonshotai/kimi-k3', 'Kimi K3', 1048576, 262144, [2.65, 13], 43.8, 60, 50, true],
  ['z-ai/glm-5.3', 'GLM 5.3', 1310720, 131072, [1.4, 4.4], 45, 62, 52, false],
  ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 1310720, 131072, [0.15, 0.6], 41.9, 55, 45, true],
  ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1048576, 262144, [0.15, 0.5], 39.5, 58, 42, true],
  ['qwen/qwen3.8-27b', 'Qwen3.8 27B', 1000000, 131072, [0.21, 1.3], 33.9, 52, 40, true],
  ['minimax/minimax-m3', 'MiniMax M3', 1048576, 262144, [0.3, 1.2], 29.6, 45, 35, true],
  ['xiaomi/mimo-v2.5', 'MiMo V2.5', 1050000, 131072, [0.14, 0.6], 22.3, 38, 25, true],
  ['thinkingmachines/inkling', 'Inkling', 1048576, 131072, [1, 4], 25.5, 40, 30, true]
].map(([id, name, context, maxOut, usd, intel, code, agentic, vision]) => ({ id, name, vendor: id.split('/')[0], openWeight: true,
  context, maxOut, usd, intel, code, agentic, reasoning: true, structured: true, temperature: true, vision, textOut: true }));

const models = () => { const c = readCache(); return c ? c.models : FALLBACK; };
const byId = id => models().find(m => m.id === id) || null;

function status() {
  const c = readCache();
  return { live: !!c, count: models().length, scanned: c ? c.scanned : 0, fetchedAt: c ? new Date(c.at).toISOString() : '',
    ageHours: c ? Math.round(ageHours() * 10) / 10 : null, error: getSetting('catalogue_error') || '', source: c ? 'OpenRouter live catalogue' : 'built-in fallback' };
}

/* ---- profiles ---------------------------------------------------------------
   What each kind of agent needs from a model:
     synthesis   — reads a whole site's evidence and designs a better structure
                   (architecture, click flow, section scoring). Raw intelligence
                   and context first.
     code        — reads and writes HTML/CSS/JS in the site's own style (code
                   optimisation, CSS, and the Builder). Coding index first.
     structured  — turns a large table of measurements into ranked, specific
                   fixes without losing rows (speed, vitals, images, video,
                   links, forms, fonts, header/footer, buttons). Intelligence,
                   output ceiling and price in balance.
     language    — proof-reading and grammar. Intelligence (nuance) first; it
                   runs on every word of the site, so price matters.
     vision      — reads the text baked into banners, images and video frames.
                   Must accept images; cheap, because it runs per image.       */
const PROFILES = {
  synthesis:  { intel: 1.0, code: 0.15, agentic: 0.45, context: 0.35, maxOut: 0.25, cheap: 0.25, effort: 'high' },
  code:       { intel: 0.55, code: 1.0, agentic: 0.35, context: 0.2, maxOut: 0.35, cheap: 0.25, effort: 'high' },
  structured: { intel: 0.8, code: 0.3, agentic: 0.3, context: 0.15, maxOut: 0.35, cheap: 0.45, effort: 'medium' },
  language:   { intel: 1.0, code: 0.0, agentic: 0.15, context: 0.15, maxOut: 0.3, cheap: 0.5, effort: 'medium' },
  vision:     { intel: 0.7, code: 0.0, agentic: 0.1, context: 0.0, maxOut: 0.1, cheap: 0.9, effort: 'low', needVision: true }
};
const RUN_IN = 45000, RUN_OUT = 9000;          // a typical agent call here
const runCost = m => (m.usd[0] * RUN_IN + m.usd[1] * RUN_OUT) / 1e6;

function ranked(profile, list = models()) {
  const w = PROFILES[profile] || PROFILES.structured;
  const pool = list.filter(m => (w.needVision ? m.vision : true));
  if (!pool.length) return [];
  // Normalise across THIS roster, not against fixed numbers — the benchmark
  // scales drift as Artificial Analysis re-bases its indices.
  const span = k => { const v = pool.map(m => m[k]).filter(x => x != null); return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1]; };
  const S = { intel: span('intel'), code: span('code'), agentic: span('agentic') };
  const costs = pool.map(runCost), lo = Math.min(...costs), hi = Math.max(...costs);
  const n = (v, [a, b]) => (v == null || b <= a) ? 0.35 : Math.max(0, Math.min(1, (v - a) / (b - a)));   // unmeasured = below-median, not zero
  return pool.map(m => {
    const s = w.intel * n(m.intel, S.intel) + w.code * n(m.code, S.code) + w.agentic * n(m.agentic, S.agentic) +
      w.context * Math.min(1, m.context / 1000000) + w.maxOut * Math.min(1, (m.maxOut || 16384) / 128000) +
      w.cheap * (hi > lo ? 1 - (Math.log(runCost(m)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : 1) +
      (m.reasoning ? 0.1 : 0);
    return { ...m, score: Math.round(s * 1000) / 1000, runUsd: Math.round(runCost(m) * 1000) / 1000 };
  }).sort((a, b) => b.score - a.score);
}

/* The eight for one profile: best first, at most two per lab, so the shortlist
   is genuinely eight different options and not one vendor's model family. */
function top8(profile) {
  const out = [], per = {};
  for (const m of ranked(profile)) {
    if ((per[m.vendor] || 0) >= 2) continue;
    per[m.vendor] = (per[m.vendor] || 0) + 1;
    out.push(m);
    if (out.length === 8) break;
  }
  return out;
}

module.exports = { refresh, models, byId, status, ranked, top8, PROFILES, runCost };
