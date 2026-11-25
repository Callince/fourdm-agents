// Drives the hub's orchestrator against stand-in apps that speak the same HTTP
// contract as the real ones, so the run logic is tested without spending on a
// real agent run.   node test/onboard.test.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.ONBOARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-test-'));
const T = require('../onboard/tools');
const hub = require('../onboard/hub');

const body = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { const b = Buffer.concat(c); try { r(JSON.parse(b.toString() || '{}')); } catch { r(b); } }); });
const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

// --- stand-in "team" app: 3 agents; the second comes back degraded once ------
function teamApp(log) {
  const st = { project: null, jobs: {}, runs: {}, seq: 0, tries: {}, uploads: [], runId: 0 };
  const AG = [{ n: 1, key: 'form', name: 'Form' }, { n: 2, key: 'alpha', name: 'Alpha' }, { n: 3, key: 'beta', name: 'Beta' }, { n: 4, key: 'gamma', name: 'Gamma' }];
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, M = req.method; let m;
    if (p === '/api/health') return J(res, 200, { ok: true, openrouter: 'connected', data: { windsor: true } });
    if (p === '/api/pipeline') return J(res, 200, AG);
    if (p === '/api/projects' && M === 'POST') { st.project = { id: 7, ...(await body(req)) }; log.push('create'); return J(res, 200, st.project); }
    if ((m = p.match(/^\/api\/projects\/7$/))) { if (M === 'PUT') { st.project = { id: 7, ...(await body(req)) }; log.push('put'); } return st.project ? J(res, 200, st.project) : J(res, 400, { error: 'Brief not found' }); }
    if (p === '/api/projects/7/chain') return J(res, 200, { alpha: { enabled: true }, beta: { enabled: true }, gamma: { enabled: true } });
    if (p === '/api/projects/7/context' && M === 'GET') return J(res, 200, st.uploads);
    if (p === '/api/projects/7/context' && M === 'POST') { const b = await body(req); const f = { filename: u.searchParams.get('name'), bytes: b.length, chars: b.length }; st.uploads.push(f); return J(res, 200, f); }
    if ((m = p.match(/^\/api\/projects\/7\/run\/([a-z_]+)$/)) && M === 'POST') {
      const k = m[1]; st.tries[k] = (st.tries[k] || 0) + 1; log.push(`run:${k}:${u.searchParams.get('fresh') ? 'fresh' : 'normal'}`);
      const mode = k === 'beta' && st.tries[k] === 1 ? 'degraded' : 'live';
      const id = `job_${++st.seq}_run_${k}`;
      st.runs[k] = { id: ++st.runId, agent: k, mode, status: 'done', summary: `${k} ${mode}` };
      st.jobs[id] = { id, done: true, error: null, progress: 100, message: 'done', result: { runId: st.runId, agent: k, mode, summary: `${k} ${mode}` } };
      return J(res, 200, { job: id });
    }
    if (p === '/api/projects/7/runs') return J(res, 200, Object.values(st.runs));
    if ((m = p.match(/^\/api\/projects\/7\/runs\/([a-z_]+)$/))) return J(res, 200, { agent: m[1], mode: 'live', summary: 's', data: { sections: m[1] === 'gamma' ? [{ heading: '⚠ SOME CONNECTORS RETURNED NO DATA', bullets: ['Windsor.ai: NO connected account matches X'] }, { heading: 'Body', text: 'ok' }] : [{ heading: 'Body', text: 'ok' }] } });
    if (p === '/api/projects/7/export' && M === 'POST') { const b = await body(req); const id = `job_${++st.seq}_export`; st.jobs[id] = { id, done: true, error: null, result: { id: 3, filename: `X.${b.format}`, format: b.format, bytes: 5 } }; return J(res, 200, { job: id }); }
    if ((m = p.match(/^\/api\/jobs\/(\w+)$/))) return st.jobs[m[1]] ? J(res, 200, st.jobs[m[1]]) : J(res, 404, { error: 'Job not found' });
    if (p === '/api/outputs/3/download') { res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="X.pdf"' }); return res.end('HELLO'); }
    J(res, 404, { error: 'nf ' + p });
  });
}

