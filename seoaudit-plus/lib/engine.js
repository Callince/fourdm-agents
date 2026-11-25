// The AI engine and its GPU manager (architecture plan v4, section 10) — multi-model.
//
// SEOAudit++ runs several models, one per kind of work, as SEO++ does. Each model
// lives on an ENDPOINT: this Mac (Ollama, "local"), an E2E Networks TIR endpoint
// (India, vLLM, scale-to-zero — the primary cloud route), a RunPod Serverless
// endpoint (per-second, the automatic backup) or any private OpenAI/Ollama URL.
// Roles (fast / analyst / strategist / embed) map to endpoints; the capability
// registry (models.js) maps every agent to a role. Every endpoint has its own
// lifecycle, queue, liveness check, cost meter and optional failover endpoint.
// Nothing about the engine — product, model tags, hosts, ports — leaves the
// server: users see "AI engine", tier names and role names (publicView/scrub).
//
// Lifecycle per endpoint:  asleep → waking → ready → draining → asleep
//   • Wake only on demand (an audit, an AI feature, the nightly batch). An audit
//     pre-warms the endpoints its AI stages will use while the crawl runs.
//   • Leases (global): renewed by heartbeat every 60 s, expire after 3 misses.
//   • The PRIMARY endpoint stays on while any lease is active (plan §10);
//     secondary endpoints (large GPUs) sleep after their own idle limit even
//     during an audit, so an 8-GPU node is never held open by a crawl.
//   • 4-hour confirmation, daily / monthly spend caps across all endpoints,
//     an independent watchdog per endpoint, cost per session in gpu_session.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const db = require('../db');
const keys = require('./keys');

const ROOT = path.join(__dirname, '..');
const BIN = process.env.SA_ENGINE_BIN || path.join(ROOT, 'engine', 'bin', 'ollama');
const MODELS_DIR = path.join(db.DATA_DIR, 'engine', 'models');
const LOCAL_PORT = Number(process.env.SA_ENGINE_PORT || 11435);
const HEARTBEAT_MS = 60e3, MISSES = 3;

db.db.exec(`
CREATE TABLE IF NOT EXISTS gpu_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT, started_at INTEGER, ready_at INTEGER, ended_at INTEGER,
  seconds REAL DEFAULT 0, rate_usd_h REAL DEFAULT 0, cost_usd REAL DEFAULT 0, end_reason TEXT);
CREATE TABLE IF NOT EXISTS gpu_lease (
  id TEXT PRIMARY KEY, session_id INTEGER, holder TEXT, kind TEXT, user TEXT, tenant TEXT,
  started_at INTEGER, last_heartbeat INTEGER, released_at INTEGER, release_reason TEXT);
CREATE TABLE IF NOT EXISTS gpu_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, session_id INTEGER, from_state TEXT, to_state TEXT, reason TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS ai_batch (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, payload TEXT, status TEXT DEFAULT 'queued', result TEXT,
  queued_at INTEGER, done_at INTEGER, error TEXT);
`);
for (const sql of ['ALTER TABLE gpu_session ADD COLUMN endpoint TEXT', 'ALTER TABLE gpu_event ADD COLUMN endpoint TEXT']) { try { db.db.exec(sql); } catch { /* exists */ } }

const setting = (k, d) => { const v = db.getSetting(k); return v === '' || v == null ? d : v; };
const num = (k, d) => { const v = Number(setting(k, d)); return Number.isFinite(v) ? v : d; };
const jparse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

// ---- roles ---------------------------------------------------------------------------------
const ROLES = {
  fast: { label: 'Fast model', setting: 'engine_model_fast', def: 'qwen3:4b-instruct-2507-q4_K_M', ctx: 8192 },
  analyst: { label: 'Analyst model', setting: 'engine_model_analyst', def: 'qwen3:4b-instruct-2507-q4_K_M', ctx: 16384 },
  strategist: { label: 'Strategist model', setting: 'engine_model_strategist', def: 'qwen3:4b-instruct-2507-q4_K_M', ctx: 16384 },
  embed: { label: 'Embedding model', setting: 'engine_model_embed', def: 'qwen3-embedding:0.6b', ctx: 8192 }
};
const roleModelLocal = role => setting((ROLES[role] || ROLES.analyst).setting, (ROLES[role] || ROLES.analyst).def);

// ---- endpoints --------------------------------------------------------------------------------
// `engine_endpoints` (JSON list) defines the GPU layout; without it, one endpoint
// "main" is built from the single-provider settings (this Mac by default).
// An endpoint: { id, tier, provider: local|e2e|runpod|remote, url, endpoint_id, model,
//   token_key, rate, tail_s, ctx, coldstart_s, parallel, idle_min, fallback, gpu }
function legacyMain() {
  const p = setting('engine_provider', 'local');
  const base = { id: 'main', tier: 'Main', provider: PROVIDERS[p] ? p : 'local' };
  if (p === 'e2e') Object.assign(base, { url: setting('engine_e2e_url', ''), model: setting('engine_e2e_model', ''), token_key: 'e2e_tir_token', rate: num('engine_rate_e2e', 1.22), tail_s: num('engine_e2e_idle_s', 300), ctx: num('engine_e2e_ctx', 32768) });
  if (p === 'runpod') Object.assign(base, { endpoint_id: setting('engine_runpod_endpoint_id', ''), model: setting('engine_runpod_model', ''), token_key: 'runpod_key', rate: num('engine_rate_runpod', 1.75), tail_s: num('engine_runpod_idle_s', 5), ctx: num('engine_runpod_ctx', 32768), parallel: num('engine_runpod_parallel', 8) });
  if (p === 'remote') Object.assign(base, { url: setting('engine_remote_url', ''), token_key: 'engine_token' });
  const fb = setting('engine_fallback_provider', '');
  const list = [base];
  if (fb && fb !== p && PROVIDERS[fb]) {
    const f = { id: 'backup', tier: 'Backup', provider: fb, backupOnly: true };
    if (fb === 'runpod') Object.assign(f, { endpoint_id: setting('engine_runpod_endpoint_id', ''), model: setting('engine_runpod_model', '') || base.model, token_key: 'runpod_key', rate: num('engine_rate_runpod', 1.75), tail_s: num('engine_runpod_idle_s', 5) });
    if (fb === 'e2e') Object.assign(f, { url: setting('engine_e2e_url', ''), model: setting('engine_e2e_model', '') || base.model, token_key: 'e2e_tir_token', rate: num('engine_rate_e2e', 1.22), tail_s: num('engine_e2e_idle_s', 300) });
    if (fb === 'remote') Object.assign(f, { url: setting('engine_remote_url', ''), token_key: 'engine_token' });
    list.push(f); base.fallback = 'backup';
  }
  return list;
}
function endpoints() {
  const list = jparse(setting('engine_endpoints', ''), null);
  const eps = Array.isArray(list) && list.length ? list.filter(e => e && e.id && PROVIDERS[e.provider]) : legacyMain();
  // Embeddings always run on this computer (plan §10: embedding models on the CPU layer).
  if (!eps.some(e => e.provider === 'local')) eps.push({ id: 'local', tier: 'This computer', provider: 'local', internal: true });
  return eps;
}
const epById = id => endpoints().find(e => e.id === id) || null;
const primary = () => endpoints().find(e => !e.internal && !e.backupOnly) || endpoints()[0];
function endpointForRole(role) {
  if (role === 'embed') return endpoints().find(e => e.provider === 'local');
  const id = setting(`engine_role_${role}`, '');
  return (id && epById(id)) || primary();
}
const isOpenAI = ep => (PROVIDERS[ep.provider] || {}).protocol === 'openai' || ep.protocol === 'openai';
function modelFor(ep, role) { return ep.provider === 'local' ? roleModelLocal(role) : (ep.model || roleModelLocal(role)); }
function ctxFor(ep, role) {
  const o = num(`engine_ctx_${role}`, 0); if (o > 0 && ep.provider === 'local') return o;
  return ep.provider === 'local' ? (ROLES[role] || ROLES.analyst).ctx : (Number(ep.ctx) || 32768);
}
const roleModel = role => modelFor(endpointForRole(role), role);
const roleCtx = role => ctxFor(endpointForRole(role), role);

