// Brief vs reality.
//
// Every agent that meets the market discovers something the mandate got wrong:
// an experience band nobody occupies at that title, a budget below the floor, a
// must-have the category does not produce, a location that halves the pool. In a
// normal pipeline that finding lives in a paragraph the model wrote and dies
// there — the next agent works from the same wrong brief and repeats it.
//
// So findings become PROPOSED CHANGES against a named mandate field. The user
// accepts, edits or rejects each one; an accepted change is written back to the
// mandate, and every agent that runs afterwards reads the corrected brief.
//
// Accepting a change is deliberately consequential: it alters the mandate, which
// alters the cache fingerprint, which means downstream agents re-run rather than
// serving a stale answer built on the old assumption. That is the point.
const { db } = require('../db');

// The mandate fields an agent may propose changing, with how each is written
// back. Anything outside this list is recorded for the user to read but can
// never be auto-applied — an agent must not be able to rewrite arbitrary state.
const FIELDS = {
  role_title:          { label: 'Role title', kind: 'text' },
  seniority:           { label: 'Seniority', kind: 'text' },
  experience_min:      { label: 'Experience from (years)', kind: 'text' },
  experience_max:      { label: 'Experience to (years)', kind: 'text' },
  education:           { label: 'Education', kind: 'text' },
  must_have_skills:    { label: 'Must-have skills', kind: 'list' },
  good_to_have_skills: { label: 'Good-to-have skills', kind: 'list' },
  locations:           { label: 'Hiring locations', kind: 'list' },
  competitors:         { label: 'Talent competitors', kind: 'list' },
  work_model:          { label: 'Work model', kind: 'text' },
  comp_range:          { label: 'Budgeted band', kind: 'text' },
  comp_structure:      { label: 'Compensation structure', kind: 'text' },
  notice_period:       { label: 'Acceptable notice', kind: 'text' },
  timeline:            { label: 'Timeline to close', kind: 'text' },
  shortlist_size:      { label: 'Shortlist size', kind: 'text' },
  deal_breakers:       { label: 'Deal-breakers', kind: 'text' },
  responsibilities:    { label: 'Responsibilities', kind: 'text' },
  success_metrics:     { label: 'Success metrics', kind: 'text' },
  openings:            { label: 'Openings', kind: 'text' },
  industry:            { label: 'Industry', kind: 'text' },
  job_domain:          { label: 'Job domain', kind: 'text' },
  culture_notes:       { label: 'Culture & values signals', kind: 'text' },
  team_context:        { label: 'Team context', kind: 'text' },
  diversity_goals:     { label: 'Diversity goals', kind: 'text' }
};
const FIELD_KEYS = Object.keys(FIELDS);

const SEVERITY = new Set(['blocking', 'high', 'medium', 'low']);
const norm = s => String(s || '').trim();
// Models name a field a dozen ways; map the obvious aliases onto the real column.
const ALIAS = {
  experience: 'experience_min', experience_years: 'experience_min', years_of_experience: 'experience_min',
  experience_range: 'experience_min', min_experience: 'experience_min', max_experience: 'experience_max',
  salary: 'comp_range', compensation: 'comp_range', budget: 'comp_range', comp: 'comp_range',
  compensation_band: 'comp_range', salary_range: 'comp_range', ctc: 'comp_range',
  skills: 'must_have_skills', must_haves: 'must_have_skills', required_skills: 'must_have_skills',
  nice_to_have: 'good_to_have_skills', location: 'locations', geography: 'locations', geographies: 'locations',
  title: 'role_title', role: 'role_title', level: 'seniority', qualification: 'education',
  notice: 'notice_period', deadline: 'timeline', time_to_hire: 'timeline',
  shortlist: 'shortlist_size', positions: 'openings', headcount: 'openings',
  talent_competitors: 'competitors', category: 'industry'
};
function resolveField(raw) {
  const k = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (FIELDS[k]) return k;
  if (ALIAS[k]) return ALIAS[k];
  const hit = FIELD_KEYS.find(f => f.includes(k) || k.includes(f));
  return hit || '';
}

