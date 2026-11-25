// The harness, against a fixture whose design values are known exactly.
//
// This is the test that matters most: every number the six agents reason about
// comes through probe/collect.js, and a silent regression there would produce a
// confident, wrong design study.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.AP_DATA_DIR = process.env.AP_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ap-harness-'));
process.env.AP_ALLOW_PRIVATE = '1';          // the fixture is served on loopback
const probe = require('../lib/probe');
const E = require('../lib/evidence');
const D = require('../lib/design');

const FIXTURE = path.join(__dirname, 'fixture');
let server, url, dir, result;

test.before(async () => {
  server = http.createServer((req, res) => {
    const f = path.join(FIXTURE, req.url === '/' ? 'index.html' : req.url.replace(/^\//, ''));
    fs.readFile(f, (e, b) => e ? (res.writeHead(404), res.end()) : (res.writeHead(200, { 'Content-Type': 'text/html' }), res.end(b)));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-run-'));
  result = await probe.measure({ url, label: 'fx', dir, out: path.join(dir, 'fx.json'), pages: 1, mobilePages: 1, mode: 'full', scrollSteps: 10, sectionShots: 2, deadline: 300 });
});
test.after(() => { try { server.close(); } catch { /* closed */ } });

test('the page is measured at both viewports', () => {
  assert.strictEqual(result.pages.length, 1);
  assert.ok(!result.pages[0].error, result.pages[0].error);
  assert.strictEqual(result.mobile.length, 1);
});

test('typography is measured to the value the stylesheet states', () => {
  const t = result.pages[0].collect.type;
  const sizes = t.sizes.map(s => s.px);
  assert.ok(sizes.includes(64), `h1 is 64px; measured ${sizes.join(',')}`);
  assert.ok(sizes.includes(32), 'h2 is 32px');
  assert.ok(sizes.includes(16), 'body is 16px');
  assert.ok(t.families.some(f => /Georgia/i.test(f.v)), 'the family is Georgia');
  const h1 = t.combos.find(c => c.px === 64);
  assert.strictEqual(String(h1.wt), '700');
  assert.ok(Math.abs(h1.lh - 1.05) < 0.02, `h1 leading is 1.05, measured ${h1.lh}`);
});

test('rhythm is measured: measure, leading and the spacing grid', () => {
  const r = result.pages[0].collect.rhythm;
  assert.ok(r.measure.median >= 45 && r.measure.median <= 90, `measure ${r.measure.median} should be in the readable band`);
  const grid = D.gridFit(r.padding);
  assert.strictEqual(grid.base, 8, `the fixture is on an 8px grid; read as ${grid.base}`);
  // The two scroll-revealed paragraphs start at opacity 0. They are only
  // measured because the harness scrolls the page BEFORE it collects.
  assert.ok(r.content.paragraphs >= 4, `all four paragraphs must be measured, including the scroll-revealed ones; got ${r.content.paragraphs}`);
});

test('sections are found with their real grounds, and the ground change is seen', () => {
  const s = result.pages[0].collect.sections.sections;
  assert.ok(s.length >= 4, `four sections; found ${s.length}`);
  const grounds = s.map(x => x.ground);
  assert.ok(grounds.includes('#b50839'), `the red section's ground; got ${grounds.join(',')}`);
  assert.ok(grounds.includes('#f4eef0'));
});

test('every control is inventoried and classified', () => {
  const c = result.pages[0].collect.controls;
  const buttons = c.filter(x => x.kind === 'button');
  assert.ok(buttons.length >= 5, `six controls are painted as buttons; found ${buttons.length}`);
  const primary = buttons.find(b => b.name === 'Primary action');
  assert.ok(primary, 'the primary CTA is found by its accessible name');
  assert.strictEqual(primary.bg, '#b50839');
  assert.strictEqual(primary.radius, 10);
  assert.ok(primary.contrast > 6, `white on #b50839 is ~6.9:1, measured ${primary.contrast}`);
  // The aria-label is the accessible name when the visible text is a symbol.
  assert.ok(buttons.some(b => b.name === 'Labelled icon button'));
  // The deliberately tiny control is caught by the target audit.
  const t = D.targets(c);
  assert.ok(t.under24 >= 1, 'the 11px button fails the WCAG 2.2 minimum');
});

test('hover and focus are measured by really hovering and really focusing', () => {
  const st = result.pages[0].states;
  assert.ok(st.captured > 0, 'states were captured');
  const withHover = st.states.filter(s => s.hover && s.hover.bg);
  assert.ok(withHover.length >= 1, 'the fixture changes background on hover');
  assert.ok(withHover.some(s => s.hover.transform), 'and lifts by 2px');
  // :focus-visible only matches in keyboard modality — this is the regression
  // that made every focus ring measure as "no change".
  const withFocus = st.states.filter(s => s.focus && s.focus.outline);
  assert.ok(withFocus.length >= 1, 'the fixture has a focus-visible outline and it must be seen');
  // The pointer is moved OFF the control before focusing. When it stayed on,
  // the hover's background and lift were read as part of the focus state, and
  // a hover shadow counted as a focus ring.
  for (const s of withFocus) {
    assert.ok(!s.focus.bg && !s.focus.transform, `control ${s.i}: the hover leaked into the focus reading (${JSON.stringify(s.focus)})`);
  }
});

test('sections carry the timeline id they belong to, and crops are of the section named', () => {
  const secs = result.pages[0].collect.sections.sections;
  assert.ok(secs.length >= 4);
  for (const s of secs) assert.ok('timelineId' in s, 'a collected section does not record its timeline id');
  assert.ok(secs.every(s => s.timelineId != null), 'a top-level section has no timeline id');
  const crops = (result.pages[0].shots || {}).sections || [];
  assert.ok(crops.length >= 1, 'no section crops were taken');
  for (const c of crops) {
    const s = secs.find(x => x.i === c.section);
    assert.ok(s && s.heading === c.heading, `crop ${c.file} is labelled with a different section's heading`);
  }
});

test('the scroll timeline sees which sections animate and which do not', () => {
  const tl = result.pages[0].timeline;
  assert.ok(tl.total >= 4);
  assert.ok(tl.animated >= 1, 'two sections reveal on scroll');
  const stillOnes = tl.sections.filter(s => s.static);
  assert.ok(stillOnes.length >= 1, 'the fourth section has no transition and must be reported as such');
});

test('reduced motion is measured, not assumed', () => {
  const rm = result.pages[0].reducedMotion;
  assert.ok(rm, 'the reduced-motion pass ran');
  assert.strictEqual(rm.animatedSections, 0, 'the fixture honours prefers-reduced-motion, so nothing should move');
});

test('the aesthetic layer is read, including the token block', () => {
  const a = result.pages[0].collect.aesthetics;
  assert.ok(a.customProps.some(p => p.name === '--brand'), 'the declared custom properties are read');
  assert.ok(a.colours.some(c => c.hex === '#b50839'));
  assert.ok(a.reducedMotionRules >= 1, 'the prefers-reduced-motion block is counted');
  assert.ok(a.radii.some(r => r.px === 10));
});

test('the evidence layer turns all of it into citable facts and a score', () => {
  const site = { client: { brand: 'Fixture', category: 'test', url, competitors: [], font_family: 'Georgia' },
    options: {}, brand: result, competitors: [], guideline: {}, refs: { corpus: [], measured: [], discovery: {} } };
  for (const key of ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics']) {
    const ev = E[key](site, dir);
    assert.ok(ev.facts.list.length >= 5, `${key} must produce evidence`);
    assert.ok(ev.facts.list.every(f => f.id.startsWith('E')));
    assert.ok(typeof ev.score === 'number' && ev.score >= 0 && ev.score <= 100, `${key} must compute a score, got ${ev.score}`);
    assert.ok(ev.scoreNote.length > 20, `${key} must state its formula`);
  }
  // The declared font family is present, so the type agent must say so.
  const t = E.type(site, dir);
  assert.ok(t.facts.list.some(f => /Georgia/i.test(f.text)));
});

/* The website build repairs what its own check finds — proved on a page
   with known faults, in the same Chrome the real build uses. */
test('the build repairs what the check finds, and the second check confirms it', async () => {
  const builder = require('../lib/builder');
  const src = path.join(__dirname, 'fixture', 'broken');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-repair-'));
  fs.cpSync(src, dir, { recursive: true });
  const page = path.join(dir, 'home.html');
  const values = [{ path: 'button.height', value: '52px', selector: '.btn', property: 'min-block-size', probe: 'button.btn', at: 'all' }];
  const { qa, repairs } = await builder.checkAndRepair(dir, [page], {
    audit: () => builder.runAudit(dir, [page], { deadline: 240, values }), brand: 'Fixture' });
  assert.ok(qa.before.errors >= 5, `the fixture should start broken (it had ${qa.before.errors} errors)`);
  assert.strictEqual(qa.before.diverged, 1);
  assert.strictEqual(qa.errors, 0, `errors remain: ${JSON.stringify(qa.issues.filter(i => i.level === 'error'))}`);
  assert.ok(qa.fidelity && qa.fidelity.faithful, 'the off-spec button was not brought back to the specification');
  for (const rule of ['contrast', 'horizontal-overflow', 'img-alt', 'link-name', 'form-label', 'duplicate-id', 'specification']) {
    assert.ok(repairs.byRule[rule], `no ${rule} repair was made`);
  }
  const html = fs.readFileSync(page, 'utf8');
  assert.match(html, /<img[^>]* alt="/);
  assert.match(html, /aria-label="About"/);
  assert.match(html, /aria-level="2"/);
  const css = fs.readFileSync(path.join(dir, 'css', 'fixes.css'), 'utf8');
  assert.match(css, /\.btn \{\s*min-block-size: 52px;/);
});
