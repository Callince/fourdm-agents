// One Aesthetic+ run, end to end.
//
//   1 read        the brand's own site measured in Chrome (Selenium), its
//                 competitors measured lightly, and the uploaded brand
//                 guideline parsed for its mandates
//   2 reference   the 50-60 site corpus assembled for the category (Scrapy +
//                 Selenium), then the best of it opened and measured too
//   3 brief       the Brand & Guideline Study and the Reference Corpus
//                 Assessment — the two briefs the six specialists design against
//   4 design      the six aspect agents, several at a time, each on its own
//                 model, each producing five or six specified options
//   5 lock        the Art Direction Lock combines them into whole directions;
//                 the Design Critic attacks everything
//
// The deep dive — one option taken all the way to shippable code — is not part
// of a run: it is requested per option, afterwards, because the user chooses
// what to build.
'use strict';
const fs = require('fs');
const path = require('path');
const { runs, results, brands, options: optionsDb, picks: picksDb, builds: buildsDb, deepdives, refs: refsDb } = require('../db');
const config = require('./config');
const jobs = require('./jobs');
const probe = require('./probe');
const runner = require('./runner');
const models = require('./models');
const catalogue = require('./catalogue');
const llm = require('./llm');
const keys = require('./keys');
const online = require('./online');
const cancel = require('./cancel');
const { mapLimit } = require('./pool');
const { AGENTS, ASPECT_KEYS, byKey, IMPLEMENTER } = require('./agents');
const { spawn } = require('child_process');

const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const siteFile = id => path.join(runs.dir(id), 'site.json');
const loadSite = id => JSON.parse(fs.readFileSync(siteFile(id), 'utf8'));
const catKey = c => String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || 'general';

/* Reference corpora are cached BY CATEGORY, not by brand: two furniture brands
   audited a week apart should not each pay seven minutes to rediscover the same
   award winners. A corpus older than this is rebuilt, because what is winning
   changes. */
const CORPUS_TTL_DAYS = 21;

function saveSite(id, site) {
  const tmp = siteFile(id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(site));
  fs.renameSync(tmp, siteFile(id));
  // These measurements are current as of now, so any "restarted" marker is
  // spent: a later Resume is resuming against THIS generation.
  try { fs.unlinkSync(path.join(runs.dir(id), 'restarted-at')); } catch { /* none */ }
}

// ------------------------------------------------------ guideline reading --
function readGuideline(file, dir) {
  return new Promise(resolve => {
    const out = path.join(dir, 'guideline.json');
    // A previous reading must not be returned as this one's.
    try { fs.unlinkSync(out); } catch { /* none */ }
    const child = spawn(probe.python(), [path.join(__dirname, '..', 'probe', 'readdoc.py'), '--in', file, '--out', out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '', settled = false;
    const kill = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
    // Bounded, and stoppable: a malformed document must not hang the study,
    // and Stop must stop this too.
    const timer = setTimeout(() => { err = err || 'timed out after 3 minutes'; kill(); }, 180000);
    const signal = cancel.signal();
    const onAbort = () => kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const finish = v => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(v);
    };
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => finish({ error: `could not read the guideline document: ${e.message}` }));
    child.on('close', () => {
      try { finish(JSON.parse(fs.readFileSync(out, 'utf8'))); }
      catch { finish({ error: `could not read the guideline document${err ? ': ' + err.slice(0, 200) : ''}` }); }
    });
  });
}

/* A guideline that is a deck of images has no text layer. Rather than ignore
   the one document that states the brand's hard constraints, it is read by a
   vision model, page by page. */
async function readGuidelineByVision(file, dir, L) {
  const key = models.modelFor('screens');
  if (!catalogue.byId(key) || !(catalogue.byId(key) || {}).vision) return null;
  try {
    const b = fs.readFileSync(file);
    if (b.length > 4.5e6) return { error: 'the guideline file is too large to read as an image (over 4.5 MB)' };
    const mime = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg';
    const r = await llm.chat({
      model: key,
      system: 'You read brand guideline documents and report exactly what they mandate. You never invent a rule that is not shown.',
      user: 'This is a page from a brand guideline document. Transcribe every design mandate it states: typefaces and their permitted weights and uses, colour values (hex/RGB/CMYK/Pantone), logo rules, spacing rules, imagery direction and tone of voice. Quote the document\'s own words where you can. Reply as JSON: {"text":"full transcription","fonts":[{"name":"","use":""}],"colours":[{"hex":"","name":""}],"rules":[""]}',
      images: [`data:${mime};base64,${b.toString('base64')}`],
      maxTokens: 6000, temperature: 0.1
    });
    const j = llm.parseJSON(r.text) || {};
    L(`Brand guideline read by the vision model: ${(j.fonts || []).length} typefaces, ${(j.colours || []).length} colours, ${(j.rules || []).length} rules`);
    return { ...j, readBy: 'vision model', cost: (r.usage || {}).cost || 0 };
  } catch (e) { return { error: `vision read failed: ${e.message}` }; }
}

// ------------------------------------------------------------ the corpus ---
async function buildCorpus(site, dir, opt, L, setPhase) {
  const cat = catKey(site.client.category);
  const target = opt.ref_target || config.num('ref_target');
  const cached = refsDb.forCategory(cat, 400);
  const fresh = cached.filter(r => r.created_at && (Date.now() - Date.parse(r.created_at + 'Z')) < CORPUS_TTL_DAYS * 86400e3);
  let discovery = null;

  if (fresh.length >= Math.min(target, 25) && !opt.refresh_corpus) {
    L(`Reference corpus for "${site.client.category}": ${fresh.length} sites already catalogued (cached, under ${CORPUS_TTL_DAYS} days old) — reusing`);
    discovery = { chosen: fresh.length, found: fresh.length, raw: fresh.length, cached: true, slug: '',
      byClass: fresh.reduce((m, r) => ({ ...m, [r.class]: (m[r.class] || 0) + 1 }), {}), stats: {} };
    // The best `target` of them, as a fresh discovery would keep — not every
    // row the category has ever accumulated.
    site.refs = { corpus: fresh.slice(0, Math.max(target, 25)).map(r => ({ id: r.id, url: r.url, host: r.host, title: r.title, class: r.class, award: r.award, region: r.region, why: r.why, score: r.score })), measured: [], discovery };
  } else {
    await setPhase('referencing', 'Assembling the reference corpus');
    const out = path.join(dir, 'refs.json');
    L(`Assembling the reference corpus for "${site.client.category}" — market leaders, global leaders, award winners, the design galleries, European brands and the developer sources. Target ${target} sites.`);
    discovery = await probe.discover({
      category: site.client.category || 'business', brand: site.client.brand, out, target,
      deadline: opt.ref_deadline || 540, competitors: (site.client.competitors || []).map(hostOf),
      galleryPages: config.num('gallery_pages')
    }, ev => {
      if (ev.type === 'phase') L(`  corpus: ${ev.phase} phase`);
      if (ev.type === 'source') L(`  ${ev.source}: ${ev.found} found`);
      if (ev.type === 'progress') L(`  ${ev.found} candidates so far (${ev.phase})`);
      if (ev.type === 'warn') L(`  ${ev.text}`, 'warn');
    });
    const st = discovery.stats || {};
    L(`Corpus: ${discovery.raw} candidates → ${discovery.found} unique sites → ${discovery.chosen} kept. ${Object.entries(discovery.byClass || {}).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}.${st.blockedByRobots ? ` ${st.blockedByRobots} requests were refused by robots.txt and not retried.` : ''}`);
    for (const r of discovery.refs || []) refsDb.upsert({ ...r, category: cat });
    site.refs = { corpus: discovery.refs || [], measured: [], discovery };
  }

  // Measure the best of the corpus in a real browser. The rest stay as
  // catalogued provenance — an Awwwards win is evidence even unmeasured.
  const want = Math.min(opt.ref_measure || config.num('ref_measure'), site.refs.corpus.length);
  // A measurement is reused for as long as the corpus itself is trusted;
  // after that the site is opened again, because sites get redesigned.
  const measuredFresh = r => r.measured_at && (Date.now() - Date.parse(r.measured_at.replace(' ', 'T') + 'Z')) < CORPUS_TTL_DAYS * 86400e3;
  const already = new Map(refsDb.measured(cat).filter(measuredFresh).map(r => [r.host, r]));
  /* WHICH references get opened matters as much as how many.
     Taking the top `want` by score measures nothing but award winners — they
     score highest by construction — so the corpus ends up with no measured
     market leader and no measured European brand, and the agents can only say
     what award sites do. The measurement set is therefore round-robined across
     the classes, best-first within each, which is what the Reference Corpus
     Assessment asked for the first time it ran. */
  const queue = (() => {
    const byClass = new Map();
    for (const r of site.refs.corpus) {
      if (!byClass.has(r.class)) byClass.set(r.class, []);
      byClass.get(r.class).push(r);
    }
    for (const list of byClass.values()) list.sort((a, b) => (b.score || 0) - (a.score || 0));
    // Award and creative work carries the most design lesson, so those two
    // classes go round twice for every one turn the others take.
    const wheel = ['award', 'creative', 'leader', 'global', 'european', 'award', 'creative', 'dev', 'awardlist', 'search', 'other'];
    const out = [], seen = new Set();
    for (let pass = 0; pass < 12 && out.length < want * 2; pass++) {
      for (const klass of wheel) {
        const list = byClass.get(klass);
        if (!list || !list.length) continue;
        const next = list.shift();
        if (next && !seen.has(next.host)) { seen.add(next.host); out.push(next); }
      }
    }
    for (const r of site.refs.corpus) if (!seen.has(r.host) && out.length < want * 2) { seen.add(r.host); out.push(r); }
    return out;
  })();
  const toMeasure = [], reused = [];
  for (const r of queue) {
    if (toMeasure.length + reused.length >= want) break;
    const hit = already.get(r.host);
    if (hit && hit.measured && hit.measured.pages) reused.push({ ...r, probe: hit.measured });
    else toMeasure.push(r);
  }
  if (reused.length) L(`${reused.length} reference sites were measured in an earlier run and are reused`);
  site.refs.measured = [...reused];

  if (toMeasure.length) {
    await setPhase('referencing', `Measuring ${toMeasure.length} reference sites`);
    L(`Opening ${toMeasure.length} reference sites in Chrome and measuring their design (light mode: home page, desktop + phone)`);
    let done = 0;
    const width = Math.max(1, Math.min(config.num('harness_workers'), 3));
    const measured = await mapLimit(toMeasure, width, async r => {
      cancel.throwIfCancelled('the reference measurement');
      const label = 'ref-' + r.host.replace(/[^a-z0-9]+/gi, '-').slice(0, 30);
      try {
        const p = await probe.measure({
          url: r.url, label, dir, out: path.join(dir, `${label}.json`), mode: 'light',
          pages: config.num('ref_pages'), mobilePages: 1, scrollSteps: 5, sectionShots: 0, deadline: 150
        });
        done++;
        if (done % 4 === 0) L(`  measured ${done}/${toMeasure.length} reference sites`);
        const id = refsDb.upsert({ ...r, category: cat });
        if (id) refsDb.setMeasured(id, p);
        return { ...r, probe: p };
      } catch (e) {
        if (e.cancelled) throw e;
        L(`  ${r.host}: could not be measured (${e.message.slice(0, 90)}) — kept as a catalogued reference`, 'warn');
        return null;
      }
    });
    site.refs.measured.push(...measured.filter(Boolean));
  }
  const spread = site.refs.measured.reduce((m, r) => ({ ...m, [r.class]: (m[r.class] || 0) + 1 }), {});
  L(`Reference corpus ready: ${site.refs.corpus.length} sites catalogued, ${site.refs.measured.length} measured in full (${Object.entries(spread).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'})`);
  return site;
}

