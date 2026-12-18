// SEOAudit++ — audit → remedy → work plan → impact, on one dashboard.
// Zero-dependency Node HTTP server. Port 5010, loopback only.
const http = require('http');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const keys = require('./lib/keys');
const C = require('./lib/connectors');
const models = require('./lib/models');
const pipeline = require('./lib/pipeline');
const report = require('./lib/report');
const probe = require('./lib/probe');
const K = require('./lib/keywords');
const intel = require('./lib/intel');
const assist = require('./lib/assist');
const validate = require('./lib/validate');
const engine = require('./lib/engine');
const store = require('./lib/store');
const monitor = require('./lib/monitor');
const tenancy = require('./lib/tenancy');
const logs = require('./lib/logs');
const aivis = require('./lib/aivis');
const content = require('./lib/content');
const firstparty = require('./lib/firstparty');
const evals = require('./lib/evals');
const schedules = require('./lib/schedule');
const accuracy = require('./lib/accuracy');
const parity = require('./lib/parity');

const PORT = Number.isFinite(Number(process.env.PORT)) && process.env.PORT !== undefined ? Number(process.env.PORT) : 5010;
const HOST = process.env.SP_HOST || '127.0.0.1';
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const OPTION_KEYS = ['max_pages', 'competitor_pages', 'render_pages', 'tracked_cap', 'history_cap', 'universe_cap', 'portfolio_size', 'target_horizon', 'wave_width',
  'selenium_serp', 'selenium_serp_max', 'selenium_engine', 'cap_dev', 'cap_seo', 'cap_content', 'sprint_days', 'crawl_timeout_s', 'intel_hours', 'intel_per_source', 'intel_max_age_days', 'serp_pages', 'serp_device', 'kp_ranked', 'reports_dir', 'live_rank_cap', 'selenium_rank_sample', 'rank_tracking', 'url_inspection', 'inspect_max', 'bq_project', 'bq_dataset', 'bq_location', 'places_check', 'places_cities', 'crawl_reuse', 'index_check', 'index_check_max'];
const OPTION_DEFAULTS = { max_pages: 0, competitor_pages: 40, render_pages: 10, tracked_cap: 120, history_cap: 60, universe_cap: 1500, portfolio_size: 60, target_horizon: 0, wave_width: 9,
  selenium_serp: 'on', selenium_serp_max: 25, selenium_engine: 'bing', cap_dev: 40, cap_seo: 30, cap_content: 40, sprint_days: 14, crawl_timeout_s: 3600, intel_hours: 6, intel_per_source: 6, intel_max_age_days: 30, serp_pages: 2, serp_device: 'mobile', kp_ranked: 'on', reports_dir: '', live_rank_cap: 2500, selenium_rank_sample: 0, rank_tracking: 'on', url_inspection: 'on', inspect_max: 200, bq_project: '', bq_dataset: 'searchconsole', bq_location: '', places_check: 'on', places_cities: 2, crawl_reuse: 'off', index_check: 'on', index_check_max: 60 };

let lastTest = null;

// Nothing about the AI engine (product, model tags, host, port) may reach a
// browser: every API reply passes through engine.scrub().
function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf ? body : engine.scrub(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': isBuf ? 'application/octet-stream' : (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'), 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
const readBody = req => new Promise((resolve, reject) => {
  let b = '';
  req.on('data', d => { b += d; if (b.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(new Error('invalid JSON body')); } });
  req.on('error', reject);
});

function validDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s)); }
function briefFrom(b) {
  const url = String(b.url || '').trim();
  if (!b.brand || !url) throw new Error('Brand name and brand URL are required.');
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try { new URL(full); } catch { throw new Error('Brand URL is not a valid URL.'); }
  const competitors = (b.competitors || []).map(c => typeof c === 'string' ? { name: c.trim() } : { name: String(c.name || '').trim(), domain: String(c.domain || '').trim() })
    .filter(c => c.name || c.domain).slice(0, 8);
  const seeds = K.seedsFrom(b.narrative || '', b.category || '');
  return { brand: String(b.brand).trim(), category: String(b.category || '').trim(), url: full, domain: C.hostOf(full), geo: b.geo || 'India', language: b.language || 'en',
    competitors, narrative: String(b.narrative || '').trim(), seeds,
    gsc_accounts: [].concat(b.gsc_accounts || []).filter(Boolean), ga4_accounts: [].concat(b.ga4_accounts || []).filter(Boolean) };
}
function periodFrom(b) {
  if (b.mode === 'compare') {
    const a = b.a || {}, z = b.b || {};
    for (const [n, p] of [['A', a], ['B', z]]) {
      if (!validDate(p.from) || !validDate(p.to)) throw new Error(`Range ${n}: both dates are required (YYYY-MM-DD).`);
      if (p.from > p.to) throw new Error(`Range ${n}: start date is after end date.`);
    }
    return { mode: 'compare', period: { a: { from: a.from, to: a.to }, b: { from: z.from, to: z.to } } };
  }
  const todayLocal = require('./lib/rank').today();
  const date = b.date || todayLocal;
  if (!validDate(date)) throw new Error('Run date must be YYYY-MM-DD.');
  if (date > todayLocal) throw new Error('The run date cannot be in the future.');
  const months = Number(b.months) || 1;
  if (![1, 3, 6, 9, 12].includes(months)) throw new Error('The study period must be 1, 3, 6, 9 or 12 months.');
  return { mode: 'single', period: { date, months } };
}

// The capability registry as the UI may see it: roles, never model tags.
const publicAssignment = () => Object.fromEntries(Object.entries(models.assignment()).map(([k, a]) => [k, a && {
  provider: a.provider === 'engine' ? 'ai-engine' : a.provider, id: a.provider === 'engine' ? `engine:${a.role}` : (a.provider === 'anthropic' ? 'claude' : ''),
  name: a.name, role: a.role, source: a.source, prompt_version: a.prompt_version, fallback: a.fallback }]));
// Admin replies keep model tags (an admin manages them) but never the product name.
const sendAdmin = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body).replace(/ollama/gi, 'AI engine')); };
const userOf = req => String(req.headers['x-sa-user'] || 'local');

function options() { return Object.fromEntries(OPTION_KEYS.map(k => [k, db.getSetting(k) === '' ? OPTION_DEFAULTS[k] : (typeof OPTION_DEFAULTS[k] === 'number' ? Number(db.getSetting(k)) : db.getSetting(k))])); }

async function importSiblings() {
  const cands = keys.importCandidates();
  const results = {};
  const map = { anthropic_key: 'anthropic', apify_token: 'apify', windsor_api_key: 'windsor', ahrefs_api_key: 'ahrefs', semrush_key: 'semrush', psi_key: 'pagespeed' };
  for (const [name, list] of Object.entries(cands)) {
    if (!list.length) { results[name] = { imported: false, reason: 'not found in any sibling app' }; continue; }
    if (keys.get(name) && keys.source(name) === 'settings') { results[name] = { imported: false, reason: 'already set here — kept' }; continue; }
    const test = map[name];
    let done = false;
    for (const c of list.slice(0, 4)) {
      const prev = db.getSetting(name);
      db.setSetting(name, c.value);
      if (!test) { results[name] = { imported: true, from: c.apps, preview: c.preview, tested: 'no live test for this field' }; done = true; break; }
      const t = (await C.testAll(test))[test];
      if (t.ok) { results[name] = { imported: true, from: c.apps, preview: c.preview, tested: t.detail }; done = true; break; }
      db.setSetting(name, prev);
      results[name] = { imported: false, reason: `candidate from ${c.apps.join(', ')} failed: ${t.detail}` };
    }
    if (!done && !results[name]) results[name] = { imported: false, reason: 'no candidate passed its live test' };
  }
  // DataForSEO needs both halves; test as a pair.
  const L = cands.dfs_login || [], P_ = cands.dfs_api_key || [];
  if (!keys.dfsCreds() || keys.source('dfs_api_key') !== 'settings') {
    outer: for (const l of [{ value: '' }, ...L].slice(0, 4)) for (const p of P_.slice(0, 4)) {
      const pl = db.getSetting('dfs_login'), pp = db.getSetting('dfs_api_key');
      db.setSetting('dfs_login', l.value); db.setSetting('dfs_api_key', p.value);
      const t = (await C.testAll('dataforseo')).dataforseo;
      if (t.ok) { results.dataforseo = { imported: true, from: [...new Set([...(l.apps || []), ...p.apps])], tested: t.detail }; break outer; }
      db.setSetting('dfs_login', pl); db.setSetting('dfs_api_key', pp);
      results.dataforseo = { imported: false, reason: t.detail };
    }
  }
  delete results.dfs_login; delete results.dfs_api_key;
  lastTest = await C.testAll();
  return { results, test: lastTest };
}

