// Content studio and internal linking (plan v4 modules 10 and 11).
//
// Content studio:  brief → draft → final → review → export.
//   • The BRIEF is built in code from the live results page, People Also Ask,
//     the gap data and the brand's own page for the keyword; the AI engine only
//     turns it into an outline.
//   • The DRAFT is written by the AI engine (drafts capability) in 4DM house style.
//   • The FINAL pass is Claude (final capability) when its key is set.
//   • Every version passes the verification gate: each number in the text must
//     exist in the brief's data payload, house-style checks must pass, and the
//     on-page grader scores it. A failing gate blocks export; a human approves
//     in the review queue before anything is client-facing.
//
// Internal linking: crawled pages are embedded (AI engine embedding role, stored
// so suggestions are reproducible); for each page that needs links, the most
// similar pages that do not link to it yet are suggested as sources, preferring
// sources with more internal authority (inlinks). Broken and orphan links come
// from the crawl.
const crypto = require('crypto');
const db = require('../db');
const C = require('./connectors');
const K = require('./keywords');

db.db.exec(`
CREATE TABLE IF NOT EXISTS content_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, keyword TEXT, title TEXT, stage TEXT DEFAULT 'brief',
  brief TEXT, outline TEXT, draft TEXT, final TEXT, grade TEXT, gate TEXT, review TEXT DEFAULT 'pending', reviewer TEXT, note TEXT,
  created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS embedding (key TEXT PRIMARY KEY, model TEXT, vec TEXT, at INTEGER);
`);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const now = () => Date.now();
const get = id => { const r = db.db.prepare('SELECT * FROM content_item WHERE id = ?').get(id); if (!r) throw new Error('content item not found'); return { ...r, brief: j(r.brief, {}), outline: j(r.outline, null), grade: j(r.grade, null), gate: j(r.gate, null) }; };
const save = (id, f) => { for (const [k, v] of Object.entries(f)) db.db.prepare(`UPDATE content_item SET ${k} = ?, updated_at = ? WHERE id = ?`).run(typeof v === 'string' || v == null ? v : JSON.stringify(v), now(), id); return get(id); };

// ---- house style ------------------------------------------------------------------------
// Phrases that read as machine-written or as filler. 4DM house style: plain, specific, no hype.
const BANNED = ['delve', 'in today\'s fast-paced', 'in the ever-evolving', 'unlock the power', 'game-changer', 'game changer', 'revolutionize', 'revolutionise', 'seamlessly',
  'look no further', 'elevate your', 'embark on', 'a testament to', 'navigate the complexities', 'it is important to note', 'in conclusion', 'tapestry', 'cutting-edge', 'unleash', 'supercharge', 'harness the power', 'whether you\'re'];
