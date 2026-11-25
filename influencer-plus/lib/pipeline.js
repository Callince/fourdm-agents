// The influencer++ run: one Discover = one run. Stages are saved as they
// finish, so a run interrupted by anything is resumed from the last saved
// stage, not lost.
//
//   context (brief + files) → plan (hashtags/searches per platform × market) →
//   discover (all crawlers in parallel) → enrich (profiles + recent posts,
//   cross-check sample) → classify (metrics, tiers, fees — code) → scan
//   (comments + platform analysts) → optimise (knapsack + optimiser model) →
//   dashboard
const fs = require('fs');
const path = require('path');
const db = require('../db');
const C = require('./connectors');
const D = require('./discover');
const M = require('./metrics');
const S = require('./scan');
const O = require('./optimise');
const A = require('./agents');
const pricing = require('./pricing');
const B = require('./base');
const meter = require('./meter');
const CT = require('./contacts');
const LOC = require('./locator');
const { costLog } = require('./costs');

const live = new Map();
const RUNS_DIR = path.join(db.DATA_DIR, 'runs');

function emit(runId, msg, extra = {}) {
  const L = live.get(runId);
  const line = { t: Date.now(), msg, ...extra };
  if (L) { L.log.push(line); if (L.log.length > 800) L.log.splice(0, L.log.length - 800); for (const fn of L.listeners) { try { fn(line); } catch { /* gone */ } } }
}
function subscribe(runId, fn) { const L = live.get(runId); if (!L) return () => {}; L.listeners.add(fn); return () => L.listeners.delete(fn); }
const logOf = runId => (live.get(runId) || {}).log || [];
const isRunning = runId => live.has(runId) && !live.get(runId).finished;
const running = () => [...live.keys()].filter(isRunning);
function stop(runId) { const L = live.get(runId); if (!L) return false; L.cancel.cancelled = true; emit(runId, 'Stop requested — finishing the current step and keeping what was measured.'); return true; }

const STAGES = ['context', 'plan', 'discover', 'enrich', 'locate', 'classify', 'scan', 'contacts', 'optimise', 'dashboard'];

