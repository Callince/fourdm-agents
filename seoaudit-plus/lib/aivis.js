// AI search visibility (plan v4 module 9, upgrade 11).
//
// Prompts come from the brand's own audit: its top non-branded keywords and
// narrative buckets, phrased as the questions people ask an assistant. Each
// prompt is sent to each AI platform SEVERAL times per period (answers vary
// between runs), through DataForSEO's AI Optimization API (LLM Responses, web
// search on). Parsing is deterministic: brand / competitor mentions by name and
// domain, cited URLs from the answer's sources. Mention rate, citation rate and
// share of voice are reported with a 95% Wilson confidence range — never as a
// single-sample fact. The AI engine is used only for sentiment, and it never
// changes a count. Aggregated LLM-mention metrics (LLM Mentions endpoint) are
// pulled for the brand and competitor domains as a second view.
const db = require('../db');
const C = require('./connectors');
const K = require('./keywords');

db.db.exec(`
CREATE TABLE IF NOT EXISTS ai_prompt (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, prompt TEXT NOT NULL, source TEXT, active INTEGER DEFAULT 1, UNIQUE(project_id, prompt));
CREATE TABLE IF NOT EXISTS ai_mention (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, batch TEXT NOT NULL, day TEXT NOT NULL, prompt_id INTEGER, engine TEXT, model TEXT, sample INTEGER,
  mentioned INTEGER, position INTEGER, cited INTEGER, cited_urls TEXT, brands TEXT, sentiment TEXT, chars INTEGER, cost REAL, error TEXT);
CREATE INDEX IF NOT EXISTS idx_aim ON ai_mention(project_id, batch);
CREATE TABLE IF NOT EXISTS ai_mention_agg (project_id INTEGER, day TEXT, platform TEXT, domain TEXT, data TEXT, PRIMARY KEY(project_id, day, platform, domain));
`);
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const ENGINES = { chat_gpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity', claude: 'Claude' };

function wilson(k, n, z = 1.96) {
  if (!n) return { rate: null, low: null, high: null };
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  const r = x => Math.round(x * 1000) / 10;
  return { rate: r(p), low: r(Math.max(0, (c - m) / d)), high: r(Math.min(1, (c + m) / d)) };
}

// ---- prompts --------------------------------------------------------------------------
function seedPrompts(projectId, { max = 12 } = {}) {
  const run = db.listRuns(projectId).find(r => r.status === 'done'); if (!run) return [];
  const pr = db.getProject(projectId), geo = pr.geo || 'India';
  const port = db.getStage(run.id, 'portfolio') || {};
  const rows = ((port.ranked || {}).rows || []).filter(r => !r.branded && r.relevant && r.volume).sort((a, b) => b.volume - a.volume);
  const narr = (port.narratives || port.narrative_insights || {}).rows || [];
  const out = new Set();
  for (const n of narr.slice(0, 4)) if (n.narrative || n.name) out.add(`What are the best options for ${String(n.narrative || n.name).toLowerCase()} in ${geo}?`);
  for (const r of rows) {
    if (out.size >= max) break;
    const k = r.keyword;
    out.add(/^(best|top|which|what|how)\b/.test(k) ? `${k[0].toUpperCase()}${k.slice(1)}?` : `Which brands should I consider for ${k} in ${geo}?`);
  }
  const ins = db.db.prepare('INSERT OR IGNORE INTO ai_prompt(project_id, prompt, source) VALUES(?,?,?)');
  for (const p of [...out].slice(0, max)) ins.run(projectId, p.slice(0, 480), 'from audit keywords');
  return prompts(projectId);
}
const prompts = projectId => db.db.prepare('SELECT * FROM ai_prompt WHERE project_id = ? AND active = 1 ORDER BY id').all(projectId);
const addPrompt = (projectId, p) => db.db.prepare('INSERT OR IGNORE INTO ai_prompt(project_id, prompt, source) VALUES(?,?,?)').run(projectId, String(p).slice(0, 480), 'added by you');
const removePrompt = (projectId, id) => db.db.prepare('UPDATE ai_prompt SET active = 0 WHERE id = ? AND project_id = ?').run(id, projectId);

// ---- parsing (deterministic) ---------------------------------------------------------------
function collect(o, texts, urls) {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) { for (const x of o) collect(x, texts, urls); return; }
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string') { if (/^(text|markdown|content|answer|snippet)$/i.test(k)) texts.push(v); if (/^(url|link|source_url)$/i.test(k) && /^https?:\/\//.test(v)) urls.push(v); }
    else collect(v, texts, urls);
  }
}
function namesOf(name, domain) {
  const host = C.hostOf(domain || '');
  return [...new Set([name, host && host.split('.')[0], ...K.tokens(name || '').filter(t => t.length >= 4 && !K.GENERIC.has(t))].filter(Boolean).map(s => String(s).toLowerCase()))];
}
function parse(result, brand, comps) {
  const texts = [], urls = [];
  // DataForSEO LLM Responses: items of type "reasoning" (the model's own notes —
  // never counted) and "message" (the answer the user sees: sections[].text, with
  // sources in sections[].annotations[].url). Other shapes fall back to a generic walk.
  const items = [].concat(result || []).flatMap(r => (r && r.items) || []);
  const msgs = items.filter(i => i && i.type === 'message');
  if (msgs.length) for (const m of msgs) for (const sec of m.sections || []) { if (sec.text) texts.push(sec.text); for (const a of sec.annotations || []) if (a.url) urls.push(a.url.replace(/[?&]utm_source=openai$/, '')); }
  else collect(result, texts, urls);
  const text = texts.join('\n').toLowerCase();
  const find = names => { let best = -1; for (const n of names) { const m = new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).exec(text); if (m && (best < 0 || m.index < best)) best = m.index; } return best; };
  const all = [{ name: brand.name, domain: brand.domain, me: true }, ...comps];
  const hits = all.map(b => ({ ...b, at: find(namesOf(b.name, b.domain)), cited: urls.some(u => C.hostOf(u) === C.hostOf(b.domain || '') && b.domain) })).filter(b => b.at >= 0 || b.cited);
  const order = hits.filter(h => h.at >= 0).sort((a, b) => a.at - b.at);
  const me = hits.find(h => h.me);
  return {
    mentioned: !!(me && me.at >= 0), position: me && me.at >= 0 ? order.indexOf(me) + 1 : null, cited: !!(me && me.cited),
    cited_urls: [...new Set(urls)].slice(0, 30), brands: hits.map(h => ({ name: h.name, domain: h.domain, mentioned: h.at >= 0, cited: h.cited, me: !!h.me })), chars: text.length, text: text.slice(0, 6000)
  };
}

