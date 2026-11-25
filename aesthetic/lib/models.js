// Which model each agent runs on, and on which provider.
//
// The brief asks for two things at once: "OpenRouter and the ability to select
// the top 7 models to be used by the user", and "Anthropic models also, where
// the user decides to use that". So every agent carries a PROVIDER as well as a
// model. On OpenRouter it is offered the seven open-weight models ranked best
// for its profile; switch it to Anthropic and it is offered Anthropic's own
// models, ranked the same way. The pre-selected default is the best of the
// seven, lightly load-balanced across labs: without balancing, one lab's
// current flagship wins nearly every profile and the whole network queues on a
// single provider — one bad hour there stops the run. Reuse is penalised, never
// forbidden, and only models within 15% of the agent's best are eligible for
// the rebalancing, so no agent is pushed onto a weak model for the sake of
// spread.
const { getSetting, setSetting } = require('../db');
const catalogue = require('./catalogue');
const { AGENTS, IMPLEMENTER, ARCHITECT, ENGINEER, RENDER } = require('./agents');

const ALL = [...AGENTS, IMPLEMENTER, ARCHITECT, ENGINEER, ...RENDER, { key: 'screens', name: 'Screenshot reader (vision)', profile: 'vision' }];
const profileOf = key => (ALL.find(a => a.key === key) || {}).profile || 'design';
const DEFAULT_PROVIDER = 'openrouter';

let cache = null, cacheAt = 0;
function assignment() {
  const stamp = catalogue.status().fetchedAt;
  if (cache && cacheAt === stamp) return cache;
  const usage = {}, vendor = {}, out = {};
  for (const a of ALL) {
    const list = catalogue.top7(a.profile, 'openrouter');
    if (!list.length) continue;
    const best = list[0].score;
    const pick = list.filter(m => m.score >= best * 0.85)
      .map(m => ({ m, adj: m.score - 0.1 * (usage[m.id] || 0) - 0.04 * (vendor[m.vendor] || 0) }))
      .sort((x, y) => y.adj - x.adj)[0].m;
    out[a.key] = pick.id;
    usage[pick.id] = (usage[pick.id] || 0) + 1;
    vendor[pick.vendor] = (vendor[pick.vendor] || 0) + 1;
  }
  cache = out; cacheAt = stamp;
  return out;
}

const preferenceOf = key => (ALL.find(a => a.key === key) || {}).prefer || null;

/* One agent in this network is named in the brief by its model, not by its
   profile: the Site Architect runs on DeepSeek through OpenRouter. A preference
   is expressed as a pattern over model ids, and it only ever REORDERS a
   shortlist — the agent still gets seven models to choose between, the
   preferred family is ranked first and pre-selected, and if that family ever
   leaves the catalogue the agent falls back to the ordinary profile leader
   instead of breaking. */
function shortlist(key, provider) {
  const p = provider || providerFor(key);
  const base = catalogue.top7(profileOf(key), p);
  const want = preferenceOf(key);
  if (!want) return base;
  const pool = p === 'anthropic' ? catalogue.anthropicModels() : catalogue.models();
  const liked = catalogue.ranked(profileOf(key), pool).filter(m => want.test(m.id)).slice(0, 2);
  if (!liked.length) return base;
  const seen = new Set(liked.map(m => m.id));
  return [...liked, ...base.filter(m => !seen.has(m.id))].slice(0, catalogue.TOP_N);
}

const rosterFor = (key, provider) => shortlist(key, provider);
function defaultFor(key, provider) {
  const p = provider || providerFor(key);
  if (preferenceOf(key)) { const first = shortlist(key, p)[0]; if (first) return first.id; }
  if (p === 'anthropic') return (catalogue.top7(profileOf(key), 'anthropic')[0] || {}).id || 'claude-sonnet-5';
  return assignment()[key] || (catalogue.top7(profileOf(key), 'openrouter')[0] || {}).id || 'z-ai/glm-5.3';
}

