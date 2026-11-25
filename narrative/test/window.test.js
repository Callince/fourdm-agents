// Time windows: whole IST days, validation, and the default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-window-${process.pid}.sqlite`);
const { parseWindow, windowOf, inWindow, ymd } = await import('../lib/window.js');

test('a window runs from 00:00 IST on the start date to 23:59:59 IST on the end date', () => {
  const w = parseWindow('2026-11-01', '2026-11-03');
  assert.equal(new Date(w.from).toISOString(), '2026-10-31T18:30:00.000Z');
  assert.equal(new Date(w.to + 1).toISOString(), '2026-11-03T18:30:00.000Z');
  assert.ok(inWindow(Date.parse('2026-11-02T12:00:00Z'), w));
  assert.ok(!inWindow(Date.parse('2026-11-03T19:00:00Z'), w));
});

test('bad windows are refused with a reason; future starts only for scheduled tracking', () => {
  assert.throws(() => parseWindow('2026-11-05', '2026-11-01'), /after the end/);
  assert.throws(() => parseWindow('01/11/2026', '2026-11-03'), /YYYY-MM-DD/);
  const future = ymd(Date.now() + 5 * 86400e3);
  assert.throws(() => parseWindow(future, future), /future/);
  assert.ok(parseWindow(future, future, { future: true }));
  assert.equal(parseWindow(null, null), null);
});

test('a plan without dates covers the last N days ending now; with dates, exactly those', () => {
  const d = windowOf({ windowDays: 7 });
  assert.equal(d.set, false); assert.ok(Math.abs(d.to - Date.now()) < 5000);
  const w = parseWindow('2026-10-01', '2026-10-07');
  const p = windowOf({ ...w });
  assert.equal(p.set, true); assert.equal(p.end, w.to); assert.equal(p.live, false); assert.equal(Math.round(p.days), 7);
});
