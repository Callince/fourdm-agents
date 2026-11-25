// LLM client + Project Brain loader for HireAI.
//
// OPEN-SOURCE FIRST, BOTH PATHS BUILT, DEEP RESEARCH ONLY. Every agent runs at
// the deep-research bar: maximum reasoning effort and live web research on every
// call, drawing from one roster of five open-weight models (see models.js).
// There is no lighter/faster tier anywhere in the app.
//
// Two provider paths, both live and selectable per agent:
//   • open models (`vendor/model`) → OpenRouter, OpenAI-compatible chat completions,
//     with `reasoning.effort = high` and `:online` for live web search.
//   • Anthropic models            → Messages API, adaptive extended thinking at
//     high effort + server-side web_search.
//
// Add the matching key in Settings (or OPENROUTER_API_KEY / ANTHROPIC_API_KEY).
// The pipeline is live-only: with no usable key for the SELECTED model an agent
// reports a clear error rather than emitting placeholder output.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { getSetting } = require('../db');
// Required at top (not lazily inside getBrain) so it loads at boot and is cached —
// a runtime require reads from disk, and under iCloud eviction that throws EAGAIN
// (-11) and fails whatever agent is running. Boot-time load self-heals via launchd.
const { extractText } = require('./extract');
const cancel = require('./cancel');
const modelinfo = require('./modelinfo');
const net = require('./net');
const { AGENTS } = require('./pipeline');
const { modelOptions, defaultModel, isOpenModel, knownModel, nameFor } = require('./models');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');

// One pooled, keep-alive agent for every model call. A single agent run makes
// many requests to the same two hosts; without pooling each one pays a fresh TCP
// + TLS handshake, which on a long chain adds up to minutes of pure waiting.
const keepAlive = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 12, timeout: 120000 });

const openRouterKey = () => getSetting('openrouter_key') || process.env.OPENROUTER_API_KEY || '';
const anthropicKey  = () => getSetting('anthropic_key')  || process.env.ANTHROPIC_API_KEY  || '';

// Last API error message (e.g. billing / rate-limit) — surfaced to the UI so a
// failed live run explains itself instead of silently degrading.
let lastError = null;
const getLastError = () => lastError;

// Every agent defaults to the same closest open deep-research model.
// Overridable individually via a `model_<agentKey>` setting (the UI dropdown).
const AGENT_MODELS = Object.fromEntries(AGENTS.map(a => [a.key, defaultModel()]));
// FAST-LATENCY, NO-QUALITY-COMPROMISE per-agent routing. deepseek-r1 (the roster
// default) is the strongest but SLOWEST — its long chain-of-thought made every
// agent take 5-8 min. These swaps cut latency hard while keeping comprehensive,
// accurate output: Kimi K2 (1T MoE, fast, excellent long-context synthesis over
// many profiles) for the research/strategy/sourcing agents; GLM-4.6 (fast, very
// reliable structured/JSON output) for the diagnostic/scoring agents. The Fact
// Reconciler stays on Qwen3-235B — a DIFFERENT model from everything it audits,
// with aggressive abstention. All user-overridable via `model_<agentKey>`.
Object.assign(AGENT_MODELS, {
  background_research: 'moonshotai/kimi-k2',
  super_chro:          'moonshotai/kimi-k2',
  talent_churner:      'moonshotai/kimi-k2',
  social_validator:    'z-ai/glm-4.6',
  competitors_eye:     'z-ai/glm-4.6',
  scorer:              'z-ai/glm-4.6',
  fact_reconciler:     'qwen/qwen3-235b-a22b'
});

// Resolve the model for a given agent key. An override is honoured ONLY if it is
// one of the models this app offers — i.e. a deep-research model. Anything else
// (a typo, or a stale override from an earlier non-deep-research roster) falls
// back to the default, so no agent can ever run below the deep-research bar.
function modelFor(agentKey) {
  const override = (getSetting(`model_${agentKey}`) || '').trim();
  if (override && knownModel(override)) return override;
  return AGENT_MODELS[agentKey] || defaultModel();
}
// The options offered for every agent: 5 deep-research open models, Anthropic last.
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

