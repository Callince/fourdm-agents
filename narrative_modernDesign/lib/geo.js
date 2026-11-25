// Geo intelligence (spec 6.9, 7.11). A compact built-in gazetteer: all Indian
// states and union territories, ~170 Indian cities with their districts, major
// world countries and cities, alternate and historical names, and pincode
// roll-up by postal circle. "About" (where the story happens) and "From" (where
// the talkers appear to be) are kept apart everywhere.
import { q } from './db.js';

export const MIN_CELL = 50;
export const DISTRICT_DISCLAIMER = (n, N) =>
  `District-level audience data is weak. Only a small share of posts can be placed in a district, mostly through local channels, groups and place names. Read it together with the city view before drawing conclusions. Based on ${n} of ${N} posts (${N ? ((100 * n) / N).toFixed(1) : 0}%) placed in this district.`;

const STATES = [
  ['AP', 'Andhra Pradesh', ['andhra'], 'te'], ['AR', 'Arunachal Pradesh', [], 'en'], ['AS', 'Assam', [], 'as'], ['BR', 'Bihar', [], 'hi'],
  ['CG', 'Chhattisgarh', ['chattisgarh'], 'hi'], ['GA', 'Goa', [], 'en'], ['GJ', 'Gujarat', [], 'gu'], ['HR', 'Haryana', [], 'hi'],
  ['HP', 'Himachal Pradesh', ['himachal'], 'hi'], ['JH', 'Jharkhand', [], 'hi'], ['KA', 'Karnataka', ['ಕರ್ನಾಟಕ'], 'kn'], ['KL', 'Kerala', ['കേരളം'], 'ml'],
  ['MP', 'Madhya Pradesh', [], 'hi'], ['MH', 'Maharashtra', [], 'mr'], ['MN', 'Manipur', [], 'en'], ['ML', 'Meghalaya', [], 'en'],
  ['MZ', 'Mizoram', [], 'en'], ['NL', 'Nagaland', [], 'en'], ['OD', 'Odisha', ['orissa'], 'or'], ['PB', 'Punjab', [], 'pa'],
  ['RJ', 'Rajasthan', [], 'hi'], ['SK', 'Sikkim', [], 'en'], ['TN', 'Tamil Nadu', ['tamilnadu', 'தமிழ்நாடு', 'தமிழகம்'], 'ta'], ['TS', 'Telangana', ['తెలంగాణ'], 'te'],
  ['TR', 'Tripura', [], 'en'], ['UP', 'Uttar Pradesh', [], 'hi'], ['UK', 'Uttarakhand', ['uttaranchal'], 'hi'], ['WB', 'West Bengal', ['bengal'], 'bn'],
  ['AN', 'Andaman and Nicobar Islands', ['andaman'], 'en'], ['CH', 'Chandigarh', [], 'hi'], ['DN', 'Dadra and Nagar Haveli and Daman and Diu', [], 'gu'],
  ['DL', 'Delhi', ['new delhi', 'ncr', 'दिल्ली'], 'hi'], ['JK', 'Jammu and Kashmir', ['kashmir', 'j&k'], 'ur'], ['LA', 'Ladakh', [], 'en'],
  ['LD', 'Lakshadweep', [], 'ml'], ['PY', 'Puducherry', ['pondicherry'], 'ta'],
];
// [city, state code, district, aliases]
const CITIES = [
  ['Chennai', 'TN', 'Chennai', ['madras', 'சென்னை']], ['Coimbatore', 'TN', 'Coimbatore', ['kovai']], ['Madurai', 'TN', 'Madurai', ['மதுரை']], ['Tiruchirappalli', 'TN', 'Tiruchirappalli', ['trichy', 'tiruchi']],
  ['Salem', 'TN', 'Salem', []], ['Tirunelveli', 'TN', 'Tirunelveli', []], ['Vellore', 'TN', 'Vellore', []], ['Erode', 'TN', 'Erode', []], ['Thoothukudi', 'TN', 'Thoothukudi', ['tuticorin']],
  ['Thanjavur', 'TN', 'Thanjavur', ['tanjore']], ['Tiruppur', 'TN', 'Tiruppur', []], ['Kancheepuram', 'TN', 'Kancheepuram', ['kanchipuram']], ['Hosur', 'TN', 'Krishnagiri', []], ['Nagercoil', 'TN', 'Kanyakumari', []],
  ['Ooty', 'TN', 'Nilgiris', ['udhagamandalam']], ['Kodaikanal', 'TN', 'Dindigul', []], ['Dindigul', 'TN', 'Dindigul', []], ['Cuddalore', 'TN', 'Cuddalore', []], ['Karur', 'TN', 'Karur', []],
  ['Bengaluru', 'KA', 'Bengaluru Urban', ['bangalore', 'ಬೆಂಗಳೂರು']], ['Mysuru', 'KA', 'Mysuru', ['mysore']], ['Mangaluru', 'KA', 'Dakshina Kannada', ['mangalore']], ['Hubballi', 'KA', 'Dharwad', ['hubli']],
  ['Belagavi', 'KA', 'Belagavi', ['belgaum']], ['Kalaburagi', 'KA', 'Kalaburagi', ['gulbarga']], ['Davanagere', 'KA', 'Davanagere', []], ['Ballari', 'KA', 'Ballari', ['bellary']], ['Shivamogga', 'KA', 'Shivamogga', ['shimoga']], ['Udupi', 'KA', 'Udupi', []],
  ['Thiruvananthapuram', 'KL', 'Thiruvananthapuram', ['trivandrum']], ['Kochi', 'KL', 'Ernakulam', ['cochin', 'ernakulam']], ['Kozhikode', 'KL', 'Kozhikode', ['calicut']], ['Thrissur', 'KL', 'Thrissur', ['trichur']],
  ['Kollam', 'KL', 'Kollam', ['quilon']], ['Kannur', 'KL', 'Kannur', ['cannanore']], ['Alappuzha', 'KL', 'Alappuzha', ['alleppey']], ['Palakkad', 'KL', 'Palakkad', ['palghat']], ['Kottayam', 'KL', 'Kottayam', []], ['Malappuram', 'KL', 'Malappuram', []], ['Wayanad', 'KL', 'Wayanad', []],
  ['Hyderabad', 'TS', 'Hyderabad', ['secunderabad', 'cyberabad', 'హైదరాబాద్']], ['Warangal', 'TS', 'Warangal', []], ['Karimnagar', 'TS', 'Karimnagar', []], ['Nizamabad', 'TS', 'Nizamabad', []], ['Khammam', 'TS', 'Khammam', []],
  ['Visakhapatnam', 'AP', 'Visakhapatnam', ['vizag', 'waltair']], ['Vijayawada', 'AP', 'NTR', ['bezawada']], ['Guntur', 'AP', 'Guntur', []], ['Tirupati', 'AP', 'Tirupati', []], ['Nellore', 'AP', 'Nellore', []], ['Kurnool', 'AP', 'Kurnool', []], ['Amaravati', 'AP', 'Guntur', []], ['Kakinada', 'AP', 'Kakinada', []], ['Rajahmundry', 'AP', 'East Godavari', ['rajamahendravaram']], ['Anantapur', 'AP', 'Anantapur', []],
  ['Mumbai', 'MH', 'Mumbai City', ['bombay', 'मुंबई']], ['Pune', 'MH', 'Pune', ['poona']], ['Nagpur', 'MH', 'Nagpur', []], ['Nashik', 'MH', 'Nashik', ['nasik']], ['Thane', 'MH', 'Thane', []], ['Aurangabad', 'MH', 'Chhatrapati Sambhajinagar', ['chhatrapati sambhajinagar']], ['Navi Mumbai', 'MH', 'Thane', []], ['Kolhapur', 'MH', 'Kolhapur', []], ['Solapur', 'MH', 'Solapur', []],
  ['New Delhi', 'DL', 'New Delhi', []], ['Gurugram', 'HR', 'Gurugram', ['gurgaon']], ['Faridabad', 'HR', 'Faridabad', []], ['Noida', 'UP', 'Gautam Buddh Nagar', []], ['Ghaziabad', 'UP', 'Ghaziabad', []],
  ['Lucknow', 'UP', 'Lucknow', []], ['Kanpur', 'UP', 'Kanpur Nagar', []], ['Varanasi', 'UP', 'Varanasi', ['banaras', 'benares', 'kashi']], ['Prayagraj', 'UP', 'Prayagraj', ['allahabad']], ['Agra', 'UP', 'Agra', []], ['Ayodhya', 'UP', 'Ayodhya', ['faizabad']], ['Meerut', 'UP', 'Meerut', []], ['Gorakhpur', 'UP', 'Gorakhpur', []], ['Aligarh', 'UP', 'Aligarh', []], ['Mathura', 'UP', 'Mathura', []], ['Bareilly', 'UP', 'Bareilly', []],
  ['Kolkata', 'WB', 'Kolkata', ['calcutta']], ['Howrah', 'WB', 'Howrah', []], ['Siliguri', 'WB', 'Darjeeling', []], ['Durgapur', 'WB', 'Paschim Bardhaman', []], ['Darjeeling', 'WB', 'Darjeeling', []],
  ['Ahmedabad', 'GJ', 'Ahmedabad', ['amdavad']], ['Surat', 'GJ', 'Surat', []], ['Vadodara', 'GJ', 'Vadodara', ['baroda']], ['Rajkot', 'GJ', 'Rajkot', []], ['Gandhinagar', 'GJ', 'Gandhinagar', []],
  ['Jaipur', 'RJ', 'Jaipur', []], ['Jodhpur', 'RJ', 'Jodhpur', []], ['Udaipur', 'RJ', 'Udaipur', []], ['Kota', 'RJ', 'Kota', []], ['Ajmer', 'RJ', 'Ajmer', []], ['Bikaner', 'RJ', 'Bikaner', []],
  ['Bhopal', 'MP', 'Bhopal', []], ['Indore', 'MP', 'Indore', []], ['Gwalior', 'MP', 'Gwalior', []], ['Jabalpur', 'MP', 'Jabalpur', []], ['Ujjain', 'MP', 'Ujjain', []],
  ['Patna', 'BR', 'Patna', []], ['Gaya', 'BR', 'Gaya', []], ['Muzaffarpur', 'BR', 'Muzaffarpur', []], ['Bhagalpur', 'BR', 'Bhagalpur', []],
  ['Ranchi', 'JH', 'Ranchi', []], ['Jamshedpur', 'JH', 'East Singhbhum', []], ['Dhanbad', 'JH', 'Dhanbad', []],
  ['Bhubaneswar', 'OD', 'Khordha', []], ['Cuttack', 'OD', 'Cuttack', []], ['Puri', 'OD', 'Puri', []], ['Rourkela', 'OD', 'Sundargarh', []],
  ['Raipur', 'CG', 'Raipur', []], ['Bilaspur', 'CG', 'Bilaspur', []], ['Guwahati', 'AS', 'Kamrup Metropolitan', ['gauhati']], ['Dibrugarh', 'AS', 'Dibrugarh', []], ['Silchar', 'AS', 'Cachar', []],
  ['Imphal', 'MN', 'Imphal West', []], ['Shillong', 'ML', 'East Khasi Hills', []], ['Aizawl', 'MZ', 'Aizawl', []], ['Kohima', 'NL', 'Kohima', []], ['Agartala', 'TR', 'West Tripura', []], ['Itanagar', 'AR', 'Papum Pare', []], ['Gangtok', 'SK', 'Gangtok', []],
  ['Chandigarh', 'CH', 'Chandigarh', []], ['Ludhiana', 'PB', 'Ludhiana', []], ['Amritsar', 'PB', 'Amritsar', []], ['Jalandhar', 'PB', 'Jalandhar', []], ['Mohali', 'PB', 'SAS Nagar', []], ['Patiala', 'PB', 'Patiala', []],
  ['Shimla', 'HP', 'Shimla', []], ['Manali', 'HP', 'Kullu', []], ['Dharamshala', 'HP', 'Kangra', []], ['Dehradun', 'UK', 'Dehradun', []], ['Haridwar', 'UK', 'Haridwar', []], ['Rishikesh', 'UK', 'Dehradun', []], ['Nainital', 'UK', 'Nainital', []],
  ['Srinagar', 'JK', 'Srinagar', []], ['Jammu', 'JK', 'Jammu', []], ['Leh', 'LA', 'Leh', []], ['Panaji', 'GA', 'North Goa', ['panjim']], ['Margao', 'GA', 'South Goa', []], ['Port Blair', 'AN', 'South Andaman', ['sri vijaya puram']],
  ['Puducherry', 'PY', 'Puducherry', ['pondy']], ['Kavaratti', 'LD', 'Lakshadweep', []], ['Daman', 'DN', 'Daman', []],
];
const COUNTRIES = [
  ['IN', 'India', ['bharat', 'भारत']], ['PK', 'Pakistan', []], ['BD', 'Bangladesh', []], ['LK', 'Sri Lanka', ['ceylon']], ['NP', 'Nepal', []], ['BT', 'Bhutan', []], ['MV', 'Maldives', []], ['AF', 'Afghanistan', []], ['MM', 'Myanmar', ['burma']],
  ['CN', 'China', ['beijing']], ['JP', 'Japan', ['tokyo']], ['KR', 'South Korea', ['seoul']], ['SG', 'Singapore', []], ['MY', 'Malaysia', []], ['ID', 'Indonesia', []], ['TH', 'Thailand', []], ['VN', 'Vietnam', []], ['PH', 'Philippines', []], ['AU', 'Australia', ['canberra', 'sydney', 'melbourne']], ['NZ', 'New Zealand', []],
  ['AE', 'United Arab Emirates', ['uae', 'dubai', 'abu dhabi']], ['SA', 'Saudi Arabia', ['riyadh']], ['QA', 'Qatar', ['doha']], ['KW', 'Kuwait', []], ['OM', 'Oman', []], ['IR', 'Iran', ['tehran']], ['IQ', 'Iraq', []], ['IL', 'Israel', ['tel aviv', 'jerusalem']], ['PS', 'Palestine', ['gaza', 'west bank']], ['TR', 'Turkey', ['türkiye', 'ankara', 'istanbul']], ['EG', 'Egypt', ['cairo']],
  ['US', 'United States', ['usa', 'u.s.', 'america', 'washington', 'new york', 'california', 'texas']], ['CA', 'Canada', ['ottawa', 'toronto']], ['MX', 'Mexico', []], ['BR', 'Brazil', []], ['AR', 'Argentina', []],
  ['GB', 'United Kingdom', ['uk', 'u.k.', 'britain', 'england', 'london', 'scotland']], ['FR', 'France', ['paris']], ['DE', 'Germany', ['berlin']], ['IT', 'Italy', ['rome']], ['ES', 'Spain', ['madrid']], ['NL', 'Netherlands', []], ['CH', 'Switzerland', ['geneva', 'zurich']], ['BE', 'Belgium', ['brussels']], ['SE', 'Sweden', []], ['NO', 'Norway', []], ['PL', 'Poland', []],
  ['RU', 'Russia', ['moscow', 'kremlin']], ['UA', 'Ukraine', ['kyiv', 'kiev']], ['ZA', 'South Africa', []], ['NG', 'Nigeria', []], ['KE', 'Kenya', []], ['ET', 'Ethiopia', []],
];
// Pincode first two digits -> state code (postal circles).
const PIN2 = { 11: 'DL', 12: 'HR', 13: 'HR', 14: 'PB', 15: 'PB', 16: 'CH', 17: 'HP', 18: 'JK', 19: 'JK', 20: 'UP', 21: 'UP', 22: 'UP', 23: 'UP', 24: 'UK', 25: 'UP', 26: 'UK', 27: 'UP', 28: 'UP', 30: 'RJ', 31: 'RJ', 32: 'RJ', 33: 'RJ', 34: 'RJ', 36: 'GJ', 37: 'GJ', 38: 'GJ', 39: 'GJ', 40: 'MH', 41: 'MH', 42: 'MH', 43: 'MH', 44: 'MH', 45: 'MP', 46: 'MP', 47: 'MP', 48: 'MP', 49: 'CG', 50: 'TS', 51: 'AP', 52: 'AP', 53: 'AP', 56: 'KA', 57: 'KA', 58: 'KA', 59: 'KA', 60: 'TN', 61: 'TN', 62: 'TN', 63: 'TN', 64: 'TN', 65: 'TN', 66: 'TN', 67: 'KL', 68: 'KL', 69: 'KL', 70: 'WB', 71: 'WB', 72: 'WB', 73: 'WB', 74: 'WB', 75: 'OD', 76: 'OD', 77: 'OD', 78: 'AS', 79: 'MN', 80: 'BR', 81: 'JH', 82: 'JH', 83: 'JH', 84: 'BR', 85: 'BR' };

