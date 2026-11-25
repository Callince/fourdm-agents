// Report assembler — turns a project + all its agent runs into a single
// deliverable in the brief's Output Format. Uses the shared exporter block model
// ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?, rows?}); pptx starts a
// new slide on each h1, docx/pdf flow, xlsx uses per-agent sheets.
const { exportDocument } = require('../exporters');
const { AGENTS, CONTENT_TYPES } = require('./pipeline');

const nameFor = key => (AGENTS.find(a => a.key === key) || {}).name || key;
const numFor = key => (AGENTS.find(a => a.key === key) || {}).n || '';

const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join('; ') : '';

const contentTypeName = id =>
  (CONTENT_TYPES.find(c => c.id === String(id || '').trim().toLowerCase()) || {}).name || (id || '—');

// The content specification flattened for the brief recap at the front of the
// deliverable — so whoever opens the document can see the constraints the piece
// was written to without opening the app.
function specText(sc) {
  const s = sc && typeof sc === 'object' ? sc : {};
  const bits = [];
  const add = (label, v) => { if (v && String(v).trim()) bits.push(`${label}: ${String(v).replace(/\n/g, ', ')}`); };
  add('Page type', s.page_type);
  add('Write/rewrite', s.work_type);
  add('Tone', s.tone);
  add('Locale', s.locale);
  add('Reading level', s.reading_level);
  add('Author entity', s.author_entity);
  add('Must cover', s.must_cover);
  add('Must not say', s.must_avoid);
  add('Banned terms', s.banned_terms);
  add('CTA goal', s.cta_goal);
  add('CTA URL', s.cta_url);
  add('Internal links', s.internal_links);
  add('Product focus', s.product_focus);
  add('Compliance', s.compliance);
  add('CMS', s.cms);
  add('Publish URL', s.publish_url);
  if (s.surfaces && s.surfaces.length) bits.push(`Surfaces: ${s.surfaces.join(', ')}`);
  return bits.join(' · ');
}

function briefRows(p) {
  return [
    ['Field', 'Value'],
    ['Brand', p.brand || ''],
    ['Brand URL', p.url || ''],
    ['Brand Category', p.category || ''],
    ['Competitors', arr(p.competitors)],
    ['Geography', p.geography || ''],
    ['Audience segments', p.audience || ''],
    ['Content type', contentTypeName(p.content_type)],
    ['Narrative / topic', p.narrative || ''],
    ['Primary keyword(s)', p.primary_keywords || ''],
    ['Secondary keywords', p.secondary_keywords || ''],
    ['Long-tail keywords', p.longtail_keywords || ''],
    ['Word count per piece', p.word_count || ''],
    ['Number of pieces', p.content_outputs || ''],
    ['Existing content to rewrite', p.source_url || (p.source_content ? '(pasted into the brief)' : '')],
    ['Commercial objective', p.objective || ''],
    ['Period', p.period || ''],
    ['Content specification', specText(p.spec)],
    ['SEO / analytics accounts', kvMap(p.seo_accounts)],
    ['Output Format', (p.output_format || '').toUpperCase()]
  ];
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(p, runs) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${p.brand} — Content Pack` });
  const sub = [p.category, p.period, p.geography].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  if (p.objective) blocks.push({ type: 'p', text: `Objective: ${p.objective}` });

  // Brief recap (starts its own slide in pptx).
  blocks.push({ type: 'h1', text: 'SEO Brief' });
  blocks.push({ type: 'table', rows: briefRows(p).filter(r => r[1] && r[1] !== '—') });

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

// Excel: one "Brief" sheet + one sheet per agent (sections stacked as rows).
function sanitizeSheet(name, used) {
  let n = String(name).replace(/[:\\/?*[\]]/g, ' ').slice(0, 28).trim() || 'Sheet';
  const base = n; let i = 2;
  while (used.has(n.toLowerCase())) { n = `${base.slice(0, 25)} ${i++}`; }
  used.add(n.toLowerCase());
  return n;
}
function buildSheets(p, runs) {
  const used = new Set();
  const sheets = [[sanitizeSheet('Brief', used), briefRows(p)]];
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

function safeName(s) { return String(s || 'brand').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'brand'; }

// Build the deliverable → { buffer, mime, filename }.
function buildReport(p, runs, format, dateStr) {
  const fmt = ['pptx', 'docx', 'xlsx', 'pdf'].includes(format) ? format : 'docx';
  const title = `${p.brand} Content Pack`;
  const blocks = buildBlocks(p, runs);
  const sheets = buildSheets(p, runs);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  // Named for what it is, and for which workflow produced it — a folder of
  // "Brand_Content_Pack" files is unusable once a brand has a blog, a product
  // page and a cluster set in it.
  const filename = `${safeName(p.brand)}_${safeName(contentTypeName(p.content_type))}_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt };
}

module.exports = { buildReport, buildBlocks, buildSheets };
