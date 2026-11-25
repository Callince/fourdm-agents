// The Brain — reading attached files.
//
// Turns an uploaded file into text the regions can actually reason over. No
// dependencies, so every format is unpacked here:
//
//   .docx .xlsx .pptx   ZIP archives of XML — inflate the parts, pull the text
//   .pdf                FlateDecode streams, then the text-showing operators
//   .csv .txt .md …     already text
//
// The honest limit is scanned documents and images: a PDF that is photographs
// of pages has no text layer, and OCR is not something this can do without a
// dependency or a vision API. Rather than return an empty string and let the
// brain quietly reason about nothing, those cases say plainly what happened.
const zlib = require('zlib');
const { db } = require('./db');
const cortex = require('./cortex');

db.exec(`
  CREATE TABLE IF NOT EXISTS attachments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  INTEGER,
    name        TEXT NOT NULL,
    mime        TEXT,
    bytes       INTEGER,
    kind        TEXT,                   -- docx|xlsx|pptx|pdf|text|unreadable
    text        TEXT,                   -- extracted content
    summary     TEXT,                   -- what the model made of it
    note        TEXT,                   -- why extraction fell short, if it did
    created_at  TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_att_session ON attachments(session_id);
`);

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_TEXT = 400_000;              // beyond this no model reads it all anyway

/* ---- ZIP reading ---------------------------------------------------------- */

// Minimal central-directory reader. Enough for OOXML, which is always a plain
// stored/deflated archive with no encryption or spanning.
function unzip(buf) {
  const files = {};
  // Find the end-of-central-directory record, scanning back over any comment.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return files;

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);

  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);

    // The local header repeats the name/extra lengths, and they can differ from
    // the central directory's — the data offset must come from the local one.
    if (localOff + 30 <= buf.length && buf.readUInt32LE(localOff) === 0x04034b50) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(start, start + compSize);
      try {
        files[name] = method === 0 ? raw : zlib.inflateRawSync(raw);
      } catch { /* a part that will not inflate is skipped, not fatal */ }
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

// Tag removal leaves a lot of whitespace-only lines behind. Those cost tokens in
// every region's context and carry nothing, so they are collapsed here rather
// than shipped.
const strip = xml => String(xml)
  .replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/[ \t]+/g, ' ')
  .split('\n').map(l => l.trim()).filter((l, i, a) => l || a[i - 1])   // keep single breaks, drop runs
  .join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/* ---- Office formats ------------------------------------------------------- */

function readDocx(buf) {
  const files = unzip(buf);
  const doc = files['word/document.xml'];
  if (!doc) return { text: '', note: 'No document part found — the .docx may be malformed.' };

  // Paragraph and row boundaries carry meaning; without them everything runs
  // together into one wall and structure is lost.
  const xml = doc.toString('utf8')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:tc>/g, '\t');
  return { text: strip(xml) };
}

function readPptx(buf) {
  const files = unzip(buf);
  const slides = Object.keys(files)
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => (+a.match(/\d+/)[0]) - (+b.match(/\d+/)[0]));
  if (!slides.length) return { text: '', note: 'No slides found in the .pptx.' };

  const notes = Object.keys(files).filter(n => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));

  const out = slides.map((s, i) => {
    const body = strip(files[s].toString('utf8').replace(/<\/a:p>/g, '\n'));
    const note = notes[i] ? strip(files[notes[i]].toString('utf8').replace(/<\/a:p>/g, '\n')) : '';
    return `--- Slide ${i + 1} ---\n${body}` + (note ? `\n[Speaker notes] ${note}` : '');
  });
  return { text: out.join('\n\n') };
}

