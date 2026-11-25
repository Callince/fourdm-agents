// SEO Avatar — Multi-agent orchestration engine.
// Seven specialist agents run in PARALLEL, each producing a structured section of
// the strategy. An eighth Synthesis agent runs last, consuming all outputs.
// Every agent degrades gracefully: live DataForSEO/Ahrefs data when configured,
// Claude-written narrative when an Anthropic key is present, Demo Mode otherwise.

const db = require('./db');
const { dataforseo, hasDataForSeo, ahrefs, hasAhrefs, claude, claudeJson, hasAnthropic } = require('./connectors');
const demo = require('./demo');

const AGENTS = [
  { key: 'market',      label: 'Market & Brand Intelligence Agent' },
  { key: 'keywords',    label: 'Keyword Research Agent' },
  { key: 'competitors', label: 'Competitor Analysis Agent' },
  { key: 'backlinks',   label: 'Backlink & Authority Agent' },
  { key: 'technical',   label: 'Technical SEO Agent' },
  { key: 'serp',        label: 'SERP & Intent Agent' },
  { key: 'content',     label: 'Content Strategy Agent' },
  { key: 'synthesis',   label: 'Strategy Synthesis Agent' }
];

function loc(project) {
  return { location_code: project.country.location_code, language_code: project.country.language_code || 'en' };
}

// ---------- live agent implementations (DataForSEO-backed) ----------

async function liveMarket(project, tick) {
  const { location_code, language_code } = loc(project);
  const target = demo.domainOf(project.url);
  tick(30, 'Fetching domain rank overview…');
  const res = await dataforseo.domainRankOverview(target, location_code, language_code);
  const m = res?.[0]?.items?.[0]?.metrics?.organic || {};
  tick(80, 'Compiling market intelligence…');
  const base = demo.demoMarket(project);
  base.metrics = {
    organic_keywords: m.count ?? base.metrics.organic_keywords,
    organic_traffic: Math.round(m.etv ?? base.metrics.organic_traffic),
    domain_rank: base.metrics.domain_rank,
    visibility_share: base.metrics.visibility_share
  };
  base.live = true;
  return base;
}

async function liveKeywords(project, tick) {
  const { location_code, language_code } = loc(project);
  const seeds = project.keywords.length ? project.keywords.slice(0, 20) : [project.category];
  tick(25, `Mining keyword ideas for ${seeds.length} seed terms…`);
  const res = await dataforseo.keywordIdeas(seeds, location_code, language_code, 80);
  const items = res?.[0]?.items || [];
  if (!items.length) throw new Error('No keyword data returned');
  tick(70, `Clustering ${items.length} keywords by intent…`);
  const kws = items.map(it => ({
    keyword: it.keyword,
    volume: it.keyword_info?.search_volume ?? 0,
    difficulty: it.keyword_properties?.keyword_difficulty ?? 0,
    cpc: +(it.keyword_info?.cpc ?? 0).toFixed(2),
    intent: it.search_intent_info?.main_intent || 'informational',
    trend: 'stable'
  })).filter(k => k.volume > 0);
  const byIntent = {};
  for (const k of kws) (byIntent[k.intent] ||= []).push(k);
  const nameFor = i => i === 'informational' ? 'Learn & Discover' : i === 'commercial' ? 'Compare & Evaluate' : i === 'transactional' ? 'Purchase & Convert' : 'Brand & Navigation';
  return {
    live: true,
    totalAnalyzed: items.length,
    totalShown: kws.length,
    totalVolume: kws.reduce((s, k) => s + k.volume, 0),
    clusters: Object.entries(byIntent).map(([intent, keywords]) => ({ name: nameFor(intent), intent, keywords: keywords.sort((a, b) => b.volume - a.volume).slice(0, 30) })),
    quickWins: kws.filter(k => k.difficulty > 0 && k.difficulty < 35 && k.volume >= 100).sort((a, b) => b.volume - a.volume).slice(0, 10),
    longTail: kws.filter(k => k.keyword.split(' ').length >= 4).sort((a, b) => b.volume - a.volume).slice(0, 10)
  };
}

