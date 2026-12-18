// The Brain — backend server. Zero external dependencies (Node 22.5+).
// Serves the SPA from /public and exposes the REST API + async thinking jobs.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { db, getSetting, setSetting } = require('./db');
const cortex = require('./cortex');
const memory = require('./memory');
const pipeline = require('./pipeline');
const traits = require('./traits');
const mcp = require('./mcp');
const oauth = require('./oauth');
const spend = require('./spend');
const paths = require('./paths');
const convert = require('./convert');
const brand = require('./brand');
const skills = require('./skills');
const learning = require('./learning');
const knowledge = require('./knowledge');
const documents = require('./documents');
const pinecone = require('./pinecone');
const fastpath = require('./fastpath');
const router = require('./router');
const crawl = require('./crawl');

const PORT = process.env.PORT || 4790;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// ---- async job registry (thinking can take a while in deep mode) -------------
const jobs = {};
let jobSeq = 0;
function startJob(kind, fn) {
  const id = `job_${++jobSeq}_${kind}`;
  jobs[id] = { id, kind, progress: 0, message: 'Starting…', done: false, error: null, result: null };
  // A caller that only has a message to report passes null for the percentage.
  // Assigning that straight through would blank the progress bar mid-run.
  const progress = (p, m) => {
    if (typeof p === 'number' && Number.isFinite(p)) jobs[id].progress = p;
    if (m) jobs[id].message = m;
  };
  // A finished job is kept long enough for the UI to poll its final state at least once, then
  // dropped — otherwise every run's full result stays in memory for the life of the process.
  const expire = () => setTimeout(() => { delete jobs[id]; }, 10 * 60 * 1000);
  fn(progress)
    .then(result => { Object.assign(jobs[id], { progress: 100, done: true, result }); expire(); })
    .catch(err => { Object.assign(jobs[id], { done: true, error: err.message }); expire(); });
  return id;
}

// Generated files live here between conversion and download.
const downloads = new Map();

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', d => { data += d; if (data.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
});

// File uploads arrive as a raw binary body with the name in a header. Parsing
// multipart/form-data by hand would be a lot of fragile code for no gain, since
// only one file is sent per request.
const readRaw = (req, limit) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on('data', d => {
    size += d.length;
    if (size > limit) { req.destroy(); reject(new Error(`File exceeds the ${limit / 1048576} MB limit.`)); return; }
    chunks.push(d);
  });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

