// Every part of the report in every format: .pdf, .docx, .xlsx — for one agent
// or the whole audit, and for Builder outputs.
//
//   pdf   an HTML report printed by headless Chrome (screenshots, tables and
//         Mermaid diagrams laid out properly); falls back to the plain-text PDF
//         writer if Chrome is unavailable.
//   docx  headings, prose, finding tables, action checklists, code blocks.
//   xlsx  one sheet per table — every measured row (every image, every link,
//         every spelling flag), plus findings and actions — for filtering.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { docx } = require('../exporters/docx');
const { xlsx } = require('../exporters/xlsx');
const { pdf: textPdf } = require('../exporters/pdf');
const { byKey } = require('./agents');
const probe = require('./probe');

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SEV = { critical: '#d64545', high: '#e07b26', medium: '#c9a227', low: '#5b8def' };

// ---------------------------------------------------------------- blocks --
function agentBlocks(r, client) {
  const d = r.data || {}, a = byKey(r.agent) || { name: r.agent, n: '' };
  const B = [];
  B.push({ type: 'h1', text: `${a.n}. ${a.name}` });
  B.push({ type: 'p', text: `Score: ${r.score ?? 'n/a'}/100 — ${d.scoreNote || ''}`, bold: true });
  if (d.modelName) B.push({ type: 'p', text: `Analysed by ${d.modelName} (open-weight, via OpenRouter) from ${d.evidenceCount} measured facts.` });
  if (d.headline) B.push({ type: 'quote', text: d.headline });
  if (d.summary) B.push({ type: 'p', text: d.summary });
  if (d.score_commentary) { B.push({ type: 'h3', text: 'Why this score' }); B.push({ type: 'p', text: d.score_commentary }); }
  if (d.google_view) { B.push({ type: 'h3', text: "Google's view" }); B.push({ type: 'p', text: d.google_view }); }
  if (d.user_view) { B.push({ type: 'h3', text: "The user's view" }); B.push({ type: 'p', text: d.user_view }); }
  if ((d.strengths || []).length) { B.push({ type: 'h3', text: 'Strengths' }); d.strengths.forEach(s => B.push({ type: 'li', text: s })); }
  if ((d.findings || []).length) {
    B.push({ type: 'h2', text: `Findings (${d.findings.length})` });
    for (const f of d.findings) {
      B.push({ type: 'h4', text: `[${f.severity.toUpperCase()}] ${f.id} — ${f.title}` });
      if ((f.pages || []).length) B.push({ type: 'p', text: `Pages: ${f.pages.join(', ')}` });
      if (f.element) B.push({ type: 'p', text: `Element: ${f.element}` });
      if (f.detail) B.push({ type: 'p', text: f.detail });
      if (f.google_impact) B.push({ type: 'li', text: `Google: ${f.google_impact}` });
      if (f.user_impact) B.push({ type: 'li', text: `User: ${f.user_impact}` });
      if (f.fix) B.push({ type: 'li', text: `Fix: ${f.fix}` });
      B.push({ type: 'p', text: `Effort ${f.effort || '?'} · evidence ${(f.evidence_refs || []).join(', ')}` });
    }
  }
  const cc = d.competitor_comparison;
  if (cc && Array.isArray(cc.rows) && cc.rows.length) {
    B.push({ type: 'h2', text: 'Competitor comparison' });
    B.push({ type: 'table', rows: [cc.columns || [], ...cc.rows].map(r => r.map(String)) });
    if (cc.verdict) B.push({ type: 'p', text: cc.verdict });
  }
  if ((d.action_items || []).length) {
    B.push({ type: 'h2', text: 'Developer action items' });
    B.push({ type: 'table', rows: [['#', 'Task', 'Owner', 'Acceptance criteria', 'Builder'], ...d.action_items.map(x => [x.priority, x.task, x.owner || '', x.acceptance_criteria || '', x.builder_ready ? 'yes' : ''])].map(r => r.map(String)) });
  }
  const ex = d.extras || {};
  if (Array.isArray(ex.corrections) && ex.corrections.length) {
    B.push({ type: 'h2', text: 'Corrections' });
    B.push({ type: 'table', rows: [['Original', 'Corrected', 'Where', 'Rule / reference'], ...ex.corrections.map(c => [c.original, c.corrected, `${c.page || ''} ${c.source || ''}`.trim(), c.rule || c.reference || ''])].map(r => r.map(String)) });
  }
  if (Array.isArray(ex.section_scores) && ex.section_scores.length) {
    B.push({ type: 'h2', text: 'Section scores (0–10 per criterion)' });
    B.push({ type: 'table', rows: [['Section', 'Site', 'Clarity', 'Relevance', 'Hierarchy', 'Persuasion', 'CTA', 'Total /50'], ...ex.section_scores.map(s => [s.section_type, s.site, s.clarity, s.relevance, s.hierarchy, s.persuasion, s.cta, s.total])].map(r => r.map(String)) });
  }
  if (Array.isArray(ex.journeys) && ex.journeys.length) {
    B.push({ type: 'h2', text: 'User journeys' });
    B.push({ type: 'table', rows: [['Intent', 'As-is path', 'Clicks', 'To-be path', 'Clicks'], ...ex.journeys.map(j => [j.intent, j.as_is_path, j.clicks_as_is, j.to_be_path, j.clicks_to_be])].map(r => r.map(String)) });
  }
  if (d.diagrams) {
    if (d.diagrams.as_is_mermaid) { B.push({ type: 'h2', text: 'Diagram — as is (Mermaid source; paste into mermaid.live to render)' }); B.push({ type: 'code', text: d.diagrams.as_is_mermaid }); }
    if (d.diagrams.to_be_mermaid) { B.push({ type: 'h2', text: 'Diagram — proposed' }); B.push({ type: 'code', text: d.diagrams.to_be_mermaid }); }
    if (d.diagrams.explanation) B.push({ type: 'p', text: d.diagrams.explanation });
  }
  for (const [k, v] of Object.entries(ex)) {
    if (['corrections', 'section_scores', 'journeys'].includes(k)) continue;
    if (typeof v === 'string' && v) { B.push({ type: 'h3', text: k.replace(/_/g, ' ') }); B.push({ type: 'p', text: v }); }
  }
  if ((d.data_gaps || []).length) { B.push({ type: 'h3', text: 'Data gaps' }); d.data_gaps.forEach(g => B.push({ type: 'li', text: g })); }
  if ((d.unverified || []).length) { B.push({ type: 'h3', text: `Set aside as unverified (${d.unverified.length})` }); d.unverified.slice(0, 20).forEach(u => B.push({ type: 'li', text: `${u.title || u.original || ''} — ${u.reason}` })); }
  return B;
}

