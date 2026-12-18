// Continuous ingestion (spec 6.1 "ingest once"): feeds are polled in advance so a
// question is answered from our own index first. Full articles are fetched on
// demand through the compliance gate and stored once.
import { isLive } from './presence.js';
import { q, now, tx } from './db.js';
import { politeFetch, robotsSitemaps } from './gate.js';
import { REGISTER, WIRES, sourceForHost } from './sources.js';
import { parseFeed, parseSitemap, extractArticle, shingles, contentHash, detectLang } from './text.js';

const POLL_EVERY = 10 * 60e3;
export const ingestState = { running: false, lastCycle: 0, cycleMs: 0, feedsOk: 0, feedsFailed: 0, newDocs: 0, total: 0 };

export function wireCredit(text) {
  const head = text.slice(0, 400) + ' ' + text.slice(-300);
  for (const w of WIRES) if (w.re.test(head)) return w.id;
  return null;
}

const insDoc = q(`INSERT INTO documents(url,host,source_id,title,summary,body,author,published,fetched,lang,hash,shingles,wire_credit,via)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING`);
const getDoc = q('SELECT id,title,hash FROM documents WHERE url=?');
const insVer = q('INSERT INTO document_versions(document_id,seen,title,hash) VALUES(?,?,?,?)');
const updTitle = q('UPDATE documents SET title=?, summary=?, hash=? WHERE id=?');

