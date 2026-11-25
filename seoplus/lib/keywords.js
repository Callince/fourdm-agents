// The keyword universe for a narrative, and every class derived from evidence.
//
// Seeds come from the "keyword narrative" on the form. The universe is merged
// from DataForSEO ideas/suggestions/related/autocomplete, Ahrefs matching and
// related terms, Google Trends rising queries, the brand's own Search Console
// queries and ranked keywords, and every competitor's ranked keywords (those
// ARE the gap). Then:
//
//   relevance  — tier 1 a seed/category token or someone in the set ranks for it;
//                tier 2 a learned topic token; anything else is dropped. Volume
//                never promotes an irrelevant term (a seeded "digital agency"
//                once returned a cricket match at 55M/mo sorted by volume).
//   classes    — each from a rule over data, never from a model:
//                primary · secondary · long_tail · question · new · emerging ·
//                location · merchant · programmatic · branded · competitor_brand
//   clusters   — SERP overlap (≥3 shared top-10 URLs) where SERPs exist,
//                lexical similarity otherwise.
const C = require('./connectors');
const db = require('../db');

const STOP = new Set('a an and the of for in on at to with by from or vs versus is are was be best top new online near me my your how what why when which who where can do does i'.split(' '));
const QUESTION = /^(how|what|why|when|which|who|where|can|do|does|is|are|should|will)\b/;
const BLOCKED = /\b(sex|porn|xxx|nude|escort|casino|betting|satta|lottery|torrent|crack|pirated|mp3 ?download|movie ?download|result 20\d\d|sarkari|admit ?card|live ?score|scorecard)\b/i;
const MERCHANT = /\b(buy|price|prices|pricing|cost|costs|cheap|cheapest|deal|deals|offer|offers|discount|sale|shop|store|order|online|emi|for sale|under \d+|below \d+|review|reviews|vs|compare|comparison|best)\b/;
const CITIES = {
  in: 'mumbai delhi bangalore bengaluru chennai hyderabad kolkata pune ahmedabad jaipur surat lucknow kanpur nagpur indore thane bhopal visakhapatnam vizag patna vadodara ghaziabad ludhiana agra nashik faridabad meerut rajkot varanasi srinagar aurangabad amritsar ranchi coimbatore jabalpur gwalior vijayawada jodhpur madurai raipur kota guwahati chandigarh mysore mysuru tiruchirappalli trichy bhubaneswar kochi cochin thiruvananthapuram trivandrum noida gurgaon gurugram dehradun mangalore goa pondicherry salem tirupur hubli belgaum',
  us: 'new york los angeles chicago houston phoenix philadelphia san antonio san diego dallas austin san jose jacksonville columbus charlotte indianapolis seattle denver boston nashville detroit portland las vegas miami atlanta',
  gb: 'london birmingham manchester leeds glasgow liverpool bristol sheffield edinburgh cardiff leicester nottingham',
  ae: 'dubai abu dhabi sharjah ajman al ain',
  au: 'sydney melbourne brisbane perth adelaide canberra gold coast',
  ca: 'toronto montreal vancouver calgary ottawa edmonton',
  sg: 'singapore jurong tampines woodlands'
};
const MULTI = { in: ['new delhi'], us: ['new york', 'los angeles', 'san antonio', 'san diego', 'san jose', 'las vegas'], ae: ['abu dhabi', 'al ain'], au: ['gold coast'] };

// Runs of single letters are one word typed with spaces: "t v s" is TVS, "i n" is "in".
const joinLetters = k => k.replace(/(?:^|\s)((?:\p{L}\s){1,}\p{L})(?=\s|$)/gu, m => (m.startsWith(' ') ? ' ' : '') + m.replace(/\s/g, ''));
const norm = k => joinLetters(String(k || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s&+.-]/gu, ' ').replace(/\s+/g, ' ').trim());
const stem = w => w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(es|s)$/, '').replace(/(ing|ed)$/, '') : w;
const tokens = k => norm(k).split(' ').filter(t => t && !STOP.has(t)).map(stem);
// The demand weight of a keyword: its measured Google Ads volume. Only when no
// keyword in the universe has one (no volume source at all) does it fall back to
// Search Console impressions, and that fallback is labelled wherever it is used.
const weight = r => r.volume ?? r.volume_proxy ?? 0;

function cityList(iso2) { return [...(MULTI[iso2] || []), ...String(CITIES[iso2] || CITIES.in).split(' ')]; }
function hasPlace(k, iso2) {
  const n = ` ${norm(k)} `;
  if (/ near me /.test(n) || / nearby /.test(n)) return 'near me';
  for (const c of cityList(iso2)) if (n.includes(` ${c} `)) return c;
  return '';
}

// Seeds: the narrative split into phrases; the category is always one.
function seedsFrom(narrative, category) {
  const parts = String(narrative || '').split(/[,;\n|]+/).map(norm).filter(s => s && s.split(' ').length <= 7);
  const out = [...new Set([...parts, norm(category)].filter(Boolean))];
  return out.slice(0, 20);
}

function merge(map, rows, source) {
  for (const r of rows || []) {
    const k = norm(r.keyword);
    if (!k || k.length < 3 || k.length > 90 || BLOCKED.test(k)) continue;
    const cur = map.get(k) || { keyword: k, sources: [], volume: null, kd: null, cpc: null, intent: '', monthly: null, serp_types: null };
    for (const f of ['volume', 'kd', 'cpc', 'monthly', 'serp_types', 'competition']) if (cur[f] == null && r[f] != null) cur[f] = r[f];
    if (!cur.intent && r.intent) cur.intent = r.intent;
    for (const s of [].concat(r.sources || source || [])) if (!cur.sources.includes(s)) cur.sources.push(s);
    if (r.ranked_by) cur.ranked_by = [...new Set([...(cur.ranked_by || []), ...r.ranked_by])];
    map.set(k, cur);
  }
}

