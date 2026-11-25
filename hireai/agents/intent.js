// Movement intent — "how likely is this shortlisted person to entertain a move?"
//
// The Scorer answers "are they good enough?". Nothing in the chain answered "will
// they even take the call?" — and a perfect candidate who will never move costs a
// recruiter weeks. This module estimates that, with the same discipline as the
// rest of the app: the MODEL GATHERS FACTS, THE APP CALCULATES.
//
//   • Every signal is a named, weighted, inspectable rule over data we actually
//     hold (their public career history, the open-to-work flag, a modelled pay
//     estimate vs the budget, sourced news about their employer). Nothing is a
//     model's gut feel, so the score is reproducible and every point has a reason
//     the recruiter can read.
//   • Employer news is the only thing a model is asked for, and it is code-
//     enforced: a signal with no source URL is discarded. Silence is never read
//     as distress.
//   • It says what it could NOT evaluate, and lowers its own confidence to match.
//
// It is a prior, not a prophecy. The weights are transparent heuristics about
// how careers tend to move — they have not been fitted to outcomes — so the
// output is presented as "worth a call / probably not", never as a fact about a
// person. Only public, professional information is used; no personal-life,
// health, family or protected-characteristic inference, ever.
const { db } = require('../db');
const llm = require('./llm');
const cancel = require('./cancel');
const { parseMoney } = require('./detect');

// ---- tenure ------------------------------------------------------------------
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const RANGE = new RegExp(`(?:${MON}\\s+)?((?:19|20)\\d\\d)\\s*(?:-|–|—|to)\\s*(present|now|current|(?:${MON}\\s+)?((?:19|20)\\d\\d))`, 'i');

// "5 yrs 3 mos", "8 mos", "Jan 2019 - Present", "2017 – 2020" → whole months.
// Returns null when nothing can be read — never a guess.
function parseDurationMonths(str, now = new Date()) {
  const s = String(str || '');
  const y = s.match(/(\d+)\s*(?:yrs?|years?)/i), mo = s.match(/(\d+)\s*(?:mos?|months?)/i);
  if (y || mo) return (y ? Number(y[1]) * 12 : 0) + (mo ? Number(mo[1]) : 0);
  const r = s.match(RANGE);
  if (!r) return null;
  const sm = r[1] ? MONTHS[r[1].slice(0, 3).toLowerCase()] : 5;      // no month given → mid-year
  const start = Number(r[2]) * 12 + sm;
  let end;
  if (/^(present|now|current)$/i.test(r[3])) end = now.getFullYear() * 12 + now.getMonth();
  else end = Number(r[5]) * 12 + (r[4] ? MONTHS[r[4].slice(0, 3).toLowerCase()] : 5);
  const m = end - start;
  return m >= 0 && m < 12 * 60 ? m : null;
}

const SUFFIX = /\b(pvt|private|ltd|limited|inc|llc|llp|corp|corporation|co|technologies|technology|solutions|services|india)\b/g;
const coKey = c => String(c || '').toLowerCase().replace(/&/g, ' and ').replace(SUFFIX, ' ').replace(/[^a-z0-9]+/g, '');
const looksLikeDuration = p => /(?:19|20)\d\d|\b\d+\s*(?:yrs?|years?|mos?|months?)\b|\bpresent\b/i.test(p);

// The Churner stores each role as "Title — Company — duration", most recent first.
function parseExperience(list, now = new Date()) {
  return (Array.isArray(list) ? list : []).map(line => {
    const parts = String(line || '').split(/\s+—\s+/).map(x => x.trim()).filter(Boolean);
    let duration = '';
    if (parts.length > 1 && looksLikeDuration(parts[parts.length - 1])) duration = parts.pop();
    const title = parts[0] || '';
    const company = parts.slice(1).join(' — ');
    return { title, company, months: parseDurationMonths(duration || line, now), current: /present|now|current/i.test(duration) };
  }).filter(r => r.title || r.company);
}

