// Agent dependency graph — what must have run, and be current, before a given
// agent can produce trustworthy output.
//
// The graph is DERIVED, never hand-maintained: every agent in pipeline.js
// declares what it `produces` and what it `consumes`, so the edges fall out of
// those declarations. Add an agent with correct consumes/produces and it wires
// itself in.
//
// This is what makes "run one agent" safe. The fix register read on its own is
// worthless — it exists to synthesise the audits above it. Asking for it
// therefore has to mean "make the fix register correct", which means resolving
// its prerequisite closure and making sure every one of them is present and
// current first. Anything less produces a confident document built on nothing,
// which is worse than no document at all.
//
// SCOPE CUTS THE GRAPH. Every function here takes the brief's audit scope, and
// a prerequisite whose audit type was not ticked is removed from the graph
// entirely rather than treated as missing work. Without that, asking for the fix
// register on a three-audit brief would resolve a closure of all thirteen deep
// dives and run — and bill for — ten audits nobody asked for. An agent that is
// out of scope is not a gap to be filled; it is not part of this job.
const { AGENTS, byKey, inScope } = require('./pipeline');

// produce-name → the agent key that produces it. 'brief' is Agent 1 (the form),
// which is always satisfied because a run cannot start without one.
const PRODUCER = Object.fromEntries(
  AGENTS.filter(a => a.produces).map(a => [a.produces, a.key])
);

// Pipeline order, used to keep every resolved plan in the canonical top-to-bottom
// sequence the network is designed to run in.
const ORDER = Object.fromEntries(AGENTS.map((a, i) => [a.key, i]));
const orderOf = k => (ORDER[k] ?? 999);

/* The agents a given agent directly depends on.

   `scope` is the brief's audit_scope array. Pass it wherever a real brief is in
   hand; omit it (undefined) to get the unfiltered graph, which is what the
   pipeline registry view wants — that view is describing the network, not a run.

   Agent 1 (the form) is excluded as a dependency even though it now produces
   'brief': it is satisfied by definition, because a run cannot start without a
   brief, and listing it as a prerequisite would put it in every closure. */
const scopeFilter = scope => k => (scope === undefined ? true : inScope(k, scope));

function directDeps(agentKey, scope) {
  const a = byKey[agentKey];
  if (!a) return [];
  return [...new Set(
    (a.consumes || [])
      .map(c => PRODUCER[c])
      .filter(k => k && k !== 'form' && k !== agentKey)
  )].filter(scopeFilter(scope));
}

// The full transitive prerequisite set for an agent, in pipeline order.
// Depth-first with a visiting set, so a malformed cycle can never hang the app.
function closure(agentKey, scope) {
  const seen = new Set();
  const visiting = new Set();
  const out = [];
  (function walk(k) {
    if (seen.has(k) || visiting.has(k)) return;   // already done, or a cycle
    visiting.add(k);
    for (const d of directDeps(k, scope)) walk(d);
    visiting.delete(k);
    seen.add(k);
    if (k !== agentKey) out.push(k);
  })(agentKey);
  return out.sort((x, y) => orderOf(x) - orderOf(y));
}

// Every agent that depends on this one, transitively — i.e. what goes stale when
// this agent is re-run. Used to warn the user before a ReRun silently invalidates
// work further down the chain.
function dependents(agentKey, scope) {
  return AGENTS
    .filter(a => a.key !== agentKey && a.key !== 'form' && closure(a.key, scope).includes(agentKey))
    .filter(a => scope === undefined || inScope(a.key, scope))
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
function buildPlan(agentKey, status, scope) {
  const prereqs = closure(agentKey, scope);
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
      requires: directDeps(key, scope)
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

/* ---- wave scheduling ---------------------------------------------------------

   The chain ran strictly one agent at a time, on the reasoning that each agent
   should read the finished work of everything above it. That is a stronger rule
   than the graph actually requires, and it is expensive: on a full brief the
   deep dives are eighteen sequential deep-research generations, most of an hour
   of wall clock, and almost none of it is waiting on real dependencies.

   Look at what the agents actually DECLARE. Seven of the deep dives consume only
   [brief, algo_playbook, topline_audit] — they are siblings with no relationship
   to each other at all. Five more depend on exactly one of those seven. Ordered
   by dependency rather than by line number, eighteen agents collapse into SEVEN
   waves, two of which are 7 and 5 agents wide.

   `waves()` returns those layers. Everything inside a layer can run together;
   each layer still waits for the one before it, so every agent is guaranteed the
   completed output of everything it declared it consumes — which is the actual
   contract, and the thing correctness depends on.

   WHAT IS TRADED. An agent no longer sees the output of unrelated siblings that
   happened to be numbered above it. The meta audit will not see the image audit.
   Neither declares the other, neither builds on the other, and the Fix Register
   at the end still receives all of them — so nothing that synthesises across
   audits loses anything. */
function waves(keys, scope) {
  const want = new Set(keys);
  const done = new Set();
  const out = [];
  let remaining = [...want];
  // Bounded to the number of agents, so a malformed graph cannot loop forever.
  for (let guard = 0; remaining.length && guard <= want.size; guard++) {
    const ready = remaining.filter(k =>
      directDeps(k, scope).every(d => done.has(d) || !want.has(d)));
    // A cycle or an unsatisfiable dependency: run what is left in pipeline
    // order rather than hanging or silently dropping it.
    if (!ready.length) { out.push(remaining.slice().sort((a, b) => orderOf(a) - orderOf(b))); break; }
    ready.sort((a, b) => orderOf(a) - orderOf(b));
    out.push(ready);
    ready.forEach(k => done.add(k));
    remaining = remaining.filter(k => !done.has(k));
  }
  return out;
}

module.exports = {
  PRODUCER, directDeps, closure, dependents, buildPlan, describePlan, orderOf, waves
};
