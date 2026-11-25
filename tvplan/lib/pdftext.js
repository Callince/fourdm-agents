'use strict';
// Minimal PDF text-layer extractor.
//
// The Free Dish LCN lineup is published as a PDF whose text is drawn with an
// embedded subset font: the content stream carries glyph IDs (<0027>) rather
// than characters, so the bytes are meaningless until they are mapped through
// the font's ToUnicode CMap. That mapping is what this file does.
//
// It deliberately does NOT do OCR. A PDF with no text layer — which is what the
// Free Dish auction notices are — returns { text: '', needsOcr: true }, and the
// ingest records that honestly rather than emitting an empty carriage table that
// reads as "no channels carried".

const zlib = require('node:zlib');

function inflate(buf) {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync]) {
    try { return fn(buf); } catch { /* try the next */ }
  }
  return null;
}

// Every object in the file, keyed by "<num> <gen>".
function objects(pdf) {
  const map = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(pdf.toString('latin1'))) !== null) {
    const start = m.index + m[0].length;
    const endTok = pdf.indexOf('endobj', start, 'latin1');
    if (endTok < 0) continue;
    map.set(m[1] + ' ' + m[2], { start, end: endTok, raw: pdf.subarray(start, endTok) });
  }
  return map;
}

function streamOf(obj) {
  const s = obj.raw.indexOf('stream', 0, 'latin1');
  if (s < 0) return null;
  let p = s + 6;
  if (obj.raw[p] === 0x0d) p++;
  if (obj.raw[p] === 0x0a) p++;
  const e = obj.raw.lastIndexOf('endstream', obj.raw.length, 'latin1');
  if (e < 0) return null;
  return obj.raw.subarray(p, e);
}

// Parse a ToUnicode CMap: bfchar for single glyphs, bfrange for runs.
function parseCMap(text) {
  const map = new Map();
  // Code width: a codespace of <00> <FF> is one byte per glyph, <0000> <FFFF> two.
  const cs = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(text);
  map.bytes = cs ? Math.max(1, Math.round(cs[1].length / 2)) : 2;
  for (const block of text.match(/beginbfchar[\s\S]*?endbfchar/g) || []) {
    for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(m[1], 16), hexToStr(m[2]));
    }
  }
  for (const block of text.match(/beginbfrange[\s\S]*?endbfrange/g) || []) {
    // <lo> <hi> <dstStart>
    for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16), dst = parseInt(m[3], 16);
      for (let i = lo; i <= hi && i - lo < 65536; i++) map.set(i, String.fromCodePoint(dst + (i - lo)));
    }
    // <lo> <hi> [ <d1> <d2> ... ]
    for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g)) {
      const lo = parseInt(m[1], 16);
      const dsts = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((d) => hexToStr(d[1]));
      dsts.forEach((d, i) => map.set(lo + i, d));
    }
  }
  return map;
}

