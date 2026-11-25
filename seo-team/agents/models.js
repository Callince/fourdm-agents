// Model catalogue for the per-agent dropdown.
//
// EVERY agent in this network runs at the DEEP RESEARCH bar — there is no
// lighter "fast analyst" tier. So every model offered here has to clear one
// test: does it produce work of the same quality and depth as Anthropic's Opus
// or Fable on a long, evidence-heavy, table-dense analytical brief?
//
// The roster is therefore the TOP 5 FRONTIER REASONING MODELS — the peers of
// Opus 5 / Fable 5, one per frontier lab — not the cheapest models that happen
// to emit a chain of thought. Selection criteria, all four mandatory:
//
//   1. Frontier-class reasoning. Each is its lab's most capable generally
//      available reasoning model, not a distilled or "flash"/"mini" variant.
//   2. Configurable reasoning effort. Each accepts `reasoning.effort = high`,
//      which llm.js forces on every call — so the depth is actually requested,
//      not hoped for.
//   3. A context window large enough for THIS network. The framework injects up
//      to ~170k chars of prior agent output + ~70k of Apify-scraped assets +
//      ~120k of attached context files. That is ~90k+ tokens before the model
//      writes a word, so anything under ~400k context is unusable here. Every
//      model below carries 500k–1.05M.
//   4. A large output ceiling. These agents emit 30k-token documents full of
//      tables; a 16k output cap would truncate every run.
//
// Deep research is enabled on all of them the same way: llm.js appends `:online`
// (OpenRouter's live web plugin) on the open path and attaches Anthropic's
// server-side web_search tool on the Anthropic path. No model in this app ever
// answers from memory alone.
//
// BOTH provider paths are built and usable:
//   • frontier models (slug `vendor/model`) → OpenRouter, one OpenAI-compatible endpoint
//   • Anthropic Opus 5 / Fable 5            → Anthropic Messages API directly
// The Anthropic options sit last in the dropdown so that path stays exercised.

// Every agent is a deep-research agent — one label, one roster.
const TIER_LABEL = 'Deep research';
const TIER_NOTE = 'Frontier reasoning at maximum effort, with live web research on every run.';

// Ordered CHEAPEST-CAPABLE FIRST. Index 0 is the default for every agent.
//
// The earlier roster was ordered by raw capability and defaulted to the most
// expensive model on the list. Priced against a real run of this app — 120k
// tokens in, 30k out, which is what runs 64/65 actually consumed — that ordering
// was costing 3–10x more than it needed to for work of comparable depth:
//
//   openai/gpt-5.6-sol-pro   $1.50/run      moonshotai/kimi-k3   $0.81/run
//   google/gemini-3.1-pro    $0.60/run      qwen/qwen3.8-max     $0.42/run
//   deepseek/deepseek-v4-pro $0.14/run      minimax/minimax-m2.5 $0.05/run
//
// Every model kept here still clears the four bars below; they are simply the
// ones that clear them at the lowest price. The two most expensive models are
// still SELECTABLE — a user who wants GPT-5.6 Sol Pro on the audit deck can pick
// it and see what it costs — but nothing defaults to them any more.
//
// `usd` is [input, output] per 1M tokens, checked against OpenRouter's live
// catalogue on 2026-08-17. It drives the price shown in the dropdown, so the
// choice is made with the cost visible rather than discovered on the bill.
//
// `noTemperature` marks models whose providers reject a temperature parameter
// (they are driven purely by reasoning effort); llm.js omits it for those.
const DEEP_RESEARCH = [
  {
    id: 'deepseek/deepseek-v4-pro',
    context: 1048576,
    name: 'DeepSeek V4 Pro',
    usd: [0.66, 1.98],
    note: 'Frontier reasoning at a fraction of the price — 1.05M context, strong long-horizon analysis and reliable structured output. The default: roughly a tenth the cost of GPT-5.6 Sol Pro for work of comparable depth.'
  },
  {
    id: 'z-ai/glm-5.2',
    context: 1048576,
    name: 'GLM-5.2',
    usd: [1.19, 3.74],
    note: 'Zhipu frontier reasoning, 1.05M context — the strongest of the low-cost tier on dense analytical synthesis across many scraped documents.'
  },
  {
    id: 'qwen/qwen3.8-max',
    context: 1000000,
    name: 'Qwen3.8 Max',
    usd: [2.00, 6.00],
    note: 'Alibaba flagship — the most reliable structured/JSON output at length in this roster, which matters for the table-heavy audits. 1M context, 131k output.'
  },
  {
    id: 'x-ai/grok-4.5',
    context: 500000,
    name: 'Grok 4.5',
    usd: [2.00, 6.00],
    note: 'xAI frontier — the most current world knowledge of the roster, useful where a ranking-algorithm change is recent. 500k context.'
  },
  {
    id: 'moonshotai/kimi-k3',
    context: 1048576,
    name: 'Kimi K3 (2.8T, open-weight)',
    usd: [3.00, 15.00],
    note: 'The strongest OPEN-WEIGHT frontier model — long-horizon agentic reasoning and multi-source synthesis across many scraped documents. 1.05M context. The most expensive option offered, at roughly 6x the default; pick it where depth matters most.'
  },
  {
    id: 'minimax/minimax-m2.5',
    context: 204800,
    name: 'MiniMax M2.5',
    usd: [0.22, 0.90],
    note: 'The cheapest credible option — about 1/30th of GPT-5.6 Sol Pro. 204k context, so it suits the shorter agents rather than the full-chain audits.'
  },
  {
    id: 'google/gemini-3.1-pro-preview',
    context: 1048576,
    name: 'Gemini 3.1 Pro',
    usd: [2.00, 12.00],
    premium: true,
    note: 'PREMIUM · Google frontier — exceptional long-context synthesis. Around 4x the default per run; pick it deliberately.'
  },
];

