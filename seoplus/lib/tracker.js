// Daily rank tracker — builds our own history of where every brand ranks.
//
// Third-party SERP snapshots exist only every ~2 months per keyword, so a
// period-vs-period competitor comparison could cover only the keywords that
// happened to be recorded. This job checks, once a day, every recently audited
// brand's tracked keywords (plus its most important ranked ones) live on Google
// with the same Python checker the audit uses, for the brand AND every
// competitor, and stores each observation in `rank_history`. From then on the
// competitor trend reads our own like-for-like history.
//
// Setting `rank_tracking` = 'off' stops it. It never runs for a project while
// that project's audit is running.
const path = require('path');
const db = require('../db');
const C = require('./connectors');
const K = require('./keywords');

let timer = null, busy = false, last = null;

async function trackProject(pr, runs, say = () => {}) {
  const run = runs.find(r => r.status === 'done');
  if (!run) return { skipped: 'no finished run' };
  if (Date.now() - new Date(String(run.finished_at || run.created_at).replace(' ', 'T') + 'Z') > 45 * 864e5) return { skipped: 'no audit in the last 45 days' };
  const ranking = db.getStage(run.id, 'rankings') || {};
  const portfolio = db.getStage(run.id, 'portfolio') || {};
  const brief = run.brief || {};
  const domain = C.hostOf(brief.url || brief.domain || '');
  // Competitors as the audit RESOLVED them (the brief may lack some domains).
  const resolvedComps = ((db.getStage(run.id, 'resolve') || {}).competitors || brief.competitors || []).filter(c => c.domain);
  const competitors = resolvedComps.map(c => C.hostOf(c.domain)).filter(d => d && d !== domain);
  const loc = C.locale(brief.geo || 'India');
  const tracked = ranking.tracked || [];
  const extra = ((portfolio.ranked || {}).rows || []).filter(r => !r.branded && r.relevant && r.volume).sort((a, b) => b.volume - a.volume).slice(0, 180).map(r => r.keyword);
  const keywords = [...new Set([...tracked, ...extra])].slice(0, 300);
  if (!keywords.length) return { skipped: 'no tracked keywords' };
  const day = new Date().toISOString().slice(0, 10), device = `${db.getSetting('serp_device') || 'mobile'}-country`;
  const today = db.rankHistoryFor(loc.iso2, keywords, day, day, device);
  const have = new Set(today.filter(r => r.domain === domain).map(r => r.keyword));
  const compsSeen = new Set(today.map(r => r.domain));
  if (have.size >= keywords.length * 0.8 && competitors.every(d => compsSeen.has(d))) return { skipped: 'already tracked today', keywords: have.size };
  const nameWords = n => K.tokens(n || '').filter(t => t.length >= 3 && !K.GENERIC.has(t));
  const names = [...nameWords(brief.brand), domain.split('.')[0]];
  const compNames = Object.fromEntries(resolvedComps.map(c => [C.hostOf(c.domain), [...new Set([...nameWords(c.name), C.hostOf(c.domain).split('.')[0]])]]));
  say(`Rank tracker: ${brief.brand} — ${keywords.length} keywords live on Google…`);
  const res = await require('./portfolio').liveRanks(keywords, { domain, names, competitors, competitorNames: compNames, loc: loc.code, iso2: loc.iso2, lang: brief.language || 'en',
    device: device.split('-')[0], engine: C.available().dfs ? 'dataforseo' : 'selenium', seleniumMax: 0, dir: path.join(db.DATA_DIR, 'tracker', String(pr.id)) });
  const rows = [];
  for (const l of res.results || []) {
    if (l.status !== 'ok') continue;
    rows.push({ day, keyword: l.keyword, domain, position: l.position ?? null, products: l.products || null, local: l.in_local_pack, device, source: 'tracker' });
    for (const d of competitors) rows.push({ day, keyword: l.keyword, domain: d, position: (l.competitors || {})[d] ?? null, products: (l.competitor_products || {})[d] || null, local: false, device, source: 'tracker' });
  }
  db.saveRankHistory(loc.iso2, rows);
  return { brand: brief.brand, keywords: keywords.length, saved: rows.length };
}

async function tick() {
  if (busy || db.getSetting('rank_tracking') === 'off' || !C.available().dfs) return;
  busy = true;
  const pipeline = require('./pipeline');
  const out = [];
  try {
    // One brand name = one market view: track the newest project per brand.
    const seen = new Set();
    for (const pr of db.listProjects().sort((a, b) => b.id - a.id)) {
      const key = String(pr.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (seen.has(key)) continue;
      const runs = db.listRuns(pr.id);
      if (runs.some(r => pipeline.isRunning(r.id))) continue;
      seen.add(key);
      try { out.push(await trackProject(pr, runs, m => console.log(m))); } catch (e) { out.push({ brand: pr.brand, error: e.message }); }
    }
  } finally { busy = false; last = { at: new Date().toISOString(), results: out }; }
  return out;
}

function schedule() {
  clearInterval(timer);
  timer = setInterval(() => tick().catch(e => console.error('tracker', e.message)), 6 * 3600e3);
  timer.unref();
  setTimeout(() => tick().catch(e => console.error('tracker', e.message)), 3 * 60e3).unref();
}
const status = () => ({ busy, last, enabled: db.getSetting('rank_tracking') !== 'off' });

module.exports = { schedule, tick, status, trackProject };
