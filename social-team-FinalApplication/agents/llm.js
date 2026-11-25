// Social Team Open — multi-provider model client + Project Brain loader.
//
// This is the one file that actually implements the migration recommendation
// from "Social Team — Agent Analysis & Open-Source LLM Feasibility Assessment"
// (6 Aug 2026): keep Claude on the agents where judgment/voice are the product
// (brand research, strategy, big ideas, small ideas), and route the agents where
// correctness/structure matter more (objective, brand/competitor audit, algorithm
// understanding) to open-weight models via OpenRouter.
//
// Public interface is intentionally identical in shape to Social Team's
// agents/claude.js (ask/complete/deep/parseJSON/getBrain/…) so agents/framework.js
// and the individual agent modules (brandResearch.js, objective.js, …) port over
// with almost no changes — only two call sites in framework.js needed to become
// provider-aware (see hasKey(agentKey) below).
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { getSetting } = require('../db');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');

// ---- credentials --------------------------------------------------------------
function anthropicKey() { return getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY || ''; }
function openrouterKey() { return getSetting('openrouter_key') || process.env.OPENROUTER_API_KEY || ''; }

let lastError = null;
const getLastError = () => lastError;

// ---- model aliases --------------------------------------------------------------
// Friendly short names for Settings overrides. Anthropic aliases mirror Social
// Team's original list; OpenRouter aliases cover the two models this build
// defaults to (both slugs verified live on openrouter.ai as of Aug 2026).
const MODEL_ALIASES = {
  'opus': 'claude-opus-5', 'opus 5': 'claude-opus-5', 'claude opus 5': 'claude-opus-5', 'claude-opus-5': 'claude-opus-5',
  'sonnet': 'claude-sonnet-5', 'sonnet 5': 'claude-sonnet-5', 'claude sonnet 5': 'claude-sonnet-5',
  'haiku': 'claude-haiku-4-5-20251001', 'haiku 4.5': 'claude-haiku-4-5-20251001',
  'fable': 'claude-fable-5', 'fable 5': 'claude-fable-5', 'claude fable 5': 'claude-fable-5',
  'glm': 'z-ai/glm-5.2', 'glm 5.2': 'z-ai/glm-5.2', 'glm-5.2': 'z-ai/glm-5.2', 'z-ai/glm-5.2': 'z-ai/glm-5.2',
  'kimi': 'moonshotai/kimi-k3', 'kimi k3': 'moonshotai/kimi-k3', 'kimi-k3': 'moonshotai/kimi-k3', 'moonshotai/kimi-k3': 'moonshotai/kimi-k3',
  // Added for the per-agent model picker (see MODEL_CATALOG below) — friendly
  // names resolve to the verified-live OpenRouter slugs.
  'deepseek v4 pro': 'deepseek/deepseek-v4-pro', 'deepseek-v4-pro': 'deepseek/deepseek-v4-pro',
  'kimi k2 thinking': 'moonshotai/kimi-k2-thinking', 'kimi-k2-thinking': 'moonshotai/kimi-k2-thinking',
  'deepseek v3.1 terminus': 'deepseek/deepseek-v3.1-terminus', 'deepseek-v3.1-terminus': 'deepseek/deepseek-v3.1-terminus',
  'minimax m3': 'minimax/minimax-m3', 'minimax-m3': 'minimax/minimax-m3',
  'qwen3 max thinking': 'qwen/qwen3-max-thinking', 'qwen3-max-thinking': 'qwen/qwen3-max-thinking',
  'qwen3 max': 'qwen/qwen3-max', 'qwen3-max': 'qwen/qwen3-max'
};
function canon(name) {
  const m = String(name || '').trim();
  return MODEL_ALIASES[m.toLowerCase()] || m;
}