// ------------------------------------------------------------------- run ---
async function run(runId) {
  const a = runs.get(runId);
  const client = brands.get(a.brand_id);
  const dir = runs.dir(runId);
  const scope = a.scope, opt = a.options;
  const L = (t, k) => jobs.log(runId, t, k);
  const setPhase = async (p, label) => {
    const waited = await online.waitForNetwork({ onLog: L, where: `the start of "${label}"` });
    runs.set(runId, { phase: label, status: p });
    jobs.setState(runId, { phase: p, phaseLabel: label, offlineMs: waited || undefined });
    L(`— ${label} —${waited ? ` (resumed after ${online.fmt(waited)} offline)` : ''}`, 'phase');
  };
  const site = { client, options: opt, scope, runId, competitors: [], guideline: {}, refs: { corpus: [], measured: [] } };
  const t0 = Date.now();
  let cost = 0;

  try {
    // If the machine is offline when the study is started, wait rather than
    // failing at the first call. Everything below this line also waits on its
    // own, so an outage at any later point is a pause, not an error.
    const waited0 = await online.waitForNetwork({ onLog: L, where: 'the start of the study' });
    if (waited0) L(`Started after waiting ${online.fmt(waited0)} for the network.`);
    const ready = await keys.providerReady(models.providerFor(scope[0] || 'type'));
    if (!ready.ok) throw new Error(ready.message);
    if (ready.warning) L(ready.warning, 'warn');
    await catalogue.refresh();
    if (models.panel().some(p => p.provider === 'anthropic')) await catalogue.refreshAnthropic();

    // ---- 1 read -----------------------------------------------------------
    /* A brand with no website yet has nothing to measure or crawl. The study
       then stands on what the brand supplied — Form 1, the guideline, the
       research, its competitors — and on the corpus, and the evidence builders
       and the Site Architect are told so. */
    let ok = 0;
    if (!client.url) {
      await setPhase('reading', `Reading ${client.brand}'s brief`);
      site.brand = { pages: [], mobile: [], noSite: true };
      L(`${client.brand} has no website to measure — this study designs from Form 1, the guideline document, the brand research, the competitors and the reference corpus.`, 'warn');
    } else {
    await setPhase('reading', `Measuring ${client.brand}'s site`);
    const pages = Math.max(1, Number(opt.brand_pages) || config.num('brand_pages'));
    L(`Opening ${client.url} in Chrome: up to ${pages} pages at 1440x900, the top ${opt.mobile_pages ?? 2} again on a 390px phone. Measuring typography, rhythm, every control and its real hover and focus states, the scroll timeline of every section, and the whole aesthetic layer.`);
    site.brand = await probe.measure({
      url: client.url, label: 'brand', dir, out: path.join(dir, 'brand.json'),
      pages, mobilePages: opt.mobile_pages ?? 2, mode: 'full',
      scrollSteps: config.num('scroll_steps'), stateLimit: 16, sectionShots: 6, deadline: opt.brand_deadline || 900
    }, ev => {
      if (ev.type === 'page') L(`  ${ev.viewport === 'mobile' ? 'phone' : 'desktop'} ${ev.url}${ev.error ? ` — ${ev.error}` : ` (${Math.round((ev.ms || 0) / 1000)}s)`}`, ev.error ? 'warn' : undefined);
      if (ev.type === 'phase') L(`  ${ev.phase} pass`);
    });
    ok = (site.brand.pages || []).filter(p => !p.error).length;
    if (!ok) throw new Error(`Not one page of ${client.url} could be measured — check the URL is reachable, or leave it blank to study the brand without a website.`);
    L(`Measured ${ok} pages (${(site.brand.mobile || []).length} on the phone) in ${Math.round((site.brand.ms || 0) / 1000)}s`);
    }
    saveSite(runId, site);

    if (opt.guideline_file && fs.existsSync(opt.guideline_file)) {
      L('Reading the uploaded brand guideline document');
      site.guideline = await readGuideline(opt.guideline_file, dir);
      if (site.guideline.needsVision) {
        L('The guideline has no text layer (it is a design document made of images) — reading it with the vision model instead');
        const v = await readGuidelineByVision(opt.guideline_file, dir, L);
        if (v && !v.error) { site.guideline = { ...site.guideline, ...v }; cost += v.cost || 0; }
        else if (v) L(`  ${v.error}`, 'warn');
      }
      L(`Guideline: ${(site.guideline.fonts || []).length} typefaces, ${(site.guideline.colours || []).length} colours, ${(site.guideline.rules || []).length} stated rules${site.guideline.error ? ` (${site.guideline.error})` : ''}`);
    }

    /* Scrapy walks the whole site while Chrome is busy elsewhere: 300 pages of
       content shape costs seconds and tells the rhythm agent what it is really
       designing for. A failure here is a missing input, never a failed run. */
    if (client.url) try {
      L('Crawling the whole site with Scrapy for its content inventory (what content the design has to carry)');
      site.inventory = await probe.inventory({ url: client.url, out: path.join(dir, 'inventory.json'),
        limit: opt.inventory_pages || 300, deadline: opt.inventory_deadline || 180 },
        ev => { if (ev.type === 'progress') L(`  inventory: ${ev.pages} pages`); });
      const t = site.inventory.totals || {};
      L(`Content inventory: ${site.inventory.pages} pages in ${(site.inventory.templates || []).length} templates — ${t.words} words, median ${t.medianWords} per page, ${t.longformPages} long-form, ${t.pagesWithForms} with forms, ${t.pagesWithTables} with tables, ${t.imageHeavy} image-heavy`);
    } catch (e) {
      if (e.cancelled) throw e;
      site.inventoryError = e.message;
      L(`Content inventory unavailable: ${e.message.slice(0, 140)} — the agents will see only the pages the browser measured`, 'warn');
    }

    if (opt.brand_research !== false) {
      try {
        L(`Researching what the web says about ${client.brand} — positioning, reputation, press, and what the category expects`);
        site.research = await probe.research({ brand: client.brand, category: client.category, url: client.url,
          out: path.join(dir, 'research.json'), deadline: opt.research_deadline || 180 },
          ev => { if (ev.type === 'query') L(`  ${ev.kind}: ${ev.found} results`); });
        cost += site.research.cost || 0;
        L(`Brand research: ${site.research.found} results across ${(site.research.queries || []).length} searches${site.research.error ? ` — ${site.research.error.slice(0, 160)}` : ''}`, site.research.found ? undefined : 'warn');
      } catch (e) {
        if (e.cancelled) throw e;
        site.researchError = e.message;
        L(`Brand research unavailable: ${e.message.slice(0, 140)} — the Brand Study will work from the site and the guideline alone`, 'warn');
      }
    }

    const comps = (client.competitors || []).slice(0, 6);
    if (comps.length) {
      L(`Measuring ${comps.length} competitor site${comps.length === 1 ? '' : 's'} (light: home page, desktop + phone)`);
      const out = await mapLimit(comps, 2, async u => {
        try {
          const label = 'comp-' + hostOf(u).replace(/[^a-z0-9]+/gi, '-').slice(0, 24);
          const p = await probe.measure({ url: u, label, dir, out: path.join(dir, `${label}.json`), mode: 'light',
            pages: config.num('competitor_pages'), mobilePages: 1, scrollSteps: 6, sectionShots: 0, deadline: 240 });
          return { url: u, host: hostOf(u), probe: p };
        } catch (e) {
          if (e.cancelled) throw e;
          L(`  ${hostOf(u)}: ${e.message.slice(0, 110)}`, 'warn');
          return null;
        }
      });
      site.competitors = out.filter(Boolean);
      L(`Competitors measured: ${site.competitors.map(c => c.host).join(', ') || 'none'}`);
    }
    saveSite(runId, site);

    // ---- 2 reference ------------------------------------------------------
    await buildCorpus(site, dir, opt, L, setPhase);
    cost += (((site.refs || {}).discovery || {}).stats || {}).searchCost || 0;
    saveSite(runId, site);

    // ---- 3 brief ----------------------------------------------------------
    await setPhase('designing', 'Reading the brand and the corpus');
    for (const key of ['brand', 'reference']) {
      const r = await runOne(runId, key, site, dir, L);
      cost += r.cost;
      runs.set(runId, { cost });
      if (key === 'brand') site.brandResult = r.out;
      else site.referenceResult = r.out;
      saveSite(runId, site);
    }

    // ---- 4 design ---------------------------------------------------------
    const aspects = scope.filter(k => ASPECT_KEYS.includes(k));
    await setPhase('designing', `Designing ${aspects.length} aspect${aspects.length === 1 ? '' : 's'}`);
    L(`The six specialists now design against the brand brief and the corpus. Each must produce ${opt.options_per_aspect || config.num('options_per_aspect')} distinct, fully specified options, every one cited to a measurement of this site AND to a reference.`);
    const width = Math.max(1, Math.min(config.num('agent_width'), aspects.length));
    const done = await mapLimit(aspects, width, async key => {
      try { return await runOne(runId, key, site, dir, L, { optionCount: opt.options_per_aspect || config.num('options_per_aspect') }); }
      catch (e) { if (e.cancelled) throw e; return { cost: 0 }; }
    });
    cost += done.reduce((s, r) => s + ((r || {}).cost || 0), 0);
    runs.set(runId, { cost });

    // ---- 5 lock -----------------------------------------------------------
    const produced = results.forRun(runId).filter(r => r.status === 'done' && ASPECT_KEYS.includes(r.agent));
    if (produced.length >= 2 && scope.includes('artdirection')) {
      await setPhase('designing', 'Locking the art direction');
      site.aspectResults = Object.fromEntries(produced.map(r => [r.agent, {
        headline: r.data.headline, recommendation: r.data.recommendation,
        options: (r.data.options || []).map(o => ({ ref: o.ref, name: o.name, one_liner: o.one_liner, mood: o.mood,
          suits: o.suits, why_it_fits_brand: o.why_it_fits_brand, effort: o.effort, spec: o.spec,
          accessibility: o.accessibility, performance_cost: o.performance_cost }))
      }]));
      saveSite(runId, site);
      for (const key of ['artdirection', 'critic']) {
        try { const r = await runOne(runId, key, site, dir, L); cost += r.cost; runs.set(runId, { cost }); if (key === 'artdirection') site.directionResult = r.out; }
        catch (e) { if (e.cancelled) throw e; }
      }
      saveSite(runId, site);
    }

    const rows = results.forRun(runId);
    const summary = {
      scores: Object.fromEntries(rows.filter(r => r.score != null).map(r => [r.agent, r.score])),
      options: optionsDb.forRun(runId).length,
      agents: { done: rows.filter(r => r.status === 'done').length, failed: rows.filter(r => r.status === 'error').length },
      refs: { catalogued: site.refs.corpus.length, measured: site.refs.measured.length },
      pages: ok, seconds: Math.round((Date.now() - t0) / 1000)
    };
    const failed = rows.filter(r => r.status === 'error');
    runs.set(runId, { status: failed.length === rows.length && rows.length ? 'error' : 'done', phase: 'finished',
      summary, cost, finished_at: new Date().toISOString(),
      error: failed.length === rows.length && rows.length ? 'Every agent failed — see the log' : '' });
    L(`Run finished in ${Math.floor(summary.seconds / 60)}m ${summary.seconds % 60}s: ${summary.options} design options across ${summary.agents.done} agents, $${cost.toFixed(3)}`, 'phase');
  } catch (e) {
    const cancelled = e && e.cancelled;
    // A study must never end as "failed" because of the network. If we get
    // here with the connection gone, it is recorded as interrupted and can be
    // resumed — the measurements taken so far are on disk either way.
    if (!cancelled && online.looksLikeNetwork(e) && !(await online.check({ force: true }))) {
      L(`The network went away and did not come back before this step could finish (${e.message.slice(0, 120)}). Everything measured so far is saved — re-run the agents that did not finish once you are back online.`, 'warn');
      runs.set(runId, { status: 'error', error: `Interrupted by a network outage: ${e.message}`.slice(0, 300),
        cost, finished_at: new Date().toISOString(), phase: 'interrupted by the network' });
      return;
    }
    runs.set(runId, { status: cancelled ? 'stopped' : 'error', error: e.message, cost,
      finished_at: new Date().toISOString(), phase: cancelled ? 'stopped' : 'failed' });
    L(cancelled ? 'Stopped by the user' : `Run failed: ${e.message}`, cancelled ? 'warn' : 'error');
    if (!cancelled) throw e;
  }
}

