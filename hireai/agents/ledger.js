// The candidate ledger — HireAI's one shared object for people.
//
// Four agents touch the same person: the Talent Churner creates them, the Social
// Validator adds the beyond-the-resume read, Competitor's Eye benchmarks their
// market and the Scorer scores them. If each of those agents emitted its own
// separate list, nothing would line up: names drift, spellings differ, and the
// final scorecard ends up scoring people the sourcing agent never surfaced.
//
// So every agent writes into ONE ledger, matched on a stable identity key
// (profile URL when there is one, otherwise normalised name + company). Anything
// an agent mentions that the ledger has never seen is still admitted — a genuine
// late discovery is not thrown away — but it is admitted as a new row, not as a
// silent duplicate of an existing one.
const { db } = require('../db');
const scorecard = require('./scorecard');

// ---- identity ---------------------------------------------------------------
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Strip query strings and trailing slashes so the same profile always keys alike.
function normUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const x = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch { return norm(s); }
}
function identOf(c) {
  const url = normUrl(c.profile_url || c.profileUrl || c.linkedin || c.url);
  if (url) return url;
  const n = norm(c.name);
  const co = norm(c.current_company || c.company);
  return n ? `${n}${co ? `@${co}` : ''}` : '';
}

// ---- normalisation ----------------------------------------------------------
// Models vary their key names between runs; accept the obvious synonyms so a
// perfectly good answer is never dropped over a field name.
const pick = (o, ...keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return ''; };
const asList = v => Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).filter(Boolean)
  : String(v || '').split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
const jstr = v => JSON.stringify(v ?? (Array.isArray(v) ? [] : {}));

function normalize(c) {
  if (!c || typeof c !== 'object') return null;
  const ident = identOf(c);
  if (!ident) return null;
  return {
    ident,
    name: String(pick(c, 'name', 'candidate', 'full_name', 'fullName') || '').trim(),
    headline: String(pick(c, 'headline', 'summary', 'title_line') || '').trim(),
    current_title: String(pick(c, 'current_title', 'title', 'designation', 'currentTitle') || '').trim(),
    current_company: String(pick(c, 'current_company', 'company', 'employer', 'currentCompany') || '').trim(),
    location: String(pick(c, 'location', 'city', 'geo', 'base_location') || '').trim(),
    profile_url: String(pick(c, 'profile_url', 'profileUrl', 'linkedin', 'url', 'link') || '').trim(),
    other_profiles: jstr(typeof c.other_profiles === 'object' ? c.other_profiles : {}),
    source: String(pick(c, 'source', 'channel', 'platform') || '').trim(),
    source_detail: String(pick(c, 'source_detail', 'how_found', 'search_used') || '').trim(),
    experience_years: String(pick(c, 'experience_years', 'experience', 'years', 'yoe') || '').trim(),
    education: String(pick(c, 'education', 'qualification', 'degree') || '').trim(),
    skills: jstr(asList(pick(c, 'skills', 'key_skills', 'capabilities'))),
    career_track: String(pick(c, 'career_track', 'trajectory', 'career', 'career_summary') || '').trim(),
    fit_notes: String(pick(c, 'fit_notes', 'why', 'fit', 'rationale', 'why_shortlisted') || '').trim(),
    is_competitor: c.is_competitor ? 1 : 0,
    est_comp: String(pick(c, 'est_comp', 'estimated_compensation', 'comp', 'salary') || '').trim(),
    evidence: jstr(asList(pick(c, 'evidence', 'sources', 'citations')))
  };
}

