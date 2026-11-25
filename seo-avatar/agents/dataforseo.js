// DataForSEO REST client. Uses live credentials when configured (Settings or env
// DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD); otherwise the discovery agent falls
// back to the deterministic demo generator so the product works end-to-end.
const https = require('https');
const { getSetting } = require('../db');

const COUNTRY_LOCATIONS = {
  'india': 2356, 'united states': 2840, 'usa': 2840, 'us': 2840,
  'united kingdom': 2826, 'uk': 2826, 'canada': 2124, 'australia': 2036,
  'germany': 2276, 'france': 2250, 'singapore': 2702, 'uae': 2784,
  'united arab emirates': 2784, 'saudi arabia': 2682, 'japan': 2392,
  'brazil': 2076, 'mexico': 2484, 'spain': 2724, 'italy': 2380,
  'netherlands': 2528, 'indonesia': 2360, 'malaysia': 2458, 'philippines': 2608,
  'south africa': 2710, 'nigeria': 2566, 'new zealand': 2554, 'ireland': 2372
};

function creds() {
  const login = getSetting('dfs_login') || process.env.DATAFORSEO_LOGIN || '';
  const password = getSetting('dfs_password') || process.env.DATAFORSEO_PASSWORD || '';
  return login && password ? { login, password } : null;
}

function locationCode(country) {
  return COUNTRY_LOCATIONS[String(country || '').trim().toLowerCase()] || 2840;
}

function post(endpoint, payload) {
  const c = creds();
  if (!c) return Promise.reject(new Error('DataForSEO credentials not configured'));
  const body = JSON.stringify(payload);
  const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.dataforseo.com',
      path: endpoint,
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 90000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.status_code !== 20000) return reject(new Error(`DataForSEO: ${json.status_message}`));
          resolve(json.tasks?.[0]?.result || []);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('DataForSEO request timed out')); });
    req.write(body);
    req.end();
  });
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
    intent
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

async function rankedKeywords(domain, location, limit = 60) {
  const r = await post('/v3/dataforseo_labs/google/ranked_keywords/live', [{
    target: domain.replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
    location_code: location, language_code: 'en', limit,
    order_by: ['keyword_data.keyword_info.search_volume,desc']
  }]);
  return itemsOf(r).map(i => {
    const k = normalize(i, 'competitor');
    k.brand_rank = i.ranked_serp_element?.serp_item?.rank_absolute ?? null;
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
  locationCode, keywordIdeas, keywordSuggestions, relatedKeywords, rankedKeywords, bulkDifficulty
};
