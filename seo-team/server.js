// SEO - Team — backend server. Zero external dependencies (Node 22.5+).
// Serves the SPA from /public and exposes the REST API for the 14-agent network:
// the unified brief form + database, the agent runners with their per-agent model
// selection, the live SEO data connectors, and document export.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const llm = require('./agents/llm');
const { AGENTS } = require('./agents/pipeline');
const { TIER_LABEL } = require('./agents/models');  // every agent: 'Deep research'
const models = require('./agents/models');
const { SKILLS } = require('./agents/skills');
const { buildReport, collectEdits, applySection } = require('./agents/report');
const sharpen = require('./agents/sharpen');
const data = require('./agents/data');
const context = require('./agents/context');
const discover = require('./agents/discover');
const crawlers = require('./agents/crawlers');
const deps = require('./agents/deps');
const vector = require('./agents/vector');
const cancel = require('./agents/cancel');
const memory = require('./agents/memory');

const OUT_DIR = path.join(__dirname, 'data', 'outputs');
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* exists */ }

// Wired pipeline agents (2–14). Agent 1 (form) is the brief itself.
const agentModules = {
  brand:            require('./agents/brand'),
  algorithm:        require('./agents/algorithm'),
  audit_deck:       require('./agents/auditDeck'),
  keyword_planner:  require('./agents/keywordPlanner'),
  meta_optimiser:   require('./agents/metaOptimiser'),
  technical_audit:  require('./agents/technicalAudit'),
  wordpress_audit:  require('./agents/wordpressAudit'),
  schema_audit:     require('./agents/schemaAudit'),
  onpage_audit:     require('./agents/onpageAudit'),
  offpage_audit:    require('./agents/offpageAudit'),
  execution:        require('./agents/execution'),
  blog_writer:      require('./agents/blogWriter'),
  blog_optimiser:   require('./agents/blogOptimiser'),
  verify:           require('./agents/verify')
};
// Pipeline execution order: strictly top to bottom, exactly as the agents are
// numbered and displayed (2 → 14). Agents run ONE AT A TIME, never in parallel,
// so every agent can read the finished output of every agent before it and build
// its comprehensive context from the whole chain. This ordering IS the process
// flow: brand → algorithm → audit deck → keywords → meta → technical →
// WordPress → schema → on-page → off-page → execution → blog → blog optimiser.
const RUN_ORDER = AGENTS.filter(a => agentModules[a.key]).map(a => a.key);

const PORT = process.env.PORT || 4820;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async job registry ------------------------------------------------------
const jobs = {};
let jobSeq = 0;
/* A job keeps a WORK LOG, not just its latest line.

   The UI used to show one message that each new step overwrote, so a run that
   had been going twenty minutes told you only what it happened to be doing at
   that instant — you could not tell what it had already established, whether the
   crawl found anything, or how far through the chain it was. The log keeps every
   distinct step with the time it started and how long it took, so the card reads
   as an account of the work rather than a spinner.

   Repeats of the same message only refresh the existing entry's clock: the
   progress callback fires on a timer during long steps, and duplicating those
   would bury the real steps. */
const LOG_CAP = 200;

function startJob(kind, fn, meta = {}) {
  const id = `job_${++jobSeq}_${kind}`;
  jobs[id] = { id, kind, progress: 0, message: 'Starting…', done: false, error: null, result: null,
    startedAt: Date.now(), steps: [], ...meta };

  const progress = (p, m) => {
    const job = jobs[id];
    job.progress = p;
    if (!m) return;
    job.message = m;

    const now = Date.now();
    const last = job.steps[job.steps.length - 1];
    if (last && last.message === m) { last.updatedAt = now; return; }
    if (last) last.ms = now - last.at;                 // close the previous step
    job.steps.push({ at: now, updatedAt: now, progress: p, message: m, agent: job.agent || null });
    if (job.steps.length > LOG_CAP) job.steps.splice(0, job.steps.length - LOG_CAP);
  };

  // Let an agent post a concrete finding into the log — a number, not a verb.
  progress.note = (m) => progress(jobs[id].progress, m);
  const close = () => {
    const s = jobs[id].steps;
    if (s.length) s[s.length - 1].ms = Date.now() - s[s.length - 1].at;
    jobs[id].elapsedMs = Date.now() - jobs[id].startedAt;
  };

  // Stop support. The controller is held on the job so the stop route can fire
  // it; the work runs inside a cancellation context so every module underneath
  // can see the signal without it being threaded through their signatures.
  const ac = new AbortController();
  jobs[id].abort = ac;

  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result/log stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  cancel.runWith({ signal: ac.signal, jobId: id }, () => fn(progress))
    .then(result => { jobs[id].progress = 100; jobs[id].done = true; jobs[id].result = result; close(); expire(); })
    .catch(err => {
      jobs[id].done = true;
      jobs[id].cancelled = !!(err && err.cancelled);
      jobs[id].error = err.message;
      close();
      expire();
    });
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
    skills: parse(row.skills, []),
    scope: parse(row.scope, {}),
    seo_accounts: parse(row.seo_accounts, {}),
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

// The SEO Scope tick-box matrix. Unticked options are simply absent.
const SEARCH_ENGINES = ['Google', 'Bing', 'Yahoo', 'Yandex', 'Baidu', 'DuckDuckGo'];
const SEARCH_SURFACES = ['Organic web', 'AI Overviews / AI Mode', 'Google Business Profile', 'Google Merchant listings', 'Images', 'Video', 'News', 'Discover'];
const PAGE_TYPES = ['Home', 'Category', 'Landing / Hub', 'Product', 'Informative / Resource', 'Blog', 'Location', 'Other'];
const CMS_OPTIONS = ['WordPress', 'Shopify', 'Webflow', 'Wix', 'Magento', 'Drupal', 'Next.js / React', 'Custom'];

function parseScope(v) {
  const b = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  const pick = (list, sel) => {
    const set = new Set(asArray(sel).map(s => s.toLowerCase()));
    return list.filter(x => set.has(x.toLowerCase()));
  };
  return {
    engines: pick(SEARCH_ENGINES, b.engines),
    surfaces: pick(SEARCH_SURFACES, b.surfaces),
    page_types: pick(PAGE_TYPES, b.page_types),
    cms: String(b.cms || '').trim(),
    cms_url: String(b.cms_url || '').trim(),
    local_focus: String(b.local_focus || '').trim(),
    priority_urls: String(b.priority_urls || '').trim(),
    sitemap: String(b.sitemap || '').trim()
  };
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
    competitors: JSON.stringify(asArray(b.competitors).slice(0, 6)),
    geography: String(b.geography || '').trim(),
    audience: String(b.audience || '').trim(),
    scope: JSON.stringify(parseScope(b.scope)),
    objective: String(b.objective || '').trim(),
    period: String(b.period || '').trim(),
    primary_keywords: String(b.primary_keywords || '').trim(),
    target_keywords: String(b.target_keywords || '').trim(),
    narrative: String(b.narrative || '').trim(),
    blog_keywords: String(b.blog_keywords || '').trim(),
    word_count: String(b.word_count || '1200').trim(),
    content_outputs: String(b.content_outputs || '1').trim(),
    blog_url: String(b.blog_url || '').trim(),
    output_format: fmt,
    skills: JSON.stringify(asArray(b.skills)),
    seo_accounts: JSON.stringify(parseKV(b.seo_accounts)),
    competitor_handles: JSON.stringify(b.competitor_handles && typeof b.competitor_handles === 'object' ? b.competitor_handles : {})
  };
}

