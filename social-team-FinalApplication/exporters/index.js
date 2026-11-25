// Unified document export: shared block model → docx | pdf | xlsx | pptx buffer.
// For xlsx, tabular data is preferred (item.sheets); prose blocks fall back to
// a single-sheet outline so every agent can emit every format.
const { docx } = require('./docx');
const { pdf } = require('./pdf');
const { xlsx } = require('./xlsx');
const { pptx } = require('./pptx');

function blocksToSheets(blocks, name = 'Content') {
  const rows = [['Section', 'Content']];
  let section = '';
  for (const b of blocks) {
    if (b.type === 'table') { (b.rows || []).forEach(r => rows.push(['', ...r].slice(0, 12))); continue; }
    if (/^(title|h1|h2|h3|h4)$/.test(b.type)) { section = b.text; rows.push([section, '']); }
    else rows.push(['', (b.type === 'li' ? '• ' : '') + (b.text || '')]);
  }
  return [[name, rows]];
}

function exportDocument(format, { blocks = [], sheets = null, title = 'Document', theme = null }) {
  switch (format) {
    case 'docx': return { buffer: docx(blocks, theme), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    case 'pdf': return { buffer: pdf(blocks, theme), mime: 'application/pdf' };
    case 'pptx': return { buffer: pptx(blocks, theme), mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    case 'xlsx': return { buffer: xlsx(sheets || blocksToSheets(blocks, title.slice(0, 31)), theme), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    default: throw new Error(`Unknown format: ${format}`);
  }
}

module.exports = { exportDocument };