// ---- per-agent provider + model assignments ------------------------------------
// This table IS the wired recommendation. "form" never makes a model call (Agent 1
// is pure brief persistence in server.js) — the entry exists only for display.
// FULLY OPEN-SOURCE (OpenRouter) — best open-weight model per job, tuned for
// cost + latency across a full 9-agent run: GLM-5.2 for the fast/cheap structured
// & diagnostic work (5 agents), DeepSeek V4 Pro for the two heaviest reasoning/
// synthesis agents, Kimi K3 for the two creative agents (long-form human voice).
const AGENT_MODELS = {
  form:           { provider: 'openrouter', model: 'z-ai/glm-5.2' },            // Agent 1 — no live call (nominal)
  brand_research: { provider: 'openrouter', model: 'deepseek/deepseek-v4-pro' },// Agent 2 — deep synthesis + live research
  objective:      { provider: 'openrouter', model: 'z-ai/glm-5.2' },            // Agent 3 — structured, correctness-led
  audit_brand:    { provider: 'openrouter', model: 'z-ai/glm-5.2' },            // Agent 4 — diagnostic scorecards + web
  audit_comp:     { provider: 'openrouter', model: 'z-ai/glm-5.2' },            // Agent 5 — diagnostic scorecards + web
  algorithm:      { provider: 'openrouter', model: 'z-ai/glm-5.2' },            // Agent 6 — structured SOPs + web
  strategy:       { provider: 'openrouter', model: 'deepseek/deepseek-v4-pro' },// Agent 7 — synthesise everything (heaviest)
  big_ideas:      { provider: 'openrouter', model: 'moonshotai/kimi-k3' },      // Agent 8 — creative director, human voice
  small_ideas:    { provider: 'openrouter', model: 'moonshotai/kimi-k3' },      // Agent 9 — creative execution, human voice
  verify:         { provider: 'openrouter', model: 'qwen/qwen3-max' }           // Agent 10 — independent fact/source audit (aggressive abstention)
};
// Per-agent reasoning effort — cost/latency lever. Structured/diagnostic agents
// run at 'medium' (fast, cheap, still reliable JSON); the reasoning + creative
// agents run at 'high' where depth and voice are the product.
const AGENT_EFFORT = {
  form: 'medium', objective: 'medium', audit_brand: 'medium', audit_comp: 'medium', algorithm: 'medium',
  brand_research: 'high', strategy: 'high', big_ideas: 'high', small_ideas: 'high',
  verify: 'high'  // the quality gate — reason hard about whether each claim actually holds
};
const effortFor = k => AGENT_EFFORT[k] || 'high';
// Agents that get a live web-search tool on their deep() call — identical set to
// Social Team's WEB_AGENTS. Which mechanism fires (Anthropic's native web_search
// vs. OpenRouter's web plugin) is decided by the agent's provider, not by this list.
const WEB_AGENTS = new Set(['brand_research', 'audit_brand', 'audit_comp', 'algorithm', 'strategy', 'verify']);

