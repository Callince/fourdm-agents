'use strict';
// XLSX -> rows of strings. Cells are placed by their column reference, not by
// document order: TRAI's MRP sheet leaves the broadcaster column empty on
// continuation rows, and a positional parser silently shifts every field left.
const zipx = require('./zipx');

function unesc(s) {
  return s.replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function inlineText(xml) {
  return unesc((xml.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [])
    .map((t) => t.replace(/^<t[^>]*>/, '').replace(/<\/t>$/, '')).join(''));
}

function sharedStrings(buf, dir) {
  const raw = zipx.extract(buf, 'xl/sharedStrings.xml', dir);
  if (!raw) return [];
  const xml = raw.toString('utf8');
  return (xml.match(/<si>[\s\S]*?<\/si>/g) || []).map(inlineText);
}

function sheetNames(buf, dir) {
  const wb = zipx.extract(buf, 'xl/workbook.xml', dir);
  if (!wb) return [];
  const xml = wb.toString('utf8');
  const rels = {};
  const rl = zipx.extract(buf, 'xl/_rels/workbook.xml.rels', dir);
  if (rl) {
    for (const m of rl.toString('utf8').matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
      rels[m[1]] = m[2].replace(/^\/?xl\//, '').replace(/^\//, '');
    }
  }
  const out = [];
  for (const m of xml.matchAll(/<sheet[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"[^>]*\/>/g)) {
    out.push({ name: unesc(m[1]), path: 'xl/' + (rels[m[2]] || '') });
  }
  return out;
}

// Returns rows as arrays of strings, ragged edges trimmed but interior blanks kept.
function sheetRows(buf, path, strs, dir) {
  const raw = zipx.extract(buf, path, dir);
  if (!raw) return [];
  const xml = raw.toString('utf8');
  const rows = [];
  for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<c([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = (/r="([A-Z]+\d+)"/.exec(attrs) || [])[1];
      const type = (/t="([^"]+)"/.exec(attrs) || [])[1];
      let val = '';
      if (type === 'inlineStr') {
        val = inlineText(inner);
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (v) val = type === 's' ? (strs[+v[1]] ?? '') : unesc(v[1]);
      }
      const idx = ref ? colIndex(ref) : cells.length;
      while (cells.length < idx) cells.push('');
      cells[idx] = String(val).replace(/\r/g, '').trim();
    }
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    rows.push(cells);
  }
  return rows;
}

function parse(buf) {
  const dir = zipx.entries(buf);
  const strs = sharedStrings(buf, dir);
  return sheetNames(buf, dir).map((s) => ({ name: s.name, rows: sheetRows(buf, s.path, strs, dir) }));
}

module.exports = { parse, colIndex };
