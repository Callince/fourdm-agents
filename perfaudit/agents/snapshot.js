// The measured snapshot — every first-party, competitor and lead figure for one
// brief, gathered once, computed once, stored, and then shared by all eleven
// agents, the dashboard and every export. One set of numbers for the whole
// audit: an agent can never quote a CPL that differs from the dashboard's.
//
// FIRST-PARTY PRECEDENCE (the user's rule): GA4, Search Console and Meta Ads are
// read DIRECTLY — with the user's own "Sign in with Google" / "Continue with
// Facebook" login, or the service-account / System User alternative — whenever
// that is set up. Windsor.ai is consulted for them only when no key is configured, or
// when the key cannot resolve this brand's property/site (not added to it, no
// match). Whichever path was used, and why, is recorded in `provenance` and
// shown on the dashboard and in the deliverable.
const { db } = require('../db');
const windsor = require('./windsor');
const google = require('./google');
const meta = require('./meta');
const adlib = require('./adlib');
const dfs = require('./dfs');
const ahrefs = require('./ahrefs');
const leads = require('./leadfile');
const metrics = require('./metrics');
const path = require('path');
const fs = require('fs');

const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');

const norm = s => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^sc-domain:/, '').replace(/^www\./, '').replace(/[^a-z0-9]+/g, ' ').trim();
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, k) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };

// The audit window, from the brief's start/end dates. Defaults to the last 90
// days, which is the window the competitor analysis is specified against.
function windowOf(p) {
  let from = String(p.audit_start || '').trim(), to = String(p.audit_end || '').trim();
  if (!to) to = addDays(today(), -1);
  if (!from) from = addDays(to, -89);
  if (from > to) [from, to] = [to, from];
  return { from, to, days: Math.round((new Date(to) - new Date(from)) / 86400000) + 1 };
}

