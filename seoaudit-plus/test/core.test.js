// Unit tests for the parts SEOAudit++ computes in code. Run: npm test
// (node --test gives db.js a throwaway data dir automatically.)
const test = require('node:test');
const assert = require('node:assert');
const A = require('../lib/audits');
const K = require('../lib/keywords');
const R = require('../lib/rank');
const P = require('../lib/plan');
const agents = require('../lib/agents');

const page = (url, o = {}) => ({ url, status: 200, depth: 1, title: `A descriptive page title for ${url}`, meta_description: `Description for ${url} `.repeat(4), h1: ['Heading'], canonical: url,
  canonicals: [url], meta_robots: '', headers: { 'Content-Encoding': 'br' }, links: [], images: [], scripts: [], stylesheets: [], jsonld: [], jsonld_errors: [], microdata: [],
  words: 600, text_hash: url, heading_order: [1, 2], og: { title: 't', image: 'i' }, lang: 'en', viewport: 'width=device-width', doctype: true, dom_nodes: 300,
  inline_js_bytes: 0, inline_css_bytes: 0, duplicate_ids: 0, deprecated_tags: {}, js_links: 0, ttfb_ms: 200, bytes: 50000, mixed_content: 0, ...o });

function crawl(pages, summary = {}) {
  return { pages, summary: { robots: { status: 200, text: 'User-agent: *\nAllow: /', sitemaps: ['https://x.com/sitemap.xml'] }, sitemaps: [{ url: 'https://x.com/sitemap.xml', status: 200, urls: pages.length }],
    sitemap_urls: pages.map(p => p.url), probes: {}, assets: {}, ...summary } };
}
const ctx = c => ({ crawl: c, render: { pages: [] }, psi: [], links: null, gsc: {}, competitorCrawls: {}, startUrl: 'https://x.com/', brand: 'X', domain: 'x.com', seeds: [] });

test('a clean site produces no technical/meta defects and scores 100', () => {
  const ps = ['https://x.com/', 'https://x.com/a/', 'https://x.com/b/'].map(u => page(u, { links: [{ href: 'https://x.com/a/', internal: true, rel: '', anchor: 'a' }, { href: 'https://x.com/b/', internal: true, rel: '', anchor: 'b' }, { href: 'https://x.com/', internal: true, rel: '', anchor: 'home' }] }));
  const r = A.runAll(ctx(crawl(ps)));
  const bad = r.findings.filter(f => ['technical', 'meta'].includes(f.audit) && f.severity !== 'info');
  assert.deepStrictEqual(bad.map(f => f.id), []);
  assert.strictEqual(r.scores.technical, 100);
});

test('duplicate titles, missing H1 and 404s are found with the exact URLs', () => {
  const ps = [page('https://x.com/', { title: 'Same' }), page('https://x.com/a/', { title: 'Same', h1: [] }), { url: 'https://x.com/gone/', status: 404 }];
  ps[0].links = [{ href: 'https://x.com/gone/', internal: true, rel: '', anchor: 'gone' }];
  const r = A.runAll(ctx(crawl(ps)));
  const by = Object.fromEntries(r.findings.map(f => [f.id, f]));
  assert.ok(by['meta.M02']); assert.deepStrictEqual(by['meta.M02'].urls.sort(), ['https://x.com/', 'https://x.com/a/']);
  assert.ok(by['meta.M10']); assert.deepStrictEqual(by['meta.M10'].urls, ['https://x.com/a/']);
  assert.strictEqual(by['technical.T01'].severity, 'critical');   // the 404 is still linked
});

test('noindex and canonicalised pages are not indexable', () => {
  const M = A.model(crawl([page('https://x.com/'), page('https://x.com/n/', { meta_robots: 'noindex,follow' }), page('https://x.com/c/', { canonical: 'https://x.com/' })]));
  assert.deepStrictEqual(M.indexable.map(p => p.url), ['https://x.com/']);
});

test('schema: required properties and template expectations', () => {
  const ps = [page('https://x.com/', { jsonld: [{ '@type': 'LocalBusiness', name: 'X' }] }), page('https://x.com/products/a/', { jsonld: [] })];
  const r = A.runAll(ctx(crawl(ps)));
  const s3 = r.findings.find(f => f.id === 'schema.S03');
  assert.ok(s3 && s3.evidence.examples[0].missing.includes('address'));
  assert.ok(r.findings.find(f => f.id === 'schema.S04'));
});

