// Every external data source SEOAudit++ reads, behind one module.
//
//   DataForSEO — keyword universe, live + historical SERPs, ranked keywords per
//                domain, backlinks, spam scores, trends, autocomplete.
//   Ahrefs     — DR, organic keywords AT A DATE (the competitor side of a period
//                comparison), referring domains + history, broken backlinks.
//   Semrush    — cross-check layer (domain ranks / organic positions).
//   Windsor.ai — the brand's own Search Console + GA4, scoped server-side with
//                select_accounts (never the whole workspace).
//   PageSpeed  — Core Web Vitals field data (CrUX) + Lighthouse lab.
//   Apify      — Google SERP actor and a crawler fallback when a site refuses
//                our own Scrapy crawler.
//
// Every call is cached in SQLite with a TTL, so the same brief re-run does not
// re-bill. A source that is not configured returns null — callers record that
// as a gap, never as a zero.
const keys = require('./keys');
const { request, cached, sleep } = require('./http');

const DAY = 86400000;
const spend = { dfs: 0 };
// Live health from the last connection test / first hard failure. A connector
// that is configured but refusing (unfunded, wrong plan) is treated as absent,
// so a run does not spend minutes collecting 120 identical refusals.
const health = {};
const PERMANENT = /payment required|insufficient (plan|funds|credit)|balance|not authorized|unauthori[sz]ed|invalid api key|wrong key/i;
function trip(name, e) { if (PERMANENT.test(String(e && e.message))) health[name] = { ok: false, detail: e.message, at: Date.now() }; }
function guard(name) { if (health[name] && health[name].ok === false) throw new Error(`${name} unavailable: ${health[name].detail}`); }

// ---- locale -------------------------------------------------------------------
const COUNTRIES = {
  india: [2356, 'in', 'in'], 'united states': [2840, 'us', 'us'], usa: [2840, 'us', 'us'], us: [2840, 'us', 'us'],
  'united kingdom': [2826, 'gb', 'uk'], uk: [2826, 'gb', 'uk'], canada: [2124, 'ca', 'ca'], australia: [2036, 'au', 'au'],
  germany: [2276, 'de', 'de'], france: [2250, 'fr', 'fr'], singapore: [2702, 'sg', 'sg'], uae: [2784, 'ae', 'ae'],
  'united arab emirates': [2784, 'ae', 'ae'], japan: [2392, 'jp', 'jp'], brazil: [2076, 'br', 'br'], spain: [2724, 'es', 'es'],
  italy: [2380, 'it', 'it'], indonesia: [2360, 'id', 'id'], malaysia: [2458, 'my', 'my'], 'saudi arabia': [2682, 'sa', 'sa'],
  saudi: [2682, 'sa', 'sa'], philippines: [2608, 'ph', 'ph'], 'south africa': [2710, 'za', 'za'], qatar: [2634, 'qa', 'qa'],
  'sri lanka': [2144, 'lk', 'lk'], bangladesh: [2050, 'bd', 'bd'], nepal: [2524, 'np', 'np'], kuwait: [2414, 'kw', 'kw'],
  netherlands: [2528, 'nl', 'nl'], mexico: [2484, 'mx', 'mx'], 'new zealand': [2554, 'nz', 'nz'], ireland: [2372, 'ie', 'ie']
};
function locale(geo) {
  const g = String(geo || 'India').toLowerCase();
  for (const [k, v] of Object.entries(COUNTRIES)) if (g.includes(k)) return { code: v[0], iso2: v[1], semrush: v[2], name: k };
  return { code: 2356, iso2: 'in', semrush: 'in', name: 'india' };
}

const hostOf = u => {
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase(); }
  catch { return String(u || '').replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, '').toLowerCase(); }
};
const ymd = d => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);

/* ============================================================================
   DATAFORSEO
   ==========================================================================*/
const hasDFS = () => !!keys.dfsCreds();
// Live data only: DataForSEO answers are reused for at most a day (results
// pages for one run, 3 h); only PAST data (historical snapshots / series) keeps longer.
async function dfsPost(endpoint, task, { ttl = DAY, timeoutMs = 120000 } = {}) {
  const c = keys.dfsCreds();
  if (!c) return null;
  guard('dataforseo');
  return cached('dfs', [endpoint, task], ttl, async () => {
    const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
    const r = await request(`https://api.dataforseo.com${endpoint}`, {
      method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, body: [task], timeoutMs
    });
    const j = r.json;
    if (!j) throw new Error(`DataForSEO ${endpoint}: HTTP ${r.status}`);
    if (j.status_code !== 20000) { const e = new Error(`DataForSEO: ${j.status_message}`); trip('dataforseo', e); throw e; }
    spend.dfs += Number(j.cost) || 0;
    const t = (j.tasks || [])[0] || {};
    if (t.status_code && t.status_code >= 40000) { const e = new Error(`DataForSEO ${endpoint}: ${t.status_message}`); trip('dataforseo', e); throw e; }
    return t.result || [];
  });
}
const items = r => (r && r[0] && r[0].items) || [];

function kwRow(i, source) {
  const ki = i.keyword_info || i.keyword_data?.keyword_info || {};
  const kp = i.keyword_properties || i.keyword_data?.keyword_properties || {};
  const si = i.search_intent_info || i.keyword_data?.search_intent_info || {};
  return {
    keyword: String(i.keyword || i.keyword_data?.keyword || '').toLowerCase().trim(),
    volume: ki.search_volume ?? null, cpc: ki.cpc ?? null, competition: ki.competition ?? null,
    kd: kp.keyword_difficulty || null,   // 0 means "no data" there, not an easy keyword
    intent: si.main_intent || '',
    monthly: Array.isArray(ki.monthly_searches) ? ki.monthly_searches.map(m => ({ y: m.year, m: m.month, v: m.search_volume })) : null,
    serp_types: (i.serp_info && i.serp_info.serp_item_types) || null,
    sources: [source]
  };
}

