// Unit tests for the parts where a wrong answer is silent: the design
// mathematics, the token emitter, the evidence contract and the JSON repair.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.AP_DATA_DIR = process.env.AP_DATA_DIR || require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ap-test-'));

const D = require('../lib/design');
const tokens = require('../lib/tokens');
const llm = require('../lib/llm');
const { verify } = require('../lib/runner');
const { ASPECT_KEYS, AGENTS } = require('../lib/agents');

test('contrast and WCAG bands match the standard', () => {
  assert.strictEqual(D.contrast('#000000', '#ffffff'), 21);
  assert.strictEqual(D.contrast('#ffffff', '#ffffff'), 1);
  assert.strictEqual(D.wcag(4.6, 16, 400).pass, true);
  assert.strictEqual(D.wcag(4.4, 16, 400).pass, false);
  // Large text needs only 3:1 — and 18.66px bold counts as large.
  assert.strictEqual(D.wcag(3.2, 24, 400).pass, true);
  assert.strictEqual(D.wcag(3.2, 19, 700).pass, true);
  assert.strictEqual(D.wcag(3.2, 19, 400).pass, false);
});

test('a real modular scale beats a ratio that fits everything', () => {
  // 1.067 mathematically "fits" almost any set; the scale a designer would
  // name is the one that explains the sizes in the fewest steps.
  const r = D.scaleFit([{ px: 16, n: 10 }, { px: 20, n: 4 }, { px: 25, n: 3 }, { px: 31, n: 2 }, { px: 39, n: 1 }, { px: 48, n: 1 }]);
  assert.strictEqual(r.ratio, 1.25);
  assert.strictEqual(r.fit, 100);
  const golden = D.scaleFit([{ px: 16, n: 9 }, { px: 26, n: 4 }, { px: 42, n: 2 }, { px: 68, n: 1 }]);
  assert.strictEqual(golden.name, 'golden');
  // An accidental set still "fits" something, but over a telling span.
  const mess = D.scaleFit([{ px: 13, n: 9 }, { px: 15, n: 4 }, { px: 16, n: 12 }, { px: 17, n: 3 }, { px: 19, n: 2 }, { px: 22, n: 2 }, { px: 34, n: 1 }, { px: 53, n: 1 }]);
  assert.ok(mess.spread > 12, 'an accidental scale should span many steps');
});

test('spacing grid detection names the largest base that explains the values', () => {
  // 8, 16 and 24 are all multiples of 4 AND of 8, and both score the same.
  // A designer would call this an 8px grid, so the larger base wins the tie.
  const g = D.gridFit([{ px: 8, n: 20 }, { px: 16, n: 15 }, { px: 24, n: 10 }, { px: 37, n: 2 }]);
  assert.strictEqual(g.base, 8);
  assert.ok(g.fit > 90);
  assert.strictEqual(g.offGrid[0].px, 37);
  assert.strictEqual(D.gridFit([{ px: 4, n: 9 }, { px: 12, n: 8 }, { px: 20, n: 6 }]).base, 4, 'a true 4px system still reads as 4');
  assert.strictEqual(D.gridFit([{ px: 12, n: 9 }, { px: 24, n: 8 }, { px: 36, n: 6 }]).base, 12);
});

test('measure and leading verdicts use the readable bands', () => {
  assert.strictEqual(D.measureVerdict(60, false).verdict, 'good');
  assert.strictEqual(D.measureVerdict(120, false).verdict, 'too wide');
  assert.strictEqual(D.measureVerdict(20, true).verdict, 'too narrow');
  assert.strictEqual(D.leadingVerdict(16, 1.5).verdict, 'good');
  assert.strictEqual(D.leadingVerdict(48, 1.6).verdict, 'too loose');
  assert.strictEqual(D.leadingVerdict(16, 1.1).verdict, 'too tight');
});

test('button variants cluster by what a person can see', () => {
  const controls = [
    { kind: 'button', bg: '#b50839', fg: '#fff', radius: 10, px: 16, weight: '600', name: 'A' },
    { kind: 'button', bg: '#b50839', fg: '#fff', radius: 11, px: 16.8, weight: '600', name: 'B' },  // same button, two accidents
    { kind: 'button', bg: '#ffffff', fg: '#b50839', radius: 10, px: 16, weight: '600', name: 'C' },
    { kind: 'nav', bg: '#fff', fg: '#111', radius: 0, px: 14, weight: '400', name: 'D' }            // not a button
  ];
  const v = D.clusterVariants(controls);
  assert.strictEqual(v.length, 2, 'two real variants, nav excluded');
  assert.strictEqual(v[0].count, 2);
});

test('targets and labels are audited against the right thresholds', () => {
  const controls = [{ kind: 'button', target: 20, name: 'tiny' }, { kind: 'button', target: 40, name: 'small' },
    { kind: 'button', target: 48, name: 'Read more' }, { kind: 'button', target: 48, name: '' }];
  const t = D.targets(controls);
  assert.strictEqual(t.under24, 1);
  assert.strictEqual(t.under44, 2);
  const l = D.labelQuality(controls);
  assert.strictEqual(l.generic, 1);
  assert.strictEqual(l.unnamed, 1);
});

test('scores are weighted, skip what was not measured, and state their formula', () => {
  const s = D.score([{ name: 'a', weight: 2, value: 1 }, { name: 'b', weight: 2, value: 0 }, { name: 'c', weight: 5, value: null }]);
  assert.strictEqual(s.score, 50);
  assert.ok(!s.note.includes('c'), 'an unmeasured criterion must not appear in the formula');
  assert.strictEqual(D.score([{ name: 'x', weight: 1, value: null }]).score, null);
});

test('tokens are derived from a spec, not only from what the model listed', () => {
  const tk = tokens.fromOption({
    tokens: [{ name: '--accent', value: '#b50839' }],
    spec: { families: [{ role: 'display', family: 'X', fallback_stack: '"X", sans-serif' }],
      scale: { steps: [{ token: 'display-1', clamp: 'clamp(2rem,5vw,4rem)', weight: 600, tracking_em: -0.02 }] } }
  }, 'type');
  const names = tk.map(t => t.name);
  assert.ok(names.includes('--font-display'));
  assert.ok(names.includes('--text-display-1'));
  assert.ok(names.includes('--text-display-1-tracking'));
  assert.ok(tokens.css(tk).startsWith(':root {'));
  const d = tokens.dtcg(tk);
  assert.strictEqual(d.type.accent.$type, 'color');
});

test('truncated and fenced model JSON is recovered', () => {
  assert.deepStrictEqual(llm.parseJSON('```json\n{"a":1}\n```'), { a: 1 });
  const repaired = llm.parseJSON('{"options":[{"name":"A"},{"name":"B"},{"na');
  assert.strictEqual(repaired.options.length, 2);
  assert.strictEqual(llm.parseJSON('not json at all'), null);
});

test('an option that cites nothing real is moved out of the report', () => {
  const ev = { facts: { ids: new Set(['E1', 'E2']) }, refs: { ids: new Set(['R1']) } };
  const out = verify('type', {
    options: [
      { ref: 'O1', name: 'good', evidence_refs: ['E1'], inspiration: [{ ref: 'R1' }], spec: { families: [] } },
      { ref: 'O2', name: 'no reference', evidence_refs: ['E2'], spec: { families: [] } },
      { ref: 'O3', name: 'invented', evidence_refs: ['E9', 'R9'], spec: { families: [] } },
      { ref: 'O4', name: 'no spec', evidence_refs: ['E1', 'R1'] }
    ],
    recommendation: { option: 'O3' }
  }, ev);
  assert.deepStrictEqual(out.options.map(o => o.ref), ['O1']);
  assert.strictEqual(out.unverified.length, 3);
  assert.match(out.unverified.find(u => u.ref === 'O2').reason, /no reference site/);
  assert.match(out.unverified.find(u => u.ref === 'O4').reason, /no specification/);
  // A recommendation pointing at a dropped option is repaired, not left dangling.
  assert.strictEqual(out.recommendation.option, 'O1');

  // `recommendation` comes after `options` in the schema, so a truncated reply
  // loses it entirely. The options are ordered best-first; say so and use one.
  const noRec = verify('type', {
    options: [{ ref: 'O1', name: 'a', evidence_refs: ['E1', 'R1'], spec: { x: 1 } },
      { ref: 'O2', name: 'b', evidence_refs: ['E2', 'R1'], spec: { x: 1 } }]
  }, ev);
  assert.strictEqual(noRec.recommendation.option, 'O1');
  assert.strictEqual(noRec.recommendation.runner_up, 'O2');
  assert.strictEqual(noRec.recommendation.inferred, true);
});