// Words that appear in the narrative but say nothing about the TOPIC — a keyword
// is not relevant because it contains "price" or "india" ("copper price",
// "air india" got into a scooter brand's tracked set exactly that way).
const GENERIC = new Set(('price prices cost costs cheap cheapest buy online offer offers deal deals sale review reviews list latest new old top best good under below above upto range rate rates today near me nearby india indian city state shop store showroom dealer dealers company companies service services brand brands model models vs compare comparison guide how what why which free details specification specifications spec specs').split(' ').map(stem));
const topicalWords = phrase => [...new Set(tokens(phrase).filter(t => !GENERIC.has(t) && !/^\d+$/.test(t) && t.length > 1))];
function relevance(seeds, category, rows, synonyms = {}) {
  // A keyword is ON TOPIC when it carries every topical (non-generic) word of
  // the category or of one narrative seed — "bike price" does not qualify just
  // because a seed was "electric bike", nor "copper price" because one had "price".
  // A word Google treats as the same thing (proved by SERP overlap, e.g.
  // "scooty" = "scooter") counts as that word.
  const topical = topicalWords;
  const sets = [category, ...seeds].map(topical).filter(t => t.length);
  const core = new Set(sets.flat());
  return r => {
    const t = new Set(tokens(r.keyword).map(x => synonyms[x] || x));
    if (sets.some(set => set.every(x => t.has(x)))) return 1;
    // Several domains in the competitive set rank for it and it shares a topical word.
    if ((r.ranked_by || []).length >= 2 && [...t].some(x => core.has(x))) return 2;
    return 0;
  };
}

// Words Google treats as the same thing as a category word ("scooty" for
// "scooter"). Candidates are keywords that are a category/seed phrase with ONE
// word swapped; a swap is accepted only when Google's top-10 pages for the two
// phrases overlap by 4 or more URLs — the searcher is shown the same answers.
async function findSynonyms(project, seeds, rows, gscImpr, ctx, notes, progress) {
  const out = {};
  if (!C.available().dfs) return out;
  const phrases = [...new Set([project.category, ...seeds].map(norm).filter(Boolean))].slice(0, 6);
  const cands = [];
  for (const ph of phrases) {
    const T = topicalWords(ph);
    if (T.length < 2 || T.length > 3) continue;
    for (const r of rows) {
      const t = topicalWords(r.keyword);
      if (t.length !== T.length) continue;
      const extra = t.filter(x => !T.includes(x)), missing = T.filter(x => !t.includes(x));
      if (extra.length !== 1 || missing.length !== 1 || extra[0].length < 3 || tokens(r.keyword).length > T.length + 1) continue;
      cands.push({ phrase: ph, keyword: r.keyword, word: extra[0], for: missing[0], w: (r.volume || 0) + (gscImpr.get(r.keyword) || 0) });
    }
  }
  const pick = [...new Map(cands.sort((a, b) => b.w - a.w).map(c => [c.word + '>' + c.for, c])).values()].filter(c => c.w > 0).slice(0, 8);
  if (!pick.length) return out;
  progress(`Testing ${pick.length} possible synonyms of category words against Google (top-10 overlap)…`);
  // Domains, not URLs: Google localises the exact pages, but the same sites
  // answering both searches is the signal. youtube.com answers everything.
  const top = async k => { try { const sp = await require('./serp').liveOne(k, { loc: ctx.loc, lang: ctx.lang, device: 'mobile', depth: 10 }); return new Set((sp && sp.organic || []).slice(0, 10).map(o => C.hostOf(o.domain || o.url)).filter(d => d && !/youtube\.com$/.test(d))); } catch { return null; } };
  const base = {};
  for (const c of pick) {
    base[c.phrase] = base[c.phrase] || await top(c.phrase);
    const b = base[c.phrase], s = await top(c.keyword);
    if (!b || !s) continue;
    const overlap = [...s].filter(u => b.has(u)).length;
    if (overlap >= 4) { out[c.word] = c.for; notes.push(`"${c.word}" is treated as "${c.for}": Google shows ${overlap} of the same top-10 sites for "${c.keyword}" and "${c.phrase}".`); }
  }
  return out;
}

// Keywords that name ANY company, product line or model ("activa", "jupiter",
// "magnus") are someone's brand demand, not open category demand, and keywords
// for a different product (spare parts, batteries, toys) are not the brand's
// market. One model pass labels them; a label is kept only when the brand word
// it cites is literally in the keyword.
// English words (macOS dictionary): a token that is NOT one of them, not a
// generic/category word, a place or a number, is a candidate brand/model name.
let DICT = null;
function dictionary() {
  if (DICT) return DICT;
  DICT = new Set();
  try { for (const w of require('fs').readFileSync('/usr/share/dict/words', 'utf8').split('\n')) if (w) DICT.add(w.toLowerCase()); } catch { /* no dictionary on this host */ }
  return DICT;
}
// The words of a company name that actually identify it. "Jawa Yezdi Motorcycles" → jawa,
// yezdi; "Bakewell Biscuits" → bakewell; "Dukes India" → duke. Category and seed words,
// corporate suffixes, words filling a big share of the keyword list ("motorcycles" was in
// 1,100 of 1,164 keywords, and every one of them was filed as a brand search) never count;
// nor does a dictionary word beside a word that is not one ("Priya Gold" → priya). A name
// made only of such words keeps them, and is then matched as the whole name (`strict`).
const CORPORATE = new Set('pvt private ltd limited llp llc inc corp corporation co company group holdings industries industry trading traders enterprises enterprise international global worldwide solutions products product and the of beyond by for'.split(' '));
function distinctiveName(name, { domain = '', category = '', seeds = [], rows = [] } = {}) {
  const all = [...new Set(tokens(name || ''))].filter(t => t.length >= 2 && !/^\d+$/.test(t));
  if (!all.length) return { words: [], raw: [], strict: true };
  const label = String(domain || '').replace(/^www\./, '').split('.')[0].replace(/-/g, '').toLowerCase();
  const cat = new Set([category, ...seeds].flatMap(x => tokens(x || '')));
  const total = rows.length || 1;
  const df = t => rows.reduce((n, r) => n + (tokens(r.keyword).includes(t) ? 1 : 0), 0) / total;
  const heads = t => label && label.startsWith(t);                     // the domain starts with it: it IS the name
  const edits = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  const inCategory = t => cat.has(t) || (t.length >= 6 && [...cat].some(c => c.length >= 6 && edits(t, c) <= 2));   // "motorcyles" is still the category
  // A word of the domain ("yezdi" in jawayezdimotorcycles.com) stays even if it fills the keyword list.
  const kept = all.filter(t => !CORPORATE.has(t) && !GENERIC.has(t) && (heads(t) || (!inCategory(t) && (label.includes(t) || !(rows.length >= 50 && df(t) > 0.15)))));
  const rawOf = ws => norm(name || '').split(' ').filter(w => ws.includes(stem(w)));
  if (!kept.length) { const w = all.filter(t => !CORPORATE.has(t)); return { words: w, raw: rawOf(w), strict: true }; }
  const dict = dictionary(), isWord = t => dict.has(t) || dict.has(`${t}s`) || dict.has(`${t}e`) || dict.has(`${t}es`);
  const unique = kept.filter(t => !isWord(t) || (label && label.includes(t)));   // "yezdi" is in the dictionary too
  return unique.length ? { words: unique, raw: rawOf(unique), strict: false } : { words: kept, raw: rawOf(kept), strict: true };
}
// Searches for a different market that only share a word with the category.
const OTHER_MARKET = /\b(share price|stock price|shares? rate|ipo|crude|brent|petrol|recruitment|vacanc(y|ies)|salary|careers?|pvt ltd|private limited|limited company)\b/;