function style(text) {
  const t = String(text || ''), low = t.toLowerCase();
  const hits = BANNED.filter(p => low.includes(p));
  const sentences = t.split(/(?<=[.!?])\s+/).filter(s => s.split(/\s+/).length > 2);
  const avg = sentences.length ? sentences.reduce((a, s) => a + s.split(/\s+/).length, 0) / sentences.length : 0;
  const long = sentences.filter(s => s.split(/\s+/).length > 35).length;
  const exclaim = (t.match(/!/g) || []).length;
  const issues = [...hits.map(h => `avoid "${h}"`), ...(avg > 24 ? [`sentences average ${Math.round(avg)} words (aim ≤ 22)`] : []), ...(long > 3 ? [`${long} sentences over 35 words`] : []), ...(exclaim > 2 ? ['too many exclamation marks'] : [])];
  return { ok: !issues.length, issues, avg_sentence_words: Math.round(avg * 10) / 10 };
}
// Every number in the text must exist in the data payload (years and list counts ≤ 10 excepted).
function numbersGate(text, payload) {
  const ev = JSON.stringify(payload).replace(/,/g, '');
  const nums = (String(text || '').match(/\d[\d,]*(\.\d+)?%?/g) || []).map(n => n.replace(/,/g, '').replace(/%$/, ''));
  const bad = [...new Set(nums.filter(n => Number(n) > 10 && !/^(19|20)\d\d$/.test(n) && !ev.includes(n)))];
  return { ok: !bad.length, unverified_numbers: bad.slice(0, 30) };
}
function grade(md, brief) {
  const t = String(md || ''), low = t.toLowerCase(), kw = String(brief.keyword || '').toLowerCase();
  const words = t.split(/\s+/).filter(Boolean).length;
  const h1 = (t.match(/^# .+$/m) || [''])[0].toLowerCase(), h2 = (t.match(/^## .+$/gm) || []);
  const first100 = t.split(/\s+/).slice(0, 100).join(' ').toLowerCase();
  const paa = brief.paa || [];
  const answered = paa.filter(q => { const k = K.tokens(q).filter(x => x.length > 3); return k.length && k.filter(x => low.includes(x)).length / k.length >= 0.6; });
  const checks = [
    { check: 'Keyword in the H1', ok: !!kw && h1.includes(kw) },
    { check: 'Keyword in the first 100 words', ok: !!kw && first100.includes(kw) },
    { check: `Length within the target (${brief.target_words || '—'} words)`, ok: !brief.target_words || (words >= brief.target_words * 0.8 && words <= brief.target_words * 1.6) },
    { check: 'At least 4 H2 sections', ok: h2.length >= 4 },
    { check: `Answers People Also Ask (${answered.length}/${paa.length})`, ok: !paa.length || answered.length / paa.length >= 0.6 },
    { check: 'Links to the brand\'s own pages', ok: /\]\((https?:\/\/)?[^)]*/.test(t) }
  ];
  return { score: Math.round(checks.filter(c => c.ok).length / checks.length * 100), words, checks };
}

// ---- brief ---------------------------------------------------------------------------------
async function createBrief(projectId, keyword) {
  const pr = db.getProject(projectId); if (!pr) throw new Error('project not found');
  const kw = String(keyword || '').toLowerCase().trim(); if (!kw) throw new Error('keyword required');
  const domain = C.hostOf(pr.url), loc = C.locale(pr.geo || 'India');
  const run = db.listRuns(projectId).find(r => r.status === 'done');
  const port = run ? db.getStage(run.id, 'portfolio') || {} : {};
  const row = ((port.ranked || {}).rows || []).find(r => r.keyword === kw) || ((port.gaps || {}).rows || []).find(r => r.keyword === kw) || {};
  let serp = null;
  try { serp = await require('./serp').liveOne(kw, { loc: loc.code, lang: pr.language || 'en' }); } catch { /* no SERP */ }
  const organic = ((serp && serp.organic) || []).slice(0, 10);
  const own = run ? db.db.prepare('SELECT url, title, words FROM pages WHERE run_id = ? AND indexable = 1').all(run.id) : [];
  const tk = K.tokens(kw);
  const mine = own.map(p => ({ ...p, m: K.tokens(`${p.title || ''}`).filter(x => tk.includes(x)).length / (tk.length || 1) })).filter(p => p.m >= 0.6).sort((a, b) => b.m - a.m).slice(0, 3);
  const compWords = organic.map(o => o.words).filter(Boolean);
  const brief = {
    keyword: kw, brand: pr.brand, domain, market: pr.geo || 'India',
    volume: row.volume ?? null, difficulty: row.kd ?? null, intent: row.intent || null, current_position: row.position ?? row.pos ?? null,
    top_results: organic.map(o => ({ pos: o.pos, domain: o.domain, title: o.title, url: o.url })),
    features: (serp && serp.features) || [], paa: ((serp && serp.paa) || []).slice(0, 8), related: ((serp && serp.related) || []).slice(0, 10),
    brand_pages: mine.map(p => ({ url: p.url, title: p.title, words: p.words })),
    target_words: compWords.length ? Math.round(compWords.sort((a, b) => a - b)[Math.floor(compWords.length / 2)] * 1.1) : 1200,
    serp_fetched_at: serp && serp.fetched_at || null, sources: ['DataForSEO live results page', 'audit run #' + (run ? run.id : '—')]
  };
  const r = db.db.prepare('INSERT INTO content_item(project_id, keyword, title, stage, brief, created_at, updated_at) VALUES(?,?,?,?,?,?,?)').run(projectId, kw, kw, 'brief', JSON.stringify(brief), now(), now());
  return get(Number(r.lastInsertRowid));
}
async function outline(id) {
  const it = get(id);
  const llm = require('./llm'), models = require('./models');
  const r = await llm.runAgent('drafts', models.one('drafts'), 'You plan SEO content for a brand. Use ONLY the brief. Never invent statistics. JSON only.',
    `BRIEF:\n${JSON.stringify(it.brief)}\n\nReturn {"title":"≤60 chars, includes the keyword","meta_description":"140–160 chars","h1":"...","sections":[{"h2":"...","points":["what this section must cover"]}],"questions_to_answer":["from People Also Ask"],"internal_links":[{"anchor":"...","url":"one of brand_pages"}]}`,
    { maxTokens: 1800, temperature: 0 });
  return save(id, { outline: r.data || {}, title: (r.data || {}).title || it.title, stage: 'outline' });
}
async function draft(id) {
  let it = get(id); if (!it.outline) it = await outline(id);
  const llm = require('./llm'), models = require('./models');
  const r = await llm.runAgent('drafts', models.one('drafts'), 'You write web pages for a brand in 4DM house style: plain, specific, helpful, no hype, short sentences, no filler. Use ONLY facts in the brief and outline; if a number is not in them, do not write one. Return JSON only.',
    `BRIEF:\n${JSON.stringify(it.brief)}\n\nOUTLINE:\n${JSON.stringify(it.outline)}\n\nReturn {"markdown":"the full page in Markdown: one # H1, ## H2 sections, the keyword in the first 100 words, internal links to brand_pages"}`,
    { maxTokens: 4000, temperature: 0.4 });
  const md = (r.data || {}).markdown || '';
  return save(id, { draft: md, stage: 'draft', ...check(it, md) });
}
async function finalise(id) {
  const it = get(id); if (!it.draft) throw new Error('write the draft first');
  const llm = require('./llm'), models = require('./models');
  const r = await llm.runAgent('final', models.one('final'), 'You are the final editor for client-facing web copy in 4DM house style. Tighten, fix flow, keep every fact and link; add NO new facts or numbers. Return JSON only.',
    `BRIEF:\n${JSON.stringify(it.brief)}\n\nDRAFT:\n${it.draft}\n\nReturn {"markdown":"the edited page"}`, { maxTokens: 5000 });
  const md = (r.data || {}).markdown || it.draft;
  return save(id, { final: md, stage: 'final', review: 'in_review', ...check(it, md) });
}
function check(it, md) {
  const g = grade(md, it.brief), st = style(md), nums = numbersGate(md, [it.brief, it.outline]);
  return { grade: g, gate: { ok: st.ok && nums.ok, style: st, numbers: nums, checked_at: now() } };
}
function review(id, { decision, reviewer = '', note = '' }) {
  const it = get(id);
  if (decision === 'approve' && !(it.gate && it.gate.ok)) throw new Error('The verification gate has not passed — fix the flagged numbers or style issues first.');
  return save(id, { review: decision === 'approve' ? 'approved' : 'changes_requested', reviewer, note });
}
function exportable(id) {
  const it = get(id);
  if (it.review !== 'approved') throw new Error('Not approved in the review queue yet.');
  if (!(it.gate && it.gate.ok)) throw new Error('Export blocked by the verification gate.');
  return { title: it.title, markdown: it.final || it.draft, brief: it.brief };
}
const list = projectId => db.db.prepare('SELECT id, keyword, title, stage, review, grade, gate, updated_at FROM content_item WHERE project_id = ? ORDER BY id DESC').all(projectId).map(r => ({ ...r, grade: j(r.grade, null), gate: j(r.gate, null) }));
function edit(id, markdown) { const it = get(id); const field = it.final ? 'final' : 'draft'; return save(id, { [field]: markdown, ...check(it, markdown), review: it.review === 'approved' ? 'in_review' : it.review }); }

// ---- embeddings + internal linking ------------------------------------------------------------
async function embedMany(texts) {
  const engine = require('./engine'), model = engine.roleModel('embed');
  const keys = texts.map(t => crypto.createHash('sha1').update(model + '|' + t).digest('hex'));
  const have = new Map();
  for (const k of keys) { const r = db.db.prepare('SELECT vec FROM embedding WHERE key = ?').get(k); if (r) have.set(k, JSON.parse(r.vec)); }
  const todo = texts.map((t, i) => [t, keys[i]]).filter(([, k]) => !have.has(k));
  if (todo.length) {
    const vecs = await engine.embed(todo.map(x => x[0]));
    const ins = db.db.prepare('INSERT OR REPLACE INTO embedding(key, model, vec, at) VALUES(?,?,?,?)');
    todo.forEach(([, k], i) => { if (vecs[i]) { const v = vecs[i].map(x => Math.round(x * 1e5) / 1e5); ins.run(k, model, JSON.stringify(v), now()); have.set(k, v); } });
  }
  return keys.map(k => have.get(k) || null);
}
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / (Math.sqrt(x * y) || 1); };

