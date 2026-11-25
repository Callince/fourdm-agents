// Report assembler — turns a mandate + all its agent runs + the candidate ledger
// into a single deliverable in the mandate's Output Format. Uses the shared
// exporter block model ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?,
// rows?}); pptx starts a new slide on each h1, docx/pdf flow, xlsx uses
// per-agent sheets.
//
// The shortlist is promoted ahead of the agent chapters: whoever opens this file
// wants the ranked people first and the reasoning behind them second.
const { exportDocument } = require('../exporters');
const { AGENTS } = require('./pipeline');
const ledger = require('./ledger');
const scorecard = require('./scorecard');
const pool = require('./pool');
const { db } = require('../db');

const nameFor = key => (AGENTS.find(a => a.key === key) || {}).name || key;
const numFor = key => (AGENTS.find(a => a.key === key) || {}).n || '';

const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).filter(([k]) => k !== '_method').map(([k, v]) => `${k}: ${v}`).join('; ') : '';

function portalsText(pa) {
  if (!pa || typeof pa !== 'object') return '';
  return Object.entries(pa).filter(([k, v]) => v && k !== 'other_detail').map(([k]) => k).join(', ');
}
function weightsText(w) {
  if (!w || typeof w !== 'object') return 'Default balanced set';
  const e = Object.entries(w).filter(([, v]) => Number(v) > 0);
  return e.length ? e.map(([k, v]) => `${k} ${v}%`).join('; ') : 'Default balanced set';
}

function mandateRows(m) {
  return [
    ['Field', 'Value'],
    ['Hiring company', m.company || ''],
    ['Role', m.role_title || ''],
    ['Job domain', m.job_domain || ''],
    ['Seniority', m.seniority || ''],
    ['Openings', m.openings || ''],
    ['Industry', m.industry || ''],
    ['Company size / stage', [m.company_size, m.company_stage].filter(Boolean).join(' · ')],
    ['Website', m.url || ''],
    ['Careers page', m.careers_url || ''],
    ['Talent competitors', arr(m.competitors)],
    ['Locations', arr(m.locations)],
    ['Work model', m.work_model || ''],
    ['Experience (years)', [m.experience_min, m.experience_max].filter(Boolean).join(' – ')],
    ['Education', m.education || ''],
    ['Must-have skills', arr(m.must_have_skills)],
    ['Good-to-have skills', arr(m.good_to_have_skills)],
    ['Responsibilities', m.responsibilities || ''],
    ['Success metrics', m.success_metrics || ''],
    ['Reports to', m.reporting_to || ''],
    ['Team context', m.team_context || ''],
    ['Culture signals', m.culture_notes || ''],
    ['Compensation band', [m.comp_currency, m.comp_range].filter(Boolean).join(' ')],
    ['Compensation structure', m.comp_structure || ''],
    ['Notice / joining window', m.notice_period || ''],
    ['Timeline to close', m.timeline || ''],
    ['Diversity goals', m.diversity_goals || ''],
    ['Deal-breakers', m.deal_breakers || ''],
    ['Shortlist size', m.shortlist_size || ''],
    ['Talent sources available', portalsText(m.portal_access)],
    ['Scorecard weights', weightsText(m.scorecard_weights)],
    ['Company pages', kvMap(m.company_handles)],
    ['Output Format', (m.output_format || '').toUpperCase()]
  ];
}

// ---- the shortlist -----------------------------------------------------------
const SHORTLIST_COLUMNS = [
  'Rank', 'Score', 'Band', 'Name', 'Current designation', 'Current company', 'Years of experience',
  'Email', 'Phone', 'Location', 'Education', 'Key skills', 'Est. compensation',
  'Bench fit', 'At competitor', 'Profile'
];
function shortlistRows(cands) {
  return cands.map(c => [
    c.rank ?? '', c.score ?? '', c.band || '', c.name || '', c.current_title || '',
    c.current_company || '', c.experience_years || '', c.email || 'Not available', c.phone || 'Not available',
    c.location || '', c.education || '', (c.skills || []).slice(0, 8).join(', '),
    c.est_comp || '', c.competitor_fit != null ? `${c.competitor_fit}/5` : '',
    c.is_competitor ? 'Yes' : '', c.profile_url || ''
  ]);
}

