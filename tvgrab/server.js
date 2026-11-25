// tvgrab+ — scheduled TV-style screen grabs from YouTube channels, with brand
// L-band / Aston creatives placed on them. Zero npm dependencies:
// node:http + node:sqlite + Python Selenium (capture) + Pillow (compositing).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const S = require('./lib/schedule');
const YT = require('./lib/yt');
const AI = require('./lib/ai');

const PORT = +process.env.PORT || 4980;
const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const DIR = {
  grabs: path.join(DATA, 'grabs'), thumbs: path.join(DATA, 'thumbs'), creatives: path.join(DATA, 'creatives'),
  previews: path.join(DATA, 'previews'), tmp: path.join(DATA, 'tmp'), run: path.join(DATA, 'run'),
};
Object.values(DIR).forEach(d => fs.mkdirSync(d, { recursive: true }));
const PY = process.env.PYTHON || 'python3';
const CAPTURE = path.join(ROOT, 'grabber', 'capture.py');
const COMPOSE = path.join(ROOT, 'grabber', 'compose.py');
const LEAD_MS = 45000; // start Chrome 45 s early so the first grab lands on the band's first second

// ---- storage -----------------------------------------------------------------
const db = new DatabaseSync(path.join(DATA, 'tvgrab.sqlite'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, channel_name TEXT, channel_id TEXT, channel_handle TEXT, channel_thumb TEXT,
  source TEXT, bands TEXT, freq_sec INTEGER, start_date TEXT, end_date TEXT, folder TEXT UNIQUE, status TEXT, visible INTEGER,
  brand_id TEXT, placement TEXT, auto_place INTEGER, pick TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS grabs (id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id TEXT, file TEXT, taken_at INTEGER, day TEXT, band INTEGER,
  w INTEGER, h INTEGER, src_w INTEGER, src_h INTEGER, bytes INTEGER, video_id TEXT, video_title TEXT, live INTEGER, method TEXT,
  lum REAL, dhash TEXT, flags TEXT, ai TEXT, ai_status TEXT, lband_file TEXT, aston_file TEXT, lband_creative TEXT, aston_creative TEXT);
CREATE INDEX IF NOT EXISTS grabs_sched ON grabs(schedule_id, taken_at);
CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id TEXT, day TEXT, band INTEGER, started INTEGER, ended INTEGER,
  grabs INTEGER DEFAULT 0, skips INTEGER DEFAULT 0, url TEXT, title TEXT, live INTEGER, exit_reason TEXT);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id TEXT, level TEXT, msg TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS events_sched ON events(schedule_id, created);
CREATE TABLE IF NOT EXISTS brands (id TEXT PRIMARY KEY, name TEXT, color TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS creatives (id TEXT PRIMARY KEY, brand_id TEXT, kind TEXT, name TEXT, file TEXT, thumb TEXT, w INTEGER, h INTEGER,
  alpha INTEGER, window TEXT, window_src TEXT, describe TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT, cost REAL, tokens_in INTEGER, tokens_out INTEGER, ms INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
`);
const q = sql => db.prepare(sql);
const now = () => Date.now();
const uid = (n = 10) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, 'x').slice(0, n);
const J = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

const DEFAULTS = { max_sessions: '2', jpeg_quality: '90', min_free_mb: '1024', out_w: '1920', out_h: '1080' };
function setting(k) { const r = q('SELECT v FROM settings WHERE k=?').get(k); return r ? r.v : (DEFAULTS[k] || ''); }
function setSetting(k, v) { q('INSERT INTO settings (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)); }
function sharedKey() {
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/fourdm/connectors.json'), 'utf8')).openrouter_key || ''; } catch { return ''; }
}
AI.configure({
  key: () => setting('openrouter_key') || sharedKey() || process.env.OPENROUTER_API_KEY || '',
  model: k => setting('model_' + k) || AI.DEFAULT_MODELS[k],
  onUsage: u => q('INSERT INTO usage (model,cost,tokens_in,tokens_out,ms,created) VALUES (?,?,?,?,?,?)').run(u.model, u.cost, u.tokens_in, u.tokens_out, u.ms, now()),
});

function schedRow(r) { return r ? { ...r, bands: J(r.bands, []), visible: !!r.visible, auto_place: !!r.auto_place } : null; }
function getSched(id) { return schedRow(q('SELECT * FROM schedules WHERE id=?').get(id)); }
function allScheds() { return q('SELECT * FROM schedules ORDER BY created DESC').all().map(schedRow); }
function creativeRow(r) { return r ? { ...r, alpha: !!r.alpha, window: J(r.window), describe: J(r.describe) } : null; }
function grabRow(r) { return r ? { ...r, flags: J(r.flags, {}), ai: J(r.ai), live: !!r.live } : null; }

// ---- live updates (Server-Sent Events) -------------------------------------------
const clients = new Set();
function push(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) { try { c.write(msg); } catch { clients.delete(c); } }
}
setInterval(() => { for (const c of clients) { try { c.write(': ping\n\n'); } catch { clients.delete(c); } } }, 25000).unref();

function event(schedId, level, msg) {
  q('INSERT INTO events (schedule_id,level,msg,created) VALUES (?,?,?,?)').run(schedId, level, msg, now());
  push('event', { schedule_id: schedId, level, msg, created: now() });
  console.log(`[${new Date().toISOString()}] ${schedId || '-'} ${level}: ${msg}`);
}

// ---- python helpers ----------------------------------------------------------------
function py(script, args, timeoutMs = 60000) {
  return new Promise((res, rej) => {
    const ch = spawn(PY, [script, ...args], { cwd: ROOT });
    let out = '', err = '';
    const kill = setTimeout(() => ch.kill('SIGTERM'), timeoutMs);
    ch.stdout.on('data', c => { out += c; });
    ch.stderr.on('data', c => { err += c; });
    ch.on('error', e => { clearTimeout(kill); rej(e); });
    ch.on('close', () => {
      clearTimeout(kill);
      const lines = out.trim().split('\n').filter(Boolean);
      const parsed = lines.map(l => J(l)).filter(Boolean);
      const last = parsed[parsed.length - 1];
      if (!last) return rej(new Error((err.trim().split('\n').pop() || 'python returned nothing').slice(0, 300)));
      if (last.error) return rej(new Error(last.error));
      res(Object.assign(last, { _events: parsed }));
    });
  });
}
const compose = (cmd, ...args) => py(COMPOSE, [cmd, ...args.map(a => typeof a === 'string' ? a : JSON.stringify(a))]);

// ---- capture sessions + the auto-scheduler ------------------------------------------
const live = new Map();     // schedule id -> running session
const coolUntil = new Map(); // schedule id -> no restart before this time
const waitingNoted = new Set();

function pidFile(id) { return path.join(DIR.run, id + '.pid'); }
// capture.py plays the video in our own player.html (the YouTube embed loads in ~10 s);
// the watch page is its fallback for channels that switch embedding off.
function playerArgs(target) {
  const m = /[?&]v=([\w-]{6,})/.exec(target.url || '');
  const l = /[?&]list=([\w-]+)/.exec(target.url || '');
  const player = m ? `http://127.0.0.1:${PORT}/player.html?v=${m[1]}${l ? '&list=' + l[1] : ''}` : '';
  return ['--url', player, '--watch', target.url];
}
// A server crash can orphan a capture process; never let two record one schedule.
function reapOrphans() {
  for (const f of fs.readdirSync(DIR.run)) {
    const pid = +fs.readFileSync(path.join(DIR.run, f), 'utf8');
    try {
      const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
      if (cmd.includes('capture.py')) { process.kill(pid, 'SIGTERM'); console.log('reaped orphan capture', pid); }
    } catch {}
    fs.rmSync(path.join(DIR.run, f), { force: true });
  }
}

function sessionView(s) {
  if (!s) return null;
  return { state: s.state, started: s.started, window: s.window, title: s.title, live: s.live, url: s.url, grabs: s.grabs, skips: s.skips, last_grab: s.lastGrab, detail: s.detail };
}

async function startSession(sch, w) {
  const sess = { schedId: sch.id, window: w, state: 'resolving', started: now(), grabs: 0, skips: 0, stopping: false, proc: null, title: null, live: null, url: null, lastGrab: null, skipReasons: {} };
  live.set(sch.id, sess);
  waitingNoted.delete(sch.id);
  push('session', { schedule_id: sch.id, session: sessionView(sess) });
  let target;
  try { target = await YT.resolveTarget(sch); }
  catch (e) { target = { url: null, reason: 'YouTube lookup failed: ' + e.message }; }
  if (sess.stopping) { live.delete(sch.id); return; }
  if (!target.url) {
    event(sch.id, 'warn', `Not recording yet — ${target.reason}. Retrying in 2 min.`);
    live.delete(sch.id); coolUntil.set(sch.id, now() + 120000);
    push('session', { schedule_id: sch.id, session: null });
    return;
  }
  sess.url = target.url; sess.live = target.live;
  const folder = path.join(DIR.grabs, sch.folder);
  const args = [CAPTURE, ...playerArgs(target), '--out', folder, '--thumbs', path.join(DIR.thumbs, sch.folder),
    '--freq', String(sch.freq_sec), '--anchor', String(w.startMs), '--until', String(w.endMs),
    '--visible', sch.visible ? '1' : '0', '--quality', setting('jpeg_quality'), '--min-free-mb', setting('min_free_mb'),
    '--width', setting('out_w'), '--height', setting('out_h')];
  const proc = spawn(PY, args, { cwd: ROOT });
  sess.proc = proc;
  sess.row = Number(q('INSERT INTO sessions (schedule_id,day,band,started,url,live) VALUES (?,?,?,?,?,?)').run(sch.id, w.day, w.band, now(), target.url, target.live ? 1 : 0).lastInsertRowid);
  fs.writeFileSync(pidFile(sch.id), String(proc.pid));
  // keep the Mac awake while this band records (released when the process exits)
  const caff = spawn('/usr/bin/caffeinate', ['-i', '-w', String(proc.pid)], { stdio: 'ignore' });
  caff.on('error', () => {});
  const b = sch.bands[w.band] || {};
  event(sch.id, 'info', `Band ${b.start}–${b.end} opened · tuning to ${target.live ? 'LIVE stream' : 'latest uploads'}${target.title ? ': ' + target.title.slice(0, 80) : ''}`);

  let buf = '';
  proc.stdout.on('data', c => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const ev = J(line); if (ev) onCaptureEvent(sch, sess, ev); }
  });
  let errTail = '';
  proc.stderr.on('data', c => { errTail = (errTail + c).slice(-2000); });
  proc.on('exit', code => {
    fs.rmSync(pidFile(sch.id), { force: true });
    live.delete(sch.id);
    const reason = sess.endReason || (code ? `capture exited (${code}) ${errTail.trim().split('\n').pop() || ''}` : 'band finished');
    q('UPDATE sessions SET ended=?, grabs=?, skips=?, title=?, exit_reason=? WHERE id=?').run(now(), sess.grabs, sess.skips, sess.title, reason, sess.row);
    const stillInBand = now() < w.endMs - 2000;
    if (!sess.stopping && stillInBand) {
      // crashed or the stream ended mid-band: back off, then the tick re-resolves the channel
      const n = (sess.restarts || 0);
      coolUntil.set(sch.id, now() + Math.min(120000, 15000 * 2 ** n));
      event(sch.id, 'warn', `Recording interrupted (${reason.slice(0, 160)}). Re-tuning shortly.`);
    } else {
      event(sch.id, 'info', `Band closed · ${sess.grabs} grab${sess.grabs === 1 ? '' : 's'} saved${sess.skips ? ` · ${sess.skips} skipped` : ''}.`);
    }
    push('session', { schedule_id: sch.id, session: null });
  });
}

