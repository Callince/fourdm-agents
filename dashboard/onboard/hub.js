// Onboarding hub — one intake for the six tools that need a client's own data.
// Mounted by the dashboard server under /onboard and /api/onboard/*.
//   pick tools → fill only the fields those tools need → connect first-party
//   data (Windsor accounts picked from a detected list, or file exports) →
//   readiness check → Implement → live progress with elapsed / remaining time →
//   the deliverable in the requested format.
const fs = require('fs');
const path = require('path');
const os = require('os');
const T = require('./tools');
const A = require('./adapters');
const D = require('./docs');

const DATA = process.env.ONBOARD_DATA || path.join(__dirname, '..', 'data', 'onboard');
const FILES = path.join(DATA, 'files');
const SHARED = path.join(os.homedir(), '.config', 'fourdm', 'connectors.json');
fs.mkdirSync(FILES, { recursive: true });

/* --------------------------------- store ---------------------------------- */
const load = (name, def) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch { return def; } };
const persist = (name, obj) => { const f = path.join(DATA, name); fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 1)); fs.renameSync(f + '.tmp', f); };
const clients = load('clients.json', []);
const runs = load('runs.json', []);
const timings = load('timings.json', {});
const saveClients = () => persist('clients.json', clients);
let runsDirty = null;
const saveRuns = () => { if (runsDirty) return; runsDirty = setTimeout(() => { runsDirty = null; persist('runs.json', runs); }, 400); };
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// A run that was mid-flight when the hub last stopped is no longer being watched.
for (const r of runs) if (['queued', 'running'].includes(r.status)) { r.status = 'interrupted'; r.message = 'The hub restarted while this was running. Resume picks up where it left off.'; }

// A document that was being understood when the hub last stopped is no longer being worked on.
for (const c of clients) for (const f of c.files || []) if (f.ai && f.ai.status === 'working') f.ai = { status: 'failed', error: 'The hub restarted while this was being read. Press Try again.' };

const clientById = id => clients.find(c => c.id === id);
const runById = id => runs.find(r => r.id === id);

/* ------------------------------ time estimates ---------------------------- */
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function estMs(tool, key, hintMin) {
  const seen = timings[tool] && timings[tool][key];
  if (seen && seen.length) return median(seen);
  if (key === 'prepare' || key === 'export') return 60000;
  const d = (T.EST_MIN[tool] || {})[key];
  return Math.round((hintMin || d || 8) * 60000);
}
function learn(tool, step) {
  if (!step.startedAt || !step.endedAt || step.mode === 'cached' || step.key === 'prepare') return;
  const ms = step.tookMs || (step.endedAt - step.startedAt);
  if (ms < 3000) return;
  timings[tool] = timings[tool] || {}; (timings[tool][step.key] = timings[tool][step.key] || []).push(ms);
  timings[tool][step.key] = timings[tool][step.key].slice(-5); persist('timings.json', timings);
}
function view(run) {
  const now = Date.now();
  const end = run.endedAt || now;
  let remaining = 0, total = 0, doneMs = 0;
  for (const s of run.steps || []) {
    total += s.estMs;
    if (s.status === 'done' || s.status === 'skipped') { doneMs += s.estMs; continue; }
    if (s.status === 'running') { const spent = now - (s.startedAt || now); remaining += Math.max(s.estMs - spent, s.estMs * 0.08); doneMs += Math.min(spent, s.estMs * 0.92); }
    else remaining += s.estMs;
  }
  const live = ['queued', 'running'].includes(run.status);
  return { ...run, elapsedMs: run.startedAt ? end - run.startedAt : 0, remainingMs: live ? Math.round(remaining) : 0,
    percent: run.status === 'done' ? 100 : total ? Math.min(99, Math.round(doneMs / total * 100)) : 0 };
}

/* ------------------------------- orchestrator ------------------------------ */
const queues = {};        // one run at a time per app: their cost meters and clocks are process-wide
const stopFlags = new Set();
let ensureUp = async () => true;

