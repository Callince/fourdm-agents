// The HTTP API on a throwaway data directory: health/readiness, security
// headers, input validation, the private-address guard, the read-only lock,
// and access-token protection.
'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');

function startServer(env) {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const done = setTimeout(() => reject(new Error('server did not start: ' + out)), 20000);
    const onData = d => { out += d; if (/WebTester\+ on http/.test(out)) { clearTimeout(done); resolve({ base: `http://127.0.0.1:${port}`, child, out: () => out }); } };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('exit', code => { clearTimeout(done); if (code) reject(new Error(`server exited ${code}: ${out}`)); });
  });
}
const j = async (r) => ({ status: r.status, body: await r.json().catch(() => null), headers: r.headers });

test('API basics, validation and the private-address guard', { timeout: 60000 }, async () => {
  const s = await startServer({ WT_ALLOW_PRIVATE: '0' });
  try {
    const h = await j(await fetch(s.base + '/api/health'));
    assert.equal(h.status, 200); assert.equal(h.body.ok, true);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('x-frame-options'), 'DENY');
    const post = body => fetch(s.base + '/api/audits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(j);
    assert.equal((await post({ client: { brand: '', url: 'https://example.com' }, scope: ['links'] })).status, 400);
    assert.equal((await post({ client: { brand: 'X', url: 'not a url' }, scope: ['links'] })).status, 400);
    assert.equal((await post({ client: { brand: 'X', url: 'https://example.com' }, scope: [] })).status, 400);
    const meta = await post({ client: { brand: 'X', url: 'http://169.254.169.254/' }, scope: ['links'] });
    assert.equal(meta.status, 400); assert.match(meta.body.error, /private or internal/);
    const live = await post({ client: { brand: 'X', url: 'https://example.com' }, scope: ['forms'], options: { forms: 'submit' } });
    assert.equal(live.status, 400); assert.match(live.body.error, /Read-only lock/);
    const st = await j(await fetch(s.base + '/api/state'));
    assert.equal(st.status, 200); assert.equal(st.body.readOnly, true); assert.equal(st.body.agents.length, 17);
  } finally { s.child.kill('SIGTERM'); }
});

test('access token protects every API route when set', { timeout: 60000 }, async () => {
  const s = await startServer({ WT_TOKEN: 'test-secret-123456' });
  try {
    assert.equal((await fetch(s.base + '/api/state')).status, 401);
    assert.equal((await fetch(s.base + '/api/health')).status, 200, 'health stays open for load balancers');
    assert.equal((await fetch(s.base + '/api/state', { headers: { Authorization: 'Bearer test-secret-123456' } })).status, 200);
    assert.equal((await fetch(s.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"token":"wrong"}' })).status, 401);
    const ok = await fetch(s.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"token":"test-secret-123456"}' });
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(s.base + '/api/state', { headers: { Cookie: cookie } })).status, 200);
  } finally { s.child.kill('SIGTERM'); }
});

test('refuses to start exposed without a token', { timeout: 30000 }, async () => {
  await assert.rejects(startServer({ WT_HOST: '0.0.0.0', WT_TOKEN: '' }), /exited 1|Refusing/);
});

test('graceful shutdown on SIGTERM', { timeout: 30000 }, async () => {
  const s = await startServer({});
  const exited = new Promise(r => s.child.on('exit', code => r(code)));
  s.child.kill('SIGTERM');
  assert.equal(await exited, 0);
});
