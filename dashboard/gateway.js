// Deployed mode: every app is served at https://<app-key>.<dashboard host> and reached ONLY through here.
// Each request needs a dashboard session whose department may use that app; then it is piped to the app
// on 127.0.0.1 (HTTP, streaming responses and WebSocket upgrades). The apps themselves stay unreachable
// from outside — the server firewall only opens 80/443 (see DEPLOY.md).
const http = require('http');
const net = require('net');

function createGateway({ auth, byKey, ensureUp }) {
  const base = auth.baseHost;
  // "seoplus.apps.example.com" → "seoplus" (null for the dashboard itself or anything else)
  const keyOf = hostHeader => { const h = String(hostHeader || '').split(':')[0].toLowerCase();
    return h.endsWith('.' + base) && h !== base ? h.slice(0, -base.length - 1) : null; };

  const page = (res, code, title, body, refresh) => {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="3">' : ''}
<title>${title}</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;color:#221a45;background:#fff8f0">
<div style="max-width:440px;text-align:center"><h2>${title}</h2><p style="color:#756f93">${body}</p><p><a href="${auth.publicUrl}/">Back to the Apps Dashboard</a></p></div>`);
  };
  // Brand Measurement Manager's client portal: its clients are outside the agency and have no dashboard account, so
  // these paths reach the app without one. The app checks its own portal sign-in there, and x-forwarded-user goes
  // blank so nobody arrives as a dashboard person. A path that changes when normalised ("..", encoded dots or
  // slashes) is never open.
  const OPEN = { 'brand-measurement-manager': /^\/(?:portal\/?|signed-out|api\/portal\/[^?]*|_next\/static\/[^?]*|favicon\.ico)$/ };
  // An app with its own client sign-in: a request with no dashboard session that carries this cookie goes to the app
  // unnamed (x-forwarded-user blank), and the app decides. Brand Measurement Manager's clients are read-only there.
  const CLIENT_COOKIE = { 'brand-measurement-manager': 'bmm_portal' };
  // What such a request may reach: pages, Next's own files, and the API calls of the client view. The app's rule
  // (clientMay in brand-measurement-manager/src/server/portal.ts) is the real gate; this keeps the rest of the app (staff
  // APIs, first-run setup) off the internet. A path that changes when normalised is refused.
  const CLIENT_GETS = /^\/api\/(?:overview|me|campaigns|tenants|build|measure\/[a-z0-9/_-]+|exports\/[0-9a-f-]{36})$/i;
  const CLIENT_POSTS = new Set(['/api/me/tenant', '/api/measure/perf/significance', '/api/auth/logout']);
  function clientMayPass(req) {
    const raw = String(req.url || '').split('?')[0];
    let norm; try { norm = new URL(raw, 'http://x').pathname; } catch { return false; }
    if (norm !== raw || /%2e|%2f|%5c|\\/i.test(raw)) return false;
    if (req.method === 'GET' || req.method === 'HEAD') return !raw.startsWith('/api/') || CLIENT_GETS.test(raw);
    return req.method === 'POST' && CLIENT_POSTS.has(raw);
  }
  const hasClientCookie = (key, req) => !!CLIENT_COOKIE[key] && String(req.headers.cookie || '').split(';').some(c => c.trim().startsWith(CLIENT_COOKIE[key] + '='));

  function openPath(key, url) {
    const re = OPEN[key]; if (!re) return false;
    const raw = String(url || '').split('?')[0];
    let norm; try { norm = new URL(raw, 'http://x').pathname; } catch { return false; }
    return norm === raw && !/%2e|%2f|%5c|\\/i.test(raw) && re.test(raw);
  }
  // Decide what may happen to this request. { app } = forward; otherwise a response was sent.
  function gate(req, res, key) {
    const app = byKey(key);
    if (!app) return page(res, 404, 'No such app', `Nothing is published at ${key}.${base}.`), null;
    if (openPath(key, req.url)) return { app, user: null };
    const user = auth.sessionUser(req);
    if (!user && hasClientCookie(key, req)) { // the app checks the client session itself
      if (clientMayPass(req)) return { app, user: null };
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end('{"error":{"code":"forbidden","message":"Clients can look but not change anything"}}'); return null;
    }
    if (!user) {
      const next = `https://${req.headers.host}${req.url}`;
      res.writeHead(302, { Location: `${auth.publicUrl}/login?next=${encodeURIComponent(next)}` }); res.end(); return null;
    }
    if (!auth.canSee(user, key)) return page(res, 403, `No access to ${app.name}`,
      `Your department${user.department ? ` (${user.department.toUpperCase()})` : ''} can't use ${app.name}. Ask an admin to add it under Admin → Department access.`), null;
    return { app, user };
  }
  const withoutService = h => (Object.keys(h).forEach(k => k.startsWith('x-dwf-') && delete h[k]), h); // a factory service header never comes from outside
  const headersFor = (req, user) => (user ? x => x : withoutService)({ ...req.headers, cookie: auth.stripOwnCookies(req.headers.cookie),
    'x-forwarded-host': req.headers.host, 'x-forwarded-proto': req.headers['x-forwarded-proto'] || 'https', 'x-forwarded-user': user ? user.email : '',
    'x-forwarded-admin': user?.isAdmin ? '1' : '0' }); // always set (blank on an open path), so a value the browser sent never gets through

  // An app's own "Log out" (POST from its page, same origin only) ends the dashboard session here, since the app never
  // sees the dashboard's cookie. Without it, signing out of an app would leave the person signed in to every app.
  const SIGNOUT = '/__dashboard/signout';
  function signOut(req, res) {
    if (req.headers.origin !== `https://${req.headers.host}`) { res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end('{"ok":false}'); }
    auth.signOut(req, res);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end('{"ok":true}');
  }

  function handle(req, res, key) {
    if (req.method === 'POST' && req.url === SIGNOUT && byKey(key)) return signOut(req, res);
    const g = gate(req, res, key); if (!g) return;
    const up = http.request({ host: '127.0.0.1', port: g.app.port, method: req.method, path: req.url, headers: headersFor(req, g.user) }, r => {
      res.writeHead(r.statusCode, r.headers); // set-cookie stays an array, so every cookie the app sets survives
      r.pipe(res);
    });
    up.on('error', e => {
      if (res.headersSent) return res.destroy();
      if (e.code === 'ECONNREFUSED') { ensureUp(g.app).catch(() => {}); return page(res, 503, `Starting ${g.app.name}…`, 'It was asleep. This page refreshes on its own in a few seconds.', true); }
      page(res, 502, `${g.app.name} didn't answer`, 'Try again in a moment. If it keeps happening, an admin can check its log on the dashboard.');
    });
    res.on('close', () => up.destroy()); // client gone early (closed tab, dropped connection) → stop reading from the backend
    req.pipe(up);
  }

  function upgrade(req, socket, head) {
    const key = keyOf(req.headers.host);
    const fakeRes = { headersSent: false, writeHead(code, h) { this.code = code; this.h = h; }, end() { socket.end(`HTTP/1.1 ${this.code || 403} Denied\r\nConnection: close\r\n\r\n`); }, setHeader() {} };
    const g = key && gate(req, fakeRes, key); if (!g) { if (!key) socket.destroy(); return; }
    if (!g.user) return socket.destroy(); // the client portal needs no WebSocket: no unsigned tunnels through an open path
    const up = net.connect(g.app.port, '127.0.0.1', () => {
      const h = headersFor(req, g.user);
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
    up.on('close', () => socket.destroy()); socket.on('close', () => up.destroy()); // one side gone → close the other (no leaked sockets)
  }

  return { keyOf, openPath, handle, upgrade };
}

module.exports = { createGateway };
