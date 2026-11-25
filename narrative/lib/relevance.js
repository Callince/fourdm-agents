// Relevance engine: decides which of a story's claims belong in its lenses,
// and what each one is (a fact, a figure, evidence, an official statement, an
// expert view, a cause, an implication, a counterpoint, a reaction, an open
// question, or something a particular reader cares about).
//
// A crawl that follows a story inevitably collects neighbouring stories (same
// party, same city, same week). Lenses used to draw on every claim, so those
// leaked in. Now:
//  1. Focus: the model states what the story is, who it is about and what is out
//     of scope, from the question and the core headlines.
//  2. Code score: each claim is scored on the story's terms (names must be
//     there when the story names people or organisations), its source's
//     headline and its narrative.
//  3. Judgement: the model grades the best-scoring claims against the focus,
//     central, supporting, background or off-topic, tags their roles and
//     marks opinion. The rest keep the code score's grade and pattern roles.
// Lenses then use central and supporting claims only, by role.
import { q, now, tx } from './db.js';
import { complete, hasLLM } from './llm.js';
import { matcher, termsFromPlan } from './match.js';
import { keyset, stem } from './text.js';

export const ROLES = ['fact', 'figure', 'evidence', 'official', 'expert', 'cause', 'implication', 'counterpoint', 'reaction', 'open-question', 'consumer', 'investor', 'employee', 'policy'];
const GRADES = ['central', 'supporting', 'background', 'off-topic'];
const MODEL_LIMIT = 320, BATCH = 32;

// Pattern roles: the fallback when no model is available, and for claims beyond the model's share.
const PAT = {
  figure: /\d/, official: /\b(minister|ministry|government|official|spokesperson|police|court|commission|department|authority|secretary|regulator|corporation)\b/i,
  cause: /\b(because|due to|following|after|amid|as a result|triggered|led to|owing to|in the wake of|blamed)\b/i,
  implication: /\b(will|could|would|is expected to|likely to|set to|plans? to|proposed|upcoming|forecast|projected|may lead)\b/i,
  counterpoint: /\b(denied|denies|refuted|rejected|disputed|false|misleading|not true|criticised|criticized|slammed|questioned|contrary)\b/i,
  reaction: /\b(reacted|slammed|hailed|welcomed|criticised|criticized|protest(ed|s)?|demanded|condemned|opposed)\b/i,
  'open-question': /\b(unclear|not known|yet to|awaited|pending|investigat|no word|did not respond|could not be reached)\b/i,
  consumer: /\b(price|prices|fares?|customers?|consumers?|commuters?|users?|tariff|bill|cost)\b/i,
  investor: /\b(shares?|stock|market|investors?|revenue|profit|earnings|sensex|nifty|crore|funding)\b/i,
  employee: /\b(jobs?|employees?|workers?|staff|wages?|salar(y|ies)|union|strike)\b/i,
  policy: /\b(policy|law|bill|act|regulation|regulator|court|ministry|government|assembly|parliament|notification)\b/i,
};
const patternRoles = (c) => { const r = Object.entries(PAT).filter(([, re]) => re.test(c.text)).map(([k]) => k); if (!r.includes('counterpoint') && c.stance === 'disputes') r.push('counterpoint'); return r.length ? ['fact', ...r] : ['fact']; };

// ---------- focus statement
// The focus is the SUBJECT the reader asked about, with all its angles, never one article's
// angle: headlines only tell the model what has happened, the question sets the scope.
async function focusFor(question, plan, headlines) {
  const facets = (plan.facets || []).map((f) => f.name);
  const fallback = { focus: plan.subject || question, subjects: plan.entities || [], excludes: [], facets };
  if (!hasLLM()) return fallback;
  try {
    const r = await complete('checker', [
      { role: 'system', content: 'You define the scope of a news subject for an editor. The reader\'s question sets the scope; the headlines only show what has been reported, and any single headline may cover just one angle. Return JSON {"focus": one sentence naming the subject as the reader asked it (the event or issue, who and where), broad enough to cover all its angles, "subjects": the people, organisations or places it is about, "excludes": up to 4 neighbouring stories about a DIFFERENT event or issue that share names or places}. Every angle of the subject (results, causes, figures, who is affected, official positions, criticism, reactions, protests, money and market effects, regional and community angles, consequences, later developments) belongs to it and must never be excluded. Use only what the question and headlines say.' },
      { role: 'user', content: JSON.stringify({ question, subject: plan.subject || null, angles: facets, headlines: headlines.slice(0, 24) }) }],
      { schema: { type: 'object', additionalProperties: false, required: ['focus', 'subjects', 'excludes'], properties: { focus: { type: 'string' }, subjects: { type: 'array', items: { type: 'string' } }, excludes: { type: 'array', items: { type: 'string' } } } }, maxTokens: 1500, budget: 0.01 });
    return { focus: String(r.json.focus || question).slice(0, 300), subjects: (r.json.subjects || []).slice(0, 10), excludes: (r.json.excludes || []).slice(0, 4), facets };
  } catch { return fallback; }
}