// Read the Fact Reconciler's machine-readable "FACT FLAGS" section → a map of
// candidate name → ["field (verdict)", …] for facts that are INFERRED/UNVERIFIED.
// Used to flag unbacked candidate facts directly under the shortlist.
function factFlags(runs) {
  const v = (runs || []).find(r => r.agent === 'fact_reconciler');
  const map = {};
  if (!v || !v.data) return map;
  for (const s of (v.data.sections || [])) {
    if (s.table && /flag/i.test(s.heading || '') && Array.isArray(s.table.rows)) {
      const cols = (s.table.columns || []).map(c => String(c).toLowerCase());
      const ni = cols.findIndex(c => /candidate|name/.test(c));
      const fi = cols.findIndex(c => /field/.test(c));
      const vi = cols.findIndex(c => /verdict/.test(c));
      for (const row of s.table.rows) {
        if (!Array.isArray(row)) continue;
        const name = String(row[ni >= 0 ? ni : 0] || '').trim();
        const field = String(row[fi >= 0 ? fi : 1] || '').trim();
        const verdict = String(row[vi >= 0 ? vi : 2] || '').trim();
        if (!name || !field) continue;
        (map[name] || (map[name] = [])).push(field + (verdict ? ` (${verdict})` : ''));
      }
      break;
    }
  }
  return map;
}

// ---- the JD document ---------------------------------------------------------
const getJD = mandateId => {
  const r = db.prepare('SELECT data FROM job_descriptions WHERE mandate_id = ?').get(mandateId);
  try { return r ? JSON.parse(r.data) : null; } catch { return null; }
};
const getMarket = mandateId => {
  const r = db.prepare('SELECT category, competitors FROM market_benchmarks WHERE mandate_id = ?').get(mandateId);
  if (!r) return null;
  const p = (x, d) => { try { return JSON.parse(x); } catch { return d; } };
  return { category: p(r.category, {}), competitors: p(r.competitors, []) };
};

function jdBlocks(jd) {
  if (!jd) return [];
  const b = [{ type: 'h1', text: 'Job Description' }];
  if (jd.title) b.push({ type: 'h3', text: jd.title });
  if (jd.objective) b.push({ type: 'p', text: jd.objective });
  const kv = [['Reports to', jd.reports_to], ['Team', jd.team], ['Location', jd.location],
    ['Work model', jd.work_model], ['Experience', jd.experience && jd.experience.years],
    ['Education required', jd.education && jd.education.required],
    ['Education preferred', jd.education && jd.education.preferred]].filter(r => r[1]);
  if (kv.length) b.push({ type: 'table', rows: [['Field', 'Value'], ...kv] });
  const li = (t, arr) => { if (arr && arr.length) { b.push({ type: 'h3', text: t }); arr.forEach(x => b.push({ type: 'li', text: typeof x === 'string' ? x : JSON.stringify(x) })); } };
  li('Responsibilities', jd.responsibilities);
  li('First 30 / 60 / 90 days', jd.day_one_to_ninety);
  li('Must-have experience', jd.experience && jd.experience.must_have);
  li('Good to have', jd.experience && jd.experience.good_to_have);
  li('Disqualifying', jd.experience && jd.experience.disqualifying);
  li('Core skills', jd.skills && jd.skills.core);
  li('Additional skills', jd.skills && jd.skills.additional);
  li('Emerging skills', jd.skills && jd.skills.emerging);
  li('Kinds of work they must have done', jd.work_aspects);
  li('Screening questions', jd.screening_questions);
  const sal = jd.salary_benchmark || {};
  const salRows = [['Market P50', sal.market_p50], ['Market P75', sal.market_p75],
    ['Mandate budget', sal.mandate_budget], ['Recommended position', sal.position], ['Structure', sal.structure]].filter(r => r[1]);
  if (salRows.length) { b.push({ type: 'h3', text: 'Salary benchmark' }); b.push({ type: 'table', rows: [['Field', 'Value'], ...salRows] }); }
  const sw = jd.swot || {};
  if (sw.strengths || sw.weaknesses) {
    b.push({ type: 'h3', text: 'SWOT — the role as a talent offer' });
    b.push({ type: 'table', rows: [['Strengths', 'Weaknesses', 'Opportunities', 'Threats'],
      [(sw.strengths || []).join('; '), (sw.weaknesses || []).join('; '), (sw.opportunities || []).join('; '), (sw.threats || []).join('; ')]] });
  }
  if ((jd.where_to_look || []).length) {
    b.push({ type: 'h3', text: 'Where to look for this talent' });
    b.push({ type: 'table', rows: [['Source', 'What it holds', 'How to search it', 'Expected yield'],
      ...jd.where_to_look.map(w => [w.source || '', w.why || '', w.how || '', w.expected_yield || ''])] });
  }
  if ((jd.sop || []).length) {
    b.push({ type: 'h3', text: 'Sourcing SOP' });
    b.push({ type: 'table', rows: [['#', 'Step', 'Owner', 'Action', 'Output', 'Quality bar'],
      ...jd.sop.map((x, i) => [x.step || i + 1, x.name || '', x.owner || '', x.action || '', x.output || '', x.quality_bar || ''])] });
  }
  return b;
}