async function runOne(runId, key, site, dir, L, opts = {}) {
  const agent = byKey(key);
  results.upsert(runId, key, { status: 'running', started_at: new Date().toISOString(), error: '' });
  jobs.setState(runId, { agents: { [key]: { status: 'running' } } });
  try {
    const r = await runner.runAgent(key, site, dir, {
      onLog: L,
      onStream: n => jobs.setState(runId, { agents: { [key]: { status: 'running', chars: n } } }),
      optionCount: opts.optionCount || 6
    });
    results.upsert(runId, key, { status: 'done', model: r.model, provider: r.provider, score: r.score,
      data: r.out, cost: r.cost, tokens_in: (r.usage || {}).in || 0, tokens_out: (r.usage || {}).out || 0,
      finished_at: new Date().toISOString() });
    if (ASPECT_KEYS.includes(key)) optionsDb.replace(runId, key, r.out.options || []);
    jobs.setState(runId, { agents: { [key]: { status: 'done', score: r.score, options: (r.out.options || []).length } } });
    return r;
  } catch (e) {
    const cancelled = e && e.cancelled;
    results.upsert(runId, key, { status: cancelled ? 'skipped' : 'error', error: e.message, finished_at: new Date().toISOString() });
    jobs.setState(runId, { agents: { [key]: { status: cancelled ? 'skipped' : 'error', error: e.message } } });
    if (!cancelled) L(`${agent.name} failed: ${e.message}`, 'error');
    throw e;
  }
}

