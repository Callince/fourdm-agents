// AI Agent 1 — Keyword Discovery.
// Fans out parallel DataForSEO requests (ideas, suggestions, related, per-competitor
// ranked keywords) and assembles the six required clusters with minimum quotas:
// 25+ primary, 50+ secondary, 50+ related, 50+ long-tail, competitor, 50+ AI keywords.
// Without live credentials it runs the deterministic demo engine on the same schema.
const dfs = require('./dataforseo');

const QUOTAS = { primary: 25, secondary: 50, related: 50, longtail: 50, ai: 50 };

// Deterministic hash so demo metrics are stable across runs.
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}
const pick = (arr, seed) => arr[hash(seed) % arr.length];

function metricFor(keyword, type) {
  const h = hash(keyword + type);
  const tiers = {
    primary:   { vMin: 4800,  vMax: 95000, dMin: 38, dMax: 82 },
    secondary: { vMin: 900,   vMax: 22000, dMin: 25, dMax: 68 },
    related:   { vMin: 400,   vMax: 12000, dMin: 18, dMax: 60 },
    longtail:  { vMin: 40,    vMax: 2400,  dMin: 5,  dMax: 38 },
    competitor:{ vMin: 1200,  vMax: 40000, dMin: 30, dMax: 75 },
    ai:        { vMin: 90,    vMax: 5200,  dMin: 8,  dMax: 45 }
  }[type];
  const vol = tiers.vMin + (h % (tiers.vMax - tiers.vMin));
  return {
    search_volume: Math.round(vol / 10) * 10,
    difficulty: tiers.dMin + (h >> 8) % (tiers.dMax - tiers.dMin),
    cpc: Math.round(((h >> 4) % 900) / 100 * 100) / 100 + 0.2,
    intent: pick(['informational', 'commercial', 'transactional', 'navigational', 'informational', 'commercial'], keyword),
    brand_rank: (h % 5 === 0) ? 1 + (h >> 6) % 60 : null,
    // Demo only, and synthetic like everything else in this function.
    competitor_rank: (h % 3 === 0) ? 1 + (h >> 9) % 50 : null,
    battleground: (h % 5 === 0) ? 'defend' : (h % 3 === 0) ? 'attack' : null
  };
}

// Merge duplicates rather than drop them. rankedKeywords runs last and is the only
// source of brand_rank, so the old first-wins dedupe discarded the rank for any keyword
// that also appeared in keyword_ideas — which left `optimization` at 'Not optimized'
// almost everywhere and made the striking-distance logic in selection.js:49 and
// clustering.js:86 effectively dead code.
function dedupe(rows) {
  const seen = new Map(); const out = [];
  for (const r of rows) {
    const k = r.keyword.toLowerCase().trim();
    if (!k) continue;
    const prev = seen.get(k);
    if (prev) {
      if (prev.brand_rank == null && r.brand_rank != null) prev.brand_rank = r.brand_rank;
      if (!prev.search_volume && r.search_volume) prev.search_volume = r.search_volume;
      if (!prev.difficulty && r.difficulty) prev.difficulty = r.difficulty;
      // Best (lowest) competitor position across every competitor asked about.
      if (r.competitor_rank != null && (prev.competitor_rank == null || r.competitor_rank < prev.competitor_rank))
        prev.competitor_rank = r.competitor_rank;
      // 'defend' wins over 'attack': if the client ranks at all, this is ours to hold, and
      // a keyword can legitimately arrive from both a defend and an attack query when
      // several competitors are in play.
      if (r.battleground === 'defend' || prev.brand_rank != null) prev.battleground = 'defend';
      else if (r.battleground && !prev.battleground) prev.battleground = r.battleground;
      continue;
    }
    r.keyword = k; seen.set(k, r); out.push(r);
  }
  return out;
}

// ---------------- Demo engine ----------------------------------------------

