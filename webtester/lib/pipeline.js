// One audit, end to end.
//
//   1 inventory   fast HTTP crawl of the whole site (+ Apify cloud crawl if on),
//                 competitors' inventories for the architecture comparison
//   2 measure     Selenium harness on the brand (smart sample of pages) and on
//                 each competitor (light), Google PageSpeed/CrUX in parallel
//   3 checks      broken links, asset minification + W3C validation, image and
//                 video text (vision OCR), spelling + grammar references
//   4 analyse     the ticked agents, several at a time, each on its own model
//   5 scorecard   the overall summary
//
// Every phase is gated on the ticked boxes: an audit of "Spell Check" alone does
// not run PageSpeed, the link checker or the competitor crawls.
'use strict';
const fs = require('fs');
const path = require('path');
const { audits, results, clients } = require('../db');
const config = require('./config');
const jobs = require('./jobs');
const inventory = require('./inventory');
const probe = require('./probe');
const psi = require('./psi');
const linkcheck = require('./linkcheck');
const assets = require('./assets');
const language = require('./language');
const ocr = require('./ocr');
const apify = require('./apify');
const perf = require('./perf');
const capacity = require('./capacity');
const runner = require('./runner');
const models = require('./models');
const { AGENTS, byKey } = require('./agents');
const { mapLimit } = require('./pool');
const cancel = require('./cancel');
const keys = require('./keys');

const NEEDS = {
  inventory: ['architecture', 'clickflow', 'links'],
  competitorInventory: ['architecture'],
  mobile: ['speed', 'vitals', 'buttons', 'fonts', 'headerfooter', 'clickflow'],
  coverage: ['code', 'css', 'speed'],
  forms: ['forms'],
  videos: ['videos', 'spell', 'grammar'],
  psi: ['speed', 'vitals', 'code', 'css'],
  links: ['links', 'forms', 'clickflow'],
  perf: ['speed', 'vitals', 'code', 'css', 'images'],
  responsive: ['responsive', 'buttons', 'fonts', 'headerfooter', 'clickflow'],
  assets: ['code', 'css'],
  language: ['spell', 'grammar'],
  ocr: ['spell', 'grammar', 'videos'],
  sweep: ['architecture', 'links', 'code', 'clickflow'],
  competitors: AGENTS.map(a => a.key)
};
const want = (scope, k) => NEEDS[k].some(a => scope.includes(a));
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

function siteFile(id) { return path.join(audits.dir(id), 'site.json'); }
function loadSite(id) { return JSON.parse(fs.readFileSync(siteFile(id), 'utf8')); }

/* Text inside images, banners and video frames — read by the vision model.
   Returns the model spend. Shared by the audit and by Re-analyse's repair. */
async function readImages(site, dir, limit, L) {
  if (!config.get('openrouter_key')) { site.ocrError = 'no OpenRouter key — the vision model cannot run'; return 0; }
  try {
    const r = await ocr.readAll(site.brand, dir, { limit, onLog: L });
    site.ocr = r.items; delete site.ocrError;
    const failed = r.items.filter(x => x.error);
    L(`OCR: text found in ${r.items.filter(x => x.text).length} of ${r.items.length} images/frames${failed.length ? ` (${failed.length} could not be read: ${failed[0].error})` : ''}`, failed.length === r.items.length && failed.length ? 'warn' : undefined);
    return r.cost || 0;
  } catch (e) { if (e.cancelled) throw e; site.ocrError = e.message; L(`OCR unavailable: ${e.message}`, 'warn'); return 0; }
}
// Image text that never got read because the vision model call failed.
const ocrBroken = site => !!site.brand && (!!site.ocrError || ((site.ocr || []).length > 0 && site.ocr.every(x => x.error)));

/* Spelling and grammar references over every text block on the brand pages,
   plus whatever the vision model read inside images. */