function findingsWithRemedies(runId, audit) {
  const rows = db.db.prepare(`SELECT * FROM findings WHERE run_id = ? ${audit ? 'AND audit = ?' : ''} ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, affected DESC`)
    .all(...(audit ? [runId, audit] : [runId]));
  const ag = db.getStage(runId, 'agents') || {};
  return rows.map(r => {
    const rem = ((ag[r.audit] || {}).remedies || []).find(x => x.finding === r.id) || null;
    return { ...r, urls: JSON.parse(r.urls || '[]'), evidence: JSON.parse(r.evidence || '{}'), impact: JSON.parse(r.impact || '{}'), remedy: rem };
  });
}


// ---- access control: ONE place decides who may call what ----------------------------
// Brand-scoped routes resolve their project (directly, through a run, an export,
// an alert or a task) and check canSee / canEdit; platform routes are admin-only;
// client viewers and API tokens are read-only.
const ADMIN_ONLY = [/^\/api\/google\//, /^\/api\/settings/, /^\/api\/connectors/, /^\/api\/models/, /^\/api\/engine\/(admin|settings|batch|wake|discover|runpod|test)/, /^\/api\/ingestion/, /^\/api\/usage/, /^\/api\/cache/, /^\/api\/windsor/, /^\/api\/tracker/, /^\/api\/evals/, /^\/api\/accuracy/, /^\/api\/parity/, /^\/api\/orgs\/\d+\/(tokens|members|audit)/, /^\/api\/assist\/(serp-raw|serp-parity|gsc-count|historical|ranked-for|volume-sample|volume-check|rankcheck|brandscan|trends)/];
const PUBLIC = [/^\/api\/health$/, /^\/api\/auth\//, /^\/api\/branding$/];
function projectOfPath(p) {
  let x;
  if ((x = /^\/api\/projects\/(\d+)/.exec(p))) return Number(x[1]);
  if ((x = /^\/api\/runs\/(\d+)/.exec(p)) || (x = /^\/api\/exports\/(\d+)\//.exec(p))) return tenancy.projectOfRun(x[1]);
  if ((x = /^\/api\/exports\/file\/(\d+)/.exec(p))) { const r = db.db.prepare('SELECT run_id FROM exports WHERE id = ?').get(Number(x[1])); return r ? tenancy.projectOfRun(r.run_id) : -1; }
  if ((x = /^\/api\/alerts\/(\d+)/.exec(p))) { const r = db.db.prepare('SELECT project_id FROM alert WHERE id = ?').get(Number(x[1])); return r ? r.project_id : -1; }
  if ((x = /^\/api\/tasks\/(\d+)/.exec(p))) { const r = db.db.prepare('SELECT project_id FROM task WHERE id = ?').get(Number(x[1])); return r ? r.project_id : -1; }
  if ((x = /^\/api\/content\/(\d+)/.exec(p))) { const r = db.db.prepare('SELECT project_id FROM content_item WHERE id = ?').get(Number(x[1])); return r ? r.project_id : -1; }
  return null;
}
function guard(req, P, p) {
  if (PUBLIC.some(re => re.test(p))) return null;
  if (!P) return [401, 'Sign in required'];
  const write = req.method !== 'GET' && !/^\/api\/engine\/(lease|heartbeat|release|stop|confirm)$/.test(p) && !/\/report-request$/.test(p);
  if (ADMIN_ONLY.some(re => re.test(p)) && !(tenancy.isAdmin(P) || (req.method === 'GET' && /^\/api\/settings$/.test(p) === false && false))) return [403, 'Admins only'];
  const pid = projectOfPath(p);
  if (pid != null) {
    if (pid < 0 || !tenancy.canSee(P, pid)) return [404, 'Not found'];
    if (write && !tenancy.canEdit(P, pid)) return [403, 'Read-only access'];
    if (/\/report-request$/.test(p) && !tenancy.canEdit(P, pid) && !P.scopes.includes('write')) return [403, 'Read-only access'];
  } else if (write && !P.scopes.includes('write')) return [403, 'Read-only access'];
  else if (write && /^\/api\/(deploy|assist|intel\/refresh|reports\/reveal)/.test(p) && !P.orgs.some(o => o.role !== 'client')) return [403, 'Read-only access'];
  return null;
}

async function api(req, res, u) {
  const m = (re) => u.pathname.match(re); // eslint-disable-line no-param-reassign
  // Public API v1: the same read routes, for API tokens (read scope).
  if (u.pathname.startsWith('/api/v1/')) { u = new URL(u.href.replace('/api/v1/', '/api/')); if (req.method !== 'GET') return send(res, 405, { error: 'The public API is read-only' }); }
  const p = u.pathname;
  let mm;
  const P = tenancy.principal(req);
  req.principal = P;
  const denied = guard(req, P, p);
  if (denied) return send(res, denied[0], { error: denied[1] });
  if (P && P.kind !== 'local' && req.method !== 'GET' && /^\/api\/(settings|deploy|runs\/\d+\/(export|report-request|stop|resume)|exports)/.test(p)) tenancy.log(P, `${req.method} ${p}`, p, {}, req.socket.remoteAddress);

  if (p === '/api/health') return send(res, 200, { ok: true, running: pipeline.running(), port: PORT });

  // ---- Google sign-in (Search Console API · URL Inspection · BigQuery · Business Profile · Merchant Center) ----
  if (p === '/api/google/status') return send(res, 200, require('./lib/google').status());
  if (p === '/api/google/start') { try { return send(res, 200, { url: require('./lib/google').authUrl({ gbp: u.searchParams.get('gbp') === '1', merchant: u.searchParams.get('merchant') === '1' }) }); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/google/disconnect' && req.method === 'POST') { await require('./lib/google').disconnect((await readBody(req)).id); return send(res, 200, require('./lib/google').status()); }
  if (p === '/api/google/bigquery' && req.method === 'POST') {
    const b = await readBody(req);
    for (const k of ['bq_project', 'bq_dataset', 'bq_location']) if (b[k] !== undefined) db.setSetting(k, String(b[k] || '').trim());
    const G = require('./lib/google');
    if (!db.getSetting('bq_project')) return send(res, 200, { ok: true, status: G.status() });
    const pr = db.listProjects ? db.listProjects()[0] : null;
    try { const cov = await G.bqCoverage([String(b.site || (pr && pr.url) || '')].filter(Boolean)); return send(res, 200, { ok: true, coverage: cov, status: G.status() }); }
    catch (e) { return send(res, 200, { ok: false, error: e.message, status: G.status() }); }
  }

  if (p === '/api/state') {
    return send(res, 200, {
      projects: db.listProjects().filter(x => tenancy.canSee(P, x.id)), runs: db.recentRuns(80).filter(r => tenancy.canSee(P, r.project_id)).slice(0, 40), running: pipeline.running(), available: C.available(), keys: tenancy.isAdmin(P) ? keys.status() : [],
      me: { role: (P.orgs[0] || {}).role, admin: tenancy.isAdmin(P), auth: tenancy.authOn(), branding: tenancy.brandingFor(P) },
      assignment: publicAssignment(), agents: models.AGENTS, python: probe.health(), options: options(), lastTest, engine: engine.publicView()
    });
  }

  if (p === '/api/assist/inspect' && req.method === 'POST') return send(res, 200, await assist.inspect((await readBody(req)).url || ''));
  if (p === '/api/assist/competitors' && req.method === 'POST') return send(res, 200, { suggestions: await assist.competitors(await readBody(req)) });
  if (p === '/api/assist/keywords' && req.method === 'POST') return send(res, 200, { suggestions: await assist.keywords(await readBody(req)) });
  if (p === '/api/overview') {
    // One FOLDER per brand name: every project with the same brand (Komaki was
    // set up three times) is grouped, with all its runs as versions V1…Vn —
    // the same numbering as the report folders.
    const key = b => String(b || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const groups = new Map();
    const vis = new Set(tenancy.visibleProjects(P));
    for (const pr of db.listProjects().filter(x => vis.has(x.id))) {
      const g = groups.get(key(pr.brand)) || groups.set(key(pr.brand), { projects: [] }).get(key(pr.brand));
      g.projects.push(pr);
    }
    const out = [...groups.values()].map(g => {
      const runs = g.projects.flatMap(pr => db.listRuns(pr.id)).sort((a, b) => b.id - a.id);
      // The project behind the newest run is the one Re-run continues from.
      const cur = g.projects.find(pr => runs[0] && pr.id === runs[0].project_id) || g.projects.sort((a, b) => b.id - a.id)[0];
      const doneRuns = runs.filter(r => r.status === 'done');
      const last = doneRuns[0];
      const d = last ? db.getStage(last.id, 'dashboard') : null;
      const live = runs.find(r => pipeline.isRunning(r.id));
      const versions = runs.map(r => { let v = null; try { v = report.runVersion(r.id); } catch { /* */ } const per = r.period || {};
        return { run_id: r.id, project_id: r.project_id, label: v ? v.label : `run ${r.id}`, version: v ? v.version : null, status: pipeline.isRunning(r.id) ? 'running' : r.status, health: r.health, at: r.finished_at || r.created_at,
          period: per.a && per.b ? `${per.a.from} → ${per.a.to} vs ${per.b.from} → ${per.b.to}` : per.date || '' }; });
      return { ...cur, project_ids: g.projects.map(pr => pr.id), projects: g.projects.length, runs: runs.length, versions, running: live ? live.id : null,
        latest: last ? { id: last.id, at: last.finished_at, health: last.health, mode: last.mode, period: last.period,
          sov: d && d.strategy && d.strategy.targets ? d.strategy.targets.current.sov : null, target: d && d.strategy && d.strategy.targets && d.strategy.targets.target ? d.strategy.targets.target.sov : null,
          critical: d ? d.severity.critical + d.severity.high : null, clicks: d ? d.impact.total : null } : null,
        history: doneRuns.slice(0, 10).reverse().map(r => ({ id: r.id, health: r.health, at: r.finished_at })),
        lastRun: runs[0] ? { id: runs[0].id, status: runs[0].status } : null,
        // Data-quality badge: freshness of the latest audit + quarantined pulls in it.
        quality: last ? (() => { const days = Math.floor((Date.now() - new Date(String(last.finished_at || '').replace(' ', 'T') + 'Z')) / 864e5);
          const q = db.db.prepare("SELECT SUM(status = 'quarantined') AS bad, COUNT(*) AS n FROM ingestion_run WHERE run_id = ?").get(last.id) || {};
          return { days, pulls: q.n || 0, quarantined: q.bad || 0, level: days <= 14 && !(q.bad > 0) ? 'good' : days <= 45 ? 'warn' : 'bad' }; })() : null };
    }).sort((a, b) => ((b.lastRun || {}).id || 0) - ((a.lastRun || {}).id || 0));
    return send(res, 200, { brands: out });
  }
  if (p === '/api/deploy' && req.method === 'POST') {
    const b = await readBody(req);
    const brief = briefFrom(b);
    const per = periodFrom(b);
    if (b.project_id && !tenancy.canEdit(P, b.project_id)) return send(res, 404, { error: 'Not found' });
    const project = db.saveProject({ ...brief, id: b.project_id || undefined });
    if (!b.project_id) { const org = (P.orgs.find(o => o.role !== 'client') || {}).org_id; db.db.prepare('UPDATE projects SET org_id = ? WHERE id = ?').run(org || null, project.id); }
    // A second tab, a reload-then-click, or another user deploying the same project would
    // otherwise start a fully independent pipeline run alongside one already going, racing on
    // the same DB rows and doubling real paid API spend.
    const activeRun = db.listRuns(project.id).find(r => pipeline.isRunning(r.id));
    if (activeRun) return send(res, 409, { error: 'A run is already in progress for this project.', run_id: activeRun.id, project_id: project.id });
    const run = db.createRun(project.id, per.mode, per.period, b.options || {}, { ...brief, id: project.id });
    pipeline.run(run.id).catch(e => console.error('run', run.id, e));
    return send(res, 200, { run_id: run.id, project_id: project.id });
  }

  if ((mm = m(/^\/api\/projects\/(\d+)$/)) && req.method === 'DELETE') { db.deleteProject(Number(mm[1])); return send(res, 200, { ok: true }); }
  if ((mm = m(/^\/api\/projects\/(\d+)$/))) return send(res, 200, { project: db.getProject(Number(mm[1])), runs: db.listRuns(Number(mm[1])) });

  if ((mm = m(/^\/api\/runs\/(\d+)$/))) {
    const id = Number(mm[1]);
    if (req.method === 'DELETE') {
      if (pipeline.isRunning(id)) return send(res, 409, { error: 'Stop the run first.' });
      db.deleteRun(id);
      fs.rmSync(path.join(pipeline.RUNS_DIR, String(id)), { recursive: true, force: true });
      return send(res, 200, { ok: true });
    }
    const run = db.getRun(id);
    if (!run) return send(res, 404, { error: 'run not found' });
    return send(res, 200, { run, running: pipeline.isRunning(id), dashboard: db.getStage(id, 'dashboard'), stages: db.stageList(id),
      agents: db.listAgents(id).map(a => ({ ...a, output: undefined })), exports: db.listExports(id).map(x => ({ ...x, folder: path.dirname(x.file), file: path.basename(x.file) })), reportFolder: (() => { try { const v = report.runVersion(id); return { label: v.label, path: v.dir }; } catch { return null; } })(), statuses: db.findingStatuses(id), log: pipeline.logOf(id).slice(-200) });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/log$/))) {
    const id = Number(mm[1]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    // History first, flagged, then a marker: the page must not act on old
    // "stage done" / "run complete" events (that replay caused a reload loop).
    for (const l of pipeline.logOf(id).slice(-200)) res.write(`data: ${JSON.stringify({ ...l, replay: true })}\n\n`);
    if (!pipeline.isRunning(id)) { res.write(`data: ${JSON.stringify({ end: true })}\n\n`); return res.end(); }
    res.write(`data: ${JSON.stringify({ live: true })}\n\n`);
    const off = pipeline.subscribe(id, l => res.write(`data: ${JSON.stringify(l)}\n\n`));
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { off(); clearInterval(ping); });
    return;
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/stop$/)) && req.method === 'POST') return send(res, 200, { ok: pipeline.stop(Number(mm[1])) });
  if ((mm = m(/^\/api\/runs\/(\d+)\/resume$/)) && req.method === 'POST') {
    const id = Number(mm[1]);
    const restartFrom = (await readBody(req)).from;
    const order = ['resolve', 'collect', 'render', 'keywords', 'rankings', 'audits', 'portfolio', 'agents', 'strategy', 'workplan', 'dashboard'];
    if (restartFrom && !order.includes(restartFrom)) return send(res, 400, { error: `unknown stage "${restartFrom}"` });
    if (!db.getRun(id)) return send(res, 404, { error: 'run not found' });
    // Check, clear and start with no await in between, so nothing can start
    // this run after the check and no stage is wiped for a run that won't start.
    if (pipeline.isRunning(id)) return send(res, 409, { error: 'already running' });
    if (restartFrom) for (const s of order.slice(order.indexOf(restartFrom))) db.clearStage(id, s);
    pipeline.run(id, { resume: true }).catch(e => console.error(e));
    if (!pipeline.isRunning(id)) return send(res, 500, { error: 'The run did not start.' });
    return send(res, 200, { ok: true });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/findings$/))) return send(res, 200, findingsWithRemedies(Number(mm[1]), u.searchParams.get('audit')));
  if ((mm = m(/^\/api\/runs\/(\d+)\/findings\/([\w.]+)\/status$/)) && req.method === 'POST') {
    const b = await readBody(req);
    if (!['open', 'in_progress', 'done', 'wont_fix'].includes(b.status)) return send(res, 400, { error: 'bad status' });
    db.setFindingStatus(Number(mm[1]), mm[2], b.status); return send(res, 200, { ok: true });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/agents\/(\w+)$/))) return send(res, 200, db.getAgent(Number(mm[1]), mm[2]) || {});
  if ((mm = m(/^\/api\/runs\/(\d+)\/keywords$/))) {
    const id = Number(mm[1]);
    const u2 = db.getStage(id, 'keywords') || { rows: [] };
    const cls = u.searchParams.get('class'), cl = u.searchParams.get('cluster'), q = (u.searchParams.get('q') || '').toLowerCase();
    const rk = db.db.prepare("SELECT keyword, period, domain, position FROM rankings WHERE run_id = ?").all(id);
    const brand = (db.getRun(id) || {}).brief; const dom = brand ? C.hostOf(brand.url) : '';
    const pos = {};
    for (const r of rk) { const o = pos[r.keyword] || (pos[r.keyword] = {}); o[`${r.period}:${r.domain === dom ? 'brand' : r.domain}`] = r.position; }
    const tracked = new Set(((db.getStage(id, 'rankings') || {}).tracked) || []);
    // Why a keyword is or is not in share of voice — every row says which.
    const sovStatus = r => tracked.has(r.keyword) ? 'tracked'
      : r.offtopic ? 'off-topic' : r.branded ? 'your brand' : r.competitor_brand ? `competitor brand${r.brand_of ? ' (' + r.brand_of + ')' : ''}` : r.other_brand ? `other brand (${r.other_brand})`
      : r.offcategory ? `not the product (${r.offcategory})` : !(r.volume > 0) ? 'no measured volume' : /navigational/.test(r.intent || '') ? 'navigational' : 'below tracking cap';
    let rows = u2.rows.filter(r => (!cls || (cls === 'tracked' ? tracked.has(r.keyword) : (r.classes || []).includes(cls))) && (!cl || r.cluster === cl) && (!q || r.keyword.includes(q)));
    // On-topic demand first (tracked, then the rest by volume); context rows last.
    const rank = r => tracked.has(r.keyword) ? 0 : (r.offtopic || r.other_brand || r.offcategory) ? 2 : 1;
    rows.sort((a, b) => rank(a) - rank(b) || (b.volume || 0) - (a.volume || 0));
    const total = rows.length;
    rows = rows.slice(0, Number(u.searchParams.get('limit') || 500)).map(r => ({ keyword: r.keyword, classes: r.classes, cluster: r.cluster, volume: r.volume, impressions: r.impressions || null, kd: r.kd, cpc: r.cpc, intent: r.intent, trend: r.trend_yoy ?? r.trend, sources: r.sources, template: r.template, place: r.place, variants: r.variants || null, sov: sovStatus(r), tier_reason: r.tier_reason || null, pos: pos[r.keyword] || null }));
    return send(res, 200, { total, rows, templates: u2.templates || [], seeds: u2.seeds, coverage: u2.coverage || null });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/stage\/(\w+)$/))) return send(res, 200, db.getStage(Number(mm[1]), mm[2]) || {});
  // Accuracy invariants over the finished run (lib/validate.js) — pass/fail per check.
  if ((mm = m(/^\/api\/runs\/(\d+)\/validate$/))) {
    const id = Number(mm[1]), run = db.getRun(id);
    if (!run) return send(res, 404, { error: 'run not found' });
    const st = Object.fromEntries(validate.STAGES.map(s => [s, db.getStage(id, s) || {}]));
    return send(res, 200, { run_id: id, status: run.status, ...validate.check(st, { run }) });
  }
  // A report built to the user's request (planned by the strongest model, numbers from the audit).
  if ((mm = m(/^\/api\/runs\/(\d+)\/report-request$/)) && req.method === 'POST') {
    const b = await readBody(req);
    if (!String(b.text || '').trim() && !b.preset) return send(res, 400, { error: 'Describe the report you want, or pick a preset.' });
    try {
      const r = await report.exportRequested(Number(mm[1]), { text: b.text, preset: b.preset, from: b.from, to: b.to, formats: b.formats });
      const rows = db.listExports(Number(mm[1]));
      return send(res, 200, { ...r, files: r.files.map(f => { const row = rows.find(x => x.file === f.file); return { format: f.format, bytes: f.bytes, file: path.basename(f.file), url: row ? `/api/exports/file/${row.id}` : '' }; }) });
    } catch (e) { return send(res, 500, { error: e.message }); }
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/export$/)) && req.method === 'POST') {
    const b = await readBody(req);
    const r = await report.exportRun(Number(mm[1]), b.format, { redesign: !!b.redesign });
    const row = db.listExports(Number(mm[1])).find(x => x.file === r.file);
    return send(res, 200, { file: path.basename(r.file), bytes: r.bytes, design: r.design, version: r.version, folder: r.folder, url: row ? `/api/exports/file/${row.id}` : '' });
  }
  // Downloads by export id (the file lives in exports/<Brand>/<Vn_date>/).
  if ((mm = m(/^\/api\/exports\/file\/(\d+)$/))) {
    const row = db.db.prepare('SELECT * FROM exports WHERE id = ?').get(Number(mm[1]));
    if (!row || !fs.existsSync(row.file) || !(path.resolve(row.file).startsWith(path.resolve(report.reportsRoot())) || path.resolve(row.file).startsWith(path.resolve(report.EXPORTS)))) return send(res, 404, { error: 'file not found' });
    const types = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
    res.writeHead(200, { 'Content-Type': types[row.file.split('.').pop()] || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${path.basename(row.file)}"` });
    return fs.createReadStream(row.file).pipe(res);
  }
  // Open the run's report folder in Finder (local app only).
  if ((mm = m(/^\/api\/runs\/(\d+)\/reveal$/)) && req.method === 'POST') {
    const v = report.runVersion(Number(mm[1]));
    const dir = fs.existsSync(v.dir) ? v.dir : v.brandDir;
    fs.mkdirSync(dir, { recursive: true });
    require('child_process').execFile('open', [dir]);
    return send(res, 200, { ok: true, folder: dir });
  }
  if ((mm = m(/^\/api\/exports\/(\d+)\/(.+)$/))) {
    const f = path.join(report.EXPORTS, mm[1], path.basename(decodeURIComponent(mm[2])));
    if (!fs.existsSync(f)) return send(res, 404, { error: 'file not found' });
    const types = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
    res.writeHead(200, { 'Content-Type': types[f.split('.').pop()] || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${path.basename(f)}"` });
    return fs.createReadStream(f).pipe(res);
  }
  if (p === '/api/history/keyword') return send(res, 200, db.rankingHistory(String(u.searchParams.get('k') || '').toLowerCase(), String(u.searchParams.get('domain') || '')));

  if (p === '/api/settings' && req.method === 'POST') {
    const b = await readBody(req);
    const keyChanges = {}, opt = {};
    for (const [k, v] of Object.entries(b || {})) { if (keys.KEYS[k]) keyChanges[k] = v; else if (OPTION_KEYS.includes(k)) opt[k] = v; }
    const r = keys.save(keyChanges);
    if (!r.ok) return send(res, 400, { error: r.errors.join(' ') });
    for (const [k, v] of Object.entries(opt)) db.setSetting(k, v);
    if ('intel_hours' in opt) intel.schedule();
    // A new reports folder: move every existing report into it.
    if ('reports_dir' in opt) { try { report.migrateLegacy(); } catch (e) { return send(res, 400, { error: `Reports folder: ${e.message}` }); } }
    return send(res, 200, { ok: true, keys: keys.status(), options: options() });
  }
  // Reports library: brand folder → one version folder per run → its files.
  if (p === '/api/reports') {
    const vis = new Set(tenancy.visibleProjects(P));
    const rows = db.db.prepare('SELECT id, project_id, brief, period, mode, status, created_at FROM runs ORDER BY id').all().filter(r => vis.has(r.project_id));
    const ex = db.db.prepare('SELECT id, run_id, format, file, bytes, at FROM exports ORDER BY id DESC').all();
    const brands = new Map();
    for (const r of rows) {
      let v; try { v = report.runVersion(r.id); } catch { continue; }
      const files = ex.filter(x => x.run_id === r.id && fs.existsSync(x.file)).map(x => ({ id: x.id, format: x.format, file: path.basename(x.file), bytes: x.bytes, at: x.at }));
      const per = JSON.parse(r.period || '{}');
      const b = brands.get(v.brandDir) || brands.set(v.brandDir, { brand: v.brand, folder: v.brandDir, domain: (JSON.parse(r.brief || '{}').domain || ''), versions: [] }).get(v.brandDir);
      b.versions.push({ run_id: r.id, version: v.version, label: v.label, date: v.date, status: r.status, folder: v.dir, period: per.a && per.b ? `${per.a.from} → ${per.a.to} vs ${per.b.from} → ${per.b.to}` : per.date || '', files });
    }
    const list = [...brands.values()].map(b => ({ ...b, versions: b.versions.sort((x, y) => y.version - x.version) }));
    return send(res, 200, { root: report.reportsRoot(), brands: list });
  }
  if (p === '/api/reports/reveal' && req.method === 'POST') {
    const b = await readBody(req);
    const root = path.resolve(report.reportsRoot());
    const dir = path.resolve(b.folder || root);
    if (!dir.startsWith(root)) return send(res, 400, { error: 'outside the reports folder' });
    fs.mkdirSync(dir, { recursive: true });
    require('child_process').execFile('open', [dir]);
    return send(res, 200, { ok: true, folder: dir });
  }
  if (p === '/api/settings/import-siblings' && req.method === 'POST') return send(res, 200, await importSiblings());
  if (p === '/api/connectors/test') { lastTest = await C.testAll(u.searchParams.get('only') || undefined); return send(res, 200, lastTest); }
  if (p === '/api/models' && req.method === 'POST') {
    const b = await readBody(req);
    try { for (const [agent, id] of Object.entries(b || {})) if (models.AGENTS[agent]) models.choose(agent, id); } catch (e) { return send(res, 400, { error: e.message }); }
    return send(res, 200, { assignment: publicAssignment() });
  }
  if (p === '/api/models/refresh' && req.method === 'POST') return send(res, 200, { ok: true, assignment: publicAssignment() });
  if (p === '/api/models') return send(res, 200, { assignment: publicAssignment(), options: Object.fromEntries(Object.keys(models.AGENTS).map(k => [k, models.options(k)])) });

  // ---- AI engine (GPU manager) ----
  if (p === '/api/engine') return send(res, 200, engine.publicView(userOf(req)));
  if (p === '/api/engine/lease' && req.method === 'POST') { const b = await readBody(req); const id = engine.acquire({ holder: 'ui', kind: String(b.kind || 'feature').slice(0, 30), user: userOf(req) }); if (b.wake) engine.wake('AI feature opened').catch(() => {}); return send(res, 200, { lease: id, engine: engine.publicView(userOf(req)) }); }
  if (p === '/api/engine/heartbeat' && req.method === 'POST') { const b = await readBody(req); return send(res, 200, { ok: engine.heartbeat(String(b.lease || '')), engine: engine.publicView(userOf(req)) }); }
  if (p === '/api/engine/release' && req.method === 'POST') { const b = await readBody(req); return send(res, 200, { ok: engine.release(String(b.lease || ''), 'user released'), engine: engine.publicView(userOf(req)) }); }
  if (p === '/api/engine/stop' && req.method === 'POST') { const n = engine.releaseUser(userOf(req)); return send(res, 200, { released: n, engine: engine.publicView(userOf(req)) }); }
  if (p === '/api/engine/confirm' && req.method === 'POST') { engine.confirmSession(); return send(res, 200, engine.publicView(userOf(req))); }
  if (p === '/api/engine/wake' && req.method === 'POST') { engine.wake('woken from settings').catch(() => {}); return send(res, 200, engine.publicView(userOf(req))); }
  if (p === '/api/engine/admin') return sendAdmin(res, engine.adminView());
  // One real AI call through the configured engine (admin): proves the GPU works and times it.
  if (p === '/api/engine/test' && req.method === 'POST') {
    const t0 = Date.now();
    try {
      const r = await require('./lib/llm').runAgent('intent', models.one('intent'), 'You classify search keywords. JSON only.',
        'Classify the intent of ["best electric scooter in india","komaki xgt price","how to charge an ev scooter"] as {"items":[{"keyword":"...","intent":"informational|commercial|transactional|navigational"}]}', { maxTokens: 300, temperature: 0, fresh: true, timeoutMs: 40 * 60e3 });
      return sendAdmin(res, { ok: true, seconds: Math.round((Date.now() - t0) / 1000), reply: r.data, ran_on: r.model, queue_ms: r.queue_ms, exec_ms: r.exec_ms, usage: r.usage });
    } catch (e) { return send(res, 500, { ok: false, seconds: Math.round((Date.now() - t0) / 1000), error: e.message }); }
  }
  // Recreate the RunPod endpoint with RunPod's model cache (admin). The model is cached on
  // RunPod's hosts: download time is never billed and warm starts take seconds. Uses the
  // official runpodctl (engine/bin) with the saved key passed via the environment only.
  if (p === '/api/engine/runpod/cache-model' && req.method === 'POST') {
    const b = await readBody(req), rk = keys.get('runpod_key');
    if (!rk) return send(res, 400, { error: 'Add the RunPod API key first' });
    const bin = path.join(__dirname, 'engine', 'bin', 'runpodctl');
    const tpl = db.getSetting('engine_runpod_template'), oldId = db.getSetting('engine_runpod_endpoint_id');
    const weights = String(b.weights || 'Qwen/Qwen3.8-27B-FP8');
    if (!tpl) return send(res, 400, { error: 'No RunPod template recorded — run the RunPod setup first' });
    const args = ['serverless', 'create', '--name', String(b.name || 'seoaudit-ai-engine-cached'), '--template-id', tpl, '--gpu-id', String(b.gpu_id || 'NVIDIA L40S'),
      '--model-reference', `https://huggingface.co/${weights}:main`, '--workers-min', '0', '--workers-max', '1', '--idle-timeout', String(b.idle_s || 5),
      '--execution-timeout', '1800', '--scale-by', 'delay', '--scale-threshold', '4', '--flash-boot', '-o', 'json'];
    const out = await new Promise(resolve => require('child_process').execFile(bin, args, { env: { ...process.env, RUNPOD_API_KEY: rk }, timeout: 180000 }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) })));
    let j = null; try { j = JSON.parse(out.stdout); } catch { /* not json */ }
    const newId = j && (j.id || (j.endpoint && j.endpoint.id));
    if (!newId) return send(res, 400, { error: `runpodctl: ${(out.stderr || out.stdout || (out.err && out.err.message) || '').slice(0, 400)}` });
    // Allow the same 48 GB pool as before (more availability), then switch the app over.
    try { await fetch(`https://rest.runpod.io/v1/endpoints/${newId}`, { method: 'PATCH', headers: { Authorization: `Bearer ${rk}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ gpuTypeIds: ['NVIDIA L40S', 'NVIDIA RTX 6000 Ada Generation', 'NVIDIA A40', 'NVIDIA RTX A6000'] }), signal: AbortSignal.timeout(20000) }); } catch { /* keep the single pool */ }
    db.setSetting('engine_runpod_endpoint_id', newId);
    let deleted = false;
    if (oldId && oldId !== newId && b.delete_old !== false) {
      try { const d = await fetch(`https://rest.runpod.io/v1/endpoints/${oldId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${rk}` }, signal: AbortSignal.timeout(20000) }); deleted = d.ok; } catch { deleted = false; }
    }
    tenancy.log(P, 'engine.runpod.cache-model', `endpoint:${newId}`, { old: oldId, deleted, weights });
    return sendAdmin(res, { ok: true, endpoint_id: newId, old_endpoint: oldId, old_deleted: deleted, model_reference: `https://huggingface.co/${weights}:main`, created: j });
  }
  // One-click RunPod setup (admin): optionally stop a pod, create the vLLM template and a
  // scale-to-zero serverless endpoint with the saved key, then connect SEOAudit++ to it.
  if (p === '/api/engine/runpod/setup' && req.method === 'POST') {
    const b = await readBody(req), rk = keys.get('runpod_key');
    if (!rk) return send(res, 400, { error: 'Add the RunPod API key first' });
    const H = { Authorization: `Bearer ${rk}`, 'Content-Type': 'application/json' };
    const call = async (method, path, body) => { const r = await fetch('https://rest.runpod.io/v1' + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ } if (!r.ok) throw new Error(`RunPod ${method} ${path}: ${r.status} ${t.slice(0, 300)}`); return j; };
    const steps = [];
    try {
      if (b.stop_pod_id) { await call('POST', `/pods/${encodeURIComponent(b.stop_pod_id)}/stop`); steps.push(`stopped pod ${b.stop_pod_id}`); }
      const weights = String(b.weights || 'Qwen/Qwen3.8-27B-FP8'), served = String(b.model || 'Qwen/Qwen3.8-27B');
      const tpl = await call('POST', '/templates', { name: `seoaudit-vllm-${Date.now().toString(36)}`, imageName: String(b.image || 'runpod/worker-v1-vllm:v2.30.1'), isServerless: true, containerDiskInGb: Number(b.disk_gb || 80),
        env: { MODEL_NAME: weights, OPENAI_SERVED_MODEL_NAME_OVERRIDE: served, MAX_MODEL_LEN: String(b.max_model_len || 32768), GPU_MEMORY_UTILIZATION: '0.92', MAX_NUM_SEQS: '8', ...(b.env || {}) } });
      steps.push(`template ${tpl.id}`);
      const ep = await call('POST', '/endpoints', { name: String(b.name || 'seoaudit-ai-engine'), templateId: tpl.id, gpuTypeIds: b.gpu_ids || ['NVIDIA L40S', 'NVIDIA RTX 6000 Ada Generation', 'NVIDIA A40', 'NVIDIA RTX A6000'], gpuCount: 1,
        workersMin: 0, workersMax: 1, idleTimeout: Number(b.idle_s || 5), scalerType: 'QUEUE_DELAY', scalerValue: 4, executionTimeoutMs: 1800000, flashboot: true });
      steps.push(`endpoint ${ep.id}`);
      for (const [k, v] of Object.entries({ engine_provider: 'runpod', engine_runpod_endpoint_id: ep.id, engine_runpod_model: served, engine_runpod_idle_s: String(b.idle_s || 5), engine_runpod_ctx: String(b.max_model_len || 32768), engine_runpod_template: tpl.id })) db.setSetting(k, v);
      tenancy.log(P, 'engine.runpod.setup', `endpoint:${ep.id}`, { steps });
      return sendAdmin(res, { ok: true, steps, endpoint_id: ep.id, template_id: tpl.id, engine: engine.adminView() });
    } catch (e) { return send(res, 400, { error: e.message, steps }); }
  }
  // Read-only lookup of the GPU endpoints the saved provider keys can see (admin only).
  if (p === '/api/engine/discover') {
    const out = { runpod: null };
    const rk = keys.get('runpod_key');
    if (rk) {
      try {
        const r = await fetch('https://rest.runpod.io/v1/endpoints', { headers: { Authorization: `Bearer ${rk}` }, signal: AbortSignal.timeout(20000) });
        const j = await r.json().catch(() => null);
        out.runpod = r.ok ? { ok: true, endpoints: (Array.isArray(j) ? j : (j && j.endpoints) || []).map(e => ({ id: e.id, name: e.name, workersMin: e.workersMin, workersMax: e.workersMax, idleTimeout: e.idleTimeout, gpuTypeIds: e.gpuTypeIds, template: e.template && { name: e.template.name, imageName: e.template.imageName, env: Object.fromEntries(Object.entries(e.template.env || {}).filter(([k]) => /MODEL|MAX_MODEL_LEN|QUANT|DTYPE/i.test(k))) } })) }
          : { ok: false, status: r.status, error: (j && (j.error || j.message)) || `HTTP ${r.status}` };
      } catch (e) { out.runpod = { ok: false, error: e.message }; }
    }
      try {
        const pr = await fetch('https://rest.runpod.io/v1/pods', { headers: { Authorization: `Bearer ${rk}` }, signal: AbortSignal.timeout(20000) });
        const pj = await pr.json().catch(() => null);
        if (out.runpod) out.runpod.pods = pr.ok ? (Array.isArray(pj) ? pj : []).map(p => ({ id: p.id, name: p.name, status: p.desiredStatus, gpu: p.machine && p.machine.gpuTypeId || p.gpuTypeId || (p.gpu && p.gpu.id), gpuCount: p.gpuCount, costPerHr: p.costPerHr, image: p.imageName, createdAt: p.createdAt, lastStartedAt: p.lastStartedAt })) : { error: `HTTP ${pr.status}` };
      } catch (e) { if (out.runpod) out.runpod.pods = { error: e.message }; }
      try {
        const g = await fetch('https://api.runpod.io/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rk}` }, body: JSON.stringify({ query: '{ myself { clientBalance currentSpendPerHr spendLimit } }' }), signal: AbortSignal.timeout(20000) });
        const gj = await g.json().catch(() => ({}));
        if (out.runpod) out.runpod.account = (gj.data && gj.data.myself) || { error: (gj.errors && gj.errors[0] && gj.errors[0].message) || `HTTP ${g.status}` };
      } catch (e) { if (out.runpod) out.runpod.account = { error: e.message }; }
    return sendAdmin(res, out);
  }

  if (p === '/api/engine/batch' && req.method === 'POST') return send(res, 200, await engine.runBatch('run now from settings'));
  if (p === '/api/engine/settings' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.e2e_tir_token) { db.setSetting('e2e_tir_token', String(b.e2e_tir_token).trim()); tenancy.log(P, 'engine.token', 'e2e', {}); delete b.e2e_tir_token; }
    const OK = ['engine_runpod_workers', 'engine_draft_max_tokens', 'review_model', 'review_mode', 'engine_runpod_phase_idle_s', 'engine_runpod_parallel', 'engine_endpoints', 'engine_role_fast', 'engine_role_analyst', 'engine_role_strategist', 'parity_enforce', 'engine_max_out_cloud', 'engine_fallback_provider', 'engine_runpod_endpoint_id', 'engine_runpod_model', 'engine_runpod_idle_s', 'engine_runpod_ctx', 'engine_e2e_billing', 'engine_gpu_speedup', 'fx_usd_inr', 'engine_wake_on_login', 'engine_provider', 'engine_e2e_url', 'engine_e2e_model', 'engine_e2e_idle_s', 'engine_e2e_coldstart_s', 'engine_e2e_ctx', 'engine_rate_e2e', 'engine_idle_min', 'engine_max_session_h', 'engine_cap_daily_usd', 'engine_cap_monthly_usd', 'engine_batch_hour_ist', 'engine_rate_local', 'engine_rate_runpod', 'engine_rate_remote',
      'engine_remote_url', 'engine_parallel', 'engine_max_out', ...Object.values(engine.ROLES).map(r => r.setting), ...Object.keys(engine.ROLES).map(k => `engine_ctx_${k}`)];
    if (b.engine_endpoints) { try { const L = JSON.parse(b.engine_endpoints); if (!Array.isArray(L) || L.some(e => !e.id || !e.provider)) throw new Error(); } catch { return send(res, 400, { error: 'GPU layout must be a JSON list of endpoints with id and provider' }); } }
    for (const [k, v] of Object.entries(b || {})) if (OK.includes(k)) db.setSetting(k, String(v));
    tenancy.log(P, 'engine.settings', '', Object.keys(b || {}));
    return sendAdmin(res, engine.adminView());
  }
  // ---- monitoring, alerts, tasks ----
  if ((mm = m(/^\/api\/projects\/(\d+)\/alerts$/))) return send(res, 200, { alerts: monitor.alerts(Number(mm[1]), { status: u.searchParams.get('status') || undefined }), stats: monitor.alertStats(Number(mm[1])) });
  if ((mm = m(/^\/api\/alerts\/(\d+)$/)) && req.method === 'POST') { const b = await readBody(req); monitor.setAlert(Number(mm[1]), String(b.status || 'acknowledged')); return send(res, 200, { ok: true }); }
  if ((mm = m(/^\/api\/alerts\/(\d+)\/explain$/)) && req.method === 'POST') { await monitor.explainAlert({ id: Number(mm[1]) }); return send(res, 200, { ok: true }); }
  if ((mm = m(/^\/api\/projects\/(\d+)\/monitor$/))) {
    const pid = Number(mm[1]);
    if (req.method === 'POST') { const b = await readBody(req); if (b.url) return send(res, 200, { urls: monitor.addMonitor(pid, String(b.url)) }); if (b.remove) { monitor.removeMonitor(pid, Number(b.remove)); return send(res, 200, { urls: monitor.monitored(pid) }); } if (b.check) return send(res, 200, await monitor.checkProject(pid, { force: true })); }
    if (!monitor.monitored(pid).length) monitor.seedFromRun(pid);
    return send(res, 200, { urls: monitor.monitored(pid) });
  }
  if ((mm = m(/^\/api\/projects\/(\d+)\/tasks$/))) return send(res, 200, { tasks: monitor.tasks(Number(mm[1])) });
  if ((mm = m(/^\/api\/tasks\/(\d+)$/)) && req.method === 'POST') { const b = await readBody(req); return send(res, 200, { task: monitor.setTask(Number(mm[1]), b) }); }
  if ((mm = m(/^\/api\/tasks\/(\d+)\/verify$/)) && req.method === 'POST') return send(res, 200, await monitor.verifyTask(Number(mm[1])));
  // ---- auth, organisations, public API tokens ----
  if (p === '/api/branding') { const Pb = tenancy.principal(req); return send(res, 200, { branding: tenancy.brandingFor(Pb), auth: tenancy.authOn(), signed_in: !!Pb }); }
  if (p === '/api/auth/login' && req.method === 'POST') {
    const b = await readBody(req);
    try { const t = tenancy.login(b.email, b.password, req.socket.remoteAddress); res.setHeader('Set-Cookie', `sa_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${14 * 86400}`); return send(res, 200, { ok: true }); }
    catch (e) { return send(res, 401, { error: e.message }); }
  }
  if (p === '/api/auth/logout' && req.method === 'POST') { tenancy.logout(tenancy.cookieOf(req, 'sa_session')); res.setHeader('Set-Cookie', 'sa_session=; HttpOnly; Path=/; Max-Age=0'); return send(res, 200, { ok: true }); }
  if (p === '/api/me') return send(res, 200, { user_id: P.user_id, kind: P.kind, orgs: tenancy.orgs(P), admin: tenancy.isAdmin(P), auth: tenancy.authOn(), branding: tenancy.brandingFor(P) });
  if ((mm = m(/^\/api\/orgs\/(\d+)\/branding$/)) && req.method === 'POST') { try { return send(res, 200, { branding: tenancy.setBranding(P, Number(mm[1]), await readBody(req)) }); } catch (e) { return send(res, 403, { error: e.message }); } }
  if ((mm = m(/^\/api\/orgs\/(\d+)\/members$/))) {
    const oid = Number(mm[1]); if (!['owner', 'admin'].includes(tenancy.roleIn(P, oid))) return send(res, 403, { error: 'Admins only' });
    if (req.method === 'POST') { const b = await readBody(req); try { tenancy.createUser({ ...b, orgId: oid }, P); } catch (e) { return send(res, 400, { error: e.message }); } }
    return send(res, 200, { members: tenancy.members(oid) });
  }
  if ((mm = m(/^\/api\/orgs\/(\d+)\/tokens$/))) {
    const oid = Number(mm[1]);
    if (req.method === 'POST') { const b = await readBody(req); if (b.revoke) { tenancy.revokeToken(P, Number(b.revoke)); return send(res, 200, { tokens: tenancy.tokens(oid) }); } return send(res, 200, { token: tenancy.createToken(P, oid, b.label), note: 'Shown once — store it now.', tokens: tenancy.tokens(oid) }); }
    return send(res, 200, { tokens: tenancy.tokens(oid) });
  }
  if ((mm = m(/^\/api\/orgs\/(\d+)\/audit$/))) return send(res, 200, { log: tenancy.auditLog(Number(mm[1])) });
  if (p === '/api/auth/mode' && req.method === 'POST') {
    if (!tenancy.isAdmin(P)) return send(res, 403, { error: 'Admins only' });
    const b = await readBody(req);
    if (b.mode === 'on' && !db.db.prepare("SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.role = 'owner' AND u.pass IS NOT NULL").get()) return send(res, 400, { error: 'Create an owner with a password before turning sign-in on.' });
    db.setSetting('auth_mode', b.mode === 'on' ? 'on' : 'off'); tenancy.log(P, 'auth.mode', '', { mode: b.mode }); return send(res, 200, { auth: tenancy.authOn() });
  }

  // ---- logs, AI visibility, content, internal links, first-party, evals ----
  if ((mm = m(/^\/api\/projects\/(\d+)\/logs$/))) {
    const pid = Number(mm[1]);
    if (req.method === 'POST') {
      // Raw upload (text/plain, up to 200 MB) — not JSON.
      const chunks = []; let size = 0;
      await new Promise((ok, bad) => { req.on('data', d => { size += d.length; if (size > 200e6) { req.destroy(); bad(new Error('log file over 200 MB — split it')); } else chunks.push(d); }); req.on('end', ok); req.on('error', bad); });
      let text = Buffer.concat(chunks); if (text[0] === 0x1f && text[1] === 0x8b) text = require('zlib').gunzipSync(text);
      return send(res, 200, await logs.ingestLog(pid, text.toString('utf8'), String(u.searchParams.get('name') || 'upload')));
    }
    return send(res, 200, logs.report(pid, { days: Number(u.searchParams.get('days') || 30) }));
  }
  if ((mm = m(/^\/api\/projects\/(\d+)\/aivis$/))) {
    const pid = Number(mm[1]);
    if (req.method === 'POST') {
      const b = await readBody(req);
      if (b.prompt) { aivis.addPrompt(pid, b.prompt); return send(res, 200, { prompts: aivis.prompts(pid) }); }
      if (b.remove) { aivis.removePrompt(pid, Number(b.remove)); return send(res, 200, { prompts: aivis.prompts(pid) }); }
      if (b.seed) return send(res, 200, { prompts: aivis.seedPrompts(pid) });
      if (b.aggregate) return send(res, 200, { aggregate: await aivis.aggregate(pid) });
      return send(res, 200, await aivis.sample(pid, { samples: Math.min(5, Number(b.samples) || 3), engines: (b.engines || Object.keys(aivis.ENGINES)).filter(e => aivis.ENGINES[e]), budgetUsd: b.budget_usd != null ? Number(b.budget_usd) : undefined }));
    }
    return send(res, 200, { ...aivis.report(pid), prompt_list: aivis.prompts(pid) });
  }
  if ((mm = m(/^\/api\/projects\/(\d+)\/content$/))) {
    const pid = Number(mm[1]);
    if (req.method === 'POST') { const b = await readBody(req); return send(res, 200, { item: await content.createBrief(pid, b.keyword) }); }
    return send(res, 200, { items: content.list(pid) });
  }
  if ((mm = m(/^\/api\/content\/(\d+)$/))) {
    if (req.method === 'POST') { const b = await readBody(req); return send(res, 200, { item: content.edit(Number(mm[1]), String(b.markdown || '')) }); }
    return send(res, 200, { item: content.get(Number(mm[1])) });
  }
  if ((mm = m(/^\/api\/content\/(\d+)\/(outline|draft|final|review|export)$/)) && req.method === 'POST') {
    const id = Number(mm[1]), b = await readBody(req);
    try {
      if (mm[2] === 'outline') return send(res, 200, { item: await content.outline(id) });
      if (mm[2] === 'draft') return send(res, 200, { item: await content.draft(id) });
      if (mm[2] === 'final') return send(res, 200, { item: await content.finalise(id) });
      if (mm[2] === 'review') { const it = content.review(id, { decision: b.decision, reviewer: String(P.user_id), note: b.note || '' }); tenancy.log(P, 'content.review', `content:${id}`, { decision: b.decision }); return send(res, 200, { item: it }); }
      const ex = content.exportable(id); tenancy.log(P, 'content.export', `content:${id}`, {}); return send(res, 200, ex);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if ((mm = m(/^\/api\/projects\/(\d+)\/links$/))) { try { return send(res, 200, await content.linkSuggestions(Number(mm[1]))); } catch (e) { return send(res, 400, { error: e.message }); } }
  if ((mm = m(/^\/api\/projects\/(\d+)\/bing$/))) { const pr = db.getProject(Number(mm[1])); try { return send(res, 200, await firstparty.bingFor(C.hostOf(pr.url))); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
  if ((mm = m(/^\/api\/projects\/(\d+)\/indexnow$/)) && req.method === 'POST') { const pr = db.getProject(Number(mm[1])); const b = await readBody(req); try { return send(res, 200, await firstparty.indexNow(C.hostOf(pr.url), [].concat(b.urls || []))); } catch (e) { return send(res, 400, { error: e.message }); } }
  if ((mm = m(/^\/api\/projects\/(\d+)\/crux$/))) { try { return send(res, 200, await firstparty.cruxForProject(Number(mm[1]))); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
  if ((mm = m(/^\/api\/projects\/(\d+)\/local$/))) return send(res, 200, { local_pack: firstparty.localPack(Number(mm[1])), gbp: await firstparty.gbp() });
  if ((mm = m(/^\/api\/projects\/(\d+)\/schedules$/))) {
    const pid = Number(mm[1]);
    if (req.method === 'POST') { const b = await readBody(req); if (b.remove) schedules.remove(pid, Number(b.remove)); else if (b.run) { const sc = db.db.prepare('SELECT * FROM report_schedule WHERE id = ? AND project_id = ?').get(Number(b.run), pid); if (!sc) return send(res, 404, { error: 'Not found' }); return send(res, 200, await schedules.runOne(sc)); } else schedules.create(pid, b); tenancy.log(P, 'report.schedule', `project:${pid}`, b); }
    return send(res, 200, { schedules: schedules.list(pid) });
  }
  if ((mm = m(/^\/api\/projects\/(\d+)\/changes$/))) return send(res, 200, accuracy.crawlChanges(Number(mm[1])));
  if (p === '/api/accuracy') return send(res, 200, accuracy.dashboard());
  if (p === '/api/parity' && req.method === 'POST') { const b = await readBody(req); try { return send(res, 200, await parity.run(Number(b.run_id), Number(b.seopp_run_id), { agents: b.agents })); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/parity') return send(res, 200, { history: parity.history() });
  if (p === '/api/evals' && req.method === 'POST') { const b = await readBody(req); try { return send(res, 200, await evals.run(String(b.capability || 'intent'))); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/evals') return send(res, 200, { history: evals.history(u.searchParams.get('capability') || undefined), gated: evals.gated(), targets: evals.TARGET });
  if ((mm = m(/^\/api\/projects\/(\d+)\/export-data$/))) {
    // Data export: everything stored for the brand, as JSON (numbers with their provenance).
    const pid = Number(mm[1]), pr = db.getProject(pid), runs = db.listRuns(pid);
    const run = runs.find(r => r.status === 'done');
    const out = { exported_at: new Date().toISOString(), brand: pr.brand, domain: C.hostOf(pr.url), runs: runs.map(r => ({ id: r.id, status: r.status, period: r.period, finished_at: r.finished_at, health: r.health })),
      latest_run: run ? run.id : null,
      findings: run ? db.db.prepare('SELECT id, audit, severity, title, affected, urls FROM findings WHERE run_id = ?').all(run.id) : [],
      keywords: run ? db.db.prepare('SELECT * FROM keywords WHERE run_id = ?').all(run.id) : [],
      rankings: run ? db.db.prepare('SELECT * FROM rankings WHERE run_id = ?').all(run.id) : [],
      sov: run ? db.db.prepare('SELECT * FROM sov WHERE run_id = ?').all(run.id) : [],
      alerts: monitor.alerts(pid), tasks: monitor.tasks(pid),
      provenance: run ? db.db.prepare('SELECT id, at, source, endpoint, params_hash, status, cost_usd, raw_uri FROM ingestion_run WHERE run_id = ?').all(run.id) : [] };
    tenancy.log(P, 'data.export', `project:${pid}`, {});
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${pr.brand.replace(/[^a-z0-9]+/gi, '-')}-data.json"` });
    return res.end(engine.scrub(JSON.stringify(out)));
  }
  if (p === '/api/projects') return send(res, 200, { projects: db.listProjects().filter(x => tenancy.canSee(P, x.id)) });
  // ---- provenance & usage ----
  if ((mm = m(/^\/api\/runs\/(\d+)\/provenance$/))) return send(res, 200, store.provenanceSummary(Number(mm[1])));
  if (p === '/api/ingestion') return send(res, 200, { runs: store.ingestion(Number(u.searchParams.get('limit') || 100), u.searchParams.get('source') || undefined) });
  if ((mm = m(/^\/api\/ingestion\/(\d+)\/raw$/))) {
    const row = db.db.prepare('SELECT * FROM ingestion_run WHERE id = ?').get(Number(mm[1]));
    if (!row || !row.raw_uri) return send(res, 404, { error: 'no stored payload' });
    return send(res, 200, { run: row, payload: store.readRaw(row.raw_uri) });
  }
  if (p === '/api/usage') return send(res, 200, { rows: store.usage({ from: Number(u.searchParams.get('from') || Date.now() - 30 * 864e5) }) });
  if (p === '/api/intel' ) return send(res, 200, { status: intel.status(), items: intel.list({ category: u.searchParams.get('category') || '', q: u.searchParams.get('q') || '', limit: Number(u.searchParams.get('limit') || 60), algo: u.searchParams.get('algo') === '1', audits: (u.searchParams.get('audits') || '').split(',').filter(Boolean) }) });
  if (p === '/api/intel/refresh' && req.method === 'POST') { intel.refresh({ reason: 'manual' }).catch(() => {}); return send(res, 200, { ok: true, status: intel.status() }); }
  if (p === '/api/intel/status') return send(res, 200, intel.status());
  if (p === '/api/assist/volume-sample' && req.method === 'POST') {
    // Diagnostics: raw Keyword Planner rows for a few keywords (field names + values).
    const b = await readBody(req);
    const rows = await C.kp.raw({ mode: b.mode || 'metrics', keywords: (b.keywords || []).slice(0, 10), domain: b.domain, maxDomainKeywords: 20, maxIdeas: 20, country: b.country || 'in' });
    return send(res, 200, { count: (rows || []).length, sample: (rows || []).slice(0, 3), parsed: (rows || []).slice(0, 5).map(C.kpRow) });
  }
  if (p === '/api/assist/serp-raw' && req.method === 'POST') {
    // Diagnostics: every item type DataForSEO returns for a query, with domain and rank.
    const b = await readBody(req);
    const loc = C.locale(b.geo || 'India');
    const r = await C.dfs.serpRaw(b.keyword, loc.code, 'en', b.depth || 20, b.device || 'mobile', b.location || '');
    return send(res, 200, r);
  }
  if (p === '/api/assist/brandscan' && req.method === 'POST') {
    const b = await readBody(req); const notes = [];
    const rows = (b.keywords || []).map(k => ({ keyword: K.norm(k), tier: 1 }));
    await K.brandModelScan(rows, b.project || {}, notes, () => {});
    return send(res, 200, { rows: rows.map(r => ({ k: r.keyword, other: r.other_brand || null, comp: r.brand_of || (r.competitor_brand ? true : null), off: r.offcategory || null, own: r.branded || null })), notes });
  }
  if (p === '/api/tracker') return send(res, 200, { ...require('./lib/tracker').status(), days: db.db.prepare("SELECT COUNT(DISTINCT day) n, MIN(day) first, MAX(day) last, COUNT(*) rows FROM rank_history").get() });
  if (p === '/api/tracker/run' && req.method === 'POST') { require('./lib/tracker').tick().catch(e => console.error('tracker', e.message)); return send(res, 200, { ok: true, started: true }); }
  if (p === '/api/assist/rankcheck' && req.method === 'POST') {
    const b = await readBody(req); const loc = C.locale(b.geo || 'India');
    try { return send(res, 200, await require('./lib/portfolio').liveRanks(b.keywords || [], { domain: b.domain, names: b.names || [], competitors: b.competitors || [], loc: loc.code, iso2: loc.iso2, engine: b.engine || 'auto', seleniumMax: b.seleniumMax ?? 3, dir: path.join(require('./db').DATA_DIR, 'diag') })); } catch (e) { return send(res, 200, { error: e.message }); }
  }
  if (p === '/api/assist/gsc-count' && req.method === 'POST') {
    const b = await readBody(req); const t0 = Date.now();
    const r = await C.gsc.range(b.accounts, b.from, b.to, b.dims || 'query');
    const qs = new Set((r.rows || []).map(x => String(x.query || '').toLowerCase()));
    return send(res, 200, { ok: r.ok, error: r.error, rows: (r.rows || []).length, distinct_queries: qs.size, ms: Date.now() - t0 });
  }
  if (p === '/api/assist/serp-parity' && req.method === 'POST') {
    // Same keyword, same request, shaped by Node (old path) and by the Python module (new path).
    const b = await readBody(req); const loc = C.locale(b.geo || 'India'); const S = require('./lib/serp');
    const out = [];
    for (const k of b.keywords || []) {
      const jobs = [{ keyword: k, device: b.device || 'mobile', depth: 20, ...(b.city ? { location_name: b.city } : {}) }];
      const [py] = await S.live(jobs, { loc: loc.code });
      // Node's shaper on the very same raw page the Python module fetched and cached.
      let node = null;
      try { const cache = JSON.parse(fs.readFileSync(S.LIVE_CACHE, 'utf8')); const e = cache[S.jobKey(jobs[0], loc.code, 'en')]; if (e) node = C.shapeSerp(k, e.v, 'dfs:serp'); } catch { /* none */ }
      const sig = x => x ? JSON.stringify({ o: x.organic.map(o => [o.pos, o.abs, o.vpos, o.domain]), e: x.elements.map(e => [e.pos, e.type, e.domain || '', (e.sellers || []).length]), f: x.features.slice().sort(), paa: x.paa.length }) : null;
      out.push({ keyword: k, same: sig(py) === sig(node), py_organic: py && py.organic ? py.organic.length : null, node_organic: node ? node.organic.length : null, py_first: py && py.elements ? py.elements.slice(0, 4).map(e => e.type + ':' + (e.domain || '')) : py, node_first: node ? node.elements.slice(0, 4).map(e => e.type + ':' + (e.domain || '')) : null });
    }
    return send(res, 200, out);
  }
  if (p === '/api/assist/trends' && req.method === 'POST') {
    const b = await readBody(req); const loc = C.locale(b.geo || 'India');
    try { return send(res, 200, await C.dfs.trendsRising(b.keywords || [], loc.code, 'en')); } catch (e) { return send(res, 200, { error: e.message }); }
  }
  if (p === '/api/assist/volume-check' && req.method === 'POST') {
    const b = await readBody(req); const loc = C.locale(b.geo || 'India');
    try { return send(res, 200, await C.dfs.searchVolume(b.keywords || [], loc.code, 'en')); } catch (e) { return send(res, 200, { error: e.message }); }
  }
  if (p === '/api/assist/historical' && req.method === 'POST') {
    const b = await readBody(req); const loc = C.locale(b.geo || 'India');
    if (b.raw) return send(res, 200, await C.dfs.historicalRaw(b.keyword, loc.code, 'en', b.from, b.to));
    const snaps = await C.dfs.historicalSerps(b.keyword, loc.code, 'en', b.from, b.to);
    return send(res, 200, snaps.map(x => ({ date: x.date, organic: x.serp.organic.length, top: x.serp.organic.slice(0, 5).map(o => o.domain), elements: (x.serp.elements || []).slice(0, 12).map(e => `${e.pos}:${e.type}${e.sellers ? '[' + e.sellers.join('|') + ']' : e.domain ? '(' + e.domain + ')' : ''}`) })));
  }
  if (p === '/api/assist/ranked-for' && req.method === 'POST') {
    const b = await readBody(req); const loc = C.locale(b.geo || 'India');
    return send(res, 200, await C.dfs.rankedFor(b.domain, b.keywords || [], loc.code, 'en'));
  }
  if (p === '/api/windsor/accounts') {
    const [g, a] = await Promise.all([C.gsc.accounts(), C.ga4.accounts()]);
    return send(res, 200, { searchconsole: g, googleanalytics4: a });
  }
  if (p === '/api/cache' && req.method === 'DELETE') { db.cacheClear(); return send(res, 200, { ok: true }); }
  if (p === '/api/cache') return send(res, 200, db.cacheStats());

  return send(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (u.pathname.startsWith('/api/')) return await api(req, res, u);
    if (u.pathname === '/oauth/google/callback') {
      // Google returns here after the sign-in; the result is shown on the Settings page.
      let to = '/#/settings?google=ok';
      try { const r = await require('./lib/google').callback(u.searchParams); to = `/#/settings?google=ok&email=${encodeURIComponent(r.email)}${r.missing.length ? `&missing=${encodeURIComponent(r.missing.join(', '))}` : ''}`; }
      catch (e) { to = `/#/settings?google=error&msg=${encodeURIComponent(e.message)}`; }
      res.writeHead(302, { Location: to }); return res.end();
    }
    let f = path.normalize(path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (!res.headersSent) send(res, 400, { error: e.message });
    else res.end();
  }
});

function start() {
  try { require('./lib/tracker').schedule(); } catch (e) { console.error('tracker schedule:', e.message); }
  try { const mv = report.migrateLegacy(); if (mv) console.log(`Moved ${mv} reports into exports/<Brand>/<Version_date>/`); } catch (e) { console.error('report migration:', e.message); }
  const n = db.recoverInterrupted();
  if (n) console.log(`${n} interrupted run(s) marked — Resume continues them.`);
  server.listen(PORT, HOST, () => console.log(`SEOAudit++ on http://${HOST}:${server.address().port}`));
  engine.start();
  tenancy.ensureDefault();
  // Responsiveness watch: if the server is blocked for over a second, log for how long
  // and what the audit was doing, so slow pages can be traced to the step that caused them.
  let tickAt = Date.now();
  setInterval(() => {
    const lag = Date.now() - tickAt - 500; tickAt = Date.now();
    if (lag > 1000) { const run = pipeline.running()[0]; const log = run ? (pipeline.logOf(run) || []).slice(-1)[0] : null; console.error(`[lag] server blocked ${lag} ms${run ? ` · run ${run} · after "${log ? String(log.msg).slice(0, 120) : ''}"` : ''}`); }
  }, 500).unref();
  monitor.schedule();
  schedules.schedule();
  intel.schedule();
  const shut = () => { probe.killAll(); engine.shutdown().finally(() => server.close(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', shut); process.on('SIGINT', shut);
}
if (require.main === module) start();
module.exports = { server, start, briefFrom, periodFrom };