/* An agent may declare the provider it belongs on — the Visual Director is an
   Anthropic agent because the brief names Claude Opus 5.5 for it. The user's
   own setting still wins, and an Anthropic default degrades to OpenRouter
   rather than failing when there is no Anthropic key. */
const homeProviderOf = key => (ALL.find(a => a.key === key) || {}).defaultProvider || DEFAULT_PROVIDER;

function providerFor(key) {
  const set = (getSetting(`provider_${key}`) || '').trim();
  const want = set || homeProviderOf(key);
  if (want === 'anthropic') return catalogue.anthropicModels().length ? 'anthropic' : DEFAULT_PROVIDER;
  return DEFAULT_PROVIDER;
}

function modelFor(key) {
  const provider = providerFor(key);
  const o = (getSetting(`model_${key}`) || '').trim();
  // An override must still be a model that exists in the live catalogue for the
  // chosen provider; a retired or mistyped id falls back to the computed default.
  if (o) { const m = catalogue.byId(o); if (m && m.provider === provider) return o; }
  return defaultFor(key, provider);
}

function setModel(key, id, provider) {
  if (provider && ['openrouter', 'anthropic'].includes(provider)) {
    if (provider === 'anthropic' && !catalogue.anthropicModels().length) throw new Error('No Anthropic models available — add an Anthropic API key in Settings first');
    setSetting(`provider_${key}`, provider === DEFAULT_PROVIDER ? '' : provider);
    // Switching provider invalidates a model id from the other provider.
    const cur = (getSetting(`model_${key}`) || '').trim();
    const m = cur && catalogue.byId(cur);
    if (!m || m.provider !== provider) setSetting(`model_${key}`, '');
  }
  if (id === undefined) return { provider: providerFor(key), model: modelFor(key) };
  const p = providerFor(key);
  if (!id || id === defaultFor(key, p)) { setSetting(`model_${key}`, ''); return { provider: p, model: defaultFor(key, p) }; }
  const m = catalogue.byId(id);
  if (!m) throw new Error(`${id} is not in the current model catalogue`);
  if (m.provider !== p) throw new Error(`${id} is a ${m.provider} model — switch this agent to ${m.provider} first`);
  setSetting(`model_${key}`, id);
  return { provider: p, model: id };
}

const nameOf = id => (catalogue.byId(id) || {}).name || id;
const supportsVision = key => !!(catalogue.byId(modelFor(key)) || {}).vision;

function panel() {
  const anthropicOn = !!catalogue.anthropicModels().length;
  return ALL.map(a => {
    const provider = providerFor(a.key);
    return {
      key: a.key, name: a.name, profile: a.profile, provider, anthropicAvailable: anthropicOn,
      prefers: preferenceOf(a.key) ? String(preferenceOf(a.key)).replace(/[\/^\\]/g, '').replace(/\$$/, '') : '',
      selected: modelFor(a.key), default: defaultFor(a.key, provider),
      overridden: !!(getSetting(`model_${a.key}`) || '').trim(),
      vision: supportsVision(a.key),
      rosters: {
        openrouter: shortlist(a.key, 'openrouter').map((m, i) => ({ id: m.id, name: m.name, vendor: m.vendor, rank: i + 1, score: m.score, runUsd: m.runUsd, context: m.context, intel: m.intel, code: m.code, vision: m.vision })),
        anthropic: catalogue.top7(a.profile, 'anthropic').map((m, i) => ({ id: m.id, name: m.name, vendor: m.vendor, rank: i + 1, score: m.score, runUsd: m.runUsd, context: m.context, intel: m.intel, code: m.code, vision: m.vision }))
      }
    };
  });
}

module.exports = { modelFor, providerFor, setModel, defaultFor, rosterFor, shortlist, nameOf, panel, profileOf, supportsVision, preferenceOf, homeProviderOf };