test('score formula: one critical on every page costs 18 points', () => {
  assert.strictEqual(A.score([{ severity: 'critical', affected: 10, total: 10 }]), 82);
  assert.strictEqual(A.score([]), 100);
});

test('seeds, places and classes are derived from data', () => {
  assert.deepStrictEqual(K.seedsFrom('electric scooter, ev price\nbest ev', 'EV'), ['electric scooter', 'ev price', 'best ev', 'ev']);
  assert.strictEqual(K.hasPlace('electric scooter in chennai', 'in'), 'chennai');
  const rows = [
    { keyword: 'electric scooter', volume: 50000, sources: ['x'], tier: 1, monthly: Array.from({ length: 12 }, (_, i) => ({ y: 2026, m: 12 - i, v: i < 3 ? 2000 : 1000 })) },
    { keyword: 'how to charge an electric scooter at home', volume: 300, sources: ['x'], tier: 1 },
    { keyword: 'buy electric scooter online price', volume: 900, sources: ['x'], tier: 1, intent: 'transactional' },
    { keyword: 'electric scooter chennai', volume: 700, sources: ['x'], tier: 1 }
  ];
  K.classify(rows, { seeds: ['electric scooter'], iso2: 'in', projectId: null, gscNew: new Set() });
  assert.ok(rows[0].classes.includes('primary') && rows[0].classes.includes('emerging'));
  assert.ok(rows[1].classes.includes('question') && rows[1].classes.includes('long_tail'));
  assert.ok(rows[2].classes.includes('merchant'));
  assert.ok(rows[3].classes.includes('location'));
});

test('programmatic templates need 5+ real variants', () => {
  const rows = ['chennai', 'mumbai', 'delhi', 'pune', 'hyderabad'].map(c => ({ keyword: `ev showroom in ${c}` }));
  const t = K.programmatic(rows, 'in');
  assert.strictEqual(t.length, 1); assert.strictEqual(t[0].template, 'ev showroom in {city}');
  assert.strictEqual(K.programmatic(rows.slice(0, 4), 'in').length, 0);
});

test('SOV: position 1 on all demand = 100%, absent = 0', () => {
  const uni = [{ keyword: 'a', volume: 100, cluster: 'a' }, { keyword: 'b', volume: 300, cluster: 'a' }];
  const rows = [{ period: 'B', keyword: 'a', domain: 'x.com', position: 1 }, { period: 'B', keyword: 'b', domain: 'x.com', position: 1 }, { period: 'B', keyword: 'a', domain: 'y.com', position: null }, { period: 'B', keyword: 'b', domain: 'y.com', position: null }];
  const s = R.sov(rows, uni, [], R.DEFAULT_CTR, ['x.com', 'y.com']).filter(r => r.cluster === '__narrative__');
  assert.strictEqual(s.find(r => r.domain === 'x.com').sov, 100);
  assert.strictEqual(s.find(r => r.domain === 'y.com').sov, 0);
  assert.strictEqual(s.find(r => r.domain === 'x.com').share, 100);
});

test('compare periods are ordered earlier = A', () => {
  const p = R.periods({ mode: 'compare', period: { a: { from: '2026-09-01', to: '2026-09-30' }, b: { from: '2026-06-01', to: '2026-06-30' } } });
  assert.deepStrictEqual(p.map(x => x.key + x.to), ['A2026-06-30', 'B2026-09-30']);
});

test('target simulation: moving to target raises SOV, never above 100', () => {
  const universe = { rows: [{ keyword: 'a', volume: 1000, cluster: 'a', classes: ['primary'], kd: 30 }, { keyword: 'b', volume: 500, cluster: 'a', classes: ['secondary'], kd: 10 }] };
  const rankRows = [{ period: 'B', keyword: 'a', domain: 'x.com', position: 12, url: 'u' }, { period: 'B', keyword: 'b', domain: 'x.com', position: null, url: '' }, { period: 'B', keyword: 'a', domain: 'y.com', position: 1 }, { period: 'B', keyword: 'b', domain: 'y.com', position: 2 }];
  const sctx = { universe, rankRows, domain: 'x.com', competitorDomains: ['y.com'], curve: R.DEFAULT_CTR, links: null };
  const c = P.candidates(sctx);
  assert.strictEqual(c.length, 2);
  const t = P.targets(sctx, c, 12);
  assert.ok(t.target.sov > t.current.sov && t.target.sov <= 100);
  assert.strictEqual(t.leader.domain, 'y.com');
});