// ---- per-agent model picker: 1 Anthropic + 4 open-weight alternatives -----------
// Two tiers, matching the two kinds of work in the pipeline (assessment doc §2):
// judgment/synthesis/creative agents vs. structured/diagnostic/correctness agents.
// Every slug below was checked live against openrouter.ai/models before shipping
// (Aug 2026) — no guessed slugs. Qwen3 Max has no extended-reasoning mode by
// design (noted in its `note`); everything else supports OpenRouter's unified
// `reasoning` param. OpenRouter's web-search plugin works on any of them
// regardless of native tool support, so live search stays available whichever
// one is picked for a WEB_AGENTS-listed agent.
const MODEL_CATALOG = {
  // Brand Research, Strategy, Big Ideas, Small Ideas — long-form judgment & voice.
  tierA: [
    { provider: 'anthropic', model: 'claude-opus-5', label: 'Claude Opus 5', note: 'Anthropic — default, strongest on judgment & brand voice' },
    { provider: 'openrouter', model: 'deepseek/deepseek-v4-pro', label: 'DeepSeek V4 Pro', note: 'Open-weight — near-frontier reasoning depth, built for full-corpus synthesis' },
    { provider: 'openrouter', model: 'moonshotai/kimi-k3', label: 'Kimi K3', note: 'Open-weight — 2.8T MoE, strong long-horizon knowledge work & long-form writing' },
    { provider: 'openrouter', model: 'minimax/minimax-m3', label: 'MiniMax M3', note: 'Open-weight — 1M context, built for sustained multi-turn strategic documents' },
    { provider: 'openrouter', model: 'qwen/qwen3-max-thinking', label: 'Qwen3 Max Thinking', note: 'Open-weight — Qwen\'s dedicated deep-reasoning flagship' },
    { provider: 'openrouter', model: 'qwen/qwen3-235b-a22b', label: 'Qwen3-235B-A22B', note: 'Open-weight — hybrid thinking, deep analytical rigour at a low price' },
    { provider: 'openrouter', model: 'meta-llama/llama-4-maverick', label: 'Llama 4 Maverick', note: 'Open-weight — broad world knowledge, huge context, very cheap per token' }
  ],
  // Setting the Objective, both Audits, Algorithm Understanding — structure & correctness.
  tierB: [
    { provider: 'anthropic', model: 'claude-sonnet-5', label: 'Claude Sonnet 5', note: 'Anthropic — fast, reliable structured output' },
    { provider: 'openrouter', model: 'z-ai/glm-5.2', label: 'GLM-5.2', note: 'Open-weight — default, leads open-weight agentic/structured-task rankings' },
    { provider: 'openrouter', model: 'deepseek/deepseek-v3.1-terminus', label: 'DeepSeek V3.1 Terminus', note: 'Open-weight — purpose-built structured tool calling & search agents' },
    { provider: 'openrouter', model: 'moonshotai/kimi-k2-thinking', label: 'Kimi K2 Thinking', note: 'Open-weight — audit-grade agentic reasoning, strong native web-search tool use' },
    { provider: 'openrouter', model: 'qwen/qwen3-max', label: 'Qwen3 Max', note: 'Open-weight — very reliable instruction-following & native tool-calling (no extended-reasoning mode)' },
    { provider: 'openrouter', model: 'z-ai/glm-4.6', label: 'GLM-4.6', note: 'Open-weight — cheaper than 5.2, still very reliable structured/JSON output' },
    { provider: 'openrouter', model: 'qwen/qwen3-235b-a22b', label: 'Qwen3-235B-A22B', note: 'Open-weight — strong structured reasoning at a low price' }
  ]
};
const AGENT_TIER = {
  brand_research: 'tierA', strategy: 'tierA', big_ideas: 'tierA', small_ideas: 'tierA',
  objective: 'tierB', audit_brand: 'tierB', audit_comp: 'tierB', algorithm: 'tierB',
  verify: 'tierB'  // structured/correctness tier — the picker offers abstention-leaning models
};
function catalogFor(agentKey) {
  const tier = MODEL_CATALOG[AGENT_TIER[agentKey]];
  return tier ? tier.map(o => ({ ...o, value: `${o.provider}:${o.model}` })) : [];
}

// A Settings override is "provider:model" (e.g. "openrouter:z-ai/glm-5.2") or just
// "model" to keep the agent's current default provider and swap only the model id.
function resolveOverride(agentKey) {
  const raw = (getSetting(`model_${agentKey}`) || '').trim();
  if (!raw) return null;
  const m = raw.match(/^(anthropic|openrouter)\s*:\s*(.+)$/i);
  if (m) return { provider: m[1].toLowerCase(), model: canon(m[2].trim()) };
  return { model: canon(raw) };
}
function providerFor(agentKey) {
  const ov = resolveOverride(agentKey);
  if (ov && ov.provider) return ov.provider;
  return (AGENT_MODELS[agentKey] && AGENT_MODELS[agentKey].provider) || 'anthropic';
}
function modelFor(agentKey) {
  const ov = resolveOverride(agentKey);
  if (ov && ov.model) return ov.model;
  return (AGENT_MODELS[agentKey] && AGENT_MODELS[agentKey].model) || 'claude-sonnet-5';
}

// hasKey(): with an agentKey, "is THIS agent's assigned provider configured" — the
// gating framework.js's runAgent actually needs, since agents now split across two
// independent providers. Without an agentKey, "is at least one provider configured"
// — used for the general health/settings display only.
function hasKeyFor(agentKey) { return providerFor(agentKey) === 'openrouter' ? !!openrouterKey() : !!anthropicKey(); }
function hasKey(agentKey) { return agentKey ? hasKeyFor(agentKey) : (!!anthropicKey() || !!openrouterKey()); }
const hasAnthropicKey = () => !!anthropicKey();
const hasOpenRouterKey = () => !!openrouterKey();