/* Re-run one agent from the STORED measurements — no site is re-crawled, no
   reference re-measured. This is how a user tries a different model on the same
   evidence, which is most of what a design tool is used for. */
async function rerunAgent(runId, key) {
  const site = loadSite(runId);
  const dir = runs.dir(runId);
  const L = (t, k) => jobs.log(runId, t, k);
  const prior = results.forRun(runId);
  const brandRow = prior.find(r => r.agent === 'brand' && r.status === 'done');
  const refRow = prior.find(r => r.agent === 'reference' && r.status === 'done');
  if (brandRow) site.brandResult = brandRow.data;
  if (refRow) site.referenceResult = refRow.data;
  if (key === 'artdirection' || key === 'critic') {
    const produced = prior.filter(r => r.status === 'done' && ASPECT_KEYS.includes(r.agent));
    site.aspectResults = Object.fromEntries(produced.map(r => [r.agent, { headline: r.data.headline, recommendation: r.data.recommendation, options: (r.data.options || []).map(o => ({ ref: o.ref, name: o.name, one_liner: o.one_liner, mood: o.mood, spec: o.spec, effort: o.effort })) }]));
  }
  L(`Re-running ${byKey(key).name} on the stored measurements with ${models.nameOf(models.modelFor(key))}`, 'phase');
  const r = await runOne(runId, key, site, dir, L, { optionCount: (runs.get(runId).options || {}).options_per_aspect || config.num('options_per_aspect') });
  const row = runs.get(runId);
  // The summary is what the report's header quotes. Re-running an agent that
  // had failed adds five options; leaving the old figure there makes the
  // deliverable state a count that contradicts its own contents.
  const rows = results.forRun(runId);
  runs.set(runId, {
    cost: (row.cost || 0) + r.cost,
    summary: {
      ...(row.summary || {}),
      scores: Object.fromEntries(rows.filter(x => x.score != null).map(x => [x.agent, x.score])),
      options: optionsDb.forRun(runId).length,
      agents: { done: rows.filter(x => x.status === 'done').length, failed: rows.filter(x => x.status === 'error').length }
    }
  });
  return r;
}

/* The deep dive: ONE option, taken all the way to shippable code.
   This is step 6 of the brief — "go detailed on each aspect, deep dive into the
   minute aspects of every option, and build an implementation document with the
   code-level detail required". */
async function deepDive(runId, optionId, { request = '' } = {}) {
  const opt = optionsDb.get(optionId);
  if (!opt) throw new Error('No such option');
  const site = loadSite(runId);
  const dir = runs.dir(runId);
  const aspect = byKey(opt.agent);
  const jobKey = `dive-${optionId}`;
  const L = (t, k) => jobs.log(jobKey, t, k);
  const id = deepdives.create({ run_id: runId, option_id: optionId, agent: IMPLEMENTER.key,
    model: models.modelFor(IMPLEMENTER.key), provider: models.providerFor(IMPLEMENTER.key) });
  try {
    const brandRow = results.get(runId, 'brand');
    const aspectRow = results.get(runId, opt.agent);
    const ev = runner.BUILDERS[opt.agent](site, dir);
    const stack = ((ev.tables || {}).stack) || (((site.brand.pages || [])[0] || {}).collect || {}).stack || {};
    const model = models.modelFor(IMPLEMENTER.key);
    L(`Implementation deep dive on ${opt.agent} option ${opt.ref} "${opt.name}" with ${models.nameOf(model)}`, 'phase');

    const system = [
      IMPLEMENTER.role, '', `OBJECTIVE: ${IMPLEMENTER.objective}`, '',
      'WORKFLOW:', ...IMPLEMENTER.workflow.map((s, i) => `${i + 1}. ${s}`), '',
      `OUTPUT — ONE JSON object, nothing else:
{
  "summary": "what this implements and what changes for a visitor",
  "stack_notes": "what the site is actually built with and what that means for how this is delivered",
  "tokens": { "css": ":root { --x: y; }  — the full custom-property block", "dtcg": { "note": "W3C design-token JSON, importable into Figma and Style Dictionary" } },
  "files": [ { "path": "assets/css/type.css", "purpose": "", "language": "css|html|js|json", "content": "the COMPLETE file — no placeholders, no ellipses", "replaces": "what existing file or block this supersedes" } ],
  "components": [ { "name": "", "markup": "", "usage": "", "props": [ { "name": "--btn-bg", "does": "" } ] } ],
  "responsive": [ { "breakpoint": "320|768|1024|1440", "behaviour": "" } ],
  "accessibility": { "contrast": "measured figures", "targets": "", "focus": "", "reduced_motion": "", "screen_reader": "" },
  "migration": { "order": ["step 1"], "existing_selectors_replaced": [""], "rollout": "how to ship without a visual regression on every page at once", "rollback": "" },
  "qa_checklist": [ { "check": "", "how": "", "pass_when": "" } ],
  "performance_budget": { "added_kb": 0, "added_main_thread_ms": 0, "lcp": "", "inp": "", "cls": "", "notes": "" },
  "alternatives": [ { "instead_of": "", "use": "", "when": "" } ],
  "open_questions": [""]
}`
    ].join('\n');

    const user = [
      'CLIENT BRIEF', runner.brief(site), '',
      runner.brandContext({ ...site, brandResult: brandRow && brandRow.data }), '',
      `THE OPTION TO IMPLEMENT — ${aspect.name} option ${opt.ref}: "${opt.name}"`,
      JSON.stringify(opt.data, null, 1).slice(0, 26000), '',
      `THE ASPECT'S OWN FINDINGS: ${aspectRow ? JSON.stringify({ headline: aspectRow.data.headline, current_state: aspectRow.data.current_state, gap: aspectRow.data.gap }).slice(0, 3000) : '(not available)'}`, '',
      `THE SITE'S STACK: ${JSON.stringify(stack).slice(0, 1200)}`, '',
      `MEASUREMENTS OF THE SITE AS IT IS (write the migration against these):`,
      ev.facts.render(22000), '',
      request ? `THE USER ALSO ASKS: ${request}` : '',
      'Now produce the JSON object. Every file must be complete and pasteable.'
    ].join('\n');

    const r = await llm.chat({ model, system, user, maxTokens: 30000, effort: 'high', temperature: 0.25,
      budgetMs: config.num('agent_budget_minutes') * 60000,
      onStream: n => jobs.setState(jobKey, { chars: n }),
      onRetry: (n, why) => L(`retry ${n} — ${why}`, 'warn') });
    const out = llm.parseJSON(r.text);
    if (!out) throw new Error('the model did not return usable JSON');
    out.meta = { model, provider: models.providerFor(IMPLEMENTER.key), modelName: models.nameOf(model),
      tokens: r.usage, truncated: !!r.truncated, repaired: !!out.__repaired };
    deepdives.set(id, { status: 'done', data: out, cost: (r.usage || {}).cost || 0 });
    L(`Implementation document ready: ${(out.files || []).length} files, ${(out.components || []).length} components, ${(out.qa_checklist || []).length} QA checks — $${((r.usage || {}).cost || 0).toFixed(4)}`);
    return { id, out };
  } catch (e) {
    deepdives.set(id, { status: e.cancelled ? 'stopped' : 'error', error: e.message });
    L(`Deep dive failed: ${e.message}`, 'error');
    throw e;
  }
}

/* Finish a study that did not finish.
   Every agent that is not `done` is run again against the measurements already
   on disk — no site is re-crawled, no reference re-measured, nothing is paid
   for twice. This is the answer to "the network went away in the middle": the
   study is not lost, it is unfinished, and unfinished is fixable. */
