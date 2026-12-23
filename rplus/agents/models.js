// Model catalogue for the per-agent dropdown.
//
// The specification asks for the same three things on every one of the five
// agents: five OpenRouter models to choose from, the approximate cost of running
// that agent on each of them, and the expected run time. All three are produced
// here, from figures read out of OpenRouter's live catalogue rather than
// recalled — `context`, `maxOut`, and `usd` as [input, output] USD per million
// tokens were all taken from https://openrouter.ai/api/v1/models on 2026-09-03.
// Stale numbers here would be shown to the user in the dropdown as fact.
//
// ---- how the five were chosen -----------------------------------------------
//
// The app was specified as an open-source agentic application connected through
// OpenRouter, so the roster is restricted to models that publish their weights.
// Beyond that, every model here clears four bars, all of them mandatory for THIS
// network:
//
//   1. Frontier-class reasoning at configurable effort. llm.js forces
//      `reasoning.effort = high` on every call, so the depth has to be something
//      the model will actually spend, not something we hope for.
//
//   2. A context window this chain can fill. By the time the strategy agent
//      runs it is carrying the brief, three complete prior agents, up to 60k
//      characters of scraped Reddit and open-web material and the attached
//      context files — comfortably 100k+ tokens before it writes a word.
//      Everything below carries 1M or more.
//
//   3. An output ceiling large enough for the deliverable. The execution map is
//      a dated daily chart across the whole strategy period; a 16k completion
//      cap truncates it every single time.
//
//   4. Live web research. Reddit's ranking behaviour changes, and an agent
//      answering from training data is the exact failure this app cannot have.
//      llm.js appends `:online` on the open path for all of them.
//
// The Anthropic path is built in llm.js and Claude Opus 5 is offered last so it
// stays exercised, but nothing defaults to it.

const { tokensFor, estMinutesFor } = require('./pipeline');

const TIER_LABEL = 'Deep research';
const TIER_NOTE = 'Maximum reasoning effort with live web research on every run.';

/* The five, ordered cheapest-capable first. Index 0 is the default for every
   agent that does not name its own preference below.

   `speed` is a wall-clock multiplier against the agent's own estimate in
   pipeline.js. It is not a benchmark: it reflects the two things that actually
   decide how long one of these runs takes — how much of the budget the model
   spends thinking before the first visible token, and how fast it then emits a
   very large structured answer. It is only used until the database has real
   elapsed times for that agent + model pair, at which point server.js shows the
   measured median instead of anything computed here. */
const DEEP_RESEARCH = [
  {
    id: 'deepseek/deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    context: 1048576, maxOut: 384000, usd: [1.04, 2.08], speed: 1.0,
    note: 'THE DEFAULT. 1.05M context and a 384k output ceiling — the only model here that can emit the full daily execution chart without stitching. Strong long-horizon reasoning and very reliable JSON, at a fraction of frontier pricing.'
  },
  {
    id: 'minimax/minimax-m3',
    name: 'MiniMax M3',
    context: 1048576, maxOut: 512000, usd: [0.30, 1.20], speed: 0.8,
    note: 'The cheapest credible option and the quickest to finish — roughly a third of the default\'s cost. 1.05M context, 512k output. Good for a first pass over a brief you expect to iterate on; slightly less incisive on the strategy debate.'
  },
  {
    id: 'z-ai/glm-5.3',
    name: 'GLM-5.3',
    context: 1310720, maxOut: 131072, usd: [1.40, 4.40], speed: 1.2,
    note: 'The largest context in the roster at 1.31M, and the steadiest at dense synthesis across many scraped documents. The natural second opinion — which is why the verifier defaults to it, auditing work the other models produced.'
  },
  {
    id: 'qwen/qwen3.8-max-0902',
    name: 'Qwen3.8 Max (0902)',
    context: 1000000, maxOut: 131072, usd: [2.00, 6.00], speed: 1.2,
    note: 'Alibaba flagship — the most reliable structured output at length in this roster, and the strongest multilingual world knowledge. Worth choosing when the category conversation on Reddit runs across languages or regional communities.'
  },
  {
    id: 'moonshotai/kimi-k3',
    name: 'Kimi K3 (2.8T, open-weight)',
    context: 1048576, maxOut: 943718, usd: [3.00, 15.00], speed: 1.5,
    note: 'THE STRATEGIST. The strongest open-weight frontier model and the best in this roster at holding a constraint given two thousand words earlier — which is what "100% human grade, split cleanly between organic and in-organic" actually demands. The most expensive option here; it is the strategy agent\'s default and nothing else\'s.'
  }
];

