// influencer++ — influencer discovery, content intelligence and the optimal mix,
// on one dashboard. Zero-dependency Node HTTP server. Port 5020, loopback only.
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
const G = require('./lib/geo');
const D = require('./lib/discover');
const O = require('./lib/optimise');
const pricing = require('./lib/pricing');
const llm = require('./lib/llm');
const B = require('./lib/base');
const R = require('./lib/regions');
const CT = require('./lib/contacts');
const meter = require('./lib/meter');
const { costLog } = require('./lib/costs');
let contactJob = null;   // the retrospective contact backfill
const IM = require('./lib/importer');
const M = require('./lib/metrics');
let measureJob = null;   // one "refresh numbers" job at a time

const PORT = Number.isFinite(Number(process.env.PORT)) && process.env.PORT !== undefined ? Number(process.env.PORT) : 5020;
const HOST = process.env.IP_HOST || '127.0.0.1';
const PUB = path.join(__dirname, 'public');
const UPLOADS = path.join(db.DATA_DIR, 'uploads');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const OPTION_KEYS = ['geo_min', 'ig_about', 'ig_about_cap', 'locator_cap', 'region_strict', 'base_per_platform', 'depth', 'scan_cap', 'scan_parallel', 'apify_parallel', 'comment_sample', 'geo_strict', 'creator_ttl_days', 'reports_dir', 'tier_bands', 'rate_card'];
const OPTION_DEFAULTS = { geo_min: 'likely', ig_about: 'on', ig_about_cap: 150, locator_cap: 400, region_strict: 'on', base_per_platform: 150, depth: 'standard', scan_cap: 220, scan_parallel: 10, apify_parallel: 6, comment_sample: 'on', geo_strict: 'on', creator_ttl_days: 3, reports_dir: '', tier_bands: '', rate_card: '' };
const PLATFORMS = ['instagram', 'youtube', 'tiktok', 'facebook'];
const OBJECTIVES = Object.keys(O.OBJ);
let lastTest = null;
// The Python harness check spawns an interpreter (~1-2 s): measured once at boot and every 10 minutes, never per request.
let pyHealth = { ok: false, error: 'checking…' };
const checkPython = () => { try { pyHealth = probe.health(); } catch (e) { pyHealth = { ok: false, error: e.message }; } };

function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': isBuf ? 'application/octet-stream' : (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'), 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
const readBody = req => new Promise((resolve, reject) => {
  let b = ''; req.on('data', d => { b += d; if (b.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new Error('invalid JSON body')); } }); req.on('error', reject);
});
const readRaw = (req, max = 30e6) => new Promise((resolve, reject) => {
  const parts = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { req.destroy(); reject(new Error('file larger than 30 MB')); } else parts.push(d); });
  req.on('end', () => resolve(Buffer.concat(parts))); req.on('error', reject);
});
function options() { return Object.fromEntries(OPTION_KEYS.map(k => [k, db.getSetting(k) === '' ? OPTION_DEFAULTS[k] : (typeof OPTION_DEFAULTS[k] === 'number' ? Number(db.getSetting(k)) : db.getSetting(k))])); }

function briefFrom(b) {
  const brand = String(b.brand || '').trim(), category = String(b.category || '').trim();
  if (!brand || !category) throw new Error('Brand name and category are required.');
  const geos = [].concat(b.geos || []).map(g => String(g).trim()).filter(Boolean);
  if (!geos.length) throw new Error('Choose at least one market (geography).');
  const unknown = geos.filter(g => !G.market(g));
  if (unknown.length) throw new Error(`Unknown market: ${unknown.join(', ')} — pick from the list.`);
  const platforms = [].concat(b.platforms || []).filter(p => PLATFORMS.includes(p));
  if (!platforms.length) throw new Error('Choose at least one platform.');
  const budget = Number(b.budget);
  if (!(budget > 0)) throw new Error('Investment (budget) must be a positive number.');
  const tiers = Object.fromEntries(['celebrity', 'macro', 'micro', 'nano', 'emerging'].map(t => [t, Math.max(0, Math.min(200, Math.round(Number((b.tiers || {})[t]) || 0)))]));
  if (!Object.values(tiers).some(Boolean)) throw new Error('Ask for at least one influencer in one of the tiers.');
  // States / cities inside each country (optional): {"India": ["Maharashtra", "Bengaluru"]}
  const regions = {};
  for (const [country, places] of Object.entries(b.regions || {})) {
    const m = G.market(country); if (!m || !geos.some(g => G.market(g) && G.market(g).iso2 === m.iso2)) continue;
    const list = [];
    for (const pl of [].concat(places || []).map(x => String(x.name || x).trim()).filter(Boolean)) {
      const r = R.resolve(m.name, pl);
      if (!r) throw new Error(`"${pl}" is not a state or city we know in ${m.name} — pick from the list.`);
      if (!list.some(x => x.name === r.name)) list.push({ name: r.name, kind: r.kind, state: r.state });
    }
    if (list.length) regions[m.name] = list.slice(0, 20);
  }
  const per = b.period || {};
  if (per.from && per.to && per.from > per.to) throw new Error('Campaign period: the start date is after the end date.');
  return { brand, category, website: String(b.website || '').trim(), brand_handle: String(b.brand_handle || '').trim().replace(/^@/, ''),
    competitors: [].concat(b.competitors || []).map(c => typeof c === 'string' ? { name: c.trim() } : { name: String(c.name || '').trim(), handle: String(c.handle || '').trim().replace(/^@/, '') }).filter(c => c.name).slice(0, 12),
    geos: geos.map(g => G.market(g).name), regions, platforms, budget, currency: String(b.currency || 'USD').toUpperCase().slice(0, 3), tiers, objective: OBJECTIVES.includes(b.objective) ? b.objective : 'awareness',
    period: { from: per.from || '', to: per.to || '' }, posts_per_creator: Math.max(1, Math.min(20, Number(b.posts_per_creator) || 2)), geo_text: String(b.geo_text || '').slice(0, 500), brief: String(b.brief || '').slice(0, 8000), uploads: [].concat(b.uploads || []).map(Number).filter(Boolean).slice(0, 12) };
}

