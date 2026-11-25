// Model selection.
//
// EVERY AGENT RUNS ON AN OPEN-SOURCE MODEL, and no model id is written down
// here. The roster is whatever OpenRouter currently publishes with open weights
// (see catalogue.js), and each agent's default is computed from the job that
// agent actually does — its `profile` in pipeline.js — scored against the live
// catalogue's context windows, output ceilings, prices and third-party benchmark
// indices.
//
// That is a deliberate change from how the sibling apps work. A hand-written
// list of five model ids is wrong the day it is written: models are retired,
// better ones ship at a fifth of the price, slugs change. Reading the catalogue
// means the network uses what is actually available, and picks up a better model
// the next time it refreshes rather than the next time someone edits this file.
//
// THE ANTHROPIC PATH IS STILL BUILT and every agent can be switched to it from
// its dropdown — the key is in Settings and the client code in llm.js is
// unchanged. Nothing SELECTS it automatically any more.
const catalogue = require('./catalogue');
const { AGENTS, byKey } = require('./pipeline');

const TIER_LABEL = 'Deep research';
const TIER_NOTE = 'Maximum reasoning effort, with live web research on every run.';

/* The Anthropic options, offered last in every dropdown.

   Kept because the audit brief asked for an Anthropic key and because a second
   provider path is worth having when OpenRouter has a bad hour — but nothing
   here is ever chosen automatically. */
const ANTHROPIC_MODELS = [
  {
    id: 'claude-sonnet-5', name: 'Claude Sonnet 5', vendor: 'anthropic',
    context: 200000, maxOut: 64000, usd: [3.00, 15.00],
    note: 'Anthropic — fast, precise, strong at structured extraction. A good manual choice for the Form Builder if you would rather validate the brief on Claude.'
  },
  {
    id: 'claude-opus-5', name: 'Claude Opus 5', vendor: 'anthropic',
    context: 200000, maxOut: 64000, usd: [5.00, 25.00], premium: true,
    note: 'PREMIUM · Anthropic\'s strongest reasoning, and the most expensive option here. Pick it deliberately — typically for the top-line audit or the fix register.'
  }
];

// An OpenRouter slug is `vendor/model`; anything without a slash is Anthropic.
const isOpenModel = id => String(id || '').includes('/');
const knownOpen = id => catalogue.byId(id);
const knownAnthropic = id => ANTHROPIC_MODELS.find(m => m.id === id) || null;
const knownModel = id => knownOpen(id) || knownAnthropic(id) || null;
const nameFor = id => {
  const m = knownModel(id);
  if (m) return m.name;
  // A model that has since left the catalogue still needs a readable label.
  return String(id || '').split('/').pop().replace(/[-_]/g, ' ');
};
// Nothing in the open roster rejects temperature today, but the catalogue tells
// us per model rather than requiring a hardcoded exception list.
const supportsTemperature = id => {
  const m = knownOpen(id);
  return m ? m.temperature !== false : true;
};

/* What one run of THIS app costs on a given model — ~120k tokens in, ~30k out,
   measured from real runs of the sibling networks. Drives the price shown on
   every dropdown option, so the choice is made with the cost visible. */
const RUN_IN = 120000, RUN_OUT = 30000;
const costOf = id => {
  const m = knownModel(id);
  return m && m.usd ? (m.usd[0] * RUN_IN + m.usd[1] * RUN_OUT) / 1e6 : null;
};

/* ---- the per-agent assignment -----------------------------------------------

   Computed once per catalogue version and memoised, because it has to be
   consistent: if two calls to modelFor('auditor') returned different models the
   cache fingerprint would change under the app and every agent would look stale.

   The walk goes in pipeline order and threads the vendors already used through
   `avoidVendors`, which is what actually spreads the network across the roster.
   Assign purely on merit and one vendor's current flagship wins nearly every
   profile — nineteen agents on one model, which wastes the roster and puts the
   whole audit behind a single provider's uptime. catalogue.bestFor() takes the
   best model from a different vendor whenever that costs less than 12% of the
   top score, so real capability gaps still win and ties break toward diversity.

   The verifier is assigned LAST and explicitly avoids every model already in
   use: an adversarial pass is worthless if it is the same mind that wrote the
   thing it is checking.                                                       */
let assignMemo = null;

