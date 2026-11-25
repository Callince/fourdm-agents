// Report assembler — turns a project + all its agent runs into a single
// deliverable in the brief's Output Format. Uses the shared exporter block model
// ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?, rows?}); pptx starts a
// new slide on each h1, docx/pdf flow, xlsx uses per-agent sheets.
const { exportDocument } = require('../exporters');
const { AGENTS } = require('./pipeline');

const nameFor = key => (AGENTS.find(a => a.key === key) || {}).name || key;
const numFor = key => (AGENTS.find(a => a.key === key) || {}).n || '';

const arr = a => (a && a.length) ? a.join(', ') : '—';
function briefRows(p) {
  return [
    ['Field', 'Value'],
    ['Brand', p.brand || ''],
    ['Category', p.category || ''],
    ['URL', p.url || ''],
    ['Competitors', arr(p.competitors)],
    ['Platforms', arr(p.platforms)],
    ['Geography', p.geography || ''],
    ['Campaign Objective', p.objective || ''],
    ['Core Audience', p.core_audience || ''],
    ['Key Brand Message', p.key_brand_message || ''],
    ['Period', p.period || ''],
    ['Creative Reference Count', String(p.creative_ref_count ?? '')],
    ['Hashtag Count Per Item', p.hashtag_count || ''],
    ['Social Handles', p.social_handles && typeof p.social_handles === 'object'
      ? Object.entries(p.social_handles).map(([k, v]) => `${k}: ${v}`).join('; ') : ''],
    ['Output Format', (p.output_format || '').toUpperCase()]
  ];
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(p, runs) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${p.brand} — Social Media Strategy` });
  const sub = [p.category, p.period, p.geography].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  if (p.key_brand_message) blocks.push({ type: 'p', text: `Key message: ${p.key_brand_message}` });

  // Brief recap (starts its own slide in pptx).
  blocks.push({ type: 'h1', text: 'Strategy Brief' });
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
  let n = String(name).replace(/[:\\/?*\[\]]/g, ' ').slice(0, 28).trim() || 'Sheet';
  let base = n, i = 2;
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
        rows.push((s.table.columns || []).slice(0, 12));
        (s.table.rows || []).forEach(row => rows.push(row.slice(0, 12)));
      } else if (s.text) rows.push(['', s.text]);
    }
    sheets.push([sanitizeSheet(`${numFor(r.agent)} ${nameFor(r.agent)}`, used), rows]);
  }
  return sheets;
}

function safeName(s) { return String(s || 'brand').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'brand'; }

// Build the deliverable → { buffer, mime, filename }.
function buildReport(p, runs, format, dateStr) {
  const fmt = ['pptx', 'docx', 'xlsx', 'pdf'].includes(format) ? format : 'pptx';
  const title = `${p.brand} Social Media Strategy`;
  const blocks = buildBlocks(p, runs);
  const sheets = buildSheets(p, runs);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  const filename = `${safeName(p.brand)}_Social_Strategy_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt };
}

module.exports = { buildReport, buildBlocks, buildSheets };
