// Dashboard sign-in: Google accounts on the allowed email domains, one department per user,
// admins from ADMIN_EMAILS (or promoted by an admin). Users, sessions and the department → app
// access table live in data/auth.sqlite (node:sqlite — no dependencies).
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DEPARTMENTS = [
  { id: 'seo', name: 'SEO' }, { id: 'ppc', name: 'PPC' }, { id: 'dev', name: 'Development' },
  { id: 'content', name: 'Content' }, { id: 'social', name: 'Social Media' }, { id: 'brand', name: 'Brand' }
];
// Starting point only, for a new database; Admin → "Department access" edits it. A department added later starts with no
// apps on an existing database: tick its apps there. Apps in no department are admin-only (e.g. HireAI).
const DEFAULT_ACCESS = {
  seo: ['seo-avatar', 'seo-team', 'seo-audit', 'seoplus', 'seoaudit', 'seo-campaign-manager', 'brand-measurement-manager', 'brain'],
  ppc: ['performance-team', 'perfaudit', 'campaign-manager', 'performance-audit-manager', 'audienceplus', 'brand-measurement-manager', 'brain'],
  dev: ['website-factory', 'webtester', 'aesthetic', 'brain'],
  content: ['content-team', 'strategy-team', 'strategy-builder', 'content-generation-manager', 'narrative', 'narrative-modern', 'tvgrab', 'brain'],
  social: ['social-team', 'social-team-open', 'social-team-final', 'influencerplus', 'rplus', 'qplus', 'narrative', 'narrative-modern', 'brain'],
  brand: ['brand-measurement-manager']
};
const COOKIE = 'fd_session', OAUTH_COOKIE = 'fd_oauth', SESSION_DAYS = 30;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rand = () => crypto.randomBytes(32).toString('base64url');
const list = s => String(s || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);

