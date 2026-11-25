// The press archive: articles about a subject kept across runs, read once, summarised as positive, neutral and
// negative shares with intervals; and changes between runs counted only under the same reading rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-press-${process.pid}.sqlite`);
const { q, now } = await import('../lib/db.js');
await import('../lib/scorecard.js');   // hands the press archive its name matcher
const { harvest, readPress, pressSummary, pressMentions } = await import('../lib/press.js');
const { movementOf } = await import('../lib/decision.js');

const DAY = 86400e3, t0 = Date.parse('2026-10-01T06:00:00Z');
const W = { from: t0, to: t0 + 30 * DAY, end: t0 + 30 * DAY };
const plan = { anchors: ['Puthiya Thalaimurai'], anchorDistinct: ['Puthiya Thalaimurai'] };
const sc = { entity: 'Puthiya Thalaimurai News', type: 'brand', context: '' };

test('articles about the subject are archived once, read once, and summarised with intervals', async () => {
  const ins = q('INSERT INTO documents(url,host,title,summary,body,published,fetched,via) VALUES(?,?,?,?,?,?,?,?)');
  const docs = [
    ['https://www.medianews4u.com/a', 'www.medianews4u.com', 'Puthiya Thalaimurai wins award for flood coverage', 'The channel was praised', '', t0 + 2 * DAY, 'trade search'],
    ['https://www.afaqs.com/b', 'www.afaqs.com', 'Puthiya Thalaimurai faces defamation suit', 'A complaint was filed', '', t0 + 5 * DAY, 'google'],
    ['https://www.thehindu.com/c', 'www.thehindu.com', 'Rain in Chennai, says Puthiya Thalaimurai report', '', '', t0 + 7 * DAY, 'google'],
    ['https://www.youtube.com/watch?v=x', 'www.youtube.com', 'Puthiya Thalaimurai live', '', '', t0 + 7 * DAY, 'google'],
    ['https://www.thehindu.com/old', 'www.thehindu.com', 'Puthiya Thalaimurai old story', '', '', t0 - 40 * DAY, 'google'],
  ];
  for (const d of docs) ins.run(...d.slice(0, 6), now(), d[6]);
  const h1 = harvest(sc, plan, W); const h2 = harvest(sc, plan, W);
  assert.equal(h1.added, 3, 'press articles in the window; video pages and older articles are left out');
  assert.equal(h2.added, 0, 'the archive keeps each article once');
  const r = await readPress(h1.key, 'Puthiya Thalaimurai', { model: false }); assert.equal(r.read, 3);   // the rule-based reader: no paid calls in tests
  assert.equal((await readPress(h1.key, 'Puthiya Thalaimurai', { model: false })).read, 0, 'each article is read once');
  const P = pressSummary(h1.key, W);
  assert.equal(P.n, 3); assert.equal(P.archive, 3);
  assert.equal(P.positive.n + P.neutral.n + P.negative.n, 3);
  assert.ok(P.score && P.score.indicative && P.score.lo <= P.score.value && P.score.value <= P.score.hi);
  const M = pressMentions(h1.key, W);
  assert.equal(M.length, 3); assert.ok(M.every((m) => m.id.startsWith('prs:') && m.channel === 'news' && m.media === 'earned'));
});

test('a change between runs counts only when both were read under the same rules', () => {
  const A = { score: { value: 60, lo: 58, hi: 62, core: { value: 60, lo: 58, hi: 62 } } }, B = { score: { value: 78, lo: 76, hi: 80, core: { value: 78, lo: 76, hi: 80 } } };
  const prevSc = { id: 'p', depth: 'standard', created: t0 };
  assert.equal(movementOf(A, B, prevSc, null, { now: 'r1', before: 'r1' }).real, true);
  const m = movementOf(A, B, prevSc, null, { now: 'r2', before: 'r1' });
  assert.equal(m.real, false); assert.equal(m.comparable, false); assert.match(m.statement, /different reading rules/);
  assert.equal(movementOf(A, B, prevSc, null, { now: 'r2', before: null }).comparable, false, 'a run from before rule versions is not compared');
});

test('section, tag and archive pages are not press articles', () => {
  const ins = q('INSERT INTO documents(url,host,title,summary,body,published,fetched,via) VALUES(?,?,?,?,?,?,?,?)');
  ins.run('https://www.rushlane.com/category/bike-news', 'www.rushlane.com', 'Puthiya Thalaimurai Bike News', '', '', t0 + 3 * DAY, now(), 'google');
  ins.run('https://www.rushlane.com/tag/puthiya-thalaimurai', 'www.rushlane.com', 'Puthiya Thalaimurai Archives', '', '', t0 + 3 * DAY, now(), 'google');
  ins.run('https://www.rushlane.com/puthiya-thalaimurai-new-studio-12345.html', 'www.rushlane.com', 'Puthiya Thalaimurai opens a new studio', '', '', t0 + 3 * DAY, now(), 'google');
  const r = harvest(sc, plan, W);
  assert.equal(r.added, 1, 'only the report');
  assert.ok(!pressSummary(r.key, W).articles.some((a) => /category|tag/.test(a.url)));
});