async function checkLanguage(site, fast, L) {
  const client = site.client, opt = site.options;
  const home = site.brand.pages.find(p => p.collect) || {};
  const map = new Map();
  for (const p of site.brand.pages) for (const b of ((p.collect || {}).text) || []) {
    let e = map.get(b.t); if (!e) { e = { t: b.t, pages: [], where: b.where, tag: b.tag, source: b.tag === 'alt' ? 'alt text' : b.where === 'meta' ? 'meta' : 'page' }; map.set(b.t, e); }
    if (!e.pages.includes(p.url)) e.pages.push(p.url);
  }
  for (const o of site.ocr || []) if (o.text) map.set('ocr:' + o.url + o.time, { t: o.text.replace(/\s*\/\s*/g, '. '), pages: [o.page], where: o.kind, tag: o.kind, source: o.kind });
  const blocks = [...map.values()];
  const consistency = language.variantConsistency(blocks.map(b => b.t).join('\n'));
  const v = language.variantFor(((home.collect || {}).doc || {}).lang, hostOf(client.url), opt.language, consistency);
  L(`Language: ${blocks.length} unique text blocks (${Math.round(blocks.reduce((sum, b) => sum + b.t.length, 0) / 1024)} KB), variant ${v.variant} — from ${v.reason}`);
  site.language = { variant: v.variant, variantReason: v.reason, consistency };
  const cands = language.spellingCandidates(blocks, [client.brand, ...client.competitors.map(hostOf), hostOf(client.url)]);
  const [lt, verified] = await Promise.all([
    language.checkBlocks(blocks, v.variant, { maxBytes: fast ? 120000 : 400000, onProgress: (n, of) => L(`LanguageTool: batch ${n}/${of}`) })
      .catch(e => { if (e.cancelled) throw e; site.language.error = e.message; L(`LanguageTool unavailable: ${e.message}`, 'warn'); return null; }),
    language.verifyWords(cands, 250)
  ]);
  if (lt) {
    site.language.lt = lt; L(`LanguageTool: ${lt.matches.length} flags (${lt.matches.filter(m => m.category === 'TYPOS').length} spelling)`);
    // Weak or wordy single words get thesaurus alternatives beside the flag.
    const wordy = lt.matches.filter(m => ['STYLE', 'REDUNDANCY'].includes(m.category) && /^[A-Za-z]{3,}$/.test((m.text || '').trim())).slice(0, 30);
    await mapLimit(wordy, 4, async m => { const t = await language.thesaurus(m.text.trim()).catch(() => null); if (t && t.words.length) { m.synonyms = t.words; m.synonymSource = t.source; } });
    if (wordy.length) L(`Thesaurus: alternatives for ${wordy.filter(m => m.synonyms).length} flagged words (${config.get('mw_thesaurus_key') ? 'Merriam-Webster Thesaurus' : 'Datamuse'})`);
  }
  site.language.spelling = verified;
  L(`Dictionary: ${cands.length} words not in Webster's web2 — verified against Datamuse${config.get('mw_key') ? ' + Merriam-Webster' : ''}`);
}

