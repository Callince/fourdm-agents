// The deliverable.
//
// Step 6 of the brief is "an implementation document along with the necessary
// code-level details". That document is built here, in four forms from one
// block model: an HTML report you can read in the browser and print, a .docx
// for the client, a .xlsx of every measurement and option, and a .pdf.
//
// A run's report is not a summary of the agents' JSON — it is the JSON laid out
// the way a studio presents work: what we measured, what the best in the
// category do, the options, the recommendation, and then, for anything that has
// been taken to a deep dive, the code.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { docx } = require('../exporters/docx');
const { xlsx } = require('../exporters/xlsx');
const { pdf: textPdf } = require('../exporters/pdf');
const { byKey, ASPECT_KEYS } = require('./agents');
const tokens = require('./tokens');
const probe = require('./probe');

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SEV = { critical: '#d64545', high: '#e07b26', medium: '#c9a227', low: '#5b8def' };
const when = s => { try { return new Date(String(s).replace(' ', 'T') + (/[Z+]/.test(String(s)) ? '' : 'Z')).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return s; } };
const arr = x => Array.isArray(x) ? x : [];
const txt = v => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);

/* A spec is a different shape per aspect, so it is rendered generically but
   readably: objects become sub-headings, arrays of objects become tables. */
function specBlocks(spec, depth = 0) {
  const out = [];
  if (!spec || typeof spec !== 'object') return out;
  for (const [k, v] of Object.entries(spec)) {
    const label = k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
    if (v == null || v === '') continue;
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
      const cols = [...new Set(v.flatMap(o => Object.keys(o || {})))].slice(0, 8);
      out.push({ type: depth ? 'h4' : 'h3', text: label });
      out.push({ type: 'table', rows: [cols.map(c => c.replace(/_/g, ' ')), ...v.slice(0, 40).map(o => cols.map(c => txt(o[c]).slice(0, 220)))] });
    } else if (Array.isArray(v)) {
      out.push({ type: depth ? 'h4' : 'h3', text: label });
      for (const item of v.slice(0, 30)) out.push({ type: 'li', text: txt(item).slice(0, 400) });
    } else if (typeof v === 'object') {
      out.push({ type: depth ? 'h4' : 'h3', text: label });
      out.push(...specBlocks(v, depth + 1));
    } else {
      out.push({ type: 'p', text: `${label}: ${txt(v).slice(0, 600)}` });
    }
  }
  return out;
}

