// Golden-run regression: run #6 (Komaki, A 2026-07-01..07-31 vs B 2026-09-21..10-20).
// The run's recorded INPUTS are replayed through the pure functions; the key
// outputs must match what the run produced, within a small tolerance. A change
// that moves these numbers on purpose re-records the pair:
//   node test/fixtures/make-golden.js 6
// (portfolio.build() itself is async and calls live Google, so for the
// portfolio the bucketer, the SOV denominator and the calibration are
// replayed; its totals are kept as recorded values and checked for consistency.)
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/rank');
const PF = require('../lib/portfolio');
const IN = require('./fixtures/run6-inputs.json');
const G = require('./fixtures/run6-golden.json');

const TOL_PTS = 0.05;        // SOV / share percentage points
const TOL_REL = 0.005;       // clicks, searches: 0.5%
const near = (a, b, tol, what) => assert.ok(a != null && b != null && Math.abs(a - b) <= tol, `${what}: ${a} vs golden ${b} (tolerance ${tol})`);
const nearRel = (a, b, what) => near(a, b, Math.max(1, Math.abs(b) * TOL_REL), what);
const universe = { rows: IN.universe.map(r => ({ ...r })) };
const per = k => IN.periods.find(p => p.key === k);

test('golden #6: tracked set is recomputed exactly (same 120 keywords, same order)', () => {
  assert.deepStrictEqual(R.trackedSet(universe, IN.tracked_cap), G.tracked);
});

test('golden #6: narrative SOV A and B per domain', () => {
  const rows = R.sov(IN.rankRows, universe.rows, [], IN.curve, IN.domains).filter(x => x.cluster === '__narrative__');
  for (const p of ['A', 'B']) for (const d of IN.domains) {
    const got = rows.find(x => x.period === p && x.domain === d), want = G.sov[p][d];
    assert.ok(got && want, `${p} ${d} present`);
    near(got.sov, want.sov, TOL_PTS, `SOV ${p} ${d}`);
    near(got.share, want.share, TOL_PTS, `share ${p} ${d}`);
    nearRel(got.est_clicks, want.est_clicks, `est. clicks ${p} ${d}`);
    assert.strictEqual(got.demand, want.demand, `demand ${p}`);
    assert.strictEqual(got.keywords, want.keywords, `measured keywords ${p}`);
  }
});

test('golden #6: brandActual (Search Console clicks ÷ Google Ads searches) per period', () => {
  for (const p of ['A', 'B']) {
    const a = R.brandActual(G.tracked, universe.rows, IN.gsc[p], per(p)), w = G.brandActual[p];
    assert.strictEqual(a.keywords, w.keywords, `${p} keywords`);
    nearRel(a.searches, w.searches, `${p} searches`); nearRel(a.clicks, w.clicks, `${p} clicks`); nearRel(a.impressions, w.impressions, `${p} impressions`);
    near(a.click_share, w.click_share, 0.01, `${p} click share`); near(a.impression_share, w.impression_share, 0.01, `${p} impression share`);
    assert.ok(a.clicks <= a.impressions, `${p} clicks ≤ impressions`);
  }
});

test('golden #6: competitiveTrend coverage is consistent with the recomputed tracked set', () => {
  const ct = G.competitiveTrend;
  assert.ok(ct, 'run #6 has a like-for-like competitor trend');
  assert.strictEqual(ct.of, R.trackedSet(universe, IN.tracked_cap).length);
  assert.strictEqual(ct.coverage.tracked, ct.of);
  assert.strictEqual(ct.keywords, ct.bMethod === 'own history' ? ct.coverage.own : ct.coverage.snapshots);
  assert.ok(ct.keywords >= 0.6 * ct.of, `like-for-like coverage ${ct.keywords}/${ct.of} ≥ 60%`);
  for (const side of ['A', 'B']) {
    assert.deepStrictEqual(Object.keys(ct[side]).sort(), [...IN.domains].sort());
    assert.ok(Object.values(ct[side]).reduce((s, v) => s + v, 0) <= 100.05, `trend SOV ${side} ≤ 100`);
  }
});

