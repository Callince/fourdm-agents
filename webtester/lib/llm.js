// OpenRouter client — every agent's model call goes through here.
//
// Streamed (SSE) so a long analysis keeps bytes flowing and can never be killed
// by a total-duration timeout; an IDLE timer detects a genuinely dead socket
// instead. Transient failures (network, 429, 5xx, "insufficient credits" blips)
// are retried with backoff; permanent ones (bad key, unknown model, context
// overflow) fail immediately with the provider's own message. Every call
// reports its real cost — OpenRouter returns it when asked — so each agent row
// in the dashboard shows what it spent.
const https = require('https');
const config = require('./config');
const catalogue = require('./catalogue');
const cancel = require('./cancel');

const IDLE_MS = 150000, DEADLINE_MS = 900000;
const TRANSIENT = /network|timeout|timed out|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|rate.?limit|429|insufficient credits|overloaded|capacity|temporarily|502|503|504|internal server error|upstream|no endpoints|provider returned error/i;

const tokensOf = s => Math.ceil(String(s || '').length / 3.3);

function streamOnce({ model, messages, maxTokens, effort, temperature, onStream, deadline, localSignal }) {
  const key = config.get('openrouter_key');
  if (!key) return Promise.reject(Object.assign(new Error('No OpenRouter API key — add it in Settings (or import it from your other fourdm apps).'), { permanent: true }));
  const m = catalogue.byId(model);
  const body = JSON.stringify({
    model, messages, max_tokens: maxTokens, stream: true, usage: { include: true },
    ...(effort ? { reasoning: { effort } } : {}),
    ...((m ? m.temperature : true) && temperature != null ? { temperature } : {}),
    // Last-resort safety net: if a prompt still overflows a model's window,
    // OpenRouter compresses the middle rather than failing the call.
    transforms: ['middle-out']
  });
  return new Promise((resolve, reject) => {
    let text = '', finish = null, usage = null, settled = false, idle;
    const sig = cancel.signal();
    const done = (err, val) => { if (settled) return; settled = true; clearTimeout(idle); clearTimeout(dl); if (sig) sig.removeEventListener('abort', onAbort); if (localSignal) localSignal.removeEventListener('abort', onSuperseded); err ? reject(err) : resolve(val); };
    // A hedged request that lost the race: stop billing it, and say so in a way
    // the pipeline does not mistake for the user pressing Stop.
    const onSuperseded = () => { req.destroy(); done(Object.assign(new Error('superseded by a faster model'), { superseded: true, permanent: true })); };
    const finishOk = () => done(null, { text, finish, usage, truncated: finish === 'length' });
    const bump = () => { clearTimeout(idle); idle = setTimeout(() => { req.destroy(); text ? finishOk() : done(new Error('OpenRouter: stream idle timeout')); }, IDLE_MS); };
    const dl = setTimeout(() => { req.destroy(); text ? done(null, { text, finish: 'length', usage, truncated: true }) : done(new Error('OpenRouter: call deadline reached')); }, deadline || DEADLINE_MS);
    const onAbort = () => { req.destroy(); done(Object.assign(new Error('Stopped by the user'), { cancelled: true, permanent: true })); };
    const req = https.request({ hostname: 'openrouter.ai', path: '/api/v1/chat/completions', method: 'POST', headers: {
      Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
      Accept: 'text/event-stream', 'HTTP-Referer': 'http://localhost:4940', 'X-Title': 'WebTester+' } }, res => {
      res.setEncoding('utf8'); bump();
      if (res.statusCode !== 200) {
        let err = ''; res.on('data', d => { err += d; });
        res.on('end', () => {
          let msg = `HTTP ${res.statusCode}`;
          try { const j = JSON.parse(err); msg = (j.error && (j.error.message || j.error.type)) || msg; } catch { /* keep */ }
          const auth = res.statusCode === 401 || /authentication|user not found|invalid api key|no auth/i.test(msg);
          const e = new Error(auth ? `OpenRouter rejected the API key (HTTP ${res.statusCode}: ${msg}) — paste a working OpenRouter key (sk-or-…) in Settings` : `OpenRouter: ${msg}`);
          e.permanent = auth || ([400, 403, 404].includes(res.statusCode) && !TRANSIENT.test(msg));
          done(e);
        });
        return;
      }
      let buf = '';
      res.on('data', chunk => {
        bump(); buf += chunk;
        const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') return finishOk();
          try {
            const j = JSON.parse(payload);
            if (j.error) { if (!text) return done(new Error(`OpenRouter: ${j.error.message || j.error.type}`)); continue; }
            if (j.usage) usage = { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0, cost: j.usage.cost || 0 };
            const c = j.choices && j.choices[0];
            if (c && c.delta && c.delta.content) { text += c.delta.content; if (onStream) { try { onStream(text.length); } catch { /* UI only */ } } }
            if (c && c.finish_reason) finish = c.finish_reason;
          } catch { /* partial frame */ }
        }
      });
      res.on('end', () => (text ? finishOk() : done(new Error('OpenRouter: empty response'))));
      res.on('error', e => (text ? finishOk() : done(new Error(`OpenRouter network error: ${e.message}`))));
    });
    req.on('error', e => (text ? finishOk() : done(new Error(`OpenRouter network error: ${e.message}`))));
    if (sig) { if (sig.aborted) return onAbort(); sig.addEventListener('abort', onAbort, { once: true }); }
    if (localSignal) { if (localSignal.aborted) return onSuperseded(); localSignal.addEventListener('abort', onSuperseded, { once: true }); }
    req.write(body); req.end();
  });
}

