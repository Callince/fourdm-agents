// The subject profile built from the request, and what reads it: native-script names in matching, the language
// check, momentum compared within channels, and measured accuracy from the independent audit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-profile-${process.pid}.sqlite`);
const { profileOf, languagesOf } = await import('../lib/pipeline.js');
const { nameMatcher, analyse } = await import('../lib/scorecard.js');
const { readinessOf } = await import('../lib/decision.js');
const { sectorsOf, tradeHosts } = await import('../lib/sources.js');

const Q = 'What is being said about Puthiya Thalaimurai News (Tamil News Broadcaster)?';

test('a Tamil broadcaster is Tamil-first even when the planner says English', () => {
  assert.deepEqual(languagesOf(Q, ['en']), ['en', 'ta']);
  const P = profileOf(Q, { primary_language: 'en', language_mix: [{ lang: 'en', share: 0.5 }, { lang: 'ta', share: 0.5 }], native_names: [{ lang: 'ta', name: 'புதிய தலைமுறை', ambiguous: true, context: ['செய்தி', 'டிவி', 'x'] }] });
  assert.equal(P.primary_language, 'ta');
  assert.equal(P.languages[0], 'ta'); assert.ok(P.languages.includes('en'));
  assert.deepEqual(P.native_names[0].context, ['செய்தி', 'டிவி'], 'Latin-letter context words are dropped from a native name');
  // English stays primary only when the planner gives it a clear majority.
  assert.equal(profileOf(Q, { primary_language: 'en', language_mix: [{ lang: 'en', share: 0.8 }, { lang: 'ta', share: 0.2 }] }).primary_language, 'en');
  assert.equal(profileOf('What is being said about Jawa?').primary_language, 'en');
});

test('the name in Tamil script matches with case endings, and an ordinary-phrase name needs context', () => {
  const sc = { entity: 'Puthiya Thalaimurai News', type: 'brand', context: 'Tamil News Broadcaster' };
  const plan = { anchors: ['Puthiya Thalaimurai'], profile: { native_names: [{ lang: 'ta', name: 'புதிய தலைமுறை', ambiguous: true, context: ['செய்தி', 'தொலைக்காட்சி'] }] } };
  const m = nameMatcher(sc, plan);
  assert.ok(m('புதிய தலைமுறையின் செய்தியாளர் கேள்வி'), 'name with a case ending, beside a context word');
  assert.ok(m('புதிய தலைமுறை தொலைக்காட்சிக்கு அளித்த பேட்டி'));
  assert.equal(m('புதிய தலைமுறை மாணவர்கள் கல்வி'), false, '"new generation" of students is not the channel');
  assert.ok(m('Puthiya Thalaimurai reported today'), 'the name without "News", which the planner lists as distinct');
  assert.ok(nameMatcher(sc, {})('Puthiya Thalaimurai TV debate on Tamil politics'), 'without the planner, the short name counts beside a context word');
  const plain = nameMatcher(sc, { profile: { native_names: [{ lang: 'ta', name: 'தந்தி டிவி', ambiguous: false, context: [] }] } });
  assert.ok(plain('தந்தி டிவியில் விவாதம்'));
  const hindi = nameMatcher({ entity: 'Jawa Bikes', type: 'brand', context: '' }, { profile: { native_names: [{ lang: 'hi', name: 'जावा', ambiguous: false, context: [] }] } });
  assert.ok(hindi('जावा की नई बाइक')); assert.equal(hindi('जवानों के साथ दिवाली'), false); assert.equal(hindi('जावाओं'), false, 'Hindi names keep their end boundary');
});

test('a news channel is in the media sector, whose trade press is searched', () => {
  assert.ok(sectorsOf('Tamil TV news broadcasting').includes('media'));
  assert.ok(sectorsOf(Q).includes('media'));
  assert.ok(tradeHosts(['media']).includes('afaqs.com'));
});

const py = spawnSync('python3', ['-I', '-c', 'import pandas, scipy'], { timeout: 20000 }).status === 0;
const DAY = 86400e3, t0 = Date.parse('2026-10-01T06:00:00Z');
let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