function auditBlocks(audit, client, rs) {
  const B = [{ type: 'title', text: `WebTester+ — ${client.brand}` },
    { type: 'p', text: `${client.url} · ${client.category || ''} · audit #${audit.id} · ${String(audit.started_at).slice(0, 16)}` },
    { type: 'p', text: `Competitors: ${(client.competitors || []).join(', ') || 'none'}` }];
  const s = audit.summary || {};
  B.push({ type: 'h1', text: 'Scorecard' });
  B.push({ type: 'p', text: `Overall ${s.overall ?? 'n/a'}/100 · findings: ${(s.findings || {}).critical || 0} critical, ${(s.findings || {}).high || 0} high, ${(s.findings || {}).medium || 0} medium, ${(s.findings || {}).low || 0} low · ${s.actions || 0} action items` });
  B.push({ type: 'table', rows: [['Area', 'Score', 'Headline'], ...rs.filter(r => r.status === 'done').sort((a, b) => (byKey(a.agent).n - byKey(b.agent).n)).map(r => [byKey(r.agent).name, r.score ?? 'n/a', (r.data || {}).headline || ''])].map(r => r.map(String)) });
  for (const r of rs.filter(r => r.status === 'done').sort((a, b) => byKey(a.agent).n - byKey(b.agent).n)) B.push(...agentBlocks(r, client));
  return B;
}

