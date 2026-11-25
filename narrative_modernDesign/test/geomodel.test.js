// Small-area model against synthetic data with a known truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-geomodel-${process.pid}.sqlite`);
const { fitModel, placeSet } = await import('../lib/geomodel.js');

function rand(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const pick = (r, dist) => { let u = r(), acc = 0; for (const [k, p] of dist) { acc += p; if (u < acc) return k; } return dist.at(-1)[0]; };

// Truth: where posts come from, by platform. Cities sit inside their districts and states.
const TRUTH = {
  youtube: [['T:TN:Chennai', 0.30], ['T:TN:Madurai', 0.10], ['T:KA:Bengaluru', 0.25], ['T:MH:Mumbai', 0.20], ['S:KL', 0.15]],
  mastodon: [['T:KA:Bengaluru', 0.40], ['T:MH:Pune', 0.25], ['T:TN:Chennai', 0.20], ['S:DL', 0.15]],
};
// Share of items whose place can be read, by platform (missing at random within platform).
const READ = { youtube: 0.35, mastodon: 0.6 };

function world(seed, n) {
  const r = rand(seed), items = [], truth = new Map();
  for (let i = 0; i < n; i++) {
    const stratum = r() < 0.7 ? 'youtube' : 'mastodon';
    const place = pick(r, TRUTH[stratum]); const all = placeSet([{ place, confidence: 'high' }]);
    for (const p of all) truth.set(p, (truth.get(p) || 0) + 1);
    items.push({ stratum, places: r() < READ[stratum] ? all : new Set() });
  }
  return { items, truth };
}
function corpusFrom(items) { const c = new Map(); let placed = 0; for (const it of items) if (it.places.size) { placed++; for (const p of it.places) c.set(p, (c.get(p) || 0) + 1); } c.set('*', placed); return c; }

test('scaled-up totals match the full truth at state and city level, beating the naive scale-up', () => {
  const corpus = corpusFrom(world(7, 3000).items);
  let tot = 0, err = 0, naive = 0, inside = 0, cells = 0;
  for (let w = 0; w < 8; w++) {
    const { items, truth } = world(200 + w, 4000); const placed = items.filter((it) => it.places.size).length;
    for (const level of ['state', 'city']) {
      const out = fitModel(items, corpus, level, { seed: w });
      assert.ok(out.validation.accuracy >= 0.93, `${level} back-test accuracy ${out.validation.accuracy}`);
      for (const c of out.cells) {
        const t = truth.get(c.place);
        assert.ok(c.estimate >= c.observed, 'never below what was observed');
        tot += t; err += Math.abs(c.estimate - t); naive += Math.abs((c.observed / placed) * items.length - t);
        if (t >= c.lo && t <= c.hi) inside++; cells++;
      }
    }
  }
  assert.ok(1 - err / tot >= 0.95, `accuracy against the truth ${(1 - err / tot).toFixed(3)}`);
  assert.ok(err < naive * 0.6, 'stratified estimate well ahead of placed-share × total');
  assert.ok(inside / cells >= 0.85, `truth inside the 95% interval for ${inside} of ${cells}`);
});

test('privacy floor pools small "From" cells, and too little data is refused', () => {
  const corpus = corpusFrom(world(5, 500).items);
  const { items } = world(17, 300);
  const out = fitModel(items, corpus, 'city', { seed: 1, privacyMin: 20 });
  assert.ok(out.cells.every((c) => c.observed >= 20));
  assert.ok(out.pooled == null || out.pooled.observed < 20 * out.pooled.places);
  const few = fitModel(items.slice(0, 12), corpus, 'state');
  assert.match(few.error, /Not enough placed items/);
});
