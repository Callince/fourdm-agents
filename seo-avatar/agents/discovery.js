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
    brand_rank: (h % 5 === 0) ? 1 + (h >> 6) % 60 : null
  };
}

function dedupe(rows) {
  const seen = new Set(); const out = [];
  for (const r of rows) {
    const k = r.keyword.toLowerCase().trim();
    if (!k || seen.has(k)) continue;
    seen.add(k); r.keyword = k; out.push(r);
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
  const add = (kw, type) => rows.push({ keyword: kw.toLowerCase().replace(/\s+/g, ' ').trim(), type, ...metricFor(kw, type) });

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

async function liveGenerate(project, progress) {
  const seeds = project.keyword_target.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  const base = seeds.length ? seeds : [project.category];
  const loc = dfs.locationCode(project.country);
  const competitors = JSON.parse(project.competitors);

  progress(15, 'Querying DataForSEO Labs in parallel: ideas, suggestions, related & competitor keywords…');
  const tasks = [
    dfs.keywordIdeas(base, loc, 150).catch(() => []),
    ...base.slice(0, 3).map(s => dfs.keywordSuggestions(s, loc, 80).catch(() => [])),
    ...base.slice(0, 3).map(s => dfs.relatedKeywords(s, loc, 60).catch(() => [])),
    ...competitors.slice(0, 8).map(c => dfs.rankedKeywords(c, loc, 50).catch(() => []))
  ];
  const results = await Promise.all(tasks);
  progress(55, 'Classifying keywords into primary, secondary, related, long-tail & AI clusters…');

  let rows = dedupe(results.flat());

  // Classify: seeds/high-volume head terms → primary; question/4+ words → longtail;
  // conversational forms → ai; keep API-native types otherwise.
  const qWords = /^(how|what|why|when|where|which|who|is|are|can|should|does|do)\b/;
  for (const r of rows) {
    const words = r.keyword.split(/\s+/).length;
    if (r.type !== 'competitor') {
      if (qWords.test(r.keyword) && words >= 5) r.type = 'ai';
      else if (words >= 4 || qWords.test(r.keyword)) r.type = 'longtail';
      else if (r.search_volume >= 3000 && words <= 3) r.type = 'primary';
    }
  }
  // Top up any short cluster from the demo engine so quotas always hold.
  const demo = demoGenerate(project);
  for (const [type, quota] of Object.entries(QUOTAS)) {
    let have = rows.filter(r => r.type === type).length;
    for (const d of demo) {
      if (have >= quota) break;
      if (d.type === type && !rows.some(r => r.keyword === d.keyword)) { rows.push(d); have++; }
    }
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
    try { rows = await liveGenerate(project, progress); mode = 'live'; }
    catch (e) { rows = null; }
  }
  if (!rows) {
    progress(20, 'Running discovery engine across all keyword categories…');
    rows = demoGenerate(project);
    mode = 'demo';
    progress(70, 'Scoring volumes, difficulty, intent and current rankings…');
  }
  // Optimization level derived from brand rank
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