function optionBlocks(o, aspectName, shot) {
  const b = [];
  b.push({ type: 'h2', text: `${o.ref} — ${o.name || 'Option'}` });
  if (o.one_liner) b.push({ type: 'quote', text: o.one_liner });
  // What it looks like, before what it is made of. A design option described
  // only in values is a specification, not a presentation.
  if (shot) b.push({ type: 'image', src: shot.dataUri, buffer: shot.buffer, width: shot.width || 1200,
    height: shot.height || 940, caption: `${o.ref} — ${o.name || ''}: this option applied to the site's own headings, copy and buttons.` });
  if (arr(o.mood).length) b.push({ type: 'p', text: `Mood: ${arr(o.mood).join(' · ')}${o.suits ? `   |   Suits: ${o.suits}` : ''}${o.effort ? `   |   Effort: ${o.effort}` : ''}` });
  if (o.why_it_fits_brand) b.push({ type: 'p', text: `Why it fits this brand: ${o.why_it_fits_brand}` });
  if (arr(o.inspiration).length) {
    b.push({ type: 'h3', text: 'Learned from' });
    b.push({ type: 'table', rows: [['Reference', 'Site', 'What we take', 'What we leave'],
      ...arr(o.inspiration).slice(0, 10).map(i => [i.ref || '', i.site || '', String(i.take || '').slice(0, 260), String(i.leave || '').slice(0, 200)])] });
  }
  b.push({ type: 'h3', text: 'Specification' });
  b.push(...specBlocks(o.spec));
  const tk = tokens.fromOption(o, o.__aspect || '');
  if (tk.length) {
    b.push({ type: 'h3', text: 'Design tokens' });
    b.push({ type: 'table', rows: [['Token', 'Value', 'Note'], ...tk.slice(0, 60).map(t => [t.name, t.value, String(t.note || '').slice(0, 120)])] });
  }
  for (const [key, lang] of [['css', 'CSS'], ['html', 'HTML'], ['js', 'JavaScript']]) {
    const code = (o.code || {})[key];
    if (code && String(code).trim().length > 4) {
      b.push({ type: 'h3', text: `${lang}` });
      b.push({ type: 'code', text: String(code).slice(0, 12000), lang: key });
    }
  }
  if (arr(o.minute_details).length) { b.push({ type: 'h3', text: 'The minute detail' }); for (const d of arr(o.minute_details).slice(0, 25)) b.push({ type: 'li', text: txt(d) }); }
  if (arr(o.alternatives).length) {
    b.push({ type: 'h3', text: 'Alternatives' });
    b.push({ type: 'table', rows: [['When', 'Use instead', 'Why'], ...arr(o.alternatives).slice(0, 12).map(a => [txt(a.when).slice(0, 160), txt(a.instead).slice(0, 260), txt(a.why).slice(0, 200)])] });
  }
  if (o.accessibility) { b.push({ type: 'h3', text: 'Accessibility' }); b.push({ type: 'p', text: txt(o.accessibility) }); }
  if (o.performance_cost) { b.push({ type: 'h3', text: 'Performance cost' }); b.push({ type: 'p', text: txt(o.performance_cost) }); }
  if (arr(o.risks).length) { b.push({ type: 'h3', text: 'Risks' }); for (const r of arr(o.risks).slice(0, 10)) b.push({ type: 'li', text: txt(r) }); }
  if (arr(o.acceptance_criteria).length) {
    b.push({ type: 'h3', text: 'Acceptance criteria' });
    for (const c of arr(o.acceptance_criteria).slice(0, 20)) b.push({ type: 'li', text: txt(c) });
  }
  if (arr(o.evidence_refs).length) b.push({ type: 'p', text: `Evidence: ${arr(o.evidence_refs).join(', ')}` });
  return b;
}