// ---- raw provider calls ---------------------------------------------------------
// Both return { text, stopReason } | null, with stopReason normalized to
// 'max_tokens' whenever the provider truncated the response — so the shared
// deep()/complete() truncation logic below never needs to know which provider ran.

function rawAnthropic(model, system, msgs, maxTokens, extra = {}) {
  const key = anthropicKey();
  if (!key) return Promise.resolve(null);
  const body = JSON.stringify({ model: canon(model), max_tokens: maxTokens, system, messages: msgs, ...extra });
  const headers = {
    'x-api-key': key, 'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
  };
  return new Promise((resolve) => {
    const req = https.request({ hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers, timeout: 600000 }, res => {
      let data = ''; res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode !== 200 || json.error) {
            lastError = json.error ? `anthropic ${json.error.type}: ${json.error.message}` : `anthropic HTTP ${res.statusCode}`;
            return resolve(null);
          }
          const text = json.content?.map(c => (typeof c.text === 'string' ? c.text : '')).join('') || '';
          if (text) lastError = null;
          resolve(text ? { text, stopReason: json.stop_reason } : null);
        } catch { lastError = 'Unparseable Anthropic response'; resolve(null); }
      });
    });
    req.on('error', e => { lastError = `Anthropic network error: ${e.message}`; resolve(null); });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(body); req.end();
  });
}

function rawOpenRouter(model, system, msgs, maxTokens, extra = {}) {
  const key = openrouterKey();
  if (!key) return Promise.resolve(null);
  // OpenAI-compatible chat-completions shape: system is a message, not a top-level field.
  const messages = [{ role: 'system', content: system }, ...msgs];
  const body = JSON.stringify({ model, max_tokens: maxTokens, messages, ...extra });
  const headers = {
    'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    // OpenRouter attributes/ranks apps by these — harmless if ignored.
    'HTTP-Referer': 'http://localhost:4801', 'X-Title': 'Social Team Open'
  };
  return new Promise((resolve) => {
    const req = https.request({ hostname: 'openrouter.ai', path: '/api/v1/chat/completions', method: 'POST', headers, timeout: 600000 }, res => {
      let data = ''; res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode !== 200 || json.error) {
            lastError = json.error ? `openrouter ${json.error.code || json.error.type || 'error'}: ${json.error.message}` : `openrouter HTTP ${res.statusCode}`;
            return resolve(null);
          }
          const choice = json.choices && json.choices[0];
          const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : '';
          const finish = choice && choice.finish_reason;
          if (text) lastError = null;
          resolve(text ? { text, stopReason: finish === 'length' ? 'max_tokens' : finish } : null);
        } catch { lastError = 'Unparseable OpenRouter response'; resolve(null); }
      });
    });
    req.on('error', e => { lastError = `OpenRouter network error: ${e.message}`; resolve(null); });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(body); req.end();
  });
}

// Single dispatch point: resolves this agent's provider + model, calls the right
// raw function. Everything above/below this line is provider-agnostic.
function callModelOnce(agentKey, system, msgs, maxTokens, extra = {}) {
  const model = modelFor(agentKey);
  return providerFor(agentKey) === 'openrouter'
    ? rawOpenRouter(model, system, msgs, maxTokens, extra)
    : rawAnthropic(model, system, msgs, maxTokens, extra);
}

// Robustness: retry transient failures (timeouts, 5xx, rate limits, dropped
// connections) with exponential backoff so a hiccup never breaks an agent's run
// or the chain. Hard failures (bad key, no credit, moderation, invalid request)
// are NOT retried — that would just waste minutes. Returns the model result, or
// null after exhausting retries (callers then fall back to complete()).
const HARD_ERR = /(credit|billing|insufficient|quota|api key|invalid_api_key|authentication|unauthorized|moderat|content policy|invalid_request|400)/i;
async function callModel(agentKey, system, msgs, maxTokens, extra = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const r = await callModelOnce(agentKey, system, msgs, maxTokens, extra);
    if (r && r.text) return r;                    // success
    if (HARD_ERR.test(lastError || '')) return r; // pointless to retry a hard error
    if (i < tries - 1) {                          // transient → back off and retry
      const wait = 1500 * Math.pow(2, i);         // 1.5s, 3s
      await new Promise(res => setTimeout(res, wait));
    }
  }
  return null;
}

