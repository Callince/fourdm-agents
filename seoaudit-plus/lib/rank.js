// Rankings, Search Console, periods and SHARE OF VOICE — all computed in code.
//
// Periods. "single" = one date; "compare" = range A (earlier) vs range B (later).
// A period whose end is within 3 days of today is LIVE (fresh SERPs). A past
// period can only be measured from sources that recorded it at the time:
//   • DataForSEO historical SERPs  → every domain's position on a past date
//   • Ahrefs organic keywords at a date → each competitor's positions then
//   • Search Console (via Windsor) → the brand's own average position in range
//   • this app's own earlier runs  → anything it measured on that date
// Source precedence per (keyword, domain): SERP observation > Ahrefs-at-date >
// Search Console average > DataForSEO ranked (current only). The source is kept
// on every row so the dashboard can say how each number was obtained.
//
// SOV for a cluster = Σ volume × CTR(position) ÷ Σ volume × CTR(1), per domain.
// The CTR curve is FITTED to the brand's own Search Console data when there is
// enough of it, and otherwise an industry aggregate curve, labelled as such.
const C = require('./connectors');
const S = require('./serp');   // every results page: DataForSEO via probe/serp_dfs.py
const K = require('./keywords');
const probe = require('./probe');

const DEFAULT_CTR = [0.28, 0.157, 0.105, 0.077, 0.058, 0.045, 0.036, 0.03, 0.025, 0.022, 0.016, 0.014, 0.012, 0.011, 0.01, 0.009, 0.008, 0.007, 0.0065, 0.006];
// The audit date is the local calendar date (UTC would still say yesterday until 05:30 IST).
const today = () => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const daysAgo = d => Math.round((new Date(today()).getTime() - new Date(String(d).slice(0, 10)).getTime()) / 86400000);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const LIVE_DAYS = 14;
// Google finalises Search Console ~3 days late, so a period ending today has no data for its
// last days. Each period keeps its dates for everything measured live (crawl, rankings, speed,
// listings); its Search Console / GA4 window moves back by the same lag in BOTH periods, so the
// two stay equal in length and never overlap. A read of the last 3 days would understate them.
const GSC_LAG_DAYS = 3;
function withGscWindow(list) {
  const lag = Math.max(0, GSC_LAG_DAYS - Math.max(0, daysAgo(list[list.length - 1].to)));
  const shift = d => (lag ? new Date(new Date(d).getTime() - lag * 86400000).toISOString().slice(0, 10) : d);
  return list.map(p => ({ ...p, gscFrom: shift(p.from), gscTo: shift(p.to), gscLagDays: lag }));
}
// The day after the same date N months earlier; 31 Mar − 1 month clamps to 28/29 Feb first.
function monthsBefore(d, n) {
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 - n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(day, last)) + 86400000).toISOString().slice(0, 10);
}
function periods(run) {
  const p = run.period || {};
  if (run.mode === 'compare' && p.a && p.b) {
    const [A, B] = new Date(p.a.to) <= new Date(p.b.to) ? [p.a, p.b] : [p.b, p.a];
    return withGscWindow([
      // A period that ended within LIVE_DAYS is measured with live pages (rank
      // positions move little in two weeks; snapshots are ~2 months apart).
      { key: 'A', label: `${A.from} → ${A.to}`, from: A.from, to: A.to, live: daysAgo(A.to) <= LIVE_DAYS, endedDaysAgo: Math.round(daysAgo(A.to)) },
      { key: 'B', label: `${B.from} → ${B.to}`, from: B.from, to: B.to, live: daysAgo(B.to) <= LIVE_DAYS, endedDaysAgo: Math.round(daysAgo(B.to)) }
    ]);
  }
  const d = p.date || today();
  // Snapshot: the health on one date, studied over the N calendar months before it (1/3/6/9/12).
  // Older snapshot runs have no `months` and keep their 28-day window.
  const months = Number(p.months) || null;
  const from = months ? monthsBefore(d, months) : new Date(new Date(d).getTime() - 27 * 86400000).toISOString().slice(0, 10);
  return withGscWindow([{ key: 'B', label: months ? `${d} · last ${months} month${months > 1 ? 's' : ''}` : d, from, to: d, months, live: daysAgo(d) <= LIVE_DAYS, single: true, endedDaysAgo: Math.round(daysAgo(d)) }]);
}

/* ---- Search Console ------------------------------------------------------------ */
function fitCtr(queryRows) {
  const buckets = Array.from({ length: 20 }, () => ({ c: 0, i: 0 }));
  for (const q of queryRows) {
    const pos = Math.round(Number(q.position));
    if (pos >= 1 && pos <= 20 && q.impressions > 0) { buckets[pos - 1].c += Number(q.clicks) || 0; buckets[pos - 1].i += Number(q.impressions); }
  }
  const enough = buckets.slice(0, 10).filter(b => b.i >= 200).length >= 5;
  if (!enough) return { curve: DEFAULT_CTR, source: 'industry aggregate CTR curve (not enough Search Console data to fit the brand’s own)' };
  const curve = buckets.map((b, i) => {
    const own = b.i ? b.c / b.i : null;
    const w = Math.min(1, b.i / 2000);
    return own == null ? DEFAULT_CTR[i] : w * own + (1 - w) * DEFAULT_CTR[i];
  });
  for (let i = 1; i < 20; i++) curve[i] = Math.min(curve[i], curve[i - 1]);   // monotone
  return { curve, source: 'fitted to the brand’s own Search Console CTR by position (blended with the industry curve where samples are small)' };
}
const ctrAt = (curve, pos) => (pos == null || pos < 1 || pos > 20) ? 0 : (curve[Math.round(pos) - 1] || 0);

