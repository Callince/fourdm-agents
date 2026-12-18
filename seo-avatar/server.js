// SEO Avatar — backend server. Zero external dependencies (Node 22.5+).
// Serves the SPA from /public and exposes the REST API + async agent jobs.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { db, getSetting, setSetting } = require('./db');
const discovery = require('./agents/discovery');
const selection = require('./agents/selection');
const clustering = require('./agents/clustering');
const narrativesAgent = require('./agents/narratives');
const contentAgent = require('./agents/content');
const dfs = require('./agents/dataforseo');
const claude = require('./agents/claude');

const PORT = process.env.PORT || 4780;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ---- async agent job registry ----------------------------------------------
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

// An identical job already running for the same project — a second tab, a reload-then-click,
// or another admin on the same project — would otherwise start a fully independent run alongside
// it, racing on the same DB rows (discover's job deletes then re-inserts keywords) and doubling
// real API/LLM spend. Route handlers check this before calling startJob.
function activeJob(kind, projectId) {
  for (const id in jobs) {
    const j = jobs[id];
    if (!j.done && j.kind === kind && j.project_id === projectId) return id;
  }
  return null;
}

// ---- helpers ----------------------------------------------------------------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', d => { data += d; if (data.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
});
const getProject = id => db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
const getKeywords = (pid, where = '') =>
  db.prepare(`SELECT * FROM keywords WHERE project_id = ? AND deleted = 0 ${where} ORDER BY search_volume DESC`).all(pid);

