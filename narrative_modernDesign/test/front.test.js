// Unfolding now by geography: which market an outlet publishes for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-front-${process.pid}.sqlite`);
const { marketsOf } = await import('../lib/front.js');

test('an outlet counts for the market it publishes for', () => {
  const m = (region) => marketsOf({ region });
  assert.deepEqual(m('National (Chennai)'), ['National']);
  assert.deepEqual(m('Global (London)'), ['International']);
  assert.deepEqual(m('Tamil Nadu'), ['Tamil Nadu']);
  assert.deepEqual(m('Chennai'), ['Tamil Nadu'], 'a city desk counts for its state');
  assert.deepEqual(m('Andhra Pradesh, Telangana'), ['Andhra Pradesh', 'Telangana']);
  assert.deepEqual(m('Mumbai, Indore'), ['Maharashtra', 'Madhya Pradesh']);
  assert.deepEqual(m('Marketing and brand news'), ['National'], 'trade and topic desks are national');
  assert.deepEqual(m('UAE'), ['UAE']);
  assert.deepEqual(m(''), []);
});
