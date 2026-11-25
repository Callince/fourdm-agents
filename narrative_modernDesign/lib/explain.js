// Scorecard readings: for every section of the dashboard, how to read the numbers, what they mean for
// the brand, person or problem, and what to do about it, plus one prioritised action plan.
//
// The model is given the analysis itself (tools/analyze.py's output, condensed into a digest of
// rounded figures) and nothing else, and is told to use only those figures. Code then checks every
// number in what it wrote against the digest: the sentences carrying a figure not in it go back for repair, and any
// sentence still carrying an unbacked number is removed and counted. Cached per scorecard and filter set.
//
// Model by depth (OpenRouter prices checked 2026-11-08): Light and Standard use GPT-5.6 Luna ($0.20 /
// $1.20 per M), about $0.015 a reading, so a Standard run stays near 10 cents; Extended and deeper use
// Claude Sonnet 5.5 ($2 / $10 per M), about $0.18 (measured on the Extended Jawa run: one writing pass and one repair pass), the strongest at careful, grounded business writing.
// The setting explain_model overrides both.
import { q, db, now, getSetting } from './db.js';
import { cred, OPENROUTER_FEE } from './llm.js';
import { charge, withCost, storyCost } from './ledger.js';
import { budgetFor } from './apify.js';

db.exec(`CREATE TABLE IF NOT EXISTS score_explain (scorecard_id TEXT, fkey TEXT, model TEXT, json TEXT, cost REAL, removed INTEGER, at INTEGER, PRIMARY KEY (scorecard_id, fkey));`);