test('golden #6: portfolio — SOV denominator and click calibration replay', () => {
  const vol = new Map(universe.rows.map(r => [r.keyword, r.volume]));
  const D = G.tracked.reduce((s, k) => s + (vol.get(k) || 0) * R.ctrAt(IN.curve, 1), 0);
  nearRel(Math.round(D), G.portfolio.sov_denominator, 'SOV denominator');
  const bB = R.brandActual(G.tracked, universe.rows, IN.gsc.B, per('B'));
  const narrB = R.sov(IN.rankRows, universe.rows, [], IN.curve, IN.domains).find(x => x.period === 'B' && x.cluster === '__narrative__' && x.domain === IN.domains[0]);
  const calib = Math.min(1, bB.clicks / narrB.est_clicks);
  near(Math.round(calib * 100) / 100, G.portfolio.calib, 0.005, 'click calibration');
  assert.ok(calib >= 0.01 && calib <= 1);
});

test('golden #6: portfolio — every ranked keyword lands in the same narrative bucket', () => {
  const bucketOf = PF.makeBucketer(IN.portfolio.buckets, IN.run.iso2);
  const uBy = new Map();
  for (const r of universe.rows) { uBy.set(r.keyword, r); for (const v of r.variants || []) if (!uBy.has(v)) uBy.set(v, r); }
  const drift = [];
  for (const r of IN.portfolio.ranked) {
    // portfolio.build's rowOf(): the universe row, else brand / unrelated from the keyword
    const row = uBy.get(r.keyword) || { branded: r.branded, unrelated: !r.branded && !r.relevant };
    const got = bucketOf(r.keyword, row), want = G.portfolio.narratives_by_keyword[r.keyword];
    if (got !== want) drift.push(`"${r.keyword}": ${got} ≠ ${want}`);
  }
  assert.deepStrictEqual(drift.slice(0, 10), [], `${drift.length} of ${IN.portfolio.ranked.length} keywords changed narrative`);
});

test('golden #6: portfolio totals — recorded and internally consistent', () => {
  const pr = G.portfolio.ranked, dist = pr.distribution;
  assert.strictEqual(dist.top3 + dist.top10 + dist.top20 + dist.beyond + dist.carousel_only, pr.total, 'distribution covers every ranked keyword');
  const shown = IN.portfolio.ranked.reduce((s, r) => s + (r.traffic || 0), 0);
  assert.ok(shown <= pr.est_clicks, 'top rows ≤ total traffic');
  for (const r of IN.portfolio.ranked) if (r.gsc) assert.ok(r.gsc.clicks <= r.gsc.impressions, `"${r.keyword}" clicks ≤ impressions`);
  const o = G.portfolio.opportunities;
  assert.ok(o.quick_wins <= o.total && o.quick_gain <= o.gain_clicks && o.gain_clicks >= 0);
});

test('golden #6: narrative SOV — one method, buckets, leader and gap consistent', () => {
  const N = G.narrativeSov;
  assert.match(N.method, /the same page for every brand/);
  assert.ok(N.keywords <= N.of);
  const bucketOf = PF.makeBucketer(IN.portfolio.buckets, IN.run.iso2);
  const uBy = new Map(universe.rows.map(r => [r.keyword, r]));
  const brand = IN.domains[0];
  assert.strictEqual(N.rows.reduce((s, n) => s + n.keywords, 0), N.keywords, 'narratives partition the checked keywords');
  for (const n of N.rows) {
    for (const k of n.examples) assert.strictEqual(bucketOf(k, uBy.get(k)), n.narrative, `"${k}" bucket`);
    assert.deepStrictEqual(Object.keys(n.sov).sort(), [...IN.domains].sort(), `${n.narrative}: every domain scored`);
    assert.ok(Object.values(n.sov).reduce((s, v) => s + v, 0) <= 100.05, `${n.narrative}: SOV ≤ 100`);
    const lead = IN.domains.filter(d => d !== brand).sort((a, b) => n.sov[b] - n.sov[a])[0];
    assert.strictEqual(n.sov[n.leader], n.sov[lead], `${n.narrative}: leader is the top competitor`);
    near(n.gap_pts, Math.max(0, n.leader_sov - n.brand_sov), 0.011, `${n.narrative}: gap`);
  }
});
