// Cost model (spec 6.3–6.9). Shown to the reader before any paid call is made.
import { TIERS, allocation, platformStates } from './social.js';

export const VIEW_COST = { T1: 0.0025, T2: 0.0026, T3: 0.0027, T4: 0.0029, T5: 0.0030 };
const CLASSIFY_PER_ITEM = 0.000015;      // GPT-OSS 120B classification
const CLUSTER_PER_1000 = 0.01;           // summary cards
const X_PER_READ = 0.005;

export function storyDataCost(tierId, mode, items) {
  const tier = TIERS.find((t) => t.id === tierId);
  const n = items ?? tier.items;
  const base = n * CLASSIFY_PER_ITEM + (n / 1000) * CLUSTER_PER_1000;
  const xReads = mode === 'base+x' ? Math.round(n * 0.2) : 0;
  return { base, x: xReads * X_PER_READ, total: base + xReads * X_PER_READ, xReads };
}

// Geo split multiplier (spec 6.9): placing items at city level matches 20–30%.
const MATCH = { country: 1, state: 0.5, city: 0.25, district: 0.06 };
export function estimate({ tier = 'T2', mode = 'base', geoLevel = null, geoCells = 1, readers = 1 } = {}) {
  const t = TIERS.find((x) => x.id === tier) || TIERS[1];
  let items = t.items;
  if (geoLevel && geoCells > 1) items = Math.round((t.items * geoCells) / (MATCH[geoLevel] || 1));
  const data = storyDataCost(t.id, mode, items);
  const view = VIEW_COST[t.id];
  const perReader = (r) => view + data.total / r;
  const readersFor = Math.max(1, Math.ceil(data.total / Math.max(1e-9, 0.005 - view)));
  const alloc = allocation(t.id, mode);
  const live = platformStates({ mode }).filter((p) => ['covered', 'partial', 'consented'].includes(p.state));
  return {
    tier: t, mode, items, geo: geoLevel ? { level: geoLevel, cells: geoCells, multiplier: items / t.items } : null,
    storyData: data, viewCost: view, perReader: { 1: perReader(1), 100: perReader(100), 1000: perReader(1000), 10000: perReader(10000) },
    readersForTarget: readersFor, targets: alloc.targets, livePlatforms: live.map((p) => p.name),
    credits: Math.ceil((data.total + view) * 1000) / 1000,
    note: live.length ? null : 'No social platform is reachable with the current access; the story will be built from news only.',
  };
}
