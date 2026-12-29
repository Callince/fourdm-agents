// Aesthetic+ — AI agents that redesign a website's look and feel from an
// award-winning reference corpus. Zero-dependency Node server.
//   http://localhost:4970
'use strict';
process.removeAllListeners('warning');
process.on('warning', w => { if (!/SQLite is an experimental/.test(w.message)) console.warn(w); });

const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { getSetting, setSetting, brands, runs, results, options: optionsDb, picks: picksDb, builds: buildsDb, deepdives, refs: refsDb, recoverInterrupted, DATA_DIR } = require('./db');
const config = require('./lib/config');
const catalogue = require('./lib/catalogue');
const models = require('./lib/models');
const jobs = require('./lib/jobs');
const pipeline = require('./lib/pipeline');
const report = require('./lib/report');
const probe = require('./lib/probe');
const keys = require('./lib/keys');
const guard = require('./lib/guard');
const ops = require('./lib/ops');
const figma = require('./lib/figma');
const figmalink = require('./lib/figmalink');
const tokens = require('./lib/tokens');
const preview = require('./lib/preview');
const compose = require('./lib/compose');
const builder = require('./lib/builder');
const sitegen = require('./lib/sitegen');
const makeprompt = require('./lib/makeprompt');
const additions = require('./lib/additions');
const llm = require('./lib/llm');
const shots = require('./lib/shots');
const online = require('./lib/online');
const { AGENTS, ARCHITECT, ENGINEER, RENDER, ASPECT_KEYS, KEYS, byKey } = require('./lib/agents');

// `Number(x) || 4970` swallows PORT=0, which is how the test suite asks the OS
// for a free port — and how anyone running two copies would avoid a clash.
const PORT = (process.env.PORT != null && process.env.PORT !== '') ? Number(process.env.PORT) : 4970;
const PUBLIC = path.join(__dirname, 'public');
const UPLOADS = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
figmalink.init({ settings: { getSetting, setSetting }, dir: DATA_DIR, log: (run, text, kind) => jobs.log(run, text, kind) });

/* Runs go one at a time. Every measurement in this app is made in a real
   Chrome, and two runs sharing the machine would each measure the other's load
   as the site's behaviour. A second run queues and starts on its own. */
/* Starting a study is the one request that must not happen twice.
   The interface retries a lost request — that is the whole point of the
   reconnection work — but a POST whose RESPONSE was lost has already created
   the study, and retrying it would start a second one and bill for it. So the
   client sends a key with each form submission and the server answers a repeat
   with the study it already made. */
const idempotency = new Map();          // key -> { id, brandId, at }
const IDEMPOTENCY_MS = 10 * 60000;
function rememberSubmission(key, value) {
  if (!key) return value;
  idempotency.set(key, { ...value, at: Date.now() });
  for (const [k, v] of idempotency) if (Date.now() - v.at > IDEMPOTENCY_MS) idempotency.delete(k);
  return value;
}
const priorSubmission = key => {
  if (!key) return null;
  const hit = idempotency.get(key);
  return (hit && Date.now() - hit.at < IDEMPOTENCY_MS) ? hit : null;
};

let lane = Promise.resolve();
const queued = new Set();
function inLane(id, fn) {
  const prev = lane;
  queued.add(id);
  const run = prev.catch(() => {}).then(() => { queued.delete(id); return fn(); });
  lane = run.catch(() => {});
  return { waiting: queued.size > 1 || jobs.running().length > 0, run };
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req, limit = 30e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { const s = Buffer.concat(chunks).toString('utf8'); try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
function normUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { const x = new URL(u); if (!/\./.test(x.hostname)) return ''; return x.toString(); } catch { return ''; }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) return fail(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

let probeStatus = { ok: null };
/* Render (or reuse) the option previews that go into a report, and hand them
   back keyed the way the report looks them up. Never throws — a report without
   pictures beats no report. */
async function previewShots(runId) {
  const out = {};
  try {
    const list = optionsDb.forRun(runId);
    if (!list.length) return out;
    const files = await shots.render(runId, list, runs.dir(runId), { onLog: (t, k) => console.log(k === 'warn' ? 'warn:' : '', t) });
    for (const o of list) {
      const f = files[o.id];
      if (!f) continue;
      out[`${o.agent}:${o.ref}`] = { dataUri: shots.dataUri(f), buffer: fs.readFileSync(f), width: 1200, height: 940 };
    }
  } catch (e) { console.error('option previews:', e.message); }
  return out;
}

/* The detected stack for a study, read once from its stored measurements.
   Small, cached, and tolerant: a study with no measurements simply has none. */
const stackCache = new Map();
function measuredStack(runId) {
  if (stackCache.has(runId)) return stackCache.get(runId);
  let out = [];
  try {
    const site = pipeline.loadSite(runId);
    const page = ((site.brand || {}).pages || []).find(p2 => p2.collect && !p2.collect.error);
    out = (((page || {}).collect || {}).stack || {}).detected || [];
  } catch { out = []; }
  stackCache.set(runId, out);
  if (stackCache.size > 40) stackCache.delete(stackCache.keys().next().value);
  return out;
}

function state() {
  return {
    app: 'Aesthetic+', port: PORT,
    keys: Object.fromEntries(keys.FIELDS.map(k => [k, {
      set: !!config.get(k), source: config.source(k),
      bad: config.get(k) ? keys.formatError(k, config.get(k)) : null
    }])),
    // Never a scan: reading the sibling apps' databases happens only on the
    // Import button (see lib/config.js for why it is done on a copy).
    siblings: (config.siblingSummary() || {}).found || null,
    catalogue: catalogue.status(),
    network: online.status(),
    harness: probeStatus,
    tunables: Object.fromEntries(Object.keys(config.TUNABLES).map(k => [k, config.num(k)])),
    allowPrivate: guard.allowed(),
    retentionDays: Number(getSetting('retention_days') || 0),
    diskFreeGb: (() => { const g = ops.diskFreeGb(DATA_DIR); return g == null ? null : Math.round(g * 10) / 10; })(),
    auth: !!ops.TOKEN,
    agents: [...AGENTS, ARCHITECT, ENGINEER, ...RENDER].map(a => ({ key: a.key, n: a.n, name: a.name, short: a.short, profile: a.profile,
      aspect: !!a.aspect, stage: a.stage || 'design', objective: a.objective,
      model: models.nameOf(models.modelFor(a.key)), provider: models.providerFor(a.key) })),
    aspects: ASPECT_KEYS,
    running: jobs.running()
  };
}

/* ---------------------------------------------------------------- Figma link
   Plugin-facing. Every response carries CORS for the plugin's null origin, and
   every request but the preflight must carry the pairing key. */
const LINK_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-AP-Link',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600', 'Cache-Control': 'no-store' };
const linkSend = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...LINK_CORS }); res.end(JSON.stringify(body)); };

function linkStudies() {
  const out = [];
  for (const r of runs.recent(40)) {
    const b = buildsDb.latest(r.id, 'figma') || buildsDb.latest(r.id, 'site');
    if (!b || b.status !== 'done') continue;
    out.push({ run: r.id, brand: r.brand, category: r.category || '', built: b.finished_at || b.created_at || null, kind: b.kind });
  }
  return out.slice(0, 20);
}