async function run(runId, { resume = false } = {}) {
  if (isRunning(runId)) throw new Error('This run is already in progress.');
  const runRow = db.getRun(runId);
  if (!runRow) throw new Error('Run not found');
  const cancel = { cancelled: false };
  live.set(runId, { cancel, log: [], listeners: new Set(), startedAt: Date.now() });
  db.updateRun(runId, { status: 'running', error: '', started_at: runRow.started_at || new Date().toISOString() });
  const dir = path.join(RUNS_DIR, String(runId));
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const say = (m, extra) => emit(runId, m, extra);
  const stage = async (name, fn) => {
    if (cancel.cancelled) throw Object.assign(new Error('stopped'), { stopped: true });
    const have = resume ? db.getStage(runId, name) : null;
    if (have) { say(`✓ ${name}: reusing saved results`); return have; }
    db.updateRun(runId, { stage: name, progress: STAGES.indexOf(name) / STAGES.length });
    say(`▶ ${name}`, { stage: name });
    const s0 = Date.now();
    const out = await meter.run({ runId, stage: name }, fn);   // every paid call inside is billed to this run + stage
    if (cancel.cancelled) throw Object.assign(new Error('stopped'), { stopped: true });
    db.saveStage(runId, name, out, Date.now() - s0);
    say(`✓ ${name} (${Math.round((Date.now() - s0) / 1000)}s)`, { stage: name, done: true });
    return out;
  };
  try {
    const brief = runRow.brief;
    const opts = runRow.options || {};
    const depth = opts.depth || db.getSetting('depth') || 'standard';
    const posts = Number(opts.posts_per_creator || brief.posts_per_creator || 2);
    if (!C.available().apify && !C.available().youtube) {
      await C.testAll();
      if (!C.available().apify && !C.available().youtube) throw new Error('No crawler route is working: add the Apify token (Instagram, TikTok, YouTube, Facebook) or a YouTube API key in Settings.');
    }

    const ctx = await stage('context', async () => {
      const files = (brief.uploads || []).map(id => db.getUpload(id)).filter(Boolean);
      const text = files.map(f => `=== ${f.name} ===\n${f.text || ''}`).join('\n\n');
      if (files.length) say(`Reading ${files.length} campaign file(s) (${text.length.toLocaleString('en-US')} characters)`);
      const c = await A.readContext(brief, text, { runId, say });
      return { ...c, files: files.map(f => ({ id: f.id, name: f.name, chars: (f.text || '').length })) };
    });
    brief.ctx = ctx;

    const plan = await stage('plan', async () => {
      const extra = await A.planDiscovery(brief, ctx, { say });
      const p = D.basePlan(brief, ctx, extra);
      return { markets: p, depth, estimate: D.estimateCost(brief, depth) };
    });

    const disc = await stage('discover', async () => {
      // Creators already in the influencer base that fit this brief join the candidates.
      const known = B.forBrief(brief, Number(db.getSetting('base_per_platform') || 150));
      if (known.length) say(`Influencer base: ${known.length} creators already known for these platforms, markets and category join the search`);
      D.setTopic(brief, ctx);
      const { pool, stats } = await D.discover({ brief, ctx, plan: plan.markets, depthKey: depth, runId, dir, cancel, say, known });
      const cands = [...pool.map.values()].map(c => ({ ...c, score: Math.round(D.discoveryScore(c) * 10) / 10 }));
      const by = p => cands.filter(c => c.platform === p).length;
      say(`Discovery found ${cands.length.toLocaleString('en-US')} candidate creators — Instagram ${by('instagram')}, TikTok ${by('tiktok')}, YouTube ${by('youtube')}, Facebook ${by('facebook')}`);
      return { candidates: cands, stats };
    });

    const toBase = (what, fn) => { try { const r = fn(); say(`Influencer base: ${what} — ${r.added} new, ${r.updated} updated · ${r.total.toLocaleString('en-US')} creators in the base`); } catch (e) { say(`⚠ Influencer base: ${e.message}`); } };
    toBase('every discovered creator saved', () => B.fromCandidates(disc.candidates, brief, runId));

    const enr = await stage('enrich', async () => {
      const pool = { map: new Map(disc.candidates.map(c => [c.id, c])) };
      const r = await D.enrich({ pool, brief, depthKey: depth, runId, dir, cancel, say });
      say(`Measured ${r.profiles.length} profiles from their own recent posts${Object.values(r.reused).some(Boolean) ? ` (reused fresh measurements for ${Object.values(r.reused).reduce((a, b) => a + b, 0)})` : ''}`);
      let cross = { checked: 0, rows: [] };
      try { cross = await D.crossCheck(r.profiles, dir, cancel); if (cross.checked) say(`Cross-check: our own crawler re-read ${cross.checked} public profiles — ${cross.agree} agree within 5%`); } catch (e) { say(`Cross-check skipped: ${e.message.slice(0, 100)}`); }
      fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify(r.profiles));
      return { count: r.profiles.length, reused: r.reused, attempted: r.attempted, cross, profiles_file: path.join(dir, 'profiles.json') };
    });

    // Where every creator is based — before anything is classified or shortlisted.
    const loc = await stage('locate', async () => {
      const profiles = JSON.parse(fs.readFileSync(enr.profiles_file, 'utf8'));
      const st = await LOC.run(profiles, brief, { runId, cancel, say });
      const file = path.join(dir, 'profiles-located.json');
      fs.writeFileSync(file, JSON.stringify(profiles));
      return { ...st, profiles_file: file };
    });

    const cls = await stage('classify', async () => {
      const profiles = JSON.parse(fs.readFileSync(loc.profiles_file || enr.profiles_file, 'utf8'));
      const { rows, bench, bands } = M.classify(profiles, brief);
      db.saveInfluencers(runId, rows);
      const T = ['celebrity', 'macro', 'micro', 'nano', 'emerging', 'below'];
      const grid = Object.fromEntries(['instagram', 'tiktok', 'youtube', 'facebook'].map(p => [p, Object.fromEntries(T.map(t => [t, rows.filter(r => r.platform === p && r.tier === t).length]))]));
      say(`Classified ${rows.length} creators: ${T.slice(0, 5).map(t => `${rows.filter(r => r.tier === t).length} ${t}`).join(' · ')}`);
      return { count: rows.length, grid, bench, bands, geo: { confirmed: rows.filter(r => r.geo.match === 'confirmed').length, likely: rows.filter(r => r.geo.match === 'likely').length, unverified: rows.filter(r => r.geo.match === 'unverified').length, outside: rows.filter(r => r.geo.match === 'outside').length } };
    });

    toBase('measured numbers saved', () => B.fromRows(db.influencerRows(runId), brief, runId));

    // Content scanning and contact finding run side by side (different sources, no shared writes).
    const [scan, cont] = await Promise.all([
      stage('scan', async () => {
        const rows = db.influencerRows(runId);
        const r = await S.run(rows, brief, ctx, { runId, cancel, say });
        const ids = new Set(r.ids);
        for (const c of rows) if (ids.has(c.id)) c.status = 'shortlisted';
        db.saveInfluencers(runId, rows);
        return r;
      }),
      stage('contacts', async () => {
        const rows = db.influencerRows(runId).filter(r => r.tier !== 'below');
        const map = await CT.collect(rows, { dir: path.join(dir, 'contacts'), cancel, say });
        const all = [...map.values()];
        return { contacts: Object.fromEntries(map), checked: rows.length, found: all.filter(CT.has).length, emails: all.filter(c => c.emails.length).length, phones: all.filter(c => c.phones.length || c.whatsapp.length).length, managers: all.filter(c => c.managers.length).length };
      })
    ]);
    // Contacts join the creator rows (idempotent, so a resumed run does it again safely).
    { const rows = db.influencerRows(runId); for (const r of rows) if (cont.contacts && cont.contacts[r.id]) r.contacts = cont.contacts[r.id]; db.saveInfluencers(runId, rows); }

    toBase('content synopses and contact details saved', () => B.fromRows(db.influencerRows(runId).filter(r => r.scan || CT.has(r.contacts)), brief, runId));

    const opt = await stage('optimise', async () => {
      const rows = db.influencerRows(runId);
      const budgetUSD = await C.toUSD(Number(brief.budget) || 0, brief.currency || 'USD');
      const quotes = (db.getStage(runId, 'quotes') || {});
      const r = await O.run(rows, brief, ctx, { runId, say, budgetUSD, posts, quotes });
      const sel = new Set(r.selected.map(x => x.id));
      for (const c of rows) if (sel.has(c.id)) c.status = 'selected'; else if (c.status === 'selected') c.status = 'shortlisted';
      db.saveInfluencers(runId, rows);
      const fx = await C.fx();
      return { ...r, fx: { currency: brief.currency || 'USD', rate: fx.rates[(brief.currency || 'USD').toUpperCase()] || 1, source: fx.source, at: fx.at } };
    });

    await stage('dashboard', async () => buildDashboard(runId));
    const cost = (costLog(runId) || {}).total_usd || 0;
    db.updateRun(runId, { status: 'done', stage: 'done', progress: 1, finished_at: new Date().toISOString(), found: disc.candidates.length, cost_usd: Math.round(cost * 100) / 100 });
    say(`Done in ${Math.round((Date.now() - t0) / 60000 * 10) / 10} min · ${disc.candidates.length.toLocaleString('en-US')} found · ${cls.count} measured · ${opt.selected.length} recommended · data + AI cost $${cost.toFixed(2)}`, { final: true });
    // Every finished run saves its reports in the background.
    setTimeout(() => { const report = require('./report'); meter.run({ runId, stage: 'reports' }, async () => { for (const f of ['pdf', 'xlsx', 'pptx', 'docx']) { try { await report.exportRun(runId, f); } catch (e) { console.error('auto-export', runId, f, e.message); } } const c = costLog(runId); if (c) db.updateRun(runId, { cost_usd: Math.round(c.total_usd * 100) / 100 }); }); }, 500);
  } catch (e) {
    const stopped = e.stopped || cancel.cancelled;
    db.updateRun(runId, { status: stopped ? 'stopped' : 'error', error: stopped ? 'Stopped by you — Resume continues from the last finished step.' : e.message });
    say(stopped ? 'Stopped.' : `✗ ${e.message}`, { final: true, error: true });
  } finally {
    const L = live.get(runId); if (L) L.finished = true;
    setTimeout(() => { const x = live.get(runId); if (x && x.finished) live.delete(runId); }, 30000);
  }
}

