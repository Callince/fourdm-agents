// The press archive: every news, trade-press, press-release and official article about a subject, kept across runs.
// One run's search finds what the web returns that minute (and the wider-web index often times out); the archive
// keeps adding to it, so a subject's press record grows instead of being rebuilt from nothing each time:
//   - every ingest cycle, newly indexed reports from the 141-source register are matched against each watched
//     subject (tracked brands, and any subject with a scorecard in the last 60 days) by its names in every script;
//   - every build adds what it found (index search over the window, Google News, trade-site search and sitemaps);
//   - each article is read ONCE by a quick reader (is it about the subject, and positive, neutral or negative
//     toward it), cached, and never paid for again; without a model, the rule-based reader stands in.
// A scorecard takes the archive's articles in its window as press mentions, and shows the press tone as
// positive, neutral and negative shares with intervals and a press score.
import { createHash } from 'node:crypto';
import { db, q, now, getSetting, setSetting } from './db.js';
import { anchorMatcher } from './match.js';
import { sourceForHost } from './sources.js';
import { complete, hasLLM } from './llm.js';
import { sentiment as ruleTone } from './text.js';
import { subjectKey } from './checkset.js';

db.exec(`CREATE TABLE IF NOT EXISTS subject_articles (subject TEXT, url TEXT, doc_id INTEGER, host TEXT, title TEXT, summary TEXT, published INTEGER, via TEXT,
  about INTEGER, tone TEXT, read_by TEXT, read_at INTEGER, added INTEGER, PRIMARY KEY (subject, url));
CREATE INDEX IF NOT EXISTS subject_articles_pub ON subject_articles(subject, published);`);

const PRESS_CATS = new Set(['major', 'tv', 'regional', 'regional_portal', 'smaller', 'city', 'portal', 'digital', 'global', 'trade', 'official', 'pr']);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const SOCIAL = /(youtube\.com|youtu\.be|facebook\.com|instagram\.com|x\.com|twitter\.com|reddit\.com|quora\.com|linkedin\.com|threads\.net|sharechat|moj|play\.google\.com|apps\.apple\.com)/i;
// Press is an outlet in the source register (news, regional, trade, official) or a report from the wider news index;
// Google also returns dealer pages, the brand's own site, price listings and Pinterest boards, which are not press.
// Section, tag, author and archive pages list articles; they are not reports ("Rushlane Bike News", "Yezdi Archives").
const LISTING = /\/(tag|tags|category|categories|author|authors|topic|topics|page|archives?|section|latest|search)(\/|$)|[?&](page|s|q)=/i;
const LISTING_TITLE = /^\s*([\w\s&-]{0,30}\s)?(news|archives?|latest news|bike news|car news|updates|stories)\s*$/i;
const isListing = (url, title) => { let path = ''; try { path = new URL(url).pathname + new URL(url).search; } catch {} return LISTING.test(path) || path === '/' || LISTING_TITLE.test(String(title || '')); };
const isPress = (host, via) => !!host && !SOCIAL.test(host) && (!!sourceForHost(host) || via === 'gdelt');
// The subject's name matcher (lib/scorecard.js nameMatcher: full names stand alone, short names need context, the
// name in Indian scripts with case endings); scorecard.js hands it over at load, since it imports this module.
let nameMatch = null;
export const setNameMatcher = (fn) => { nameMatch = fn; };
// The story's anchor matcher has no word boundaries ("Jawa" in "jawans"), so it is used only when the name matcher is not loaded.
const matcherOf = (s, plan) => (nameMatch ? nameMatch(s, plan) : anchorMatcher(plan));
const text = (d) => `${d.title || ''} ${d.summary || ''} ${String(d.body || '').slice(0, 1500)}`;

// Watched subjects: their latest plan (names in every script, profile) from their latest scorecard.
// Reads made before the reader was told who the subject is are read again, once.
if (!getSetting('press:reread_v2', false)) { q("UPDATE subject_articles SET tone=NULL, about=NULL, read_by=NULL WHERE read_by='model'").run(); setSetting('press:reread_v2', true); }

