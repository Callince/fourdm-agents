'use strict';
// The programme assessment agent.
//
// One structured Claude call per programme, over an evidence pack assembled and
// computed by code. The call answers the six questions a planner asks about a
// show — what it is, who watches it, how many, how it rates on TV, how it does on
// digital, and which brands it suits — and it answers them in a fixed schema so
// the result can be validated rather than trusted.
//
// Three rules shape the prompt and the validators, all from the architecture:
//
//   1. The model never produces a number. Every figure in the output must already
//      exist in the evidence pack; the validator checks, and a stray number sends
//      the assessment to review rather than to a planner.
//   2. The audience definition must be expressible in BARC's permitted demographic
//      cuts, so the schema only offers those values. A target group a planner
//      cannot buy against is not a target group.
//   3. An absent source is reported as absent. With no currency uploaded, the TV
//      ratings section must say "unavailable"; it may not estimate.

const Anthropic = (() => { const m = require('@anthropic-ai/sdk'); return m.default || m; })();
const { db, nowIso, setting } = require('../db');
const keys = require('../lib/keys');
const evidence = require('./evidence');

// Anthropic first-party prices, USD per million tokens (cached 2026-06-24).
const PRICES = {
  'claude-opus-5': { in: 5, out: 25 },
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-haiku-4-5': { in: 1, out: 5 },
};
const DEFAULT_MODEL = 'claude-opus-5';
const FALLBACK_MODELS = new Set(['claude-opus-5', 'claude-fable-5-1']);

// BARC's permitted demographic cuts under fair usage. The schema offers nothing else.
const SEX = ['Male', 'Female', 'Both'];
const AGE = ['2+', '2-14', '2-21', '15-30', '15-40', '15+', '22-40', '22+'];
const NCCS = ['A', 'B', 'AB', 'CDE', 'All'];
const PLATFORM = ['Pay', 'Free', 'Both'];

const FORMATS = [
  'daily fiction', 'weekly fiction', 'reality or competition', 'comedy or sitcom', 'talk or chat', 'game or quiz',
  'news or current affairs', 'business news', 'film', 'live sport', 'sport magazine or highlights',
  'kids animation', 'kids live action', 'devotional or spiritual', 'music', 'lifestyle, food or travel',
  'documentary or infotainment', 'other',
];

// Advertiser categories a programme can be recommended for. Categories whose
// television advertising is restricted or prohibited in India are deliberately
// absent: surrogate alcohol and tobacco advertising is restricted, and online
// real-money gaming advertising is prohibited. They cannot be "recommended".
const CATEGORIES = [
  'Food and snacks', 'Non-alcoholic beverages', 'Personal care and beauty', 'Home care and hygiene',
  'Baby and child care', 'Health, pharma and OTC', 'Ayurveda and wellness', 'Two-wheelers', 'Cars and SUVs',
  'Tractors and commercial vehicles', 'Banking and payments', 'Insurance', 'Investments and trading',
  'Telecom and internet', 'Consumer durables and appliances', 'Mobile phones and electronics',
  'E-commerce and quick commerce', 'Food delivery and restaurants', 'Fashion and apparel', 'Jewellery',
  'Paints and home improvement', 'Cement and building materials', 'Real estate', 'Education and edtech',
  'Travel and hospitality', 'OTT and media', 'Skill and casual gaming (non-money)', 'Agri inputs',
  'Government and PSU', 'Retail and modern trade', 'Toys and kids products', 'Sports and fitness',
];

const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const str = { type: 'string' };
const ids = { type: 'array', items: { type: 'string' } };
const conf = { type: 'string', enum: ['high', 'medium', 'low'] };

