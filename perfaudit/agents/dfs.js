// DataForSEO — the search-side footprint of the brand and each competitor:
// organic vs PAID keyword counts, estimated traffic value, and the estimated
// cost of the paid traffic. Like Ahrefs', these are MODELLED from DataForSEO's
// own SERP crawl, not spend, and are labelled that way wherever they appear.
//
// Credentials: the Login ID (account email) + the API password from the
// dashboard's API Access page — not the website sign-in password. A base64
// "login:password" token pasted into the key box is decoded even when the login
// box is also filled in; gating that on an empty login is what made two sibling
// apps 401 for weeks with credentials that were correct.
const https = require('https');
const cancel = require('./cancel');
const { cred } = require('./creds');

function creds() {
  let login = cred('dfs_login', 'DATAFORSEO_LOGIN');
  let key = cred('dfs_api_key', 'DATAFORSEO_API_KEY') || cred('dfs_password', 'DATAFORSEO_PASSWORD');
  const split = s => { const i = s.indexOf(':'); return i > 0 ? { login: s.slice(0, i).trim(), key: s.slice(i + 1).trim() } : null; };
  if (!key && login) { const p = split(login); if (p) ({ login, key } = p); }
  if (key && key.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(key)) {
    try {
      const dec = Buffer.from(key, 'base64').toString('utf8'); const p = split(dec);
      if (p && /@/.test(p.login) && p.key && /^[\x20-\x7e]+$/.test(dec)) ({ login, key } = p);
    } catch { /* not base64 */ }
  }
  if (key && !login) { const p = split(key); if (p) ({ login, key } = p); }
  return login && key ? { login, key } : null;
}
const configured = () => !!creds();

function call(method, path, body, timeoutMs = 90000) {
  const c = creds();
  if (!c) return Promise.resolve({ ok: false, error: 'DataForSEO not configured.' });
  return new Promise(resolve => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.dataforseo.com', path, method, timeout: timeoutMs,
      headers: {
        Authorization: `Basic ${Buffer.from(`${c.login}:${c.key}`).toString('base64')}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    }, res => {
      const chunks = []; res.on('data', x => chunks.push(x));
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ }
        if (!j) return resolve({ ok: false, error: `DataForSEO HTTP ${res.statusCode}` });
        if (j.status_code !== 20000) return resolve({ ok: false, error: `DataForSEO: ${j.status_message}` });
        const t = (j.tasks || [])[0];
        if (t && t.status_code && t.status_code !== 20000) return resolve({ ok: false, error: `DataForSEO: ${t.status_message}` });
        resolve({ ok: true, json: j, result: (t && t.result) || [] });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'DataForSEO: timeout' }); });
    req.on('error', e => resolve({ ok: false, error: `DataForSEO: ${e.message}` }));
    cancel.track(req);
    if (payload) req.write(payload);
    req.end();
  });
}

// /v3/appendix/user_data is a GET. Posting to it returns "POST Data Is Empty",
// which reads exactly like a rejected key and is not one.
async function test() {
  if (!configured()) return { ok: false, message: 'Login ID and API key are both required.' };
  const r = await call('GET', '/v3/appendix/user_data', null, 20000);
  if (!r.ok) return { ok: false, message: /auth/i.test(r.error) ? `${r.error} — use the API password from API Access, not the website sign-in password.` : r.error };
  const money = r.result[0] && r.result[0].money;
  return { ok: true, message: money ? `Connected — balance $${Number(money.balance).toFixed(2)}` : 'Connected.' };
}

const LOCATIONS = { india: 2356, 'united states': 2840, usa: 2840, us: 2840, 'united kingdom': 2826, uk: 2826, uae: 2784, singapore: 2702, australia: 2036, canada: 2124, germany: 2276 };
function locationCode(geo) {
  const g = String(geo || '').toLowerCase();
  for (const [k, v] of Object.entries(LOCATIONS)) if (g.includes(k)) return v;
  return 2356;
}
const host = u => { try { return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Organic vs paid footprint for one domain.
async function overview(domain, geo) {
  const h = host(domain);
  if (!h) return { ok: false, error: 'no domain' };
  const r = await call('POST', '/v3/dataforseo_labs/google/domain_rank_overview/live',
    [{ target: h, location_code: locationCode(geo), language_code: 'en' }]);
  if (!r.ok) return r;
  const m = ((r.result[0] || {}).items || [])[0];
  const met = (m && m.metrics) || {};
  const o = met.organic || {}, p = met.paid || {};
  return {
    ok: true, domain: h,
    organic: { keywords: o.count ?? null, etv: o.etv ?? null, top3: (o.pos_1 || 0) + (o.pos_2_3 || 0) },
    paid: { keywords: p.count ?? null, etv: p.etv ?? null, est_cost: p.estimated_paid_traffic_cost ?? null }
  };
}

// The keywords a domain is currently BUYING in Google Search.
async function paidKeywords(domain, geo, limit = 25) {
  const h = host(domain);
  if (!h) return { ok: false, error: 'no domain', items: [] };
  const r = await call('POST', '/v3/dataforseo_labs/google/ranked_keywords/live', [{
    target: h, location_code: locationCode(geo), language_code: 'en', item_types: ['paid'], limit,
    order_by: ['keyword_data.keyword_info.search_volume,desc']
  }]);
  if (!r.ok) return { ...r, items: [] };
  const items = ((r.result[0] || {}).items || []).map(i => {
    const kd = i.keyword_data || {}, ki = kd.keyword_info || {}, se = (i.ranked_serp_element || {}).serp_item || {};
    return { keyword: kd.keyword, volume: ki.search_volume ?? null, cpc: ki.cpc ?? null, competition: ki.competition ?? null, title: se.title || '', url: se.url || '' };
  });
  return { ok: true, items };
}

module.exports = { configured, test, overview, paidKeywords, locationCode };
