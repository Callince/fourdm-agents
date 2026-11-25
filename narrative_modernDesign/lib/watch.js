// Narrative desk watch. Every tracked narrative keeps its own set of terms and
// is swept every ten minutes across every route the app may use: the
// continuously ingested index (270+ sources: newspapers, TV, regional, city,
// digital, PR wires, brand and marketing news), GDELT, Mastodon, Bluesky and
// YouTube. Each mention is classified (press release, news update, deep story,
// brand mention, announcement, brand collaboration, influencer story or post,
// broadcaster or creator video, social post) and laid on a timeline, so the
// desk shows the story unfolding.
//
// The term set grows with the story: names and hashtags that keep turning up
// in new mentions are added as "emerging" terms. The desk can add terms (brand
// terms match on their own, for brand monitoring) and remove any; removed terms
// are never re-added.
import { isLive } from './presence.js';
import { withCost } from './ledger.js';
import { q, now, tx } from './db.js';
import { politeFetch } from './gate.js';
import { fetchFull, storeDiscovered } from './ingest.js';
import { sourceForHost, categoryFor } from './sources.js';
import { ADAPTERS, platformStates } from './social.js';
import { ytReady } from './youtube-auth.js';
import { planFromQuestion } from './graph.js';
import { keyset, stem, names, stripTags } from './text.js';

export const TYPES = [
  { id: 'news_update', name: 'News updates' },
  { id: 'deep_story', name: 'Deep stories' },
  { id: 'press_release', name: 'Press releases' },
  { id: 'announcement', name: 'Announcements' },
  { id: 'brand_mention', name: 'Brand mentions' },
  { id: 'brand_collab', name: 'Brand collaborations' },
  { id: 'influencer_story', name: 'Influencer stories' },
  { id: 'influencer_mention', name: 'Influencer posts and videos' },
  { id: 'broadcaster_video', name: 'Broadcaster videos' },
  { id: 'creator_video', name: 'Creator videos' },
  { id: 'social_post', name: 'Social posts' },
  { id: 'social_story', name: 'Social stories (24-hour)' },
];
const TERM_KINDS = ['keyword', 'entity', 'brand', 'hashtag', 'native', 'emerging'];
const MAX_TERMS = 40, SWEEP_EVERY = 10 * 60e3, YT_EVERY = 2 * 3600e3, FULL_PER_SWEEP = 20;

// ---------- classification
const PR_HOSTS = /(^|\.)(prnewswire\.com|businesswire\.com|businesswireindia\.com|businessnewsthisweek\.com|newsvoir\.com|globenewswire\.com|pib\.gov\.in)$/i;
const PR_TEXT = /\b(press release|PRNewswire|Business ?Wire|NewsVoir|for immediate release)\b/i;
const COLLAB = /#ad\b|#sponsored|#paidpartnership|#collab\b|paid partnership|\bin (association|collaboration|partnership) with\b|brand ambassador|\buse (my )?code\b|promo code|discount code|#partner\b|sponsored by|\bcollab(oration)? with\b/i;
const INFLUENCER = /\b(influencers?|content creators?|youtubers?|instagrammers?|creator economy|reels? star)\b/i;
const DEEP = /\b(explained|explainer|analysis|investigation|investigates|ground report|deep dive|long read|in depth|opinion|op-ed|column|editorial|inside the|the story of|what we know|decoded)\b/i;
const ANNOUNCE = /\b(announces?|launch(es|ed)?|unveils?|introduces?|partners? with|ties up|signs? (an? )?(mou|deal|pact)|appoints?|raises? (funding|\$|rs|₹)|acquires?)\b/i;
const LONG_FORM = new Set(['frontline', 'caravan', 'article14', 'indiaspend', 'mongabay', 'dte', 'scroll', 'thewire', 'newslaundry']);