// ---------------------------------------------------------------- sheets --
function sheetName(n, used) {
  let s = String(n).replace(/[\[\]:*?/\\]/g, ' ').slice(0, 28).trim() || 'Sheet';
  let k = s, i = 2;
  while (used.has(k.toLowerCase())) k = `${s.slice(0, 25)} ${i++}`;
  used.add(k.toLowerCase());
  return k;
}
function agentSheets(r, used = new Set()) {
  const d = r.data || {}, a = byKey(r.agent) || { short: r.agent };
  const sheets = [];
  sheets.push([sheetName(`${a.short} findings`, used), [['ID', 'Severity', 'Title', 'Pages', 'Element', 'Detail', 'Google impact', 'User impact', 'Fix', 'Effort', 'Evidence'],
    ...(d.findings || []).map(f => [f.id, f.severity, f.title, (f.pages || []).join(' '), f.element || '', f.detail || '', f.google_impact || '', f.user_impact || '', f.fix || '', f.effort || '', (f.evidence_refs || []).join(' ')])]]);
  sheets.push([sheetName(`${a.short} actions`, used), [['#', 'Task', 'Owner', 'Findings', 'Acceptance criteria', 'Builder-ready'],
    ...(d.action_items || []).map(x => [x.priority, x.task, x.owner || '', (x.finding_ids || []).join(' '), x.acceptance_criteria || '', x.builder_ready ? 'yes' : ''])]]);
  const cc = d.competitor_comparison;
  if (cc && Array.isArray(cc.rows) && cc.rows.length) sheets.push([sheetName(`${a.short} vs comps`, used), [cc.columns || [], ...cc.rows]]);
  const ex = d.extras || {};
  if (Array.isArray(ex.corrections) && ex.corrections.length) sheets.push([sheetName(`${a.short} corrections`, used), [['Original', 'Corrected', 'Page', 'Source', 'Rule/reference'], ...ex.corrections.map(c => [c.original, c.corrected, c.page || '', c.source || '', c.rule || c.reference || ''])]]);
  if (Array.isArray(ex.section_scores) && ex.section_scores.length) sheets.push([sheetName('Section scores', used), [['Section', 'Site', 'Heading', 'Clarity', 'Relevance', 'Hierarchy', 'Persuasion', 'CTA', 'Total', 'Note'], ...ex.section_scores.map(s => [s.section_type, s.site, s.heading || '', s.clarity, s.relevance, s.hierarchy, s.persuasion, s.cta, s.total, s.note || ''])]]);
  for (const t of d.tables || []) if ((t.rows || []).length) sheets.push([sheetName(t.name, used), [t.columns, ...t.rows.slice(0, 20000)]]);
  sheets.push([sheetName(`${a.short} evidence`, used), [['ID', 'Page', 'Fact'], ...(d.facts || []).map(f => [f.id, f.page, f.text])]]);
  return sheets;
}
function auditSheets(audit, client, rs) {
  const used = new Set(['scorecard']);
  const done = rs.filter(r => r.status === 'done').sort((a, b) => byKey(a.agent).n - byKey(b.agent).n);
  const sheets = [['Scorecard', [['Area', 'Score', 'Findings', 'Critical', 'High', 'Model', 'Cost USD', 'Headline'],
    ...done.map(r => { const f = (r.data || {}).findings || []; return [byKey(r.agent).name, r.score ?? '', f.length, f.filter(x => x.severity === 'critical').length, f.filter(x => x.severity === 'high').length, (r.data || {}).modelName || '', r.cost || 0, (r.data || {}).headline || '']; })]]];
  used.add('all actions');
  sheets.push(['All actions', [['Area', '#', 'Task', 'Owner', 'Acceptance criteria'], ...done.flatMap(r => ((r.data || {}).action_items || []).map(x => [byKey(r.agent).short, x.priority, x.task, x.owner || '', x.acceptance_criteria || '']))]]);
  for (const r of done) sheets.push(...agentSheets(r, used));
  return sheets;
}

