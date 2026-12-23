// R+ AI — backend server. Zero external dependencies (Node 22.5+). Serves the
// SPA from /public and exposes the REST API for the agent network: the brief
// form and its database, the agent runners with their per-agent model selection
// and cost/runtime estimates, the live data sources, and document export.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const llm = require('./agents/llm');
const { AGENTS, OPTIONAL, isOptional, byKey } = require('./agents/pipeline');
const models = require('./agents/models');
const { TIER_LABEL } = models;
const { SKILLS } = require('./agents/skills');
const { buildReport, collectEdits, applySection } = require('./agents/report');
const sharpen = require('./agents/sharpen');
const data = require('./agents/data');
const context = require('./agents/context');
const cancel = require('./agents/cancel');
const fsx = require('./agents/fsx');
const discover = require('./agents/discover');
const crawlers = require('./agents/crawlers');
const reddit = require('./agents/reddit');

const OUT_DIR = path.join(__dirname, 'data', 'outputs');
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* exists */ }

// The wired agents. The form is the brief itself and runs no model.
const agentModules = {
  brand:     require('./agents/brand'),
  algorithm: require('./agents/algorithm'),
  rules:     require('./agents/rules'),
  strategy:  require('./agents/strategy'),
  execution: require('./agents/execution'),
  verify:    require('./agents/verify')
};

// Pipeline execution order: strictly top to bottom, exactly as the agents are
// numbered and displayed. Agents run ONE AT A TIME, never in parallel, so every
// agent can read the finished output of every agent before it and build its
// context from the whole chain. This ordering also satisfies every declared
// `consumes` dependency in pipeline.js.
const RUN_ORDER = AGENTS.filter(a => agentModules[a.key]).map(a => a.key);

const PORT = process.env.PORT || 4900;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async job registry ------------------------------------------------------
// Jobs carry a STEP LOG as well as a percentage. The specification asks that each
// agent show the user what it is doing while it runs, and a bar that sits at 34%
// for eight minutes shows nothing. Every progress message becomes a step with its
// own duration, so the runner can render an account of the work rather than a
// number.
const jobs = {};
let jobSeq = 0;
const LOG_CAP = 200;

function startJob(kind, fn, meta = {}) {
  const id = `job_${++jobSeq}_${kind}`;
  // Every job carries a cancel token so the user can stop it from the UI. The
  // token is ambient for the whole async call tree (see agents/cancel.js), so any
  // in-flight HTTP request is destroyed the moment Stop is pressed.
  const token = new cancel.CancelToken();
  jobs[id] = {
    id, kind, progress: 0, message: 'Starting…', done: false, error: null, result: null,
    startedAt: Date.now(), steps: [], cancel: token, stopped: false, ...meta
  };

  const progress = (p, m) => {
    const job = jobs[id];
    if (!job) return;
    job.progress = p;
    if (!m) return;
    job.message = m;
    const now = Date.now();
    const last = job.steps[job.steps.length - 1];
    if (last && last.message === m) { last.updatedAt = now; return; }
    if (last) last.ms = now - last.at;                  // close the previous step
    job.steps.push({ at: now, updatedAt: now, progress: p, message: m });
    if (job.steps.length > LOG_CAP) job.steps.splice(0, job.steps.length - LOG_CAP);
  };
  const close = () => {
    const s = jobs[id].steps;
    if (s.length) s[s.length - 1].ms = Date.now() - s[s.length - 1].at;
    jobs[id].elapsedMs = Date.now() - jobs[id].startedAt;
  };

  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result/log stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  cancel.withCancel(token, () => fn(progress))
    .then(result => { jobs[id].progress = 100; jobs[id].done = true; jobs[id].result = result; close(); expire(); })
    .catch(err => { jobs[id].done = true; jobs[id].error = err.message; close(); expire(); });
  return id;
}

// An identical job already running for the same project — a second tab, a reload-then-click,
// or another admin on the same project — would otherwise start a fully independent run alongside
// it, racing on the same DB rows and doubling real API/LLM spend. Route handlers check this
// before calling startJob and hand back the existing job instead of starting a duplicate.
function activeJob(kind, projectId) {
  for (const id in jobs) {
    const j = jobs[id];
    if (!j.done && j.kind === kind && j.project_id === projectId) return id;
  }
  return null;
}

