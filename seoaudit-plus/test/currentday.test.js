// A current-day audit and brands without Search Console: the rules that keep them honest.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../lib/keywords');
const R = require('../lib/rank');
const P = require('../lib/plan');
const A = require('../lib/audits');

const shift = n => new Date(new Date(R.today()).getTime() - n * 864e5).toISOString().slice(0, 10);

test('periods: B ending today reads Search Console 3 days back, A shifts equally, lengths stay equal', () => {
  const [a, b] = R.periods({ mode: 'compare', period: { a: { from: shift(59), to: shift(30) }, b: { from: shift(29), to: shift(0) } } });
  assert.strictEqual(b.to, shift(0));
  assert.strictEqual(b.live, true);
  assert.strictEqual(b.endedDaysAgo, 0);
  assert.strictEqual(b.gscTo, shift(3));
  assert.strictEqual(b.gscFrom, shift(32));
  assert.strictEqual(a.gscTo, shift(33));
  assert.ok(a.gscTo < b.gscFrom, 'windows never overlap');
  const len = p => (new Date(p.gscTo) - new Date(p.gscFrom)) / 864e5;
  assert.strictEqual(len(a), 29); assert.strictEqual(len(b), 29);
});
test('periods: a range already 3+ days old is read as asked', () => {
  const [, b] = R.periods({ mode: 'compare', period: { a: { from: shift(70), to: shift(40) }, b: { from: shift(39), to: shift(9) } } });
  assert.strictEqual(b.gscTo, shift(9)); assert.strictEqual(b.gscLagDays, 0);
});
test('periods: snapshot today is live, with the same Search Console lag', () => {
  const p = R.periods({ mode: 'single', period: { date: shift(0) } });
  assert.strictEqual(p.length, 1); assert.strictEqual(p[0].live, true); assert.strictEqual(p[0].gscTo, shift(3));
});

const names = (n, domain, category, seeds = [], rows = []) => K.distinctiveName(n, { domain, category, seeds, rows }).words;
test('brand names: a category word in the name is not the brand', () => {
  const seeds = ['motorcycles', 'motor cycles'];
  assert.deepStrictEqual(names('Jawa Yezdi Motorcycles', 'jawayezdimotorcycles.com', 'Motor Cycles', seeds), K.tokens('jawa yezdi'));
  assert.deepStrictEqual(names('Bakewell Biscuits', 'bakewellbiscuits.co.in', 'Biscuits', ['biscuits']), K.tokens('bakewell'));
  assert.ok(!names('Kshetra Oil Spices And Beyond Trading LLP', 'kshetrafoods.com', 'FMCG - Oil, Spices, Rice', ['oil', 'spices']).includes('oil'));
  assert.deepStrictEqual(names('Dukes India', 'dukesindia.com', 'FMCG'), K.tokens('dukes'));
});
test('brand names: a misspelt category word does not replace the company', () => {
  const w = names('Honda Motorcyles', 'powersports.honda.com', 'Motor Cycles', ['motorcycles']);
  assert.ok(w.includes('honda') || w.length === 0 || !w.some(x => x.startsWith('motorcy')), `got ${w}`);
  assert.ok(!w.some(x => x.startsWith('motorcy')));
});
test('brand names: real brand words survive, even dominating the keyword list', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ keyword: i < 60 ? `komaki model ${i}` : `scooter ${i}` }));
  assert.deepStrictEqual(names('Komaki', 'komaki.in', 'electric scooters', ['electric scooter'], rows), ['komaki']);
  const r2 = Array.from({ length: 100 }, (_, i) => ({ keyword: i < 40 ? `yezdi model ${i}` : `motorcycle ${i}` }));
  assert.ok(names('Jawa Yezdi Motorcycles', 'jawayezdimotorcycles.com', 'Motor Cycles', ['motorcycles'], r2).includes('yezdi'));
});

