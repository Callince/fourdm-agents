// The live OpenRouter model catalogue.
//
// WHY THIS EXISTS. Every other app in this family carries a hand-written list of
// five or six model ids. That list is wrong the day it is written and gets worse:
// a model is retired, a better one ships at a fifth of the price, a slug changes,
// and the app keeps confidently pointing at yesterday's roster. The instruction
// here is to use every open-source model available through OpenRouter, and the
// only honest way to do that is to ask OpenRouter what it has.
//
// So this module reads https://openrouter.ai/api/v1/models — a PUBLIC endpoint,
// no key required, which matters because it means the model picker works before
// anybody has pasted a credential — and turns it into the roster the whole app
// selects from.
//
// WHAT COUNTS AS OPEN SOURCE. OpenRouter has no licence field, but it does carry
// `hugging_face_id`, and a model with published weights on Hugging Face is
// exactly what "open source" means in this context. That is the filter: it is a
// property of the model rather than a guess from its vendor prefix, so a new
// open-weight lab is included automatically and a closed model from an otherwise
// open vendor is correctly excluded.
//
// HOW MODELS ARE RANKED. OpenRouter publishes Artificial Analysis benchmark
// indices (intelligence, coding, agentic) on most models. Those are third-party
// measurements, not marketing, and they are what the per-agent assignment scores
// against — alongside context window, output ceiling and price, which decide
// whether a model can physically do a given agent's job at all.
const https = require('https');
const { getSetting, setSetting } = require('../db');

const CACHE_SETTING = 'openrouter_catalogue';
const TTL_HOURS = 12;

// Variants that exist as separate slugs but are not what an interactive agent
// wants: `:free` is rate-limited and queued behind paying traffic, `:batch` is
// an asynchronous queue that can take hours, `:extended`/`:nitro`/`:floor` are
// routing variants of a model already in the list.
const VARIANT = /:(free|batch|extended|nitro|floor|online|thinking)$/;

// ---- fetch -------------------------------------------------------------------
function fetchModels(timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'openrouter.ai', path: '/api/v1/models', method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'seo-audit-team/1.0' }
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`OpenRouter catalogue: HTTP ${res.statusCode}`));
        try {
          const j = JSON.parse(body);
          if (!j || !Array.isArray(j.data)) return reject(new Error('OpenRouter catalogue: unexpected response shape'));
          resolve(j.data);
        } catch (e) { reject(new Error(`OpenRouter catalogue: ${e.message}`)); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error('OpenRouter catalogue: timed out')); });
    req.on('error', e => reject(new Error(`OpenRouter catalogue: ${e.message}`)));
    req.end();
  });
}

// ---- normalise ---------------------------------------------------------------
const usdPerM = v => Math.round((Number(v) || 0) * 1e6 * 1000) / 1000;

function normalise(m) {
  const sp = new Set(m.supported_parameters || []);
  const tp = m.top_provider || {};
  const aa = ((m.benchmarks || {}).artificial_analysis) || {};
  const arch = m.architecture || {};
  return {
    id: m.id,
    name: (m.name || m.id).replace(/^[^:]+:\s*/, ''),   // "Z.ai: GLM 5.3" → "GLM 5.3"
    vendor: String(m.id).split('/')[0],
    openWeight: !!m.hugging_face_id,
    context: m.context_length || tp.context_length || 0,
    maxOut: tp.max_completion_tokens || 0,
    usd: [usdPerM(m.pricing && m.pricing.prompt), usdPerM(m.pricing && m.pricing.completion)],
    // Third-party capability measurements where OpenRouter publishes them.
    intel: aa.intelligence_index || null,
    code: aa.coding_index || null,
    agentic: aa.agentic_index || null,
    reasoning: sp.has('reasoning') || sp.has('reasoning_effort'),
    structured: sp.has('structured_outputs') || sp.has('response_format'),
    tools: sp.has('tools'),
    temperature: sp.has('temperature'),
    textOnly: (arch.output_modalities || ['text']).includes('text')
  };
}

/* The roster: open-weight, reasoning-capable, text-producing, priced, and big
   enough to hold this network's context.

   The context floor is not arbitrary. The framework injects up to ~170k chars of
   prior agent output, ~70k of scraped assets and ~120k of attached files before
   an agent writes a word — roughly 90k tokens of input on a late-chain agent. A
   128k model cannot do the work and would silently truncate its own evidence, so
   it does not belong in the picker at all. */
