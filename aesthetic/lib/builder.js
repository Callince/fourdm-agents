// Building the three deliverables from one design document.
//
//   site    a real, clickable multi-page website written into the study folder
//           and served back by the app
//   figma   the build payload, plus whatever the Figma MCP server here can do
//           with it; the plugin shipped in figma-plugin/ is the route that
//           always works
//
// Each build is recorded in the `builds` table so the user can come back to it,
// and every one of them is reproducible: delete it and press the button again.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { runs, brands, builds: buildsDb } = require('../db');
const compose = require('./compose');
const sitegen = require('./sitegen');
const images = require('./images');
const config = require('./config');
const engineer = require('./engineer');
const models = require('./models');
const { mapLimit } = require('./pool');
const figmadoc = require('./figmadoc');
const figma = require('./figma');
const pipeline = require('./pipeline');
const probe = require('./probe');
const jobs = require('./jobs');
const { zip } = require('../exporters/zip');
const repair = require('./repair');
const fmt = require('./format');
const designengine = require('./designengine');

const designDir = runId => { const d = path.join(runs.dir(runId), 'design'); fs.mkdirSync(d, { recursive: true }); return d; };

function documentFor(runId, { only = null } = {}) {
  let site = null;
  try { site = pipeline.loadSite(runId); } catch { /* a study with no stored measurements still composes */ }
  const doc = compose.compose(runId, { site, only });
  // The design engine's measurements, when they still describe this design.
  try { doc.engine = designengine.load(path.join(runs.dir(runId), 'design'), doc); } catch { doc.engine = null; }
  return doc;
}

