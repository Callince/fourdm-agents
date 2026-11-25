// Rendering the option previews for the report.
//
// The .pdf and the .html a client reads should SHOW each option. The previews
// are already served as real pages, so they are opened in the same Chrome the
// harness uses and captured to JPEG, once, and cached in the study folder. A
// study whose options have not changed never pays for this twice.
'use strict';
const fs = require('fs');
const path = require('path');
const probe = require('./probe');
const preview = require('./preview');

const PORT = () => (process.env.PORT != null && process.env.PORT !== '') ? Number(process.env.PORT) : 4970;
const fileFor = (dir, optionId, viewport) => path.join(dir, `option-${optionId}${viewport === 'phone' ? '-phone' : ''}.jpg`);

/* A fingerprint of what the preview would render. When it has not changed, the
   cached JPEG stands — otherwise a re-run of one agent would quietly leave the
   report showing the previous options' pictures. */
/* Bumped whenever lib/preview.js changes what a preview looks like. Without
   it, an improvement to the preview engine leaves every cached picture stale
   and the report keeps showing the old rendering. */
const ENGINE = 3;

function stamp(option) {
  const d = option.data || {};
  const s = JSON.stringify([ENGINE, d.name, d.spec, d.code, d.tokens, d.preview]);
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
  return String(h);
}

function cached(dir, option, viewport) {
  const file = fileFor(dir, option.id, viewport);
  const meta = file + '.stamp';
  try {
    if (fs.existsSync(file) && fs.readFileSync(meta, 'utf8') === stamp(option)) return file;
  } catch { /* re-render */ }
  return null;
}

/* Render whatever is missing. Returns a map optionId -> file path. Never
   throws: a report without pictures is worse than one with them, and far
   better than no report. */
async function render(runId, options, dir, { viewport = 'desktop', onLog = () => {}, deadline = 480 } = {}) {
  const out = {};
  const todo = [];
  for (const o of options) {
    const hit = cached(dir, o, viewport);
    if (hit) { out[o.id] = hit; continue; }
    todo.push(o);
  }
  if (!todo.length) return out;
  const jobs = todo.map(o => ({
    url: `http://127.0.0.1:${PORT()}/api/options/${o.id}/preview.html?viewport=${viewport}`,
    file: fileFor(dir, o.id, viewport),
    width: viewport === 'phone' ? 390 : 1200,
    height: viewport === 'phone' ? 900 : 940
  }));
  onLog(`Rendering ${jobs.length} option preview${jobs.length === 1 ? '' : 's'} for the report`);
  try {
    const r = await probe.shoot({ jobs, dir, out: path.join(dir, `shots-${viewport}.json`), deadline });
    for (const o of todo) {
      const f = fileFor(dir, o.id, viewport);
      if (fs.existsSync(f)) {
        out[o.id] = f;
        try { fs.writeFileSync(f + '.stamp', stamp(o)); } catch { /* cache only */ }
      }
    }
    if ((r.failed || []).length) onLog(`${r.failed.length} preview(s) could not be rendered: ${(r.failed[0] || {}).why}`, 'warn');
  } catch (e) {
    onLog(`Option previews could not be rendered (${e.message.slice(0, 120)}) — the report will carry the specifications without pictures`, 'warn');
  }
  return out;
}

/* For the standalone HTML and the Chrome-rendered PDF: a data URI, so the file
   a client is sent is one file with the pictures inside it. */
function dataUri(file, maxBytes = 900000) {
  try {
    const b = fs.readFileSync(file);
    if (b.length > maxBytes) return null;
    return `data:image/jpeg;base64,${b.toString('base64')}`;
  } catch { return null; }
}

module.exports = { render, dataUri, fileFor, cached, stamp, PORT };
