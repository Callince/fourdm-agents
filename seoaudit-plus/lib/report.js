// The downloadable report. One REPORT MODEL (sections → blocks) is built from
// the run's stored data; the Report Designer agent (Anthropic Sonnet) sets the
// colour system, cover, executive summary, insight headlines and storyline; the
// Python renderer (probe/report.py) turns the same model into .docx, .pptx,
// .xlsx and .pdf so the four files never disagree with each other or with the
// dashboard.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const probe = require('./probe');
const agents = require('./agents');
const models = require('./models');
const C = require('./connectors');
const A = require('./audits');

const os = require('os');
// App-internal working folder (report models, legacy files). The REPORTS the
// user keeps go to a visible folder: Settings → "Reports folder", default
// ~/Downloads/SEOAudit++ Reports.
const EXPORTS = path.join(__dirname, '..', 'exports');
const DEFAULT_ROOT = path.join(os.homedir(), 'Downloads', 'SEOAudit++ Reports');
function reportsRoot() {
  const v = String(db.getSetting('reports_dir') || '').trim();
  return v ? path.resolve(v.replace(/^~(?=$|\/)/, os.homedir())) : DEFAULT_ROOT;
}
// rename, or copy+remove when the target is on another volume.
function moveFile(a, b) { try { fs.renameSync(a, b); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(a, b); fs.unlinkSync(a); } }
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-IN');
const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

function load(runId) {
  const run = db.getRun(runId);
  if (!run) throw new Error('run not found');
  const d = db.getStage(runId, 'dashboard');
  if (!d) throw new Error('This run has no finished dashboard yet.');
  // White-label: the brand's organisation decides the product name and footer on every report.
  let white_label = { product: 'SEOAudit++' };
  try { const o = db.db.prepare('SELECT o.branding FROM projects p JOIN organisation o ON o.id = p.org_id WHERE p.id = ?').get(run.project_id); if (o) white_label = { product: 'SEOAudit++', ...JSON.parse(o.branding || '{}') }; } catch { /* default */ }
  return {
    white_label,
    run, d, audits: db.getStage(runId, 'audits'), strategy: db.getStage(runId, 'strategy'), wp: db.getStage(runId, 'workplan'),
    ranking: db.getStage(runId, 'rankings'), universe: db.getStage(runId, 'keywords'), agents: db.getStage(runId, 'agents') || {},
    portfolio: db.getStage(runId, 'portfolio') || null
  };
}

function digest(L) {
  const d = L.d;
  return {
    brand: d.brand, domain: d.domain, category: d.category, narrative: d.narrative, periods: d.periods.map(p => p.label),
    health: d.health, health_after_phase1: d.healthPhase1, health_after_all: d.healthAfter, scores: d.scores,
    findings: d.severity, impact_clicks_per_month: d.impact.total, traffic_base: d.impact.base,
    sov: d.sov.narrative.map(s => ({ period: s.period, domain: s.domain, sov: s.sov, share: s.share })),
    target: d.strategy.targets && { now: d.strategy.targets.current.sov, target: d.strategy.targets.target && d.strategy.targets.target.sov, months: d.strategy.targets.horizon_months, leader: d.strategy.targets.leader },
    keywords: d.keywords.total, classes: d.keywords.classes, portfolio: d.strategy.portfolio.length,
    workplan: d.workplan.totals, top_findings: d.topFindings.slice(0, 8).map(f => ({ id: f.id, title: f.title, severity: f.severity })),
    movement: d.movement && { improved: d.movement.improved, declined: d.movement.declined, new: d.movement.new, lost: d.movement.lost }
  };
}

async function design(runId, { force = false } = {}) {
  const saved = db.getStage(runId, 'design');
  if (saved && !force) return saved;
  const L = load(runId);
  const assign = models.assignment().designer;
  let out;
  try {
    const r = await agents.designerAgent({ project: { brand: L.d.brand }, domain: L.d.domain }, assign, digest(L));
    out = r.output;
    if (r.meta) db.saveAgent(runId, { agent: 'designer', provider: r.meta.provider, model: r.meta.model, status: 'done', ms: r.meta.ms, cost_usd: r.meta.cost || 0, output: out });
  } catch (e) {
    out = { ...agents.DEFAULT_DESIGN, cover: { ...agents.DEFAULT_DESIGN.cover, subtitle: `${L.d.brand} · ${L.d.domain}` }, source: `built-in design (designer failed: ${e.message.slice(0, 120)})` };
    db.saveAgent(runId, { agent: 'designer', provider: assign.provider, model: assign.id, status: 'error', error: e.message });
  }
  db.saveStage(runId, 'design', out);
  return out;
}

function auditSection(key, L, ds) {
  const fs_ = (L.audits.findings || []).filter(f => f.audit === key).sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
  const ag = (L.agents || {})[key] || {};
  const rem = new Map((ag.remedies || []).map(r => [r.finding, r]));
  const blocks = [];
  blocks.push({ type: 'kpis', items: [
    { label: 'Score', value: L.d.scores[key] == null ? '—' : `${L.d.scores[key]}/100`, tone: L.d.scores[key] >= 75 ? 'positive' : L.d.scores[key] >= 50 ? 'neutral' : 'negative' },
    { label: 'After critical+high fixes', value: L.d.scoresPhase1 && L.d.scoresPhase1[key] != null ? `${L.d.scoresPhase1[key]}/100` : '—', tone: 'positive' },
    { label: 'Findings', value: String(fs_.filter(f => f.severity !== 'info').length), sub: ['critical', 'high', 'medium', 'low'].map(s => `${fs_.filter(f => f.severity === s).length} ${s}`).join(' · ') },
    { label: L.d.impact.base.kind === 'estimate' ? 'Estimated clicks/month at stake' : 'Clicks/month at stake', value: L.d.impact.base.kind === 'none' ? 'not quantified' : `${fmt((L.d.impact.byAudit[key] || {}).low)}–${fmt((L.d.impact.byAudit[key] || {}).high)}`, tone: 'accent' }
  ] });
  if (ag.summary) blocks.push({ type: 'text', text: ag.summary });
  // Brand vs competitors, measured (Local / Merchant): the table the findings are judged against.
  const cmp = (fs_.find(f => f.evidence && Array.isArray(f.evidence.comparison)) || {}).evidence;
  if (cmp && key === 'local') blocks.push({ type: 'table', title: 'Google Business listings — brand vs competitors', columns: ['Domain', 'Listing found (cities)', 'Claimed', 'Rating', 'Reviews', 'Local-pack share'],
    rows: cmp.comparison.map(r => [r.domain, r.found, r.claimed == null ? '—' : String(r.claimed), r.rating ?? '—', r.reviews == null ? '—' : fmt(r.reviews), r.local_pack_share_pct == null ? '—' : `${r.local_pack_share_pct}%`]), widths: [2.2, 1.4, 0.9, 0.8, 0.9, 1.3] });
  if (cmp && key === 'merchant') blocks.push({ type: 'table', title: 'Google Shopping — brand vs competitors', columns: ['Domain', 'Shopping results', 'Own store', 'Third-party', 'Rated', 'Carousel share'],
    rows: cmp.comparison.map(r => [r.domain, String(r.shopping_results), String(r.own_store_results), String(r.third_party), String(r.rated), r.carousel_share_pct == null ? '—' : `${r.carousel_share_pct}%`]), widths: [2.2, 1.2, 1, 1, 0.8, 1.2] });
  if (fs_.length) blocks.push({ type: 'table', title: 'Findings', columns: ['ID', 'Severity', 'Finding', 'Affected', 'Effort (h)', 'Clicks/mo on fix'],
    rows: fs_.filter(f => f.severity !== 'info').map(f => [f.id, f.severity, f.title, fmt(f.affected), String(f.effort_h), f.impact && f.impact.clicks_high != null ? `${fmt(f.impact.clicks_low)}–${fmt(f.impact.clicks_high)}` : '—']), widths: [1.2, 0.9, 4.4, 0.9, 0.9, 1.3] });
  const items = fs_.filter(f => f.severity !== 'info').slice(0, 14).map(f => {
    const r = rem.get(f.id) || {};
    return { id: f.id, severity: f.severity, title: f.title, diagnosis: r.diagnosis || '', steps: (r.steps && r.steps.length ? r.steps : [f.fix]).slice(0, 8),
      code: r.code && r.code.snippet ? { language: r.code.language, snippet: String(r.code.snippet).slice(0, 2500) } : null, owner: r.owner || f.owner, effort: r.effort_hours || f.effort_h,
      validation: r.validation || '', impact: f.impact && f.impact.clicks_high != null ? `${fmt(f.impact.clicks_low)}–${fmt(f.impact.clicks_high)} clicks/month · +${f.impact.score_gain || 0} score` : '', urls: (f.urls || []).slice(0, 5) };
  });
  if (key === 'backlinks') {
    const lk = L.d.links || {}, rows = [lk.brand, ...(lk.competitors || [])].filter(Boolean);
    if (rows.some(c => c.refdomains_clean != null)) blocks.push({ type: 'table', title: 'Link profile (clean = spam score under 30)', columns: ['Domain', 'Clean referring domains', 'All referring domains', 'Authority rank'], rows: rows.map(c => [c.domain, fmt(c.refdomains_clean), fmt(c.refdomains_dfs ?? c.refdomains), String(c.rank ?? '—')]) });
  }
  if (items.length) blocks.push({ type: 'findings', items });
  return { key, title: A.AUDITS[key], headline: (ds.headlines || {})[key] || '', blocks };
}

