const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/schedule');
const at = (ymd, hhmm) => { const [y, m, d] = ymd.split('-').map(Number); const [h, mi] = hhmm.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
const sch = (bands, start = '2026-10-12', end = '2026-10-14', freq = 60) => ({ bands, start_date: start, end_date: end, freq_sec: freq });

test('parses HH:MM', () => {
  assert.equal(S.hm('07:30'), 450); assert.equal(S.hm('24:00'), 1440); assert.equal(S.hm('7:5'), null); assert.equal(S.hm('25:00'), null);
});
test('rejects empty and half-filled bands', () => {
  assert.ok(S.normaliseBands([]).errors.length);
  assert.ok(S.normaliseBands([{ start: '07:00', end: '' }]).errors.length);
});
test('merges overlapping bands, keeps separate ones', () => {
  const r = S.normaliseBands([{ start: '19:00', end: '23:00' }, { start: '07:00', end: '09:00' }, { start: '08:30', end: '10:00' }]);
  assert.deepEqual(r.bands, [{ start: '07:00', end: '10:00' }, { start: '19:00', end: '23:00' }]);
  assert.equal(r.notes.length, 1);
});
test('merges a midnight-crossing band with an early-morning one', () => {
  const r = S.normaliseBands([{ start: '23:00', end: '02:00' }, { start: '01:00', end: '03:00' }]);
  assert.deepEqual(r.bands, [{ start: '23:00', end: '03:00' }]);
});
test('window inside a band, outside a band, outside the dates', () => {
  const s = sch([{ start: '07:00', end: '09:00' }]);
  assert.equal(S.windowAt(s, at('2026-10-12', '08:00')).band, 0);
  assert.equal(S.windowAt(s, at('2026-10-12', '09:00')), null); // end is exclusive
  assert.equal(S.windowAt(s, at('2026-10-11', '08:00')), null); // before start date
  assert.equal(S.windowAt(s, at('2026-10-15', '08:00')), null); // after end date
  assert.ok(S.windowAt(s, at('2026-10-12', '06:59'), 90000)); // lead time
});
test('midnight-crossing band belongs to the day it starts', () => {
  const s = sch([{ start: '22:00', end: '02:00' }]);
  const w = S.windowAt(s, at('2026-10-15', '01:00')); // started 14th (last day)
  assert.equal(w.day, '2026-10-14');
  assert.equal(S.windowAt(s, at('2026-10-12', '01:00')), null); // 11th not scheduled
});
test('next window and finish', () => {
  const s = sch([{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }]);
  assert.equal(S.nextWindow(s, at('2026-10-12', '10:00')).startMs, at('2026-10-12', '19:00'));
  assert.equal(S.nextWindow(s, at('2026-10-10', '10:00')).startMs, at('2026-10-12', '07:00'));
  assert.equal(S.isFinished(s, at('2026-10-14', '20:00')), true);
  assert.equal(S.isFinished(s, at('2026-10-14', '19:30')), false);
});
test('plan counts days, hours and grabs', () => {
  const p = S.plan(sch([{ start: '07:00', end: '09:00' }], '2026-10-12', '2026-10-18', 30));
  assert.deepEqual([p.days, p.hoursPerDay, p.grabsPerDay, p.totalGrabs], [7, 2, 240, 1680]);
  assert.equal(S.plan(sch([{ start: '00:00', end: '00:00' }], '2026-10-12', '2026-10-12', 3600)).grabsPerDay, 24);
});
test('folder name is channel+start+end', () => {
  assert.equal(S.folderName('Aaj Tak', '2026-10-12', '2026-10-18'), 'AajTak_2026-10-12_2026-10-18');
  assert.equal(S.folderName('sony sab / HD!', '2026-01-01', '2026-01-02'), 'SonySabHD_2026-01-01_2026-01-02');
});
test('cells enumerate every day x band', () => {
  assert.equal(S.cells(sch([{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }])).length, 6);
});
