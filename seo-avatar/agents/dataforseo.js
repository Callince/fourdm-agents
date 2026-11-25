// DataForSEO REST client. Uses live credentials when configured (Settings or env
// DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD); otherwise the discovery agent falls
// back to the deterministic demo generator so the product works end-to-end.
const https = require('https');

const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840,
  'united kingdom': 2826, 'uk': 2826, 'canada': 2124, 'australia': 2036,
  'germany': 2276, 'france': 2250, 'singapore': 2702, 'uae': 2784,
  'united arab emirates': 2784, 'saudi arabia': 2682, 'japan': 2392,
  'brazil': 2076, 'mexico': 2484, 'spain': 2724, 'italy': 2380,
  'netherlands': 2528, 'indonesia': 2360, 'malaysia': 2458, 'philippines': 2608,
  'south africa': 2710, 'nigeria': 2566, 'new zealand': 2554, 'ireland': 2372
};

// Env only — deliberately not read from the settings table any more. On a shared
// deployment the DB is world-writable through the Settings screen, so a credential
// stored there is a credential any visitor can replace. Keeping this synchronous also
// stops async rippling into hasCredentials() and every caller of it.
function creds() {
  const login = process.env.DATAFORSEO_LOGIN || '';
  const password = process.env.DATAFORSEO_PASSWORD || process.env.DATAFORSEO_API_KEY || ''; // the shared .env names the API password DATAFORSEO_API_KEY
  return login && password ? { login, password } : null;
}

function locationCode(country) {
  return COUNTRY_LOCATIONS[String(country || '').trim().toLowerCase()] || 2840;
}

function request(method, endpoint, payload) {
  const c = creds();
  if (!c) return Promise.reject(new Error('DataForSEO credentials not configured — set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD'));
  const body = payload ? JSON.stringify(payload) : null;
  const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.dataforseo.com',
      path: endpoint,
      method,
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {})
      },
      timeout: 90000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        let json;
        try { json = JSON.parse(data); }
        catch {
          // A proxy/gateway HTML error page used to surface as "Unexpected token '<'".
          return reject(new Error(`DataForSEO: HTTP ${res.statusCode} — non-JSON response: ${data.slice(0, 120)}`));
        }
        if (json.status_code !== 20000)
          return reject(new Error(`DataForSEO: HTTP ${res.statusCode} — ${json.status_message} (${json.status_code})`));
        // A 20000 at the top level can still wrap a per-task failure (40210 insufficient
        // funds, 40501 invalid field). `result` is then null — which the old code turned
        // into `[]` and resolved successfully, so a billing failure looked like a market
        // with no keywords. That silence is what let fabricated data fill the gap.
        const task = json.tasks?.[0];
        if (task && task.status_code !== 20000)
          return reject(new Error(`DataForSEO task failed: ${task.status_message} (${task.status_code})`));
        resolve(task?.result || []);
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('DataForSEO request timed out after 90s')); });
    if (body) req.write(body);
    req.end();
  });
}
const post = (endpoint, payload) => request('POST', endpoint, payload);

// Free account probe (this endpoint is not billed). Operator tool for verifying
// credentials + balance — deliberately NOT called from discovery.run(), where a real
// request already surfaces the exact status_message.
async function ping() {
  const info = (await request('GET', '/v3/appendix/user_data'))[0];
  if (!info) throw new Error('DataForSEO: user_data returned no result');
  return info;
}

const itemsOf = r => (r && r[0] && (r[0].items || r[0].result)) || [];

// ---- Live endpoints (each returns normalized keyword rows) ----------------

function normalize(item, type) {
  const info = item.keyword_info || item.keyword_data?.keyword_info || {};
  const props = item.keyword_properties || item.keyword_data?.keyword_properties || {};
  const intent = item.search_intent_info?.main_intent
    || item.keyword_data?.search_intent_info?.main_intent || 'informational';
  return {
    keyword: item.keyword || item.keyword_data?.keyword || '',
    type,
    search_volume: info.search_volume || 0,
    difficulty: props.keyword_difficulty ?? 0,
    cpc: info.cpc || 0,
    intent,
    source: 'dfs'   // provenance, tagged at the boundary — see discovery.js dedupe/run
  };
}

async function keywordIdeas(seeds, location, limit = 120) {
  const r = await post('/v3/dataforseo_labs/google/keyword_ideas/live', [{
    keywords: seeds.slice(0, 200), location_code: location, language_code: 'en',
    limit, include_serp_info: false, order_by: ['keyword_info.search_volume,desc']
  }]);
  return itemsOf(r).map(i => normalize(i, 'secondary')).filter(k => k.keyword);
}

