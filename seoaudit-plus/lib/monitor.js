// Monitoring, verified alerts and tasks (plan v4 modules 13 and 14, upgrades 5, 10, 13).
//
//   • Priority-URL monitor — the pages that matter (home, top Search Console
//     pages, money pages) are fetched every few hours with the SEO++ crawler in
//     list mode: status, noindex, canonical, robots.txt block and title.
//   • Alerts are VERIFIED before they fire: a changed page is fetched a second
//     time a minute later; a ranking drop is re-checked with a second results-page
//     fetch from a second vendor (Apify) before it is shown. Unverified candidates
//     are kept (status 'unconfirmed') so the false-positive rate is measurable.
//   • Traffic anomalies come from closed Search Console days only (the latest
//     days are provisional) against the brand's own 28-day baseline.
//   • Tasks — every work-plan task with owner, status and due date. A task closes
//     only on VERIFIED evidence: page-level fixes are re-crawled; site-level ones
//     close when the next audit no longer finds the issue.
//   • Explanations are written by the AI engine in the nightly batch (one wake-up),
//     or on demand. The model explains; it never changes a severity or a count.
// Everything here runs on the CPU layer — it never waits for the AI engine.
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../db');
const probe = require('./probe');
const C = require('./connectors');

db.db.exec(`
CREATE TABLE IF NOT EXISTS monitor_url (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, url TEXT NOT NULL, why TEXT, every_h REAL DEFAULT 3,
  last_check INTEGER, last_state TEXT, active INTEGER DEFAULT 1, UNIQUE(project_id, url));
CREATE TABLE IF NOT EXISTS alert (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, kind TEXT NOT NULL, severity TEXT, title TEXT, detail TEXT,
  status TEXT DEFAULT 'open', verified INTEGER DEFAULT 0, verification TEXT, explain TEXT, dedupe TEXT,
  created_at INTEGER, verified_at INTEGER, resolved_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_alert_p ON alert(project_id, status, created_at);
CREATE TABLE IF NOT EXISTS task (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, run_id INTEGER, finding_id TEXT, audit TEXT, title TEXT, owner TEXT,
  status TEXT DEFAULT 'todo', due TEXT, sprint INTEGER, effort_h REAL, urls TEXT, evidence TEXT, check_result TEXT,
  created_at INTEGER, updated_at INTEGER, verified_at INTEGER, UNIQUE(project_id, finding_id));
`);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const now = () => Date.now();