async function gscFor(project, accounts, per) {
  if (!accounts || !accounts.length) return null;
  const gFrom = per.gscFrom || per.from, gTo = per.gscTo || per.to;
  // One slow or failed call must not lose the rest (a timeout on the query × page rows of a long window).
  const safe = pr => Promise.resolve(pr).catch(e => ({ ok: false, error: e.message, rows: [] }));
  const [q, both, pages, daily] = await Promise.all([
    safe(C.gsc.range(accounts, gFrom, gTo, 'query')), safe(C.gsc.range(accounts, gFrom, gTo, 'both')),
    safe(C.gsc.range(accounts, gFrom, gTo, 'page')), safe(C.gsc.range(accounts, gFrom, gTo, 'date'))
  ]);
  // Fixed floors assume about 28 days: over 12 months "20 impressions" says nothing.
  const scale = Math.max(1, ((new Date(gTo) - new Date(gFrom)) / 86400000 + 1) / 28);
  if (!q.ok) return { ok: false, error: q.error || q.code };
  const agg = (rows, keyFn) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyFn(r); if (!k) continue;
      const a = m.get(k) || { clicks: 0, impressions: 0, posW: 0 };
      a.clicks += Number(r.clicks) || 0; a.impressions += Number(r.impressions) || 0; a.posW += (Number(r.position) || 0) * (Number(r.impressions) || 0);
      m.set(k, a);
    }
    return [...m.entries()].map(([k, a]) => ({ key: k, clicks: a.clicks, impressions: a.impressions, position: a.impressions ? Math.round(10 * a.posW / a.impressions) / 10 : null, ctr: a.impressions ? a.clicks / a.impressions : 0 }));
  };
  const queries = agg(q.rows, r => K.norm(r.query)).map(x => ({ query: x.key, ...x }));
  const pageRows = agg(pages.ok ? pages.rows : [], r => r.page).map(x => ({ url: x.key, ...x }));
  const fit = fitCtr(queries);
  const byPageQuery = {};
  const qp = new Map();
  for (const r of (both.ok ? both.rows : [])) {
    const k = require('./audits').strip(r.page);
    const cur = byPageQuery[k];
    if (!cur || r.impressions > cur.impressions) byPageQuery[k] = { query: K.norm(r.query), impressions: Number(r.impressions), position: Number(r.position) };
    const qk = K.norm(r.query);
    (qp.get(qk) || qp.set(qk, []).get(qk)).push({ url: r.page, impressions: Number(r.impressions) || 0, clicks: Number(r.clicks) || 0, position: Number(r.position) });
  }
  // Cannibalisation: 2+ pages each holding ≥15% of a query's impressions.
  const cannibal = [];
  for (const [kw, list] of qp) {
    const tot = list.reduce((s, x) => s + x.impressions, 0);
    if (tot < 50 * scale) continue;
    const big = list.filter(x => x.impressions / tot >= 0.15);
    if (big.length >= 2) cannibal.push({ keyword: kw, impressions: tot, urls: big.map(b => b.url), split: big.map(b => ({ url: b.url, share: Math.round(100 * b.impressions / tot), position: b.position })) });
  }
  // CTR below the curve's expectation for the page's position.
  const lowCtrPages = pageRows.filter(p => p.impressions >= 300 * scale && p.position && p.position <= 15)
    .map(p => ({ ...p, expected: ctrAt(fit.curve, p.position) }))
    .filter(p => p.expected && p.ctr < p.expected * 0.55)
    .map(p => ({ url: p.url, impressions: p.impressions, clicks: p.clicks, position: p.position, ctr: Math.round(p.ctr * 1000) / 10, expected_ctr: Math.round(p.expected * 1000) / 10, lost_clicks: Math.round(p.impressions * (p.expected - p.ctr)) }))
    .sort((a, b) => b.lost_clicks - a.lost_clicks).slice(0, 60);
  const totals = queries.reduce((s, x) => ({ clicks: s.clicks + x.clicks, impressions: s.impressions + x.impressions }), { clicks: 0, impressions: 0 });
  // Every query Windsor returns is kept (no 5,000 cap — Komaki has ~25,000).
  // The site's true totals come from the date rows; the gap is the traffic
  // Google anonymises (rare queries it never lists), reported, not hidden.
  const dailyRows = daily.ok ? daily.rows : [];
  const siteTotals = dailyRows.reduce((s, d) => ({ clicks: s.clicks + (Number(d.clicks) || 0), impressions: s.impressions + (Number(d.impressions) || 0) }), { clicks: 0, impressions: 0 });
  const coverage = siteTotals.clicks ? { queries: queries.length, clicks_pct: Math.round(1000 * totals.clicks / siteTotals.clicks) / 10, impressions_pct: siteTotals.impressions ? Math.round(1000 * totals.impressions / siteTotals.impressions) / 10 : null, site_clicks: siteTotals.clicks, site_impressions: siteTotals.impressions } : { queries: queries.length };
  // Normalise by the days that hold data: a 12-month window on a 4-month-old site, or past Google's
  // 16-month retention, must not be divided by 12 months.
  const dates = dailyRows.map(d => String(d.date).slice(0, 10)).filter(Boolean).sort();
  const dataFrom = dates.length && dates[0] > gFrom ? dates[0] : gFrom, dataTo = dates.length && dates[dates.length - 1] < gTo ? dates[dates.length - 1] : gTo;
  return {
    ok: true, period: per.key, from: dataFrom, to: dataTo, requested: { from: gFrom, to: gTo }, totals, siteTotals, coverage, queries: queries.sort((a, b) => b.impressions - a.impressions).slice(0, 100000),
    pages: pageRows.sort((a, b) => b.clicks - a.clicks).slice(0, 2000), daily: (daily.ok ? daily.rows : []).map(d => ({ date: d.date, clicks: d.clicks, impressions: d.impressions, position: d.position })),
    byPageQuery, cannibal: cannibal.sort((a, b) => b.impressions - a.impressions).slice(0, 80), lowCtrPages, ctrCurve: fit.curve, ctrCurveSource: fit.source
  };
}

