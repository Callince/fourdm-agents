// Which model each agent runs on.
//
// Every agent is offered the eight open-weight models ranked best for its
// profile (catalogue.top8). The pre-selected default is the best of those
// eight, lightly load-balanced across the network: without balancing, one lab's
// current flagship wins nearly every profile and all sixteen agents queue on a
// single provider — one bad hour there stops the whole audit. Reuse is
// penalised, never forbidden, and only models within 15% of the agent's best are
// eligible for the rebalancing, so no agent is pushed onto a weak model for the
// sake of spread. The user can override any agent in the Models panel.
const { getSetting, setSetting } = require('../db');
const catalogue = require('./catalogue');
const { AGENTS, BUILDER } = require('./agents');

const ALL = [...AGENTS, BUILDER, { key: 'ocr', name: 'Image & video text reader (OCR)', profile: 'vision' }];
const profileOf = key => (ALL.find(a => a.key === key) || {}).profile || 'structured';

let cache = null, cacheAt = 0;
function assignment() {
  const stamp = catalogue.status().fetchedAt;
  if (cache && cacheAt === stamp) return cache;
  const usage = {}, vendor = {}, out = {};
  for (const a of ALL) {
    const list = catalogue.top8(a.profile);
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

const rosterFor = key => catalogue.top8(profileOf(key));
const defaultFor = key => assignment()[key] || (rosterFor(key)[0] || {}).id || 'z-ai/glm-5.3';

/* Fast mode: from each agent's own top 8, the best of the low-cost "flash"-class
   models (≤ $0.03 per typical run). Price is the reliable public proxy for
   speed on OpenRouter — the small/flash variants are the ones that answer in
   seconds — and they are still chosen per agent on its profile's ranking,
   load-balanced across labs like the default assignment. */
let fastCache = null, fastAt = null;
function fastAssignment() {
  const stamp = catalogue.status().fetchedAt;
  if (fastCache && fastAt === stamp) return fastCache;
  const usage = {}, out = {};
  for (const a of ALL) {
    const list = catalogue.top8(a.profile);
    const quick = list.filter(m => m.runUsd <= 0.03);
    const pool = quick.length ? quick : list;
    if (!pool.length) continue;
    const pick = pool.map(m => ({ m, adj: m.score - 0.12 * (usage[m.id] || 0) })).sort((x, y) => y.adj - x.adj)[0].m;
    out[a.key] = pick.id;
    usage[pick.id] = (usage[pick.id] || 0) + 1;
  }
  fastCache = out; fastAt = stamp;
  return out;
}

function modelFor(key, speed) {
  const o = (getSetting(`model_${key}`) || '').trim();
  // An override must still be an eligible open-weight model in the live
  // catalogue; a retired or mistyped id falls back to the computed default.
  if (o && catalogue.byId(o)) return o;
  if (speed !== 'thorough') return fastAssignment()[key] || defaultFor(key);
  return defaultFor(key);
}
function setModel(key, id) {
  if (!id || id === defaultFor(key)) { setSetting(`model_${key}`, ''); return defaultFor(key); }
  if (!catalogue.byId(id)) throw new Error(`${id} is not an eligible open-weight model in the current OpenRouter catalogue`);
  setSetting(`model_${key}`, id);
  return id;
}
const nameOf = id => (catalogue.byId(id) || {}).name || id;

function panel() {
  return ALL.map(a => ({
    key: a.key, name: a.name, profile: a.profile, selected: modelFor(a.key, 'thorough'), default: defaultFor(a.key),
    fast: modelFor(a.key, 'fast'), overridden: !!(getSetting(`model_${a.key}`) || '').trim(),
    roster: rosterFor(a.key).map((m, i) => ({ id: m.id, name: m.name, vendor: m.vendor, rank: i + 1, score: m.score, runUsd: m.runUsd,
      context: m.context, intel: m.intel, code: m.code, vision: m.vision }))
  }));
}

module.exports = { modelFor, setModel, defaultFor, rosterFor, nameOf, panel, profileOf };