/* Serve the front end from memory.

   This app lives under ~/Desktop, which is synced by iCloud Drive. iCloud evicts
   files it thinks are idle, leaving a zero-block placeholder that is only
   materialised when something reads it — and a read of an evicted file can block
   for minutes. When that happened to public/app.js the server answered every API
   call in milliseconds but never sent a single byte of the page, because Node
   holds the response headers until the first body byte. The UI simply hung, and
   every agent looked like it had errored.

   Reading the three files once at startup takes the hit exactly once, at a
   moment when nothing is waiting on it, and a later eviction cannot reach a
   request. A file that changes on disk is picked up by its mtime, so editing the
   front end still works without a restart. */
const STATIC_CACHE = new Map();

/* Read a static file, and REFUSE TO CACHE A SHORT READ.

   An evicted iCloud file does not always fail loudly. On 2026-08-18 the start-up
   warm-up read index.html and styles.css while both were dataless and got 68
   bytes back for each — no error, just a stub. Those 68 bytes were then cached
   and served as the app's home page. A truncated read that succeeds is far more
   dangerous than one that throws, because nothing looks wrong.

   So the read is verified against the size stat reports, and retried briefly to
   give the file provider time to materialise the file. Only a full-length read
   is ever cached; a short one is served but not kept, so the next request tries
   again rather than serving the stub forever. */
function readVerified(file, tries = 4) {
  let stat = null;
  try { stat = fs.statSync(file); } catch { /* size unknown — accept whatever reads */ }
  let body = fs.readFileSync(file);
  for (let i = 1; i < tries && stat && body.length < stat.size; i++) {
    // Synchronous back-off: this runs at start-up, and on the rare request that
    // finds an evicted file, where correctness matters more than latency.
    const until = Date.now() + 250 * i;
    while (Date.now() < until) { /* let the file provider catch up */ }
    try { body = fs.readFileSync(file); } catch { break; }
  }
  const complete = !stat || body.length >= stat.size;
  if (!complete) {
    console.error(`[static] SHORT READ of ${path.basename(file)}: ${body.length} of ${stat.size} bytes — serving it but not caching, will retry next request`);
  }
  return { body, complete, mtime: stat ? stat.mtimeMs : 0 };
}

function staticFile(file) {
  let stat = null;
  try { stat = fs.statSync(file); } catch { /* fall through to whatever is cached */ }
  const hit = STATIC_CACHE.get(file);
  if (hit && (!stat || hit.mtime === stat.mtimeMs)) return hit.body;
  const { body, complete, mtime } = readVerified(file);
  if (complete) STATIC_CACHE.set(file, { body, mtime });
  return body;
}
function warmStatic() {
  let bytes = 0;
  for (const name of fs.readdirSync(PUBLIC)) {
    const f = path.join(PUBLIC, name);
    try { if (fs.statSync(f).isFile()) bytes += staticFile(f).length; } catch { /* skip */ }
  }
  return bytes;
}

// "Nothing was supplied for this field" — covering the empty string and the two
// ways briefFields encodes an empty structured value.
function isBlankField(v) {
  const s = String(v ?? '').trim();
  return s === '' || s === '[]' || s === '{}' || s === 'null';
}

