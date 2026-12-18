// HireAI — backend server. Zero external dependencies (Node 22.5+). Serves the
// SPA from /public and exposes the REST API for the agent network: the mandate
// form + database, the agent runners with their per-agent model selection, the
// candidate ledger, live talent sources, and document export.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const llm = require('./agents/llm');
const { AGENTS } = require('./agents/pipeline');
const { TIER_LABEL } = require('./agents/models');   // every agent: 'Deep research'
const { SKILLS } = require('./agents/skills');
const { buildReport } = require('./agents/report');
const F = require('./agents/framework');
const data = require('./agents/data');
const talent = require('./agents/talent');
const context = require('./agents/context');
const cancel = require('./agents/cancel');
const discover = require('./agents/discover');
const crawlers = require('./agents/crawlers');
const ledger = require('./agents/ledger');
const scorecard = require('./agents/scorecard');
const pool = require('./agents/pool');
const reconcile = require('./agents/reconcile');
const detect = require('./agents/detect');
const net = require('./agents/net');
const revise = require('./agents/revise');
const publish = require('./agents/publish');
const intent = require('./agents/intent');

const OUT_DIR = path.join(__dirname, 'data', 'outputs');
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* exists */ }

// Wired pipeline agents (2–7). Agent 1 (form) is the mandate itself.
const agentModules = {
  background_research: require('./agents/backgroundResearch'),
  super_chro:          require('./agents/superChro'),
  talent_churner:      require('./agents/talentChurner'),
  social_validator:    require('./agents/socialValidator'),
  competitors_eye:     require('./agents/competitorsEye'),
  scorer:              require('./agents/scorer'),
  fact_reconciler:     require('./agents/factReconciler')
};
// Pipeline execution order: strictly top to bottom, exactly as the agents are
// numbered and displayed (2 → 7). Agents run ONE AT A TIME, never in parallel,
// so that every agent can read the finished output of every agent before it and
// build its comprehensive context from the whole chain.
const RUN_ORDER = AGENTS.filter(a => agentModules[a.key]).map(a => a.key);

// Which typed payload each agent writes, and where it lands. These are the
// structured objects the dashboard charts and the exports build on — the prose
// sections are for reading, these are for working with.
const LEDGER_SINK = {
  super_chro: (id, d) => {
    const out = {};
    if (d.jd && typeof d.jd === 'object') { saveJD(id, d.jd); out.jd = true; }
    if (Array.isArray(d.scorecard) && d.scorecard.length) {
      out.criteria = scorecard.setCriteria(id, d.scorecard, 'chro').length;
      // Re-derive any scores already on the ledger against the new criteria.
      scorecard.recompute(id);
    }
    return out;
  },
  talent_churner:   (id, d) => ledger.upsert(id, d.candidates),
  social_validator: (id, d) => ledger.applySocial(id, d.validations),
  competitors_eye:  (id, d) => {
    const out = ledger.applyBenchmark(id, d.benchmarks);
    if (d.market && typeof d.market === 'object') { saveBenchmarks(id, d.market); out.market = true; }
    // A competitor-fit score is a scorecard criterion, so folding it in changes totals.
    scorecard.recompute(id);
    return out;
  },
  scorer:           (id, d) => ledger.applyScores(id, d.scores)
};

// Market signals are stored on the mandate's benchmark row so every later check
// can compare against them — the salary numbers come from agent 2 but the pool
// checks that need them run at agent 4.
function saveSignals(mandateId, signals) {
  const cur = getBenchmarks(mandateId) || { category: {}, competitors: [] };
  const merged = { ...signals, ...cur.category };   // a later agent's own figures win
  db.prepare(
    `INSERT INTO market_benchmarks(mandate_id,category,competitors,updated_at) VALUES(?,?,?,datetime('now'))
     ON CONFLICT(mandate_id) DO UPDATE SET category=excluded.category, updated_at=datetime('now')`
  ).run(mandateId, JSON.stringify(merged), JSON.stringify(cur.competitors || []));
}
const mergedSignals = (mandateId, signals) => {
  const stored = (getBenchmarks(mandateId) || {}).category || {};
  return { ...stored, ...signals };
};

// ---- structured deliverables --------------------------------------------------
function saveJD(mandateId, jd) {
  db.prepare(
    `INSERT INTO job_descriptions(mandate_id,data,updated_at) VALUES(?,?,datetime('now'))
     ON CONFLICT(mandate_id) DO UPDATE SET data=excluded.data, updated_at=datetime('now')`
  ).run(mandateId, JSON.stringify(jd));
}
const getJD = mandateId => {
  const r = db.prepare('SELECT data, updated_at FROM job_descriptions WHERE mandate_id = ?').get(mandateId);
  if (!r) return null;
  try { return { ...JSON.parse(r.data), _updated_at: r.updated_at }; } catch { return null; }
};
function saveBenchmarks(mandateId, market) {
  db.prepare(
    `INSERT INTO market_benchmarks(mandate_id,category,competitors,updated_at) VALUES(?,?,?,datetime('now'))
     ON CONFLICT(mandate_id) DO UPDATE SET category=excluded.category, competitors=excluded.competitors, updated_at=datetime('now')`
  ).run(mandateId, JSON.stringify(market.category || {}), JSON.stringify(market.competitors || []));
}
const getBenchmarks = mandateId => {
  const r = db.prepare('SELECT category, competitors, updated_at FROM market_benchmarks WHERE mandate_id = ?').get(mandateId);
  if (!r) return null;
  const p = (x, d) => { try { return JSON.parse(x); } catch { return d; } };
  return { category: p(r.category, {}), competitors: p(r.competitors, []), updated_at: r.updated_at };
};

const PORT = process.env.PORT || 4860;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async job registry ------------------------------------------------------
const jobs = {};
let jobSeq = 0;
// A job can PAUSE and wait for the user. When an agent surfaces a finding that
// changes whether the rest of the chain is even worth running — a budget a third
// below market, a pool too thin to fill the shortlist — continuing on the old
// brief just spends tokens producing an answer to the wrong question. So the run
// stops, hands the finding to the UI, and waits for a decision.
const GATE_TIMEOUT_MS = 30 * 60 * 1000;   // never wait on a user forever
function openGate(job, findings, opts = {}) {
  job.awaiting = { findings, since: Date.now(), ...opts };
  job.message = `Waiting for your decision on ${findings.length} finding${findings.length === 1 ? '' : 's'}`;
  return new Promise(resolve => {
    job._gate = (action) => { job.awaiting = null; job._gate = null; clearTimeout(t); resolve(action || 'continue'); };
    const t = setTimeout(() => { if (job._gate) job._gate('timeout'); }, GATE_TIMEOUT_MS);
  });
}

function startJob(kind, fn, mandateId = null) {
  const id = `job_${++jobSeq}_${kind}`;
  // Every job carries a cancel token so the user can stop it from the UI. The
  // token is ambient for the whole async call tree (see agents/cancel.js), so
  // any in-flight HTTP request is destroyed the moment Stop is pressed.
  const token = new cancel.CancelToken();
  jobs[id] = { id, kind, mandateId, progress: 0, message: 'Starting…', done: false, error: null, result: null, cancel: token, stopped: false, awaiting: null, _gate: null };
  const progress = (p, msg) => { jobs[id].progress = p; if (msg) jobs[id].message = msg; };
  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result/log stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  cancel.withCancel(token, () => fn(progress))
    .then(result => { jobs[id].progress = 100; jobs[id].done = true; jobs[id].result = result; expire(); })
    .catch(err => {
      jobs[id].done = true;
      jobs[id].error = err && err.offline ? net.OFFLINE_MESSAGE : err.message;
      jobs[id].offline = !!(err && (err.offline || net.isOfflineError(err)));
      if (jobs[id].offline) jobs[id].error = net.OFFLINE_MESSAGE;
      expire();
    });
  return id;
}