export function watchedSubjects() {
  const rows = q(`SELECT s.entity, s.type, s.context, st.plan FROM scorecards s JOIN stories st ON st.id = s.story_id
    WHERE s.status='ready' AND (s.updated > ? OR json_extract(s.data,'$.trackedId') IS NOT NULL) ORDER BY s.updated DESC`).all(now() - 60 * 86400e3);
  const seen = new Map();
  for (const r of rows) { const k = subjectKey(r); if (seen.has(k)) continue; let plan = {}; try { plan = JSON.parse(r.plan || '{}'); } catch {} if (plan.anchors?.length) seen.set(k, { key: k, entity: r.entity, type: r.type, context: r.context, plan }); }
  return [...seen.values()];
}

function add(subject, d, via) {
  const host = d.host || hostOf(d.url); if (!d.url || !isPress(host, d.via || via) || isListing(d.url, d.title)) return false;
  const r = q(`INSERT OR IGNORE INTO subject_articles(subject,url,doc_id,host,title,summary,published,via,added) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(subject, d.url, d.id || null, host, String(d.title || '').slice(0, 400), String(d.summary || '').slice(0, 800), d.published || null, via, now());
  return r.changes > 0;
}

// Every ingest cycle: newly indexed reports, matched against every watched subject.
export function scanNew() {
  const last = getSetting('press:last_doc', null) ?? (q('SELECT MAX(id) m FROM documents').get().m || 0) - 20000;
  const docs = q('SELECT id, url, host, title, summary, body, published FROM documents WHERE id > ? ORDER BY id LIMIT 8000').all(last);
  if (!docs.length) return { scanned: 0, added: 0 };
  let added = 0;
  for (const s of watchedSubjects()) { const m = matcherOf(s, s.plan); if (!m) continue; for (const d of docs) if (m(text(d)) && add(s.key, d, 'index')) added++; prune(s.key, m); }
  setSetting('press:last_doc', docs[docs.length - 1].id);
  return { scanned: docs.length, added };
}

// The wider news index (GDELT) is free but shared: it allows one request every five seconds across all its users, so
// inside a build it rarely answers in time (every Jawa build: "no answer within 8 s"). Here it runs in the
// background instead: each watched subject is asked for its last 89 days at most every 6 hours, one request at a
// time, six seconds apart, with a 30-second limit and one retry after 15 seconds when it is busy (429 or no answer).
// What it returns goes into the archive (title and source; the quick reader reads the headline).
const GDELT_EVERY = 6 * 3600e3;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function gdeltSweep({ limit = 3 } = {}) {
  const { gdeltBackfill } = await import('./pipeline.js');
  const due = watchedSubjects().filter((w) => now() - (getSetting('press:gdelt:' + w.key, 0) || 0) > GDELT_EVERY).slice(0, limit);
  const out = [];
  for (const w of due) {
    let r = await gdeltBackfill(w.plan).catch((e) => ({ ok: false, reason: e.message, docs: [] }));
    if (!r.ok) { await pause(15000); r = await gdeltBackfill(w.plan).catch((e) => ({ ok: false, reason: e.message, docs: [] })); }
    let added = 0;
    if (r.ok) {
      setSetting('press:gdelt:' + w.key, now());
      const m = matcherOf(w, w.plan);
      const docs = r.docs.length ? q(`SELECT id, url, host, title, summary, body, published, via FROM documents WHERE id IN (${r.docs.map(() => '?').join(',')})`).all(...r.docs) : [];
      for (const d of docs) if ((!m || m(text(d))) && add(w.key, d, 'gdelt')) added++;
    }
    out.push({ subject: w.key, ok: r.ok, found: r.docs.length, added, reason: r.ok ? null : r.reason });
    setSetting('press:gdelt_last', { at: now(), ...out[out.length - 1] }); setSetting('press:gdelt_status:' + w.key, { at: now(), ok: r.ok, reason: r.ok ? null : r.reason });
    await pause(6000);
  }
  return out;
}

// Articles the subject's current matcher no longer accepts (its names were refined, or an older matcher was looser)
// leave the archive.
function prune(key, m) {
  const del = q('DELETE FROM subject_articles WHERE subject=? AND url=?');
  for (const r of q('SELECT a.url, a.host, a.via, a.title, a.summary, d.body FROM subject_articles a LEFT JOIN documents d ON d.id = a.doc_id WHERE a.subject=?').all(key)) if (!m(text(r)) || !isPress(r.host, r.via) || isListing(r.url, r.title)) del.run(key, r.url);
}

// At build time: the whole index over the window (not only what this run's search returned), plus the build's
// own discoveries (Google, trade search, sitemaps, the wider-web index).
export function harvest(sc, plan, W) {
  const key = subjectKey(sc); const m = matcherOf(sc, plan); if (!m) return { key, added: 0 };
  const names = (plan.anchors || []).map((a) => `"${String(a).replace(/["*^:()]/g, '')}"`).join(' OR ');
  let rows = [];
  try { rows = q(`SELECT d.id, d.url, d.host, d.title, d.summary, d.body, d.published, d.via FROM documents_fts JOIN documents d ON d.id = documents_fts.rowid
    WHERE documents_fts MATCH ? AND d.published BETWEEN ? AND ? LIMIT 2000`).all(names, W.from, W.end ?? W.to); } catch {}
  // Discovered documents carry little text (a title, a snippet): matched on what they have.
  const disc = q(`SELECT id, url, host, title, summary, body, published, via FROM documents WHERE via IN ('google','gdelt','trade search','trade sitemap') AND COALESCE(published, fetched) BETWEEN ? AND ?`).all(W.from - 3 * 86400e3, (W.end ?? W.to) + 86400e3);
  let added = 0;
  for (const d of [...rows, ...disc]) if (m(text(d)) && add(key, d, d.via || 'index')) added++;
  prune(key, m);
  return { key, added };
}