// ---- write paths -------------------------------------------------------------
// Insert or merge a batch of candidates (the Talent Churner's output). Existing
// rows are updated field-by-field, and a blank incoming value never overwrites a
// value the ledger already holds — a later agent thinning its answer must not
// erase the sourcing agent's work.
function upsert(mandateId, list) {
  const rows = (Array.isArray(list) ? list : []).map(normalize).filter(Boolean);
  let added = 0, merged = 0;
  for (const r of rows) {
    const existing = db.prepare('SELECT * FROM candidates WHERE mandate_id = ? AND ident = ?').get(mandateId, r.ident);
    if (!existing) {
      const cols = Object.keys(r);
      db.prepare(
        `INSERT INTO candidates(mandate_id,${cols.join(',')}) VALUES(?,${cols.map(() => '?').join(',')})`
      ).run(mandateId, ...cols.map(c => r[c]));
      added++;
      continue;
    }
    const sets = [], vals = [];
    for (const [k, v] of Object.entries(r)) {
      if (k === 'ident') continue;
      const empty = v === '' || v === '[]' || v === '{}' || (k === 'is_competitor' && !v);
      if (empty) continue;
      sets.push(`${k} = ?`); vals.push(v);
    }
    if (sets.length) {
      db.prepare(`UPDATE candidates SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`)
        .run(...vals, existing.id);
    }
    merged++;
  }
  return { added, merged, total: count(mandateId) };
}

// Find the ledger row an agent's item refers to. Exact identity first, then an
// unambiguous name match — models rarely echo a URL back perfectly, but they do
// keep the name.
function match(mandateId, item) {
  const ident = identOf(item);
  if (ident) {
    const hit = db.prepare('SELECT * FROM candidates WHERE mandate_id = ? AND ident = ?').get(mandateId, ident);
    if (hit) return hit;
  }
  const n = norm(pick(item, 'name', 'candidate', 'full_name'));
  if (!n) return null;
  const all = db.prepare('SELECT * FROM candidates WHERE mandate_id = ?').all(mandateId);
  const byName = all.filter(r => norm(r.name) === n);
  return byName.length === 1 ? byName[0] : null;
}

// Merge the Social Validator's read onto the matching rows.
function applySocial(mandateId, list) {
  let updated = 0, unmatched = [];
  for (const item of (Array.isArray(list) ? list : [])) {
    const row = match(mandateId, item);
    if (!row) { unmatched.push(item); continue; }
    const social = {
      achievements: asList(pick(item, 'achievements', 'notable_achievements', 'verified_achievements')),
      communities: asList(pick(item, 'communities', 'knowledge_groups', 'groups', 'memberships')),
      activity: asList(pick(item, 'activity', 'social_activity', 'professional_activity')),
      content: asList(pick(item, 'content', 'content_preferences', 'topics', 'interests')),
      speaking: asList(pick(item, 'speaking', 'talks', 'publications', 'writing')),
      professional_knowledge: asList(pick(item, 'professional_knowledge', 'knowledge', 'learning', 'upskilling')),
      verification: String(pick(item, 'verification', 'claims_check', 'verified') || ''),
      confidence: String(pick(item, 'confidence', 'certainty') || '')
    };
    // The three graded reads the spec asks for. Kept numeric and separate from
    // the prose so the dashboard can chart them and the Scorer can cite them.
    const num = (...keys) => { const v = Number(pick(item, ...keys)); return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null; };
    const scores = {
      sentiment: num('sentiment_score', 'sentiment'),
      sentiment_label: String(pick(item, 'sentiment_label', 'sentiment_summary') || ''),
      intelligence: num('intelligence_score', 'social_intelligence_score', 'social_media_intelligence'),
      professional_knowledge: num('professional_knowledge_score', 'knowledge_score'),
      footprint: String(pick(item, 'footprint', 'public_footprint') || '')
    };
    db.prepare(
      `UPDATE candidates SET social = ?, social_scores = ?, beyond_resume = ?, flags = ?, evidence = ?,
       stage = CASE WHEN stage = 'scored' THEN stage ELSE 'validated' END,
       updated_at = datetime('now') WHERE id = ?`
    ).run(
      JSON.stringify(social),
      JSON.stringify(scores),
      String(pick(item, 'beyond_resume', 'read', 'implication', 'on_the_job_implication', 'assessment') || ''),
      JSON.stringify(asList(pick(item, 'flags', 'risks', 'watch_outs', 'concerns'))),
      JSON.stringify([...JSON.parse(row.evidence || '[]'), ...asList(pick(item, 'evidence', 'sources'))].slice(0, 40)),
      row.id
    );
    updated++;
  }
  return { updated, unmatched: unmatched.length };
}