// An identical job already running for the same mandate — a second tab, a
// reload-then-click, or another admin working the same mandate — would
// otherwise start a fully independent agent chain alongside it, racing on the
// same candidate-ledger rows and doubling real LLM/crawl spend. Route handlers
// check this before calling startJob and hand back the existing job instead.
function activeJob(kind, mandateId) {
  for (const id in jobs) {
    const j = jobs[id];
    if (!j.done && j.kind === kind && j.mandateId === mandateId) return id;
  }
  return null;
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

// The job-portal / source tick-boxes on the form. Only sources the user says
// they have are ever planned against.
const PORTAL_KEYS = F.PORTALS.map(([k, label]) => ({ key: k, label }));
function parsePortals(v) {
  const b = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  const out = {};
  for (const { key } of PORTAL_KEYS) if (b[key]) out[key] = true;
  const detail = String(b.other_detail || '').trim();
  if (detail) out.other_detail = detail;
  return out;
}
// Scorecard weights: keep only positive numbers, keyed by criterion name.
function parseWeights(v) {
  const b = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  const out = {};
  for (const [k, val] of Object.entries(b)) {
    const n = Number(val);
    if (String(k).trim() && Number.isFinite(n) && n > 0) out[String(k).trim()] = n;
  }
  return out;
}

// Serialize a mandate row for the client (JSON columns → arrays/objects).
function outMandate(row) {
  if (!row) return row;
  const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  return {
    ...row,
    competitors: parse(row.competitors, []),
    locations: parse(row.locations, []),
    must_have_skills: parse(row.must_have_skills, []),
    good_to_have_skills: parse(row.good_to_have_skills, []),
    skills: parse(row.skills, []),
    sourcing_channels: parse(row.sourcing_channels, {}),
    portal_access: parse(row.portal_access, {}),
    scorecard_weights: parse(row.scorecard_weights, {}),
    company_handles: parse(row.company_handles, {}),
    competitor_handles: parse(row.competitor_handles, {})
  };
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

const getMandate = id => outMandate(db.prepare('SELECT * FROM mandates WHERE id = ?').get(id));

// Build the field set from a submitted/edited mandate body.
function mandateFields(b) {
  const fmt = OUTPUT_FORMATS.includes(String(b.output_format || '').toLowerCase())
    ? String(b.output_format).toLowerCase() : 'pptx';
  const str = k => String(b[k] || '').trim();
  return {
    company: str('company'),
    role_title: str('role_title'),
    job_domain: str('job_domain'),
    seniority: str('seniority'),
    url: str('url'),
    careers_url: str('careers_url'),
    industry: str('industry'),
    company_size: str('company_size'),
    company_stage: str('company_stage'),
    competitors: JSON.stringify(asArray(b.competitors)),
    locations: JSON.stringify(asArray(b.locations)),
    work_model: str('work_model'),
    openings: str('openings'),
    experience_min: str('experience_min'),
    experience_max: str('experience_max'),
    education: str('education'),
    must_have_skills: JSON.stringify(asArray(b.must_have_skills)),
    good_to_have_skills: JSON.stringify(asArray(b.good_to_have_skills)),
    responsibilities: str('responsibilities'),
    success_metrics: str('success_metrics'),
    reporting_to: str('reporting_to'),
    team_context: str('team_context'),
    culture_notes: str('culture_notes'),
    comp_currency: str('comp_currency'),
    comp_range: str('comp_range'),
    comp_structure: str('comp_structure'),
    notice_period: str('notice_period'),
    timeline: str('timeline'),
    diversity_goals: str('diversity_goals'),
    deal_breakers: str('deal_breakers'),
    sourcing_channels: JSON.stringify(parseKV(b.sourcing_channels)),
    portal_access: JSON.stringify(parsePortals(b.portal_access)),
    shortlist_size: str('shortlist_size') || '25',
    enrich_contacts: b.enrich_contacts ? 1 : 0,
    pdl_enabled: b.pdl_enabled ? 1 : 0,
    accept_pattern_emails: b.accept_pattern_emails ? 1 : 0,
    scorecard_weights: JSON.stringify(parseWeights(b.scorecard_weights)),
    output_format: fmt,
    skills: JSON.stringify(asArray(b.skills)),
    company_handles: JSON.stringify(parseKV(b.company_handles)),
    competitor_handles: JSON.stringify(b.competitor_handles && typeof b.competitor_handles === 'object' ? b.competitor_handles : {})
  };
}

// ---- API routes ---------------------------------------------------------------
const routes = {
  'GET /api/health': async () => ({
    ok: true,
    openrouter: llm.hasOpenRouter() ? 'connected' : 'no key',
    anthropic: llm.hasAnthropic() ? 'connected' : 'no key',
    brain_chars: llm.getBrain().length,
    data: { apify: data.hasApify(), dataforseo: data.hasDFS() }
  }),

  'GET /api/settings': async () => ({
    openrouter_configured: llm.hasOpenRouter(),
    anthropic_configured: llm.hasAnthropic(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: llm.getBrain().length,
    apify_configured: data.hasApify(),
    dfs_login: getSetting('dfs_login') || '',
    dfs_configured: data.hasDFS(),
    pdl_configured: !!(getSetting('pdl_api_key') || process.env.PDL_API_KEY),
    // Actors are auto-configured per source (no manual entry needed).
    apify_actors_auto: Object.fromEntries(Object.entries(talent.ACTORS).map(([k]) => [k, talent.actorFor(k)])),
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
    if (b.pdl_api_key) setSetting('pdl_api_key', b.pdl_api_key);
    if (b.apify_actors && typeof b.apify_actors === 'object')
      for (const [k, v] of Object.entries(b.apify_actors)) setSetting(`apify_actor_${k}`, v);
    if (b.agent_models && typeof b.agent_models === 'object')
      for (const [k, v] of Object.entries(b.agent_models)) setSetting(`model_${k}`, v);
    return {
      ok: true, openrouter_configured: llm.hasOpenRouter(), anthropic_configured: llm.hasAnthropic(),
      brain_chars: llm.getBrain().length, apify_configured: data.hasApify(), dfs_configured: data.hasDFS()
    };
  },

  // How long each agent actually takes HERE. Estimates come from this install's
  // own history rather than a guess in the code — the same agent on the same
  // hardware with the same model is the only honest predictor. A baseline covers
  // the first run, before there is any history to learn from.
  'GET /api/estimates': async () => estimates(),

  // A direct connectivity check, so the UI can tell "the run is stuck" from
  // "this machine is offline" without guessing.
  'GET /api/network': async () => ({ online: await net.online(), message: net.OFFLINE_MESSAGE }),

  // The agent registry (models + roles + status + runnability).
  'GET /api/pipeline': async () => AGENTS.map(a => ({
    ...a,
    tier_label: TIER_LABEL,
    model: llm.modelFor(a.key),
    provider: llm.providerOf(llm.modelFor(a.key)),
    options: llm.optionsFor(a.key),
    runnable: a.key === 'form' ? true : llm.agentRunnable(a.key),
    blocked: a.key === 'form' ? '' : llm.blockedReason(a.key)
  })),

  // Change the balanced-scorecard weights. Pure arithmetic: every candidate's
  // total, band and rank is re-derived from the judgements already stored, with
  // no model call — which is what lets a weight slider re-rank the shortlist
  // live.
  'POST /api/mandates/:id/weights': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const b = await readBody(req);
    scorecard.ensureCriteria(id, m);
    if (Array.isArray(b.criteria)) scorecard.setCriteria(id, b.criteria, 'user');
    else if (b.weights && typeof b.weights === 'object') scorecard.updateWeights(id, b.weights);
    const r = scorecard.recompute(id);
    return { ok: true, criteria: scorecard.listCriteria(id), recomputed: r.updated, candidates: ledger.list(id) };
  },

  // Accept, edit-and-accept, or reject one finding. Accepting writes the value
  // onto the mandate, which changes the cache fingerprint — so every agent below
  // it will re-run against the corrected brief instead of serving a stored
  // answer built on the old assumption. That is the intended consequence, and
  // the response says which agents it affects so the UI can be honest about it.
  'POST /api/mandates/:id/adjustments': async (req, id) => {
    if (!getMandate(id)) throw new Error('Mandate not found');
    const b = await readBody(req);
    let result;
    if (b.all === 'accept' || b.all === 'reject') {
      result = reconcile.resolveAll(id, b.all === 'accept' ? 'accepted' : 'rejected');
    } else {
      if (!b.id) throw new Error('An adjustment id is required');
      result = reconcile.resolve(id, Number(b.id), b.status, b.value ?? null);
    }
    const m = getMandate(id);
    const done = completedAgents(id);
    // Which completed agents no longer match the (now changed) brief.
    const stale = RUN_ORDER.filter(k => done.has(k) && !db.prepare(
      `SELECT 1 FROM runs WHERE mandate_id = ? AND agent = ? AND cache_key = ? AND status = 'done' LIMIT 1`
    ).get(id, k, cacheKeyFor(m, k)));
    // Which completed agents have output that now argues from a superseded
    // brief, and can therefore be revised rather than re-run.
    const acceptedNow = reconcile.list(id, 'accepted').length;
    const revisable = RUN_ORDER.filter(k => done.has(k));
    return {
      ok: true, result, mandate: m,
      adjustments: reconcile.list(id), pending: reconcile.countPending(id),
      stale, staleNames: stale.map(agentName),
      accepted: acceptedNow,
      revisable, revisableNames: revisable.map(agentName)
    };
  },

  // Close a mandate out. Everything already lives in the database — this only
  // records that the work is finished, so the start screen can offer it as
  // history rather than as something still in flight.
  'POST /api/mandates/:id/complete': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const b = await readBody(req).catch(() => ({}));
    const status = b.status === 'active' ? 'active' : 'completed';
    // updated_at is deliberately left alone: closing a mandate out is not an
    // input change, and touching it would invalidate every cached agent run.
    db.prepare(
      `UPDATE mandates SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN datetime('now') ELSE NULL END
       WHERE id = ?`
    ).run(status, status, id);
    return {
      ok: true, status,
      stored: {
        agents: db.prepare("SELECT COUNT(DISTINCT agent) c FROM runs WHERE mandate_id = ? AND status = 'done'").get(id).c,
        candidates: ledger.count(id),
        sourced: pool.stats(id).total,
        reports: db.prepare('SELECT COUNT(*) c FROM outputs WHERE mandate_id = ?').get(id).c
      }
    };
  },

  // Fold the accepted corrections back into an agent's already-stored output, so
  // the chain below it reads a document consistent with the corrected brief
  // rather than one that argues from the old numbers.
  'POST /api/mandates/:id/revise': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const b = await readBody(req).catch(() => ({}));
    const agentKey = String(b.agent || RUN_ORDER[0]);
    if (!agentModules[agentKey]) throw new Error(`Unknown agent: ${agentKey}`);

    // Only corrections accepted since this run was written need folding in.
    const row = db.prepare(
      'SELECT * FROM runs WHERE mandate_id = ? AND agent = ? AND status = \'done\' ORDER BY id DESC LIMIT 1'
    ).get(id, agentKey);
    if (!row) throw new Error('That agent has not produced anything to revise yet');
    // Scoped to what's actually new: a correction accepted the FIRST time this
    // agent was revised is already folded into the stored output above, and
    // including it again would only bloat every future revision's prompt with
    // corrections it has nothing left to do about.
    const accepted = reconcile.list(id, 'accepted')
      .filter(a => !a.resolved_at || a.resolved_at > row.updated_at);
    if (!accepted.length) return { ok: true, revised: false, reason: 'Nothing was accepted, so the output already matches the brief.' };

    const jobId = startJob(`revise_${agentKey}`, async (progress) => {
      let data; try { data = JSON.parse(row.data); } catch { data = null; }
      if (!data) throw new Error('The stored output could not be read');
      const startedAt = new Date();
      const out = await revise.reviseRun({ mandate: m, agentKey, data, accepted }, progress);
      const durationMs = Date.now() - startedAt.getTime();

      // Stored under the CURRENT cache key — the mandate has changed, so this is
      // the valid output for the corrected brief and a later Run serves it
      // instead of paying to regenerate.
      const key = cacheKeyFor(m, agentKey);
      const r = db.prepare(
        `INSERT INTO runs(mandate_id,company,role_title,agent,model,status,mode,summary,data,cache_key,
          started_at,finished_at,duration_ms,activity,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?, datetime('now'), ?, ?, datetime('now'))`
      ).run(id, m.company, m.role_title, agentKey, out.model, 'done', 'revised', out.summary,
        JSON.stringify(out.data), key, startedAt.toISOString(), durationMs,
        JSON.stringify({ revision: true, corrections: out.changed, durationMs }));

      // The revised payload flows to the same sinks as an original run would.
      const ledgerResult = mergeLedger(id, agentKey, out.data);
      return { runId: Number(r.lastInsertRowid), agent: agentKey, corrections: out.changed,
        durationMs, ledger: ledgerResult };
    });
    return { job: jobId };
  },

  // Edit the JD document by hand.
  'POST /api/mandates/:id/jd': async (req, id) => {
    if (!getMandate(id)) throw new Error('Mandate not found');
    const b = await readBody(req);
    if (!b || typeof b !== 'object') throw new Error('A JD object is required');
    saveJD(id, b);
    return { ok: true, jd: getJD(id) };
  },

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

  // Auto-discover the official pages for the hiring company and every talent
  // competitor. The form calls this itself as the user types.
  'POST /api/discover-pages': async (req) => {
    const b = await readBody(req);
    const company = String(b.company || '').trim();
    if (!company) throw new Error('Company is required');
    const jobId = startJob('discover', (progress) =>
      discover.discoverAll({
        brand: company,
        url: String(b.url || '').trim(),
        competitors: asArray(b.competitors),
        category: String(b.industry || '').trim(),
        geography: asArray(b.locations).join(', ')
      }, progress));
    return { job: jobId };
  },

  // Form option lists.
  'GET /api/skills': async () => SKILLS,
  'GET /api/form-options': async () => ({
    portals: PORTAL_KEYS,
    default_weights: F.DEFAULT_WEIGHTS,
    seniority: ['Intern / Trainee', 'Entry level', 'Individual contributor', 'Senior IC', 'Lead / Principal',
      'Manager', 'Senior Manager', 'Director', 'VP', 'CXO', 'Founder / Partner'],
    work_model: ['Onsite', 'Hybrid', 'Remote', 'Flexible'],
    company_size: ['1-10', '11-50', '51-200', '201-500', '501-1000', '1001-5000', '5001-10000', '10000+'],
    company_stage: ['Pre-seed / Seed', 'Series A–B', 'Series C+', 'Profitable private', 'Listed', 'MNC subsidiary', 'Family business', 'PSU / Government', 'Non-profit'],
    domains: ['Engineering', 'Product', 'Design', 'Data & Analytics', 'Sales', 'Marketing', 'Finance',
      'Human Resources', 'Operations', 'Supply Chain', 'Legal', 'Customer Success', 'Research', 'Manufacturing', 'Healthcare', 'Education']
  }),

  // Project Brain files (global hiring knowledge folder).
  'GET /api/brain': async () => ({ files: llm.listBrainFiles(), brain_chars: llm.getBrain().length }),

  // Distinct companies with their most recent mandate id — powers auto-fill.
  'GET /api/companies': async () => db.prepare(
    `SELECT company, MAX(id) AS latest_id, COUNT(*) AS mandates, MAX(updated_at) AS updated_at
     FROM mandates GROUP BY company ORDER BY updated_at DESC`).all(),

  // THE CLIENT HISTORY. One row per company the app has ever worked a mandate
  // for, with everything that was produced for them. This is what the start
  // screen offers after a run is closed out — a recruiter's next action is
  // almost always "another role for someone I already know".
  'GET /api/clients': async () => {
    const rows = db.prepare(
      `SELECT company,
              COUNT(*)                       AS mandates,
              MAX(id)                        AS latest_id,
              MAX(updated_at)                AS last_activity,
              SUM(status = 'completed')      AS completed,
              MAX(industry)                  AS industry,
              MAX(url)                       AS url
       FROM mandates GROUP BY company ORDER BY MAX(updated_at) DESC`).all();
    return rows.map(c => {
      const latest = getMandate(c.latest_id);
      const roles = db.prepare(
        `SELECT id, role_title, status, completed_at, updated_at FROM mandates
         WHERE company = ? ORDER BY id DESC LIMIT 8`).all(c.company);
      const counts = db.prepare(
        `SELECT (SELECT COUNT(*) FROM candidates WHERE mandate_id IN (SELECT id FROM mandates WHERE company = ?)) AS candidates,
                (SELECT COUNT(*) FROM sourced_profiles WHERE mandate_id IN (SELECT id FROM mandates WHERE company = ?)) AS sourced,
                (SELECT COUNT(*) FROM outputs WHERE mandate_id IN (SELECT id FROM mandates WHERE company = ?)) AS reports`
      ).get(c.company, c.company, c.company);
      return { ...c, ...counts, roles, latest_role: latest ? latest.role_title : '' };
    });
  },

  // Everything autofill would copy from a client's most recent mandate, so the
  // prompt can show exactly what the user is agreeing to before they agree.
  'GET /api/clients/prefill': async (req, _id, q) => {
    const company = (q.get('company') || '').trim();
    if (!company) throw new Error('company query param required');
    const row = db.prepare(
      'SELECT * FROM mandates WHERE lower(company) = lower(?) ORDER BY id DESC LIMIT 1').get(company);
    if (!row) return { found: false };
    const m = outMandate(row);
    const list = a => (a || []).join(', ');
    return {
      found: true,
      mandate: m,
      // A short, honest summary of what carries over — not the whole object.
      summary: [
        ['Role', m.role_title], ['Job domain', m.job_domain], ['Seniority', m.seniority],
        ['Locations', list(m.locations)], ['Experience', [m.experience_min, m.experience_max].filter(Boolean).join('–')],
        ['Must-have skills', list(m.must_have_skills)], ['Talent competitors', list(m.competitors)],
        ['Compensation', [m.comp_currency, m.comp_range].filter(Boolean).join(' ')],
        ['Talent sources', Object.keys(m.portal_access || {}).filter(k => k !== 'other_detail').join(', ')],
        ['Scorecard weights', Object.keys(m.scorecard_weights || {}).length ? `${Object.keys(m.scorecard_weights).length} criteria` : ''],
        ['Methods attached', (m.skills || []).length ? `${m.skills.length} selected` : '']
      ].filter(r => r[1]),
      // The client-level facts that carry over even on a fresh start — these
      // describe the company, not the role, so re-typing them helps nobody.
      client_only: {
        company: m.company, url: m.url, careers_url: m.careers_url, industry: m.industry,
        company_size: m.company_size, company_stage: m.company_stage,
        company_handles: m.company_handles, competitor_handles: m.competitor_handles
      }
    };
  },

  // Latest mandate for a company (case-insensitive) — used to prefill the form.
  'GET /api/companies/latest': async (req, _id, q) => {
    const company = (q.get('company') || '').trim();
    if (!company) throw new Error('company query param required');
    const role = (q.get('role') || '').trim();
    const row = role
      ? db.prepare('SELECT * FROM mandates WHERE lower(company) = lower(?) AND lower(role_title) = lower(?) ORDER BY id DESC LIMIT 1').get(company, role)
        || db.prepare('SELECT * FROM mandates WHERE lower(company) = lower(?) ORDER BY id DESC LIMIT 1').get(company)
      : db.prepare('SELECT * FROM mandates WHERE lower(company) = lower(?) ORDER BY id DESC LIMIT 1').get(company);
    return { found: !!row, mandate: outMandate(row) };
  },

  // Create a mandate (a fresh run of Agent 1).
  'POST /api/mandates': async (req) => {
    const b = await readBody(req);
    const f = mandateFields(b);
    if (!f.company) throw new Error('Hiring company is required');
    if (!f.role_title) throw new Error('Role is required');
    const cols = Object.keys(f);
    const r = db.prepare(
      `INSERT INTO mandates(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`
    ).run(...cols.map(c => f[c]));
    return getMandate(Number(r.lastInsertRowid));
  },
  'GET /api/mandates': async () => db.prepare(
    'SELECT * FROM mandates ORDER BY id DESC LIMIT 50').all().map(outMandate),

  'GET /api/mandates/:id': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    return m;
  },
  'PUT /api/mandates/:id': async (req, id) => {
    if (!getMandate(id)) throw new Error('Mandate not found');
    const b = await readBody(req);
    const f = mandateFields(b);
    if (!f.company) throw new Error('Hiring company is required');
    if (!f.role_title) throw new Error('Role is required');
    const cols = Object.keys(f);
    db.prepare(
      `UPDATE mandates SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...cols.map(c => f[c]), id);
    return getMandate(id);
  },

  // Runs recorded against a mandate — latest per agent.
  'GET /api/mandates/:id/runs': async (req, id) => {
    const rows = db.prepare(
      `SELECT r.id,r.agent,r.model,r.status,r.mode,r.summary,r.created_at,r.duration_ms,r.activity
       FROM runs r
       JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE mandate_id = ? GROUP BY agent) latest
         ON latest.mid = r.id
       WHERE r.mandate_id = ?`).all(id, id)
      .map(r => { let a; try { a = JSON.parse(r.activity || '{}'); } catch { a = {}; } return { ...r, activity: a }; });
    const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
    return rows.sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99));
  },

  // Which agents already have a stored result for THIS mandate's exact inputs.
  'GET /api/mandates/:id/cached': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const out = {};
    for (const key of RUN_ORDER) {
      const hit = db.prepare(
        `SELECT id FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' LIMIT 1`
      ).get(cacheKeyFor(m, key));
      out[key] = !!hit;
    }
    return out;
  },

  // Chain status per agent: does it have output, and is it blocked waiting for
  // agents above it? Drives the "waiting" state in the runner.
  'GET /api/mandates/:id/chain': async (req, id) => {
    if (!getMandate(id)) throw new Error('Mandate not found');
    const done = completedAgents(id);
    const out = {};
    RUN_ORDER.forEach((key, i) => {
      const missing = RUN_ORDER.slice(0, i).filter(k => !done.has(k));
      out[key] = { done: done.has(key), blocked: missing.length > 0, missing, missingNames: missing.map(agentName) };
    });
    return out;
  },

  // The candidate ledger for a mandate — the shortlist as data.
  'GET /api/mandates/:id/candidates': async (req, id) => ledger.list(id),

  // Every profile the crawler scraped, shortlisted or not, with the pass that
  // surfaced each one.
  'GET /api/mandates/:id/pool': async (req, id) => ({
    stats: pool.stats(id),
    profiles: pool.list(id)
  }),

  // Brief-vs-reality findings raised by the agents.
  'GET /api/mandates/:id/adjustments': async (req, id) => ({
    adjustments: reconcile.list(id),
    pending: reconcile.countPending(id),
    fields: reconcile.FIELDS
  }),

  // The balanced scorecard: the live criteria and weights.
  'GET /api/mandates/:id/scorecard': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    return { criteria: scorecard.ensureCriteria(id, m) };
  },

  // The Super CHRO's job description document.
  'GET /api/mandates/:id/jd': async (req, id) => getJD(id) || { empty: true },

  // JD Publishing Kit: a public-safe, per-board version of the JD, wording
  // warnings, and the tracker of what the user has actually posted. HireAI never
  // posts on the user's behalf — see agents/publish.js for why.
  'GET /api/mandates/:id/publish': async (req, id, sp) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const jd = getJD(id);
    const kit = publish.buildKit(m, jd, { showSalary: !!sp && sp.get('salary') === '1' });
    const tracked = Object.fromEntries(publish.listPostings(id).map(r => [r.platform, r]));
    return { ...kit, hasJD: !!jd, tracker: tracked, statuses: publish.STATUSES };
  },
  // Record what the user did on a board (status, link, applicants, notes). Only
  // ever what they typed — nothing here is inferred or scraped.
  'POST /api/mandates/:id/posting': async (req, id) => {
    if (!getMandate(id)) throw new Error('Mandate not found');
    const b = await readBody(req);
    return { ok: true, posting: publish.setPosting(id, String(b.platform || ''), {
      status: b.status, url: b.url, applicants: b.applicants, notes: b.notes }) };
  },

  // Movement intent: how likely each shortlisted person is to entertain a move.
  'GET /api/mandates/:id/intent': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const rows = ledger.list(id);
    const counts = {};
    for (const c of rows) { const b = c.intent_band || 'Not assessed'; counts[b] = (counts[b] || 0) + 1; }
    return { counts, assessed: rows.filter(c => c.intent_band).length, total: rows.length, gated: (() => { try { return compliance.euGated(m); } catch { return false; } })() };
  },
  // {research:false} scores instantly from what is already known (free, no model).
  // {research:true} first checks recent public news on each employer — one
  // batched web-enabled model call — then scores. That one is a job.
  'POST /api/mandates/:id/intent': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    if (!ledger.count(id)) throw new Error('There is no shortlist yet — run The Talent Churner first.');
    // Movement scoring is profiling of named individuals; for EU/UK mandates it
    // waits for the same candidate-notice step the contact enrichment waits for.
    let gated = false; try { gated = compliance.euGated(m); } catch { /* never block on the gate check itself */ }
    if (gated) throw new Error('This EU/UK mandate is gated: acknowledge the candidate privacy notice first, then movement scoring can run.');
    const b = await readBody(req).catch(() => ({}));
    if (!b.research) return { ok: true, ...intent.assessNow(id, m) };
    const blocked = llm.blockedReason('competitors_eye');
    if (blocked) throw new Error(blocked);
    const job = startJob('intent', (progress) => intent.assessWithResearch(id, m, progress, { fresh: !!b.fresh }));
    return { job };
  },

  // Category + competitor benchmark data from Competitor's Eye.
  'GET /api/mandates/:id/market': async (req, id) => getBenchmarks(id) || { empty: true },

  // Everything the dashboard needs in one round trip.
  'GET /api/mandates/:id/dashboard': async (req, id) => {
    const m = getMandate(id);
    if (!m) throw new Error('Mandate not found');
    const cands = ledger.list(id);
    const criteria = scorecard.ensureCriteria(id, m);
    const done = completedAgents(id);
    const scored = cands.filter(c => c.score != null);
    const avg = arr => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;
    const bandCount = {};
    for (const c of cands) if (c.band) bandCount[c.band] = (bandCount[c.band] || 0) + 1;
    // Average 1-5 per criterion across the shortlist — the radar on the dashboard.
    const perCriterion = criteria.map(cr => {
      const vals = cands.map(c => (c.scorecard || []).find(x => String(x.criterion).toLowerCase() === cr.name.toLowerCase()))
        .filter(Boolean).map(x => Number(x.score)).filter(Number.isFinite);
      return { criterion: cr.name, weight: cr.weight, avg: avg(vals), n: vals.length };
    });
    const bySource = {}, byCompany = {}, byLocation = {};
    for (const c of cands) {
      if (c.source) bySource[c.source] = (bySource[c.source] || 0) + 1;
      if (c.current_company) byCompany[c.current_company] = (byCompany[c.current_company] || 0) + 1;
      if (c.location) byLocation[c.location] = (byLocation[c.location] || 0) + 1;
    }
    const socials = cands.map(c => c.social_scores || {});
    return {
      mandate: m,
      agents: AGENTS.map(a => ({
        key: a.key, n: a.n, name: a.name, role: a.role,
        done: a.key === 'form' ? true : done.has(a.key),
        model: a.key === 'form' ? '' : llm.modelFor(a.key),
        blocked: a.key === 'form' ? '' : llm.blockedReason(a.key)
      })),
      progress: Math.round((done.size / RUN_ORDER.length) * 100),
      counts: {
        candidates: cands.length,
        scored: scored.length,
        validated: cands.filter(c => c.stage === 'validated' || c.stage === 'benchmarked' || c.stage === 'scored').length,
        benchmarked: cands.filter(c => c.competitor_fit != null).length,
        atCompetitors: cands.filter(c => c.is_competitor).length,
        withEmail: cands.filter(c => c.email).length,
        withPhone: cands.filter(c => c.phone).length,
        scraped: pool.stats(id).total,
        rejected: pool.stats(id).rejected,
        openings: Number(String(m.openings || '').replace(/\D/g, '')) || 1,
        target: Number(String(m.shortlist_size || '').replace(/\D/g, '')) || 25
      },
      scores: {
        top: scored.slice(0, 10).map(c => ({ name: c.name, score: c.score, band: c.band, company: c.current_company })),
        average: avg(scored.map(c => c.score)),
        best: scored.length ? scored[0].score : null,
        bands: bandCount,
        distribution: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => ({
          bucket: `${i * 10}-${i * 10 + 10}`,
          n: scored.filter(c => c.score >= i * 10 && c.score < (i + 1) * 10).length
        }))
      },
      criteria, perCriterion,
      social: {
        sentiment: avg(socials.map(x => x.sentiment).filter(Number.isFinite)),
        intelligence: avg(socials.map(x => x.intelligence).filter(Number.isFinite)),
        knowledge: avg(socials.map(x => x.professional_knowledge).filter(Number.isFinite))
      },
      mix: {
        source: Object.entries(bySource).map(([k, v]) => ({ label: k, n: v })).sort((a, b) => b.n - a.n),
        company: Object.entries(byCompany).map(([k, v]) => ({ label: k, n: v })).sort((a, b) => b.n - a.n).slice(0, 10),
        location: Object.entries(byLocation).map(([k, v]) => ({ label: k, n: v })).sort((a, b) => b.n - a.n).slice(0, 8)
      },
      work: (() => {
        const rows = db.prepare(
          `SELECT r.agent, r.duration_ms, r.mode, r.activity FROM runs r
           JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE mandate_id = ? AND status = 'done' GROUP BY agent) l
             ON l.mid = r.id`).all(id);
        const acts = rows.map(r => { try { return JSON.parse(r.activity || '{}'); } catch { return {}; } });
        const sum = k => acts.reduce((a, x) => a + ((x.crawl && x.crawl[k]) || 0), 0);
        return {
          totalMs: rows.reduce((a, r) => a + (r.duration_ms || 0), 0),
          agents: rows.map(r => ({ agent: r.agent, ms: r.duration_ms || 0, mode: r.mode })).sort((a, b) => b.ms - a.ms),
          cached: rows.filter(r => r.mode === 'cached').length,
          linkedinSearches: sum('linkedinSearches'), webSearches: sum('webSearches'),
          pagesCrawled: sum('pagesCrawled'), sitesCrawled: sum('sitesCrawled'),
          jobPostings: sum('jobPostings'), postsRead: sum('postsRead'),
          commentsRead: sum('commentsRead'), serpQueries: sum('serpQueries'),
          tables: acts.reduce((a, x) => a + (x.tables || 0), 0),
          rows: acts.reduce((a, x) => a + (x.rows || 0), 0)
        };
      })(),
      estimates: estimates(),
      pool: pool.stats(id),
      adjustments: { pending: reconcile.countPending(id), all: reconcile.list(id).length },
      market: getBenchmarks(id),
      jd: getJD(id) ? true : false,
      outputs: db.prepare('SELECT id,format,filename,summary,created_at FROM outputs WHERE mandate_id = ? ORDER BY id DESC LIMIT 5').all(id)
    };
  },

  // Generated deliverable files for a mandate.
  'GET /api/mandates/:id/outputs': async (req, id) =>
    db.prepare('SELECT id,title,format,filename,summary,created_at FROM outputs WHERE mandate_id = ? ORDER BY id DESC').all(id),

  // Context files attached to a mandate.
  'GET /api/mandates/:id/context': async (req, id) => context.listFiles(id)
};