function makeCtx(run, client, tool) {
  const ctx = {
    run, client, tool,
    save: saveRuns, saveClient: saveClients,
    stopRequested: () => stopFlags.has(run.id),
    step(key) {
      let s = run.steps.find(x => x.key === key);
      if (!s) { s = { key, name: key === 'prepare' ? 'Preparing the brief and data' : key === 'export' ? 'Building the deliverable' : key, status: 'pending', estMs: estMs(tool.key, key) }; key === 'prepare' ? run.steps.unshift(s) : run.steps.push(s); }
      if (key === 'prepare' && s.status === 'pending') ctx.start(s);
      return s;
    },
    plan(list) {
      const old = Object.fromEntries(run.steps.map(s => [s.key, s]));
      const mid = list.map(a => old[a.key] ? { ...old[a.key], name: a.name } : { key: a.key, name: a.name, status: 'pending', estMs: estMs(tool.key, a.key, a.estMin) });
      const prep = old.prepare || { key: 'prepare', name: 'Preparing the brief and data', status: 'pending', estMs: 60000 };
      const exp = old.export ? { ...old.export, status: 'pending', startedAt: null, endedAt: null } : { key: 'export', name: 'Building the deliverable', status: 'pending', estMs: 60000 };
      run.steps = [prep, ...mid, exp]; saveRuns();
    },
    start(s) { s.status = 'running'; s.startedAt = Date.now(); s.endedAt = null; s.message = ''; run.current = s.name; saveRuns(); },
    note(s, msg, progress) { if (msg) { s.message = String(msg).slice(0, 240); run.message = s.message; } if (progress != null) s.progress = progress; },
    message(msg) { run.message = String(msg).slice(0, 240); },
    done(s, msg) { s.status = 'done'; s.endedAt = Date.now(); if (!s.startedAt) s.startedAt = s.endedAt; if (msg) s.message = msg; learn(tool.key, s); saveRuns(); },
    fail(s, msg) { s.status = 'failed'; s.endedAt = Date.now(); s.message = msg; saveRuns(); },
    warn(msg) { if (!run.warnings.includes(msg)) run.warnings.push(msg); saveRuns(); },
    gap(g) { run.gaps.push(g); saveRuns(); },
    files: () => (client.files || []),
    readFile: f => fs.readFileSync(path.join(FILES, client.id, f.stored)),
    // A client document goes to the apps as its reading notes plus its full text in parts the apps keep whole.
    docParts(f) {
      const dir = path.join(FILES, client.id), base = f.name.replace(/\.[^.]+$/, ''), out = [];
      const rd = n => { try { return fs.readFileSync(path.join(dir, n)); } catch { return null; } };
      const notes = rd(`${f.id}.notes.md`); if (notes && notes.length) out.push({ name: `${base} - reading notes.md`, data: notes, notes: true });
      const text = rd(`${f.id}.txt`);
      if (text && text.length) { const parts = D.splitText(text.toString('utf8'), 55000); parts.forEach((t, i) => out.push({ name: `${base} - full text ${i + 1} of ${parts.length}.txt`, data: Buffer.from(t) })); }
      return out;
    }
  };
  return ctx;
}

function enqueue(run) {
  const tool = T.byKey(run.tool);
  const prev = queues[tool.key] || Promise.resolve();
  const job = prev.catch(() => {}).then(async () => {
    const client = clientById(run.clientId);
    if (stopFlags.has(run.id)) { run.status = 'stopped'; run.message = 'Stopped before it started'; stopFlags.delete(run.id); saveRuns(); return; }
    if (!client) { run.status = 'failed'; run.error = 'Client was removed'; saveRuns(); return; }
    run.status = 'running'; run.startedAt = run.startedAt || Date.now(); run.endedAt = null; run.error = null; run.gaps = []; run.message = 'Starting'; saveRuns();
    try {
      if (!(await ensureUp(tool.app))) throw new Error(`${tool.name} did not start. Check its log from the dashboard.`);
      await A.execute(makeCtx(run, client, tool));
      run.status = 'done'; run.message = run.gaps.length ? 'Finished, with data gaps listed below' : 'Finished';
    } catch (e) {
      const live = run.steps.find(s => s.status === 'running');
      if (live) { live.status = e.stopped ? 'pending' : 'failed'; live.endedAt = Date.now(); if (!e.stopped) live.message = e.message; }
      run.status = e.stopped ? 'stopped' : 'failed';
      run.error = e.stopped ? null : e.message; run.message = e.stopped ? 'Stopped' : 'Stopped on an error';
    }
    run.endedAt = Date.now(); run.current = null; stopFlags.delete(run.id); saveRuns();
  });
  queues[tool.key] = job;
}

