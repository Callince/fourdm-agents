// Social Team Open — backend server. Zero external dependencies (Node 22.5+).
// A fork of Social Team's server with one change: the model client is the
// dual-provider agents/llm.js (Anthropic direct + OpenRouter) instead of a
// single-provider Anthropic client, and Settings carries an OpenRouter key
// alongside the Anthropic key. Everything else — routes, the brief form, the
// 9-agent pipeline, run waves, caching, exports — is unchanged in behaviour.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const llm = require('./agents/llm');
const { AGENTS } = require('./agents/pipeline');
const { SKILLS } = require('./agents/skills');
const { buildReport, collectEdits, applySection } = require('./agents/report');
const framework = require('./agents/framework');
const sharpen = require('./agents/sharpen');
const data = require('./agents/data');
const context = require('./agents/context');

const OUT_DIR = path.join(__dirname, 'data', 'outputs');
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* exists */ }

// Wired pipeline agents (2–9). Agent 1 (form) is the brief itself.
const agentModules = {
  brand_research: require('./agents/brandResearch'),
  objective:      require('./agents/objective'),
  audit_brand:    require('./agents/auditBrand'),
  audit_comp:     require('./agents/auditComp'),
  algorithm:      require('./agents/algorithm'),
  strategy:       require('./agents/strategy'),
  big_ideas:      require('./agents/bigIdeas'),
  small_ideas:    require('./agents/smallIdeas'),
  verify:         require('./agents/verify')
};
// Strict sequential order (pipeline order 2 → 9). Each agent runs after the
// previous one persists, so it reads the full accumulated context of all priors.
const RUN_ORDER = AGENTS.filter(a => agentModules[a.key]).map(a => a.key);
const AGENT_NAME = Object.fromEntries(AGENTS.map(a => [a.key, a.name]));

const PORT = process.env.PORT || 4801; // Social Team runs on 4800 — kept distinct so both can run side by side.
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async job registry ------------------------------------------------------
const jobs = {};
let jobSeq = 0;
function startJob(kind, fn) {
  const id = `job_${++jobSeq}_${kind}`;
  jobs[id] = { id, kind, progress: 0, message: 'Starting…', done: false, error: null, result: null };
  const progress = (p, m) => { jobs[id].progress = p; if (m) jobs[id].message = m; };
  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  fn(progress)
    .then(result => { jobs[id].progress = 100; jobs[id].done = true; jobs[id].result = result; expire(); })
    .catch(err => { jobs[id].done = true; jobs[id].error = err.message; expire(); });
  return id;
}

// ---- helpers ----------------------------------------------------------------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', d => { data += d; if (data.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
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

// Serialize a project row for the client (JSON columns → arrays).
function outProject(row) {
  if (!row) return row;
  const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  return {
    ...row,
    competitors: parse(row.competitors, []),
    platforms: parse(row.platforms, []),
    skills: parse(row.skills, []),
    social_handles: parse(row.social_handles, {}),
    competitor_handles: parse(row.competitor_handles, {})
  };
}

// Parse a "platform: handle" textarea (one per line) into a { platform: handle } map.
function parseHandles(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  const map = {};
  for (const line of String(v || '').split(/[\n,]+/)) {
    const m = line.match(/^\s*([a-z0-9 .()/+-]+?)\s*[:=]\s*(.+?)\s*$/i);
    if (m) map[m[1].trim().toLowerCase()] = m[2].trim();
  }
  return map;
}
// Parse a "Competitor | platform: handle" textarea (one per line) into
// { "Competitor": { platform: handle } }. Also accepts an already-built object
// (round-tripped from the client's auto-fill merge) unchanged.
function parseCompetitorHandles(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  const map = {};
  for (const rawLine of String(v || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const bar = line.indexOf('|');
    if (bar < 0) continue;
    const name = line.slice(0, bar).trim();
    const rest = line.slice(bar + 1).trim();
    const m = rest.match(/^\s*([a-z0-9 .()/+-]+?)\s*[:=]\s*(.+?)\s*$/i);
    if (!name || !m) continue;
    (map[name] || (map[name] = {}))[m[1].trim().toLowerCase()] = m[2].trim();
  }
  return map;
}
const getProject = id => outProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(id));

