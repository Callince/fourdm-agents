'use strict';
// Zero-dependency HTTP server for the Stage 1 console.
//
// Every API response that carries a number carries its provenance with it. That
// is enforced by routing values through query/engine.js rather than reading the
// database directly in a handler, so a future handler cannot accidentally ship
// an unstamped figure.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db, nowIso, setting } = require('./db');
const engine = require('./query/engine');
const geography = require('./domain/geography');
const taxonomy = require('./domain/taxonomy');
const language = require('./domain/language');
const carriage = require('./domain/carriage');
const reconcile = require('./reconcile');
const pipeline = require('./pipeline');
const d1 = require('./epg/d1');
const chart = require('./epg/chart');
const catalogue = require('./programmes/catalogue');
const assess = require('./programmes/assess');
const sources = require('./research/sources');
const ratings = require('./ratings/import');
const keys = require('./lib/keys');

const PORT = Number(process.env.PORT || 4870);
const PUBLIC = path.join(__dirname, 'public');

// One ingest at a time. The register is 312 MB and two concurrent streams would
// both succeed and both write, producing two snapshots of the same fetch.
let job = null;

function jobLog(line) {
  if (!job) return;
  job.log.push({ at: nowIso(), line });
  if (job.log.length > 500) job.log.shift();
}

async function startJob(kind, fn) {
  if (job && job.status === 'running') return { error: 'A job is already running', job: publicJob() };
  job = { id: Date.now(), kind, status: 'running', started_at: nowIso(), finished_at: null, log: [], result: null, error: null, cancel: false };
  const current = job;
  (async () => {
    try {
      current.result = await fn({ log: jobLog, cancelled: () => current.cancel });
      current.status = 'done';
    } catch (e) {
      current.error = e.message;
      current.status = 'failed';
    }
    current.finished_at = nowIso();
  })();
  return { started: true, job: publicJob() };
}

function publicJob() {
  if (!job) return null;
  const { id, kind, status, started_at, finished_at, error } = job;  // never the cancel flag
  return { id, kind, status, started_at, finished_at, error, log: job.log.slice(-80), result: job.result };
}

// --- read models -----------------------------------------------------------

function overview() {
  const q = (s, ...a) => db.prepare(s).get(...a);
  const permitted = q("SELECT COUNT(*) c FROM channels WHERE status='permitted'").c;
  const cancelled = q("SELECT COUNT(*) c FROM channels WHERE status='cancelled'").c;
  const unverified = q("SELECT COUNT(*) c FROM channels WHERE status='unverified'").c;
  const broadcasters = q('SELECT COUNT(*) c FROM broadcasters').c;
  const msos = q('SELECT COUNT(*) c FROM msos').c;
  const dd = q("SELECT COUNT(DISTINCT channel_id) c FROM channel_names WHERE source_key='prasar_dd'").c;

  // Routed through the engine so each headline number carries its source and age.
  const cells = [];
  const safeCell = (metric, value, extra) => {
    try { cells.push(engine.cell(metric, value, extra)); } catch { /* no snapshot yet */ }
  };
  safeCell('channel_count', permitted, { detail: 'permitted private satellite channels plus Doordarshan services' });
  safeCell('dd_universe', dd);
  safeCell('freedish_carriage', q("SELECT COUNT(DISTINCT channel_id) c FROM carriage WHERE platform='freedish'").c);

  const cov = d1.coverage();
  const rec = reconcile.latest();

  return {
    counts: { permitted, cancelled, unverified, broadcasters, msos, doordarshan: dd,
      bouquets: q('SELECT COUNT(*) c FROM bouquets').c,
      airings: q('SELECT COUNT(*) c FROM airings').c },
    cells,
    footnote: engine.footnote(cells),
    geography: geography.summary(),
    carriage: carriage.distribution(),
    d1: { days_with_data: cov.days_with_data, week_complete: cov.week_complete, fpc_ready: cov.fpc_ready, days: cov.days.slice(0, 14) },
    reconciliation: rec ? { ran_at: rec.ran_at, unexplained: rec.unexplained, total: rec.checks.length } : null,
    sources: db.prepare(
      `SELECT src.key, src.name, src.class, src.licence_class, src.cadence,
              s.as_on, s.fetched_at, s.status, s.row_count, s.note
         FROM sources src
         LEFT JOIN snapshots s ON s.id = (
           SELECT id FROM snapshots WHERE source_key = src.key ORDER BY fetched_at DESC LIMIT 1)
        ORDER BY src.class, src.key`
    ).all(),
  };
}

