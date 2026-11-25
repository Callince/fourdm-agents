// Windsor.ai client — the app's line to the brand's OWN campaign and analytics
// data: Meta Ads, Google Ads, GA4, Search Console and the rest.
//
// Built on behaviour measured against the live API on 2026-09-14, not assumed:
//
//  • Use the PER-CONNECTOR endpoint (connectors.windsor.ai/<connector>), never
//    /all. /all fans a request out to every connector on the workspace, so one
//    field another connector rejects fails the whole call — asking GA4 for
//    `country` returned a YouTube error. The per-connector endpoint answered the
//    same GA4 request in 0.7s.
//  • `select_accounts` IS honoured server-side, as BARE ids, comma-separated
//    (`508000145,508385140`, or a Search Console site like `https://komaki.in/`).
//    The `connector__id` form is rejected. Scoping server-side took one brand's
//    28-day Search Console pull from a workspace-wide fan-out to 25s.
//  • Unknown fields come back as {code:'unknown_field'} with "X -> Y" corrections
//    (e.g. landingpage -> landing_page, keyevents -> conversions). The client
//    applies those and retries once instead of failing the pull.
//  • A connector with nothing attached returns {code:'no_accounts_configured'}
//    and a connect_url. That is reported as "not connected", with the link —
//    never as "zero spend", which is what an empty result would otherwise look like.
//  • Meta leads arrive as `actions_lead`; the `leads` field is always empty.
const https = require('https');
const { cred } = require('./creds');

const key = () => cred('windsor_api_key', 'WINDSOR_API_KEY');
const configured = () => !!key();

// What each connector is, and the fields a performance audit needs from it.
// `detail` datasets are pulled for the brand's selected accounts only.
const CONNECTORS = {
  facebook: {
    label: 'Meta Ads (Facebook & Instagram)', kind: 'paid',
    detail: {
      // EVERY conversion action type, not just actions_lead. Measured on a real
      // account (2026-09-14): OUTCOME_LEADS campaigns with Rs 1.4 lakh of spend
      // reported actions_lead = 0 because they optimise for a CUSTOM pixel
      // conversion (1,921 of them). Reading actions_lead alone would have told
      // the client they bought zero leads.
      campaigns: ['account_name', 'campaign', 'adset_name', 'ad_name', 'objective', 'date',
        'spend', 'impressions', 'reach', 'frequency', 'clicks', 'link_clicks', 'actions_lead', 'actions_onsite_conversion_lead_grouped', 'actions_offsite_conversion_fb_pixel_lead', 'actions_offsite_conversion_fb_pixel_custom', 'actions_offsite_conversion_fb_pixel_complete_registration', 'actions_offsite_conversion_fb_pixel_purchase', 'actions_onsite_conversion_messaging_conversation_started_7d', 'conversions'],
      // Period-level pulls with NO date dimension. Reach summed across ad x day
      // rows counts the same person once per day they saw an ad, so it is not
      // reach at all; asked for without a date, Meta de-duplicates it itself.
      campaign_totals: ['account_name', 'campaign', 'objective', 'spend', 'impressions', 'reach', 'frequency', 'link_clicks'],
      account_totals: ['account_name', 'spend', 'impressions', 'reach', 'frequency', 'clicks', 'link_clicks']
    }
  },
  google_ads: {
    label: 'Google Ads', kind: 'paid',
    detail: {
      campaigns: ['account_name', 'campaign', 'ad_group_name', 'campaign_type', 'date',
        'spend', 'impressions', 'clicks', 'conversions', 'conversion_value']
    }
  },
  linkedin: {
    label: 'LinkedIn Ads', kind: 'paid',
    detail: { campaigns: ['account_name', 'campaign', 'date', 'spend', 'impressions', 'clicks', 'conversions', 'leads'] }
  },
  tiktok: {
    label: 'TikTok Ads', kind: 'paid',
    detail: { campaigns: ['account_name', 'campaign', 'adgroup_name', 'date', 'spend', 'impressions', 'clicks', 'conversions', 'reach'] }
  },
  bing: {
    label: 'Microsoft Ads', kind: 'paid',
    detail: { campaigns: ['account_name', 'campaign', 'date', 'spend', 'impressions', 'clicks', 'conversions'] }
  },
  googleanalytics4: {
    label: 'Google Analytics 4', kind: 'analytics',
    detail: {
      traffic: ['account_name', 'date', 'source', 'medium', 'campaign',
        'sessions', 'totalusers', 'newusers', 'engaged_sessions', 'conversions'],
      // Users summed across date x source rows are not users; the period-level
      // pull returns GA4's own de-duplicated count.
      totals: ['account_name', 'sessions', 'totalusers', 'newusers', 'engaged_sessions', 'conversions'],
      events: ['account_name', 'event_name', 'event_count'],
      landing: ['account_name', 'landing_page', 'sessions', 'engaged_sessions', 'conversions']
    }
  },
  searchconsole: {
    label: 'Google Search Console', kind: 'search',
    detail: {
      daily: ['account_name', 'date', 'clicks', 'impressions', 'position'],
      queries: ['account_name', 'query', 'clicks', 'impressions', 'position'],
      pages: ['account_name', 'page', 'clicks', 'impressions', 'position']
    }
  }
};