// ---- run-time estimates --------------------------------------------------------
// Deep research with live crawling is slow and variable, so a single average
// misleads. The median of recent live runs is used instead — one pathological
// 40-minute run should not move the estimate for the next one.
const BASELINE_MS = {
  background_research: 5 * 60000, super_chro: 4 * 60000, talent_churner: 8 * 60000,
  social_validator: 6 * 60000, competitors_eye: 6 * 60000, scorer: 5 * 60000
};
function estimates() {
  const out = {};
  for (const key of RUN_ORDER) {
    const rows = db.prepare(
      `SELECT duration_ms FROM runs
       WHERE agent = ? AND status = 'done' AND mode = 'live' AND duration_ms > 1000
       ORDER BY id DESC LIMIT 12`).all(key).map(r => r.duration_ms).sort((a, b) => a - b);
    const median = rows.length ? rows[Math.floor(rows.length / 2)] : null;
    out[key] = {
      ms: median || BASELINE_MS[key] || 5 * 60000,
      samples: rows.length,
      basis: rows.length ? `median of your last ${rows.length} run${rows.length === 1 ? '' : 's'}` : 'typical for this agent — no history yet',
      fastest: rows.length ? rows[0] : null,
      slowest: rows.length ? rows[rows.length - 1] : null
    };
  }
  out._total = { ms: RUN_ORDER.reduce((a, k) => a + out[k].ms, 0) };
  return out;
}