// ---- GA4 / GSC resolution ----------------------------------------------------
async function resolveGa4(p, disc, notes) {
  if (google.configured()) {
    // Every connected Google login (one per client, typically) + the service account.
    const all = await google.discoverAll();
    let prop = String(p.ga4_property || '').replace(/^properties\//, '').trim();
    let how = 'named on the brief', conn = null;
    if (prop) {
      const c = await google.connFor('ga4', prop);
      conn = c.conn;
      if (!c.listed) notes.push(`GA4 direct: none of the connected Google logins lists property ${prop} — trying ${google.labelOf(conn)}; if it fails, sign in with the client's Google account that has access.`);
    } else {
      const m = windsor.matcher(p.brand, p.url);
      const hit = all.properties.find(x => m(x.name) || m(x.account));
      if (hit) { prop = hit.id; conn = hit.conn; how = `auto-matched "${hit.name}" among ${all.properties.length} properties the connected Google logins can see`; }
      else notes.push(`GA4 direct: the ${all.identities.length} connected Google login(s) can see ${all.properties.length} propert${all.properties.length === 1 ? 'y' : 'ies'}, none of which matches ${p.brand} — pick the property on the brief, or sign in with the client's Google account.${all.identities.some(i => i.errors.length) ? ' Errors: ' + all.identities.filter(i => i.errors.length).map(i => `${i.label}: ${i.errors[0]}`).join('; ') : ''}`);
    }
    if (prop && conn != null) return { via: 'direct', property: prop, conn, how };
  }
  const sel = (p.windsor_accounts || {}).googleanalytics4;
  const auto = !sel || !sel.length;
  const ids = auto ? (windsor.suggest(p.brand, p.url, disc).googleanalytics4 || []) : sel;
  if (!windsor.configured()) return { via: 'none', reason: google.configured() ? 'no connected Google login could resolve the property and Windsor.ai is not configured' : 'no Google sign-in, no service-account key and no Windsor.ai key' };
  if (!disc.googleanalytics4 || !disc.googleanalytics4.connected) return { via: 'none', reason: `GA4 is not connected in Windsor.ai${disc.googleanalytics4 && disc.googleanalytics4.connectUrl ? ` — connect it at ${disc.googleanalytics4.connectUrl}` : ''}` };
  if (!ids.length) return { via: 'none', reason: `Windsor.ai has ${disc.googleanalytics4.accounts.length} GA4 account(s), none matching ${p.brand} — pick the right one on the brief` };
  return { via: 'windsor', accounts: ids, how: auto ? (ids.length > 1 ? `AUTO-MATCHED ${ids.length} properties — review and pick the right one(s) on the brief; their sessions are being summed` : 'auto-matched in Windsor.ai') : 'selected on the brief' };
}

async function resolveGsc(p, disc, notes) {
  if (google.configured()) {
    const all = await google.discoverAll();
    let site = String(p.gsc_site || '').trim();
    let how = 'named on the brief', conn = null;
    if (site) {
      const c = await google.connFor('gsc', site);
      conn = c.conn;
      if (!c.listed) notes.push(`Search Console direct: none of the connected Google logins lists ${site} — trying ${google.labelOf(conn)}.`);
    } else {
      const m = windsor.matcher(p.brand, p.url);
      const hit = all.sites.find(x => m(x.id));
      if (hit) { site = hit.id; conn = hit.conn; how = `auto-matched ${hit.id} among ${all.sites.length} site(s) the connected Google logins can see`; }
      else notes.push(`Search Console direct: the connected Google login(s) can see ${all.sites.length} site(s), none matching ${p.url || p.brand}.`);
    }
    if (site && conn != null) return { via: 'direct', site, conn, how };
  }
  const sel = (p.windsor_accounts || {}).searchconsole;
  const auto = !sel || !sel.length;
  const ids = auto ? (windsor.suggest(p.brand, p.url, disc).searchconsole || []) : sel;
  if (!windsor.configured()) return { via: 'none', reason: google.configured() ? 'no connected Google login could resolve the site and Windsor.ai is not configured' : 'no Google sign-in, no service-account key and no Windsor.ai key' };
  if (!disc.searchconsole || !disc.searchconsole.connected) return { via: 'none', reason: `Search Console is not connected in Windsor.ai${disc.searchconsole && disc.searchconsole.connectUrl ? ` — connect it at ${disc.searchconsole.connectUrl}` : ''}` };
  if (!ids.length) return { via: 'none', reason: `Windsor.ai has ${disc.searchconsole.accounts.length} Search Console site(s), none matching ${p.url || p.brand}` };
  return { via: 'windsor', accounts: ids, how: auto ? 'auto-matched in Windsor.ai' : 'selected on the brief' };
}

// ---- targets from Agent 2 --------------------------------------------------------
// Agent 2 reads the strategy document and emits a "KPI targets" table with fixed
// columns. The comparison to actuals is then done here, in code.
function targetsFromRuns(projectId) {
  const row = db.prepare("SELECT data FROM runs WHERE project_id = ? AND agent = 'strategy' AND status = 'done' ORDER BY id DESC LIMIT 1").get(projectId);
  if (!row) return null;
  let d; try { d = JSON.parse(row.data); } catch { return null; }
  const sec = (d.sections || []).find(s => s.table && /kpi target|targets? (set|from)|target metrics/i.test(s.heading || ''));
  if (!sec) return null;
  const cols = (sec.table.columns || []).map(c => String(c).toLowerCase());
  const ci = re => cols.findIndex(c => re.test(c));
  const im = ci(/metric|kpi/), it = ci(/target/), iu = ci(/unit/), ip = ci(/period|timeframe/), is = ci(/where|source|document|slide|page/);
  if (im < 0 || it < 0) return null;
  return (sec.table.rows || []).map(r => ({
    metric: r[im], target: r[it], unit: iu >= 0 ? r[iu] : '', period: ip >= 0 ? r[ip] : '', source: is >= 0 ? r[is] : ''
  })).filter(t => t.metric && t.target);
}

// ---- influencer roster ------------------------------------------------------------
// "Name | platform | handle | fee" per line, loosely.
function parseRoster(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const p = l.split(/\s*[|,;\t]\s*/);
    return { name: p[0] || '', platform: p[1] || '', handle: p[2] || '', fee: p[3] || '', note: p.slice(4).join(' ') };
  }).slice(0, 60);
}
function rosterAttribution(roster, site) {
  if (!roster.length) return [];
  // Without GA4 the roster is still listed — as unattributable, with the reason —
  // rather than disappearing, which would read as "no influencers ran".
  if (!site) return roster.map(r => ({ ...r, tagged_sessions: null, conversions: null, matched_utm_rows: 0, cost_per_session: null, cost_per_conversion: null, attributable: false, reason: 'GA4 was not read' }));
  const traffic = site.influencer && site.influencer.by ? site.influencer.by : [];
  return roster.map(r => {
    const keys = [r.name, r.handle.replace(/^@/, '')].map(norm).filter(k => k.length >= 3);
    const hits = traffic.filter(t => keys.some(k => norm(t.source_medium_campaign).includes(k)));
    const sessions = hits.reduce((s, h) => s + h.sessions, 0), conv = hits.reduce((s, h) => s + h.conversions, 0);
    const fee = metrics.parseMoney(r.fee);
    return {
      ...r, tagged_sessions: sessions, conversions: conv, matched_utm_rows: hits.length,
      cost_per_session: fee && sessions ? Math.round((fee / sessions) * 100) / 100 : null,
      cost_per_conversion: fee && conv ? Math.round((fee / conv) * 100) / 100 : null,
      attributable: hits.length > 0
    };
  });
}