function agentBlocks(r, brand, shots) {
  const a = byKey(r.agent) || { name: r.agent };
  const d = r.data || {};
  const b = [{ type: 'h1', text: a.name }];
  if (r.score != null) b.push({ type: 'p', text: `Measured score: ${r.score}/100 — ${d.scoreNote || ''}` });
  if (d.headline) b.push({ type: 'quote', text: d.headline });
  if (d.current_state) { b.push({ type: 'h2', text: 'Where the site is today' }); b.push({ type: 'p', text: d.current_state }); }
  if (d.summary) { b.push({ type: 'h2', text: 'Summary' }); b.push({ type: 'p', text: d.summary }); }
  if (d.benchmark) { b.push({ type: 'h2', text: 'What the best in the category do' }); b.push({ type: 'p', text: d.benchmark }); }
  if (d.gap) { b.push({ type: 'h2', text: 'The gap' }); b.push({ type: 'p', text: d.gap }); }
  if (arr(d.strengths).length) { b.push({ type: 'h2', text: 'Already good' }); for (const s of d.strengths) b.push({ type: 'li', text: txt(s) }); }
  if (arr(d.scoreParts).length) {
    b.push({ type: 'h2', text: 'How the score was computed' });
    b.push({ type: 'table', rows: [['Criterion', 'Result', 'Weight', 'Measured'], ...d.scoreParts.map(p => [p.name, p.pct + '%', String(p.weight), String(p.detail || '')])] });
  }
  if (arr(d.options).length) {
    b.push({ type: 'h1', text: `${arr(d.options).length} design options` });
    if (d.recommendation) b.push({ type: 'p', text: `Recommended: ${d.recommendation.option} — ${d.recommendation.why || ''}${d.recommendation.runner_up ? ` (runner-up ${d.recommendation.runner_up}: ${d.recommendation.runner_up_wins_when || ''})` : ''}` });
    for (const o of d.options) b.push(...optionBlocks({ ...o, __aspect: r.agent }, a.name, (shots || {})[`${r.agent}:${o.ref}`]));
  }
  if (arr(d.unverified).length) {
    b.push({ type: 'h2', text: 'Not verified' });
    b.push({ type: 'p', text: 'These options were produced but could not be tied to a measurement of this site and a reference site, so they are not presented as recommendations.' });
    for (const u of d.unverified) b.push({ type: 'li', text: `${u.ref} ${u.name || ''} — ${u.reason}` });
  }
  if (arr(d.findings).length) {
    b.push({ type: 'h2', text: 'Findings' });
    b.push({ type: 'table', rows: [['#', 'Finding', 'Detail', 'So what', 'Evidence'],
      ...d.findings.map(f => [f.id, txt(f.title).slice(0, 120), txt(f.detail).slice(0, 320), txt(f.so_what).slice(0, 200), arr(f.evidence_refs).join(' ')])] });
  }
  // The support agents each carry their own shape.
  for (const [key, title] of [['brand_dna', 'Brand DNA'], ['guideline_mandates', 'Guideline mandates'],
    ['font_reality', 'Font reality'], ['constraints', 'Constraints'], ['reference_brief', 'Reference brief'],
    ['corpus_summary', 'Corpus'], ['patterns', 'Patterns in the corpus'], ['top_references', 'References to study'],
    ['wrong_lessons', 'Wrong lessons'], ['directions', 'Whole-site directions'], ['rollout', 'Rollout'],
    ['verdicts', 'Critic verdicts'], ['cross_cutting', 'Cross-cutting problems']]) {
    if (d[key] == null) continue;
    b.push({ type: 'h2', text: title });
    if (Array.isArray(d[key]) && d[key].length && typeof d[key][0] === 'object') {
      const cols = [...new Set(d[key].flatMap(o => Object.keys(o || {})))].slice(0, 7);
      b.push({ type: 'table', rows: [cols.map(c => c.replace(/_/g, ' ')), ...d[key].slice(0, 40).map(o => cols.map(c => txt(o[c]).slice(0, 240)))] });
    } else b.push(...specBlocks({ [key]: d[key] }));
  }
  if (d.opportunity) { b.push({ type: 'h2', text: 'The opportunity' }); b.push({ type: 'p', text: d.opportunity }); }
  if (d.biggest_implementation_risk) { b.push({ type: 'h2', text: 'Biggest implementation risk' }); b.push({ type: 'p', text: d.biggest_implementation_risk }); }
  if (arr(d.implementation_order).length) { b.push({ type: 'h2', text: 'Build in this order' }); for (const s of d.implementation_order) b.push({ type: 'li', text: txt(s) }); }
  if (arr(d.data_gaps).length) { b.push({ type: 'h2', text: 'What could not be measured' }); for (const s of d.data_gaps) b.push({ type: 'li', text: txt(s) }); }
  if (d.meta) b.push({ type: 'p', text: `Produced by ${d.meta.modelName} on ${d.meta.provider}${d.meta.images ? ` with ${d.meta.images} screenshots` : ''}, ${Math.round((d.meta.ms || 0) / 1000)}s.` });
  return b;
}

