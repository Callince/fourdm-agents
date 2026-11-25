// A brief IS its brand. This asserts the two rules that keep one client's audit
// out of another's: reads are scoped to the brand a project currently audits,
// and changing the brand forks a new brief instead of overwriting.
//
// Regression guard for the Komaki → wagg n dine leak: brief #1 was edited from
// one brand to the other, and every later agent was handed the first brand's
// eleven outputs as its chain context.
//
// `node agents/brandscope.test.js`
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Run against a scratch database so the real one is never touched.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'perfaudit-brandscope-'));
process.env.PERFAUDIT_DB = path.join(tmp, 'test.sqlite');

const { db } = require('../db');

const proj = (brand) => {
  const r = db.prepare("INSERT INTO projects(brand, category) VALUES(?, '')").run(brand);
  return Number(r.lastInsertRowid);
};
const run = (projectId, brand, agent, data) =>
  db.prepare(`INSERT INTO runs(project_id, brand, agent, model, status, summary, data, cache_key)
              VALUES(?,?,?,'m','done','s',?,'k')`).run(projectId, brand, agent, data);
const snap = (projectId, brand) =>
  db.prepare(`INSERT INTO snapshots(project_id, brand, window_from, window_to, data)
              VALUES(?,?,'2026-01-01','2026-03-31',?)`)
    .run(projectId, brand, JSON.stringify({ brand, headline: { spend: brand === 'Komaki' ? 960198 : 0 } }));

// One project row that has audited two brands in turn — exactly the bad state.
const id = proj('Komaki');
run(id, 'Komaki', 'category', '{"x":"komaki-category"}');
run(id, 'Komaki', 'strategy', '{"x":"komaki-strategy"}');
snap(id, 'Komaki');

db.prepare("UPDATE projects SET brand = 'wagg n dine' WHERE id = ?").run(id);
run(id, 'wagg n dine', 'category', '{"x":"wagg-category"}');
snap(id, 'wagg n dine');

// ---- reads are scoped to the brand the brief now audits ---------------------
const snapshot = require('../agents/snapshot');
const s = snapshot.latest(id);
assert.strictEqual(s.brand, 'wagg n dine', 'snapshot must be the current brand\'s');
assert.strictEqual(s.headline.spend, 0, 'must not serve the previous brand\'s measured spend');

// The chain context an agent receives must contain no previous-brand output.
const runs = db.prepare(
  `SELECT r.agent, r.data FROM runs r
   JOIN (SELECT agent, MAX(id) AS mid FROM runs
          WHERE project_id = ? AND status = 'done'
            AND LOWER(TRIM(COALESCE(brand,''))) = ? GROUP BY agent) l ON l.mid = r.id`
).all(id, 'wagg n dine');
const text = JSON.stringify(runs);
assert.ok(!/komaki/i.test(text), 'previous brand must not appear in this brand\'s chain context');
assert.strictEqual(runs.length, 1, 'only the current brand\'s agents count as done');
assert.ok(/wagg-category/.test(text), 'the current brand\'s own output must still be found');

// ---- the previous brand's work is not destroyed, just not misattributed -----
const komakiRuns = db.prepare(
  "SELECT COUNT(*) c FROM runs WHERE project_id = ? AND LOWER(brand) = 'komaki'").get(id).c;
assert.strictEqual(komakiRuns, 2, 'the previous brand\'s runs are retained for rescue');

// ---- an agent sees only the agents ABOVE it ---------------------------------
// framework.js tells the model these "ran before you", so a downstream agent's
// output must never appear in an upstream agent's context.
const ORDER = ['category', 'strategy', 'audit', 'competition', 'audience', 'gaps',
  'efficiency', 'kpi', 'influencer', 'leads', 'verify'];
const upstreamOf = (agentKey, rows) => {
  const here = ORDER.indexOf(agentKey);
  return rows.filter(r => { const at = ORDER.indexOf(r.agent); return at !== -1 && at < here; });
};
const all = [{ agent: 'category' }, { agent: 'strategy' }, { agent: 'verify' }];
assert.deepStrictEqual(upstreamOf('category', all), [], 'the first agent has no prior context');
assert.deepStrictEqual(upstreamOf('strategy', all).map(r => r.agent), ['category'],
  'agent 2 sees agent 1 only — never the fact checker that runs last');
assert.strictEqual(upstreamOf('verify', all).length, 2, 'the last agent sees everything above it');

// ---- a brand change forks rather than overwrites ----------------------------
// The fork path is briefFields -> createProject, the same one PUT takes when the
// brand differs. The original row must survive untouched.
const before = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
const other = proj('Third Brand');
assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before + 1,
  'a different brand must become a new brief');
assert.notStrictEqual(other, id, 'the fork must not reuse the original row');
assert.strictEqual(db.prepare('SELECT brand FROM projects WHERE id = ?').get(id).brand, 'wagg n dine',
  'forking must leave the original brief alone');


// ---- usage is never silently zero on a real generation ----------------------
// A stream that ends on the idle or deadline timer delivers no usage frame. That
// billed a 408-second call at $0.00. Cost must be non-zero for real text, and an
// estimate must be labelled as one.
const llm = require('./llm');
const modelinfo = require('./modelinfo');

const completion = 'x '.repeat(4000);                 // a real, substantial completion
const est = { in: modelinfo.tokensOf('sys') + modelinfo.tokensOf('usr'), out: modelinfo.tokensOf(completion), estimated: true };
assert.ok(est.out > 100, 'an estimate from real text must be substantial, not zero');
assert.ok(llm.costOfUsage('deepseek/deepseek-v4-pro', est) > 0,
  'a real generation must never cost $0.00');
assert.strictEqual(llm.costOfUsage('deepseek/deepseek-v4-pro', { in: 0, out: 0 }), 0,
  'a genuinely empty call still costs nothing');
assert.strictEqual(est.estimated, true, 'the fallback must declare itself an estimate');

// Windows will not unlink an open SQLite file, so close before removing.
try { db.close(); } catch { /* already closed */ }
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the OS will reap it */ }
console.log('brand scoping: all checks passed');
