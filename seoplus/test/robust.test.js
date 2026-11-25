// Nothing in a run may stall: the crawler on awkward platforms, probe processes that go quiet, and
// model calls that never answer. The crawler cases run against local mock sites (test/fixtures/mocksite.py).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const probe = require('../lib/probe');

// The mock sites are local: no person-like pacing needed to test the crawler's logic.
process.env.SP_CRAWL_DELAY = '0.05';
process.env.SP_READING_PAUSE = 'off';

const PY = process.env.SP_PYTHON || path.join(__dirname, '..', '.venv', 'bin', 'python');
const haveVenv = fs.existsSync(PY);
const BASE = 20000 + Math.floor(Math.random() * 20000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-robust-'));
let mock = null;

test.before(async () => {
  if (!haveVenv) return;
  mock = spawn(PY, ['-I', path.join(__dirname, 'fixtures', 'mocksite.py'), String(BASE)], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(res => mock.stdout.once('data', res));
});
test.after(() => { if (mock) mock.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); });

const crawl = (port, name, opts = {}) => probe.crawl(`${opts.scheme || 'http'}://127.0.0.1:${port}/`, path.join(tmp, name), { max: 0, mode: opts.mode || 'full', timeoutS: 120, ...opts });
const at = (c, p) => c.pages.find(r => new URL(r.url).pathname + new URL(r.url).search === p);

test('crawler: WordPress-like site — gzipped + padded sitemaps, XHTML, no Content-Type, meta refresh, traps', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE, 'wp');
  assert.strictEqual(c.summary.reason, 'finished');
  const maps = Object.fromEntries(c.summary.sitemaps.map(s => [s.url.split('/').pop(), s]));
  assert.strictEqual(maps['sitemap.xml.gz'].urls, 5);
  assert.ok(maps['wp-sitemap.xml'].index, 'an index behind an XSL line and a long comment is still read');
  assert.ok(at(c, '/orphan-page/'), 'a page only a sub-sitemap lists is crawled');
  assert.deepStrictEqual(at(c, '/xhtml/').heading_order, [1, 2]);
  assert.strictEqual(at(c, '/no-ctype/').title, 'No content type');
  assert.ok(at(c, '/refresh/').meta_refresh && at(c, '/refreshed-target/'), 'the meta-refresh target is crawled');
  assert.ok(!c.pages.some(r => /utm_/.test(r.url)), 'tracking-parameter URLs are not fetched');
  assert.ok(!at(c, '/a/b/a/b/a/'), 'a path loop is not fetched');
  assert.ok(c.pages.filter(r => /color=/.test(r.url)).length <= 25, 'faceted variants are capped');
  assert.ok(Object.keys(c.summary.trap_skips).length >= 3);
});

test('crawler: a home page that moves to another host is followed there', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE + 1, 'move');
  assert.strictEqual(c.summary.moved_to, 'localhost');
  assert.ok(c.pages.filter(p => p.status === 200).length >= 3);
});

test('crawler: a firewall answering 403 everywhere ends the crawl early and says why', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE + 2, 'wall');
  assert.match(c.summary.reason, /403/);
  assert.ok(c.pages.length < 60);
});

test('crawler: seeds from Chrome reach the pages of a JavaScript-only site', { skip: !haveVenv }, async () => {
  const bare = await crawl(BASE + 3, 'spa');
  assert.strictEqual(bare.summary.html_pages, 1);
  const seeded = await crawl(BASE + 3, 'spa2', { seeds: [`http://127.0.0.1:${BASE + 3}/app/dashboard`, `http://127.0.0.1:${BASE + 3}/app/pricing`, 'https://elsewhere.example/x'] });
  assert.strictEqual(seeded.summary.html_pages, 3);
});

test('crawler: an unreachable https home falls back to http; guessed variants are not recorded as broken pages', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE, 'tls', { scheme: 'https', mode: 'light' });
  assert.ok(c.summary.html_pages > 5);
  assert.ok(!c.pages.some(p => p.url.includes('www.127.0.0.1')));
  assert.ok(c.summary.home_attempts.length >= 1);
});

