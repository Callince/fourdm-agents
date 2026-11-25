// THE GEOGRAPHY GATE — the user's geography decides who can be shortlisted.
//   country:  located in a campaign country at least "likely" (Settings: or
//             only "confirmed"); "unverified" and "outside" never pass
//   states/cities (when given): the creator's state must be one asked for —
//             Settings: state level (default), exact city, or "prefer" (off)
// Used by the shortlist, the optimiser and every re-optimisation, so no path
// into the mix skips it.
const db = require('../db');

function rules() {
  return { min: db.getSetting('geo_min') === 'confirmed' ? 'confirmed' : 'likely', region: ['city', 'off'].includes(db.getSetting('region_strict')) ? db.getSetting('region_strict') : 'on' };
}
function check(c, brief, R = rules()) {
  const g = c.geo || {};
  if (g.match === 'outside') return { ok: false, reason: `based elsewhere${g.elsewhere ? ` (${g.elsewhere})` : ''}` };
  if (g.match === 'unverified' || !g.match) return { ok: false, reason: 'location not evidenced' };
  if (R.min === 'confirmed' && g.match !== 'confirmed') return { ok: false, reason: 'country only likely (Settings require confirmed)' };
  const asked = Object.keys(brief.regions || {}).some(k => ((brief.regions || {})[k] || []).length);
  if (asked && R.region !== 'off' && g.market && ((brief.regions || {})[g.market] || []).length) {
    const rm = g.region_match;
    if (rm === 'elsewhere') return { ok: false, reason: `in ${g.city ? g.city + ', ' : ''}${g.state || 'another state'} — not one you chose` };
    if (rm === 'unknown' || !rm) return { ok: false, reason: 'state not evidenced' };
    if (R.region === 'city' && rm === 'in state (city not evidenced)') return { ok: false, reason: 'city not evidenced (Settings require the exact city)' };
  }
  return { ok: true };
}
function summary(rows, brief) {
  const R = rules(), out = { rules: R, passed: 0, excluded: {} };
  for (const c of rows) { const r = check(c, brief, R); if (r.ok) out.passed++; else { const k = r.reason.replace(/ \(.*\)$/, '').replace(/^in .* — not one you chose$/, 'in a state you did not choose'); out.excluded[k] = (out.excluded[k] || 0) + 1; } }
  return out;
}

module.exports = { check, summary, rules };