// ---- build ------------------------------------------------------------------------
async function build(p, progress = () => {}) {
  const window = windowOf(p);
  const provenance = [];
  const diagnostics = [];
  const notes = [];
  const datasets = {};

  // 1. What Windsor can see (cheap; account-level aggregates).
  let disc = {};
  if (windsor.configured()) {
    progress(4, 'Checking which Windsor.ai connectors and accounts exist…');
    disc = await windsor.discover();
  }

  // 2. GA4 + Search Console, direct first.
  progress(8, 'Resolving GA4 and Search Console (direct key first, Windsor.ai second)…');
  const [ga4, gsc] = await Promise.all([resolveGa4(p, disc, notes), resolveGsc(p, disc, notes)]);
  const windsorSel = {};
  if (ga4.via === 'direct') {
    progress(12, `GA4 — reading property ${ga4.property} directly…`);
    const r = await google.ga4Datasets(ga4.conn, ga4.property, window, `GA4 ${ga4.property}`);
    Object.assign(datasets, r.datasets); diagnostics.push(...r.diagnostics);
    if (!r.ok && windsor.configured()) {
      // The key is present but the property refused it — fall back rather than
      // leave the audit without its site data, and say so.
      const ids = (p.windsor_accounts || {}).googleanalytics4 || windsor.suggest(p.brand, p.url, disc).googleanalytics4 || [];
      notes.push(`GA4 direct read failed (${(r.diagnostics.find(x => !x.ok) || {}).error || 'unknown'}); fell back to Windsor.ai.`);
      if (ids.length) { windsorSel.googleanalytics4 = ids; provenance.push({ source: 'GA4', via: 'Windsor.ai (fallback after direct failure)', detail: ids.join(', ') }); }
      else provenance.push({ source: 'GA4', via: 'none', detail: 'direct read failed and no Windsor.ai GA4 account matches' });
    } else provenance.push({ source: 'GA4', via: `Direct — ${google.viaOf(ga4.conn)}`, detail: `property ${ga4.property} (${ga4.how})` });
  } else if (ga4.via === 'windsor') {
    windsorSel.googleanalytics4 = ga4.accounts;
    provenance.push({ source: 'GA4', via: 'Windsor.ai', detail: `${ga4.accounts.join(', ')} (${ga4.how})${google.configured() ? '' : ' — no Google login connected in Settings'}` });
  } else provenance.push({ source: 'GA4', via: 'none', detail: ga4.reason });

  if (gsc.via === 'direct') {
    progress(16, `Search Console — reading ${gsc.site} directly…`);
    const r = await google.gscDatasets(gsc.conn, gsc.site, window);
    Object.assign(datasets, r.datasets); diagnostics.push(...r.diagnostics);
    if (!r.ok && windsor.configured()) {
      const ids = (p.windsor_accounts || {}).searchconsole || windsor.suggest(p.brand, p.url, disc).searchconsole || [];
      notes.push(`Search Console direct read failed; fell back to Windsor.ai.`);
      if (ids.length) { windsorSel.searchconsole = ids; provenance.push({ source: 'Search Console', via: 'Windsor.ai (fallback after direct failure)', detail: ids.join(', ') }); }
      else provenance.push({ source: 'Search Console', via: 'none', detail: 'direct read failed and no Windsor.ai site matches' });
    } else provenance.push({ source: 'Search Console', via: `Direct — ${google.viaOf(gsc.conn)}`, detail: `${gsc.site} (${gsc.how})` });
  } else if (gsc.via === 'windsor') {
    windsorSel.searchconsole = gsc.accounts;
    provenance.push({ source: 'Search Console', via: 'Windsor.ai', detail: `${gsc.accounts.join(', ')} (${gsc.how})${google.configured() ? '' : ' — no Google login connected in Settings'}` });
  } else provenance.push({ source: 'Search Console', via: 'none', detail: gsc.reason });

  // 3. Paid media. Meta directly first (the user's Facebook sign-in or a System
  //    User token); every platform through Windsor.ai otherwise.
  const suggestion = windsor.configured() ? windsor.suggest(p.brand, p.url, disc) : {};
  let metaDirect = false;
  if (meta.configured()) {
    progress(18, 'Meta Ads — reading the ad account directly…');
    let ids = (p.meta_ad_accounts || []).map(String).filter(Boolean);
    let how = 'selected on the brief';
    if (!ids.length) {
      const all = await meta.discoverAll();
      const m = windsor.matcher(p.brand, p.url);
      ids = all.accounts.filter(a => m(a.name) || m(a.business)).map(a => a.id);
      how = ids.length > 1 ? `AUTO-MATCHED ${ids.length} ad accounts — confirm on the brief; their figures are added together` : `auto-matched among ${all.accounts.length} ad account(s) the connected Facebook logins can see`;
      if (!ids.length) notes.push(`Meta direct: the ${all.identities.length} connected Facebook login(s) can see ${all.accounts.length} ad account(s), none matching ${p.brand} — pick it on the brief, or log in with the client's Facebook account.${all.identities.some(i => i.error) ? ' Errors: ' + all.identities.filter(i => i.error).map(i => `${i.label}: ${i.error}`).join('; ') : ''}`);
    }
    if (ids.length) {
      const r = await meta.datasetsFor(ids, window, msg => progress(null, msg));
      diagnostics.push(...r.diagnostics);
      if (r.ok) {
        Object.assign(datasets, r.datasets);
        metaDirect = true;
        provenance.push({ source: windsor.CONNECTORS.facebook.label, via: `Direct — ${r.via.map(v => v === 'System User token' ? v : `Facebook sign-in ${v}`).join(' + ')}`, detail: `${r.accountNames.join(', ')} (${how})` });
      } else notes.push(`Meta direct read failed (${(r.diagnostics.find(d => !d.ok) || {}).error || 'unknown'}); falling back to Windsor.ai.`);
    }
  }
  for (const id of ['facebook', 'google_ads', 'linkedin', 'tiktok', 'bing']) {
    if (id === 'facebook' && metaDirect) continue;
    const c = disc[id];
    const label = windsor.CONNECTORS[id].label;
    if (!windsor.configured()) { if (id === 'facebook') provenance.push({ source: 'Paid media', via: 'none', detail: 'no Windsor.ai key — ad-platform data cannot be read' }); break; }
    if (!c || !c.connected) { provenance.push({ source: label, via: 'not connected', detail: c && c.connectUrl ? `connect at ${c.connectUrl}` : (c && c.error) || 'not connected in Windsor.ai' }); continue; }
    const sel = (p.windsor_accounts || {})[id];
    const ids = sel && sel.length ? sel : (suggestion[id] || []);
    if (!ids.length) { provenance.push({ source: label, via: 'no matching account', detail: `${c.accounts.length} account(s) on Windsor.ai, none matching ${p.brand} — select it on the brief if it is there` }); continue; }
    windsorSel[id] = ids;
    provenance.push({ source: label, via: 'Windsor.ai', detail: `${ids.map(i => (c.accounts.find(a => a.id === i) || {}).name || i).join(', ')} (${sel && sel.length ? 'selected on the brief' : (ids.length > 1 ? `AUTO-MATCHED ${ids.length} accounts — confirm on the brief` : 'auto-matched')})` });
  }
  if (Object.keys(windsorSel).length) {
    progress(20, 'Pulling campaign, ad set, ad and analytics data from Windsor.ai…');
    const r = await windsor.pullForBrand(windsorSel, window, msg => progress(null, msg));
    Object.assign(datasets, r.datasets); diagnostics.push(...r.diagnostics);
  }

  // 4. Competitors: ad libraries + search-side footprints.
  const comps = (p.competitors || []).filter(c => c && c.name).slice(0, 6);
  const entities = [{ name: p.brand, url: p.url, role: 'brand' }, ...comps.map(c => ({ name: c.name, url: c.url, role: 'competitor' }))];
  const country = countryCode(p.geography);
  progress(52, `Reading competitor ads (Meta Ad Library + Google Ads Transparency) for ${entities.length} advertisers…`);
  const libs = await adlib.scan(entities, { country, from: window.from, to: window.to }, msg => progress(null, msg));
  diagnostics.push(...libs.diagnostics);
  const competitors = libs.entities;
  if (dfs.configured() || ahrefs.configured()) {
    progress(76, 'Search-side footprint of each advertiser (DataForSEO / Ahrefs)…');
    for (const e of entities) {
      if (!e.url) continue;
      const slot = competitors[e.name] || (competitors[e.name] = { role: e.role, url: e.url });
      if (dfs.configured()) {
        const [o, k] = await Promise.all([dfs.overview(e.url, p.geography), dfs.paidKeywords(e.url, p.geography, 15)]);
        slot.dfs = o.ok ? { organic: o.organic, paid: o.paid } : null;
        slot.paid_keywords = k.ok ? k.items : [];
        diagnostics.push(o.ok ? { source: `DataForSEO · ${e.name}`, ok: true } : { source: `DataForSEO · ${e.name}`, ok: false, error: o.error });
      }
      if (ahrefs.configured()) {
        try {
          const [m, dr] = await Promise.all([ahrefs.metrics(e.url, country.toLowerCase()), ahrefs.domainRating(e.url)]);
          slot.ahrefs = { ...(m || {}), dr: dr ? dr.dr : null };
          diagnostics.push({ source: `Ahrefs · ${e.name}`, ok: true });
        } catch (err) { diagnostics.push({ source: `Ahrefs · ${e.name}`, ok: false, error: err.message }); }
      }
    }
  }

  // 5. Leads — aggregates only.
  let leadStats = null;
  const lf = leadFile(p.id);
  if (lf) {
    progress(88, `Analysing the lead file (${path.basename(lf)}) — aggregates only, no row leaves this machine…`);
    try { leadStats = leads.analyse(lf, window); } catch (e) { leadStats = { ok: false, error: e.message }; }
    diagnostics.push(leadStats.ok ? { source: 'Lead file', ok: true, rows: leadStats.leads_in_window } : { source: 'Lead file', ok: false, error: leadStats.error });
  }

  // 6. Compute.
  progress(94, 'Computing every KPI, funnel rate and comparison in code…');
  const snap = metrics.build({
    datasets, window, brand: p.brand, plannedBudget: p.planned_budget,
    competitors, leads: leadStats, targets: targetsFromRuns(p.id)
  });
  snap.provenance = provenance;
  snap.diagnostics = diagnostics;
  snap.notes = notes;
  snap.windsor_accounts_used = windsorSel;
  snap.roster = rosterAttribution(parseRoster(p.influencer_roster), snap.site);
  snap.dataset_rows = Object.fromEntries(Object.entries(datasets).map(([k, v]) => [k, v.length]));
  snap.inputs_hash = dataInputsHash(p);

  db.prepare(`INSERT INTO snapshots(project_id, brand, window_from, window_to, data, built_at) VALUES(?,?,?,?,?, datetime('now'))`)
    .run(p.id, (p.brand || '').trim(), window.from, window.to, JSON.stringify(snap));
  progress(100, 'Snapshot stored.');
  return snap;
}