async function importSiblings() {
  const cands = keys.importCandidates();
  const results = {};
  const map = { openrouter_key: 'openrouter', anthropic_key: 'anthropic', apify_token: 'apify', youtube_api_key: 'youtube', meta_access_token: 'meta' };
  for (const [name, list] of Object.entries(cands)) {
    if (name === 'dfs_login' || name === 'dfs_api_key' || name === 'meta_ig_user_id') continue;
    if (!list.length) { results[name] = { imported: false, reason: 'not found in any sibling app' }; continue; }
    if (keys.get(name) && keys.source(name) === 'settings') { results[name] = { imported: false, reason: 'already set here — kept' }; continue; }
    const test = map[name]; let done = false;
    for (const c of list.slice(0, 4)) {
      const prev = db.getSetting(name); db.setSetting(name, c.value);
      if (!test) { results[name] = { imported: true, from: c.apps, tested: 'no live test' }; done = true; break; }
      const t = (await C.testAll(test))[test];
      if (t.ok) { results[name] = { imported: true, from: c.apps, preview: c.preview, tested: t.detail }; done = true; break; }
      db.setSetting(name, prev); results[name] = { imported: false, reason: `candidate from ${c.apps.join(', ')} failed: ${t.detail}` };
    }
    if (!done && !results[name]) results[name] = { imported: false, reason: 'no candidate passed its live test' };
  }
  const L = cands.dfs_login || [], P_ = cands.dfs_api_key || [];
  if (!keys.dfsCreds()) outer: for (const l of [{ value: '' }, ...L].slice(0, 4)) for (const p of P_.slice(0, 4)) {
    const pl = db.getSetting('dfs_login'), pp = db.getSetting('dfs_api_key');
    db.setSetting('dfs_login', l.value); db.setSetting('dfs_api_key', p.value);
    const t = (await C.testAll('dataforseo')).dataforseo;
    if (t.ok) { results.dataforseo = { imported: true, from: [...new Set([...(l.apps || []), ...p.apps])], tested: t.detail }; break outer; }
    db.setSetting('dfs_login', pl); db.setSetting('dfs_api_key', pp); results.dataforseo = { imported: false, reason: t.detail };
  }
  lastTest = await C.testAll();
  return { results, test: lastTest };
}

