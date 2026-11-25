// The Brain — learning from its own work.
//
// The models here have fixed weights. Nothing you do in this app makes GPT-4o or
// Opus smarter. So "learning" has to mean something concrete and achievable:
//
//   the system accumulates the operator's corrections, scopes them to the brand
//   and the method they came from, and re-applies them to every future run that
//   touches the same brand or method.
//
// That is genuinely how a practitioner improves on an account — not by getting
// cleverer in general, but by remembering that this client hates hedging, that
// their volumes must be pulled for India, that the last deck got sent back for
// burying the recommendation on slide nine.
//
// A star rating on its own teaches nothing; "4/5" is not actionable. What teaches
// is the correction attached to it, distilled into a rule that will still make
// sense in six months to a run that has no memory of this conversation.
const { db } = require('./db');
const cortex = require('./cortex');
const memory = require('./memory');
const cognition = require('./cognition');

db.exec(`
  CREATE TABLE IF NOT EXISTS feedback (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id     INTEGER,
    session_id  INTEGER,
    mode        TEXT,
    rating      INTEGER,                 -- 1..5; 3 is "usable but not what I wanted"
    note        TEXT,                    -- what was wrong, in the operator's words
    correction  TEXT,                    -- what it should have said instead
    entities    TEXT DEFAULT '[]',       -- JSON: brands this run was about
    skills      TEXT DEFAULT '[]',       -- JSON: skills that were active
    learned     INTEGER DEFAULT 0,       -- 1 once lessons have been extracted
    created_at  TEXT DEFAULT (datetime('now'))
  );

  -- Lessons live in the memories table (so they decay, reinforce and consolidate
  -- like everything else). This table only records where each one came from, so
  -- a bad lesson can be traced back to the rating that produced it and removed.
  CREATE TABLE IF NOT EXISTS lessons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_id   INTEGER NOT NULL,
    feedback_id INTEGER,
    scope       TEXT NOT NULL,           -- brand|skill|general
    subject     TEXT,                    -- the brand or skill name
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_lesson_subject ON lessons(scope, subject);

  -- Stated confidence vs the outcome the rating implies, for Brier scoring.
  CREATE TABLE IF NOT EXISTS calibration (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id    INTEGER,
    predicted  REAL NOT NULL,          -- computed confidence at answer time
    outcome    INTEGER NOT NULL,       -- 1 rated good (4-5), 0 rated poor (1-2)
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

const jparse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const norm = s => String(s || '').trim().toLowerCase();

// Entity extraction yields overlapping fragments — "Komaki Electric", "komaki"
// and "electric" all arrive for one client. Left as-is they split the scorecard
// four ways and spawn near-duplicate lessons under slightly different subjects.
// Collapsing to the longest form that contains the others gives one brand.
function canonicalEntities(list) {
  const seen = new Map();
  for (const raw of Array.from(list || [])) {
    const k = norm(raw);
    if (k.length < 3) continue;
    if (!seen.has(k)) seen.set(k, String(raw).trim());
  }
  const keys = [...seen.keys()];
  const kept = keys.filter(k => !keys.some(o => o !== k && o.includes(k)));
  return kept.map(k => seen.get(k));
}

// Two rules saying the same thing in different words are worse than one: they
// double the context cost and make the lesson block read like nagging. Overlap
// of distinctive words is a good enough proxy for "already said this".
const RULE_STOP = new Set(('the a an and or of to for in on at is are be must always never with from that this it its by as not do does use using set').split(' '));
const ruleWords = t => new Set(String(t || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w => !RULE_STOP.has(w)) || []);

function similarity(a, b) {
  const x = ruleWords(a), y = ruleWords(b);
  if (!x.size || !y.size) return 0;
  let hit = 0;
  for (const w of x) if (y.has(w)) hit++;
  return hit / Math.min(x.size, y.size);      // containment, not Jaccard:
}                                             // a tighter restatement still counts

/* ---- capture ------------------------------------------------------------- */

// Ratings are recorded even when no correction is given — the score alone is
// still useful for the skill scorecard, it just cannot produce a lesson.
function record({ turnId = null, sessionId = null, mode = null, rating,
                  note = '', correction = '', entities = [], skills = [] }) {
  const r = Number(rating);
  if (!Number.isFinite(r) || r < 1 || r > 5) throw new Error('Rating must be 1 to 5.');

  const info = db.prepare(
    `INSERT INTO feedback(turn_id, session_id, mode, rating, note, correction, entities, skills)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run(turnId, sessionId, mode, r, String(note || '').trim(), String(correction || '').trim(),
        JSON.stringify(canonicalEntities(entities)), JSON.stringify(Array.from(skills || [])));

  // Calibration: the answer stated a confidence (computed from evidence
  // separation); this rating is the outcome. Scoring one against the other over
  // time is the only thing that actually improves calibration — the app was
  // already collecting both halves, they were just never matched up.
  try {
    const outcome = cognition.ratingToOutcome(r);
    const t = turnId ? db.prepare('SELECT trace FROM turns WHERE id = ?').get(turnId) : null;
    const score = t?.trace ? (JSON.parse(t.trace).confidence?.score ?? null) : null;
    if (outcome !== null && score != null) {
      db.prepare('INSERT INTO calibration(turn_id, predicted, outcome) VALUES(?,?,?)')
        .run(turnId, score, outcome);
    }
  } catch { /* calibration is a bonus signal; never let it block a rating */ }

  return { id: info.lastInsertRowid, rating: r };
}