function hexToStr(hex) {
  let out = '';
  const h = hex.length % 4 ? hex.padStart(Math.ceil(hex.length / 4) * 4, '0') : hex;
  for (let i = 0; i < h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
  return out;
}

// Every ToUnicode CMap in the document, merged. This is a FALLBACK only: merging
// loses per-font scoping, and on 13 September 2026 the new Free Dish lineup
// proved that it matters — two subset fonts, same glyph codes, different
// characters, decoded to gibberish. Page-scoped decoding in extract() is the
// primary path; this map is used only for text drawn outside any resolvable font.
function unicodeMaps(pdf, objs) {
  const merged = new Map();
  const s = pdf.toString('latin1');
  for (const m of s.matchAll(/\/ToUnicode\s+(\d+)\s+(\d+)\s+R/g)) {
    const obj = objs.get(m[1] + ' ' + m[2]);
    if (!obj) continue;
    const raw = streamOf(obj);
    if (!raw) continue;
    const text = (inflate(raw) || raw).toString('latin1');
    for (const [k, v] of parseCMap(text)) if (!merged.has(k)) merged.set(k, v);
  }
  return merged;
}

// Pull the show-text operators out of a content stream. `fonts` maps a resource
// name (/F1) to that font's ToUnicode CMap; the current font is tracked through
// the Tf operator, because two subset fonts in one file routinely assign
// different characters to the same glyph code. The Free Dish lineup dated
// 05-06-2026 is exactly that case, and a merged map decodes it to gibberish.
function textFromContent(content, fonts, fallback) {
  const out = [];
  const s = content.toString('latin1');
  let cmap = fallback;
  const re = /\/([^\s/\[\]<>()]+)\s+-?[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ|\(((?:[^()\\]|\\.)*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|T\*|ET/g;
  for (const m of s.matchAll(re)) {
    if (m[1] !== undefined) { cmap = (fonts && fonts.get(m[1])) || fallback; continue; }
    if (m[0] === 'T*' || m[0] === 'ET') { out.push('\n'); continue; }
    if (m[2] !== undefined) {
      let line = '';
      for (const p of m[2].matchAll(/<([0-9A-Fa-f\s]+)>|\(((?:[^()\\]|\\.)*)\)|(-?\d+(?:\.\d+)?)/g)) {
        if (p[1] !== undefined) line += decodeHex(p[1], cmap);
        else if (p[2] !== undefined) line += decodeLiteral(p[2], cmap);
        else if (Number(p[3]) < -180) line += ' ';   // a wide kern is a space
      }
      out.push(line);
    } else if (m[3] !== undefined) out.push(decodeLiteral(m[3], cmap));
    else if (m[4] !== undefined) out.push(decodeHex(m[4], cmap));
  }
  return out.join('');
}

function decodeHex(hex, cmap) {
  const h = hex.replace(/\s+/g, '');
  const w = ((cmap && cmap.bytes) || 2) * 2;
  let out = '';
  for (let i = 0; i + w <= h.length; i += w) {
    const code = parseInt(h.slice(i, i + w), 16);
    out += cmap && cmap.has(code) ? cmap.get(code) : '';
  }
  return out;
}

function decodeLiteral(lit, cmap) {
  const s = lit.replace(/\\([nrtbf()\\])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || c))
    .replace(/\\(\d{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  if (!cmap || !cmap.size) return s;
  let out = '';
  for (const ch of s) out += cmap.has(ch.charCodeAt(0)) ? cmap.get(ch.charCodeAt(0)) : ch;
  return out;
}

/**
 * @returns { text, pages, needsOcr, chars }
 *   needsOcr is true when the file carries no usable text layer, which is the
 *   case for the scanned Free Dish auction notices.
 */
function refs(str) { return [...String(str).matchAll(/(\d+)\s+(\d+)\s+R/g)].map((m) => m[1] + ' ' + m[2]); }

// The /Font resource dictionary visible to a page: inline, behind a /Resources
// reference, behind a /Font reference, or inherited from a parent /Pages node.
function pageFonts(obj, objs, depth = 0) {
  if (!obj || depth > 8) return null;
  const raw = obj.raw.toString('latin1');
  let fontDict = null;
  const inline = /\/Font\s*<<([\s\S]*?)>>/.exec(raw);
  if (inline) fontDict = inline[1];
  else {
    const fref = /\/Font\s+(\d+)\s+(\d+)\s+R/.exec(raw);
    if (fref) { const fo = objs.get(fref[1] + ' ' + fref[2]); if (fo) fontDict = fo.raw.toString('latin1'); }
    else {
      const rref = /\/Resources\s+(\d+)\s+(\d+)\s+R/.exec(raw);
      if (rref) return pageFonts(objs.get(rref[1] + ' ' + rref[2]), objs, depth + 1);
      const parent = /\/Parent\s+(\d+)\s+(\d+)\s+R/.exec(raw);
      if (parent) return pageFonts(objs.get(parent[1] + ' ' + parent[2]), objs, depth + 1);
    }
  }
  if (!fontDict) return null;
  const map = new Map();
  for (const m of fontDict.matchAll(/\/([^\s/\[\]<>()]+)\s+(\d+)\s+(\d+)\s+R/g)) map.set(m[1], m[2] + ' ' + m[3]);
  return map;
}

const cmapCache = new WeakMap();
function cmapForFont(fontKey, objs) {
  const fo = objs.get(fontKey);
  if (!fo) return null;
  if (cmapCache.has(fo)) return cmapCache.get(fo);
  const tu = /\/ToUnicode\s+(\d+)\s+(\d+)\s+R/.exec(fo.raw.toString('latin1'));
  let cmap = null;
  if (tu) {
    const co = objs.get(tu[1] + ' ' + tu[2]);
    const raw = co && streamOf(co);
    if (raw) cmap = parseCMap((inflate(raw) || raw).toString('latin1'));
  }
  cmapCache.set(fo, cmap);
  return cmap;
}

/**
 * @returns { text, pages, needsOcr, chars }
 *   needsOcr is true when the file carries no usable text layer, which is the
 *   case for the scanned Free Dish auction notices.
 */
function extract(pdf) {
  const objs = objects(pdf);
  const merged = unicodeMaps(pdf, objs);   // fallback only, for text drawn outside any page font
  const parts = [];

  // Page-scoped decoding: each page's content streams, decoded with that page's fonts.
  const pages = [...objs.values()].filter((o) => /\/Type\s*\/Page\b(?!s)/.test(o.raw.toString('latin1')));
  for (const page of pages) {
    const raw = page.raw.toString('latin1');
    const fmap = pageFonts(page, objs) || new Map();
    const fonts = new Map();
    for (const [name, key] of fmap) { const c = cmapForFont(key, objs); if (c) fonts.set(name, c); }
    const cm = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(raw);
    for (const key of cm ? refs(cm[1]) : []) {
      const co = objs.get(key);
      const data = co && streamOf(co) && inflate(streamOf(co));
      if (data) parts.push(textFromContent(data, fonts, merged));
    }
  }

  // Files whose page tree could not be followed fall back to every text-bearing stream.
  if (!parts.join('').trim()) {
    for (const obj of objs.values()) {
      const r = streamOf(obj);
      if (!r) continue;
      const data = inflate(r);
      if (!data) continue;
      const t = data.toString('latin1');
      if (!/\bBT\b/.test(t) || !/(TJ|Tj)\b/.test(t)) continue;
      parts.push(textFromContent(data, null, merged));
    }
  }

  const text = parts.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const printable = text.replace(/\s/g, '').length;
  return {
    text,
    pages: pages.length || parts.length,
    chars: printable,
    // A handful of characters means glyphs drawn without a ToUnicode map, which
    // is indistinguishable from a scan for our purposes: it needs OCR.
    needsOcr: printable < 200,
  };
}

module.exports = { extract, parseCMap };