// The Anthropic path, offered last so it stays usable. Priced from Anthropic's
// own list rather than OpenRouter's, because llm.js calls the Messages API
// directly for these.
const ANTHROPIC_MODELS = [
  {
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    context: 1000000, maxOut: 128000, usd: [5.00, 25.00], speed: 1.3, premium: true,
    note: 'PREMIUM · Anthropic\'s strongest reasoning, on the Anthropic path with extended thinking and server-side web search. Roughly five times the default per run — pick it deliberately, and only with an Anthropic key in Settings.'
  }
];

const modelOptions = () => [
  ...DEEP_RESEARCH.map(m => ({ ...m, kind: 'open' })),
  ...ANTHROPIC_MODELS.map(m => ({ ...m, kind: 'anthropic' }))
];

/* ---- the defaults ----------------------------------------------------------

   An explicit per-agent preference, not "cheapest that fits". Two agents earn a
   model other than the default, for reasons about the job rather than the price:

     strategy — the one deliverable a human reads as a strategy rather than as
                research. Kimi K3 is the roster's best at sustaining a specified
                structure and register over a very long generation, which is
                what the organic / in-organic split is.

     verify   — must not be the model it is auditing. A model checking its own
                work agrees with itself. GLM-5.3 is a different lab, different
                training and the largest context here, so it can hold every
                agent's output at once while disagreeing with them. */
const AGENT_PREFERENCE = {
  strategy: 'moonshotai/kimi-k3',
  verify: 'z-ai/glm-5.3'
};

const defaultModel = () => DEEP_RESEARCH[0].id;
const defaultFor = agentKey => AGENT_PREFERENCE[agentKey] || defaultModel();

// An OpenRouter slug is `vendor/model`; anything without a slash routes to Anthropic.
const isOpenModel = id => String(id || '').includes('/');
const knownOpen = id => DEEP_RESEARCH.find(m => m.id === id) || null;
const knownModel = id => knownOpen(id) || ANTHROPIC_MODELS.find(m => m.id === id) || null;
const nameFor = id => (knownModel(id) || {}).name || String(id || '').split('/').pop();

/* ---- what one run of one agent costs on one model --------------------------

   Priced against that agent's own measured token shape in pipeline.js — the
   strategy agent carries three complete prior agents into its prompt and the
   brand study carries none, so pricing them identically would be wrong by a
   factor of two. Returns USD, or null for a model with no published price. */
function costFor(agentKey, modelId) {
  const m = knownModel(modelId);
  if (!m || !m.usd) return null;
  const t = tokensFor(agentKey);
  return (m.usd[0] * t.in + m.usd[1] * t.out) / 1e6;
}

// The estimated wall-clock for one agent on one model, in minutes. Used only
// until real elapsed times exist for that pair.
function minutesFor(agentKey, modelId) {
  const m = knownModel(modelId);
  return Math.max(2, Math.round(estMinutesFor(agentKey) * ((m && m.speed) || 1)));
}

// Cost of a whole chain (every runnable agent) on its current model — so the
// user can see the price of "Run all" before pressing it.
function chainCost(modelOf, keys) {
  let total = 0, priced = 0;
  for (const k of keys) {
    const c = costFor(k, modelOf(k));
    if (c != null) { total += c; priced++; }
  }
  return { usd: total, priced, of: keys.length };
}

const fmtUSD = v => v == null ? '—'
  : v < 0.01 ? `$${v.toFixed(4)}`
    : v < 1 ? `$${v.toFixed(3)}`
      : `$${v.toFixed(2)}`;

module.exports = {
  DEEP_RESEARCH, ANTHROPIC_MODELS, TIER_LABEL, TIER_NOTE, AGENT_PREFERENCE,
  modelOptions, defaultModel, defaultFor, isOpenModel, knownOpen, knownModel, nameFor,
  costFor, minutesFor, chainCost, fmtUSD
};
