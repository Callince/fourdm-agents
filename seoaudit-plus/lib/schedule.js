// Scheduled white-label reports (plan v4 module 15).
// A schedule = brand × cadence (weekly on a weekday / monthly on a day) × hour
// (IST) × what to build (a preset or a plain-language request) × formats. When
// due, the brand's latest finished audit is exported with report.exportRequested
// — the same path as "Ask for a report" — under the organisation's branding, and
// pinned to that run's data (a delivered report never changes afterwards).
const db = require('../db');

db.db.exec(`CREATE TABLE IF NOT EXISTS report_schedule (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, cadence TEXT NOT NULL, weekday INTEGER, monthday INTEGER, hour INTEGER DEFAULT 8,
  preset TEXT, request TEXT, formats TEXT DEFAULT '["pdf"]', active INTEGER DEFAULT 1, last_at INTEGER, last_result TEXT, next_at INTEGER, created_at INTEGER);`);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const IST = 330 * 60e3;

function nextAt(s, from = Date.now()) {
  const ist = new Date(from + IST);
  const t = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), s.hour ?? 8, 0, 0));
  const step = () => t.setUTCDate(t.getUTCDate() + 1);
  for (let i = 0; i < 400; i++) {
    const ok = s.cadence === 'weekly' ? t.getUTCDay() === (s.weekday ?? 1) : t.getUTCDate() === Math.min(28, s.monthday ?? 1);
    if (ok && t.getTime() - IST > from) return t.getTime() - IST;
    step();
  }
  return from + 7 * 864e5;
}
function create(projectId, b) {
  const cadence = b.cadence === 'monthly' ? 'monthly' : 'weekly';
  const formats = [].concat(b.formats || ['pdf']).filter(f => ['pdf', 'docx', 'pptx', 'xlsx'].includes(f));
  const s = { cadence, weekday: Number(b.weekday ?? 1), monthday: Number(b.monthday ?? 1), hour: Math.max(0, Math.min(23, Number(b.hour ?? 8))) };
  db.db.prepare('INSERT INTO report_schedule(project_id, cadence, weekday, monthday, hour, preset, request, formats, next_at, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(projectId, cadence, s.weekday, s.monthday, s.hour, b.preset || null, String(b.request || '').slice(0, 1000) || null, JSON.stringify(formats.length ? formats : ['pdf']), nextAt(s), Date.now());
  return list(projectId);
}
const list = projectId => db.db.prepare('SELECT * FROM report_schedule WHERE project_id = ? AND active = 1 ORDER BY id').all(projectId).map(r => ({ ...r, formats: j(r.formats, []), last_result: j(r.last_result, null) }));
const remove = (projectId, id) => db.db.prepare('UPDATE report_schedule SET active = 0 WHERE id = ? AND project_id = ?').run(id, projectId);

async function runOne(s) {
  const run = db.listRuns(s.project_id).find(r => r.status === 'done');
  if (!run) return { skipped: 'no finished audit' };
  const engine = require('./engine');
  return engine.withLease({ holder: `schedule:${s.id}`, kind: 'batch' }, () =>
    require('./report').exportRequested(run.id, { text: s.request || '', preset: s.preset || (s.request ? null : 'full'), formats: j(s.formats, ['pdf']) }));
}
let timer = null, busy = false;
async function tick() {
  if (busy) return; busy = true;
  try {
    for (const s of db.db.prepare('SELECT * FROM report_schedule WHERE active = 1 AND next_at <= ?').all(Date.now())) {
      let res;
      try { const r = await runOne(s); res = { ok: true, files: (r.files || []).map(f => f.file || f), title: r.plan && r.plan.title, run: r.run_id }; } catch (e) { res = { ok: false, error: e.message }; }
      db.db.prepare('UPDATE report_schedule SET last_at = ?, last_result = ?, next_at = ? WHERE id = ?').run(Date.now(), JSON.stringify(res), nextAt(s), s.id);
    }
  } finally { busy = false; }
}
function schedule() { clearInterval(timer); timer = setInterval(() => tick().catch(() => {}), 10 * 60e3); timer.unref(); }
module.exports = { create, list, remove, tick, schedule, nextAt, runOne };