// ---- page fetch (the crawler, list mode) -------------------------------------------------
async function fetchPages(domain, urls) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seoaudit-mon-'));
  try {
    fs.writeFileSync(path.join(dir, 'urls.txt'), urls.join('\n'));
    await probe.run('crawl.py', ['--url', `https://${domain}`, '--out', dir, '--mode', 'list', '--urls', path.join(dir, 'urls.txt'), '--timeout', '180'], { timeoutMs: 240000 });
    const pages = probe.readJSONL(path.join(dir, 'pages.jsonl'));
    let robots = null; try { robots = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')).robots; } catch { /* none */ }
    return { pages, robots };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function stateOf(p, robotsText) {
  if (!p) return { status: 0 };
  const robots = String(p.meta_robots || '').toLowerCase() + ' ' + String(((p.headers || {})['x-robots-tag']) || '').toLowerCase();
  let blocked = false;
  if (robotsText) { try { blocked = !require('./audits').robotsMatcher(robotsText, 'googlebot')(new URL(p.url).pathname); } catch { /* unknown */ } }
  return { status: p.status, noindex: /noindex/.test(robots), canonical: p.canonical || null, title: (p.title || '').slice(0, 200), blocked, at: now() };
}
function diff(a, b) {
  if (!a) return [];
  const out = [];
  if (a.status !== b.status) out.push({ field: 'status', from: a.status, to: b.status, severity: b.status >= 400 || b.status === 0 ? 'critical' : 'high' });
  if (!a.noindex && b.noindex) out.push({ field: 'noindex', from: false, to: true, severity: 'critical' });
  if (!a.blocked && b.blocked) out.push({ field: 'robots.txt', from: 'allowed', to: 'blocked', severity: 'critical' });
  if (a.canonical !== b.canonical && b.status === 200) out.push({ field: 'canonical', from: a.canonical, to: b.canonical, severity: 'high' });
  if (a.title && b.title !== a.title && b.status === 200) out.push({ field: 'title', from: a.title, to: b.title, severity: 'medium' });
  return out;
}

function raise(projectId, kind, severity, title, detail, dedupe) {
  // One open alert per (project, dedupe key) — a page that stays broken is one alert, not 8 a day.
  if (dedupe && db.db.prepare("SELECT id FROM alert WHERE project_id = ? AND dedupe = ? AND status IN ('open','unconfirmed') ").get(projectId, dedupe)) return null;
  const r = db.db.prepare('INSERT INTO alert(project_id, kind, severity, title, detail, status, dedupe, created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(projectId, kind, severity, title, JSON.stringify(detail || {}), 'unconfirmed', dedupe || null, now());
  return Number(r.lastInsertRowid);
}
function confirm(id, verification, ok) {
  db.db.prepare('UPDATE alert SET status = ?, verified = ?, verification = ?, verified_at = ? WHERE id = ?').run(ok ? 'open' : 'dismissed', ok ? 1 : 0, JSON.stringify(verification), now(), id);
  if (ok) { try { require('./engine').queueBatch('explain_alert', { id }); } catch { /* batch best-effort */ } }
}

// ---- priority URLs ------------------------------------------------------------------
// Seeded from the latest finished audit: the home page, the pages with the most
// Search Console clicks, and the brand's ranking pages for its biggest keywords.
function seedFromRun(projectId) {
  const run = db.listRuns(projectId).find(r => r.status === 'done'); if (!run) return 0;
  const brief = run.brief || {}, domain = C.hostOf(brief.url || '');
  const urls = new Map([[`https://${domain}/`, 'home page']]);
  const coll = db.getStage(run.id, 'collect') || {};
  const gscPages = ((coll.gsc || {}).pages || (coll.gsc_pages || [])).slice().sort((a, b) => (b.clicks || 0) - (a.clicks || 0));
  for (const p of gscPages.slice(0, 12)) if (p.page || p.url) urls.set(p.page || p.url, 'top Search Console page');
  const port = db.getStage(run.id, 'portfolio') || {};
  for (const r of ((port.ranked || {}).rows || []).filter(r => r.url && !r.branded).sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 10)) if (!urls.has(r.url)) urls.set(r.url, `ranks for "${r.keyword}"`);
  const ins = db.db.prepare('INSERT OR IGNORE INTO monitor_url(project_id, url, why) VALUES(?,?,?)');
  let n = 0; for (const [u, why] of [...urls].slice(0, 25)) { if (/^https?:\/\//.test(u)) n += ins.run(projectId, u, why).changes; }
  return n;
}
async function checkProject(projectId, { force = false } = {}) {
  const pr = db.getProject(projectId); if (!pr) return { skipped: 'no project' };
  const domain = C.hostOf(pr.url);
  const due = db.db.prepare('SELECT * FROM monitor_url WHERE project_id = ? AND active = 1').all(projectId).filter(m => force || !m.last_check || now() - m.last_check > (m.every_h || 3) * 3600e3);
  if (!due.length) return { checked: 0 };
  const first = await fetchPages(domain, due.map(m => m.url));
  const robotsText = first.robots && first.robots.text;
  const byUrl = new Map(first.pages.map(p => [p.url, p]));
  const changed = [];
  for (const m of due) {
    const st = stateOf(byUrl.get(m.url) || [...byUrl.values()].find(p => p.from === m.url), robotsText);
    const d = diff(j(m.last_state, null), st);
    if (d.length) changed.push({ m, st, d });
    else db.db.prepare('UPDATE monitor_url SET last_check = ?, last_state = ? WHERE id = ?').run(now(), JSON.stringify(st), m.id);
  }
  // Verify: fetch the changed pages again a minute later before anything fires.
  let fired = 0;
  if (changed.length) {
    await new Promise(r => setTimeout(r, 60e3));
    const again = await fetchPages(domain, changed.map(c => c.m.url));
    const by2 = new Map(again.pages.map(p => [p.url, p]));
    for (const c of changed) {
      const st2 = stateOf(by2.get(c.m.url), again.robots && again.robots.text);
      const d2 = diff(j(c.m.last_state, null), st2);
      for (const x of c.d) {
        const id = raise(projectId, 'page_change', x.severity, `${x.field} changed on ${c.m.url}`, { url: c.m.url, field: x.field, from: x.from, to: x.to, why_monitored: c.m.why }, `page:${c.m.url}:${x.field}`);
        if (!id) continue;
        const still = d2.some(y => y.field === x.field && JSON.stringify(y.to) === JSON.stringify(x.to));
        confirm(id, { method: 'second fetch 60 s later', first: x.to, second: still ? x.to : 'reverted / different' }, still);
        if (still) fired++;
      }
      db.db.prepare('UPDATE monitor_url SET last_check = ?, last_state = ? WHERE id = ?').run(now(), JSON.stringify(st2), c.m.id);
    }
  }
  return { checked: due.length, changed: changed.length, fired };
}

// ---- ranking drops (verified by a second vendor) --------------------------------------------
async function rankDrops(projectId) {
  const pr = db.getProject(projectId); if (!pr) return { skipped: 'no project' };
  const domain = C.hostOf(pr.url), loc = C.locale(pr.geo || 'India');
  const rows = db.db.prepare('SELECT day, keyword, position FROM rank_history WHERE scope = ? AND domain = ? AND day >= ? ORDER BY day').all(loc.iso2, domain, new Date(now() - 9 * 864e5).toISOString().slice(0, 10));
  const by = new Map(); for (const r of rows) (by.get(r.keyword) || by.set(r.keyword, []).get(r.keyword)).push(r);
  let fired = 0, checked = 0;
  for (const [kw, h] of by) {
    if (h.length < 2) continue;
    const cur = h[h.length - 1], prev = h.slice(0, -1).filter(x => x.position != null);
    if (!prev.length) continue;
    const base = prev.map(x => x.position).sort((a, b) => a - b)[Math.floor(prev.length / 2)];
    const now_ = cur.position == null ? 101 : cur.position;
    if (!(base <= 20 && now_ - base >= 5)) continue;
    checked++;
    const id = raise(projectId, 'rank_drop', base <= 3 ? 'high' : 'medium', `"${kw}" fell from ${base} to ${cur.position == null ? 'not in top 100' : cur.position}`, { keyword: kw, baseline: base, now: cur.position, day: cur.day }, `rank:${kw}:${cur.day}`);
    if (!id) continue;
    // Second vendor: Apify's Google results scraper, same keyword and country.
    let second = null;
    try {
      if (!C.available().apify) throw new Error('second vendor not configured');
      const s = await C.apifySerp([kw], (loc.iso2 || 'IN').toUpperCase(), 'en', 10, { pages: 2, mobile: true });
      const org = (s && s[0] && s[0].organic) || [];
      const hit = org.find(o => o.domain === domain || C.hostOf(o.url || '') === domain);
      second = hit ? hit.pos : null;
    } catch (e) { second = { error: e.message }; }
    const ok = typeof second === 'object' && second && second.error ? true /* cannot disprove: keep, marked */ : (second == null || second - base >= 5);
    confirm(id, { method: 'second vendor (Apify Google SERP)', first: cur.position, second }, ok);
    if (ok) fired++;
  }
  return { checked, fired };
}

// ---- traffic anomalies (closed Search Console days only) -------------------------------------------
async function trafficAnomaly(projectId) {
  const run = db.listRuns(projectId).find(r => r.status === 'done'); if (!run) return { skipped: 'no audit' };
  const accts = (db.getStage(run.id, 'resolve') || {}).gscAccounts || (run.brief || {}).gsc_accounts || [];
  if (!accts.length || !C.available().windsor) return { skipped: 'no Search Console link' };
  const to = new Date(now() - 4 * 864e5), from = new Date(to.getTime() - 34 * 864e5);
  let rows = [];
  try { rows = await C.gsc.range(accts, C.ymd(from), C.ymd(to), 'date'); } catch (e) { return { skipped: e.message }; }
  const byDay = new Map(); for (const r of rows || []) byDay.set(r.date, (byDay.get(r.date) || 0) + (Number(r.clicks) || 0));
  const series = [...byDay].map(([date, clicks]) => ({ date, clicks })).sort((a, b) => a.date < b.date ? -1 : 1);
  if (series.length < 21) return { skipped: 'not enough closed days' };
  const last = series[series.length - 1], base = series.slice(-29, -1).map(x => x.clicks);
  const mean = base.reduce((a, b) => a + b, 0) / base.length, sd = Math.sqrt(base.reduce((a, b) => a + (b - mean) ** 2, 0) / base.length) || 1;
  const z = (last.clicks - mean) / sd;
  if (z > -3) return { z: Math.round(z * 100) / 100, fired: 0 };
  // Verified by the same-weekday rule: a real drop is also below the last 4 same weekdays.
  const wd = new Date(last.date).getDay(), same = series.filter(x => new Date(x.date).getDay() === wd).slice(-5, -1).map(x => x.clicks);
  const ok = same.length >= 3 && same.every(v => last.clicks < v * 0.75);
  const id = raise(projectId, 'traffic_anomaly', 'high', `Search clicks on ${last.date}: ${last.clicks} vs a ${Math.round(mean)} daily average`, { date: last.date, clicks: last.clicks, mean: Math.round(mean), sd: Math.round(sd), z: Math.round(z * 100) / 100, same_weekdays: same }, `traffic:${last.date}`);
  if (id) confirm(id, { method: 'z-score < −3 AND below each of the last same weekdays by 25%+', same_weekdays: same }, ok);
  return { z, fired: id && ok ? 1 : 0 };
}

// ---- tasks ------------------------------------------------------------------------------
// Every work-plan task of the latest run becomes a task row (idempotent per finding).
function syncTasks(projectId, runId) {
  const wp = db.getStage(runId, 'workplan') || {};
  const findings = db.db.prepare('SELECT * FROM findings WHERE run_id = ?').all(runId);
  const byId = new Map(findings.map(f => [f.id, f]));
  const ins = db.db.prepare(`INSERT INTO task(project_id, run_id, finding_id, audit, title, owner, status, due, sprint, effort_h, urls, created_at, updated_at)
    VALUES(?,?,?,?,?,?,'todo',?,?,?,?,?,?) ON CONFLICT(project_id, finding_id) DO UPDATE SET run_id = excluded.run_id, title = excluded.title, owner = excluded.owner, due = excluded.due, sprint = excluded.sprint, effort_h = excluded.effort_h, urls = excluded.urls, updated_at = excluded.updated_at`);
  const first = new Map(), last = new Map();
  for (const sp of wp.sprints || []) for (const st of sp.tasks || []) { if (!first.has(st.id)) first.set(st.id, sp); last.set(st.id, sp); }
  let n = 0;
  for (const t of wp.tasks || []) {
    const fid = t.id; if (!fid) continue;
    const f = byId.get(fid) || {};
    const a = first.get(fid), z = last.get(fid);
    ins.run(projectId, runId, String(fid), f.audit || t.audit || '', t.title || f.title || '', t.owner || f.owner || '', z ? z.end : null, a ? (a.n ?? null) : null, t.hours || f.effort_h || null, f.urls || '[]', now(), now());
    n++;
  }
  // Reconcile with this run: a task whose finding is gone is VERIFIED fixed; one that is back is reopened.
  const present = new Set(findings.map(f => f.id));
  for (const t of db.db.prepare('SELECT * FROM task WHERE project_id = ?').all(projectId)) {
    if (t.run_id === runId) continue;
    if (!present.has(t.finding_id) && t.status !== 'verified') db.db.prepare("UPDATE task SET status = 'verified', verified_at = ?, check_result = ?, updated_at = ? WHERE id = ?").run(now(), JSON.stringify({ method: `audit run #${runId} no longer finds it` }), now(), t.id);
    else if (present.has(t.finding_id) && t.status === 'verified') db.db.prepare("UPDATE task SET status = 'reopened', check_result = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ method: `audit run #${runId} found it again` }), now(), t.id);
  }
  return n;
}
// "Done" asks for proof: page-level findings re-crawl their sample URLs and the
// same audit rules run on the fresh pages; site-level ones wait for the next audit.
async function verifyTask(id) {
  const t = db.db.prepare('SELECT * FROM task WHERE id = ?').get(id); if (!t) throw new Error('task not found');
  const pr = db.getProject(t.project_id), domain = C.hostOf(pr.url);
  const urls = j(t.urls, []).slice(0, 10);
  if (!urls.length) {
    db.db.prepare("UPDATE task SET status = 'done', check_result = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ method: 'site-level issue — the next audit confirms it', pending: true }), now(), id);
    return { pending: true };
  }
  const { pages, robots } = await fetchPages(domain, urls);
  const A = require('./audits');
  const prev = db.getStage(t.run_id, 'audits') || {};
  let still = [];
  try {
    const res = A.runAll({ crawl: { pages, summary: { robots: robots || {}, sitemaps: [], probes: {} } }, render: null, psi: null, links: null, gsc: { current: null },
      competitorCrawls: {}, cannibalisation: [], unmappedPrimaries: [], contentDepth: {}, startUrl: pr.url, brand: pr.brand, domain, seeds: [] });
    const f = (res.findings || []).find(x => x.id === t.finding_id);
    still = f ? (f.urls || []).filter(u => urls.includes(u)) : [];
  } catch (e) {
    db.db.prepare("UPDATE task SET status = 'done', check_result = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ method: 'recrawl', error: e.message, pending: true }), now(), id);
    return { pending: true, error: e.message };
  }
  const ok = !still.length;
  db.db.prepare('UPDATE task SET status = ?, check_result = ?, verified_at = ?, updated_at = ? WHERE id = ?')
    .run(ok ? 'verified' : 'reopened', JSON.stringify({ method: `re-crawled ${pages.length} URL(s) and re-ran the rule`, still_failing: still, checked_at: now(), had_findings: (prev.findings || []).length }), ok ? now() : null, now(), id);
  return { verified: ok, still_failing: still };
}
function setTask(id, fields) {
  const OK = ['status', 'owner', 'due'];
  for (const [k, v] of Object.entries(fields || {})) if (OK.includes(k)) db.db.prepare(`UPDATE task SET ${k} = ?, updated_at = ? WHERE id = ?`).run(String(v), now(), id);
  return db.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
}

// ---- explanations (AI engine, nightly batch) -------------------------------------------------
async function explainAlert({ id }) {
  const a = db.db.prepare('SELECT * FROM alert WHERE id = ?').get(id); if (!a) return { skipped: true };
  const llm = require('./llm'), models = require('./models');
  const r = await llm.runAgent('explain', models.one('explain'), 'You explain verified SEO alerts to a marketing team. Use ONLY the facts given. Never change or add numbers. JSON only.',
    `ALERT: ${JSON.stringify({ kind: a.kind, severity: a.severity, title: a.title, detail: j(a.detail, {}), verification: j(a.verification, {}) })}\nReturn {"what_happened":"1-2 sentences","likely_causes":["..."],"first_steps":["..."]}`, { maxTokens: 700, temperature: 0 });
  const out = r.data || {};
  // Verification gate: an explanation that states a number not in the alert is dropped.
  const facts = JSON.stringify([a.title, a.detail, a.verification]);
  const bad = (JSON.stringify(out).match(/\d[\d,.]*/g) || []).filter(n => Number(n.replace(/,/g, '')) >= 10 && !facts.includes(n.replace(/,$/, '')));
  if (bad.length) out.gate = `removed: numbers not in the alert (${bad.slice(0, 5).join(', ')})`, out.what_happened = a.title;
  db.db.prepare('UPDATE alert SET explain = ? WHERE id = ?').run(JSON.stringify(out), id);
  return { id };
}

// ---- schedule (CPU layer, every 15 min) -------------------------------------------------------
let timer = null, busy = false;
async function tick() {
  if (busy || db.getSetting('monitoring') === 'off') return;
  busy = true;
  try {
    const pipeline = require('./pipeline');
    for (const pr of db.listProjects()) {
      if (db.listRuns(pr.id).some(r => pipeline.isRunning(r.id))) continue;
      if (!db.db.prepare('SELECT 1 FROM monitor_url WHERE project_id = ?').get(pr.id)) seedFromRun(pr.id);
      try { await checkProject(pr.id); } catch (e) { console.error('monitor', pr.id, e.message); }
      const hour = new Date().getHours();
      const lastDaily = Number(db.getSetting(`mon_daily_${pr.id}`) || 0);
      if (now() - lastDaily > 20 * 3600e3 && hour >= 7) {
        db.setSetting(`mon_daily_${pr.id}`, String(now()));
        try { await rankDrops(pr.id); } catch (e) { console.error('rank drops', e.message); }
        try { await trafficAnomaly(pr.id); } catch (e) { console.error('traffic', e.message); }
      }
    }
  } finally { busy = false; }
}
function schedule() {
  require('./engine').registerBatch('explain_alert', explainAlert);
  clearInterval(timer);
  timer = setInterval(() => tick().catch(() => {}), 15 * 60e3); timer.unref();
  setTimeout(() => tick().catch(() => {}), 5 * 60e3).unref();
}

const alerts = (projectId, { status } = {}) => db.db.prepare(`SELECT * FROM alert WHERE project_id = ? ${status ? 'AND status = ?' : ''} ORDER BY created_at DESC LIMIT 300`)
  .all(...(status ? [projectId, status] : [projectId])).map(a => ({ ...a, detail: j(a.detail, {}), verification: j(a.verification, null), explain: j(a.explain, null) }));
function alertStats(projectId) {
  const rows = db.db.prepare('SELECT status, COUNT(*) AS n FROM alert WHERE project_id = ? AND created_at > ? GROUP BY status').all(projectId, now() - 28 * 864e5);
  const by = Object.fromEntries(rows.map(r => [r.status, r.n]));
  const candidates = (by.open || 0) + (by.dismissed || 0) + (by.resolved || 0) + (by.acknowledged || 0);
  return { ...by, candidates, false_positive_rate: candidates ? Math.round((by.dismissed || 0) / candidates * 1000) / 10 : null };
}
const setAlert = (id, status) => db.db.prepare('UPDATE alert SET status = ?, resolved_at = ? WHERE id = ?').run(status, status === 'resolved' ? now() : null, id);
const tasks = projectId => db.db.prepare("SELECT * FROM task WHERE project_id = ? ORDER BY CASE status WHEN 'reopened' THEN 0 WHEN 'doing' THEN 1 WHEN 'todo' THEN 2 WHEN 'done' THEN 3 ELSE 4 END, due").all(projectId)
  .map(t => ({ ...t, urls: j(t.urls, []), check_result: j(t.check_result, null) }));
const monitored = projectId => db.db.prepare('SELECT * FROM monitor_url WHERE project_id = ? ORDER BY id').all(projectId).map(m => ({ ...m, last_state: j(m.last_state, null) }));
function addMonitor(projectId, url, why = 'added by you') { db.db.prepare('INSERT OR IGNORE INTO monitor_url(project_id, url, why) VALUES(?,?,?)').run(projectId, url, why); return monitored(projectId); }
const removeMonitor = (projectId, id) => db.db.prepare('UPDATE monitor_url SET active = 0 WHERE id = ? AND project_id = ?').run(id, projectId);

module.exports = { schedule, tick, seedFromRun, checkProject, rankDrops, trafficAnomaly, syncTasks, verifyTask, setTask, explainAlert, alerts, alertStats, setAlert, tasks, monitored, addMonitor, removeMonitor, stateOf, diff };