/* -------------------------------- readiness -------------------------------- */
const blank = v => v == null || (Array.isArray(v) ? !v.length : String(v).trim() === '');
function connected(client, tool, src) {
  if (((client.sources && client.sources.windsor && client.sources.windsor[src]) || []).length) return true;
  const d = (client.sources && client.sources.direct) || {};
  if (tool.key === 'perfaudit') {
    if (src === 'googleanalytics4' && d.ga4_property) return true;
    if (src === 'searchconsole' && d.gsc_site) return true;
    if (src === 'facebook' && (d.meta_ad_accounts || []).length) return true;
  }
  return false;
}
function readiness(client, tool, st) {
  const checks = [], f = client.fields || {};
  const add = (ok, level, label, detail) => checks.push({ ok, level: ok ? 'ok' : level, label, detail: detail || '' });
  const miss = tool.required.filter(k => blank(f[k]));
  add(!miss.length, 'block', 'Brief', miss.length ? `Still needed: ${miss.map(k => T.FIELDS[k].label).join(', ')}` : 'Every required field is filled');
  if (!blank(f.url)) { const okUrl = !!A.hostOf(f.url) && /\./.test(A.hostOf(f.url)); add(okUrl, 'block', 'Website address', okUrl ? A.hostOf(f.url) : 'Must be a real domain, e.g. www.brand.com'); }
  if (tool.key === 'perfaudit' && f.audit_start && f.audit_end) add(f.audit_start <= f.audit_end, 'block', 'Audit window', f.audit_start <= f.audit_end ? `${f.audit_start} to ${f.audit_end}` : 'The start date is after the end date');
  if (tool.kind === 'audit' && /australia/i.test(f.geography || '')) add(false, 'warn', 'Market', 'This app currently resolves "Australia" to the United States locale, so search data would be for the wrong country.');
  add(st.up, 'info', 'App', st.up ? 'Running' : 'Stopped. It is started for you when you press Implement.');
  if (st.up) add(st.llm, 'block', 'AI engine', st.llm ? 'Ready' : (st.note || 'No model key is configured in this app, so its agents cannot run'));
  const anyWindsorPick = Object.keys(tool.needs).some(s => ((client.sources && client.sources.windsor && client.sources.windsor[s]) || []).length);
  if (st.up && anyWindsorPick) add(st.windsor, 'block', 'Windsor.ai key', st.windsor ? 'Present in this app' : 'This app has no Windsor.ai key, so the accounts you picked cannot be read. Save the key in step 3.');
  const paid = Object.keys(tool.needs).filter(s => tool.needs[s] === 'paid');
  if (paid.length) {
    const have = paid.filter(s => connected(client, tool, s));
    add(have.length > 0, 'ack', 'Paid media data', have.length ? `Connected: ${have.map(s => T.SOURCES[s].short).join(', ')}` : `No ad account connected (${paid.map(s => T.SOURCES[s].short).join(' or ')}). Spend, CPL and ROAS would be reported as "not measured".`);
  }
  for (const [src, lvl] of Object.entries(tool.needs)) {
    if (lvl === 'paid') continue;
    const ok = connected(client, tool, src);
    if (lvl === 'optional' && !ok) continue;
    add(ok, lvl === 'essential' ? 'ack' : 'warn', T.SOURCES[src].label, ok ? 'Account chosen' : lvl === 'essential' ? 'Not connected. Figures that only this source can give will be marked as not measured or estimated.' : 'Not connected (recommended).');
  }
  for (const src of ['searchconsole', 'googleanalytics4']) {
    const n = ((client.sources && client.sources.windsor && client.sources.windsor[src]) || []).length;
    if (n > 1 && tool.needs[src]) add(false, 'warn', `${n} ${T.SOURCES[src].short} properties chosen`, 'Their figures are added together. Keep more than one only if they are different sites; a domain property and a URL property of the same site would be counted twice.');
  }
  const nFiles = (client.files || []).length;
  if (nFiles && !tool.files) add(false, 'warn', 'Uploaded files', 'This app has no way to read uploaded files; they are ignored for it.');
  const busy = runs.find(r => r.clientId === client.id && r.tool === tool.key && ['queued', 'running'].includes(r.status));
  if (busy) add(false, 'block', 'Already running', 'This tool is already running for this client');
  const blocks = checks.filter(c => c.level === 'block');
  const acks = checks.filter(c => c.level === 'ack');
  const acked = !!(client.ack && client.ack[tool.key]);
  return { tool: tool.key, checks, blocked: blocks.length > 0, needsAck: acks.length > 0, acked, ready: !blocks.length && (!acks.length || acked) };
}