function readXlsx(buf) {
  const files = unzip(buf);

  // Most cell text lives in a shared string table, referenced by index.
  const shared = [];
  if (files['xl/sharedStrings.xml']) {
    const x = files['xl/sharedStrings.xml'].toString('utf8');
    for (const m of x.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(strip(m[1]));
  }

  // Sheet names live in the workbook; sheetN.xml order matches their order.
  const names = [];
  if (files['xl/workbook.xml']) {
    for (const m of files['xl/workbook.xml'].toString('utf8').matchAll(/<sheet[^>]*name="([^"]*)"/g)) {
      names.push(m[1]);
    }
  }

  const sheets = Object.keys(files)
    .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => (+a.match(/\d+/)[0]) - (+b.match(/\d+/)[0]));
  if (!sheets.length) return { text: '', note: 'No worksheets found in the .xlsx.' };

  // Cells come in two shapes: <c ...>…</c> and self-closing <c .../>. A regex
  // that assumes the closing tag runs past every empty cell and swallows the
  // rows in between — 1056 cells collapsing to 50. Matching either form, and
  // placing each by its column reference, keeps rows aligned with their headers.
  const colOf = ref => {
    const m = String(ref || '').match(/^([A-Z]+)/);
    if (!m) return 0;
    return [...m[1]].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
  };

  const out = sheets.map((s, i) => {
    const xml = files[s].toString('utf8');
    const rows = [];

    for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1] || '';
        const body = cm[2] || '';
        const col = colOf((attrs.match(/r="([A-Z]+\d+)"/) || [])[1]);
        const type = (attrs.match(/t="(\w+)"/) || [])[1];

        let val = '';
        if (type === 'inlineStr') {
          val = strip(body);
        } else {
          const v = body.match(/<v>([\s\S]*?)<\/v>/);
          if (v) val = type === 's' ? (shared[+v[1]] ?? '') : v[1];
        }
        while (cells.length < col) cells.push('');
        cells[col] = String(val).replace(/\s*\n\s*/g, ' ').trim();
      }
      if (cells.some(c => String(c).trim())) rows.push(cells.join('\t'));
    }
    return `--- Sheet: ${names[i] || `Sheet${i + 1}`} (${rows.length} rows) ---\n${rows.join('\n')}`;
  });

  return { text: out.join('\n\n') };
}

/* ---- PDF ------------------------------------------------------------------ */

// PDF text lives inside content streams as show-text operators. This handles the
// common case — Flate-compressed streams, text in Tj/TJ arrays. It does not
// handle every encoding a PDF can use, so the result is checked for plausibility
// and flagged rather than trusted blindly.
function readPdf(buf) {
  const chunks = [];
  const t0 = Date.now();
  const DEADLINE = 20_000;          // a page of text is fast; 20s means something is wrong
  const MAX_STREAM = 4 * 1024 * 1024;

  // A design-heavy deck is mostly image data — an 18MB PDF can hold 140 streams
  // of which none contain text. Inflating those into strings is what turns a
  // one-second read into a hang, so image streams are identified from the object
  // dictionary that precedes them and skipped without ever being decoded.
  const isImage = dict =>
    /\/Subtype\s*\/Image|\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode|\/JBIG2Decode/.test(dict);

  let i = 0;
  let skipped = 0;
  while (i < buf.length) {
    if (Date.now() - t0 > DEADLINE) break;

    const s = buf.indexOf('stream', i);
    if (s === -1) break;

    // The object dictionary sits immediately before the stream keyword.
    const dict = buf.toString('latin1', Math.max(0, s - 600), s);

    let start = s + 6;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const e = buf.indexOf('endstream', start);
    if (e === -1) break;

    const len = e - start;
    if (isImage(dict) || len > MAX_STREAM) { skipped++; i = e + 9; continue; }

    const raw = buf.subarray(start, e);
    try {
      const out = zlib.inflateSync(raw);
      // Inflated image data can still slip through a missing dictionary hint;
      // text streams are small and full of operators.
      if (out.length <= MAX_STREAM) chunks.push(out.toString('latin1'));
      else skipped++;
    } catch {
      const t = raw.toString('latin1');
      if (/\bT[Jj]\b/.test(t)) chunks.push(t);
    }
    i = e + 9;
  }

  if (!chunks.length) {
    return { text: '', note:
      'No readable text streams' + (skipped ? ` (${skipped} image streams skipped)` : '') +
      '. This is almost certainly a scanned or fully-designed PDF — pages stored as images, ' +
      'with no text layer. Reading it would need OCR, which this cannot do.' };
  }

  const out = [];
  for (const c of chunks) {
    // ( ... ) Tj  and  [ (..) -250 (..) ] TJ
    for (const m of c.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj|\[((?:[^\][]|\\.)*)\]\s*TJ/g)) {
      let line = '';
      for (const p of m[0].matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        line += p[1]
          .replace(/\\([nrtbf])/g, (_, x) => ({ n: '\n', r: '\n', t: '\t', b: '', f: '' }[x]))
          .replace(/\\(\d{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))
          .replace(/\\(.)/g, '$1');
      }
      if (line.trim()) out.push(line);
    }
  }

  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const timedOut = Date.now() - t0 > DEADLINE;

  if (!text) {
    return { text: '', note:
      'Streams were found but no text could be decoded — likely a scanned document or an ' +
      'unusual font encoding. OCR would be required.' };
  }

  const letters = (text.match(/[a-zA-Z]/g) || []).length;
  if (letters / text.length < 0.35) {
    return { text, note:
      'The text extracted poorly — the PDF likely uses a custom font encoding. Treat anything ' +
      'quoted from it with suspicion, and consider attaching a .docx or plain-text version.' };
  }

  return { text, note: timedOut
    ? 'The PDF was large enough to hit the reading time limit, so later pages may be missing.'
    : (skipped ? null : null) };
}

