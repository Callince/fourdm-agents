// Crawl allocation across source categories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-allocate-${process.pid}.sqlite`);
const { allocate } = await import('../lib/allocate.js');
const { categoryFor } = await import('../lib/sources.js');

const make = (cat, n, hosts = 5) => Array.from({ length: n }, (_, i) => ({ id: `${cat}${i}`, host: `${cat}${i % hosts}.in`, category: cat, score: 100 - i, full: 0 }));
const share = { major: 0.4, tv: 0.3, regional: 0.2, city: 0.1 };

test('budget follows the shares when every category has enough candidates', () => {
  const c = [...make('major', 200), ...make('tv', 200), ...make('regional', 200), ...make('city', 200)];
  const { picks, plan } = allocate(c, 100, share, { perHost: 50 });
  assert.equal(picks.length, 100);
  const got = Object.fromEntries(plan.map((p) => [p.id, p.fetch]));
  assert.ok(Math.abs(got.major - 40) <= 2 && Math.abs(got.tv - 30) <= 2 && Math.abs(got.regional - 20) <= 2 && Math.abs(got.city - 10) <= 2, JSON.stringify(got));
});

test('unused budget flows to categories that still have candidates', () => {
  const c = [...make('major', 200), ...make('tv', 3), ...make('regional', 200)];
  const { picks, plan } = allocate(c, 100, share, { perHost: 50 });
  const got = Object.fromEntries(plan.map((p) => [p.id, p.fetch]));
  assert.equal(picks.length, 100); assert.equal(got.tv, 3); assert.equal(got.city, 0);
  assert.ok(got.major > 40 && got.regional > 20, JSON.stringify(got));
});

test('no host takes more than its cap, best-scored first, cached articles are free', () => {
  const c = make('major', 60, 2); c[0].full = 1;
  const { picks, plan } = allocate(c, 50, share, { perHost: 6 });
  const per = new Map(); for (const p of picks.filter((x) => x.full !== 1)) per.set(p.host, (per.get(p.host) || 0) + 1);
  assert.ok([...per.values()].every((n) => n <= 6));
  assert.ok(picks.some((p) => p.id === 'major0'), 'cached article included');
  assert.equal(plan.find((p) => p.id === 'major').cached, 1);
});

test('categories: city sections, registered outlets, government hosts', () => {
  assert.equal(categoryFor({ url: 'https://www.thehindu.com/news/cities/chennai/x.ece', host: 'www.thehindu.com' }), 'city');
  assert.equal(categoryFor({ url: 'https://www.aajtak.in/india/story', host: 'www.aajtak.in' }), 'tv');
  assert.equal(categoryFor({ url: 'https://www.eenadu.net/x', host: 'www.eenadu.net' }), 'regional');
  assert.equal(categoryFor({ url: 'https://morth.nic.in/notice', host: 'morth.nic.in' }), 'official');
  assert.equal(categoryFor({ url: 'https://randomblog.example/x', host: 'randomblog.example' }), 'other');
});

test('YouTube channels: registered outlets and big news channels are broadcasters; others by reach', async () => {
  const { channelType } = await import('../lib/social.js');
  assert.equal(channelType('NDTV', 1000), 'broadcaster');
  assert.equal(channelType('Puthiya Thalaimurai TV', 0), 'broadcaster');
  assert.equal(channelType('Aaj Tak', 70e6), 'broadcaster');
  assert.equal(channelType('Kerala Vartha Live', 900000), 'broadcaster');
  assert.equal(channelType('Dhruv Rathee', 28e6), 'influencer');
  assert.equal(channelType('Some Small Explainer', 4200), 'creator');
});

test('desk matcher: two signals or one brand term; a hashtag and its word count once', async () => {
  const { matcher, classifyDoc, classifySocial } = await import('../lib/watch.js');
  const m = matcher([{ term: 'metro', kind: 'keyword' }, { term: 'fare', kind: 'keyword' }, { term: '#metro', kind: 'hashtag' }, { term: 'BMRCL', kind: 'entity' }, { term: 'Acme Cola', kind: 'brand' }]);
  assert.equal(m('Los controladores de Metro alertan #metro'), null);
  assert.ok(m('Metro fare revision announced'));
  assert.ok(m('BMRCL says metro trains will run late'));
  assert.equal(m('Acme Cola opens a new bottling plant').brandOnly, true);
  assert.equal(classifyDoc({ host: 'www.prnewswire.com', title: 'Acme launches X', summary: '' }, { matched: [] }), 'press_release');
  assert.equal(classifyDoc({ host: 'scroll.in', title: 'Explained: why fares rose', summary: '' }, { matched: [] }), 'deep_story');
  assert.equal(classifySocial({ text: 'Loving this! #ad use code METRO10', public_figure: true }), 'brand_collab');
  assert.equal(classifySocial({ text: 'Fares are too high', video: true, source_type: 'broadcaster' }), 'broadcaster_video');
});