/* ------------------------------ client documents --------------------------- */
const DOC_SPEC = Object.entries(T.FIELDS).filter(([k]) => k !== 'output_format').map(([key, f]) => ({ key, label: f.label, type: f.type, options: f.options, ph: f.ph }));
const rmDoc = (c, f) => { for (const n of [f.stored, `${f.id}.txt`, `${f.id}.notes.md`]) fs.rmSync(path.join(FILES, c.id, n), { force: true }); };
// Runs in the background; the page polls the client record for the result.
function understandDoc(c, f) {
  const dir = path.join(FILES, c.id);
  if (!D.hasKey()) { f.ai = { status: 'nokey' }; saveClients(); return; }
  const startedAt = Date.now();
  f.ai = { status: 'working', startedAt }; saveClients();
  (async () => {
    const text = fs.readFileSync(path.join(dir, `${f.id}.txt`), 'utf8');
    const scan = f.read.scanned && /\.pdf$/i.test(f.name);
    const u = await D.understand({ name: f.name, text, pdf: scan ? fs.readFileSync(path.join(dir, f.stored)) : null, pages: f.read.count, spec: DOC_SPEC, onProgress: m => { f.ai.message = m; } });
    fs.writeFileSync(path.join(dir, `${f.id}.notes.md`), D.notesMarkdown(f.name, f.read, u));
    f.ai = { status: 'done', startedAt, endedAt: Date.now(), ...u };
  })().catch(e => { f.ai = { status: 'failed', error: e.message }; }).finally(() => { if ((c.files || []).includes(f)) saveClients(); });
}

/* ------------------------------- connections ------------------------------- */
const toolStatus = async () => Object.fromEntries(await Promise.all(T.TOOLS.map(async t => [t.key, await A.status(t)])));

async function connections(q) {
  const out = { apps: await toolStatus(), windsor: { configured: false, connectors: {}, suggestion: {} }, google: null, meta: null, error: '' };
  const pa = T.byKey('perfaudit');
  if (!out.apps.perfaudit.up) { out.error = 'Performance Audit+ is stopped. Account detection runs through it; start it from the dashboard.'; return out; }
  try {
    out.windsor = await A.call(pa.port, 'POST', '/api/windsor/accounts', { brand: q.brand || '', url: q.url || '', force: !!q.force }, { timeout: 180000 });
    if (out.apps.perfaudit.google) out.google = await A.call(pa.port, 'GET', '/api/google/properties' + (q.force ? '?refresh=1' : ''), null, { timeout: 60000 }).catch(() => null);
    if (out.apps.perfaudit.meta) out.meta = await A.call(pa.port, 'GET', '/api/meta/accounts' + (q.force ? '?refresh=1' : ''), null, { timeout: 60000 }).catch(() => null);
  } catch (e) { out.error = `Account detection failed: ${e.message}`; }
  return out;
}

