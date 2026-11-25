// The model client — every agent call goes through here, on either provider.
//
// OpenRouter and Anthropic both stream (SSE), so a long design analysis keeps
// bytes flowing and can never be killed by a total-duration timeout; an IDLE
// timer detects a genuinely dead socket instead. Transient failures (network,
// 429, 5xx, overloaded) are retried with backoff; permanent ones (bad key,
// unknown model, context overflow) fail immediately with the provider's own
// message. Every call reports its cost — OpenRouter returns it when asked;
// Anthropic's is computed from its published per-token price — so each agent
// row in the dashboard shows what it spent.
//
// Images matter more here than in the sibling apps: this is a DESIGN tool, and
// an agent judging typography or a section transition is shown the screenshots
// alongside the measurements. Both providers take them, in different shapes.
const https = require('https');
const config = require('./config');
const catalogue = require('./catalogue');
const cancel = require('./cancel');
const online = require('./online');

const IDLE_MS = 180000, DEADLINE_MS = 1200000;
const TRANSIENT = /network|timeout|timed out|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|rate.?limit|429|overloaded|capacity|temporarily|502|503|504|internal server error|upstream|no endpoints|provider returned error/i;

const tokensOf = s => Math.ceil(String(s || '').length / 3.3);
const noTemperature = new Set();      // model ids that rejected `temperature`
const providerOf = model => (catalogue.byId(model) || {}).provider || (/^claude-/.test(model) ? 'anthropic' : 'openrouter');

// A data: URL or an https URL, as each provider wants it.
function imagePart(url, provider) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(url);
  if (provider === 'anthropic') {
    return m ? { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }
             : { type: 'image', source: { type: 'url', url } };
  }
  return { type: 'image_url', image_url: { url } };
}