// ---- sampling --------------------------------------------------------------------------------
async function sample(projectId, { engines = Object.keys(ENGINES), samples = 3, budgetUsd } = {}) {
  if (!C.available().dfs) throw new Error('AI search sampling needs DataForSEO');
  const pr = db.getProject(projectId);
  let ps = prompts(projectId); if (!ps.length) ps = seedPrompts(projectId);
  if (!ps.length) throw new Error('Run an audit first — prompts come from its keywords');
  const run = db.listRuns(projectId).find(r => r.status === 'done');
  const comps = (((run && db.getStage(run.id, 'resolve')) || {}).competitors || []).filter(c => c.name || c.domain).map(c => ({ name: c.name || C.hostOf(c.domain), domain: c.domain }));
  const brand = { name: pr.brand, domain: C.hostOf(pr.url) };
  const batch = `${new Date().toISOString().slice(0, 16)}`, day = batch.slice(0, 10);
  const cap = budgetUsd ?? Number(db.getSetting('aivis_budget_usd') || 3);
  const models = {};
  let spent = 0, n = 0, errors = 0;
  const ins = db.db.prepare('INSERT INTO ai_mention(project_id, batch, day, prompt_id, engine, model, sample, mentioned, position, cited, cited_urls, brands, sentiment, chars, cost, error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const eng of engines) {
    // The platform's current default model, from DataForSEO's own list.
    if (!models[eng]) {
      // An admin may pin a model per platform (setting aivis_model_<platform>); otherwise
      // the newest web-search model DataForSEO lists (the list is newest first).
      try { const pin = db.getSetting(`aivis_model_${eng}`); const r = await C.dfs.get(`/v3/ai_optimization/${eng}/llm_responses/models`); models[eng] = pin || ((r || []).find(m => m.web_search_supported !== false) || {}).model_name || null; } catch { models[eng] = null; }
    }
    if (!models[eng]) { errors++; continue; }
    for (const p of ps) for (let s = 1; s <= samples; s++) {
      if (spent >= cap) break;
      try {
        const res = await C.dfs.post(`/v3/ai_optimization/${eng}/llm_responses/live`, { user_prompt: p.prompt, model_name: models[eng], web_search: true, temperature: 0.7 }, { ttl: 0 });
        spent += res.cost || 0;
        const out = parse(res.result, brand, comps);
        ins.run(projectId, batch, day, p.id, eng, models[eng], s, out.mentioned ? 1 : 0, out.position, out.cited ? 1 : 0, JSON.stringify(out.cited_urls), JSON.stringify(out.brands), null, out.chars, res.cost || 0, null);
        n++;
      } catch (e) { errors++; ins.run(projectId, batch, day, p.id, eng, models[eng], s, 0, null, 0, '[]', '[]', null, 0, 0, String(e.message).slice(0, 300)); }
    }
  }
  return { batch, answers: n, errors, cost_usd: Math.round(spent * 1000) / 1000, prompts: ps.length, samples, engines: engines.map(e => ENGINES[e]), budget_usd: cap };
}