/* ---- distilling a rating into lessons ------------------------------------ */

const LESSON_SYSTEM =
  'You turn a single piece of feedback on a piece of work into durable working rules.\n\n' +
  'You are writing for a future run that will have NO memory of this conversation, this ' +
  'output, or this correction. A rule that only makes sense to someone who saw the original ' +
  'is worthless. Each rule must stand completely on its own.\n\n' +
  'Write rules the way a senior practitioner briefs someone taking over their account: ' +
  'specific, behavioural, and about what to DO. "Be more accurate" is not a rule. ' +
  '"Pull Komaki search volumes from DataForSEO with location India — the client has caught ' +
  'US-defaulted figures twice" is a rule.\n\n' +
  'Extract only what genuinely generalises. One sharp rule beats four vague ones, and it is ' +
  'correct to return an empty list when the feedback is a one-off with nothing transferable ' +
  'in it. Do not invent rules to fill space.\n\n' +
  'Output raw JSON only.';

const LESSON_SCHEMA =
  'Return STRICT JSON, no prose, no markdown fence:\n' +
  '{\n' +
  '  "lessons": [\n' +
  '    {"rule": "the standing instruction, self-contained, one or two sentences",\n' +
  '     "scope": "brand|skill|general",\n' +
  '     "subject": "the brand or skill name, or null for general",\n' +
  '     "importance": 0.0-1.0}\n' +
  '  ]\n' +
  '}\n' +
  'Use "brand" when it is true of this client specifically. Use "skill" when it is about how ' +
  'a method should be applied. Use "general" only when it holds for all work regardless of ' +
  'client or method. Maximum 4 lessons.';

