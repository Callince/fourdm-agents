// SEO intelligence: the latest from the publications that report on search and
// from Google itself, read by Selenium and briefed by DeepSeek.
//
//   probe/intel.py  → new articles (feeds, Selenium-read bodies, Google Search
//                     Status incidents); challenge-protected sources fall back to
//                     Apify's browser (the user's own licensed account)
//   DeepSeek        → per article: headline, summary, category, is it an
//                     algorithm update (and is it Google-confirmed), impact,
//                     takeaways, actions for the SEO team, which audits it touches
//   SQLite `intel`  → every brief, de-duplicated by URL; refreshed on a schedule
//
// The briefs also feed the audit/strategy agents as "recent Google changes", so
// remedies are written against the current state of search, not last year's.
const path = require('path');
const fs = require('fs');
const db = require('../db');
const probe = require('./probe');
const llm = require('./llm');
const models = require('./models');
const C = require('./connectors');
const agentsLib = require('./agents');

db.db.exec(`CREATE TABLE IF NOT EXISTS intel (
  id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT UNIQUE NOT NULL, source TEXT, kind TEXT, title TEXT, published TEXT,
  fetched_at TEXT DEFAULT (datetime('now')), text_len INTEGER, brief TEXT DEFAULT '{}', category TEXT, impact TEXT,
  algo INTEGER DEFAULT 0, audits TEXT DEFAULT '[]', model TEXT, status TEXT DEFAULT 'new', error TEXT DEFAULT '', via TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_intel_pub ON intel(published);`);

const SOURCES = [
  { name: 'Google Search Status', type: 'status', url: 'https://status.search.google.com/incidents.json', authority: 'google' },
  { name: 'Google Search Central Blog', type: 'rss', url: 'https://developers.google.com/search/blog/feed.xml', authority: 'google' },
  { name: 'Bing Webmaster Blog', type: 'rss', url: 'https://blogs.bing.com/webmaster/feed/', authority: 'bing' },
  { name: 'Search Engine Journal', type: 'rss', url: 'https://www.searchenginejournal.com/feed/' },
  { name: 'Search Engine Roundtable', type: 'rss', url: 'https://www.seroundtable.com/index.xml' },
  { name: 'Search Engine Land', type: 'listing', url: 'https://searchengineland.com/' },
  { name: 'Search Engine Watch', type: 'listing', url: 'https://www.searchenginewatch.com/' },
  { name: 'Moz Blog', type: 'listing', url: 'https://moz.com/blog' },   // the RSS feed stopped in 2021
  { name: 'Ahrefs Blog', type: 'rss', url: 'https://ahrefs.com/blog/feed/' },
  { name: 'Semrush Blog', type: 'rss', url: 'https://www.semrush.com/blog/feed/' },
  { name: 'Backlinko', type: 'rss', url: 'https://backlinko.com/feed' },
  { name: 'Yoast SEO Blog', type: 'rss', url: 'https://yoast.com/feed/' }
];
const CATEGORIES = ['algorithm_update', 'ranking_factors', 'ai_search', 'technical', 'content', 'links', 'local', 'ecommerce', 'serp_features', 'measurement', 'spam_policy', 'tools', 'industry'];
const AUDITS = ['technical', 'meta', 'backend', 'schema', 'onpage', 'backlinks', 'code', 'keywords'];

const state = { running: false, last: null, lastError: '', progress: '', timer: null };
const setting = (k, d) => { const v = db.getSetting(k); return v === '' ? d : v; };

function sources() {
  try { const s = JSON.parse(setting('intel_sources', '') || 'null'); if (Array.isArray(s) && s.length) return s; } catch { /* default */ }
  return SOURCES;
}

// DeepSeek, as asked: the strongest DeepSeek in the live catalogue for long reads.
function deepseekModel() {
  // SEO++ used DeepSeek Flash here; SEOAudit++ runs the same brief on the engine's fast role.
  return require('./models').one('intel');
}

const SYSTEM = `You brief an SEO team on news from search-industry sources. Use ONLY the article text given. Never invent dates, numbers, names or claims. If the article reports speculation or third-party data, say so. Distinguish clearly between what Google/Bing officially CONFIRMED and what observers report. Output one JSON object only.`;
const SCHEMA = `{
  "headline": "plain, specific, ≤ 110 chars",
  "summary": "3-4 sentences: what changed / what was found, for whom, and why it matters",
  "category": "one of ${CATEGORIES.join(' | ')}",
  "is_algorithm_update": false,
  "confirmed_by": "google | bing | none",
  "update_name": "e.g. 'October 2026 core update' or empty",
  "rollout": {"start": "YYYY-MM-DD or empty", "end": "YYYY-MM-DD or empty", "status": "announced | rolling out | complete | unknown"},
  "impact": "high | medium | low",
  "takeaways": ["3-5 factual points from the article"],
  "actions": ["2-4 concrete things an SEO team should do or check because of this"],
  "affects_audits": ["subset of ${AUDITS.join(', ')}"],
  "evidence_quality": "official | data-study | reported | opinion"
}`;

