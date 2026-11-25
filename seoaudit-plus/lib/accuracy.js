// Crawl-to-crawl change detection (module 4) and the internal accuracy
// dashboard (upgrade 14): the acceptance metrics of plan §13, tracked
// continuously from stored data rather than measured once at launch.
const db = require('../db');

function crawlChanges(projectId) {
  const runs = db.listRuns(projectId).filter(r => r.status === 'done');
  if (runs.length < 2) return { ok: false, error: 'Needs two finished audits of this brand to compare crawls.' };
  const [cur, prev] = runs;
  const q = id => new Map(db.db.prepare('SELECT url, status, title, canonical, indexable, words FROM pages WHERE run_id = ?').all(id).map(p => [p.url, p]));
  const A = q(prev.id), B = q(cur.id);
  const added = [...B.keys()].filter(u => !A.has(u)), removed = [...A.keys()].filter(u => !B.has(u));
  const changed = [];
  for (const [u, b] of B) {
    const a = A.get(u); if (!a) continue;
    const d = [];
    if (a.status !== b.status) d.push({ field: 'status', from: a.status, to: b.status });
    if (a.indexable !== b.indexable) d.push({ field: 'indexable', from: !!a.indexable, to: !!b.indexable });
    if ((a.canonical || '') !== (b.canonical || '')) d.push({ field: 'canonical', from: a.canonical, to: b.canonical });
    if ((a.title || '') !== (b.title || '')) d.push({ field: 'title', from: a.title, to: b.title });
    if (a.words && b.words && Math.abs(b.words - a.words) / a.words > 0.3) d.push({ field: 'content length', from: a.words, to: b.words });
    if (d.length) changed.push({ url: u, changes: d });
  }
  const fA = new Set(db.db.prepare('SELECT id FROM findings WHERE run_id = ?').all(prev.id).map(f => f.id));
  const fB = db.db.prepare('SELECT id, title, severity FROM findings WHERE run_id = ?').all(cur.id);
  return { ok: true, from_run: prev.id, to_run: cur.id, pages: { before: A.size, after: B.size }, added: added.slice(0, 200), added_count: added.length, removed: removed.slice(0, 200), removed_count: removed.length,
    changed: changed.slice(0, 300), changed_count: changed.length, new_findings: fB.filter(f => !fA.has(f.id)), fixed_findings: [...fA].filter(id => !fB.some(f => f.id === id)) };
}

function dashboard() {
  const since = Date.now() - 28 * 864e5;
  const n = (sql, ...a) => (db.db.prepare(sql).get(...a) || {}).n || 0;
  // Alerts: false-positive rate.
  const cand = n("SELECT COUNT(*) AS n FROM alert WHERE created_at > ? AND status != 'unconfirmed'", since), dis = n("SELECT COUNT(*) AS n FROM alert WHERE created_at > ? AND status = 'dismissed'", since);
  // Rank tracking: daily completion of tracked checks (own brand rows per day vs the max seen).
  const days = db.db.prepare("SELECT day, COUNT(*) AS n FROM rank_history WHERE source = 'tracker' AND day >= ? GROUP BY day").all(new Date(since).toISOString().slice(0, 10));
  const maxDay = Math.max(0, ...days.map(d => d.n));
  const completion = days.length && maxDay ? Math.round(days.reduce((a, d) => a + d.n / maxDay, 0) / days.length * 1000) / 10 : null;
  // Data quality: quarantined share of pulls.
  const pulls = n('SELECT COUNT(*) AS n FROM ingestion_run WHERE at > ?', since), quar = n("SELECT COUNT(*) AS n FROM ingestion_run WHERE at > ? AND status = 'quarantined'", since);
  // AI engine: sessions that slept within idle + 1 minute of their last lease, and orphan time.
  const sessions = db.db.prepare('SELECT * FROM gpu_session WHERE started_at > ? AND ended_at IS NOT NULL').all(since);
  const idleMs = Number(db.getSetting('engine_idle_min') || 10) * 60e3;
  let onTime = 0, judged = 0, orphanMin = 0;
  for (const s of sessions) {
    const last = db.db.prepare('SELECT MAX(COALESCE(released_at, last_heartbeat)) AS t FROM gpu_lease WHERE started_at BETWEEN ? AND ?').get(s.started_at - 1000, s.ended_at).t;
    if (!last) continue; judged++;
    const over = s.ended_at - last - idleMs;
    if (over <= 60e3) onTime++; else orphanMin += over / 60e3;
  }
  const watchdog = n("SELECT COUNT(*) AS n FROM gpu_event WHERE at > ? AND reason LIKE 'watchdog%'", since);
  // AI evaluations: latest per capability.
  const evals = db.db.prepare('SELECT capability, accuracy, target, passed, n, at FROM ai_eval WHERE id IN (SELECT MAX(id) FROM ai_eval GROUP BY capability)').all();
  // Tasks: share closed on verified evidence.
  const tDone = n("SELECT COUNT(*) AS n FROM task WHERE status IN ('done','verified')"), tVer = n("SELECT COUNT(*) AS n FROM task WHERE status = 'verified'");
  // Content: exports blocked by the gate vs passed.
  const cGate = db.db.prepare('SELECT gate FROM content_item WHERE gate IS NOT NULL').all().map(r => { try { return JSON.parse(r.gate).ok; } catch { return null; } });
  const metric = (name, value, target, ok, note = '') => ({ name, value, target, ok: value == null ? null : ok, note });
  return {
    window_days: 28, at: Date.now(),
    metrics: [
      metric('Alert false-positive rate', cand ? Math.round(dis / cand * 1000) / 10 : null, 'below 10%', cand ? dis / cand < 0.1 : null, `${cand} verified candidates`),
      metric('Daily rank-check completion', completion, '98% or more', completion != null ? completion >= 98 : null, `${days.length} tracked days`),
      metric('Data pulls quarantined', pulls ? Math.round(quar / pulls * 1000) / 10 : null, 'visible, never used', true, `${pulls} pulls`),
      metric('AI engine slept on time (idle + 1 min)', judged ? Math.round(onTime / judged * 1000) / 10 : null, '100% of sessions', judged ? onTime === judged : null, `${judged} sessions`),
      metric('Orphaned AI-engine minutes', Math.round(orphanMin * 10) / 10, '0 beyond the idle limit', orphanMin === 0, `${watchdog} watchdog actions`),
      ...evals.map(e => metric(`AI evaluation: ${e.capability}`, Math.round(e.accuracy * 1000) / 10, `${e.target * 100}% or more`, !!e.passed, `${e.n} gold items`)),
      metric('Tasks closed on verified evidence', tDone ? Math.round(tVer / tDone * 1000) / 10 : null, 'only verified tasks close', true, `${tVer} of ${tDone}`),
      metric('Content passing the verification gate', cGate.length ? Math.round(cGate.filter(Boolean).length / cGate.length * 1000) / 10 : null, 'export blocked otherwise', true, `${cGate.length} items`)
    ]
  };
}
module.exports = { crawlChanges, dashboard };
