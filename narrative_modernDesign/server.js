// DigiMarks (formerly Narrative AI) — brand and narrative intelligence on one sourced engine.
// node server.js  →  http://localhost:5041 (DigiMarks_modernDesign, a copy of ~/AIAgents/narrative)
import { withCost, storyCost, costSummary, stageCost, storyTotals } from './lib/ledger.js';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { q, now, tx, getSetting, setSetting } from './lib/db.js';
import { seedRegister, REGISTER, CATEGORIES, REFUSED } from './lib/sources.js';
import { CRAWL_EVERY, ingestState, ingestCycle } from './lib/ingest.js';
import { scanNew, watchedSubjects, readPress, whoLine } from './lib/press.js';
import { isLive, heartbeat, schedule, presenceView } from './lib/presence.js';
import { gateStats, UA } from './lib/gate.js';
import { startStory, runs, loadStory, getLens, storySources, storyContext, coverageMeter, readyHooks } from './lib/pipeline.js';
import { LENSES } from './lib/lenses.js';
import { platformStates, TIERS, collectSocial, refreshYouTubeFeeds, feedStatus, fillVideoStats } from './lib/social.js';
import { modelSocial, modelReadout } from './lib/socialmodel.js';
import { mapNarratives } from './lib/narrativemap.js';
import { parseWindow, windowOf } from './lib/window.js';
import { DEPTHS, depthOf, depthCatalogue } from './lib/depth.js';
import { ytUnitsToday, ytQuotaOut, ytSearchesToday, ytSearchOut, ytErrors, SEARCH_DAILY } from './lib/youtube-auth.js';
import { estimate } from './lib/cost.js';
import { geoView } from './lib/geo.js';
import { modelView, LEVELS } from './lib/geomodel.js';
import { shares, BUDGET, WINDOW } from './lib/allocate.js';
import { apifyConfig, setApifyConfig, apifySpend, apifyRuns, testApify, APIFY_PLATFORMS , budgetFor } from './lib/apify.js';
import { sweep, sweepAll, watchView, editTerms, reseedFromStory } from './lib/watch.js';
import { measure, startInsights, cachedInsights, insightsStatus, insightsForExport , invalidateInsightsIfChanged } from './lib/insights.js';
import { socialAnalytics, classifyStory, flagAutomated } from './lib/pulse.js';
import { ensureRelevance } from './lib/relevance.js';
import { frontPage, deskView, invalidateFront, yourStories } from './lib/front.js';
import { docx, markdown } from './lib/export.js';
import { cred, hasLLM, MODELS } from './lib/llm.js';
import { cachedExplain, startExplain, explainEstimate, basisOf } from './lib/explain.js';
import { buildReport, REPORT_SECTIONS } from './lib/report.js';
import { scrub, publicText } from './lib/public.js';
import { tag as tagMentions, startScorecard, scorecardView, listScorecards, analysisFor, mentionsOf, reassemble, deleteScorecard, exportCsv, scorecardRunning, setSocialBusy, scorecardDepths, TYPES as SCORE_TYPES, ENGINES, forgetAnalysis, setDealers, narrativesFor, reliabilityCheck, auditCheck, rebuildScorecard } from './lib/scorecard.js';
import { findDealers, MAPS_PER_PLACE, dealersOf } from './lib/dealers.js';
import { trackFrom, untrack, trackedFor, trackedCycle, trackedRound, trackedById, instantFor, listTracked, EVERY } from './lib/tracked.js';
import { nextToLabel, saveLabel, removeLabel, accuracyOf, subjectKey, checksetCsv, importChecksetCsv } from './lib/checkset.js';
import { connectionsView, startUrl as connectStart, finishSignIn, isConnectState, addManual, updateConnection, removeConnection, disconnectGrant, setRedirect, importWindsor, CRED_NAMES, PROVIDERS, KINDS, ascToken, GRAPH } from './lib/connect.js';
import { syncConnection, syncDue, SYNC_EVERY } from './lib/owned.js';
import { discoverWindsor, forgetDiscovery, brandGuess, WINDSOR, firstParty, workspaces, addWorkspace, updateWorkspace, removeWorkspace } from './lib/windsor.js';
import { oauthStartUrl, oauthCallback, ytFetch, ytMode, disconnect as ytDisconnect, redirectUri, defaultRedirect, checkRedirect, isPendingState } from './lib/youtube-auth.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 5041;
const PUB = join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const CREDS = ['apify_token', 'openrouter_key', 'anthropic_key', 'youtube_api_key', 'youtube_client_id', 'youtube_client_secret', 'x_bearer_token', 'reddit_client_id', 'reddit_client_secret', 'bluesky_handle', 'bluesky_app_password', 'telegram_api_id', 'telegram_api_hash', 'meta_ppca_token', 'meta_ig_token', 'whatsapp_tipline', 'windsor_api_key', ...CRED_NAMES];

seedRegister();
// A build cannot survive a restart: anything still marked building was interrupted.
q("UPDATE stories SET status='interrupted' WHERE status='building'").run();

const json = (res, code, body, req) => {
  // Pages never name the tools and models behind the app; Settings (where keys are entered) is the exception.
  if (!/^\/api\/(settings|costs)/.test(req?.url || res.req?.url || '')) body = scrub(body);
  let buf = Buffer.from(JSON.stringify(body));
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (buf.length > 1400 && /gzip/.test(req?.headers['accept-encoding'] || '')) { buf = gzipSync(buf); h['Content-Encoding'] = 'gzip'; }
  res.writeHead(code, h); res.end(buf);
};
// The scorecard a brand was first tracked from counts as its first round (its data is fresh enough to serve).
const patchTracked = (scId, tid) => { const r = q('SELECT data FROM scorecards WHERE id=?').get(scId); if (r) q('UPDATE scorecards SET data=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(r.data || '{}'), trackedId: tid }), scId); };
const scRow = (id) => { const r = q('SELECT * FROM scorecards WHERE id=?').get(id); return r ? { ...r, data: JSON.parse(r.data || '{}') } : null; };
const narrativesOf = (sc) => narrativesFor(sc).map((n) => ({ id: n.id, label: n.label, source: n.source }));
// A label counts on every scorecard of the same subject.
const forgetSubject = (sc) => { const k = subjectKey(sc); for (const r of q('SELECT * FROM scorecards').all()) if (subjectKey(r) === k) forgetAnalysis(r.id); };
const dealerList = (v) => (Array.isArray(v) ? v : String(v || '').split(/\n+/)).map((x) => String(x).trim().slice(0, 160)).filter(Boolean).slice(0, 500);
const body = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); });

const staticCache = new Map();
async function serveStatic(req, res, path) {
  if (path === '/' || !extname(path)) path = '/index.html';
  const file = join(PUB, path.replace(/\.\.+/g, ''));
  if (!file.startsWith(PUB)) return json(res, 403, { error: 'forbidden' });
  try {
    const st = await stat(file); const key = file + st.mtimeMs;
    let entry = staticCache.get(key);
    if (!entry) { const raw = await readFile(file); const ext = extname(file); entry = { raw, gz: /\.(html|css|js|svg|json)$/.test(ext) ? gzipSync(raw) : null, type: TYPES[ext] || 'application/octet-stream', etag: '"' + st.size.toString(36) + st.mtimeMs.toString(36) + '"' }; staticCache.set(key, entry); }
    if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304); return res.end(); }
    const h = { 'Content-Type': entry.type, ETag: entry.etag, 'Cache-Control': path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if (entry.gz && /gzip/.test(req.headers['accept-encoding'] || '')) { h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); return res.end(entry.gz); }
    res.writeHead(200, h); res.end(entry.raw);
  } catch { json(res, 404, { error: 'not found' }); }
}