// ---- providers ------------------------------------------------------------------------------------
async function ping(endpoint, token, ms = 3000, protocol = 'ollama') {
  if (!endpoint) return false;
  try {
    const r = await fetch(endpoint + (protocol === 'openai' ? '/v1/models' : '/api/version'), { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch { return false; }
}
let child = null;
const PIDFILE = path.join(db.DATA_DIR, 'engine', 'engine.pid');
function killStrayLocal() {
  try { const pid = Number(fs.readFileSync(PIDFILE, 'utf8')); if (pid) process.kill(pid, 'SIGTERM'); } catch { /* none */ }
  try { fs.unlinkSync(PIDFILE); } catch { /* none */ }
}
const localAlive = () => !!(child && child.exitCode === null && !child.killed);
// A scale-to-zero cloud endpoint is woken by its first request; poll until it answers.
async function wakeOpenAI(ep, base, token, coldS, model) {
  if (!base) throw new Error('GPU endpoint address not configured');
  if (!token) throw new Error('GPU endpoint token not set');
  const until = Date.now() + coldS * 1000;
  while (Date.now() < until) {
    if (await ping(base, token, 15000, 'openai')) return { endpoint: base, token };
    fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 }), signal: AbortSignal.timeout(60000) }).catch(() => {});
    await new Promise(r => setTimeout(r, 8000));
  }
  throw new Error('GPU endpoint did not come up in time');
}
const PROVIDERS = {
  local: {
    label: 'This computer',
    rate: ep => Number(ep.rate) || num('engine_rate_local', 0), tail: () => 0,
    base: () => `http://127.0.0.1:${LOCAL_PORT}`,
    async start() {
      const ep = this.base();
      if (localAlive() && await ping(ep)) return { endpoint: ep };
      // Something answering that we did not start (left over from a previous server
      // process) is stopped first, so the engine we track is the one we own.
      if (await ping(ep)) { killStrayLocal(); try { require('child_process').execSync(`lsof -ti tcp:${LOCAL_PORT} -sTCP:LISTEN | xargs kill 2>/dev/null`); } catch { /* none */ } for (let i = 0; i < 20 && await ping(ep, null, 500); i++) await new Promise(r => setTimeout(r, 250)); }
      if (!fs.existsSync(BIN)) throw new Error('AI engine is not installed');
      fs.mkdirSync(MODELS_DIR, { recursive: true });
      const log = fs.openSync(path.join(db.DATA_DIR, 'engine', 'engine.log'), 'a');
      child = spawn(BIN, ['serve'], {
        env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${LOCAL_PORT}`, OLLAMA_MODELS: MODELS_DIR, OLLAMA_KEEP_ALIVE: '15m',
          OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '2', OLLAMA_NOPRUNE: '1', OLLAMA_NO_CLOUD: '1' },
        stdio: ['ignore', log, log], detached: false
      });
      fs.writeFileSync(PIDFILE, String(child.pid));
      child.on('exit', () => { child = null; try { fs.unlinkSync(PIDFILE); } catch { /* gone */ } });
      for (let i = 0; i < 60; i++) { if (await ping(ep, null, 1000)) return { endpoint: ep }; await new Promise(r => setTimeout(r, 500)); }
      throw new Error('AI engine did not start');
    },
    async stop() {
      if (child) { child.kill('SIGTERM'); await new Promise(r => setTimeout(r, 1500)); if (child) child.kill('SIGKILL'); }
      killStrayLocal();
    },
    async status() { return (await ping(this.base(), null, 5000)) ? 'running' : 'stopped'; }
  },
  // E2E Networks TIR Model Endpoint (India): vLLM, Hourly billing, Active Workers 0
  // (E2E scales it to zero). OpenAI-compatible, bearer token. E2E GPU NODES are not
  // used: a powered-off node keeps billing until it is deleted.
  e2e: {
    label: 'Rented GPU — E2E Networks TIR (India)', protocol: 'openai',
    rate: ep => Number(ep.rate) || num('engine_rate_e2e', 1.22), tail: ep => Number(ep.tail_s ?? num('engine_e2e_idle_s', 300)),
    base: ep => String(ep.url || '').replace(/\/+$/, ''),
    async start(ep) { return wakeOpenAI(ep, this.base(ep), keys.get(ep.token_key || 'e2e_tir_token'), Number(ep.coldstart_s) || num('engine_e2e_coldstart_s', 1200), ep.model); },
    async stop() { /* E2E scales the endpoint to zero after its idle timeout */ },
    async status(ep) { return (await ping(this.base(ep), keys.get(ep.token_key || 'e2e_tir_token'), 8000, 'openai')) ? 'running' : 'stopped'; }
  },
  // RunPod Serverless (backup): vLLM worker, Flex workers (scale to zero, per second).
  // RunPod Serverless: the official vLLM worker on Flex workers (scale to zero,
  // billed per second). Calls go through the JOB QUEUE (/run + /status) with the
  // worker's generic route proxy, because RunPod's synchronous /openai route sits
  // behind a ~100 s edge timeout that a cold start or a long audit write-up exceeds
  // (Cloudflare 524). "Ready" = the endpoint answers /health; queued jobs wait for a
  // worker, so a cold start never fails a call.
  runpod: {
    label: 'Rented GPU — RunPod Serverless', protocol: 'runpod-queue',
    rate: ep => Number(ep.rate) || num('engine_rate_runpod', 1.75), tail: ep => Number(ep.tail_s ?? num('engine_runpod_idle_s', 5)),
    base: ep => ep.endpoint_id ? `${setting('engine_runpod_api', 'https://api.runpod.ai/v2')}/${ep.endpoint_id}` : String(ep.url || '').replace(/\/+$/, ''),
    async health(ep) {
      const r = await fetch(this.base(ep) + '/health', { headers: { Authorization: `Bearer ${keys.get(ep.token_key || 'runpod_key')}` }, signal: AbortSignal.timeout(15000) });
      return r.ok ? r.json() : null;
    },
    async start(ep) {
      if (!ep.endpoint_id) throw new Error('GPU endpoint id not configured');
      const token = keys.get(ep.token_key || 'runpod_key'); if (!token) throw new Error('GPU provider key not set');
      for (let i = 0; i < 5; i++) { try { if (await this.health(ep)) return { endpoint: this.base(ep), token }; } catch { /* retry */ } await new Promise(r => setTimeout(r, 3000)); }
      throw new Error('GPU endpoint did not answer');
    },
    async stop() { /* Flex workers scale to zero after the idle timeout */ },
    async status(ep) { try { const h = await this.health(ep); const w = (h && h.workers) || {}; return (w.running || 0) + (w.idle || 0) + (w.initializing || 0) > 0 ? 'running' : 'stopped'; } catch { return 'unknown'; } }
  },
  // Any private Ollama- or OpenAI-compatible URL (a GPU box over Tailscale…).
  remote: {
    label: 'Private GPU server',
    rate: ep => Number(ep.rate) || num('engine_rate_remote', 0.8), tail: () => 0,
    base: ep => String(ep.url || '').replace(/\/+$/, ''),
    async start(ep) {
      const b = this.base(ep), token = keys.get(ep.token_key || 'engine_token'); if (!b) throw new Error('GPU server address not configured');
      for (let i = 0; i < 60; i++) { if (await ping(b, token, 5000, ep.protocol)) return { endpoint: b, token }; await new Promise(r => setTimeout(r, 2000)); }
      throw new Error('GPU server did not answer');
    },
    async stop() { /* the server's own */ },
    async status(ep) { return (await ping(this.base(ep), keys.get(ep.token_key || 'engine_token'), 3000, ep.protocol)) ? 'running' : 'stopped'; }
  }
};

// ---- per-endpoint state ------------------------------------------------------------------------------
const STATES = new Map();
function st(id) {
  if (!STATES.has(id)) STATES.set(id, { id, state: 'asleep', session: null, endpoint: null, token: null, since: Date.now(), lastActivity: 0, error: null, waking: null, inflight: 0, queued: 0, waiters: [], misses: 0, active: null });
  return STATES.get(id);
}
const G = { confirmUntil: 0, confirmAsked: 0 };
const leases = new Map();

function event(S, to, reason, detail = '') {
  const from = S.state; S.state = to; S.since = Date.now();
  db.db.prepare('INSERT INTO gpu_event(at, session_id, from_state, to_state, reason, detail, endpoint) VALUES(?,?,?,?,?,?,?)')
    .run(Date.now(), S.session ? S.session.id : null, from, to, reason, String(detail).slice(0, 500), S.id);
}
const liveLeases = () => {
  const now = Date.now();
  for (const [id, l] of leases) if (now - l.beat > HEARTBEAT_MS * MISSES) release(id, 'heartbeat missed');
  return [...leases.values()];
};
function sessionCost(s, until = Date.now()) {
  const end = s.ended_at || until;
  const seconds = Math.max(0, (end - s.started_at) / 1000);
  return { seconds, cost: seconds / 3600 * (s.rate_usd_h || 0) };
}
function spent(sinceMs) {
  const rows = db.db.prepare('SELECT * FROM gpu_session WHERE started_at >= ? OR ended_at IS NULL').all(sinceMs);
  return rows.reduce((a, s) => a + (s.ended_at ? s.cost_usd : sessionCost(s).cost), 0);
}
function caps() {
  const d = new Date(), day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const daily = num('engine_cap_daily_usd', 25), monthly = num('engine_cap_monthly_usd', 300);
  const today = spent(day), mtd = spent(month);
  return { daily, monthly, today, mtd, hit: (daily > 0 && today >= daily) || (monthly > 0 && mtd >= monthly) };
}
const cfgOf = S => S.active || epById(S.id) || { id: S.id, provider: 'local' };
const prov = S => PROVIDERS[cfgOf(S).provider] || PROVIDERS.local;
function openSession(S, ep, reason) {
  const ins = db.db.prepare('INSERT INTO gpu_session(provider, started_at, rate_usd_h, endpoint) VALUES(?,?,?,?)').run(ep.provider, Date.now(), PROVIDERS[ep.provider].rate(ep), S.id);
  S.session = db.db.prepare('SELECT * FROM gpu_session WHERE id = ?').get(ins.lastInsertRowid);
  event(S, 'waking', reason);
}
function closeSession(S, reason, tailMs = 0) {
  if (!S.session) return;
  const s = { ...S.session, ended_at: Date.now() + tailMs }, c = sessionCost(s);
  db.db.prepare('UPDATE gpu_session SET ended_at = ?, seconds = ?, cost_usd = ?, end_reason = ? WHERE id = ?').run(s.ended_at, c.seconds, c.cost, reason, s.id);
  if (c.cost || c.seconds) { try { require('./store').ledger({ source: 'ai-engine', kind: 'gpu_seconds', units: c.seconds, cost: c.cost, ref: `session:${s.id}:${S.id}` }); } catch { /* best-effort */ } }
  S.session = null;
}

async function wakeEp(id, reason) {
  const S = st(id);
  if (S.state === 'ready') return S;
  if (S.waking) { await S.waking; return S; }
  if (caps().hit) { const e = new Error('AI budget for this period is used up — an admin can raise the cap in Settings'); e.cap = true; throw e; }
  S.waking = (async () => {
    let ep = epById(id); if (!ep) throw new Error('unknown AI endpoint');
    S.active = ep;
    openSession(S, ep, reason);
    try {
      let started;
      try { started = await PROVIDERS[ep.provider].start(ep); }
      catch (e) {
        // Automatic failover: this endpoint did not come up — use its backup once.
        const fb = ep.fallback && epById(ep.fallback);
        if (!fb) throw e;
        console.error(`[engine] ${id} failed (${e.message}); failing over to ${fb.id}`);
        closeSession(S, 'did not start — failed over');
        S.active = { ...fb, id };   // same tier, the backup's provider and model
        openSession(S, fb, 'failover to the backup GPU');
        started = await PROVIDERS[fb.provider].start(fb);
      }
      S.endpoint = started.endpoint; S.token = started.token || null; S.error = null;
      db.db.prepare('UPDATE gpu_session SET ready_at = ? WHERE id = ?').run(Date.now(), S.session.id);
      event(S, 'ready', 'engine answered');
      S.lastActivity = Date.now();
    } catch (e) {
      S.error = e.message; await sleepEp(id, 'failed to wake: ' + e.message); throw e;
    } finally { S.waking = null; }
  })();
  await S.waking;
  return S;
}
async function sleepEp(id, reason) {
  const S = st(id);
  if (S.state === 'asleep' && !S.session) return;
  event(S, 'draining', reason);
  const p = prov(S), cfg = cfgOf(S);
  try { await p.stop(cfg); } catch (e) { S.error = e.message; }
  // A provider that scales itself to zero keeps billing for its idle timeout after our last request.
  closeSession(S, reason, (p.tail ? p.tail(cfg) : 0) * 1000);
  S.endpoint = null; S.token = null; S.active = null;
  event(S, 'asleep', reason);
}
async function lost(S, reason) {
  if (S.state === 'asleep') return;
  console.error(`[engine] ${S.id}: ${reason}`);
  closeSession(S, reason);
  S.endpoint = null; S.token = null; if (cfgOf(S).provider === 'local') child = null; S.active = null;
  event(S, 'asleep', reason);
}

// ---- leases ---------------------------------------------------------------------------------------
function acquire({ holder = 'app', kind = 'feature', user = '', tenant = '' } = {}) {
  const id = crypto.randomUUID(), now = Date.now();
  leases.set(id, { id, holder, kind, user, tenant, started: now, beat: now });
  const pS = st(primary().id);
  db.db.prepare('INSERT INTO gpu_lease(id, session_id, holder, kind, user, tenant, started_at, last_heartbeat) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, pS.session ? pS.session.id : null, holder, kind, user, tenant, now, now);
  return id;
}
function heartbeat(id) {
  const l = leases.get(id); if (!l) return false;
  l.beat = Date.now();
  db.db.prepare('UPDATE gpu_lease SET last_heartbeat = ? WHERE id = ?').run(l.beat, id);
  return true;
}
function release(id, reason = 'released') {
  if (!leases.has(id)) return false;
  leases.delete(id);
  db.db.prepare('UPDATE gpu_lease SET released_at = ?, release_reason = ? WHERE id = ?').run(Date.now(), reason, id);
  return true;
}
function releaseUser(user) { let n = 0; for (const [id, l] of leases) if (l.user === user && l.kind !== 'audit') { release(id, 'user stopped'); n++; } return n; }
async function withLease(meta, fn) {
  const id = acquire(meta);
  const t = setInterval(() => heartbeat(id), HEARTBEAT_MS / 2); t.unref();
  try { return await fn(id); } finally { clearInterval(t); release(id, 'job finished'); }
}

// ---- per-endpoint queue ------------------------------------------------------------------------------
const slots = S => cfgOf(S).provider === 'local' ? 1 : (Number(cfgOf(S).parallel) || num('engine_parallel', 4));
async function slot(S) {
  if (S.inflight < slots(S)) { S.inflight++; return; }
  S.queued++;
  await new Promise(r => S.waiters.push(r));
  S.queued--; S.inflight++;
}
function unslot(S) { S.inflight--; S.lastActivity = Date.now(); const w = S.waiters.shift(); if (w) w(); }

// ---- calls ---------------------------------------------------------------------------------------------
const estTokens = s => Math.ceil(String(s || '').length / 3.6);
// Fit a prompt into the model's window: keep the instructions and the tail (where
// the required JSON shape is stated), trim the evidence in the middle.
function fit(system, user, ctx, maxOut) {
  const budget = ctx - maxOut - estTokens(system) - 64;
  if (estTokens(user) <= budget) return { user, trimmed: 0 };
  const keep = Math.max(1000, Math.floor(budget * 3.6));
  const tail = user.slice(-Math.min(4000, Math.floor(keep * 0.35)));
  const head = user.slice(0, keep - tail.length - 80);
  return { user: `${head}\n…[evidence shortened to fit the model]…\n${tail}`, trimmed: user.length - head.length - tail.length };
}
async function post(S, p, body, timeoutMs) {
  const headers = { 'Content-Type': 'application/json' };
  if (S.token) headers.Authorization = `Bearer ${S.token}`;
  const r = await fetch(S.endpoint + p, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch { /* error text */ }
  if (!r.ok) {
    const msg = String((j.error && (j.error.message || j.error)) || text || r.status);
    console.error(`[engine] ${S.id} ${p} → HTTP ${r.status}: ${msg.slice(0, 300)}`);
    if (r.status === 404 && /model/i.test(msg)) { const e = new Error('the AI engine is missing a required model'); e.permanent = true; throw e; }
    throw new Error(`AI engine error (${r.status})`);
  }
  return j;
}
const NETWORK = /fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|other side closed/i;
async function guarded(id, meta, fn) {
  const own = liveLeases().length ? null : acquire({ holder: meta.holder || 'call', kind: 'call' });
  try {
    let S = await wakeEp(id, meta.reason || 'AI request');
    await slot(S);
    try { return await fn(S); }
    catch (e) {
      // The endpoint went away under us (stopped, crashed, GPU reclaimed): wake it again, retry once.
      if (!NETWORK.test(String(e && (e.cause && e.cause.code || e.message)))) throw e;
      await lost(S, 'engine stopped answering during a call');
      S = await wakeEp(id, 're-woken after the engine stopped');
      return await fn(S);
    } finally { unslot(st(id)); }
  } finally { if (own) release(own, 'call finished'); }
}

// One RunPod queue job: submit to /run, poll /status until it finishes. The worker's
// output is the vLLM response (sometimes wrapped in a list or as a JSON string).
async function runpodJob(S, input, timeoutMs) {
  const h = { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}` };
  let sub, sj = {};
  for (let i = 0; i < 3; i++) {
    try {
      sub = await fetch(S.endpoint + '/run', { method: 'POST', headers: h, body: JSON.stringify({ input, policy: { executionTimeout: Math.min(timeoutMs, 3600e3), ttl: 2 * 3600e3 } }), signal: AbortSignal.timeout(30000) });
      sj = await sub.json().catch(() => ({}));
      if (sub.ok && sj.id) break;
      if (sub.status < 500 && sub.status !== 429) break;            // a 4xx will not fix itself
    } catch (e) { if (i === 2) throw new Error(`AI engine unreachable (${e.message})`); }
    await new Promise(r => setTimeout(r, 2000 * (i + 1)));
  }
  if (!sub.ok || !sj.id) { console.error(`[engine] runpod /run → ${sub.status}: ${JSON.stringify(sj).slice(0, 300)}`); throw new Error(`AI engine error (${sub.status})`); }
  const until = Date.now() + timeoutMs;
  // Polled every 1–2.5 s (a /status call is free and instant): a finished check is
  // picked up within ~2 s instead of up to 8 s. A failed or slow status call (network
  // blip, RunPod 5xx) is just skipped — the job keeps running on the GPU — and the
  // job is given up only after 5 consecutive failures.
  let wait = 1000, bad = 0;
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, wait)); wait = Math.min(wait * 1.25, 2500);
    let st = {};
    try {
      const r = await fetch(`${S.endpoint}/status/${sj.id}`, { headers: h, signal: AbortSignal.timeout(15000) });
      st = await r.json().catch(() => ({}));
      if (!r.ok && !st.status) throw new Error(`HTTP ${r.status}`);
      bad = 0;
    } catch (e) {
      if (++bad >= 5) { console.error(`[engine] runpod status unreachable 5× (${e.message})`); break; }
      continue;
    }
    if (st.status === 'COMPLETED') {
      let out = st.output;
      if (Array.isArray(out)) out = out.find(x => x && (x.choices || typeof x === 'string')) || out[0];
      if (typeof out === 'string') { try { out = JSON.parse(out); } catch { out = { choices: [{ message: { content: out } }] }; } }
      if (out && out.output && !out.choices) out = out.output;
      return { ...(out || {}), _queue_ms: st.delayTime, _exec_ms: st.executionTime };
    }
    if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(st.status)) { console.error(`[engine] runpod job ${st.status}: ${JSON.stringify(st.error || st.output || '').slice(0, 400)}`); throw new Error(`AI engine job ${String(st.status).toLowerCase()}`); }
  }
  fetch(`${S.endpoint}/cancel/${sj.id}`, { method: 'POST', headers: h }).catch(() => {});
  throw new Error('AI engine job timed out');
}