test('crawler: Stop ends it within seconds and the summary is still written', { skip: !haveVenv }, async () => {
  const cancel = { cancelled: false };
  setTimeout(() => { cancel.cancelled = true; }, 6000);
  const t = Date.now();
  const c = await crawl(BASE + 4, 'stop', { cancel, mode: 'light' });
  assert.ok(Date.now() - t < 30000);
  assert.strictEqual(c.ended, 'stopped');
  assert.strictEqual(c.summary.reason, 'shutdown');
  assert.ok(c.summary.html_pages >= 1);
});

test('probe: a process with no output is ended by the idle guard', { skip: !haveVenv }, async () => {
  const script = path.join(__dirname, '..', 'probe', '_idle_test.py');
  fs.writeFileSync(script, 'import time\nprint("start", flush=True)\ntime.sleep(600)\n');
  try {
    const t = Date.now();
    const r = await probe.run('_idle_test.py', [], { idleMs: 3000, timeoutMs: 60000 });
    assert.ok(Date.now() - t < 15000);
    assert.match(r.ended, /no output/);
  } finally { fs.rmSync(script, { force: true }); }
});

test('model calls: one that never answers hands over to another vendor at its deadline', async () => {
  const http = require('../lib/http'), keys = require('../lib/keys'), models = require('../lib/models');
  const [req, get, has] = [http.request, keys.get, keys.has];
  const calls = [];
  http.request = (url, o) => { calls.push(o.body.model); return calls.length === 1 ? new Promise(() => {}) : Promise.resolve({ status: 200, json: { choices: [{ message: { content: '{"ok":true}' } }], usage: {} } }); };
  keys.get = () => 'test'; keys.has = () => true;
  try {
    const first = models.ranked('structured')[0].model;
    const t = Date.now();
    const r = await require('../lib/llm').runAgent('keywords', { provider: 'openrouter', id: first.id }, 'sys', `robust ${Date.now()}`, { budgetMs: 800, fresh: true });
    assert.ok(Date.now() - t < 5000);
    assert.notStrictEqual(r.model, first.id);
    assert.match(r.failover, /no answer within/);
  } finally { Object.assign(http, { request: req }); Object.assign(keys, { get, has }); }
});

test('crawler: self-canonical copies of sitemap pages are sampled, then counted, not fetched', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE + 5, 'shop');
  const real = c.pages.filter(p => p.status === 200 && /^\/products\//.test(new URL(p.url).pathname));
  const copies = c.pages.filter(p => /\/collections\/c\d+\/products\//.test(p.url));
  assert.strictEqual(real.length, 40, 'every product in the sitemap is crawled');
  // Copies already queued before the pattern is learnt still go out; the rest of the 400 do not.
  assert.ok(copies.length <= 60, `copies fetched: ${copies.length}`);
  const skipped = Object.values(c.summary.shadow_copies).reduce((n, f) => n + f.skipped, 0);
  assert.ok(skipped >= 300, `copies counted: ${skipped}`);
});

test('crawler: a family mixing 301 copies and canonicalised copies is learnt, not fetched in full', { skip: !haveVenv }, async () => {
  const c = await crawl(BASE + 6, 'mixed');
  const real = c.pages.filter(p => p.status === 200 && /^\/products\//.test(new URL(p.url).pathname));
  const copies = c.pages.filter(p => /\/collections\/c\d+\/products\//.test(p.url) && !p.inferred);
  assert.strictEqual(real.length, 40);
  assert.ok(copies.length <= 80, `copies fetched: ${copies.length} of 400`);
  assert.ok(c.summary.inferred_duplicates >= 300);
  assert.ok(!c.pages.some(p => p.inferred && p.status === 301 && /p\d*[02468]$/.test(p.url)), 'a mixed family writes no guessed 301s');
});

test('crawler: announces the installed Chrome, not a fixed old version', { skip: !haveVenv }, () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'probe', 'crawl.py'), 'utf8');
  assert.ok(!/Chrome\/1\d\d\.0\.0\.0/.test(src), 'no hard-coded Chrome version');
  for (const f of ['places.py', 'serp.py', 'render.py', 'rankcheck.py', 'intel.py']) assert.ok(!/Chrome\/141/.test(fs.readFileSync(path.join(__dirname, '..', 'probe', f), 'utf8')), f);
});