async function brief(item) {
  const a = deepseekModel();
  const text = `SOURCE: ${item.source}${item.kind === 'google_status' ? ' (Google Search Status Dashboard — official)' : ''}\nURL: ${item.url}\nTITLE: ${item.title}\nPUBLISHED: ${item.published || 'unknown'}\n\nARTICLE TEXT:\n${String(item.text || '').slice(0, 14000)}`;
  const r = await llm.runAgent('intel', a, SYSTEM, `${text}\n\nReturn JSON:\n${SCHEMA}`, { maxTokens: 2500, effort: 'low', timeoutMs: 180000 });
  const b = r.data || {};
  b.category = CATEGORIES.includes(b.category) ? b.category : 'industry';
  b.affects_audits = (b.affects_audits || []).filter(x => AUDITS.includes(x));
  b.impact = ['high', 'medium', 'low'].includes(b.impact) ? b.impact : 'low';
  // Official Google incidents are algorithm updates by definition; no model can demote them.
  // Named ranking updates are algorithm updates; serving/indexing incidents are
  // official too, but they are outages, not ranking changes.
  if (item.kind === 'google_status') {
    b.confirmed_by = 'google'; b.evidence_quality = 'official';
    const named = /\bupdate\b/i.test(item.title || '');
    b.is_algorithm_update = named; b.category = named ? 'algorithm_update' : 'technical';
    if (!named) b.update_name = '';
  }
  b.unverified_numbers = agentsLib.numbersGuard(`${b.summary} ${(b.takeaways || []).join(' ')}`, text);
  return { brief: b, model: r.model, cost: r.cost || 0 };
}

