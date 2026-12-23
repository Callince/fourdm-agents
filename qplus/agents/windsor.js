// Windsor.ai — the brand's OWN first-party data (Search Console, GA4, Facebook
// Page, Instagram, YouTube, Meta Ads), read per brand rather than per workspace.
//
// Shared by the nine agent-network apps (seo/strategy/content/performance/
// social ×3/qplus/rplus); the same file sits in each app's agents/ folder.
// Pattern ported from perfaudit/agents/windsor.js, measured on the live API:
//  • PER-CONNECTOR endpoint (connectors.windsor.ai/<connector>), never /all —
//    /all fans out to every connector and one bad field fails the whole call.
//  • `select_accounts` is honoured server-side as BARE ids, comma-separated
//    (a GSC site like https://komaki.in/, a GA4 property id, a page id).
//  • unknown fields come back as {code:'unknown_field'} with "a -> b" hints:
//    applied once and retried.
//  • facebook_organic fails the WHOLE call if any page on the workspace lacks
//    permission ("#200 … [Error pulling data for account N]"), so it is only
//    ever asked for with select_accounts; when discovery cannot list pages the
//    page id has to be pinned on the brief (windsor_accounts.facebook_organic).
//
// Account choice per brand: ids pinned on the brief win (project
// windsor_accounts / seo_accounts / ad_accounts → "windsor accounts" /
// "windsor_<connector>"), else accounts whose name/id match the brand + site.
// Every decision is logged as `[route] <brand> <source> -> windsor|apify|none`.
const https = require('https');

