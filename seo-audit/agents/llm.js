// LLM client + Project Brain loader for the SEO Audit Team.
//
// EVERY AGENT RUNS ON AN OPEN-SOURCE MODEL, chosen for the job it does from the
// live OpenRouter open-weight catalogue (see catalogue.js and models.js). No
// model id is hardcoded anywhere in this app. Every call runs at the
// deep-research bar: maximum reasoning effort and live web research.
//
// Two provider paths, both live and selectable per agent:
//   • open models (`vendor/model`) → OpenRouter, OpenAI-compatible chat completions,
//     with `reasoning.effort = high` and `:online` for live web search.
//   • Claude Sonnet 5 / Opus 5     → Messages API, adaptive extended thinking at
//     high effort + server-side web_search. Built and selectable, never chosen
//     automatically.
//
// Add the matching key in Settings (or OPENROUTER_API_KEY / ANTHROPIC_API_KEY).
// The pipeline is live-only: with no usable key for the SELECTED model an agent
// reports a clear error rather than emitting placeholder output.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { getSetting } = require('../db');
const { AGENTS } = require('./pipeline');
const models = require('./models');
const { modelOptions, defaultFor, isOpenModel, knownModel, nameFor, supportsTemperature } = models;
const cancel = require('./cancel');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');

const openRouterKey = () => getSetting('openrouter_key') || process.env.OPENROUTER_API_KEY || '';
const anthropicKey  = () => getSetting('anthropic_key')  || process.env.ANTHROPIC_API_KEY  || '';

// Last API error message (e.g. billing / rate-limit) — surfaced to the UI so a
// failed live run explains itself instead of silently degrading.
let lastError = null;
const getLastError = () => lastError;

/* ---- cost meter -------------------------------------------------------------

   Every call reports what it spent, so a run can be priced instead of guessed
   at. OpenRouter returns a real `cost` when asked (`usage: {include: true}`);
   Anthropic reports tokens only, so those are priced from the table below.

   The meter is a per-run accumulator: framework.js calls resetMeter() before an
   agent starts and readMeter() after it finishes, and the totals are written to
   the run. Continuations, the pre-deliberation pass and the adversarial critique
   all land in the same bucket, which is the point — the honest cost of an agent
   is everything it took to produce the deliverable, not just its final call. */
const PRICE = {                       // USD per 1M tokens: [input, output]
  'claude-sonnet-5': [3, 15],
  'claude-opus-5':   [5, 25]
};
let meterState = { calls: 0, in: 0, out: 0, cacheRead: 0, cost: 0, priced: true };

function meter(model, u) {
  meterState.calls += (u.out || u.cost) ? 1 : 0;
  meterState.in        += u.in || 0;
  meterState.out       += u.out || 0;
  meterState.cacheRead += u.cacheRead || 0;
  if (typeof u.cost === 'number') { meterState.cost += u.cost; return; }
  const p = PRICE[model];
  // No price on file (a new model, or an OpenRouter call whose usage frame was
  // missing) — record the tokens but mark the total as incomplete rather than
  // quietly under-reporting it.
  if (!p) { if (u.out) meterState.priced = false; return; }
  meterState.cost += ((u.in || 0) * p[0] + (u.out || 0) * p[1]) / 1e6;
}

const resetMeter = () => { meterState = { calls: 0, in: 0, out: 0, cacheRead: 0, cost: 0, priced: true }; };
const readMeter  = () => ({ ...meterState, cost: Number(meterState.cost.toFixed(4)) });

/* Each agent's default model, computed from the live catalogue against that
   agent's job profile — see models.buildAssignment(). Not a constant: the
   catalogue refreshes in the background, so this is read through a function
   rather than frozen at require() time. Any agent is overridable individually
   via a `model_<agentKey>` setting (the UI dropdown). */