test('the roster is the six aspects plus the four support agents', () => {
  assert.deepStrictEqual(ASPECT_KEYS, ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics']);
  assert.strictEqual(AGENTS.length, 10);
  for (const a of AGENTS) {
    assert.ok(a.role && a.objective && a.workflow.length, `${a.key} must have a role, an objective and a workflow`);
    if (a.aspect) assert.ok(a.specSchema, `${a.key} must define the shape of its options`);
  }
});

test('the competitors reach the evidence builders', () => {
  // siteShape() once dropped them, so `for (const c of S.competitors)` iterated
  // nothing and every competitor comparison quietly disappeared.
  const E = require('../lib/evidence');
  const page = { url: 'https://brand.example/', collect: { type: { combos: [], families: [], sizes: [], faces: [], files: [], fluid: [], variableAxes: [], loaded: [] },
    rhythm: { blocks: [], pairs: [], padding: [], gaps: [], paragraphGaps: [], content: {}, measure: {} },
    sections: { sections: [], sticky: [], libs: [], capability: {} }, controls: [], variants: [], aesthetics: {}, stack: {}, doc: {} } };
  const site = { client: { brand: 'B', category: 'c', url: 'https://brand.example', competitors: ['https://rival.example'], font_family: '' },
    options: {}, brand: { pages: [page], mobile: [] }, guideline: {},
    competitors: [{ url: 'https://rival.example', host: 'rival.example',
      probe: { pages: [{ url: 'https://rival.example/', collect: { type: { families: [{ v: 'Rival Sans', n: 9 }], sizes: [{ px: 16, n: 4 }], combos: [], distinctCombos: 7, fontKb: 120, faces: [], files: [], fluid: [], variableAxes: [], loaded: [] },
        rhythm: { blocks: [], padding: [], content: {}, measure: {} }, sections: { sections: [] }, controls: [], aesthetics: {}, doc: {} } }], mobile: [] } }],
    refs: { corpus: [], measured: [], discovery: {} } };
  assert.strictEqual(E.siteShape(site).competitors.length, 1);
  const t = E.type(site, '/tmp');
  assert.ok(t.facts.list.some(f => /competitor rival\.example/.test(f.page)), 'the competitor must appear in the typography evidence');
  assert.ok(t.facts.list.some(f => /Rival Sans/.test(f.text)));
});

test('the Scrapy inventory and the web research reach the agents that need them', () => {
  // Three inputs arrive from outside the browser harness — the whole-site
  // content inventory, the web research, and the guideline. Each is optional,
  // and each silently vanishing is exactly the kind of regression that leaves
  // the agents confidently designing for content that is not there.
  const E = require('../lib/evidence');
  const page = { url: 'https://b.test/', collect: { type: { combos: [], families: [], sizes: [], faces: [], files: [], fluid: [], variableAxes: [], loaded: [] },
    rhythm: { blocks: [], pairs: [], padding: [], gaps: [], paragraphGaps: [], content: {}, measure: {} },
    sections: { sections: [], sticky: [], libs: [], capability: {} }, controls: [], variants: [], aesthetics: {}, stack: {}, doc: {} } };
  const site = { client: { brand: 'B', category: 'c', url: 'https://b.test', competitors: [], font_family: '' },
    options: {}, brand: { pages: [page], mobile: [] }, competitors: [], guideline: {},
    inventory: { pages: 48, templates: [{ template: '/blogs/{id}', pages: 3, avgWords: 1324, avgParagraphs: 9, avgImages: 4, examples: ['/blogs/x'], longform: true }],
      totals: { words: 40411, medianWords: 714, longformPages: 31 } },
    research: { found: 27, queries: [{ kind: 'positioning', query: 'q', results: [{ host: 'rival.com', title: 'Rival', snippet: 's', own_site: false }] }] },
    refs: { corpus: [], measured: [], discovery: {} } };
  const textOf = ev => ev.facts.list.map(f => `${f.page} :: ${f.text}`).join('\n');
  assert.match(textOf(E.brand(site, '/tmp')), /48 crawled pages/);
  assert.match(textOf(E.brand(site, '/tmp')), /web research/);
  assert.match(textOf(E.rhythm(site, '/tmp')), /Scrapy crawl walked 48 pages/);
  assert.match(textOf(E.type(site, '/tmp')), /48 pages across 1 templates/);
  // And when they are absent, the agents are TOLD they are absent rather than
  // being left to assume the sample is the whole site.
  const bare = { ...site, inventory: null, research: null, inventoryError: 'crawl refused' };
  assert.match(textOf(E.rhythm(bare, '/tmp')), /could not be built/);
});

test('an option preview is composed from the spec, not from prose', () => {
  const preview = require('../lib/preview');
  const option = {
    name: 'On Air', ref: 'O4',
    spec: {
      colour: { ground: '#14050c (near-black maroon)', roles: [
        { token: 'surface', value: '#14050c', use: 'dark ground' },
        { token: 'ink', value: '#f7edef' },
        { token: 'accent', value: '#ff7a96' }] },
      depth: { radius_scale_px: [0, 16, 24], elevation: [{ level: 1, shadow: 'none — a 1px hairline instead' }] },
      anatomy: { height_px: 48, radius_px: 999, padding: '0 28px' }
    },
    code: { css: 'body{background:var(--color-surface)}' }
  };
  const v = preview.previewVars(option, 'aesthetics').vars;
  // Values are taken from the structured spec, and the prose tail is cut off.
  assert.strictEqual(v['--ap-surface'], '#14050c');
  assert.strictEqual(v['--ap-ink'], '#f7edef');
  assert.strictEqual(v['--ap-btn-radius'], '999px');
  assert.strictEqual(v['--ap-radius'], '16px');
  // "none — a 1px hairline instead" is prose, not a shadow, and must not be
  // emitted as one.
  assert.ok(!v['--ap-elevation'], 'a prose shadow must not reach the CSS');

  const site = { client: { brand: 'B' }, brand: { pages: [{ url: 'https://b.test/', collect: {
    doc: { h1: 'REAL HEADLINE', description: 'A real description.' },
    sections: { sections: [{ heading: 'Real Section' }] },
    controls: [{ kind: 'button', name: 'Real CTA' }, { kind: 'nav', name: 'Real Nav' }],
    type: { combos: [{ sample: 'A real sentence long enough to be used as body copy in the preview.' }] },
    aesthetics: { colours: [{ hex: '#b50839' }] } } }], mobile: [] } };
  const html = preview.compose(option, 'aesthetics', site);
  assert.match(html, /REAL HEADLINE/, 'the preview uses the brand\'s own words');
  assert.match(html, /Real CTA/);
  assert.match(html, /--ap-surface: #14050c/);
  assert.ok(!/lorem ipsum/i.test(html));
  // A model wrote the CSS and markup, so nothing may execute.
  const nasty = preview.compose({ ...option, preview: { html: '<div onclick="steal()">x</div><script>bad()<\/script><a href="javascript:bad()">y</a>'.repeat(4) } }, 'aesthetics', site);
  assert.ok(!/<script/i.test(nasty), 'scripts are stripped');
  assert.ok(!/onclick=/i.test(nasty), 'event handlers are stripped');
  assert.ok(!/javascript:/i.test(nasty), 'javascript: URLs are neutralised');
});

test('the PDF renderer accepts the arguments it is actually given', () => {
  // render_pdf.py reads its arguments positionally; report.js passed --in/--out,
  // so Chrome was asked for file://--in, produced nothing, and EVERY pdf this
  // app made was the plain-text fallback — which carries no images at all.
  const fs = require('fs');
  const py = fs.readFileSync(require('path').join(__dirname, '..', 'probe', 'render_pdf.py'), 'utf8');
  assert.match(py, /def parse\(/, 'render_pdf.py must parse both forms');
  const js = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'report.js'), 'utf8');
  assert.ok(!/render_pdf\.py'\), '--in'/.test(js), 'report.js must not pass flags to a positional script');
});

test('report image blocks reach the HTML, and lazy loading does not hide them', () => {
  const report = require('../lib/report');
  const html = report.blocksToHTML([{ type: 'image', src: 'data:image/jpeg;base64,AAAA', caption: 'Option O1' }]);
  assert.match(html, /<figure class="shot">/);
  assert.match(html, /<img src="data:image\/jpeg/);
  // printToPDF never loads a lazy image that is below the fold.
  assert.ok(!/loading="lazy"/.test(html), 'a printed report cannot lazy-load its pictures');
  // An image block with no picture degrades to its caption rather than vanishing.
  assert.match(report.blocksToHTML([{ type: 'image', caption: 'no picture' }]), /no picture/);
});

test('the network guard tells an outage apart from a real failure', async () => {
  const online = require('../lib/online');
  // Anything that could be the connection is treated as one, because being
  // wrong the other way costs a twenty-minute study.
  assert.ok(online.looksLikeNetwork(new Error('getaddrinfo ENOTFOUND openrouter.ai')));
  assert.ok(online.looksLikeNetwork(new Error('net::ERR_INTERNET_DISCONNECTED')));
  assert.ok(online.looksLikeNetwork(Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })));
  assert.ok(online.looksLikeNetwork(new Error('socket hang up')));
  // A real answer from the other end is NOT the network and must propagate.
  assert.ok(!online.looksLikeNetwork(new Error('OpenRouter: HTTP 404 no such model')));
  assert.ok(!online.looksLikeNetwork(new Error('rejected the API key')));
  assert.ok(!online.looksLikeNetwork(new Error('Prompt does not fit the context window')));
});

test('withNetwork retries only what the network could explain', async () => {
  const online = require('../lib/online');
  // A genuine error, with the connection up: one attempt, then rethrown.
  let n = 0;
  await assert.rejects(
    () => online.withNetwork(async () => { n++; throw new Error('HTTP 400 bad request'); }, { tries: 3 }),
    /400/);
  assert.strictEqual(n, 1, 'a real error must not be retried as though it were the network');
  // Cancellation is never retried either.
  let c = 0;
  await assert.rejects(
    () => online.withNetwork(async () => { c++; throw Object.assign(new Error('Stopped by the user'), { cancelled: true }); }, { tries: 3 }),
    /Stopped/);
  assert.strictEqual(c, 1);
  // And a call that simply works is not touched.
  assert.strictEqual(await online.withNetwork(async () => 'fine'), 'fine');
});

test('the outage simulator is off unless it is deliberately enabled', () => {
  const online = require('../lib/online');
  const was = process.env.AP_ALLOW_SIMULATE;
  delete process.env.AP_ALLOW_SIMULATE;
  // An application that can disconnect itself on request is not something to
  // leave switched on.
  assert.throws(() => online.simulate(10), /Outage simulation is off/);
  process.env.AP_ALLOW_SIMULATE = '1';
  const r = online.simulate(2);
  assert.strictEqual(r.seconds, 2);
  assert.ok(online.simulatedUntil() > Date.now());
  online.simulate(0);
  assert.strictEqual(online.simulatedUntil(), 0);
  if (was === undefined) delete process.env.AP_ALLOW_SIMULATE; else process.env.AP_ALLOW_SIMULATE = was;
});

test('an unreachable provider never blocks a study from starting', async () => {
  // keys.providerReady must treat "could not reach the provider" as a warning,
  // not a refusal — the run waits for the network when it gets there.
  const keys = require('../lib/keys');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'keys.js'), 'utf8');
  assert.match(src, /live\.ok === null\) return \{ ok: true/, 'an unreachable provider must return ok:true with a warning');
  assert.ok(typeof keys.providerReady === 'function');
});