function marketBlocks(mk) {
  if (!mk) return [];
  const c = mk.category || {};
  const b = [{ type: 'h1', text: 'Category & Competitor Benchmark' }];
  const rows = [['Category demand', c.demand], ['How the category uses this profile', c.usage],
    ['Is our JD in line with category usage?', c.jd_alignment],
    ['Average in role per company', c.avg_headcount_per_company],
    ['Salary P25', c.salary_p25], ['Salary P50', c.salary_p50], ['Salary P75', c.salary_p75], ['Salary P90', c.salary_p90],
    ['Our budget', c.our_budget], ['Budget vs P50', c.budget_vs_p50_pct != null ? `${c.budget_vs_p50_pct}%` : ''],
    ['Budget percentile', c.budget_percentile], ['Education expected', c.education_expected]].filter(r => r[1]);
  if (rows.length) b.push({ type: 'table', rows: [['Measure', 'Value'], ...rows] });
  if ((mk.competitors || []).length) {
    b.push({ type: 'h3', text: 'Who holds this role at the competitors' });
    b.push({ type: 'table', rows: [
      ['Company', 'Incumbent', 'Designation', 'Exp', 'Education', 'Previous employers', 'Achievements', 'Est. salary', 'Hired via', 'Manpower quality'],
      ...mk.competitors.map(x => [x.company || '', x.incumbent || '', x.designation || '', x.experience_years || '',
        x.education || '', x.previous_employers || '', x.achievements || '', x.est_salary || '', x.hired_via || '', x.manpower_quality || ''])] });
  }
  return b;
}