// Build the place index.
export const PLACES = new Map();   // id -> place
const ALIAS = [];                  // [regex, id]
const add = (p, names) => { PLACES.set(p.id, p); for (const n of names) if (n) ALIAS.push([n.toLowerCase(), p.id]); };
for (const [code, name, aliases] of COUNTRIES) add({ id: 'C:' + code, level: 'country', name, country: code }, [name, ...aliases]);
for (const [code, name, aliases, lang] of STATES) add({ id: 'S:' + code, level: 'state', name, country: 'IN', state: code, lang, parent: 'C:IN' }, [name, ...aliases]);
const districts = new Map();
for (const [name, st, dist, aliases] of CITIES) {
  const did = `D:${st}:${dist}`;
  if (!districts.has(did)) { districts.set(did, 1); add({ id: did, level: 'district', name: dist, country: 'IN', state: st, parent: 'S:' + st }, dist === name ? [] : [dist + ' district']); }
  add({ id: `T:${st}:${name}`, level: 'city', name, country: 'IN', state: st, district: did, parent: did }, [name, ...aliases]);
}
ALIAS.sort((a, b) => b[0].length - a[0].length);
const ALIAS_RE = ALIAS.map(([n, id]) => [/[^\x00-\x7f]/.test(n) ? new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : new RegExp(`(?<![\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'giu'), id]);

const NON_PLACES = /\b(earth|everywhere|the world|in your heart|nowhere|internet|online|metaverse)\b/i;

export function chain(id) {
  const out = []; let p = PLACES.get(id);
  while (p) { out.push(p); p = p.parent ? PLACES.get(p.parent) : (p.level !== 'country' && p.country ? PLACES.get('C:' + p.country) : null); }
  return out;
}

// "About" resolver: places named in the text, disambiguated by context.
export function resolveAbout(text, { outletRegion = '' } = {}) {
  const found = new Map(); const lower = text;
  for (const [re, id] of ALIAS_RE) { re.lastIndex = 0; const m = lower.match(re); if (m) found.set(id, (found.get(id) || 0) + m.length); }
  // Disambiguation: Hyderabad (Sindh), Salem (US), Punjab (Pakistan), Delhi as "New Delhi said" (government metonymy).
  if (found.has('T:TS:Hyderabad') && /\b(sindh|pakistan)\b/i.test(text) && !/\btelangana\b/i.test(text)) found.delete('T:TS:Hyderabad');
  if (found.has('T:TN:Salem') && /\b(oregon|massachusetts|witch)\b/i.test(text)) found.delete('T:TN:Salem');
  if (found.has('S:PB') && /\bpakistan(i)?\s+punjab|lahore\b/i.test(text)) found.delete('S:PB');
  for (const m of text.matchAll(/\b([1-9]\d{2}\s?\d{3})\b/g)) {
    const pin = m[1].replace(/\s/, ''); const st = PIN2[pin.slice(0, 2)];
    const near = text.slice(Math.max(0, m.index - 30), m.index + 30);
    if (st && (/(pin|pincode|pin code|postal|p\.o\.)/i.test(near) || ALIAS_RE.some(([re, id]) => id.startsWith('T:' + st) || id.startsWith('T:') && PLACES.get(id)?.state === st ? (re.lastIndex = 0, re.test(near)) : false))) {
      const id = 'P:' + pin; if (!PLACES.has(id)) PLACES.set(id, { id, level: 'pincode', name: pin, country: 'IN', state: st, parent: 'S:' + st });
      found.set(id, 3);
    }
  }
  const out = [];
  for (const [id, n] of found) {
    const p = PLACES.get(id); if (!p) continue;
    const unique = p.level === 'pincode' || (p.level === 'city' && n >= 1) || p.level === 'district';
    out.push({ place: id, level: p.level, confidence: p.level === 'pincode' ? 'high' : unique ? 'medium' : 'medium', mentions: n });
  }
  // Keep the deepest places; drop ancestors already implied by a deeper match.
  const implied = new Set(out.flatMap((o) => chain(o.place).slice(1).map((x) => x.id)));
  const deep = out.filter((o) => !implied.has(o.place));
  if (!deep.length && /india|indian/i.test(outletRegion)) return [];
  return deep.sort((a, b) => b.mentions - a.mentions).slice(0, 6);
}

// "From" resolver: profile location, then script/language (state level at most, low).
export function resolveFrom({ profile = '', lang = 'en', text = '' }) {
  if (profile && !NON_PLACES.test(profile)) {
    const a = resolveAbout(profile);
    if (a.length) return { ...a[0], confidence: a[0].level === 'city' ? 'high' : 'medium', via: 'profile' };
  }
  const byLang = { ta: 'S:TN', te: 'S:TS', kn: 'S:KA', ml: 'S:KL' }[lang];
  if (byLang) return { place: byLang, level: 'state', confidence: 'low', via: 'language' };
  if (/\b(bhai|yaar|nahi|kya|hai)\b/i.test(text)) return { place: 'C:IN', level: 'country', confidence: 'low', via: 'language' };
  return null;
}

export function saveGeo(kind, itemId, storyId, axis, places) {
  const ins = q('INSERT INTO item_geo(item_kind,item_id,story_id,axis,place_id,level,confidence) VALUES(?,?,?,?,?,?,?)');
  for (const p of places) ins.run(kind, String(itemId), storyId, axis, p.place, p.level, p.confidence);
}

// Aggregate for one story/axis/level with the reporting rules applied.
const ORDER = ['country', 'state', 'city', 'district', 'pincode'];
export function geoView(storyId, axis, level, { minCell = MIN_CELL, sensitive = false } = {}) {
  if (axis === 'from' && level === 'pincode') return { axis, level, error: 'Pincode is offered for "About" only.' };
  if (axis === 'about' && level === 'pincode' && sensitive) return { axis, level, error: 'This story is in a sensitive category. Pincode views need an editor’s approval; showing district level instead.', fallback: 'district' };
  const rows = q('SELECT item_kind, item_id, place_id, confidence FROM item_geo WHERE story_id=? AND axis=?').all(storyId, axis);
  const items = new Set(rows.map((r) => r.item_kind + r.item_id));
  const total = axis === 'from'
    ? q('SELECT COUNT(*) n FROM social_items WHERE story_id=?').get(storyId).n
    : q('SELECT COUNT(*) n FROM story_documents WHERE story_id=?').get(storyId).n;
  const cells = new Map(); const placedItems = new Set();
  for (const r of rows) {
    if (r.confidence === 'low' && ORDER.indexOf(level) > 1) continue;     // language-only placement stops at state
    const target = chain(r.place_id).find((p) => p.level === level);
    if (!target) continue;
    const key = target.id; const c = cells.get(key) || { place: key, name: target.name, parentName: target.parent ? PLACES.get(target.parent)?.name : null, items: new Set() };
    c.items.add(r.item_kind + r.item_id); cells.set(key, c); placedItems.add(r.item_kind + r.item_id);
  }
  const shown = [], rolled = [];
  for (const c of cells.values()) {
    const n = c.items.size; const entry = { place: c.place, name: c.name, parent: c.parentName, n };
    (n >= minCell ? shown : rolled).push(entry);
  }
  shown.sort((a, b) => b.n - a.n); rolled.sort((a, b) => b.n - a.n);
  const placed = placedItems.size;
  // Roll up: when nothing at this level clears the floor, show the nearest parent level that does.
  let rollup = null;
  if (!shown.length && placed && ORDER.indexOf(level) > 0) {
    for (let i = ORDER.indexOf(level) - 1; i >= 0 && !rollup; i--) { const up = geoView(storyId, axis, ORDER[i], { minCell, sensitive }); if (up.cells?.length) rollup = { level: ORDER[i], cells: up.cells, placed: up.placed }; }
  }
  return { rollup,
    axis, level, label: axis === 'about' ? 'About' : 'From', total, placed, placedShare: total ? placed / total : 0, itemsWithAnyGeo: items.size,
    minCell, cells: shown, belowThreshold: rolled,
    note: !placed ? 'Not enough data at this level.' : !shown.length ? `Not enough data at this level: no place reaches ${minCell} items. Rolled up to the parent level.` : null,
    disclaimer: axis === 'from' && level === 'district' ? DISTRICT_DISCLAIMER(placed, total) : null,
  };
}

export const placeName = (id) => PLACES.get(id)?.name || id;