const asText = v => Array.isArray(v) ? v.join('\n') : norm(v);

// Record what an agent proposed. Unknown fields are kept as advisory-only rows
// so nothing an agent noticed is silently lost.
function record(mandateId, agent, list) {
  const rows = Array.isArray(list) ? list : [];
  let added = 0, skipped = 0;
  const ins = db.prepare(
    `INSERT INTO brief_adjustments(mandate_id,agent,field,label,current_value,proposed_value,reason,evidence,impact,severity)
     VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(mandate_id, agent, field, proposed_value) DO NOTHING`);
  for (const a of rows) {
    if (!a || typeof a !== 'object') continue;
    const field = resolveField(a.field || a.mandate_field || a.target);
    const proposed = asText(a.proposed_value ?? a.proposed ?? a.recommendation ?? a.suggested);
    if (!proposed) { skipped++; continue; }
    const sev = SEVERITY.has(String(a.severity || '').toLowerCase()) ? String(a.severity).toLowerCase() : 'medium';
    const r = ins.run(mandateId, agent, field || `advisory:${norm(a.field) || 'general'}`,
      field ? FIELDS[field].label : norm(a.label || a.field) || 'Advisory note',
      asText(a.current_value ?? a.current ?? a.brief_says),
      proposed, norm(a.reason || a.why), asText(a.evidence), norm(a.impact), sev);
    if (r.changes) added++;
  }
  return { added, skipped, pending: countPending(mandateId) };
}

const list = (mandateId, status) => db.prepare(
  status ? 'SELECT * FROM brief_adjustments WHERE mandate_id = ? AND status = ? ORDER BY CASE severity WHEN \'blocking\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, id ASC'
         : 'SELECT * FROM brief_adjustments WHERE mandate_id = ? ORDER BY status = \'pending\' DESC, CASE severity WHEN \'blocking\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, id ASC'
).all(...(status ? [mandateId, status] : [mandateId]));

const countPending = mandateId =>
  db.prepare("SELECT COUNT(*) c FROM brief_adjustments WHERE mandate_id = ? AND status = 'pending'").get(mandateId).c;

const applicable = row => row && !String(row.field).startsWith('advisory:') && FIELDS[row.field];

// Accept (optionally with the user's own edit), or reject. Accepting writes the
// value onto the mandate — which is what makes every later agent see it.
function resolve(mandateId, id, status, editedValue = null) {
  const row = db.prepare('SELECT * FROM brief_adjustments WHERE id = ? AND mandate_id = ?').get(id, mandateId);
  if (!row) throw new Error('Adjustment not found');
  if (status !== 'accepted' && status !== 'rejected') throw new Error('status must be accepted or rejected');

  let applied = '';
  if (status === 'accepted') {
    if (!applicable(row)) throw new Error('This finding is advisory — it names no mandate field that can be changed automatically. Edit the mandate directly.');
    const value = editedValue != null ? asText(editedValue) : row.proposed_value;
    const spec = FIELDS[row.field];
    const stored = spec.kind === 'list'
      ? JSON.stringify(value.split(/[\n,]+/).map(s => s.trim()).filter(Boolean))
      : value;
    db.prepare(`UPDATE mandates SET ${row.field} = ?, updated_at = datetime('now') WHERE id = ?`).run(stored, mandateId);
    applied = value;
  }
  db.prepare("UPDATE brief_adjustments SET status = ?, applied_value = ?, resolved_at = datetime('now') WHERE id = ?")
    .run(status, applied, id);
  return { ...row, status, applied_value: applied };
}

