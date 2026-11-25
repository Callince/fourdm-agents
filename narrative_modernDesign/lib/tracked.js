// Tracked brands: subjects collected on a schedule, so a scorecard for them is assembled from stored data in
// seconds instead of minutes. Each round is an ordinary scorecard build over a rolling window (the last
// window_days), so rounds form a history and each one reports whether anything really changed since the last.
// Rounds run only while the app is open (lib/presence.js): a round that falls due while it is closed runs when
// it is opened again.
import { db, q, now } from './db.js';
import { ymd, parseWindow, DAY } from './window.js';
import { isLive } from './presence.js';
import { startScorecard, awaitScorecard, instantScorecard } from './scorecard.js';
import { subjectKey } from './checkset.js';
import { storyCost } from './ledger.js';

db.exec(`CREATE TABLE IF NOT EXISTS tracked_brands (id TEXT PRIMARY KEY, entity TEXT, type TEXT, context TEXT, depth TEXT, connections TEXT, dealers TEXT,
  every_h INTEGER, window_days INTEGER, scorecard_id TEXT, status TEXT, rounds INTEGER DEFAULT 0, last_at INTEGER, error TEXT, created INTEGER);`);

export const EVERY = [6, 12, 24];
const row = (r) => r && { ...r, connections: r.connections ? JSON.parse(r.connections) : null, dealers: r.dealers ? JSON.parse(r.dealers) : [] };
const roundsOf = (id) => q("SELECT id, story_id, status, created, updated, data FROM scorecards WHERE json_extract(data, '$.trackedId') = ? ORDER BY created DESC").all(id);

export function trackFrom(sc, { every_h = 24, window_days = 30 } = {}) {
  if (!EVERY.includes(+every_h)) throw new Error(`Choose every ${EVERY.join(', ')} hours.`);
  const days = Math.max(7, Math.min(90, +window_days || 30));
  const have = trackedFor(sc);
  if (have) { q('UPDATE tracked_brands SET every_h=?, window_days=?, status=? WHERE id=?').run(+every_h, days, 'active', have.id); return trackedById(have.id); }
  const id = 't' + Date.now().toString(36);
  q('INSERT INTO tracked_brands(id,entity,type,context,depth,connections,dealers,every_h,window_days,scorecard_id,status,rounds,last_at,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, sc.entity, sc.type, sc.context || '', sc.depth, sc.data?.connections ? JSON.stringify(sc.data.connections) : null, JSON.stringify(sc.data?.dealers || []), +every_h, days, null, 'active', 0, null, now());
  return trackedById(id);
}
export const untrack = (id) => q("UPDATE tracked_brands SET status='stopped' WHERE id=?").run(id);
export const trackedById = (id) => row(q('SELECT * FROM tracked_brands WHERE id=?').get(id));
export function trackedFor(sc) { const k = subjectKey(sc); return row(q("SELECT * FROM tracked_brands WHERE status='active'").all().find((t) => subjectKey(t) === k)); }

// One round: a full build over the last window_days, ending today.
const inFlight = new Set();
export async function trackedRound(t) {
  if (inFlight.has(t.id)) return null; inFlight.add(t.id);
  try {
    const window = parseWindow(ymd(now() - (t.window_days - 1) * DAY), ymd(now()));
    const r = startScorecard({ entity: t.entity, type: t.type, context: t.context, window, depth: t.depth, connections: t.connections, dealers: t.dealers, tracked: t.id });
    q('UPDATE tracked_brands SET last_at=?, error=NULL WHERE id=?').run(now(), t.id);
    await awaitScorecard(r.id);
    const st = q('SELECT status FROM scorecards WHERE id=?').get(r.id)?.status;
    if (st === 'ready') q('UPDATE tracked_brands SET scorecard_id=?, rounds=rounds+1 WHERE id=?').run(r.id, t.id);
    else q('UPDATE tracked_brands SET error=? WHERE id=?').run(`The round of ${new Date().toISOString().slice(0, 16)} failed.`, t.id);
    return r.id;
  } finally { inFlight.delete(t.id); }
}
// Due rounds, one brand at a time, only while the app is open.
export async function trackedCycle() {
  for (const t of q("SELECT * FROM tracked_brands WHERE status='active' ORDER BY COALESCE(last_at,0)").all().map(row)) {
    if (!isLive()) return;
    if (t.last_at && now() - t.last_at < t.every_h * 3600e3) continue;
    await trackedRound(t).catch((e) => q('UPDATE tracked_brands SET error=? WHERE id=?').run(e.message.slice(0, 200), t.id));
  }
}

// A scorecard for a tracked subject: from stored data when the dates are inside the latest round's window.
export async function instantFor(sc, window) {
  const t = trackedFor(sc); if (!t?.scorecard_id) return null;
  try { return await instantScorecard(t.scorecard_id, { window }); } catch (e) { if (/outside the tracked data|not ready/.test(e.message)) return null; throw e; }
}

export function listTracked() {
  return q("SELECT * FROM tracked_brands WHERE status='active' ORDER BY created DESC").all().map(row).map((t) => {
    const rounds = roundsOf(t.id); const costs = rounds.filter((r) => r.status === 'ready').slice(0, 5).map((r) => storyCost(r.story_id).total);
    const per = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null;
    const latest = rounds.find((r) => r.status === 'ready');
    return { ...t, running: inFlight.has(t.id), latest: latest ? { id: latest.id, at: latest.updated, mentions: JSON.parse(latest.data || '{}').mentions || 0 } : null,
      next: t.last_at ? t.last_at + t.every_h * 3600e3 : now(), perRound: per, perMonth: per != null ? per * (30 * 24 / t.every_h) : null };
  });
}
