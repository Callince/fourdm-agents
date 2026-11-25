// Claude Messages API client + Project Brain loader for Social Team.
// Each agent in the pipeline is bound to a specific model per the architecture
// spec (Sonnet 5 / Opus 5 / Fable 5). Provide an Anthropic API key in Settings
// (or ANTHROPIC_API_KEY) to run live; without one, agents fall back to demo mode.
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { getSetting } = require('../db');

const BRAIN_DIR = path.join(__dirname, '..', 'brain');

function apiKey() {
  return getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY || '';
}

// Last API error message (e.g. billing / rate-limit) — surfaced to the UI so a
// failed live run explains itself instead of silently degrading.
let lastError = null;
const getLastError = () => lastError;

// Canonical Anthropic model IDs (also accept friendly names / stray-space typos).
const MODEL_ALIASES = {
  'opus': 'claude-opus-4-8', 'opus 5': 'claude-opus-5', 'opus 4.8': 'claude-opus-4-8',
  'claude opus 5': 'claude-opus-5', 'claude-opus-5': 'claude-opus-5',
  'sonnet': 'claude-sonnet-5', 'sonnet 5': 'claude-sonnet-5', 'claude sonnet 5': 'claude-sonnet-5',
  'haiku': 'claude-haiku-4-5-20251001', 'haiku 4.5': 'claude-haiku-4-5-20251001',
  'fable': 'claude-fable-5', 'fable 5': 'claude-fable-5', 'claude fable 5': 'claude-fable-5'
};
function canon(name) {
  const m = String(name || '').trim();
  return MODEL_ALIASES[m.toLowerCase()] || m;
}

// Per-agent model assignments, exactly as specified in the architecture brief.
// Agents can be overridden individually via a `model_<agentKey>` setting.
const AGENT_MODELS = {
  form:           'claude-sonnet-5', // Agent 1
  brand_research: 'claude-opus-5',   // Agent 2
  objective:      'claude-sonnet-5', // Agent 3
  audit_brand:    'claude-sonnet-5', // Agent 4
  audit_comp:     'claude-sonnet-5', // Agent 5
  algorithm:      'claude-opus-5',   // Agent 6
  strategy:       'claude-opus-5',   // Agent 7 (was Fable 5 — not available on key)
  big_ideas:      'claude-opus-5',   // Agent 8 (was Fable 5 — not available on key)
  small_ideas:    'claude-opus-5'    // Agent 9 (was Fable 5 — not available on key)
};

// Resolve the model for a given agent key (setting override → spec default → sonnet).
function modelFor(agentKey) {
  const override = getSetting(`model_${agentKey}`);
  if (override) return canon(override);
  return AGENT_MODELS[agentKey] || 'claude-sonnet-5';
}

// One raw Messages API call → { text, stopReason } (or null on error).
// `extra` merges arbitrary top-level request fields (thinking, tools, …).
function raw(model, system, msgs, maxTokens = 8000, extra = {}, signal) {
  const key = apiKey();
  if (!key) return Promise.resolve(null);
  if (signal && signal.aborted) return Promise.resolve(null); // already stopped
  const body = JSON.stringify({ model: canon(model), max_tokens: maxTokens, system, messages: msgs, ...extra });
  const headers = {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body)
  };
  return new Promise((resolve) => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request({
      hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers, timeout: 600000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode !== 200 || json.error) {
            lastError = json.error ? `${json.error.type}: ${json.error.message}` : `HTTP ${res.statusCode}`;
            return done(null);
          }
          // Concatenate text blocks only; thinking / tool_use / tool_result
          // blocks carry no `.text` and are naturally skipped.
          const text = json.content?.map(c => (typeof c.text === 'string' ? c.text : '')).join('') || '';
          if (text) lastError = null;
          done(text ? { text, stopReason: json.stop_reason } : null);
        } catch { lastError = 'Unparseable API response'; done(null); }
      });
    });
    // Manual Stop: destroy the in-flight request so the call returns immediately.
    if (signal) signal.addEventListener('abort', () => { try { req.destroy(); } catch { /* noop */ } done(null); }, { once: true });
    req.on('error', () => done(null));
    req.on('timeout', () => { req.destroy(); done(null); });
    req.write(body);
    req.end();
  });
}

// Deep single-shot call: extended thinking (reason hard) + optional live web
// search (research, not summarize) + a large output budget. Returns text or null
// (caller falls back to complete()/demo on null). Server-side web_search means
// one request returns the fully-researched answer — no client tool loop needed.
async function deep(agentKey, system, user, opts = {}) {
  if (!apiKey()) return null;
  const maxTokens = opts.maxTokens || 32000;
  const extra = {};
  // Claude 5 models: adaptive thinking + output_config.effort (the old
  // `{type:'enabled', budget_tokens}` shape 400s on Opus 5 / Fable 5 / Sonnet 5).
  if (opts.think !== false) {
    extra.thinking = { type: 'adaptive' };
    extra.output_config = { effort: opts.effort || 'high' };
  }
  // Current web-search tool variant for the Claude 5 family (dynamic filtering).
  if (opts.web) extra.tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxUses || 6 }];
  const r = await raw(modelFor(agentKey), system, [{ role: 'user', content: user }], maxTokens, extra, opts.signal);
  // Report truncation so the caller can prefer a full stitched completion.
  return { text: r ? r.text : null, truncated: !!(r && r.stopReason === 'max_tokens') };
}