// Raw DataForSEO call that also returns the call's cost (AI search sampling budgets on it).
async function dfsRaw(method, endpoint, task, { ttl = 0, timeoutMs = 180000 } = {}) {
  const c = keys.dfsCreds(); if (!c) throw new Error('DataForSEO is not configured');
  guard('dataforseo');
  const go = async () => {
    const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
    const r = await request(`https://api.dataforseo.com${endpoint}`, { method, headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? [task] : undefined, timeoutMs });
    const jj = r.json;
    if (!jj) throw new Error(`DataForSEO ${endpoint}: HTTP ${r.status}`);
    if (jj.status_code !== 20000) throw new Error(`DataForSEO: ${jj.status_message}`);
    const t = (jj.tasks || [])[0] || {};
    if (t.status_code && t.status_code >= 40000) throw new Error(`DataForSEO ${endpoint}: ${t.status_message}`);
    spend.dfs += Number(jj.cost) || 0;
    return { result: t.result || [], cost: Number(t.cost ?? jj.cost) || 0 };
  };
  return ttl > 0 ? cached('dfs', [method, endpoint, task], ttl, go) : go();
}
// The real site of a results-page item (see real_site in probe/serp_dfs.py): most items now carry
// Google's own redirect, and the site is only in `breadcrumb` or `website_name`.
const SOCIAL_NAMES = { facebook: 'facebook.com', youtube: 'youtube.com', pinterest: 'pinterest.com', instagram: 'instagram.com', linkedin: 'linkedin.com', reddit: 'reddit.com', quora: 'quora.com', x: 'x.com', tiktok: 'tiktok.com' };
function realSite(it) {
  const url = it.url || '', d = hostOf(it.domain || url), isG = /^google\.[a-z.]+$/.test(d || '');
  if (!url.includes('/goto?') && !(isG && it.breadcrumb)) return [d, url];
  const bc = String(it.breadcrumb || '').split(' ')[0].trim();
  if (bc) { const full = /^http/.test(bc) ? bc : `https://${bc}`, h = hostOf(full); if (h && !/^google\.[a-z.]+$/.test(h)) return [h, full]; }
  const name = String(it.website_name || '').trim().split(/\s*[·\u00a0]+\s*/)[0].toLowerCase();
  return SOCIAL_NAMES[name] ? [SOCIAL_NAMES[name], `https://${SOCIAL_NAMES[name]}/`] : ['', ''];
}
const dfs = {
  async get(endpoint) { return (await dfsRaw('GET', endpoint, null, { ttl: DAY })).result; },
  async post(endpoint, task, { ttl = 0 } = {}) { return dfsRaw('POST', endpoint, task, { ttl }); },
  async keywordIdeas(seeds, loc, lang = 'en', limit = 300) {
    const r = await dfsPost('/v3/dataforseo_labs/google/keyword_ideas/live', {
      keywords: seeds.slice(0, 20), location_code: loc, language_code: lang, limit, include_serp_info: true,
      order_by: ['keyword_info.search_volume,desc']
    });
    return r && items(r).map(i => kwRow(i, 'dfs:ideas'));
  },
  async keywordSuggestions(seed, loc, lang = 'en', limit = 200) {
    const r = await dfsPost('/v3/dataforseo_labs/google/keyword_suggestions/live', {
      keyword: seed, location_code: loc, language_code: lang, limit, include_serp_info: true, order_by: ['keyword_info.search_volume,desc']
    });
    return r && items(r).map(i => kwRow(i, 'dfs:suggestions'));
  },
  async relatedKeywords(seed, loc, lang = 'en', limit = 200) {
    const r = await dfsPost('/v3/dataforseo_labs/google/related_keywords/live', {
      keyword: seed, location_code: loc, language_code: lang, depth: 2, limit, include_serp_info: true
    });
    return r && items(r).map(i => kwRow(i, 'dfs:related'));
  },
  async keywordsForSite(domain, loc, lang = 'en', limit = 300) {
    const r = await dfsPost('/v3/dataforseo_labs/google/keywords_for_site/live', {
      target: domain, location_code: loc, language_code: lang, limit, order_by: ['keyword_info.search_volume,desc']
    });
    return r && items(r).map(i => kwRow(i, 'dfs:site'));
  },
  // Keywords a domain ranks for NOW, with position + URL + estimated traffic.
  async rankedKeywords(domain, loc, lang = 'en', limit = 1000) {
    const r = await dfsPost('/v3/dataforseo_labs/google/ranked_keywords/live', {
      target: domain, location_code: loc, language_code: lang, limit, order_by: ['keyword_data.keyword_info.search_volume,desc'],
      filters: [['ranked_serp_element.serp_item.rank_group', '<=', 30]]
    });
    return r && items(r).map(i => {
      const row = kwRow(i.keyword_data || {}, 'dfs:ranked');
      const s = (i.ranked_serp_element || {}).serp_item || {};
      return { ...row, position: s.rank_group ?? null, url: s.url || '', etv: s.etv ?? null, serp_type: s.type || '' };
    });
  },
  // The same list, paged, with the domain's true total: a 1,000 cap sorted by volume hides everything
  // smaller (Komaki's list stopped at 320 searches a month, TVS's at 6,600).
  async rankedKeywordsAll(domain, loc, lang = 'en', { pages = 1 } = {}) {
    const rows = []; let total = null;
    for (let p = 0; p < pages; p++) {
      const r = await dfsPost('/v3/dataforseo_labs/google/ranked_keywords/live', { target: domain, location_code: loc, language_code: lang, limit: 1000, offset: p * 1000, order_by: ['keyword_data.keyword_info.search_volume,desc'], filters: [['ranked_serp_element.serp_item.rank_group', '<=', 30]] });
      if (r && r[0] && r[0].total_count != null) total = r[0].total_count;
      const got = (r ? items(r) : []).map(i => { const row = kwRow(i.keyword_data || {}, 'dfs:ranked'), v = (i.ranked_serp_element || {}).serp_item || {}; return { ...row, position: v.rank_group ?? null, url: v.url || '', etv: v.etv ?? null, serp_type: v.type || '' }; });
      rows.push(...got);
      if (got.length < 1000 || (total != null && rows.length >= total)) break;
    }
    return { rows, total };
  },
  // A domain's position in DataForSEO's ranking database for EXACTLY these
  // keywords (not its top-N by volume) — the same source and method for every
  // domain, so shares are comparable. Absent = not in the top 100.
  async rankedFor(domain, keywords, loc, lang = 'en') {
    const out = {};
    for (let i = 0; i < keywords.length; i += 200) {
      const chunk = keywords.slice(i, i + 200);
      const r = await dfsPost('/v3/dataforseo_labs/google/ranked_keywords/live', {
        target: domain, location_code: loc, language_code: lang, limit: 1000, load_rank_absolute: true,
        filters: [['keyword_data.keyword', 'in', chunk]]
      }, { ttl: DAY });
      for (const it of items(r)) {
        const k = String((it.keyword_data || {}).keyword || '').toLowerCase();
        const sv = (it.ranked_serp_element || {}).serp_item || {};
        if (!k) continue;
        const cur = out[k];
        if (!cur || (sv.rank_group || 999) < cur.position) out[k] = { position: sv.rank_group ?? null, absolute: sv.rank_absolute ?? null, url: sv.url || '', type: sv.type || '', checked: ((it.ranked_serp_element || {}).last_updated_time || '').slice(0, 10) };
      }
    }
    return out;
  },
  async bulkDifficulty(keywords, loc, lang = 'en') {
    const out = {};
    for (let i = 0; i < keywords.length; i += 1000) {
      const r = await dfsPost('/v3/dataforseo_labs/google/bulk_keyword_difficulty/live', { keywords: keywords.slice(i, i + 1000), location_code: loc, language_code: lang });
      for (const it of items(r)) out[it.keyword] = it.keyword_difficulty;
    }
    return out;
  },
  async searchIntent(keywords, lang = 'en') {
    const out = {};
    for (let i = 0; i < keywords.length; i += 1000) {
      const r = await dfsPost('/v3/dataforseo_labs/google/search_intent/live', { keywords: keywords.slice(i, i + 1000), language_code: lang });
      for (const it of items(r)) out[it.keyword] = (it.keyword_intent || {}).label || '';
    }
    return out;
  },
  // Google Ads volumes with 12 monthly points — the basis of "emerging".
  async searchVolume(keywords, loc, lang = 'en') {
    const out = {};
    // Google Ads refuses the WHOLE batch if one keyword breaks its rules
    // (≤80 characters, ≤10 words, no symbols), so those are left out up front.
    keywords = [...new Set(keywords.map(k => String(k).toLowerCase().trim()))]
      .filter(k => k && k.length <= 80 && k.split(/\s+/).length <= 10 && !/[!@%,*=<>;\\^{}|~"`]/.test(k));
    for (let i = 0; i < keywords.length; i += 700) {
      // Google Ads volumes are monthly figures: a copy from the last 3 days is current.
      const r = await dfsPost('/v3/keywords_data/google_ads/search_volume/live', { keywords: keywords.slice(i, i + 700), location_code: loc, language_code: lang }, { timeoutMs: 180000, ttl: 3 * DAY });
      for (const it of (r || [])) out[String(it.keyword).toLowerCase()] = {
        volume: it.search_volume, cpc: it.cpc, competition: it.competition_index,
        monthly: (it.monthly_searches || []).map(m => ({ y: m.year, m: m.month, v: m.search_volume }))
      };
    }
    return out;
  },
  async trendsRising(keywords, loc, lang = 'en') {
    // Related queries exist per keyword only, so one request per seed (max 5).
    const out = [];
    for (const k of keywords.slice(0, 5)) {
      const r = await dfsPost('/v3/keywords_data/google_trends/explore/live', {
        keywords: [String(k).slice(0, 100)], location_code: loc, language_code: lang, time_range: 'past_12_months', item_types: ['google_trends_queries_list']
      });
      for (const it of items(r).filter(x => x.type === 'google_trends_queries_list')) {
        const d = it.data || {};
        for (const q of (d.rising || [])) out.push({ keyword: String(q.query).toLowerCase(), growth: q.value, seed: k });
        for (const q of (d.top || [])) out.push({ keyword: String(q.query).toLowerCase(), top: q.value, seed: k });
      }
    }
    return out;
  },
  async autocomplete(keyword, loc, lang = 'en') {
    const r = await dfsPost('/v3/serp/google/autocomplete/live/advanced', { keyword, location_code: loc, language_code: lang, client: 'gws-wiz-serp' });
    return items(r).map(i => String(i.suggestion || '').toLowerCase()).filter(Boolean);
  },
  // A live SERP. depth 20 = two pages, which is where SOV is decided.
  async serp(keyword, loc, lang = 'en', depth = 20, device = 'desktop', locationName = '') {
    const r = await dfsPost('/v3/serp/google/organic/live/advanced', {
      keyword, ...(locationName ? { location_name: locationName } : { location_code: loc }), language_code: lang, depth, device, ...(device === 'mobile' ? { os: 'android' } : {})
    }, { ttl: DAY / 8 });
    if (!r) return null;
    return shapeSerp(keyword, items(r), 'dfs:serp');
  },
  async serpRaw(keyword, loc, lang = 'en', depth = 20, device = 'mobile', locationName = '') {
    const r = await dfsPost('/v3/serp/google/organic/live/advanced', { keyword, ...(locationName ? { location_name: locationName } : { location_code: loc }), language_code: lang, depth, device, ...(device === 'mobile' ? { os: 'android' } : {}) }, { ttl: DAY / 8 });
    const it = items(r);
    return { count: it.length, komaki: JSON.stringify(it).toLowerCase().split('komaki').length - 1, mentions: (() => { const out = []; const walk = (o, path) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (typeof v === 'string' && /komaki/i.test(v)) out.push(`${path}.${k}=${v.slice(0, 80)}`); else walk(v, `${path}.${k}`); } }; it.forEach((x, i) => walk(x, `${i}:${x.type}`)); return out.slice(0, 20); })(), items: it.map(i => ({ type: i.type, rank_group: i.rank_group, rank_absolute: i.rank_absolute, domain: i.domain || '', url: i.url || '', title: (i.title || '').slice(0, 80),
      inner: (i.items || []).slice(0, 12).map(x => ({ type: x.type, domain: x.domain || x.source || '', url: x.url || '', title: (x.title || '').slice(0, 60) })) })) };
  },
  // SERP snapshots DataForSEO recorded in the past — the only honest source of
  // a competitor's position on a past date.
  async historicalSerps(keyword, loc, lang = 'en', from, to) {
    const r = await dfsPost('/v3/dataforseo_labs/google/historical_serps/live', {
      keyword, location_code: loc, language_code: lang, date_from: from, date_to: to
    }, { ttl: 30 * DAY });
    return items(r).map(s => ({ date: String(s.datetime || '').slice(0, 10), serp: shapeSerp(keyword, s.items || [], 'dfs:historical') }));
  },
  async historicalRaw(keyword, loc, lang = 'en', from, to) {
    const r = await dfsPost('/v3/dataforseo_labs/google/historical_serps/live', { keyword, location_code: loc, language_code: lang, date_from: from, date_to: to }, { ttl: 30 * DAY });
    return items(r).map(s => ({ date: s.datetime, blocks: (s.items || []).filter(i => /popular_products|shopping|commercial_units/.test(i.type)).map(i => ({ type: i.type, keys: Object.keys(i), first: (i.items || []).slice(0, 3) })) }));
  },
  // Current estimated organic traffic. Close variants ignored: against real Search Console clicks this read
  // 1.02× (Fybros) and 1.27× (Kundan), where summing per-keyword estimates read 6.7× and 19×.
  async bulkTraffic(targets, loc, lang = 'en') {
    const r = await dfsPost('/v3/dataforseo_labs/google/bulk_traffic_estimation/live', { targets: targets.slice(0, 1000), location_code: loc, language_code: lang, item_types: ['organic'], ignore_synonyms: true });
    return Object.fromEntries(items(r).map(i => [i.target, { etv: i.metrics?.organic?.etv ?? null, count: i.metrics?.organic?.count ?? null }]));
  },
  async historicalRankOverview(domain, loc, lang = 'en') {
    const r = await dfsPost('/v3/dataforseo_labs/google/historical_rank_overview/live', { target: domain, location_code: loc, language_code: lang, ignore_synonyms: true }, { ttl: 7 * DAY });
    return items(r).map(i => ({ y: i.year, m: i.month, etv: i.metrics?.organic?.etv, count: i.metrics?.organic?.count, top3: (i.metrics?.organic?.pos_1 || 0) + (i.metrics?.organic?.pos_2_3 || 0), top10: (i.metrics?.organic?.pos_1 || 0) + (i.metrics?.organic?.pos_2_3 || 0) + (i.metrics?.organic?.pos_4_10 || 0) }));
  },
  async competitorsDomain(domain, loc, lang = 'en', limit = 15) {
    const r = await dfsPost('/v3/dataforseo_labs/google/competitors_domain/live', { target: domain, location_code: loc, language_code: lang, limit });
    return items(r).map(i => ({ domain: i.domain, intersections: i.intersections, etv: i.full_domain_metrics?.organic?.etv }));
  },
  async backlinkSummary(domain) {
    const r = await dfsPost('/v3/backlinks/summary/live', { target: domain, include_subdomains: true }, { ttl: DAY });
    const s = r && r[0];
    return s ? { rank: s.rank, backlinks: s.backlinks, refdomains: s.referring_domains, refdomains_nofollow: s.referring_domains_nofollow,
      broken_backlinks: s.broken_backlinks, broken_pages: s.broken_pages, spam_score: s.backlinks_spam_score,
      dofollow: (s.backlinks || 0) - (s.referring_links_attributes?.nofollow || 0), anchors_top: null } : null;
  },
  async referringDomains(domain, limit = 400) {
    const r = await dfsPost('/v3/backlinks/referring_domains/live', { target: domain, limit, order_by: ['rank,desc'], include_subdomains: true }, { ttl: DAY });
    return r && items(r).map(i => ({ domain: i.domain, rank: i.rank, backlinks: i.backlinks, spam: i.backlinks_spam_score, dofollow: i.referring_links_attributes ? !i.referring_links_attributes.nofollow : null, first_seen: i.first_seen, lost: i.lost_date }));
  },
  // Referring domains below the spam line, with their true total. Raw counts can be mostly one spam blast:
  // Kshetra showed 2,890 referring domains, of which 64 are clean.
  async cleanRefdomains(domain, limit = 1000) {
    const r = await dfsPost('/v3/backlinks/referring_domains/live', { target: domain, limit, order_by: ['rank,desc'], include_subdomains: true, filters: [['backlinks_spam_score', '<', 30]] }, { ttl: DAY });
    return r && r[0] ? { total: r[0].total_count ?? null, rows: items(r).map(i => ({ domain: i.domain, rank: i.rank, spam: i.backlinks_spam_score ?? 0 })) } : null;
  },
  // Backlinks to pages that are really gone. A 403 is DataForSEO's crawler being blocked (all of Komaki's), not a broken page.
  async brokenBacklinks(domain, limit = 200) {
    const ask = filters => dfsPost('/v3/backlinks/backlinks/live', { target: domain, limit, mode: 'one_per_domain', order_by: ['rank,desc'], include_subdomains: true, filters }, { ttl: DAY });
    // If the status filter is refused, a swallowed error would read as "no broken backlinks": ask for all broken links and filter here.
    const r = await ask([['is_broken', '=', true], 'and', ['url_to_status_code', 'in', [404, 410]]]).catch(() => ask(['is_broken', '=', true]));
    return (r ? items(r) : []).filter(i => [404, 410].includes(i.url_to_status_code)).map(i => ({ to: i.url_to, from: i.url_from, anchor: i.anchor, rank: i.rank, status: i.url_to_status_code, dofollow: i.dofollow }));
  },
  async anchors(domain, limit = 200) {
    const r = await dfsPost('/v3/backlinks/anchors/live', { target: domain, limit, order_by: ['backlinks,desc'], include_subdomains: true }, { ttl: DAY });
    return r && items(r).map(i => ({ anchor: i.anchor, backlinks: i.backlinks, refdomains: i.referring_domains }));
  },
  async spamScores(domains) {
    const r = await dfsPost('/v3/backlinks/bulk_spam_score/live', { targets: domains.slice(0, 1000) }, { ttl: DAY });
    return Object.fromEntries(items(r).map(i => [i.target, i.spam_score]));
  },
  // Domains linking to the competitors (intersection) — the outreach list.
  async linkIntersection(competitors, exclude, limit = 200) {
    const targets = {};
    competitors.slice(0, 20).forEach((d, i) => { targets[String(i + 1)] = d; });
    const r = await dfsPost('/v3/backlinks/domain_intersection/live', { targets, exclude_targets: [exclude], limit, order_by: ['1.rank,desc'] }, { ttl: DAY });
    return items(r).map(i => {
      const parts = Object.values(i.domain_intersection || {});
      return { domain: parts[0]?.target || parts[0]?.domain || '', rank: parts[0]?.rank || null, links_to: parts.length };
    }).filter(x => x.domain);
  },
  // Refdomain counts over time → link velocity between the two periods.
  async backlinkTimeseries(domain, from, to) {
    const r = await dfsPost('/v3/backlinks/timeseries_summary/live', { target: domain, date_from: from, date_to: to, group_range: 'month' }, { ttl: 7 * DAY });
    return items(r).map(i => ({ date: String(i.date || '').slice(0, 10), refdomains: i.referring_domains, backlinks: i.backlinks, rank: i.rank }));
  }
};