function demoGenerate(project) {
  const seeds = project.keyword_target.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  const cat = project.category.toLowerCase().trim();
  const brand = project.brand.toLowerCase().trim();
  const country = project.country.trim();
  const competitors = JSON.parse(project.competitors).map(c =>
    c.replace(/^https?:\/\/(www\.)?/, '').replace(/\..*$/, '').replace(/[-_]/g, ' ').trim());
  const base = seeds.length ? seeds : [cat];

  const rows = [];
  // source:'demo' — every metric below is derived from a hash of the keyword string, not
  // measured. Nothing may present these as real; see run().
  const add = (kw, type) => rows.push({ keyword: kw.toLowerCase().replace(/\s+/g, ' ').trim(), type, ...metricFor(kw, type), source: 'demo' });

  const pMods = ['', 'best ', 'top ', 'buy ', 'online ', 'premium ', 'affordable ', 'professional '];
  const pSuf = ['', ` ${country}`, ' online', ' price', ' brands', ' services', ' near me', ' company'];
  for (const s of base) for (const m of pMods) for (const suf of pSuf) {
    if (rows.filter(r => r.type === 'primary').length >= QUOTAS.primary + 8) break;
    if (m || suf) add(`${m}${s}${suf}`, 'primary'); else add(s, 'primary');
  }

  const sMods = ['how to choose', 'benefits of', 'types of', 'cost of', 'reviews of', 'guide to', 'compare', 'cheap', 'luxury', 'custom', 'small business', 'enterprise', 'local', 'certified', 'trusted', 'rated', 'new', 'modern', 'advanced', 'complete'];
  for (const s of base) for (const m of sMods) {
    add(`${m} ${s}`, 'secondary'); add(`${s} ${m.split(' ')[0]}`, 'secondary');
  }
  const catTokens = cat.split(/\s+/);
  for (const t of catTokens) for (const m of sMods.slice(0, 12)) add(`${m} ${t} solutions`, 'secondary');

  const rel = ['alternatives', 'ideas', 'examples', 'tips', 'trends 2026', 'checklist', 'tools', 'software', 'platform', 'agency', 'consultant', 'course', 'certification', 'template', 'strategy', 'framework', 'process', 'pricing', 'packages', 'comparison', 'market', 'industry', 'statistics', 'growth', 'ROI'];
  for (const s of base) for (const m of rel) add(`${s} ${m}`, 'related');
  for (const m of rel) add(`${cat} ${m}`, 'related');

  const ltPre = ['how much does', 'what is the best', 'how to find', 'where to buy', 'is it worth getting', 'how long does', 'what to look for in', 'how do i choose', 'best way to use', 'difference between'];
  const ltSuf = [`in ${country}`, 'for beginners', 'for small business', 'for enterprises', 'on a budget', 'this year', 'step by step', 'without an agency', 'that actually works', 'with best results'];
  for (const s of base) for (const p of ltPre) for (const suf of ltSuf.slice(0, 6)) {
    if (rows.filter(r => r.type === 'longtail').length >= QUOTAS.longtail + 15) break;
    add(`${p} ${s} ${suf}`, 'longtail');
  }

  for (const c of competitors) for (const s of base.slice(0, 3)) {
    add(`${c} ${s}`, 'competitor'); add(`${c} reviews`, 'competitor');
    add(`${c} pricing`, 'competitor'); add(`${c} alternatives`, 'competitor');
    add(`${c} vs ${brand}`, 'competitor'); add(`is ${c} good for ${s}`, 'competitor');
  }

  const aiPre = ['best', 'top rated', 'recommended', 'most trusted', 'which is the best'];
  const aiForms = [
    s => `what is ${s} and how does it work`, s => `${pick(aiPre, s)} ${s} according to experts`,
    s => `${s} explained simply`, s => `pros and cons of ${s}`,
    s => `${s} recommendations for ${country}`, s => `how does ${s} compare to alternatives`,
    s => `should i invest in ${s}`, s => `${s} buying guide 2026`,
    s => `expert opinion on ${s}`, s => `${s} frequently asked questions`,
    s => `${brand} ${s} review`, s => `why choose ${s}`,
    s => `${s} for beginners complete guide`, s => `latest ${s} trends and insights`
  ];
  for (const s of [...base, cat]) for (const f of aiForms) add(f(s), 'ai');

  return dedupe(rows);
}

// ---------------- Live engine ----------------------------------------------

// Tokens too generic to gate relevance on — every keyword in every market matches these.
const STOP = new Set(['the', 'and', 'for', 'with', 'best', 'top', 'buy', 'online', 'near',
  'company', 'services', 'service', 'india', 'new', 'get', 'how', 'what', 'why']);