// ---- API routes ---------------------------------------------------------------
const routes = {
  'GET /api/health': async () => ({
    ok: true,
    openrouter: llm.hasOpenRouter() ? 'connected' : 'no key',
    anthropic: llm.hasAnthropic() ? 'connected' : 'no key',
    brain_chars: llm.getBrain().length,
    data: {
      apify: data.hasApify(), dataforseo: data.hasDFS(), ahrefs: data.hasAhrefs(),
      semrush: data.hasSemrush(), windsor: data.hasWindsor(), wordpress: data.hasWP()
    },
    vector: { pinecone: vector.configured(), index: vector.configured() ? vector.indexName() : '' }
  }),

  'GET /api/settings': async () => ({
    openrouter_configured: llm.hasOpenRouter(),
    anthropic_configured: llm.hasAnthropic(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: llm.getBrain().length,
    apify_configured: data.hasApify(),
    dfs_login: getSetting('dfs_login') || '',
    dfs_key_set: !!(getSetting('dfs_api_key') || getSetting('dfs_password')),
    dfs_configured: data.hasDFS(),
    ahrefs_configured: data.hasAhrefs(),
    ahrefs_login: data.ahrefsLogin(),
    ahrefs_key_set: data.hasAhrefs(),
    ahrefs_password_set: !!data.ahrefsPassword(),
    semrush_configured: data.hasSemrush(),
    windsor_configured: data.hasWindsor(),
    wp_url: getSetting('wp_url') || '',
    wp_user: getSetting('wp_user') || '',
    wp_configured: data.hasWP(),
    pinecone_configured: vector.configured(),
    pinecone_index: vector.indexName(),
    pinecone_cloud: vector.cloud(),
    pinecone_region: vector.region(),
    pinecone_embed_model: vector.EMBED_MODEL(),
    vector_last_optimised: getSetting('vector_last_optimised') || '',
    cognition_mode: getSetting('cognition_mode') || 'standard',
    crawlers_enabled: crawlers.enabled(),
    apify_actors: {
      website_crawler: data.ACTOR_WEBSITE(),
      rag_browser: data.ACTOR_RAG(),
      serp: data.ACTOR_SERP()
    },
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
    // The API key is stored under its own setting; `dfs_password` is still
    // accepted so an existing install keeps working without re-entry.
    if (b.dfs_api_key) { setSetting('dfs_api_key', b.dfs_api_key); setSetting('dfs_password', ''); }
    else if (b.dfs_password) setSetting('dfs_api_key', b.dfs_password);
    // Ahrefs: the API key is what authenticates; login/password are stored
    // against the workspace for reference (see agents/data.js).
    if (b.ahrefs_api_key) setSetting('ahrefs_api_key', b.ahrefs_api_key);
    else if (b.ahrefs_token) setSetting('ahrefs_api_key', b.ahrefs_token);
    if (b.ahrefs_login !== undefined) setSetting('ahrefs_login', b.ahrefs_login);
    if (b.ahrefs_password) setSetting('ahrefs_password', b.ahrefs_password);
    if (b.semrush_key) setSetting('semrush_key', b.semrush_key);
    if (b.windsor_api_key) setSetting('windsor_api_key', b.windsor_api_key);
    if (b.wp_url !== undefined) setSetting('wp_url', b.wp_url);
    if (b.wp_user !== undefined) setSetting('wp_user', b.wp_user);
    if (b.wp_app_password) setSetting('wp_app_password', b.wp_app_password);
    if (b.pinecone_key) setSetting('pinecone_key', b.pinecone_key);
    if (b.pinecone_index !== undefined) setSetting('pinecone_index', b.pinecone_index);
    if (b.pinecone_cloud !== undefined) setSetting('pinecone_cloud', b.pinecone_cloud);
    if (b.pinecone_region !== undefined) setSetting('pinecone_region', b.pinecone_region);
    if (b.cognition_mode && ['off', 'standard', 'deep'].includes(b.cognition_mode))
      setSetting('cognition_mode', b.cognition_mode);
    if (b.apify_actors && typeof b.apify_actors === 'object') {
      const map = { website_crawler: 'apify_actor_website_crawler', rag_browser: 'apify_actor_rag_browser', serp: 'apify_actor_serp' };
      for (const [k, v] of Object.entries(b.apify_actors)) if (map[k] && v) setSetting(map[k], v);
    }
    if (b.agent_models && typeof b.agent_models === 'object')
      for (const [k, v] of Object.entries(b.agent_models)) setSetting(`model_${k}`, v);
    return {
      ok: true, openrouter_configured: llm.hasOpenRouter(), anthropic_configured: llm.hasAnthropic(),
      brain_chars: llm.getBrain().length, apify_configured: data.hasApify(),
      dfs_configured: data.hasDFS(), ahrefs_configured: data.hasAhrefs(),
      semrush_configured: data.hasSemrush(), windsor_configured: data.hasWindsor(),
      wp_configured: data.hasWP(), pinecone_configured: vector.configured()
    };
  },

  // The 14-agent pipeline registry (models + roles + dependencies + runnability).
  'GET /api/pipeline': async () => AGENTS.map(a => ({
    ...a,
    tier_label: TIER_LABEL,
    model: llm.modelFor(a.key),
    provider: llm.providerOf(llm.modelFor(a.key)),
    options: llm.optionsFor(a.key),
    runnable: a.key === 'form' ? true : llm.agentRunnable(a.key),
    blocked: a.key === 'form' ? '' : llm.blockedReason(a.key),
    // The derived dependency graph — what this agent needs, and what re-running
    // it makes stale.
    requires: a.key === 'form' ? [] : deps.directDeps(a.key),
    requiresAll: a.key === 'form' ? [] : deps.closure(a.key),
    invalidates: a.key === 'form' ? [] : deps.dependents(a.key)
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

  // Auto-discover the official website (and profiles) for the brand and every
  // competitor, so the audits target verified domains rather than guesses.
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

  // Probe every connector with a real API call. "A key is set" and "the key
  // works" are different things, and only this tells them apart.
  'GET /api/connectors/test': async () => {
    const results = await data.testConnectors();
    const health = data.sourceHealth();
    const working = Object.entries(results).filter(([, v]) => v.ok).map(([k]) => k);
    const failing = Object.entries(results).filter(([, v]) => v.configured && !v.ok).map(([k]) => k);
    return {
      results, working, failing,
      // Substitution depends on a WORKING third-party tool, not merely a configured one.
      substituting: health.substituting,
      substitutionUsable: health.missing.length > 0 &&
        working.some(k => ['ahrefs', 'dataforseo', 'semrush'].includes(k))
    };
  },

  // Skills catalog for the Agent 1 form.
  'GET /api/skills': async () => SKILLS,

  // SEO Scope option lists (drives the tick-boxes).
  'GET /api/scope-options': async () => ({
    engines: SEARCH_ENGINES, surfaces: SEARCH_SURFACES, page_types: PAGE_TYPES, cms: CMS_OPTIONS
  }),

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

  /* Save a brief — ONE brief per brand.

     This used to insert unconditionally, so every save of the same brand made
     another copy. That is not just clutter: an agent's cache is keyed on the
     brief, so a brand sitting on its sixth copy started cold and paid to redo
     work its earlier copies had already done. A save for a brand that already
     has a brief now updates that brief in place.

     Blank fields MERGE rather than overwrite. A save arriving from a partly
     filled form must not wipe the geography or the keyword list an earlier save
     established — an accidental data loss is far worse than a stale field. To
     clear a field deliberately, edit the loaded brief and use PUT, which
     overwrites exactly what it is given. */
  'POST /api/projects': async (req) => {
    const b = await readBody(req);
    const f = briefFields(b);
    if (!f.brand) throw new Error('Brand is required');

    const existing = db.prepare(
      'SELECT * FROM projects WHERE lower(trim(brand)) = lower(trim(?)) ORDER BY id DESC LIMIT 1'
    ).get(f.brand);

    if (existing) {
      const merged = {};
      for (const [c, v] of Object.entries(f)) {
        merged[c] = isBlankField(v) && !isBlankField(existing[c]) ? existing[c] : v;
      }
      // A SAVE THAT CHANGES NOTHING MUST CHANGE NOTHING. updated_at is part of
      // every agent's cache fingerprint and of the connector-snapshot key, so
      // bumping it on a no-op save silently invalidates the whole brand — the
      // next run re-gathers ten minutes of connector data and re-runs the entire
      // dependency chain for work that was already done and still valid.
      const changed = Object.keys(merged).filter(c => String(merged[c]) !== String(existing[c] ?? ''));
      if (!changed.length) return { ...getProject(existing.id), reused: true, unchanged: true };

      db.prepare(
        `UPDATE projects SET ${changed.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
      ).run(...changed.map(c => merged[c]), existing.id);
      return { ...getProject(existing.id), reused: true, changedFields: changed };
    }

    const cols = Object.keys(f);
    const r = db.prepare(
      `INSERT INTO projects(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`
    ).run(...cols.map(c => f[c]));
    return getProject(Number(r.lastInsertRowid));
  },
  // Recent briefs — the newest brief per brand. Briefs created before the
  // one-per-brand rule are still readable by id; they are simply not offered
  // as separate rows, which is what made a brand look duplicated.
  'GET /api/projects': async () => db.prepare(
    `SELECT * FROM projects WHERE id IN (
       SELECT max(id) FROM projects GROUP BY lower(trim(brand))
     ) ORDER BY id DESC LIMIT 50`).all().map(outProject),

  /* Fold a brand's older duplicate briefs into one.

     The one-brief-per-brand rule above stops NEW copies appearing, but a brand
     that already accumulated nine of them has its work split across all nine —
     five agents finished here, three there — so no single brief looks complete
     and every run starts cold. This moves the runs and the uploaded context onto
     the brand's newest brief and back-fills any field that brief left blank from
     the most recent copy that had one.

     Nothing is deleted. The emptied briefs stay addressable by id, so a run
     recorded against one is still reachable if this turns out to be wrong. */
  'POST /api/projects/consolidate': async () => {
    const brands = db.prepare(
      `SELECT lower(trim(brand)) AS b, max(id) AS keep, count(*) AS n
         FROM projects GROUP BY 1 HAVING n > 1`).all();
    const merged = [];

    for (const { b, keep } of brands) {
      const siblings = db.prepare(
        `SELECT id FROM projects WHERE lower(trim(brand)) = ? AND id <> ? ORDER BY id DESC`
      ).all(b, keep).map(r => r.id);
      if (!siblings.length) continue;

      const target = db.prepare('SELECT * FROM projects WHERE id = ?').get(keep);
      const olders = db.prepare(
        `SELECT * FROM projects WHERE lower(trim(brand)) = ? AND id <> ? ORDER BY id DESC`).all(b, keep);

      // Back-fill blanks from the most recent copy that filled them.
      const fills = {};
      for (const col of Object.keys(briefFields({ brand: 'x' }))) {
        if (!isBlankField(target[col])) continue;
        const donor = olders.find(o => !isBlankField(o[col]));
        if (donor) fills[col] = donor[col];
      }
      if (Object.keys(fills).length) {
        const cols = Object.keys(fills);
        db.prepare(`UPDATE projects SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
          .run(...cols.map(c => fills[c]), keep);
      }

      const list = siblings.join(',');
      const runs = db.prepare(`UPDATE runs SET project_id = ? WHERE project_id IN (${list})`).run(keep);
      let files = { changes: 0 };
      try {
        files = db.prepare(`UPDATE context_files SET project_id = ? WHERE project_id IN (${list})`).run(keep);
      } catch { /* no context table on older installs */ }

      merged.push({
        brand: target.brand, keptBriefId: keep, foldedIn: siblings,
        runsMoved: Number(runs.changes || 0), filesMoved: Number(files.changes || 0),
        fieldsBackfilled: Object.keys(fills)
      });
    }
    return { merged, brandsAffected: merged.length };
  },

  // What this brand has cost, and what reuse has saved. `live` rows are runs
  // that actually called a model; `cached` rows were served from the local
  // database or the vector store and cost nothing, so their saving is priced at
  // what the same agent's live run cost.
  'GET /api/projects/:id/cost': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    const rows = db.prepare(
      `SELECT agent, model, mode, tokens_in, tokens_out, cost_usd, llm_calls, created_at
         FROM runs WHERE project_id = ? AND status = 'done' ORDER BY id`).all(id);

    const priceOf = {};
    for (const r of rows) if (r.mode === 'live' && r.cost_usd > 0) priceOf[r.agent] = r.cost_usd;

    const live = rows.filter(r => r.mode === 'live');
    const cached = rows.filter(r => r.mode !== 'live');
    const spent = live.reduce((s, r) => s + (r.cost_usd || 0), 0);
    const saved = cached.reduce((s, r) => s + (priceOf[r.agent] || 0), 0);

    return {
      brand: p.brand,
      spentUsd: Number(spent.toFixed(4)),
      savedByReuseUsd: Number(saved.toFixed(4)),
      liveRuns: live.length,
      reusedRuns: cached.length,
      tokensIn: live.reduce((s, r) => s + (r.tokens_in || 0), 0),
      tokensOut: live.reduce((s, r) => s + (r.tokens_out || 0), 0),
      byAgent: live.map(r => ({
        agent: r.agent, model: r.model, calls: r.llm_calls,
        tokensIn: r.tokens_in, tokensOut: r.tokens_out,
        costUsd: Number((r.cost_usd || 0).toFixed(4)), at: r.created_at
      }))
    };
  },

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
    // Unlike the POST upsert, a PUT writes exactly what it is given — blanks
    // included — because this is the deliberate edit path. But it still must not
    // touch updated_at when nothing actually differs: pressing "Update brief"
    // without editing anything would otherwise invalidate every agent's cache
    // and send the whole chain off to re-run. See the POST route.
    const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    const changed = Object.keys(f).filter(c => String(f[c]) !== String(row[c] ?? ''));
    if (!changed.length) return { ...getProject(id), unchanged: true };

    db.prepare(
      `UPDATE projects SET ${changed.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...changed.map(c => f[c]), id);
    return { ...getProject(id), changedFields: changed };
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
        `SELECT id FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' LIMIT 1`
      ).get(cacheKeyFor(p, key));
      out[key] = !!hit;
    }
    return out;
  },

  // Generated deliverable files for a project.
  'GET /api/projects/:id/outputs': async (req, id) =>
    db.prepare('SELECT id,title,format,filename,summary,created_at FROM outputs WHERE project_id = ? ORDER BY id DESC').all(id),

  // Context files attached to a brief.
  'GET /api/projects/:id/context': async (req, id) => context.listFiles(id),

  // Anything still running for this brief. A chain lives on the server, so a
  // page reload otherwise loses sight of it and the run looks dead.
  'GET /api/projects/:id/active': async (req, id) => Object.values(jobs)
    .filter(j => !j.done && j.projectId === Number(id))
    .map(j => ({ job: j.id, agent: j.agent, progress: j.progress, message: j.message,
      runningForSeconds: Math.round((Date.now() - j.startedAt) / 1000) })),

  // Per-agent freshness for this brief — drives the status chip on every row.
  'GET /api/projects/:id/status': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    const out = {};
    for (const key of RUN_ORDER) out[key] = agentStatus(p, key);
    return out;
  },

  // Everything the knowledge base holds for this brief's brand.
  'GET /api/projects/:id/knowledge': async (req, id) => {
    const p = getProject(id);
    if (!p) throw new Error('Brief not found');
    if (!vector.configured()) return { ok: false, reason: 'Pinecone not configured', runs: [] };
    return memory.inventory(p.brand);
  },

  // Vector-store health.
  'GET /api/vector': async () => {
    if (!vector.configured()) return { configured: false };
    const st = await vector.safe(() => vector.stats(), null);
    return {
      configured: true,
      index: vector.indexName(),
      cloud: vector.cloud(),
      region: vector.region(),
      model: vector.EMBED_MODEL(),
      dimension: vector.DIMENSION,
      stats: st ? {
        totalRecords: st.totalVectorCount || 0,
        dimension: st.dimension,
        namespaces: Object.entries(st.namespaces || {}).map(([n, v]) => ({ name: n, records: v.vectorCount }))
      } : null,
      error: vector.getLastError(),
      // What happened on the most recent store, so "connected but empty" can
      // always be told apart from "connected and silently failing".
      lastStore: (() => { try { return JSON.parse(getSetting('vector_last_store') || 'null'); } catch { return null; } })(),
      lastOptimised: getSetting('vector_last_optimised') || '',
      lastConsolidated: getSetting('vector_last_consolidated') || '',
      // Runs held locally that are NOT yet in the knowledge base — the backfill
      // queue. Counts only genuinely unsynced work, so a zero here means the two
      // stores really are in step.
      unsynced: db.prepare(
        `SELECT COUNT(*) c FROM runs r
         JOIN (SELECT project_id, agent, MAX(id) mid FROM runs
               WHERE status='done' AND data <> '{}' AND data <> '' GROUP BY project_id, agent) l
           ON l.mid = r.id
         WHERE r.vector_synced IS NULL OR r.vector_synced = ''`).get().c
    };
  },

  // Push every locally-stored run into the knowledge base. Used after connecting
  // Pinecone for the first time, so past work becomes reusable rather than
  // stranded in SQLite.
  'POST /api/vector/backfill': async () => {
    if (!vector.configured()) throw new Error('Pinecone is not configured — add the API key in Settings.');
    // Latest completed run per (project, agent) — older copies are superseded.
    const rows = db.prepare(
      `SELECT r.* FROM runs r
       JOIN (SELECT project_id, agent, MAX(id) mid FROM runs
             WHERE status='done' AND data <> '{}' AND data <> '' GROUP BY project_id, agent) l
         ON l.mid = r.id ORDER BY r.project_id, r.id`).all();
    const results = [];
    for (const row of rows) {
      const project = getProject(row.project_id);
      if (!project) continue;
      let out; try { out = JSON.parse(row.data); } catch { continue; }
      if (!out || !Array.isArray(out.sections) || !out.sections.length) continue;
      const r = await memory.remember({
        project, agentKey: row.agent, output: out,
        fingerprint: row.cache_key || sha(row.data), model: row.model
      }).catch(e => ({ stored: 0, error: e.message }));
      if ((r.stored || 0) > 0) db.prepare("UPDATE runs SET vector_synced = datetime('now') WHERE id = ?").run(row.id);
      results.push({ brand: project.brand, agent: row.agent, records: r.stored || 0, error: r.error || '' });
    }
    const total = results.reduce((a, r) => a + r.records, 0);
    setSetting('vector_last_store', JSON.stringify({
      at: new Date().toISOString(), agent: 'backfill', records: total,
      ok: total > 0, error: results.find(r => r.error)?.error || ''
    }));
    return { ok: true, runs: results.length, records: total, results };
  },

  // Consolidation ("sleep") — distil a brand's accumulated runs into durable facts.
  'POST /api/vector/consolidate': async (req) => {
    const b = await readBody(req).catch(() => ({}));
    if (!vector.configured()) throw new Error('Pinecone is not configured — add the API key in Settings.');
    const brands = b.brand
      ? [String(b.brand)]
      : db.prepare('SELECT DISTINCT brand FROM projects').all().map(r => r.brand);
    const results = [];
    for (const brand of brands) {
      const project = db.prepare('SELECT * FROM projects WHERE brand = ? ORDER BY id DESC LIMIT 1').get(brand);
      results.push({ brand, ...(await memory.consolidate({ brand, project })) });
    }
    setSetting('vector_last_consolidated', new Date().toISOString());
    return { ok: true, brands: results.length, results };
  },

  // Compact the store: drop superseded runs so retrieval stays fast and precise.
  'POST /api/vector/optimise': async (req) => {
    const b = await readBody(req).catch(() => ({}));
    if (!vector.configured()) throw new Error('Pinecone is not configured — add the API key in Settings.');
    const brands = b.brand
      ? [String(b.brand)]
      : db.prepare('SELECT DISTINCT brand FROM projects').all().map(r => r.brand);
    const results = [];
    for (const brand of brands) results.push({ brand, ...(await memory.optimise({ brand, dryRun: !!b.dry_run })) });
    setSetting('vector_last_optimised', new Date().toISOString());
    return { ok: true, dry_run: !!b.dry_run, brands: results.length, results };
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
  const fmt = format || project.output_format || 'docx';
  const dateStr = new Date().toISOString().slice(0, 10);
  const { buffer, filename, fmt: usedFmt } = buildReport(project, runs, fmt, dateStr);
  const dir = path.join(OUT_DIR, String(projectId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), buffer);
  const title = `${project.brand} SEO Strategy & Audit`;
  const r = db.prepare(
    'INSERT INTO outputs(project_id,agent,title,format,filename,summary) VALUES(?,?,?,?,?,?)'
  ).run(projectId, 'report', title, usedFmt, filename, `${runs.length} agents · ${(buffer.length / 1024).toFixed(0)} KB`);
  return { id: Number(r.lastInsertRowid), filename, format: usedFmt, agents: runs.length, bytes: buffer.length };
}

// Canonical input fingerprint for an agent run: the brand + every brief input +
// attached context + Project Brain + the selected model. An identical
// fingerprint means the stored output is still valid, so the agent is NOT re-run
// unless the user explicitly asks for it.
// Which brief fields each agent MATERIALLY reads. Everything in this list is
// shared by every agent (brand identity, competitive set, scope); the per-agent
// extras below are the fields only some agents consume.
//
// This matters for cost, not tidiness. Fingerprinting every agent against the
// whole brief meant changing one blog-only field — a word count, a narrative —
// invalidated all thirteen agents and re-ran the entire network for nothing.
// Scoping each agent to what it actually reads means a change only re-runs the
// agents that change would genuinely alter, and every other result stays exactly
// as valid as it was.
const SHARED_INPUTS = [
  'brand', 'category', 'url', 'competitors', 'geography', 'audience',
  'objective', 'period', 'scope', 'skills', 'seo_accounts', 'competitor_handles'
];
// Note what is deliberately ABSENT from every list: output_format. It selects the
// exporter, never the analysis, so switching pptx → docx must not re-run a
// single agent.
const AGENT_EXTRA_INPUTS = {
  brand: [],
  algorithm: [],
  audit_deck: [],
  keyword_planner: ['primary_keywords'],
  meta_optimiser: ['primary_keywords'],
  technical_audit: [],
  wordpress_audit: [],
  schema_audit: [],
  onpage_audit: [],
  offpage_audit: [],
  execution: [],
  blog_writer: ['narrative', 'blog_keywords', 'word_count', 'content_outputs', 'primary_keywords'],
  blog_optimiser: ['target_keywords', 'blog_url', 'narrative', 'blog_keywords']
};

// Canonical, order-stable value for one brief field.
function fieldValue(project, name) {
  const sort = a => Array.isArray(a) ? [...a].map(x => String(x).trim()).sort() : a;
  const sortMap = m => (m && typeof m === 'object')
    ? Object.keys(m).sort().reduce((o, k) => (o[k] = m[k], o), {}) : {};
  switch (name) {
    case 'brand': return (project.brand || '').trim().toLowerCase();
    case 'competitors': return sort(project.competitors);
    case 'skills': return sort(project.skills);
    case 'seo_accounts': return sortMap(project.seo_accounts);
    case 'competitor_handles': return sortMap(project.competitor_handles);
    case 'scope': {
      const sc = project.scope && typeof project.scope === 'object' ? project.scope : {};
      return {
        engines: sort(sc.engines || []), surfaces: sort(sc.surfaces || []),
        page_types: sort(sc.page_types || []), cms: (sc.cms || '').trim(),
        cms_url: (sc.cms_url || '').trim(), local_focus: (sc.local_focus || '').trim(),
        priority_urls: (sc.priority_urls || '').trim(), sitemap: (sc.sitemap || '').trim()
      };
    }
    default: return (project[name] || '').toString().trim();
  }
}

// The inputs one agent is fingerprinted against. With no agentKey this returns
// the whole brief (used by the brief-level views).
function canonicalInputs(project, agentKey) {
  const names = agentKey
    ? [...SHARED_INPUTS, ...(AGENT_EXTRA_INPUTS[agentKey] || [])]
    : [...SHARED_INPUTS, ...new Set(Object.values(AGENT_EXTRA_INPUTS).flat())];
  const out = {};
  for (const n of [...new Set(names)].sort()) out[n] = fieldValue(project, n);
  return out;
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// The fingerprint for one agent run. Beyond the agent's own inputs it folds in
// the OUTPUT of every agent it depends on.
//
// Without that, running agents individually is quietly unsafe: ReRun the keyword
// planner, then Run the meta optimiser, and the meta optimiser would serve its
// old cached result — built on the OLD keyword plan — while looking perfectly
// current. Hashing the dependency outputs means an upstream change invalidates
// exactly the agents downstream of it, automatically, and nothing else.
function cacheKeyFor(project, agentKey) {
  const depSig = {};
  for (const d of deps.closure(agentKey)) {
    const row = db.prepare(
      `SELECT data FROM runs WHERE project_id = ? AND agent = ? AND status = 'done'
       ORDER BY id DESC LIMIT 1`).get(project.id, d);
    depSig[d] = row ? sha(row.data || '') : 'absent';
  }
  return sha(JSON.stringify({
    agent: agentKey,
    model: llm.modelFor(agentKey),
    inputs: canonicalInputs(project, agentKey),
    deps: depSig,
    context: context.contextText(project.id),
    brain: llm.getBrain()
  }));
}

// Is this agent's stored result current for the brief as it stands right now?
//   'fresh'   — a completed run exists on today's exact fingerprint
//   'stale'   — a run exists, but inputs or an upstream agent have changed
//   'missing' — never run for this brief
function agentStatus(project, agentKey) {
  const key = cacheKeyFor(project, agentKey);
  // A stored run under THIS fingerprint will be served free, whichever brief
  // produced it — the cache lookup in executeAgent is not scoped to a project.
  // So it is genuinely fresh, and saying "missing" would send the user off to
  // pay for work the app is about to hand back for nothing. This matters most
  // when several briefs exist for one brand, which is the normal case.
  const anyHit = db.prepare(
    `SELECT id FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' LIMIT 1`
  ).get(key);
  if (anyHit) return 'fresh';
  const latest = db.prepare(
    `SELECT cache_key FROM runs WHERE project_id = ? AND agent = ? AND status = 'done'
       AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`).get(project.id, agentKey);
  return latest ? 'stale' : 'missing';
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
  const model = llm.modelFor(agentKey);
  const key = cacheKeyFor(project, agentKey);

  /* Record a result against the brief. Shared by all three paths below.

     `updated_at` is DELIBERATELY not touched here. It means "the brief was
     edited", and it is a component of every agent's cache fingerprint and of the
     connector-snapshot key. This used to bump it on every completed run, so
     finishing agent 1 invalidated agents 2–14 and the ten-minute connector
     gather — the cache could never hit during a sequential chain, and each agent
     re-fetched and re-paid for context the previous one had just built. Running
     an agent is not an edit to the brief. */
  const record = (mode, summary, dataJson, usage = null) => {
    const r = db.prepare(
      `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,
                        tokens_in,tokens_out,cost_usd,llm_calls,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))`
    ).run(projectId, project.brand, agentKey, model, 'done', mode, summary, dataJson, key,
          usage ? usage.in : 0, usage ? usage.out : 0,
          usage ? usage.cost : 0, usage ? usage.calls : 0);
    db.prepare('UPDATE projects SET stage = ? WHERE id = ?').run(agentKey, projectId);
    return Number(r.lastInsertRowid);
  };

  if (!opts.fresh) {
    // TIER 1 — the local mirror. An equality match on the fingerprint, so this
    // is byte-identical work under byte-identical conditions. Zero tokens.
    const hit = db.prepare(
      `SELECT summary, data FROM runs WHERE cache_key = ? AND status = 'done' AND data <> '{}' AND data <> '' ORDER BY id DESC LIMIT 1`
    ).get(key);
    if (hit) {
      progress(100, 'Retrieved from the local database (no tokens used)');
      return { runId: record('cached', hit.summary, hit.data), agent: agentKey, model, mode: 'cached', summary: hit.summary, cached: true };
    }

    // TIER 2 — the vector store. Same equality test on the same fingerprint, so
    // it is exactly as safe as tier 1; it simply survives the loss of the local
    // file and reaches work done under a different brief for the same brand.
    // Similarity scoring plays no part in this decision.
    if (vector.configured()) {
      progress(12, 'Checking the knowledge base for an exact prior result…');
      const remote = await memory.exactRecall({ brand: project.brand, agentKey, fingerprint: key });
      if (remote && remote.output && Array.isArray(remote.output.sections) && remote.output.sections.length) {
        const summary = remote.output.summary || (byKeyAgent(agentKey).name || agentKey);
        progress(100, `Retrieved from Pinecone (${remote.source}, no tokens used)`);
        return {
          runId: record('cached', summary, JSON.stringify(remote.output)),
          agent: agentKey, model, mode: 'cached', summary, cached: true, source: remote.source
        };
      }
    }
  }

  // TIER 3 — actually run it.
  const prior = priorRunsFor(projectId);
  let out, mode, summary, usage;
  try { ({ data: out, mode, summary, usage } = await mod.run(project, prior, progress, key)); }
  catch (e) {
    if (/api key|key configured|no .*key/i.test(e.message || '')) throw e;   // genuine config error — surface it
    out = { summary: `${agentKey} — could not complete (degraded): ${e.message}`, sections: [{ heading: '⚠ This agent could not complete', text: `An unexpected error degraded this agent so the run could continue: ${e.message}. Nothing was fabricated — ReRun this agent; every other agent is unaffected.` }] };
    mode = 'degraded'; summary = out.summary;
  }
  const runId = record(mode, summary, JSON.stringify(out), usage);
  if (usage) console.log(`[cost] ${agentKey} on ${model}: ${usage.calls} calls, ` +
    `${usage.in.toLocaleString()} in / ${usage.out.toLocaleString()} out tokens, ` +
    `$${usage.cost.toFixed(4)}${usage.priced ? '' : ' (partial — some calls unpriced)'}`);

  // Persist to the knowledge base so this work is never paid for twice.
  //
  // Storage is best-effort — a vector-store problem must never fail a run that
  // has already succeeded and been saved locally. But it is NOT silent: the
  // outcome of the most recent attempt is recorded and surfaced in the UI,
  // because a knowledge base that quietly stores nothing looks identical to one
  // that is working until the day you rely on it.
  if (vector.configured()) {
    progress(98, 'Storing in the knowledge base…');
    const stored = await memory.remember({ project, agentKey, output: out, fingerprint: key, model })
      .catch(e => ({ stored: 0, error: e.message }));
    setSetting('vector_last_store', JSON.stringify({
      at: new Date().toISOString(),
      agent: agentKey,
      brand: project.brand,
      records: stored.stored || 0,
      ok: (stored.stored || 0) > 0,
      error: stored.error || vector.getLastError() || ''
    }));
    if ((stored.stored || 0) > 0) {
      db.prepare("UPDATE runs SET vector_synced = datetime('now') WHERE id = ?").run(runId);
    }
  }
  return { runId, agent: agentKey, model, mode, summary, usage };
}

const byKeyAgent = k => AGENTS.find(a => a.key === k) || {};

// Run one agent WITH its prerequisite chain.
//
// This is what makes a single-agent run trustworthy. Asking for agent 12 alone
// means "make agent 12 correct", and agent 12 is a synthesis of the nine audits
// above it — so every prerequisite is resolved first, in pipeline order.
// Prerequisites that are already current cost nothing: they are served from the
// cache. Only genuinely missing or stale work runs.
/* ---- run budget --------------------------------------------------------------

   A hard ceiling on what one chain may spend. Cheap defaults are not a
   guarantee: a user can point four agents at the most expensive model in the
   roster, or a long run can drift, and the first anyone would know is the bill.

   `max_chain_usd` in Settings sets the limit (default $3). The chain is priced
   BEFORE it starts, and re-checked before each agent using what has actually
   been metered so far — so the stop is based on real spend, not the estimate. */
const MAX_CHAIN_USD = () => {
  const raw = Number(getSetting('max_chain_usd'));
  return Number.isFinite(raw) && raw > 0 ? raw : 3;
};

// What one agent is expected to cost on its currently selected model.
const estimateAgent = agentKey => models.costOf(llm.modelFor(agentKey)) || 0;

// Price a plan: only the steps that will actually call a model count, since
// anything served from the cache or the vector store costs nothing.
function estimatePlan(plan) {
  const willRun = (plan.steps || []).filter(s => s.willRun);
  const items = willRun.map(s => ({
    agent: s.key, name: s.name,
    model: llm.nameFor(llm.modelFor(s.key)),
    usd: Number(estimateAgent(s.key).toFixed(2))
  }));
  const total = items.reduce((a, b) => a + b.usd, 0);
  const limit = MAX_CHAIN_USD();
  return {
    estimatedUsd: Number(total.toFixed(2)),
    // `limitUsd` is a GUIDE the UI shows alongside the estimate. Nothing refuses
    // to run because of it, and no run is ever aborted for passing it.
    limitUsd: limit,
    withinBudget: total <= limit,
    advisory: true,
    reusedFree: (plan.steps || []).length - willRun.length,
    byAgent: items
  };
}

async function runWithDeps(projectId, agentKey, progress, opts = {}) {
  const project = getProject(projectId);
  if (!project) throw new Error('Brief not found');

  const plan = deps.buildPlan(agentKey, k => agentStatus(project, k));
  // `fresh` forces the TARGET to re-run, but prerequisites are still reused when
  // current — re-running ten upstream agents to refresh one is not what anybody
  // means by "ReRun this agent". `freshAll` is the deliberate rebuild-everything.
  const steps = opts.skipDeps ? plan.steps.filter(s => s.target) : plan.steps;
  const results = [];

  // Price the whole chain up front and say so, so the number is visible in the
  // work log before a single token is spent.
  const budget = MAX_CHAIN_USD();
  const est = estimatePlan({ steps });
  let spent = 0;
  progress(0, est.estimatedUsd > 0
    ? `Plan: ${est.byAgent.length} agent(s) to run, ${est.reusedFree} reused free — estimated $${est.estimatedUsd.toFixed(2)} against a $${budget.toFixed(2)} ceiling`
    : `Plan: everything is already current — this run costs nothing`);
  // ADVISORY, NOT A GATE. An earlier version refused to start an over-budget
  // chain and aborted mid-run when metered spend passed the ceiling. That trades
  // a known cost for an unknown one: a half-finished chain has already been paid
  // for and delivers nothing, and the user is left to restart it. The figure is
  // reported loudly instead, and the work always finishes.
  if (!est.withinBudget) {
    progress(0, `⚠ Cost notice: this chain is estimated at $${est.estimatedUsd.toFixed(2)}, above the $${budget.toFixed(2)} guide. ` +
      `Running anyway — the most expensive agents are ${est.byAgent.slice().sort((a, b) => b.usd - a.usd).slice(0, 3).map(a => `${a.name} ($${a.usd.toFixed(2)})`).join(', ')}.`);
  }

  for (let i = 0; i < steps.length; i++) {
    // Stop between agents as well as inside one, so a Stop pressed during
    // prerequisite 3 never starts prerequisite 4.
    cancel.throwIfCancelled('the agent chain');

    const s = steps[i];
    const isTarget = s.key === agentKey;
    const fresh = opts.freshAll || (isTarget && opts.fresh);
    // Name the agent on every line it produces, so the log reads as a chain of
    // named work rather than an anonymous stream of verbs.
    const say = (pct, msg) => progress(pct, `${s.name} · ${msg}`);

    if (!fresh && !s.willRun) {
      say(Math.round((i / steps.length) * 100), 'already current — served from the database, no tokens used');
      // Still record the reuse so the run history reflects what the chain used.
      const r = await executeAgent(projectId, s.key, () => {}, { fresh: false }).catch(e => ({ agent: s.key, error: e.message }));
      results.push(r);
      continue;
    }
    say(Math.round((i / steps.length) * 100),
      `${isTarget ? 'target agent' : `prerequisite ${i + 1} of ${steps.length}`} — starting`);
    const started = Date.now();
    const r = await executeAgent(projectId, s.key, (p, m) => {
      const base = (i / steps.length) * 100;
      say(Math.round(base + (p / 100) * (100 / steps.length)), m || 'working');
    }, { fresh }).catch(e => ({ agent: s.key, error: e.message }));
    results.push(r);
    // Track real metered spend and SAY when it passes the guide — but never stop.
    // Abandoning a chain part-way wastes what has already been spent and leaves
    // the deliverable incomplete, which costs more than finishing it.
    if (r && r.usage && r.usage.cost) {
      const was = spent;
      spent += r.usage.cost;
      if (was <= budget && spent > budget) {
        say(Math.round(((i + 1) / steps.length) * 100),
          `⚠ passed the $${budget.toFixed(2)} cost guide (now $${spent.toFixed(2)}) — continuing to completion, not stopping`);
      }
    }

    if (r && !r.error) {
      const mins = Math.round((Date.now() - started) / 60000);
      const cost = r.usage && r.usage.cost ? `, $${r.usage.cost.toFixed(2)}` : '';
      say(Math.round(((i + 1) / steps.length) * 100),
        `finished in ${mins < 1 ? 'under a minute' : `${mins} min`}${cost} — ${r.summary ? String(r.summary).slice(0, 150) : 'output stored'}`);
    }
    // A failed prerequisite means the target cannot be trusted — stop rather
    // than produce a confident document built on a gap.
    if (r && r.error && !isTarget) {
      throw new Error(`Prerequisite "${s.name}" failed — ${r.error}. ${byKeyAgent(agentKey).name} was not run, because its output would have been built on missing work.`);
    }
    // The TARGET's failure was being folded into the results array and returned
    // as a successful job — so a stopped run, or one that hit an API error,
    // reported `done: true, error: null` and the UI showed a completed agent
    // with nothing in it. A chain whose whole point failed has failed.
    if (r && r.error && isTarget) {
      const err = new Error(r.error);
      err.cancelled = /stopped by the user/i.test(r.error);
      err.partial = results.filter(x => x && !x.error).length;
      throw err;
    }
  }
  return { target: agentKey, ran: results.length, agents: results, plan,
           spentUsd: Number(spent.toFixed(4)), budgetUsd: budget };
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
    { fresh: true });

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
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,
                          tokens_in,tokens_out,cost_usd,llm_calls,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, r.agent, r.model || llm.modelFor(r.agent), 'done', 'verified',
            r.summary, JSON.stringify(moderated), 'verified', 0, 0, 0, 0);
      counts.relabelled += c.directional; counts.removed += c.deleted; counts.agentsChanged++;
    }
  }
  progress(100, `Verified: ${counts.relabelled} relabelled, ${counts.removed} removed across ${counts.agentsChanged} agent(s).`);
  return counts;
}

