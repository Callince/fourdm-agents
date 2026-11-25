// AI Agent 2 — Keyword Selection.
// Parses the campaign objective into a weighting profile, scores every keyword
// on volume, difficulty (vs. attainability), intent match, competitor coverage
// and current ranking momentum, then selects the optimal balanced portfolio.
// When an Anthropic key is configured, Claude reviews the scored portfolio and
// can adjust the final selection with strategic reasoning.
const claude = require('./claude');

const PROFILES = {
  traffic:    { volume: 0.40, ease: 0.25, intent: { informational: 1, commercial: .7, transactional: .5, navigational: .3 }, momentum: 0.15, competitor: 0.10 },
  leads:      { volume: 0.20, ease: 0.20, intent: { transactional: 1, commercial: .95, informational: .45, navigational: .3 }, momentum: 0.15, competitor: 0.15 },
  sales:      { volume: 0.20, ease: 0.18, intent: { transactional: 1, commercial: .9, informational: .35, navigational: .3 }, momentum: 0.15, competitor: 0.15 },
  awareness:  { volume: 0.45, ease: 0.20, intent: { informational: 1, commercial: .8, navigational: .6, transactional: .5 }, momentum: 0.10, competitor: 0.10 },
  authority:  { volume: 0.30, ease: 0.15, intent: { informational: 1, commercial: .75, transactional: .5, navigational: .4 }, momentum: 0.15, competitor: 0.15 },
  ai:         { volume: 0.20, ease: 0.25, intent: { informational: 1, commercial: .8, transactional: .6, navigational: .3 }, momentum: 0.10, competitor: 0.10 },
  local:      { volume: 0.25, ease: 0.30, intent: { transactional: 1, commercial: .9, informational: .5, navigational: .5 }, momentum: 0.15, competitor: 0.10 }
};

function detectProfile(objective) {
  const o = objective.toLowerCase();
  const hits = [];
  if (/lead|enquir|inquir|demo|signup|sign-up|conversion/.test(o)) hits.push('leads');
  if (/sale|revenue|ecommerce|e-commerce|purchase|transaction/.test(o)) hits.push('sales');
  if (/awareness|brand|visibilit|reach|impression/.test(o)) hits.push('awareness');
  if (/authority|thought leader|expertise|trust|e-e-a-t|eeat/.test(o)) hits.push('authority');
  if (/\bai\b|chatgpt|llm|answer engine|aeo|geo|generative/.test(o)) hits.push('ai');
  if (/local|near me|store|city|region/.test(o)) hits.push('local');
  if (/traffic|organic growth|sessions|visits|rank/.test(o)) hits.push('traffic');
  return hits.length ? hits : ['traffic'];
}

// Per-type selection quotas: keep the portfolio balanced across the funnel.
const TYPE_SHARE = { primary: 0.9, secondary: 0.55, related: 0.35, longtail: 0.5, competitor: 0.5, ai: 0.6 };

function score(kw, profile, maxVol) {
  const p = PROFILES[profile];
  const vol = Math.log10(1 + kw.search_volume) / Math.log10(1 + maxVol);         // 0..1
  const ease = 1 - (kw.difficulty / 100);                                          // easier = higher
  const intent = p.intent[kw.intent] ?? 0.5;
  const momentum = kw.brand_rank == null ? 0.3 : kw.brand_rank <= 10 ? 1 : kw.brand_rank <= 30 ? 0.75 : 0.55; // striking distance
  const comp = kw.type === 'competitor' ? 1 : 0.5;
  // Sweet-spot bonus: worthwhile volume at attainable difficulty
  const sweet = (kw.search_volume > 500 && kw.difficulty < 55) ? 0.08 : 0;
  return Math.min(1, p.volume * vol + p.ease * ease + 0.2 * intent + p.momentum * momentum + p.competitor * comp + sweet);
}

function reasonFor(kw, profiles) {
  const parts = [];
  if (kw.brand_rank && kw.brand_rank <= 30) parts.push(`striking distance at #${kw.brand_rank}`);
  if (kw.difficulty < 35) parts.push('low difficulty, fast win');
  else if (kw.difficulty < 55) parts.push('attainable difficulty');
  if (kw.search_volume >= 5000) parts.push('high demand');
  else if (kw.search_volume >= 1000) parts.push('solid demand');
  if (kw.intent === 'transactional' || kw.intent === 'commercial') parts.push(`${kw.intent} intent matches ${profiles[0]} objective`);
  if (kw.type === 'competitor') parts.push('competitor gap opportunity');
  if (kw.type === 'ai') parts.push('AI/answer-engine visibility play');
  return parts.slice(0, 3).join('; ') || 'balanced volume-difficulty contribution';
}

async function run(project, keywords, progress) {
  progress(10, 'Parsing SEO objective into a selection weighting profile…');
  const profiles = detectProfile(project.objective);
  const primaryProfile = profiles[0];
  const maxVol = Math.max(...keywords.map(k => k.search_volume), 100);

  progress(30, `Objective profile: ${profiles.join(' + ')}. Scoring ${keywords.length} keywords on volume, difficulty, intent, competitor coverage & ranking momentum…`);
  for (const kw of keywords) {
    let s = 0;
    for (const pr of profiles) s += score(kw, pr, maxVol);
    kw.selection_score = Math.round((s / profiles.length) * 100) / 100;
    kw.selection_reason = reasonFor(kw, profiles);
  }

  progress(55, 'Selecting the optimal balanced portfolio per keyword category…');
  const selected = new Set();
  for (const [type, share] of Object.entries(TYPE_SHARE)) {
    const ofType = keywords.filter(k => k.type === type).sort((a, b) => b.selection_score - a.selection_score);
    const take = Math.max(type === 'primary' ? 15 : 10, Math.round(ofType.length * share));
    ofType.slice(0, take).forEach(k => selected.add(k.id));
  }

  // Optional Claude strategic review of the scored portfolio.
  if (claude.hasKey()) {
    progress(70, 'Claude strategy agent reviewing the scored portfolio against SERP dynamics…');
    const sample = keywords.map(k => ({ id: k.id, kw: k.keyword, type: k.type, vol: k.search_volume, kd: k.difficulty, intent: k.intent, rank: k.brand_rank, score: k.selection_score }));
    const text = await claude.ask(
      'You are a senior SEO strategist. Given a campaign objective and scored keywords, return JSON {"select":[ids],"drop":[ids],"notes":"…"} adjusting the selection for maximum objective attainment. Be data-driven; respect volume/difficulty trade-offs and SERP intent.',
      `Objective: ${project.objective}\nBrand: ${project.brand} (${project.category}, ${project.country})\nCurrently selected ids: ${[...selected].join(',')}\nKeywords: ${JSON.stringify(sample).slice(0, 60000)}`
      + await claude.brainBlock(project.id, 6000)
    );
    const adj = claude.parseJSON(text);
    if (adj) {
      (adj.select || []).forEach(id => selected.add(id));
      (adj.drop || []).forEach(id => selected.delete(id));
    }
  }

  progress(90, 'Finalizing selection with per-keyword strategic rationale…');
  return { selectedIds: [...selected], profiles, primaryProfile };
}

module.exports = { run, detectProfile };