async function run(auditId) {
  const a = audits.get(auditId);
  const client = clients.get(a.client_id);
  const dir = audits.dir(auditId);
  const scope = a.scope, opt = a.options;
  const L = (t, k) => jobs.log(auditId, t, k);
  const phase = (p, label) => { audits.set(auditId, { phase: p, status: p === 'analysing' ? 'analysing' : 'probing' }); jobs.setState(auditId, { phase: p, phaseLabel: label }); L(`— ${label} —`, 'phase'); };
  const site = { client, options: opt, scope, auditId, competitors: [], psi: { brand: [] } };
  let cost = 0;
  const t0 = Date.now();
  // Fast (default): Chrome workers in parallel, Google/Lighthouse as the speed
  // reference, every agent at once. Thorough: one page at a time on a quiet
  // machine, throttled phone runs — slower, with the most exact local timings.
  const fast = opt.speed !== 'thorough';
  const T = {}; let tMark = Date.now();
  const lap = name => { T[name] = Math.round((Date.now() - tMark) / 1000); tMark = Date.now(); };
  const dur = s => s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  if (cancel.isCancelled()) {            // stopped while waiting in the queue
    audits.set(auditId, { status: 'stopped', error: 'Stopped by the user before it started', finished_at: new Date().toISOString() });
    return;
  }
  try {
    audits.set(auditId, { status: 'probing' });
    L(`WebTester+ audit #${auditId} for ${client.brand} (${client.url}) — ${scope.length} areas: ${scope.map(k => byKey(k).short).join(', ')}`);
    { const ps = probe.status(); if (ps.translated) L(`⚠ ${ps.warning}`, 'warn'); }
    // A rejected OpenRouter key would fail every analysis after ten minutes of
    // measuring — find out in a second instead.
    const ready = await keys.openrouterReady();
    if (!ready.ok) throw new Error(ready.message);
    if (ready.unsure) L('Could not confirm the OpenRouter key just now (provider unreachable) — continuing; model calls retry on their own.', 'warn');
    for (const k of scope) results.upsert(auditId, k, { status: 'pending', model: config.get('openrouter_key') ? models.modelFor(k) : '' });
    jobs.setState(auditId, { agents: Object.fromEntries(scope.map(k => [k, { status: 'pending', model: models.nameOf(models.modelFor(k)) }])) });

    // ---- 1 inventory -------------------------------------------------------
    phase('inventory', 'Mapping every page of the site');
    site.inventory = await inventory.crawl(client.url, { limit: opt.inventory_pages, maxMs: fast ? 45000 : 240000, onProgress: (n, of) => L(`Inventory: ${n} pages mapped (limit ${of})`) });
    const inv = site.inventory;
    L(`Inventory: ${inv.pages.length} URLs (${inv.pages.filter(p => p.status === 200).length} OK), sitemap ${inv.sitemap.total ? `${inv.sitemap.total.toLocaleString()} URLs${inv.sitemap.estimated ? ' (estimated)' : ''} in ${inv.sitemap.files.length} file(s)` : 'not found'}, robots.txt ${inv.robots.found ? 'found' : 'not found'}${inv.hostProblem ? ` — ⚠ ${inv.hostProblem.url} fails: ${inv.hostProblem.error}` : ''}`);
    // Platform and size decide how the site is sampled and how far the sweep goes.
    const prof = inventory.profile(inv);
    const plat = inv.platform || { name: 'unknown' };
    site.profile = { platform: plat, tier: prof.tier, size: prof.size, sizeEstimated: prof.sizeEstimated, templates: prof.templates.slice(0, 60), templateCount: prof.templates.length };
    L(`Site: ${plat.name}${plat.framework ? ` on ${plat.framework}` : ''}${plat.jsRendered ? ' (renders with JavaScript)' : ''} — ${prof.tier} (${prof.size.toLocaleString()} URLs${prof.sizeEstimated ? ', estimated' : ''}), ${prof.templates.length} page template${prof.templates.length === 1 ? '' : 's'}${prof.templates.length ? `: ${prof.templates.slice(0, 5).map(t => `${t.pattern} ×${t.count}`).join(', ')}` : ''}`);
    if (inv.gate) {
      if (/password|login wall/.test(inv.gate)) throw new Error(`The site is behind a ${inv.gate}. WebTester+ audits what visitors can see — open the site to the public (or give a preview URL that is) and run the audit again.`);
      L(`⚠ The home page is a ${inv.gate} — the audit measures that page as visitors currently see it`, 'warn');
    }
    // Automatic scale: budgets grow with the site (the user's settings are the floor).
    if (opt.scale !== 'manual') {
      const T = { small: { deep: 15, sweep: 300, min: 3 }, medium: { deep: 12, sweep: 300, min: 4 }, large: { deep: 20, sweep: 500, min: 5 }, 'very large': { deep: 25, sweep: 800, min: 6 } }[prof.tier];
      const okPagesN = inv.pages.filter(p => p.status === 200).length;
      opt.deep_pages = prof.tier === 'small' ? Math.max(1, Math.min(Math.max(opt.deep_pages, T.deep), Math.max(okPagesN, prof.size))) : Math.max(opt.deep_pages, T.deep);
      opt.sweep_pages = Math.max(opt.sweep_pages || 0, T.sweep);
      opt.sweep_minutes = Math.max(opt.sweep_minutes || 0, T.min);
      site.options = opt;
      L(`Scale (${prof.tier} site): ${opt.deep_pages} pages tested in depth across the templates, site sweep up to ${opt.sweep_pages} pages / ${opt.sweep_minutes * (fast ? 1 : 3)} min`);
    }
    const spaShare = inv.pages.filter(p => p.spa).length / Math.max(1, inv.pages.length);
    const okCount = inv.pages.filter(p => p.status === 200).length;
    if (inv.robots.blocksStart) L(`robots.txt blocks the home page itself (${inv.robots.blocksStart}) — search engines will not crawl it`, 'warn');
    const timeouts = inv.pages.filter(p => p.error === 'timeout').length;
    if (timeouts) L(`Inventory: ${timeouts} pages did not answer within 20s`, 'warn');
    // Apify is the scraper: a cloud browser crawl that runs in the BACKGROUND
    // with a time cap and keeps whatever it rendered. Only the architecture map
    // (and the site sweep's page list) wait for it; nothing else does.
    const apifyP = (opt.apify && config.get('apify_token') && want(scope, 'inventory')) ? (async () => {
      const why = spaShare > 0.3 ? ' (the site renders with JavaScript — the HTTP crawl sees little)' : okCount < 10 ? ` (the HTTP crawl reached only ${okCount} pages)` : '';
      L(`Apify: cloud browser crawl of ${client.url} started in the background${why}`);
      try {
        const pages = await apify.crawl(inv.start, { maxPages: Math.min(opt.inventory_pages, 250), maxSeconds: fast ? 180 : 420, onLog: L });
        const added = apify.merge(inv, pages, inventory.norm);
        L(`Apify: ${pages.length} pages rendered, ${added} new URLs added to the inventory`);
      } catch (e) { if (e.cancelled) throw e; L(`Apify crawl failed: ${e.message} — continuing with the HTTP inventory`, 'warn'); }
    })() : Promise.resolve();
    let seeds = inventory.sample(inv, opt.deep_pages);
    if (!seeds.length) {
      // Nothing usable from the HTTP crawl (blocked, timed out, JavaScript-only):
      // Chrome starts at the home page and discovers the rest itself.
      seeds = [inv.start || client.url];
      L(`Deep-test sample: the HTTP crawl produced no usable pages — Chrome will start at the home page and follow the site's own links`, 'warn');
    } else {
      const covered = new Set(seeds.map(inventory.templateKeyer(inv)));
      site.profile.sampledTemplates = covered.size;
      L(`Deep-test sample: ${seeds.length} pages — home, main navigation, then one page of every template (${Math.min(covered.size, prof.templates.length)} of ${prof.templates.length} covered), weighted toward the biggest`);
    }

    lap('inventory');

    /* ---- 2 the work graph ----------------------------------------------------
       Every data source is its own worker, and every agent starts the moment
       the sources IT needs are ready — Architecture does not wait for the
       device test, Spelling does not wait for Lighthouse. Browsers are the
       scarce resource on this machine, so the Chrome-driving sources are
       scheduled by memory: the brand pass and the competitors side by side,
       then the device test beside Lighthouse. Everything network-bound (links,
       assets, OCR, LanguageTool, the models) runs whenever its input exists.   */
    phase('measure', fast ? 'Working in parallel — pages, competitors, devices, Google performance, analysis as data arrives' : 'Testing pages in Chrome (Selenium) and asking Google');
    const startUrl = inv.start || client.url;
    const cap = capacity.browsers(4);
    L(`Capacity: ${cap.gb} GB of memory reclaimable → ${cap.n} parallel browser${cap.n > 1 ? 's' : ''}${cap.n < 3 ? ' (memory-bound: more would swap and slow every page down)' : ''}`);
    const ms = () => Math.round((Date.now() - t0) / 1000);
    const usePsi = !!config.get('psi_key');
    const guard = (name, fn) => async () => {
      try { await fn(); } catch (e) { if (e.cancelled || cancel.isCancelled()) throw e; L(`${name} failed: ${e.message}`, 'warn'); }
      finally { T[name] = ms(); }
    };

    // -- brand pass -------------------------------------------------------------
    const brandP = probe.run({
      url: startUrl, label: 'brand', dir, out: path.join(dir, 'probe-brand.json'), seeds,
      // In fast mode one browser slot is left for the competitors running beside it.
      pages: opt.deep_pages, workers: fast ? Math.min(3, cap.n) : 1, fast,
      mobilePages: fast ? 0 : (want(scope, 'mobile') ? opt.mobile_pages : 0),
      // Block-level JS coverage switches off V8's optimisation while it records
      // — 30-60s extra on an animation-heavy page. In fast mode Lighthouse's own
      // unused-JS/CSS audits stand in for it.
      coveragePages: fast ? 0 : (want(scope, 'coverage') ? opt.coverage_pages : 1),
      shotPages: 8, forms: want(scope, 'forms') ? opt.forms : 'off', formsLimit: 8, testEmail: opt.test_email, videos: want(scope, 'videos') ? 4 : 0, deadline: fast ? (/large/.test(prof.tier) ? 1200 : 900) : 3000,
      robots: (inv.robots && inv.robots.rules) || []
    }, ev => {
      if (ev.event === 'page') L(`Chrome ▸ brand page ${ev.i + 1}/${ev.n}: ${ev.url} — ${(ev.ms / 1000).toFixed(1)}s${ev.status ? ', HTTP ' + ev.status : ''}${ev.popups ? `, ${ev.popups} pop-up${ev.popups > 1 ? 's' : ''} handled` : ''}${ev.froze ? ' ⚠ the page stopped responding — recovered and measured with its scripts off' : ''}${ev.blocked ? ' ⚠ BLOCKED by a bot challenge' : ''}${ev.error ? ' ⚠ ' + ev.error : ''}`);
      else if (ev.event === 'log') L(`Chrome ▸ ${ev.message}`, 'warn');
      else if (ev.event === 'mobile') L(`Chrome ▸ phone profile ${ev.i + 1}/${ev.n}: ${ev.url} — ${(ev.ms / 1000).toFixed(1)}s`);
      else if (ev.event === 'form') L(`Chrome ▸ testing ${ev.role} form on ${ev.page} (sandboxed: ${opt.forms === 'submit' ? 'LIVE submission enabled' : 'nothing is sent'})`);
      else if (ev.event === 'phase') L(ev.name === 'human journeys' ? 'Chrome ▸ using the home page like a visitor: keyboard Tab-through, menus, calls-to-action, search, iframes, web components' : `Chrome ▸ ${ev.name} pass`);
      else if (ev.event === 'error' || ev.event === 'fatal') L(`Chrome ▸ ${ev.message}`, 'warn');
    }).then(r => {
      site.brand = r;
      T.brand = ms();
      const blocked = r.pages.filter(p => p.blocked).length, froze = r.pages.filter(p => p.froze).length;
      L(`Chrome: ${r.pages.length} brand pages${r.mobile.length ? ` + ${r.mobile.length} phone runs` : ''} + ${r.forms.length} forms tested in ${r.seconds}s with ${r.workers || 1} worker(s)${froze ? ` — ⚠ ${froze} page${froze > 1 ? 's' : ''} stopped responding and ${froze > 1 ? 'were' : 'was'} measured with scripts off` : ''}${blocked ? ` — ⚠ ${blocked} pages served a bot challenge` : ''}${r.restarts ? ` — browser restarted ${r.restarts}×` : ''}`);
      if (r.partial) L(`Chrome: the harness stopped early — using the ${r.pages.length} pages it had measured (${r.partialReason})`, 'warn');
      if (!r.pages.some(p => p.collect)) throw new Error(`Chrome could not load ${startUrl}: ${(r.errors || []).join('; ') || (r.pages[0] || {}).error || 'no page data'}`);
      if (r.pages.length && r.pages.every(p => p.blocked)) {
        const st = (r.pages[0] || {}).status;
        throw new Error(`${hostOf(startUrl)} blocks automated browsers (${st ? 'HTTP ' + st + ', ' : ''}a bot-protection / challenge page on every page tested). Nothing meaningful can be measured from outside. Ask the site owner to allow-list the auditing machine's IP or user agent ("WebTesterPlus"), or audit a staging URL.`);
      }
      return r;
    });

    // -- competitors (one browser, one at a time) --------------------------------
    const attachPerf = () => { site.competitors = (site.competitors || []).map(c => ({ ...c, psi: (site.psiCompetitors || {})[c.url] || c.psi || null })); };
    const compProbes = () => mapLimit(client.competitors, 1, async (c, i) => {
      try {
        const cs = await inventory.crawl(c, { limit: want(scope, 'competitorInventory') ? (fast ? 40 : 80) : 20, maxMs: fast ? 12000 : 120000 }).catch(e => { if (e.cancelled) throw e; return null; });
        if (cs) L(`Competitor ${hostOf(c)}: ${cs.pages.length} URLs mapped`);
        const cseeds = cs ? inventory.sample(cs, opt.competitor_pages) : [];
        const r = await probe.run({ url: (cs && cs.start) || c, label: `comp${i + 1}`, dir, out: path.join(dir, `probe-comp${i + 1}.json`), seeds: cseeds, fast,
          pages: fast ? 1 : opt.competitor_pages, workers: 1, mobilePages: !fast && want(scope, 'mobile') ? 1 : 0, coveragePages: !fast && want(scope, 'coverage') ? 1 : 0, shotPages: 1, forms: 'off', videos: 0, deadline: fast ? 300 : 900, robots: (cs && cs.robots && cs.robots.rules) || [], journeys: false },
        ev => { if (ev.event === 'page') L(`Chrome ▸ competitor ${hostOf(c)} page ${ev.i + 1}/${ev.n}${ev.blocked ? ' ⚠ blocked' : ''}`); });
        return { url: c, label: `comp${i + 1}`, probe: r, inventory: cs };
      } catch (e) { if (e.cancelled) throw e; L(`Competitor ${hostOf(c)} could not be tested: ${e.message}`, 'warn'); return { url: c, error: e.message }; }
    });
    // After the brand pass, in both modes — while it runs, every browser slot
    // this machine can afford is working on the brand's own pages.
    const compP = brandP.then(() => compProbes()).then(res => {
      site.competitors = (res || []).filter(Boolean);
      attachPerf();
      T.competitors = ms();
      L(`Competitors: ${site.competitors.filter(c => c.probe).length} of ${client.competitors.length} measured`);
    });

    // -- performance: Google-side at once; local Lighthouse after the brand pass --
    const startPerf = () => perf.measure({ brandUrls: seeds.slice(0, opt.psi_pages), competitorUrls: client.competitors, onLog: L, localPages: fast ? 2 : 4 })
      .then(r => {
        site.perf = r;
        site.psi = { brand: r.brand };
        site.psiCompetitors = Object.fromEntries(Object.entries(r.competitors).map(([u, v]) => [u, v.mobile || v.desktop]));
        attachPerf();
        if (!r.brand.length) { site.psiError = r.errors[0] || 'no performance source available'; L(`Performance: ${site.psiError}`, 'warn'); }
        else if (r.source.startsWith('Lighthouse')) L('Performance: local Lighthouse (the engine PageSpeed Insights runs). Add a free PageSpeed key in Settings for Google-side runs of every page plus real-user field data.', 'warn');
      });
    // Local Lighthouse follows the competitors in the same single-browser lane
    // (Google-side PageSpeed has no local cost and starts at once).
    const perfP = want(scope, 'perf') ? ((!fast || usePsi) ? startPerf() : compP.then(() => startPerf())).finally(() => { T.performance = ms(); }) : Promise.resolve();

    // -- sources that need the brand pages ----------------------------------------
    const after = (name, fn) => brandP.then(guard(name, fn));
    // The brand pass has learned the site freezes on scroll: later passes do not scroll it.
    const siteFreezes = () => !!(site.brand && (site.brand.careful || site.brand.pages.filter(p => p.froze).length >= 2));
    const respP = want(scope, 'responsive') ? after('devices', async () => {
      const urls = site.brand.pages.filter(p => p.collect && !p.error && !p.blocked).map(p => p.finalUrl || p.url).slice(0, opt.responsive_pages);
      L(`Devices: ${urls.length} pages × 10 devices (desktop, MacBook, iPad Pro/Air/landscape, Galaxy Tab, iPhone 15 Pro/SE, Pixel 8, Galaxy S24)…`);
      const rc = capacity.browsers(4);
      try {
        // Clamp to capacity. The old floor of 2 ignored rc.n, so on a host that
        // fits one browser the device pass opened two and went to swap — then
        // reported its own paging as the site's slowness. Clamping changes
        // nothing on a machine with room; it only stops over-committing a small one.
        const r = await probe.responsive({ pages: urls, dir, out: path.join(dir, 'responsive-brand.json'), workers: Math.min(rc.n, fast ? Math.max(2, rc.n - 1) : 2), fullPages: 2, deadline: fast ? 420 : 900, fast, careful: siteFreezes() },
          ev => { if (ev.event === 'done') L(`Devices: ${ev.cells} page×device checks in ${ev.seconds}s`); });
        site.responsive = r;
        if (!site.brand.mobile.length) site.brand.mobile = r.full || [];
      } catch (e) { if (e.cancelled) throw e; site.responsiveError = e.message; L(`Device test failed: ${e.message}`, 'warn'); }
    }) : Promise.resolve();
    const linksP = want(scope, 'links') ? after('links', async () => {
      const targets = linkcheck.uniqueTargets(site.brand.pages);
      L(`Links: checking ${Math.min(targets.length, opt.link_limit)} unique targets${targets.length > opt.link_limit ? ` (of ${targets.length})` : ''}…`);
      const r = await linkcheck.checkAll(targets, { limit: opt.link_limit, onProgress: (n, of) => { if (n % 100 === 0) L(`Links: ${n}/${of} checked`); } });
      site.links = { ...r, static: linkcheck.staticChecks(site.brand.pages) };
      const broken = r.checked.filter(x => ['broken', 'server-error', 'dns-failure', 'tls-error', 'timeout', 'unreachable'].includes(x.verdict)).length;
      L(`Links: ${r.checked.length} checked — ${broken} failing, ${r.checked.filter(x => x.verdict === 'redirect-chain').length} redirect chains, ${r.checked.filter(x => x.verdict === 'bot-blocked').length} bot-blocked${r.rateLimited && r.rateLimited.first ? ` — the site rate-limited ${r.rateLimited.first} checks (HTTP 429); after slow retries ${r.rateLimited.unverified} remain unverified` : ''}`, r.rateLimited && r.rateLimited.unverified ? 'warn' : undefined);
    }) : Promise.resolve();
    const assetsP = want(scope, 'assets') ? after('assets', async () => {
      site.assets = { files: await assets.auditFiles(site.brand.pages) };
      L(`Assets: ${site.assets.files.length} CSS/JS files inspected (${site.assets.files.filter(f => f.minified === false).length} not minified)`);
      site.assets.validator = await assets.validate(site.brand.pages.filter(p => p.collect).slice(0, 3).map(p => p.finalUrl || p.url));
      L(`W3C validator: ${site.assets.validator.map(v => `${new URL(v.url).pathname} ${v.error ? 'unavailable' : v.messages.filter(m => m.type === 'error').length + ' errors'}`).join(', ')}`);
    }) : Promise.resolve();
    // -- the site sweep: EVERY page, lightly, in Chrome ----------------------------
    // After the brand pass and the device test (browsers are this machine's
    // scarce resource) and after Apify's list, so it covers the fullest page
    // list. Links Chrome finds on rendered pages are followed too.
    const sweepP = want(scope, 'sweep') ? Promise.all([brandP, respP.catch(() => {}), apifyP.catch(() => {})]).then(guard('sweep', async () => {
      const deep = new Set(site.brand.pages.map(p => inventory.norm(p.url)));
      const listed = inv.pages.filter(p => (p.status === 200 || p.via === 'apify') && /html/.test(p.type || 'text/html')).map(p => p.finalUrl || p.url);
      const limit = opt.sweep_pages || config.num('sweep_pages');
      const urls = [...new Set(listed)].filter(u => !deep.has(inventory.norm(u))).slice(0, limit);
      const rc = capacity.browsers(3);
      const secs = Math.round((opt.sweep_minutes || config.num('sweep_minutes')) * (fast ? 1 : 3) * 60);
      L(`Site sweep: ${urls.length || 'all'} further pages checked in Chrome (${rc.n} browser${rc.n > 1 ? 's' : ''}, up to ${Math.round(secs / 60)} min) — pop-ups, freezes, broken images, JavaScript errors, sideways scrolling; links Chrome finds are followed`);
      if (siteFreezes()) L('Site sweep: this site\'s pages freeze in Chrome — the sweep reads each page with its scripts switched off (status, titles, headings, meta, links, images; pop-ups and JavaScript errors come from the deep-tested pages)', 'warn');
      const r = await probe.sweep({ url: startUrl, urls: urls.length ? urls : [startUrl], dir, out: path.join(dir, 'sweep-brand.json'), workers: Math.max(1, rc.n), deadline: secs, limit, discover: true, fast, careful: siteFreezes(), robots: (inv.robots && inv.robots.rules) || [] },
        ev => { if (ev.event === 'page' && (ev.i + 1) % 10 === 0) L(`Site sweep: ${ev.i + 1} pages checked`); });
      site.sweep = r;
      const froze = r.pages.filter(p => p.froze).length, pops = r.pages.filter(p => (p.popups || []).length).length;
      L(`Site sweep: ${r.pages.length} pages checked in ${r.seconds}s${r.discovered ? `, ${r.discovered} found by following rendered links` : ''}${pops ? `, pop-ups on ${pops}` : ''}${froze ? `, ⚠ ${froze} stopped responding` : ''}${r.unvisited ? ` — ${r.unvisited} not reached before the ${Math.round(secs / 60)}-min cap` : ''}${r.partial ? ' (partial)' : ''}`);
    })) : Promise.resolve();

    const ocrP = want(scope, 'ocr') ? after('ocr', async () => {
      cost += await readImages(site, dir, fast ? Math.min(opt.ocr_images, 16) : opt.ocr_images, L);
    }) : Promise.resolve();
    const langP = want(scope, 'language') ? ocrP.then(guard('language', () => checkLanguage(site, fast, L))) : Promise.resolve();

    // Everything measured — the stored snapshot that Re-analyse and the Builder use.
    const S = { brand: brandP, competitors: compP, perf: perfP, devices: respP, links: linksP, assets: assetsP, ocr: ocrP, language: langP, apify: apifyP, sweep: sweepP };
    const allData = Promise.all(Object.values(S)).then(() => { T.data = ms(); attachPerf(); fs.writeFileSync(siteFile(auditId), JSON.stringify(site)); });

    // ---- 3 agents, each on its own inputs ---------------------------------------
    const DEPS = {
      architecture: ['brand', 'competitors', 'apify', 'sweep'], code: ['brand', 'assets', 'perf', 'competitors', 'sweep'], speed: ['brand', 'perf', 'competitors'],
      vitals: ['brand', 'perf', 'devices', 'competitors'], images: ['brand', 'competitors'], videos: ['brand', 'ocr', 'competitors'],
      clickflow: ['brand', 'devices', 'competitors', 'sweep'], buttons: ['brand', 'devices', 'competitors'], spell: ['language'], grammar: ['language'],
      links: ['links', 'sweep'], css: ['brand', 'assets', 'perf', 'competitors'], fonts: ['brand', 'devices', 'competitors'], sections: ['brand', 'competitors'],
      forms: ['brand', 'links', 'competitors'], headerfooter: ['brand', 'devices', 'competitors'], responsive: ['devices', 'competitors']
    };
    let slots = fast ? scope.length : config.num('agent_width');
    const waiters = [];
    const acquire = () => new Promise(res => { if (slots > 0) { slots--; res(); } else waiters.push(res); });
    const release = () => { const w = waiters.shift(); if (w) w(); else slots++; };
    let analysing = false;
    const runAgent = async key => {
      await Promise.all((DEPS[key] || ['brand']).map(d => S[d]));
      await brandP;                                   // every agent needs the brand pages
      cancel.throwIfCancelled();
      await acquire();
      try {
        if (!analysing) { analysing = true; audits.set(auditId, { status: 'analysing', phase: 'analysing' }); jobs.setState(auditId, { phase: 'analysing', phaseLabel: 'Analysing as data arrives' }); }
        const agent = byKey(key);
        const model = models.modelFor(key, opt.speed);
        results.upsert(auditId, key, { status: 'running', started_at: new Date().toISOString(), error: '', model });
        jobs.setState(auditId, { agents: { [key]: { status: 'running', model: models.nameOf(model), started: Date.now() } } });
        try {
          const r = await runner.runAgent(site, key, { onLog: L });
          const c = (r.usage && r.usage.cost) || 0; cost += c;
          results.upsert(auditId, key, { status: 'done', score: r.score, model: r.model || '', data: r, cost: c, tokens_in: (r.usage || {}).in || 0, tokens_out: (r.usage || {}).out || 0, finished_at: new Date().toISOString() });
          jobs.setState(auditId, { agents: { [key]: { status: 'done', score: r.score, findings: (r.findings || []).length, cost: c, model: r.modelName || '', ms: r.ms } } });
        } catch (e) {
          if (e.cancelled) { results.upsert(auditId, key, { status: 'error', error: 'Stopped by the user' }); throw e; }
          L(`${agent.name} failed: ${e.message}`, 'error');
          results.upsert(auditId, key, { status: 'error', error: e.message, finished_at: new Date().toISOString() });
          jobs.setState(auditId, { agents: { [key]: { status: 'error', error: e.message } } });
        }
      } finally { release(); }
    };
    const agentRuns = scope.map(k => runAgent(k));
    // Every branch is observed below; these no-op handlers stop a failed brand
    // pass from surfacing as a process-level unhandled rejection meanwhile.
    for (const p of [...Object.values(S), allData, ...agentRuns]) p.catch(() => {});
    // A failed brand pass (no pages at all) is fatal — surface it rather than
    // letting sixteen agents each report the same missing input.
    await brandP;
    const settled = await Promise.allSettled([allData, ...agentRuns]);
    const stop = settled.find(x => x.status === 'rejected' && x.reason && x.reason.cancelled);
    if (stop) throw stop.reason;
    const hard = settled.find(x => x.status === 'rejected');
    if (hard) throw hard.reason;
    T.analysis = ms();

    // ---- 5 scorecard -------------------------------------------------------
    const summary = buildSummary(auditId);
    const total = Math.round((Date.now() - t0) / 1000);
    summary.timing = { ...T, total, speed: fast ? 'fast' : 'thorough' };
    // "done" must mean the analyses exist — not that seventeen of them failed.
    const failed = results.forAudit(auditId).filter(r => r.status === 'error');
    const failNote = failed.length ? `${failed.length} of ${scope.length} analyses failed (${failed[0].error}) — the measurements are saved; press "Re-analyse failed" once the cause is fixed` : '';
    audits.set(auditId, { status: failed.length && failed.length === scope.length ? 'error' : 'done', phase: 'done', error: failNote, summary, cost: Math.round(cost * 10000) / 10000, finished_at: new Date().toISOString() });
    jobs.setState(auditId, { phase: 'done' });
    const at = k => T[k] != null ? dur(T[k]) : '—';
    L(`Done in ${dur(total)} (${fast ? 'fast' : 'thorough'} mode; finished at — brand pages ${at('brand')} · competitors ${at('competitors')} · performance ${at('performance')} · devices ${at('devices')} · site sweep ${at('sweep')} · language ${at('language')} · all data ${at('data')} · last agent ${at('analysis')}) — overall score ${summary.overall ?? 'n/a'}, ${summary.findings.critical} critical and ${summary.findings.high} high findings, model spend $${cost.toFixed(3)}`, 'phase');
  } catch (e) {
    const stopped = e.cancelled || cancel.isCancelled();
    audits.set(auditId, { status: stopped ? 'stopped' : 'error', error: stopped ? 'Stopped by the user' : e.message, finished_at: new Date().toISOString(), summary: buildSummary(auditId), cost });
    for (const r of results.forAudit(auditId)) if (r.status === 'running' || r.status === 'pending') results.upsert(auditId, r.agent, { status: stopped ? 'skipped' : 'error', error: stopped ? 'Stopped by the user' : 'Audit failed before this agent ran' });
    L(stopped ? 'Stopped by the user.' : `Audit failed: ${e.message}`, 'error');
    jobs.setState(auditId, { phase: stopped ? 'stopped' : 'error', error: e.message });
  }
}