// Time at the current employer (all consecutive roles there, so a promotion is
// not read as a fresh start), time in the current title, and the durations of
// earlier employers.
function tenureOf(roles) {
  if (!roles.length) return { company: null, inTitle: null, past: [] };
  const first = roles[0];
  const key = coKey(first.company);
  let i = 0, total = 0, complete = true;
  while (i < roles.length && (!key || coKey(roles[i].company) === key)) {
    if (roles[i].months == null) complete = false; else total += roles[i].months;
    i++;
  }
  // Earlier employers, merged the same way.
  const past = [];
  while (i < roles.length) {
    const k = coKey(roles[i].company); let sum = 0, ok = true;
    while (i < roles.length && coKey(roles[i].company) === k) { if (roles[i].months == null) ok = false; else sum += roles[i].months; i++; }
    if (ok) past.push(sum);
  }
  return { company: first.months == null ? null : (complete ? total : null), inTitle: first.months, past };
}

// ---- location friction --------------------------------------------------------
const ALIAS = { bangalore: 'bengaluru', bengaluru: 'bengaluru', gurgaon: 'ncr', gurugram: 'ncr', noida: 'ncr', delhi: 'ncr', ncr: 'ncr',
  ghaziabad: 'ncr', faridabad: 'ncr', bombay: 'mumbai', madras: 'chennai', calcutta: 'kolkata', poona: 'pune' };
const placeKeys = s => String(s || '').toLowerCase().split(/[,/|·()-]+|\band\b/).map(x => x.trim().replace(/[^a-z ]/g, '')).filter(x => x.length > 2)
  .flatMap(x => x.split(/\s+/)).map(w => ALIAS[w] || w).filter(w => w.length > 2 && !['india', 'area', 'region', 'greater', 'metropolitan', 'city', 'state', 'district'].includes(w));

// ---- employer news (the one model-gathered input) ----------------------------
// type → points toward a move. `growth` is negative: a company that is visibly
// growing and hiring gives its people less reason to leave.
const NEWS = {
  layoffs: { pts: 12, label: 'Layoffs' }, funding_stress: { pts: 14, label: 'Funding or cash stress' },
  acquisition: { pts: 10, label: 'Acquisition / merger' }, leadership_exit: { pts: 8, label: 'Senior leadership exits' },
  restructuring: { pts: 8, label: 'Restructuring' }, hiring_freeze: { pts: 6, label: 'Hiring freeze' },
  sentiment_decline: { pts: 5, label: 'Falling employee sentiment' }, growth: { pts: -6, label: 'Growth and expansion' }
};
const NEWS_CAP = 25;
const FRESH_DAYS = 14;
const isUrl = u => { try { return /^https?:$/.test(new URL(String(u)).protocol); } catch { return false; } };

// Keep only what can be defended: known type, a real source URL, a summary.
function sanitiseNews(raw) {
  const out = [];
  for (const s of (Array.isArray(raw) ? raw : [])) {
    const type = String(s && s.type || '').toLowerCase().trim();
    const url = String(s && (s.url || s.source) || '').trim();
    const summary = String(s && s.summary || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!NEWS[type] || !isUrl(url) || !summary) continue;
    if (out.some(x => x.type === type)) continue;                   // one per type
    out.push({ type, summary, url, date: String(s.date || '').slice(0, 10) });
    if (out.length >= 5) break;
  }
  return out;
}

const RESEARCH_SYSTEM = `You are a research analyst gathering PUBLIC, SOURCED news about employers, so a recruiter can judge whether that employer's people might be open to a move.

Rules that override everything else:
- Report only events you can point to a real, public source for, from roughly the last 12 months. Every item MUST carry the URL of the page that reports it.
- If you find nothing for a company, return an empty list for it. Never infer trouble from a company's size, sector, silence or reputation. "Nothing found" is a valid, useful answer.
- Do not report anything about individual employees. This is about the company only.
- Use exactly these type values, with exactly these meanings, and skip anything that does not fit one:
  layoffs — reported layoffs, retrenchment or forced exits of staff.
  funding_stress — missed payroll, a failed or down funding round, cash crunch, going-concern doubt, closure of a business line.
  acquisition — THE COMPANY ITSELF is being acquired, merged or sold (a change of control). The company buying someone else is not this.
  leadership_exit — the CEO, a founder, a C-level officer or a business head leaving.
  restructuring — a reorganisation, unit closure or wholesale change to roles.
  hiring_freeze — a reported hiring freeze, deferred increments, pay cuts or salary delays.
  sentiment_decline — a documented fall in EMPLOYEE ratings or reviews (Glassdoor, AmbitionBox and similar). Share price, revenue, profit and customer numbers are NOT this.
  growth — genuine expansion: a hiring drive, new offices or funded growth.
- Financial results, share-price moves and customer metrics are not events on their own. Report them only if they clearly amount to one of the types above.
- Keep each summary to one factual sentence with the date if known. No speculation, no adjectives.`;

