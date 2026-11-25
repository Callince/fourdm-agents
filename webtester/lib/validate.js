// Machine checks on the Builder's code, before a developer ever sees it.
//
// Honest about its reach: JavaScript is compiled by Node (`node --check`), JSON
// and JSON-LD are parsed, and CSS, HTML, Liquid, Twig, nginx and .htaccess get
// structural checks (balanced braces/tags/blocks, well-formed declarations and
// directives). JSX/TSX, PHP and SCSS are checked for balance only, and the
// report says so — "validated" never means more than was actually checked.
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'rect', 'line', 'polygon', 'polyline', 'ellipse', 'use', 'stop']);

function balance(code, pairs = { '{': '}', '(': ')', '[': ']' }) {
  const closeOf = Object.fromEntries(Object.entries(pairs).map(([o, c]) => [c, o]));
  const st = [];
  let q = null, line = 1, esc = false, lineComment = false, block = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i], n = code[i + 1];
    if (c === '\n') { line++; lineComment = false; }
    if (lineComment) continue;
    if (block) { if (c === '*' && n === '/') { block = false; i++; } continue; }
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
    if (c === '/' && n === '*') { block = true; i++; continue; }
    if (c === '/' && n === '/' && code[i - 1] !== ':') { lineComment = true; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (pairs[c]) st.push({ c, line });
    else if (closeOf[c]) {
      const top = st.pop();
      if (!top || top.c !== closeOf[c]) return `unbalanced "${c}" on line ${line}${top ? ` (expected the "${pairs[top.c]}" for line ${top.line})` : ''}`;
    }
  }
  if (q) return `unterminated ${q} string`;
  if (block) return 'unterminated /* comment */';
  if (st.length) return `"${st[st.length - 1].c}" opened on line ${st[st.length - 1].line} is never closed`;
  return null;
}

function checkCSS(code) {
  const b = balance(code, { '{': '}', '(': ')' });
  if (b) return { ok: false, level: 'structure', error: b };
  const body = code.replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [];
  for (const m of body.matchAll(/\{([^{}]*)\}/g)) {
    for (const decl of m[1].split(';').map(s => s.trim()).filter(Boolean)) {
      if (!/^--?[\w-]+\s*:|^[a-z-]+\s*:/i.test(decl) && !/^@/.test(decl)) bad.push(decl.slice(0, 60));
    }
  }
  return bad.length ? { ok: false, level: 'declarations', error: `malformed declaration(s): ${bad.slice(0, 3).join(' | ')}` } : { ok: true, level: 'structure + declarations' };
}

function checkHTML(code) {
  const src = code.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '<$1></$1>');
  const st = [];
  for (const m of src.matchAll(/<\/?([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)) {
    const tag = m[1].toLowerCase(), closing = m[0][1] === '/', self = m[2] === '/';
    if (VOID.has(tag) || self) continue;
    if (!closing) st.push(tag);
    else {
      const i = st.lastIndexOf(tag);
      if (i < 0) return { ok: false, level: 'tags', error: `</${tag}> closes nothing` };
      if (i !== st.length - 1) return { ok: false, level: 'tags', error: `<${st[st.length - 1]}> is not closed before </${tag}>` };
      st.pop();
    }
  }
  if (st.length) return { ok: false, level: 'tags', error: `<${st[st.length - 1]}> is never closed` };
  for (const m of code.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { JSON.parse(m[1]); } catch (e) { return { ok: false, level: 'JSON-LD', error: `JSON-LD does not parse: ${e.message}` }; }
  }
  return { ok: true, level: 'tag balance' + (/ld\+json/.test(code) ? ' + JSON-LD parse' : '') };
}

function checkJS(code) {
  const f = path.join(os.tmpdir(), `wt-check-${process.pid}-${Date.now()}.js`);
  try {
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, ['--check', f], { timeout: 15000 });
    if (r.status === 0) return { ok: true, level: 'compiled by Node (syntax)' };
    const msg = String(r.stderr || '').split('\n').filter(l => l.trim() && !l.includes(f)).slice(0, 3).join(' ');
    // ES-module syntax fails a CommonJS check; retry as a module before failing.
    if (/import|export/.test(msg)) {
      const m = f.replace(/\.js$/, '.mjs'); fs.renameSync(f, m);
      const r2 = spawnSync(process.execPath, ['--check', m], { timeout: 15000 });
      try { fs.unlinkSync(m); } catch { /* gone */ }
      if (r2.status === 0) return { ok: true, level: 'compiled by Node as an ES module (syntax)' };
    }
    return { ok: false, level: 'syntax', error: msg.slice(0, 300) };
  } finally { try { fs.unlinkSync(f); } catch { /* gone */ } }
}

function checkTemplate(code, open, close) {
  const st = [];
  for (const m of code.matchAll(/\{%-?\s*(\w+)[^%]*-?%\}/g)) {
    const t = m[1];
    if (open.includes(t)) st.push(t);
    else if (close[t]) { const top = st.pop(); if (top !== close[t]) return { ok: false, level: 'blocks', error: `{% ${t} %} does not match {% ${top || 'nothing'} %}` }; }
  }
  if (st.length) return { ok: false, level: 'blocks', error: `{% ${st[st.length - 1]} %} is never closed` };
  const h = checkHTML(code.replace(/\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g, ''));
  return h.ok ? { ok: true, level: 'template blocks + tag balance' } : h;
}

