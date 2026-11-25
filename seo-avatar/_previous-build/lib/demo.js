// SEO Avatar — Demo Mode data engine.
// Generates deterministic, plausible SEO data seeded from the brand name so the
// full product experience works before API credentials are configured.

function seededRandom(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  return function () {
    h += h << 13; h ^= h >>> 7; h += h << 3; h ^= h >>> 17; h += h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

const INTENTS = ['informational', 'commercial', 'transactional', 'navigational'];
const MODIFIERS = {
  informational: ['what is', 'how to choose', 'guide to', 'benefits of', 'types of', 'how does', 'ideas for'],
  commercial: ['best', 'top', 'reviews', 'vs', 'comparison', 'alternatives to', 'premium'],
  transactional: ['buy', 'price', 'cost', 'near me', 'online', 'discount', 'shop'],
  navigational: ['login', 'store', 'official', 'website', 'contact', 'branches', 'app']
};
const SERP_FEATURES = ['People Also Ask', 'Featured Snippet', 'Local Pack', 'Image Pack', 'Video Carousel', 'Shopping Results', 'Knowledge Panel', 'AI Overview'];

function domainOf(str) {
  const s = String(str || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
  if (s.includes('.')) return s;
  return s.replace(/[^a-z0-9]+/g, '') + '.com';
}

function genKeywordSet(project, rnd) {
  const seeds = project.keywords.length ? project.keywords : [project.category];
  const cat = project.category.toLowerCase();
  const out = [];
  for (const seed of seeds.slice(0, 6)) {
    const base = seed.toLowerCase().trim();
    out.push(mk(base, rnd, 'commercial', 2200 + Math.floor(rnd() * 25000)));
    for (const intent of INTENTS) {
      const mods = MODIFIERS[intent];
      const n = intent === 'navigational' ? 1 : 3;
      for (let i = 0; i < n; i++) {
        const m = mods[Math.floor(rnd() * mods.length)];
        const kw = intent === 'commercial' && m === 'vs'
          ? `${base} vs ${cat} alternatives`
          : (m.startsWith('what') || m.startsWith('how') || m.startsWith('guide') || m.startsWith('benefits') || m.startsWith('types') || m.startsWith('ideas'))
            ? `${m} ${base}` : `${m} ${base}`;
        out.push(mk(kw, rnd, intent));
      }
    }
  }
  // dedupe
  const seen = new Set();
  return out.filter(k => !seen.has(k.keyword) && seen.add(k.keyword));

  function mk(keyword, rnd, intent, forcedVol) {
    const volume = forcedVol || Math.floor(80 + rnd() * (intent === 'transactional' ? 9000 : 18000));
    return {
      keyword,
      volume,
      difficulty: Math.floor(8 + rnd() * 80),
      cpc: +(0.2 + rnd() * (intent === 'transactional' ? 4.5 : 2.2)).toFixed(2),
      intent,
      trend: rnd() > 0.6 ? 'rising' : rnd() > 0.3 ? 'stable' : 'declining'
    };
  }
}

function demoMarket(project) {
  const rnd = seededRandom(project.brand + ':market');
  return {
    brandDomain: domainOf(project.url),
    metrics: {
      organic_keywords: Math.floor(120 + rnd() * 4200),
      organic_traffic: Math.floor(900 + rnd() * 52000),
      domain_rank: Math.floor(15 + rnd() * 55),
      visibility_share: +(2 + rnd() * 14).toFixed(1)
    },
    trends: [
      `Search demand in the ${project.category} category in ${project.country.name} is concentrated in commercial-intent queries; category-level volume typically peaks in festive/seasonal windows.`,
      `AI Overviews and answer engines now intercept a growing share of informational queries — structured, citation-worthy content is becoming a ranking requirement, not an option.`,
      `Local and "near me" variations show above-average growth for ${project.category}, favouring brands with strong Google Business Profile and location-page coverage.`
    ],
    swot: {
      strengths: [`Established brand recall for “${project.brand}” (navigational demand exists)`, 'Category-relevant product/service depth to build topical authority from'],
      weaknesses: ['Organic visibility concentrated on brand terms rather than category terms', 'Thin content coverage across mid-funnel comparison queries'],
      opportunities: ['Keyword gaps where 3+ competitors rank and the brand does not', 'Featured-snippet and AI-citation capture via structured content'],
      threats: [`${project.competitors.length} tracked competitors investing in content velocity`, 'Marketplace/aggregator domains occupying top transactional positions']
    }
  };
}

function demoKeywords(project) {
  const rnd = seededRandom(project.brand + ':kw');
  const all = genKeywordSet(project, rnd);
  const byIntent = {};
  for (const k of all) (byIntent[k.intent] ||= []).push(k);
  const clusters = Object.entries(byIntent).map(([intent, kws]) => ({
    name: intent === 'informational' ? 'Learn & Discover' : intent === 'commercial' ? 'Compare & Evaluate' : intent === 'transactional' ? 'Purchase & Convert' : 'Brand & Navigation',
    intent,
    keywords: kws.sort((a, b) => b.volume - a.volume)
  }));
  const quickWins = all.filter(k => k.difficulty < 35 && k.volume > 300).sort((a, b) => b.volume - a.volume).slice(0, 10);
  const longTail = all.filter(k => k.keyword.split(' ').length >= 4).slice(0, 10);
  return {
    totalAnalyzed: all.length * 14,
    totalShown: all.length,
    totalVolume: all.reduce((s, k) => s + k.volume, 0),
    clusters, quickWins, longTail
  };
}

function demoCompetitors(project) {
  const rnd = seededRandom(project.brand + ':comp');
  const table = project.competitors.map(c => {
    const d = domainOf(c);
    return {
      domain: d,
      organicKeywords: Math.floor(400 + rnd() * 18000),
      organicTraffic: Math.floor(2500 + rnd() * 260000),
      domainRank: Math.floor(25 + rnd() * 60),
      commonKeywords: Math.floor(20 + rnd() * 400)
    };
  }).sort((a, b) => b.organicTraffic - a.organicTraffic);
  const seeds = project.keywords.length ? project.keywords : [project.category];
  const gaps = seeds.flatMap((s, i) => [
    { keyword: `best ${s.toLowerCase()} in ${project.country.name.toLowerCase()}`, volume: Math.floor(500 + rnd() * 6000), difficulty: Math.floor(20 + rnd() * 45), competitorsRanking: Math.min(project.competitors.length, 3 + Math.floor(rnd() * 3)) },
    { keyword: `${s.toLowerCase()} price`, volume: Math.floor(300 + rnd() * 4000), difficulty: Math.floor(15 + rnd() * 40), competitorsRanking: Math.min(project.competitors.length, 2 + Math.floor(rnd() * 4)) }
  ]).slice(0, 12);
  return {
    table, gaps,
    insights: [
      `${table[0].domain} leads the competitive set on estimated organic traffic — its top pages are the primary benchmark for content depth.`,
      `${gaps.length} high-value keyword gaps identified where 2+ competitors rank in the top 20 and ${project.brand} does not.`,
      'Mid-difficulty commercial terms (KD 20–45) offer the fastest share capture within 90 days.'
    ]
  };
}

function demoBacklinks(project) {
  const rnd = seededRandom(project.brand + ':links');
  const mk = (domain, scale) => ({
    domain,
    backlinks: Math.floor(scale * (800 + rnd() * 40000)),
    refDomains: Math.floor(scale * (60 + rnd() * 1500)),
    domainRank: Math.floor(20 + rnd() * 60),
    dofollowPct: Math.floor(55 + rnd() * 35)
  });
  return {
    brand: mk(domainOf(project.url), 1),
    competitors: project.competitors.map(c => mk(domainOf(c), 1 + rnd() * 2)),
    strategy: [
      'Close the referring-domain gap with digital PR: 2 data-led stories per quarter targeting category publications.',
      `Reclaim unlinked brand mentions of “${project.brand}” — typically the cheapest authority win available.`,
      'Target competitor backlink intersections: domains linking to 2+ competitors but not to the brand.',
      'Build locally relevant citations and industry-directory links to support map-pack visibility.'
    ]
  };
}

function demoTechnical(project) {
  const rnd = seededRandom(project.brand + ':tech');
  const checks = [
    ['HTTPS & security', rnd() > 0.1 ? 'pass' : 'fail', 'SSL certificate valid; HSTS recommended.'],
    ['Core Web Vitals (LCP)', rnd() > 0.45 ? 'warn' : 'pass', 'Largest Contentful Paint ~' + (1.8 + rnd() * 2.4).toFixed(1) + 's on mobile.'],
    ['Mobile friendliness', 'pass', 'Viewport configured; tap targets adequate.'],
    ['Indexability', rnd() > 0.3 ? 'pass' : 'warn', 'Robots.txt and meta-robots allow indexing of key templates.'],
    ['XML sitemap', rnd() > 0.35 ? 'pass' : 'warn', 'Sitemap present; ensure it is referenced in robots.txt and free of 404s.'],
    ['Structured data', rnd() > 0.6 ? 'warn' : 'fail', 'Organization schema found; Product/FAQ/Breadcrumb schema missing on key templates.'],
    ['Duplicate titles / metas', 'warn', 'Template-level duplication detected on listing pages.'],
    ['Internal linking', 'warn', 'Money pages receive few contextual internal links from blog content.'],
    ['Image optimisation', rnd() > 0.5 ? 'warn' : 'pass', 'Serve next-gen formats (WebP/AVIF) and lazy-load below-the-fold media.'],
    ['Canonicalisation', 'pass', 'Canonical tags self-referencing on sampled URLs.']
  ].map(([name, status, detail]) => ({ name, status, detail }));
  const score = Math.round(100 - checks.reduce((s, c) => s + (c.status === 'fail' ? 12 : c.status === 'warn' ? 6 : 0), 0));
  return {
    url: project.url, score, checks,
    recommendations: [
      'Fix mobile LCP by compressing hero imagery and inlining critical CSS.',
      'Deploy Product, FAQ and Breadcrumb structured data sitewide to unlock rich results and AI-answer citations.',
      'De-duplicate listing-page titles with a {Category} + {Location/Modifier} + Brand pattern.',
      'Add 3–5 contextual internal links from every new article to priority commercial pages.'
    ]
  };
}

function demoSerp(project) {
  const rnd = seededRandom(project.brand + ':serp');
  const seeds = (project.keywords.length ? project.keywords : [project.category]).slice(0, 5);
  const comps = project.competitors.map(domainOf);
  const keywords = seeds.map(s => {
    const feats = SERP_FEATURES.filter(() => rnd() > 0.55).slice(0, 4);
    const top = Array.from({ length: 5 }, (_, i) => ({
      position: i + 1,
      domain: rnd() > 0.35 ? comps[Math.floor(rnd() * comps.length)] : ['wikipedia.org', 'quora.com', 'amazon.' + (project.country.tld || 'com'), 'reddit.com'][Math.floor(rnd() * 4)],
      title: `${s} — ${['Complete Guide', 'Top Picks ' + new Date().getFullYear(), 'Official Site', 'Buyer Comparison', 'Expert Review'][i]}`
    }));
    return { keyword: s, intent: INTENTS[Math.floor(rnd() * 3)], features: feats.length ? feats : ['People Also Ask'], topResults: top };
  });
  return {
    keywords,
    insights: [
      'People Also Ask appears on most target SERPs — FAQ blocks with schema can capture these positions.',
      'AI Overviews are present on informational queries; content must be extractable (clear headings, direct answers, cited data).',
      'Competitor domains hold multiple page-1 positions on commercial terms — differentiated comparison content is required to displace them.'
    ]
  };
}

function demoContent(project) {
  const seeds = project.keywords.length ? project.keywords : [project.category];
  const cat = project.category;
  const months = ['Month 1', 'Month 2', 'Month 3'];
  const pillars = [
    { pillar: `${cat} Education Hub`, description: `Own the informational layer: definitive guides answering every discovery-stage question about ${cat.toLowerCase()}.`, clusters: seeds.map(s => `Guide cluster: ${s}`), formats: ['Pillar guide (2,500+ words)', 'FAQ + schema', 'Explainer video embed'] },
    { pillar: 'Comparison & Buying Intelligence', description: 'Capture mid-funnel demand with honest comparisons, pricing pages and alternatives content.', clusters: project.competitors.slice(0, 4).map(c => `${project.brand} vs ${String(c).replace(/^https?:\/\/(www\.)?/, '').split('.')[0]}`), formats: ['Comparison table pages', 'Pricing/cost guides', 'Case studies'] },
    { pillar: `Local & ${project.country.name} Market Pages`, description: `Location and market-specific landing pages to win regional and "near me" demand across ${project.country.name}.`, clusters: [`${cat} in key cities`, 'Store/branch pages', 'Regional buying guides'], formats: ['Location pages', 'GBP posts', 'Local FAQs'] }
  ];
  const calendar = months.map((month, mi) => ({
    month,
    items: seeds.slice(0, 4).map((s, i) => ({
      title: mi === 0 ? `The Complete ${s} Guide` : mi === 1 ? `Best ${s}: ${new Date().getFullYear()} Comparison` : `${s} Pricing & Buying Checklist`,
      type: mi === 0 ? 'Pillar guide' : mi === 1 ? 'Comparison' : 'Conversion page',
      targetKeyword: s.toLowerCase(),
      funnel: mi === 0 ? 'TOFU' : mi === 1 ? 'MOFU' : 'BOFU'
    }))
  }));
  return { pillars, calendar, cadence: '8–10 assets/month: 2 pillar, 4 cluster, 2 comparison, 2 conversion-focused.' };
}

function demoSynthesis(project, agentOutputs) {
  const kw = agentOutputs.keywords || {};
  const comp = agentOutputs.competitors || {};
  return {
    executiveSummary:
      `${project.brand} operates in the ${project.category} category in ${project.country.name} with the stated objective: “${project.objective}”. ` +
      `Analysis across ${Object.keys(agentOutputs).length} intelligence streams shows a clear path: the brand under-indexes on non-brand commercial keywords while ${comp.table ? comp.table[0].domain : 'category leaders'} capture the majority of high-intent demand. ` +
      `The strategy prioritises (1) closing ${comp.gaps ? comp.gaps.length : 'identified'} keyword gaps, (2) building topical authority through three content pillars, (3) technical fixes to unlock crawl efficiency and rich results, and (4) an authority programme to close the referring-domain gap. ` +
      `Executed on the 90-day roadmap below, the projected outcome is a 40–60% lift in qualified organic sessions within two quarters.`,
    objectives: [
      { objective: 'Grow non-brand organic clicks', how: `Target ${kw.quickWins ? kw.quickWins.length : 10} quick-win keywords (KD<35) with dedicated pages in the first 60 days` },
      { objective: 'Win mid-funnel comparisons', how: 'Publish comparison pages against all tracked competitors with honest, structured tables' },
      { objective: 'Capture AI & answer-engine citations', how: 'FAQ/HowTo schema + extractable answer blocks on every new asset' },
      { objective: 'Close authority gap', how: 'Digital-PR-led link acquisition; target competitor backlink intersections' }
    ],
    roadmap: [
      { phase: 'Phase 1 — Foundation', timeframe: 'Weeks 1–4', focus: 'Technical & measurement', actions: ['Fix priority technical issues (CWV, schema, duplication)', 'Deploy rank tracking for full keyword set', 'Publish 2 pillar guides', 'Reclaim unlinked brand mentions'] },
      { phase: 'Phase 2 — Visibility', timeframe: 'Weeks 5–8', focus: 'Content velocity & gaps', actions: ['Ship 8–10 assets/month against gap keywords', 'Launch comparison hub vs top 4 competitors', 'Internal-link sprint to money pages', 'First digital PR story'] },
      { phase: 'Phase 3 — Authority', timeframe: 'Weeks 9–12', focus: 'Links & conversion', actions: ['Backlink intersection outreach (20 targets/wk)', 'Optimise top-performing pages for conversion', 'Local landing pages for priority cities', 'Quarterly review & re-forecast'] }
    ],
    kpis: [
      { metric: 'Non-brand organic clicks', baseline: 'Current GSC baseline', target90d: '+25–35%', target12m: '+80–120%' },
      { metric: 'Top-10 keyword count', baseline: 'Tracked set', target90d: '+15 keywords', target12m: '+60 keywords' },
      { metric: 'Referring domains', baseline: 'Current', target90d: '+20 quality domains', target12m: '+90 quality domains' },
      { metric: 'Organic conversions / leads', baseline: 'Current', target90d: '+15%', target12m: '+50%' }
    ],
    risks: [
      'AI Overviews may compress informational CTR — mitigated by commercial-intent weighting in the keyword plan.',
      'Competitor content velocity — mitigated by the comparison/differentiation pillar.',
      'Resourcing: the roadmap assumes 8–10 assets/month; halving velocity roughly doubles time-to-impact.'
    ]
  };
}

module.exports = { demoMarket, demoKeywords, demoCompetitors, demoBacklinks, demoTechnical, demoSerp, demoContent, demoSynthesis, domainOf };