const scopeOf = project => `${String(project.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${norm(project.category || '')}|${String(project.geo || '').toLowerCase()}`;

async function brandModelScan(rows, project, notes, progress, { chunk: size = 100, fresh: askAgain = false } = {}) {
  const pool = rows.filter(r => r.tier === 1 && !r.branded && !r.competitor_brand);
  if (!pool.length) return;
  const db = require('../db');
  const scope = scopeOf(project);
  const comps = (project.competitors || []).map(c => ({ name: c.name, domain: c.domain }));
  const compOf = b => (project.competitors || []).find(c => { const n = tokens(c.name || '').filter(x => x.length >= 3 && !GENERIC.has(x) && !['electric', 'energy', 'mobility', 'motor', 'motors'].includes(x)); const d = String(c.domain || '').split('.')[0]; const bt = String(b || '').toLowerCase(); return n.some(x => bt.includes(x)) || (d && bt.replace(/[^a-z0-9]/g, '').includes(d.replace(/[^a-z0-9]/g, ''))); });
  let brands = 0, off = 0, fromMemory = 0;
  // Words the brand's own top Search Console queries use ("scooty" — once a TVS
  // model, now the everyday word for a scooter) are generic for this market and
  // never become a brand label.
  const protectedW = new Set(rows.filter(r => r.tier_reason).flatMap(r => norm(r.keyword).split(' ')));
  const mark = (r, w, brandName) => {
    if (r.branded || r.competitor_brand || r.other_brand) return false;
    if (w.split(' ').every(x => protectedW.has(x))) return false;
    if (distinctiveName(project.brand, { domain: project.domain || project.url && C.hostOf(project.url), category: project.category, seeds: project.seeds || [] }).words.some(t => w.split(' ').includes(t))) { r.branded = true; return true; }
    const c = compOf(brandName);
    if (c) { r.competitor_brand = true; r.brand_of = c.name; } else r.other_brand = String(brandName || w).slice(0, 40);
    if (r.classes) r.classes = [...new Set([...r.classes.filter(k => !['primary', 'secondary', 'long_tail'].includes(k)), c ? 'competitor_brand' : 'other_brand'])];
    brands++; return true;
  };
  const OFF = new Set(['parts', 'accessory', 'kit', 'toy', 'rental', 'service', 'charging', 'jobs', 'other_market']);
  const markOff = (r, why) => { if (r.branded || r.offcategory || !OFF.has(why)) return; r.offcategory = why; if (r.classes) r.classes = [...new Set([...r.classes.filter(k => !['primary', 'secondary', 'long_tail'].includes(k)), 'off_category'])]; off++; };
  // 1. the project's brand lexicon (learned on earlier runs) — deterministic
  const lexKey = `lex|${scope}`;
  const lex = (db.getLabels([lexKey])[lexKey]) || {};
  for (const w of Object.keys(lex)) if (protectedW.has(w)) delete lex[w];
  const applyLex = () => { for (const r of pool) { if (r.branded || r.competitor_brand || r.other_brand) continue; const t = ` ${r.keyword} `; for (const [w, b] of Object.entries(lex)) if (b && t.includes(` ${w} `)) { if (mark(r, w, b)) fromMemory++; break; } } };
  applyLex();
  if (!(C.available().openrouter || C.available().anthropic)) { if (brands) notes.push(`${brands} keywords matched the brand lexicon.`); return; }
  const llm = require('./llm'), models = require('./models');
  const pickModels = [...new Map([models.assignment().strategy, models.assignment().keywords].filter(Boolean).map(a => [JSON.stringify(a), a])).values()];
  // 2. unusual words → one focused question (two models, temperature 0)
  const dict = dictionary();
  const core = new Set([project.category, ...(project.seeds || [])].flatMap(tokens));
  const tokKeys = new Map();
  for (const r of pool) for (const t of norm(r.keyword).split(' ')) {
    if (t.length < 2 || t.length > 14 || /\d/.test(t) || GENERIC.has(t) || core.has(t) || STOP.has(t) || hasPlace(t, project.iso2 || 'in')) continue;
    if (dict.size && dict.has(t)) continue;
    if (t in lex || protectedW.has(t)) continue;
    tokKeys.set(t, `tok|${scope}|${t}`);
  }
  const known = db.getLabels([...tokKeys.values()]);
  const ask = [...tokKeys.entries()].filter(([, k]) => !(k in known)).map(([t]) => t);
  if (ask.length) {
    progress(`Checking ${ask.length} unusual words for brand / model names…`);
    const votes = {};
    for (const asg of pickModels) for (let i = 0; i < ask.length; i += 150) {
      try {
        const r = await llm.runAgent('keywords', asg, 'You identify brand, company and product-model names. JSON only.',
          `Market: ${project.geo || 'India'}. Category: ${project.category}. Competitors: ${JSON.stringify(comps)}.\nWords taken from search keywords (not English dictionary words):\n${ask.slice(i, i + 150).join('\n')}\n\n` +
          'Return {"names":[{"word":"...","brand":"company that owns it"}]} for every word that is the name (or a common abbreviation) of a company, brand or product model sold in this category in this market — e.g. initials of a maker ("bg" → BGauss, "uv" → Ultraviolette). Leave out misspellings of ordinary words and slang for the product itself.',
          { maxTokens: 3000, effort: 'low', timeoutMs: 90000, temperature: 0 });
        for (const x of ((r.data || {}).names || [])) { const w = norm(x.word || ''); if (ask.includes(w)) votes[w] = String(x.brand || w).slice(0, 40); }
      } catch (e) { if (!notes.some(n => n.startsWith('word check'))) notes.push(`word check: ${e.message}`); }
    }
    const save = {};
    for (const t of ask) { save[tokKeys.get(t)] = votes[t] ? { brand: votes[t] } : { brand: null }; if (votes[t]) lex[t] = votes[t]; }
    db.setLabels({ ...save, [lexKey]: lex });
  }
  for (const [t, k] of tokKeys) if (known[k] && known[k].brand) lex[t] = known[k].brand;
  applyLex();
  // 3. per-keyword labels: reuse stored answers; ask only about new keywords
  const kKey = r => `bm2|${scope}|${r.keyword}`;   // bm2: labels now include other-market keywords
  const stored = db.getLabels(pool.map(kKey));
  const fresh = [];
  const NEG_DAYS = 30;
  for (const r of pool) {
    const v = stored[kKey(r)];
    // A stored "yes" is permanent; a stored "no" expires (30 days) and is never
    // trusted by the focused share-of-voice re-check — a miss is corrected, not frozen.
    const stale = v && !v.brand && !v.off && (askAgain || !v.at || (Date.now() - new Date(v.at)) > NEG_DAYS * 864e5);
    if (!v || stale) { fresh.push(r); continue; }
    if (v.brand && v.word && (' ' + r.keyword + ' ').includes(' ' + v.word + ' ')) { if (mark(r, v.word, v.brand)) fromMemory++; }
    if (v.off) markOff(r, v.off);
  }
  const todo = fresh.filter(r => !(r.branded || r.competitor_brand || r.other_brand));
  if (todo.length) {
    progress(`Checking ${todo.length} new keywords for brand / model names and off-category intent (${pool.length - fresh.length} remembered from earlier runs)…`);
    const byKw = new Map(todo.map(r => [r.keyword, r]));
    const result = new Map(todo.map(r => [r.keyword, {}]));
    const jobs = [];
    for (const asg of pickModels) for (let i = 0; i < todo.length; i += size) jobs.push({ asg, chunk: todo.slice(i, i + size) });
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (jobs.length) {
        const { asg, chunk } = jobs.shift();
        let data;
        try {
          const r = await llm.runAgent('keywords', asg,
            'You label search keywords. Use only the keyword text and general knowledge of brands and product models. JSON only.',
            `Our brand: ${project.brand}. Our category: ${project.category}. Products we sell, as our narrative names them: ${JSON.stringify(project.seeds || [])} ${project.narrative ? '— ' + String(project.narrative).slice(0, 300) : ''}. Competitors: ${JSON.stringify(comps)}.\nKeywords:\n${chunk.map(r => r.keyword).join('\n')}\n\n` +
            'Return {"brand":[{"keyword":"...","word":"the brand/model word exactly as it appears in the keyword","brand":"company that owns it"}],' +
            '"off":[{"keyword":"...","why":"one word"}]}.\n' +
            '"brand": every keyword containing the name of ANY company, brand, product line or product model (a manufacturer, or a model name like "activa", "jupiter", "splendor", "magnus"). Many brands are ordinary words or initials — when such a word sits where a brand would ("<word> <category>") and a company or model of that name sells in this category in this market, it IS a brand. Do not list descriptive words (cheap, foldable, long range, kids, adult).\n' +
            '"off" also takes why="other_market" for a keyword about a DIFFERENT INDUSTRY that only shares a word with ours (for edible oils: "crude oil price", "castor oil plant"; for spices: "spices rack"; for rice: "rice water face wash"; a company\'s name with "pvt ltd"; a share price). "off": ONLY keywords whose searcher wants one of these instead of the product itself: spare parts or batteries, chargers or accessories, motors/engines/conversion kits, toys or children\'s ride-ons, rental, repair or servicing, charging stations, jobs/dealership business. "why" must be one of: parts, accessory, kit, toy, rental, service, charging, jobs. Do NOT flag a keyword for being a different model type, size, style, price band, city or audience — those are buyers of the product.',
            { maxTokens: 4000, effort: 'low', timeoutMs: 120000, temperature: 0 });
          data = r.data || {};
        } catch (e) { if (!notes.some(n => n.startsWith('brand/model scan'))) notes.push(`brand/model scan: ${e.message}`); continue; }
        for (const x of data.brand || []) {
          const r = byKw.get(norm(x.keyword)); const w = norm(x.word || '');
          if (!r || !w || GENERIC.has(stem(w)) || !(' ' + r.keyword + ' ').includes(' ' + w + ' ')) continue;
          const cur = result.get(r.keyword); if (!cur.brand) { cur.brand = String(x.brand || w).slice(0, 40); cur.word = w; }
        }
        for (const x of data.off || []) { const r = byKw.get(norm(x.keyword)); const why = String(x.why || '').toLowerCase().trim(); if (r && OFF.has(why)) { const cur = result.get(r.keyword); if (!cur.off) cur.off = why; } }
      }
    }));
    const save = {};
    for (const [kw, v] of result) {
      const r = byKw.get(kw);
      if (v.brand) { mark(r, v.word, v.brand); if (v.word.length <= 14 && !dictionary().has(v.word)) lex[v.word] = v.brand; }
      if (v.off) markOff(r, v.off);
      save[kKey(r)] = { ...v, at: new Date().toISOString() };   // a "no" is stored with its date (expires)
    }
    db.setLabels({ ...save, [lexKey]: lex });
  }
  if (brands || off) notes.push(`${brands} keywords name a specific brand or model (${fromMemory} from the project's brand memory) and ${off} ask for a different product; both are kept in the list but left out of share of voice.`);
}