test('the Python side classifies outages the same way as the Node side', () => {
  // Two languages, one rule. A page that fails while WE are offline must never
  // be written down as a fault in the client's site.
  const py = require('fs').readFileSync(require('path').join(__dirname, '..', 'probe', 'netwait.py'), 'utf8');
  for (const token of ['ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED', 'ENOTFOUND', 'EAI_AGAIN']) {
    assert.ok(py.includes(token), `netwait.py must recognise ${token}`);
  }
  assert.match(py, /def wait_for_network/);
  const probe = require('fs').readFileSync(require('path').join(__dirname, '..', 'probe', 'site_probe.py'), 'utf8');
  assert.match(probe, /netwait\.is_net_error/, 'the harness must check before recording a page error');
  assert.match(probe, /netwait\.wait_for_network/, 'and wait rather than fail');
});

test('resume counts the agents the server would actually run', () => {
  // The count must come from the study's SCOPE, not from the result rows: an
  // agent that never started has no row, so counting rows told the user "1
  // unfinished" for a study that would re-run ten.
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /const todo = \(d\.run\.scope \|\| \[\]\)\.filter/, 'the button must count from the scope');
  const pipeline = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'pipeline.js'), 'utf8');
  assert.match(pipeline, /const todo = order\.filter\(k => \(a\.scope \|\| \[\]\)\.includes\(k\) && !done\.has\(k\)\)/,
    'and the server must resume from the same set');
});

