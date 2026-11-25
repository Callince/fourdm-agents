// The Node side of the Python design engine (engine/worker.py).
//
// One worker process for the whole server, started on first use and kept
// alive, so a model (rembg, open_clip, pyiqa, EasyOCR) is loaded once and
// reused for every image and page of every build. Requests are JSON lines with
// an id; the worker answers them one at a time, so they are queued here and
// each has its own timeout. If the worker dies, every request in flight fails
// with a clear message and the next call starts a fresh worker. A request made
// inside a cancellable job (lib/cancel.js) is abandoned when the user presses
// Stop: the worker is killed so the CPU is freed at once.
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const cancel = require('./cancel');

const APP = path.join(__dirname, '..');
const WORKER = path.join(APP, 'engine', 'worker.py');
const MODELS_DIR = () => process.env.AP_MODELS_DIR || path.join(process.env.AP_DATA_DIR || path.join(APP, 'data'), 'models');
const DEFAULT_TIMEOUT = 120000;
const START_TIMEOUT = 60000;
const IDLE_MS = Number(process.env.AP_ENGINE_IDLE_MS || 15 * 60000);   // free the memory of an idle worker

let W = null;            // { child, ready: Promise, pending: Map, buf, pid, modules }
let nextId = 1;
let lastError = '';
let starts = 0;
let idleTimer = null;

function pythonPath() {
  if (process.env.AP_ENGINE_PYTHON) return process.env.AP_ENGINE_PYTHON;
  const venv = path.join(APP, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) return venv;
  return require('./probe').python();
}

function failAll(w, msg) {
  for (const [, p] of w.pending) { clearTimeout(p.timer); p.reject(new Error(msg)); }
  w.pending.clear();
}

function start() {
  const py = pythonPath();
  fs.mkdirSync(MODELS_DIR(), { recursive: true });
  const child = spawn(py, ['-u', WORKER], {
    cwd: APP,
    env: { ...process.env, AP_MODELS_DIR: MODELS_DIR(), PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1',
      TOKENIZERS_PARALLELISM: 'false', OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '4' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  starts++;
  const w = { child, pending: new Map(), buf: '', err: '', pid: child.pid, modules: [], startedAt: Date.now() };
  let resolveReady, rejectReady;
  w.ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
  w.ready.catch(() => { /* surfaced to callers */ });
  const readyTimer = setTimeout(() => { rejectReady(new Error('the design engine did not start within 60s')); try { child.kill('SIGKILL'); } catch { /* gone */ } }, START_TIMEOUT);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    w.buf += chunk;
    let nl;
    while ((nl = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, nl).trim();
      w.buf = w.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.ready) { clearTimeout(readyTimer); w.modules = msg.modules || []; resolveReady(w); continue; }
      const p = w.pending.get(msg.id);
      if (!p) continue;
      if (msg.progress != null) { try { p.onProgress && p.onProgress(msg.progress); } catch { /* caller's problem */ } continue; }
      clearTimeout(p.timer);
      w.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else {
        const e = new Error(msg.error || 'design engine error');
        e.trace = msg.trace; e.op = p.op;
        p.reject(e);
      }
      armIdle();
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { w.err = (w.err + d).slice(-8000); });
  const gone = why => {
    clearTimeout(readyTimer);
    const tail = w.err.trim().split('\n').slice(-3).join(' ').slice(0, 400);
    lastError = `${why}${tail ? `: ${tail}` : ''}`;
    rejectReady(new Error(lastError));
    failAll(w, `the design engine stopped (${lastError})`);
    if (W === w) W = null;
  };
  child.on('error', e => gone(`could not start ${py} (${e.message})`));
  child.on('exit', (code, sig) => gone(sig ? `killed by ${sig}` : `exited with code ${code}`));
  return w;
}

function armIdle() {
  clearTimeout(idleTimer);
  if (!IDLE_MS) return;
  idleTimer = setTimeout(() => { if (W && !W.pending.size) stop('idle'); }, IDLE_MS);
  if (idleTimer.unref) idleTimer.unref();
}

async function worker() {
  if (!W) W = start();
  return W.ready;
}

/* Call one engine operation. opts: { timeout, onProgress }. */
async function call(op, args = {}, opts = {}) {
  cancel.throwIfCancelled(op);
  const w = await worker();
  const id = nextId++;
  const timeout = opts.timeout || DEFAULT_TIMEOUT;
  return new Promise((resolve, reject) => {
    const sig = cancel.signal();
    let onAbort = null;
    const finish = fn => v => { if (sig && onAbort) sig.removeEventListener('abort', onAbort); fn(v); };
    const timer = setTimeout(() => {
      w.pending.delete(id);
      // A request that overran may still be computing; the worker is
      // single-threaded, so restart it rather than queue behind it.
      stop(`"${op}" took longer than ${Math.round(timeout / 1000)}s`);
      reject(new Error(`the design engine took longer than ${Math.round(timeout / 1000)}s on ${op}`));
    }, timeout);
    w.pending.set(id, { op, timer, resolve: finish(resolve), reject: finish(reject), onProgress: opts.onProgress });
    if (sig) {
      onAbort = () => { if (w.pending.has(id)) { stop('stopped by the user'); } };
      sig.addEventListener('abort', onAbort, { once: true });
    }
    try { w.child.stdin.write(JSON.stringify({ id, op, args }) + '\n'); }
    catch (e) { clearTimeout(timer); w.pending.delete(id); reject(new Error(`could not reach the design engine: ${e.message}`)); }
  });
}

/* Like call(), but a failure is returned as null with the reason logged —
   for enrichment steps a build can do without. */
async function tryCall(op, args, opts = {}) {
  try { return await call(op, args, opts); }
  catch (e) {
    if (e && e.cancelled) throw e;
    if (opts.log) opts.log(`design engine: ${op} unavailable — ${e.message}`);
    return null;
  }
}

function stop(why = 'stopped') {
  const w = W;
  if (!w) return;
  W = null;
  lastError = why === 'idle' ? lastError : why;
  failAll(w, `the design engine was restarted (${why})`);
  try { w.child.stdin.end(); } catch { /* gone */ }
  try { w.child.kill(why === 'idle' ? 'SIGTERM' : 'SIGKILL'); } catch { /* gone */ }
}

function status() {
  return { running: !!W, pid: W ? W.pid : null, pending: W ? W.pending.size : 0, starts, lastError,
    modelsDir: MODELS_DIR(), worker: WORKER };
}

/* For /api/ready: start the worker if needed and ask it how it is. */
async function health() {
  try {
    const t0 = Date.now();
    const r = await call('engine.status', {}, { timeout: START_TIMEOUT });
    return { ok: true, ms: Date.now() - t0, modelsMb: r.models_mb, loaded: r.loaded, modules: W ? W.modules : [] };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

process.once('exit', () => { if (W) try { W.child.kill('SIGKILL'); } catch { /* gone */ } });

module.exports = { call, tryCall, stop, status, health, MODELS_DIR };