export function classifyDoc(d, m) {
  const text = `${d.title}. ${d.summary || ''}`;
  const src = sourceForHost(d.host); const words = (d.body || '').split(/\s+/).length;
  if (PR_HOSTS.test(d.host) || PR_TEXT.test(text) || PR_TEXT.test((d.body || '').slice(0, 600))) return 'press_release';
  if (COLLAB.test(text)) return 'brand_collab';
  if (INFLUENCER.test(d.title)) return 'influencer_story';
  if (m.brandOnly) return 'brand_mention';
  if (ANNOUNCE.test(d.title) && (m.brand || src?.category === 'pr')) return 'announcement';
  if (DEEP.test(d.title) || words >= 1200 || LONG_FORM.has(src?.id)) return 'deep_story';
  if (src?.category === 'pr') return ANNOUNCE.test(d.title) ? 'announcement' : 'brand_mention';
  return 'news_update';
}
export function classifySocial(it) {
  if (COLLAB.test(it.text)) return 'brand_collab';
  if (it.video) return it.source_type === 'broadcaster' ? 'broadcaster_video' : it.source_type === 'influencer' ? 'influencer_mention' : 'creator_video';
  if (it.public_figure) return 'influencer_mention';
  return 'social_post';
}

// ---------- terms
const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
export function seedTerms(tracker) {
  const story = tracker.story_id ? q('SELECT plan FROM stories WHERE id=?').get(tracker.story_id) : null;
  const plan = (story?.plan && JSON.parse(story.plan)) || planFromQuestion(tracker.query);
  const out = []; const add = (term, kind) => { term = clean(term); if (term.length < 3 || out.some((t) => t.term.toLowerCase() === term.toLowerCase())) return; out.push({ term, kind, auto: true, added: now() }); };
  for (const e of plan.entities || []) add(e, 'entity');
  for (const k of plan.keywords || []) add(k, 'keyword');
  for (const k of plan.indic || []) add(k, 'native');
  for (const h of plan.hashtags || []) add('#' + h.replace(/^#/, ''), 'hashtag');
  return out.slice(0, 24);
}
export function termsOf(tracker) {
  let terms = JSON.parse(tracker.terms || 'null');
  if (!terms?.length) { terms = seedTerms(tracker); q('UPDATE tracked SET terms=? WHERE id=?').run(JSON.stringify(terms), tracker.id); }
  return terms;
}
export function editTerms(id, { add, remove, kind }) {
  const t = q('SELECT * FROM tracked WHERE id=?').get(id); if (!t) throw new Error('Not tracked');
  let terms = termsOf(t); const removed = new Set(JSON.parse(t.removed_terms || '[]'));
  if (add) {
    const term = clean(add); const k = TERM_KINDS.includes(kind) ? kind : term.startsWith('#') ? 'hashtag' : 'keyword';
    if (term.length < 2) throw new Error('Term too short');
    terms = terms.filter((x) => x.term.toLowerCase() !== term.toLowerCase()); terms.unshift({ term, kind: k, auto: false, added: now() }); removed.delete(term.toLowerCase());
  }
  if (remove) { terms = terms.filter((x) => x.term.toLowerCase() !== remove.toLowerCase()); removed.add(remove.toLowerCase()); }
  q('UPDATE tracked SET terms=?, removed_terms=? WHERE id=?').run(JSON.stringify(terms.slice(0, MAX_TERMS)), JSON.stringify([...removed]), id);
  return terms;
}
// Re-seed from the story once it is built (the first terms come from the bare query).
export function reseedFromStory(trackerId) {
  const t = q('SELECT * FROM tracked WHERE id=?').get(trackerId); if (!t) return;
  const user = JSON.parse(t.terms || '[]').filter((x) => !x.auto || x.kind === 'emerging');
  const removed = new Set(JSON.parse(t.removed_terms || '[]'));
  const merged = [...user]; for (const s of seedTerms(t)) if (!removed.has(s.term.toLowerCase()) && !merged.some((x) => x.term.toLowerCase() === s.term.toLowerCase())) merged.push(s);
  q('UPDATE tracked SET terms=? WHERE id=?').run(JSON.stringify(merged.slice(0, MAX_TERMS)), trackerId);
}

export { matcher, ftsQueryFor } from './match.js';
import { matcher, ftsQueryFor } from './match.js';

// ---------- storage
const insItem = () => q(`INSERT OR IGNORE INTO watch_items(tracker_id,ref,kind,type,title,url,source,category,platform,author,posted,found,reach,matched) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

// ---------- sweep
const running = new Set();
export function sweep(trackerId, opts = {}) { return withCost({ stage: 'desk sweep' }, () => sweepInner(trackerId, opts)); }
async function sweepInner(trackerId, { reason = 'scheduled' } = {}) {
  if (running.has(trackerId)) return { busy: true };
  const t = q('SELECT * FROM tracked WHERE id=?').get(trackerId); if (!t) return { error: 'Not tracked' };
  running.add(trackerId);
  const started = now(); const routes = {}; let found = 0;
  const sweepId = Number(q('INSERT INTO watch_sweeps(tracker_id,started,found,routes) VALUES(?,?,0,?)').run(trackerId, started, '{}').lastInsertRowid);
  try {
    const terms = termsOf(t); const match = matcher(terms);
    // Tracking runs only inside the tracker's dates; the first sweep reads back to its start date.
    const since = Math.max(t.start_at || 0, t.last_sweep ? t.last_sweep - 5 * 60e3 : t.start_at || now() - 3 * 86400e3);
    const until = t.end_at || Infinity; const inRange = (x) => x == null || (x >= (t.start_at || 0) && x <= until);
    const ins = insItem();
    // 1. The index: everything ingested since the last sweep, from every category.
    const fts = ftsQueryFor(terms); const docs = [];
    if (fts) {
      const rows = q(`SELECT d.id, d.url, d.host, d.title, d.summary, d.body, d.published, d.fetched, d.source_id FROM documents_fts JOIN documents d ON d.id = documents_fts.rowid
        WHERE documents_fts MATCH ? AND d.fetched > ? ORDER BY d.fetched DESC LIMIT 3000`).all(fts, since);
      for (const d of rows) { const m = match(`${d.title}. ${d.summary || ''} ${(d.body || '').slice(0, 1500)}`); if (m) docs.push({ d, m }); }
    }
    routes.index = docs.length;
    // 2. GDELT: the wider web, beyond the register.
    try {
      const top = terms.filter((x) => x.kind === 'entity' || x.kind === 'brand').slice(0, 2).map((x) => `"${x.term}"`).concat(terms.filter((x) => x.kind === 'keyword').slice(0, 2).map((x) => x.term)).join(' ');
      if (top) {
        const r = await politeFetch(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(top)}&mode=artlist&format=json&maxrecords=75&sort=datedesc&timespan=${Math.max(1, Math.ceil((now() - since) / 3600e3))}h`, { accept: 'application/json', timeout: 12000, conditional: false });
        let n = 0;
        if (r.ok) for (const a of (JSON.parse(r.text || '{}').articles || [])) {
          if (!/^https?:/.test(a.url || '')) continue;
          const tt = Date.parse((a.seendate || '').replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')) || now();
          const s = storeDiscovered({ url: a.url, title: a.title, published: tt, via: 'gdelt' }); if (!s.id) continue;
          const d = q('SELECT id, url, host, title, summary, body, published, source_id FROM documents WHERE id=?').get(s.id);
          const m = match(`${d.title}. ${d.summary || ''}`); if (m && !docs.some((x) => x.d.id === d.id)) { docs.push({ d, m }); n++; }
        }
        routes.gdelt = r.ok ? n : 'unavailable: ' + (r.reason || r.status);
      }
    } catch (e) { routes.gdelt = 'failed: ' + e.message; }
    // 3. Read the newest mentions in full (through the gate) so they classify on their text.
    const fresh = docs.filter(({ d }) => !q('SELECT 1 FROM watch_items WHERE tracker_id=? AND ref=?').get(trackerId, 'doc:' + d.id)).sort((a, b) => b.d.published - a.d.published);
    await Promise.allSettled(fresh.slice(0, FULL_PER_SWEEP).map(async (x) => { const r = await fetchFull(x.d.id, { timeout: 9000 }); if (r.ok) x.d = { ...x.d, body: q('SELECT body FROM documents WHERE id=?').get(x.d.id).body }; }));
    // 4. Social: open protocols every sweep, YouTube every two hours (quota).
    const plan = { keywords: terms.filter((x) => x.kind !== 'hashtag').slice(0, 6).map((x) => x.term), hashtags: terms.filter((x) => x.kind === 'hashtag').map((x) => x.term.slice(1)).slice(0, 3) };
    const states = Object.fromEntries(platformStates({ mode: 'base' }).map((p) => [p.id, p.state]));
    const social = [];
    for (const pid of ['mastodon', 'bluesky', 'youtube', 'instagram', 'facebook', 'reddit', 'google', 'quora']) {
      if (!['covered', 'partial'].includes(states[pid])) { routes[pid] = 'not connected'; continue; }
      if (pid === 'youtube' && t.yt_last && now() - t.yt_last < YT_EVERY) { routes.youtube = 'next search ' + new Date(t.yt_last + YT_EVERY).toISOString().slice(11, 16) + ' UTC (quota)'; continue; }
      const paid = ['instagram', 'facebook', 'reddit', 'google', 'quora'].includes(pid) && platformStates({ mode: 'base' }).find((p) => p.id === pid)?.via === 'apify';
      if (paid && t.apify_last && now() - t.apify_last < YT_EVERY) { routes[pid] = 'next Apify run ' + new Date(t.apify_last + YT_EVERY).toISOString().slice(11, 16) + ' UTC (cost)'; continue; }
      try {
        // The desk leaves the last 50 daily YouTube searches for new stories.
        const r = await ADAPTERS[pid](plan, pid === 'youtube' ? 60 : paid ? 40 : 150, since, pid === 'youtube' ? { reserve: 50 } : undefined);
        const kept = r.items.filter((it) => match(it.text)); social.push(...kept); routes[pid] = kept.length;
        if (pid === 'youtube') q('UPDATE tracked SET yt_last=? WHERE id=?').run(now(), trackerId);
        if (paid) q('UPDATE tracked SET apify_last=? WHERE id=?').run(now(), trackerId);
      } catch (e) { routes[pid] = 'failed: ' + e.message; }
    }
    // 5. Store, classified.
    tx(() => {
      for (const { d, m } of docs) {
        const src = sourceForHost(d.host);
        if (!inRange(d.published)) continue;
        const r = ins.run(trackerId, 'doc:' + d.id, 'doc', classifyDoc(d, m), d.title, d.url, src?.name || d.host.replace(/^www\./, ''), categoryFor(d), null, null, d.published || now(), now(), null, JSON.stringify(m.matched.slice(0, 8)));
        found += r.changes;
      }
      for (const it of social) {
        if (it.posted && !inRange(it.posted)) continue;
        const r = ins.run(trackerId, it.id, 'social', classifySocial(it), stripTags(it.text).slice(0, 280), it.url, it.channel || it.platform, null, it.platform, it.author, it.posted || now(), now(), it.engagement || 0, JSON.stringify(match(it.text)?.matched.slice(0, 8) || []));
        found += r.changes;
      }
    });
    // 6. Grow the term set from what the new mentions keep naming.
    const added = emerge(trackerId, docs.map((x) => x.d.title).concat(social.map((s) => s.text)));
    q('UPDATE tracked SET last_sweep=? WHERE id=?').run(started, trackerId);
    q('UPDATE watch_sweeps SET finished=?, found=?, routes=? WHERE id=?').run(now(), found, JSON.stringify({ ...routes, emerging: added, reason }), sweepId);
    return { found, routes, emerging: added };
  } catch (e) {
    q('UPDATE watch_sweeps SET finished=?, routes=? WHERE id=?').run(now(), JSON.stringify({ ...routes, error: e.message }), sweepId);
    return { error: e.message };
  } finally { running.delete(trackerId); }
}