function diveBlocks(dive) {
  const d = dive.data || {};
  const b = [{ type: 'h1', text: `Implementation — ${dive.aspect || dive.agent} ${dive.ref || ''} ${dive.name || ''}`.trim() }];
  if (d.summary) b.push({ type: 'p', text: d.summary });
  if (d.stack_notes) { b.push({ type: 'h2', text: 'Built for this stack' }); b.push({ type: 'p', text: d.stack_notes }); }
  if ((d.tokens || {}).css) { b.push({ type: 'h2', text: 'Design tokens (CSS)' }); b.push({ type: 'code', text: String(d.tokens.css).slice(0, 12000), lang: 'css' }); }
  if ((d.tokens || {}).dtcg) { b.push({ type: 'h2', text: 'Design tokens (W3C DTCG JSON — importable into Figma)' }); b.push({ type: 'code', text: JSON.stringify(d.tokens.dtcg, null, 2).slice(0, 12000), lang: 'json' }); }
  for (const f of arr(d.files)) {
    b.push({ type: 'h2', text: f.path || 'file' });
    if (f.purpose) b.push({ type: 'p', text: f.purpose + (f.replaces ? ` — replaces ${f.replaces}` : '') });
    b.push({ type: 'code', text: String(f.content || '').slice(0, 30000), lang: f.language || 'css' });
  }
  for (const c of arr(d.components)) {
    b.push({ type: 'h2', text: `Component — ${c.name}` });
    if (c.usage) b.push({ type: 'p', text: c.usage });
    if (c.markup) b.push({ type: 'code', text: String(c.markup).slice(0, 8000), lang: 'html' });
    if (arr(c.props).length) b.push({ type: 'table', rows: [['Property', 'Does'], ...c.props.map(p => [p.name, p.does])] });
  }
  for (const [key, title, cols] of [
    ['responsive', 'Responsive behaviour', ['breakpoint', 'behaviour']],
    ['qa_checklist', 'QA checklist', ['check', 'how', 'pass_when']],
    ['alternatives', 'Alternatives', ['instead_of', 'use', 'when']]]) {
    if (!arr(d[key]).length) continue;
    b.push({ type: 'h2', text: title });
    b.push({ type: 'table', rows: [cols.map(c => c.replace(/_/g, ' ')), ...d[key].slice(0, 40).map(o => cols.map(c => txt(o[c]).slice(0, 240)))] });
  }
  if (d.accessibility) { b.push({ type: 'h2', text: 'Accessibility' }); b.push(...specBlocks(d.accessibility)); }
  if (d.migration) { b.push({ type: 'h2', text: 'Migration' }); b.push(...specBlocks(d.migration)); }
  if (d.performance_budget) { b.push({ type: 'h2', text: 'Performance budget' }); b.push(...specBlocks(d.performance_budget)); }
  if (arr(d.open_questions).length) { b.push({ type: 'h2', text: 'Open questions' }); for (const q of d.open_questions) b.push({ type: 'li', text: txt(q) }); }
  return b;
}

