// Unit tests — pure logic, no browser, no network. `npm test` runs these first.
'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const inventory = require('../lib/inventory');
const guard = require('../lib/guard');
const keys = require('../lib/keys');
const { parseJSON } = require('../lib/llm');
const { verdict } = require('../lib/linkcheck');

test('robots.txt: RFC 9309 matching (the /*?* rule that once blocked a whole site)', () => {
  const r = inventory.parseRobots('User-agent: *\nDisallow: /*?*\nDisallow: /cart\nAllow: /wp-admin/admin-ajax.php\nDisallow: /wp-admin/\nDisallow: /*.pdf$\n\nUser-agent: bad\nDisallow: /\n');
  const v = u => inventory.robotsVerdict('https://x.com' + u, r.rules).blocked;
  assert.equal(v('/'), false);
  assert.equal(v('/shop'), false);
  assert.equal(v('/shop?color=red'), true);
  assert.equal(v('/cart'), true);
  assert.equal(v('/wp-admin/admin-ajax.php'), false);
  assert.equal(v('/wp-admin/options.php'), true);
  assert.equal(v('/a.pdf'), true);
  assert.equal(v('/a.pdf?x=1'), true, '/*?* blocks every URL with a query string');
  const r2 = inventory.parseRobots('User-agent: *\nDisallow: /*.pdf$\n');
  assert.equal(inventory.robotsVerdict('https://x.com/a.pdf?x=1', r2.rules).blocked, false, '$ anchors the end of the URL');
  assert.equal(inventory.robotsVerdict('https://x.com/a.pdf', r2.rules).blocked, true);
});

test('page templates group URLs by shape', () => {
  const t = inventory.templateOf;
  assert.equal(t('https://s.com/products/red-wool-shoe'), t('https://s.com/products/blue-hat-2024'));
  assert.equal(t('https://s.com/'), '/');
  assert.equal(t('https://s.com/blog/2024/05/my-long-post-title'), '/blog/{yyyy}/{n}/{slug}');
  assert.notEqual(t('https://s.com/about'), t('https://s.com/contact'));
  assert.equal(t('https://s.com/women/dress-123.html'), '/women/{page}.html');
});

test('platform detection', () => {
  assert.equal(inventory.detectPlatform('<link href="https://cdn.shopify.com/s/x.css">').name, 'Shopify');
  assert.equal(inventory.detectPlatform('<script src="/wp-content/themes/a.js"></script>').name, 'WordPress');
  assert.match(inventory.detectPlatform('<div class="woocommerce"><script src="/wp-content/x.js">').name, /WooCommerce/);
  assert.equal(inventory.detectPlatform('<script type="text/x-magento-init">{"*":{"Magento_Ui/js/core/app":{}}}</script>').name, 'Magento');
  assert.equal(inventory.detectPlatform('<img src="https://static.wixstatic.com/media/a.jpg">').name, 'Wix');
  assert.equal(inventory.detectPlatform('<html data-wf-page="1" data-wf-site="2">').name, 'Webflow');
  assert.equal(inventory.detectPlatform('<script id="__NEXT_DATA__">{}</script><p>' + 'word '.repeat(80) + '</p>').name, 'Next.js');
  assert.equal(inventory.gateOf('https://s.com/password', '<form>Enter store password</form>', 200), 'password-protected store (Shopify password page)');
});

test('size tiers', () => {
  const inv = n => ({ pages: [{ url: 'https://s.com/', status: 200 }], sitemap: { urls: [], total: n } });
  assert.equal(inventory.profile(inv(10)).tier, 'small');
  assert.equal(inventory.profile(inv(300)).tier, 'medium');
  assert.equal(inventory.profile(inv(5000)).tier, 'large');
  assert.equal(inventory.profile(inv(50000)).tier, 'very large');
});

