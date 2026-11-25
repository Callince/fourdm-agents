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
const { db, getSetting } = require('../db');

// The local server runs from any cwd (the dashboard starts it), so resolve from this file.
const BRAIN_DIR = path.join(__dirname, '..', 'brain');

// Env only — see the note in dataforseo.js creds(). Sync, so hasKey() stays sync.
function apiKey() {
  return process.env.ANTHROPIC_API_KEY || '';
}

// Friendly names -> canonical Anthropic model IDs.
const MODEL_ALIASES = {
  'opus': 'claude-opus-4-8', 'opus 4.8': 'claude-opus-4-8',
  'sonnet': 'claude-sonnet-5', 'sonnet 5': 'claude-sonnet-5',
  'haiku': 'claude-haiku-4-5-20251001', 'haiku 4.5': 'claude-haiku-4-5-20251001',
  'fable': 'claude-fable-5', 'fable 5': 'claude-fable-5'
};
// Match on alphanumerics only, so punctuation typos resolve instead of 404ing at the
// API. The stored value was "claude-opus4.8" (missing a hyphen) -> claudeopus48 ->
// matches canonical claude-opus-4-8. Unknown IDs pass through verbatim so a genuinely
// new model id still works.
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIAS_BY_NORM = new Map();
for (const [k, v] of Object.entries(MODEL_ALIASES)) ALIAS_BY_NORM.set(norm(k), v);
for (const v of new Set(Object.values(MODEL_ALIASES))) ALIAS_BY_NORM.set(norm(v), v);

async function getModel() {
  const m = (process.env.ANTHROPIC_MODEL || await getSetting('anthropic_model') || 'claude-sonnet-5').trim();
  return ALIAS_BY_NORM.get(norm(m)) || m;
}

// One raw Messages API call → { text, stopReason } (or null on error).
// Returning null on failure is kept for callers' sake, but the reason is now logged
// rather than discarded: a 404 bad-model, a 401, and a 429 all produced an identical
// silent null, so content.js retried a permanently-broken key three times and reported
// "check your API key and model" for every possible cause.
async function raw(system, msgs, maxTokens = 8000) {
  const key = apiKey();
  if (!key) return null;
  const model = await getModel();
  const body = JSON.stringify({ model, max_tokens: maxTokens, system, messages: msgs });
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
        let json;
        try { json = JSON.parse(data); }
        catch {
          console.error(`[claude] HTTP ${res.statusCode} — non-JSON response: ${data.slice(0, 200)}`);
          return resolve(null);
        }
        const text = json.content?.map(c => c.text || '').join('') || '';
        if (!text) {
          const detail = json.error ? `${json.error.type}: ${json.error.message}` : JSON.stringify(json).slice(0, 200);
          console.error(`[claude] HTTP ${res.statusCode} — no content. model=${model} ${detail}`);
          // Return the reason, don't discard it. A usage-limit block, a bad model id and a
          // rate-limit are three different problems with three different fixes, and callers
          // that only see null report the same unhelpful message for all of them.
          // retryable: 429 and 5xx are worth another attempt; a 400/401 never is.
          return resolve({ error: detail, status: res.statusCode, retryable: res.statusCode === 429 || res.statusCode >= 500 });
        }
        resolve({ text, stopReason: json.stop_reason });
      });
    });
    req.on('error', e => { console.error(`[claude] request error: ${e.message}`); resolve(null); });
    req.on('timeout', () => { req.destroy(); console.error('[claude] request timed out after 600s'); resolve(null); });
    req.write(body);
    req.end();
  });
}
// Single-shot text (used for short outputs like the meta JSON).
async function ask(system, user, maxTokens = 8000) {
  const r = await raw(system, [{ role: 'user', content: user }], maxTokens);
  return r && !r.error ? r.text : null;   // r.error -> r.text is undefined; the log has the reason
}
// Complete long content WITHOUT truncation: if the model stops at the per-call
// output limit, ask it to continue seamlessly and stitch the parts together —
// supports very long pieces (20,000+ words) regardless of any single-call cap.
// Shared so the workflow's continuation loop sends the identical prompt — two copies of
// this string would drift.
const CONTINUE_PROMPT = 'Continue the piece from exactly where you stopped. Do not repeat or re-introduce anything already written, do not restart — continue seamlessly until the entire piece is complete, including any remaining sections (FAQs, interlinking table, projected optimization score). When fully finished, stop.';