function runBlocks(run, brand, rows, dives = [], shots = {}) {
  const b = [{ type: 'title', text: `${brand.brand} — Aesthetic+ design study` }];
  b.push({ type: 'p', text: [brand.url || 'No website yet', brand.category, `study #${run.id}`, when(run.started_at)].filter(Boolean).join(' · ') });
  const s = run.summary || {};
  b.push({ type: 'p', text: `${s.options || 0} design options across ${(s.agents || {}).done || 0} agents. ${(s.refs || {}).catalogued || 0} reference sites catalogued, ${(s.refs || {}).measured || 0} measured. ${brand.url ? `${s.pages || 0} pages of the brand's own site measured.` : 'The brand has no website, so none was measured.'} ${Math.floor((s.seconds || 0) / 60)}m ${(s.seconds || 0) % 60}s, $${Number(run.cost || 0).toFixed(3)}.` });
  const scored = rows.filter(r => r.score != null);
  if (scored.length) {
    b.push({ type: 'h1', text: 'Scorecard' });
    b.push({ type: 'table', rows: [['Aspect', 'Score', 'Options', 'Model'],
      ...scored.map(r => [(byKey(r.agent) || {}).name || r.agent, `${r.score}/100`, String(arr(r.data.options).length), (r.data.meta || {}).modelName || r.model])] });
  }
  const order = ['brand', 'reference', ...ASPECT_KEYS, 'artdirection', 'critic'];
  for (const key of order) {
    const r = rows.find(x => x.agent === key && x.status === 'done');
    if (r) b.push(...agentBlocks(r, brand, shots));
  }
  for (const d of dives) b.push(...diveBlocks(d));
  return b;
}

// ------------------------------------------------------------------ HTML --
function htmlDoc(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--ink:#14161a;--muted:#5d6470;--line:#e4e7ec;--bg:#fff;--surface:#f7f8fa;--accent:#3b5bdb}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.wrap{max-width:900px;margin:0 auto;padding:48px 24px 120px}
h1{font-size:30px;line-height:1.2;margin:56px 0 12px;padding-top:20px;border-top:2px solid var(--ink)}
h2{font-size:22px;line-height:1.25;margin:36px 0 10px}
h3{font-size:17px;margin:24px 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
h4{font-size:15px;margin:18px 0 6px}
p{margin:10px 0;max-width:68ch}
li{margin:6px 0;max-width:68ch}
blockquote{margin:16px 0;padding:12px 18px;border-left:3px solid var(--accent);background:var(--surface);font-size:18px}
table{border-collapse:collapse;width:100%;margin:14px 0;font-size:14px}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:var(--surface);font-weight:600}
pre{background:#12141a;color:#e7eaf0;padding:16px;border-radius:10px;overflow:auto;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
figure.shot{margin:18px 0 22px;padding:0;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface)}
figure.shot img{display:block;width:100%;height:auto}
figure.shot figcaption{font-size:12px;color:var(--muted);padding:9px 12px;border-top:1px solid var(--line)}
.title{font-size:40px;line-height:1.1;margin:0 0 8px;border:0;padding:0}
.meta{color:var(--muted)}
@media print{body{font-size:12px}h1{page-break-before:auto}pre{white-space:pre-wrap}
  figure.shot{break-inside:avoid;page-break-inside:avoid}}
</style></head><body><div class="wrap">${body}</div>
<script>
  /* probe/render_pdf.py waits for this before printing. Without it the printer
     waited 20s and printed whatever had decoded by then. */
  (function () {
    var imgs = Array.prototype.slice.call(document.images);
    var pending = imgs.filter(function (i) { return !i.complete; });
    var done = function () { window.__reportReady = true; };
    if (!pending.length) return done();
    var left = pending.length;
    var tick = function () { if (--left <= 0) done(); };
    pending.forEach(function (i) { i.addEventListener('load', tick); i.addEventListener('error', tick); });
    setTimeout(done, 15000);
  })();
</script>
</body></html>`;
}
function blocksToHTML(blocks) {
  const out = [];
  let inList = false;
  for (const b of blocks) {
    if (b.type !== 'li' && inList) { out.push('</ul>'); inList = false; }
    switch (b.type) {
      case 'title': out.push(`<h1 class="title">${esc(b.text)}</h1>`); break;
      case 'h1': out.push(`<h1>${esc(b.text)}</h1>`); break;
      case 'h2': out.push(`<h2>${esc(b.text)}</h2>`); break;
      case 'h3': out.push(`<h3>${esc(b.text)}</h3>`); break;
      case 'h4': out.push(`<h4>${esc(b.text)}</h4>`); break;
      case 'quote': out.push(`<blockquote>${esc(b.text)}</blockquote>`); break;
      case 'code': out.push(`<pre><code>${esc(b.text)}</code></pre>`); break;
      case 'image':
        if (b.src) out.push(`<figure class="shot"><img src="${b.src}" alt="${esc(b.caption || 'Option preview')}">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`);
        else if (b.caption) out.push(`<p class="muted">${esc(b.caption)}</p>`);
        break;
      case 'li': if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${esc(b.text)}</li>`); break;
      case 'table': {
        const [head, ...rows] = b.rows || [];
        out.push('<table><thead><tr>' + (head || []).map(h => `<th>${esc(h)}</th>`).join('') + '</tr></thead><tbody>' +
          rows.map(r => '<tr>' + r.map(c => `<td>${esc(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
        break;
      }
      default: out.push(`<p>${esc(b.text)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

// ------------------------------------------------------------------ xlsx --
function sheetName(n, used) {
  let s = String(n).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';
  let i = 2;
  while (used.has(s)) { s = (String(n).slice(0, 28) + ' ' + i++).slice(0, 31); }
  used.add(s);
  return s;
}
function runSheets(run, brand, rows) {
  const used = new Set();
  const sheets = [];
  sheets.push([sheetName('Scorecard', used), [['Aspect', 'Score', 'Options', 'Model', 'Provider', 'Cost $', 'Status'],
    ...rows.map(r => [(byKey(r.agent) || {}).name || r.agent, r.score ?? '', arr(r.data.options).length, r.model, r.provider, r.cost, r.status])]]);
  for (const r of rows.filter(x => arr(x.data.options).length)) {
    sheets.push([sheetName((byKey(r.agent) || {}).short || r.agent, used),
      [['Ref', 'Name', 'One liner', 'Mood', 'Suits', 'Effort', 'Accessibility', 'Performance', 'Evidence', 'Learned from'],
        ...r.data.options.map(o => [o.ref, o.name, o.one_liner, arr(o.mood).join(' '), o.suits, o.effort,
          txt(o.accessibility).slice(0, 400), txt(o.performance_cost).slice(0, 400), arr(o.evidence_refs).join(' '),
          arr(o.inspiration).map(i => `${i.ref} ${i.site}`).join('; ')])]]);
  }
  for (const r of rows) {
    if (!arr(r.data.facts).length) continue;
    sheets.push([sheetName(((byKey(r.agent) || {}).short || r.agent) + ' evidence', used),
      [['id', 'where', 'measurement'], ...r.data.facts.map(f => [f.id, f.page, f.text])]]);
  }
  const refRows = (rows.find(r => r.agent === 'reference') || {}).data || {};
  if (arr(refRows.refRows).length) {
    sheets.push([sheetName('Reference corpus', used),
      [['id', 'host', 'class', 'award', 'region', 'why', 'score', 'measured'],
        ...refRows.refRows.map(r => [r.id, r.host, r.class, r.award, r.region, r.why, r.score, r.measured === false ? 'catalogued' : 'measured'])]]);
  }
  return sheets;
}

// ------------------------------------------------------------------- PDF --
/* A real PDF is rendered by printing the HTML in headless Chrome, because this
   document is full of colour tables and code. When Chrome cannot be reached the
   built-in text PDF writer is used instead, and the caller is told which. */
function chromePdf(html) {
  return new Promise(resolve => {
    const tmp = path.join(os.tmpdir(), `aesthetic-${Date.now()}`);
    fs.mkdirSync(tmp, { recursive: true });
    const src = path.join(tmp, 'report.html'), out = path.join(tmp, 'report.pdf');
    fs.writeFileSync(src, html);
    const child = spawn(probe.python(), [path.join(__dirname, '..', 'probe', 'render_pdf.py'), src, out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 300000);
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const buf = fs.readFileSync(out);
        fs.rmSync(tmp, { recursive: true, force: true });
        resolve({ buffer: buf });
      } catch {
        fs.rmSync(tmp, { recursive: true, force: true });
        resolve({ error: err.slice(-300) || 'Chrome did not produce a PDF' });
      }
    });
  });
}

async function exportRun(format, { run, brand, rows, dives = [], agent = 'all', shots = {} }) {
  const picked = agent === 'all' ? rows : rows.filter(r => r.agent === agent);
  const blocks = agent === 'all' ? runBlocks(run, brand, picked, dives, shots)
    : [{ type: 'title', text: `${brand.brand} — ${(byKey(agent) || {}).name || agent}` }, ...picked.flatMap(r => agentBlocks(r, brand, shots)), ...dives.flatMap(diveBlocks)];
  if (format === 'docx') return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx(blocks) };
  if (format === 'xlsx') return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx(runSheets(run, brand, picked)) };
  if (format === 'html') return { mime: 'text/html; charset=utf-8', buffer: Buffer.from(htmlDoc(`${brand.brand} — Aesthetic+`, blocksToHTML(blocks))) };
  const html = htmlDoc(`${brand.brand} — Aesthetic+`, blocksToHTML(blocks));
  const r = await chromePdf(html);
  if (r.buffer) return { mime: 'application/pdf', buffer: r.buffer };
  return { mime: 'application/pdf', buffer: textPdf(blocks), fallback: `Chrome could not render the PDF (${r.error}); a plain-text PDF was produced instead.` };
}

const reportHTML = ({ run, brand, rows, dives = [], agent = 'all', shots = {} }) => {
  const picked = agent === 'all' ? rows : rows.filter(r => r.agent === agent);
  const blocks = agent === 'all' ? runBlocks(run, brand, picked, dives, shots)
    : [{ type: 'title', text: `${brand.brand} — ${(byKey(agent) || {}).name || agent}` }, ...picked.flatMap(r => agentBlocks(r, brand, shots)), ...dives.flatMap(diveBlocks)];
  return htmlDoc(`${brand.brand} — Aesthetic+`, blocksToHTML(blocks));
};

module.exports = { exportRun, reportHTML, runBlocks, agentBlocks, diveBlocks, optionBlocks, blocksToHTML, htmlDoc, runSheets };