const SCHEMA = obj({
  content: obj({
    summary: str, format: { type: 'string', enum: FORMATS }, genre: str,
    themes: { type: 'array', items: str }, tone: str,
    run_status: { type: 'string', enum: ['ongoing with new episodes', 'limited season', 're-run or library', 'unclear'] },
    evidence: ids, confidence: conf,
  }),
  audience_type: obj({
    primary: obj({
      sex: { type: 'string', enum: SEX }, age_band: { type: 'string', enum: AGE },
      nccs: { type: 'string', enum: NCCS }, platform: { type: 'string', enum: PLATFORM },
      geography: str,
    }),
    secondary: { type: 'array', items: str },
    description: str, rationale: str, evidence: ids, confidence: conf,
  }),
  audience_scale: obj({
    status: { type: 'string', enum: ['measured', 'indicative', 'unavailable'] },
    reading: str, evidence: ids, confidence: conf,
  }),
  tv_ratings: obj({
    status: { type: 'string', enum: ['measured', 'unavailable'] },
    reading: str, evidence: ids,
  }),
  digital: obj({
    status: { type: 'string', enum: ['measured', 'unavailable'] },
    reading: str, strongest_owner: str, evidence: ids, confidence: conf,
  }),
  brand_fit: obj({
    categories: { type: 'array', items: obj({ category: { type: 'string', enum: CATEGORIES }, fit: { type: 'string', enum: ['strong', 'good', 'conditional'] }, why: str, evidence: ids }) },
    avoid: { type: 'array', items: obj({ category: str, why: str }) },
    brand_safety: { type: 'array', items: str },
    integration_ideas: { type: 'array', items: str },
  }),
  gaps: { type: 'array', items: str },
  verdict: str,
});

const SYSTEM = `You are a senior Indian television media planner writing an assessment of one programme for a planning team. You work only from the numbered evidence items you are given.

Rules — these are checked by code after you answer, and a breach sends your assessment to human review:

1. Never write a number that is not in the evidence. Quote figures exactly as they appear. Do not convert units, do not round, do not compute percentages, totals, averages or ratios, and do not estimate viewership. If a figure you would want does not exist in the evidence, say so in words.
2. Cite evidence item ids (for example "E1", "E4") in every "evidence" array. Cite only ids that exist. Every claim must be traceable to a cited item.
3. When a source is missing, report it as missing. If there is no currency item, tv_ratings.status is "unavailable" and its reading says no BARC data was supplied; audience_scale may then be "indicative" (reasoned from slot, channel, carriage and digital signals, clearly labelled as indicative) or "unavailable", never "measured". If there is no digital item, digital.status is "unavailable".
4. The audience definition is an inference unless currency evidence shows it. Choose the primary target group only from the permitted values in the schema, which are BARC's fair-usage demographic cuts, and explain in the rationale which evidence led you there: genre, format, slot, channel line-up, language and carriage.
5. A Wikipedia article that does not name the channel may describe a different language version or an earlier run. Do not transfer channel-specific facts (slot, episode count, cast changes) from it without saying so.
6. Brand fit: recommend categories from the permitted list only, and give a reason grounded in the audience and content. Put anything that would be a poor or risky fit, and any content-sensitivity concern (violence, superstition, regressive portrayals, political content, child audiences and HFSS food), under avoid or brand_safety.
7. Be specific and plain. No marketing language. The verdict is two or three sentences a planner can act on.`;

function client() {
  const key = keys.get('anthropic_key');
  if (!key) {
    const e = new Error('No Anthropic API key is configured. Add one in Settings, or set it in ~/.config/fourdm/connectors.json as "anthropic_key".');
    e.code = 'NO_KEY';
    throw e;
  }
  return new Anthropic({ apiKey: key, maxRetries: 2 });
}

function modelName() { return (setting('assessment_model') || DEFAULT_MODEL).trim(); }
function effort() { return (setting('assessment_effort') || 'high').trim(); }