async function linkSuggestions(projectId, { targets = 40, perTarget = 5 } = {}) {
  const run = db.listRuns(projectId).find(r => r.status === 'done'); if (!run) throw new Error('Run an audit first');
  const coll = db.getStage(run.id, 'collect') || {};
  const probe = require('./probe'), A = require('./audits');
  const crawl = { ...(coll.crawl || {}) };
  if (crawl.pages_file && !(crawl.pages || []).length) crawl.pages = probe.readJSONL(crawl.pages_file);
  A.expandNav(crawl);
  const html = (crawl.pages || []).filter(p => p.status === 200 && p.title !== undefined && !/noindex/.test(p.meta_robots || ''));
  if (html.length < 3) throw new Error('Not enough crawled pages');
  const pages = html.slice(0, 1500);
  const linksFrom = new Map(pages.map(p => [p.url, new Set((p.links || []).filter(l => l.internal).map(l => l.href))]));
  const inl = new Map(); for (const [src, set] of linksFrom) for (const h of set) inl.set(h, (inl.get(h) || 0) + 1);
  const vecs = await embedMany(pages.map(p => `${p.title || ''}. ${(p.h1 || [])[0] || ''}. ${p.meta_description || ''}`.slice(0, 600)));
  // Targets: indexable content pages with the fewest internal links (home excluded).
  const cand = pages.map((p, i) => ({ p, i, inl: inl.get(p.url) || 0 })).filter(x => vecs[x.i] && A.template(x.p) !== 'home').sort((a, b) => a.inl - b.inl).slice(0, targets);
  const out = [];
  for (const t of cand) {
    const sims = pages.map((p, i) => ({ p, i, s: vecs[i] ? cos(vecs[t.i], vecs[i]) : -1 }))
      .filter(x => x.i !== t.i && !linksFrom.get(x.p.url).has(t.p.url) && x.s > 0.45)
      .map(x => ({ ...x, authority: inl.get(x.p.url) || 0, score: x.s * (1 + Math.log10(1 + (inl.get(x.p.url) || 0)) / 3) }))
      .sort((a, b) => b.score - a.score).slice(0, perTarget);
    if (!sims.length) continue;
    out.push({ target: t.p.url, title: t.p.title, inlinks: t.inl, anchor_hint: (t.p.h1 || [])[0] || t.p.title,
      sources: sims.map(x => ({ url: x.p.url, title: x.p.title, similarity: Math.round(x.s * 100) / 100, source_inlinks: x.authority })) });
  }
  const findings = db.db.prepare("SELECT id, title, urls, affected FROM findings WHERE run_id = ? AND (title LIKE '%broken%' OR title LIKE '%orphan%' OR title LIKE '%4xx%')").all(run.id)
    .map(f => ({ ...f, urls: j(f.urls, []).slice(0, 20) }));
  return { run_id: run.id, pages: pages.length, suggestions: out, broken_and_orphans: findings, method: 'page embeddings (stored, reproducible) × internal authority; only pairs that do not link yet' };
}

module.exports = { createBrief, outline, draft, finalise, review, exportable, list, get, edit, linkSuggestions, embedMany, style, numbersGate, grade, BANNED };