// Correction-bearing feedback is what actually teaches. A bare 5/5 with no note
// has nothing to distil, so it is recorded and skipped rather than sent to a
// model that would dutifully invent a lesson from nothing.
async function learn(feedbackId) {
  const fb = db.prepare('SELECT * FROM feedback WHERE id = ?').get(feedbackId);
  if (!fb) throw new Error('No such feedback.');
  if (fb.learned) return { lessons: [], skipped: 'already learned from' };

  const note = (fb.note || '').trim();
  const correction = (fb.correction || '').trim();
  if (!note && !correction) {
    db.prepare('UPDATE feedback SET learned = 1 WHERE id = ?').run(feedbackId);
    return { lessons: [], skipped: 'a rating with no comment has nothing to teach' };
  }

  const turn = fb.turn_id
    ? db.prepare('SELECT content FROM turns WHERE id = ?').get(fb.turn_id)
    : null;
  const brief = fb.turn_id
    ? db.prepare('SELECT content FROM turns WHERE id < ? AND session_id = ? AND role = ? ORDER BY id DESC LIMIT 1')
        .get(fb.turn_id, fb.session_id, 'user')
    : null;

  const entities = jparse(fb.entities, []);
  const skills = jparse(fb.skills, []);

  const out = await cortex.fire('prefrontal',
    `A piece of work was rated ${fb.rating}/5 by the operator.\n\n` +
    (brief ? `=== WHAT WAS ASKED ===\n${String(brief.content).slice(0, 3000)}\n\n` : '') +
    (turn ? `=== WHAT THE BRAIN PRODUCED ===\n${String(turn.content).slice(0, 6000)}\n\n` : '') +
    (note ? `=== WHAT THE OPERATOR SAID WAS WRONG ===\n${note}\n\n` : '') +
    (correction ? `=== WHAT IT SHOULD HAVE BEEN ===\n${correction}\n\n` : '') +
    (entities.length ? `Brands involved: ${entities.join(', ')}\n` : '') +
    (skills.length ? `Methods that were active: ${skills.join(', ')}\n` : '') +
    `\n=== OUTPUT SCHEMA ===\n${LESSON_SCHEMA}`,
    { maxTokens: 1600, systemOverride: LESSON_SYSTEM });

  const parsed = cortex.parseJSON(out.text || '');
  const raw = Array.isArray(parsed?.lessons) ? parsed.lessons.slice(0, 4) : [];

  const kept = [];
  for (const l of raw) {
    const rule = String(l?.rule || '').trim();
    if (rule.length < 12) continue;                    // too thin to be a rule

    const scope = ['brand', 'skill', 'general'].includes(l.scope) ? l.scope : 'general';
    const subject = scope === 'general' ? null : (String(l.subject || '').trim() || null);

    // If this rule already exists in substance, reinforce it instead of adding a
    // second copy — repeated feedback on one issue should deepen a lesson, not
    // multiply it.
    const existing = db.prepare(
      `SELECT l.id, m.id memory_id, m.content FROM lessons l JOIN memories m ON m.id = l.memory_id
       WHERE l.scope = ? AND (l.subject IS ? OR LOWER(l.subject) = LOWER(?))`
    ).all(scope, subject, subject || '');

    const dup = existing.find(e => similarity(rule, e.content) >= 0.6);
    if (dup) {
      memory.reinforce([dup.memory_id]);
      kept.push({ rule: dup.content, scope, subject, reinforced: true });
      continue;
    }

    // Lessons are procedural: the longest half-life, because how-to-work-well
    // should outlive the episode that taught it.
    const memoryId = memory.encode({
      kind: 'procedural',
      content: rule,
      tags: ['lesson', scope, subject, ...(scope === 'brand' && subject ? [subject] : [])].filter(Boolean),
      importance: Math.min(1, Math.max(0.5, Number(l.importance) || 0.7)),
      session_id: fb.session_id,
      origin: 'feedback'
    });
    if (!memoryId) continue;                           // encode() rejected it as empty

    db.prepare('INSERT INTO lessons(memory_id, feedback_id, scope, subject) VALUES(?,?,?,?)')
      .run(memoryId, feedbackId, scope, subject);
    kept.push({ rule, scope, subject });
  }

  db.prepare('UPDATE feedback SET learned = 1 WHERE id = ?').run(feedbackId);
  return { lessons: kept };
}

/* ---- applying what has been learned -------------------------------------- */

// Pulled into every run. Brand lessons only fire when that brand is actually in
// play — a rule about one client must never quietly steer work for another.
function lessonBlock({ entities = [], skills = [], limit = 14 } = {}) {
  // Callers pass arrays, Sets, or nothing. Array.from handles all three; a bare
  // .map() assumes one shape and throws on the others.
  const ents = Array.from(entities || []).map(norm).filter(Boolean);
  const sks = Array.from(skills || []).map(norm).filter(Boolean);

  const rows = db.prepare(
    `SELECT l.scope, l.subject, m.id, m.content, m.importance, m.strength, m.created_at, m.last_accessed
     FROM lessons l JOIN memories m ON m.id = l.memory_id
     ORDER BY m.importance DESC, m.id DESC`
  ).all();

  const applicable = rows.filter(r => {
    if (r.scope === 'general') return true;
    const subj = norm(r.subject);
    if (!subj) return false;
    // Substring both ways so "komaki" matches "Komaki Electric" and the reverse.
    const pool = r.scope === 'brand' ? ents : sks;
    return pool.some(p => p.includes(subj) || subj.includes(p));
  });

  // Forgotten lessons stay forgotten — a rule that has decayed away has earned it.
  const live = applicable
    .filter(r => memory.effectiveStrength(r) > 0.05)
    .slice(0, limit);

  if (!live.length) return { block: '', applied: [] };

  memory.reinforce(live.map(r => r.id));   // using a lesson keeps it alive

  const byScope = { brand: [], skill: [], general: [] };
  for (const r of live) byScope[r.scope].push(r);

  const section = (title, rs) => rs.length
    ? `${title}\n${rs.map(r => `- ${r.content}`).join('\n')}\n`
    : '';

  return {
    block:
      '=== WHAT YOU HAVE LEARNED ON THIS WORK ===\n' +
      'These are standing corrections from the operator on earlier output. They are not ' +
      'suggestions — they were given because previous work got this wrong. Follow them, and ' +
      'do not repeat the mistake they were written to prevent.\n\n' +
      section('For this brand specifically:', byScope.brand) +
      section('For the methods in play:', byScope.skill) +
      section('Always:', byScope.general),
    applied: live.map(r => ({ id: r.id, scope: r.scope, subject: r.subject, rule: r.content }))
  };
}

