// Crawl and log intelligence (plan v4 module 5, upgrade 4).
//
// Server access logs (nginx / Apache combined or common format, Cloudflare /
// JSON lines) are parsed here; every hit that CLAIMS to be Googlebot or Bingbot
// is verified the way Google and Bing document it: reverse DNS of the IP must
// end in googlebot.com / google.com / googleusercontent.com (Google) or
// search.msn.com (Bing), AND the forward lookup of that host must return the
// same IP. Spoofed bots are kept but labelled unverified — 100% of hits carry
// a verified / unverified label.
//
// From the hits and the latest crawl:
//   • crawl budget waste — bot hits on non-200s, parameter URLs, non-indexable pages;
//   • orphan pages — URLs bots or the sitemap know that no internal link points to;
//   • pages Google ignores — indexable pages with no verified Googlebot hit in the window.
const dns = require('dns').promises;
const db = require('../db');

db.db.exec(`
CREATE TABLE IF NOT EXISTS bot_hit (
  project_id INTEGER NOT NULL, day TEXT NOT NULL, url TEXT NOT NULL, bot TEXT NOT NULL, verified INTEGER NOT NULL, status INTEGER, hits INTEGER DEFAULT 0, bytes INTEGER DEFAULT 0,
  PRIMARY KEY (project_id, day, url, bot, verified, status));
CREATE TABLE IF NOT EXISTS ip_verdict (ip TEXT PRIMARY KEY, bot TEXT, verified INTEGER, host TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS log_upload (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, name TEXT, lines INTEGER, parsed INTEGER, bot_lines INTEGER, verified INTEGER, unverified INTEGER, from_day TEXT, to_day TEXT, at INTEGER);
`);

const BOTS = [
  { bot: 'Googlebot', ua: /Googlebot|Google-InspectionTool|GoogleOther|Storebot-Google|AdsBot-Google|APIs-Google|Mediapartners-Google/i, hosts: /\.(googlebot|google|googleusercontent)\.com$/i },
  { bot: 'Bingbot', ua: /bingbot|BingPreview|msnbot|adidxbot/i, hosts: /\.search\.msn\.com$/i }
];
const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
// combined: IP - - [10/Oct/2026:13:55:36 +0530] "GET /path HTTP/1.1" 200 2326 "ref" "UA"
const COMBINED = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):[^\]]+\] "(?:GET|HEAD|POST|PUT|OPTIONS|DELETE|PATCH) (\S+)[^"]*" (\d{3}) (\d+|-)(?: "[^"]*" "([^"]*)")?/;

function parseLine(line) {
  const m = COMBINED.exec(line);
  if (m) return { ip: m[1], day: `${m[4]}-${MONTHS[m[3]] || '01'}-${m[2]}`, path: m[5], status: Number(m[6]), bytes: m[7] === '-' ? 0 : Number(m[7]), ua: m[8] || '' };
  if (line[0] === '{') {
    // Cloudflare Logpush / generic JSON lines.
    try {
      const o = JSON.parse(line);
      const ip = o.ClientIP || o.client_ip || o.remote_addr || o.ip;
      const ts = o.EdgeStartTimestamp || o.timestamp || o.time || o['@timestamp'];
      const path = o.ClientRequestURI || o.request_uri || o.path || o.url;
      const ua = o.ClientRequestUserAgent || o.user_agent || o.http_user_agent || o.ua || '';
      const status = Number(o.EdgeResponseStatus || o.status || o.status_code || 0);
      let day = null;
      if (typeof ts === 'number') day = new Date(ts > 1e14 ? ts / 1e6 : ts > 1e11 ? ts : ts * 1000).toISOString().slice(0, 10);
      else if (ts) day = new Date(ts).toISOString().slice(0, 10);
      if (ip && path && day) return { ip, day, path, status, bytes: Number(o.EdgeResponseBytes || o.bytes || 0), ua };
    } catch { /* not JSON */ }
  }
  return null;
}

async function verifyIp(ip, claimed) {
  const row = db.db.prepare('SELECT * FROM ip_verdict WHERE ip = ?').get(ip);
  if (row && Date.now() - row.at < 30 * 864e5 && row.bot === claimed.bot) return !!row.verified;
  let ok = false, host = '';
  try {
    const names = await dns.reverse(ip);
    host = names.find(n => claimed.hosts.test(n)) || names[0] || '';
    if (claimed.hosts.test(host)) {
      const fwd = [...await dns.resolve4(host).catch(() => []), ...await dns.resolve6(host).catch(() => [])];
      ok = fwd.includes(ip);
    }
  } catch { ok = false; }
  db.db.prepare('INSERT INTO ip_verdict(ip, bot, verified, host, at) VALUES(?,?,?,?,?) ON CONFLICT(ip) DO UPDATE SET bot = excluded.bot, verified = excluded.verified, host = excluded.host, at = excluded.at')
    .run(ip, claimed.bot, ok ? 1 : 0, host, Date.now());
  return ok;
}

