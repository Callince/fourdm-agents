// Tracked brands: tracking a subject, finding it again by name, refusing dates outside the tracked data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-tracked-${process.pid}.sqlite`);
const { instantScorecard } = await import('../lib/scorecard.js');
const { trackFrom, trackedFor, listTracked, untrack } = await import('../lib/tracked.js');
const { q } = await import('../lib/db.js');

test('a subject is tracked once, found again under any spelling of its name, and stopped', () => {
  const sc = { id: 's1', entity: 'Jawa Bikes, Jawa Bobber 42', type: 'brand', depth: 'standard', data: {} };
  const t = trackFrom(sc, { every_h: 12 });
  assert.equal(t.every_h, 12); assert.equal(t.window_days, 30);
  assert.equal(trackFrom(sc, { every_h: 24 }).id, t.id);                       // the same subject again: updated, not doubled
  assert.equal(trackedFor({ entity: 'jawa bikes,  jawa bobber 42', type: 'brand' }).id, t.id);
  assert.equal(trackedFor({ entity: 'Jawa Bikes, Jawa Bobber 42', type: 'personality' }), undefined);
  assert.throws(() => trackFrom(sc, { every_h: 3 }), /every 6, 12, 24 hours/);
  assert.equal(listTracked().length, 1);
  untrack(t.id); assert.equal(listTracked().length, 0);
});

test('stored data serves only dates inside the tracked window', async () => {
  q("INSERT INTO scorecards(id,entity,type,context,story_id,status,depth,from_date,to_date,created,updated,data) VALUES('r1','Jawa','brand','','st1','ready','standard','2026-10-01','2026-10-30',0,0,?)")
    .run(JSON.stringify({ window: { from: Date.parse('2026-09-30T18:30:00Z'), to: Date.parse('2026-10-30T18:29:59Z'), fromDate: '2026-10-01', toDate: '2026-10-30' } }));
  await assert.rejects(instantScorecard('r1', { window: { from: Date.parse('2026-09-01T00:00:00Z'), to: Date.parse('2026-10-10T00:00:00Z'), fromDate: '2026-09-01', toDate: '2026-10-10' } }), /outside the tracked data/);
});