// ---- API routes --------------------------------------------------------------
const routes = {
  'GET /api/health': async () => ({ ok: true, dataforseo: dfs.hasCredentials() ? 'connected' : 'demo mode', claude: claude.hasKey() ? 'connected' : 'no API key' }),

  'GET /api/settings': async () => ({
    dfs_configured: dfs.hasCredentials(),
    claude_configured: claude.hasKey(),
    anthropic_model: await claude.getModel(),
    project_brain: getSetting('project_brain') || '',
    brain_chars: (await claude.getBrain()).length
  }),
  // Keys are env-only (.env): DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (or DATAFORSEO_API_KEY) / ANTHROPIC_API_KEY.
  'POST /api/settings': async (req) => {
    const b = await readBody(req);
    if (b.anthropic_model !== undefined) setSetting('anthropic_model', b.anthropic_model);
    if (b.project_brain !== undefined) setSetting('project_brain', b.project_brain);
    return { ok: true, dfs_configured: dfs.hasCredentials(), claude_configured: claude.hasKey(), model: await claude.getModel(), brain_chars: (await claude.getBrain()).length };
  },

  // ---- Project Brain documents (project_id NULL = shared base every project inherits) ----
  'GET /api/brain': async (req, id, q) => {
    const pid = q.get('project_id') ? Number(q.get('project_id')) : null;
    const rows = pid
      ? db.prepare('SELECT id,project_id,name,chars,created_at FROM brain_docs WHERE project_id IS NULL OR project_id = ? ORDER BY project_id IS NOT NULL, id').all(pid)
      : db.prepare('SELECT id,project_id,name,chars,created_at FROM brain_docs WHERE project_id IS NULL ORDER BY id').all();
    return {
      docs: rows.map(r => ({ ...r, scope: r.project_id == null ? 'shared' : 'project' })),
      total_chars: (await claude.getBrain(pid)).length,   // what the agents see, after layering and the 60k cap
      pasted: getSetting('project_brain') || ''
    };
  },
  'DELETE /api/brain': async (req) => {
    const b = await readBody(req);
    if (!b.id) throw new Error('Document id required');
    db.prepare('DELETE FROM brain_docs WHERE id = ?').run(b.id);
    return { ok: true };
  },
  // multipart/form-data; parsed with the built-in fetch Request. Only the extracted text is stored.
  'POST /api/brain/upload': async (req) => {
    if (Number(req.headers['content-length'] || 0) > 20 * 1048576) throw new Error('File is over 20 MB — split it or paste the text instead.');
    const form = await new Request('http://local/', { method: 'POST', headers: req.headers, body: Readable.toWeb(req), duplex: 'half' }).formData();
    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') throw new Error('No file provided');
    const raw = form.get('project_id');
    const projectId = raw && raw !== 'shared' ? Number(raw) : null;
    const name = String(file.name || 'document'), lower = name.toLowerCase();
    const buf = Buffer.from(await file.arrayBuffer());
    let text = '';
    if (/\.(docx|pptx|xlsx)$/.test(lower)) text = claude.officeText(buf, lower);
    else if (/\.(txt|md|markdown|csv|tsv|json|html?|xml|log|rtf)$/.test(lower)) text = buf.toString('utf8').trim();
    else throw new Error(`Unsupported file type: ${name}. Use .docx, .pptx, .xlsx, .txt, .md, .csv, .json, .html or .xml. (PDFs are not supported — paste the text.)`);
    if (!text || text.length < 20) throw new Error(`No readable text found in "${name}". If it is a scanned or image-only document, paste the text instead.`);
    const r = db.prepare('INSERT INTO brain_docs(project_id,name,text,chars) VALUES(?,?,?,?)').run(projectId, name, text, text.length);
    return { id: Number(r.lastInsertRowid), name, chars: text.length, scope: projectId == null ? 'shared' : 'project', total_chars: (await claude.getBrain(projectId)).length };
  },

  'POST /api/projects': async (req) => {
    const b = await readBody(req);
    for (const f of ['brand', 'category', 'url', 'country', 'keyword_target', 'objective'])
      if (!b[f] || !String(b[f]).trim()) throw new Error(`Missing field: ${f}`);
    const comps = (b.competitors || []).map(c => String(c).trim()).filter(Boolean);
    const r = db.prepare(`INSERT INTO projects(brand,category,url,competitors,country,keyword_target,objective)
                          VALUES(?,?,?,?,?,?,?)`)
      .run(b.brand.trim(), b.category.trim(), b.url.trim(), JSON.stringify(comps), b.country.trim(), b.keyword_target.trim(), b.objective.trim());
    return { id: Number(r.lastInsertRowid) };
  },
  'GET /api/projects': async () => db.prepare('SELECT * FROM projects ORDER BY id DESC LIMIT 20').all(),

  'POST /api/projects/:id/discover': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const already = activeJob('discover', id);
    if (already) return { job: already };
    const jobId = startJob('discover', async (progress) => {
      // Discover first: a failed live run (bad key, no credit) throws and leaves the old keywords in place.
      const { rows, mode } = await discovery.run(project, progress);
      db.prepare('DELETE FROM keywords WHERE project_id = ?').run(id);
      const ins = db.prepare(`INSERT INTO keywords(project_id,keyword,type,search_volume,difficulty,cpc,intent,brand_rank,competitor_rank,battleground,optimization,source)
                              VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const r of rows) ins.run(id, r.keyword, r.type, r.search_volume, r.difficulty, r.cpc, r.intent, r.brand_rank ?? null,
                                    r.competitor_rank ?? null, r.battleground ?? null, r.optimization, r.source || 'demo');
      db.prepare("UPDATE projects SET stage = 'discovery' WHERE id = ?").run(id);
      return { count: rows.length, mode };
    }, { project_id: id });
    return { job: jobId };
  },

  'GET /api/projects/:id/keywords': async (req, id, q) => {
    let where = '';
    if (q.get('selected') === '1') where = 'AND selected = 1';
    return getKeywords(id, where);
  },
  'POST /api/projects/:id/keywords': async (req, id) => {
    const b = await readBody(req);
    if (!b.keyword?.trim()) throw new Error('Keyword required');
    const r = db.prepare(`INSERT INTO keywords(project_id,keyword,type,search_volume,difficulty,intent,optimization,source,selected)
                          VALUES(?,?,?,?,?,?,?, 'manual', ?)`)
      .run(id, b.keyword.trim().toLowerCase(), b.type || 'secondary', b.search_volume || 0, b.difficulty || 0,
           b.intent || 'informational', 'Not optimized', b.selected ? 1 : 0);
    return db.prepare('SELECT * FROM keywords WHERE id = ?').get(Number(r.lastInsertRowid));
  },

  'POST /api/projects/:id/select': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const keywords = getKeywords(id);
    const already = activeJob('select', id);
    if (already) return { job: already };
    const jobId = startJob('select', async (progress) => {
      const { selectedIds, profiles } = await selection.run(project, keywords, progress);
      const chosen = new Set(selectedIds);
      const upd = db.prepare('UPDATE keywords SET selected = ?, selection_score = ?, selection_reason = ? WHERE id = ?');
      for (const k of keywords) {
        const keep = chosen.has(k.id) || k.source === 'manual' && k.selected;
        upd.run(keep ? 1 : 0, k.selection_score, k.selection_reason, k.id);
      }
      db.prepare("UPDATE projects SET stage = 'selection' WHERE id = ?").run(id);
      return { selected: selectedIds.length, total: keywords.length, profiles };
    }, { project_id: id });
    return { job: jobId };
  },

  'POST /api/projects/:id/cluster': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const keywords = getKeywords(id, 'AND selected = 1');
    if (!keywords.length) throw new Error('No selected keywords to cluster');
    const already = activeJob('cluster', id);
    if (already) return { job: already };
    const jobId = startJob('cluster', async (progress) => {
      db.prepare('DELETE FROM clusters WHERE project_id = ?').run(id);
      db.prepare('UPDATE keywords SET cluster_id = NULL WHERE project_id = ?').run(id);
      const clusters = await clustering.run(project, keywords, progress);
      const ins = db.prepare(`INSERT INTO clusters(project_id,name,logic,reasoning,total_volume,est_traffic,sov_target_traffic,sov_plan)
                              VALUES(?,?,?,?,?,?,?,?)`);
      const updKw = db.prepare('UPDATE keywords SET cluster_id = ? WHERE id = ?');
      for (const c of clusters) {
        const r = ins.run(id, c.name, c.logic, c.reasoning, c.total_volume, c.est_traffic, c.sov_target_traffic, c.sov_plan);
        for (const m of c.members) updKw.run(Number(r.lastInsertRowid), m.id);
      }
      db.prepare("UPDATE projects SET stage = 'clusters' WHERE id = ?").run(id);
      return { clusters: clusters.length };
    }, { project_id: id });
    return { job: jobId };
  },
  'GET /api/projects/:id/clusters': async (req, id) => {
    const clusters = db.prepare('SELECT * FROM clusters WHERE project_id = ? ORDER BY total_volume DESC').all(id);
    for (const c of clusters)
      c.keywords = db.prepare('SELECT * FROM keywords WHERE cluster_id = ? AND deleted = 0 ORDER BY search_volume DESC').all(c.id);
    return clusters;
  },

  'POST /api/projects/:id/narratives': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const clusters = db.prepare('SELECT * FROM clusters WHERE project_id = ? ORDER BY total_volume DESC').all(id);
    if (!clusters.length) throw new Error('No clusters — run clustering first');
    for (const c of clusters)
      c.members = db.prepare('SELECT * FROM keywords WHERE cluster_id = ? AND deleted = 0 ORDER BY search_volume DESC').all(c.id);
    const already = activeJob('narratives', id);
    if (already) return { job: already };
    const jobId = startJob('narratives', async (progress) => {
      db.prepare('DELETE FROM narratives WHERE project_id = ?').run(id);
      const rows = await narrativesAgent.run(project, clusters.filter(c => c.members.length), progress);
      const ins = db.prepare('INSERT INTO narratives(project_id,cluster_id,data) VALUES(?,?,?)');
      for (const n of rows) ins.run(id, n.cluster_id, JSON.stringify(n.data));
      db.prepare("UPDATE projects SET stage = 'narratives' WHERE id = ?").run(id);
      return { narratives: rows.length };
    }, { project_id: id });
    return { job: jobId };
  },
  'GET /api/projects/:id/narratives': async (req, id) => {
    const rows = db.prepare('SELECT n.*, c.name AS cluster_name, c.total_volume FROM narratives n LEFT JOIN clusters c ON c.id = n.cluster_id WHERE n.project_id = ?').all(id);
    return rows.map(r => ({ ...r, data: JSON.parse(r.data) }));
  },

  // ---- Screen 7: AI-suggested content plan ---------------------------------
  'GET /api/projects/:id/contentplan': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const clusters = db.prepare('SELECT * FROM clusters WHERE project_id = ? ORDER BY total_volume DESC').all(id);
    const narratives = db.prepare('SELECT * FROM narratives WHERE project_id = ?').all(id)
      .map(r => ({ ...r, data: JSON.parse(r.data) }));
    if (!narratives.length) throw new Error('Run narratives first');
    const keywords = getKeywords(id, 'AND selected = 1');
    const last = db.prepare('SELECT items FROM content_requests WHERE project_id = ? ORDER BY id DESC LIMIT 1').get(id);
    return {
      plan: contentAgent.plan(project, clusters, narratives, keywords),
      lastRequest: last ? JSON.parse(last.items) : null
    };
  },

  // ---- Screen 7 submit: trigger the content-writing sub-agents -------------
  'POST /api/projects/:id/write': async (req, id) => {
    const project = getProject(id);
    if (!project) throw new Error('Project not found');
    const b = await readBody(req);
    const items = (b.items || []).filter(i => i && i.agent);
    if (!items.length) throw new Error('Select at least one content type to write');
    db.prepare('INSERT INTO content_requests(project_id, items) VALUES(?,?)').run(id, JSON.stringify(items));
    const data = {
      keywords: getKeywords(id, 'AND selected = 1'),
      clusters: db.prepare('SELECT * FROM clusters WHERE project_id = ? ORDER BY total_volume DESC').all(id),
      narratives: db.prepare('SELECT * FROM narratives WHERE project_id = ?').all(id).map(r => ({ ...r, data: JSON.parse(r.data) })),
      live: false
    };
    const already = activeJob('write', id);
    if (already) return { job: already };
    const jobId = startJob('write', async (progress) => {
      const outputs = await contentAgent.run(project, items, data, progress);
      const ins = db.prepare(`INSERT INTO content_outputs(project_id,cluster_id,agent,content_type,title,format,filename,words,summary)
                              VALUES(?,?,?,?,?,?,?,?,?)`);
      for (const o of outputs)
        ins.run(id, o.cluster_id, o.agent, o.content_type, o.title, o.format, o.filename, o.words, o.summary);
      db.prepare("UPDATE projects SET stage = 'content' WHERE id = ?").run(id);
      return { files: outputs.length };
    }, { project_id: id });
    return { job: jobId };
  },

  'GET /api/projects/:id/outputs': async (req, id) => {
    return db.prepare(`SELECT o.*, c.name AS cluster_name FROM content_outputs o
                       LEFT JOIN clusters c ON c.id = o.cluster_id
                       WHERE o.project_id = ? ORDER BY o.id DESC`).all(id);
  }
};

const kwRoutes = {
  'PUT': async (req, kid) => {
    const b = await readBody(req);
    const fields = ['keyword', 'type', 'search_volume', 'difficulty', 'intent', 'selected', 'optimization'];
    for (const f of fields) if (b[f] !== undefined)
      db.prepare(`UPDATE keywords SET ${f} = ? WHERE id = ?`).run(b[f], kid);
    return db.prepare('SELECT * FROM keywords WHERE id = ?').get(kid);
  },
  'DELETE': async (req, kid) => {
    db.prepare('UPDATE keywords SET deleted = 1 WHERE id = ?').run(kid);
    return { ok: true };
  }
};

// ---- server ------------------------------------------------------------------
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    if (p.startsWith('/api/jobs/')) {
      const job = jobs[p.split('/')[3]];
      return json(res, job ? 200 : 404, job || { error: 'Job not found' });
    }
    let m = p.match(/^\/api\/keywords\/(\d+)$/);
    if (m && kwRoutes[req.method]) return json(res, 200, await kwRoutes[req.method](req, Number(m[1])));

    m = p.match(/^\/api\/outputs\/(\d+)\/download$/);
    if (m && req.method === 'GET') {
      const row = db.prepare('SELECT * FROM content_outputs WHERE id = ?').get(Number(m[1]));
      if (!row) return json(res, 404, { error: 'File not found' });
      const file = path.join(contentAgent.OUT_DIR, String(row.project_id), row.filename);
      if (!file.startsWith(contentAgent.OUT_DIR) || !fs.existsSync(file)) return json(res, 404, { error: 'File missing on disk' });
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

    m = p.match(/^\/api\/projects\/(\d+)(\/[a-z]+)?$/);
    if (m) {
      const key = `${req.method} /api/projects/:id${m[2] || ''}`;
      if (routes[key]) return json(res, 200, await routes[key](req, Number(m[1]), url.searchParams));
      if (!m[2] && req.method === 'GET') {
        const proj = getProject(Number(m[1]));
        return json(res, proj ? 200 : 404, proj || { error: 'Not found' });
      }
    }
    const key = `${req.method} ${p}`;
    if (routes[key]) return json(res, 200, await routes[key](req, null, url.searchParams));

    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

    // static SPA
    let file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    json(res, 400, { error: err.message });
  }
}).listen(PORT, () => console.log(`SEO Avatar running at http://localhost:${PORT}  |  DataForSEO: ${dfs.hasCredentials() ? 'connected' : 'demo mode'}  |  Claude: ${claude.hasKey() ? 'connected' : 'built-in engine'}`));