// ------------------------------------------------------------------- site --
async function buildSite(runId, { log = () => {}, pictures = true, refreshPictures = false, pages = null, check = true } = {}) {
  let doc = documentFor(runId, { only: pages });
  if (!doc.pages.length) {
    throw new Error(pages && pages.length
      ? 'None of the pages you chose to build are ticked in the Design Visualiser.'
      : 'No pages are selected. Run the Site Architect in the Design Visualiser and tick at least one page.');
  }
  if (doc.counts.partial) log(`Building ${doc.counts.pages} of ${doc.counts.inScope} pages — ${doc.skipped.map(p => p.name).join(', ')} left for later.`);
  const dir = designDir(runId);

  /* The pictures come first, because the markup references them. They are
     cached on disk, so this is a no-op on a rebuild unless something new was
     ticked or the user asked for a refresh. */
  if (pictures) {
    try {
      await images.collect(doc, dir, { onLog: log, sitegen, force: refreshPictures });
      doc = documentFor(runId, { only: pages }); // re-read, now with the manifest
    } catch (e) {
      log(`Photography could not be fetched (${e.message.slice(0, 120)}) — the sections keep their generated plates.`, 'warn');
    }
  }
  /* The design engine measures before anything is written, so the pages are
     generated with the measured headline sizes and the drawn plates. It is an
     enrichment: without it the build is exactly what it was before. */
  if (process.env.AP_ENGINE !== '0') {
    try {
      doc.engine = await designengine.analyse(doc, dir, { log });
    } catch (e) {
      if (e && e.cancelled) throw e;
      doc.engine = null;
      log(`The design engine did not run (${String(e.message || e).slice(0, 160)}) — building with the stylesheet's own estimates.`, 'warn');
    }
  }
  // Only what this function wrote last time is cleared. The pictures under
  // img/ are licensed downloads that cost a round trip each, so they are kept.
  for (const rel of ['', 'css', 'js']) {
    const d = path.join(dir, rel);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (/\.(html|css|js|txt)$/.test(f)) fs.unlinkSync(path.join(d, f));
    }
  }
  // The removed design PDF, and the previous build's final specification: a
  // stale document must never travel with a new build.
  for (const f of ['design.pdf', 'FINAL-SPECIFICATION.pdf', 'FINAL-SPECIFICATION.html', 'qa.json']) {
    try { fs.unlinkSync(path.join(dir, f)); } catch { /* not there */ }
  }
  const files = sitegen.files(doc);
  let bytes = 0;
  for (const f of files) {
    const target = path.join(dir, f.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.data);
    bytes += Buffer.byteLength(f.data);
  }
  fs.writeFileSync(path.join(dir, 'design.json'), JSON.stringify(doc, null, 1));
  log(`Website built: ${doc.counts.pages} pages, ${doc.counts.sections} sections, ${(bytes / 1024).toFixed(0)} KB`);

  /* Checked at three widths in a real browser, then REPAIRED: every problem
     with a concrete remedy, and every value that rendered differently from the
     specification, is fixed in the built files and the pages are checked
     again — up to three rounds, stopping as soon as a round changes nothing.
     What has no mechanical remedy is reported as remaining. */
  let qa = null, repairs = null, finalSpec = null;
  if (check !== false) {
    const onDisk = doc.pages.map(p => path.join(dir, sitegen.file(p.key))).filter(f => fs.existsSync(f));
    const audit = (subset = null) => runAudit(dir, subset || onDisk, {
      deadline: Math.min(900, 60 + onDisk.length * QA_WIDTHS.length * 8),
      values: ((doc.spec || {}).values || []).filter(v => v.selector && v.property)
    });
    log(`Checking ${onDisk.length} page${onDisk.length === 1 ? '' : 's'} at ${QA_WIDTHS.join('px, ')}px — layout, contrast, target sizes, headings, labels and the reading measure…`);
    ({ qa, repairs } = await checkAndRepair(dir, onDisk, { audit, brand: doc.brand.name,
      indexFrom: path.join(dir, sitegen.file(doc.pages[0].key)), log }));
    if (repairs.count) log(`Repaired ${repairs.count} thing${repairs.count === 1 ? '' : 's'}: ${Object.entries(repairs.byRule).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    if (qa.fidelity) {
      log(qa.fidelity.faithful
        ? `Fidelity: ${qa.fidelity.matched} of ${qa.fidelity.checked} specified values measured in the browser and every one matches.`
        : `Fidelity: ${qa.fidelity.diverged} value${qa.fidelity.diverged === 1 ? '' : 's'} differ from the specification.`,
        qa.fidelity.faithful ? 'info' : 'warn');
      for (const d of (qa.fidelity.divergences || []).slice(0, 6)) {
        log(`  ${d.selector} { ${d.property} } — specified ${d.want}, rendered ${d.got}`, 'warn');
      }
    }
    if (qa.error) log(`The quality check could not run: ${qa.error}`, 'warn');
    else if (qa.clean) log(`Quality check: clean across ${qa.pages} pages at ${qa.widths.length} widths.`);
    else {
      log(`Quality check: ${qa.errors} error${qa.errors === 1 ? '' : 's'} and ${qa.warnings} warning${qa.warnings === 1 ? '' : 's'} across ${qa.pages} pages.`, qa.errors ? 'warn' : 'info');
      for (const i of qa.issues.filter(x => x.level === 'error').slice(0, 8)) {
        log(`  ${i.rule}: ${i.detail}${i.where ? ` — ${i.where}` : ''} (at ${i.widths.join('/')}px)`, 'warn');
      }
    }
  }

  /* The final specification: what the site was built from, every repair the
     build made, and what the browser found at hand-over — as a document to
     download and keep. Rendered after the checks so it states the truth. */
  if (check !== false) {
    try {
      finalSpec = await writeFinalSpec(runId, doc, qa, { log });
    } catch (e) { log(`The final specification could not be written: ${e.message.slice(0, 160)}`, 'warn'); }
  }

  return { doc, files: files.map(f => f.name), bytes, qa, finalSpec,
    entry: `/api/runs/${runId}/site/index.html`,
    pages: doc.pages.map(p => ({ key: p.key, name: p.name, status: p.status, href: `/api/runs/${runId}/site/${sitegen.file(p.key)}`, sections: p.sections.length })) };
}

/* Check, repair, check again — up to three rounds, stopping as soon as a round
   changes nothing. `audit` runs the gate over the pages and returns its raw
   results; `indexFrom` is the page index.html is a copy of. */
async function checkAndRepair(dir, onDisk, { audit, brand = '', indexFrom = null, log = () => {} } = {}) {
  let raw = await audit();
  const first = summariseAudit(raw);
  const S = repair.state();
  if (!raw.error) {
    for (let round = 1; round <= 3; round++) {
      const changed = repair.plan(raw, S, round);
      if (!changed) break;
      fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'css', 'fixes.css'), fmt.css(repair.stylesheet(S, brand)));
      const patched = await repair.patchMarkup(S, dir, probe.python());
      if (patched.error) log(`  markup repairs could not be applied: ${patched.error}`, 'warn');
      // index.html is a copy of the first page, so it carries the same repairs.
      if (indexFrom && fs.existsSync(indexFrom)) fs.copyFileSync(indexFrom, path.join(dir, 'index.html'));
      const before = summariseAudit(raw);
      /* Re-check only what the repairs touched — every page when a repair
         applies site-wide (a specification value on .btn), otherwise just the
         pages that were changed; the other pages' results stand. */
      const touched = S.lastTouched || { global: true, pages: new Set() };
      const recheck = touched.global ? onDisk : onDisk.filter(f => touched.pages.has(path.basename(f)));
      log(`Repair round ${round}: ${changed} change${changed === 1 ? '' : 's'} applied — re-checking ${recheck.length === onDisk.length ? 'the pages' : `the ${recheck.length} page${recheck.length === 1 ? '' : 's'} they touched`}…`);
      const fresh = await audit(recheck);
      if (recheck.length === onDisk.length || fresh.error) raw = fresh;
      else {
        const again = new Set(recheck.map(f => path.basename(f)));
        raw = { ...fresh, results: [...(raw.results || []).filter(r => !again.has(r.page)), ...(fresh.results || [])] };
      }
      const after = summariseAudit(raw);
      S.rounds.push({ round, remedies: changed, errorsBefore: before.errors, errorsAfter: after.errors,
        warningsBefore: before.warnings, warningsAfter: after.warnings,
        divergedBefore: (before.fidelity || {}).diverged || 0, divergedAfter: (after.fidelity || {}).diverged || 0 });
      log(`  round ${round}: ${before.errors} → ${after.errors} errors, ${before.warnings} → ${after.warnings} warnings, ${(before.fidelity || {}).diverged || 0} → ${(after.fidelity || {}).diverged || 0} values off the specification`);
      if (raw.error) break;
    }
  }
  const qa = summariseAudit(raw);
  const repairs = repair.summary(S);
  qa.repairs = repairs;
  qa.before = { errors: first.errors, warnings: first.warnings, diverged: (first.fidelity || {}).diverged || 0 };
  return { qa, repairs };
}

/* The quality gate.
 *
 * The built pages are opened in a real Chrome at a phone, a tablet and a
 * desktop width, and audited in the page: horizontal overflow, computed text
 * contrast, tap target sizes, image alt text and dimensions, heading order,
 * duplicate ids, form labels, link names, and the reading measure.
 *
 * It runs BEFORE the build reports success, and what it finds is attached to
 * the build rather than printed and forgotten. Nothing is auto-repaired — a
 * generator that silently patches its own output hides the bug that made it.
 */
const QA_WIDTHS = [390, 768, 1440];

function runAudit(dir, pages, { deadline = 600, values = [], workers = null } = {}) {
  /* Split across Chrome workers: one browser checked every page at every
     width in turn, and on a 14-page site that was most of the build. Each
     worker gets its own job and result files, and the results are joined in
     page order. */
  const n = Math.max(1, Math.min(workers || config.num('harness_workers') || 1, 3, pages.length || 1));
  const chunks = Array.from({ length: n }, () => []);
  pages.forEach((p, i) => chunks[i % n].push(p));
  const out = path.join(dir, 'qa.json');
  try { fs.unlinkSync(out); } catch { /* none */ }
  const one = (list, k) => new Promise(resolve => {
    const jobs = path.join(dir, `qa-jobs-${k}.json`), res = path.join(dir, `qa-${k}.json`);
    fs.writeFileSync(jobs, JSON.stringify({ pages: list, widths: QA_WIDTHS, values }));
    // A previous build's report must never be read back as this one's.
    try { fs.unlinkSync(res); } catch { /* none */ }
    const child = spawn(probe.python(), [path.join(__dirname, '..', 'probe', 'qa.py'),
      '--jobs', jobs, '--out', res, '--deadline', String(deadline)],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stdout.on('data', () => {});
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, (deadline + 60) * 1000);
    const done = v => { clearTimeout(timer); try { fs.unlinkSync(jobs); } catch { /* fine */ } try { fs.unlinkSync(res); } catch { /* fine */ } resolve(v); };
    child.on('close', () => {
      try { done(JSON.parse(fs.readFileSync(res, 'utf8'))); }
      catch (e) { done({ error: `the audit did not complete${err ? `: ${err.split('\n').slice(-3).join(' ').slice(0, 180)}` : ''}`, results: [] }); }
    });
    child.on('error', e => done({ error: e.message, results: [] }));
  });
  return Promise.all(chunks.filter(c => c.length).map(one)).then(parts => {
    const order = new Map(pages.map((p, i) => [path.basename(p), i]));
    const merged = {
      results: parts.flatMap(r => r.results || []).sort((a, b) => (a.width - b.width) || ((order.get(a.page) || 0) - (order.get(b.page) || 0))),
      incomplete: parts.reduce((m, r) => m + (r.incomplete || 0), 0),
      ms: Math.max(0, ...parts.map(r => r.ms || 0)),
      error: parts.map(r => r.error).filter(Boolean).join('; ') || undefined
    };
    // The joined report is what the hand-over and the engineer read.
    try { fs.writeFileSync(out, JSON.stringify(merged)); } catch { /* disk */ }
    return merged;
  });
}

/* The audit's findings, folded into something a person reads: one entry per
   distinct problem, with the widths it happens at. */
function summariseAudit(audit) {
  const byKey = new Map();
  for (const page of (audit.results || [])) {
    for (const issue of (page.issues || [])) {
      const key = `${issue.level}|${issue.rule}|${issue.detail}|${issue.where}`;
      const row = byKey.get(key) || { ...issue, pages: new Set(), widths: new Set() };
      row.pages.add(page.page);
      row.widths.add(page.width);
      byKey.set(key, row);
    }
  }
  const issues = [...byKey.values()]
    .map(r => ({ ...r, pages: [...r.pages].slice(0, 6), widths: [...r.widths].sort((a, b) => a - b) }))
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  const errors = issues.filter(i => i.level === 'error');
  /* The build spec said what every value should be; the browser says what it
     is. A divergence is reported once, with the widths it happens at. */
  const fidKey = new Map();
  let checked = 0, matched = 0, unchecked = 0, absent = 0;
  // The percentage is taken over every page-and-width reading together. Taking
  // each count's maximum from a DIFFERENT reading produced figures above 100%.
  let sum = { checked: 0, matched: 0, unchecked: 0, absent: 0 };
  for (const page of (audit.results || [])) {
    const f = page.fidelity;
    if (!f) continue;
    for (const k of Object.keys(sum)) sum[k] += f[k] || 0;
    checked = Math.max(checked, f.checked);
    matched = Math.max(matched, f.matched);
    unchecked = Math.max(unchecked, f.unchecked);
    absent = Math.max(absent, f.absent);
    for (const d of (f.divergences || [])) {
      const key = `${d.path}|${d.selector}|${d.property}|${d.got}`;
      const row = fidKey.get(key) || { ...d, widths: new Set(), pages: new Set() };
      row.widths.add(page.width);
      row.pages.add(page.page);
      fidKey.set(key, row);
    }
  }
  const divergences = [...fidKey.values()].map(d => ({ ...d,
    widths: [...d.widths].sort((a, b) => a - b), pages: [...d.pages].slice(0, 4) }));
  const fidelity = checked ? {
    checked, matched, unchecked, absent,
    divergences: divergences.slice(0, 40),
    diverged: divergences.length,
    faithful: divergences.length === 0,
    percent: sum.checked ? Math.round((sum.matched / Math.max(1, sum.checked - sum.unchecked - sum.absent)) * 1000) / 10 : null
  } : null;

  return {
    checked: (audit.results || []).length,
    widths: QA_WIDTHS,
    fidelity,
    pages: [...new Set((audit.results || []).map(r => r.page))].length,
    errors: errors.length,
    warnings: issues.length - errors.length,
    // Unchecked is not clean: an audit that failed or ran out of time has not
    // shown the build to be free of problems.
    incomplete: audit.incomplete || 0,
    clean: !issues.length && !audit.error && !audit.incomplete,
    issues: issues.slice(0, 60),
    error: audit.error || (audit.incomplete ? `the audit ran out of time — ${audit.incomplete} check(s) were not run` : null),
    ms: audit.ms || 0
  };
}

/* Everything in one .zip, so the concept can be handed to a developer who has
   never heard of this app. Stored, not deflated — the ZIP writer here is the
   one the .docx exporter already uses. */
/* Any folder, as it stands on disk, nested paths and all. */
function folderZip(dir, { rename = n => n } = {}) {
  const entries = [];
  const walk = rel => {
    const here = path.join(dir, rel);
    if (!fs.existsSync(here)) return;
    for (const f of fs.readdirSync(here, { withFileTypes: true })) {
      const next = rel ? `${rel}/${f.name}` : f.name;
      if (f.isDirectory()) { walk(next); continue; }
      // A PDF only if it is the final specification — never a leftover design PDF.
      if (!/\.(html|css|js|txt|md|json|jpg|jpeg|png|webp|svg)$/i.test(f.name) && f.name !== 'FINAL-SPECIFICATION.pdf') continue;
      entries.push({ name: rename(next), data: fs.readFileSync(path.join(dir, next)) });
    }
  };
  walk('');
  if (!entries.length) throw new Error('that folder has nothing in it yet');
  return zip(entries);
}

async function siteZip(runId, { pages = null } = {}) {
  const dir = designDir(runId);
  if (!fs.existsSync(path.join(dir, 'index.html'))) await buildSite(runId, { pages });
  // The final specification travels in _docs/, as in the hand-over folder.
  return folderZip(dir, { rename: n => /^FINAL-SPECIFICATION\./.test(n) ? `_docs/${n}` : n });
}

// ------------------------------------------------------ final specification --
/* The specification document, completed by the build: the same 11 sections as
   the build specification, followed by the repairs made and the result of the
   final check. Written as HTML (to read in the app) and printed to PDF by
   Chrome (to download). If Chrome cannot print, the HTML still stands. */
async function writeFinalSpec(runId, doc, qa, { log = () => {} } = {}) {
  if (!doc.spec) throw new Error(doc.specError || 'the specification could not be compiled');
  const dir = designDir(runId);
  const html = require('./specdoc').renderFinal(doc.spec, doc, qa);
  const htmlFile = path.join(dir, 'FINAL-SPECIFICATION.html');
  fs.writeFileSync(htmlFile, html);
  const pdfFile = path.join(dir, 'FINAL-SPECIFICATION.pdf');
  const out = await renderPdf(htmlFile, pdfFile, { wait: 0, timeoutMs: 180000 });
  if (out.ok) log(`Final specification written: ${(out.bytes / 1024).toFixed(0)} KB PDF — download it from the website card.`);
  else log(`The final specification is ready to read, but Chrome could not print it to PDF (${out.error.slice(0, 120)}).`, 'warn');
  return { html: `/api/runs/${runId}/final-spec.html`, pdf: out.ok ? `/api/runs/${runId}/final-spec.pdf` : null,
    bytes: out.ok ? out.bytes : 0, error: out.ok ? null : out.error };
}

// -------------------------------------------------------------------- pdf --
/* Chrome prints an HTML file that sits in a real folder, so anything relative
   in it resolves. Used for the final specification document; the design PDF
   was removed from the build section. `wait` is how long to wait for a page
   that signals window.__reportReady (0 for a static document). */
function renderPdf(src, out, { timeoutMs = 300000, wait = 0 } = {}) {
  return new Promise(resolve => {
    try { fs.unlinkSync(out); } catch { /* none */ }
    const child = spawn(probe.python(), [path.join(__dirname, '..', 'probe', 'render_pdf.py'), src, out, '--wait', String(wait)],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const st = fs.statSync(out);
        if (st.size < 1000) throw new Error('the PDF came out empty');
        resolve({ ok: true, file: out, bytes: st.size });
      } catch (e) { resolve({ ok: false, error: `${e.message}${err ? ` — ${err.split('\n').slice(-3).join(' ').slice(0, 200)}` : ''}` }); }
    });
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
  });
}

// ------------------------------------------------------------------ figma --
async function buildFigma(runId, { log = () => {}, tryMcp = true, extra = {}, pages = null } = {}) {
  const doc = documentFor(runId, { only: pages });
  if (!doc.pages.length) throw new Error('No pages are selected. Run the Site Architect in the Design Visualiser and tick at least one page.');
  if (doc.counts.partial) log(`Figma payload for ${doc.counts.pages} of ${doc.counts.inScope} pages.`);
  const payload = figmadoc.build(doc);
  const dir = designDir(runId);
  fs.writeFileSync(path.join(dir, 'figma.json'), JSON.stringify(payload));
  const brief = figmadoc.mcpBrief(payload);
  fs.writeFileSync(path.join(dir, 'figma-brief.txt'), brief);

  /* The same selection written as a prompt, for Figma Make and for anything
     else that takes prose rather than a node tree. Written per page as well as
     whole, because a focused prompt gets a better design out of these tools
     than a seventeen-page one. */
  const makeprompt = require('./makeprompt');
  try {
    fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'prompts', 'whole-site.txt'), makeprompt.build(doc));
    for (const p of doc.pages) {
      fs.writeFileSync(path.join(dir, 'prompts', `${p.key}.txt`), makeprompt.build(doc, { page: p.key }));
    }
    log(`Figma Make prompts written: the whole site and ${doc.pages.length} per-page prompts.`);
  } catch (e) { log(`Could not write the Make prompts: ${e.message.slice(0, 90)}`, 'warn'); }
  log(`Figma payload ready: ${payload.pages.length} pages, ${payload.pages.reduce((n, p) => n + p.frames.length, 0)} frames, ${payload.styles.text.length} text styles, ${payload.styles.colour.length} colour roles`);

  const out = { payload: `/api/runs/${runId}/figma.json`, plugin: '/api/figma/plugin.zip',
    counts: { pages: payload.pages.length, frames: payload.pages.reduce((n, p) => n + p.frames.length, 0),
      textStyles: payload.styles.text.length, colours: payload.styles.colour.length,
      links: payload.flows.length, sections: payload.meta.sections },
    brief: brief.slice(0, 6000), mcp: null,
    prompt: `/api/runs/${runId}/make-prompt.txt`,
    promptPages: doc.pages.map(p => ({ key: p.key, name: p.name })) };

  /* Figma's own MCP servers cannot be used by this app to write: the desktop
     server is read-only and the remote one only admits allow-listed clients
     (its registration endpoint returns 403 to this app). So the MCP attempt is
     made only when someone has configured an MCP server of their own that can
     write; otherwise the push goes through the paired plugin. */
  if (tryMcp && (config.get('figma_mcp_url') || '').trim()) {
    log('Asking the configured Figma MCP server whether it can build this…');
    try {
      out.mcp = await figma.buildDesign(brief, { name: `${doc.brand.name} — website design`, extra });
      log(out.mcp.ok
        ? `Figma MCP: called ${out.mcp.tool} on ${out.mcp.url}`
        : `No Figma MCP server could build it — use the plugin (${(out.mcp.tried || []).length} endpoint${(out.mcp.tried || []).length === 1 ? '' : 's'} tried)`);
    } catch (e) { out.mcp = { ok: false, error: e.message }; }
  }
  return out;
}

/* The plugin, zipped, so it can be downloaded and imported into Figma without
   anyone going looking in the application folder. */
function pluginZip({ origin = 'http://localhost:4970' } = {}) {
  const figmalink = require('./figmalink');
  const dir = path.join(__dirname, '..', 'figma-plugin');
  const entries = fs.readdirSync(dir).filter(f => /\.(json|js|html|txt|md)$/.test(f))
    .map(f => {
      let data = fs.readFileSync(path.join(dir, f));
      // The UI carries this install's pairing key and address, so the plugin
      // connects on first run with nothing to paste.
      if (f === 'ui.html') data = Buffer.from(figmalink.stampPlugin(data.toString('utf8'), { origin }));
      // The manifest must allow the address the app is actually reached on.
      if (f === 'manifest.json') {
        const m = JSON.parse(data.toString('utf8'));
        const allowed = new Set(m.networkAccess.allowedDomains);
        allowed.add(origin);
        m.networkAccess.allowedDomains = [...allowed];
        data = Buffer.from(JSON.stringify(m, null, 2));
      }
      return { name: `aesthetic-plus-figma-plugin/${f}`, data };
    });
  return zip(entries);
}

/* ===========================================================================
   The engineered build.

   The generated folder is handed to Claude Opus 5.5 the way a studio hands a
   signed-off design and a folder of assets to its senior engineer: the build
   specification, the files, the quality report, the photography. It comes back
   with the implementation, which is written into build/ beside the generated
   one — never over it — and then put through the same gate at the same widths.
   Both results are kept, so "the engineered build is better" is a comparison
   anyone can read rather than a claim.
   =========================================================================== */
const engineeredDir = runId => { const d = path.join(runs.dir(runId), 'build'); fs.mkdirSync(d, { recursive: true }); return d; };

function readGenerated(dir, doc) {
  const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const css = sitegen.CSS_FILES.map(n => ({ name: `css/${n}`, contents: read(`css/${n}`) })).filter(f => f.contents);
  const first = doc.pages[0];
  return { css, js: read('js/site.js'), sample: first ? read(sitegen.file(first.key)) : '' };
}

/* The photography is not regenerated — it is licensed, credited and already on
   disk. It is copied across so the engineered folder stands on its own. */
function carryAssets(from, to, log) {
  let n = 0;
  for (const sub of ['img']) {
    const src = path.join(from, sub);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.join(to, sub), { recursive: true });
    for (const f of fs.readdirSync(src)) {
      try { fs.copyFileSync(path.join(src, f), path.join(to, sub, f)); n++; } catch { /* skip */ }
    }
  }
  if (n) log(`Carried ${n} asset${n === 1 ? '' : 's'} across — the photography is licensed and is not regenerated.`);
}

async function buildEngineered(runId, { log = () => {}, pages = null, concurrency = 2 } = {}) {
  const doc = documentFor(runId, { only: pages });
  if (!doc.pages.length) throw new Error('No pages are selected. Tick at least one page in the Design Visualiser.');
  if (!doc.spec) throw new Error(`The build specification could not be compiled${doc.specError ? `: ${doc.specError}` : ''}`);

  const from = designDir(runId);
  if (!fs.existsSync(path.join(from, sitegen.file(doc.pages[0].key)))) {
    throw new Error('Build the website first — the engineer works from the generated folder, the way a developer works from the zip.');
  }
  const to = engineeredDir(runId);
  for (const rel of ['', 'css', 'js']) {
    const d = path.join(to, rel);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) if (/\.(html|css|js|md|txt)$/.test(f)) fs.unlinkSync(path.join(d, f));
  }

  let priorQa = null;
  try { priorQa = summariseAudit(JSON.parse(fs.readFileSync(path.join(from, 'qa.json'), 'utf8'))); } catch { /* none yet */ }

  engineer.setRawDir(to);
  const current = readGenerated(from, doc);
  const started = Date.now();
  let cost = 0;

  log(`Build Engineer: ${doc.pages.length} page${doc.pages.length === 1 ? '' : 's'} and the system, on ${models.nameOf(models.modelFor('engineer'))}. It has the specification, the generated folder and the quality report — the same things a developer would unzip.`, 'phase');

  const sys = await engineer.buildSystem(doc, doc.spec, priorQa, current, { onLog: log });
  cost += (sys.usage || {}).cost || 0;
  const written = [];
  for (const f of sys.files) {
    const target = path.join(to, f.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.contents);
    written.push(f.name);
  }
  carryAssets(from, to, log);

  const pageResults = await mapLimit(doc.pages, concurrency, async page => {
    try {
      const generated = (() => { try { return fs.readFileSync(path.join(from, sitegen.file(page.key)), 'utf8'); } catch { return ''; } })();
      const r = await engineer.buildPage(doc, doc.spec, page, sys.files, generated, { onLog: log });
      fs.writeFileSync(path.join(to, r.file.name), r.file.contents);
      log(`  ${page.name} → ${r.file.name} (${Math.round(r.file.contents.length / 1024)} KB)`);
      return { page: page.key, ok: true, file: r.file.name, usage: r.usage };
    } catch (e) {
      log(`  ${page.name} failed: ${e.message.slice(0, 140)}`, 'warn');
      return { page: page.key, ok: false, error: e.message };
    }
  });
  for (const r of pageResults) cost += ((r.usage || {}).cost || 0);
  const built = pageResults.filter(r => r.ok);
  if (!built.length) throw new Error('The engineer produced no pages.');

  // index.html points at the first page, the way the generated folder does.
  const firstFile = path.join(to, sitegen.file(doc.pages[0].key));
  if (fs.existsSync(firstFile)) fs.copyFileSync(firstFile, path.join(to, 'index.html'));

  /* Judged by the same gate, at the same widths, against the same spec. */
  const onDisk = built.map(r => path.join(to, r.file)).filter(f => fs.existsSync(f));
  log(`Checking the engineered build at ${QA_WIDTHS.join('px, ')}px — the same gate the generated one passed…`);
  let qa = summariseAudit(await runAudit(to, onDisk, {
    deadline: Math.min(900, 60 + onDisk.length * QA_WIDTHS.length * 8),
    values: ((doc.spec || {}).values || []).filter(v => v.selector && v.property)
  }));

  /* Build, open it, fix what is broken, open it again. Two rounds, because a
     third has never been the difference between a good build and a bad one and
     every round costs real money. */
  const rounds = [];
  for (let round = 1; round <= 2 && qa.errors > 0; round++) {
    const pageFiles = built.map(r => ({ name: r.file, contents: fs.readFileSync(path.join(to, r.file), 'utf8') }));
    let fixed;
    try {
      fixed = await engineer.repair(doc, doc.spec, qa, sys.files, pageFiles, { onLog: log });
    } catch (e) { log(`  the repair round failed: ${e.message.slice(0, 140)}`, 'warn'); break; }
    cost += (fixed.usage || {}).cost || 0;
    if (!fixed.files.length) break;
    for (const f of fixed.files) {
      fs.mkdirSync(path.dirname(path.join(to, f.name)), { recursive: true });
      fs.writeFileSync(path.join(to, f.name), f.contents);
      const at = sys.files.findIndex(x => x.name === f.name);
      if (at >= 0) sys.files[at] = f;
    }
    if (fixed.files.some(f => f.name === sitegen.file(doc.pages[0].key))) {
      fs.copyFileSync(path.join(to, sitegen.file(doc.pages[0].key)), path.join(to, 'index.html'));
    }
    const before = qa.errors;
    qa = summariseAudit(await runAudit(to, onDisk, {
      deadline: Math.min(900, 60 + onDisk.length * QA_WIDTHS.length * 8),
      values: ((doc.spec || {}).values || []).filter(v => v.selector && v.property)
    }));
    rounds.push({ round, fixed: fixed.files.map(f => f.name), before, after: qa.errors });
    log(`  round ${round}: ${before} → ${qa.errors} error(s)${qa.errors ? '' : ' — clean'}`, qa.errors >= before ? 'warn' : 'info');
    if (qa.errors >= before) break;      // a round that does not help gets no second chance
  }

  const verdict = compare(priorQa, qa);
  log(verdict.line, verdict.worse ? 'warn' : 'info');
  for (const i of (qa.issues || []).filter(x => x.level === 'error').slice(0, 8)) {
    log(`  ${i.rule}: ${i.detail}${i.where ? ` — ${i.where}` : ''}`, 'warn');
  }
  for (const d of ((qa.fidelity || {}).divergences || []).slice(0, 6)) {
    log(`  ${d.selector} { ${d.property} } — specified ${d.want}, rendered ${d.got}`, 'warn');
  }

  /* Hand the engineered folder over the same way the generated one is. A
     failure here is a missing convenience, never a failed build — the build
     itself is already on disk and served. */
  let exported = null;
  try { exported = await exportSite(runId, { source: 'engineered', log }); }
  catch (e) { log(`Could not copy the engineered build to websites_devp: ${e.message.slice(0, 140)}`, 'warn'); }

  const notes = sys.files.find(f => /NOTES\.md$/i.test(f.name));
  return {
    pages: built.length, failed: pageResults.length - built.length,
    files: [...written, ...built.map(r => r.file), 'index.html'],
    entry: `/api/runs/${runId}/engineered/index.html`,
    pageLinks: built.map(r => ({ key: r.page, href: `/api/runs/${runId}/engineered/${r.file}`,
      name: (doc.pages.find(p => p.key === r.page) || {}).name || r.page })),
    model: sys.model, provider: sys.provider,
    cost: Math.round(cost * 10000) / 10000,
    ms: Date.now() - started,
    notes: notes ? notes.contents.slice(0, 20000) : '',
    qa, generatedQa: priorQa, verdict, exported, repairs: rounds,
    bytes: [...written, ...built.map(r => r.file)].reduce((n, f) => {
      try { return n + fs.statSync(path.join(to, f)).size; } catch { return n; }
    }, 0)
  };
}

/* Generated versus engineered, as a sentence anyone can check. */
function compare(before, after) {
  if (!before) return { line: after.clean ? 'The engineered build passes every check.' : `The engineered build has ${after.errors} error(s) and ${after.warnings} warning(s).`, worse: after.errors > 0 };
  const dE = after.errors - before.errors, dW = after.warnings - before.warnings;
  const fb = (before.fidelity || {}).diverged, fa = (after.fidelity || {}).diverged;
  const parts = [];
  parts.push(`Standards: ${before.errors} → ${after.errors} errors, ${before.warnings} → ${after.warnings} warnings.`);
  if (fb != null && fa != null) parts.push(`Fidelity: ${fb} → ${fa} divergence(s) from the specification.`);
  const worse = dE > 0 || (fa != null && fb != null && fa > fb);
  parts.push(worse ? 'The engineered build is worse on at least one measure — the generated folder is still there and unchanged.'
    : (dE < 0 || dW < 0 || (fa != null && fb != null && fa < fb)) ? 'The engineered build is better.'
      : 'The engineered build holds the same standard.');
  return { line: parts.join(' '), worse, deltas: { errors: dE, warnings: dW, divergences: (fa != null && fb != null) ? fa - fb : null } };
}

/* ===========================================================================
   Handing the finished site over.

   Everything the app builds lives under data/runs/<id>/, which is the right
   place for it and the wrong place to look for it. This copies the engineered
   site into a folder beside the application — websites_devp/<brand>-<id>/ —
   laid out the way a developer expects to receive a project: the site at the
   root so index.html opens, and the papers that go with it in _docs/.

   It is a mirror, not an archive: the folder for a study is cleared and
   rewritten, so what is there is always what was last built.
   =========================================================================== */
// Overridable so a test (or a second install) never writes into the real handover folder.
const WEBSITES_DIR = process.env.AP_WEBSITES_DIR || path.join(__dirname, '..', 'websites_devp');

const slugOf = s => String(s || 'site').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'site';

function exportFolder(runId) {
  const brand = brands.get((runs.get(runId) || {}).brand_id) || {};
  const dir = path.join(WEBSITES_DIR, `${slugOf(brand.brand)}-${runId}`);
  // Nothing may be written outside websites_devp, whatever a brand is called.
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(path.resolve(WEBSITES_DIR) + path.sep)) throw new Error('refusing to write outside websites_devp');
  return resolved;
}

function copyTree(from, to, filter) {
  let n = 0, bytes = 0;
  const walk = rel => {
    const here = path.join(from, rel);
    if (!fs.existsSync(here)) return;
    for (const f of fs.readdirSync(here, { withFileTypes: true })) {
      const next = rel ? path.join(rel, f.name) : f.name;
      if (f.isDirectory()) { walk(next); continue; }
      if (filter && !filter(next)) continue;
      const target = path.join(to, next);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(from, next), target);
      n++;
      try { bytes += fs.statSync(target).size; } catch { /* counted as zero */ }
    }
  };
  walk('');
  return { files: n, bytes };
}

async function exportSite(runId, { log = () => {}, source = 'engineered' } = {}) {
  const from = source === 'engineered' ? engineeredDir(runId) : designDir(runId);
  if (!fs.existsSync(path.join(from, 'index.html'))) {
    throw new Error(source === 'engineered'
      ? 'There is no engineered build yet — press Engineer the build first.'
      : 'There is no built website yet.');
  }
  const to = exportFolder(runId);
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.join(to, '_docs'), { recursive: true });

  const site = copyTree(from, to, f => /\.(html|css|js|jpg|jpeg|png|webp|svg|txt|md)$/i.test(f)
    && !/^qa\.json$/i.test(f) && !/^engineer-.*\.txt$/i.test(f) && !/^NOTES\.md$/i.test(f)
    && !/^FINAL-SPECIFICATION\./i.test(path.basename(f)));

  /* The papers. A developer receiving this folder should not have to open the
     application to find out what it was built from or how it was checked. */
  const docs = path.join(to, '_docs');
  const present = fs.readdirSync(from)
    .filter(f => /\.html$/.test(f) && !/^(index|print)\.html$/.test(f) && !/^FINAL-SPECIFICATION\.html$/i.test(f))
    .map(f => f.replace(/\.html$/, ''));
  const doc = documentFor(runId, { only: present.length ? present : null });
  const put = (name, body) => { try { fs.writeFileSync(path.join(docs, name), body); } catch { /* skip */ } };

  if (doc.spec) {
    put('BUILD-SPECIFICATION.html', require('./specdoc').render(doc.spec, doc));
    put('build-specification.json', JSON.stringify(doc.spec, null, 1));
  }
  for (const [src, as] of [['NOTES.md', 'ENGINEER-NOTES.md'], ['img/CREDITS.txt', 'PHOTOGRAPHY-CREDITS.txt'],
    ['FINAL-SPECIFICATION.pdf', 'FINAL-SPECIFICATION.pdf'], ['FINAL-SPECIFICATION.html', 'FINAL-SPECIFICATION.html']]) {
    try { fs.copyFileSync(path.join(from, src), path.join(docs, as)); } catch { /* not every build has one */ }
  }
  try { put('QUALITY-REPORT.txt', qualityText(summariseAudit(JSON.parse(fs.readFileSync(path.join(from, 'qa.json'), 'utf8'))))); }
  catch { /* no report */ }
  try { put('FIGMA-MAKE-PROMPT.txt', require('./makeprompt').build(doc)); } catch { /* none */ }
  put('README.txt', handoverText(doc, source, site));

  /* The brief, written into the folder rather than passed as an argument, so
     whoever opens this in a month gets the same instructions. */
  let qa = null;
  try { qa = summariseAudit(JSON.parse(fs.readFileSync(path.join(from, 'qa.json'), 'utf8'))); } catch { /* none */ }
  try {
    const handover = require('./handover');
    fs.writeFileSync(path.join(to, 'CLAUDE.md'), handover.claudeMd(doc, doc.spec, qa));
    fs.writeFileSync(path.join(docs, 'START-HERE.txt'), handover.openingPrompt(doc) + '\n');
  } catch (e) { log(`Could not write CLAUDE.md: ${e.message.slice(0, 90)}`, 'warn'); }

  log(`Exported to websites_devp/${path.basename(to)} — ${doc.counts.pages} page${doc.counts.pages === 1 ? '' : 's'}, ${site.files} files, ${(site.bytes / 1048576).toFixed(1)} MB`);
  return { folder: to, relative: `websites_devp/${path.basename(to)}`, ...site, source,
    pages: doc.counts.pages, ofScope: doc.counts.inScope };
}

function qualityText(qa) {
  const L = ['QUALITY REPORT', '',
    `Checked in Chrome at ${(qa.widths || []).join('px, ')}px across ${qa.pages} page(s).`, ''];
  L.push(qa.clean ? 'Standards: clean — no errors, no warnings.'
    : `Standards: ${qa.errors} error(s), ${qa.warnings} warning(s).`);
  if (qa.error) L.push(`Not fully checked: ${qa.error}.`);
  for (const i of (qa.issues || [])) {
    L.push(`  [${i.level}] ${i.rule}: ${i.detail}${i.where ? ` — ${i.where}` : ''} (at ${(i.widths || []).join('/')}px)`);
  }
  const f = qa.fidelity;
  if (f) {
    L.push('', f.faithful
      ? `Fidelity: ${f.matched} of ${f.checked} specified values were read back out of the rendered page and every one matched.`
      : `Fidelity: ${f.diverged} value(s) differ from the build specification.`);
    for (const d of (f.divergences || [])) L.push(`  ${d.selector} { ${d.property} } — specified ${d.want}, rendered ${d.got}`);
  }
  return L.join('\n') + '\n';
}

function handoverText(doc, source, site) {
  return `${doc.brand.name} — website
${'='.repeat(doc.brand.name.length + 10)}

${source === 'engineered'
  ? 'Built by Claude Opus 5.5 from the build specification and the generated folder,\nthe way a developer would work from the zip.'
  : 'Generated by Aesthetic+ from the design system and page architecture chosen in\nthe Design Visualiser.'}

OPEN IT
  index.html — no server, no build step, no dependency.

WHAT IS HERE
  index.html, *.html   one file per page, interlinked
  css/                 the stylesheets, in cascade order
  js/                  the behaviour — the reveal fallback and the motion replay
  img/                 the photography, licensed for commercial use and credited
  _docs/               what it was built from and how it was checked

${site.files} files, ${(site.bytes / 1048576).toFixed(1)} MB.

IN _docs
  BUILD-SPECIFICATION.html   every value, where it came from, and the markup
                             contract for every section pattern. Read this first.
  build-specification.json   the same thing the build engine consumes.
  QUALITY-REPORT.txt         what the browser found at 390, 768 and 1440px, and
                             how much of the specification the rendered page
                             actually carries.
  ENGINEER-NOTES.md          what the engineer changed and why, in its own words.
  PHOTOGRAPHY-CREDITS.txt    every image, its author and its licence. For CC BY
                             and CC BY-SA this is a condition of use, not a
                             courtesy.
  FIGMA-MAKE-PROMPT.txt      the same design written as a prompt.

BEFORE IT SHIPS
  The photography is licensed and credited, but it is a stand-in chosen to show
  the composition. Commission or licence your own and replace the files in img/;
  the names are <page>-<section>.jpg so nothing else has to change.
  Copy marked "New copy needed" has to be written.
`;
}

// ------------------------------------------------------------------- run ---
const KINDS = { site: buildSite, figma: buildFigma, engineered: buildEngineered };

/* Nothing is built undirected by accident.
 *
 * The render stage is a separate step because it costs real money and takes
 * real minutes — but nobody should have to remember to press it. So a build
 * checks first: if there is no art direction, or if what the user chose or
 * ticked has changed since the last one, it directs the build and then builds
 * it. Passing { direct: false } is the deliberate opt-out, and it is the only
 * way to get an undirected build.
 */
async function ensureDirected(runId, { direct = true, log = () => {}, pages = null } = {}) {
  const doc = documentFor(runId, { only: pages });
  const state = compose.renderState(doc);
  if (state.current) return { directed: true, ran: false };
  if (direct === false) {
    log(`Building without art direction (${state.why}) — the renderers are using their own defaults.`, 'warn');
    return { directed: state.have, ran: false, why: state.why };
  }
  /* Only what needs it is directed. When the plan still matches what was
     chosen and ticked and only a few sections lack direction, those sections'
     pages are directed — not the whole site again (that re-ran fourteen pages
     on Opus to fill four gaps). Otherwise the pages being built are. */
  let only = pages;
  if (state.have && !state.unstamped && doc.render && doc.render.fingerprint === compose.fingerprint(doc)) {
    const gaps = doc.pages.filter(p => p.sections.some(sx => !compose.sectionComplete(doc.render, p.key, sx.key))).map(p => p.key);
    if (gaps.length) only = gaps;
  }
  log(`Art-directing first: ${state.why}${only && only !== pages ? ` — directing only the ${only.length} page${only.length === 1 ? '' : 's'} that need it` : ''}.`);
  const r = await pipeline.renderPlan(runId, { onlyPages: only });
  return { directed: true, ran: true, ...r };
}

async function build(runId, kind, opts = {}) {
  if (!KINDS[kind]) throw new Error(`Unknown build "${kind}"`);
  // The engineer works FROM the generated folder, so it never triggers a fresh
  // art-direction pass of its own.
  if (kind === 'engineered') opts = { ...opts, direct: false };
  const id = buildsDb.create(runId, kind);
  const L = (t, k) => { jobs.log(runId, t, k); };
  jobs.setState(runId, { task: 'build', buildKind: kind, buildId: id,
    taskLabel: kind === 'site' ? 'Building the website' : kind === 'figma' ? 'Writing the Figma payload' : 'Engineering the build' });
  try {
    const direction = await ensureDirected(runId, { direct: opts.direct, log: L, pages: opts.pages || null });
    jobs.setState(runId, { task: 'build', buildKind: kind, taskLabel: kind === 'site' ? 'Building the website' : kind === 'figma' ? 'Writing the Figma payload' : 'Engineering the build' });
    const data = await KINDS[kind](runId, { ...opts, log: L });
    data.direction = direction;
    buildsDb.set(id, { status: 'done', data, finished_at: new Date().toISOString() });
    return { id, kind, data };
  } catch (e) {
    buildsDb.set(id, { status: 'error', error: e.message, finished_at: new Date().toISOString() });
    L(`${kind} build failed: ${e.message}`, 'error');
    throw e;
  }
}

module.exports = { build, buildSite, checkAndRepair, writeFinalSpec, buildFigma, buildEngineered, exportSite, exportFolder, WEBSITES_DIR, siteZip, folderZip, pluginZip, documentFor, designDir, engineeredDir, renderPdf, ensureDirected, compare, summariseAudit, runAudit, QA_WIDTHS };