function buildModel(L, ds) {
  const d = L.d;
  const S = [];
  const per = d.periods;
  const brand = d.domain;
  const comps = (d.competitors || []).filter(c => c.domain).map(c => c.domain);
  const domains = [brand, ...comps];
  S.push({ key: 'cover', title: ds.cover.title, subtitle: ds.cover.subtitle || `${d.brand} · ${d.domain}`, tagline: ds.cover.tagline, meta: [...(d.measurement ? [`Audit date: ${d.measurement.audit_date}`] : []), `Category: ${d.category || '—'}`, `Narrative: ${d.narrative || (d.seeds || []).join(', ')}`, `Period: ${per.map(p => p.label).join('  vs  ')}`, `Generated ${new Date().toISOString().slice(0, 10)} by SEOAudit++`] });
  S.push({ key: 'summary', title: 'Executive summary', headline: '', blocks: [
    ...(d.measurement && d.measurement.not_measured.length ? [{ type: 'callout', text: `Read this first: ${d.measurement.search_console ? 'GA4' : 'Search Console'} is not connected for ${d.brand}. ${d.impact.base.kind === 'measured' ? 'Click figures here come from Search Console.' : `Traffic figures here are ${d.impact.base.kind === 'estimate' ? 'third-party estimates, not real traffic' : 'not quantified'}.${d.measurement.traffic_accuracy ? ` On ${d.measurement.traffic_accuracy.brands} brands with real Search Console data this estimate read ${d.measurement.traffic_accuracy.ratio_low}× to ${d.measurement.traffic_accuracy.ratio_high}× the real clicks, so real traffic could be about ${fmt(d.measurement.traffic_accuracy.real_low)} to ${fmt(d.measurement.traffic_accuracy.real_high)} a month.` : ''}`} Not measured in this audit: ${d.measurement.not_measured.join('; ')}.` }] : []),
    ...(ds.executive_summary || []).map(t => ({ type: 'text', text: t })),
    { type: 'kpis', items: [
      { label: 'SEO health', value: `${d.health}/100`, sub: `→ ${d.healthPhase1}/100 after phase 1`, tone: d.health >= 75 ? 'positive' : d.health >= 50 ? 'neutral' : 'negative' },
      { label: 'Findings', value: String(Object.values(d.severity).reduce((s, x) => s + x, 0)), sub: `${d.severity.critical} critical · ${d.severity.high} high` },
      { label: 'Narrative SOV', value: `${(d.strategy.targets.current || {}).sov ?? '—'}%`, sub: `target ${(d.strategy.targets.target || {}).sov ?? '—'}% in ${d.strategy.targets.horizon_months} mo`, tone: 'accent' },
      { label: d.impact.base.kind === 'estimate' ? 'Estimated clicks/month on correction' : 'Clicks/month on correction', value: d.impact.base.kind === 'none' ? 'not quantified' : `${fmt(d.impact.total.low)}–${fmt(d.impact.total.high)}`, sub: d.impact.base.source, tone: 'positive' }
    ] },
    ...(ds.callouts || []).filter(c => c.section === 'summary').map(c => ({ type: 'callout', text: c.text }))
  ] });
  const keys = Object.keys(A.AUDITS);
  S.push({ key: 'scorecard', title: 'SEO health scorecard', headline: (ds.headlines || {}).scorecard || '', blocks: [
    { type: 'chart', chart: { kind: 'grouped_barh', title: `Audit scores: today vs after fixes${keys.some(k => d.scores[k] == null) ? ` (not measured: ${keys.filter(k => d.scores[k] == null).map(k => A.AUDITS[k]).join(', ')})` : ''}`, categories: keys.filter(k => d.scores[k] != null).map(k => A.AUDITS[k]), series: [
      { name: 'Today', values: keys.filter(k => d.scores[k] != null).map(k => d.scores[k]) }, { name: 'After critical+high', values: keys.filter(k => d.scores[k] != null).map(k => (d.scoresPhase1 || {})[k] ?? 0) }, { name: 'After all fixes', values: keys.filter(k => d.scores[k] != null).map(k => (d.scoresAfter || {})[k] ?? 0) }], unit: '/100', max: 100 } },
    { type: 'table', columns: ['Audit', 'Score', 'After phase 1', 'After all', 'Critical', 'High', 'Medium', 'Low'], rows: keys.map(k => {
      const f = (L.audits.findings || []).filter(x => x.audit === k);
      return [A.AUDITS[k], d.scores[k] ?? '—', (d.scoresPhase1 || {})[k] ?? '—', (d.scoresAfter || {})[k] ?? '—', ...['critical', 'high', 'medium', 'low'].map(s => f.filter(x => x.severity === s).length)].map(String);
    }) },
    { type: 'text', text: 'Score = 100 − Σ severity weight (critical 18, high 9, medium 4, low 1.5) × (0.35 + 0.65 × share of pages affected). Health = weighted mean of the seven audits (technical 22%, on-page 18%, backlinks 18%, meta 12%, back end 10%, schema 10%, code 10%).' }
  ] });
  S.push({ key: 'impact', title: 'Impact upon correction', headline: (ds.headlines || {}).impact || '', blocks: [
    { type: 'chart', chart: { kind: 'barh', title: 'Monthly organic clicks recoverable by audit (high estimate)', categories: keys.map(k => A.AUDITS[k]), series: [{ name: 'Low', values: keys.map(k => (d.impact.byAudit[k] || {}).low || 0) }, { name: 'High', values: keys.map(k => (d.impact.byAudit[k] || {}).high || 0) }], unit: 'clicks' } },
    { type: 'table', title: 'Highest-impact fixes', columns: ['Finding', 'Severity', 'Owner', 'Effort (h)', 'Clicks/month', 'Score +'], rows: d.topFindings.slice(0, 15).map(f => [`${f.id} — ${f.title}`, f.severity, f.owner, String(f.effort_h), f.impact.clicks_high == null ? 'see strategy' : `${fmt(f.impact.clicks_low)}–${fmt(f.impact.clicks_high)}`, String(f.impact.score_gain || 0)]), widths: [4.6, 0.9, 0.8, 0.8, 1.2, 0.7] },
    { type: 'text', text: `Traffic base: ${d.impact.base.source} (${fmt(d.impact.base.clicks)} clicks/month). Totals carry a 30% overlap haircut because fixes on the same pages do not add linearly. Uplift assumptions per issue class are listed in the appendix.` }
  ] });
  const narrB = d.sov.narrative.filter(s => s.period === 'B');
  // A → B only where both periods were measured the same way; a snapshot against a 6-city mobile page is not a trend.
  const ct = d.sov.competitiveTrend, lfl = !!(ct && ct.keywords);
  const sameMethod = per.length === 2 && per[0].live && per[1].live;
  const narrA = d.sov.narrative.filter(s => s.period === 'A');
  const orgRows = Object.entries(d.organic || {}).filter(([, o]) => o && o.latest);
  const clusterChange = per.length === 2 && (sameMethod || !d.measurement || d.measurement.search_console);
  S.push({ key: 'sov', title: 'Share of voice — the narrative', headline: (ds.headlines || {}).sov || '', blocks: [
    { type: 'chart', chart: { kind: per.length === 2 ? 'grouped_bar' : 'bar', title: 'Narrative share of voice by domain', categories: domains, series: [
      ...(lfl ? [{ name: `${per[0].label} (like-for-like)`, values: domains.map(x => ct.A[x] ?? 0) }, { name: `${per[1].label} (like-for-like)`, values: domains.map(x => ct.B[x] ?? 0) }]
        : [...(sameMethod ? [{ name: per[0].label, values: domains.map(x => (narrA.find(s => s.domain === x) || {}).sov ?? 0) }] : []), { name: per[per.length - 1].label, values: domains.map(x => (narrB.find(s => s.domain === x) || {}).sov || 0) }])], unit: '%', highlight: 0 } },
    ...(lfl ? [{ type: 'text', text: `Change is shown on the ${ct.keywords} of ${ct.of} tracked keywords measured the same way in both periods (${ct.method}). Current share across all tracked keywords: ${narrB.map(s => `${s.domain} ${s.sov}%`).join(', ')}.` }] : []),
    ...(orgRows.length ? [{ type: 'table', title: 'Estimated organic visibility (DataForSEO, one method for every brand — an estimate, not real traffic)', columns: ['Domain', 'Ranking keywords', 'Top 10', 'Top 3', 'Est. clicks/mo', ...(per.length === 2 ? ['Est. clicks/mo A → B'] : [])],
      rows: orgRows.map(([x, o]) => [x, fmt(o.latest.count), fmt(o.latest.top10), fmt(o.latest.top3), fmt(Math.round(o.latest.etv || 0)), ...(per.length === 2 ? [`${fmt((o.periods.A || {}).etv)} → ${fmt((o.periods.B || {}).etv)}`] : [])]) }] : []),
    ...(d.marketLeaders ? [{ type: 'table', title: `Who actually holds these ${d.marketLeaders.keywords} keywords (every site in the Google results)`, columns: ['Site', 'Share of voice', 'Keywords', 'In your set'], rows: d.marketLeaders.leaders.map(l => [l.domain, `${l.sov}%`, String(l.keywords), l.named ? 'yes' : '']) }] : []),
    { type: 'chart', chart: { kind: 'donut', title: 'Share among the competitive set (latest period)', categories: domains, series: [{ name: 'share', values: domains.map(x => (narrB.find(s => s.domain === x) || {}).share || 0) }], unit: '%' } },
    { type: 'table', title: 'SOV by keyword cluster (latest period)', columns: ['Cluster', 'Keywords', 'Demand/mo', `${brand} SOV`, ...(clusterChange ? ['Change'] : []), 'Leader', 'Leader SOV'],
      rows: d.sov.clusters.slice(0, 20).map(c => [c.cluster, String(c.keywords), fmt(c.demand), c.brand_b == null ? 'n/m' : `${c.brand_b}%`, ...(clusterChange ? [`${c.brand_a == null ? '—' : (Math.round((c.brand_b - c.brand_a) * 100) / 100)} pts`] : []), c.leader, `${c.leader_sov}%`]) },
    ...(d.sov.brandTrend ? [{ type: 'callout', text: `${brand} like-for-like trend: ${d.sov.brandTrend.A.sov}% → ${d.sov.brandTrend.B.sov}% (${d.sov.brandTrend.source}). Competitor SOV for period A was not measurable without historical SERPs.` }] : []),
    { type: 'text', text: `SOV = Σ demand × CTR(position) ÷ Σ demand × CTR(1) over the tracked keywords. Demand = Google Ads volume where measured, otherwise Search Console impressions, otherwise a flat weight. CTR curve: ${d.sov.curveSource}. "n/m" = not measured.` }
  ] });
  if (d.movement) S.push({ key: 'movement', title: 'Ranking movement between the periods', headline: (ds.headlines || {}).movement || '', blocks: [
    { type: 'kpis', items: ['improved', 'declined', 'new', 'lost'].map(k => ({ label: k[0].toUpperCase() + k.slice(1), value: String(d.movement[k]), tone: k === 'improved' || k === 'new' ? 'positive' : 'negative' })) },
    { type: 'table', title: 'Biggest winners', columns: ['Keyword', 'Volume', per[0].label, per[1].label, 'Δ'], rows: d.movement.winners.map(m => [m.keyword, fmt(m.volume), String(m.a), String(m.b), `+${m.delta}`]) },
    { type: 'table', title: 'Biggest losers', columns: ['Keyword', 'Volume', per[0].label, per[1].label, 'Δ'], rows: d.movement.losers.map(m => [m.keyword, fmt(m.volume), String(m.a), String(m.b), String(m.delta)]) }
  ] });
  const ka = (L.agents || {}).keywords || {};
  const cls = d.keywords.classes;
  const CLS = ['primary', 'secondary', 'long_tail', 'question', 'new', 'emerging', 'location', 'merchant', 'programmatic'];
  S.push({ key: 'keywords', title: 'Keyword universe', headline: (ds.headlines || {}).keywords || '', blocks: [
    ...(ka.narrative_summary ? [{ type: 'text', text: ka.narrative_summary }] : []),
    { type: 'chart', chart: { kind: 'bar', title: `${fmt(d.keywords.total)} keywords by class`, categories: CLS.map(c => c.replace('_', ' ')), series: [{ name: 'keywords', values: CLS.map(c => cls[c] || 0) }], unit: '' } },
    { type: 'table', title: 'Class insights', columns: ['Class', 'Keywords', 'What the data says'], rows: CLS.map(c => [c.replace('_', ' '), String(cls[c] || 0), (ka.class_insights || {})[c] || '']), widths: [1.3, 0.9, 7] },
    ...(d.keywords.templates.length ? [{ type: 'table', title: 'Programmatic page templates found in demand', columns: ['Template', 'Keywords', 'Volume/mo', 'Examples'], rows: d.keywords.templates.map(t => [t.template, String(t.members), fmt(t.volume), t.examples.join('; ')]) }] : [])
  ] });
  const st = d.strategy;
  S.push({ key: 'strategy', title: 'Keyword strategy — the combination to seed', headline: (ds.headlines || {}).strategy || '', blocks: [
    ...(st.llm && st.llm.rationale ? [{ type: 'text', text: st.llm.rationale }] : []),
    { type: 'text', text: `Selection: ${st.source}.` },
    { type: 'table', title: 'Keyword portfolio', columns: ['Keyword', 'Role', 'Cluster', 'Volume', 'KD', 'Now', 'Target', 'Months', 'Clicks/mo gain', 'Page'],
      rows: st.portfolio.map(p => [p.keyword, p.role || '', p.cluster, fmt(p.volume), p.kd == null ? '—' : String(p.kd), p.current == null ? '—' : String(p.current), String(p.target), String(p.months), fmt(p.gain_clicks), p.page || p.url || (p.needs_page ? 'new page' : '')]), widths: [2.2, 0.9, 1.6, 0.8, 0.5, 0.5, 0.6, 0.6, 0.9, 2] },
    ...(st.llm && st.llm.content_plan ? [{ type: 'table', title: 'Content plan', columns: ['Page', 'Type', 'Targets', 'Brief'], rows: st.llm.content_plan.map(c => [c.page, c.type, (c.targets || []).join(', '), c.brief]), widths: [1.8, 1.1, 2.2, 4.5] }] : []),
    ...(st.llm && st.llm.link_plan ? [{ type: 'bullets', title: 'Link plan', items: st.llm.link_plan }] : [])
  ] });
  const tg = st.targets;
  S.push({ key: 'targets', title: 'Target and timeframe', headline: (ds.headlines || {}).targets || '', blocks: [
    { type: 'kpis', items: [
      { label: 'Narrative SOV now', value: tg.current.sov == null ? 'not measured' : `${tg.current.sov}%` }, ...tg.milestones.map(m => ({ label: `Month ${m.month}`, value: `${m.sov}%`, sub: m.est_clicks == null ? 'no click figure' : `${fmt(m.est_clicks)} clicks/mo${tg.clicks_basis && /calibrated/.test(tg.clicks_basis) ? ' (calibrated to Search Console)' : ''}`, tone: 'accent' })),
      ...(tg.leader ? [{ label: `Leader today (${tg.leader.domain})`, value: `${tg.leader.sov}%`, tone: 'neutral' }] : [])] },
    { type: 'chart', chart: { kind: 'line', title: 'Projected narrative SOV', categories: tg.trajectory.map(t => `M${t.month}`), series: [{ name: d.domain, values: tg.trajectory.map(t => t.brand) }, ...(tg.leader ? [{ name: `${tg.leader.domain} (held flat)`, values: tg.trajectory.map(() => tg.leader.sov) }] : [])], unit: '%' } },
    { type: 'table', title: 'Target by cluster', columns: ['Cluster', 'Keywords', tg.clicks_calibrated === false ? 'Modelled reach (not clicks)' : 'Clicks/mo gain', 'Months'], rows: tg.clusters.slice(0, 15).map(c => [c.cluster, String(c.keywords), fmt(c.gain_clicks), String(c.months)]) },
    { type: 'text', text: tg.method }
  ] });
  if (L.portfolio && L.portfolio.ranked) S.push(...portfolioSections(L.portfolio, d));
  for (const k of keys) S.push(auditSection(k, L, ds));
  const w = d.workplan;
  S.push({ key: 'workplan', title: 'Action plan for the SEO team', headline: (ds.headlines || {}).workplan || '', blocks: [
    ...(w.narrative && w.narrative.overview ? [{ type: 'text', text: w.narrative.overview }] : []),
    { type: 'kpis', items: [{ label: 'Tasks', value: String(w.totals.tasks) }, { label: 'Hours', value: fmt(w.totals.hours) }, { label: 'Sprints', value: String(w.totals.sprints), sub: `${L.wp.sprint_days}-day sprints` }, ...Object.entries(w.totals.by_owner).map(([o, h]) => ({ label: o, value: `${fmt(h)} h` }))] },
    { type: 'chart', chart: { kind: 'stacked_bar', title: 'Hours per sprint by owner', categories: L.wp.sprints.slice(0, 16).map(s => `S${s.n}`), series: ['Dev', 'SEO', 'Content'].map(o => ({ name: o, values: L.wp.sprints.slice(0, 16).map(s => Math.round(s.used[o] || 0)) })), unit: 'h' } },
    { type: 'table', title: 'Sprint plan', columns: ['Sprint', 'Dates', 'Goal', 'Tasks'], rows: L.wp.sprints.slice(0, 16).map(s => {
      const n = ((w.narrative || {}).sprints || []).find(x => Number(x.n) === s.n) || {};
      return [`S${s.n}`, `${s.start} → ${s.end}`, n.goal || '', s.tasks.slice(0, 8).map(t => `${t.id} (${t.owner}, ${t.hours}h)`).join('; ')];
    }), widths: [0.6, 1.6, 2.6, 5] },
    ...(w.narrative && w.narrative.governance ? [{ type: 'bullets', title: 'Governance', items: w.narrative.governance }] : [])
  ] });
  S.push({ key: 'appendix', title: 'Appendix — method and data sources', headline: '', blocks: [
    { type: 'bullets', title: 'Data sources used in this run', items: [
      `Crawl: Scrapy, ${d.stats.crawled} URLs (${d.stats.indexable} indexable); render: Selenium + Chrome DevTools on ${d.lab.length} pages`,
      `Keywords: ${Object.entries(d.keywords.sources || {}).map(([k, v]) => `${k} ${v}`).join(', ')}`,
      `Rankings: ${Object.entries(d.sov.coverage || {}).map(([k, v]) => `${k}: SERPs for ${v.serp}/${v.of}`).join('; ')}`,
      `Search Console: ${Object.entries(d.gsc || {}).map(([k, v]) => v.totals ? `${k} ${fmt(v.totals.clicks)} clicks` : `${k} n/a`).join('; ') || 'not connected'}`,
      `Backlinks: ${d.links ? 'Ahrefs / DataForSEO' : 'not connected'}`, `Design: ${ds.source || 'built-in'}`
    ] },
    { type: 'table', title: 'Impact assumptions (share of affected clicks gained on fix)', columns: ['Issue class', 'Low', 'High', 'Applied to'], rows: Object.entries((L.audits.impact || {}).assumptions || {}).filter(([, v]) => v.high > 0).map(([k, v]) => [k.replace(/_/g, ' '), `${Math.round(v.low * 100)}%`, `${Math.round(v.high * 100)}%`, v.basis]) }
  ] });
  const order = (ds.slide_order || []).filter(k => S.some(s => s.key === k));
  const sorted = [...order.map(k => S.find(s => s.key === k)), ...S.filter(s => !order.includes(s.key))];
  return { white_label: L.white_label, brand: d.brand, domain: d.domain, theme: ds.theme, sections: sorted,
    sheets: sheets(L) };
}