function monthlyGrowth(m) {
  if (!Array.isArray(m) || m.length < 6) return null;
  const s = [...m].sort((a, b) => (b.y - a.y) || (b.m - a.m)).map(x => x.v || 0);  // newest first
  const recent = (s[0] + s[1] + s[2]) / 3;
  const prior = s.slice(3, 12).reduce((a, b) => a + b, 0) / Math.max(1, s.slice(3, 12).length);
  if (prior <= 0) return recent > 0 ? { growth: null, newDemand: true, recent, prior } : null;
  return { growth: Math.round(100 * (recent - prior) / prior), newDemand: false, recent, prior };
}

// ---- programmatic templates --------------------------------------------------------
function programmatic(rows, iso2) {
  const groups = new Map();
  const cities = cityList(iso2);
  for (const r of rows) {
    let k = ` ${r.keyword} `;
    let swapped = false;
    for (const c of cities) if (k.includes(` ${c} `)) { k = k.replace(` ${c} `, ' {city} '); swapped = true; break; }
    k = k.replace(/ \d+(k|gb|tb|inch|cc|kg|l|ml)? /g, ' {n} ').trim();
    const t = k.split(' ');
    const keysFor = swapped || k.includes('{n}') ? [k] : (t.length >= 3 ? t.map((_, i) => t.map((x, j) => j === i ? '{x}' : x).join(' ')) : []);
    for (const key of keysFor) {
      if (key.split(' ').filter(x => !x.startsWith('{')).length < 2) continue;
      const g = groups.get(key) || { template: key, members: [] };
      g.members.push(r.keyword);
      groups.set(key, g);
    }
  }
  const tpls = [...groups.values()].filter(g => new Set(g.members).size >= 5)
    .map(g => ({ ...g, members: [...new Set(g.members)] }))
    .sort((a, b) => b.members.length - a.members.length);
  // A keyword joins its largest template only.
  const seen = new Set(), out = [];
  for (const g of tpls) {
    const fresh = g.members.filter(m => !seen.has(m));
    if (fresh.length < 5) continue;
    fresh.forEach(m => seen.add(m));
    out.push({ template: g.template, members: fresh });
    if (out.length >= 25) break;
  }
  return out;
}

