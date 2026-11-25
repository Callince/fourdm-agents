// Crawl allocation: a story's page budget is split across source categories
// (major newspapers, TV, regional, city pages, ...) by their shares. Budget a
// category cannot use, because the index holds too few relevant reports from
// it, flows to the categories that still have candidates (water-filling), so
// the crawl stays as broad as the evidence allows without idling. Within a
// category the best-scoring reports go first, and no host takes more than
// `perHost` pages, so one outlet cannot crowd out the rest.
import { CATEGORIES } from './sources.js';
import { getSetting } from './db.js';

// Pages fetched per story, by social tier (cached full articles are free).
export const BUDGET = { T1: 80, T2: 140, T3: 200, T4: 260, T5: 320 };
// Seconds the crawl may run, by tier. First facts arrive long before this.
export const WINDOW = { T1: 16, T2: 20, T3: 24, T4: 28, T5: 32 };

export function shares() {
  const saved = getSetting('crawl_shares', null) || {};
  const raw = CATEGORIES.map((c) => [c.id, Math.max(0, saved[c.id] ?? c.share)]);
  const sum = raw.reduce((s, [, v]) => s + v, 0) || 1;
  return Object.fromEntries(raw.map(([k, v]) => [k, v / sum]));
}

// candidates: [{ id, host, category, score, full }]; returns picks and the plan per category.
export function allocate(candidates, budget, share = shares(), { perHost = 6, taken = new Map() } = {}) {
  const by = new Map(CATEGORIES.map((c) => [c.id, []]));
  for (const c of candidates) (by.get(c.category) || by.get('other')).push(c);
  for (const list of by.values()) list.sort((a, b) => b.score - a.score);
  const hostCount = new Map(taken);
  const quota = new Map(CATEGORIES.map((c) => [c.id, 0])), picked = new Map(CATEGORIES.map((c) => [c.id, []]));
  const cursor = new Map(CATEGORIES.map((c) => [c.id, 0]));
  let left = budget;
  // Cached articles cost nothing: take every relevant one, they only add depth.
  for (const [cat, list] of by) for (const c of list) if (c.full === 1 && (hostCount.get(c.host) || 0) < perHost * 2) { picked.get(cat).push(c); hostCount.set(c.host, (hostCount.get(c.host) || 0) + 1); }
  const nextFor = (cat) => {
    const list = by.get(cat); let i = cursor.get(cat);
    while (i < list.length) { const c = list[i++]; if (c.full === 1) continue; if ((hostCount.get(c.host) || 0) >= perHost) continue; cursor.set(cat, i); return c; }
    cursor.set(cat, i); return null;
  };
  const open = new Set(CATEGORIES.map((c) => c.id));
  while (left > 0 && open.size) {
    const sum = [...open].reduce((s, k) => s + (share[k] || 0), 0) || 1;
    const round = left; let spent = 0;
    for (const cat of [...open]) {
      const want = Math.max(1, Math.floor((round * (share[cat] || 0)) / sum));
      let got = 0;
      while (got < want && spent < round) {
        const c = nextFor(cat); if (!c) { open.delete(cat); break; }
        picked.get(cat).push(c); hostCount.set(c.host, (hostCount.get(c.host) || 0) + 1); got++; spent++;
      }
      quota.set(cat, quota.get(cat) + got);
    }
    left -= spent; if (!spent) break;
  }
  const plan = CATEGORIES.map((c) => ({ id: c.id, name: c.name, share: share[c.id] || 0, target: Math.round(budget * (share[c.id] || 0)), available: by.get(c.id).length, fetch: quota.get(c.id), cached: picked.get(c.id).filter((x) => x.full === 1).length }));
  return { picks: [...picked.values()].flat(), plan, unused: left, hostCount };
}