async function liveCompetitors(project, tick) {
  const { location_code, language_code } = loc(project);
  const brandDomain = demo.domainOf(project.url);
  const comps = project.competitors.map(demo.domainOf);
  const table = [];
  for (let i = 0; i < comps.length; i++) {
    tick(Math.round(10 + (i / comps.length) * 60), `Analysing ${comps[i]}…`);
    try {
      const res = await dataforseo.domainRankOverview(comps[i], location_code, language_code);
      const m = res?.[0]?.items?.[0]?.metrics?.organic || {};
      table.push({ domain: comps[i], organicKeywords: m.count ?? 0, organicTraffic: Math.round(m.etv ?? 0), domainRank: m.pos_1 != null ? undefined : undefined, commonKeywords: null });
    } catch { table.push({ domain: comps[i], organicKeywords: 0, organicTraffic: 0, commonKeywords: null }); }
  }
  tick(80, 'Computing keyword gaps vs top competitor…');
  let gaps = [];
  try {
    const top = [...table].sort((a, b) => b.organicTraffic - a.organicTraffic)[0];
    const res = await dataforseo.domainIntersection(top.domain, brandDomain, location_code, language_code, 25);
    gaps = (res?.[0]?.items || [])
      .filter(it => (it.first_domain_serp_element?.rank_group ?? 100) <= 20 && !(it.second_domain_serp_element))
      .map(it => ({
        keyword: it.keyword_data?.keyword,
        volume: it.keyword_data?.keyword_info?.search_volume ?? 0,
        difficulty: it.keyword_data?.keyword_properties?.keyword_difficulty ?? 0,
        competitorsRanking: 1
      })).slice(0, 12);
  } catch { /* gap analysis optional */ }
  const fallback = demo.demoCompetitors(project);
  return {
    live: true,
    table: table.sort((a, b) => b.organicTraffic - a.organicTraffic),
    gaps: gaps.length ? gaps : fallback.gaps,
    insights: fallback.insights
  };
}

async function liveBacklinks(project, tick) {
  const targets = [demo.domainOf(project.url), ...project.competitors.map(demo.domainOf)];
  const rows = [];
  for (let i = 0; i < targets.length; i++) {
    tick(Math.round(10 + (i / targets.length) * 75), `Backlink profile: ${targets[i]}…`);
    try {
      const res = await dataforseo.backlinksSummary(targets[i]);
      const it = res?.[0]?.items?.[0] || {};
      rows.push({
        domain: targets[i],
        backlinks: it.backlinks ?? 0,
        refDomains: it.referring_domains ?? 0,
        domainRank: it.rank ?? 0,
        dofollowPct: it.backlinks ? Math.round(100 * (1 - (it.referring_links_attributes?.nofollow ?? 0) / it.backlinks)) : null
      });
    } catch { rows.push({ domain: targets[i], backlinks: 0, refDomains: 0, domainRank: 0 }); }
  }
  const fallback = demo.demoBacklinks(project);
  return { live: true, brand: rows[0], competitors: rows.slice(1), strategy: fallback.strategy };
}