/* ---- dispatch ------------------------------------------------------------- */

const TEXTUAL = /\.(txt|md|markdown|csv|tsv|json|xml|html?|ya?ml|log|rtf|srt|vtt|js|ts|py|sql|css|sh)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|tiff?)$/i;

function extract(name, buf) {
  const n = String(name || '').toLowerCase();

  if (buf.length > MAX_BYTES) {
    return { kind: 'unreadable', text: '',
      note: `The file is ${(buf.length / 1048576).toFixed(1)} MB, over the ${MAX_BYTES / 1048576} MB limit.` };
  }

  if (n.endsWith('.docx')) return { kind: 'docx', ...readDocx(buf) };
  if (n.endsWith('.pptx')) return { kind: 'pptx', ...readPptx(buf) };
  if (n.endsWith('.xlsx')) return { kind: 'xlsx', ...readXlsx(buf) };
  if (n.endsWith('.pdf')) return { kind: 'pdf', ...readPdf(buf) };

  if (n.match(IMAGE)) {
    return { kind: 'unreadable', text: '', note:
      'This is an image. The Brain reads text, and has no vision model wired in, so it cannot ' +
      'see what is in it. Describe the relevant contents in your message, or attach the ' +
      'underlying document instead.' };
  }

  // The old binary Office formats are a completely different container.
  if (/\.(doc|xls|ppt)$/i.test(n)) {
    return { kind: 'unreadable', text: '', note:
      `This is the legacy binary ${n.split('.').pop().toUpperCase()} format, which this cannot ` +
      `read. Save it as .${n.split('.').pop()}x and attach that.` };
  }

  if (n.match(TEXTUAL) || !n.includes('.')) {
    return { kind: 'text', text: buf.toString('utf8').slice(0, MAX_TEXT) };
  }

  // Unknown extension: if it looks like text, treat it as text.
  const head = buf.subarray(0, 4000);
  const binary = head.filter(b => b === 0 || (b < 9 && b !== 0) || (b > 13 && b < 32)).length;
  if (binary / Math.max(1, head.length) < 0.05) {
    return { kind: 'text', text: buf.toString('utf8').slice(0, MAX_TEXT) };
  }

  return { kind: 'unreadable', text: '', note:
    `Nothing readable could be extracted from a ${n.split('.').pop() || 'file'} of this type.` };
}

/* ---- understanding -------------------------------------------------------- */

// A raw dump is not comprehension. This pass gives the regions an orientation —
// what the document is, what it establishes, what matters — while the full text
// still travels alongside it so nothing is lost to summarising.
async function comprehend(name, kind, text) {
  if (!text.trim()) return null;
  const out = await cortex.fire('prefrontal',
    `FILE: ${name} (${kind})\n\n=== CONTENT ===\n${text.slice(0, 120_000)}`,
    { maxTokens: 2000, systemOverride:
      'You are reading a document so that colleagues can work from it without opening it.\n\n' +
      'Say what it is, what it establishes, and what in it would change a decision. Keep the ' +
      'specifics — the numbers, names, dates, terms, figures — because a summary that drops them ' +
      'is worse than useless to someone who needs to cite them.\n\n' +
      'Note anything conspicuously missing or internally contradictory. Do not add anything that ' +
      'is not in the document. No preamble.' });
  return out.text || null;
}