// Result-bearing blocks occupy a position the way Search Console counts them;
// pure navigation blocks (People also ask/search, related searches) do not.
const RESULT_TYPES = new Set(['organic', 'local_pack', 'popular_products', 'shopping', 'commercial_units', 'video', 'short_videos', 'images', 'top_stories', 'featured_snippet', 'knowledge_graph', 'map']);
function shapeSerp(keyword, list, source) {
  const organic = [], elements = [], features = new Set(), paa = [];
  let vpos = 0, lastLocal = null;
  for (const it of list || []) {
    if (it.type !== 'organic') features.add(it.type);
    if (it.type === 'people_also_ask') for (const q of (it.items || [])) if (q.title) paa.push(String(q.title).toLowerCase());
    if (!RESULT_TYPES.has(it.type)) continue;
    // A local pack arrives as one item per listing; it is one block on the page.
    if (it.type === 'local_pack') { if (lastLocal == null || lastLocal !== vpos) { vpos++; lastLocal = vpos; } }
    else { vpos++; lastLocal = null; }
    const el = { pos: vpos, abs: it.rank_absolute, type: it.type };
    if (it.type === 'organic') {
      [el.domain, el.url] = realSite(it);
      organic.push({ pos: it.rank_group, abs: it.rank_absolute, vpos, url: el.url, domain: el.domain, title: it.title || '' });
    } else if (it.type === 'local_pack') { [el.domain, el.url] = realSite(it); el.title = it.title || ''; }
    else if (/popular_products|shopping|commercial_units/.test(it.type)) {
      // Visible products (first 8): the product's own title names its brand
      // ("Komaki X-One Electric Scooter"); the seller is added when present.
      // Historical snapshots carry titles but no seller, so the title is what
      // keeps period A and period B attributed the same way.
      el.sellers = (it.items || []).slice(0, 8).map(x => [x.title, x.seller, x.source, x.domain].filter(Boolean).join(' | ').toLowerCase());
    }
    elements.push(el);
  }
  return { keyword, organic, elements, features: [...features], paa, source };
}