export const EXPLAIN_MODELS = {
  quick: { id: 'openai/gpt-5.6-luna', name: 'GPT-5.6 Luna', in: 0.2, out: 1.2, est: 0.015 },
  best: { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', in: 2, out: 10, est: 0.18 },
};
export function explainModel(depth) {
  const o = getSetting('explain_model', ''); if (o) return { id: o, name: o, est: 0.05 };
  return ['light', 'standard'].includes(depth) ? EXPLAIN_MODELS.quick : EXPLAIN_MODELS.best;
}

// The dashboard's sections, in order, with what each one shows (the model writes one reading per key).
export const SECTIONS = [
  ['score', 'The score and its components'], ['findings', 'The plain statements generated from the numbers'], ['share_of_voice', 'Share of voice by channel, media type and audience'],
  ['channels', 'Every channel and platform: volume, share, net tone, negative share'], ['time', 'Mentions and tone over time, spike days, Wikipedia attention'], ['narratives', 'The narratives and how each is received'],
  ['audience', 'Audience segments, places, languages and emotions'], ['drivers', 'What drives negativity: groups with unusually high or low negative shares'], ['correlations', 'Correlation matrices and which channel moves first'],
  ['crosstabs', 'Crosstabs: which combinations over- or under-index'], ['ai', 'AI answer engines: recognition, unprompted visibility, rank, tone, framing, cited sources, stability'],
  ['search', 'Google results page: own results, ads, questions people ask, related searches'], ['words', 'Words and hashtags that mark negative and positive mentions'], ['outlets', 'Outlets and named accounts'],
];
const KEYS = SECTIONS.map(([k]) => k);

// ---------- The digest: every figure the model may use, rounded the way it should be quoted.
const P = (x) => (x == null ? null : Math.round(100 * x) + '%');
const R = (x, d = 2) => (x == null ? null : +(+x).toFixed(d));
const I = (x) => (x == null ? null : Math.round(x));
// p-values below 0.001 are quoted as "<0.001", not rounded to 0.
const Pv = (p) => (p == null ? null : p < 0.001 ? '<0.001' : R(p, 3));
const rows = (list, k = 8) => (list || []).slice(0, k).map((r) => ({ name: r.key, mentions: r.n, share: P(r.share), net_tone: R(r.net), negative: P(r.negative), positive: P(r.positive) }));
function topPairs(M, k = 8) {
  if (!M?.vars) return null; const out = [];
  for (let i = 0; i < M.vars.length; i++) for (let j = i + 1; j < M.vars.length; j++) { const r = M.r[i][j], p = M.q?.[i]?.[j] ?? M.p[i][j]; if (r != null && p != null && p < 0.05) out.push({ a: M.vars[i], b: M.vars[j], r: R(r), q: Pv(p) }); }
  return { n: M.n, significant_pairs: out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, k) };
}
export function digest(A, v) {
  const S = A.score; const ser = A.series;
  let time = null;
  if (ser?.days?.length) {
    const all = ser.cols['All mentions']; const h = Math.floor(all.length / 2);
    const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
    const peak = all.indexOf(Math.max(...all));
    const wiki = ser.cols['Wikipedia views'];
    time = { days: all.length, mentions_dated: sum(all), first_half: sum(all.slice(0, h)), second_half: sum(all.slice(h)), busiest_day: ser.days[peak], busiest_day_mentions: all[peak],
      spikes: (A.anomalies || []).map((a) => ({ day: a.day, mentions: a.n, robust_z: R(a.z, 1), net_tone: R(a.net), example: (a.top[0] || '').slice(0, 160) })),
      wikipedia: wiki ? { article: v.attention?.article, total_views: sum(wiki), peak_day_views: Math.max(...wiki.map((x) => x || 0)) } : null };
  }
  const ct = (A.crosstabs || []).map((c) => {
    const cells = []; c.rows.forEach((r, i) => c.cols.forEach((col, j) => { const z = c.resid[i][j]; if (Math.abs(z) >= 2) cells.push({ row: r, col, share_of_row: P(c.rowpct[i][j]), mentions: c.counts[i][j], residual: R(z, 1), direction: z > 0 ? 'more than chance' : 'fewer than chance' }); }));
    return { table: `${c.row} x ${c.col}`, mentions: c.n, chi_square_p: Pv(c.p), q_after_correction: Pv(c.q), survives_correction: c.survives !== false, cramers_v: R(c.cramers_v), reliable: c.n >= 30, notable_cells: cells.sort((a, b) => Math.abs(b.residual) - Math.abs(a.residual)).slice(0, 6) };
  });
  const ai = A.ai ? { answers: A.ai.answers, recognition_rate: P(A.ai.mention_rate), engines: A.ai.engines.map((e) => ({ engine: e.engine, answers: e.answers, recognition: P(e.mention_rate), rank_in_top10: R(e.position, 1), tone: R(e.sentiment), framing: e.framing })),
    by_question: A.ai.by_prompt.map((b) => ({ question: b.prompt, recognition: P(b.mention_rate), tone: R(b.sentiment) })), stability: A.ai.stability ? { repeat_runs: A.ai.stability.runs, same_verdict: P(A.ai.stability.same_verdict), tone_spread: R(A.ai.stability.tone_sd) } : null,
    cited_sources: (A.ai.citations || []).slice(0, 8) } : null;
  const sp = v.serp;
  return {
    subject: v.entity, type: v.type, category: v.context || null, window: `${v.fromDate} to ${v.toDate}`, depth: v.depth.name, filters: A.filters, mentions_analysed: A.n, mentions_total: A.total,
    decision_readiness: A.readiness ? { grade: A.readiness.name, use: A.readiness.use, failing_or_missing: A.readiness.checks.filter((c) => c.state !== 'ok').map((c) => `${c.name}: ${c.detail}`) } : null,
    change_since_previous_run: A.movement ? { statement: A.movement.statement, real_change: A.movement.real, threshold_points: A.movement.threshold } : null,
    score: { name: S.name, value: I(S.value), band: S.band, interval_90: S.lo != null ? [I(S.lo), I(S.hi)] : null, components: S.components.map((c) => ({ name: c.name, weight: P(c.weight), value: I(c.value), how: c.how })) },
    tone: { positive: P(A.tone.positive), neutral: P(A.tone.neutral), negative: P(A.tone.negative), net: R(A.tone.net) },
    findings: A.statements,
    share_of_voice: Object.fromEntries(Object.entries(A.share_of_voice || {}).map(([k, o]) => [k, Object.fromEntries(Object.entries(o).slice(0, 8).map(([a, b]) => [a, P(b)]))])),
    channels: { by_channel: rows(A.by.channel, 12), by_platform: rows(A.by.platform, 10), by_media_type: rows(A.by.media, 6) },
    time,
    narratives: (A.narratives || []).filter((n) => n.id !== 'Unassigned').slice(0, 8).map((n) => ({ label: n.label, thesis: n.thesis, found_in: n.source === 'conversation' ? 'what people say (not the reporting)' : 'the reporting', mentions: n.n, share: P(n.share), net_tone: R(n.net), negative: P(n.negative), late_in_window: P(n.late_share), channels: n.channels })),
    audience: { segments: rows(A.by.segment), places: rows(A.by.geo), languages: rows(A.by.lang, 6), emotions: rows(A.by.emotion, 6), stance: rows(A.by.stance, 6) },
    drivers: (A.drivers || []).filter((d) => d.p != null && d.survives !== false).slice(0, 12).map((d) => ({ group: `${d.dim}: ${d.value}`, mentions: d.n, negative: P(d.neg), interval_95: [P(d.lo), P(d.hi)], lift: R(d.lift), q: Pv(d.q) })),
    correlations: { daily_pearson: topPairs(A.corr?.daily_pearson), daily_spearman: topPairs(A.corr?.daily_spearman), mention_features: topPairs(A.corr?.features), leads: (A.lagged || []).filter((l) => l.survives !== false).slice(0, 6).map((l) => ({ a: l.a, b: l.b, lag_days: l.lag, r: R(l.r), q: Pv(l.q), days: l.n })) },
    collection_recency: A.recency?.leaning ? A.recency.note : null, narrative_coverage: A.narrative_coverage ? { unassigned_share: P(A.narrative_coverage.unassigned) } : null, measured_accuracy: A.accuracy?.statement || null,
    crosstabs: ct, ai,
    search: sp ? { results_read: sp.results, own_results: sp.owned, best_own_position: sp.topOwned, search_ads: sp.ads, ai_overview_shown: sp.overview, people_also_ask: sp.paa, related_searches: sp.related } : null,
    words: A.words ? { negative_markers: A.words.negative.slice(0, 10).map((w) => w.word), positive_markers: A.words.positive.slice(0, 10).map((w) => w.word) } : null,
    hashtags: (A.hashtags || []).slice(0, 8).map((t) => ({ tag: t.tag, uses: t.n, tone: R(t.sentiment) })),
    outlets: { outlets: rows(A.by.outlet, 10), named_accounts: (A.voices || []).slice(0, 8).map((r) => ({ name: r.key, mentions: r.n, net_tone: R(r.net) })) },
  };
}

