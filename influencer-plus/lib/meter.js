// The cost meter. Every paid call (crawler run, model call, search API) is
// written to the `usage` table with the run and the stage it belongs to, so a
// run's cost log is a sum of real measurements, not an estimate.
//
// The run and stage travel with the async work (AsyncLocalStorage), so deep
// helpers — the LLM wrapper, the YouTube client — never need a runId argument,
// and two stages running at once (scan + contacts) are attributed correctly.
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();

const run = (ctx, fn) => als.run({ ...(als.getStore() || {}), ...ctx }, fn);
const current = () => als.getStore() || {};

function log(u) {
  const db = require('../db');
  const c = current();
  db.logUsage(u.runId ?? c.runId ?? null, { ...u, stage: u.stage || c.stage || '' });
}

module.exports = { run, current, log };
