// Sign-in rules, department access and the deployed-mode gateway. Run: node --test test/auth.test.js
const test = require('node:test');
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { createAuth, checkClaims } = require('../auth');
const { createGateway } = require('../gateway');

const SOCKS = new Set(); // every server-side socket, so the test can close upgraded ones too (http.Server stops tracking those)
const listen = srv => new Promise(r => { srv.on('connection', s => SOCKS.add(s)); srv.listen(0, '127.0.0.1', () => r(srv.address().port)); });
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dash-auth-')), 'auth.sqlite');
const KEYS = ['seoplus', 'perfaudit', 'hireai', 'brain'];
function login(auth, email, { department = null, disabled = 0 } = {}) {   // a user + session, as Google sign-in would leave them
  const t = crypto.randomBytes(16).toString('hex');
  auth._db.prepare('insert or replace into users (email, name, department, disabled) values (?, ?, ?, ?)').run(email, email, department, disabled);
  auth._db.prepare('insert into sessions (token_hash, email, expires) values (?, ?, ?)').run(crypto.createHash('sha256').update(t).digest('hex'), email, Date.now() + 60e3);
  return `fd_session=${t}`;
}
const reqWith = cookie => ({ headers: { cookie } });

test('only verified Google accounts on the allowed domains get in', () => {
  const opts = { clientId: 'cid', domains: ['fourdm.com', 'fourdm.digital'] };
  const ok = { iss: 'https://accounts.google.com', aud: 'cid', exp: Date.now() / 1000 + 60, email_verified: true };
  assert.equal(checkClaims({ ...ok, email: 'a@fourdm.com' }, opts), null);
  assert.equal(checkClaims({ ...ok, email: 'b@FOURDM.digital' }, opts), null);
  assert.match(checkClaims({ ...ok, email: 'c@gmail.com' }, opts), /Only @fourdm.com and @fourdm.digital/);
  assert.match(checkClaims({ ...ok, email: 'd@fourdm.com.evil.io' }, opts), /Only/);
  assert.match(checkClaims({ ...ok, email: 'e@fourdm.com', email_verified: false }, opts), /not verified/);
  assert.match(checkClaims({ ...ok, email: 'f@fourdm.com', aud: 'other' }, opts), /different app/);
  assert.match(checkClaims({ ...ok, email: 'g@fourdm.com', exp: 1 }, opts), /expired/);
  assert.match(checkClaims({ ...ok, email: 'h@fourdm.com', iss: 'https://evil.example' }, opts), /not come from Google/);
});

test('departments see their apps; admins see all; blocked people see nothing', () => {
  const auth = createAuth({ file: tmp(), env: { ADMIN_EMAILS: 'boss@fourdm.com' }, appKeys: () => KEYS });
  const seo = auth.sessionUser(reqWith(login(auth, 'seo@fourdm.com', { department: 'seo' })));
  assert.deepEqual(auth.allowedKeys(seo).sort(), ['brain', 'seoplus']);
  assert.ok(auth.canSee(seo, 'seoplus') && !auth.canSee(seo, 'perfaudit') && !auth.canSee(seo, 'hireai'));
  const ppc = auth.sessionUser(reqWith(login(auth, 'ppc@fourdm.com', { department: 'ppc' })));
  assert.ok(auth.canSee(ppc, 'perfaudit') && !auth.canSee(ppc, 'seoplus'));
  const boss = auth.sessionUser(reqWith(login(auth, 'boss@fourdm.com')));
  assert.ok(boss.isAdmin && auth.canSee(boss, 'hireai'));
  assert.deepEqual(auth.allowedKeys(boss), KEYS);
  assert.equal(auth.sessionUser(reqWith(login(auth, 'gone@fourdm.com', { department: 'seo', disabled: 1 }))), null);
  assert.equal(auth.sessionUser(reqWith('fd_session=forged')), null);
  assert.deepEqual(auth.deptsOf('hireai'), []);   // in no department = admin only
});

