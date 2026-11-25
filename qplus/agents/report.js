// Report assembler — turns a brief plus all its agent runs into a single
// deliverable in the chosen output format. Uses the shared exporter block model
// ({type:'title'|'h1'|'h2'|'h3'|'li'|'p'|'table', text?, rows?}); pptx starts a
// new slide on each h1, docx/pdf flow, xlsx uses per-agent sheets.
const { exportDocument } = require('../exporters');
const { AGENTS } = require('./pipeline');

const agentOf = key => AGENTS.find(a => a.key === key) || {};
const nameFor = key => agentOf(key).name || key;
// The deliverable is numbered by the specification's own agent numbers (1–5),
// not by the pipeline's internal ordering, so the document matches the brief the
// client wrote.
const numFor = key => { const a = agentOf(key); return a.specN || a.badge || ''; };

// ---- verifier edit application ----------------------------------------------
// The verifier emits a machine-applyable `edits` array. Here we apply it to the
// EXPORTED document — deleting unverifiable claims and relabelling directional
// ones inline. Stored run data, the chain and the cache are untouched, so it is
// fully reversible (re-exporting rebuilds from raw runs).
const norm = s => String(s == null ? '' : s).toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim();

function collectEdits(runs) {
  const v = runs.find(r => r.agent === 'verify');
  const raw = v && v.data && Array.isArray(v.data.edits) ? v.data.edits : [];
  const edits = [];
  for (const e of raw) {
    const find = norm(e && e.find);
    if (find.length < 15) continue;   // specificity guard — short fragments over-match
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

const arr = a => (a && a.length) ? a.join(', ') : '';

function periodText(p) {
  const s = (p.period_start || '').trim(), e = (p.period_end || '').trim();
  if (!s && !e) return '';
  if (!s || !e) return `${s || '?'} → ${e || '?'}`;
  const days = Math.max(0, Math.round((new Date(e) - new Date(s)) / 86400000));
  return `${s} → ${e} (${days} days)`;
}

function presenceText(p) {
  const qref = require('./qref');
  const b = p.quora_presence && typeof p.quora_presence === 'object' ? p.quora_presence : {};
  const bits = [];
  if (b.own_space && b.own_space.name) bits.push(`runs ${qref.labelWithSize({ ...b.own_space, kind: 'space' })}`);
  const detail = b.community_detail || [];
  if (detail.length) {
    const sp = detail.filter(c => c.kind === 'space').length;
    bits.push(`${detail.length} relevant communities identified (${sp} Space${sp === 1 ? '' : 's'}, ${detail.length - sp} Topic${detail.length - sp === 1 ? '' : 's'})`);
  }
  if ((b.ranking_questions || []).length) bits.push(`${b.ranking_questions.length} Quora questions already ranking in Google`);
  return bits.join('; ');
}

function briefRows(p) {
  return [
    ['Field', 'Value'],
    ['Brand Name', p.brand || ''],
    ['Brand Category', p.category || ''],
    ['Brand URL', p.url || ''],
    ['Competitors', arr(p.competitors)],
    ['Period for strategy build-up', periodText(p)],
    ['Objective of the campaign', p.objective || ''],
    ['Budget for the in-organic push', p.inorganic_budget || ''],
    ['Geography', p.geography || ''],
    ['Quora presence', presenceText(p)],
    ['Output Format', (p.output_format || '').toUpperCase()]
  ];
}

// The communities the app verified for this brief — worth carrying into the
// deliverable, because it is the one table in the document whose figures were
// measured rather than reasoned.
function communityRows(p) {
  const qref = require('./qref');
  const b = p.quora_presence && typeof p.quora_presence === 'object' ? p.quora_presence : {};
  const rows = [['Community', 'Kind', 'Followers', 'URL', 'Note']];
  const seen = new Set();
  const push = (c, note) => {
    const r = qref.asRef(c);
    if (!r.name) return;
    const k = `${r.kind}:${r.name.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    rows.push([r.name, r.kind === 'space' ? 'Space' : 'Topic',
      r.followers == null ? 'not reported' : Number(r.followers).toLocaleString(),
      qref.urlFor(r), r.title || note || '']);
  };
  for (const c of (b.community_detail || []).slice(0, 20)) push(c);
  for (const c of (p.category_communities || b.category_communities || []).slice(0, 12)) push(c, 'category ground');
  return rows.length > 1 ? rows : null;
}

// runs: [{ agent, model, mode, summary, data }] in pipeline order (data parsed).
function buildBlocks(p, runs, edits = [], counters = { deleted: 0, directional: 0 }) {
  const blocks = [];
  blocks.push({ type: 'title', text: `${p.brand} — Quora Reach & Engagement Strategy` });
  const sub = [p.category, periodText(p), p.geography].filter(Boolean).join('  ·  ');
  if (sub) blocks.push({ type: 'p', text: sub });
  if (p.objective) blocks.push({ type: 'p', text: `Objective: ${p.objective}` });
  if (p.inorganic_budget) blocks.push({ type: 'p', text: `In-organic budget: ${p.inorganic_budget}` });

  const noteAt = blocks.length;   // the verification note is inserted here once counts are known

  blocks.push({ type: 'h1', text: 'The Brief' });
  blocks.push({ type: 'table', rows: briefRows(p).filter(r => r[1] && r[1] !== '—') });

  const comms = communityRows(p);
  if (comms) {
    blocks.push({ type: 'h3', text: 'Communities verified for this brief (measured, not modelled)' });
    blocks.push({ type: 'table', rows: comms });
  }

  for (const r of runs) {
    const d = r.data || {};
    // Apply verifier edits to every agent EXCEPT the verifier itself — its
    // ledger quotes claims verbatim, and editing it would corrupt the audit trail.
    const sections = (r.agent === 'verify') ? (d.sections || [])
      : (d.sections || []).map(s => applySection(s, edits, counters)).filter(Boolean);
    blocks.push({ type: 'h1', text: `${numFor(r.agent) ? `${numFor(r.agent)}. ` : ''}${nameFor(r.agent)}` });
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
    blocks.splice(noteAt, 0, { type: 'p', text: `✓ Verification applied by the Fact & Source Verifier: ${counters.directional} claim(s) relabelled “Directional”, ${counters.deleted} unverifiable claim(s) removed. Full adjudication in the Fact & Source Verifier section below.` });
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
  const comms = communityRows(p);
  if (comms) sheets.push([sanitizeSheet('Communities', used), comms]);
  const sink = { deleted: 0, directional: 0 };   // xlsx mirrors the doc; counts already reported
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

const safeName = s => String(s || 'brand').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'brand';

// Build the deliverable → { buffer, mime, filename, fmt }.
function buildReport(p, runs, format, dateStr) {
  const fmt = ['pptx', 'docx', 'xlsx', 'pdf'].includes(format) ? format : 'docx';
  const title = `${p.brand} Quora Strategy`;
  const edits = collectEdits(runs);
  const blocks = buildBlocks(p, runs, edits);
  const sheets = buildSheets(p, runs, edits);
  const { buffer, mime } = exportDocument(fmt, { blocks, sheets, title });
  const filename = `${safeName(p.brand)}_Quora_Strategy_${dateStr}.${fmt}`;
  return { buffer, mime, filename, fmt };
}

module.exports = { buildReport, buildBlocks, buildSheets, collectEdits, applySection };
