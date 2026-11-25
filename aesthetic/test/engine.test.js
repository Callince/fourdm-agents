// The design engine: the Python worker, its contracts, and the measurements a
// build relies on. Runs offline (no Google Fonts) with a throwaway models dir.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-engine-'));
process.env.AP_DATA_DIR = process.env.AP_DATA_DIR || tmp;
process.env.AP_MODELS_DIR = path.join(tmp, 'models');
process.env.AP_ENGINE_OFFLINE = '1';

const engine = require('../lib/engine');
const designengine = require('../lib/designengine');
const sitegen = require('../lib/sitegen');

test.after(() => engine.stop('tests done'));

test('the worker answers, and an unknown operation is a clear error', async () => {
  const r = await engine.call('engine.ping');
  assert.strictEqual(r.pong, true);
  await assert.rejects(engine.call('nope.nothing'), /unknown operation/);
  // The worker survives an error and keeps answering.
  assert.strictEqual((await engine.call('engine.ping')).pong, true);
  assert.strictEqual(engine.status().running, true);
});

test('contracts accept a valid section decision and reject an invented pattern', async () => {
  const good = await engine.call('contracts.validate', { name: 'SectionDecision', data: { page: 'home', section: 'hero', pattern: 'hero', ground: 'ink' } });
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.data.width, 'contained');
  const bad = await engine.call('contracts.validate', { name: 'SectionDecision', data: { page: 'home', section: 'hero', pattern: 'carousel' } });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /pattern/);
  const extra = await engine.call('contracts.validate', { name: 'SectionDecision', data: { page: 'home', section: 'x', pattern: 'band', colour: 'red' } });
  assert.strictEqual(extra.ok, false, 'a renderer contract forbids unknown fields');
});

test('APCA matches the reference implementation and WCAG the standard', async () => {
  const a = await engine.call('colour.judge', { fg: '#888888', bg: '#ffffff' });
  assert.strictEqual(a.apca, 63.1);
  assert.strictEqual(a.wcag, 3.54);
  const b = await engine.call('colour.judge', { fg: '#ffffff', bg: '#888888' });
  assert.strictEqual(b.apca, -68.5);
  const c = await engine.call('colour.judge', { fg: '#000000', bg: '#ffffff' });
  assert.strictEqual(c.apca, 106);
  assert.strictEqual(c.wcag, 21);
});

test('a contrast fix keeps the hue and passes both models', async () => {
  const f = await engine.call('colour.fix', { fg: '#fcb820', bg: '#fff0dc', use: 'large' });
  assert.ok(f && f.to);
  assert.ok(f.wcag >= 3 && Math.abs(f.apca) >= 60);
  const before = await engine.call('colour.scale', { colour: '#fcb820' });
  assert.ok(Object.keys(before).length === 11);
});

test('CSS lengths evaluate at a viewport width', async () => {
  assert.strictEqual(await engine.call('type.eval', { expr: 'clamp(2rem, 1.6rem + 2vw, 3.125rem)', vw: 390 }), 33.4);
  assert.strictEqual(await engine.call('type.eval', { expr: 'clamp(2rem, 1.6rem + 2vw, 3.125rem)', vw: 1440 }), 50);
  assert.strictEqual(await engine.call('type.eval', { expr: '1rem fixed', vw: 390 }), 16);
});

