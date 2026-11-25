// Report assembler — turns a project + all its agent runs into a single
// deliverable in the brief's Output Format. Uses the shared exporter block model
// ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?, rows?}); pptx starts a
// new slide on each h1, docx/pdf flow, xlsx uses per-agent sheets.
const { exportDocument } = require('../exporters');
const { AGENTS } = require('./pipeline');

const nameFor = key => (AGENTS.find(a => a.key === key) || {}).name || key;
const numFor = key => (AGENTS.find(a => a.key === key) || {}).n || '';

// ---- verifier edit application ----------------------------------------------
// Agent 13 (Fact & Source Verifier) emits a machine-applyable `edits` array. Here
// we apply it to the EXPORTED document only — deleting unverifiable claims and
// relabelling directional ones inline. Stored run data, the chain, the cache and
// the on-screen outputs are untouched, so it is fully reversible (re-export
// rebuilds from raw runs).
const norm = s => String(s == null ? '' : s).toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim();

function collectEdits(runs) {
  const v = runs.find(r => r.agent === 'verify');
  const raw = v && v.data && Array.isArray(v.data.edits) ? v.data.edits : [];
  const edits = [];
  for (const e of raw) {
    const find = norm(e && e.find);
    if (find.length < 15) continue; // specificity guard — short fragments over-match
    const action = /del/i.test((e && e.action) || '') ? 'delete'
      : /direction/i.test((e && e.action) || '') ? 'directional' : null;
    if (!action) continue;
    edits.push({ find, action, replacement: String((e && e.replacement) || '').trim() });
  }
  return edits;
}

function applyToText(str, edits, counters) {
  if (!edits.length || !str) return str;
  const sentences = String(str).split(/(?<=[.!?])\s+/);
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
  if (s.text) {
    const t = applyToText(s.text, edits, counters);
    return t ? { ...s, text: t } : null;
  }
  if (s.table) {
    const rows = (s.table.rows || []).map(row => (row || []).map(c => applyToText(c, edits, counters)));
    return { ...s, table: { columns: s.table.columns || [], rows } };
  }
  return s;
}

const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join('; ') : '';

// The Planning Requirement tick-boxes flattened for the brief recap.
function planningText(pl) {
  const p = pl && typeof pl === 'object' ? pl : {};
  const bits = [];
  if (p.search && p.search.length) bits.push(`Search: ${p.search.join(', ')}`);
  if (p.display) bits.push('Display');
  if (p.meta && p.meta.length) bits.push(`Meta: ${p.meta.join(', ')}`);
  if (p.dsp) bits.push('DSP');
  if (p.marketplace) bits.push(`Marketplace: ${p.marketplace}`);
  if (p.quickcom) bits.push(`Quick-commerce: ${p.quickcom}`);
  if (p.other_platforms) bits.push(`Other: ${p.other_platforms}`);
  return bits.join(' · ');
}

function briefRows(p) {
  return [
    ['Field', 'Value'],
    ['Brand', p.brand || ''],
    ['Category', p.category || ''],
    ['URL', p.url || ''],
    ['Competitors', arr(p.competitors)],
    ['Platforms', arr(p.platforms)],
    ['Geography', p.geography || ''],
    ['Campaign Level Objective', p.objective || ''],
    ['Core Audience', p.core_audience || ''],
    ['Planning Requirement', planningText(p.planning)],
    ['Key Brand Message', p.key_brand_message || ''],
    ['Period', p.period || ''],
    ['Influencer Marketing brief', p.influencer_brief || ''],
    ['Working budget', p.budget || ''],
    ['Social handles', kvMap(p.social_handles)],
    ['Ad / analytics accounts', kvMap(p.ad_accounts)],
    ['Output Format', (p.output_format || '').toUpperCase()]
  ];
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(p, runs, edits = [], counters = { deleted: 0, directional: 0 }) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${p.brand} — Performance Marketing Strategy` });
  const sub = [p.category, p.period, p.geography].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  if (p.objective) blocks.push({ type: 'p', text: `Objective: ${p.objective}` });
  if (p.key_brand_message) blocks.push({ type: 'p', text: `Key message: ${p.key_brand_message}` });

  const noteAt = blocks.length; // verification note is inserted here once counts are known

  // Brief recap (starts its own slide in pptx).
  blocks.push({ type: 'h1', text: 'Performance Brief' });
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
      else if (s.table) blocks.push({ type: 'table', rows: [s.table.columns || [], ...(s.table.rows || [])] });
      else if (s.text) blocks.push({ type: 'p', text: s.text });
    }
  }

  if (counters.deleted || counters.directional) {
    blocks.splice(noteAt, 0, { type: 'p', text: `✓ Verification applied by the Fact & Source Verifier (Agent 13): ${counters.directional} claim(s) relabelled “Directional”, ${counters.deleted} unverifiable claim(s) removed. Full adjudication in the Fact & Source Verifier section below.` });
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
  const fmt = ['pptx', 'docx', 'xlsx', 'pdf'].includes(format) ? format : 'pptx';
  const title = `${p.brand} Performance Marketing Strategy`;
  const edits = collectEdits(runs);
  const blocks = buildBlocks(p, runs, edits);
  const sheets = buildSheets(p, runs, edits);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  const filename = `${safeName(p.brand)}_Performance_Strategy_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt };
}

module.exports = { buildReport, buildBlocks, buildSheets, collectEdits, applySection };
