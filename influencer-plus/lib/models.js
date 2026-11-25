// Which model runs which agent.
//
// No model id is hard-coded as a default. The OpenRouter roster is read live from
// its public /api/v1/models (no key needed), filtered to open-weight (has a
// hugging_face_id), reasoning-capable, ≥200k-context, priced models, and each
// agent's default is SCORED from its profile using the published Artificial
// Analysis indices + context + output ceiling + price. Load is spread across
// vendors inside a quality floor so one lab's bad hour cannot stop a run.
//
// The report designer and the report-request planner are the exception the
// brief asks for: they run on Anthropic Sonnet (direct API, or anthropic/*
// through OpenRouter if only that key exists).
const { request } = require('./http');
const { getSetting, setSetting } = require('../db');
const keys = require('./keys');

const VARIANT = /:(free|batch|extended|nitro|floor|online|thinking)$/;
let memo = null;

function normalise(m) {
  const sp = new Set(m.supported_parameters || []);
  const aa = ((m.benchmarks || {}).artificial_analysis) || {};
  const tp = m.top_provider || {};
  return {
    id: m.id, name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''), vendor: String(m.id).split('/')[0],
    openWeight: !!m.hugging_face_id, context: m.context_length || tp.context_length || 0, maxOut: tp.max_completion_tokens || 0,
    usd: [Number(m.pricing?.prompt || 0) * 1e6, Number(m.pricing?.completion || 0) * 1e6],
    intel: aa.intelligence_index || null, code: aa.coding_index || null, agentic: aa.agentic_index || null,
    reasoning: sp.has('reasoning') || sp.has('reasoning_effort'), json: sp.has('response_format') || sp.has('structured_outputs'),
    temperature: sp.has('temperature')
  };
}