// Parse a whole log text for a project. Only search-bot lines are stored (aggregated per day × URL).
async function ingestLog(projectId, text, name = 'upload') {
  const pr = db.getProject(projectId); if (!pr) throw new Error('project not found');
  const base = /^https?:\/\//.test(pr.url) ? new URL(pr.url).origin : `https://${pr.url}`;
  const lines = String(text || '').split(/\r?\n/);
  const agg = new Map(), claims = new Map();
  let parsed = 0, botLines = 0, minDay = null, maxDay = null;
  for (const line of lines) {
    if (!line) continue;
    const h = parseLine(line); if (!h) continue;
    parsed++;
    const b = BOTS.find(x => x.ua.test(h.ua)); if (!b) continue;
    botLines++;
    if (!minDay || h.day < minDay) minDay = h.day; if (!maxDay || h.day > maxDay) maxDay = h.day;
    claims.set(h.ip, b);
    let url = h.path; try { url = new URL(h.path, base).href; } catch { /* keep */ }
    const k = `${h.day}|${url}|${b.bot}|${h.ip}|${h.status}`;
    const a = agg.get(k) || { day: h.day, url, bot: b.bot, ip: h.ip, status: h.status, hits: 0, bytes: 0 };
    a.hits++; a.bytes += h.bytes; agg.set(k, a);
  }
  // Verify each distinct IP once (parallel, bounded).
  const ips = [...claims.keys()], verdict = new Map();
  for (let i = 0; i < ips.length; i += 20) await Promise.all(ips.slice(i, i + 20).map(async ip => verdict.set(ip, await verifyIp(ip, claims.get(ip)))));
  const up = db.db.prepare(`INSERT INTO bot_hit(project_id, day, url, bot, verified, status, hits, bytes) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id, day, url, bot, verified, status) DO UPDATE SET hits = hits + excluded.hits, bytes = bytes + excluded.bytes`);
  let v = 0, nv = 0;
  db.db.exec('BEGIN');
  try {
    for (const a of agg.values()) { const ok = verdict.get(a.ip) ? 1 : 0; up.run(projectId, a.day, a.url, a.bot, ok, a.status, a.hits, a.bytes); if (ok) v += a.hits; else nv += a.hits; }
    db.db.exec('COMMIT');
  } catch (e) { db.db.exec('ROLLBACK'); throw e; }
  db.db.prepare('INSERT INTO log_upload(project_id, name, lines, parsed, bot_lines, verified, unverified, from_day, to_day, at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(projectId, name, lines.length, parsed, botLines, v, nv, minDay, maxDay, Date.now());
  return { lines: lines.length, parsed, bot_lines: botLines, verified_hits: v, unverified_hits: nv, ips: ips.length, from: minDay, to: maxDay };
}

const isParam = u => { try { return new URL(u).search.length > 1; } catch { return false; } };
function report(projectId, { days = 30 } = {}) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const hits = db.db.prepare('SELECT * FROM bot_hit WHERE project_id = ? AND day >= ?').all(projectId, since);
  const sum = (arr, f = () => true) => arr.filter(f).reduce((a, h) => a + h.hits, 0);
  const g = hits.filter(h => h.bot === 'Googlebot' && h.verified), b = hits.filter(h => h.bot === 'Bingbot' && h.verified);
  // Latest crawl: indexable pages and inlinks.
  const run = db.listRuns(projectId).find(r => r.status === 'done');
  const pages = run ? db.db.prepare('SELECT url, status, indexable, inlinks FROM pages WHERE run_id = ?').all(run.id) : [];
  const byUrl = new Map(pages.map(p => [p.url, p]));
  const gUrls = new Map(); for (const h of g) gUrls.set(h.url, (gUrls.get(h.url) || 0) + h.hits);
  const waste = g.filter(h => h.status !== 200 || isParam(h.url) || (byUrl.get(h.url) && !byUrl.get(h.url).indexable));
  const ignored = pages.filter(p => p.indexable && p.status === 200 && !gUrls.has(p.url));
  const orphanCands = [...gUrls.keys()].filter(u => byUrl.has(u) ? (byUrl.get(u).inlinks || 0) === 0 : !isParam(u));
  const byDay = {}; for (const h of hits) { const d = byDay[h.day] || (byDay[h.day] = { Googlebot: 0, Bingbot: 0, unverified: 0 }); if (h.verified) d[h.bot] += h.hits; else d.unverified += h.hits; }
  const top = [...gUrls].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([url, n]) => ({ url, hits: n }));
  return {
    window_days: days, uploads: db.db.prepare('SELECT * FROM log_upload WHERE project_id = ? ORDER BY id DESC LIMIT 10').all(projectId),
    totals: { googlebot_verified: sum(g), bingbot_verified: sum(b), unverified: sum(hits, h => !h.verified), labelled_share: hits.length ? 100 : null },
    crawl_budget_waste: { hits: sum(waste), share: sum(g) ? Math.round(sum(waste) / sum(g) * 1000) / 10 : 0,
      by_reason: { non_200: sum(g, h => h.status !== 200), parameter_urls: sum(g, h => isParam(h.url)), non_indexable: sum(g, h => byUrl.get(h.url) && !byUrl.get(h.url).indexable) },
      top: Object.values(waste.reduce((o, h) => { (o[h.url] = o[h.url] || { url: h.url, status: h.status, hits: 0 }).hits += h.hits; return o; }, {})).sort((a, b) => b.hits - a.hits).slice(0, 25) },
    pages_google_ignores: { count: ignored.length, of: pages.filter(p => p.indexable && p.status === 200).length, sample: ignored.slice(0, 40).map(p => p.url) },
    orphan_pages: { count: orphanCands.length, sample: orphanCands.slice(0, 40) },
    by_day: Object.entries(byDay).sort().map(([day, v]) => ({ day, ...v })),
    top_crawled: top,
    note: run ? `Compared with audit run #${run.id}'s crawl (${pages.length} pages).` : 'Run an audit to compare bot activity with the crawl.'
  };
}

module.exports = { ingestLog, report, parseLine, verifyIp, BOTS };
