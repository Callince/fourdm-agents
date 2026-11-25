// Decision readiness, movement between runs, the check set as a spreadsheet, and dealer links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-decision-${process.pid}.sqlite`);
await import('../lib/scorecard.js'); // creates the scorecard tables
const { readinessOf, movementOf } = await import('../lib/decision.js');
const { checksetCsv, importChecksetCsv, accuracyOf, textHash, parseCsv } = await import('../lib/checkset.js');
const { dealerFromUrl } = await import('../lib/dealers.js');
const { q } = await import('../lib/db.js');

const A = (over = {}) => ({ n: 300, score: { value: 70, lo: 66, hi: 74, n: 300, measured: 0.9, missing: [], own: 20, core: { value: 72, lo: 69, hi: 75 } },
  by: { channel: [{ key: 'news', n: 25 }], geo: [{ key: 'Kerala', n: 120 }] }, recency: { leaning: false, late_share: 0.4 }, narrative_coverage: { unassigned: 0.3 },
  accuracy: { labelled: 0 }, reliability: { tone: { agree: { value: 0.85 } } }, ...over });

test('without hand labels a good scorecard is Directional, never Decision-grade', () => {
  const r = readinessOf({ data: {} }, A());
  assert.equal(r.grade, 'directional'); assert.equal(r.checks.find((c) => c.key === 'accuracy').state, 'missing');
  assert.match(r.use, /Do not set targets/);
});
test('measured accuracy and consistent readings make it Decision-grade; a thin sample makes it Exploratory', () => {
  const acc = { labelled: 210, tone: { accuracy: { value: 0.86, lo: 0.8, hi: 0.9 } } };
  assert.equal(readinessOf({ data: {} }, A({ accuracy: acc })).grade, 'decision');
  assert.equal(readinessOf({ data: {} }, A({ accuracy: acc, n: 50, score: { ...A().score, n: 50, own: 0 } })).grade, 'exploratory');
  assert.equal(readinessOf({ data: {} }, A({ by: { channel: [{ key: 'forums', n: 40 }], geo: [] } })).grade, 'exploratory');
});
test('a change counts only above the noise between runs and when the ranges do not overlap', () => {
  const prev = A({ score: { ...A().score, core: { value: 70, lo: 67, hi: 73 } } });
  assert.equal(movementOf(A(), prev, null, null).real, false);
  const up = A({ score: { ...A().score, core: { value: 79, lo: 76, hi: 82 } } });
  const m = movementOf(up, prev, null, null); assert.equal(m.real, true); assert.match(m.statement, /rose by 9\.0 points/);
  // A measured reader swing above 5 raises the threshold.
  assert.equal(movementOf(up, prev, null, { sentiment_part: { swing: 2, stored_swing: 11 } }).real, false);
});

test('the check set round-trips through a spreadsheet: blind, blanks skipped, narratives by label', () => {
  const sc = { id: 'sx', entity: 'Jawa', type: 'brand', data: {} };
  const ins = q('INSERT INTO score_mentions(scorecard_id,id,channel,text,sentiment,narrative) VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < 5; i++) ins.run('sx', 'm' + i, 'comments', `Jawa, "quoted" post ${i}`, i ? 0.6 : -0.6, null);
  const csv = checksetCsv(sc, [{ id: 'c1', label: 'Service complaints' }]);
  const rows = parseCsv(csv); assert.equal(rows.length, 6); assert.ok(!/0\.6/.test(csv), 'no model reading in the sheet');
  rows[1][4] = 'negative'; rows[1][5] = 'Service complaints'; rows[2][4] = 'Positive'; rows[3][4] = 'not about it'; rows[4][4] = 'great';
  const back = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c)).join(',')).join('\n');
  const r = importChecksetCsv(sc, back, [{ id: 'c1', label: 'Service complaints' }]);
  assert.equal(r.saved, 3); assert.equal(r.skipped, 1); assert.equal(r.problems.length, 1);
  assert.equal(accuracyOf(sc).labelled, 3);
  assert.equal(q('SELECT narrative FROM check_labels WHERE hash=?').get(textHash(rows[1][3])).narrative, 'c1');
});

test('a dealer locator link is read as name, city and state', () => {
  const d = dealerFromUrl('https://dealer.jawayezdimotorcycles.com/locator/rajkot/kalavad-road/shivambikesllp--Q75i0x/home');
  assert.equal(d.state, 'Gujarat'); assert.equal(d.locality, 'kalavad road'); assert.match(d.name, /shivambikes/i);
  assert.equal(dealerFromUrl('https://www.jawayezdimotorcycles.com/bikes/42'), null);
  // A page under the dealer (an article) never gives its place.
  assert.equal(dealerFromUrl('https://dealer.jawayezdimotorcycles.com/locator/mumbai/dahisar-east/aadishwarwheels--6jAszL/articles/kolkata-after-hours-the-jawa-perak---2d7d9c54').city, 'Mumbai');
});
