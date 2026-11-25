// Meta Marketing API — the brand's ad accounts read DIRECTLY, with any of the
// connected "Continue with Facebook" logins (typically one per client) or a
// Business Manager System User token (agents/oauth.js). Each ad account is read
// with whichever login can see it. Windsor.ai remains the fallback, as for GA4.
//
// Rows are normalised to the SAME field names Windsor returns, so the metrics
// engine never knows which path the data came from — including every conversion
// action type. (On a real account, Leads-objective campaigns reported zero
// standard leads because they optimise for a custom pixel event; reading only
// `lead` would have told the client they bought nothing.)
//
// Ad-level daily pulls use asynchronous report runs — Meta's own recommendation
// for large windows; a synchronous 90-day ad x day request times out.
const https = require('https');
const cancel = require('./cancel');
const oauth = require('./oauth');

const configured = () => oauth.metaConnected();
const labelOf = conn => (oauth.metaIdentities().find(i => String(i.id) === String(conn)) || {}).label || 'Facebook login';

function graph(conn, method, path, params = {}, timeoutMs = 90000) {
  const token = oauth.metaToken(conn);
  if (!token) return Promise.resolve({ ok: false, error: 'This Facebook login is no longer connected.' });
  const qs = new URLSearchParams({ ...params, access_token: token }).toString();
  const fullPath = path.startsWith('http') ? path : `/${oauth.graphVersion()}${path}`;
  return new Promise(resolve => {
    const u = path.startsWith('http') ? new URL(path) : null;
    const req = https.request({
      method, hostname: u ? u.hostname : 'graph.facebook.com',
      path: u ? `${u.pathname}${u.search}` : `${fullPath}?${qs}`, timeout: timeoutMs
    }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ }
        if (!j) return resolve({ ok: false, error: `Meta HTTP ${res.statusCode}` });
        if (j.error) {
          const e = j.error;
          const why = e.code === 190 ? `The Facebook sign-in for ${labelOf(conn)} has expired or was revoked (a password change does this) — log in with it again.`
            : (e.code === 200 || e.code === 10) ? `Permission missing for ${labelOf(conn)}: ${e.message} — that login needs access to this ad account and the ads_read permission.`
            : (e.code === 17 || e.code === 4 || e.code === 80004) ? `Meta rate limit reached — try again in a few minutes. (${e.message})`
            : e.message;
          return resolve({ ok: false, error: why, code: e.code });
        }
        resolve({ ok: true, json: j });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Meta: timeout' }); });
    req.on('error', e => resolve({ ok: false, error: `Meta: ${e.message}` }));
    cancel.track(req);
    req.end();
  });
}

// Every page of a list endpoint.
async function allPages(conn, first, cap = 50000) {
  const out = [];
  let r = first;
  while (r.ok) {
    out.push(...((r.json && r.json.data) || []));
    const next = r.json && r.json.paging && r.json.paging.next;
    if (!next || out.length >= cap) break;
    r = await graph(conn, 'GET', next);
  }
  return r.ok ? { ok: true, rows: out } : { ok: false, error: r.error, rows: out };
}

async function listAdAccounts(conn) {
  const r = await allPages(conn, await graph(conn, 'GET', '/me/adaccounts', { fields: 'id,account_id,name,currency,account_status,business_name', limit: 200 }), 2000);
  if (!r.ok && !r.rows.length) return { ok: false, error: r.error, accounts: [] };
  return { ok: true, accounts: r.rows.map(a => ({ id: a.account_id, name: a.name || a.account_id, currency: a.currency, status: a.account_status, business: a.business_name || '' })) };
}

// Every ad account every login can see, cached for five minutes (dropped on
// every connect / disconnect). An account visible to several logins is listed
// once, with the first login that sees it.
let discCache = null;
async function discoverAll({ force = false } = {}) {
  const ids = oauth.metaIdentities();
  const key = `${oauth.changes()}|${ids.map(i => i.id).join(',')}`;
  if (!force && discCache && discCache.key === key && Date.now() - discCache.at < 300000) return discCache.value;
  const per = await Promise.all(ids.map(async i => ({ ...i, r: await listAdAccounts(i.id) })));
  const accounts = [], seen = new Set();
  for (const i of per) for (const a of (i.r.accounts || [])) if (!seen.has(a.id)) { seen.add(a.id); accounts.push({ ...a, conn: i.id, via: i.label }); }
  const value = { identities: per.map(i => ({ id: i.id, label: i.label, mode: i.mode, accounts: (i.r.accounts || []).length, error: i.r.ok ? '' : i.r.error })), accounts };
  discCache = { key, at: Date.now(), value };
  return value;
}