/* ============================================================================
   AHREFS v3 — bearer token only
   ==========================================================================*/
const hasAhrefs = () => keys.has('ahrefs_api_key');
async function ahrefsGet(endpoint, params, { ttl = 3 * DAY, timeoutMs = 90000 } = {}) {
  const token = keys.get('ahrefs_api_key');
  if (!token) return null;
  guard('ahrefs');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return cached('ahrefs', [endpoint, qs], ttl, async () => {
    const r = await request(`https://api.ahrefs.com/v3/${endpoint}?${qs}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeoutMs });
    if (!r.ok) { const e = new Error(`Ahrefs ${endpoint}: ${(r.json && (r.json.error || r.json.message)) || `HTTP ${r.status}`}`); trip('ahrefs', e); throw e; }
    return r.json;
  });
}
const ahrefs = {
  async domainRating(target, date = ymd(new Date())) {
    const j = await ahrefsGet('site-explorer/domain-rating', { target, date });
    return j && j.domain_rating ? { dr: j.domain_rating.domain_rating, ahrefs_rank: j.domain_rating.ahrefs_rank } : null;
  },
  async metrics(target, country, date = ymd(new Date())) {
    const j = await ahrefsGet('site-explorer/metrics', { target, date, country, mode: 'subdomains' });
    return j && j.metrics ? { org_keywords: j.metrics.org_keywords, org_traffic: j.metrics.org_traffic, org_cost: j.metrics.org_cost } : null;
  },
  async backlinksStats(target, date = ymd(new Date())) {
    const j = await ahrefsGet('site-explorer/backlinks-stats', { target, date, mode: 'subdomains' });
    return j && j.metrics ? { live: j.metrics.live, refdomains: j.metrics.live_refdomains, all_time: j.metrics.all_time } : null;
  },
  // Organic keywords AS OF A DATE — what makes a past period measurable for a competitor.
  async organicKeywords(target, country, date = ymd(new Date()), limit = 1000) {
    const j = await ahrefsGet('site-explorer/organic-keywords', {
      target, country, date, mode: 'subdomains', limit,
      select: 'keyword,best_position,best_position_url,volume,sum_traffic,keyword_difficulty',
      order_by: 'sum_traffic:desc', where: JSON.stringify({ field: 'best_position', is: ['lte', 30] })
    }, { ttl: DAY, timeoutMs: 150000 });
    return j && (j.keywords || []).map(k => ({ keyword: String(k.keyword).toLowerCase(), position: k.best_position, url: k.best_position_url, volume: k.volume, traffic: k.sum_traffic, kd: k.keyword_difficulty }));
  },
  async refdomains(target, limit = 400) {
    // Field names differ between plan generations; fall back to the minimal select.
    let j = null;
    for (const select of ['domain,domain_rating,links_to_target,dofollow_links,first_seen,last_seen', 'domain,domain_rating']) {
      try { j = await ahrefsGet('site-explorer/refdomains', { target, mode: 'subdomains', limit, select, order_by: 'domain_rating:desc' }); break; }
      catch (e) { if (select === 'domain,domain_rating') throw e; }
    }
    return j && (j.refdomains || []).map(d => ({ domain: d.domain, dr: d.domain_rating, links: d.links_to_target, dofollow: d.dofollow_links, first_seen: d.first_seen, last_seen: d.last_seen }));
  },
  async refdomainsHistory(target, from, to) {
    const j = await ahrefsGet('site-explorer/refdomains-history', { target, mode: 'subdomains', date_from: from, date_to: to, history_grouping: 'monthly' }, { ttl: 7 * DAY });
    return j && (j.refdomains || []).map(r => ({ date: r.date, refdomains: r.refdomains }));
  },
  async drHistory(target, from, to) {
    const j = await ahrefsGet('site-explorer/domain-rating-history', { target, date_from: from, date_to: to, history_grouping: 'monthly' }, { ttl: 7 * DAY });
    return j && (j.domain_ratings || []).map(r => ({ date: r.date, dr: r.domain_rating }));
  },
  async metricsHistory(target, country, from, to) {
    const j = await ahrefsGet('site-explorer/metrics-history', { target, mode: 'subdomains', country, date_from: from, date_to: to, history_grouping: 'monthly', select: 'date,org_traffic,org_cost' }, { ttl: 7 * DAY });
    return j && (j.metrics || []).map(r => ({ date: r.date, traffic: r.org_traffic }));
  },
  async brokenBacklinks(target, limit = 100) {
    const j = await ahrefsGet('site-explorer/broken-backlinks', { target, mode: 'subdomains', limit, select: 'url_from,url_to,domain_rating_source,http_code_target', order_by: 'domain_rating_source:desc' });
    return j && (j.backlinks || []).map(b => ({ from: b.url_from, to: b.url_to, dr: b.domain_rating_source, code: b.http_code_target }));
  },
  async anchors(target, limit = 150) {
    const j = await ahrefsGet('site-explorer/anchors', { target, mode: 'subdomains', limit, select: 'anchor,refdomains,links_to_target', order_by: 'refdomains:desc' });
    return j && (j.anchors || []).map(a => ({ anchor: a.anchor, refdomains: a.refdomains, backlinks: a.links_to_target }));
  },
  async topPages(target, country, date = ymd(new Date()), limit = 200) {
    const j = await ahrefsGet('site-explorer/top-pages', { target, country, date, mode: 'subdomains', limit, select: 'url,sum_traffic,keywords,top_keyword', order_by: 'sum_traffic:desc' });
    return j && (j.pages || []).map(p => ({ url: p.url, traffic: p.sum_traffic, keywords: p.keywords, top_keyword: p.top_keyword }));
  },
  async matchingTerms(keywords, country, limit = 300) {
    const j = await ahrefsGet('keywords-explorer/matching-terms', { keywords: keywords.slice(0, 10).join(','), country, limit, select: 'keyword,volume,difficulty,cpc,parent_topic,intents', order_by: 'volume:desc' }, { ttl: 14 * DAY });
    return j && (j.keywords || []).map(k => ({ keyword: String(k.keyword).toLowerCase(), volume: k.volume, kd: k.difficulty, cpc: k.cpc != null ? k.cpc / 100 : null, parent: k.parent_topic, sources: ['ahrefs:matching'] }));
  },
  async relatedTerms(keywords, country, limit = 200) {
    const j = await ahrefsGet('keywords-explorer/related-terms', { keywords: keywords.slice(0, 10).join(','), country, limit, select: 'keyword,volume,difficulty,cpc', order_by: 'volume:desc' }, { ttl: 14 * DAY });
    return j && (j.keywords || []).map(k => ({ keyword: String(k.keyword).toLowerCase(), volume: k.volume, kd: k.difficulty, cpc: k.cpc != null ? k.cpc / 100 : null, sources: ['ahrefs:related'] }));
  }
};

/* ============================================================================
   SEMRUSH — cross-check only
   ==========================================================================*/
async function semrushGet(params, ttl = 7 * DAY) {
  const key = keys.get('semrush_key');
  if (!key) return null;
  return cached('semrush', params, ttl, async () => {
    const r = await request(`https://api.semrush.com/?${new URLSearchParams({ ...params, key })}`, { raw: true, timeoutMs: 60000 });
    if (/^ERROR/.test(r.text)) { const e = new Error(`Semrush: ${r.text.trim().slice(0, 120)}`); trip('semrush', e); throw e; }
    const [head, ...lines] = r.text.trim().split(/\r?\n/);
    const cols = head.split(';');
    return lines.map(l => Object.fromEntries(l.split(';').map((v, i) => [cols[i], v])));
  });
}
const semrush = {
  async domainRanks(domain, db) {
    const rows = await semrushGet({ type: 'domain_ranks', domain, database: db, export_columns: 'Dn,Rk,Or,Ot,Oc' });
    const r = rows && rows[0];
    return r ? { rank: Number(r.Rank), keywords: Number(r['Organic Keywords']), traffic: Number(r['Organic Traffic']) } : null;
  },
  async organic(domain, db, limit = 300) {
    const rows = await semrushGet({ type: 'domain_organic', domain, database: db, display_limit: limit, export_columns: 'Ph,Po,Nq,Ur,Kd' });
    return rows && rows.map(r => ({ keyword: String(r.Keyword).toLowerCase(), position: Number(r.Position), volume: Number(r['Search Volume']), url: r.Url, kd: Number(r['Keyword Difficulty']) }));
  }
};

/* ============================================================================
   WINDSOR.AI — Search Console + GA4, scoped to the brand's accounts
   ==========================================================================*/
async function windsor(connector, fields, { from, to, preset, accounts, ttl = DAY, timeoutMs = 240000 } = {}, retried = false) {
  const key = keys.get('windsor_api_key');
  if (!key) return { ok: false, code: 'no_key', rows: [] };
  const params = { fields: fields.join(',') };
  if (from && to) { params.date_from = from; params.date_to = to; } else params.date_preset = preset || 'last_28d';
  if (accounts && accounts.length) params.select_accounts = accounts.join(',');
  const res = await cached('windsor', [connector, params], ttl, async () => {
    const r = await request(`https://connectors.windsor.ai/${connector}?${new URLSearchParams({ ...params, api_key: key })}`, { timeoutMs, retries: 1 });
    const j = r.json;
    if (!j) return { ok: false, code: 'bad_response', error: `HTTP ${r.status}`, rows: [] };
    if (j.error) return { ok: false, code: j.code || 'error', error: String(j.error).slice(0, 300), connectUrl: j.details && j.details.connect_url, rows: [] };
    return { ok: true, rows: Array.isArray(j) ? j : (j.data || []) };
  });
  if (!res.ok && res.code === 'unknown_field' && !retried) {
    const fix = {};
    for (const m of String(res.error).matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)) fix[m[1]] = m[2];
    const next = fields.map(f => fix[f] || f);
    if (next.join() !== fields.join()) return windsor(connector, next, { from, to, preset, accounts, ttl, timeoutMs }, true);
  }
  return res;
}
const normName = s => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^sc-domain:/, '').replace(/^www\./, '').replace(/\/$/, '');
async function windsorAccounts(connector, metric) {
  const r = await windsor(connector, ['account_id', 'account_name', metric], { preset: 'last_90d', ttl: DAY / 2, timeoutMs: 90000 });
  if (!r.ok) return { ok: false, code: r.code, error: r.error, connectUrl: r.connectUrl, accounts: [] };
  const by = {};
  for (const row of r.rows) {
    const id = String(row.account_id || row.account_name || '').trim();
    if (!id) continue;
    (by[id] = by[id] || { id, name: String(row.account_name || id), volume: 0 }).volume += Number(row[metric]) || 0;
  }
  return { ok: true, accounts: Object.values(by).sort((a, b) => b.volume - a.volume) };
}
// Accounts that belong to THIS brand. An account is matched by its site host;
// a GA4 property by the brand's domain label or name tokens. No match → gap.
function matchAccounts(accounts, brand, domain) {
  const host = hostOf(domain);
  const label = host.split('.')[0];
  const tokens = String(brand || '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3);
  return accounts.filter(a => {
    const n = normName(a.name) + ' ' + normName(a.id);
    const compact = n.replace(/[^a-z0-9]/g, '');
    if (host && n.includes(host)) return true;
    if (label.length >= 4 && compact.includes(label)) return true;
    return tokens.length > 0 && tokens.every(t => n.includes(t));
  });
}
// Search Console has three sources, chosen per date range (lib/google.js): the BigQuery
// bulk export when it covers the whole range, else the Search Console API through a
// Google sign-in, else Windsor. Same rows either way; the result names its source.
const gsc = {
  async accounts() {
    const w = await windsorAccounts('searchconsole', 'clicks');
    let g = [];
    try { g = await require('./google').gscAccounts(); } catch { /* no Google login */ }
    if (!g.length) return w;
    // One entry per property (Windsor and Google list the same sites under different ids).
    const seen = new Set((w.accounts || []).map(a => normName(a.id)));
    const extra = g.filter(a => !seen.has(normName(a.id)) && (seen.add(normName(a.id)), true));
    return { ok: true, accounts: [...(w.accounts || []), ...extra], ...(w.ok ? {} : { windsor_error: w.error }) };
  },
  async range(accounts, from, to, dims = 'query') {
    try {
      const routed = await require('./google').gscRange(accounts, from, to, dims);
      if (routed) return routed;
    } catch (e) { console.error(`[gsc] direct Google source failed, using Windsor: ${String(e.message).slice(0, 160)}`); }
    // Google finalises Search Console data ~3 days after the day; a period that
    // ended before that is fixed for good — its stored copy is reused, never refetched.
    const closed = to && (Date.now() - new Date(to + 'T00:00:00Z').getTime()) > 4 * DAY;
    const ttl = closed ? 365 * DAY : DAY / 4;
    const fields = dims === 'page' ? ['page', 'clicks', 'impressions', 'ctr', 'position']
      : dims === 'both' ? ['query', 'page', 'clicks', 'impressions', 'position']
        : dims === 'date' ? ['date', 'clicks', 'impressions', 'position']
          : dims === 'querydate' ? ['date', 'query', 'clicks', 'impressions', 'position'] : ['query', 'clicks', 'impressions', 'ctr', 'position'];
    // Long windows take Windsor far longer to assemble.
    const spanDays = from && to ? (new Date(to) - new Date(from)) / DAY : 30;
    return windsor('searchconsole', fields, { from, to, accounts, ttl, timeoutMs: spanDays > 120 ? 540000 : 240000 });
  }
};
const ga4 = {
  async accounts() { return windsorAccounts('googleanalytics4', 'sessions'); },
  async organicLanding(accounts, from, to) {
    return windsor('googleanalytics4', ['landing_page', 'session_default_channel_group', 'sessions', 'engaged_sessions', 'conversions'], { from, to, accounts });
  },
  async channels(accounts, from, to) {
    return windsor('googleanalytics4', ['session_default_channel_group', 'sessions', 'engaged_sessions', 'conversions', 'totalusers'], { from, to, accounts });
  }
};

/* ============================================================================
   PAGESPEED INSIGHTS — CrUX field data + Lighthouse lab (key required; the
   keyless quota is zero)
   ==========================================================================*/
async function psi(url, strategy = 'mobile') {
  const key = keys.get('psi_key');
  if (!key) return null;
  return cached('psi', [url, strategy], DAY, async () => {
    const qs = new URLSearchParams({ url, strategy, key });
    for (const c of ['performance', 'seo', 'best-practices', 'accessibility']) qs.append('category', c);
    const r = await request(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`, { timeoutMs: 120000, retries: 1 });
    const j = r.json || {};
    if (j.error) throw new Error(`PageSpeed: ${j.error.message}`);
    const lh = j.lighthouseResult || {};
    const a = lh.audits || {};
    const cat = lh.categories || {};
    const fe = (j.loadingExperience || {}).metrics || {};
    const field = k => fe[k] ? { p75: fe[k].percentile, category: fe[k].category } : null;
    return {
      url, strategy,
      scores: Object.fromEntries(Object.entries(cat).map(([k, v]) => [k, v && v.score != null ? Math.round(v.score * 100) : null])),
      lab: { lcp: a['largest-contentful-paint']?.numericValue, cls: a['cumulative-layout-shift']?.numericValue, tbt: a['total-blocking-time']?.numericValue,
        fcp: a['first-contentful-paint']?.numericValue, si: a['speed-index']?.numericValue, ttfb: a['server-response-time']?.numericValue },
      field: { lcp: field('LARGEST_CONTENTFUL_PAINT_MS'), cls: field('CUMULATIVE_LAYOUT_SHIFT_SCORE'), inp: field('INTERACTION_TO_NEXT_PAINT'), ttfb: field('EXPERIMENTAL_TIME_TO_FIRST_BYTE') },
      opportunities: Object.values(a).filter(x => x && x.details && x.details.type === 'opportunity' && x.numericValue > 100)
        .map(x => ({ id: x.id, title: x.title, savings_ms: Math.round(x.numericValue) })).sort((p, q) => q.savings_ms - p.savings_ms).slice(0, 8),
      labError: lh.runtimeError ? lh.runtimeError.message : ''
    };
  });
}

/* ============================================================================
   APIFY — async run + poll + abort at the cap (run-sync returns nothing on timeout)
   ==========================================================================*/
async function apifyRun(actor, input, { capMs = 300000, limit = 500 } = {}) {
  const token = keys.get('apify_token');
  if (!token) return null;
  return cached('apify', [actor, input], 2 * DAY, async () => {
    const base = 'https://api.apify.com/v2';
    const start = await request(`${base}/acts/${actor.replace('/', '~')}/runs?token=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: input, timeoutMs: 60000 });
    const run = start.json && start.json.data;
    if (!run) throw new Error(`Apify ${actor}: could not start (${start.status})`);
    const t0 = Date.now();
    let status = run.status;
    while (!/SUCCEEDED|FAILED|ABORTED|TIMED-OUT/.test(status)) {
      if (Date.now() - t0 > capMs) {
        await request(`${base}/actor-runs/${run.id}/abort?token=${encodeURIComponent(token)}`, { method: 'POST', timeoutMs: 30000 }).catch(() => {});
        break;
      }
      await sleep(5000);
      const s = await request(`${base}/actor-runs/${run.id}?token=${encodeURIComponent(token)}`, { timeoutMs: 30000 });
      status = (s.json && s.json.data && s.json.data.status) || status;
    }
    const d = await request(`${base}/datasets/${run.defaultDatasetId}/items?clean=true&limit=${limit}&token=${encodeURIComponent(token)}`, { timeoutMs: 120000 });
    return Array.isArray(d.json) ? d.json : [];
  });
}
// Google SERP through Apify's official actor — a licensed route that does not
// depend on our own IP's standing with Google.
async function apifySerp(queries, iso2, lang = 'en', resultsPerPage = 10, { pages = 2, mobile = true } = {}) {
  // Google returns ~10 organic results per page whatever "per page" asks for,
  // so depth comes from PAGES. Mobile by default: in most markets (India ~80%)
  // the mobile SERP is the one people see, and Search Console agrees with it.
  const rows = await apifyRun('apify/google-search-scraper', {
    queries: queries.join('\n'), countryCode: iso2, languageCode: lang, resultsPerPage, maxPagesPerQuery: pages, mobileResults: mobile, saveHtml: false
  }, { capMs: 600000, limit: queries.length * pages + 10 });
  if (!rows) return null;
  // One dataset item per results PAGE: stitch pages per query, number positions
  // cumulatively (page 2's first result is position 11, not 1).
  const by = new Map();
  for (const r of rows) {
    const term = String(r.searchQuery && r.searchQuery.term || '').toLowerCase();
    if (!term) continue;
    (by.get(term) || by.set(term, []).get(term)).push(r);
  }
  return [...by.entries()].map(([term, pagesArr]) => {
    pagesArr.sort((a, b) => ((a.searchQuery || {}).page || 1) - ((b.searchQuery || {}).page || 1));
    const organic = [], seen = new Set();
    for (const pg of pagesArr) for (const o of (pg.organicResults || [])) {
      if (!o.url || seen.has(o.url)) continue;
      seen.add(o.url);
      organic.push({ pos: organic.length + 1, url: o.url, domain: hostOf(o.url), title: o.title });
    }
    const first = pagesArr[0];
    return {
      keyword: term, organic, pages: pagesArr.length, device: mobile ? 'mobile' : 'desktop',
      features: [first.peopleAlsoAsk && first.peopleAlsoAsk.length ? 'people_also_ask' : null, (first.paidProducts || []).length ? 'shopping' : null, first.aiOverview ? 'ai_overview' : null].filter(Boolean),
      paa: (first.peopleAlsoAsk || []).map(q => String(q.question || '').toLowerCase()).filter(Boolean),
      related: (first.relatedQueries || []).map(q => String(q.title || q.query || '').toLowerCase()).filter(Boolean),
      source: `apify:serp(${mobile ? 'mobile' : 'desktop'})`
    };
  });
}

