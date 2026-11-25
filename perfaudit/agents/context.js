// Per-brief context files. Accepts any extension: raw bytes are written to disk
// under data/context/<projectId>/, text is extracted where possible (see
// extract.js) and stored for injection into agent prompts. Binary/unsupported
// files are kept and listed, but contribute no text.
const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const { extractText } = require('./extract');

const CTX_DIR = path.join(__dirname, '..', 'data', 'context');
const PER_FILE_CAP = 60000;   // chars of extracted text stored per file
const INJECT_CAP = 120000;    // chars injected across all files per run

const safeName = n => path.basename(String(n || 'file')).replace(/[^\w.\- ()]+/g, '_').slice(0, 120) || 'file';
const extOf = n => (String(n).match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();

function dirFor(projectId) {
  const d = path.join(CTX_DIR, String(projectId));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// Save a raw upload → extract → persist meta + text. Returns the stored row.
function saveFile(projectId, filename, buffer) {
  const name = safeName(filename);
  const dir = dirFor(projectId);
  fs.writeFileSync(path.join(dir, name), buffer);
  const { text, kind } = extractText(buffer, name);
  const stored = (text || '').slice(0, PER_FILE_CAP);
  const r = db.prepare(
    `INSERT INTO context_files(project_id,filename,ext,kind,bytes,chars,text)
     VALUES(?,?,?,?,?,?,?)`
  ).run(projectId, name, extOf(name), kind, buffer.length, stored.length, stored);
  return meta(db.prepare('SELECT * FROM context_files WHERE id = ?').get(Number(r.lastInsertRowid)));
}

const meta = row => row && ({
  id: row.id, filename: row.filename, ext: row.ext, kind: row.kind,
  bytes: row.bytes, chars: row.chars, created_at: row.created_at
});

const listFiles = projectId =>
  db.prepare('SELECT id,filename,ext,kind,bytes,chars,created_at FROM context_files WHERE project_id = ? ORDER BY id DESC').all(projectId);

function getFile(id) { return db.prepare('SELECT * FROM context_files WHERE id = ?').get(id); }

function deleteFile(id) {
  const row = getFile(id);
  if (!row) return false;
  try { fs.unlinkSync(path.join(CTX_DIR, String(row.project_id), row.filename)); } catch { /* already gone */ }
  db.prepare('DELETE FROM context_files WHERE id = ?').run(id);
  return true;
}

// Concatenated, capped context text for injection into an agent prompt.
function contextText(projectId) {
  const rows = db.prepare('SELECT filename,text FROM context_files WHERE project_id = ? AND text <> \'\' ORDER BY id').all(projectId);
  if (!rows.length) return '';
  let out = '';
  for (const r of rows) {
    const block = `--- ${r.filename} ---\n${r.text}`;
    if (out.length + block.length > INJECT_CAP) { out += `\n\n${block.slice(0, INJECT_CAP - out.length)}`; break; }
    out += (out ? '\n\n' : '') + block;
  }
  return out;
}

const fileCount = projectId =>
  db.prepare('SELECT COUNT(*) c FROM context_files WHERE project_id = ?').get(projectId).c;

module.exports = { saveFile, listFiles, getFile, deleteFile, contextText, fileCount, CTX_DIR };