// Deep single-shot call: extended reasoning + optional live web search + a large
// output budget. Reasoning and web-search are wired per-provider:
//   Anthropic  → thinking:{type:'adaptive'}, output_config:{effort}, native web_search tool
//   OpenRouter → reasoning:{effort} (OpenRouter's unified reasoning param, normalized
//                across providers/models), plugins:[{id:'web'}] (Exa-backed for
//                Kimi/GLM — OpenRouter's managed web-search plugin, since neither
//                model exposes a raw-API-level autonomous search tool of its own).
async function deep(agentKey, system, user, opts = {}) {
  if (!hasKeyFor(agentKey)) return null;
  const provider = providerFor(agentKey);
  const maxTokens = opts.maxTokens || 32000;
  const extra = {};
  const effort = opts.effort || effortFor(agentKey);   // per-agent cost/latency lever
  if (provider === 'anthropic') {
    if (opts.think !== false) { extra.thinking = { type: 'adaptive' }; extra.output_config = { effort }; }
    if (opts.web) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 6 }];
  } else {
    if (opts.think !== false) extra.reasoning = { effort };
    if (opts.web) extra.plugins = [{ id: 'web', max_results: opts.maxUses || 6 }];
  }
  const r = await callModel(agentKey, system, [{ role: 'user', content: user }], maxTokens, extra);
  return { text: r ? r.text : null, truncated: !!(r && r.stopReason === 'max_tokens') };
}

// Single-shot text for a named agent (uses that agent's assigned provider+model).
async function ask(agentKey, system, user, maxTokens = 8000) {
  const r = await callModel(agentKey, system, [{ role: 'user', content: user }], maxTokens);
  return r ? r.text : null;
}

// Complete long content without truncation: if the model hits the per-call output
// limit, ask it to continue seamlessly and stitch the parts together. Kept
// byte-for-byte the same strategy as Social Team's claude.js — every provider
// researched for the migration (Fireworks, Together, DeepInfra, OpenRouter passthrough)
// still truncates JSON mid-structure at the token cap, so this remains necessary
// regardless of which model is running.
async function complete(agentKey, system, user, opts = {}) {
  if (!hasKeyFor(agentKey)) return null;
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    const r = await callModel(agentKey, system, msgs, perCall);
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: 'Continue from exactly where you stopped. Do not repeat or restart — continue seamlessly until the entire piece is complete, then stop.' });
  }
  return full;
}

// Extract the first JSON object/array from a model response, with a repair pass
// for truncated/malformed JSON. Identical logic to Social Team's claude.js — this
// plumbing is provider-agnostic and, per the migration research, is if anything
// MORE necessary on open models than on Claude.
function parseJSON(text) {
  if (!text) return null;
  const fence = text.match(/```json\s*([\s\S]*?)```/);
  let s = fence ? fence[1] : text;
  const start = s.search(/[{[]/);
  if (start > 0) s = s.slice(start);
  try { return JSON.parse(s); } catch { /* try repair */ }
  return repairJSON(s);
}
function repairJSON(s) {
  const stack = []; let inStr = false, esc = false, lastComplete = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') { stack.pop(); if (stack.length === 0) lastComplete = i; }
  }
  let t = s;
  if (inStr) t += '"';
  t = t.replace(/,\s*$/, '').replace(/:\s*$/, ': null');
  const close = []; inStr = false; esc = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') close.push('}');
    else if (c === '[') close.push(']');
    else if (c === '}' || c === ']') close.pop();
  }
  if (inStr) t += '"';
  while (close.length) t += close.pop();
  try { return JSON.parse(t); } catch { /* fall through */ }
  if (lastComplete > 0) { try { return JSON.parse(s.slice(0, lastComplete + 1)); } catch { /* give up */ } }
  return null;
}

