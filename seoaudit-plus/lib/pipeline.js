// The SEOAudit++ run: one Deploy = one run. Stages are saved as they finish, so a
// run interrupted by anything is resumed from the last saved stage, not lost.
//
//   resolve → collect (crawl brand + competitors · backlinks · Search Console/GA4 ·
//   ranked keywords) → render (Selenium sample) + PageSpeed → keywords (universe)
//   → rankings (per period) + clusters + SOV → audits → impact → agents (7 audits +
//   keyword analyst, wave of 4) → strategy (candidates → LLM → simulation) →
//   work plan → dashboard
const fs = require('fs');
const path = require('path');
const db = require('../db');
const C = require('./connectors');
const K = require('./keywords');
const R = require('./rank');
const A = require('./audits');
const P = require('./plan');
const probe = require('./probe');
const models = require('./models');
const agents = require('./agents');

const live = new Map();   // runId → { cancel, log, listeners, startedAt }
const RUNS_DIR = path.join(db.DATA_DIR, 'runs');

function emit(runId, msg, extra = {}) {
  const L = live.get(runId);
  // Log lines reach the browser: engine details are scrubbed at the source.
  const line = { t: Date.now(), msg: require("./engine").scrub(msg), ...extra };
  if (L) {
    L.log.push(line); if (L.log.length > 600) L.log.splice(0, L.log.length - 600);
    for (const fn of L.listeners) { try { fn(line); } catch { /* listener gone */ } }
  }
}
function subscribe(runId, fn) {
  const L = live.get(runId);
  if (!L) return () => {};
  L.listeners.add(fn);
  return () => L.listeners.delete(fn);
}
const logOf = runId => (live.get(runId) || {}).log || [];
// A run stays in `live` for 30 s after it ends (so its log can still be read),
// but it is no longer RUNNING once it has finished.
const isRunning = runId => live.has(runId) && !live.get(runId).finished;
const running = () => [...live.keys()];

function stop(runId) {
  const L = live.get(runId);
  if (!L) return false;
  L.cancel.cancelled = true;
  emit(runId, 'Stop requested — finishing the current step and keeping what was measured.');
  return true;
}

const setting = (k, d) => { const v = db.getSetting(k); return v === '' || v == null ? d : (typeof d === 'number' ? Number(v) : v); };

const DIRECTORY = /play\.google|apps\.apple|google\.com|microsoft\.com\/store|bikedekho|bikewale|carwale|cardekho|zigwheels|91wheels|autocarindia|evindia|ackodrive|droom|olx|quikr|facebook|instagram|linkedin|twitter|x\.com|youtube|wikipedia|justdial|indiamart|crunchbase|glassdoor|ambitionbox|zaubacorp|tofler|amazon|flipkart|clutch|goodfirms|sortlist|quora|reddit|medium|pinterest|naukri|indeed|zoominfo|tracxn|owler|g2\.com|designrush|bloomberg|economictimes|yourstory/;
async function verifySite(domain, name) {
  try {
    const r = await fetch(`https://${domain}/`, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/141 Safari/537.36' } });
    if ([401, 403, 429, 503].includes(r.status)) return 'unverifiable';   // bot protection, not a wrong domain
    if (r.status >= 400) return false;
    const html = (await r.text()).slice(0, 200000).toLowerCase();
    const toks = String(name).toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3);
    return toks.length ? toks.some(t => html.includes(t)) : true;
  } catch { return false; }
}
async function resolveCompetitors(project, ctx, say) {
  const out = (project.competitors || []).map(c => {
    let domain = c.domain ? C.hostOf(c.domain) : '';
    if (!domain && /\.[a-z]{2,}$/i.test(c.name || '')) domain = C.hostOf(c.name);
    return { name: c.name || domain, domain, via: domain ? 'given' : '' };
  });
  // The official site, not the first hit: dealers and resellers often outrank the brand
  // ("khivrajchetak.com" above "chetak.com"). Among the top non-directory results,
  // prefer a domain whose name IS one of the company's words, then one that starts
  // with it; only then fall back to the first result.
  const pick = (s, name) => {
    const org = ((s && s.organic) || []).filter(o => o.domain && !DIRECTORY.test(o.domain)).slice(0, 10);
    const words = K.tokens(name || '').filter(w => w.length >= 3 && !K.GENERIC.has(w));
    const label = d => String(d).replace(/^www\./, '').split('.')[0].replace(/-/g, '');
    const score = o => { const l = label(o.domain); if (words.some(w => l === w)) return 3; if (words.length > 1 && l === words.join('')) return 3; if (words.some(w => l.startsWith(w))) return 2; if (words.some(w => l.includes(w))) return 1; if (words.some(w => o.domain.replace(/-/g, '').includes(w)) && o.domain.replace(/^www\./, '').split('.').length <= 3) return 1; return 0; };
    return org.map((o, i) => ({ o, sc: score(o), i })).sort((a, b) => b.sc - a.sc || a.i - b.i)[0]?.o;
  };
  const todo = () => out.filter(c => !c.domain);
  if (todo().length && C.available().dfs) {
    const list = todo();
    const pages = await require('./serp').live(list.map(c => ({ keyword: `${c.name} official website`, device: 'desktop', depth: 10 })), { loc: ctx.loc, lang: ctx.lang }).catch(() => []);
    list.forEach((c, i) => { const h = pick(pages[i] && !pages[i].error ? pages[i] : null, c.name); if (h) Object.assign(c, { domain: h.domain, via: 'Google SERP (DataForSEO)' }); });
  }
  if (todo().length && C.available().apify && !C.available().dfs) {
    say(`Resolving ${todo().length} competitor domains through Google (Apify)…`);
    try {
      const serps = await C.apifySerp(todo().map(c => `${c.name} ${project.category || ''} official website`.trim()), ctx.iso2, ctx.lang, 10);
      for (const c of todo()) {
        const s = (serps || []).find(x => x.keyword.startsWith(String(c.name).toLowerCase()));
        const h = pick(s, c.name);
        if (h) Object.assign(c, { domain: h.domain, via: 'Google SERP (Apify)' });
      }
    } catch (e) { say(`Apify resolution failed: ${e.message}`); }
  }
  if (todo().length && C.available().ai) {
    try {
      const a = models.assignment().resolve;
      const r = await require('./llm').runAgent('resolve', a, 'Return the official website domain for each company. If unsure, return an empty string. JSON only.',
        `Category: ${project.category}. Market: ${project.geo}.\nCompanies: ${JSON.stringify(todo().map(c => c.name))}\nReturn {"domains": {"<company>": "domain.tld"}}`, { maxTokens: 1500 });
      for (const c of todo()) { const d = ((r.data || {}).domains || {})[c.name]; if (d) Object.assign(c, { domain: C.hostOf(d), via: 'model suggestion', needsCheck: true }); }
    } catch (e) { say(`Model resolution failed: ${e.message}`); }
  }
  // Anything not given by the user is checked: the homepage must answer and mention the name.
  for (const c of out) if (c.domain && c.via !== 'given' && !(await verifySite(c.domain, c.name))) { say(`Rejected ${c.domain} for ${c.name} — the site does not answer or does not mention the name`); c.domain = ''; c.via = ''; }
  const seen = new Set();
  return out.map(c => ({ name: c.name, domain: c.domain, resolved: !!c.domain && c.via !== 'given', via: c.via }))
    .filter(c => { if (!c.domain) return true; if (seen.has(c.domain)) { say(`${c.name} resolves to ${c.domain}, already in the set — counted once`); return false; } seen.add(c.domain); return true; });
}