// Assign each row's ranks according to WHICH question produced it. The same rank_absolute
// means a different thing depending on who was asked about, and conflating them is exactly
// how a competitor's SERP position ended up being reported as the client's.
function interpret(rows, call) {
  for (const r of rows) {
    switch (call.kind) {
      case 'client':                       // rankedKeywords(client): the target IS the client
        r.brand_rank = r.target_rank ?? null;
        r.competitor_rank = null;
        r.battleground = null;             // set below if a competitor also shows up
        r.type = 'primary';                // terms we already rank for are core to the business
        break;
      case 'defend':                       // intersection(client, competitor): both rank
        r.brand_rank = r.first_rank ?? null;
        r.competitor_rank = r.second_rank ?? null;
        r.battleground = 'defend';
        break;
      case 'attack':                       // intersection(competitor, client, both:false)
        r.brand_rank = null;               // by definition the client does not rank
        r.competitor_rank = r.first_rank ?? null;
        r.battleground = 'attack';
        break;
      default:                             // ideas / suggestions / related: no domain context
        r.brand_rank = null;
        r.competitor_rank = null;
        r.battleground = null;
    }
    delete r.target_rank; delete r.first_rank; delete r.second_rank;
  }
  return rows;
}

async function liveGenerate(project, progress) {
  const seeds = project.keyword_target.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  const base = seeds.length ? seeds : [project.category];
  const loc = dfs.locationCode(project.country);
  const competitors = JSON.parse(project.competitors);

  progress(15, 'Querying DataForSEO Labs in parallel: ideas, suggestions, related & competitor keywords…');
  // Per-call error capture. The old blanket `.catch(() => [])` meant that with a bad
  // password every request 401'd, every rejection was swallowed to [], liveGenerate
  // never threw, and the demo top-up below silently fabricated the entire universe —
  // 225 invented keywords reported as mode:'live'. Partial failure is still tolerated:
  // one dead endpoint should not kill the run.
  // Relevance vocabulary: the seed terms plus the category, split into tokens. Used to
  // gate competitor keywords at the API. Without it a competitor returns everything it
  // ranks for — socialbeat.in yields "social bookmarking sites", "ecommerce platform",
  // "electronic wallet" — none of which belong in this client's universe.
  const tokens = [...new Set(
    [...base, project.category]
      .flatMap(s => [s, ...String(s).split(/\s+/)])
      .map(s => s.toLowerCase().trim())
      .filter(s => s.length > 2 && !STOP.has(s))
  )];

  const client = project.url;
  const calls = [
    { label: 'keyword ideas', run: () => dfs.keywordIdeas(base, loc, 150) },
    ...base.slice(0, 3).map(s => ({ label: `suggestions "${s}"`, run: () => dfs.keywordSuggestions(s, loc, 80) })),
    ...base.slice(0, 3).map(s => ({ label: `related "${s}"`, run: () => dfs.relatedKeywords(s, loc, 60) })),

    // The client's own rankings. Never queried before — which is why brand_rank was being
    // filled from competitor data and "optimization" described the wrong domain.
    { label: `ranked keywords for ${client} (the client)`, kind: 'client',
      run: () => dfs.rankedKeywords(client, loc, 100) },

    // DEFEND: keywords the client and this competitor BOTH rank for.
    ...competitors.slice(0, 6).map(c => ({ label: `shared with ${c}`, kind: 'defend', competitor: c,
      run: () => dfs.domainIntersection(client, c, loc, { both: true, limit: 100, tokens }) })),

    // ATTACK: keywords this competitor ranks for and the client does not. intersections:false
    // means "target1 has SERP results, target2 doesn't" — so the competitor goes first.
    ...competitors.slice(0, 6).map(c => ({ label: `gaps vs ${c}`, kind: 'attack', competitor: c,
      run: () => dfs.domainIntersection(c, client, loc, { both: false, limit: 100, tokens }) }))
  ];
  const settled = await Promise.all(calls.map(c =>
    c.run().then(
      rows => ({ ok: true, rows: interpret(rows, c), call: c }),
      err => ({ ok: false, label: c.label, err }))));
  const failed = settled.filter(s => !s.ok);
  if (failed.length === calls.length)
    throw new Error(`DataForSEO returned no data — all ${calls.length} requests failed. First error: ${failed[0].err.message}`);
  if (failed.length)
    progress(50, `⚠ ${failed.length}/${calls.length} DataForSEO requests failed (${failed[0].label}: ${failed[0].err.message})`);

  progress(55, 'Classifying keywords into primary, secondary, related, long-tail & AI clusters…');
  let rows = dedupe(settled.filter(s => s.ok).flatMap(s => s.rows));

  // Every request may "succeed" and still yield nothing (a task-level failure now
  // rejects, but an empty result set is legitimate JSON). Zero rows is never a usable
  // answer — fail rather than let the caller fill the void.
  if (!rows.length)
    throw new Error('DataForSEO returned zero keywords. Check the seed terms, location, and that the account has credit.');

  const qWords = /^(how|what|why|when|where|which|who|is|are|can|should|does|do)\b/;
  for (const r of rows) {
    const words = r.keyword.split(/\s+/).length;
    if (r.type === 'competitor') continue;
    if (qWords.test(r.keyword) && words >= 5) r.type = 'ai';
    else if (words >= 4 || qWords.test(r.keyword)) r.type = 'longtail';
  }

  // Primary is now RELATIVE — the top head terms by volume, whatever the market's scale.
  // The old absolute gate (`search_volume >= 3000 && words <= 3`) was unreachable in a
  // niche India B2B category where real head terms run 200–1000/mo, so primary came back
  // empty and the top-up invented all 25. keywordIdeas tags rows 'secondary'
  // (dataforseo.js), so these are the untouched short terms.
  // Navigational keywords are excluded from primary unless they are the client's OWN brand.
  // Navigational means someone is searching for a specific company — you cannot rank for a
  // competitor's brand name, and it isn't your market. This is what put "marketing
  // leadership council" (450,000/mo, a US B2B brand, intent: navigational) at #1 primary
  // for an Indian agency. It stays in the universe; it just stops leading the strategy.
  const brandWords = String(project.brand).toLowerCase().split(/\s+/).filter(w => w.length > 2);
  const isOwnBrand = kw => brandWords.some(w => kw.includes(w));

  const heads = rows
    .filter(r => !['competitor', 'ai', 'longtail'].includes(r.type)
              && r.keyword.split(/\s+/).length <= 3
              && (r.intent !== 'navigational' || isOwnBrand(r.keyword)))
    .sort((a, b) => b.search_volume - a.search_volume);
  for (const r of heads.slice(0, QUOTAS.primary)) r.type = 'primary';

  // The seeds are the brand's own target terms. keyword_ideas returns terms *related to*
  // a seed and does not guarantee echoing it back, so without this a brand's own keyword
  // could be missing from its own keyword universe. The demo engine always injected them
  // (see demoGenerate), which is why this gap never showed. A seed DataForSEO has no data
  // for is marked unmeasured at volume 0 rather than given an invented number.
  for (const s of base) {
    const k = s.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!k) continue;
    const hit = rows.find(r => r.keyword === k);
    if (hit) { hit.type = 'primary'; continue; }
    rows.push({ keyword: k, type: 'primary', search_volume: 0, difficulty: 0, cpc: 0,
                intent: 'commercial', brand_rank: null, competitor_rank: null,
                battleground: null, source: 'dfs-unmeasured' });
  }

  progress(80, 'Fetching keyword difficulty in bulk…');
  try {
    const missing = rows.filter(r => !r.difficulty).map(r => r.keyword);
    if (missing.length) {
      const kd = await dfs.bulkDifficulty(missing, loc);
      for (const r of rows) if (kd[r.keyword] != null) r.difficulty = kd[r.keyword];
    }
  } catch { /* difficulty stays best-effort */ }
  return dedupe(rows);
}