// --- stand-in "audit" app: finishes on the third poll ------------------------
function auditApp(log) {
  let polls = 0;
  return http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname, M = req.method;
    if (p === '/api/state') return J(res, 200, { available: { windsor: true, openrouter: true }, running: [] });
    if (p === '/api/health') return J(res, 200, { ok: true, running: [] });
    if (p === '/api/deploy' && M === 'POST') { log.push(['deploy', await body(req)]); return J(res, 200, { run_id: 42, project_id: 9 }); }
    if (p === '/api/runs/42') {
      polls++; const done = polls >= 3;
      return J(res, 200, { run: { id: 42, status: done ? 'done' : 'running', stage: 'collect', error: null }, running: !done,
        stages: (done ? T.STAGES : ['resolve']).map(s => ({ stage: s, ms: 1000 })), log: [{ msg: 'working' }],
        dashboard: done ? { health: 70, scores: { technical: 80 }, severity: { high: 2 }, topFindings: [{ title: 'F', severity: 'high', audit: 'technical', affected: 3 }], measurement: { search_console: false, ga4: true, not_measured: ['real clicks'] } } : null,
        exports: done ? [{ id: 5, format: 'pdf', file: 'r.pdf', bytes: 9, folder: '/tmp/x' }] : [] });
    }
    J(res, 404, { error: 'nf ' + p });
  });
}

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const hubSrv = http.createServer((req, res) => hub.handle(req, res, new URL(req.url, 'http://localhost')));
const H = async (port, method, p, b) => { const r = await fetch(`http://127.0.0.1:${port}/api/onboard${p}`, { method, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null), res: r }; };
const waitRun = async (port, id) => { for (let i = 0; i < 80; i++) { const r = (await H(port, 'GET', `/runs/${id}`)).json; if (!['queued', 'running'].includes(r.status)) return r; await new Promise(x => setTimeout(x, 500)); } throw new Error('run did not finish'); };