/* One agent call, with the output budget fitted to the model: never ask a model
   for more output than it can emit, or than fits beside the prompt. */
async function chat({ model, system, user, images = [], maxTokens = 12000, effort = 'medium', temperature = 0.3, onStream, onRetry, budgetMs = 12 * 60000, signal }) {
  const m = catalogue.byId(model) || { context: 128000, maxOut: 16384 };
  const inTok = tokensOf(system) + tokensOf(user) + images.length * 1200;
  const room = m.context - inTok - 2000;
  if (room < 1500) throw Object.assign(new Error(`Prompt (~${inTok.toLocaleString()} tokens) does not fit ${model}'s ${m.context.toLocaleString()}-token window`), { permanent: true });
  const out = Math.max(1500, Math.min(maxTokens, m.maxOut || maxTokens, room));
  const content = images.length ? [{ type: 'text', text: user }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] : user;
  const messages = [{ role: 'system', content: system }, { role: 'user', content }];
  const started = Date.now();
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    cancel.throwIfCancelled('a model call');
    const left = budgetMs - (Date.now() - started);
    if (left < 30000) break;
    try {
      const r = await streamOnce({ model, messages, maxTokens: out, effort, temperature, onStream, deadline: Math.min(DEADLINE_MS, left), localSignal: signal });
      return { ...r, model, ms: Date.now() - started, usage: r.usage || { in: inTok, out: tokensOf(r.text), cost: 0, estimated: true } };
    } catch (e) {
      lastErr = e;
      if (e.cancelled || e.permanent || !TRANSIENT.test(e.message)) throw e;
      if (onRetry) onRetry(attempt + 1, e.message);
      await new Promise(r => setTimeout(r, 3000 * Math.pow(2, attempt)));
    }
  }
  throw lastErr || new Error('Model call exceeded its time budget');
}

/* ---- JSON out of a model ------------------------------------------------------
   Models wrap JSON in fences, add a sentence before it, or run out of tokens
   halfway through an array. This recovers the object in all three cases: strip
   fences, take the outermost {...}, and if it will not parse, close whatever
   strings/arrays/objects were left open and drop the dangling fragment. A
   truncated analysis with 14 of 16 findings is useful; an exception is not. */
function parseJSON(text) {
  if (!text) return null;
  let s = String(text);
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  if (fenced && fenced[1].includes('{')) s = fenced[1];
  const i = s.indexOf('{');
  if (i < 0) return null;
  s = s.slice(i);
  try { return JSON.parse(s); } catch { /* repair below */ }
  const last = s.lastIndexOf('}');
  if (last > 0) { try { return JSON.parse(s.slice(0, last + 1)); } catch { /* keep going */ } }
  return repair(s);
}
function repair(s) {
  const stack = []; let inStr = false, esc = false, lastSafe = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') { stack.pop(); lastSafe = i + 1; }
    else if (c === ',') lastSafe = i;
  }
  let t = s.slice(0, lastSafe).replace(/,\s*$/, '');
  // Re-derive what is still open at the cut point and close it.
  const st = []; inStr = false; esc = false;
  for (const c of t) {
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') st.push('}'); else if (c === '[') st.push(']'); else if (c === '}' || c === ']') st.pop();
  }
  t = t.replace(/,\s*$/, '') + st.reverse().join('');
  try { const o = JSON.parse(t.replace(/,(\s*[}\]])/g, '$1')); o.__repaired = true; return o; } catch { return null; }
}

module.exports = { chat, parseJSON, tokensOf };
