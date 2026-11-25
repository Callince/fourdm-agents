// Onboarding hub — drivers. Each tool is driven ONLY over its own HTTP API
// (never its database: a second process on a live node:sqlite file unlinks the
// server's journal). Two shapes of app exist:
//   team  — brief → one agent at a time → export   (strategy, performance, seo, perfaudit)
//   audit — one deploy call → staged run → reports (seoplus, seoaudit)
const T = require('./tools');

const sleep = ms => new Promise(r => setTimeout(r, ms));
class Stopped extends Error { constructor() { super('Stopped'); this.stopped = true; } }

async function call(port, method, path, body, opt = {}) {
  const headers = {};
  let payload;
  if (opt.raw) { payload = body; headers['Content-Type'] = 'application/octet-stream'; }
  else if (body != null) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(opt.timeout || 30000) });
  } catch (e) {
    const err = new Error(e.name === 'TimeoutError' ? `no answer from the app within ${Math.round((opt.timeout || 30000) / 1000)}s` : `the app on port ${port} is not reachable`);
    err.unreachable = true; throw err;
  }
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  if (!r.ok) { const err = new Error((j && j.error) || `HTTP ${r.status}`); err.status = r.status; throw err; }
  return j;
}

/* ------------------------------ brief helpers ----------------------------- */
const lines = v => String(v || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
const list = v => String(v || '').split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
const hostOf = u => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; } };
const isDomain = s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(String(s).replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''));