// Every audit holds an AI-engine lease for its whole duration (plan v4 §10) and
// pre-warms the engine while the crawl runs on the CPU, so the first AI step
// does not wait for a cold start. All data pulls are attributed to the run.
async function run(runId, opts = {}) {
  const engine = require('./engine'), store = require('./store');
  const project = (db.getRun(runId) || {}).project_id;
  return engine.withLease({ holder: `run:${runId}`, kind: 'audit', tenant: String(project || '') }, () => {
    engine.wake('audit started').catch(() => { /* reported on the first AI step */ });
    return store.runWith({ run_id: runId }, () => runInner(runId, opts));
  });
}
async function runInner(runId, { resume = false } = {}) {
  // A finished run's entry is only kept for its log; a new start replaces it.
  if (isRunning(runId)) throw new Error('This run is already in progress.');
  const runRow = db.getRun(runId);
  if (!runRow) throw new Error('Run not found');
  const cancel = { cancelled: false };
  const entry = { cancel, log: [], listeners: new Set(), startedAt: Date.now() };
  live.set(runId, entry);
  try { require('./http').statsReset(); } catch { /* */ }
  db.updateRun(runId, { status: 'running', error: '', started_at: runRow.started_at || new Date().toISOString() });
  const dir = path.join(RUNS_DIR, String(runId));
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const say = (m, extra) => emit(runId, m, extra);
  let cost = 0;
  const STAGES = ['resolve', 'collect', 'render', 'keywords', 'rankings', 'audits', 'portfolio', 'agents', 'strategy', 'workplan', 'dashboard'];
  const stage = async (name, fn) => {
    if (cancel.cancelled) throw Object.assign(new Error('stopped'), { stopped: true });
    const have = resume ? db.getStage(runId, name) : null;
    // A full-site crawl's pages live in the run folder (pages.jsonl), not in
    // the database row — reload them from there.
    if (have && have.crawl && have.crawl.pages_file && !(have.crawl.pages || []).length) have.crawl.pages = probe.readJSONL(have.crawl.pages_file);
    if (have) { say(`✓ ${name}: reusing saved results`); return have; }
    db.updateRun(runId, { stage: name, progress: STAGES.indexOf(name) / STAGES.length });
    say(`▶ ${name}`, { stage: name });
    const s0 = Date.now();
    const out = await fn();
    // A stage interrupted by Stop holds partial data — never save it as complete.
    if (cancel.cancelled) throw Object.assign(new Error('stopped'), { stopped: true });
    const toSave = out && out.crawl && out.crawl.pages_file ? { ...out, crawl: { ...out.crawl, pages: [], pages_count: (out.crawl.pages || []).length } } : out;
    db.saveStage(runId, name, toSave, Date.now() - s0);
    say(`✓ ${name} (${Math.round((Date.now() - s0) / 1000)}s)`, { stage: name, done: true });
    return out;
  };

  // Optional stages never fail the run. resolve, collect and audits are the report's
  // foundation and stay strict; every other stage, if it throws, is logged with its error,
  // replaced by an honest empty result of the same shape, and listed as a warning on the
  // run (which then finishes as "done with warnings"; Resume re-runs only that stage).
  const warnings = [];
  const soft = async (name, fn, fallback) => {
    try { return await stage(name, fn); }
    catch (e) {
      if (e.stopped || cancel.cancelled) throw e;
      console.error(`[run ${runId}] stage ${name} failed:`, e);
      warnings.push({ stage: name, error: String(e.message || e).slice(0, 200) });
      say(`⚠ ${name}: ${String(e.message || e).slice(0, 160)} — the run continues without it (Resume retries this stage).`, { stage: name, done: true, warn: true });
      return typeof fallback === 'function' ? fallback(e) : fallback;
    }
  };
  try {
    const project = runRow.brief;
    const loc = C.locale(project.geo);
    const domain = C.hostOf(project.url);
    const ctx = { project, projectId: runRow.project_id, domain, loc: loc.code, iso2: loc.iso2, lang: project.language || 'en', dir, cancel,
      allowSeleniumSerp: setting('selenium_serp', 'on') === 'on', seleniumSerpMax: setting('selenium_serp_max', 25), seleniumEngine: setting('selenium_engine', 'bing'),
      historyCap: setting('history_cap', 120), serpPages: setting('serp_pages', 2), serpDevice: setting('serp_device', 'mobile'), serpCities: setting('serp_cities', 6) };
    const pers = R.periods(runRow);
    ctx.periods = pers;
    say(`${project.brand} · ${domain} · ${pers.map(p => `${p.key}: ${p.label}${p.live ? ' (live)' : ' (historical)'}`).join(' vs ')}`);
    say('Testing every connector live (configured is not the same as working)…');
    const tests = await C.testAll().catch(() => ({}));
    for (const [n, t] of Object.entries(tests)) if (!t.ok && !/not set/.test(t.detail)) say(`⚠ ${n}: ${t.detail} — not used in this run`);
    const av = C.available();
    say(`Connectors: ${Object.entries(av).map(([k, v]) => `${k} ${v ? '✓' : '—'}`).join(' · ')}`);
    await models.refresh().catch(() => {});
    const assign = models.assignment();

    /* 1. resolve ------------------------------------------------------------------ */
    const resolved = await stage('resolve', async () => {
      const comps = await resolveCompetitors(project, ctx, say);
      for (const c of comps) say(c.domain ? `Competitor ${c.name} → ${c.domain}${c.resolved ? ` (${c.via}, verified)` : ''}` : `Competitor ${c.name}: domain unknown — excluded from measurements`);
      const seeds = project.seeds && project.seeds.length ? project.seeds : K.seedsFrom(project.narrative, project.category);
      let gscAcc = [], ga4Acc = [], gscErr = '';
      if (av.windsor || av.google) {
        const [g, a] = await Promise.all([C.gsc.accounts(), av.windsor ? C.ga4.accounts() : Promise.resolve({ ok: false, accounts: [] })]);
        // Accounts pinned on the project win; otherwise match by host / brand name.
        gscAcc = (project.gsc_accounts || []).length ? project.gsc_accounts : g.ok ? C.matchAccounts(g.accounts, project.brand, domain).map(x => x.id) : [];
        ga4Acc = (project.ga4_accounts || []).length ? project.ga4_accounts : a.ok ? C.matchAccounts(a.accounts, project.brand, domain).map(x => x.id) : [];
        if (ga4Acc.length > 1 && !(project.ga4_accounts || []).length) {
          const top = a.accounts.filter(x => ga4Acc.includes(x.id)).sort((p, q) => q.volume - p.volume)[0];
          say(`${ga4Acc.length} GA4 properties match "${project.brand}" — summing them would double-count, so using the largest (${top.name}). Pin the right property on the project to override.`);
          ga4Acc = [top.id];
        }
        if (!gscAcc.length && g.ok) say(`Search Console sites on this Windsor workspace: ${g.accounts.map(x => x.name).join(', ')}`);
        if (!g.ok) gscErr = g.error || g.code;
        say(`Search Console accounts for ${domain}: ${gscAcc.length ? gscAcc.join(', ') : 'none matched' + (gscErr ? ` (${gscErr})` : '')} · GA4: ${ga4Acc.length ? ga4Acc.length + ' matched' : 'none matched'}`);
      }
      // Competitor domains are remembered per brand: a resolution that misses one
      // this time (resolution is a search, not a constant) reuses the domain an
      // earlier run found, so runs stay comparable.
      const memKey = `comp|${String(project.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
      const mem = db.getLabels([memKey])[memKey] || {};
      const nameKey = n => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!Object.keys(mem).length) {
        // First use: learn from every earlier run of the same brand.
        for (const r of db.db.prepare('SELECT id, brief FROM runs WHERE id <> ? ORDER BY id').all(runId)) {
          let b = {}; try { b = JSON.parse(r.brief || '{}'); } catch { /* */ }
          if (String(b.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '') !== memKey.slice(5)) continue;
          for (const c of ((db.getStage(r.id, 'resolve') || {}).competitors || [])) if (c.domain) mem[nameKey(c.name)] = c.domain;
        }
      }
      for (const c of comps) { if (!c.domain && mem[nameKey(c.name)]) { c.domain = mem[nameKey(c.name)]; c.resolved_from = 'earlier run'; say(`Competitor ${c.name}: ${c.domain} (remembered from an earlier run)`); } }
      for (const c of comps) if (c.domain) mem[nameKey(c.name)] = c.domain;
      db.setLabels({ [memKey]: mem });
      return { competitors: comps, seeds, gscAccounts: gscAcc, ga4Accounts: ga4Acc };
    });
    ctx.competitorDomains = [...new Set(resolved.competitors.filter(c => c.domain && c.domain !== domain).map(c => c.domain))];
    ctx.project = { ...project, seeds: resolved.seeds, competitors: resolved.competitors };

    /* 2. collect --------------------------------------------------------------------- */
    // Two branches run side by side from here: the whole-site crawl (minutes,
    // paced by the site) → render, and ranked keywords + Search Console →
    // keywords → rankings, which need nothing from the crawl. They join at the
    // audits. Ranked keywords + Search Console are kept as the `inputs` stage
    // the moment they are in, so a resume rebuilds nothing from different data.
    let inputsOk, inputsFail;
    const inputsP = new Promise((res, rej) => { inputsOk = res; inputsFail = rej; });
    inputsP.catch(() => {});   // the rankings branch reports it
    const collectP = stage('collect', async () => {
      // Saved inputs are reused only while the keywords built from them are
      // still saved (a restart from "collect" clears those, and re-fetches).
      const savedIn = resume && db.getStage(runId, 'keywords') ? db.getStage(runId, 'inputs') : null;
      if (savedIn) say('✓ ranked keywords + Search Console: reusing saved results');
      // max_pages 0 = the whole site (every sitemap URL + every linked page).
      const maxPages = Number(setting('max_pages', 0)), compPages = setting('competitor_pages', 40);
      // Incremental: the newest earlier crawl of the same domain; pages whose
      // sitemap <lastmod> predates it are reused rather than re-fetched.
      const latest = path.join(db.DATA_DIR, 'crawls', domain, 'pages.jsonl');   // newest full crawl of this domain
      // An audit reports the site as it is TODAY, so every page is fetched afresh. crawl_reuse=on
      // restores the rolling refresh (≤ 7-day-old pages reused) for very large sites.
      const prev = setting('crawl_reuse', 'off') !== 'on' ? null : (() => {
        if (fs.existsSync(latest)) return latest;
        const ids = db.db.prepare('SELECT id, brief FROM runs WHERE id <> ? ORDER BY id DESC').all(runId);
        for (const r of ids) { let b = {}; try { b = JSON.parse(r.brief || '{}'); } catch { /* */ } const f = path.join(RUNS_DIR, String(r.id), 'crawl-brand', 'pages.jsonl');
          if (C.hostOf(b.url || b.domain || '') === domain && fs.existsSync(f)) return f; }
        return null;
      })();
      // No timed GPU pre-warm: a guess from the last crawl's length fired minutes before or
      // after it was needed (run 9: the GPU sat warm and billing while the crawl ran on).
      // The cached-model endpoint starts in ~2 s, so the AI phase (below) warms it exactly
      // when the first write-ups go out, and the Claude drafts cover the boot.
      const brandCrawl = (async () => {
        say(`Crawling ${project.url} with Scrapy (${maxPages ? `up to ${maxPages} pages` : 'the whole site — every sitemap URL and linked page'}, robots.txt obeyed, AutoThrottle)${prev ? ' · reusing pages unchanged since the last crawl' : ''}…`);
        let n = 0;
        const c = await probe.crawl(project.url, path.join(dir, 'crawl-brand'), { max: maxPages, mode: 'full', cancel, prev, timeoutS: setting('crawl_timeout_s', maxPages ? 900 : 3600) });
        c.pages_file = path.join(dir, 'crawl-brand', 'pages.jsonl');
        // Keep this crawl as the domain's latest, for the next run's rolling refresh.
        try { const cd = path.dirname(latest); fs.mkdirSync(cd, { recursive: true }); for (const f of ['pages.jsonl', 'summary.json']) { const src = path.join(dir, 'crawl-brand', f); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(cd, f + '.tmp')), fs.renameSync(path.join(cd, f + '.tmp'), path.join(cd, f)); } } catch (e) { say(`Could not keep the crawl for reuse: ${e.message}`); }
        n = c.pages.length;
        const sm = (c.summary.sitemap_urls || []).length;
        say(`Brand crawl: ${n} URLs, ${c.summary.html_pages || 0} HTML pages in ${c.summary.seconds || '?'}s${c.summary.reused ? ` (${c.summary.reused} pages${c.summary.reused_redirects ? ` + ${c.summary.reused_redirects} redirects` : ''} reused unchanged)` : ''}${sm ? ` · sitemap lists ${sm} URLs` : ''}${c.summary.reason && c.summary.reason !== 'finished' ? ` (${c.summary.reason})` : ''}`);
        if ((c.summary.html_pages || 0) < 2 && av.apify) say('Our crawler was refused or got almost nothing — the site may block non-browser clients. The render probe (real Chrome) still measures the sampled pages.');
        return c;
      })();
      const compCrawls = (async () => {
        const out = {};
        for (const d of ctx.competitorDomains) {
          if (cancel.cancelled) break;
          const c = await probe.crawl(`https://${d}/`, path.join(dir, `crawl-${d}`), { max: compPages, mode: 'light', cancel, timeoutS: 240 });
          out[d] = { pages: c.pages.filter(p => p.status === 200).map(p => ({ url: p.url, status: p.status, words: p.words, title: p.title, jsonld: p.jsonld, h1: p.h1, schema_hint: p.microdata })), summary: { html_pages: c.summary.html_pages } };
          say(`Competitor crawl ${d}: ${c.summary.html_pages || 0} pages`);
        }
        return out;
      })();
      const backlinks = (async () => {
        if (!av.ahrefs && !av.dfs) return null;
        say('Backlinks: Ahrefs + DataForSEO for brand and competitors…');
        const cleanRows = {};
        const one = async d => {
          const o = { domain: d };
          const tryIt = async (label, p, f) => { try { const r = await p; if (r) f(r); } catch (e) { o.errors = [...(o.errors || []), `${label}: ${e.message.slice(0, 120)}`]; } };
          await Promise.all([
            tryIt('ahrefs dr', C.ahrefs.domainRating(d), r => { o.dr = r.dr; }),
            tryIt('ahrefs stats', C.ahrefs.backlinksStats(d), r => { o.refdomains = r.refdomains; o.backlinks = r.live; }),
            tryIt('ahrefs metrics', C.ahrefs.metrics(d, ctx.iso2), r => { o.org_traffic = r.org_traffic; o.org_keywords = r.org_keywords; }),
            tryIt('dfs clean', C.dfs.cleanRefdomains(d), r => { o.refdomains_clean = r.total; cleanRows[d] = r.rows; }),
            tryIt('dfs summary', C.dfs.backlinkSummary(d), r => { o.rank = r.rank; o.refdomains_dfs = r.refdomains; if (o.refdomains == null) o.refdomains = r.refdomains; if (o.backlinks == null) o.backlinks = r.backlinks; o.spam_score = r.spam_score; o.dofollow_ratio = r.refdomains ? 1 - (r.refdomains_nofollow || 0) / r.refdomains : null; })
          ]);
          return o;
        };
        const brand = await one(domain);
        const competitors = [];
        for (const d of ctx.competitorDomains) competitors.push(await one(d));
        let refdomains = [], anchors = [], broken = [], linkGap = [], toxic = [], toxicSample = 0;
        try { refdomains = (await C.ahrefs.refdomains(domain, 400)) || (await C.dfs.referringDomains(domain, 400)) || []; } catch (e) { try { refdomains = (await C.dfs.referringDomains(domain, 400)) || []; } catch { /* none */ } }
        try { anchors = (await C.ahrefs.anchors(domain, 150)) || (await C.dfs.anchors(domain, 150)) || []; } catch { try { anchors = (await C.dfs.anchors(domain, 150)) || []; } catch { /* none */ } }
        try { broken = (await C.ahrefs.brokenBacklinks(domain, 100)) || []; } catch { /* next source */ }
        try { if (!broken.length && av.dfs) broken = (await C.dfs.brokenBacklinks(domain, 200)) || []; } catch { /* optional */ }
        // Sites linking to 2+ competitors but not the brand, from each competitor's clean referring domains.
        // (The intersection endpoint only returns domains linking to ALL the targets it is given.)
        {
          const mine = new Set([...(cleanRows[domain] || []), ...refdomains].map(r => r.domain)), own = new Set([domain, ...ctx.competitorDomains]), seen = new Map();
          for (const d of ctx.competitorDomains) for (const r of cleanRows[d] || []) { if (mine.has(r.domain) || own.has(r.domain)) continue; const g = seen.get(r.domain) || { domain: r.domain, rank: r.rank, competitors: [] }; g.competitors.push(d); seen.set(r.domain, g); }
          linkGap = [...seen.values()].map(g => ({ ...g, links_to: g.competitors.length })).filter(g => g.links_to >= 2).sort((a, b) => (b.links_to - a.links_to) || ((b.rank || 0) - (a.rank || 0))).slice(0, 300);
        }
        try {
          const dfsRef = await C.dfs.referringDomains(domain, 400);
          toxic = (dfsRef || []).filter(r => r.spam >= 30).map(r => ({ domain: r.domain, spam: r.spam, rank: r.rank }));
          toxicSample = (dfsRef || []).length;
        } catch { /* optional */ }
        // Link velocity between the periods (refdomains at each period end).
        let velocity = null;
        {
          // Change in referring domains over the audit: between the periods, or across the studied months.
          // Ahrefs history when the plan allows it, else DataForSEO's.
          const start = pers.length === 2 ? pers[0].to : pers[0].from, end = pers[pers.length - 1].to;
          velocity = {};
          for (const d of [domain, ...ctx.competitorDomains]) {
            let h = [], src = 'ahrefs refdomains history';
            try { h = (await C.ahrefs.refdomainsHistory(d, start, end)) || []; } catch { h = []; }
            if (!h.length && av.dfs) { src = 'DataForSEO backlink history'; try { h = (await C.dfs.backlinkTimeseries(d, `${start.slice(0, 7)}-01`, end)) || []; } catch { h = []; } }
            const at = date => { const x = h.filter(r => r.date <= date).sort((a, b) => b.date.localeCompare(a.date))[0]; return x ? x.refdomains : null; };
            const first = [...h].sort((a, b) => a.date.localeCompare(b.date))[0];
            const a = at(start) ?? (first ? first.refdomains : null), b = at(end);
            velocity[d === domain ? 'brand' : d] = { a, b, change: a != null && b != null ? b - a : null, source: src };
          }
        }
        say(`Backlinks: brand ${brand.refdomains ?? '?'} ref. domains (DR ${brand.dr ?? '?'}); link gap ${linkGap.length} domains`);
        return { brand, competitors, refdomains, anchors, broken, linkGap, toxic, toxic_sample: toxicSample, velocity };
      })();
      ctx.linksP = backlinks;   // strategy starts as soon as backlinks are in, during the crawl
      const rankedTotals = {};
      const ranked = savedIn ? Promise.resolve(savedIn.ranked || {}) : (async () => {
        const out = {};
        for (const d of [domain, ...ctx.competitorDomains]) {
          out[d] = [];
          try { if (av.dfs) { const all = await C.dfs.rankedKeywordsAll(d, ctx.loc, ctx.lang, { pages: d === domain ? setting('ranked_pages_brand', 5) : setting('ranked_pages_competitor', 2) }); out[d] = all.rows; rankedTotals[d] = { total: all.total, fetched: all.rows.length }; } } catch { /* next source */ }
          try { if (!out[d].length && av.ahrefs) out[d] = (await C.ahrefs.organicKeywords(d, ctx.iso2, C.ymd(new Date()), 1000)) || []; } catch { /* next source */ }
          try { if (!out[d].length && av.keywordPlanner && setting('kp_ranked', 'on') === 'on') out[d] = (await C.kp.ranked(d, ctx.iso2, ctx.lang, 1000)) || []; } catch (e) { say(`Ranked keywords for ${d}: ${e.message}`); }
        }
        say(`Ranked keywords: ${Object.entries(out).map(([d, r]) => `${d} ${r.length}`).join(' · ')}`);
        return out;
      })();
      const gsc = savedIn ? Promise.resolve(savedIn.gsc || {}) : (async () => {
        if (!resolved.gscAccounts.length) return {};
        const out = {};
        for (const per of pers) {
          say(`Search Console ${per.label}…`);
          try { out[per.key] = await R.gscFor(project, resolved.gscAccounts, per); } catch (e) { out[per.key] = { ok: false, error: e.message }; }
          const g = out[per.key];
          if (g && g.ok) say(`Search Console ${per.key}: ${(g.siteTotals || g.totals).clicks.toLocaleString()} clicks · ${g.queries.length.toLocaleString()} queries (complete list${g.coverage && g.coverage.clicks_pct != null ? `; they explain ${g.coverage.clicks_pct}% of clicks, Google anonymises the rest` : ''})`);
        }
        return out;
      })();
      const ga4 = (async () => {
        if (!resolved.ga4Accounts.length) return {};
        const out = {};
        for (const per of pers) {
          try {
            const r = await C.ga4.channels(resolved.ga4Accounts, per.gscFrom || per.from, per.gscTo || per.to);
            if (r.ok) {
              const by = {};
              for (const x of r.rows) { const k = x.session_default_channel_group || 'Unknown'; const b = by[k] || (by[k] = { sessions: 0, engaged: 0, conversions: 0 }); b.sessions += Number(x.sessions) || 0; b.engaged += Number(x.engaged_sessions) || 0; b.conversions += Number(x.conversions) || 0; }
              out[per.key] = { ok: true, channels: by, organic: by['Organic Search'] || null };
            } else out[per.key] = { ok: false, error: r.error };
          } catch (e) { out[per.key] = { ok: false, error: e.message }; }
        }
        return out;
      })();
      Promise.all([ranked, gsc]).then(([rk, g]) => {
        // Partial data from a Stop is never kept as inputs.
        if (!savedIn && !cancel.cancelled) db.saveStage(runId, 'inputs', { ranked: rk, gsc: g });
        inputsOk({ ranked: rk, gsc: g });
      }, inputsFail);
      // First-party sources beside the crawl (APIs only — no load on the site): Bing
      // Webmaster Tools and Google Business Profile, each for both periods. A source that
      // is not connected is reported as such, never estimated.
      const firstP = (async () => {
        const out = {}, fp = require('./firstparty'), G = require('./google'), inP = (d, p) => d >= (p.gscFrom || p.from) && d <= (p.gscTo || p.to);
        // Bing, Business Profile and Merchant reports finalise late like Search Console, so they read the same lagged window.
        const lagged = pers.map(p => ({ key: p.key, from: p.gscFrom || p.from, to: p.gscTo || p.to }));
        await Promise.all([
          require('./keys').has('bing_wmt_key') ? fp.bingFor(domain).then(b => {
            if (b.ok) b.periods = Object.fromEntries(pers.map(p => { const d = b.daily.filter(x => inP(x.date, p)); return [p.key, { clicks: d.reduce((a, x) => a + (x.clicks || 0), 0), impressions: d.reduce((a, x) => a + (x.impressions || 0), 0), days: d.length }]; }));
            out.bing = b; say(b.ok ? `Bing Webmaster Tools: ${b.totals.clicks.toLocaleString('en-IN')} clicks over ${b.totals.days} days (first-party)` : `Bing Webmaster Tools: ${b.error}`);
          }).catch(e => { out.bing = { ok: false, error: e.message }; say(`Bing Webmaster Tools: ${e.message}`); }) : (out.bing = { ok: false, error: 'not connected (add the Bing Webmaster API key in Settings)' }),
          G.connected(G.SCOPES.gbp[0]) ? G.gbpFor(domain, project.brand, lagged).then(g => {
            out.gbp = g; say(g.ok ? `Business Profile: ${g.locations} locations${g.capped ? ` (top ${g.read} read)` : ''} · rating ${g.reviews.avg_rating ?? '—'} from ${g.reviews.total} reviews` : `Business Profile: ${g.error}`);
          }).catch(e => { out.gbp = { ok: false, error: e.message }; say(`Business Profile: ${e.message}`); }) : (out.gbp = { ok: false, error: 'not connected (Settings → Google → Connect Business Profile)' }),
          G.connected(G.SCOPES.merchant[0]) ? G.merchantFor(domain, lagged).then(m => {
            out.merchant = m; say(m.ok ? `Merchant Center: ${m.products} products · ${m.disapproved} disapproved · ${m.with_issues} with issues` : `Merchant Center: ${m.error}`);
          }).catch(e => { out.merchant = { ok: false, error: e.message }; say(`Merchant Center: ${e.message}`); }) : (out.merchant = { ok: false, error: 'not connected (Settings → Google → Connect Merchant Center)' })
        ]);
        return out;
      })();
      // Estimated organic traffic and ranking keywords, month by month (DataForSEO Labs): one method
      // for every brand and both periods. It is the honest yardstick when Search Console is absent,
      // and always the like-for-like read on competitors.
      const organicP = (async () => {
        if (!av.dfs) return {};
        const out = {};
        await Promise.all([domain, ...ctx.competitorDomains].map(async d => {
          try {
            const months = ((await C.dfs.historicalRankOverview(d, ctx.loc, ctx.lang)) || []).filter(x => x.y && x.m).sort((a, b) => (a.y - b.y) || (a.m - b.m));
            if (!months.length) { out[d] = { months: [], latest: null, periods: {} }; return; }
            const ym = s => Number(String(s).slice(0, 4)) * 12 + Number(String(s).slice(5, 7));
            const inP = p => months.filter(x => x.y * 12 + x.m >= ym(p.from) && x.y * 12 + x.m <= ym(p.to));
            const avg = (l, k) => (l.length ? Math.round(l.reduce((a, x) => a + (Number(x[k]) || 0), 0) / l.length) : null);
            const endYm = ym(pers[pers.length - 1].to), upTo = months.filter(x => x.y * 12 + x.m <= endYm);   // a past-dated audit reads that date, not today
            out[d] = { latest: upTo[upTo.length - 1] || null, months: upTo.slice(-26), periods: Object.fromEntries(pers.map(p => { const l = inP(p); return [p.key, l.length ? { etv: avg(l, 'etv'), keywords: avg(l, 'count'), top3: avg(l, 'top3'), top10: avg(l, 'top10'), months: l.length } : null]; })) };
          } catch (e) { out[d] = { months: [], latest: null, periods: {}, error: String(e.message).slice(0, 120) }; }
        }));
        // The current figure comes from the estimate that tracked real clicks best; months stay one series for trends.
        // A past-dated audit keeps that month's figure.
        if (pers[pers.length - 1].live) {
          try {
            const now = await C.dfs.bulkTraffic([domain, ...ctx.competitorDomains], ctx.loc, ctx.lang);
            for (const [d, b] of Object.entries(now)) if (out[d] && b.etv != null) out[d].latest = { ...(out[d].latest || {}), etv: b.etv, count: b.count ?? (out[d].latest || {}).count, etv_source: 'bulk traffic estimation' };
          } catch { /* the monthly figure stands */ }
        }
        const me = out[domain];
        if (me && me.latest) say(`Estimated organic visibility (DataForSEO): ${me.latest.count ?? 0} ranking keywords · about ${Math.round(me.latest.etv || 0).toLocaleString('en-IN')} clicks/mo (a third-party estimate)`);
        return out;
      })().catch(() => ({}));
      // Google Business listings + Google Shopping for the brand and every competitor
      // (DataForSEO + a paced browser check of the live Google pages) — Google's servers
      // only, never the brand's site, so it runs alongside the crawl at no cost in time.
      const lmP = require('./localmerchant').collect({ project, domain, competitors: resolved.competitors, cities: R.CITIES[ctx.iso2] || [], locationCode: ctx.loc, dir: path.join(dir, 'places'), say, cancel,
        places: setting('places_check', 'on') === 'on', maxCities: setting('places_cities', 2) }).catch(e => ({ error: e.message }));
      const [crawl, competitorCrawls, links, rankedKw, gscData, ga4Data, firstParty, localMerchant, organic] = await Promise.all([brandCrawl, compCrawls, backlinks, ranked, gsc, ga4, firstP, lmP, organicP]);
      // Every brand with both real clicks and the estimate sharpens the accuracy shown on brands without Search Console.
      try {
        const gb = (gscData || {}).B, est = ((organic || {})[domain] || {}).latest;
        if (gb && gb.ok && est && est.etv > 0) {
          const days = Math.max(1, Math.round((new Date(gb.to) - new Date(gb.from)) / 864e5) + 1), real = Math.round((gb.siteTotals || gb.totals).clicks * 30 / days);
          if (real > 0) db.setLabels({ [`trafficcal|${domain}`]: { domain, real, est: Math.round(est.etv), ratio: Math.round(100 * est.etv / real) / 100, at: R.today() } });
        }
      } catch { /* never fails an audit */ }
      return { crawl, competitorCrawls, links, ranked: rankedKw, gsc: gscData, ga4: ga4Data, firstParty, localMerchant, organic, rankedTotals };
    });
    // A saved collect carries the inputs itself; the separate copy is then dropped.
    collectP.then(c => { inputsOk({ ranked: c.ranked, gsc: c.gsc }); db.clearStage(runId, 'inputs'); }, inputsFail);

    // Wait for every branch, then fail with the first error (work a healthy
    // branch saved is kept for Resume; nothing keeps running unobserved).
    const settle = async ps => {
      const rs = await Promise.allSettled(ps);
      const bad = rs.find(r => r.status === 'rejected');
      if (bad) throw bad.reason;
      return rs.map(r => r.value);
    };

    /* 3. render + PageSpeed (crawl branch) ----------------------------------------------- */
    const crawlBranch = (async () => {
    // Rendering needs only a sample of URLs. When an earlier run of this domain (≤ 14
    // days) rendered its sample, the same pages are rendered NOW, alongside the crawl
    // (live pages either way); otherwise the sample comes from this crawl, after it.
    const doRender = async (sample, psiReady) => {
      let psiP = psiReady || Promise.resolve([]);
      if (!psiReady && av.psi) {
        say(`PageSpeed Insights (mobile, CrUX field + Lighthouse) for ${Math.min(6, sample.length)} pages…`);
        psiP = Promise.all(sample.slice(0, 6).map(u => C.psi(u, 'mobile').catch(e => ({ url: u, error: e.message }))));
      }
      // After the crawl the site is idle: 3 browsers at a time (2 if rendering during a crawl).
      const workers = setting('render_workers', earlyRender ? 2 : 3);
      process.env.SP_RENDER_WORKERS = String(workers);
      say(`Rendering ${sample.length} pages in Chrome (Selenium + DevTools coverage, ${workers} browsers at a time)…`);
      const r = await probe.render(sample, path.join(dir, 'render'), { cancel, onLine: l => l.progress && say(`Chrome ${l.progress}/${l.of}: ${l.url}`) });
      if (r.exit) say(`Render probe ended with an error: ${(r.stderr || '').split('\n').slice(-2).join(' ')}`);
      let pages = (r.pages || []).filter(p => p && !p.error);
      const failed = sample.filter(u => !pages.some(p => p.url === u || p.final_url === u));
      if (failed.length && !cancel.cancelled) {
        say(`Re-rendering ${failed.length} page(s) that did not render (one browser, longer limits)…`);
        process.env.SP_RENDER_WORKERS = '1'; process.env.SP_RENDER_SLOW = '1';
        try {
          const r2 = await probe.render(failed, path.join(dir, 'render-retry'), { cancel, onLine: l => l.progress && say(`Chrome retry ${l.progress}/${l.of}: ${l.url}`) });
          pages = [...pages, ...((r2.pages || []).filter(p => p && !p.error))];
        } finally { delete process.env.SP_RENDER_SLOW; process.env.SP_RENDER_WORKERS = String(workers); }
      }
      const stillFailed = sample.filter(u => !pages.some(p => p.url === u || p.final_url === u));
      for (const u of stillFailed) { const rec = (r.pages || []).find(p => p && p.url === u); if (rec) pages.push(rec); }
      if (stillFailed.length) say(`Render: ${pages.length - stillFailed.length} of ${sample.length} pages rendered; ${stillFailed.length} still failed — rendering-based findings cover the rendered pages only.`);
      let psi = await psiP;
      const psiFail = psi.filter(x => x && x.error);
      if (psiFail.length && av.psi) { const again = await Promise.all(psiFail.map(x => C.psi(x.url, 'mobile').catch(e => ({ url: x.url, error: e.message })))); psi = [...psi.filter(x => x && !x.error), ...again]; }
      if (!av.psi) say('PageSpeed Insights skipped: no working Google API key — lab performance findings need it.');
      return { render: { pages, mobile_home: r.mobile_home || null, failed: stillFailed, sample_from: sample.from || 'this crawl' }, psi: psi.filter(x => x && !x.error), psiErrors: psi.filter(x => x && x.error) };
    };
    const prevSample = (() => {
      if (resume && db.getStage(runId, 'render')) return null;
      for (const r of db.db.prepare("SELECT id, brief, finished_at FROM runs WHERE id <> ? AND status = 'done' ORDER BY id DESC LIMIT 20").all(runId)) {
        let b = {}; try { b = JSON.parse(r.brief || '{}'); } catch { /* */ }
        if (C.hostOf(b.url || b.domain || '') !== domain) continue;
        if (Date.now() - new Date(String(r.finished_at || '').replace(' ', 'T') + (String(r.finished_at || '').endsWith('Z') ? '' : 'Z')) > 14 * 864e5) continue;
        const st = db.getStage(r.id, 'render');
        const urls = ((st && st.render && st.render.pages) || []).filter(p => p && !p.error).map(p => p.url);
        if (urls.length >= 5) { urls.from = `run #${r.id}'s sample`; return urls; }
      }
      return null;
    })();
    // Measured: Chrome loading pages DURING the crawl slows the site, and the polite crawler
    // backs off (crawl 12.8 → 16.1 min). So only PageSpeed (Google's servers, no load on the
    // site) starts with the crawl; Chrome renders right after it. render_during_crawl=on restores the old behaviour.
    // Chrome renders the previous run's sample starting ~2 min before the crawl is expected
    // to end (from the last crawl's duration): it overlaps only the crawl's tail, where its
    // load on the site barely slows the crawl. If the crawl finishes first, it renders then.
    let tailRender = null, tailTimer = null;
    if (prevSample && setting('render_during_crawl', 'off') === 'tail') {
      try {
        const prevSecs = Number((JSON.parse(fs.readFileSync(path.join(db.DATA_DIR, 'crawls', domain, 'summary.json'), 'utf8')) || {}).seconds) || 0;
        if (prevSecs > 240) tailTimer = setTimeout(() => { if (!cancel.cancelled && !tailRender) { say(`Rendering ${prevSample.length} sample pages now — the crawl is in its last ~2 minutes…`); tailRender = doRender(prevSample); tailRender.catch(() => {}); } }, (prevSecs - Number(setting('render_lead_s', 120))) * 1000);
      } catch { /* no previous crawl timing */ }
    }
    const earlyRender = prevSample && setting('render_during_crawl', 'off') === 'on' ? (say(`Rendering starts now, alongside the crawl, on ${prevSample.length} sample pages from ${prevSample.from}…`), doRender(prevSample)) : null;
    const earlyPsi = prevSample && !earlyRender && av.psi ? (say(`PageSpeed Insights starts now on ${Math.min(6, prevSample.length)} sample pages (Google's servers — no load on the site)…`), Promise.all(prevSample.slice(0, 6).map(u => C.psi(u, 'mobile').catch(e => ({ url: u, error: e.message }))))) : null;
    if (earlyRender) earlyRender.catch(() => {});
    const collect = await collectP;
    // URL Inspection (Google's own index view of the priority URLs) runs in the render
    // window — a Google API, no load on the site — so it adds no time to the run.
    const inspectFor = crawl => {
      const G = require('./google');
      if (!G.connected(G.SCOPES.base[2]) || setting('url_inspection', 'on') !== 'on') return Promise.resolve({ ok: false, error: 'not connected (Settings → Google → Sign in with Google)' });
      const M = A.model(crawl);
      const byIn = (a, b) => (b.inlinks || 0) - (a.inlinks || 0);
      const max = setting('inspect_max', 200);
      const urls = [project.url, ...M.indexable.sort(byIn).map(p => p.url).slice(0, Math.round(max * 0.75)), ...M.html.filter(p => !p.indexable).sort(byIn).map(p => p.url).slice(0, Math.round(max * 0.25))];
      say(`URL Inspection: asking Google about ${Math.min(max, new Set(urls).size)} priority URLs (indexed? canonical chosen? last crawl?)…`);
      return G.inspectUrls(domain, urls, { max, say, cancel }).then(r => { say(r.ok ? `URL Inspection: ${r.inspected} URLs read from Google (${r.failed} failed) · ${r.quota_used_today}/2,000 of today's quota` : `URL Inspection: ${r.error}`); return r; })
        .catch(e => ({ ok: false, error: e.message }));
    };
    const rendered = await soft('render', async () => {
      const insP = inspectFor(collect.crawl);
      // No Search Console and no URL Inspection: what Google holds is read from its own results.
      const G = require('./google'), hasIndexView = Object.values(collect.gsc || {}).some(v => v && v.ok) || (G.connected(G.SCOPES.base[2]) && setting('url_inspection', 'on') === 'on');
      const indexP = !hasIndexView && av.dfs && setting('index_check', 'on') === 'on' ? (() => {
        const max = setting('index_check_max', 60);
        say(`Google index check: up to ${max} pages with site: queries, since Search Console is not connected…`);
        return require('./indexcheck').check({ pages: A.model(collect.crawl).indexable, rankedUrls: ((collect.ranked || {})[domain] || []).map(x => x.url).filter(Boolean), max,
          live: jobs => require('./serp').live(jobs, { loc: ctx.loc, lang: ctx.lang, cancel }) })
          .then(x => { say(`Google index check: ${x.proven_by_rankings} pages proven by rankings · ${x.found} of ${x.checked} sampled found${x.not_found.length ? ` · ${x.not_found.length} not found` : ''}`); return x; }).catch(e => { say(`Google index check: ${e.message}`); return null; });
      })() : Promise.resolve(null);
      const r = await renderBody();
      return { ...r, inspection: await insP, index: await indexP };
    }, e => ({ render: { pages: [], failed: [], sample_from: `not rendered (${String(e.message).slice(0, 80)})` }, psi: [], psiErrors: [], inspection: { ok: false, error: 'render stage failed' } }));
    async function renderBody() {
      if (tailTimer) clearTimeout(tailTimer);
      if (tailRender) return tailRender;
      if (earlyRender) return earlyRender;
      const M = A.model(collect.crawl);
      const byTpl = {};
      for (const p of M.indexable.sort((a, b) => (a.depth ?? 9) - (b.depth ?? 9))) { const t = A.template(p); (byTpl[t] = byTpl[t] || []).push(p.url); }
      // Pages that earn demand are measured first (speed, rendering), then one or two of each template.
      const indexableUrls = new Map(M.indexable.map(p => [A.strip(p.url), p.url]));
      const demand = new Map();
      for (const r of (collect.ranked || {})[domain] || []) { const u = indexableUrls.get(A.strip(r.url || '')); if (u) demand.set(u, (demand.get(u) || 0) + (r.volume || 0)); }
      const topPages = [...demand.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([u]) => u);
      const sample = [...new Set([project.url.replace(/\/?$/, '/'), ...topPages, ...Object.values(byTpl).flatMap(u => u.slice(0, 2)), ...M.indexable.slice(0, 12).map(p => p.url)])].slice(0, setting('render_pages', 10));
      return doRender(sample, earlyPsi && prevSample && sample[0] === prevSample[0] ? earlyPsi : null);
    }
    return { collect, rendered };
    })();

    /* 4. keyword universe (rankings branch) --------------------------------------------- */
    const rankBranch = (async () => {
    const inputs = await inputsP;
    ctx.gsc = inputs.gsc || {};
    const collect = { ranked: inputs.ranked || {} };   // this branch reads only these from collect
    const universe = await soft('keywords', async () => {
      if (!av.dfs && !av.ahrefs) say('DataForSEO and Ahrefs are not usable in this run — the universe comes from Google Suggest, Search Console queries, SERP related searches and seeds; search volumes are unmeasured (Search Console impressions are used as the demand weight where they exist).');
      const gq = ((ctx.gsc.B || ctx.gsc.A || {}).queries) || [];
      const gscNew = new Set();
      if (ctx.gsc.A && ctx.gsc.B && ctx.gsc.A.ok && ctx.gsc.B.ok) {
        const aSet = new Set(ctx.gsc.A.queries.map(q => q.query));
        for (const q of ctx.gsc.B.queries) if (!aSet.has(q.query) && q.impressions >= 20) gscNew.add(q.query);
      }
      ctx.gscNew = gscNew;
      const gw = ctx.gsc.B || ctx.gsc.A;
      ctx.gscDays = gw && gw.ok ? Math.max(1, (new Date(gw.to) - new Date(gw.from)) / 86400000 + 1) : 28;
      const u = await K.buildUniverse({ ...ctx, cap: setting('universe_cap', 1500) }, { ranked: collect.ranked, gscQueries: gq.slice(0, 1500), gscAll: gq, progress: say });
      // Seeds always present, even with no API data.
      for (const s of u.seeds) if (!u.rows.find(r => r.keyword === s || (r.variants || []).includes(s))) u.rows.unshift({ keyword: s, volume: null, sources: ['seed'], tier: 1, classes: ['primary', 'seed'] });
      say(`Keyword universe: ${u.rows.length} keywords · ${u.templates.length} programmatic templates`);
      // The rankings stage adds SERP rows and labels and re-saves `keywords`;
      // this copy is what every rankings pass starts from.
      if (!cancel.cancelled) db.saveStage(runId, 'keywords_base', u);
      return u;
    }, e => ({ rows: [], seeds: resolved.seeds || [], templates: [], clusters: [], notes: [`Keyword universe failed: ${e.message}`] }));

    /* 5. rankings + clusters + SOV ------------------------------------------------------------ */
    const ranking = await soft('rankings', async () => {
      // Start from the universe exactly as the keywords stage built it. This stage
      // appends PAA / related searches and SERP brand labels, then re-saves
      // `keywords`, so a resumed pass would otherwise stack on the last one's.
      const base = db.getStage(runId, 'keywords_base');
      if (base) { for (const k of Object.keys(universe)) delete universe[k]; Object.assign(universe, base); }
      else {
        const before = universe.rows.length;
        universe.rows = universe.rows.filter(r => !((r.sources || []).length === 1 && ['paa', 'serp-related'].includes(r.sources[0])));
        if (before !== universe.rows.length) say(`No saved pre-rankings universe for this run: removed ${before - universe.rows.length} SERP-added rows from an earlier pass; SERP brand labels from that pass may remain — restart from "keywords" for an exact rebuild.`);
      }
      // The keywords that will carry share of voice get a second, focused brand /
      // model check in small batches (recall drops on big ones), before any SERP
      // is bought for them.
      const cap = setting('tracked_cap', 120);
      const cand = new Set(R.trackedSet(universe, cap + 40));
      const scanNotes = [];
      await K.brandModelScan(universe.rows.filter(r => cand.has(r.keyword) || r.tier_reason), project, scanNotes, say, { chunk: 40, fresh: true });
      if (scanNotes.length) say(`Share-of-voice set re-checked: ${scanNotes.join(' ')}`);
      const tracked = R.trackedSet(universe, cap);
      const gCurve = ctx.gsc.B || ctx.gsc.A;
      ctx.curve = gCurve && gCurve.ok ? gCurve.ctrCurve : R.DEFAULT_CTR;
      // Seller names used to recognise each brand's products in product carousels.
      // Whole, unstemmed, distinctive words: "oil" must not make every oil seller Kshetra's, and the
      // stem "duk" could never match a product titled "Dukes". A subdomain label ("shop") is not a name.
      const nameWords = (n, d) => K.distinctiveName(n || '', { domain: d, category: project.category, seeds: resolved.seeds || [], rows: universe.rows }).raw.filter(t => t.length >= 3);
      const labelOf = d => { const ps = String(d).replace(/^www\./, '').split('.'); return ps.length > 2 && /^(shop|store|en|in|m|global|powersports)$/.test(ps[0]) ? ps[1] : ps[0]; };
      const namesFor = (n, d) => [...new Set([...nameWords(n, d), labelOf(d)])].filter(Boolean);
      ctx.names = { [domain]: namesFor(project.brand, domain) };
      for (const c of resolved.competitors) if (c.domain) ctx.names[c.domain] = namesFor(c.name, c.domain);
      say(`Tracking ${tracked.length} keywords for ${1 + ctx.competitorDomains.length} domains across ${pers.length} period(s)`);
      const all = [], serps = {}, coverage = {}, notes = scanNotes.map(n => `Share-of-voice set re-check: ${n}`);
      for (const per of pers) {
        const r = await R.rankingsFor(per, tracked, { ...ctx, ranked: collect.ranked }, say);
        all.push(...r.rows); Object.assign(serps, per.key === 'B' ? r.serps : {}); coverage[per.key] = r.coverage; notes.push(...r.notes);
        if (!serps.__A && per.key === 'A') serps.__A = Object.keys(r.serps).length;
      }
      // PAA questions from live SERPs join the universe as question keywords.
      const have = new Set(universe.rows.map(r => r.keyword));
      const paa = [...new Set(Object.values(serps).filter(s => s && s.paa).flatMap(s => s.paa).map(K.norm))].filter(q => q && !have.has(q)).slice(0, 80);
      for (const q of paa) { have.add(q); universe.rows.push({ keyword: q, volume: null, sources: ['paa'], tier: 1, classes: ['question', 'long_tail'] }); }
      const related = [...new Set(Object.values(serps).filter(s => s && s.related).flatMap(s => s.related).map(K.norm))].filter(q => q && !have.has(q)).slice(0, 120);
      for (const q of related) { have.add(q); universe.rows.push({ keyword: q, volume: null, sources: ['serp-related'], tier: 2, classes: q.split(' ').length >= 4 ? ['long_tail'] : ['secondary'] }); }
      if (paa.length || related.length) say(`SERPs added ${paa.length} People-Also-Ask questions and ${related.length} related searches to the universe`);
      const clusters = K.cluster(universe.rows, serps);
      const g = ctx.gsc.B || ctx.gsc.A;
      const curve = g && g.ok ? { curve: g.ctrCurve, source: g.ctrCurveSource } : { curve: R.DEFAULT_CTR, source: 'industry aggregate CTR curve (Search Console not connected for this brand)' };
      const domains = [domain, ...ctx.competitorDomains];
      // Like-for-like: if period A has no SERP snapshots, competitors in A are
      // unmeasured, and the brand's A→B comparison uses Search Console in BOTH.
      let brandTrend = null;
      if (pers.length === 2 && coverage.A && coverage.A.serp === 0) {
        for (const r of all) if (r.period === 'A') { r.position = null; r.source = 'not measured'; }
        const gA = R.gscRows('A', tracked, ctx.gsc.A, domain), gB = R.gscRows('B', tracked, ctx.gsc.B, domain);
        if (gA.length && gB.length) {
          const gs = R.sov([...gA, ...gB], universe.rows, clusters, curve.curve, [domain]).filter(x => x.cluster === '__narrative__');
          brandTrend = { source: 'Search Console average position in both periods (like-for-like)', A: gs.find(x => x.period === 'A'), B: gs.find(x => x.period === 'B'), movement: R.movement([...gA, ...gB], universe.rows, domain) };
          say(`Period A has no SERP snapshots (historical SERPs need DataForSEO) — competitors in A are reported as not measured; the brand's A→B trend uses Search Console in both periods: SOV ${brandTrend.A.sov}% → ${brandTrend.B.sov}%`);
        } else say('Period A has no SERP snapshots and no Search Console data — A is not measurable in this run.');
      }
      // Brand names that are ordinary words ("Simple", "Zoom") or initials slip
      // past a text check; Google tells us: when a word of the keyword is the
      // name of a top-3 site for it (simple → simpleenergy.in), the search is
      // that company's brand demand and leaves share of voice.
      {
        const coreW = new Set([project.category, ...(universe.seeds || [])].flatMap(x => K.tokens(x)).concat(['motor', 'motors', 'wheeler', 'three', 'vehicle', 'vehicles', 'kit', 'green', 'smart', 'power', 'auto', 'urban', 'city']));
        const byKw = new Map(universe.rows.map(r => [r.keyword, r]));
        const dropped = [];
        for (const kw of tracked) {
          const sp = serps[kw]; if (!sp) continue;
          const lists = sp.byCity && Object.keys(sp.byCity).length ? Object.values(sp.byCity) : [sp.organic || []];
          const tops = [...new Set(lists.flatMap(l => (l || []).filter(e => (e.type || 'organic') === 'organic').slice(0, 3).map(e => C.hostOf(e.domain || e.url || ''))))].filter(Boolean);
          // Top 10 too, but only for a site NAMED after the word ("simple" →
          // simpleenergy.in): the word itself or the word + a company suffix.
          const top10 = [...new Set(lists.flatMap(l => (l || []).filter(e => (e.type || 'organic') === 'organic').slice(0, 10).map(e => C.hostOf(e.domain || e.url || ''))))].filter(Boolean);
          const SUFFIX = /^(energy|ev|evs|motors?|electric|electrics|mobility|auto|automotive|bikes?|scooters?|india|tech|ebikes?|vehicles?)$/;
          const words = K.tokens(kw).filter(t => t.length >= 3 && !coreW.has(t) && !K.GENERIC.has(t) && !/^\d/.test(t) && !K.hasPlace(t, ctx.iso2));
          for (const w of words) {
            const lab = h => h.replace(/^www\./, '').split('.')[0].replace(/-/g, '');
            const site = tops.find(h => { const label = lab(h); return label.startsWith(w) && label !== 'youtube'; })
              || top10.find(h => { const label = lab(h); return label.startsWith(w) && (label === w || SUFFIX.test(label.slice(w.length))); });
            if (!site || site === domain || site.endsWith('.' + domain)) continue;
            const r = byKw.get(kw); if (!r) break;
            const comp = ctx.competitorDomains.find(d => site === d || site.endsWith('.' + d));
            if (comp) r.competitor_brand = true; else r.other_brand = site;
            r.classes = [...new Set([...(r.classes || []).filter(c => !['primary', 'secondary', 'long_tail'].includes(c)), comp ? 'competitor_brand' : 'other_brand'])];
            dropped.push(`"${kw}" (${site})`); break;
          }
        }
        if (dropped.length) {
          const gone = new Set(dropped.map(x => x.slice(1, x.indexOf('"', 1))));
          for (let i = all.length - 1; i >= 0; i--) if (gone.has(all[i].keyword)) all.splice(i, 1);
          for (let i = tracked.length - 1; i >= 0; i--) if (gone.has(tracked[i])) tracked.splice(i, 1);
          notes.push(`${dropped.length} keywords left share of voice because Google's top results show they are a company's own brand searches: ${dropped.slice(0, 8).join(', ')}${dropped.length > 8 ? '…' : ''}.`);
          say(notes[notes.length - 1]);
        }
      }
      const sovRows = R.sov(all, universe.rows, clusters, curve.curve, domains);
      // Rank history: today's live 6-city observations (mean position) and any
      // historical snapshots, per keyword × domain (method kept in `device`).
      try {
        const today = new Date().toISOString().slice(0, 10), hist = [];
        for (const r of all) {
          if (r.source === 'no data' || r.source === 'not measured') continue;
          const live = /6 cities|dfs:serp|city/i.test(r.source || '') || (pers.find(p => p.key === r.period) || {}).live;
          if (live) hist.push({ day: today, keyword: r.keyword, domain: r.domain, position: r.position ?? null, products: r.products || null, local: r.via === 'local_pack', device: `${setting('serp_device', 'mobile')}-6city`, source: 'rankings' });
        }
        db.saveRankHistory(ctx.iso2, hist);
      } catch (e) { notes.push(`rank history: ${e.message}`); }
      let compTrend = null;
      if (pers.length === 2 && !pers[1].live && av.dfs) compTrend = null;   // both historical: the main rows already use one method
      else if (pers.length === 2 && av.dfs) {
        compTrend = await R.competitiveTrend(tracked, pers, { ...ctx }, universe.rows, say).catch(e => { say(`Competitive trend: ${e.message}`); return null; });
        if (compTrend && compTrend.keywords) say(`Like-for-like competitor change: ${compTrend.keywords} keywords with Google snapshots in both periods`);
      }
      // The brand's own movement always comes from Search Console in BOTH periods
      // when it is connected (exact, same method); SERP samples differ by method.
      let brandMv = brandTrend ? brandTrend.movement : null;
      if (!brandMv && pers.length === 2 && ctx.gsc.A && ctx.gsc.A.ok && ctx.gsc.B && ctx.gsc.B.ok) {
        const gA = R.gscRows('A', tracked, ctx.gsc.A, domain), gB = R.gscRows('B', tracked, ctx.gsc.B, domain);
        if (gA.length && gB.length) brandMv = R.movement([...gA, ...gB], universe.rows, domain);
      }
      // Movement compares like with like. Period A's snapshots and period B's 6-city mobile pages are
      // different measurements, so a keyword "moving" between them may be the method: competitors (and
      // the brand without Search Console) use the same-method pairs; with none, no movement is claimed.
      const lflRows = [];
      for (const [kw, v] of Object.entries((compTrend && compTrend.perKeyword) || {})) for (const d of domains) for (const per of ['A', 'B']) lflRows.push({ period: per, keyword: kw, domain: d, position: (v[per] || {})[d] ?? null });
      const sameMethod = pers.length === 2 && pers[0].live && pers[1].live;
      const mv = pers.length === 2 ? Object.fromEntries(domains.map(d => [d, d === domain && brandMv ? brandMv : lflRows.length ? R.movement(lflRows, universe.rows, d) : sameMethod ? R.movement(all, universe.rows, d) : null]).filter(([, m]) => m)) : null;
      const leaders = (() => { try { return R.marketLeaders(serps, universe.rows, curve.curve, domains); } catch { return null; } })();
      // SERP-level cannibalisation: two brand URLs in the top 20 for one keyword.
      const serpCannibal = [];
      for (const [kw, s] of Object.entries(serps)) {
        if (!s || !s.organic) continue;
        const own = s.organic.filter(o => o.domain === domain || o.domain.endsWith('.' + domain));
        if (own.length >= 2) serpCannibal.push({ keyword: kw, urls: own.map(o => o.url), positions: own.map(o => o.pos) });
      }
      db.saveKeywords(runId, universe.rows);
      db.saveRankings(runId, all);
      db.saveSov(runId, sovRows);
      db.saveStage(runId, 'keywords', universe);   // now carries clusters + PAA
      const localShop = (() => { try { return require('./localmerchant').visibility(serps, [domain, ...ctx.competitorDomains], ctx.names || {}); } catch (e) { return null; } })();
      return { leaders, localShop, tracked, rows: all, serpsSample: Object.fromEntries(Object.entries(serps).filter(([k]) => !k.startsWith('__')).slice(0, 300).map(([k, s]) => [k, { organic: (s.organic || []).slice(0, 10), features: s.features, source: s.source, date: s.date }])),
        clusters, curve, sovRows, movement: mv, coverage, notes, serpCannibal, brandTrend,
        brandActual: Object.fromEntries(pers.map(p => [p.key, R.brandActual(tracked, universe.rows, ctx.gsc[p.key], p)])),
        calibration: R.calibration(all, ctx.gsc.B, domain), competitiveTrend: compTrend };
    }, e => ({ leaders: null, localShop: null, tracked: [], rows: [], serpsSample: {}, clusters: [], curve: { curve: R.DEFAULT_CTR, source: 'default CTR curve (rankings failed)' }, sovRows: [], movement: [], coverage: {}, notes: [`Rankings failed: ${e.message}`], serpCannibal: [], brandTrend: null, brandActual: {}, calibration: null, competitiveTrend: null }));
    for (const n of ranking.notes || []) say(`Note: ${n}`);
    return { universe, ranking };
    })();

    /* early AI — during the crawl ------------------------------------------------------------ */
    // Keyword analysis and strategy need the keyword universe, rankings and backlinks
    // only — all in within ~2 minutes — so they run while the site is still being
    // crawled, instead of queueing behind it. Nothing they read comes from the crawl.
    const earlyP = (async () => {
      const { universe, ranking } = await rankBranch;
      const links = await (ctx.linksP || collectP.then(c => c.links)).catch(() => null);
      const ectx = { project: ctx.project, domain, competitorDomains: ctx.competitorDomains, universe, sovRows: ranking.sovRows, periods: pers, links,
        clusterSov: clusterTable(ranking, domain, pers), brandTrend: ranking.brandTrend || null, movementSummary: movementSummary(ranking.movement, domain) };
      // Portfolio data pre-fetch: the same live rank check + Search Console reads the
      // portfolio stage will make, run now so they are cached (3 h) when it runs after the audits.
      (async () => {
        try {
          const inp = await inputsP;
          await require('./portfolio').build({ project, domain, competitors: ctx.competitorDomains, names: (ctx.names || {})[domain] || [project.brand], compNames: ctx.names || {}, curve: ranking.curve.curve,
            loc: ctx.loc, iso2: ctx.iso2, lang: ctx.lang, universe, ranked: inp.ranked || {}, gsc: ctx.gsc || {}, ranking, findings: [], pages: [], links, intel: [],
            pers, gscAccounts: resolved.gscAccounts || [], dir: path.join(dir, 'portfolio-warm'), cancel, warmOnly: true,
            liveCap: setting('live_rank_cap', 1200), device: setting('serp_device', 'mobile'), seleniumMax: setting('selenium_rank_sample', 0) }, () => {});
          say('Portfolio data pre-fetched during the crawl (live positions + Search Console) — the portfolio stage will read it from the cache.');
        } catch (e) { say(`Portfolio pre-fetch skipped: ${e.message}`); }
      })();
      const kwP = (async () => {
        if (!av.ai) return null;
        const saved = resume ? db.getAgent(runId, 'keywords') : null;
        if (saved && saved.status === 'done') return saved.output;
        const a = assign.keywords, s0 = Date.now();
        say(`Agent ${models.AGENTS.keywords.label} (during the crawl)…`, { agent: 'keywords', state: 'running' });
        try {
          const r = await agents.keywordAgent(ectx, a);
          const m = r.meta || {}; cost += m.cost || 0;
          db.saveAgent(runId, { agent: 'keywords', provider: m.provider || a.provider, model: m.model || a.id, status: 'done', ms: Date.now() - s0, cost_usd: m.cost || 0,
            tokens_in: (m.usage || {}).prompt_tokens || 0, tokens_out: (m.usage || {}).completion_tokens || 0, output: r.output, error: m.failover || '' });
          say(`✓ ${models.AGENTS.keywords.label} (${Math.round((Date.now() - s0) / 1000)}s, $${(m.cost || 0).toFixed(3)})`, { agent: 'keywords', state: 'done' });
          return r.output;
        } catch (e) { db.saveAgent(runId, { agent: 'keywords', provider: a.provider, model: a.id, status: 'error', ms: Date.now() - s0, error: e.message }); say(`✗ ${models.AGENTS.keywords.label}: ${e.message}`); return null; }
      })();
    const strategy = await soft('strategy', async () => {
      // Clicks calibration: the SOV model counts every Google Ads search as a
      // chance to click, but Ads volumes run far above the searches Google
      // actually serves the brand. The brand's real Search Console clicks on the
      // SAME keywords ÷ the model's estimate for it gives the factor that turns
      // modelled clicks into clicks the site would really get.
      const bB = (ranking.brandActual || {}).B, estB = ((ranking.sovRows || []).find(x => x.period === 'B' && x.domain === domain && x.cluster === '__narrative__') || {}).est_clicks;
      let clickCalib = bB && bB.clicks > 0 && estB > 0 ? { factor: Math.min(1, Math.round(1e4 * bB.clicks / estB) / 1e4), actual: bB.clicks, modelled: estB } : null;
      if (clickCalib) say(`Click calibration: Search Console shows ${clickCalib.actual} clicks/mo on the tracked keywords vs ${clickCalib.modelled} modelled — click gains are scaled ×${clickCalib.factor}`);
      const orgLatest = ((collect.organic || {})[domain] || {}).latest;
      if (!clickCalib && estB > 0 && orgLatest && orgLatest.etv > 0) {
        clickCalib = { factor: Math.min(1, Math.round(1e4 * orgLatest.etv / estB) / 1e4), actual: Math.round(orgLatest.etv), modelled: estB, source: 'estimate' };
        say(`Click calibration: no Search Console, so modelled clicks are scaled to DataForSEO's estimate (${clickCalib.actual} vs ${clickCalib.modelled} modelled, ×${clickCalib.factor}) — indicative only`);
      }
      const sctx = { universe, rankRows: ranking.rows, domain, competitorDomains: ctx.competitorDomains, curve: ranking.curve.curve, links, clickCalib };
      const cands = P.candidates(sctx);
      const baseline = P.greedyPortfolio(cands, setting('portfolio_size', 60));
      let chosen = baseline, llmOut = null, source = 'code baseline (highest modelled gain per month of effort)';
      if (av.ai && cands.length) {
        const a = assign.strategy;
        say(`Strategist → ${a.name}: choosing the keyword combination from ${cands.length} scored candidates…`, { agent: 'strategy', state: 'running' });
        const s0 = Date.now();
        try {
          const r = await agents.strategyAgent(ectx, a, cands, baseline);
          llmOut = r.output;
          cost += (r.meta || {}).cost || 0;
          // Second, deterministic check on the model's pick: it must be a real portfolio
          // (≥ 40 keywords, as the brief asks) AND reach at least 98% of the share of voice
          // the code's own greedy baseline reaches. Otherwise the baseline is used.
          const hz = Number(setting('target_horizon', 0)) || llmOut.horizon_months || 12;
          const llmT = P.targets(sctx, llmOut.portfolio, hz), baseT = P.targets(sctx, baseline, hz);
          const llmSov = llmT.target ? llmT.target.sov : 0, baseSov = baseT.target ? baseT.target.sov : 0;
          if (llmOut.portfolio.length >= 40 && llmSov >= baseSov * 0.98) { chosen = llmOut.portfolio; source = `${(r.meta || {}).model || a.id} — validated against the scored candidates (${llmOut.dropped} picks rejected; reaches ${llmSov}% vs baseline ${baseSov}%)`; }
          else { source = `code baseline — the model's ${llmOut.portfolio.length}-keyword pick reached ${llmSov}% vs the baseline's ${baseSov}%, so it was not used`; say(`Strategist pick rejected by the code check (${llmOut.portfolio.length} keywords → ${llmSov}% vs baseline ${baseSov}%); using the baseline portfolio.`); }
          db.saveAgent(runId, { agent: 'strategy', provider: (r.meta || {}).provider, model: (r.meta || {}).model, status: 'done', ms: Date.now() - s0, cost_usd: (r.meta || {}).cost || 0, output: llmOut });
          say(`✓ Strategist: ${llmOut.portfolio.length} keywords chosen`, { agent: 'strategy', state: 'done' });
        } catch (e) {
          db.saveAgent(runId, { agent: 'strategy', provider: a.provider, model: a.id, status: 'error', error: e.message });
          say(`✗ Strategist: ${e.message} — using the code baseline`, { agent: 'strategy', state: 'error' });
        }
      }
      const horizon = Number(setting('target_horizon', 0)) || (llmOut && llmOut.horizon_months) || 12;
      const tgt = P.targets(sctx, chosen, horizon);
      const baseTgt = P.targets(sctx, baseline, horizon);
      say(`Target: narrative SOV ${tgt.current.sov}% → ${tgt.target ? tgt.target.sov : '?'}% in ${horizon} months (baseline portfolio would reach ${baseTgt.target ? baseTgt.target.sov : '?'}%)`);
      return { candidates: cands.slice(0, 400), baseline, portfolio: chosen, source, llm: llmOut, targets: tgt, baselineTargets: baseTgt, clickCalib };
    }, e => FALLBACK_STRATEGY(e));

      return { strategy, kw: await kwP };
    })();
    earlyP.catch(() => {});

    const [{ collect, rendered }, { universe, ranking }] = await settle([crawlBranch, rankBranch]);

    /* 6. audits + impact ------------------------------------------------------------------- */
    const audit = await stage('audits', async () => {
      const brandPages = (collect.crawl.pages || []).filter(p => p.status === 200 && p.title !== undefined);
      const primaries = universe.rows.filter(r => r.classes.includes('primary') && !r.branded).slice(0, 40);
      const unmapped = primaries.filter(r => {
        const t = K.tokens(r.keyword);
        return !brandPages.some(p => { const h = K.tokens(`${p.title || ''} ${(p.h1 || []).join(' ')}`); return t.filter(x => h.includes(x)).length / t.length >= 0.8; });
      }).map(r => ({ keyword: r.keyword, volume: r.volume, kd: r.kd }));
      const g = ctx.gsc.B || ctx.gsc.A;
      const cannibal = [...((g && g.ok && g.cannibal) || []), ...(ranking.serpCannibal || []).filter(s => !(g && g.ok && g.cannibal.find(c => c.keyword === s.keyword)))];
      const compWords = Object.values(collect.competitorCrawls || {}).flatMap(c => (c.pages || []).map(p => p.words)).filter(w => w > 50);
      const brandWords = A.model(collect.crawl).indexable.filter(p => A.template(p) !== 'home').map(p => p.words).filter(w => w > 0);
      const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
      const actx = {
        crawl: collect.crawl, render: rendered.render, psi: rendered.psi, inspection: rendered.inspection && rendered.inspection.ok ? rendered.inspection : null, links: collect.links,
        localMerchant: { collect: collect.localMerchant && !collect.localMerchant.error ? collect.localMerchant : null, visibility: ranking.localShop || null, gbp: (collect.firstParty || {}).gbp, merchant: (collect.firstParty || {}).merchant },
        competitorDomains: ctx.competitorDomains, gsc: { current: g && g.ok ? g : null },
        competitorCrawls: collect.competitorCrawls, cannibalisation: cannibal, unmappedPrimaries: unmapped,
        contentDepth: { brand_median: med(brandWords), competitor_median: med(compWords), brand_pages: brandWords.length, competitor_pages: compWords.length },
        startUrl: project.url, brand: project.brand, domain, seeds: resolved.seeds,
        indexCheck: rendered.index || null, rankedPages: rankedPagesOf((collect.ranked || {})[domain])
      };
      const res = A.runAll(actx);
      for (const er of res.errors || []) { warnings.push({ stage: `${er.audit} audit`, error: er.error }); say(`⚠ ${er.audit} audit could not complete (${String(er.error).slice(0, 120)}) — the other areas are unaffected.`, { warn: true }); }
      const imp = P.impacts(res.findings, { ...ctx, organic: (collect.organic || {})[domain], scores: res.scores, links: collect.links, sovRows: ranking.sovRows, pageCount: res.stats.indexable, gscDays: g && g.ok ? Math.max(1, (new Date(g.to) - new Date(g.from)) / 86400000 + 1) : 28 });
      db.savePages(runId, domain, res.pages);
      db.saveFindings(runId, res.findings);
      db.updateRun(runId, { health: res.health });
      say(`Health ${res.health}/100 · ${res.findings.filter(f => f.severity !== 'info').length} findings (${['critical', 'high', 'medium', 'low'].map(s => `${res.findings.filter(f => f.severity === s).length} ${s}`).join(', ')})`);
      return { ...res, impact: imp, unmapped, cannibal };
    });

    /* 6b. keyword portfolio: ranked · opportunities · problems · competitors · narratives · local */
    // After the audits three independent pieces run side by side: the keyword
    // portfolio (live position checks), the audit agents, and strategy → work plan.
    const portfolioP = soft('portfolio', async () => {
      const PF = require('./portfolio');
      const g = ctx.gsc.B || ctx.gsc.A;
      return PF.build({
        organicEtv: (((collect.organic || {})[domain] || {}).latest || {}).etv || 0, rankedTotals: collect.rankedTotals || {},
        project, domain, competitors: ctx.competitorDomains, names: (ctx.names || {})[domain] || [project.brand], compNames: ctx.names || {}, curve: ranking.curve.curve,
        loc: ctx.loc, iso2: ctx.iso2, lang: ctx.lang, universe, ranked: collect.ranked || {}, gsc: ctx.gsc || {}, ranking,
        findings: audit.findings, pages: audit.pages || [], links: collect.links, intel: (() => { try { return require('./intel').list({ algo: true, limit: 200 }); } catch { return []; } })(),
        pers, gscAccounts: resolved.gscAccounts || [], dir: path.join(dir, 'portfolio'), cancel,
        liveCap: setting('live_rank_cap', 2500), device: setting('serp_device', 'mobile'), seleniumMax: setting('selenium_rank_sample', 0)
      }, say);
    }, e => ({ error: e.message }));

    /* 7. agents ----------------------------------------------------------------------------- */
    const actx = { pageUrls: new Set((audit.pages || []).map(p => String(p.url).replace(/\/$/, ''))), project: ctx.project, domain, competitorDomains: ctx.competitorDomains, findings: audit.findings, scores: audit.scores, stack: audit.stack, stats: audit.stats, links: collect.links,
      universe, sovRows: ranking.sovRows, periods: pers, compTrend: ranking.competitiveTrend || null, leaders: ranking.leaders || null, organic: collect.organic || {},
      trafficBasis: audit.impact.base };
    const clusterSov = (() => { try { return clusterTable(ranking, domain, pers); } catch (e) { warnings.push({ stage: 'clusters', error: e.message }); return []; } })();
    actx.clusterSov = clusterSov;
    actx.brandTrend = ranking.brandTrend || null;
    actx.movementSummary = (() => { try { return movementSummary(ranking.movement, domain); } catch (e) { warnings.push({ stage: 'movement', error: e.message }); return null; } })();
    // GPU cost: the AI phase starts here (raised idle window + warm-up) and ends after the work plan.
    const engineMod = require('./engine');
    await engineMod.aiPhase(true, `run ${runId}`).catch(() => {});
    const agentsP = soft('agents', async () => {
      if (!av.ai) { say('AI engine unavailable — audit write-ups use the built-in fixes.'); return { skipped: true }; }
      const jobs = Object.keys(A.AUDITS).map(k => ({ key: k, fn: () => agents.auditAgent(k, actx, assign[k]) }));
      // The code auditor is the slowest (~2 min); started first it no longer sets the stage's length.
      jobs.sort((x, y) => (y.key === 'code') - (x.key === 'code'));
      const out = {};
      const queue = jobs.slice();
      await Promise.all(Array.from({ length: setting('wave_width', 8) }, async () => {
        while (queue.length && !cancel.cancelled) {
          const j = queue.shift();
          const a = assign[j.key];
          const s0 = Date.now();
          say(`Agent ${models.AGENTS[j.key].label} → ${a.name}…`, { agent: j.key, state: 'running' });
          try {
            const r = await j.fn();
            out[j.key] = r.output;
            const m = r.meta || {};
            cost += m.cost || 0;
            db.saveAgent(runId, { agent: j.key, provider: m.provider || a.provider, model: m.model || a.id, status: 'done', ms: Date.now() - s0, cost_usd: m.cost || 0,
              tokens_in: (m.usage || {}).prompt_tokens || (m.usage || {}).input_tokens || 0, tokens_out: (m.usage || {}).completion_tokens || (m.usage || {}).output_tokens || 0, output: r.output, error: m.failover || '' });
            say(`✓ ${models.AGENTS[j.key].label} (${Math.round((Date.now() - s0) / 1000)}s, $${(m.cost || 0).toFixed(3)})${m.failover ? ' — ' + m.failover : ''}`, { agent: j.key, state: 'done' });
          } catch (e) {
            db.saveAgent(runId, { agent: j.key, provider: a.provider, model: a.id, status: 'error', ms: Date.now() - s0, error: e.message });
            say(`✗ ${models.AGENTS[j.key].label}: ${e.message}`, { agent: j.key, state: 'error' });
          }
        }
      }));
      const early = await earlyP.catch(() => ({}));
      if (early && early.kw) out.keywords = early.kw;
      db.updateRun(runId, { cost_usd: cost });
      return out;
    }, () => ({ skipped: true }));

    /* 8. strategy ------------------------------------------------------------------------- */
    const planP = (async () => {
    const { strategy } = await earlyP;
    /* 9. work plan --------------------------------------------------------------------------- */
    const wp = await soft('workplan', async () => {
      const plan = P.workplan(audit.findings, strategy, { capacity: { Dev: setting('cap_dev', 40), SEO: setting('cap_seo', 30), Content: setting('cap_content', 40) }, sprintDays: setting('sprint_days', 14) });
      let narrative = null;
      if (av.ai) {
        const a = assign.workplan, s0 = Date.now();
        try {
          const r = await agents.workplanAgent(actx, a, plan, { sov_now: strategy.targets.current.sov, sov_target: strategy.targets.target && strategy.targets.target.sov, months: strategy.targets.horizon_months });
          narrative = r.output; cost += (r.meta || {}).cost || 0;
          db.saveAgent(runId, { agent: 'workplan', provider: (r.meta || {}).provider, model: (r.meta || {}).model, status: 'done', ms: Date.now() - s0, cost_usd: (r.meta || {}).cost || 0, output: narrative });
        } catch (e) { say(`✗ Work-plan planner: ${e.message}`); db.saveAgent(runId, { agent: 'workplan', provider: a.provider, model: a.id, status: 'error', error: e.message }); }
      }
      say(`Work plan: ${plan.totals.tasks} tasks · ${plan.totals.hours} hours · ${plan.totals.sprints} sprints`);
      return { ...plan, narrative };
    }, () => FALLBACK_WP(setting('sprint_days', 14)));
    return { strategy, wp };
    })();
    const [portfolio, agentOut, { strategy, wp }] = await settle([portfolioP, agentsP, planP]).finally(() => engineMod.aiPhase(false, `run ${runId}`).catch(() => {}));

    /* 10. dashboard ------------------------------------------------------------------------- */
    await stage('dashboard', async () => {
      const full = { runId, project: ctx.project, domain, pers, collect, rendered, universe, ranking, audit, agentOut, strategy, wp, clusterSov, movement: actx.movementSummary, portfolio };
      try { return buildDashboard(full); }
      catch (e) {
        // Rebuild without the optional parts, one level at a time, so a report always exists.
        console.error(`[run ${runId}] dashboard:`, e);
        warnings.push({ stage: 'dashboard', error: String(e.message).slice(0, 200) });
        say(`⚠ dashboard: ${String(e.message).slice(0, 140)} — rebuilt without the part that failed.`, { warn: true });
        try { return buildDashboard({ ...full, strategy: FALLBACK_STRATEGY(e), wp: FALLBACK_WP(14), portfolio: null, agentOut: {} }); }
        catch (e2) { return buildDashboard({ ...full, strategy: FALLBACK_STRATEGY(e2), wp: FALLBACK_WP(14), portfolio: null, agentOut: {}, clusterSov: [], movement: null, ranking: { ...full.ranking, sovRows: [], movement: [], coverage: {}, notes: [], tracked: [], serpsSample: {}, curve: full.ranking.curve || { curve: R.DEFAULT_CTR, source: '' } } }); }
      }
    });
    db.updateRun(runId, { status: 'done', stage: 'done', progress: 1, finished_at: new Date().toISOString(), cost_usd: cost, error: warnings.length ? `Completed with ${warnings.length} warning(s): ${warnings.map(w => `${w.stage} — ${w.error}`).join(' · ').slice(0, 900)}` : '' });
    if (warnings.length) say(`Finished with ${warnings.length} warning(s) — every other part of the report is complete: ${warnings.map(w => w.stage).join(', ')}.`);
    // Tasks from the work plan (verified against this run) and the priority-URL list.
    try { const M = require('./monitor'); const n = M.syncTasks(runRow.project_id, runId); M.seedFromRun(runRow.project_id); say(`Tasks synced: ${n} from the work plan; fixes from earlier runs re-verified.`); } catch (e) { say(`Task sync skipped: ${e.message}`); }
    say(`Run complete in ${Math.round((Date.now() - t0) / 60000)} min.`, { final: true });
    // Every finished run gets its full report set in <Brand>/V<n>_<date>/ — in
    // the background, so the results open straight away.
    setImmediate(async () => {
      const report = require('./report');
      for (const f of ['pdf', 'docx', 'pptx', 'xlsx']) { try { await report.exportRun(runId, f); } catch (e) { console.error(`auto-report ${f} run ${runId}: ${e.message}`); } }
    });
  } catch (e) {
    const stopped = e.stopped || cancel.cancelled;
    db.updateRun(runId, { status: stopped ? 'stopped' : 'error', error: stopped ? 'Stopped by user — press Resume to continue from the last saved stage.' : e.message, finished_at: new Date().toISOString() });
    say(stopped ? 'Stopped.' : `Run failed: ${e.message}`, { final: true, error: !stopped });
    if (!stopped) console.error(e);
  } finally {
    entry.finished = true;
    // Only drop this run's own entry: a resume within the 30 s has replaced it.
    setTimeout(() => { if (live.get(runId) === entry) live.delete(runId); }, 30000).unref();
  }
}

