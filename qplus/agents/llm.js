// LLM client + Project Brain loader for Q+ AI.
//
// OPEN SOURCE FIRST, BOTH PATHS BUILT, DEEP RESEARCH ONLY. Every agent runs at
// the deep-research bar: maximum reasoning effort and live web research on every
// call, drawing from one roster of five open-weight models (see models.js).
// There is no lighter or faster tier anywhere in this app.
//
// Two provider paths, both live and selectable per agent:
//   • open models (`vendor/model`) → OpenRouter, OpenAI-compatible chat completions,
//     with `reasoning.effort = high` and `:online` for live web search.
//   • Claude Opus 5               → Anthropic Messages API, adaptive extended
//     thinking at high effort + server-side web_search.
//
// Add the matching key in Settings (or OPENROUTER_API_KEY / ANTHROPIC_API_KEY).
// The pipeline is live-only: with no usable key for the SELECTED model an agent
// reports a clear error rather than emitting placeholder output.
//
// Two things here are specific to the Q+ specification:
//   • usage capture. Both paths ask the provider for the token counts and report
//     them back, so the cost the user sees after a run is measured rather than
//     estimated. (The estimate before the run comes from models.js.)
//   • `onDelta`. Both streams report bytes as they arrive, so the runner can show
//     a live account of a generation that takes ten minutes rather than a bar
//     that sits still.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { getSetting } = require('../db');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');
const fsx = require('./fsx');
const { AGENTS } = require('./pipeline');
const { modelOptions, defaultFor, isOpenModel, knownModel, nameFor, knownOpen } = require('./models');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');


// Model keys also fall back to the shared store (~/.config/fourdm/connectors.json),
// so a key pasted once reaches every app in the fleet rather than being retyped
// into ten separate Settings pages — which is how one app ends up on a stale key
// while its sibling works.
const SHARED_CRED_PATH = require('path').join(require('os').homedir(), '.config', 'fourdm', 'connectors.json');
let _sc = null, _scAt = 0;
function sharedCred(name) {
  if (_sc === null || (Date.now() - _scAt) > 60000) {
    try { _sc = JSON.parse(require('fs').readFileSync(SHARED_CRED_PATH, 'utf8')); }
    catch { _sc = {}; }
    _scAt = Date.now();
  }
  return (_sc && _sc[name]) || '';
}

const openRouterKey = () => getSetting('openrouter_key') || sharedCred('openrouter_key') || process.env.OPENROUTER_API_KEY || '';
const anthropicKey  = () => getSetting('anthropic_key')  || sharedCred('anthropic_key')  || process.env.ANTHROPIC_API_KEY  || '';

// Last API error message (billing, rate limit, …) — surfaced to the UI so a
// failed live run explains itself instead of silently degrading.
let lastError = null;
const getLastError = () => lastError;

// Usage of the most recent generation, so the caller can record what it cost.
// Reset at the start of every `deep()` so it can never be attributed twice.
let lastUsage = { in: 0, out: 0 };
const getLastUsage = () => ({ ...lastUsage });
const addUsage = (i, o) => { lastUsage.in += (i || 0); lastUsage.out += (o || 0); };

// Every agent's default model, from the per-agent preference in models.js.
const AGENT_MODELS = Object.fromEntries(AGENTS.map(a => [a.key, defaultFor(a.key)]));

// Resolve the model for a given agent key. An override is honoured ONLY if it is
// one of the models this app offers — a typo or a stale override from an earlier
// roster falls back to the default, so no agent can ever run below the bar.
function modelFor(agentKey) {
  const override = (getSetting(`model_${agentKey}`) || '').trim();
  if (override && knownModel(override)) return override;
  return AGENT_MODELS[agentKey] || defaultFor(agentKey);
}
const optionsFor = () => modelOptions();