/* ---- choosing what to track ------------------------------------------------------ */
function trackedSet(universe, cap) {
  // Share of voice is weighted by SEARCH VOLUME, so only keywords with a measured
  // Google Ads volume are tracked. (Search Console impressions are the brand's
  // own exposure, not market demand, and cannot weight a competitive share.)
  const anyMeasured = universe.rows.some(r => r.volume > 0);
  // Navigational searches (someone looking for one particular brand) are not
  // contestable demand, whatever brand they name.
  const rows = universe.rows.filter(r => !r.branded && !r.competitor_brand && !r.other_brand && !r.offcategory && !r.offtopic && r.tier === 1 && !/navigational/.test(r.intent || '') && r.keyword.length >= 4 && (anyMeasured ? r.volume > 0 : true));
  const must = rows.filter(r => r.classes.includes('seed') || r.classes.includes('primary'));
  const rest = rows.filter(r => !must.includes(r)).sort((a, b) => (a.tier - b.tier) || (K.weight(b) - K.weight(a)));
  return [...must, ...rest].slice(0, cap).map(r => r.keyword);
}

/* ---- SERPs --------------------------------------------------------------------- */
// Google localises results heavily: one country-level page per keyword is one
// city's view. Positions are therefore sampled in the market's largest cities
// and averaged, which is how Search Console measures the brand too.
const CITIES = {
  in: ['Mumbai,Maharashtra,India', 'New Delhi,Delhi,India', 'Bengaluru,Karnataka,India', 'Chennai,Tamil Nadu,India', 'Hyderabad,Telangana,India', 'Kolkata,West Bengal,India'],
  us: ['New York,New York,United States', 'Los Angeles,California,United States', 'Chicago,Illinois,United States', 'Houston,Texas,United States', 'Phoenix,Arizona,United States'],
  gb: ['London,England,United Kingdom', 'Manchester,England,United Kingdom', 'Birmingham,England,United Kingdom'],
  ae: ['Dubai,Dubai,United Arab Emirates', 'Abu Dhabi,Abu Dhabi,United Arab Emirates'],
  au: ['Sydney,New South Wales,Australia', 'Melbourne,Victoria,Australia', 'Brisbane,Queensland,Australia']
};
async function liveSerps(keywords, ctx, progress) {
  const out = {}, notes = [];
  const av = C.available();
  if (av.dfs) {
    const cities = (CITIES[ctx.iso2] || []).slice(0, ctx.serpCities || 6);
    const locs = cities.length ? cities : [''];
    const device = ctx.serpDevice === 'desktop' ? 'desktop' : 'mobile';
    progress(`Live Google ${device} results (top 20, DataForSEO via the Python SERP module) for ${keywords.length} keywords in ${cities.length ? cities.length + ' cities: ' + cities.map(c => c.split(',')[0]).join(', ') : 'the country'}…`);
    const jobs = [];
    for (const k of keywords) for (const l of locs) jobs.push({ keyword: k, device, depth: 20, ...(l ? { location_name: l } : {}) });
    let pages = [];
    try { pages = await S.live(jobs, { loc: ctx.loc, lang: ctx.lang, cancel: ctx.cancel, onLine: l => l.progress && progress(l.progress) }); }
    catch (e) { notes.push(`DataForSEO SERP: ${e.message}`); }
    // One retry for pages that failed (transient API errors), same request.
    const failed = jobs.filter((j, i) => !pages[i] || pages[i].error);
    if (failed.length && failed.length < jobs.length) {
      try { const again = await S.live(failed, { loc: ctx.loc, lang: ctx.lang, cancel: ctx.cancel }); failed.forEach((j, i) => { pages[jobs.indexOf(j)] = again[i]; }); } catch { /* keep the errors */ }
    }
    let errors = 0;
    jobs.forEach((j, i) => {
      const s2 = pages[i];
      if (!s2 || s2.error) { errors++; return; }
      const k = j.keyword, l = j.location_name || '';
      const o = out[k] || (out[k] = { keyword: k, organic: [], features: [], paa: [], related: [], byCity: {}, source: `dfs:serp(${device}, ${locs.length} ${cities.length ? 'cities' : 'country'})` });
      o.byCity[l ? l.split(',')[0] : 'country'] = s2.elements && s2.elements.length ? s2.elements : s2.organic;
      if (!o.organic.length) o.organic = s2.organic;      // first city's page = the representative page for clustering
      o.features = [...new Set([...o.features, ...s2.features])];
      o.paa = [...new Set([...o.paa, ...s2.paa])];
    });
    if (errors) notes.push(`DataForSEO SERP: ${errors} of ${jobs.length} results pages failed after a retry.`);
  }
  // Results pages are relied on from DataForSEO. Apify / Selenium are used only
  // when DataForSEO is not configured at all — never to patch its gaps.
  const missing = av.dfs ? [] : keywords.filter(k => !out[k]);
  if (missing.length && av.apify) {
    progress(`Google SERPs via Apify for ${missing.length} keywords…`);
    try { for (const s of (await C.apifySerp(missing.slice(0, 200), ctx.iso2, ctx.lang, 10, { pages: ctx.serpPages || 2, mobile: ctx.serpDevice !== 'desktop' })) || []) if (s.keyword) out[s.keyword] = s; } catch (e) { notes.push(`Apify SERP: ${e.message}`); }
  }
  const still = av.dfs ? [] : keywords.filter(k => !out[k]);
  if (still.length && ctx.allowSeleniumSerp) {
    const n = Math.min(still.length, ctx.seleniumSerpMax || 25);
    progress(`No SERP API answered — Selenium (Bing, human pace) for ${n} keywords; this is slow on purpose…`);
    const r = await probe.serp(still.slice(0, n), ctx.dir, { engine: ctx.seleniumEngine || 'bing', gl: ctx.iso2, hl: ctx.lang, max: n, cancel: ctx.cancel,
      onLine: l => l.progress && progress(`Selenium SERP ${l.progress}/${l.of}: ${l.keyword}`) });
    for (const s of r.serps || []) out[s.keyword] = s;
    if (r.status && (r.status.untrusted || []).length) notes.push(`Selenium SERP: ${r.status.untrusted.length} results pages were discarded as untrusted (${r.status.untrusted.slice(0, 3).map(u => `"${u.keyword}": ${u.why}`).join('; ')}).`);
    if (r.status && r.status.blocked) notes.push(`Selenium SERP stopped at "${r.status.blocked_at}" — the engine showed a challenge page. Remaining keywords use ranked-keyword data instead.`);
  }
  return { serps: out, notes };
}