test('the studio gives every option a description, its numbers and three ways in', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  // Every option card carries the four things someone needs from it.
  assert.match(app, /class="descriptor"/, 'a descriptor under every option');
  assert.match(app, /specHighlights\(/, 'the numbers that decide the choice');
  for (const tab of ['details', 'specs', 'code']) {
    assert.ok(app.includes(`data-tab="${tab}"`), `a ${tab} action on the card`);
    assert.ok(app.includes(`data-sheet="${tab}"`), `a ${tab} tab in the sheet`);
  }
  // The code pane is written for the measured stack, not a generic page.
  assert.match(app, /S\.runStack/, 'the code pane names the measured stack');
  // Six aspects, six identities, in both the chapters and the scorecards.
  for (const key of ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics']) {
    assert.ok(css.includes(`.aspect[data-key="${key}"]`), `${key} needs its own colour`);
    assert.ok(css.includes(`.scorecard[data-key="${key}"]`), `${key}'s scorecard must match its chapter`);
  }
  // The sheet must NOT reuse .aspect: that class sets overflow:hidden, which
  // silently kills position:sticky on the tab bar and scrolls Close away.
  assert.match(app, /class="sheet-scope"/, 'the sheet uses its own colour scope');
  assert.ok(!/const head = `<div class="aspect"/.test(app), 'the sheet must not reuse .aspect');
  assert.match(css, /\.sheet-scope\[data-key="cta"\]/, 'and that scope carries the colours');
});

test('every agent in the roster has an evidence builder', () => {
  // The Art Direction Lock and the Critic have no measurements of their own —
  // their evidence is the other agents' work — and it is exactly that kind of
  // agent that gets forgotten here and fails at the end of a 20-minute run.
  const { BUILDERS } = require('../lib/runner');
  for (const a of AGENTS) assert.ok(BUILDERS[a.key], `${a.key} has no evidence builder`);
});

test('the palette is sorted into roles a designer would name', () => {
  const p = D.paletteRoles([{ hex: '#ffffff', area: 900 }, { hex: '#111111', area: 200 }, { hex: '#e8734a', area: 80 }]);
  assert.strictEqual(p[0].role, 'surface');
  assert.strictEqual(p.find(x => x.hex === '#111111').role, 'ink');
  assert.strictEqual(p.find(x => x.hex === '#e8734a').role, 'accent');
});

/* ===========================================================================
   Choosing, the architecture, and the three things built from them.
   =========================================================================== */
const compose = require('../lib/compose');
const sitegen = require('../lib/sitegen');
const figmadoc = require('../lib/figmadoc');
const figmaLib = require('../lib/figma');
const { normaliseArchitecture } = require('../lib/pipeline');

test('a section is laid out by its pattern, and a hero is not a stat row', () => {
  const cases = [['split hero with image', 'hero'], ['stat row', 'stats'], ['three-up cards', 'cards'],
    ['pull quote', 'quote'], ['CTA band', 'band'], ['process timeline', 'timeline'],
    ['pricing table', 'pricing'], ['FAQ accordion', 'accordion'], ['contact form', 'form'],
    ['logo wall', 'logos'], ['work gallery grid', 'gallery'], ['comparison table', 'table']];
  for (const [pattern, want] of cases) {
    assert.strictEqual(sitegen.patternOf({ pattern, name: '', key: '', purpose: '' }, 1), want, pattern);
  }
  // The regression: a hero whose PURPOSE begins "State what the agency does"
  // matched /stat/ and was rendered as a statistics row.
  assert.strictEqual(sitegen.patternOf({ pattern: 'split hero', name: 'Hero', key: 'hero',
    purpose: 'State what the agency does and for whom' }, 0), 'hero');
  // A section the architect describes as a narrative is editorial even when it
  // comes first; the hero fallback is only for a section nothing recognises.
  assert.strictEqual(sitegen.patternOf({ name: 'Our story', purpose: 'A narrative' }, 0), 'editorial');
  assert.strictEqual(sitegen.patternOf({ name: 'Who we are', purpose: 'Say who we are' }, 0), 'hero');
  assert.strictEqual(sitegen.patternOf({ name: 'Who we are', purpose: 'Say who we are' }, 3), 'editorial');
});

const fixtureDoc = () => ({
  runId: 1, generatedAt: '2026-10-04T00:00:00.000Z',
  brand: { name: 'Test Brand', url: 'https://example.com/', category: 'agency', fontFamily: '' },
  system: { vars: { '--ap-accent': '#c2410c', '--ap-ink': '#14110f', '--ap-surface': '#ffffff', '--ap-btn-h': '52px' },
    varSource: {}, tokens: [], css: '',
    aspects: { type: { families: [{ role: 'display', family: 'Fraunces', source: 'Google Fonts', weights: [600] }],
        steps: [{ token: 'display-1', px: 76, pxMobile: 42, weight: 600, lineHeight: 1.04, tracking: '-0.03' }], scale: {}, creative: [], loading: {} },
      cta: { anatomy: { height: 52, padding: '0 26px', radius: 8, font: '16px/600', minTap: 48 }, hierarchy: [], states: [], placement: [], copy: [], treatment: {} },
      buttons: { variants: [{ variant: 'primary' }, { variant: 'secondary' }], sizes: [{ size: 'md', height: 52, padX: 26, font: 16 }], states: [], perSection: [], icons: {}, api: {}, accessibility: {} },
      rhythm: { leading: [{ role: 'body', lineHeight: 1.6 }], measure: { body_ch_desktop: 66 }, base: 8, steps: [], spaceTokens: [], rules: [], patterns: [] },
      transitions: { transitions: [{ between: 'a → b', technique: 'reveal', ms: 600, easing: 'ease', distance: 28 }], narrative: [], accessibility: {}, performance: {} },
      aesthetics: { roles: [{ token: 'surface', value: '#ffffff' }, { token: 'ink', value: '#14110f' },
        { token: 'accent', value: '#c2410c' }, { token: 'accent-ink', value: '#ffffff' }], composition: {}, micro: [], imagery: {}, depth: {}, states: {}, signature: {} } } },
  chosen: [{ aspect: 'type', ref: 'O2', name: 'Editorial', chosen: true, oneLiner: 'One scale.', mood: [] }],
  nav: { primary: [{ label: 'Home', page: 'home' }, { label: 'Contact', page: 'contact' }], secondary: [],
    footer: [{ group: 'Pages', links: [{ label: 'Home', page: 'home' }] }], cta: { label: 'Start', page: 'contact' } },
  flows: [{ name: 'Enquiry', who: 'buyer', steps: [{ page: 'home' }, { page: 'contact' }] }],
  content: { brand: 'Test Brand', title: 'T', h1: 'A real headline', tagline: 'A tagline.', sections: ['One', 'Two'],
    nav: [], cta: ['Start a project'], secondaryCta: 'See the work', body: 'Body copy.', lede: 'Lede', stat: '500+', statLabel: 'Things', palette: ['#14110f', '#c2410c'] },
  architecture: { siteType: 'agency' },
  pages: [
    { key: 'home', name: 'Home', url: '/', status: 'existing', intent: 'i', primaryAction: 'Start',
      content: { title: 'Home', h1: 'A real headline', description: 'd' },
      sections: [
        { key: 'hero', name: 'Hero', purpose: 'State the proposition', copy: 'A real headline. We do the thing.', priority: 'essential', order: 1, pattern: 'split hero', components: [], linksTo: ['contact'], presentToday: true, alternatives: [] },
        { key: 'proof', name: 'Proof', purpose: 'Evidence', copy: '500+ campaigns reconciled; 48 brands; 12 years', priority: 'essential', order: 2, pattern: 'stat row', components: [], linksTo: [], presentToday: false, alternatives: [] }] },
    { key: 'contact', name: 'Contact', url: '(new)', status: 'new', intent: 'i', primaryAction: 'Send',
      content: null, sections: [{ key: 'form', name: 'Tell us', purpose: 'Capture', copy: '(new copy needed)', priority: 'essential', order: 1, pattern: 'contact form', components: [], linksTo: [], presentToday: false, alternatives: [] }] }],
  counts: { pages: 2, sections: 3, newPages: 1, aspects: 6 }, ready: { architecture: true, anyChosen: true }, fallbacks: []
});

test('the website is built with a page per page and real links between them', () => {
  const files = sitegen.files(fixtureDoc());
  const names = files.map(f => f.name);
  // The folder a developer expects: pages at the top, stylesheets under css/
  // in cascade order, behaviour under js/.
  for (const want of ['index.html', 'home.html', 'contact.html', 'README.txt',
    'js/site.js', ...sitegen.CSS_FILES.map(f => `css/${f}`)]) {
    assert.ok(names.includes(want), `missing ${want}`);
  }
  const home = files.find(f => f.name === 'home.html').data;
  // Every href in a built page must point at a file that was built.
  const hrefs = [...home.matchAll(/href="([^"#]+\.html)"/g)].map(m => m[1]);
  assert.ok(hrefs.length >= 2, 'the page has no links');
  for (const h of hrefs) assert.ok(names.includes(h), `${h} is linked but was not built`);
  // The brand's own words, not the section key.
  assert.ok(home.includes('A real headline'), 'the hero does not use the page h1');
  // A figure and its label are separated.
  assert.match(home, /<b>500\+<\/b><span>campaigns reconciled<\/span>/);
  assert.match(home, /<b>12<\/b><span>years<\/span>/);
  // Copy the architect flagged is marked, never faked.
  assert.ok(files.find(f => f.name === 'contact.html').data.includes('New copy needed'));
  // Nothing external but the typeface.
  const css = files.filter(f => /^css\//.test(f.name)).map(f => f.data).join('\n');
  assert.ok(!/https?:\/\//.test(css.replace(/fonts\.(googleapis|gstatic)\.com/g, '')), 'the stylesheet reaches outside');
  // And it is formatted the way a person writes CSS, not the way a generator does.
  assert.ok(/\n  [-a-z]+: [^;]+;\n/.test(css), 'declarations are not one to a line');
  assert.ok(!/;[a-z-]+:/.test(css), 'declarations are still run together');
  // The markup is indented and carries the comments a developer leaves.
  assert.ok(/\n    <(section|header|div)/.test(home), 'the markup is not indented');
  assert.ok(/<!-- .+ -->/.test(home), 'the markup has no explanatory comments');
  assert.ok(!/ style="(?!--)/.test(home), 'the markup still carries inline styles');
  // The design PDF was removed from the build: no print document is written.
  assert.ok(!names.includes('print.html'), 'the removed print document is still generated');
  // The repairs stylesheet is always there, last, so the pages link a real file.
  assert.strictEqual(sitegen.CSS_FILES[sitegen.CSS_FILES.length - 1], 'fixes.css');
});

test('the Figma payload is complete and every node is one the plugin can build', () => {
  const p = figmadoc.build(fixtureDoc());
  assert.strictEqual(p.pages.length, 2);
  assert.strictEqual(p.pages.reduce((n, x) => n + x.frames.length, 0), 4);   // desktop + phone each
  assert.ok(p.styles.text.length >= 8 && p.styles.colour.length >= 5);
  // "16px/600" must not be read as a 16600px font.
  assert.strictEqual(p.styles.text.find(t => t.key === 'button').size, 16);
  assert.strictEqual(p.components.button.height, 52);
  assert.strictEqual(p.components.button.radius, 8);
  // The plugin's makeNode handles exactly these kinds.
  const KNOWN = new Set(['frame', 'text', 'rect', 'button', 'card']);
  const walk = n => { assert.ok(KNOWN.has(n.t), `the plugin cannot build a "${n.t}" node`); (n.children || []).forEach(walk); };
  for (const page of p.pages) for (const f of page.frames) f.children.forEach(walk);
  // Every link names a page that is in the payload.
  const keys = new Set(p.pages.map(x => x.key));
  const links = [];
  const collect = n => { if (n.link) links.push(n.link); (n.children || []).forEach(collect); };
  for (const page of p.pages) for (const f of page.frames) f.children.forEach(collect);
  assert.ok(links.length > 0, 'nothing is clickable');
  for (const l of links) assert.ok(keys.has(l), `${l} is linked but is not a page`);
  // The brief a Figma MCP server would be given states the real values.
  const brief = figmadoc.mcpBrief(p);
  assert.match(brief, /Fraunces/);
  assert.match(brief, /52px tall/);
});

test('an MCP write tool is never handed a brief as a file key', () => {
  const tool = { name: 'use_figma', inputSchema: { properties: { prompt: { type: 'string' }, fileKey: { type: 'string' } }, required: ['prompt', 'fileKey'] } };
  const a = figmaLib.briefArgs(tool, 'THE BRIEF', 'Name');
  assert.strictEqual(a.args.prompt, 'THE BRIEF');
  assert.strictEqual(a.args.fileKey, undefined);
  assert.deepStrictEqual(a.unfilled, ['fileKey']);
  // Supplied by the caller, it is used.
  assert.strictEqual(figmaLib.briefArgs(tool, 'THE BRIEF', 'Name', { fileKey: 'abc' }).args.fileKey, 'abc');
});

test('the architecture is normalised against the crawl, not against the model', () => {
  const site = { inventory: { crawled: [{ path: '/' }, { path: '/about' }] } };
  const a = normaliseArchitecture({
    pages: [{ key: 'Home', name: 'Home', url: '/', status: 'new', sections: [{ name: 'Hero', order: 2, priority: 'ESSENTIAL', links_to: ['contact', 'ghost'] }, { name: 'Hero', order: 1 }] },
      { key: 'home', name: 'Another', url: '/nope' },
      { key: 'contact', name: 'Contact', url: '(new)', status: 'existing', sections: [] }],
    navigation: { primary: [{ label: 'Home', page_key: 'home' }, { label: 'Ghost', page_key: 'zzz' }] },
    flows: [{ name: 'f', steps: [{ page_key: 'home' }, { page_key: 'contact' }] }, { name: 'tooShort', steps: [{ page_key: 'home' }] }]
  }, site);
  assert.strictEqual(a.pages[0].status, 'existing');      // the crawl found "/"
  assert.strictEqual(a.pages[0].claimed_status, 'new');   // what the model said is kept
  assert.strictEqual(a.pages[2].status, 'new');           // "(new)" is not a crawled path
  assert.strictEqual(a.pages[1].key, 'home-2');           // keys are unique
  const secs = a.pages[0].sections;
  assert.deepStrictEqual(secs.map(s => s.order), [1, 2]); // order is re-numbered from 1
  assert.strictEqual(new Set(secs.map(s => s.key)).size, 2);
  assert.deepStrictEqual(secs.find(s => s.links_to.length).links_to, ['contact']);  // the ghost link is dropped
  assert.strictEqual(a.navigation.primary.length, 1);     // so is the ghost nav item
  assert.strictEqual(a.flows.length, 1);                  // a one-step flow is not a flow
  assert.strictEqual(secs[1].priority, 'essential');      // case-normalised
});

test('each aspect owns its own variables, and a gap is borrowed rather than left empty', () => {
  const chosen = {
    type: { data: { spec: { families: [{ role: 'body', family: 'Inter', fallback_stack: 'sans-serif' }],
      scale: { steps: [{ token: 'display-1', px_desktop: 80, weight: 800 }] } } } },
    aesthetics: { data: { spec: { colour: { roles: [{ token: 'accent', value: '#ff0000' }, { token: 'ink', value: '#111111' }] } } } },
    cta: { data: { spec: { anatomy: { height_px: 60, radius_px: 4 }, hierarchy: [] } } }
  };
  const { vars, from } = compose.mergeVars(chosen);
  assert.strictEqual(vars['--ap-accent'], '#ff0000');
  assert.strictEqual(from['--ap-accent'], 'aesthetics');
  assert.strictEqual(vars['--ap-btn-h'], '60px');
  assert.strictEqual(from['--ap-btn-h'], 'cta');
  // Every aspect in OWNER_ORDER owns a disjoint-enough set that nothing is lost.
  for (const k of Object.keys(compose.OWNS)) assert.ok(compose.OWNER_ORDER.includes(k), `${k} owns variables but is not in the merge order`);
});

/* ===========================================================================
   The render stage — Claude Opus 5.5 and Kimi K3 directing the build.
   =========================================================================== */
const { normaliseRender } = require('../lib/pipeline');
const { RENDER } = require('../lib/agents');

test('the two render agents are pinned to the models the brief names', () => {
  const director = RENDER.find(a => a.key === 'visualdirector');
  const copy = RENDER.find(a => a.key === 'visualcopy');
  assert.ok(director.prefer.test('claude-opus-5-5'), 'the Visual Director is not pinned to Opus 5.5');
  assert.strictEqual(director.defaultProvider, 'anthropic');
  assert.ok(copy.prefer.test('moonshotai/kimi-k3'), 'Page Copy is not pinned to Kimi K3');
  // A pin must be exact: it may not drag in a neighbouring model.
  assert.ok(!director.prefer.test('claude-opus-5'), 'the pin also matches Opus 5');
  assert.ok(!copy.prefer.test('moonshotai/kimi-k2'), 'the pin also matches Kimi K2');
});

test('a render plan is filtered against the build, not trusted', () => {
  const doc = fixtureDoc();
  const plan = normaliseRender(
    { direction: { principle: 'One moment a page.', pages: [
      { page: 'home', moment: 'proof', why_moment: 'the numbers are the argument', hero_treatment: 'full measure',
        sections: [
          { section: 'hero', pattern: 'split', ground: 'base', width: 'full', space: 'generous', columns: 2 },
          { section: 'proof', pattern: 'stats', ground: 'ink', width: 'wide', emphasis: true, media: { use: false } },
          { section: 'hero', pattern: 'kaleidoscope' },                 // not in the vocabulary
          { section: 'ghost', pattern: 'cards' } ] },                   // not a section in the build
      { page: 'nowhere', sections: [] } ] } },                          // not a page in the build
    { copy: { voice_note: 'plain', pages: [
      { page: 'home', sections: [
        { section: 'hero', headline: 'A real headline', sub: 'A real sub-line', cta_label: 'Start', written: true },
        { section: 'proof', items: ['500+ — campaigns', '48 — brands'] } ] } ] } },
    doc);

  assert.strictEqual(plan.principle, 'One moment a page.');
  assert.strictEqual(plan.voice, 'plain');
  const home = plan.pages.home;
  assert.strictEqual(home.moment, 'proof');
  assert.strictEqual(home.sections.hero.pattern, 'split');
  assert.strictEqual(home.sections.hero.width, 'full');
  assert.strictEqual(home.sections.hero.space, 'generous');
  // Composition and copy are merged onto the same section.
  assert.strictEqual(home.sections.hero.headline, 'A real headline');
  assert.strictEqual(home.sections.hero.written, true);
  assert.deepStrictEqual(home.sections.proof.items, ['500+ — campaigns', '48 — brands']);
  assert.strictEqual(home.sections.proof.emphasis, true);
  // Everything unbuildable is dropped and said out loud.
  assert.ok(!plan.pages.nowhere, 'a page outside the build survived');
  assert.ok(!home.sections.ghost, 'a section outside the build survived');
  assert.ok(plan.dropped.some(d => /kaleidoscope/.test(d)), 'an invented pattern was not reported');
  assert.ok(plan.dropped.length >= 3, plan.dropped.join(' | '));
  assert.strictEqual(plan.total, 3);
  assert.strictEqual(plan.covered, 2);
});

test('both builders compose from the same art direction', () => {
  const doc = fixtureDoc();
  doc.render = {
    principle: 'Quiet until it is not.',
    pages: { home: { moment: 'proof', sections: {
      hero: { pattern: 'band', ground: 'accent', width: 'full', space: 'tight', headline: 'Directed headline', sub: 'Directed sub' },
      proof: { pattern: 'quote', ground: 'raised', emphasis: true, headline: 'Directed quote' } } } },
    meta: { director: { model: 'claude-opus-5-5' }, copy: { model: 'moonshotai/kimi-k3' } }
  };
  const home = sitegen.files(doc).find(f => f.name === 'home.html').data;
  // The director's pattern replaces the keyword classifier's.
  assert.match(home, /data-pattern="band"/);
  assert.match(home, /data-pattern="quote"/);
  assert.ok(!/data-pattern="hero"/.test(home), 'the classifier still won');
  // Its ground, width and density are real classes.
  assert.match(home, /section--accent/);
  assert.match(home, /section--full/);
  assert.match(home, /section--tight/);
  assert.match(home, /section--moment/);
  // The copy agent's words are what the page says.
  assert.match(home, /Directed headline/);
  // The stylesheet has to be able to express every ground the director can ask for.
  const css = sitegen.stylesheet(doc);
  for (const cls of ['section--alt', 'section--ink', 'section--accent', 'section--wide', 'section--full', 'section--tight', 'section--generous']) {
    assert.ok(css.includes('.' + cls), `the stylesheet cannot express ${cls}`);
  }
  // And Figma composes the same page the same way.
  const p = figmadoc.build(doc);
  const sections = p.pages.find(x => x.key === 'home').frames[0].children.filter(n => /^Section/.test(n.name));
  assert.ok(sections.some(n => n.pattern === 'band'), 'Figma did not take the directed pattern');
  assert.ok(sections.some(n => /★/.test(n.name)), 'Figma did not mark the page’s moment');
  assert.strictEqual(p.coverNotes.principle, 'Quiet until it is not.');
  assert.deepStrictEqual(p.coverNotes.directedBy, ['claude-opus-5-5', 'moonshotai/kimi-k3']);
  // Without a plan both still build — the stage raises the ceiling, it is not a dependency.
  const plain = fixtureDoc();
  assert.ok(sitegen.files(plain).find(f => f.name === 'home.html').data.includes('data-pattern="hero"'));
});

test('a build knows when its art direction no longer matches what is ticked', () => {
  const doc = fixtureDoc();
  // No plan at all.
  assert.deepStrictEqual(compose.renderState(doc).current, false);
  assert.match(compose.renderState(doc).why, /has not been art-directed/);

  // A plan made for exactly this build is current.
  const planFor = d => ({ fingerprint: compose.fingerprint(d),
    pages: Object.fromEntries(d.pages.map(p => [p.key, { sections: Object.fromEntries(p.sections.map(s => [s.key, { pattern: 'editorial' }])) }])) });
  doc.render = planFor(doc);
  assert.strictEqual(compose.renderState(doc).current, true);

  // Choose a different option for an aspect and the plan is stale.
  const moved = fixtureDoc();
  moved.render = planFor(moved);
  moved.chosen = [{ aspect: 'type', ref: 'O5', name: 'Something else', chosen: true, oneLiner: '', mood: [] }];
  assert.strictEqual(compose.renderState(moved).current, false);
  assert.match(compose.renderState(moved).why, /changed since/);

  // Tick another section and it is stale too.
  const grown = fixtureDoc();
  grown.render = planFor(grown);
  grown.pages[0].sections.push({ key: 'extra', name: 'Extra', purpose: '', copy: '', priority: 'optional',
    order: 9, pattern: '', components: [], linksTo: [], presentToday: false, alternatives: [] });
  assert.strictEqual(compose.renderState(grown).current, false);

  // The fingerprint is about the choices, not about the clock.
  assert.strictEqual(compose.fingerprint(fixtureDoc()), compose.fingerprint(fixtureDoc()));
});

test('a project can be built one page at a time without broken links', () => {
  const full = fixtureDoc();
  const all = sitegen.files(full).map(f => f.name);
  assert.ok(all.includes('home.html') && all.includes('contact.html'));

  // The same document, composed for one page only. compose() does the
  // filtering; here the renderer is given what it would receive.
  const one = fixtureDoc();
  one.scope = one.pages.map(p => ({ key: p.key, name: p.name, status: p.status, sections: p.sections.map(s => s.key) }));
  one.skipped = [{ key: 'contact', name: 'Contact' }];
  one.pages = one.pages.filter(p => p.key === 'home');
  one.built = ['home'];
  one.counts = { ...one.counts, pages: 1, inScope: 2, partial: true };

  const files = sitegen.files(one);
  const names = files.map(f => f.name);
  assert.ok(names.includes('home.html') && names.includes('index.html'));
  assert.ok(!names.includes('contact.html'), 'a page that was not built was written anyway');

  // Every href that survived must point at a file that exists in this build.
  const home = files.find(f => f.name === 'home.html').data;
  for (const href of [...home.matchAll(/href="([^"#]+\.html)"/g)].map(m => m[1])) {
    assert.ok(names.includes(href), `${href} is linked but was not built`);
  }
  // And the destination is still SHOWN — leaving it out would misrepresent the
  // site — just not as a link.
  assert.match(home, /link-unbuilt|is-unbuilt/);
  assert.match(home, /Contact/);
});

test('narrowing a build does not make the art direction look stale', () => {
  const full = fixtureDoc();
  full.scope = full.pages.map(p => ({ key: p.key, name: p.name, sections: p.sections.map(s => s.key) }));
  const stamp = compose.fingerprint(full);

  // The same project, built one page at a time: same scope, different subset.
  const one = fixtureDoc();
  one.scope = full.scope;
  one.pages = one.pages.filter(p => p.key === 'home');
  assert.strictEqual(compose.fingerprint(one), stamp, 'building a subset changed the fingerprint');

  // Changing what is TICKED does change it.
  const narrowed = fixtureDoc();
  narrowed.scope = full.scope.filter(p => p.key !== 'contact');
  assert.notStrictEqual(compose.fingerprint(narrowed), stamp);
});

/* ===========================================================================
   The specification, compiled — not approximated.
   =========================================================================== */
const cssgen = require('../lib/cssgen');

test('a variant is compiled from its values, not guessed from its prose', () => {
  const roles = { accent: '#b50839', ink: '#1c1c1c', 'accent-ink': '#ffffff' };
  const primary = cssgen.resolveVariant(
    { variant: 'primary', appearance: '#b50839 fill, #ffffff 16px/600 label, radius 0, no shadow' }, { roles });
  assert.strictEqual(primary.fill, '#b50839');
  assert.strictEqual(primary.ink, '#ffffff');
  assert.strictEqual(primary.radius, '0px', 'radius 0 became something else');
  assert.strictEqual(primary.shadow, 'none');

  // "transparent fill, 1.5px #7a1430 stroke" is a stroke, not a red rectangle.
  const destructive = cssgen.resolveVariant(
    { variant: 'destructive', appearance: 'transparent fill, 1.5px #7a1430 stroke, #7a1430 label' }, { roles });
  assert.strictEqual(destructive.fill, 'transparent');
  assert.strictEqual(destructive.stroke, '1.5px #7a1430');
  assert.strictEqual(destructive.ink, '#7a1430');

  // The hex nearest a word is the one that belongs to it.
  const quiet = cssgen.resolveVariant(
    { variant: 'quiet', appearance: 'no fill, no stroke, #1c1c1c label with 2px #b50839 underline' }, { roles });
  assert.strictEqual(quiet.ink, '#1c1c1c');
  assert.strictEqual(quiet.underlineColour, '#b50839', 'the underline took the label’s colour');
});

test('a state is compiled into the declarations it describes', () => {
  const hover = cssgen.stateCSS({ state: 'hover', ms: 160,
    change: 'fill #99062f; label translates -2px; shadow 0 6px 16px rgba(181,8,57,.3)' });
  assert.match(hover, /\.btn:hover/);
  assert.match(hover, /background: #99062f/);
  assert.match(hover, /transform: translateY\(-2px\)/);
  assert.match(hover, /box-shadow: 0 6px 16px rgba\(181,8,57,\.3\)/);
  assert.match(hover, /transition-duration: 160ms/);

  const disabled = cssgen.stateCSS({ state: 'disabled', change: 'fill #f4eef0, ink at 40% opacity, no shadow, cursor not-allowed' });
  assert.match(disabled, /opacity: 0\.4/, '40% became 40');
  assert.match(disabled, /cursor: not-allowed/);
  assert.match(disabled, /box-shadow: none/);

  // A change CSS cannot express is reported, never silently dropped.
  const loading = cssgen.stateCSS({ state: 'loading', change: 'label swaps to a spinner, width locked' });
  assert.match(loading, /not expressible in CSS alone/);
  // An unknown state name is not invented into a selector.
  assert.strictEqual(cssgen.stateCSS({ state: 'wobbling', change: 'fill #000' }), '');
});

test('the rest state cannot repaint the other variants', () => {
  const aspects = {
    cta: { anatomy: { height_px: 52, radius_px: 0, padding: '0 26px' },
      states: [{ state: 'rest', change: 'fill #bc1f48' }, { state: 'hover', change: 'fill #99062f', ms: 160 }] },
    buttons: { variants: [
      { variant: 'primary', appearance: '#b50839 fill, #ffffff label, radius 0' },
      { variant: 'secondary', appearance: 'transparent fill, 1.5px #b50839 stroke, #b50839 label' }], sizes: [] },
    aesthetics: { roles: [{ token: 'accent', value: '#b50839' }] }
  };
  const css = cssgen.buttonCSS(aspects, cssgen.rolesOf(aspects));
  // `rest` is a description of the base, so it must come BEFORE the variants —
  // emitted after them it had equal specificity and repainted every one.
  assert.ok(css.indexOf('#bc1f48') < css.indexOf('.btn--secondary'),
    'the rest state is emitted after the variants and will override them');
  assert.match(css, /\.btn--secondary \{[^}]*background: transparent/);
});

test('the type ramp binds each element to its own step', () => {
  const aspects = { type: { steps: [
    { token: 'numeral-hero', px: 260, weight: 300 },
    { token: 'numeral-stat', px: 96, weight: 300 },
    { token: 'heading', px: 40, weight: 700 },
    { token: 'body', px: 18, weight: 400 },
    { token: 'caption', px: 14, weight: 500 }] } };
  const bound = cssgen.bindRamp(aspects);
  // Both tokens contain "numeral"; taking the first match put the 260px hero
  // figure in every statistic and overflowed the grid by 270px.
  const statRule = /\.stat b \{\s*font-size: var\(--type-([\w-]+)\)/.exec(bound);
  assert.ok(statRule, 'the stat figure is not bound to the ramp');
  assert.strictEqual(statRule[1], 'numeral-stat');
  assert.match(bound, /h1[^{]*\{\s*font-size: var\(--type-numeral-hero\)/);
  assert.match(bound, /--stat-size: var\(--type-numeral-stat\)/);
});

test('the scales that were specified are actually emitted', () => {
  const tokens = cssgen.scaleTokens({
    rhythm: { steps: [4, 8, 16, 24], spaceTokens: [] },
    aesthetics: { depth: { radius_scale_px: [0, 4, 8, 999], elevation: [{ level: 1, shadow: '0 1px 2px #0001' }] } },
    type: { steps: [{ token: 'body', px: 18, weight: 400 }] }
  }).join('\n');
  assert.match(tokens, /--space-1: 4px/);
  assert.match(tokens, /--space-4: 24px/);
  assert.match(tokens, /--radius-3: 999px/);
  assert.match(tokens, /--elev-1: 0 1px 2px #0001/);
  assert.match(tokens, /--type-body: 18px/);
});

/* ===========================================================================
   The build specification — the pipeline input.
   =========================================================================== */
const buildspec = require('../lib/buildspec');

test('the specification resolves every value and says where each came from', () => {
  const doc = fixtureDoc();
  const spec = buildspec.build(doc);
  assert.ok(spec.counts.values > 10, 'the specification is empty');
  // Every value carries the selector and property it governs — that is what
  // makes the rendered page checkable against it.
  for (const v of spec.values) {
    assert.ok(v.path && v.value, `a value with no path or value: ${JSON.stringify(v)}`);
    assert.ok(v.from, `${v.path} does not say where it came from`);
  }
  // Nothing is defaulted silently: a resolution is always recorded with a reason.
  for (const r of spec.resolutions) assert.ok(r.reason && r.reason.length > 10, `${r.path} was resolved without a reason`);
  assert.strictEqual(spec.values.filter(v => v.resolved).length, spec.resolutions.length);
});

test('a parenthetical note is not part of a padding shorthand', () => {
  const doc = fixtureDoc();
  doc.system.aspects.cta.anatomy.padding = '0 26px 0 28px (2px optical left bias for the arrow)';
  const spec = buildspec.build(doc);
  assert.strictEqual(spec.components.button.anatomy.padX, 28, 'the note was read as the padding');
});

test('the specification states the effective radius, not the one that lost', () => {
  const doc = fixtureDoc();
  doc.system.aspects.cta.anatomy.radius_px = 10;
  doc.system.aspects.cta.anatomy.radius = 10;
  doc.system.aspects.buttons.variants = [
    { variant: 'primary', appearance: '#b50839 fill, #ffffff label, radius 0' },
    { variant: 'secondary', appearance: 'transparent fill, 1.5px #b50839 stroke, #b50839 label' }];
  const spec = buildspec.build(doc);
  // Two chosen options disagreed. The disagreement is surfaced…
  assert.ok(spec.conflicts.length, 'the conflict between the two options was not reported');
  const c = spec.conflicts.find(x => /radius/.test(x.property));
  assert.ok(c && c.why && c.values.length === 2);
  // …and the value the spec publishes is the one that actually renders.
  assert.strictEqual(spec.components.button.anatomy.radius, 0);
  const published = spec.values.find(v => v.path === 'button.radius');
  assert.strictEqual(published.value, '0px');
});

test('leading comes from the rhythm option before anything is resolved', () => {
  const doc = fixtureDoc();
  doc.system.aspects.rhythm.leading = [{ role: 'display', lineHeight: 1.04, why: 'big type needs tight leading' },
    { role: 'body', lineHeight: 1.62, why: '' }];
  doc.system.aspects.type.steps = [
    { token: 'display-1', px: 76, weight: 600 },
    { token: 'body', px: 17, weight: 400 }];
  const spec = buildspec.build(doc);
  const display = spec.system.type.ramp.find(r => r.token === 'display-1');
  assert.strictEqual(display.lineHeight, 1.04, 'the typographer’s step ignored the editorial designer’s leading');
  assert.match(display.lineHeightFrom, /rhythm option/);
  assert.ok(!spec.resolutions.some(r => /display-1\.line-height/.test(r.path)),
    'a value the user chose was recorded as resolved');
});

test('the CSS is a transcription of the specification, not a second derivation', () => {
  const doc = fixtureDoc();
  doc.system.aspects.cta.anatomy.radius = 10;
  doc.system.aspects.buttons.variants = [{ variant: 'primary', appearance: '#b50839 fill, #ffffff label, radius 0' }];
  doc.spec = buildspec.build(doc);
  const css = cssgen.buttonCSSFromSpec(doc.spec, cssgen.rolesOf(doc.system.aspects));
  assert.match(css, /--btn-radius: 0px/, 'the CSS used a value the specification does not publish');
  assert.match(css, /--btn-pad-x: \d+px/);
  // And the whole stylesheet goes through the same path.
  const files = sitegen.files(doc);
  const components = files.find(f => f.name === 'css/components.css').data;
  assert.match(components, /--btn-radius: 0px/);
});

/* ===========================================================================
   The Build Engineer — what it is allowed to write back.
   =========================================================================== */
const engineerLib = require('../lib/engineer');
const builderLib = require('../lib/builder');

test('the engineer may only write the files it was asked for', () => {
  const reply = [
    '===FILE: css/base.css===',
    ':root { --a: 1 }',
    'body { margin: 0; padding: 0; font: 16px/1.5 system-ui; color: #111; }',
    '===END===',
    '===FILE: ../../../etc/passwd===', 'root:x:0:0', '===END===',
    '===FILE: /tmp/evil.css===', 'body{}', '===END===',
    '===FILE: img/hero.jpg===', 'not a real jpeg', '===END===',
    '===FILE: css/stub.css===', '/* TODO: rest of the styles here */', '===END==='
  ].join('\n');
  const { files, rejected } = engineerLib.parseFiles(reply, { allow: /^(css\/[\w.-]+\.css|NOTES\.md)$/ });
  assert.deepStrictEqual(files.map(f => f.name), ['css/base.css']);
  const why = Object.fromEntries(rejected.map(r => [r.name, r.why]));
  // Judged exactly as written — tidying the path first is how an absolute one
  // sneaks past the check meant to catch it.
  assert.match(why['../../../etc/passwd'], /outside/);
  assert.match(why['/tmp/evil.css'], /outside/);
  // The licensed photography is never overwritten by the engineer.
  assert.match(why['img/hero.jpg'], /outside/);
  // A file that is a promise of a file is not a file.
  assert.match(why['css/stub.css'], /placeholder|empty/);
});

test('a fenced reply still yields the file', () => {
  const reply = '===FILE: css/a.css===\n```css\nbody { margin: 0; padding: 0; color: #111; font-size: 16px }\n```\n===END===';
  const { files } = engineerLib.parseFiles(reply, { allow: /^css\/.+\.css$/ });
  assert.strictEqual(files.length, 1);
  assert.ok(!files[0].contents.includes('```'), 'the code fence survived into the file');
  assert.match(files[0].contents, /^body \{/);
});

test('the verdict on the engineered build is a comparison, not an adjective', () => {
  const before = { errors: 3, warnings: 5, fidelity: { diverged: 2 } };
  const better = builderLib.compare(before, { errors: 0, warnings: 1, fidelity: { diverged: 0 }, clean: false });
  assert.ok(!better.worse);
  assert.match(better.line, /3 → 0 errors/);
  assert.match(better.line, /better/);
  assert.deepStrictEqual(better.deltas, { errors: -3, warnings: -4, divergences: -2 });

  const worse = builderLib.compare(before, { errors: 4, warnings: 5, fidelity: { diverged: 2 }, clean: false });
  assert.ok(worse.worse, 'a regression was not called a regression');
  assert.match(worse.line, /still there and unchanged/);

  // A divergence that appears is a regression even when the error count falls.
  const mixed = builderLib.compare(before, { errors: 0, warnings: 0, fidelity: { diverged: 5 }, clean: true });
  assert.ok(mixed.worse, 'drifting from the specification was not treated as a regression');
});

/* ===========================================================================
   The handover — the folder has to describe itself, not the whole study.
   =========================================================================== */
const handover = require('../lib/handover');

test('the brief fixes the choices and says the folder is not to be redesigned', () => {
  const doc = { brand: { name: 'Fourth Dimension' }, counts: { pages: 17, sections: 95 } };
  const spec = { values: [], conflicts: [], chosen: [
    { aspect: 'type', ref: 'O2', name: 'The Numeral System', oneLiner: 'Oversized Archivo numerals.' },
    { aspect: 'cta', ref: 'O1', name: 'One Crimson Arrow', oneLiner: 'A single crimson pill.' }
  ] };
  const md = handover.claudeMd(doc, spec, { issues: [], widths: [390, 768, 1440] });

  // The one line that has to survive the handover.
  assert.match(md, /\*\*Do not redesign it\.\*\*/);
  // Each decision arrives in the client's own words, under the aspect it settles.
  assert.match(md, /\*\*type\*\* — O2 The Numeral System/);
  assert.match(md, /\*\*cta\*\* — O1 One Crimson Arrow/);
  // No build step to discover: the folder opens in a browser.
  assert.match(md, /no server, no build step/);
  // Nothing outstanding must never be reported as something to fix first.
  assert.match(md, /\*\*It passes every check\.\*\*/);
  assert.ok(!/Fix them first/.test(md), 'a clean report asked for fixes');
});

test('a one-page export does not introduce itself as a seventeen-page site', () => {
  const one = handover.openingPrompt({ brand: { name: 'Fourth Dimension', what: 'agency' }, counts: { pages: 1 } });
  const all = handover.openingPrompt({ brand: { name: 'Fourth Dimension', what: 'agency' }, counts: { pages: 17 } });
  assert.match(one, /\b1-page\b/);
  assert.ok(!/17-page/.test(one), 'a single page claimed to be seventeen');
  assert.match(all, /\b17-page\b/);
  // Responsiveness is stated as a range, not as three fixed widths.
  assert.match(all, /320px to 2560px/);
});

test('a brand with no website is designed from what it supplied, and not scored', () => {
  const E = require('../lib/evidence');
  const site = { client: { brand: 'Nuvo', category: 'boutique hotels', url: '', font_family: 'Canela', competitors: [] },
    brand: { pages: [], mobile: [] }, competitors: [], guideline: { text: 'Use Canela for display.', fonts: [{ name: 'Canela' }], colours: [{ hex: '#1f3a2e' }], rules: ['Never set body below 16px'] },
    refs: { corpus: [{ id: 1, url: 'https://ref.example', host: 'ref.example', class: 'award', why: 'SOTD', score: 9 }], measured: [] }, scope: [] };
  for (const k of ASPECT_KEYS) {
    const ev = E[k](site, '.');
    assert.strictEqual(ev.score, null, `${k} must not score a site that does not exist`);
    const text = ev.facts.list.map(f => f.text).join('\n');
    assert.match(text, /NO WEBSITE/, `${k} says there is no site`);
    assert.match(text, /Canela/, `${k} carries the guideline`);
    assert.doesNotMatch(text, /CSS grids in use: 0|0 of 0/, `${k} states nothing about an empty site`);
    // The supplied facts are real E-ids, so an option anchored to them survives.
    const out = verify(k, { options: [{ ref: 'O1', spec: { a: 1 }, evidence_refs: ['E1', 'R1'] }] }, ev);
    assert.strictEqual(out.options.length, 1, `${k} keeps an option cited to supplied facts`);
  }
  // The Site Architect plans the site from scratch instead of from "0 measured pages".
  const arch = E.architect(site, '.').facts.list.map(f => f.text).join('\n');
  assert.match(arch, /NO WEBSITE yet/);
  assert.match(arch, /from scratch/);
  assert.doesNotMatch(arch, /Plan only from the 0 pages/);
  // A measured site is untouched by the no-site path.
  assert.strictEqual(E.noSite({ brand: { pages: [{ url: 'https://x.com/', collect: { doc: {} } }] } }), false);
});