async function liveTechnical(project, tick) {
  tick(30, `Crawling ${project.url}…`);
  const res = await dataforseo.onPageInstant(project.url);
  const item = res?.[0]?.items?.[0];
  if (!item) throw new Error('Page could not be crawled');
  tick(75, 'Scoring on-page health…');
  const checks = [];
  const push = (name, ok, warn, detail) => checks.push({ name, status: ok ? 'pass' : warn ? 'warn' : 'fail', detail });
  const meta = item.meta || {}, pt = item.page_timing || {}, ch = item.checks || {};
  push('HTTPS & security', item.url?.startsWith('https'), false, item.url?.startsWith('https') ? 'Served over HTTPS.' : 'Page not served over HTTPS.');
  push('Title tag', !!meta.title && meta.title.length >= 15 && meta.title.length <= 65, !!meta.title, meta.title ? `"${meta.title}" (${meta.title.length} chars)` : 'Missing title tag.');
  push('Meta description', !!meta.description && meta.description.length >= 70 && meta.description.length <= 165, !!meta.description, meta.description ? `${meta.description.length} chars.` : 'Missing meta description.');
  push('H1 heading', (meta.htags?.h1 || []).length === 1, (meta.htags?.h1 || []).length > 0, `${(meta.htags?.h1 || []).length} H1 tag(s) found.`);
  push('Page speed (DOM complete)', (pt.dom_complete ?? 9999) < 2500, (pt.dom_complete ?? 9999) < 5000, `DOM complete in ${((pt.dom_complete ?? 0) / 1000).toFixed(1)}s.`);
  push('Content volume', (meta.content?.plain_text_word_count ?? 0) > 300, (meta.content?.plain_text_word_count ?? 0) > 100, `${meta.content?.plain_text_word_count ?? 0} words of indexable copy.`);
  push('Internal links', (meta.internal_links_count ?? 0) > 10, (meta.internal_links_count ?? 0) > 3, `${meta.internal_links_count ?? 0} internal links on page.`);
  push('Images with alt text', !ch.no_image_alt, true, ch.no_image_alt ? 'Images missing alt attributes.' : 'Alt attributes present.');
  push('Canonical tag', !!meta.canonical, true, meta.canonical ? `Canonical → ${meta.canonical}` : 'No canonical tag found.');
  push('Structured data', (item.page_meta?.schema_types || meta.schema_types || []).length > 0, true, 'Schema presence checked on rendered HTML.');
  const score = item.onpage_score ? Math.round(item.onpage_score) : Math.round(100 - checks.reduce((s, c) => s + (c.status === 'fail' ? 12 : c.status === 'warn' ? 6 : 0), 0));
  return { live: true, url: project.url, score, checks, recommendations: demo.demoTechnical(project).recommendations };
}

async function liveSerp(project, tick) {
  const { location_code, language_code } = loc(project);
  const seeds = (project.keywords.length ? project.keywords : [project.category]).slice(0, 5);
  const out = [];
  for (let i = 0; i < seeds.length; i++) {
    tick(Math.round(10 + (i / seeds.length) * 75), `Live SERP: “${seeds[i]}”…`);
    try {
      const res = await dataforseo.serpOrganic(seeds[i], location_code, language_code, 10);
      const items = res?.[0]?.items || [];
      const organic = items.filter(x => x.type === 'organic').slice(0, 5);
      const features = [...new Set(items.map(x => x.type).filter(t => t && t !== 'organic'))]
        .map(t => t.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())).slice(0, 5);
      out.push({
        keyword: seeds[i],
        intent: 'commercial',
        features: features.length ? features : ['Organic only'],
        topResults: organic.map(o => ({ position: o.rank_group, domain: o.domain, title: o.title }))
      });
    } catch { /* skip keyword */ }
  }
  if (!out.length) throw new Error('No SERP data returned');
  return { live: true, keywords: out, insights: demo.demoSerp(project).insights };
}

// ---------- AI narrative enrichment (Anthropic) ----------

async function enrichWithClaude(project, outputs, tick) {
  tick(20, 'Claude is writing the strategy narrative…');
  const brief = {
    brand: project.brand, category: project.category, url: project.url,
    competitors: project.competitors, country: project.country.name,
    targetKeywords: project.keywords, objective: project.objective,
    keywordSummary: { totalVolume: outputs.keywords?.totalVolume, quickWins: outputs.keywords?.quickWins?.slice(0, 8) },
    competitorTable: outputs.competitors?.table, keywordGaps: outputs.competitors?.gaps?.slice(0, 8),
    backlinks: { brand: outputs.backlinks?.brand, competitors: outputs.backlinks?.competitors },
    technicalScore: outputs.technical?.score,
    technicalIssues: outputs.technical?.checks?.filter(c => c.status !== 'pass').map(c => c.name),
    serpInsights: outputs.serp?.insights
  };
  const json = await claudeJson(
    `You are building an SEO strategy for the brand below. Using ONLY this data, produce a JSON object with keys:
"executiveSummary" (string, 150-220 words, specific to this brand and data),
"objectives" (array of 4-5 {objective, how}),
"roadmap" (array of exactly 3 {phase, timeframe, focus, actions:[4 strings]} covering a 90-day plan),
"kpis" (array of 4-5 {metric, baseline, target90d, target12m}),
"risks" (array of 3 strings).

DATA:\n${JSON.stringify(brief, null, 2)}`,
    { maxTokens: 4000 }
  );
  tick(90, 'Finalising synthesis…');
  return { ...demo.demoSynthesis(project, outputs), ...json, aiGenerated: true };
}