// Which provider a model routes to, and whether that provider is usable.
const providerOf = model => (isOpenModel(model) ? 'openrouter' : 'anthropic');
const keyFor = model => (isOpenModel(model) ? openRouterKey() : anthropicKey());
const agentRunnable = agentKey => !!keyFor(modelFor(agentKey));
function blockedReason(agentKey) {
  const model = modelFor(agentKey);
  if (keyFor(model)) return '';
  return isOpenModel(model)
    ? `No OpenRouter API key configured — ${nameFor(model)} runs on OpenRouter. Add the key in Settings.`
    : `No Anthropic API key configured — ${nameFor(model)} runs on the Anthropic path. Add the key in Settings.`;
}

// How long a single generation may take. A deep-research agent emitting a dated
// daily chart legitimately runs far longer than a default socket timeout, so we
// measure SILENCE (no bytes for this long = the connection is genuinely dead)
// rather than total duration, and cap total duration much higher.
const IDLE_MS = 180000;      // 3 minutes with no bytes → dead connection
const DEADLINE_MS = 2700000; // 45 minutes hard ceiling for one generation

// ---- OpenRouter (open-weight models) ----------------------------------------
// OpenAI-compatible chat completions, STREAMED. Streaming matters for more than
// speed: a long generation keeps bytes flowing so it can never be killed by an
// idle timeout, whatever has arrived is kept if the request does end early, and
// the runner can report real progress while the model works.
// Appending ":online" to the model slug turns on OpenRouter's web-search plugin.
function rawOpenRouter(model, system, msgs, maxTokens = 8000, opts = {}) {
  if (cancel.aborted()) { lastError = 'Stopped by user'; return Promise.resolve(null); }
  const key = openRouterKey();
  if (!key) { lastError = 'No OpenRouter API key configured'; return Promise.resolve(null); }
  const body = JSON.stringify({
    model: opts.web === false ? model : `${model}:online`,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, ...msgs],
    reasoning: { effort: opts.effort || 'high' },
    temperature: opts.temperature ?? 0.6,
    // Final safety net: if a prompt still overshoots, OpenRouter compresses it
    // rather than rejecting the call outright.
    transforms: ['middle-out'],
    stream: true,
    // Ask for the token counts in the terminating chunk, so the run can record
    // what it actually cost rather than what it was estimated to cost.
    stream_options: { include_usage: true }
  });
  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    Accept: 'text/event-stream',
    'HTTP-Referer': 'http://localhost/qplus',
    'X-Title': 'Q+ AI'
  };
  return new Promise((resolve) => {
    let text = '', finish = null, settled = false, idle = null;
    const clear = () => { clearTimeout(idle); clearTimeout(deadline); };
    // Always resolve with whatever text arrived — a partial deep answer is
    // salvageable, an exception is not.
    const settle = (why) => {
      if (settled) return; settled = true; clear();
      try { req.destroy(); } catch { /* already closed */ }
      if (!text) { lastError = lastError || `OpenRouter: ${why}`; return resolve(null); }
      lastError = null;
      const cut = finish === 'length' || why === 'idle' || why === 'deadline';
      resolve({ text, stopReason: cut ? 'max_tokens' : 'end_turn' });
    };
    const bumpIdle = () => { clearTimeout(idle); idle = setTimeout(() => settle('idle'), IDLE_MS); };
    const deadline = setTimeout(() => settle('deadline'), DEADLINE_MS);

    const req = https.request({
      hostname: 'openrouter.ai', path: '/api/v1/chat/completions', method: 'POST', headers
    }, res => {
      res.setEncoding('utf8');
      bumpIdle();
      // Non-200: read the error body rather than treating it as a stream.
      if (res.statusCode !== 200) {
        let err = '';
        res.on('data', d => { err += d; bumpIdle(); });
        res.on('end', () => {
          let msg = `HTTP ${res.statusCode}`;
          try { const j = JSON.parse(err); msg = j.error?.message || j.error?.type || msg; } catch { /* keep */ }
          lastError = `OpenRouter: ${msg}`;
          settled = true; clear(); resolve(null);
        });
        return;
      }
      let buf = '';
      res.on('data', chunk => {
        bumpIdle();
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();                     // keep the trailing partial line
        for (const line of lines) {
          const t = line.trim();
          if (!t || t.startsWith(':')) continue;   // ':' = keep-alive comment
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') return settle('done');
          try {
            const j = JSON.parse(payload);
            if (j.error) { lastError = `OpenRouter: ${j.error.message || j.error.type}`; continue; }
            if (j.usage) addUsage(j.usage.prompt_tokens, j.usage.completion_tokens);
            const c = j.choices?.[0];
            if (c?.delta?.content) { text += c.delta.content; if (opts.onDelta) opts.onDelta(text.length); }
            if (c?.finish_reason) finish = c.finish_reason;
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('network'); });

    cancel.track(req);   // Stop destroys this request
    req.write(body);
    req.end();
  });
}

// ---- Anthropic Messages API -------------------------------------------------
// Also STREAMED — Anthropic rejects long non-streaming requests outright, and a
// deep-research generation with a large output budget is exactly that. Only
// text_delta is accumulated; thinking deltas are ignored.
// `extra` merges arbitrary top-level request fields (thinking, tools, …).
function rawAnthropic(model, system, msgs, maxTokens = 8000, extra = {}, opts = {}) {
  if (cancel.aborted()) { lastError = 'Stopped by user'; return Promise.resolve(null); }
  const key = anthropicKey();
  if (!key) { lastError = 'No Anthropic API key configured'; return Promise.resolve(null); }
  // Top-level automatic prompt caching: the system prompt + brief are re-sent on every continuation
  // (complete / continueFrom), so later calls read them from cache at a tenth of the input price.
  const body = JSON.stringify({ model, max_tokens: maxTokens, system, messages: msgs, ...extra, cache_control: { type: 'ephemeral' }, stream: true });
  const headers = {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    Accept: 'text/event-stream'
  };
  return new Promise((resolve) => {
    let text = '', stop = null, settled = false, idle = null;
    const clear = () => { clearTimeout(idle); clearTimeout(deadline); };
    const settle = (why) => {
      if (settled) return; settled = true; clear();
      try { req.destroy(); } catch { /* already closed */ }
      if (!text) { lastError = lastError || `Anthropic: ${why}`; return resolve(null); }
      lastError = null;
      const cut = stop === 'max_tokens' || why === 'idle' || why === 'deadline';
      resolve({ text, stopReason: cut ? 'max_tokens' : (stop || 'end_turn') });
    };
    const bumpIdle = () => { clearTimeout(idle); idle = setTimeout(() => settle('idle'), IDLE_MS); };
    const deadline = setTimeout(() => settle('deadline'), DEADLINE_MS);

    const req = https.request({
      hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers
    }, res => {
      res.setEncoding('utf8');
      bumpIdle();
      if (res.statusCode !== 200) {
        let err = '';
        res.on('data', d => { err += d; bumpIdle(); });
        res.on('end', () => {
          let msg = `HTTP ${res.statusCode}`;
          try { const j = JSON.parse(err); msg = j.error ? `${j.error.type}: ${j.error.message}` : msg; } catch { /* keep */ }
          lastError = msg;
          settled = true; clear(); resolve(null);
        });
        return;
      }
      let buf = '';
      res.on('data', chunk => {
        bumpIdle();
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;        // ignore `event:` lines
          try {
            const j = JSON.parse(t.slice(5).trim());
            if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') {
              text += j.delta.text;
              if (opts.onDelta) opts.onDelta(text.length);
            } else if (j.type === 'message_start' && j.message?.usage) {
              const u = j.message.usage;
              addUsage((u.input_tokens || 0) + Math.round(1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0)), u.output_tokens);
            } else if (j.type === 'message_delta') {
              if (j.delta?.stop_reason) stop = j.delta.stop_reason;
              if (j.usage) addUsage(0, j.usage.output_tokens);
            } else if (j.type === 'error') lastError = `${j.error?.type}: ${j.error?.message}`;
            else if (j.type === 'message_stop') return settle('done');
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('network'); });

    cancel.track(req);   // Stop destroys this request
    req.write(body);
    req.end();
  });
}

// ---- transient-failure retry -------------------------------------------------
// Rate limits, 5xx and dropped sockets are normal at this scale and must never
// surface as an agent failure. Retry those with backoff; never retry a hard
// error (bad key, no credit, moderation), where retrying just wastes minutes.
const TRANSIENT = /429|rate.?limit|timed out|timeout|network|socket|econn|epipe|502|503|504|overload|temporar|unavailable|stream error|empty|idle|deadline/i;
const HARD = /api key|unauthor|forbidden|invalid.*(key|request)|context length|credit|billing|payment|moderat|not found/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function withRetry(label, fn, tries = 3) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    if (cancel.aborted()) return null;
    last = await fn();
    if (last && last.text) return last;
    const err = lastError || '';
    if (HARD.test(err)) return last;                       // pointless to retry
    if (err && !TRANSIENT.test(err)) return last;          // unknown → don't spin
    if (i < tries - 1) {
      const wait = 2000 * Math.pow(2, i);                  // 2s, 4s
      lastError = `${err || 'no response'} — retrying ${label} in ${wait / 1000}s (attempt ${i + 2}/${tries})`;
      await sleep(wait);
    }
  }
  return last;
}

// Route one call to the provider that owns the model.
const raw = (model, system, msgs, maxTokens, opts = {}, extra = {}) =>
  isOpenModel(model)
    ? rawOpenRouter(model, system, msgs, maxTokens, opts)
    : rawAnthropic(model, system, msgs, maxTokens, extra, opts);

// How many output tokens we may ask for, given this model's context window and
// how much input we are about to send. Returns at least a usable floor so a call
// is never made pointless by an over-tight budget.
async function fitOutput(model, system, user, want) {
  const { context, maxOutput } = await modelinfo.limitsFor(model);
  const inputTokens = modelinfo.tokensOf(system) + modelinfo.tokensOf(user);
  const HEADROOM = 1500;                       // message overhead + estimator error
  const room = context - inputTokens - HEADROOM;
  return Math.max(1024, Math.min(want, maxOutput, room > 0 ? room : 1024));
}

// Deep research call — the ONLY way agents run. Maximum reasoning effort, live
// web search and a large output budget on both provider paths. Returns
// { text, truncated } so the caller can prefer a fully-stitched completion when
// the model hit the token ceiling.
async function deep(agentKey, system, user, opts = {}) {
  const model = modelFor(agentKey);
  lastUsage = { in: 0, out: 0 };               // usage belongs to THIS generation
  const maxTokens = await fitOutput(model, system, user, opts.maxTokens || 48000);
  const msgs = [{ role: 'user', content: user }];
  let r;
  if (isOpenModel(model)) {
    r = await withRetry('deep research', () => rawOpenRouter(model, system, msgs, maxTokens,
      { web: opts.web !== false, effort: opts.effort, onDelta: opts.onDelta }));
  } else {
    // Claude 5 models: adaptive thinking + output_config.effort (the older
    // `{type:'enabled', budget_tokens}` shape 400s on the 5-series).
    const extra = {
      thinking: { type: 'adaptive' },
      output_config: { effort: opts.effort || 'high' }
    };
    if (opts.web !== false) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 10 }];
    r = await withRetry('deep research', () => rawAnthropic(model, system, msgs, maxTokens, extra, { onDelta: opts.onDelta }));
  }
  return { text: r ? r.text : null, truncated: !!(r && r.stopReason === 'max_tokens') };
}

