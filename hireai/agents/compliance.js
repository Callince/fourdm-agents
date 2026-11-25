// Data-governance / compliance layer — ADDITIVE. Nothing here changes the app's
// architecture: it adds one audit table, two nullable columns, and a set of pure
// functions that operate over the EXISTING per-candidate ledger + per-mandate
// structure. It is what lets HireAI honour the promises a data-processor makes:
// erasure, retention, candidate notice, and region gating. Built for India's DPDP
// first, but the same primitives satisfy GDPR/UK-GDPR later — build once.
const fs = require('fs');
const path = require('path');
const { db, getSetting } = require('../db');

const OUT_DIR = path.join(__dirname, '..', 'data', 'outputs');

// Safe additive migration — new table + nullable columns only; never touches an
// existing column, so it can't break the current schema.
(function ensureSchema() {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS erasures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mandate_id INTEGER, ident TEXT, name TEXT, profile_url TEXT,
      reason TEXT DEFAULT '', runs_scrubbed INTEGER DEFAULT 0, exports_removed INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')) )`);
  } catch { /* exists */ }
  for (const [col, def] of [['notice_status', "TEXT DEFAULT ''"], ['notified_at', 'TEXT DEFAULT NULL']]) {
    try { db.exec(`ALTER TABLE candidates ADD COLUMN ${col} ${def}`); } catch { /* column exists */ }
  }
})();

// ---- region classification --------------------------------------------------
const EU_UK = /(austria|belgium|bulgaria|croatia|cyprus|czech|denmark|estonia|finland|france|germany|greece|hungary|ireland|italy|latvia|lithuania|luxembourg|malta|netherlands|poland|portugal|romania|slovakia|slovenia|spain|sweden|united kingdom|\buk\b|england|scotland|wales|london|paris|berlin|madrid|amsterdam|dublin|munich|milan|barcelona|rome|warsaw|stockholm)/i;
const regionOf = geo => EU_UK.test(String(geo || '')) ? 'EU/UK' : 'other';
const localesOf = m => [...(m && m.locations || [])].join(' ');

// EU-gate: when the operator has turned the gate on, EU/UK mandates must not run
// the PII-heavy enrichment (email/phone) until the notice flow is acknowledged on
// the mandate. Returns true = enrichment should be withheld.
function euGated(mandate) {
  if (String(getSetting('eu_sourcing_gate') || '') !== '1') return false;
  if (regionOf(localesOf(mandate)) !== 'EU/UK') return false;
  return String(mandate && mandate.eu_notice_ack || '') !== '1';
}

// ---- erasure ("forget this candidate") -------------------------------------
// Purges a person everywhere their data lives for a mandate: the ledger row, the
// sourced-pool row, their name/handle/email/phone inside stored agent run outputs
// (best-effort exact-string scrub of the run prose), and any exported files for
// the mandate (a bundled .pptx/.docx can't be surgically edited, so it's removed
// and must be regenerated clean). Writes an audit row. The provenance ledger is
// what makes the person findable across all of these in the first place.
function eraseCandidate(mandateId, ident, opts = {}) {
  const cand = db.prepare('SELECT * FROM candidates WHERE mandate_id = ? AND ident = ?').get(mandateId, ident)
    || db.prepare('SELECT * FROM sourced_profiles WHERE mandate_id = ? AND ident = ?').get(mandateId, ident);
  if (!cand) return { ok: false, error: 'No candidate with that identity on this mandate' };

  const tokens = [cand.name, cand.profile_url, cand.email, cand.phone]
    .map(v => String(v || '').trim()).filter(v => v.length >= 3);

  let runsScrubbed = 0;
  const runs = db.prepare("SELECT id, data, summary FROM runs WHERE mandate_id = ? AND data IS NOT NULL AND data <> ''").all(mandateId);
  for (const r of runs) {
    let data = r.data, summary = r.summary || '', changed = false;
    for (const t of tokens) {
      if (data.includes(t)) { data = data.split(t).join('[redacted — erased]'); changed = true; }
      if (summary.includes(t)) { summary = summary.split(t).join('[redacted — erased]'); changed = true; }
    }
    if (changed) { db.prepare('UPDATE runs SET data = ?, summary = ? WHERE id = ?').run(data, summary, r.id); runsScrubbed++; }
  }

  let exportsRemoved = 0;
  const dir = path.join(OUT_DIR, String(mandateId));
  for (const o of db.prepare('SELECT id, filename FROM outputs WHERE mandate_id = ?').all(mandateId)) {
    try { const f = path.join(dir, o.filename); if (f.startsWith(dir) && fs.existsSync(f)) fs.unlinkSync(f); } catch { /* file gone */ }
    db.prepare('DELETE FROM outputs WHERE id = ?').run(o.id); exportsRemoved++;
  }

  db.prepare('DELETE FROM candidates WHERE mandate_id = ? AND ident = ?').run(mandateId, ident);
  db.prepare('DELETE FROM sourced_profiles WHERE mandate_id = ? AND ident = ?').run(mandateId, ident);

  db.prepare(`INSERT INTO erasures(mandate_id,ident,name,profile_url,reason,runs_scrubbed,exports_removed)
              VALUES(?,?,?,?,?,?,?)`)
    .run(mandateId, ident, cand.name || '', cand.profile_url || '', String(opts.reason || 'data subject request'), runsScrubbed, exportsRemoved);

  return { ok: true, ident, name: cand.name || '', runsScrubbed, exportsRemoved,
    note: exportsRemoved ? 'Existing exports for this mandate were removed — regenerate a clean deliverable.' : '' };
}