async function resume(runId) {
  const a = runs.get(runId);
  if (!a) throw new Error('No such study');
  if (!fs.existsSync(siteFile(runId))) throw Object.assign(new Error('This study has no stored measurements to resume from — start a new one.'), { status: 409 });
  const L = (t, k) => jobs.log(runId, t, k);
  const done = new Set(results.forRun(runId).filter(r => r.status === 'done').map(r => r.agent));
  const order = ['brand', 'reference', ...ASPECT_KEYS, 'artdirection', 'critic'];
  const todo = order.filter(k => (a.scope || []).includes(k) && !done.has(k));
  if (!todo.length) { L('Nothing to resume — every agent in this study has finished.', 'phase'); return { resumed: [] }; }

  /* Say plainly whose measurements these are. A restart that was stopped before
     it finished measuring leaves the previous run's site.json in place, and
     resuming against it is reasonable — but only if the person knows. */
  let stale = false;
  try {
    const marked = Number(fs.readFileSync(path.join(runs.dir(runId), 'restarted-at'), 'utf8'));
    stale = marked > 0 && fs.statSync(siteFile(runId)).mtimeMs < marked;
  } catch { /* never restarted, or no marker */ }

  L(`Resuming study #${runId}: ${todo.length} agent${todo.length === 1 ? '' : 's'} did not finish (${todo.join(', ')}). The measurements are already on disk, so nothing is re-crawled.`, 'phase');
  if (stale) L('Note: this study was restarted and stopped before it finished measuring, so these are the measurements from BEFORE the restart. They are complete and of the same site — but if you restarted to pick up changes you have since made, press Restart again and let it finish.', 'warn');
  await online.waitForNetwork({ onLog: L, where: 'resuming the study' });
  runs.set(runId, { status: 'designing', phase: 'resuming', error: '' });

  const resumed = [], failed = [];
  try {
    for (const key of todo) {
      try { await rerunAgent(runId, key); resumed.push(key); }
      catch (e) {
        if (e && e.cancelled) throw e;
        failed.push(key);
        L(`${key} could not be resumed: ${e.message}`, 'error');
      }
    }
  } catch (e) {
    // Stop during a resume must leave the study in a state it can be resumed
    // FROM again, not stuck reading "designing" for ever.
    if (e && e.cancelled) {
      runs.set(runId, { status: 'stopped', phase: 'stopped during resume', finished_at: new Date().toISOString(),
        error: `Stopped during resume — ${resumed.length} agent(s) finished. Press Resume again to carry on.` });
      L(`Stopped during resume. ${resumed.length} agent(s) finished and are saved; Resume picks up from there.`, 'warn');
      return { resumed, failed, stopped: true };
    }
    throw e;
  }
  const rows = results.forRun(runId);
  runs.set(runId, {
    status: rows.every(r => r.status !== 'done') ? 'error' : 'done',
    phase: 'finished', finished_at: new Date().toISOString(),
    error: failed.length ? `Resumed, but ${failed.join(', ')} still did not finish` : ''
  });
  L(`Resume finished: ${resumed.length} agent(s) completed${failed.length ? `, ${failed.length} still failing` : ''}.`, 'phase');
  return { resumed, failed };
}

/* Start the whole study again, from the beginning.
   Distinct from Resume: this re-measures the site, re-reads the guideline and
   re-runs every agent. Everything the previous attempt produced is cleared
   first, so a restarted study is not a study with two generations of options
   in it. The brand, the scope and the settings are kept — that is what makes
   it a restart of THIS study rather than a new one. */
async function restart(runId) {
  const a = runs.get(runId);
  if (!a) throw Object.assign(new Error('No such study'), { status: 404 });
  const L = (t, k) => jobs.log(runId, t, k);
  const had = results.forRun(runId).length;

  for (const r of results.forRun(runId)) {
    results.upsert(runId, r.agent, { status: 'pending', score: null, data: {}, cost: 0,
      tokens_in: 0, tokens_out: 0, error: '', started_at: null, finished_at: null });
  }
  for (const key of ASPECT_KEYS) optionsDb.replace(runId, key, []);
  runs.set(runId, { status: 'queued', phase: 'restarting', error: '', cost: 0, summary: {}, finished_at: null,
    started_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });

  // Mark the moment. If this restart is stopped before it finishes measuring,
  // the PREVIOUS run's site.json is still on disk and Resume would quietly use
  // it — fresh agents over stale measurements, with nothing saying so.
  runs.set(runId, { phase: 'restarting' });
  try { fs.writeFileSync(path.join(runs.dir(runId), 'restarted-at'), String(Date.now())); } catch { /* disk */ }

  L(`Restarting study #${runId} from the beginning: the site is measured again, the guideline re-read and all ${had} agent${had === 1 ? '' : 's'} run afresh. Everything the previous attempt produced has been cleared.`, 'phase');
  L('If you only wanted to finish what did not complete, Stop this and use Resume instead — that keeps the measurements and costs a fraction as much.', 'warn');
  return run(runId);
}

/* ===========================================================================
   The Site Architect — step 3 of the second brief.

   The six aspect agents answer "how should this site look". This one answers
   "what should be ON it": every page the crawl found, what each page is for,
   and the sections each page should carry to be comprehensive — plus the pages
   the site is missing, the navigation, and the journeys through it.

   It runs on DeepSeek through OpenRouter (models.js pins the family; the user
   can still switch it on the Models panel), it reads the whole Scrapy crawl
   rather than a sample of it, and it is shown the design system the user has
   just CHOSEN so the sections it plans are sections that system can carry.

   Its output is then the material the user ticks through, and the skeleton the
   website, the PDF and the Figma file are all built from.
   =========================================================================== */
const slugKey = (s, fallback) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || fallback;

/* A model's keys cannot be trusted to be unique, present or stable, and three
   downstream builders index by them. Normalise once, here, so nothing further
   down has to cope with a duplicate section key or a missing order. */
function normaliseArchitecture(arch, site) {
  const a = arch && typeof arch === 'object' ? arch : {};
  const seenPage = new Set();
  const inv = (site.inventory || {});
  const realPaths = new Set((inv.crawled || []).map(p => p.path));
  a.pages = (Array.isArray(a.pages) ? a.pages : []).map((p, i) => {
    const page = { ...(p || {}) };
    page.key = slugKey(page.key || page.name || page.url, `page-${i + 1}`);
    let dupe = 2;
    const stem = page.key;
    while (seenPage.has(page.key)) page.key = `${stem}-${dupe++}`;
    seenPage.add(page.key);
    page.name = String(page.name || page.key).slice(0, 80);
    page.url = String(page.url || '').slice(0, 300);
    /* "existing" is a claim about the real site, and the crawl is the only
       authority on it. A page the crawl actually found is existing whatever the
       model said; a page it did not find is new. The model's own claim is kept
       so a page the crawl simply never reached is still visible as one. */
    page.claimed_status = String(page.status || '').toLowerCase() === 'new' ? 'new' : 'existing';
    page.status = (page.url && realPaths.has(page.url)) ? 'existing' : 'new';
    const seenSec = new Set();
    page.sections = (Array.isArray(page.sections) ? page.sections : []).map((x, j) => {
      const sec = { ...(x || {}) };
      sec.key = slugKey(sec.key || sec.name, `section-${j + 1}`);
      let n = 2; while (seenSec.has(sec.key)) sec.key = `${slugKey(sec.key || sec.name, 'section')}-${n++}`;
      seenSec.add(sec.key);
      sec.name = String(sec.name || sec.key).slice(0, 90);
      sec.priority = ['essential', 'recommended', 'optional'].includes(String(sec.priority || '').toLowerCase())
        ? String(sec.priority).toLowerCase() : 'recommended';
      sec.order = Number.isFinite(+sec.order) ? +sec.order : j + 1;
      sec.components = Array.isArray(sec.components) ? sec.components.map(String).slice(0, 10) : [];
      sec.links_to = Array.isArray(sec.links_to) ? sec.links_to.map(k => slugKey(k, '')).filter(Boolean).slice(0, 6) : [];
      return sec;
    }).sort((x, y) => x.order - y.order).map((sec, j) => ({ ...sec, order: j + 1 }));
    return page;
  });
  const keys = new Set(a.pages.map(p => p.key));
  // A link to a page that does not exist in the plan is a broken link in the
  // built design, so it is dropped here rather than rendered as one.
  for (const p of a.pages) for (const sec of p.sections) sec.links_to = sec.links_to.filter(k => keys.has(k));
  const fixNav = list => (Array.isArray(list) ? list : []).map(x => ({ label: String((x || {}).label || '').slice(0, 40), page_key: slugKey((x || {}).page_key, '') }))
    .filter(x => x.label && keys.has(x.page_key)).slice(0, 10);
  a.navigation = a.navigation || {};
  a.navigation.primary = fixNav(a.navigation.primary);
  a.navigation.secondary = fixNav(a.navigation.secondary);
  a.navigation.footer_groups = (Array.isArray(a.navigation.footer_groups) ? a.navigation.footer_groups : [])
    .map(g => ({ group: String((g || {}).group || '').slice(0, 40), links: fixNav((g || {}).links) })).filter(g => g.links.length).slice(0, 5);
  if (a.navigation.persistent_cta) {
    const pc = a.navigation.persistent_cta;
    a.navigation.persistent_cta = keys.has(slugKey(pc.page_key, '')) ? { label: String(pc.label || '').slice(0, 40), page_key: slugKey(pc.page_key, '') } : null;
  }
  a.flows = (Array.isArray(a.flows) ? a.flows : []).map(f => ({ ...f,
    steps: (Array.isArray(f.steps) ? f.steps : []).map(st => ({ ...st, page_key: slugKey(st.page_key, '') })).filter(st => keys.has(st.page_key))
  })).filter(f => f.steps.length > 1).slice(0, 6);
  return a;
}