function storySummary(s) {
  const d = s.data || {};
  const ready = new Set(q('SELECT lens FROM lenses WHERE story_id=?').all(s.id).map((r) => r.lens));
  // The pulse and the coverage meter are computed live: posts collected after the build (top-ups) show at once.
  const live = s.status === 'ready' ? socialAnalytics(s.id) : null;
  // Stories built before the narrative map get one, once, in the background.
  if (s.status === 'ready' && !d.narrativeMap && !runs.get(s.id)) mapNarratives(s.id).catch(() => {});
  // The modelled universe: what the collected sample says about all public posts on the covered platforms.
  let model = null;
  if (live) {
    if (q("SELECT 1 FROM social_items WHERE story_id=? AND id LIKE 'ytv:%' AND total_comments IS NULL LIMIT 1").get(s.id)) fillVideoStats(s.id).catch(() => {});
    try { model = modelSocial(s.id); } catch (e) { model = { ok: false, reason: 'model failed: ' + e.message }; }
  }
  return { id: s.id, question: s.question, title: s.title, status: s.status, created: s.created, refreshed: s.refreshed, tier: s.tier, mode: s.mode, plan: s.plan,
    thin: d.thin || null, counters: d.counters, timings: d.timings, notes: d.notes, narratives: d.narratives, narrativeMap: d.narrativeMap || null, cost: { ...storyCost(s.id), budget: budgetFor(s.id), depth: depthOf(s.plan || {}).name }, spread: d.spread, sensitive: d.sensitive,
    coverage: live ? { ...(d.coverage || {}), ...coverageMeter(s.id, s.mode || 'base', live) } : d.coverage,
    social: live ? { ...(d.social || {}), ...live, model, readoutSample: live.readout, readout: model?.ok ? [...modelReadout(model, getSetting('social_balance', 'equal')), ...live.readout.slice(1).filter((x) => !/^Tone among|is the strongest emotion/.test(x))] : live.readout, collecting: toppingUp.has(s.id), ...(d.social?.tier ? { achieved: { target: d.social.achieved?.target ?? d.social.tier.items, collected: live.n }, statedWeight: d.social.tier.weight * Math.min(1, live.n / d.social.tier.items) } : {}) } : d.social,
    gdelt: d.gdelt, crawl: d.crawl, upgraded: d.upgraded, lenses: LENSES.map((l) => ({ ...l, ready: ready.has(l.id) })), building: runs.has(s.id) && !runs.get(s.id).done };
}

// Attach evidence documents to every sentence so the reader can follow numbers.
function withDocs(lens, ctx) {
  const map = new Map(ctx.claims.map((c) => [c.id, c]));
  return { ...lens, sentences: lens.sentences.map((s) => ({ ...s, docs: [...new Set((s.claims || []).flatMap((id) => (map.get(id)?.evidence || []).map((e) => e.doc)).filter(Boolean))] })) };
}

async function allLenses(id) {
  const ctx = storyContext(id); const out = {};
  // Missing lenses are written in parallel: an export waits for the slowest, not the sum.
  const got = await Promise.all(LENSES.map((l) => getLens(id, l.id, { ctx })));
  LENSES.forEach((l, i) => { out[l.id] = withDocs(got[i], ctx); });
  return { ctx, out };
}