function cookiesOf(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
// The dashboard's own cookies never reach the apps behind the gateway.
const stripOwnCookies = header => String(header || '').split(';').filter(c => !/^\s*(fd_session|fd_oauth)=/.test(c)).join(';').trim();

// Pure check of the claims in Google's id_token (exported for tests).
function checkClaims(c, { clientId, domains, now = Date.now() }) {
  if (!c || !['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) return 'That sign-in did not come from Google.';
  if (c.aud !== clientId) return 'That sign-in was meant for a different app.';
  if (!(c.exp * 1000 > now)) return 'That sign-in expired. Try again.';
  if (c.email_verified !== true) return 'Your Google email address is not verified.';
  const domain = String(c.email || '').split('@')[1]?.toLowerCase();
  if (!domain || !domains.includes(domain)) return `Only ${domains.map(d => '@' + d).join(' and ')} Google accounts can sign in.`;
  return null;
}

function createAuth({ file, env, appKeys }) {
  const publicUrl = (env.DASHBOARD_PUBLIC_URL || `http://localhost:${env.PORT || 4700}`).replace(/\/+$/, '');
  const gateway = !!env.DASHBOARD_PUBLIC_URL;
  const baseHost = new URL(publicUrl).hostname.toLowerCase();
  const clientId = env.DASHBOARD_GOOGLE_CLIENT_ID || '', clientSecret = env.DASHBOARD_GOOGLE_CLIENT_SECRET || '';
  const domains = list(env.ALLOWED_EMAIL_DOMAINS || 'fourdm.com,fourdm.digital');
  const envAdmins = list(env.ADMIN_EMAILS);
  const redirectUri = publicUrl + '/auth/google/callback';

  const db = new DatabaseSync(file);
  db.exec(`
    create table if not exists users (email text primary key, name text, picture text, department text,
      is_admin integer not null default 0, disabled integer not null default 0, created_at text, last_login text);
    create table if not exists sessions (token_hash text primary key, email text not null, expires integer not null);
    create table if not exists login_links (token_hash text primary key, email text not null, expires integer not null);
    create table if not exists access (department text not null, app_key text not null, primary key (department, app_key));
    create table if not exists meta (k text primary key, v text);`);
  if (!db.prepare(`select 1 from meta where k = 'access_seeded'`).get()) {
    const ins = db.prepare('insert or ignore into access (department, app_key) values (?, ?)');
    for (const [d, keys] of Object.entries(DEFAULT_ACCESS)) for (const k of keys) ins.run(d, k);
    db.prepare(`insert into meta (k, v) values ('access_seeded', ?)`).run(new Date().toISOString());
  }

  const cookieAttrs = maxAge => `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${gateway ? `; Secure; Domain=.${baseHost}` : ''}`;
  const shape = r => r && ({ email: r.email, name: r.name || r.email, picture: r.picture || '', department: r.department || null,
    isAdmin: !!r.is_admin || envAdmins.includes(r.email), adminByEnv: envAdmins.includes(r.email), disabled: !!r.disabled,
    createdAt: r.created_at, lastLogin: r.last_login });

  function sessionUser(req) {
    const t = cookiesOf(req)[COOKIE]; if (!t) return null;
    const r = db.prepare(`select u.* from sessions s join users u on u.email = s.email
                          where s.token_hash = ? and s.expires > ? and u.disabled = 0`).get(sha(t), Date.now());
    return shape(r);
  }
  const allowedKeys = u => { if (!u) return []; const all = appKeys(); if (u.isAdmin) return all;
    const mine = new Set(db.prepare('select app_key from access where department = ?').all(u.department || '').map(r => r.app_key));
    return all.filter(k => mine.has(k)); }; // only apps that still exist
  const canSee = (u, key) => !!u && (u.isAdmin || !!db.prepare('select 1 from access where department = ? and app_key = ?').get(u.department || '', key));
  const deptsOf = key => db.prepare('select department from access where app_key = ?').all(key).map(r => r.department);

  function startSession(res, email, extraCookies = []) {
    const t = rand();
    db.prepare('delete from sessions where expires < ?').run(Date.now());
    db.prepare('insert into sessions (token_hash, email, expires) values (?, ?, ?)').run(sha(t), email, Date.now() + SESSION_DAYS * 864e5);
    db.prepare('update users set last_login = ? where email = ?').run(new Date().toISOString(), email);
    res.setHeader('Set-Cookie', [`${COOKIE}=${t}; ${cookieAttrs(SESSION_DAYS * 86400)}`, ...extraCookies]);
  }
  function upsertUser(email, name, picture) {
    // A name an admin typed in is kept; Google's profile name only fills an empty one.
    db.prepare(`insert into users (email, name, picture, created_at) values (?, ?, ?, ?)
                on conflict(email) do update set name = coalesce(nullif(users.name, ''), excluded.name),
                                                 picture = coalesce(nullif(excluded.picture, ''), users.picture)`).run(email, name || '', picture || '', new Date().toISOString());
    return shape(db.prepare('select * from users where email = ?').get(email));
  }
  // Where to go after sign-in: a dashboard path, or an app subdomain of this gateway.
  function safeNext(n) {
    if (!n) return '/';
    if (n.startsWith('/') && !n.startsWith('//')) return n;
    try { const u = new URL(n); const h = u.hostname.toLowerCase();
      if (gateway && u.protocol === 'https:' && (h === baseHost || h.endsWith('.' + baseHost))) return u.href; } catch {}
    return '/';
  }
  const redirect = (res, to, cookies) => { if (cookies) res.setHeader('Set-Cookie', cookies); res.writeHead(302, { Location: to }); res.end(); };
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const readJson = req => new Promise((ok, bad) => { let s = ''; req.on('data', d => { s += d; if (s.length > 65536) { bad(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } }); });

  async function googleCallback(req, res, u) {
    const st = cookiesOf(req)[OAUTH_COOKIE] || '', [state, nextB64] = st.split('.');
    const clearOauth = `${OAUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
    const fail = msg => redirect(res, '/login?error=' + encodeURIComponent(msg), [clearOauth]);
    if (u.searchParams.get('error')) return fail('Google sign-in was cancelled.');
    if (!state || state !== u.searchParams.get('state')) return fail('Sign-in session expired. Try again.');
    let tok;
    try {
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: u.searchParams.get('code') || '', client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
      tok = await r.json(); if (!r.ok) throw new Error(tok.error_description || tok.error || r.status);
    } catch (e) { return fail('Google sign-in failed: ' + e.message); }
    // Straight from Google's token endpoint over TLS, so the id_token needs no signature check — only its claims.
    let claims; try { claims = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64url').toString()); } catch { return fail('Google returned an unreadable sign-in.'); }
    const why = checkClaims(claims, { clientId, domains }); if (why) return fail(why);
    const email = claims.email.toLowerCase();
    if (db.prepare('select 1 from users where email = ? and disabled = 1').get(email)) return fail('Your account has been blocked. Ask an admin.');
    const user = upsertUser(email, claims.name, claims.picture);
    const next = safeNext(nextB64 ? Buffer.from(nextB64, 'base64url').toString() : '/');
    startSession(res, email, [clearOauth]);
    redirect(res, user.department || user.isAdmin ? next : '/login#department');
  }

  // Ends this browser's dashboard session (and so every app's behind the gateway) and clears its cookie.
  function signOut(req, res) {
    const t = cookiesOf(req)[COOKIE]; if (t) db.prepare('delete from sessions where token_hash = ?').run(sha(t));
    res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(0)}`);
  }

  // Routes this module owns. Returns true when it handled the request.
  async function handle(req, res, u, user) {
    const p = u.pathname, M = req.method;
    if (p === '/auth/google' && M === 'GET') {
      if (!clientId || !clientSecret) return redirect(res, '/login?error=' + encodeURIComponent('Google sign-in is not set up yet (see dashboard/.env).')), true;
      if (req.headers.host && req.headers.host.toLowerCase() !== new URL(publicUrl).host) return redirect(res, publicUrl + u.pathname + u.search), true; // keep cookies on one host
      const state = rand(), next = Buffer.from(safeNext(u.searchParams.get('next'))).toString('base64url');
      const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
      return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + q, [`${OAUTH_COOKIE}=${state}.${next}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`]), true;
    }
    if (p === '/auth/google/callback' && M === 'GET') return await googleCallback(req, res, u), true;
    if (p === '/auth/link' && M === 'GET') { // one-time link from `node server.js --login-link <email>` (shell access = trusted)
      const t = u.searchParams.get('t') || '', row = db.prepare('select * from login_links where token_hash = ?').get(sha(t));
      db.prepare('delete from login_links where token_hash = ? or expires < ?').run(sha(t), Date.now());
      if (!row || row.expires < Date.now()) return redirect(res, '/login?error=' + encodeURIComponent('That sign-in link has expired or was already used.')), true;
      const user2 = upsertUser(row.email);
      startSession(res, row.email);
      return redirect(res, user2.department || user2.isAdmin ? '/' : '/login#department'), true;
    }
    if (p === '/auth/logout' && M === 'POST') return signOut(req, res), json(res, 200, { ok: true }), true;
    if (p === '/api/me' && M === 'GET') return json(res, user ? 200 : 401, { user, departments: DEPARTMENTS, google: !!(clientId && clientSecret), domains }), true;
    if (p === '/api/me/department' && M === 'POST') { // first sign-in only; changing it later is an admin action
      if (!user) return json(res, 401, { error: 'Sign in first' }), true;
      if (user.department) return json(res, 409, { error: 'Your department is already set — ask an admin to change it.' }), true;
      const { department } = await readJson(req);
      if (!DEPARTMENTS.some(d => d.id === department)) return json(res, 400, { error: 'Pick one of the departments' }), true;
      db.prepare('update users set department = ? where email = ?').run(department, user.email); return json(res, 200, { ok: true }), true;
    }
    if (p.startsWith('/api/admin/')) {
      if (!user) return json(res, 401, { error: 'Sign in first' }), true;
      if (!user.isAdmin) return json(res, 403, { error: 'Admins only' }), true;
      if (p === '/api/admin/users' && M === 'GET') return json(res, 200, db.prepare('select * from users order by created_at').all().map(shape)), true;
      if (p === '/api/admin/users/new' && M === 'POST') { // add someone before their first Google sign-in
        const b = await readJson(req), email = String(b.email || '').trim().toLowerCase(), name = String(b.name || '').trim().slice(0, 80);
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(res, 400, { error: 'Enter a valid email address' }), true;
        if (!domains.includes(email.split('@')[1])) return json(res, 400, { error: `Only ${domains.map(d => '@' + d).join(' and ')} addresses can sign in` }), true;
        if (b.department != null && b.department !== '' && !DEPARTMENTS.some(d => d.id === b.department)) return json(res, 400, { error: 'Unknown department' }), true;
        if (db.prepare('select 1 from users where email = ?').get(email)) return json(res, 409, { error: 'That person already exists — edit them instead' }), true;
        db.prepare('insert into users (email, name, department, is_admin, created_at) values (?, ?, ?, ?, ?)')
          .run(email, name, b.department || null, b.isAdmin ? 1 : 0, new Date().toISOString());
        return json(res, 201, shape(db.prepare('select * from users where email = ?').get(email))), true;
      }
      if (p === '/api/admin/users/delete' && M === 'POST') {
        const email = String((await readJson(req)).email || '').toLowerCase();
        if (email === user.email) return json(res, 400, { error: "You can't delete yourself." }), true;
        if (envAdmins.includes(email)) return json(res, 400, { error: 'This admin comes from ADMIN_EMAILS in dashboard/.env — remove them there first.' }), true;
        if (!db.prepare('select 1 from users where email = ?').get(email)) return json(res, 404, { error: 'No such user' }), true;
        db.prepare('delete from sessions where email = ?').run(email); db.prepare('delete from users where email = ?').run(email);
        return json(res, 200, { ok: true }), true;
      }
      if (p === '/api/admin/users' && M === 'POST') {
        const b = await readJson(req), target = db.prepare('select * from users where email = ?').get(String(b.email || '').toLowerCase());
        if (!target) return json(res, 404, { error: 'No such user' }), true;
        if ('name' in b) db.prepare('update users set name = ? where email = ?').run(String(b.name || '').trim().slice(0, 80), target.email);
        if ('department' in b) { if (b.department !== null && !DEPARTMENTS.some(d => d.id === b.department)) return json(res, 400, { error: 'Unknown department' }), true;
          db.prepare('update users set department = ? where email = ?').run(b.department, target.email); }
        if ('isAdmin' in b) { if (target.email === user.email && !b.isAdmin) return json(res, 400, { error: "You can't remove your own admin rights." }), true;
          db.prepare('update users set is_admin = ? where email = ?').run(b.isAdmin ? 1 : 0, target.email); }
        if ('disabled' in b) { if (target.email === user.email) return json(res, 400, { error: "You can't block yourself." }), true;
          db.prepare('update users set disabled = ? where email = ?').run(b.disabled ? 1 : 0, target.email);
          if (b.disabled) db.prepare('delete from sessions where email = ?').run(target.email); }
        return json(res, 200, shape(db.prepare('select * from users where email = ?').get(target.email))), true;
      }
      if (p === '/api/admin/access' && M === 'GET') {
        const access = Object.fromEntries(DEPARTMENTS.map(d => [d.id, db.prepare('select app_key from access where department = ?').all(d.id).map(r => r.app_key)]));
        return json(res, 200, { departments: DEPARTMENTS, access }), true;
      }
      if (p === '/api/admin/access' && M === 'POST') {
        const b = await readJson(req);
        if (!DEPARTMENTS.some(d => d.id === b.department) || !appKeys().includes(b.key)) return json(res, 400, { error: 'Unknown department or app' }), true;
        db.prepare(b.allowed ? 'insert or ignore into access (department, app_key) values (?, ?)' : 'delete from access where department = ? and app_key = ?').run(b.department, b.key);
        return json(res, 200, { ok: true }), true;
      }
    }
    return false;
  }

  function createLoginLink(email) {
    const t = rand();
    db.prepare('insert into login_links (token_hash, email, expires) values (?, ?, ?)').run(sha(t), email.toLowerCase(), Date.now() + 10 * 60e3);
    return `${publicUrl}/auth/link?t=${t}`;
  }

  return { DEPARTMENTS, publicUrl, gateway, baseHost, sessionUser, allowedKeys, canSee, deptsOf, handle, signOut, createLoginLink, stripOwnCookies, _db: db };
}

module.exports = { createAuth, checkClaims, stripOwnCookies, DEPARTMENTS, DEFAULT_ACCESS };
