// Regression tests for the wiring audit of 2026-10-06. Each one pins a place
// where two modules disagreed about a name, a number or an order, and the
// result was silently wrong rather than an error.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.AP_DATA_DIR = process.env.AP_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ap-test-'));

const compose = require('../lib/compose');
const buildspec = require('../lib/buildspec');
const cssgen = require('../lib/cssgen');
const sitegen = require('../lib/sitegen');
const figmadoc = require('../lib/figmadoc');
const builder = require('../lib/builder');
const jobs = require('../lib/jobs');
const figmalink = require('../lib/figmalink');
const E = require('../lib/evidence');
const { refs: refsDb, db } = require('../db');

// A document as compose() really produces it, from options as the agents
// really write them (the *_px names, the specimens).
function composedDoc() {
  const S = compose.systems;
  const option = spec => ({ data: { spec } });
  const aspects = {
    type: S.type(option({ families: [{ role: 'display', family: 'Fraunces', weights: [600] }, { role: 'body', family: 'Inter', weights: [400] }],
      scale: { steps: [{ token: 'display-1', px_desktop: 76, px_mobile: 42, weight: 600 }, { token: 'body', px_desktop: 17, weight: 400 }] } })),
    rhythm: S.rhythm(option({ leading: [{ role: 'display', line_height: 1.04 }, { role: 'body', line_height: 1.6 }], spacing_scale: { base_px: 8 } })),
    cta: S.cta(option({ anatomy: { height_px: 52, padding: '0 26px', radius_px: 8, font: '16px/600', min_tap_px: 48 },
      hierarchy: [{ level: 'primary', appearance: 'fill' }],
      specimen: { label: 'Start a project', shape: 'pill', fill: '#c2410c', ink: '#ffffff' } })),
    buttons: S.buttons(option({ variants: [{ variant: 'primary', appearance: '' }, { variant: 'secondary', appearance: '' }],
      sizes: [{ size: 'sm', height_px: 36, padding_x_px: 14, font_px: 14 }, { size: 'md', height_px: 48, padding_x_px: 24, font_px: 16 }],
      specimens: [{ variant: 'secondary', shape: 'square', fill: 'none', ink: '#14110f', stroke: '1.5px #14110f' }] })),
    transitions: S.transitions(option({ transitions: [{ between: 'a', technique: 'reveal', duration_ms: 600, easing: 'ease', distance_px: 28 }] })),
    aesthetics: S.aesthetics(option({ colour: { roles: [{ token: 'surface', value: '#ffffff' }, { token: 'ink', value: '#14110f' },
      { token: 'accent', value: '#c2410c' }, { token: 'accent-ink', value: '#ffffff' }] } }))
  };
  return {
    runId: 1, generatedAt: '2026-10-06T00:00:00.000Z',
    brand: { name: 'Test Brand', url: 'https://example.com/', category: 'agency' },
    system: { vars: { '--ap-accent': '#c2410c', '--ap-ink': '#14110f', '--ap-surface': '#ffffff' }, varSource: {}, tokens: [], css: '', aspects },
    chosen: [{ aspect: 'type', ref: 'O1', name: 'Editorial' }],
    nav: { primary: [{ label: 'Home', page: 'home' }], secondary: [], footer: [], cta: { label: 'Start', page: 'home' } },
    flows: [], content: { brand: 'Test Brand', h1: 'Headline', cta: ['Start'], sections: [] },
    pages: [{ key: 'home', name: 'Home', url: '/', status: 'existing', content: { title: 'Home', h1: 'Headline' },
      sections: [{ key: 'work', name: 'Work', purpose: 'Show the work', copy: '', order: 1, pattern: 'gallery', components: [], linksTo: [], alternatives: [] }] }],
    images: { images: {} }, counts: { pages: 1, sections: 1 }, ready: {}, fallbacks: []
  };
}