function renderEvidence(pack) {
  const p = pack.programme;
  const lines = [`Programme: ${p.title}`, `Channel: ${p.channel_name}`, '', 'EVIDENCE'];
  for (const it of pack.items) {
    lines.push('', `[${it.id}] ${it.kind.toUpperCase()} — ${it.source}${it.as_of ? ` (as of ${it.as_of})` : ''}${it.url ? ` — ${it.url}` : ''}`);
    if (it.note) lines.push(`Note: ${it.note}`);
    if (it.query) lines.push(`Query: ${it.query}`);
    if (it.data !== undefined) lines.push(JSON.stringify(it.data, null, 1));
    if (it.text) lines.push(it.text);
  }
  if (pack.gaps.length) {
    lines.push('', 'KNOWN GAPS (sources that were unavailable or returned nothing relevant)');
    for (const g of pack.gaps) lines.push('- ' + g);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// validators
// ---------------------------------------------------------------------------

// Small integers appear in ordinary prose ("two", "3 slots") and are not worth a
// review; BARC's age-band limits are allowed because the schema offers them.
const ALWAYS_ALLOWED = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '14', '15', '21', '22', '30', '40']);

function textFields(value, path = '', out = []) {
  if (typeof value === 'string') out.push({ path, text: value });
  else if (Array.isArray(value)) value.forEach((v, i) => textFields(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    if (k === 'evidence') continue;
    textFields(v, path ? `${path}.${k}` : k, out);
  }
  return out;
}

function validate(result, pack) {
  const issues = [];
  const allowed = evidence.numbersIn(pack.items);
  const kinds = new Set(pack.items.map((i) => i.kind));
  const idset = new Set(pack.items.map((i) => i.id));

  // 1. Every number must come from the evidence.
  for (const f of textFields(result)) {
    for (const m of f.text.match(/\d[\d,]*(?:\.\d+)?/g) || []) {
      const n = evidence.normNum(m);
      if (!allowed.has(n) && !ALWAYS_ALLOWED.has(n)) {
        issues.push({ rule: 'number_not_in_evidence', severity: 'review', where: f.path, detail: `"${m}" does not appear in the evidence` });
      }
    }
  }

  // 2. Every cited id must exist, and substantive sections must cite something.
  const walk = (v, path) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (k === 'evidence' && Array.isArray(x)) {
        for (const id of x) if (!idset.has(id)) issues.push({ rule: 'unknown_citation', severity: 'review', where: path, detail: `cites ${id}, which does not exist` });
      } else walk(x, path ? `${path}.${k}` : k);
    }
  };
  walk(result, '');
  for (const sec of ['content', 'audience_type']) {
    if (!result[sec].evidence.length) issues.push({ rule: 'uncited_section', severity: 'review', where: sec, detail: 'no evidence cited' });
  }

  // 3. Absent sources must be reported absent.
  if (!kinds.has('currency') && result.tv_ratings.status !== 'unavailable') {
    issues.push({ rule: 'ratings_without_currency', severity: 'block', where: 'tv_ratings', detail: 'reports ratings but no BARC currency was supplied' });
  }
  if (!kinds.has('currency') && result.audience_scale.status === 'measured') {
    issues.push({ rule: 'measured_without_currency', severity: 'block', where: 'audience_scale', detail: 'claims a measured audience with no currency evidence' });
  }
  if (!kinds.has('digital') && result.digital.status !== 'unavailable') {
    issues.push({ rule: 'digital_without_data', severity: 'block', where: 'digital', detail: 'reports digital performance with no digital evidence' });
  }

  return {
    passed: issues.length === 0,
    blocking: issues.filter((i) => i.severity === 'block').length,
    status: issues.length ? 'needs_review' : 'done',
    issues,
    checked: ['numbers traced to evidence', 'citations exist', 'absent sources reported absent', 'target group within BARC permitted cuts (schema-enforced)'],
  };
}

// ---------------------------------------------------------------------------
// run
// ---------------------------------------------------------------------------

function latest(programmeId) {
  const row = db.prepare('SELECT * FROM assessments WHERE programme_id=? ORDER BY created_at DESC LIMIT 1').get(programmeId);
  return row ? hydrate(row) : null;
}

