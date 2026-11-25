// Making the generated code read like a person wrote it.
//
// The HTML and CSS this app emits is handed to a developer to implement, so it
// has to look like something a developer would have written: one declaration to
// a line, one element to a line, consistent indentation, blank lines where a
// human would leave one. Templates cannot be relied on to produce that — they
// are written for readability of the GENERATOR, not of its output — so the
// output goes through these two formatters on the way out.
//
// Both are deliberately conservative. A formatter that rearranges what it does
// not understand corrupts the thing it was meant to tidy, so anything
// unrecognised is passed through exactly as it arrived.
'use strict';

const INDENT = '  ';

/* Elements that sit on their own line and open a new level of indentation.
   Everything else is treated as inline and left inside its parent's line, which
   is what keeps sentences, links and emphasis from being broken apart. */
const BLOCK = new Set(['html', 'head', 'body', 'header', 'footer', 'main', 'nav', 'section',
  'article', 'aside', 'div', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody',
  'tfoot', 'tr', 'td', 'th', 'form', 'fieldset', 'figure', 'figcaption', 'details', 'summary',
  'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'script', 'style', 'noscript',
  'picture', 'video', 'audio', 'template', 'label', 'select', 'button', 'svg']);

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr']);

/* Elements whose contents are not whitespace-tolerant, or whose internals this
   formatter has no business rearranging. They are emitted on one line. */
const OPAQUE = new Set(['pre', 'textarea', 'script', 'style', 'svg']);

/* Re-indent an HTML document.
 *
 * Recursive rather than a flat depth counter, because the thing that makes
 * generated markup unreadable is not the indentation — it is that everything
 * is on one line, or that everything is on its own line. A person writes
 * `<h2>Title</h2>` and `<p>Some <a href="x">link</a> text.</p>` on one line,
 * and only breaks an element across lines when it contains other blocks. That
 * is the rule implemented here.
 *
 * Inline elements are never broken: an <a> is part of the sentence it sits in.
 * An opaque element — inline SVG, a script — is moved but never rearranged.
 */
const ONE_LINE_MAX = 118;

function html(src) {
  const out = [];
  walk(String(src == null ? '' : src), 0, out);
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function walk(text, depth, out) {
  const pad = INDENT.repeat(Math.max(0, depth));
  const line = s => { const t = s.trim(); if (t) out.push(pad + t); };
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) { line(squash(text.slice(i))); break; }
    if (lt > i) line(squash(text.slice(i, lt)));

    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt);
      const stop = end === -1 ? text.length : end + 3;
      if (out.length && out[out.length - 1] !== '') out.push('');
      line(text.slice(lt, stop));
      i = stop;
      continue;
    }
    if (text.startsWith('<!', lt)) {                       // doctype
      const gt = text.indexOf('>', lt);
      const stop = gt === -1 ? text.length : gt + 1;
      line(text.slice(lt, stop));
      i = stop;
      continue;
    }

    const gt = findTagEnd(text, lt);
    if (gt === -1) { line(text.slice(lt)); break; }
    const open = text.slice(lt, gt + 1);
    const name = tagName(open);

    // A stray closing tag at this level: emit it and carry on rather than
    // guessing at what the author meant.
    if (open.startsWith('</')) { line(open); i = gt + 1; continue; }

    if (VOID.has(name) || open.endsWith('/>')) { line(open); i = gt + 1; continue; }

    const close = findClose(text, name, gt + 1);
    const inner = text.slice(gt + 1, close - (`</${name}>`.length));
    const closeTag = text.slice(close - (`</${name}>`.length), close);

    if (OPAQUE.has(name)) {
      out.push(...shift(text.slice(lt, close), pad));
      i = close;
      continue;
    }

    // Inline elements, and blocks whose content is only text and inline
    // elements, stay on one line — the way they would be typed.
    const oneLine = `${open}${squash(inner)}${closeTag}`;
    if (!BLOCK.has(name) || (!hasBlockChild(inner) && pad.length + oneLine.length <= ONE_LINE_MAX)) {
      line(oneLine);
      i = close;
      continue;
    }

    line(open);
    walk(inner, depth + 1, out);
    line(closeTag);
    i = close;
  }
}

const squash = t => String(t).replace(/\s+/g, ' ');
const BLOCK_TAG = new RegExp(`<(${[...BLOCK].join('|')})[\\s>/]`, 'i');
const hasBlockChild = inner => BLOCK_TAG.test(inner);

/* Move a block to a new column without touching anything inside it. */
function shift(block, pad) {
  const lines = block.split('\n');
  if (lines.length === 1) return [pad + block.trim()];
  return lines.map((l, j) => (j === 0 ? pad + l.trim() : pad + l.replace(/^\s+/, '')));
}

/* The end of a tag, skipping over > characters that sit inside an attribute. */
function findTagEnd(text, from) {
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '>') return i;
  }
  return -1;
}