// ------------------------------------------------------------------ html --
// Screenshots load from disk when Chrome prints the PDF, and over HTTP when the
// report is opened in a browser (the /report.html print view).
let SHOT_BASE = null;
function shotUrl(auditId, f) { if (!f) return ''; return SHOT_BASE !== null ? `${SHOT_BASE}/api/audits/${auditId}/file/${f}` : `file://${path.join(require('../db').DATA_DIR, 'audits', String(auditId), f)}`; }
const when = s => { try { return new Date(String(s).replace(' ', 'T') + (/[Z+]/.test(String(s)) ? '' : 'Z')).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return s; } };
function agentHTML(r, auditId) {
  const d = r.data || {}, a = byKey(r.agent) || { name: r.agent, n: '' };
  const table = (cols, rows) => `<table><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(rw => `<tr>${rw.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  let h = `<section class="agent"><div class="ahead"><div class="num">${a.n}</div><div><h1>${esc(a.name)}</h1><div class="meta">${d.modelName ? `Analysed by ${esc(d.modelName)} · ` : ''}${d.evidenceCount || 0} measured facts</div></div><div class="score s${Math.floor((r.score ?? 0) / 25)}">${r.score ?? '—'}</div></div>`;
  h += `<p class="note">${esc(d.scoreNote || '')}</p>`;
  if (d.headline) h += `<blockquote>${esc(d.headline)}</blockquote>`;
  if (d.summary) h += `<p>${esc(d.summary)}</p>`;
  if (d.google_view || d.user_view) h += `<div class="two"><div><h3>Google's view</h3><p>${esc(d.google_view)}</p></div><div><h3>The user's view</h3><p>${esc(d.user_view)}</p></div></div>`;
  if (d.diagrams && (d.diagrams.as_is_mermaid || d.diagrams.to_be_mermaid)) {
    h += `<h2>Architecture diagrams</h2><div class="two">`;
    if (d.diagrams.as_is_mermaid) h += `<div><h3>As is</h3><pre class="mermaid">${esc(d.diagrams.as_is_mermaid)}</pre></div>`;
    if (d.diagrams.to_be_mermaid) h += `<div><h3>Proposed</h3><pre class="mermaid">${esc(d.diagrams.to_be_mermaid)}</pre></div>`;
    h += `</div>${d.diagrams.explanation ? `<p>${esc(d.diagrams.explanation)}</p>` : ''}`;
  }
  if (d.shots && (d.shots.issues || []).length) h += `<h3>The elements behind the findings</h3><div class="shots">${d.shots.issues.map(z => `<figure><img src="${shotUrl(auditId, z.file)}"><figcaption>${esc(z.caption)}</figcaption></figure>`).join('')}</div>`;
  if (d.shots && d.shots.header) h += `<h3>Header</h3><img src="${shotUrl(auditId, d.shots.header)}"><h3>Footer</h3><img src="${shotUrl(auditId, d.shots.footer)}">`;
  if (d.shots && d.shots.brand) {
    const fig = (f, cap) => f ? `<figure><img src="${shotUrl(auditId, f)}"><figcaption>${esc(cap)}</figcaption></figure>` : '';
    h += `<h2>Home page sections — brand</h2><div class="shots">${d.shots.brand.map(z => fig(z.file, `${z.i + 1}. ${z.kind}`)).join('')}</div>`;
    for (const c of d.shots.competitors || []) h += `<h3>${esc(c.site)}</h3><div class="shots">${(c.sections || []).map(z => fig(z.file, `${z.i + 1}. ${z.kind}`)).join('')}</div>`;
  }
  if ((d.findings || []).length) {
    h += `<h2>Findings (${d.findings.length})</h2>`;
    for (const f of d.findings) h += `<div class="finding"><span class="sev" style="background:${SEV[f.severity]}">${f.severity}</span> <b>${esc(f.id)} — ${esc(f.title)}</b><div class="small">${esc((f.pages || []).join(', '))}${f.element ? ' · ' + esc(f.element) : ''}</div><p>${esc(f.detail)}</p>${f.fix ? `<p><b>Fix:</b> ${esc(f.fix)}</p>` : ''}<div class="small">Google: ${esc(f.google_impact || '—')} · User: ${esc(f.user_impact || '—')} · Effort ${esc(f.effort || '?')} · ${esc((f.evidence_refs || []).join(' '))}</div></div>`;
  }
  const cc = d.competitor_comparison;
  if (cc && Array.isArray(cc.rows) && cc.rows.length) h += `<h2>Competitor comparison</h2>${table(cc.columns || [], cc.rows)}<p>${esc(cc.verdict || '')}</p>`;
  const ex = d.extras || {};
  if (Array.isArray(ex.section_scores) && ex.section_scores.length) h += `<h2>Section scores</h2>${table(['Section', 'Site', 'Clarity', 'Relevance', 'Hierarchy', 'Persuasion', 'CTA', 'Total'], ex.section_scores.map(s => [s.section_type, s.site, s.clarity, s.relevance, s.hierarchy, s.persuasion, s.cta, s.total]))}`;
  if (Array.isArray(ex.corrections) && ex.corrections.length) h += `<h2>Corrections</h2>${table(['Original', 'Corrected', 'Where', 'Rule'], ex.corrections.map(c => [c.original, c.corrected, `${c.page || ''} ${c.source || ''}`, c.rule || c.reference || '']))}`;
  if ((d.action_items || []).length) h += `<h2>Developer action items</h2>${table(['#', 'Task', 'Owner', 'Acceptance criteria'], d.action_items.map(x => [x.priority, x.task, x.owner || '', x.acceptance_criteria || '']))}`;
  if (d.devices) {
    const cells = d.devices.cells.filter(c => c.pi === 0);
    h += `<h2>Home page on every device</h2><div class="shots" style="grid-template-columns:repeat(5,1fr)">${d.devices.devices.map(dv => { const c = cells.find(x => x.device === dv.id) || {};
      return c.shot ? `<figure><img src="${shotUrl(auditId, c.shot)}"><figcaption>${esc(dv.label)}${c.issues && c.issues !== 'OK' ? ' — ' + esc(c.issues.slice(0, 80)) : ' — OK'}</figcaption></figure>` : ''; }).join('')}</div>`;
  }
  for (const t of (d.tables || []).slice(0, 3)) if ((t.rows || []).length) h += `<h2>${esc(t.name)}</h2>${table(t.columns, t.rows.slice(0, 60))}${t.rows.length > 60 ? `<p class="small">${t.rows.length - 60} more rows in the .xlsx export</p>` : ''}`;
  if ((d.data_gaps || []).length) h += `<h3>Data gaps</h3><ul>${d.data_gaps.map(g => `<li>${esc(g)}</li>`).join('')}</ul>`;
  return h + '</section>';
}
function html(title, bodyHtml) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  @page{size:A4;margin:14mm 12mm}body{font:10.5pt/1.5 -apple-system,Helvetica,Arial,sans-serif;color:#1c2333;margin:0}
  h1{font-size:19pt;margin:0;color:#0b132b}h2{font-size:13pt;color:#0b132b;border-bottom:1px solid #e2e6f0;padding-bottom:3px;margin-top:18px}h3{font-size:11pt;margin:10px 0 4px}
  .cover{padding:40px 0 10px;border-bottom:3px solid #5b7cfa;margin-bottom:12px}.cover h1{font-size:26pt}.agent{page-break-before:always}.cover+.agent{page-break-before:auto}
  .ahead{display:flex;gap:12px;align-items:center}.num{width:34px;height:34px;border-radius:9px;background:#0b132b;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800}
  .meta,.small,.note{color:#6b7488;font-size:8.5pt}.score{margin-left:auto;font-size:22pt;font-weight:800;border-radius:12px;padding:4px 14px;color:#fff}
  .s0{background:#d64545}.s1{background:#e07b26}.s2{background:#c9a227}.s3,.s4{background:#22a06b}
  blockquote{margin:10px 0;padding:8px 12px;border-left:4px solid #5b7cfa;background:#f4f6fb;font-weight:600}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:14px}.finding{border:1px solid #e2e6f0;border-radius:8px;padding:8px 10px;margin:7px 0;page-break-inside:avoid}
  .sev{color:#fff;border-radius:5px;padding:1px 6px;font-size:8pt;text-transform:uppercase;font-weight:700}
  table{border-collapse:collapse;width:100%;font-size:8.5pt;margin:6px 0}th{background:#0b132b;color:#fff;text-align:left}th,td{border:1px solid #dfe3ee;padding:3px 5px;vertical-align:top;word-break:break-word}
  img{max-width:100%;border:1px solid #e2e6f0;border-radius:6px}pre.mermaid{background:#fff;font-size:8pt}
  .shots{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.shots figure{margin:0;page-break-inside:avoid}.shots figcaption{font-size:8pt;color:#6b7488}
  @media screen{body{max-width:1000px;margin:24px auto;padding:0 22px;background:#fff}}
  </style><script src="https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"></script></head><body>${bodyHtml}
  <script>try{mermaid.initialize({startOnLoad:false,securityLevel:'loose',theme:'neutral'});mermaid.run().then(()=>window.__reportReady=true,()=>window.__reportReady=true);}catch(e){window.__reportReady=true}setTimeout(()=>window.__reportReady=true,15000)</script></body></html>`;
}

function chromePdf(htmlText) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-pdf-'));
    const src = path.join(dir, 'report.html'), dst = path.join(dir, 'report.pdf');
    fs.writeFileSync(src, htmlText);
    const p = spawn(probe.python(), [path.join(__dirname, '..', 'probe', 'render_pdf.py'), src, dst], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); }, 120000);
    p.on('close', code => {
      clearTimeout(t);
      try { if (code === 0 && fs.existsSync(dst)) { const b = fs.readFileSync(dst); fs.rmSync(dir, { recursive: true, force: true }); return resolve(b); } } catch { /* fall through */ }
      fs.rmSync(dir, { recursive: true, force: true });
      reject(new Error(err.split('\n').filter(Boolean).slice(-2).join(' ') || `render_pdf exited ${code}`));
    });
  });
}

const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

function buildReportHTML({ audit, client, results, agent }) {
  const rs = agent && agent !== 'all' ? results.filter(r => r.agent === agent) : results;
  const title = agent && agent !== 'all' ? `${client.brand} — ${byKey(agent).name}` : `${client.brand} — WebTester+ audit #${audit.id}`;
  const done = rs.filter(r => r.status === 'done').sort((a, b) => byKey(a.agent).n - byKey(b.agent).n);
  const s = audit.summary || {};
  const cover = `<div class="cover"><div class="small">WebTester+ website audit</div><h1>${esc(client.brand)}</h1><p>${esc(client.url)} · ${esc(client.category || '')} · audit #${audit.id} · ${esc(when(audit.started_at))}</p>
      <p>Competitors: ${esc((client.competitors || []).join(', ') || 'none')}</p>${agent && agent !== 'all' ? '' : `<h2>Scorecard — overall ${s.overall ?? 'n/a'}/100</h2><table><thead><tr><th>Area</th><th>Score</th><th>Headline</th></tr></thead><tbody>${done.map(r => `<tr><td>${esc(byKey(r.agent).name)}</td><td>${r.score ?? '—'}</td><td>${esc((r.data || {}).headline || '')}</td></tr>`).join('')}</tbody></table>`}</div>`;
  return html(title, cover + done.map(r => agentHTML(r, audit.id)).join(''));
}

function reportHTML({ audit, client, results, agent }, base) {
  SHOT_BASE = typeof base === 'string' ? base : null;
  try { return buildReportHTML({ audit, client, results, agent }); } finally { SHOT_BASE = null; }
}

async function exportAudit(format, { audit, client, results, agent }) {
  const rs = agent && agent !== 'all' ? results.filter(r => r.agent === agent) : results;
  const title = agent && agent !== 'all' ? `${client.brand} — ${byKey(agent).name}` : `${client.brand} — WebTester+ audit #${audit.id}`;
  if (format === 'xlsx') {
    const sheets = agent && agent !== 'all' ? agentSheets(rs[0]) : auditSheets(audit, client, rs);
    return { buffer: xlsx(sheets), mime: MIME.xlsx };
  }
  if (format === 'docx') {
    const blocks = agent && agent !== 'all' ? [{ type: 'title', text: title }, { type: 'p', text: `${client.url} · audit #${audit.id}` }, ...agentBlocks(rs[0], client)] : auditBlocks(audit, client, rs);
    return { buffer: docx(blocks), mime: MIME.docx };
  }
  if (format === 'pdf') {
    const doc = buildReportHTML({ audit, client, results, agent });
    try { return { buffer: await chromePdf(doc), mime: MIME.pdf }; }
    catch (e) {
      const blocks = agent && agent !== 'all' ? [{ type: 'title', text: title }, ...agentBlocks(rs[0], client)] : auditBlocks(audit, client, rs);
      return { buffer: textPdf(blocks), mime: MIME.pdf, fallback: e.message };
    }
  }
  throw new Error(`Unknown format ${format}`);
}

function buildBlocks(b, client) {
  const o = b.output || {};
  const B = [{ type: 'title', text: `Builder — ${client ? client.brand : ''}` }, { type: 'p', text: `Request: ${b.request || ''}` }, { type: 'p', text: `Page: ${o.pageUrl || b.target_url || ''} · model ${o.modelName || b.model}` }];
  if (o.summary) B.push({ type: 'quote', text: o.summary });
  if (o.platform) B.push({ type: 'p', text: `Platform: ${o.platform}` });
  if ((o.assumptions || []).length) { B.push({ type: 'h2', text: 'Assumptions to confirm' }); o.assumptions.forEach(x => B.push({ type: 'li', text: x })); }
  (o.changes || []).forEach((c, i) => {
    const v = (o.validation || [])[i] || {};
    B.push({ type: 'h2', text: `Change ${i + 1}: ${c.file} (${c.position || c.action})` });
    B.push({ type: 'p', text: `Where: ${c.locate || ''}` });
    B.push({ type: 'p', text: `Checks: syntax ${v.syntax ? (v.syntax.ok ? 'PASS' : 'FAIL') + ' — ' + (v.syntax.level || '') + (v.syntax.error ? ': ' + v.syntax.error : '') : 'n/a'}; anchor ${v.anchor ? (v.anchor.found === true ? 'found' + (v.anchor.in ? ' in ' + v.anchor.in : '') : v.anchor.found === false ? 'NOT FOUND' : 'n/a') : 'n/a'}` });
    if (c.anchor) { B.push({ type: 'h4', text: 'Find this' }); B.push({ type: 'code', text: c.anchor }); }
    if (c.before) { B.push({ type: 'h4', text: 'Replace this' }); B.push({ type: 'code', text: c.before }); }
    B.push({ type: 'h4', text: 'With / add this' }); B.push({ type: 'code', text: c.after || '' });
    if (c.why) B.push({ type: 'p', text: c.why });
  });
  for (const [k, t] of [['integration_steps', 'How to integrate'], ['testing_steps', 'How to test'], ['rollback', 'Rollback'], ['risks', 'Risks']]) {
    if ((o[k] || []).length) { B.push({ type: 'h2', text: t }); o[k].forEach(x => B.push({ type: 'li', text: x })); }
  }
  return B;
}
async function exportBuild(format, b, client) {
  const blocks = buildBlocks(b, client);
  if (format === 'docx') return { buffer: docx(blocks), mime: MIME.docx };
  if (format === 'xlsx') {
    const o = b.output || {};
    return { buffer: xlsx([['Changes', [['#', 'File', 'Language', 'Position', 'Where', 'Anchor', 'Before', 'After', 'Why', 'Syntax', 'Anchor found'],
      ...(o.changes || []).map((c, i) => { const v = (o.validation || [])[i] || {}; return [i + 1, c.file, c.language, c.position, c.locate, c.anchor || '', c.before || '', c.after || '', c.why || '', v.syntax ? (v.syntax.ok ? 'PASS' : 'FAIL: ' + v.syntax.error) : '', v.anchor ? String(v.anchor.found) : '']; })]],
      ['Steps', [['Type', 'Step'], ...['integration_steps', 'testing_steps', 'rollback', 'risks'].flatMap(k => (o[k] || []).map(s => [k.replace('_', ' '), s]))]]]), mime: MIME.xlsx };
  }
  if (format === 'pdf') {
    const body = blocks.map(bk => bk.type === 'code' ? `<pre style="background:#f4f6fb;padding:8px;border-radius:6px;white-space:pre-wrap;font:8.5pt Menlo,monospace">${esc(bk.text)}</pre>`
      : bk.type === 'li' ? `<li>${esc(bk.text)}</li>` : bk.type === 'title' ? `<h1>${esc(bk.text)}</h1>` : /^h\d$/.test(bk.type) ? `<${bk.type === 'h4' ? 'h3' : 'h2'}>${esc(bk.text)}</${bk.type === 'h4' ? 'h3' : 'h2'}>` : bk.type === 'quote' ? `<blockquote>${esc(bk.text)}</blockquote>` : `<p>${esc(bk.text)}</p>`).join('');
    try { return { buffer: await chromePdf(html('Builder', body)), mime: MIME.pdf }; }
    catch { return { buffer: textPdf(blocks), mime: MIME.pdf }; }
  }
  throw new Error(`Unknown format ${format}`);
}

module.exports = { exportAudit, exportBuild, agentBlocks, reportHTML };