test('work plan respects capacity per owner per sprint', () => {
  const fs = [{ id: 'a.1', audit: 'technical', title: 'big', owner: 'Dev', severity: 'critical', effort_h: 70, impact: { clicks_low: 10, clicks_high: 20 } },
    { id: 'a.2', audit: 'meta', title: 'small', owner: 'Content', severity: 'high', effort_h: 5, impact: { clicks_low: 1, clicks_high: 2 } }];
  const w = P.workplan(fs, { portfolio: [] }, { capacity: { Dev: 40, SEO: 30, Content: 40 } });
  for (const s of w.sprints) assert.ok(s.used.Dev <= 40.001);
  assert.ok(w.sprints.length >= 2);
});

test('numbers guard flags numbers not present in the evidence', () => {
  assert.deepStrictEqual(agents.numbersGuard('We found 123 broken links and 45 redirects', '{"broken":123}'), ['45']);
});

test('robots: RFC 9309 grouping, longest match, stranded rules detected', () => {
  const t = 'User-agent: *\nUser-agent: AhrefsSiteAudit\nAllow: /\n\nUser-agent: AhrefsBot\nAllow: /\nDisallow: /api/\nDisallow: /cart\nDisallow: /checkout\n';
  assert.strictEqual(A.robotsMatcher(t, 'googlebot')('/api/x'), true);
  assert.strictEqual(A.robotsMatcher(t, 'ahrefsbot')('/api/x'), false);
  assert.strictEqual(A.robotsMatcher('User-agent: *\nDisallow: /a\nAllow: /a/b', 'googlebot')('/a/b/c'), true);
  const r = A.runAll(ctx(crawl([page('https://x.com/')], { robots: { status: 200, text: t, sitemaps: ['s'] } })));
  assert.ok(r.findings.find(f => f.id === 'technical.T40'));
});

test('a 429 is never counted as a broken page', () => {
  const r = A.runAll(ctx(crawl([page('https://x.com/'), { url: 'https://x.com/slow/', status: 429 }])));
  assert.ok(!r.findings.find(f => f.id === 'technical.T01'));
  assert.ok(r.findings.find(f => f.id === 'technical.T00' && f.severity === 'info'));
});

test('clusters are head-anchored, not chained, and Hindi survives normalising', () => {
  const rows = ['electric scooter', 'electric scooter price', 'electric scooter price in india', 'scooty under 50000', 'ev scooter under 50000', 'electric bike']
    .map((k, i) => ({ keyword: k, volume: 1000 - i * 100 }));
  const c = K.cluster(rows, {});
  const of = k => rows.find(r => r.keyword === k).cluster;
  assert.strictEqual(of('electric scooter price in india'), 'electric scooter');
  assert.strictEqual(of('electric bike'), 'electric bike');
  assert.ok(c.every(x => x.volume > 0));
  assert.strictEqual(K.norm('कोमाकी इलेक्ट्रिक'), 'कोमाकी इलेक्ट्रिक');
});

test('generic narrative words never make a keyword relevant', () => {
  const rel = K.relevance(['electric scooter price', 'best electric scooter in india'], 'electric scooters', []);
  assert.strictEqual(rel({ keyword: 'copper price' }), 0);
  assert.strictEqual(rel({ keyword: 'air india' }), 0);
  assert.strictEqual(rel({ keyword: 'electric scooter under 50000' }), 1);
});