// ---- quality sharpening (stage 2, on-demand) --------------------------------
const SHARPEN_AGENTS = ['brand', 'algorithm', 'keyword_planner', 'execution', 'blog_writer'];
const SHARPEN_SCHEMA = 'Return ONLY valid JSON in this exact shape (no prose, no code fences): {"summary":"one tight paragraph","sections":[{"heading":"…","bullets":["…"]},{"heading":"…","text":"…"},{"heading":"…","table":{"columns":["…"],"rows":[["…"]]}}]}. Use whichever section variant fits each block; keep it specific to this brand and brief.';
const round1 = x => Math.round((Number(x) || 0) * 10) / 10;
const barFor = key => Number(getSetting(`sharpen_bar_${key}`)) || sharpen.DEFAULT_BAR;
const sharpenName = k => (AGENTS.find(a => a.key === k) || {}).name || k;
function briefTextFor(p) {
  const keys = ['brand', 'company', 'role_title', 'category', 'industry', 'url', 'objective', 'core_audience', 'audience', 'geography', 'locations', 'key_brand_message', 'period', 'competitors', 'platforms', 'narrative', 'must_have_skills', 'primary_keywords', 'target_keywords'];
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
        `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,vector_synced,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?, datetime('now'))`
      ).run(projectId, project.brand, key, r.model || llm.modelFor(key), 'done', 'sharpened', r.summary, JSON.stringify(res.output), 'sharpened', 0);
    }
    results.push({ agent: key, name, bar, before: res.before ? round1(res.before.composite) : null, after: res.after ? round1(res.after.composite) : null, iterations: res.iterations, met: res.met, improved: !!res.improved });
  }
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
    // Stop a running job. Cancellation is cooperative at stage boundaries and
    // immediate for the network call in flight, so pressing Stop during a
    // 20-minute generation ends the spend rather than waiting it out.
    if (p.startsWith('/api/jobs/') && p.endsWith('/stop') && req.method === 'POST') {
      const job = jobs[p.split('/')[3]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      if (job.done) return json(res, 200, { ok: true, alreadyFinished: true });
      try { job.abort.abort(); } catch { /* already aborted */ }
      job.stopRequestedAt = Date.now();
      return json(res, 200, { ok: true, stopping: true, agent: job.agent || null });
    }

    if (p.startsWith('/api/jobs/')) {
      const job = jobs[p.split('/')[3]];
      if (!job) return json(res, 404, { error: 'Job not found' });
      // `abort` holds an AbortController, which does not serialize — and the
      // client has no use for it.
      const { abort, ...safe } = job;
      return json(res, 200, safe);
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

    // What a single-agent run would actually do — the prerequisite chain, what
    // is already current, and what would cost tokens. Read-only; the UI calls
    // this before the user commits to a run.
    // Price a plan before anything is spent: which agents will actually call a
    // model, on what, and what that comes to against the budget ceiling.
    let mm = p.match(/^\/api\/projects\/(\d+)\/plan\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const pid = Number(mm[1]), agentKey = mm[2];
      if (!agentModules[agentKey]) return json(res, 404, { error: `Unknown agent: ${agentKey}` });
      const project = getProject(pid);
      if (!project) return json(res, 404, { error: 'Brief not found' });
      const plan = deps.buildPlan(agentKey, k => agentStatus(project, k));
      const est = estimatePlan(plan);
      return json(res, 200, {
        ...plan,
        description: deps.describePlan(plan),
        budget: est,
        invalidates: deps.dependents(agentKey).map(k => ({ key: k, name: (AGENTS.find(a => a.key === k) || {}).name || k }))
      });
    }

    // What this agent has produced for this brand before, from Pinecone.
    mm = p.match(/^\/api\/projects\/(\d+)\/archive\/([a-z_]+)$/);
    if (mm && req.method === 'GET') {
      const project = getProject(Number(mm[1]));
      if (!project) return json(res, 404, { error: 'Brief not found' });
      if (!vector.configured()) return json(res, 200, { ok: false, reason: 'Pinecone not configured', runs: [] });
      const list = await memory.listArchive({ brand: project.brand, agentKey: mm[2] });
      // Mark which archived run corresponds to the brief exactly as it stands.
      const currentKey = agentModules[mm[2]] ? cacheKeyFor(project, mm[2]) : '';
      return json(res, 200, {
        ...list,
        runs: (list.runs || []).map(r => ({ ...r, matchesCurrentInputs: !!currentKey && r.fingerprint === currentKey }))
      });
    }

    // Rebuild an archived run from the vector store. NO model is called: this
    // reconstructs what the agent produced at the time, from what was stored.
    mm = p.match(/^\/api\/projects\/(\d+)\/archive\/([a-z_]+)\/restore$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]), agentKey = mm[2];
      const project = getProject(pid);
      if (!project) return json(res, 404, { error: 'Brief not found' });
      if (!vector.configured()) return json(res, 400, { error: 'Pinecone is not configured — there is no archive to restore from.' });
      const body = await readBody(req).catch(() => ({}));
      const jobId = startJob(`archive_${agentKey}`, async (progress) => {
        progress(20, 'Locating the archived run in the knowledge base…');
        let runId = String(body.runId || '');
        if (!runId) {
          const list = await memory.listArchive({ brand: project.brand, agentKey });
          if (!list.runs || !list.runs.length) throw new Error(`Nothing archived for ${(AGENTS.find(a => a.key === agentKey) || {}).name || agentKey} on ${project.brand}.`);
          runId = list.runs[0].runId;      // newest
        }
        progress(50, 'Rebuilding the output from stored vectors…');
        const restored = await memory.restoreArchived({ brand: project.brand, runId });
        if (!restored || !restored.output || !Array.isArray(restored.output.sections) || !restored.output.sections.length) {
          throw new Error('That archived run could not be rebuilt — its stored records are incomplete.');
        }

        // Record it against the brief so it renders, exports and feeds the chain
        // like any other run. `mode: 'archived'` keeps it honest in the UI, and
        // the ORIGINAL fingerprint is kept as the cache key so the freshness
        // check correctly reports it as stale when the brief has since changed.
        progress(85, 'Recording the restored run…');
        const out = {
          ...restored.output,
          sections: [...restored.output.sections, {
            heading: '⧉ Restored from the archive',
            bullets: [
              `This output was NOT regenerated — it was rebuilt from the knowledge base exactly as this agent produced it on ${String(restored.createdAt || '').slice(0, 16).replace('T', ' ')}.`,
              `Original model: ${restored.model || 'unknown'} · reconstruction: ${restored.source}${restored.recovered ? ` (${restored.recovered})` : ''}.`,
              restored.fingerprint === cacheKeyFor(project, agentKey)
                ? 'The brief is unchanged since this ran, so it still reflects the current inputs.'
                : '⚠ The brief has CHANGED since this ran, so it reflects the earlier inputs — not the brief as it stands now. Re-run the agent if you need it current.'
            ]
          }]
        };
        const summary = out.summary || `${(AGENTS.find(a => a.key === agentKey) || {}).name || agentKey} (archived)`;
        const r = db.prepare(
          `INSERT INTO runs(project_id,brand,agent,model,status,mode,summary,data,cache_key,vector_synced,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?, datetime('now'), datetime('now'))`
        ).run(pid, project.brand, agentKey, restored.model || '', 'done', 'archived',
              summary, JSON.stringify(out), restored.fingerprint || '');
        db.prepare("UPDATE projects SET stage = ?, updated_at = datetime('now') WHERE id = ?").run(agentKey, pid);
        progress(100, 'Restored from the archive — no tokens used');
        return { runId: Number(r.lastInsertRowid), agent: agentKey, mode: 'archived',
                 summary, archivedAt: restored.createdAt, source: restored.source, cached: true };
      });
      return json(res, 200, { job: jobId });
    }

    // Run a single agent (async job). By default its prerequisite chain is
    // resolved and satisfied first — pass ?deps=0 to run the agent alone.
    mm = p.match(/^\/api\/projects\/(\d+)\/run\/([a-z_]+)$/);
    if (mm && req.method === 'POST') {
      const pid = Number(mm[1]), agentKey = mm[2];
      if (!agentModules[agentKey]) return json(res, 404, { error: `Unknown agent: ${agentKey}` });
      const fresh = url.searchParams.get('fresh') === '1';
      const freshAll = url.searchParams.get('fresh_all') === '1';
      const skipDeps = url.searchParams.get('deps') === '0';
      // Refuse to stack a second chain for an agent already in flight. These
      // runs take many minutes, so a user who sees no movement clicks again —
      // and used to get two overlapping chains doing the same paid work twice.
      const inFlight = Object.values(jobs).find(j => !j.done && j.projectId === pid && j.agent === agentKey);
      if (inFlight) {
        return json(res, 200, { job: inFlight.id, alreadyRunning: true,
          startedAt: inFlight.startedAt, message: inFlight.message });
      }
      const jobId = startJob(`run_${agentKey}`, (progress) =>
        runWithDeps(pid, agentKey, progress, { fresh, freshAll, skipDeps }),
        { projectId: pid, agent: agentKey });
      return json(res, 200, { job: jobId });
    }
    // Run the whole pipeline (agents 2–14) in process-flow order.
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
        for (let i = 0; i < RUN_ORDER.length; i++) {
          const agentKey = RUN_ORDER[i];
          const name = (AGENTS.find(a => a.key === agentKey) || {}).name || agentKey;
          progress(Math.min(99, Math.round((i / RUN_ORDER.length) * 100)),
            `Agent ${i + 2}/${RUN_ORDER.length + 1}: ${name}…`);
          // A failure doesn't abort the chain — later agents still run, with the
          // context of whatever completed. The UI shows which one failed.
          const r = await executeAgent(pid, agentKey, () => {}, { fresh })
            .catch(err => ({ agent: agentKey, error: err.message }));
          results.push(r);
        }
        return { ran: results.length, agents: results };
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

    // static SPA — served from memory, see loadStatic()
    let file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    const body = staticFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'text/plain',
      'Content-Length': body.length
    });
    res.end(body);
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