// How long a single generation may take. Deep-research agents that emit very
// large tables legitimately run far longer than a default socket timeout, so we
// measure SILENCE (no bytes for this long = the connection is genuinely dead)
// rather than total duration, and cap total duration much higher.
const IDLE_MS = 180000;      // 3 minutes with no bytes → dead connection
const DEADLINE_MS = 2700000; // 45 minutes hard ceiling for one generation

// ---- OpenRouter (open-source models) ----------------------------------------
// OpenAI-compatible chat completions, STREAMED. Streaming matters for more than
// speed: a long generation keeps bytes flowing so it can never be killed by an
// idle timeout, and whatever has arrived is kept if the request does end early —
// so a huge answer degrades to a repairable partial instead of being lost.
// Appending ":online" to the model slug turns on OpenRouter's web-search plugin.
function rawOpenRouter(model, system, msgs, maxTokens = 8000, opts = {}) {
  if (cancel.aborted()) { lastError = 'Stopped by user'; return Promise.resolve(null); }
  const key = openRouterKey();
  if (!key) { lastError = 'No OpenRouter API key configured'; return Promise.resolve(null); }
  const body = JSON.stringify({
    // Deep research on every call: `:online` turns on OpenRouter's web plugin and
    // `reasoning.effort` forces maximum thinking on models that support it
    // (ignored harmlessly by those that don't).
    model: opts.web === false ? model : `${model}:online`,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, ...msgs],
    reasoning: { effort: opts.effort || 'high' },
    temperature: opts.temperature ?? 0.6,
    // Final safety net: if a prompt still overshoots, OpenRouter compresses it
    // rather than rejecting the call outright.
    transforms: ['middle-out'],
    stream: true
  });
  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    Accept: 'text/event-stream',
    'HTTP-Referer': 'http://localhost/hireai',
    'X-Title': 'HireAI'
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
      hostname: 'openrouter.ai', path: '/api/v1/chat/completions', method: 'POST', headers, agent: keepAlive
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
            const c = j.choices?.[0];
            if (c?.delta?.content) text += c.delta.content;
            if (c?.finish_reason) finish = c.finish_reason;
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = net.isOfflineError(e) ? `${e.code || 'offline'}: ${e.message}` : `Network error: ${e.message}`; settle('network'); });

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
function rawAnthropic(model, system, msgs, maxTokens = 8000, extra = {}) {
  if (cancel.aborted()) { lastError = 'Stopped by user'; return Promise.resolve(null); }
  const key = anthropicKey();
  if (!key) { lastError = 'No Anthropic API key configured'; return Promise.resolve(null); }
  const body = JSON.stringify({ model, max_tokens: maxTokens, system, messages: msgs, ...extra, stream: true });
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
      hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers, agent: keepAlive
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
            if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') text += j.delta.text;
            else if (j.type === 'message_delta' && j.delta?.stop_reason) stop = j.delta.stop_reason;
            else if (j.type === 'error') lastError = `${j.error?.type}: ${j.error?.message}`;
            else if (j.type === 'message_stop') return settle('done');
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = net.isOfflineError(e) ? `${e.code || 'offline'}: ${e.message}` : `Network error: ${e.message}`; settle('network'); });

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

// Three separate drops during ONE call is a dead link, not a blip — matches the
// cap net.js's own withNetworkRetry uses for the same reason (see agents/net.js).
// Without this, a connection that drops, comes back just long enough to fail
// again, and repeats, loops here forever: `i--` deliberately keeps the outage
// from consuming a retry attempt, so nothing else in this loop ever stops it.
const MAX_OUTAGES = 3;