async function keywordSuggestions(seed, location, limit = 100) {
  const r = await post('/v3/dataforseo_labs/google/keyword_suggestions/live', [{
    keyword: seed, location_code: location, language_code: 'en',
    limit, order_by: ['keyword_info.search_volume,desc']
  }]);
  return itemsOf(r).map(i => normalize(i, 'longtail')).filter(k => k.keyword);
}

async function relatedKeywords(seed, location, limit = 80) {
  const r = await post('/v3/dataforseo_labs/google/related_keywords/live', [{
    keyword: seed, location_code: location, language_code: 'en', depth: 2, limit
  }]);
  return itemsOf(r).map(i => normalize(i.keyword_data ? i : { keyword_data: i }, 'related')).filter(k => k.keyword);
}

// DataForSEO requires the bare domain: no scheme, no www, no path. Passing a URL without
// a scheme silently returns whole-domain results instead of page results, so normalize.
const cleanDomain = d => String(d || '')
  .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').trim().toLowerCase();

// Relevance gate, applied at the API rather than after. A competitor ranks for everything
// it sells — socialbeat.in returns "social bookmarking sites", "ecommerce platform",
// "electronic wallet" — none of which belong in this client's keyword universe.
//
// regex, not N `like` filters: the filters array caps at 8, and a regex is one filter for
// any number of tokens. RE2 syntax, 1000-char pattern limit.
function relevanceFilter(tokens) {
  const safe = [...new Set(tokens.map(t => String(t).toLowerCase().trim()).filter(t => t.length > 2))]
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!safe.length) return null;
  let pattern = safe.join('|');
  if (pattern.length > 900) pattern = pattern.slice(0, pattern.lastIndexOf('|', 900));
  return ['keyword_data.keyword', 'regex', `(${pattern})`];
}

async function rankedKeywords(domain, location, limit = 60, tokens = null) {
  const payload = {
    target: cleanDomain(domain),
    location_code: location, language_code: 'en', limit,
    order_by: ['keyword_data.keyword_info.search_volume,desc']
  };
  const f = tokens && relevanceFilter(tokens);
  if (f) payload.filters = [f];
  const r = await post('/v3/dataforseo_labs/google/ranked_keywords/live', [payload]);
  return itemsOf(r).map(i => {
    const k = normalize(i, 'competitor');
    // The TARGET's rank. Whose rank that is depends on who was asked about — the caller
    // assigns it to brand_rank or competitor_rank. It was previously written straight to
    // brand_rank for competitor queries, so the app reported a competitor's SERP position
    // as the client's own.
    k.target_rank = i.ranked_serp_element?.serp_item?.rank_absolute ?? null;
    return k;
  }).filter(k => k.keyword);
}

// Keywords two domains share, or that one has and the other lacks.
//
//   intersection(client, competitor)                      -> both rank  -> DEFEND
//   intersection(competitor, client, {both:false})        -> only the competitor ranks -> ATTACK
//
// Per the docs, `intersections:false` returns keywords where target1 has SERP results and
// target2 does not — the data is then provided for target1 only, so second_domain_serp_element
// is absent in that mode.
async function domainIntersection(target1, target2, location, { both = true, limit = 100, tokens = null } = {}) {
  const payload = {
    target1: cleanDomain(target1), target2: cleanDomain(target2),
    location_code: location, language_code: 'en',
    intersections: both, limit,
    item_types: ['organic'],
    order_by: ['keyword_data.keyword_info.search_volume,desc']
  };
  const f = tokens && relevanceFilter(tokens);
  if (f) payload.filters = [f];
  const r = await post('/v3/dataforseo_labs/google/domain_intersection/live', [payload]);
  return itemsOf(r).map(i => {
    const k = normalize(i, 'competitor');
    k.first_rank = i.first_domain_serp_element?.rank_absolute ?? null;
    k.second_rank = i.second_domain_serp_element?.rank_absolute ?? null;
    return k;
  }).filter(k => k.keyword);
}

async function bulkDifficulty(keywords, location) {
  const out = {};
  for (let i = 0; i < keywords.length; i += 1000) {
    const r = await post('/v3/dataforseo_labs/bulk_keyword_difficulty/live', [{
      keywords: keywords.slice(i, i + 1000), location_code: location, language_code: 'en'
    }]);
    for (const it of itemsOf(r)) out[it.keyword] = it.keyword_difficulty ?? 0;
  }
  return out;
}

module.exports = {
  hasCredentials: () => !!creds(),
  ping, cleanDomain, relevanceFilter,
  locationCode, keywordIdeas, keywordSuggestions, relatedKeywords, rankedKeywords,
  domainIntersection, bulkDifficulty
};