// ---- agent run helpers --------------------------------------------------------
// Latest run per agent, parsed, in pipeline order — the context for downstream agents.
function priorRunsFor(mandateId) {
  const rows = db.prepare(
    `SELECT r.agent, r.summary, r.data FROM runs r
     JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE mandate_id = ? AND status = 'done' GROUP BY agent) latest
       ON latest.mid = r.id`).all(mandateId);
  const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
  return rows
    .sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99))
    .map(r => ({ agent: r.agent, summary: r.summary, data: r.data }));
}

// ---- chain integrity ----------------------------------------------------------
// The network is a chain: every agent builds on the complete output of every
// agent above it. So an agent may only start once ALL of its predecessors have a
// finished output for this mandate. If one breaks, everything below it WAITS for
// it rather than running on an incomplete context — which, in recruitment, is
// how you end up scoring a shortlist nobody sourced.
function completedAgents(mandateId) {
  return new Set(db.prepare(
    "SELECT DISTINCT agent FROM runs WHERE mandate_id = ? AND status = 'done' AND data <> '{}' AND data <> ''"
  ).all(mandateId).map(r => r.agent));
}
function missingPredecessors(mandateId, agentKey) {
  const i = RUN_ORDER.indexOf(agentKey);
  if (i <= 0) return [];
  const done = completedAgents(mandateId);
  return RUN_ORDER.slice(0, i).filter(k => !done.has(k));
}
const agentName = key => (AGENTS.find(a => a.key === key) || {}).name || key;