function buildSummary(auditId) {
  const rs = results.forAudit(auditId).filter(r => r.status === 'done');
  const scores = rs.map(r => r.score).filter(s => s != null);
  const f = { critical: 0, high: 0, medium: 0, low: 0 };
  rs.forEach(r => ((r.data || {}).findings || []).forEach(x => { f[x.severity] = (f[x.severity] || 0) + 1; }));
  return {
    overall: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    agents: Object.fromEntries(rs.map(r => [r.agent, { score: r.score, headline: (r.data || {}).headline || '', findings: ((r.data || {}).findings || []).length }])),
    findings: f, actions: rs.reduce((a, r) => a + (((r.data || {}).action_items) || []).length, 0)
  };
}

// Re-run one agent's analysis on the stored measurements (no re-crawl).
async function rerunAgent(auditId, key, site = loadSite(auditId)) {
  const L = t => jobs.log(auditId, t);
  const model = models.modelFor(key, (site.options || {}).speed);
  results.upsert(auditId, key, { status: 'running', started_at: new Date().toISOString(), error: '', model });
  jobs.setState(auditId, { phase: 'analysing', agents: { [key]: { status: 'running', model: models.nameOf(model), started: Date.now() } } });
  try {
    const r = await runner.runAgent(site, key, { onLog: L });
    const c = (r.usage && r.usage.cost) || 0;
    results.upsert(auditId, key, { status: 'done', score: r.score, model: r.model || '', data: r, cost: c, tokens_in: (r.usage || {}).in || 0, tokens_out: (r.usage || {}).out || 0, finished_at: new Date().toISOString() });
    const a = audits.get(auditId);
    audits.set(auditId, { summary: { ...buildSummary(auditId), timing: (a.summary || {}).timing }, cost: Math.round(((a.cost || 0) + c) * 10000) / 10000 });
    jobs.setState(auditId, { phase: 'done', agents: { [key]: { status: 'done', score: r.score, findings: (r.findings || []).length, cost: c, model: r.modelName } } });
  } catch (e) {
    results.upsert(auditId, key, { status: 'error', error: e.message });
    jobs.setState(auditId, { phase: 'done', agents: { [key]: { status: 'error', error: e.message } } });
    L(`${key} re-run failed: ${e.message}`);
  }
  settleStatus(auditId);
}

