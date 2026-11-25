// UNDERSTAND THE USER'S GEOGRAPHY: "South India", "GCC", "Bangalore & Pune",
// "metro cities", "UAE except Dubai", "Texas and California" → the exact
// countries and states / cities the app searches and gates on.
//   1. known region groups (GCC, MENA, DACH, South India, US West Coast …);
//   2. every phrase matched against the place data (countries, every state and
//      every city of 15k+ people, old names included);
//   3. what is left goes to Claude, and its answer is validated the same way —
//      a place that does not exist in the data is reported, never invented.
const G = require('./geo');
const R = require('./regions');
const llm = require('./llm');
const models = require('./models');
const C = require('./connectors');

const GROUPS = {
  gcc: { countries: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman'] },
  'gulf': { countries: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman'] },
  mena: { countries: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman', 'Egypt'] },
  'middle east': { countries: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman'] },
  dach: { countries: ['Germany'] }, nordics: { countries: ['Sweden'] }, anz: { countries: ['Australia', 'New Zealand'] },
  sea: { countries: ['Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Philippines', 'Vietnam'] }, 'south east asia': { countries: ['Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Philippines', 'Vietnam'] }, 'southeast asia': { countries: ['Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Philippines', 'Vietnam'] },
  latam: { countries: ['Brazil', 'Mexico', 'Argentina', 'Colombia', 'Chile'] }, 'latin america': { countries: ['Brazil', 'Mexico', 'Argentina', 'Colombia', 'Chile'] },
  'north america': { countries: ['United States', 'Canada'] }, 'south asia': { countries: ['India', 'Pakistan', 'Bangladesh', 'Sri Lanka'] },
  'south india': { country: 'India', places: ['Karnataka', 'Kerala', 'Tamil Nadu', 'Andhra Pradesh', 'Telangana'] },
  'north india': { country: 'India', places: ['Delhi', 'Punjab', 'Haryana', 'Uttar Pradesh', 'Himachal Pradesh', 'Uttarakhand', 'Rajasthan', 'Chandigarh', 'Jammu and Kashmir'] },
  'west india': { country: 'India', places: ['Maharashtra', 'Gujarat', 'Goa'] }, 'east india': { country: 'India', places: ['West Bengal', 'Odisha', 'Bihar', 'Jharkhand'] },
  'northeast india': { country: 'India', places: ['Assam', 'Meghalaya', 'Manipur', 'Mizoram', 'Nagaland', 'Tripura', 'Arunachal Pradesh', 'Sikkim'] },
  'metro cities': { country: 'India', places: ['Delhi', 'Mumbai', 'Bengaluru', 'Chennai', 'Kolkata', 'Hyderabad'] }, metros: { country: 'India', places: ['Delhi', 'Mumbai', 'Bengaluru', 'Chennai', 'Kolkata', 'Hyderabad'] },
  'tier 1 cities': { country: 'India', places: ['Delhi', 'Mumbai', 'Bengaluru', 'Chennai', 'Kolkata', 'Hyderabad', 'Pune', 'Ahmedabad'] },
  'west coast': { country: 'United States', places: ['California', 'Oregon', 'Washington'] }, 'east coast': { country: 'United States', places: ['New York', 'New Jersey', 'Massachusetts', 'Pennsylvania', 'Florida', 'Georgia', 'Maryland', 'Virginia'] },
  'northern emirates': { country: 'United Arab Emirates', places: ['Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'] }
};

function addPlace(out, country, place, notes) {
  const r = R.resolve(country, place);
  if (!r) { notes.push(`"${place}" was not found in ${country}`); return false; }
  out.regions[country] = out.regions[country] || [];
  if (!out.regions[country].some(x => x.name === r.name)) out.regions[country].push({ name: r.name, kind: r.kind, state: r.state });
  if (!out.geos.includes(country)) out.geos.push(country);
  return true;
}

/* A phrase → known place, searching the given countries first, then every market. */
function matchPhrase(ph, out, notes, prefer) {
  const k = ph.toLowerCase().trim();
  if (GROUPS[k]) { const g = GROUPS[k]; if (g.countries) for (const c of g.countries) { if (!out.geos.includes(c)) out.geos.push(c); } else for (const pl of g.places) addPlace(out, g.country, pl, notes); out.groups.push(ph); return true; }
  const m = G.market(k);
  if (m && (m.name.toLowerCase() === k || m.iso2 === k || m.alias.includes(k) && !R.resolve(m.name, k))) { if (!out.geos.includes(m.name)) out.geos.push(m.name); return true; }
  const order = [...new Set([...prefer, ...out.geos, ...G.MARKETS.map(x => x.name)])];
  const hits = order.map(c => ({ c, r: R.resolve(c, k) })).filter(x => x.r);
  if (!hits.length) return false;
  // Prefer a country already in the brief; otherwise the biggest-city match is the usual meaning ("Dubai", "Bangalore").
  const pick = hits.find(h => prefer.includes(h.c) || out.geos.includes(h.c)) || hits[0];
  addPlace(out, pick.c, k, notes);
  if (hits.length > 1 && !prefer.includes(pick.c)) notes.push(`"${ph}" read as ${pick.r.name}, ${pick.c} (also exists in ${hits.filter(h => h !== pick).slice(0, 2).map(h => h.c).join(', ')})`);
  return true;
}

async function parse(text, { prefer = [] } = {}) {
  const out = { geos: [], regions: {}, groups: [], unresolved: [], excluded: [], notes: [], model: null };
  const t = String(text || '').trim();
  if (!t) return out;
  // "except / excluding / not X" → excluded places
  const [incl, excl] = t.split(/\b(?:except|excluding|but not|other than|without)\b/i);
  const phrases = incl.split(/[,;\n/&+|]|\band\b|\bplus\b/i).map(x => x.replace(/^\s*(in|the|across|all of|all|cities of|state of)\s+/i, '').replace(/\b(region|area)\b/i, '').trim()).filter(x => x.length >= 2);
  for (const ph of phrases) if (!matchPhrase(ph, out, out.notes, prefer)) out.unresolved.push(ph);
  if (excl) for (const ph of excl.split(/[,;&/]|\band\b/i).map(x => x.trim()).filter(Boolean)) out.excluded.push(ph);
  // Anything not understood (or exclusions): Claude interprets, the data validates.
  if ((out.unresolved.length || out.excluded.length) && (C.available().anthropic || C.available().openrouter)) {
    try {
      const r = await llm.runAgent('importer', models.assignment().importer, 'You turn a marketer\'s description of a target geography into exact countries and states/provinces/cities. Use official names. JSON only.',
        `Description: """${t}"""\nAlready understood: ${JSON.stringify({ countries: out.geos, places: out.regions })}\nNot yet understood: ${JSON.stringify(out.unresolved)}\nExclusions: ${JSON.stringify(out.excluded)}\n\nReturn {"places":[{"country":"","place":"state / province / emirate / city as asked, or empty for the whole country","state":"the state / province it lies in"}],"exclude":[{"country":"","place":""}],"note":"how you read it, one line"}`,
        { maxTokens: 1500, timeoutMs: 60000 });
      out.model = r.model;
      const d = r.data || {};
      const still = [];
      for (const x of d.places || []) { const m = G.market(x.country); if (!m) { still.push(x.country); continue; } if (!x.place) { if (!out.geos.includes(m.name)) out.geos.push(m.name); } else if (!addPlace(out, m.name, x.place, [])) { if (x.state && addPlace(out, m.name, x.state, out.notes)) out.notes.push(`"${x.place}" is not in the city list (towns under 15,000 people / districts) — searching all of ${x.state}`); else still.push(x.place); } }
      // exclusions: drop excluded places; a whole-country brief with an excluded state becomes "every other state"
      for (const x of d.exclude || []) {
        const m = G.market(x.country); if (!m || !x.place) continue; const r0 = R.resolve(m.name, x.place); if (!r0) continue;
        const list = out.regions[m.name] || [];
        if (list.length) out.regions[m.name] = list.filter(p => p.state !== r0.state && p.name !== r0.name);
        else { out.regions[m.name] = R.list(m.name).states.filter(s => s.name !== r0.state).map(s => ({ name: s.name, kind: 'state', state: s.name })); }
        out.notes.push(`excluding ${r0.name}`);
      }
      if (d.note) out.notes.push(String(d.note).slice(0, 200));
      out.unresolved = still;
    } catch (e) { out.notes.push(`interpreter unavailable: ${e.message.slice(0, 80)}`); }
  }
  for (const g of Object.keys(out.regions)) if (!out.regions[g].length) delete out.regions[g];
  return out;
}

module.exports = { parse, GROUPS };