const AGENT_MODELS = new Proxy({}, {
  get: (_, key) => (typeof key === 'string' ? defaultFor(key) : undefined),
  has: (_, key) => AGENTS.some(a => a.key === key),
  ownKeys: () => AGENTS.map(a => a.key),
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true })
});

// Resolve the model for a given agent key. An override is honoured ONLY if it is
// one of the models this app offers. Anything else (a typo, or a stale override
// from an earlier roster) falls back to that agent's default, so no agent can
// ever run below the bar it was designed for.
function modelFor(agentKey) {
  const override = (getSetting(`model_${agentKey}`) || '').trim();
  if (override && knownModel(override)) return override;
  return defaultFor(agentKey);
}
// The options for ONE agent, ranked by fit for that agent's job — see models.js.
const optionsFor = agentKey => modelOptions(agentKey);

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
const DEADLINE_MS = 900000;  // 15 minutes hard ceiling for ONE call

/* ---- per-agent wall clock ----------------------------------------------------

   DEADLINE_MS caps a single call. That is not enough: complete() will issue up
   to 13 calls to stitch a long answer, so the old 45-minute per-call ceiling
   allowed one agent to run for nine hours. It did — a technical audit on
   2026-08-17 took 8h30m and recorded a single billable call, because each
   deadline-killed attempt returned no usage frame and simply started again.

   So an agent gets a total time budget across every call it makes, including
   continuations and retries. When it runs out the agent stops asking for more
   and works with what it has — the parser salvages a partial document, which is
   the same path a truncated generation already takes. A late answer that never
   arrives is worth less than a slightly shorter one that does.

   `agent_budget_minutes` in Settings overrides the default. */
const AGENT_BUDGET_MS = () => {
  const raw = Number(getSetting('agent_budget_minutes'));
  return (Number.isFinite(raw) && raw > 0 ? raw : 25) * 60000;
};
let agentStartedAt = Date.now();
const startAgentClock = () => { agentStartedAt = Date.now(); };
const agentElapsed = () => Date.now() - agentStartedAt;
const agentExpired = () => agentElapsed() > AGENT_BUDGET_MS();
// Never let one call outlive what remains of the agent's budget.
const callDeadline = () => Math.max(60000, Math.min(DEADLINE_MS, AGENT_BUDGET_MS() - agentElapsed()));