// ---------- The model call
const ACTION = { type: 'object', additionalProperties: false, required: ['do', 'why', 'owner', 'priority', 'measure'], properties: {
  do: { type: 'string' }, why: { type: 'string' }, owner: { type: 'string' }, priority: { type: 'string', enum: ['high', 'medium', 'low'] }, measure: { type: 'string' } } };
// One list of sections, each tagged with its key: a separate property per section made Anthropic's compiled grammar too large.
const SECTION = { type: 'object', additionalProperties: false, required: ['key', 'read', 'means', 'actions', 'confidence', 'caveat'], properties: {
  key: { type: 'string', enum: KEYS }, read: { type: 'string' }, means: { type: 'string' }, actions: { type: 'array', items: ACTION }, confidence: { type: 'string', enum: ['high', 'medium', 'low'] }, caveat: { type: 'string' } } };
const SCHEMA = { type: 'object', additionalProperties: false, required: ['plan', 'sections'], properties: {
  plan: { type: 'object', additionalProperties: false, required: ['headline', 'summary', 'strengths', 'shortcomings', 'priorities'], properties: {
    headline: { type: 'string' }, summary: { type: 'string' }, strengths: { type: 'array', items: { type: 'string' } }, shortcomings: { type: 'array', items: { type: 'string' } },
    priorities: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['do', 'why', 'owner', 'priority', 'horizon', 'measure', 'section'], properties: {
      do: { type: 'string' }, why: { type: 'string' }, owner: { type: 'string' }, priority: { type: 'string', enum: ['high', 'medium', 'low'] }, horizon: { type: 'string', enum: ['this week', '30 days', '90 days'] }, measure: { type: 'string' }, section: { type: 'string', enum: KEYS } } } } } },
  sections: { type: 'array', items: SECTION } } };

