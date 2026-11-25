// Deterministic brief-vs-reality detection.
//
// The agents are asked to raise gaps between the mandate and the market, and
// they usually do. "Usually" is not good enough for the ones that decide whether
// a search can succeed at all — a budget a third below market, a pool that
// cannot fill the shortlist, an experience band nobody occupies. A model that
// quietly omits one of those costs the user a whole run.
//
// So the app checks those itself, from the structured numbers the agents already
// produce, and raises them with the same shape and the same urgency. Model-found
// and app-found adjustments sit side by side; the app-found ones simply cannot
// be forgotten.
const reconcile = require('./reconcile');
const pool = require('./pool');
const ledger = require('./ledger');

// ---- money -------------------------------------------------------------------
// Compensation arrives as free text in whatever notation the market uses:
// "45-60 LPA", "₹58L", "58,00,000", "$120k", "1.2 Cr". Normalise to a number so
// two of them can be compared, and give up honestly when it is unparseable
// rather than comparing nonsense.
function parseMoney(raw) {
  const s = String(raw || '').toLowerCase().replace(/[,\s]/g, '');
  if (!s) return null;
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(cr|crore|lpa|lakh|lac|l|k|m|mn)?/g)]
    .map(m => {
      let v = parseFloat(m[1]);
      const unit = m[2] || '';
      if (/^(cr|crore)$/.test(unit)) v *= 1e7;
      else if (/^(lpa|lakh|lac|l)$/.test(unit)) v *= 1e5;
      else if (unit === 'k') v *= 1e3;
      else if (/^(m|mn)$/.test(unit)) v *= 1e6;
      return v;
    })
    .filter(v => Number.isFinite(v) && v > 0);
  if (!nums.length) return null;
  // A bare "45-60" in a lakh market means lakhs; infer the unit from the largest
  // value present rather than assuming.
  const scaled = nums.map(v => (v < 1000 && /lpa|lakh|lac|\bl\b|cr/.test(s) ? v * 1e5 : v));
  const min = Math.min(...scaled), max = Math.max(...scaled);
  return { min, max, mid: (min + max) / 2 };
}
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : null);
// Format in the notation the market actually uses. A US or EU band written in
// "k" must not come back as lakhs — the number would be right and the label
// would be wrong, which is worse than not formatting it at all.
const fmtMoney = (v, ctx = '') => {
  if (!Number.isFinite(v)) return '—';
  const indian = /lpa|lakh|lac|\bcr\b|crore|₹|inr|\bl\b/i.test(String(ctx));
  if (indian) {
    if (v >= 1e7) return `${Math.round((v / 1e7) * 10) / 10} Cr`;
    if (v >= 1e5) return `${Math.round((v / 1e5) * 10) / 10} L`;
  }
  if (v >= 1e6) return `${Math.round((v / 1e6) * 10) / 10}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v));
};

// ---- the checks --------------------------------------------------------------
// Each returns an adjustment-shaped object, or null when the brief is fine.

// 1. Is the budget below what this market actually pays? The single most common
//    reason a search stalls, and the one users most often do not want to hear.
function checkCompensation(m, signals) {
  const p50 = parseMoney(signals.salary_p50);
  const p75 = parseMoney(signals.salary_p75);
  const ours = parseMoney([m.comp_currency, m.comp_range].filter(Boolean).join(' '));
  if (!p50 || !ours) return null;
  const gap = pct(ours.mid, p50.mid);
  if (gap == null || gap >= -3) return null;   // at or above the median — nothing to raise

  const severity = gap <= -20 ? 'blocking' : gap <= -10 ? 'high' : 'medium';
  const ctx = `${m.comp_currency || ''} ${m.comp_range || ''} ${signals.salary_p50 || ''}`;
  const indian = /lpa|lakh|lac|cr|crore|₹|inr/i.test(ctx);
  // Propose the band that actually clears the market, not a token bump. Round to
  // a step the market reads naturally — a lakh in India, a thousand elsewhere.
  // Rounding a $180k–$210k band to the nearest lakh collapses it to a single
  // number, which reads as nonsense to anyone outside that notation.
  const step = indian ? 1e5 : 1e3;
  const round = v => Math.round(v / step) * step;
  const targetLow = round(p50.mid);
  const targetHigh = round(p75 ? p75.mid : p50.mid * 1.2);
  const proposed = indian
    ? `${Math.round(targetLow / 1e5)}-${Math.round(targetHigh / 1e5)} LPA`
    : `${fmtMoney(targetLow, ctx)}-${fmtMoney(targetHigh, ctx)}`;

  return {
    field: 'comp_range',
    current_value: m.comp_range,
    proposed_value: proposed,
    reason: `Your budget sits ${Math.abs(gap)}% below the category median for this role. At this level you are competing for candidates whose current package already exceeds your ceiling, so the strongest people will not engage and the ones who do will be counter-offered away.`,
    evidence: `Category P50 ${signals.salary_p50}${signals.salary_p75 ? ` · P75 ${signals.salary_p75}` : ''} · your midpoint ${fmtMoney(ours.mid, ctx)}`,
    impact: severity === 'blocking'
      ? `At the current band, expect an offer-accept rate well under 50% and a shortlist skewed to candidates below the required bar. Moving to ${proposed} brings you to the median and materially widens who will take the call.`
      : `Closing this gap lifts offer-accept probability and opens the part of the pool that currently screens you out on money.`,
    severity
  };
}

// 2. Did sourcing actually find enough people to fill the shortlist?
function checkPoolDepth(m, stats) {
  const target = Number(String(m.shortlist_size || '').replace(/\D/g, '')) || 25;
  const found = stats.total || 0;
  if (found >= target * 2) return null;        // healthy oversample
  if (!found) return null;                     // handled separately — nothing to propose against

  const severity = found < target ? 'blocking' : 'high';
  const realistic = Math.max(5, Math.floor(found / 2));
  return {
    field: 'shortlist_size',
    current_value: String(target),
    proposed_value: String(realistic),
    reason: `The searches returned ${found} profile(s) in total. A shortlist of ${target} cannot be built from that pool without dropping the bar, because not every sourced profile survives screening.`,
    evidence: `${found} profiles scraped across ${(stats.passes || []).length} search pass(es); ${stats.shortlisted || 0} put forward so far`,
    impact: `Either accept a shortlist of about ${realistic} from this pool, or widen the brief — the experience band, the location list or the must-have skills — to source more people. Accepting this sets an honest target; changing the other fields grows the pool instead.`,
    severity
  };
}

// 3. Does the mandate's experience band match where the qualified pool actually
//    sits? A band nobody occupies is the quietest way to empty a search.
function checkExperienceBand(m, profiles) {
  const lo = Number(String(m.experience_min || '').replace(/\D/g, ''));
  const hi = Number(String(m.experience_max || '').replace(/\D/g, ''));
  if (!lo && !hi) return null;
  const years = profiles.map(p => Number(String(p.experience_years || '').replace(/[^\d.]/g, '')))
    .filter(v => Number.isFinite(v) && v > 0 && v < 50);
  if (years.length < 8) return null;           // too few to conclude anything

  const inBand = years.filter(y => (!lo || y >= lo) && (!hi || y <= hi)).length;
  const share = inBand / years.length;
  if (share >= 0.35) return null;              // the band is where the market is

  const sorted = [...years].sort((a, b) => a - b);
  const p25 = sorted[Math.floor(sorted.length * 0.25)];
  const p75 = sorted[Math.floor(sorted.length * 0.75)];
  const severity = share < 0.12 ? 'blocking' : 'high';
  return {
    field: lo && p25 > hi ? 'experience_min' : 'experience_max',
    current_value: lo && p25 > hi ? String(lo) : String(hi || ''),
    proposed_value: lo && p25 > hi ? String(p25) : String(Math.max(hi || 0, p75)),
    reason: `Only ${Math.round(share * 100)}% of the profiles found for this role fall inside your ${lo || '?'}–${hi || '?'} year band. The people doing this job in this market are concentrated at ${p25}–${p75} years, so the band as written excludes most of the qualified pool.`,
    evidence: `${inBand} of ${years.length} sourced profiles inside the band · market P25 ${p25} yrs, P75 ${p75} yrs`,
    impact: `Widening to the market band roughly ${Math.round((1 / Math.max(share, 0.08)))}× the addressable pool. Holding the band means accepting a much smaller and slower search.`,
    severity
  };
}

// 4. Is the location list where the talent actually is?
function checkLocations(m, profiles) {
  const wanted = (m.locations || []).map(l => String(l).toLowerCase().trim()).filter(Boolean);
  if (!wanted.length || profiles.length < 10) return null;
  const inLoc = profiles.filter(p => {
    const loc = String(p.location || '').toLowerCase();
    return wanted.some(w => loc.includes(w) || w.includes(loc.split(',')[0].trim()));
  }).length;
  const share = inLoc / profiles.length;
  if (share >= 0.5) return null;

  const counts = {};
  for (const p of profiles) {
    const city = String(p.location || '').split(',')[0].trim();
    if (city) counts[city] = (counts[city] || 0) + 1;
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const missing = top.filter(([c]) => !wanted.some(w => c.toLowerCase().includes(w) || w.includes(c.toLowerCase())));
  if (!missing.length) return null;

  return {
    field: 'locations',
    current_value: (m.locations || []).join('\n'),
    proposed_value: [...(m.locations || []), ...missing.slice(0, 3).map(([c]) => c)].join('\n'),
    reason: `Only ${Math.round(share * 100)}% of the qualified profiles are in your named locations. The rest of this talent sits in ${missing.slice(0, 3).map(([c, n]) => `${c} (${n})`).join(', ')}.`,
    evidence: `${inLoc} of ${profiles.length} sourced profiles in ${wanted.join(', ')} · top cities found: ${top.map(([c, n]) => `${c} ${n}`).join(', ')}`,
    impact: `Adding these locations opens roughly ${Math.round((1 - share) * 100)}% more of the pool. If the role is genuinely location-bound, keep the brief and expect a slower search from a smaller pool.`,
    severity: share < 0.25 ? 'high' : 'medium'
  };
}

// 5. Did the shortlist actually reach the number the user asked for?
function checkShortlistShortfall(m, shortlisted, poolTotal) {
  const target = Number(String(m.shortlist_size || '').replace(/\D/g, '')) || 25;
  if (!shortlisted || shortlisted >= target) return null;
  if (poolTotal && poolTotal < target) return null;   // the pool check already covers this
  return {
    field: 'shortlist_size',
    current_value: String(target),
    proposed_value: String(shortlisted),
    reason: `You asked for ${target} candidates and ${shortlisted} met the bar from a pool of ${poolTotal}. The pool was deep enough — the brief's requirements are what cut it down.`,
    evidence: `${shortlisted} of ${poolTotal} sourced profiles put forward`,
    impact: `Accepting sets the target to what this brief can actually deliver. To get closer to ${target}, relax a must-have skill or widen the experience band instead.`,
    severity: shortlisted < target / 2 ? 'high' : 'medium'
  };
}

// ---- runner ------------------------------------------------------------------
// Run every check that has the data it needs, and record whatever fires.
// `signals` is the structured market payload an agent produced this run.
function run(mandateId, mandate, agentKey, signals = {}) {
  const found = [];
  const push = a => { if (a) found.push(a); };

  if (signals && (signals.salary_p50 || signals.salary_p75)) push(checkCompensation(mandate, signals));

  if (agentKey === 'talent_churner') {
    const stats = pool.stats(mandateId);
    const profiles = pool.list(mandateId);
    push(checkPoolDepth(mandate, stats));
    push(checkExperienceBand(mandate, profiles));
    push(checkLocations(mandate, profiles));
    push(checkShortlistShortfall(mandate, ledger.count(mandateId), stats.total));
  }

  if (!found.length) return { raised: 0, findings: [] };
  const res = reconcile.record(mandateId, `check:${agentKey}`, found);
  return { raised: res.added, findings: found };
}

module.exports = { run, parseMoney, fmtMoney, checkCompensation, checkPoolDepth, checkExperienceBand, checkLocations, checkShortlistShortfall };
