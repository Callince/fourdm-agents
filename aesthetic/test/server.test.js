// The server's contract: what it refuses, and what it promises.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-srv-'));
process.env.AP_DATA_DIR = DIR;
process.env.PORT = '0';
const { start } = require('../server');

let server, base;
test.before(async () => {
  server = start();
  await new Promise(r => server.listening ? r() : server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { try { server.close(); } catch { /* closed */ } fs.rmSync(DIR, { recursive: true, force: true }); });

const get = async p => { const r = await fetch(base + p); return { status: r.status, body: await r.json().catch(() => null) }; };
const post = async (p, body) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('health and readiness answer', async () => {
  const h = await get('/api/health');
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.body.app, 'Aesthetic+');
  const r = await get('/api/ready');
  assert.ok([200, 503].includes(r.status));
  assert.ok('harness' in r.body.checks && 'scrapy' in r.body.checks);
});

test('state describes the six aspects and the whole roster', async () => {
  const s = await get('/api/state');
  assert.strictEqual(s.status, 200);
  assert.deepStrictEqual(s.body.aspects, ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics']);
  // Ten in a run's scope, plus the three that run on demand from the Design
  // Visualiser: the Site Architect and the two that art-direct the build.
  assert.strictEqual(s.body.agents.length, 14);
  for (const k of ['architect', 'visualdirector', 'visualcopy', 'engineer']) {
    assert.ok(s.body.agents.some(a => a.key === k), `${k} is missing from the roster`);
  }
  assert.ok(s.body.agents.every(a => a.model && a.provider));
  // The brief names DeepSeek for the architect, and the default honours it
  // while the catalogue still carries one.
  const arch = s.body.agents.find(a => a.key === 'architect');
  assert.ok(/deepseek/i.test(arch.model) || arch.provider === 'anthropic', `architect is on ${arch.model}`);
  // The build is art-directed by the two models the brief names.
  const copy = s.body.agents.find(a => a.key === 'visualcopy');
  assert.match(copy.model, /kimi k3/i);
  const dir = s.body.agents.find(a => a.key === 'visualdirector');
  // Opus 5.5 when there is an Anthropic key; without one it degrades to the
  // best open-weight model for the job rather than failing.
  assert.ok(/opus 5\.5/i.test(dir.model) || dir.provider === 'openrouter', `director is on ${dir.model}`);
});

test('a study is refused without the things it cannot work without', async () => {
  assert.strictEqual((await post('/api/runs', {})).status, 400);
  assert.match((await post('/api/runs', { brand: { brand: '' } })).body.error, /Brand name/);
  assert.match((await post('/api/runs', { brand: { brand: 'X', url: 'not a url' } })).body.error, /valid brand URL/);
  const noScope = await post('/api/runs', { brand: { brand: 'X', url: 'https://example.com' }, scope: [] });
  assert.match(noScope.body.error, /at least one of the six aspects/);
  // No URL at all is a brand without a website, not an error: it gets past the
  // URL check and is stopped only by the next thing missing (the scope).
  const noSite = await post('/api/runs', { brand: { brand: 'X', url: '' }, scope: [] });
  assert.match(noSite.body.error, /at least one of the six aspects/);
});

test('private addresses are refused unless deliberately allowed', async () => {
  // A bare "localhost" is rejected earlier, by the URL validator (no dot in the
  // host); an address that LOOKS public until it is resolved is what the SSRF
  // guard is actually for.
  const r = await post('/api/runs', { brand: { brand: 'X', url: 'http://127.0.0.1:9999' }, scope: ['type'] });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /private or internal/);
  const bare = await post('/api/runs', { brand: { brand: 'X', url: 'http://localhost:9999' }, scope: ['type'] });
  assert.match(bare.body.error, /valid brand URL/);
});

test('a key of the wrong shape is refused before anything is saved', async () => {
  const r = await post('/api/settings', { openrouter_key: 'AIzaSyD-not-an-openrouter-key-000000' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /Google API key/);
  assert.strictEqual(r.body.saved, false);
  // The same value in two boxes means one of them holds the wrong key.
  const dupe = await post('/api/settings', { openrouter_key: 'sk-or-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaa', anthropic_key: 'sk-or-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  assert.strictEqual(dupe.status, 400);
});

test('the model panel offers seven per provider and rejects a mismatch', async () => {
  const m = await get('/api/models');
  assert.strictEqual(m.status, 200);
  const type = m.body.agents.find(a => a.key === 'type');
  assert.ok(type.rosters.openrouter.length <= 7 && type.rosters.openrouter.length > 0);
  const bad = await post('/api/models', { agent: 'type', model: 'not/a-real-model' });
  assert.strictEqual(bad.status, 400);
});

test('a retried submission does not start the study twice', async () => {
  // The interface retries a lost request on purpose. A POST whose RESPONSE was
  // lost has already created the study, so the retry must be answered with the
  // study that exists rather than starting — and billing for — a second one.
  const key = 'test-key-' + Date.now();
  const body = {
    idempotencyKey: key,
    brand: { brand: 'Idem', category: 'testing', url: 'https://example.com' },
    scope: ['type']
  };
  const first = await post('/api/runs', body);
  // It may be refused for a reason unrelated to this (no key configured in the
  // test environment); only the deduplication is under test here.
  if (first.status !== 200) { assert.ok(first.body.error); return; }
  const second = await post('/api/runs', body);
  assert.strictEqual(second.status, 200);
  assert.strictEqual(second.body.id, first.body.id, 'the same key must return the same study');
  assert.strictEqual(second.body.deduplicated, true);
  // A different key is a different submission.
  const third = await post('/api/runs', { ...body, idempotencyKey: key + '-b' });
  if (third.status === 200) assert.notStrictEqual(third.body.id, first.body.id);
});

test('stop and restart are guarded, and restart is not resume', async () => {
  // Both must exist for every study, and they must be different things.
  assert.strictEqual((await post('/api/runs/999/restart', {})).status, 404);
  assert.strictEqual((await post('/api/runs/999/resume', {})).status, 404);
  assert.strictEqual((await post('/api/runs/999/stop', {})).status, 200);   // stopping nothing is not an error
  const fs2 = require('fs');
  const pipe = fs2.readFileSync(require('path').join(__dirname, '..', 'lib', 'pipeline.js'), 'utf8');
  // Restart clears what the previous attempt produced; Resume must not.
  assert.match(pipe, /async function restart/);
  assert.match(pipe, /results\.upsert\(runId, r\.agent, \{ status: 'pending'/, 'restart must clear the results');
  assert.match(pipe, /optionsDb\.replace\(runId, key, \[\]\)/, 'restart must clear the options');
  const restartBody = pipe.slice(pipe.indexOf('async function restart'), pipe.indexOf('module.exports'));
  assert.ok(!/rerunAgent/.test(restartBody), 'restart runs the whole pipeline, not individual agents');
  const resumeBody = pipe.slice(pipe.indexOf('async function resume'), pipe.indexOf('async function restart') > 0 ? pipe.indexOf('/* Start the whole study again') : pipe.length);
  assert.ok(!/upsert\(runId, r\.agent, \{ status: 'pending'/.test(resumeBody), 'resume must not clear anything');
});

test('unknown routes and files outside public are refused', async () => {
  assert.strictEqual((await get('/api/nope')).status, 404);
  const r = await fetch(base + '/../db.js');
  assert.ok([403, 404].includes(r.status));
});

test('the reference corpus is addressable by category', async () => {
  const r = await get('/api/refs?category=Premium%20Furniture');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.category, 'premium furniture');   // normalised
  assert.ok(Array.isArray(r.body.refs));
});

/* ===========================================================================
   Choosing, the picks, and the build routes.
   =========================================================================== */
const db = require('../db');

const seed = () => {
  const brandId = db.brands.create({ brand: 'Seed Co', category: 'testing', url: 'https://seed.example/', competitors: [] });
  const runId = db.runs.create(brandId, ['type', 'cta'], {});
  db.results.upsert(runId, 'type', { status: 'done', data: { recommendation: { option: 'O2' }, options: [] } });
  db.options.replace(runId, 'type', [
    { ref: 'O1', name: 'First', spec: { families: [{ role: 'body', family: 'Inter' }] } },
    { ref: 'O2', name: 'Second', spec: { families: [{ role: 'body', family: 'Georgia' }] } }]);
  db.options.replace(runId, 'cta', [{ ref: 'O1', name: 'Only', spec: { anatomy: { height_px: 52 } } }]);
  return { runId, ids: db.options.forRun(runId) };
};

test('choosing an option is exclusive within its aspect, and clicking it again clears it', async () => {
  const { runId, ids } = seed();
  const [a, b] = ids.filter(o => o.agent === 'type');
  let r = await post(`/api/options/${a.id}/select`, { toggle: true });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.chosen, true);
  r = await post(`/api/options/${b.id}/select`, { toggle: true });
  assert.strictEqual(r.body.chosen, true);
  const rows = db.options.forAgent(runId, 'type');
  assert.deepStrictEqual(rows.map(o => !!o.chosen), [false, true], 'two options in one aspect are both chosen');
  // Pressing the chosen one again clears the aspect rather than re-choosing it.
  r = await post(`/api/options/${b.id}/select`, { toggle: true });
  assert.strictEqual(r.body.chosen, false);
  assert.strictEqual(db.options.chosenFor(runId).length, 0);
  assert.strictEqual((await post('/api/options/999999/select', {})).status, 404);
});

test('every way of choosing keeps one option per aspect, and a stale clear clears nothing else', async () => {
  const { runId, ids } = seed();
  const [a, b] = ids.filter(o => o.agent === 'type');
  // The option sheet used the older /choose route, which marked without
  // unmarking — two typography systems chosen at once.
  await post(`/api/options/${a.id}/choose`, { chosen: true });
  await post(`/api/options/${b.id}/choose`, { chosen: true });
  assert.deepStrictEqual(db.options.forAgent(runId, 'type').map(o => !!o.chosen), [false, true]);
  // An explicit "not chosen" for an option that is not the chosen one (a
  // retried request, an old tab) must not wipe the choice that stands.
  await post(`/api/options/${a.id}/select`, { chosen: false });
  await post(`/api/options/${a.id}/choose`, { chosen: false });
  assert.deepStrictEqual(db.options.forAgent(runId, 'type').map(o => !!o.chosen), [false, true]);
  // The explicit desired state is idempotent, which is what makes a retry safe.
  await post(`/api/options/${b.id}/select`, { chosen: true });
  await post(`/api/options/${b.id}/select`, { chosen: true });
  assert.strictEqual(db.options.chosenFor(runId).length, 1);
  assert.strictEqual((await post('/api/options/999999/choose', {})).status, 404);
});

test('loading the app never reads the other apps\' databases', async () => {
  const s = await get('/api/state');
  // null means "not looked yet" — the scan happens on the Import button only.
  assert.strictEqual(s.body.siblings, null);
});

test('the visualiser answers with the chosen system, the audit and what was built', async () => {
  const { runId, ids } = seed();
  await post(`/api/options/${ids.find(o => o.agent === 'type' && o.ref === 'O1').id}/select`, { toggle: true });
  const r = await get(`/api/runs/${runId}/visualiser`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.aspects.length, 6);
  const type = r.body.aspects.find(a => a.key === 'type');
  assert.strictEqual(type.options.filter(o => o.chosen).length, 1);
  // An aspect with no choice falls back to the agent's recommendation, and says so.
  assert.ok(r.body.doc, 'no design document');
  assert.ok(r.body.architectModel.model, 'the architect has no model');
  assert.ok(Array.isArray(r.body.audit));
  // Nothing is ticked yet, so the build must refuse rather than produce an empty
  // site. `direct: false` keeps the test off the model providers.
  const build = await post(`/api/runs/${runId}/build`, { kind: 'site', direct: false });
  assert.strictEqual(build.status, 400);
  assert.match(build.body.error, /No pages are selected/);
  assert.strictEqual((await get('/api/runs/999999/visualiser')).status, 404);
});

test('picks round-trip and survive', async () => {
  const { runId } = seed();
  let r = await post(`/api/runs/${runId}/picks`, { picks: [
    { page: 'home', section: 'hero', on: true }, { page: 'home', section: 'proof', on: false }, { page: 'home', on: true }] });
  assert.strictEqual(r.status, 200);
  r = await get(`/api/runs/${runId}/picks`);
  assert.strictEqual(r.body['home::hero'].on, true);
  assert.strictEqual(r.body['home::proof'].on, false);
  assert.strictEqual(r.body['home::'].on, true);
  // One pick at a time is the UI's path and must work too.
  await post(`/api/runs/${runId}/picks`, { page: 'home', section: 'proof', on: true });
  assert.strictEqual((await get(`/api/runs/${runId}/picks`)).body['home::proof'].on, true);
});

test('the architect refuses a study with no stored measurements rather than inventing one', async () => {
  const { runId } = seed();
  const r = await post(`/api/runs/${runId}/architecture`, {});
  assert.strictEqual(r.status, 409);
  assert.match(r.body.error, /no stored measurements/);
});

test('the Figma plugin downloads, and the payload route answers the plugin iframe', async () => {
  const z = await fetch(base + '/api/figma/plugin.zip');
  assert.strictEqual(z.status, 200);
  const buf = Buffer.from(await z.arrayBuffer());
  assert.strictEqual(buf.slice(0, 2).toString(), 'PK', 'that is not a zip');
  assert.ok(buf.includes('manifest.json') && buf.includes('code.js'), 'the plugin is missing its files');
  // The plugin runs at a null origin, so this route — and only this one — is CORS-open.
  const { runId } = seed();
  const f = await fetch(base + `/api/runs/${runId}/figma.json`);
  assert.strictEqual(f.headers.get('access-control-allow-origin'), '*');
  const pre = await fetch(base + `/api/runs/${runId}/figma.json`, { method: 'OPTIONS' });
  assert.strictEqual(pre.status, 204);
  const other = await fetch(base + '/api/state');
  assert.strictEqual(other.headers.get('access-control-allow-origin'), null, 'the API is open cross-origin');
});

test('a page of a site that was never built is a clear refusal, not a blank page', async () => {
  const { runId } = seed();
  const r = await fetch(base + `/api/runs/${runId}/site/index.html`);
  assert.strictEqual(r.status, 404);
  assert.match((await r.json()).error, /has not been built yet/);
  // The design PDF is no longer a build; the final specification is written by the website build.
  assert.strictEqual((await fetch(base + `/api/runs/${runId}/design.pdf`)).status, 404);
  const spec = await fetch(base + `/api/runs/${runId}/final-spec.pdf`);
  assert.strictEqual(spec.status, 404);
  assert.match((await spec.json()).error, /written when the website is built/);
  const pdf = await post(`/api/runs/${runId}/build`, { kind: 'pdf' });
  assert.strictEqual(pdf.status, 400, 'the removed PDF build is still accepted');
});

test('art direction is refused on a study with nothing measured', async () => {
  const { runId } = seed();
  const r = await post(`/api/runs/${runId}/art-direct`, {});
  assert.strictEqual(r.status, 409);
  assert.match(r.body.error, /no stored measurements/);
  assert.strictEqual((await post('/api/runs/999999/art-direct', {})).status, 404);
});

test('the visualiser reports the render stage even before it has run', async () => {
  const { runId } = seed();
  const r = await get(`/api/runs/${runId}/visualiser`);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.render, 'no render block');
  assert.strictEqual(r.body.render.plan, null);
  // The screen can tell the user why a build would art-direct itself first.
  assert.strictEqual(r.body.render.state.current, false);
  assert.match(r.body.render.state.why, /art-directed/);
  const keys = r.body.render.agents.map(a => a.key).sort();
  assert.deepStrictEqual(keys, ['visualcopy', 'visualdirector']);
  assert.ok(r.body.render.agents.every(a => a.model && a.provider));
  assert.strictEqual(r.body.doc.ready.directed, false);
});

test('the handover folder can never be written outside websites_devp', () => {
  const builder = require('../lib/builder');
  const path = require('path');
  const base = path.resolve(builder.WEBSITES_DIR);
  for (const name of ['../../etc', '..', '/', 'Fourth Dimension', 'a/../../b', '~', 'C:\\Windows', '']) {
    const brandId = db.brands.create({ brand: name, category: '', url: 'https://x.example/', competitors: [] });
    const runId = db.runs.create(brandId, [], {});
    const dir = builder.exportFolder(runId);
    assert.ok(dir.startsWith(base + path.sep), `"${name}" escaped to ${dir}`);
    // And it is still distinguishable — the study id is always part of it.
    assert.ok(dir.endsWith(`-${runId}`), `"${name}" produced ${dir}`);
  }
});

test('nothing is handed over until something has been built', async () => {
  const { runId } = seed();
  const r = await post(`/api/runs/${runId}/export`, {});
  assert.strictEqual(r.status, 409);
  assert.match(r.body.error, /no engineered build/i);
  assert.strictEqual((await post('/api/runs/999999/export', {})).status, 404);
});

/* ===========================================================================
   Push to Figma — the live link between the app and the plugin.
   =========================================================================== */
const seedBuildable = () => {
  const { runId } = seed();
  db.results.upsert(runId, 'architect', { status: 'done', data: { architecture: {
    site_type: 'shop',
    pages: [
      { key: 'home', name: 'Home', url: '/', status: 'existing', sections: [
        { key: 'hero', name: 'Hero', purpose: 'State the proposition', content: 'The best ghee in your kitchen', order: 1, pattern: 'split hero', links_to: ['contact'] },
        { key: 'story', name: 'Our story', purpose: 'A narrative', content: 'Since 1932.', order: 2, pattern: 'split' }] },
      { key: 'contact', name: 'Contact', url: '/contact', status: 'new', sections: [
        { key: 'form', name: 'Tell us', purpose: 'Capture', content: '(new copy needed)', order: 1, pattern: 'contact form' }] }],
    navigation: { primary: [{ label: 'Home', page_key: 'home' }, { label: 'Contact', page_key: 'contact' }] } } } });
  // One licensed photograph on disk, as lib/images.js leaves it.
  const img = path.join(db.runs.dir(runId), 'design', 'img');
  fs.mkdirSync(img, { recursive: true });
  fs.writeFileSync(path.join(img, 'home-hero.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]));
  fs.writeFileSync(path.join(img, 'credits.json'), JSON.stringify({ images: {
    'home/hero': { file: 'img/home-hero.jpg', alt: 'A jar of ghee', title: 'Jar', creator: 'A. Person', licence: 'by', licenceName: 'CC BY' },
    'home/story': { file: 'img/missing.jpg', alt: 'Not on disk', licence: 'cc0', licenceName: 'CC0' } } }));
  return runId;
};

test('the plugin zip is stamped with this install’s pairing key and address', async () => {
  const { body: st } = await get('/api/figma/link-status');
  assert.match(st.code, /^[0-9a-f]{48}$/);
  const z = Buffer.from(await (await fetch(base + '/api/figma/plugin.zip', { headers: { Host: 'localhost:4970' } })).arrayBuffer());
  // The zip is stored (not deflated), so the stamped text is searchable.
  assert.ok(z.includes(st.code), 'the pairing key is not in the plugin');
  assert.ok(!z.includes('__AP_LINK_KEY__'), 'the placeholder was not replaced');
  assert.ok(z.includes('"documentAccess": "dynamic-page"'), 'the manifest is not on dynamic page access');
});

test('the plugin routes refuse anyone without the pairing key, and answer the preflight', async () => {
  const pre = await fetch(base + '/api/figma/link/hello', { method: 'OPTIONS' });
  assert.strictEqual(pre.status, 204);
  await pre.arrayBuffer();
  assert.strictEqual(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers'), /X-AP-Link/);
  const no = await fetch(base + '/api/figma/link/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(no.status, 401);
  await no.arrayBuffer();
  const wrong = await fetch(base + '/api/figma/link/hello', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AP-Link': 'f'.repeat(48) }, body: '{}' });
  assert.strictEqual(wrong.status, 401);
  await wrong.arrayBuffer();
});

test('a push is queued, picked up by the plugin, built with its photographs, and reported back', async () => {
  const runId = seedBuildable();
  const { body: st } = await get('/api/figma/link-status');
  const K = st.code;
  const link = async (p, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(base + p, { method, headers: { 'X-AP-Link': K, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = (r.headers.get('content-type') || '').includes('json');
    // Always read the body: an unread response holds its socket open and the
    // server can then never close at the end of the run.
    const parsed = json ? await r.json() : (await r.arrayBuffer(), null);
    return { status: r.status, headers: r.headers, body: parsed };
  };

  // Nothing is connected yet, so the app says the push is waiting for the plugin.
  let s = await get(`/api/figma/link-status?run=${runId}`);
  assert.strictEqual(s.body.plugin.connected, false);
  const pushed = await post('/api/figma/push', { run: runId });
  assert.strictEqual(pushed.status, 200);
  assert.strictEqual(pushed.body.push.status, 'waiting');
  // Pressing it twice must not build twice.
  const again = await post('/api/figma/push', { run: runId });
  assert.strictEqual(again.body.push.id, pushed.body.push.id);

  // The plugin checks in, says which file it is in, and is handed the push.
  const hello = await link('/api/figma/link/hello', { file: { name: 'Nambisan — design', key: 'AbC123xyz' }, version: '2.0', user: 'Designer', wantStudies: true });
  assert.strictEqual(hello.status, 200);
  assert.strictEqual(hello.body.push.id, pushed.body.push.id);
  assert.strictEqual(hello.headers.get('access-control-allow-origin'), '*');
  s = await get(`/api/figma/link-status?run=${runId}`);
  assert.strictEqual(s.body.plugin.connected, true);
  assert.strictEqual(s.body.plugin.file.name, 'Nambisan — design');

  // The payload carries the photograph that exists — and not the one that does not.
  const pay = await link(`/api/figma/link/push/${pushed.body.push.id}/payload`);
  assert.strictEqual(pay.status, 200);
  assert.strictEqual(pay.body.version, 4);
  assert.deepStrictEqual(pay.body.assets, ['img/home-hero.jpg']);
  const flat = JSON.stringify(pay.body.pages);
  assert.ok(flat.includes('"image":"img/home-hero.jpg"'), 'the hero plate does not carry its photograph');
  assert.ok(flat.includes('"credit":"Jar by A. Person · CC BY"'), 'the photograph lost its credit');
  assert.strictEqual(pay.body.push.replace, true);
  s = await get(`/api/figma/link-status?run=${runId}`);
  assert.strictEqual(s.body.pushes[0].status, 'building');

  // The picture is served to the plugin as bytes; nothing outside img/ is.
  const pic = await link(`/api/figma/link/asset/${runId}/img/home-hero.jpg`);
  assert.strictEqual(pic.status, 200);
  assert.strictEqual(pic.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual((await link(`/api/figma/link/asset/${runId}/img/..%2F..%2Fsite.json`)).status, 404);
  assert.strictEqual((await link(`/api/figma/link/asset/${runId}/credits.json`)).status, 404);

  // Progress streams into the app; the result comes back with links into the file.
  await link(`/api/figma/link/push/${pushed.body.push.id}/progress`, { lines: [{ text: 'Built <b>Home — Desktop</b>' }, { text: 'Wired 4 links.' }] });
  s = await get(`/api/figma/link-status?run=${runId}`);
  assert.deepStrictEqual(s.body.pushes[0].log.map(l => l.text), ['Built Home — Desktop', 'Wired 4 links.'], 'markup reached the app log');
  const done = await link(`/api/figma/link/push/${pushed.body.push.id}/done`, { ok: true, text: '4 frames across 2 pages, 4 links wired, 1 photos.',
    file: { name: 'Nambisan — design', key: 'AbC123xyz' }, pages: [{ key: 'home', name: 'Home', nodeId: '12:34' }], counts: { frames: 4 } });
  assert.strictEqual(done.status, 200);
  s = await get(`/api/figma/link-status?run=${runId}`);
  const p = s.body.pushes[0];
  assert.strictEqual(p.status, 'done');
  assert.strictEqual(p.result.url, 'https://www.figma.com/design/AbC123xyz');
  assert.strictEqual(p.result.pages[0].url, 'https://www.figma.com/design/AbC123xyz?node-id=12-34');
  // Nothing is waiting any more, so the next check-in hands out nothing.
  assert.strictEqual((await link('/api/figma/link/hello', {})).body.push, null);
});

test('a push can be cancelled, and the plugin is told so', async () => {
  const runId = seedBuildable();
  const K = (await get('/api/figma/link-status')).body.code;
  const pushed = await post('/api/figma/push', { run: runId, pages: ['home'] });
  assert.deepStrictEqual(pushed.body.push.pages, ['home']);
  const del = await fetch(base + `/api/figma/push/${pushed.body.push.id}`, { method: 'DELETE' });
  assert.strictEqual(del.status, 200);
  await del.arrayBuffer();
  const pay = await fetch(base + `/api/figma/link/push/${pushed.body.push.id}/payload`, { headers: { 'X-AP-Link': K } });
  assert.strictEqual(pay.status, 409);
  await pay.arrayBuffer();
  assert.strictEqual((await post('/api/figma/push', { run: 999999 })).status, 404);
});

test('a new connection code disconnects the old one', async () => {
  const old = (await get('/api/figma/link-status')).body.code;
  const r = await post('/api/figma/link-key/rotate', {});
  assert.notStrictEqual(r.body.code, old);
  const h = await fetch(base + '/api/figma/link/hello', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AP-Link': old }, body: '{}' });
  assert.strictEqual(h.status, 401);
  await h.arrayBuffer();
});

/* ===========================================================================
   The user's own pages and sections, over and above the architect's plan.
   =========================================================================== */
test('a page is suggested its sections, added with the user\'s own, and joins the whole build', async () => {
  const runId = seedBuildable();
  // No model key in the test install, so the page-type library answers — and says so.
  const sug = await post(`/api/runs/${runId}/pages/suggest`, { name: 'Careers', purpose: 'hire bakers' });
  assert.strictEqual(sug.status, 200);
  assert.ok(sug.body.sections.length >= 5, 'too few suggestions');
  assert.ok(sug.body.sections.some(x => /open roles/i.test(x.name)));
  for (const x of sug.body.sections) assert.ok(x.pattern && x.purpose, `${x.name} is not buildable`);
  assert.strictEqual((await post(`/api/runs/${runId}/pages/suggest`, { name: '' })).status, 400);

  // Two suggestions plus one of the user's own.
  const add = await post(`/api/runs/${runId}/additions`, { page: { name: 'Careers', purpose: 'hire bakers' },
    sections: [...sug.body.sections.slice(0, 2), { name: 'Meet the bakers', purpose: 'Who you would work with', pattern: 'gallery' }] });
  assert.strictEqual(add.status, 200);
  assert.strictEqual(add.body.sections.length, 3);
  const page = add.body.page;

  // A section of the user's own on one of the ARCHITECT's pages.
  const more = await post(`/api/runs/${runId}/additions`, { pageKey: 'home', sections: [{ name: 'Awards', purpose: 'What we have won' }] });
  assert.strictEqual(more.status, 200);
  // Suggestions for an existing page leave out what it already has.
  const homeSug = await post(`/api/runs/${runId}/pages/suggest`, { page: 'home' });
  assert.ok(!homeSug.body.sections.some(x => /^our story$/i.test(x.name)), 'suggested a section the page already has');

  const v = await get(`/api/runs/${runId}/visualiser`);
  const pages = v.body.architect.architecture.pages;
  const careers = pages.find(p => p.key === page);
  assert.ok(careers && careers.source === 'user' && careers.sections.length === 3);
  assert.ok(pages.find(p => p.key === 'home').sections.some(sx => sx.name === 'Awards' && sx.source === 'user'));
  assert.ok(v.body.patterns && v.body.patterns.gallery, 'the UI is not given the pattern list');
  // It is in the design document every renderer reads, and in the navigation.
  assert.ok(v.body.doc.pages.some(p => p.key === page && p.source === 'user'), 'the new page is not in the design document');
  assert.ok(v.body.doc.nav.primary.some(n => n.page === page), 'the new page is not in the navigation');
  const payload = await get(`/api/runs/${runId}/figma.json`);
  assert.ok(payload.body.pages.some(p => p.name === 'Careers'), 'the Figma payload does not carry the new page');

  // Removing one of the user's own works; an architect section cannot be removed this way.
  const rmSec = await fetch(base + `/api/runs/${runId}/additions?page=home&section=${more.body.sections[0]}`, { method: 'DELETE' });
  assert.strictEqual(rmSec.status, 200);
  assert.strictEqual((await fetch(base + `/api/runs/${runId}/additions?page=home&section=hero`, { method: 'DELETE' })).status, 404);
  const rmPage = await fetch(base + `/api/runs/${runId}/additions?page=${page}`, { method: 'DELETE' });
  assert.strictEqual(rmPage.status, 200);
  const after = await get(`/api/runs/${runId}/visualiser`);
  assert.ok(!after.body.architect.architecture.pages.some(p => p.key === page));
  assert.ok(!after.body.doc.pages.some(p => p.key === page));
});

test('re-running the architect never erases the user\'s additions', async () => {
  const runId = seedBuildable();
  const add = await post(`/api/runs/${runId}/additions`, { page: { name: 'Events' }, sections: [{ name: 'Agenda', pattern: 'timeline' }] });
  // A fresh architect result replaces the stored plan wholesale.
  db.results.upsert(runId, 'architect', { status: 'done', data: { architecture: { pages: [
    { key: 'home', name: 'Home', url: '/', status: 'existing', sections: [{ key: 'hero', name: 'Hero', order: 1, pattern: 'hero' }] }],
    navigation: { primary: [{ label: 'Home', page_key: 'home' }] } } } });
  const v = await get(`/api/runs/${runId}/visualiser`);
  assert.ok(v.body.architect.architecture.pages.some(p => p.key === add.body.page), 'the user page was lost');
});
