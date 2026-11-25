// AI Agent 4 — Keyword Narratives.
// Turns each keyword cluster into a content narrative: core story, sub-narratives,
// hooks, CTA lines, channel/placement plan (on-page, blogs, pillar pages, meta,
// headers, FAQs, author notes, alt text, programmatic & product pages) and
// projected optimization scores. Claude deepens the storylines when configured.
const claude = require('./claude');

const PLACEMENTS = [
  { area: 'Pillar page',        how: 'One definitive pillar targeting the cluster head term; H1 = narrative headline, sub-narratives as H2 sections, internally linked to every cluster blog.' },
  { area: 'Cluster blogs',      how: 'One blog per sub-narrative targeting its long-tail keywords; each links up to the pillar and sideways to sibling blogs.' },
  { area: 'On-page copy',       how: 'Weave the narrative promise into hero copy, benefit blocks and social proof on the closest commercial page.' },
  { area: 'Meta data',          how: 'Narrative hook compressed to ≤60-char titles and ≤155-char descriptions carrying the primary keyword first.' },
  { area: 'Headers (H1–H3)',    how: 'Sub-narrative phrasing as question-style H2/H3s to win PAA and AI-answer citations.' },
  { area: 'FAQs',               how: 'Each AI-optimization keyword becomes a schema-marked FAQ (FAQPage) answered in ≤50 words for answer-engine extraction.' },
  { area: 'Author notes / E-E-A-T', how: 'Expert bylines + first-hand experience notes reinforcing the authority claim of the narrative.' },
  { area: 'Alt text',           how: 'Descriptive alt text embedding secondary keywords naturally in supporting imagery and diagrams.' },
  { area: 'Programmatic pages', how: 'Template pages per city/variant for modifier patterns (near me, price, [country]) detected in the cluster.' },
  { area: 'Product pages',      how: 'Transactional keywords mapped to product/service pages with narrative-led benefit copy and Product schema.' }
];

function projectedScores(cluster) {
  const kd = cluster.members.reduce((s, m) => s + m.difficulty, 0) / cluster.members.length;
  const rankingNow = cluster.members.filter(m => m.brand_rank && m.brand_rank <= 30).length;
  const momentum = rankingNow / cluster.members.length;
  const base = Math.round(78 - kd * 0.25 + momentum * 12);
  return {
    content_relevance: Math.min(96, base + 10),
    onpage_optimization: Math.min(94, base + 6),
    ai_visibility: Math.min(92, base + (cluster.members.some(m => m.type === 'ai') ? 8 : 2)),
    sov_projection: Math.min(90, Math.round(45 + momentum * 30 + (60 - Math.min(60, kd)) * 0.4)),
    expected_rank_band: kd < 35 ? 'Top 3 in 3–4 months' : kd < 55 ? 'Top 5 in 4–6 months' : 'Top 10 in 6–9 months'
  };
}

function buildNarrative(project, cluster) {
  const head = cluster.members[0];
  const themes = cluster.name;
  const brand = project.brand;
  const longtails = cluster.members.filter(m => m.type === 'longtail' || m.type === 'ai');
  const commercial = cluster.members.filter(m => m.intent === 'transactional' || m.intent === 'commercial');

  const subNarratives = [];
  const groups = {};
  for (const m of cluster.members) {
    const key = m.intent;
    (groups[key] = groups[key] || []).push(m);
  }
  const angles = {
    informational: { angle: 'Educate & own the answer', story: `Position ${brand} as the definitive explainer for ${themes.toLowerCase()} — every question a buyer asks on the journey is answered by ${brand} first.` },
    commercial:    { angle: 'Comparison & consideration', story: `Win the shortlist moment: comparison, "best of" and review-style content that frames ${brand} as the credible market benchmark.` },
    transactional: { angle: 'Convert with confidence', story: `Remove last-mile friction: pricing clarity, proof and guarantees wrapped around high-intent ${themes.toLowerCase()} queries.` },
    navigational:  { angle: 'Defend & capture brand demand', story: `Protect branded and competitor-adjacent searches so ${brand} controls the narrative on its own name and category.` }
  };
  for (const [intent, members] of Object.entries(groups)) {
    const a = angles[intent] || angles.informational;
    subNarratives.push({
      title: `${a.angle}: ${clusterTopKw(members)}`,
      story: a.story,
      keywords: members.slice(0, 10).map(m => m.keyword),
      volume: members.reduce((s, m) => s + m.search_volume, 0)
    });
  }

  return {
    cluster: cluster.name,
    narrative: `${brand}: the authority on ${themes.toLowerCase()}`,
    story: `Build a single, coherent story that ${brand} owns ${themes.toLowerCase()} in ${project.country} — anchored on "${head.keyword}" (${head.search_volume.toLocaleString()}/mo) and reinforced by ${cluster.members.length - 1} supporting keywords. The narrative ladder moves searchers from education (${longtails.length} long-tail/AI queries) to decision (${commercial.length} commercial queries), so every piece of content compounds toward the campaign objective: ${project.objective}.`,
    sub_narratives: subNarratives,
    hooks: [
      `The straight-talking ${project.country} guide to ${head.keyword}`,
      `Roughly ${cluster.total_volume.toLocaleString()} people search this topic every month — here is what they are really after`,
      `The ${Math.max(3, Math.round(cluster.members.length / 3))} questions buyers ask before they choose, answered by ${brand}`,
      `A data-backed way to judge ${head.keyword}, minus the guesswork`
    ],
    ctas: [
      `Get your free ${project.category.toLowerCase()} assessment from ${brand}`,
      `See why teams switch to ${brand} — book a 15-minute walkthrough`,
      `Download the complete ${themes.toLowerCase()} checklist`,
      `Talk to a ${brand} specialist today`
    ],
    placements: PLACEMENTS,
    scores: projectedScores(cluster)
  };
}

function clusterTopKw(members) {
  return members.slice().sort((a, b) => b.search_volume - a.search_volume)[0].keyword;
}

async function run(project, clusters, progress) {
  progress(10, 'Narrative agent translating clusters into content storylines…');
  const out = clusters.map(c => ({ cluster_id: c.id, data: buildNarrative(project, c) }));

  if (claude.hasKey()) {
    progress(55, 'Claude strategy agent deepening hooks, CTAs and sub-narrative stories…');
    const brief = out.map((n, i) => ({ i, cluster: n.data.cluster, narrative: n.data.narrative, hooks: n.data.hooks.slice(0, 2) }));
    const text = await claude.ask(
      'You are a content strategy director. For each cluster narrative, sharpen it. Return JSON [{"i":n,"narrative":"…","hooks":["…"],"ctas":["…"]}]. Keep hooks punchy and specific.',
      `Brand: ${project.brand} (${project.category}, ${project.country})\nObjective: ${project.objective}\nNarratives: ${JSON.stringify(brief).slice(0, 40000)}`
      + await claude.brainBlock(project.id, 8000)
    );
    const adj = claude.parseJSON(text);
    if (Array.isArray(adj)) for (const a of adj) {
      const n = out[a.i]; if (!n) continue;
      if (a.narrative) n.data.narrative = a.narrative;
      if (Array.isArray(a.hooks) && a.hooks.length) n.data.hooks = [...a.hooks, ...n.data.hooks].slice(0, 5);
      if (Array.isArray(a.ctas) && a.ctas.length) n.data.ctas = [...a.ctas, ...n.data.ctas].slice(0, 5);
    }
  }
  progress(90, 'Projecting optimization scores per narrative…');
  return out;
}

module.exports = { run };