// One paste reaches every app that reads that credential. Values are never logged or echoed.
async function saveKeys(b) {
  const res = { saved: [], failed: [], test: null };
  if (String(b.anthropic_key || '').trim()) { D.saveAiKey(b.anthropic_key); res.saved.push('Document reading'); }
  const wk = String(b.windsor_api_key || '').trim();
  if (wk) {
    if (!/^[A-Za-z0-9]{24,64}$/.test(wk)) throw new Error('That does not look like a Windsor.ai API key (24 to 64 letters and digits, from windsor.ai → Account → API key).');
    for (const t of T.TOOLS) {
      if (!(await A.status(t)).up) { res.failed.push({ tool: t.name, why: 'app is stopped' }); continue; }
      try { await A.call(t.port, 'POST', '/api/settings', { windsor_api_key: wk }); res.saved.push(t.name); } catch (e) { res.failed.push({ tool: t.name, why: e.message }); }
    }
    try {                                                  // the shared file is the fallback for apps that were down
      const cur = JSON.parse(fs.readFileSync(SHARED, 'utf8')); cur.windsor_api_key = wk;
      fs.writeFileSync(SHARED, JSON.stringify(cur, null, 2), { mode: 0o600 });
    } catch { /* no shared file: the per-app saves above are what count */ }
  }
  const pa = T.byKey('perfaudit');
  const direct = {};
  if (String(b.google_sa_json || '').trim()) direct.google_sa_json = String(b.google_sa_json).trim();
  if (String(b.meta_system_token || '').trim()) direct.meta_system_token = String(b.meta_system_token).trim();
  if (Object.keys(direct).length) { await A.call(pa.port, 'POST', '/api/settings', direct); res.saved.push('Performance Audit+ (direct access)'); }
  const which = wk ? 'windsor' : direct.google_sa_json ? 'google' : direct.meta_system_token ? 'meta' : '';
  if (which) res.test = await A.call(pa.port, 'POST', '/api/test-source', { source: which, ...(which === 'google' ? { conn: 'sa' } : which === 'meta' ? { conn: 'system' } : {}) }, { timeout: 120000 }).catch(e => ({ ok: false, message: e.message }));
  if (direct.google_sa_json) { try { res.serviceEmail = JSON.parse(direct.google_sa_json).client_email; } catch { /* validated by the app */ } }
  return res;
}