// Raw tables for the Excel workbook (beyond the designed summary).
// The keyword portfolio's six segments as report sections (numbers from the stage, untouched).
function portfolioSections(P, d) {
  const pos = r => r.position != null ? String(r.position) : r.live && r.live.products ? `carousel ${r.live.products}` : '—';
  const out = [];
  out.push({ key: 'pf_ranked', title: 'Keywords ranked — live Google positions by narrative', headline: `${fmt(P.ranked.total)} keywords rank; ${fmt(P.ranked.distribution.top3)} in the top 3 (live check of ${fmt(P.live.checked)} keywords).`, blocks: [
    { type: 'kpis', items: [{ label: 'Top 3', value: fmt(P.ranked.distribution.top3) }, { label: 'Positions 4–10', value: fmt(P.ranked.distribution.top10) }, { label: '11–20', value: fmt(P.ranked.distribution.top20) }, { label: 'Carousel / pack only', value: fmt(P.ranked.distribution.carousel_only) }] },
    { type: 'table', title: 'Narratives', columns: ['Narrative', 'Keywords', 'Searches/mo', 'Volume share', 'Traffic/mo', 'Traffic share', 'Top 3', '4–10'], rows: P.ranked.narratives.map(n => [n.narrative, fmt(n.keywords), fmt(n.volume), n.volume_share ? `${n.volume_share}%` : '—', fmt(n.traffic), `${n.traffic_share}%`, fmt(n.top3), fmt(n.top10)]) },
    { type: 'table', title: 'Top keywords by traffic', columns: ['Keyword', 'Narrative', 'Searches/mo', 'Google now', 'Search Console', 'Traffic/mo', 'Share', 'URL'], rows: P.ranked.rows.slice(0, 40).map(r => [r.keyword, r.narrative, fmt(r.volume), pos(r), r.gsc ? String(r.gsc.position) : '—', fmt(r.traffic), `${r.traffic_share}%`, (r.url || '').replace(/^https?:\/\/[^/]+/, '') || '/']), widths: [2.2, 1.4, 0.9, 0.9, 0.9, 0.8, 0.6, 2.2] },
    { type: 'text', text: `Live positions: ${P.live.source}; ${P.live.device}. ${P.live.apify ? `Cross-check: ${P.live.apify.source} agreed on ${P.live.apify.agree}/${P.live.apify.checked} keywords (${P.live.apify.rate}%). ` : ''}${(P.live.notes || []).join(' ')}` }
  ] });
  out.push({ key: 'pf_opps', title: 'Opportunity keywords — quick wins', headline: `${fmt(P.opportunities.quick_wins)} quick wins worth +${fmt(P.opportunities.quick_gain)} clicks/month and +${P.opportunities.quick_sov} SOV points.`, blocks: [
    { type: 'table', title: 'Opportunities (best value per month of effort first)', columns: ['Keyword', 'Type', 'Searches/mo', 'KD', 'Now → target', 'Months', '+Clicks/mo', '+SOV pts', 'First action'], rows: P.opportunities.rows.slice(0, 40).map(o => [o.keyword, o.type, fmt(o.volume), o.kd == null ? '—' : String(o.kd), `${o.current ?? '—'} → ${o.target}`, String(o.months), fmt(o.gain_clicks), String(o.sov_pts), o.how[0] || '']), widths: [1.8, 1.1, 0.8, 0.5, 0.9, 0.6, 0.8, 0.6, 3.4] }
  ] });
  out.push({ key: 'pf_problems', title: 'Problem keywords — erratic rankings, causes and fixes', headline: `${fmt(P.problems.total)} keywords rank erratically; stabilising the top ${P.problems.rows.length} is worth +${fmt(P.problems.gain_clicks)} clicks/month.`, blocks: [
    { type: 'table', title: 'Root causes', columns: ['Cause', 'Keywords'], rows: P.problems.causes.map(([c, n]) => [c, String(n)]) },
    { type: 'table', title: 'Problem keywords', columns: ['Keyword', 'Median', 'Best–worst', 'Days seen', 'Why', 'Fix', '+Clicks/mo'], rows: P.problems.rows.slice(0, 25).map(p => [p.keyword, String(p.median), `${p.best}–${p.worst}`, `${p.days_seen}/${p.days}`, p.diagnosis || p.causes.map(c => `${c.code}: ${c.evidence}`).join(' '), (p.solution && p.solution.length ? p.solution : p.causes.map(c => c.fix)).join(' '), fmt(p.gain_clicks)]), widths: [1.5, 0.6, 0.8, 0.6, 3.4, 3, 0.7] }
  ] });
  out.push({ key: 'pf_comp', title: 'Competitor-strong keywords', headline: `${fmt(P.competitors.total)} non-branded keywords where a competitor is top 3 and you are off page 1.`, blocks: [
    { type: 'table', title: 'By competitor', columns: ['Competitor', 'Keywords led', 'Demand/mo', 'Clicks/mo est.', 'SOV pts', 'Strong in', 'Why / counter'], rows: P.competitors.by.map(c => [c.domain, String(c.keywords), fmt(c.demand), fmt(c.est_clicks), String(c.sov_pts), c.narratives.map(n => n.narrative).join(', '), [c.why_strong, c.counter].filter(Boolean).join(' ')]), widths: [1.4, 0.8, 0.9, 0.9, 0.6, 1.8, 3.6] },
    { type: 'table', title: 'Top keywords', columns: ['Keyword', 'Searches/mo', 'You', 'Leader', 'Leader position', '+Clicks if you reach #7'], rows: P.competitors.rows.slice(0, 30).map(r => [r.keyword, fmt(r.volume), r.brand == null ? '—' : String(r.brand), r.leader, String(r.leader_pos), fmt(r.gain_clicks)]) }
  ] });
  const doms = P.narratives.domains;
  out.push({ key: 'pf_narr', title: 'Narrative insights — category SOV by narrative', headline: `Short-term bets: ${P.narratives.rows.filter(n => n.horizon === 'short term').map(n => n.narrative).join(', ') || 'none'}. Long-term: ${P.narratives.rows.filter(n => n.horizon === 'long term').map(n => n.narrative).join(', ') || 'none'}.`, blocks: [
    { type: 'chart', chart: { kind: 'bar', title: 'Your SOV vs the narrative leader', categories: P.narratives.rows.map(n => n.narrative), series: [{ name: d.brand || 'You', values: P.narratives.rows.map(n => n.brand_sov) }, { name: 'Leader', values: P.narratives.rows.map(n => n.leader_sov) }], unit: '%' } },
    { type: 'table', title: 'SOV by narrative and brand', columns: ['Narrative', 'Searches/mo', ...doms.map(x => x.split('.')[0]), 'Play', 'Potential clicks/mo'], rows: P.narratives.rows.map(n => [n.narrative, fmt(n.demand), ...doms.map(x => `${n.sov[x]}%`), n.horizon, fmt(n.potential_clicks)]) },
    ...P.narratives.rows.filter(n => n.status && n.status !== 'leading').map(n => ({ type: 'bullets', title: `Falling: ${n.narrative} — you ${n.brand_sov}% vs ${String(n.leader || '').split('.')[0]} ${n.leader_sov}%; ${n.recover ? `back at period-A share: +${fmt(n.recover.clicks)} clicks/mo; ` : ''}once you lead ${n.lead ? n.lead.sov_if_lead : '—'}% (+${fmt((n.lead || {}).gain_clicks)} clicks/mo, ${(n.lead || {}).keywords_to_win || 0} keywords, ~${(n.lead || {}).months || '—'} months)`,
      items: [...(n.why_summary ? [n.why_summary] : []), ...(n.why || []).map(w => `Why — ${w.code}: ${w.evidence}`), ...(n.lead_plan && n.lead_plan.length ? n.lead_plan : n.todo || []).map(x => `Do — ${x}`), ...(n.competitors || []).slice(0, 4).map(c => `${c.domain}: ${c.sov}% now${c.change != null ? `, ${c.change > 0 ? '+' : ''}${c.change} pts like-for-like` : ''}`)] })),
    ...P.narratives.rows.filter(n => (!n.status || n.status === 'leading') && n.play).map(n => ({ type: 'bullets', title: `Leading: ${n.narrative}`, items: [n.play, ...(n.actions || [])] })),
    { type: 'text', text: `Positions: ${P.narratives.method || 'Google ranking database (DataForSEO)'}; measured ${P.narratives.checked}.` }
  ] });
  out.push({ key: 'pf_local', title: 'Local SEO', headline: `In the local pack on ${P.local.pack_rate ?? '—'}% of local searches checked; page 1 on ${P.local.rank_rate ?? '—'}%. Reaching top 3 is worth +${fmt(P.local.gain_clicks)} clicks/month.`, blocks: [
    { type: 'bullets', title: 'Strengths', items: P.local.strengths }, { type: 'bullets', title: 'Weaknesses', items: P.local.weaknesses },
    { type: 'bullets', title: 'Action plan', items: P.local.plan },
    { type: 'table', title: 'By city', columns: ['City', 'Keywords', 'Searches/mo', 'Checked', 'Page 1', 'Local pack', 'Who wins'], rows: P.local.cities.slice(0, 15).map(c => [c.city, String(c.keywords), fmt(c.demand), String(c.checked), String(c.ranked), String(c.pack), c.rivals.map(r => r.domain).join(', ')]) }
  ] });
  return out;
}
function sheets(L) {
  const kw = (L.universe.rows || []).map(r => [r.keyword, (r.classes || []).join(', '), r.cluster || '', r.volume ?? '', r.kd ?? '', r.cpc ?? '', r.intent || '', r.trend ?? '', (r.sources || []).join(', ')]);
  const rk = (L.ranking.rows || []).map(r => [r.period, r.keyword, r.domain, r.position ?? '', r.url, r.source]);
  const fd = (L.audits.findings || []).map(f => [f.id, A.AUDITS[f.audit], f.severity, f.title, f.affected, f.total ?? '', f.owner, f.effort_h, f.impact ? f.impact.clicks_low : '', f.impact ? f.impact.clicks_high : '', f.fix, (f.urls || []).slice(0, 30).join('\n')]);
  const pg = (L.audits.pages || []).map(p => [p.url, p.status, p.depth ?? '', p.title || '', (p.title || '').length, p.meta_description || '', (p.meta_description || '').length, (p.h1 || [])[0] || '', p.canonical || '', p.indexable ? 'yes' : 'no', p.words, p.inlinks, p.ttfb_ms, (p.schema_types || []).join(', '), p.template]);
  const sv = (L.ranking.sovRows || []).map(s => [s.period, s.cluster === '__narrative__' ? '(whole narrative)' : s.cluster, s.domain, s.keywords, s.demand, s.est_clicks, s.sov, s.share]);
  const wp = (L.wp.tasks || []).map(t => [t.id, t.title, t.owner, t.severity, t.hours, t.impact_mid, t.first ?? '', t.last ?? '']);
  const pf = (L.strategy.portfolio || []).map(p => [p.keyword, p.role || '', p.cluster, p.volume, p.kd ?? '', p.current ?? '', p.target, p.months, p.gain_clicks, p.page || p.url || '', p.why || '']);
  return [
    { name: 'Findings', columns: ['ID', 'Audit', 'Severity', 'Finding', 'Affected', 'Total', 'Owner', 'Effort h', 'Clicks/mo low', 'Clicks/mo high', 'Fix', 'URLs'], rows: fd, severityCol: 2 },
    { name: 'Strategy', columns: ['Keyword', 'Role', 'Cluster', 'Volume', 'KD', 'Now', 'Target', 'Months', 'Clicks/mo gain', 'Page', 'Why'], rows: pf, barCol: 8 },
    { name: 'Work plan', columns: ['ID', 'Task', 'Owner', 'Severity', 'Hours', 'Impact (clicks/mo)', 'First sprint', 'Last sprint'], rows: wp, severityCol: 3 },
    { name: 'Keywords', columns: ['Keyword', 'Classes', 'Cluster', 'Volume', 'KD', 'CPC', 'Intent', 'Trend %', 'Sources'], rows: kw, barCol: 3 },
    { name: 'Rankings', columns: ['Period', 'Keyword', 'Domain', 'Position', 'URL', 'Source'], rows: rk, positionCol: 3 },
    { name: 'Share of voice', columns: ['Period', 'Cluster', 'Domain', 'Keywords', 'Demand', 'Est. clicks', 'SOV %', 'Share %'], rows: sv, barCol: 6 },
    ...(L.portfolio && L.portfolio.ranked ? [
      { name: 'Keywords ranked', columns: ['Keyword', 'Narrative', 'Brand', 'Searches/mo', 'KD', 'Google now', 'On screen', 'Carousel', 'Local pack', 'Search Console B', 'Search Console A', 'GSC clicks', 'Traffic/mo', 'Traffic source', 'Traffic share %', 'Volume share %', 'URL', 'Variants'],
        rows: L.portfolio.ranked.rows.map(r => [r.keyword, r.narrative, r.branded ? 'yes' : '', r.volume, r.kd, r.live ? r.live.position : null, r.live ? r.live.absolute : null, r.live ? r.live.products || '' : '', r.live && r.live.local ? 'yes' : '', r.gsc ? r.gsc.position : null, r.gsc ? r.gsc.a_position : null, r.gsc ? r.gsc.clicks : null, r.traffic, r.traffic_source, r.traffic_share, r.volume_share, r.url, (r.variants || []).join('; ')]), positionCol: 5, barCol: 13 },
      { name: 'Opportunities', columns: ['Keyword', 'Type', 'Narrative', 'Searches/mo', 'KD', 'Now', 'Target', 'Months', '+Clicks/mo', '+SOV pts', 'Quick win', 'URL', 'How to optimise'], rows: L.portfolio.opportunities.rows.map(o => [o.keyword, o.type, o.narrative, o.volume, o.kd, o.current, o.target, o.months, o.gain_clicks, o.sov_pts, o.quick_win ? 'yes' : '', o.url, o.how.join(' | ')]), barCol: 8 },
      { name: 'Problem keywords', columns: ['Keyword', 'Narrative', 'Searches/mo', 'Median', 'Best', 'Worst', 'Days seen', 'Period A median', 'Causes', 'Evidence', 'Fix', '+Clicks/mo', '+SOV pts', 'URL'], rows: L.portfolio.problems.rows.map(p => [p.keyword, p.narrative, p.volume, p.median, p.best, p.worst, `${p.days_seen}/${p.days}`, p.a_median, p.causes.map(c => c.code).join(', '), p.diagnosis || p.causes.map(c => c.evidence).join(' | '), (p.solution && p.solution.length ? p.solution : p.causes.map(c => c.fix)).join(' | '), p.gain_clicks, p.sov_pts, p.url]), barCol: 11 },
      { name: 'Competitor-strong', columns: ['Keyword', 'Narrative', 'Searches/mo', 'KD', 'You', 'Leader', 'Leader pos', ...L.portfolio.competitors.by.map(c => c.domain), '+Clicks/mo at #7'], rows: L.portfolio.competitors.rows.map(r => [r.keyword, r.narrative, r.volume, r.kd, r.brand, r.leader, r.leader_pos, ...L.portfolio.competitors.by.map(c => r.positions[c.domain]), r.gain_clicks]) },
      ...(L.portfolio && L.portfolio.competitors && L.portfolio.competitors.keywords ? [{ name: 'Competitor keywords', columns: ['Competitor', 'Keyword', 'Narrative', 'Searches/mo', 'KD', 'Its position', 'Your position', 'Read from'], rows: L.portfolio.competitors.keywords.flatMap(c => c.rows.map(r => [c.domain, r.keyword, r.narrative, r.volume, r.kd ?? '', r.position, r.brand ?? '', r.source])) }] : []),
      { name: 'Narratives', columns: ['Narrative', 'Status', 'Keywords', 'Searches/mo', 'Avg KD', ...L.portfolio.narratives.domains.map(x => `${x} SOV %`), 'Leader', 'GSC impressions Δ%', 'GSC clicks Δ%', 'Position A', 'Position B', 'Impression share A %', 'Impression share B %', 'Click share A %', 'Click share B %', '+Clicks/mo back at A share', 'SOV once you lead %', '+Clicks/mo once you lead', 'Keywords to win', 'Months', 'Why', 'What to do'],
        rows: L.portfolio.narratives.rows.map(n => { const g = (n.momentum || {}).gsc || {}; return [n.narrative, n.status || n.horizon, n.keywords, n.demand, n.avg_kd, ...L.portfolio.narratives.domains.map(x => n.sov[x]), n.leader, g.impressions_change ?? null, g.clicks_change ?? null, g.position_a ?? null, g.position_b ?? null, g.impression_share_a ?? null, g.impression_share_b ?? null, g.click_share_a ?? null, g.click_share_b ?? null, (n.recover || {}).clicks ?? null, (n.lead || {}).sov_if_lead ?? null, (n.lead || {}).gain_clicks ?? null, (n.lead || {}).keywords_to_win ?? null, (n.lead || {}).months ?? null, [n.why_summary, ...(n.why || []).map(w => `${w.code}: ${w.evidence}`)].filter(Boolean).join(' | '), (n.lead_plan && n.lead_plan.length ? n.lead_plan : n.todo || [n.play, ...(n.actions || [])]).filter(Boolean).join(' | ')]; }) },
      { name: 'Local SEO', columns: ['Keyword', 'City', 'Searches/mo', 'Google now', 'In local pack', 'Local pack', 'Top 3'], rows: L.portfolio.local.rows.map(r => [r.keyword, r.city, r.volume, r.live, r.in_local_pack ? 'yes' : r.checked ? 'no' : '', (r.pack || []).join('; '), (r.top || []).join('; ')]), positionCol: 3 }
    ] : []),
    { name: 'Pages', columns: ['URL', 'Status', 'Depth', 'Title', 'Title len', 'Meta description', 'Desc len', 'H1', 'Canonical', 'Indexable', 'Words', 'Inlinks', 'TTFB ms', 'Schema', 'Template'], rows: pg }
  ];
}

