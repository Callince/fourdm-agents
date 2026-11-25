// Model calls. The private AI engine for the open-weight agents (what SEO++ sent
// to OpenRouter), Anthropic direct for the report designer and client-facing
// synthesis. Every call: bounded time, transient retries, failover between the
// engine and Claude where the capability allows it, cost metering, JSON
// extraction with repair.
//
// Two traps from the sibling apps are handled here:
//   • reasoning tokens count against max_tokens on both providers — a 9k cap
//     truncated three agents once — so headroom is added for thinking;
//   • the newest Anthropic models reject `temperature` with a hard 400, so it is
//     never sent to them.
const keys = require('./keys');
const models = require('./models');

function costOf(id, usage = {}) {
  const [i, o] = models.priceOf(id);
  return ((usage.prompt_tokens || usage.input_tokens || 0) * i + (usage.completion_tokens || usage.output_tokens || 0) * o) / 1e6;
}

// The private AI engine (lib/engine.js). The model's tag never leaves the
// server: replies are labelled with the ROLE name ("Analyst model").
async function engineCall(role, system, user, { maxTokens = 4000, json = true, timeoutMs = 600000, temperature = null } = {}) {
  const engine = require('./engine');
  const r = await engine.chat(role, system, user, { maxTokens, json, timeoutMs, temperature });
  return { ...r, model: engine.roleName(role), provider: 'engine', cost: 0, queue_ms: r.queue_ms, exec_ms: r.exec_ms };
}

// Claude, STREAMED. A long write-up is never cut off by a clock: the reply arrives
// token by token, and only a connection that goes SILENT (no event for `idleMs`,
// default 90 s — Anthropic sends pings while a model thinks) is aborted and retried.
// Overloads (429/529/5xx, an "overloaded_error" event) back off (Retry-After honoured)
// and retry on the same model up to 4 times. A hard ceiling sized from maxTokens
// (≥ 15 tokens/s + 3 min) catches only a runaway stream. At most `claude_parallel`
// (16) calls are in flight, so a burst of parallel parts never trips the rate limit.
const CLAUDE = { active: 0, waiting: [] };
const claudeSlot = async () => {
  const max = Number(require('../db').getSetting('claude_parallel') || 16);
  if (CLAUDE.active >= max) await new Promise(r => CLAUDE.waiting.push(r));
  CLAUDE.active++;
  return () => { CLAUDE.active--; const n = CLAUDE.waiting.shift(); if (n) n(); };
};
async function anthropicOnce(key, model, system, user, maxTokens, idleMs, hardMs) {
  const ac = new AbortController();
  let idle = null, why = '';
  const arm = () => { clearTimeout(idle); idle = setTimeout(() => { why = `no data for ${Math.round(idleMs / 1000)} s`; ac.abort(); }, idleMs); };
  const hard = setTimeout(() => { why = `still streaming after ${Math.round(hardMs / 60000)} min`; ac.abort(); }, hardMs);
  try {
    arm();
    const res = await fetch((process.env.SP_ANTHROPIC_BASE || 'https://api.anthropic.com') + '/v1/messages', {
      method: 'POST', signal: ac.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json', 'User-Agent': 'SEOAuditPlusPlus/1.0' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, stream: true, messages: [{ role: 'user', content: user }] })
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      let msg = `HTTP ${res.status}`; try { msg = (JSON.parse(t).error || {}).message || msg; } catch { /* not JSON */ }
      const e = new Error(`Anthropic ${model}: ${msg}`);
      e.retryable = res.status === 429 || res.status === 529 || res.status >= 500 || /overloaded/i.test(msg);
      e.permanent = /credit balance|invalid x-api-key|authentication/i.test(msg);
      e.retryAfter = Number(res.headers.get('retry-after')) || 0;
      throw e;
    }
    const dec = new TextDecoder();
    let buf = '', text = '', usage = {}, stop = null;
    for await (const chunk of res.body) {
      arm();
      buf += dec.decode(chunk, { stream: true });
      let k;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        const line = block.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') text += ev.delta.text;
        else if (ev.type === 'message_start') usage = { ...((ev.message || {}).usage || {}) };
        else if (ev.type === 'message_delta') { usage = { ...usage, ...(ev.usage || {}) }; stop = (ev.delta || {}).stop_reason || stop; }
        else if (ev.type === 'error') { const e = new Error(`Anthropic ${model}: ${(ev.error || {}).message || (ev.error || {}).type || 'stream error'}`); e.retryable = /overloaded|rate|api_error|timeout/i.test(JSON.stringify(ev.error || {})); throw e; }
      }
    }
    if (!stop && !text) { const e = new Error(`Anthropic ${model}: the stream ended without a reply`); e.retryable = true; throw e; }
    return { text, usage, cost: costOf(model, usage), model, provider: 'anthropic', truncated: stop === 'max_tokens' };
  } catch (e) {
    if (e.name === 'AbortError' || ac.signal.aborted) { const x = new Error(`Anthropic ${model}: ${why || 'aborted'}`); x.retryable = true; throw x; }
    if (e.retryable === undefined) e.retryable = /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|fetch failed|network|terminated/i.test(`${e.message} ${(e.cause && e.cause.code) || ''}`);
    throw e;
  } finally { clearTimeout(idle); clearTimeout(hard); }
}
async function anthropic(model, system, user, { maxTokens = 16000, idleMs = 90000 } = {}) {
  const key = keys.get('anthropic_key');
  if (!key) throw new Error('Anthropic key not set (Settings)');
  const hardMs = Math.max(10 * 60e3, (maxTokens / 15) * 1000 + 180e3);
  const release = await claudeSlot();
  try {
    let last;
    for (let attempt = 0; attempt < 5; attempt++) {
      try { return await anthropicOnce(key, model, system, user, maxTokens, idleMs, hardMs); }
      catch (e) {
        last = e;
        if (e.permanent || !e.retryable || attempt === 4) throw e;
        const wait = e.retryAfter ? Math.min(e.retryAfter, 60) * 1000 : 2000 * Math.pow(2, attempt);
        console.error(`[llm] ${model}: ${String(e.message).slice(0, 160)} — retrying in ${Math.round(wait / 1000)} s (attempt ${attempt + 2} of 5)`);
        await new Promise(r => setTimeout(r, wait));
      }
    }
    throw last;
  } finally { release(); }
}