const companyKeyOf = coKey;
const freshEmployer = key => {
  const r = db.prepare('SELECT data, checked_at FROM employer_signals WHERE company_key = ?').get(key);
  if (!r) return null;
  const age = (Date.now() - Date.parse(`${r.checked_at.replace(' ', 'T')}Z`)) / 86400000;
  let data; try { data = JSON.parse(r.data); } catch { data = null; }
  return data ? { ...data, checked_at: r.checked_at, stale: !(age < FRESH_DAYS) } : null;
};
const saveEmployer = (key, company, news) => db.prepare(
  `INSERT INTO employer_signals(company_key, company, data, checked_at) VALUES(?,?,?,datetime('now'))
   ON CONFLICT(company_key) DO UPDATE SET company=excluded.company, data=excluded.data, checked_at=datetime('now')`
).run(key, company, JSON.stringify({ news }));

// Batched, web-enabled calls for every employer that needs checking. Batched on
// purpose: twelve companies cost one reasoning pass, not twelve. Each batch is
// saved as soon as it returns, so a failure part-way keeps what was found.
const BATCH = 12, MAX_COMPANIES = 40;
async function researchEmployers(companies, progress = () => {}, { fresh = false } = {}) {
  const uniq = [...new Map(companies.filter(Boolean).map(c => [coKey(c), c])).entries()].filter(([k]) => k);
  const need = uniq.filter(([k]) => { const c = freshEmployer(k); return fresh || !c || c.stale; }).slice(0, MAX_COMPANIES);
  const result = { checked: 0, cached: uniq.length - need.length, withNews: 0, skipped: 0 };
  if (!need.length) return result;
  const blocked = llm.blockedReason('competitors_eye');
  if (blocked) throw new Error(blocked);

  const batches = [];
  for (let i = 0; i < need.length; i += BATCH) batches.push(need.slice(i, i + BATCH));
  for (let b = 0; b < batches.length; b++) {
    const group = batches[b];
    progress(10 + Math.round((b / batches.length) * 70), `Checking recent news on ${group.length} employer${group.length === 1 ? '' : 's'}${batches.length > 1 ? ` (batch ${b + 1} of ${batches.length})` : ''}…`);
    cancel.throwIfAborted();
    const user = `Research each of these companies for public news from roughly the last 12 months:\n${group.map(([, c], i) => `${i + 1}. ${c}`).join('\n')}

Return ONLY this JSON:
{ "companies": [ { "company": "exactly as listed above", "news": [ { "type": "layoffs|funding_stress|acquisition|leadership_exit|restructuring|hiring_freeze|sentiment_decline|growth", "summary": "one factual sentence", "date": "YYYY-MM or YYYY-MM-DD if known", "url": "the source page" } ] } ] }
Include every company listed, with "news": [] where you found nothing sourced.`;
    const res = await llm.deep('competitors_eye', RESEARCH_SYSTEM, user, { web: true, maxTokens: 12000, effort: 'medium' });
    const json = res.text ? llm.parseJSON(res.text) : null;
    if (!json || !Array.isArray(json.companies)) {
      throw new Error((llm.getLastError() || 'The employer-news lookup did not return anything usable.') +
        (result.checked ? ` (${result.checked} employers were checked before this.)` : ''));
    }
    const byKey = new Map(json.companies.map(c => [coKey(c && c.company), c]));
    for (const [key, company] of group) {
      const entry = byKey.get(key);
      if (!entry) { result.skipped++; continue; }                    // the model skipped it — retried next time
      const news = sanitiseNews(entry.news);
      saveEmployer(key, company, news);
      result.checked++; if (news.length) result.withNews++;
    }
  }
  return result;
}