function hydrate(row) {
  return {
    ...row,
    result: row.result ? JSON.parse(row.result) : null,
    evidence: row.evidence ? JSON.parse(row.evidence) : null,
    validation: row.validation ? JSON.parse(row.validation) : null,
  };
}

async function assess(programmeId, opts = {}) {
  const log = opts.log || (() => {});
  const started = Date.now();
  const model = opts.model || modelName();
  const anthropic = client();   // fail fast on a missing key, before paying for research

  log('Gathering evidence…');
  const pack = await evidence.build(programmeId, { log });

  if (!opts.force) {
    const prev = db.prepare(
      "SELECT * FROM assessments WHERE programme_id=? AND evidence_hash=? AND model=? AND status IN ('done','needs_review') ORDER BY created_at DESC LIMIT 1"
    ).get(programmeId, pack.hash, model);
    if (prev) { log('Evidence unchanged since the last assessment — served from the database.'); return { ...hydrate(prev), cached: true }; }
  }

  log(`Assessing with ${model}…`);
  const body = {
    model,
    max_tokens: 32000,
    thinking: { type: 'adaptive' },
    output_config: { effort: effort(), format: { type: 'json_schema', schema: SCHEMA } },
    // The system prompt is identical for every programme, so cache it: a batch
    // over a channel then pays full price for it once.
    system: [{ type: 'text', text: SYSTEM + '\n\nPermitted advertiser categories:\n' + CATEGORIES.join('\n'), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: renderEvidence(pack) + '\n\nWrite the assessment.' }],
  };
  if (FALLBACK_MODELS.has(model)) {
    // On a safety decline the API re-runs the request on Anthropic's recommended
    // fallback model inside the same call rather than returning the refusal.
    body.betas = ['server-side-fallback-2026-07-01'];
    body.fallbacks = 'default';
  }

  let msg;
  try {
    const stream = anthropic.beta.messages.stream(body);
    msg = await stream.finalMessage();
  } catch (e) {
    const status = e.status || null;
    const reason = status === 401 ? 'the Anthropic key was rejected'
      : status === 429 ? 'rate limited by the Anthropic API'
      : status === 400 ? 'the request was rejected: ' + (e.message || '')
      : e.message;
    save(programmeId, pack, model, { status: 'failed', error: reason, started });
    throw new Error('Assessment failed — ' + reason);
  }

  const usage = msg.usage || {};
  const price = PRICES[msg.model] || PRICES[model] || PRICES[DEFAULT_MODEL];
  const inTok = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) * 1.25 + (usage.cache_read_input_tokens || 0) * 0.1;
  const cost = +((inTok * price.in + (usage.output_tokens || 0) * price.out) / 1e6).toFixed(4);

  if (msg.stop_reason === 'refusal') {
    save(programmeId, pack, model, { status: 'failed', error: 'The model declined this request' + (msg.stop_details && msg.stop_details.category ? ` (${msg.stop_details.category})` : ''), usage, cost, started });
    throw new Error('The model declined to assess this programme.');
  }
  if (msg.stop_reason === 'max_tokens') {
    save(programmeId, pack, model, { status: 'failed', error: 'The response hit the output limit before finishing', usage, cost, started });
    throw new Error('The assessment was cut off before it finished.');
  }

  const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let result;
  try { result = JSON.parse(text); }
  catch {
    save(programmeId, pack, model, { status: 'failed', error: 'The response was not valid JSON', usage, cost, started });
    throw new Error('The assessment came back malformed.');
  }

  const validation = validate(result, pack);
  const row = save(programmeId, pack, msg.model || model, { status: validation.status, result, validation, usage, cost, started });
  log(`Done — ${validation.status === 'done' ? 'passed every check' : validation.issues.length + ' issue(s) flagged for review'}, $${cost}`);
  return row;
}