// After any re-analysis: the audit's status and note follow its agents.
function settleStatus(auditId) {
  const a = audits.get(auditId);
  if (!a || !['done', 'error'].includes(a.status)) return;
  const rs = results.forAudit(auditId);
  const failed = rs.filter(r => r.status === 'error');
  if (a.status === 'error' && !rs.length) return;                // failed before any agent ran
  audits.set(auditId, {
    status: failed.length && failed.length === rs.length ? 'error' : 'done',
    error: failed.length ? `${failed.length} of ${rs.length} analyses failed (${failed[0].error}) — the measurements are saved; press "Re-analyse failed" once the cause is fixed` : ''
  });
}

/* Re-analyse an audit on its stored measurements: first repair the data that a
   failed model call left empty (image text read by the vision model, and the
   spelling/grammar check that includes it), then re-run the agents — the failed
   ones, or all of them. Nothing is re-crawled. */
async function reanalyse(auditId, { all = false, onlyAgents = null } = {}) {
  const site = loadSite(auditId);
  const dir = audits.dir(auditId);
  const L = (t, k) => jobs.log(auditId, t, k);
  const fast = (site.options || {}).speed !== 'thorough';
  const ready = await keys.openrouterReady();
  if (!ready.ok) { L(ready.message, 'error'); throw new Error(ready.message); }
  const list = onlyAgents || results.forAudit(auditId).filter(r => all || r.status !== 'done').map(r => r.agent);
  L(`— Re-analysing ${list.length} area${list.length === 1 ? '' : 's'} on the stored measurements (nothing is re-crawled) —`, 'phase');
  if (want(site.scope || [], 'ocr') && ocrBroken(site) && config.get('openrouter_key')) {
    L(`Image text was never read (${site.ocrError || (site.ocr[0] || {}).error}) — reading it now`);
    const c = await readImages(site, dir, fast ? Math.min(site.options.ocr_images || 16, 16) : site.options.ocr_images, L);
    if (want(site.scope, 'language') && !ocrBroken(site)) await checkLanguage(site, fast, L);
    fs.writeFileSync(siteFile(auditId), JSON.stringify(site));
    const a = audits.get(auditId);
    audits.set(auditId, { cost: Math.round(((a.cost || 0) + c) * 10000) / 10000 });
  }
  const width = fast ? list.length : config.num('agent_width');
  await mapLimit(list, Math.max(1, width), key => rerunAgent(auditId, key, site));
  settleStatus(auditId);
  const rs = results.forAudit(auditId);
  L(`Re-analysis finished: ${rs.filter(r => r.status === 'done').length} of ${rs.length} areas analysed${rs.some(r => r.status === 'error') ? `, ${rs.filter(r => r.status === 'error').length} still failing` : ''}`, 'phase');
}

module.exports = { run, rerunAgent, reanalyse, loadSite, buildSummary, NEEDS };