// ---- normalisation to Windsor's field names ------------------------------------
const ACTION_MAP = {
  actions_lead: 'lead',
  actions_onsite_conversion_lead_grouped: 'onsite_conversion.lead_grouped',
  actions_offsite_conversion_fb_pixel_lead: 'offsite_conversion.fb_pixel_lead',
  actions_offsite_conversion_fb_pixel_complete_registration: 'offsite_conversion.fb_pixel_complete_registration',
  actions_offsite_conversion_fb_pixel_purchase: 'offsite_conversion.fb_pixel_purchase',
  actions_offsite_conversion_fb_pixel_custom: 'offsite_conversion.fb_pixel_custom',
  actions_onsite_conversion_messaging_conversation_started_7d: 'onsite_conversion.messaging_conversation_started_7d'
};
function norm(r, accountName) {
  const acts = r.actions || [];
  const act = t => acts.filter(a => a.action_type === t).reduce((s, a) => s + (Number(a.value) || 0), 0);
  const o = {
    account_name: accountName, campaign: r.campaign_name || '', adset_name: r.adset_name || '', ad_name: r.ad_name || '',
    objective: r.objective || '', date: r.date_start || '',
    spend: Number(r.spend) || 0, impressions: Number(r.impressions) || 0, reach: Number(r.reach) || 0,
    frequency: Number(r.frequency) || 0, clicks: Number(r.clicks) || 0, link_clicks: Number(r.inline_link_clicks) || 0,
    conversions: 0
  };
  for (const [field, type] of Object.entries(ACTION_MAP)) o[field] = act(type);
  // Individual custom conversions arrive as offsite_conversion.custom.<id> when
  // the aggregate is absent.
  if (!o.actions_offsite_conversion_fb_pixel_custom)
    o.actions_offsite_conversion_fb_pixel_custom = acts.filter(a => /^offsite_conversion\.custom\./.test(a.action_type)).reduce((s, a) => s + (Number(a.value) || 0), 0);
  return o;
}

const FIELDS_AD = 'account_name,campaign_name,adset_name,ad_name,objective,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,date_start';

// Asynchronous report run: start, poll, then page through the result.
async function asyncInsights(conn, accountId, params, progress = () => {}) {
  const start = await graph(conn, 'POST', `/act_${accountId}/insights`, params);
  if (!start.ok) return start;
  const id = start.json.report_run_id;
  if (!id) return { ok: false, error: 'Meta did not start the report.' };
  const t0 = Date.now();
  for (;;) {
    cancel.throwIfAborted();
    await new Promise(r => setTimeout(r, 3000));
    const s = await graph(conn, 'GET', `/${id}`, { fields: 'async_status,async_percent_completion' });
    if (!s.ok) return s;
    const st = s.json.async_status;
    progress(`Meta report ${s.json.async_percent_completion || 0}% (${st})`);
    if (st === 'Job Completed') break;
    if (st === 'Job Failed' || st === 'Job Skipped') return { ok: false, error: `Meta report ${st.toLowerCase()}.` };
    if (Date.now() - t0 > 10 * 60 * 1000) return { ok: false, error: 'Meta report did not finish within 10 minutes.' };
  }
  return allPages(conn, await graph(conn, 'GET', `/${id}/insights`, { limit: 500 }));
}