// Who the subject is, for the quick reader: its name, kind, context and profile (a bare "Joseph Vijay" left the
// reader unsure that "Tamil Nadu CM C Joseph Vijay launches a scheme" was about him).
export function whoLine(s, plan = {}) {
  const P = plan.profile || {};
  const bits = [s.type, s.context, P.sector, P.region && `audience in ${P.region}`, (P.native_names || []).length && `also written ${(P.native_names || []).map((n) => n.name).join(', ')}`, (plan.anchors || []).length && `also known as ${(plan.anchors || []).slice(0, 4).join(', ')}`].filter(Boolean);
  return `${s.entity}${bits.length ? ` (${bits.join('; ')})` : ''}`;
}

// The quick reader: about the subject or not, and positive, neutral or negative toward it. Once per article.
const SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'about', 'tone'],
  properties: { i: { type: 'integer' }, about: { type: 'boolean' }, tone: { type: 'string', enum: ['positive', 'neutral', 'negative'] } } } } } };
export async function readPress(key, who, { notes = '', max = 200, model = true } = {}) {
  const rows = q('SELECT rowid, url, title, summary FROM subject_articles WHERE subject=? AND tone IS NULL ORDER BY COALESCE(published, added) DESC LIMIT ?').all(key, max);
  if (!rows.length) return { read: 0 };
  const save = q('UPDATE subject_articles SET about=?, tone=?, read_by=?, read_at=? WHERE rowid=?');
  if (!model || !hasLLM()) { for (const r of rows) { const t = ruleTone(`${r.title}. ${r.summary || ''}`); save.run(1, t > 0.15 ? 'positive' : t < -0.15 ? 'negative' : 'neutral', 'rules', now(), r.rowid); } return { read: rows.length, by: 'rules' }; }
  const sys = `You read news articles for what they say about one subject: ${who}. For each numbered article (headline and summary) return: i; about: true when the article is about the subject or reports something it did, said or faced, false when it only names it in passing, lists it among many, or is about something else with a similar name; tone toward the subject itself: "positive" (praise, success, growth, awards, favourable coverage), "negative" (criticism, failure, controversy, legal or regulatory trouble, complaints), "neutral" (plain reporting, announcements, citations of it as a source). The subject reporting bad news about others is not negative for it. ${notes} Articles may be in Indian languages. JSON only.`;
  let read = 0;
  for (let i = 0; i < rows.length; i += 20) {
    const b = rows.slice(i, i + 20);
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: b.map((x, k) => `${k}. ${String(x.title || '').slice(0, 200)} — ${String(x.summary || '').replace(/\s+/g, ' ').slice(0, 300)}`).join('\n') }], { schema: SCHEMA, maxTokens: 1400 });
      for (const it of r.json.items || []) if (b[it.i]) { save.run(it.about ? 1 : 0, it.tone, 'model', now(), b[it.i].rowid); read++; }
    } catch { /* left unread; the next pass tries again */ }
  }
  return { read, by: 'model' };
}