// ---- the signals --------------------------------------------------------------
const BASE = 25;                 // most professionals are not looking on any given day
// The Competitor's Eye writes pay like "₹40-50L (P75-90, insurance vertical - modelled)".
// Strip the commentary and percentile markers (whose digits would otherwise be
// read as money) and give both ends of a range their unit, so "40-50L" is 40L–50L.
function normComp(raw) {
  return String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bp\d{2}(?:\s*[-–]\s*\d{2})?\b/gi, ' ')
    .replace(/\bmodell?ed\b.*$/i, ' ')
    .replace(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*(cr|crores?|lpa|lakhs?|lacs?|l|k|m|mn)\b/gi, (m, a, b, u) => `${a}${u} - ${b}${u}`)
    .replace(/,/g, '');
}
const currencyOf = s => /₹|\binr\b|\blpa\b|lakh|\blac\b|\bcr\b|crore/i.test(s) ? 'INR' : /\$|\busd\b/i.test(s) ? 'USD'
  : /£|\bgbp\b/i.test(s) ? 'GBP' : /€|\beur\b/i.test(s) ? 'EUR' : null;
const pctTxt = n => `${Math.round(Math.abs(n) * 100)}%`;
const yrs = m => (m >= 24 ? `${Math.round(m / 12 * 10) / 10} years` : `${m} months`);