async function figmaLinkRoute(req, res, u, p, m) {
  if (m === 'OPTIONS') { res.writeHead(204, LINK_CORS); return res.end(); }
  const given = req.headers['x-ap-link'] || u.searchParams.get('k');
  if (!figmalink.checkKey(given)) {
    return linkSend(res, 401, { error: 'This plugin is not paired with this Aesthetic+. Download the plugin again from the app (Design Visualiser → Figma), or paste the connection code shown there.' });
  }
  let mt;
  try {
    if (p === '/api/figma/link/hello' && m === 'POST') {
      const b = await readBody(req, 20000);
      const push = figmalink.hello({ file: b.file, version: b.version, user: b.user });
      return linkSend(res, 200, { ok: true, app: 'Aesthetic+', push: push && { id: push.id, run: push.run, brand: push.brand, pages: push.pages, replace: push.replace },
        studies: b.wantStudies ? linkStudies() : undefined });
    }
    // A build started from inside the plugin: queued like any other push.
    if (p === '/api/figma/link/push' && m === 'POST') {
      const b = await readBody(req, 20000);
      const r = runs.get(+b.run);
      if (!r) return linkSend(res, 404, { error: 'No such study' });
      const push = figmalink.create({ run: r.id, brand: (brands.get(r.brand_id) || {}).brand, pages: b.pages || null, replace: b.replace !== false });
      return linkSend(res, 200, { ok: true, push: { id: push.id, run: push.run, brand: push.brand, pages: push.pages, replace: push.replace } });
    }
    if ((mt = p.match(/^\/api\/figma\/link\/push\/(\d+)\/payload$/)) && m === 'GET') {
      const push = figmalink.get(+mt[1]);
      if (!push) return linkSend(res, 404, { error: 'No such push' });
      if (push.status === 'cancelled') return linkSend(res, 409, { error: 'This push was cancelled in Aesthetic+.' });
      let payload;
      try {
        const doc = builder.documentFor(push.run, { only: push.pages });
        if (!doc.pages.length) throw new Error('No pages are ticked for this study — tick them in the Design Visualiser first.');
        payload = require('./lib/figmadoc').build(doc);
      } catch (e) {
        figmalink.done(push.id, { ok: false, error: e.message });
        return linkSend(res, 409, { error: e.message });
      }
      figmalink.claim(push.id);
      // Only the pictures that are actually on disk are offered.
      const dir = builder.designDir(push.run);
      payload.assets = (payload.assets || []).filter(a => /^img\/[\w.-]+\.(jpe?g|png|webp|gif)$/i.test(a) && fs.existsSync(path.join(dir, a)));
      payload.push = { id: push.id, replace: push.replace };
      return linkSend(res, 200, payload);
    }
    if ((mt = p.match(/^\/api\/figma\/link\/asset\/(\d+)\/(img\/[\w.-]+\.(?:jpe?g|png|webp|gif))$/i)) && m === 'GET') {
      if (!runs.get(+mt[1])) return linkSend(res, 404, { error: 'No such study' });
      const f = path.join(builder.designDir(+mt[1]), mt[2]);
      if (!fs.existsSync(f)) return linkSend(res, 404, { error: 'No such picture' });
      const ext = path.extname(f).slice(1).toLowerCase();
      res.writeHead(200, { 'Content-Type': ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg', ...LINK_CORS });
      return res.end(fs.readFileSync(f));
    }
    if ((mt = p.match(/^\/api\/figma\/link\/push\/(\d+)\/progress$/)) && m === 'POST') {
      const b = await readBody(req, 50000);
      const lines = Array.isArray(b.lines) ? b.lines : [b];
      let push = null;
      for (const l of lines.slice(0, 50)) push = figmalink.progress(+mt[1], l);
      if (!push) return linkSend(res, 404, { error: 'No such push' });
      return linkSend(res, 200, { ok: true, cancelled: push.status === 'cancelled' });
    }
    if ((mt = p.match(/^\/api\/figma\/link\/push\/(\d+)\/done$/)) && m === 'POST') {
      const b = await readBody(req, 200000);
      const push = figmalink.done(+mt[1], b);
      if (!push) return linkSend(res, 404, { error: 'No such push' });
      return linkSend(res, 200, { ok: true });
    }
  } catch (e) { return linkSend(res, 400, { error: e.message }); }
  return linkSend(res, 404, { error: 'Not found' });
}

async function route(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname, m = req.method;
  let mt;

  ops.securityHeaders(res);
  /* The Figma plugin's routes. They sit before the access-token gate because
     the plugin cannot hold the app's login cookie; it proves itself with the
     pairing key instead (lib/figmalink.js explains why that key exists). */
  if (p.startsWith('/api/figma/link/')) return figmaLinkRoute(req, res, u, p, m);
  /* The plugin's "Build from link" fetches figma.json. It cannot hold the
     login cookie either, so the pairing key admits it — to this one route. */
  const figmaPayload = /^\/api\/runs\/\d+\/figma\.json$/.test(p)
    && (m === 'OPTIONS' || figmalink.checkKey(req.headers['x-ap-link'] || u.searchParams.get('k')));
  if (!figmaPayload && !ops.authorised(req, p)) return fail(res, 401, 'Sign in required — this Aesthetic+ is protected by an access token');
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req, 10000);
    const c = ops.loginCookie(b.token);
    if (!c) return fail(res, 401, 'Wrong access token');
    res.setHeader('Set-Cookie', c);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/health') return send(res, 200, { ok: true, app: 'Aesthetic+', port: PORT, running: jobs.running().length, network: online.status() });
  // What the browser polls while it thinks the connection has gone. Cheap, and
  // it answers the only question that matters: is it us or is it the server?
  if (p === '/api/network/simulate' && m === 'POST') {
    const b = await readBody(req, 2000);
    try { return send(res, 200, { ...online.simulate(b.seconds), network: online.status() }); }
    catch (e) { return fail(res, e.status || 400, e.message); }
  }
  if (p === '/api/network') {
    const fresh = u.searchParams.get('check') === '1';
    if (fresh) await online.check({ force: true });
    return send(res, 200, online.status());
  }
  if (p === '/api/ready') {
    const disk = ops.diskFreeGb(DATA_DIR);
    const checks = { database: (() => { try { getSetting('x'); return true; } catch { return false; } })(),
      harness: !!(probeStatus && probeStatus.ok), scrapy: !!(probeStatus && probeStatus.scrapy),
      disk: disk == null || disk >= Number(process.env.AP_MIN_FREE_GB || 1), memoryMb: Math.round(os.freemem() / 1e6) };
    const ok = checks.database && checks.harness && checks.disk;
    // The design engine is reported, not required: a build without it still
    // works, just without the engine's measurements. It is only started for
    // this check when asked (?engine=1), so the watchdog's ping stays cheap.
    const eng = require('./lib/engine');
    const engineState = u.searchParams.get('engine') === '1' ? await eng.health() : eng.status();
    return send(res, ok ? 200 : 503, { ok, checks, engine: engineState, diskFreeGb: disk == null ? null : Math.round(disk * 10) / 10 });
  }
  if (p === '/api/state' && m === 'GET') return send(res, 200, state());

  // ---- settings ----------------------------------------------------------
  if (p === '/api/settings' && m === 'POST') {
    const b = await readBody(req);
    const incoming = {};
    for (const k of keys.FIELDS) if (typeof b[k] === 'string' && b[k].trim() !== '' && !/^•+$/.test(b[k])) incoming[k] = keys.clean(k, b[k]);
    const v = await keys.validate(incoming);
    if (Object.keys(v.errors).length) return send(res, 400, { error: Object.entries(v.errors).map(([k, e]) => `${keys.SPEC[k].label}: ${e}`).join('\n'), fields: v.errors, saved: false });
    for (const [k, val] of Object.entries(incoming)) setSetting(k, val);
    for (const k of keys.FIELDS) if (b[k] === null) setSetting(k, '');
    for (const k of Object.keys(config.TUNABLES)) if (b[k] != null && Number(b[k]) > 0) setSetting(k, String(Math.round(Number(b[k]))));
    if (typeof b.allow_private === 'boolean') { setSetting('allow_private', b.allow_private ? '1' : ''); guard.setAllowPrivate(b.allow_private || process.env.AP_ALLOW_PRIVATE === '1'); }
    if (b.retention_days != null && Number(b.retention_days) >= 0) setSetting('retention_days', String(Math.round(Number(b.retention_days))));
    if (incoming.anthropic_key) await catalogue.refreshAnthropic({ force: true });
    return send(res, 200, { ...state(), saved: Object.keys(incoming), warnings: v.warnings });
  }
  if (p === '/api/settings/verify' && m === 'GET') return send(res, 200, await keys.statusAll());
  if (p === '/api/settings/import-siblings' && m === 'POST') {
    const r = config.importSiblingKeys();
    if (r.imported.find(i => i.key === 'anthropic_key')) await catalogue.refreshAnthropic({ force: true });
    return send(res, 200, { ...r, state: state() });
  }

  // ---- models ------------------------------------------------------------
  if (p === '/api/models' && m === 'GET') return send(res, 200, { catalogue: catalogue.status(), agents: models.panel() });
  if (p === '/api/models' && m === 'POST') {
    const b = await readBody(req);
    try { return send(res, 200, { set: models.setModel(b.agent, b.model, b.provider), agents: models.panel() }); }
    catch (e) { return fail(res, 400, e.message); }
  }
  if (p === '/api/models/refresh' && m === 'POST') {
    const r = await catalogue.refresh({ force: true });
    const a = await catalogue.refreshAnthropic({ force: true });
    return send(res, 200, { refresh: r, anthropic: a, agents: models.panel() });
  }

  // ---- brands ------------------------------------------------------------
  if (p === '/api/brands' && m === 'GET') return send(res, 200, brands.list());
  if ((mt = p.match(/^\/api\/brands\/(\d+)$/)) && m === 'DELETE') { brands.remove(+mt[1]); return send(res, 200, { ok: true }); }
  if ((mt = p.match(/^\/api\/brands\/(\d+)\/runs$/)) && m === 'GET') return send(res, 200, runs.list(+mt[1]));

  // ---- guideline upload --------------------------------------------------
  if (p === '/api/upload' && m === 'POST') {
    const b = await readBody(req, 30e6);
    const name = String(b.filename || 'guideline').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
    if (!/\.(pdf|docx?|txt|md|rtf|png|jpe?g|webp)$/i.test(name)) return fail(res, 400, 'Upload a PDF, Word file, text file or an image of the guideline');
    let buf;
    try { buf = Buffer.from(String(b.data || '').replace(/^data:[^,]+,/, ''), 'base64'); } catch { return fail(res, 400, 'Could not decode the file'); }
    if (!buf.length) return fail(res, 400, 'The file is empty');
    if (buf.length > 25e6) return fail(res, 400, 'The file is larger than 25 MB');
    const file = path.join(UPLOADS, `${Date.now()}-${name}`);
    fs.writeFileSync(file, buf);
    const parsed = await pipeline.readGuideline(file, UPLOADS);
    return send(res, 200, { file, name, bytes: buf.length,
      parsed: { chars: parsed.chars || 0, fonts: parsed.fonts || [], colours: (parsed.colours || []).slice(0, 12),
        rules: (parsed.rules || []).slice(0, 8), needsVision: !!parsed.needsVision, error: parsed.error || '' } });
  }

  // ---- runs --------------------------------------------------------------
  if (p === '/api/runs' && m === 'GET') return send(res, 200, runs.recent(30));
  if (p === '/api/runs' && m === 'POST') {
    const b = await readBody(req);
    const already = priorSubmission(String(b.idempotencyKey || '').slice(0, 80));
    if (already) return send(res, 200, { id: already.id, brandId: already.brandId, queued: false, deduplicated: true });
    const c = b.brand || {};
    const brand = String(c.brand || '').trim(), url = normUrl(c.url);
    if (!brand) return fail(res, 400, 'Brand name is required');
    // The URL is optional: a brand with no website yet is studied from what it
    // supplied. But something typed that is not an address is a mistake, not a
    // request to skip the site.
    if (String(c.url || '').trim() && !url) return fail(res, 400, 'That is not a valid brand URL — correct it, or leave it blank for a brand with no website');
    const competitors = [...new Set((c.competitors || []).map(normUrl).filter(Boolean))].filter(x => !url || new URL(x).hostname !== new URL(url).hostname).slice(0, 6);
    for (const t of [url, ...competitors].filter(Boolean)) { try { await guard.assertPublic(t); } catch (e) { return fail(res, 400, e.message); } }
    try { ops.assertDisk(DATA_DIR); } catch (e) { return fail(res, e.status || 507, e.message); }
    if (jobs.running().length >= Number(process.env.AP_MAX_QUEUE || 10)) return fail(res, 429, 'Too many runs are already queued — try again when some have finished');
    const scope = [...new Set((b.scope || []).filter(k => KEYS.includes(k)))].filter(k => ASPECT_KEYS.includes(k));
    if (!scope.length) return fail(res, 400, 'Tick at least one of the six aspects');
    // Check the providers this study will actually use — both, when the agent
    // roster is split across them — so a bad key fails in the form rather than
    // fifteen minutes into a run.
    const panel = models.panel();
    const used = [...new Set(panel.filter(x => scope.includes(x.key) || ['brand', 'reference', 'artdirection', 'critic', 'implement'].includes(x.key)).map(x => x.provider))];
    const ready = await keys.providerReady(used.length > 1 ? 'both' : (used[0] || 'openrouter'));
    if (!ready.ok) return fail(res, 400, ready.message);

    // Matching on an empty URL would fold every brand without a site into one.
    let brandId = c.id && brands.get(+c.id) ? +c.id : url ? (brands.findByUrl(url) || {}).id : undefined;
    const rec = { brand, category: String(c.category || '').trim(), url, competitors,
      font_family: String(c.font_family || '').trim(), guideline: c.guideline || {} };
    if (brandId) brands.update(brandId, rec); else brandId = brands.create(rec);

    const o = b.options || {};
    const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
    const runOptions = {
      brand_pages: clamp(o.brand_pages, 1, 30, config.num('brand_pages')),
      mobile_pages: clamp(o.mobile_pages, 0, 10, 2),
      competitor_pages: clamp(o.competitor_pages, 1, 10, config.num('competitor_pages')),
      ref_target: clamp(o.ref_target, 10, 120, config.num('ref_target')),
      ref_measure: clamp(o.ref_measure, 0, 60, config.num('ref_measure')),
      ref_pages: clamp(o.ref_pages, 1, 5, config.num('ref_pages')),
      options_per_aspect: clamp(o.options_per_aspect, 3, 8, config.num('options_per_aspect')),
      refresh_corpus: !!o.refresh_corpus,
      guideline_file: (o.guideline_file && fs.existsSync(o.guideline_file)) ? o.guideline_file : '',
      inventory_pages: clamp(o.inventory_pages, 10, 2000, 300),
      brand_research: o.brand_research !== false,
      ref_deadline: clamp(o.ref_deadline, 120, 1800, 540),
      brand_deadline: clamp(o.brand_deadline, 180, 2400, 900)
    };
    const id = runs.create(brandId, ['brand', 'reference', ...scope, 'artdirection', 'critic'], runOptions);
    const ahead = jobs.running().filter(x => typeof x === 'number');
    jobs.start(id, runs.dir(id), () => {
      if (ahead.length) jobs.log(id, `Queued behind run #${ahead.join(', #')} — runs go one at a time so their browser measurements do not distort each other.`);
      return inLane(id, () => pipeline.run(id)).run;
    });
    return send(res, 200, rememberSubmission(String(b.idempotencyKey || '').slice(0, 80),
      { id, brandId, queued: ahead.length > 0 }));
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)$/)) && m === 'GET') {
    const r = runs.get(+mt[1]); if (!r) return fail(res, 404, 'No such run');
    const full = u.searchParams.get('facts') === '1';
    const rows = results.forRun(r.id).map(x => {
      if (full || !x.data) return x;
      const { facts, refFacts, tables, ...rest } = x.data;
      return { ...x, data: { ...rest, factCount: (facts || []).length, refFactCount: (refFacts || []).length } };
    });
    return send(res, 200, { run: r, brand: brands.get(r.brand_id), results: rows,
      options: optionsDb.forRun(r.id), deepdives: deepdives.forRun(r.id), running: jobs.isRunning(r.id),
      // What the harness measured the site to be built with. The Code tab
      // writes for THIS, and the per-agent `tables` it used to live in are
      // stripped from this response for size.
      stack: measuredStack(r.id) });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)$/)) && m === 'DELETE') {
    const id = +mt[1]; jobs.stop(id); runs.remove(id);
    try { fs.rmSync(path.join(DATA_DIR, 'runs', String(id)), { recursive: true, force: true }); } catch { /* gone */ }
    return send(res, 200, { ok: true });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/events$/))) return jobs.subscribe(+mt[1], res);
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/log$/))) {
    try { return send(res, 200, fs.readFileSync(path.join(runs.dir(+mt[1]), 'run.log'), 'utf8'), 'text/plain; charset=utf-8'); }
    catch { return send(res, 200, '', 'text/plain; charset=utf-8'); }
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/stop$/)) && m === 'POST') {
    const id = +mt[1], r = runs.get(id);
    const stopped = jobs.stop(id);
    if (stopped && r && r.status === 'queued') runs.set(id, { status: 'stopped', error: 'Stopped before it started' });
    return send(res, 200, { stopped });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/agents\/(\w+)\/facts$/))) {
    const r = results.get(+mt[1], mt[2]);
    return send(res, 200, { facts: (r && r.data && r.data.facts) || [], refFacts: (r && r.data && r.data.refFacts) || [], tables: (r && r.data && r.data.tables) || {} });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/restart$/)) && m === 'POST') {
    const id = +mt[1], r = runs.get(id);
    if (!r) return fail(res, 404, 'No such study');
    // Restarting a running study stops it first — otherwise two passes would
    // write to the same rows at once.
    if (jobs.isRunning(id)) {
      jobs.stop(id);
      await new Promise(done => setTimeout(done, 1500));
    }
    const brand = brands.get(r.brand_id);
    for (const target of [brand.url, ...(brand.competitors || [])]) {
      try { await guard.assertPublic(target); } catch (e) { return fail(res, 400, e.message); }
    }
    try { ops.assertDisk(DATA_DIR); } catch (e) { return fail(res, e.status || 507, e.message); }
    const ready = await keys.providerReady(models.providerFor((r.scope || []).find(k => ASPECT_KEYS.includes(k)) || 'type'));
    if (!ready.ok) return fail(res, 400, ready.message);
    stackCache.delete(id);
    jobs.start(id, runs.dir(id), () => inLane(id, () => pipeline.restart(id)).run);
    return send(res, 200, { ok: true, restarted: id });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/resume$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    if (jobs.isRunning(id)) return fail(res, 409, 'This study is already running');
    if (!fs.existsSync(path.join(runs.dir(id), 'site.json'))) return fail(res, 409, 'This study has no stored measurements to resume from');
    jobs.start(id, runs.dir(id), () => inLane(id, () => pipeline.resume(id)).run);
    return send(res, 200, { ok: true });
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/rerun$/)) && m === 'POST') {
    const id = +mt[1], b = await readBody(req);
    if (!byKey(b.agent)) return fail(res, 400, 'Unknown agent');
    if (!fs.existsSync(path.join(runs.dir(id), 'site.json'))) return fail(res, 409, 'This run has no stored measurements — start a new run');
    if (jobs.isRunning(id)) return fail(res, 409, 'This run is still going — re-run the agent once it has finished');
    const ready = await keys.providerReady(models.providerFor(b.agent));
    if (!ready.ok) return fail(res, 400, ready.message);
    jobs.start(id, runs.dir(id), () => inLane(id, () => pipeline.rerunAgent(id, b.agent)).run);
    return send(res, 200, { ok: true });
  }

  // ---- options and the deep dive ----------------------------------------
  if ((mt = p.match(/^\/api\/options\/(\d+)$/)) && m === 'GET') {
    const o = optionsDb.get(+mt[1]); if (!o) return fail(res, 404, 'No such option');
    return send(res, 200, { option: o, tokens: tokens.fromOption(o.data, o.agent), dives: deepdives.forOption(o.id) });
  }
  /* Kept for older clients, but with the same rule as /select: choosing is
     exclusive within an aspect, so this can never leave two chosen. */
  if ((mt = p.match(/^\/api\/options\/(\d+)\/choose$/)) && m === 'POST') {
    const o = optionsDb.get(+mt[1]); if (!o) return fail(res, 404, 'No such option');
    const b = await readBody(req);
    if (b.chosen === false) { if (o.chosen) optionsDb.clearAspect(o.run_id, o.agent); }
    else optionsDb.chooseOnly(o.id);
    return send(res, 200, { ok: true });
  }
  if ((mt = p.match(/^\/api\/options\/(\d+)\/preview\.html$/)) && m === 'GET') {
    const o = optionsDb.get(+mt[1]); if (!o) return fail(res, 404, 'No such option');
    let site; try { site = pipeline.loadSite(o.run_id); } catch { return fail(res, 409, 'That study has no stored measurements'); }
    const viewport = u.searchParams.get('viewport') === 'phone' ? 'phone' : 'desktop';
    const scheme = u.searchParams.get('scheme') === 'dark' ? 'dark' : 'auto';
    const html = preview.compose(o.data, o.agent, site, { viewport, scheme });
    // The markup and CSS inside came from a model. It is framed sandboxed by
    // the UI, carries its own restrictive CSP, and is served from a path that
    // cannot reach the API.
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; img-src data: https:; font-src https://fonts.gstatic.com data:; form-action 'none'; base-uri 'none'" });
    return res.end(html);
  }
  if ((mt = p.match(/^\/api\/options\/(\d+)\/tokens$/)) && m === 'GET') {
    const o = optionsDb.get(+mt[1]); if (!o) return fail(res, 404, 'No such option');
    const tk = tokens.fromOption(o.data, o.agent);
    const fmt = u.searchParams.get('format') || 'css';
    if (fmt === 'dtcg') return send(res, 200, tokens.dtcg(tk, `${o.agent} ${o.ref}`));
    if (fmt === 'figma') return send(res, 200, tokens.figmaVariables(tk, `${o.agent} ${o.ref}`));
    return send(res, 200, tokens.css(tk), 'text/css; charset=utf-8');
  }
  if ((mt = p.match(/^\/api\/options\/(\d+)\/deepdive$/)) && m === 'POST') {
    const optionId = +mt[1], b = await readBody(req);
    const o = optionsDb.get(optionId); if (!o) return fail(res, 404, 'No such option');
    if (!fs.existsSync(path.join(runs.dir(o.run_id), 'site.json'))) return fail(res, 409, 'That run has no stored measurements');
    const ready = await keys.providerReady(models.providerFor('implement'));
    if (!ready.ok) return fail(res, 400, ready.message);
    const key = `dive-${optionId}`;
    if (jobs.isRunning(key)) return fail(res, 409, 'A deep dive on this option is already running');
    jobs.start(key, runs.dir(o.run_id), () => pipeline.deepDive(o.run_id, optionId, { request: String(b.request || '').slice(0, 2000) }));
    return send(res, 200, { ok: true, job: key });
  }
  if ((mt = p.match(/^\/api\/deepdives\/(\d+)$/)) && m === 'GET') {
    const d = deepdives.get(+mt[1]); return d ? send(res, 200, d) : fail(res, 404, 'No such deep dive');
  }
  if ((mt = p.match(/^\/api\/options\/(\d+)\/dive-events$/))) return jobs.subscribe(`dive-${mt[1]}`, res);

  // ---- choosing, the architecture and the Design Visualiser --------------
  /* Choosing is exclusive within an aspect: a site ships one typography system,
     not three. Pressing the chosen option again clears it. */
  if ((mt = p.match(/^\/api\/options\/(\d+)\/select$/)) && m === 'POST') {
    const id = +mt[1], o = optionsDb.get(id);
    if (!o) return fail(res, 404, 'No such option');
    const b = await readBody(req);
    /* Clearing only clears THIS option's choice — a stale "clear" from a
       retried request must not wipe a different option chosen since. */
    if (b.chosen === false || (b.toggle && o.chosen)) { if (o.chosen) optionsDb.clearAspect(o.run_id, o.agent); }
    else optionsDb.chooseOnly(id);
    const now = optionsDb.get(id);
    return send(res, 200, { ok: true, chosen: !!now.chosen, agent: o.agent,
      chosenInRun: optionsDb.chosenFor(o.run_id).map(x => ({ id: x.id, agent: x.agent, ref: x.ref, name: x.name })) });
  }

  if ((mt = p.match(/^\/api\/runs\/(\d+)\/architecture$/)) && m === 'POST') {
    const id = +mt[1], r = runs.get(id);
    if (!r) return fail(res, 404, 'No such study');
    if (!fs.existsSync(path.join(runs.dir(id), 'site.json'))) return fail(res, 409, 'This study has no stored measurements — the architect reads the crawled site, so run or resume the study first');
    if (jobs.isRunning(id)) return fail(res, 409, 'This study is still running — wait for it to finish');
    const ready = await keys.providerReady(models.providerFor('architect'));
    if (!ready.ok) return fail(res, 400, ready.message);
    jobs.start(id, runs.dir(id), () => pipeline.architecture(id));
    return send(res, 200, { ok: true, model: models.nameOf(models.modelFor('architect')), provider: models.providerFor('architect') });
  }

  if ((mt = p.match(/^\/api\/runs\/(\d+)\/picks$/)) && m === 'GET') {
    return send(res, 200, picksDb.map(+mt[1]));
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/picks$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const b = await readBody(req);
    const list = Array.isArray(b.picks) ? b.picks : [b];
    if (list.length > 600) return fail(res, 400, 'Too many picks in one request');
    picksDb.setMany(id, list.filter(x => x && x.page));
    return send(res, 200, { ok: true, picks: picksDb.map(id) });
  }

  /* The user's own pages and sections, on top of the architect's plan.
     suggest — every section a named page could carry (the architect's model,
     or the page-type library); additions — add a page with its sections, or
     sections to any page; DELETE — remove one of the user's own. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/pages\/suggest$/)) && m === 'POST') {
    const id = +mt[1], r = runs.get(id);
    if (!r) return fail(res, 404, 'No such study');
    const b = await readBody(req, 20000);
    const arch = additions.mergedFor(id, ((results.get(id, 'architect') || {}).data || {}).architecture || null) || { pages: [] };
    const page = b.page ? (arch.pages || []).find(x => x.key === String(b.page)) : null;
    const brand = brands.get(r.brand_id) || {};
    try {
      const out = await additions.suggestSections({
        name: page ? page.name : b.name, purpose: page ? (page.intent || '') : (b.purpose || ''),
        existing: page ? (page.sections || []).map(x => x.name) : [],
        brand: { name: brand.brand, category: brand.category, url: brand.url },
        siteType: arch.site_type || '', pages: (arch.pages || []).map(x => x.name)
      }, { llm, models, keys, onLog: (t, k) => console.log(k === 'warn' ? 'warn:' : '', t) });
      return send(res, 200, out);
    } catch (e) { return fail(res, e.status || 400, e.message); }
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/additions$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    if (jobs.isRunning(id)) return fail(res, 409, 'This study is running something — add pages once it has finished');
    const b = await readBody(req, 100000);
    const arch = additions.mergedFor(id, ((results.get(id, 'architect') || {}).data || {}).architecture || null) || { pages: [] };
    const secs = (Array.isArray(b.sections) ? b.sections : []).slice(0, 30);
    try {
      if (b.page && typeof b.page === 'object') {
        const out = additions.addPage(id, { ...b.page, sections: secs }, (arch.pages || []).map(x => x.key));
        return send(res, 200, { ok: true, page: out.key, sections: out.sections });
      }
      const page = (arch.pages || []).find(x => x.key === String(b.pageKey || ''));
      if (!page) return fail(res, 404, 'No such page in this study');
      if (!secs.length) return fail(res, 400, 'Nothing to add');
      const keys2 = secs.map(sx => additions.addSection(id, page.key, sx, (page.sections || []).map(x => x.key)).key);
      return send(res, 200, { ok: true, page: page.key, sections: keys2 });
    } catch (e) { return fail(res, e.status || 400, e.message); }
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/additions$/)) && m === 'DELETE') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const page = String(u.searchParams.get('page') || ''), section = String(u.searchParams.get('section') || '');
    if (!page) return fail(res, 400, 'Which page?');
    if (!additions.remove(id, page, section)) return fail(res, 404, 'That is not one of your own additions');
    return send(res, 200, { ok: true });
  }

  /* Everything the Design Visualiser screen needs, in one call: what has been
     chosen, what the architect planned, what the user has ticked, the
     deterministic audit of the result, and what has already been built. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/visualiser$/)) && m === 'GET') {
    const id = +mt[1], r = runs.get(id);
    if (!r) return fail(res, 404, 'No such study');
    let doc = null, err = null;
    try { doc = builder.documentFor(id); } catch (e) { err = e.message; }
    const archRow = results.get(id, 'architect');
    const all = optionsDb.forRun(id).map(o => ({ id: o.id, agent: o.agent, ref: o.ref, name: o.name, chosen: !!o.chosen,
      one_liner: (o.data || {}).one_liner || '', mood: (o.data || {}).mood || [],
      why: (o.data || {}).why_it_fits_brand || '', effort: (o.data || {}).effort || '' }));
    return send(res, 200, {
      run: r, brand: brands.get(r.brand_id),
      aspects: ASPECT_KEYS.map(k => {
        const row = results.get(id, k);
        return { key: k, name: (byKey(k) || {}).name || k, status: (row || {}).status || 'pending',
          recommended: ((row || {}).data || {}).recommendation || null,
          options: all.filter(o => o.agent === k) };
      }),
      architect: archRow ? { status: archRow.status, error: archRow.error, model: archRow.model,
        // with the user's own pages and sections merged in
        architecture: additions.mergedFor(id, (archRow.data || {}).architecture || null), headline: (archRow.data || {}).headline || '',
        summary: (archRow.data || {}).summary || '' } : { status: 'none' },
      patterns: additions.PATTERNS,
      architectModel: { model: models.nameOf(models.modelFor('architect')), provider: models.providerFor('architect') },
      picks: picksDb.map(id),
      doc: doc ? { counts: doc.counts, chosen: doc.chosen, fallbacks: doc.fallbacks, ready: doc.ready, scope: doc.scope,
        nav: doc.nav, flows: doc.flows, system: { vars: doc.system.vars, varSource: doc.system.varSource,
          tokens: doc.system.tokens, aspects: doc.system.aspects }, pages: doc.pages } : null,
      docError: err,
      audit: doc ? compose.audit(doc) : [],
      builds: buildsDb.forRun(id).slice(0, 12),
      render: (() => {
        const plan = pipeline.loadRender(id);
        const rows = RENDER.map(a => {
          const r = results.get(id, a.key);
          return { key: a.key, name: a.name, status: (r || {}).status || 'none', error: (r || {}).error || '',
            model: models.nameOf(models.modelFor(a.key)), provider: models.providerFor(a.key),
            ranOn: (r || {}).model || '' };
        });
        let state = { have: !!plan, current: false, why: 'the build has not been art-directed yet' };
        try { if (doc) state = compose.renderState(doc); } catch { /* keep the default */ }
        /* Counted against what is ticked NOW: the plan also holds pages directed
           earlier and since unticked, which made it read "87 of 37". */
        const scope = (doc && doc.scope) || [];
        const total = scope.reduce((n, pg) => n + (pg.sections || []).length, 0);
        const covered = plan ? scope.reduce((n, pg) => n + (pg.sections || []).filter(sk => compose.sectionComplete(plan, pg.key, sk)).length, 0) : 0;
        return { agents: rows, state, plan: plan ? { principle: plan.principle, voice: plan.voice,
          covered, total, dropped: (plan.dropped || []).slice(0, 8),
          meta: plan.meta, pages: Object.fromEntries(Object.entries(plan.pages || {}).map(([k, v]) =>
            [k, { moment: v.moment, whyMoment: v.whyMoment, heroTreatment: v.heroTreatment,
              sections: Object.fromEntries(Object.entries(v.sections || {}).map(([sk, sv]) =>
                [sk, { pattern: sv.pattern, ground: sv.ground, width: sv.width, space: sv.space,
                  emphasis: sv.emphasis, note: sv.note, headline: sv.headline, written: sv.written }]))}]))} : null };
      })(),
      running: jobs.isRunning(id),
      // What is running and how far it has got, so the screen can show it
      // through every refresh instead of keeping it only in the browser.
      job: jobs.snapshot(id)
    });
  }

  /* The render stage. Two models art-direct the actual build — Claude Opus 5.5
     composes the pages, Kimi K3 writes what they say — and their merged plan is
     what the website and the Figma file are then built from. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/art-direct$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    if (!fs.existsSync(path.join(runs.dir(id), 'site.json'))) return fail(res, 409, 'This study has no stored measurements');
    if (jobs.isRunning(id)) return fail(res, 409, 'This study is already running something');
    const used = [...new Set(RENDER.map(a => models.providerFor(a.key)))];
    const ready = await keys.providerReady(used.length > 1 ? 'both' : (used[0] || 'openrouter'));
    if (!ready.ok) return fail(res, 400, ready.message);
    const b = await readBody(req);
    let pages = Array.isArray(b.pages) && b.pages.length ? b.pages.map(String).slice(0, 40) : null;
    /* Unless asked to direct everything again, direct only what needs it:
       when the design is unchanged and only some sections lack direction
       (pages ticked since, a section an agent missed), just those pages. */
    let scope = 'all';
    if (!pages && b.all !== true) {
      try {
        const doc = builder.documentFor(id);
        const plan = pipeline.loadRender(id);
        if (plan && plan.design && plan.design === compose.designFingerprint(doc)) {
          const gaps = doc.pages.filter(pg => pg.sections.some(sx => !compose.sectionComplete(plan, pg.key, sx.key))).map(pg => pg.key);
          if (gaps.length && gaps.length < doc.pages.length) { pages = gaps; scope = 'gaps'; }
          if (!gaps.length) return send(res, 200, { ok: true, nothing: true, note: 'Every ticked section already has its direction. Use “Direct it all again” to redo it.' });
        }
      } catch { /* direct everything */ }
    }
    jobs.start(id, runs.dir(id), () => pipeline.renderPlan(id, { onlyPages: pages }));
    return send(res, 200, { ok: true, scope, pages: pages ? pages.length : null, agents: RENDER.map(a => ({ key: a.key, name: a.name,
      model: models.nameOf(models.modelFor(a.key)), provider: models.providerFor(a.key) })) });
  }

  // ---- building: the website and the Figma file -------------------------
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/build$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const b = await readBody(req);
    const kind = String(b.kind || 'site');
    if (!['site', 'figma', 'engineered'].includes(kind)) return fail(res, 400, 'kind must be site, figma or engineered');
    if (kind === 'engineered') {
      const ready = await keys.providerReady(models.providerFor('engineer'));
      if (!ready.ok) return fail(res, 400, ready.message);
    }
    /* `pages` builds a subset. Nothing is un-ticked by it — the project keeps
       its scope; this is just what gets generated now, so a single page can be
       designed and looked at without paying for the other sixteen. */
    const only = Array.isArray(b.pages) && b.pages.length
      ? [...new Set(b.pages.map(x => String(x).slice(0, 48)))].slice(0, 60) : null;
    /* A build art-directs itself when it needs to. `direct: false` is the
       deliberate opt-out, and the only way to get an undirected build. */
    if (b.direct !== false) {
      const used = [...new Set(RENDER.map(a => models.providerFor(a.key)))];
      const ready = await keys.providerReady(used.length > 1 ? 'both' : (used[0] || 'openrouter'));
      if (!ready.ok) return fail(res, 400, `${ready.message} — or press Build without art direction.`);
    }
    if (jobs.isRunning(id)) return fail(res, 409, 'This study is already running something — wait for it to finish');
    try {
      const job = jobs.start(id, runs.dir(id), () => builder.build(id, kind, {
        tryMcp: b.tryMcp !== false, extra: b.extra || {}, direct: b.direct, pages: only
      }));
      const out = await job.promise;
      return send(res, 200, out);
    } catch (e) { return fail(res, 400, e.message); }
  }
  /* The built site, including its css/, js/ and img/ folders. The path is
     restricted to one optional folder of known name and a known extension —
     a built page may not be used to read anything else off this disk. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/site\/((?:css|js|img)\/)?([\w.\-]+\.(?:html|css|js|txt|json|jpg|jpeg|png|webp|svg))$/)) && m === 'GET') {
    const f = path.join(builder.designDir(+mt[1]), mt[2] || '', mt[3]);
    if (!fs.existsSync(f)) return fail(res, 404, 'That page has not been built yet — press Build the website in the Design Visualiser');
    const TYPES = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
      json: 'application/json', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8',
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' };
    const type = TYPES[(f.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
    /* The built pages are the app's own HTML, not model markup — but they are
       still served with a restrictive policy and from a path that cannot reach
       the API, because they carry copy the brand's site supplied. */
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self'; img-src 'self' data:; font-src https://fonts.gstatic.com data:; form-action 'none'; base-uri 'none'" });
    return res.end(fs.readFileSync(f));
  }
  /* The engineered build, served from its own folder so the generated one
     stays exactly where it was for comparison. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/engineered\/((?:css|js|img)\/)?([\w.\-]+\.(?:html|css|js|txt|json|md|jpg|jpeg|png|webp|svg))$/)) && m === 'GET') {
    const f = path.join(builder.engineeredDir(+mt[1]), mt[2] || '', mt[3]);
    if (!fs.existsSync(f)) return fail(res, 404, 'That page has not been engineered yet — press Engineer the build in the Design Visualiser');
    const TYPES = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json',
      txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8',
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': TYPES[(f.split('.').pop() || '').toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self'; img-src 'self' data:; font-src https://fonts.gstatic.com data:; form-action 'none'; base-uri 'none'" });
    return res.end(fs.readFileSync(f));
  }
  /* Open the built folder in Claude.
   *
   * The same folder the zip contains, unzipped, with a CLAUDE.md briefing in
   * it — then the desktop app is asked to open it. Everything it needs is in
   * the folder, so if the app cannot be launched the command to run is handed
   * back instead of the button quietly doing nothing. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/open-in-claude$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const b = await readBody(req);
    const source = b.source === 'engineered' ? 'engineered' : 'generated';
    const handover = require('./lib/handover');
    try {
      const out = await builder.exportSite(id, { source, log: (t, k) => jobs.log(id, t, k) });
      const doc = builder.documentFor(id);
      const launched = b.launch === false ? { opened: false, why: 'not asked to launch' } : await handover.open(out.folder);
      return send(res, 200, {
        ...out,
        folder: out.folder,
        opened: launched.opened,
        why: launched.why || null,
        command: handover.cliFor(out.folder),
        prompt: handover.openingPrompt(doc)
      });
    } catch (e) { return fail(res, 409, e.message); }
  }

  /* Hand the folder over: a copy beside the application rather than inside the
     study data, laid out the way a developer expects to receive a project. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/export$/)) && m === 'POST') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const b = await readBody(req);
    const source = b.source === 'generated' ? 'generated' : 'engineered';
    try {
      const out = await builder.exportSite(id, { source, log: (t, k) => jobs.log(id, t, k) });
      return send(res, 200, out);
    } catch (e) { return fail(res, 409, e.message); }
  }

  if ((mt = p.match(/^\/api\/runs\/(\d+)\/engineered\.zip$/)) && m === 'GET') {
    try {
      const buf = builder.folderZip(builder.engineeredDir(+mt[1]));
      const brand = (brands.get((runs.get(+mt[1]) || {}).brand_id) || {}).brand || 'design';
      res.writeHead(200, { 'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${brand.replace(/[^\w-]+/g, '-')}-website-engineered.zip"` });
      return res.end(buf);
    } catch (e) { return fail(res, 400, e.message); }
  }

  /* The final specification the website build writes after its repairs: the
     PDF to download, the HTML to read in the browser. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/final-spec\.(pdf|html)$/)) && m === 'GET') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const f = path.join(builder.designDir(id), `FINAL-SPECIFICATION.${mt[2]}`);
    if (!fs.existsSync(f)) return fail(res, 404, 'The final specification is written when the website is built — press Build the website');
    const brand = (brands.get((runs.get(id) || {}).brand_id) || {}).brand || 'design';
    const name = `${brand.replace(/[^\w-]+/g, '-')}-final-specification.${mt[2]}`;
    if (mt[2] === 'pdf') {
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store',
        'Content-Disposition': `${u.searchParams.get('inline') === '1' ? 'inline' : 'attachment'}; filename="${name}"` });
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'",
        ...(u.searchParams.get('download') === '1' ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}) });
    }
    return res.end(fs.readFileSync(f));
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/design\.zip$/)) && m === 'GET') {
    try {
      const buf = await builder.siteZip(+mt[1]);
      const brand = (brands.get((runs.get(+mt[1]) || {}).brand_id) || {}).brand || 'design';
      res.writeHead(200, { 'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${brand.replace(/[^\w-]+/g, '-')}-website-design.zip"` });
      return res.end(buf);
    } catch (e) { return fail(res, 400, e.message); }
  }
  /* The Figma plugin runs in an iframe with a null origin, so this one route —
     and only this one — answers a cross-origin GET. It returns the design
     payload and nothing else. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/figma\.json$/)) && (m === 'GET' || m === 'OPTIONS')) {
    const head = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Accept, Content-Type, X-AP-Link', 'Cache-Control': 'no-store' };
    if (m === 'OPTIONS') { res.writeHead(204, head); return res.end(); }
    // Errors carry CORS too, or the plugin sees "failed to fetch" instead of the reason.
    const failCors = (code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...head }); return res.end(JSON.stringify({ error: msg })); };
    const id = +mt[1];
    if (!runs.get(id)) return failCors(404, 'No such study');
    let payload;
    const onlyPages = (u.searchParams.get('pages') || '').split(',').map(x => x.trim()).filter(Boolean);
    try { payload = require('./lib/figmadoc').build(builder.documentFor(id, { only: onlyPages.length ? onlyPages : null })); }
    catch (e) { return failCors(409, e.message); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...head });
    return res.end(JSON.stringify(payload));
  }
  /* The design brief as a prompt, for Figma Make and anything like it.
     `page` narrows it to one page, which is how these tools do their best work.
     Plain text, because the destination is a textarea. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/make-prompt\.txt$/)) && m === 'GET') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const only = (u.searchParams.get('page') || '').trim();
    try {
      const doc = builder.documentFor(id, { only: only ? [only] : null });
      const text = makeprompt.build(doc, { page: only || null });
      const name = `${doc.brand.name.replace(/[^\w-]+/g, '-')}${only ? '-' + only : ''}-figma-make-prompt.txt`;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        ...(u.searchParams.get('download') === '1' ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}) });
      return res.end(text);
    } catch (e) { return fail(res, 409, e.message); }
  }

  /* The build specification — the pipeline input. The JSON is what the
     renderers execute; the HTML is the same thing for the person who has to
     read it. */
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/build-spec\.(json|html)$/)) && m === 'GET') {
    const id = +mt[1];
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    const only = (u.searchParams.get('pages') || '').split(',').map(x => x.trim()).filter(Boolean);
    let doc;
    try { doc = builder.documentFor(id, { only: only.length ? only : null }); }
    catch (e) { return fail(res, 409, e.message); }
    if (!doc.spec) return fail(res, 409, doc.specError || 'the specification could not be compiled');
    if (mt[2] === 'json') return send(res, 200, doc.spec);
    const html = require('./lib/specdoc').render(doc.spec, doc);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'" });
    return res.end(html);
  }

  if (p === '/api/figma/plugin.zip' && m === 'GET') {
    // Stamped with this install's pairing key and the address the browser used
    // to reach the app, so the plugin connects with nothing to type.
    const host = String(req.headers.host || `localhost:${PORT}`).replace(/[^\w.:\[\]-]/g, '');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="aesthetic-plus-figma-plugin.zip"' });
    return res.end(builder.pluginZip({ origin: `http://${host}` }));
  }
  if (p === '/api/figma/push' && m === 'POST') {
    const b = await readBody(req, 20000);
    const r = runs.get(+b.run);
    if (!r) return fail(res, 404, 'No such study');
    const doc = builder.documentFor(r.id, { only: Array.isArray(b.pages) && b.pages.length ? b.pages : null });
    if (!doc.pages.length) return fail(res, 409, 'No pages are ticked for this study — tick at least one in step 2.');
    const push = figmalink.create({ run: r.id, brand: (brands.get(r.brand_id) || {}).brand,
      pages: Array.isArray(b.pages) && b.pages.length ? b.pages : null, replace: b.replace !== false });
    return send(res, 200, { push, ...figmalink.status(r.id) });
  }
  if ((mt = p.match(/^\/api\/figma\/push\/(\d+)$/)) && m === 'DELETE') {
    const push = figmalink.cancel(+mt[1]);
    if (!push) return fail(res, 404, 'No such push');
    return send(res, 200, { push });
  }
  if (p === '/api/figma/link-status' && m === 'GET') {
    const run = u.searchParams.get('run');
    return send(res, 200, { ...figmalink.status(run ? +run : null), code: figmalink.key() });
  }
  if (p === '/api/figma/link-key/rotate' && m === 'POST') {
    figmalink.rotateKey();
    return send(res, 200, { code: figmalink.key(), note: 'Every plugin paired with the old code is now disconnected. Download the plugin again, or paste the new code into it.' });
  }
  if (p === '/api/figma/build' && m === 'POST') {
    const b = await readBody(req);
    const id = +b.run;
    if (!runs.get(id)) return fail(res, 404, 'No such study');
    try { return send(res, 200, await builder.buildFigma(id, { tryMcp: true, extra: b.extra || {} })); }
    catch (e) { return fail(res, 400, e.message); }
  }

  // ---- reference corpus --------------------------------------------------
  if (p === '/api/refs' && m === 'GET') {
    const cat = pipeline.catKey(u.searchParams.get('category') || '');
    return send(res, 200, { category: cat, count: refsDb.count(cat), measured: refsDb.countMeasured(cat),
      refs: refsDb.forCategory(cat, 200).map(r => ({ ...r, measured: undefined, hasMeasurement: !!r.measured_at })) });
  }
  if (p === '/api/refs' && m === 'DELETE') {
    const cat = pipeline.catKey(u.searchParams.get('category') || '');
    refsDb.purge(cat);
    return send(res, 200, { ok: true, category: cat });
  }

  // ---- figma -------------------------------------------------------------
  if (p === '/api/figma/status' && m === 'GET') return send(res, 200, await figma.status());
  if (p === '/api/figma/file' && m === 'POST') {
    const b = await readBody(req);
    try { return send(res, 200, await figma.readFile(b.link)); } catch (e) { return fail(res, 400, e.message); }
  }
  if (p === '/api/figma/mcp' && m === 'POST') {
    const b = await readBody(req);
    return send(res, 200, await figma.mcpCall(b.tool, b.args || {}));
  }
  if (p === '/api/figma/comment' && m === 'POST') {
    const b = await readBody(req);
    // Posting into someone's Figma file is an outward action: it is only ever
    // done on an explicit request that names the file and carries the text.
    if (!b.link || !b.message) return fail(res, 400, 'A Figma file link and a message are both required');
    try { return send(res, 200, await figma.comment(b.link, b.message)); } catch (e) { return fail(res, 400, e.message); }
  }

  // ---- report and exports ------------------------------------------------
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/report\.html$/))) {
    const r = runs.get(+mt[1]); if (!r) return fail(res, 404, 'No such run');
    const agent = u.searchParams.get('agent') || 'all';
    const pics = u.searchParams.get('previews') === '0' ? {} : await previewShots(r.id);
    return send(res, 200, report.reportHTML({ run: r, brand: brands.get(r.brand_id), rows: results.forRun(r.id),
      dives: deepdives.forRun(r.id).filter(d => d.status === 'done'), agent, shots: pics }), 'text/html; charset=utf-8');
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/export$/))) {
    const r = runs.get(+mt[1]); if (!r) return fail(res, 404, 'No such run');
    const fmt = u.searchParams.get('format'), agent = u.searchParams.get('agent') || 'all';
    if (!['pdf', 'docx', 'xlsx', 'html'].includes(fmt)) return fail(res, 400, 'format must be pdf, docx, xlsx or html');
    const brand = brands.get(r.brand_id), rows = results.forRun(r.id);
    if (agent !== 'all' && !rows.find(x => x.agent === agent && x.status === 'done')) return fail(res, 409, 'That agent has no finished result to export');
    const pics = u.searchParams.get('previews') === '0' ? {} : await previewShots(r.id);
    const out = await report.exportRun(fmt, { run: r, brand, rows, dives: deepdives.forRun(r.id).filter(d => d.status === 'done'), agent, shots: pics });
    const name = `${brand.brand.replace(/[^\w-]+/g, '-')}-aesthetic-${agent === 'all' ? 'study' : agent}-${r.id}.${fmt}`;
    res.writeHead(200, { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="${name}"`,
      ...(out.fallback ? { 'X-Pdf-Fallback': out.fallback.slice(0, 200) } : {}) });
    return res.end(out.buffer);
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/tokens$/))) {
    const r = runs.get(+mt[1]); if (!r) return fail(res, 404, 'No such run');
    /* What the token set is built from, in order of what the user has said:
       the options they ticked; else the one each agent recommended; else the
       first option of each aspect, because the brief has them ordered
       best-first. An empty :root block is not a useful answer. */
    const all = optionsDb.forRun(r.id);
    const chosen = all.filter(o => o.chosen);
    const recommended = all.filter(o => {
      const row = results.get(r.id, o.agent);
      return row && ((row.data || {}).recommendation || {}).option === o.ref;
    });
    const firstPerAspect = Object.values(all.reduce((m, o) => (m[o.agent] ? m : { ...m, [o.agent]: o }), {}));
    const use = chosen.length ? chosen : recommended.length ? recommended : firstPerAspect;
    const basis = chosen.length ? 'chosen' : recommended.length ? 'recommended' : 'first option of each aspect';
    const tk = use.flatMap(o => tokens.fromOption(o.data, o.agent));
    const fmt = u.searchParams.get('format') || 'css';
    if (fmt === 'dtcg') return send(res, 200, tokens.dtcg(tk, brands.get(r.brand_id).brand));
    if (fmt === 'figma') return send(res, 200, tokens.figmaVariables(tk, brands.get(r.brand_id).brand));
    if (!tk.length) return send(res, 200, `/* ${brands.get(r.brand_id).brand} — study #${r.id} has no options with tokens yet. */\n`, 'text/css; charset=utf-8');
    return send(res, 200, `/* ${brands.get(r.brand_id).brand} — ${basis}, study #${r.id}, ${use.length} option(s), ${tk.length} tokens */\n` + tokens.css(tk), 'text/css; charset=utf-8');
  }
  if ((mt = p.match(/^\/api\/runs\/(\d+)\/file\/([\w.\-]+\.(?:jpg|jpeg|png))$/))) return serveStatic(res, path.join(runs.dir(+mt[1]), mt[2]));

  // ---- static ------------------------------------------------------------
  if (m === 'GET' && !p.startsWith('/api/')) {
    const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC)) return fail(res, 403, 'Forbidden');
    return serveStatic(res, file);
  }
  return fail(res, 404, 'Not found');
}

function start() {
  ops.timestampLogs();
  ops.assertSafeBinding();
  recoverInterrupted();
  guard.setAllowPrivate(getSetting('allow_private') === '1' || process.env.AP_ALLOW_PRIVATE === '1');
  process.on('uncaughtException', e => console.error('uncaught exception (kept running):', e && e.stack || e));
  process.on('unhandledRejection', e => console.error('unhandled rejection (kept running):', e && e.stack || e));

  const server = http.createServer((req, res) => {
    route(req, res).catch(e => {
      console.error(req.method, req.url, e && e.stack || e);
      if (!res.headersSent) fail(res, e.status || 500, e.message); else try { res.end(); } catch { /* closed */ }
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60000;
  server.listen(PORT, ops.HOST, () => console.log(`Aesthetic+ on http://${ops.loopback(ops.HOST) ? 'localhost' : ops.HOST}:${PORT}${ops.TOKEN ? ' (access token required)' : ''}`));

  const retain = () => {
    const r = ops.cleanup(path.join(DATA_DIR, 'runs'), Number(getSetting('retention_days') || 0));
    if (r.removed) console.log(`Retention: removed ${r.removed} old screenshots (${r.mb} MB)`);
  };
  setTimeout(retain, 30000).unref(); setInterval(retain, 86400e3).unref();

  let closing = false;
  const shutdown = sig => {
    if (closing) return; closing = true;
    console.log(`${sig}: shutting down — stopping ${jobs.running().length} running job(s)`);
    for (const id of jobs.running()) { try { jobs.stop(id); } catch { /* already stopped */ } }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  /* A quiet heartbeat, so the status the interface reads is a fact rather than
     a guess, and so an outage that happens while nothing is running is still
     recorded. When the connection comes back, the model catalogue — which may
     have failed to load at boot — is fetched then rather than six hours later. */
  let wasOnline = true;
  const heartbeat = async () => {
    try {
      const up = await online.check({ force: true });
      if (up && !wasOnline) {
        console.log('network is back — refreshing the model catalogue');
        catalogue.refresh({ force: true }).then(r => console.log('OpenRouter catalogue:', r.ok ? `${r.count} open-weight models` : r.error));
        if (config.get('anthropic_key')) catalogue.refreshAnthropic({ force: true });
      } else if (!up && wasOnline) {
        console.warn('network unavailable —', online.status().detail, '· running studies will wait for it');
      }
      wasOnline = up;
    } catch (e) { /* the heartbeat must never be the thing that breaks */ }
  };
  heartbeat();
  setInterval(heartbeat, 30000).unref();

  catalogue.refresh().then(r => console.log('OpenRouter catalogue:', r.ok ? `${r.count} open-weight models` : r.error));
  if (config.get('anthropic_key')) catalogue.refreshAnthropic().then(r => console.log('Anthropic catalogue:', r.ok ? `${r.count} models` : r.error));
  setTimeout(() => {
    probeStatus = probe.status();
    console.log('Harness:', probeStatus.ok ? `${probeStatus.python} (selenium ${probeStatus.selenium}${probeStatus.scrapy ? ', scrapy ' + probeStatus.scrapy : ', NO scrapy'})` : probeStatus.error);
  }, 100);
  setInterval(() => catalogue.refresh(), 6 * 3600e3).unref();
  return server;
}

if (require.main === module) start();
module.exports = { start };