async function historicalSerps(keywords, per, ctx, progress, { wide = false } = {}) {
  const out = {}, notes = [];
  if (!C.available().dfs) return { serps: out, notes: ['Historical SERPs need DataForSEO.'] };
  progress(`Historical SERPs ${per.label} for ${keywords.length} keywords (DataForSEO)…`);
  const queue = keywords.slice();
  // DataForSEO re-records a keyword's page only every ~2 months, so the
  // competitor trend searches a wider window (period ± 45 days) and takes the
  // snapshot nearest the period's middle; the date is reported per keyword.
  // A health-on-a-date audit wants the position ON that date, not in the middle of its study window.
  const mid = per.single ? new Date(per.to).getTime() : (new Date(per.from).getTime() + new Date(per.to).getTime()) / 2;
  const from = new Date(new Date(wide && !per.single ? per.from : per.to).getTime() - 45 * 86400000).toISOString().slice(0, 10);
  const until = wide ? new Date(Math.min(Date.now(), new Date(per.to).getTime() + 45 * 86400000)).toISOString().slice(0, 10) : per.to;
  let all = {};
  try { all = await S.historical(queue, { loc: ctx.loc, lang: ctx.lang, from, to: until, cancel: ctx.cancel, onLine: l => l.progress && progress(l.progress) }); }
  catch (e) { notes.push(`historical SERP: ${e.message}`); }
  for (const k of keywords) {
    {
      const snaps = Array.isArray(all[k]) ? all[k] : null;
      if (!snaps) { if (all[k] && all[k].error && notes.length < 3) notes.push(`historical SERP "${k}": ${all[k].error}`); continue; }
      {
        const best = wide
          ? (snaps || []).filter(s => s.date).sort((a, b) => Math.abs(new Date(a.date) - mid) - Math.abs(new Date(b.date) - mid))[0]
          // The snapshot nearest the end of the range, not after it.
          : (snaps || []).filter(s => s.date && s.date <= per.to).sort((a, b) => b.date.localeCompare(a.date))[0];
        if (best) out[k] = { ...best.serp, date: best.date };
      }
    }
  }
  return { serps: out, notes };
}

/* ---- the ranking table for one period --------------------------------------------- */
// Where domain d appears on a results page, counted the way Search Console
// counts it: the first result-bearing element it owns (organic, local pack, or
// products it sells in a product carousel), its on-page position, and the share
// of that element's clicks it can claim (all of an organic result; its fraction
// of the visible products in a carousel; a third of a 3-listing local pack).
let NAMES = {};
const sameDomain = (x, d) => x && (x === d || x.endsWith('.' + d));
function hitIn(elements, d) {
  const names = NAMES[d] || [];
  for (const e of elements || []) {
    if ((e.type === 'organic' || !e.type) && sameDomain(e.domain, d)) return { pos: e.pos, share: 1, type: 'organic', url: e.url };
    if (e.type === 'local_pack' && sameDomain(e.domain, d)) return { pos: e.pos, share: 1 / 3, type: 'local_pack', url: e.url };
    if (e.sellers && e.sellers.length && names.length) {
      // Whole words only: "ather" must not match "leather", "ola" not "motorola".
      const k = e.sellers.filter(sl => names.some(n => new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(sl))).length;
      if (k) return { pos: e.pos, share: k / e.sellers.length, type: e.type, products: `${k}/${e.sellers.length}` };
    }
  }
  return null;
}
function positionsFromSerps(serps, domains, curve, names) {
  if (names) NAMES = names;
  const rows = [];
  for (const [kw, s] of Object.entries(serps)) {
    // A snapshot with no city split is read with ALL its result blocks (product
    // carousels included), exactly as each city page is — organic-only here made
    // period A blind to carousel listings that period B counts.
    const cities = s.byCity && Object.keys(s.byCity).length ? s.byCity : { country: s.elements && s.elements.length ? s.elements : s.organic };
    const n = Object.keys(cities).length;
    for (const d of domains) {
      const hits = Object.entries(cities).map(([c, org]) => [c, hitIn(org, d)]).filter(([, h]) => h);
      const pos = hits.map(([, h]) => h.pos);
      rows.push({
        keyword: kw, domain: d,
        // Mean position where it ranks (top 20), how many sampled cities it ranks in,
        // and expected CTR averaged over ALL sampled cities (0 where absent).
        position: pos.length ? Math.round(10 * pos.reduce((a, b) => a + b, 0) / pos.length) / 10 : null,
        // A carousel slot is not an organic rank: strategy gains are measured from this one.
        organic_position: (() => { const os = Object.values(cities).map(org => (org || []).find(e => (e.type === 'organic' || !e.type) && sameDomain(e.domain, d))).filter(Boolean).map(e => e.pos); return os.length ? Math.round(10 * os.reduce((a, b) => a + b, 0) / os.length) / 10 : null; })(),
        presence: `${hits.length}/${n}`, ectr: curve ? Object.values(cities).reduce((sum, org) => { const h = hitIn(org, d); return sum + (h ? ctrAt(curve, h.pos) * h.share : 0); }, 0) / n : undefined,
        via: [...new Set(hits.map(([, h]) => h.type))].join('+'), products: (hits.find(([, h]) => h.products) || [])[1] ? hits.find(([, h]) => h.products)[1].products : undefined,
        url: (hits.find(([, h]) => h.url) || [, {}])[1].url || '', source: s.source + (s.date ? `@${s.date}` : ''),
        cities: n > 1 ? Object.fromEntries(Object.entries(cities).map(([c, org]) => { const h = hitIn(org, d); return [c, h ? h.pos : null]; })) : undefined
      });
    }
  }
  return rows;
}