test('private-address guard (SSRF)', async () => {
  for (const ip of ['10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.169.254', '127.0.0.1', '100.64.1.1', '::1', '::ffff:10.1.1.1']) assert.equal(guard.isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(guard.isPrivateIp(ip), false, ip);
  guard.setAllowPrivate(false);
  await assert.rejects(guard.assertPublic('http://169.254.169.254/latest/meta-data/'), /private or internal/);
  await assert.rejects(guard.assertPublic('http://localhost:8080/'), /private or internal/);
  await assert.rejects(guard.assertPublic('ftp://example.com/'), /http\(s\)/);
  guard.setAllowPrivate(true);
  await guard.assertPublic('http://localhost:8080/');
});

test('API key checks catch a key pasted into the wrong box', () => {
  assert.match(keys.formatError('openrouter_key', 'AIzaSyBADBADBADBADBADBADBADBADBADBADBAD0'), /PageSpeed/);
  assert.equal(keys.formatError('openrouter_key', 'sk-or-v1-' + 'a'.repeat(64)), null);
  assert.equal(keys.clean('openrouter_key', 'sk-or-v1-' + 'a'.repeat(64) + ' -'), 'sk-or-v1-' + 'a'.repeat(64));
  assert.match(keys.formatError('languagetool_user', '1a2b3c4d-1111-2222-3333-444455556666'), /email|does not look/);
});

test('model JSON is recovered from fences and truncation', () => {
  assert.deepEqual(parseJSON('```json\n{"a":1}\n```'), { a: 1 });
  const cut = parseJSON('Sure! {"findings":[{"id":1},{"id":2},{"id":3');
  assert.ok(cut && cut.findings && cut.findings.length >= 2);
});

test('link verdicts separate broken from blocked', () => {
  assert.equal(verdict({ status: 404, chain: [], url: 'https://s.com/x' }), 'broken');
  assert.equal(verdict({ status: 999, chain: [], url: 'https://linkedin.com/in/x' }), 'bot-blocked');
  assert.equal(verdict({ status: 429, chain: [], url: 'https://s.com/x' }), 'rate-limited');
  assert.equal(verdict({ status: 200, chain: [{}, {}], url: 'https://s.com/x' }), 'redirect-chain');
});

test('form-send attribution ignores pixels, beacons and CSP reports (Python harness)', () => {
  const { spawnSync } = require('child_process');
  const path = require('path');
  const py = require('../lib/probe').python();
  const code = `
import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'probe'))})
from site_probe import form_send
f = {'action': 'https://shop.com/contact'}
cases = [
  ({'via': 'form.submit()', 'url': 'https://shop.com/contact'}, True),
  ({'via': 'sendBeacon', 'url': 'https://shop.com/.well-known/shopify/monorail/unstable/produce_batch'}, False),
  ({'via': 'sendBeacon', 'url': 'https://tr.snapchat.com/p'}, False),
  ({'via': 'network (POST)', 'method': 'POST', 'url': 'https://webflow.report-uri.com/r/t/csp/reportOnly'}, False),
  ({'via': 'network (GET)', 'method': 'GET', 'url': 'https://tags.srv.stackadapt.com/js_tracking?url=x'}, False),
  ({'via': 'fetch', 'method': 'POST', 'url': 'https://api.hsforms.com/submissions/v3/integration/submit/1/2'}, True),
  ({'via': 'fetch', 'method': 'POST', 'url': 'https://shop.com/wp-admin/admin-ajax.php'}, True),
  ({'via': 'fetch', 'method': 'POST', 'url': 'https://random-third-party.io/collect'}, False),
  ({'via': 'network (GET)', 'method': 'GET', 'url': 'https://shop.com/subscribe?email=qa%40example.com'}, True),
]
print(json.dumps([form_send(b, f, 'qa@example.com', 'https://shop.com/') == want for b, want in cases]))`;
  const r = spawnSync(py, ['-c', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), Array(9).fill(true));
});

test('failed images: rate limits, test-blocked trackers and cancelled requests are not "broken" (Python harness)', () => {
  const { spawnSync } = require('child_process');
  const path = require('path');
  const py = require('../lib/probe').python();
  const code = `
import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'probe'))})
from site_probe import classify_images
net = [
  {'url': 'https://s.com/a.webp', 'status': 429},
  {'url': 'https://s.com/b.webp', 'status': 404},
  {'url': 'https://ad.doubleclick.net/px', 'failed': 'net::ERR_BLOCKED_BY_CLIENT', 'blocked': 'inspector'},
  {'url': 'https://s.com/c.webp', 'failed': 'net::ERR_ABORTED'},
  {'url': 'https://s.com/d.webp', 'status': 503}, {'url': 'https://s.com/d.webp', 'status': 200},
  {'url': 'https://s.com/e.webp', 'status': 200},
]
urls = ['https://s.com/a.webp', 'https://s.com/b.webp', 'https://ad.doubleclick.net/px', 'https://s.com/c.webp', 'https://s.com/d.webp', 'https://s.com/e.webp', 'https://gone.example/f.png']
print(json.dumps(classify_images(urls, net)))`;
  const r = spawnSync(py, ['-c', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [broken, throttled] = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(throttled, 2, 'a 429, and a 503 even when a later request got 200, are throttled — not broken');
  assert.deepEqual(broken, [['https://s.com/b.webp', 'HTTP 404'], ['https://s.com/e.webp', 'HTTP 200 but not a valid image'],
    ['https://gone.example/f.png', 'failed to load']]);
});