// Names and hashtags in at least three new mentions (and a fifth of them) become terms.
function emerge(trackerId, texts) {
  if (texts.length < 6) return [];
  const t = q('SELECT * FROM tracked WHERE id=?').get(trackerId); const terms = termsOf(t);
  const have = new Set(terms.map((x) => x.term.toLowerCase())); const removed = new Set(JSON.parse(t.removed_terms || '[]'));
  const count = new Map();
  for (const text of texts) {
    const seen = new Set([...(text.match(/#[\p{L}\p{N}_]{3,}/gu) || []), ...names(text).filter((n) => n.split(' ').length >= 2 && n.length >= 6)].map((x) => x.trim()));
    for (const x of seen) count.set(x, (count.get(x) || 0) + 1);
  }
  const fresh = [...count].filter(([x, n]) => n >= 3 && n >= texts.length * 0.2 && !have.has(x.toLowerCase()) && !removed.has(x.toLowerCase()))
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([x]) => ({ term: x, kind: x.startsWith('#') ? 'hashtag' : 'emerging', auto: true, added: now() }));
  if (fresh.length) q('UPDATE tracked SET terms=? WHERE id=?').run(JSON.stringify([...terms, ...fresh].slice(0, MAX_TERMS)), trackerId);
  return fresh.map((x) => x.term);
}

let busy = false;
export async function sweepAll() {
  if (busy) return; busy = true;
  // A tracker sweeps only between its start and end dates (a final sweep catches up just after the end).
  try { for (const t of q('SELECT id, last_sweep, start_at, end_at FROM tracked').all()) {
    if (!isLive()) break; // the app was closed mid-sweep
    if (t.start_at && now() < t.start_at) continue;
    if (t.end_at && t.last_sweep && t.last_sweep > t.end_at) continue;
    if (!t.last_sweep || now() - t.last_sweep >= SWEEP_EVERY - 30e3) await sweep(t.id);
  } }
  finally { busy = false; }
}

// ---------- the desk view of one tracked narrative
export function watchView(trackerId, { type = null, limit = 250 } = {}) {
  const t = q('SELECT t.*, s.title, s.status FROM tracked t LEFT JOIN stories s ON s.id=t.story_id WHERE t.id=?').get(trackerId); if (!t) return null;
  // Everything in the view is the tracker's window; "today" and "yesterday" run back from its end.
  const lo = t.start_at || 0, hi = t.end_at || 9e15; const T = Math.min(now(), hi);
  const all = q('SELECT type, kind, category, platform, posted, found, reach FROM watch_items WHERE tracker_id=? AND posted BETWEEN ? AND ?').all(trackerId, lo, hi);
  const counts = TYPES.map((x) => { const of = all.filter((i) => i.type === x.id); return { ...x, total: of.length, last24: of.filter((i) => i.posted > T - 86400e3).length, prev24: of.filter((i) => i.posted <= T - 86400e3 && i.posted > T - 172800e3).length }; });
  const hours = []; for (let h = 47; h >= 0; h--) { const end = T - h * 3600e3, start = end - 3600e3; const of = all.filter((i) => i.posted > start && i.posted <= end); hours.push({ t: start, n: of.length, news: of.filter((i) => i.kind === 'doc').length, social: of.filter((i) => i.kind === 'social').length }); }
  const byCategory = {}; for (const i of all.filter((x) => x.kind === 'doc')) byCategory[i.category || 'other'] = (byCategory[i.category || 'other'] || 0) + 1;
  const byPlatform = {}; for (const i of all.filter((x) => x.kind === 'social')) byPlatform[i.platform] = (byPlatform[i.platform] || 0) + 1;
  const items = q(`SELECT ref, kind, type, title, url, source, category, platform, author, posted, found, reach, matched FROM watch_items WHERE tracker_id=? AND posted BETWEEN ${lo} AND ${hi} ${type ? 'AND type=?' : ''} ORDER BY posted DESC LIMIT ?`).all(...[trackerId, ...(type ? [type] : []), limit])
    .map((i) => ({ ...i, matched: JSON.parse(i.matched || '[]'), author: i.author?.startsWith('@') ? i.author : null }));
  const sweeps = q('SELECT started, finished, found, routes FROM watch_sweeps WHERE tracker_id=? ORDER BY id DESC LIMIT 12').all(trackerId).map((s) => ({ ...s, routes: JSON.parse(s.routes || '{}') }));
  const states = platformStates({ mode: 'base' });
  const gaps = states.filter((p) => !['covered', 'partial', 'consented'].includes(p.state)).map((p) => ({ name: p.name, state: p.state, reason: p.reason }));
  const last24 = all.filter((i) => i.posted > T - 86400e3).length, prev24 = all.filter((i) => i.posted <= T - 86400e3 && i.posted > T - 172800e3).length;
  const state = t.start_at && now() < t.start_at ? 'scheduled' : t.end_at && now() > t.end_at ? 'ended' : 'tracking';
  return { window: t.from_date ? { fromDate: t.from_date, toDate: t.to_date, state } : null, id: t.id, query: t.query, story: t.story_id, title: t.title, status: t.status, created: t.created, lastSweep: t.last_sweep, nextSweep: (t.last_sweep || T) + SWEEP_EVERY,
    sweeping: running.has(t.id), terms: termsOf(t), removed: JSON.parse(t.removed_terms || '[]'), total: all.length, last24, prev24,
    momentum: last24 > prev24 * 1.5 && last24 >= 5 ? 'accelerating' : last24 < prev24 * 0.6 ? 'slowing' : 'steady',
    counts, hours, byCategory, byPlatform, items, sweeps, gaps, types: TYPES, termKinds: TERM_KINDS };
}
