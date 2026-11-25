// A brand's dealers and stores, from what is public: the brand's own websites (their sitemaps, where dealer
// locators list every outlet in their links: /locator/rajkot/kalavad-road/shivam-bikes--Q75i0x/home), its
// connected business profiles, and, on request, Google Maps listings with their star ratings. Kept per subject
// (all scorecards of the brand share one list) and refreshed after 30 days. Used to place brand mentions that
// name a dealer, and to show dealer ratings by state, the place-level view a brand can act on.
import { db, q, now } from './db.js';
import { politeFetch } from './gate.js';
import { resolveAbout, chain } from './geo.js';
import { runActor } from './apify.js';
import { subjectKey } from './checkset.js';

db.exec(`CREATE TABLE IF NOT EXISTS brand_dealers (subject TEXT, key TEXT, name TEXT, city TEXT, state TEXT, locality TEXT, address TEXT, rating REAL, reviews INTEGER, source TEXT, url TEXT, at INTEGER, PRIMARY KEY (subject, key));`);

const FRESH = 30 * 86400e3;
const MAX_SITEMAPS = 600;            // sitemaps followed in all (two seconds apart: up to twenty minutes, in the background)
export const MAPS_PER_PLACE = 0.004; // Google Maps listing, price per place (free tier; lower on paid plans)
const DEALERISH = /\/(locator|dealers?|dealer-locator|stores?|store-locator|showrooms?|outlets?|branches|locate-us|find-a-dealer|find-a-store)\//i;
const PAGE_TAIL = /^(home|products?|reviews?|articles?|photos-and-videos|offers?|services?|contact|about|map|gallery|enquiry|book-a-test-ride)$/i;

const placeOf = (text) => {
  const a = resolveAbout(String(text || '').slice(0, 300))[0]; if (!a) return null;
  const c = chain(a.place); const st = c.find((p) => p.level === 'state')?.name || null; const city = c.find((p) => p.level === 'city')?.name || null;
  return st || city ? { state: st, city } : null;
};
const words = (slug) => decodeURIComponent(String(slug || '')).replace(/--[A-Za-z0-9]+$/, '').replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
const keyOf = (name, city) => `${String(name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${String(city || '').toLowerCase()}`;
const save = (subject, d) => q(`INSERT INTO brand_dealers(subject,key,name,city,state,locality,address,rating,reviews,source,url,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(subject,key) DO UPDATE SET rating=COALESCE(excluded.rating,rating), reviews=COALESCE(excluded.reviews,reviews), address=COALESCE(excluded.address,address), url=COALESCE(url,excluded.url), source=CASE WHEN instr(source, excluded.source) THEN source ELSE source || ', ' || excluded.source END, at=excluded.at`)
  .run(subject, keyOf(d.name, d.city || d.state), d.name, d.city || null, d.state || null, d.locality || null, d.address || null, d.rating ?? null, d.reviews ?? null, d.source, d.url || null, now());

// A dealer page link, read as city / locality / name. Segments that are places give the city and state; the
// segment carrying an id ("--Q75i0x"), or else the last non-place, non-page segment, is the dealer's name.
export function dealerFromUrl(u) {
  let path; try { path = new URL(u).pathname; } catch { return null; }
  if (!DEALERISH.test(path + '/')) return null;
  const segs = path.split('/').filter(Boolean); const i = segs.findIndex((s) => DEALERISH.test('/' + s + '/'));
  // Everything from the first page segment on (home, products, articles/<title>…) is the dealer's page, not its
  // place: an article titled "Kolkata after hours" on a Mumbai dealer's site once put 355 dealers in Kolkata.
  let rest = segs.slice(i + 1); const cut = rest.findIndex((s) => PAGE_TAIL.test(s)); if (cut >= 0) rest = rest.slice(0, cut);
  if (rest.length < 2) return null;
  const named = rest.find((s) => /--[A-Za-z0-9]{4,}$/.test(s)) || rest[rest.length - 1];
  const places = rest.filter((s) => s !== named);
  let where = null; for (const s of places) { const p = placeOf(words(s)); if (p) { where = { ...where, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) }; } }
  if (!where?.state && !where?.city) return null;
  const name = words(named).replace(/\b(llp|pvt|ltd|private|limited)\b/gi, (m) => m.toUpperCase());
  const locality = places.length > 1 ? words(places[places.length - 1]) : null;
  return name.length >= 3 ? { name, city: where.city, state: where.state, locality, url: u } : null;
}