test('compose carries every chosen button size and specimen to the specification', () => {
  const doc = composedDoc();
  const b = doc.system.aspects.buttons;
  assert.strictEqual(b.sizes[0].height_px, 36, 'the agent\'s height_px was dropped by compose');
  assert.strictEqual(b.sizes[0].height, 36, 'the renderers\' short name was dropped');
  assert.strictEqual(b.specimens.length, 1, 'button specimens never reached the spec');
  assert.strictEqual(doc.system.aspects.cta.specimen.shape, 'pill', 'the CTA specimen never reached the spec');

  const spec = buildspec.build(doc);
  const sm = spec.components.button.sizes.find(s => s.size === 'sm');
  assert.deepStrictEqual([sm.height, sm.padX, sm.font], [36, 14, 14]);
  const css = cssgen.buttonCSSFromSpec(spec, cssgen.rolesOf(doc.system.aspects));
  assert.match(css, /\.btn--sm \{[^}]*min-block-size: max\(36px/, 'no rule was emitted for the chosen small size');
  // The CTA said 52px, the button option's md size says 48px: that is a
  // conflict between two chosen options and must be reported.
  assert.ok(spec.conflicts.some(c => /height/.test(c.property)), 'the height conflict was not detected');
  // The secondary variant is drawn from its specimen, not guessed.
  const secondary = spec.components.button.variants.find(v => v.key === 'secondary');
  assert.strictEqual(secondary.stroke, '1.5px #14110f');
  assert.strictEqual(secondary.radius, '0px');
});

test('the type ramp is checkable: probed, per width, with the leading in the CSS', () => {
  const doc = composedDoc();
  doc.spec = buildspec.build(doc);
  const ramp = doc.spec.values.filter(v => v.path.startsWith('type.ramp.display-1'));
  assert.ok(ramp.length >= 3);
  for (const v of ramp) assert.strictEqual(v.probe, 'div.t-display-1', `${v.path} has nothing to measure`);
  assert.strictEqual(ramp.find(v => v.path === 'type.ramp.display-1').at, 'wide');
  assert.strictEqual(ramp.find(v => v.path === 'type.ramp.display-1.phone').at, 'phone');
  // The leading came from the rhythm option; the stylesheet must carry it, or
  // the fidelity check reads back a value nobody chose.
  const tokensCss = sitegen.files(doc).find(f => f.name === 'css/tokens.css').data;
  assert.match(tokensCss, /\.t-display-1 \{[^}]*line-height: 1\.04/);
  const fidelity = fs.readFileSync(path.join(__dirname, '..', 'probe', 'fidelity.js'), 'utf8');
  assert.match(fidelity, /v\.at === 'wide'/, 'fidelity.js does not understand the "wide" breakpoint the spec uses');
});

test('each gallery slot has its own photograph, on the website and in Figma', () => {
  const doc = composedDoc();
  doc.images.images = {
    'home/work-0': { file: 'img/home-work-0.jpg', licence: 'cc0', title: 'A' },
    'home/work-1': { file: 'img/home-work-1.jpg', licence: 'cc0', title: 'B' }
  };
  const html = sitegen.files(doc).find(f => f.name === 'home.html').data;
  assert.match(html, /img\/home-work-0\.jpg/);
  assert.match(html, /img\/home-work-1\.jpg/);
  const payload = figmadoc.build(doc);
  assert.ok(payload.assets.includes('img/home-work-0.jpg') && payload.assets.includes('img/home-work-1.jpg'),
    'the Figma gallery did not pick up the per-slot photographs');
  const images = fs.readFileSync(path.join(__dirname, '..', 'lib', 'images.js'), 'utf8');
  assert.match(images, /path\.join\(imgDir, `\$\{stem\}\.jpg`\)/, 'gallery slots are downloaded to one shared filename again');
});

test('an audit that ran out of time or failed is never reported as clean', () => {
  const ok = builder.summariseAudit({ results: [{ page: 'home.html', width: 390, issues: [], counts: { error: 0, warn: 0 } }] });
  assert.strictEqual(ok.clean, true);
  const short = builder.summariseAudit({ results: [], incomplete: 4 });
  assert.strictEqual(short.clean, false);
  assert.match(short.error, /ran out of time/);
  const broken = builder.summariseAudit({ results: [], error: 'the audit did not complete' });
  assert.strictEqual(broken.clean, false);
  const qa = fs.readFileSync(path.join(__dirname, '..', 'probe', 'qa.py'), 'utf8');
  assert.doesNotMatch(qa, /raise SystemExit/, 'qa.py exits without writing its report again');
});

test('a stream opened on a finished job is told it has ended', async () => {
  const id = 'wiring-' + Date.now();
  await jobs.start(id, fs.mkdtempSync(path.join(os.tmpdir(), 'ap-job-')), async () => {}).promise;
  const writes = [];
  let ended = false;
  const res = { writeHead() {}, write: s => writes.push(s), end: () => { ended = true; }, on() {} };
  jobs.subscribe(id, res);
  assert.ok(writes.some(w => /"type":"snapshot"/.test(w)));
  assert.ok(writes.some(w => /"type":"end"/.test(w)), 'a finished job never sent end — the browser waits for ever');
  assert.ok(ended);
});

test('a cancelled Figma push stays cancelled when the plugin reports back', () => {
  figmalink.init({ settings: { getSetting: () => '', setSetting: () => {} }, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ap-fl-')), log: () => {} });
  const push = figmalink.create({ run: 1, brand: 'B', pages: null, replace: true });
  figmalink.cancel(push.id);
  figmalink.done(push.id, { ok: false, text: 'stopped' });
  assert.strictEqual(figmalink.get(push.id).status, 'cancelled');
});

const page = (extra = {}) => ({ url: 'https://b.test/', collect: { type: { combos: [], families: [], sizes: [], faces: [], files: [], fluid: [], variableAxes: [], loaded: [] },
  rhythm: { blocks: [], pairs: [], padding: [], gaps: [], paragraphGaps: [], content: {}, measure: {} },
  sections: { sections: [], sticky: [], libs: [], capability: {} }, controls: [], variants: [], aesthetics: {}, stack: {}, doc: {} }, ...extra });
const siteWith = (p, client = {}) => ({ client: { brand: 'B', category: 'c', url: 'https://b.test', competitors: [], font_family: '', ...client },
  options: {}, brand: { pages: [p], mobile: [] }, competitors: [], guideline: {}, refs: { corpus: [], measured: [], discovery: {} } });
const textOf = ev => ev.facts.list.map(f => f.text).join('\n');

test('the transitions evidence joins the scroll timeline on its own section ids', () => {
  // The timeline saw ONE wrapper (id 0); the collector unwrapped it into two
  // sections. Joining on the collector's index labelled timeline section 1
  // with the wrong heading.
  const p = page({ timeline: { animated: 1, total: 2, sections: [
    { section: 0, static: false, animates: ['opacity'], childAnimates: [] },
    { section: 1, static: true, animates: [], childAnimates: [] }] } });
  p.collect.sections.sections = [
    { i: 0, heading: 'Inside the wrapper A', timelineId: 0, timelineSelf: false, h: 600, ground: '#fff' },
    { i: 1, heading: 'Inside the wrapper B', timelineId: 0, timelineSelf: false, h: 600, ground: '#fff' },
    { i: 2, heading: 'The footer band', timelineId: 1, timelineSelf: true, h: 300, ground: '#000' }];
  const t = textOf(E.transitions(siteWith(p), '/tmp'));
  assert.match(t, /Section 1 "The footer band"/);
  assert.match(t, /Section 0 \(a wrapper around 2 measured sections/);
  assert.doesNotMatch(t, /ground undefined/);
});

test('the Site Architect sees control names and media as the collector records them', () => {
  const p = page();
  p.collect.sections.sections = [{ i: 0, heading: 'Hero', h: 700, ground: '#fff', media: { img: 2, video: 0, canvas: 0, svg: 1 } }];
  p.collect.controls = [{ kind: 'nav', name: 'Our work', sectionName: '' }, { kind: 'button', name: 'Get in touch', sectionName: 'Hero' }];
  const t = textOf(E.architect(siteWith(p), '/tmp'));
  assert.match(t, /Hero \[700px tall, ground #fff, has media\]/);
  assert.match(t, /"Get in touch" \(button in "Hero"\)/);
  assert.match(t, /Navigation as measured: "Our work"/);
});

test('the declared family is judged the same way in the fact and in the score', () => {
  const p = page();
  // A system face: painting text, never in the browser's "loaded" list.
  p.collect.type.combos = [{ fam: 'Georgia', px: 17, wt: '400', lh: 1.5, lhPx: 25.5, count: 40 }];
  const ev = E.type(siteWith(p, { font_family: 'Georgia' }), '/tmp');
  assert.match(textOf(ev), /IS present/);
  const part = ev.scoreParts.find(x => x.name === 'guideline compliance');
  assert.strictEqual(part.pct, 100, 'the fact says present and the score said absent');
});

test('rediscovering a reference keeps the category corpus fresh', () => {
  const r = { category: 'wiring test', url: 'https://ref.example/', host: 'ref.example', class: 'award', score: 1 };
  refsDb.upsert(r);
  db.prepare("UPDATE refs SET created_at = datetime('now', '-40 days') WHERE url = ?").run(r.url);
  refsDb.upsert(r);
  const row = refsDb.forCategory('wiring test', 5)[0];
  const age = (Date.now() - Date.parse(row.created_at.replace(' ', 'T') + 'Z')) / 86400e3;
  assert.ok(age < 1, `a rediscovered site still looks ${Math.round(age)} days old`);
});

test('the sibling apps\' databases are never opened in place', () => {
  const config = fs.readFileSync(path.join(__dirname, '..', 'lib', 'config.js'), 'utf8');
  assert.doesNotMatch(config, /readOnly: true/, 'a live sibling database is opened directly again');
  assert.match(config, /copyFileSync\(dbFile, copy\)/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.doesNotMatch(server, /config\.siblingKeys\(\)/, '/api/state scans the sibling apps on every page load again');
});

test('render direction written for another design is not carried into a new plan', () => {
  const a = composedDoc(), b = composedDoc();
  b.chosen = [{ aspect: 'type', ref: 'O3', name: 'Other' }];
  assert.notStrictEqual(compose.designFingerprint(a), compose.designFingerprint(b));
  b.pages.push({ key: 'about', name: 'About', sections: [] });
  b.chosen = a.chosen;
  assert.strictEqual(compose.designFingerprint(a), compose.designFingerprint(b), 'ticking a page changed the design stamp');
});

test('a variant never overrides the anatomy with a size from the size scale', () => {
  const doc = composedDoc();
  const spec = buildspec.build(doc);
  const css = cssgen.buttonCSSFromSpec(spec, cssgen.rolesOf(doc.system.aspects));
  // .btn is 52px (the CTA anatomy); the 48px md size belongs to .btn--md only.
  const base = css.split(/\n\n/).find(b => /^\.btn \{/.test(b.trim()) && /background/.test(b)) || '';
  assert.doesNotMatch(base, /min-block-size: 48px/, 'the primary variant copied the md size over the anatomy');
});

test('phone type sizes are written after the bindings that would override them', () => {
  const css = cssgen.bindRamp({ type: { steps: [{ token: 'display', px: 76, pxMobile: 40, weight: 700 }] } });
  const bind = css.indexOf('h1, .t-display {'), phone = css.indexOf('@media (max-width: 760px)');
  assert.ok(bind >= 0 && phone > bind, 'the phone size comes before the binding and loses to it');
  assert.match(css.slice(phone), /h1, \.t-display \{ font-size: 40px; \}/);
});

test('an illegible accent label colour is corrected and reported, not shipped', () => {
  const S = compose.systems;
  const aesthetics = S.aesthetics({ data: { spec: { colour: { roles: [
    { token: 'surface', value: '#eef0ec' }, { token: 'ink', value: '#221a0e' },
    { token: 'accent', value: '#a39d61' }, { token: 'accent-ink', value: '#3f5a46' }] } } } });
  const doc = composedDoc();
  doc.system.aspects.aesthetics = aesthetics;
  doc.system.vars = { '--ap-accent': '#a39d61', '--ap-accent-ink': '#3f5a46', '--ap-ink': '#221a0e', '--ap-surface': '#eef0ec' };
  // compose() does this after merging; call the same step on the fixture.
  const system = { vars: doc.system.vars, varSource: {}, aspects: doc.system.aspects };
  const fixes = compose._readableAccentInk(system);
  assert.strictEqual(fixes.length, 1);
  assert.ok(require('../lib/design').contrast(system.vars['--ap-accent-ink'], '#a39d61') >= 4.5);
  doc.system.corrections = fixes;
  const spec = buildspec.build(doc);
  assert.ok(spec.resolutions.some(r => r.path === 'colour.accent-ink' && /4\.5:1/.test(r.reason)),
    'the correction is not reported as a resolution');
});

test('a colour role named twice keeps both, and the first keeps the name', () => {
  const a = compose.systems.aesthetics({ data: { spec: { colour: { roles: [
    { token: 'surface', value: '#f7f0e2' }, { token: 'surface', value: '#eef0ec' }] } } } });
  assert.deepStrictEqual(a.roles.map(r => `${r.token}=${r.value}`), ['surface=#f7f0e2', 'surface-2=#eef0ec']);
});

test('the fidelity percentage is a share, never above 100', () => {
  const r = builder.summariseAudit({ results: [
    { page: 'a.html', width: 390, issues: [], fidelity: { checked: 43, matched: 30, unchecked: 9, absent: 0, divergences: [] } },
    { page: 'a.html', width: 1440, issues: [], fidelity: { checked: 40, matched: 36, unchecked: 2, absent: 0, divergences: [] } }] });
  assert.ok(r.fidelity.percent <= 100, `percent was ${r.fidelity.percent}`);
});

test('the phone header can shrink, and placeholder notes are not drawn in a light accent', () => {
  const doc = composedDoc();
  doc.system.vars['--ap-accent'] = '#fecb02';   // a yellow accent: fine as a mark, unreadable as text
  const files = sitegen.files(doc);
  const css = files.filter(f => /\.css$/.test(f.name)).map(f => f.data).join('\n');
  assert.match(css, /\.site-nav \{[^}]*min-width: 0;[^}]*flex: 1 1 auto/);
  assert.match(css, /--ap-accent-text: var\(--ap-ink/);
  assert.match(css, /\.newcopy \{[^}]*color: var\(--ap-accent-text/);
});

/* ===========================================================================
   The website build repairs what its own check finds.
   =========================================================================== */
const repair = require('../lib/repair');

test('a remedy is scoped to the widths the problem was found at', () => {
  assert.deepStrictEqual(repair.mediaFor(new Set([390, 768, 1440])), ['']);
  assert.deepStrictEqual(repair.mediaFor(new Set([390])), ['(max-width: 759px)']);
  assert.deepStrictEqual(repair.mediaFor(new Set([768, 1440])), ['(min-width: 760px)']);
  assert.deepStrictEqual(repair.mediaFor(new Set([390, 1440])), ['(max-width: 759px)', '(min-width: 1080px)']);
});

test('audit remedies and specification divergences become one repairs stylesheet and markup edits', () => {
  const S = repair.state();
  const audit = { results: [
    { page: 'home.html', width: 390, issues: [
      { level: 'error', rule: 'horizontal-overflow', detail: '75px wider', where: 'nav', fixes: [{ sel: 'body.page-home > header:nth-of-type(1)', css: { 'max-width': '100%', 'flex-wrap': null } }] },
      { level: 'error', rule: 'img-alt', detail: 'no alt', where: 'img/a.jpg', fixes: [{ xpath: '/html[1]/body[1]/main[1]/img[1]', tag: 'img', attr: { alt: 'Photograph for “Hero”' } }] }],
      fidelity: { divergences: [{ path: 'button.height', selector: '.btn', property: 'min-block-size', want: '52px', got: '44px' }] } },
    { page: 'home.html', width: 1440, issues: [
      { level: 'error', rule: 'contrast', detail: '2.7:1', where: 'h2', fixes: [{ sel: 'body.page-home > main:nth-of-type(1) > h2:nth-of-type(1)', css: { color: 'rgb(20, 20, 20)' } }] }],
      fidelity: { divergences: [{ path: 'button.height', selector: '.btn', property: 'min-block-size', want: '52px', got: '44px' }] } }] };
  const n = repair.plan(audit, S, 1);
  assert.strictEqual(n, 5);   // 4 remedies, plus the spec fix found again at a second width
  assert.strictEqual(repair.plan(audit, S, 1), 0, 'the same findings counted as new remedies twice');
  const css = repair.stylesheet(S, 'Test');
  assert.match(css, /@media \(max-width: 759px\) \{[\s\S]*body\.page-home > header:nth-of-type\(1\) \{\s*max-width: 100%;/);
  assert.doesNotMatch(css, /flex-wrap: null/, 'a null declaration was written');
  // A spec value with no breakpoint, and a colour, apply at every width (no @media),
  // even though each was only seen at some.
  assert.match(css, /\n\/\* specification: button\.height \*\/\n\.btn \{\n  min-block-size: 52px;/);
  assert.match(css, /\nbody\.page-home > main:nth-of-type\(1\) > h2:nth-of-type\(1\) \{\n  color: rgb\(20, 20, 20\);/);
  // The overflow remedy stays on the phone, where it was found.
  assert.doesNotMatch(css.split('@media')[0], /header:nth-of-type/);
  // A second round that still overflows contains the page rather than giving up.
  repair.plan({ results: [audit.results[0]] }, S, 2);
  assert.match(repair.stylesheet(S, 'Test'), /body\.page-home \{\n    overflow-x: clip;/);
  const sum = repair.summary(S);
  assert.ok(sum.byRule.specification === 1 && sum.byRule.contrast === 1);
  // The markup remedy is pending until patch.py has applied it.
  assert.ok(!sum.items.some(x => x.kind === 'markup'));
});

test('the markup patcher sets attributes with a real parser and reports what it could not place', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-patch-'));
  const file = path.join(dir, 'home.html');
  fs.writeFileSync(file, '<!doctype html>\n<html><head><title>T</title></head><body class="page-home"><main><img src="a.jpg"><table><tr><td><a href="x.html"></a></td></tr></table></main></body></html>');
  const S = repair.state();
  repair.plan({ results: [{ page: 'home.html', width: 390, issues: [
    { level: 'error', rule: 'img-alt', fixes: [{ xpath: '/html[1]/body[1]/main[1]/img[1]', tag: 'img', attr: { alt: 'A cow', width: '800' } }] },
    // Chrome reports a <tbody> the source does not have.
    { level: 'error', rule: 'link-name', fixes: [{ xpath: '/html[1]/body[1]/main[1]/table[1]/tbody[1]/tr[1]/td[1]/a[1]', tag: 'a', attr: { 'aria-label': 'X' } }] },
    { level: 'error', rule: 'link-name', fixes: [{ xpath: '/html[1]/body[1]/main[1]/p[9]', tag: 'p', attr: { title: 'nowhere' } }] }] }] }, S, 1);
  return repair.patchMarkup(S, dir, require('../lib/probe').python()).then(r => {
    const out = fs.readFileSync(file, 'utf8');
    assert.match(out, /<img[^>]*alt="A cow"/);
    assert.match(out, /<img[^>]*width="800"/);
    assert.match(out, /aria-label="X"/);
    assert.match(out.trim(), /^<!doctype html>/i);
    assert.strictEqual(r.missed.length, 1, 'an edit that found no element was not reported');
    const sum = repair.summary(S);
    assert.ok(sum.items.some(x => x.kind === 'markup' && /alt="A cow"/.test(x.change)));
    assert.strictEqual(sum.missed.length, 1);
  });
});

test('the final specification carries the pages built, every repair and the final check', () => {
  const doc = composedDoc();
  doc.pages[0].sections.push({ key: 'u-awards', name: 'Awards', purpose: 'What we won', pattern: 'logos', order: 2, source: 'user' });
  doc.spec = buildspec.build(doc);
  const html = require('../lib/specdoc').renderFinal(doc.spec, doc, {
    clean: true, errors: 0, warnings: 0, pages: 1, widths: [390, 768, 1440], before: { errors: 3, warnings: 1, diverged: 2 },
    fidelity: { faithful: true, matched: 40, checked: 43, unchecked: 3, diverged: 0 },
    repairs: { count: 1, byRule: { contrast: 1 }, rounds: [{ round: 1, remedies: 1, errorsBefore: 3, errorsAfter: 0, warningsBefore: 1, warningsAfter: 0, divergedBefore: 2, divergedAfter: 0 }],
      items: [{ rule: 'contrast', detail: '2.7:1', selector: 'body.page-home > h2', change: 'color: rgb(20, 20, 20)', pages: ['home.html'], widths: [390, 768, 1440] }], missed: [] } });
  assert.match(html, /Final specification/);
  assert.match(html, /12 · The pages and sections built/);
  assert.match(html, /Awards[\s\S]*added by you/);
  assert.match(html, /13 · Repairs made by the build/);
  assert.match(html, /color: rgb\(20, 20, 20\)/);
  assert.match(html, /14 · The final check/);
  assert.match(html, /Before repair the build had 3 error/);
});

test('every section a typed page could carry is suggested, and every suggestion is buildable', async () => {
  const additions = require('../lib/additions');
  for (const name of ['Trade fairs', 'Recipes', 'Sustainability', 'Something unusual']) {
    const r = await additions.suggestSections({ name });
    assert.strictEqual(r.source, 'library');
    assert.ok(r.sections.length >= 4, `${name}: too few`);
    for (const x of r.sections) assert.ok(additions.PATTERN_KEYS.includes(x.pattern), `${name}: ${x.pattern} cannot be drawn`);
  }
  // Without a key the architect's model is skipped, and the library still answers.
  const keys = { providerReady: async () => ({ ok: false, message: 'no key' }) };
  const r = await additions.suggestSections({ name: 'Careers' }, { llm: {}, models: { modelFor: () => 'x', providerFor: () => 'openrouter' }, keys });
  assert.strictEqual(r.source, 'library');
  assert.match(r.note, /no key/);
});

/* ===========================================================================
   No reply is left cut off, and the long stages run in parallel parts.
   =========================================================================== */
const pipelineLib = require('../lib/pipeline');
const llmLib = require('../lib/llm');
const runnerLib = require('../lib/runner');

test('a reply cut off at the output limit is completed, not repaired and kept short', async () => {
  const calls = [];
  const real = llmLib.chat;
  llmLib.chat = async ({ user }) => {
    calls.push(user);
    if (calls.length === 1) {
      // Cut off in the middle of D2.
      return { text: '{"headline":"h","summary":"s","findings":[],"directions":[{"ref":"D1","name":"One"},{"ref":"D2","name":"Tw', truncated: true, usage: { in: 10, out: 10, cost: 0.01 } };
    }
    return { text: JSON.stringify({ directions: [{ ref: 'D2', name: 'Two' }, { ref: 'D3', name: 'Three' }],
      recommendation: { direction: 'D2', why: 'w' }, rollout: [] }), truncated: false, usage: { in: 10, out: 10, cost: 0.01 } };
  };
  try {
    const p = page();
    const r = await runnerLib.runAgent('artdirection', { ...siteWith(p), aspectResults: {} }, os.tmpdir(), {});
    assert.deepStrictEqual(r.out.directions.map(d => `${d.ref}:${d.name}`), ['D1:One', 'D2:Two', 'D3:Three']);
    assert.strictEqual(r.out.recommendation.direction, 'D2', 'a field the first part never reached was not taken from the continuation');
    assert.match(calls[1], /COMPLETE and must NOT be repeated: D1\b/);
    assert.match(calls[1], /D2, was cut off — write it again in full/);
    assert.strictEqual(r.out.meta.truncated, false);
    assert.ok(Math.abs(r.cost - 0.02) < 1e-9, 'both parts are billed');
  } finally { llmLib.chat = real; }
});

test('a design option the reply never reached is asked for, not dropped', async () => {
  const shape = runnerLib.CONTINUE.__aspect;
  assert.match(shape.ask({}, 3, 6), /options O4 to O6 — 3 more/);
  const out = { options: [{ ref: 'O1' }] };
  shape.set(out, [...shape.get(out), { ref: 'O2' }]);
  assert.deepStrictEqual(out.options.map(o => o.ref), ['O1', 'O2']);
  const arch = runnerLib.CONTINUE.architect;
  const a = {}; arch.set(a, [{ key: 'home' }]);
  assert.strictEqual(a.architecture.pages[0].key, 'home');
});

test('the Design Critic reviews in parts at the same time, and the verdicts are joined', async () => {
  const seen = [];
  const real = llmLib.chat;
  llmLib.chat = async ({ user }) => {
    const aspects = ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics'].filter(k => user.includes(`"${k}"`) || user.includes(`aspect ${k}`) || user.includes(`[${k}]`) || new RegExp(`\\b${k}\\b`).test(user.split('EVIDENCE')[1] || ''));
    seen.push(aspects);
    return { text: JSON.stringify({ headline: 'h', summary: 's', findings: [], verdicts: [{ aspect: `part${seen.length}`, option: 'O1', verdict: 'ship', problems: [] }],
      cross_cutting: [], biggest_implementation_risk: `risk ${seen.length}` }), truncated: false, usage: { in: 1, out: 1, cost: 0.001 } };
  };
  try {
    const p = page();
    const aspectResults = Object.fromEntries(['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics'].map(k => [k, { headline: k, options: [{ ref: 'O1', name: k, spec: {} }] }]));
    const r = await runnerLib.runAgent('critic', { ...siteWith(p), aspectResults }, os.tmpdir(), {});
    assert.strictEqual(seen.length, 3, 'six aspects should be reviewed in three parts');
    assert.strictEqual(r.out.verdicts.length, 3);
    assert.strictEqual(r.out.meta.parts, 3);
    assert.match(r.out.biggest_implementation_risk, /risk 1.*risk 2.*risk 3/);
  } finally { llmLib.chat = real; }
});

test('art direction is batched by whole pages, merged, and every missing section found', () => {
  const pg = (key, n) => ({ key, name: key, sections: Array.from({ length: n }, (_, i) => ({ key: `s${i + 1}` })) });
  const pages = [pg('home', 8), pg('about', 6), pg('work', 9), pg('contact', 3), pg('a', 1), pg('b', 1), pg('c', 1), pg('d', 1), pg('e', 1)];
  const batches = pipelineLib.batchPages(pages, 12, 4);
  assert.deepStrictEqual(batches.map(b => b.map(p => p.key).join('+')), ['home', 'about', 'work+contact', 'a+b+c+d', 'e']);
  for (const b of batches) assert.ok(b.reduce((n, p) => n + p.sections.length, 0) <= 12 || b.length === 1);
  const parts = [
    { out: { direction: { principle: 'One idea', pages: [{ page: 'home', moment: 's2', sections: [{ section: 's1', pattern: 'hero' }] }] } } },
    null,   // a batch that failed
    { out: { direction: { principle: '', pages: [{ page: 'home', sections: [{ section: 's2', pattern: 'cards' }] }] } } }];
  const merged = pipelineLib.mergeRenderParts(parts, 'direction');
  assert.strictEqual(merged.direction.principle, 'One idea');
  assert.deepStrictEqual(merged.direction.pages[0].sections.map(x => x.section), ['s1', 's2']);
  const missing = pipelineLib.missingSections([pg('home', 3), pg('about', 2)], merged, 'direction');
  assert.deepStrictEqual(missing.map(p => `${p.key}:${p.sections.map(x => x.key).join(',')}`), ['home:s3', 'about:s1,s2']);
});

test('a photograph must belong to the brand\'s world, not just share a word', () => {
  const images = require('../lib/images');
  const doc = composedDoc();
  doc.brand.category = 'Luxury - TurnKey Architects';
  const ctx = images.contextOf(doc);
  assert.ok(ctx.includes('archit') && ctx.includes('luxury'));
  assert.strictEqual(images.contextHits(ctx, { title: 'Giraffes - The Streets Of Dublin Project', tags: ['zoo'] }), 0);
  assert.ok(images.contextHits(ctx, { title: 'Modern villa', tags: ['architecture', 'house'] }) > 0);
});

test('a build directs only the pages with gaps when the plan is otherwise current', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'builder.js'), 'utf8');
  assert.match(src, /directing only the \$\{only\.length\} page/);
  const doc = composedDoc();
  doc.render = { fingerprint: compose.fingerprint(doc), pages: { home: { sections: {} } } };
  assert.strictEqual(compose.renderState(doc).current, false, 'one undirected section must count');
});

test('a section is directed only when both its layout and its words are in the plan', () => {
  const r = { pages: { home: { sections: { a: { directed: true, copied: true }, b: { copied: true }, c: { pattern: 'hero' } } } } };
  assert.strictEqual(compose.sectionComplete(r, 'home', 'a'), true);
  assert.strictEqual(compose.sectionComplete(r, 'home', 'b'), false, 'copy alone was counted as directed');
  assert.strictEqual(compose.sectionComplete(r, 'home', 'x'), false);
  // An entry from before the two were recorded separately still counts.
  assert.strictEqual(compose.sectionComplete({ pages: { home: { sections: { c: { pattern: 'hero' } } } } }, 'home', 'c'), true);
});

test('Opus 5.5 is priced and sized as Anthropic publishes it', () => {
  const catalogue = require('../lib/catalogue');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'catalogue.js'), 'utf8');
  assert.match(src, /\/opus-5-5\/i,\s+\{[^}]*usd: \[4, 20\][^}]*context: 1000000, maxOut: 128000/);
  assert.ok(catalogue.PROFILES.design.effort, 'agents must send an effort level');
  const llmSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'llm.js'), 'utf8');
  assert.match(llmSrc, /output_config: \{ effort \}/, 'the effort level is not sent to Anthropic');
  assert.match(llmSrc, /maxTokens \+ \(THINK\[effort\]/, 'no room was left for thinking');
});

test('running out of credit stops at once, with where to fix it, and is never retried', async () => {
  const https = require('https');
  const real = https.request;
  let calls = 0;
  https.request = (opts, cb) => {
    calls++;
    const { EventEmitter } = require('events');
    const res = new EventEmitter(); res.statusCode = 400; res.setEncoding = () => {};
    const req = new EventEmitter(); req.write = () => {}; req.destroy = () => {};
    req.end = () => setImmediate(() => { cb(res); res.emit('data', JSON.stringify({ error: { message: 'Your credit balance is too low to access the Anthropic API.' } })); res.emit('end'); });
    return req;
  };
  const config = require('../lib/config');
  const realGet = config.get;
  config.get = k => (k === 'anthropic_key' ? 'sk-ant-test' : realGet(k));
  try {
    await assert.rejects(llmLib.chat({ model: 'claude-opus-5-5', system: 's', user: 'u', maxTokens: 1000 }),
      e => e.permanent && e.billing && /out of credit/.test(e.message) && /Plans & Billing/.test(e.message));
    assert.strictEqual(calls, 1, 'a billing error was retried');
  } finally { https.request = real; config.get = realGet; }
});

test('square corners are not a square button: a labelled button keeps its width and padding', () => {
  const v = cssgen.resolveVariant({ variant: 'primary', appearance: 'gold fill, dark label' }, { specimen: { shape: 'square', fill: '#b19777', ink: '#1c1c1c' } });
  assert.strictEqual(v.square, false, 'a square-cornered labelled button was turned into an icon tile');
  assert.strictEqual(v.radius, '0px');
  const css = cssgen.variantCSS(v);
  assert.doesNotMatch(css, /inline-size|padding-inline: 0/);
  assert.strictEqual(cssgen.resolveVariant({ variant: 'icon-only' }, {}).square, true);
  // A photo search never treats "none" as the subject.
  const images = require('../lib/images');
  const ladder = images.queryFor(composedDoc(), { name: 'FAQ' }, { name: 'Header', media: 'none' }, { alt: 'none', media: { treatment: 'none' } });
  assert.ok(ladder.every(q => !/\bnone\b/.test(q)), ladder.join(' | '));
});

test('temperature is never sent to a Claude model that rejects it, so there is no retry', async () => {
  const https = require('https');
  const real = https.request;
  const bodies = [];
  https.request = (opts, cb) => {
    const { EventEmitter } = require('events');
    const req = new EventEmitter(); let body = '';
    req.write = d => { body += d; }; req.destroy = () => {};
    req.end = d => { if (d) body += d; bodies.push(JSON.parse(body)); setImmediate(() => {
      const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {};
      cb(res);
      res.emit('data', 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{}"}}\n\n');
      res.emit('data', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n');
      res.emit('end');
    }); };
    return req;
  };
  const config = require('../lib/config');
  const realGet = config.get;
  config.get = k => (k === 'anthropic_key' ? 'sk-ant-test' : realGet(k));
  try {
    await llmLib.chat({ model: 'claude-opus-5-5', system: 's', user: 'u', maxTokens: 1000, temperature: 0.65, effort: 'high' });
    assert.strictEqual(bodies.length, 1, 'the call was sent more than once');
    assert.ok(!('temperature' in bodies[0]), 'temperature was sent to Opus 5.5');
    assert.deepStrictEqual(bodies[0].output_config, { effort: 'high' });
  } finally { https.request = real; config.get = realGet; }
});

test('a section the model called by its name, not its key, is not reported missing', () => {
  const pages = [{ key: 'legal', name: 'Privacy', sections: [{ key: 'body', name: 'Policy text' }] }];
  const merged = { direction: { pages: [{ page: 'legal', sections: [{ section: 'Policy text', pattern: 'editorial' }] }] } };
  assert.deepStrictEqual(pipelineLib.missingSections(pages, merged, 'direction'), []);
  const doc = { pages: [{ key: 'legal', sections: [{ key: 'body', name: 'Policy text' }] }] };
  const plan = pipelineLib.normaliseRender(merged, { copy: { pages: [{ page: 'legal', sections: [{ section: 'policy-text', headline: 'Privacy' }] }] } }, doc);
  assert.ok(plan.pages.legal.sections.body.directed && plan.pages.legal.sections.body.copied, JSON.stringify(plan));
  assert.strictEqual(plan.dropped.length, 0);
});
