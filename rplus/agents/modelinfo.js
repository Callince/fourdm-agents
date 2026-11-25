// Per-model context limits, read from the provider rather than guessed.
//
// The roster is deliberately uniform on context (all 1M+), but output ceilings
// differ by a factor of seven — DeepSeek V4 Pro allows 384k completion tokens
// and GLM-5.3 allows 131k. The daily execution map is exactly the deliverable
// that hits a ceiling, so budgeting every call against the real numbers is what
// stops it from being silently truncated.
//
// OpenRouter's catalogue is fetched once, cached for six hours, and used to
// budget every call. A conservative fallback table covers the case where the
// catalogue cannot be reached.
const https = require('https');

// Read from OpenRouter's live catalogue on 2026-09-03; used only if the
// catalogue is unreachable at run time.
const FALLBACK = {
  'deepseek/deepseek-v4-pro': { context: 1048576, maxOutput: 384000 },
  'minimax/minimax-m3':       { context: 1048576, maxOutput: 512000 },
  'z-ai/glm-5.3':             { context: 1310720, maxOutput: 131072 },
  'qwen/qwen3.8-max':         { context: 1000000, maxOutput: 131072 },
  'moonshotai/kimi-k3':       { context: 1048576, maxOutput: 943718 },
  'claude-opus-5':            { context: 1000000, maxOutput: 128000 }
};
const DEFAULT_LIMITS = { context: 200000, maxOutput: 32000 };   // safest assumption

let cache = null;          // { [modelId]: {context, maxOutput} }
let fetchedAt = 0;
const TTL_MS = 6 * 60 * 60 * 1000;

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
            const max = Number(m.top_provider && m.top_provider.max_completion_tokens) || 0;
            if (ctx) out[m.id] = { context: ctx, maxOutput: max || Math.min(32000, Math.floor(ctx / 4)) };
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
  if (!id.includes('/')) return FALLBACK[id] || { context: 200000, maxOutput: 32000 };
  if (!cache || Date.now() - fetchedAt > TTL_MS) {
    const fresh = await fetchCatalogue();
    if (fresh) { cache = fresh; fetchedAt = Date.now(); }
  }
  return (cache && cache[id]) || FALLBACK[id] || DEFAULT_LIMITS;
}

// Synchronous best-effort (cache or fallback) for code paths that cannot await.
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

module.exports = { limitsFor, limitsSync, tokensOf, charsFor, FALLBACK, DEFAULT_LIMITS };