test('city sampling: expected CTR averages over every sampled city', () => {
  const serps = { 'ev scooter': { source: 'dfs', organic: [], byCity: { A: [{ pos: 1, domain: 'x.com', url: 'u' }], B: [{ pos: 3, domain: 'y.com', url: 'v' }] } } };
  const curve = [0.3, 0.2, 0.1, ...Array(17).fill(0.01)];
  const rows = R.sov([...require('../lib/rank').__test.positions(serps, ['x.com', 'y.com'], curve).map(r => ({ ...r, period: 'B' }))], [{ keyword: 'ev scooter', volume: 1000 }], [], curve, ['x.com', 'y.com']).filter(r => r.cluster === '__narrative__');
  assert.strictEqual(rows.find(r => r.domain === 'x.com').sov, 50);       // 0.3 in one of two cities → 0.15 / 0.3
  assert.strictEqual(rows.find(r => r.domain === 'y.com').sov, 16.67);    // 0.1/2 / 0.3
});

test('exact brand share = Search Console clicks ÷ Google Ads searches for the same months', () => {
  const uni = [{ keyword: 'ev scooter', volume: 1000, monthly: [{ y: 2026, m: 9, v: 2000 }, { y: 2026, m: 10, v: 1000 }], cluster: 'ev' }];
  const gsc = { ok: true, queries: [{ query: 'ev scooter', clicks: 300, impressions: 900 }] };
  const a = R.brandActual(['ev scooter'], uni, gsc, { key: 'B', from: '2026-09-01', to: '2026-09-30' });
  assert.strictEqual(a.searches, 2000); assert.strictEqual(a.clicks, 300); assert.strictEqual(a.click_share, 15); assert.strictEqual(a.impression_share, 45);
});

test('keywords with no measurement in a period leave the SOV denominator', () => {
  const uni = [{ keyword: 'a', volume: 100 }, { keyword: 'b', volume: 900 }];
  const rows = [{ period: 'A', keyword: 'a', domain: 'x.com', position: 1, source: 'dfs' }, { period: 'A', keyword: 'b', domain: 'x.com', position: null, source: 'no data' }];
  const s = R.sov(rows, uni, [], R.DEFAULT_CTR, ['x.com']).find(r => r.cluster === '__narrative__');
  assert.strictEqual(s.sov, 100); assert.strictEqual(s.demand, 100);
});

test('product carousels count: a brand gets its share of the visible products at the block position', () => {
  const curve = [0.3, 0.2, 0.1, ...Array(17).fill(0.01)];
  const serps = { 'electric scooty': { source: 'dfs', organic: [], byCity: { Mumbai: [
    { pos: 1, type: 'popular_products', sellers: ['komaki', 'komaki', 'ola electric', 'hero', 'komaki', 'pure ev', 'komaki', 'other'] },
    { pos: 2, type: 'organic', domain: 'olaelectric.com', url: 'u' }] } } };
  const rows = require('../lib/rank').__test.positions(serps, ['komaki.in', 'olaelectric.com'], curve, { 'komaki.in': ['komaki'], 'olaelectric.com': ['ola', 'olaelectric'] });
  const k = rows.find(r => r.domain === 'komaki.in'), o = rows.find(r => r.domain === 'olaelectric.com');
  assert.strictEqual(k.position, 1); assert.strictEqual(k.ectr, 0.3 * 4 / 8); assert.strictEqual(k.products, '4/8');
  assert.strictEqual(o.position, 1); assert.strictEqual(o.ectr, 0.3 * 1 / 8);   // its carousel product beats its organic #2
});

test('close variants with one Keyword Planner volume collapse to one keyword; brand clicks sum across them', () => {
  const uni = [{ keyword: 'electric scooter', volume: 550000, variants: ['scooter electric'], monthly: [{ y: 2026, m: 9, v: 550000 }] }];
  const gsc = { ok: true, queries: [{ query: 'electric scooter', clicks: 100, impressions: 1000 }, { query: 'scooter electric', clicks: 10, impressions: 50 }] };
  const a = R.brandActual(['electric scooter'], uni, gsc, { key: 'B', from: '2026-09-01', to: '2026-09-30' });
  assert.strictEqual(a.clicks, 110); assert.strictEqual(a.searches, 550000);
});

