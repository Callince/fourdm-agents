'use strict';
// The Stage 1 pipeline, in dependency order.
//
// Order matters and is not arbitrary:
//   1. Broadcast Seva first, because it is the only source that can assert a
//      permission, and everything else joins to the universe it defines.
//   2. TRAI second: MRP before FTA, because the pay list is a positive
//      assertion and the FTA list is the residual that defers to it.
//   3. Doordarshan third: structurally absent from the private register, so it
//      brings its own 35 services.
//   4. Free Dish last of the reference sources, because it resolves slot names
//      against a universe that must already exist.
//   5. D-1 capture runs independently and daily. It is started now, in Stage 1,
//      even though nothing consumes it until Stage 2, because the Fixed Point
//      Chart needs thirteen weeks of accumulation and every day not collected
//      is a day that window is short.
//   6. Reconciliation last, because it checks the others against each other.

const broadcastseva = require('./ingest/broadcastseva');
const trai = require('./ingest/trai');
const prasar = require('./ingest/prasar');
const freedish = require('./ingest/freedish');
const chart = require('./epg/chart');
const reconcile = require('./reconcile');

const STEPS = [
  { key: 'broadcast_seva', label: 'MIB Broadcast Seva register', run: (o) => broadcastseva.run(o) },
  { key: 'trai', label: 'TRAI tariff files (MRP, FTA, bouquets)', run: (o) => trai.run(o) },
  { key: 'prasar_dd', label: 'Doordarshan channel list', run: (o) => prasar.run(o) },
  { key: 'freedish', label: 'DD Free Dish carriage', run: (o) => freedish.run(o) },
  { key: 'reconcile', label: 'Verification gate', run: async () => reconcile.run() },
];

async function run(opts = {}) {
  const log = opts.log || (() => {});
  const only = opts.only ? new Set([].concat(opts.only)) : null;
  const started = Date.now();
  const results = {};
  const failures = [];

  for (const step of STEPS) {
    if (only && !only.has(step.key)) continue;
    log(`\n▸ ${step.label}`);
    try {
      results[step.key] = await step.run({ log });
    } catch (e) {
      // One source failing must not stop the others. A partial universe with an
      // honest gap beats no universe at all, and the reconciliation gate reports
      // exactly what is missing.
      failures.push({ step: step.key, error: e.message });
      results[step.key] = { error: e.message };
      log(`  ! ${step.label} failed: ${e.message}`);
    }
  }

  const elapsed = Math.round((Date.now() - started) / 1000);
  log(`\nCompleted in ${elapsed}s${failures.length ? `, ${failures.length} step(s) failed` : ''}`);
  return { results, failures, elapsed_s: elapsed };
}

// Schedule capture now runs through the fifteen-day programme chart, which also
// backfills any missed day still inside the endpoint's seven-day window.
async function capture(opts = {}) {
  return chart.capture({ mode: 'daily', ...opts });
}

module.exports = { run, capture, STEPS };