// The brand's websites: owned sites seen in its mentions, plus any dealer, store or locator subdomain among them.
export function brandHosts(sc, slugs = []) {
  const hosts = new Set();
  // Owned sites in this or any earlier scorecard of the subject, and the story's search results on a host that
  // carries one of the brand's names (jawayezdimotorcycles.com for Jawa).
  const ids = q('SELECT id, entity, type FROM scorecards').all().filter((r) => subjectKey(r) === subjectKey(sc)).map((r) => r.id);
  for (const r of q(`SELECT DISTINCT outlet FROM score_mentions WHERE channel='owned site' AND scorecard_id IN (${ids.map(() => '?').join(',') || "''"})`).all(...ids)) { const h = String(r.outlet || '').replace(/^@/, ''); if (h) hosts.add(h); }
  if (slugs.length && sc.story_id) for (const r of q("SELECT url FROM social_items WHERE story_id=? AND platform='google'").all(sc.story_id)) {
    let h = ''; try { h = new URL(r.url).hostname.replace(/^www\./, ''); } catch { continue; }
    if (slugs.some((x) => h.replace(/[^a-z0-9]/g, '').includes(x)) && !/(wikipedia|youtube|facebook|instagram|twitter|x\.com|linkedin|reddit|quora|amazon|flipkart|bikewale|bikedekho|zigwheels|carwale|cardekho|team-bhp|google)/.test(h)) hosts.add(h);
  }
  for (const c of q("SELECT name FROM connections WHERE kind='gsc' AND status!='disconnected'").all()) { const m = String(c.name || '').match(/(?:sc-domain:|https?:\/\/)([^/\s]+)/); if (m && [...hosts].some((h) => h.endsWith(m[1].replace(/^www\./, '')))) hosts.add(m[1]); }
  // Dealer subdomains first: they carry the locator.
  return [...hosts].sort((a, b) => (/^(dealer|dealers|stores?|locator|showrooms?)\./.test(b) ? 1 : 0) - (/^(dealer|dealers|stores?|locator|showrooms?)\./.test(a) ? 1 : 0)).slice(0, 4);
}