test('collection leaning late: momentum is a within-channel trend with an interval when two channels each show both halves', { skip: !py }, async () => {
  // Two channels, both mostly found late, both turning more positive late in the window.
  const mk = (ch, k) => Array.from({ length: 80 }, (_, i) => { const late = i >= 20; return { id: ch + i, channel: ch, media: 'shared', platform: ch, posted: t0 + (late ? 14 + Math.floor(rnd() * 6) : Math.floor(rnd() * 9)) * DAY, text: 'x', sentiment: late ? 0.6 : (i % 2 ? -0.6 : 0), lang: 'ta', reach: 5, credibility: 0.5, dated: true }; });
  const A = await analyse({ type: 'brand', entity: 'X', mentions: [...mk('comments'), ...mk('video')], narratives: [], ai: [], window: { from: t0, to: t0 + 20 * DAY } });
  assert.equal(A.recency.leaning, true);
  const mo = A.score.components.find((c) => c.key === 'momentum');
  assert.ok(mo.value > 50, 'tone rose within each channel'); assert.match(mo.how, /within each channel/); assert.match(mo.how, /rising/);
});

test('readiness: the audit measures accuracy, and Tamil-first talk collected in English is flagged', () => {
  const base = { score: { n: 300, own: 0, lo: 60, hi: 64, measured: 0.9, missing: [] }, by: { channel: [{ key: 'news', n: 20 }], geo: [], lang: [{ key: 'en', n: 280 }, { key: 'ta', n: 20 }] }, n: 300,
    narrative_coverage: { unassigned: 0.3 }, recency: { leaning: false, late_share: 0.4 }, accuracy: { labelled: 0 }, profile: { primary_language: 'ta', language_mix: [{ lang: 'ta', share: 0.7 }, { lang: 'en', share: 0.3 }] } };
  const sc = { data: { stages: { tagging: { consensus: { n: 100, agreed: 90 } } } } };
  const ok = readinessOf(sc, { ...base, audit: { n: 80, tone: { value: 0.9, lo: 0.81, hi: 0.95, n: 70 }, relevance: { value: 0.95, lo: 0.88, hi: 0.98, n: 80 } } });
  assert.equal(ok.checks.find((c) => c.key === 'accuracy').state, 'ok');
  assert.equal(ok.checks.find((c) => c.key === 'language').state, 'fail', '7% Tamil against an expected 70%');
  const tamil = readinessOf(sc, { ...base, by: { ...base.by, lang: [{ key: 'ta', n: 150 }, { key: 'ta-latn', n: 60 }, { key: 'en', n: 90 }] }, audit: { n: 80, tone: { value: 0.9, lo: 0.81, hi: 0.95, n: 70 }, relevance: { value: 0.95, lo: 0.88, hi: 0.98, n: 80 } } });
  assert.equal(tamil.checks.find((c) => c.key === 'language').state, 'ok', 'Tamil script and Tanglish both count');
  assert.equal(tamil.grade, 'decision');
  const weak = readinessOf(sc, { ...base, audit: { n: 80, tone: { value: 0.7, lo: 0.6, hi: 0.79, n: 70 }, relevance: { value: 0.95, lo: 0.88, hi: 0.98, n: 80 } } });
  assert.equal(weak.checks.find((c) => c.key === 'accuracy').state, 'fail');
  assert.equal(readinessOf(sc, { ...base, audit: null }).checks.find((c) => c.key === 'accuracy').state, 'missing');
});

test('little press: a caution when every press route ran, a fail naming the route when one did not', () => {
  const A = { score: { n: 200, own: 0, lo: 60, hi: 64, measured: 0.75, missing: [] }, by: { channel: [{ key: 'news', n: 1 }], geo: [], lang: [] }, n: 200, narrative_coverage: { unassigned: 0.65 }, recency: {}, accuracy: {} };
  const ran = [{ name: 'the news index', ok: true, n: 0 }, { name: 'Google web and news search', ok: true, n: 3 }];
  const sc = { data: { stages: { tagging: { discovery: { rounds: 2, proposed: 6 } } } } };
  const c1 = readinessOf(sc, { ...A, pressRoutes: ran }).checks;
  assert.equal(c1.find((c) => c.key === 'coverage').state, 'warn'); assert.match(c1.find((c) => c.key === 'coverage').detail, /every route ran/);
  assert.equal(c1.find((c) => c.key === 'narratives').state, 'warn', 'discovery ran on the rest');
  const c2 = readinessOf({ data: {} }, { ...A, pressRoutes: [...ran, { name: 'the wider-web index', ok: false, reason: 'no answer in time' }] }).checks;
  assert.equal(c2.find((c) => c.key === 'coverage').state, 'fail'); assert.match(c2.find((c) => c.key === 'coverage').detail, /wider-web index \(no answer in time\)/);
  assert.equal(c2.find((c) => c.key === 'narratives').state, 'fail', 'no discovery recorded');
});