// Latest run per agent (with model/mode + parsed data), in pipeline order — for export.
function orderedRuns(mandateId) {
  const rows = db.prepare(
    `SELECT r.agent, r.model, r.mode, r.summary, r.data FROM runs r
     JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE mandate_id = ? AND status = 'done' GROUP BY agent) latest
       ON latest.mid = r.id`).all(mandateId);
  const order = Object.fromEntries(RUN_ORDER.map((k, i) => [k, i]));
  return rows
    .sort((a, b) => (order[a.agent] ?? 99) - (order[b.agent] ?? 99))
    .map(r => { let d; try { d = JSON.parse(r.data); } catch { d = {}; } return { agent: r.agent, model: r.model, mode: r.mode, summary: r.summary, data: d }; });
}

// Build + persist the deliverable file for a mandate in the given format.
function exportMandate(mandateId, format) {
  const m = getMandate(mandateId);
  if (!m) throw new Error('Mandate not found');
  const runs = orderedRuns(mandateId);
  const fmt = format || m.output_format || 'pptx';
  const dateStr = new Date().toISOString().slice(0, 10);
  const { buffer, filename, fmt: usedFmt, candidates } = buildReport(m, runs, fmt, dateStr);
  const dir = path.join(OUT_DIR, String(mandateId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), buffer);
  const title = `${m.company} — ${m.role_title} Hiring Report`;
  const r = db.prepare(
    'INSERT INTO outputs(mandate_id,agent,title,format,filename,summary) VALUES(?,?,?,?,?,?)'
  ).run(mandateId, 'report', title, usedFmt, filename,
    `${runs.length} agents · ${candidates} candidates · ${(buffer.length / 1024).toFixed(0)} KB`);
  return { id: Number(r.lastInsertRowid), filename, format: usedFmt, agents: runs.length, candidates, bytes: buffer.length };
}