// Single-shot text for a named agent (uses that agent's assigned model).
async function ask(agentKey, system, user, maxTokens = 8000) {
  const r = await raw(modelFor(agentKey), system, [{ role: 'user', content: user }], maxTokens);
  return r ? r.text : null;
}

// Complete long content without truncation: if the model hits the per-call output
// limit, ask it to continue seamlessly and stitch the parts together.
async function complete(agentKey, system, user, opts = {}) {
  const model = modelFor(agentKey);
  if (!keyFor(model)) return null;
  const perCall = await fitOutput(model, system, user, opts.perCall || 24000);
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    // Web research on the first call only — continuations are finishing the same
    // answer, so re-searching each time wastes budget and can derail the thread.
    // Reasoning effort stays at maximum throughout.
    const r = await withRetry('completion', () => raw(model, system, msgs, perCall, { web: i === 0, onDelta: opts.onDelta }));
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: 'Continue from exactly where you stopped. Do not repeat or restart — continue seamlessly until the entire piece is complete, then stop.' });
  }
  return full;
}

// Continue an answer cut off at the token ceiling, instead of throwing it away
// and starting again. Restarting a 30k-token generation from zero is slow and
// usually truncates in the same place; continuing keeps the work already
// generated (and paid for). Returns { text, complete }.
async function continueFrom(agentKey, system, user, partial, opts = {}) {
  const model = modelFor(agentKey);
  if (!keyFor(model)) return { text: partial, complete: false };
  // The partial answer is part of the input on a continuation, so budget for it.
  const perCall = await fitOutput(model, system, user + partial, opts.perCall || 24000);
  const maxCont = opts.maxCont != null ? opts.maxCont : 8;
  const CONTINUE = 'Your previous message was cut off before it finished. Continue from exactly where you stopped. Do not repeat anything already written, do not restart, and add no commentary — output only the continuation, so that the two pieces concatenate into one single valid JSON document. Stop as soon as the JSON is complete.';
  let full = partial;
  for (let i = 0; i < maxCont; i++) {
    // No web search on continuations — the research happened on the first call.
    const r = await withRetry('continuation', () => raw(model, system, [
      { role: 'user', content: user },
      { role: 'assistant', content: full },
      { role: 'user', content: CONTINUE }
    ], perCall, { web: false, onDelta: opts.onDelta }));
    if (!r || !r.text) return { text: full, complete: false };
    full += r.text;
    if (r.stopReason !== 'max_tokens') return { text: full, complete: true };
  }
  return { text: full, complete: false };
}

