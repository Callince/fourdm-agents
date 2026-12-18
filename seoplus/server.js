// SEO++ — audit → remedy → work plan → impact, on one dashboard.
// Zero-dependency Node HTTP server. Port 4995, loopback only.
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
const { attachment } = require('./lib/http');

const PORT = Number.isFinite(Number(process.env.PORT)) && process.env.PORT !== undefined ? Number(process.env.PORT) : 4995;
const HOST = process.env.SP_HOST || '127.0.0.1';
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const OPTION_KEYS = ['max_pages', 'competitor_pages', 'render_pages', 'tracked_cap', 'history_cap', 'universe_cap', 'portfolio_size', 'target_horizon', 'wave_width',
  'selenium_serp', 'selenium_serp_max', 'selenium_engine', 'cap_dev', 'cap_seo', 'cap_content', 'sprint_days', 'crawl_timeout_s', 'intel_hours', 'intel_per_source', 'intel_max_age_days', 'serp_pages', 'serp_device', 'kp_ranked', 'reports_dir', 'live_rank_cap', 'selenium_rank_sample', 'rank_tracking', 'places_check', 'places_cities', 'index_check', 'index_check_max'];
const OPTION_DEFAULTS = { max_pages: 0, competitor_pages: 40, render_pages: 10, tracked_cap: 120, history_cap: 60, universe_cap: 1500, portfolio_size: 60, target_horizon: 0, wave_width: 5,
  selenium_serp: 'on', selenium_serp_max: 25, selenium_engine: 'bing', cap_dev: 40, cap_seo: 30, cap_content: 40, sprint_days: 14, crawl_timeout_s: 900, intel_hours: 6, intel_per_source: 6, intel_max_age_days: 30, serp_pages: 2, serp_device: 'mobile', kp_ranked: 'on', reports_dir: '', live_rank_cap: 2500, selenium_rank_sample: 0, rank_tracking: 'on', places_check: 'on', places_cities: 2, index_check: 'on', index_check_max: 60 };

let lastTest = null;

function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': isBuf ? 'application/octet-stream' : (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'), 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
// A caller's mistake (400) vs. our failure (500): the top-level catch reads .status.
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
// setEncoding keeps multi-byte characters (₹, é, Devanagari) whole across chunk
// boundaries; every exit settles the promise (a destroyed request used to hang it).
const readBody = req => new Promise((resolve, reject) => {
  let b = '';
  req.setEncoding('utf8');
  // Over the limit: stop collecting and drain the rest (destroying the socket here would also drop the 413).
  req.on('data', function onData(d) { b += d; if (b.length > 5e6) { b = ''; reject(bad('request body too large', 413)); req.off('data', onData); req.resume(); } });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(bad('invalid JSON body')); } });
  req.on('error', reject);
  req.on('close', () => reject(new Error('request aborted')));  // no-op once settled
});

function validDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s)); }
function briefFrom(b) {
  const url = String(b.url || '').trim();
  if (!b.brand || !url) throw bad('Brand name and brand URL are required.');
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try { new URL(full); } catch { throw bad('Brand URL is not a valid URL.'); }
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
      if (!validDate(p.from) || !validDate(p.to)) throw bad(`Range ${n}: both dates are required (YYYY-MM-DD).`);
      if (p.from > p.to) throw bad(`Range ${n}: start date is after end date.`);
    }
    return { mode: 'compare', period: { a: { from: a.from, to: a.to }, b: { from: z.from, to: z.to } } };
  }
  const todayLocal = require('./lib/rank').today();
  const date = b.date || todayLocal;
  if (!validDate(date)) throw bad('Run date must be YYYY-MM-DD.');
  if (date > todayLocal) throw bad('The run date cannot be in the future.');
  const months = Number(b.months) || 1;
  if (![1, 3, 6, 9, 12].includes(months)) throw bad('The study period must be 1, 3, 6, 9 or 12 months.');
  return { mode: 'single', period: { date, months } };
}

function options() { return Object.fromEntries(OPTION_KEYS.map(k => [k, db.getSetting(k) === '' ? OPTION_DEFAULTS[k] : (typeof OPTION_DEFAULTS[k] === 'number' ? Number(db.getSetting(k)) : db.getSetting(k))])); }