function clusterTable(ranking, domain, pers) {
  const by = new Map();
  for (const s of ranking.sovRows) {
    if (s.cluster === '__narrative__') continue;
    const c = by.get(s.cluster) || { cluster: s.cluster, keywords: s.keywords, demand: s.demand, A: {}, B: {} };
    c[s.period][s.domain] = s.sov;
    by.set(s.cluster, c);
  }
  return [...by.values()].map(c => {
    const leaderB = Object.entries(c.B).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1])[0] || [];
    return { cluster: c.cluster, keywords: c.keywords, demand: c.demand, brand_b: c.B[domain] ?? null, brand_a: pers.length === 2 ? (c.A[domain] ?? null) : null,
      leader: leaderB[0] || '', leader_sov: leaderB[1] || 0, sov_b: c.B, sov_a: pers.length === 2 ? c.A : null };
  }).sort((a, b) => b.demand - a.demand);
}

function movementSummary(mv, domain) {
  if (!mv || !mv[domain]) return null;
  const m = mv[domain];
  const count = s => m.filter(x => x.status === s).length;
  const top = (s, f) => m.filter(x => x.status === s).sort(f).slice(0, 12);
  return { improved: count('improved'), declined: count('declined'), new: count('new'), lost: count('lost'), unchanged: count('unchanged'),
    winners: top('improved', (a, b) => b.delta * b.volume - a.delta * a.volume), losers: top('declined', (a, b) => a.delta * a.volume - b.delta * b.volume),
    gained: top('new', (a, b) => b.volume - a.volume), dropped: top('lost', (a, b) => b.volume - a.volume) };
}