function system(type) {
  const who = type === 'problem' ? 'the authorities, organisations and campaigners responsible for or working on this problem' : type === 'personality' ? 'this person and their team (PR, management, social)' : 'the brand team (marketing, PR, social, customer experience, SEO, product)';
  return `You are a senior brand and reputation analyst writing for ${who}. You are given the complete computed analysis of every mention of the subject in a date window (news, PR, blogs, websites, social posts, comments, video, Reddit, Quora, forums, ads, podcasts, AI answer engines, Google's results page), already scored and tested in code.

Write one entry in "sections" for each of these keys, in this order: ${KEYS.join(', ')}. For each:
- read: how to read the numbers in that section, in plain words, as you would explain to a smart manager who is not a statistician (what the measure is, what scale it is on, what counts as high or low, how far to trust it given the sample).
- means: what these specific numbers mean for ${type === 'problem' ? 'the problem and the people affected' : 'the ' + type}: the real-world interpretation, the opportunity or risk, and how sections connect.
- actions: concrete, specific steps to fix shortcomings or exploit strengths shown in this section. Name the channel, platform, audience, narrative, question or place from the data. Each with why (the figure that justifies it), owner (a team or role), priority, and measure (the figure in this dashboard that should move, and in which direction). No actions where the data shows nothing to act on; never generic advice.
- confidence: high, medium or low, from sample size, p-values and intervals.
- caveat: the main limit on this reading, or "" if none.
Then a plan: headline (one sentence), summary (3 to 5 sentences), strengths, shortcomings, and priorities (6 to 10 actions across sections, most important first, each tied to the section it comes from, with a horizon).

Rules:
- Use only figures that appear in the data, written exactly as given (percentages with %, tone on its -1 to +1 scale, the score out of 100). Do not compute new numbers (no differences, ratios or sums of your own). Counts of things you list (three narratives) are fine.
- Tone is -1 (very negative) to +1 (very positive); net tone is the reach-weighted share of positive minus negative mentions. Lift is a group's negative share divided by the overall negative share; p below 0.05 means the difference is unlikely to be chance. Cramer's V: below 0.15 weak, 0.15 to 0.3 moderate, above 0.3 strong. Correlation r: 0.3 moderate, 0.5 strong; correlation is not causation. A lead of k days is the lagged correlation of day-to-day changes.
- Give the score as its 90% range first ("between 64 and 72"), with the point only as the best estimate. Never call a difference between runs a rise or fall unless change_since_previous_run says real_change is true.
- Match the actions to decision_readiness: when it is Directional, recommend investigating and fixing what the findings show, never targets, budgets or claims built on the score or exact percentages; when it is Exploratory, recommend what to fix in the next run.
- When a section has no data or too little, say so, say what would fill it (a deeper scrape, a longer window), and give no actions.
- Never invent facts about the subject beyond the data; quote narratives, questions and words as given.
- Indian English, plain words, no hype. Return JSON only.`;
}

async function call(model, messages, schema = SCHEMA, maxTokens = 12000) {
  const key = cred('openrouter_key'); if (!key) throw new Error('OpenRouter key not set');
  // No temperature: neither model accepts one, and require_parameters would then find no provider.
  const body = { model: model.id, max_tokens: maxTokens, messages, usage: { include: true }, response_format: { type: 'json_schema', json_schema: { name: 'reading', strict: true, schema } },
    provider: { require_parameters: true, allow_fallbacks: true } };
  if (/gpt-5/.test(model.id)) body.reasoning = { effort: 'low' };
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'DigiMarks', 'HTTP-Referer': 'https://fourdm.com' }, body: JSON.stringify(body), signal: AbortSignal.timeout(240000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error?.message || 'OpenRouter HTTP ' + r.status) + (j.error?.metadata?.raw ? ': ' + String(j.error.metadata.raw).slice(0, 300) : ''));
  const u = j.usage || {};
  const cost = Number(u.cost) > 0 ? +u.cost : (((u.prompt_tokens || 0) * (model.in || 1) + (u.completion_tokens || 0) * (model.out || 5)) / 1e6) * (1 + OPENROUTER_FEE);
  charge('model', `${model.name} (scorecard reading)`, { units: (u.prompt_tokens || 0) + (u.completion_tokens || 0), cost });
  const text = String(j.choices?.[0]?.message?.content || '');
  if (j.choices?.[0]?.finish_reason === 'length') throw new Error('the reading was cut off at the token limit');
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  return { json: JSON.parse(text.slice(s, e + 1)), cost };
}