// The same three datasets Windsor provides, for the selected account(s).
async function datasetsFor(accounts, { from, to }, progress = () => {}) {
  const datasets = { 'facebook.campaigns': [], 'facebook.campaign_totals': [], 'facebook.account_totals': [] };
  const diagnostics = [];
  const time_range = JSON.stringify({ since: from, until: to });
  const disc = await discoverAll();
  const find = id => disc.accounts.find(a => a.id === String(id).replace(/^act_/, ''));
  const nameOf = id => (find(id) || {}).name || `act_${id}`;
  const via = [];
  for (const raw of accounts) {
    const id = String(raw).replace(/^act_/, '');
    const name = nameOf(id);
    // The login that can see this account; the first login when none lists it.
    const hit = find(id);
    const conn = hit ? hit.conn : ((oauth.metaIdentities()[0] || {}).id);
    if (conn == null) { diagnostics.push({ source: `Meta Ads (direct) · ${name}`, ok: false, error: 'no Facebook login connected' }); continue; }
    if (!via.includes(labelOf(conn))) via.push(labelOf(conn));
    progress(`Meta (direct, ${labelOf(conn)}) · ${name} — ad-level daily report…`);
    const day = await asyncInsights(conn, id, { level: 'ad', time_range, time_increment: 1, fields: FIELDS_AD, limit: 500 }, m => progress(`Meta (direct) · ${name} — ${m}`));
    if (day.ok) datasets['facebook.campaigns'].push(...day.rows.map(r => norm(r, name)));
    diagnostics.push(day.ok ? { source: `Meta Ads (direct, ${labelOf(conn)}) · ${name} · ad × day`, ok: true, rows: day.rows.length } : { source: `Meta Ads (direct, ${labelOf(conn)}) · ${name}`, ok: false, error: hit ? day.error : `${day.error} — none of the connected Facebook logins lists this ad account` });
    if (!day.ok) continue;
    // Period-level pulls with NO time_increment: Meta de-duplicates reach itself.
    const [camp, acct] = await Promise.all([
      allPages(conn, await graph(conn, 'GET', `/act_${id}/insights`, { level: 'campaign', time_range, fields: 'campaign_name,objective,spend,impressions,reach,frequency,inline_link_clicks', limit: 500 })),
      graph(conn, 'GET', `/act_${id}/insights`, { level: 'account', time_range, fields: 'account_name,spend,impressions,reach,frequency,clicks,inline_link_clicks' })
    ]);
    if (camp.ok) datasets['facebook.campaign_totals'].push(...camp.rows.map(r => ({ account_name: name, campaign: r.campaign_name, objective: r.objective, spend: Number(r.spend) || 0, impressions: Number(r.impressions) || 0, reach: Number(r.reach) || 0, frequency: Number(r.frequency) || 0, link_clicks: Number(r.inline_link_clicks) || 0 })));
    if (acct.ok) datasets['facebook.account_totals'].push(...((acct.json.data) || []).map(r => ({ account_name: name, spend: Number(r.spend) || 0, impressions: Number(r.impressions) || 0, reach: Number(r.reach) || 0, frequency: Number(r.frequency) || 0, clicks: Number(r.clicks) || 0, link_clicks: Number(r.inline_link_clicks) || 0 })));
  }
  const ok = diagnostics.some(d => d.ok);
  return { ok, datasets, diagnostics, via, accountNames: accounts.map(a => nameOf(String(a).replace(/^act_/, ''))) };
}

async function testOne(conn) {
  const label = labelOf(conn);
  const me = await graph(conn, 'GET', '/me', { fields: 'name' });
  if (!me.ok) return { ok: false, message: `${label}: ${me.error}` };
  const info = await oauth.metaDebug(oauth.metaToken(conn));
  const list = await listAdAccounts(conn);
  const exp = info.expires_at ? `until ${new Date(info.expires_at * 1000).toISOString().slice(0, 10)}` : 'does not expire';
  const noRead = info.scopes && info.scopes.length && !info.scopes.includes('ads_read');
  return {
    ok: list.ok && !noRead,
    message: `${me.json.name} (${conn === 'system' ? 'System User token' : 'Facebook sign-in'}, ${exp}) — ` +
      (list.ok ? `${list.accounts.length} ad account(s).` : `ad accounts: ${list.error}`) +
      (noRead ? ' The ads_read permission was NOT granted — log in again and allow it.' : '')
  };
}
async function test(conn) {
  if (!configured()) return { ok: false, message: 'Not connected — press "Continue with Facebook", or save a System User token.' };
  if (conn != null && conn !== '') return testOne(conn === 'system' ? 'system' : Number(conn));
  const rs = await Promise.all(oauth.metaIdentities().map(i => testOne(i.id)));
  discCache = null;
  return { ok: rs.some(r => r.ok), message: rs.map(r => r.message).join('\n') };
}

module.exports = { configured, test, labelOf, listAdAccounts, discoverAll, datasetsFor, norm, ACTION_MAP };
