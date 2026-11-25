// The eight accuracy fixes: check set and measured accuracy, trade press, false-discovery correction,
// recency, the narrative second pass, Hinglish and place. Model calls are mocked; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-eight-${process.pid}.sqlite`);
process.env.OPENROUTER_KEY = 'test';
const { tag, inferPlaces, analyse } = await import('../lib/scorecard.js');
const { saveLabel, accuracyOf, saveDropped, nextToLabel, textHash } = await import('../lib/checkset.js');
const { q } = await import('../lib/db.js');
const { romanised, detectLang, sentiment } = await import('../lib/text.js');
const { sectorsOf, tradeHosts } = await import('../lib/sources.js');

test('the check set: blind sample, labels per subject, and measured tone, relevance and narrative accuracy', () => {
  const sc = { id: 'cs1', entity: 'Jawa', type: 'brand', story_id: null, data: {} };
  const ins = q('INSERT INTO score_mentions(scorecard_id,id,channel,text,sentiment,narrative) VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < 10; i++) ins.run('cs1', 'm' + i, i < 5 ? 'news' : 'comments', `Jawa mention number ${i}`, i < 3 ? -0.5 : 0.5, i < 2 ? 'n1' : null);
  saveDropped('cs1', [{ id: 'd1', channel: 'comments', text: 'Vijayalakshmi film news' }]);
  const s = nextToLabel(sc, 50);
  assert.equal(s.items.length, 11); assert.ok(s.items.every((x) => x.sentiment === undefined && x.narrative === undefined), 'the model reading is not sent');
  for (let i = 0; i < 10; i++) saveLabel(sc, { hash: textHash(`Jawa mention number ${i}`), tone: i < 2 ? -1 : i === 2 ? 1 : 1, relevant: i !== 9, narrative: i < 2 ? 'n1' : 'none' });
  saveLabel(sc, { hash: textHash('Vijayalakshmi film news'), relevant: false });
  const a = accuracyOf(sc);
  assert.equal(a.labelled, 11);
  assert.equal(a.tone.accuracy.n, 9); assert.equal(a.tone.accuracy.k, 8);           // m2 read negative, labelled positive
  assert.equal(a.relevance.precision.value, 0.9); assert.equal(a.relevance.wrongly_dropped.value, 0);
  assert.equal(a.narrative.agreement.value, 1);
  assert.match(a.statement, /Measured accuracy against 11 hand-labelled mentions/);
  // Another scorecard of the same subject sees the same labels.
  assert.equal(accuracyOf({ ...sc, id: 'cs2' }).labelled, 11);
});

test('consumer brands search their category press: a bike brand gets the auto portals', () => {
  assert.deepEqual(sectorsOf('What is being said about Jawa Bikes (Jawa Bobber 42, Yezdi Bikes)?'), ['auto']);
  assert.ok(tradeHosts(['auto']).includes('rushlane.com'));
  assert.equal(sectorsOf('Joseph Vijay').length, 0);
});

const py = spawnSync('python3', ['-I', '-c', 'import pandas, scipy'], { timeout: 20000 }).status === 0;
const DAY = 86400e3, t0 = Date.parse('2026-10-01T06:00:00Z');
let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

test('many tests at once: pure noise yields no stated driver, lag or crosstab once corrected', { skip: !py }, async () => {
  const ch = ['news', 'social', 'reddit', 'video', 'comments', 'blogs', 'forums'];
  const mentions = Array.from({ length: 400 }, (_, i) => ({ id: 'm' + i, channel: ch[i % 7], media: 'shared', platform: ch[i % 7], posted: t0 + Math.floor(rnd() * 20) * DAY, text: 'x', sentiment: rnd() < 0.25 ? -0.6 : rnd() < 0.5 ? 0.6 : 0,
    segment: ['A', 'B', 'C', 'D'][i % 4], geo_about: ['Kerala', 'Goa', 'Assam', 'Bihar', 'Delhi'][i % 5], lang: 'en', reach: 10, credibility: 0.5, dated: true }));
  const A = await analyse({ type: 'brand', entity: 'X', mentions, narratives: [], ai: [], window: { from: t0, to: t0 + 20 * DAY } });
  assert.ok(A.drivers.every((d) => d.q == null || d.q >= d.p), 'q is never below p');
  assert.equal(A.statements.filter((s) => /unusually negative|moves first|are linked/.test(s)).length, 0);
  assert.ok(A.crosstabs.every((c) => 'q' in c));
});

test('collection that leans to the end of the window: momentum is not measured and late spikes are marked', { skip: !py }, async () => {
  // Social found mostly in the last three days (searches return recent posts first); nothing steady to check it.
  const mentions = Array.from({ length: 200 }, (_, i) => ({ id: 's' + i, channel: 'social', media: 'shared', platform: 'x', posted: t0 + (i < 170 ? 17 + Math.floor(rnd() * 3) : Math.floor(rnd() * 17)) * DAY, text: 'x', sentiment: i < 170 ? 0.6 : -0.6, lang: 'en', reach: 5, credibility: 0.5, dated: true }));
  const A = await analyse({ type: 'brand', entity: 'X', mentions, narratives: [], ai: [], window: { from: t0, to: t0 + 20 * DAY } });
  assert.equal(A.recency.leaning, true);
  assert.equal(A.score.components.find((c) => c.key === 'momentum').value, null);
  assert.ok(A.statements.some((s) => /last third of the window/.test(s)));
});

test('narrative coverage is reported beside the narratives', { skip: !py }, async () => {
  const mentions = Array.from({ length: 40 }, (_, i) => ({ id: 'n' + i, channel: 'news', posted: t0 + (i % 10) * DAY, text: 'x', sentiment: 0, narrative: i < 10 ? 'n1' : null, dated: true }));
  const A = await analyse({ type: 'brand', entity: 'X', mentions, narratives: [{ id: 'n1', label: 'Launch' }], ai: [] });
  assert.equal(A.narrative_coverage.unassigned_n, 30); assert.ok(Math.abs(A.narrative_coverage.unassigned - 0.75) < 1e-9);
});

test('the second narrative pass places unassigned mentions, and never forces one in', async () => {
  globalThis.fetch = async (url, opts) => { const b = JSON.parse(opts.body); const sys = b.messages[0].content; const n = b.messages[1].content.split('\n').length;
    const json = sys.startsWith('Each numbered') ? { items: Array.from({ length: n }, (_, i) => ({ i, narrative: i === 0 ? 'n1' : 'none' })) }
      : sys.startsWith('For each') ? { about: [...Array(n).keys()] } : { items: Array.from({ length: n }, (_, i) => ({ i, tone: 0, stance: 'neutral', emotion: 'neutral', narrative: 'none', frame: 'f', mentioned: true })) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: {} }) }; };
  const ms = [{ id: 'a', channel: 'social', text: 'Jawa launch event in Pune today', tagged: 0 }, { id: 'b', channel: 'social', text: 'Jawa something unrelated to any', tagged: 0 }];
  await tag({ id: 'x', entity: 'Jawa', type: 'brand', depth: 'light', context: '', story_id: null }, ms, [{ id: 'n1', label: 'Launch' }], () => {});
  assert.equal(ms[0].narrative, 'n1'); assert.equal(ms[1].narrative ?? null, null);
});

test('Hinglish and Tanglish are told apart from English, with their own praise and complaint words', () => {
  assert.equal(romanised('Bhai ye bike bahut mast hai yaar'), 'hi-Latn');
  assert.equal(detectLang('Thalaivar mass da, romba nalla irukku'), 'ta-Latn');
  assert.equal(detectLang('Jawa 42 is a great bike, love it bhai'), 'en');
  assert.ok(sentiment('service bilkul bakwas hai') < 0); assert.ok(sentiment('service accha nahi hai') < 0);
});

test('a brand mention naming a dealer is placed in the dealer’s city; a store’s own review in the store’s', () => {
  const sc = { data: { dealers: ['Classic Legends Indiranagar, Bengaluru'] } };
  const ms = [{ id: 'soc:1', text: 'Bought my Bobber at Classic Legends Indiranagar, great service' },
    { id: 'own:2', text: 'Good', extra: { location: 'Komaki Dealership - Pune' } }, { id: 'soc:3', text: 'nice bike' }];
  const r = inferPlaces(sc, ms);
  assert.equal(r.n, 2); assert.equal(ms[0].geo_about, 'Karnataka'); assert.equal(ms[1].geo_about, 'Maharashtra'); assert.equal(ms[2].geo_about, undefined);
});