function save(programmeId, pack, model, o) {
  const r = db.prepare(
    `INSERT INTO assessments (programme_id,evidence_hash,model,status,result,evidence,validation,input_tokens,output_tokens,cost_usd,duration_ms,error,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(programmeId, pack.hash, model, o.status,
    o.result ? JSON.stringify(o.result) : null,
    JSON.stringify({ items: pack.items, gaps: pack.gaps }),
    o.validation ? JSON.stringify(o.validation) : null,
    o.usage ? (o.usage.input_tokens || 0) + (o.usage.cache_read_input_tokens || 0) + (o.usage.cache_creation_input_tokens || 0) : null,
    o.usage ? o.usage.output_tokens || 0 : null,
    o.cost ?? null, Date.now() - o.started, o.error || null, nowIso());
  return hydrate(db.prepare('SELECT * FROM assessments WHERE id=?').get(Number(r.lastInsertRowid)));
}

// ---------------------------------------------------------------------------
// batch
// ---------------------------------------------------------------------------

// Cost per assessment from history (median of recent real runs), or a stated
// assumption when there is no history yet.
function costEstimate(model = modelName()) {
  const rows = db.prepare("SELECT cost_usd FROM assessments WHERE model=? AND cost_usd IS NOT NULL ORDER BY created_at DESC LIMIT 20").all(model).map((r) => r.cost_usd);
  if (rows.length >= 3) {
    const s = rows.sort((a, b) => a - b);
    return { per_programme: s[Math.floor(s.length / 2)], basis: `median of the last ${rows.length} runs` };
  }
  const assumed = model === 'claude-sonnet-5' ? 0.06 : model === 'claude-haiku-4-5' ? 0.03 : 0.15;
  return { per_programme: assumed, basis: 'assumed — no run history for this model yet' };
}

const MAX_BATCH = 25;

function batchPlan(channelRef, limit = 10) {
  const n = Math.min(MAX_BATCH, Math.max(1, Number(limit) || 10));
  const rows = db.prepare(
    `SELECT id, title, weekly_minutes, primary_slot FROM programmes
      WHERE platform='jiotv' AND channel_ref=? AND is_filler=0 ORDER BY weekly_minutes DESC LIMIT ?`
  ).all(channelRef, n);
  const est = costEstimate();
  const fresh = rows.filter((r) => !latest(r.id));
  return {
    channel_ref: channelRef, model: modelName(), programmes: rows, to_run: fresh.length,
    already_assessed: rows.length - fresh.length,
    estimated_cost_usd: +(fresh.length * est.per_programme).toFixed(2), estimate_basis: est.basis, cap: MAX_BATCH,
  };
}

async function batch(channelRef, limit, opts = {}) {
  const log = opts.log || (() => {});
  const plan = batchPlan(channelRef, limit);
  const out = [];
  let spent = 0;
  for (const p of plan.programmes) {
    if (opts.cancelled && opts.cancelled()) { log('Stopped.'); break; }
    if (!opts.force && latest(p.id)) { log(`• ${p.title} — already assessed, skipped`); continue; }
    log(`• ${p.title}`);
    try {
      const r = await assess(p.id, { log: (m) => log('    ' + m), force: opts.force });
      spent += r.cost_usd || 0;
      out.push({ id: p.id, title: p.title, status: r.status, cost_usd: r.cost_usd });
    } catch (e) {
      out.push({ id: p.id, title: p.title, status: 'failed', error: e.message });
      if (e.code === 'NO_KEY') break;
    }
  }
  log(`Batch complete: ${out.length} assessed, $${spent.toFixed(2)} spent.`);
  return { plan, results: out, spent_usd: +spent.toFixed(4) };
}

module.exports = {
  assess, batch, batchPlan, latest, validate, costEstimate, renderEvidence,
  SCHEMA, SYSTEM, CATEGORIES, FORMATS, AGE, NCCS, SEX, PRICES, DEFAULT_MODEL, MAX_BATCH,
};