// Accept or reject everything still pending, in one action.
function resolveAll(mandateId, status) {
  const rows = list(mandateId, 'pending');
  const out = { accepted: 0, rejected: 0, skipped: [] };
  for (const r of rows) {
    try { resolve(mandateId, r.id, status); status === 'accepted' ? out.accepted++ : out.rejected++; }
    catch (e) { out.skipped.push({ id: r.id, field: r.field, why: e.message }); }
  }
  return out;
}

// What the next agent is told about all this. Accepted changes are stated as
// settled so nobody re-litigates them; still-pending ones are flagged so the
// agent knows the brief is contested and can say so.
function reconciliationBlock(mandateId) {
  const accepted = list(mandateId, 'accepted');
  const pending = list(mandateId, 'pending');
  if (!accepted.length && !pending.length) return '';
  const parts = ['BRIEF vs REALITY — what earlier agents found, and what the user decided.'];
  if (accepted.length) {
    parts.push('\nACCEPTED AND ALREADY APPLIED TO THE MANDATE ABOVE — these are settled. Do not re-raise them, and do not propose reverting them:',
      ...accepted.map(a => `- ${a.label}: changed to "${a.applied_value || a.proposed_value}" (raised by ${a.agent}${a.reason ? ` — ${a.reason}` : ''})`));
  }
  const rejected = list(mandateId, 'rejected');
  if (rejected.length) {
    parts.push('\nRAISED AND EXPLICITLY REJECTED BY THE USER — they have chosen to keep the brief as written. Do not raise these again; plan around the constraint instead, and where it costs them, say so once and move on:',
      ...rejected.map(a => `- ${a.label}: they declined "${a.proposed_value}"`));
  }
  if (pending.length) {
    parts.push('\nRAISED BUT NOT YET DECIDED — the user has not ruled on these, so the mandate above still holds. Work to the mandate as written, but note where your output would change if these were accepted:',
      ...pending.map(a => `- ${a.label}: "${a.current_value}" → proposed "${a.proposed_value}" (${a.agent})`));
  }
  return parts.join('\n');
}

// The instruction appended to every agent's schema. Universal — any agent may
// find the brief wrong, and the earlier it is caught the more the chain saves.
const ADJUSTMENT_INSTRUCTION = `
ALSO REQUIRED — a top-level "brief_adjustments" array in the same JSON object.

This is where you record every place the MANDATE AS WRITTEN does not match what the market actually supplies. It is not a complaint list: it is a set of concrete, decidable proposals the hiring team will accept or reject, and an accepted one is written straight back into the brief so every agent after you works from the corrected version.

"brief_adjustments": [
  {
    "field": "the mandate field this changes — one of: role_title, seniority, experience_min, experience_max, education, must_have_skills, good_to_have_skills, locations, competitors, work_model, comp_range, comp_structure, notice_period, timeline, shortlist_size, deal_breakers, responsibilities, success_metrics, openings, industry, job_domain, culture_notes, team_context, diversity_goals",
    "current_value": "what the mandate says now",
    "proposed_value": "exactly what it should say instead — a real value that can be written into the field, not a description of a change",
    "reason": "what the market evidence says, in one or two sentences",
    "evidence": "the specific data behind it — a number, a benchmark, a pool size, a source",
    "impact": "what changes if this is accepted: pool size, time to hire, offer-accept probability, cost",
    "severity": "blocking | high | medium | low"
  }
]

Rules:
- Only raise something you can EVIDENCE from your own research. A preference is not an adjustment.
- "proposed_value" must be a usable value. For a skills or locations field, give the full replacement list. For a number or band, give the number or band.
- Use "blocking" only when the mandate as written cannot be delivered at all.
- Return an empty array if the brief genuinely holds up against what you found. That is a real and useful answer — do not manufacture adjustments to look thorough.
- Do not re-raise anything listed above as already accepted or already rejected by the user.`;

module.exports = {
  FIELDS, FIELD_KEYS, record, list, countPending, resolve, resolveAll,
  reconciliationBlock, ADJUSTMENT_INSTRUCTION, resolveField
};