// Canonical input fingerprint for an agent run: every mandate input + attached
// context + Project Brain + the selected model. An identical fingerprint means
// the stored output is still valid, so the agent is NOT re-run unless asked.
function canonicalInputs(m) {
  const sort = a => Array.isArray(a) ? [...a].map(x => String(x).trim()).sort() : a;
  const sortMap = o => (o && typeof o === 'object')
    ? Object.keys(o).sort().reduce((acc, k) => (acc[k] = o[k], acc), {}) : {};
  const str = k => String(m[k] || '').trim();
  const out = {};
  for (const k of ['company', 'role_title', 'job_domain', 'seniority', 'url', 'careers_url', 'industry',
    'company_size', 'company_stage', 'work_model', 'openings', 'experience_min', 'experience_max',
    'education', 'responsibilities', 'success_metrics', 'reporting_to', 'team_context', 'culture_notes',
    'comp_currency', 'comp_range', 'comp_structure', 'notice_period', 'timeline', 'diversity_goals',
    'deal_breakers', 'shortlist_size', 'output_format']) out[k] = str(k);
  out.company = out.company.toLowerCase();
  for (const k of ['competitors', 'locations', 'must_have_skills', 'good_to_have_skills', 'skills']) out[k] = sort(m[k]);
  for (const k of ['portal_access', 'scorecard_weights', 'company_handles', 'competitor_handles', 'sourcing_channels']) out[k] = sortMap(m[k]);
  return out;
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cacheKeyFor(m, agentKey) {
  return sha(JSON.stringify({
    agent: agentKey,
    model: llm.modelFor(agentKey),
    inputs: canonicalInputs(m),
    context: context.contextText(m.id),
    brain: llm.getBrain()
  }));
}

// Merge an agent's typed payload into the candidate ledger. Never allowed to
// fail the run: a malformed payload costs the ledger update, not the analysis.
function mergeLedger(mandateId, agentKey, out) {
  if (!out) return null;
  const result = {};
  // Every agent may raise brief-vs-reality findings, not just the ones that
  // write candidates — so this runs for all of them, before the typed sink.
  if (Array.isArray(out.brief_adjustments) && out.brief_adjustments.length) {
    try { result.adjustments = reconcile.record(mandateId, agentKey, out.brief_adjustments); }
    catch (e) { result.adjustments = { error: e.message }; }
  }
  const sink = LEDGER_SINK[agentKey];
  if (sink) {
    try { Object.assign(result, sink(mandateId, out) || {}); } catch (e) { result.error = e.message; }
  }
  // The pool is a superset of the shortlist, so re-derive the flag whenever the
  // ledger changes.
  if (agentKey === 'talent_churner') {
    try { result.pool = pool.syncShortlisted(mandateId); } catch { /* additive */ }
  }
  // Then the app's own checks. These run on the structured numbers the agent
  // produced and do not depend on it having remembered to raise anything — the
  // gaps that decide whether a search can succeed are not left to goodwill.
  try {
    const m = getMandate(mandateId);
    const signals = out.market_signals && typeof out.market_signals === 'object'
      ? out.market_signals
      : (out.market && out.market.category) || {};
    if (signals && Object.keys(signals).length) saveSignals(mandateId, signals);
    const det = detect.run(mandateId, m, agentKey, mergedSignals(mandateId, signals));
    if (det.raised) result.detected = det.raised;
  } catch (e) { result.detectError = e.message; }
  return Object.keys(result).length ? result : null;
}

// Execute one agent against a mandate and persist the result to the runs table.
// If a prior completed run exists with the SAME input fingerprint, reuse it —
// no model call, no tokens, no crawl spend — unless opts.fresh forces a re-run.
async function executeAgent(mandateId, agentKey, progress, opts = {}) {
  const mod = agentModules[agentKey];
  if (!mod) throw new Error(`Unknown agent: ${agentKey}`);
  const m = getMandate(mandateId);
  if (!m) throw new Error('Mandate not found');

  // Chain gate: refuse to start until every agent above this one has output.
  const missing = opts.skipGate ? [] : missingPredecessors(mandateId, agentKey);
  if (missing.length) {
    throw new Error(
      `Waiting for ${missing.map(agentName).join(', ')} — this agent needs the finished output of every agent above it. ` +
      `Run ${missing.length > 1 ? 'those agents' : 'that agent'} first, then run this one.`);
  }

  const model = llm.modelFor(agentKey);
  const key = cacheKeyFor(m, agentKey);

  if (!opts.fresh) {
    const hit = db.prepare(
      `SELECT summary, data FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`
    ).get(key);
    if (hit) {
      progress(100, 'Retrieved from the database (no tokens used)');
      const r = db.prepare(
        `INSERT INTO runs(mandate_id,company,role_title,agent,model,status,mode,summary,data,cache_key,
          started_at,finished_at,duration_ms,activity,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?, datetime('now'), datetime('now'), 0, ?, datetime('now'))`
      ).run(mandateId, m.company, m.role_title, agentKey, model, 'done', 'cached', hit.summary, hit.data, key,
        JSON.stringify({ cached: true, servedFrom: 'database' }));
      // The ledger is rebuilt from the cached payload too — otherwise a cached
      // Churner run would leave the shortlist empty for everything below it.
      let parsed; try { parsed = JSON.parse(hit.data); } catch { parsed = null; }
      const ledgerResult = mergeLedger(mandateId, agentKey, parsed);
      db.prepare("UPDATE mandates SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, mandateId);
      return { runId: Number(r.lastInsertRowid), agent: agentKey, model, mode: 'cached', summary: hit.summary, cached: true, ledger: ledgerResult, candidates: ledger.count(mandateId) };
    }
  }

  // A forced re-run of the sourcing agent starts the ledger clean — otherwise a
  // stale pool from the previous run silently survives into the new shortlist.
  if (opts.fresh && agentKey === 'talent_churner') { ledger.clear(mandateId); pool.clear(mandateId); }

  const prior = priorRunsFor(mandateId);
  const startedAt = new Date();
  let out, mode, summary, work;
  try {
    ({ data: out, mode, summary, work } = await mod.run(m, prior, progress));
  } catch (e) {
    if (e && e.stopped) throw e;          // respect an explicit user Stop
    if (!llm.hasKey()) throw e;           // genuine no-key config error — surface it
    // Any other unexpected agent error is degraded to a VALID empty result so the
    // full run never breaks. Fabricates nothing; mergeLedger's sinks no-op/guard
    // on an empty payload. The framework degrades most failures already — this is
    // the last-resort guard for an unexpected throw in agent code.
    out = { summary: `${agentName(agentKey)} — could not complete (degraded): ${e.message}`,
      sections: [{ heading: '⚠ This agent could not complete', text: `An unexpected error degraded this agent so the run could continue: ${e.message}. Nothing was fabricated — ReRun this agent to try again; every other agent's output is unaffected.` }] };
    mode = 'degraded'; summary = out.summary; work = { degraded: true, reason: e.message };
  }
  const durationMs = Date.now() - startedAt.getTime();
  const ledgerResult = mergeLedger(mandateId, agentKey, out);

  // Persist the run NOW — before any contact enrichment — so the agent's real
  // work (crawl, shortlist, ledger) is recorded the instant it's done. Contact
  // enrichment is a slow, external, best-effort bolt-on; it must never be able to
  // make the agent look errored or vanish if it's slow, fails, times out, or the
  // process restarts mid-lookup. (This is the bug that made the Talent Churner
  // "error": the row used to be written only AFTER enrichment.)
  const r = db.prepare(
    `INSERT INTO runs(mandate_id,company,role_title,agent,model,status,mode,summary,data,cache_key,
      started_at,finished_at,duration_ms,activity,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?, datetime('now'), ?, ?, datetime('now'))`
  ).run(mandateId, m.company, m.role_title, agentKey, model, 'done', mode, summary, JSON.stringify(out), key,
    startedAt.toISOString(), durationMs, JSON.stringify(work || {}));
  const runId = Number(r.lastInsertRowid);
  db.prepare("UPDATE mandates SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, mandateId);

  // Contact enrichment (email + phone) — runs AFTER the run is saved, BOUNDED and
  // FULLY GUARDED, then updates the saved run with the contact section. Emails via
  // the six-source cascade; phones via the Apify LinkedIn phone scraper (no extra
  // key) + PDL where configured. Written only from verified sources, never a model.
  if (agentKey === 'talent_churner' && talent.enabled()) {
    try {
      let gated = false;
      try { gated = compliance.euGated(m); } catch { /* never let the gate block a run */ }
      if (gated) {
        out.sections.push({ heading: 'Contact enrichment — withheld (EU/UK region gate)',
          text: 'This mandate targets an EU/UK region and the EU sourcing gate is on, so email/phone enrichment was withheld. Complete the candidate-notice step and acknowledge it on the mandate to enable contact enrichment.' });
      } else {
        const people = ledger.list(mandateId).filter(c => c.profile_url || c.name);
        if (people.length) {
          const cap = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('contact enrichment timed out')), ms))]);
          const { contacts, report, resolved, phones, total } = await cap(talent.enrichContacts(people, {
            country: talent.countryEnumFor((m.locations || []).join(', ')),
            pdlApiKey: m.pdl_enabled ? (getSetting('pdl_api_key') || process.env.PDL_API_KEY || '') : '',
            acceptPattern: !!m.accept_pattern_emails,
            minConfidence: 70
          }, progress), 300000);
          const applied = ledger.applyContacts(mandateId, contacts);
          if (ledgerResult) { ledgerResult.contacts = applied; ledgerResult.contactReport = report; }
          out.sections.push({
            heading: `Contact enrichment — ${resolved}/${total} emails, ${phones || 0}/${total} phones`,
            bullets: [...report,
              'Emails: six sources tried in cost-and-confidence order, each seeing only the people the previous ones could not resolve. Phones: the Apify LinkedIn phone scraper (no extra key) plus PDL where configured.',
              'Contact details are only ever written from a verified source — never generated by a model. An empty field means "Not available" from any source, not that none exists.']
          });
        }
      }
      db.prepare("UPDATE runs SET data = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(out), runId);
    } catch (e) {
      out.sections.push({ heading: 'Contact enrichment', text: `Contact lookup did not complete: ${e.message}. The shortlist is unaffected — the agent is saved; re-run contacts anytime.` });
      try { db.prepare("UPDATE runs SET data = ? WHERE id = ?").run(JSON.stringify(out), runId); } catch { /* row already saved */ }
    }
  }
  return { runId, agent: agentKey, model, mode, summary,
    durationMs, work: work || null, ledger: ledgerResult, candidates: ledger.count(mandateId) };
}

// ---- CSV export of the shortlist ----------------------------------------------
const csvCell = v => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function shortlistCSV(mandateId) {
  const { SHORTLIST_COLUMNS, shortlistRows } = require('./agents/report');
  const rows = [SHORTLIST_COLUMNS, ...shortlistRows(ledger.list(mandateId))];
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}
// The full sourced pool — everyone the crawler saw, shortlisted or not.
const POOL_COLUMNS = ['Status', 'Name', 'Headline', 'Current designation', 'Current company',
  'Years of experience', 'Location', 'Education', 'Skills', 'Open to work', 'Found by', 'Source', 'Profile'];
