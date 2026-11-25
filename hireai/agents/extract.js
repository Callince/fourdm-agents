// Any-extension text extraction for context files. Self-contained, zero deps.
//   • text formats (txt/md/csv/json/html/xml/…) → utf8
//   • Office (docx/pptx/xlsx) → ZIP part XML stripped to text
//   • PDF → best-effort (inflate content streams, pull text strings)
//   • everything else (images/binary/archives) → stored, not text-extracted
const zlib = require('zlib');

function xmlToText(xml) {
  return String(xml).replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// Minimal central-directory ZIP reader (inflate raw entries).
function readZipEntries(buf) {
  const out = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtra = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lNameLen + lExtra;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    try { out[name] = method === 8 ? zlib.inflateRawSync(comp) : comp; } catch { /* skip bad entry */ }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function officeText(buf, nameLower) {
  const z = readZipEntries(buf); const parts = [];
  if (nameLower.endsWith('.docx') && z['word/document.xml']) parts.push(z['word/document.xml'].toString('utf8'));
  else if (nameLower.endsWith('.pptx')) { for (const k of Object.keys(z)) if (/^ppt\/slides\/slide\d+\.xml$/.test(k)) parts.push(z[k].toString('utf8')); }
  else if (nameLower.endsWith('.xlsx')) { if (z['xl/sharedStrings.xml']) parts.push(z['xl/sharedStrings.xml'].toString('utf8')); for (const k of Object.keys(z)) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) parts.push(z[k].toString('utf8')); }
  return xmlToText(parts.join(' '));
}

// Best-effort PDF text: inflate each content stream and pull parenthesized
// strings from Tj/TJ operators. Works for many text PDFs; scanned PDFs yield
// little (noted by the caller when char count is low).
function pdfStrings(content, out) {
  const re = /\((?:\\.|[^\\()])*\)/g; let m;
  while ((m = re.exec(content))) {
    const s = m[0].slice(1, -1)
      .replace(/\\n/g, ' ').replace(/\\r/g, ' ').replace(/\\t/g, ' ')
      .replace(/\\([()\\])/g, '$1').replace(/\\\d{1,3}/g, ' ');
    if (s.trim()) out.push(s);
    if (out.length > 20000) break;
  }
}
function pdfText(buf) {
  const str = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n/g; let m; let streams = 0;
  while ((m = re.exec(str)) && streams < 400) {
    const start = m.index + m[0].length;
    const end = str.indexOf('endstream', start);
    if (end < 0) break;
    const chunk = buf.subarray(start, end);
    let content = null;
    try { content = zlib.inflateSync(chunk).toString('latin1'); }
    catch { try { content = zlib.inflateRawSync(chunk).toString('latin1'); } catch { content = null; } }
    if (content && /\)\s*T[jJ]/.test(content)) pdfStrings(content, out);
    streams++;
    re.lastIndex = end + 9;
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ndjson|html?|xml|yaml|yml|log|rtf|tex|srt|vtt|ini|conf|env|sql|js|ts|py|css|svg)$/;
const OFFICE_EXT = /\.(docx|pptx|xlsx)$/;

// buffer + filename → { text, kind }
function extractText(buffer, filename) {
  const nm = String(filename || '').toLowerCase();
  try {
    if (nm.endsWith('.pdf')) { const t = pdfText(buffer); return { text: isReadable(t) ? t : '', kind: 'pdf' }; }
    if (OFFICE_EXT.test(nm)) { const t = officeText(buffer, nm); return { text: t, kind: 'office' }; }
    if (TEXT_EXT.test(nm) || looksTextual(buffer)) {
      let t = buffer.toString('utf8');
      if (nm.endsWith('.rtf')) t = t.replace(/\\[a-z]+-?\d* ?/g, ' ').replace(/[{}]/g, ' ');
      if (/\.(html?|xml|svg)$/.test(nm)) t = xmlToText(t);
      return { text: t.trim(), kind: 'text' };
    }
  } catch { /* fall through to binary */ }
  return { text: '', kind: 'binary' };
}

// Heuristic: treat as text if the first chunk is mostly printable UTF-8.
function looksTextual(buffer) {
  const n = Math.min(buffer.length, 4096); if (!n) return false;
  let printable = 0;
  for (let i = 0; i < n; i++) { const c = buffer[i]; if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 160) printable++; }
  return printable / n > 0.85;
}

// Guard for naive PDF extraction: reject output dominated by glyph-code noise
// (CID/subset fonts), where letters/spaces are a small fraction of the string.
function isReadable(t) {
  if (!t || t.length < 20) return false;
  let ctrl = 0, letters = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13) continue;
    if (c < 32) ctrl++;                                   // NULL / control = glyph-code noise
    else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) letters++;
  }
  return ctrl / t.length < 0.05 && letters / t.length > 0.35;
}

module.exports = { extractText, officeText, pdfText, xmlToText, isReadable };