// ---------- pipeline ----------

const IMPLS = {
  market:      { live: liveMarket,      demo: demo.demoMarket },
  keywords:    { live: liveKeywords,    demo: demo.demoKeywords },
  competitors: { live: liveCompetitors, demo: demo.demoCompetitors },
  backlinks:   { live: liveBacklinks,   demo: demo.demoBacklinks },
  technical:   { live: liveTechnical,   demo: demo.demoTechnical },
  serp:        { live: liveSerp,        demo: demo.demoSerp },
  content:     { live: null,            demo: demo.demoContent }   // content plan is derived, always synthesised locally/AI
};

async function runAgent(runId, project, key, useLive) {
  const tick = (progress, message) => db.updateAgent(runId, key, { progress, message });
  db.updateAgent(runId, key, { status: 'running', progress: 5, message: 'Initialising…' });
  const impl = IMPLS[key];
  let output; let note = null;
  try {
    if (useLive && impl.live) {
      output = await impl.live(project, tick);
    } else {
      // demo mode: simulate staged work so the UI reads naturally
      const stages = ['Collecting signals…', 'Processing data…', 'Scoring & ranking…', 'Writing findings…'];
      for (let i = 0; i < stages.length; i++) {
        tick(15 + i * 20, stages[i]);
        await new Promise(r => setTimeout(r, 500 + Math.random() * 900));
      }
      output = impl.demo(project);
    }
  } catch (err) {
    note = `Live data unavailable (${err.message}) — using modelled estimates.`;
    output = impl.demo(project);
  }
  if (note) output._note = note;
  db.updateAgent(runId, key, { status: 'complete', progress: 100, message: 'Complete', output });
  return output;
}

async function runPipeline(projectId) {
  const project = db.getProject(projectId);
  const useLive = hasDataForSeo();
  const runId = db.createRun(projectId, useLive ? 'dataforseo' : 'demo');
  for (const a of AGENTS) db.initAgent(runId, a.key, a.label);

  // fire-and-forget: the HTTP handler returns runId immediately, client polls
  (async () => {
    try {
      const parallelKeys = AGENTS.filter(a => a.key !== 'synthesis').map(a => a.key);
      const results = await Promise.allSettled(parallelKeys.map(k => runAgent(runId, project, k, useLive)));
      const outputs = {};
      parallelKeys.forEach((k, i) => { if (results[i].status === 'fulfilled') outputs[k] = results[i].value; });

      // synthesis agent
      const tick = (progress, message) => db.updateAgent(runId, 'synthesis', { progress, message });
      db.updateAgent(runId, 'synthesis', { status: 'running', progress: 10, message: 'Consolidating all agent outputs…' });
      let synth;
      try {
        synth = hasAnthropic()
          ? await enrichWithClaude(project, outputs, tick)
          : (await new Promise(r => setTimeout(r, 1200)), demo.demoSynthesis(project, outputs));
      } catch (err) {
        synth = demo.demoSynthesis(project, outputs);
        synth._note = `AI synthesis unavailable (${err.message}) — using strategy templates.`;
      }
      db.updateAgent(runId, 'synthesis', { status: 'complete', progress: 100, message: 'Complete', output: synth });
      db.finishRun(runId, 'complete');
    } catch (err) {
      db.updateAgent(runId, 'synthesis', { status: 'failed', message: err.message, error: err.message });
      db.finishRun(runId, 'failed');
    }
  })();

  return runId;
}

module.exports = { runPipeline, AGENTS, hasDataForSeo, hasAnthropic, hasAhrefs };