function deleteStoryData(id) {
  tx(() => { for (const t of ['claims', 'story_documents', 'social_items', 'lenses', 'story_source_stats', 'item_geo', 'editorial_reviews', 'insights']) q(`DELETE FROM ${t} WHERE story_id=?`).run(id); q('DELETE FROM stories WHERE id=?').run(id); });
  invalidateFront();
}
const scoreFilters = (url) => Object.fromEntries(['channel', 'media', 'segment', 'geo', 'lang', 'narrative', 'tone', 'platform'].map((k) => [k, (url.searchParams.get(k) || '').split('|').filter(Boolean)]).filter(([, v]) => v.length));
const routes = [
  // Control room (modern design): one poll for live jobs, builds, collection, spend and an activity log.
  ['GET', /^\/api\/ops$/, (req, res, m, url) => {
    const since = +url.searchParams.get('since') || now() - 15 * 60e3, day = now() - 86400e3;
    const KIND = { apify: 'collector', model: 'reader', youtube: 'youtube', x: 'x', windsor: 'analytics' };
    const actor = (k) => KIND[k] || k || 'job';
    const ledger = q('SELECT id, story_id, stage, kind, what, cost, at FROM cost_ledger WHERE at > ? ORDER BY at DESC LIMIT 60').all(since)
      .map((r) => ({ t: r.at, who: actor(r.kind), stage: publicText(r.stage || 'background'), what: publicText(String(r.what || '')).slice(0, 90), cost: r.cost || 0, story: r.story_id }));
    const fetches = q('SELECT ts, host, decision, status, ms FROM fetch_log WHERE ts > ? ORDER BY ts DESC LIMIT 40').all(since)
      .map((r) => ({ t: r.ts, who: 'crawler', stage: 'crawl', what: `${r.host} · ${r.decision}${r.status ? ' ' + r.status : ''}${r.ms ? ' · ' + r.ms + 'ms' : ''}`, cost: 0, bad: r.decision !== 'fetched' }));
    const log = [...ledger, ...fetches].sort((a, b) => b.t - a.t).slice(0, 60);
    const one = (sql, ...a) => Object.values(q(sql).get(...a) || {})[0] || 0;
    json(res, 200, {
      at: now(), presence: presenceView(), ingest: ingestState, llm: hasLLM(),
      building: { stories: q("SELECT id, COALESCE(title, question) t, refreshed FROM stories WHERE status='building' ORDER BY refreshed DESC LIMIT 6").all(),
        scorecards: q("SELECT id, entity t, status FROM scorecards WHERE status NOT IN ('ready','failed','error') ORDER BY created DESC LIMIT 6").all() },
      totals: { sources: one('SELECT COUNT(*) FROM sources'), documents: one('SELECT COUNT(*) FROM documents'), posts: one('SELECT COUNT(*) FROM social_items'),
        claims: one('SELECT COUNT(*) FROM claims'), stories: one('SELECT COUNT(*) FROM stories'), scorecards: one('SELECT COUNT(*) FROM scorecards') },
      day: { cost: one('SELECT COALESCE(SUM(cost),0) FROM cost_ledger WHERE at > ?', day), calls: one('SELECT COUNT(*) FROM cost_ledger WHERE at > ?', day),
        fetches: one('SELECT COUNT(*) FROM fetch_log WHERE ts > ?', day), refused: one("SELECT COUNT(*) FROM fetch_log WHERE ts > ? AND decision != 'fetched'", day),
        saved: one('SELECT COALESCE(SUM(saved),0) FROM cost_ledger WHERE at > ?', day) },
      stages: q('SELECT stage, COUNT(*) n, COALESCE(SUM(cost),0) cost, MAX(at) last FROM cost_ledger WHERE at > ? GROUP BY stage ORDER BY n DESC LIMIT 8').all(day).map((r) => ({ ...r, stage: publicText(r.stage || 'background') })),
      platforms: q('SELECT platform, COUNT(*) n FROM social_items WHERE collected > ? GROUP BY platform ORDER BY n DESC LIMIT 8').all(now() - 7 * 86400e3),
      verifier: { claims: q('SELECT status, COUNT(*) n FROM claims GROUP BY status ORDER BY n DESC').all(), review: one("SELECT COUNT(*) FROM editorial_reviews WHERE COALESCE(status,'queued')='queued'"),
        lenses: one('SELECT COUNT(*) FROM lenses'), last: q("SELECT text, status FROM claims WHERE status IN ('disputed','single source') ORDER BY rowid DESC LIMIT 1").get() || null },
      log,
    });
  }],
  ['GET', /^\/api\/health$/, (req, res) => json(res, 200, { ok: true, port: PORT, indexed: ingestState.total, llm: hasLLM() })],
  ['GET', /^\/api\/front$/, (req, res, m, url) => json(res, 200, { ...frontPage({ geo: url.searchParams.get('geo') || '' }), ingest: ingestState, llm: hasLLM(), yours: yourStories() }, req)],
  ['POST', /^\/api\/ask$/, async (req, res) => {
    const b = await body(req); const question = String(b.question || '').trim().slice(0, 300);
    if (question.length < 3) return json(res, 400, { error: 'Ask a question of at least a few words.' });
    const tier = TIERS.some((t) => t.id === b.tier) ? b.tier : 'T2'; const mode = b.mode === 'base+x' ? 'base+x' : 'base';
    let window = null; try { window = parseWindow(b.from, b.to); } catch (e) { return json(res, 400, { error: e.message }); }
    const depth = DEPTHS.some((d) => d.id === b.depth) ? b.depth : 'standard';
    json(res, 200, startStory(question, { tier, mode, reuse: b.reuse !== false, window, depth, connections: Array.isArray(b.connections) ? b.connections.map(String).slice(0, 50) : null }));
  }],
  ['GET', /^\/api\/stories$/, (req, res) => { const T = storyTotals(); json(res, 200, q('SELECT id, question, title, status, refreshed, plan FROM stories ORDER BY refreshed DESC LIMIT 200').all().map((r) => { let p = {}; try { p = JSON.parse(r.plan || '{}'); } catch {} return { id: r.id, question: r.question, title: r.title, status: r.status, refreshed: r.refreshed, fromDate: p.fromDate || null, toDate: p.toDate || null, depth: p.depth || null, cost: T.get(r.id) || 0,
      tracked: !!q('SELECT 1 FROM tracked WHERE story_id=?').get(r.id), building: runs.has(r.id) && !runs.get(r.id).done }; })); }],
  ['GET', /^\/api\/stories\/(\w+)\/events$/, (req, res, [, id]) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(scrub({ t: ev.t, ...ev.data }))}\n\n`);
    const run = runs.get(id);
    if (!run) { const s = loadStory(id); send({ type: s ? 'snapshot' : 'error', t: 0, data: s ? { status: s.status } : { message: 'Story not found' } }); send({ type: 'end', t: 0, data: {} }); return res.end(); }
    for (const ev of run.events) send(ev);
    if (run.done) return res.end();
    const l = (ev) => { send(ev); if (ev.type === 'end') { run.listeners.delete(l); res.end(); } };
    run.listeners.add(l);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); run.listeners.delete(l); });
  }],
  ['GET', /^\/api\/stories\/(\w+)$/, (req, res, [, id]) => { const s = loadStory(id); if (!s) return json(res, 404, { error: 'Story not found' }); json(res, 200, { ...storySummary(s), sources: storySources(id) }, req); }],
  ['GET', /^\/api\/stories\/(\w+)\/lens\/(\w+)$/, async (req, res, [, id, lens]) => {
    if (!LENSES.some((l) => l.id === lens)) return json(res, 404, { error: 'Unknown lens' });
    const s = loadStory(id); if (!s || s.status !== 'ready') return json(res, 409, { error: 'Story is not ready yet' });
    const ctx = storyContext(id); json(res, 200, { ...withDocs(await getLens(id, lens, { ctx }), ctx), cost: stageCost(id, 'lens: ' + lens) }, req);
  }],
  ['GET', /^\/api\/stories\/(\w+)\/claims$/, (req, res, [, id]) => json(res, 200, q('SELECT id,text,kind,speaker,status,origins,stance,sub_narrative,evidence,published FROM claims WHERE story_id=? ORDER BY origins DESC').all(id).map((c) => ({ ...c, evidence: JSON.parse(c.evidence) })), req)],
  ['GET', /^\/api\/stories\/(\w+)\/geo$/, (req, res, [, id], url) => {
    const s = loadStory(id); if (!s) return json(res, 404, { error: 'Story not found' });
    const axis = url.searchParams.get('axis') === 'from' ? 'from' : 'about';
    const level = ['country', 'state', 'city', 'district', 'pincode'].includes(url.searchParams.get('level')) ? url.searchParams.get('level') : 'state';
    const minCell = Math.max(1, Math.min(500, +url.searchParams.get('min') || getSetting(axis === 'about' ? 'geo_min_about' : 'geo_min_from', axis === 'about' ? 5 : 50)));
    const v = geoView(id, axis, level, { minCell, sensitive: !!s.sensitive?.length });
    if (v.fallback) return json(res, 200, { ...geoView(id, axis, v.fallback, { minCell, sensitive: true }), notice: v.error });
    if (axis === 'from' && level === 'district') v.parent = geoView(id, 'from', 'city', { minCell });
    json(res, 200, v);
  }],
  ['GET', /^\/api\/stories\/(\w+)\/geo\/model$/, (req, res, [, id], url) => {
    const s = loadStory(id); if (!s) return json(res, 404, { error: 'Story not found' });
    const axis = url.searchParams.get('axis') === 'from' ? 'from' : 'about';
    let level = LEVELS.includes(url.searchParams.get('level')) ? url.searchParams.get('level') : 'state', notice = null;
    if (level === 'pincode' && axis === 'from') return json(res, 200, { axis, level, error: 'Pincode is offered for "About" only.' });
    if (level === 'pincode' && s.sensitive?.length) { level = 'district'; notice = 'This story is in a sensitive category. Pincode views need an editor’s approval; showing district level instead.'; }
    json(res, 200, { ...modelView(id, axis, level), notice });
  }],
  ['GET', /^\/api\/stories\/(\w+)\/export\.(docx|md)$/, async (req, res, [, id, ext]) => {
    const s = loadStory(id); if (!s || s.status !== 'ready') return json(res, 409, { error: 'Story is not ready yet' });
    const { out } = await allLenses(id); const sources = storySources(id);
    // Exports, like pages, carry no tool or model names in their notes and coverage routes.
    const payload = scrub({ story: s, lenses: out, sources, coverage: s.data.coverage, insights: await insightsForExport(id).catch(() => null) });
    const slug = (s.title || 'story').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);
    if (ext === 'docx') { res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="narrative-${slug}.docx"` }); return res.end(docx(payload)); }
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="narrative-${slug}.md"` }); res.end(markdown(payload));
  }],
  ['POST', /^\/api\/stories\/(\w+)\/refresh$/, async (req, res, [, id]) => {
    const s = loadStory(id); if (!s) return json(res, 404, { error: 'Story not found' });
    // A rebuild keeps the story's dates.
    const r = startStory(s.question, { tier: s.tier, mode: s.mode, reuse: false, window: s.plan?.fromDate ? parseWindow(s.plan.fromDate, s.plan.toDate) : null, depth: s.plan?.depth || null });
    q('UPDATE tracked SET story_id=? WHERE story_id=?').run(r.id, id);
    json(res, 200, r);
  }],
  ['GET', /^\/api\/estimate$/, (req, res, m, url) => json(res, 200, estimate({ tier: url.searchParams.get('tier') || 'T2', mode: url.searchParams.get('mode') || 'base', geoLevel: url.searchParams.get('geo') || null, geoCells: +url.searchParams.get('cells') || 1 }))],
  ['GET', /^\/api\/depths$/, (req, res) => json(res, 200, { depths: depthCatalogue(), standardBudget: getSetting('run_budget_usd', 0.10) })],
  ['GET', /^\/api\/tiers$/, (req, res) => json(res, 200, { tiers: TIERS, lenses: LENSES })],
  ['GET', /^\/api\/desk$/, (req, res) => json(res, 200, { tracked: deskView(), review: q("SELECT r.*, s.title FROM editorial_reviews r LEFT JOIN stories s ON s.id=r.story_id WHERE r.status='queued' ORDER BY r.created DESC LIMIT 20").all() })],
  ['POST', /^\/api\/track$/, async (req, res) => {
    const b = await body(req); let storyId = b.storyId; let query = String(b.query || '').trim();
    // Tracking dates: from the form, else the story's own dates; the end may be in the future.
    let win = null; try { win = parseWindow(b.from, b.to, { future: true }); } catch (e) { return json(res, 400, { error: e.message }); }
    if (storyId) { const s = loadStory(storyId); if (!s) return json(res, 404, { error: 'Story not found' }); query = s.question; if (!win && s.plan?.fromDate) win = parseWindow(s.plan.fromDate, s.plan.toDate, { future: true }); }
    else if (query.length >= 3) storyId = startStory(query, { window: win }).id; else return json(res, 400, { error: 'Give a story or a query to track.' });
    if (q('SELECT 1 FROM tracked WHERE story_id=?').get(storyId)) return json(res, 200, { ok: true, already: true });
    const tid = Number(q('INSERT INTO tracked(query,story_id,created,label,start_at,end_at,from_date,to_date) VALUES(?,?,?,?,?,?,?,?)').run(query, storyId, now(), b.label || null, win?.from ?? null, win?.to ?? null, win?.fromDate ?? null, win?.toDate ?? null).lastInsertRowid);
    sweep(tid, { reason: 'first sweep' }).catch(() => {});
    json(res, 200, { ok: true, storyId, tracker: tid });
  }],
  ['GET', /^\/api\/stories\/(\w+)\/insights$/, (req, res, [, id], url) => {
    if (!loadStory(id)) return json(res, 404, { error: 'Story not found' });
    const cached = cachedInsights(id); const s = q('SELECT refreshed FROM stories WHERE id=?').get(id);
    const stale = !cached || cached.story?.refreshed !== s.refreshed;
    if (stale && !insightsStatus(id)) startInsights(id, { perspective: cached?.perspective || null }).catch(() => {});
    if (cached && !stale) return json(res, 200, { ...cached, building: insightsStatus(id), ledgerCost: stageCost(id, 'insights') }, req);
    const M = measure(id); json(res, 200, { ...M, rules: null, synth: null, building: true, claims: M.claimIndex }, req);
  }],
  ['POST', /^\/api\/stories\/(\w+)\/insights$/, async (req, res, [, id]) => {
    const b = await body(req); if (!loadStory(id)) return json(res, 404, { error: 'Story not found' });
    startInsights(id, { perspective: String(b.perspective || '').trim().slice(0, 120) || null }).catch(() => {});
    json(res, 202, { ok: true });
  }],
  // Relevance: run (or re-run) the engine, and audit how much of each written lens rests on claims judged off the story.
  ['POST', /^\/api\/stories\/(\w+)\/relevance$/, async (req, res, [, id], url) => {
    if (!loadStory(id)) return json(res, 404, { error: 'Story not found' });
    const f = await ensureRelevance(id, { force: url.searchParams.get('force') === '1' });
    json(res, 200, { focus: f || JSON.parse(q('SELECT data FROM stories WHERE id=?').get(id).data || '{}').focus || null });
  }],
  ['GET', /^\/api\/stories\/(\w+)\/relevance-audit$/, (req, res, [, id]) => {
    const grade = new Map(q('SELECT id, relevance FROM claims WHERE story_id=?').all(id).map((r) => [r.id, r.relevance]));
    const out = {};
    for (const l of q('SELECT lens, sentences FROM lenses WHERE story_id=?').all(id)) {
      const ss = JSON.parse(l.sentences).filter((x) => !x.label && x.claims?.length);
      const off = ss.filter((x) => x.claims.every((c) => ['off-topic', 'background'].includes(grade.get(c))));
      out[l.lens] = { sentences: ss.length, offStory: off.length, examples: off.slice(0, 2).map((x) => x.text.slice(0, 110)) };
    }
    json(res, 200, out);
  }],
  ['GET', /^\/api\/desk\/(\d+)$/, (req, res, [, id], url) => { const v = watchView(+id, { type: url.searchParams.get('type') || null }); v ? json(res, 200, v, req) : json(res, 404, { error: 'Not tracked' }); }],
  ['POST', /^\/api\/track\/(\d+)\/sweep$/, (req, res, [, id]) => { sweep(+id, { reason: 'asked from the desk' }).catch(() => {}); json(res, 202, { ok: true }); }],
  ['POST', /^\/api\/track\/(\d+)\/terms$/, async (req, res, [, id]) => {
    const b = await body(req);
    try { json(res, 200, { terms: editTerms(+id, { add: b.add, kind: b.kind, remove: b.remove }) }); } catch (e) { json(res, 400, { error: e.message }); }
  }],
  // Permanently delete a story and everything stored for it. The cost ledger and run log are kept
  // (they are the spending record). A story being built or tracked on the desk is refused.
  ['DELETE', /^\/api\/stories\/(\w+)$/, (req, res, [, id]) => {
    if (!loadStory(id)) return json(res, 404, { error: 'Story not found' });
    if (runs.has(id) && !runs.get(id).done) return json(res, 409, { error: 'This story is still being built.' });
    if (q('SELECT 1 FROM tracked WHERE story_id=?').get(id)) return json(res, 409, { error: 'This story is tracked on the narrative desk; stop tracking it first.' });
    deleteStoryData(id); json(res, 200, { ok: true, deleted: id });
  }],
  // ---- Scorecards: a brand, personality or problem scored across every channel (lib/scorecard.js)
  ['GET', /^\/api\/scorecards$/, (req, res) => json(res, 200, { scorecards: listScorecards(), types: SCORE_TYPES, engines: ENGINES.map((e) => ({ name: e.name, model: e.model, deeper: !!e.deeper })) }, req)],
  ['POST', /^\/api\/scorecards$/, async (req, res) => {
    const b = await body(req); const entity = String(b.entity || '').trim().slice(0, 160);
    if (entity.length < 2) return json(res, 400, { error: 'Type a brand, a person or a problem.' });
    const type = SCORE_TYPES[b.type] ? b.type : 'brand';
    let window = null; try { window = parseWindow(b.from, b.to); } catch (e) { return json(res, 400, { error: e.message }); }
    const depth = DEPTHS.some((d) => d.id === b.depth) ? b.depth : 'standard';
    // A tracked subject is assembled from its stored data in seconds, unless a fresh build is asked for.
    if (b.fresh !== true) { try { const r = await instantFor({ entity, type }, window); if (r) return json(res, 200, r); } catch (e) { return json(res, 500, { error: e.message }); } }
    json(res, 200, startScorecard({ entity, type, context: String(b.context || '').trim().slice(0, 160), window, depth, dealers: dealerList(b.dealers) }));
  }],
  // Tracked brands: collected on a schedule while the app is open.
  ['GET', /^\/api\/tracked$/, (req, res) => json(res, 200, { tracked: listTracked(), every: EVERY })],
  ['POST', /^\/api\/scorecards\/(\w+)\/track$/, async (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    const b = await body(req); try { const t = trackFrom(sc, b); if (!t.scorecard_id && sc.status === 'ready' && !sc.data.instantFrom) { q('UPDATE tracked_brands SET scorecard_id=?, last_at=?, rounds=rounds+1 WHERE id=?').run(id, sc.created, t.id); patchTracked(id, t.id); } json(res, 200, trackedById(t.id)); } catch (e) { json(res, 400, { error: e.message }); } }],
  ['POST', /^\/api\/tracked\/(\w+)\/run$/, (req, res, [, id]) => { const t = trackedById(id); if (!t) return json(res, 404, { error: 'Not tracked' }); trackedRound(t).catch(() => {}); json(res, 202, { ok: true }); }],
  ['DELETE', /^\/api\/tracked\/(\w+)$/, (req, res, [, id]) => { untrack(id); json(res, 200, { ok: true }); }],
  // The labelled check set: the next mentions to label (blind), a label, and the measured accuracy.
  ['GET', /^\/api\/scorecards\/(\w+)\/checkset$/, (req, res, [, id], url) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    json(res, 200, { ...nextToLabel(sc, Math.min(50, +url.searchParams.get('limit') || 20)), accuracy: accuracyOf(sc), narratives: narrativesOf(sc) }); }],
  ['POST', /^\/api\/scorecards\/(\w+)\/checkset$/, async (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    const b = await body(req); try { saveLabel(sc, b); } catch (e) { return json(res, 400, { error: e.message }); }
    forgetSubject(sc); json(res, 200, { ok: true, accuracy: accuracyOf(sc) }); }],
  ['GET', /^\/api\/scorecards\/(\w+)\/checkset\.csv$/, (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="check-set-${sc.entity.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.csv"` }); res.end(checksetCsv(sc, narrativesOf(sc))); }],
  ['POST', /^\/api\/scorecards\/(\w+)\/checkset\/import$/, async (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    const b = await body(req); try { const r = importChecksetCsv(sc, b.csv, narrativesOf(sc)); forgetSubject(sc); json(res, 200, { ...r, accuracy: accuracyOf(sc) }); } catch (e) { json(res, 400, { error: e.message }); } }],
  ['DELETE', /^\/api\/scorecards\/(\w+)\/checkset\/(\w+)$/, (req, res, [, id, hash]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    removeLabel(sc, hash); forgetSubject(sc); json(res, 200, { ok: true }); }],
  // Run-to-run reliability: a sample read twice from scratch (about a cent for 120 mentions, measured).
  ['POST', /^\/api\/scorecards\/(\w+)\/reliability$/, async (req, res, [, id]) => { const b = await body(req);
    try { json(res, 200, await reliabilityCheck(id, { n: Math.max(20, Math.min(120, +b.n || 80)) })); } catch (e) { json(res, /not found/i.test(e.message) ? 404 : 400, { error: e.message }); } }],
  // The independent accuracy audit, again (it runs at the end of every build).
  ['POST', /^\/api\/scorecards\/(\w+)\/audit$/, async (req, res, [, id]) => { const b = await body(req);
    try { json(res, 200, await auditCheck(id, { n: Math.max(30, Math.min(150, +b.n || 80)) })); } catch (e) { json(res, /not found/i.test(e.message) ? 404 : 400, { error: e.message }); } }],
  // A brand's dealers: websites and business profiles again (force), and Google Maps listings on request (paid).
  ['POST', /^\/api\/scorecards\/(\w+)\/dealers\/find$/, async (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' });
    if (sc.type !== 'brand') return json(res, 400, { error: 'Dealers are found for brands.' });
    const b = await body(req); const names = [...new Set(sc.entity.split(/\s*,\s*/).map((x) => x.replace(/\s+(bikes?|motorcycles?|motors?|cars?|scooters?|india|ltd|limited|pvt)\b.*$/i, '').trim()).filter((x) => x.length >= 3))].filter((x, i, a) => !a.slice(0, i).some((y) => x.toLowerCase().startsWith(y.toLowerCase())));
    try { json(res, 200, await withCost({ story: null, stage: 'scorecard: dealers' }, () => findDealers(sc, { names, slugs: names.map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((x) => x.length >= 4), maps: !!b.maps, force: !!b.force }))); forgetAnalysis(id); }
    catch (e) { json(res, 400, { error: e.message }); } }],
  ['GET', /^\/api\/scorecards\/(\w+)\/dealers$/, (req, res, [, id]) => { const sc = scRow(id); if (!sc) return json(res, 404, { error: 'Scorecard not found' }); json(res, 200, { dealers: dealersOf(sc) }); }],
  // Dealer and store locations, for placing brand mentions that name one.
  ['PUT', /^\/api\/scorecards\/(\w+)\/dealers$/, async (req, res, [, id]) => { const b = await body(req); try { json(res, 200, { dealers: setDealers(id, dealerList(b.dealers)) }); } catch (e) { json(res, 404, { error: e.message }); } }],
  ['GET', /^\/api\/scorecards\/depths$/, (req, res) => json(res, 200, { depths: scorecardDepths() })],
  ['GET', /^\/api\/scorecards\/(\w+)$/, (req, res, [, id]) => { const v = scorecardView(id); v ? json(res, 200, v, req) : json(res, 404, { error: 'Scorecard not found' }); }],
  ['GET', /^\/api\/scorecards\/(\w+)\/analysis$/, async (req, res, [, id], url) => {
    const v = scorecardView(id); if (!v) return json(res, 404, { error: 'Scorecard not found' });
    if (v.status !== 'ready') return json(res, 409, { error: 'The scorecard is still being built.' });
    try { json(res, 200, await analysisFor(id, scoreFilters(url)), req); } catch (e) { json(res, 500, { error: e.message }); }
  }],
  ['GET', /^\/api\/scorecards\/(\w+)\/explain$/, async (req, res, [, id], url) => { const v = scorecardView(id); if (!v) return json(res, 404, { error: 'Scorecard not found' });
    let X = cachedExplain(id, scoreFilters(url));
    // A reading written from numbers that have since changed is marked out of date, not shown as current.
    if (X.state === 'ready' && v.status === 'ready') { const A = await analysisFor(id, scoreFilters(url)).catch(() => null); if (A && X.basis !== basisOf(A)) X = { state: 'stale', at: X.at }; }
    json(res, 200, { ...X, estimate: explainEstimate(v.depth.id) }, req); }],
  ['POST', /^\/api\/scorecards\/(\w+)\/explain$/, (req, res, [, id], url) => {
    const v = scorecardView(id); if (!v) return json(res, 404, { error: 'Scorecard not found' }); if (v.status !== 'ready') return json(res, 409, { error: 'The scorecard is still being built.' });
    startExplain(id, v, (f) => analysisFor(id, f), scoreFilters(url)).catch((e) => console.error('explain', id, e.message)); json(res, 202, { ok: true });
  }],
  // Diagnostic: re-read chosen mentions of a scorecard with the current reading rules, without storing anything,
  // and return the old and new readings side by side (used to check a change to the reading against hand checks).
  ['POST', /^\/api\/scorecards\/(\w+)\/reread-check$/, async (req, res, [, id]) => {
    const { ids = [] } = await body(req); const sc = q('SELECT * FROM scorecards WHERE id=?').get(id);
    if (!sc || !ids.length) return json(res, 400, { error: 'Give a scorecard and mention ids.' });
    sc.data = JSON.parse(sc.data || '{}');
    const rows = q(`SELECT * FROM score_mentions WHERE scorecard_id=? AND id IN (${ids.map(() => '?').join(',')})`).all(id, ...ids.slice(0, 120));
    // The post a comment sits under: stored with the mention since this change, else the post with the same link.
    const title = new Map(q("SELECT url, text FROM score_mentions WHERE scorecard_id=? AND channel!='comments' AND url IS NOT NULL").all(id).map((r) => [r.url, r.text]));
    const fresh = rows.map((r) => { const x = r.extra ? JSON.parse(r.extra) : {}; return { ...r, under: r.channel === 'comments' ? x.under || String(title.get(r.url) || '').slice(0, 160) || null : null, extra: null, tagged: 0, sentiment: 0, narrative: null, offtopic: false }; });
    const narratives = narrativesFor(sc);
    const stages = []; const checks = await withCost({ story: sc.story_id, stage: 'scorecard: reading check' }, () => tagMentions({ ...sc, depth: sc.depth }, fresh, narratives, (k, v) => stages.push(v), { discover: false }));
    json(res, 200, { checks, note: stages.at(-1)?.note || null, items: fresh.map((m) => { const o = rows.find((r) => r.id === m.id); return { id: m.id, text: String(m.text).slice(0, 160), before: o.sentiment, after: m.sentiment, offtopic: !!m.offtopic, second: m.extra?.second || null }; }) });
  }],
  ['GET', /^\/api\/scorecards\/(\w+)\/mentions$/, (req, res, [, id], url) => json(res, 200, mentionsOf(id, { ...scoreFilters(url), limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'), sort: url.searchParams.get('sort') }), req)],
  // Report files for any slice: ?channel=…&geo=… (the dashboard's filters), sections=a,b, extras=plan,readings,mentions.
  ['GET', /^\/api\/scorecards\/(\w+)\/report\.(pdf|docx)$/, async (req, res, [, id, fmt], url) => {
    try {
      const sections = (url.searchParams.get('sections') || '').split(',').filter((k) => REPORT_SECTIONS.includes(k));
      const extras = url.searchParams.has('extras') ? url.searchParams.get('extras').split(',').filter(Boolean) : ['plan', 'readings', 'mentions'];
      const r = await buildReport(id, { format: fmt, filters: scoreFilters(url), sections, extras, mentions: Math.min(200, +url.searchParams.get('mentions') || 40) });
      res.writeHead(200, { 'Content-Type': r.type, 'Content-Disposition': `attachment; filename="${r.name}"`, 'Content-Length': r.buf.length }); res.end(r.buf);
    } catch (e) { json(res, /not found/i.test(e.message) ? 404 : 409, { error: e.message }); }
  }],
  ['GET', /^\/api\/scorecards\/(\w+)\/export\.csv$/, (req, res, [, id]) => { const v = scorecardView(id); if (!v) return json(res, 404, { error: 'Scorecard not found' });
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="scorecard-${v.entity.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50)}-mentions.csv"` }); res.end(exportCsv(id)); }],
  ['POST', /^\/api\/scorecards\/(\w+)\/refresh$/, async (req, res, [, id]) => {
    const { reread = false } = await body(req).catch(() => ({}));
    const v = scorecardView(id); if (!v) return json(res, 404, { error: 'Scorecard not found' });
    if (v.running || v.status !== 'ready') return json(res, 409, { error: 'The scorecard is still being built.' });
    withCost({ story: v.story.id, stage: reread ? 'scorecard: read again' : 'scorecard: refresh' }, () => reassemble(id, { reread: !!reread })).catch((e) => console.error('scorecard refresh', id, e.message)); json(res, 202, { ok: true });
  }],
  ['POST', /^\/api\/scorecards\/(\w+)\/rebuild$/, (req, res, [, id]) => { try { json(res, 200, rebuildScorecard(id)); } catch (e) { json(res, /not found/i.test(e.message) ? 404 : 409, { error: e.message }); } }],
  ['DELETE', /^\/api\/scorecards\/(\w+)$/, (req, res, [, id]) => {
    try {
      const r = deleteScorecard(id); if (!r) return json(res, 404, { error: 'Scorecard not found' });
      // The story built for the scorecard goes with it, unless it is tracked on the desk.
      if (r.story && loadStory(r.story) && !(runs.has(r.story) && !runs.get(r.story).done) && !q('SELECT 1 FROM tracked WHERE story_id=?').get(r.story)) deleteStoryData(r.story);
      json(res, 200, { ok: true, deleted: id });
    } catch (e) { json(res, 409, { error: e.message }); }
  }],
  ['DELETE', /^\/api\/track\/(\d+)$/, (req, res, [, id]) => { q('DELETE FROM tracked WHERE id=?').run(+id); q('DELETE FROM watch_items WHERE tracker_id=?').run(+id); q('DELETE FROM watch_sweeps WHERE tracker_id=?').run(+id); json(res, 200, { ok: true }); }],
  ['POST', /^\/api\/review\/(\d+)$/, async (req, res, [, id]) => { const b = await body(req); q('UPDATE editorial_reviews SET status=? WHERE id=?').run(b.status === 'approved' ? 'approved' : 'held', +id); json(res, 200, { ok: true }); }],
  ['GET', /^\/api\/register$/, (req, res) => json(res, 200, {
    sources: q('SELECT id,name,host,owner,lean,language,region,country,factuality,licence,robots,last_polled,last_status,feeds FROM sources ORDER BY name').all().filter((s) => REGISTER.some((x) => x.id === s.id)).map((s) => { const r = REGISTER.find((x) => x.id === s.id); return { ...s, category: r.category, sitemap: !!r.sitemap, feeds: JSON.parse(s.feeds || '[]').length, docs: q('SELECT COUNT(*) n FROM documents WHERE source_id=?').get(s.id).n }; }),
    categories: CATEGORIES, refused: REFUSED,
    platforms: platformStates({ mode: 'base+x' }), gate: gateStats(), ingest: ingestState, ua: UA,
  }, req)],
  ['GET', /^\/api\/settings$/, (req, res) => json(res, 200, { connectCreds: CRED_NAMES, creds: CREDS.map((k) => ({ name: k, set: !!cred(k), local: !!getSetting('cred:' + k) })), models: MODELS, llm: hasLLM(), xCap: getSetting('x_monthly_cap', 100000), youtube: { mode: ytMode(), redirect: redirectUri(PORT), defaultRedirect: defaultRedirect(PORT), unitsToday: ytUnitsToday(), quotaOut: ytQuotaOut(), searchesToday: ytSearchesToday(), searchDaily: SEARCH_DAILY, searchOut: ytSearchOut(), errors: ytErrors().slice(0, 8), feeds: feedStatus() }, xUsed: getSetting('x_reads:' + new Date().toISOString().slice(0, 7), 0), geoMinAbout: getSetting('geo_min_about', 5), geoMinFrom: getSetting('geo_min_from', 50), crawl: { shares: shares(), categories: CATEGORIES, budget: BUDGET, window: WINDOW }, apify: { config: apifyConfig(), platforms: APIFY_PLATFORMS, spend: apifySpend(), runs: apifyRuns().slice(0, 25), token: !!cred('apify_token') }, socialBalance: getSetting('social_balance', 'equal'), collectionMode: getSetting('social_collection_mode', 'lean'), runBudget: getSetting('run_budget_usd', 0.10) })],
  ['POST', /^\/api\/settings$/, async (req, res) => {
    const b = await body(req);
    if (b.xCap != null) setSetting('x_monthly_cap', Math.max(0, Math.min(3e6, +b.xCap || 0)));
    if (b.youtubeRedirect != null) {
      const v = String(b.youtubeRedirect).trim();
      if (v) { const err = checkRedirect(v, PORT); if (err) return json(res, 400, { error: err }); setSetting('youtube_redirect_uri', v); } else setSetting('youtube_redirect_uri', null);
    }
    if (b.geoMinAbout != null) setSetting('geo_min_about', Math.max(1, Math.min(500, +b.geoMinAbout || 5)));
    if (b.apify && typeof b.apify === 'object') setApifyConfig(b.apify);
    if (['equal', 'reach'].includes(b.socialBalance)) setSetting('social_balance', b.socialBalance);
    if (['lean', 'deep'].includes(b.collectionMode)) setSetting('social_collection_mode', b.collectionMode);
    if ('runBudget' in b) setSetting('run_budget_usd', b.runBudget === null || b.runBudget === '' ? null : Math.max(0.01, +b.runBudget));
    if (b.crawlShares && typeof b.crawlShares === 'object') setSetting('crawl_shares', Object.fromEntries(CATEGORIES.map((c) => [c.id, Math.max(0, Math.min(100, +b.crawlShares[c.id] || 0)) / 100])));
    if (b.geoMinFrom != null) setSetting('geo_min_from', Math.max(20, Math.min(500, +b.geoMinFrom || 50)));
    if (b.name) { if (!CREDS.includes(b.name)) return json(res, 400, { error: 'Unknown setting' }); setSetting('cred:' + b.name, String(b.value || '').trim() || null); }
    json(res, 200, { ok: true });
  }],
  ['POST', /^\/api\/stories\/(\w+)\/social\/refresh$/, (req, res, [, id], url) => {
    if (!loadStory(id)) return json(res, 404, { error: 'Story not found' });
    if (toppingUp.has(id)) return json(res, 202, { ok: true, already: true });
    const only = url.searchParams.get('only'); topUpSocial(id, only ? only.split(',') : null).catch(() => {}); json(res, 202, { ok: true });
  }],
  ['POST', /^\/api\/stories\/(\w+)\/narratives$/, async (req, res, [, id]) => { if (!loadStory(id)) return json(res, 404, { error: 'Story not found' }); json(res, 200, { narratives: await mapNarratives(id, { force: true }) }); }],
  ['GET', /^\/api\/stories\/(\w+)\/social\/status$/, (req, res, [, id]) => json(res, 200, { collecting: toppingUp.has(id) })],
  ['POST', /^\/api\/settings\/test$/, async (req, res) => {
    const { name } = await body(req);
    try {
      let r;
      if (name === 'apify_token') return json(res, 200, await testApify());
      if (name === 'windsor_api_key') {
        forgetDiscovery(); const d = (await discoverWindsor({ force: true })).find((w) => w.id === 'main');
        if (!d) return json(res, 200, { ok: false, message: 'No key saved.' });
        if (d.error) return json(res, 200, { ok: false, message: d.error });
        const on = d.connectors.filter((c) => c.connected);
        return json(res, 200, { ok: true, message: `Authenticated. ${on.reduce((a, c) => a + c.accounts.length, 0)} accounts on ${on.length} connectors: ${on.map((c) => `${c.accounts.length} ${c.label}`).join(', ') || 'none yet'}. Pick them on the Connections page.` });
      }
      if (name === 'openrouter_key') r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + cred('openrouter_key') }, signal: AbortSignal.timeout(10000) });
      else if (name === 'anthropic_key') r = await fetch('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': cred('anthropic_key'), 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10000) });
      else if (name === 'youtube_api_key' || name === 'youtube_oauth') r = await ytFetch('https://www.googleapis.com/youtube/v3/videoCategories?part=snippet&regionCode=IN');
      else if (name === 'x_bearer_token') r = await fetch('https://api.x.com/2/usage/tweets', { headers: { Authorization: 'Bearer ' + cred('x_bearer_token') }, signal: AbortSignal.timeout(10000) });
      else if (name === 'bluesky_handle' || name === 'bluesky_app_password') {
        if (!cred('bluesky_handle') || !cred('bluesky_app_password')) return json(res, 200, { ok: false, message: 'Save both the Bluesky handle and the app password, then test.' });
        r = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: cred('bluesky_handle').replace(/^@/, ''), password: cred('bluesky_app_password') }), signal: AbortSignal.timeout(10000) });
        if (!r.ok) { const j = await r.json().catch(() => ({})); return json(res, 200, { ok: false, message: `Rejected: ${j.message || 'HTTP ' + r.status}. Use an app password, not your account password.` }); }
      }
      else return json(res, 200, { ok: null, message: 'No live test for this one; it is checked on the next collection.' });
      json(res, 200, { ok: r.ok, message: r.ok ? 'Authenticated.' : `Rejected (HTTP ${r.status}).` });
    } catch (e) { json(res, 200, { ok: false, message: e.message }); }
  }],
  ['GET', /^\/api\/costs$/, (req, res) => json(res, 200, { ledger: costSummary(30),
    totals: q("SELECT COUNT(*) runs, COALESCE(SUM(cost),0) cost, COALESCE(SUM(tokens_in),0) tin, COALESCE(SUM(tokens_out),0) tout FROM runs WHERE started > ?").get(now() - 30 * 86400e3),
    byKind: q("SELECT CASE WHEN kind LIKE 'lens:%' THEN 'lens' ELSE kind END k, COUNT(*) n, COALESCE(SUM(cost),0) cost, AVG(finished-started) ms FROM runs WHERE started > ? GROUP BY k").all(now() - 30 * 86400e3),
    recent: q('SELECT r.id, r.kind, r.started, r.finished, r.cost, r.model, s.title FROM runs r LEFT JOIN stories s ON s.id=r.story_id ORDER BY r.id DESC LIMIT 25').all(),
  })],
  ['GET', /^\/oauth\/youtube\/start$/, (req, res) => {
    try { res.writeHead(302, { Location: oauthStartUrl(PORT) }); res.end(); }
    catch (e) { res.writeHead(302, { Location: '/#/settings?yt=' + encodeURIComponent(e.message) }); res.end(); }
  }],
  ['GET', /^\/oauth\/youtube\/callback$/, async (req, res, m, url) => {
    let msg = 'connected';
    try { await oauthCallback(url.searchParams); } catch (e) { msg = e.message; }
    res.writeHead(302, { Location: '/#/settings?yt=' + encodeURIComponent(msg) }); res.end();
  }],
  // Connected accounts (lib/connect.js, lib/owned.js). Under /api/settings: these pages name the platforms and collectors.
  // The page's heartbeat: background work runs only while some tab has the app open (lib/presence.js).
  ['POST', /^\/api\/presence$/, async (req, res) => { const b = await body(req).catch(() => ({})); heartbeat(b.tab, { closing: !!b.closing }); json(res, 200, { live: isLive() }); }],
  ['GET', /^\/api\/presence$/, (req, res) => json(res, 200, presenceView())],
  ['GET', /^\/api\/settings\/connections$/, (req, res) => json(res, 200, connectionsView(PORT))],
  // Windsor.ai: every Windsor account (key) with the client accounts it holds, each with a brand guess and
  // whether it is already added here (and through which Windsor account).
  ['GET', /^\/api\/settings\/windsor$/, async (req, res, m, u) => {
    if (!workspaces().length) return json(res, 200, { ready: false, workspaces: [] });
    const d = await discoverWindsor({ force: u?.searchParams?.get('fresh') === '1' });
    const have = new Map(q("SELECT kind, account, id, brand, options FROM connections WHERE provider='windsor'").all().map((r) => [r.kind + '|' + r.account, r]));
    json(res, 200, { ready: true, workspaces: d.map((w) => ({ ...w, connectors: (w.connectors || []).map((c) => ({ ...c, accounts: c.accounts.map((a) => { const h = have.get(c.kind + '|' + a.id);
      return { ...a, guess: brandGuess(a.name), added: h ? { id: h.id, brand: h.brand, ws: JSON.parse(h.options || '{}').ws || 'main' } : null }; }) })) })) });
  }],
  ['POST', /^\/api\/settings\/windsor\/keys$/, async (req, res) => {
    const b = await body(req);
    try {
      const id = addWorkspace(b.label, b.key);
      const d = (await discoverWindsor({ force: true })).find((w) => w.id === id);
      // A key Windsor refuses is not kept.
      if (d?.code === 'unauthorized') { removeWorkspace(id); return json(res, 400, { error: 'Windsor did not accept that key; it was not saved.' }); }
      json(res, 200, { ok: true, id, accounts: (d?.connectors || []).reduce((a, c) => a + c.accounts.length, 0) });
    } catch (e) { json(res, 400, { error: e.message }); }
  }],
  ['PUT', /^\/api\/settings\/windsor\/keys\/(\w+)$/, async (req, res, [, id]) => { try { updateWorkspace(id, await body(req)); json(res, 200, { ok: true }); } catch (e) { json(res, 400, { error: e.message }); } }],
  ['DELETE', /^\/api\/settings\/windsor\/keys\/(\w+)$/, (req, res, [, id]) => {
    try { removeWorkspace(id); json(res, 200, { ok: true, using: q("SELECT COUNT(*) n FROM connections WHERE provider='windsor' AND json_extract(options,'$.ws')=?").get(id).n }); } catch (e) { json(res, 400, { error: e.message }); }
  }],
  ['POST', /^\/api\/settings\/windsor\/import$/, async (req, res) => {
    const { picks } = await body(req);
    if (!Array.isArray(picks) || !picks.length) return json(res, 400, { error: 'Tick at least one account.' });
    const ids = importWindsor(picks.filter((p) => WINDSOR[p.connector]));
    // Pages and reviews are read now; Search Console and GA4 wait for a scorecard's window.
    for (const id of ids) { const c = q('SELECT kind FROM connections WHERE id=?').get(id); if (!['gsc', 'ga4'].includes(c?.kind)) syncConnection(id).catch(() => {}); }
    json(res, 200, { ok: true, added: ids.length });
  }],
  ['GET', /^\/api\/connections\/brief$/, (req, res) => json(res, 200, { connections: q("SELECT id, kind, name, brand, status FROM connections WHERE status!='disconnected' ORDER BY brand, kind").all().map((c) => ({ ...c, kindName: KINDS[c.kind]?.name || c.kind })) }, req)],
  ['GET', /^\/oauth\/(meta|linkedin|x|google)\/start$/, (req, res, [, p], url) => {
    const o = Object.fromEntries(['messages', 'gbp', 'play'].map((k) => [k, url.searchParams.get(k) === '1']));
    try { res.writeHead(302, { Location: connectStart(p, PORT, o) }); res.end(); }
    catch (e) { res.writeHead(302, { Location: '/#/connections?c=' + encodeURIComponent(e.message) }); res.end(); }
  }],
  ['GET', /^\/oauth\/(meta|linkedin|x|google)\/callback$/, async (req, res, m, url) => connectCallback(res, url)],
  ['POST', /^\/api\/settings\/connections$/, async (req, res) => {
    const b = await body(req);
    try { const id = await addManual({ kind: b.kind, value: b.value, brand: String(b.brand || '').trim().slice(0, 120), options: b.options || {} }); json(res, 200, { id }); syncConnection(id).catch(() => {}); }
    catch (e) { json(res, 400, { error: e.message }); }
  }],
  ['PUT', /^\/api\/settings\/connections\/(\w+)$/, async (req, res, [, id]) => { try { updateConnection(id, await body(req)); json(res, 200, { ok: true }); } catch (e) { json(res, 404, { error: e.message }); } }],
  ['POST', /^\/api\/settings\/connections\/(\w+)\/sync$/, async (req, res, [, id]) => {
    try {
      const c = q('SELECT kind, account, brand, name, options FROM connections WHERE id=?').get(id);
      // Search Console and GA4 hold numbers, not items: a check reads the last 7 days for the brand label.
      if (c && ['gsc', 'ga4'].includes(c.kind)) {
        const fp = await firstParty({ [c.kind]: [{ account: c.account, ws: JSON.parse(c.options || '{}').ws }] }, { from: now() - 7 * 86400e3, to: now() }, [c.brand || c.name]);
        if (fp.notes.length) return json(res, 200, { error: fp.notes.join('; ') });
        return json(res, 200, { check: true, note: c.kind === 'gsc' ? `Last 7 days: ${fp.search.impressions.toLocaleString('en-IN')} searches for “${c.brand}” showed the site, ${fp.search.clicks.toLocaleString('en-IN')} clicks (${fp.search.brandShareOfClicks == null ? '–' : Math.round(100 * fp.search.brandShareOfClicks) + '%'} of all search clicks). Top: ${fp.search.queries.slice(0, 3).map((x) => x.query).join(', ') || 'none'}.`
          : `Last 7 days: ${fp.traffic.sessions.toLocaleString('en-IN')} sessions; top referrers ${fp.traffic.referrals.slice(0, 3).map((x) => x.source).join(', ') || 'none'}.` });
      }
      json(res, 200, await syncConnection(id));
    } catch (e) { json(res, 200, { error: e.message }); }
  }],
  ['DELETE', /^\/api\/settings\/connections\/(\w+)$/, (req, res, [, id]) => { removeConnection(id); json(res, 200, { ok: true }); }],
  ['DELETE', /^\/api\/settings\/grants\/(\w+)$/, (req, res, [, id]) => { disconnectGrant(id); json(res, 200, { ok: true }); }],
  ['POST', /^\/api\/settings\/connections\/redirect$/, async (req, res) => { const b = await body(req); try { setRedirect(b.provider, String(b.uri || '').trim()); json(res, 200, { ok: true }); } catch (e) { json(res, 400, { error: e.message }); } }],
  // App credentials can be checked before anyone signs in: Meta's app token, and an App Store Connect call.
  ['POST', /^\/api\/settings\/connections\/test$/, async (req, res) => {
    const { provider } = await body(req);
    try {
      if (provider === 'meta') { const r = await fetch(`https://graph.facebook.com/${GRAPH()}/${cred('meta_app_id')}?fields=name&access_token=${encodeURIComponent(cred('meta_app_id') + '|' + cred('meta_app_secret'))}`, { signal: AbortSignal.timeout(10000) }); const j = await r.json().catch(() => ({}));
        return json(res, 200, { ok: r.ok, message: r.ok ? `App “${j.name}” accepted its ID and secret.` : 'Rejected: ' + (j.error?.message || 'HTTP ' + r.status) }); }
      if (provider === 'apple') { const r = await fetch('https://api.appstoreconnect.apple.com/v1/apps?limit=200&fields[apps]=name,bundleId', { headers: { Authorization: 'Bearer ' + ascToken() }, signal: AbortSignal.timeout(15000) }); const j = await r.json().catch(() => ({}));
        return json(res, 200, { ok: r.ok, message: r.ok ? `Authenticated. Apps in this account: ${(j.data || []).map((a) => `${a.attributes.name} (${a.attributes.bundleId})`).join(', ') || 'none'}.` : 'Rejected: ' + (j.errors?.[0]?.detail || 'HTTP ' + r.status) }); }
      json(res, 200, { ok: null, message: `${PROVIDERS[provider]?.name || 'This platform'} is checked when you sign in.` });
    } catch (e) { json(res, 200, { ok: false, message: e.message }); }
  }],
  ['POST', /^\/api\/youtube\/disconnect$/, (req, res) => { ytDisconnect(); json(res, 200, { ok: true }); }],
  ['POST', /^\/api\/ingest$/, async (req, res) => { ingestCycle().then(invalidateFront); json(res, 202, { ok: true }); }],
];

async function connectCallback(res, url) {
  let msg;
  try { const r = await finishSignIn(url.searchParams); msg = `Connected ${r.added.length} account${r.added.length === 1 ? '' : 's'} from ${PROVIDERS[r.provider].name}. Collecting now.`; for (const id of r.added) syncConnection(id).catch(() => {}); }
  catch (e) { msg = e.message; }
  res.writeHead(302, { Location: '/#/connections?c=' + encodeURIComponent(msg) }); res.end();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    // A sign-in can come back on any path of this port (Google's redirect is registered without one).
    if (req.method === 'GET' && isConnectState(url.searchParams.get('state')) && (url.searchParams.get('code') || url.searchParams.get('error'))) return connectCallback(res, url);
    if (req.method === 'GET' && !url.pathname.startsWith('/oauth/youtube/callback') && isPendingState(url.searchParams.get('state')) && (url.searchParams.get('code') || url.searchParams.get('error'))) {
      let msg = 'connected';
      try { await oauthCallback(url.searchParams); } catch (e) { msg = e.message; }
      res.writeHead(302, { Location: '/#/settings?yt=' + encodeURIComponent(msg) }); return res.end();
    }
    for (const [method, re, fn] of routes) { const m = url.pathname.match(re); if (m && req.method === method) return await fn(req, res, m, url); }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'No such endpoint' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    return serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (e) {
    console.error(new Date().toISOString(), req.method, url.pathname, e);
    if (!res.headersSent) json(res, 500, { error: 'Something went wrong on our side: ' + e.message }); else res.end();
  }
});
server.requestTimeout = 120000;
server.listen(PORT, '127.0.0.1', () => console.log(`DigiMarks on http://localhost:${PORT} — ${REGISTER.length} sources in the register, model path ${hasLLM() ? 'on' : 'off (extractive mode)'}`));

