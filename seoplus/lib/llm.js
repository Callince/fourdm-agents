// Model calls. OpenRouter for the open-weight agents, Anthropic direct for the
// report designer. Every call: bounded time, transient retries, failover to a
// different vendor's model, cost metering, JSON extraction with repair.
//
// Two traps from the sibling apps are handled here:
//   • reasoning tokens count against max_tokens on both providers — a 9k cap
//     truncated three agents once — so headroom is added for thinking;
//   • the newest Anthropic models reject `temperature` with a hard 400, so it is
//     never sent to them.
const { request } = require('./http');
const keys = require('./keys');
const models = require('./models');

function costOf(id, usage = {}) {
  const [i, o] = models.priceOf(id);
  return ((usage.prompt_tokens || usage.input_tokens || 0) * i + (usage.completion_tokens || usage.output_tokens || 0) * o) / 1e6;
}

async function openrouter(model, system, user, { maxTokens = 16000, json = true, timeoutMs = 420000, effort = 'medium', temperature = null } = {}) {
  const key = keys.get('openrouter_key');
  if (!key) throw new Error('OpenRouter key not set (Settings)');
  const body = {
    model, max_tokens: maxTokens + (effort === 'high' ? 16000 : 8000),
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    reasoning: { effort }, usage: { include: true }
  };
  if (json) body.response_format = { type: 'json_object' };
  // Classification calls ask for repeatable answers: temperature 0 + a fixed seed.
  if (temperature != null) { body.temperature = temperature; body.seed = 7; }
  const r = await request('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST', timeoutMs, retries: 1,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'http://localhost:4995', 'X-Title': 'SEO++' }, body
  });
  const j = r.json || {};
  if (j.error) {
    const e = new Error(`OpenRouter ${model}: ${j.error.message || JSON.stringify(j.error)}`);
    e.permanent = r.status === 401 || r.status === 402;
    throw e;
  }
  const choice = (j.choices || [])[0] || {};
  const text = (choice.message && choice.message.content) || '';
  if (!text.trim()) throw new Error(`OpenRouter ${model}: empty reply (${choice.finish_reason || 'no content'})`);
  const usage = j.usage || {};
  return { text, usage, cost: usage.cost != null ? Number(usage.cost) : costOf(model, usage), model, provider: 'openrouter', truncated: choice.finish_reason === 'length' };
}

async function anthropic(model, system, user, { maxTokens = 16000, timeoutMs = 420000 } = {}) {
  const key = keys.get('anthropic_key');
  if (!key) throw new Error('Anthropic key not set (Settings)');
  const r = await request('https://api.anthropic.com/v1/messages', {
    method: 'POST', timeoutMs, retries: 1,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }
  });
  const j = r.json || {};
  if (j.type === 'error' || j.error) {
    const msg = (j.error && j.error.message) || `HTTP ${r.status}`;
    const e = new Error(`Anthropic ${model}: ${msg}`);
    e.permanent = /credit balance|invalid x-api-key|authentication/i.test(msg);
    throw e;
  }
  const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  return { text, usage: j.usage || {}, cost: costOf(model, j.usage || {}), model, provider: 'anthropic', truncated: j.stop_reason === 'max_tokens' };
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
  const key = 'llm:' + crypto.createHash('sha1').update(JSON.stringify([assignment && assignment.id, assignment && assignment.provider, system, user, opts.maxTokens, opts.effort, opts.temperature, opts.json])).digest('hex');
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
  const tried = [];
  // Each model gets a deadline. A provider that hangs (timeout + retry could hold one agent ~28 min)
  // hands over to a different vendor instead of holding up the agents waiting behind it.
  const deadline = (p, ms, id) => {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${id}: no answer within ${Math.round(ms / 60e3)} min`)), ms); })]).finally(() => clearTimeout(t));
  };
  const attempt = async (a, ms) => {
    tried.push(a.id);
    const call = a.provider === 'anthropic' ? anthropic(a.id, system, user, opts) : openrouter(a.id, system, user, opts);
    call.catch(() => {});   // an abandoned call must not surface as an unhandled rejection later
    const res = await deadline(call, ms, a.id);
    const data = parseJSON(res.text);
    if (opts.json !== false && !data) throw new Error(`${a.id}: reply was not valid JSON`);
    return { ...res, data, ms: Date.now() - t0 };
  };
  try {
    return await attempt(assignment, opts.budgetMs || 9 * 60e3);
  } catch (e) {
    if (e.permanent && assignment.provider === 'anthropic') throw e;
    const profile = (models.AGENTS[agentKey] || {}).profile || 'structured';
    const vendor = String(assignment.id).split('/')[0];
    const alt = assignment.provider === 'openrouter' || !keys.has('anthropic_key')
      ? models.ranked(profile).find(r => r.model.vendor !== vendor && !tried.includes(r.model.id))
      : null;
    if (!alt || !keys.has('openrouter_key')) throw e;
    const r = await attempt({ provider: 'openrouter', id: alt.model.id }, 6 * 60e3);
    r.failover = `${assignment.id} failed (${e.message.slice(0, 120)}); answered by ${alt.model.id}`;
    return r;
  }
}

module.exports = { openrouter, anthropic, runAgent, parseJSON };