const ctx0 = { scores: {}, sovRows: [{ domain: 'x.in', cluster: '__narrative__', period: 'B', est_clicks: 86844 }], domain: 'x.in', pageCount: 100 };
const finding = () => ({ id: 'meta.M01', audit: 'meta', severity: 'high', urls: ['https://x.in/a'], affected: 1, total: 100, impact_class: 'title', evidence: {} });
test('impact: real Search Console clicks are "measured"', () => {
  const f = [finding()];
  const r = P.impacts(f, { ...ctx0, gsc: { B: { ok: true, from: shift(30), to: shift(1), totals: { clicks: 3000 }, pages: [] } } });
  assert.strictEqual(r.base.kind, 'measured'); assert.ok(!f[0].impact.estimated);
});
test('impact: without Search Console a third-party estimate is labelled an estimate', () => {
  const f = [finding()];
  const r = P.impacts(f, { ...ctx0, organic: { latest: { etv: 500 } } });
  assert.strictEqual(r.base.kind, 'estimate'); assert.strictEqual(r.base.clicks, 500);
  assert.ok(f[0].impact.estimated); assert.ok(/third-party/.test(r.base.source));
});
test('impact: modelled volume × CTR never becomes a click figure', () => {
  const f = [finding()];
  const r = P.impacts(f, { ...ctx0 });
  assert.strictEqual(r.base.kind, 'none'); assert.strictEqual(r.base.clicks, 0);
  assert.strictEqual(f[0].impact.clicks_high, null);
  assert.strictEqual(r.total.high, 0);
});

const curve = R.DEFAULT_CTR;
const universe = { rows: [{ keyword: 'wires', volume: 1000, classes: ['primary'] }, { keyword: 'cable price', volume: 500, classes: ['primary'] }] };
const rankRows = [{ period: 'B', keyword: 'wires', domain: 'x.in', position: 15, ectr: 0.01 }, { period: 'B', keyword: 'wires', domain: 'y.in', position: 2, ectr: 0.15 }, { period: 'B', keyword: 'cable price', domain: 'y.in', position: 3, ectr: 0.1 }, { period: 'B', keyword: 'cable price', domain: 'x.in', position: null, ectr: 0 }];
const picks = [{ keyword: 'wires', cluster: 'c', target: 5, months: 6, gain_clicks: 10 }];
test('targets: no click figure without calibration; a scaled one with it', () => {
  const base = { rankRows, universe, curve, domain: 'x.in', competitorDomains: ['y.in'] };
  const none = P.targets(base, picks, 12);
  assert.strictEqual(none.clicks_calibrated, false);
  assert.strictEqual(none.current.est_clicks, null);
  assert.ok(none.milestones.every(m => m.est_clicks === null));
  const est = P.targets({ ...base, clickCalib: { factor: 0.1, actual: 50, modelled: 500, source: 'estimate' } }, picks, 12);
  assert.strictEqual(est.clicks_calibrated, true); assert.ok(/third-party/.test(est.clicks_basis));
  assert.ok(typeof est.current.est_clicks === 'number');
});
test('targets: DataForSEO rank stretches timeframes when Ahrefs DR is missing', () => {
  const mk = rank => P.candidates({ rankRows, universe, curve, domain: 'x.in', competitorDomains: ['y.in'], links: { brand: { rank }, competitors: [{ rank: 700 }] } }).find(c => c.keyword === 'wires').months;
  assert.ok(mk(100) > mk(700), 'a weak domain takes longer than one level with the leader');
});

test('market leaders: unnamed sites that hold the page are shown, named ones flagged', () => {
  const serps = { wires: { byCity: { Mumbai: [{ type: 'organic', domain: 'www.amazon.in', pos: 1 }, { type: 'organic', domain: 'x.in', pos: 15 }, { type: 'local_pack', domain: 'z.in', pos: 2 }], Delhi: [{ type: 'organic', domain: 'amazon.in', pos: 2 }] } }, __A: 5 };
  const m = R.marketLeaders(serps, universe.rows, curve, ['x.in', 'y.in']);
  assert.strictEqual(m.leaders[0].domain, 'amazon.in'); assert.strictEqual(m.leaders[0].named, false);
  assert.ok(m.leaders.find(l => l.domain === 'x.in').named);
  assert.ok(!m.leaders.find(l => l.domain === 'z.in'), 'only organic results count');
  assert.ok(m.leaders.every(l => l.sov <= 100));
});

test('redirect chains are counted once from the redirect graph, in any fetch order', () => {
  const page = u => ({ url: u, status: 200, depth: 1, title: `Title for ${u} long enough to pass`, meta_description: 'd', canonicals: [u], canonical: u, meta_robots: '', headers: {}, links: [], images: [], scripts: [], stylesheets: [], jsonld: [], h1: ['h'], words: 400 });
  const pages = [page('https://x.in/p'), { url: 'https://x.in/c', status: 301, location: 'https://x.in/p/' }, { url: 'https://x.in/p/', status: 308, location: 'https://x.in/p' }, { url: 'https://x.in/q', status: 301, location: 'https://x.in/p' }];
  const run = recs => A.runAll({ crawl: { pages: recs, summary: {} }, render: null, psi: [], links: null, gsc: {}, competitorCrawls: {}, cannibalisation: [], unmappedPrimaries: [], contentDepth: {}, startUrl: 'https://x.in/', brand: 'X', domain: 'x.in', seeds: [] }).findings.find(f => f.code === 'T04');
  assert.ok(run(pages).title.startsWith('1 redirect chain'));
  assert.ok(run([...pages].reverse()).title.startsWith('1 redirect chain'));
});

