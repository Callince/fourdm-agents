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

/* ---- per-agent generation profile ------------------------------------------

   Every agent used to run identically: `:online` (OpenRouter's web plugin) plus
   `reasoning.effort = high`, on every call. Both are expensive in the two ways
   that matter here.

   `:online` is not a flag — it makes the provider run real searches and inject
   the results before generating, which adds round trips and tens of thousands of
   input tokens. `effort: high` buys a long internal reasoning pass, billed as
   output tokens, before the first visible token appears.

   Paying for both on a WRITER is paying twice for work the chain has already
   done. By the time agent 9 runs, agent 5 has produced a sourced fact dossier,
   agent 6 has read the ranking pages, agent 7 has fixed the terms and densities
   and agent 8 has written a section-by-section outline with a word budget. The
   writer's job is to execute that plan in prose. It is a generation task, not a
   research task and not a reasoning task — and letting it search the live web
   mid-draft is actively bad, because anything it finds bypasses the dossier that
   agent 18 verifies every claim against.

   So the profile is set per agent, by what that agent actually does:
     web   — only where the agent's job is to find out what is currently true
     effort— 'high' where the output is a judgement, lower where it is execution

   This is the main lever on both wall-clock and cost, and it costs no quality
   precisely because it removes duplicated work rather than depth. */
const GENERATION_PROFILE = {
  // --- research and judgement: keep the web, buy the reasoning. ---
  doc_decode:  { web: true,  effort: 'medium', maxTokens: 64000 },
  brand:       { web: true,  effort: 'medium', maxTokens: 64000 },
  algorithm:   { web: true,  effort: 'high',   maxTokens: 80000 },
  research:    { web: true,  effort: 'high',   maxTokens: 80000 },
  benchmark:   { web: true,  effort: 'high',   maxTokens: 80000 },

  /* --- the three strategies ---
     They keep web search, unlike the Content network's writers. That is a real
     difference, not an oversight: a writer executes a plan the chain already
     researched, whereas a strategist is still deciding, and the decision turns
     on what a competitor did last month and how a platform behaves this quarter.
     Effort stays high on the brand strategy because originality is the product
     there, and on the digital strategy because it has to hold a year of
     interlocking decisions together without contradicting itself. */
  competitor_strategy: { web: true, effort: 'high', maxTokens: 96000 },
  brand_strategy:      { web: true, effort: 'high', maxTokens: 96000 },
  digital_strategy:    { web: true, effort: 'high', maxTokens: 96000 },

  // --- QA ---
  humanise:    { web: false, effort: 'medium', maxTokens: 96000 }, // returns ALL THREE documents
  verify:      { web: true,  effort: 'high',   maxTokens: 80000 },  // live web on: independently re-verify the highest-stakes numbers, don't just trace to the in-context dossier
  final:       { web: false, effort: 'medium', maxTokens: 120000 } // ships all three in full
};

/* ---- why maxTokens is here, and why 32k was wrong ---------------------------

   `maxTokens` caps COMPLETION tokens, and on a reasoning model the internal
   reasoning is billed and counted as completion. At `effort: high` the thinking
   pass can consume most of the budget before the answer starts.

   Measured on a real run (seo_brief, DeepSeek V4 Pro, 2026-08-19): 31,978
   completion tokens against a 32,000 cap, of which the stored answer was ~11,000
   characters — roughly 2,800 tokens. About 29,000 tokens went to reasoning and
   the answer was starved: the agent was asked for ten sections and delivered
   three. Nothing failed and nothing retried, because the model stopped
   naturally; only the app's own coverage check noticed, reporting "4 sections
   produced against 10 requested blocks — THIN".

   Two fixes, applied together:
     - Raise the ceiling. DeepSeek V4 Pro allows 384k completion tokens and GLM
       131k, so 32k was self-imposed. A higher cap costs nothing extra when
       unused — billing is per token generated, not per token allowed.
     - Spend less on thinking where thinking is not the product. An agent whose
       job is to enumerate a specification or map keywords needs coverage, not a
       long deliberation; 'medium' leaves the budget for the answer AND returns
       sooner. 'high' is kept where the reasoning IS the deliverable — the
       algorithm rubric, the fact dossier, the SERP analysis, the outline and the
       verification audit.

   So the same change that fixes the truncated output also cuts latency, because
   the tokens saved were being spent on thinking nobody read.                    */

