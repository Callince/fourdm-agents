// States / provinces / emirates / regions and the cities inside them, for every
// country (GeoNames open data, CC BY 4.0 — built by geo/build.py into
// geo/regions/<ISO2>.json: admin-1 regions + every city of 15,000+ people with
// its region, population and ASCII aliases such as Bombay → Mumbai).
//
//   resolve()  "Maharashtra" / "MH" / "Bombay" / "Mumbai" → {state, city?}
//   detect()   where a creator is, WITHIN the country: post locations count
//              most, then the bio, then captions; city names in free text only
//              count for big cities with unambiguous names (no "Mobile",
//              "Reading", "Nice"…), and every hit is written as evidence.
const fs = require('fs');
const path = require('path');
const G = require('./geo');

const DIR = path.join(__dirname, '..', 'geo', 'regions');
const memo = new Map();
// Common words that are also city names somewhere: never matched in free text.
const AMBIGUOUS = new Set(['mobile', 'reading', 'nice', 'orange', 'split', 'bath', 'march', 'florence', 'victoria', 'aurora', 'phoenix', 'eugene', 'independence', 'liberty', 'lincoln', 'jackson', 'franklin', 'lafayette', 'salem', 'columbia', 'paradise', 'spring', 'deal', 'hope', 'ely', 'wells', 'derby', 'brighton', 'surprise', 'enterprise', 'pride', 'goodyear', 'sale', 'leeds', 'york', 'ajax', 'bray', 'mons', 'tours', 'nancy', 'mandi', 'amla', 'una', 'sur', 'bar', 'kota', 'bali', 'mau', 'gaya', 'puri', 'raja', 'rani', 'durg', 'deoria', 'mira', 'chandan', 'santos', 'marina', 'eden', 'troy', 'sparta', 'athens', 'rome', 'paris', 'london', 'cairo', 'delhi']);
const NOT_AMBIG_IN = { in: new Set(['delhi']), gb: new Set(['london', 'leeds', 'york', 'brighton', 'derby', 'bath', 'reading']), fr: new Set(['paris', 'nice', 'tours', 'nancy']), it: new Set(['rome']), eg: new Set(['cairo']), gr: new Set(['athens']) };

function load(iso2) {
  const k = String(iso2 || '').toUpperCase();
  if (!k) return null;
  if (memo.has(k)) return memo.get(k);
  let d = null;
  try {
    d = JSON.parse(fs.readFileSync(path.join(DIR, `${k}.json`), 'utf8'));
    d.byCode = new Map(d.regions.map(r => [r.code, r]));
    d.names = new Map();
    for (const r of d.regions) for (const n of [r.name, ...(r.alt || [])]) d.names.set(n.toLowerCase(), r);
  } catch { d = null; }
  memo.set(k, d);
  return d;
}
const countryOf = geo => { const m = G.market(geo); return m ? m : null; };

/* Everything the wizard offers for a country: states, then their main cities. */
function list(country) {
  const m = countryOf(country); const d = m && load(m.iso2);
  if (!d) return { country: m ? m.name : country, states: [], cities: [] };
  return { country: m.name, states: d.regions.map(r => ({ name: r.name, cities: r.cities.slice(0, 6) })),
    cities: Object.values(d.cities).filter(c => c[1] >= 300000).sort((a, b) => b[1] - a[1]).filter((c, i, a) => a.findIndex(x => x[2] === c[2]) === i).slice(0, 150).map(c => ({ name: c[2], state: (d.byCode.get(c[0]) || {}).name })) };
}

/* A typed place → the state it is in (and the city if it was a city). */
function resolve(country, place) {
  const m = countryOf(country); const d = m && load(m.iso2);
  const s = String(place || '').trim(); const low = s.toLowerCase();
  if (!d || !s) return null;
  const st = d.names.get(low) || d.regions.find(r => r.code.toLowerCase() === low) || d.regions.find(r => r.name.toLowerCase().replace(/^(state|province|emirate|region) of /, '') === low);
  if (st) return { kind: 'state', state: st.name, name: st.name, cities: st.cities.slice(0, 4) };
  const c = d.cities[low];
  if (c) { const r = d.byCode.get(c[0]); return { kind: 'city', state: r ? r.name : null, name: c[2], cities: [c[2]] }; }
  return null;
}

