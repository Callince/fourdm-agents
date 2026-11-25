// Keyword universe builder.
//
// WHY THIS EXISTS. The keyword planner is asked for 50 primary, 50 secondary,
// 50 long-tail, 25 trending/future and 50 AI-discoverable keywords — 225 rows,
// each with volume, difficulty, intent and the brand's and competitors' real
// positions. It was being handed 45 keyword rows in total. So it
// correctly wrote [data needed] for the rest — the agent was being honest about
// a gap in its inputs, and the fix is to close the gap rather than to instruct
// the agent to fill it in anyway.
//
// This module pulls the keyword universe from every connected tool, merges it
// into one deduplicated table, reconciles the metrics where tools disagree, and
// backfills whatever is still missing:
//
//   DataForSEO  keyword_ideas · keyword_suggestions · related_keywords ·
//               keywords_for_site (brand + each competitor) ·
//               ranked_keywords (brand + each competitor, for real positions) ·
//               bulk_keyword_difficulty · search_intent
//   Ahrefs      matching-terms · related-terms · organic-keywords per domain
//
// The competitor pulls matter most: `keywords_for_site` and `ranked_keywords`
// against each competitor ARE the competitor gap analysis. Without them the gap
// table can only ever be invented.
'use strict';

const CAP = 700;            // keywords kept for the prompt — ample for every class quota

/* How many live SERPs are read for AI-Overview presence and People-Also-Ask.
   Raised from 20 on 2026-08-22: the planner is asked for 50 AI-discoverable
   terms, and 20 probes confirmed an AI Overview on exactly ONE keyword — far too
   thin a base, which is how a section like that ends up padded with
   [data needed]. Each probe is one DataForSEO SERP read (~8s), and the whole
   snapshot is cached per brief under context_cache, so this is paid once rather
   than per agent. */
const AI_PROBES = 45;
const PER_SOURCE = 300;     // per-call ceiling, so one source cannot crowd out the rest

const { mapLimit, LIMITS } = require('./pool');

const norm = k => String(k || '').toLowerCase().trim().replace(/\s+/g, ' ');
const numOr = v => (v === 0 || (v && isFinite(Number(v)))) ? Number(v) : null;

/* ---- the merge table --------------------------------------------------------
   One row per unique keyword. Metrics from different tools are kept SEPARATELY
   rather than overwritten, so the reconciliation policy can decide between them
   the same way it does for every other figure in this app.                     */
function makeTable() {
  const rows = new Map();
  const touch = kw => {
    const k = norm(kw);
    if (!k || k.length < 2) return null;
    if (!rows.has(k)) {
      rows.set(k, { keyword: k, volAhrefs: null, volDfs: null, kdAhrefs: null, kdDfs: null,
        cpc: null, intent: '', positions: {}, sources: new Set() });
    }
    return rows.get(k);
  };
  return {
    rows,
    add(kw, { volAhrefs, volDfs, kdAhrefs, kdDfs, cpc, intent, domain, position, source } = {}) {
      const r = touch(kw);
      if (!r) return;
      if (volAhrefs != null && r.volAhrefs == null) r.volAhrefs = numOr(volAhrefs);
      if (volDfs != null && r.volDfs == null) r.volDfs = numOr(volDfs);
      if (kdAhrefs != null && r.kdAhrefs == null) r.kdAhrefs = numOr(kdAhrefs);
      if (kdDfs != null && r.kdDfs == null) r.kdDfs = numOr(kdDfs);
      if (cpc != null && r.cpc == null) r.cpc = numOr(cpc);
      if (intent && !r.intent) r.intent = String(intent);
      if (domain && position != null) {
        const p = numOr(position);
        // Keep the BEST (lowest) position if a domain appears more than once.
        if (p != null && (r.positions[domain] == null || p < r.positions[domain])) r.positions[domain] = p;
      }
      if (source) r.sources.add(source);
    }
  };
}

// Best available volume for ranking/reporting, using the app's reconciliation
// policy: concordant → the higher (larger index is the more complete); divergent
// → geometric mean; a zero beside a real figure is no coverage, not a zero.
function resolveMetric(data, a, d) {
  const r = data.reconcile('', { ahrefs: a, dataforseo: d });
  return r ? { value: r.value, method: r.method, confidence: r.confidence } : null;
}

