// lib/validate.js: each invariant passes on a clean run and fails on the bug
// class it exists to catch.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../lib/validate');

const monthly = base => Array.from({ length: 12 }, (_, i) => ({ y: 2026, m: i + 1, v: base + i * 10 }));
function clean() {
  const rows = [
    { keyword: 'electric scooter', volume: 1000, monthly: monthly(900), classes: ['primary'], tier: 1 },
    { keyword: 'ev scooter', volume: 500, monthly: monthly(400), classes: ['secondary'], tier: 1 }
  ];
  const rk = [];
  for (const p of ['A', 'B']) for (const k of ['electric scooter', 'ev scooter']) for (const d of ['x.com', 'y.com'])
    rk.push({ period: p, keyword: k, domain: d, position: d === 'x.com' ? 2 : 5, source: p === 'B' ? 'dfs:serp(mobile, 6 cities)' : 'dfs:historical@2026-07-15' });
  return {
    run: { started_at: '2026-10-24T07:50:13Z' },
    st: {
      keywords: { rows },
      rankings: { tracked: ['electric scooter', 'ev scooter'], rows: rk, coverage: { A: { serp: 2, of: 2 }, B: { serp: 2, of: 2 } },
        sovRows: ['A', 'B'].flatMap(p => [{ period: p, cluster: '__narrative__', domain: 'x.com', sov: 40, share: 70 }, { period: p, cluster: '__narrative__', domain: 'y.com', sov: 17, share: 30 }]),
        brandActual: { B: { clicks: 50, impressions: 400 } } },
      portfolio: { calib: 0.2, live: { checked: 95, requested: 100 }, ranked: { rows: [{ keyword: 'electric scooter', volume: 1000, narrative: 'Core category', gsc: { clicks: 5, impressions: 50 } }] },
        opportunities: { rows: [{ keyword: 'ev scooter', current: 9, target: 3, gain_clicks: 20 }, { keyword: 'electric scooter', current: null, target: 7, gain_clicks: 0 }] },
        narratives: { method: 'live Google, the same page for every brand', rows: [{ narrative: 'Core category', sov: { 'x.com': 30, 'y.com': 20 } }] } },
      strategy: { clickCalib: { factor: 0.2, actual: 50, modelled: 250 }, portfolio: [{ keyword: 'ev scooter', current: 5, target: 3, gain_clicks: 4 }] },
      dashboard: { domain: 'x.com', periods: [{ key: 'A', to: '2026-07-31', live: false }, { key: 'B', to: '2026-10-20', live: true }], gsc: { B: { totals: { clicks: 10, impressions: 100 } } } }
    }
  };
}
const run = mut => { const c = clean(); if (mut) mut(c.st, c); return V.check(c.st, { run: c.run }); };
const status = (r, id) => r.checks.find(c => c.id === id).ok;

test('validate: a clean run passes every check', () => {
  const r = run();
  assert.deepStrictEqual(r.checks.filter(c => c.ok !== true).map(c => `${c.id}: ${c.detail}`), []);
  assert.strictEqual(r.ok, true);
});

test('validate: a close-variant group counted twice fails (tracked and ranked)', () => {
  assert.strictEqual(status(run(st => { st.keywords.rows.push({ keyword: 'scooter electric', volume: 1000, monthly: monthly(900), tier: 1 }); st.rankings.tracked.push('scooter electric'); }), 'variants.once'), false);
  assert.strictEqual(status(run(st => { st.keywords.rows.push({ keyword: 'escooter', volume: 1000, monthly: monthly(900) }); st.portfolio.ranked.rows.push({ keyword: 'escooter', volume: 1000, narrative: 'Core category' }); }), 'variants.once'), false);
});

test('validate: SOV over 100, clicks over impressions, excluded rows in the tracked set', () => {
  assert.strictEqual(status(run(st => { st.rankings.sovRows[0].share = 90; }), 'sov.le100'), false);
  assert.strictEqual(status(run(st => { st.portfolio.ranked.rows[0].gsc.clicks = 60; }), 'gsc.clicks_le_impr'), false);
  for (const flag of ['branded', 'competitor_brand', 'other_brand', 'offcategory', 'offtopic'])
    assert.strictEqual(status(run(st => { st.keywords.rows[1][flag] = flag === 'other_brand' ? 'simpleenergy.in' : true; }), 'tracked.clean'), false, flag);
});

test('validate: negative gains and targets no better than current fail', () => {
  assert.strictEqual(status(run(st => { st.portfolio.opportunities.rows[0].gain_clicks = -3; }), 'opps.sane'), false);
  assert.strictEqual(status(run(st => { st.strategy.portfolio[0].target = 5; }), 'opps.sane'), false);
});

test('validate: brand scored from Search Console while competitors have no data fails one-method', () => {
  const r = run(st => { for (const x of st.rankings.rows) if (x.period === 'A') { if (x.domain === 'x.com') x.source = 'gsc avg 2026-07-01→2026-07-31'; else { x.source = 'no data'; x.position = null; } } });
  assert.strictEqual(status(r, 'sov.one_method'), false);
  assert.match(r.checks.find(c => c.id === 'sov.one_method').detail, /period A: 2 keyword/);
});

test('validate: calibration out of range, thin live coverage, a recent B from snapshots', () => {
  assert.strictEqual(status(run(st => { st.strategy.clickCalib.factor = 0.004; }), 'calib.range'), false);
  assert.strictEqual(status(run(st => { st.portfolio.live.checked = 80; }), 'live.coverage'), false);
  assert.strictEqual(status(run(st => { st.dashboard.periods[1].live = false; }), 'periodB.live'), false);
  assert.strictEqual(status(run(st => { st.rankings.rows.find(x => x.period === 'B').source = 'dfs:historical@2026-09-01'; }), 'periodB.live'), false);
  // B that ended long before the run may come from snapshots
  assert.strictEqual(status(run((st, c) => { c.run.started_at = '2026-12-20T00:00:00Z'; st.dashboard.periods[1].live = false; }), 'periodB.live'), true);
});

test('rankings: a keyword measured only by the brand\'s Search Console average leaves SOV for every domain', () => {
  const R = require('../lib/rank');
  const rows = [
    { period: 'A', keyword: 'ev scooter', domain: 'x.com', position: 3.2, source: 'gsc avg 2026-07-01→2026-07-31' },
    { period: 'A', keyword: 'ev scooter', domain: 'y.com', position: null, source: 'no data' },
    { period: 'A', keyword: 'electric scooter', domain: 'x.com', position: 4, source: 'gsc avg 2026-07-01→2026-07-31' },   // y.com measured → kept
    { period: 'A', keyword: 'electric scooter', domain: 'y.com', position: 2, source: 'dfs:historical@2026-07-15' }];
  assert.strictEqual(R.__test.oneMethod(rows, 'x.com'), 1);
  assert.deepStrictEqual([rows[0].source, rows[0].position, rows[0].gsc_position], ['no data', null, 3.2]);
  assert.strictEqual(rows[2].source.slice(0, 3), 'gsc');
  const s = R.sov(rows, [{ keyword: 'ev scooter', volume: 900 }, { keyword: 'electric scooter', volume: 100 }], [], R.DEFAULT_CTR, ['x.com', 'y.com']).find(r => r.cluster === '__narrative__' && r.domain === 'y.com');
  assert.strictEqual(s.demand, 100);   // the unmeasured keyword left the denominator
});