async function rankingsFor(per, tracked, ctx, progress) {
  const domains = [ctx.domain, ...ctx.competitorDomains];
  const notes = [];
  const table = new Map();   // `${kw}|${domain}` → row
  const put = (r, rank) => {
    const k = `${r.keyword}|${r.domain}`;
    const cur = table.get(k);
    if (!cur || rank < cur._rank || (rank === cur._rank && cur.position == null && r.position != null)) table.set(k, { ...r, _rank: rank });
  };

  // 1. SERP observations.
  let serps = {};
  if (per.live) {
    const r = await liveSerps(tracked, ctx, progress); serps = r.serps; notes.push(...r.notes);
  } else {
    const kws = tracked.slice(0, ctx.historyCap || 80);
    const r = await historicalSerps(kws, per, ctx, progress); serps = r.serps; notes.push(...r.notes);
    // DataForSEO re-records a page only every ~2 months: a keyword with no
    // snapshot inside the period takes the one nearest the period's middle
    // (±45 days, the date kept in its source), so every domain is measured on it.
    const miss = kws.filter(k => !serps[k]);
    if (miss.length) {
      const w = await historicalSerps(miss, per, ctx, progress, { wide: true });
      Object.assign(serps, w.serps); notes.push(...w.notes);
      const n = Object.keys(w.serps).length;
      if (n) notes.push(`${per.label}: ${n} of ${miss.length} keywords had no Google snapshot inside the period — the snapshot nearest its middle (within 45 days) is used, for every domain.`);
    }
  }
  for (const r of positionsFromSerps(serps, domains, ctx.curve, ctx.names)) put(r, 1);
  // Our own history inside a past period (daily tracker / earlier runs, same
  // 6-city method) outranks third-party snapshots.
  if (!per.live) {
    try {
      const db = require('../db');
      const hFrom = per.single ? new Date(new Date(per.to).getTime() - 14 * 86400000).toISOString().slice(0, 10) : per.from;
      const hist = db.rankHistoryFor(ctx.iso2, tracked, hFrom, per.to, `${ctx.serpDevice || 'mobile'}-6city`).concat(db.rankHistoryFor(ctx.iso2, tracked, hFrom, per.to, `${ctx.serpDevice || 'mobile'}-country`));
      const by = new Map();
      for (const h of hist) { const k = `${h.keyword}|${h.domain}`; (by.get(k) || by.set(k, []).get(k)).push(h); }
      let n = 0;
      for (const [k, list] of by) {
        const [kw, d] = k.split('|'); if (!domains.includes(d)) continue;
        const ps = list.map(x => x.position).filter(x => x != null);
        put({ keyword: kw, domain: d, position: ps.length ? Math.round(10 * ps.reduce((a, b) => a + b, 0) / ps.length) / 10 : null, url: '', source: `own history (${new Set(list.map(x => x.day)).size} days)` }, 0.5);
        n++;
      }
      if (n) notes.push(`${per.label}: ${n} keyword×domain positions from our own rank history.`);
    } catch (e) { notes.push(`own history: ${e.message}`); }
  }

  // 2. Ahrefs organic keywords at the period's end date (each domain).
  const trackedSet = new Set(tracked);
  if (C.available().ahrefs) {
    for (const d of domains) {
      try {
        const rows = await C.ahrefs.organicKeywords(d, ctx.iso2, per.to, 1000);
        for (const x of rows || []) if (trackedSet.has(x.keyword)) put({ keyword: x.keyword, domain: d, position: x.position, url: x.url, source: `ahrefs@${per.to}` }, 2);
      } catch (e) { if (notes.length < 8) notes.push(`Ahrefs ${d}: ${e.message}`); }
    }
  }
  // 3. Search Console average position (brand only).
  const g = ctx.gsc && ctx.gsc[per.key];
  if (g && g.ok) for (const q of g.queries) if (trackedSet.has(q.query) && q.position) put({ keyword: q.query, domain: ctx.domain, position: q.position, url: '', source: `gsc avg ${per.from}→${per.to}` }, 3);
  // 4. (removed) Database positions are never used as a current position.
  // (DataForSEO's ranking database is not used as a current position: the live
  // pages above are the measurement; a domain absent from them is not in the top 20.)

  // Every tracked keyword gets a row per domain; absent = not in the top 30 (null).
  const rows = [];
  for (const kw of tracked) for (const d of domains) {
    const r = table.get(`${kw}|${d}`);
    rows.push(r ? { period: per.key, keyword: kw, domain: d, position: r.position, url: r.url, source: r.source, presence: r.presence, ectr: r.ectr, cities: r.cities, via: r.via, products: r.products } : { period: per.key, keyword: kw, domain: d, position: null, url: '', source: Object.keys(serps).includes(kw) ? 'not in top 20' : 'no data', ectr: Object.keys(serps).includes(kw) ? 0 : undefined });
  }
  const left = oneMethod(rows, ctx.domain);
  if (left) notes.push(`${per.label}: ${left} keywords have only the brand's Search Console average (no Google page measured the other domains) — left out of share of voice for every domain; the brand's own trend uses Search Console separately.`);
  const coverage = tracked.filter(k => serps[k]).length;
  return { rows, serps, notes, coverage: { serp: coverage, of: tracked.length } };
}
// One method per keyword: Search Console's average position exists for the
// brand only. Scored against competitors at zero it inflates the brand's share,
// so a keyword nobody else was measured on leaves the SOV for every domain
// (the average is kept on the row as gsc_position). Returns how many.
function oneMethod(rows, domain) {
  const measured = new Set(rows.filter(r => r.domain !== domain && !/^(no data|not measured)$/.test(r.source || '')).map(r => `${r.period}|${r.keyword}`));
  let n = 0;
  for (const r of rows) if (r.domain === domain && /^gsc/.test(r.source || '') && !measured.has(`${r.period}|${r.keyword}`)) {
    Object.assign(r, { gsc_position: r.position, position: null, ectr: undefined, url: '', source: 'no data' }); n++;
  }
  return n;
}

