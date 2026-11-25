// WebTester+ — agentic website testing. Zero-dependency Node server.
//   http://localhost:4940
'use strict';
process.removeAllListeners('warning');
process.on('warning', w => { if (!/SQLite is an experimental/.test(w.message)) console.warn(w); });

const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { getSetting, setSetting, clients, audits, results, builds, recoverInterrupted, DATA_DIR } = require('./db');
const config = require('./lib/config');
const catalogue = require('./lib/catalogue');
const models = require('./lib/models');
const jobs = require('./lib/jobs');
const pipeline = require('./lib/pipeline');
const report = require('./lib/report');
const builder = require('./lib/builder');
const probe = require('./lib/probe');
const keys = require('./lib/keys');
const guard = require('./lib/guard');
const ops = require('./lib/ops');
const { AGENTS, byKey, KEYS } = require('./lib/agents');

const PORT = Number(process.env.PORT) || 4940;
const PUBLIC = path.join(__dirname, 'public');
// Audits run one at a time. Blocking time, LCP and interaction latency are CPU
// measurements: two audits sharing the machine would each report the other's
// load as the site's slowness. A second audit queues and starts on its own.
const rerunQueue = new Map();       // audit id -> agents waiting to be re-analysed
const bulkRerun = new Set();        // audits being re-analysed as a whole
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
function readBody(req, limit = 25e6) {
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

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) return fail(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ------------------------------------------------------------------ state --
function state() {
  return {
    keys: {
      openrouter: { set: !!config.get('openrouter_key'), source: config.source('openrouter_key'), bad: config.get('openrouter_key') ? keys.formatError('openrouter_key', config.get('openrouter_key')) : null },
      apify: { set: !!config.get('apify_token'), source: config.source('apify_token') },
      psi: { set: !!config.get('psi_key'), source: config.source('psi_key') },
      mw: { set: !!config.get('mw_key'), source: config.source('mw_key') },
      mwThesaurus: { set: !!config.get('mw_thesaurus_key'), source: config.source('mw_thesaurus_key') },
      languagetool: { set: !!(config.get('languagetool_user') && config.get('languagetool_key')), source: config.source('languagetool_key') }
    },
    siblings: Object.fromEntries(Object.entries(config.siblingKeys()).map(([k, v]) => [k, v.from])),
    catalogue: catalogue.status(),
    selenium: probeStatus,
    tunables: Object.fromEntries(Object.keys(config.TUNABLES).map(k => [k, config.num(k)])),
    readOnly: getSetting('allow_live_forms') !== '1',
    allowPrivate: guard.allowed(),
    retentionDays: Number(getSetting('retention_days') || 0),
    diskFreeGb: (() => { const g = ops.diskFreeGb(DATA_DIR); return g == null ? null : Math.round(g * 10) / 10; })(),
    auth: !!ops.TOKEN,
    lighthouse: require('./lib/lighthouse').available(),
    agents: AGENTS.map(a => ({ key: a.key, n: a.n, name: a.name, short: a.short, profile: a.profile, objective: a.objective, model: models.nameOf(models.modelFor(a.key, 'fast')) })),
    running: jobs.running()
  };
}
let probeStatus = { ok: null };

const SECRET_KEYS = keys.FIELDS;   // openrouter, apify, psi, both Merriam-Webster keys, LanguageTool user + key

// ----------------------------------------------------------------- routes --
async function route(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname, m = req.method;
  let mt;

  ops.securityHeaders(res);
  if (!ops.authorised(req, p)) return fail(res, 401, 'Sign in required — this WebTester+ is protected by an access token');
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req, 10000);
    const c = ops.loginCookie(b.token);
    if (!c) return fail(res, 401, 'Wrong access token');
    res.setHeader('Set-Cookie', c);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/health') return send(res, 200, { ok: true, app: 'WebTester+', port: PORT, running: jobs.running().length });
  // Readiness: can this instance actually run an audit right now?
  if (p === '/api/ready') {
    const disk = ops.diskFreeGb(DATA_DIR);
    const checks = { database: (() => { try { getSetting('allow_live_forms'); return true; } catch { return false; } })(), selenium: !!(probeStatus && probeStatus.ok),
      disk: disk == null || disk >= Number(process.env.WT_MIN_FREE_GB || 1), memoryMb: Math.round(os.freemem() / 1e6) };
    const ok = checks.database && checks.selenium && checks.disk;
    return send(res, ok ? 200 : 503, { ok, checks, diskFreeGb: disk == null ? null : Math.round(disk * 10) / 10 });
  }
  if (p === '/api/state' && m === 'GET') return send(res, 200, state());

  // settings
  if (p === '/api/settings' && m === 'POST') {
    const b = await readBody(req);
    // Every typed key is checked before anything is saved: its shape (a Google
    // key in the OpenRouter box is refused with the box it belongs in), not the
    // same value as another box, and — live — that its provider accepts it.
    const incoming = {};
    for (const k of SECRET_KEYS) if (typeof b[k] === 'string' && b[k].trim() !== '' && !/^•+$/.test(b[k])) incoming[k] = keys.clean(k, b[k]);
    const v = await keys.validate(incoming);
    if (Object.keys(v.errors).length) return send(res, 400, { error: Object.entries(v.errors).map(([k, e]) => `${keys.SPEC[k].label}: ${e}`).join('\n'), fields: v.errors, saved: false });
    for (const [k, val] of Object.entries(incoming)) setSetting(k, val);
    for (const k of SECRET_KEYS) if (b[k] === null) setSetting(k, '');
    for (const k of Object.keys(config.TUNABLES)) if (b[k] != null && Number(b[k]) > 0) setSetting(k, String(Math.round(Number(b[k]))));
    if (typeof b.allow_live_forms === 'boolean') setSetting('allow_live_forms', b.allow_live_forms ? '1' : '');
    if (typeof b.allow_private === 'boolean') { setSetting('allow_private', b.allow_private ? '1' : ''); guard.setAllowPrivate(b.allow_private || process.env.WT_ALLOW_PRIVATE === '1'); }
    if (b.retention_days != null && Number(b.retention_days) >= 0) setSetting('retention_days', String(Math.round(Number(b.retention_days))));
    return send(res, 200, { ...state(), saved: Object.keys(incoming), warnings: v.warnings });
  }
  if (p === '/api/settings/verify' && m === 'GET') return send(res, 200, await keys.statusAll());
  if (p === '/api/settings/import-siblings' && m === 'POST') return send(res, 200, { ...config.importSiblingKeys(), state: state() });

  // models
  if (p === '/api/models' && m === 'GET') return send(res, 200, { catalogue: catalogue.status(), agents: models.panel() });
  if (p === '/api/models' && m === 'POST') { const b = await readBody(req); try { models.setModel(b.agent, b.model); return send(res, 200, { agents: models.panel() }); } catch (e) { return fail(res, 400, e.message); } }
  if (p === '/api/models/refresh' && m === 'POST') { const r = await catalogue.refresh({ force: true }); return send(res, 200, { refresh: r, agents: models.panel() }); }

  // clients
  if (p === '/api/clients' && m === 'GET') return send(res, 200, clients.list());
  if ((mt = p.match(/^\/api\/clients\/(\d+)$/)) && m === 'DELETE') { clients.remove(+mt[1]); return send(res, 200, { ok: true }); }
  if ((mt = p.match(/^\/api\/clients\/(\d+)\/audits$/)) && m === 'GET') return send(res, 200, audits.list(+mt[1]));
  if ((mt = p.match(/^\/api\/clients\/(\d+)\/builds$/)) && m === 'GET') return send(res, 200, builds.list(+mt[1]));

  // audits
  if (p === '/api/audits' && m === 'GET') return send(res, 200, audits.recent(30));
  if (p === '/api/audits' && m === 'POST') {
    const b = await readBody(req);
    const c = b.client || {};
    const brand = String(c.brand || '').trim(), url = normUrl(c.url);
    if (!brand) return fail(res, 400, 'Brand name is required');
    if (!url) return fail(res, 400, 'A valid website URL is required');
    const competitors = [...new Set((c.competitors || []).map(normUrl).filter(Boolean))].filter(x => new URL(x).hostname !== new URL(url).hostname).slice(0, 6);
    for (const target of [url, ...competitors]) { try { await guard.assertPublic(target); } catch (e) { return fail(res, 400, e.message); } }
    try { ops.assertDisk(DATA_DIR); } catch (e) { return fail(res, e.status || 507, e.message); }
    if (jobs.running().length >= Number(process.env.WT_MAX_QUEUE || 20)) return fail(res, 429, 'Too many audits are already queued — try again when some have finished');
    const scope = [...new Set((b.scope || []).filter(k => KEYS.includes(k)))];
    if (!scope.length) return fail(res, 400, 'Tick at least one area to check');
    const o = b.options || {};
    // Read-only lock: nothing WebTester+ does may change the audited site. LIVE
    // form submission (the one action that sends data to it) is refused unless
    // it has been deliberately unlocked in Settings.
    if (o.forms === 'submit' && getSetting('allow_live_forms') !== '1') return fail(res, 400, 'Read-only lock is on: live form submission is disabled. The sandboxed mode tests every form without sending anything. (Unlock in Settings only for a site you own.)');
    if (o.forms === 'submit' && !(o.test_email && /@/.test(o.test_email) && o.confirm_live)) return fail(res, 400, 'Live form submission needs a test email address and the confirmation tick — otherwise use the safe (sandboxed) mode');
    const ready = await keys.openrouterReady();
    if (!ready.ok) return fail(res, 400, ready.message);
    let clientId = c.id && clients.get(+c.id) ? +c.id : (clients.findByUrl(url) || {}).id;
    const rec = { brand, category: String(c.category || '').trim(), url, competitors };
    if (clientId) clients.update(clientId, rec); else clientId = clients.create(rec);
    const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
    const options = {
      deep_pages: clamp(o.deep_pages, 1, 200, config.num('deep_pages')), inventory_pages: clamp(o.inventory_pages, 10, 2000, config.num('inventory_pages')),
      competitor_pages: clamp(o.competitor_pages, 1, 20, config.num('competitor_pages')), mobile_pages: clamp(o.mobile_pages, 0, 10, config.num('mobile_pages')),
      coverage_pages: config.num('coverage_pages'), link_limit: config.num('link_limit'), psi_pages: config.num('psi_pages'), ocr_images: config.num('ocr_images'),
      forms: ['off', 'safe', 'submit'].includes(o.forms) ? o.forms : 'safe', test_email: String(o.test_email || '').trim() || 'webtester-qa@example.com',
      language: ['auto', 'en-US', 'en-GB', 'en-IN', 'en-AU', 'en-CA'].includes(o.language) ? o.language : 'auto',
      apify: o.apify !== false && !!config.get('apify_token'),
      speed: o.speed === 'thorough' ? 'thorough' : 'fast',
      responsive_pages: clamp(o.responsive_pages, 1, 30, config.num('responsive_pages')),
      sweep_pages: config.num('sweep_pages'), sweep_minutes: config.num('sweep_minutes'),
      scale: o.scale === 'manual' ? 'manual' : 'auto'
    };
    const id = audits.create(clientId, scope, options);
    const ahead = jobs.running().filter(x => typeof x === 'number');
    jobs.start(id, audits.dir(id), () => {
      if (ahead.length) jobs.log(id, `Queued behind audit #${ahead.join(', #')} — audits run one at a time so their speed measurements do not distort each other.`);
      return inLane(id, () => pipeline.run(id)).run;
    });
    return send(res, 200, { id, clientId, queued: ahead.length > 0 });
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)$/)) && m === 'GET') {
    const a = audits.get(+mt[1]); if (!a) return fail(res, 404, 'No such audit');
    const full = u.searchParams.get('facts') === '1';
    const rs = results.forAudit(a.id).map(r => { if (!full && r.data) { const { facts, ...rest } = r.data; return { ...r, data: rest }; } return r; });
    return send(res, 200, { audit: a, client: clients.get(a.client_id), results: rs, running: jobs.isRunning(a.id) });
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)$/)) && m === 'DELETE') {
    const id = +mt[1]; jobs.stop(id); audits.remove(id);
    try { fs.rmSync(path.join(DATA_DIR, 'audits', String(id)), { recursive: true, force: true }); } catch { /* gone */ }
    return send(res, 200, { ok: true });
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/events$/))) return jobs.subscribe(+mt[1], res);
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/log$/))) { try { return send(res, 200, fs.readFileSync(path.join(audits.dir(+mt[1]), 'run.log'), 'utf8'), 'text/plain; charset=utf-8'); } catch { return send(res, 200, '', 'text/plain'); } }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/stop$/)) && m === 'POST') {
    const id = +mt[1], a = audits.get(id);
    const stopped = jobs.stop(id);
    if (stopped && a && a.status === 'queued') audits.set(id, { status: 'stopped', error: 'Stopped by the user before it started' });
    return send(res, 200, { stopped });
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/agents\/(\w+)\/facts$/))) { const r = results.get(+mt[1], mt[2]); return send(res, 200, (r && r.data && r.data.facts) || []); }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/rerun$/)) && m === 'POST') {
    const id = +mt[1], b = await readBody(req);
    if (!byKey(b.agent)) return fail(res, 400, 'Unknown agent');
    if (!fs.existsSync(path.join(audits.dir(id), 'site.json'))) return fail(res, 409, 'This audit has no stored measurements to re-analyse — run a new audit');
    // Several Re-analyse clicks on one audit queue up behind each other in the
    // same job instead of being refused; a full audit still in progress is not
    // interrupted.
    const ready = await keys.openrouterReady();
    if (!ready.ok) return fail(res, 400, ready.message);
    if (bulkRerun.has(id)) return fail(res, 409, 'This audit is being re-analysed as a whole — this section is included');
    const q = rerunQueue.get(id);
    if (q) { if (!q.includes(b.agent)) q.push(b.agent); return send(res, 200, { ok: true, queued: q.length }); }
    if (jobs.isRunning(id)) return fail(res, 409, 'This audit is still running — re-analyse once it has finished');
    const list = [b.agent];
    rerunQueue.set(id, list);
    jobs.start(id, audits.dir(id), () => inLane(id, async () => {
      try { while (list.length) await pipeline.rerunAgent(id, list.shift()); }
      finally { rerunQueue.delete(id); }
    }).run);
    return send(res, 200, { ok: true });
  }
  // Re-analyse the failed areas (or all) — repairs image text first if the
  // vision model never read it. Stored measurements only; nothing is re-crawled.
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/reanalyse$/)) && m === 'POST') {
    const id = +mt[1], b = await readBody(req);
    if (!audits.get(id)) return fail(res, 404, 'No such audit');
    if (!fs.existsSync(path.join(audits.dir(id), 'site.json'))) return fail(res, 409, 'This audit has no stored measurements to re-analyse — run a new audit');
    if (jobs.isRunning(id) || rerunQueue.has(id) || bulkRerun.has(id)) return fail(res, 409, 'This audit is still running — re-analyse once it has finished');
    const ready = await keys.openrouterReady();
    if (!ready.ok) return fail(res, 400, ready.message);
    const n = results.forAudit(id).filter(r => b.all || r.status !== 'done').length;
    if (!n) return fail(res, 400, 'Every area of this audit is already analysed — use Re-analyse on a section to redo one');
    bulkRerun.add(id);
    jobs.start(id, audits.dir(id), () => inLane(id, async () => {
      try { await pipeline.reanalyse(id, { all: !!b.all }); }
      finally { bulkRerun.delete(id); }
    }).run);
    return send(res, 200, { ok: true, agents: n });
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/file\/([\w.-]+\.(?:jpg|png))$/))) return serveStatic(res, path.join(audits.dir(+mt[1]), mt[2]));
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/report\.html$/))) {
    const a = audits.get(+mt[1]); if (!a) return fail(res, 404, 'No such audit');
    const agent = u.searchParams.get('agent') || 'all';
    return send(res, 200, report.reportHTML({ audit: a, client: clients.get(a.client_id), results: results.forAudit(a.id), agent }, ''), 'text/html; charset=utf-8');
  }
  if ((mt = p.match(/^\/api\/audits\/(\d+)\/export$/))) {
    const a = audits.get(+mt[1]); if (!a) return fail(res, 404, 'No such audit');
    const fmt = u.searchParams.get('format'), agent = u.searchParams.get('agent') || 'all';
    if (!['pdf', 'docx', 'xlsx'].includes(fmt)) return fail(res, 400, 'format must be pdf, docx or xlsx');
    const client = clients.get(a.client_id), rs = results.forAudit(a.id);
    if (agent !== 'all' && !(rs.find(r => r.agent === agent && r.status === 'done'))) return fail(res, 409, 'That agent has no finished result to export');
    const out = await report.exportAudit(fmt, { audit: a, client, results: rs, agent });
    const name = `${client.brand.replace(/[^\w-]+/g, '-')}-${agent === 'all' ? 'webtester-audit' : agent}-${a.id}.${fmt}`;
    res.writeHead(200, { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="${name}"`, ...(out.fallback ? { 'X-Pdf-Fallback': out.fallback.slice(0, 200) } : {}) });
    return res.end(out.buffer);
  }

  // builder
  if (p === '/api/builder' && m === 'POST') {
    const b = await readBody(req);
    const a = b.auditId ? audits.get(+b.auditId) : null;
    if (!a) return fail(res, 400, 'Choose an audit — the Builder works from its measurements');
    if (!fs.existsSync(path.join(audits.dir(a.id), 'site.json'))) return fail(res, 409, 'That audit has no stored measurements');
    if (!config.get('openrouter_key')) return fail(res, 400, 'The Builder writes code with an OpenRouter model — add an OpenRouter key in Settings');
    const ready = await keys.openrouterReady();
    if (!ready.ok) return fail(res, 400, ready.message);
    const r = b.agent ? results.get(a.id, b.agent) : null;
    const finding = r && b.findingId ? ((r.data || {}).findings || []).find(f => f.id === b.findingId) : null;
    const action = r && b.actionIndex != null ? ((r.data || {}).action_items || [])[+b.actionIndex] : null;
    const request = String(b.request || '').trim() || (finding ? `Implement the fix for ${finding.id}: ${finding.title}` : action ? action.task : '');
    if (!request) return fail(res, 400, 'Describe what the Builder should build');
    const userFiles = (Array.isArray(b.files) ? b.files : []).filter(f => f && f.name && typeof f.content === 'string').slice(0, 8).map(f => ({ name: String(f.name).slice(0, 200), content: f.content.slice(0, 200000) }));
    const id = builds.create({ client_id: a.client_id, audit_id: a.id, agent: b.agent || '', request, target_url: b.targetUrl || '', model: models.modelFor('builder') });
    const key = `build-${id}`;
    jobs.start(key, audits.dir(a.id), async () => {
      try {
        const site = pipeline.loadSite(a.id);
        site.__facts = Object.fromEntries(results.forAudit(a.id).map(x => [x.agent, (x.data || {}).facts || []]));
        const { out, cost } = await builder.build(site, { agentKey: b.agent, finding, action, request, targetUrl: b.targetUrl, userFiles }, t => jobs.log(key, t));
        builds.set(id, { status: 'done', output: out, cost, model: out.model });
      } catch (e) {
        builds.set(id, { status: 'error', error: e.message });
        jobs.log(key, `Builder failed: ${e.message}`, 'error');
      }
    });
    return send(res, 200, { id });
  }
  if ((mt = p.match(/^\/api\/builds\/(\d+)$/)) && m === 'GET') { const x = builds.get(+mt[1]); return x ? send(res, 200, x) : fail(res, 404, 'No such build'); }
  if ((mt = p.match(/^\/api\/builds\/(\d+)\/events$/))) return jobs.subscribe(`build-${mt[1]}`, res);
  if ((mt = p.match(/^\/api\/builds\/(\d+)\/stop$/)) && m === 'POST') return send(res, 200, { stopped: jobs.stop(`build-${mt[1]}`) });
  if ((mt = p.match(/^\/api\/builds\/(\d+)\/export$/))) {
    const x = builds.get(+mt[1]); if (!x || x.status !== 'done') return fail(res, 404, 'No finished build');
    const fmt = u.searchParams.get('format');
    if (!['pdf', 'docx', 'xlsx'].includes(fmt)) return fail(res, 400, 'format must be pdf, docx or xlsx');
    const out = await report.exportBuild(fmt, x, clients.get(x.client_id));
    res.writeHead(200, { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="webtester-builder-${x.id}.${fmt}"` });
    return res.end(out.buffer);
  }

  // static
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
  guard.setAllowPrivate(getSetting('allow_private') === '1' || process.env.WT_ALLOW_PRIVATE === '1');
  // A bug in one request must never take the service down with it.
  process.on('uncaughtException', e => console.error('uncaught exception (kept running):', e && e.stack || e));
  process.on('unhandledRejection', e => console.error('unhandled rejection (kept running):', e && e.stack || e));
  const server = http.createServer((req, res) => {
    route(req, res).catch(e => { console.error(req.method, req.url, e && e.stack || e); if (!res.headersSent) fail(res, e.status || 500, e.message); else try { res.end(); } catch { /* closed */ } });
  });
  server.requestTimeout = 0;                   // SSE streams and long exports
  server.headersTimeout = 60000;
  server.listen(PORT, ops.HOST, () => console.log(`WebTester+ on http://${ops.loopback(ops.HOST) ? 'localhost' : ops.HOST}:${PORT}${ops.TOKEN ? ' (access token required)' : ''}`));
  // Screenshot retention (Settings), now and daily.
  const retain = () => { const r = ops.cleanup(path.join(DATA_DIR, 'audits'), Number(getSetting('retention_days') || 0)); if (r.removed) console.log(`Retention: removed ${r.removed} old screenshots (${r.mb} MB)`); };
  setTimeout(retain, 30000).unref(); setInterval(retain, 86400e3).unref();
  // Graceful shutdown: stop running audits (their browsers are killed with
  // them), stop accepting connections, and exit. The next start marks any
  // audit that was mid-run as interrupted.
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
  catalogue.refresh().then(r => console.log('OpenRouter catalogue:', r.ok ? `${r.count} open-weight models` : r.error));
  setTimeout(() => { probeStatus = probe.status(); console.log('Selenium:', probeStatus.ok ? `${probeStatus.python} (selenium ${probeStatus.selenium})` : probeStatus.error); }, 100);
  setInterval(() => catalogue.refresh(), 6 * 3600e3).unref();
  return server;
}

if (require.main === module) start();
module.exports = { start };
