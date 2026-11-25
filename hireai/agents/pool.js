// The sourced pool — every profile the crawler actually scraped.
//
// The candidate ledger holds the people the Talent Churner PUT FORWARD. This
// holds everyone it LOOKED AT. They are different questions and a recruiter
// needs both: the ledger answers "who should I talk to?", the pool answers "how
// deep is this market, and who did the agent decide to leave out?".
//
// Keeping them separate also makes the Churner's judgement auditable. If the
// pool has 90 people and the shortlist has 12, the other 78 are on the record
// with the search that surfaced them — so a disagreement with the agent's cut is
// a conversation about evidence rather than a black box.
const { db } = require('../db');
const { identOf } = require('./ledger');

const jstr = v => JSON.stringify(v || []);

// Save a batch of scraped profiles. Idempotent per (mandate, person): a person
// found by two different searches is one row, and the first pass that found
// them is kept.
function save(mandateId, profiles, searchPass = '', source = 'linkedin') {
  const rows = (Array.isArray(profiles) ? profiles : []).filter(p => p && (p.name || p.profile_url));
  let added = 0;
  const ins = db.prepare(
    `INSERT INTO sourced_profiles(mandate_id,ident,name,headline,current_title,current_company,location,
      profile_url,experience_years,education,skills,experience,open_to_work,search_pass,source)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(mandate_id, ident) DO NOTHING`);
  for (const p of rows) {
    const ident = identOf(p);
    if (!ident) continue;
    const r = ins.run(
      mandateId, ident, p.name || '', p.headline || '', p.current_title || '', p.current_company || '',
      p.location || '', p.profile_url || '', String(p.experience_years || ''),
      Array.isArray(p.education) ? p.education.join(' | ') : String(p.education || ''),
      jstr(p.skills), jstr(p.experience), p.open_to_work ? 1 : 0, searchPass, source);
    if (r.changes) added++;
  }
  return { added, total: count(mandateId) };
}

// After the Churner writes the ledger, flag which pool entries it put forward.
// Anything in the ledger that the pool never saw is added, so the pool is always
// a superset of the shortlist — a late discovery still shows up in both.
function syncShortlisted(mandateId) {
  db.prepare('UPDATE sourced_profiles SET shortlisted = 0 WHERE mandate_id = ?').run(mandateId);
  const marked = db.prepare(
    `UPDATE sourced_profiles SET shortlisted = 1
     WHERE mandate_id = ? AND ident IN (SELECT ident FROM candidates WHERE mandate_id = ?)`).run(mandateId, mandateId);
  // Ledger entries with no pool row (a person the agent found outside the crawl).
  const orphans = db.prepare(
    `SELECT * FROM candidates WHERE mandate_id = ?
       AND ident NOT IN (SELECT ident FROM sourced_profiles WHERE mandate_id = ?)`).all(mandateId, mandateId);
  for (const c of orphans) {
    try {
      db.prepare(
        `INSERT INTO sourced_profiles(mandate_id,ident,name,headline,current_title,current_company,location,
          profile_url,experience_years,education,skills,search_pass,source,shortlisted,reconstructed)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,1)`
      ).run(mandateId, c.ident, c.name, c.headline, c.current_title, c.current_company, c.location,
        c.profile_url, c.experience_years, c.education, c.skills || '[]',
        c.source_detail || 'reconstructed from the shortlist', c.source || 'agent');
    } catch { /* raced with another write */ }
  }
  return { shortlisted: marked.changes, addedFromLedger: orphans.length, total: count(mandateId) };
}

const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const hydrate = r => r && ({ ...r, skills: parse(r.skills, []), experience: parse(r.experience, []) });

const list = (mandateId, opts = {}) => {
  const where = ['mandate_id = ?']; const args = [mandateId];
  if (opts.shortlisted === true) where.push('shortlisted = 1');
  if (opts.shortlisted === false) where.push('shortlisted = 0');
  return db.prepare(
    `SELECT * FROM sourced_profiles WHERE ${where.join(' AND ')} ORDER BY shortlisted DESC, id ASC`
  ).all(...args).map(hydrate);
};
const count = mandateId => db.prepare('SELECT COUNT(*) c FROM sourced_profiles WHERE mandate_id = ?').get(mandateId).c;
const stats = mandateId => {
  const r = db.prepare(
    `SELECT COUNT(*) total, SUM(shortlisted) shortlisted FROM sourced_profiles WHERE mandate_id = ?`).get(mandateId);
  const passes = db.prepare(
    `SELECT search_pass pass, COUNT(*) n FROM sourced_profiles WHERE mandate_id = ? GROUP BY search_pass ORDER BY n DESC`
  ).all(mandateId);
  const total = r.total || 0, shortlisted = r.shortlisted || 0;
  // A pool where every row is shortlisted, and every row came from the ledger,
  // is not a pool — it is the shortlist wearing a different hat. Say so, rather
  // than letting the user read it as "the crawl only found these people".
  const crawled = db.prepare(
    `SELECT COUNT(*) c FROM sourced_profiles WHERE mandate_id = ? AND COALESCE(reconstructed,0) = 0`).get(mandateId).c;
  return {
    total, shortlisted, rejected: total - shortlisted, passes,
    crawled,
    reconstructed: total - crawled,
    // true when there is no genuine crawl record behind this list
    backfilled: total > 0 && crawled === 0
  };
};
const clear = mandateId => db.prepare('DELETE FROM sourced_profiles WHERE mandate_id = ?').run(mandateId);

module.exports = { save, syncShortlisted, list, count, stats, clear };
