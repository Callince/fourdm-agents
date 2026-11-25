// States / cities: resolution, evidence-weighted detection, the effect on
// creators, base imports and brief validation. Offline.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/regions');
const M = require('../lib/metrics');
const B = require('../lib/base');

test('states, cities and old names resolve to the right state', () => {
  assert.deepStrictEqual([R.resolve('India', 'Bombay').name, R.resolve('India', 'Bombay').state], ['Mumbai', 'Maharashtra']);
  assert.strictEqual(R.resolve('India', 'Bangalore').state, 'Karnataka');
  assert.strictEqual(R.resolve('UAE', 'Abu Dhabi').kind, 'state');
  assert.strictEqual(R.resolve('United States', 'CA').name, 'California');
  assert.strictEqual(R.resolve('United States', 'Austin').state, 'Texas');
  assert.strictEqual(R.resolve('India', 'Atlantis'), null);
  assert.ok(R.list('Saudi Arabia').states.length >= 10);
});

test('detection weighs post locations and bio over captions, and skips ambiguous words', () => {
  const x = R.detect('India', { locations: ['Bandra West, Mumbai'], bio: 'Coach | Pune', captions: Array(12).fill('weekend in bangalore') });
  assert.strictEqual(x.state, 'Maharashtra');
  assert.strictEqual(R.detect('United States', { bio: 'Mobile photographer, reading a lot', captions: [] }).state, null);
  assert.strictEqual(R.detect('United Arab Emirates', { bio: 'Dubai based', captions: [] }).state, 'Dubai');
});

test('creators get their state and whether it is one the brief asked for', () => {
  const mk = (h, bio, loc) => ({ id: `instagram:${h}`, platform: 'instagram', handle: h, followers: 20000, bio, posts: Array.from({ length: 8 }, (_, i) => ({ id: h + i, url: h + i, caption: 'gym day', likes: 500, comments: 20, timestamp: new Date(Date.now() - i * 864e5 * 3).toISOString(), location: i < 2 ? loc : null })), sources: [] });
  const brief = { brand: 'X', category: 'fitness', geos: ['India'], regions: { India: [{ name: 'Karnataka', kind: 'state', state: 'Karnataka' }] }, competitors: [] };
  const { rows } = M.classify([mk('blr_fit', 'Bengaluru fitness coach', 'Indiranagar, Bengaluru'), mk('mum_fit', 'Mumbai', 'Mumbai, Maharashtra'), mk('nowhere', 'love the gym', null)], brief);
  const by = h => rows.find(r => r.handle === h).geo;
  assert.deepStrictEqual([by('blr_fit').state, by('blr_fit').region_match], ['Karnataka', 'in state']);
  assert.deepStrictEqual([by('mum_fit').state, by('mum_fit').region_match], ['Maharashtra', 'elsewhere']);
  assert.strictEqual(by('nowhere').region_match, 'unknown');
});

test('imported city fills the state; the base filters by state', () => {
  B.upsertMany([{ platform: 'instagram', handle: 'gurgaon_eats', country: 'India', city: 'Gurgaon' }, { platform: 'tiktok', handle: 'riyadh_runs', country: 'KSA', state: 'Riyadh Region' }], { source: 'import:t.csv' });
  const g = B.get('instagram:gurgaon_eats');
  assert.deepStrictEqual([g.country, g.state, g.city], ['India', 'Haryana', 'Gurugram']);
  assert.strictEqual(B.search({ state: 'Haryana' }).total, 1);
  assert.ok(B.get('tiktok:riyadh_runs').state);
});

test('the brief rejects unknown places and keeps known ones', () => {
  const { briefFrom } = require('../server');
  const base = { brand: 'X', category: 'fitness', geos: ['India'], platforms: ['instagram'], budget: 1000, tiers: { micro: 2 } };
  assert.deepStrictEqual(briefFrom({ ...base, regions: { India: ['Bombay', 'Karnataka'] } }).regions.India.map(x => `${x.kind}:${x.name}:${x.state}`), ['city:Mumbai:Maharashtra', 'state:Karnataka:Karnataka']);
  assert.throws(() => briefFrom({ ...base, regions: { India: ['Gotham'] } }), /not a state or city/);
});
