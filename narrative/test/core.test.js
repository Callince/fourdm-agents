// node --test test/  — runs against a throwaway database, never the live one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-test-${process.pid}.sqlite`);
const { robotsAllows } = await import('../lib/gate.js');
const { verify } = await import('../lib/lenses.js');
const { extractClaims, planFromQuestion } = await import('../lib/graph.js');
const { resolveAbout, resolveFrom } = await import('../lib/geo.js');
const { sentences, numbers, parseFeed } = await import('../lib/text.js');
const { estimate } = await import('../lib/cost.js');
const fmt = await import('../lib/fmt.js');

test('robots.txt: longest match wins, Allow beats Disallow on ties', () => {
  const rules = [{ allow: false, path: '/' }, { allow: true, path: '/news/' }, { allow: false, path: '/news/private' }];
  assert.equal(robotsAllows(rules, '/news/story-1'), true);
  assert.equal(robotsAllows(rules, '/news/private/x'), false);
  assert.equal(robotsAllows(rules, '/rss/search?q=x'), false);
  assert.equal(robotsAllows([{ allow: false, path: '/*.pdf$' }], '/a/b.pdf'), false);
  assert.equal(robotsAllows([], '/anything'), true);
});

test('verifier drops a sentence whose number is not in its evidence', async () => {
  const claims = new Map([['c1', { id: 'c1', text: 'Tests found ethanol at 31.2 per cent in seven districts.', numbers: ['31.2 per cent'], status: 'confirmed', outlet: 'The Hindu' }]]);
  const ok = await verify([{ text: 'Tests found ethanol at 31.2 per cent in seven districts.', claims: ['c1'] }], claims, { writer: 'model', lens: 'facts' });
  assert.equal(ok.stats.passed, 1);
  const bad = await verify([{ text: 'Tests found ethanol at 35 per cent in seven districts.', claims: ['c1'] }], claims, { writer: 'model', lens: 'facts' });
  assert.equal(bad.stats.dropped, 1);
  assert.equal(bad.stats.reasons['number not in evidence'], 1);
  const none = await verify([{ text: 'An unsupported sentence.', claims: [] }], claims, { writer: 'model', lens: 'facts' });
  assert.equal(none.stats.reasons['no evidence'], 1);
});

test('verifier rejects unscoped claims about social media', async () => {
  const claims = new Map([['s1', { id: 's1', kind: 'social', text: 'On the platforms covered, 40 public posts were collected.', numbers: [], status: 'conversation' }]]);
  const r = await verify([{ text: 'People online are furious, with 40 posts.', claims: ['s1'] }], claims, { writer: 'model', lens: 'social' });
  assert.equal(r.stats.reasons['unscoped social claim'], 1);
});

test('quotes must match their source exactly', async () => {
  const claims = new Map([['c1', { id: 'c1', text: 'The minister said “the samples were not collected properly” on Friday.', numbers: [], status: 'single source' }]]);
  const r = await verify([{ text: 'The minister said “the samples were collected improperly”.', claims: ['c1'] }], claims, { writer: 'model', lens: 'facts' });
  assert.equal(r.stats.reasons['quote not exact'], 1);
});

test('claims: wire copy counts once, independent outlets corroborate, spans are exact', () => {
  const body = 'BENGALURU: The state government said 11 of 14 samples exceeded the 20% limit. Officials will meet on Monday.';
  const docs = [
    { id: 1, url: 'https://www.thehindu.com/a', host: 'www.thehindu.com', title: 'Samples exceed limit', summary: '', body, full: 1, published: 1, shingles: '[]', wire_credit: 'pti', links: '[]' },
    { id: 2, url: 'https://indianexpress.com/b', host: 'indianexpress.com', title: 'Samples exceed limit, says state', summary: '', body, full: 1, published: 2, shingles: '[]', wire_credit: 'pti', links: '[]' },
    { id: 3, url: 'https://www.livemint.com/c', host: 'www.livemint.com', title: 'State: 11 of 14 samples over limit', summary: '', body: 'The state government said 11 of 14 samples exceeded the 20% limit, according to its statement.', full: 1, published: 3, shingles: '[]', wire_credit: null, links: '[]' },
  ];
  const { claims } = extractClaims('t', docs);
  const c = claims.find((x) => x.kind !== 'headline' && x.text.includes('11 of 14'));
  assert.ok(c, 'claim extracted');
  assert.equal(c.origins, 2, 'two PTI copies + one Mint report = two independent origins');
  assert.equal(c.status, 'confirmed');
  assert.ok(!c.text.startsWith('BENGALURU'), 'dateline trimmed');
  for (const e of c.evidence) { const d = docs.find((x) => x.id === e.doc); assert.ok(d.body.slice(e.start, e.end).includes('11 of 14')); }
});