/* The first pass through a plan should not be a thousand unticked boxes. What
   the architect called essential and recommended starts on; what it called
   optional starts off, because that is what "optional" means. A choice the user
   has already made is never overwritten. */
function seedPicks(runId, arch) {
  const have = picksDb.map(runId);
  for (const p of arch.pages || []) {
    if (!(`${p.key}::` in have)) picksDb.set(runId, p.key, '', true);
    for (const sec of p.sections || []) {
      const k = `${p.key}::${sec.key}`;
      if (!(k in have)) picksDb.set(runId, p.key, sec.key, sec.priority !== 'optional');
    }
  }
}

async function architecture(runId) {
  const run = runs.get(runId);
  if (!run) throw new Error('No such study');
  const site = loadSite(runId);
  const dir = runs.dir(runId);
  const L = (t, k) => jobs.log(runId, t, k);
  const prior = results.forRun(runId);
  const brandRow = prior.find(r => r.agent === 'brand' && r.status === 'done');
  const refRow = prior.find(r => r.agent === 'reference' && r.status === 'done');
  if (brandRow) site.brandResult = brandRow.data;
  if (refRow) site.referenceResult = refRow.data;
  site.chosen = optionsDb.chosenFor(runId);

  const inv = site.inventory || {};
  const pageCount = Math.max(6, Math.min(26, (inv.templates || []).length || (inv.pages || 8)));
  L(`Site Architect: planning the pages and sections of ${site.client.brand}'s site from ${inv.pages || site.brand.pages.length} crawled pages in ${(inv.templates || []).length} templates, against ${site.chosen.length} chosen design option${site.chosen.length === 1 ? '' : 's'} — on ${models.nameOf(models.modelFor('architect'))}`, 'phase');

  results.upsert(runId, 'architect', { status: 'running', started_at: new Date().toISOString(), error: '' });
  jobs.setState(runId, { task: 'architect', taskLabel: 'The Site Architect is planning the pages', agents: { architect: { status: 'running' } } });
  try {
    const r = await runner.runAgent('architect', site, dir, {
      onLog: L,
      onStream: n => jobs.setState(runId, { agents: { architect: { status: 'running', chars: n } } }),
      pageCount,
      budgetMs: Math.max(config.num('agent_budget_minutes'), 28) * 60000
    });
    const arch = normaliseArchitecture(r.out.architecture || {}, site);
    r.out.architecture = arch;
    results.upsert(runId, 'architect', { status: 'done', model: r.model, provider: r.provider,
      data: r.out, cost: r.cost, tokens_in: (r.usage || {}).in || 0, tokens_out: (r.usage || {}).out || 0,
      finished_at: new Date().toISOString() });
    seedPicks(runId, arch);
    const secs = (arch.pages || []).reduce((n, p) => n + (p.sections || []).length, 0);
    const newPages = (arch.pages || []).filter(p => p.status === 'new').length;
    runs.set(runId, { cost: (run.cost || 0) + r.cost });
    L(`Architecture ready: ${(arch.pages || []).length} pages (${newPages} the site does not have yet), ${secs} sections, ${(arch.flows || []).length} visitor journeys — $${r.cost.toFixed(4)}`);
    jobs.setState(runId, { agents: { architect: { status: 'done', pages: (arch.pages || []).length, sections: secs } } });
    return { pages: (arch.pages || []).length, sections: secs };
  } catch (e) {
    const cancelled = e && e.cancelled;
    results.upsert(runId, 'architect', { status: cancelled ? 'skipped' : 'error', error: e.message, finished_at: new Date().toISOString() });
    jobs.setState(runId, { agents: { architect: { status: cancelled ? 'skipped' : 'error', error: e.message } } });
    if (!cancelled) L(`Site Architect failed: ${e.message}`, 'error');
    throw e;
  }
}

/* ===========================================================================
   The render stage — Claude Opus 5.5 and Kimi K3 direct the final build.

   The six aspects decide the design system; the architect decides what is on
   the site; neither decides how a given section looks on a given page. That is
   art direction, and it is what separates a page that was generated from a page
   that was designed. So before anything is built, two models go through the
   ticked pages section by section:

     Visual Director (Claude Opus 5.5)  the pattern, the ground, the width, the
                                        density, the imagery, and the one
                                        moment each page turns on
     Page Copy (Kimi K3)                the words that actually appear

   They run at the same time on the same evidence and are merged into one plan
   on disk. Every builder reads it; none of them depends on it.
   =========================================================================== */
const PATTERNS = ['hero', 'stats', 'cards', 'logos', 'quote', 'gallery', 'timeline',
  'accordion', 'table', 'pricing', 'form', 'band', 'split', 'editorial'];
const GROUNDS = ['base', 'raised', 'ink', 'accent'];
const WIDTHS = ['contained', 'wide', 'full'];
const SPACES = ['tight', 'normal', 'generous'];

const renderFile = id => path.join(runs.dir(id), 'render.json');
function loadRender(id) {
  try { return JSON.parse(fs.readFileSync(renderFile(id), 'utf8')); } catch { return null; }
}

/* A model may name a pattern the renderer cannot build, a ground that does not
   exist or a section that was never ticked. None of those may reach a builder,
   so the plan is filtered against the document rather than trusted. */
/* Which section of a page a model meant. Models are given the section KEY but
   sometimes answer with its NAME ("Policy text" for the key "body"); both are
   accepted, so a section is not reported missing — and asked for again on every
   build — because it was called by its name. */
function sectionResolver(page) {
  const by = new Map();
  for (const s of (page.sections || [])) {
    by.set(slugKey(s.key, ''), s.key);
    if (s.name && !by.has(slugKey(s.name, ''))) by.set(slugKey(s.name, ''), s.key);
  }
  return ref => by.get(slugKey(ref, '')) || null;
}

function normaliseRender(director, copy, doc) {
  const valid = {}, resolve = {};
  for (const p of doc.pages) { valid[p.key] = new Set(p.sections.map(s => s.key)); resolve[p.key] = sectionResolver(p); }
  const plan = { principle: '', voice: '', pages: {}, dropped: [], covered: 0, total: 0 };
  for (const p of doc.pages) plan.total += p.sections.length;

  const pick = (v, list) => list.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : null;
  const d = (director || {}).direction || {};
  plan.principle = String(d.principle || '').slice(0, 400);
  for (const pg of (Array.isArray(d.pages) ? d.pages : [])) {
    const key = slugKey(pg.page, '');
    if (!valid[key]) { plan.dropped.push(`direction for an unticked page "${pg.page}"`); continue; }
    const entry = plan.pages[key] || (plan.pages[key] = { sections: {} });
    const moment = slugKey(pg.moment, '');
    if (valid[key].has(moment)) { entry.moment = moment; entry.whyMoment = String(pg.why_moment || '').slice(0, 300); }
    entry.heroTreatment = String(pg.hero_treatment || '').slice(0, 400);
    for (const sec of (Array.isArray(pg.sections) ? pg.sections : [])) {
      const sk = resolve[key](sec.section) || slugKey(sec.section, '');
      if (!valid[key].has(sk)) { plan.dropped.push(`${key}: a section "${sec.section}" that is not in the build`); continue; }
      const out = entry.sections[sk] || (entry.sections[sk] = {});
      out.directed = true;           // the Visual Director covered it
      const pat = pick(sec.pattern, PATTERNS);
      if (pat) out.pattern = pat; else if (sec.pattern) plan.dropped.push(`${key}/${sk}: pattern "${sec.pattern}" is not one the renderer can build`);
      const g = pick(sec.ground, GROUNDS); if (g) out.ground = g;
      const w = pick(sec.width, WIDTHS); if (w) out.width = w;
      const sp = pick(sec.space, SPACES); if (sp) out.space = sp;
      if (sec.emphasis === true) out.emphasis = true;
      const cols = Number(sec.columns);
      if (Number.isFinite(cols) && cols >= 2 && cols <= 6) out.columns = Math.round(cols);
      const media = sec.media && typeof sec.media === 'object' ? sec.media : null;
      if (media) out.media = { use: media.use !== false, ratio: String(media.ratio || '').slice(0, 10), treatment: String(media.treatment || '').slice(0, 200) };
      if (sec.note) out.note = String(sec.note).slice(0, 220);
    }
  }

  const c = (copy || {}).copy || {};
  plan.voice = String(c.voice_note || '').slice(0, 300);
  for (const pg of (Array.isArray(c.pages) ? c.pages : [])) {
    const key = slugKey(pg.page, '');
    if (!valid[key]) { plan.dropped.push(`copy for an unticked page "${pg.page}"`); continue; }
    const entry = plan.pages[key] || (plan.pages[key] = { sections: {} });
    for (const sec of (Array.isArray(pg.sections) ? pg.sections : [])) {
      const sk = resolve[key](sec.section) || slugKey(sec.section, '');
      if (!valid[key].has(sk)) { plan.dropped.push(`${key}: copy for a section "${sec.section}" that is not in the build`); continue; }
      const out = entry.sections[sk] || (entry.sections[sk] = {});
      out.copied = true;             // the copywriter covered it
      const txt = (v, n) => { const t = String(v == null ? '' : v).trim(); return t && t.length <= n ? t : t.slice(0, n); };
      if (sec.headline) out.headline = txt(sec.headline, 160);
      if (sec.sub) out.sub = txt(sec.sub, 320);
      if (Array.isArray(sec.items)) out.items = sec.items.map(x => txt(x, 220)).filter(Boolean).slice(0, 6);
      if (sec.caption) out.caption = txt(sec.caption, 200);
      if (sec.cta_label) out.cta = txt(sec.cta_label, 44);
      if (sec.alt) out.alt = txt(sec.alt, 220);
      if (sec.needs_copy === true) out.needsCopy = true;
      if (sec.written === true) out.written = true;
      if (sec.source) out.source = txt(sec.source, 80);
    }
  }

  for (const k of Object.keys(plan.pages)) plan.covered += Object.keys(plan.pages[k].sections).length;
  return plan;
}