/* Build the universe. `ranked` = { domain: [rows from dfs.rankedKeywords / ahrefs] }. */
async function buildUniverse(ctx, { ranked = {}, gscQueries = [], gscAll = null, progress = () => {} } = {}) {
  const { project, loc, lang, cap = 1500 } = ctx;
  const seeds = project.seeds && project.seeds.length ? project.seeds.map(norm) : seedsFrom(project.narrative, project.category);
  const iso2 = ctx.iso2;
  const map = new Map();
  const notes = [];
  const safe = async (label, p) => { try { const r = await p; return r || []; } catch (e) { notes.push(`${label}: ${e.message}`); return []; } };

  progress(`Expanding ${seeds.length} narrative seeds (${[C.available().dfs && "DataForSEO", C.available().ahrefs && "Ahrefs", !C.available().dfs && C.available().keywordPlanner && "Google Keyword Planner ideas", "Google Suggest"].filter(Boolean).join(" + ")})…`);
  const jobs = [
    // Keyword Planner ideas (real Google Ads metrics) when DataForSEO is not funded.
    ...(!C.available().dfs && C.available().keywordPlanner ? [safe('keyword planner ideas', C.kp.ideas(seeds, iso2, lang, 3000)).then(r => { merge(map, r); progress(`Google Keyword Planner: ${r.length} keyword ideas with real volumes`); })] : []),
    safe('dfs ideas', C.dfs.keywordIdeas(seeds, loc, lang, 500)).then(r => merge(map, r)),
    safe('ahrefs matching', C.ahrefs.matchingTerms(seeds, iso2, 500)).then(r => merge(map, r)),
    safe('ahrefs related', C.ahrefs.relatedTerms(seeds, iso2, 300)).then(r => merge(map, r)),
    safe('trends', C.dfs.trendsRising(seeds, loc, lang)).then(r => { merge(map, r.map(x => ({ keyword: x.keyword, sources: ['trends:' + (x.growth != null ? 'rising' : 'top')] }))); for (const x of r) if (x.growth != null) { const k = map.get(norm(x.keyword)); if (k) k.trend_rising = x.growth; } })
  ];
  // Google Suggest, alphabet-expanded: free discovery of what people type, and
  // the only discovery source when no paid keyword API is funded.
  const suggestSeeds = seeds.slice(0, C.available().dfs ? 3 : 6);
  const prefixes = [];
  for (const s of suggestSeeds) {
    prefixes.push(s, ...'abcdefghijklmnopqrstuvwxyz'.split('').map(l => `${s} ${l}`), ...['how', 'what', 'best', 'which', 'why', 'is'].map(w => `${w} ${s}`));
  }
  jobs.push((async () => {
    const q = prefixes.slice();
    let n = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (q.length) {
        const pfx = q.shift();
        const r = await safe('google suggest', C.googleSuggest(pfx, lang, iso2));
        merge(map, r.map(k => ({ keyword: k, sources: ['google-suggest'] })));
        n += r.length;
      }
    }));
    progress(`Google Suggest: ${n} suggestions from ${prefixes.length} prefixes`);
  })());
  for (const s of seeds.slice(0, 6)) {
    jobs.push(safe('dfs suggestions', C.dfs.keywordSuggestions(s, loc, lang, 250)).then(r => merge(map, r)));
    jobs.push(safe('dfs related', C.dfs.relatedKeywords(s, loc, lang, 200)).then(r => merge(map, r)));
    jobs.push(safe('autocomplete', C.dfs.autocomplete(s, loc, lang)).then(r => merge(map, r.map(k => ({ keyword: k, sources: ['autocomplete'] })))));
  }
  await Promise.all(jobs);

  // Ranked keywords per domain: the brand's and every competitor's.
  for (const [domain, rows] of Object.entries(ranked)) {
    merge(map, (rows || []).map(r => ({ ...r, ranked_by: [domain], sources: [`ranked:${domain}`] })));
  }
  merge(map, gscQueries.map(q => ({ keyword: q.query, ranked_by: [ctx.domain], sources: ['gsc'] })));
  // Search Console impressions: a measured demand floor for the brand's own queries.
  // impressions for EVERY query (the full list), candidates only from the top ones
  const gscImpr = new Map((gscAll || gscQueries).map(q => [norm(q.query), Math.round(q.impressions * 30 / Math.max(1, ctx.gscDays || 28))]));

  let rows = [...map.values()];
  const synonyms = await findSynonyms(project, seeds, rows, gscImpr, ctx, notes, progress);
  const rel = relevance(seeds, project.category, rows, synonyms);
  const brandName = distinctiveName(project.brand, { domain: ctx.domain, category: project.category, seeds, rows });
  const brandToks = brandName.words;
  const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  // A misspelt brand search ("kumaki" for komaki) is still a brand search.
  const brandish = t => !brandName.strict && brandToks.some(b => (b.length >= 4 && t.includes(b)) || (b.length >= 5 && t.some(x => x.length >= 5 && Math.abs(x.length - b.length) <= 1 && lev(x, b) <= 1)));
  // Any distinctive word of a competitor's name or domain label marks its brand
  // searches ("ather scooter" for Ather Energy, "chetak price" for Bajaj Chetak).
  const NAME_FILLER = new Set('electric electrics energy mobility motor motors auto automotive technologies technology tech ev evs vehicle vehicles india limited ltd pvt private group company scooter scooters bike bikes cars'.split(' '));
  const compWords = [...new Set((project.competitors || []).flatMap(c => {
    const n = distinctiveName(c.name || '', { domain: c.domain, category: project.category, seeds, rows });
    return [...(n.strict && n.words.length > 1 ? [] : n.words), ...tokens(String(c.domain || '').split('.')[0].replace(/-/g, ' '))];
  }).filter(t => t.length >= 3 && !NAME_FILLER.has(t) && !GENERIC.has(t)))];
  const compPhrases = (project.competitors || []).map(c => distinctiveName(c.name || '', { domain: c.domain, category: project.category, seeds, rows })).filter(n => n.strict && n.words.length > 1).map(n => n.words);
  for (const r of rows) {
    const t = tokens(r.keyword);
    r.branded = !!(brandToks.length && brandToks.every(x => t.includes(x)) || r.keyword.includes(C.hostOf(ctx.domain).split('.')[0]) || brandish(t));
    r.competitor_brand = compWords.some(w => t.includes(w) || (w.length >= 5 && t.some(x => x.length >= 5 && Math.abs(x.length - w.length) <= 1 && lev(x, w) <= 1))) || compPhrases.some(w => w.every(x => t.includes(x)));
    r.tier = r.branded ? 1 : rel(r);
    if (!r.branded && OTHER_MARKET.test(r.keyword)) r.offcategory = 'other_market';
  }
  // The brand's own top non-brand Search Console queries are demand it already
  // competes for: one sharing a category word is on topic ("electric scooty",
  // thousands of clicks) even when its wording is not the category's.
  const core = new Set([project.category, ...seeds].flatMap(topicalWords));
  const topGsc = gscQueries.filter(q => (q.clicks || 0) >= 50).sort((a, b) => (b.clicks || 0) - (a.clicks || 0));
  let lifted = 0;
  for (const q of topGsc) {
    const r = map.get(norm(q.query));
    if (!r || r.branded || r.competitor_brand || r.tier !== 0 || lifted >= 25) continue;
    if (!tokens(r.keyword).some(t => core.has(synonyms[t] || t))) continue;
    r.tier = 1; r.tier_reason = `top Search Console query (${Math.round(q.clicks)} clicks)`; lifted++;
  }
  if (lifted) notes.push(`${lifted} of the brand's top non-brand Search Console queries were added as on-topic: ${topGsc.filter(q => (map.get(norm(q.query)) || {}).tier_reason).slice(0, 6).map(q => `"${norm(q.query)}" (${Math.round(q.clicks)} clicks)`).join(', ')}.`);
  // GSC queries with no topical link to the narrative stay in the universe only
  // as context (tier 0) — they are never tracked for SOV or picked for strategy.
  rows = rows.filter(r => r.tier > 0 || r.sources.includes('gsc'));
  for (const r of rows) if (r.tier === 0 || tokens(r.keyword).filter(x => !/^\d+$/.test(x)).length === 0) r.offtopic = true;
  progress(`Universe: ${rows.length} relevant keywords from ${map.size} candidates`);

  // Location keywords: primaries × the country's main cities, kept ONLY if
  // Google Ads volume confirms people search them.
  const heads = rows.filter(r => !r.branded && !hasPlace(r.keyword, iso2) && r.keyword.split(' ').length <= 3 && r.tier === 1)
    .sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 5).map(r => r.keyword);
  const cand = [];
  for (const h of heads) for (const c of cityList(iso2).slice(0, 14)) cand.push(`${h} in ${c}`, `${h} ${c}`);
  cand.push(...heads.map(h => `${h} near me`));
  const fresh = cand.filter(k => !map.has(k));
  if (fresh.length && (C.available().dfs || C.available().keywordPlanner)) {
    const vol = await safe('location volumes', C.available().dfs ? C.dfs.searchVolume(fresh.slice(0, 700), loc, lang) : C.kp.volumes(fresh.slice(0, 700), iso2, lang));
    for (const [k, v] of Object.entries(vol || {})) if (v.volume > 0) rows.push({ keyword: k, volume: v.volume, cpc: v.cpc, monthly: v.monthly, sources: ['generated:location'], tier: 1, generated: true });
  }

  // Fill missing volumes / KD / intent in bulk.
  // Every keyword gets Google Ads' LIVE volume (+ 12 months) when DataForSEO is
  // funded — database figures from keyword ideas / ranked lists can be months old.
  const needVol = (C.available().dfs ? rows : rows.filter(r => r.volume == null || !r.monthly)).map(r => r.keyword).slice(0, 3000);
  if (needVol.length && !C.available().dfs && C.available().keywordPlanner) {
    progress(`Google Keyword Planner volumes + 12-month history for ${needVol.length} keywords…`);
    const v = await safe('keyword planner volumes', C.kp.volumes(needVol, iso2, lang));
    let filled = 0;
    for (const r of rows) {
      const x = v && v[r.keyword];
      if (!x) continue;
      if (r.volume == null && x.volume != null) { r.volume = x.volume; filled++; }
      if (!r.monthly && x.monthly) r.monthly = x.monthly;
      for (const f of ['cpc', 'kd', 'competition']) if (r[f] == null && x[f] != null) r[f] = x[f];
      if (!r.intent && x.intent) r.intent = x.intent;
      if (x.trend != null) r.trend_yoy = x.trend;
      if (!r.sources.includes('keyword-planner')) r.sources.push('keyword-planner');
    }
    progress(`Keyword Planner returned volumes for ${filled} of ${needVol.length} keywords`);
  }
  if (needVol.length && C.available().dfs) {
    progress(`Fetching Google Ads volumes + 12-month trend for ${needVol.length} keywords…`);
    const v = await safe('volumes', C.dfs.searchVolume(needVol, loc, lang));
    let live = 0;
    for (const r of rows) { const x = v && v[r.keyword]; if (x && x.volume != null) { r.volume = x.volume; if (x.monthly && x.monthly.length) r.monthly = x.monthly; if (x.cpc != null) r.cpc = x.cpc; r.volume_live = true; live++; } }
    progress(`Google Ads live volumes for ${live} of ${needVol.length} keywords`);
  }
  for (const r of rows) if (gscImpr.get(r.keyword)) r.impressions = gscImpr.get(r.keyword);
  for (const r of rows) if (r.volume == null && r.impressions) { r.volume_proxy = r.impressions; r.volume_source = 'search console impressions/mo (proxy)'; }
  for (const r of rows) if (r.volume != null) r.volume_source = r.volume_live ? 'google ads (live)' : 'google ads volume (database)';
  const measured = rows.filter(r => r.volume != null).length;
  // With no volume source funded, keep relevant keywords without volume rather
  // than dropping the whole universe — they are tracked with a flat weight and
  // labelled as such.
  if (measured / Math.max(1, rows.length) > 0.3) rows = rows.filter(r => (r.volume || 0) > 0 || r.volume_proxy || r.sources.includes('gsc') || (r.ranked_by || []).length);
  rows.sort((a, b) => (a.tier - b.tier) || (weight(b) - weight(a)));
  // Close variants merge later and shrink the list, so the cut is taken generously here, and every
  // keyword the brand itself ranks for stays whatever its size: the brand's own position on a small
  // keyword is what striking-distance opportunities are made of.
  const room = Math.round(cap * 1.4), over = rows.slice(room).filter(r => (r.ranked_by || []).includes(ctx.domain)).slice(0, 1500);
  if (rows.length > room + over.length) notes.push(`Keyword universe: ${rows.length - room - over.length} lower-demand keywords that the brand does not rank for were left out (limit ${cap}).`);
  rows = [...rows.slice(0, room), ...over];
  const needKd = rows.filter(r => r.kd == null).map(r => r.keyword);
  if (needKd.length && C.available().dfs) {
    const kd = await safe('difficulty', C.dfs.bulkDifficulty(needKd, loc, lang));
    for (const r of rows) if (r.kd == null && kd[r.keyword] != null) r.kd = kd[r.keyword];
  }
  const needIntent = rows.filter(r => !r.intent).map(r => r.keyword);
  if (needIntent.length && C.available().dfs) {
    const it = await safe('intent', C.dfs.searchIntent(needIntent, lang));
    for (const r of rows) if (!r.intent && it[r.keyword]) r.intent = it[r.keyword];
  }

  await brandModelScan(rows, project, notes, progress);

  // Close variants: Keyword Planner reports one figure for a whole group of near-
  // identical searches ("electric scooter", "scooter electric", "electric scooter
  // scooter" all = 550,000). Counting each would multiply demand, so each group
  // keeps ONE representative (the shortest wording, ties → most impressions) and
  // the rest are recorded as its variants.
  // Two tests, either is enough: (a) the same words in any order with the same
  // volume; (b) the SAME 12-month series and volume and at least one shared
  // topical word — Google Ads volumes are rounded to fixed steps, so a shared
  // figure alone proves nothing, but twelve identical monthly figures do
  // ("cool electric scooter" = "best electric scooter" = 33,100 every month).
  const merged = mergeVariants(rows, seeds);
  rows = rows.filter(r => !r.variant_of);
  if (merged) notes.push(`${merged} close-variant keywords merged into their group (Keyword Planner gives a group one volume; counting each would multiply demand).`);
  classify(rows, { seeds, iso2, projectId: ctx.projectId, gscNew: ctx.gscNew || new Set() });
  const tpls = programmatic(rows.filter(r => !r.branded && !r.competitor_brand), iso2);
  const inTpl = new Map();
  for (const t of tpls) for (const m of t.members) inTpl.set(m, t.template);
  for (const r of rows) if (inTpl.has(r.keyword)) { r.classes.push('programmatic'); r.template = inTpl.get(r.keyword); }
  for (const t of tpls) t.volume = t.members.reduce((s, m) => s + ((rows.find(r => r.keyword === m) || {}).volume || 0), 0);

  const coverage = { measured: rows.filter(r => r.volume != null).length, source: C.available().dfs ? 'DataForSEO (Google Ads)' : C.available().keywordPlanner ? 'Google Keyword Planner via Apify' : 'none', proxy: rows.filter(r => r.volume == null && r.volume_proxy).length, unmeasured: rows.filter(r => r.volume == null && !r.volume_proxy).length };
  if (coverage.measured < rows.length) notes.push(`${coverage.measured} of ${rows.length} keywords have a measured Google Ads volume (${coverage.source}); the other ${rows.length - coverage.measured} have none in Keyword Planner and are excluded from share of voice.`);
  return { rows, seeds, templates: tpls, notes, sources: summariseSources(rows), coverage };
}