// ---- OpenRouter (open-source models) ----------------------------------------
// OpenAI-compatible chat completions, STREAMED. Streaming matters for more than
// speed: a long generation keeps bytes flowing so it can never be killed by an
// idle timeout, and whatever has arrived is kept if the request does end early —
// so a huge answer degrades to a repairable partial instead of being lost.
// Appending ":online" to the model slug turns on OpenRouter's web-search plugin.
function rawOpenRouter(model, system, msgs, maxTokens = 8000, opts = {}) {
  const key = openRouterKey();
  if (!key) { lastError = 'No OpenRouter API key configured'; return Promise.resolve(null); }
  /* Web search is requested through the PLUGIN rather than the `:online` slug
     suffix, because the plugin takes `max_results` and the suffix does not.

     That number is a latency dial, and a coarse one: the plugin searches and
     fetches BEFORE the model emits a token, so every extra result is dead time
     at the front of the call. Five (the default) was measured at around four
     minutes of silence on a single agent. Three keeps the grounding — these
     prompts also carry scraped pages and connector figures — at roughly half
     the wait. `web_results` in Settings overrides it. */
  const webResults = () => {
    const raw = Number(getSetting('web_results'));
    return Number.isFinite(raw) && raw >= 1 && raw <= 10 ? Math.round(raw) : 3;
  };
  const body = JSON.stringify({
    model,
    ...(opts.web === false ? {} : { plugins: [{ id: 'web', max_results: webResults() }] }),
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, ...msgs],
    reasoning: { effort: opts.effort || 'high' },
    // Some reasoning-mode models reject a temperature parameter outright — they
    // are steered by reasoning effort alone — so it is omitted for those rather
    // than sent and hoped to be ignored.
    ...(supportsTemperature(model) ? { temperature: opts.temperature ?? 0.6 } : {}),
    // Ask OpenRouter to report what the call actually cost. It arrives in the
    // final SSE frame and is free to request — without it there is no way to
    // tell an expensive agent from a cheap one, or to notice a model whose
    // price changed under us.
    usage: { include: true },
    stream: true
  });
  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    Accept: 'text/event-stream',
    'HTTP-Referer': 'http://localhost/seo-audit',
    'X-Title': 'SEO Audit Team'
  };
  return new Promise((resolve) => {
    let text = '', finish = null, settled = false, idle = null;
    const sig = cancel.signal();
    let offAbort = () => {};
    const clear = () => { clearTimeout(idle); clearTimeout(deadline); offAbort(); };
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
    const deadline = setTimeout(() => settle('deadline'), callDeadline());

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
            if (j.usage) meter(model, {
              in: j.usage.prompt_tokens, out: j.usage.completion_tokens, cost: j.usage.cost
            });
            const c = j.choices?.[0];
            if (c?.delta?.content) {
              text += c.delta.content;
              // Tell the caller how much has actually landed. This is what turns
              // "working…" into "14,200 words written" in the run log.
              if (opts.onStream) { try { opts.onStream(text.length); } catch { /* never fail a stream on a UI callback */ } }
            }
            if (c?.finish_reason) finish = c.finish_reason;
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('network'); });

    // Stop means stop. Tear down the socket so the generation stops billing the
    // moment the user asks, rather than running to completion unread.
    if (sig) {
      const onAbort = () => {
        lastError = 'Stopped by the user';
        settled = true; clear();
        try { req.destroy(); } catch { /* already closed */ }
        resolve(null);
      };
      if (sig.aborted) { onAbort(); return; }
      sig.addEventListener('abort', onAbort, { once: true });
      offAbort = () => { try { sig.removeEventListener('abort', onAbort); } catch { /* gone */ } };
    }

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
    const sig = cancel.signal();
    let offAbort = () => {};
    const clear = () => { clearTimeout(idle); clearTimeout(deadline); offAbort(); };
    const settle = (why) => {
      if (settled) return; settled = true; clear();
      try { req.destroy(); } catch { /* already closed */ }
      if (!text) { lastError = lastError || `Anthropic: ${why}`; return resolve(null); }
      lastError = null;
      const cut = stop === 'max_tokens' || why === 'idle' || why === 'deadline';
      resolve({ text, stopReason: cut ? 'max_tokens' : (stop || 'end_turn') });
    };
    const bumpIdle = () => { clearTimeout(idle); idle = setTimeout(() => settle('idle'), IDLE_MS); };
    const deadline = setTimeout(() => settle('deadline'), callDeadline());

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
              if (opts.onStream) { try { opts.onStream(text.length); } catch { /* never fail a stream on a UI callback */ } }
            }
            else if (j.type === 'message_start' && j.message?.usage) {
              meter(model, { in: j.message.usage.input_tokens, out: 0,
                cacheRead: j.message.usage.cache_read_input_tokens });
            } else if (j.type === 'message_delta') {
              // Anthropic bills output on the final delta; price it locally,
              // since it does not report a cost figure the way OpenRouter does.
              if (j.usage) meter(model, { in: 0, out: j.usage.output_tokens });
              if (j.delta?.stop_reason) stop = j.delta.stop_reason;
            }
            else if (j.type === 'error') lastError = `${j.error?.type}: ${j.error?.message}`;
            else if (j.type === 'message_stop') return settle('done');
          } catch { /* skip a malformed frame */ }
        }
      });
      res.on('end', () => settle('end'));
      res.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('stream error'); });
    });
    req.on('error', (e) => { lastError = `Network error: ${e.message}`; settle('network'); });

    // Same teardown as the OpenRouter path — Stop must cut the spend, not queue.
    if (sig) {
      const onAbort = () => {
        lastError = 'Stopped by the user';
        settled = true; clear();
        try { req.destroy(); } catch { /* already closed */ }
        resolve(null);
      };
      if (sig.aborted) { onAbort(); return; }
      sig.addEventListener('abort', onAbort, { once: true });
      offAbort = () => { try { sig.removeEventListener('abort', onAbort); } catch { /* gone */ } };
    }

    req.write(body);
    req.end();
  });
}