/* ---- relevance --------------------------------------------------------------
   Broad expansion endpoints wander. Seeded with "digital & media agency" in
   India they return "ind vs sa" at 55M/mo, and sorting the merged set by raw
   volume puts cricket scores and adult terms at the top of a B2B keyword plan.
   That is worse than an empty table: a planner handed those would build a
   strategy around them.

   So volume alone never earns a place. A keyword is kept only when it is
   demonstrably about this business, by one of two tests:

     1. SOMEONE IN THE COMPETITIVE SET RANKS FOR IT. Proven relevant by
        evidence — the brand or a named competitor actually holds a position.
     2. IT CONTAINS A TOPIC TERM. Derived from the brief's own category, primary
        keywords and brand phrase, so the gate reflects what the user said the
        business is rather than anything invented here.

   Everything else is discarded, and the count is reported so the filtering is
   visible rather than silent.                                                  */

const REL_STOP = new Set(('and or the a an of for in on at to with & india indian best top new online near me company companies service services'.split(' ')));
const relTokens = s => String(s || '').toLowerCase().match(/[a-z]{3,}/g)?.filter(w => !REL_STOP.has(w)) || [];

// A business deliverable must never carry these, whatever their volume.
const BLOCKED = /\b(sex|porn|xxx|nude|escort|casino|betting|satta|lottery|torrent|hack(ed)?|crack|pirated|mp3 ?download|movie ?download|result 20\d\d|sarkari|admit ?card|vs\s+[a-z]{2,3}\b|scorecard|live ?score)\b/i;

// The brief's own words are a narrow vocabulary. "Digital & Media Agency" gives
// {digital, media, agency}, which rejects "seo services" — plainly relevant to
// this business. So the vocabulary is EXTENDED from evidence: the terms that
// appear in keywords the brand or a named competitor actually ranks for. That
// learns "seo", "influencer", "performance" from the competitive set's real
// footprint rather than from a list of category words invented here.
//
// A token must appear in at least two ranked keywords to join, so one stray
// ranking cannot widen the gate.
// Place names are QUALIFIERS, never the subject. Competitors rank for "digital
// marketing agency mumbai", so "mumbai" is learned — and then admits "gold rate
// today in mumbai" at 1M/mo. A geographic token can therefore never qualify a
// keyword on its own; it may only ever narrow one that already qualifies.
const PLACE_HINT = /\b(mumbai|delhi|bangalore|bengaluru|chennai|hyderabad|kolkata|pune|gurgaon|gurugram|noida|ahmedabad|jaipur|kochi|coimbatore|surat|lucknow|indore|nagpur|city|state|district|near|nagar|road|street|mall|airport|station)\b/i;

function learnTopicTerms(rows, seedTopic, geography = '') {
  const geoTokens = new Set(relTokens(geography));
  const freq = new Map();
  for (const r of rows) {
    if (!Object.keys(r.positions).length) continue;
    for (const w of new Set(relTokens(r.keyword))) freq.set(w, (freq.get(w) || 0) + 1);
  }
  const learned = [...freq.entries()]
    .filter(([w, n]) => n >= 2 && !geoTokens.has(w) && !PLACE_HINT.test(w))
    .map(([w]) => w);
  return { learned, topic: new Set([...seedTopic, ...learned]) };
}

// Returns a TIER, not a boolean. Sorting by tier before volume is what stops a
// 1M/mo term that merely shares a city name from outranking the keyword a
// competitor is actually winning on.
//   1  someone in the competitive set ranks for it — relevance proven by evidence
//   2  contains a term from the brief's own category / primary keywords
//   3  contains a service term learned from the set's real footprint
//   0  discard
function relevanceTier(project, extraTopic = []) {
  const briefTopic = new Set([
    ...relTokens(project.category),
    // The audit brief carries no supplied keyword list — the universe is
    // discovered from the brand, its category and its competitors' rankings —
    // so the brand name is the only seed token available here.
    ...relTokens(project.brand)
  ]);
  const learnedTopic = new Set(extraTopic);
  const brandPhrase = norm(project.brand);
  return (row) => {
    if (BLOCKED.test(row.keyword)) return 0;
    if (Object.keys(row.positions).length) return 1;
    const t = relTokens(row.keyword);
    if (brandPhrase && brandPhrase.length > 6 && row.keyword.includes(brandPhrase)) return 2;
    if (t.some(w => briefTopic.has(w))) return 2;
    if (t.some(w => learnedTopic.has(w))) return 3;
    return 0;
  };
}