function checkHtaccess(code) {
  for (const [i, raw] of code.split('\n').entries()) {
    const l = raw.trim(); if (!l || l.startsWith('#')) continue;
    if (/^RewriteRule\s/i.test(l) && l.split(/\s+/).length < 3) return { ok: false, level: 'directives', error: `line ${i + 1}: RewriteRule needs a pattern and a substitution` };
    if (/^RewriteCond\s/i.test(l) && l.split(/\s+/).length < 3) return { ok: false, level: 'directives', error: `line ${i + 1}: RewriteCond needs a test string and a condition` };
    if (/^Redirect(Match)?\s/i.test(l) && l.split(/\s+/).length < 3) return { ok: false, level: 'directives', error: `line ${i + 1}: Redirect needs a path and a target` };
  }
  const opens = (code.match(/<(IfModule|FilesMatch|Files|Directory|Location)\b/gi) || []).length, closes = (code.match(/<\/(IfModule|FilesMatch|Files|Directory|Location)>/gi) || []).length;
  return opens === closes ? { ok: true, level: 'directive shape + block balance' } : { ok: false, level: 'blocks', error: `${opens} <Block> openings vs ${closes} closings` };
}

function checkNginx(code) {
  const b = balance(code, { '{': '}' });
  if (b) return { ok: false, level: 'structure', error: b };
  for (const [i, raw] of code.split('\n').entries()) {
    const l = raw.replace(/#.*/, '').trim();
    if (l && !/[;{}]$/.test(l)) return { ok: false, level: 'directives', error: `line ${i + 1} does not end in ";" or a brace: ${l.slice(0, 60)}` };
  }
  return { ok: true, level: 'brace balance + directive terminators' };
}

function langOf(lang, file) {
  const s = `${lang || ''} ${file || ''}`.toLowerCase();
  if (/json-?ld|\.jsonld|ld\+json/.test(s)) return 'jsonld';
  if (/\.json\b|^json/.test(s)) return 'json';
  if (/htaccess|apache/.test(s)) return 'htaccess';
  if (/nginx|\.conf\b/.test(s)) return 'nginx';
  if (/liquid/.test(s)) return 'liquid';
  if (/twig|nunjucks|njk|jinja/.test(s)) return 'twig';
  if (/tsx|jsx|typescript|\.ts\b|vue|svelte|astro/.test(s)) return 'jsx';
  if (/javascript|\.m?js\b|^js/.test(s)) return 'js';
  if (/scss|sass|less/.test(s)) return 'scss';
  if (/css/.test(s)) return 'css';
  if (/php/.test(s)) return 'php';
  if (/html|\.htm|markup|xml/.test(s)) return 'html';
  return 'text';
}

function check(code, lang, file) {
  if (!code || !String(code).trim()) return { ok: true, level: 'nothing to check (deletion or instruction only)' };
  const L = langOf(lang, file);
  switch (L) {
    case 'js': return checkJS(code);
    case 'json': case 'jsonld': { const src = code.replace(/^\s*<script[^>]*>|<\/script>\s*$/gi, ''); try { JSON.parse(src); return { ok: true, level: 'parsed as JSON' }; } catch (e) { return { ok: false, level: 'JSON', error: e.message }; } }
    case 'css': return checkCSS(code);
    case 'scss': { const b = balance(code, { '{': '}', '(': ')' }); return b ? { ok: false, level: 'structure', error: b } : { ok: true, level: 'brace balance only (SCSS is not compiled here)' }; }
    case 'html': return checkHTML(code);
    case 'liquid': return checkTemplate(code, ['if', 'unless', 'for', 'case', 'capture', 'form', 'paginate', 'comment', 'schema', 'style', 'javascript'], { endif: 'if', endunless: 'unless', endfor: 'for', endcase: 'case', endcapture: 'capture', endform: 'form', endpaginate: 'paginate', endcomment: 'comment', endschema: 'schema', endstyle: 'style', endjavascript: 'javascript' });
    case 'twig': return checkTemplate(code, ['if', 'for', 'block', 'macro', 'set', 'embed'], { endif: 'if', endfor: 'for', endblock: 'block', endmacro: 'macro', endset: 'set', endembed: 'embed' });
    case 'htaccess': return checkHtaccess(code);
    case 'nginx': return checkNginx(code);
    case 'jsx': case 'php': { const b = balance(code); return b ? { ok: false, level: 'structure', error: b } : { ok: true, level: `bracket balance only (${L.toUpperCase()} is not compiled here — run your build)` }; }
    default: return { ok: true, level: 'not machine-checkable (plain text/instructions)' };
  }
}

// Does the "find this" snippet really exist in the file it claims to be in?
const squash = s => String(s || '').replace(/\s+/g, ' ').trim();
function anchorFound(anchor, sources) {
  if (!anchor || !anchor.trim()) return { found: null };
  const a = squash(anchor);
  for (const s of sources) {
    if (!s || !s.content) continue;
    if (s.content.includes(anchor)) return { found: true, exact: true, in: s.name };
    if (squash(s.content).includes(a)) return { found: true, exact: false, in: s.name };
  }
  return { found: false };
}

module.exports = { check, anchorFound, langOf, balance };