async function fromWebsites(sc, subject, log, slugs) {
  let found = 0, sitemaps = 0;
  for (const host of brandHosts(sc, slugs)) {
    const robots = await politeFetch(`https://${host}/robots.txt`, { timeout: 10000 });
    const roots = [...new Set([...(robots.ok ? [...String(robots.text).matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]) : []), `https://${host}/sitemap.xml`])];
    const queue = [...roots]; const seen = new Set();
    while (queue.length && sitemaps < MAX_SITEMAPS) {
      const u = queue.shift(); if (seen.has(u)) continue; seen.add(u);
      const r = await politeFetch(u, { timeout: 15000, accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' }); sitemaps++;
      if (!r.ok) continue;
      const locs = [...String(r.text).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
      if (/<sitemapindex/i.test(r.text)) { queue.push(...locs.filter((x) => !seen.has(x))); continue; }
      for (const l of locs) { const d = dealerFromUrl(l); if (d) { save(subject, { ...d, source: 'website' }); found++; } }
    }
    log?.(`${host}: ${sitemaps} sitemaps read`);
  }
  return { found, sitemaps };
}

// Connected business profiles: their names usually carry the city ("Komaki Dealership - Pune").
function fromProfiles(sc, subject, ids) {
  let n = 0;
  for (const c of q(`SELECT name FROM connections WHERE kind='gbp' AND status!='disconnected'${ids?.length ? ` AND id IN (${ids.map(() => '?').join(',')})` : ''}`).all(...(ids || []))) {
    const p = placeOf(c.name); if (!p) continue; save(subject, { name: c.name, ...p, source: 'business profile' }); n++;
  }
  return n;
}

// Google Maps listings (paid, per place): the brand's showrooms and service centres across India, with ratings.
// Only listings whose name carries one of the brand's names are kept.
async function fromMaps(sc, subject, names, { max = 100 } = {}) {
  const term = `${names.slice(0, 2).join(' ')} showroom`;
  const r = await runActor('maps', { searchStringsArray: [term], locationQuery: 'India', maxCrawledPlacesPerSearch: max, language: 'en', countryCode: 'in' }, { maxItems: max, deadlineMs: 300000 });
  const re = new RegExp(`\\b(${names.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
  let kept = 0;
  for (const p of r.items || []) {
    if (!p.title || !re.test(p.title)) continue;
    const where = placeOf([p.city, p.state].filter(Boolean).join(', ')) || placeOf(p.address);
    save(subject, { name: p.title, city: where?.city || p.city || null, state: where?.state || null, locality: p.neighborhood || null, address: p.address || null, rating: p.totalScore ?? null, reviews: p.reviewsCount ?? null, source: 'Google Maps', url: p.url || null }); kept++;
  }
  return { listed: (r.items || []).length, kept, spent: r.spent ?? null };
}

export async function findDealers(sc, { names = [], slugs = [], maps = false, force = false, connections = null, log } = {}) {
  const subject = subjectKey(sc);
  const last = q('SELECT MAX(at) at FROM brand_dealers WHERE subject=?').get(subject).at || 0;
  const out = { subject, website: null, profiles: 0, maps: null, fresh: !force && now() - last < FRESH };
  if (!out.fresh) { out.profiles = fromProfiles(sc, subject, connections); out.website = await fromWebsites(sc, subject, log, slugs); }
  if (maps) out.maps = await fromMaps(sc, subject, names);
  return { ...out, summary: dealerSummary(sc) };
}

// Re-read stored website links with the current parser (after a parser fix): rows that now read differently are
// replaced, and duplicates merge on their key. No pages are fetched.
export function reparseDealers() {
  const rows = q("SELECT * FROM brand_dealers WHERE source LIKE '%website%' AND url IS NOT NULL").all(); let changed = 0;
  for (const r of rows) {
    const d = dealerFromUrl(r.url); const k = d ? keyOf(d.name, d.city || d.state) : null;
    if (k === r.key) continue;
    q('DELETE FROM brand_dealers WHERE subject=? AND key=?').run(r.subject, r.key); changed++;
    if (d) save(r.subject, { ...d, source: 'website' });
  }
  return changed;
}
try { reparseDealers(); } catch { /* the table is new */ }

export function dealersOf(sc) { return q('SELECT * FROM brand_dealers WHERE subject=?').all(subjectKey(sc)); }

// For placing mentions: dealer names of two words or more and eight letters or more (a bare "Sai Motors" is
// too common to trust), with their city and state.
export function dealerGazetteer(sc) {
  return dealersOf(sc).filter((d) => d.state && d.name.split(/\s+/).length >= 2 && d.name.replace(/\s/g, '').length >= 8)
    .map((d) => ({ key: d.name.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim(), state: d.state, city: d.city }));
}

export function dealerSummary(sc) {
  const all = dealersOf(sc); if (!all.length) return null;
  const by = new Map();
  for (const d of all) { const k = d.state || 'Unknown'; const g = by.get(k) || { state: k, n: 0, rated: 0, sum: 0, reviews: 0, low: 0 }; g.n++; if (d.rating != null && d.reviews) { g.rated++; g.sum += d.rating * d.reviews; g.reviews += d.reviews; if (d.rating < 4 && d.reviews >= 20) g.low++; } by.set(k, g); }
  const rated = all.filter((d) => d.rating != null && d.reviews);
  return {
    n: all.length, at: Math.max(...all.map((d) => d.at)), sources: [...new Set(all.flatMap((d) => d.source.split(', ')))],
    cities: new Set(all.map((d) => d.city).filter(Boolean)).size,
    byState: [...by.values()].map((g) => ({ state: g.state, dealers: g.n, rated: g.rated, rating: g.reviews ? +(g.sum / g.reviews).toFixed(2) : null, reviews: g.reviews, lowRated: g.low })).sort((a, b) => b.dealers - a.dealers),
    lowest: rated.filter((d) => d.reviews >= 20).sort((a, b) => a.rating - b.rating).slice(0, 8).map((d) => ({ name: d.name, city: d.city, state: d.state, rating: d.rating, reviews: d.reviews, url: d.url })),
    mapsCost: MAPS_PER_PLACE,
  };
}
