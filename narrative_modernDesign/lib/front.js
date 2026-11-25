// Today (front page) and the Narrative desk: trending detection over the
// continuously ingested index, and momentum for tracked narratives.
import { q, now } from './db.js';
import { sourceForHost, categoryFor, CATEGORIES } from './sources.js';
import { matcher, ftsQueryFor } from './watch.js';
import { keyset, jaccard } from './text.js';
import { resolveAbout, placeName, chain, PLACES } from './geo.js';
import { ingestState } from './ingest.js';

let cache = { at: 0, data: null };

// Where an outlet publishes for: its own state (or states), "National" for the national press,
// "International" for foreign desks. A regional desk of a foreign broadcaster (BBC Tamil) counts
// for the region it writes for. This is where a story is being picked up, not where it happens.
// Each part of the region is resolved through the gazetteer, so a city desk counts for its state.
const PLACE_BY_NAME = new Map(); for (const p of PLACES.values()) if (!PLACE_BY_NAME.has(p.name.toLowerCase()) || p.level === 'state') PLACE_BY_NAME.set(p.name.toLowerCase(), p);
const REGION_FIX = { 'south india': 'South India', 'south india (digital)': 'South India', 'north-east india': 'North-east India', 'hindi belt': 'Hindi belt', uae: 'UAE' };
const marketCache = new Map();
export function marketsOf(src) {
  const r = (src?.region || '').trim(); if (!r) return [];
  if (marketCache.has(r)) return marketCache.get(r);
  let out;
  if (/^global/i.test(r)) out = ['International'];
  else if (REGION_FIX[r.toLowerCase()]) out = [REGION_FIX[r.toLowerCase()]];
  else out = [...new Set(r.split(/\s*,\s*/).map((part) => {
    const p = PLACE_BY_NAME.get(part.toLowerCase());
    if (!p) return 'National';                                   // national, topic and trade desks
    if (p.level === 'country') return p.country === 'IN' ? 'National' : p.name;
    return p.level === 'state' ? p.name : PLACES.get('S:' + p.state)?.name || p.name;
  }))];
  marketCache.set(r, out); return out;
}
const momentumOf = (last6, prev6) => (last6 > prev6 * 1.5 && last6 >= 2 ? 'accelerating' : last6 < prev6 * 0.6 ? 'slowing' : 'steady');
const keyOf = (title) => { let h = 0; for (const ch of title) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h.toString(36); };