(async () => {
  const tlog = [], alog = [];
  const tp = await listen(teamApp(tlog)), ap = await listen(auditApp(alog)), hp = await listen(hubSrv);
  T.byKey('performance').port = tp; T.byKey('seoplus').port = ap;
  for (const t of T.TOOLS) if (!['performance', 'seoplus'].includes(t.key)) t.port = 1;      // everything else: unreachable
  hub.setEnsureUp(async () => true);

  // a brief with a gap: required fields missing → implement refused
  let c = (await H(hp, 'POST', '/clients', { tools: ['performance', 'seoplus'], fields: { brand: 'Acme' } })).json;
  let rd = (await H(hp, 'GET', `/clients/${c.id}/readiness`)).json;
  assert(rd.every(r => r.blocked), 'missing required fields must block');
  assert.strictEqual((await H(hp, 'POST', `/clients/${c.id}/implement`)).status, 409);

  // filled, but no accounts connected → needs explicit confirmation, still refused
  const fields = { brand: 'Acme', url: 'acme.com', category: 'widgets', geography: 'India', objective: 'grow', budget: '1 lakh', competitors: 'Bolt | bolt.com\nzeta.in', keywords: 'widgets, best widgets', output_format: 'pdf', seo_period: 'last30' };
  await H(hp, 'PUT', `/clients/${c.id}`, { tools: ['performance', 'seoplus'], fields });
  rd = (await H(hp, 'GET', `/clients/${c.id}/readiness`)).json;
  assert(rd.every(r => !r.blocked && r.needsAck && !r.ready), 'unconnected essential sources need confirmation');
  assert.strictEqual((await H(hp, 'POST', `/clients/${c.id}/implement`)).status, 409);

  // accounts chosen → ready with no confirmation
  const sources = { windsor: { facebook: [{ id: '111', name: 'Acme Ads' }], googleanalytics4: [{ id: '222', name: 'Acme GA4' }], searchconsole: [{ id: 'https://acme.com/', name: 'https://acme.com/' }] } };
  await H(hp, 'PUT', `/clients/${c.id}`, { tools: ['performance', 'seoplus'], fields, sources });
  rd = (await H(hp, 'GET', `/clients/${c.id}/readiness`)).json;
  assert(rd.every(r => r.ready), 'ready once accounts are chosen: ' + JSON.stringify(rd.map(r => r.checks.filter(x => !x.ok))));

  const up = await fetch(`http://127.0.0.1:${hp}/api/onboard/clients/${c.id}/files?name=ads.csv&kind=data`, { method: 'POST', body: 'a,b\n1,2\n' });
  assert.strictEqual(up.status, 200);

  const go = (await H(hp, 'POST', `/clients/${c.id}/implement`)).json;
  assert.strictEqual(go.runs.length, 2);
  const [perf, seo] = await Promise.all(go.runs.map(id => waitRun(hp, id)));
  const team = perf.tool === 'performance' ? perf : seo, audit = perf.tool === 'seoplus' ? perf : seo;

  // team run: brief saved, file pushed, degraded agent retried fresh, gaps surfaced, export in the asked format
  assert.strictEqual(team.status, 'done', team.error);
  assert.deepStrictEqual(tlog, ['create', 'put', 'run:alpha:normal', 'run:beta:normal', 'run:beta:fresh', 'run:gamma:normal']);
  assert.deepStrictEqual(team.steps.map(s => [s.key, s.status]), [['prepare', 'done'], ['alpha', 'done'], ['beta', 'done'], ['gamma', 'done'], ['export', 'done']]);
  assert.strictEqual(team.output.format, 'pdf'); assert.strictEqual(team.percent, 100);
  assert(team.gaps.some(g => /CONNECTORS RETURNED NO DATA/.test(g.what)), 'the ⚠ section must surface as a gap');
  const dl = await fetch(`http://127.0.0.1:${hp}/api/onboard/runs/${team.id}/file`);
  assert.strictEqual(await dl.text(), 'HELLO'); assert.strictEqual(dl.headers.get('content-type'), 'application/pdf');

  // audit run: pinned accounts and period sent, stages tracked, gaps from the measurement block
  assert.strictEqual(audit.status, 'done', audit.error);
  const dep = alog[0][1];
  assert.deepStrictEqual(dep.gsc_accounts, ['https://acme.com/']); assert.deepStrictEqual(dep.ga4_accounts, ['222']);
  assert.strictEqual(dep.mode, 'compare'); assert.strictEqual(dep.narrative, 'widgets, best widgets');
  assert.deepStrictEqual(dep.competitors, [{ name: 'Bolt', domain: 'bolt.com' }, { name: 'Zeta', domain: 'zeta.in' }]);
  assert.strictEqual(audit.steps.length, T.STAGES.length + 2); assert(audit.steps.every(s => s.status === 'done'));
  assert(audit.gaps.some(g => /Search Console was not read/.test(g.what)));
  assert.strictEqual(audit.output.path, '/api/exports/file/5');
  const pv = (await H(hp, 'GET', `/runs/${audit.id}/output`)).json;
  assert.strictEqual(pv.health, 70);

  // the pinned accounts reach the team brief in the form the apps scope by
  const A = require('../onboard/adapters');
  const brief = A.BRIEF.performance({ fields, sources, handles: {} });
  assert.strictEqual(brief.ad_accounts['windsor accounts'], 'https://acme.com/ | Acme GA4 | 222 | Acme Ads | 111');
  assert.deepStrictEqual(brief.agents_enabled, ['retargeting']);

  // a request from another machine or another site is refused
  assert.strictEqual((await fetch(`http://127.0.0.1:${hp}/api/onboard/keys`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

  console.log('onboard hub: all checks passed');
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.stack || e); process.exit(1); });