/* Pages in batches of about `size` sections (never splitting a page, at most
   `maxPages` pages), for agents whose reply grows with every section. */
function batchPages(pages, size = 12, maxPages = 4) {
  const out = [];
  let cur = [], n = 0;
  for (const p of pages) {
    const k = (p.sections || []).length;
    if (cur.length && (n + k > size || cur.length >= maxPages)) { out.push(cur); cur = []; n = 0; }
    cur.push(p); n += k;
  }
  if (cur.length) out.push(cur);
  return out.length ? out : [[]];
}

/* The batches' replies as one: the first batch's principle or voice, every
   page, and a page that came back in two parts (a follow-up) joined. */
function mergeRenderParts(parts, key) {
  const ok = parts.filter(r => r && r.out);
  if (!ok.length) return null;
  const base = { ...ok[0].out };
  const container = { ...(ok[0].out[key] || {}) };
  const byPage = new Map();
  for (const r of ok) {
    for (const pg of (((r.out || {})[key] || {}).pages || [])) {
      if (!pg || !pg.page) continue;
      const k = slugKey(pg.page, '');
      const have = byPage.get(k);
      if (!have) { byPage.set(k, { ...pg, sections: [...(pg.sections || [])] }); continue; }
      for (const [f, v] of Object.entries(pg)) if (f !== 'sections' && (have[f] == null || have[f] === '')) have[f] = v;
      for (const sec of (pg.sections || [])) {
        const at = have.sections.findIndex(x => slugKey((x || {}).section, '') === slugKey((sec || {}).section, ''));
        if (at >= 0) have.sections[at] = { ...have.sections[at], ...sec }; else have.sections.push(sec);
      }
    }
    for (const [f, v] of Object.entries((r.out || {})[key] || {})) if (f !== 'pages' && (container[f] == null || container[f] === '')) container[f] = v;
  }
  container.pages = [...byPage.values()];
  base[key] = container;
  return base;
}

/* The pages of `pages`, cut down to the sections the merged reply does not
   cover. A page with nothing missing is left out. */
function missingSections(pages, merged, key) {
  const got = new Map();
  for (const pg of (((merged || {})[key] || {}).pages || [])) {
    const page = pages.find(p => p.key === slugKey(pg.page, ''));
    const resolve = page ? sectionResolver(page) : (r => slugKey(r, ''));
    const k = slugKey(pg.page, '');
    const set = got.get(k) || new Set();
    for (const x of (pg.sections || [])) { const sk = resolve((x || {}).section); if (sk) set.add(sk); }
    got.set(k, set);
  }
  return pages.map(p => {
    const have = got.get(p.key) || new Set();
    const sections = p.sections.filter(sx => !have.has(sx.key));
    return sections.length ? { ...p, sections } : null;
  }).filter(Boolean);
}