function buildFront(hours) {
  const docs = q('SELECT id,url,host,title,summary,published,wire_credit FROM documents WHERE published > ? AND published < ? ORDER BY published DESC LIMIT 4000').all(now() - hours * 3600e3, now() + 3600e3);
  const clusters = [];
  for (const d of docs) {
    const k = keyset(d.title);
    if (k.size < 3) continue;
    let best = null, bs = 0;
    for (const c of clusters) { const s = jaccard(k, c.keys); if (s > bs) { bs = s; best = c; } }
    if (best && bs >= 0.3 && [...k].filter((x) => best.keys.has(x)).length >= 2) { best.docs.push(d); for (const x of k) best.counts.set(x, (best.counts.get(x) || 0) + 1); }
    else clusters.push({ keys: k, counts: new Map([...k].map((x) => [x, 1])), docs: [d] });
  }
  const t = now();
  const owner = (d) => (d.wire_credit ? 'wire:' + d.wire_credit : sourceForHost(d.host)?.owner || d.host);
  const all = clusters.map((c) => {
    const owners = new Set(c.docs.map(owner));
    const outlets = [...new Set(c.docs.map((d) => sourceForHost(d.host)?.name || d.host))];
    const last6 = c.docs.filter((d) => d.published > t - 6 * 3600e3).length, prev6 = c.docs.filter((d) => d.published <= t - 6 * 3600e3 && d.published > t - 12 * 3600e3).length;
    const lead = [...c.docs].sort((a, b) => a.title.length - b.title.length).find((d) => d.title.length > 35) || c.docs[0];
    const placeVotes = new Map();
    for (const d of c.docs.slice(0, 12)) for (const p of resolveAbout(d.title + '. ' + (d.summary || '').slice(0, 300))) placeVotes.set(p.place, (placeVotes.get(p.place) || 0) + 1);
    const places = [...placeVotes].filter(([, n]) => n >= Math.max(2, c.docs.length * 0.3)).sort((a, b) => b[1] - a[1]).map(([place]) => place);
    // "About" for the filter: the places named, with the states and countries they sit in.
    const about = [...new Set(places.flatMap((id) => chain(id).filter((p) => p.level !== 'pincode').map((p) => p.name)))];
    // Pick-up by market, in the order each market first carried it.
    const mk = new Map();
    for (const d of c.docs) for (const m of marketsOf(sourceForHost(d.host))) {
      if (!mk.has(m)) mk.set(m, { name: m, docs: [], owners: new Set(), outlets: new Set() });
      const x = mk.get(m); x.docs.push(d); x.owners.add(owner(d)); x.outlets.add(sourceForHost(d.host)?.name || d.host);
    }
    const spread = [...mk.values()].map((x) => {
      const l6 = x.docs.filter((d) => d.published > t - 6 * 3600e3).length, p6 = x.docs.filter((d) => d.published <= t - 6 * 3600e3 && d.published > t - 12 * 3600e3).length;
      return { name: x.name, n: x.docs.length, independent: x.owners.size, outlets: [...x.outlets].slice(0, 5), outletCount: x.outlets.size,
        first: Math.min(...x.docs.map((d) => d.published)), latest: Math.max(...x.docs.map((d) => d.published)), last6: l6, prev6: p6, momentum: momentumOf(l6, p6) };
    }).sort((a, b) => a.first - b.first);
    const title = lead.title.replace(/\s+[|–-]\s+[^|–-]{2,40}$/, '');
    return { key: keyOf(title), title, summary: (c.docs.find((d) => d.summary?.length > 60)?.summary || '').slice(0, 280), docs: c.docs.length, independent: owners.size, outlets: outlets.slice(0, 6), outletCount: outlets.length,
      latest: Math.max(...c.docs.map((d) => d.published)), first: Math.min(...c.docs.map((d) => d.published)), momentum: momentumOf(last6, prev6),
      unfolding: c.docs.some((d) => d.published > t - 3 * 3600e3), place: places[0] ? placeName(places[0]) : null, about, spread,
      score: owners.size * 2 + Math.log2(1 + c.docs.length) + (last6 ? 1 : 0), _docs: c.docs };
  }).filter((c) => c.independent >= 2).sort((a, b) => b.score - a.score).slice(0, 160);
  // The geographies a reader can filter by: where stories are picked up, and where they happen.
  const tally = (pick) => { const m = new Map(); for (const s of all) for (const [name, n] of pick(s)) { const x = m.get(name) || { name, stories: 0, reports: 0 }; x.stories++; x.reports += n; m.set(name, x); } return [...m.values()].filter((x) => x.stories >= 1).sort((a, b) => b.stories - a.stories || b.reports - a.reports); };
  const geos = { in: tally((s) => s.spread.map((x) => [x.name, x.n])), about: tally((s) => s.about.map((a) => [a, s.docs])).filter((x) => x.name !== 'India' || x.stories >= 2).slice(0, 40) };
  return { t, hours, all, geos };
}