// What the client is allowed to see of a job (the cancel token is not serialisable).
const jobView = j => ({
  id: j.id, kind: j.kind, progress: j.progress, message: j.message, done: j.done,
  error: j.error, result: j.result, steps: j.steps, startedAt: j.startedAt,
  elapsedMs: j.elapsedMs, stopped: j.stopped
});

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

// An ISO date, or ''. Anything unparseable is dropped rather than stored, so the
// execution agent is never handed a date it cannot build a calendar from.
const asDate = v => {
  const s = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};

// Serialise a project row for the client (JSON columns → arrays/objects).
function outProject(row) {
  if (!row) return row;
  const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  const p = {
    ...row,
    competitors: parse(row.competitors, []),
    skills: parse(row.skills, []),
    reddit_presence: parse(row.reddit_presence, {}),
    competitor_presence: parse(row.competitor_presence, {}),
    // null (never set) means every optional agent is on.
    agents_enabled: row.agents_enabled == null ? OPTIONAL.slice() : parse(row.agents_enabled, OPTIONAL.slice())
  };
  // Convenience for the prompt builders and the report.
  p.category_subreddits = (p.reddit_presence && p.reddit_presence.category_subreddits) || [];
  p.period_days = periodDays(p);
  return p;
}

function periodDays(p) {
  const s = (p.period_start || '').trim(), e = (p.period_end || '').trim();
  if (!s || !e) return 0;
  const d = Math.round((new Date(e) - new Date(s)) / 86400000);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

// The agents this brief actually runs: every compulsory agent, plus the optional
// ones the user has ticked.
function enabledFor(project) {
  const on = new Set(project && project.agents_enabled ? project.agents_enabled : OPTIONAL);
  return RUN_ORDER.filter(k => !isOptional(k) || on.has(k));
}

const getProject = id => outProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(id));

// Build the field set from a submitted/edited brief body.
function briefFields(b) {
  const fmt = OUTPUT_FORMATS.includes(String(b.output_format || '').toLowerCase())
    ? String(b.output_format).toLowerCase() : 'docx';
  return {
    brand: String(b.brand || '').trim(),
    category: String(b.category || '').trim(),
    url: String(b.url || '').trim(),
    competitors: JSON.stringify(asArray(b.competitors)),
    period_start: asDate(b.period_start),
    period_end: asDate(b.period_end),
    objective: String(b.objective || '').trim(),
    inorganic_budget: String(b.inorganic_budget || '').trim(),
    geography: String(b.geography || '').trim(),
    output_format: fmt,
    skills: JSON.stringify(asArray(b.skills)),
    reddit_presence: JSON.stringify(b.reddit_presence && typeof b.reddit_presence === 'object' ? b.reddit_presence : {}),
    competitor_presence: JSON.stringify(b.competitor_presence && typeof b.competitor_presence === 'object' ? b.competitor_presence : {}),
    // Only optional agents can be switched off; anything else is ignored.
    agents_enabled: JSON.stringify(
      b.agents_enabled === undefined ? OPTIONAL.slice() : asArray(b.agents_enabled).filter(k => isOptional(k)))
  };
}

