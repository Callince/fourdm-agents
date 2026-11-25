// The balanced scorecard — criteria, weights, and the arithmetic that turns a
// set of 1–5 judgements into a ranked shortlist.
//
// The important idea here: THE MODEL JUDGES, THE APP CALCULATES. The Scorer's
// job is to give each candidate a defensible 1–5 on each criterion with the
// evidence behind it. It is NOT asked to do the weighted arithmetic, because
// then a weight change would mean re-running the model — and the user must be
// able to slide a weight and watch the whole shortlist re-rank instantly.
//
// So raw criterion scores are stored once, weights live in their own table, and
// the total is recomputed from both on demand.
const { db } = require('../db');

// A sensible default set, used until The Super CHRO proposes the
// category-specific one. Weights sum to 100.
const DEFAULT_CRITERIA = [
  { name: 'Role-critical skills',            weight: 22, description: 'Depth on the mandate\'s non-negotiable capabilities, evidenced in work actually done.' },
  { name: 'Relevant experience & trajectory', weight: 18, description: 'The shape of the career: scope held, direction of travel, and whether the next step is this job.' },
  { name: 'Demonstrated impact & outcomes',   weight: 16, description: 'Results owned and evidenced, not responsibilities listed.' },
  { name: 'Domain / category fit',            weight: 12, description: 'How transferable their category experience is to this business.' },
  { name: 'Competitive benchmark fit',        weight: 12, description: 'How they compare to the people holding this role at the talent competitors.', owner: 'competitors_eye' },
  { name: 'Beyond-resume signal',             weight: 8,  description: 'What the public professional record adds that the CV does not.', owner: 'social_validator' },
  { name: 'Compensation & offer feasibility', weight: 7,  description: 'Whether this person is closeable inside the budgeted band.' },
  { name: 'Joinability, stability & risk',    weight: 5,  description: 'Notice, mobility, tenure pattern, counter-offer risk.' }
];

// ---- criteria CRUD -----------------------------------------------------------
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function listCriteria(mandateId) {
  return db.prepare(
    'SELECT * FROM scorecard_criteria WHERE mandate_id = ? ORDER BY position ASC, id ASC').all(mandateId);
}