// ---- JSON extraction ------------------------------------------------------------
function parseJSON(text) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const first = s.search(/[{[]/);
  if (first > 0) s = s.slice(first);
  try { return JSON.parse(s); } catch { /* repair */ }
  // Close what a truncated reply left open.
  let out = '', stack = [], inStr = false, esc = false;
  for (const ch of s) {
    out += ch;
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, '').replace(/:\s*$/, ': null');
  while (stack.length) out += stack.pop();
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
}

/* Run one agent. `assignment` is {provider, id}. On failure, fail over once to
   the best model of a DIFFERENT vendor for the same profile. */
// Identical request (model, instructions, evidence, settings) → the stored
// answer is reused; any change in the evidence makes a fresh call. Quality is
// unchanged (it is the same answer to the same question), runs are faster and
// repeatable. Kept 30 days. `opts.fresh` forces a new call.
async function runAgent(agentKey, assignment, system, user, opts = {}) {
  const crypto = require('crypto'), db = require('../db'), http = require('./http');
  const key = 'llm:' + crypto.createHash('sha1').update(JSON.stringify([assignment && assignment.id, assignment && assignment.provider, assignment && assignment.role, system, user, opts.maxTokens, opts.effort, opts.temperature, opts.json])).digest('hex');
  if (!opts.fresh) {
    const row = db.cacheGetRow(key, 30 * 864e5);
    if (row && row.value && row.value.data !== undefined) { http.count('ai write-ups', true, Date.now() - row.at); return { ...row.value, cost: 0, cached: true, ms: 0 }; }
  }
  const out = await runAgentLive(agentKey, assignment, system, user, opts);
  http.count('ai write-ups', false);
  try { if (out && out.data) db.cacheSet(key, { text: out.text, data: out.data, model: out.model, provider: out.provider, usage: out.usage, failover: out.failover, meta: out.meta }); } catch { /* cache is best-effort */ }
  return out;
}
async function runAgentLive(agentKey, assignment, system, user, opts = {}) {
  const t0 = Date.now();
  const store = require('./store');
  const attempt = async a => {
    if (!a || a.provider === 'none') throw new Error('no AI engine configured');
    const res = a.provider === 'anthropic' ? await anthropic(a.id, system, user, opts) : await engineCall(a.role || 'analyst', system, user, opts);
    const data = parseJSON(res.text);
    if (opts.json !== false && !data) throw new Error('reply was not valid JSON');
    if (res.provider === 'anthropic') store.ledger({ source: 'claude', kind: 'tokens', units: (res.usage.input_tokens || 0) + (res.usage.output_tokens || 0), cost: res.cost || 0, ref: agentKey });
    else store.ledger({ source: 'ai-engine', kind: 'tokens', units: (res.usage.prompt_tokens || 0) + (res.usage.completion_tokens || 0), cost: 0, ref: agentKey });
    return { ...res, data, ms: Date.now() - t0 };
  };
  try {
    return await attempt(assignment);
  } catch (e) {
    if (e.cap) throw e;
    // Engine → one retry on the engine; client-facing capabilities may fall back to Claude.
    // Claude → falls back to the engine's strategist role.
    let alt = null;
    if (assignment.provider === 'engine') alt = assignment.fallback === 'claude' && keys.has('anthropic_key') ? { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' } : assignment;
    else if (assignment.provider === 'anthropic') {
      // A Claude call that failed (overload, a long reply that did not parse) is retried
      // once on the same model, then on the other Claude model. The GPU is a last resort
      // and only when it is already warm — a cold GPU must never hold up a write-up.
      console.error(`[llm] ${agentKey}: ${assignment.id} failed: ${String(e.message).slice(0, 200)}`);
      const other = /opus/.test(assignment.id) ? 'claude-sonnet-5-5' : 'claude-opus-5-5';
      for (const [n, id] of [[1, assignment.id], [2, other]]) {
        await new Promise(r => setTimeout(r, 3000 * n));   // a short pause: overloads clear in seconds
        try { const r = await attempt({ provider: 'anthropic', id, name: /opus/.test(id) ? 'Claude Opus 5.5' : 'Claude Sonnet 5.5' }); r.failover = `${assignment.name || assignment.id} failed once (${String(e.message).slice(0, 100)}); answered by ${id}`; return r; }
        catch (e2) { console.error(`[llm] ${agentKey}: retry on ${id} failed: ${String(e2.message).slice(0, 200)}`); }
      }
      // Capabilities that have a code fallback (strategy → the code baseline) never wait on the GPU.
      if (opts.noEngineFallback) throw e;
      const eng = require('./engine');
      if (eng.publicView().state !== 'ready') throw e;
      alt = { provider: 'engine', role: 'strategist', id: 'strategist', name: eng.roleName('strategist') };
    }
    if (!alt) throw e;
    const r = await attempt(alt);
    r.failover = `${assignment.name || assignment.id} failed (${String(e.message).slice(0, 120)}); answered by ${alt.name || alt.id}`;
    return r;
  }
}

module.exports = { engineCall, anthropic, runAgent, parseJSON };
