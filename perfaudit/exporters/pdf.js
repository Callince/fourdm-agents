const HX = h => String(h || '').replace('#','').toUpperCase().padEnd(6,'0').slice(0,6);
const BASE_THEME = { primary:'#0B2447', textDark:'#1A1A1A' };
// Minimal text PDF generator from the shared block model.
// Letter-ish A4 pages, Helvetica / Helvetica-Bold, word wrap, auto-pagination.
const PAGE_W = 595, PAGE_H = 842, MARGIN = 56;

const SIZES = { title: 22, h1: 17, h2: 14.5, h3: 12.5, h4: 11.5, p: 10.5, li: 10.5, quote: 10.5, table: 9.5 };
const BOLD = { title: 1, h1: 1, h2: 1, h3: 1, h4: 1 };
const NAVY = '0.043 0.141 0.278';

// The fonts use WinAnsiEncoding, which is Latin-1 PLUS 0x80–0x9F (bullet,
// dashes, curly quotes, euro, ellipsis). The previous encoder stripped every
// character outside Latin-1, silently: every bullet point, every rupee sign and
// every arrow vanished from the PDF ("2026-08-10 → 2026-09-08" printed as
// "2026-08-10  2026-09-08"). Map what WinAnsi has; transliterate the rest.
const WINANSI = { '•': '\x95', '–': '\x96', '—': '\x97', '‘': '\x91', '’': '\x92', '“': '\x93', '”': '\x94', '…': '\x85', '€': '\x80', '™': '\x99', '‰': '\x89' };
const TRANSLIT = { '→': '->', '←': '<-', '↑': '^', '↓': 'v', '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '−': '-', '₹': 'Rs ', '✓': 'OK', '✔': 'OK', '✗': 'x', '✘': 'x', '⚠': '(!)', '★': '*', '☆': '*', '▲': '^', '▼': 'v', '∞': 'inf', '\u00a0': ' ' };
function escPdf(s) {
  return String(s ?? '')
    .replace(/[•–—‘’“”…€™‰]/g, c => WINANSI[c])
    .replace(/[→←↑↓≥≤≠≈−₹✓✔✗✘⚠★☆▲▼∞\u00a0]/g, c => TRANSLIT[c])
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    .replace(/[^\x20-\xFF\n]/g, '');
}

function wrap(text, size, width) {
  const maxChars = Math.max(20, Math.floor(width / (size * 0.5)));
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) { if (cur) lines.push(cur); cur = w; }
    else cur = (cur ? cur + ' ' : '') + w;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function pdf(blocks, theme) {
  const t = { ...BASE_THEME, ...(theme || {}) };
  // flatten blocks to positioned lines, paginating
  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;
  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = PAGE_H - MARGIN; };

  const emit = (line, size, bold, indent = 0, color = null) => {
    if (y < MARGIN + size) newPage();
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color ? color + ' rg' : '0 0 0 rg'} ${MARGIN + indent} ${y.toFixed(1)} Td (${escPdf(line)}) Tj ET`);
    y -= size * 1.45;
  };

  for (const b of blocks) {
    const type = b.type || 'p';
    const size = SIZES[type] || 10.5;
    const bold = !!BOLD[type];
    const color = /^h|^title/.test(type) ? NAVY : null;
    if (type !== 'p' && type !== 'li') y -= 6;                        // spacing before headings
    if (type === 'table') {
      for (const row of b.rows || []) {
        for (const line of wrap(row.join('  |  '), 9.5, PAGE_W - 2 * MARGIN))
          emit(line, 9.5, row === (b.rows || [])[0], 6);
      }
      y -= 6;
      continue;
    }
    const indent = type === 'li' ? 14 : type === 'quote' ? 20 : 0;
    const text = type === 'li' ? '• ' + b.text : b.text || '';
    for (const line of wrap(text, size, PAGE_W - 2 * MARGIN - indent))
      emit(line, size, bold || b.bold, indent, color);
    if (type === 'title') y -= 8;
  }
  newPage();

  // assemble objects
  const objects = [];
  const add = (content) => { objects.push(content); return objects.length; };   // 1-based ids

  const fontF1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontF2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  const contentIds = pages.map(p => {
    const stream = p.join('\n');
    return add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  const pagesId = objects.length + pages.length + 1;
  const pageIds = contentIds.map(cid =>
    add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${cid} 0 R /Resources << /Fonts << >> /Font << /F1 ${fontF1} 0 R /F2 ${fontF2} 0 R >> >> >>`));
  add(`<< /Type /Pages /Kids [${pageIds.map(i => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let out = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  // Offsets and lengths must be counted in the encoding the file is written in
  // (latin1, below). Counted as UTF-8, every ₹ / → / — added phantom bytes: a real
  // export declared startxref 1,459 bytes past the actual xref table, so every PDF
  // this app produced needed repairing by the viewer.
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

module.exports = { pdf };
