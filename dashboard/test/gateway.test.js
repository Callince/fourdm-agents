// The client portal's door through the gateway: Brand Measurement Manager's /portal is reached without a dashboard
// session, with the sign-in headers blanked; nothing else is. Run: node --test test/gateway.test.js
const test = require('node:test');
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { createAuth } = require('../auth');
const { createGateway } = require('../gateway');

const BMM = 'brand-measurement-manager';
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dash-gw-')), 'auth.sqlite');
const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

test('only the portal paths of Brand Measurement Manager are open', () => {
  const auth = createAuth({ file: tmp(), env: { DASHBOARD_PUBLIC_URL: 'https://apps.test' }, appKeys: () => [BMM, 'seoplus'] });
  const gw = createGateway({ auth, byKey: () => null, ensureUp: async () => {} });
  for (const p of ['/signed-out', '/portal', '/portal/', '/portal?x=1', '/api/portal/login', '/api/portal/brand?id=1', '/_next/static/chunks/a.js', '/favicon.ico'])
    assert.equal(gw.openPath(BMM, p), true, p);
  for (const p of ['/', '/overview', '/api/me', '/login', '/portalx', '/api/portalx', '/portal/../api/me', '/portal/%2e%2e/api/me',
    '/portal/%2E%2E/overview', '/api/portal/..%2f..%2fapi/me', '/_next/static/../../api/me', '/_next/image?url=x', '//api/me'])
    assert.equal(gw.openPath(BMM, p), false, p);
  assert.equal(gw.openPath('seoplus', '/portal'), false, 'no other app has an open door');
});