function onCaptureEvent(sch, sess, ev) {
  if (ev.ev === 'status') {
    sess.state = ev.state; sess.detail = ev.detail || null;
    if (ev.title) sess.title = ev.title;
    if (ev.live != null) sess.live = ev.live;
    if (ev.state === 'stalled' || ev.state === 'error') event(sch.id, 'warn', ev.detail || ev.state);
    push('session', { schedule_id: sch.id, session: sessionView(sess) });
  } else if (ev.ev === 'grab') {
    const prev = q('SELECT flags FROM grabs WHERE schedule_id=? ORDER BY id DESC LIMIT 1').get(sch.id);
    const prevFrozen = (J(prev && prev.flags, {}) || {}).frozen || 0;
    const flags = {};
    if (ev.lum < 14) flags.black = true;
    if (ev.same_as_prev) flags.frozen = prevFrozen + 1; // identical picture N grabs running
    const rel = `${sch.folder}/${ev.file}`;
    const id = Number(q(`INSERT INTO grabs (schedule_id,file,taken_at,day,band,w,h,src_w,src_h,bytes,video_id,video_title,live,method,lum,dhash,flags,ai_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sch.id, rel, ev.t || now(), sess.window.day, sess.window.band, ev.w, ev.h, ev.src_w, ev.src_h, ev.bytes,
      ev.vid || null, ev.title || sess.title || null, ev.live ? 1 : 0, ev.method, ev.lum, ev.dhash, JSON.stringify(flags), null).lastInsertRowid);
    sess.grabs++; sess.lastGrab = now(); sess.state = 'playing';
    if (ev.title) sess.title = ev.title;
    q('UPDATE sessions SET grabs=?, title=? WHERE id=?').run(sess.grabs, sess.title, sess.row);
    if (flags.black) event(sch.id, 'warn', `Black frame at ${ev.file.slice(11, 19).replace(/-/g, ':')}`);
    if (flags.frozen === 3) event(sch.id, 'warn', 'Picture unchanged for 3 grabs in a row — the channel may be frozen or on a slate.');
    const g = grabRow(q('SELECT * FROM grabs WHERE id=?').get(id));
    push('grab', { schedule_id: sch.id, grab: g, session: sessionView(sess) });
    const s2 = getSched(sch.id);
    if (s2 && s2.auto_place && s2.placement !== 'none' && s2.brand_id) enqueuePlacement(id);
  } else if (ev.ev === 'skip') {
    sess.skips++;
    const r = ev.reason || 'skipped';
    sess.skipReasons[r] = (sess.skipReasons[r] || 0) + 1;
    if (sess.skipReasons[r] === 1 || sess.skipReasons[r] % 20 === 0) event(sch.id, 'warn', `Grab skipped — ${r}${sess.skipReasons[r] > 1 ? ` (×${sess.skipReasons[r]})` : ''}`);
  } else if (ev.ev === 'ended') {
    sess.endReason = ev.reason;
  } else if (ev.ev === 'log') {
    console.log(`[capture ${sch.id}]`, ev.msg);
  }
}

function stopSession(id, why) {
  const s = live.get(id);
  if (!s) return;
  s.stopping = true;
  s.endReason = why;
  if (s.proc) {
    s.proc.kill('SIGTERM');
    const p = s.proc;
    setTimeout(() => { if (p.exitCode == null) p.kill('SIGKILL'); }, 20000).unref();
  }
}

function tick() {
  const t = now();
  const max = Math.max(1, +setting('max_sessions') || 2);
  for (const sch of allScheds()) {
    if (sch.status !== 'active') { if (live.has(sch.id)) stopSession(sch.id, 'paused'); continue; }
    const w = S.windowAt(sch, t, LEAD_MS);
    const sess = live.get(sch.id);
    if (w) {
      if (!sess && (coolUntil.get(sch.id) || 0) <= t) {
        if (live.size < max) startSession(sch, w);
        else if (!waitingNoted.has(sch.id)) { waitingNoted.add(sch.id); event(sch.id, 'warn', `Waiting for a free browser slot (${max} recording at once — raise it in Settings).`); }
      }
    } else {
      if (sess && !sess.stopping) stopSession(sch.id, 'band closed');
      if (S.isFinished(sch, t)) {
        q("UPDATE schedules SET status='completed', updated=? WHERE id=?").run(t, sch.id);
        event(sch.id, 'info', 'Schedule complete — every band from start to end date has run.');
        push('schedule', { id: sch.id });
      }
    }
  }
}

// ---- AI placement queue ----------------------------------------------------------------
const pq = [];
let pActive = 0;
function enqueuePlacement(grabId, kinds) {
  if (pq.some(x => x.grabId === grabId)) return;
  q("UPDATE grabs SET ai_status='queued' WHERE id=?").run(grabId);
  pq.push({ grabId, kinds });
  drain();
}
function drain() {
  while (pActive < 2 && pq.length) {
    const job = pq.shift();
    pActive++;
    place(job.grabId, job.kinds).catch(e => {
      q("UPDATE grabs SET ai_status='error', ai=? WHERE id=?").run(JSON.stringify({ error: e.message }), job.grabId);
      push('placed', { grab: grabRow(q('SELECT * FROM grabs WHERE id=?').get(job.grabId)) });
    }).finally(() => { pActive--; drain(); });
  }
}

function brandCreatives(brandId) { return q('SELECT * FROM creatives WHERE brand_id=? ORDER BY created').all(brandId).map(creativeRow); }

async function place(grabId, kindsOverride) {
  const g = grabRow(q('SELECT * FROM grabs WHERE id=?').get(grabId));
  if (!g) throw new Error('grab not found');
  const sch = getSched(g.schedule_id);
  if (!sch || !sch.brand_id) throw new Error('no brand attached to this schedule');
  const kinds = kindsOverride || (sch.placement === 'both' ? ['lband', 'aston'] : [sch.placement]);
  const cr = brandCreatives(sch.brand_id);
  const avail = kinds.filter(k => cr.some(c => c.kind === k));
  if (!avail.length) throw new Error(`the brand has no ${kinds.join('/')} creatives uploaded`);
  q("UPDATE grabs SET ai_status='working' WHERE id=?").run(grabId);
  push('placed', { grab: { ...g, ai_status: 'working' } });

  const src = path.join(DIR.grabs, g.file);
  let plan = null, aiError = null, model = null;
  if (AI.hasKey()) {
    const preview = path.join(DIR.tmp, `plan-${grabId}.jpg`);
    try {
      await compose('thumb', src, preview, '960');
      plan = await AI.planPlacement(preview, avail, cr.filter(c => avail.includes(c.kind)));
      model = plan._model;
    } catch (e) { aiError = e.message; }
    finally { fs.rmSync(preview, { force: true }); }
  } else aiError = 'no OpenRouter key — code-default placement used';

  const seq = q('SELECT COUNT(*) n FROM grabs WHERE schedule_id=? AND id<?').get(sch.id, grabId).n;
  const result = { plan, model, error: aiError, at: now(), placed: {} };
  const update = {};
  for (const kind of avail) {
    const list = cr.filter(c => c.kind === kind);
    let c = null;
    const want = plan && plan.pick && plan.pick[kind];
    if (sch.pick === 'ai' && want != null) c = list.find(x => x.id === String(want));
    const how = c ? 'ai' : 'rotation';
    if (!c) c = list[seq % list.length]; // rotate through the brand's creatives like an ad rotation
    const name = path.basename(g.file);
    const outRel = `${sch.folder}/${kind}/${name}`;
    const spec = { grab: src, creative: path.join(DIR.creatives, c.file), out: path.join(DIR.grabs, outRel), thumb: path.join(DIR.thumbs, outRel) };
    if (kind === 'lband') {
      spec.window = c.window || { x: 0, y: 0, w: 0.78, h: 0.78 };
      spec.alpha = c.alpha && c.window_src === 'alpha';
      spec.focus = AI.lbandFocus(plan);
      const r = await compose('lband', spec);
      result.placed.lband = { creative: c.id, name: c.name, how, window: r.window, focus: spec.focus };
      update.lband_file = outRel; update.lband_creative = c.id;
    } else {
      const box = AI.astonBox(plan, c.w / c.h);
      const r = await compose('aston', { ...spec, box });
      result.placed.aston = { creative: c.id, name: c.name, how, box: r.box, notes: box.notes };
      update.aston_file = outRel; update.aston_creative = c.id;
    }
  }
  const status = plan ? 'done' : 'default';
  q(`UPDATE grabs SET ai=?, ai_status=?, lband_file=COALESCE(?,lband_file), aston_file=COALESCE(?,aston_file),
     lband_creative=COALESCE(?,lband_creative), aston_creative=COALESCE(?,aston_creative) WHERE id=?`)
    .run(JSON.stringify(result), status, update.lband_file || null, update.aston_file || null, update.lband_creative || null, update.aston_creative || null, grabId);
  push('placed', { grab: grabRow(q('SELECT * FROM grabs WHERE id=?').get(grabId)) });
}

// ---- background jobs (channel preview, creative reading) ---------------------------------
const jobs = new Map();
function job(kind, fn) {
  const id = uid(8);
  const j = { id, kind, status: 'running', result: null, error: null, started: now() };
  jobs.set(id, j);
  Promise.resolve().then(() => fn(j)).then(r => { j.status = 'done'; j.result = r; }).catch(e => { j.status = 'error'; j.error = e.message; });
  setTimeout(() => jobs.delete(id), 30 * 60000).unref();
  return j;
}
let previewBusy = 0;
async function channelPreview(ch) {
  if (previewBusy >= 2) throw new Error('Two previews are already tuning — try again in a moment.');
  previewBusy++;
  try {
    const target = await YT.resolveTarget({ channel_id: ch.channel_id, source: ch.source || 'auto' });
    if (!target.url) throw new Error(target.reason);
    const file = `${ch.channel_id}-${Date.now()}.jpg`;
    const r = await py(CAPTURE, [...playerArgs(target), '--once', path.join(DIR.previews, file), '--width', setting('out_w'), '--height', setting('out_h')], 180000);
    if (r.ev !== 'grab') throw new Error(r.reason || 'the channel did not start playing');
    const st = r._events.find(e => e.ev === 'status' && e.state === 'playing') || {};
    return { url: `/files/previews/${file}`, live: !!st.live || target.live, title: st.title || target.title, src: `${r.src_w}×${r.src_h}`, method: r.method };
  } finally { previewBusy--; }
}

async function readCreative(id) {
  const c = creativeRow(q('SELECT * FROM creatives WHERE id=?').get(id));
  if (!c || !AI.hasKey()) return;
  const needWindow = c.kind === 'lband' && c.window_src !== 'alpha' && c.window_src !== 'manual';
  try {
    const d = await AI.describeCreative(c.kind, path.join(DIR.creatives, c.thumb), needWindow);
    const fresh = creativeRow(q('SELECT * FROM creatives WHERE id=?').get(id));
    if (!fresh) return;
    let win = fresh.window, src = fresh.window_src;
    if (needWindow && fresh.window_src !== 'manual') {
      const w = AI.sanitiseWindow(d.window);
      if (w && (+d.window_confidence || 0) >= 0.4) { win = w; src = 'ai'; }
    }
    q('UPDATE creatives SET describe=?, window=?, window_src=? WHERE id=?').run(JSON.stringify(d), JSON.stringify(win), src, id);
  } catch (e) {
    q('UPDATE creatives SET describe=? WHERE id=?').run(JSON.stringify({ error: e.message }), id);
  }
  push('creative', { creative: creativeRow(q('SELECT * FROM creatives WHERE id=?').get(id)) });
}

// ---- stats helpers -----------------------------------------------------------------------
function diskFree() {
  try { const s = fs.statfsSync(DATA); return s.bavail * s.bsize; } catch { return null; }
}
function schedSummary(sch, t = now()) {
  const st = q('SELECT COUNT(*) n, COALESCE(SUM(bytes),0) bytes, MAX(id) last FROM grabs WHERE schedule_id=?').get(sch.id);
  const today = q('SELECT COUNT(*) n FROM grabs WHERE schedule_id=? AND day=?').get(sch.id, S.ymd(t)).n;
  const last = st.last ? grabRow(q('SELECT * FROM grabs WHERE id=?').get(st.last)) : null;
  const placed = q("SELECT COUNT(*) n FROM grabs WHERE schedule_id=? AND (lband_file IS NOT NULL OR aston_file IS NOT NULL)").get(sch.id).n;
  const nxt = S.nextWindow(sch, t);
  const brand = sch.brand_id ? q('SELECT id,name,color FROM brands WHERE id=?').get(sch.brand_id) : null;
  return { ...sch, plan: S.plan(sch), grabs: st.n, bytes: st.bytes, today, placed, last, brand,
    session: sessionView(live.get(sch.id)), active_window: S.windowAt(sch, t), next_window: nxt,
    cooling: (coolUntil.get(sch.id) || 0) > t ? coolUntil.get(sch.id) : null };
}

function cellStatus(sch, t = now()) {
  const counts = {};
  for (const r of q('SELECT day, band, COUNT(*) n FROM grabs WHERE schedule_id=? GROUP BY day, band').all(sch.id)) counts[`${r.day}|${r.band}`] = r.n;
  return S.cells(sch).map(c => {
    const n = counts[`${c.day}|${c.band}`] || 0;
    const status = t >= c.endMs ? (n ? 'done' : 'missed') : t >= c.startMs ? 'live' : 'upcoming';
    return { day: c.day, band: c.band, n, status, expected: S.grabsPerBand(sch.bands[c.band], sch.freq_sec) };
  });
}

function writeManifest(sch) {
  const rows = q('SELECT * FROM grabs WHERE schedule_id=? ORDER BY taken_at').all(sch.id).map(grabRow);
  const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const head = ['file', 'taken_at_local', 'band', 'width', 'height', 'source_resolution', 'live', 'video_title', 'video_url', 'black_frame', 'frozen', 'lband_file', 'aston_file', 'scene'];
  const lines = [head.join(',')];
  for (const g of rows) {
    const b = sch.bands[g.band] || {};
    lines.push([path.basename(g.file), new Date(g.taken_at).toLocaleString('en-IN', { hour12: false }), `${b.start}-${b.end}`, g.w, g.h, `${g.src_w}x${g.src_h}`, g.live ? 'yes' : 'no',
      g.video_title, g.video_id ? `https://www.youtube.com/watch?v=${g.video_id}` : '', g.flags.black ? 'yes' : '', g.flags.frozen || '',
      g.lband_file ? path.relative(sch.folder, g.lband_file) : '', g.aston_file ? path.relative(sch.folder, g.aston_file) : '', g.ai?.plan?.scene || ''].map(esc).join(','));
  }
  fs.mkdirSync(path.join(DIR.grabs, sch.folder), { recursive: true });
  fs.writeFileSync(path.join(DIR.grabs, sch.folder, 'manifest.csv'), lines.join('\n'));
}