/* Retry the failures that are the network's fault, not the request's.

   A deep-research chain runs for half an hour or more, and every provider call
   inside it was one-shot: a DNS blip or a momentary 402/429/5xx discarded the
   whole run and reported it to the user as an agent error. Two real examples on
   2026-08-17 — `getaddrinfo ENOTFOUND openrouter.ai` at 19:45, and OpenRouter
   returning "Insufficient credits" at 21:07 with $83.94 on the account and no
   per-key limit. Both worked moments later.

   Only transient classes are retried. A bad API key, an unknown model or a
   malformed request will fail identically every time, so retrying those just
   makes the user wait longer for the same error. */
const TRANSIENT = /network error|timeout|timed out|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|econnrefused|rate limit|rate-limit|429|insufficient credits|overloaded|capacity|temporarily|502|503|504|internal server error|upstream/i;

const isTransient = msg => !!msg && TRANSIENT.test(String(msg));
const pause = ms => new Promise(r => setTimeout(r, ms));

async function rawOnce(model, system, msgs, maxTokens, opts, extra) {
  return isOpenModel(model)
    ? rawOpenRouter(model, system, msgs, maxTokens, opts)
    : rawAnthropic(model, system, msgs, maxTokens, extra, opts);
}

// Route one call to the provider that owns the model, retrying transient faults.
async function raw(model, system, msgs, maxTokens, opts = {}, extra = {}) {
  const tries = 4;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const r = await rawOnce(model, system, msgs, maxTokens, opts, extra);
    if (r && r.text) return r;

    // A cancelled request looks transient (the socket was destroyed), so this
    // must come first — otherwise pressing Stop would trigger three retries.
    if (cancel.isCancelled()) return null;
    // Out of time: stop retrying and hand back whatever exists.
    if (agentExpired()) { lastError = lastError || 'Agent time budget reached'; return r; }

    const why = lastError;
    if (attempt === tries || !isTransient(why)) return r;

    // 5s, 15s, 45s — long enough for a rate-limit window or a DNS flap to clear,
    // short enough that a genuinely dead endpoint fails inside a couple of minutes.
    const wait = 5000 * Math.pow(3, attempt - 1);
    console.error(`[llm] transient failure on ${model} (attempt ${attempt}/${tries}): ${why} — retrying in ${wait / 1000}s`);
    await pause(wait);
  }
  return null;
}

// Deep research call — the ONLY way agents run. Maximum reasoning effort, live
// web search, and a large output budget on both provider paths. Returns
// { text, truncated } so the caller can prefer a fully-stitched completion when
// the model hit the token ceiling.
async function deep(agentKey, system, user, opts = {}) {
  const model = modelFor(agentKey);
  const maxTokens = opts.maxTokens || 32000;
  const msgs = [{ role: 'user', content: user }];
  const orOpts = { web: opts.web !== false, effort: opts.effort, onStream: opts.onStream };
  // Claude 5 models: adaptive thinking + output_config.effort (the older
  // `{type:'enabled', budget_tokens}` shape 400s on the 5-series).
  const extra = {
    thinking: { type: 'adaptive' },
    output_config: { effort: opts.effort || 'high' }
  };
  // Same dial on the Anthropic path: each search round-trip is latency before
  // the answer, so the ceiling matches the open path rather than defaulting high.
  if (opts.web !== false) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 5 }];
  // Through raw(), so a transient provider fault costs a retry rather than the
  // whole chain — this is the call that carries the 30-minute generations.
  const r = await raw(model, system, msgs, maxTokens, orOpts, extra);
  return { text: r ? r.text : null, truncated: !!(r && r.stopReason === 'max_tokens') };
}