async function run(project, progress) {
  progress(5, 'Keyword discovery agent initializing…');
  let rows, mode;
  if (dfs.hasCredentials()) {
    // No demo fallback. Credentials being configured means the caller asked for measured
    // data; quietly substituting hash-derived numbers is worse than failing, because the
    // result is indistinguishable from real analysis downstream. Let the error surface —
    // startJob stores it and app.js:150 toasts it.
    rows = await liveGenerate(project, progress);
    mode = 'live';
  } else {
    progress(20, 'No DataForSEO credentials — running the demo engine. All metrics below are synthetic…');
    rows = demoGenerate(project);
    mode = 'demo';
    progress(70, 'Scoring synthetic volumes, difficulty and intent…');
  }
  // Optimization describes the CLIENT's position, and only the client's. It was previously
  // derived from a brand_rank that competitor queries had filled in, so a keyword read
  // "Fully optimized" when a competitor held the top 3 and the client was nowhere.
  for (const r of rows) {
    r.optimization = r.brand_rank == null ? 'Not optimized'
      : r.brand_rank <= 3 ? 'Fully optimized'
      : r.brand_rank <= 10 ? 'Well optimized'
      : r.brand_rank <= 30 ? 'Partially optimized' : 'Weakly optimized';
  }
  progress(95, 'Finalizing exhaustive keyword universe…');
  return { rows, mode };
}

module.exports = { run, QUOTAS };