// ---------- model judgement
const SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'relevance', 'roles', 'opinion'],
  properties: { i: { type: 'integer' }, relevance: { type: 'string', enum: GRADES }, roles: { type: 'array', items: { type: 'string', enum: ROLES } }, opinion: { type: 'boolean' } } } } } };
async function judge(claims, F) {
  const sys = `You decide which sentences belong in a news report about ONE specific story, and what each sentence is.
Subject: ${F.focus}
About: ${F.subjects.join(', ') || 'see the subject'}
${F.facets?.length ? 'Its angles (all part of the subject): ' + F.facets.join('; ') : ''}
${F.excludes.length ? 'Not this story (neighbouring stories that share names or places): ' + F.excludes.join('; ') : ''}
For each numbered sentence return:
- relevance: "central" (directly reports the subject, on any of its angles), "supporting" (directly relevant: its figures, causes, reactions, consequences, the people involved acting on it), "background" (wider context of the same topic, not this story's development), or "off-topic" (another story or event, even if it shares a name, party, place or date).
- roles (any that apply): fact (a reported fact), figure (a number that matters to this story), evidence (a document, dataset, order or official record), official (a statement by an authority or official), expert (an assessment by an independent subject expert, not a politician or spokesperson), cause (why it happened), implication (a consequence or what happens next for this story), counterpoint (disputes, denies, criticises or rebuts this story's main claims or decision), reaction (a response by a party, group or public), open-question (something unresolved or not yet known), consumer, investor, employee, policy (what it means for that reader).
- opinion: true if the sentence is an opinion, accusation or assessment rather than a reported fact.
Judge strictly: a sentence about a different controversy involving the same party or person is off-topic.
Return JSON only: {"items":[{"i":0,"relevance":"central","roles":["fact"],"opinion":false}]}`;
  const out = new Map(); let failed = 0;
  const run = async (batch) => {
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify({ sentences: batch.map((c, i) => ({ i, text: c.text.slice(0, 360), ...(c.speaker ? { speaker: c.speaker } : {}) })) }) }],
        { schema: SCHEMA, maxTokens: 4000, budget: 0.02 });
      for (const it of r.json.items || []) { const c = batch[it.i]; if (c) out.set(c.id, { relevance: GRADES.includes(it.relevance) ? it.relevance : 'background', roles: (it.roles || []).filter((x) => ROLES.includes(x)), opinion: !!it.opinion }); }
    } catch { if (batch.length > 8) { const h = Math.ceil(batch.length / 2); await run(batch.slice(0, h)); await run(batch.slice(h)); } else failed += batch.length; }
  };
  const batches = []; for (let i = 0; i < claims.length; i += BATCH) batches.push(claims.slice(i, i + BATCH));
  for (let i = 0; i < batches.length; i += 5) await Promise.all(batches.slice(i, i + 5).map(run));
  return { out, failed };
}