/* ---------------------------------- HTTP ----------------------------------- */
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readRaw = (req, max) => new Promise((resolve, reject) => { const chunks = []; let n = 0; req.on('data', c => { n += c.length; if (n > max) { reject(new Error('That is larger than the 25 MB limit')); req.destroy(); } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
const readJson = async req => { const b = await readRaw(req, 2e6); if (!b.length) return {}; try { return JSON.parse(b.toString('utf8')); } catch { throw new Error('Invalid JSON'); } };
const local = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const sameOrigin = req => { const o = req.headers.origin; if (!o) return true; try { return ['localhost', '127.0.0.1'].includes(new URL(o).hostname); } catch { return false; } };

const cleanClient = b => {
  const fields = {};
  for (const [k, v] of Object.entries(b.fields || {})) if (T.FIELDS[k]) fields[k] = Array.isArray(v) ? v.map(String) : typeof v === 'boolean' ? v : String(v);
  const windsor = {};
  for (const [src, arr] of Object.entries((b.sources && b.sources.windsor) || {})) if (T.SOURCES[src] && Array.isArray(arr)) windsor[src] = arr.filter(a => a && a.id != null).map(a => ({ id: String(a.id), name: String(a.name || a.id) }));
  const d = (b.sources && b.sources.direct) || {};
  const direct = { ga4_property: String(d.ga4_property || ''), gsc_site: String(d.gsc_site || ''), meta_ad_accounts: (Array.isArray(d.meta_ad_accounts) ? d.meta_ad_accounts : []).map(String) };
  return { fields, tools: (b.tools || []).filter(k => T.byKey(k)), sources: { windsor, direct }, ack: Object.fromEntries(Object.entries(b.ack || {}).filter(([k]) => T.byKey(k)).map(([k, v]) => [k, !!v])) };
};

async function handle(req, res, u) {
  const p = u.pathname, M = req.method;
  if (!local(req)) return send(res, 403, { error: 'The onboarding hub only answers on this computer.' });
  if (M !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'Cross-site request refused.' });
  try {
    let m;
    if (p === '/api/onboard/tools' && M === 'GET') return send(res, 200, { tools: T.TOOLS, fields: T.FIELDS, sources: T.SOURCES, status: await toolStatus(), ai: D.hasKey() });

    if (p === '/api/onboard/clients' && M === 'GET') return send(res, 200, clients.map(c => ({ id: c.id, brand: c.fields.brand || 'Untitled', tools: c.tools, updatedAt: c.updatedAt })));
    if (p === '/api/onboard/clients' && M === 'POST') {
      const c = { id: uid('c'), files: [], projectIds: {}, handles: {}, createdAt: Date.now(), updatedAt: Date.now(), ...cleanClient(await readJson(req)) };
      clients.unshift(c); saveClients(); return send(res, 200, c);
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)$/))) {
      const c = clientById(m[1]); if (!c) return send(res, 404, { error: 'Client not found' });
      if (M === 'GET') return send(res, 200, c);
      if (M === 'PUT') {
        const n = cleanClient(await readJson(req));
        if (c.fields.brand && n.fields.brand && c.fields.brand.trim().toLowerCase() !== n.fields.brand.trim().toLowerCase()) { c.projectIds = {}; c.handles = {}; }  // a different brand is a different brief
        Object.assign(c, n, { updatedAt: Date.now() }); saveClients(); return send(res, 200, c);
      }
      if (M === 'DELETE') { clients.splice(clients.indexOf(c), 1); saveClients(); fs.rmSync(path.join(FILES, c.id), { recursive: true, force: true }); return send(res, 200, { ok: true }); }
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)\/files$/)) && M === 'POST') {
      const c = clientById(m[1]); if (!c) return send(res, 404, { error: 'Client not found' });
      const name = path.basename(String(u.searchParams.get('name') || 'file')).replace(/[^\w.\- ()]+/g, '_').slice(0, 120);
      const kq = u.searchParams.get('kind'), kind = kq === 'leads' ? 'leads' : kq === 'doc' ? 'doc' : 'data';
      if (kind === 'doc' && !D.TYPES.test(name)) throw new Error(/\.(doc|ppt)$/i.test(name) ? 'Old .doc and .ppt files cannot be read. Save it as .docx or .pptx and upload that.' : 'Upload a Word (.docx), PowerPoint (.pptx) or PDF (.pdf) file.');
      if (kind === 'leads' && !/\.(csv|tsv|txt|xlsx)$/i.test(name)) throw new Error('A lead file must be .csv, .tsv, .txt or .xlsx');
      const buf = await readRaw(req, 25 * 1024 * 1024);
      if (!buf.length) throw new Error('The file is empty');
      const f = { id: uid('f'), name, kind, bytes: buf.length }; f.stored = `${f.id}${path.extname(name)}`;
      fs.mkdirSync(path.join(FILES, c.id), { recursive: true }); fs.writeFileSync(path.join(FILES, c.id, f.stored), buf);
      if (kind === 'leads') c.files = c.files.filter(x => x.kind !== 'leads');
      if (kind === 'doc') {
        try {
          const r = await D.read(buf, name, path.join(FILES, c.id, f.stored));
          fs.writeFileSync(path.join(FILES, c.id, `${f.id}.txt`), r.text);
          f.read = { unit: r.unit, count: r.count, words: r.words, chars: r.chars, scanned: !!r.scanned, outline: r.outline.slice(0, 80), notes: r.notes };
        } catch (e) { rmDoc(c, f); throw e; }
        for (const old of c.files.filter(x => x.kind === 'doc' && x.name === name)) rmDoc(c, old);       // the same file again replaces the earlier copy
        c.files = c.files.filter(x => !(x.kind === 'doc' && x.name === name));
        c.files.push(f); understandDoc(c, f); return send(res, 200, c);
      }
      c.files.push(f); saveClients(); return send(res, 200, c);
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)\/files\/(\w+)$/)) && M === 'DELETE') {
      const c = clientById(m[1]); if (!c) return send(res, 404, { error: 'Client not found' });
      const f = c.files.find(x => x.id === m[2]); if (f) { rmDoc(c, f); c.files = c.files.filter(x => x !== f); saveClients(); }
      return send(res, 200, c);
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)\/files\/(\w+)\/(understand|text)$/))) {
      const c = clientById(m[1]); const f = c && c.files.find(x => x.id === m[2] && x.kind === 'doc');
      if (!f) return send(res, 404, { error: 'Document not found' });
      if (m[3] === 'understand' && M === 'POST') { if (!(f.ai && f.ai.status === 'working')) understandDoc(c, f); return send(res, 200, c); }
      if (m[3] === 'text' && M === 'GET') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(fs.readFileSync(path.join(FILES, c.id, `${f.id}.txt`))); }
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)\/readiness$/)) && M === 'GET') {
      const c = clientById(m[1]); if (!c) return send(res, 404, { error: 'Client not found' });
      const st = await toolStatus();
      return send(res, 200, c.tools.map(k => readiness(c, T.byKey(k), st[k])));
    }
    if ((m = p.match(/^\/api\/onboard\/clients\/(\w+)\/implement$/)) && M === 'POST') {
      const c = clientById(m[1]); if (!c) return send(res, 404, { error: 'Client not found' });
      if (!c.tools.length) throw new Error('Choose at least one tool first');
      const st = await toolStatus();
      const rd = c.tools.map(k => readiness(c, T.byKey(k), st[k]));
      const bad = rd.filter(r => !r.ready);
      if (bad.length) return send(res, 409, { error: `Not ready: ${bad.map(r => T.byKey(r.tool).name).join(', ')}`, readiness: rd });
      const made = c.tools.map(k => {
        const r = { id: uid('r'), clientId: c.id, brand: c.fields.brand, tool: k, toolName: T.byKey(k).name, status: 'queued', steps: [], gaps: [], warnings: [], message: 'Queued', createdAt: Date.now(), format: c.fields.output_format || 'docx' };
        runs.unshift(r); enqueue(r); return r.id;
      });
      saveRuns(); return send(res, 200, { runs: made });
    }

    if (p === '/api/onboard/connections' && M === 'GET') return send(res, 200, await connections({ brand: u.searchParams.get('brand'), url: u.searchParams.get('url'), force: u.searchParams.get('force') === '1' }));
    if (p === '/api/onboard/keys' && M === 'POST') return send(res, 200, await saveKeys(await readJson(req)));

    if (p === '/api/onboard/runs' && M === 'GET') {
      const cid = u.searchParams.get('client');
      return send(res, 200, runs.filter(r => !cid || r.clientId === cid).slice(0, 40).map(view));
    }
    if ((m = p.match(/^\/api\/onboard\/runs\/(\w+)(?:\/(stop|resume|output|file|agent))?(?:\/([a-z_]+))?$/))) {
      const r = runById(m[1]); if (!r) return send(res, 404, { error: 'Run not found' });
      const tool = T.byKey(r.tool), act = m[2];
      if (!act && M === 'GET') return send(res, 200, view(r));
      if (act === 'stop' && M === 'POST') { if (['queued', 'running'].includes(r.status)) { stopFlags.add(r.id); r.message = 'Stopping after the current call'; } return send(res, 200, { ok: true }); }
      if (act === 'resume' && M === 'POST') {
        if (['queued', 'running'].includes(r.status)) return send(res, 409, { error: 'Already running' });
        if (r.status === 'done') return send(res, 409, { error: 'Already finished' });
        for (const s of r.steps) if (s.status === 'failed') { s.status = 'pending'; s.message = ''; }
        r.status = 'queued'; r.message = 'Queued to resume'; enqueue(r); saveRuns(); return send(res, 200, { ok: true });
      }
      if (act === 'output' && M === 'GET') return send(res, 200, await A.preview(tool, r));
      if (act === 'agent' && M === 'GET') return send(res, 200, await A.agentOutput(tool, r, m[3] || ''));
      if (act === 'file' && M === 'GET') {
        const fmt = (u.searchParams.get('format') || (r.output && r.output.format) || 'docx').toLowerCase();
        if (!['docx', 'pptx', 'xlsx', 'pdf'].includes(fmt)) throw new Error('Unknown format');
        r.files = r.files || {}; if (r.output && !r.files[r.output.format]) r.files[r.output.format] = r.output;
        if (!r.files[fmt]) { r.files[fmt] = await A.exportAs(tool, r, fmt); saveRuns(); }
        const f = r.files[fmt];
        const up = await fetch(`http://127.0.0.1:${tool.port}${f.path}`, { signal: AbortSignal.timeout(120000) });
        if (!up.ok) { delete r.files[fmt]; throw new Error('The app no longer has that file. Try again to rebuild it.'); }
        res.writeHead(200, { 'Content-Type': up.headers.get('content-type') || 'application/octet-stream', 'Content-Disposition': up.headers.get('content-disposition') || `attachment; filename="${f.filename || 'output.' + fmt}"` });
        return res.end(Buffer.from(await up.arrayBuffer()));
      }
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
}

module.exports = { handle, setEnsureUp: fn => { ensureUp = fn; }, _test: { readiness, view, enqueue, runs, clients, makeCtx } };