const erasures = mandateId => (mandateId
  ? db.prepare('SELECT * FROM erasures WHERE mandate_id = ? ORDER BY id DESC').all(mandateId)
  : db.prepare('SELECT * FROM erasures ORDER BY id DESC LIMIT 200').all());

// ---- retention --------------------------------------------------------------
// Purge RAW sourced profiles that were never put forward (shortlisted = 0) and
// are older than N days — the "you scraped them and never used them" exposure.
// The shortlist itself (candidates) is the customer's work product and is kept
// under a separate, longer policy. days<=0 disables it.
function retentionPurge(days) {
  const n = Math.floor(Number(days));
  if (!n || n <= 0) return { ok: false, skipped: true, reason: 'retention disabled (set retention_days > 0)' };
  const where = `shortlisted = 0 AND created_at < datetime('now','-${n} days')`;
  const purged = db.prepare(`SELECT COUNT(*) AS c FROM sourced_profiles WHERE ${where}`).get().c;
  db.prepare(`DELETE FROM sourced_profiles WHERE ${where}`).run();
  return { ok: true, purged, days: n };
}

// ---- Article 14 candidate notice -------------------------------------------
// The text a controller must be able to give a person whose data was sourced
// without collecting it from them. Filled from the mandate + the candidate's own
// provenance. Delivery is a business process; this generates the compliant copy.
function noticeFor(mandate, cand) {
  const org = (mandate.company || 'the hiring organisation');
  const role = (mandate.role_title || 'a role');
  let evidence = [];
  try { evidence = JSON.parse(cand.evidence || '[]'); } catch { evidence = []; }
  const src = cand.source || (evidence[0] || 'public professional sources');
  return [
    `PRIVACY NOTICE — sourcing of your professional information`,
    ``,
    `Who is processing your data: ${org} (the controller), using HireAI as its processor.`,
    `What we hold: your professional profile information${cand.email || cand.phone ? ' and professional contact details' : ''} — name, current role/employer, experience and skills, taken from ${src}.`,
    `Why: to assess your potential suitability for ${role}. We do not collect special-category data (e.g. health, ethnicity).`,
    `Lawful basis: the legitimate interest of ${org} in identifying candidates for this role, balanced against your rights.`,
    `Your rights: you may request access to, correction or erasure of this data, or object to its processing, at any time.`,
    `To exercise them, or to be removed from consideration, reply to this notice and we will erase your data from this search.`,
    `Retention: if you are not taken forward, your sourced profile is deleted within the retention window set for this search.`
  ].join('\n');
}

module.exports = { regionOf, euGated, eraseCandidate, erasures, retentionPurge, noticeFor };