function buildAssignment() {
  const models = catalogue.openModels();
  const sig = models.map(m => m.id).join('|');
  if (assignMemo && assignMemo.sig === sig) return assignMemo.map;

  const map = {};
  const usage = {};        // model id  → how many agents already carry it
  const vendorUsage = {};  // vendor    → how many agents already carry it

  const take = (agentKey, profile, opts = {}) => {
    const pick = catalogue.bestFor(profile || 'synthesis', { usage, vendorUsage, models, ...opts });
    if (!pick) return null;
    map[agentKey] = pick.model.id;
    usage[pick.model.id] = (usage[pick.model.id] || 0) + 1;
    vendorUsage[pick.model.vendor] = (vendorUsage[pick.model.vendor] || 0) + 1;
    return pick.model;
  };

  for (const a of AGENTS) {
    if (a.key === 'verify') continue;              // assigned last, see below
    take(a.key, a.profile);
  }

  /* The critic must be a different mind from the work it audits. It is assigned
     last and barred from the vendors carrying the two agents whose conclusions
     it most needs to be able to contradict — the top-line audit and the fix
     register. A model from the same lab shares the same training and the same
     blind spots, and mostly agrees. */
  const auditorVendor = (catalogue.byId(map.auditor) || {}).vendor;
  const registerVendor = (catalogue.byId(map.fix_register) || {}).vendor;
  take('verify', 'adversarial', {
    requireDifferentVendorFrom: [auditorVendor, registerVendor].filter(Boolean)
  });

  assignMemo = { sig, map };
  return map;
}

// The default model for one agent — always an open-source model.
const defaultFor = agentKey => buildAssignment()[agentKey] ||
  (catalogue.openModels()[0] || {}).id || '';

// The generic default, for anything not in the registry.
const defaultModel = () => defaultFor('auditor');

/* The options offered in a dropdown, for a SPECIFIC agent.

   Ordered by how well each model fits THAT agent's job rather than by price, so
   the list reads as a recommendation instead of a catalogue dump — the top entry
   is the one the app would choose, and the reason is on the option. The
   Anthropic path is appended last. */
function modelOptions(agentKey) {
  const profile = (byKey[agentKey] || {}).profile || 'synthesis';
  const ranked = catalogue.scoreFor(profile, catalogue.openModels());
  const open = ranked.map(({ model: m, score, runUsd }) => ({
    id: m.id,
    name: m.name,
    kind: 'open',
    vendor: m.vendor,
    context: m.context,
    maxOut: m.maxOut,
    usd: m.usd,
    fit: score,
    note: [
      `${m.vendor} · open weights`,
      m.intel ? `intelligence ${m.intel}` : null,
      m.code ? `coding ${m.code}` : null,
      m.agentic ? `agentic ${m.agentic}` : null,
      `${Math.round(m.context / 1000)}k context`,
      m.maxOut ? `${Math.round(m.maxOut / 1000)}k max output` : null,
      `≈ $${runUsd.toFixed(2)} per run`
    ].filter(Boolean).join(' · ')
  }));
  return [...open, ...ANTHROPIC_MODELS.map(m => ({
    ...m, kind: 'anthropic', fit: 0,
    note: `${m.note} · ${Math.round(m.context / 1000)}k context · ≈ $${(costOf(m.id) || 0).toFixed(2)} per run`
  }))];
}

/* The pool the deliberation layer may pick from.

   Those roles are chosen BY THE APP, not by a person, so they must land on
   capable-but-affordable models: the adversarial critique resends an agent's
   entire output as its prompt, and on the most expensive model in the roster
   that single automatic call can cost more than the agent it is reviewing. */
const DELIBERATION_TIER = 4;
const deliberationPool = (limit = DELIBERATION_TIER) => catalogue
  .scoreFor('adversarial', catalogue.openModels())
  .slice(0, Math.max(2, limit))          // at least two, or the roles cannot differ
  .map(r => r.model.id);

/* What a DELIBERATION call costs — a different shape from a full agent run.
   These are short reviews: roughly 11k tokens in (the agent's output, flattened
   and capped) and 2,200 out. Pricing them with the full-run shape overstates
   them by an order of magnitude. */
const DELIB_IN = 11000, DELIB_OUT = 2200;
const delibCostOf = id => {
  const m = knownModel(id);
  return m && m.usd ? (m.usd[0] * DELIB_IN + m.usd[1] * DELIB_OUT) / 1e6 : null;
};

// A human-readable account of the current assignment — what the UI and the
// settings page report, and what makes the spread visible rather than implied.
function assignmentReport() {
  const map = buildAssignment();
  return AGENTS.map(a => {
    const m = knownOpen(map[a.key]) || {};
    return {
      key: a.key, n: a.n, name: a.name, profile: a.profile || 'synthesis',
      model: map[a.key], modelName: m.name || nameFor(map[a.key]), vendor: m.vendor || '',
      context: m.context || 0, intel: m.intel || null, code: m.code || null,
      runUsd: Math.round((costOf(map[a.key]) || 0) * 100) / 100
    };
  });
}

// Force the assignment to be recomputed — called after a catalogue refresh.
const resetAssignment = () => { assignMemo = null; };

module.exports = {
  ANTHROPIC_MODELS, TIER_LABEL, TIER_NOTE,
  modelOptions, defaultModel, defaultFor, isOpenModel, knownOpen, knownModel,
  nameFor, supportsTemperature, costOf, delibCostOf, deliberationPool,
  assignmentReport, resetAssignment,
  // The live roster, for anything that wants the whole list.
  openModels: catalogue.openModels, catalogueStatus: catalogue.status
};
