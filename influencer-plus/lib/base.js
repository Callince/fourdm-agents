// THE INFLUENCER BASE — one permanent, searchable list of every creator any run
// discovered (measured or not) and every creator imported from a file.
//
// Merge rules (per platform + handle):
//   • an empty value never overwrites a known one;
//   • a MEASURED number (from the creator's own page) always beats an imported
//     one, and a newer measurement beats an older one; an imported number only
//     fills a gap or replaces an older imported number;
//   • lists (markets, categories, brands, sources, runs, briefs) are unions.
const { db } = require('../db');
const G = require('./geo');
const R = require('./regions');
const CT = require('./contacts');

const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const uniq = a => [...new Set(a.filter(x => x != null && x !== ''))];
const clean = s => String(s || '').trim().replace(/^@+/, '');
// YouTube channel ids (UC + 22) are case-sensitive; every other handle is not.
const hkey = (platform, h) => { const t = clean(h); return platform === 'youtube' && /^uc[\w-]{22}$/i.test(t) ? 'UC' + t.slice(2) : t.toLowerCase(); };
const PLATS = new Set(['instagram', 'youtube', 'tiktok', 'facebook', 'x', 'linkedin', 'snapchat', 'twitch', 'pinterest', 'threads']);
const URL_OF = { instagram: h => `https://www.instagram.com/${h}/`, tiktok: h => `https://www.tiktok.com/@${h}`, youtube: h => /^UC[\w-]{22}$/.test(h) ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${h}`, facebook: h => `https://www.facebook.com/${h}`, x: h => `https://x.com/${h}`, linkedin: h => `https://www.linkedin.com/in/${h}`, snapchat: h => `https://www.snapchat.com/add/${h}`, twitch: h => `https://www.twitch.tv/${h}`, pinterest: h => `https://www.pinterest.com/${h}`, threads: h => `https://www.threads.net/@${h}` };
const TIER_OF = f => f == null ? null : f >= 1e6 ? 'celebrity' : f >= 1e5 ? 'macro' : f >= 1e4 ? 'micro' : f >= 1e3 ? 'nano' : 'below';

function mergeContacts(a, b) {
  if (!b || !Object.keys(b).length) return a && Object.keys(a).length ? a : {};
  if (!a || !Object.keys(a).length) return b;
  const out = { ...a, ...b };
  for (const k of ['emails', 'phones', 'whatsapp', 'managers', 'links']) out[k] = [...(a[k] || []), ...(b[k] || []).filter(x => !(a[k] || []).some(y => y.value === x.value))];
  for (const k of ['websites', 'forms']) out[k] = [...new Set([...(a[k] || []), ...(b[k] || [])])];
  return out;
}
function searchText(r) {
  return [r.name, r.handle, r.platform, r.bio, r.country, r.state, r.city, ...(r.markets || []), ...(r.categories || []), r.page_class, r.email, r.notes, ...(r.brands || [])].filter(Boolean).join(' ').toLowerCase().slice(0, 4000);
}
function rowOut(r) {
  if (!r) return null;
  return { ...r, contacts: J(r.contacts, {}), markets: J(r.markets, []), categories: J(r.categories, []), brands: J(r.brands, []), audience: J(r.audience, {}), sources: J(r.sources, []), runs: J(r.runs, []), briefs: J(r.briefs, []), verified: r.verified == null ? null : !!r.verified, search: undefined };
}
const get = id => rowOut(db.prepare('SELECT * FROM base WHERE id = ?').get(id));

/* rec: { platform, handle, name?, url?, followers?, measured?(bool), er?, … , markets?[], categories?[], brands?[] }
   ctx: { source: 'discovery'|'import:<file>', runId?, brief?: "brand · category", at? } */
function upsertMany(recs, ctx = {}) {
  const sel = db.prepare('SELECT * FROM base WHERE id = ?');
  const put = db.prepare(`INSERT OR REPLACE INTO base(id, platform, handle, name, url, followers, followers_src, er, median_views, posts_30d, tier, country, markets, categories, bio, email, phone, contact, rate_note, verified,
    page_class, synopsis, quality, sentiment, authenticity, brands, audience, notes, sources, runs, briefs, measured_at, first_seen, last_seen, search, state, city, contacts)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE(?, datetime('now')),datetime('now'),?,?,?,?)`);
  let added = 0, updated = 0, skipped = 0;
  const now = ctx.at || new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (let x of recs) {
      const platform = String(x.platform || '').toLowerCase().trim();
      const handle = hkey(platform, x.handle);
      if (!PLATS.has(platform) || !handle || handle.length < 2 || /\s/.test(handle)) { skipped++; continue; }
      const id = `${platform}:${handle}`;
      // "UAE", "KSA", "AE", "Dubai" → the canonical market name, which also joins markets[].
      const cm = x.country ? G.market(String(x.country)) : null;
      if (cm) x = { ...x, country: cm.name, markets: [...(x.markets || []), cm.name] };
      // State / city: a city alone fills in its state; names are made canonical ("Bombay" → Mumbai, Maharashtra).
      const ctry = (cm && cm.name) || x.country || (x.markets || [])[0];
      if (ctry && (x.state || x.city)) {
        const rs = x.state ? R.resolve(ctry, x.state) : null, rc = x.city ? R.resolve(ctry, x.city) : null;
        x = { ...x, state: (rs && rs.state) || (rc && rc.state) || x.state || null, city: (rc && rc.kind === 'city' ? rc.name : x.city) || (rs && rs.kind === 'city' ? rs.name : null) };
      }
      const old = rowOut(sel.get(id));
      const o = old || {};
      const pick = (k, v) => (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) ? (o[k] ?? null) : v;
      const measured = !!x.measured;
      const oldMeasured = /^measured/.test(o.followers_src || '');
      // followers: measured beats imported; newer beats older within the same kind.
      let followers = o.followers ?? null, fsrc = o.followers_src || null;
      if (x.followers != null && Number.isFinite(Number(x.followers)) && Number(x.followers) >= 0) {
        if (measured || !oldMeasured || followers == null) { followers = Math.round(Number(x.followers)); fsrc = measured ? `measured ${String(now).slice(0, 10)}` : (x.followers_src || ctx.source || 'import'); }
      }
      const numsFromMeasure = (k, v) => measured ? pick(k, v) : (o[k] ?? (v ?? null));
      const r = {
        id, platform, handle, name: pick('name', x.name), url: pick('url', x.url) || (URL_OF[platform] ? URL_OF[platform](handle) : null),
        followers, followers_src: fsrc, er: numsFromMeasure('er', x.er), median_views: numsFromMeasure('median_views', x.median_views), posts_30d: numsFromMeasure('posts_30d', x.posts_30d),
        tier: (measured && x.tier) ? x.tier : (o.tier && oldMeasured ? o.tier : (x.tier || TIER_OF(followers) || o.tier || null)),
        country: pick('country', x.country), markets: uniq([...(o.markets || []), ...(x.markets || [])]).slice(0, 20), categories: uniq([...(o.categories || []), ...(x.categories || []).map(c => String(c).trim().toLowerCase())]).slice(0, 25),
        bio: pick('bio', x.bio && String(x.bio).slice(0, 2000)), email: pick('email', x.email), phone: pick('phone', x.phone), contact: pick('contact', x.contact), rate_note: pick('rate_note', x.rate_note),
        verified: x.verified == null ? (o.verified == null ? null : (o.verified ? 1 : 0)) : (x.verified ? 1 : 0),
        page_class: pick('page_class', x.page_class), synopsis: pick('synopsis', x.synopsis), quality: pick('quality', x.quality), sentiment: pick('sentiment', x.sentiment), authenticity: pick('authenticity', x.authenticity),
        brands: uniq([...(o.brands || []), ...(x.brands || [])]).slice(0, 40), audience: x.audience && Object.keys(x.audience).length ? x.audience : (o.audience || {}), notes: pick('notes', x.notes),
        sources: uniq([...(o.sources || []), ctx.source]).slice(0, 30), runs: uniq([...(o.runs || []), ctx.runId]).slice(-60), briefs: uniq([...(o.briefs || []), ctx.brief]).slice(-40),
        measured_at: measured ? now : (o.measured_at || null), first_seen: o.first_seen || null,
        state: pick('state', x.state), city: pick('city', x.city),
        contacts: mergeContacts(o.contacts, x.contacts)
      };
      // The flat columns follow the best contact known (file values kept when nothing better was found).
      const bc = CT.best(r.contacts);
      r.email = r.email || bc.email || null; r.phone = r.phone || bc.phone || bc.whatsapp || null;
      r.contact = r.contact || [bc.whatsapp && `WhatsApp ${bc.whatsapp}`, bc.manager && `manager ${bc.manager}`, !bc.email && bc.form && `form ${bc.form}`].filter(Boolean).join(' · ') || null;
      put.run(r.id, r.platform, r.handle, r.name, r.url, r.followers, r.followers_src, r.er, r.median_views, r.posts_30d, r.tier, r.country, JSON.stringify(r.markets), JSON.stringify(r.categories), r.bio, r.email, r.phone, r.contact, r.rate_note, r.verified,
        r.page_class, r.synopsis, r.quality, r.sentiment, r.authenticity, JSON.stringify(r.brands), JSON.stringify(r.audience), r.notes, JSON.stringify(r.sources), JSON.stringify(r.runs), JSON.stringify(r.briefs), r.measured_at, r.first_seen, searchText(r), r.state, r.city, JSON.stringify(r.contacts || {}));
      old ? updated++ : added++;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { added, updated, skipped, total: count() };
}
const count = () => db.prepare('SELECT COUNT(*) n FROM base').get().n;

/* ---- from a run ---- */
const briefLabel = b => `${b.brand} · ${b.category}`;
function fromCandidates(cands, brief, runId) {
  return upsertMany(cands.map(c => ({ platform: c.platform, handle: c.handle, name: (c.seed || {}).name, followers: (c.seed || {}).followers ?? null, measured: (c.seed || {}).followers != null,
    markets: uniq((c.sources || []).map(s => s.market)), categories: [brief.category] })), { source: 'discovery', runId, brief: briefLabel(brief) });
}
function fromRows(rows, brief, runId) {
  return upsertMany(rows.map(r => ({ platform: r.platform, handle: r.handle, name: r.name, url: r.url, measured: true, followers: r.followers, er: r.er, median_views: r.median_views, posts_30d: r.posts_30d,
    tier: r.tier === 'below' ? 'below' : r.tier, country: r.country || (r.geo && r.geo.match !== 'outside' && r.geo.state ? r.geo.market : null), state: (r.geo || {}).state || null, city: (r.geo || {}).city || null, verified: r.verified, bio: r.bio, authenticity: r.authenticity,
    markets: uniq([r.geo && r.geo.match !== 'outside' && r.geo.match !== 'unverified' ? r.geo.market : null, ...(r.sources || []).map(s => s.market)]),
    categories: uniq([brief.category, ...((r.scan || {}).categories || []), r.category]),
    page_class: (r.scan || {}).page_class, synopsis: (r.scan || {}).synopsis, quality: (r.scan || {}).quality, sentiment: ((r.scan || {}).sentiment || {}).score ?? null,
    brands: uniq([...((r.scan || {}).brands || []).map(b => b.brand), ...((r.metrics || {}).brands_tagged || []).filter(b => b.posts >= 1).map(b => b.name)]).slice(0, 15),
    audience: (r.scan || {}).audience || null, contacts: r.contacts || null })), { source: 'discovery', runId, brief: briefLabel(brief) });
}

/* ---- search ---- */
const SORTS = { followers: 'followers DESC', er: 'er DESC', recent: 'last_seen DESC', name: 'name COLLATE NOCASE ASC', quality: 'quality DESC' };
function search(f = {}) {
  const w = [], a = [];
  if (f.q) for (const t of String(f.q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) { w.push('search LIKE ?'); a.push(`%${t}%`); }
  if (f.platform) { w.push('platform = ?'); a.push(f.platform); }
  if (f.tier) { w.push('tier = ?'); a.push(f.tier); }
  if (f.market) { const m = G.market(f.market); w.push('(markets LIKE ? OR country LIKE ? OR country = ?)'); a.push(`%${m ? m.name : f.market}%`, `%${m ? m.name : f.market}%`, m ? m.iso2.toUpperCase() : f.market); }
  if (f.state) { w.push('(state LIKE ? OR city LIKE ?)'); a.push(`%${f.state}%`, `%${f.state}%`); }
  if (f.category) { w.push('(categories LIKE ? OR search LIKE ?)'); a.push(`%${String(f.category).toLowerCase()}%`, `%${String(f.category).toLowerCase()}%`); }
  if (f.min) { w.push('followers >= ?'); a.push(Number(f.min)); }
  if (f.max) { w.push('followers <= ?'); a.push(Number(f.max)); }
  if (f.source === 'imported') w.push("sources LIKE '%import:%'"); else if (f.source === 'discovered') w.push("sources LIKE '%discovery%'");
  if (f.measured === '1') w.push('measured_at IS NOT NULL'); else if (f.measured === '0') w.push('measured_at IS NULL');
  if (f.contact === '1') w.push("(COALESCE(email,'') <> '' OR COALESCE(phone,'') <> '' OR COALESCE(contact,'') <> '')");
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM base ${where}`).get(...a).n;
  const limit = Math.min(500, Number(f.limit) || 50), offset = Math.max(0, Number(f.offset) || 0);
  const rows = db.prepare(`SELECT * FROM base ${where} ORDER BY ${SORTS[f.sort] || SORTS.followers}, id LIMIT ? OFFSET ?`).all(...a, limit, offset).map(rowOut);
  return { total, rows, limit, offset };
}
function stats() {
  const by = db.prepare('SELECT platform, COUNT(*) n, SUM(measured_at IS NOT NULL) measured FROM base GROUP BY platform').all();
  const tiers = db.prepare("SELECT COALESCE(tier,'unknown') tier, COUNT(*) n FROM base GROUP BY tier").all();
  const imported = db.prepare("SELECT COUNT(*) n FROM base WHERE sources LIKE '%import:%'").get().n;
  const contact = db.prepare("SELECT COUNT(*) n FROM base WHERE COALESCE(email,'') <> '' OR COALESCE(phone,'') <> '' OR COALESCE(contact,'') <> ''").get().n;
  const markets = {};
  for (const r of db.prepare('SELECT markets FROM base').all()) for (const m of J(r.markets, [])) markets[m] = (markets[m] || 0) + 1;
  const states = db.prepare("SELECT state, COUNT(*) n FROM base WHERE COALESCE(state,'') <> '' GROUP BY state ORDER BY n DESC LIMIT 40").all();
  return { total: count(), states, by_platform: by, tiers, imported, contact, markets: Object.entries(markets).sort((x, y) => y[1] - x[1]).slice(0, 30).map(([k, v]) => ({ market: k, n: v })) };
}

/* Creators in the base that fit a new brief (platform, market, category words):
   they join discovery as candidates, so every run builds on everything known. */
function forBrief(brief, perPlatform = 150) {
  const words = [brief.category, ...((brief.ctx || {}).themes || [])].filter(Boolean).flatMap(t => String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(w => w.length >= 4).slice(0, 12);
  const markets = (brief.geos || []).map(G.market).filter(Boolean);
  const out = [];
  for (const p of brief.platforms || []) {
    const mw = markets.map(() => '(markets LIKE ? OR country LIKE ? OR country = ?)').join(' OR ');
    const ma = markets.flatMap(m => [`%${m.name}%`, `%${m.name}%`, m.iso2.toUpperCase()]);
    const cw = words.length ? words.map(() => 'search LIKE ?').join(' OR ') : '1=1';
    const rows = db.prepare(`SELECT id, platform, handle, name, followers, markets, country FROM base WHERE platform = ? ${markets.length ? `AND (${mw})` : ''} AND (${cw}) ORDER BY followers DESC LIMIT ?`)
      .all(p, ...ma, ...words.map(w => `%${w.replace(/(ing|ers|er|es|s)$/, '')}%`), perPlatform);
    out.push(...rows.map(r => ({ ...r, markets: J(r.markets, []) })));
  }
  return out;
}

function csv(f) {
  const r = search({ ...f, limit: 500, offset: 0 });
  const all = [];
  for (let off = 0; off < Math.min(r.total, 50000); off += 500) all.push(...search({ ...f, limit: 500, offset: off }).rows);
  const cols = ['platform', 'handle', 'name', 'url', 'followers', 'followers_src', 'tier', 'er', 'median_views', 'posts_30d', 'country', 'state', 'city', 'markets', 'categories', 'page_class', 'quality', 'sentiment', 'brands', 'email', 'phone', 'contact', 'rate_note', 'synopsis', 'sources', 'first_seen', 'last_seen', 'measured_at'];
  const q = v => { const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...all.map(x => cols.map(c => q(x[c])).join(','))].join('\n');
}

// One-time: runs finished before the base existed are added to it.
function backfill() {
  const done = new Set(J(require('../db').getSetting('base_backfilled'), []));
  const runs = db.prepare("SELECT id, brief FROM runs WHERE status = 'done'").all().filter(r => !done.has(r.id));
  for (const r of runs) {
    try {
      const brief = J(r.brief, {});
      const disc = require('../db').getStage(r.id, 'discover');
      if (disc && disc.candidates) fromCandidates(disc.candidates, brief, r.id);
      const rows = require('../db').influencerRows(r.id);
      if (rows.length) fromRows(rows, brief, r.id);
      done.add(r.id);
    } catch { /* leave for next boot */ }
  }
  require('../db').setSetting('base_backfilled', JSON.stringify([...done]));
  return runs.length;
}


// States for creators measured before state detection existed: re-read from the
// stored profile (bio, post locations, captions) — no new crawl, no cost.
function backfillStates() {
  const rows = db.prepare("SELECT id, markets, country FROM base WHERE COALESCE(state,'') = '' AND measured_at IS NOT NULL").all();
  const getCreator = require('../db').getCreator;
  const upd = db.prepare('UPDATE base SET state = ?, city = COALESCE(city, ?) WHERE id = ?');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      const p = getCreator(r.id); if (!p) continue;
      const country = r.country || J(r.markets, [])[0]; if (!country) continue;
      const d = R.detect(country, { locations: (p.posts || []).map(x => x.location).filter(Boolean), bio: `${p.bio || ''} ${p.address || ''}`, captions: (p.posts || []).map(x => x.caption), explicit: p.city || null });
      if (d.state) { upd.run(d.state, d.city, r.id); n++; }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { checked: rows.length, placed: n };
}

module.exports = { backfillStates, upsertMany, fromCandidates, fromRows, search, stats, get, count, forBrief, csv, backfill, hkey, PLATS, TIER_OF };