// Pure: everything it needs is passed in, nothing is fetched.
//   cand      ledger row (est_comp, location, current_company …)
//   profile   sourced-pool row for the same person (open_to_work, experience[]) or null
//   mandate   the brief (comp_range, comp_currency, locations, work_model)
//   employer  { news: [...] } for the candidate's current company, or null if never checked
function evaluate({ cand = {}, profile = null, mandate = {}, employer = null, now = new Date() }) {
  const signals = [], unknown = [];
  const add = (key, label, points, kind, evidence, extra = {}) => signals.push({ key, label, points, kind, evidence, ...extra });
  let dataBacked = 0, explicit = false;

  // 1 — the open-to-work flag
  if (!profile) unknown.push({ key: 'open_to_work', why: 'No sourced profile record to read the open-to-work flag from.' });
  else {
    dataBacked += 1;
    if (profile.open_to_work) { explicit = true; add('open_to_work', 'Open-to-work flag is on', 30, 'explicit', 'Their public profile carries the "Open to work" flag — the strongest single signal there is.'); }
    else add('open_to_work', 'Open-to-work flag is off', 0, 'profile', 'The flag being off says little — most people who would move never set it.');
  }

  // 2/3 — tenure and progression
  const roles = parseExperience(profile && profile.experience, now);
  const t = tenureOf(roles);
  if (t.company == null) unknown.push({ key: 'tenure', why: roles.length ? 'Their role dates could not be read.' : 'No career history available.' });
  else {
    dataBacked += 1;
    const m = t.company;
    if (m < 12) add('tenure', 'Only just joined their current employer', -15, 'derived', `About ${yrs(m)} there — people rarely move this soon after joining.`);
    else if (m < 24) add('tenure', 'Early in their current role', 0, 'derived', `About ${yrs(m)} there — too early to read either way.`);
    else if (m < 48) add('tenure', 'In the typical window for a move', 12, 'derived', `About ${yrs(m)} at the same employer — 2–4 years is when many people start to look.`);
    else if (m < 84) add('tenure', 'Long tenure', 18, 'derived', `About ${yrs(m)} at the same employer — long enough that a stalled path, if any, is likely to be felt.`);
    else add('tenure', 'Very long tenure', 10, 'derived', `About ${yrs(m)} at the same employer — either settled, or long overdue a change; worth testing.`);
  }
  if (t.inTitle != null) {
    if (t.inTitle >= 60) add('stalled', 'No change of role in 5+ years', 18, 'derived', `Same title for about ${yrs(t.inTitle)}${t.company > t.inTitle ? ' (they have been promoted before, but not recently)' : ''}.`);
    else if (t.inTitle >= 36) add('stalled', 'No change of role in 3+ years', 14, 'derived', `Same title for about ${yrs(t.inTitle)}.`);
  }

  // 4 — history of short stints (also a retention flag for the hiring side)
  if (t.past.length >= 3) {
    dataBacked += 1;
    const avg = t.past.reduce((a, b) => a + b, 0) / t.past.length;
    if (avg < 18) add('short_stints', 'Pattern of short stints', 8, 'derived', `Their ${t.past.length} earlier employers averaged about ${yrs(Math.round(avg))} each. Moves readily — but also test how long they would stay.`, { retention_flag: true });
  }

  // 5 — the offer against their modelled pay
  const est = parseMoney(normComp(cand.est_comp)), bud = parseMoney(normComp(mandate.comp_range));
  const ce = currencyOf(String(cand.est_comp || '')), cb = currencyOf(`${mandate.comp_currency || ''} ${mandate.comp_range || ''}`);
  if (!est || !bud) unknown.push({ key: 'comp', why: !bud ? 'The brief has no compensation range.' : 'No estimate of their current pay.' });
  else if (ce && cb && ce !== cb) unknown.push({ key: 'comp', why: `Their pay estimate (${ce}) and the budget (${cb}) are in different currencies.` });
  else {
    dataBacked += 0.5;                       // their pay is only ever a modelled estimate
    const up = (bud.mid - est.mid) / est.mid;
    const note = ' Their pay is a modelled estimate, not a known figure — confirm in conversation.';
    if (bud.max < est.mid) add('comp', 'Budget is below their estimated pay', -15, 'modelled', `The top of the band is under the modelled midpoint of their current pay.${note}`);
    else if (up >= 0.25) add('comp', 'Offer is well above their estimated pay', 18, 'modelled', `The budget midpoint is about ${pctTxt(up)} above the modelled midpoint of their current pay — a strong pull.${note}`);
    else if (up >= 0.12) add('comp', 'Offer is above their estimated pay', 10, 'modelled', `The budget midpoint is about ${pctTxt(up)} above the modelled midpoint of their current pay.${note}`);
    else add('comp', 'Offer is roughly level with their estimated pay', 0, 'modelled', `No meaningful step-up on the modelled figure.${note}`);
  }

  // 6 — their employer's recent news
  if (!employer) unknown.push({ key: 'employer', why: 'Employer news has not been checked yet.' });
  else {
    dataBacked += 1;
    const news = sanitiseNews(employer.news);
    if (!news.length) add('employer', 'No sourced employer trouble found', 0, 'researched', 'Recent public news turned up nothing for or against — which proves nothing either way.');
    else {
      const raw = news.reduce((a, n) => a + NEWS[n.type].pts, 0);
      const pts = Math.max(-8, Math.min(NEWS_CAP, raw));
      add('employer', pts >= 0 ? 'Recent trouble at their employer' : 'Their employer is in growth mode', pts, 'researched',
        news.map(n => `${NEWS[n.type].label}${n.date ? ` (${n.date})` : ''}: ${n.summary}`).join(' · '), { urls: news.map(n => n.url) });
    }
  }

  // 7 — friction: would they have to relocate?
  const wm = String(mandate.work_model || '');
  const want = new Set((Array.isArray(mandate.locations) ? mandate.locations : []).flatMap(placeKeys));
  const have = placeKeys(cand.location);
  if (/remote/i.test(wm) && !/hybrid/i.test(wm)) { /* location is irrelevant to a remote role */ }
  else if (!want.size || !have.length) unknown.push({ key: 'location', why: 'Their location or the hiring locations are not known.' });
  else {
    dataBacked += 0.5;                       // place names are matched loosely
    if (!have.some(k => want.has(k))) add('location', 'Would probably have to relocate', -8, 'derived', `They are in ${cand.location}; the role is in ${[...(mandate.locations || [])].join(' / ')}. Relocation lowers willingness — confirm early. (Place names are matched loosely, so check.)`, { friction: true });
  }

  const sum = signals.reduce((a, s) => a + s.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(BASE + sum)));
  const band = bandFor(score, dataBacked, explicit);
  const confidence = explicit || dataBacked >= 3.5 ? 'high' : dataBacked >= 2.5 ? 'medium' : 'low';
  return {
    score, band, confidence, base: BASE,
    coverage: { evaluated: dataBacked, unknown: unknown.length },
    signals: signals.sort((a, b) => Math.abs(b.points) - Math.abs(a.points)),
    unknown, ...guidance(signals, cand),
    caveat: 'An indication from public, professional information — not a fact about this person. The weights are transparent heuristics, not fitted to outcomes. Use it to decide who to call first and what to ask, never to decide anything about them.',
    assessed_at: now.toISOString()
  };
}