async function chat(role, system, user, { maxTokens = 4000, json = true, timeoutMs = 900000, temperature = null } = {}) {
  const ep = endpointForRole(role);
  return guarded(ep.id, { reason: `AI request (${(ROLES[role] || {}).label || role})` }, async S => {
    const cfg = cfgOf(S), model = modelFor(cfg, role), ctx = ctxFor(cfg, role);
    const maxOut = Math.min(maxTokens, Math.floor(ctx / 2), cfg.provider === 'local' ? num('engine_max_out', 6000) : num('engine_max_out_cloud', 16000));
    const f = fit(system, user, ctx, maxOut);
    const t0 = Date.now();
    const temp = temperature != null ? temperature : 0.3;
    const messages = [{ role: 'system', content: system }, { role: 'user', content: f.user }];
    if (cfg.provider === 'runpod') {
      const body = { model, messages, max_tokens: maxOut, temperature: temp, seed: 7, ...(json ? { response_format: { type: 'json_object' } } : {}) };
      const j = await runpodJob(S, { route: '/v1/chat/completions', method: 'POST', body }, timeoutMs);
      const ch = (j.choices || [])[0] || {};
      const text = (ch.message && ch.message.content) || '';
      if (!text.trim()) throw new Error('AI engine returned an empty reply');
      return { text, usage: { prompt_tokens: (j.usage || {}).prompt_tokens || 0, completion_tokens: (j.usage || {}).completion_tokens || 0 }, cost: 0, model, role, tier: cfg.tier || S.id, provider: 'engine', ms: Date.now() - t0, truncated: ch.finish_reason === 'length', trimmed: f.trimmed, queue_ms: j._queue_ms, exec_ms: j._exec_ms };
    }
    if (isOpenAI(cfg)) {
      const j = await post(S, '/v1/chat/completions', { model, messages, max_tokens: maxOut, temperature: temp, seed: 7, ...(json ? { response_format: { type: 'json_object' } } : {}) }, timeoutMs);
      const ch = (j.choices || [])[0] || {};
      const text = (ch.message && ch.message.content) || '';
      if (!text.trim()) throw new Error('AI engine returned an empty reply');
      return { text, usage: { prompt_tokens: (j.usage || {}).prompt_tokens || 0, completion_tokens: (j.usage || {}).completion_tokens || 0 }, cost: 0, model, role, tier: cfg.tier || S.id, provider: 'engine', ms: Date.now() - t0, truncated: ch.finish_reason === 'length', trimmed: f.trimmed };
    }
    const j = await post(S, '/api/chat', { model, stream: false, ...(json ? { format: 'json' } : {}), options: { num_ctx: ctx, num_predict: maxOut, temperature: temp, seed: 7 }, messages }, timeoutMs);
    const text = (j.message && j.message.content) || '';
    if (!text.trim()) throw new Error('AI engine returned an empty reply');
    return { text, usage: { prompt_tokens: j.prompt_eval_count || 0, completion_tokens: j.eval_count || 0 }, cost: 0, model, role, tier: cfg.tier || S.id, provider: 'engine', ms: Date.now() - t0, truncated: j.done_reason === 'length', trimmed: f.trimmed };
  });
}
async function embed(texts, { timeoutMs = 300000 } = {}) {
  const ep = endpointForRole('embed'), model = roleModelLocal('embed');
  const out = [];
  for (let i = 0; i < texts.length; i += 64) {
    const part = texts.slice(i, i + 64);
    const j = await guarded(ep.id, { reason: 'embeddings' }, S => post(S, '/api/embed', { model, input: part }, timeoutMs));
    out.push(...(j.embeddings || []));
  }
  return out;
}
// Which models each endpoint actually serves (for the connection test).
async function installed() {
  const out = [];
  for (const ep of endpoints()) {
    try {
      const S = await wakeEp(ep.id, 'model check');
      const headers = S.token ? { Authorization: `Bearer ${S.token}` } : {};
      if (cfgOf(S).provider === 'runpod') { out.push({ name: cfgOf(S).model, endpoint: ep.id }); continue; }
      if (isOpenAI(cfgOf(S))) { const r = await fetch(S.endpoint + '/v1/models', { headers, signal: AbortSignal.timeout(15000) }); out.push(...((await r.json()).data || []).map(m => ({ name: m.id, endpoint: ep.id }))); }
      else { const r = await fetch(S.endpoint + '/api/tags', { headers, signal: AbortSignal.timeout(10000) }); out.push(...((await r.json()).models || []).map(m => ({ name: m.name, endpoint: ep.id }))); }
    } catch { /* reported as missing */ }
  }
  return out;
}
// What each endpoint must serve, given the role mapping.
function required() {
  const need = [];
  for (const r of Object.keys(ROLES)) { const ep = endpointForRole(r); need.push({ endpoint: ep.id, model: modelFor(ep, r) }); }
  return need.filter((x, i, a) => a.findIndex(y => y.endpoint === x.endpoint && y.model === x.model) === i);
}

