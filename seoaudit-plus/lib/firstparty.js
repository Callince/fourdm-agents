// More first-party and field data (plan v4 modules 2, 4, 12; upgrades 3, 6).
//
//   • Bing Webmaster Tools — real Bing clicks / impressions by query and by day
//     (a second first-party source; Bing's index also feeds AI search), plus
//     IndexNow submission for changed URLs.
//   • CrUX API — real-user Core Web Vitals (p75 LCP, INP, CLS) for the origin and
//     key URLs, read directly because PageSpeed Insights field data is being
//     phased out; PSI stays the lab source.
//   • Local SEO — local-pack visibility by city from stored DataForSEO results
//     pages; Google Business Profile performance once a GBP account is linked
//     in Windsor (reported as "not connected" until then — never estimated).
const db = require('../db');
const keys = require('./keys');
const C = require('./connectors');
const { request, cached } = require('./http');
const DAY = 864e5;

// ---- Bing Webmaster Tools ------------------------------------------------------------------
const BING = 'https://ssl.bing.com/webmaster/api.svc/json';
const msDate = s => { const m = /\/Date\((\d+)/.exec(String(s || '')); return m ? new Date(Number(m[1])).toISOString().slice(0, 10) : null; };
async function bingCall(method, params = {}) {
  const k = keys.get('bing_wmt_key'); if (!k) throw new Error('Bing Webmaster Tools key not set');
  const qs = new URLSearchParams({ apikey: k, ...params }).toString();
  return cached('bing', [method, params], DAY / 2, async () => {
    const r = await request(`${BING}/${method}?${qs}`, { timeoutMs: 60000, retries: 1 });
    if (r.status === 401 || r.status === 403) throw new Error('Bing Webmaster Tools refused the key');
    if (!r.json) throw new Error(`Bing Webmaster Tools: HTTP ${r.status}`);
    return r.json.d;
  });
}
async function bingSites() { return (await bingCall('GetUserSites')) || []; }
async function bingFor(domain) {
  const sites = await bingSites();
  const site = sites.find(s => C.hostOf(s.Url) === domain);
  if (!site) return { ok: false, error: `${domain} is not verified in this Bing Webmaster account` };
  const [queries, traffic] = await Promise.all([bingCall('GetQueryStats', { siteUrl: site.Url }), bingCall('GetRankAndTrafficStats', { siteUrl: site.Url })]);
  const daily = (traffic || []).map(d => ({ date: msDate(d.Date), clicks: d.Clicks, impressions: d.Impressions })).filter(d => d.date).sort((a, b) => a.date < b.date ? -1 : 1);
  const byQ = new Map();
  for (const q of queries || []) { const t = byQ.get(q.Query) || { query: q.Query, clicks: 0, impressions: 0, pos: [] }; t.clicks += q.Clicks || 0; t.impressions += q.Impressions || 0; if (q.AvgImpressionPosition > 0) t.pos.push(q.AvgImpressionPosition); byQ.set(q.Query, t); }
  const top = [...byQ.values()].map(t => ({ query: t.query, clicks: t.clicks, impressions: t.impressions, position: t.pos.length ? Math.round(t.pos.reduce((a, b) => a + b, 0) / t.pos.length * 10) / 10 : null })).sort((a, b) => b.clicks - a.clicks);
  return { ok: true, site: site.Url, daily, totals: { clicks: daily.reduce((a, d) => a + (d.clicks || 0), 0), impressions: daily.reduce((a, d) => a + (d.impressions || 0), 0), days: daily.length }, queries: top.slice(0, 500), source: 'Bing Webmaster Tools API (first-party)' };
}
// IndexNow: the key file must be hosted at the site (setting indexnow_key + indexnow_key_location).
async function indexNow(domain, urls) {
  const key = db.getSetting('indexnow_key'); if (!key) throw new Error('IndexNow key not set (host the key file on the site, then add it in Settings)');
  const r = await request('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: { host: domain, key, keyLocation: db.getSetting('indexnow_key_location') || `https://${domain}/${key}.txt`, urlList: urls.slice(0, 10000) }, timeoutMs: 30000, retries: 1 });
  return { status: r.status, accepted: r.status === 200 || r.status === 202, submitted: urls.length };
}

// ---- CrUX (real-user Core Web Vitals) ---------------------------------------------------------
const METRICS = ['largest_contentful_paint', 'interaction_to_next_paint', 'cumulative_layout_shift', 'first_contentful_paint', 'experimental_time_to_first_byte'];
const GOOD = { largest_contentful_paint: 2500, interaction_to_next_paint: 200, cumulative_layout_shift: 0.1, first_contentful_paint: 1800, experimental_time_to_first_byte: 800 };
async function crux(target, formFactor = 'PHONE') {
  const k = keys.get('psi_key'); if (!k) throw new Error('Google API key not set (the PageSpeed key works when the CrUX API is enabled on its project)');
  const body = /^https?:\/\/[^/]+\/.+/.test(target) ? { url: target, formFactor } : { origin: /^https?:\/\//.test(target) ? target.replace(/\/+$/, '') : `https://${target}`, formFactor };
  return cached('crux', [body], DAY, async () => {
    const r = await request(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${k}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, timeoutMs: 30000, retries: 1 });
    if (r.status === 404) return { ok: false, target, error: 'not enough real-user data in CrUX for this target' };
    if (r.status === 403) return { ok: false, target, error: 'CrUX API is not enabled for this Google API key' };
    const rec = (r.json || {}).record; if (!rec) return { ok: false, target, error: `CrUX: HTTP ${r.status}` };
    const m = {};
    for (const k2 of METRICS) { const x = rec.metrics[k2]; if (!x) continue; const p75 = Number(x.percentiles && x.percentiles.p75); m[k2] = { p75, good: p75 <= GOOD[k2], histogram: x.histogram }; }
    return { ok: true, target, formFactor, period: rec.collectionPeriod || (r.json || {}).collectionPeriod || null, metrics: m, source: 'CrUX API (real users, 28-day)' };
  });
}
async function cruxForProject(projectId) {
  const pr = db.getProject(projectId); const origin = `https://${C.hostOf(pr.url)}`;
  const run = db.listRuns(projectId).find(r => r.status === 'done');
  const urls = run ? db.db.prepare('SELECT url FROM pages WHERE run_id = ? AND indexable = 1 ORDER BY inlinks DESC LIMIT 8').all(run.id).map(r => r.url) : [];
  const out = { origin: { phone: await crux(origin, 'PHONE'), desktop: await crux(origin, 'DESKTOP') }, urls: [] };
  for (const u of urls) out.urls.push(await crux(u, 'PHONE'));
  return out;
}

// ---- Local SEO ---------------------------------------------------------------------------------
// Local-pack visibility by city, from the rankings the audit already fetched (stored SERPs).
function localPack(projectId) {
  const run = db.listRuns(projectId).find(r => r.status === 'done'); if (!run) return { ok: false, error: 'Run an audit first' };
  const rk = db.getStage(run.id, 'rankings') || {};
  const rows = [];
  const walk = (o, kw, city) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const x of o) walk(x, kw, city); return; }
    const k = o.keyword || kw, c = o.city || o.location_name || o.location || city;
    if ('in_local_pack' in o && k) rows.push({ keyword: k, city: c || 'national', in_local_pack: !!o.in_local_pack, position: o.position ?? null });
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, k, c);
  };
  walk(rk.cities || rk.byCity || rk.live || rk, null, null);
  const byCity = {};
  for (const r of rows) { const c = byCity[r.city] || (byCity[r.city] = { city: r.city, keywords: 0, in_pack: 0 }); c.keywords++; if (r.in_local_pack) c.in_pack++; }
  return { ok: true, run_id: run.id, cities: Object.values(byCity).map(c => ({ ...c, share: c.keywords ? Math.round(c.in_pack / c.keywords * 1000) / 10 : 0 })).sort((a, b) => b.keywords - a.keywords), rows: rows.slice(0, 2000), source: 'stored DataForSEO results pages (local pack element)' };
}
async function gbp() {
  // Through Windsor (the same route as Search Console and GA4). Until an account
  // is linked there, say so — never estimate Business Profile numbers.
  if (!keys.has('windsor_api_key')) return { ok: false, error: 'Windsor key not set' };
  return { ok: false, error: 'No Google Business Profile account is linked in Windsor yet. Link it at onboard.windsor.ai (data source: Google My Business); SEOAudit++ then reads performance, reviews and responses from it.' };
}

module.exports = { bingFor, bingSites, indexNow, crux, cruxForProject, localPack, gbp };