// Close variants: Keyword Planner reports one figure for a whole group of near-
// identical searches; each group keeps ONE representative row and the rest are
// recorded as its variants (row.variants / row.variant_of). Returns how many merged.
function mergeVariants(rows, seeds = []) {
  const vkey = r => [...new Set(tokens(r.keyword).filter(t => !['e', 'and', 'with', 'for'].includes(t)))].sort().join(' ');
  const series = r => Array.isArray(r.monthly) && r.monthly.length >= 12 && r.monthly.some(m => m.v > 0)
    ? [...r.monthly].sort((a, b) => (a.y - b.y) || (a.m - b.m)).slice(-12).map(m => m.v).join(',') : null;
  const groups = new Map();
  const parent = new Map(rows.map(r => [r, r]));
  const find = r => { while (parent.get(r) !== r) r = parent.get(r); return r; };
  const unite = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent.set(y, x); };
  const byKey = new Map(), bySeries = new Map();
  for (const r of rows) {
    if (r.volume == null) continue;
    const k1 = vkey(r) + '|' + r.volume;
    if (byKey.has(k1)) unite(byKey.get(k1), r); else byKey.set(k1, r);
    const sr = series(r);
    if (sr) { const k2 = sr + '|' + r.volume; (bySeries.get(k2) || bySeries.set(k2, []).get(k2)).push(r); }
  }
  const topicalOf = r => tokens(r.keyword).filter(t => !GENERIC.has(t) && !/^\d+$/.test(t));
  // Google Ads also groups spellings and spacings ("scooty" / "scooter",
  // "e scooty" / "escooter") that share no word: within two letters counts too,
  // but only on a series that actually varies (a flat 1,000 every month is a
  // rounding step, not a fingerprint).
  const varies = r => new Set(series(r).split(',')).size >= 3;
  const joined = r => norm(r.keyword).replace(/\s+/g, '');
  const sameWords = (x, y) => { const a = new Set(topicalOf(x)); return topicalOf(y).some(t => a.has(t)); };
  const respelt = (x, y) => varies(x) && (nearSpelling(joined(x), joined(y)) || topicalOf(x).some(t => topicalOf(y).some(u => nearSpelling(t, u))));
  for (const g of bySeries.values()) for (let i = 1; i < g.length; i++) for (let j = 0; j < i; j++) {
    if (sameWords(g[j], g[i]) || respelt(g[j], g[i])) { unite(g[j], g[i]); break; }
  }
  for (const r of rows) { if (r.volume == null) continue; const root = find(r); (groups.get(root) || groups.set(root, []).get(root)).push(r); }
  let merged = 0;
  for (const g of groups.values()) {
    if (g.length < 2 || g[0].volume == null) continue;
    // Representative: the narrative's own seed wording, then an on-topic one,
    // then the shortest, then the one the brand already gets impressions for.
    const seedSet = new Set(seeds);
    g.sort((a, b) => (seedSet.has(b.keyword) - seedSet.has(a.keyword)) || ((a.tier || 9) - (b.tier || 9)) || a.keyword.split(' ').length - b.keyword.split(' ').length || (b.impressions || 0) - (a.impressions || 0) || a.keyword.length - b.keyword.length);
    g[0].variants = g.slice(1).map(x => x.keyword);
    for (const x of g.slice(1)) { x.variant_of = g[0].keyword; merged++; }
  }
  return merged;
}
// Two spellings within two edits that start alike ("scooty" ~ "scooter").
function nearSpelling(a, b) {
  if (a === b || Math.min(a.length, b.length) < 5 || a.slice(0, 3) !== b.slice(0, 3) || Math.abs(a.length - b.length) > 2) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] <= 2;
}