async function api(req, res, u) {
  const m = re => u.pathname.match(re);
  const p = u.pathname;
  let mm;
  if (p === '/api/health') return send(res, 200, { ok: true, running: pipeline.running(), port: PORT });
  if (p === '/api/state') return send(res, 200, { projects: db.listProjects(), runs: db.recentRuns(40), running: pipeline.running(), available: C.available(), keys: keys.status(), assignment: models.assignment(), agents: models.AGENTS, python: pyHealth, options: options(), lastTest, markets: G.MARKETS.map(x => ({ name: x.name, iso2: x.iso2, currency: x.currency })), objectives: Object.entries(O.OBJ).map(([k, v]) => ({ key: k, label: v.label })), creators: db.creatorCount() });
  if (p === '/api/markets') return send(res, 200, G.MARKETS);
  if (p === '/api/regions') return send(res, 200, R.list(u.searchParams.get('country') || ''));

  if (p === '/api/estimate' && req.method === 'POST') {
    const b = await readBody(req);
    const brief = { geos: [].concat(b.geos || []), platforms: [].concat(b.platforms || []) };
    const depth = ['fast', 'standard', 'exhaustive'].includes(b.depth) ? b.depth : options().depth;
    const usd = await C.toUSD(Number(b.budget) || 0, b.currency || 'USD');
    return send(res, 200, { depth, crawl: D.estimateCost(brief, depth), budget_usd: Math.round(usd), minutes: { fast: '6–9', standard: '9–14', exhaustive: '15–25' }[depth] });
  }
  if (p === '/api/assist/geography' && req.method === 'POST') {
    const b = await readBody(req);
    try { return send(res, 200, await require('./lib/geoparse').parse(b.text, { prefer: [].concat(b.prefer || []) })); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/assist/suggest' && req.method === 'POST') {
    const b = await readBody(req);
    if (!(C.available().openrouter || C.available().anthropic)) return send(res, 200, { competitors: [], themes: [] });
    try {
      const r = await llm.runAgent('planner', models.assignment().planner, 'You know consumer brands worldwide. Name only real brands that actually sell in the markets given. JSON only.',
        `Brand: ${b.brand}. Category: ${b.category}. Markets: ${[].concat(b.geos || []).join(', ')}.\nReturn {"competitors":[{"name":"","handle":"main Instagram handle if you are sure, else empty"}] (6-10 direct competitors in these markets),"themes":["8-12 content themes creators in this category post about"]}`, { maxTokens: 1500, effort: 'low', timeoutMs: 60000, temperature: 0 });
      const d = r.data || {};
      const own = String(b.brand || '').toLowerCase();
      return send(res, 200, { competitors: (d.competitors || []).filter(c => c && c.name && !String(c.name).toLowerCase().includes(own)).map(c => ({ name: String(c.name).trim(), handle: String(c.handle || '').trim().replace(/^@+/, '') })).slice(0, 10), themes: (d.themes || []).slice(0, 12), model: r.model });
    } catch (e) { return send(res, 200, { competitors: [], themes: [], error: e.message }); }
  }
  if (p === '/api/upload' && req.method === 'POST') {
    const name = path.basename(decodeURIComponent(String(req.headers['x-filename'] || 'file')).replace(/[^\w.\- ()]+/g, '_')).slice(0, 120);
    if (!/\.(pdf|docx|pptx|xlsx|xlsm|xls|csv|tsv|txt|md|json)$/i.test(name)) return send(res, 400, { error: 'Upload PDF, Word, PowerPoint, Excel, CSV, JSON or text files.' });
    const buf = await readRaw(req);
    fs.mkdirSync(UPLOADS, { recursive: true });
    const file = path.join(UPLOADS, `${Date.now()}-${name}`);
    fs.writeFileSync(file, buf);
    const x = await probe.extract(file);
    const row = db.saveUpload({ name, mime: req.headers['content-type'] || '', bytes: buf.length, file, text: x.text || '' });
    return send(res, 200, { id: row.id, name, bytes: buf.length, chars: (x.text || '').length, pages: x.pages || null, error: x.error || null, preview: String(x.text || '').slice(0, 400) });
  }

  /* ---------------- the influencer base ---------------- */
  const baseFilters = sp => Object.fromEntries(['q', 'platform', 'tier', 'market', 'state', 'category', 'min', 'max', 'source', 'measured', 'contact', 'sort', 'limit', 'offset'].map(k => [k, sp.get(k) || '']).filter(([, v]) => v !== ''));
  if (p === '/api/base') return send(res, 200, B.search(baseFilters(u.searchParams)));
  if (p === '/api/base/stats') return send(res, 200, { ...B.stats(), imports: IM.list(), measure: measureJob });
  if (p === '/api/base/export') {
    const f = baseFilters(u.searchParams), fmtq = u.searchParams.get('format') || 'xlsx';
    if (fmtq === 'csv') { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="influencer-base-${new Date().toISOString().slice(0, 10)}.csv"` }); return res.end('﻿' + B.csv(f)); }
    try {
      const r = await report.exportBase(f, fmtq);
      const types = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
      res.writeHead(200, { 'Content-Type': types[fmtq], 'Content-Disposition': `attachment; filename="${path.basename(r.file)}"`, 'X-Rows': String(r.rows), 'X-Total': String(r.total) });
      return fs.createReadStream(r.file).pipe(res);
    } catch (e) { return send(res, 500, { error: e.message }); }
  }
  if (p === '/api/base/import' && req.method === 'POST') {
    const b = await readBody(req);
    try { return send(res, 200, await IM.preview(Number(b.upload_id))); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if ((mm = m(/^\/api\/base\/import\/(\d+)\/commit$/)) && req.method === 'POST') { try { return send(res, 200, IM.commit(Number(mm[1]))); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/base/measure' && req.method === 'POST') {
    // Re-measure creators from their own pages (paid crawler calls — started only by the user's click).
    if (measureJob && measureJob.status === 'running') return send(res, 409, { error: 'A refresh is already running.' });
    const b = await readBody(req);
    const list = B.search({ ...(b.filters || {}), limit: Math.min(300, Number(b.max) || 100), offset: 0 }).rows.filter(r => ['instagram', 'tiktok', 'youtube', 'facebook'].includes(r.platform));
    if (!list.length) return send(res, 400, { error: 'No Instagram, TikTok, YouTube or Facebook creators in this selection.' });
    measureJob = { status: 'running', total: list.length, started: new Date().toISOString(), log: [] };
    (async () => {
      const say = m => { measureJob.log.push(m); if (measureJob.log.length > 50) measureJob.log.shift(); };
      try {
        const pool = { map: new Map(list.map(r => [r.id, { id: r.id, platform: r.platform, handle: r.handle, sources: [{ kind: 'base', q: 'refresh' }], seed: { name: r.name }, seedPosts: [] }])) };
        const platforms = [...new Set(list.map(r => r.platform))];
        const er = await require('./lib/discover').enrich({ pool, brief: { platforms }, depthKey: 'exhaustive', runId: null, dir: path.join(db.DATA_DIR, 'runs', 'base-refresh'), cancel: null, say });
        const rows = M.classify(er.profiles, { brand: '', category: '', geos: [], competitors: [] }).rows;
        const r = B.upsertMany(rows.map(x => ({ platform: x.platform, handle: x.handle, name: x.name, url: x.url, measured: true, followers: x.followers, er: x.er, median_views: x.median_views, posts_30d: x.posts_30d, tier: x.tier, country: x.country || null, verified: x.verified, bio: x.bio, authenticity: x.authenticity })), { source: 'refresh' });
        Object.assign(measureJob, { status: 'done', measured: rows.length, ...r, finished: new Date().toISOString() });
      } catch (e) { Object.assign(measureJob, { status: 'error', error: e.message }); }
    })();
    return send(res, 200, { ok: true, total: list.length });
  }
  /* Contacts for everyone already in the database, and every past run + its reports. */
  if (p === '/api/contacts/backfill' && req.method === 'POST') {
    if (contactJob && contactJob.status === 'running') return send(res, 409, { error: 'A contact backfill is already running.' });
    if (pipeline.running().length) return send(res, 409, { error: 'Wait for the discovery in progress to finish.' });
    contactJob = { status: 'running', started: new Date().toISOString(), log: [] };
    (async () => {
      const say = m => { contactJob.log.push(m); if (contactJob.log.length > 60) contactJob.log.shift(); };
      try {
        // 1. every creator with a stored profile (measured by any run or refresh)
        const ids = db.db.prepare('SELECT id FROM creators').all().map(r => r.id);
        const profiles = ids.map(id => db.getCreator(id)).filter(Boolean).map(p => ({ ...p, id: p.id || `${p.platform}:${p.handle}` }));
        // creators known only from imports / discovery: their bio and links in the base, if any
        const extra = db.db.prepare("SELECT id, platform, handle, bio, url, email, phone FROM base WHERE id NOT IN (SELECT id FROM creators) AND (COALESCE(bio,'') <> '' OR COALESCE(email,'') <> '')").all();
        say(`Collecting contacts for ${profiles.length} measured creators and ${extra.length} others with a bio`);
        const map = await CT.collect([...profiles, ...extra], { dir: path.join(db.DATA_DIR, 'runs', 'contacts-backfill'), say });
        const up = B.upsertMany([...map.entries()].filter(([, c]) => CT.has(c) || (c.websites || []).length || (c.forms || []).length).map(([id, c]) => { const [platform, ...h] = id.split(':'); return { platform, handle: h.join(':'), contacts: c }; }), { source: 'contacts' });
        say(`Influencer base: contacts saved for ${up.updated + up.added} creators`);
        // 2. every finished run: rows, contacts stage, dashboard, and its saved reports
        const runs = db.db.prepare("SELECT id FROM runs WHERE status = 'done' ORDER BY id").all().map(r => r.id);
        for (const id of runs) {
          const rows = db.influencerRows(id);
          for (const r of rows) r.contacts = map.get(r.id) || CT.fromProfile(r);
          db.saveInfluencers(id, rows);
          const all = rows.filter(r => r.tier !== 'below').map(r => r.contacts);
          db.saveStage(id, 'contacts', { contacts: Object.fromEntries(rows.map(r => [r.id, r.contacts])), checked: all.length, found: all.filter(CT.has).length, emails: all.filter(c => c.emails.length).length, phones: all.filter(c => c.phones.length || c.whatsapp.length).length, managers: all.filter(c => c.managers.length).length, backfilled: new Date().toISOString() });
          db.saveStage(id, 'dashboard', pipeline.buildDashboard(id));
          const formats = [...new Set(db.listExports(id).filter(x => !JSON.parse(x.design || '{}').request).map(x => x.format))];
          for (const f of formats.length ? formats : ['pdf', 'xlsx', 'pptx', 'docx']) { try { await meter.run({ runId: id, stage: 'reports' }, () => report.exportRun(id, f)); } catch (e) { say(`run ${id} ${f}: ${e.message}`); } }
          const c = costLog(id); if (c) db.updateRun(id, { cost_usd: Math.round(c.total_usd * 100) / 100 });
          say(`Run #${id}: contacts added for ${all.filter(CT.has).length} of ${all.length} creators; reports rebuilt (${formats.join(', ') || 'pdf, xlsx, pptx, docx'})`);
        }
        Object.assign(contactJob, { status: 'done', finished: new Date().toISOString(), creators: map.size, with_contact: [...map.values()].filter(CT.has).length, runs: runs.length });
      } catch (e) { Object.assign(contactJob, { status: 'error', error: e.message }); }
    })();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/contacts/backfill') return send(res, 200, contactJob || { status: 'idle' });
  if ((mm = m(/^\/api\/base\/item\/(.+)$/))) {
    const id = decodeURIComponent(mm[1]);
    if (req.method === 'DELETE') { db.db.prepare('DELETE FROM base WHERE id = ?').run(id); return send(res, 200, { ok: true }); }
    const r = B.get(id); if (!r) return send(res, 404, { error: 'not found' });
    return send(res, 200, { ...r, profile: db.getCreator(id) || null });
  }
  if (p === '/api/overview') {
    const key = b => String(b || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const groups = new Map();
    for (const pr of db.listProjects()) { const g = groups.get(key(pr.brand)) || groups.set(key(pr.brand), { projects: [] }).get(key(pr.brand)); g.projects.push(pr); }
    const out = [...groups.values()].map(g => {
      const runs = g.projects.flatMap(pr => db.listRuns(pr.id)).sort((a, b) => b.id - a.id);
      const cur = g.projects.find(pr => runs[0] && pr.id === runs[0].project_id) || g.projects[0];
      const last = runs.find(r => r.status === 'done');
      const d = last ? db.getStage(last.id, 'dashboard') : null;
      const live = runs.find(r => pipeline.isRunning(r.id));
      const versions = runs.map(r => { let v = null; try { v = report.runVersion(r.id); } catch { /* */ } return { run_id: r.id, label: v ? v.label : `run ${r.id}`, status: pipeline.isRunning(r.id) ? 'running' : r.status, found: r.found, at: r.finished_at || r.created_at }; });
      return { ...cur, project_ids: g.projects.map(pr => pr.id), runs: runs.length, versions, running: live ? live.id : null,
        latest: last && d ? { id: last.id, at: last.finished_at, found: d.stats.found, selected: d.stats.selected, reach: ((d.optimiser || {}).projection || {}).unique_reach, impressions: ((d.optimiser || {}).projection || {}).impressions, cost: ((d.optimiser || {}).projection || {}).cost } : null,
        lastRun: runs[0] ? { id: runs[0].id, status: runs[0].status } : null };
    }).sort((a, b) => ((b.lastRun || {}).id || 0) - ((a.lastRun || {}).id || 0));
    return send(res, 200, { brands: out });
  }
  if (p === '/api/deploy' && req.method === 'POST') {
    const b = await readBody(req);
    const brief = briefFrom(b);
    const project = db.saveProject({ ...brief, id: b.project_id || undefined });
    // A second tab, a reload-then-click, or another user deploying the same brief would otherwise
    // start a fully independent pipeline run alongside one already going, racing on the same DB
    // rows and doubling real paid Apify/LLM spend.
    const activeRun = db.listRuns(project.id).find(r => pipeline.isRunning(r.id));
    if (activeRun) return send(res, 409, { error: 'A run is already in progress for this project.', run_id: activeRun.id, project_id: project.id });
    const run = db.createRun(project.id, { depth: ['fast', 'standard', 'exhaustive'].includes(b.depth) ? b.depth : options().depth, posts_per_creator: brief.posts_per_creator }, { ...brief, id: project.id });
    pipeline.run(run.id).catch(e => console.error('run', run.id, e));
    return send(res, 200, { run_id: run.id, project_id: project.id });
  }
  if ((mm = m(/^\/api\/projects\/(\d+)$/)) && req.method === 'DELETE') { db.deleteProject(Number(mm[1])); return send(res, 200, { ok: true }); }
  if ((mm = m(/^\/api\/projects\/(\d+)$/))) { const pr = db.getProject(Number(mm[1])); return send(res, 200, { project: pr ? { ...pr, upload_files: (pr.uploads || []).map(id => { const x = db.getUpload(id); return x ? { id: x.id, name: x.name, chars: (x.text || '').length } : null; }).filter(Boolean) } : null, runs: db.listRuns(Number(mm[1])) }); }

  if ((mm = m(/^\/api\/runs\/(\d+)$/))) {
    const id = Number(mm[1]);
    if (req.method === 'DELETE') { if (pipeline.isRunning(id)) return send(res, 409, { error: 'Stop the run first.' }); db.deleteRun(id); fs.rmSync(path.join(pipeline.RUNS_DIR, String(id)), { recursive: true, force: true }); return send(res, 200, { ok: true }); }
    const run = db.getRun(id);
    if (!run) return send(res, 404, { error: 'run not found' });
    let folder = null; try { const v = report.runVersion(id); folder = { label: v.label, path: v.dir }; } catch { /* */ }
    return send(res, 200, { run, running: pipeline.isRunning(id), costs: (() => { const c = costLog(id); return c ? { ...c, calls: undefined } : null; })(), dashboard: db.getStage(id, 'dashboard'), stages: db.stageList(id), usage: db.usageOf(id), exports: db.listExports(id).map(x => ({ ...x, folder: path.dirname(x.file), file: path.basename(x.file) })), reportFolder: folder, log: pipeline.logOf(id).slice(-200) });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/log$/))) {
    const id = Number(mm[1]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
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
    const id = Number(mm[1]); const from = (await readBody(req)).from;
    if (from && !pipeline.STAGES.includes(from)) return send(res, 400, { error: `unknown stage "${from}"` });
    if (!db.getRun(id)) return send(res, 404, { error: 'run not found' });
    if (pipeline.isRunning(id)) return send(res, 409, { error: 'already running' });
    if (from) for (const s of pipeline.STAGES.slice(pipeline.STAGES.indexOf(from))) db.clearStage(id, s);
    pipeline.run(id, { resume: true }).catch(e => console.error(e));
    return send(res, 200, { ok: true });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/influencers$/))) {
    const id = Number(mm[1]), sp = u.searchParams;
    const rows = db.influencerRows(id, { platform: sp.get('platform') || '', tier: sp.get('tier') || '', status: sp.get('status') || '', q: sp.get('q') || '', limit: Number(sp.get('limit') || 3000) });
    const scannedOnly = sp.get('scanned') === '1';
    const stF = (sp.get('state') || '').toLowerCase();
    const GG0 = require('./lib/geogate'), rb0 = (db.getRun(id) || {}).brief || {};
    const list = rows.filter(r => !scannedOnly || r.scan).filter(r => sp.get('geo') !== 'in' || GG0.check(r, rb0).ok).filter(r => !stF || String(r.geo.state || '').toLowerCase() === stF || String(r.geo.city || '').toLowerCase() === stF);
    const GG = require('./lib/geogate'); const rb = (db.getRun(id) || {}).brief || {};
    return send(res, 200, { total: list.length, rows: list.slice(0, Number(sp.get('page_size') || 400)).map(r => ({ ...pipeline.slim(r), gate: GG.check(r, rb), tier_reason: r.tier_reason, popularity: r.popularity, posts_30d: r.posts_30d, sponsored_share: r.metrics.sponsored_share, competitor: (r.metrics.competitor_mentions || []).map(c => c.competitor), sources: [...new Set((r.sources || []).map(s => s.kind))] })) });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/influencer\/([^/]+)$/))) {
    const id = Number(mm[1]), cid = decodeURIComponent(mm[2]);
    const r = db.influencerRows(id).find(x => x.id === cid);
    return r ? send(res, 200, { ...r, quote: (db.getStage(id, 'quotes') || {})[cid] ?? null }) : send(res, 404, { error: 'not found' });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/influencer\/([^/]+)\/status$/)) && req.method === 'POST') {
    const b = await readBody(req);
    if (!['candidate', 'shortlisted', 'selected', 'rejected'].includes(b.status)) return send(res, 400, { error: 'bad status' });
    const id = Number(mm[1]), cid = decodeURIComponent(mm[2]);
    const rows = db.influencerRows(id); const r = rows.find(x => x.id === cid);
    if (!r) return send(res, 404, { error: 'not found' });
    db.setInfluencerStatus(id, cid, b.status);
    return send(res, 200, { ok: true });
  }
  // What-if: quotes, budget, tier counts or objective changed → re-optimise on the measured data (seconds, no new crawl).
  if ((mm = m(/^\/api\/runs\/(\d+)\/reoptimise$/)) && req.method === 'POST') {
    const id = Number(mm[1]), run = db.getRun(id);
    if (!run || !db.getStage(id, 'scan')) return send(res, 400, { error: 'This run has not reached the optimiser yet.' });
    if (pipeline.isRunning(id)) return send(res, 409, { error: 'The run is still in progress.' });
    const b = await readBody(req);
    const quotes = { ...(db.getStage(id, 'quotes') || {}) };
    for (const [k, v] of Object.entries(b.quotes || {})) { if (v === null || v === '') delete quotes[k]; else if (Number(v) > 0) quotes[k] = Number(v); }
    db.saveStage(id, 'quotes', quotes);
    const brief = { ...run.brief };
    if (b.budget > 0) brief.budget = Number(b.budget);
    if (b.tiers) brief.tiers = { ...brief.tiers, ...Object.fromEntries(Object.entries(b.tiers).map(([k, v]) => [k, Math.max(0, Math.round(Number(v) || 0))])) };
    if (OBJECTIVES.includes(b.objective)) brief.objective = b.objective;
    if (b.budget || b.tiers || b.objective) db.updateRun(id, { brief });
    const rows = db.influencerRows(id);
    const fxQuotes = {}; const rate = (await C.fx()).rates[(brief.currency || 'USD').toUpperCase()] || 1;
    for (const [k, v] of Object.entries(quotes)) fxQuotes[k] = v / rate;   // quotes are typed in the campaign currency
    const ctx = db.getStage(id, 'context') || {};
    const posts = Number(run.options.posts_per_creator || brief.posts_per_creator || 2);
    const budgetUSD = await C.toUSD(Number(brief.budget) || 0, brief.currency || 'USD');
    const r = await meter.run({ runId: id, stage: 'optimise' }, () => O.run(rows, brief, ctx, { runId: id, say: () => {}, budgetUSD, posts, quotes: fxQuotes }));
    const sel = new Set(r.selected.map(x => x.id));
    for (const c of rows) { if (sel.has(c.id)) c.status = 'selected'; else if (c.status === 'selected') c.status = 'shortlisted'; }
    db.saveInfluencers(id, rows);
    const fx = await C.fx();
    db.saveStage(id, 'optimise', { ...r, fx: { currency: brief.currency || 'USD', rate: fx.rates[(brief.currency || 'USD').toUpperCase()] || 1, source: fx.source, at: fx.at } });
    db.saveStage(id, 'dashboard', pipeline.buildDashboard(id));
    db.clearStage(id, 'design');
    return send(res, 200, { ok: true, selected: r.selected.length, projection: r.projection });
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/costs$/))) return send(res, 200, costLog(Number(mm[1])) || { error: 'run not found' });
  if ((mm = m(/^\/api\/runs\/(\d+)\/stage\/(\w+)$/))) return send(res, 200, db.getStage(Number(mm[1]), mm[2]) || {});
  if ((mm = m(/^\/api\/runs\/(\d+)\/report-request$/)) && req.method === 'POST') {
    const b = await readBody(req);
    if (!String(b.text || '').trim() && !b.preset) return send(res, 400, { error: 'Describe the report you want, or pick a preset.' });
    try {
      const r = await meter.run({ runId: Number(mm[1]), stage: 'reports' }, () => report.exportRequested(Number(mm[1]), { text: b.text, preset: b.preset, formats: b.formats }));
      const rows = db.listExports(Number(mm[1]));
      return send(res, 200, { ...r, files: r.files.map(f => { const row = rows.find(x => x.file === f.file); return { format: f.format, bytes: f.bytes, file: path.basename(f.file), url: row ? `/api/exports/file/${row.id}` : '' }; }) });
    } catch (e) { return send(res, 500, { error: e.message }); }
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/export$/)) && req.method === 'POST') {
    const b = await readBody(req);
    try {
      const r = await meter.run({ runId: Number(mm[1]), stage: 'reports' }, () => report.exportRun(Number(mm[1]), b.format, { redesign: !!b.redesign }));
      const row = db.listExports(Number(mm[1])).find(x => x.file === r.file);
      return send(res, 200, { file: path.basename(r.file), bytes: r.bytes, design: r.design, version: r.version, folder: r.folder, url: row ? `/api/exports/file/${row.id}` : '' });
    } catch (e) { return send(res, 500, { error: e.message }); }
  }
  if ((mm = m(/^\/api\/exports\/file\/(\d+)$/))) {
    const row = db.db.prepare('SELECT * FROM exports WHERE id = ?').get(Number(mm[1]));
    if (!row || !fs.existsSync(row.file) || !path.resolve(row.file).startsWith(path.resolve(report.reportsRoot()))) return send(res, 404, { error: 'file not found' });
    const types = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
    res.writeHead(200, { 'Content-Type': types[row.file.split('.').pop()] || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${path.basename(row.file)}"` });
    return fs.createReadStream(row.file).pipe(res);
  }
  if ((mm = m(/^\/api\/runs\/(\d+)\/reveal$/)) && req.method === 'POST') {
    const v = report.runVersion(Number(mm[1])); const dir = fs.existsSync(v.dir) ? v.dir : v.brandDir;
    fs.mkdirSync(dir, { recursive: true }); require('child_process').execFile('open', [dir]);
    return send(res, 200, { ok: true, folder: dir });
  }
  if (p === '/api/reports') {
    const rows = db.db.prepare('SELECT id, brief, status, created_at FROM runs ORDER BY id').all();
    const ex = db.db.prepare('SELECT id, run_id, format, file, bytes, at FROM exports ORDER BY id DESC').all();
    const brands = new Map();
    for (const r of rows) {
      let v; try { v = report.runVersion(r.id); } catch { continue; }
      const files = ex.filter(x => x.run_id === r.id && fs.existsSync(x.file)).map(x => ({ id: x.id, format: x.format, file: path.basename(x.file), bytes: x.bytes, at: x.at }));
      const bb = JSON.parse(r.brief || '{}');
      const g = brands.get(v.brandDir) || brands.set(v.brandDir, { brand: v.brand, folder: v.brandDir, versions: [] }).get(v.brandDir);
      g.versions.push({ run_id: r.id, version: v.version, label: v.label, status: r.status, folder: v.dir, scope: `${(bb.geos || []).join(', ')} · ${(bb.platforms || []).join(', ')}`, files });
    }
    return send(res, 200, { root: report.reportsRoot(), brands: [...brands.values()].map(b => ({ ...b, versions: b.versions.sort((x, y) => y.version - x.version) })) });
  }
  if (p === '/api/reports/reveal' && req.method === 'POST') {
    const b = await readBody(req); const root = path.resolve(report.reportsRoot()); const dir = path.resolve(b.folder || root);
    if (!dir.startsWith(root)) return send(res, 400, { error: 'outside the reports folder' });
    fs.mkdirSync(dir, { recursive: true }); require('child_process').execFile('open', [dir]); return send(res, 200, { ok: true, folder: dir });
  }
  if (p === '/api/settings' && req.method === 'POST') {
    const b = await readBody(req);
    const keyChanges = {}, opt = {};
    for (const [k, v] of Object.entries(b || {})) { if (keys.KEYS[k]) keyChanges[k] = v; else if (OPTION_KEYS.includes(k)) opt[k] = v; }
    for (const k of ['tier_bands', 'rate_card']) if (opt[k]) { try { JSON.parse(opt[k]); } catch { return send(res, 400, { error: `${k.replace('_', ' ')}: not valid JSON` }); } }
    const r = keys.save(keyChanges);
    if (!r.ok) return send(res, 400, { error: r.errors.join(' ') });
    for (const [k, v] of Object.entries(opt)) db.setSetting(k, typeof v === 'string' ? v : JSON.stringify(v));
    return send(res, 200, { ok: true, keys: keys.status(), options: options() });
  }
  if (p === '/api/rate-card') return send(res, 200, { card: pricing.card(), default: pricing.DEFAULT });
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
  if (p === '/api/cache' && req.method === 'DELETE') { db.cacheClear(); return send(res, 200, { ok: true }); }
  if (p === '/api/cache') return send(res, 200, db.cacheStats());
  return send(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (u.pathname.startsWith('/api/')) return await api(req, res, u);
    let f = path.normalize(path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { if (!res.headersSent) send(res, 400, { error: e.message }); else res.end(); }
});

function start() {
  try { const b = B.backfill(); if (b) console.log(`Influencer base: ${b} earlier run(s) added`); } catch (e) { console.error('base backfill:', e.message); }
  try { const s = B.backfillStates(); if (s.placed) console.log(`Influencer base: states found for ${s.placed} of ${s.checked} measured creators`); } catch (e) { console.error('state backfill:', e.message); }
  const n = db.recoverInterrupted();
  if (n) console.log(`${n} interrupted run(s) marked — Resume continues them.`);
  server.listen(PORT, HOST, () => console.log(`influencer++ on http://${HOST}:${server.address().port}`));
  setTimeout(checkPython, 200); setInterval(checkPython, 600000).unref();
  models.refresh().catch(() => {});
  C.testAll().then(t => { lastTest = t; }).catch(() => {});
  const shut = () => { probe.killAll(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', shut); process.on('SIGINT', shut);
}
if (require.main === module) start();
module.exports = { server, start, briefFrom };
