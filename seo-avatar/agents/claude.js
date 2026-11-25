// Claude API client + Project Brain loader for the server build.
// When an Anthropic API key is configured (Settings or env ANTHROPIC_API_KEY)
// the content sub-agents send their full expert-persona prompt to Claude, which
// becomes the primary writer. The Project Brain — a folder of brand documents on
// disk (seo-avatar/brain/) plus any pasted brand knowledge — is read here and
// injected into every prompt so it is strictly adhered to in every action.
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { getSetting } = require('../db');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');

function apiKey() {
  return getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY || '';
}

// map friendly names / stray-space typos to canonical Anthropic model IDs
const MODEL_ALIASES = {
  'opus': 'claude-opus-4-8', 'opus 4.8': 'claude-opus-4-8', 'claude-opus 4.8': 'claude-opus-4-8', 'claude opus 4.8': 'claude-opus-4-8', 'claude-opus-4.8': 'claude-opus-4-8',
  'sonnet': 'claude-sonnet-5', 'sonnet 5': 'claude-sonnet-5', 'claude sonnet 5': 'claude-sonnet-5',
  'haiku': 'claude-haiku-4-5-20251001', 'haiku 4.5': 'claude-haiku-4-5-20251001',
  'fable': 'claude-fable-5', 'fable 5': 'claude-fable-5'
};
function getModel() {
  const m = (getSetting('anthropic_model') || process.env.ANTHROPIC_MODEL || 'claude-sonnet-5').trim();
  return MODEL_ALIASES[m.toLowerCase()] || m;
}

// One raw Messages API call → { text, stopReason } (or null on error).
function raw(system, msgs, maxTokens = 8000) {
  const key = apiKey();
  if (!key) return Promise.resolve(null);
  const body = JSON.stringify({ model: getModel(), max_tokens: maxTokens, system, messages: msgs });
  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 600000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const text = json.content?.map(c => c.text || '').join('') || '';
          resolve(text ? { text, stopReason: json.stop_reason } : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(body);
    req.end();
  });
}
// Single-shot text (used for short outputs like the meta JSON).
async function ask(system, user, maxTokens = 8000) {
  const r = await raw(system, [{ role: 'user', content: user }], maxTokens);
  return r ? r.text : null;
}
// Complete long content WITHOUT truncation: if the model stops at the per-call
// output limit, ask it to continue seamlessly and stitch the parts together —
// supports very long pieces (20,000+ words) regardless of any single-call cap.
async function complete(system, user, opts = {}) {
  if (!apiKey()) return null;
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    const r = await raw(system, msgs, perCall);
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: 'Continue the piece from exactly where you stopped. Do not repeat or re-introduce anything already written, do not restart — continue seamlessly until the entire piece is complete, including any remaining sections (FAQs, interlinking table, projected optimization score). When fully finished, stop.' });
  }
  return full;
}

// Extract the first JSON object/array from a model response.
function parseJSON(text) {
  if (!text) return null;
  const m = text.match(/```json\s*([\s\S]*?)```/) || text.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
  try { return JSON.parse(m ? m[1] : text); } catch { return null; }
}

/* ---------- Project Brain folder reader (seo-avatar/brain/) ------------------
   Text files are read directly; Office files (.docx/.pptx/.xlsx) are ZIPs whose
   XML parts are inflated with Node's zlib and stripped to text. */
function xmlToText(xml) {
  return String(xml).replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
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
function walk(dir, acc = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
// Returns the combined Project Brain text (folder on disk + pasted setting), capped.
function getBrain() {
  const chunks = [];
  for (const f of walk(BRAIN_DIR)) {
    const nm = f.toLowerCase(); const rel = path.relative(BRAIN_DIR, f);
    try {
      if (/\.(txt|md|markdown|csv|tsv|json|html?|xml|log|rtf)$/.test(nm)) {
        const t = fs.readFileSync(f, 'utf8').trim(); if (t) chunks.push(`--- ${rel} ---\n${t}`);
      } else if (/\.(docx|pptx|xlsx)$/.test(nm)) {
        const t = officeText(fs.readFileSync(f), nm); if (t) chunks.push(`--- ${rel} ---\n${t}`);
      }
    } catch { /* skip unreadable */ }
  }
  const pasted = (getSetting('project_brain') || '').trim();
  if (pasted) chunks.push(`--- pasted brand knowledge ---\n${pasted}`);
  let brain = chunks.join('\n\n');
  if (brain.length > 60000) brain = brain.slice(0, 60000);
  return brain;
}

module.exports = { hasKey: () => !!apiKey(), ask, complete, parseJSON, getModel, getBrain, BRAIN_DIR };