test('admins add, edit and delete users; everyone else is refused', async () => {
  const auth = createAuth({ file: tmp(), env: { ADMIN_EMAILS: 'boss@fourdm.com' }, appKeys: () => KEYS });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!(await auth.handle(req, res, u, auth.sessionUser(req)))) { res.writeHead(404); res.end(); }
  });
  const port = await listen(srv);
  const call = (path, body, cookie, method = 'POST') => new Promise((ok, bad) => {
    const r = http.request({ port, path, method, agent: false, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } }, res => {
      let s = ''; res.on('data', d => s += d); res.on('end', () => ok({ status: res.statusCode, location: res.headers.location, body: s ? (() => { try { return JSON.parse(s); } catch { return s; } })() : null }));
    }); r.on('error', bad); r.end(body ? JSON.stringify(body) : undefined);
  });
  const boss = login(auth, 'boss@fourdm.com');
  const seo = login(auth, 'seo@fourdm.com', { department: 'seo' });

  // add
  const made = await call('/api/admin/users/new', { email: 'New.Person@fourdm.digital', name: 'New Person', department: 'ppc' }, boss);
  assert.equal(made.status, 201);
  assert.equal(made.body.email, 'new.person@fourdm.digital');
  assert.equal((await call('/api/admin/users/new', { email: 'new.person@fourdm.digital' }, boss)).status, 409);
  assert.match((await call('/api/admin/users/new', { email: 'x@gmail.com' }, boss)).body.error, /Only @fourdm.com/);
  assert.equal((await call('/api/admin/users/new', { email: 'y@fourdm.com', department: 'admin' }, boss)).status, 400);
  assert.equal((await call('/api/admin/users/new', { email: 'z@fourdm.com' }, seo)).status, 403);
  assert.equal((await call('/api/admin/users/new', { email: 'z@fourdm.com' }, null)).status, 401);

  // their first sign-in keeps the admin's name + department and skips the department picker
  const link = new URL(auth.createLoginLink('new.person@fourdm.digital'));
  const first = await call(link.pathname + link.search, null, null, 'GET');
  assert.equal(first.location, '/');
  let row = auth._db.prepare('select * from users where email = ?').get('new.person@fourdm.digital');
  assert.equal(row.name, 'New Person'); assert.equal(row.department, 'ppc');

  // edit: a renamed user stays renamed after signing in again
  assert.equal((await call('/api/admin/users', { email: 'new.person@fourdm.digital', name: 'Renamed', department: 'content', isAdmin: true }, boss)).status, 200);
  const again = new URL(auth.createLoginLink('new.person@fourdm.digital'));
  await call(again.pathname + again.search, null, null, 'GET');
  row = auth._db.prepare('select * from users where email = ?').get('new.person@fourdm.digital');
  assert.equal(row.name, 'Renamed'); assert.equal(row.department, 'content'); assert.equal(row.is_admin, 1);
  assert.equal((await call('/api/admin/users', { email: 'seo@fourdm.com', name: 'Hacked' }, seo)).status, 403);

  // delete: never yourself or an ADMIN_EMAILS admin; others lose their sessions at once
  assert.equal((await call('/api/admin/users/delete', { email: 'boss@fourdm.com' }, boss)).status, 400);
  const other = login(auth, 'other.admin@fourdm.com'); auth._db.prepare('update users set is_admin = 1 where email = ?').run('other.admin@fourdm.com');
  assert.match((await call('/api/admin/users/delete', { email: 'boss@fourdm.com' }, other)).body.error, /ADMIN_EMAILS/);
  assert.equal((await call('/api/admin/users/delete', { email: 'seo@fourdm.com' }, boss)).status, 200);
  assert.equal(auth.sessionUser(reqWith(seo)), null);
  assert.equal((await call('/api/admin/users/delete', { email: 'seo@fourdm.com' }, boss)).status, 404);
  for (const s of SOCKS) s.destroy(); srv.close();
});

