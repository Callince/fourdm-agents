'use strict';
// State-primary geography with BARC cluster support.
//
// The load-bearing rule, from section 6.2 of the architecture: a cluster number
// may be DISPLAYED against a state but must never be APPORTIONED to it.
// Splitting a Bihar-Jharkhand figure into a Bihar figure is interpolation, which
// BARC's fair usage policy bars, and it is also simply wrong because the two
// states have different channel ecosystems. The guard below makes apportionment
// impossible at the query layer rather than discouraged in the interface.

const CLASS = {
  DIRECT: 'direct',                 // state is coterminous with a BARC market
  DOMINANT: 'dominant',             // state is the overwhelming majority of a cluster
  SHARED: 'shared',                 // state is one meaningful member of a cluster
  SALES_REGION: 'sales_region',     // Delhi only: a commercial geography, not a state
  NOT_REPORTED: 'not_reported',     // no BARC market covers the territory
};

// state_code, name, BARC market or state group, coverage class, note
const STATES = [
  ['KA', 'Karnataka', 'Karnataka', CLASS.DIRECT, ''],
  ['KL', 'Kerala', 'Kerala', CLASS.DIRECT, ''],
  ['OD', 'Odisha', 'Odisha', CLASS.DIRECT, ''],
  ['RJ', 'Rajasthan', 'Rajasthan', CLASS.DIRECT, ''],
  ['WB', 'West Bengal', 'West Bengal', CLASS.DIRECT, ''],

  ['GJ', 'Gujarat', 'Gujarat-DNH', CLASS.DOMINANT, ''],
  ['MH', 'Maharashtra', 'Maharashtra-Goa', CLASS.DOMINANT, ''],
  ['TN', 'Tamil Nadu', 'Tamil Nadu-Puducherry', CLASS.DOMINANT, ''],
  ['UP', 'Uttar Pradesh', 'Uttar Pradesh-Uttarakhand', CLASS.DOMINANT, ''],
  ['PB', 'Punjab', 'Punjab-Chandigarh', CLASS.DOMINANT, ''],
  ['MP', 'Madhya Pradesh', 'Madhya Pradesh-Chhattisgarh', CLASS.DOMINANT, ''],

  ['AP', 'Andhra Pradesh', 'Andhra Pradesh-Telangana', CLASS.SHARED, ''],
  ['TG', 'Telangana', 'Andhra Pradesh-Telangana', CLASS.SHARED, ''],
  ['BR', 'Bihar', 'Bihar-Jharkhand', CLASS.SHARED, ''],
  ['JH', 'Jharkhand', 'Bihar-Jharkhand', CLASS.SHARED, ''],
  ['CG', 'Chhattisgarh', 'Madhya Pradesh-Chhattisgarh', CLASS.SHARED, ''],
  ['UK', 'Uttarakhand', 'Uttar Pradesh-Uttarakhand', CLASS.SHARED, ''],
  ['GA', 'Goa', 'Maharashtra-Goa', CLASS.SHARED, ''],
  ['AS', 'Assam', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['AR', 'Arunachal Pradesh', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['MN', 'Manipur', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['ML', 'Meghalaya', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['MZ', 'Mizoram', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['NL', 'Nagaland', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['TR', 'Tripura', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['SK', 'Sikkim', 'Assam / North East / Sikkim', CLASS.SHARED, ''],
  ['HR', 'Haryana', 'Haryana-Himachal Pradesh-Jammu & Kashmir', CLASS.SHARED,
    'This group appears in BARC panel design tables but not in the nineteen-market list on the public data page. Confirm reportability from the tenant’s own YUMI market list at onboarding.'],
  ['HP', 'Himachal Pradesh', 'Haryana-Himachal Pradesh-Jammu & Kashmir', CLASS.SHARED,
    'Confirm reportability from the tenant’s own YUMI market list at onboarding.'],
  ['JK', 'Jammu & Kashmir (UT)', 'Haryana-Himachal Pradesh-Jammu & Kashmir', CLASS.SHARED,
    'Confirm reportability from the tenant’s own YUMI market list at onboarding.'],
  ['CH', 'Chandigarh (UT)', 'Punjab-Chandigarh', CLASS.SHARED, ''],
  ['PY', 'Puducherry (UT)', 'Tamil Nadu-Puducherry', CLASS.SHARED, ''],
  ['DN', 'Dadra & Nagar Haveli and Daman & Diu (UT)', 'Gujarat-DNH', CLASS.SHARED, ''],

  ['DL', 'Delhi (NCT)', 'Delhi sales region', CLASS.SALES_REGION,
    'BARC’s Delhi sales region is a commercial geography and is not coterminous with the National Capital Territory. Never equate the two.'],

  ['LA', 'Ladakh (UT)', null, CLASS.NOT_REPORTED,
    'Part of Jammu & Kashmir before the 2019 reorganisation; may or may not sit inside the Haryana-HP-J&K group in current BARC definitions. Verify at onboarding.'],
  ['AN', 'Andaman & Nicobar Islands (UT)', null, CLASS.NOT_REPORTED, ''],
  ['LD', 'Lakshadweep (UT)', null, CLASS.NOT_REPORTED, ''],
];

// Town classes permitted under BARC fair usage. A combination outside this list
// (a single city, or a state crossed with a town class) is expressly prohibited.
const TOWN_CLASSES = ['Megacity', 'Urban 10-75L', 'Urban 1-10L', 'Urban below 1L', 'Rural'];
const TOWN_AGGREGATES = ['India Urban', 'Six Mega Cities', 'India 10-75L', 'India below 10L', 'India Rural', 'HSM Urban', 'HSM Rural', 'HSM'];

const byCode = new Map(STATES.map((s) => [s[0], row(s)]));
const byName = new Map(STATES.map((s) => [norm(s[1]), row(s)]));

function norm(s) { return String(s || '').toLowerCase().replace(/\(ut\)|\(nct\)/g, '').replace(/[^a-z]/g, ''); }

function row(s) {
  return { code: s[0], name: s[1], market: s[2], coverage_class: s[3], note: s[4] };
}

function all() { return STATES.map(row); }

function get(codeOrName) {
  const k = String(codeOrName || '').toUpperCase();
  return byCode.get(k) || byName.get(norm(codeOrName)) || null;
}

// Every other state sharing this state's market. Shown so nothing is implied by
// omission when a cluster figure is displayed against one member.
function coMembers(code) {
  const s = get(code);
  if (!s || !s.market) return [];
  return all().filter((x) => x.market === s.market && x.code !== s.code).map((x) => x.name);
}

function summary() {
  const c = {};
  for (const s of all()) c[s.coverage_class] = (c[s.coverage_class] || 0) + 1;
  return { total: STATES.length, ...c };
}

// ---------------------------------------------------------------------------
// The anti-apportionment guard.
//
// Any attempt to turn a market figure into a state figure by dividing it — by
// population, television households, area, or a share weight — is rejected here.
// The caller gets an error, not a warning, because a warning is something a
// planner learns to click through.
// ---------------------------------------------------------------------------

class ApportionmentError extends Error {
  constructor(msg) { super(msg); this.name = 'ApportionmentError'; this.code = 'APPORTIONMENT_BLOCKED'; }
}

// Attach a market-level currency figure to a state. Returns a display object
// that carries the market it actually belongs to, never a state-level number.
function attachCurrency(stateCode, figure) {
  const s = get(stateCode);
  if (!s) throw new Error('unknown state: ' + stateCode);
  if (s.coverage_class === CLASS.NOT_REPORTED) {
    return {
      state: s.name, state_code: s.code, market: null, coverage_class: s.coverage_class,
      value: null, unavailable: true,
      label: 'Currency unavailable for ' + s.name + ' — no BARC market covers this territory',
      note: s.note,
    };
  }
  return {
    state: s.name, state_code: s.code, market: s.market, coverage_class: s.coverage_class,
    value: figure == null ? null : figure,
    is_market_figure: true,
    co_members: s.coverage_class === CLASS.SHARED ? coMembers(s.code) : [],
    label: labelFor(s),
    note: s.note,
  };
}

function labelFor(s) {
  switch (s.coverage_class) {
    case CLASS.DIRECT: return s.name + ' (BARC market: ' + s.market + ')';
    case CLASS.DOMINANT: return s.market + ' — read for ' + s.name + ' (dominant member)';
    case CLASS.SHARED: return s.market + ' — cluster figure, ' + s.name + ' is one of ' + (coMembers(s.code).length + 1) + ' members';
    case CLASS.SALES_REGION: return s.market + ' — a BARC sales region, not the state of Delhi';
    default: return s.name + ' — not separately reported';
  }
}

// Called by the query engine before any arithmetic on a currency cell.
function guardApportionment(op, cell) {
  const DIVIDERS = /divide|apportion|prorate|pro-rate|split|per_capita|share_of|weight_by/i;
  if (DIVIDERS.test(String(op)) && cell && cell.is_market_figure) {
    throw new ApportionmentError(
      'Blocked: "' + op + '" would apportion the ' + cell.market + ' market figure to ' + cell.state + '. ' +
      'Deriving a state number from a multi-state market is interpolation, which BARC fair usage prohibits, ' +
      'and the member states have different channel ecosystems. Display the market figure with its coverage class instead.'
    );
  }
  return true;
}

function validateTownClass(value) {
  if (!value) return { ok: true };
  if (TOWN_CLASSES.includes(value) || TOWN_AGGREGATES.includes(value)) return { ok: true };
  return { ok: false, reason: 'Town class "' + value + '" is outside the BARC fair usage whitelist. Permitted: ' + TOWN_CLASSES.concat(TOWN_AGGREGATES).join(', ') + '.' };
}

// A state crossed with a town class ("Gujarat 10-75L") is expressly prohibited.
function validateGeographyCut(cut) {
  if (cut && cut.state && cut.town_class) {
    return { ok: false, reason: 'A state crossed with a town class ("' + get(cut.state).name + ' ' + cut.town_class + '") is expressly prohibited by BARC fair usage. Use one complete market, or one complete town class.' };
  }
  if (cut && cut.town_class) return validateTownClass(cut.town_class);
  return { ok: true };
}

module.exports = {
  CLASS, STATES, TOWN_CLASSES, TOWN_AGGREGATES,
  all, get, coMembers, summary, attachCurrency, guardApportionment,
  validateTownClass, validateGeographyCut, ApportionmentError,
};