// Sources that answered Selenium with a challenge page: read through Apify's browser.
async function apifyRead(u) {
  const r = await C.apifyRun('apify/rag-web-browser', { query: u, maxResults: 1, outputFormats: ['markdown'] }, { capMs: 150000, limit: 2 }).catch(e => { throw e; });
  const p = (r || [])[0] || {};
  const md = p.markdown || p.text || '';
  if (/just a moment|verify you are human|attention required/i.test(md.slice(0, 600))) throw new Error('challenge page through Apify too');
  return { md, title: (p.metadata && p.metadata.title) || '' };
}
async function apifyFallback(src, per, known, note) {
  if (!C.available().apify) return [];
  const { md } = await apifyRead(src.url);
  note(`front page ${md.length} chars`);
  const host = new URL(src.url).host;
  const links = [...new Set([...md.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map(m => m[1].split('#')[0]))]
    .filter(u => { try { const x = new URL(u); return x.host === host && /[a-z]-[a-z]+-[a-z]/i.test(x.pathname) && !/\/(tag|category|author|page|events?|webinars?|library)\//.test(x.pathname); } catch { return false; } })
    .filter(u => !known.has(u)).slice(0, per);
  note(`${links.length} article links`);
  const out = [];
  for (const u of links) {
    try { const p = await apifyRead(u); if (p.md.length > 400) out.push({ source: src.name, url: u, title: p.title || u, published: null, text: p.md.slice(0, 16000), kind: 'article', via: 'apify browser' }); } catch { /* next */ }
  }
  return out;
}

// A new install starts with an empty news history. SEO++ (the sibling app this one
// is built from) has the same sources already briefed — import them once through
// SEO++'s own API (never its database), so the page is useful from the first open.
async function seedFromSeopp() {
  const have = db.db.prepare("SELECT COUNT(*) AS n FROM intel WHERE status = 'briefed'").get().n;
  if (have >= 20 || db.getSetting('intel_seeded') === 'yes') return { skipped: true, have };
  try {
    const r = await fetch(`${db.getSetting('seopp_url') || 'http://127.0.0.1:4995'}/api/intel?limit=500`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return { skipped: `SEO++ answered ${r.status}` };
    const items = (await r.json()).items || [];
    const ins = db.db.prepare(`INSERT OR IGNORE INTO intel(url, source, kind, title, published, fetched_at, text_len, brief, category, impact, algo, audits, model, status, error, via)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    let n = 0;
    for (const i of items) {
      if (!i.url || i.status !== 'briefed') continue;
      n += ins.run(i.url, i.source, i.kind, i.title, i.published || null, i.fetched_at || null, i.text_len || 0, JSON.stringify(i.brief || {}), i.category || '', i.impact || '',
        i.algo ? 1 : 0, JSON.stringify(i.audits || []), 'imported from SEO++', 'briefed', '', i.via || 'rss').changes;
    }
    db.setSetting('intel_seeded', 'yes');
    return { imported: n };
  } catch (e) { return { skipped: e.message }; }
}

async function refresh({ reason = 'manual' } = {}) {
  if (state.running) return { started: false, reason: 'already running' };
  state.running = true; state.lastError = ''; state.progress = 'Starting…';
  const t0 = Date.now();
  let added = 0, cost = 0;
  try {
    const known = new Set(db.db.prepare('SELECT url FROM intel').all().map(r => r.url));
    const dir = path.join(db.DATA_DIR, 'intel');
    fs.mkdirSync(dir, { recursive: true });
    const cfg = path.join(dir, 'cfg.json'), out = path.join(dir, 'out.json');
    const srcs = sources();
    fs.writeFileSync(cfg, JSON.stringify({ sources: srcs, known: [...known], per_source: Number(setting('intel_per_source', 6)), max_age_days: Number(setting('intel_max_age_days', 30)) }));
    state.progress = `Crawling ${srcs.length} sources (feeds + Selenium)…`;
    await probe.run('intel.py', ['--config', cfg, '--out', out], { timeoutMs: 25 * 60e3, onLine: l => { if (l.source) state.progress = `${l.source}: ${l.ok ? `${l.new} new` : l.error}`; } });
    const res = probe.readJSON(out, { items: [], health: {}, errors: [] });
    let items = res.items || [];
    for (const [name, h] of Object.entries(res.health || {})) {
      if (h.ok || !/challenge/.test(h.error || '')) continue;
      const src = srcs.find(s => s.name === name);
      state.progress = `${name} blocked a real browser — reading it through Apify…`;
      const notes = [];
      try { const extra = await apifyFallback(src, Number(setting('intel_per_source', 6)), known, m => notes.push(m)); items.push(...extra); h.fallback = `apify: ${extra.length} articles (${notes.join(', ')})`; }
      catch (e) { h.fallback = `apify failed: ${e.message.slice(0, 100)}${notes.length ? ` (${notes.join(', ')})` : ''}`; }
    }
    // Individual articles that showed Chrome a challenge: read them through Apify.
    const challenged = (res.skipped || []).filter(x => /challenge/.test(x.reason) && !known.has(x.url)).slice(0, 12);
    if (challenged.length && C.available().apify) {
      state.progress = `${challenged.length} articles blocked a real browser — reading them through Apify…`;
      for (const x of challenged) {
        try {
          const p = await apifyRead(x.url);
          if (p.md.length > 400) { items.push({ source: x.source, url: x.url, title: x.title || p.title, published: x.published, text: p.md.slice(0, 16000), kind: 'article', via: 'apify browser' }); const h = (res.health || {})[x.source]; if (h) h.fallback = `apify: +${(h.fallback || '').match(/\+(\d+)/) ? Number(RegExp.$1) + 1 : 1} articles`; }
        } catch { /* stays skipped */ }
      }
    }
    items = items.filter(i => !known.has(i.url));
    // Articles whose brief failed earlier (e.g. the AI engine was asleep or restarting)
    // are briefed again — they are known, so the crawl above skips them.
    const retry = db.db.prepare("SELECT url, source, kind, title, published FROM intel WHERE status IN ('error','new') ORDER BY id DESC LIMIT 20").all();
    for (const r of retry) { const t = fs.existsSync(path.join(dir, 'text', `${require('crypto').createHash('sha1').update(r.url).digest('hex')}.txt`)) ? fs.readFileSync(path.join(dir, 'text', `${require('crypto').createHash('sha1').update(r.url).digest('hex')}.txt`), 'utf8') : ''; if (t) items.push({ ...r, text: t }); }
    const ins = db.db.prepare(`INSERT OR IGNORE INTO intel(url, source, kind, title, published, text_len, status, via) VALUES(?,?,?,?,?,?,?,?)`);
    fs.mkdirSync(path.join(dir, 'text'), { recursive: true });
    for (const i of items) {
      ins.run(i.url, i.source, i.kind, i.title, i.published || null, (i.text || '').length, 'new', i.via || 'rss');
      // Keep the article text so a failed brief can be retried without fetching it again.
      try { if (i.text) fs.writeFileSync(path.join(dir, 'text', `${require('crypto').createHash('sha1').update(i.url).digest('hex')}.txt`), i.text); } catch { /* best-effort */ }
    }
    // Brief on the AI engine (its queue decides how many run at once).
    const queue = items.slice();
    let done = 0;
    const upd = db.db.prepare(`UPDATE intel SET brief=?, category=?, impact=?, algo=?, audits=?, model=?, status=?, error=?, title=COALESCE(NULLIF(?, ''), title) WHERE url=?`);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const i = queue.shift();
        state.progress = `Briefing ${++done}/${items.length}: ${String(i.title || '').slice(0, 60)}`;
        if (!C.available().ai) { upd.run('{}', '', '', 0, '[]', '', 'unbriefed', 'no AI engine', '', i.url); continue; }
        try {
          const b = await brief(i);
          cost += b.cost;
          upd.run(JSON.stringify(b.brief), b.brief.category, b.brief.impact, b.brief.is_algorithm_update ? 1 : 0, JSON.stringify(b.brief.affects_audits), b.model, 'briefed', '', b.brief.headline || '', i.url);
          added++;
        } catch (e) { upd.run('{}', '', '', 0, '[]', '', 'error', e.message.slice(0, 300), '', i.url); }
      }
    }));
    state.last = { at: new Date().toISOString(), reason, seconds: Math.round((Date.now() - t0) / 1000), found: items.length, briefed: added, cost: Math.round(cost * 1000) / 1000, health: res.health, errors: res.errors };
    db.setSetting('intel_last', JSON.stringify(state.last));
    state.progress = '';
  } catch (e) {
    state.lastError = e.message; state.progress = '';
  } finally { state.running = false; }
  return { started: true, ...state.last };
}

const row = r => ({ ...r, brief: JSON.parse(r.brief || '{}'), audits: JSON.parse(r.audits || '[]'), algo: !!r.algo });
function list({ category, q, limit = 60, algo, audits } = {}) {
  let rows = db.db.prepare(`SELECT * FROM intel WHERE status IN ('briefed','unbriefed') ORDER BY COALESCE(published, fetched_at) DESC LIMIT 600`).all().map(row);
  if (category) rows = rows.filter(r => r.category === category);
  if (algo) rows = rows.filter(r => r.algo);
  if (audits && audits.length) rows = rows.filter(r => r.audits.some(a => audits.includes(a)));
  if (q) { const s = q.toLowerCase(); rows = rows.filter(r => `${r.title} ${r.brief.summary || ''} ${(r.brief.takeaways || []).join(' ')}`.toLowerCase().includes(s)); }
  return rows.slice(0, limit);
}
function status() {
  let last = state.last;
  if (!last) { try { last = JSON.parse(db.getSetting('intel_last') || 'null'); } catch { last = null; } }
  const counts = Object.fromEntries(db.db.prepare(`SELECT category, COUNT(*) n FROM intel WHERE status='briefed' GROUP BY category`).all().map(r => [r.category, r.n]));
  return { running: state.running, progress: state.progress, last, error: state.lastError, counts, total: Object.values(counts).reduce((s, n) => s + n, 0),
    model: deepseekModel(), every_hours: Number(setting('intel_hours', 6)), sources: sources().map(s => ({ name: s.name, type: s.type, url: s.url })) };
}

// Context for the agents: confirmed/major changes from the last 120 days.
function recentForAgents(n = 10) {
  const since = new Date(Date.now() - 120 * 86400e3).toISOString();
  return db.db.prepare(`SELECT * FROM intel WHERE status='briefed' AND (algo=1 OR impact='high') AND COALESCE(published, fetched_at) >= ? ORDER BY COALESCE(published, fetched_at) DESC LIMIT ?`).all(since, n)
    .map(row).map(r => ({ date: (r.published || r.fetched_at || '').slice(0, 10), source: r.source, headline: r.brief.headline || r.title, confirmed_by: r.brief.confirmed_by, update: r.brief.update_name || '', takeaway: (r.brief.takeaways || [])[0] || '', url: r.url }));
}

function schedule() {
  if (state.timer) clearInterval(state.timer);
  seedFromSeopp().then(r => { if (r && r.imported) console.log(`SEO News: imported ${r.imported} briefed articles from SEO++`); }).catch(() => {});
  const hours = Math.max(1, Number(setting('intel_hours', 6)));
  state.timer = setInterval(() => refresh({ reason: 'scheduled' }).catch(() => {}), hours * 3600e3);
  state.timer.unref();
  // First refresh shortly after boot if the feed is stale.
  const last = status().last;
  if (!last || Date.now() - new Date(last.at).getTime() > hours * 3600e3) setTimeout(() => refresh({ reason: 'startup' }).catch(() => {}), 90e3).unref();
}

module.exports = { seedFromSeopp, refresh, list, status, schedule, recentForAgents, SOURCES, CATEGORIES, deepseekModel };

// One-time correction for rows stored before outages were distinguished from updates.
try {
  db.db.prepare(`UPDATE intel SET algo = 0, category = 'technical' WHERE kind = 'google_status' AND algo = 1 AND lower(title) NOT LIKE '%update%'`).run();
} catch { /* table just created */ }