function streamOnce({ model, system, user, images, maxTokens, effort, temperature, onStream, deadline, localSignal }) {
  if (noTemperature.has(model)) temperature = null;
  const provider = providerOf(model);
  const key = config.get(provider === 'anthropic' ? 'anthropic_key' : 'openrouter_key');
  if (!key) return Promise.reject(Object.assign(new Error(provider === 'anthropic'
    ? 'No Anthropic API key — add it in Settings, or switch this agent back to OpenRouter in the Models panel.'
    : 'No OpenRouter API key — add it in Settings (or import it from your other fourdm apps).'), { permanent: true }));
  const m = catalogue.byId(model);

  const parts = images.length ? [{ type: 'text', text: user }, ...images.map(u => imagePart(u, provider))] : user;
  const host = provider === 'anthropic' ? 'api.anthropic.com' : 'openrouter.ai';
  const path = provider === 'anthropic' ? '/v1/messages' : '/api/v1/chat/completions';
  const body = provider === 'anthropic'
    ? JSON.stringify({
        model, system, max_tokens: maxTokens, stream: true,
        messages: [{ role: 'user', content: images.length ? parts : [{ type: 'text', text: user }] }],
        // Opus 5.5 defaults to medium and thinks whatever it is set to; say so.
        ...(effort ? { output_config: { effort } } : {}),
        ...((m ? m.temperature !== false : true) && temperature != null ? { temperature } : {})
      })
    : JSON.stringify({
        model, messages: [{ role: 'system', content: system }, { role: 'user', content: parts }],
        max_tokens: maxTokens, stream: true, usage: { include: true },
        ...(effort ? { reasoning: { effort } } : {}),
        ...((m ? m.temperature : true) && temperature != null ? { temperature } : {}),
        // Last-resort safety net: if a prompt still overflows a model's window,
        // OpenRouter compresses the middle rather than failing the call.
        transforms: ['middle-out']
      });
  const headers = provider === 'anthropic'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Accept: 'text/event-stream' }
    : { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        Accept: 'text/event-stream', 'HTTP-Referer': 'http://localhost:4970', 'X-Title': 'Aesthetic+' };

  const sim = online.simulatedFailure(`the ${provider} call`);
  if (sim) return Promise.reject(sim);

  return new Promise((resolve, reject) => {
    let text = '', finish = null, usage = null, settled = false, idle;
    const sig = cancel.signal();
    const done = (err, val) => {
      if (settled) return; settled = true;
      clearTimeout(idle); clearTimeout(dl);
      if (sig) sig.removeEventListener('abort', onAbort);
      if (localSignal) localSignal.removeEventListener('abort', onSuperseded);
      err ? reject(err) : resolve(val);
    };
    const onSuperseded = () => { req.destroy(); done(Object.assign(new Error('superseded by a faster model'), { superseded: true, permanent: true })); };
    const finishOk = () => done(null, { text, finish, usage, truncated: finish === 'length' || finish === 'max_tokens' });
    const bump = () => { clearTimeout(idle); idle = setTimeout(() => { req.destroy(); text ? finishOk() : done(new Error(`${provider}: stream idle timeout`)); }, IDLE_MS); };
    const dl = setTimeout(() => { req.destroy(); text ? done(null, { text, finish: 'length', usage, truncated: true }) : done(new Error(`${provider}: call deadline reached`)); }, deadline || DEADLINE_MS);
    const onAbort = () => { req.destroy(); done(Object.assign(new Error('Stopped by the user'), { cancelled: true, permanent: true })); };

    const req = https.request({ hostname: host, path, method: 'POST', headers }, res => {
      res.setEncoding('utf8'); bump();
      if (res.statusCode !== 200) {
        let err = ''; res.on('data', d => { err += d; });
        res.on('end', () => {
          let msg = `HTTP ${res.statusCode}`;
          try { const j = JSON.parse(err); msg = (j.error && (j.error.message || j.error.type)) || msg; } catch { /* keep */ }
          const auth = res.statusCode === 401 || /authentication|user not found|invalid api key|invalid x-api-key|no auth/i.test(msg);
          // Newest Anthropic models reject `temperature` outright. Remember
          // that for this model and let the caller retry immediately — losing a
          // whole agent to a deprecated parameter is not an acceptable answer.
          if (/temperature`? is deprecated|unexpected.*temperature|temperature.*not supported/i.test(msg)) {
            noTemperature.add(model);
            return done(Object.assign(new Error(`${provider}: ${msg} — retrying without it`), { retryWithoutTemperature: true }));
          }
          /* Out of credit is not a hiccup: retrying it only adds minutes. It
             stops the call at once and says where to fix it. */
          const billing = res.statusCode === 402 || /credit balance is too low|insufficient (credits|balance|funds)|purchase credits|billing/i.test(msg);
          const e = new Error(auth
            ? `${provider} rejected the API key (HTTP ${res.statusCode}: ${msg}) — paste a working key in Settings`
            : billing
              ? `${provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'} account is out of credit — top it up (${provider === 'anthropic' ? 'console.anthropic.com → Plans & Billing' : 'openrouter.ai/settings/credits'}) or switch this agent to the other provider in the Models panel`
              : `${provider}: ${msg}`);
          e.permanent = auth || billing || ([400, 403, 404].includes(res.statusCode) && !TRANSIENT.test(msg));
          if (billing) e.billing = true;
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
            if (provider === 'anthropic') {
              if (j.type === 'message_start' && j.message && j.message.usage) usage = { in: j.message.usage.input_tokens || 0, out: 0, cost: 0 };
              else if (j.type === 'content_block_delta' && j.delta && (j.delta.text || j.delta.partial_json)) {
                text += j.delta.text || '';
                if (onStream) { try { onStream(text.length); } catch { /* UI only */ } }
              } else if (j.type === 'message_delta') {
                if (j.delta && j.delta.stop_reason) finish = j.delta.stop_reason;
                if (j.usage) usage = { in: (usage || {}).in || 0, out: j.usage.output_tokens || 0, cost: 0 };
              } else if (j.type === 'message_stop') return finishOk();
              else if (j.type === 'error') { if (!text) return done(new Error(`anthropic: ${(j.error || {}).message || 'stream error'}`)); }
              continue;
            }
            if (j.error) { if (!text) return done(new Error(`OpenRouter: ${j.error.message || j.error.type}`)); continue; }
            if (j.usage) usage = { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0, cost: j.usage.cost || 0 };
            const c = j.choices && j.choices[0];
            if (c && c.delta && c.delta.content) { text += c.delta.content; if (onStream) { try { onStream(text.length); } catch { /* UI only */ } } }
            if (c && c.finish_reason) finish = c.finish_reason;
          } catch { /* partial frame */ }
        }
      });
      res.on('end', () => (text ? finishOk() : done(new Error(`${provider}: empty response`))));
      res.on('error', e => (text ? finishOk() : done(new Error(`${provider} network error: ${e.message}`))));
    });
    req.on('error', e => (text ? finishOk() : done(new Error(`${provider} network error: ${e.message}`))));
    if (sig) { if (sig.aborted) return onAbort(); sig.addEventListener('abort', onAbort, { once: true }); }
    if (localSignal) { if (localSignal.aborted) return onSuperseded(); localSignal.addEventListener('abort', onSuperseded, { once: true }); }
    req.write(body); req.end();
  });
}