test('snapshot lookback: 1/3/6/9/12 calendar months before the date, with month-end clamps', () => {
  assert.strictEqual(R.monthsBefore('2026-11-02', 1), '2026-10-03');
  assert.strictEqual(R.monthsBefore('2026-11-02', 12), '2025-11-03');
  assert.strictEqual(R.monthsBefore('2026-03-31', 1), '2026-03-01');
  assert.strictEqual(R.monthsBefore('2026-11-02', 9), '2026-02-03');
  const [p] = R.periods({ mode: 'single', period: { date: shift(0), months: 6 } });
  assert.strictEqual(p.months, 6); assert.strictEqual(p.from, R.monthsBefore(shift(0), 6)); assert.strictEqual(p.gscTo, shift(3)); assert.ok(p.single);
});

const C = require('../lib/connectors');
const pg = (u, o = {}) => ({ url: u, status: 200, depth: 1, title: `A descriptive title for ${u}`, meta_description: 'A description', canonicals: [u], canonical: u, meta_robots: '', headers: {}, links: [], images: [], scripts: [], stylesheets: [], jsonld: [], h1: ['h'], words: 400, ...o });
const runA = (pages, extra = {}, summary = {}) => A.runAll({ crawl: { pages, summary }, render: null, psi: [], links: null, gsc: {}, competitorCrawls: {}, cannibalisation: [], unmappedPrimaries: [], contentDepth: {}, startUrl: 'https://x.in/', brand: 'X', domain: 'x.in', seeds: [], ...extra });

test('results pages: Google redirect items resolve to the real site', () => {
  assert.deepStrictEqual(C.realSite({ domain: 'google.com', url: 'https://google.com/goto?url=abc', breadcrumb: 'https://www.amazon.in' }), ['amazon.in', 'https://www.amazon.in']);
  assert.strictEqual(C.realSite({ domain: 'google.com', url: 'https://google.com/goto?url=abc', breadcrumb: '', website_name: 'Facebook\u00a0·\u00a0Polycab' })[0], 'facebook.com');
  assert.strictEqual(C.realSite({ domain: 'www.x.in', url: 'https://www.x.in/a' })[1], 'https://www.x.in/a');
  assert.strictEqual(C.realSite({ domain: 'support.google.com', url: 'https://support.google.com/a' })[0], 'support.google.com');
});
test('a bot challenge is not a page: not audited, not a 4xx', () => {
  const r = runA([pg('https://x.in/'), { url: 'https://x.in/b', status: 403, blocked: 'bot challenge' }, pg('https://x.in/c', { title: 'Verify your browser', blocked: 'bot challenge' })]);
  assert.ok(!r.findings.find(f => f.id === 'technical.T01'));
  assert.strictEqual(r.stats.html, 1);
});
test('click depth comes from the link graph, including through redirects', () => {
  const l = href => ({ href, internal: true, rel: '' });
  const pages = [pg('https://x.in/', { links: [l('https://x.in/r')] }), { url: 'https://x.in/r', status: 301, location: 'https://x.in/a' }, pg('https://x.in/a', { depth: null, links: [l('https://x.in/b')] }), pg('https://x.in/b', { depth: null })];
  const M = A.model({ pages, summary: { start: 'https://x.in/' } });
  assert.strictEqual(M.byUrl.get('https://x.in/a').depth, 1);
  assert.strictEqual(M.byUrl.get('https://x.in/b').depth, 2);
  assert.ok(M.byUrl.get('https://x.in/a').inlinks >= 1, 'a link through a redirect counts');
});
test('robots: blocking one bot is not blocking everyone', () => {
  const finds = text => runA([pg('https://x.in/')], {}, { robots: { status: 200, text } }).findings.find(f => f.id === 'technical.T14');
  assert.ok(!finds('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n'));
  assert.ok(finds('User-agent: *\nDisallow: /\n'));
});
test('merchant: offers on a ProductGroup variant count; seller match is whole-word', () => {
  const group = pg('https://x.in/product/a', { jsonld: [{ '@type': 'ProductGroup', name: 'A', brand: 'X', hasVariant: [{ '@type': 'Product', sku: '1', offers: { '@type': 'Offer', price: 10, priceCurrency: 'INR', availability: 'InStock' } }] }] });
  const lm = { collect: { names: { 'x.in': 'Royal', 'y.in': 'Y' }, words: { 'x.in': ['royal'], 'y.in': ['y1'] }, shopping: { 'x.in': { query: 'royal', brand_items: [{ title: 'Royal A', seller: 'royal erado' }, { title: 'Royal B', seller: 'royal store' }] } } } };
  const r = runA([pg('https://x.in/'), group], { competitorDomains: ['y.in'], localMerchant: lm });
  const ids = r.findings.filter(f => f.audit === 'merchant').map(f => f.code);
  assert.ok(!ids.includes('P04') && !ids.includes('P05'), `got ${ids}`);
});
test('backlinks: a spam-anchor blast is reported and not counted as authority', () => {
  const links = { brand: { domain: 'x.in', refdomains: 2897, rank: 132 }, competitors: [{ domain: 'y.in', refdomains: 500, rank: 300 }], anchors: [{ anchor: 'Premium SEO Backlinks x.in', refdomains: 2769 }, { anchor: 'x', refdomains: 20 }] };
  const r = runA([pg('https://x.in/')], { links });
  assert.ok(r.findings.find(f => f.id === 'backlinks.L09'));
  const l1 = r.findings.find(f => f.id === 'backlinks.L01');
  assert.ok(l1 && /128/.test(l1.title), 'the leader is compared with the clean count');
  assert.ok(r.findings.find(f => f.id === 'backlinks.L02'), 'authority falls back to DataForSEO rank');
});
test('plan: one timeframe rule, authority gap from DataForSEO rank', () => {
  assert.strictEqual(P.authorityGap({ brand: { rank: 100 }, competitors: [{ rank: 700 }] }), 60);
  assert.strictEqual(P.monthsFor(30, true, 60), 12);
  assert.strictEqual(P.monthsFor(30, false, 0), 4);
});