// ---- Ad-hoc social-handle lookup (Agent 1 brief-form autofill) ----------------
// Not one of the 9 pipeline agents, so it isn't in AGENT_MODELS and never shows
// up in the per-agent model override list. Runs on whichever provider has a key
// configured — prefers Anthropic (native web_search) but falls back cleanly to
// OpenRouter (web plugin) so autofill works even if the user has only set up one
// of the two keys. Uses a fast/cheap model + low reasoning effort since this is a
// lookup, not synthesis, and it fires automatically as the user types.
const HANDLE_PLATFORMS = ['instagram', 'facebook', 'youtube', 'linkedin', 'x', 'tiktok'];
async function findHandles({ brand, category = '', url = '', competitors = [], platforms = [] } = {}) {
  if (!brand || !String(brand).trim()) return null;
  const hasA = hasAnthropicKey(), hasO = hasOpenRouterKey();
  if (!hasA && !hasO) return null;
  const plats = (Array.isArray(platforms) && platforms.length ? platforms : ['Instagram', 'Facebook', 'YouTube', 'LinkedIn', 'X', 'TikTok']).slice(0, 6);
  const comps = (Array.isArray(competitors) ? competitors : []).map(c => String(c).trim()).filter(Boolean).slice(0, 6);

  const system = `You are a fast, precise social-media handle finder for a marketing tool. Given a brand (and optionally its competitors), search the web and return ONLY official, currently-active handles/profile URLs you can actually verify belong to that exact entity. Never guess, infer, or invent a handle — if you cannot verify one for a platform, omit that platform for that entity entirely rather than filling in a plausible-looking guess. Respond with ONLY a single JSON object, no prose, no markdown code fences, in exactly this shape:
{"brand": {"instagram": "...", "facebook": "...", "youtube": "...", "linkedin": "...", "x": "...", "tiktok": "..."}, "competitors": {"<competitor name exactly as given>": {"instagram": "...", "facebook": "...", "youtube": "...", "linkedin": "...", "x": "...", "tiktok": "..."}}}
Only include the platform keys you verified. Use the handle or full profile URL as found (e.g. "@brandname" or "https://instagram.com/brandname"). If nothing is verifiable for an entity, return an empty object {} for it.`;
  const user = `Brand: ${brand}\nCategory: ${category || 'n/a'}\nWebsite: ${url || 'n/a'}\nCompetitors: ${comps.join(', ') || 'none'}\nPlatforms to check: ${plats.join(', ')}\n\nFind each entity's official handle on each listed platform via web search, disambiguating using the category/website given. Return ONLY the JSON object described in the system prompt.`;

  // No extended-thinking here on purpose — this is a lookup/extraction task, not
  // synthesis, and pairing "thinking" with a small fast model is a combination
  // nothing else in this app uses or has proven to work. Keep it to a plain call
  // + the provider's web-search mechanism, and fall back to the other provider
  // (if configured) rather than giving up on a single failed attempt.
  const attempts = [];
  if (hasA) attempts.push('anthropic');
  if (hasO) attempts.push('openrouter');

  let raw = null;
  for (const provider of attempts) {
    const model = provider === 'anthropic' ? 'claude-haiku-4-5-20251001' : 'z-ai/glm-5.2';
    const extra = provider === 'anthropic'
      ? { tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 8 }] }
      : { plugins: [{ id: 'web', max_results: 8 }] };
    raw = provider === 'anthropic'
      ? await rawAnthropic(model, system, [{ role: 'user', content: user }], 3000, extra)
      : await rawOpenRouter(model, system, [{ role: 'user', content: user }], 3000, extra);
    if (raw && raw.text) break;
  }
  if (!raw || !raw.text) return null;

  const parsed = parseJSON(raw.text);
  if (!parsed || typeof parsed !== 'object') {
    // Distinguish "model replied but not in the expected JSON shape" from "no
    // key"/"call failed" — those return null and get a calm, generic message;
    // this one throws so the caller sees exactly what went wrong.
    throw new Error(`model response wasn't valid JSON (${raw.text.slice(0, 120).replace(/\s+/g, ' ')}${raw.text.length > 120 ? '…' : ''})`);
  }
  const clean = obj => {
    const out = {};
    if (obj && typeof obj === 'object') {
      for (const k of HANDLE_PLATFORMS) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim()) out[k] = v.trim();
      }
    }
    return out;
  };
  const brandOut = clean(parsed.brand);
  const compsOut = {};
  if (parsed.competitors && typeof parsed.competitors === 'object') {
    for (const [name, handles] of Object.entries(parsed.competitors)) {
      const c = clean(handles);
      if (Object.keys(c).length) compsOut[String(name).trim()] = c;
    }
  }
  return { brand: brandOut, competitors: compsOut };
}