// ---------- Number checks
const NUM = /(?<![\p{L}\d.])[-+−]?\d+(?:[.,]\d+)*(?:\.\d+)?%?/gu;
const norm = (s) => +String(s).replace(/[−]/g, '-').replace(/,/g, '').replace(/%$/, '');
function allowed(dg) {
  // Numbers are read from the values themselves (a JSON array [74,80] is two numbers, not 7,480); strings are scanned.
  const set = new Set(); const add = (x) => { if (Number.isFinite(x)) { set.add(x); set.add(Math.abs(x)); set.add(Math.round(x * 100) / 100); } };
  const walk = (o) => { if (typeof o === 'number') add(o); else if (typeof o === 'string') for (const m of o.matchAll(NUM)) add(norm(m[0])); else if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
  walk(dg); return set;
}
// A number is backed when it is in the data, is a small count (0 to 12), or is a year or a date part.
function backed(x, set) { if (!Number.isFinite(x)) return true; const a = Math.abs(x); if (a <= 12 && Number.isInteger(a)) return true; if (a >= 1900 && a <= 2100) return true; return set.has(x) || set.has(a) || [...set].some((y) => Math.abs(y - a) <= 0.005); }
function texts(o, path = [], out = []) {
  if (typeof o === 'string') out.push({ path, s: o });
  else if (Array.isArray(o)) o.forEach((x, i) => texts(x, [...path, i], out));
  else if (o && typeof o === 'object') for (const [k, x] of Object.entries(o)) texts(x, [...path, k], out);
  return out;
}
// For tests: the figures in a reading that the digest does not back.
export const unbackedFigures = (json, dg) => unbacked(json, allowed(dg));
function unbacked(json, set) {
  const bad = new Set();
  for (const { s } of texts(json)) for (const m of s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').matchAll(NUM)) if (!backed(norm(m[0]), set)) bad.add(m[0]);
  return [...bad];
}
const split = (s) => s.split(/(?<=[.!?])\s+/);
const numsIn = (sent) => [...sent.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').matchAll(NUM)].map((m) => m[0]);
function badSentences(json, set) {
  const out = [];
  for (const { s } of texts(json)) for (const sent of split(s)) { const nums = numsIn(sent).filter((x) => !backed(norm(x), set)); if (nums.length) out.push({ sent, nums }); }
  return out;
}
function applyFixes(json, fixes) {
  const m = new Map(fixes.map((f) => [f.sent, f.fix]));
  const walk = (o) => { if (typeof o === 'string') return split(o).map((x) => m.get(x) ?? x).join(' '); if (Array.isArray(o)) return o.map(walk); if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x)])); return o; };
  return walk(json);
}
// Remove sentences that still carry an unbacked number.
function scrub(json, set) {
  let removed = 0;
  const fix = (s) => s.split(/(?<=[.!?])\s+/).filter((sent) => { const ok = ![...sent.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').matchAll(NUM)].some((m) => !backed(norm(m[0]), set)); if (!ok) removed++; return ok; }).join(' ');
  const walk = (o) => { if (typeof o === 'string') return fix(o); if (Array.isArray(o)) return o.map(walk); if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, typeof x === 'string' && !['priority', 'horizon', 'section', 'confidence', 'owner'].includes(k) ? fix(x) : walk(x)])); return o; };
  return { json: walk(json), removed };
}