const routes = {
  'GET /api/health': async () => {
    const s = cortex.status();
    return { ok: true, ...s, memory: memory.stats() };
  },

  'GET /api/settings': async () => ({
    anthropic_configured: cortex.status().anthropic,
    openrouter_configured: cortex.status().openrouter,
    market_country: getSetting('market_country') || 'India',
    market_language: getSetting('market_language') || 'English',
    region_deadline_ms: Number(getSetting('region_deadline_ms')) || 90000,
    pinecone_configured: pinecone.configured(),
    utility_model: getSetting('utility_model') || cortex.UTILITY_DEFAULT,
    fastpath: fastpath.stats(),
    regions: cortex.status().regions
  }),
  'POST /api/settings': async (req) => {
    const b = await readBody(req);
    if (b.anthropic_key !== undefined) setSetting('anthropic_key', b.anthropic_key);
    if (b.openrouter_key !== undefined) setSetting('openrouter_key', b.openrouter_key);
    if (b.market_country !== undefined) setSetting('market_country', String(b.market_country).trim());
    if (b.market_language !== undefined) setSetting('market_language', String(b.market_language).trim());
    if (b.utility_model !== undefined) setSetting('utility_model', String(b.utility_model).trim());
    if (b.region_deadline_ms !== undefined) {
      // Floored so the setting cannot be turned into "answer with nothing".
      const v = Math.max(15000, Math.min(300000, Number(b.region_deadline_ms) || 90000));
      setSetting('region_deadline_ms', String(v));
    }
    return { ok: true, ...cortex.status() };
  },

  // ---- region model wiring --------------------------------------------------
  'GET /api/models': async () => await cortex.listModels(),
  'GET /api/credits': async () => {
    const c = await cortex.credits();
    c.anthropicSpend = spend.summary();
    return c;
  },
  'POST /api/spend/limits': async (req) => {
    const b = await readBody(req);
    return spend.setLimits({ limit: b.limit, warnAt: b.warnAt });
  },

  'POST /api/region/model': async (req) => {
    const b = await readBody(req);
    if (!cortex.REGIONS[b.region]) throw new Error('unknown region');
    const model = String(b.model || '').trim();
    // Empty string clears the override and restores the region's default.
    setSetting(`model_${b.region}`, model);
    return { ok: true, region: b.region, model: cortex.modelFor(b.region) };
  },

  // Fire a single region with a throwaway prompt to prove the model resolves and
  // the key covers it — worth doing before you rely on a swap.
  'POST /api/region/test': async (req) => {
    const b = await readBody(req);
    if (!cortex.REGIONS[b.region]) throw new Error('unknown region');
    const jobId = startJob('regiontest', async () => {
      const out = await cortex.fire(b.region, 'Reply with exactly: OK', { maxTokens: 1500 });
      return { region: b.region, model: out.model, ms: out.ms, ok: !!out.text, error: out.error, text: (out.text || '').trim().slice(0, 120) };
    });
    return { jobId };
  },

  // ---- connectors (MCP) -----------------------------------------------------
  'GET /api/connectors': async () => ({
    connectors: mcp.list().map(c => ({
      ...c,
      // Never send stored secrets back to the browser — show only which keys exist.
      headers: Object.fromEntries(Object.keys(c.headers).map(k => [k, '••••••'])),
      env: Object.fromEntries(Object.keys(c.env).map(k => [k, '••••••']))
    })),
    presets: mcp.PRESETS
  }),
  'POST /api/connectors': async (req) => {
    const b = await readBody(req);
    // A masked value means "leave this secret alone".
    if (b.id) {
      const existing = mcp.get(b.id);
      if (existing) {
        const merge = (incoming, stored) => {
          const out = { ...JSON.parse(stored || '{}') };
          for (const [k, v] of Object.entries(incoming || {})) {
            if (v && v !== '••••••') out[k] = v;
            else if (!(k in out)) out[k] = '';
          }
          for (const k of Object.keys(out)) if (!(k in (incoming || {}))) delete out[k];
          return out;
        };
        b.headers = merge(b.headers, existing.headers);
        b.env = merge(b.env, existing.env);
      }
    }
    const id = mcp.upsert(b);
    return { ok: true, id };
  },
  'POST /api/connectors/delete': async (req) => {
    const b = await readBody(req);
    mcp.remove(b.id);
    return { ok: true };
  },
  'POST /api/connectors/probe': async (req) => {
    const b = await readBody(req);
    const jobId = startJob('probe', async () => mcp.probe(b.id));
    return { jobId };
  },

  // One-click connect: create the connector from a preset and, where the vendor
  // supports OAuth, hand straight back the consent URL. Three steps collapsed
  // into one button.
  'POST /api/connectors/quick-add': async (req) => {
    const b = await readBody(req);
    const p = mcp.PRESETS.find(x => x.key === b.key);
    if (!p) throw new Error('unknown preset');

    // Multi-site presets (WordPress) mint one connector per domain rather than
    // one shared connector — each site is its own MCP server with its own OAuth.
    if (p.multi) {
      const site = String(b.site || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
      if (!site) throw new Error('Enter the site domain, e.g. cimidaxil.com');
      const name = `WordPress — ${site}`;
      const url = p.urlTemplate.replace('{site}', site);
      const prior = mcp.list().find(c => c.name === name);
      const id = mcp.upsert({ id: prior?.id, name, transport: 'http', url, headers: b.token ? { Authorization: `Bearer ${b.token}` } : (prior ? prior.headers : {}) });
      if (b.token) return { id, oauthUrl: null };
      const r = await oauth.begin(id);
      return { id, oauthUrl: r.url };
    }

    const existing = mcp.list().find(c => c.name === p.name);
    // Re-saving an existing connector updates its endpoint and credentials —
    // vendors move these, and you should not need a code change to follow them.
    const id = mcp.upsert({
      id: existing?.id,
      name: p.name, transport: p.transport,
      url: (b.url || '').trim() || existing?.url || p.url || '',
      command: p.command || '', args: p.args || [],
      headers: b.token ? { Authorization: `Bearer ${b.token}` }
        : (existing ? existing.headers : {}),
      env: Object.keys(b.env || {}).length ? b.env : (existing ? existing.env : {})
    });

    if (p.auth === 'oauth' && !b.skipOauth) {
      const r = await oauth.begin(id);
      return { id, oauthUrl: r.url };
    }
    return { id, oauthUrl: null };
  },

  // ---- connector OAuth ------------------------------------------------------
  // Returns the vendor's consent URL. The browser opens it; the vendor may offer
  // "Sign in with Google" on that page — that signs you into the vendor, which is
  // what actually grants the token.
  'POST /api/connectors/oauth/begin': async (req) => {
    const b = await readBody(req);
    return await oauth.begin(b.id);
  },
  'POST /api/connectors/oauth/revoke': async (req) => {
    const b = await readBody(req);
    oauth.revoke(b.id);
    return { ok: true };
  },

  // ---- traits ---------------------------------------------------------------
  'GET /api/traits': async () => traits.state(),
  'POST /api/traits': async (req) => {
    const b = await readBody(req);
    if (b.traits) traits.save(b.traits);
    if (b.values !== undefined) traits.setValues(b.values);
    return traits.state();
  },
  'POST /api/traits/reset': async () => {
    const defaults = Object.fromEntries(Object.entries(traits.TRAITS).map(([k, t]) => [k, t.def]));
    traits.save(defaults);
    return traits.state();
  },

  // ---- deliverable conversion -----------------------------------------------
  // Opus 4.8 restructures the finished work; exporters/ writes the binary file.
  'POST /api/convert': async (req) => {
    const b = await readBody(req);
    const content = String(b.content || '').trim();
    if (!content) throw new Error('There is no work to convert yet — run Execute first.');
    if (!convert.FORMATS[b.format]) throw new Error(`Unsupported format: ${b.format}`);

    const jobId = startJob('convert', async (onProgress) => {
      const r = await convert.convert({ content, format: b.format, brandKitId: b.brandKitId || null, onProgress });
      // Hold the bytes in memory keyed by job id; the browser fetches them next.
      downloads.set(jobId, { buffer: r.buffer, mime: r.mime, filename: r.filename });
      setTimeout(() => downloads.delete(jobId), 15 * 60 * 1000);  // expire after 15 min
      return { filename: r.filename, bytes: r.bytes, model: r.model, brandKit: r.brandKit, structure: r.structure, downloadId: jobId };
    });
    return { jobId };
  },

  // ---- brand kits -----------------------------------------------------------
  // A kit is the brand's real visual identity, scraped from its site and read by
  // Opus. Documents converted against a kit come out looking like the client's,
  // not like a generic export.
  // ---- learning from feedback ----------------------------------------------
  // Rating an output is what makes the system improve on a brand. The lesson
  // extraction is a model call, so it runs as a job rather than blocking the
  // rating — the operator should never wait to say "this was wrong".
  'POST /api/feedback': async (req) => {
    const b = await readBody(req);
    const fb = learning.record({
      turnId: b.turnId ?? null, sessionId: b.sessionId ?? null, mode: b.mode ?? null,
      rating: b.rating, note: b.note, correction: b.correction,
      entities: b.entities || [], skills: b.skills || []
    });

    const jobId = startJob('learn', async (onProgress) => {
      onProgress(30, 'Working out what this teaches');
      const r = await learning.learn(fb.id);
      onProgress(100, r.lessons.length
        ? `Learned ${r.lessons.length} lesson${r.lessons.length === 1 ? '' : 's'}`
        : (r.skipped || 'Nothing durable to learn from this one'));
      return r;
    });
    return { ...fb, jobId };
  },

  // ---- knowledge base -------------------------------------------------------
  // The research pass that runs before the brain thinks. Its model is chosen
  // separately from the four regions because the job is different: breadth and
  // tool-following, not judgement.
  // ---- attachments ----------------------------------------------------------
  // A file the operator attached to a message. It is read to text, then given a
  // comprehension pass, so the regions get both an orientation and the full
  // content to reason over.
  'POST /api/attach': async (req, url) => {
    const name = decodeURIComponent(req.headers['x-filename'] || url.searchParams.get('name') || 'file');
    const sessionId = Number(url.searchParams.get('sessionId')) || null;
    const buffer = await readRaw(req, documents.MAX_BYTES);
    if (!buffer.length) throw new Error('The file was empty.');

    const jobId = startJob('attach', async (onProgress) => {
      onProgress(30, `Reading ${name}`);
      const r = await documents.ingest({ sessionId, name, mime: req.headers['content-type'], buffer });
      onProgress(100, r.readable ? `Read ${name}` : `Could not read ${name}`);
      return r;
    });
    return { jobId };
  },

  'GET /api/attachments': async (req, url) => ({
    attachments: documents.list(Number(url.searchParams.get('sessionId')) || null)
  }),

  'GET /api/attachment': async (req, url) => {
    const a = documents.get(Number(url.searchParams.get('id')));
    if (!a) throw new Error('No such attachment.');
    return a;
  },

  'POST /api/attachment/delete': async (req) => {
    const b = await readBody(req);
    documents.remove(Number(b.id));
    return { ok: true };
  },

  'GET /api/knowledge': async () => ({
    ...knowledge.stats(),
    recent: knowledge.recent(30)
  }),

  'GET /api/knowledge/brief': async (req, url) => {
    const b = knowledge.get(Number(url.searchParams.get('id')));
    if (!b) throw new Error('No such brief.');
    return b;
  },

  'POST /api/knowledge/settings': async (req) => {
    const b = await readBody(req);
    if (b.model !== undefined) knowledge.setModel(b.model);
    if (b.enabled !== undefined) knowledge.setEnabled(!!b.enabled);
    if (b.budget !== undefined) knowledge.setBudget(b.budget);
    return knowledge.stats();
  },

  'POST /api/knowledge/test': async () => {
    const jobId = startJob('kbtest', async () => knowledge.test());
    return { jobId };
  },

  'POST /api/knowledge/clear': async () => {
    knowledge.clear();
    return { ok: true, ...knowledge.stats(), recent: [] };
  },

  // Research a subject on demand, without asking a question of the brain.
  'POST /api/knowledge/build': async (req) => {
    const b = await readBody(req);
    const q = String(b.query || '').trim();
    if (!q) throw new Error('Give something to research.');
    const jobId = startJob('knowledge', async (onProgress) =>
      knowledge.build(q, { onProgress, force: true }));
    return { jobId };
  },

  'GET /api/lessons': async () => ({
    lessons: learning.listLessons(),
    scorecard: learning.scorecard()
  }),

  'POST /api/lessons/delete': async (req) => {
    const b = await readBody(req);
    learning.removeLesson(Number(b.id));
    return { ok: true, lessons: learning.listLessons() };
  },

  'GET /api/scorecard': async () => learning.scorecard(),

  'GET /api/brand/kits': async () => ({ kits: brand.list() }),

  'POST /api/brand/build': async (req) => {
    const b = await readBody(req);
    const url = String(b.url || '').trim();
    if (!url) throw new Error('Give the brand\u2019s website address.');
    const jobId = startJob('brand', async (onProgress) => brand.buildKit(url, onProgress));
    return { jobId };
  },

  'POST /api/brand/delete': async (req) => {
    const b = await readBody(req);
    brand.remove(Number(b.id));
    return { ok: true, kits: brand.list() };
  },

  // ---- skills ---------------------------------------------------------------
  // The operator's own working methods. Selected skills ride into every Execute
  // run as method the Brain is expected to follow, not background reading.
  'GET /api/skills': async () => ({ skills: skills.list(), load: skills.load() }),

  'POST /api/skills/select': async (req) => {
    const b = await readBody(req);
    skills.setSelected(Number(b.id), !!b.selected);
    return { ok: true, skills: skills.list(), load: skills.load() };
  },

  'POST /api/skills/clear': async () => {
    skills.clearSelected();
    return { ok: true, skills: skills.list(), load: skills.load() };
  },

  'POST /api/skills/import': async (req) => {
    const b = await readBody(req);
    const r = skills.importPath(b.path);
    return { ...r, skills: skills.list(), load: skills.load() };
  },

  'POST /api/skills/add': async (req) => {
    const b = await readBody(req);
    const name = skills.addManual(b.name, b.content);
    return { name, skills: skills.list(), load: skills.load() };
  },

  'POST /api/skills/delete': async (req) => {
    const b = await readBody(req);
    skills.remove(Number(b.id));
    return { ok: true, skills: skills.list(), load: skills.load() };
  },

  'GET /api/formats': async () => ({
    formats: Object.entries(convert.FORMATS).map(([id, f]) => ({ id, label: f.label }))
  }),

  // ---- prompt master --------------------------------------------------------
  'GET /api/prompts': async () => {
    const p = cortex.prompts();
    const s = cortex.status();
    const byKey = Object.fromEntries(s.regions.map(r => [r.key, r]));
    // Merge in the model wiring so one page owns everything about a region.
    p.regions = p.regions.map(r => ({ ...r, ...byKey[r.key] }));
    return p;
  },
  // Execute the master brief as a full expert workflow.
  'POST /api/execute': async (req) => {
    const b = await readBody(req);
    const brief = {
      persona: (b.persona ?? '').trim(),
      directive: (b.directive ?? '').trim(),
      task: (b.task ?? '').trim()
    };
    if (!brief.task) throw new Error('Nothing to execute — the task field is empty.');

    // Persist the brief so it survives a reload (fillable once, reusable).
    setSetting('brief_persona', brief.persona);
    setSetting('brief_directive', brief.directive);
    setSetting('brief_task', brief.task);

    let sessionId = b.sessionId;
    if (!sessionId) {
      const info = db.prepare('INSERT INTO sessions(title) VALUES(?)').run('▶ ' + brief.task.slice(0, 58));
      sessionId = Number(info.lastInsertRowid);
    }
    const jobId = startJob('execute', (onProgress) =>
      pipeline.execute({ sessionId, brief, attachments: b.attachments || [], onProgress }));
    return { jobId, sessionId };
  },

  'POST /api/prompts': async (req) => {
    const b = await readBody(req);
    if (b.operator !== undefined) setSetting('operator_persona', b.operator);
    if (b.brief) {
      if (b.brief.persona !== undefined) setSetting('brief_persona', b.brief.persona);
      if (b.brief.directive !== undefined) setSetting('brief_directive', b.brief.directive);
      if (b.brief.task !== undefined) setSetting('brief_task', b.brief.task);
    }
    for (const [key, v] of Object.entries(b.regions || {})) {
      if (!cortex.REGIONS[key]) throw new Error(`unknown region: ${key}`);
      // Empty string clears the override and restores the built-in default.
      if (v.persona !== undefined) setSetting(`persona_${key}`, v.persona);
      if (v.directive !== undefined) setSetting(`directive_${key}`, v.directive);
      if (v.model !== undefined) setSetting(`model_${key}`, String(v.model).trim());
    }
    return { ok: true, prompts: cortex.prompts() };
  },

  // ---- sessions -------------------------------------------------------------
  'GET /api/sessions': async () => db.prepare('SELECT * FROM sessions ORDER BY id DESC LIMIT 100').all(),
  'POST /api/sessions': async (req) => {
    const b = await readBody(req);
    const info = db.prepare('INSERT INTO sessions(title) VALUES(?)').run(b.title || 'New thought');
    return db.prepare('SELECT * FROM sessions WHERE id=?').get(Number(info.lastInsertRowid));
  },
  'GET /api/session': async (req, url) => {
    const id = Number(url.searchParams.get('id'));
    return {
      session: db.prepare('SELECT * FROM sessions WHERE id=?').get(id) || null,
      turns: db.prepare('SELECT * FROM turns WHERE session_id=? ORDER BY id').all(id)
    };
  },
  'POST /api/session/delete': async (req) => {
    const b = await readBody(req);
    db.prepare('DELETE FROM turns WHERE session_id=?').run(b.id);
    db.prepare('DELETE FROM sessions WHERE id=?').run(b.id);
    return { ok: true };
  },

  // ---- thinking -------------------------------------------------------------
  'POST /api/think': async (req) => {
    const b = await readBody(req);
    if (!b.prompt || !String(b.prompt).trim()) throw new Error('prompt required');
    let sessionId = b.sessionId;
    if (!sessionId) {
      const info = db.prepare('INSERT INTO sessions(title) VALUES(?)').run(String(b.prompt).slice(0, 60));
      sessionId = Number(info.lastInsertRowid);
    }
    const jobId = startJob('think', (onProgress) =>
      pipeline.think({ sessionId, prompt: b.prompt, mode: b.mode || 'auto',
                       attachments: b.attachments || [], onProgress }));
    return { jobId, sessionId, mode: b.mode === 'auto' || !b.mode ? pipeline.classify(b.prompt) : b.mode };
  },
  'GET /api/job': async (req, url) => {
    const j = jobs[url.searchParams.get('id')];
    if (!j) throw new Error('unknown job');
    return j;
  },

  // ---- memory ---------------------------------------------------------------
  'GET /api/memory': async (req, url) => {
    const kind = url.searchParams.get('kind');
    const q = (url.searchParams.get('q') || '').trim();
    if (q) return (await memory.recallHybrid(q, { limit: 40 })).map(m => ({ ...m, strength_now: Number(m.strength_now.toFixed(3)), score: Number(m.score.toFixed(3)) }));
    const rows = kind && kind !== 'all'
      ? db.prepare('SELECT * FROM memories WHERE kind=? ORDER BY id DESC LIMIT 300').all(kind)
      : db.prepare('SELECT * FROM memories ORDER BY id DESC LIMIT 300').all();
    return rows.map(m => ({ ...m, strength_now: Number(memory.effectiveStrength(m).toFixed(3)) }));
  },
  'POST /api/memory': async (req) => {
    const b = await readBody(req);
    const id = memory.encode({
      kind: b.kind || 'semantic', content: b.content, tags: b.tags || [],
      importance: b.importance ?? 0.7, origin: 'user'
    });
    return { ok: true, id };
  },
  'POST /api/memory/delete': async (req) => {
    const b = await readBody(req);
    db.prepare('DELETE FROM memories WHERE id=?').run(b.id);
    pinecone.remove([b.id]).catch(() => {});   // keep the index in step with the DB
    return { ok: true };
  },
  'POST /api/memory/consolidate': async () => {
    const jobId = startJob('consolidate', async () => memory.consolidate({}));
    return { jobId };
  },

  // ---- Pinecone (semantic memory backend) -----------------------------------
  'GET /api/pinecone': async () => ({ ...pinecone.settings(), memories: memory.stats() }),
  'POST /api/pinecone': async (req) => {
    const b = await readBody(req);
    return pinecone.save(b);
  },
  'POST /api/pinecone/test': async () => {
    const jobId = startJob('pineconeTest', async () => pinecone.test());
    return { jobId };
  },
  'POST /api/pinecone/sync': async () => {
    // Backfill can be thousands of upserts; run it as a job so the UI can poll.
    const jobId = startJob('pineconeSync', async () => memory.syncToPinecone());
    return { jobId };
  },

  // ---- companion scraper (Scrapy + Playwright deep crawl) -------------------
  'GET /api/scraper': async () => ({ ...crawl.settings(), health: await crawl.available({ fresh: true }) }),
  'POST /api/scraper': async (req) => crawl.save(await readBody(req)),
  'POST /api/scraper/test': async (req) => {
    const b = await readBody(req);
    const jobId = startJob('scraperTest', async () => {
      const health = await crawl.available({ fresh: true });
      if (!health.ok) return { ok: false, error: `Service not reachable: ${health.reason}. Run scraper/service.sh setup then start.` };
      const url = (b.url || 'https://example.com').trim();
      const page = await crawl.scrape(url);
      return { ok: !page.error, health, url: page.url || url,
               title: page.title, chars: page.chars || (page.text || '').length,
               error: page.error || null };
    });
    return { jobId };
  },

  // ---- learned router (embedding request→tier classification) ---------------
  'GET /api/router': async () => router.stats(),

  // ---- fast path (System-1 semantic cache) ----------------------------------
  'GET /api/fastpath': async () => fastpath.stats(),
  'POST /api/fastpath': async (req) => {
    const b = await readBody(req);
    if (b.enabled !== undefined) setSetting('fastpath_enabled', b.enabled ? '1' : '0');
    if (b.threshold !== undefined) {
      const v = Math.max(0.5, Math.min(0.99, Number(b.threshold) || 0.86));
      setSetting('fastcache_threshold', String(v));
    }
    if (b.ttl_h !== undefined) setSetting('fastcache_ttl_h', String(Math.max(1, Number(b.ttl_h) || 72)));
    return fastpath.stats();
  },
  'POST /api/fastpath/clear': async () => {
    const ids = db.prepare('SELECT id FROM fastcache').all().map(r => r.id);
    db.prepare('DELETE FROM fastcache').run();
    if (ids.length) pinecone.cacheRemove(ids).catch(() => {});
    return { ok: true, cleared: ids.length };
  },
  'POST /api/memory/prune': async () => memory.prune(),
  'GET /api/memory/stats': async () => memory.stats(),

  // ---- identity -------------------------------------------------------------
  'GET /api/identity': async () => memory.identity(),
  'POST /api/identity': async (req) => {
    const b = await readBody(req);
    if (!b.content) throw new Error('content required');
    db.prepare('INSERT INTO identity(label, content) VALUES(?,?)').run(b.label || 'directive', b.content);
    return { ok: true };
  },
  'POST /api/identity/delete': async (req) => {
    const b = await readBody(req);
    db.prepare('DELETE FROM identity WHERE id=?').run(b.id);
    return { ok: true };
  }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const key = `${req.method} ${url.pathname}`;

  if (routes[key]) {
    try { json(res, 200, await routes[key](req, url)); }
    catch (e) { json(res, 400, { error: e.message }); }
    return;
  }

  // Download a converted deliverable.
  if (url.pathname === '/api/download') {
    const d = downloads.get(url.searchParams.get('id'));
    if (!d) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('That download has expired — convert again.'); }
    res.writeHead(200, {
      'Content-Type': d.mime,
      'Content-Length': d.buffer.length,
      'Content-Disposition': `attachment; filename="${d.filename}"`
    });
    return res.end(d.buffer);
  }

  // OAuth redirect target. The vendor sends the browser here with ?code&state.
  if (url.pathname === '/oauth/callback') {
    const page = (title, body, ok) => `<!doctype html><meta charset="utf-8">
      <title>${title}</title>
      <style>
        body{background:#0b0d10;color:#e8ebef;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
             display:grid;place-items:center;height:100vh;margin:0;text-align:center;padding:24px}
        .c{max-width:460px}
        h1{font-size:19px;margin:0 0 10px;color:${ok ? '#4ade80' : '#f87171'}}
        p{color:#98a2b0;font-size:13.5px;margin:0 0 18px}
        code{background:#171b21;padding:2px 6px;border-radius:4px;font-size:12px;word-break:break-all}
      </style>
      <div class="c"><h1>${title}</h1><p>${body}</p></div>
      <script>setTimeout(()=>window.close(),${ok ? 2500 : 12000})</script>`;

    const err = url.searchParams.get('error');
    if (err) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(page('Authorization declined', `The provider returned: <code>${err}</code>. You can close this window and try again.`, false));
    }
    try {
      const r = await oauth.complete(url.searchParams.get('code'), url.searchParams.get('state'));
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(page('Connected', `<b>${r.name}</b> is authorized. Return to The Brain and press Test to discover its tools.`, true));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(page('Authorization failed', `<code>${String(e.message).replace(/</g, '&lt;')}</code>`, false));
    }
  }

  // static — from ./public in dev, from the embedded asset table when packaged
  const file = url.pathname === '/' ? '/index.html' : url.pathname;
  const safe = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  const data = paths.readStatic(safe);
  if (!data) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(safe)] || 'application/octet-stream' });
  res.end(data);
});

// Packaged builds are launched by double-click, so there is no terminal to read
// a URL from — open the browser for the user.
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? 'cmd'
            : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try { require('child_process').spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); }
  catch { /* headless or restricted — the console URL is the fallback */ }
}

// First launch pulls in any SKILL.md files already on disk, so the Skills
// section has the operator's real methods in it rather than being empty.
try { skills.seed(); } catch (e) { console.error('  Skill seed skipped:', e.message); }

server.listen(PORT, () => {
  const s = cortex.status();
  console.log(`\n  The Brain — http://localhost:${PORT}\n`);
  if (paths.isPackaged) {
    console.log(`  Data directory: ${paths.dataDir()}`);
    openBrowser(`http://localhost:${PORT}`);
  }
  console.log(`  Anthropic (prefrontal):  ${s.anthropic ? 'connected' : 'NOT configured'}`);
  console.log(`  OpenRouter (other regions): ${s.openrouter ? 'connected' : 'NOT configured'}`);
  const m = memory.stats();
  console.log(`  Memory: ${m.semantic} semantic · ${m.procedural} procedural · ${m.episodic} episodic (${m.pending} awaiting consolidation)\n`);
});