async function importSiblings() {
  const cands = keys.importCandidates();
  const results = {};
  const map = { openrouter_key: 'openrouter', anthropic_key: 'anthropic', apify_token: 'apify', windsor_api_key: 'windsor', ahrefs_api_key: 'ahrefs', semrush_key: 'semrush', psi_key: 'pagespeed' };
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

async function api(req, res, u) {
  const m = (re) => u.pathname.match(re);
  const p = u.pathname;
  let mm;

  if (p === '/api/health') return send(res, 200, { ok: true, running: pipeline.running(), port: PORT });

  // ---- Google sign-in for the GMB / GMC owner view (Business Profile, Merchant Center) ----
  if (p === '/api/google/status') return send(res, 200, require('./lib/google').status());
  if (p === '/api/google/start') { try { return send(res, 200, { url: require('./lib/google').authUrl({ gbp: u.searchParams.get('gbp') === '1', merchant: u.searchParams.get('merchant') === '1' }) }); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/google/disconnect' && req.method === 'POST') { await require('./lib/google').disconnect((await readBody(req)).id); return send(res, 200, require('./lib/google').status()); }

  if (p === '/api/state') {
    return send(res, 200, {
      projects: db.listProjects(), runs: db.recentRuns(40), running: pipeline.running(), available: C.available(), keys: keys.status(),
      assignment: models.assignment(), agents: models.AGENTS, python: probe.health(), options: options(), lastTest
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
    for (const pr of db.listProjects()) {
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
        lastRun: runs[0] ? { id: runs[0].id, status: runs[0].status } : null };
    }).sort((a, b) => ((b.lastRun || {}).id || 0) - ((a.lastRun || {}).id || 0));
    return send(res, 200, { brands: out });
  }
  if (p === '/api/deploy' && req.method === 'POST') {
    const b = await readBody(req);
    const brief = briefFrom(b);
    const per = periodFrom(b);
    const project = db.saveProject({ ...brief, id: b.project_id || undefined });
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
    res.writeHead(200, { 'Content-Type': types[row.file.split('.').pop()] || 'application/octet-stream', 'Content-Disposition': attachment(path.basename(row.file)) });
    return fs.createReadStream(row.file).on('error', () => res.destroy()).pipe(res);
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
    // isFile(): "..%2f" decodes to "../", whose basename ".." is the exports DIRECTORY (streaming it crashed the process).
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, { error: 'file not found' });
    const types = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
    res.writeHead(200, { 'Content-Type': types[f.split('.').pop()] || 'application/octet-stream', 'Content-Disposition': attachment(path.basename(f)) });
    return fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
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
    const rows = db.db.prepare('SELECT id, project_id, brief, period, mode, status, created_at FROM runs ORDER BY id').all();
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
    if (dir !== root && !dir.startsWith(root + path.sep)) return send(res, 400, { error: 'outside the reports folder' });
    fs.mkdirSync(dir, { recursive: true });
    require('child_process').execFile('open', [dir]);
    return send(res, 200, { ok: true, folder: dir });
  }
  if (p === '/api/settings/import-siblings' && req.method === 'POST') return send(res, 200, await importSiblings());
  if (p === '/api/connectors/test') { lastTest = await C.testAll(u.searchParams.get('only') || undefined); return send(res, 200, lastTest); }
  if (p === '/api/models' && req.method === 'POST') {
    const b = await readBody(req);
    for (const [agent, id] of Object.entries(b || {})) {
      if (!models.AGENTS[agent]) continue;
      if (!id) { db.setSetting(`model_${agent}`, ''); continue; }
      if (!models.options(agent).some(o => o.id === id)) return send(res, 400, { error: `${id} is not an option for ${agent}` });
      db.setSetting(`model_${agent}`, id);
    }
    return send(res, 200, { assignment: models.assignment() });
  }
  if (p === '/api/models/refresh' && req.method === 'POST') return send(res, 200, { ...(await models.refresh(true)), assignment: models.assignment() });
  if (p === '/api/models') return send(res, 200, { assignment: models.assignment(), options: Object.fromEntries(Object.keys(models.AGENTS).map(k => [k, models.options(k)])) });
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
  try {
    // Fixed base, inside the try: a malformed Host header (e.g. "x:99999") used to throw
    // here as an unhandled rejection and exit the process. Only pathname/searchParams are read.
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) return await api(req, res, u);
    if (u.pathname === '/oauth/google/callback') {
      let to = '/#/settings?google=ok';
      try { const r = await require('./lib/google').callback(u.searchParams); to = `/#/settings?google=ok&email=${encodeURIComponent(r.email)}${r.missing.length ? `&missing=${encodeURIComponent(r.missing.join(', '))}` : ''}`; }
      catch (e) { to = `/#/settings?google=error&msg=${encodeURIComponent(e.message)}`; }
      res.writeHead(302, { Location: to }); return res.end();
    }
    let f = path.normalize(path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  } catch (e) {
    const code = e.status || (e instanceof URIError ? 400 : 500);
    if (code >= 500) console.error(req.method, req.url, e);
    if (!res.headersSent) send(res, code, { error: e.message });
    else res.end();
  }
});

function start() {
  try { require('./lib/tracker').schedule(); } catch (e) { console.error('tracker schedule:', e.message); }
  try { const mv = report.migrateLegacy(); if (mv) console.log(`Moved ${mv} reports into exports/<Brand>/<Version_date>/`); } catch (e) { console.error('report migration:', e.message); }
  const n = db.recoverInterrupted();
  if (n) console.log(`${n} interrupted run(s) marked — Resume continues them.`);
  server.listen(PORT, HOST, () => console.log(`SEO++ on http://${HOST}:${server.address().port}`));
  models.refresh().catch(() => {});
  intel.schedule();
  // Safety net: one stray rejection must not take down every running audit.
  process.on('unhandledRejection', e => console.error('unhandledRejection:', e));
  // api_cache only ever grew: drop rows cached() already treats as expired (30-day TTLs,
  // 365 days for the closed-period first-party sources).
  const purgeCache = () => { try { const now = Date.now();
    db.db.prepare(`DELETE FROM api_cache WHERE at < ? AND (at < ? OR NOT (key GLOB 'windsor:*' OR key GLOB 'gsc-api:*' OR key GLOB 'gsc-bq:*' OR key GLOB 'gbp-perf:*'))`).run(now - 31 * 864e5, now - 366 * 864e5);
  } catch (e) { console.error('cache purge:', e.message); } };
  purgeCache(); setInterval(purgeCache, 864e5).unref();
  const shut = () => { probe.killAll(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', shut); process.on('SIGINT', shut);
}
if (require.main === module) start();
module.exports = { server, start, briefFrom, periodFrom };