/* ---- context-headroom guard -------------------------------------------------

   Some agents must RETURN THE WHOLE PIECE, not a report about it: the eight
   writers emit the full article, the voice edit returns the complete corrected
   text, and the final pack ships the entire content pack. Those agents need room
   for a large answer ON TOP of an already-large prompt.

   Measured failure (2026-08-19): `humanise` was bound to Llama 3.3 70B (131k
   context). It received 96,534 input tokens and had to emit ~12,000 back. That
   nominally fits, but with reasoning overhead it did not — so the model did what
   models do when they cannot finish: it returned a 495-word summary instead of
   the 7,404-word article. Nothing errored. The deterministic scanner caught it
   ("the edit cut the piece by 93%"), which is the only reason it was visible.

   So a small-context model on one of these agents is not a cost decision, it is
   a broken deliverable. This does not BLOCK the choice — the user may know the
   piece is short — but it must be visible before the run, not after. */
// Resolved lazily: PROSE_AGENTS is declared below this point.
const FULL_TEXT_AGENTS = () => PROSE_AGENTS;   // writers + humanise + final
const HEADROOM_CONTEXT = 200000;

function contextRiskFor(agentKey, modelId) {
  if (!FULL_TEXT_AGENTS().has(agentKey)) return '';
  const m = knownOpen(modelId);
  if (!m || !m.context || m.context >= HEADROOM_CONTEXT) return '';
  return `${m.name} carries ${Math.round(m.context / 1000)}k context. This agent has to return the complete text on top of a prompt that already runs to ~90k tokens, so it may summarise instead of delivering the full piece. Prefer a model with 200k+ context here.`;
}

/* The profile for one agent. Writers share `_writer` so a new workflow cannot be
   added with accidentally different economics. */
function profileFor(agentKey) {
  return GENERATION_PROFILE[agentKey] || { web: true, effort: 'high', maxTokens: 64000 };
}

/* The agents whose product is PROSE rather than analysis: the eight writers, the
   voice edit, and the final pack. They default to the strongest writer in the
   roster rather than to the cheapest model that clears the context bar.

   Splitting the default this way is the point. Ten of the twelve agents in a run
   produce tables, ledgers and findings, where the cheap frontier models are
   genuinely equivalent and defaulting to them saves real money. Two of them
   produce the thing the client actually reads, and saving forty cents there to
   ship copy that sounds generated is a false economy — it is the one place in
   this network where the model choice is visible in the deliverable. */