async function renderPlan(runId, { onlyPages = null } = {}) {
  const run = runs.get(runId);
  if (!run) throw new Error('No such study');
  const compose = require('./compose');
  const preview = require('./preview');
  const site = loadSite(runId);
  const dir = runs.dir(runId);
  const L = (t, k) => jobs.log(runId, t, k);

  const prior = results.forRun(runId);
  const brandRow = prior.find(r => r.agent === 'brand' && r.status === 'done');
  const refRow = prior.find(r => r.agent === 'reference' && r.status === 'done');
  if (brandRow) site.brandResult = brandRow.data;
  if (refRow) site.referenceResult = refRow.data;

  const doc = compose.compose(runId, { site });
  if (!doc.pages.length) throw new Error('No pages are selected. Run the Site Architect and tick at least one page first.');
  site.designSystem = { vars: doc.system.vars, aspects: doc.system.aspects, chosen: doc.chosen };
  site.renderPages = onlyPages ? doc.pages.filter(p => onlyPages.includes(p.key)) : doc.pages;
  site.brandContent = doc.content;
  const sectionCount = site.renderPages.reduce((n, p) => n + p.sections.length, 0);

  const names = ['visualdirector', 'visualcopy'].map(k => `${byKey(k).name} on ${models.nameOf(models.modelFor(k))}`);
  L(`Art-directing the build: ${site.renderPages.length} pages, ${sectionCount} sections — ${names.join(' and ')}, at the same time`, 'phase');

  /* BATCHED, so that no reply is cut off. One reply covering 88 sections ran
     past the model's output limit every time, and the sections at the end of
     it simply had no direction. The pages are split into batches of about a
     dozen sections; the first batch runs alone and sets the site's principle
     and voice, the rest run three at a time knowing what it decided, and then
     every section is checked off — any that came back without direction are
     asked for again, on their own, until none are missing. */
  const batches = batchPages(site.renderPages, 12, 4);
  const sectionsOf = pages => pages.reduce((n, p) => n + p.sections.length, 0);
  const listKey = { visualdirector: 'direction', visualcopy: 'copy' };

  const one = async key => {
    results.upsert(runId, key, { status: 'running', started_at: new Date().toISOString(), error: '' });
    jobs.setState(runId, { agents: { [key]: { status: 'running' } } });
    const parts = [];
    let model = null, provider = null, fatal = null;
    /* A permanent failure (no credit, a rejected key) ends this agent at
       once: asking again for the missing sections would only fail the same
       way, slowly. */
    const runPart = async (pages, ctx) => {
      if (fatal) throw fatal;
      let r;
      try {
        r = await runner.runAgent(key, { ...site, renderPages: pages, renderContext: ctx }, dir, {
          onLog: L,
          onStream: n => jobs.setState(runId, { agents: { [key]: { status: 'running', chars: n } } }),
          sectionCount: sectionsOf(pages),
          budgetMs: Math.max(config.num('agent_budget_minutes'), 20) * 60000
        });
      } catch (e) { if (e && e.permanent && !e.cancelled) fatal = fatal || e; throw e; }
      model = r.model; provider = r.provider;
      parts.push(r);
      // Progress the screen can show: batches finished of batches planned.
      jobs.setState(runId, { agents: { [key]: { status: 'running', done: parts.length, of: Math.max(batches.length, parts.length) } } });
      return r;
    };
    try {
      const others = pages => site.renderPages.filter(p => !pages.includes(p)).map(p => p.name);
      /* The Visual Director's first batch runs alone, because its principle
         has to govern every page; the rest run four at a time knowing it.
         The copywriter's voice comes from the brand brief every batch already
         has, so its batches all run at once — waiting for one first doubled
         its time. */
      let ctx = {};
      const rest = key === 'visualdirector' ? batches.slice(1) : batches;
      if (key === 'visualdirector') {
        let first = null;
        try {
          first = await runPart(batches[0], batches.length > 1
            ? { batch: 1, batches: batches.length, otherPages: others(batches[0]) } : null);
        } catch (e) {
          if (e && (e.cancelled || e.permanent)) throw e;
          L(`${byKey(key).name}: the first batch failed (${String(e.message).slice(0, 120)}) — its sections will be asked for again`, 'warn');
        }
        const fo = (first && first.out) || {};
        ctx = { principle: (fo.direction || {}).principle || '',
          moments: ((fo.direction || {}).pages || []).filter(p => p && p.moment).map(p => `${p.page}: ${p.moment}`) };
      }
      await mapLimit(rest, 4, b => runPart(b, batches.length > 1
        ? { ...ctx, batch: batches.indexOf(b) + 1, batches: batches.length, otherPages: others(b) } : null));
      if (fatal) throw fatal;

      // Check every section off; ask again for any that are missing.
      for (let pass = 1; pass <= 2; pass++) {
        const merged = mergeRenderParts(parts, listKey[key]);
        const missing = missingSections(site.renderPages, merged, listKey[key]);
        if (!missing.length) break;
        const n = sectionsOf(missing);
        L(`${byKey(key).name}: ${n} section${n === 1 ? '' : 's'} came back without ${key === 'visualcopy' ? 'copy' : 'direction'} — asking for ${n === 1 ? 'it' : 'them'} on ${n === 1 ? 'its' : 'their'} own`, 'warn');
        await mapLimit(batchPages(missing, 12, 4), 4, b => runPart(b, { ...ctx, batch: 'a follow-up', batches: batches.length, otherPages: others(b) }));
        if (fatal) throw fatal;
      }
      const ok = parts.filter(Boolean);
      if (!ok.length) throw new Error('no batch produced a plan');
      const out = mergeRenderParts(ok, listKey[key]);
      const cost = ok.reduce((n, r) => n + (r.cost || 0), 0);
      const tin = ok.reduce((n, r) => n + ((r.usage || {}).in || 0), 0), tout = ok.reduce((n, r) => n + ((r.usage || {}).out || 0), 0);
      results.upsert(runId, key, { status: 'done', model, provider, data: out, cost, tokens_in: tin, tokens_out: tout,
        finished_at: new Date().toISOString() });
      jobs.setState(runId, { agents: { [key]: { status: 'done' } } });
      return { out, cost, model, provider };
    } catch (e) {
      const cancelled = e && e.cancelled;
      results.upsert(runId, key, { status: cancelled ? 'skipped' : 'error', error: e.message, finished_at: new Date().toISOString() });
      jobs.setState(runId, { agents: { [key]: { status: cancelled ? 'skipped' : 'error', error: e.message } } });
      if (cancelled) throw e;
      L(`${byKey(key).name} failed: ${e.message}`, 'error');
      return { out: null, cost: parts.reduce((n, r) => n + ((r && r.cost) || 0), 0), error: e.message };
    }
  };

  // The two agents are independent and answer about the same evidence, so
  // they run together: one slow provider should not double the wait.
  if (batches.length > 1) L(`  in ${batches.length} batches of pages, so no reply is cut off`);
  // Inside a website build, the job stays a BUILD (its card shows it); the
  // label says it is art-directing first.
  const cur = jobs.snapshot(runId).state || {};
  const what = `art-directing ${site.renderPages.length} page${site.renderPages.length === 1 ? '' : 's'}, ${sectionCount} sections`;
  jobs.setState(runId, { task: cur.task === 'build' ? 'build' : 'art-direct',
    taskLabel: cur.task === 'build' ? `${cur.buildKind === 'site' ? 'Building the website' : 'Building'} — ${what} first` : what.charAt(0).toUpperCase() + what.slice(1),
    agents: Object.fromEntries(['visualdirector', 'visualcopy'].map(k => [k, { status: 'running', done: 0, of: batches.length }])) });
  const [dirRes, copyRes] = await Promise.all([one('visualdirector'), one('visualcopy')]);
  if (!dirRes.out && !copyRes.out) throw new Error(`Neither render agent produced a plan (${dirRes.error || ''} ${copyRes.error || ''})`.trim());

  const plan = normaliseRender(dirRes.out, copyRes.out, doc);
  /* A section an agent that DID run still left out after being asked twice
     (a privacy-policy body it judged needs no design) is built from the
     renderer's standard layout for its pattern, and recorded as such — so it
     is not asked for again, and paid for again, on every later build. When an
     agent failed outright (no credit), nothing is recorded: the next build
     tries again. */
  let defaulted = 0;
  for (const p of site.renderPages) {
    for (const sec of p.sections) {
      const entry = ((plan.pages[p.key] || (plan.pages[p.key] = { sections: {} })).sections[sec.key])
        || (plan.pages[p.key].sections[sec.key] = {});
      const before = entry.directed && entry.copied;
      if (dirRes.out && !entry.directed) { entry.directed = true; entry.defaulted = true; }
      if (copyRes.out && !entry.copied) { entry.copied = true; entry.defaulted = true; }
      if (!before && entry.defaulted) defaulted++;
    }
  }
  plan.covered = Object.values(plan.pages).reduce((n, pg) => n + Object.keys(pg.sections || {}).length, 0);
  if (defaulted) L(`${defaulted} section${defaulted === 1 ? '' : 's'} were left out by the art direction after two asks — ${defaulted === 1 ? 'it uses' : 'they use'} the standard layout for ${defaulted === 1 ? 'its' : 'their'} pattern and will not be asked for again`, 'warn');
  plan.total = (doc.scope || doc.pages).reduce((n, p) => n + (p.sections || []).length, 0);
  /* Directing one page must not throw away the direction for the others —
     but direction written for a DIFFERENT design is not carried over: the
     merged plan is stamped as current, so a carried page would be passed off
     as directed for choices it never saw. Those pages are dropped and directed
     afresh when they are next built. */
  const existing = loadRender(runId);
  const design = compose.designFingerprint(doc);
  if (existing && existing.pages && existing.design && existing.design !== design) {
    const stale = Object.keys(existing.pages).filter(k => !plan.pages[k]);
    if (stale.length) L(`Dropped the earlier direction for ${stale.length} page(s) — it was written for a different design and they will be directed again when built.`, 'warn');
  } else if (existing && existing.pages && existing.design) {
    for (const [key, page] of Object.entries(existing.pages)) {
      const now = plan.pages[key];
      if (!now) {
        plan.pages[key] = page;
        plan.covered += Object.keys(page.sections || {}).length;
        continue;
      }
      /* A page directed again keeps what the earlier pass gave it that this
         one did not — the layout from a director that cannot run right now,
         or the words from a copywriter that failed — section by section. */
      for (const [f, v] of Object.entries(page)) if (f !== 'sections' && now[f] == null) now[f] = v;
      for (const [sk, old] of Object.entries(page.sections || {})) {
        if (!now.sections[sk]) { now.sections[sk] = old; plan.covered++; }
        else now.sections[sk] = { ...old, ...now.sections[sk] };
      }
    }
    plan.principle = plan.principle || existing.principle || '';
    plan.voice = plan.voice || existing.voice || '';
  }
  /* Stamped with the fingerprint of the whole scope, and with the pages this
     pass actually covered — so a later build of a different page knows the plan
     is current for the project but has nothing to say about ITS page. */
  plan.fingerprint = compose.fingerprint(doc);
  plan.design = design;
  plan.covers = site.renderPages.map(p => p.key);
  plan.meta = {
    at: new Date().toISOString(),
    director: dirRes.out ? { model: dirRes.model, provider: dirRes.provider, cost: dirRes.cost } : { error: dirRes.error },
    copy: copyRes.out ? { model: copyRes.model, provider: copyRes.provider, cost: copyRes.cost } : { error: copyRes.error }
  };
  const tmp = renderFile(runId) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(plan));
  fs.renameSync(tmp, renderFile(runId));

  const cost = (dirRes.cost || 0) + (copyRes.cost || 0);
  runs.set(runId, { cost: (run.cost || 0) + cost });
  L(`Art direction ready: ${plan.covered} of ${plan.total} sections directed${plan.dropped.length ? `, ${plan.dropped.length} instruction(s) dropped as unbuildable` : ''} — $${cost.toFixed(4)}`);
  return { covered: plan.covered, total: plan.total, dropped: plan.dropped.length, cost };
}

module.exports = { run, restart, resume, rerunAgent, deepDive, architecture, normaliseArchitecture, renderPlan, normaliseRender, batchPages, mergeRenderParts, missingSections, loadRender, loadSite, saveSite, buildCorpus, readGuideline, catKey, slugKey };