// ---------- compute
async function compute(storyId) {
  const s = q('SELECT question, title, plan, data FROM stories WHERE id=?').get(storyId); if (!s) return null;
  const plan = JSON.parse(s.plan || '{}'), data = JSON.parse(s.data || '{}');
  const rows = q('SELECT id, text, kind, speaker, stance, status, origins, evidence, sub_narrative FROM claims WHERE story_id=?').all(storyId).map((r) => ({ ...r, evidence: JSON.parse(r.evidence || '[]') }));
  const docIds = [...new Set(rows.flatMap((r) => r.evidence.map((e) => e.doc)).filter(Boolean))];
  const titles = new Map(docIds.length ? q(`SELECT id, title FROM documents WHERE id IN (${docIds.map(() => '?').join(',')})`).all(...docIds).map((d) => [d.id, d.title || '']) : []);
  const terms = termsFromPlan(plan); const m0 = terms.length ? matcher(terms) : () => null;
  const ents = new Set(terms.filter((t) => ['entity', 'brand', 'native'].includes(t.kind)).map((t) => t.term));
  const match = (text) => { const m = m0(text); return m && (!ents.size || m.matched.some((x) => ents.has(x)) || m.matched.length >= 3) ? m : null; };
  const qk = new Set((plan.keywords || []).map((k) => stem(k.toLowerCase())));
  const core = new Set((data.narratives || []).filter((n) => n.kind === 'core').map((n) => n.id));
  // Which sources are about this story: their headline matches the story's terms.
  const docOn = new Map([...titles].map(([id, t]) => [id, !!match(t)]));
  const score = (c) => {
    let sc = 0; const m = match(c.text);
    if (m) sc += 0.4 + Math.min(0.2, 0.05 * m.matched.length);
    if (c.evidence.some((e) => docOn.get(e.doc))) sc += 0.25;
    if (core.has(c.sub_narrative)) sc += 0.15;
    if (qk.size) { const k = keyset(c.text); let h = 0; for (const x of qk) if (k.has(x)) h++; sc += 0.2 * (h / qk.size); }
    return Math.min(1, sc);
  };
  for (const c of rows) c.rscore = score(c);
  const headlines = rows.filter((c) => c.kind === 'headline' && c.evidence.some((e) => docOn.get(e.doc))).sort((a, b) => b.origins - a.origins).map((c) => c.text);
  const F = await focusFor(s.question, plan, headlines.length ? headlines : rows.filter((c) => c.kind === 'headline').map((c) => c.text));
  // An exclusion that matches the story's own terms is a reaction or development, not a neighbour: drop it.
  F.excludes = F.excludes.filter((x) => !match(x));
  const body = rows.filter((c) => !['headline', 'social'].includes(c.kind)).sort((a, b) => b.rscore - a.rscore);
  const toModel = hasLLM() ? body.filter((c) => c.rscore >= 0.15).slice(0, MODEL_LIMIT) : [];
  const { out: judged, failed } = toModel.length ? await judge(toModel, F) : { out: new Map(), failed: 0 };
  const grade = (sc) => (sc >= 0.6 ? 'supporting' : sc >= 0.35 ? 'background' : 'off-topic');
  const upd = q('UPDATE claims SET relevance=?, roles=?, opinion=?, rscore=? WHERE id=? AND story_id=?');
  const counts = Object.fromEntries(GRADES.map((g) => [g, 0]));
  tx(() => {
    for (const c of rows) {
      let rel, roles, opinion;
      if (c.kind === 'social') { rel = 'supporting'; roles = ['reaction']; opinion = 0; }
      else if (c.kind === 'headline') { rel = c.evidence.some((e) => docOn.get(e.doc)) ? 'central' : match(c.text) ? 'supporting' : 'off-topic'; roles = ['fact']; opinion = 0; }
      else if (judged.has(c.id)) { const j = judged.get(c.id); rel = j.relevance; roles = j.roles.length ? j.roles : ['fact']; opinion = j.opinion ? 1 : 0; }
      else { rel = grade(c.rscore); roles = patternRoles(c); opinion = 0; }
      counts[rel]++; upd.run(rel, JSON.stringify(roles), opinion, +c.rscore.toFixed(3), c.id, storyId);
    }
  });
  const d2 = JSON.parse(q('SELECT data FROM stories WHERE id=?').get(storyId).data || '{}');
  d2.focus = { ...F, judged: judged.size, failed, counts, at: now(), model: hasLLM() };
  q('UPDATE stories SET data=? WHERE id=?').run(JSON.stringify(d2), storyId);
  return d2.focus;
}

const running = new Map();
// Compute once per story (or again when forced); every lens waits for it.
export function ensureRelevance(storyId, { force = false } = {}) {
  if (running.has(storyId)) return running.get(storyId);
  if (!force) {
    const done = q("SELECT COUNT(*) n FROM claims WHERE story_id=? AND relevance IS NOT NULL").get(storyId).n;
    const all = q('SELECT COUNT(*) n FROM claims WHERE story_id=?').get(storyId).n;
    if (all && done === all) return Promise.resolve(null);
  }
  const p = compute(storyId).finally(() => running.delete(storyId));
  running.set(storyId, p); return p;
}