/* ============================================================================
   GOOGLE KEYWORD PLANNER VIA APIFY (memo23/keyword-metrics) — real Google Ads
   volumes, CPC, competition, difficulty, intent and monthly history. Used when
   DataForSEO is not funded; one flat fee per batch of up to 1,000 keywords.
   ==========================================================================*/
const KP_ACTOR = 'memo23/keyword-metrics';
async function kpRaw(input, capMs = 420000) {
  return apifyRun(KP_ACTOR, { includeBing: false, includeGoogle: true, language: 'en', ...input }, { capMs, limit: 20000 });
}
const pick = (o, ...ks) => { for (const k of ks) { const v = k.split('.').reduce((a, p) => a == null ? a : a[p], o); if (v !== undefined && v !== null && v !== '') return v; } return null; };
function kpRow(r) {
  const hist = pick(r, 'monthly_searches', 'google_monthly_searches', 'history', 'google.monthly_searches', 'monthlySearches') || [];
  return {
    keyword: String(pick(r, 'keyword', 'query', 'term') || '').toLowerCase().trim(),
    volume: num(pick(r, 'search_volume', 'google_search_volume', 'volume', 'google.search_volume', 'avg_monthly_searches', 'searchVolume')),
    cpc: num(pick(r, 'cpc', 'google_cpc', 'google.cpc')),
    competition: num(pick(r, 'competition_index', 'google_competition_index', 'competition')),
    kd: num(pick(r, 'keyword_difficulty', 'difficulty', 'kd', 'google.keyword_difficulty')),
    intent: String(pick(r, 'search_intent', 'intent', 'main_intent') || '').toLowerCase(),
    trend: num(pick(r, 'search_volume_trend.yearly')), competition_level: pick(r, 'google_competition') || '',
    monthly: Array.isArray(hist) ? hist.slice(0, 24).map(m => ({ y: Number(m.year || String(m.month || m.date || '').slice(0, 4)), m: Number(m.month && m.year ? m.month : String(m.date || m.month || '').slice(5, 7)), v: Number(m.search_volume ?? m.volume ?? m.value ?? 0) })).filter(m => m.y && m.m) : null,
    position: num(pick(r, 'position', 'rank', 'rank_group')), url: pick(r, 'url', 'ranking_url') || '', etv: num(pick(r, 'etv', 'estimated_traffic', 'traffic')),
    sources: ['keyword-planner']
  };
}
const num = v => v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v);
const kp = {
  async volumes(keywords, iso2, lang = 'en') {
    const out = {};
    for (let i = 0; i < keywords.length; i += 1000) {
      const rows = await kpRaw({ mode: 'metrics', keywords: keywords.slice(i, i + 1000), country: iso2, language: lang });
      for (const r of rows || []) { const x = kpRow(r); if (x.keyword) out[x.keyword] = x; }
    }
    return out;
  },
  async ideas(seeds, iso2, lang = 'en', max = 3000) {
    const rows = await kpRaw({ mode: 'ideas', keywords: seeds.slice(0, 20), country: iso2, language: lang, maxIdeas: max, sortBy: 'relevance' }, 600000);
    return (rows || []).map(kpRow).filter(x => x.keyword);
  },
  async ranked(domain, iso2, lang = 'en', max = 1000) {
    const rows = await kpRaw({ mode: 'competitors', domain, country: iso2, language: lang, maxDomainKeywords: max }, 600000);
    return (rows || []).map(kpRow).filter(x => x.keyword);
  },
  raw: kpRaw
};

