// Production operations: access control, readiness, disk, retention, logging.
//
//   WT_HOST     interface to listen on (default 127.0.0.1 — this machine only)
//   WT_TOKEN    access token. REQUIRED when WT_HOST is not a loopback address:
//               the server refuses to start exposed without one. Clients send
//               "Authorization: Bearer <token>", or sign in once in the UI
//               (an HttpOnly cookie is set).
//   WT_MIN_FREE_GB   free disk below which new audits are refused (default 1)
//   WT_MAX_QUEUE     audits waiting in the queue before new ones get 429 (default 20)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const HOST = process.env.WT_HOST || '127.0.0.1';
const TOKEN = process.env.WT_TOKEN || '';
const loopback = h => /^(127\.|::1$|localhost$)/.test(h);

function assertSafeBinding() {
  if (!loopback(HOST) && !TOKEN) {
    console.error(`Refusing to start: WT_HOST=${HOST} exposes WebTester+ to the network without WT_TOKEN. Set WT_TOKEN to a long random secret.`);
    process.exit(1);
  }
}

const COOKIE = 'wt_session';
const sessionValue = () => crypto.createHash('sha256').update('wt:' + TOKEN).digest('hex');
const timingSafe = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function cookieOf(req, name) {
  const m = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
}
/* true when the request may proceed. Health checks are always open. */
function authorised(req, p) {
  if (!TOKEN) return true;
  if (p === '/api/health' || p === '/api/ready' || p === '/api/login' || !p.startsWith('/api/')) return true;
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ') && timingSafe(auth.slice(7), TOKEN)) return true;
  return timingSafe(cookieOf(req, COOKIE), sessionValue());
}
function loginCookie(token) {
  if (!TOKEN || !timingSafe(token || '', TOKEN)) return null;
  return `${COOKIE}=${sessionValue()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 86400}${loopback(HOST) ? '' : '; Secure'}`;
}

function diskFreeGb(dir) {
  try { const s = fs.statfsSync(dir); return (s.bavail * s.bsize) / 1e9; } catch { return null; }
}
function assertDisk(dir) {
  const min = Number(process.env.WT_MIN_FREE_GB || 1);
  const free = diskFreeGb(dir);
  if (free != null && free < min) throw Object.assign(new Error(`Only ${free.toFixed(1)} GB of disk is free (at least ${min} GB is needed for an audit's screenshots and data). Free some space, or set a screenshot retention period in Settings.`), { status: 507 });
  return free;
}

/* Screenshots of audits older than `days` are deleted (the findings, scores,
   measurements and exports stay). 0 = keep everything. */
function cleanup(auditsDir, days) {
  if (!days || days <= 0) return { removed: 0 };
  const cutoff = Date.now() - days * 86400e3;
  let removed = 0, bytes = 0;
  let dirs = [];
  try { dirs = fs.readdirSync(auditsDir); } catch { return { removed: 0 }; }
  for (const d of dirs) {
    const full = path.join(auditsDir, d);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (!st.isDirectory() || st.mtimeMs > cutoff) continue;
    for (const f of fs.readdirSync(full)) {
      if (!/\.(jpg|jpeg|png)$/i.test(f)) continue;
      try { bytes += fs.statSync(path.join(full, f)).size; fs.unlinkSync(path.join(full, f)); removed++; } catch { /* in use */ }
    }
  }
  return { removed, mb: Math.round(bytes / 1e6) };
}

// Timestamped logs, so the service log tells you WHEN something happened.
function timestampLogs() {
  for (const k of ['log', 'warn', 'error']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => orig(new Date().toISOString(), ...a);
  }
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

module.exports = { HOST, TOKEN, loopback, assertSafeBinding, authorised, loginCookie, diskFreeGb, assertDisk, cleanup, timestampLogs, securityHeaders };