// What a scorecard shows: the window's press, as shares with 90% Wilson intervals, and a press score (50 + 50 x net
// share, with its interval). Below 10 articles read, the shares are shown but the score is marked indicative.
const wil = (k, n, z = 1.645) => { if (!n) return { value: null, lo: null, hi: null }; const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), e = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return { value: p, lo: (c - e) / d, hi: (c + e) / d }; };
export function pressSummary(key, W) {
  const rows = q('SELECT url, host, title, published, via, about, tone FROM subject_articles WHERE subject=? AND published BETWEEN ? AND ? ORDER BY published DESC').all(key, W.from, (W.end ?? W.to) + 86400e3);
  const read = rows.filter((r) => r.tone && r.about === 1); const n = read.length;
  const k = (t) => read.filter((r) => r.tone === t).length; const pos = k('positive'), neg = k('negative'), neu = k('neutral');
  const p1 = n ? pos / n : 0, p2 = n ? neg / n : 0, d = p1 - p2;
  const half = n ? 50 * 1.645 * Math.sqrt(Math.max(p1 + p2 - d * d, 0.01) / n) : null;
  const outlets = Object.entries(read.reduce((o, r) => ((o[r.host] = (o[r.host] || 0) + 1), o), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([host, n]) => ({ host, name: sourceForHost(host)?.name || host, n }));
  const total = q('SELECT COUNT(*) n FROM subject_articles WHERE subject=?').get(key).n;
  const gd = getSetting('press:gdelt_status:' + key, null);
  return { gdelt: gd, n, found: rows.length, unread: rows.filter((r) => !r.tone).length, passing: rows.filter((r) => r.about === 0).length, archive: total,
    positive: { n: pos, ...wil(pos, n) }, neutral: { n: neu, ...wil(neu, n) }, negative: { n: neg, ...wil(neg, n) },
    score: n ? { value: 50 + 50 * d, lo: Math.max(0, 50 + 50 * d - half), hi: Math.min(100, 50 + 50 * d + half), indicative: n < 10 } : null, outlets,
    articles: read.slice(0, 25).map((r) => ({ url: r.url, title: r.title, outlet: sourceForHost(r.host)?.name || r.host, published: r.published, tone: r.tone })) };
}

// The window's articles as scorecard mentions (news, trade, press release or official by their source).
export function pressMentions(key, W) {
  return q('SELECT url, host, title, summary, published, tone FROM subject_articles WHERE subject=? AND COALESCE(about,1)=1 AND published BETWEEN ? AND ?').all(key, W.from, (W.end ?? W.to) + 86400e3).map((r) => {
    const src = sourceForHost(r.host); const cat = src?.category || 'other';
    const channel = cat === 'pr' ? 'pr' : cat === 'official' ? 'official' : 'news';
    return { id: 'prs:' + createHash('sha1').update(r.url).digest('hex').slice(0, 14), channel, media: 'earned', platform: 'web news', outlet: src?.name || r.host, url: r.url, posted: r.published,
      text: [r.title, r.summary].filter(Boolean).join('. ').slice(0, 1200), segment: cat === 'pr' ? 'Brand & PR' : cat === 'official' ? 'Government & officials' : 'Journalists & media',
      reach: cat === 'major' || cat === 'global' ? 5e4 : cat === 'trade' ? 1e4 : 5e3, credibility: PRESS_CATS.has(cat) ? ({ major: 0.8, global: 0.8, official: 0.85, pr: 0.4, trade: 0.65, regional: 0.7 }[cat] || 0.65) : 0.6, tagged: 0 };
  });
}