const MIN_CONTEXT = 200000;

const eligible = m =>
  m.openWeight && m.reasoning && m.textOnly &&
  m.context >= MIN_CONTEXT &&
  m.usd[0] > 0 && m.usd[1] > 0 &&      // a $0 price means a free/queued variant
  !VARIANT.test(m.id);

// ---- cache -------------------------------------------------------------------
let memo = null;          // { at, models: [...] }

function readCache() {
  if (memo) return memo;
  try {
    const raw = getSetting(CACHE_SETTING);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j || !Array.isArray(j.models) || !j.models.length) return null;
    memo = j;
    return j;
  } catch { return null; }
}
const cacheAgeHours = () => {
  const c = readCache();
  return c ? (Date.now() - c.at) / 3600000 : Infinity;
};
const isStale = () => cacheAgeHours() > TTL_HOURS;

/* Refresh the catalogue from OpenRouter.

   Best-effort by design: a failure leaves the previous cache (or the built-in
   fallback) in place and is reported rather than thrown. A network blip must
   never stop the app choosing a model. */
async function refresh({ force = false } = {}) {
  if (!force && !isStale() && readCache()) {
    return { ok: true, cached: true, count: readCache().models.length, ageHours: Math.round(cacheAgeHours() * 10) / 10 };
  }
  try {
    const raw = await fetchModels();
    const models = raw.map(normalise).filter(eligible);
    if (!models.length) throw new Error('no eligible open-weight models in the response');
    memo = { at: Date.now(), models, scanned: raw.length };
    setSetting(CACHE_SETTING, JSON.stringify(memo));
    setSetting('openrouter_catalogue_error', '');
    return { ok: true, cached: false, count: models.length, scanned: raw.length };
  } catch (e) {
    setSetting('openrouter_catalogue_error', e.message);
    const c = readCache();
    return { ok: false, error: e.message, count: c ? c.models.length : 0, usingFallback: !c };
  }
}

/* The built-in fallback.

   Used only until the first successful fetch — on a machine with no network, or
   during the seconds between boot and the background refresh completing. Every
   entry was verified against the live catalogue when this file was written; the
   live list supersedes it the moment it arrives. */