// Single-shot text on an EXPLICIT model, bypassing the per-agent binding.
// The deliberation layer needs this: its whole value is that the critic is a
// different mind from the writer, which means addressing a model directly rather
// than whichever one this agent happens to be bound to. Returns text or null.
async function askModel(model, system, user, maxTokens = 2200) {
  if (!model || !keyFor(model)) return null;
  const msgs = [{ role: 'user', content: user }];
  const r = await raw(model, system, msgs, maxTokens,
    { web: false, effort: 'medium' }, { output_config: { effort: 'medium' } });
  return r ? r.text : null;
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
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    // Web research on the first call only — continuations are finishing the same
    // answer, so re-searching each time wastes budget and can derail the thread.
    // Reasoning effort stays at maximum throughout.
    const r = await raw(model, system, msgs, perCall, {
      web: i === 0,
      onStream: opts.onStream ? n => opts.onStream(full.length + n) : undefined
    });
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    // Out of wall-clock: keep what has been stitched so far rather than starting
    // another 15-minute call. This loop is what turned one agent into 8h30m.
    if (agentExpired()) break;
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
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 8;
  const CONTINUE = 'Your previous message was cut off before it finished. Continue from exactly where you stopped. Do not repeat anything already written, do not restart, and add no commentary — output only the continuation, so that the two pieces concatenate into one single valid JSON document. Stop as soon as the JSON is complete.';
  let full = partial;
  for (let i = 0; i < maxCont; i++) {
    if (agentExpired()) break;          // same wall-clock guard as complete()
    // No web search on continuations — the research happened on the first call.
    const r = await raw(model, system, [
      { role: 'user', content: user },
      { role: 'assistant', content: full },
      { role: 'user', content: CONTINUE }
    ], perCall, { web: false, onStream: opts.onStream ? n => opts.onStream(full.length + n) : undefined });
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
/* Repair the two ways a CODE-BEARING answer breaks JSON.

   The technical, WordPress and schema agents are told to emit complete,
   ready-to-paste code. Models then routinely write it into a JSON string with
   literal newlines and unescaped quotes — `"text":"body {\n margin:0;\n}"` or
   `"text":"<img alt="x">"` — both of which are invalid JSON, so the whole run
   failed with "did not return a usable response" even though the content was
   perfectly good. This walks the document and fixes those inside string values.

   The quote rule is a heuristic: a genuine closing quote is followed (ignoring
   whitespace) by one of , } ] :  — anything else is a quote inside the text and
   gets escaped. That is not provable in general, but it recovers real answers
   that would otherwise be thrown away, and a failed parse afterwards still falls
   through to the existing structural repair. */
function repairStringBodies(s) {
  let out = '';
  let inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      out += c;
      if (c === '"') inStr = true;
      continue;
    }
    if (esc) { out += c; esc = false; continue; }
    if (c === '\\') { out += c; esc = true; continue; }
    if (c === '"') {
      // Look ahead: is this really the end of the string?
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (j >= s.length || [',', '}', ']', ':'].includes(s[j])) { out += c; inStr = false; }
      else out += '\\"';                       // a quote inside the text
      continue;
    }
    if (c === '\n') { out += '\\n'; continue; }
    if (c === '\r') { out += '\\r'; continue; }
    if (c === '\t') { out += '\\t'; continue; }
    // Any other control character is illegal inside a JSON string.
    if (c.charCodeAt(0) < 0x20) { out += ' '; continue; }
    out += c;
  }
  return out;
}

/* Last resort: salvage the sections without parsing JSON at all.

   Code containing `foo("bar", …)` or an embedded JSON-LD block defeats any
   quote heuristic, because the quotes there are followed by the same delimiters
   a real closing quote is. Rather than lose a complete, correct 30k-token audit
   to a punctuation problem, the headings and their bodies are lifted out
   textually. The result is prose-shaped rather than perfectly typed — tables
   arrive as text — but it is the agent's real work, and an imperfectly shaped
   answer beats an error every time. */