function classify(rows, { seeds, iso2, projectId, gscNew }) {
  const relevantVols = rows.filter(r => !r.branded && (r.volume ?? r.volume_proxy)).map(r => r.volume ?? r.volume_proxy).sort((a, b) => a - b);
  const q = p => relevantVols.length ? relevantVols[Math.floor(relevantVols.length * p)] : 0;
  const p75 = q(0.75), p35 = q(0.35);
  const seedSet = new Set(seeds);
  // Keywords this project has seen in any previous run — "new" means new to the data.
  let previously = new Set();
  try {
    if (projectId) previously = new Set(db.db.prepare('SELECT DISTINCT k.keyword FROM keywords k JOIN runs r ON r.id = k.run_id WHERE r.project_id = ?').all(projectId).map(x => x.keyword));
  } catch { /* first run */ }
  const primaries = [];
  for (const r of rows) {
    const c = [];
    const words = r.keyword.split(' ').length;
    const g = monthlyGrowth(r.monthly);
    r.trend = g ? g.growth : null;
    if (r.branded) c.push('branded');
    if (r.competitor_brand) c.push('competitor_brand');
    // Kept for context but never demand: labelled for what they are, not as
    // "primary"/"secondary" ("photo" with 2.7M searches is not the narrative).
    if (r.offtopic && !r.branded) { r.classes = ['off_topic']; continue; }
    if (r.other_brand) c.push('other_brand');
    if (r.offcategory) c.push('off_category');
    if (r.other_brand || r.offcategory) { r.classes = c; continue; }
    if (seedSet.has(r.keyword)) c.push('primary', 'seed');
    else if (!r.branded && !r.competitor_brand && words <= 3 && r.tier === 1 && (relevantVols.length ? (r.volume ?? r.volume_proxy ?? 0) >= p75 && p75 > 0 : words <= 2)) c.push('primary');
    if (c.includes('primary')) primaries.push(tokens(r.keyword));
    r.classes = c;
  }
  for (const r of rows) {
    const c = r.classes;
    if (c.includes('off_topic') || c.includes('other_brand') || c.includes('off_category')) continue;
    const words = r.keyword.split(' ').length;
    const t = tokens(r.keyword);
    if (!c.includes('primary') && !r.branded) {
      if (words >= 4 || ((r.volume ?? r.volume_proxy) != null && (r.volume ?? r.volume_proxy) <= p35)) c.push('long_tail');
      else if (primaries.some(p => p.every(x => t.includes(x)))) c.push('secondary');
      else c.push('secondary');
    }
    if (QUESTION.test(r.keyword) || r.sources.includes('paa')) c.push('question');
    const g = monthlyGrowth(r.monthly);
    if ((g && g.growth != null && g.growth >= 30 && (r.volume || 0) >= 20) || (r.trend_yoy != null && r.trend_yoy >= 50 && (r.volume || 0) >= 50) || r.trend_rising != null) c.push('emerging');
    if ((g && g.newDemand) || gscNew.has(r.keyword) || (previously.size && !previously.has(r.keyword) && (r.ranked_by || []).length)) c.push('new');
    const place = hasPlace(r.keyword, iso2);
    if (place) { c.push('location'); r.place = place; }
    const types = (r.serp_types || []).join(' ');
    // Merchant: an intent API says transactional/commercial + a buying modifier,
    // or the SERP shows shopping units; with no intent data, only unambiguous
    // purchase modifiers count.
    if (/transactional|commercial/.test(r.intent || '') && MERCHANT.test(r.keyword) || /shopping|popular_products|commercial_units|product_considerations/.test(types)
      || (!r.intent && /\b(buy|price|prices|cost|emi|on road|ex showroom|showroom|dealer|dealers|offer|offers|discount|sale|cheapest|under \d+|below \d+|for sale|booking|book)\b/.test(r.keyword))) c.push('merchant');
    r.classes = [...new Set(c)];
  }
}