// Build the field set from a submitted/edited brief body.
function briefFields(b) {
  const fmt = OUTPUT_FORMATS.includes(String(b.output_format || '').toLowerCase())
    ? String(b.output_format).toLowerCase() : 'pptx';
  const cref = Number.parseInt(b.creative_ref_count, 10);
  return {
    brand: String(b.brand || '').trim(),
    category: String(b.category || '').trim(),
    url: String(b.url || '').trim(),
    competitors: JSON.stringify(asArray(b.competitors)),
    platforms: JSON.stringify(asArray(b.platforms)),
    geography: String(b.geography || '').trim(),
    objective: String(b.objective || '').trim(),
    core_audience: String(b.core_audience || '').trim(),
    key_brand_message: String(b.key_brand_message || '').trim(),
    period: String(b.period || '').trim(),
    creative_ref_count: Number.isFinite(cref) ? Math.max(0, cref) : 3,
    hashtag_count: String(b.hashtag_count || '').trim(),
    output_format: fmt,
    skills: JSON.stringify(asArray(b.skills)),
    social_handles: JSON.stringify(parseHandles(b.social_handles)),
    competitor_handles: JSON.stringify(parseCompetitorHandles(b.competitor_handles))
  };
}

// ---- API routes --------------------------------------------------------------
const routes = {
  'GET /api/health': async () => ({
    ok: true,
    anthropic: llm.hasAnthropicKey() ? 'connected' : 'not connected',
    openrouter: llm.hasOpenRouterKey() ? 'connected' : 'not connected',
    brain_chars: llm.getBrain().length,
    data: { apify: data.hasApify(), dataforseo: data.hasDFS(), windsor: data.hasWindsor(), ahrefs: data.hasAhrefs() }
  }),

  'GET /api/settings': async () => ({
    anthropic_configured: llm.hasAnthropicKey(),
    openrouter_configured: llm.hasOpenRouterKey(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: llm.getBrain().length,
    apify_configured: data.hasApify(),
    dfs_login: getSetting('dfs_login') || '',
    dfs_configured: data.hasDFS(),
    windsor_configured: data.hasWindsor(),
    ahrefs_configured: data.hasAhrefs(),
    // Actors are auto-configured per platform (no manual entry needed).
    apify_actors_auto: Object.fromEntries(Object.entries(data.APIFY_ACTORS).map(([k, v]) => [k, v.actor])),
    agent_models: AGENTS.map(a => ({ key: a.key, model: llm.modelFor(a.key), provider: llm.providerFor(a.key) }))
  }),
  'POST /api/settings': async (req) => {
    const b = await readBody(req);
    if (b.anthropic_key !== undefined) setSetting('anthropic_key', b.anthropic_key);
    if (b.openrouter_key !== undefined) setSetting('openrouter_key', b.openrouter_key);
    if (b.project_brain !== undefined) setSetting('project_brain', b.project_brain);
    if (b.apify_token) setSetting('apify_token', b.apify_token);
    if (b.dfs_login !== undefined) setSetting('dfs_login', b.dfs_login);
    if (b.dfs_password) setSetting('dfs_password', b.dfs_password);
    if (b.windsor_api_key) setSetting('windsor_api_key', b.windsor_api_key);
    if (b.ahrefs_api_key) setSetting('ahrefs_api_key', b.ahrefs_api_key);
    if (b.apify_actors && typeof b.apify_actors === 'object')
      for (const [k, v] of Object.entries(b.apify_actors)) setSetting(`apify_actor_${k}`, v);
    if (b.agent_models && typeof b.agent_models === 'object')
      for (const [k, v] of Object.entries(b.agent_models)) setSetting(`model_${k}`, v);
    return {
      ok: true,
      anthropic_configured: llm.hasAnthropicKey(),
      openrouter_configured: llm.hasOpenRouterKey(),
      brain_chars: llm.getBrain().length,
      apify_configured: data.hasApify(), dfs_configured: data.hasDFS(), windsor_configured: data.hasWindsor(),
      ahrefs_configured: data.hasAhrefs()
    };
  },

  // The 9-agent pipeline registry (models + providers + roles + status).
  'GET /api/pipeline': async () => AGENTS.map(a => ({
    ...a, model: llm.modelFor(a.key), provider: llm.providerFor(a.key), catalog: llm.catalogFor(a.key)
  })),

  // Skills catalog for the Agent 1 form.
  'GET /api/skills': async () => SKILLS,

  // Agent 1 brief-form autofill: given brand (+ optional category/url/competitors/
  // platforms), web-search for verified official social handles and return them.
  // Never invents a handle — omits what it can't verify. Optional: returns
  // {ok:false} rather than an error when neither provider key is configured, so
  // the form just quietly skips autofill instead of surfacing a scary error.
  'POST /api/handles/lookup': async (req) => {
    const b = await readBody(req);
    const brand = String(b.brand || '').trim();
    if (!brand) return { ok: false, reason: 'brand required' };
    if (!llm.hasAnthropicKey() && !llm.hasOpenRouterKey()) return { ok: false, reason: 'no provider key configured' };
    try {
      const found = await llm.findHandles({
        brand, category: b.category, url: b.url,
        competitors: asArray(b.competitors), platforms: asArray(b.platforms)
      });
      if (!found) return { ok: false, reason: llm.getLastError() || 'no verifiable handles found' };
      return { ok: true, ...found };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  },

  // Connector self-test: probe each configured data source with a cheap authed
  // call and report ok/fail + the exact error, so a DataForSEO auth failure (or a
  // rejected Apify token) is caught here in Settings, not swallowed mid-run.
  'GET /api/data/selftest': async () => ({ results: await data.selfTest() }),

  // Project Brain files (global brand knowledge folder — separate from Social Team's).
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

  // Generated deliverable files for a project.
  'GET /api/projects/:id/outputs': async (req, id) =>
    db.prepare('SELECT id,title,format,filename,summary,created_at FROM outputs WHERE project_id = ? ORDER BY id DESC').all(id),

  // Context files attached to a brief.
  'GET /api/projects/:id/context': async (req, id) => context.listFiles(id)
};

// ---- agent run helpers ------------------------------------------------------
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

// Latest run per agent (with model/mode + parsed data), in pipeline order — for export.
function orderedRuns(projectId) {
  const rows = db.prepare(
    `SELECT r.agent, r.model, r.mode, r.summary, r.data FROM runs r
     JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? AND status = 'done' GROUP BY agent) latest
       ON latest.mid = r.id`).all(projectId);
  const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
  return rows
    .sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99))
    .map(r => { let data; try { data = JSON.parse(r.data); } catch { data = {}; } return { agent: r.agent, model: r.model, mode: r.mode, summary: r.summary, data }; });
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
  const title = `${project.brand} Social Media Strategy`;
  const r = db.prepare(
    `INSERT INTO outputs(project_id,agent,title,format,filename,summary) VALUES(?,?,?,?,?,?)`
  ).run(projectId, 'report', title, usedFmt, filename, `${runs.length} agents · ${(buffer.length / 1024).toFixed(0)} KB`);
  return { id: Number(r.lastInsertRowid), filename, format: usedFmt, agents: runs.length, bytes: buffer.length };
}

