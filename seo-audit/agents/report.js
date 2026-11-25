// Report assembler — turns a project + all its agent runs into a single
// deliverable in the brief's Output Format. Uses the shared exporter block model
// ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?, rows?}); pptx starts a
// new slide on each h1, docx/pdf flow, xlsx uses per-agent sheets.
const { exportDocument } = require('../exporters');
const shape = require('./shape');
const { AGENTS } = require('./pipeline');
const periods = require('./periods');

const nameFor = key => (AGENTS.find(a => a.key === key) || {}).name || key;
const numFor = key => (AGENTS.find(a => a.key === key) || {}).n || '';

// ---- verifier edit application ----------------------------------------------
// Agent 15 (Fact & Source Verifier) marks claims for delete/directional. We apply
// its edits to the EXPORTED document only — deleting unverifiable claims and
// relabelling directional ones inline. Stored run data, the chain, the cache and
// the on-screen outputs are untouched, so it is fully reversible (re-export
// rebuilds from raw runs). Edits are read from a top-level `edits` array if present
// (may be stripped by the adversarial-critique pass) OR from the verifier's
// machine-readable "VERIFIER EDITS" section table, which always survives.
const norm = s => String(s == null ? '' : s).toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim();

function rawEditsFrom(v) {
  if (!v || !v.data) return [];
  if (Array.isArray(v.data.edits) && v.data.edits.length) return v.data.edits;
  // Fallback: parse the machine-readable edits section table.
  for (const s of (v.data.sections || [])) {
    if (s.table && /edit/i.test(s.heading || '') && Array.isArray(s.table.rows)) {
      const cols = (s.table.columns || []).map(c => String(c).toLowerCase());
      const ai = cols.findIndex(c => /action/.test(c));
      const fi = cols.findIndex(c => /find/.test(c));
      const ri = cols.findIndex(c => /replace/.test(c));
      if (fi >= 0) return s.table.rows.map(row => ({
        action: row[ai >= 0 ? ai : 0], find: row[fi], replacement: row[ri >= 0 ? ri : (row.length - 1)]
      }));
    }
  }
  return [];
}

function collectEdits(runs) {
  const v = runs.find(r => r.agent === 'verify');
  const edits = [];
  for (const e of rawEditsFrom(v)) {
    const find = norm(e && e.find);
    if (find.length < 15) continue; // specificity guard — short fragments over-match
    const action = /del/i.test(String((e && e.action) || '')) ? 'delete'
      : /direction/i.test(String((e && e.action) || '')) ? 'directional' : null;
    if (!action) continue;
    edits.push({ find, action, replacement: String((e && e.replacement) || '').trim() });
  }
  return edits;
}

function applyToText(str, edits, counters) {
  if (!edits.length || typeof str !== 'string' || !str) return str;
  const sentences = str.split(/(?<=[.!?])\s+/);
  const kept = [];
  for (const sent of sentences) {
    const ns = norm(sent);
    if (!ns) { kept.push(sent); continue; }
    let hit = null;
    for (const e of edits) {
      if (ns.includes(e.find) || (e.find.length > 40 && ns.length > 15 && e.find.includes(ns))) { hit = e; break; }
    }
    if (!hit) { kept.push(sent); continue; }
    if (hit.action === 'delete') { counters.deleted++; continue; }
    counters.directional++;
    kept.push(hit.replacement || `Directional: ${sent}`);
  }
  return kept.join(' ').trim();
}

function applySection(s, edits, counters) {
  if (!edits.length) return s;
  if (s.bullets) {
    const bullets = s.bullets.map(b => applyToText(b, edits, counters)).filter(b => b && b.trim());
    return bullets.length ? { ...s, bullets } : null;
  }
  if (s.text !== undefined && s.text !== null) {
    const t = applyToText(s.text, edits, counters);
    return t ? { ...s, text: t } : null;
  }
  if (s.table && Array.isArray(s.table.rows)) {
    const rows = s.table.rows.map(row => (Array.isArray(row) ? row : [])
      .map(c => (typeof c === 'string' ? applyToText(c, edits, counters) : c)));
    return { ...s, table: { columns: s.table.columns || [], rows } };
  }
  return s;
}

const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join('; ') : '';

// The audits ticked on the brief, flattened for the recap.
const AUDIT_LABELS = require('./framework').AUDIT_LABELS;
const scopeText = sc => (Array.isArray(sc) ? sc : []).map(id => AUDIT_LABELS[id] || id).join(' · ');