test('carousel products are attributed by title, whole words, also in city-less snapshots', () => {
  const curve = R.DEFAULT_CTR;
  // A historical snapshot: no byCity, no seller field — only product titles.
  const serps = { 'electric scooter': { organic: [{ pos: 2, domain: 'bikewale.com', url: 'https://bikewale.com/' }], elements: [
    { pos: 1, type: 'popular_products', sellers: ['komaki x-one electric scooter', 'yakuza neu electric scooter', 'leather seat cover', 'motorola edge'] },
    { pos: 2, type: 'organic', domain: 'bikewale.com', url: 'https://bikewale.com/' }] } };
  const rows = R.__test.positions(serps, ['komaki.in', 'atherenergy.com', 'olaelectric.com'], curve, { 'komaki.in': ['komaki'], 'atherenergy.com': ['ather'], 'olaelectric.com': ['ola'] });
  const by = Object.fromEntries(rows.map(r => [r.domain, r]));
  assert.equal(by['komaki.in'].position, 1);
  assert.equal(by['komaki.in'].products, '1/4');
  assert.equal(by['atherenergy.com'].position, null);   // "leather" is not Ather
  assert.equal(by['olaelectric.com'].position, null);   // "motorola" is not Ola
});

test('keyword norm joins spaced letters', () => {
  assert.equal(K.norm('t v s electric scooter'), 'tvs electric scooter');
  assert.equal(K.norm('best electric scooter i n india'), 'best electric scooter in india');
  assert.equal(K.norm('e bike price'), 'e bike price');
});

test('target simulation moves SOV when picked keywords improve (ectr rows)', () => {
  const curve = R.DEFAULT_CTR;
  const rankRows = [{ period: 'B', keyword: 'ev scooter', domain: 'x.com', position: 8, ectr: R.ctrAt(curve, 8) * 0.5, source: 'serp' },
    { period: 'B', keyword: 'ev scooter', domain: 'y.com', position: 1, ectr: R.ctrAt(curve, 1), source: 'serp' }];
  const universe = { rows: [{ keyword: 'ev scooter', volume: 1000 }] };
  const t = P.targets({ rankRows, universe, curve, domain: 'x.com', competitorDomains: ['y.com'] }, [{ keyword: 'ev scooter', target: 2, months: 4, cluster: 'ev', gain_clicks: 10 }], 12);
  assert.ok(t.target.sov > t.current.sov, `${t.current.sov} → ${t.target.sov}`);
});

test('portfolio narrative bucketing: brand, competitor, signals, local, off-topic', () => {
  const PF = require('../lib/portfolio');
  const b = PF.makeBucketer(PF.DEFAULT_BUCKETS, 'in');
  assert.equal(b('komaki x one', { branded: true }), 'Your brand');
  assert.equal(b('ather rizta', { competitor_brand: true }), 'Competitor & other brands');
  assert.equal(b('electric scooter price', {}), 'Price & offers');
  assert.equal(b('best electric scooter', {}), 'Best & comparisons');
  assert.equal(b('electric scooter delhi', {}), 'Where to buy (local)');
  assert.equal(b('hindi', { unrelated: true }), 'Off-topic');
  assert.equal(b('electric scooter', {}), 'Core category');
});

test('crawl: site-wide nav stored once is re-attached before audits (inlinks unchanged)', () => {
  const nav = [{ href: 'https://x.com/a', anchor: 'A', internal: true, rel: '', in_nav: true }, { href: 'https://x.com/b', anchor: 'B', internal: true, rel: '', in_nav: true }];
  const crawl = { summary: { nav_sets: { n1: nav } }, pages: [
    { url: 'https://x.com/', status: 200, title: 'Home', depth: 0, nav_ref: 'n1', links: [{ href: 'https://x.com/c', anchor: 'C', internal: true, rel: '' }] },
    { url: 'https://x.com/a', status: 200, title: 'A', depth: 1, nav_ref: 'n1', links: [] },
    { url: 'https://x.com/b', status: 200, title: 'B', depth: 1, links: nav.slice() },
    { url: 'https://x.com/c', status: 200, title: 'C', depth: 1, links: [] }] };
  A.expandNav(crawl);
  assert.equal(crawl.pages[0].links.length, 3);
  A.expandNav(crawl);                                   // idempotent
  assert.equal(crawl.pages[0].links.length, 3);
  assert.ok(!Object.keys(crawl.pages[0]).includes('_nav'));   // never serialised
});