// Canonical input fingerprint for an agent run: the client + every brief input
// + attached context + Project Brain + the resolved model. Identical fingerprint
// ⇒ the output can be reused instead of re-running the model (token-saving cache).
function canonicalInputs(project) {
  const sort = a => Array.isArray(a) ? [...a].map(x => String(x).trim()).sort() : a;
  const h = project.social_handles && typeof project.social_handles === 'object'
    ? Object.keys(project.social_handles).sort().reduce((o, k) => (o[k] = project.social_handles[k], o), {}) : {};
  return {
    brand: (project.brand || '').trim().toLowerCase(),
    category: (project.category || '').trim(),
    url: (project.url || '').trim(),
    competitors: sort(project.competitors),
    platforms: sort(project.platforms),
    geography: (project.geography || '').trim(),
    objective: (project.objective || '').trim(),
    core_audience: (project.core_audience || '').trim(),
    key_brand_message: (project.key_brand_message || '').trim(),
    period: (project.period || '').trim(),
    creative_ref_count: project.creative_ref_count,
    hashtag_count: (project.hashtag_count || '').trim(),
    output_format: project.output_format,
    skills: sort(project.skills),
    social_handles: h
  };
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cacheKeyFor(project, agentKey) {
  return sha(JSON.stringify({
    agent: agentKey,
    provider: llm.providerFor(agentKey),
    model: llm.modelFor(agentKey),
    inputs: canonicalInputs(project),
    context: context.contextText(project.id),
    brain: llm.getBrain()
  }));
}

// Execute one agent against a project and persist the result to the runs table.
// If a prior completed run exists with the SAME input fingerprint (same client +
// identical inputs + brain + context + provider + model), reuse it — no model
// call, no tokens — unless opts.fresh forces a re-run.
async function executeAgent(projectId, agentKey, progress, opts = {}) {
  const mod = agentModules[agentKey];
  if (!mod) throw new Error(`Unknown agent: ${agentKey}`);
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const model = llm.modelFor(agentKey);
  const key = cacheKeyFor(project, agentKey);

  // Chain gate: this agent may run ONLY after EVERY earlier agent has a completed
  // output for this brief. If any predecessor is missing (e.g. it broke), this
  // agent waits — it must never run on incomplete context.
  const idx = RUN_ORDER.indexOf(agentKey);
  if (idx > 0 && !opts.skipGate) {
    const done = new Set(db.prepare(
      "SELECT DISTINCT agent FROM runs WHERE project_id = ? AND status = 'done'").all(projectId).map(r => r.agent));
    const missing = RUN_ORDER.slice(0, idx).filter(k => !done.has(k));
    if (missing.length) {
      throw new Error(`Waiting for previous agents: ${missing.map(k => AGENT_NAME[k] || k).join(', ')}. The chain is sequential — run/complete all earlier agents first so this one has the full context.`);
    }
  }

  if (!opts.fresh) {
    const hit = db.prepare(
      `SELECT summary, data FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`
    ).get(key);
    if (hit) {
      progress(100, 'Retrieved from saved results (no tokens used)');
      const r = db.prepare(
        `INSERT INTO runs(project_id,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, agentKey, model, 'done', 'cached', hit.summary, hit.data, key);
      db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
      return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode: 'cached', summary: hit.summary, cached: true };
    }
  }

  const prior = priorRunsFor(projectId);
  let data, mode, summary;
  try { ({ data, mode, summary } = await mod.run(project, prior, progress)); }
  catch (e) {
    if (/api key|key configured|no .*key/i.test(e.message || '')) throw e;   // genuine config error — surface it
    data = { summary: `${agentKey} — could not complete (degraded): ${e.message}`, sections: [{ heading: '⚠ This agent could not complete', text: `An unexpected error degraded this agent so the run could continue: ${e.message}. Nothing was fabricated — ReRun this agent; every other agent is unaffected.` }] };
    mode = 'degraded'; summary = data.summary;
  }
  const r = db.prepare(
    `INSERT INTO runs(project_id,agent,model,status,mode,summary,data,cache_key,updated_at)
     VALUES(?,?,?,?,?,?,?,?, datetime('now'))`
  ).run(projectId, agentKey, model, 'done', mode, summary, JSON.stringify(data), key);
  db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
  return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode, summary };
}

// On-demand verification: run the Fact & Source Verifier over whatever outputs
// exist, then APPLY its edits to each agent's output so the moderated version
// becomes the canonical one the user sees and exports. The original run rows are
// preserved (a new mode:'verified' revision is written per changed agent, and
// "latest per agent" surfaces it everywhere) so this is reversible — nothing is
// destroyed. cache_key:'verified' keeps these revisions out of the input-cache
// so a normal re-run still regenerates from scratch.
async function verifyAndApply(projectId, progress) {
  progress(5, 'Running the Fact & Source Verifier…');
  // Audit the current outputs — skip the sequential gate so it works on whatever
  // the user has run (even a selected subset), not only a full chain.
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
        `INSERT INTO runs(project_id,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, r.agent, r.model || llm.modelFor(r.agent), 'done', 'verified', r.summary, JSON.stringify(moderated), 'verified');
      counts.relabelled += c.directional; counts.removed += c.deleted; counts.agentsChanged++;
    }
  }
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
  progress(100, `Verified: ${counts.relabelled} relabelled, ${counts.removed} removed across ${counts.agentsChanged} agent(s).`);
  return counts;
}

// ---- quality sharpening (stage 2, on-demand) --------------------------------
// The agents whose output quality drives the deliverable — synthesis + brand
// study + algorithm understanding. Structured/diagnostic agents are skipped.
const SHARPEN_AGENTS = ['brand_research', 'algorithm', 'strategy', 'big_ideas', 'small_ideas'];
const round1 = x => Math.round((Number(x) || 0) * 10) / 10;
const barFor = key => Number(getSetting(`sharpen_bar_${key}`)) || sharpen.DEFAULT_BAR;

// Sharpen every scoped agent's output toward its bar, writing the improved version
// as a new mode:'sharpened' revision (latest-per-agent surfaces it; originals
// preserved). Judge is the independent verifier model; the sharpener is the
// agent's own model. Truth can never drop (enforced inside sharpenToBar).
async function sharpenAll(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const briefText = framework.briefBlock(project);
  const runs = orderedRuns(projectId);
  const byAgent = Object.fromEntries(runs.map(r => [r.agent, r]));
  const scoped = SHARPEN_AGENTS.filter(k => byAgent[k] && byAgent[k].data);
  if (!scoped.length) {
    progress(100, 'No sharpenable outputs yet — run the quality agents first.');
    return { agents: [], message: 'Run the brand/strategy/ideas agents first, then sharpen.' };
  }
  const results = [];
  for (let i = 0; i < scoped.length; i++) {
    const key = scoped[i]; const r = byAgent[key]; const name = AGENT_NAME[key] || key; const bar = barFor(key);
    progress(Math.round((i / scoped.length) * 96), `Sharpening ${name} to ${bar}/10 (${i + 1}/${scoped.length})…`);
    let res;
    try { res = await sharpen.sharpenToBar(llm, { judge: 'verify', agent: key }, briefText, name, r.data, bar, framework.SCHEMA_INSTRUCTION); }
    catch (e) { results.push({ agent: key, name, error: e.message }); continue; }
    if (res.judged && res.improved && res.output) {
      db.prepare(
        `INSERT INTO runs(project_id,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, key, r.model || llm.modelFor(key), 'done', 'sharpened', r.summary, JSON.stringify(res.output), 'sharpened');
    }
    results.push({
      agent: key, name, bar,
      before: res.before ? round1(res.before.composite) : null,
      after: res.after ? round1(res.after.composite) : null,
      iterations: res.iterations, met: res.met, improved: !!res.improved
    });
  }
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
  progress(100, 'Sharpened.');
  return { agents: results };
}

// One-time Claude calibration: run each scoped agent on Claude for THIS brief,
// judge it on the same rubric, and store its composite as that agent's bar — so
// the open-model sharpen loop is driven to meet or beat what Claude itself scores.
// Opt-in and Anthropic-billable; falls back cleanly (keeps the default bar) if the
// Anthropic path is unavailable or out of credit.
async function calibrateBar(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const briefText = framework.briefBlock(project);
  const CLAUDE = 'anthropic:claude-opus-5';
  const bars = [];
  for (let i = 0; i < SHARPEN_AGENTS.length; i++) {
    const key = SHARPEN_AGENTS[i]; const mod = agentModules[key]; if (!mod) continue;
    const name = AGENT_NAME[key] || key;
    progress(Math.round((i / SHARPEN_AGENTS.length) * 96), `Calibrating ${name} on Claude (${i + 1}/${SHARPEN_AGENTS.length})…`);
    const orig = getSetting(`model_${key}`) || '';
    try {
      setSetting(`model_${key}`, CLAUDE);               // force this agent onto Claude for the calibration run only
      const prior = priorRunsFor(projectId);
      const { data } = await mod.run(project, prior, () => {});
      setSetting(`model_${key}`, orig);                 // restore immediately (empty = no override)
      const j = await sharpen.judge(llm, 'verify', briefText, name, data);
      if (j) { setSetting(`sharpen_bar_${key}`, String(round1(j.composite))); bars.push({ agent: key, name, bar: round1(j.composite) }); }
      else bars.push({ agent: key, name, error: 'judge returned no score' });
    } catch (e) {
      setSetting(`model_${key}`, orig);
      bars.push({ agent: key, name, error: e.message });
    }
  }
  progress(100, 'Calibration complete.');
  return { bars };
}

// ---- server ------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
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
    let dl = p.match(/^\/api\/outputs\/(\d+)\/download$/);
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

    // Persist a brief's resolved social handles (brand + competitors) into the
    // Project Brain as a durable, reusable reference file — collect the handles
    // once, keep them in the brain so every future run can scrape them via Apify
    // without re-looking-them-up.
    let hb = p.match(/^\/api\/projects\/(\d+)\/handles\/brain$/);
    if (hb && req.method === 'POST') {
      const proj = getProject(Number(hb[1]));
      if (!proj) return json(res, 404, { error: 'Brief not found' });
      const lines = [`# ${proj.brand} — social handles (saved ${new Date().toISOString().slice(0, 10)})`, ''];
      const sh = proj.social_handles && typeof proj.social_handles === 'object' ? proj.social_handles : {};
      lines.push('## Brand');
      const shEntries = Object.entries(sh);
      lines.push(shEntries.length ? shEntries.map(([k, v]) => `- ${k}: ${v}`).join('\n') : '- (none captured yet)');
      const ch = proj.competitor_handles && typeof proj.competitor_handles === 'object' ? proj.competitor_handles : {};
      lines.push('', '## Competitors');
      const chNames = Object.keys(ch);
      if (chNames.length) for (const name of chNames) lines.push(`- ${name}: ${Object.entries(ch[name] || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '(none)'}`);
      else lines.push('- (none captured yet)');
      const total = shEntries.length + chNames.reduce((n, name) => n + Object.keys(ch[name] || {}).length, 0);
      const saved = llm.saveBrainFile(`handles/${proj.brand || 'brand'}.md`, Buffer.from(lines.join('\n'), 'utf8'));
      return json(res, 200, { ...saved, handles_saved: total, brain_chars: llm.getBrain().length });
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
    // Run the whole pipeline (agents 2–9) in dependency order.
    mm = p.match(/^\/api\/projects\/(\d+)\/run-all$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const fresh = url.searchParams.get('fresh') === '1';
      const jobId = startJob('run_all', async (progress) => {
        const results = [];
        // Strictly sequential, top to bottom (2 → 9). Each agent runs only after
        // the previous one has persisted its output, so every agent reads the full
        // accumulated context of ALL prior agents.
        for (let i = 0; i < RUN_ORDER.length; i++) {
          const agentKey = RUN_ORDER[i];
          progress(Math.round((i / RUN_ORDER.length) * 100), `Running ${agentKey} (${i + 1}/${RUN_ORDER.length})…`);
          try {
            results.push(await executeAgent(pid, agentKey, progress, { fresh }));
          } catch (err) {
            // A link in the chain broke — HALT. Downstream agents wait (they must
            // not run without this agent's output).
            results.push({ agent: agentKey, error: err.message });
            for (const rest of RUN_ORDER.slice(i + 1)) results.push({ agent: rest, waiting: true });
            return { ran: results.length, agents: results, halted: agentKey };
          }
        }
        return { ran: results.length, agents: results };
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
    // Sharpen to the bar: score each quality agent and refine it toward its
    // Anthropic-calibrated target; the sharpened output becomes canonical (async).
    mm = p.match(/^\/api\/projects\/(\d+)\/sharpen$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const jobId = startJob('sharpen', (progress) => sharpenAll(pid, progress));
      return json(res, 200, { job: jobId });
    }
    // Calibrate the bar on Claude (one-time, opt-in, Anthropic-billable).
    mm = p.match(/^\/api\/projects\/(\d+)\/calibrate$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const jobId = startJob('calibrate', (progress) => calibrateBar(pid, progress));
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

    // Retrieve the latest output for one agent (full data).
    mm = p.match(/^\/api\/projects\/(\d+)\/runs\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const row = db.prepare(
        'SELECT * FROM runs WHERE project_id = ? AND agent = ? ORDER BY id DESC LIMIT 1').get(Number(mm[1]), mm[2]);
      if (!row) return json(res, 404, { error: 'No run yet' });
      let data; try { data = JSON.parse(row.data); } catch { data = {}; }
      return json(res, 200, { agent: row.agent, model: row.model, mode: row.mode, summary: row.summary, created_at: row.created_at, data });
    }

    let m = p.match(/^\/api\/projects\/(\d+)(\/[a-z]+)?$/);
    if (m) {
      const key = `${req.method} /api/projects/:id${m[2] || ''}`;
      if (routes[key]) return json(res, 200, await routes[key](req, Number(m[1]), url.searchParams));
    }

    const key = `${req.method} ${p}`;
    if (routes[key]) return json(res, 200, await routes[key](req, null, url.searchParams));

    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

    // static SPA. no-cache (not no-store) so the browser always revalidates with
    // the server instead of silently serving a stale index.html/app.js/styles.css
    // after a code update — cheap 304s if unchanged, but never a stale surprise.
    let file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

// Only bind the port when run directly (`node server.js`); requiring this module
// (e.g. in tests) exposes the helpers below without starting a listener.
if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} already in use — another Power Social instance is running. Exiting.`);
      process.exit(0); // clean exit so a supervisor doesn't tight-loop
    }
    console.error('Server error:', e.message);
    process.exit(1);
  });
  // Keep the process alive through transient errors instead of crashing.
  process.on('uncaughtException', (e) => console.error('Uncaught:', e && e.stack || e));
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e && e.stack || e));
  server.listen(PORT, () => console.log(
    `[${new Date().toISOString()}] Power Social running at http://localhost:${PORT}  |  Anthropic: ${llm.hasAnthropicKey() ? 'connected' : 'no key'}  |  OpenRouter: ${llm.hasOpenRouterKey() ? 'connected' : 'no key'}`));
}

module.exports = { cacheKeyFor, canonicalInputs, executeAgent };
