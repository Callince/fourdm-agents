// KEYWORD PORTFOLIO — six views of the brand's keywords, all computed in code:
//   1. ranked       every keyword the brand ranks for, live Google position
//                   (probe/rankcheck.py), clustered into narratives, with each
//                   keyword's share of the brand's search traffic
//   2. opportunities quick wins: striking-distance + competitor-gap keywords,
//                   their SOV / traffic impact and how to optimise each
//   3. problems     keywords whose ranking is erratic, the evidenced cause and
//                   the fix, with the impact of stabilising them
//   4. competitors  non-branded keywords competitors dominate, per competitor
//   5. narratives   the category's demand in narrative buckets, SOV per brand,
//                   short-term vs long-term bets and their growth potential
//   6. local        city / near-me demand: strengths, gaps and an action plan
const fs = require('fs');
const path = require('path');
const C = require('./connectors');
const K = require('./keywords');
const R = require('./rank');
const probe = require('./probe');
const keys = require('./keys');

/* ---- live Google positions via the Python headless checker --------------------- */
async function liveRanks(keywords, { domain, names, competitors, competitorNames = {}, loc, iso2, lang = 'en', device = 'mobile', depth = 20, engine = 'auto', seleniumMax = 8, dir, onLine, cancel }) {
  fs.mkdirSync(dir, { recursive: true });
  const input = path.join(dir, 'rankcheck-in.json'), out = path.join(dir, 'rankcheck-out.json');
  fs.writeFileSync(input, JSON.stringify({ keywords, domain, brand_names: names, competitors, gl: iso2, hl: lang, location_code: loc, device, depth, engine, selenium_max: seleniumMax, workers: 30, competitor_names: competitorNames, cache: path.join(require('../db').DATA_DIR, 'serpcache.json'), ttl_h: 3 }));
  const c = keys.dfsCreds();
  const env = c ? { DFS_LOGIN: c.login, DFS_PASSWORD: c.password } : {};
  const r = await probe.run('rankcheck.py', ['--input', input, '--out', out], { timeoutMs: 25 * 60e3, onLine, cancel, env });
  let res = null; try { res = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* failed */ }
  if (!res) throw new Error(`live rank check failed: ${(r.stderr || '').split('\n').filter(Boolean).slice(-2).join(' | ')}`);
  return res;
}


