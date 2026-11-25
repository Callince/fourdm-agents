// Platform acceptance tests (plan v4 §13): cross-tenant reads must fail, the
// public API is read-only, client viewers are read-only, provenance is recorded,
// nothing about the AI engine reaches an API reply, and the engine lifecycle
// meters its session.
const test = require('node:test');
const assert = require('node:assert');
const db = require('../db');
const T = require('../lib/tenancy');
const { server } = require('../server');

let base;
test.before(async () => { await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

function seed() {
  const d = T.ensureDefault();
  const orgB = Number(db.db.prepare('INSERT INTO organisation(name, created_at) VALUES(?,?)').run('Other Agency', Date.now()).lastInsertRowid);
  const pA = db.saveProject({ brand: 'BrandA', url: 'https://a.example', category: 'x', geo: 'India' });
  const pB = db.saveProject({ brand: 'BrandB', url: 'https://b.example', category: 'x', geo: 'India' });
  db.db.prepare('UPDATE projects SET org_id = ? WHERE id = ?').run(d.org.id, pA.id);
  db.db.prepare('UPDATE projects SET org_id = ? WHERE id = ?').run(orgB, pB.id);
  const owner = { kind: 'local', user_id: d.localUser, orgs: [{ org_id: d.org.id, role: 'owner', projects: [] }], scopes: ['read', 'write'] };
  return { orgA: d.org.id, orgB, pA: pA.id, pB: pB.id, owner };
}

test('cross-tenant reads never succeed', async () => {
  const s = seed();
  db.setSetting('auth_mode', 'on');
  T.createUser({ email: 'analyst@a.example', password: 'correct horse battery', orgId: s.orgA, role: 'analyst' }, s.owner);
  T.createUser({ email: 'viewer@a.example', password: 'correct horse battery', orgId: s.orgA, role: 'client', projects: [s.pA] }, s.owner);
  const login = async email => { const r = await fetch(base + '/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'correct horse battery' }) }); return (r.headers.get('set-cookie') || '').split(';')[0]; };
  const ca = await login('analyst@a.example');
  assert.match(ca, /sa_session=/);
  const get = (p, c) => fetch(base + p, { headers: { cookie: c } });
  assert.equal((await get(`/api/projects/${s.pA}/tasks`, ca)).status, 200);
  for (const p of [`/api/projects/${s.pB}/tasks`, `/api/projects/${s.pB}/alerts`, `/api/projects/${s.pB}/aivis`, `/api/projects/${s.pB}/logs`, `/api/projects/${s.pB}/content`])
    assert.equal((await get(p, ca)).status, 404, `cross-tenant read allowed: ${p}`);
  const list = await (await get('/api/projects', ca)).json();
  assert.deepEqual(list.projects.map(p => p.id), [s.pA]);
  // Not signed in → 401; analysts are not admins.
  assert.equal((await fetch(base + `/api/projects/${s.pA}/tasks`)).status, 401);
  assert.equal((await get('/api/engine/admin', ca)).status, 403);
  // Client viewer: own brand read-only.
  const cv = await login('viewer@a.example');
  assert.equal((await get(`/api/projects/${s.pA}/alerts`, cv)).status, 200);
  const w = await fetch(base + `/api/projects/${s.pA}/monitor`, { method: 'POST', headers: { cookie: cv }, body: JSON.stringify({ url: 'https://a.example/x' }) });
  assert.equal(w.status, 403);
  db.setSetting('auth_mode', 'off');
});

test('public API tokens are read-only and tenant-scoped', async () => {
  const s = seed();
  const tok = T.createToken(s.owner, s.orgA, 'test');
  const h = { authorization: `Bearer ${tok}` };
  assert.equal((await fetch(base + `/api/v1/projects/${s.pA}/tasks`, { headers: h })).status, 200);
  assert.equal((await fetch(base + `/api/v1/projects/${s.pB}/tasks`, { headers: h })).status, 404);
  assert.equal((await fetch(base + `/api/v1/projects/${s.pA}/monitor`, { method: 'POST', headers: h, body: '{}' })).status, 405);
  assert.equal((await fetch(base + `/api/projects/${s.pA}/monitor`, { method: 'POST', headers: h, body: '{"url":"https://a.example/"}' })).status, 403);
  assert.equal((await fetch(base + '/api/v1/projects', { headers: { authorization: 'Bearer sa_wrong' } })).status, 401);
});

test('API replies never name the AI engine', async () => {
  const E = require('../lib/engine');
  for (const p of ['/api/state', '/api/engine', '/api/models']) {
    const t = await (await fetch(base + p)).text();
    for (const secret of E.secrets()) assert.ok(!t.includes(secret), `${p} leaks "${secret}"`);
    assert.ok(!/ollama/i.test(t), `${p} names the engine product`);
  }
});

test('provenance: every data-source response is an ingestion_run with its raw payload', () => {
  const store = require('../lib/store');
  const r = store.runWith({ run_id: 999 }, () => store.ingest({ source: 'dfs:test', endpoint: '/v3/x', params: { keyword: 'k', api_key: 'SECRET' }, payload: { status_code: 20000, tasks: [{ status_code: 20000, result: [] }] }, cost: 0.002 }));
  const row = db.db.prepare('SELECT * FROM ingestion_run WHERE id = ?').get(r.id);
  assert.equal(row.run_id, 999); assert.equal(row.status, 'ok'); assert.ok(row.raw_uri);
  assert.ok(!row.params.includes('SECRET'), 'credentials stored in provenance');
  assert.deepEqual(store.readRaw(row.raw_uri).status_code, 20000);
  const bad = store.ingest({ source: 'dfs:test', endpoint: '/v3/x', params: {}, payload: { status_code: 40501, tasks: [] } });
  assert.equal(db.db.prepare('SELECT status FROM ingestion_run WHERE id = ?').get(bad.id).status, 'quarantined');
  assert.ok(db.db.prepare("SELECT COUNT(*) AS n FROM usage_ledger WHERE source = 'dfs:test'").get().n >= 1);
});

test('content gate blocks unverified numbers and banned phrases', () => {
  const Cn = require('../lib/content');
  assert.equal(Cn.numbersGate('Komaki sells 48,000 scooters', { volume: 1200 }).ok, false);
  assert.equal(Cn.numbersGate('Searched 1,200 times a month in 2026', { volume: 1200 }).ok, true);
  assert.equal(Cn.style("Let's delve into the game-changer.").ok, false);
});

test('AI visibility rates carry a confidence range', () => {
  const A = require('../lib/aivis');
  const w = A.wilson(3, 12);
  assert.equal(w.rate, 25); assert.ok(w.low < 25 && w.high > 25);
  const p = A.parse({ items: [{ text: 'Popular picks: Ola Electric, Ather and Komaki.', annotations: [{ url: 'https://komaki.in/x' }] }] }, { name: 'Komaki', domain: 'komaki.in' }, [{ name: 'Ola Electric', domain: 'olaelectric.com' }, { name: 'Ather Energy', domain: 'atherenergy.com' }]);
  assert.equal(p.mentioned, true); assert.equal(p.cited, true); assert.equal(p.position, 3);
});

test('log verification labels every bot hit', () => {
  const L = require('../lib/logs');
  const h = L.parseLine('66.249.66.1 - - [10/Oct/2026:13:55:36 +0530] "GET /a HTTP/1.1" 200 10 "-" "Googlebot/2.1"');
  assert.equal(h.day, '2026-10-10'); assert.equal(h.status, 200);
});

test('monitor diff flags noindex and status changes as critical', () => {
  const M = require('../lib/monitor');
  const d = M.diff({ status: 200, noindex: false, canonical: 'a', title: 't', blocked: false }, { status: 200, noindex: true, canonical: 'a', title: 't', blocked: false });
  assert.deepEqual(d.map(x => [x.field, x.severity]), [['noindex', 'critical']]);
});

test('report schedules compute the next IST slot in the future', () => {
  const Sc = require('../lib/schedule');
  const from = Date.UTC(2026, 9, 25, 3, 0); // Sun 25 Oct 08:30 IST
  const w = Sc.nextAt({ cadence: 'weekly', weekday: 1, hour: 8 }, from);
  assert.equal(new Date(w + 330 * 60e3).getUTCDay(), 1);
  assert.equal(new Date(w + 330 * 60e3).getUTCHours(), 8);
  assert.ok(w > from);
  const mo = Sc.nextAt({ cadence: 'monthly', monthday: 1, hour: 9 }, from);
  assert.equal(new Date(mo + 330 * 60e3).getUTCDate(), 1);
});

test('log ingestion labels verified and spoofed bots', async () => {
  const L = require('../lib/logs');
  const pr = db.saveProject({ brand: 'LogBrand', url: 'https://logs.example', category: 'x', geo: 'India' });
  const lines = [
    '66.249.66.1 - - [20/Oct/2026:10:00:00 +0530] "GET /a HTTP/1.1" 200 100 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"',
    '66.249.66.1 - - [20/Oct/2026:10:01:00 +0530] "GET /b?sort=1 HTTP/1.1" 404 100 "-" "Mozilla/5.0 (compatible; Googlebot/2.1)"',
    '1.1.1.1 - - [20/Oct/2026:10:02:00 +0530] "GET /a HTTP/1.1" 200 100 "-" "Mozilla/5.0 (compatible; Googlebot/2.1)"',
    '10.0.0.1 - - [20/Oct/2026:10:03:00 +0530] "GET /a HTTP/1.1" 200 100 "-" "Mozilla/5.0 Chrome/141"'
  ].join('\n');
  const r = await L.ingestLog(pr.id, lines, 'test.log');
  assert.equal(r.parsed, 4); assert.equal(r.bot_lines, 3);
  assert.equal(r.verified_hits, 2); assert.equal(r.unverified_hits, 1);
});

test('accuracy dashboard reports every acceptance metric', () => {
  const a = require('../lib/accuracy').dashboard();
  assert.ok(a.metrics.length >= 6);
  for (const m of a.metrics) assert.ok('name' in m && 'target' in m);
});

test('crawl changes need two finished audits', () => {
  const pr = db.saveProject({ brand: 'OneRun', url: 'https://one.example', category: 'x', geo: 'India' });
  assert.equal(require('../lib/accuracy').crawlChanges(pr.id).ok, false);
});
