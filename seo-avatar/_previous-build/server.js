// SEO Avatar — application server (zero-dependency: Node built-ins only)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const db = require('./lib/db');
const { runPipeline, hasDataForSeo, hasAnthropic, hasAhrefs } = require('./lib/agents');

const PORT = process.env.PORT || 4780;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

function send(res, code, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const SECRET_KEYS = ['dataforseo_password', 'anthropic_api_key', 'ahrefs_api_key'];

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    // ---------- API ----------
    if (p.startsWith('/api/')) {
      if (p === '/api/status' && req.method === 'GET') {
        return send(res, 200, { dataforseo: hasDataForSeo(), anthropic: hasAnthropic(), ahrefs: hasAhrefs() });
      }
      if (p === '/api/settings' && req.method === 'GET') {
        const s = db.getSettings();
        // never echo secrets back; report presence only
        for (const k of SECRET_KEYS) if (s[k]) s[k] = '__saved__';
        return send(res, 200, s);
      }
      if (p === '/api/settings' && req.method === 'POST') {
        const body = await readBody(req);
        for (const k of SECRET_KEYS) if (body[k] === '__saved__') delete body[k]; // untouched secret
        db.saveSettings(body);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/projects' && req.method === 'GET') {
        return send(res, 200, db.listProjects());
      }
      if (p === '/api/projects' && req.method === 'POST') {
        const b = await readBody(req);
        const errors = [];
        if (!b.brand?.trim()) errors.push('Brand is required');
        if (!b.category?.trim()) errors.push('Brand category is required');
        if (!b.url?.trim()) errors.push('Brand URL is required');
        if (!Array.isArray(b.competitors) || b.competitors.filter(c => c.trim()).length < 6) errors.push('Minimum 6 competitors required');
        if (!b.country?.location_code) errors.push('Country is required');
        if (!Array.isArray(b.keywords) || !b.keywords.filter(k => k.trim()).length) errors.push('At least one target keyword is required');
        if (!b.objective?.trim()) errors.push('Campaign objective is required');
        if (errors.length) return send(res, 400, { errors });
        const projectId = db.createProject({
          brand: b.brand.trim(), category: b.category.trim(), url: b.url.trim(),
          competitors: b.competitors.map(c => c.trim()).filter(Boolean),
          country: b.country,
          keywords: b.keywords.map(k => k.trim()).filter(Boolean),
          objective: b.objective.trim()
        });
        const runId = await runPipeline(projectId);
        return send(res, 200, { projectId, runId });
      }
      const runMatch = p.match(/^\/api\/runs\/(\d+)$/);
      if (runMatch && req.method === 'GET') {
        const run = db.getRun(Number(runMatch[1]));
        return run ? send(res, 200, run) : send(res, 404, { error: 'Run not found' });
      }
      const projMatch = p.match(/^\/api\/projects\/(\d+)$/);
      if (projMatch && req.method === 'DELETE') {
        db.deleteProject(Number(projMatch[1]));
        return send(res, 200, { ok: true });
      }
      const rerunMatch = p.match(/^\/api\/projects\/(\d+)\/rerun$/);
      if (rerunMatch && req.method === 'POST') {
        const runId = await runPipeline(Number(rerunMatch[1]));
        return send(res, 200, { runId });
      }
      return send(res, 404, { error: 'Not found' });
    }

    // ---------- static ----------
    let file = p === '/' ? '/index.html' : p;
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      return fs.createReadStream(full).pipe(res);
    }
    // SPA fallback
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return fs.createReadStream(path.join(PUBLIC_DIR, 'index.html')).pipe(res);
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => console.log(`SEO Avatar running → http://localhost:${PORT}`));