/* ---------- Project Brain folder reader (social-team-open/brain/) -------------
   Identical to Social Team's reader — text/Office extraction is provider-agnostic.
   This app's brain/ folder is its own, separate from Social Team's. */
function xmlToText(xml) {
  return String(xml).replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
function readZipEntries(buf) {
  const out = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtra = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lNameLen + lExtra;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    try { out[name] = method === 8 ? zlib.inflateRawSync(comp) : comp; } catch { /* skip bad entry */ }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
function officeText(buf, nameLower) {
  const z = readZipEntries(buf); const parts = [];
  if (nameLower.endsWith('.docx') && z['word/document.xml']) parts.push(z['word/document.xml'].toString('utf8'));
  else if (nameLower.endsWith('.pptx')) { for (const k of Object.keys(z)) if (/^ppt\/slides\/slide\d+\.xml$/.test(k)) parts.push(z[k].toString('utf8')); }
  else if (nameLower.endsWith('.xlsx')) { if (z['xl/sharedStrings.xml']) parts.push(z['xl/sharedStrings.xml'].toString('utf8')); for (const k of Object.keys(z)) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) parts.push(z[k].toString('utf8')); }
  return xmlToText(parts.join(' '));
}
function walk(dir, acc = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
function getBrain() {
  const { extractText } = require('./extract');
  const chunks = [];
  for (const f of walk(BRAIN_DIR)) {
    const rel = path.relative(BRAIN_DIR, f);
    try {
      const { text } = extractText(fs.readFileSync(f), f);
      if (text && text.trim()) chunks.push(`--- ${rel} ---\n${text.trim()}`);
    } catch { /* skip unreadable */ }
  }
  const pasted = (getSetting('project_brain') || '').trim();
  if (pasted) chunks.push(`--- pasted brand knowledge ---\n${pasted}`);
  let brain = chunks.join('\n\n');
  if (brain.length > 120000) brain = brain.slice(0, 120000);
  return brain;
}

const safeRel = name => String(name || 'file').split('/')
  .map(s => s.replace(/[^\w.\- ()]+/g, '_')).filter(s => s && s !== '..' && s !== '.')
  .slice(-6).join('/') || 'file';

function listBrainFiles() {
  return walk(BRAIN_DIR).map(f => {
    let bytes = 0; try { bytes = fs.statSync(f).size; } catch { /* ignore */ }
    return { name: path.relative(BRAIN_DIR, f), bytes };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function saveBrainFile(name, buffer) {
  const rel = safeRel(name);
  const full = path.join(BRAIN_DIR, rel);
  if (!full.startsWith(BRAIN_DIR)) throw new Error('Invalid path');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer);
  return { name: rel, bytes: buffer.length };
}
function deleteBrainFile(name) {
  const full = path.join(BRAIN_DIR, safeRel(name));
  if (!full.startsWith(BRAIN_DIR) || !fs.existsSync(full)) return false;
  fs.unlinkSync(full);
  return true;
}

module.exports = {
  hasKey, hasAnthropicKey, hasOpenRouterKey,
  ask, complete, deep, parseJSON, getBrain, getLastError, findHandles,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, providerFor, canon, AGENT_MODELS, WEB_AGENTS, BRAIN_DIR,
  MODEL_CATALOG, AGENT_TIER, catalogFor
};