test('backlinks: clean counts decide L01; broken links our crawl saw alive are dropped', () => {
  const links = { brand: { domain: 'x.in', refdomains: 2890, refdomains_clean: 64, rank: 100 }, competitors: [{ domain: 'y.in', refdomains: 800, refdomains_clean: 700, rank: 300 }], anchors: [], broken: [{ from: 'https://a.com', to: 'https://x.in/', code: 404 }, { from: 'https://a.com', to: 'https://x.in/gone', code: 404 }] };
  const r = runA([pg('https://x.in/')], { links });
  const l1 = r.findings.find(f => f.id === 'backlinks.L01');
  assert.ok(l1 && /brand 64/.test(l1.title) && /700/.test(l1.title), l1 && l1.title);
  assert.ok(r.findings.find(f => f.id === 'backlinks.L09'));
  assert.strictEqual(r.findings.find(f => f.id === 'backlinks.L07').affected, 1);
});

const IC = require('../lib/indexcheck');
const runAudits = (over = {}) => A.runAll({ crawl: { pages: [], summary: {} }, render: null, psi: [], links: null, gsc: {}, competitorCrawls: {}, cannibalisation: [], unmappedPrimaries: [], contentDepth: {}, startUrl: 'https://x.in/', brand: 'X', domain: 'x.in', seeds: [], ...over }).findings;
const pg2 = (u, o = {}) => ({ url: u, status: 200, depth: 1, title: `A proper title for this page ${u}`, meta_description: 'd', canonicals: [u], canonical: u, meta_robots: '', headers: {}, links: [], images: [], scripts: [], stylesheets: [], jsonld: [], h1: ['h'], words: 400, ...o });