test('gateway: login first, department second, then the app — with our cookie stripped', async () => {
  const seen = [];
  const app = http.createServer((req, res) => { seen.push(req.headers); res.setHeader('Set-Cookie', ['a=1', 'b=2']); res.end('hello from seoplus'); });
  app.on('upgrade', (req, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); sock.on('data', d => sock.write(d)); });
  const appPort = await listen(app);
  const auth = createAuth({ file: tmp(), env: { DASHBOARD_PUBLIC_URL: 'https://apps.test', ADMIN_EMAILS: 'boss@fourdm.com' }, appKeys: () => KEYS });
  const apps = { seoplus: { key: 'seoplus', name: 'SEO++', port: appPort }, perfaudit: { key: 'perfaudit', name: 'Performance Audit+', port: 1 } };
  let woke = null;
  const gw = createGateway({ auth, byKey: k => apps[k], ensureUp: async a => { woke = a.key; } });
  const front = http.createServer((req, res) => gw.handle(req, res, gw.keyOf(req.headers.host)));
  front.on('upgrade', gw.upgrade);
  const port = await listen(front);
  const get = (host, cookie, extra = {}) => new Promise((ok, bad) => http.get({ port, agent: false, path: '/x?y=1', headers: { host, ...(cookie ? { cookie } : {}), ...extra } }, r => {
    let b = ''; r.on('data', d => b += d); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', bad));

  assert.equal(gw.keyOf('seoplus.apps.test'), 'seoplus');
  assert.equal(gw.keyOf('apps.test'), null);
  assert.equal(gw.keyOf('seoplus.apps.test.evil.io'), null);

  const anon = await get('seoplus.apps.test');
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.location, 'https://apps.test/login?next=' + encodeURIComponent('https://seoplus.apps.test/x?y=1'));

  const seoCookie = login(auth, 'seo@fourdm.com', { department: 'seo' });
  const denied = await get('perfaudit.apps.test', seoCookie);
  assert.equal(denied.status, 403);
  assert.match(denied.body, /can't use Performance Audit\+/);

  const okRes = await get('seoplus.apps.test', seoCookie + '; theirs=keep');
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body, 'hello from seoplus');
  assert.deepEqual(okRes.headers['set-cookie'], ['a=1', 'b=2']);
  const h = seen.at(-1);
  assert.equal(h.cookie, 'theirs=keep');                     // the dashboard session never reaches the app
  assert.equal(h['x-forwarded-user'], 'seo@fourdm.com');
  assert.equal(h['x-forwarded-admin'], '0');
  assert.equal(h.host, 'seoplus.apps.test');
  await get('seoplus.apps.test', seoCookie, { 'x-forwarded-admin': '1' }); // a browser can't make itself admin
  assert.equal(seen.at(-1)['x-forwarded-admin'], '0');
  await get('seoplus.apps.test', login(auth, 'boss@fourdm.com'));
  assert.equal(seen.at(-1)['x-forwarded-admin'], '1');

  const ppcCookie = login(auth, 'ppc@fourdm.com', { department: 'ppc' });
  const asleep = await get('perfaudit.apps.test', ppcCookie);  // port 1: nothing listening
  assert.equal(asleep.status, 503);
  assert.equal(woke, 'perfaudit');

  const ws = cookie => new Promise((ok, bad) => {
    const r = http.request({ port, agent: false, headers: { host: 'seoplus.apps.test', connection: 'Upgrade', upgrade: 'websocket', ...(cookie ? { cookie } : {}) } });
    r.on('upgrade', (res, sock) => { sock.write('ping'); sock.once('data', d => { sock.destroy(); ok('101 ' + d); }); });
    r.on('response', res => { res.resume(); ok(String(res.statusCode)); });
    r.on('error', bad); r.end();
  });
  assert.equal(await ws(seoCookie), '101 ping');
  assert.equal(await ws(null), '302');
  for (const s of SOCKS) s.destroy(); front.close(); app.close();
});
