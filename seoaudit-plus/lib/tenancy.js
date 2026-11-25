// Workspaces and access (plan v4 module 1; sections 8 and 11).
//
//   organisation → brands (projects) ; user ↔ organisation through a membership
//   with a role: owner | admin | analyst | client (client viewer).
//   • Isolation is enforced in ONE place: every project-scoped request is
//     resolved through canSee()/canEdit() against the caller's memberships, so a
//     route cannot forget a tenant filter. Cross-tenant reads are tested.
//   • Client viewers see only the brands assigned to them, read-only, under the
//     organisation's white-label branding.
//   • Passwords are scrypt-hashed; sessions are random tokens (HTTP-only cookie);
//     API tokens are shown once and stored as SHA-256 hashes.
//   • The audit log records sign-ins, exports, connection changes, role changes,
//     token creation and report shares.
// Auth mode: 'off' (this Mac, single user — every request is the owner of the
// default organisation, as SEO++ works today) or 'on' (sign-in required).
const crypto = require('crypto');
const db = require('../db');

db.db.exec(`
CREATE TABLE IF NOT EXISTS organisation (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, plan TEXT DEFAULT 'internal', branding TEXT DEFAULT '{}', budget_usd_month REAL DEFAULT 0, created_at INTEGER);
CREATE TABLE IF NOT EXISTS app_user (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, name TEXT, pass TEXT, created_at INTEGER, last_login INTEGER, disabled INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS membership (user_id INTEGER NOT NULL, org_id INTEGER NOT NULL, role TEXT NOT NULL, projects TEXT DEFAULT '[]', PRIMARY KEY(user_id, org_id));
CREATE TABLE IF NOT EXISTS app_session (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL, created_at INTEGER);
CREATE TABLE IF NOT EXISTS api_token (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT UNIQUE NOT NULL, org_id INTEGER NOT NULL, user_id INTEGER, label TEXT, scopes TEXT DEFAULT '["read"]', created_at INTEGER, last_used INTEGER, revoked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, org_id INTEGER, user_id INTEGER, actor TEXT, action TEXT, target TEXT, detail TEXT, ip TEXT);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(org_id, at);
`);
try { db.db.exec('ALTER TABLE projects ADD COLUMN org_id INTEGER'); } catch { /* exists */ }

const ROLES = ['owner', 'admin', 'analyst', 'client'];
const EDIT = new Set(['owner', 'admin', 'analyst']);
const ADMIN = new Set(['owner', 'admin']);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const now = () => Date.now();

// ---- bootstrap: a default organisation owns every existing brand ------------------------------
let DEFAULT = null;
function ensureDefault(force = false) {
  // Called on every request in local mode: the writes run once (and when a project is added).
  if (DEFAULT && !force) return DEFAULT;
  DEFAULT = ensureDefaultNow();
  return DEFAULT;
}
function ensureDefaultNow() {
  let org = db.db.prepare('SELECT * FROM organisation ORDER BY id LIMIT 1').get();
  if (!org) {
    const r = db.db.prepare('INSERT INTO organisation(name, branding, created_at) VALUES(?,?,?)').run('Fourth Dimension (4DM)', JSON.stringify({ product: 'SEOAudit++' }), now());
    org = db.db.prepare('SELECT * FROM organisation WHERE id = ?').get(r.lastInsertRowid);
  }
  db.db.prepare('UPDATE projects SET org_id = ? WHERE org_id IS NULL').run(org.id);
  let u = db.db.prepare("SELECT * FROM app_user WHERE email = 'local@this-mac'").get();
  if (!u) { const r = db.db.prepare('INSERT INTO app_user(email, name, created_at) VALUES(?,?,?)').run('local@this-mac', 'This Mac', now()); u = { id: Number(r.lastInsertRowid) }; }
  db.db.prepare("INSERT OR IGNORE INTO membership(user_id, org_id, role) VALUES(?,?, 'owner')").run(u.id, org.id);
  return { org, localUser: u.id };
}
const authOn = () => db.getSetting('auth_mode') === 'on';

