// Per-model context limits, read from the provider rather than guessed.
//
// The models in the roster differ enormously — DeepSeek-R1 caps at 64k total
// context and 16k output, Qwen3 allows only 8k output, GLM-4.6 allows 205k
// context, Llama 4 Maverick 1M. Sending one fixed prompt size to all of them is
// what produced "maximum context length is 64000 tokens ... you requested 68021".
//
// So we fetch OpenRouter's model catalogue once, cache it, and budget every call
// against the real numbers. A conservative fallback table covers the case where
// the catalogue can't be reached.
const https = require('https');

// Deliberately conservative fallbacks (used only if the catalogue is unreachable).
const FALLBACK = {
  'deepseek/deepseek-v4-pro':    { context: 1048576, maxOutput: 32000 },
  'moonshotai/kimi-k2':          { context: 131072,  maxOutput: 32000 },
  'qwen/qwen3.7-max':            { context: 1000000, maxOutput: 32000 },
  'z-ai/glm-4.6':                { context: 204800,  maxOutput: 32000 },
  'meta-llama/llama-4-maverick': { context: 1048576, maxOutput: 16384 },
  'claude-opus-5':               { context: 200000,  maxOutput: 32000 }
};
const DEFAULT_LIMITS = { context: 64000, maxOutput: 8192 };   // safest assumption

let cache = null;          // { [modelId]: {context, maxOutput} }
let fetchedAt = 0;
const TTL_MS = 6 * 60 * 60 * 1000;   // re-read the catalogue every 6 hours

function fetchCatalogue() {
  return new Promise((resolve) => {
    const req = https.get('https://openrouter.ai/api/v1/models', { timeout: 15000 }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const out = {};
          for (const m of JSON.parse(d).data || []) {
            const ctx = Number(m.context_length) || 0;
            const out_ = Number(m.top_provider && m.top_provider.max_completion_tokens) || 0;
            if (ctx) out[m.id] = { context: ctx, maxOutput: out_ || Math.min(16000, Math.floor(ctx / 4)) };
          }
          resolve(Object.keys(out).length ? out : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

// Limits for one model id. Never throws; always returns usable numbers.
async function limitsFor(modelId) {
  const id = String(modelId || '');
  // Anthropic ids aren't in the OpenRouter catalogue.
  if (!id.includes('/')) return FALLBACK[id] || { context: 200000, maxOutput: 32000 };
  if (!cache || Date.now() - fetchedAt > TTL_MS) {
    const fresh = await fetchCatalogue();
    if (fresh) { cache = fresh; fetchedAt = Date.now(); }
  }
  return (cache && cache[id]) || FALLBACK[id] || DEFAULT_LIMITS;
}

// Synchronous best-effort (cache or fallback) for code paths that can't await.
const limitsSync = (modelId) => {
  const id = String(modelId || '');
  if (!id.includes('/')) return FALLBACK[id] || { context: 200000, maxOutput: 32000 };
  return (cache && cache[id]) || FALLBACK[id] || DEFAULT_LIMITS;
};

// Token estimate from characters. Deliberately pessimistic (÷3.2 rather than the
// usual ÷4) so we under-fill rather than overflow — an overflow is a hard error,
// a slightly smaller prompt is not.
const tokensOf = s => Math.ceil(String(s || '').length / 3.2);
const charsFor = tokens => Math.max(0, Math.floor(tokens * 3.2));

// Is this OpenRouter model still listed? true / false, or null while the catalogue is unknown.
const isListed = (modelId) => (cache ? !!cache[String(modelId || '')] : null);
// Read the catalogue at start-up (and every 6 h after), so a retired model is caught before a run.
const warm = () => limitsFor('openrouter/warm').catch(() => {});
warm(); setInterval(warm, TTL_MS).unref();

module.exports = { limitsFor, limitsSync, tokensOf, charsFor, isListed, FALLBACK, DEFAULT_LIMITS };