const strip = ({ _docs, ...s }) => s;
// geo: 'in:<market>' (picked up by outlets publishing there) or 'about:<place>' (happening there).
export function frontPage({ hours = 36, geo = '' } = {}) {
  if (!(cache.data && cache.data.all.length && now() - cache.at < 120e3 && ingestState.lastCycle < cache.at)) cache = { at: now(), data: buildFront(hours) };
  const F = cache.data; const t = F.t;
  const [axis, ...rest] = String(geo || '').split(':'); const name = rest.join(':');
  const g = (axis === 'in' || axis === 'about') && name ? { axis, name } : null;
  let ranked = F.all;
  if (g) {
    ranked = F.all.map((s) => {
      if (g.axis === 'about') return s.about.includes(g.name) ? { ...s, here: null } : null;
      const h = s.spread.find((x) => x.name === g.name); if (!h) return null;
      const origin = s.spread[0];
      // Ranked by how strongly this market carries it, not by the national picture.
      return { ...s, here: { ...h, order: s.spread.indexOf(h) + 1, of: s.spread.length, origin: origin.name, lag: h.first - s.first }, score: h.independent * 2 + Math.log2(1 + h.n) + (h.last6 ? 1 : 0) + s.independent * 0.25 };
    }).filter(Boolean).sort((a, b) => b.score - a.score);
  }
  const stories = ranked.slice(0, 14);
  const places = {};
  for (const c of stories) if (c.place) places[c.place] = (places[c.place] || 0) + c.independent;
  // Reports per two hours for the stories on view, from outlets in the chosen market (or all outlets).
  const step = 2 * 3600e3, start = Math.floor((t - F.hours * 3600e3) / step) * step;
  const top = stories.slice(0, 4);
  const pulse = Array.from({ length: Math.ceil((t - start) / step) }, (_, i) => ({ t: start + i * step, by: Object.fromEntries([...top.map((s) => [s.key, 0]), ['other', 0]]) }));
  const inMarket = (d) => !g || g.axis !== 'in' || marketsOf(sourceForHost(d.host)).includes(g.name);
  for (const s of stories) for (const d of s._docs) {
    if (!inMarket(d)) continue; const i = Math.floor((d.published - start) / step); if (i < 0 || i >= pulse.length) continue;
    pulse[i].by[top.includes(s) ? s.key : 'other']++;
  }
  // The markets that carry the stories on view, for the spread grid's columns.
  const mcount = new Map(); for (const s of stories) for (const x of s.spread) mcount.set(x.name, (mcount.get(x.name) || 0) + x.n);
  return { generated: t, geo: g, matched: ranked.length, total: F.all.length, stories: stories.map(strip), geos: F.geos,
    markets: [...mcount].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 9), pulse: { keys: [...top.map((s) => s.key), 'other'], names: Object.fromEntries([...top.map((s) => [s.key, s.title]), ['other', 'Other stories']]), buckets: pulse },
    places: Object.entries(places).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, n]) => ({ name, n })),
    indexed: q('SELECT COUNT(*) n FROM documents').get().n, last24: q('SELECT COUNT(*) n FROM documents WHERE published > ?').get(t - 86400e3).n };
}
export const invalidateFront = () => { cache.at = 0; };