// ---- validation ---------------------------------------------------------------------------
async function validateSchedule(b, existing) {
  const errors = [];
  let ch = b.channel || {};
  if (!ch.channel_id && (b.channel_name || '').trim()) {
    // a typed name without picking a result: take YouTube's top channel match
    const found = await YT.searchChannels(b.channel_name.trim()).catch(() => []);
    if (found[0]) ch = { channel_id: found[0].id, title: found[0].title, handle: found[0].handle, thumb: found[0].thumb };
  }
  if (!ch.channel_id) errors.push('Choose a YouTube channel.');
  const nb = S.normaliseBands(b.bands);
  errors.push(...nb.errors);
  const freq = Math.round(+b.freq_sec);
  if (!(freq >= 5)) errors.push('Frequency must be at least 5 seconds.');
  if (freq > 86400) errors.push('Frequency can be at most once a day.');
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(b.start_date || '')) errors.push('Pick a start date.');
  if (!re.test(b.end_date || '')) errors.push('Pick an end date.');
  if (re.test(b.start_date || '') && re.test(b.end_date || '') && b.end_date < b.start_date) errors.push('End date is before the start date.');
  if (re.test(b.end_date || '') && b.end_date < S.ymd(now()) && !existing) errors.push('End date is in the past.');
  if (re.test(b.start_date || '') && re.test(b.end_date || '') && S.daysBetween(b.start_date, b.end_date) > 366) errors.push('A schedule can run for at most a year.');
  const placement = ['none', 'lband', 'aston', 'both'].includes(b.placement) ? b.placement : 'none';
  const brand = b.brand_id ? q('SELECT id FROM brands WHERE id=?').get(b.brand_id) : null;
  if (placement !== 'none' && !brand) errors.push('Choose a brand for the L-band / Aston placement, or set placement to None.');
  return { errors, notes: nb.notes, row: {
    channel_name: ch.title || b.channel_name, channel_id: ch.channel_id, channel_handle: ch.handle || '', channel_thumb: ch.thumb || '',
    source: ['auto', 'live', 'uploads'].includes(b.source) ? b.source : 'auto', bands: nb.bands, freq_sec: freq,
    start_date: b.start_date, end_date: b.end_date, visible: b.visible ? 1 : 0, brand_id: brand ? brand.id : null,
    placement: brand ? placement : 'none', auto_place: b.auto_place === false ? 0 : 1, pick: b.pick === 'ai' ? 'ai' : 'rotate' } };
}
function uniqueFolder(base, selfId) {
  let f = base, n = 2;
  while (q('SELECT id FROM schedules WHERE folder=? AND id<>?').get(f, selfId || '')) f = `${base}_${n++}`;
  return f;
}

