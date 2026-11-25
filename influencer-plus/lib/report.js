// The downloadable report (the SEO++ pattern). One REPORT MODEL (sections →
// blocks) is built from the run's stored data; the Report Designer (Anthropic
// Claude Sonnet) sets the colour system, cover, executive summary, insight
// headlines and storyline; the Python renderer (probe/report.py) turns the same
// model into .docx, .pptx, .xlsx and .pdf so the four files never disagree
// with each other or with the dashboard.
//
// "Build the report I ask for": Claude reads the request, PLANS the report from
// a fixed catalogue (sections + filters), code applies the filters to the run's
// own data, Claude writes an opening page for exactly that request, and any
// sentence quoting a number the evidence does not contain is dropped.
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../db');
const probe = require('./probe');
const models = require('./models');
const llm = require('./llm');
const C = require('./connectors');
const { numbersGuard } = require('./scan');
const pricing = require('./pricing');
const CT = require('./contacts');
const { costLog } = require('./costs');

const EXPORTS = path.join(__dirname, '..', 'exports');
const DEFAULT_ROOT = path.join(os.homedir(), 'Downloads', 'influencer++ Reports');
function reportsRoot() { const v = String(db.getSetting('reports_dir') || '').trim(); return v ? path.resolve(v.replace(/^~(?=$|\/)/, os.homedir())) : DEFAULT_ROOT; }
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const pct = x => x == null ? '—' : `${Math.round(x * 1000) / 10}%`;
const TIERS = ['celebrity', 'macro', 'micro', 'nano', 'emerging'];
const TLABEL = { celebrity: 'Celebrity', macro: 'Macro', micro: 'Micro', nano: 'Nano', emerging: 'Small & Emerging' };
const PLABEL = { instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook' };

const DEFAULT_DESIGN = {
  theme: { primary: '#5856D6', accent: '#FF2D55', dark: '#1D1D1F', light: '#F5F5F7', positive: '#248A3D', negative: '#D70015', neutral: '#8E8E93', font_heading: 'Aptos', font_body: 'Calibri' },
  cover: { title: 'Influencer discovery & mix', subtitle: '', tagline: 'Who to work with, why, what it costs and what it delivers' },
  executive_summary: [], headlines: {}, callouts: [], slide_order: [], source: 'built-in design'
};

function load(runId) {
  const run = db.getRun(runId);
  if (!run) throw new Error('run not found');
  const d = db.getStage(runId, 'dashboard');
  if (!d) throw new Error('This run has no finished dashboard yet.');
  return { run, d, rows: db.influencerRows(runId), opt: db.getStage(runId, 'optimise') || {}, scan: db.getStage(runId, 'scan') || {} };
}
const money = (L, usd) => { const fx = (L.opt.fx || {}); const r = fx.rate || 1; return usd == null ? '—' : `${fx.currency || 'USD'} ${fmt(Math.round(usd * r))}`; };

function digest(L) {
  const d = L.d, o = L.opt, p = o.projection || {};
  return { brand: d.brand, category: d.category, markets: d.geos, platforms: d.platforms, objective: d.objective, budget: `${d.budget.currency} ${fmt(d.budget.amount)}`,
    found: d.stats.found, measured: d.stats.measured, scanned: d.stats.scanned, selected: d.stats.selected, spend: money(L, p.cost), impressions: p.impressions, unique_reach: p.unique_reach, engagements: p.engagements, cpm_usd: p.cpm, cpe_usd: p.cpe,
    sov_now: (o.sov || {}).now, sov_projected: (o.sov || {}).projected, by_tier: Object.fromEntries(Object.entries(p.by_tier || {}).map(([k, v]) => [k, { creators: v.creators, impressions: v.impressions }])),
    top: (o.selected || []).slice(0, 10).map(s => ({ handle: s.handle, platform: s.platform, tier: s.tier, followers: s.followers, correlation: s.correlation })), rationale: (o.plan || {}).rationale || '' };
}

async function design(runId, { force = false } = {}) {
  const saved = db.getStage(runId, 'design');
  if (saved && !force) return saved;
  const L = load(runId);
  const assign = models.assignment().designer;
  let out = { ...DEFAULT_DESIGN, cover: { ...DEFAULT_DESIGN.cover, subtitle: `${L.d.brand} · ${(L.d.geos || []).join(', ')}` } };
  if (assign.provider !== 'none') {
    try {
      const dg = digest(L), dgText = JSON.stringify(dg);
      const r = await llm.runAgent('designer', assign, 'You are the Report Designer. You art-direct an influencer-marketing recommendation (Word, PDF, Excel, PowerPoint) so it reads like a top-tier agency deliverable: a colour system with accessible contrast (text on primary ≥ 4.5:1) that suits the brand\'s category, insight-led headlines (state the "so what"), and a storyline from opportunity → recommended mix → what it delivers → who the creators are → how to run it. Every number you write must appear in the digest. JSON only.',
        `DIGEST:\n${dgText}\n\nReturn {"theme":{"primary":"#hex","accent":"#hex","dark":"#hex","light":"#hex","positive":"#hex","negative":"#hex","neutral":"#hex","font_heading":"one of Calibri, Aptos, Arial, Georgia, Cambria, Verdana, Trebuchet MS","font_body":"same rule"},"cover":{"title":"","subtitle":"","tagline":""},"executive_summary":["3-5 short paragraphs for a CMO"],"headlines":{"mix":"","projection":"","sov":"","funnel":"","landscape":"","instagram":"","youtube":"","tiktok":"","facebook":"","brands":"","plan":""},"callouts":[{"section":"key","text":"one-line takeaway with a number from the digest"}]}`,
        { maxTokens: 5000, timeoutMs: 180000 });
      const x = r.data || {};
      out = { ...out, ...x, theme: { ...DEFAULT_DESIGN.theme, ...(x.theme || {}) }, cover: { ...out.cover, ...(x.cover || {}) } };
      for (const [k, v] of Object.entries(out.theme)) if (!/font/.test(k) && !/^#[0-9a-f]{6}$/i.test(String(v))) out.theme[k] = DEFAULT_DESIGN.theme[k];
      const SAFE = ['Calibri', 'Aptos', 'Arial', 'Georgia', 'Cambria', 'Verdana', 'Trebuchet MS'];
      for (const k of ['font_heading', 'font_body']) if (!SAFE.includes(out.theme[k])) out.theme[k] = k === 'font_heading' ? 'Aptos' : 'Calibri';
      out.executive_summary = (out.executive_summary || []).map(t => numbersGuard(t, dgText)).filter(Boolean);
      for (const k of Object.keys(out.headlines || {})) out.headlines[k] = numbersGuard(out.headlines[k], dgText);
      out.callouts = (out.callouts || []).filter(c => numbersGuard(c.text, dgText) === String(c.text).trim());
      out.source = `${r.model} (${r.provider})`;
      db.saveAgent(runId, { agent: 'designer', provider: r.provider, model: r.model, status: 'done', ms: r.ms || 0, cost_usd: r.cost || 0, output: { source: out.source } });
    } catch (e) { out.source = `built-in design (designer failed: ${e.message.slice(0, 120)})`; }
  }
  db.saveStage(runId, 'design', out);
  return out;
}

function card(L, r, role) {
  const m = r.metrics || {}, s = r.scan || {};
  const facts = [
    CT.has(r.contacts) ? `Contact: ${CT.line(r.contacts)}` : 'Contact: none published — reach out by direct message on the platform',
    `${fmt(r.followers)} followers · engagement ${pct(r.er)}${r.median_views ? ` · median ${fmt(r.median_views)} views/post` : ''} · ${m.posts_30d ?? '—'} posts/30 days`,
    s.audience && s.audience.profile ? `Audience: ${s.audience.profile}${s.audience.age_band && s.audience.age_band !== 'unclear' ? ` (${s.audience.age_band}` : ''}${s.audience.gender_skew && s.audience.gender_skew !== 'unclear' ? `, ${s.audience.gender_skew})` : s.audience.age_band && s.audience.age_band !== 'unclear' ? ')' : ''}` : null,
    s.page_class ? `Class: ${s.page_class} · categories: ${(s.categories || []).join(', ')}` : null,
    s.quality != null ? `Content quality ${s.quality}/100 · ${s.quality_note || ''}` : null,
    s.sentiment && s.sentiment.score != null ? `Audience sentiment ${s.sentiment.positive}% positive / ${s.sentiment.negative}% negative (${s.sentiment.comments} comments read)` : null,
    (s.brands || []).length ? `Brands endorsed: ${s.brands.map(b => `${b.brand} (${b.type})`).join(', ')}` : 'No brand deals seen in recent posts',
    (m.competitor_mentions || []).length ? `Competitor content: ${m.competitor_mentions.map(c => `${c.competitor} ${c.posts} post(s)${c.sponsored ? `, ${c.sponsored} sponsored` : ''}`).join('; ')}` : null,
    `Geography: ${r.geo.match}${r.geo.state ? ` · ${r.geo.state}${r.geo.city ? ` (${r.geo.city})` : ''}` : ''}${r.geo.region_match ? ` · ${r.geo.region_match === 'elsewhere' ? 'outside the chosen states' : r.geo.region_match === 'unknown' ? 'state not evidenced' : 'in the chosen ' + r.geo.region_match.replace('in ', '')}` : ''}${(r.geo.evidence || []).length ? ` — ${r.geo.evidence.slice(0, 2).join('; ')}` : ''}`,
    r.fee ? `Fee benchmark ${money(L, r.fee.low)}–${money(L, r.fee.high)} per post (${r.fee.views_basis})` : null,
    s.fit_why ? `Why: ${s.fit_why}` : null, (s.risks || []).length ? `Risks: ${s.risks.join('; ')}` : null, role ? `Role in the mix: ${role}` : null
  ].filter(Boolean);
  return { title: `${r.name || r.handle} · @${r.handle} (${PLABEL[r.platform]})`, tier: r.tier, score: r.correlation ?? null, subtitle: `${TLABEL[r.tier]} · ${r.tier_reason}`, synopsis: s.synopsis || '', facts, ideas: s.ideas || [], url: r.url };
}

function buildModel(L, ds, F = null) {
  const d = L.d, o = L.opt, p = o.projection || {};
  const H = ds.headlines || {};
  const rowsAll = L.rows.filter(r => !F || ((!F.platforms.length || F.platforms.includes(r.platform)) && (!F.tiers.length || F.tiers.includes(r.tier)) && (r.correlation == null || r.correlation >= (F.min_fit || 0))));
  const sel = (o.selected || []).filter(s => !F || ((!F.platforms.length || F.platforms.includes(s.platform)) && (!F.tiers.length || F.tiers.includes(s.tier))));
  const byId = new Map(L.rows.map(r => [r.id, r]));
  const S = [];
  S.push({ key: 'cover', title: ds.cover.title, subtitle: ds.cover.subtitle || `${d.brand} · ${(d.geos || []).join(', ')}`, tagline: ds.cover.tagline, meta: [`Category: ${d.category}`, `Markets: ${(d.geos || []).map(g => (d.regions || {})[g] && d.regions[g].length ? `${g} (${d.regions[g].map(x => x.name).join(', ')})` : g).join(', ')}`, `Objective: ${d.objective}`, `Budget: ${d.budget.currency} ${fmt(d.budget.amount)}`, `Generated ${new Date().toISOString().slice(0, 10)} by influencer++`] });
  S.push({ key: 'summary', title: 'Executive summary', headline: '', blocks: [
    ...(ds.executive_summary || []).map(t => ({ type: 'text', text: t })),
    { type: 'kpis', items: [
      { label: 'Creators found', value: fmt(d.stats.found), sub: `${fmt(d.stats.measured)} measured · ${fmt(d.stats.scanned)} content-scanned` },
      { label: 'Recommended', value: String(sel.length), sub: TIERS.map(t => `${(p.by_tier || {})[t] ? p.by_tier[t].creators : 0} ${TLABEL[t]}`).join(' · '), tone: 'accent' },
      { label: 'Spend', value: money(L, p.cost), sub: `of ${d.budget.currency} ${fmt(d.budget.amount)}` },
      { label: 'Expected impressions', value: fmt(p.impressions), sub: `${fmt(p.unique_reach)} unique reach · ${fmt(p.engagements)} engagements`, tone: 'positive' }
    ] },
    ...(o.plan && o.plan.rationale ? [{ type: 'callout', text: o.plan.rationale }] : []),
    ...(ds.callouts || []).filter(c => c.section === 'summary').map(c => ({ type: 'callout', text: c.text }))
  ] });
  S.push({ key: 'mix', title: 'The recommended mix', headline: H.mix || '', blocks: [
    { type: 'chart', chart: { kind: 'stacked_bar', title: 'Spend by tier and platform', categories: TIERS.map(t => TLABEL[t]), series: d.platforms.map(pl => ({ name: PLABEL[pl], values: TIERS.map(t => Math.round(sel.filter(s => s.tier === t && s.platform === pl).reduce((a, s) => a + s.cost, 0) * ((o.fx || {}).rate || 1))) })), unit: '' } },
    { type: 'table', title: 'Creators', columns: ['Tier', 'Platform', 'Creator', 'Followers', 'Engagement', 'Exp. views', 'Cost', 'Correlation', 'Contact'],
      rows: sel.map(s => { const r = byId.get(s.id) || {}; return [s.tier, PLABEL[s.platform], `${s.name || s.handle} @${s.handle}`, fmt(s.followers), pct(r.er), fmt(s.views), money(L, s.cost) + (s.quoted ? ' (quote)' : ''), s.correlation == null ? '—' : `${s.correlation}/100`, CT.line(r.contacts) || 'DM on platform']; }), widths: [0.8, 0.8, 2.1, 0.8, 0.7, 0.8, 1.1, 0.8, 2.4] },
    ...(o.plan && o.plan.tier_roles ? [{ type: 'table', title: 'What each tier does', columns: ['Tier', 'Role'], rows: TIERS.filter(t => o.plan.tier_roles[t]).map(t => [t, o.plan.tier_roles[t]]), widths: [1.2, 8] }] : []),
    ...((o.notes || []).length ? [{ type: 'bullets', title: 'Constraints met', items: o.notes }] : []),
    { type: 'text', text: `Method: ${o.method}` }
  ] });
  S.push({ key: 'projection', title: 'What the mix delivers', headline: H.projection || '', blocks: [
    { type: 'kpis', items: [{ label: 'Impressions', value: fmt(p.impressions), tone: 'accent' }, { label: 'Unique reach', value: fmt(p.unique_reach) }, { label: 'Engagements', value: fmt(p.engagements), tone: 'positive' }, { label: 'CPM / CPE', value: `$${p.cpm ?? '—'} / $${p.cpe ?? '—'}` }] },
    { type: 'chart', chart: { kind: 'bar', title: 'Expected impressions by platform', categories: Object.keys(p.by_platform || {}).map(k => PLABEL[k]), series: [{ name: 'impressions', values: Object.values(p.by_platform || {}).map(v => v.impressions) }], unit: '' } },
    { type: 'table', title: 'By platform', columns: ['Platform', 'Creators', 'Cost', 'Impressions', 'Unique reach', 'Frequency', 'Engagements'], rows: Object.entries(p.by_platform || {}).map(([k, v]) => [PLABEL[k], String(v.creators), money(L, v.cost), fmt(v.impressions), fmt(v.reach), String(v.frequency), fmt(v.engagements)]) },
    ...((o.compare || []).length ? [{ type: 'table', title: 'The same budget optimised for other objectives', columns: ['Objective', 'Creators', 'Cost', 'Impressions', 'Unique reach', 'Engagements', 'CPM', 'CPE'], rows: [[`${o.objective_label} (chosen)`, String(p.creators), money(L, p.cost), fmt(p.impressions), fmt(p.unique_reach), fmt(p.engagements), `$${p.cpm}`, `$${p.cpe}`], ...o.compare.map(c => [c.objective, String(c.creators), money(L, c.cost), fmt(c.impressions), fmt(c.unique_reach), fmt(c.engagements), `$${c.cpm}`, `$${c.cpe}`])] }] : []),
    { type: 'text', text: `${p.frequency_basis}. Expected views per post are each creator's measured median views where the platform reports views, otherwise followers × a stated reach rate. Engagements use each creator's measured engagement per view.` }
  ] });
  if (o.sov && (o.sov.now || []).length) S.push({ key: 'sov', title: 'Share of voice in creator content', headline: H.sov || '', blocks: [
    { type: 'chart', chart: { kind: 'grouped_bar', title: 'Share of creator impressions mentioning each brand', categories: o.sov.now.map(x => x.brand), series: [{ name: 'Today', values: o.sov.now.map(x => x.sov || 0) }, { name: 'With this campaign', values: o.sov.projected.map(x => x.sov || 0) }], unit: '%' } },
    { type: 'table', columns: ['Brand', 'Posts', 'Creators', 'Impressions', 'SOV today', 'SOV with campaign'], rows: o.sov.now.map((x, i) => [x.brand, fmt(x.posts), fmt(x.creators), fmt(x.impressions), x.sov == null ? '—' : `${x.sov}%`, o.sov.projected[i].sov == null ? '—' : `${o.sov.projected[i].sov}%`]) },
    { type: 'text', text: `Measured: ${o.sov.basis}.` }
  ] });
  S.push({ key: 'funnel', title: 'How exhaustive the discovery was', headline: H.funnel || '', blocks: [
    { type: 'chart', chart: { kind: 'grouped_bar', title: 'Creators at each step', categories: d.funnel.map(f => PLABEL[f.platform]), series: ['found', 'measured', 'qualified', 'scanned', 'selected'].map(k => ({ name: k, values: d.funnel.map(f => f[k]) })), unit: '' } },
    { type: 'table', columns: ['Platform', 'Found', 'Measured', 'Qualified', 'Content-scanned', 'Selected'], rows: d.funnel.map(f => [PLABEL[f.platform], fmt(f.found), fmt(f.measured), fmt(f.qualified), fmt(f.scanned), fmt(f.selected)]) },
    { type: 'bullets', title: 'Where the creators came from', items: (d.quality || []).map(q => `${q.k}: ${q.v}`) }
  ] });
  S.push({ key: 'landscape', title: 'The creator landscape by tier', headline: H.landscape || '', blocks: [
    { type: 'table', title: 'Measured creators by platform and tier', columns: ['Platform', ...TIERS.map(t => TLABEL[t])], rows: d.platforms.map(pl => [PLABEL[pl], ...TIERS.map(t => fmt(((d.grid || {})[pl] || {})[t] || 0))]) },
    { type: 'table', title: 'Median engagement in this market (measured)', columns: ['Platform', ...TIERS.map(t => TLABEL[t])], rows: d.platforms.map(pl => [PLABEL[pl], ...TIERS.map(t => pct(((d.bench || {})[pl] || {})[t]))]) },
    { type: 'text', text: `Tier bands (followers): Nano ${fmt(d.bands.nano)}–${fmt(d.bands.micro)}, Micro ${fmt(d.bands.micro)}–${fmt(d.bands.macro)}, Macro ${fmt(d.bands.macro)}–${fmt(d.bands.celebrity)}, Celebrity ${fmt(d.bands.celebrity)}+ (or verified and in the top 8% of reach). Small & Emerging = up to ${fmt(d.bands.emerging_max)} followers whose recent posts outperform their older ones ≥ 1.8×, whose views exceed 1.5× their followers, or whose engagement is ≥ 2.2× their band's median. Popularity = percentile of followers (45%), median views (35%) and engagement (20%) among creators measured for this brief.` }
  ] });
  if ((d.states || []).length) S.find(x => x.key === 'landscape').blocks.push({ type: 'table', title: 'Where the creators are — by state', columns: ['Country', 'State', 'Creators measured', 'Content-scanned', 'Selected'], rows: d.states.slice(0, 25).map(x => [x.market, x.state, fmt(x.creators), fmt(x.scanned), fmt(x.selected)]) });
  for (const pl of d.platforms) {
    const list = rowsAll.filter(r => r.platform === pl && r.scan).sort((a, b) => (b.status === 'selected') - (a.status === 'selected') || (b.correlation || 0) - (a.correlation || 0));
    if (!list.length) continue;
    const roles = (o.plan && o.plan.platform_plan || []).find(x => x.platform === pl);
    S.push({ key: pl, title: `${PLABEL[pl]} — creators`, headline: H[pl] || (roles ? roles.role : ''), blocks: [
      ...(roles ? [{ type: 'text', text: `${roles.role}${roles.content ? ' · ' + roles.content : ''}${(roles.formats || []).length ? ' · formats: ' + roles.formats.join(', ') : ''}` }] : []),
      { type: 'table', title: 'Content-scanned creators', columns: ['Tier', 'Creator', 'Followers', 'Engagement', 'Class', 'Quality', 'Sentiment', 'Correlation', 'Status'], rows: list.slice(0, 60).map(r => [r.tier, `@${r.handle}`, fmt(r.followers), pct(r.er), (r.scan || {}).page_class || '', (r.scan || {}).quality ?? '—', (r.scan || {}).sentiment && r.scan.sentiment.score != null ? `${r.scan.sentiment.positive}% +` : '—', r.correlation == null ? '—' : String(r.correlation), r.status]) },
      { type: 'creators', title: 'Synopsis — top creators per tier', items: TIERS.flatMap(t => list.filter(r => r.tier === t).slice(0, F && F.length === 'brief' ? 2 : 4)).map(r => card(L, r, r.status === 'selected' && o.plan && o.plan.tier_roles ? o.plan.tier_roles[r.tier] : '')) }
    ] });
  }
  // How to reach them: the recommended creators first, then the rest of the shortlist.
  const reach = [...rowsAll.filter(r => r.status === 'selected'), ...rowsAll.filter(r => r.status === 'shortlisted')];
  const withC = reach.filter(r => CT.has(r.contacts));
  S.push({ key: 'contacts', title: 'How to reach them — contact details', headline: `${withC.filter(r => r.status === 'selected').length} of ${reach.filter(r => r.status === 'selected').length} recommended creators publish a business contact; the rest are reached by direct message.`, blocks: [
    { type: 'table', title: 'Recommended and shortlisted creators', columns: ['Status', 'Tier', 'Creator', 'Platform', 'E-mail', 'Phone / WhatsApp', 'Manager', 'Website / form', 'Found in'],
      rows: reach.map(r => { const b = CT.best(r.contacts); const c = r.contacts || {}; const src = [...new Set([...(c.emails || []), ...(c.phones || []), ...(c.whatsapp || []), ...(c.managers || [])].map(x => String(x.source || '').replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)))].slice(0, 2).join(', ');
        return [r.status === 'selected' ? 'in the mix' : 'shortlist', r.tier, `${r.name || r.handle} @${r.handle}`, PLABEL[r.platform], b.email || '', [b.phone, b.whatsapp && `WA ${b.whatsapp}`].filter(Boolean).join(' · '), b.manager || '', b.form || b.website || '', src || (CT.has(c) ? '' : 'none published — DM')]; }), widths: [0.8, 0.7, 1.8, 0.7, 1.9, 1.3, 1, 1.6, 1.4] },
    { type: 'text', text: 'Only contacts the creators publish themselves: their bio or channel description, their Facebook page and the websites they link to (robots.txt obeyed). Nothing is guessed or bought. Check the address before sending a brief; managers and agencies often reply faster than the creator.' }
  ] });
  const bs = d.brands_seen || [];
  const compRows = L.rows.filter(r => (r.metrics.competitor_mentions || []).length).sort((a, b) => b.metrics.competitor_mentions.reduce((s, x) => s + x.posts, 0) - a.metrics.competitor_mentions.reduce((s, x) => s + x.posts, 0)).slice(0, 30);
  S.push({ key: 'brands', title: 'Brands and competitors in creator content', headline: H.brands || '', blocks: [
    ...(bs.length ? [{ type: 'chart', chart: { kind: 'barh', title: 'Brands endorsed by the scanned creators', categories: bs.slice(0, 12).map(b => b.brand), series: [{ name: 'creators', values: bs.slice(0, 12).map(b => b.creators) }], unit: '' } }] : []),
    { type: 'table', title: 'Creators already making competitor content', columns: ['Creator', 'Platform', 'Tier', 'Competitor posts', 'Sponsored'], rows: compRows.map(r => [`@${r.handle}`, PLABEL[r.platform], r.tier, r.metrics.competitor_mentions.map(c => `${c.competitor} ${c.posts}`).join(', '), String(r.metrics.competitor_mentions.reduce((s, c) => s + c.sponsored, 0))]) }
  ] });
  if (o.plan) S.push({ key: 'plan', title: 'How to run it', headline: H.plan || '', blocks: [
    ...((o.plan.flighting || []).length ? [{ type: 'table', title: 'Flighting', columns: ['Phase', 'What', 'Tiers'], rows: o.plan.flighting.map(f => [f.phase, f.what, (f.tiers || []).join(', ')]), widths: [1.6, 6, 1.6] }] : []),
    ...((o.plan.platform_plan || []).length ? [{ type: 'table', title: 'Platform plan', columns: ['Platform', 'Role', 'Formats', 'Content'], rows: o.plan.platform_plan.map(x => [PLABEL[x.platform] || x.platform, x.role, (x.formats || []).join(', '), x.content]) }] : []),
    ...((o.plan.kpis || []).length ? [{ type: 'bullets', title: 'KPIs', items: o.plan.kpis }] : []),
    ...((o.plan.briefing_notes || []).length ? [{ type: 'bullets', title: 'Every creator brief must say', items: o.plan.briefing_notes }] : []),
    ...((o.plan.risks || []).length ? [{ type: 'bullets', title: 'Risks', items: o.plan.risks }] : [])
  ] });
  const cl = costLog(L.run.id);
  if (cl) S.push({ key: 'costs', title: 'Cost of this run', headline: `About $${cl.total_usd.toFixed(2)}${cl.currency !== 'USD' && cl.total_local != null ? ` (≈ ${cl.currency} ${fmt(Math.round(cl.total_local))})` : ''} for ${fmt(d.stats.found)} creators found and ${fmt(d.stats.measured)} measured${cl.minutes ? ` in ${cl.minutes} minutes` : ''}.`, blocks: [
    { type: 'kpis', items: [{ label: 'Total (approx.)', value: `$${cl.total_usd.toFixed(2)}`, tone: 'accent' }, { label: 'Crawlers & data', value: `$${cl.data_usd.toFixed(2)}` }, { label: 'AI models', value: `$${cl.ai_usd.toFixed(2)}` }, ...(cl.estimate_usd != null ? [{ label: 'Crawler estimate before the run', value: `$${cl.estimate_usd}` }] : [])] },
    { type: 'table', title: 'By stage', columns: ['Stage', 'Calls', 'Items', 'USD'], rows: cl.by_stage.map(x => [x.label, String(x.calls), fmt(x.items), `$${x.usd.toFixed(4)}`]) },
    { type: 'table', title: 'By source', columns: ['Source', 'Calls', 'Reused', 'Items', 'USD'], rows: cl.by_source.map(x => [x.source, String(x.calls), String(x.reused), fmt(x.items), `$${x.usd.toFixed(4)}`]) },
    { type: 'bullets', title: 'How this is counted', items: ['Crawler amounts are what Apify billed for each actor run; AI amounts are what OpenRouter / Anthropic reported for each call.', ...cl.notes] }
  ] });
  const R = pricing.card();
  S.push({ key: 'method', title: 'Method and data sources', headline: '', blocks: [
    { type: 'bullets', title: 'Data', items: (d.quality || []).map(q => `${q.k}: ${q.v} (${q.src})`) },
    { type: 'table', title: 'Fee benchmark (USD, US market = 1.0)', columns: ['Platform', 'CPM per 1,000 views'], rows: Object.entries(R.cpm_usd).map(([k, v]) => [PLABEL[k] || k, `$${v[0]}–$${v[1]}`]) },
    { type: 'table', title: 'Per-post floors by tier (USD)', columns: ['Tier', 'Floor'], rows: Object.entries(R.floor_usd).map(([k, v]) => [TLABEL[k] || k, `$${fmt(v[0])}–$${fmt(v[1])}`]) },
    { type: 'text', text: `${R.source} Fees are benchmarks, not quotes. Correlation score = 45% analyst brand fit + 20% category relevance of the posts + 10% geography evidence + 10% content quality + 10% audience sentiment + 5% authenticity − 15 per safety flag − 20 if the creator posted sponsored content for a competitor.` }
  ] });
  // Contact details right after the recommended mix: the next thing a reader needs.
  { const i = S.findIndex(x => x.key === 'contacts'), j = S.findIndex(x => x.key === 'mix'); if (i > j && j >= 0) S.splice(j + 1, 0, ...S.splice(i, 1)); }
  return { brand: d.brand, domain: (d.geos || []).join(', '), theme: ds.theme, sections: S, sheets: sheets(L, rowsAll) };
}

function sheets(L, rows) {
  const o = L.opt;
  return [
    { name: 'Recommended mix', columns: ['Tier', 'Platform', 'Handle', 'Name', 'Followers', 'Expected views', 'Expected engagements', 'Cost (USD)', 'Quoted', 'Correlation', 'E-mail', 'Phone', 'WhatsApp', 'Manager', 'Website / form'], rows: (o.selected || []).map(s => { const r = L.rows.find(x => x.id === s.id) || {}; const b = CT.best(r.contacts); return [s.tier, s.platform, s.handle, s.name, s.followers, s.views, s.engagements, s.cost, s.quoted ? 'yes' : '', s.correlation, b.email, b.phone, b.whatsapp, b.manager, b.form || b.website]; }) },
    { name: 'Contacts', columns: ['Platform', 'Handle', 'Name', 'Tier', 'Status', 'Type', 'Contact', 'Found in'], rows: rows.flatMap(r => { const c = r.contacts || {}; return [['emails', 'E-mail'], ['phones', 'Phone'], ['whatsapp', 'WhatsApp'], ['managers', 'Manager']].flatMap(([k, lbl]) => (c[k] || []).map(x => [r.platform, r.handle, r.name, r.tier, r.status, lbl, x.value, x.source])).concat((c.forms || []).map(f => [r.platform, r.handle, r.name, r.tier, r.status, 'Contact form', f, 'their website'])); }) },
    { name: 'All creators', columns: ['Platform', 'Handle', 'Name', 'URL', 'E-mail', 'Phone / WhatsApp', 'Manager', 'Tier', 'Tier reason', 'Followers', 'Engagement rate', 'Median views', 'View rate', 'Posts / 30 days', 'Last post (days)', 'Popularity', 'Authenticity', 'Flags', 'Geo', 'State', 'City', 'In chosen states', 'Geo evidence', 'Relevance', 'Fee low (USD)', 'Fee high (USD)', 'Correlation', 'Quality', 'Sentiment', 'Class', 'Brands endorsed', 'Competitor mentions', 'Status', 'Found via', 'Data source'],
      rows: rows.map(r => { const b = CT.best(r.contacts); return [r.platform, r.handle, r.name, r.url, b.email || '', [b.phone, b.whatsapp].filter(Boolean).join(' · '), b.manager || '', r.tier, r.tier_reason, r.followers, r.er, r.median_views, r.metrics.view_rate, r.posts_30d, r.metrics.last_post_days, r.popularity, r.authenticity, (r.auth_flags || []).join('; '), r.geo.match, r.geo.state || '', r.geo.city || '', r.geo.region_match || '', (r.geo.evidence || []).join('; '), r.relevance,
        r.fee ? r.fee.low : null, r.fee ? r.fee.high : null, r.correlation ?? null, r.scan ? r.scan.quality : null, r.scan && r.scan.sentiment ? r.scan.sentiment.score : null, r.scan ? r.scan.page_class : '', r.scan ? (r.scan.brands || []).map(b => b.brand).join(', ') : '',
        (r.metrics.competitor_mentions || []).map(c => `${c.competitor} ${c.posts}`).join(', '), r.status, [...new Set((r.sources || []).map(s => `${s.kind}: ${s.q}`))].slice(0, 4).join(' | '), r.data_source]; }) },
    { name: 'Synopsis', columns: ['Platform', 'Handle', 'Tier', 'Synopsis', 'Audience', 'Age', 'Gender', 'Audience geography', 'Interests', 'Categories', 'Class', 'Quality', 'Tone', 'Sentiment note', 'Fit', 'Why', 'Risks', 'Content ideas', 'Safety flags'],
      rows: rows.filter(r => r.scan).map(r => { const s = r.scan, a = s.audience || {}; return [r.platform, r.handle, r.tier, s.synopsis, a.profile, a.age_band, a.gender_skew, a.geography, (a.interests || []).join(', '), (s.categories || []).join(', '), s.page_class, s.quality, s.tone, (s.sentiment || {}).note, s.brand_fit, s.fit_why, (s.risks || []).join('; '), (s.ideas || []).join(' | '), (s.safety || []).join('; ')]; }) },
    { name: 'Recent posts', columns: ['Platform', 'Handle', 'Date', 'Type', 'Likes', 'Comments', 'Views', 'Sponsored', 'Caption', 'URL'], rows: rows.filter(r => r.status === 'selected' || r.status === 'shortlisted').flatMap(r => (r.posts || []).slice(0, 12).map(p => [r.platform, r.handle, (p.timestamp || '').slice(0, 10), p.type, p.likes, p.comments, p.views, p.sponsored ? 'yes' : '', String(p.caption || '').slice(0, 300), p.url])) },
    ...(() => { const cl = costLog(L.run.id); return cl ? [{ name: 'Cost log', columns: ['When', 'Stage', 'Kind', 'Source', 'What', 'Model / actor', 'Items', 'Seconds', 'Reused', 'USD'], rows: [...cl.calls.map(c => [c.at, c.stage, c.kind, c.source, c.what, c.model, c.items, c.seconds, c.reused ? 'yes' : '', c.usd]), ['', '', '', '', 'TOTAL (approximate)', '', '', '', '', cl.total_usd]] }] : []; })(),
    ...(o.sov ? [{ name: 'Share of voice', columns: ['Brand', 'Posts', 'Creators', 'Impressions', 'SOV today %', 'SOV with campaign %'], rows: (o.sov.now || []).map((x, i) => [x.brand, x.posts, x.creators, x.impressions, x.sov, o.sov.projected[i].sov]) }] : [])
  ];
}

/* ---------------- versions & files (same layout as SEO++) ---------------- */
const folderName = s => String(s || 'Brand').replace(/[\/\\:*?"<>|]+/g, '-').trim().slice(0, 60) || 'Brand';
const brandKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
function runVersion(runId) {
  const run = db.getRun(runId);
  if (!run) throw new Error(`run ${runId} not found`);
  const brand = (run.brief || {}).brand || 'Brand';
  const all = db.db.prepare('SELECT id, brief FROM runs ORDER BY id').all().filter(r => { try { return brandKey(JSON.parse(r.brief || '{}').brand) === brandKey(brand); } catch { return false; } });
  const n = all.findIndex(r => r.id === runId) + 1;
  const created = run.created_at ? new Date(String(run.created_at).replace(' ', 'T') + 'Z') : new Date();
  const date = created.toLocaleDateString('en-CA');
  const label = `V${n}_${date}`;
  const root = reportsRoot();
  return { brand, version: n, date, label, dir: path.join(root, folderName(brand), label), base: `influencer++_${folderName(brand).replace(/\s+/g, '-')}_${label}`, brandDir: path.join(root, folderName(brand)), root };
}
async function render(runId, model, file, format, meta) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.join(EXPORTS, '_models'), { recursive: true });
  const modelPath = path.join(EXPORTS, '_models', `run${runId}-${path.basename(file)}.json`);
  fs.writeFileSync(modelPath, JSON.stringify(model));
  const r = await probe.run('report.py', ['--model', modelPath, '--format', format, '--out', file], { timeoutMs: 8 * 60e3 });
  if (r.code !== 0 || !fs.existsSync(file)) throw new Error(`report renderer failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
  const bytes = fs.statSync(file).size;
  db.db.prepare('DELETE FROM exports WHERE run_id = ? AND file = ?').run(runId, file);
  db.saveExport(runId, format, file, bytes, meta);
  return { format, file, bytes };
}
async function exportRun(runId, format, { redesign = false } = {}) {
  if (!['docx', 'pptx', 'xlsx', 'pdf'].includes(format)) throw new Error('format must be docx, pptx, xlsx or pdf');
  const L = load(runId);
  const ds = await design(runId, { force: redesign });
  const v = runVersion(runId);
  const r = await render(runId, buildModel(L, ds), path.join(v.dir, `${v.base}.${format}`), format, { source: ds.source });
  return { ...r, design: ds.source, version: v.label, folder: v.dir };
}

const CATALOGUE = [
  { key: 'summary', title: 'Executive summary', what: 'one-page synopsis: creators found, the recommended mix, spend, impressions, reach' },
  { key: 'mix', title: 'The recommended mix', what: 'the selected creators with tier, platform, cost and correlation; the role of each tier' },
  { key: 'projection', title: 'What the mix delivers', what: 'impressions, unique reach, engagements, CPM/CPE by platform; same budget for other objectives' },
  { key: 'sov', title: 'Share of voice', what: 'brand vs competitors share of creator content, today and with the campaign' },
  { key: 'funnel', title: 'Discovery funnel', what: 'how many creators were found, measured, qualified, scanned and selected per platform; data sources' },
  { key: 'landscape', title: 'Creator landscape by tier', what: 'measured creators by platform and tier, median engagement per tier, tier definitions' },
  { key: 'instagram', title: 'Instagram creators', what: 'scanned Instagram creators with synopsis cards' },
  { key: 'youtube', title: 'YouTube creators', what: 'scanned YouTube creators with synopsis cards' },
  { key: 'tiktok', title: 'TikTok creators', what: 'scanned TikTok creators with synopsis cards' },
  { key: 'facebook', title: 'Facebook creators', what: 'scanned Facebook creators with synopsis cards' },
  { key: 'contacts', title: 'Contact details', what: 'how to reach the recommended and shortlisted creators: e-mail, phone, WhatsApp, manager, website — where each was found' },
  { key: 'brands', title: 'Brands & competitors in creator content', what: 'brands the creators endorse; creators already making competitor content' },
  { key: 'plan', title: 'How to run it', what: 'flighting, platform plan, KPIs, briefing notes, risks' },
  { key: 'costs', title: 'Cost of this run', what: 'approximate cost of the run by stage and source (crawlers, AI models)' },
  { key: 'method', title: 'Method and data sources', what: 'how every number was measured, fee benchmark, correlation formula' }
];
const PRESETS = {
  shortlist: { title: 'Creator shortlist', sections: ['summary', 'mix', 'contacts', 'instagram', 'youtube', 'tiktok', 'facebook'], length: 'standard' },
  pitch: { title: 'Client pitch deck', sections: ['summary', 'mix', 'projection', 'sov', 'plan'], length: 'brief' },
  competitors: { title: 'Competitor creator report', sections: ['sov', 'brands', 'landscape'], length: 'standard' },
  full: { title: 'Full influencer report', sections: CATALOGUE.map(c => c.key), length: 'full' }
};
async function planReport(L, req) {
  const keysOk = new Set(CATALOGUE.map(c => c.key));
  let plan = PRESETS[req.preset] ? { ...PRESETS[req.preset], filters: {} } : null;
  const facts = { brand: L.d.brand, platforms: L.d.platforms, tiers: TIERS, objective: L.d.objective, markets: L.d.geos };
  if ((req.text || '').trim() && (C.available().anthropic || C.available().openrouter)) {
    try {
      const r = await llm.runAgent('reporter', models.assignment().reporter,
        'You plan an influencer-marketing report from a FIXED catalogue of sections and filters, to answer exactly what the user asked for. Choose only what the request needs, in reading order. JSON only.',
        `User request: """${String(req.text).slice(0, 1500)}"""\n${req.preset ? `Preset: ${req.preset}\n` : ''}Facts: ${JSON.stringify(facts)}\nCatalogue: ${JSON.stringify(CATALOGUE.map(c => ({ key: c.key, what: c.what })))}\n\nReturn {"title":"≤ 8 words","sections":["catalogue keys in order"],"filters":{"platforms":["instagram|youtube|tiktok|facebook"],"tiers":["celebrity|macro|micro|nano|emerging"],"min_fit":0},"length":"brief|standard|full","focus":"one sentence: what the opening page must answer","understood":"one sentence restating the request"}. Empty filter lists mean no filter. "only micro on Instagram" → platforms ["instagram"], tiers ["micro"].`,
        { maxTokens: 1500, timeoutMs: 90000 });
      const d = r.data || {};
      const secs = (d.sections || []).filter(k => keysOk.has(k));
      if (secs.length) plan = { title: String(d.title || 'Influencer report').slice(0, 80), sections: [...new Set(secs)], filters: d.filters || {}, length: ['brief', 'standard', 'full'].includes(d.length) ? d.length : 'standard', focus: String(d.focus || ''), understood: String(d.understood || ''), planner: r.model };
    } catch (e) { if (plan) plan.note = `planner unavailable (${e.message.slice(0, 100)}) — preset used`; }
  }
  if (!plan) plan = { ...PRESETS.full, filters: {} };
  const f = plan.filters || {};
  plan.filters = { platforms: (f.platforms || []).filter(x => L.d.platforms.includes(x)), tiers: (f.tiers || []).filter(x => TIERS.includes(x)), min_fit: Math.max(0, Math.min(100, Number(f.min_fit) || 0)), length: plan.length };
  plan.request = String(req.text || '').slice(0, 1500);
  return plan;
}
async function exportRequested(runId, req = {}) {
  const formats = (req.formats && req.formats.length ? req.formats : ['pdf']).filter(f => ['docx', 'pptx', 'xlsx', 'pdf'].includes(f));
  const L = load(runId);
  const plan = await planReport(L, req);
  const ds = await design(runId, {});
  const full = buildModel(L, ds, plan.filters);
  const byKey = new Map(full.sections.map(x => [x.key, x]));
  const chosen = plan.sections.map(k => byKey.get(k)).filter(Boolean);
  // Opening page written for THIS request (Claude), numbers checked against the evidence.
  const ev = { request: plan.request || plan.title, focus: plan.focus, filters: plan.filters, digest: digest(L), sections: chosen.map(s => ({ title: s.title, kpis: (s.blocks || []).filter(b => b.type === 'kpis').flatMap(b => b.items.map(i => `${i.label}: ${i.value}`)), tables: (s.blocks || []).filter(b => b.type === 'table').map(b => ({ title: b.title, rows: b.rows.slice(0, 12) })) })) };
  const evText = JSON.stringify(ev);
  let sum = { paragraphs: [], points: [] };
  try {
    const r = await llm.runAgent('reporter', models.assignment().reporter, 'You write the opening page of an influencer-marketing report for exactly what the reader asked. Use ONLY the evidence; quote its numbers; never invent figures. JSON only.',
      `EVIDENCE: ${evText.slice(0, 80000)}\n\nReturn {"paragraphs":["${plan.length === 'brief' ? '2' : '3'} short paragraphs answering the request"],"points":["4-6 key points, each with a number from the evidence"]}`, { maxTokens: 2500, timeoutMs: 120000 });
    sum = r.data || sum;
  } catch { /* evidence-only page */ }
  const paras = (sum.paragraphs || []).map(t => numbersGuard(t, evText)).filter(Boolean).slice(0, 4), pts = (sum.points || []).filter(t => numbersGuard(t, evText) === String(t).trim()).slice(0, 6);
  const scope = [plan.filters.platforms.length ? `platforms: ${plan.filters.platforms.join(', ')}` : '', plan.filters.tiers.length ? `tiers: ${plan.filters.tiers.join(', ')}` : '', plan.filters.min_fit ? `correlation ≥ ${plan.filters.min_fit}` : ''].filter(Boolean);
  const intro = { key: 'request', title: plan.title, headline: plan.understood || plan.focus || '', blocks: [
    ...(plan.request ? [{ type: 'text', text: `You asked: “${plan.request}”` }] : []), ...paras.map(t => ({ type: 'text', text: t })),
    ...(pts.length ? [{ type: 'bullets', title: 'Key points', items: pts }] : []), { type: 'bullets', title: 'What this report contains', items: [...chosen.map(x => x.title), ...(scope.length ? [`Scope: ${scope.join(' · ')}`] : [])] }] };
  const SH = { contacts: ['Contacts', 'Recommended mix'], costs: ['Cost log'], mix: ['Recommended mix'], summary: ['Recommended mix'], instagram: ['All creators', 'Synopsis'], youtube: ['All creators', 'Synopsis'], tiktok: ['All creators', 'Synopsis'], facebook: ['All creators', 'Synopsis'], sov: ['Share of voice'], brands: ['All creators'], landscape: ['All creators'], plan: ['Recent posts'] };
  const sheetNames = new Set(plan.sections.flatMap(k => SH[k] || []));
  const model = { ...full, sections: [{ ...byKey.get('cover'), title: plan.title }, intro, ...chosen], sheets: full.sheets.filter(s => sheetNames.has(s.name) || !sheetNames.size) };
  const v = runVersion(runId);
  const slug = String(plan.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'custom';
  const files = [];
  for (const format of formats) files.push(await render(runId, model, path.join(v.dir, `${v.base}_${slug}.${format}`), format, { source: ds.source, request: plan.request, title: plan.title, sections: plan.sections, filters: plan.filters, planner: plan.planner || null }));
  return { plan: { title: plan.title, understood: plan.understood, sections: plan.sections.map(k => (CATALOGUE.find(c => c.key === k) || { title: k }).title), filters: plan.filters, planner: plan.planner || null, note: plan.note || null }, files, version: v.label, folder: v.dir };
}


/* ---------------- the influencer base as a document ----------------
   Exactly the filtered list on screen → Excel (every field, every row), PDF or
   Word (landscape, up to 3,000 rows). Saved in <reports folder>/Influencer base/. */
function baseFilterText(f) {
  const TL = { celebrity: 'Celebrity', macro: 'Macro', micro: 'Micro', nano: 'Nano', emerging: 'Small & Emerging', below: 'below 1k' };
  return [f.q ? `search "${f.q}"` : null, f.platform ? PLABEL[f.platform] || f.platform : null, f.tier ? TL[f.tier] || f.tier : null, f.market ? `market: ${f.market}` : null, f.state ? `state/city: ${f.state}` : null, f.category ? `category: ${f.category}` : null,
    f.min ? `≥ ${fmt(f.min)} followers` : null, f.max ? `≤ ${fmt(f.max)} followers` : null, f.source ? `${f.source} only` : null, f.measured === '1' ? 'measured only' : f.measured === '0' ? 'not yet measured' : null, f.contact === '1' ? 'with contact details' : null].filter(Boolean).join(' · ') || 'all creators';
}
async function exportBase(filters, format) {
  if (!['xlsx', 'pdf', 'docx'].includes(format)) throw new Error('format must be xlsx, pdf or docx');
  const B = require('./base');
  const cap = format === 'xlsx' ? 50000 : 3000;
  const rows = [];
  for (let off = 0; off < cap; off += 500) { const r = B.search({ ...filters, limit: 500, offset: off }); rows.push(...r.rows); if (r.rows.length < 500) break; }
  const total = B.search({ ...filters, limit: 1 }).total;
  const scope = baseFilterText(filters);
  const per = {}; for (const r of rows) per[r.platform] = (per[r.platform] || 0) + 1;
  const theme = DEFAULT_DESIGN.theme;
  const pct1 = x => x == null ? '' : `${Math.round(x * 1000) / 10}%`;
  const model = { brand: 'Influencer base', domain: scope, theme, landscape: true, row_cap: 3000, sections: [
    { key: 'cover', title: 'Influencer base', subtitle: scope, tagline: `${fmt(total)} creators${total > rows.length ? ` (first ${fmt(rows.length)} in this file)` : ''}`, meta: [`Generated ${new Date().toISOString().slice(0, 10)} by influencer++`, 'Followers marked "measured" come from the creator\'s own page; others from the file they were imported from.'] },
    { key: 'base', title: 'Creators', headline: scope, blocks: [
      { type: 'kpis', items: [{ label: 'Creators', value: fmt(total), tone: 'accent' }, ...Object.entries(per).slice(0, 4).map(([k, v]) => ({ label: PLABEL[k] || k, value: fmt(v) })),
        { label: 'With contact details', value: fmt(rows.filter(r => r.email || r.phone || r.contact).length) }] },
      { type: 'table', columns: ['Platform', 'Handle', 'Name', 'Followers', 'Tier', 'Engagement', 'Median views', 'Country', 'State / city', 'Categories', 'Contact', 'Last seen'],
        rows: rows.map(r => [PLABEL[r.platform] || r.platform, `@${r.handle}`, r.name || '', fmt(r.followers), r.tier || '', pct1(r.er), r.median_views ? fmt(r.median_views) : '', [...new Set([r.country, ...(r.markets || [])].filter(Boolean))].slice(0, 2).join(', '), [r.state, r.city].filter(Boolean).join(' · '), (r.categories || []).slice(0, 3).join(', '), [r.email, r.phone, r.contact].filter(Boolean).join(' · ').slice(0, 60), String(r.last_seen || '').slice(0, 10)]),
        widths: [0.8, 1.3, 1.4, 0.8, 0.8, 0.7, 0.8, 1.1, 1.2, 1.4, 1.5, 0.8] }
    ] }],
    sheets: [{ name: 'Influencer base', columns: ['Platform', 'Handle', 'Name', 'URL', 'Followers', 'Followers source', 'Tier', 'Engagement rate', 'Median views', 'Posts / 30 days', 'Country', 'State', 'City', 'Markets', 'Categories', 'Class', 'Quality', 'Sentiment', 'Brands endorsed', 'Email', 'Phone', 'Contact', 'Rate note', 'Synopsis', 'Notes', 'Sources', 'Found for', 'First seen', 'Last seen', 'Measured at'],
      rows: rows.map(r => [r.platform, r.handle, r.name, r.url, r.followers, r.followers_src, r.tier, r.er, r.median_views, r.posts_30d, r.country, r.state, r.city, (r.markets || []).join(', '), (r.categories || []).join(', '), r.page_class, r.quality, r.sentiment, (r.brands || []).join(', '), r.email, r.phone, r.contact, r.rate_note, r.synopsis, r.notes, (r.sources || []).join(', '), (r.briefs || []).join(' | '), r.first_seen, r.last_seen, r.measured_at]) }] };
  const dir = path.join(reportsRoot(), 'Influencer base');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(EXPORTS, '_models'), { recursive: true });
  const slug = scope.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'all';
  const file = path.join(dir, `influencer++_base_${new Date().toISOString().slice(0, 10)}_${slug}.${format}`);
  const modelPath = path.join(EXPORTS, '_models', `base-${Date.now()}.json`);
  fs.writeFileSync(modelPath, JSON.stringify(model));
  const r = await probe.run('report.py', ['--model', modelPath, '--format', format, '--out', file], { timeoutMs: 8 * 60e3 });
  try { fs.unlinkSync(modelPath); } catch { /* */ }
  if (r.code !== 0 || !fs.existsSync(file)) throw new Error(`report renderer failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
  return { file, bytes: fs.statSync(file).size, rows: rows.length, total, scope };
}

module.exports = { exportBase, baseFilterText, reportsRoot, runVersion, exportRun, exportRequested, planReport, CATALOGUE, PRESETS, design, buildModel, load, digest, EXPORTS };