// ---- control loop + watchdog ----------------------------------------------------------------------
let tickT = null, dogT = null;
async function tick() {
  const live = liveLeases();
  const prim = primary().id;
  for (const ep of endpoints()) {
    const S = st(ep.id);
    if (S.state !== 'ready') continue;
    const cfg = cfgOf(S);
    if (!S.inflight) {
      const alive = cfg.provider === 'runpod' ? !!(await PROVIDERS.runpod.health(cfg).catch(() => null)) : await ping(S.endpoint, S.token, 10000, isOpenAI(cfg) ? 'openai' : 'ollama');
      const proc = cfg.provider === 'local' && localAlive();
      S.misses = alive || proc ? 0 : S.misses + 1;
      if (S.misses >= 3) { S.misses = 0; await lost(S, 'engine stopped unexpectedly'); continue; }
    }
    const idleMs = (Number(ep.idle_min) || num('engine_idle_min', 10)) * 60e3;
    const holdByLease = ep.id === prim && live.length > 0;      // only the primary is held open by a lease
    if (!holdByLease && !S.inflight && !S.queued && Date.now() - S.lastActivity > idleMs) { await sleepEp(ep.id, live.length ? 'idle — secondary GPU released during the job' : 'idle timeout'); continue; }
    if (caps().hit && !S.inflight) await sleepEp(ep.id, 'spend cap reached');
  }
  // Maximum session (whole engine): ask once; unconfirmed → user leases are released.
  const maxMs = num('engine_max_session_h', 4) * 3600e3;
  const oldest = [...STATES.values()].filter(S => S.session).map(S => S.session.started_at).sort()[0];
  if (oldest && Date.now() - oldest > maxMs && Date.now() > G.confirmUntil) {
    if (!G.confirmAsked) G.confirmAsked = Date.now();
    else if (Date.now() - G.confirmAsked > 10 * 60e3) { for (const l of live) if (l.kind !== 'audit') release(l.id, 'session limit not confirmed'); G.confirmAsked = 0; G.confirmUntil = Date.now() + maxMs; }
  }
}
function confirmSession() { G.confirmAsked = 0; G.confirmUntil = Date.now() + num('engine_max_session_h', 4) * 3600e3; return true; }
async function watchdog() {
  // Independent of the state machine: trust the provider, not our own flags.
  const live = liveLeases().length;
  for (const ep of endpoints()) {
    const S = st(ep.id);
    try {
      const p = PROVIDERS[ep.provider];
      const status = await p.status(ep);
      const idleMs = (Number(ep.idle_min) || num('engine_idle_min', 10)) * 60e3 + 60e3;
      if (status === 'running' && S.state === 'asleep' && !S.waking && !(ep.provider === 'local' && localAlive()) && !(p.tail && p.tail(ep))) {
        event(S, 'asleep', 'watchdog: orphan engine found running with no session — stopped');
        await p.stop(ep);
      } else if (status === 'running' && S.state === 'ready' && !(ep.id === primary().id && live) && !S.inflight && !S.queued && Date.now() - S.lastActivity > idleMs) {
        await sleepEp(ep.id, 'watchdog: no lease beyond the idle limit');
      }
    } catch (e) { S.error = e.message; }
  }
}
function start() {
  killStrayLocal();
  for (const s of db.db.prepare('SELECT * FROM gpu_session WHERE ended_at IS NULL').all()) {
    const last = db.db.prepare('SELECT MAX(at) AS at FROM gpu_event WHERE session_id = ?').get(s.id).at || s.started_at;
    const c = sessionCost({ ...s, ended_at: last });
    db.db.prepare('UPDATE gpu_session SET ended_at = ?, seconds = ?, cost_usd = ?, end_reason = ? WHERE id = ?').run(last, c.seconds, c.cost, 'server restarted', s.id);
  }
  db.db.prepare("UPDATE gpu_lease SET released_at = ?, release_reason = 'server restarted' WHERE released_at IS NULL").run(Date.now());
  clearInterval(tickT); clearInterval(dogT);
  tickT = setInterval(() => tick().catch(() => {}), 15e3); tickT.unref();
  dogT = setInterval(() => watchdog().catch(() => {}), 60e3); dogT.unref();
  scheduleBatch();
}
async function shutdown() { clearInterval(tickT); clearInterval(dogT); for (const ep of endpoints()) await sleepEp(ep.id, 'server stopping').catch(() => {}); }