test('an open path reaches the app unsigned, and a forged sign-in header is blanked', async () => {
  const seen = [];
  const app = http.createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); res.end('portal'); });
  const appPort = await listen(app);
  const auth = createAuth({ file: tmp(), env: { DASHBOARD_PUBLIC_URL: 'https://apps.test' }, appKeys: () => [BMM] });
  const gw = createGateway({ auth, byKey: k => (k === BMM ? { key: BMM, name: 'Brand Measurement Manager', port: appPort } : null), ensureUp: async () => {} });
  const front = http.createServer((req, res) => gw.handle(req, res, gw.keyOf(req.headers.host)));
  const port = await listen(front);
  const get = (p, extra = {}) => new Promise((ok, bad) => http.get({ port, agent: false, path: p, headers: { host: `${BMM}.apps.test`, ...extra } }, r => {
    let b = ''; r.on('data', d => b += d); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', bad));

  const open = await get('/api/portal/me', { 'x-forwarded-user': 'boss@fourdm.com', 'x-forwarded-admin': '1', cookie: 'bmm_portal=t' });
  assert.equal(open.status, 200);
  assert.equal(open.body, 'portal');
  const h = seen.at(-1).headers;
  assert.equal(h['x-forwarded-user'], '', 'nobody is signed in to the dashboard here');
  assert.equal(h['x-forwarded-admin'], '0');
  assert.equal(h.cookie, 'bmm_portal=t', "the portal's own cookie gets through");

  const closed = await get('/api/me', { 'x-forwarded-user': 'boss@fourdm.com' });
  assert.equal(closed.status, 302, 'everything else still needs the dashboard sign-in');
  const sneaky = await get('/portal/../api/me');
  assert.equal(sneaky.status, 302, 'a path that leaves the portal is not let through');
  assert.equal(seen.length, 1, 'only the open request reached the app');

  let upgraded = 0;
  app.on('upgrade', (req, sock) => { upgraded++; sock.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
  front.on('upgrade', gw.upgrade);
  const ws = await new Promise((ok, bad) => {
    const r = http.request({ port, agent: false, path: '/api/portal/zzz', headers: { host: `${BMM}.apps.test`, connection: 'Upgrade', upgrade: 'websocket' } });
    r.on('upgrade', (res, sock) => { sock.destroy(); ok('101'); });
    r.on('response', res => { res.resume(); ok(String(res.statusCode)); });
    r.on('error', () => ok('closed')); r.end();
  });
  assert.notEqual(ws, '101', 'no unsigned WebSocket tunnel through an open path');
  assert.equal(upgraded, 0);
  front.close(); app.close();
});

test('signing out on an app host ends the dashboard session, for a same-origin request only', async () => {
  const auth = createAuth({ file: tmp(), env: { DASHBOARD_PUBLIC_URL: 'https://apps.test' }, appKeys: () => [BMM] });
  const gw = createGateway({ auth, byKey: k => (k === BMM ? { key: BMM, name: 'Brand Measurement Manager', port: 1 } : null), ensureUp: async () => {} });
  const front = http.createServer((req, res) => gw.handle(req, res, gw.keyOf(req.headers.host)));
  const port = await listen(front);
  const t = crypto.randomBytes(16).toString('hex');
  auth._db.prepare('insert or replace into users (email, name, department) values (?, ?, ?)').run('a@fourdm.com', 'A', 'brand');
  auth._db.prepare('insert into sessions (token_hash, email, expires) values (?, ?, ?)').run(crypto.createHash('sha256').update(t).digest('hex'), 'a@fourdm.com', Date.now() + 60e3);
  const cookie = `fd_session=${t}`, signedIn = () => !!auth.sessionUser({ headers: { cookie } });
  const post = origin => new Promise((ok, bad) => http.request({ port, agent: false, method: 'POST', path: '/__dashboard/signout',
    headers: { host: `${BMM}.apps.test`, cookie, ...(origin ? { origin } : {}) } }, r => { r.resume(); r.on('end', () => ok(r)); }).on('error', bad).end());

  assert.equal(signedIn(), true);
  assert.equal((await post('https://evil.example')).statusCode, 403, 'another site cannot sign people out');
  assert.equal((await post(null)).statusCode, 403);
  assert.equal(signedIn(), true);
  const r = await post(`https://${BMM}.apps.test`);
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers['set-cookie']), /fd_session=;.*Max-Age=0.*Domain=\.apps\.test/, 'the dashboard cookie is cleared for every app host');
  assert.equal(signedIn(), false, 'the dashboard session is gone');
  front.close();
});

test('a Brand Measurement Manager client session reaches the app unnamed; staff are still named', async () => {
  const seen = [];
  const app = http.createServer((req, res) => { seen.push(req.headers); res.end('app'); });
  const appPort = await listen(app);
  const auth = createAuth({ file: tmp(), env: { DASHBOARD_PUBLIC_URL: 'https://apps.test', ADMIN_EMAILS: 'boss@fourdm.com' }, appKeys: () => [BMM, 'seoplus'] });
  const gw = createGateway({ auth, byKey: k => ([BMM, 'seoplus'].includes(k) ? { key: k, name: k, port: appPort } : null), ensureUp: async () => {} });
  const front = http.createServer((req, res) => gw.handle(req, res, gw.keyOf(req.headers.host)));
  const port = await listen(front);
  const get = (key, p, extra = {}) => new Promise((ok, bad) => http.get({ port, agent: false, path: p, headers: { host: `${key}.apps.test`, ...extra } }, r => {
    r.resume(); r.on('end', () => ok(r.statusCode)); }).on('error', bad));
  const t = crypto.randomBytes(16).toString('hex');
  auth._db.prepare('insert or replace into users (email, name, department) values (?, ?, ?)').run('boss@fourdm.com', 'Boss', 'brand');
  auth._db.prepare('insert into sessions (token_hash, email, expires) values (?, ?, ?)').run(crypto.createHash('sha256').update(t).digest('hex'), 'boss@fourdm.com', Date.now() + 60e3);

  assert.equal(await get(BMM, '/overview', { cookie: 'bmm_portal=abc', 'x-forwarded-user': 'boss@fourdm.com' }), 200, 'a client reaches the app');
  assert.equal(seen.at(-1)['x-forwarded-user'], '', 'unnamed: the app checks the client session itself');
  assert.equal(seen.at(-1).cookie, 'bmm_portal=abc');
  assert.equal(await get(BMM, '/overview', { cookie: `fd_session=${t}; bmm_portal=abc` }), 200);
  assert.equal(seen.at(-1)['x-forwarded-user'], 'boss@fourdm.com', 'staff with a stale client cookie stay staff');
  assert.equal(await get(BMM, '/overview'), 302, 'no session at all: the dashboard sign-in');
  assert.equal(await get('seoplus', '/', { cookie: 'bmm_portal=abc' }), 302, 'no other app lets a client cookie in');
  assert.equal(await get(BMM, '/overview', { cookie: 'xbmm_portal=abc' }), 302, 'only that cookie, by its exact name');
  const req = (method, p, extra = {}) => new Promise((ok, bad) => http.request({ port, agent: false, method, path: p, headers: { host: `${BMM}.apps.test`, cookie: 'bmm_portal=abc', ...extra } }, r => {
    r.resume(); r.on('end', () => ok(r.statusCode)); }).on('error', bad).end());
  for (const [m, p] of [['GET', '/insights?c=1'], ['GET', '/_next/data/b/x.json'], ['GET', '/api/measure/perf/lens?metric=spend'], ['GET', '/api/build'],
    ['POST', '/api/me/tenant'], ['POST', '/api/measure/perf/significance'], ['POST', '/api/auth/logout'], ['GET', '/api/exports/6f1c2b9e-1d2a-4b8e-9c3d-2a1b0c9d8e7f']])
    assert.equal(await req(m, p), 200, `a client may ${m} ${p}`);
  for (const [m, p] of [['POST', '/api/auth/setup'], ['GET', '/api/connect'], ['POST', '/api/brief'], ['POST', '/overview'], ['GET', '/api/exports'],
    ['DELETE', '/api/measure/seo/keywords'], ['GET', '/api/measure/../connect'], ['GET', '/api/measure/%2e%2e/connect']])
    assert.equal(await req(m, p), 403, `nothing else reaches the app on a client cookie: ${m} ${p}`);
  await req('GET', '/overview', { 'x-dwf-service-token': 'guess', 'x-dwf-brand': 'b' });
  assert.equal(seen.at(-1)['x-dwf-service-token'], undefined, 'a factory service header never comes from outside');
  assert.equal(seen.at(-1)['x-dwf-brand'], undefined);
  front.close(); app.close();
});