const BANDS = { likely: 'Likely to move', open: 'Open to the right offer', settled: 'Settled', unknown: 'Not enough signal' };
function bandFor(score, dataBacked, explicit) {
  // Thin evidence never earns a confident "Settled": with two facts or fewer we
  // only speak up when they point towards a move.
  if (!explicit && dataBacked <= 2 && score < 45) return BANDS.unknown;
  if (score >= 65) return BANDS.likely;
  if (score >= 45) return BANDS.open;
  return BANDS.settled;
}

// What to do with it: the angle most likely to land, and what to ask.
function guidance(signals, cand) {
  const has = k => signals.find(s => s.key === k && s.points > 0);
  const pitch = [], probes = ['What would need to be true for you to consider a move in the next 6–12 months?'];
  if (has('open_to_work')) pitch.push('Move quickly — they are visibly looking, so expect other conversations already under way.');
  if (has('comp')) { pitch.push('Lead with the compensation step-up.'); probes.push('What are your compensation expectations for a role like this?'); }
  if (has('stalled')) { pitch.push('Lead with scope, ownership and title growth — their current path looks flat.'); probes.push('What does your growth path look like over the next two years?'); }
  else if (has('tenure')) { pitch.push('Lead with a fresh challenge and wider ownership.'); probes.push('What would a next step have to give you that your current role does not?'); }
  if (has('employer')) { pitch.push('Lead with stability and the strength of this company — their employer has had a rough patch.'); probes.push(`How is the outlook for your team at ${cand.current_company || 'your company'}?`); }
  if (signals.find(s => s.key === 'short_stints')) probes.push('Walk me through what drove each of your last few moves.');
  if (signals.find(s => s.key === 'location' && s.points < 0)) probes.push('Would relocating be an option for the right role, and on what timeline?');
  if (signals.find(s => s.key === 'comp' && s.points < 0)) pitch.unshift('The budget looks light for them — raise it with the hiring manager before spending effort here.');
  if (!pitch.length) pitch.push('No strong pull found — worth a conversation only if their fit score justifies it.');
  return { pitch, probes };
}

// ---- running it over a mandate -------------------------------------------------
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

function assess(mandateId, mandate, { progress = () => {} } = {}) {
  const ledger = require('./ledger');
  const cands = ledger.list(mandateId);
  const profiles = new Map(db.prepare('SELECT ident, open_to_work, experience FROM sourced_profiles WHERE mandate_id = ?').all(mandateId)
    .map(p => [p.ident, { open_to_work: !!p.open_to_work, experience: parse(p.experience, []) }]));
  const upd = db.prepare(`UPDATE candidates SET intent = ?, intent_score = ?, intent_band = ?, intent_at = datetime('now') WHERE id = ?`);
  const counts = { [BANDS.likely]: 0, [BANDS.open]: 0, [BANDS.settled]: 0, [BANDS.unknown]: 0 };
  cands.forEach((c, i) => {
    const employer = c.current_company ? freshEmployer(coKey(c.current_company)) : null;
    const r = evaluate({ cand: c, profile: profiles.get(c.ident) || null, mandate, employer });
    upd.run(JSON.stringify(r), r.score, r.band, c.id);
    counts[r.band]++;
    if (i % 5 === 0) progress(85 + Math.round((i / Math.max(1, cands.length)) * 14), `Scoring ${i + 1} of ${cands.length}…`);
  });
  return { assessed: cands.length, counts };
}

// Instant, free, no model: career history + the flag + pay + any employer news
// already on file.
const assessNow = (mandateId, mandate) => assess(mandateId, mandate);

// With employer research first (one batched web-enabled call), then the scoring.
async function assessWithResearch(mandateId, mandate, progress = () => {}, opts = {}) {
  const ledger = require('./ledger');
  const cands = ledger.list(mandateId);
  progress(8, 'Reading each candidate’s career history…');
  let research = null, researchError = '';
  try { research = await researchEmployers(cands.map(c => c.current_company), progress, opts); }
  catch (e) { if (cancel.aborted()) throw e; researchError = e.message; }
  progress(85, 'Scoring…');
  const out = assess(mandateId, mandate, { progress });
  return { ...out, research, researchError };
}

module.exports = { normComp, evaluate, assess, assessNow, assessWithResearch, researchEmployers, sanitiseNews, parseDurationMonths,
  parseExperience, tenureOf, bandFor, coKey, companyKeyOf, BANDS, NEWS };