test('index check: ranking evidence first, exact URL match, errors stay unknown', async () => {
  const pages = ['https://x.in/', 'https://x.in/a', 'https://x.in/b', 'https://x.in/c', 'https://x.in/d'].map(u => ({ url: u, depth: 1 }));
  const asked = [];
  const live = async jobs => jobs.map(j => { asked.push(j.keyword);
    if (j.keyword.endsWith('/b')) return { organic: [{ url: 'https://x.in/b?srsltid=abc', title: 'B' }] };
    if (j.keyword.endsWith('/c')) return { organic: [{ url: 'https://x.in/c/child', title: 'child' }] };
    if (j.keyword.endsWith('/d')) return { error: 'SE error' };
    return { organic: [] }; });
  const x = await IC.check({ pages, rankedUrls: ['https://www.x.in/a/'], live });
  assert.strictEqual(x.proven_by_rankings, 1);
  assert.ok(!asked.includes('site:x.in/a'), 'a ranking page is not asked about');
  assert.strictEqual(x.found, 1);
  assert.deepStrictEqual(x.not_found.sort(), ['https://x.in/', 'https://x.in/c']);
  assert.strictEqual(x.unknown, 1);
});
test('index check: a result reduced to the bare site by Google redirects still proves the page', async () => {
  const x = await IC.check({ pages: [{ url: 'https://x.in/deep/page', depth: 2 }], live: async () => [{ organic: [{ url: 'https://x.in', title: '' }] }] });
  assert.strictEqual(x.found, 1); assert.strictEqual(x.address_hidden, 1); assert.strictEqual(x.not_found.length, 0);
});
test('index check: the sample takes turns across site sections', () => {
  const pages = [...Array(10)].map((_, i) => ({ url: `https://x.in/blog/${i}`, depth: 1 })).concat([{ url: 'https://x.in/shop/a', depth: 2 }]);
  assert.ok(IC.pick(pages, 3).includes('https://x.in/shop/a'));
});
test('title rewrite: truncation and an added brand are not rewrites, a new headline is', () => {
  assert.ok(!IC.titleRewritten('Best cold pressed oils for daily cooking | Kshetra', 'Best cold pressed oils for daily ...'));
  assert.ok(IC.titleRewritten('Home page welcome store', 'Cold pressed groundnut oil online India'));
});
test('T50: not-found pages are a sampled finding, never a claim of not indexed', () => {
  const f = runAudits({ crawl: { pages: [pg2('https://x.in/'), pg2('https://x.in/a')], summary: {} }, indexCheck: { method: 'm', indexable: 2, proven_by_rankings: 0, checked: 2, found: 1, not_found: ['https://x.in/a'], unknown: 0, titles: {} } }).find(x => x.code === 'T50');
  assert.ok(f); assert.ok(/not found in Google/.test(f.title)); assert.strictEqual(f.severity, 'high');
});
test('M14: without Search Console the highest-demand ranked keyword stands in', () => {
  const f = runAudits({ crawl: { pages: [pg2('https://x.in/a')], summary: {} }, rankedPages: { 'x.in/a': { query: 'groundnut oil price', volume: 900, position: 8 } } }).find(x => x.code === 'M14');
  assert.ok(f); assert.ok(/most searches/.test(f.title));
});
test('schema: JSON-LD injected by script counts, and its template is unverified rather than missing', () => {
  const pages = [pg2('https://x.in/p/1'), pg2('https://x.in/p/2'), pg2('https://x.in/about')];
  const ld = [{ '@type': 'BreadcrumbList', itemListElement: [] }];
  const fs = runAudits({ crawl: { pages, summary: {} }, render: { pages: [{ url: 'https://x.in/p/1', title: 't', jsonld: ld }] } });
  const s1 = fs.find(x => x.code === 'S01'), s10 = fs.find(x => x.code === 'S10');
  assert.ok(s10, 'unverified pages are reported');
  assert.ok(!s1 || !s1.urls.includes('https://x.in/p/1'));
  assert.ok(!s1 || !s1.urls.includes('https://x.in/p/2'));
});
test('traffic accuracy: a range from known brands, later audits replace the seed', () => {
  const a = P.trafficAccuracy({}, 1000);
  assert.strictEqual(a.ratio_low, 0.2); assert.strictEqual(a.ratio_high, 1.27); assert.strictEqual(a.within_30pct, 2);
  assert.strictEqual(a.real_high, 5000); assert.strictEqual(a.real_low, 787);
  const b = P.trafficAccuracy({ k: { domain: 'komaki.in', ratio: 0.5 } }, 1000);
  assert.strictEqual(b.ratio_low, 0.5); assert.strictEqual(b.brands, 3);
});

test('cache: a reading that can change is reused within the day, never across it; closed facts keep their TTL', async () => {
  const db = require('../db'), { cached } = require('../lib/http');
  const yesterday = new Date(); yesterday.setHours(0, 0, 0, 0); yesterday.setTime(yesterday.getTime() - 3600e3);
  const age = () => db.db.prepare('UPDATE api_cache SET at = ?').run(yesterday.getTime());
  let n = 0; const fn = async () => ++n;
  assert.strictEqual(await cached('t-open', ['a'], 7 * 864e5, fn), 1);
  assert.strictEqual(await cached('t-open', ['a'], 7 * 864e5, fn), 1, 'same day: reused');
  age();
  assert.strictEqual(await cached('t-open', ['a'], 7 * 864e5, fn), 2, 'next day: fetched again');
  assert.strictEqual(await cached('t-closed', ['a'], 365 * 864e5, fn), 3);
  age();
  assert.strictEqual(await cached('t-closed', ['a'], 365 * 864e5, fn), 3, 'closed period: still reused');
});