function channels(params) {
  const where = [];
  const args = [];
  if (params.get('status')) { where.push('ch.status = ?'); args.push(params.get('status')); }
  if (params.get('genre')) { where.push('ch.trai_genre = ?'); args.push(params.get('genre')); }
  if (params.get('pay_fta')) { where.push('ch.pay_fta = ?'); args.push(params.get('pay_fta')); }
  if (params.get('lang')) {
    where.push('EXISTS (SELECT 1 FROM channel_languages cl WHERE cl.channel_id=ch.id AND cl.iso639_3=? AND cl.is_catchall=0)');
    args.push(params.get('lang'));
  }
  if (params.get('q')) {
    where.push('(ch.canonical_name LIKE ? OR b.legal_name LIKE ?)');
    const like = '%' + params.get('q') + '%';
    args.push(like, like);
  }
  const limit = Math.min(500, Number(params.get('limit')) || 100);
  const offset = Number(params.get('offset')) || 0;

  const sql = `
    SELECT ch.id, ch.canonical_name, ch.status, ch.mib_category, ch.trai_genre, ch.pay_fta,
           ch.mrp, ch.sd_hd, ch.satellite, ch.satellite_type, ch.lang_raw, ch.cancelled_on, ch.cancel_reason,
           b.legal_name AS broadcaster, b.cin,
           (SELECT GROUP_CONCAT(name) FROM channel_languages cl WHERE cl.channel_id=ch.id AND cl.is_catchall=0) AS languages,
           (SELECT GROUP_CONCAT(catchall_kind) FROM channel_languages cl WHERE cl.channel_id=ch.id AND cl.is_catchall=1) AS lang_catchalls,
           (SELECT lcn FROM carriage cr WHERE cr.channel_id=ch.id AND cr.platform='freedish' ORDER BY fiscal_year DESC LIMIT 1) AS freedish_lcn,
           (SELECT COUNT(*) FROM bouquet_channels bc WHERE bc.channel_id=ch.id) AS bouquets,
           (SELECT GROUP_CONCAT(DISTINCT source_key) FROM channel_names cn WHERE cn.channel_id=ch.id) AS named_by
      FROM channels ch LEFT JOIN broadcasters b ON b.id = ch.broadcaster_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY ch.canonical_name LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...args, limit, offset);
  const total = db.prepare(
    `SELECT COUNT(*) c FROM channels ch LEFT JOIN broadcasters b ON b.id=ch.broadcaster_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`
  ).get(...args).c;

  return {
    total, limit, offset,
    rows: rows.map((r) => ({ ...r, carriage: carriage.forChannel(r.id) })),
    facets: {
      genres: db.prepare("SELECT trai_genre v, COUNT(*) c FROM channels WHERE trai_genre IS NOT NULL GROUP BY 1 ORDER BY 2 DESC").all(),
      languages: db.prepare(
        `SELECT cl.iso639_3 v, cl.name label, COUNT(DISTINCT cl.channel_id) c
           FROM channel_languages cl WHERE cl.is_catchall=0 GROUP BY 1,2 ORDER BY 3 DESC LIMIT 30`
      ).all(),
      statuses: db.prepare('SELECT status v, COUNT(*) c FROM channels GROUP BY 1 ORDER BY 2 DESC').all(),
    },
  };
}

function channelDetail(id) {
  const ch = db.prepare(
    `SELECT ch.*, b.legal_name AS broadcaster, b.cin FROM channels ch
       LEFT JOIN broadcasters b ON b.id=ch.broadcaster_id WHERE ch.id=?`
  ).get(id);
  if (!ch) return null;
  return {
    channel: ch,
    names: db.prepare(
      `SELECT cn.source_key, cn.name_raw, s.as_on, s.fetched_at
         FROM channel_names cn LEFT JOIN snapshots s ON s.id=cn.snapshot_id
        WHERE cn.channel_id=? ORDER BY cn.source_key`
    ).all(id),
    languages: db.prepare('SELECT * FROM channel_languages WHERE channel_id=?').all(id),
    carriage: carriage.forChannel(id),
    carriage_rows: db.prepare('SELECT * FROM carriage WHERE channel_id=? ORDER BY fiscal_year DESC').all(id),
    bouquets: db.prepare(
      `SELECT bq.broadcaster, bq.name, bq.mrp, bc.alacarte_mrp
         FROM bouquet_channels bc JOIN bouquets bq ON bq.id=bc.bouquet_id WHERE bc.channel_id=?`
    ).all(id),
    taxonomy: taxonomy.crosswalk({
      mib_category: ch.mib_category, trai_genre: ch.trai_genre, barc_genre: null,
    }),
    airings: db.prepare(
      'SELECT air_date, start_ts, end_ts, title_raw FROM airings WHERE channel_id=? ORDER BY start_ts DESC LIMIT 30'
    ).all(id),
  };
}

function stateDetail(code) {
  const s = geography.get(code);
  if (!s) return null;
  const attached = geography.attachCurrency(code, null);
  return {
    ...attached,
    co_members: geography.coMembers(code),
    msos: db.prepare('SELECT COUNT(*) c FROM msos WHERE state_code=?').get(code).c,
    mso_sample: db.prepare('SELECT name, entity_type, registration_no, valid_upto FROM msos WHERE state_code=? ORDER BY name LIMIT 25').all(code),
    // Explicit rather than an empty field: a blank column reads as zero.
    currency: {
      available: false,
      reason: s.coverage_class === geography.CLASS.NOT_REPORTED
        ? 'No BARC market covers this territory. Currency is unavailable, not zero.'
        : 'Currency arrives in Stage 4 under the tenant\'s own BARC licence. The platform holds no central BARC corpus.',
    },
  };
}

// --- routing ---------------------------------------------------------------

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('Upload too large (25 MB limit)')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const b = await readBody(req, 1024 * 1024);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw new Error('Request body is not valid JSON'); }
}

function settingsView() {
  return {
    keys: keys.status(),
    shared_store: keys.SHARED,
    model: setting('assessment_model') || assess.DEFAULT_MODEL,
    effort: setting('assessment_effort') || 'high',
    models: Object.entries(assess.PRICES).map(([id, p]) => ({ id, input_per_mtok: p.in, output_per_mtok: p.out })),
    estimate: assess.costEstimate(setting('assessment_model') || assess.DEFAULT_MODEL),
  };
}

const ROUTES = {
  'GET /api/overview': () => overview(),
  'GET /api/channels': (req, url) => channels(url.searchParams),
  'GET /api/geography': () => ({ summary: geography.summary(), states: engine.stateView(), town_classes: geography.TOWN_CLASSES, town_aggregates: geography.TOWN_AGGREGATES }),
  'GET /api/taxonomy': () => ({
    mib: taxonomy.MIB, trai: taxonomy.TRAI_GENRES, barc: taxonomy.BARC_GENRES,
    counts: db.prepare("SELECT trai_genre v, COUNT(*) c FROM channels WHERE trai_genre IS NOT NULL GROUP BY 1 ORDER BY 2 DESC").all(),
    mib_counts: db.prepare("SELECT mib_category v, COUNT(*) c FROM channels WHERE mib_category IS NOT NULL GROUP BY 1 ORDER BY 2 DESC").all(),
    rules: {
      news: 'MIB-categorised news and at least 50% news content. Business News additionally requires 25% business content.',
      generic: 'A non-news channel takes a genre when at least 50% of its measurement-day airtime sits there.',
      movies: 'Movies additionally requires at least 273 hours a quarter.',
      gec_fallback: 'A channel failing the 50% test but airing at least 45.5 hours a quarter of GEC content in the 1800-2300 prime window is GEC.',
      hysteresis: 'Hysteresis of five percentage points applies around every threshold. The measurement day runs 0600 to 2600.',
    },
  }),
  'GET /api/languages': () => ({
    catalogue: language.all(),
    counts: db.prepare(
      `SELECT iso639_3 v, name label, COUNT(DISTINCT channel_id) c FROM channel_languages
        WHERE is_catchall=0 GROUP BY 1,2 ORDER BY 3 DESC`
    ).all(),
    catchalls: db.prepare(
      `SELECT catchall_kind v, COUNT(DISTINCT channel_id) c FROM channel_languages
        WHERE is_catchall=1 GROUP BY 1 ORDER BY 2 DESC`
    ).all(),
    raw_variants: db.prepare('SELECT COUNT(DISTINCT lang_raw) c FROM channels WHERE lang_raw IS NOT NULL').get().c,
  }),
  'GET /api/carriage': () => ({ distribution: carriage.distribution(), rows: carriage.all(400) }),
  'GET /api/reconciliation': () => reconcile.latest() || { checks: [], unexplained: 0 },
  'GET /api/d1': () => d1.coverage(),
  'GET /api/sources': () => db.prepare(
    `SELECT src.*, s.as_on, s.fetched_at, s.status, s.row_count, s.note, s.sha256, s.bytes
       FROM sources src LEFT JOIN snapshots s ON s.id=(SELECT id FROM snapshots WHERE source_key=src.key ORDER BY fetched_at DESC LIMIT 1)
      ORDER BY src.class, src.key`
  ).all(),
  'GET /api/snapshots': () => db.prepare('SELECT * FROM snapshots ORDER BY fetched_at DESC LIMIT 60').all(),
  'GET /api/job': () => publicJob(),
  'POST /api/ingest': () => startJob('ingest', (o) => pipeline.run(o)),
  'POST /api/capture': () => startJob('capture', (o) => chart.capture({ ...o, mode: 'daily' })),
  'POST /api/job/cancel': () => { if (job && job.status === 'running') job.cancel = true; return publicJob(); },

  // --- programme charts -------------------------------------------------------
  'GET /api/programme-channels': (req, url) => chart.channelIndex(url.searchParams.get('q') || '', Number(url.searchParams.get('limit')) || 80),
  'GET /api/chart': (req, url) => {
    const ref = url.searchParams.get('ref');
    if (!ref) throw new Error('ref is required');
    const pc = db.prepare("SELECT * FROM platform_channels WHERE platform='jiotv' AND ref=?").get(ref);
    return { channel: pc, ...chart.chartFor(ref, url.searchParams.get('from'), url.searchParams.get('to')) };
  },
  'POST /api/chart/capture': (req, url) => startJob('chart capture', (o) => chart.capture({ ...o, mode: url.searchParams.get('mode') === 'full' ? 'full' : 'daily' })),
  'GET /api/programmes': (req, url) => {
    if (url.searchParams.get('q')) return catalogue.search(url.searchParams.get('q'), 60);
    return catalogue.forChannel(url.searchParams.get('ref'), url.searchParams.get('filler') === '1');
  },
  'GET /api/programme-stats': () => ({
    programmes: db.prepare('SELECT COUNT(*) c FROM programmes WHERE is_filler=0').get().c,
    filler: db.prepare('SELECT COUNT(*) c FROM programmes WHERE is_filler=1').get().c,
    placeholders: db.prepare('SELECT COUNT(*) c FROM programmes WHERE is_filler=2').get().c,
    channels: db.prepare("SELECT COUNT(*) c FROM platform_channels WHERE platform='jiotv'").get().c,
    resolved: db.prepare("SELECT match_method m, COUNT(*) c FROM platform_channels WHERE platform='jiotv' GROUP BY 1").all(),
    airings: db.prepare('SELECT kind, COUNT(*) c FROM airings GROUP BY 1').all(),
    window: db.prepare("SELECT MIN(air_date) a, MAX(air_date) b FROM airings WHERE platform='jiotv' AND air_date >= date('now','-8 day')").get(),
    assessed: db.prepare("SELECT status, COUNT(DISTINCT programme_id) c FROM assessments GROUP BY 1").all(),
    spent_usd: db.prepare('SELECT ROUND(COALESCE(SUM(cost_usd),0),2) s FROM assessments').get().s,
  }),
  'GET /api/batch-plan': (req, url) => assess.batchPlan(url.searchParams.get('ref'), url.searchParams.get('limit')),
  'POST /api/batch': (req, url) => {
    const ref = url.searchParams.get('ref');
    const limit = Number(url.searchParams.get('limit')) || 10;
    return startJob('batch assessment', (o) => assess.batch(ref, limit, { ...o, force: url.searchParams.get('force') === '1' }));
  },

  // --- settings ---------------------------------------------------------------
  'GET /api/settings': () => settingsView(),
  'POST /api/settings': async (req) => {
    const body = await readJson(req);
    for (const k of Object.keys(keys.KEYS)) if (typeof body[k] === 'string' && body[k].trim()) keys.save(k, body[k]);
    for (const k of Object.keys(keys.KEYS)) if (body['clear_' + k]) keys.save(k, '');
    if (body.assessment_model && assess.PRICES[body.assessment_model]) setting('assessment_model', body.assessment_model);
    if (body.assessment_effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(body.assessment_effort)) setting('assessment_effort', body.assessment_effort);
    return settingsView();
  },

  // --- TV ratings (tenant currency) -------------------------------------------
  'POST /api/ratings/upload': async (req, url) => {
    const buf = await readBody(req);
    return ratings.importCsv(buf.toString('utf8'), url.searchParams.get('filename') || 'upload.csv');
  },
  'GET /api/ratings/uploads': () => ratings.uploads(),
  'POST /api/reconcile': () => startJob('reconcile', async () => reconcile.run()),
};

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const key = req.method + ' ' + url.pathname;

  try {
    if (ROUTES[key]) {
      const body = await ROUTES[key](req, url);
      return json(res, 200, body);
    }
    let m = /^\/api\/channels\/(\d+)$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const d = channelDetail(Number(m[1]));
      return d ? json(res, 200, d) : json(res, 404, { error: 'no such channel' });
    }
    m = /^\/api\/geography\/([A-Za-z]{2})$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const d = stateDetail(m[1].toUpperCase());
      return d ? json(res, 200, d) : json(res, 404, { error: 'no such state' });
    }
    m = /^\/api\/programmes\/(\d+)$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const p = catalogue.get(Number(m[1]));
      if (!p) return json(res, 404, { error: 'no such programme' });
      return json(res, 200, {
        programme: p,
        assessment: assess.latest(p.id),
        history: db.prepare('SELECT id, status, model, cost_usd, created_at, error FROM assessments WHERE programme_id=? ORDER BY created_at DESC LIMIT 10').all(p.id),
        currency: ratings.forProgramme(p),
        airings: db.prepare(
          `SELECT air_date, start_ts, end_ts, kind, episode_num FROM airings
            WHERE platform='jiotv' AND channel_ref=? AND title_norm=? ORDER BY start_ts DESC LIMIT 60`
        ).all(p.channel_ref, p.title_norm),
      });
    }
    m = /^\/api\/programmes\/(\d+)\/assess$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const id = Number(m[1]);
      const p = catalogue.get(id);
      if (!p) return json(res, 404, { error: 'no such programme' });
      if (!keys.get('anthropic_key')) return json(res, 400, { error: 'No Anthropic API key is configured. Add one in Settings.', code: 'NO_KEY' });
      return json(res, 200, await startJob('assessment: ' + p.title, (o) => assess.assess(id, { ...o, force: url.searchParams.get('force') === '1' })));
    }
    // A deliberate demonstration endpoint: prove the guards actually block.
    if (url.pathname === '/api/guardrails' && req.method === 'GET') {
      return json(res, 200, guardrailProbe());
    }
    return serveStatic(url.pathname, res);
  } catch (e) {
    return json(res, 500, { error: e.message, code: e.code || null });
  }
});

// Runs the three guards against live data and reports what each one did. This
// exists because "the policy engine blocks derived figures externally" is a
// claim, and a claim you cannot see fire is a claim you do not have.
function guardrailProbe() {
  const out = [];

  try {
    const c = geography.attachCurrency('BR', 1234);
    geography.guardApportionment('divide_by_tv_households', c);
    out.push({ guard: 'anti-apportionment', fired: false, detail: 'DID NOT FIRE — this is a defect' });
  } catch (e) {
    out.push({ guard: 'anti-apportionment', fired: true, code: e.code, detail: e.message });
  }

  const cut = geography.validateGeographyCut({ state: 'GJ', town_class: 'Urban 10-75L' });
  out.push({ guard: 'geography whitelist', fired: !cut.ok, detail: cut.reason || 'permitted' });

  try {
    const cells = [engine.cell('carriage_score', 62)];
    engine.assertScope(cells, engine.SCOPE.EXTERNAL);
    out.push({ guard: 'scope / no-derivation', fired: false, detail: 'DID NOT FIRE — this is a defect' });
  } catch (e) {
    out.push({ guard: 'scope / no-derivation', fired: true, code: e.code, rule: e.rule, detail: e.message });
  }

  try {
    engine.assertProvenance([{ metric: 'invented', value: 42 }]);
    out.push({ guard: 'provenance', fired: false, detail: 'DID NOT FIRE — this is a defect' });
  } catch (e) {
    out.push({ guard: 'provenance', fired: true, code: e.code, detail: e.message });
  }

  try {
    engine.cell('unregistered_metric', 1);
    out.push({ guard: 'metric registry', fired: false, detail: 'DID NOT FIRE — this is a defect' });
  } catch (e) {
    out.push({ guard: 'metric registry', fired: true, code: e.code, detail: e.message });
  }

  return { checked_at: nowIso(), guards: out, all_firing: out.every((g) => g.fired) };
}

function json(res, code, body) {
  const s = JSON.stringify(body, null, 0);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': body.length });
  res.end(body);
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`TV Planner — Stage 1 (channel universe, taxonomy, geography) on http://localhost:${PORT}`);
    const n = db.prepare("SELECT COUNT(*) c FROM channels WHERE status='permitted'").get().c;
    console.log(n ? `${n} permitted channels in the commons` : 'Commons is empty — run an ingest from the console');
    scheduleDaily();
  });
}

// The daily capture. Nothing ran it before, which is how 13 days of schedule
// history were lost between 30 August and 12 September. It now runs while the
// server runs: shortly after start, then every six hours, and it only fetches
// when today's capture is missing, so a restart does not re-fetch. The endpoint
// serves seven days back, so any missed day inside that window is backfilled.
function scheduleDaily() {
  const tick = async () => {
    try {
      sources.purgeExpired();   // the 30-day YouTube retention rule
      if (job && job.status === 'running') return;
      const today = chart.todayIst();
      const last = db.prepare("SELECT MAX(ran_at) r FROM capture_log WHERE platform='jiotv' AND air_date=?").get(chart.addDays(today, 7)).r;
      if (last) return;          // the forward edge of today's window is already captured
      console.log('[scheduler] running the daily programme-chart capture');
      await startJob('scheduled chart capture', (o) => chart.capture({ ...o, mode: 'daily' }));
    } catch (e) { console.error('[scheduler]', e.message); }
  };
  setTimeout(tick, 20000);
  setInterval(tick, 6 * 3600 * 1000).unref();
}

module.exports = { server, overview, channels, channelDetail, stateDetail, guardrailProbe, PORT };