/* ---- helpers --------------------------------------------------------------------- */
const fmtN = n => n == null ? '—' : Math.round(n).toLocaleString('en-IN');
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const r2 = x => x == null ? null : Math.round(x * 100) / 100;
const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const i = (s.length - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const sd = a => { if (a.length < 2) return 0; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
const strip = u => String(u || '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();
const AGG = /bikedekho|bikewale|zigwheels|carwale|cardekho|autocarindia|91wheels|rushlane|gaadiwaadi|team-bhp|youtube|wikipedia|amazon\.|flipkart|indiamart|justdial|quora|reddit|smartprix|outdoors91|evindia|autox|droom|olx|times|hindustan|ndtv|news18|livemint|economictimes|financialexpress|moneycontrol|bajajfinserv|policybazaar|acko|digit/i;
const LOCAL_RE = /\b(near me|nearby|showroom|showrooms|dealer|dealers|dealership|store|stores|outlet|service cent(er|re))\b/;
const urlType = u => { const s = String(u || '').toLowerCase(); return /\/(blog|news|article|guide|post)s?\//.test(s) ? 'article' : /\/(product|products|p)\//.test(s) ? 'product' : /\/(compare|comparison|vs)\b/.test(s) ? 'comparison' : /^https?:\/\/[^/]+\/?$/.test(s) ? 'home' : 'category'; };

/* ---- narrative buckets ------------------------------------------------------------- */
// A keyword's narrative = the first bucket whose signal phrase it contains.
// The model proposes buckets from the real keywords; code keeps only those
// whose signals actually match keywords, and generic buckets fill in.
const DEFAULT_BUCKETS = [
  { name: 'Price & offers', signals: ['price', 'prices', 'cost', 'under', 'below', 'lakh', 'emi', 'cheap', 'cheapest', 'affordable', 'budget', 'offer', 'offers', 'discount', 'on road', 'low price'] },
  { name: 'Best & comparisons', signals: ['best', 'top', ' vs ', 'compare', 'comparison', 'review', 'reviews', 'rating', 'which'] },
  { name: 'Specs & performance', signals: ['range', 'battery', 'speed', 'km', 'charging', 'mileage', 'specs', 'specification', 'features', 'motor', 'power', 'kw', 'watt'] },
  { name: 'Where to buy (local)', signals: ['near me', 'showroom', 'dealer', 'dealership', 'store', 'shop', 'buy', 'online', 'booking'] },
  { name: 'Questions & guides', signals: ['how', 'what', 'why', 'is ', 'can ', 'guide', 'tips', 'meaning'] }
];
function makeBucketer(buckets, iso2) {
  const norm = s => ` ${String(s).toLowerCase().trim()} `;
  const list = buckets.map(b => ({ ...b, sig: b.signals.map(x => norm(x).replace(/\s+/g, ' ')) }));
  // City keywords go to the project's own local bucket when it has one.
  const localName = (buckets.find(b => /local|near|where|dealer|showroom|availability/i.test(b.name)) || {}).name || 'Where to buy (local)';
  return (kw, row = {}) => {
    if (row.offtopic || row.unrelated) return 'Off-topic';
    if (row.branded) return 'Your brand';
    if (row.competitor_brand || row.other_brand) return 'Competitor & other brands';
    const k = norm(kw);
    for (const b of list) if (b.sig.some(sg => k.includes(sg))) return b.name;
    if (K.hasPlace(kw, iso2)) return localName;
    return 'Core category';
  };
}
async function defineBuckets(sample, project, notes) {
  // The project's narratives are decided once and remembered, so every run (and
  // every period comparison) uses the same buckets with the same names.
  const db = require('../db');
  const key = `nb|${String(project.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${K.norm(project.category || '')}`;
  // Names a person would use: no "… signals"/"… intent" filler, sentence case.
  const tidy = list => list.map(b => ({ ...b, name: String(b.name).replace(/\s+(signals?|intent|queries|keywords|terms)$/i, '').replace(/^./, c => c.toUpperCase()).trim() || b.name }));
  const saved = db.getLabels([key])[key];
  if (saved && Array.isArray(saved.buckets) && saved.buckets.length >= 4) {
    const clean = tidy(saved.buckets);
    if (JSON.stringify(clean) !== JSON.stringify(saved.buckets)) db.setLabels({ [key]: { ...saved, buckets: clean } });
    notes.push(`Narrative buckets: the project's saved set (${clean.length}, defined ${saved.at || 'earlier'}).`); return clean;
  }
  const got0 = await proposeBuckets(sample, project, notes);
  const got = got0 === DEFAULT_BUCKETS ? got0 : tidy(got0);
  if (got !== DEFAULT_BUCKETS) db.setLabels({ [key]: { buckets: got, at: new Date().toISOString().slice(0, 10) } });
  return got;
}
async function proposeBuckets(sample, project, notes) {
  if (!C.available().ai) return DEFAULT_BUCKETS;
  try {
    const llm = require('./llm'), models = require('./models');
    const r = await llm.runAgent('keywords', models.assignment().strategy || models.assignment().keywords,
      'You group search keywords into the NARRATIVES a category is searched by. JSON only.',
      `Category: ${project.category}. Market: ${project.geo || ''}.\nKeywords (most searched first):\n${sample.slice(0, 350).join('\n')}\n\n` +
      'Return {"buckets":[{"name":"2-4 words","signals":["words or short phrases that mark this narrative"],"why":"one line"}]} with 6-10 buckets, most specific first. ' +
      'Signals are matched as whole words inside each keyword, so use words that really appear in the keywords above. Do not make buckets for brand names, cities (a local bucket is added automatically) or the bare category term.',
      { maxTokens: 2500, effort: 'low', timeoutMs: 90000, temperature: 0 });
    const got = ((r.data || {}).buckets || []).map(b => ({ name: String(b.name || '').slice(0, 40), why: String(b.why || '').slice(0, 140), signals: (b.signals || []).map(x => String(x).toLowerCase().trim()).filter(x => x.length >= 2).slice(0, 25) }))
      .filter(b => b.name && b.signals.length);
    // keep a bucket only if its signals match at least 3 real keywords
    const keep = got.filter(b => sample.filter(k => b.signals.some(sg => ` ${k} `.includes(` ${sg} `))).length >= 3).slice(0, 10);
    if (keep.length >= 4) {
      if (!keep.some(b => /local|near|where|buy|dealer|showroom/i.test(b.name))) keep.push(DEFAULT_BUCKETS[3]);
      return keep;
    }
    notes.push('Narrative buckets: the model\'s proposal did not match enough real keywords — generic buckets used.');
  } catch (e) { notes.push(`Narrative buckets: ${e.message} — generic buckets used.`); }
  return DEFAULT_BUCKETS;
}

/* ---- Search Console daily positions per query ------------------------------------ */
async function dailySeries(accounts, per) {
  // Erratic-ranking rules read recent behaviour: the last 28 days, whatever the study window. A year
  // of keyword × day rows would flag seasonal and steadily improving keywords, and cost 1M+ rows.
  const to = per.gscTo || per.to, floor = new Date(new Date(to).getTime() - 27 * 864e5).toISOString().slice(0, 10), base = per.gscFrom || per.from;
  let r; try { r = await C.gsc.range(accounts, base > floor ? base : floor, to, 'querydate'); } catch (e) { return { ok: false, error: e.message }; }
  if (!r.ok) return { ok: false, error: r.error || r.code };
  const m = new Map();
  for (const x of r.rows) {
    const k = K.norm(x.query); if (!k) continue;
    const s = m.get(k) || m.set(k, new Map()).get(k);
    const d = String(x.date).slice(0, 10);
    const cur = s.get(d) || { imp: 0, clicks: 0, pw: 0 };
    const imp = Number(x.impressions) || 0;
    cur.imp += imp; cur.clicks += Number(x.clicks) || 0; cur.pw += (Number(x.position) || 0) * imp;
    s.set(d, cur);
  }
  return { ok: true, series: m };
}

/* ---- the portfolio ------------------------------------------------------------------ */
async function build(input, progress = () => {}) {
  const { project, domain, competitors, names, compNames = {}, curve, loc, iso2, lang, universe, ranked = {}, gsc = {}, ranking, findings = [], pages = [], links, intel = [], pers, gscAccounts, dir, cancel, liveCap = 1200, device = 'mobile', seleniumMax = 0 } = input;
  const notes = [];
  const ctr = p => p == null ? 0 : R.ctrAt(curve, p);
  const CTR1 = ctr(1);
  const uRows = universe.rows || [];
  const uBy = new Map();
  for (const r of uRows) { uBy.set(r.keyword, r); for (const v of r.variants || []) if (!uBy.has(v)) uBy.set(v, { ...r, keyword: v, variant_of: r.keyword }); }
  const brandRanked = new Map((ranked[domain] || []).map(r => [K.norm(r.keyword), r]));
  const compRanked = Object.fromEntries(competitors.map(d => [d, new Map((ranked[d] || []).map(r => [K.norm(r.keyword), r]))]));
  const gB = gsc.B && gsc.B.ok ? gsc.B : (gsc.A && gsc.A.ok ? gsc.A : null);
  const gA = gsc.A && gsc.A.ok && gsc.B && gsc.B.ok ? gsc.A : null;
  const gBq = new Map(((gB || {}).queries || []).map(x => [x.query, x]));
  const gAq = new Map(((gA || {}).queries || []).map(x => [x.query, x]));
  // Same brand test as the universe, for keywords outside it too ("jawa bike" is a brand search for
  // Jawa Yezdi Motorcycles, whatever else the company's full name says).
  const brandName = K.distinctiveName(project.brand || '', { domain, category: project.category, seeds: universe.seeds || [], rows: uRows });
  const brandLabel = String(domain).split('.')[0];
  const isBrand = kw => { const t = K.tokens(kw); if (kw.replace(/ /g, '').includes(brandLabel)) return true; if (!brandName.words.length) return false; return brandName.strict ? brandName.words.every(w => t.includes(w)) : brandName.words.some(w => w.length >= 4 && t.includes(w)); };
  const rowOf = kw => uBy.get(kw) || { keyword: kw, branded: isBrand(kw), unrelated: !isBrand(kw) && !K.tokens(kw).some(t => core.has(t)) };
  const volOf = kw => { const u = uBy.get(kw); if (u && u.volume != null) return u.volume; const b = brandRanked.get(kw); if (b && b.volume != null) return b.volume; for (const d of competitors) { const c = compRanked[d].get(kw); if (c && c.volume != null) return c.volume; } return null; };
  const kdOf = kw => { const u = uBy.get(kw); if (u && u.kd != null) return u.kd; const b = brandRanked.get(kw) || competitors.map(d => compRanked[d].get(kw)).find(Boolean); return b ? b.kd ?? null : null; };
  const relevant = r => r && !r.branded && !r.competitor_brand && !r.other_brand && !r.offcategory && !r.offtopic && !/navigational/.test(r.intent || '') && (r.tier === 1 || r.tier === 2);
  // Topical words of the category + narrative: a keyword with none of them (and
  // no universe row) is off-topic ("hindi", "photo") — kept visible, never analysed.
  const core = new Set([project.category, ...(universe.seeds || [])].flatMap(x => K.tokens(x)).filter(t => !K.GENERIC.has(t) && t.length > 1));
  const onTopic = kw => { const r = uBy.get(kw); if (r) return !r.offtopic; return isBrand(kw) || K.tokens(kw).some(t => core.has(t)); };
  // Close variants: Google Ads gives a group of near-identical searches ONE
  // figure; every member of the group maps to the universe's representative
  // (or, outside the universe, to the shortest wording with the same
  // volume + 12-month series or the same words) so demand is never counted twice.
  const seriesOf = kw => { const r = uBy.get(kw) || brandRanked.get(kw) || competitors.map(d => compRanked[d].get(kw)).find(Boolean); return r && Array.isArray(r.monthly) && r.monthly.length >= 12 ? [...r.monthly].sort((a, b) => (a.y - b.y) || (a.m - b.m)).slice(-12).map(m => m.v).join(',') + '|' + r.volume : null; };
  const wordsKey = kw => [...new Set(K.tokens(kw).filter(t => !['e', 'and', 'with', 'for', 'in'].includes(t)))].sort().join(' ') + '|' + (volOf(kw) ?? 'x');
  const repBySig = new Map(), repByWords = new Map();
  for (const r of uRows) { if (r.variant_of) continue; const sg = seriesOf(r.keyword); if (sg && !repBySig.has(sg)) repBySig.set(sg, r.keyword); const wk = wordsKey(r.keyword); if (!repByWords.has(wk)) repByWords.set(wk, r.keyword); }
  const canonOf = kw => {
    const u = uBy.get(kw); if (u && u.variant_of) return u.variant_of; if (u) return kw;
    const sg = seriesOf(kw); if (sg && repBySig.has(sg)) { const rp = repBySig.get(sg); if (K.tokens(rp).some(t => K.tokens(kw).includes(t))) return rp; }
    const wk = wordsKey(kw); if (repByWords.has(wk)) return repByWords.get(wk);
    if (sg) { repBySig.set(sg, kw); } repByWords.set(wk, kw); return kw;
  };

  // Click calibration (same as the strategy): real Search Console clicks on the
  // tracked keywords ÷ the model's clicks for the brand on the same keywords.
  const narrB = (ranking.sovRows || []).find(x => x.period === 'B' && x.domain === domain && x.cluster === '__narrative__');
  const bB = (ranking.brandActual || {}).B || (ranking.brandActual || {}).A;
  // Without Search Console the third-party estimate anchors them; with neither they stay modelled and are labelled so.
  const calib = bB && bB.clicks > 0 && narrB && narrB.est_clicks > 0 ? Math.min(1, bB.clicks / narrB.est_clicks) : (input.organicEtv > 0 && narrB && narrB.est_clicks > 0 ? Math.min(1, input.organicEtv / narrB.est_clicks) : 1);
  const tracked = ranking.tracked || [];
  const D = tracked.reduce((s, k) => s + (volOf(k) || 0) * CTR1, 0) || 1;           // SOV denominator (narrative market)
  const sovPts = (vol, dctr) => r2(100 * (vol || 0) * dctr / D);
  const clicks = (vol, c) => Math.round((vol || 0) * c * calib);

  // Search Console query → pages (each period): the ranking URL where live Google shows none.
  const perB0 = pers[pers.length - 1], perA0 = pers.length === 2 ? pers[0] : null;
  const [bothB, bothA] = gscAccounts && gscAccounts.length ? await Promise.all([C.gsc.range(gscAccounts, perB0.gscFrom || perB0.from, perB0.gscTo || perB0.to, 'both').catch(() => null), perA0 ? C.gsc.range(gscAccounts, perA0.gscFrom || perA0.from, perA0.gscTo || perA0.to, 'both').catch(() => null) : null]) : [null, null];
  const topPage = rows => { const m = new Map(); for (const x of (rows && rows.ok ? rows.rows : [])) { const k = K.norm(x.query); const c = m.get(k) || m.set(k, []).get(k); c.push({ url: x.page, imp: Number(x.impressions) || 0, pos: Number(x.position) }); } for (const [, l] of m) l.sort((a, b) => b.imp - a.imp); return m; };
  const pagesB = topPage(bothB), pagesA = topPage(bothA);

  /* 0. exact coverage: every domain's position on the market's relevant keywords ------------- */
  // A domain's top-N by volume misses keywords that matter here but are small for it (Havells had one
  // relevant row in its 1,000), so each domain is also asked for exactly these keywords.
  const marketKw = uRows.filter(r => relevant(r) && (r.volume || 0) > 0).sort((a, b) => b.volume - a.volume).slice(0, 1000).map(r => r.keyword);
  if (C.available().dfs && marketKw.length) {
    progress(`Asking DataForSEO where each brand ranks on the ${marketKw.length} most-searched relevant keywords…`);
    await Promise.all([domain, ...competitors].map(async d => {
      try {
        const hit = await C.dfs.rankedFor(d, marketKw, loc, lang), into = d === domain ? brandRanked : compRanked[d];
        for (const [k, v] of Object.entries(hit)) { const nk = K.norm(k), cur = into.get(nk); if (!cur) into.set(nk, { keyword: nk, position: v.position, url: v.url, volume: volOf(nk), via: 'exact' }); }
      } catch (e) { notes.push(`Exact keyword check for ${d}: ${String(e.message).slice(0, 120)}`); }
    }));
  }

  /* 1. live Google positions --------------------------------------------------------- */
  const local = new Set();
  const cand = [];
  const push = k => { k = K.norm(k); if (k && k.length >= 3 && !cand.includes(k)) cand.push(k); };
  tracked.forEach(push);
  [...brandRanked.values()].filter(r => r.volume).sort((a, b) => b.volume - a.volume).forEach(r => push(r.keyword));
  ((gB || {}).queries || []).filter(x => x.impressions >= 30 * (gB && gB.from && gB.to ? Math.max(1, ((new Date(gB.to) - new Date(gB.from)) / 864e5 + 1) / 28) : 1) && x.position && x.position <= 30).sort((a, b) => b.impressions - a.impressions).forEach(x => push(x.query));
  for (const r of uRows) if ((K.hasPlace(r.keyword, iso2) || LOCAL_RE.test(r.keyword)) && (r.volume || 0) > 0 && !r.competitor_brand && !r.other_brand) local.add(r.keyword);
  [...local].sort((a, b) => (volOf(b) || 0) - (volOf(a) || 0)).slice(0, 60).forEach(push);
  // competitor-gap candidates (a competitor top-10, the brand nowhere)
  // Decided on today's page, not on the database: a keyword the database lists for the brand can still be a gap.
  const gapC = uRows.filter(r => relevant(r) && (r.volume || 0) > 0 && competitors.some(d => { const c = compRanked[d].get(r.keyword); return c && c.position <= 10; }))
    .sort((a, b) => b.volume - a.volume).slice(0, 250).map(r => r.keyword);
  gapC.forEach(push);
  // The category's most-searched on-topic keywords (narrative insights) are
  // checked live too, so every brand's narrative share is measured today.
  const pool = uRows.filter(r => relevant(r) && (r.volume || 0) > 0).sort((a, b) => b.volume - a.volume).slice(0, 700);
  const nkw = pool.slice(0, 300).map(r => r.keyword);
  nkw.forEach(push);
  // Order: tracked + local + gap + narrative first, then by demand; cap.
  const brandDb = [...brandRanked.values()].filter(r => r.volume).sort((a, b) => b.volume - a.volume).slice(0, 1200).map(r => K.norm(r.keyword));
  const prio = new Set([...tracked, ...[...local].slice(0, 60), ...gapC, ...nkw, ...brandDb]);
  const order = [...cand].sort((a, b) => (prio.has(b) - prio.has(a)) || ((volOf(b) || (gBq.get(b) || {}).impressions || 0) - (volOf(a) || (gBq.get(a) || {}).impressions || 0)));
  const toCheck = order.slice(0, liveCap);
  progress(`Live Google check (Python headless checker) for ${toCheck.length} keywords…`);
  let live = { results: [], notes: [], agreement: null };
  try {
    live = await liveRanks(toCheck, { domain, names, competitors, competitorNames: compNames, loc, iso2, lang, device, depth: 20, engine: C.available().dfs ? 'auto' : 'selenium', seleniumMax, dir, cancel,
      onLine: l => { if (l.progress && /\d+\/\d+/.test(l.progress) && /(0|5)\/|\/\d+$/.test(l.progress)) progress(l.progress); } });
  } catch (e) { notes.push(e.message); }
  notes.push(...(live.notes || []));
  const L = new Map((live.results || []).filter(x => x.status === 'ok').map(x => [x.keyword, x]));
  // the best live listing among a keyword's close variants
  const liveCanon = new Map();
  const Lc = kw => L.get(kw) || liveCanon.get(kw) || null;
  if (live.results && live.results.length) progress(`Live positions: ${L.size}/${toCheck.length} keywords checked in ${live.seconds || '?'} s`);
  { const http = require('./http'); for (const x of live.results || []) if (x.status === 'ok') http.count('live Google pages', !!x.cached, 0); }
  // Our own rank history: every live observation (brand + competitors) is kept
  // per day, so later comparisons never depend on third-party snapshots.
  try {
    const day = new Date().toISOString().slice(0, 10), hist = [];
    for (const [k, l] of L) {
      hist.push({ day, keyword: k, domain, position: l.position ?? null, products: l.products || null, local: l.in_local_pack, device: `${device}-country`, source: 'rankcheck' });
      for (const d of competitors) hist.push({ day, keyword: k, domain: d, position: (l.competitors || {})[d] ?? null, products: (l.competitor_products || {})[d] || null, local: false, device: `${device}-country`, source: 'rankcheck' });
    }
    require('../db').saveRankHistory(iso2, hist);
  } catch (e) { notes.push(`rank history: ${e.message}`); }
  // Independent cross-check of the API positions: Apify's Google scraper on a
  // sample (a different fetcher, different IPs) — Selenium is blocked by Google.
  const apifyCheck = (async () => {
    if (!C.available().apify) return null;
    const sample = [...L.keys()].filter(k => !isBrand(k)).sort((a, b) => (volOf(b) || 0) - (volOf(a) || 0)).slice(0, 15);
    try {
      const rows = await C.apifySerp(sample, iso2, lang, 10, { pages: 2, mobile: device === 'mobile' });
      const out = [];
      for (const r of rows || []) {
        const k = K.norm(r.keyword), l = L.get(k); if (!l) continue;
        const hit = (r.organic || []).find(o => o.domain === domain || String(o.domain).endsWith('.' + domain));
        const a = hit ? hit.pos : null, b = l.position;
        out.push({ keyword: k, apify: a, api: b, agree: (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 2) });
      }
      return out.length ? { source: 'Apify Google Search (independent fetcher)', checked: out.length, agree: out.filter(x => x.agree).length, rate: Math.round(100 * out.filter(x => x.agree).length / out.length), rows: out } : null;
    } catch (e) { notes.push(`Apify cross-check: ${e.message}`); return null; }
  })();

  // effective expected CTR of the brand on a keyword (live first)
  const eff = kw => {
    const l = L.get(kw);
    if (l) {
      if (l.position) return { c: ctr(l.position), pos: l.position, via: 'organic (live)' };
      if (l.in_products) { const [k, n] = String(l.products || '0/1').split('/').map(Number); return { c: ctr(3) * (k / Math.max(1, n)), pos: null, via: `product carousel ${l.products} (live)` }; }
      if (l.in_local_pack) return { c: ctr(3) / 3, pos: null, via: 'local pack (live)' };
      return { c: 0, pos: null, via: 'not in top 20 (live)' };
    }
    // (DataForSEO's ranking database is NOT a current position — discovery only.)
    const g = gBq.get(kw); if (g && g.position) return { c: ctr(g.position), pos: g.position, via: 'Search Console average' };
    return { c: 0, pos: null, via: '' };
  };

  // The brand's organic position: live Google when the keyword was checked
  // (null = not in the organic top 20), else the database, else Search Console.
  // Search Console's average also counts product-carousel listings, so it is
  // only the last resort.
  const posBest = kw => { const l = Lc(kw); if (l) return l.position || null; const g = gBq.get(kw); return g && g.position ? g.position : null; };
  const rootOnly = u => /^https?:\/\/[^/]+\/?$/.test(String(u || ''));   // Google's redirect hides the path
  const urlBest = kw => { const l = L.get(kw); if (l && l.url && !rootOnly(l.url)) return l.url; const b = brandRanked.get(kw); if (b && b.url) return b.url; const g0 = (pagesB.get(kw) || [])[0]; if (g0) return g0.url; if (l && l.url) return l.url; const g = (pagesB.get(kw) || [])[0]; return g ? g.url : ''; };

  for (const [k, l] of L) { const c = canonOf(k); const cur = liveCanon.get(c); if (!cur || (l.position || 99) < (cur.position || 99)) liveCanon.set(c, l); }

  /* 2. narratives (buckets) ------------------------------------------------------------ */
  const sample = [...new Set([...uRows.filter(relevant).sort((a, b) => (b.volume || 0) - (a.volume || 0)).map(r => r.keyword)])];
  progress('Grouping keywords into narratives…');
  const buckets = await defineBuckets(sample, project, notes);
  const bucketOf = makeBucketer(buckets, iso2);

  /* 3. RANKED: every keyword the brand ranks for ------------------------------------------ */
  const rankedSet = new Set();
  for (const [k, l] of L) if (l.position || l.in_products || l.in_local_pack) rankedSet.add(k);
  // Database-listed keywords count only when live Google confirms them (checked above).
  const iScale = gB && gB.from && gB.to ? Math.max(1, ((new Date(gB.to) - new Date(gB.from)) / 864e5 + 1) / 28) : 1;   // the floor is for about 28 days
  for (const x of ((gB || {}).queries || [])) if (x.position && x.position <= 30 && x.impressions >= 20 * iScale) rankedSet.add(x.query);
  const days = gB && gB.from && gB.to ? Math.max(1, Math.round((new Date(gB.to) - new Date(gB.from)) / 864e5) + 1) : pers.length ? Math.max(1, Math.round((new Date(perB0.to) - new Date(perB0.from)) / 864e5) + 1) : 30;
  const groups = new Map();
  for (const kw of rankedSet) { const c = canonOf(kw); (groups.get(c) || groups.set(c, []).get(c)).push(kw); }
  const rankedRows = [...groups.entries()].map(([kw, members]) => {
    const row = rowOf(kw), all = [...new Set([kw, ...members])];
    const pick = f => all.map(f).filter(x => x != null);
    const lBest = [...pick(k => L.get(k)), ...(liveCanon.get(kw) ? [liveCanon.get(kw)] : [])].sort((a, b) => (a.position || 99) - (b.position || 99))[0] || null;
    const bBest = pick(k => brandRanked.get(k)).sort((a, b) => (a.position || 99) - (b.position || 99))[0] || null;
    const gs = pick(k => gBq.get(k)), ga = pick(k => gAq.get(k));
    const gClicks = gs.reduce((s2, x) => s2 + (x.clicks || 0), 0), gImp = gs.reduce((s2, x) => s2 + (x.impressions || 0), 0);
    const gPos = gImp ? gs.reduce((s2, x) => s2 + (x.position || 0) * (x.impressions || 0), 0) / gImp : null;
    const aImp = ga.reduce((s2, x) => s2 + (x.impressions || 0), 0), aPos = aImp ? ga.reduce((s2, x) => s2 + (x.position || 0) * (x.impressions || 0), 0) / aImp : null;
    const e = lBest ? eff(lBest.keyword) : eff(kw), vol = volOf(kw);
    const est = vol ? clicks(vol, e.c) : null;
    const monthlyClicks = gs.length ? Math.round(gClicks * 30 / days) : null;
    return { keyword: kw, variants: all.filter(x => x !== kw), narrative: bucketOf(kw, row), branded: !!row.branded, relevant: onTopic(kw), volume: vol, kd: kdOf(kw),
      // live Google when checked; else this period's Search Console average (never the database)
      position: lBest ? lBest.position || null : (gPos ? r1(gPos) : null),
      live: lBest ? { position: lBest.position, absolute: lBest.absolute_position, products: lBest.products, local: lBest.in_local_pack, url: lBest.url, title: lBest.title, snippet: lBest.snippet, features: lBest.features, checked: lBest.checked_at, source: lBest.source, selenium: lBest.selenium_position ?? undefined } : null,
      dfs: null,
      gsc: gs.length ? { position: r1(gPos), clicks: Math.round(gClicks), impressions: Math.round(gImp), a_position: aPos ? r1(aPos) : null } : null,
      url: (lBest && lBest.url) || (((pagesB.get(kw) || [])[0]) || {}).url || '', via: e.via, est_clicks: est,
      // traffic: real Search Console clicks/month where measured, else volume × CTR estimate
      traffic: monthlyClicks != null ? monthlyClicks : est, traffic_source: monthlyClicks != null ? 'Search Console' : 'volume × CTR estimate' };
  }).sort((a, b) => (b.traffic || 0) - (a.traffic || 0) || (b.volume || 0) - (a.volume || 0));
  const estTot = rankedRows.reduce((s2, r) => s2 + (r.traffic || 0), 0) || 1;
  const inVol = r => r.relevant && r.narrative !== 'Competitor & other brands' && r.narrative !== 'Off-topic';
  const volTot = rankedRows.filter(inVol).reduce((s2, r) => s2 + (r.volume || 0), 0) || 1;
  for (const r of rankedRows) { r.traffic_share = r.traffic ? r2(100 * r.traffic / estTot) : 0; r.volume_share = inVol(r) && r.volume ? r2(100 * r.volume / volTot) : 0; }
  const byNarr = new Map();
  for (const r of rankedRows) {
    const n = byNarr.get(r.narrative) || { narrative: r.narrative, keywords: 0, volume: 0, traffic: 0, est_clicks: 0, gsc_clicks: 0, top3: 0, top10: 0, top20: 0, carousel: 0 };
    n.keywords++; n.volume += r.volume || 0; n.traffic += r.traffic || 0; n.est_clicks += r.est_clicks || 0; n.gsc_clicks += (r.gsc || {}).clicks || 0;
    const p = r.position;
    if (p) { if (p <= 3) n.top3++; else if (p <= 10) n.top10++; else if (p <= 20) n.top20++; }
    if (r.live && r.live.products) n.carousel++;
    byNarr.set(r.narrative, n);
  }
  const rankedNarr = [...byNarr.values()].map(n => ({ ...n, traffic_share: r2(100 * n.traffic / estTot), volume_share: ['Off-topic', 'Competitor & other brands'].includes(n.narrative) ? 0 : r2(100 * n.volume / volTot) })).sort((a, b) => b.traffic - a.traffic);
  const dist = { top3: 0, top10: 0, top20: 0, beyond: 0, carousel_only: 0 };
  for (const r of rankedRows) { const p = r.position; if (!p) { if (r.live && (r.live.products || r.live.local)) dist.carousel_only++; else dist.not_in_top20 = (dist.not_in_top20 || 0) + 1; } else if (p <= 3) dist.top3++; else if (p <= 10) dist.top10++; else if (p <= 20) dist.top20++; else dist.beyond++; }

  /* 4. OPPORTUNITIES ----------------------------------------------------------------------- */
  const P = require('./plan');
  const pageBy = new Map(pages.map(p => [strip(p.url), p]));
  const findingsBy = new Map();
  // Page-specific findings only: a site-wide finding listing hundreds of URLs
  // is not the reason one keyword is unstable.
  for (const f of findings) if (['critical', 'high', 'medium'].includes(f.severity) && (f.urls || []).length && (f.affected || (f.urls || []).length) <= 25) for (const u of f.urls || []) { const k = strip(u); (findingsBy.get(k) || findingsBy.set(k, []).get(k)).push(f); }
  const howTo = (kw, url) => {
    const steps = [], t = K.tokens(kw).filter(x => !K.GENERIC.has(x));
    const pg = url ? pageBy.get(strip(url)) : null;
    if (!url) { steps.push(`No page ranks — create a dedicated page for "${kw}" (URL /${kw.replace(/[^a-z0-9]+/g, '-')}/, title and H1 led by the phrase).`); return steps; }
    if (pg) {
      const has = s => t.every(x => K.tokens(s || '').includes(x));
      if (!has(pg.title)) steps.push(`Put "${kw}" in the title tag (now: "${String(pg.title || '').slice(0, 70)}").`);
      if (!has(pg.h1)) steps.push(`Use the phrase in the H1 (now: "${String(pg.h1 || '').slice(0, 60) || 'none'}").`);
      if (!has(pg.meta_description)) steps.push('Rewrite the meta description around the query and a clear offer to lift CTR.');
      if ((pg.words || 0) < 400) steps.push(`Expand the copy — ${pg.words || 0} words; answer the query fully (specs, price, FAQs).`);
      if ((pg.inlinks || 0) < 5) steps.push(`Add internal links with "${kw}" anchors from high-traffic pages (only ${pg.inlinks || 0} internal links point here).`);
      if (pg.indexable === 0) steps.push('The page is not indexable — remove the noindex / fix the canonical first.');
    } else steps.push('This URL was not in the crawl sample — check it is linked internally and indexable.');
    for (const f of (findingsBy.get(strip(url)) || []).slice(0, 2)) steps.push(`Fix "${f.title}" on this page (${f.id}).`);
    if (!steps.length) steps.push('On-page basics are in place — earn 3–5 relevant links to this URL and add an FAQ block with schema.');
    return steps;
  };
  const authGap = P.authorityGap(links);
  const opp0 = [];
  for (const r of rankedRows) {
    const row = rowOf(r.keyword); if (!relevant(row) || !r.volume || !r.relevant) continue;
    const pos = r.position;
    if (!pos && r.live && r.live.products) {
      // Seen only in the product carousel: an organic page would add a second listing.
      const tgt = 7, dc = ctr(tgt);
      opp0.push({ keyword: r.keyword, type: 'carousel only', narrative: r.narrative, volume: r.volume, kd: r.kd, current: null, target: tgt, months: P.monthsFor(r.kd, true, authGap), url: r.url, note: `in the product carousel (${r.live.products}) but no organic listing in the top 20`,
        gain_clicks: clicks(r.volume, dc), sov_pts: sovPts(r.volume, dc), how: howTo(r.keyword, r.url) });
      continue;
    }
    if (!pos || pos < 4 || pos > 20) continue;
    const kd = r.kd, tgt = P.targetPos(pos, kd), dc = Math.max(0, ctr(tgt) - ctr(pos));
    opp0.push({ keyword: r.keyword, type: 'striking distance', narrative: r.narrative, volume: r.volume, kd, current: r1(pos), target: tgt, months: P.monthsFor(kd, false, authGap), url: r.url,
      gain_clicks: clicks(r.volume, dc), sov_pts: sovPts(r.volume, dc), how: howTo(r.keyword, r.url) });
  }
  const rankedCanon = new Set(rankedRows.map(r => r.keyword));
  for (const kw of gapC) {
    if (rankedSet.has(kw) || rankedCanon.has(canonOf(kw))) continue;
    const row = rowOf(kw), vol = volOf(kw), kd = kdOf(kw); if (!vol) continue;
    const lv = Lc(kw); if (!lv) continue;                       // gap needs today's page
    if (lv.position || lv.in_products) continue;                // live: you do rank here
    const comp = competitors.map(d => ({ domain: d, position: (lv.competitors || {})[d] })).filter(x => x.position && x.position <= 10).sort((a, b) => a.position - b.position);
    if (!comp.length) continue;
    const tgt = kd != null && kd >= 50 ? 10 : 7, dc = ctr(tgt);
    opp0.push({ keyword: kw, type: 'competitor gap', narrative: bucketOf(kw, row), volume: vol, kd, current: null, target: tgt, months: P.monthsFor(kd, true, authGap), url: '', competitors: comp.slice(0, 3),
      gain_clicks: clicks(vol, dc), sov_pts: sovPts(vol, dc), how: howTo(kw, '') });
  }
  // One opportunity per search: "scooter electric" and "electric scooter" are the same page to win.
  const seenWords = new Map();
  for (const o of opp0.sort((a, b) => (b.volume || 0) - (a.volume || 0))) { const key = [...new Set(K.tokens(o.keyword))].sort().join(' '); if (seenWords.has(key)) { (seenWords.get(key).variants = seenWords.get(key).variants || []).push(o.keyword); continue; } seenWords.set(key, o); }
  const opp = [...seenWords.values()];
  for (const o of opp) { o.score = Math.round(o.gain_clicks / Math.max(1, o.months)); o.quick_win = o.months <= 4 && o.gain_clicks > 0 && o.type === 'striking distance' && o.kd != null; }
  opp.sort((a, b) => b.score - a.score);
  const oppTop = opp.slice(0, 150);
  const qw = oppTop.filter(o => o.quick_win);

  /* 5. PROBLEMS: erratic rankings -------------------------------------------------------- */
  progress('Reading daily Search Console positions to find erratic keywords…');
  const problems = [];
  const pDays = Math.min(days, 28);   // daily series are read for the last 28 days
  if (gscAccounts && gscAccounts.length && pers.length) {
    const perB = pers[pers.length - 1], perA = pers.length === 2 ? pers[0] : null;
    const [sB, sA] = await Promise.all([dailySeries(gscAccounts, perB), perA ? dailySeries(gscAccounts, perA) : null]);
    if (!sB.ok) notes.push(`Daily Search Console positions unavailable: ${sB.error}`);
    const algo = intel.filter(i => i.algo).map(i => ({ title: i.title, date: String(i.published || i.fetched_at || '').slice(0, 10) })).filter(i => i.date);
    const trackedRow = new Map((ranking.rows || []).filter(r => r.period === 'B' && r.domain === domain).map(r => [r.keyword, r]));
    if (sB.ok) for (const [kw, series] of sB.series) {
      const pts = [...series.entries()].map(([d, v]) => ({ d, pos: v.imp ? v.pw / v.imp : null, imp: v.imp, clicks: v.clicks })).filter(x => x.pos).sort((a, b) => a.d.localeCompare(b.d));
      const imp = pts.reduce((s, x) => s + x.imp, 0);
      if (pts.length < 6 || imp < 100) continue;
      const pos = pts.map(x => x.pos), med = q(pos, .5), p10 = q(pos, .1), p90 = q(pos, .9), cov = pts.length / pDays;
      const bucket = p => p <= 3 ? 0 : p <= 10 ? 1 : p <= 20 ? 2 : 3;
      let flips = 0; for (let i = 1; i < pts.length; i++) if (bucket(pts[i].pos) !== bucket(pts[i - 1].pos)) flips++;
      let jump = null; for (let i = 1; i < pts.length; i++) { const dlt = pts[i].pos - pts[i - 1].pos; if (!jump || Math.abs(dlt) > Math.abs(jump.delta)) jump = { date: pts[i].d, delta: r1(dlt) }; }
      const sA0 = sA && sA.ok ? sA.series.get(kw) : null;
      const posA = sA0 ? [...sA0.values()].filter(v => v.imp).map(v => v.pw / v.imp) : [];
      const medA = posA.length >= 4 ? q(posA, .5) : null;
      const spread = p90 - p10, shift = medA != null ? med - medA : 0;
      const erratic = (spread >= 5 && med <= 20) || (cov < 0.6 && imp >= 300) || (flips >= Math.max(5, pts.length * 0.3) && med <= 20) || (Math.abs(shift) >= 5 && imp >= 300);
      if (!erratic || med > 30) continue;
      const row = rowOf(kw);
      if (!onTopic(kw) || row.offtopic || row.offcategory || row.competitor_brand || row.other_brand) continue;
      if (canonOf(kw) !== kw && sB.series.has(canonOf(kw))) continue;   // a close variant of a keyword already analysed
      const vol = volOf(kw) || Math.round(imp * 30 / pDays);
      const causes = [];
      const pb = pagesB.get(kw) || [], pa = pagesA.get(kw) || [];
      const tot = pb.reduce((s, x) => s + x.imp, 0);
      const big = pb.filter(x => tot && x.imp / tot >= 0.15);
      if (big.length >= 2) causes.push({ code: 'cannibalisation', evidence: `${big.length} of your URLs split its impressions: ${big.slice(0, 3).map(x => `${x.url} (${Math.round(100 * x.imp / tot)}%, pos ${r1(x.pos)})`).join('; ')}`, fix: `Choose one page for "${kw}", 301 or canonicalise the others to it and point internal links there.` });
      if (pa[0] && pb[0] && strip(pa[0].url) !== strip(pb[0].url)) causes.push({ code: 'url switch', evidence: `Google changed the ranking URL from ${pa[0].url} (period A) to ${pb[0].url} (period B).`, fix: 'Consolidate signals on one URL (internal links, canonical, sitemap) so Google stops alternating.' });
      const l = L.get(kw);
      if (l && (l.brand_urls || []).length >= 2) causes.push({ code: 'multiple brand URLs', evidence: `Live Google shows ${l.brand_urls.length} of your URLs: ${l.brand_urls.map(x => `#${x.pos} ${x.url}`).join(', ')}.`, fix: 'Differentiate or merge the pages so each targets one intent.' });
      const url = (pb[0] || {}).url || (l || {}).url || '';
      const pf = (findingsBy.get(strip(url)) || []).slice(0, 3);
      if (pf.length) causes.push({ code: 'page issues', evidence: `The ranking page ${url} has: ${pf.map(f => `${f.title} (${f.severity})`).join('; ')}.`, fix: `Fix ${pf.map(f => f.id).join(', ')} on this page first.` });
      if (l && l.absolute_position && l.position && l.absolute_position - l.position >= 4) causes.push({ code: 'SERP features', evidence: `Organic #${l.position} but on-screen position ${l.absolute_position} — ${(l.features || []).filter(f => f !== 'organic').slice(0, 4).join(', ')} sit above you.`, fix: 'Win the feature itself: Merchant Center product feed for the carousel, video for video packs, FAQ/HowTo content for PAA.' });
      const tr = trackedRow.get(kw);
      if (tr && tr.presence && Number(String(tr.presence).split('/')[0]) < Number(String(tr.presence).split('/')[1]) - 1) causes.push({ code: 'localised results', evidence: `Live sample found you in only ${tr.presence} cities.`, fix: 'Build city/dealer pages and Google Business Profiles so you rank where the searcher is.' });
      if (l && l.top && l.top.slice(0, 3).filter(t => AGG.test(t.domain)).length >= 2 && urlType(url) !== 'article' && urlType(url) !== 'comparison') causes.push({ code: 'intent mismatch', evidence: `Google's top 3 are comparison / media pages (${l.top.slice(0, 3).map(t => t.domain).join(', ')}) while you rank with a ${urlType(url)} page.`, fix: `Publish a buying guide / comparison page for "${kw}" and link it to your product pages.` });
      if (jump && Math.abs(jump.delta) >= 5) { const near = algo.find(a => Math.abs(new Date(a.date) - new Date(jump.date)) <= 3 * 864e5); if (near) causes.push({ code: 'algorithm update', evidence: `The biggest one-day move (${jump.delta > 0 ? '+' : ''}${jump.delta} positions on ${jump.date}) coincides with "${near.title}" (${near.date}).`, fix: 'Review the update guidance; strengthen E-E-A-T and helpful content on the page.' }); }
      if (cov < 0.6) causes.push({ code: 'intermittent visibility', evidence: `Shown on only ${pts.length} of ${pDays} days.`, fix: 'Check indexing (URL Inspection), crawl frequency and that the page is not losing to a near-duplicate.' });
      if (!causes.length) causes.push({ code: 'competitive churn', evidence: `Position swings between ${r1(p10)} and ${r1(p90)} with no technical cause found — the result set itself is volatile.`, fix: 'Strengthen the page relative to rivals: fresher content, more specific answer, 3–5 relevant links.' });
      const dc = Math.max(0, ctr(p10) - ctr(med));
      problems.push({ keyword: kw, variants: undefined, narrative: bucketOf(kw, row), branded: !!row.branded, volume: vol, impressions: Math.round(imp), clicks: Math.round(pts.reduce((s, x) => s + x.clicks, 0)),
        median: r1(med), best: r1(p10), worst: r1(p90), spread: r1(spread), days_seen: pts.length, days: pDays, flips, a_median: medA != null ? r1(medA) : null, shift: r1(shift), jump,
        live: l ? (l.position || (l.in_products ? `carousel ${l.products}` : null)) : undefined, url, series: pts.map(x => [x.d.slice(5), r1(x.pos)]),
        causes, gain_clicks: clicks(vol, dc), sov_pts: sovPts(vol, dc), score: Math.round((vol || 0) * dc) });
    }
  }
  problems.sort((a, b) => b.score - a.score || b.spread - a.spread);
  const probTop = problems.slice(0, 60);

  /* 6. COMPETITOR-STRONG keywords ---------------------------------------------------------- */
  const posOf = (d, kw) => { const l = Lc(kw); if (l && l.competitors && d in l.competitors) return l.competitors[d]; const t = (ranking.rows || []).find(r => r.period === 'B' && r.domain === d && r.keyword === kw); if (t && t.position != null) return r1(t.position); return null; };
  const brandPos = kw => { const e = eff(kw); return e.pos; };
  const strong = [];
  for (const r of pool) {
    if (canonOf(r.keyword) !== r.keyword) continue;
    const cp = Object.fromEntries(competitors.map(d => [d, posOf(d, r.keyword)]));
    const lead = Object.entries(cp).filter(([, p]) => p != null && p <= 3).sort((a, b) => a[1] - b[1]);
    if (!lead.length) continue;
    const bp = posBest(r.keyword);
    if (bp != null && bp <= 10) continue;
    strong.push({ keyword: r.keyword, narrative: bucketOf(r.keyword, r), volume: r.volume, kd: r.kd ?? null, brand: bp, leader: lead[0][0], leader_pos: lead[0][1], positions: cp,
      leader_url: ((L.get(r.keyword) || {}).top || []).find(t => t.domain && (t.domain === lead[0][0] || t.domain.endsWith('.' + lead[0][0])))?.url || ((compRanked[lead[0][0]].get(r.keyword) || {}).url) || '' });
  }
  strong.sort((a, b) => b.volume - a.volume);
  const drOf = d => { const c = links && (links.competitors || []).find(x => x.domain === d); return c ? { rank: c.rank ?? null, refdomains: c.refdomains ?? null } : null; };
  const byComp = competitors.map(d => {
    const mine = strong.filter(s => s.positions[d] != null && s.positions[d] <= 3);
    const demand = mine.reduce((s, x) => s + x.volume, 0);
    const est = mine.reduce((s, x) => s + x.volume * ctr(x.positions[d]), 0);
    const all = pool.reduce((s, x) => s + x.volume * CTR1, 0) || 1;
    return { domain: d, keywords: mine.length, demand, est_clicks: Math.round(est * calib), sov_pts: r2(100 * est / all), authority: drOf(d), top: mine.slice(0, 8).map(x => ({ keyword: x.keyword, position: x.positions[d], volume: x.volume, url: x.positions[d] === x.leader_pos ? x.leader_url : '' })),
      narratives: Object.entries(mine.reduce((m, x) => (m[x.narrative] = (m[x.narrative] || 0) + x.volume, m), {})).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, v]) => ({ narrative: n, demand: v })) };
  }).filter(c => c.keywords).sort((a, b) => b.est_clicks - a.est_clicks);
  for (const s of strong) { const dc = ctr(7) - ctr(s.brand); s.gain_clicks = clicks(s.volume, Math.max(0, dc)); s.sov_pts = sovPts(s.volume, Math.max(0, dc)); }

  /* 6b. the four keyword questions, reconciled ---------------------------------------------- */
  // Every competitor's relevant keywords: where it ranks (live first), and where the brand stands.
  const compKeywords = competitors.map(d => {
    const rows = [];
    for (const [kw, c] of compRanked[d]) {
      const row = uBy.get(kw); if (!relevant(row) || canonOf(kw) !== kw) continue;
      const l = Lc(kw), liveP = l && l.competitors && d in l.competitors ? l.competitors[d] : undefined;
      if (liveP === null) continue;                                  // checked today: not in its top 20
      const position = liveP != null ? liveP : c.position; if (!position || position > 20) continue;
      const bp = l ? (l.position || null) : (brandRanked.get(kw) || {}).position ?? null;
      rows.push({ keyword: kw, narrative: bucketOf(kw, row), volume: volOf(kw), kd: kdOf(kw), position, source: liveP != null ? 'live' : 'database', brand: bp, brand_checked: !!l, url: c.url || '' });
    }
    rows.sort((a, b) => (b.volume || 0) - (a.volume || 0));
    const t = (input.rankedTotals || {})[d] || {};
    return { domain: d, ranks_total: t.total ?? null, fetched: t.fetched ?? compRanked[d].size, relevant: rows.length, top10: rows.filter(r => r.position <= 10).length, ahead_of_brand: rows.filter(r => r.brand == null || r.brand > r.position).length, brand_absent: rows.filter(r => r.brand == null).length, rows: rows.slice(0, 300) };
  });
  // Database ↔ live reconciliation: nothing silently disappears.
  const dbTop20 = [...brandRanked.entries()].filter(([, r]) => r.position && r.position <= 20);
  const dbChecked = dbTop20.filter(([k]) => L.has(k));
  const dbFound = dbChecked.filter(([k]) => { const l = L.get(k); return l.position || l.in_products || l.in_local_pack; });
  const dbMissing = dbChecked.filter(([k]) => { const l = L.get(k); return !(l.position || l.in_products || l.in_local_pack); }).sort((a, b) => (b[1].volume || 0) - (a[1].volume || 0));
  const brandTot = (input.rankedTotals || {})[domain] || {};
  const reconciliation = { database_total: brandTot.total ?? null, database_fetched: brandTot.fetched ?? brandRanked.size, database_top20: dbTop20.length, checked_live: dbChecked.length, confirmed_live: dbFound.length, not_found_live: dbMissing.length, not_checked: dbTop20.length - dbChecked.length, live_cap: liveCap, not_found_examples: dbMissing.slice(0, 15).map(([k, r]) => ({ keyword: k, database_position: r.position, volume: r.volume })),
    method: 'Live = a Google results page fetched during this audit. Database = DataForSEO\'s ranking database, which can lag by weeks; a keyword it lists counts as ranking only if today\'s page confirms it.' };
  // The market: every relevant keyword with demand, sorted by who stands where on today's page.
  const marketRows = uRows.filter(r => relevant(r) && (r.volume || 0) > 0 && canonOf(r.keyword) === r.keyword);
  const standing = marketRows.reduce((m, r) => { const l = Lc(r.keyword); if (!l) { m.unchecked++; m.unchecked_demand += r.volume; return m; } const me = l.position || l.in_products || l.in_local_pack, them = Object.values(l.competitors || {}).some(p => p != null && p <= 20); const k = me ? 'brand' : them ? 'competitors_only' : 'neither'; m[k]++; m[`${k}_demand`] += r.volume; return m; }, { brand: 0, brand_demand: 0, competitors_only: 0, competitors_only_demand: 0, neither: 0, neither_demand: 0, unchecked: 0, unchecked_demand: 0 });
  const market = { keywords: marketRows.length, demand: marketRows.reduce((s, r) => s + r.volume, 0), ...standing };

  /* 7. NARRATIVE INSIGHTS — category view, same source for every brand ------------------- */
  progress('Narrative SOV: every brand\'s live Google listing for the category keywords…');
  const allD = [domain, ...competitors];
  // A brand's expected CTR on a keyword, read from the SAME live page for every
  // brand: its first listing on screen — organic at its on-screen position, or
  // its share of the product carousel at the carousel's position.
  const ectrOf = (l, d) => {
    const own = d === domain;
    const orgAbs = own ? (l.absolute_position || l.position) : ((l.competitors_abs || {})[d] || (l.competitors || {})[d]);
    const prod = own ? l.products && l.in_products ? l.products : null : (l.competitor_products || {})[d];
    const c1 = orgAbs ? { pos: orgAbs, c: ctr(orgAbs) } : null;
    let c2 = null;
    if (prod) { const [k, n] = String(prod).split('/').map(Number); const pp = l.products_pos || 1; c2 = { pos: pp, c: ctr(pp) * (k / Math.max(1, n)) }; }
    const first = [c1, c2].filter(Boolean).sort((a, b) => a.pos - b.pos)[0];
    return first ? first.c : 0;
  };
  const nb = new Map();
  let nChecked = 0;
  for (const kw of nkw) {
    const r = uBy.get(kw), b = bucketOf(kw, r), v = r.volume || 0, l = Lc(kw);
    if (!l) continue;                       // not measured live → not in the denominator
    nChecked++;
    const n = nb.get(b) || nb.set(b, { narrative: b, keywords: 0, demand: 0, kd: [], est: Object.fromEntries(allD.map(d => [d, 0])), brand_striking: 0, examples: [], kws: [] }).get(b);
    n.kws.push({ kw, v, kd: r.kd ?? null, l });
    n.keywords++; n.demand += v; if (r.kd != null) n.kd.push(r.kd); if (n.examples.length < 6) n.examples.push(kw);
    for (const d of allD) n.est[d] += v * ectrOf(l, d);
    if (l.position >= 4 && l.position <= 20) n.brand_striking++;
  }
  const checkedDates = [new Date().toISOString().slice(0, 10)];
  const narratives = [...nb.values()].map(n => {
    const den = n.demand * CTR1 || 1;
    const sov = Object.fromEntries(allD.map(d => [d, r2(100 * n.est[d] / den)]));
    const leader = allD.filter(d => d !== domain).sort((a, b) => sov[b] - sov[a])[0];
    const kd = n.kd.length ? Math.round(n.kd.reduce((s, x) => s + x, 0) / n.kd.length) : null;
    const gapPts = Math.max(0, (sov[leader] || 0) - sov[domain]);
    const potential = Math.round(n.demand * CTR1 * gapPts / 100 * calib);
    const horizon = sov[domain] >= (sov[leader] || 0) && sov[domain] > 0 ? 'defend (you lead)' : (n.brand_striking / Math.max(1, n.keywords) >= 0.15 && (kd == null || kd < 45)) ? 'short term' : 'long term';
    return { narrative: n.narrative, keywords: n.keywords, demand: n.demand, avg_kd: kd, sov, brand_sov: sov[domain], leader, leader_sov: sov[leader], gap_pts: r2(gapPts),
      est_clicks: Object.fromEntries(allD.map(d => [d, Math.round(n.est[d] * calib)])), brand_striking: n.brand_striking, potential_clicks: potential, horizon, examples: n.examples,
      about: (buckets.find(b => b.name === n.narrative) || {}).why || '' };
  }).sort((a, b) => b.demand - a.demand);

  /* 7b. narratives where the brand leads vs where it is FALLING ------------------------
     Status = today's live share (same page for every brand). Momentum = the
     brand's exact Search Console numbers A → B on the narrative's keywords, and
     every brand's like-for-like A → B share where the trend measured them.
     "Falling" = behind the leader, OR exact impressions/clicks down ≥ 10%, OR
     like-for-like share down ≥ 1 pt. */
  const trend = (ranking.competitiveTrend || {}).perKeyword || {};
  const problemBy = new Map(probTop.map(p => [p.keyword, p]));
  const sovOfPos = (rows, d) => { const den = rows.reduce((a, x) => a + x.v * CTR1, 0) || 1; return r2(100 * rows.reduce((a, x) => a + x.v * (x.pos[d] != null ? ctr(x.pos[d]) : 0), 0) / den); };
  for (const n of narratives) {
    const src = nb.get(n.narrative); const kws = src ? src.kws : [];
    // brand momentum from Search Console (exact)
    let iA = 0, iB = 0, cA = 0, cB = 0, pwA = 0, pwB = 0, lost = [], gained = [], sA = 0, sB = 0;
    const perA = pers.length === 2 ? pers[0] : null, perB = pers[pers.length - 1];
    const dA = perA ? Math.max(1, (new Date(perA.to) - new Date(perA.from)) / 864e5 + 1) : 30, dB = Math.max(1, (new Date(perB.to) - new Date(perB.from)) / 864e5 + 1);
    for (const k of kws) {
      // the narrative's searches in each period's own months (Google Ads monthly figures)
      const row = uBy.get(k.kw) || {};
      if (perA) sA += R.periodVolume(row, perA).v || 0;
      sB += R.periodVolume(row, perB).v || 0;
      const a = gAq.get(k.kw), b = gBq.get(k.kw);
      if (a) { iA += a.impressions || 0; cA += a.clicks || 0; pwA += (a.position || 0) * (a.impressions || 0); }
      if (b) { iB += b.impressions || 0; cB += b.clicks || 0; pwB += (b.position || 0) * (b.impressions || 0); }
      if (a && b && a.position && b.position) { const dlt = b.position - a.position; if (dlt >= 3) lost.push({ keyword: k.kw, volume: k.v, a: r1(a.position), b: r1(b.position) }); else if (dlt <= -3) gained.push({ keyword: k.kw, volume: k.v, a: r1(a.position), b: r1(b.position) }); }
      else if (a && !b && (a.impressions || 0) >= 50) lost.push({ keyword: k.kw, volume: k.v, a: r1(a.position), b: null });
    }
    const pct = (x, y) => x ? Math.round(100 * (y - x) / x) : null;
    // Share of the narrative's searches (impressions or clicks per month ÷ searches
    // per month): separates losing ground from a market that simply searched less.
    const shA = sA ? (iA * 30 / dA) / sA : null, shB = sB ? (iB * 30 / dB) / sB : null;
    const csA = sA ? (cA * 30 / dA) / sA : null, csB = sB ? (cB * 30 / dB) / sB : null;
    const gscMom = gA ? { impressions_a: Math.round(iA), impressions_b: Math.round(iB), clicks_a: Math.round(cA), clicks_b: Math.round(cB), impressions_change: pct(iA, iB), clicks_change: pct(cA, cB),
      searches_a: Math.round(sA), searches_b: Math.round(sB), demand_change: pct(sA, sB),
      impression_share_a: shA != null ? r2(100 * shA) : null, impression_share_b: shB != null ? r2(100 * shB) : null, impression_share_change: shA ? Math.round(100 * (shB - shA) / shA) : null,
      click_share_a: csA != null ? r2(100 * csA) : null, click_share_b: csB != null ? r2(100 * csB) : null, click_share_change: csA ? Math.round(100 * (csB - csA) / csA) : null,
      position_a: iA ? r1(pwA / iA) : null, position_b: iB ? r1(pwB / iB) : null } : null;
    // like-for-like A → B share for every brand, on the narrative's keywords the trend measured
    const tk = kws.filter(k => trend[k.kw]).map(k => ({ v: k.v, posA: trend[k.kw].A, posB: trend[k.kw].B }));
    const like = tk.length >= 3 ? { keywords: tk.length, of: kws.length, method: Object.values(trend)[0] ? Object.values(trend)[0].method : '', A: Object.fromEntries(allD.map(d => [d, sovOfPos(tk.map(x => ({ v: x.v, pos: x.posA })), d)])), B: Object.fromEntries(allD.map(d => [d, sovOfPos(tk.map(x => ({ v: x.v, pos: x.posB })), d)])) } : null;
    const leads = n.brand_sov >= (n.leader_sov || 0) && n.brand_sov > 0;
    // falling = behind, OR losing SHARE of the narrative's searches (≥ 10% relative),
    // OR average position worse by ≥ 1.5, OR like-for-like share down ≥ 1 pt
    const falling = !leads || (gscMom && ((gscMom.impression_share_change != null && gscMom.impression_share_change <= -10) || (gscMom.click_share_change != null && gscMom.click_share_change <= -10) || (gscMom.position_a && gscMom.position_b && gscMom.position_b - gscMom.position_a >= 1.5))) || (like && like.B[domain] - like.A[domain] <= -1);
    n.status = leads ? (falling ? 'leading but falling' : 'leading') : 'trailing';
    n.momentum = { gsc: gscMom, like_for_like: like, lost: lost.sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 8), gained: gained.sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 5) };
    // how each competitor fares here: share now (live) and like-for-like change
    n.competitors = competitors.map(d => ({ domain: d, sov: n.sov[d], est_clicks: n.est_clicks[d], change: like ? r2(like.B[d] - like.A[d]) : null })).sort((a, b) => b.sov - a.sov);
    if (!falling) continue;
    // WHY — evidence computed per keyword
    const why = [];
    if (!leads) why.push({ code: 'behind the leader', evidence: `${(n.leader || '').split('.')[0]} holds ${n.leader_sov}% of this narrative's share against your ${n.brand_sov}% (live Google, same page for every brand).` });
    if (gscMom && ((gscMom.impression_share_change != null && gscMom.impression_share_change <= -10) || (gscMom.click_share_change != null && gscMom.click_share_change <= -10))) why.push({ code: 'losing share of searches', evidence: `Demand for this narrative moved ${gscMom.demand_change != null ? (gscMom.demand_change >= 0 ? '+' : '') + gscMom.demand_change + '%' : 'n/a'} (${fmtN(gscMom.searches_a)} → ${fmtN(gscMom.searches_b)} searches/mo), but your share of those searches fell faster: impression share ${gscMom.impression_share_a}% → ${gscMom.impression_share_b}% (${gscMom.impression_share_change}%), click share ${gscMom.click_share_a}% → ${gscMom.click_share_b}% (${gscMom.click_share_change}%).` });
    if (gscMom && gscMom.position_a && gscMom.position_b && gscMom.position_b - gscMom.position_a >= 1.5) why.push({ code: 'average position worse', evidence: `Average Search Console position ${gscMom.position_a} → ${gscMom.position_b} on this narrative's keywords.` });
    if (lost.length) why.push({ code: 'keywords slipped', evidence: `${lost.length} keywords lost 3+ places or dropped out: ${lost.slice(0, 4).map(x => `"${x.keyword}" ${x.a} → ${x.b ?? 'gone'}`).join(', ')}.` });
    const above = kws.map(k => { if (!k.l) return null; const me = ectrOf(k.l, domain); const best = competitors.map(d => ({ d, c: ectrOf(k.l, d), pos: (k.l.competitors_abs || {})[d] || (k.l.competitors || {})[d] })).filter(x => x.c > me).sort((a, b) => b.c - a.c)[0]; return best ? { keyword: k.kw, volume: k.v, by: best.d, their: best.pos, yours: k.l.absolute_position || k.l.position || null } : null; }).filter(Boolean).sort((a, b) => (b.volume || 0) - (a.volume || 0));
    if (above.length) { const who = Object.entries(above.reduce((m, x) => (m[x.by] = (m[x.by] || 0) + (x.volume || 0), m), {})).sort((a, b) => b[1] - a[1]); why.push({ code: 'competitors above you', evidence: `On ${above.length} of ${kws.length} keywords a competitor out-ranks you — mostly ${who.slice(0, 3).map(([d, v]) => `${d.split('.')[0]} (${fmtN(v)} searches/mo)`).join(', ')}. Biggest: ${above.slice(0, 3).map(x => `"${x.keyword}" (${x.by.split('.')[0]} #${x.their ?? '—'} vs you ${x.yours ?? 'not in top 20'})`).join(', ')}.` }); }
    const noOrganic = kws.filter(k => k.l && !k.l.position);
    if (noOrganic.length >= 2) why.push({ code: 'no organic listing', evidence: `${noOrganic.length} keywords show you only in the product carousel or not at all (no organic page in the top 20): ${noOrganic.slice(0, 4).map(k => `"${k.kw}"`).join(', ')}.` });
    const erratic = kws.filter(k => problemBy.has(k.kw));
    if (erratic.length) why.push({ code: 'unstable rankings', evidence: `${erratic.length} keywords rank erratically (${[...new Set(erratic.flatMap(k => problemBy.get(k.kw).causes.map(c => c.code)))].slice(0, 3).join(', ')}).` });
    if (like) { const up = n.competitors.filter(c => c.change != null && c.change >= 1).slice(0, 3); if (up.length) why.push({ code: 'competitors gaining', evidence: `Like-for-like on ${like.keywords} keywords: ${up.map(c => `${c.domain.split('.')[0]} ${c.change > 0 ? '+' : ''}${c.change} pts`).join(', ')} while you moved ${r2(like.B[domain] - like.A[domain])} pts.` }); }
    const leaderUrls = above.filter(x => x.by === n.leader).map(x => ((Lc(x.keyword) || {}).top || []).find(t => t.domain === x.by || String(t.domain).endsWith('.' + x.by))).filter(Boolean).map(t => urlType(t.url));
    if (leaderUrls.length >= 2) { const tally = leaderUrls.reduce((m, t) => (m[t] = (m[t] || 0) + 1, m), {}); const top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]; why.push({ code: 'page type', evidence: `${(n.leader || '').split('.')[0]} wins these with ${top[0]} pages (${top[1]} of ${leaderUrls.length}).` }); }
    // WHAT TO DO — from the evidence
    const todo = [];
    if (noOrganic.length) todo.push(`Build or optimise an organic page for ${noOrganic.slice(0, 3).map(k => `"${k.kw}"`).join(', ')}${noOrganic.length > 3 ? ` and ${noOrganic.length - 3} more` : ''} — you only appear in the product carousel there.`);
    if (above.length) todo.push(`Out-rank ${above.slice(0, 3).map(x => x.by.split('.')[0]).filter((v, i, a) => a.indexOf(v) === i).join(' / ')} on the ${Math.min(above.length, 10)} highest-volume keywords they lead: match their page type, answer the query more completely, add internal links and 3–5 relevant backlinks per page.`);
    if (lost.length) todo.push(`Recover the slipped keywords (${lost.slice(0, 3).map(x => `"${x.keyword}"`).join(', ')}): check the ranking URL did not change, the page still targets the query, and fix its open audit issues.`);
    if (erratic.length) todo.push(`Stabilise the ${erratic.length} erratic keywords first (see Problem keywords) — cannibalisation and URL switches cost the most here.`);
    // LEAD scenario: you one place above the best competitor on every keyword you trail
    let curE = 0, leadE = 0, den = 0, toWin = 0; const kdW = [];
    for (const k of kws) {
      den += k.v * CTR1;
      const me = k.l ? ectrOf(k.l, domain) : 0; curE += k.v * me;
      const comp = k.l ? Math.max(0, ...competitors.map(d => ectrOf(k.l, d))) : 0;
      if (k.l && comp > me) {
        const bestPos = Math.min(...competitors.map(d => (k.l.competitors_abs || {})[d] || (k.l.competitors || {})[d] || 99));
        const target = Math.max(1, (bestPos < 99 ? bestPos : 4) - 1);
        leadE += k.v * Math.max(me, ctr(target)); toWin++; if (k.kd != null) kdW.push(k.kd);
      } else leadE += k.v * me;
    }
    const leadSov = r2(100 * leadE / (den || 1));
    const months = kdW.length ? P.KD_MONTHS(q(kdW, 0.5)) : 3;
    n.lead = { sov_now: n.brand_sov, sov_if_lead: leadSov, leader_sov: n.leader_sov, gain_pts: r2(leadSov - n.brand_sov), gain_clicks: Math.round((leadE - curE) * calib), keywords_to_win: toWin, months, beats_leader: leadSov > (n.leader_sov || 0),
      basis: 'you placed one position above the best competitor on every keyword in this narrative where one out-ranks you today; same live pages and CTR curve, clicks calibrated ×' + r2(calib) };
    // RECOVER: back to period A's share of this narrative's searches (exact data)
    if (gscMom && gscMom.click_share_a != null && gscMom.click_share_b != null && gscMom.searches_b) {
      const regain = Math.max(0, (gscMom.click_share_a - gscMom.click_share_b) / 100 * gscMom.searches_b);
      const regainImp = Math.max(0, ((gscMom.impression_share_a || 0) - (gscMom.impression_share_b || 0)) / 100 * gscMom.searches_b);
      n.recover = { clicks: Math.round(regain), impressions: Math.round(regainImp), click_share: gscMom.click_share_a, impression_share: gscMom.impression_share_a,
        basis: `your period-A share of this narrative's searches applied to today's demand (${fmtN(gscMom.searches_b)} searches/mo), from Search Console and Google Ads — exact, not modelled` };
    }
    n.why = why; n.todo = todo; n.above = above.slice(0, 12);
  }

  /* 8. LOCAL SEO ------------------------------------------------------------------------- */
  const cities = K.cityList(iso2);
  const localRows = [...new Set([...local].map(canonOf))].filter(kw => onTopic(kw)).map(kw => {
    const l = Lc(kw), r = rowOf(kw), v = volOf(kw) || 0;
    const city = cities.find(c => ` ${kw} `.includes(` ${c} `)) || (LOCAL_RE.test(kw) ? 'near me / generic' : 'other');
    return { keyword: kw, city, volume: v, live: l ? l.position : null, in_local_pack: l ? !!l.in_local_pack : null, products: l ? l.products : null, pack: l ? (l.local_pack || []).map(x => x.title || x.domain) : [], checked: !!l,
      top: l ? (l.top || []).slice(0, 3).map(t => t.domain) : [], gsc: gBq.get(kw) ? gBq.get(kw).position : null, branded: !!r.branded };
  }).filter(r => r.volume > 0).sort((a, b) => b.volume - a.volume);
  const byCity = new Map();
  for (const r of localRows) {
    const c = byCity.get(r.city) || byCity.set(r.city, { city: r.city, keywords: 0, demand: 0, ranked: 0, top3: 0, pack: 0, checked: 0, rivals: {} }).get(r.city);
    c.keywords++; c.demand += r.volume; if (r.checked) c.checked++; if (r.live) c.ranked++; if (r.live && r.live <= 3) c.top3++; if (r.in_local_pack) c.pack++;
    for (const d of r.top) if (!(d === domain || d.endsWith('.' + domain))) c.rivals[d] = (c.rivals[d] || 0) + 1;
  }
  const cityRows = [...byCity.values()].map(c => ({ ...c, rivals: Object.entries(c.rivals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d, n]) => ({ domain: d, appearances: n })) })).sort((a, b) => b.demand - a.demand);
  const brandPages = pages.filter(p => { const h = C.hostOf(p.url); return h === domain || h.endsWith('.' + domain); });
  const cityPages = brandPages.filter(p => cities.some(c => c.length > 3 && strip(p.url).includes(c.replace(/\s+/g, '-'))));
  const locator = brandPages.filter(p => /dealer|store-locator|locate|showroom|find-a|near-me|outlet/i.test(p.url));
  const lbSchema = brandPages.filter(p => /LocalBusiness|AutoDealer|Store|AutomotiveBusiness|AutoRepair/i.test(p.schema_types || ''));
  const lc = localRows.filter(r => r.checked);
  const packRate = lc.length ? Math.round(100 * lc.filter(r => r.in_local_pack).length / lc.length) : null;
  const rankRate = lc.length ? Math.round(100 * lc.filter(r => r.live && r.live <= 10).length / lc.length) : null;
  const strengths = [], weaknesses = [];
  (rankRate != null && rankRate >= 40 ? strengths : weaknesses).push(`Page-1 organic on ${rankRate ?? '—'}% of local searches checked live (${lc.length}).`);
  (packRate != null && packRate >= 30 ? strengths : weaknesses).push(`In the Google local pack on ${packRate ?? '—'}% of local searches checked live.`);
  (cityPages.length >= 5 ? strengths : weaknesses).push(`${cityPages.length} city pages found in the crawl sample.`);
  (locator.length ? strengths : weaknesses).push(locator.length ? `Dealer / store-locator pages exist (${locator.slice(0, 2).map(p => p.url).join(', ')}).` : 'No dealer / store-locator page found in the crawl sample.');
  (lbSchema.length ? strengths : weaknesses).push(lbSchema.length ? `LocalBusiness-type schema on ${lbSchema.length} pages.` : 'No LocalBusiness / AutoDealer schema found.');
  const localGain = localRows.filter(r => !r.branded).reduce((s, r) => s + clicks(r.volume, Math.max(0, ctr(3) - ctr(r.live))), 0);
  const localSov = localRows.filter(r => !r.branded).reduce((s, r) => s + sovPts(r.volume, Math.max(0, ctr(3) - ctr(r.live))), 0);
  const localPlan = [
    !locator.length && 'Publish a dealer / store-locator with one crawlable page per dealer (address, phone, hours, map, models in stock).',
    cityPages.length < 5 && `Create city landing pages for the top-demand cities (${cityRows.filter(c => c.city !== 'near me / generic' && c.city !== 'other').slice(0, 6).map(c => c.city).join(', ')}) — unique content, local offers, dealer list, FAQs.`,
    'Claim and optimise a Google Business Profile for every dealer/showroom: correct primary category, products, photos, weekly posts, review requests.',
    !lbSchema.length && 'Add LocalBusiness / AutoDealer schema (NAP, geo, openingHours) on each dealer page.',
    'Build local citations (Justdial, Sulekha, IndiaMART, Google Maps) with the same NAP as the dealer pages.',
    'Link city pages from the main navigation / footer and from product pages ("available in <city>").'
  ].filter(Boolean);

  /* 9. one model pass for the explanatory text (numbers stay code-computed) -------------- */
  // Warm-only (during the crawl): the live rank check and Search Console reads above are
  // now in the cache; the real build after the audits reads them instantly.
  if (input.warmOnly) return { warm: true, checked: L.size };
  let text = null;
  // The two writing passes are independent — run them at the same time.
  const needWhy = narratives.filter(n => Array.isArray(n.why) && n.why.length);
  const focusedP = needWhy.length && C.available().ai ? (async () => {
    const llm = require('./llm'), models = require('./models');
    return llm.runAgent('strategy', models.assignment().strategy,
      'You are a senior SEO strategist. Use ONLY the evidence given; cite its numbers; never invent keywords, competitors or figures. JSON only.',
      `Brand: ${project.brand}. Category: ${project.category}.\nNarratives where the brand is falling or behind:\n${JSON.stringify(needWhy.map(n => ({ narrative: n.narrative, status: n.status, brand_sov: n.brand_sov, leader: n.leader, leader_sov: n.leader_sov, search_console: n.momentum && n.momentum.gsc, competitors: (n.competitors || []).slice(0, 4).map(c => ({ domain: c.domain, sov: c.sov, change: c.change })), evidence: n.why.map(w => `${w.code}: ${w.evidence}`), recover_clicks: n.recover && n.recover.clicks, lead: n.lead && { sov_if_lead: n.lead.sov_if_lead, keywords_to_win: n.lead.keywords_to_win } })))}\n\n` +
      'Return {"narratives":[{"narrative":"exact name","why_falling":"2-3 sentences on the real reason, citing the evidence","lead_plan":["4 ordered, concrete steps to win back / take the lead"]}]} — one entry for EVERY narrative above.',
      { maxTokens: 6000, effort: 'medium', timeoutMs: 150000 });
  })().catch(e => { notes.push(`Narrative writer: ${e.message} — evidence-based plan shown.`); return null; }) : Promise.resolve(null);
  if (C.available().ai) {
    progress('Writing narrative and diagnosis notes…');
    try {
      const llm = require('./llm'), models = require('./models');
      const ev = {
        brand: project.brand, category: project.category,
        problems: probTop.slice(0, 12).map(p => ({ keyword: p.keyword, median: p.median, best: p.best, worst: p.worst, days_seen: p.days_seen, causes: p.causes.map(c => `${c.code}: ${c.evidence}`) })),
        narratives: narratives.map(n => ({ narrative: n.narrative, status: n.status, demand: n.demand, avg_kd: n.avg_kd, brand_sov: n.brand_sov, leader: n.leader, leader_sov: n.leader_sov, horizon: n.horizon, brand_striking: n.brand_striking, examples: n.examples,
          search_console: n.momentum && n.momentum.gsc, competitors: (n.competitors || []).slice(0, 4).map(c => ({ domain: c.domain, sov: c.sov, change: c.change })), why: (n.why || []).map(w => `${w.code}: ${w.evidence}`), lead: n.lead ? { sov_if_lead: n.lead.sov_if_lead, gain_clicks: n.lead.gain_clicks, keywords_to_win: n.lead.keywords_to_win, months: n.lead.months } : undefined })),
        local: { cities: cityRows.slice(0, 8).map(c => ({ city: c.city, demand: c.demand, ranked: c.ranked, pack: c.pack, checked: c.checked })), strengths, weaknesses },
        competitors: byComp.map(c => ({ domain: c.domain, keywords: c.keywords, demand: c.demand, sov_pts: c.sov_pts, authority: c.authority, narratives: c.narratives.map(n => n.narrative), top: c.top.slice(0, 4).map(t => t.keyword) }))
      };
      const r = await llm.runAgent('strategy', models.assignment().strategy,
        'You are a senior SEO strategist. Use ONLY the evidence given; never invent numbers, keywords or causes. JSON only.',
        `EVIDENCE:\n${JSON.stringify(ev)}\n\nReturn {"problems":[{"keyword":"...","diagnosis":"2 sentences on the real reason, citing the evidence","solution":["3 concrete steps"]}],` +
        `"narratives":[{"narrative":"exact name","play":"short-term or long-term play in 2 sentences","actions":["3 actions"],"why_falling":"ONLY for status trailing or leading but falling: 2-3 sentences on the real reason, citing the evidence","lead_plan":["ONLY for those: 4 ordered steps to take the lead"]}],` +
        `"local":{"summary":"2 sentences","actions":["5 steps in order"]},"competitors":[{"domain":"...","why_strong":"1 sentence","counter":"1-2 sentences"}]}`,
        { maxTokens: 7000, effort: 'medium', timeoutMs: 150000 });
      text = r.data || null;
      if (text) {
        const okK = new Set(probTop.map(p => p.keyword)), okN = new Set(narratives.map(n => n.narrative)), okD = new Set(competitors);
        text.problems = (text.problems || []).filter(x => okK.has(K.norm(x.keyword)));
        text.narratives = (text.narratives || []).filter(x => okN.has(x.narrative));
        text.competitors = (text.competitors || []).filter(x => okD.has(String(x.domain).replace(/^www\./, '')));
        text.model = (r.meta || {}).model || r.model || (models.assignment().strategy || {}).name || '';
      }
    } catch (e) { notes.push(`Insight writer: ${e.message} — evidence-based notes only.`); }
  }
  if (text) {
    for (const p of probTop) { const t = (text.problems || []).find(x => K.norm(x.keyword) === p.keyword); if (t) { p.diagnosis = t.diagnosis; p.solution = t.solution; } }
    for (const n of narratives) { const t = (text.narratives || []).find(x => x.narrative === n.narrative); if (t) { n.play = t.play; n.actions = t.actions; if (n.why && t.why_falling) n.why_summary = t.why_falling; if (n.why && Array.isArray(t.lead_plan) && t.lead_plan.length) n.lead_plan = t.lead_plan; } }
    for (const c of byComp) { const t = (text.competitors || []).find(x => String(x.domain).replace(/^www\./, '') === c.domain); if (t) { c.why_strong = t.why_strong; c.counter = t.counter; } }
  }
  // Falling narratives: their focused pass ran alongside the main one; its answer wins.
  const fr = await focusedP;
  for (const t of ((fr && fr.data || {}).narratives || [])) { const n = needWhy.find(x => x.narrative === t.narrative); if (n) { if (t.why_falling) n.why_summary = t.why_falling; if (Array.isArray(t.lead_plan) && t.lead_plan.length) n.lead_plan = t.lead_plan; } }

  return {
    generated: new Date().toISOString(), calib: r2(calib), sov_denominator: Math.round(D), curve_ctr1: r2(CTR1), buckets: buckets.map(b => ({ name: b.name, signals: b.signals, why: b.why || '' })),
    live: { checked: L.size, requested: toCheck.length, seconds: live.seconds || null, reused: live.reused || 0, apify: await apifyCheck, agreement: live.agreement || null, notes: live.notes || [], device, source: 'probe/rankcheck.py — rank_check(keywords, domain, …)' },
    market, calib_source: bB && bB.clicks > 0 ? 'search console' : input.organicEtv > 0 ? 'estimate' : 'none',
    ranked: { total: rankedRows.length, est_clicks: estTot, distribution: dist, reconciliation, narratives: rankedNarr, rows: rankedRows.slice(0, 3000) },
    opportunities: { total: opp.length, quick_wins: qw.length, gain_clicks: opp.reduce((s, o) => s + o.gain_clicks, 0), quick_gain: qw.reduce((s, o) => s + o.gain_clicks, 0), quick_sov: r2(qw.reduce((s, o) => s + o.sov_pts, 0)), rows: oppTop },
    problems: { total: problems.length, gain_clicks: probTop.reduce((s, p) => s + p.gain_clicks, 0), sov_pts: r2(probTop.reduce((s, p) => s + p.sov_pts, 0)), causes: Object.entries(probTop.flatMap(p => p.causes.map(c => c.code)).reduce((m, c) => (m[c] = (m[c] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]), rows: probTop },
    competitors: { total: strong.length, by: byComp, keywords: compKeywords, brand_authority: links && links.brand ? { rank: links.brand.rank ?? null, refdomains: links.brand.refdomains ?? null } : null, rows: strong.slice(0, 200) },
    narratives: { rows: narratives, domains: allD, checked: checkedDates[0], keywords: nChecked, of: nkw.length, method: 'live Google (DataForSEO live SERP), the same page for every brand: organic at its on-screen position or its share of the product carousel' },
    local: { rows: localRows.slice(0, 300), cities: cityRows, strengths, weaknesses, plan: (text && text.local && text.local.actions && text.local.actions.length ? text.local.actions : localPlan), summary: text && text.local ? text.local.summary : '', gain_clicks: localGain, sov_pts: r2(localSov),
      site: { city_pages: cityPages.length, locator: locator.map(p => p.url).slice(0, 5), local_schema: lbSchema.length }, pack_rate: packRate, rank_rate: rankRate },
    model: text ? text.model : null, notes
  };
}

module.exports = { liveRanks, build, makeBucketer, DEFAULT_BUCKETS };