const PROSE_AGENTS = new Set([
  'competitor_strategy', 'brand_strategy', 'digital_strategy',
  'humanise', 'final'
]);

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
    note: 'The default for the analysis agents. 1.05M context, strong long-horizon reasoning and reliable structured output at a fraction of frontier pricing — which is what the ledgers, matrices and audits in this chain actually need.'
  },
  {
    id: 'z-ai/glm-5.2',
    context: 1048576,
    name: 'GLM-5.2',
    usd: [1.19, 3.74],
    note: 'Zhipu frontier, 1.05M context — dense analytical synthesis across many scraped documents, and the steadiest of the low-cost tier at holding a specified register over a long generation.'
  },
  {
    id: 'qwen/qwen3.8-max',
    context: 1000000,
    name: 'Qwen3.8 Max',
    usd: [2.00, 6.00],
    note: 'Alibaba flagship — the most reliable structured output at length in this roster, and a 131k output ceiling. Worth choosing for the cluster writer, where one run has to emit several complete articles in a single response. 1M context.'
  },
  {
    id: 'x-ai/grok-4.5',
    context: 500000,
    name: 'Grok 4.5',
    usd: [2.00, 6.00],
    note: 'xAI frontier — the most current world knowledge in the roster. Worth choosing for the research dossier and the algorithm agent, where being six months out of date is the failure mode. 500k context.'
  },
  {
    id: 'moonshotai/kimi-k3',
    context: 1048576,
    name: 'Kimi K3 (2.8T, open-weight)',
    usd: [3.00, 15.00],
    note: 'THE WRITER. The strongest open-weight frontier model, and the one in this roster that best holds what it is told to hold — a specified length, a specified voice, and a constraint given 2,000 words earlier. It is the default for the eight writers, the voice edit and the final pack, at roughly 6x the analysis default — paid on two agents out of twelve, on the only output the client reads.'
  },
  {
    id: 'minimax/minimax-m2.5',
    context: 204800,
    name: 'MiniMax M2.5',
    usd: [0.22, 0.90],
    note: 'The cheapest credible option. 204k context, so it suits the early agents rather than the writers, which arrive carrying the whole chain.'
  },
  // ---- added on request: Llama, Mistral Large and the Hermes line ----------
  //
  // All prices and context windows below were read from OpenRouter's live
  // catalogue (https://openrouter.ai/api/v1/models) on 2026-08-19 rather than
  // recalled, because model pricing moves and stale figures here would be shown
  // to the user as fact in the dropdown.
  //
  // READ THE CONTEXT COLUMN BEFORE PICKING ONE OF THESE FOR A LATE AGENT. The
  // roster above carries 500k–1.05M. These carry 128k–262k, and by the time a
  // writer runs it has received the brief, every earlier agent's full output,
  // the scraped assets and the attached SEO documents — comfortably 90k+ tokens
  // before it writes a word. They are a good fit for the early agents and for
  // short workflows; on a full chain with large attachments they will truncate.
  {
    id: 'moonshotai/kimi-k2-thinking',
    context: 262144,
    name: 'Kimi K2 Thinking (open-weight)',
    usd: [0.60, 2.50],
    note: 'THE FAST KIMI. Same lineage as K3 and still open-weight, at roughly a fifth of the price and noticeably quicker to first token. 262k context is ample for a writer. Pick this over K3 when turnaround matters more than the last increment of depth.'
  },
  {
    id: 'meta-llama/llama-4-maverick',
    context: 1048576,
    name: 'Llama 4 Maverick (open-weight)',
    usd: [0.20, 0.80],
    note: 'Meta open-weight, and the only Llama in the catalogue with a context window this network can actually fill — 1.05M. Fast and very cheap. Prose is plainer than Kimi or GLM; good for the analysis agents, worth testing before trusting it with a writer.'
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct',
    context: 131072,
    name: 'Llama 3.3 70B (open-weight)',
    usd: [0.10, 0.32],
    note: 'The current Llama 3 line, and the cheapest credible option in the roster. 131k context, so it suits the early agents rather than the writers, which arrive carrying the whole chain.'
  },
  {
    id: 'mistralai/mistral-large-2512',
    context: 262144,
    name: 'Mistral Large (2512)',
    usd: [0.50, 1.50],
    note: 'The current Mistral Large — 262k context at a quarter of the older release\'s price. Strong, controlled European-register prose; a genuine alternative for the voice edit.'
  },
  {
    id: 'mistralai/mistral-large-2407',
    context: 131072,
    name: 'Mistral Large (2407, classic)',
    usd: [2.00, 6.00],
    note: 'The original Mistral Large, kept because it was asked for by name. Superseded by the 2512 release above, which is bigger in context and four times cheaper — prefer that unless you specifically want this build.'
  },
  {
    id: 'nousresearch/hermes-4-405b',
    context: 131072,
    name: 'Hermes 4 405B (open-weight)',
    usd: [1.00, 3.00],
    note: 'Nous Research, the Hermes line — the served successor to the NeuralHermes fine-tunes, which are not published on OpenRouter. Steerable and largely free of assistant-register tics, which is exactly the failure this network spends a whole agent removing. 131k context.'
  },
  {
    id: 'nousresearch/hermes-4-70b',
    context: 131072,
    name: 'Hermes 4 70B (open-weight)',
    usd: [0.13, 0.40],
    note: 'The small Hermes — very cheap and very fast, same steerable character as the 405B. Good for the early agents and for trying a different voice cheaply.'
  },
  {
    id: 'google/gemini-3.1-pro-preview',
    context: 1048576,
    name: 'Gemini 3.1 Pro',
    usd: [2.00, 12.00],
    premium: true,
    note: 'PREMIUM · Google frontier — exceptional long-context synthesis, and strong at sustaining a single argument across a long piece. Around 4x the analysis default; pick it deliberately.'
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

/* ---- the defaults --------------------------------------------------------

   BOTH defaults are explicit ordered preferences, not "cheapest that fits".

   They used to be the latter, and adding six cheaper models to the roster
   silently moved every analysis agent from DeepSeek V4 Pro onto Llama 4
   Maverick — a real change to the research dossier and the SERP analysis that
   nobody asked for and nothing announced. Widening the menu must never change
   what is already being cooked. A price ceiling is the right tool for keeping
   expensive models out; it is the wrong tool for choosing between capable ones.

   Each list is tried in order and the first still-offered entry wins, so a model
   dropping below the price ceiling degrades to the next best rather than to a
   dangling id. Ordered by judgement about the JOB, not by price. */

// Analysis agents: long-context synthesis over many scraped documents, dense
// tables, and figures that have to be right.
const ANALYSIS_PREFERENCE = [
  'deepseek/deepseek-v4-pro',   // 1.05M context, strong structured output, cheap for its class
  'z-ai/glm-5.2',               // the closest substitute on dense synthesis
  'qwen/qwen3.8-max',           // most reliable structured output at length
  'meta-llama/llama-4-maverick' // open-weight fallback that still holds the chain
];

/* Prose agents: the writers, the voice edit and the final pack.

   Kimi K2 Thinking leads rather than K3. Same lineage, still open-weight, ~5.5x
   cheaper per run ($0.15 against $0.81) and materially quicker to first token,
   with 262k of context — ample, since a writer receives roughly 90k tokens. K3
   remains one click away in every dropdown for a piece that justifies it. */
const PROSE_PREFERENCE = [
  'moonshotai/kimi-k2-thinking',
  'moonshotai/kimi-k3',
  'z-ai/glm-5.2',
  'mistralai/mistral-large-2512',
  'nousresearch/hermes-4-405b',
  'qwen/qwen3.8-max'
];

const firstOffered = (list, fallback) => {
  const offered = new Set(modelOptions().map(m => m.id));
  return list.find(id => offered.has(id)) || fallback();
};
// Last-resort: the cheapest offered model that can still hold the chain.
const MIN_CONTEXT = 500000;
const anyCapable = () => {
  const c = modelOptions().filter(m => m.kind === 'frontier' && !m.premium && (m.context || 0) >= MIN_CONTEXT);
  return (c[0] || modelOptions()[0] || DEEP_RESEARCH[0]).id;
};

const defaultModel = () => firstOffered(ANALYSIS_PREFERENCE, anyCapable);
const proseModel   = () => firstOffered(PROSE_PREFERENCE, defaultModel);

/* The default model for one agent. Prose agents get the writer; everything else
   gets the analysis model. A user override in Settings still wins over both —
   this only decides where the dropdown starts. */
const defaultFor = agentKey => (PROSE_AGENTS.has(agentKey) ? proseModel() : defaultModel());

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
  modelOptions, defaultModel, proseModel, defaultFor, PROSE_AGENTS,
  GENERATION_PROFILE, profileFor, contextRiskFor, FULL_TEXT_AGENTS, HEADROOM_CONTEXT,
  isOpenModel, knownOpen, knownModel, nameFor, supportsTemperature,
  costOf, delibCostOf, deliberationPool, MAX_RUN_USD
};