// Merge Competitor's Eye market read (comp estimates, competitor flag).
function applyBenchmark(mandateId, list) {
  let updated = 0;
  for (const item of (Array.isArray(list) ? list : [])) {
    const row = match(mandateId, item);
    if (!row) continue;
    const comp = String(pick(item, 'est_comp', 'estimated_compensation', 'comp_estimate', 'salary_estimate') || '');
    const isComp = item.is_competitor !== undefined ? (item.is_competitor ? 1 : 0) : row.is_competitor;
    // The 1–5 fit against the competitor bench. This is a scorecard criterion in
    // its own right, owned by this agent rather than by the Scorer.
    const rawFit = Number(pick(item, 'competitor_fit', 'fit_score', 'bench_fit', 'benchmark_score'));
    const fit = Number.isFinite(rawFit) ? Math.max(1, Math.min(5, rawFit)) : row.competitor_fit;
    db.prepare(
      `UPDATE candidates SET est_comp = COALESCE(NULLIF(?, ''), est_comp), is_competitor = ?,
       competitor_fit = ?, competitor_notes = COALESCE(NULLIF(?, ''), competitor_notes),
       stage = CASE WHEN stage = 'scored' THEN stage ELSE 'benchmarked' END,
       updated_at = datetime('now') WHERE id = ?`
    ).run(comp, isComp, fit ?? null,
      String(pick(item, 'market_position', 'benchmark_notes', 'notes', 'buy_cost') || ''), row.id);
    updated++;
  }
  return { updated };
}