function criteriaBlocks(mandateId) {
  const crit = scorecard.listCriteria(mandateId);
  if (!crit.length) return [];
  return [
    { type: 'h1', text: 'The Balanced Scorecard' },
    { type: 'p', text: 'The criteria and weights the shortlist was judged on. Every total is derived from the 1–5 judgements and these weights, so changing a weight re-ranks the shortlist without re-running the assessment.' },
    { type: 'table', rows: [['Criterion', 'Weight %', 'What it measures', 'Score 1', 'Score 3', 'Score 5', 'Category norm'],
      ...crit.map(c => [c.name, c.weight, c.description || '', c.anchor_1 || '', c.anchor_3 || '', c.anchor_5 || '', c.category_norm || ''])] }
  ];
}
// One block per candidate with the scorecard breakdown and the reasoning — the
// audit trail behind the ranking.
function scorecardBlocks(cands) {
  const blocks = [];
  for (const c of cands) {
    const head = `${c.rank ? `#${c.rank} · ` : ''}${c.name}${c.score != null ? ` — ${c.score}${c.band ? ` (${c.band})` : ''}` : ''}`;
    blocks.push({ type: 'h3', text: head });
    const now = [c.current_title, c.current_company, c.location].filter(Boolean).join(' · ');
    if (now) blocks.push({ type: 'p', text: now });
    if (c.profile_url) blocks.push({ type: 'p', text: c.profile_url });
    if ((c.scorecard || []).length) {
      blocks.push({
        type: 'table',
        rows: [['Criterion', 'Weight', 'Score', 'Weighted', 'Confidence', 'Evidence'],
          ...c.scorecard.map(s => [
            s.criterion || '', s.weight ?? '', s.score ?? '', s.weighted ?? '',
            s.confidence || '', String(s.evidence || '').slice(0, 300)])]
      });
    }
    if (c.rationale) blocks.push({ type: 'p', text: `Reasoning: ${c.rationale}` });
    if (c.beyond_resume) blocks.push({ type: 'p', text: `Beyond the resume: ${c.beyond_resume}` });
    const s = c.social || {};
    if (s.achievements?.length) blocks.push({ type: 'p', text: `Verified achievements: ${s.achievements.join('; ')}` });
    if (s.communities?.length) blocks.push({ type: 'p', text: `Communities: ${s.communities.join('; ')}` });
    if ((c.flags || []).length) for (const f of c.flags) blocks.push({ type: 'li', text: `Flag: ${f}` });
  }
  return blocks;
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(m, runs, cands = []) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${m.company} — ${m.role_title}: Hiring Intelligence Report` });
  const sub = [m.job_domain, (m.locations || []).join(', '), m.timeline].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  if (m.openings) blocks.push({ type: 'p', text: `Openings: ${m.openings}` });
  const comp = [m.comp_currency, m.comp_range].filter(Boolean).join(' ');
  if (comp) blocks.push({ type: 'p', text: `Budgeted band: ${comp}` });

  // The ranked shortlist leads the document.
  if (cands.length) {
    blocks.push({ type: 'h1', text: 'Ranked Shortlist' });
    blocks.push({ type: 'p', text: `${cands.length} candidate${cands.length > 1 ? 's' : ''} sourced, validated, benchmarked and scored by the agent network.` });
    blocks.push({ type: 'table', rows: [SHORTLIST_COLUMNS, ...shortlistRows(cands)] });
    // Fact Reconciler (Agent 8) — flag any candidate facts that are inferred or
    // unbacked, right under the shortlist, so a recruiter confirms them before
    // acting. Contact details are out of scope (already source-guaranteed).
    const flags = factFlags(runs);
    const flagged = Object.keys(flags);
    if (flagged.length) {
      blocks.push({ type: 'p', text: '⚠ Fact Reconciler flagged facts to confirm before outreach — shown on the shortlist but NOT source-backed:' });
      for (const name of flagged) blocks.push({ type: 'li', text: `${name}: ${flags[name].join('; ')}` });
    }
    blocks.push({ type: 'h1', text: 'Scorecards & Reasoning' });
    blocks.push(...scorecardBlocks(cands));
  }

  blocks.push(...criteriaBlocks(m.id));
  blocks.push(...jdBlocks(getJD(m.id)));
  blocks.push(...marketBlocks(getMarket(m.id)));

  blocks.push({ type: 'h1', text: 'The Mandate' });
  blocks.push({ type: 'table', rows: mandateRows(m).filter(r => r[1] && r[1] !== '—') });

  for (const r of runs) {
    const d = r.data || {};
    blocks.push({ type: 'h1', text: `${numFor(r.agent)}. ${nameFor(r.agent)}` });
    if (r.model || r.mode) blocks.push({ type: 'p', text: `Model: ${r.model || '—'}${r.mode ? `  ·  ${r.mode} run` : ''}` });
    if (d.summary) blocks.push({ type: 'p', text: d.summary });
    for (const s of (d.sections || [])) {
      if (s.heading) blocks.push({ type: 'h3', text: s.heading });
      if (s.bullets) for (const b of s.bullets) blocks.push({ type: 'li', text: b });
      else if (s.table) blocks.push({ type: 'table', rows: [s.table.columns || [], ...(s.table.rows || [])] });
      else if (s.text) blocks.push({ type: 'p', text: s.text });
    }
  }
  return blocks;
}

// Excel: a Shortlist sheet and a Scorecards sheet first — the two the recruiter
// will actually filter and sort — then Mandate, then one sheet per agent.
function sanitizeSheet(name, used) {
  let n = String(name).replace(/[:\\/?*[\]]/g, ' ').slice(0, 28).trim() || 'Sheet';
  const base = n; let i = 2;
  while (used.has(n.toLowerCase())) { n = `${base.slice(0, 25)} ${i++}`; }
  used.add(n.toLowerCase());
  return n;
}
function buildSheets(m, runs, cands = []) {
  const used = new Set();
  const sheets = [];
  if (cands.length) {
    sheets.push([sanitizeSheet('Shortlist', used), [SHORTLIST_COLUMNS, ...shortlistRows(cands)]]);
    const card = [['Rank', 'Candidate', 'Total', 'Band', 'Criterion', 'Weight', 'Score', 'Weighted', 'Confidence', 'Evidence']];
    for (const c of cands) {
      if ((c.scorecard || []).length) {
        for (const s of c.scorecard) card.push([c.rank ?? '', c.name, c.score ?? '', c.band || '',
          s.criterion || '', s.weight ?? '', s.score ?? '', s.weighted ?? '', s.confidence || '',
          String(s.evidence || '').slice(0, 500)]);
      } else {
        card.push([c.rank ?? '', c.name, c.score ?? '', c.band || '', '(not scored yet)', '', '', '', '', '']);
      }
      if (c.rationale) card.push(['', '', '', '', 'REASONING', '', '', '', '', c.rationale]);
    }
    sheets.push([sanitizeSheet('Scorecards', used), card]);
  }
  const crit = scorecard.listCriteria(m.id);
  if (crit.length) {
    sheets.push([sanitizeSheet('Scorecard criteria', used), [
      ['Criterion', 'Weight %', 'What it measures', 'Score 1', 'Score 3', 'Score 5', 'Admissible evidence', 'Category norm'],
      ...crit.map(c => [c.name, c.weight, c.description, c.anchor_1, c.anchor_3, c.anchor_5, c.evidence, c.category_norm])]]);
  }
  const mk = getMarket(m.id);
  if (mk && (mk.competitors || []).length) {
    sheets.push([sanitizeSheet('Competitor bench', used), [
      ['Company', 'Incumbent', 'Designation', 'Exp', 'Education', 'Previous employers', 'Achievements', 'Est. salary', 'Hired via', 'Manpower quality'],
      ...mk.competitors.map(x => [x.company, x.incumbent, x.designation, x.experience_years, x.education,
        x.previous_employers, x.achievements, x.est_salary, x.hired_via, x.manpower_quality])]]);
  }
  // Everyone the crawler saw, not just the ones put forward.
  const allTalent = pool.list(m.id);
  if (allTalent.length) {
    sheets.push([sanitizeSheet('All talent sourced', used), [
      ['Status', 'Name', 'Headline', 'Current designation', 'Current company', 'Years of experience',
       'Location', 'Education', 'Skills', 'Open to work', 'Found by', 'Source', 'Profile'],
      ...allTalent.map(p => [p.shortlisted ? 'Shortlisted' : 'Sourced', p.name, p.headline, p.current_title,
        p.current_company, p.experience_years, p.location, p.education, (p.skills || []).join(', '),
        p.open_to_work ? 'Yes' : '', p.search_pass, p.source, p.profile_url])]]);
  }
  sheets.push([sanitizeSheet('Mandate', used), mandateRows(m)]);
  for (const r of runs) {
    const d = r.data || {};
    const rows = [];
    if (d.summary) rows.push(['Summary', d.summary]);
    for (const s of (d.sections || [])) {
      rows.push([]);
      rows.push([s.heading || '', '']);
      if (s.bullets) s.bullets.forEach(b => rows.push(['', b]));
      else if (s.table) {
        rows.push((s.table.columns || []).slice(0, 16));
        (s.table.rows || []).forEach(row => rows.push(row.slice(0, 16)));
      } else if (s.text) rows.push(['', s.text]);
    }
    sheets.push([sanitizeSheet(`${numFor(r.agent)} ${nameFor(r.agent)}`, used), rows]);
  }
  return sheets;
}

const safeName = s => String(s || 'mandate').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'mandate';

// Build the deliverable → { buffer, mime, filename, fmt }.
function buildReport(m, runs, format, dateStr) {
  const fmt = ['pptx', 'docx', 'xlsx', 'pdf'].includes(format) ? format : 'pptx';
  const cands = ledger.list(m.id);
  const title = `${m.company} — ${m.role_title} Hiring Report`;
  const blocks = buildBlocks(m, runs, cands);
  const sheets = buildSheets(m, runs, cands);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  const filename = `${safeName(m.company)}_${safeName(m.role_title)}_Hiring_Report_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt, candidates: cands.length };
}

module.exports = { buildReport, buildBlocks, buildSheets, mandateRows, SHORTLIST_COLUMNS, shortlistRows, jdBlocks, marketBlocks };