const tagName = tag => (/^<\/?\s*([a-zA-Z][\w:-]*)/.exec(tag) || [, ''])[1].toLowerCase();

/* The index just past the matching close tag, counting nested opens of the same
   name so a <div> inside a <div> does not end the outer one early. Returns the
   end of the text when the document never closes it, which is the only sane
   answer for markup this formatter did not write. */
function findClose(text, name, from) {
  const open = new RegExp(`<${name}[\\s>/]`, 'gi');
  const close = new RegExp(`</${name}\\s*>`, 'gi');
  let depth = 1;
  let i = from;
  while (depth > 0 && i < text.length) {
    open.lastIndex = i; close.lastIndex = i;
    const o = open.exec(text), c = close.exec(text);
    if (!c) return text.length;
    if (o && o.index < c.index) { depth++; i = o.index + 1; continue; }
    depth--;
    i = c.index + c[0].length;
  }
  return i;
}

/* Re-format a stylesheet.
 *
 *   • one declaration to a line
 *   • one selector to a line when a rule has several
 *   • a blank line between rules, none after a comment that introduces one
 *   • nested at-rules indented
 *
 * Values are never touched: a shorthand, a clamp(), a gradient or a
 * color-mix() comes out character for character as it went in.
 */
function css(src) {
  const text = String(src == null ? '' : src);
  const out = [];
  let depth = 0;
  let buf = '';
  let i = 0;
  let lastWasComment = false;

  const pad = () => INDENT.repeat(depth);
  /* `color:red` is minifier output; `color: red` is what a person types. The
     split is on the FIRST colon only, so a value containing one — a data URI,
     a media query inside a value — survives intact. */
  const spaceAfterColon = d => {
    const at = d.indexOf(':');
    if (at < 1) return d;
    const prop = d.slice(0, at).trim();
    if (!/^[-\w]+$/.test(prop)) return d;
    return `${prop}: ${d.slice(at + 1).trim()}`;
  };
  const flushDecl = () => {
    const d = buf.trim();
    buf = '';
    if (d) out.push(pad() + spaceAfterColon(d) + ';');
  };

  while (i < text.length) {
    // A comment is kept on its own line, and introduces whatever follows it.
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      const before = buf.trim();
      buf = '';
      if (before) out.push(pad() + before + ';');
      if (out.length && out[out.length - 1] !== '' && !lastWasComment) out.push('');
      const lines = text.slice(i, stop).split('\n');
      out.push(pad() + lines[0].trim());
      for (const line of lines.slice(1)) out.push(line === '' ? '' : pad() + line);
      lastWasComment = true;
      i = stop;
      continue;
    }

    const ch = text[i];

    if (ch === '{') {
      const head = buf.trim().replace(/\s+/g, ' ');
      buf = '';
      if (out.length && out[out.length - 1] !== '' && !lastWasComment && !/\{$/.test(out[out.length - 1])) out.push('');
      // Several selectors read better one to a line, the way a person writes
      // them — but not inside a value-like head such as @media (min-width: …).
      const parts = head.startsWith('@') ? [head] : head.split(',').map(x => x.trim()).filter(Boolean);
      parts.forEach((sel, j) => out.push(pad() + sel + (j === parts.length - 1 ? ' {' : ',')));
      depth++;
      lastWasComment = false;
      i++;
      continue;
    }

    if (ch === '}') {
      flushDecl();
      depth = Math.max(0, depth - 1);
      out.push(pad() + '}');
      lastWasComment = false;
      i++;
      continue;
    }

    if (ch === ';' && !inParens(buf)) { flushDecl(); lastWasComment = false; i++; continue; }

    if (ch === '\n' && !buf.trim()) { i++; continue; }
    buf += ch === '\n' ? ' ' : ch;
    i++;
  }
  flushDecl();

  // Collapse the runs of blank lines the rules above can leave behind.
  const tidy = [];
  for (const line of out) {
    if (line === '' && (tidy.length === 0 || tidy[tidy.length - 1] === '')) continue;
    tidy.push(line);
  }
  while (tidy.length && tidy[0] === '') tidy.shift();
  return tidy.join('\n') + '\n';
}

/* A semicolon inside brackets belongs to the value, not to the declaration —
   data: URIs and some gradient syntaxes contain them. */
function inParens(buf) {
  let n = 0;
  for (const ch of buf) { if (ch === '(') n++; else if (ch === ')') n--; }
  return n > 0;
}

/* A banner comment of the kind a developer writes above a section of a
   stylesheet, so the generated file has the same signposts a hand-written one
   would. */
function banner(title, note) {
  const rule = '='.repeat(Math.max(10, 70 - title.length));
  const body = note ? note.split('\n').map(l => '   ' + l).join('\n') + '\n' : '';
  return `\n/* ${title} ${rule}\n\n${body}   ${'='.repeat(70)} */\n`;
}

module.exports = { html, css, banner, BLOCK, VOID, OPAQUE };