/* Everything the dashboard shows, on one object. */
function buildDashboard(runId) {
  const run = db.getRun(runId), b = run.brief;
  const st = k => db.getStage(runId, k) || {};
  const disc = st('discover'), enr = st('enrich'), cls = st('classify'), scan = st('scan'), opt = st('optimise'), plan = st('plan'), ctx = st('context');
  const rows = db.influencerRows(runId);
  const T = ['celebrity', 'macro', 'micro', 'nano', 'emerging'];
  const P = ['instagram', 'youtube', 'tiktok', 'facebook'].filter(p => (b.platforms || []).includes(p));
  const funnel = P.map(p => ({ platform: p, found: (disc.candidates || []).filter(c => c.platform === p).length, measured: rows.filter(r => r.platform === p).length, qualified: rows.filter(r => r.platform === p && r.tier !== 'below' && r.geo.match !== 'outside').length, scanned: rows.filter(r => r.platform === p && r.scan).length, selected: rows.filter(r => r.platform === p && r.status === 'selected').length }));
  const top = Object.fromEntries(T.map(t => [t, rows.filter(r => r.tier === t && r.scan).sort((x, y) => (y.correlation || 0) - (x.correlation || 0)).slice(0, 6).map(r => slim(r))]));
  const usage = db.usageOf(runId);
  const cont = st('contacts');
  const costs = costLog(runId) || {};
  const apifyUsd = usage.filter(u => u.source === 'apify').reduce((a, u) => a + u.usd, 0);
  const brandsSeen = {};
  for (const r of rows) for (const x of (r.scan && r.scan.brands) || []) brandsSeen[x.brand] = (brandsSeen[x.brand] || 0) + 1;
  const quality = [
    { k: 'Creators found', v: `${(disc.candidates || []).length.toLocaleString('en-US')} across ${P.length} platforms and ${(b.geos || []).length} market(s)`, ok: (disc.candidates || []).length > 0, src: Object.entries((disc.stats || {}).queries || {}).map(([k, v]) => `${k} ${v}`).join(' · ') },
    { k: 'Profiles measured', v: `${enr.count || 0} from their own recent posts`, ok: (enr.count || 0) > 0, src: Object.entries(enr.attempted || {}).map(([k, v]) => `${k} ${v} attempted`).join(' · ') },
    { k: 'Independent cross-check', v: enr.cross && enr.cross.checked ? `${enr.cross.agree}/${enr.cross.checked} follower counts agree within 5% with the public page` : 'no public page readable for a cross-check', ok: !(enr.cross && enr.cross.checked) || enr.cross.agree / enr.cross.checked >= 0.8, src: Object.values((enr.cross || {}).stopped || {}).join(' · ') || 'our own crawler (probe/profiles.py)' },
    { k: 'Geography gate', v: (() => { const g = (scan.geo_gate || {}); return g.passed != null ? `${g.passed} creators match your geography · excluded ${Object.entries(g.excluded || {}).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}` : 'not applied (run made before the gate)'; })(), ok: !(scan.shortfall || []).length, src: (scan.shortfall || []).map(x => `${x.tier}: ${x.eligible} of ${x.wanted} asked qualified in your geography`).join(' · ') || 'every tier filled from your geography' },
    { k: 'Geography evidence', v: `${(cls.geo || {}).confirmed || 0} confirmed · ${(cls.geo || {}).likely || 0} likely · ${(cls.geo || {}).unverified || 0} unverified · ${(cls.geo || {}).outside || 0} outside the markets (excluded)`, ok: true, src: 'Instagram "account based in", profile country, post locations, bio places and flags, phone codes, website domain, caption script, AI reader (quotes verified), market of the search' },
    { k: 'Content scanned', v: `${scan.scanned || 0} creators read by platform analysts · ${scan.comments || 0} with real comment samples`, ok: (scan.scanned || 0) > 0, src: (scan.models || []).join(', ') },
    { k: 'Contact details', v: cont.checked ? `${cont.found} of ${cont.checked} creators with a published contact (e-mail ${cont.emails}, phone/WhatsApp ${cont.phones}, manager ${cont.managers})` : 'not collected for this run yet', ok: true, src: 'their own bio / channel description / Facebook page fields, and their websites (robots.txt obeyed)' },
    { k: 'Fees', v: 'benchmark ranges (not quotes) — type a quote on any creator to replace it', ok: true, src: pricing.card().source },
    { k: 'Approximate cost of this run', v: `$${(costs.total_usd || 0).toFixed(2)} (crawlers $${(costs.data_usd || 0).toFixed(2)} · AI $${(costs.ai_usd || 0).toFixed(2)})${costs.currency && costs.currency !== 'USD' ? ` ≈ ${costs.currency} ${Math.round(costs.total_local || 0).toLocaleString('en-US')}` : ''}`, ok: true, src: 'metered per call — see Data & method → Cost log' }
  ];
  if ((disc.stats || {}).errors && disc.stats.errors.length) quality.push({ k: 'Sources that failed', v: disc.stats.errors.slice(0, 4).join(' · '), ok: false, src: 'see the technical log' });
  // Where the measured creators are, state by state (only creators in the campaign countries).
  const byState = {};
  for (const r of rows) if (r.geo && r.geo.state && r.geo.match !== 'outside') { const k = `${r.geo.market}|${r.geo.state}`; const x = byState[k] || (byState[k] = { market: r.geo.market, state: r.geo.state, creators: 0, scanned: 0, selected: 0 }); x.creators++; if (r.scan) x.scanned++; if (r.status === 'selected') x.selected++; }
  const located = rows.filter(r => r.geo && r.geo.state).length;
  quality.splice(4, 0, { k: 'State / city evidence', v: `${located} of ${rows.length} creators placed in a state${Object.keys(b.regions || {}).length ? ` · ${rows.filter(r => /^in /.test(r.geo.region_match || '')).length} in the states/cities you chose, ${rows.filter(r => r.geo.region_match === 'elsewhere').length} elsewhere` : ''}`, ok: true, src: 'post locations, bio, captions · GeoNames states and cities (CC BY 4.0)' });
  return { brand: b.brand, category: b.category, geos: b.geos, regions: b.regions || {}, states: Object.values(byState).sort((x, y) => y.creators - x.creators).slice(0, 40), platforms: P, objective: opt.objective_label, budget: { amount: b.budget, currency: b.currency, usd: opt.budget_usd }, period: b.period, tiers_requested: b.tiers || {},
    funnel, grid: cls.grid || {}, bands: cls.bands, bench: cls.bench, top, optimiser: opt, context: { summary: ctx.summary, themes: ctx.themes, files: ctx.files, avoid: ctx.avoid },
    brands_seen: Object.entries(brandsSeen).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => ({ brand: k, creators: v })), plan: { depth: plan.depth, estimate: plan.estimate, markets: (plan.markets || []).map(m => ({ market: m.market, hashtags: m.hashtags.slice(0, 24), searches: m.searches.slice(0, 16) })) },
    location: st('locate'), geo_gate: scan.geo_gate || null, shortfall: scan.shortfall || [],
    contacts: { checked: cont.checked || 0, found: cont.found || 0, emails: cont.emails || 0, phones: cont.phones || 0, managers: cont.managers || 0 }, cost: { total_usd: costs.total_usd, data_usd: costs.data_usd, ai_usd: costs.ai_usd, currency: costs.currency, total_local: costs.total_local, estimate_usd: costs.estimate_usd },
    quality, stats: { found: (disc.candidates || []).length, measured: enr.count || 0, scanned: scan.scanned || 0, selected: (opt.selected || []).length } };
}
function slim(r) {
  return { id: r.id, platform: r.platform, handle: r.handle, name: r.name, url: r.url, followers: r.followers, tier: r.tier, er: r.er, median_views: r.median_views, correlation: r.correlation ?? null, authenticity: r.authenticity, fee: r.fee, status: r.status,
    synopsis: r.scan ? r.scan.synopsis : '', page_class: r.scan ? r.scan.page_class : '', quality: r.scan ? r.scan.quality : null, sentiment: r.scan && r.scan.sentiment ? r.scan.sentiment.score : null, geo: r.geo.match, contact: CT.line(r.contacts), contact_best: CT.best(r.contacts), state: r.geo.state || null, city: r.geo.city || null, region_match: r.geo.region_match || null };
}

module.exports = { run, stop, subscribe, logOf, isRunning, running, RUNS_DIR, STAGES, buildDashboard, slim };