// One build per brief at a time — eleven agents asking at once must share it.
const inflight = new Map();
function buildOnce(p, progress) {
  if (inflight.has(p.id)) return inflight.get(p.id);
  const pr = build(p, progress).finally(() => inflight.delete(p.id));
  inflight.set(p.id, pr);
  return pr;
}

// The brand a project currently audits. A project row can be edited from one
// brand to another; every artefact must be matched to the brand it was built
// for, never to the row alone.
function brandOf(projectId) {
  const r = db.prepare('SELECT brand FROM projects WHERE id = ?').get(projectId);
  return (r && r.brand || '').trim().toLowerCase();
}

// Latest stored snapshot FOR THE BRAND THIS BRIEF NOW AUDITS, with targets
// re-read (Agent 2 may have run since). Scoping by brand is what stops a brief
// edited from Komaki to another brand serving Komaki's measured numbers.
function latest(projectId) {
  const row = db.prepare(
    `SELECT * FROM snapshots
      WHERE project_id = ? AND LOWER(TRIM(COALESCE(brand,''))) = ?
      ORDER BY id DESC LIMIT 1`).get(projectId, brandOf(projectId));
  if (!row) return null;
  let s; try { s = JSON.parse(row.data); } catch { return null; }
  const t = targetsFromRuns(projectId);
  if (t) s.targets = metrics.compareTargets(t, s.actual_for_targets || {});
  // Derived from the stored figures on read, as targets are, so snapshots built
  // before the comparison existed get it too — no re-measure needed.
  s.platform_compare = metrics.comparePlatforms(s);
  // Rebuilt from the stored platform totals on read: snapshots measured before
  // the per-platform funnel summed Meta reach with Google Ads clicks.
  if (Array.isArray(s.paid)) s.funnel = metrics.funnel(s.paid, s.site);
  // The ranked "what the numbers say" plan — derived on read like the rest, so
  // every stored snapshot has it and dashboard, agents and export agree.
  s.action_plan = metrics.actionPlan(s);
  // Snapshots stored before the share fix in metrics.ga4() divided by GA4's
  // de-duplicated total, so their shares summed to 99-101%. Every traffic row
  // lands in exactly one channel, so the channel sum is the row total — the
  // correct denominator for channels, source/medium and campaigns alike.
  if (s.site && Array.isArray(s.site.channels)) {
    const rowTotal = s.site.channels.reduce((a, c) => a + (Number(c.sessions) || 0), 0);
    const share = v => (rowTotal ? Math.round((v / rowTotal) * 10000) / 100 : 0);
    for (const k of ['channels', 'source_medium', 'campaigns']) {
      for (const r of s.site[k] || []) r.share = share(Number(r.sessions) || 0);
    }
  }
  s.snapshot_id = row.id;
  s.stored_at = row.built_at;
  return s;
}