// Contact details, written ONLY by the enrichment layer from a real source.
// No agent path reaches this function — a model must never be able to write an
// email address or a phone number, because a plausible-looking fabricated one is
// worse than none at all.
function applyContacts(mandateId, list) {
  let updated = 0, found = 0;
  for (const item of (Array.isArray(list) ? list : [])) {
    const row = match(mandateId, item);
    if (!row) continue;
    const email = String(item.email || '').trim();
    const phone = String(item.phone || '').trim();
    const status = email && phone ? 'found' : (email || phone) ? 'partial' : 'not_found';
    db.prepare(
      `UPDATE candidates SET email = COALESCE(NULLIF(?, ''), email), phone = COALESCE(NULLIF(?, ''), phone),
       contact_source = COALESCE(NULLIF(?, ''), contact_source),
       contact_confidence = COALESCE(NULLIF(?, ''), contact_confidence),
       contact_status = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(email, phone, String(item.source || '').trim(), String(item.confidence || '').trim(), status, row.id);
    updated++;
    if (email || phone) found++;
  }
  return { updated, found };
}

// Merge the Scorer's judgements. Note what this does NOT do: it does not trust
// any total the model produced. It stores the 1–5 per criterion with its
// evidence, then hands off to scorecard.recompute(), which derives every total,
// band and rank from the live weights. That is what makes a weight slider
// re-rank the shortlist instantly and consistently.
function applyScores(mandateId, list) {
  let updated = 0;
  for (const item of (Array.isArray(list) ? list : [])) {
    const row = match(mandateId, item);
    if (!row) continue;
    const card = Array.isArray(item.scorecard) ? item.scorecard
      : Array.isArray(item.criteria) ? item.criteria
      : Array.isArray(item.breakdown) ? item.breakdown : [];
    const clean = card.map(x => ({
      criterion: String(x.criterion || x.name || '').trim(),
      score: Number(x.score),
      evidence: String(x.evidence || x.reason || '').trim(),
      confidence: String(x.confidence || '').trim()
    })).filter(x => x.criterion && Number.isFinite(x.score));
    db.prepare(
      `UPDATE candidates SET scorecard = ?, rationale = ?, flags = CASE WHEN ? <> '[]' THEN ? ELSE flags END,
       stage = 'scored', updated_at = datetime('now') WHERE id = ?`
    ).run(
      JSON.stringify(clean),
      String(pick(item, 'rationale', 'reasoning', 'why', 'justification') || ''),
      JSON.stringify(asList(pick(item, 'risks', 'flags'))), JSON.stringify(asList(pick(item, 'risks', 'flags'))),
      row.id
    );
    updated++;
  }
  // Every total, band and rank is derived here, from the live weights.
  const r = scorecard.recompute(mandateId);
  return { updated, recomputed: r.updated };
}

const reRank = mandateId => scorecard.reRank(mandateId);

// ---- read paths --------------------------------------------------------------
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const hydrate = r => r && ({
  ...r,
  skills: parse(r.skills, []),
  flags: parse(r.flags, []),
  evidence: parse(r.evidence, []),
  scorecard: parse(r.scorecard, []),
  social: parse(r.social, {}),
  social_scores: parse(r.social_scores, {}),
  intent: parse(r.intent, {}),
  other_profiles: parse(r.other_profiles, {})
});

const list = mandateId => db.prepare(
  'SELECT * FROM candidates WHERE mandate_id = ? ORDER BY (rank IS NULL), rank ASC, id ASC').all(mandateId).map(hydrate);
const count = mandateId =>
  db.prepare('SELECT COUNT(*) c FROM candidates WHERE mandate_id = ?').get(mandateId).c;
const clear = mandateId => db.prepare('DELETE FROM candidates WHERE mandate_id = ?').run(mandateId);

// The ledger rendered for an agent prompt. `detail` controls how much of each
// person is shown: the Social Validator needs the identity and the profile URL,
// the Scorer needs everything that has been learned about them.
const LEDGER_CAP = 60000;
function ledgerText(mandateId, detail = 'full') {
  const rows = list(mandateId);
  if (!rows.length) return '';
  const lines = rows.map((c, i) => {
    const bits = [`${i + 1}. ${c.name || '(unnamed)'}`];
    if (c.current_title || c.current_company) bits.push(`${c.current_title}${c.current_company ? ` @ ${c.current_company}` : ''}`);
    if (c.location) bits.push(c.location);
    if (c.experience_years) bits.push(`${c.experience_years} yrs`);
    if (c.profile_url) bits.push(c.profile_url);
    let out = `- ${bits.join(' · ')}`;
    if (detail === 'brief') return out;
    if (c.education) out += `\n    education: ${c.education}`;
    if (c.skills.length) out += `\n    skills: ${c.skills.slice(0, 14).join(', ')}`;
    if (c.career_track) out += `\n    track: ${c.career_track}`;
    if (c.fit_notes) out += `\n    fit: ${c.fit_notes}`;
    if (c.est_comp) out += `\n    est. comp: ${c.est_comp}`;
    if (detail === 'full') {
      const s = c.social || {};
      const social = [
        s.achievements?.length ? `achievements: ${s.achievements.slice(0, 5).join('; ')}` : '',
        s.communities?.length ? `communities: ${s.communities.slice(0, 5).join('; ')}` : '',
        s.speaking?.length ? `speaking/writing: ${s.speaking.slice(0, 4).join('; ')}` : '',
        s.content?.length ? `content focus: ${s.content.slice(0, 5).join('; ')}` : ''
      ].filter(Boolean);
      if (social.length) out += `\n    social validation → ${social.join(' | ')}`;
      if (c.beyond_resume) out += `\n    beyond the resume: ${c.beyond_resume}`;
      if (c.flags.length) out += `\n    flags: ${c.flags.join('; ')}`;
      if (c.score != null) out += `\n    score: ${c.score}${c.band ? ` (${c.band})` : ''}`;
    }
    return out;
  });
  let text = `CANDIDATE LEDGER — the ${rows.length} people already in this mandate. These are the SAME people you must work on. Refer to each by the exact name and profile URL below so your output merges onto the right person; do not rename, re-spell or re-derive them.\n\n${lines.join('\n')}`;
  if (text.length > LEDGER_CAP) text = `${text.slice(0, LEDGER_CAP)}\n…[ledger truncated to fit]`;
  return text;
}

module.exports = { upsert, applySocial, applyBenchmark, applyContacts, applyScores, list, count, clear, ledgerText, identOf, match, reRank };