// ---------- Recurring work. Every job below runs only while the app is open in a browser (lib/presence.js);
// with no tab open nothing is crawled, scraped, synced or rebuilt. Opening the app runs whatever fell due.
schedule('News crawl', ingestCycle, CRAWL_EVERY);
schedule('Connected accounts', syncDue, SYNC_EVERY, { delay: 60e3 });
// Delta refresh: tracked narratives rebuild every 30 minutes while live.
schedule('Tracked story rebuilds', async () => {
  for (const t of q('SELECT t.id, t.story_id, t.start_at, t.end_at, t.from_date, t.to_date, s.refreshed FROM tracked t JOIN stories s ON s.id=t.story_id').all().map((x) => ({ ...x, seeded: seededFor.get(x.id) }))) {
    // Rebuilt only while the tracking dates are running, and once more just after they end.
    const active = (!t.start_at || now() >= t.start_at) && (!t.end_at || t.refreshed < t.end_at + 60 * 60e3);
    if (active && now() - t.refreshed > 30 * 60e3 && !runs.has(t.story_id)) {
      const s = loadStory(t.story_id); const r = startStory(s.question, { tier: s.tier, mode: s.mode, reuse: false, window: t.from_date ? parseWindow(t.from_date, t.to_date, { future: true }) : null });
      q('UPDATE tracked SET story_id=? WHERE id=?').run(r.id, t.id);
    }
    // Once its story is built, a tracker's terms take in the story's entities, native-script terms and hashtags.
    else if (!t.seeded || t.seeded !== t.story_id) { const st = q('SELECT status FROM stories WHERE id=?').get(t.story_id); if (st?.status === 'ready') { reseedFromStory(t.id); seededFor.set(t.id, t.story_id); } }
  }
}, 5 * 60e3, { delay: 20e3 });
// Social pulse backfill: read the unscored posts of recent stories (tone, stance, emotion, comment type,
// off-topic), one story at a time, so older stories get the same pulse as new ones.
async function backfillPulse() {
  const rows = q(`SELECT s.id, s.question, s.title FROM stories s WHERE s.status='ready' AND s.refreshed > ? AND EXISTS
    (SELECT 1 FROM social_items i WHERE i.story_id=s.id AND COALESCE(i.scored,0)=0 AND COALESCE(i.relevant,1)=1 AND i.id NOT LIKE 'ytv:%') ORDER BY s.refreshed DESC LIMIT 25`).all(now() - 14 * 86400e3);
  for (const r of rows) { if (!isLive()) return; flagAutomated(r.id); await withCost({ story: r.id, stage: 'social reading' }, () => classifyStory(r.id, r.title || r.question)).catch(() => {}); invalidateInsightsIfChanged(r.id); }
}
schedule('Social reading backfill', backfillPulse, 15 * 60e3, { delay: 30e3 });
// Social top-up: a story whose conversation came back thin, or whose collection
// failed (YouTube throttling, a platform down), is collected again in the
// background, at most three stories per run and never twice within 45 minutes.
const toppingUp = new Set();
setSocialBusy((id) => toppingUp.has(id));
async function topUpSocial(only = null, platforms = null, opts = {}) {
  const rows = only ? [{ id: only }] : q("SELECT id FROM stories WHERE status='ready' AND refreshed > ? ORDER BY refreshed DESC LIMIT 40").all(now() - 3 * 86400e3);
  let done = 0;
  for (const { id } of rows) {
    if (!only && !isLive()) return; // the app was closed: background top-ups stop between stories
    if ((runs.has(id) && !runs.get(id).done) || toppingUp.has(id)) continue;
    const s = loadStory(id); if (!s?.plan) continue;
    // Accuracy drives collection: while the universe model is under 90% in its back-test,
    // collect the extra posts it says it needs, across every platform.
    let model = null; try { model = modelSocial(id); } catch {}
    const met = !!model?.ok && model.validation.met;
    const extra = met ? 0 : model?.ok ? Math.min(1500, model.validation.morePosts) : 200;
    const failed = new Set(q("SELECT platform FROM story_source_stats WHERE story_id=? AND zero_reason LIKE 'Collection failed%'").all(id).map((r) => r.platform));
    const last = q('SELECT MAX(last_collected) t FROM story_source_stats WHERE story_id=?').get(id).t || 0;
    if (!only && ((met && !failed.size) || now() - last < 20 * 60e3)) continue;
    // Paid platforms (Apify, X): an accuracy round is allowed a set number of times a day per story
    // (Settings → Apify → accuracy rounds); a failed paid platform is retried once a day.
    let plats = platforms;
    if (!plats && (!only || opts.afterBuild)) {
      const paid = ['instagram', 'facebook', 'reddit', 'x', 'google', 'quora'];
      const day = new Date().toISOString().slice(0, 10); const key = `boost:${id}:${day}`;
      // Paid platforms join a background round only once, right after a story is first built
      // (the ready hook); the periodic loop uses free platforms only. The button always runs in full.
      const used = getSetting(key, 0); const allowPaid = !!opts.afterBuild && !met && used < (s.plan?.depth ? depthOf(s.plan).rounds : apifyConfig().accuracyRounds);
      plats = platformStates({ mode: s.mode || 'base' }).map((p) => p.id).filter((p) => !paid.includes(p) || allowPaid);
      if (plats.some((p) => paid.includes(p))) setSetting(key, used + 1);
    }
    toppingUp.add(id);
    const stage = opts.afterBuild ? 'accuracy round after build' : only ? 'collect more (button)' : 'top-up (free platforms)';
    try { await withCost({ story: id, stage }, () => collectSocial(id, { ...s.plan, question: s.plan.question || s.question }, { tier: s.tier || 'T2', mode: s.mode || 'base', only: plats, extra })); invalidateInsightsIfChanged(id); invalidateFront(); }
    catch (e) { console.error('top-up', id, e.message); } finally { toppingUp.delete(id); }
    if (++done >= 3) break;
  }
}
// A story that has just been built starts its accuracy rounds at once.
// (Only while the app is open; a build that finished after the last tab closed gets its round on the next top-up.)
readyHooks.add((id) => setTimeout(() => { if (isLive()) topUpSocial(id, null, { afterBuild: true }).catch(() => {}); }, 5000));
schedule('YouTube feed refresh', refreshYouTubeFeeds, 60 * 60e3, { delay: 30e3 });
schedule('Social top-up', () => topUpSocial(), 15 * 60e3, { delay: 2 * 60e3 });
// Narrative desk watch: every tracked narrative is swept every ten minutes (lib/watch.js).
const seededFor = new Map();
schedule('Narrative desk sweeps', sweepAll, 2 * 60e3, { delay: 45e3 });
// Tracked brands: due collection rounds, one brand at a time (each round is a full scorecard build).
schedule('Tracked brands', trackedCycle, 10 * 60e3, { delay: 90e3 });
// The press archive: newly indexed reports matched to every watched subject, and new articles read once.
schedule('Press archive', async () => {
  scanNew();
  for (const w of watchedSubjects()) await readPress(w.key, whoLine(w, w.plan), { max: 60 }).catch(() => {});
}, 10 * 60e3, { delay: 2 * 60e3 });
process.on('unhandledRejection', (e) => console.error('unhandled', e));