/* ---- SOV --------------------------------------------------------------------------- */
function sov(rankRows, universeRows, clusters, curve, domains) {
  const anyMeasured = universeRows.some(r => r.volume > 0);
  const vol = new Map(universeRows.map(r => [r.keyword, anyMeasured ? (r.volume || 0) : K.weight(r)]));
  const clusterOf = new Map(universeRows.map(r => [r.keyword, r.cluster]));
  const top = curve[0];
  const out = [];
  const periodsSeen = [...new Set(rankRows.map(r => r.period))];
  for (const per of periodsSeen) {
    const rows = rankRows.filter(r => r.period === per);
    const byCluster = new Map();
    for (const r of rows) {
      const c = clusterOf.get(r.keyword) || r.keyword;
      (byCluster.get(c) || byCluster.set(c, []).get(c)).push(r);
    }
    const all = [['__narrative__', rows], ...byCluster.entries()];
    // A domain with no observation at all in a period is UNMEASURED (null), not 0.
    const measured = new Set(rows.filter(r => !/^(no data|not measured)$/.test(r.source || '')).map(r => r.domain));
    for (const [c, list0] of all) {
      // A keyword nobody measured in this period ("no data") is not demand we can
      // attribute — it is left out of the denominator rather than counted as zero share.
      const measuredKw = new Set(list0.filter(r => !/^(no data|not measured)$/.test(r.source || '')).map(r => r.keyword));
      const list = list0.filter(r => measuredKw.has(r.keyword));
      const kws = [...new Set(list.map(r => r.keyword))];
      const demand = kws.reduce((s, k) => s + (vol.get(k) || 0), 0);
      if (!demand) continue;
      const est = {};
      for (const d of domains) est[d] = 0;
      for (const r of list) {
        const c = r.ectr != null ? r.ectr : (r.position != null ? ctrAt(curve, r.position) : 0);
        if (c) est[r.domain] = (est[r.domain] || 0) + (vol.get(r.keyword) || 0) * c;
      }
      const sumEst = domains.filter(d => measured.has(d)).reduce((s, d) => s + est[d], 0);
      for (const d of domains) out.push({
        period: per, cluster: c, domain: d, keywords: kws.length, demand,
        est_clicks: measured.has(d) ? Math.round(est[d]) : null,
        sov: measured.has(d) ? Math.round(10000 * est[d] / (demand * top)) / 100 : null,      // % of the maximum available
        share: measured.has(d) ? (sumEst ? Math.round(10000 * est[d] / sumEst) / 100 : 0) : null  // % among the measured set
      });
    }
  }
  return out;
}

// Keyword-level movement A → B for every domain.
function movement(rankRows, universeRows, domain) {
  const vol = new Map(universeRows.map(r => [r.keyword, K.weight(r)]));
  const A = new Map(rankRows.filter(r => r.period === 'A' && r.domain === domain).map(r => [r.keyword, r]));
  const B = rankRows.filter(r => r.period === 'B' && r.domain === domain);
  return B.map(b => {
    const a = A.get(b.keyword);
    const pa = a ? a.position : null, pb = b.position;
    let status = 'unchanged';
    if (pa == null && pb != null) status = 'new'; else if (pa != null && pb == null) status = 'lost';
    else if (pa != null && pb != null) status = pb < pa ? 'improved' : pb > pa ? 'declined' : 'unchanged';
    return { keyword: b.keyword, volume: vol.get(b.keyword) || 0, a: pa, b: pb, delta: pa != null && pb != null ? Math.round((pa - pb) * 10) / 10 : null, status, url: b.url };
  });
}

// The brand's own like-for-like trend from Search Console in both periods —
// used when the earlier period has no SERP snapshots to compare against.
function gscRows(per, tracked, g, domain) {
  if (!g || !g.ok) return [];
  const pos = new Map(g.queries.map(q => [q.query, q.position]));
  return tracked.map(k => ({ period: per, keyword: k, domain, position: pos.has(k) && pos.get(k) <= 20 ? pos.get(k) : null, url: '', source: pos.has(k) ? 'gsc avg' : 'gsc: no impressions' }));
}

/* The brand's ACTUAL share of searches, per period: Search Console clicks and
   impressions (normalised to a 30-day month) divided by Google Ads searches for
   the same months. Exact for the brand — no position model involved. */