// ---- HTTP ----------------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.csv': 'text/csv' };
function send(res, code, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}
const ok = (res, b) => send(res, 200, b);
const bad = (res, msg, code = 400) => send(res, code, { error: msg });
function body(req, limit = 120 * 1024 * 1024) {
  return new Promise((res, rej) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { rej(new Error('Upload too large (120 MB max per request).')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { res(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { rej(new Error('Bad JSON')); } });
    req.on('error', rej);
  });
}
function serveFile(res, file, cache = 'no-cache', extra = {}) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return bad(res, 'Not found', 404);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache, ...extra });
    fs.createReadStream(file).pipe(res);
  });
}
function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + decodeURIComponent(rel));
  return p.startsWith(base + path.sep) ? p : null;
}

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/health', (req, res) => ok(res, { ok: true, app: 'tvgrab+', port: PORT, recording: live.size, uptime: Math.round(process.uptime()) }));

route('GET', '/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

route('GET', '/api/state', (req, res) => {
  const t = now();
  const scheds = allScheds().map(s => schedSummary(s, t));
  const totals = q('SELECT COUNT(*) n, COALESCE(SUM(bytes),0) bytes FROM grabs').get();
  const today = q('SELECT COUNT(*) n FROM grabs WHERE day=?').get(S.ymd(t)).n;
  const cost = q('SELECT COALESCE(SUM(cost),0) c, COUNT(*) n FROM usage').get();
  const upcoming = scheds.filter(s => s.status === 'active' && s.next_window).map(s => ({ id: s.id, name: s.channel_name, at: s.next_window.startMs })).sort((a, b) => a.at - b.at)[0] || null;
  ok(res, { now: t, schedules: scheds, recording: live.size, max_sessions: +setting('max_sessions'), grabs_total: totals.n, bytes_total: totals.bytes, grabs_today: today,
    disk_free: diskFree(), ai_key: AI.hasKey(), ai_cost: cost.c, ai_calls: cost.n, upcoming, brands: q('SELECT COUNT(*) n FROM brands').get().n });
});

// channels
route('GET', '/api/channels/search', async (req, res, u) => {
  const qs = (u.searchParams.get('q') || '').trim();
  if (qs.length < 2) return ok(res, { channels: [] });
  try { ok(res, { channels: await YT.searchChannels(qs) }); } catch (e) { bad(res, 'YouTube search failed: ' + e.message, 502); }
});
route('GET', '/api/channels/:id/live', async (req, res, u, p) => ok(res, await YT.liveStatus(p.id)));
route('POST', '/api/channels/preview', async (req, res) => {
  const b = await body(req);
  if (!b.channel_id) return bad(res, 'channel_id required');
  ok(res, job('preview', () => channelPreview(b)));
});
route('GET', '/api/jobs/:id', (req, res, u, p) => { const j = jobs.get(p.id); j ? ok(res, j) : bad(res, 'job not found', 404); });

// schedules
route('POST', '/api/schedules/plan', async (req, res) => {
  const b = await body(req);
  const nb = S.normaliseBands(b.bands);
  const sch = { bands: nb.bands, freq_sec: Math.max(5, +b.freq_sec || 60), start_date: b.start_date, end_date: b.end_date };
  if (!nb.bands.length || !b.start_date || !b.end_date || b.end_date < b.start_date) return ok(res, { plan: null, errors: nb.errors, notes: nb.notes });
  const avg = q('SELECT AVG(bytes) a FROM grabs').get().a || 260000;
  const costs = q('SELECT AVG(cost) c FROM usage WHERE created > ?').get(now() - 30 * 86400000).c;
  ok(res, { plan: S.plan(sch), bands: nb.bands, notes: nb.notes, folder: S.folderName(b.channel_name || 'Channel', b.start_date, b.end_date), avg_bytes: avg, ai_cost_per_grab: costs || null });
});
route('POST', '/api/schedules', async (req, res) => {
  const b = await body(req);
  const v = await validateSchedule(b);
  if (v.errors.length) return bad(res, v.errors.join(' '));
  const id = uid(10);
  const folder = uniqueFolder(S.folderName(v.row.channel_name, v.row.start_date, v.row.end_date));
  const r = v.row;
  q(`INSERT INTO schedules (id,channel_name,channel_id,channel_handle,channel_thumb,source,bands,freq_sec,start_date,end_date,folder,status,visible,brand_id,placement,auto_place,pick,created,updated)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, r.channel_name, r.channel_id, r.channel_handle, r.channel_thumb, r.source, JSON.stringify(r.bands), r.freq_sec,
    r.start_date, r.end_date, folder, 'active', r.visible, r.brand_id, r.placement, r.auto_place, r.pick, now(), now());
  fs.mkdirSync(path.join(DIR.grabs, folder), { recursive: true });
  const sch = getSched(id);
  const p = S.plan(sch);
  event(id, 'info', `Scheduled ${r.channel_name}: ${p.days} day${p.days > 1 ? 's' : ''} × ${r.bands.map(x => `${x.start}–${x.end}`).join(', ')}, a grab every ${fmtFreq(r.freq_sec)} → about ${p.totalGrabs.toLocaleString('en-IN')} grabs in ${folder}/`);
  setImmediate(tick);
  push('schedule', { id });
  ok(res, { id, folder, notes: v.notes });
});
route('GET', '/api/schedules/:id', (req, res, u, p) => {
  const sch = getSched(p.id);
  if (!sch) return bad(res, 'Schedule not found', 404);
  const t = now();
  const byDay = q('SELECT day, COUNT(*) n, COALESCE(SUM(bytes),0) bytes FROM grabs WHERE schedule_id=? GROUP BY day ORDER BY day').all(sch.id);
  const sessions = q('SELECT * FROM sessions WHERE schedule_id=? ORDER BY id DESC LIMIT 30').all(sch.id);
  const events = q('SELECT * FROM events WHERE schedule_id=? ORDER BY id DESC LIMIT 80').all(sch.id);
  ok(res, { ...schedSummary(sch, t), cells: cellStatus(sch, t), by_day: byDay, sessions, events,
    creatives: sch.brand_id ? brandCreatives(sch.brand_id) : [] });
});
route('GET', '/api/schedules/:id/grabs', (req, res, u, p) => {
  const day = u.searchParams.get('day');
  const before = +u.searchParams.get('before') || Number.MAX_SAFE_INTEGER;
  const limit = Math.min(500, +u.searchParams.get('limit') || 120);
  const rows = day
    ? q('SELECT * FROM grabs WHERE schedule_id=? AND day=? AND id<? ORDER BY id DESC LIMIT ?').all(p.id, day, before, limit)
    : q('SELECT * FROM grabs WHERE schedule_id=? AND id<? ORDER BY id DESC LIMIT ?').all(p.id, before, limit);
  ok(res, { grabs: rows.map(grabRow) });
});
route('PUT', '/api/schedules/:id', async (req, res, u, p) => {
  const sch = getSched(p.id);
  if (!sch) return bad(res, 'Schedule not found', 404);
  const b = await body(req);
  const v = await validateSchedule({ channel: { channel_id: sch.channel_id, title: sch.channel_name, handle: sch.channel_handle, thumb: sch.channel_thumb }, ...b }, sch);
  if (v.errors.length) return bad(res, v.errors.join(' '));
  const r = v.row;
  // the folder is the record of what was captured: it keeps its name once grabs exist
  const hasGrabs = q('SELECT COUNT(*) n FROM grabs WHERE schedule_id=?').get(sch.id).n > 0;
  const folder = hasGrabs ? sch.folder : uniqueFolder(S.folderName(r.channel_name, r.start_date, r.end_date), sch.id);
  if (!hasGrabs && folder !== sch.folder) { try { fs.renameSync(path.join(DIR.grabs, sch.folder), path.join(DIR.grabs, folder)); } catch { fs.mkdirSync(path.join(DIR.grabs, folder), { recursive: true }); } }
  const status = sch.status === 'completed' && !S.isFinished({ ...sch, ...r }, now()) ? 'active' : sch.status;
  q(`UPDATE schedules SET channel_name=?,channel_id=?,channel_handle=?,channel_thumb=?,source=?,bands=?,freq_sec=?,start_date=?,end_date=?,folder=?,status=?,visible=?,brand_id=?,placement=?,auto_place=?,pick=?,updated=? WHERE id=?`)
    .run(r.channel_name, r.channel_id, r.channel_handle, r.channel_thumb, r.source, JSON.stringify(r.bands), r.freq_sec, r.start_date, r.end_date, folder, status, r.visible, r.brand_id, r.placement, r.auto_place, r.pick, now(), sch.id);
  if (live.has(sch.id)) stopSession(sch.id, 'schedule edited — restarting with the new settings');
  coolUntil.delete(sch.id);
  event(sch.id, 'info', 'Schedule updated.');
  setTimeout(tick, 1500);
  push('schedule', { id: sch.id });
  ok(res, { id: sch.id, folder, notes: v.notes });
});
route('POST', '/api/schedules/:id/:action', async (req, res, u, p) => {
  const sch = getSched(p.id);
  if (!sch) return bad(res, 'Schedule not found', 404);
  if (p.action === 'pause') {
    q("UPDATE schedules SET status='paused', updated=? WHERE id=?").run(now(), sch.id);
    stopSession(sch.id, 'paused'); event(sch.id, 'info', 'Paused.');
  } else if (p.action === 'resume') {
    if (S.isFinished(sch, now())) return bad(res, 'This schedule has finished — extend its end date to resume it.');
    q("UPDATE schedules SET status='active', updated=? WHERE id=?").run(now(), sch.id);
    coolUntil.delete(sch.id); event(sch.id, 'info', 'Resumed.'); setImmediate(tick);
  } else if (p.action === 'retune') {
    coolUntil.delete(sch.id);
    if (live.has(sch.id)) stopSession(sch.id, 're-tune requested');
    setTimeout(tick, 2500);
  } else if (p.action === 'place-all') {
    if (!sch.brand_id || sch.placement === 'none') return bad(res, 'Attach a brand and choose L-band / Aston first.');
    const ids = q("SELECT id FROM grabs WHERE schedule_id=? AND (ai_status IS NULL OR ai_status='error') ORDER BY id").all(sch.id).map(r => r.id);
    ids.forEach(id => enqueuePlacement(id));
    return ok(res, { queued: ids.length });
  } else return bad(res, 'Unknown action', 404);
  push('schedule', { id: sch.id });
  ok(res, { ok: true });
});
route('DELETE', '/api/schedules/:id', (req, res, u, p) => {
  const sch = getSched(p.id);
  if (!sch) return bad(res, 'Schedule not found', 404);
  stopSession(sch.id, 'deleted');
  const files = u.searchParams.get('files') === '1';
  q('DELETE FROM grabs WHERE schedule_id=?').run(sch.id);
  q('DELETE FROM sessions WHERE schedule_id=?').run(sch.id);
  q('DELETE FROM events WHERE schedule_id=?').run(sch.id);
  q('DELETE FROM schedules WHERE id=?').run(sch.id);
  if (files) {
    fs.rmSync(path.join(DIR.grabs, sch.folder), { recursive: true, force: true });
    fs.rmSync(path.join(DIR.thumbs, sch.folder), { recursive: true, force: true });
  }
  push('schedule', { id: sch.id, deleted: true });
  ok(res, { ok: true, files_kept: !files, folder: sch.folder });
});

// zip download of a schedule's folder — any time, even mid-band
route('GET', '/api/schedules/:id/download', (req, res, u, p) => {
  const sch = getSched(p.id);
  if (!sch) return bad(res, 'Schedule not found', 404);
  const part = u.searchParams.get('part') || 'all';
  const day = u.searchParams.get('day');
  writeManifest(sch);
  const rows = (day ? q('SELECT * FROM grabs WHERE schedule_id=? AND day=? ORDER BY taken_at').all(sch.id, day) : q('SELECT * FROM grabs WHERE schedule_id=? ORDER BY taken_at').all(sch.id));
  const files = [`${sch.folder}/manifest.csv`];
  for (const g of rows) {
    if (part === 'all' || part === 'grabs') files.push(g.file);
    if ((part === 'all' || part === 'lband') && g.lband_file) files.push(g.lband_file);
    if ((part === 'all' || part === 'aston') && g.aston_file) files.push(g.aston_file);
  }
  const existing = files.filter(f => fs.existsSync(path.join(DIR.grabs, f)));
  const name = `${sch.folder}${part !== 'all' ? '-' + part : ''}${day ? '-' + day : ''}.zip`;
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  // -0: JPEGs are already compressed, so storing is as small and far faster
  const z = spawn('/usr/bin/zip', ['-0', '-q', '-', '-@'], { cwd: DIR.grabs });
  z.stdout.pipe(res);
  z.stdin.end(existing.join('\n') + '\n');
  z.on('error', () => res.end());
  req.on('close', () => { if (z.exitCode == null) z.kill(); });
});

// grabs
route('GET', '/api/grabs/:id', (req, res, u, p) => {
  const g = grabRow(q('SELECT * FROM grabs WHERE id=?').get(+p.id));
  if (!g) return bad(res, 'Grab not found', 404);
  const nb = q('SELECT (SELECT id FROM grabs WHERE schedule_id=? AND id<? ORDER BY id DESC LIMIT 1) prev, (SELECT id FROM grabs WHERE schedule_id=? AND id>? ORDER BY id LIMIT 1) next').get(g.schedule_id, g.id, g.schedule_id, g.id);
  ok(res, { ...g, prev: nb.prev, next: nb.next });
});
route('POST', '/api/grabs/:id/place', async (req, res, u, p) => {
  const b = await body(req);
  const g = q('SELECT * FROM grabs WHERE id=?').get(+p.id);
  if (!g) return bad(res, 'Grab not found', 404);
  const sch = getSched(g.schedule_id);
  if (!sch.brand_id) return bad(res, 'Attach a brand to this schedule first (Edit schedule → Brand creatives).');
  const kinds = Array.isArray(b.kinds) && b.kinds.length ? b.kinds.filter(k => ['lband', 'aston'].includes(k)) : null;
  pq.splice(0, pq.length, ...pq.filter(x => x.grabId !== g.id));
  enqueuePlacement(g.id, kinds);
  ok(res, { queued: true });
});

// brands + creatives
route('GET', '/api/brands', (req, res) => {
  const brands = q('SELECT * FROM brands ORDER BY created').all().map(b => ({ ...b, creatives: brandCreatives(b.id), schedules: q('SELECT id, channel_name FROM schedules WHERE brand_id=?').all(b.id) }));
  ok(res, { brands, ai_key: AI.hasKey() });
});
route('POST', '/api/brands', async (req, res) => {
  const b = await body(req);
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) return bad(res, 'Give the brand a name.');
  const id = uid(8);
  q('INSERT INTO brands (id,name,color,created) VALUES (?,?,?,?)').run(id, name, /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#ff8a3d', now());
  ok(res, { id });
});
route('PUT', '/api/brands/:id', async (req, res, u, p) => {
  const b = await body(req);
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) return bad(res, 'Give the brand a name.');
  q('UPDATE brands SET name=?, color=COALESCE(?,color) WHERE id=?').run(name, /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : null, p.id);
  ok(res, { ok: true });
});
route('DELETE', '/api/brands/:id', (req, res, u, p) => {
  const used = q('SELECT COUNT(*) n FROM schedules WHERE brand_id=?').get(p.id).n;
  if (used) return bad(res, `This brand is attached to ${used} schedule${used > 1 ? 's' : ''} — detach it first.`);
  for (const c of brandCreatives(p.id)) { fs.rmSync(path.join(DIR.creatives, c.file), { force: true }); fs.rmSync(path.join(DIR.creatives, c.thumb), { force: true }); }
  q('DELETE FROM creatives WHERE brand_id=?').run(p.id);
  q('DELETE FROM brands WHERE id=?').run(p.id);
  ok(res, { ok: true });
});
route('POST', '/api/brands/:id/creatives', async (req, res, u, p) => {
  const brand = q('SELECT * FROM brands WHERE id=?').get(p.id);
  if (!brand) return bad(res, 'Brand not found', 404);
  const b = await body(req);
  const kind = b.kind === 'aston' ? 'aston' : b.kind === 'lband' ? 'lband' : null;
  if (!kind) return bad(res, 'kind must be lband or aston');
  const files = Array.isArray(b.files) ? b.files : [];
  if (!files.length) return bad(res, 'No files received.');
  const dir = path.join(DIR.creatives, brand.id);
  fs.mkdirSync(dir, { recursive: true });
  const created = [], failed = [];
  for (const f of files) {
    const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/i.exec(f.data || '');
    if (!m) { failed.push(`${f.name}: only PNG, JPG, WEBP or GIF images`); continue; }
    const id = uid(10);
    const ext = m[1].toLowerCase().replace('jpeg', 'jpg');
    const rel = `${brand.id}/${id}.${ext}`, thumbRel = `${brand.id}/${id}-thumb.png`;
    fs.writeFileSync(path.join(DIR.creatives, rel), Buffer.from(m[2], 'base64'));
    try {
      const info = await compose('inspect', path.join(DIR.creatives, rel), path.join(DIR.creatives, thumbRel));
      const warn = kind === 'lband' && Math.abs(info.w / info.h - 16 / 9) > 0.08 ? 'not 16:9 — it will be stretched to the TV frame' : kind === 'aston' && info.w / info.h < 2.5 ? 'quite tall for a strip — it will be height-capped' : null;
      const win = kind === 'lband' ? (info.window || null) : null;
      q('INSERT INTO creatives (id,brand_id,kind,name,file,thumb,w,h,alpha,window,window_src,describe,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, brand.id, kind, String(f.name || 'creative').slice(0, 120), rel, thumbRel, info.w, info.h, info.alpha ? 1 : 0,
          JSON.stringify(win || (kind === 'lband' ? { x: 0, y: 0, w: 0.78, h: 0.78 } : null)), win ? 'alpha' : (kind === 'lband' ? 'default' : null), warn ? JSON.stringify({ warn }) : null, now());
      created.push(id);
      readCreative(id);
    } catch (e) {
      fs.rmSync(path.join(DIR.creatives, rel), { force: true });
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  ok(res, { created, failed });
});
route('PUT', '/api/creatives/:id', async (req, res, u, p) => {
  const c = creativeRow(q('SELECT * FROM creatives WHERE id=?').get(p.id));
  if (!c) return bad(res, 'Creative not found', 404);
  const b = await body(req);
  if (b.window) {
    const w = AI.sanitiseWindow(b.window);
    if (!w) return bad(res, 'Window must be inside the frame.');
    q("UPDATE creatives SET window=?, window_src='manual' WHERE id=?").run(JSON.stringify(w), c.id);
  }
  if (b.name) q('UPDATE creatives SET name=? WHERE id=?').run(String(b.name).slice(0, 120), c.id);
  ok(res, creativeRow(q('SELECT * FROM creatives WHERE id=?').get(c.id)));
});
route('DELETE', '/api/creatives/:id', (req, res, u, p) => {
  const c = q('SELECT * FROM creatives WHERE id=?').get(p.id);
  if (!c) return bad(res, 'Creative not found', 404);
  fs.rmSync(path.join(DIR.creatives, c.file), { force: true });
  fs.rmSync(path.join(DIR.creatives, c.thumb), { force: true });
  q('DELETE FROM creatives WHERE id=?').run(c.id);
  ok(res, { ok: true });
});
// try a creative on a real frame (latest grab, or a chosen one) before using it
route('POST', '/api/creatives/:id/try', async (req, res, u, p) => {
  const c = creativeRow(q('SELECT * FROM creatives WHERE id=?').get(p.id));
  if (!c) return bad(res, 'Creative not found', 404);
  const b = await body(req);
  const g = b.grab_id ? q('SELECT * FROM grabs WHERE id=?').get(+b.grab_id) : q('SELECT * FROM grabs ORDER BY id DESC LIMIT 1').get();
  const prev = !g ? fs.readdirSync(DIR.previews).filter(f => f.endsWith('.jpg')).sort().pop() : null;
  const src = g ? path.join(DIR.grabs, g.file) : prev ? path.join(DIR.previews, prev) : path.join(ROOT, 'public', 'sample-frame.jpg');
  const out = `try-${c.id}-${Date.now()}.jpg`;
  const spec = { grab: src, creative: path.join(DIR.creatives, c.file), out: path.join(DIR.tmp, out) };
  try {
    if (c.kind === 'lband') await compose('lband', { ...spec, window: c.window, alpha: c.alpha && c.window_src === 'alpha' });
    else await compose('aston', { ...spec, box: { y: 0.74, w: 0.9, align: 'center' } });
    ok(res, { url: `/files/tmp/${out}`, frame: g ? 'latest grab' : prev ? 'channel preview' : 'sample frame' });
  } catch (e) { bad(res, e.message, 500); }
});

// settings
route('GET', '/api/settings', (req, res) => {
  const own = setting('openrouter_key');
  const shared = sharedKey();
  ok(res, { key_source: own ? 'app' : shared ? 'shared' : process.env.OPENROUTER_API_KEY ? 'env' : 'none', key_hint: (own || shared) ? '••••' + (own || shared).slice(-4) : '',
    models: { vision: setting('model_vision') || AI.DEFAULT_MODELS.vision, vision_fallback: setting('model_vision_fallback') || AI.DEFAULT_MODELS.vision_fallback },
    defaults: AI.DEFAULT_MODELS, max_sessions: +setting('max_sessions'), jpeg_quality: +setting('jpeg_quality'), min_free_mb: +setting('min_free_mb'),
    out: `${setting('out_w')}x${setting('out_h')}`, disk_free: diskFree(), data_dir: DATA,
    usage: q('SELECT model, COUNT(*) calls, COALESCE(SUM(cost),0) cost, AVG(ms) ms FROM usage GROUP BY model').all() });
});
route('PUT', '/api/settings', async (req, res) => {
  const b = await body(req);
  if (typeof b.openrouter_key === 'string') setSetting('openrouter_key', b.openrouter_key.trim());
  for (const k of ['vision', 'vision_fallback']) if (typeof b.models?.[k] === 'string') setSetting('model_' + k, b.models[k].trim());
  if (b.max_sessions != null) setSetting('max_sessions', Math.max(1, Math.min(6, Math.round(+b.max_sessions) || 2)));
  if (b.jpeg_quality != null) setSetting('jpeg_quality', Math.max(60, Math.min(100, Math.round(+b.jpeg_quality) || 90)));
  if (b.min_free_mb != null) setSetting('min_free_mb', Math.max(200, Math.round(+b.min_free_mb) || 1024));
  if (b.out && /^(1920x1080|1280x720)$/.test(b.out)) { const [w, h] = b.out.split('x'); setSetting('out_w', w); setSetting('out_h', h); }
  ok(res, { ok: true });
});
route('POST', '/api/settings/test', async (req, res) => {
  try {
    const t0 = now();
    const r = await AI.chat({ model: setting('model_vision') || AI.DEFAULT_MODELS.vision, content: [{ type: 'text', text: 'Reply with JSON {"ok": true}' }], maxTokens: 50 });
    ok(res, { ok: !!r.ok, ms: now() - t0 });
  } catch (e) { bad(res, e.message, 502); }
});

function fmtFreq(s) { return s % 3600 === 0 ? `${s / 3600} h` : s % 60 === 0 ? `${s / 60} min` : `${s} s`; }

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (u.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(u.pathname);
        if (m) return await r.fn(req, res, u, m.groups || {});
      }
      return bad(res, 'Not found', 404);
    }
    if (u.pathname.startsWith('/files/')) {
      const [, , kind, ...rest] = u.pathname.split('/');
      const base = DIR[kind];
      if (!base || !['grabs', 'thumbs', 'creatives', 'previews', 'tmp'].includes(kind)) return bad(res, 'Not found', 404);
      const file = safeJoin(base, rest.join('/'));
      if (!file) return bad(res, 'Not found', 404);
      const dl = u.searchParams.get('download') ? { 'Content-Disposition': `attachment; filename="${path.basename(file)}"` } : {};
      return serveFile(res, file, kind === 'tmp' || kind === 'previews' ? 'no-cache' : 'public, max-age=86400', dl);
    }
    const file = safeJoin(path.join(ROOT, 'public'), u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return serveFile(res, file);
    return serveFile(res, path.join(ROOT, 'public', 'index.html'));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) bad(res, e.message, 500); else res.end();
  }
});

// clear old try-on / preview files once a day
function sweep() {
  const cutoff = now() - 2 * 86400000;
  for (const d of [DIR.tmp, DIR.previews]) for (const f of fs.readdirSync(d)) { const p = path.join(d, f); try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); } catch {} }
}

reapOrphans();
sweep();
setInterval(sweep, 6 * 3600000).unref();
server.listen(PORT, () => {
  console.log(`tvgrab+ on http://localhost:${PORT}`);
  tick();
  setInterval(tick, 5000);
});

function shutdown() {
  for (const id of live.keys()) stopSession(id, 'server stopping');
  setTimeout(() => process.exit(0), live.size ? 4000 : 0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