// pinStore (optional): { get(brandKey) → JSON string|obj, set(brandKey, obj) } — the app's settings
// table, so a brand's Windsor account ids can be pinned even where the brief has no field for them.
module.exports = function makeWindsor(keyFn, log = (...a) => console.log(...a), pinStore = null) {
  const key = () => (keyFn && keyFn()) || '';
  const configured = () => !!key();

  // What each connector contributes, the cheap metric used to list accounts,
  // and the period-level (no date dimension) fields read for a brand.
  const CONNECTORS = {
    searchconsole:    { label: 'Google Search Console', metric: 'clicks',
      totals: ['account_id', 'account_name', 'clicks', 'impressions', 'position'],
      details: { query: ['account_id', 'account_name', 'query', 'clicks', 'impressions', 'position'],
                 page:  ['account_id', 'account_name', 'page', 'clicks', 'impressions', 'position'] } },
    googleanalytics4: { label: 'Google Analytics 4', metric: 'sessions',
      totals: ['account_id', 'account_name', 'sessions', 'totalusers', 'conversions', 'totalrevenue'] },
    facebook_organic: { label: 'Facebook Page', metric: 'page_follows', discoverBlocked: true,
      totals: ['account_id', 'account_name', 'page_impressions', 'page_post_engagements', 'page_follows'] },
    instagram:        { label: 'Instagram', metric: 'reach',
      totals: ['account_id', 'account_name', 'reach', 'views', 'total_interactions'] },
    youtube:          { label: 'YouTube', metric: 'views',
      totals: ['account_id', 'account_name', 'views', 'likes', 'comments', 'estimated_minutes_watched'] },
    facebook:         { label: 'Meta Ads', metric: 'spend',
      totals: ['account_id', 'account_name', 'spend', 'impressions', 'clicks', 'reach', 'conversions'] }
  };
  // Brief platform key → Windsor connector for the brand's own profile.
  const SOCIAL = { instagram: 'instagram', facebook: 'facebook_organic', youtube: 'youtube' };

  // ---- transport ---------------------------------------------------------------
  function get(pathAndQuery, timeoutMs) {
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
  const corrections = msg => { const m = {}; for (const x of String(msg || '').matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)) m[x[1]] = x[2]; return m; };
  const unknownFields = msg => { const m = String(msg || '').match(/Unexpected field\(s\):\s*\{([^}]*)\}/i); return m ? m[1].split(',').map(s => s.replace(/['"\s]/g, '')).filter(Boolean) : []; };
  const scrub = s => { const k = key(); return k ? String(s || '').split(k).join('***') : String(s || ''); };

  // One call → { ok, rows, code, error, connectUrl, ms }.
  async function request(connector, fields, { from, to, preset, accounts, timeoutMs = 180000 } = {}, retried = false) {
    if (!configured()) return { ok: false, rows: [], code: 'no_key', error: 'No Windsor.ai API key configured.' };
    const q = new URLSearchParams({ api_key: key(), fields: fields.join(',') });
    if (from && to) { q.set('date_from', from); q.set('date_to', to); } else q.set('date_preset', preset || 'last_28d');
    if (accounts && accounts.length) q.set('select_accounts', accounts.join(','));
    const r = await get(`/${connector}?${q.toString()}`, timeoutMs);
    if (r.error) return { ok: false, rows: [], code: 'network', error: `Windsor ${connector}: ${r.error}`, ms: r.ms };
    let j; try { j = JSON.parse(r.body); } catch { j = null; }
    if (!j) return { ok: false, rows: [], code: 'bad_response', error: `Windsor ${connector}: HTTP ${r.status}, unreadable response`, ms: r.ms };
    if (!Array.isArray(j) && j.error) {
      if (j.code === 'unknown_field' && !retried) {
        const fix = corrections(j.error), bad = new Set(unknownFields(j.error));
        const next = [...new Set(fields.map(f => fix[f] || (bad.has(f) ? null : f)).filter(Boolean))];
        if (next.length && next.join() !== fields.join()) return request(connector, next, { from, to, preset, accounts, timeoutMs }, true);
      }
      return { ok: false, rows: [], code: j.code || 'error', error: scrub(j.error).slice(0, 300), connectUrl: (j.details && j.details.connect_url) || null, ms: r.ms };
    }
    return { ok: true, rows: Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : []), ms: r.ms };
  }

  // ---- account discovery (cheap: account fields + one metric, no dates) --------
  let disc = null, discAt = 0;
  async function discover({ force = false } = {}) {
    if (!force && disc && Date.now() - discAt < 10 * 60 * 1000) return disc;
    const out = {};
    await Promise.all(Object.entries(CONNECTORS).map(async ([id, c]) => {
      const r = await request(id, ['account_id', 'account_name', c.metric], { preset: 'last_90d', timeoutMs: 90000 });
      if (!r.ok) { out[id] = { label: c.label, connected: r.code !== 'no_accounts_configured', listed: false, code: r.code, error: r.error, connectUrl: r.connectUrl, accounts: [] }; return; }
      const by = {};
      for (const row of r.rows) {
        const aid = String(row.account_id || row.account_name || '').trim(); if (!aid) continue;
        const a = by[aid] || (by[aid] = { id: aid, name: String(row.account_name || aid), volume: 0 });
        a.volume += Number(row[c.metric]) || 0;
      }
      out[id] = { label: c.label, connected: true, listed: true, accounts: Object.values(by).sort((a, b) => b.volume - a.volume) };
    }));
    disc = out; discAt = Date.now();
    return out;
  }

  // ---- brand matching ------------------------------------------------------------
  const norm = s => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^sc-domain:/, '').replace(/^www\./, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const normId = s => String(s || '').trim().toLowerCase().replace(/^sc-domain:/, '').replace(/^properties\//, '').replace(/^act_/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  function hostOf(u) {
    try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); }
    catch { return String(u || '').replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''); }
  }
  function matcher(brand, url, extra = []) {
    const host = hostOf(url || '');
    const label = host.split('.')[0] || '';
    const tokens = norm(brand).split(' ').filter(t => t.length >= 3);
    const handles = extra.map(h => norm(String(h).replace(/^@/, '').replace(/^.*\/(?=[^/]+\/?$)/, ''))).map(h => h.replace(/ /g, '')).filter(h => h.length >= 3);
    return name => {
      const n = norm(name); if (!n) return false;
      const compact = n.replace(/ /g, '');
      if (handles.some(h => compact === h || compact.includes(h))) return true;
      if (host && (n.includes(norm(host)) || compact.includes(host.replace(/[^a-z0-9]/g, '')))) return true;
      if (label.length >= 4 && compact.includes(label)) return true;
      return tokens.length > 0 && tokens.every(t => n.includes(t));
    };
  }

  const brandKey = b => 'windsor_accounts:' + String(b || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  // Pin a brand's accounts: { searchconsole: ['https://x.com/'], googleanalytics4: ['123'], … }.
  function setPins(brand, map) {
    if (!pinStore) throw new Error('pinning is not available in this app');
    const clean = {};
    for (const [k, v] of Object.entries(map || {})) if (CONNECTORS[k]) { const ids = (Array.isArray(v) ? v : String(v).split(',')).map(x => String(x).trim()).filter(Boolean); if (ids.length) clean[k] = ids; }
    pinStore.set(brandKey(brand), JSON.stringify(clean));
    return clean;
  }
  // Pinned ids/names on the brief, per connector (or for any connector).
  function pins(project) {
    const per = {}, any = [];
    const take = v => (Array.isArray(v) ? v : String(v || '').split(/[|,]/)).map(s => String(s).trim()).filter(Boolean);
    const objs = [];
    if (pinStore && project) {
      try { let v = pinStore.get(brandKey(project.brand)); if (typeof v === 'string') v = JSON.parse(v); if (v && typeof v === 'object') objs.push(['windsor_accounts', v]); } catch { /* ignore a bad pin */ }
    }
    for (const f of ['windsor_accounts', 'seo_accounts', 'ad_accounts']) {
      let a = project && project[f];
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
      if (a && typeof a === 'object') objs.push([f, a]);
    }
    for (const [f, a] of objs) {
      for (const [k, v] of Object.entries(a)) {
        const kk = String(k).toLowerCase().replace(/[\s-]+/g, '_');
        const conn = f === 'windsor_accounts' ? kk : (kk.startsWith('windsor_') ? kk.slice(8) : null);
        if (conn && CONNECTORS[conn]) (per[conn] = per[conn] || []).push(...take(v));
        else if (kk === 'windsor_accounts') any.push(...take(v));
      }
    }
    return { per, any };
  }

  // Which accounts to read for this brand on one connector, and why.
  function pick(project, id, d, extra = []) {
    const p = pins(project);
    const c = d[id] || { accounts: [] };
    if (p.per[id] && p.per[id].length) {
      const ids = p.per[id].map(v => { const a = c.accounts.find(x => normId(x.id) === normId(v) || norm(x.name) === norm(v)); return a ? a.id : v; });
      return { ids, how: 'pinned on the brief' };
    }
    if (p.any.length && c.accounts.length) {
      const ids = c.accounts.filter(a => p.any.some(v => normId(v) === normId(a.id) || norm(v) === norm(a.name))).map(a => a.id);
      if (ids.length) return { ids, how: 'pinned on the brief' };
    }
    const m = matcher(project && project.brand, project && project.url, extra);
    let hits = c.accounts.filter(a => m(a.name) || m(a.id));
    // Several GA4 properties for one brand: summing them double-counts, keep the largest.
    if (id === 'googleanalytics4' && hits.length > 1) hits = [hits[0]];
    return { ids: hits.map(a => a.id), how: hits.length ? 'auto-matched by brand / site' : '' };
  }

  // Defence in depth: only rows whose account is one we asked for.
  const keepRow = (row, ids) => { const r = normId(row.account_id || row.account_name); return !!r && ids.some(i => normId(i) === r); };

  // ---- the brand's scoped pull ---------------------------------------------------
  // Returns rows tagged with `datasource` (+ `_detail` for GSC query/page rows,
  // which must not be summed into totals) and a per-connector route log.
  async function scoped(project, preset = 'last_28d') {
    const brand = (project && project.brand) || 'brand';
    const d = await discover();
    const rows = [], routes = [], matchedAccounts = [], allAccounts = [];
    for (const c of Object.values(d)) for (const a of c.accounts) allAccounts.push(a.name);
    await Promise.all(Object.entries(CONNECTORS).map(async ([id, c]) => {
      const dc = d[id] || {};
      if (!dc.connected) { routes.push({ source: c.label, route: 'none', reason: dc.code === 'no_accounts_configured' ? 'not connected in Windsor.ai' : (dc.error || 'unavailable') }); return; }
      const { ids, how } = pick(project, id, d);
      if (!ids.length) { routes.push({ source: c.label, route: 'none', reason: c.discoverBlocked && !dc.listed ? 'Windsor cannot list pages (permission error on another page) — pin the page id as windsor_accounts.facebook_organic' : `no ${c.label} account on Windsor matches ${brand}` }); return; }
      const jobs = [['', c.totals], ...Object.entries(c.details || {})];
      let ok = 0, err = '';
      await Promise.all(jobs.map(async ([detail, fields]) => {
        const r = await request(id, fields, { preset, accounts: ids, timeoutMs: 240000 });
        if (!r.ok) { err = r.error || r.code; return; }
        ok++;
        for (const row of r.rows) {
          if (!keepRow(row, ids)) continue;
          rows.push({ ...row, datasource: id, account_name: row.account_name || row.account_id, _detail: detail || undefined, _how: how,
            users: row.users != null ? row.users : row.totalusers,
            revenue: row.revenue != null ? row.revenue : row.totalrevenue,
            impressions: row.impressions != null ? row.impressions : (row.page_impressions != null ? row.page_impressions : row.views),
            engagement: row.engagement != null ? row.engagement : (row.page_post_engagements != null ? row.page_post_engagements : row.total_interactions) });
        }
      }));
      if (ok) {
        const names = ids.map(i => ((dc.accounts || []).find(a => a.id === i) || {}).name || i);
        matchedAccounts.push(...names);
        routes.push({ source: c.label, route: 'windsor', reason: `${names.join(', ')} (${how})` });
      } else routes.push({ source: c.label, route: 'none', reason: `Windsor call failed: ${err}` });
    }));
    for (const r of routes) log(`[route] ${brand} ${r.source} -> ${r.route} (${r.reason})`);
    return { rows, routes, matchedAccounts: [...new Set(matchedAccounts)], allAccounts: [...new Set(allAccounts)], totalRows: rows.length };
  }

  // ---- the brand's OWN social profile: Windsor first ------------------------------
  // platformKey: instagram | facebook | youtube. Returns { route:'windsor', line }
  // or { route:null, reason } so the caller falls back to its Apify scrape.
  async function ownProfile(project, platformKey, handle, preset = 'last_28d') {
    const id = SOCIAL[platformKey];
    if (!id) return { route: null, reason: 'no Windsor connector for this platform' };
    if (!configured()) return { route: null, reason: 'no Windsor key' };
    const d = await discover();
    if (!d[id] || !d[id].connected) return { route: null, reason: `${CONNECTORS[id].label} not connected in Windsor.ai` };
    const { ids, how } = pick(project, id, d, handle ? [handle] : []);
    if (!ids.length) return { route: null, reason: `no ${CONNECTORS[id].label} account on Windsor matches ${(project && project.brand) || 'the brand'}` };
    const sel = ids.slice(0, 1);
    const name = ((d[id].accounts || []).find(a => a.id === sel[0]) || {}).name || sel[0];
    const sum = (rows, f) => rows.reduce((s, r) => s + (Number(r[f]) || 0), 0);
    const fmt = n => Number(n || 0).toLocaleString('en-US');
    const per = String(preset).replace(/^last_(\d+)d$/, 'last $1 days');
    if (id === 'instagram') {
      const [snap, pd] = await Promise.all([
        request(id, ['account_id', 'account_name', 'followers_count', 'media_count'], { preset: 'last_7d', accounts: sel, timeoutMs: 60000 }),
        request(id, ['account_id', 'account_name', 'reach', 'views', 'total_interactions', 'likes', 'comments'], { preset, accounts: sel, timeoutMs: 90000 })
      ]);
      if (!snap.ok && !pd.ok) return { route: null, reason: `Windsor call failed: ${snap.error || pd.error}` };
      const s = (snap.rows || []).find(r => r.followers_count != null) || {};
      const p = pd.rows || [];
      return { route: 'windsor', line: `${name}: ${fmt(s.followers_count)} followers, ${fmt(s.media_count)} posts; ${per} ${fmt(sum(p, 'reach'))} reach (daily sum), ${fmt(sum(p, 'views'))} views, ${fmt(sum(p, 'total_interactions'))} interactions (${fmt(sum(p, 'likes'))} likes, ${fmt(sum(p, 'comments'))} comments) [Windsor.ai, ${how}]` };
    }
    if (id === 'youtube') {
      const r = await request(id, ['account_id', 'account_name', 'subscriber_count', 'views', 'likes', 'comments', 'estimated_minutes_watched'], { preset, accounts: sel, timeoutMs: 90000 });
      if (!r.ok) return { route: null, reason: `Windsor call failed: ${r.error}` };
      const x = r.rows[0] || {};
      return { route: 'windsor', line: `${name}: ${fmt(x.subscriber_count)} subscribers; ${per} ${fmt(sum(r.rows, 'views'))} views, ${fmt(sum(r.rows, 'estimated_minutes_watched'))} minutes watched, ${fmt(sum(r.rows, 'likes'))} likes, ${fmt(sum(r.rows, 'comments'))} comments [Windsor.ai, ${how}]` };
    }
    const r = await request(id, ['account_id', 'account_name', 'page_follows', 'page_impressions', 'page_post_engagements'], { preset, accounts: sel, timeoutMs: 90000 });
    if (!r.ok) return { route: null, reason: `Windsor call failed: ${r.error}` };
    const fol = Math.max(0, ...r.rows.map(x => Number(x.page_follows) || 0));
    return { route: 'windsor', line: `${name}: ${fmt(fol)} followers; ${per} ${fmt(sum(r.rows, 'page_impressions'))} impressions, ${fmt(sum(r.rows, 'page_post_engagements'))} post engagements [Windsor.ai, ${how}]` };
  }


  // A ready-made data block for apps without their own Windsor summariser:
  // the brand's first-party totals per source plus the route per source.
  async function block(project, preset = 'last_28d') {
    const brand = (project && project.brand) || 'brand';
    const w = await scoped(project, preset);
    const fmt = n => Math.round(Number(n || 0)).toLocaleString('en-US');
    const by = {};
    for (const r of w.rows) {
      if (r._detail) continue;
      const b = by[r.datasource] || (by[r.datasource] = { label: CONNECTORS[r.datasource].label, impressions: 0, clicks: 0, sessions: 0, users: 0, conversions: 0, spend: 0, reach: 0, engagement: 0, views: 0, pos: 0, n: 0 });
      for (const f of ['impressions', 'clicks', 'sessions', 'users', 'conversions', 'spend', 'reach', 'engagement', 'views']) b[f] += Number(r[f]) || 0;
      if (r.position != null && r.position !== '') { b.pos += Number(r.position); b.n++; }
    }
    const lines = Object.values(by).map(b => {
      const bits = [];
      for (const f of ['impressions', 'clicks', 'sessions', 'users', 'conversions', 'spend', 'reach', 'engagement', 'views']) if (b[f]) bits.push(`${fmt(b[f])} ${f}`);
      if (b.n) bits.push(`avg position ${(b.pos / b.n).toFixed(1)}`);
      return `  - ${b.label}: ${bits.join(' · ') || 'no activity'}`;
    });
    const routes = w.routes.map(r => `  - ${r.source} → ${r.route === 'windsor' ? 'Windsor.ai' : 'none'} (${r.reason})`).join('\n');
    const text = lines.length
      ? `Windsor.ai — FIRST-PARTY data for ${brand} ONLY (accounts: ${w.matchedAccounts.join(', ')}), ${String(preset).replace(/^last_(\d+)d$/, 'last $1 days')}:\n${lines.join('\n')}\nRoute per source:\n${routes}`
      : '';
    return { text, routes: w.routes, routesText: routes, matchedAccounts: w.matchedAccounts, rows: w.rows.length };
  }

  // Accounts per connector, for picking ids on a brief (GET /api/windsor/accounts).
  async function accounts({ force = false, brand = '', url = '' } = {}) {
    if (!configured()) return { configured: false, connectors: {} };
    const d = await discover({ force });
    const suggestion = {};
    if (brand || url) { const m = matcher(brand, url); for (const [id, c] of Object.entries(d)) { const h = c.accounts.filter(a => m(a.name) || m(a.id)).map(a => a.id); if (h.length) suggestion[id] = h; } }
    let pinned = null; try { pinned = pinStore && brand ? JSON.parse(pinStore.get(brandKey(brand)) || 'null') : null; } catch { /* */ }
    return { configured: true, connectors: d, suggestion, pinned, pin_as: 'POST /api/windsor/pins { brand, accounts: { "<connector>": ["<account id>", …] } } (or seo_accounts / ad_accounts key "windsor_<connector>" on the brief)' };
  }

  return { configured, CONNECTORS, SOCIAL, request, discover, matcher, pick, scoped, block, ownProfile, accounts, setPins, hostOf };
};