// The keyword each URL ranks for with the most demand, the stand-in for its top Search Console query.
function rankedPagesOf(rows) {
  const out = {};
  for (const r of rows || []) {
    if (!r.url || !(r.position <= 20) || !(r.volume > 0)) continue;
    const u = A.strip(r.url), cur = out[u];
    if (!cur || r.volume > cur.volume) out[u] = { query: r.keyword, volume: r.volume, position: r.position };
  }
  return out;
}

// The keyword each URL ranks for with the most demand, the stand-in for its top Search Console query.
function rankedPagesOf(rows) {
  const out = {};
  for (const r of rows || []) {
    if (!r.url || !(r.position <= 20) || !(r.volume > 0)) continue;
    const u = A.strip(r.url), cur = out[u];
    if (!cur || r.volume > cur.volume) out[u] = { query: r.keyword, volume: r.volume, position: r.position };
  }
  return out;
}

// What every headline number rests on — shown on the dashboard so nothing is
// silently missing: coverage of each input, and what could not be measured.
function dataQuality({ universe, ranking, collect, rendered, audit, domain, pers, portfolio, project }) {
  const extraDq = [];
  const rows = universe.rows || [];
  const tracked = new Set(ranking.tracked || []);
  const B = (ranking.rows || []).filter(r => r.period === 'B');
  const doms = [...new Set(B.map(r => r.domain))];
  const g = collect.gsc || {};
  const items = [
    { k: 'Search volumes', v: `${rows.filter(r => r.volume != null).length.toLocaleString('en-IN')} of ${rows.length.toLocaleString('en-IN')} keywords`, src: (universe.coverage || {}).source || '—', ok: rows.some(r => r.volume != null) },
    { k: 'Live rankings', v: `${Math.min((ranking.coverage.B || {}).serp || 0, tracked.size)} of ${tracked.size} tracked keywords`, src: `Google ${(Object.values(ranking.serpsSample || {})[0] || {}).source || ''} · top 20`, ok: ((ranking.coverage.B || {}).serp || 0) >= tracked.size * 0.9 },
    { k: 'Domains measured', v: doms.map(d => `${d.replace(/^www\./, '')} ${B.filter(r => r.domain === d && r.position != null).length}`).join(' · '), src: 'positions found in the tracked set', ok: true },
    pers[pers.length - 1].live && !pers[pers.length - 1].endedDaysAgo
      ? { k: 'Audit date', v: `${R.today()} — crawl, rankings, PageSpeed and listings measured live this day`, src: 'no page or live reading older than this day is reused', ok: true }
      : { k: 'Audit date', v: `Period ends ${pers[pers.length - 1].to}, run on ${R.today()}: Search Console, GA4, traffic estimates and past Google snapshots read the period; the crawl, speed, backlinks, listings and portfolio show the site as it is today`, src: 'a website cannot be crawled as it was', ok: true },
    ...(tracked.size < 30 ? [{ k: 'Keyword coverage', v: `only ${tracked.size} tracked keywords carry share of voice — treat it as indicative`, src: 'keywords left after removing brand, competitor and off-market searches', ok: false }] : []),
    { k: 'Traffic basis', v: audit.impact.base.source, src: audit.impact.base.kind === 'measured' ? 'first-party' : 'not your real traffic', ok: audit.impact.base.kind === 'measured' },
    { k: 'GA4', v: Object.values(collect.ga4 || {}).some(v => v && v.ok) ? 'connected' : 'not connected — sessions and conversions are not measured', src: 'Windsor.ai', ok: Object.values(collect.ga4 || {}).some(v => v && v.ok) },
    ...((() => { const auto = ((project || {}).competitors || []).filter(c => c.resolved); return auto.length ? [{ k: 'Competitors found automatically', v: auto.map(c => `${c.name} → ${c.domain}`).join(' · '), src: 'please confirm these are the right sites', ok: true }] : []; })()),
    ...pers.map(p => ({ k: `Search Console ${p.key}`, v: g[p.key] && g[p.key].ok ? `${(g[p.key].siteTotals || g[p.key].totals).clicks.toLocaleString('en-IN')} clicks · ${g[p.key].queries.length.toLocaleString('en-IN')} queries${g[p.key].queries.length >= 100000 ? ' (Google lists more; the top 100,000 were kept)' : ' (all returned)'}${g[p.key].coverage && g[p.key].coverage.clicks_pct != null ? ` · queries explain ${g[p.key].coverage.clicks_pct}% of clicks; the rest Google anonymises` : ''}` : 'not connected', src: 'Windsor.ai', ok: !!(g[p.key] && g[p.key].ok) })),
    ...(pers.length < 2 ? [] : [{ k: 'Period A competitors', v: pers.length === 2 && ((ranking.coverage.A || {}).serp || 0) === 0 ? 'not measurable' : 'measured', src: pers.length === 2 && ((ranking.coverage.A || {}).serp || 0) === 0 ? 'past rankings need DataForSEO historical SERPs' : 'historical SERPs', ok: !(pers.length === 2 && ((ranking.coverage.A || {}).serp || 0) === 0) }]),
    (() => {
      const sm = new Set(((collect.crawl || {}).summary || {}).sitemap_urls || []);
      const got = new Set(((collect.crawl || {}).pages || []).map(p => p.url));
      const cov = sm.size ? [...sm].filter(u => got.has(u)).length : null;
      const reused = ((collect.crawl || {}).summary || {}).reused || 0;
      const blockedN = ((collect.crawl || {}).pages || []).filter(p => p.blocked).length;
      if (blockedN) extraDq.push({ k: 'Pages the site refused', v: `${blockedN} URLs returned a bot-protection challenge instead of the page. They were left out, so findings cover ${audit.stats.html} real pages only`, src: 'the crawler slows down and never works around a challenge. Allow-list the audit, or run it with the site owner', ok: false });
      return { k: 'Crawl', v: `${audit.stats.html} HTML pages (${audit.stats.indexable} indexable)${cov != null ? ` · ${cov} of ${sm.size} sitemap URLs (${Math.round(100 * cov / sm.size)}%)` : ''}${reused ? ` · ${reused} reused from a crawl ≤ 7 days old` : ''}`, src: 'Scrapy (whole site)', ok: audit.stats.html > 0 && (cov == null || cov >= sm.size * 0.9) };
    })(),
    ...(ranking.competitiveTrend && ranking.competitiveTrend.keywords ? [{ k: 'Competitor trend', v: `${ranking.competitiveTrend.keywords} of ${ranking.competitiveTrend.of} tracked keywords like-for-like${ranking.competitiveTrend.coverage ? ` (own history ${ranking.competitiveTrend.coverage.own}, snapshots ${ranking.competitiveTrend.coverage.snapshots})` : ''}`, src: ranking.competitiveTrend.bMethod === 'own history' ? 'our daily rank tracker' : 'DataForSEO snapshots + same-method live page', ok: ranking.competitiveTrend.keywords >= ranking.competitiveTrend.of * 0.6 }] : []),
    (() => {
      // What this pass fetched fresh vs reused from the database — and how old the reused copies were.
      const st = require('./http').stats();
      const NAME = { dfs: 'DataForSEO', windsor: 'Search Console / GA4', 'live Google pages': 'live Google pages', 'ai write-ups': 'AI write-ups', apify: 'Apify', psi: 'PageSpeed', ahrefs: 'Ahrefs' };
      const parts = Object.entries(st).filter(([, v]) => v.fetched + v.reused > 0).map(([k, v]) => `${NAME[k] || k}: ${v.fetched} fetched, ${v.reused} reused${v.reused ? ` (≤ ${v.oldest_reused_h} h old)` : ''}`);
      return { k: 'Data reuse (this pass)', v: parts.join(' · ') || 'everything fetched fresh', src: 'reused only where the data cannot have changed: closed Search Console periods, past snapshots, this month\'s Ads volumes (≤ 3 d), live pages within the run (≤ 3 h), AI write-ups for identical evidence', ok: true };
    })(),
    ...(portfolio && portfolio.live ? [{ k: 'Live positions cross-check', v: portfolio.live.apify ? `${portfolio.live.apify.agree} of ${portfolio.live.apify.checked} keywords agree (${portfolio.live.apify.rate}%) · ${portfolio.live.checked} keywords checked live` : `${portfolio.live.checked} keywords checked live · no independent cross-check`, src: portfolio.live.apify ? 'Apify Google vs DataForSEO live · Selenium blocked by Google' : 'DataForSEO live', ok: !portfolio.live.apify || portfolio.live.apify.rate >= 80 }] : []),
    ...((universe.notes || []).filter(n => /brand memory/.test(n)).slice(0, 1).map(n => ({ k: 'AI labels', v: n.replace(/; both are kept.*$/, ''), src: 'project brand memory + temperature-0 models', ok: true }))),
    { k: 'Backlinks', v: !collect.links ? 'not measured' : (collect.links.brand || {}).refdomains_clean != null ? `${collect.links.brand.refdomains_clean.toLocaleString('en-IN')} clean of ${Number(collect.links.brand.refdomains_dfs ?? collect.links.brand.refdomains ?? 0).toLocaleString('en-IN')} referring domains · link gap ${(collect.links.linkGap || []).length}` : 'measured', src: collect.links ? 'Ahrefs / DataForSEO (clean = spam score under 30)' : 'needs a working Ahrefs plan or funded DataForSEO', ok: !!collect.links },
    ...(rendered.index ? [(() => { const x = rendered.index, seen = x.checked - x.unknown; return { k: 'Google index check', v: `${x.proven_by_rankings} of ${x.indexable} indexable pages proven by rankings · ${x.found} of ${seen} sampled found with site:${x.address_hidden ? ` (${x.address_hidden} with the address hidden by Google)` : ''}${x.not_found.length ? `, ${x.not_found.length} not found` : ''}${x.unknown ? ` · ${x.unknown} could not be checked` : ''}`, src: 'Google results; site: can miss a page, so confirm in Search Console', ok: !x.not_found.length }; })()] : []),
    ...(portfolio && portfolio.ranked && portfolio.ranked.total != null ? [{ k: 'Ranking keywords', v: `${portfolio.ranked.total.toLocaleString('en-IN')} found${(portfolio.ranked.reconciliation || {}).database_total != null ? ` · ${portfolio.ranked.reconciliation.database_total.toLocaleString('en-IN')} in DataForSEO's database` : ''}`, src: 'DataForSEO + live Google; its positions ran a median 2.7–4 places from Search Console on 3 brands', ok: true }] : []),
    { k: 'Core Web Vitals', v: (rendered.psi || []).length ? `${rendered.psi.length} pages (PageSpeed)` : `${(rendered.render.pages || []).length} pages (Chrome lab)`, src: (rendered.psi || []).length ? 'CrUX field + Lighthouse' : 'Selenium', ok: true }
  ];
  items.push(...extraDq);
  return items;
}

// Shapes used when an optional stage fails — every consumer reads these fields.
const ZERO_TGT = { sov: 0, share: 0, est_clicks: null };
const FALLBACK_TARGETS = () => ({ horizon_months: 12, current: ZERO_TGT, target: ZERO_TGT, leader: null, trajectory: [], milestones: [], clusters: [], clicks_basis: '', method: 'not computed (strategy stage failed)' });
const FALLBACK_STRATEGY = e => ({ candidates: [], baseline: [], portfolio: [], source: `not available — the strategy stage failed (${String((e && e.message) || e).slice(0, 120)})`, llm: null, targets: FALLBACK_TARGETS(), baselineTargets: FALLBACK_TARGETS(), clickCalib: null, failed: true });
const FALLBACK_WP = sprintDays => ({ totals: { tasks: 0, hours: 0, sprints: 0 }, sprints: [], capacity: {}, sprint_days: sprintDays, narrative: null, failed: true });

function buildDashboard(o) {
  const { project, domain, pers, collect, rendered, universe, ranking, audit, agentOut, strategy, wp } = o;
  const sevCount = s => audit.findings.filter(f => f.severity === s).length;
  const narr = ranking.sovRows.filter(s => s.cluster === '__narrative__');
  const classCounts = {};
  for (const r of universe.rows) for (const c of r.classes || []) classCounts[c] = (classCounts[c] || 0) + 1;
  const g = (collect.gsc || {});
  return {
    brand: project.brand, domain, category: project.category, narrative: project.narrative, seeds: universe.seeds, competitors: project.competitors,
    periods: pers, health: audit.health, healthPhase1: audit.impact.healthPhase1, healthAfter: audit.impact.healthAfter, scores: audit.scores, scoresPhase1: audit.impact.scoresPhase1, scoresAfter: audit.impact.scoresAfter,
    severity: { critical: sevCount('critical'), high: sevCount('high'), medium: sevCount('medium'), low: sevCount('low') },
    impact: { total: audit.impact.total, base: audit.impact.base, byAudit: audit.impact.byAudit },
    topFindings: audit.findings.filter(f => f.severity !== 'info').sort((a, b) => (A.SEV_W[b.severity] - A.SEV_W[a.severity]) || ((b.impact.clicks_high || 0) - (a.impact.clicks_high || 0))).slice(0, 15)
      .map(f => ({ id: f.id, audit: f.audit, severity: f.severity, title: f.title, affected: f.affected, impact: f.impact, effort_h: f.effort_h, owner: f.owner })),
    stats: audit.stats, stack: audit.stack,
    sov: { narrative: narr, curveSource: ranking.curve.source, clusters: o.clusterSov.slice(0, 30), coverage: ranking.coverage, brandTrend: ranking.brandTrend ? { source: ranking.brandTrend.source, A: ranking.brandTrend.A, B: ranking.brandTrend.B } : null,
      brandActual: ranking.brandActual || null, competitiveTrend: ranking.competitiveTrend || null, calibration: ranking.calibration ? { ...ranking.calibration, examples: undefined } : null,
      method: { cities: ((ranking.serpsSample && Object.values(ranking.serpsSample)[0]) || {}).source || '', tracked: (ranking.tracked || []).length } },
    movement: o.movement,
    keywords: { total: universe.rows.length, classes: classCounts, templates: (universe.templates || []).slice(0, 12).map(t => ({ template: t.template, members: t.members.length, volume: t.volume, examples: t.members.slice(0, 4) })), sources: universe.sources },
    strategy: { source: strategy.source, portfolio: strategy.portfolio.slice(0, 80), targets: strategy.targets, baselineTargets: strategy.baselineTargets.target, llm: strategy.llm ? { themes: strategy.llm.themes, content_plan: strategy.llm.content_plan, link_plan: strategy.llm.link_plan, rationale: strategy.llm.rationale, risks: strategy.llm.risks } : null },
    workplan: { totals: wp.totals, sprints: wp.sprints.slice(0, 16).map(s => ({ n: s.n, start: s.start, end: s.end, used: s.used, tasks: s.tasks.length, top: s.tasks.slice(0, 6) })), narrative: wp.narrative },
    agents: agentOut && !agentOut.skipped ? Object.fromEntries(Object.entries(agentOut).map(([k, v]) => [k, { summary: v.summary || v.narrative_summary || '', quick_wins: v.quick_wins || [], unverified: (v.unverified_numbers || []).length }])) : null,
    gsc: Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v && v.ok ? { totals: v.totals, from: v.from, to: v.to, daily: v.daily } : { error: v && v.error }])),
    ga4: collect.ga4 || {},
    measurement: (() => {
      const gOk = Object.values(g).some(v => v && v.ok), gaOk = Object.values(collect.ga4 || {}).some(v => v && v.ok);
      const sum = (collect.crawl || {}).summary || {}, tracked = (ranking.tracked || []).length;
      const notMeasured = [
        ...(gOk ? [] : ['Your real clicks, impressions and click-through rate', ...(rendered.index ? [] : ['Which pages Google has actually indexed']), 'CTR-loss and query-level cannibalisation findings (only results-page cannibalisation is seen)']),
        ...(gaOk ? [] : ['Organic sessions, engagement and conversions'])
      ];
      return { audit_date: R.today(), search_console: gOk, ga4: gaOk, traffic: audit.impact.base, traffic_accuracy: audit.impact.base.kind === 'estimate' && /DataForSEO/.test(audit.impact.base.source) ? P.trafficAccuracy(db.labelsLike('trafficcal|'), audit.impact.base.clicks) : null, index_check: rendered.index ? { indexable: rendered.index.indexable, proven: rendered.index.proven_by_rankings, checked: rendered.index.checked, found: rendered.index.found, not_found: rendered.index.not_found.length, unknown: rendered.index.unknown } : null, gsc_window: pers.map(p => ({ key: p.key, from: p.gscFrom || p.from, to: p.gscTo || p.to, lag: p.gscLagDays || 0 })), not_measured: notMeasured,
        tracked_keywords: tracked, low_keyword_coverage: tracked < 30, crawl: { reused: sum.reused || 0, seconds: sum.seconds || null } };
    })(),
    organic: Object.fromEntries(Object.entries(collect.organic || {}).map(([k, v]) => [k, { latest: v.latest, periods: v.periods, months: v.months, error: v.error }])),
    marketLeaders: ranking.leaders || null,
    localMerchant: {
      visibility: ranking.localShop || null,
      listings: ((collect.localMerchant || {}).listings) || {},
      shopping: Object.fromEntries(Object.entries((collect.localMerchant || {}).shopping || {}).map(([k, v]) => [k, v && v.items ? { query: v.query, results: v.items.length, sellers: [...new Set(v.items.map(i => i.seller).filter(Boolean))].slice(0, 10), price_min: Math.min(...v.items.map(i => i.price).filter(x => x != null)) || null } : v])),
      live: (collect.localMerchant || {}).live ? { status: collect.localMerchant.live.status, results: (collect.localMerchant.live.results || []).map(r => ({ kind: r.kind, who: r.who, domain: r.domain, name: r.name, rating: r.rating, reviews: r.reviews, category: r.category, website: r.website, claim_prompt: r.claim_prompt, tiles: (r.tiles || []).length, error: r.error })) } : null,
      merchant: (collect.firstParty || {}).merchant ? (({ issues, ...m }) => ({ ...m, issues: (issues || []).slice(0, 15) }))(collect.firstParty.merchant) : null,
      scores: { local: audit.scores.local, merchant: audit.scores.merchant }
    },
    firstParty: {
      bing: (collect.firstParty || {}).bing ? (({ daily, queries, ...b }) => ({ ...b, queries: (queries || []).slice(0, 50), daily: (daily || []).slice(-120) }))(collect.firstParty.bing) : { ok: false, error: 'not read' },
      gbp: (collect.firstParty || {}).gbp ? (({ per_location, ...g }) => ({ ...g, per_location: (per_location || []).slice(0, 40) }))(collect.firstParty.gbp) : { ok: false, error: 'not read' },
      inspection: rendered.inspection ? (r => r.ok ? { ok: true, site: r.site, inspected: r.inspected, failed: r.failed,
        summary: ['PASS', 'NEUTRAL', 'FAIL', 'PARTIAL'].reduce((o, v) => ({ ...o, [v.toLowerCase()]: r.results.filter(x => x.verdict === v).length }), {}),
        coverage: Object.entries(r.results.reduce((o, x) => { if (x.coverage) o[x.coverage] = (o[x.coverage] || 0) + 1; return o; }, {})).sort((a, b) => b[1] - a[1]).map(([state, n]) => ({ state, n })),
        canonical_mismatch: r.results.filter(x => x.google_canonical && x.user_canonical && x.google_canonical !== x.user_canonical).length, source: r.source } : { ok: false, error: r.error })(rendered.inspection) : { ok: false, error: 'not read' }
    },
    links: collect.links ? { brand: collect.links.brand, competitors: collect.links.competitors, linkGap: (collect.links.linkGap || []).length, toxic: (collect.links.toxic || []).length, broken: (collect.links.broken || []).length, velocity: collect.links.velocity } : null,
    cwv: (rendered.psi || []).map(p => ({ url: p.url, scores: p.scores, field: p.field, lab: p.lab })),
    lab: (rendered.render.pages || []).map(p => ({ url: p.url, lcp: p.lcp, cls: p.cls, tbt: p.tbt, ttfb: (p.timing || {}).ttfb, requests: (p.resources || []).length })),
    notes: [...(universe.notes || []).filter(n => /measured Google Ads volume/.test(n)), ...(ranking.notes || [])],
    dataQuality: dataQuality({ universe, ranking, collect, rendered, audit, domain, pers, portfolio: o.portfolio, project })
  };
}

// Server boot: nothing runs, but say which runs were interrupted.
module.exports = { run, stop, subscribe, logOf, isRunning, running, RUNS_DIR, buildDashboard };