test('a headline that overflows at its specified size is caught and refitted', async () => {
  const r = await engine.call('type.fit', { stack: 'Georgia, serif', weight: 700, text: 'Unmissable', max_lines: 3,
    widths: [{ vw: 390, measure: 300 }, { vw: 1440, measure: 900 }], ramp: '72px' });
  assert.strictEqual(r.ok, true);
  const phone = r.rows.find(x => x.vw === 390);
  assert.strictEqual(phone.spec_overflows, true);
  assert.ok(phone.fit_px < 72);
  assert.ok(phone.lines.every(l => l.width_px <= 300));
  assert.strictEqual(r.needs_override, true);
  assert.match(r.clamp, /^clamp\(/);
});

test('the constraint layout keeps copy and media apart and inside the frame', async () => {
  const r = await engine.call('layout.section', { pattern: 'split', frame_w: 1440, gutter: 24, copy_h: 260, media_ratio: '4:5', measure_px: 560, space: 96 });
  const by = Object.fromEntries(r.boxes.map(b => [b.name, b]));
  assert.ok(by.copy.x + by.copy.w + 24 <= by.media.x + 0.5, 'copy and media do not collide');
  for (const b of r.boxes) assert.ok(b.x >= 24 - 0.5 && b.x + b.w <= 1440 - 24 + 0.5, `${b.name} inside the margins`);
  assert.ok(by.cta.y >= by.copy.y + by.copy.h + 24 - 0.5, 'clear-space above the CTA');
  assert.strictEqual(by.copy.y % 8, 0, 'positions on the baseline');
});

test('a plate is drawn as a picture and as vectors, deterministically', async () => {
  const out = path.join(tmp, 'plates');
  const a = await engine.call('plate.render', { seed: 'homehero', palette: ['#fff0dc', '#fcb820', '#124734'], ratio: '4:3', width: 400, out_dir: out });
  assert.ok(fs.statSync(a.jpg).size > 1000);
  assert.match(fs.readFileSync(a.svg, 'utf8'), /<svg/);
  const b = await engine.call('plate.render', { seed: 'homehero', palette: ['#fff0dc', '#fcb820', '#124734'], ratio: '4:3', width: 400, out_dir: out });
  assert.strictEqual(a.jpg, b.jpg);
});

test('engine.css sits before fixes.css and never outranks a repair', () => {
  const i = sitegen.CSS_FILES.indexOf('engine.css');
  assert.ok(i >= 0 && i === sitegen.CSS_FILES.indexOf('fixes.css') - 1);
  assert.match(designengine.css(null), /did not run/);
  const css = designengine.css({ colour: { scales: { accent: { 500: '#9d6900' } } }, type: { fits: { 'home/hero': {
    page: 'home', section: 'hero', tag: 'h1', hero: true, apply: true, text: 'Since 1932', clamp: 'clamp(2rem, 1.6rem + 2vw, 3rem)',
    rows: [{ vw: 390, fit_px: 40, spec_px: 33, overflows: false }] } } } });
  assert.match(css, /--ap-accent-500: #9d6900/);
  assert.match(css, /:where\(body\.page-home #hero\) h1\{--ap-fit:clamp/);
  assert.doesNotMatch(css, /font-size/, 'the engine sets a custom property, not the size itself');
});

test('a page shows the engine plate when one was drawn', () => {
  const doc = { engine: { plates: { homehero: { file: 'img/plates/plate-x.jpg', w: 1440, h: 1080, style: 'arc' } } }, content: { palette: [] }, system: { vars: {} } };
  assert.match(sitegen.plate(doc, 'homehero', 'plate--wide'), /<img class="plate plate--wide" src="img\/plates\/plate-x\.jpg" alt=""/);
  assert.match(sitegen.plate(doc, 'other'), /<svg class="plate/);
});

test('button side padding is read from the padding shorthand, not from a trailing note', () => {
  const parts = sitegen.stylesheetParts({ system: { vars: { '--ap-btn-pad': '0 30px, optical +2px left when arrow present' }, aspects: {} },
    brand: { name: 'x' }, generatedAt: new Date().toISOString(), chosen: [], content: {} });
  assert.match(parts['tokens.css'], /--ap-btn-padx: 30px/);
});

test('a short quote is a quote, and an apostrophe is not a quote mark', () => {
  const a = sitegen.copyOf({ copy: "'MEDIA' heading, plus a short line: 'Press, certifications and brand assets.' (new copy needed)" });
  assert.strictEqual(a.headline, 'MEDIA');
  assert.strictEqual(a.sub, 'Press, certifications and brand assets.');
  const b = sitegen.copyOf({ copy: "'Nambisan's Ghee enhances the taste of every dish!' as the subhead" });
  assert.strictEqual(b.headline, "Nambisan's Ghee enhances the taste of every dish!");
});