function summariseSources(rows) {
  const out = {};
  for (const r of rows) for (const s of r.sources) { const k = s.split(':')[0] === 'ranked' ? 'ranked' : s; out[k] = (out[k] || 0) + 1; }
  return out;
}

/* ---- clustering ----------------------------------------------------------------
   HEAD-ANCHORED, never chained. Keywords are taken in descending demand; each
   joins the first existing head whose top-10 shares ≥4 URLs with its own (same
   intent per Google), otherwise the most specific head whose tokens it fully
   contains, otherwise it becomes a head. Union-find chaining was tried first
   and collapsed a whole EV market into one 422-keyword cluster, because every
   EV SERP shares the same few big sites. */
function cluster(rows, serps = {}) {
  const sorted = [...rows].sort((a, b) => weight(b) - weight(a));
  const urls = new Map();
  for (const r of rows) { const s = serps[r.keyword]; if (s && s.organic && s.organic.length >= 5) urls.set(r.keyword, new Set(s.organic.slice(0, 10).map(o => (/^https?:\/\/[^/]+\/?$/.test(String(o.url)) ? `${o.domain}|${o.title}` : String(o.url).replace(/[?#].*$/, ''))))); }
  const heads = [];   // { kw, toks:Set, urls:Set|null, members:[] }
  for (const r of sorted) {
    const toks = new Set(tokens(r.keyword));
    const u = urls.get(r.keyword) || null;
    let home = null;
    if (u) for (const h of heads) { if (!h.urls) continue; let n = 0; for (const x of u) if (h.urls.has(x)) n++; if (n >= 4) { home = h; break; } }
    if (!home && toks.size) {
      let best = null;
      for (const h of heads) if (h.toks.size && [...h.toks].every(t => toks.has(t)) && (!best || h.toks.size > best.toks.size)) best = h;
      // A one-token head ("scooter") would swallow everything; require 2+ tokens unless exact.
      if (best && (best.toks.size >= 2 || toks.size === 1)) home = best;
    }
    if (home) home.members.push(r);
    else heads.push({ kw: r.keyword, toks, urls: u, members: [r] });
  }
  const clusters = heads.map(h => {
    for (const m of h.members) m.cluster = h.kw;
    return { name: h.kw, size: h.members.length, volume: h.members.reduce((s, m) => s + weight(m), 0), measured: h.members.some(m => m.volume != null),
      keywords: h.members.map(m => m.keyword), serp_based: !!h.urls };
  });
  return clusters.sort((a, b) => b.volume - a.volume);
}

module.exports = { distinctiveName, mergeVariants, nearSpelling, brandModelScan, GENERIC, relevance, buildUniverse, classify, cluster, seedsFrom, norm, tokens, hasPlace, monthlyGrowth, programmatic, cityList, weight };