/* ---- storage -------------------------------------------------------------- */

async function ingest({ sessionId = null, name, mime = null, buffer }) {
  const t0 = Date.now();
  const { kind, text = '', note = null } = extract(name, buffer);
  const clipped = String(text).slice(0, MAX_TEXT);

  const summary = clipped.trim() ? await comprehend(name, kind, clipped).catch(() => null) : null;

  const info = db.prepare(
    `INSERT INTO attachments(session_id, name, mime, bytes, kind, text, summary, note)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run(sessionId, name, mime, buffer.length, kind, clipped, summary, note);

  return {
    id: Number(info.lastInsertRowid), name, kind, bytes: buffer.length,
    chars: clipped.length, note, summary, ms: Date.now() - t0,
    readable: !!clipped.trim()
  };
}

const list = sessionId => db.prepare(
  `SELECT id, name, kind, bytes, note, LENGTH(text) chars, created_at
   FROM attachments WHERE session_id IS ? ORDER BY id`
).all(sessionId);

const get = id => db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) || null;
const remove = id => db.prepare('DELETE FROM attachments WHERE id = ?').run(id);

// The block handed to every region. The summary orients; the full text is what
// they actually reason over, because a question about clause 14 cannot be
// answered from a précis.
function promptBlock(ids = [], { perFile = 60_000 } = {}) {
  const rows = Array.from(ids || []).map(id => get(Number(id))).filter(Boolean);
  if (!rows.length) return '';

  const parts = rows.map(r => {
    if (!r.text?.trim()) {
      return `--- ATTACHED: ${r.name} ---\n[Could not be read: ${r.note || 'no text extracted'}]\n` +
             `Do not guess at its contents. Say it could not be read if the answer depends on it.`;
    }
    const body = r.text.length > perFile
      ? r.text.slice(0, perFile) + `\n\n[...truncated — ${r.text.length - perFile} more characters not shown]`
      : r.text;
    return `--- ATTACHED: ${r.name} (${r.kind}) ---\n` +
           (r.summary ? `WHAT THIS IS:\n${r.summary}\n\nFULL CONTENT:\n` : '') + body +
           (r.note ? `\n\n[Reading caveat: ${r.note}]` : '');
  });

  return '=== ATTACHED FILES ===\n' +
    'The operator attached these to this request. They are the primary material — where the ' +
    'question is about them, answer from what they actually say and quote the relevant part ' +
    'rather than paraphrasing loosely. Where they are silent on something, say so instead of ' +
    'filling the gap from general knowledge.\n\n' + parts.join('\n\n');
}

// Given attached files, work out the ONE thing worth researching online to
// properly assess or act on them — the brand, market, competitor set or claim
// named inside. This is what turns "read the file" into "read the file, then go
// and find out about what it is about". Returns a search-style phrase, or null
// when the files are self-contained and need no external lookup.
async function researchQuery(ids) {
  const rows = Array.from(ids || []).map(id => get(Number(id))).filter(r => r && r.text?.trim());
  if (!rows.length) return null;

  const digest = rows.map(r =>
    `FILE: ${r.name}\n${(r.summary || r.text || '').slice(0, 4000)}`).join('\n\n');

  const out = await cortex.fire('prefrontal',
    `These files were attached to a task:\n\n${digest}\n\n` +
    `Name the single most useful thing to research online to assess or act on this — a brand, a ` +
    `market, a competitor set, a claim to verify, a company. Reply with a short search phrase ` +
    `only, or the word NONE if the files are self-contained and need no external lookup.`,
    { maxTokens: 80, systemOverride:
      'You decide what external research a document warrants. Reply with a short phrase or NONE.' });

  const q = String(out.text || '').trim().replace(/^["']|["'.\s]+$/g, '');
  return (!q || /^none\b/i.test(q)) ? null : q.slice(0, 120);
}

module.exports = { ingest, list, get, remove, promptBlock, researchQuery, extract, unzip, MAX_BYTES };
