// IMPORT ANY INFLUENCER DATABASE into the base.
//
// 1. probe/table.py pulls every table out of the file (Excel incl. old .xls,
//    CSV/TSV, JSON, tables in Word/PowerPoint) plus its plain text.
// 2. Claude (the "importer" agent) reads each table's headers and sample rows
//    and says what every column MEANS — name, handle, profile link, platform,
//    followers per platform, email, country, category, rate… — whatever the
//    column is called or whatever language it is in. One call per table, so a
//    50,000-row sheet costs the same as a 20-row one.
// 3. Code applies that mapping to EVERY row: handles out of URLs and "@" forms,
//    "1.2M"/"12,5k"/"12 500" parsed, one record per platform when a row lists
//    several, platform inferred from the URL when no column says it.
// 4. A file with no usable table (a PDF media kit, a Word list) is read by
//    Claude in chunks; a creator is kept only if its handle or link appears in
//    the text it came from — nothing invented.
// 5. The user sees a preview (mapping, counts, sample rows, issues) and
//    commits; the base merges it (measured numbers always beat imported ones).
const fs = require('fs');
const path = require('path');
const db = require('../db');
const probe = require('./probe');
const llm = require('./llm');
const models = require('./models');
const C = require('./connectors');
const B = require('./base');
const { handleFromUrl } = require('./discover');

const PLAT = ['instagram', 'youtube', 'tiktok', 'facebook', 'x', 'linkedin', 'snapchat', 'twitch', 'pinterest', 'threads'];
const GENERIC = ['name', 'handle', 'url', 'platform', 'followers', 'er', 'avg_views', 'country', 'state', 'city', 'category', 'email', 'phone', 'contact', 'rate', 'notes', 'bio', 'verified', 'ignore'];
const TARGETS = [...GENERIC, ...PLAT.flatMap(p => [`${p}_handle`, `${p}_url`, `${p}_followers`])];

function num(v, unit = 1) {
  const s = String(v ?? '').trim().toLowerCase().replace(/\s/g, '');
  if (!s || /^(n\/?a|-|—|none|null)$/.test(s)) return null;
  const m = s.match(/(-?[\d.,]+)\s*(k|m|mn|mil|million|b|bn|thousand|lakh|lac|cr|crore)?/);
  if (!m) return null;
  let t = m[1];
  // "12,5k" (decimal comma) vs "12,500" (thousands)
  if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.'); else t = t.replace(/,/g, '');
  if ((t.match(/\./g) || []).length > 1) t = t.replace(/\./g, '');
  let x = Number(t); if (!Number.isFinite(x)) return null;
  const mult = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, lakh: 1e5, lac: 1e5, cr: 1e7, crore: 1e7 }[m[2] || ''];
  return Math.round(x * (mult || unit));
}
function pct(v) { const s = String(v ?? '').trim(); if (!s) return null; const x = Number(s.replace('%', '').replace(',', '.')); if (!Number.isFinite(x)) return null; return /%/.test(s) || x > 1 ? x / 100 : x; }
function handleOf(v, platform) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const u = handleFromUrl(s);
  if (u) return { platform: u[0], handle: u[1] };
  const m = s.match(/(?:^|\s)@?([A-Za-z0-9_.]{2,40})$/);
  if (m && platform) return { platform, handle: m[1] };
  return null;
}
function platformWord(v) {
  const s = String(v || '').toLowerCase();
  return /insta|\big\b/.test(s) ? 'instagram' : /youtube|\byt\b/.test(s) ? 'youtube' : /tik\s?tok/.test(s) ? 'tiktok' : /facebook|\bfb\b/.test(s) ? 'facebook' : /twitter|\bx\b/.test(s) ? 'x' : /linkedin/.test(s) ? 'linkedin' : /snap/.test(s) ? 'snapchat' : /twitch/.test(s) ? 'twitch' : /pinterest/.test(s) ? 'pinterest' : /threads/.test(s) ? 'threads' : null;
}

async function mapTable(t, fileName) {
  const sample = t.rows.slice(0, 12).map(r => r.map(c => String(c).slice(0, 90)));
  const r = await llm.runAgent('importer', models.assignment().importer,
    'You read spreadsheets of influencers / creators / KOLs in any language and layout, and say what each column means. Be exact; when a column is unclear or irrelevant, map it to "ignore". JSON only.',
    `File: ${fileName} · table "${t.name}" · ${t.total} rows.\nCOLUMNS: ${JSON.stringify(t.columns)}\nSAMPLE ROWS: ${JSON.stringify(sample)}\n\n` +
    `Map EVERY column to one target from: ${JSON.stringify(TARGETS)}.\n` +
    '"handle" / "url" = the creator\'s profile when the platform is given elsewhere (a platform column or one platform for the whole file); use "<platform>_handle" / "<platform>_url" / "<platform>_followers" when a column is for one specific platform (e.g. "IG Followers" → instagram_followers, "YouTube channel" → youtube_url). "category" = niche / genre / vertical. "rate" = fee / price / cost text. "contact" = manager / agency / WhatsApp.\n' +
    'Return {"is_creator_list":true|false,"fields":{"<exact column>":"<target>"},"default_platform":"instagram|youtube|tiktok|facebook|x|linkedin|null (only if the whole table is one platform)","followers_multiplier":1|1000|1000000 (if follower numbers are written in thousands or millions without a suffix),"notes":"anything odd (merged cells, totals rows, two tables in one sheet)"}',
    { maxTokens: 2500, timeoutMs: 120000 });
  const d = r.data || {};
  const fields = {};
  for (const [k, v] of Object.entries(d.fields || {})) if (t.columns.includes(k) && TARGETS.includes(v)) fields[k] = v;
  return { fields, is_list: d.is_creator_list !== false, default_platform: PLAT.includes(d.default_platform) ? d.default_platform : null, mult: [1, 1000, 1000000].includes(Number(d.followers_multiplier)) ? Number(d.followers_multiplier) : 1, notes: String(d.notes || '').slice(0, 400), model: r.model };
}

