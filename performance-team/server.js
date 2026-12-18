// Performance Marketing - Team — backend server. Zero external dependencies
// (Node 22.5+). Serves the SPA from /public and exposes the REST API for the
// 10-agent network: the brief form + database, the agent runners with their
// per-agent model selection, live data sources, and document export.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const llm = require('./agents/llm');
const { AGENTS, OPTIONAL, isOptional } = require('./agents/pipeline');
const { TIER_LABEL } = require('./agents/models');  // every agent: 'Deep research'
const { SKILLS } = require('./agents/skills');
const { buildReport, collectEdits, applySection } = require('./agents/report');
const sharpen = require('./agents/sharpen');
const data = require('./agents/data');
const context = require('./agents/context');
const cancel = require('./agents/cancel');
const fsx = require('./agents/fsx');
const discover = require('./agents/discover');
const crawlers = require('./agents/crawlers');

const OUT_DIR = path.join(__dirname, 'data', 'outputs');
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* exists */ }

// Wired pipeline agents (2–10). Agent 1 (form) is the brief itself.
const agentModules = {
  brand_research: require('./agents/brandResearch'),
  objective:      require('./agents/objective'),
  audit_brand:    require('./agents/auditBrand'),
  audit_comp:     require('./agents/auditComp'),
  algorithm:      require('./agents/algorithm'),
  strategy:       require('./agents/strategy'),
  retargeting:    require('./agents/retargeting'),
  media_plan:     require('./agents/mediaPlan'),
  influencer:     require('./agents/influencer'),
  marketplace:    require('./agents/marketplace'),
  quickcom:       require('./agents/quickcom'),
  verify:         require('./agents/verify')
};
// Pipeline execution order: strictly top to bottom, exactly as the agents are
// numbered and displayed (2 → 12). Agents run ONE AT A TIME, never in parallel,
// so that every agent can read the finished output of every agent before it and
// build its comprehensive context from the whole chain.
//
// This ordering also satisfies every declared `consumes` dependency:
//   3 needs 2 · 7 needs 2,3,4,5,6 · 8 needs 3,7 · 9 needs 7,8 · 10 needs 7,9
//   11 and 12 need 2,6,7 — all of which have already run by the time they start.
const RUN_ORDER = AGENTS.filter(a => agentModules[a.key]).map(a => a.key);

const PORT = process.env.PORT || 4810;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async job registry ------------------------------------------------------
const jobs = {};
let jobSeq = 0;
function startJob(kind, fn) {
  const id = `job_${++jobSeq}_${kind}`;
  // Every job carries a cancel token so the user can stop it from the UI. The
  // token is ambient for the whole async call tree (see agents/cancel.js), so
  // any in-flight HTTP request is destroyed the moment Stop is pressed.
  const token = new cancel.CancelToken();
  jobs[id] = { id, kind, progress: 0, message: 'Starting…', done: false, error: null, result: null, cancel: token, stopped: false };
  const progress = (p, m) => { jobs[id].progress = p; if (m) jobs[id].message = m; };
  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  cancel.withCancel(token, () => fn(progress))
    .then(result => { jobs[id].progress = 100; jobs[id].done = true; jobs[id].result = result; expire(); })
    .catch(err => { jobs[id].done = true; jobs[id].error = err.message; expire(); });
  return id;
}