// "Name | domain.com", "domain.com" or "Name"  →  { name, domain }
function competitors(text) {
  return lines(text).slice(0, 8).map(l => {
    const [a, b] = l.split('|').map(s => s.trim());
    if (b) return { name: a, domain: hostOf(b) };
    if (isDomain(a)) { const d = hostOf(a); const lab = d.split('.')[0]; return { name: lab.charAt(0).toUpperCase() + lab.slice(1), domain: d }; }
    return { name: a, domain: '' };
  }).filter(c => c.name);
}
const fullUrl = u => { const s = String(u || '').trim(); return !s ? '' : /^https?:\/\//i.test(s) ? s : `https://${s}`; };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };

// Accounts the user picked for this client: { connector: [{id,name}] }
const picked = (client, src) => ((client.sources && client.sources.windsor && client.sources.windsor[src]) || []);
const ids = (client, src) => picked(client, src).map(a => String(a.id));
// The pin string the three team apps scope Windsor rows by (names AND ids).
function pinString(client) {
  const out = new Set();
  for (const src of ['searchconsole', 'googleanalytics4', 'facebook']) for (const a of picked(client, src)) { if (a.name) out.add(String(a.name)); if (a.id) out.add(String(a.id)); }
  return [...out].join(' | ');
}
function accountNotes(client) {
  const o = {};
  const pins = pinString(client); if (pins) o['windsor accounts'] = pins;
  const one = (src, k) => { const a = picked(client, src)[0]; if (a) o[k] = String(a.name || a.id); };
  one('searchconsole', 'search console'); one('googleanalytics4', 'ga4'); one('facebook', 'meta ads'); one('google_ads', 'google ads');
  return o;
}
function handlesFrom(client, tool, comps) {
  const h = { ...((client.handles && client.handles[tool] && client.handles[tool].competitors) || {}) };
  for (const c of comps) if (c.domain) h[c.name] = { ...(h[c.name] || {}), website: c.domain };
  return h;
}

/* ------------------------------ brief builders ---------------------------- */
const BRIEF = {
  strategy(client) {
    const f = client.fields, comps = competitors(f.competitors);
    return {
      brand: f.brand, url: fullUrl(f.url), category: f.category || '', competitors: comps.slice(0, 6).map(c => c.name), geography: f.geography || '',
      audience: f.audience || '', strategies: f.strategies && f.strategies.length ? f.strategies : ['competitor', 'brand', 'digital'],
      weeks_required: String(f.weeks_required || '4'), objective: f.objective || '', period: f.period || '', primary_keywords: list(f.keywords).join(', '),
      output_format: f.output_format || 'docx', skills: [], seo_accounts: accountNotes(client), competitor_handles: handlesFrom(client, 'strategy', comps),
      spec: { objective: f.objective || '', budget: f.budget || '', platforms: f.platforms || [], must_cover: f.must_cover || '', must_avoid: f.must_avoid || '' }
    };
  },
  performance(client) {
    const f = client.fields, comps = competitors(f.competitors);
    const on = ['retargeting'];
    if (String(f.influencer_brief || '').trim()) on.push('influencer');
    if (String(f.marketplace || '').trim()) on.push('marketplace');
    if (String(f.quickcom || '').trim()) on.push('quickcom');
    const platforms = [...(f.search_engines || []).map(e => `${e} Search`), ...(f.meta_platforms || []), ...(f.display ? ['Display'] : []), ...(f.dsp ? ['DSP'] : [])];
    return {
      brand: f.brand, category: f.category || '', url: fullUrl(f.url), competitors: comps.slice(0, 6).map(c => c.name), platforms, geography: f.geography || '',
      objective: f.objective || '', core_audience: f.audience || '', key_brand_message: f.key_brand_message || '', period: f.period || '',
      influencer_brief: f.influencer_brief || '', budget: f.budget || '', output_format: f.output_format || 'docx', skills: [],
      planning: { search: f.search_engines || [], display: !!f.display, meta: f.meta_platforms || [], dsp: !!f.dsp, marketplace: f.marketplace || '', quickcom: f.quickcom || '', other_platforms: '' },
      social_handles: (client.handles && client.handles.performance && client.handles.performance.social) || {},
      ad_accounts: accountNotes(client), competitor_handles: handlesFrom(client, 'performance', comps), agents_enabled: on
    };
  },
  seo(client) {
    const f = client.fields, comps = competitors(f.competitors), kw = list(f.keywords).join(', ');
    return {
      brand: f.brand, category: f.category || '', url: fullUrl(f.url), competitors: comps.slice(0, 6).map(c => c.name), geography: f.geography || '',
      audience: f.audience || '', objective: f.objective || '', period: f.period || '', primary_keywords: kw, target_keywords: kw,
      narrative: f.include_blog ? (f.blog_topic || '') : '', blog_keywords: f.include_blog ? kw : '', word_count: '1200', content_outputs: '1', blog_url: '',
      output_format: f.output_format || 'docx', skills: [], seo_accounts: accountNotes(client), competitor_handles: handlesFrom(client, 'seo', comps),
      scope: { engines: f.seo_engines || ['Google'], surfaces: f.seo_surfaces || ['Organic web'], page_types: f.page_types || [], cms: f.cms || '', cms_url: '', local_focus: f.local_focus || '', priority_urls: f.priority_urls || '', sitemap: '' }
    };
  },
  perfaudit(client) {
    const f = client.fields, d = client.sources && client.sources.direct || {};
    const wa = {};
    for (const src of Object.keys(T.SOURCES)) { const v = ids(client, src); if (v.length) wa[src] = v; }
    return {
      brand: f.brand, category: f.category || '', url: fullUrl(f.url), competitors: competitors(f.competitors).slice(0, 6).map(c => ({ name: c.name, url: c.domain ? `https://${c.domain}` : '' })),
      geography: f.geography || '', audit_start: f.audit_start || daysAgo(90), audit_end: f.audit_end || daysAgo(1), objective: f.objective || '', planned_budget: f.budget || '',
      ga4_property: d.ga4_property || '', gsc_site: d.gsc_site || '', windsor_accounts: wa, meta_ad_accounts: d.meta_ad_accounts || [],
      influencer_roster: f.influencer_roster || '', output_format: f.output_format || 'docx', skills: [],
      agents_enabled: String(f.influencer_roster || '').trim() ? ['influencer', 'verify'] : ['verify']
    };
  },
  audit(client, projectId) {
    const f = client.fields;
    const p = f.seo_period || 'last30';
    const period = p === 'single3' ? { mode: 'single', date: ymd(new Date()), months: 3 }
      : p === 'single12' ? { mode: 'single', date: ymd(new Date()), months: 12 }
      : p === 'last90' ? { mode: 'compare', a: { from: daysAgo(180), to: daysAgo(91) }, b: { from: daysAgo(90), to: daysAgo(1) } }
      : p === 'yoy' ? { mode: 'compare', a: { from: daysAgo(395), to: daysAgo(366) }, b: { from: daysAgo(30), to: daysAgo(1) } }
      : { mode: 'compare', a: { from: daysAgo(60), to: daysAgo(31) }, b: { from: daysAgo(30), to: daysAgo(1) } };
    return {
      ...(projectId ? { project_id: projectId } : {}), brand: f.brand, url: fullUrl(f.url), category: f.category || '', geo: f.geography || 'India', language: 'en',
      narrative: list(f.keywords).join(', '), competitors: competitors(f.competitors).map(c => (c.domain ? { name: c.name, domain: c.domain } : { name: c.name })),
      gsc_accounts: ids(client, 'searchconsole'), ga4_accounts: ids(client, 'googleanalytics4'), ...period
    };
  }
};

/* ------------------------------ team driver ------------------------------- */
const TEAM = {
  strategy:    { deps: true, discover: 'competitors', files: 'context' },
  performance: { deps: false, discover: 'social', files: 'context' },
  seo:         { deps: true, discover: 'competitors', files: 'context' },
  perfaudit:   { deps: false, discover: null, files: 'perfaudit' }
};

async function pollJob(ctx, port, jobId, onTick, maxMs = 75 * 60000) {
  const t0 = Date.now();
  for (;;) {
    if (ctx.stopRequested()) { await call(port, 'POST', `/api/jobs/${jobId}/stop`).catch(() => {}); throw new Stopped(); }
    let j;
    try { j = await call(port, 'GET', `/api/jobs/${jobId}`); }
    catch (e) { if (e.status === 404) { const err = new Error('The app restarted and lost this job'); err.jobLost = true; throw err; } if (!e.unreachable) throw e; j = null; }
    if (j) {
      if (onTick) onTick(j);
      if (j.done) { if (j.error) throw new Error(j.error); return j.result || {}; }
    }
    if (Date.now() - t0 > maxMs) throw new Error(`No result after ${Math.round(maxMs / 60000)} minutes`);
    await sleep(2500);
  }
}

// Which agents will run, in order, with a display name.
async function teamAgents(tool, port, projectId, client) {
  const pipe = await call(port, 'GET', '/api/pipeline');
  const all = (Array.isArray(pipe) ? pipe : pipe.agents || []).filter(a => a.key !== 'form').sort((a, b) => a.n - b.n);
  let keys;
  if (tool === 'strategy') {
    const plan = await call(port, 'GET', `/api/projects/${projectId}/plan/final`);
    keys = plan.steps.map(s => s.key);
  } else if (tool === 'seo') {
    keys = all.map(a => a.key).filter(k => client.fields.include_blog || !/^blog_/.test(k));
  } else {
    const chain = await call(port, 'GET', `/api/projects/${projectId}/chain`);
    keys = all.map(a => a.key).filter(k => chain[k] && chain[k].enabled !== false);
  }
  const by = Object.fromEntries(all.map(a => [a.key, a]));
  return keys.map(k => ({ key: k, name: (by[k] && by[k].name) || k, blocked: by[k] && by[k].blocked, estMin: by[k] && (by[k].measured_minutes || by[k].est_minutes) }));
}

async function latestRuns(port, projectId) {
  const rows = await call(port, 'GET', `/api/projects/${projectId}/runs`).catch(() => []);
  return Object.fromEntries((Array.isArray(rows) ? rows : []).map(r => [r.agent, r]));
}

async function runTeam(ctx) {
  const { run, client, tool } = ctx;
  const cfg = TEAM[tool.key], port = tool.port;
  const prep = ctx.step('prepare');

  // 1 — handles (what each app's own form discovers before saving the brief)
  if (cfg.discover && !(client.handles && client.handles[tool.key]) && !run.projectId) {
    ctx.note(prep, 'Finding the brand and competitor properties');
    try {
      const f = client.fields;
      const d = await call(port, 'POST', '/api/discover-handles', { brand: f.brand, url: fullUrl(f.url), competitors: competitors(f.competitors).map(c => c.name), category: f.category || '', geography: f.geography || '' });
      const res = await pollJob(ctx, port, d.job, j => ctx.note(prep, j.message || 'Finding properties'), 6 * 60000);
      const social = { ...(res.brand || {}) }; delete social._method; delete social.website;
      client.handles = client.handles || {}; client.handles[tool.key] = { social, competitors: res.competitors || {} };
      ctx.saveClient();
    } catch (e) { if (e.stopped) throw e; ctx.warn(`Property discovery did not finish (${e.message}); the app will resolve competitors itself.`); }
  }

  // 2 — the brief: create once, afterwards always a full overwrite
  ctx.note(prep, 'Saving the brief');
  const brief = BRIEF[tool.key](client);
  let pid = run.projectId || (client.projectIds && client.projectIds[tool.key]);
  if (pid) { try { await call(port, 'GET', `/api/projects/${pid}`); } catch { pid = null; } }
  if (!pid) { const p = await call(port, 'POST', '/api/projects', brief); pid = p.id; }
  const saved = await call(port, 'PUT', `/api/projects/${pid}`, brief);
  run.projectId = pid; client.projectIds = { ...(client.projectIds || {}), [tool.key]: pid }; ctx.saveClient();
  // Read back what the app stored — several apps drop values they dislike without an error.
  if (tool.key === 'perfaudit') {
    const want = brief.windsor_accounts, got = saved.windsor_accounts || {};
    for (const k of Object.keys(want)) if ((got[k] || []).length !== want[k].length) throw new Error(`The app did not keep the ${T.SOURCES[k].short} accounts you chose`);
    if (saved.audit_start !== brief.audit_start || saved.audit_end !== brief.audit_end) throw new Error('The app did not accept the audit dates');
  }

  // 3 — files
  const files = ctx.files();
  if (files.length) {
    const have = await call(port, 'GET', `/api/projects/${pid}/context`).catch(() => []);
    // Client documents go in as reading notes (first, so every agent sees them whole) and then their full text.
    const docs = files.filter(f => f.kind === 'doc').map(f => ({ f, parts: ctx.docParts ? ctx.docParts(f) : [] }));
    for (const d of docs) {
      if (!d.parts.length) ctx.warn(`"${d.f.name}" has no readable text and no reading notes, so the agents get nothing from it.`);
      else if (!d.parts.some(p => p.notes) && d.parts.length > 2) ctx.warn(`"${d.f.name}" is long and has no reading notes, so the agents see only the first part of it.`);
    }
    const queue = [
      ...docs.flatMap(d => d.parts.filter(p => p.notes)),
      ...files.filter(f => f.kind !== 'doc').map(f => ({ name: f.name, file: f, leads: cfg.files === 'perfaudit' && f.kind === 'leads' })),
      ...docs.flatMap(d => d.parts.filter(p => !p.notes))
    ];
    for (const q of queue) {
      ctx.note(prep, `Uploading ${q.name}`);
      const data = q.file ? ctx.readFile(q.file) : q.data;
      if (!q.leads && Array.isArray(have) && have.some(h => h.filename === q.name && h.bytes === data.length)) continue;
      const out = await call(port, 'POST', `/api/projects/${pid}/${q.leads ? 'leads' : 'context'}?name=${encodeURIComponent(q.name)}`, data, { raw: true, timeout: 120000 });
      if (q.leads && out.preview && out.preview.error) ctx.warn(`Lead file "${q.name}": ${out.preview.error}`);
      else if (!q.leads && out.chars === 0) ctx.warn(`"${q.name}" could not be read as text, so the agents will not see its contents.`);
    }
  }

  // 4 — plan
  const agents = await teamAgents(tool.key, port, pid, client);
  const blocked = agents.find(a => a.blocked);
  if (blocked) throw new Error(`${blocked.name} cannot run: ${blocked.blocked}`);
  ctx.plan(agents.map(a => ({ key: a.key, name: a.name, estMin: a.estMin })));
  ctx.done(prep);

  // 5 — agents, strictly one at a time
  for (const a of agents) {
    const st = ctx.step(a.key);
    if (st.status === 'done') continue;
    ctx.start(st);
    const before = await latestRuns(port, pid);
    let fresh = !!(before[a.key] && before[a.key].mode === 'degraded'), mode = null, lastErr = null;
    for (let attempt = 0; attempt < 2 && !mode; attempt++) {
      const q = [cfg.deps ? 'deps=0' : '', (fresh || attempt > 0) ? 'fresh=1' : ''].filter(Boolean).join('&');
      try {
        const r = await call(port, 'POST', `/api/projects/${pid}/run/${a.key}${q ? '?' + q : ''}`);
        st.jobId = r.job; ctx.save();
        const res = await pollJob(ctx, port, r.job, j => ctx.note(st, j.message, j.progress));
        const last = Array.isArray(res.agents) ? res.agents[res.agents.length - 1] : res;
        if (last && last.error) throw new Error(last.error);
        const m = (last && last.mode) || 'live';
        if (m === 'degraded') { lastErr = new Error((last && last.summary) || 'the agent could not complete'); ctx.note(st, 'Agent could not complete; retrying once from scratch'); continue; }
        mode = m;
      } catch (e) {
        if (e.stopped) throw e;
        if (e.jobLost) {
          const now = await latestRuns(port, pid);
          if (now[a.key] && (!before[a.key] || now[a.key].id > before[a.key].id) && now[a.key].mode !== 'degraded') { mode = now[a.key].mode; break; }
        }
        lastErr = e;
        if (/api key|key configured|waiting for|switched off|budget/i.test(e.message)) break;   // not worth a blind retry
      }
    }
    if (!mode) { ctx.fail(st, lastErr ? lastErr.message : 'did not complete'); throw new Error(`${a.name}: ${lastErr ? lastErr.message : 'did not complete'}`); }
    st.mode = mode; ctx.done(st, mode === 'cached' ? 'Reused from an identical earlier run' : null);
  }

  // 6 — what the agents themselves flagged as not grounded
  await teamGaps(ctx, port, pid, agents);

  // 7 — the deliverable
  const ex = ctx.step('export'); ctx.start(ex);
  run.output = await teamExport(ctx, port, pid, client.fields.output_format || 'docx');
  ctx.done(ex);
}

async function teamExport(ctx, port, pid, format) {
  const j = await call(port, 'POST', `/api/projects/${pid}/export`, { format });
  const res = await pollJob(ctx, port, j.job, null, 15 * 60000);
  return { format: res.format || format, filename: res.filename, bytes: res.bytes, path: `/api/outputs/${res.id}/download` };
}

async function teamGaps(ctx, port, pid, agents) {
  const seen = new Set();
  for (const a of agents) {
    const r = await call(port, 'GET', `/api/projects/${pid}/runs/${a.key}`).catch(() => null);
    const secs = (r && r.data && r.data.sections) || [];
    for (const s of secs) {
      if (!/^\s*⚠/.test(s.heading || '')) continue;
      const detail = (s.bullets || []).slice(0, 4).join(' · ') || String(s.text || '').slice(0, 400);
      const key = s.heading + '|' + detail;
      if (seen.has(key)) continue; seen.add(key);
      ctx.gap({ where: a.name, what: s.heading.replace(/^\s*⚠\s*/, ''), detail });
    }
    const src = secs.find(s => /sources\s*&\s*method/i.test(s.heading || ''));
    const txt = src ? [...(src.bullets || []), src.text || ''].join(' ') : '';
    const m = txt.match(/Windsor\.ai[^·\n]*?NO connected account[^.·\n]*/i);
    if (m && !seen.has('w')) { seen.add('w'); ctx.gap({ where: a.name, what: 'No first-party account matched', detail: m[0] }); }
  }
  if (ctx.tool.key === 'perfaudit') {
    const d = await call(port, 'GET', `/api/projects/${pid}/dashboard`).catch(() => null);
    for (const p of (d && d.snapshot && d.snapshot.provenance) || []) {
      if (/^(none|not connected|no matching account)/i.test(p.via || '')) ctx.gap({ where: 'Data snapshot', what: `${p.source}: ${p.via}`, detail: p.detail || '' });
    }
  }
}

/* ------------------------------ audit driver ------------------------------ */
async function runAudit(ctx) {
  const { run, client, tool } = ctx, port = tool.port;
  const prep = ctx.step('prepare');
  ctx.plan(T.STAGES.map(k => ({ key: k, name: T.STAGE_NAMES[k] })));

  if (!run.appRunId) {
    if (tool.key === 'seoaudit') {
      const e = await call(port, 'GET', '/api/engine');
      if (e.spend && e.spend.capped) throw new Error(`The AI engine budget is used up (today $${e.spend.today} of $${e.spend.daily_cap}, month $${e.spend.month} of $${e.spend.monthly_cap}). The audit would run with no AI write-ups, so it was not started.`);
    }
    for (let i = 0; ; i++) {                       // these apps share globals between runs: one at a time
      const h = await call(port, 'GET', '/api/health');
      if (!h.running || !h.running.length) break;
      if (ctx.stopRequested()) throw new Stopped();
      if (i > 360) throw new Error('Another audit has been running in this app for over an hour');
      ctx.note(prep, 'Waiting for another audit in this app to finish'); await sleep(10000);
    }
    ctx.note(prep, 'Starting the audit');
    const d = await call(port, 'POST', '/api/deploy', BRIEF.audit(client, client.projectIds && client.projectIds[tool.key]), { timeout: 60000 });
    run.appRunId = d.run_id; run.projectId = d.project_id;
    client.projectIds = { ...(client.projectIds || {}), [tool.key]: d.project_id }; ctx.saveClient(); ctx.save();
  }
  ctx.done(prep);

  let resumed = false;
  for (;;) {
    if (ctx.stopRequested()) { await call(port, 'POST', `/api/runs/${run.appRunId}/stop`).catch(() => {}); throw new Stopped(); }
    let r; try { r = await call(port, 'GET', `/api/runs/${run.appRunId}`, null, { timeout: 60000 }); } catch (e) { if (!e.unreachable) throw e; await sleep(5000); continue; }
    const doneStages = new Map((r.stages || []).map(s => [s.stage, s]));
    const lastLog = (r.log || []).filter(l => l.msg && !l.heartbeat).slice(-1)[0];
    for (const k of T.STAGES) {
      const st = ctx.step(k);
      if (doneStages.has(k)) { if (st.status !== 'done') { st.tookMs = doneStages.get(k).ms; ctx.done(st); } }
      else if (r.running && (k === r.run.stage || T.STAGES.slice(0, T.STAGES.indexOf(k)).every(p => doneStages.has(p))) && st.status === 'pending') ctx.start(st);
    }
    if (lastLog) ctx.message(lastLog.msg);
    const s = r.run.status;
    if (!r.running && s === 'done' && r.dashboard) { await auditFinish(ctx, port, r); return; }
    if (!r.running && (s === 'interrupted' || s === 'stopped') && !resumed) { resumed = true; await call(port, 'POST', `/api/runs/${run.appRunId}/resume`, {}).catch(() => {}); await sleep(4000); continue; }
    if (!r.running && s !== 'queued' && s !== 'running' && s !== 'done') throw new Error(r.run.error || `The audit ended as "${s}"`);
    await sleep(5000);
  }
}

async function auditFinish(ctx, port, r) {
  const { run, client } = ctx, d = r.dashboard, m = d.measurement || {};
  if (r.run.error) ctx.warn(r.run.error);
  for (const n of m.not_measured || []) ctx.gap({ where: 'Measurement', what: 'Not measured', detail: typeof n === 'string' ? n : JSON.stringify(n) });
  if (m.search_console === false) ctx.gap({ where: 'Measurement', what: 'Search Console was not read', detail: 'Clicks, impressions and CTR are estimates, not measured.' });
  const ex = ctx.step('export'); ctx.start(ex);
  run.output = await auditExport(ctx, port, run.appRunId, client.fields.output_format || 'docx', true);
  ctx.done(ex);
}

// The app renders its four report files in the background after "done"; some
// never arrive (xlsx was missing on recent runs), so wait briefly then ask.
async function auditExport(ctx, port, appRunId, format, waitFirst) {
  const find = async () => { const r = await call(port, 'GET', `/api/runs/${appRunId}`, null, { timeout: 60000 }); return (r.exports || []).filter(e => e.format === format).slice(-1)[0]; };
  let e = await find();
  for (let i = 0; !e && waitFirst && i < 18; i++) { if (ctx.stopRequested && ctx.stopRequested()) throw new Stopped(); await sleep(10000); e = await find(); }
  if (!e) { const x = await call(port, 'POST', `/api/runs/${appRunId}/export`, { format }, { timeout: 10 * 60000 }); return { format, filename: String(x.file || '').split('/').pop(), bytes: x.bytes, path: x.url, folder: x.folder }; }
  return { format, filename: e.file, bytes: e.bytes, path: `/api/exports/file/${e.id}`, folder: e.folder };
}

/* ------------------------------ public surface ---------------------------- */
async function execute(ctx) { return ctx.tool.kind === 'audit' ? runAudit(ctx) : runTeam(ctx); }

// A file in another format, built on demand after the run.
async function exportAs(tool, run, format) {
  const ctx = { stopRequested: () => false };
  return tool.kind === 'audit' ? auditExport(ctx, tool.port, run.appRunId, format, false) : teamExport(ctx, tool.port, run.projectId, format);
}

// What the output panel shows inline.
async function preview(tool, run) {
  if (tool.kind === 'audit') {
    const r = await call(tool.port, 'GET', `/api/runs/${run.appRunId}`, null, { timeout: 60000 });
    const d = r.dashboard || {};
    return { kind: 'audit', health: d.health, healthAfter: d.healthAfter, scores: d.scores || {}, severity: d.severity || {},
      findings: (d.topFindings || []).slice(0, 12).map(f => ({ title: f.title, severity: f.severity, audit: f.audit, affected: f.affected })),
      measured: { search_console: !!(d.measurement && d.measurement.search_console), ga4: !!(d.measurement && d.measurement.ga4) }, appUrl: `http://localhost:${tool.port}/#/run/${run.appRunId}/overview` };
  }
  const rows = await call(tool.port, 'GET', `/api/projects/${run.projectId}/runs`);
  const names = Object.fromEntries((run.steps || []).map(s => [s.key, s.name]));
  const order = (run.steps || []).map(s => s.key);
  const agents = (Array.isArray(rows) ? rows : []).filter(x => names[x.agent]).sort((a, b) => order.indexOf(a.agent) - order.indexOf(b.agent))
    .map(x => ({ key: x.agent, name: names[x.agent], mode: x.mode, summary: x.summary }));
  return { kind: 'team', agents, appUrl: `http://localhost:${tool.port}/` };
}
async function agentOutput(tool, run, key) {
  if (!/^[a-z_]+$/.test(key)) throw new Error('bad agent');
  const r = await call(tool.port, 'GET', `/api/projects/${run.projectId}/runs/${key}`);
  return { summary: r.summary, mode: r.mode, sections: (r.data && r.data.sections) || [] };
}

// Is the app able to run at all, and can it see Windsor?  (No side effects.)
async function status(tool) {
  const out = { up: false, llm: false, windsor: false, note: '' };
  try {
    if (tool.kind === 'audit') {
      const s = await call(tool.port, 'GET', '/api/state', null, { timeout: 20000 });
      const a = s.available || {};
      out.up = true; out.windsor = !!a.windsor; out.llm = tool.key === 'seoaudit' ? !!a.engine : !!(a.openrouter || a.anthropic);
      out.busy = !!(s.running && s.running.length);
      if (tool.key === 'seoaudit') {
        const e = await call(tool.port, 'GET', '/api/engine').catch(() => null);
        if (e && e.spend && e.spend.capped) { out.llm = false; out.note = `AI engine budget used up (today $${e.spend.today} of $${e.spend.daily_cap})`; }
      }
    } else if (tool.key === 'perfaudit') {
      const s = await call(tool.port, 'GET', '/api/settings');
      out.up = true; out.windsor = !!s.windsor_configured; out.llm = !!s.openrouter_configured; out.google = !!s.google_configured; out.meta = !!s.meta_configured;
    } else {
      const h = await call(tool.port, 'GET', '/api/health');
      out.up = true; out.windsor = !!(h.data && h.data.windsor); out.llm = h.openrouter === 'connected';
    }
  } catch (e) { out.note = out.up ? e.message : 'not running'; }
  return out;
}

module.exports = { call, execute, exportAs, preview, agentOutput, status, Stopped, BRIEF, competitors, fullUrl, hostOf };