function applyMapping(t, m) {
  const out = [], issues = [];
  const cols = t.columns.map(c => m.fields[c] || 'ignore');
  let noHandle = 0;
  for (const row of t.rows) {
    const g = {}, per = {};
    cols.forEach((target, i) => {
      const v = row[i]; if (v == null || String(v).trim() === '') return;
      const pm = target.match(/^(\w+)_(handle|url|followers)$/);
      if (pm && PLAT.includes(pm[1])) { const p = (per[pm[1]] = per[pm[1]] || {}); p[pm[2]] = v; }
      else if (target !== 'ignore') g[target] = g[target] ? `${g[target]} ${v}` : v;
    });
    const common = { name: g.name || null, country: g.country || null, categories: g.category ? String(g.category).split(/[,/;|]+/).map(s => s.trim()).filter(Boolean) : [], email: g.email || null, phone: g.phone || null,
      contact: g.contact || null, rate_note: g.rate || null, state: g.state || null, city: g.city || null, notes: g.notes || null, bio: g.bio || null, verified: g.verified != null ? /^(y|yes|true|1|verified|✓|✔)/i.test(String(g.verified)) : null,
      er: pct(g.er), median_views: num(g.avg_views, m.mult) };
    const recs = [];
    for (const [p, v] of Object.entries(per)) {
      const h = handleOf(v.url || v.handle, p);
      if (h) recs.push({ ...common, platform: h.platform === 'youtube' || h.platform === p ? h.platform : p, handle: h.handle, url: /^https?:/.test(String(v.url || '')) ? v.url : null, followers: num(v.followers, m.mult) });
    }
    if (!recs.length && (g.handle || g.url)) {
      const plat = platformWord(g.platform) || m.default_platform;
      const h = handleOf(g.url || g.handle, plat) || (g.url && g.handle ? handleOf(g.handle, plat) : null);
      if (h) recs.push({ ...common, platform: h.platform, handle: h.handle, url: /^https?:/.test(String(g.url || '')) ? g.url : null, followers: num(g.followers, m.mult) });
    }
    if (!recs.length) { if (row.some(c => String(c).trim())) noHandle++; continue; }
    out.push(...recs);
  }
  if (noHandle) issues.push(`${noHandle} row(s) in "${t.name}" had no handle or profile link and were skipped`);
  return { recs: out, issues };
}

async function readText(text, fileName, say) {
  const chunks = [];
  for (let i = 0; i < Math.min(text.length, 400000); i += 12000) chunks.push(text.slice(i, i + 12000));
  const out = [], issues = [];
  let model = null, invented = 0;
  const work = chunks.map(ch => async () => {
    const r = await llm.runAgent('importer', models.assignment().importer,
      'You extract influencer / creator records from documents (media kits, agency rosters, lists, decks) in any language. Only creators actually written in the text; copy handles and links exactly. JSON only.',
      `File: ${fileName}\nTEXT:\n"""${ch}"""\n\nReturn {"creators":[{"name":"","platform":"instagram|youtube|tiktok|facebook|x|linkedin|…","handle":"exactly as written (no @)","url":"if written","followers":"as written e.g. 1.2M","category":"","country":"","state":"state / province / emirate if written","city":"","email":"","phone":"","rate":"","notes":""}]} — one entry per creator per platform. Empty list if none.`,
      { maxTokens: 6000, timeoutMs: 180000 });
    model = r.model;
    const low = ch.toLowerCase();
    for (const c of (r.data || {}).creators || []) {
      const h = handleOf(c.url || c.handle, platformWord(c.platform) || platformWord(c.url));
      if (!h) continue;
      // Anti-fabrication: the handle (or the link) must be in the text it came from.
      if (!low.includes(h.handle.toLowerCase()) && !(c.url && low.includes(String(c.url).toLowerCase().replace(/^https?:\/\/(www\.)?/, '')))) { invented++; continue; }
      out.push({ platform: h.platform, handle: h.handle, name: c.name || null, url: /^https?:/.test(String(c.url || '')) ? c.url : null, followers: num(c.followers), categories: c.category ? [c.category] : [], country: c.country || null, state: c.state || null, city: c.city || null, email: c.email || null, phone: c.phone || null, rate_note: c.rate || null, notes: c.notes || null });
    }
  });
  let k = 0; await Promise.all(Array.from({ length: Math.min(6, work.length) }, async () => { while (k < work.length) { const w = work[k++]; try { await w(); } catch (e) { issues.push(`a part of the text could not be read: ${e.message.slice(0, 100)}`); } } }));
  if (invented) issues.push(`${invented} name(s) the reader returned were not found in the document and were dropped`);
  say && say(`Read ${chunks.length} text part(s)`);
  return { recs: out, issues, model, chunks: chunks.length };
}