// ---- cost & runtime -----------------------------------------------------------
// The specification asks that the user see, per agent and per model, roughly what
// a run costs and roughly how long it takes. Both are shown as ESTIMATES until
// the database has real runs for that agent + model pair, at which point the
// measured median replaces the estimate — so the numbers get more honest the more
// the app is used.
function measuredFor(agentKey, model) {
  const rows = db.prepare(
    `SELECT elapsed_ms, cost_usd FROM runs
     WHERE agent = ? AND model = ? AND status = 'done' AND mode = 'live' AND elapsed_ms > 0
     ORDER BY id DESC LIMIT 12`).all(agentKey, model);
  if (!rows.length) return null;
  const median = list => {
    const s = [...list].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const costs = rows.map(r => Number(r.cost_usd) || 0).filter(c => c > 0);
  return {
    runs: rows.length,
    minutes: Math.max(1, Math.round(median(rows.map(r => r.elapsed_ms)) / 60000)),
    usd: costs.length ? median(costs) : null
  };
}

// Everything the dropdown needs for one agent: each model, what it would cost on
// this agent, and how long it would take.
function agentEstimate(a) {
  const model = llm.modelFor(a.key);
  const opts = models.modelOptions().map(m => {
    const measured = measuredFor(a.key, m.id);
    return {
      ...m,
      est_usd: models.costFor(a.key, m.id),
      est_minutes: models.minutesFor(a.key, m.id),
      measured_usd: measured && measured.usd,
      measured_minutes: measured && measured.minutes,
      measured_runs: measured ? measured.runs : 0
    };
  });
  const chosen = opts.find(o => o.id === model) || {};
  return {
    key: a.key, n: a.n, specN: a.specN || null, badge: a.badge || null, name: a.name, role: a.role,
    workflow: a.workflow || [], optional: !!a.optional,
    tier_label: TIER_LABEL,
    model, provider: llm.providerOf(model), options: opts,
    est_usd: chosen.est_usd ?? null,
    est_minutes: chosen.est_minutes ?? null,
    measured_usd: chosen.measured_usd ?? null,
    measured_minutes: chosen.measured_minutes ?? null,
    measured_runs: chosen.measured_runs || 0,
    runnable: llm.agentRunnable(a.key),
    blocked: llm.blockedReason(a.key)
  };
}

// ---- API routes ---------------------------------------------------------------
const routes = {
  // Windsor.ai accounts per connector (GSC sites, GA4 properties, pages, IG, YouTube,
  // ad accounts) so a brand's ids are picked from Windsor, not from separate Google logins.
  // ?brand=&url= adds a suggestion and the brand's current pins; ?force=1 re-lists.
  'GET /api/windsor/accounts': async (req, _id, q) => data.windsorAccounts({ force: q && q.get('force') === '1', brand: (q && q.get('brand')) || '', url: (q && q.get('url')) || '' }),
  // Pin a brand's Windsor accounts: { brand, accounts: { searchconsole: ['https://x.com/'], googleanalytics4: ['123'] } }
  'POST /api/windsor/pins': async (req) => {
    const b = await readBody(req);
    if (!b || !b.brand) return { ok: false, error: 'brand is required' };
    return { ok: true, brand: b.brand, pinned: data.windsorSetPins(b.brand, b.accounts || {}) };
  },
  'GET /api/health': async () => ({
    ok: true,
    openrouter: llm.hasOpenRouter() ? 'connected' : 'no key',
    anthropic: llm.hasAnthropic() ? 'connected' : 'no key',
    brain_chars: llm.getBrain().length,
    reddit: reddit.hasOAuth() ? 'connected' : 'no app',
    data: { reddit: reddit.hasOAuth(), apify: data.hasApify(), dataforseo: data.hasDFS(), ahrefs: data.hasAhrefs(), windsor: data.hasWindsor() }
  }),

  'GET /api/settings': async () => ({
    openrouter_configured: llm.hasOpenRouter(),
    anthropic_configured: llm.hasAnthropic(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: llm.getBrain().length,
    reddit_configured: reddit.hasOAuth(),
    reddit_client_id: getSetting('reddit_client_id') || '',
    reddit_status: reddit.status().message,
    apify_configured: data.hasApify(),
    // DataForSEO: the login name is shown back (it is an email, not a secret);
    // the key is only ever reported as set or not set.
    dfs_login: getSetting('dfs_login') || '',
    dfs_key_set: !!(getSetting('dfs_api_key') || getSetting('dfs_password')),
    dfs_configured: data.hasDFS(),
    // Ahrefs: all three fields the brief asks for. Only the key authenticates.
    ahrefs_login: data.ahrefsLogin(),
    ahrefs_password_set: !!data.ahrefsPassword(),
    ahrefs_key_set: data.hasAhrefs(),
    ahrefs_configured: data.hasAhrefs(),
    windsor_configured: data.hasWindsor(),
    // Actors are auto-selected (no manual entry needed) but shown so the user
    // can see exactly what the app runs against their Apify account.
    apify_actors_auto: Object.fromEntries(Object.entries(data.ACTORS).map(([k, v]) => [k, v.id])),
    crawlers_enabled: crawlers.enabled(),
    agent_models: AGENTS.filter(a => a.key !== 'form').map(agentEstimate)
  }),
  'POST /api/settings': async (req) => {
    const b = await readBody(req);
    if (b.anthropic_key !== undefined) setSetting('anthropic_key', b.anthropic_key);
    if (b.openrouter_key) setSetting('openrouter_key', b.openrouter_key);
    if (b.project_brain !== undefined) setSetting('project_brain', b.project_brain);
    if (b.reddit_client_id !== undefined) setSetting('reddit_client_id', b.reddit_client_id);
    if (b.reddit_client_secret) setSetting('reddit_client_secret', b.reddit_client_secret);
    if (b.apify_token) setSetting('apify_token', b.apify_token);
    if (b.dfs_login !== undefined) setSetting('dfs_login', b.dfs_login);
    // Accepted under either name; dfs_api_key is what the field is now called.
    if (b.dfs_api_key) setSetting('dfs_api_key', b.dfs_api_key);
    if (b.dfs_password) setSetting('dfs_password', b.dfs_password);
    if (b.ahrefs_login !== undefined) setSetting('ahrefs_login', b.ahrefs_login);
    if (b.ahrefs_password) setSetting('ahrefs_password', b.ahrefs_password);
    if (b.ahrefs_api_key) setSetting('ahrefs_api_key', b.ahrefs_api_key);
    if (b.windsor_api_key) setSetting('windsor_api_key', b.windsor_api_key);
    if (b.agent_models && typeof b.agent_models === 'object')
      for (const [k, v] of Object.entries(b.agent_models)) setSetting(`model_${k}`, v);
    return {
      ok: true, openrouter_configured: llm.hasOpenRouter(), anthropic_configured: llm.hasAnthropic(),
      brain_chars: llm.getBrain().length, apify_configured: data.hasApify(),
      reddit_configured: reddit.hasOAuth(), ahrefs_configured: data.hasAhrefs(),
      dfs_configured: data.hasDFS(), windsor_configured: data.hasWindsor()
    };
  },

  // The agent registry — models, roles, declared workflows, cost and runtime.
  'GET /api/pipeline': async () => AGENTS.map(a => a.key === 'form'
    ? { ...a, tier_label: '—', model: null, options: [], runnable: true, blocked: '' }
    : { ...a, ...agentEstimate(a) }),

  // The price of running the whole chain on the currently selected models.
  'GET /api/chain-cost': async () => {
    const keys = RUN_ORDER;
    const c = models.chainCost(k => llm.modelFor(k), keys);
    let minutes = 0;
    for (const k of keys) {
      const m = measuredFor(k, llm.modelFor(k));
      minutes += m ? m.minutes : models.minutesFor(k, llm.modelFor(k));
    }
    return { ...c, minutes, formatted: models.fmtUSD(c.usd) };
  },

  // Set the model for one agent (the per-agent dropdown in the runner).
  'POST /api/agent-model': async (req) => {
    const b = await readBody(req);
    const key = String(b.agent || '');
    const agent = AGENTS.find(a => a.key === key);
    if (!agent) throw new Error(`Unknown agent: ${key}`);
    setSetting(`model_${key}`, String(b.model || '').trim());
    return { ok: true, ...agentEstimate(agent), name_model: llm.nameFor(llm.modelFor(key)) };
  },

  // Auto-discover where the brand, its competitors and its category live on
  // Reddit. The form calls this itself as the user types — the Reddit presence
  // section is never something the user has to fill in.
  'POST /api/discover-reddit': async (req) => {
    const b = await readBody(req);
    const brand = String(b.brand || '').trim();
    if (!brand) throw new Error('Brand is required');
    const jobId = startJob('discover', (progress) =>
      discover.discoverAll({
        brand,
        competitors: asArray(b.competitors),
        category: String(b.category || '').trim(),
        geography: String(b.geography || '').trim()
      }, progress));
    return { job: jobId };
  },

  /* Save-and-test for one connector.

     A key that is merely PRESENT tells the user nothing — the failure this
     catches is the common one where the website sign-in password has been
     pasted where an API key belongs, which looks configured and returns 401 on
     the first real run half an hour later. Each test makes the cheapest possible
     authenticated call and reports what came back. */
  'POST /api/test-source': async (req) => {
    const b = await readBody(req);
    const which = String(b.source || '').toLowerCase();
    if (which === 'ahrefs') return { source: 'ahrefs', ...(await data.testAhrefs()) };
    if (which === 'dataforseo') return { source: 'dataforseo', ...(await data.testDFS()) };
    if (which === 'reddit') {
      const t = await reddit.accessToken();
      const st = reddit.status();
      return { source: 'reddit', ok: !!t, message: t ? 'Connected — Reddit issued an access token.' : (st.message || 'Reddit rejected the credentials.') };
    }
    if (which === 'apify') {
      try { return { source: 'apify', ...(await data.testApify()) }; }
      catch (e) { return { source: 'apify', ok: false, message: e.message }; }
    }
    throw new Error(`Unknown source: ${which}`);
  },

  // Skills catalogue for the brief form.
  'GET /api/skills': async () => SKILLS,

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

  // Create a brief.
  'POST /api/projects': async (req) => {
    const b = await readBody(req);
    const f = briefFields(b);
    if (!f.brand) throw new Error('Brand Name is required');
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
  'PUT /api/projects/:id': async (req, id) => {
    if (!getProject(id)) throw new Error('Brief not found');
    const b = await readBody(req);
    const f = briefFields(b);
    if (!f.brand) throw new Error('Brand Name is required');
    const cols = Object.keys(f);
    db.prepare(
      `UPDATE projects SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...cols.map(c => f[c]), id);
    return getProject(id);
  },

  // Runs recorded against a brief — latest per agent, in pipeline order.
  'GET /api/projects/:id/runs': async (req, id) => {
    const rows = db.prepare(
      `SELECT r.id,r.agent,r.model,r.status,r.mode,r.summary,r.elapsed_ms,r.cost_usd,r.created_at
       FROM runs r
       JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? GROUP BY agent) latest
         ON latest.mid = r.id
       WHERE r.project_id = ?`).all(id, id);
    const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
    return rows.sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99));
  },

  // Which agents already have a stored result for THIS brief's exact inputs —
  // what a "Run" would serve from the database without spending anything.
  'GET /api/projects/:id/cached': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    const out = {};
    for (const key of RUN_ORDER) {
      const hit = db.prepare(
        `SELECT id FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' LIMIT 1`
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

  // Generated deliverable files for a brief.
  'GET /api/projects/:id/outputs': async (req, id) =>
    db.prepare('SELECT id,title,format,filename,summary,created_at FROM outputs WHERE project_id = ? ORDER BY id DESC').all(id),

  // Context files attached to a brief.
  'GET /api/projects/:id/context': async (req, id) => context.listFiles(id),

  // What this brief has actually cost so far, and what remains.
  'GET /api/projects/:id/spend': async (req, id) => {
    const rows = db.prepare(
      `SELECT agent, model, elapsed_ms, cost_usd, tokens_in, tokens_out, mode FROM runs
       WHERE project_id = ? AND status = 'done' AND mode = 'live'`).all(id);
    const spent = rows.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
    const ms = rows.reduce((s, r) => s + (Number(r.elapsed_ms) || 0), 0);
    const project = getProject(id);
    const done = completedAgents(id);
    const remaining = project ? enabledFor(project).filter(k => !done.has(k)) : [];
    const est = models.chainCost(k => llm.modelFor(k), remaining);
    return {
      spent_usd: spent, spent_formatted: models.fmtUSD(spent),
      elapsed_minutes: Math.round(ms / 60000), live_runs: rows.length,
      remaining_agents: remaining.length,
      remaining_usd: est.usd, remaining_formatted: models.fmtUSD(est.usd)
    };
  }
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
// agent above it. An agent may only start once ALL of its predecessors have a
// finished output for this brief. If one breaks, everything below WAITS for it
// rather than running on an incomplete context and quietly producing weaker work
// built on a hole.
function completedAgents(projectId) {
  return new Set(db.prepare(
    "SELECT DISTINCT agent FROM runs WHERE project_id = ? AND status = 'done' AND data <> '{}' AND data <> ''"
  ).all(projectId).map(r => r.agent));
}
function missingPredecessors(project, agentKey) {
  const order = enabledFor(project);
  const i = order.indexOf(agentKey);
  if (i <= 0) return [];
  const done = completedAgents(project.id);
  return order.slice(0, i).filter(k => !done.has(k));
}
const agentName = key => (byKey[key] || {}).name || key;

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

// Build + persist the deliverable file for a brief in the given format.
function exportProject(projectId, format) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const runs = orderedRuns(projectId);
  const fmt = format || project.output_format || 'docx';
  const dateStr = new Date().toISOString().slice(0, 10);
  const { buffer, filename, fmt: usedFmt } = buildReport(project, runs, fmt, dateStr);
  const dir = path.join(OUT_DIR, String(projectId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), buffer);
  const title = `${project.brand} Reddit Reach & Engagement Strategy`;
  const r = db.prepare(
    'INSERT INTO outputs(project_id,agent,title,format,filename,summary) VALUES(?,?,?,?,?,?)'
  ).run(projectId, 'report', title, usedFmt, filename, `${runs.length} agents · ${(buffer.length / 1024).toFixed(0)} KB`);
  return { id: Number(r.lastInsertRowid), filename, format: usedFmt, agents: runs.length, bytes: buffer.length };
}

// Canonical input fingerprint for an agent run: the brand + every brief input +
// attached context + Project Brain + the selected model. An identical fingerprint
// means the stored output is still valid, so the agent is NOT re-run unless the
// user explicitly asks for it.
function canonicalInputs(project) {
  const sort = a => Array.isArray(a) ? [...a].map(x => String(x).trim()).sort() : a;
  // Only the community NAMES matter to the fingerprint. Member counts drift
  // constantly, and re-running five agents because a subreddit gained forty
  // subscribers overnight would be an expensive way to change nothing.
  const subs = ((project.reddit_presence || {}).subreddit_detail || []).map(s => s.name).sort();
  return {
    brand: (project.brand || '').trim().toLowerCase(),
    category: (project.category || '').trim(),
    url: (project.url || '').trim(),
    competitors: sort(project.competitors),
    period_start: project.period_start || '',
    period_end: project.period_end || '',
    objective: (project.objective || '').trim(),
    inorganic_budget: (project.inorganic_budget || '').trim(),
    geography: (project.geography || '').trim(),
    output_format: project.output_format,
    skills: sort(project.skills),
    subreddits: subs,
    competitors_on_reddit: Object.keys(project.competitor_presence || {}).sort()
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

// Execute one agent against a brief and persist the result to the runs table.
// If a prior completed run exists with the SAME input fingerprint (same brand +
// identical inputs + brain + context + model), reuse it — no model call, no
// tokens, no cost — unless opts.fresh forces a re-run.
async function executeAgent(projectId, agentKey, progress, opts = {}) {
  const mod = agentModules[agentKey];
  if (!mod) throw new Error(`Unknown agent: ${agentKey}`);
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');

  // A switched-off agent does not run at all, even if asked directly.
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
      `SELECT summary, data FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`
    ).get(key);
    if (hit) {
      progress(100, 'Retrieved from the database — identical inputs, so nothing was spent.');
      const r = db.prepare(
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, agentKey, model, 'done', 'cached', hit.summary, hit.data, key);
      db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
      return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode: 'cached', summary: hit.summary, cached: true, cost_usd: 0 };
    }
  }

  const prior = priorRunsFor(projectId);
  const t0 = Date.now();
  let out, mode, summary;
  try { ({ data: out, mode, summary } = await mod.run(project, prior, progress)); }
  catch (e) {
    if (/api key|key configured|no .*key/i.test(e.message || '')) throw e;   // genuine config error — surface it
    out = { summary: `${agentName(agentKey)} — could not complete (degraded): ${e.message}`, sections: [{ heading: '⚠ This agent could not complete', text: `An unexpected error degraded this agent so the run could continue: ${e.message}. Nothing was fabricated — ReRun this agent; every other agent is unaffected.` }] };
    mode = 'degraded'; summary = out.summary;
  }
  // What the run actually consumed, so the next estimate for this agent + model
  // is a measurement rather than a guess.
  const usage = llm.getLastUsage();
  const cost = llm.costOfUsage(model, usage);
  const elapsed = Date.now() - t0;

  const r = db.prepare(
    `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,elapsed_ms,tokens_in,tokens_out,cost_usd,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))`
  ).run(projectId, project.brand, agentKey, model, 'done', mode, summary, JSON.stringify(out), key,
    elapsed, usage.in, usage.out, cost);
  db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, projectId);
  return {
    runId: Number(r.lastInsertRowid), agent: agentKey, model, mode, summary,
    elapsed_ms: elapsed, tokens_in: usage.in, tokens_out: usage.out,
    cost_usd: cost, cost_formatted: models.fmtUSD(cost)
  };
}

// On-demand verification: run the Fact & Source Verifier over whatever outputs
// exist, then APPLY its edits so the moderated version becomes the canonical one
// the user sees and exports. Originals are preserved (a new mode:'verified'
// revision is written per changed agent; "latest per agent" surfaces it) so it is
// reversible. cache_key:'verified' keeps these revisions out of the input cache.
async function verifyAndApply(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  progress(5, 'Running the Fact & Source Verifier on an independent model…');
  await executeAgent(projectId, 'verify',
    (pc, m) => progress(Math.min(6 + Math.round((pc || 0) * 0.6), 66), m || 'Verifying claims…'),
    { fresh: true, skipGate: true });

  const runs = orderedRuns(projectId);
  const edits = collectEdits(runs);
  const counts = { relabelled: 0, removed: 0, agentsChanged: 0, edits: edits.length };
  if (!edits.length) {
    progress(100, 'Verifier found nothing to change — every claim is already sourced.');
    return { ...counts, message: 'Verifier found nothing to change — every claim is already sourced.' };
  }

  progress(74, 'Applying the verified changes to the output…');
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

// ---- quality sharpening (on-demand) ------------------------------------------
// The verifier guarantees the output is TRUE. This drives it to be GREAT: an
// independent judge scores the output on the 11-point rubric and a bounded
// rewrite loop lifts the weak dimensions toward the bar. Truth is a gate the
// score can never buy past.
const SHARPEN_AGENTS = ['brand', 'algorithm', 'rules', 'strategy', 'execution'];
const SHARPEN_SCHEMA = 'Return ONLY valid JSON in this exact shape (no prose, no code fences): {"summary":"one tight paragraph","sections":[{"heading":"…","bullets":["…"]},{"heading":"…","text":"…"},{"heading":"…","table":{"columns":["…"],"rows":[["…"]]}}]}. Use whichever section variant fits each block; keep it specific to this brand and brief.';
const round1 = x => Math.round((Number(x) || 0) * 10) / 10;
const barFor = key => Number(getSetting(`sharpen_bar_${key}`)) || sharpen.DEFAULT_BAR;

function briefTextFor(p) {
  const keys = ['brand', 'category', 'url', 'objective', 'geography', 'inorganic_budget', 'period_start', 'period_end', 'competitors'];
  const lines = [];
  for (const k of keys) {
    const v = p && p[k];
    if (v == null) continue;
    const s = Array.isArray(v) ? v.join(', ') : String(v);
    if (s.trim()) lines.push(`${k}: ${s}`);
  }
  return lines.join('\n') || JSON.stringify(p || {}).slice(0, 2000);
}

async function sharpenAll(projectId, progress) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');
  const briefText = briefTextFor(project);
  const byAgent = Object.fromEntries(orderedRuns(projectId).map(r => [r.agent, r]));
  const scoped = SHARPEN_AGENTS.filter(k => byAgent[k] && byAgent[k].data);
  if (!scoped.length) { progress(100, 'No sharpenable outputs yet — run the agents first.'); return { agents: [], message: 'Run the agents first, then sharpen.' }; }
  const results = [];
  for (let i = 0; i < scoped.length; i++) {
    const key = scoped[i]; const r = byAgent[key]; const name = agentName(key); const bar = barFor(key);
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
      return json(res, job ? 200 : 404, job ? jobView(job) : { error: 'Job not found' });
    }

    // Upload a Project Brain file (raw body; relative path in ?name=). Any extension.
    if (p === '/api/brain' && req.method === 'POST') {
      const name = url.searchParams.get('name') || 'file';
      const buf = await readRaw(req);
      if (!buf.length) return json(res, 400, { error: 'Empty file' });
      const saved = llm.saveBrainFile(name, buf);
      return json(res, 200, { ...saved, brain_chars: llm.getBrain().length });
    }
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

    let cx = p.match(/^\/api\/context\/(\d+)$/);
    if (cx && req.method === 'DELETE')
      return json(res, context.deleteFile(Number(cx[1])) ? 200 : 404, { ok: true });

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
      const already = activeJob(`run_${agentKey}`, pid);
      if (already) return json(res, 200, { job: already });
      const jobId = startJob(`run_${agentKey}`, (progress) => executeAgent(pid, agentKey, progress, { fresh }), { agent: agentKey, project_id: pid });
      return json(res, 200, { job: jobId });
    }

    // Run the whole chain in order.
    mm = p.match(/^\/api\/projects\/(\d+)\/run-all$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const fresh = url.searchParams.get('fresh') === '1';
      const already = activeJob('run_all', pid);
      if (already) return json(res, 200, { job: already });
      const jobId = startJob('run_all', async (progress) => {
        const results = [];
        // Strictly sequential, top to bottom. Each agent starts only after the
        // previous one has finished and been written to the database, so its
        // context contains every prior agent's completed output.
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
              halted: true, haltedAt: agentKey, haltedAtName: name, error: r.error, waiting
            };
          }
        }
        const spent = results.reduce((s, r) => s + ((r && r.cost_usd) || 0), 0);
        return { ran: results.length, agents: results, halted: false, waiting: [], spent_usd: spent, spent_formatted: models.fmtUSD(spent) };
      }, { project_id: pid });
      return json(res, 200, { job: jobId });
    }

    // Export the deliverable in the chosen format (async job).
    mm = p.match(/^\/api\/projects\/(\d+)\/export$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const body = await readBody(req).catch(() => ({}));
      const already = activeJob('export', pid);
      if (already) return json(res, 200, { job: already });
      const jobId = startJob('export', async (progress) => {
        progress(20, 'Assembling the deliverable…');
        const out = exportProject(pid, (body.format || '').toLowerCase());
        progress(100, 'Done');
        return out;
      }, { project_id: pid });
      return json(res, 200, { job: jobId });
    }

    // Verify & moderate: run the verifier, then apply its changes so the
    // moderated output is what is shown on screen and exported.
    mm = p.match(/^\/api\/projects\/(\d+)\/verify-apply$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const already = activeJob('verify_apply', pid);
      if (already) return json(res, 200, { job: already });
      return json(res, 200, { job: startJob('verify_apply', (progress) => verifyAndApply(pid, progress), { project_id: pid }) });
    }
    mm = p.match(/^\/api\/projects\/(\d+)\/sharpen$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]);
      if (!getProject(pid)) return json(res, 404, { error: 'Brief not found' });
      const already = activeJob('sharpen', pid);
      if (already) return json(res, 200, { job: already });
      return json(res, 200, { job: startJob('sharpen', (progress) => sharpenAll(pid, progress), { project_id: pid }) });
    }

    // Retrieve the latest output for one agent (full data).
    mm = p.match(/^\/api\/projects\/(\d+)\/runs\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const row = db.prepare(
        'SELECT * FROM runs WHERE project_id = ? AND agent = ? ORDER BY id DESC LIMIT 1').get(Number(mm[1]), mm[2]);
      if (!row) return json(res, 404, { error: 'No run yet' });
      let d; try { d = JSON.parse(row.data); } catch { d = {}; }
      return json(res, 200, {
        agent: row.agent, model: row.model, mode: row.mode, summary: row.summary,
        created_at: row.created_at, elapsed_ms: row.elapsed_ms, cost_usd: row.cost_usd,
        cost_formatted: models.fmtUSD(row.cost_usd), data: d
      });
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
    // Buffered + EAGAIN-retrying: an evicted file must never hang a request.
    try {
      const buf = await fsx.readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
      return res.end(buf);
    } catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end(`Could not read ${path.basename(file)} (${e.code || e.message}).`);
    }
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

// Only bind the port when run directly (`node server.js`); requiring this module
// exposes the helpers below without starting a listener.
if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} already in use — another R+ AI instance is running. Exiting.`);
      process.exit(0);   // clean exit so a supervisor does not tight-loop
    }
    console.error('Server error:', e.message);
    process.exit(1);
  });
  // Keep the process alive through transient errors instead of crashing.
  process.on('uncaughtException', (e) => console.error('Uncaught:', e && e.stack || e));
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e && e.stack || e));
  const warmed = fsx.warm(__dirname);
  if (warmed.failed) console.error(`[warm] ${warmed.failed} file(s) could not be read`);
  server.listen(PORT, () => console.log(
    `[${new Date().toISOString()}] R+ AI running at http://localhost:${PORT}  |  OpenRouter: ${llm.hasOpenRouter() ? 'connected' : 'no key'}  |  Anthropic: ${llm.hasAnthropic() ? 'connected' : 'no key'}`));
}

module.exports = { cacheKeyFor, canonicalInputs, executeAgent, briefFields, agentEstimate, measuredFor };