// The audit window and the two comparison periods, in the client's language.
function windowText(p) {
  const w = periods.windowsFor(p);
  return w.audit ? w.audit.label : 'not specified';
}
function compareText(p) {
  const w = periods.windowsFor(p);
  return w.comparative ? `${w.previous.label} (previous) vs ${w.current.label} (current)` : '';
}
const AUDIT_TYPE_LABEL = {
  point_in_time: 'Point-in-time audit',
  comparative: 'Comparative audit (two periods)',
  both: 'Point-in-time audit and period-on-period comparison'
};

function briefRows(p) {
  return [
    ['Field', 'Value'],
    ['Brand', p.brand || ''],
    ['Brand URL', p.url || ''],
    ['Category', p.category || ''],
    ['Competitors', arr(p.competitors)],
    ['Market / geography', p.geography || ''],
    ['Audit type', AUDIT_TYPE_LABEL[p.audit_type] || p.audit_type || ''],
    ['Audit period', windowText(p)],
    ['Compared periods', compareText(p)],
    ['Audits performed', scopeText(p.audit_scope)],
    ['Notes', p.notes || ''],
    ['SEO / analytics accounts', kvMap(p.seo_accounts)],
    ['Output Format', (p.output_format || '').toUpperCase()]
  ];
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(p, runs, edits = [], counters = { deleted: 0, directional: 0 }) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${p.brand} — SEO Audit` });
  const sub = [p.category, windowText(p), p.geography].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  const cmp = compareText(p);
  if (cmp) blocks.push({ type: 'p', text: `Comparing ${cmp}` });

  const noteAt = blocks.length; // verification note inserted here once counts are known

  // Brief recap (starts its own slide in pptx).
  blocks.push({ type: 'h1', text: 'Audit Brief' });
  blocks.push({ type: 'table', rows: briefRows(p).filter(r => r[1] && r[1] !== '—') });

  for (const r of runs) {
    const d = r.data || {};
    // Apply verifier edits to every agent EXCEPT the verifier itself (its ledger
    // quotes claims verbatim — editing it would corrupt the audit trail).
    const sections = (r.agent === 'verify') ? (d.sections || [])
      : (d.sections || []).map(s => applySection(s, edits, counters)).filter(Boolean);
    blocks.push({ type: 'h1', text: `${numFor(r.agent)}. ${nameFor(r.agent)}` });
    if (r.model || r.mode) blocks.push({ type: 'p', text: `Model: ${r.model || '—'}${r.mode ? `  ·  ${r.mode} run` : ''}` });
    if (d.summary) blocks.push({ type: 'p', text: d.summary });
    for (const s of sections) {
      if (s.heading) blocks.push({ type: 'h3', text: s.heading });
      if (s.bullets) for (const b of s.bullets) blocks.push({ type: 'li', text: b });
      else if (s.table) { const t = shape.table(s.table); if (t) blocks.push({ type: 'table', rows: [t.columns, ...t.rows] }); }
      else if (s.text) blocks.push({ type: 'p', text: s.text });
    }
  }

  if (counters.deleted || counters.directional) {
    blocks.splice(noteAt, 0, { type: 'p', text: `✓ Verification applied by the Fact & Source Verifier (Agent 15): ${counters.directional} claim(s) relabelled “Directional”, ${counters.deleted} unverifiable claim(s) removed. Full adjudication in the Fact & Source Verifier section below.` });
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
function buildSheets(p, runs, edits = []) {
  const used = new Set();
  const sheets = [[sanitizeSheet('Brief', used), briefRows(p)]];
  const sink = { deleted: 0, directional: 0 }; // xlsx mirrors the doc; counts already reported in buildBlocks
  for (const r of runs) {
    const d = r.data || {};
    const sections = (r.agent === 'verify') ? (d.sections || [])
      : (d.sections || []).map(s => applySection(s, edits, sink)).filter(Boolean);
    const rows = [];
    if (d.summary) rows.push(['Summary', d.summary]);
    for (const s of sections) {
      rows.push([]);
      rows.push([s.heading || '', '']);
      if (s.bullets) s.bullets.forEach(b => rows.push(['', b]));
      else if (s.table) {
        rows.push((s.table.columns || []).slice(0, 16));
        (shape.table(s.table) || { rows: [] }).rows.forEach(row => rows.push(row.slice(0, 16)));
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
  const title = `${p.brand} SEO Audit`;
  const edits = collectEdits(runs);
  const blocks = buildBlocks(p, runs, edits);
  const sheets = buildSheets(p, runs, edits);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  const filename = `${safeName(p.brand)}_SEO_Audit_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt };
}

module.exports = { buildReport, buildBlocks, buildSheets, collectEdits, applySection };