/* ============================================================================
   LIVE CONNECTION TESTS — "configured" is not "working"
   ==========================================================================*/
async function probe(name, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { name, ok: r.ok !== false, detail: r.detail || '', ms: Date.now() - t0 };
  } catch (e) {
    return { name, ok: false, detail: e.message, ms: Date.now() - t0 };
  }
}
const TESTS = {
  engine: async () => {
    const e = require('./engine');
    try { const m = await e.installed(); const need = e.required(); const miss = need.filter(n => !m.some(x => x.endpoint === n.endpoint && (x.name === n.model || x.name.endsWith('/' + n.model))));
      const eps = new Set(need.map(n => n.endpoint)).size;
      return miss.length ? { ok: false, detail: `AI engine is missing ${miss.length} model(s)` } : { ok: true, detail: `AI engine ready (${Object.keys(e.ROLES).length} roles on ${eps} endpoint${eps > 1 ? 's' : ''})` }; }
    catch (err) { return { ok: false, detail: 'AI engine could not start' }; }
  },

  anthropic: async () => {
    const k = keys.get('anthropic_key'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request('https://api.anthropic.com/v1/models?limit=50', { headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' }, timeoutMs: 20000, retries: 1 });
    if (r.status !== 200) return { ok: false, detail: (r.json && r.json.error && r.json.error.message) || `HTTP ${r.status}` };
    const ids = (r.json.data || []).map(m => m.id);
    return { ok: true, detail: `${ids.length} models · ${ids.filter(i => /sonnet/.test(i)).slice(0, 2).join(', ')}` };
  },
  apify: async () => {
    const k = keys.get('apify_token'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(k)}`, { timeoutMs: 20000, retries: 1 });
    return r.status === 200 ? { ok: true, detail: `user ${r.json.data.username} · plan ${(r.json.data.plan || {}).id || '?'}` } : { ok: false, detail: `HTTP ${r.status}` };
  },
  dataforseo: async () => {
    const c = keys.dfsCreds(); if (!c) return { ok: false, detail: 'not set' };
    // GET, not POST: POSTing to user_data returns "POST Data Is Empty", which
    // reads exactly like a rejected credential and is not one.
    const r = await request('https://api.dataforseo.com/v3/appendix/user_data', { headers: { Authorization: `Basic ${Buffer.from(`${c.login}:${c.password}`).toString('base64')}` }, timeoutMs: 20000, retries: 1 });
    const j = r.json || {};
    if (j.status_code !== 20000) return { ok: false, detail: j.status_message || `HTTP ${r.status}` };
    const t = ((j.tasks || [])[0] || {}).result || [];
    const bal = Number((t[0] || {}).money?.balance || 0);
    if (bal <= 0) {
      // Authenticated but unfunded: confirm with one real (sub-cent) call.
      const auth = { Authorization: `Basic ${Buffer.from(`${c.login}:${c.password}`).toString('base64')}`, 'Content-Type': 'application/json' };
      const p = await request('https://api.dataforseo.com/v3/dataforseo_labs/google/search_intent/live', { method: 'POST', headers: auth, body: [{ keywords: ['seo audit'], language_code: 'en' }], timeoutMs: 30000, retries: 0 });
      const pj = p.json || {}, task = (pj.tasks || [])[0] || {};
      const ok = pj.status_code === 20000 && (!task.status_code || task.status_code < 40000);
      return { ok, warn: true, detail: ok ? `authenticated · balance $${bal.toFixed(2)} (calls still accepted — top up soon)` : `authenticated, but the account balance is $${bal.toFixed(2)} and paid calls are refused (${task.status_message || pj.status_message}). Top up at app.dataforseo.com.` };
    }
    return { ok: true, detail: `balance $${bal.toFixed(2)}` };
  },
  ahrefs: async () => {
    const k = keys.get('ahrefs_api_key'); if (!k) return { ok: false, detail: 'not set' };
    const H = { headers: { Authorization: `Bearer ${k}` }, timeoutMs: 20000, retries: 1 };
    const r = await request('https://api.ahrefs.com/v3/subscription-info/limits-and-usage', H);
    if (r.status === 200) { const l = r.json.limits_and_usage || {}; return { ok: true, detail: `${l.subscription || 'subscription'} · units used ${l.units_usage_api_key ?? '?'} / ${l.units_limit_api_key ?? '?'}` }; }
    // The usage endpoint is plan-gated ("Insufficient plan") on some subscriptions;
    // a data endpoint is the real test of whether the token can fetch anything.
    const d = await request(`https://api.ahrefs.com/v3/site-explorer/domain-rating?target=ahrefs.com&date=${ymd(new Date())}`, H);
    if (d.status === 200 && d.json && d.json.domain_rating) return { ok: true, detail: `token works (usage endpoint not on this plan) · test DR ${d.json.domain_rating.domain_rating}` };
    return { ok: false, detail: (d.json && (d.json.error || d.json.message)) || (r.json && (r.json.error || r.json.message)) || `HTTP ${d.status}` };
  },
  semrush: async () => {
    const k = keys.get('semrush_key'); if (!k) return { ok: false, detail: 'not set' };
    const r = await request(`https://api.semrush.com/?type=domain_ranks&key=${encodeURIComponent(k)}&domain=semrush.com&database=us&export_columns=Dn,Rk`, { raw: true, timeoutMs: 20000, retries: 1 });
    return /^ERROR/.test(r.text) ? { ok: false, detail: r.text.trim().slice(0, 100) } : { ok: true, detail: 'domain_ranks answered' };
  },
  windsor: async () => {
    if (!keys.get('windsor_api_key')) return { ok: false, detail: 'not set' };
    const [g, a] = await Promise.all([gsc.accounts(), ga4.accounts()]);
    if (!g.ok && !a.ok) return { ok: false, detail: g.error || a.error || 'no response' };
    return { ok: true, detail: `Search Console: ${g.ok ? g.accounts.length + ' sites' : g.code} · GA4: ${a.ok ? a.accounts.length + ' properties' : a.code}` };
  },
  pagespeed: async () => {
    const k = keys.get('psi_key'); if (!k) return { ok: false, detail: 'not set (Core Web Vitals then come from our own Chrome lab run)' };
    const r = await request(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=not-a-url&key=${encodeURIComponent(k)}`, { timeoutMs: 30000, retries: 0 });
    const msg = JSON.stringify(r.json || {});
    return /API_KEY_INVALID|API key not valid/i.test(msg) ? { ok: false, detail: 'API key not valid' } : { ok: true, detail: 'key accepted' };
  }
};
async function testAll(only) {
  const names = only ? [].concat(only) : Object.keys(TESTS);
  const out = await Promise.all(names.map(n => probe(n, TESTS[n])));
  for (const r of out) if (!/not set/.test(r.detail)) health[r.name] = { ok: r.ok, detail: r.detail, at: Date.now() };
  return Object.fromEntries(out.map(r => [r.name, r]));
}

// What is available right now — every stage asks this before deciding a route.
function available() {
  const up = n => !(health[n] && health[n].ok === false);
  return {
    dfs: hasDFS() && up('dataforseo'), ahrefs: hasAhrefs() && up('ahrefs'), semrush: keys.has('semrush_key') && up('semrush'), windsor: keys.has('windsor_api_key') && up('windsor'),
    psi: keys.has('psi_key') && up('pagespeed'), apify: keys.has('apify_token') && up('apify'), keywordPlanner: keys.has('apify_token') && up('apify'), anthropic: keys.has('anthropic_key') && up('anthropic'),
    // A Google sign-in with Search Console access (lib/google.js) is a Search Console source on its own.
    google: (() => { try { const g = require('./google'); return g.connected(g.SCOPES.base[2]); } catch { return false; } })(),
    // The private AI engine is always configured (it wakes on demand).
    engine: up('engine'), ai: up('engine') || (keys.has('anthropic_key') && up('anthropic'))
  };
}

/* Google's public query-suggestion endpoint (what the search box shows while
   typing). One light JSON request per prefix; no SERP is fetched. Used for
   keyword discovery when no paid keyword API is available, alphabet-expanded. */
async function googleSuggest(q, hl = 'en', gl = 'in') {
  return cached('suggest', [q, hl, gl], 7 * DAY, async () => {
    const r = await request(`https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(q)}`, { timeoutMs: 15000, retries: 1 });
    const j = r.json;
    return Array.isArray(j) && Array.isArray(j[1]) ? j[1].map(x => String(x).toLowerCase()) : [];
  });
}

module.exports = { realSite, locale, hostOf, ymd, dfs, ahrefs, semrush, gsc, ga4, matchAccounts, psi, apifyRun, apifySerp, testAll, TESTS, available, spend, shapeSerp, googleSuggest, health, kp, kpRow };