/* One agent call, with the output budget fitted to the model: never ask a model
   for more output than it can emit, or than fits beside the prompt. */
async function chat({ model, system, user, images = [], maxTokens = 16000, effort = 'medium', temperature = 0.4, onStream, onRetry, budgetMs = 14 * 60000, signal }) {
  const m = catalogue.byId(model) || { context: 200000, maxOut: 32000, usd: [0, 0], vision: false };
  const pics = (m.vision === false ? [] : images).slice(0, 12);
  const inTok = tokensOf(system) + tokensOf(user) + pics.length * 1500;
  const room = m.context - inTok - 2000;
  if (room < 1500) throw Object.assign(new Error(`Prompt (~${inTok.toLocaleString()} tokens) does not fit ${model}'s ${m.context.toLocaleString()}-token window`), { permanent: true });
  /* Room to THINK as well as to answer. On Claude Opus 5.5 thinking is always
     on, and on OpenRouter's reasoning models (Kimi K3 at "high") the reasoning
     is spent from the same max_tokens as the reply — so a ceiling sized for
     the answer alone ran out mid-answer every time and the reply was cut. A
     ceiling is not a charge: only the tokens produced are billed. */
  const THINK = { low: 6000, medium: 16000, high: 28000, xhigh: 40000, max: 56000 };
  const out = Math.max(1500, Math.min(maxTokens + (THINK[effort] || 16000), m.maxOut || 64000, room));
  const started = Date.now();
  // Time spent waiting for the network is not time the model was given. Without
  // this, a two-minute outage silently eats two minutes of the agent's budget
  // and the call is cut short for a reason that has nothing to do with it.
  let offlineMs = 0;
  let lastErr;
  let tempRetried = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    cancel.throwIfCancelled('a model call');
    const left = budgetMs - (Date.now() - started - offlineMs);
    if (left < 30000) break;
    try {
      const r = await streamOnce({ model, system, user, images: pics, maxTokens: out, effort, temperature, onStream, deadline: Math.min(DEADLINE_MS, left), localSignal: signal });
      const usage = r.usage || { in: inTok, out: tokensOf(r.text), cost: 0, estimated: true };
      // Anthropic does not price the call for us; OpenRouter does.
      if (!usage.cost && m.usd) usage.cost = (m.usd[0] * (usage.in || 0) + m.usd[1] * (usage.out || 0)) / 1e6;
      return { ...r, usage, model, provider: providerOf(model), images: pics.length,
        ms: Date.now() - started, offlineMs: offlineMs || undefined };
    } catch (e) {
      lastErr = e;
      // The model told us which parameter it will not take; `noTemperature`
      // is already set, so the next attempt is the same call without it.
      // A model the catalogue did not know refuses temperature: it is resent
      // without it at once. Not a failure, so not reported as a retry.
      if (e.retryWithoutTemperature && !tempRetried) { tempRetried = true; attempt--; continue; }
      if (e.cancelled || e.permanent) throw e;

      /* A dropped connection is not a failed call. If the machine cannot reach
         the internet at all, WAIT for it — the attempt is not counted, the
         waiting is not billed against the agent's budget, and the same request
         goes out again the moment the network is back. Only when the network
         is demonstrably fine is this treated as the provider's problem. */
      if (online.looksLikeNetwork(e) && !(await online.check({ force: true }))) {
        attempt--;                                    // an outage costs no attempt
        offlineMs += await online.waitForNetwork({
          onLog: (t, k) => { if (onRetry) onRetry(0, t); else if (k === 'warn') console.warn(t); },
          where: `the ${providerOf(model)} call for ${model}`,
          signal
        });
        continue;
      }

      if (!TRANSIENT.test(e.message)) throw e;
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
   strings/arrays/objects were left open and drop the dangling fragment. Four of
   six design options are useful; an exception is not. */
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
  let inStr = false, esc = false, lastSafe = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '}' || c === ']') lastSafe = i + 1;
    else if (c === ',') lastSafe = i;
  }
  let t = s.slice(0, lastSafe).replace(/,\s*$/, '');
  const st = []; inStr = false; esc = false;
  for (const c of t) {
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') st.push('}'); else if (c === '[') st.push(']'); else if (c === '}' || c === ']') st.pop();
  }
  t = t.replace(/,\s*$/, '') + st.reverse().join('');
  try { const o = JSON.parse(t.replace(/,(\s*[}\]])/g, '$1')); o.__repaired = true; return o; } catch { return null; }
}

module.exports = { chat, parseJSON, tokensOf, providerOf };
