// Social pulse: relevance, de-duplication, automated voices, analytics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-pulse-${process.pid}.sqlite`);
const { q, now } = await import('../lib/db.js');
const P = await import('../lib/pulse.js');

test('queries: names first, then keywords, then Indian-language terms', () => {
  const v = P.queryVariants({ entities: ['BMTC', 'Byrathi Suresh'], keywords: ['bus', 'fare', 'hike'], indic: ['ಬಸ್ ದರ'], hashtags: ['busfare'] });
  assert.deepEqual(v.map((x) => x.keywords), [['BMTC', 'Byrathi Suresh', 'bus', 'fare'], ['bus', 'fare', 'hike'], ['ಬಸ್ ದರ'], ['BMTC']]);
});

test('social plan: stale years and generic words dropped; matcher favours recall but not single generic words', () => {
  const plan = { question: 'us midterm election results', entities: ['United States', 'midterm election'], keywords: ['us', 'midterm', 'election', 'results', '2022'], hashtags: ['midterm2022', 'usmidterm', 'election'], indic: [] };
  const c = P.cleanPlan(plan);
  assert.deepEqual(c.keywords, ['midterm', 'election']);
  assert.ok(!c.hashtags.includes('midterm2022'));
  const m = P.storyMatcher(plan);
  assert.ok(m('Election results are in: midterm upset'));
  assert.ok(m('#USMidterm turnout record'));
  assert.ok(m('The midterm-election map tonight'));
  assert.equal(m('Election day in Kerala local body polls'), null);
});

test('copies and near-copies are caught; different posts are not', () => {
  const d = P.deduper([{ id: 'a', text: 'Bus fares up 35% in Bengaluru, this is daylight robbery by the government' }]);
  assert.equal(d('b', 'Bus fares up 35% in Bengaluru, this is daylight robbery by the government https://t.co/x'), 'a');
  assert.equal(d('c', 'RT bus fares up 35% in Bengaluru this is daylight robbery by the government!!'), 'a');
  assert.equal(d('d', 'I walk to work now, the new fares are more than my lunch'), null);
});

test('analytics: off-topic, copies and automated accounts are kept out', () => {
  const ins = q(`INSERT INTO social_items(id,story_id,platform,author,text,url,posted,engagement,sentiment,stance,emotion,lang,collected,source_type,relevant,dup_of,ctype,scored) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const t = now();
  ins.run('m1', 's1', 'mastodon', 'user:1', 'Fares are too high, roll back now #busfare', null, t - 3600e3, 10, -0.6, 'disputes', 'anger', 'en', t, 'audience', 1, null, 'demand', 1);
  ins.run('m2', 's1', 'bluesky', 'user:2', 'Why did nobody consult commuters on the fare hike?', null, t - 7200e3, 4, -0.2, 'questions', 'neutral', 'en', t, 'audience', 1, null, 'question', 1);
  ins.run('m3', 's1', 'bluesky', 'user:3', 'Jakarta metro opens new line', null, t - 3600e3, 50, 0.5, 'supports', 'joy', 'en', t, 'audience', 0, null, 'off-topic', 1);
  ins.run('m4', 's1', 'mastodon', 'user:4', 'Fares are too high, roll back now #busfare', null, t - 3500e3, 2, -0.6, 'disputes', 'anger', 'en', t, 'audience', 1, 'm1', null, 0);
  ins.run('m5', 's1', 'mastodon', '@CityNewsLive', 'BMTC fare hike comes into effect today', 'https://x', t - 1800e3, 30, 0, 'discusses', 'neutral', 'en', t, 'news account', 1, null, 'news share', 1);
  const a = P.socialAnalytics('s1');
  assert.equal(a.n, 3); assert.equal(a.people, 2);
  assert.equal(a.quality.offTopic, 1); assert.equal(a.quality.duplicates, 1); assert.equal(a.quality.automated, 1);
  assert.equal(a.negative, 2); assert.ok(a.mood < -0.3);
  assert.deepEqual(a.types.map((x) => x.key).sort(), ['demand', 'question']);
  assert.equal(a.hashtags[0].tag, '#busfare');
  assert.equal(a.last6, 3);
});

test('search variants judge against the full plan: a generic hashtag is not a name', () => {
  const plan = { question: 'Karnataka bus fare hike', entities: ['Karnataka Transport Department'], keywords: ['karnataka', 'bus', 'fare', 'hike'], hashtags: ['karnataka', 'bus', 'KarnatakaBusFare'], indic: [] };
  for (const v of P.queryVariants(plan)) {
    const m = P.storyMatcher(v);
    assert.equal(m("E20 Fuel Row: Karnataka's 31% Ethanol Charge Sparks Political Firestorm"), null, v.keywords.join(' '));
  }
  assert.ok(P.storyMatcher(plan)('Karnataka bus fare hike: KSRTC raises tickets by 15%'));
});

test('an ambiguous anchor needs a context word; a distinct one stands alone', () => {
  const plan = { question: 'casa grande projects in chennai', keywords: ['casagrand', 'projects', 'chennai'], entities: ['Chennai'], hashtags: [], indic: [],
    anchors: ['Casa Grande', 'Casagrand'], anchorAmbiguous: ['Casa Grande'], anchorDistinct: ['Casagrand'], anchorContext: ['Chennai', 'apartments', 'villas', 'builder'] };
  const m = P.storyMatcher(plan);
  assert.equal(m('Full Time - Sales Associate - Casa Grande, AZ job opening'), null);
  assert.equal(m('Para los ricos la casa grande'), null);
  assert.ok(m('Casa Grande launches new apartments project in Chennai'));
  assert.ok(m('Casagrand Builder posts record bookings this quarter'));
});