test('questions and unattributed first-person fragments are not claims', () => {
  const docs = [{ id: 9, url: 'https://scroll.in/x', host: 'scroll.in', title: 'T', summary: '', full: 1, published: 1, shingles: '[]', links: '[]',
    body: 'What happens when the ethanol content goes beyond 30 per cent? We are proud of the 2024 result and our 12 achievements. The ministry said 893 samples were tested.' }];
  const { claims } = extractClaims('t', docs);
  const texts = claims.filter((c) => c.kind !== 'headline').map((c) => c.text);
  assert.deepEqual(texts, ['The ministry said 893 samples were tested.']);
});

test('geo: About resolves aliases, pincodes and disambiguates Hyderabad', () => {
  const a = resolveAbout('Floods in Madras and Bombay; relief camp at 600028, Chennai.');
  assert.ok(a.some((p) => p.place === 'T:TN:Chennai'));
  assert.ok(a.some((p) => p.place === 'T:MH:Mumbai'));
  assert.ok(a.some((p) => p.place === 'P:600028' && p.confidence === 'high'));
  assert.ok(!resolveAbout('Hyderabad in Sindh, Pakistan saw rain.').some((p) => p.place === 'T:TS:Hyderabad'));
  const f = resolveFrom({ profile: '', lang: 'ta', text: '' });
  assert.equal(f.level, 'state'); assert.equal(f.confidence, 'low');
  assert.equal(resolveFrom({ profile: 'Earth, everywhere', lang: 'en', text: '' }), null);
});

test('text: sentences keep abbreviations, numbers catch Indian units', () => {
  const s = sentences('Dr. Rao said Rs 4.5 crore was spent. The U.S. embassy declined to comment on the matter at all.');
  assert.equal(s.length, 2);
  assert.ok(numbers('A loss of ₹62,000 crore, or 3.2 per cent.').map((n) => n.value).includes('₹62,000 crore'));
});

test('feeds: RSS and Atom parse', () => {
  const rss = '<rss><channel><item><title><![CDATA[Hello & world]]></title><link>https://x.in/a</link><pubDate>Fri, 06 Nov 2026 10:00:00 +0530</pubDate><description>&lt;p&gt;Body&lt;/p&gt;</description></item></channel></rss>';
  const [i] = parseFeed(rss);
  assert.equal(i.title, 'Hello & world'); assert.equal(i.url, 'https://x.in/a'); assert.ok(i.published > 0);
  const atom = '<feed><entry><title>A</title><link href="https://y.in/b"/><updated>2026-11-06T10:00:00Z</updated></entry></feed>';
  assert.equal(parseFeed(atom)[0].url, 'https://y.in/b');
});

test('plan drops question words and keeps entities', () => {
  const p = planFromQuestion('Why is Karnataka saying petrol has 31% ethanol?');
  assert.ok(p.keywords.includes('karnataka') && p.keywords.includes('ethanol'));
  assert.ok(!p.keywords.includes('why') && !p.keywords.includes('saying'));
});

test('cost: base sources stay under $0.005 per reader at the spec reader counts', () => {
  const e = estimate({ tier: 'T2', mode: 'base' });
  assert.ok(e.perReader[100] < 0.005);
  assert.ok(e.readersForTarget <= 15);
  const x = estimate({ tier: 'T5', mode: 'base+x' });
  assert.ok(x.storyData.total > 10 && x.storyData.total < 10.5);
});

test('Indian English formatting', () => {
  assert.equal(fmt.indian(1250000), '12.5 lakh');
  assert.equal(fmt.indian(35000000), '3.5 crore');
  assert.equal(fmt.indian(123456), '1.2 lakh');
  assert.equal(fmt.indian(98765), '98,765');
  assert.match(fmt.time(Date.UTC(2026, 10, 7, 9, 0)), /^2\.30 pm$/);
});

test('relevance: sentences resting on off-topic or background claims are dropped', async () => {
  const claims = new Map([
    ['a', { id: 'a', text: 'BMTC raised fares by 35% on November 5.', numbers: ['35%'], status: 'confirmed', relevance: 'central', outlet: 'The Hindu' }],
    ['b', { id: 'b', text: 'Abhishek Banerjee alleged surveillance of his residence.', numbers: [], status: 'single source', relevance: 'off-topic', outlet: 'NDTV' }],
    ['c', { id: 'c', text: 'Bengaluru has 1,779 buses under the GCC model.', numbers: ['1,779'], status: 'single source', relevance: 'background', outlet: 'Mint' }],
  ]);
  const r = await verify([{ text: 'BMTC raised fares by 35% on November 5.', claims: ['a'] }, { text: 'Abhishek Banerjee alleged surveillance of his residence.', claims: ['b'] }, { text: 'Bengaluru has 1,779 buses under the GCC model.', claims: ['c'] }], claims, { writer: 'extractive', lens: 'facts' });
  assert.equal(r.stats.passed, 1);
  assert.equal(r.stats.reasons['evidence not about this story'], 1);
  assert.equal(r.stats.reasons['background only'], 1);
  const indepth = await verify([{ text: 'Bengaluru has 1,779 buses under the GCC model.', claims: ['c'] }], claims, { writer: 'extractive', lens: 'indepth' });
  assert.equal(indepth.stats.passed, 1, 'background is allowed in the labelled In-depth background');
});