test('talk about a media subject itself: its short names and about-terms, searched with OR', async () => {
  const { aboutSearch, isMediaProfile } = await import('../lib/profile.js');
  const { googleQuery } = await import('../lib/apify.js');
  const plan = { anchors: ['Puthiya Thalaimurai Channel', 'Puthiya Thalaimurai', 'புதிய தலைமுறை'], profile: { sector: 'Tamil TV news broadcasting', about_terms: ['anchor', 'fake news', 'நெறியாளர்'], native_names: [{ lang: 'ta', name: 'புதிய தலைமுறை' }] } };
  assert.ok(isMediaProfile(plan.profile)); assert.equal(isMediaProfile({ sector: 'motorcycles' }), false);
  const A = aboutSearch(plan);
  assert.deepEqual(A.names, ['Puthiya Thalaimurai', 'Puthiya Thalaimurai Channel', 'புதிய தலைமுறை']);
  assert.equal(googleQuery({ ...plan, about: { names: A.names.slice(0, 2), terms: A.terms } }), '("Puthiya Thalaimurai" OR "Puthiya Thalaimurai Channel") (anchor OR "fake news" OR நெறியாளர்)');
});

test('regulated momentum and spikes: noise is steady, a one-channel burst is a fluctuation', { skip: !py }, async () => {
  // Thirty days, two channels, tone random around zero: the trend's interval includes zero, so momentum is 50 and named steady.
  let sd = 9; const r = () => ((sd = (sd * 16807) % 2147483647) - 1) / 2147483646;
  const flat = Array.from({ length: 240 }, (_, i) => ({ id: 'f' + i, channel: i % 2 ? 'comments' : 'forums', media: 'shared', platform: 'x', posted: t0 + Math.floor(r() * 30) * DAY, text: 'x', sentiment: r() < 0.3 ? -0.6 : r() < 0.6 ? 0.6 : 0, lang: 'en', reach: 5, credibility: 0.5, dated: true }));
  // Day 20: 25 extra mentions, all from one channel.
  const burst = Array.from({ length: 25 }, (_, i) => ({ id: 'b' + i, channel: 'comments', media: 'shared', platform: 'x', posted: t0 + 20 * DAY, text: 'x', sentiment: 0, lang: 'en', reach: 5, credibility: 0.5, dated: true }));
  const A = await analyse({ type: 'brand', entity: 'X', mentions: [...flat, ...burst], narratives: [], ai: [], window: { from: t0, to: t0 + 30 * DAY } });
  const mo = A.score.components.find((c) => c.key === 'momentum');
  assert.equal(mo.value, 50); assert.match(mo.how, /no significant change/);
  assert.ok(A.statements.some((s) => /Momentum: no significant change/.test(s)));
  const day20 = A.anomalies.find((a) => a.n >= 25);
  assert.ok(day20 && !day20.confirmed && day20.why === 'carried by a single channel');
  assert.ok(!A.statements.some((s) => /^Spike on/.test(s)), 'a one-channel burst is not stated as a spike');
  assert.ok(A.sample && A.sample.needed >= 100 && typeof A.sample.n_eff === 'number');
});

test('the name matcher takes the planner\'s spellings and a model name in the other word order', () => {
  const sc = { entity: 'Jawa Bobber 42', type: 'brand', context: '' };
  const m = nameMatcher(sc, { anchors: ['Jawa Bobber 42', 'Jawa Bobber42', 'Jawa 42'], anchorAmbiguous: [] });
  assert.ok(m('New Jawa 42 Bobber All Stars launch price Rs 2.09 lakh'), 'reordered model name');
  assert.ok(m('Jawa 42 gets 60 enhancements'), 'the planner\'s distinct spelling');
  assert.ok(m('The Jawa Bobber42 review'));
  assert.equal(m('Jawa Perak review'), false, 'another model of the brand is not this subject');
  const amb = nameMatcher({ entity: 'Casagrand', type: 'brand', context: 'Chennai builder' }, { anchors: ['Casagrand', 'Casa Grande'], anchorAmbiguous: ['Casa Grande'] });
  assert.equal(amb('Casa Grande, Arizona weather'), false); assert.ok(amb('Casa Grande builder launches Chennai project'));
});