const FALLBACK = [
  { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', vendor: 'z-ai', openWeight: true, context: 1310720, maxOut: 131072, usd: [0.07, 0.25], intel: 57.5, code: 71.5, agentic: 58.2, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash 0731', vendor: 'deepseek', openWeight: true, context: 1310720, maxOut: 943718, usd: [0.07, 0.18], intel: 51.8, code: 69.1, agentic: 48.4, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'z-ai/glm-5.3', name: 'GLM 5.3', vendor: 'z-ai', openWeight: true, context: 1310720, maxOut: 131072, usd: [1.40, 4.40], intel: 59.5, code: 74.8, agentic: 59.1, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'deepseek/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro 0813', vendor: 'deepseek', openWeight: true, context: 1048576, maxOut: 384000, usd: [1.12, 3.35], intel: 53.2, code: 68.8, agentic: 49.6, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'qwen/qwen3.8-2.4t-a95b', name: 'Qwen3.8 2.4T A95B', vendor: 'qwen', openWeight: true, context: 1048576, maxOut: 262144, usd: [2.00, 6.00], intel: 57.7, code: 71.9, agentic: 57.1, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', vendor: 'qwen', openWeight: true, context: 1000000, maxOut: 131072, usd: [0.42, 2.55], intel: 52.0, code: 68.1, agentic: 50.9, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'moonshotai/kimi-k3', name: 'Kimi K3', vendor: 'moonshotai', openWeight: true, context: 1048576, maxOut: 943718, usd: [3.00, 15.00], intel: 59.7, code: 76.2, agentic: 54.3, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'z-ai/glm-5.2', name: 'GLM 5.2', vendor: 'z-ai', openWeight: true, context: 1048576, maxOut: 262144, usd: [1.19, 3.74], intel: 52.6, code: 68.8, agentic: 45.7, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'minimax/minimax-m3', name: 'MiniMax M3', vendor: 'minimax', openWeight: true, context: 1048576, maxOut: 512000, usd: [0.30, 1.20], intel: 45.4, code: 58.6, agentic: 36.1, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'xiaomi/mimo-v2.5-pro', name: 'MiMo-V2.5-Pro', vendor: 'xiaomi', openWeight: true, context: 1050000, maxOut: 131072, usd: [0.43, 0.87], intel: 42.9, code: 60.2, agentic: 29.5, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'moonshotai/kimi-k2.6', name: 'Kimi K2.6', vendor: 'moonshotai', openWeight: true, context: 262144, maxOut: 235929, usd: [0.95, 4.00], intel: 45.1, code: 61.8, agentic: 31.2, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'Nemotron 3 Ultra', vendor: 'nvidia', openWeight: true, context: 262144, maxOut: 16384, usd: [0.50, 2.20], intel: 38.3, code: 49.3, agentic: 27.5, reasoning: true, structured: true, tools: true, temperature: true, textOnly: true }
];

// The roster, synchronously. Live catalogue if we have one, fallback otherwise.
function openModels() {
  const c = readCache();
  return (c && c.models.length) ? c.models : FALLBACK;
}
const byId = id => openModels().find(m => m.id === id) || null;

// What the UI shows about where the roster came from.
function status() {
  const c = readCache();
  return {
    live: !!c,
    count: openModels().length,
    scanned: c ? (c.scanned || 0) : 0,
    fetchedAt: c ? new Date(c.at).toISOString() : '',
    ageHours: c ? Math.round(cacheAgeHours() * 10) / 10 : null,
    stale: isStale(),
    error: getSetting('openrouter_catalogue_error') || '',
    source: c ? 'OpenRouter live catalogue' : 'built-in fallback list'
  };
}

/* ============================================================================
   PER-AGENT ASSIGNMENT

   Different agents in this network do genuinely different jobs, and the model
   that is best at one is not best at another:

     synthesis  — reads every prior agent in full and reconciles it. Needs the
                  largest context and the highest raw intelligence; price is the
                  least important term, because being wrong here poisons the
                  whole document.
     structured — emits 40-row tables, repeatedly, without losing the schema.
                  Output ceiling and structured-output support dominate.
     code       — writes ready-to-paste JSON-LD, CSS, .htaccess, redirect rules.
                  The coding index is the discriminator.
     research   — long open-web reads and current-events grounding, weighted to
                  agentic/tool ability since every call runs with web search on.
     intake     — a short, precise validation pass. Wants speed and cheapness,
                  not a 30-minute generation.
     adversarial— checks other models' work. Its ONLY hard requirement is that it
                  is a different mind from the one that wrote the thing.

   Each profile is a weight vector over the normalised signals. Nothing here is
   hand-picked by id, so a better model appearing on OpenRouter next month is
   selected automatically the next time the catalogue refreshes.            */
const PROFILES = {
  synthesis:   { intel: 1.00, code: 0.10, agentic: 0.35, context: 0.55, maxOut: 0.30, cheap: 0.25, minContext: 500000 },
  structured:  { intel: 0.70, code: 0.30, agentic: 0.25, context: 0.30, maxOut: 0.50, cheap: 0.45, minContext: 250000 },
  code:        { intel: 0.55, code: 1.00, agentic: 0.30, context: 0.25, maxOut: 0.45, cheap: 0.35, minContext: 250000 },
  research:    { intel: 0.80, code: 0.10, agentic: 0.70, context: 0.40, maxOut: 0.25, cheap: 0.35, minContext: 250000 },
  intake:      { intel: 0.45, code: 0.10, agentic: 0.30, context: 0.05, maxOut: 0.05, cheap: 1.00, minContext: 200000 },
  adversarial: { intel: 0.85, code: 0.15, agentic: 0.40, context: 0.45, maxOut: 0.25, cheap: 0.40, minContext: 250000 }
};

// Normalise a raw signal to 0–1 across the roster, so the weights mean something.
const norm = (v, lo, hi) => (!v || hi <= lo) ? 0 : Math.max(0, Math.min(1, (v - lo) / (hi - lo)));

/* Price per run of THIS app, measured from the sibling networks: ~120k tokens in
   (brief + every prior agent's output + period figures + scraped assets) and
   ~30k out (a table-dense audit document). */
const RUN_IN = 120000, RUN_OUT = 30000;
const runCost = m => (m.usd[0] * RUN_IN + m.usd[1] * RUN_OUT) / 1e6;

function scoreFor(profile, models) {
  const w = PROFILES[profile] || PROFILES.synthesis;
  const pool = models.filter(m => m.context >= (w.minContext || 0));
  const use = pool.length ? pool : models;
  const costs = use.map(runCost);
  const loCost = Math.min(...costs), hiCost = Math.max(...costs);
  return use.map(m => {
    const s =
      w.intel   * norm(m.intel, 25, 62) +
      w.code    * norm(m.code, 35, 80) +
      w.agentic * norm(m.agentic, 15, 62) +
      w.context * norm(m.context, 200000, 1310720) +
      // Output ceiling is a THRESHOLD, not a scale. An agent here emits a
      // 30k-token document; anything past ~200k of headroom is unusable extra,
      // and scoring it linearly to 943k made "can emit an enormous answer" the
      // dominant term and collapsed the structured profile onto two models.
      w.maxOut  * norm(m.maxOut, 16384, 200000) +
      // Cheapness is a positive term, not a penalty: two models of comparable
      // measured ability should not cost 20x the same audit.
      w.cheap   * (1 - norm(runCost(m), loCost, hiCost));
    return { model: m, score: Math.round(s * 1000) / 1000, runUsd: Math.round(runCost(m) * 100) / 100 };
  }).sort((a, b) => b.score - a.score);
}

/* The best model for a profile, load-balanced across the roster.

   `usage` is how "use all the available models" is honoured in practice rather
   than as a slogan. Scored purely on merit, one vendor's current flagship wins
   almost every profile and the network runs nineteen agents on one model — a
   concentration risk (one provider's bad hour stops the whole audit) and a waste
   of a roster of dozens.

   An earlier version used hard avoid-lists, which was worse: it spread cleanly
   until the roster ran out, then every remaining agent collapsed onto the single
   top model, so the tail of the network was LESS diverse than the head.

   So reuse is PENALISED, not forbidden. Each agent already carrying a model
   subtracts a little from that model's score, and each agent carrying a vendor
   subtracts a little from every model of that vendor's. The penalties are small
   relative to the spread of merit scores, so a genuinely better model still wins
   where the gap is real — and where several models are close, the work spreads.
   With a large roster that produces near-total coverage; with a small one it
   degrades gracefully to an even round-robin among the best few. */
/* A QUALITY FLOOR, then balance within it.

   Spreading the work is only a virtue among models that can actually do it.
   Penalise reuse hard enough to spread nineteen agents across a 56-model roster
   and, without a floor, the tail of the network ends up on models that scored
   half what the leaders did — which trades a real quality loss for a diversity
   metric nobody asked for.

   So: rank on merit, keep everything within 18% of the best model for this
   profile, and balance ONLY inside that qualified set. Nothing outside it is
   ever selected automatically, however much the leaders are already carrying.
   (It stays selectable by hand — the dropdown offers the whole roster.) */
const QUALITY_FLOOR = 0.82;

const MODEL_REUSE_PENALTY = 0.32;   // per agent already on this exact model
const VENDOR_REUSE_PENALTY = 0.14;  // per agent already on this vendor

function bestFor(profile, { usage = {}, vendorUsage = {}, requireDifferentVendorFrom = [], models = openModels() } = {}) {
  const ranked = scoreFor(profile, models);
  if (!ranked.length) return null;

  // A hard constraint, used only for the adversarial pass: a critic that shares
  // a vendor with the agent it is checking is not an independent opinion.
  const banned = new Set(requireDifferentVendorFrom);
  const allowed = banned.size ? ranked.filter(r => !banned.has(r.model.vendor)) : ranked;
  const pool = allowed.length ? allowed : ranked;   // never return nothing

  const best = pool[0].score;
  const qualified = pool.filter(r => r.score >= best * QUALITY_FLOOR);

  const adjusted = qualified.map(r => ({
    ...r,
    adjusted: r.score
      - MODEL_REUSE_PENALTY * (usage[r.model.id] || 0)
      - VENDOR_REUSE_PENALTY * (vendorUsage[r.model.vendor] || 0)
  })).sort((a, b) => b.adjusted - a.adjusted);

  return adjusted[0];
}

module.exports = {
  refresh, openModels, byId, status, isStale, cacheAgeHours,
  scoreFor, bestFor, runCost, PROFILES, FALLBACK, MIN_CONTEXT
};