const FALLBACK = [
  { id: 'z-ai/glm-5.3', name: 'GLM 5.3', vendor: 'z-ai', openWeight: true, context: 1048576, maxOut: 131072, usd: [0.08, 1.4], intel: 44.8, code: 60, agentic: 50, reasoning: true, json: true, temperature: true },
  { id: 'moonshotai/kimi-k3', name: 'Kimi K3', vendor: 'moonshotai', openWeight: true, context: 1048576, maxOut: 262144, usd: [0.24, 11.9], intel: 43.6, code: 62, agentic: 48, reasoning: true, json: true, temperature: true },
  { id: 'xiaomi/mimo-v2.6-pro', name: 'MiMo-V2.6-Pro', vendor: 'xiaomi', openWeight: true, context: 1050000, maxOut: 131072, usd: [0.44, 0.87], intel: 46.3, code: 58, agentic: 45, reasoning: true, json: true, temperature: true },
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', vendor: 'deepseek', openWeight: true, context: 1048576, maxOut: 393216, usd: [0.3, 1.2], intel: 39.5, code: 56, agentic: 40, reasoning: true, json: true, temperature: true },
  { id: 'qwen/qwen3.8-2.4t-a95b', name: 'Qwen3.8 2.4T', vendor: 'qwen', openWeight: true, context: 1048576, maxOut: 262144, usd: [2, 6], intel: 39.9, code: 57, agentic: 44, reasoning: true, json: true, temperature: true },
  { id: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', vendor: 'minimax', openWeight: true, context: 1048576, maxOut: 262144, usd: [0.15, 0.6], intel: 42.7, code: 55, agentic: 40, reasoning: true, json: true, temperature: true }
];

async function refresh(force = false) {
  const cachedRaw = getSetting('openrouter_catalogue');
  if (!force && cachedRaw) {
    try { const c = JSON.parse(cachedRaw); if (Date.now() - c.at < 12 * 3600e3 && c.models.length) { memo = c; return { ok: true, cached: true, count: c.models.length }; } } catch { /* refetch */ }
  }
  try {
    const r = await request('https://openrouter.ai/api/v1/models', { timeoutMs: 25000, retries: 1 });
    const all = ((r.json || {}).data || []).map(normalise);
    const open = all.filter(m => m.openWeight && m.reasoning && m.context >= 200000 && m.usd[0] > 0 && m.usd[1] > 0 && !VARIANT.test(m.id));
    const anth = all.filter(m => /^anthropic\/claude-/.test(m.id) && !VARIANT.test(m.id));
    if (!open.length) throw new Error('no eligible open-weight models');
    memo = { at: Date.now(), models: open, anthropic: anth, scanned: all.length };
    setSetting('openrouter_catalogue', JSON.stringify(memo));
    return { ok: true, count: open.length, scanned: all.length };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
function roster() {
  if (!memo) { try { memo = JSON.parse(getSetting('openrouter_catalogue') || 'null'); } catch { memo = null; } }
  return (memo && memo.models && memo.models.length) ? memo.models : FALLBACK;
}
const byId = id => roster().find(m => m.id === id) || null;

// ---- profiles --------------------------------------------------------------
const PROFILES = {
  synthesis: { intel: 1.0, code: 0.1, agentic: 0.4, context: 0.4, cheap: 0.25 },   // optimiser
  structured: { intel: 0.7, code: 0.3, agentic: 0.25, context: 0.2, cheap: 0.5 },  // discovery planning
  code: { intel: 0.55, code: 1.0, agentic: 0.3, context: 0.2, cheap: 0.35 },        // (unused here)
  research: { intel: 0.8, code: 0.1, agentic: 0.7, context: 0.3, cheap: 0.35 },     // (unused here)
  intake: { intel: 0.4, code: 0.1, agentic: 0.3, context: 0.0, cheap: 1.0 },         // file reading
  scan: { intel: 0.75, code: 0.05, agentic: 0.2, context: 0.3, cheap: 0.7 }          // bulk content scanning: accurate, cheap, fast
};
const norm = (v, lo, hi) => (!v || hi <= lo) ? 0 : Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
const runCost = m => (m.usd[0] * 60000 + m.usd[1] * 12000) / 1e6;

function ranked(profile) {
  const w = PROFILES[profile] || PROFILES.structured;
  // Experimental / preview / vision-tuned variants are not used for text agents.
  const ms = roster().filter(m => !/-exp\b|-exp-|preview|vision/i.test(m.id));
  const span = k => { const v = ms.map(m => m[k]).filter(Boolean); return [Math.min(...v, 0), Math.max(...v, 1)]; };
  const [li, hi] = span('intel'), [lc, hc] = span('code'), [la, ha] = span('agentic');
  const costs = ms.map(runCost), lo = Math.min(...costs), hiC = Math.max(...costs);
  return ms.map(m => ({
    model: m, runUsd: runCost(m),
    score: w.intel * norm(m.intel, li * 0.6, hi) + w.code * norm(m.code, lc * 0.6, hc) + w.agentic * norm(m.agentic, la * 0.6, ha)
      + w.context * norm(m.context, 200000, 1100000) + w.cheap * (1 - norm(runCost(m), lo, hiC))
  })).sort((a, b) => b.score - a.score);
}

// ---- the agents this app runs, with their profile ----------------------------
const AGENTS = {
  context: { label: 'Campaign brief & file reader', profile: 'intake' },
  planner: { label: 'Discovery planner (hashtags, keywords, languages per platform)', profile: 'structured' },
  locator: { label: 'Location reader (where each creator is based)', profile: 'scan' },
  scan_instagram: { label: 'Instagram content analyst', profile: 'scan' },
  scan_youtube: { label: 'YouTube content analyst', profile: 'scan' },
  scan_tiktok: { label: 'TikTok content analyst', profile: 'scan' },
  scan_facebook: { label: 'Facebook content analyst', profile: 'scan' },
  optimiser: { label: 'Objective optimiser (mix for SOV, reach, engagement)', profile: 'synthesis', best: true },
  designer: { label: 'Report designer (Anthropic Sonnet)', profile: 'design', anthropic: true },
  reporter: { label: 'Report-request planner (Anthropic Sonnet)', profile: 'design', anthropic: true },
  importer: { label: 'Influencer-database importer (Anthropic Sonnet)', profile: 'design', anthropic: true }
};

// Load-balanced assignment: rank on merit, keep models within 85% of the best,
// and penalise reuse of a model/vendor so the run spreads across labs.
function assignment() {
  const usage = {}, vendor = {};
  const out = {};
  for (const [key, a] of Object.entries(AGENTS)) {
    const override = getSetting(`model_${key}`);
    if (a.anthropic) { out[key] = designerModel(override); continue; }
    if (override && byId(override)) { out[key] = { provider: 'openrouter', id: override, name: byId(override).name, source: 'your choice' }; usage[override] = (usage[override] || 0) + 1; continue; }
    const r = ranked(a.profile);
    // The strategist decides the whole portfolio: always the top-merit model,
    // never load-balanced onto a weaker one.
    if (a.best) { const top = r[0]; out[key] = { provider: 'openrouter', id: top.model.id, name: top.model.name, source: `top ${a.profile} score (not load-balanced)`, runUsd: Math.round(top.runUsd * 1000) / 1000 }; continue; }
    const best = r[0].score;
    const pick = r.filter(x => x.score >= best * 0.85)
      .map(x => ({ ...x, adj: x.score - 0.25 * (usage[x.model.id] || 0) - 0.1 * (vendor[x.model.vendor] || 0) }))
      .sort((p, q) => q.adj - p.adj)[0];
    usage[pick.model.id] = (usage[pick.model.id] || 0) + 1;
    vendor[pick.model.vendor] = (vendor[pick.model.vendor] || 0) + 1;
    out[key] = { provider: 'openrouter', id: pick.model.id, name: pick.model.name, source: `best ${a.profile} score`, runUsd: Math.round(pick.runUsd * 1000) / 1000 };
  }
  return out;
}

function anthropicSonnet() {
  const listed = (memo && memo.anthropic) || [];
  const sonnets = listed.map(m => m.id).filter(id => /sonnet/.test(id)).sort().reverse();
  return { direct: 'claude-sonnet-5-5', openrouter: sonnets[0] || 'anthropic/claude-sonnet-5.5' };
}
function designerModel(override) {
  const s = anthropicSonnet();
  if (keys.has('anthropic_key')) return { provider: 'anthropic', id: override && /^claude-/.test(override) ? override : s.direct, name: override === 'claude-opus-5-5' ? 'Claude Opus 5.5' : 'Claude Sonnet 5.5', source: 'Anthropic API' };
  if (keys.has('openrouter_key')) return { provider: 'openrouter', id: s.openrouter, name: 'Claude Sonnet 5.5 (via OpenRouter)', source: 'no Anthropic key — OpenRouter route' };
  return { provider: 'none', id: '', name: 'built-in design system', source: 'no model key' };
}

function options(agentKey) {
  if (AGENTS[agentKey] && AGENTS[agentKey].anthropic) return [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }];
  return ranked(AGENTS[agentKey] ? AGENTS[agentKey].profile : 'structured').slice(0, 10)
    .map(r => ({ id: r.model.id, name: r.model.name, score: Math.round(r.score * 100) / 100, usd: r.model.usd.map(x => Math.round(x * 100) / 100) }));
}
const priceOf = id => { const m = byId(id); return m ? m.usd : (/sonnet/.test(id) ? [3, 15] : /opus/.test(id) ? [5, 25] : [1, 4]); };

module.exports = { refresh, roster, byId, AGENTS, assignment, options, priceOf, ranked, anthropicSonnet };