async function complete(system, user, opts = {}) {
  if (!apiKey()) return null;
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    const r = await raw(system, msgs, perCall);
    if (!r || r.error) return full || null;   // mid-stitch failure keeps what we have
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: CONTINUE_PROMPT });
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
    // Skip dotfiles, and macOS AppleDouble sidecars in particular. "._README.md" matches
    // the markdown extension test below, so it was being read as text and pasted into
    // every prompt — 4KB of binary that rendered as ~4,000 non-printable control
    // characters, silently doubling the Project Brain and burning tokens on garbage.
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
// Returns the combined Project Brain text (folder on disk + pasted setting), capped.
// Assembled in layers, least to most specific:
//   1. brain/ on disk        — repo-committed docs (read-only once deployed)
//   2. pasted setting        — the global text box
//   3. brain_docs, shared    — uploaded, project_id NULL: house style, writing rules
//   4. brain_docs, project   — uploaded for THIS project: the client's own brand
//
// Project layers come last so that when the cap bites it is the shared base that gets
// truncated, not the client's own brand. Pass projectId to get the overlay; omit it for
// the shared base alone.
async function getBrain(projectId = null) {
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

  const pasted = (await getSetting('project_brain') || '').trim();
  if (pasted) chunks.push(`--- pasted brand knowledge ---\n${pasted}`);

  const shared = await db.prepare('SELECT name, text FROM brain_docs WHERE project_id IS NULL ORDER BY id').all();
  for (const d of shared) chunks.push(`--- shared: ${d.name} ---\n${d.text}`);

  if (projectId != null) {
    const own = await db.prepare('SELECT name, text FROM brain_docs WHERE project_id = ? ORDER BY id').all(projectId);
    for (const d of own) chunks.push(`--- project document: ${d.name} ---\n${d.text}`);
  }

  let brain = chunks.join('\n\n');
  if (brain.length > 60000) brain = brain.slice(0, 60000);
  return brain;
}

// Ready-to-append Brain block for a prompt, or '' when there is no brand knowledge.
//
// Defined once and shared so the adherence instruction cannot drift between call sites.
// This now reaches the STRATEGY agents (selection, clustering, narratives), not just the
// writer: which keywords to chase, how clusters are named, and what angle a narrative
// takes are all brand decisions, and were previously made with no brand context at all.
async function brainBlock(projectId, limit = 6000) {
  const brain = await getBrain(projectId);
  if (!brain) return '';
  return `\n\nPROJECT BRAIN — the brand's own authoritative knowledge. Strictly adhere to it ` +
         `(positioning, tone of voice, claims, product names). Where it conflicts with generic ` +
         `best practice, the Project Brain wins:\n"""${brain.slice(0, limit)}"""`;
}

module.exports = {
  hasKey: () => !!apiKey(), ask, complete, parseJSON, getModel, getBrain, brainBlock, BRAIN_DIR,
  // Office (.docx/.pptx/.xlsx) -> plain text. Exported so uploads extract with the same
  // hand-rolled ZIP+XML parser the brain/ folder reader has always used — one extractor,
  // one set of quirks.
  officeText,
  // One API call. Exported so a workflow can own the continuation loop and make each call
  // its own step — complete()'s internal loop is up to 21 sequential calls at up to 600s,
  // which exceeds the 800s Vercel step ceiling if run as a single step.
  raw,
  CONTINUE_PROMPT
};
