// Model catalogue for the per-agent dropdown.
//
// EVERY agent runs at the DEEP RESEARCH bar — no lighter "fast analyst" tier
// exists. All ten agents therefore draw from one roster: the five open-weight
// models with the strongest long-horizon reasoning, extended world knowledge and
// exhaustive structured output. The first entry is the closest match and is the
// default for every agent.
//
// BOTH provider paths are built and usable:
//   • open models (slug `vendor/model`) → OpenRouter, one OpenAI-compatible endpoint
//   • the Anthropic deep-research equivalent → Anthropic Messages API
// The Anthropic option sits last in the dropdown so the path can be exercised,
// but it is never the default.

// Every agent is a deep-research agent — one label, one roster.
const TIER_LABEL = 'Deep research';
const TIER_NOTE = 'Extended reasoning and extended world knowledge, with live web research on every run.';

// The five deep-research open-weight models, closest match first.
// index 0 is the default for every agent.
const DEEP_RESEARCH = [
  { id: 'deepseek/deepseek-v4-pro',    name: 'DeepSeek V4 Pro',             note: 'Open reasoning flagship (successor to DeepSeek-R1) — long chain-of-thought, 1M context.' },
  { id: 'moonshotai/kimi-k2',          name: 'Kimi K2 (1T MoE)',            note: 'Agentic long-context model; excellent multi-source synthesis and tool use.' },
  { id: 'qwen/qwen3.7-max',            name: 'Qwen3.7 Max',                 note: 'Successor to Qwen3-235B; hybrid thinking, deep analytical rigour, broad multilingual knowledge.' },
  { id: 'z-ai/glm-4.6',                name: 'GLM-4.6 (355B MoE)',          note: 'Long-context reasoning with very reliable structured/JSON output.' },
  { id: 'meta-llama/llama-4-maverick', name: 'Llama 4 Maverick (400B MoE)', note: 'Broad world knowledge, huge context window, permissive licence.' }
];

// The Anthropic deep-research equivalent — offered last so that path stays usable.
const ANTHROPIC_EQUIVALENT = {
  id: 'claude-opus-5', name: 'Claude Opus 5',
  note: 'Anthropic deep-research equivalent — runs on the Anthropic path with extended thinking.'
};

// The options every agent offers: 5 deep-research open models, then the
// Anthropic equivalent.
const modelOptions = () => [
  ...DEEP_RESEARCH.map(m => ({ ...m, kind: 'open' })),
  { ...ANTHROPIC_EQUIVALENT, kind: 'anthropic' }
];
// The default model for every agent — the closest open deep-research match.
const defaultModel = () => DEEP_RESEARCH[0].id;

// Models OpenRouter has retired, mapped to their successor in this roster. A stored
// per-agent choice of a retired model is read as its successor, so a retirement on
// OpenRouter's side never leaves an agent pointing at a model nobody serves.
// (2026-11-11: DeepSeek-R1 and Qwen3-235B were withdrawn; every run failed with
// "no provider serves this model anymore".)
const RETIRED = {
  'deepseek/deepseek-r1': 'deepseek/deepseek-v4-pro',
  'qwen/qwen3-235b-a22b': 'qwen/qwen3.7-max'
};
const resolveModel = id => RETIRED[String(id || '').trim()] || String(id || '').trim();

// An OpenRouter slug is `vendor/model`; anything without a slash routes to Anthropic.
const isOpenModel = id => String(id || '').includes('/');
const knownOpen = id => DEEP_RESEARCH.find(m => m.id === id) || null;
const knownModel = id => knownOpen(id) || (id === ANTHROPIC_EQUIVALENT.id ? ANTHROPIC_EQUIVALENT : null);
const nameFor = id => (knownModel(id) || {}).name || String(id || '').split('/').pop();

module.exports = {
  DEEP_RESEARCH, ANTHROPIC_EQUIVALENT, TIER_LABEL, TIER_NOTE,
  modelOptions, defaultModel, isOpenModel, knownOpen, knownModel, nameFor, RETIRED, resolveModel
};
