// WHERE IS THIS CREATOR? Evidence for EVERY country (not only the campaign's),
// so a creator who is clearly elsewhere is recognised as elsewhere, not just
// "unverified". Every point of evidence is written down.
//
//   signal                                         weight (per country)
//   Instagram "Account based in" (About section)    7
//   country on the profile (YouTube channel, …)     6
//   AI location reader, quote-verified              high 4 · medium 2.5 · low 1
//   post locations (named places / country codes)   2 each, ≤ 6
//   bio: country name, flag emoji, big city         3
//   phone / WhatsApp country code in the bio        2.5
//   website domain (.in, .ae, .co.uk …)             1.5
//   script of the captions (Kannada → India …)      1.5
//   caption mentions of places                      0.6 each, ≤ 1.8
//   the market whose search found them              0.5
//
//   confirmed  campaign country ≥ 5 and clearly ahead of any other country
//   likely     campaign country ≥ 2.5 and ≥ 1.5× the next
//   outside    another country ≥ 3 and ahead of the campaign countries
//   unverified everything else
const G = require('./geo');
const R = require('./regions');
const CT = require('./contacts');

// flag emoji → ISO2 (regional indicator pairs)
function flags(text) { const out = []; for (const m of String(text || '').matchAll(/([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu)) out.push(String.fromCharCode(m[1].codePointAt(0) - 0x1F1E6 + 65, m[2].codePointAt(0) - 0x1F1E6 + 65).toLowerCase()); return out; }
const TLD = { in: 'in', ae: 'ae', sa: 'sa', qa: 'qa', kw: 'kw', bh: 'bh', om: 'om', 'co.uk': 'gb', uk: 'gb', 'com.au': 'au', au: 'au', ca: 'ca', de: 'de', fr: 'fr', es: 'es', it: 'it', nl: 'nl', se: 'se', pl: 'pl', 'com.tr': 'tr', 'com.br': 'br', br: 'br', mx: 'mx', 'com.mx': 'mx', ar: 'ar', co: null, cl: 'cl', za: 'za', 'co.za': 'za', ng: 'ng', ke: 'ke', 'co.ke': 'ke', eg: 'eg', pk: 'pk', bd: 'bd', lk: 'lk', sg: 'sg', 'com.sg': 'sg', my: 'my', 'com.my': 'my', id: 'id', 'co.id': 'id', th: 'th', 'co.th': 'th', ph: 'ph', 'com.ph': 'ph', vn: 'vn', jp: 'jp', 'co.jp': 'jp', kr: 'kr', 'co.kr': 'kr', nz: 'nz', 'co.nz': 'nz', ie: 'ie' };
const DIAL = [['971', 'ae'], ['966', 'sa'], ['974', 'qa'], ['965', 'kw'], ['973', 'bh'], ['968', 'om'], ['91', 'in'], ['92', 'pk'], ['880', 'bd'], ['94', 'lk'], ['65', 'sg'], ['60', 'my'], ['62', 'id'], ['66', 'th'], ['63', 'ph'], ['84', 'vn'], ['81', 'jp'], ['82', 'kr'], ['44', 'gb'], ['61', 'au'], ['64', 'nz'], ['353', 'ie'], ['49', 'de'], ['33', 'fr'], ['34', 'es'], ['39', 'it'], ['31', 'nl'], ['46', 'se'], ['48', 'pl'], ['90', 'tr'], ['55', 'br'], ['52', 'mx'], ['54', 'ar'], ['57', 'co'], ['56', 'cl'], ['27', 'za'], ['234', 'ng'], ['254', 'ke'], ['20', 'eg'], ['1', 'us']];
// scripts that place a creator (country, and for India a state)
const SCRIPTS = [[/[ಀ-೿]/, 'in', 'Karnataka', 'Kannada'], [/[஀-௿]/, 'in', 'Tamil Nadu', 'Tamil'], [/[ఀ-౿]/, 'in', null, 'Telugu'], [/[ഀ-ൿ]/, 'in', 'Kerala', 'Malayalam'],
  [/[ঀ-৿]/, null, null, 'Bengali'], [/[઀-૿]/, 'in', 'Gujarat', 'Gujarati'], [/[਀-੿]/, 'in', 'Punjab', 'Gurmukhi'], [/[଀-୿]/, 'in', 'Odisha', 'Odia'], [/[ऀ-ॿ]/, 'in', null, 'Devanagari'],
  [/[฀-๿]/, 'th', null, 'Thai'], [/[가-힯]/, 'kr', null, 'Hangul'], [/[぀-ヿ]/, 'jp', null, 'Japanese kana']];
const ALL = G.MARKETS;
const byIso = iso => ALL.find(m => m.iso2 === iso) || (String(iso).startsWith('other:') ? { name: String(iso).slice(6), iso2: iso } : null);

// One place string → the country (and state/city) it names, among the markets we know.
function placeCountry(text, prefer = []) {
  const low = String(text || '').toLowerCase();
  if (!low.trim()) return null;
  if (/^[a-z]{2}$/i.test(String(text).trim())) { const m = byIso(String(text).trim().toLowerCase()); return m ? { iso2: m.iso2, how: `country code ${text}` } : null; }
  for (const m of [...prefer, ...ALL.filter(x => !prefer.includes(x))]) {
    if (G.placeWords(m).some(w => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(low))) return { iso2: m.iso2, how: m.name };
  }
  for (const m of [...prefer, ...ALL.filter(x => !prefer.includes(x))]) {
    const parts = low.split(/[,·|/–-]/).map(s => s.trim()).filter(s => s.length >= 4);
    for (const p of parts) { const r = R.resolve(m.name, p); if (r) return { iso2: m.iso2, how: r.kind === 'city' ? `${r.name}, ${r.state}` : r.name, state: r.state, city: r.kind === 'city' ? r.name : null }; }
  }
  return null;
}

/* c: a measured profile (+ optional c.ig_country, c.llm_geo); brief: geos/regions. */
function locate(c, brief) {
  const markets = (brief.geos || []).map(G.market).filter(Boolean);
  const want = new Set(markets.map(m => m.iso2));
  // RES = residence evidence (where they live: profile records, bio, phone, website, AI reader);
  // the rest is activity (where they post from) — travel creators post from everywhere.
  const S = new Map(); const RES = new Map(); const ev = new Map();
  const add = (iso, w, why, res = false) => { if (!iso) return; S.set(iso, (S.get(iso) || 0) + w); if (res) RES.set(iso, (RES.get(iso) || 0) + w); const e = ev.get(iso) || []; if (e.length < 8 && !e.includes(why)) e.push(why); ev.set(iso, e); };
  const posts = (c.posts || []).slice(0, 15);
  // 1. platform facts
  if (c.ig_country) { const m = G.market(c.ig_country); if (m) add(m.iso2, 7, `Instagram: account based in ${c.ig_country}`, true); }
  const explicit = c.country || c.region || null;
  if (explicit) { const m = G.market(explicit) || (/^[a-z]{2}$/i.test(explicit) ? byIso(explicit.toLowerCase()) : null); if (m) add(m.iso2, 6, `country on the profile: ${explicit}`, true); }
  // 2. post locations
  const locs = posts.filter(p => p.location).map(p => ({ p, pc: placeCountry(p.location, markets) })).filter(x => x.pc);
  const locCountries = new Set(locs.map(x => x.pc.iso2));
  const travel = locCountries.size >= 3;   // posts from 3+ countries: a traveller — locations say little about home
  const locCount = new Map();
  for (const { pc } of locs) { const k = locCount.get(pc.iso2) || 0; if (k < 3) add(pc.iso2, travel ? 0.6 : 1.5, `post located in ${pc.how}${travel ? ' (posts from several countries)' : ''}`); locCount.set(pc.iso2, k + 1); }
  // 3. bio: flags, country/city names
  const bio = `${c.bio || ''} ${c.address || ''}`;
  const fl = [...new Set(flags(bio))];
  // one flag = home; several flags = places visited (travel bios)
  for (const f of fl) fl.length === 1 ? add(f, 3, `bio flag ${f.toUpperCase()}`, true) : add(f, 0.8, `bio flag ${f.toUpperCase()} (one of ${fl.length} flags)`);
  const bpc = placeCountry(bio, markets); if (bpc) add(bpc.iso2, 3, `bio mentions ${bpc.how}`, true);
  // 4. phone codes in what they publish
  const ct = CT.fromProfile(c);
  for (const ph of [...ct.phones, ...ct.whatsapp]) { const d = ph.value.replace(/^\+/, ''); if (!ph.value.startsWith('+') && !/^(91|971|966|44|1)\d{9,}/.test(d)) continue; const hit = DIAL.find(([code]) => d.startsWith(code)); if (hit) add(hit[1], 2.5, `phone code +${hit[0]}`, true); }
  // 5. website domain
  for (const u of [c.external_url, ...(c.links || [])].filter(Boolean)) { try { const h = new URL(u).hostname; const t = Object.keys(TLD).sort((a, b) => b.length - a.length).find(k => h.endsWith(`.${k}`)); if (t && TLD[t]) { add(TLD[t], 1.5, `website domain .${t}`, true); break; } } catch { /* not a URL */ } }
  // 6. script of the captions
  const capText = posts.map(p => p.caption || '').join(' ');
  for (const [re, iso, , name] of SCRIPTS) { const n = posts.filter(p => re.test(p.caption || '')).length; if (iso && n >= 2) { add(iso, 1.5, `${n} captions in ${name} script`); break; } }
  // 7. caption place mentions (weak, capped)
  const capHits = new Map();
  for (const p of posts) { const pc = placeCountry(p.caption, markets); if (pc && pc.iso2) capHits.set(pc.iso2, (capHits.get(pc.iso2) || 0) + 1); }
  for (const [iso, n] of capHits) if (n >= 2) add(iso, Math.min(1.8, n * 0.6), `${n} captions mention places in ${(byIso(iso) || {}).name || iso.toUpperCase()}`);
  // 8. AI reader (quote-verified before it gets here)
  if (c.llm_geo && c.llm_geo.iso2) add(c.llm_geo.iso2, { high: 4, medium: 2.5, low: 1 }[c.llm_geo.confidence] || 0, `AI reader (${c.llm_geo.confidence}): "${(c.llm_geo.quotes || [])[0] || ''}"`, c.llm_geo.confidence !== 'low');
  // 9. which market's search found them
  for (const mk of new Set((c.sources || []).map(s => s.market).filter(Boolean))) { const m = G.market(mk); if (m) add(m.iso2, 0.5, `found by a ${m.name} search`); }

  const ranked = [...S.entries()].sort((a, b) => b[1] - a[1]);
  const bestIn = ranked.find(([iso]) => want.has(iso)), bestOut = ranked.find(([iso]) => !want.has(iso));
  const inScore = bestIn ? bestIn[1] : 0, outScore = bestOut ? bestOut[1] : 0;
  const inRes = bestIn ? (RES.get(bestIn[0]) || 0) : 0;
  const resOut = [...RES.entries()].filter(([iso]) => !want.has(iso)).sort((a, b) => b[1] - a[1])[0];
  const outRes = resOut ? resOut[1] : 0;
  let match = 'unverified';
  // confirmed needs residence evidence (or overwhelming activity); "outside" needs RESIDENCE evidence elsewhere — never travel posts alone.
  if (bestIn && inScore >= 5 && inScore >= outScore + 2 && (inRes >= 3 || inScore >= 7) && inRes >= outRes) match = 'confirmed';
  else if (bestIn && inScore >= 2.5 && inScore >= outScore * 1.5 && inRes >= outRes) match = 'likely';
  else if (resOut && outRes >= 3 && outRes >= inRes + 2) match = 'outside';   // close calls stay unverified for Instagram's record and the AI reader
  if (c.ig_country && bestIn && G.market(c.ig_country) && G.market(c.ig_country).iso2 === bestIn[0]) match = 'confirmed';   // Instagram's own record
  if (c.ig_country && G.market(c.ig_country) && !want.has(G.market(c.ig_country).iso2) && inScore < 6) match = 'outside';
  const market = bestIn ? (byIso(bestIn[0]) || {}).name : (markets[0] || {}).name || null;
  const geo = { match, score: Math.round(inScore * 10) / 10, market, country_scores: ranked.slice(0, 4).map(([iso, s]) => ({ country: (byIso(iso) || {}).name || iso.toUpperCase(), score: Math.round(s * 10) / 10, in_campaign: want.has(iso) })),
    evidence: [...(bestIn ? ev.get(bestIn[0]) : []), ...(match === 'outside' && resOut ? ev.get(resOut[0]).map(e => `elsewhere — ${e}`) : [])], elsewhere: resOut && outRes >= 3 ? (byIso(resOut[0]) || {}).name || resOut[0].toUpperCase() : null, traveller: travel || undefined };

  // State / city inside the matched country
  if (match !== 'outside' && market) {
    const scriptState = (() => { for (const [re, iso, st, name] of SCRIPTS) { if (st && iso === (G.market(market) || {}).iso2 && posts.filter(p => re.test(p.caption || '')).length >= 2) return { st, name }; } return null; })();
    const st = R.detect(market, { locations: posts.map(p => p.location).filter(Boolean), bio, captions: posts.map(p => p.caption), explicit: c.city || (c.llm_geo && c.llm_geo.iso2 === (G.market(market) || {}).iso2 ? (c.llm_geo.city || c.llm_geo.state) : null) });
    // merge in the AI reader's state and the script hint as extra evidence
    const cands = new Map(st.ranked.map(x => [x.state, { ...x }]));
    const bump = (state, w, why, city) => { if (!state) return; const x = cands.get(state) || { state, city: null, weight: 0, evidence: [] }; x.weight += w; x.evidence = [...x.evidence, why].slice(0, 5); if (city && !x.city) x.city = city; cands.set(state, x); };
    if (c.llm_geo && c.llm_geo.state && c.llm_geo.iso2 === (G.market(market) || {}).iso2) bump(c.llm_geo.state, { high: 3, medium: 2, low: 0.8 }[c.llm_geo.confidence] || 0, `AI reader: "${(c.llm_geo.quotes || [])[0] || ''}"`, c.llm_geo.city);
    if (scriptState) bump(scriptState.st, 1.5, `captions in ${scriptState.name} script`);
    const sr = [...cands.values()].sort((a, b) => b.weight - a.weight);
    const top = sr[0];
    const clear = top && top.weight >= 2.5 && (!sr[1] || top.weight >= sr[1].weight * 1.6);
    geo.state = clear ? top.state : null; geo.city = clear ? top.city : null; geo.state_confidence = clear ? (top.weight >= 5 ? 'confirmed' : 'likely') : null;
    geo.state_evidence = top ? top.evidence : []; geo.state_candidates = sr.slice(0, 3).map(x => ({ state: x.state, city: x.city, weight: Math.round(x.weight * 10) / 10 }));
    if (geo.state) geo.evidence.push(`state: ${geo.state}${geo.city ? ` (${geo.city})` : ''} — ${geo.state_evidence.join('; ')}`);
    const wantPl = (brief.regions || {})[market] || [];
    if (wantPl.length) {
      const states = new Set(wantPl.map(w => w.state)), cities = new Set(wantPl.filter(w => w.kind === 'city').map(w => w.name));
      const stateOk = geo.state && states.has(geo.state);
      // A city asked for: the creator's city must be it, or the city must be unknown inside its state.
      const cityAsked = wantPl.some(w => w.kind === 'city' && w.state === geo.state);
      const stateAsked = wantPl.some(w => w.kind === 'state' && w.state === geo.state);
      geo.region_match = !geo.state ? 'unknown' : !stateOk ? 'elsewhere' : stateAsked ? 'in state' : (geo.city && cities.has(geo.city)) ? 'in city' : (geo.city ? 'elsewhere' : 'in state (city not evidenced)');
    }
  }
  return geo;
}

/* Who needs a closer read: not confirmed at country level, or a state asked for and not clear. */
function needsReader(geo, brief) {
  const regions = Object.keys(brief.regions || {}).length > 0;
  return geo.match !== 'confirmed' || (regions && (!geo.state || geo.state_confidence !== 'confirmed'));
}

module.exports = { locate, needsReader, placeCountry, flags };