export function storeItem(it, sourceId, via) {
  const host = new URL(it.url).hostname.toLowerCase();
  const outlet = sourceForHost(host)?.name;
  if (outlet && it.title) it = { ...it, title: it.title.replace(new RegExp(`\\s+[-|–—:]\\s+(the\\s+)?${outlet.replace(/^The\s+/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '') };
  const text = `${it.title}. ${it.summary || ''}`;
  const h = contentHash(text);
  const existing = getDoc.get(it.url);
  if (existing) {
    // Archivist: record headline edits after publication.
    if (existing.hash !== h && it.title && it.title !== existing.title) {
      insVer.run(existing.id, now(), it.title, h); updTitle.run(it.title, it.summary || '', h, existing.id);
    }
    return { id: existing.id, isNew: false };
  }
  const r = insDoc.run(it.url, host, sourceId, it.title, it.summary || '', it.body || '', it.author || '', it.published || now(), now(),
    it.lang || detectLang(text), h, JSON.stringify(shingles(text, 4, 120)), wireCredit(text), via);
  if (r.changes) { const id = Number(r.lastInsertRowid); insVer.run(id, now(), it.title, h); return { id, isNew: true }; }
  return { id: getDoc.get(it.url)?.id, isNew: false };
}

async function pollFeed(src, url) {
  const r = await politeFetch(url, { accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5', timeout: 12000 });
  if (!r.ok) return { ok: false, reason: r.reason || 'HTTP ' + r.status };
  if (r.notModified) return { ok: true, n: 0 };
  const items = parseFeed(r.text); let n = 0;
  tx(() => { for (const it of items) { try { if (storeItem({ ...it, lang: src.language }, src.id, 'rss').isNew) n++; } catch {} } });
  return { ok: true, n, items: items.length };
}

// News sitemaps: an outlet's whole last 48 hours (often hundreds of articles where
// its RSS carries 20–50). Found through the host's robots.txt and re-resolved every
// 6 hours, since some are dated by month.
const sitemapFor = new Map();   // host -> { url, at }
const DAY = 86400e3;
async function resolveSitemap(host) {
  const c = sitemapFor.get(host); if (c && now() - c.at < 6 * 3600e3) return c.url;
  let url = null;
  const fresh = (items) => items.filter((i) => i.title && i.published && now() - i.published < 3 * DAY).length;
  for (const u of (await robotsSitemaps('https://' + host)).filter((x) => /news/i.test(x)).slice(0, 3)) {
    const r = await politeFetch(u, { accept: 'application/xml, text/xml;q=0.9', timeout: 15000, maxBytes: 8_000_000, conditional: false }); if (!r.ok) continue;
    const p = parseSitemap(r.text);
    if (p.index.length) {
      for (const k of p.index.filter((x) => /news|today|latest|48/i.test(x)).slice(0, 2)) {
        const rk = await politeFetch(k, { accept: 'application/xml', timeout: 15000, maxBytes: 8_000_000, conditional: false });
        if (rk.ok && fresh(parseSitemap(rk.text).items) >= 10) { url = k; break; }
      }
    } else if (fresh(p.items) >= 10) url = u;
    if (url) break;
  }
  sitemapFor.set(host, { url, at: now() });
  return url;
}
async function pollSitemap(src) {
  const url = await resolveSitemap(src.host); if (!url) return { ok: false, reason: 'no fresh news sitemap' };
  const r = await politeFetch(url, { accept: 'application/xml, text/xml;q=0.9', timeout: 20000, maxBytes: 8_000_000 });
  if (!r.ok) return { ok: false, reason: r.reason || 'HTTP ' + r.status };
  if (r.notModified) return { ok: true, n: 0, items: 0 };
  const items = parseSitemap(r.text).items.filter((i) => i.title && (!i.published || now() - i.published < 3 * DAY));
  let n = 0;
  tx(() => { for (const it of items) { try { if (storeItem({ url: it.url, title: it.title, summary: it.keywords || '', published: it.published, lang: src.language }, src.id, 'sitemap').isNew) n++; } catch {} } });
  return { ok: true, n, items: items.length };
}

let cycleNo = 0;
export async function ingestCycle() {
  if (ingestState.running) return;
  ingestState.running = true; const t0 = now(); let ok = 0, failed = 0, fresh = 0;
  const jobs = REGISTER.flatMap((s) => s.feeds.map((f) => ({ s, f })));
  // Sitemaps every third cycle (30 minutes), one per host.
  if (cycleNo++ % 3 === 0) { const seen = new Set(); for (const s of REGISTER) if (s.sitemap && !seen.has(s.host)) { seen.add(s.host); jobs.push({ s, f: null }); } }
  await Promise.all(jobs.map(async ({ s, f }) => {
    // Polls wait in the per-host queue; once the app is closed the rest of the cycle is skipped.
    if (!isLive()) return;
    const r = await (f ? pollFeed(s, f) : pollSitemap(s)).catch((e) => ({ ok: false, reason: e.message }));
    if (r.ok) { ok++; fresh += r.n; } else failed++;
    q('UPDATE sources SET last_polled=?, last_status=? WHERE id=?').run(now(), r.ok ? `ok (${r.items ?? 0} items)` : r.reason, s.id);
  }));
  // Retention: raw social text is kept short-lived (DPDP minimisation, spec 4.3).
  q('UPDATE social_items SET text=substr(text,1,140) WHERE collected < ? AND length(text) > 140').run(now() - 30 * 86400e3);
  // fetch_log has no other pruning — every poll logs a row, forever — so it is capped to the
  // same 30-day window the Sources page actually looks at (see lib/gate.js's gateStats()).
  q('DELETE FROM fetch_log WHERE ts < ?').run(now() - 30 * 86400e3);
  Object.assign(ingestState, { running: false, lastCycle: now(), cycleMs: now() - t0, feedsOk: ok, feedsFailed: failed, newDocs: fresh, total: q('SELECT COUNT(*) n FROM documents').get().n });
}

// Run on this plan by server.js through lib/presence.js: only while the app is open.
export const CRAWL_EVERY = POLL_EVERY;

// Fetch and store a full article once; later runs reuse it.
export async function fetchFull(docId, { timeout = 9000 } = {}) {
  const d = q('SELECT id,url,body,full,title,published,summary,links FROM documents WHERE id=?').get(docId);
  if (!d) return { ok: false, reason: 'missing' };
  if (d.full === 1) return { ok: true, cached: true, doc: d, links: JSON.parse(d.links || '[]') };
  if (d.full === -1) return { ok: false, cached: true, reason: 'fetch refused or failed earlier' };
  const r = await politeFetch(d.url, { accept: 'text/html,application/xhtml+xml', timeout, conditional: false, priority: 'high' });
  if (!r.ok) { if (r.refused) q('UPDATE documents SET full=-1 WHERE id=?').run(docId); return { ok: false, reason: r.reason || 'HTTP ' + r.status, refused: r.refused }; }
  if (!/html/i.test(r.type || 'html')) return { ok: false, reason: 'not html' };
  const a = extractArticle(r.text, r.url);
  const body = a.body.length > (d.summary || '').length ? a.body : d.summary;
  const title = d.title && d.title !== new URL(d.url).hostname.toLowerCase() ? d.title : a.title;
  const text = `${title}. ${body}`;
  q(`UPDATE documents SET title=?, body=?, full=1, links=?, author=COALESCE(NULLIF(?,''),author), published=COALESCE(?,published),
     shingles=?, wire_credit=COALESCE(wire_credit,?), lang=? WHERE id=?`)
    .run(title || '', body, JSON.stringify([...new Set(a.links)].slice(0, 300)), a.author || '', a.published || null, JSON.stringify(shingles(text, 5, 400)), wireCredit(text), detectLang(text), docId);
  return { ok: true, doc: { ...d, body, full: 1 }, links: a.links };
}

// Store a page discovered by link-following or GDELT (no feed).
export function storeDiscovered({ url, title, published, summary = '', via }) {
  const host = new URL(url).hostname.toLowerCase();
  const src = sourceForHost(host);
  return storeItem({ url, title: title || host, summary, published }, src?.id || null, via);
}