// GPU cost control for an audit's AI phase. Serverless workers scale to zero after
// `idleTimeout`. Between an audit's AI calls (agents → strategy → work plan) gaps of
// a minute are normal; with the 5 s idle the worker would cold-start several times.
// So during the AI phase the idle window is raised (default 60 s) and lowered back
// (5 s) the moment the phase ends — the GPU never idles longer than that. A tiny
// warm-up job is queued at the start of the phase so the cold start overlaps CPU work.
async function runpodPatch(ep, body) {
  const k = keys.get(ep.token_key || 'runpod_key'); if (!k || !ep.endpoint_id) return false;
  try { const r = await fetch(`https://rest.runpod.io/v1/endpoints/${ep.endpoint_id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); return r.ok; } catch { return false; }
}
let aiPhaseCount = 0;
// Pre-warm: timed by the pipeline to land just before the AI phase (from the previous
// crawl's duration). It raises the idle window and queues a 1-token job so the worker
// boots while the CPU stages finish. It does not open the AI phase; if the phase never
// comes, the worker still scales to zero after the (bounded) idle window.
async function prewarm(reason = '') {
  for (const ep of endpoints().filter(e => e.provider === 'runpod' && e.endpoint_id)) {
    await runpodPatch(ep, { idleTimeout: num('engine_runpod_phase_idle_s', 120), workersMax: num('engine_runpod_workers', 1) });
    wakeEp(ep.id, `pre-warm: ${reason}`).then(S => runpodJob(S, { route: '/v1/chat/completions', method: 'POST', body: { model: ep.model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 } }, 30 * 60e3)).catch(() => {});
    event(st(ep.id), st(ep.id).state, `pre-warm (${reason})`);
  }
}
async function aiPhase(on, reason = '') {
  aiPhaseCount = Math.max(0, aiPhaseCount + (on ? 1 : -1));
  const eps = endpoints().filter(e => e.provider === 'runpod' && e.endpoint_id);
  for (const ep of eps) {
    if (on && aiPhaseCount === 1) {
      await runpodPatch(ep, { idleTimeout: num('engine_runpod_phase_idle_s', 120), workersMax: num('engine_runpod_workers', 1) });
      // Warm-up: one 1-token job; the worker boots while the CPU stages finish.
      wakeEp(ep.id, `warm-up: ${reason}`).then(S => runpodJob(S, { route: '/v1/chat/completions', method: 'POST', body: { model: ep.model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 } }, 30 * 60e3)).catch(() => {});
      event(st(ep.id), st(ep.id).state, `AI phase started (${reason}) — idle window ${num('engine_runpod_phase_idle_s', 60)} s`);
    }
    if (!on && aiPhaseCount === 0) { await runpodPatch(ep, { idleTimeout: Number(ep.tail_s ?? num('engine_runpod_idle_s', 5)) }); event(st(ep.id), st(ep.id).state, `AI phase ended (${reason}) — idle window back to ${Number(ep.tail_s ?? num('engine_runpod_idle_s', 5))} s`); }
  }
}

// Compatibility: wake = pre-warm the endpoints an audit's AI stages use.
async function wake(reason) {
  const ids = [...new Set(['fast', 'analyst', 'strategist'].map(r => endpointForRole(r).id))];
  const res = await Promise.allSettled(ids.map(id => wakeEp(id, reason)));
  const bad = res.find(r => r.status === 'rejected'); if (bad) throw bad.reason;
}
async function sleep(reason) { for (const ep of endpoints()) await sleepEp(ep.id, reason); }

// ---- overnight batch window --------------------------------------------------------------------------
const BATCH = {};
function registerBatch(kind, fn) { BATCH[kind] = fn; }
function queueBatch(kind, payload) { db.db.prepare('INSERT INTO ai_batch(kind, payload, queued_at) VALUES(?,?,?)').run(kind, JSON.stringify(payload || {}), Date.now()); }
async function runBatch(reason = 'nightly batch') {
  const rows = db.db.prepare("SELECT * FROM ai_batch WHERE status = 'queued' ORDER BY id").all();
  if (!rows.length) return { ran: 0 };
  let ran = 0;
  await withLease({ holder: 'batch', kind: 'batch' }, async () => {
    for (const r of rows) {
      const fn = BATCH[r.kind];
      try {
        const res = fn ? await fn(JSON.parse(r.payload || '{}')) : { skipped: 'no handler' };
        db.db.prepare("UPDATE ai_batch SET status = 'done', result = ?, done_at = ? WHERE id = ?").run(JSON.stringify(res || {}).slice(0, 20000), Date.now(), r.id); ran++;
      } catch (e) { db.db.prepare("UPDATE ai_batch SET status = 'error', error = ?, done_at = ? WHERE id = ?").run(e.message, Date.now(), r.id); }
    }
  });
  return { ran, reason };
}
let batchT = null;
function scheduleBatch() {
  clearTimeout(batchT);
  const hour = num('engine_batch_hour_ist', 2);
  const now = new Date(), ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60e3);
  const next = new Date(ist); next.setHours(hour, 0, 0, 0); if (next <= ist) next.setDate(next.getDate() + 1);
  batchT = setTimeout(() => { runBatch().catch(() => {}).finally(scheduleBatch); }, next - ist); batchT.unref();
}

// ---- views -----------------------------------------------------------------------------------------------
const STATE_LABEL = { asleep: 'Asleep', waking: 'Warming up', ready: 'Ready', draining: 'Stopping' };
const RANK = { ready: 3, waking: 2, draining: 1, asleep: 0 };
function publicView(userId) {
  const live = liveLeases(), c = caps();
  const eps = endpoints().filter(e => (!e.internal || endpoints().length === 1) && !e.backupOnly);
  const states = eps.map(e => st(e.id));
  const top = states.slice().sort((a, b) => RANK[b.state] - RANK[a.state])[0] || st(primary().id);
  const sess = states.filter(S => S.session).map(S => sessionCost(S.session));
  const cloud = eps.some(e => e.provider !== 'local');
  return {
    state: top.state, label: STATE_LABEL[top.state] || top.state, since: top.since,
    where: cloud ? (eps.some(e => e.provider === 'e2e') ? 'Cloud GPU (India)' : 'Cloud GPU') : 'This computer',
    tiers: eps.length > 1 ? eps.map(e => ({ tier: e.tier || e.id, state: STATE_LABEL[st(e.id).state] })) : undefined,
    leases: live.length, mine: userId ? live.filter(l => l.user === userId).length : undefined,
    busy: states.reduce((a, S) => a + S.inflight, 0), queued: states.reduce((a, S) => a + S.queued, 0),
    session: sess.length ? { seconds: Math.round(Math.max(...sess.map(x => x.seconds))), cost_usd: Math.round(sess.reduce((a, x) => a + x.cost, 0) * 1000) / 1000 } : null,
    needs_confirm: !!G.confirmAsked, wake_on_login: setting('engine_wake_on_login', 'off') === 'on',
    spend: { today: Math.round(c.today * 100) / 100, month: Math.round(c.mtd * 100) / 100, daily_cap: c.daily, monthly_cap: c.monthly, capped: c.hit },
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])),
    error: states.some(S => S.error) ? 'The AI engine could not start. An admin can check Settings → AI engine.' : null
  };
}
// Which rented GPU is cheaper for THIS team's real usage (30 days of sessions).
function costCompare() {
  const since = Date.now() - 30 * 864e5;
  const rows = db.db.prepare('SELECT * FROM gpu_session WHERE started_at > ? AND ended_at IS NOT NULL').all(since);
  const speed = num('engine_gpu_speedup', 5), fx = num('fx_usd_inr', 88);
  const busy = rows.map(r => {
    const tail = r.provider === 'e2e' ? num('engine_e2e_idle_s', 300) : r.provider === 'runpod' ? num('engine_runpod_idle_s', 5) : 0;
    const secs = Math.max(0, (r.ended_at - r.started_at) / 1000 - tail);
    return r.provider === 'local' ? secs / speed : secs;
  }).filter(x => x > 0);
  const plan = [
    { key: 'e2e', name: 'E2E Networks TIR · L40S 48 GB', rate: num('engine_rate_e2e', 1.22), tail: num('engine_e2e_idle_s', 300), cold: num('engine_e2e_cold_est_s', 120), round: setting('engine_e2e_billing', 'minute'), region: 'India (Delhi / Mumbai)', invoice: 'INR with GST' },
    { key: 'runpod', name: 'RunPod Serverless · 48 GB Flex', rate: num('engine_rate_runpod', 1.75), tail: num('engine_runpod_idle_s', 5), cold: num('engine_runpod_cold_est_s', 30), round: 'second', region: 'outside India', invoice: 'USD (GST reverse charge)' }
  ];
  const billed = (secs, p) => { const t = secs + p.tail + p.cold; return p.round === 'hour' ? Math.ceil(t / 3600) * 3600 : p.round === 'minute' ? Math.ceil(t / 60) * 60 : t; };
  const out = plan.map(p => { const sec = busy.reduce((a, b) => a + billed(b, p), 0); const usd = sec / 3600 * p.rate; return { ...p, sessions: busy.length, billed_hours: Math.round(sec / 360) / 10, usd_30d: Math.round(usd * 100) / 100, inr_30d: Math.round(usd * fx) }; });
  const best = out.filter(o => o.sessions).sort((a, b) => a.usd_30d - b.usd_30d)[0] || null;
  return { sessions: busy.length, busy_hours: Math.round(busy.reduce((a, b) => a + b, 0) / 360) / 10, providers: out, cheapest: best ? best.key : null,
    assumptions: `Busy time from ${busy.length} session(s) in the last 30 days; time on this computer divided by ${speed} (GPU speed-up, an estimate); rates and idle tails from settings; before GST. Per-tier layout costs scale with each tier's GPU rate.` };
}
const providerKey = () => primary().provider;
function adminView() {
  const recent = db.db.prepare('SELECT * FROM gpu_session ORDER BY id DESC LIMIT 30').all();
  const byKind = db.db.prepare('SELECT kind, COUNT(*) AS n FROM gpu_lease WHERE started_at > ? GROUP BY kind').all(Date.now() - 30 * 864e5);
  const pr = primary();
  return {
    ...publicView(), provider: pr.provider, providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, p.label])),
    endpoints: endpoints().map(e => ({ ...e, state: st(e.id).state, roles: Object.keys(ROLES).filter(r => endpointForRole(r).id === e.id), label: PROVIDERS[e.provider].label, error: st(e.id).error })),
    layout: setting('engine_endpoints', '') ? 'multi' : 'single', role_endpoint: Object.fromEntries(Object.keys(ROLES).map(r => [r, endpointForRole(r).id])),
    models: Object.fromEntries(Object.keys(ROLES).map(k => [k, roleModel(k)])), ctx: Object.fromEntries(Object.keys(ROLES).map(k => [k, roleCtx(k)])),
    cfg: { review_model: setting('review_model', ''), review_mode: setting('review_mode', 'on'), engine_fallback_provider: setting('engine_fallback_provider', ''), engine_runpod_endpoint_id: setting('engine_runpod_endpoint_id', ''), engine_runpod_model: setting('engine_runpod_model', ''), engine_e2e_billing: setting('engine_e2e_billing', 'minute'),
      engine_e2e_url: setting('engine_e2e_url', ''), engine_e2e_model: setting('engine_e2e_model', ''), engine_e2e_idle_s: setting('engine_e2e_idle_s', '300'), engine_remote_url: setting('engine_remote_url', ''), engine_endpoints: setting('engine_endpoints', '') },
    settings: { wake_on_login: setting('engine_wake_on_login', 'off'), idle_min: num('engine_idle_min', 10), max_session_h: num('engine_max_session_h', 4), cap_daily_usd: num('engine_cap_daily_usd', 25), cap_monthly_usd: num('engine_cap_monthly_usd', 300), batch_hour_ist: num('engine_batch_hour_ist', 2), rate: PROVIDERS[pr.provider].rate(pr) },
    compare: costCompare(), required: required(),
    sessions: recent, leases_30d: byKind, events: db.db.prepare('SELECT * FROM gpu_event ORDER BY id DESC LIMIT 40').all(),
    batch: db.db.prepare('SELECT status, COUNT(*) AS n FROM ai_batch GROUP BY status').all()
  };
}
// Strings that must never reach a browser, a report or a log line shown to users.
function secrets() {
  const s = new Set(['ollama', 'Ollama', 'OLLAMA', String(LOCAL_PORT)]);
  for (const k of Object.keys(ROLES)) s.add(roleModelLocal(k));
  for (const ep of endpoints()) {
    for (const r of Object.keys(ROLES)) { const m = modelFor(ep, r); s.add(m); s.add(m.split(':')[0]); if (m.includes('/')) s.add(m.split('/').pop()); }
    const b = (PROVIDERS[ep.provider] || {}).base ? PROVIDERS[ep.provider].base(ep) : '';
    if (b) { s.add(b); try { s.add(new URL(b).host); } catch { /* none */ } }
    if (ep.endpoint_id) s.add(String(ep.endpoint_id));
  }
  return [...s].filter(x => x && x.length >= 4).sort((a, b) => b.length - a.length);
}
let SECRETS = { at: 0, list: [] };
function scrub(text) {
  let t = String(text);
  if (Date.now() - SECRETS.at > 10e3) SECRETS = { at: Date.now(), list: secrets() };
  for (const s of SECRETS.list) if (t.includes(s)) t = t.split(s).join(s.toLowerCase().includes('ollama') ? 'AI engine' : (/^\d+$/.test(s) ? '' : 'AI engine model'));
  return t;
}
const roleName = role => (ROLES[role] || ROLES.analyst).label;
const tierOf = role => endpointForRole(role).tier || endpointForRole(role).id;

module.exports = { aiPhase, prewarm, ROLES, roleModel, roleName, tierOf, chat, embed, installed, required, acquire, heartbeat, release, releaseUser, withLease, wake, sleep, confirmSession,
  start, shutdown, tick, watchdog, publicView, adminView, scrub, secrets, caps, registerBatch, queueBatch, runBatch, providerKey, costCompare, endpoints, endpointForRole,
  LOCAL_PORT, state: () => publicView().state, _st: st };