// The stories the user asked for, grouped by question: asking again, or
// rebuilding, adds a build to the same group rather than a new entry.
const norm = (x) => (x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Relevant reports that arrived after a searched story was built: the news
// starting to be picked up. Matched on the story's terms (and its desk terms
// when it is tracked), published since the build, not already in the story.
const CATN = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.name]));
const pickedCache = new Map();
function pickedUp(r) {
  const hit = pickedCache.get(r.id); if (hit && now() - hit.at < 120e3 && hit.refreshed === r.refreshed) return hit.v;
  const v = pickedUpNow(r); pickedCache.set(r.id, { at: now(), refreshed: r.refreshed, v }); return v;
}
function pickedUpNow(r) {
  const plan = JSON.parse(r.plan || '{}'); const since = r.refreshed || r.created; if (!since) return null;
  const tracked = q('SELECT terms FROM tracked WHERE story_id=?').get(r.id);
  const terms = tracked?.terms ? JSON.parse(tracked.terms) : [...(plan.entities || []).map((t) => ({ term: t, kind: 'entity' })), ...(plan.keywords || []).map((t) => ({ term: t, kind: 'keyword' })), ...(plan.indic || []).map((t) => ({ term: t, kind: 'native' })), ...(plan.hashtags || []).map((t) => ({ term: '#' + t.replace(/^#/, ''), kind: 'hashtag' }))];
  const fts = ftsQueryFor(terms); if (!fts) return null;
  // Where the story names people or organisations, a new report must mention one of them.
  const ents = new Set(terms.filter((t) => ['entity', 'brand', 'native'].includes(t.kind)).map((t) => t.term));
  const m0 = matcher(terms); const match = (text) => { const m = m0(text); return m && (!ents.size || m.matched.some((x) => ents.has(x))) ? m : null; };
  const have = new Set(q('SELECT document_id FROM story_documents WHERE story_id=?').all(r.id).map((x) => x.document_id));
  const docs = q(`SELECT d.id, d.url, d.host, d.title, d.summary, d.published, d.source_id FROM documents_fts JOIN documents d ON d.id = documents_fts.rowid
    WHERE documents_fts MATCH ? AND d.published > ? AND d.published <= ? ORDER BY d.published DESC LIMIT 400`).all(fts, since - 2 * 3600e3, now() + 3600e3)
    .filter((d) => !have.has(d.id) && match(`${d.title}. ${d.summary || ''}`));
  const seen = new Set(); const uniq = docs.filter((d) => { const k = d.title.toLowerCase().slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; });
  const outlets = new Set(uniq.map((d) => sourceForHost(d.host)?.name || d.host));
  const t = now(); const last6 = uniq.filter((d) => d.published > t - 6 * 3600e3).length;
  return { count: uniq.length, outlets: outlets.size, last6, since,
    items: uniq.slice(0, 4).map((d) => ({ title: d.title, url: d.url, outlet: sourceForHost(d.host)?.name || d.host.replace(/^www\./, ''), category: CATN[categoryFor(d)] || null, published: d.published })) };
}

export function yourStories({ limit = 24 } = {}) {
  const rows = q('SELECT id, question, title, status, created, refreshed, tier, data, plan FROM stories ORDER BY COALESCE(refreshed, created) DESC LIMIT 400').all();
  const groups = new Map();
  for (const r of rows) { const k = norm(r.question); if (!k) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const all = [...groups.values()].map((builds) => {
    // Show a build in progress, else the newest finished one, else the newest attempt.
    const r = builds.find((b) => b.status === 'building') || builds.find((b) => b.status === 'ready') || builds[0];
    const d = JSON.parse(r.data || '{}');
    const place = q("SELECT place_id FROM item_geo WHERE story_id=? AND axis='about' GROUP BY place_id ORDER BY COUNT(*) DESC LIMIT 1").get(r.id);
    return { question: r.question, id: r.id, title: r.title, status: r.status, when: builds[0].refreshed || builds[0].created, tier: r.tier, builds: builds.length,
      documents: d.counters?.documents || 0, claims: d.counters?.claims || 0, sites: d.crawl?.sites || d.counters?.sites || 0, posts: d.social?.n || 0,
      categories: (d.crawl?.categories || []).filter((c) => (c.ok || 0) + (c.cached || 0) > 0).length, place: place ? placeName(place.place_id) : null,
      tracked: !!q('SELECT 1 FROM tracked WHERE story_id=?').get(r.id), picked: r.status === 'ready' ? pickedUp(r) : null };
  });
  return { total: all.length, building: all.filter((g) => g.status === 'building').length, groups: all.slice(0, limit) };
}

export function deskView() {
  const tracked = q('SELECT t.*, s.title, s.data, s.refreshed, s.status FROM tracked t LEFT JOIN stories s ON s.id=t.story_id ORDER BY t.created DESC').all();
  const t = now();
  return tracked.map((r) => {
    const data = JSON.parse(r.data || '{}');
    const docs = r.story_id ? q('SELECT d.published, d.host FROM story_documents sd JOIN documents d ON d.id=sd.document_id WHERE sd.story_id=?').all(r.story_id) : [];
    const last6 = docs.filter((d) => d.published > t - 6 * 3600e3).length, prev6 = docs.filter((d) => d.published <= t - 6 * 3600e3 && d.published > t - 12 * 3600e3).length;
    const outlets = {}; for (const d of docs) { const n = sourceForHost(d.host)?.name || d.host; outlets[n] = (outlets[n] || 0) + 1; }
    const place = q("SELECT place_id, COUNT(*) n FROM item_geo WHERE story_id=? AND axis='about' GROUP BY place_id ORDER BY n DESC LIMIT 1").get(r.story_id || '');
    const sa = data.social || {};
    const wstate = r.start_at && t < r.start_at ? 'scheduled' : r.end_at && t > r.end_at ? 'ended' : 'tracking';
    return { window: r.from_date ? { fromDate: r.from_date, toDate: r.to_date, state: wstate } : null, id: r.id, query: r.query, label: r.label, story: r.story_id, title: r.title, status: r.status, refreshed: r.refreshed,
      momentum: last6 > prev6 * 1.5 && last6 >= 2 ? 'accelerating' : last6 < prev6 * 0.6 ? 'slowing' : 'steady', last6, prev6,
      mood: sa.n ? sa.mood : null, socialN: sa.n || 0, place: place ? placeName(place.place_id) : null,
      respond: Object.entries(outlets).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => ({ name, n })),
      alert: last6 >= 3 && last6 > prev6 * 2 ? `Coverage is accelerating: ${last6} reports in the last 6 hours against ${prev6} before.` : null,
      coverage: data.coverage?.summary || null };
  });
}