// ---- helpers -----------------------------------------------------------------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((resolve, reject) => {
  let d = '';
  req.on('data', c => { d += c; if (d.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
});
// Raw binary body reader for file uploads (any extension). Capped at 25 MB.
const readRaw = (req, max = 25 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', d => { size += d.length; if (size > max) { req.destroy(); reject(new Error('File too large (max 25 MB)')); } else chunks.push(d); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

const OUTPUT_FORMATS = ['pptx', 'docx', 'xlsx', 'pdf'];
const asArray = v => Array.isArray(v)
  ? v.map(x => String(x).trim()).filter(Boolean)
  : String(v || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);

// Serialize a project row for the client (JSON columns → arrays/objects).
function outProject(row) {
  if (!row) return row;
  const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  return {
    ...row,
    competitors: parse(row.competitors, []),
    platforms: parse(row.platforms, []),
    skills: parse(row.skills, []),
    planning: parse(row.planning, {}),
    social_handles: parse(row.social_handles, {}),
    competitor_handles: parse(row.competitor_handles, {}),
    ad_accounts: parse(row.ad_accounts, {}),
    // null (never set) means every optional agent is on.
    agents_enabled: row.agents_enabled == null ? OPTIONAL.slice() : parse(row.agents_enabled, OPTIONAL.slice())
  };
}

// The agents this brief actually runs: every compulsory agent, plus the optional
// ones the user has ticked.
function enabledFor(project) {
  const on = new Set(project && project.agents_enabled ? project.agents_enabled : OPTIONAL);
  return RUN_ORDER.filter(k => !isOptional(k) || on.has(k));
}

// Parse a "key: value" textarea (one per line) into a { key: value } map.
function parseKV(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  const map = {};
  for (const line of String(v || '').split(/[\n,]+/)) {
    const m = line.match(/^\s*([a-z0-9 ._()/+-]+?)\s*[:=]\s*(.+?)\s*$/i);
    if (m) map[m[1].trim().toLowerCase()] = m[2].trim();
  }
  return map;
}

// The Planning Requirement tick-box matrix. Unticked options are simply absent.
const SEARCH_ENGINES = ['Google', 'Bing', 'Yahoo', 'Yandex', 'Baidu'];
const META_PLATFORMS = ['Facebook', 'Instagram'];
function parsePlanning(v) {
  const b = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  const pick = (list, sel) => {
    const set = new Set(asArray(sel).map(s => s.toLowerCase()));
    return list.filter(x => set.has(x.toLowerCase()));
  };
  return {
    search: pick(SEARCH_ENGINES, b.search),
    display: !!b.display,
    meta: pick(META_PLATFORMS, b.meta),
    dsp: !!b.dsp,
    marketplace: String(b.marketplace || '').trim(),
    quickcom: String(b.quickcom || '').trim(),
    other_platforms: String(b.other_platforms || '').trim()
  };
}

const getProject = id => outProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(id));

// Build the field set from a submitted/edited brief body.
function briefFields(b) {
  const fmt = OUTPUT_FORMATS.includes(String(b.output_format || '').toLowerCase())
    ? String(b.output_format).toLowerCase() : 'pptx';
  return {
    brand: String(b.brand || '').trim(),
    category: String(b.category || '').trim(),
    url: String(b.url || '').trim(),
    competitors: JSON.stringify(asArray(b.competitors)),
    platforms: JSON.stringify(asArray(b.platforms)),
    geography: String(b.geography || '').trim(),
    objective: String(b.objective || '').trim(),
    core_audience: String(b.core_audience || '').trim(),
    planning: JSON.stringify(parsePlanning(b.planning)),
    key_brand_message: String(b.key_brand_message || '').trim(),
    period: String(b.period || '').trim(),
    influencer_brief: String(b.influencer_brief || '').trim(),
    budget: String(b.budget || '').trim(),
    output_format: fmt,
    skills: JSON.stringify(asArray(b.skills)),
    social_handles: JSON.stringify(parseKV(b.social_handles)),
    competitor_handles: JSON.stringify(b.competitor_handles && typeof b.competitor_handles === 'object' ? b.competitor_handles : {}),
    // Only optional agents can be switched off; anything else is ignored.
    agents_enabled: JSON.stringify(
      b.agents_enabled === undefined ? OPTIONAL.slice() : asArray(b.agents_enabled).filter(k => isOptional(k))),
    ad_accounts: JSON.stringify(parseKV(b.ad_accounts))
  };
}

// ---- API routes ---------------------------------------------------------------
const routes = {
  'GET /api/health': async () => ({
    ok: true,
    openrouter: llm.hasOpenRouter() ? 'connected' : 'no key',
    anthropic: llm.hasAnthropic() ? 'connected' : 'no key',
    brain_chars: llm.getBrain().length,
    data: { apify: data.hasApify(), dataforseo: data.hasDFS(), windsor: data.hasWindsor() }
  }),

  'GET /api/settings': async () => ({
    openrouter_configured: llm.hasOpenRouter(),
    anthropic_configured: llm.hasAnthropic(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: llm.getBrain().length,
    apify_configured: data.hasApify(),
    dfs_login: getSetting('dfs_login') || '',
    dfs_configured: data.hasDFS(),
    windsor_configured: data.hasWindsor(),
    // Actors are auto-configured per platform (no manual entry needed).
    apify_actors_auto: Object.fromEntries(Object.entries(data.APIFY_ACTORS).map(([k, v]) => [k, v.actor])),
    crawlers_enabled: crawlers.enabled(),
    agent_models: AGENTS.map(a => ({
      key: a.key, n: a.n, name: a.name,
      tier_label: TIER_LABEL,
      model: llm.modelFor(a.key),
      provider: llm.providerOf(llm.modelFor(a.key)),
      options: llm.optionsFor(a.key)
    }))
  }),
  'POST /api/settings': async (req) => {
    const b = await readBody(req);
    if (b.anthropic_key !== undefined) setSetting('anthropic_key', b.anthropic_key);
    if (b.openrouter_key) setSetting('openrouter_key', b.openrouter_key);
    if (b.project_brain !== undefined) setSetting('project_brain', b.project_brain);
    if (b.apify_token) setSetting('apify_token', b.apify_token);
    if (b.dfs_login !== undefined) setSetting('dfs_login', b.dfs_login);
    if (b.dfs_password) setSetting('dfs_password', b.dfs_password);
    if (b.windsor_api_key) setSetting('windsor_api_key', b.windsor_api_key);
    if (b.apify_actors && typeof b.apify_actors === 'object')
      for (const [k, v] of Object.entries(b.apify_actors)) setSetting(`apify_actor_${k}`, v);
    if (b.agent_models && typeof b.agent_models === 'object')
      for (const [k, v] of Object.entries(b.agent_models)) setSetting(`model_${k}`, v);
    return {
      ok: true, openrouter_configured: llm.hasOpenRouter(), anthropic_configured: llm.hasAnthropic(),
      brain_chars: llm.getBrain().length, apify_configured: data.hasApify(),
      dfs_configured: data.hasDFS(), windsor_configured: data.hasWindsor()
    };
  },

  // The 10-agent pipeline registry (models + roles + status + runnability).
  'GET /api/pipeline': async () => AGENTS.map(a => ({
    ...a,
    tier_label: TIER_LABEL,
    model: llm.modelFor(a.key),
    provider: llm.providerOf(llm.modelFor(a.key)),
    options: llm.optionsFor(a.key),
    runnable: a.key === 'form' ? true : llm.agentRunnable(a.key),
    blocked: a.key === 'form' ? '' : llm.blockedReason(a.key)
  })),

  // Set the model for one agent (the per-agent dropdown in the runner).
  'POST /api/agent-model': async (req) => {
    const b = await readBody(req);
    const key = String(b.agent || '');
    if (!AGENTS.find(a => a.key === key)) throw new Error(`Unknown agent: ${key}`);
    setSetting(`model_${key}`, String(b.model || '').trim());
    const model = llm.modelFor(key);
    return { ok: true, agent: key, model, provider: llm.providerOf(model), name: llm.nameFor(model),
             runnable: llm.agentRunnable(key), blocked: llm.blockedReason(key) };
  },

  // Auto-discover the official social handles for the brand and every
  // competitor. The form calls this itself as the user types — the social
  // handles section is never something the user has to fill in.
  'POST /api/discover-handles': async (req) => {
    const b = await readBody(req);
    const brand = String(b.brand || '').trim();
    if (!brand) throw new Error('Brand is required');
    const competitors = asArray(b.competitors);
    const jobId = startJob('discover', (progress) =>
      discover.discoverAll({
        brand,
        url: String(b.url || '').trim(),
        competitors,
        category: String(b.category || '').trim(),
        geography: String(b.geography || '').trim()
      }, progress));
    return { job: jobId };
  },

  // Skills catalog for the Agent 1 form.
  'GET /api/skills': async () => SKILLS,

  // Planning Requirement option lists (drives the tick-boxes).
  'GET /api/planning-options': async () => ({ search: SEARCH_ENGINES, meta: META_PLATFORMS }),

  // Project Brain files (global brand knowledge folder).
  'GET /api/brain': async () => ({ files: llm.listBrainFiles(), brain_chars: llm.getBrain().length }),

  // Distinct brands with their most recent brief id — powers auto-fill.
  'GET /api/brands': async () => db.prepare(
    `SELECT brand, MAX(id) AS latest_id, COUNT(*) AS briefs, MAX(updated_at) AS updated_at
     FROM projects GROUP BY brand ORDER BY updated_at DESC`).all(),

  // Latest brief for a brand (case-insensitive) — used to prefill the form.
  'GET /api/brands/latest': async (req, _id, q) => {
    const brand = (q.get('brand') || '').trim();
    if (!brand) throw new Error('brand query param required');
    const row = db.prepare(
      'SELECT * FROM projects WHERE lower(brand) = lower(?) ORDER BY id DESC LIMIT 1').get(brand);
    return { found: !!row, project: outProject(row) };
  },

  // Everything ever produced for a brand — the brand-level archive.
  'GET /api/brands/runs': async (req, _id, q) => {
    const brand = (q.get('brand') || '').trim();
    if (!brand) throw new Error('brand query param required');
    return db.prepare(
      `SELECT id, project_id, agent, model, mode, summary, created_at
       FROM runs WHERE lower(brand) = lower(?) AND status = 'done'
       ORDER BY id DESC LIMIT 200`).all(brand);
  },

  // Create a brief (a fresh run of Agent 1).
  'POST /api/projects': async (req) => {
    const b = await readBody(req);
    const f = briefFields(b);
    if (!f.brand) throw new Error('Brand is required');
    const cols = Object.keys(f);
    const r = db.prepare(
      `INSERT INTO projects(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`
    ).run(...cols.map(c => f[c]));
    return getProject(Number(r.lastInsertRowid));
  },
  'GET /api/projects': async () => db.prepare(
    'SELECT * FROM projects ORDER BY id DESC LIMIT 50').all().map(outProject),

  'GET /api/projects/:id': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    return p;
  },
  // Update an existing brief (editable per spec).
  'PUT /api/projects/:id': async (req, id) => {
    if (!getProject(id)) throw new Error('Brief not found');
    const b = await readBody(req);
    const f = briefFields(b);
    if (!f.brand) throw new Error('Brand is required');
    const cols = Object.keys(f);
    db.prepare(
      `UPDATE projects SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...cols.map(c => f[c]), id);
    return getProject(id);
  },

  // Runs recorded against a project (retrievable per agent run) — latest per agent.
  'GET /api/projects/:id/runs': async (req, id) => {
    const rows = db.prepare(
      `SELECT r.id,r.agent,r.model,r.status,r.mode,r.summary,r.created_at
       FROM runs r
       JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? GROUP BY agent) latest
         ON latest.mid = r.id
       WHERE r.project_id = ?`).all(id, id);
    const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
    return rows.sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99));
  },

  // Which agents already have a stored result for THIS brief's exact inputs —
  // i.e. what a "Run" would serve from the database without spending tokens.
  'GET /api/projects/:id/cached': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    const out = {};
    for (const key of RUN_ORDER) {
      const hit = db.prepare(
        `SELECT id FROM runs WHERE cache_key = ? AND status = 'done' AND COALESCE(mode,'') <> 'degraded' AND data <> '{}' AND data <> '' LIMIT 1`
      ).get(cacheKeyFor(p, key));
      out[key] = !!hit;
    }
    return out;
  },

  // Chain status per agent: does it have output, and is it blocked waiting for
  // agents above it? Drives the "waiting" state in the runner.
  'GET /api/projects/:id/chain': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Brief not found');
    const done = completedAgents(id);
    const order = enabledFor(project);
    const out = {};
    RUN_ORDER.forEach((key) => {
      const enabled = order.includes(key);
      const i = order.indexOf(key);
      const missing = enabled ? order.slice(0, i).filter(k => !done.has(k)) : [];
      out[key] = {
        done: done.has(key),
        enabled,
        optional: isOptional(key),
        blocked: enabled && missing.length > 0,
        missing,
        missingNames: missing.map(agentName)
      };
    });
    return out;
  },

  // Switch an optional agent on or off for this brief.
  'POST /api/projects/:id/agents': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Brief not found');
    const b = await readBody(req);
    const key = String(b.agent || '');
    if (!isOptional(key)) throw new Error(`${agentName(key) || key} is a compulsory agent and cannot be switched off`);
    const on = new Set(project.agents_enabled || OPTIONAL);
    if (b.enabled) on.add(key); else on.delete(key);
    const list = OPTIONAL.filter(k => on.has(k));
    db.prepare("UPDATE projects SET agents_enabled = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(list), id);
    return { ok: true, agents_enabled: list };
  },

  // Generated deliverable files for a project.
  'GET /api/projects/:id/outputs': async (req, id) =>
    db.prepare('SELECT id,title,format,filename,summary,created_at FROM outputs WHERE project_id = ? ORDER BY id DESC').all(id),

  // Context files attached to a brief.
  'GET /api/projects/:id/context': async (req, id) => context.listFiles(id)
};

// ---- agent run helpers --------------------------------------------------------
// Latest run per agent, parsed, in pipeline order — the context for downstream agents.
function priorRunsFor(projectId) {
  const rows = db.prepare(
    `SELECT r.agent, r.summary, r.data FROM runs r
     JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? AND status = 'done' GROUP BY agent) latest
       ON latest.mid = r.id`).all(projectId);
  const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
  return rows
    .sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99))
    .map(r => ({ agent: r.agent, summary: r.summary, data: r.data }));
}

// ---- chain integrity ----------------------------------------------------------
// The network is a chain: every agent builds on the complete output of every
// agent above it. So an agent may only start once ALL of its predecessors have a
// finished output for this brief. If one breaks, everything below it WAITS for
// it rather than running on an incomplete context and quietly producing weaker
// work built on a hole.
function completedAgents(projectId) {
  return new Set(db.prepare(
    "SELECT DISTINCT agent FROM runs WHERE project_id = ? AND status = 'done' AND data <> '{}' AND data <> ''"
  ).all(projectId).map(r => r.agent));
}
// The agents above `agentKey` in the chain that have no output yet. Only agents
// this brief actually runs count — an optional agent the user switched off must
// never hold up the ones below it.
function missingPredecessors(project, agentKey) {
  const order = enabledFor(project);
  const i = order.indexOf(agentKey);
  if (i <= 0) return [];
  const done = completedAgents(project.id);
  return order.slice(0, i).filter(k => !done.has(k));
}
const agentName = key => (AGENTS.find(a => a.key === key) || {}).name || key;

// Latest run per agent (with model/mode + parsed data), in pipeline order — for export.
function orderedRuns(projectId) {
  const rows = db.prepare(
    `SELECT r.agent, r.model, r.mode, r.summary, r.data FROM runs r
     JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? AND status = 'done' GROUP BY agent) latest
       ON latest.mid = r.id`).all(projectId);
  const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
  return rows
    .sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99))
    .map(r => { let d; try { d = JSON.parse(r.data); } catch { d = {}; } return { agent: r.agent, model: r.model, mode: r.mode, summary: r.summary, data: d }; });
}

// Build + persist the deliverable file for a project in the given format.
function exportProject(projectId, format) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const runs = orderedRuns(projectId);
  const fmt = format || project.output_format || 'pptx';
  const dateStr = new Date().toISOString().slice(0, 10);
  const { buffer, filename, fmt: usedFmt } = buildReport(project, runs, fmt, dateStr);
  const dir = path.join(OUT_DIR, String(projectId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), buffer);
  const title = `${project.brand} Performance Marketing Strategy`;
  const r = db.prepare(
    'INSERT INTO outputs(project_id,agent,title,format,filename,summary) VALUES(?,?,?,?,?,?)'
  ).run(projectId, 'report', title, usedFmt, filename, `${runs.length} agents · ${(buffer.length / 1024).toFixed(0)} KB`);
  return { id: Number(r.lastInsertRowid), filename, format: usedFmt, agents: runs.length, bytes: buffer.length };
}

// Canonical input fingerprint for an agent run: the brand + every brief input +
// attached context + Project Brain + the selected model. An identical
// fingerprint means the stored output is still valid, so the agent is NOT re-run
// unless the user explicitly asks for it.
function canonicalInputs(project) {
  const sort = a => Array.isArray(a) ? [...a].map(x => String(x).trim()).sort() : a;
  const sortMap = m => (m && typeof m === 'object')
    ? Object.keys(m).sort().reduce((o, k) => (o[k] = m[k], o), {}) : {};
  const pl = project.planning && typeof project.planning === 'object' ? project.planning : {};
  return {
    brand: (project.brand || '').trim().toLowerCase(),
    category: (project.category || '').trim(),
    url: (project.url || '').trim(),
    competitors: sort(project.competitors),
    platforms: sort(project.platforms),
    geography: (project.geography || '').trim(),
    objective: (project.objective || '').trim(),
    core_audience: (project.core_audience || '').trim(),
    planning: {
      search: sort(pl.search || []), display: !!pl.display, meta: sort(pl.meta || []), dsp: !!pl.dsp,
      marketplace: (pl.marketplace || '').trim(), quickcom: (pl.quickcom || '').trim(),
      other_platforms: (pl.other_platforms || '').trim()
    },
    key_brand_message: (project.key_brand_message || '').trim(),
    period: (project.period || '').trim(),
    influencer_brief: (project.influencer_brief || '').trim(),
    budget: (project.budget || '').trim(),
    output_format: project.output_format,
    skills: sort(project.skills),
    social_handles: sortMap(project.social_handles),
    competitor_handles: sortMap(project.competitor_handles),
    ad_accounts: sortMap(project.ad_accounts)
  };
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cacheKeyFor(project, agentKey) {
  return sha(JSON.stringify({
    agent: agentKey,
    model: llm.modelFor(agentKey),
    inputs: canonicalInputs(project),
    context: context.contextText(project.id),
    brain: llm.getBrain()
  }));
}

// Execute one agent against a project and persist the result to the runs table.
// If a prior completed run exists with the SAME input fingerprint (same brand +
// identical inputs + brain + context + model), reuse it — no model call, no
// tokens — unless opts.fresh forces a re-run.
async function executeAgent(projectId, agentKey, progress, opts = {}) {
  const mod = agentModules[agentKey];
  if (!mod) throw new Error(`Unknown agent: ${agentKey}`);
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');

  // A switched-off agent doesn't run at all, even if asked directly.
  if (isOptional(agentKey) && !enabledFor(project).includes(agentKey)) {
    throw new Error(`${agentName(agentKey)} is switched off for this brief. Tick it in the runner to include it.`);
  }

  // Chain gate: refuse to start until every agent above this one has output.
  // Running with a hole in the context is worse than waiting — the whole point
  // of the chain is that each agent reasons over the complete work before it.
  const missing = opts.skipGate ? [] : missingPredecessors(project, agentKey);
  if (missing.length) {
    throw new Error(
      `Waiting for ${missing.map(agentName).join(', ')} — this agent needs the finished output of every agent above it. ` +
      `Run ${missing.length > 1 ? 'those agents' : 'that agent'} first, then run this one.`);
  }

  const model = llm.modelFor(agentKey);
  const key = cacheKeyFor(project, agentKey);

  if (!opts.fresh) {
    const hit = db.prepare(
      `SELECT summary, data FROM runs WHERE cache_key = ? AND status = 'done' AND COALESCE(mode,'') <> 'degraded' AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`
    ).get(key);
    if (hit) {
      progress(100, 'Retrieved from the database (no tokens used)');
      const r = db.prepare(
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, agentKey, model, 'done', 'cached', hit.summary, hit.data, key);
      db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
      return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode: 'cached', summary: hit.summary, cached: true };
    }
  }

  const prior = priorRunsFor(projectId);
  let out, mode, summary;
  try { ({ data: out, mode, summary } = await mod.run(project, prior, progress)); }
  catch (e) {
    if (/api key|key configured|no .*key/i.test(e.message || '')) throw e;   // genuine config error — surface it
    // A Stop is not a failure: write nothing, and let run-all halt instead of degrading every agent below.
    if (cancel.aborted()) throw e;
    out = { summary: `${agentKey} — could not complete (degraded): ${e.message}`, sections: [{ heading: '⚠ This agent could not complete', text: `An unexpected error degraded this agent so the run could continue: ${e.message}. Nothing was fabricated — ReRun this agent; every other agent is unaffected.` }] };
    mode = 'degraded'; summary = out.summary;
  }
  const r = db.prepare(
    `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?, datetime('now'))`
  ).run(projectId, project.brand, agentKey, model, 'done', mode, summary, JSON.stringify(out), mode === 'degraded' ? '' : key);
  db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
  return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode, summary };
}

// On-demand verification: run the Fact & Source Verifier over whatever outputs
// exist, then APPLY its edits so the moderated version becomes the canonical one
// the user sees and exports. Originals are preserved (a new mode:'verified'
// revision is written per changed agent; "latest per agent" surfaces it) so it is
// reversible. cache_key:'verified' keeps these revisions out of the input cache.
async function verifyAndApply(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  progress(5, 'Running the Fact & Source Verifier…');
  await executeAgent(projectId, 'verify',
    (pc, m) => progress(Math.min(6 + Math.round((pc || 0) * 0.6), 66), m || 'Verifying claims…'),
    { fresh: true, skipGate: true });

  const runs = orderedRuns(projectId);
  const edits = collectEdits(runs);
  const counts = { relabelled: 0, removed: 0, agentsChanged: 0, edits: edits.length };
  if (!edits.length) {
    progress(100, 'Verifier found nothing to change — the output is already sourced.');
    return { ...counts, message: 'Verifier found nothing to change — every claim is already sourced.' };
  }

  progress(74, 'Applying verified changes to the output…');
  for (const r of runs) {
    if (r.agent === 'verify' || !r.data) continue;
    const c = { deleted: 0, directional: 0 };
    const sections = (r.data.sections || []).map(s => applySection(s, edits, c)).filter(Boolean);
    if (c.deleted || c.directional) {
      const moderated = { ...r.data, sections };
      db.prepare(
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, r.agent, r.model || llm.modelFor(r.agent), 'done', 'verified', r.summary, JSON.stringify(moderated), 'verified');
      counts.relabelled += c.directional; counts.removed += c.deleted; counts.agentsChanged++;
    }
  }
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
  progress(100, `Verified: ${counts.relabelled} relabelled, ${counts.removed} removed across ${counts.agentsChanged} agent(s).`);
  return counts;
}

// ---- quality sharpening (stage 2, on-demand) --------------------------------
const SHARPEN_AGENTS = ['brand_research', 'algorithm', 'strategy', 'media_plan'];
const SHARPEN_SCHEMA = 'Return ONLY valid JSON in this exact shape (no prose, no code fences): {"summary":"one tight paragraph","sections":[{"heading":"…","bullets":["…"]},{"heading":"…","text":"…"},{"heading":"…","table":{"columns":["…"],"rows":[["…"]]}}]}. Use whichever section variant fits each block; keep it specific to this brand and brief.';
const round1 = x => Math.round((Number(x) || 0) * 10) / 10;
const barFor = key => Number(getSetting(`sharpen_bar_${key}`)) || sharpen.DEFAULT_BAR;
const sharpenName = k => (AGENTS.find(a => a.key === k) || {}).name || k;
function briefTextFor(p) {
  const keys = ['brand', 'company', 'role_title', 'category', 'industry', 'url', 'objective', 'core_audience', 'audience', 'geography', 'locations', 'key_brand_message', 'period', 'competitors', 'platforms', 'narrative', 'must_have_skills'];
  const lines = [];
  for (const k of keys) { const v = p && p[k]; if (v == null) continue; const s = Array.isArray(v) ? v.join(', ') : String(v); if (s.trim()) lines.push(`${k}: ${s}`); }
  return lines.join('\n') || JSON.stringify(p || {}).slice(0, 2000);
}
async function sharpenAll(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const briefText = briefTextFor(project);
  const byAgent = Object.fromEntries(orderedRuns(projectId).map(r => [r.agent, r]));
  const scoped = SHARPEN_AGENTS.filter(k => byAgent[k] && byAgent[k].data);
  if (!scoped.length) { progress(100, 'No sharpenable outputs yet — run the quality agents first.'); return { agents: [], message: 'Run the quality agents first, then sharpen.' }; }
  const results = [];
  for (let i = 0; i < scoped.length; i++) {
    const key = scoped[i]; const r = byAgent[key]; const name = sharpenName(key); const bar = barFor(key);
    progress(Math.round((i / scoped.length) * 96), `Sharpening ${name} to ${bar}/10 (${i + 1}/${scoped.length})…`);
    let res;
    try { res = await sharpen.sharpenToBar(llm, { judge: 'verify', agent: key }, briefText, name, r.data, bar, SHARPEN_SCHEMA); }
    catch (e) { results.push({ agent: key, name, error: e.message }); continue; }
    if (res.judged && res.improved && res.output) {
      db.prepare(
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, key, r.model || llm.modelFor(key), 'done', 'sharpened', r.summary, JSON.stringify(res.output), 'sharpened');
    }
    results.push({ agent: key, name, bar, before: res.before ? round1(res.before.composite) : null, after: res.after ? round1(res.after.composite) : null, iterations: res.iterations, met: res.met, improved: !!res.improved });
  }
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
  progress(100, 'Sharpened.');
  return { agents: results };
}
async function calibrateBar(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const briefText = briefTextFor(project);
  const bars = [];
  for (let i = 0; i < SHARPEN_AGENTS.length; i++) {
    const key = SHARPEN_AGENTS[i]; const mod = agentModules[key]; if (!mod) continue;
    const name = sharpenName(key);
    progress(Math.round((i / SHARPEN_AGENTS.length) * 96), `Calibrating ${name} on Claude (${i + 1}/${SHARPEN_AGENTS.length})…`);
    const orig = getSetting(`model_${key}`) || '';
    try {
      setSetting(`model_${key}`, 'claude-opus-5');
      const { data } = await mod.run(project, priorRunsFor(projectId), () => {});
      setSetting(`model_${key}`, orig);
      const j = await sharpen.judge(llm, 'verify', briefText, name, data);
      if (j) { setSetting(`sharpen_bar_${key}`, String(round1(j.composite))); bars.push({ agent: key, name, bar: round1(j.composite) }); }
      else bars.push({ agent: key, name, error: 'judge returned no score' });
    } catch (e) { setSetting(`model_${key}`, orig); bars.push({ agent: key, name, error: e.message }); }
  }
  progress(100, 'Calibration complete.');
  return { bars };
}

// ---- server -------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    // Stop a running job (per-agent Stop button in the runner).
    const stopM = p.match(/^\/api\/jobs\/([\w]+)\/stop$/);
    if (stopM && req.method === 'POST') {
      const job = jobs[stopM[1]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      if (!job.done) {
        job.stopped = true;
        job.message = 'Stopping…';
        job.cancel.abort('Stopped by user');
      }
      return json(res, 200, { ok: true, stopped: true, alreadyDone: job.done });
    }

    if (p.startsWith('/api/jobs/')) {
      const job = jobs[p.split('/')[3]];
      return json(res, job ? 200 : 404, job || { error: 'Job not found' });
    }

    // Upload a Project Brain file (raw body; relative path in ?name=). Any extension.
    if (p === '/api/brain' && req.method === 'POST') {
      const name = url.searchParams.get('name') || 'file';
      const buf = await readRaw(req);
      if (!buf.length) return json(res, 400, { error: 'Empty file' });
      const saved = llm.saveBrainFile(name, buf);
      return json(res, 200, { ...saved, brain_chars: llm.getBrain().length });
    }
    // Delete a Project Brain file (?name=).
    if (p === '/api/brain' && req.method === 'DELETE') {
      const ok = llm.deleteBrainFile(url.searchParams.get('name') || '');
      return json(res, ok ? 200 : 404, { ok, brain_chars: llm.getBrain().length });
    }

    // Upload a context file (raw body; filename in ?name=). Any extension.
    let up = p.match(/^\/api\/projects\/(\d+)\/context$/);
    if (up && req.method === 'POST') {
      const pid = Number(up[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const name = url.searchParams.get('name') || 'file';
      const buf = await readRaw(req);
      if (!buf.length) return json(res, 400, { error: 'Empty file' });
      return json(res, 200, context.saveFile(pid, name, buf));
    }

    // Delete a context file.
    let cx = p.match(/^\/api\/context\/(\d+)$/);
    if (cx && req.method === 'DELETE')
      return json(res, context.deleteFile(Number(cx[1])) ? 200 : 404, { ok: true });

    // Download a context file (raw).
    cx = p.match(/^\/api\/context\/(\d+)\/download$/);
    if (cx && req.method === 'GET') {
      const row = context.getFile(Number(cx[1]));
      if (!row) return json(res, 404, { error: 'File not found' });
      const file = path.join(context.CTX_DIR, String(row.project_id), row.filename);
      if (!file.startsWith(context.CTX_DIR) || !fs.existsSync(file)) return json(res, 404, { error: 'File missing on disk' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${row.filename.replace(/"/g, '')}"`
      });
      return fs.createReadStream(file).pipe(res);
    }

    // Download a generated deliverable.
    const dl = p.match(/^\/api\/outputs\/(\d+)\/download$/);
    if (dl && req.method === 'GET') {
      const row = db.prepare('SELECT * FROM outputs WHERE id = ?').get(Number(dl[1]));
      if (!row) return json(res, 404, { error: 'File not found' });
      const file = path.join(OUT_DIR, String(row.project_id), row.filename);
      if (!file.startsWith(OUT_DIR) || !fs.existsSync(file)) return json(res, 404, { error: 'File missing on disk' });
      const mimes = {
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        pdf: 'application/pdf'
      };
      res.writeHead(200, {
        'Content-Type': mimes[row.format] || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${row.filename.replace(/"/g, '')}"`
      });
      return fs.createReadStream(file).pipe(res);
    }

    // Run a single agent (async job).
    let mm = p.match(/^\/api\/projects\/(\d+)\/run\/([a-z_]+)$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]), agentKey = mm[2];
      if (!agentModules[agentKey]) return json(res, 404, { error: `Unknown agent: ${agentKey}` });
      const fresh = url.searchParams.get('fresh') === '1';
      const jobId = startJob(`run_${agentKey}`, (progress) => executeAgent(pid, agentKey, progress, { fresh }));
      return json(res, 200, { job: jobId });
    }
    // Run the whole pipeline (agents 2–10) in dependency order.
    mm = p.match(/^\/api\/projects\/(\d+)\/run-all$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const fresh = url.searchParams.get('fresh') === '1';
      const jobId = startJob('run_all', async (progress) => {
        const results = [];
        // Strictly sequential, top to bottom. Each agent starts only after the
        // previous one has finished and been written to the database, so its
        // context contains every prior agent's completed output.
        // Only the agents this brief has switched on.
        const order = enabledFor(getProject(pid));
        for (let i = 0; i < order.length; i++) {
          const agentKey = order[i];
          const name = agentName(agentKey);
          progress(Math.min(99, Math.round((i / order.length) * 100)),
            `Agent ${i + 1}/${order.length}: ${name}…`);
          const r = await executeAgent(pid, agentKey, () => {}, { fresh })
            .catch(err => ({ agent: agentKey, error: err.message }));
          results.push(r);
          // A break HALTS the chain. Everything below depends on this agent's
          // output, so the rest wait rather than running on an incomplete
          // context. Fix or re-run this agent and the chain resumes from here.
          if (r && r.error) {
            const waiting = order.slice(i + 1);
            progress(100, `Chain halted at ${name} — ${waiting.length} agent(s) waiting for its output`);
            return {
              ran: results.length, agents: results,
              halted: true, haltedAt: agentKey, haltedAtName: name, error: r.error,
              waiting
            };
          }
        }
        return { ran: results.length, agents: results, halted: false, waiting: [] };
      });
      return json(res, 200, { job: jobId });
    }
    // Export the deliverable in the chosen format (async job).
    mm = p.match(/^\/api\/projects\/(\d+)\/export$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const body = await readBody(req).catch(() => ({}));
      const jobId = startJob('export', async (progress) => {
        progress(20, 'Assembling report…');
        const out = exportProject(pid, (body.format || '').toLowerCase());
        progress(100, 'Done');
        return out;
      });
      return json(res, 200, { job: jobId });
    }
    // Verify & moderate: run the verifier, then apply its changes so the moderated
    // output becomes the one shown on-screen and exported (async job).
    mm = p.match(/^\/api\/projects\/(\d+)\/verify-apply$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const jobId = startJob('verify_apply', (progress) => verifyAndApply(pid, progress));
      return json(res, 200, { job: jobId });
    }
    mm = p.match(/^\/api\/projects\/(\d+)\/sharpen$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      return json(res, 200, { job: startJob('sharpen', (progress) => sharpenAll(pid, progress)) });
    }
    mm = p.match(/^\/api\/projects\/(\d+)\/calibrate$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      return json(res, 200, { job: startJob('calibrate', (progress) => calibrateBar(pid, progress)) });
    }

    // Retrieve the latest output for one agent (full data).
    mm = p.match(/^\/api\/projects\/(\d+)\/runs\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const row = db.prepare(
        'SELECT * FROM runs WHERE project_id = ? AND agent = ? ORDER BY id DESC LIMIT 1').get(Number(mm[1]), mm[2]);
      if (!row) return json(res, 404, { error: 'No run yet' });
      let d; try { d = JSON.parse(row.data); } catch { d = {}; }
      return json(res, 200, { agent: row.agent, model: row.model, mode: row.mode, summary: row.summary, created_at: row.created_at, data: d });
    }

    const m = p.match(/^\/api\/projects\/(\d+)(\/[a-z]+)?$/);
    if (m) {
      const key = `${req.method} /api/projects/:id${m[2] || ''}`;
      if (routes[key]) return json(res, 200, await routes[key](req, Number(m[1]), url.searchParams));
    }

    const key = `${req.method} ${p}`;
    if (routes[key]) return json(res, 200, await routes[key](req, null, url.searchParams));

    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

    // static SPA
    let file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    // Buffered + EAGAIN-retrying: an iCloud-evicted file must never hang a request.
    try {
      const buf = await fsx.readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
      return res.end(buf);
    } catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end(`Could not read ${path.basename(file)} (${e.code || e.message}). If this persists the app files may be evicted by iCloud — see the README.`);
    }
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

// Only bind the port when run directly (`node server.js`); requiring this module
// (e.g. in tests) exposes the helpers below without starting a listener.
if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} already in use — another Performance Team instance is running. Exiting.`);
      process.exit(0); // clean exit so a supervisor doesn't tight-loop
    }
    console.error('Server error:', e.message);
    process.exit(1);
  });
  // Keep the process alive through transient errors instead of crashing.
  process.on('uncaughtException', (e) => console.error('Uncaught:', e && e.stack || e));
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e && e.stack || e));
  // Pull any iCloud-evicted file bodies back before serving, so the first
  // request never lands on a dataless file.
  const warmed = fsx.warm(__dirname);
  if (warmed.failed) console.error(`[warm] ${warmed.failed} file(s) could not be read`);
  server.listen(PORT, () => console.log(
    `[${new Date().toISOString()}] Performance Marketing - Team running at http://localhost:${PORT}  |  OpenRouter: ${llm.hasOpenRouter() ? 'connected' : 'no key'}  |  Anthropic: ${llm.hasAnthropic() ? 'connected' : 'no key'}`));
}

module.exports = { cacheKeyFor, canonicalInputs, executeAgent, parsePlanning, briefFields };