// Only bind the port when run directly (`node server.js`); requiring this module
// (e.g. in tests) exposes the helpers below without starting a listener.
/* Start listening.

   This used to be an inline `if (require.main === module)` block. boot.js now
   requires this module to warm the app's files against iCloud eviction before
   anything is loaded — which makes `require.main` boot.js, so the guard was
   false and the server loaded, listened to nothing, and exited 0. launchd then
   respawned it in a loop that looked exactly like a crash but reported success.

   So starting is an explicit, exported action. `node server.js` still works
   (the guard below), and boot.js calls start() directly. */
function start() {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} already in use — another SEO Team instance is running. Exiting.`);
      process.exit(0); // clean exit so a supervisor doesn't tight-loop
    }
    console.error('Server error:', e.message);
    process.exit(1);
  });
  // Keep the process alive through transient errors instead of crashing.
  process.on('uncaughtException', (e) => console.error('Uncaught:', e && e.stack || e));
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e && e.stack || e));
  // Pay the iCloud materialisation cost here, before anyone is waiting on it.
  let warmed = 0;
  try { warmed = warmStatic(); } catch (e) { console.error('Static warm-up failed:', e.message); }
  server.listen(PORT, () => console.log(
    `[${new Date().toISOString()}] SEO - Team running at http://localhost:${PORT}  |  OpenRouter: ${llm.hasOpenRouter() ? 'connected' : 'no key'}  |  Anthropic: ${llm.hasAnthropic() ? 'connected' : 'no key'}  |  UI cached: ${Math.round(warmed / 1024)} KB`));
  return server;
}

// Direct launch (`node server.js`) still starts the server on its own.
if (require.main === module) start();

module.exports = { start, cacheKeyFor, canonicalInputs, executeAgent, parseScope, briefFields };