// ---------- Public
const fkeyOf = (filters) => JSON.stringify(Object.entries(filters || {}).filter(([, v]) => v && v.length).sort());
const inflight = new Map(); const failed = new Map();
export function cachedExplain(id, filters) {
  const k = fkeyOf(filters); if (inflight.has(id + '|' + k)) return { state: 'running' };
  const r = q('SELECT model, json, cost, removed, at FROM score_explain WHERE scorecard_id=? AND fkey=?').get(id, k);
  return r ? { state: 'ready', model: r.model, cost: r.cost, removed: r.removed, at: r.at, ...JSON.parse(r.json) } : failed.has(id + '|' + k) ? { state: 'failed', error: failed.get(id + '|' + k) } : { state: 'none' };
}
// The numbers a reading was written from. A reading whose numbers have since changed (new mentions, a changed
// formula) quotes figures that are no longer true, so it is shown as out of date and kept out of reports.
export const basisOf = (A) => [A?.score?.value != null ? Math.round(A.score.value) : '-', A?.n ?? '-', Math.round(100 * (A?.tone?.net ?? 0))].join('|');
export const clearExplain = (id) => { q('DELETE FROM score_explain WHERE scorecard_id=?').run(id); for (const k of failed.keys()) if (k.startsWith(id + '|')) failed.delete(k); };
export function explainEstimate(depth) { const m = explainModel(depth); return { model: m.name, est: m.est }; }

// view: scorecardView(id); getAnalysis: (filters) => analysis. respectBudget: the automatic reading after a build stays within the run's budget.
export function startExplain(id, view, getAnalysis, filters = {}, { respectBudget = false } = {}) {
  const k = fkeyOf(filters); const key = id + '|' + k;
  if (inflight.has(key)) return inflight.get(key);
  const model = explainModel(view.depth.id);
  if (respectBudget) { const b = budgetFor(view.story.id); if (b != null && b - storyCost(view.story.id).total < model.est) return Promise.resolve({ state: 'skipped', reason: 'budget' }); }
  const p = withCost({ story: view.story.id, stage: 'scorecard: reading the numbers' }, async () => {
    const A = await getAnalysis(filters); if (A.empty) throw new Error('No mentions match these filters.');
    const dg = digest(A, view); const set = allowed(dg);
    const msgs = [{ role: 'system', content: system(view.type) }, { role: 'user', content: 'The analysis:\n' + JSON.stringify(dg) }];
    let { json, cost } = await call(model, msgs);
    // Repair, not rewrite: only the sentences carrying a figure that is not in the data go back, with those figures named.
    const bad = badSentences(json, set);
    if (bad.length) {
      const FIX = { type: 'object', additionalProperties: false, required: ['fixes'], properties: { fixes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'text'], properties: { i: { type: 'integer' }, text: { type: 'string' } } } } } };
      const r2 = await call(model, [{ role: 'system', content: 'You correct sentences in a brand report so that every figure is one that appears in the data, exactly as given. Keep the meaning; drop a figure rather than invent one. Return JSON only.' },
        { role: 'user', content: `The data:\n${JSON.stringify(dg)}\n\nSentences to correct (the figures named are not in the data):\n${bad.slice(0, 40).map((b, i) => `${i}. [${b.nums.join(', ')}] ${b.sent}`).join('\n')}\n\nReturn {"fixes":[{"i":0,"text":"corrected sentence"}]}.` }], FIX, 4000).catch(() => null);
      if (r2) { cost += r2.cost; for (const f of r2.json.fixes || []) { const b = bad[f.i]; if (b) b.fix = f.text; } json = applyFixes(json, bad.filter((b) => b.fix)); }
    }
    const s = scrub(json, set); s.json.basis = basisOf(A);
    // Sections as a map by key; one the model left out is marked as not written.
    const map = Object.fromEntries((s.json.sections || []).filter((x) => KEYS.includes(x.key)).map((x) => [x.key, x]));
    for (const k of KEYS) map[k] ||= { key: k, read: '', means: 'No reading was written for this section.', actions: [], confidence: 'low', caveat: '' };
    s.json.sections = map;
    q('INSERT OR REPLACE INTO score_explain(scorecard_id,fkey,model,json,cost,removed,at) VALUES(?,?,?,?,?,?,?)').run(id, k, model.name, JSON.stringify(s.json), cost, s.removed, now());
    return { state: 'ready' };
  }).catch((e) => { failed.set(key, e.message.slice(0, 200)); throw e; }).finally(() => inflight.delete(key));
  failed.delete(key);
  inflight.set(key, p); return p;
}
