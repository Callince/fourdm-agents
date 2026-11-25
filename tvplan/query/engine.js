'use strict';
// The provenance-stamping query engine.
//
// This is the only component that will span both planes once the tenant vault
// exists, so it is built now with the boundary already in it. In Stage 1 it
// serves commons data only, and every value it returns carries source, as-of
// date and licence class. That is not decoration: an auditor's job is to
// reproduce a number, and a cell that cannot say where it came from cannot be
// reproduced.
//
// Three gates run on every result:
//
//   1. Provenance. A cell with no source or no as-of date is a hard failure,
//      not a warning. Nothing reaches an artefact unstamped.
//   2. Scope. Every artefact is internal or external. Derived figures — a
//      four-week average, a seasonal index, a modelled reach curve — are
//      legitimate for internal planning and barred from the public domain by
//      BARC's fair usage policy. The scope flag lives in the data model, not in
//      a policy document, because that distinction is the difference between a
//      compliant platform and a lawsuit.
//   3. Geography. A market figure may be displayed against a state and may never
//      be apportioned to it.
//
// The metric registry declares each metric's source, freshness SLA and fallback,
// so that when a primary goes stale the engine returns the fallback with an
// explicit staleness flag rather than failing or, worse, quietly serving old
// numbers as current.

const { db } = require('../db');
const geography = require('../domain/geography');

const SCOPE = { INTERNAL: 'internal', EXTERNAL: 'external' };

class PolicyError extends Error {
  constructor(msg, rule) { super(msg); this.name = 'PolicyError'; this.code = 'POLICY_BLOCKED'; this.rule = rule; }
}
class ProvenanceError extends Error {
  constructor(msg) { super(msg); this.name = 'ProvenanceError'; this.code = 'PROVENANCE_MISSING'; }
}

// --- the metric registry ---------------------------------------------------
// Every metric declares where it comes from, how fresh it has to be, what it
// falls back to, and whether it is a derived figure. Stage 1 registers the
// commons metrics; currency metrics join this registry in Stage 4 and inherit
// the same machinery.

const METRICS = {
  channel_count: {
    label: 'Permitted channel count', source: 'broadcast_seva',
    freshness_days: 14, fallback: 'trai_fta', derived: false,
    unit: 'channels',
  },
  channel_universe: {
    label: 'Channel universe', source: 'broadcast_seva',
    freshness_days: 14, fallback: 'trai_mrp', derived: false,
  },
  mrp: {
    label: 'Maximum retail price', source: 'trai_mrp',
    freshness_days: 60, fallback: null, derived: false, unit: '₹ excluding taxes',
  },
  freedish_carriage: {
    label: 'DD Free Dish carriage', source: 'freedish',
    freshness_days: 120, fallback: null, derived: false,
  },
  carriage_score: {
    label: 'Carriage composite score', source: 'computed',
    freshness_days: 14, fallback: null, derived: true,
    note: 'A composite proxy assembled from Free Dish slot, pay/FTA status, bouquet membership and MRP. Ordinal, not a household figure.',
  },
  dd_universe: {
    label: 'Doordarshan channel universe', source: 'prasar_dd',
    freshness_days: 120, fallback: null, derived: false,
  },
  d1_coverage: {
    label: 'D-1 schedule capture coverage', source: 'jiotv',
    freshness_days: 2, fallback: 'airtel', derived: false,
  },
};

// --- provenance ------------------------------------------------------------

const latestSnapshot = db.prepare(
  `SELECT s.*, src.name AS source_name, src.licence_class, src.class AS source_class, src.url
   FROM snapshots s JOIN sources src ON src.key = s.source_key
   WHERE s.source_key = ? AND s.status = 'ok'
   ORDER BY s.fetched_at DESC LIMIT 1`
);

function provenanceFor(sourceKey) {
  if (sourceKey === 'computed') {
    return { source: 'computed', source_name: 'Computed by this platform', licence_class: 'public',
      as_of: new Date().toISOString().slice(0, 10), snapshot_id: null, age_days: 0, stale: false };
  }
  const s = latestSnapshot.get(sourceKey);
  if (!s) return null;
  const asOf = s.as_on || s.fetched_at.slice(0, 10);
  const age = Math.round((Date.now() - Date.parse(asOf)) / 86400000);
  return {
    source: sourceKey, source_name: s.source_name, source_class: s.source_class,
    licence_class: s.licence_class, url: s.url,
    as_of: asOf, fetched_at: s.fetched_at, snapshot_id: s.id, sha256: s.sha256,
    age_days: age, stale: false,
  };
}

/**
 * Wrap a value with its provenance. This is the only sanctioned way to produce
 * a number that reaches an artefact.
 */