function salvageSections(raw) {
  const s = String(raw || '');
  const heads = [...s.matchAll(/"heading"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
  if (!heads.length) return null;

  const unescape = t => t.replace(/\\n/g, '\n').replace(/\\t/g, '\t')
    .replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const sections = [];
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index + heads[i][0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index : s.length;
    let body = s.slice(start, end);
    // Strip the JSON scaffolding around the value, keeping the content.
    body = body
      .replace(/^\s*,\s*"(?:text|bullets|table)"\s*:\s*/, '')
      .replace(/^\s*[[{]\s*/, '')
      .replace(/[\]}\s,]+$/, '')
      .replace(/"\s*,\s*"/g, '\n')          // bullet / cell separators
      .replace(/"(?:columns|rows)"\s*:\s*/g, '\n')
      .replace(/^\s*"|"\s*$/g, '');
    const heading = unescape(heads[i][1]);
    const text = unescape(body).trim();
    if (heading) sections.push(text ? { heading, text } : { heading, text: '(no content recovered for this section)' });
  }
  const sum = s.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  return { summary: sum ? unescape(sum[1]) : '', sections, _salvaged: true };
}

/* Final fallback: the model ignored the schema and answered in markdown.

   That is not a malformed document — there is no JSON in it to repair — so every
   stage above correctly declines it, and the agent used to throw even though a
   complete, well-structured audit was sitting in the response. Headings become
   sections and the text under each becomes its body.

   Guarded deliberately: a real answer has either several headings or a lot of
   prose. A short refusal or an API error string must still come back null so the
   caller retries rather than presenting the failure as a deliverable. */
function salvageMarkdown(raw) {
  const s = String(raw || '').trim();
  const heads = [...s.matchAll(/^\s{0,3}(?:#{1,6}\s+|\*\*)\s*(.+?)\s*(?:\*\*)?\s*$/gm)]
    .filter(m => m[1] && m[1].length < 120);
  if (heads.length < 2 && s.length < 800) return null;

  if (!heads.length) {
    return { summary: s.slice(0, 300), sections: [{ heading: 'Findings', text: s }], _salvaged: true };
  }
  const sections = [];
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index + heads[i][0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index : s.length;
    const text = s.slice(start, end).trim();
    if (text) sections.push({ heading: heads[i][1].replace(/[*#]/g, '').trim(), text });
  }
  if (!sections.length) return null;
  const lead = s.slice(0, heads[0].index).trim();
  return { summary: (lead || sections[0].text).slice(0, 300), sections, _salvaged: true };
}

function repairJSON(s) {
  // Each stage must only return a RESULT, never a null — returning the null from
  // an unsuccessful stage short-circuits the remaining ones, which is how the
  // salvage pass was being skipped entirely.
  const stages = [
    () => JSON.parse(repairStringBodies(s)),   // fix code-bearing string values
    () => structuralRepair(repairStringBodies(s)),
    () => structuralRepair(s),                 // close truncated objects/arrays
    () => salvageSections(s),                  // lift sections out textually
    () => salvageMarkdown(s)                   // the model answered in markdown, not JSON
  ];
  for (const stage of stages) {
    try {
      const out = stage();
      if (out && (Array.isArray(out.sections) ? out.sections.length : true)) return out;
    } catch { /* try the next stage */ }
  }
  return null;
}

function structuralRepair(s) {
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

/* ---------- Project Brain folder reader (brain/) -----------------------------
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
  ask, askModel, complete, deep, continueFrom, parseJSON, salvageSections, getBrain, getLastError,
  resetMeter, readMeter, startAgentClock, agentExpired, agentElapsed,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, optionsFor, agentRunnable, blockedReason, providerOf, nameFor, isOpenModel,
  AGENT_MODELS, BRAIN_DIR
};