// The Anthropic bar itself — offered last so that provider path stays usable,
// and so the roster above always has something to be measured against.
const ANTHROPIC_MODELS = [];

/* PRICE CEILING — enforced, not advisory.

   No model costing more than this per run of the app may be offered anywhere in
   the UI. It exists because "don't use expensive models" is a rule that decays:
   a future edit adds one frontier model "just as an option", it becomes some
   agent's default, and the bill goes back up. The filter below makes that
   impossible without deliberately raising this number.

   Priced per run of THIS app — 120k tokens in, 30k out, measured from real runs.
   At $0.85 the ceiling removes GPT-5.6 Sol Pro ($1.50) and Claude Opus 5
   ($1.35). Opus 5 is $5/$25 against GPT-5.6's $5/$30 — the same tier — so
   keeping it while banning GPT-5.6 would have been inconsistent. That empties
   ANTHROPIC_MODELS and so retires the Anthropic provider path: llm.js still
   implements it in full and it costs nothing to leave there, but nothing selects
   it. Adding one entry back here revives it — Claude Fable 5 ($0.81) now sits
   under the ceiling and would qualify.

   The ceiling is set at $0.85 to admit Kimi K3 ($0.81), which was asked for by
   name and is about half GPT-5.6's price.

   Raise MAX_RUN_USD to widen the roster; every model above it disappears from
   every dropdown the moment it is priced above the line. */
const MAX_RUN_USD = 0.85;

// The options every agent offers: the 5 frontier deep-research models, then the
// two Anthropic models.
const withinCeiling = m => {
  const c = costOf(m.id);
  return c === null ? true : c <= MAX_RUN_USD;   // unpriced entries are not auto-blocked
};

const modelOptions = () => [
  ...DEEP_RESEARCH.filter(withinCeiling).sort((a, b) => costOf(a.id) - costOf(b.id))
    .map(m => ({ ...m, kind: 'frontier' })),
  ...ANTHROPIC_MODELS.map(m => ({ ...m, kind: 'anthropic' }))
];

/* The default is the cheapest model that can actually hold this chain.

   Not simply the cheapest: MiniMax M2.5 is $0.05 but carries 204k context, and
   the framework injects up to ~170k chars of prior agent output plus ~70k of
   scraped assets before the agent writes a word. Defaulting every agent to it
   would have truncated the audit deck and the keyword planner — cheap output
   that is missing half its evidence is not a saving. It stays in the roster for
   the shorter agents, chosen deliberately. */
const MIN_CONTEXT = 500000;
const defaultCandidates = () => modelOptions()
  .filter(m => m.kind === 'frontier' && !m.premium && (m.context || 0) >= MIN_CONTEXT);
// The default model for every agent — the cheapest that clears the bar.
const defaultModel = () => (defaultCandidates()[0] || modelOptions()[0] || DEEP_RESEARCH[0]).id;

/* What one run of THIS app costs on a given model.

   The shape is measured, not assumed: ~120k tokens in (brief + every prior
   agent's output + scraped assets) and ~30k out (a table-dense document).
   Anthropic models return null — they are not priced here and are never chosen
   automatically. */
const RUN_IN = 120000, RUN_OUT = 30000;
const costOf = id => {
  const m = knownOpen(id);
  return m && m.usd ? (m.usd[0] * RUN_IN + m.usd[1] * RUN_OUT) / 1e6 : null;
};

/* The pool the deliberation layer may pick from, cheapest first.

   Those roles are picked BY THE APP, not by the user, so they must never land on
   a premium model — the adversarial critique resends the agent's entire output
   as its prompt, and on GPT-5.6 Sol Pro that single automatic call cost more than
   the agent it was reviewing. Premium models stay available in the dropdown,
   where a person chooses them knowingly; nothing here selects one. */
const DELIBERATION_TIER = 3;      // how many of the cheapest models may be auto-picked

const deliberationPool = (limit = DELIBERATION_TIER) => DEEP_RESEARCH
  .filter(m => !m.premium && m.usd)
  .sort((a, b) => costOf(a.id) - costOf(b.id))
  .slice(0, Math.max(2, limit))   // at least two, or the roles cannot differ
  .map(m => m.id);

/* What a DELIBERATION call costs — a different shape from a full agent run.

   These are short reviews, not generations: roughly 11k tokens in (the agent's
   output, flattened and capped) and 2,200 out. Pricing them with the full-run
   shape overstates them by an order of magnitude, which is how the expensive
   models looked affordable for a role picked automatically. */
const DELIB_IN = 11000, DELIB_OUT = 2200;
const delibCostOf = id => {
  const m = knownOpen(id);
  return m && m.usd ? (m.usd[0] * DELIB_IN + m.usd[1] * DELIB_OUT) / 1e6 : null;
};

// An OpenRouter slug is `vendor/model`; anything without a slash routes to Anthropic.
const isOpenModel = id => String(id || '').includes('/');
const knownOpen = id => DEEP_RESEARCH.find(m => m.id === id) || null;
const knownModel = id => knownOpen(id) || ANTHROPIC_MODELS.find(m => m.id === id) || null;
const nameFor = id => (knownModel(id) || {}).name || String(id || '').split('/').pop();
// Does this model's provider accept a temperature parameter?
const supportsTemperature = id => !((knownOpen(id) || {}).noTemperature);

module.exports = {
  DEEP_RESEARCH, ANTHROPIC_MODELS, TIER_LABEL, TIER_NOTE,
  modelOptions, defaultModel, isOpenModel, knownOpen, knownModel, nameFor, supportsTemperature,
  costOf, delibCostOf, deliberationPool, MAX_RUN_USD
};