// A snapshot is stale only when an input that CHANGES THE DATA changes. Not on
// updated_at: the server bumps that after every agent run, and keying staleness
// on it would rebuild the snapshot — re-scraping the ad libraries at the user's
// Apify cost — eleven times per audit.
const crypto = require('crypto');
function dataInputsHash(p) {
  const lf = leadFile(p.id);
  let lfSig = '';
  try { if (lf) { const st = fs.statSync(lf); lfSig = `${path.basename(lf)}:${st.size}:${st.mtimeMs}`; } } catch { /* none */ }
  const comps = (p.competitors || []).map(c => `${String(c.name || '').trim().toLowerCase()}|${String(c.url || '').trim().toLowerCase()}`).sort();
  return crypto.createHash('sha256').update(JSON.stringify({
    brand: String(p.brand || '').trim().toLowerCase(), url: String(p.url || '').trim().toLowerCase(),
    comps, geo: String(p.geography || '').trim().toLowerCase(), window: windowOf(p),
    budget: String(p.planned_budget || '').trim(), ga4: String(p.ga4_property || '').trim(), gsc: String(p.gsc_site || '').trim(),
    windsor: p.windsor_accounts || {}, meta: p.meta_ad_accounts || [], roster: String(p.influencer_roster || '').trim(), lead: lfSig
  })).digest('hex').slice(0, 20);
}
function isStale(p, snap) {
  if (!snap) return true;
  return snap.inputs_hash !== dataInputsHash(p);
}

async function ensure(p, progress = () => {}) {
  const s = latest(p.id);
  if (s && !isStale(p, s)) return s;
  await buildOnce(p, progress);
  return latest(p.id);
}

function leadFile(projectId) {
  const dir = path.join(UPLOAD_DIR, String(projectId));
  try {
    const f = fs.readdirSync(dir).filter(x => /^leads\.(csv|tsv|xlsx|txt)$/i.test(x));
    return f.length ? path.join(dir, f[0]) : null;
  } catch { return null; }
}

function countryCode(geo) {
  const g = String(geo || '').toLowerCase();
  const map = { india: 'IN', 'united states': 'US', usa: 'US', us: 'US', 'united kingdom': 'GB', uk: 'GB', uae: 'AE', singapore: 'SG', australia: 'AU', canada: 'CA', germany: 'DE' };
  for (const [k, v] of Object.entries(map)) if (g.includes(k)) return v;
  return /^[a-z]{2}$/i.test(g.trim()) ? g.trim().toUpperCase() : 'IN';
}

module.exports = { build, buildOnce, ensure, latest, isStale, dataInputsHash, windowOf, leadFile, UPLOAD_DIR, countryCode, parseRoster, targetsFromRuns };