// ---- transport ---------------------------------------------------------------
function get(pathAndQuery, timeoutMs = 240000) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const req = https.get({ hostname: 'connectors.windsor.ai', path: pathAndQuery, timeout: timeoutMs }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - t0 }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', error: 'timeout', ms: Date.now() - t0 }); });
    req.on('error', e => resolve({ status: 0, body: '', error: e.message, ms: Date.now() - t0 }));
  });
}

// "Did you mean: engagedsessions -> engaged_sessions; eventcount -> event_count"
function corrections(message) {
  const map = {};
  for (const m of String(message || '').matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)) map[m[1]] = m[2];
  return map;
}
function unknownFields(message) {
  const m = String(message || '').match(/Unexpected field\(s\):\s*\{([^}]*)\}/i);
  return m ? m[1].split(',').map(s => s.replace(/['"\s]/g, '')).filter(Boolean) : [];
}

// One call. Returns { ok, rows, code, error, connectUrl, ms, fields }.
async function request(connector, fields, { from, to, preset, accounts, timeoutMs } = {}, _retried = false) {
  if (!configured()) return { ok: false, rows: [], code: 'no_key', error: 'No Windsor.ai API key configured.' };
  const q = new URLSearchParams({ api_key: key(), fields: fields.join(',') });
  if (from && to) { q.set('date_from', from); q.set('date_to', to); }
  else q.set('date_preset', preset || 'last_90d');
  if (accounts && accounts.length) q.set('select_accounts', accounts.join(','));

  const r = await get(`/${connector}?${q.toString()}`, timeoutMs);
  if (r.error) return { ok: false, rows: [], code: 'network', error: `Windsor ${connector}: ${r.error}`, ms: r.ms, fields };

  let j; try { j = JSON.parse(r.body); } catch { j = null; }
  if (!j) return { ok: false, rows: [], code: 'bad_response', error: `Windsor ${connector}: HTTP ${r.status}, unreadable response`, ms: r.ms, fields };

  if (j.error) {
    // Self-correct field names once, using Windsor's own suggestions; drop
    // anything it rejects without a suggestion.
    if (j.code === 'unknown_field' && !_retried) {
      const fix = corrections(j.error);
      const bad = new Set(unknownFields(j.error));
      const next = [...new Set(fields.map(f => fix[f] || (bad.has(f) ? null : f)).filter(Boolean))];
      if (next.length && next.join() !== fields.join()) return request(connector, next, { from, to, preset, accounts, timeoutMs }, true);
    }
    return {
      ok: false, rows: [], code: j.code || 'error', error: String(j.error).slice(0, 400),
      connectUrl: (j.details && j.details.connect_url) || null, ms: r.ms, fields
    };
  }
  const rows = Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : []);
  return { ok: true, rows, ms: r.ms, fields };
}

// ---- account discovery --------------------------------------------------------
// Which accounts exist on each connector — a cheap aggregate call (no date or
// dimension breakdown, so Search Console answers in ~2s rather than minutes).
let discovered = null, discoveredAt = 0;

async function discover({ force = false } = {}) {
  if (!force && discovered && Date.now() - discoveredAt < 10 * 60 * 1000) return discovered;
  const out = {};
  await Promise.all(Object.entries(CONNECTORS).map(async ([id, c]) => {
    const metric = c.kind === 'paid' ? 'spend' : (c.kind === 'search' ? 'clicks' : 'sessions');
    const r = await request(id, ['account_id', 'account_name', metric], { preset: 'last_90d', timeoutMs: 90000 });
    if (!r.ok) {
      out[id] = { label: c.label, kind: c.kind, connected: false, code: r.code, error: r.error, connectUrl: r.connectUrl, accounts: [] };
      return;
    }
    const byId = {};
    for (const row of r.rows) {
      const aid = String(row.account_id || row.account_name || '').trim();
      if (!aid) continue;
      const a = byId[aid] || (byId[aid] = { id: aid, name: String(row.account_name || aid), volume: 0 });
      a.volume += Number(row[metric]) || 0;
    }
    out[id] = { label: c.label, kind: c.kind, connected: true, metric, accounts: Object.values(byId).sort((a, b) => b.volume - a.volume) };
  }));
  discovered = out; discoveredAt = Date.now();
  return out;
}

// ---- brand matching -----------------------------------------------------------
// Preselects the accounts that look like this brand. It is only a suggestion:
// the brief stores the user's explicit selection, because an audit run against
// the wrong account is worse than one run against none.
const norm = s => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^sc-domain:/, '').replace(/^www\./, '').replace(/[^a-z0-9]+/g, ' ').trim();
function hostOf(u) {
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); }
  catch { return String(u || '').replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''); }
}
function matcher(brand, url) {
  const host = hostOf(url || '');
  const label = host.split('.')[0] || '';
  const tokens = norm(brand).split(' ').filter(t => t.length >= 3);
  return name => {
    const n = norm(name); if (!n) return false;
    const compact = n.replace(/ /g, '');
    if (host && (n.includes(norm(host)) || compact.includes(host.replace(/[^a-z0-9]/g, '')))) return true;
    if (label.length >= 4 && compact.includes(label)) return true;
    return tokens.length > 0 && tokens.every(t => n.includes(t));
  };
}
function suggest(brand, url, disc) {
  const m = matcher(brand, url);
  const out = {};
  for (const [id, c] of Object.entries(disc || {})) {
    if (!c.connected) continue;
    const hit = c.accounts.filter(a => m(a.name) || m(a.id)).map(a => a.id);
    if (hit.length) out[id] = hit;
  }
  return out;
}