// Reports live in one folder per brand, one sub-folder per run:
//   exports/<Brand>/V<n>_<YYYY-MM-DD>/SEOAudit++_<Brand>_V<n>_<YYYY-MM-DD>.<ext>
// V<n> is the run's sequence number among ALL runs of that brand name (oldest
// = V1), so a version never changes once given; the date is the day the run
// was deployed, in local time.
const brandKey = b => String(b || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const folderName = b => String(b || 'Brand').replace(/[\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Brand';
function runVersion(runId) {
  const run = db.getRun(runId);
  if (!run) throw new Error(`run ${runId} not found`);
  const brand = (run.brief || {}).brand || 'Brand';
  const all = db.db.prepare('SELECT id, brief FROM runs ORDER BY id').all()
    .filter(r => { try { return brandKey(JSON.parse(r.brief || '{}').brand) === brandKey(brand); } catch { return false; } });
  const n = all.findIndex(r => r.id === runId) + 1;
  const created = run.created_at ? new Date(String(run.created_at).replace(' ', 'T') + 'Z') : new Date();
  const date = created.toLocaleDateString('en-CA');   // YYYY-MM-DD, local
  const label = `V${n}_${date}`;
  const root = reportsRoot();
  const dir = path.join(root, folderName(brand), label);
  const base = `SEOAudit++_${folderName(brand).replace(/\s+/g, '-')}_${label}`;
  return { brand, version: n, date, label, dir, base, brandDir: path.join(root, folderName(brand)), root };
}

// One-time move of reports made before the brand/version layout.
function migrateLegacy() {
  let moved = 0;
  for (const x of db.db.prepare('SELECT id, run_id, format, file FROM exports').all()) {
    try {
      const v = runVersion(x.run_id);
      const target = path.join(v.dir, `${v.base}.${x.format}`);
      if (x.file === target) continue;
      fs.mkdirSync(v.dir, { recursive: true });
      if (fs.existsSync(x.file) && !fs.existsSync(target)) { moveFile(x.file, target); moved++; }
      if (fs.existsSync(target)) db.db.prepare('UPDATE exports SET file = ? WHERE id = ?').run(target, x.id);
      else db.db.prepare('DELETE FROM exports WHERE id = ?').run(x.id);   // file gone: drop the dead row
    } catch { /* leave it */ }
  }
  // One row per file (older exports of the same run+format now share its name).
  db.db.prepare('DELETE FROM exports WHERE id NOT IN (SELECT MAX(id) FROM exports GROUP BY file)').run();
  // App-internal folders left empty by the move (old per-run numbers, and brand
  // folders from before the reports folder moved out of the app).
  const prune = d => { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return; for (const f of fs.readdirSync(d)) prune(path.join(d, f)); const left = fs.readdirSync(d).filter(f => f !== 'report-model.json' && f !== '.DS_Store'); if (!left.length && d !== EXPORTS) fs.rmSync(d, { recursive: true, force: true }); };
  if (path.resolve(reportsRoot()) !== path.resolve(EXPORTS)) for (const d of fs.existsSync(EXPORTS) ? fs.readdirSync(EXPORTS) : []) if (d !== '_models') prune(path.join(EXPORTS, d));
  return moved;
}

async function exportRun(runId, format, { redesign = false } = {}) {
  if (!['docx', 'pptx', 'xlsx', 'pdf'].includes(format)) throw new Error('format must be docx, pptx, xlsx or pdf');
  const L = load(runId);
  const ds = await design(runId, { force: redesign });
  const model = buildModel(L, ds);
  const v = runVersion(runId);
  fs.mkdirSync(v.dir, { recursive: true });
  fs.mkdirSync(path.join(EXPORTS, '_models'), { recursive: true });
  const modelPath = path.join(EXPORTS, '_models', `run${runId}.json`);
  fs.writeFileSync(modelPath, JSON.stringify(model));
  const file = path.join(v.dir, `${v.base}.${format}`);
  const r = await probe.run('report.py', ['--model', modelPath, '--format', format, '--out', file], { timeoutMs: 8 * 60e3 });
  if (r.code !== 0 || !fs.existsSync(file)) throw new Error(`report renderer failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
  const bytes = fs.statSync(file).size;
  // Re-exporting the same format replaces the file, so keep one row per file.
  db.db.prepare('DELETE FROM exports WHERE run_id = ? AND file = ?').run(runId, file);
  db.saveExport(runId, format, file, bytes, { source: ds.source });
  return { file, bytes, design: ds.source, version: v.label, folder: v.dir };
}

/* ============================================================================
   REPORTS ON REQUEST — the user says what report they want ("action items for
   November", "a one-page SEO health synopsis", "keywords only", "everything").
   The strongest model reads the request and PLANS the report from the fixed
   catalogue below (sections + filters); code validates the plan, applies the
   filters to the audit's own data and builds the file. The model chooses and
   frames — every number in the report still comes from the audit.
   ==========================================================================*/
const CATALOGUE = [
  { key: 'summary', title: 'Executive summary', what: 'the one-page synopsis: health score, urgent issues, share of voice, target' },
  { key: 'scorecard', title: 'SEO health scorecard', what: 'health score per audit (technical, meta, back end, schema, on-page, links, code) now and after fixes' },
  { key: 'impact', title: 'Impact upon correction', what: 'monthly clicks recoverable by fixing each audit area' },
  { key: 'sov', title: 'Share of voice', what: 'share of voice vs competitors, exact click / impression share' },
  { key: 'movement', title: 'Ranking movement', what: 'keywords that gained / lost between the two periods' },
  { key: 'keywords', title: 'Keyword universe', what: 'all keyword classes (primary, long-tail, local, merchant…) with insights' },
  { key: 'strategy', title: 'Keyword strategy', what: 'the chosen keyword portfolio, content plan and link plan' },
  { key: 'targets', title: 'Target and timeframe', what: 'share-of-voice target, monthly milestones and trajectory' },
  ...Object.entries(A.AUDITS).map(([k, v]) => ({ key: k, title: `${v} audit`, what: `the ${v} findings with fixes, code and impact` })),
  { key: 'actions', title: 'Action items', what: 'the tasks to do in a date window: what, owner, hours, impact, sprint dates (filterable by date, owner, severity)' },
  { key: 'workplan', title: 'Action plan (all sprints)', what: 'the complete sprint plan by Dev / SEO / Content capacity' },
  { key: 'pf_ranked', title: 'Keywords ranked', what: 'every keyword the brand ranks for, live positions, traffic share by narrative' },
  { key: 'pf_opps', title: 'Opportunity keywords', what: 'quick wins: striking-distance, carousel-only and competitor-gap keywords with gains' },
  { key: 'pf_problems', title: 'Problem keywords', what: 'keywords with erratic rankings, their causes and fixes' },
  { key: 'pf_comp', title: 'Competitor-strong keywords', what: 'non-branded keywords competitors dominate' },
  { key: 'pf_narr', title: 'Narrative insights', what: 'narratives the brand leads vs is falling in, why, and the plan to lead' },
  { key: 'pf_local', title: 'Local SEO', what: 'city / near-me demand, local pack presence, action plan' },
  { key: 'appendix', title: 'Method and data sources', what: 'how every number was measured' }
];
const SHEETS_FOR = { actions: ['Work plan'], workplan: ['Work plan'], scorecard: ['Findings'], impact: ['Findings'], ...Object.fromEntries(Object.keys(A.AUDITS).map(k => [k, ['Findings']])),
  keywords: ['Keywords'], strategy: ['Strategy'], targets: ['Strategy'], sov: ['Rankings', 'Share of voice'], movement: ['Rankings'],
  pf_ranked: ['Keywords ranked'], pf_opps: ['Opportunities'], pf_problems: ['Problem keywords'], pf_comp: ['Competitor-strong'], pf_narr: ['Narratives'], pf_local: ['Local SEO'], appendix: ['Pages'] };
const PRESETS = {
  actions: { title: 'Action items', sections: ['actions', 'impact'], focus: 'what the team must do in the chosen window, in order, with owners and the expected gain' },
  health: { title: 'SEO health synopsis', sections: ['summary', 'scorecard', 'impact'], focus: 'a short synopsis of how healthy the brand\'s SEO is and what matters most', length: 'brief' },
  keywords: { title: 'Keyword report', sections: ['pf_ranked', 'keywords', 'pf_opps', 'pf_narr'], focus: 'the keywords the brand ranks for, where the opportunities are and how the narratives are moving' },
  full: { title: 'Full SEO report', sections: CATALOGUE.map(c => c.key).filter(k => k !== 'actions'), focus: 'everything' }
};

async function planReport(L, req) {
  const keysOk = new Set(CATALOGUE.map(c => c.key));
  const sprints = (L.wp && L.wp.sprints) || [];
  const facts = { brand: L.d.brand, periods: L.d.periods.map(p => p.label), sprint_dates: sprints.length ? `${sprints[0].start} → ${sprints[sprints.length - 1].end}` : '', owners: ['Dev', 'SEO', 'Content'],
    severities: ['critical', 'high', 'medium', 'low'], keyword_classes: Object.keys(L.d.keywords.classes || {}), narratives: L.portfolio ? (L.portfolio.narratives.rows || []).map(n => n.narrative) : [], today: new Date().toISOString().slice(0, 10) };
  const base = PRESETS[req.preset] || null;
  let plan = base ? { ...base } : null;
  if ((req.text || '').trim() && C.available().ai) {
    try {
      const llm = require('./llm');
      const r = await llm.runAgent('strategy', models.assignment().strategy,
        'You plan an SEO report from a FIXED catalogue of sections and filters, to answer exactly what the user asked for. Choose only what the request needs. JSON only.',
        `User request: """${String(req.text).slice(0, 1500)}"""\n${req.preset ? `Preset chosen: ${req.preset}\n` : ''}${req.from || req.to ? `Date window given: ${req.from || '…'} → ${req.to || '…'}\n` : ''}Facts about this audit: ${JSON.stringify(facts)}\nCatalogue: ${JSON.stringify(CATALOGUE.map(c => ({ key: c.key, what: c.what })))}\n\n` +
        'Return {"title":"report title (≤ 8 words)","sections":["catalogue keys in reading order"],"filters":{"from":"YYYY-MM-DD or null","to":"YYYY-MM-DD or null","severity":["critical|high|medium|low"],"owners":["Dev|SEO|Content"],"keyword_classes":["…"],"narratives":["…"],"include_branded":true},"focus":"one sentence: what the summary must answer","length":"brief|standard|full","understood":"one sentence restating the request in plain words"}. ' +
        'Rules: "where we are falling / losing / declining" → include "pf_narr" (narratives the brand is falling in) and "movement"; "action items / to-do / tasks for <period>" → section "actions" with from/to set; "synopsis / health / overview" → summary + scorecard (+ impact), length brief; "keywords only" → keyword sections only; "full / everything" → all sections. Empty filter lists mean no filter.',
        { maxTokens: 1500, effort: 'low', timeoutMs: 60000, temperature: 0 });
      const d = r.data || {};
      const secs = (d.sections || []).filter(k => keysOk.has(k));
      if (secs.length) plan = { title: String(d.title || (base && base.title) || 'SEO report').slice(0, 80), sections: [...new Set(secs)], filters: d.filters || {}, focus: String(d.focus || '').slice(0, 300), length: ['brief', 'standard', 'full'].includes(d.length) ? d.length : 'standard', understood: String(d.understood || '').slice(0, 300), planner: (r.meta || {}).model || r.model || (models.assignment().strategy || {}).name };
    } catch (e) { plan = plan || null; if (plan) plan.note = `planner unavailable (${e.message}) — preset used`; }
  }
  if (!plan) plan = { ...PRESETS.full };
  const f = plan.filters || {};
  const okDate = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null;
  plan.filters = {
    from: okDate(req.from) || okDate(f.from), to: okDate(req.to) || okDate(f.to),
    severity: (f.severity || []).filter(x => facts.severities.includes(x)), owners: (f.owners || []).filter(x => facts.owners.includes(x)),
    keyword_classes: (() => { const asked = (f.keyword_classes || []).filter(x => facts.keyword_classes.includes(x)); const named = c => new RegExp(c.replace(/_/g, '[ _-]?'), 'i').test(req.text || '');
      const k = asked.filter(c => !['off_topic', 'off_category', 'competitor_brand', 'other_brand'].includes(c) || named(c)); return k.length >= facts.keyword_classes.length * 0.6 ? [] : k; })(), narratives: (f.narratives || []).filter(x => facts.narratives.includes(x)),
    include_branded: f.include_branded !== false
  };
  if ((plan.filters.from || plan.filters.to) && !plan.sections.includes('actions') && /action|task|to-?do|plan/i.test(req.text || '')) plan.sections.unshift('actions');
  plan.request = String(req.text || '').slice(0, 1500); plan.preset = req.preset || null;
  return plan;
}

// The audit's data, narrowed by the plan's filters (dates, severity, owners, keyword classes, narratives).
function filtered(L, F) {
  const L2 = { ...L, d: { ...L.d }, audits: { ...L.audits }, wp: L.wp ? { ...L.wp } : L.wp, universe: { ...L.universe } };
  if (F.severity.length || F.owners.length) {
    const keep = f => (!F.severity.length || F.severity.includes(f.severity)) && (!F.owners.length || F.owners.includes(f.owner));
    L2.audits.findings = (L.audits.findings || []).filter(keep);
    L2.d.topFindings = (L.d.topFindings || []).filter(keep);
  }
  if (L.wp && (F.owners.length || F.from || F.to || F.severity.length)) {
    const sprints = (L.wp.sprints || []).filter(sp => (!F.to || sp.start <= F.to) && (!F.from || sp.end >= F.from));
    const nums = new Set(sprints.map(sp => sp.n));
    const inWin = t => !(F.from || F.to) || [...nums].some(n => n >= (t.first ?? n) && n <= (t.last ?? t.first ?? n));
    L2.wp = { ...L.wp, tasks: (L.wp.tasks || []).filter(t => inWin(t) && (!F.owners.length || F.owners.includes(t.owner)) && (!F.severity.length || !t.severity || F.severity.includes(t.severity))),
      sprints: (F.from || F.to) ? sprints : L.wp.sprints };
  }
  if (F.keyword_classes.length || !F.include_branded) L2.universe.rows = (L.universe.rows || []).filter(r => (!F.keyword_classes.length || (r.classes || []).some(c => F.keyword_classes.includes(c))) && (F.include_branded || !r.branded));
  if (L.portfolio && (F.narratives.length || !F.include_branded)) {
    const P = JSON.parse(JSON.stringify(L.portfolio));
    const okN = n => !F.narratives.length || F.narratives.includes(n);
    P.ranked.rows = P.ranked.rows.filter(r => okN(r.narrative) && (F.include_branded || !r.branded));
    P.ranked.narratives = P.ranked.narratives.filter(n => okN(n.narrative));
    P.opportunities.rows = P.opportunities.rows.filter(o => okN(o.narrative));
    P.problems.rows = P.problems.rows.filter(o => okN(o.narrative) && (F.include_branded || !o.branded));
    P.competitors.rows = P.competitors.rows.filter(o => okN(o.narrative));
    P.narratives.rows = P.narratives.rows.filter(n => okN(n.narrative));
    L2.portfolio = P;
  }
  return L2;
}

// Action items for a date window: every work-plan task scheduled in a sprint that overlaps it.
function actionsSection(L, F) {
  const sprints = ((L.wp || {}).sprints || []).filter(sp => (!F.to || sp.start <= F.to) && (!F.from || sp.end >= F.from));
  const impact = new Map(((L.wp || {}).tasks || []).map(t => [t.id, t]));
  const rows = [];
  for (const sp of sprints) for (const t of sp.tasks || []) {
    if (F.owners.length && !F.owners.includes(t.owner)) continue;
    if (F.severity.length && t.severity && !F.severity.includes(t.severity)) continue;
    const full = impact.get(t.id) || {};
    rows.push([`S${sp.n}`, `${sp.start} → ${sp.end}`, t.id, t.title, t.owner, t.severity || '', String(t.hours), full.impact_mid ? fmt(full.impact_mid) : '—', (full.fix || '').slice(0, 180)]);
  }
  const hours = rows.reduce((a, r) => a + (Number(r[6]) || 0), 0);
  const gain = [...new Set(rows.map(r => r[2]))].reduce((a, id) => a + ((impact.get(id) || {}).impact_mid || 0), 0);
  const win = `${F.from || (sprints[0] || {}).start || ''} → ${F.to || (sprints[sprints.length - 1] || {}).end || ''}`;
  return { key: 'actions', title: `Action items · ${win}`, headline: `${rows.length} tasks across ${sprints.length} sprints · ${fmt(Math.round(hours))} hours · about +${fmt(gain)} clicks/month once done.`, blocks: [
    { type: 'kpis', items: [{ label: 'Tasks', value: String(rows.length) }, { label: 'Sprints', value: String(sprints.length) }, { label: 'Hours', value: fmt(Math.round(hours)) }, { label: 'Clicks/mo once done', value: `+${fmt(gain)}`, tone: 'positive' }] },
    rows.length ? { type: 'table', title: 'What to do, in order', columns: ['Sprint', 'Dates', 'ID', 'Task', 'Owner', 'Severity', 'Hours', 'Clicks/mo', 'How'], rows, widths: [0.5, 1.4, 1, 3, 0.7, 0.8, 0.5, 0.7, 3] }
      : { type: 'text', text: 'No work-plan task falls inside this window (the plan runs ' + (((L.wp || {}).sprints || [])[0] || {}).start + ' onwards).' }
  ] };
}

// A summary written for THIS request; a sentence quoting a number the evidence does not contain is dropped.
async function requestSummary(L, plan, sections) {
  const ev = { request: plan.request || plan.title, focus: plan.focus, filters: plan.filters, digest: digest(L),
    sections: sections.map(s => ({ title: s.title, headline: s.headline, kpis: (s.blocks || []).filter(b => b.type === 'kpis').flatMap(b => b.items.map(i => `${i.label}: ${i.value}`)) })) };
  const evText = JSON.stringify(ev);
  let out = { paragraphs: [], points: [] };
  if (C.available().ai) {
    try {
      const llm = require('./llm');
      const r = await llm.runAgent('strategy', models.assignment().strategy,
        'You write the opening page of an SEO report for exactly what the reader asked. Use ONLY the evidence; quote its numbers; never invent figures. JSON only.',
        `EVIDENCE: ${evText.slice(0, 60000)}\n\nReturn {"paragraphs":["${plan.length === 'brief' ? '2' : '3'} short paragraphs answering the request"],"points":["4-6 key points, each with a number from the evidence"]}`,
        { maxTokens: 2500, effort: 'medium', timeoutMs: 120000 });
      out = r.data || out;
    } catch { /* evidence-only page */ }
  }
  const nums = new Set((evText.match(/\d[\d,]*(\.\d+)?/g) || []).map(x => x.replace(/,/g, '')));
  const grounded = t => (String(t).match(/\d[\d,]*(\.\d+)?/g) || []).every(x => nums.has(x.replace(/,/g, '')) || Number(x.replace(/,/g, '')) <= 12);
  return { paragraphs: (out.paragraphs || []).filter(grounded).slice(0, 4), points: (out.points || []).filter(grounded).slice(0, 6) };
}

async function exportRequested(runId, req = {}) {
  const formats = (req.formats && req.formats.length ? req.formats : ['pdf']).filter(f => ['docx', 'pptx', 'xlsx', 'pdf'].includes(f));
  const L = load(runId);
  const plan = await planReport(L, req);
  const L2 = filtered(L, plan.filters);
  const ds = await design(runId, {});
  const full = buildModel(L2, ds);
  const byKey = new Map(full.sections.map(x => [x.key, x]));
  const chosen = [];
  for (const k of plan.sections) {
    if (k === 'actions') chosen.push(actionsSection(L2, plan.filters));
    else if (byKey.has(k)) chosen.push(byKey.get(k));
  }
  const sum = await requestSummary(L2, plan, chosen);
  const F = plan.filters;
  const scope = [F.from || F.to ? `${F.from || '…'} → ${F.to || '…'}` : null, F.severity.length ? `severity: ${F.severity.join(', ')}` : null, F.owners.length ? `owners: ${F.owners.join(', ')}` : null,
    F.keyword_classes.length ? `keyword classes: ${F.keyword_classes.join(', ')}` : null, F.narratives.length ? `narratives: ${F.narratives.join(', ')}` : null, F.include_branded ? null : 'non-branded only'].filter(Boolean);
  const cover = byKey.get('cover');
  const intro = { key: 'request', title: plan.title, headline: plan.understood || plan.focus || '', blocks: [
    ...(plan.request ? [{ type: 'text', text: `You asked: “${plan.request}”` }] : []),
    ...sum.paragraphs.map(t => ({ type: 'text', text: t })),
    ...(sum.points.length ? [{ type: 'bullets', title: 'Key points', items: sum.points }] : []),
    { type: 'bullets', title: 'What this report contains', items: [...chosen.map(x => x.title), ...(scope.length ? [`Scope: ${scope.join(' · ')}`] : [])] }
  ] };
  const sheetNames = new Set(plan.sections.flatMap(k => SHEETS_FOR[k] || []));
  const model = { ...full, sections: [cover ? { ...cover, title: plan.title, subtitle: `${L.d.brand} · ${L.d.domain}` } : null, intro, ...chosen].filter(Boolean),
    sheets: (full.sheets || []).filter(sh => sheetNames.has(sh.name)) };
  const v = runVersion(runId);
  fs.mkdirSync(v.dir, { recursive: true });
  fs.mkdirSync(path.join(EXPORTS, '_models'), { recursive: true });
  const slug = String(plan.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'custom';
  const modelPath = path.join(EXPORTS, '_models', `run${runId}-${slug}.json`);
  fs.writeFileSync(modelPath, JSON.stringify(model));
  const files = [];
  for (const format of formats) {
    const file = path.join(v.dir, `${v.base}_${slug}.${format}`);
    const r = await probe.run('report.py', ['--model', modelPath, '--format', format, '--out', file], { timeoutMs: 8 * 60e3 });
    if (r.code !== 0 || !fs.existsSync(file)) throw new Error(`report renderer failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
    const bytes = fs.statSync(file).size;
    db.db.prepare('DELETE FROM exports WHERE run_id = ? AND file = ?').run(runId, file);
    db.saveExport(runId, format, file, bytes, { source: ds.source, request: plan.request, title: plan.title, sections: plan.sections, filters: plan.filters, planner: plan.planner || null });
    files.push({ format, file, bytes });
  }
  return { plan: { title: plan.title, understood: plan.understood, sections: plan.sections.map(k => (CATALOGUE.find(c => c.key === k) || { title: k }).title), filters: plan.filters, planner: plan.planner || null, note: plan.note || null }, files, version: v.label, folder: v.dir };
}

module.exports = { reportsRoot, runVersion, migrateLegacy, exportRun, exportRequested, planReport, CATALOGUE, PRESETS, design, buildModel, load, digest, EXPORTS };