// Single-shot text for a named agent (uses that agent's assigned model).
async function ask(agentKey, system, user, maxTokens = 8000) {
  const r = await raw(modelFor(agentKey), system, [{ role: 'user', content: user }], maxTokens);
  return r ? r.text : null;
}

// Complete long content without truncation: if the model hits the per-call output
// limit, ask it to continue seamlessly and stitch the parts together.
async function complete(agentKey, system, user, opts = {}) {
  if (!apiKey()) return null;
  const model = modelFor(agentKey);
  const perCall = opts.perCall || 16000;
  const maxCont = opts.maxCont != null ? opts.maxCont : 20;
  const msgs = [{ role: 'user', content: user }];
  let full = '';
  for (let i = 0; i <= maxCont; i++) {
    if (opts.signal && opts.signal.aborted) return full || null; // stopped
    const r = await raw(model, system, msgs, perCall, {}, opts.signal);
    if (!r) return full || null;
    full += r.text;
    if (r.stopReason !== 'max_tokens') break;
    msgs.push({ role: 'assistant', content: r.text });
    msgs.push({ role: 'user', content: 'Continue from exactly where you stopped. Do not repeat or restart — continue seamlessly until the entire piece is complete, then stop.' });
  }
  return full;
}

// Extract the first JSON object/array from a model response. If a strict parse
// fails (commonly because the model was truncated at max_tokens mid-JSON), try to
// repair it by closing any open string/array/object — this salvages a mostly-
// complete deep answer instead of dropping the whole agent to demo mode.
function parseJSON(text) {
  if (!text) return null;
  const fence = text.match(/```json\s*([\s\S]*?)```/);
  let s = fence ? fence[1] : text;
  const start = s.search(/[{[]/);
  if (start > 0) s = s.slice(start);
  try { return JSON.parse(s); } catch { /* try repair */ }
  return repairJSON(s);
}
function repairJSON(s) {
  const stack = []; let inStr = false, esc = false, lastComplete = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') { stack.pop(); if (stack.length === 0) lastComplete = i; }
  }
  let t = s;
  if (inStr) t += '"';                       // close an open string
  t = t.replace(/,\s*$/, '').replace(/:\s*$/, ': null');   // drop dangling comma / empty value
  // recompute open structures on the trimmed string and close them
  const close = []; inStr = false; esc = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') close.push('}');
    else if (c === '[') close.push(']');
    else if (c === '}' || c === ']') close.pop();
  }
  if (inStr) t += '"';
  while (close.length) t += close.pop();
  try { return JSON.parse(t); } catch { /* fall through */ }
  if (lastComplete > 0) { try { return JSON.parse(s.slice(0, lastComplete + 1)); } catch { /* give up */ } }
  return null;
}

/* ---------- Project Brain folder reader (social-team/brain/) ------------------
   Text files are read directly; Office files (.docx/.pptx/.xlsx) are ZIPs whose
   XML parts are inflated with Node's zlib and stripped to text. This lets the
   user drop brand documents on disk that every agent then adheres to. */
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
// Combined Project Brain text (folder on disk + pasted setting), capped.
// Uses the shared extractor so text / Office / PDF files all contribute.
function getBrain() {
  const { extractText } = require('./extract');
  const chunks = [];
  for (const f of walk(BRAIN_DIR)) {
    const rel = path.relative(BRAIN_DIR, f);
    try {
      const { text } = extractText(fs.readFileSync(f), f);
      if (text && text.trim()) chunks.push(`--- ${rel} ---\n${text.trim()}`);
    } catch { /* skip unreadable */ }
  }
  const pasted = (getSetting('project_brain') || '').trim();
  if (pasted) chunks.push(`--- pasted brand knowledge ---\n${pasted}`);
  let brain = chunks.join('\n\n');
  if (brain.length > 120000) brain = brain.slice(0, 120000);
  return brain;
}

// ---- Project Brain file management (folder on disk) -------------------------
const safeRel = name => String(name || 'file').split('/')
  .map(s => s.replace(/[^\w.\- ()]+/g, '_')).filter(s => s && s !== '..' && s !== '.')
  .slice(-6).join('/') || 'file';

function listBrainFiles() {
  return walk(BRAIN_DIR).map(f => {
    let bytes = 0; try { bytes = fs.statSync(f).size; } catch { /* ignore */ }
    return { name: path.relative(BRAIN_DIR, f), bytes };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function saveBrainFile(name, buffer) {
  const rel = safeRel(name);
  const full = path.join(BRAIN_DIR, rel);
  if (!full.startsWith(BRAIN_DIR)) throw new Error('Invalid path');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer);
  return { name: rel, bytes: buffer.length };
}
function deleteBrainFile(name) {
  const full = path.join(BRAIN_DIR, safeRel(name));
  if (!full.startsWith(BRAIN_DIR) || !fs.existsSync(full)) return false;
  fs.unlinkSync(full);
  return true;
}

module.exports = {
  hasKey: () => !!apiKey(),
  ask, complete, deep, parseJSON, getBrain, getLastError,
  listBrainFiles, saveBrainFile, deleteBrainFile,
  modelFor, canon, AGENT_MODELS, BRAIN_DIR
};
