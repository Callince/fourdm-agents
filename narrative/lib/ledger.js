// Cost ledger: every model call, Apify run and YouTube API unit, attributed to the story and the
// stage that caused it, so the cost of a run is measured, not estimated. The story and stage are
// carried by AsyncLocalStorage: code wraps a piece of work in withCost({ story, stage }, fn) and
// every call inside it, however deep, is charged to that scope.
import { AsyncLocalStorage } from 'node:async_hooks';
import { q, now, db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS cost_ledger (id INTEGER PRIMARY KEY, story_id TEXT, stage TEXT, kind TEXT, what TEXT, units REAL, cost REAL, saved REAL DEFAULT 0, at INTEGER);
CREATE INDEX IF NOT EXISTS cost_story ON cost_ledger(story_id, at);`);

const als = new AsyncLocalStorage();
export const withCost = (scope, fn) => als.run({ ...(als.getStore() || {}), ...scope }, fn);
export const costScope = () => als.getStore() || {};

// kind: 'model' | 'apify' | 'youtube'. saved: what a cache hit or a skipped duplicate avoided.
export function charge(kind, what, { units = 0, cost = 0, saved = 0 } = {}) {
  const s = costScope();
  try { q('INSERT INTO cost_ledger(story_id,stage,kind,what,units,cost,saved,at) VALUES(?,?,?,?,?,?,?,?)').run(s.story || null, s.stage || 'background', kind, what, units, cost, saved, now()); } catch {}
}

export function storyCost(storyId) {
  const rows = q('SELECT stage, kind, SUM(cost) cost, SUM(saved) saved, SUM(units) units, COUNT(*) n FROM cost_ledger WHERE story_id=? GROUP BY stage, kind ORDER BY cost DESC').all(storyId);
  const total = rows.reduce((a, r) => a + r.cost, 0), saved = rows.reduce((a, r) => a + r.saved, 0);
  return { total, saved, rows };
}
// What one output cost: every ledger entry for a story whose stage starts with the given prefix.
export function stageCost(storyId, prefix) {
  const r = q("SELECT SUM(cost) cost, SUM(saved) saved, SUM(units) units, COUNT(*) n FROM cost_ledger WHERE story_id=? AND stage LIKE ?").get(storyId, prefix + '%');
  return { cost: r?.cost || 0, saved: r?.saved || 0, units: r?.units || 0, calls: r?.n || 0 };
}
export const storyTotals = () => new Map(q('SELECT story_id, SUM(cost) cost FROM cost_ledger WHERE story_id IS NOT NULL GROUP BY story_id').all().map((r) => [r.story_id, r.cost]));
export function costSummary(days = 30) {
  const since = now() - days * 86400e3;
  const byKind = q('SELECT kind, SUM(cost) cost, SUM(saved) saved, COUNT(*) n FROM cost_ledger WHERE at > ? GROUP BY kind').all(since);
  const byStage = q('SELECT stage, kind, SUM(cost) cost, SUM(saved) saved FROM cost_ledger WHERE at > ? GROUP BY stage, kind ORDER BY cost DESC LIMIT 20').all(since);
  const stories = q("SELECT l.story_id, s.title, SUM(l.cost) cost, SUM(l.saved) saved FROM cost_ledger l LEFT JOIN stories s ON s.id=l.story_id WHERE l.at > ? AND l.story_id IS NOT NULL GROUP BY l.story_id ORDER BY MAX(l.at) DESC LIMIT 20").all(since);
  return { byKind, byStage, stories };
}