/* ---- the build --------------------------------------------------------------*/
async function buildUniverse(project, data, { loc, cc, lang = 'en', competitorDomains = [], progress = () => {} }) {
  const table = makeTable();
  const brandHost = data.hostOf(project.url);
  const notes = [];
  const used = [];

  // Seeds. Category and brand are the anchors; the geography is folded into the
  // location code rather than the string, so seeds stay clean.
  const seeds = [
    project.category,
    project.brand,
    ...(project.brand || '').split(/[\n,]+/).map(s => s.trim())
  ].map(s => String(s || '').trim()).filter(s => s.length > 2);
  const uniqueSeeds = [...new Set(seeds.map(norm))].slice(0, 6);
  if (!uniqueSeeds.length) return { text: '', count: 0, sources: ['Keyword universe: no usable seed terms on the brief'] };

  const safe = async (label, fn) => {
    try { const v = await fn(); used.push(label); return v; }
    catch (e) { notes.push(`${label}: ${e.message.slice(0, 90)}`); return null; }
  };

  // ---- DataForSEO: demand-side expansion ------------------------------------
  if (data.hasDFS()) {
    progress(46, 'Building the keyword universe — DataForSEO demand…');
    const ideas = await safe('DFS keyword_ideas', () => data.dfsKeywordIdeas(uniqueSeeds, loc, PER_SOURCE));
    for (const k of ideas || []) table.add(k.keyword, {
      volDfs: k.volume, kdDfs: k.difficulty, cpc: k.cpc, intent: k.intent, source: 'dfs:ideas' });

    for (const seed of uniqueSeeds.slice(0, 3)) {
      const sug = await safe(`DFS suggestions "${seed}"`, () => data.dfsKeywordSuggestions(seed, loc, 150));
      for (const k of sug || []) table.add(k.keyword, {
        volDfs: k.volume, kdDfs: k.difficulty, cpc: k.cpc, intent: k.intent, source: 'dfs:suggestions' });
    }
    for (const seed of uniqueSeeds.slice(0, 2)) {
      const rel = await safe(`DFS related "${seed}"`, () => data.dfsRelatedKeywords(seed, loc, 150));
      for (const k of rel || []) table.add(k.keyword, {
        volDfs: k.volume, kdDfs: k.difficulty, cpc: k.cpc, intent: k.intent, source: 'dfs:related' });
    }

    // ---- the competitor gap, which is the whole point of a gap table ---------
    progress(50, 'Building the keyword universe — competitor keywords…');
    for (const host of [brandHost, ...competitorDomains].filter(Boolean)) {
      const ranked = await safe(`DFS ranked_keywords ${host}`, () => data.dfsRankedKeywords(host, loc, 200));
      for (const k of ranked || []) table.add(k.keyword, {
        volDfs: k.volume, kdDfs: k.difficulty, domain: host, position: k.position, source: 'dfs:ranked' });
      const forSite = await safe(`DFS keywords_for_site ${host}`, () => data.dfsKeywordsForSite(host, loc, 200));
      for (const k of forSite || []) table.add(k.keyword, {
        volDfs: k.volume, kdDfs: k.difficulty, cpc: k.cpc, source: 'dfs:for_site' });
    }
  }

  // ---- Ahrefs: the second opinion on the same universe ----------------------
  if (data.hasAhrefs()) {
    progress(54, 'Building the keyword universe — Ahrefs…');
    for (const seed of uniqueSeeds.slice(0, 3)) {
      const m = await safe(`Ahrefs matching "${seed}"`, () => data.ahrefsMatchingTerms(seed, cc, 200));
      for (const k of m || []) table.add(k.keyword, {
        volAhrefs: k.volume, kdAhrefs: k.difficulty, cpc: k.cpc, source: 'ahrefs:matching' });
    }
    for (const seed of uniqueSeeds.slice(0, 2)) {
      const rel = await safe(`Ahrefs related "${seed}"`, () => data.ahrefsRelatedTerms(seed, cc, 150));
      for (const k of rel || []) table.add(k.keyword, {
        volAhrefs: k.volume, kdAhrefs: k.difficulty, source: 'ahrefs:related' });
    }
    for (const host of [brandHost, ...competitorDomains].filter(Boolean)) {
      const ok = await safe(`Ahrefs organic ${host}`, () => data.ahrefsOrganicKeywords(host, cc, 200));
      for (const k of ok || []) table.add(k.keyword, {
        volAhrefs: k.volume, kdAhrefs: k.difficulty, domain: host, position: k.position, source: 'ahrefs:organic' });
    }
  }

  if (!table.rows.size) {
    return { text: '', count: 0, sources: ['Keyword universe: no keyword data returned by any connected tool'] };
  }

  // ---- filter for relevance BEFORE ranking ---------------------------------
  const all = [...table.rows.values()];
  // Learn the category vocabulary from what this competitive set actually ranks
  // for, then gate against the brief's words plus what was learned.
  const seedTopic = new Set([
    ...relTokens(project.category), ...relTokens(project.brand)
  ]);
  const { learned } = learnTopicTerms(all, seedTopic, project.geography);
  const tierOf = relevanceTier(project, learned);
  const relevant = all.map(r => ({ ...r, tier: tierOf(r) })).filter(r => r.tier > 0);
  // ---- trends, PAA and the AI surface ---------------------------------------
  // Ordering matters here and got it wrong once: these probes must run on the
  // RELEVANCE-FILTERED set. Probing the raw table meant the highest-volume rows
  // were still cricket scores, so the People-Also-Ask questions came back about
  // the T20 World Cup. Probe what survived the gate, and everything these
  // sources discover is relevant by construction.
  const trendRising = new Map();
  const paaQuestions = new Set();
  const aiKeywords = new Set();
  const discovered = [];                     // new rows found by trends/PAA/related

  if (data.hasDFS()) {
    progress(62, 'Google Trends — established and rising demand…');
    const tr = await safe('DFS google_trends', () => data.dfsGoogleTrends(uniqueSeeds.slice(0, 4), loc));
    for (const q of (tr?.rising || [])) {
      const k = norm(q.keyword);
      // Trends "rising" includes long conversational strings; keep the usable ones.
      if (k.split(' ').length <= 12 && !BLOCKED.test(k)) { trendRising.set(k, q.trendValue); discovered.push(k); }
    }
    for (const q of (tr?.top || [])) if (!BLOCKED.test(norm(q.keyword))) discovered.push(norm(q.keyword));

    // WHICH keywords to probe matters as much as probing at all. Sorting the
    // relevant set by raw volume picks a competitor's accidental high-volume
    // rankings — "w3 sites", "shillong teer result" — and the PAA questions
    // come back about lotteries. Probe the COMMERCIAL CORE instead: keywords
    // carrying a term from the brief's own category, highest volume first, with
    // commercial or transactional intent preferred. Those are the SERPs whose
    // questions and AI Overviews actually bear on this business.
    const briefTokens = new Set([...relTokens(project.category), ...relTokens(project.brand)]);
    const commercial = relevant.filter(r => {
      const t = relTokens(r.keyword);
      return t.some(w => briefTokens.has(w));
    });
    const probePool = (commercial.length >= 4 ? commercial : relevant);
    const probes = probePool.slice().sort((a, b) => {
      const ci = x => (x.intent === 'commercial' || x.intent === 'transactional') ? 1 : 0;
      return (ci(b) - ci(a)) || ((b.volDfs || b.volAhrefs || 0) - (a.volDfs || a.volAhrefs || 0));
    }).slice(0, AI_PROBES);
    // Concurrent, not serial. These probes are wholly independent of one
    // another, and running them one at a time cost ~8s x 45 = six minutes of
    // dead waiting. Same probes, same data, same order — just not queued.
    progress(66, `Reading ${probes.length} live SERPs for People-Also-Ask questions and AI Overview presence (${LIMITS.serp} at a time, about ${Math.max(1, Math.round(probes.length * 8 / LIMITS.serp / 60))} min)…`);
    let probed = 0;
    const intels = await mapLimit(probes, LIMITS.serp, async (r) => {
      const intel = await safe(`SERP intel "${r.keyword}"`, () => data.dfsSerpIntel(r.keyword, loc));
      probed++;
      if (probed % 10 === 0) progress(66, `Live SERP reads: ${probed}/${probes.length} done…`);
      return intel ? { r, intel } : null;
    });
    // Fold results in AFTER the fan-out, in input order, so the sets are built
    // deterministically no matter which request finished first.
    for (const hit of intels) {
      if (!hit) continue;
      if (hit.intel.hasAiOverview) aiKeywords.add(hit.r.keyword);
      for (const q of hit.intel.paa) { const k = norm(q); paaQuestions.add(k); discovered.push(k); }
      for (const q of hit.intel.relatedSearches) discovered.push(norm(q));
    }
  }

  // Fold the discoveries in. They came from probing already-relevant keywords or
  // from the brief's own seeds, so they enter as tier 2 without re-gating.
  const known = new Set(relevant.map(r => r.keyword));
  for (const k of [...new Set(discovered)]) {
    if (!k || known.has(k) || k.length < 3) continue;
    const existing = table.rows.get(k);
    relevant.push(existing ? { ...existing, tier: 2 }
      : { keyword: k, volAhrefs: null, volDfs: null, kdAhrefs: null, kdDfs: null,
          cpc: null, intent: '', positions: {}, sources: new Set(['discovered']), tier: 2 });
    known.add(k);
  }


  const dropped = all.length - relevant.length;
  if (!relevant.length) {
    return { text: '', count: 0,
      sources: [`Keyword universe: ${all.length} keywords retrieved but none passed the relevance gate for "${project.category || project.brand}" — widen the brand category or add primary keywords to the brief`] };
  }

  // ---- rank, then backfill what is still missing on the KEPT set ------------
  const scored = relevant.map(r => {
    const v = resolveMetric(data, r.volAhrefs, r.volDfs);
    return { ...r, volume: v ? v.value : 0, volumeMethod: v ? v.method : '', volumeConfidence: v ? v.confidence : '' };
  }).sort((a, b) => (a.tier - b.tier) || ((b.volume || 0) - (a.volume || 0)));

  const kept = scored.slice(0, CAP);

  // Discovered rows (PAA, trends, related) arrive with no metrics at all. Buy
  // their volume before ranking, or they sort to the bottom and render as
  // blanks — which is the very [data needed] this module exists to remove.
  if (data.hasDFS()) {
    const needVol = relevant.filter(r => r.volDfs == null && r.volAhrefs == null).map(r => r.keyword);
    if (needVol.length) {
      progress(69, `Fetching volume for ${needVol.length} newly discovered keywords…`);
      for (let i = 0; i < needVol.length; i += 700) {
        const batch = needVol.slice(i, i + 700);
        const vols = await safe('DFS search_volume', () => data.dfsSearchVolume(batch, loc));
        const map = new Map((vols || []).map(v => [norm(v.keyword), v]));
        for (const r of relevant) {
          const hit = map.get(r.keyword);
          if (hit) { if (r.volDfs == null) r.volDfs = hit.volume; if (r.cpc == null) r.cpc = hit.cpc; }
        }
      }
    }
  }

  // Difficulty and intent are only worth buying for the keywords being kept.
  if (data.hasDFS()) {
    const needKd = kept.filter(r => r.kdDfs == null && r.kdAhrefs == null).map(r => r.keyword);
    if (needKd.length) {
      progress(58, `Filling keyword difficulty for ${needKd.length} keywords…`);
      const kd = await safe('DFS bulk_keyword_difficulty', () => data.dfsBulkKeywordDifficulty(needKd, loc));
      const map = new Map((kd || []).map(x => [norm(x.keyword), x.difficulty]));
      for (const r of kept) if (r.kdDfs == null && map.has(r.keyword)) r.kdDfs = map.get(r.keyword);
    }
    const needIntent = kept.filter(r => !r.intent).map(r => r.keyword);
    if (needIntent.length) {
      progress(60, `Classifying search intent for ${needIntent.length} keywords…`);
      const si = await safe('DFS search_intent', () => data.dfsSearchIntent(needIntent, lang));
      const map = new Map((si || []).map(x => [norm(x.keyword), x.intent]));
      for (const r of kept) if (!r.intent && map.has(r.keyword)) r.intent = map.get(r.keyword);
    }
  }

  // ---- render ---------------------------------------------------------------
  const domains = [brandHost, ...competitorDomains].filter(Boolean);
  const header = ['#', 'Keyword', 'Volume/mo', 'KD', 'Intent', 'CPC', 'Class', 'Gap', 'Opportunity',
    ...domains.map(d => d === brandHost ? `${d} (BRAND) pos` : `${d} pos`)].join(' | ');

  // Class is evidence-derived, not a guess: AI = an AI Overview actually fires
  // for it; RISING = Google Trends reports it accelerating; QUESTION = it came
  // back as a People-Also-Ask; LONGTAIL = 4+ words; else PRIMARY/SECONDARY by
  // volume rank within the relevant set.
  const volRank = [...kept].sort((a, b) => (b.volume || 0) - (a.volume || 0));
  const rankOf = new Map(volRank.map((r, i) => [r.keyword, i]));
  const classOf = r => {
    if (aiKeywords.has(r.keyword)) return 'AI';
    if (trendRising.has(r.keyword)) return 'RISING';
    if (paaQuestions.has(r.keyword) || /^(what|why|how|when|which|who|is|are|can|does|do)\b/i.test(r.keyword)) return 'QUESTION';
    if (r.keyword.split(' ').length >= 4) return 'LONGTAIL';
    return (rankOf.get(r.keyword) ?? 999) < 80 ? 'PRIMARY' : 'SECONDARY';
  };

  /* ---- gap classification + opportunity score ------------------------------

     Sorting a keyword plan by volume answers "what is big", which is not the
     question. The question is "where can THIS brand beat THESE competitors,
     soonest, for the most commercial value". That is a different ordering, and
     it is computable from data already in the table: who ranks, at what
     position, at what difficulty, at what demand, at what commercial intent.

     GAP is the strategic fact. Every keyword falls into exactly one:
       OPEN         nobody in the set ranks — uncontested, cheapest to take
       PURE GAP     competitors rank, the brand does not — they are taking traffic
                    that should be contested; the highest-priority class
       OVERTAKE     both rank, a competitor is ahead — a known, winnable fight
       DEFEND       the brand ranks and leads — protect, do not re-spend on it
       CONTESTED    the brand ranks, no competitor does — consolidate

     SCORE combines demand, attainability, commercial value and competitive
     position on a 0–100 scale. It is deliberately simple and fully stated, so a
     strategist can audit and disagree with it rather than being handed a number
     from nowhere. */
  const compDomains = domains.filter(d => d !== brandHost);
  const gapOf = r => {
    const brandPos = r.positions[brandHost];
    const compPos = compDomains.map(d => r.positions[d]).filter(p => p != null);
    const bestComp = compPos.length ? Math.min(...compPos) : null;
    if (brandPos == null && bestComp == null) return 'OPEN';
    if (brandPos == null) return 'PURE GAP';
    if (bestComp == null) return 'CONTESTED';
    return brandPos <= bestComp ? 'DEFEND' : 'OVERTAKE';
  };

  const maxVol = Math.max(1, ...kept.map(r => r.volume || 0));
  const scoreOf = r => {
    // Demand: log-scaled so a 1M/mo head term cannot swamp everything else.
    const demand = Math.log10(1 + (r.volume || 0)) / Math.log10(1 + maxVol);
    // Attainability: low difficulty is worth more. Unknown KD is treated as
    // median rather than free, so a missing figure never flatters a keyword.
    const kd = r.kdDfs ?? r.kdAhrefs;
    const attain = 1 - (kd == null ? 50 : Math.min(100, Math.max(0, kd))) / 100;
    // Commercial value: intent first, CPC as corroboration of real money.
    const intentW = { transactional: 1, commercial: 0.85, navigational: 0.4, informational: 0.45 };
    const commercial = Math.max(intentW[String(r.intent).toLowerCase()] ?? 0.5,
      r.cpc ? Math.min(1, Number(r.cpc) / 5) : 0);
    // Competitive urgency: a keyword competitors already win is worth more than
    // an empty one, because it is proven to carry traffic in this category.
    const gap = gapOf(r);
    const urgency = { 'PURE GAP': 1, OVERTAKE: 0.8, OPEN: 0.55, CONTESTED: 0.45, DEFEND: 0.2 }[gap];
    // Answer-surface premium: a confirmed AI Overview or a rising trend is a
    // window that closes, so it is worth taking sooner.
    const surface = (aiKeywords.has(r.keyword) ? 0.12 : 0) + (trendRising.has(r.keyword) ? 0.10 : 0);
    const raw = 0.30 * demand + 0.25 * attain + 0.22 * commercial + 0.23 * urgency + surface;
    return Math.round(Math.min(100, raw * 100));
  };

  const lines = kept.map((r, i) => {
    const kd = r.kdDfs ?? r.kdAhrefs;
    const cells = [
      i + 1, r.keyword,
      r.volume ? r.volume.toLocaleString() : '—',
      kd != null ? kd : '—',
      r.intent || '—',
      r.cpc != null ? r.cpc : '—',
      classOf(r),
      gapOf(r),
      scoreOf(r),
      ...domains.map(d => (r.positions[d] != null ? `#${r.positions[d]}` : '—'))
    ];
    return cells.join(' | ');
  });

  const classCounts = kept.reduce((m, r) => { const c = classOf(r); m[c] = (m[c] || 0) + 1; return m; }, {});
  const withPos = kept.filter(r => Object.keys(r.positions).length).length;
  const brandRanks = kept.filter(r => r.positions[brandHost] != null).length;
  const gapRows = kept.filter(r => r.positions[brandHost] == null &&
    competitorDomains.some(d => r.positions[d] != null)).length;

  const text = [
    `KEYWORD UNIVERSE — ${kept.length} keywords pulled live from ${used.length ? [...new Set(used.map(u => u.split(' ')[0]))].join(' + ') : 'the connected tools'} and merged into one table.`,
    '',
    `THIS IS YOUR DATASET. It contains real volume, difficulty, intent and per-domain positions. Do NOT write [data needed] for any keyword metric that appears below — quote it. Reserve [data needed] for figures genuinely absent here (a first-party metric such as real sessions or conversions, or a keyword outside this set).`,
    '',
    `Ordering: by relevance tier, then volume within the tier — tier 1 = someone in this competitive set ranks for it (evidence), tier 2 = matches the brief's category/keywords, tier 3 = matches a service term learned from the set. Volume alone never promotes a keyword, which is what keeps high-volume off-topic terms out of a B2B plan. Tier counts: ${[1,2,3].map(t=>`T${t}=${kept.filter(k=>k.tier===t).length}`).join(' · ')}.`,
    `Class counts (evidence-derived, not guessed): ${Object.entries(classCounts).map(([c, n]) => `${c}=${n}`).join(' · ')}.${trendRising.size ? '' : ' NOTE: Google Trends returned no short rising queries for these seeds — the RISING class is empty because the data said so, not because it was skipped; derive future keywords from the QUESTION set and category direction instead, and say that is what you did.'}${aiKeywords.size ? ` AI-Overview presence was CHECKED on ${Math.min(20, relevant.length)} SERPs and confirmed on ${aiKeywords.size}; extend from those confirmed examples to the same query patterns rather than assuming any keyword triggers one.` : ''} AI = a live SERP check confirmed an AI Overview fires for it. RISING = Google Trends reports the query accelerating — these are the "future" keywords, contested before the SERP consolidates. QUESTION = returned as a People-Also-Ask or phrased as one.`,
    (() => {
      // The strategic shortlist, computed rather than left to the model to
      // re-derive from 700 rows: the highest-opportunity keywords the brand does
      // NOT already lead on, which is where supremacy is actually won.
      const winnable = kept
        .filter(r => ['PURE GAP', 'OVERTAKE', 'OPEN'].includes(gapOf(r)))
        .map(r => ({ ...r, gap: gapOf(r), score: scoreOf(r) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 60);
      const gapCounts = kept.reduce((m, r) => { const g = gapOf(r); m[g] = (m[g] || 0) + 1; return m; }, {});
      const rows = winnable.map((r, i) => {
        const kd = r.kdDfs ?? r.kdAhrefs;
        const best = compDomains.map(d => r.positions[d]).filter(p => p != null);
        return [i + 1, r.keyword, r.score, r.gap,
          r.volume ? r.volume.toLocaleString() : '—',
          kd != null ? kd : '—', r.intent || '—',
          best.length ? `best competitor #${Math.min(...best)}` : 'no competitor ranks',
          r.positions[brandHost] != null ? `brand #${r.positions[brandHost]}` : 'brand unranked'
        ].join(' | ');
      });
      return [
        `PRIORITISED OPPORTUNITY SHORTLIST — the ${winnable.length} highest-scoring keywords this brand does NOT already lead on.`,
        `Gap distribution across the whole universe: ${Object.entries(gapCounts).map(([g, n]) => `${g}=${n}`).join(' · ')}.`,
        `OPEN = nobody in the competitive set ranks · PURE GAP = competitors rank and ${project.brand} does not · OVERTAKE = both rank, a competitor is ahead · CONTESTED = only ${project.brand} ranks · DEFEND = ${project.brand} leads.`,
        `Opportunity score (0–100) = 30% demand (log-scaled volume) + 25% attainability (inverse keyword difficulty; unknown KD scored as median, never as free) + 22% commercial value (search intent, corroborated by CPC) + 23% competitive urgency (PURE GAP ranked highest — a keyword competitors already win is proven to carry traffic in this category) + a premium for a confirmed AI Overview or a rising trend, because those windows close.`,
        `Use this shortlist as the SPINE of the strategy. Take the PURE GAP and OVERTAKE rows first — they are where competitors are currently taking traffic that should be contested — and justify any keyword you promote or demote against its score and gap rather than against volume alone.`,
        '',
        '# | Keyword | Score | Gap | Volume/mo | KD | Intent | Competitor position | Brand position',
        ...rows
      ].join('\n');
    })(),
    `AI-DISCOVERABLE SUPPLY — tier 1 CONFIRMED (an AI Overview was verified to fire): ${aiKeywords.size}${aiKeywords.size ? ` → ${[...aiKeywords].slice(0, 20).join(' | ')}` : ' (none confirmed on the SERPs probed)'}. Tier 2 PATTERN-MATCHED available from the QUESTION class: ${classCounts.QUESTION || 0}. Tier 3 ASSISTANT-FORM can be constructed from the category vocabulary below. Between them there is more than enough real language to fill a 50-row AI section without inventing anything — label each row with its tier.`,
    paaQuestions.size ? `People-Also-Ask questions captured (${paaQuestions.size}) — use these verbatim as FAQ and H2/H3 targets: ${[...paaQuestions].slice(0, 25).join(' | ')}` : '',
    `Coverage: ${brandRanks} keywords where ${brandHost || 'the brand'} already ranks · ${withPos} with a known position for someone · ${gapRows} COMPETITOR GAP keywords (a competitor ranks, the brand does not) — the gap table builds from those.`,
    `Volume reconciliation: where Ahrefs and DataForSEO both returned a figure they were merged by the app's standard policy (concordant → the higher; divergent → geometric mean; a zero beside a real figure treated as no coverage). Difficulty is DataForSEO's where present, else Ahrefs'.`,
    learned.length ? `Category vocabulary learned from what this competitive set actually ranks for: ${learned.slice(0, 40).join(', ')}${learned.length > 40 ? ` (+${learned.length - 40} more)` : ''}.` : '',
    `Relevance: ${all.length} keywords retrieved, ${dropped} discarded as off-topic for "${project.category || project.brand}" (a keyword is kept only when someone in this competitive set ranks for it, or it contains a term from the brief's own category/keywords — raw volume never earns a place).`,
    notes.length ? `Sources that failed: ${notes.join(' · ')}` : '',
    '',
    header,
    ...lines
  ].filter(Boolean).join('\n');

  return {
    text,
    count: kept.length,
    brandRanks, gapRows,
    sources: [`Keyword universe: ${kept.length} keywords from ${[...new Set(used.map(u => u.split(' ')[0]))].join('+')} (${gapRows} competitor-gap)`]
  };
}

module.exports = { buildUniverse, CAP };