function periodVolume(r, per) {
  const m = Array.isArray(r.monthly) ? r.monthly.filter(x => x.v != null) : [];
  if (!m.length) return { v: r.volume || 0, exact: false };
  const inRange = m.filter(x => { const d = `${x.y}-${String(x.m).padStart(2, '0')}`; return d >= per.from.slice(0, 7) && d <= per.to.slice(0, 7); });
  if (inRange.length) return { v: Math.round(inRange.reduce((s, x) => s + x.v, 0) / inRange.length), exact: true, months: inRange.length };
  const latest = [...m].sort((a, b) => (b.y - a.y) || (b.m - a.m))[0];
  return { v: latest.v, exact: false, note: `latest published month ${latest.y}-${String(latest.m).padStart(2, '0')}` };
}
function brandActual(keywords, universeRows, gsc, per) {
  if (!gsc || !gsc.ok) return null;
  const days = Math.max(1, (new Date(gsc.to || per.to) - new Date(gsc.from || per.from)) / 86400000 + 1);
  const q = new Map(gsc.queries.map(x => [x.query, x]));
  const by = new Map(universeRows.map(r => [r.keyword, r]));
  const byCluster = {};
  let searches = 0, clicks = 0, impr = 0, measured = 0, estMonths = 0;
  for (const k of keywords) {
    const r = by.get(k); if (!r || !(r.volume > 0)) continue;
    const pv = periodVolume(r, per); if (!pv.v) continue;
    measured++; if (!pv.exact) estMonths++;
    // The group's clicks = the representative's + every merged close variant's.
    const g = [k, ...(r.variants || [])].map(x => q.get(x)).filter(Boolean).reduce((a, x) => ({ clicks: a.clicks + x.clicks, impressions: a.impressions + x.impressions }), { clicks: 0, impressions: 0 });
    const c = g.clicks * 30 / days, im = g.impressions * 30 / days;
    searches += pv.v; clicks += c; impr += Math.min(im, pv.v);
    const cl = r.cluster || k;
    const b = byCluster[cl] || (byCluster[cl] = { cluster: cl, searches: 0, clicks: 0, impressions: 0, keywords: 0 });
    b.searches += pv.v; b.clicks += c; b.impressions += Math.min(im, pv.v); b.keywords++;
  }
  const pct = (a, b) => b ? Math.round(10000 * a / b) / 100 : null;
  return {
    period: per.key, keywords: measured, searches: Math.round(searches), clicks: Math.round(clicks), impressions: Math.round(impr),
    click_share: pct(clicks, searches), impression_share: pct(impr, searches), volume_months_estimated: estMonths,
    clusters: Object.values(byCluster).map(b => ({ ...b, searches: Math.round(b.searches), clicks: Math.round(b.clicks), impressions: Math.round(b.impressions), click_share: pct(b.clicks, b.searches), impression_share: pct(b.impressions, b.searches) })).sort((a, b) => b.searches - a.searches)
  };
}
// How well the SERP sample agrees with reality, measured on the brand itself.
function calibration(rankRows, gsc, domain) {
  if (!gsc || !gsc.ok) return null;
  const q = new Map(gsc.queries.map(x => [x.query, x]));
  const pairs = rankRows.filter(r => r.period === 'B' && r.domain === domain).map(r => ({ keyword: r.keyword, sampled: r.position, gsc: (q.get(r.keyword) || {}).position ?? null, presence: r.presence }))
    .filter(p => p.gsc != null);
  const both = pairs.filter(p => p.sampled != null);
  const diffs = both.map(p => Math.abs(p.sampled - p.gsc)).sort((a, b) => a - b);
  const gscTop10 = pairs.filter(p => p.gsc <= 10);
  return { keywords: pairs.length, both: both.length, median_abs_diff: diffs.length ? diffs[Math.floor(diffs.length / 2)] : null,
    gsc_top10: gscTop10.length, gsc_top10_missing_in_sample: gscTop10.filter(p => p.sampled == null).length, examples: pairs.slice(0, 25) };
}