async function withRetry(label, fn, tries = 3) {
  let last = null;
  let outages = 0;
  for (let i = 0; i < tries; i++) {
    if (cancel.aborted()) return null;
    last = await fn();
    if (last && last.text) return last;
    const err = lastError || '';

    // Losing the connection is not a failed request — it is a paused one. Wait
    // for the network to come back and pick up exactly where we were, rather
    // than burning a retry attempt on a call that cannot possibly succeed.
    if (net.isOfflineError(err)) {
      lastError = net.OFFLINE_MESSAGE;
      const back = await net.waitForNetwork({ label });
      if (cancel.aborted()) return null;
      if (!back) { lastError = net.OFFLINE_MESSAGE; return last; }
      if (++outages > MAX_OUTAGES) {
        lastError = `${net.OFFLINE_MESSAGE} — the connection dropped ${outages} times during this step`;
        return last;
      }
      lastError = null;
      i--;                       // the outage does not count against the retries
      continue;
    }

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
    : rawAnthropic(model, system, msgs, maxTokens, extra);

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
// web search, and a large output budget on both provider paths. Returns
// { text, truncated } so the caller can prefer a fully-stitched completion when
// the model hit the token ceiling.
async function deep(agentKey, system, user, opts = {}) {
  const model = modelFor(agentKey);
  // Budget against the model's REAL limits: never ask for more output than it
  // allows, and never let input + output exceed its context window.
  const maxTokens = await fitOutput(model, system, user, opts.maxTokens || 32000);
  const msgs = [{ role: 'user', content: user }];
  let r;
  if (isOpenModel(model)) {
    r = await withRetry('deep research', () => rawOpenRouter(model, system, msgs, maxTokens, { web: opts.web !== false, effort: opts.effort }));
  } else {
    // Claude 5 models: adaptive thinking + output_config.effort (the older
    // `{type:'enabled', budget_tokens}` shape 400s on the 5-series).
    const extra = {
      thinking: { type: 'adaptive' },
      output_config: { effort: opts.effort || 'high' }
    };
    if (opts.web !== false) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 10 }];
    r = await withRetry('deep research', () => rawAnthropic(model, system, msgs, maxTokens, extra));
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
  const perCall = await fitOutput(model, system, user, opts.perCall || 16000);
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    // Web research on the first call only — continuations are finishing the same
    // answer, so re-searching each time wastes budget and can derail the thread.
    // Reasoning effort stays at maximum throughout.
    const r = await withRetry('completion', () => raw(model, system, msgs, perCall, { web: i === 0 }));
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: 'Continue from exactly where you stopped. Do not repeat or restart — continue seamlessly until the entire piece is complete, then stop.' });
  }
  return full;
}

// Continue an answer that was cut off at the token ceiling, instead of throwing
// it away and starting again. Restarting a 30k-token generation from zero is
// slow and usually truncates in the same place; continuing keeps the work that
// has already been generated (and paid for).
// Returns { text, complete }.
async function continueFrom(agentKey, system, user, partial, opts = {}) {
  const model = modelFor(agentKey);
  if (!keyFor(model)) return { text: partial, complete: false };
  // The partial answer is part of the input on a continuation, so budget for it.
  const perCall = await fitOutput(model, system, user + partial, opts.perCall || 16000);
  const maxCont = opts.maxCont != null ? opts.maxCont : 8;
  const CONTINUE = 'Your previous message was cut off before it finished. Continue from exactly where you stopped. Do not repeat anything already written, do not restart, and add no commentary — output only the continuation, so that the two pieces concatenate into one single valid JSON document. Stop as soon as the JSON is complete.';
  let full = partial;
  for (let i = 0; i < maxCont; i++) {
    // No web search on continuations — the research happened on the first call.
    const r = await withRetry('continuation', () => raw(model, system, [
      { role: 'user', content: user },
      { role: 'assistant', content: full },
      { role: 'user', content: CONTINUE }
    ], perCall, { web: false }));
    if (!r || !r.text) return { text: full, complete: false };
    full += r.text;
    if (r.stopReason !== 'max_tokens') return { text: full, complete: true };
  }
  return { text: full, complete: false };
}

// Extract the first JSON object/array from a model response. If a strict parse
// fails (commonly because the model was truncated at max_tokens mid-JSON), try to
// repair it by closing any open string/array/object — this salvages a mostly-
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

/* ---------- Project Brain folder reader (hireai/brain/) ------------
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

module.exports = {
  hasOpenRouter: () => !!openRouterKey(),
  hasAnthropic: () => !!anthropicKey(),
  // True when at least one provider is usable (used for the overall health pill).
  hasKey: () => !!(openRouterKey() || anthropicKey()),
  isOfflineError: net.isOfflineError, OFFLINE_MESSAGE: net.OFFLINE_MESSAGE,
  ask, complete, deep, continueFrom, parseJSON, getBrain, getLastError,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, optionsFor, agentRunnable, blockedReason, providerOf, nameFor, isOpenModel,
  limits: (agentKey) => modelinfo.limitsFor(modelFor(agentKey)), fitOutput,
  AGENT_MODELS, BRAIN_DIR
};