// Aggregated LLM mentions for the brand and each competitor domain (Google AI + ChatGPT).
async function aggregate(projectId) {
  const pr = db.getProject(projectId);
  const run = db.listRuns(projectId).find(r => r.status === 'done');
  const comps = (((run && db.getStage(run.id, 'resolve')) || {}).competitors || []).map(c => C.hostOf(c.domain || '')).filter(Boolean);
  const day = new Date().toISOString().slice(0, 10);
  const out = [];
  for (const platform of ['google', 'chat_gpt']) for (const d of [C.hostOf(pr.url), ...comps].slice(0, 8)) {
    try {
      const r = await C.dfs.post('/v3/ai_optimization/llm_mentions/search/live', { target: [{ domain: d }], platform, location_name: (pr.geo || 'India').replace(/\b\w/g, c => c.toUpperCase()), language_code: 'en', limit: 20 }, { ttl: 864e5 });
      const res = (r.result || [])[0] || {};
      const row = { total: res.total_count ?? null, items: (res.items || []).slice(0, 20).map(i => ({ question: i.question, ai_search_volume: i.ai_search_volume, sources: (i.sources || []).slice(0, 5).map(s => s.url || s.domain) })) };
      db.db.prepare('INSERT INTO ai_mention_agg(project_id, day, platform, domain, data) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET data = excluded.data').run(projectId, day, platform, d, JSON.stringify(row));
      out.push({ platform, domain: d, total: row.total });
    } catch (e) { out.push({ platform, domain: d, error: e.message }); }
  }
  return out;
}

// ---- report -----------------------------------------------------------------------------------
function report(projectId) {
  const rows = db.db.prepare('SELECT * FROM ai_mention WHERE project_id = ? AND error IS NULL ORDER BY id').all(projectId);
  const batches = [...new Set(rows.map(r => r.batch))];
  const latest = batches[batches.length - 1];
  const cur = rows.filter(r => r.batch === latest);
  const byEngine = {};
  for (const e of Object.keys(ENGINES)) {
    const rs = cur.filter(r => r.engine === e); if (!rs.length) continue;
    byEngine[e] = { label: ENGINES[e], answers: rs.length, mention: wilson(rs.filter(r => r.mentioned).length, rs.length), citation: wilson(rs.filter(r => r.cited).length, rs.length),
      avg_position: (() => { const p = rs.filter(r => r.position).map(r => r.position); return p.length ? Math.round(p.reduce((a, b) => a + b, 0) / p.length * 10) / 10 : null; })() };
  }
  // Share of voice: share of all brand mentions (brand + competitors) in the latest batch.
  const tally = new Map();
  for (const r of cur) for (const b of j(r.brands, [])) if (b.mentioned) { const k = b.name; const t = tally.get(k) || { name: k, domain: b.domain, me: b.me, mentions: 0, cited: 0 }; t.mentions++; if (b.cited) t.cited++; tally.set(k, t); }
  const totalM = [...tally.values()].reduce((a, t) => a + t.mentions, 0);
  const sov = [...tally.values()].map(t => ({ ...t, share: totalM ? Math.round(t.mentions / totalM * 1000) / 10 : 0, answer_rate: wilson(t.mentions, cur.length) })).sort((a, b) => b.mentions - a.mentions);
  const ps = prompts(projectId);
  const perPrompt = ps.map(p => { const rs = cur.filter(r => r.prompt_id === p.id); return { id: p.id, prompt: p.prompt, answers: rs.length, mention: wilson(rs.filter(r => r.mentioned).length, rs.length) }; });
  const cited = {}; for (const r of cur) for (const u of j(r.cited_urls, [])) cited[u] = (cited[u] || 0) + 1;
  const myHost = C.hostOf((db.getProject(projectId) || {}).url || '');
  const trend = batches.map(b => { const rs = rows.filter(r => r.batch === b); return { batch: b, answers: rs.length, mention: wilson(rs.filter(r => r.mentioned).length, rs.length) }; });
  return {
    latest, answers: cur.length, overall: wilson(cur.filter(r => r.mentioned).length, cur.length), citation: wilson(cur.filter(r => r.cited).length, cur.length),
    by_engine: byEngine, share_of_voice: sov, prompts: perPrompt, trend,
    cited_pages: Object.entries(cited).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([url, n]) => ({ url, n, own: C.hostOf(url) === myHost })),
    cost_usd: Math.round(cur.reduce((a, r) => a + (r.cost || 0), 0) * 1000) / 1000,
    aggregate: db.db.prepare('SELECT * FROM ai_mention_agg WHERE project_id = ? AND day = (SELECT MAX(day) FROM ai_mention_agg WHERE project_id = ?)').all(projectId, projectId).map(r => ({ ...r, data: j(r.data, {}) })),
    method: 'Each prompt asked several times per platform with web search on; mention and citation matched by brand name and domain in code; rates shown with a 95% confidence range.'
  };
}

module.exports = { seedPrompts, prompts, addPrompt, removePrompt, sample, aggregate, report, parse, wilson, ENGINES };