// Seed a mandate's scorecard. `source` entries may come from the mandate form
// (bare name→weight) or from The Super CHRO (full criterion objects).
function setCriteria(mandateId, criteria, owner = 'chro') {
  const rows = (Array.isArray(criteria) ? criteria : []).map((c, i) => ({
    name: String(c.name || c.criterion || '').trim(),
    description: String(c.description || c.what || '').trim(),
    weight: Number(c.weight) || 0,
    anchor_1: String(c.anchor_1 || c.anchor1 || (c.anchors && c.anchors['1']) || '').trim(),
    anchor_3: String(c.anchor_3 || c.anchor3 || (c.anchors && c.anchors['3']) || '').trim(),
    anchor_5: String(c.anchor_5 || c.anchor5 || (c.anchors && c.anchors['5']) || '').trim(),
    evidence: String(c.evidence || c.evidence_rule || '').trim(),
    category_norm: String(c.category_norm || c.category_weight || c.category || '').trim(),
    owner: String(c.owner || owner),
    position: i
  })).filter(c => c.name && c.weight >= 0);
  if (!rows.length) return listCriteria(mandateId);

  db.prepare('DELETE FROM scorecard_criteria WHERE mandate_id = ?').run(mandateId);
  const ins = db.prepare(
    `INSERT INTO scorecard_criteria(mandate_id,name,description,weight,anchor_1,anchor_3,anchor_5,evidence,category_norm,owner,position)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  for (const c of rows) {
    try {
      ins.run(mandateId, c.name, c.description, c.weight, c.anchor_1, c.anchor_3, c.anchor_5, c.evidence, c.category_norm, c.owner, c.position);
    } catch { /* duplicate name in one payload — first wins */ }
  }
  return listCriteria(mandateId);
}

// The scorecard for a mandate, seeding the default set the first time it's asked
// for so the UI and the Scorer always have something concrete to work with.
function ensureCriteria(mandateId, mandate = null) {
  let rows = listCriteria(mandateId);
  if (rows.length) return rows;
  // A user who set weights on the mandate form outranks the built-in default.
  const fromForm = mandate && mandate.scorecard_weights && typeof mandate.scorecard_weights === 'object'
    ? Object.entries(mandate.scorecard_weights).filter(([, v]) => Number(v) > 0).map(([name, weight]) => ({ name, weight }))
    : [];
  return setCriteria(mandateId, fromForm.length ? fromForm : DEFAULT_CRITERIA, fromForm.length ? 'user' : 'default');
}

// Update weights only — the common case, and the one that must never touch the
// judgements. Accepts { criterionName: weight }.
function updateWeights(mandateId, weights) {
  const upd = db.prepare('UPDATE scorecard_criteria SET weight = ? WHERE mandate_id = ? AND name = ?');
  for (const [name, w] of Object.entries(weights || {})) {
    const n = Number(w);
    if (Number.isFinite(n) && n >= 0) upd.run(n, mandateId, name);
  }
  return recompute(mandateId);
}

// ---- the arithmetic ----------------------------------------------------------
// Total out of 100 = Σ (score/5 × weight) / Σweight × 100.
//
// Normalising by the actual weight sum matters: a user who edits weights to
// total 85 or 115 must still get a comparable score out of 100, and a criterion
// nobody could score (no evidence at all) must not silently drag everyone down —
// it is dropped from both sides of the ratio and reported as reduced coverage.
function computeTotal(scorecardRows, criteria) {
  const byName = new Map(criteria.map(c => [norm(c.name), c]));
  // Exact normalised match first; then a containment match, so a criterion the
  // model paraphrased ("Beyond-resume signal (Social Validator)" for
  // "Beyond-resume signal") still counts instead of silently scoring zero.
  const resolve = raw => {
    const n = norm(raw);
    if (!n) return null;
    if (byName.has(n)) return byName.get(n);
    const hits = criteria.filter(c => { const cn = norm(c.name); return cn.includes(n) || n.includes(cn); });
    if (hits.length === 1) return hits[0];
    // Ambiguous: fall back to the strongest word overlap.
    const words = new Set(n.split(' ').filter(w => w.length > 3));
    let best = null, bestScore = 0;
    for (const c of criteria) {
      const cw = norm(c.name).split(' ').filter(w => w.length > 3);
      const overlap = cw.filter(w => words.has(w)).length;
      if (overlap > bestScore) { bestScore = overlap; best = c; }
    }
    return bestScore >= 2 ? best : null;
  };
  let weighted = 0, weightUsed = 0, scored = 0;
  const detail = [];
  const used = new Set();
  for (const row of (scorecardRows || [])) {
    const c = resolve(row.criterion || row.name);
    if (!c || used.has(c.name)) continue;
    used.add(c.name);
    const raw = Number(row.score);
    if (!Number.isFinite(raw)) continue;
    const s = Math.max(0, Math.min(5, raw));
    const contribution = (s / 5) * c.weight;
    weighted += contribution;
    weightUsed += c.weight;
    scored++;
    detail.push({
      criterion: c.name,
      weight: c.weight,
      score: s,
      weighted: Math.round(contribution * 10) / 10,
      max: c.weight,
      evidence: row.evidence || '',
      confidence: row.confidence || ''
    });
  }
  const totalWeight = criteria.reduce((a, c) => a + (Number(c.weight) || 0), 0);
  const total = weightUsed > 0 ? Math.round((weighted / weightUsed) * 1000) / 10 : null;
  return {
    total,
    detail,
    coverage: totalWeight > 0 ? Math.round((weightUsed / totalWeight) * 100) : 0,
    criteriaScored: scored,
    criteriaTotal: criteria.length
  };
}

// Bands are derived, never asked of the model — so two candidates with the same
// number can never end up in different bands.
function bandFor(total) {
  if (total == null) return '';
  if (total >= 80) return 'A · Strong hire';
  if (total >= 65) return 'B · Interview';
  if (total >= 50) return 'C · Possible';
  return 'D · Not now';
}

// Recompute every candidate on a mandate from stored judgements + live weights,
// then re-rank. This is what runs when a weight slider moves.
function recompute(mandateId) {
  const criteria = listCriteria(mandateId);
  if (!criteria.length) return { updated: 0, criteria: [] };
  const cands = db.prepare('SELECT id, scorecard, competitor_fit FROM candidates WHERE mandate_id = ?').all(mandateId);
  const upd = db.prepare('UPDATE candidates SET score = ?, band = ?, scorecard = ?, updated_at = datetime(\'now\') WHERE id = ?');
  let updated = 0;
  for (const c of cands) {
    let rows; try { rows = JSON.parse(c.scorecard || '[]'); } catch { rows = []; }
    if (!Array.isArray(rows) || !rows.length) continue;
    // Competitor's Eye owns its criterion: if it produced a fit score and the
    // Scorer did not cover that criterion, fold it in rather than losing it.
    const compCrit = criteria.find(x => x.owner === 'competitors_eye');
    if (compCrit && c.competitor_fit != null && !rows.some(r => norm(r.criterion) === norm(compCrit.name))) {
      rows = [...rows, { criterion: compCrit.name, score: c.competitor_fit, evidence: 'Benchmarked against the competitor bench by Competitor\'s Eye', confidence: 'medium' }];
    }
    const { total, detail } = computeTotal(rows, criteria);
    upd.run(total, bandFor(total), JSON.stringify(detail.length ? detail : rows), c.id);
    updated++;
  }
  reRank(mandateId);
  return { updated, criteria };
}

function reRank(mandateId) {
  const rows = db.prepare(
    'SELECT id FROM candidates WHERE mandate_id = ? ORDER BY (score IS NULL), score DESC, id ASC').all(mandateId);
  rows.forEach((r, i) => db.prepare('UPDATE candidates SET rank = ? WHERE id = ?').run(i + 1, r.id));
}

// The scorecard rendered for an agent prompt — the Scorer must score exactly
// these criteria, on exactly these anchors.
function criteriaBlock(mandateId) {
  const rows = listCriteria(mandateId);
  if (!rows.length) return '';
  const total = rows.reduce((a, c) => a + c.weight, 0);
  const lines = rows.map((c, i) => {
    const bits = [`${i + 1}. ${c.name} — weight ${c.weight}%`];
    if (c.description) bits.push(`   what it measures: ${c.description}`);
    if (c.anchor_1) bits.push(`   score 1 = ${c.anchor_1}`);
    if (c.anchor_3) bits.push(`   score 3 = ${c.anchor_3}`);
    if (c.anchor_5) bits.push(`   score 5 = ${c.anchor_5}`);
    if (c.evidence) bits.push(`   admissible evidence: ${c.evidence}`);
    if (c.category_norm) bits.push(`   category norm: ${c.category_norm}`);
    return bits.join('\n');
  });
  return `THE BALANCED SCORECARD FOR THIS MANDATE (set by The Super CHRO against category norms, and editable by the user — these are binding):
${lines.join('\n')}
Total weight: ${total}%

SCORE EACH CRITERION 1–5 ON THESE ANCHORS. Do NOT compute weighted values or a total — the application does that arithmetic from your 1–5 judgements and the live weights, so that the user can change a weight and see the shortlist re-rank without re-running you. Your job is the judgement and the evidence behind it.`;
}

module.exports = {
  DEFAULT_CRITERIA, listCriteria, setCriteria, ensureCriteria, updateWeights,
  computeTotal, recompute, reRank, bandFor, criteriaBlock
};