// ---- the brand's detail pull ---------------------------------------------------
// selection: { facebook: ['id',...], googleanalytics4: [...], ... }
// Returns { datasets: { 'facebook.campaigns': rows, ... }, diagnostics: [...] }
async function pullForBrand(selection, { from, to }, progress = () => {}) {
  const datasets = {};
  const diagnostics = [];
  const jobs = [];
  for (const [id, accounts] of Object.entries(selection || {})) {
    const c = CONNECTORS[id];
    if (!c || !accounts || !accounts.length) continue;
    for (const [name, fields] of Object.entries(c.detail)) {
      jobs.push({ id, name, fields, accounts, label: c.label });
    }
  }
  let done = 0;
  // Bounded concurrency: Windsor queues heavy pulls, and firing all eight at once
  // mostly makes each one slower.
  const width = 3;
  const queue = jobs.slice();
  async function worker() {
    while (queue.length) {
      const j = queue.shift();
      progress(`Windsor · ${j.label} — ${j.name}…`);
      const r = await request(j.id, j.fields, { from, to, accounts: j.accounts });
      done++;
      if (r.ok) {
        datasets[`${j.id}.${j.name}`] = r.rows;
        diagnostics.push({ source: `Windsor · ${j.label} · ${j.name}`, ok: true, rows: r.rows.length, seconds: Math.round(r.ms / 100) / 10 });
      } else {
        diagnostics.push({ source: `Windsor · ${j.label} · ${j.name}`, ok: false, code: r.code, error: r.error, connectUrl: r.connectUrl });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return { datasets, diagnostics, jobs: jobs.length, done };
}

module.exports = { configured, CONNECTORS, request, discover, suggest, matcher, pullForBrand, hostOf };
