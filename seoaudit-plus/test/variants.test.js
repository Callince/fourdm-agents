// Close-variant merging (lib/keywords.js mergeVariants): Google Ads gives a
// group of near-identical searches ONE volume, spelling and spacing variants included.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../lib/keywords');

const series = vals => vals.map((v, i) => ({ y: 2026, m: i + 1, v }));
const S1 = series([9900, 9900, 6600, 6600, 6600, 8100, 9900, 9900, 14800, 14800, 14800, 14800]);

test('variants: spellings and spacings with the same volume + varying 12-month series merge', () => {
  const rows = [{ keyword: 'e scooty', volume: 9900, monthly: S1, tier: 0 }, { keyword: 'escooter', volume: 9900, monthly: S1, tier: 0 },
    { keyword: 'scooty under 50000', volume: 6600, monthly: series([8100, 8100, 6600, 5400, 6600, 5400, 6600, 6600, 6600, 6600, 5400, 5400]), tier: 1 },
    { keyword: 'scooter under 50000', volume: 6600, monthly: series([8100, 8100, 6600, 5400, 6600, 5400, 6600, 6600, 6600, 6600, 5400, 5400]), tier: 1 }];
  assert.strictEqual(K.mergeVariants(rows, []), 2);
  assert.deepStrictEqual(rows.filter(r => !r.variant_of).map(r => [r.keyword, r.variants]), [['escooter', ['e scooty']], ['scooty under 50000', ['scooter under 50000']]]);
});

test('variants: a flat series or a different spelling stem never merges on the figure alone', () => {
  const flat = series(Array(12).fill(1000));
  const rows = [{ keyword: 'scooty', volume: 1000, monthly: flat }, { keyword: 'scooter', volume: 1000, monthly: flat },
    { keyword: 'ather rizta', volume: 9900, monthly: S1 }, { keyword: 'hero vida', volume: 9900, monthly: S1 }];
  assert.strictEqual(K.mergeVariants(rows, []), 0);
});

test('nearSpelling: two edits, same start, 5+ letters', () => {
  assert.ok(K.nearSpelling('scooty', 'scooter'));
  assert.ok(K.nearSpelling('escooty', 'escooter'));
  assert.ok(!K.nearSpelling('ather', 'other'));
  assert.ok(!K.nearSpelling('bike', 'bika'));
});