/* Which state(s) a creator shows evidence for, inside one country. */
function detect(country, { locations = [], bio = '', captions = [], explicit = null } = {}) {
  const m = countryOf(country); const d = m && load(m.iso2);
  if (!d) return { state: null, city: null, score: 0, evidence: [], ranked: [] };
  const tally = new Map();
  // captions are the weakest evidence: at most 2.4 per state however many posts mention it
  const hit = (code, w, why, city) => { const t = tally.get(code) || { code, w: 0, cap: 0, why: [], city: null }; if (/^caption/.test(why)) { const add = Math.min(w, 2.4 - t.cap); if (add <= 0) return; t.cap += add; w = add; } t.w += w; if (t.why.length < 4 && !t.why.includes(why)) t.why.push(why); if (city && !t.city) t.city = city; tally.set(code, t); };
  const allowed = k => !AMBIGUOUS.has(k) || (NOT_AMBIG_IN[m.iso2] && NOT_AMBIG_IN[m.iso2].has(k));
  // free text: state names anywhere (word-bounded); cities ≥ 200k people with unambiguous names
  const scanText = (text, wState, wCity, label) => {
    const t = ` ${String(text || '').toLowerCase().replace(/[#@_]/g, ' ').replace(/[^\p{L}\p{N}' -]+/gu, ' ').replace(/\s+/g, ' ')} `;
    if (t.trim().length < 3) return;
    for (const [n, r] of d.names) if (n.length >= 4 && allowed(n) && t.includes(` ${n} `)) hit(r.code, wState, `${label} mentions ${r.name}`);
    if (!d.big) d.big = Object.entries(d.cities).filter(([n, c]) => c[1] >= 200000 && n.length >= 4 && allowed(n));
    for (const [n, c] of d.big) if (t.includes(` ${n} `)) hit(c[0], wCity, `${label} mentions ${c[2]}`, c[2]);
  };
  if (explicit) { const r = resolve(m.name, explicit); if (r) { const code = (d.regions.find(x => x.name === r.state) || {}).code; if (code) hit(code, 6, `profile says ${explicit}`, r.kind === 'city' ? r.name : null); } }
  // post locations are place names already: any city or state counts
  for (const loc of locations.filter(Boolean)) {
    const parts = String(loc).split(/[,·|/-]/).map(x => x.trim().toLowerCase()).filter(Boolean);
    let done = false;
    for (const p of parts) {
      const r = d.names.get(p); if (r) { hit(r.code, 2.5, `post located in ${r.name}`); done = true; break; }
      const c = d.cities[p]; if (c) { hit(c[0], 2.5, `post located in ${c[2]}`, c[2]); done = true; break; }
    }
    if (!done) scanText(loc, 2, 2, 'post location');
  }
  scanText(bio, 3, 3, 'bio');
  let capHits = 0;
  for (const cap of captions.slice(0, 15)) { const before = [...tally.values()].reduce((a, x) => a + x.w, 0); scanText(cap, 0.6, 0.6, 'caption'); if ([...tally.values()].reduce((a, x) => a + x.w, 0) > before) capHits++; }
  const ranked = [...tally.values()].sort((a, b) => b.w - a.w).map(t => ({ state: (d.byCode.get(t.code) || {}).name, city: t.city, weight: Math.round(t.w * 10) / 10, evidence: t.why }));
  const top = ranked[0];
  const clear = top && top.weight >= 2.5 && (!ranked[1] || top.weight >= ranked[1].weight * 1.6);
  return { state: clear ? top.state : null, city: clear ? top.city : null, score: top ? top.weight : 0, evidence: top ? top.evidence : [], ranked: ranked.slice(0, 3) };
}

/* Places to search in: each chosen state with its biggest cities, or the chosen city. */
// Renamed cities whose OLD name creators still use in hashtags and bios.
const OLD_NAMES = { Bengaluru: 'Bangalore', Gurugram: 'Gurgaon', Mysuru: 'Mysore', Hubballi: 'Hubli', Mangaluru: 'Mangalore', Belagavi: 'Belgaum', Kochi: 'Cochin',
  Thiruvananthapuram: 'Trivandrum', Kozhikode: 'Calicut', Puducherry: 'Pondicherry', Vadodara: 'Baroda', Prayagraj: 'Allahabad', Kolkata: 'Calcutta', Chennai: 'Madras',
  Mumbai: 'Bombay', Pune: 'Poona', Visakhapatnam: 'Vizag', 'Ho Chi Minh City': 'Saigon', Yangon: 'Rangoon', Beijing: 'Peking', Kyiv: 'Kiev', Chattogram: 'Chittagong' };
const aliasOf = (d, name) => OLD_NAMES[name] || null;
function searchPlaces(country, chosen = []) {
  const m = countryOf(country); const d = m && load(m.iso2);
  const out = [];
  for (const c of chosen) {
    const r = resolve(country, c.name || c);
    if (!r) continue;
    const withAlias = names => names.flatMap(n => { const a = d && aliasOf(d, n); return a ? [n, a] : [n]; });
    if (r.kind === 'state') out.push({ label: r.name, state: r.name, places: [...new Set([r.name, ...withAlias(r.cities.slice(0, 3))])] });
    else out.push({ label: r.name, state: r.state, places: withAlias([r.name]) });
  }
  return out;
}

module.exports = { load, list, resolve, detect, searchPlaces };