/* ---- what is actually working -------------------------------------------- */

// Ratings joined back to the skills and brands that were live at the time. This
// is the only honest read on whether a method is earning its context cost.
function scorecard() {
  const rows = db.prepare('SELECT rating, entities, skills, created_at FROM feedback').all();

  const tally = (key) => {
    const acc = {};
    for (const r of rows) {
      for (const name of jparse(r[key], [])) {
        const k = norm(name);                    // "Komaki" and "komaki" are one brand
        if (!k) continue;
        (acc[k] ||= { name: String(name).trim(), runs: 0, total: 0 });
        acc[k].runs++;
        acc[k].total += r.rating;
      }
    }
    return Object.values(acc)
      .map(a => ({ name: a.name, runs: a.runs, avg: +(a.total / a.runs).toFixed(2) }))
      .sort((x, y) => y.avg - x.avg || y.runs - x.runs);
  };

  const all = rows.map(r => r.rating);
  const overall = all.length ? +(all.reduce((a, b) => a + b, 0) / all.length).toFixed(2) : null;

  // A trend needs enough runs on both sides to mean anything; below that it is
  // noise dressed up as a direction.
  const half = Math.floor(all.length / 2);
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const trend = all.length >= 8
    ? +(mean(all.slice(half)) - mean(all.slice(0, half))).toFixed(2)
    : null;

  return {
    runsRated: all.length,
    overall,
    trend,
    trendNote: trend === null ? 'Needs at least 8 rated runs before a trend means anything.' : null,
    bySkill: tally('skills'),
    byBrand: tally('entities'),
    lessons: db.prepare('SELECT COUNT(*) n FROM lessons').get().n,
    calibration: calibration()
  };
}

// How well the computed confidence tracks reality. Brier: lower is better, 0.25
// is what pure coin-flipping gets. Positive bias means systematically
// overconfident — the exact failure the confidence-from-separation change guards
// against, now measured.
function calibration() {
  const recs = db.prepare('SELECT predicted, outcome FROM calibration').all();
  if (recs.length < 3) return { rated: recs.length, brier: null, bias: null,
    note: 'Needs at least 3 rated answers with a confidence before calibration means anything.' };
  return { rated: recs.length, brier: cognition.brier(recs), bias: cognition.calibrationBias(recs),
    note: cognition.calibrationBias(recs) > 0.1 ? 'Runs overconfident — trust the amber flags.'
        : cognition.calibrationBias(recs) < -0.1 ? 'Runs under-confident — the work is better than it claims.'
        : 'Well calibrated.' };
}

const listLessons = () => db.prepare(
  `SELECT l.id, l.scope, l.subject, l.created_at, m.id memory_id, m.content, m.importance,
          m.strength, m.access_count, m.last_accessed
   FROM lessons l JOIN memories m ON m.id = l.memory_id
   ORDER BY l.id DESC`
).all().map(r => ({ ...r, live: memory.effectiveStrength(r) > 0.05 }));

// Removing a lesson removes the memory too — otherwise a rule the operator has
// rejected keeps steering runs from inside general recall.
function removeLesson(id) {
  const row = db.prepare('SELECT memory_id FROM lessons WHERE id = ?').get(id);
  if (!row) return { ok: false };
  db.prepare('DELETE FROM memories WHERE id = ?').run(row.memory_id);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(id);
  return { ok: true };
}

const pending = () => db.prepare(
  'SELECT id, turn_id, rating, note, correction FROM feedback WHERE learned = 0 ORDER BY id'
).all();

module.exports = { record, learn, lessonBlock, scorecard, listLessons, removeLesson, pending };