async function preview(uploadId) {
  const up = db.getUpload(uploadId);
  if (!up) throw new Error('upload not found');
  if (!(C.available().anthropic || C.available().openrouter)) throw new Error('The importer needs the Anthropic (or OpenRouter) key — add it in Settings.');
  const out = `${up.file}.tables.json`;
  const r = await probe.run('table.py', ['--file', up.file, '--out', out], { timeoutMs: 180000 });
  const T = probe.readJSON(out, { tables: [], text: '', error: (r.stderr || '').split('\n').filter(Boolean).pop() });
  try { fs.unlinkSync(out); } catch { /* */ }
  if (T.error && !T.tables.length && !T.text) throw new Error(`Could not read the file: ${T.error}`);
  const tables = (T.tables || []).filter(t => t.rows.length).slice(0, 10);
  const maps = await Promise.all(tables.map(t => mapTable(t, up.name).catch(e => ({ error: e.message, fields: {} }))));
  let recs = [], issues = [], method = [], model = null;
  tables.forEach((t, i) => {
    const m = maps[i];
    if (m.error) { issues.push(`table "${t.name}": ${m.error}`); return; }
    model = m.model;
    if (!m.is_list) { issues.push(`table "${t.name}" does not look like a list of creators — skipped`); return; }
    const a = applyMapping(t, m);
    recs.push(...a.recs); issues.push(...a.issues); if (m.notes) issues.push(`"${t.name}": ${m.notes}`);
    method.push({ table: t.name, rows: t.total, records: a.recs.length, mapping: m.fields, default_platform: m.default_platform, followers_multiplier: m.mult });
  });
  const text = T.text || up.text || '';
  let textRead = null;
  if (!recs.length && text.trim().length > 40) {
    textRead = await readText(text, up.name);
    recs = textRead.recs; issues.push(...textRead.issues); model = textRead.model || model;
  }
  // one record per platform + handle (later rows fill gaps of earlier ones)
  const by = new Map();
  for (const x of recs) { const id = `${x.platform}:${B.hkey(x.platform, x.handle)}`; const o = by.get(id) || {}; by.set(id, { ...x, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))) }); }
  const final = [...by.values()];
  const exists = db.db.prepare('SELECT id FROM base WHERE id = ?');
  const already = final.filter(x => exists.get(`${x.platform}:${B.hkey(x.platform, x.handle)}`)).length;
  const per = {}; for (const x of final) per[x.platform] = (per[x.platform] || 0) + 1;
  const stats = { tables: tables.length, rows: tables.reduce((s, t) => s + t.total, 0), records: final.length, new: final.length - already, already, per_platform: per, with_followers: final.filter(x => x.followers != null).length, with_contact: final.filter(x => x.email || x.phone || x.contact).length, text_parts: textRead ? textRead.chunks : 0 };
  const row = db.db.prepare('INSERT INTO imports(file, name, status, method, mapping, records, stats, issues, model) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(up.file, up.name, 'preview', textRead ? 'document text read by the model' : 'table columns mapped by the model, rows parsed in code', JSON.stringify(method), JSON.stringify(final), JSON.stringify(stats), JSON.stringify(issues.slice(0, 30)), model || '');
  return { id: Number(row.lastInsertRowid), name: up.name, method: textRead ? 'text' : 'tables', mapping: method, stats, issues: issues.slice(0, 30), sample: final.slice(0, 25), model };
}

function commit(importId) {
  const j = db.db.prepare('SELECT * FROM imports WHERE id = ?').get(importId);
  if (!j) throw new Error('import not found');
  if (j.status === 'done') return { already: true, ...JSON.parse(j.stats || '{}') };
  const recs = JSON.parse(j.records || '[]');
  const tag = `import:${j.name}`;
  const r = B.upsertMany(recs.map(x => ({ ...x, measured: false, followers_src: `${tag} ${String(j.at).slice(0, 10)}` })), { source: tag });
  const stats = { ...JSON.parse(j.stats || '{}'), committed: r };
  db.db.prepare("UPDATE imports SET status = 'done', stats = ?, records = '[]' WHERE id = ?").run(JSON.stringify(stats), importId);
  return r;
}
const list = () => db.db.prepare('SELECT id, name, status, method, stats, model, at FROM imports ORDER BY id DESC LIMIT 50').all().map(x => ({ ...x, stats: JSON.parse(x.stats || '{}') }));

module.exports = { preview, commit, list, num, pct, handleOf, applyMapping };