// Competitors' change between the periods by ONE method on the SAME keywords:
// Google snapshots recorded by DataForSEO (country level, desktop) for each
// window; where no snapshot exists in the later window (they are taken every
// ~2 months), a live page fetched the SAME way (country level, desktop) stands in.
async function competitiveTrend(tracked, pers, ctx, universeRows, progress) {
  if (pers.length !== 2) return null;
  const domains = [ctx.domain, ...ctx.competitorDomains];
  const kws = tracked.slice(0, ctx.historyCap || 120);
  const db = require('../db');
  const dev = `${ctx.device || 'mobile'}-country`;
  // 1. OUR OWN history (daily tracker + every run's live checks): the same
  //    method in both periods, averaged over the days observed in each.
  const own = { A: {}, B: {} }, ownDays = { A: new Set(), B: new Set() };
  for (const [i, per] of pers.entries()) {
    const key = i === 0 ? 'A' : 'B';
    for (const r of db.rankHistoryFor(ctx.iso2, kws, per.from, per.to, dev)) {
      ownDays[key].add(r.day);
      const m = own[key][r.keyword] || (own[key][r.keyword] = {});
      (m[r.domain] || (m[r.domain] = [])).push(r);
    }
  }
  const ownBoth = kws.filter(k => own.A[k] && own.B[k]);
  // 2. For keywords without our own history in both periods: DataForSEO
  //    snapshots (A, wide window) vs a live page fetched the same way (B).
  const need = kws.filter(k => !ownBoth.includes(k));
  const ha = need.length && C.available().dfs ? await historicalSerps(need, pers[0], ctx, progress, { wide: true }) : { serps: {} };
  let hb = { serps: {} };
  if (need.length && C.available().dfs) {
    if (pers[1].live) {
      const needB = Object.keys(ha.serps);
      progress(`Like-for-like: ${needB.length} live country-level desktop pages to compare with the ${pers[0].label} snapshots…`);
      const pages = await S.live(needB.map(k => ({ keyword: k, device: 'desktop', depth: 20 })), { loc: ctx.loc, lang: ctx.lang, cancel: ctx.cancel }).catch(() => []);
      needB.forEach((k, i) => { const s2 = pages[i]; if (s2 && !s2.error) hb.serps[k] = { ...s2, date: new Date().toISOString().slice(0, 10), source: 'dfs:serp(desktop, country)' }; });
    } else hb = await historicalSerps(need, pers[1], ctx, progress, { wide: true });
  }
  const snapBoth = Object.keys(ha.serps).filter(k => hb.serps[k]);
  if (!ownBoth.length && !snapBoth.length) return { keywords: 0, of: tracked.length };
  // Each method computes its own SOV on its own keyword set (never mixed in one figure).
  const ownSov = per => {
    if (!ownBoth.length) return null;
    const rows = [];
    for (const k of ownBoth) for (const d of domains) {
      const obs = (own[per][k] || {})[d] || [];
      const ps = obs.map(o => o.position).filter(x => x != null);
      rows.push({ period: per, keyword: k, domain: d, position: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : null, source: obs.length ? 'own history' : 'no data' });
    }
    return Object.fromEntries(sov(rows, universeRows, [], ctx.curve, domains).filter(x => x.cluster === '__narrative__').map(x => [x.domain, x.sov]));
  };
  const top20 = s => ({ ...s, byCity: { country: (s.elements && s.elements.length ? s.elements : s.organic || []).filter(e => e.pos <= 20) } });
  let snap = null;
  if (snapBoth.length) {
    const rowsA = positionsFromSerps(Object.fromEntries(snapBoth.map(k => [k, top20(ha.serps[k])])), domains, ctx.curve, ctx.names).map(r => ({ ...r, period: 'A' }));
    const rowsB = positionsFromSerps(Object.fromEntries(snapBoth.map(k => [k, top20(hb.serps[k])])), domains, ctx.curve, ctx.names).map(r => ({ ...r, period: 'B' }));
    const sv = sov([...rowsA, ...rowsB], universeRows, [], ctx.curve, domains).filter(x => x.cluster === '__narrative__');
    const pick = p => Object.fromEntries(sv.filter(x => x.period === p).map(x => [x.domain, x.sov]));
    const dates = side => [...new Set(snapBoth.map(k => side.serps[k].date).filter(Boolean))].sort();
    snap = { keywords: snapBoth.length, A: pick('A'), B: pick('B'), datesA: dates(ha), datesB: dates(hb), method: `A: Google snapshots nearest the period middle (${dates(ha)[0] || ''} → ${dates(ha).slice(-1)[0] || ''}); B: ${pers[1].live ? 'live page fetched the same way' : 'snapshots'} — country level, desktop, top 20` };
  }
  // Per-keyword positions behind the trend (same method in A and B), so the
  // narrative view can say who gained or lost WHERE.
  const perKeyword = {};
  for (const k of ownBoth) {
    const avg = (per, d) => { const ps = ((own[per][k] || {})[d] || []).map(o => o.position).filter(x => x != null); return ps.length ? Math.round(10 * ps.reduce((a, b) => a + b, 0) / ps.length) / 10 : null; };
    perKeyword[k] = { method: 'own history', A: Object.fromEntries(domains.map(d => [d, avg('A', d)])), B: Object.fromEntries(domains.map(d => [d, avg('B', d)])) };
  }
  if (snapBoth.length) {
    const vis = s => (s.elements && s.elements.length ? s.elements : s.organic || []).filter(e => e.pos <= 20);
    for (const k of snapBoth) {
      if (perKeyword[k]) continue;
      const one = side => Object.fromEntries(domains.map(d => { const NAMES0 = ctx.names || {}; const r = positionsFromSerps({ [k]: { ...side.serps[k], byCity: { country: vis(side.serps[k]) } } }, [d], ctx.curve, NAMES0)[0]; return [d, r && r.position != null ? r.position : null]; }));
      perKeyword[k] = { method: 'snapshot vs same-method live', A: one(ha), B: one(hb) };
    }
  }
  const ownRes = ownBoth.length ? { keywords: ownBoth.length, A: ownSov('A'), B: ownSov('B'), daysA: ownDays.A.size, daysB: ownDays.B.size, method: `our own daily live checks (${dev}), averaged over ${ownDays.A.size} days in A and ${ownDays.B.size} days in B` } : null;
  // The headline comparison: our own history when it covers at least as many keywords, else snapshots.
  const main = ownRes && (!snap || ownRes.keywords >= snap.keywords) ? ownRes : snap;
  return { keywords: main.keywords, of: tracked.length, A: main.A, B: main.B, datesA: main.datesA || [], datesB: main.datesB || [], bMethod: main === ownRes ? 'own history' : (pers[1].live ? 'live page, same method' : 'Google snapshot'),
    method: main.method, own: ownRes, snapshots: snap, coverage: { own: ownBoth.length, snapshots: snapBoth.length, tracked: tracked.length }, perKeyword };
}

// Who really holds the demand on the tracked keywords: every site in the fetched results, not
// only the named competitors (a chosen set can look beaten while marketplaces own the page).
function marketLeaders(serps, universeRows, curve, ownDomains = [], limit = 12) {
  const vol = new Map(universeRows.map(r => [r.keyword, K.weight(r) || 0]));
  const by = new Map(); let demand = 0;
  for (const [kw, s] of Object.entries(serps || {})) {
    if (kw.startsWith('__') || !s) continue;
    const v = vol.get(kw) || 0; if (!v) continue;
    const pages = s.byCity && Object.keys(s.byCity).length ? Object.values(s.byCity) : [s.organic || []];
    demand += v;
    for (const els of pages) {
      const best = new Map();
      for (const e of els || []) {
        if ((e.type || 'organic') !== 'organic' || !e.domain) continue;
        const pos = Number(e.pos); if (!(pos >= 1 && pos <= 20)) continue;
        const h = String(e.domain).replace(/^www\./, '');
        if (!best.has(h) || pos < best.get(h)) best.set(h, pos);
      }
      for (const [h, pos] of best) {
        const a = by.get(h) || { domain: h, value: 0, keywords: new Set() };
        a.value += v * ctrAt(curve, pos) / pages.length; a.keywords.add(kw); by.set(h, a);
      }
    }
  }
  if (!demand) return null;
  const own = new Set(ownDomains);
  const isOwn = h => [...own].some(d => h === d || h.endsWith(`.${d}`));
  const all = [...by.values()].map(a => ({ domain: a.domain, sov: Math.round(a.value / demand * 10000) / 100, keywords: a.keywords.size, named: isOwn(a.domain) })).sort((a, b) => b.sov - a.sov);
  const named = all.filter(a => a.named && !all.slice(0, limit).includes(a));
  return { leaders: [...all.slice(0, limit), ...named.slice(0, 8)], keywords: Object.keys(serps).filter(k => !k.startsWith('__')).length, source: 'every organic result in the fetched Google pages (top 20, same curve)' };
}

module.exports = { monthsBefore, marketLeaders, GSC_LAG_DAYS, today, __test: { positions: positionsFromSerps, oneMethod }, competitiveTrend, CITIES, brandActual, calibration, periodVolume, gscRows, periods, gscFor, fitCtr, ctrAt, trackedSet, rankingsFor, sov, movement, DEFAULT_CTR, liveSerps };