function cell(metricKey, value, extra = {}) {
  const m = METRICS[metricKey];
  if (!m) throw new ProvenanceError('Unknown metric "' + metricKey + '". Every metric must be registered before it can be returned.');
  let prov = provenanceFor(m.source);
  let usedFallback = null;

  if (prov && m.freshness_days != null && prov.age_days > m.freshness_days) {
    prov.stale = true;
    if (m.fallback) {
      const fb = provenanceFor(m.fallback);
      if (fb && fb.age_days <= (METRICS[m.fallback]?.freshness_days ?? Infinity)) {
        usedFallback = m.fallback;
        prov = { ...fb, stale: false, substituted_for: m.source };
      }
    }
  }

  if (!prov) {
    throw new ProvenanceError(
      'No successful snapshot exists for "' + m.source + '", so ' + metricKey + ' cannot be stamped. ' +
      'Run the ingest before requesting this metric — an unstamped number is not shippable.'
    );
  }

  return {
    metric: metricKey, label: m.label, value,
    unit: m.unit || null,
    derived: !!m.derived,
    note: m.note || null,
    provenance: prov,
    fallback_used: usedFallback,
    // Never buried in a footnote: the age of a number belongs beside it.
    as_of_label: prov.as_of + (prov.age_days > 0 ? ` (${prov.age_days} day${prov.age_days === 1 ? '' : 's'} old)` : ' (today)'),
    ...extra,
  };
}

// --- the gates -------------------------------------------------------------

function assertProvenance(cells) {
  for (const c of [].concat(cells)) {
    if (!c || !c.provenance || !c.provenance.source || !c.provenance.as_of) {
      throw new ProvenanceError('A value reached the output without a source and an as-of date: ' + JSON.stringify(c).slice(0, 200));
    }
  }
  return true;
}

/**
 * The scope gate. Internal artefacts may carry derived figures; external ones
 * may not. In Stage 1 the only derived figure is the carriage composite, but the
 * mechanism is the one that will gate the frozen baseline and the seasonal index
 * in Stage 4, so it is built and tested now rather than retrofitted.
 */
function assertScope(cells, scope) {
  if (scope !== SCOPE.EXTERNAL) return { ok: true, stripped: [] };
  const stripped = [];
  for (const c of [].concat(cells)) {
    if (c.derived) {
      stripped.push(c.metric);
    }
    if (c.provenance && c.provenance.licence_class === 'platform_terms') {
      throw new PolicyError(
        'Blocked: "' + c.metric + '" comes from ' + c.provenance.source_name + ', which is held under platform terms rather than a redistribution licence. ' +
        'It may inform internal analysis and may not appear in a client-facing artefact.',
        'licence_class'
      );
    }
  }
  if (stripped.length) {
    throw new PolicyError(
      'Blocked: ' + stripped.join(', ') + ' ' + (stripped.length === 1 ? 'is a derived figure' : 'are derived figures') +
      ' and derived figures are not permitted in the public domain. ' +
      'They are available for internal planning; an external artefact must fall back to a direct source output.',
      'no_derivation_for_public_domain'
    );
  }
  return { ok: true, stripped: [] };
}

/**
 * Every artefact carries a footnote naming its sources and their as-of dates.
 * Fair usage requires this for currency data; applying it to everything from
 * Stage 1 means the habit is already in place when currency arrives.
 */
function footnote(cells) {
  const seen = new Map();
  for (const c of [].concat(cells)) {
    const p = c.provenance;
    if (!p) continue;
    if (!seen.has(p.source)) seen.set(p.source, p);
  }
  return [...seen.values()]
    .map((p) => `${p.source_name}, as on ${p.as_of}${p.age_days > 30 ? ` (${p.age_days} days old)` : ''}`)
    .join('; ');
}

// --- the state view --------------------------------------------------------
// Digital data carries the state natively; currency data carries the market. A
// state-wise view therefore shows both, with the coverage class attached, and
// the co-members listed wherever the class is Shared so nothing is implied by
// omission. In Stage 1 there is no currency, so the currency column reports
// honestly that it awaits a tenant licence.

function stateView() {
  return geography.all().map((s) => {
    const attached = geography.attachCurrency(s.code, null);
    return {
      ...attached,
      currency_status: s.coverage_class === geography.CLASS.NOT_REPORTED
        ? 'not separately reported by BARC'
        : 'awaiting a tenant BARC licence (Stage 4)',
      // The commons carries no state-level channel data yet: a channel's
      // permission is national. Anything claiming otherwise would be invented.
      commons_note: 'Channel permissions are national. State-level signal arrives with the digital layer in Stage 3.',
    };
  });
}

// A single guarded entry point, so nothing can reach an artefact by another route.
function emit(cells, opts = {}) {
  const scope = opts.scope || SCOPE.INTERNAL;
  const list = [].concat(cells);
  assertProvenance(list);
  assertScope(list, scope);
  for (const c of list) {
    if (c.geography) geography.guardApportionment(opts.operation || 'display', c.geography);
  }
  return {
    scope,
    cells: list,
    footnote: footnote(list),
    generated_at: new Date().toISOString(),
  };
}

module.exports = {
  SCOPE, METRICS, cell, emit, footnote, stateView,
  assertProvenance, assertScope, provenanceFor,
  PolicyError, ProvenanceError,
};
