// Integration: the real Selenium harness against the hostile fixture site —
// pop-ups, a consent banner, an alert, a tracking cookie before consent, a
// hover-only menu, dead / covered / dialog / anchor calls-to-action, a
// custom-styled checkbox, a form that says "thank you" but sends nothing, an
// unlabeled field, an iframe form and a web component. Every one of them must
// be found, and nothing may crash. Needs Chrome + Python/Selenium.
// WT_TEST_SLOW=1 adds the page-freeze recovery test (~1 minute).
'use strict';
const { serveFixture } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const probe = require('../lib/probe');

let site, dir;
test.before(async () => { site = await serveFixture(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-probe-')); });
test.after(async () => { if (site) await site.close(); });

test('deep pass + human journeys + forms on the hostile fixture', { timeout: 300000 }, async () => {
  const r = await probe.run({ url: site.url, label: 'brand', dir, out: path.join(dir, 'probe.json'), seeds: [site.url], pages: 2, mobilePages: 0,
    coveragePages: 0, shotPages: 1, forms: 'safe', formsLimit: 3, videos: 0, deadline: 400, workers: 1, fast: true });
  assert.deepEqual(r.errors, [], 'no harness errors');
  const home = r.pages.find(p => p.url === site.url);
  assert.ok(home && home.collect, 'home page collected');
  // Pop-ups: consent banner answered with Reject, newsletter closed, alert recorded.
  assert.ok(home.popups.some(e => e.type === 'consent' && /reject/.test(e.action || '')), 'consent banner rejected');
  assert.ok(home.popups.some(e => e.type === 'popup' && /closed/.test(e.action || '')), 'newsletter pop-up closed');
  assert.ok((home.events || []).some(e => e.type === 'alert'), 'alert() recorded');
  // Cookies: the tracker set before consent is seen, and survives Reject.
  assert.ok(home.cookiesBefore.trackers.includes('_ga'), 'tracking cookie before consent');
  // Human journeys.
  const h = r.human;
  assert.ok(h && h.keyboard && h.keyboard.reached > 5, 'keyboard Tab-through ran');
  assert.equal(h.keyboard.skipLink, false);
  assert.ok(h.keyboard.focusOnHidden.some(o => /Hidden menu link/.test(o.text)), 'focus on hidden off-canvas links found');
  const cta = Object.fromEntries(h.ctas.clicks.map(c => [c.cta, c.result]));
  assert.match(cta['Get started'], /navigated/);
  assert.match(cta['Watch demo'], /^DEAD/);
  assert.match(cta['Talk to us'], /dialog/);
  assert.match(cta['See pricing'], /scrolled/);
  assert.match(cta['Covered offer'], /COVER/);
  assert.match(cta['Buy now'], /not clicked/);
  assert.ok(h.navigation.hover.some(x => /Services/.test(x.item)), 'hover-only submenu found');
  assert.ok(h.navigation.clicks.every(c => c.result === 'navigated' && /returned/.test(c.back || '')), 'menu links + Back work');
  assert.equal(h.search.result, 'results page');
  assert.ok(h.frames.iframes.some(f => f.inputs >= 1 && f.unlabeled >= 1), 'iframe form inspected');
  assert.equal(h.frames.shadowHosts, 1, 'web component found');
  assert.ok(h.unlabeled.fields.some(f => f.field === 'phone' && /Phone/.test(f.visibleText)), 'relative locator found the visible label');
  // Forms: typed like a person; the custom checkbox ticked via its label; the
  // "thank you but nothing sent" defect caught; the DOM-clobbering search form survives.
  const contact = r.forms.find(f => f.role === 'contact/lead');
  assert.match(contact.scenarios.valid.verdict, /success message .* NOTHING was sent/);
  assert.ok(contact.scenarios.valid.run.fields.some(x => x.field === 'consent' && /label/.test(x.did)), 'custom checkbox via label');
  assert.equal(contact.scenarios.valid.run.mode, 'human');
  assert.match(r.forms.find(f => f.role === 'search').scenarios.valid.verdict, /PASS/);
});

test('site sweep follows rendered links and honours robots.txt', { timeout: 200000 }, async () => {
  const r = await probe.sweep({ url: site.url, urls: [site.url + 'about.html'], dir, out: path.join(dir, 'sweep.json'), workers: 1, deadline: 120, limit: 20, discover: true, fast: true,
    robots: [{ allow: false, path: '/private' }, { allow: false, path: '/*?*' }] });
  const urls = r.pages.map(p => p.url);
  assert.ok(urls.some(u => /secret-rendered/.test(u)), 'found a page only linked from a rendered page');
  assert.ok(!urls.some(u => /\?|\/private/.test(u)), 'robots-disallowed URLs not visited');
  assert.ok(r.pages.some(p => (p.brokenImages || []).length), 'broken image found');
});

test('a page that freezes Chrome is recovered and still measured', { timeout: 240000, skip: !process.env.WT_TEST_SLOW }, async () => {
  const r = await probe.run({ url: site.url + '#heavy', label: 'freeze', dir, out: path.join(dir, 'freeze.json'), seeds: [], pages: 1, mobilePages: 0,
    coveragePages: 0, shotPages: 0, forms: 'off', videos: 0, deadline: 200, workers: 1, fast: true, journeys: false });
  const p = r.pages[0];
  assert.ok(p.froze, 'freeze recorded');
  assert.ok(p.collect && (p.collect.text || []).length > 3, 'content collected with scripts off');
});