// Extract the first JSON object/array from a model response. If a strict parse
// fails (commonly because the model was truncated at max_tokens mid-JSON), try to
// repair it by closing any open string/array/object — this salvages a mostly
// complete deep answer instead of dropping the whole agent.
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
  if (inStr) t += '"';                       // close an open string
  t = t.replace(/,\s*$/, '').replace(/:\s*$/, ': null');   // drop dangling comma / empty value
  // recompute open structures on the trimmed string and close them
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

/* ---------- Project Brain folder reader (qplus/brain/) ------------------------
   Text files are read directly; Office files (.docx/.pptx/.xlsx) and PDFs are
   handled by the shared extractor. This lets the user drop brand documents on
   disk that every agent then adheres to. */
function walk(dir, acc = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
// Combined Project Brain text (folder on disk + pasted setting), capped.
function getBrain() {
  const { extractText } = require('./extract');
  const chunks = [];
  for (const f of walk(BRAIN_DIR)) {
    const rel = path.relative(BRAIN_DIR, f);
    try {
      const { text } = extractText(fsx.readFileSync(f), f);
      if (text && text.trim()) chunks.push(`--- ${rel} ---\n${text.trim()}`);
    } catch { /* skip unreadable */ }
  }
  const pasted = (getSetting('project_brain') || '').trim();
  if (pasted) chunks.push(`--- pasted brand knowledge ---\n${pasted}`);
  let brain = chunks.join('\n\n');
  if (brain.length > 120000) brain = brain.slice(0, 120000);
  return brain;
}

// ---- Project Brain file management (folder on disk) -------------------------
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

// What the tokens a run actually consumed cost on the model it ran on.
function costOfUsage(model, usage) {
  const m = knownModel(model);
  if (!m || !m.usd || !usage) return 0;
  return (m.usd[0] * (usage.in || 0) + m.usd[1] * (usage.out || 0)) / 1e6;
}

module.exports = {
  hasOpenRouter: () => !!openRouterKey(),
  hasAnthropic: () => !!anthropicKey(),
  // True when at least one provider is usable (used for the overall health pill).
  hasKey: () => !!(openRouterKey() || anthropicKey()),
  ask, complete, deep, continueFrom, parseJSON, getBrain, getLastError,
  getLastUsage, costOfUsage,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, optionsFor, agentRunnable, blockedReason, providerOf, nameFor, isOpenModel, knownOpen,
  limits: (agentKey) => modelinfo.limitsFor(modelFor(agentKey)), fitOutput,
  AGENT_MODELS, BRAIN_DIR
};