// ---- passwords + sessions --------------------------------------------------------------------
function hashPass(p) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(String(p), salt, 32, { N: 16384 }); return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`; }
function checkPass(p, stored) {
  const [, salt, h] = String(stored || '').split('$'); if (!salt || !h) return false;
  const got = crypto.scryptSync(String(p), Buffer.from(salt, 'hex'), 32, { N: 16384 });
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
function createUser({ email, name = '', password, orgId, role = 'analyst', projects = [] }, by) {
  if (!ROLES.includes(role)) throw new Error('unknown role');
  const e = String(email || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('valid email required');
  if (!password || String(password).length < 10) throw new Error('password must be at least 10 characters');
  let u = db.db.prepare('SELECT * FROM app_user WHERE email = ?').get(e);
  if (!u) { const r = db.db.prepare('INSERT INTO app_user(email, name, pass, created_at) VALUES(?,?,?,?)').run(e, name, hashPass(password), now()); u = { id: Number(r.lastInsertRowid) }; }
  db.db.prepare('INSERT INTO membership(user_id, org_id, role, projects) VALUES(?,?,?,?) ON CONFLICT(user_id, org_id) DO UPDATE SET role = excluded.role, projects = excluded.projects')
    .run(u.id, orgId, role, JSON.stringify(projects.map(Number)));
  log(by, 'user.upsert', `user:${u.id}`, { email: e, role, org: orgId, projects });
  return u.id;
}
function login(email, password, ip) {
  const u = db.db.prepare('SELECT * FROM app_user WHERE email = ? AND disabled = 0').get(String(email || '').trim().toLowerCase());
  if (!u || !u.pass || !checkPass(password, u.pass)) { log({ actor: String(email || '').slice(0, 80) }, 'login.failed', '', {}, ip); throw new Error('Email or password is wrong'); }
  const token = crypto.randomBytes(32).toString('hex');
  db.db.prepare('INSERT INTO app_session(token, user_id, expires, created_at) VALUES(?,?,?,?)').run(token, u.id, now() + 14 * 864e5, now());
  db.db.prepare('UPDATE app_user SET last_login = ? WHERE id = ?').run(now(), u.id);
  log({ user_id: u.id }, 'login', `user:${u.id}`, {}, ip);
  return token;
}
const logout = token => db.db.prepare('DELETE FROM app_session WHERE token = ?').run(String(token || ''));

// ---- who is calling ---------------------------------------------------------------------------
const cookieOf = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || ''); return m ? decodeURIComponent(m[1]) : null; };
function principal(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (bearer) {
    const t = db.db.prepare('SELECT * FROM api_token WHERE hash = ? AND revoked = 0').get(crypto.createHash('sha256').update(bearer[1].trim()).digest('hex'));
    if (!t) return null;
    db.db.prepare('UPDATE api_token SET last_used = ? WHERE id = ?').run(now(), t.id);
    return { kind: 'token', token_id: t.id, user_id: t.user_id, orgs: [{ org_id: t.org_id, role: 'analyst', projects: [] }], scopes: j(t.scopes, ['read']) };
  }
  if (!authOn()) {
    const d = ensureDefault();
    return { kind: 'local', user_id: d.localUser, orgs: db.db.prepare('SELECT * FROM membership WHERE user_id = ?').all(d.localUser).map(m => ({ ...m, projects: j(m.projects, []) })), scopes: ['read', 'write'] };
  }
  const tok = cookieOf(req, 'sa_session'); if (!tok) return null;
  const s = db.db.prepare('SELECT * FROM app_session WHERE token = ? AND expires > ?').get(tok, now()); if (!s) return null;
  return { kind: 'session', user_id: s.user_id, orgs: db.db.prepare('SELECT * FROM membership WHERE user_id = ?').all(s.user_id).map(m => ({ ...m, projects: j(m.projects, []) })), scopes: ['read', 'write'] };
}
function roleIn(p, orgId) { const m = (p && p.orgs || []).find(o => o.org_id === orgId); return m ? m.role : null; }
function canSee(p, projectId) {
  const pr = db.db.prepare('SELECT id, org_id FROM projects WHERE id = ?').get(Number(projectId)); if (!pr || !p) return false;
  const m = p.orgs.find(o => o.org_id === pr.org_id); if (!m) return false;
  return m.role !== 'client' || m.projects.includes(pr.id);
}
function canEdit(p, projectId) {
  if (!canSee(p, projectId) || !p.scopes.includes('write')) return false;
  const pr = db.db.prepare('SELECT org_id FROM projects WHERE id = ?').get(Number(projectId));
  return EDIT.has(roleIn(p, pr.org_id));
}
const isAdmin = p => !!p && p.scopes.includes('write') && p.orgs.some(o => ADMIN.has(o.role));
const visibleProjects = p => p ? db.db.prepare('SELECT id FROM projects').all().map(r => r.id).filter(id => canSee(p, id)) : [];
function projectOfRun(runId) { const r = db.db.prepare('SELECT project_id FROM runs WHERE id = ?').get(Number(runId)); return r ? r.project_id : null; }

// ---- organisations, branding, tokens ----------------------------------------------------------
function orgs(p) { return (p ? p.orgs : []).map(m => ({ ...db.db.prepare('SELECT * FROM organisation WHERE id = ?').get(m.org_id), role: m.role })).map(o => ({ ...o, branding: j(o.branding, {}) })); }
function setBranding(p, orgId, branding) {
  if (!ADMIN.has(roleIn(p, orgId))) throw new Error('admins only');
  const b = { product: String(branding.product || 'SEOAudit++').slice(0, 40), logo_url: /^https:\/\//.test(branding.logo_url || '') ? branding.logo_url : '', accent: /^#[0-9a-f]{6}$/i.test(branding.accent || '') ? branding.accent : '', footer: String(branding.footer || '').slice(0, 200) };
  db.db.prepare('UPDATE organisation SET branding = ? WHERE id = ?').run(JSON.stringify(b), orgId);
  log(p, 'org.branding', `org:${orgId}`, b);
  return b;
}
function brandingFor(p) {
  const first = (p && p.orgs || [])[0]; if (!first) return { product: 'SEOAudit++' };
  const o = db.db.prepare('SELECT branding FROM organisation WHERE id = ?').get(first.org_id);
  return { product: 'SEOAudit++', ...j(o && o.branding, {}), client: first.role === 'client' };
}
function createToken(p, orgId, label = 'API token', scopes = ['read']) {
  if (!ADMIN.has(roleIn(p, orgId))) throw new Error('admins only');
  const raw = `sa_${crypto.randomBytes(24).toString('base64url')}`;
  db.db.prepare('INSERT INTO api_token(hash, org_id, user_id, label, scopes, created_at) VALUES(?,?,?,?,?,?)').run(crypto.createHash('sha256').update(raw).digest('hex'), orgId, p.user_id, String(label).slice(0, 80), JSON.stringify(scopes.filter(s => ['read'].includes(s))), now());
  log(p, 'token.create', `org:${orgId}`, { label });
  return raw; // shown once
}
const tokens = orgId => db.db.prepare('SELECT id, label, scopes, created_at, last_used, revoked FROM api_token WHERE org_id = ? ORDER BY id DESC').all(orgId);
function revokeToken(p, id) { const t = db.db.prepare('SELECT org_id FROM api_token WHERE id = ?').get(id); if (!t || !ADMIN.has(roleIn(p, t.org_id))) throw new Error('admins only'); db.db.prepare('UPDATE api_token SET revoked = 1 WHERE id = ?').run(id); log(p, 'token.revoke', `token:${id}`, {}); }
const members = orgId => db.db.prepare('SELECT m.user_id, m.role, m.projects, u.email, u.name, u.last_login FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.org_id = ?').all(orgId).map(m => ({ ...m, projects: j(m.projects, []) }));

// ---- audit log ---------------------------------------------------------------------------------
function log(p, action, target = '', detail = {}, ip = '') {
  try {
    const org = p && p.orgs && p.orgs[0] ? p.orgs[0].org_id : null;
    db.db.prepare('INSERT INTO audit_log(at, org_id, user_id, actor, action, target, detail, ip) VALUES(?,?,?,?,?,?,?,?)')
      .run(now(), org, p && p.user_id || null, p && p.actor || (p && p.kind) || '', action, String(target), JSON.stringify(detail).slice(0, 4000), String(ip || ''));
  } catch { /* never block the action on logging */ }
}
const auditLog = (orgId, limit = 200) => db.db.prepare('SELECT a.*, u.email FROM audit_log a LEFT JOIN app_user u ON u.id = a.user_id WHERE a.org_id = ? OR a.org_id IS NULL ORDER BY a.id DESC LIMIT ?').all(orgId, limit);

module.exports = { ROLES, ensureDefault, authOn, principal, canSee, canEdit, isAdmin, visibleProjects, projectOfRun, roleIn, login, logout, createUser, hashPass, checkPass,
  orgs, setBranding, brandingFor, createToken, tokens, revokeToken, members, log, auditLog, cookieOf };
