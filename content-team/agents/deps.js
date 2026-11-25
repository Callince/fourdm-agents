// Agent dependency graph — what must have run, and be current, before a given
// agent can produce trustworthy output.
//
// The graph is DERIVED, never hand-maintained: every agent in pipeline.js
// declares what it `produces` and what it `consumes`, so the edges fall out of
// those declarations. Add an agent with correct consumes/produces and it wires
// itself in.
//
// This is what makes "run one agent" safe. Agent 19 (the final pack) read on its
// own is worthless — it exists to apply the verification to the edited draft.
// Asking for it therefore has to mean "make agent 19 correct", which means
// resolving its prerequisite closure and making sure every one of them is
// present and current first. Anything less produces a confident document built
// on nothing, which is worse than no document at all.
//
// ---- the one extension over a plain producer map ----------------------------
//
// Eight writers all produce `draft`, so `draft` has no single static producer:
// which agent fills the slot is a property of the BRIEF, not of the graph. Every
// function here therefore takes a `ctx` — `{ contentType }` — and resolves the
// slot against it. Everything else is unchanged; the graph is still derived.
//
// Threading the brief through rather than reading it from a module global is
// deliberate: the resolver is called from the cache-key builder, which must be
// able to price a plan for any brief, not just the one most recently touched.
const { AGENTS, byKey, isWriter, writerFor } = require('./pipeline');

// produce-name → the agent key that produces it, for everything with exactly one
// producer. Variant slots are deliberately excluded and resolved per-brief below.
const PRODUCER = Object.fromEntries(
  AGENTS.filter(a => a.produces && !a.variantOf).map(a => [a.produces, a.key])
);

// The set of products that are filled by a variant (today: just `draft`).
const VARIANT_SLOTS = [...new Set(AGENTS.filter(a => a.variantOf).map(a => a.variantOf))];

// Who produces `product` for THIS brief.
function producerOf(product, ctx = {}) {
  if (VARIANT_SLOTS.includes(product)) return writerFor(ctx.contentType);
  return PRODUCER[product];
}

// Pipeline order, used to keep every resolved plan in the canonical top-to-bottom
// sequence the network is designed to run in.
const ORDER = Object.fromEntries(AGENTS.map((a, i) => [a.key, i]));
const orderOf = k => (ORDER[k] ?? 999);

// The agents a given agent directly depends on (excludes 'brief'/the form).
function directDeps(agentKey, ctx = {}) {
  const a = byKey[agentKey];
  if (!a) return [];
  return [...new Set(
    (a.consumes || [])
      .map(c => producerOf(c, ctx))
      .filter(k => k && k !== 'form' && k !== agentKey)
  )];
}

// The full transitive prerequisite set for an agent, in pipeline order.
// Depth-first with a visiting set, so a malformed cycle can never hang the app.
function closure(agentKey, ctx = {}) {
  const seen = new Set();
  const visiting = new Set();
  const out = [];
  (function walk(k) {
    if (seen.has(k) || visiting.has(k)) return;   // already done, or a cycle
    visiting.add(k);
    for (const d of directDeps(k, ctx)) walk(d);
    visiting.delete(k);
    seen.add(k);
    if (k !== agentKey) out.push(k);
  })(agentKey);
  return out.sort((x, y) => orderOf(x) - orderOf(y));
}

/* Every agent that depends on this one, transitively — i.e. what goes stale when
   this agent is re-run. Used to warn the user before a ReRun silently invalidates
   work further down the chain.

   The seven writers the brief did NOT select are excluded: they are not part of
   this brief's chain, so naming them as invalidated work would be noise. */
function dependents(agentKey, ctx = {}) {
  const activeWriter = writerFor(ctx.contentType);
  return AGENTS
    .filter(a => a.key !== agentKey && a.key !== 'form')
    .filter(a => !isWriter(a.key) || a.key === activeWriter)
    .filter(a => closure(a.key, ctx).includes(agentKey))
    .map(a => a.key)
    .sort((x, y) => orderOf(x) - orderOf(y));
}

// Build the execution plan for a target agent.
//
// `status(key)` is supplied by the caller and returns one of:
//   'fresh'   — a stored run exists whose fingerprint matches the CURRENT inputs
//   'stale'   — a run exists but its inputs have changed since
//   'missing' — never run for this brief
//
// Returns the ordered steps to execute, each marked with why it is included, so
// the UI can show the user exactly what a single "Run" is about to do and what
// it will cost.
function buildPlan(agentKey, status, ctx = {}) {
  const prereqs = closure(agentKey, ctx);
  const steps = [...prereqs, agentKey].map(key => {
    const st = status(key);
    return {
      key,
      n: (byKey[key] || {}).n,
      name: (byKey[key] || {}).name || key,
      role: (byKey[key] || {}).role || '',
      target: key === agentKey,
      status: st,
      // A prerequisite that is already fresh is served from the database — no
      // model call, no tokens. Only missing/stale work actually costs anything.
      willRun: st !== 'fresh',
      requires: directDeps(key, ctx)
    };
  });
  return {
    target: agentKey,
    steps,
    toRun: steps.filter(s => s.willRun).map(s => s.key),
    fromCache: steps.filter(s => !s.willRun).map(s => s.key)
  };
}

// A compact human sentence describing what a single-agent run will do.
function describePlan(plan) {
  const run = plan.steps.filter(s => s.willRun);
  const cached = plan.steps.filter(s => !s.willRun);
  if (!run.length) return 'Everything is already current — this will be served from the database with no model calls.';
  const target = plan.steps.find(s => s.target);
  const prereqRuns = run.filter(s => !s.target);
  const bits = [];
  if (prereqRuns.length) {
    bits.push(`${prereqRuns.length} prerequisite${prereqRuns.length > 1 ? 's' : ''} must run first (${prereqRuns.map(s => s.name).join(' → ')})`);
  }
  if (target && target.willRun) bits.push(`then ${target.name}`);
  if (cached.length) bits.push(`${cached.length} already current and served from the database`);
  return bits.join(' · ');
}

module.exports = {
  PRODUCER, VARIANT_SLOTS, producerOf,
  directDeps, closure, dependents, buildPlan, describePlan, orderOf
};
