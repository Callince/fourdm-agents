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
  'kimi': 'moonshotai/kimi-k3', 'kimi k3': 'moonshotai/kimi-k3', 'kimi-k3': 'moonshotai/kimi-k3', 'moonshotai/kimi-k3': 'moonshotai/kimi-k3'
};
function canon(name) {
  const m = String(name || '').trim();
  return MODEL_ALIASES[m.toLowerCase()] || m;
}

// ---- per-agent provider + model assignments ------------------------------------
// This table IS the wired recommendation. "form" never makes a model call (Agent 1
// is pure brief persistence in server.js) — the entry exists only for display.
const AGENT_MODELS = {
  form:           { provider: 'anthropic',  model: 'claude-sonnet-5' },   // Agent 1 — no live call
  brand_research: { provider: 'anthropic',  model: 'claude-opus-5' },     // Agent 2 — keep Claude (judgment/synthesis)
  objective:      { provider: 'openrouter', model: 'z-ai/glm-5.2' },      // Agent 3 — structured, correctness-led
  audit_brand:    { provider: 'openrouter', model: 'moonshotai/kimi-k3' },// Agent 4 — diagnostic, needs live search
  audit_comp:     { provider: 'openrouter', model: 'moonshotai/kimi-k3' },// Agent 5 — diagnostic, needs live search
  algorithm:      { provider: 'openrouter', model: 'moonshotai/kimi-k3' },// Agent 6 — needs current, native web search
  strategy:       { provider: 'anthropic',  model: 'claude-opus-5' },     // Agent 7 — keep Claude (synthesis/judgment)
  big_ideas:      { provider: 'anthropic',  model: 'claude-opus-5' },     // Agent 8 — keep Claude (creative-director tier)
  small_ideas:    { provider: 'anthropic',  model: 'claude-opus-5' }      // Agent 9 — keep Claude (creative execution)
};
// Agents that get a live web-search tool on their deep() call — identical set to
// Social Team's WEB_AGENTS. Which mechanism fires (Anthropic's native web_search
// vs. OpenRouter's web plugin) is decided by the agent's provider, not by this list.
const WEB_AGENTS = new Set(['brand_research', 'audit_brand', 'audit_comp', 'algorithm', 'strategy']);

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

function rawAnthropic(model, system, msgs, maxTokens, extra = {}, signal) {
  const key = anthropicKey();
  if (!key) return Promise.resolve(null);
  if (signal && signal.aborted) return Promise.resolve(null); // already stopped
  const body = JSON.stringify({ model: canon(model), max_tokens: maxTokens, system, messages: msgs, ...extra });
  const headers = {
    'x-api-key': key, 'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
  };
  return new Promise((resolve) => {
    let settled = false; const done = v => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request({ hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers, timeout: 600000 }, res => {
      let data = ''; res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode !== 200 || json.error) {
            lastError = json.error ? `anthropic ${json.error.type}: ${json.error.message}` : `anthropic HTTP ${res.statusCode}`;
            return done(null);
          }
          const text = json.content?.map(c => (typeof c.text === 'string' ? c.text : '')).join('') || '';
          if (text) lastError = null;
          done(text ? { text, stopReason: json.stop_reason } : null);
        } catch { lastError = 'Unparseable Anthropic response'; done(null); }
      });
    });
    if (signal) signal.addEventListener('abort', () => { try { req.destroy(); } catch { /* noop */ } done(null); }, { once: true });
    req.on('error', e => { lastError = `Anthropic network error: ${e.message}`; done(null); });
    req.on('timeout', () => { req.destroy(); done(null); });
    req.write(body); req.end();
  });
}

function rawOpenRouter(model, system, msgs, maxTokens, extra = {}, signal) {
  const key = openrouterKey();
  if (!key) return Promise.resolve(null);
  if (signal && signal.aborted) return Promise.resolve(null); // already stopped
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
    let settled = false; const done = v => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request({ hostname: 'openrouter.ai', path: '/api/v1/chat/completions', method: 'POST', headers, timeout: 600000 }, res => {
      let data = ''; res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode !== 200 || json.error) {
            lastError = json.error ? `openrouter ${json.error.code || json.error.type || 'error'}: ${json.error.message}` : `openrouter HTTP ${res.statusCode}`;
            return done(null);
          }
          const choice = json.choices && json.choices[0];
          const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : '';
          const finish = choice && choice.finish_reason;
          if (text) lastError = null;
          done(text ? { text, stopReason: finish === 'length' ? 'max_tokens' : finish } : null);
        } catch { lastError = 'Unparseable OpenRouter response'; done(null); }
      });
    });
    if (signal) signal.addEventListener('abort', () => { try { req.destroy(); } catch { /* noop */ } done(null); }, { once: true });
    req.on('error', e => { lastError = `OpenRouter network error: ${e.message}`; done(null); });
    req.on('timeout', () => { req.destroy(); done(null); });
    req.write(body); req.end();
  });
}

// Single dispatch point: resolves this agent's provider + model, calls the right
// raw function. Everything above/below this line is provider-agnostic.
function callModel(agentKey, system, msgs, maxTokens, extra = {}, signal) {
  const model = modelFor(agentKey);
  return providerFor(agentKey) === 'openrouter'
    ? rawOpenRouter(model, system, msgs, maxTokens, extra, signal)
    : rawAnthropic(model, system, msgs, maxTokens, extra, signal);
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
  if (provider === 'anthropic') {
    if (opts.think !== false) { extra.thinking = { type: 'adaptive' }; extra.output_config = { effort: opts.effort || 'high' }; }
    if (opts.web) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 6 }];
  } else {
    if (opts.think !== false) extra.reasoning = { effort: opts.effort || 'high' };
    if (opts.web) extra.plugins = [{ id: 'web', max_results: opts.maxUses || 6 }];
  }
  const r = await callModel(agentKey, system, [{ role: 'user', content: user }], maxTokens, extra, opts.signal);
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
    if (opts.signal && opts.signal.aborted) return full || null; // stopped
    const r = await callModel(agentKey, system, msgs, perCall, {}, opts.signal);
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
  ask, complete, deep, parseJSON, getBrain, getLastError,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, providerFor, canon, AGENT_MODELS, WEB_AGENTS, BRAIN_DIR
};