const poolRows = profiles => profiles.map(p => [
  p.shortlisted ? 'Shortlisted' : 'Sourced', p.name, p.headline, p.current_title, p.current_company,
  p.experience_years, p.location, p.education, (p.skills || []).join(', '),
  p.open_to_work ? 'Yes' : '', p.search_pass, p.source, p.profile_url
]);
function poolCSV(mandateId) {
  const rows = [POOL_COLUMNS, ...poolRows(pool.list(mandateId))];
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

// ---- server -------------------------------------------------------------------
const sharpen = require('./agents/sharpen');
const compliance = require('./agents/compliance');
// ---- quality sharpening (stage 2, on-demand) --------------------------------
// Scoped to the two narrative/strategy agents where depth/relevance/strategic
// quality matters and there is NO destructive ledger coupling (background_research
// has no LEDGER_SINK; super_chro's JD/criteria sink is not re-run by a direct row
// insert). Sourcing/scoring agents are left to the verifier/reconciler.
const SHARPEN_AGENTS = ['background_research', 'super_chro'];
const SHARPEN_SCHEMA = 'Return ONLY valid JSON in this exact shape (no prose, no code fences): {"summary":"one tight paragraph","sections":[{"heading":"…","bullets":["…"]},{"heading":"…","text":"…"},{"heading":"…","table":{"columns":["…"],"rows":[["…"]]}}]}. Use whichever section variant fits each block; keep it specific to this mandate.';
const round1 = x => Math.round((Number(x) || 0) * 10) / 10;
const barFor = key => Number(getSetting(`sharpen_bar_${key}`)) || sharpen.DEFAULT_BAR;
const sharpenName = k => (AGENTS.find(a => a.key === k) || {}).name || k;
function briefTextFor(m) {
  const keys = ['company', 'role_title', 'job_domain', 'seniority', 'locations', 'must_have_skills', 'good_to_have_skills', 'comp_currency', 'comp_range', 'timeline', 'industry'];
  const lines = [];
  for (const k of keys) { const v = m && m[k]; if (v == null) continue; const s = Array.isArray(v) ? v.join(', ') : String(v); if (s.trim()) lines.push(`${k}: ${s}`); }
  return lines.join('\n') || JSON.stringify(m || {}).slice(0, 2000);
}
async function sharpenAll(mandateId, progress) {
  const m = getMandate(mandateId);
  if (!m) throw new Error('Mandate not found');
  const briefText = briefTextFor(m);
  const byAgent = Object.fromEntries(orderedRuns(mandateId).map(r => [r.agent, r]));
  const scoped = SHARPEN_AGENTS.filter(k => byAgent[k] && byAgent[k].data);
  if (!scoped.length) { progress(100, 'No sharpenable outputs yet — run the chain first.'); return { agents: [], message: 'Run the research and strategy agents first, then sharpen.' }; }
  const results = [];
  for (let i = 0; i < scoped.length; i++) {
    const key = scoped[i]; const r = byAgent[key]; const name = sharpenName(key); const bar = barFor(key);
    progress(Math.round((i / scoped.length) * 96), `Sharpening ${name} to ${bar}/10 (${i + 1}/${scoped.length})…`);
    let res;
    try { res = await sharpen.sharpenToBar(llm, { judge: 'fact_reconciler', agent: key }, briefText, name, r.data, bar, SHARPEN_SCHEMA); }
    catch (e) { results.push({ agent: key, name, error: e.message }); continue; }
    if (res.judged && res.improved && res.output) {
      db.prepare(
        `INSERT INTO runs(mandate_id,company,role_title,agent,model,status,mode,summary,data,cache_key,
                          started_at,finished_at,duration_ms,activity,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?, datetime('now'), datetime('now'), 0, ?, datetime('now'))`
      ).run(mandateId, m.company, m.role_title, key, r.model || llm.modelFor(key), 'done', 'sharpened', r.summary, JSON.stringify(res.output), 'sharpened', '');
    }
    results.push({ agent: key, name, bar, before: res.before ? round1(res.before.composite) : null, after: res.after ? round1(res.after.composite) : null, iterations: res.iterations, met: res.met, improved: !!res.improved });
  }
  return { agents: results };
}
async function calibrateBar(mandateId, progress) {
  const m = getMandate(mandateId);
  if (!m) throw new Error('Mandate not found');
  const briefText = briefTextFor(m);
  const bars = [];
  for (let i = 0; i < SHARPEN_AGENTS.length; i++) {
    const key = SHARPEN_AGENTS[i]; const mod = agentModules[key]; if (!mod) continue;
    const name = sharpenName(key);
    progress(Math.round((i / SHARPEN_AGENTS.length) * 96), `Calibrating ${name} on Claude (${i + 1}/${SHARPEN_AGENTS.length})…`);
    const orig = getSetting(`model_${key}`) || '';
    try {
      setSetting(`model_${key}`, 'claude-opus-5');
      const { data } = await mod.run(m, priorRunsFor(mandateId), () => {});
      setSetting(`model_${key}`, orig);
      const j = await sharpen.judge(llm, 'fact_reconciler', briefText, name, data);
      if (j) { setSetting(`sharpen_bar_${key}`, String(round1(j.composite))); bars.push({ agent: key, name, bar: round1(j.composite) }); }
      else bars.push({ agent: key, name, error: 'judge returned no score' });
    } catch (e) { setSetting(`model_${key}`, orig); bars.push({ agent: key, name, error: e.message }); }
  }
  progress(100, 'Calibration complete.');
  return { bars };
}

// On-demand verification. hireai's Fact Reconciler is an independent pass that
// traces every asserted candidate fact to a source and FLAGS the unbacked ones
// (it never rewrites a person's facts — a fabricated fact is flagged, not
// "corrected"). This runs it fresh over the current shortlist; the flags then
// surface directly under the Ranked Shortlist in the report, so what the user
// takes is the shortlist with its unverified facts clearly marked.
async function verifyAndApply(mandateId, progress) {
  if (!getMandate(mandateId)) throw new Error('Mandate not found');
  progress(6, 'Running the Fact Reconciler over the shortlist…');
  await executeAgent(mandateId, 'fact_reconciler',
    (pc, m) => progress(Math.min(8 + Math.round((pc || 0) * 0.85), 98), m || 'Reconciling candidate facts…'),
    { fresh: true, skipGate: true });
  progress(100, 'Reconciled — unverified candidate facts are now flagged on the shortlist.');
  return { verified: true, flaggedVia: 'fact_reconciler' };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    // Stop a running job (per-agent Stop button in the runner).
    const stopM = p.match(/^\/api\/jobs\/([\w]+)\/stop$/);
    if (stopM && req.method === 'POST') {
      const job = jobs[stopM[1]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      if (!job.done) { job.stopped = true; job.message = 'Stopping…'; job.cancel.abort('Stopped by user'); }
      return json(res, 200, { ok: true, stopped: true, alreadyDone: job.done });
    }

    // Release a paused run once the user has decided.
    const contM = p.match(/^\/api\/jobs\/([\w]+)\/continue$/);
    if (contM && req.method === 'POST') {
      const job = jobs[contM[1]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      if (!job._gate) return json(res, 200, { ok: true, note: 'That run is not waiting on anything.' });
      const b = await readBody(req).catch(() => ({}));
      job._gate(b.action === 'abort' ? 'abort' : 'continue');
      return json(res, 200, { ok: true, action: b.action === 'abort' ? 'abort' : 'continue' });
    }

    if (p.startsWith('/api/jobs/')) {
      const job = jobs[p.split('/')[3]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      // Never serialise the gate resolver or the cancel token.
      const { cancel: _c, _gate, ...safe } = job;
      // Network status lives on the cancel token, which is ambient for the whole
      // run — so an outage deep inside an HTTP helper surfaces here without
      // being threaded back through every call.
      safe.network = (job.cancel && job.cancel.network) || null;
      return json(res, 200, safe);
    }

    // Upload a Project Brain file (raw body; relative path in ?name=).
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
    let up = p.match(/^\/api\/mandates\/(\d+)\/context$/);
    if (up && req.method === 'POST') {
      const mid = Number(up[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const name = url.searchParams.get('name') || 'file';
      const buf = await readRaw(req);
      if (!buf.length) return json(res, 400, { error: 'Empty file' });
      return json(res, 200, context.saveFile(mid, name, buf));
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

    // The full sourced pool as CSV.
    let pl = p.match(/^\/api\/mandates\/(\d+)\/pool\.csv$/);
    if (pl && req.method === 'GET') {
      const mid = Number(pl[1]);
      const m = getMandate(mid);
      if (!m) return json(res, 404, { error: 'Mandate not found' });
      const name = `${m.company}_${m.role_title}_all_talent`.replace(/[^a-z0-9]+/gi, '_');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` });
      return res.end(poolCSV(mid));
    }

    // The shortlist as CSV — straight into an ATS or a spreadsheet.
    let sl = p.match(/^\/api\/mandates\/(\d+)\/candidates\.csv$/);
    if (sl && req.method === 'GET') {
      const mid = Number(sl[1]);
      const m = getMandate(mid);
      if (!m) return json(res, 404, { error: 'Mandate not found' });
      const name = `${m.company}_${m.role_title}_shortlist`.replace(/[^a-z0-9]+/gi, '_');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` });
      return res.end(shortlistCSV(mid));
    }

    // Download a generated deliverable.
    const dl = p.match(/^\/api\/outputs\/(\d+)\/download$/);
    if (dl && req.method === 'GET') {
      const row = db.prepare('SELECT * FROM outputs WHERE id = ?').get(Number(dl[1]));
      if (!row) return json(res, 404, { error: 'File not found' });
      const file = path.join(OUT_DIR, String(row.mandate_id), row.filename);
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
    let mm = p.match(/^\/api\/mandates\/(\d+)\/run\/([a-z_]+)$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]), agentKey = mm[2];
      if (!agentModules[agentKey]) return json(res, 404, { error: `Unknown agent: ${agentKey}` });
      // Fail immediately on a bad mandate id rather than handing back a job that
      // is certain to fail — consistent with run-all, and it saves a poll cycle.
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const fresh = url.searchParams.get('fresh') === '1';
      const already = activeJob(`run_${agentKey}`, mid) || activeJob('run_all', mid);
      if (already) return json(res, 200, { job: already });
      const jobId = startJob(`run_${agentKey}`, (progress) => executeAgent(mid, agentKey, progress, { fresh }), mid);
      return json(res, 200, { job: jobId });
    }

    // Run the whole chain (agents 2–7) in order.
    mm = p.match(/^\/api\/mandates\/(\d+)\/run-all$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const fresh = url.searchParams.get('fresh') === '1';
      const already = activeJob('run_all', mid);
      if (already) return json(res, 200, { job: already });
      let jobId;
      jobId = startJob('run_all', async (progress) => {
        const results = [];
        // Strictly sequential, top to bottom. Each agent starts only after the
        // previous one has finished and been written to the database, so its
        // context contains every prior agent's completed output — and, for the
        // people agents, the ledger every prior agent has written into.
        for (let i = 0; i < RUN_ORDER.length; i++) {
          const agentKey = RUN_ORDER[i];
          const name = agentName(agentKey);
          progress(Math.min(99, Math.round((i / RUN_ORDER.length) * 100)),
            `Agent ${i + 2}/${RUN_ORDER.length + 1}: ${name}…`);
          const r = await executeAgent(mid, agentKey, () => {}, { fresh })
            .catch(err => ({ agent: agentKey, error: err.message }));
          results.push(r);

          // Between agents, stop and ask if anything material just surfaced.
          //
          // After the FIRST agent the bar is deliberately different: every
          // deviation it found is put to the user, whatever its severity, and a
          // decision is required. That agent is the one that meets the market,
          // and its findings are the cheapest corrections in the whole chain —
          // a brief fixed here saves five agents from reasoning off it. Later
          // in the chain only blocking and high findings interrupt, because by
          // then the cost of stopping outweighs a medium note.
          if (!r.error && i < RUN_ORDER.length - 1) {
            const firstAgent = i === 0;
            const pending = reconcile.list(mid, 'pending');
            const urgent = firstAgent
              ? pending
              : pending.filter(a => a.severity === 'blocking' || a.severity === 'high');
            if (urgent.length) {
              const job = jobs[jobId];
              progress(Math.round((i + 1) / RUN_ORDER.length * 100),
                `Paused after ${name} — ${urgent.length} finding(s) need your decision`);
              const action = await openGate(job, urgent, { mandatory: firstAgent, agent: agentKey, agentName: name });
              if (action === 'abort') {
                return { ran: results.length, agents: results, halted: true, haltedAt: agentKey,
                  haltedAtName: name, error: 'Stopped at your request while reviewing the brief findings',
                  waiting: RUN_ORDER.slice(i + 1) };
              }
              // The mandate may have changed while we waited, which is the whole
              // point — the agents below now run against the corrected brief.
            }
          }

          if (r && r.error) {
            const waiting = RUN_ORDER.slice(i + 1);
            progress(100, `Chain halted at ${name} — ${waiting.length} agent(s) waiting for its output`);
            return { ran: results.length, agents: results, halted: true, haltedAt: agentKey, haltedAtName: name, error: r.error, waiting };
          }
        }
        return { ran: results.length, agents: results, halted: false, waiting: [], candidates: ledger.count(mid) };
      }, mid);
      return json(res, 200, { job: jobId });
    }

    // Export the deliverable in the chosen format (async job).
    mm = p.match(/^\/api\/mandates\/(\d+)\/export$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const body = await readBody(req).catch(() => ({}));
      const jobId = startJob('export', async (progress) => {
        progress(20, 'Assembling the report…');
        const out = exportMandate(mid, (body.format || '').toLowerCase());
        progress(100, 'Done');
        return out;
      });
      return json(res, 200, { job: jobId });
    }
    // Verify & flag: run the Fact Reconciler so unverified candidate facts are
    // flagged on the shortlist the user takes (async job).
    mm = p.match(/^\/api\/mandates\/(\d+)\/verify-apply$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const jobId = startJob('verify_apply', (progress) => verifyAndApply(mid, progress));
      return json(res, 200, { job: jobId });
    }
    mm = p.match(/^\/api\/mandates\/(\d+)\/sharpen$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      return json(res, 200, { job: startJob('sharpen', (progress) => sharpenAll(mid, progress)) });
    }
    mm = p.match(/^\/api\/mandates\/(\d+)\/calibrate$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      return json(res, 200, { job: startJob('calibrate', (progress) => calibrateBar(mid, progress)) });
    }

    // ---- data governance / compliance --------------------------------------
    // Erase a candidate ("forget me") — purges ledger + pool + run prose + exports.
    mm = p.match(/^\/api\/mandates\/(\d+)\/erase$/);
    if (mm && req.method === 'POST') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      const b = await readBody(req).catch(() => ({}));
      let ident = b.ident;
      if (!ident && b.id) { const row = db.prepare('SELECT ident FROM candidates WHERE id = ? AND mandate_id = ?').get(Number(b.id), mid); ident = row && row.ident; }
      if (!ident) return json(res, 400, { error: 'ident or id required' });
      const r = compliance.eraseCandidate(mid, String(ident), { reason: b.reason });
      return json(res, r.ok ? 200 : 404, r);
    }
    // Erasure audit log for a mandate.
    mm = p.match(/^\/api\/mandates\/(\d+)\/erasures$/);
    if (mm && req.method === 'GET') {
      const mid = Number(mm[1]);
      if (!getMandate(mid)) return json(res, 404, { error: 'Mandate not found' });
      return json(res, 200, { erasures: compliance.erasures(mid) });
    }
    // Article 14 candidate notice text (?ident=…).
    mm = p.match(/^\/api\/mandates\/(\d+)\/notice$/);
    if (mm && req.method === 'GET') {
      const mid = Number(mm[1]); const m = getMandate(mid);
      if (!m) return json(res, 404, { error: 'Mandate not found' });
      const ident = url.searchParams.get('ident') || '';
      const cid = url.searchParams.get('id');
      const cand = cid
        ? db.prepare('SELECT * FROM candidates WHERE id = ? AND mandate_id = ?').get(Number(cid), mid)
        : db.prepare('SELECT * FROM candidates WHERE mandate_id = ? AND ident = ?').get(mid, ident);
      if (!cand) return json(res, 404, { error: 'Candidate not found' });
      return json(res, 200, { notice: compliance.noticeFor(m, cand), region: compliance.regionOf((m.locations || []).join(' ')) });
    }
    // Run retention purge now.
    if (p === '/api/compliance/retention' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const days = b.days != null ? b.days : (getSetting('retention_days') || 0);
      return json(res, 200, compliance.retentionPurge(days));
    }
    // Compliance settings (retention window, EU sourcing gate).
    if (p === '/api/compliance/settings' && req.method === 'GET') {
      return json(res, 200, {
        retention_days: Number(getSetting('retention_days')) || 0,
        eu_sourcing_gate: String(getSetting('eu_sourcing_gate') || '') === '1'
      });
    }
    if (p === '/api/compliance/settings' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      if (b.retention_days !== undefined) setSetting('retention_days', String(Math.max(0, Math.floor(Number(b.retention_days) || 0))));
      if (b.eu_sourcing_gate !== undefined) setSetting('eu_sourcing_gate', b.eu_sourcing_gate ? '1' : '0');
      return json(res, 200, {
        ok: true,
        retention_days: Number(getSetting('retention_days')) || 0,
        eu_sourcing_gate: String(getSetting('eu_sourcing_gate') || '') === '1'
      });
    }

    // Retrieve the latest output for one agent (full data).
    mm = p.match(/^\/api\/mandates\/(\d+)\/runs\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const row = db.prepare(
        'SELECT * FROM runs WHERE mandate_id = ? AND agent = ? ORDER BY id DESC LIMIT 1').get(Number(mm[1]), mm[2]);
      if (!row) return json(res, 404, { error: 'No run yet' });
      let d; try { d = JSON.parse(row.data); } catch { d = {}; }
      let a; try { a = JSON.parse(row.activity || '{}'); } catch { a = {}; }
      return json(res, 200, { agent: row.agent, model: row.model, mode: row.mode, summary: row.summary,
        created_at: row.created_at, duration_ms: row.duration_ms, activity: a, data: d });
    }

    const m = p.match(/^\/api\/mandates\/(\d+)(\/[a-z_]+)?$/);
    if (m) {
      const key = `${req.method} /api/mandates/:id${m[2] || ''}`;
      if (routes[key]) return json(res, 200, await routes[key](req, Number(m[1]), url.searchParams));
    }

    const key = `${req.method} ${p}`;
    if (routes[key]) return json(res, 200, await routes[key](req, null, url.searchParams));

    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

    // static SPA — read resiliently. If iCloud evicted the asset to a 0-block
    // placeholder mid-run, the read throws EAGAIN (-11) and the page breaks (CSS/JS
    // fail to load). So on a read failure we materialize the file (brctl download)
    // and retry, self-healing instead of serving a broken page.
    let file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    let buf = null;
    try { buf = fs.readFileSync(file); }
    catch {
      try { require('child_process').execFileSync('/usr/bin/brctl', ['download', file], { timeout: 8000 }); } catch { /* best effort */ }
      try { buf = fs.readFileSync(file); } catch { buf = null; }
    }
    res.writeHead(buf ? 200 : 503, { 'Content-Type': MIME[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-cache' });
    return res.end(buf || 'Asset temporarily unavailable — reload in a moment.');
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

// Only bind the port when run directly (`node server.js`); requiring this module
// exposes the helpers below without starting a listener.
if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} already in use — another HireAI instance is running. Exiting.`);
      process.exit(0);   // clean exit so a supervisor doesn't tight-loop
    }
    console.error('Server error:', e.message);
    process.exit(1);
  });
  // Keep the process alive through transient errors instead of crashing.
  process.on('uncaughtException', (e) => console.error('Uncaught:', e && e.stack || e));
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e && e.stack || e));
  // Retention sweep — purge raw sourced-but-unused profiles older than the
  // configured window. Runs on boot and once a day while the service is up.
  // Additive and safe: disabled unless retention_days is set > 0.
  const sweep = () => { try { const d = getSetting('retention_days'); if (Number(d) > 0) { const r = compliance.retentionPurge(d); if (r.purged) console.log(`[retention] purged ${r.purged} sourced profiles older than ${r.days}d`); } } catch (e) { console.error('retention sweep:', e.message); } };
  setTimeout(sweep, 15000);
  setInterval(sweep, 24 * 60 * 60 * 1000);
  server.listen(PORT, () => console.log(
    `[${new Date().toISOString()}] HireAI running at http://localhost:${PORT}  |  OpenRouter: ${llm.hasOpenRouter() ? 'connected' : 'no key'}  |  Anthropic: ${llm.hasAnthropic() ? 'connected' : 'no key'}  |  Apify: ${data.hasApify() ? 'connected' : 'no token'}`));
}

module.exports = { cacheKeyFor, canonicalInputs, executeAgent, mandateFields, parsePortals, parseWeights, shortlistCSV, poolCSV, POOL_COLUMNS, poolRows, getJD, getBenchmarks };
