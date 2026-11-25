// JD Publishing Kit + posting tracker.
//
// WHY THIS IS A KIT AND NOT AN "AUTO-POST" BUTTON
// Most job boards give the public no way to post a vacancy by API. LinkedIn's
// job-posting API is partner-only; Naukri, Indeed and foundit sell posting
// through a recruiter account (or an ATS-partner feed); and driving a logged-in
// browser to click "Post" breaches their terms, trips CAPTCHAs, and gets
// recruiter accounts suspended. Publishing is also outward-facing — a vacancy is
// public the moment it is posted — so a person should be the one who presses the
// final button.
//
// What the app CAN do well, and what this module does, is everything up to that
// click: turn the JD into a clean, public-safe posting; tailor it to each
// board's format; flag wording that shouldn't be published; give a deep link to
// the board; and keep a tracker of what has actually gone live.
//
// Deterministic throughout — no model call, so it is instant, free and identical
// on every run. And it only ever emits the PUBLIC parts of the JD: the salary
// benchmark, SWOT, deal-breakers, sourcing SOP and "where to look" are internal
// strategy and never appear in a posting.
const { db } = require('../db');

// ---- the boards -------------------------------------------------------------
// `portal` links a board to the "portal access" tick-boxes on the mandate form so
// the boards the user says they hold are pre-selected. Links open the board's
// employer entry point; they are conveniences, and the user signs in there.
const PLATFORMS = [
  { key: 'linkedin', label: 'LinkedIn', portal: 'linkedin_recruiter', format: 'text',
    postUrl: 'https://www.linkedin.com/talent/post-a-job',
    how: 'Post a job from a LinkedIn page you administer. Paste the description; LinkedIn asks for title, company, workplace type and location as separate fields.',
    tips: ['Lead with the outcome the person will own, not the company history.', 'Add 3–5 of the skills below as LinkedIn skill tags so the job matches profiles.'] },
  { key: 'naukri', label: 'Naukri', portal: 'naukri', format: 'text',
    postUrl: 'https://www.naukri.com/recruit/login',
    how: 'Post from a Naukri recruiter account. Naukri wants structured boxes — role, experience, salary, key skills — so copy each field below into its box.',
    tips: ['Naukri search is keyword-driven: keep the key-skills list to the terms candidates actually type.', 'Fill the salary field if you can — it is a search filter for candidates.'] },
  { key: 'indeed', label: 'Indeed', portal: 'indeed', format: 'text',
    postUrl: 'https://employers.indeed.com/',
    how: 'Post from an Indeed employer account. Indeed prefers plain, scannable text with clear headings.',
    tips: ['Put pay, job type and location in the dedicated fields — Indeed ranks listings with them filled.'] },
  { key: 'foundit', label: 'foundit (Monster)', portal: 'monster', format: 'text',
    postUrl: 'https://recruiter.foundit.in/',
    how: 'Post from a foundit recruiter account using the structured fields below.',
    tips: ['Keep the title to the market-standard designation; avoid internal grade names.'] },
  { key: 'iimjobs', label: 'iimjobs / Hirist', portal: 'iimjobs', format: 'text',
    postUrl: 'https://www.iimjobs.com/',
    how: 'Post from your iimjobs / Hirist recruiter account. These audiences skew senior — state scope, team size and reporting line.',
    tips: ['State the reporting line and the size of the team or budget the role owns.'] },
  { key: 'wellfound', label: 'Wellfound', portal: null, format: 'text',
    postUrl: 'https://wellfound.com/',
    how: 'Post from a Wellfound company account. Startup candidates read for scope and ownership — keep it short and specific.',
    tips: ['Keep it under roughly 300 words; lead with what they will own in the first 90 days.'] },
  { key: 'careers', label: 'Your careers page', portal: null, format: 'html',
    postUrl: '',
    how: 'HTML you can drop into your own careers page or CMS.',
    tips: ['Add an apply button or form that lands in your ATS so applicants are tracked.'] },
  { key: 'linkedin_post', label: 'LinkedIn feed post', portal: null, format: 'text', share: true,
    postUrl: 'https://www.linkedin.com/feed/',
    how: 'A short announcement for your own feed or the company page — free reach on top of the job ad.',
    tips: ['Post it as yourself first; personal posts usually travel further than company pages.'] },
  { key: 'whatsapp', label: 'WhatsApp / referral message', portal: null, format: 'text', share: true,
    postUrl: '',
    how: 'A short message to forward to your network and employees for referrals.',
    tips: ['Send it one-to-one or to small groups; ask people to forward it to someone they would vouch for.'] }
];
const BY_KEY = Object.fromEntries(PLATFORMS.map(p => [p.key, p]));
const STATUSES = ['draft', 'posted', 'live', 'paused', 'closed'];

// ---- the canonical, public-safe posting -------------------------------------
const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const list = v => (Array.isArray(v) ? v : String(v || '').split(/\n+/))
  .map(x => clean(typeof x === 'string' ? x : (x && (x.text || x.name || x.item)) || '')).filter(Boolean);
const uniq = a => [...new Set(a)];
const listToText = a => a.join(', ');

// Build the one structure every board's version is rendered from.
//   opts.showSalary  — include the budgeted band (off by default: the band is a
//                      hiring-team decision and often confidential).
function canonical(m, jd, opts = {}) {
  m = m || {}; jd = jd || {};
  const exp = jd.experience || {}, skills = jd.skills || {}, edu = jd.education || {};
  const minY = clean(m.experience_min), maxY = clean(m.experience_max);
  const years = clean(exp.years) || (minY && maxY ? `${minY}–${maxY} years` : minY ? `${minY}+ years` : '');
  const locations = uniq([...list(m.locations), ...(jd.location ? [clean(jd.location)] : [])]);
  const responsibilities = list(jd.responsibilities).length ? list(jd.responsibilities) : list(m.responsibilities);
  const mustHave = uniq([...list(exp.must_have), ...list(m.must_have_skills)]);
  const goodToHave = uniq([...list(exp.good_to_have), ...list(m.good_to_have_skills)]);
  const core = uniq([...list(skills.core), ...list(m.must_have_skills)]);
  const salary = opts.showSalary ? clean([m.comp_currency, m.comp_range].filter(Boolean).join(' ')) : '';
  return {
    title: clean(jd.title) || clean(m.role_title),
    company: clean(m.company),
    summary: clean(jd.objective) || '',
    locations,
    workModel: clean(jd.work_model) || clean(m.work_model),
    seniority: clean(m.seniority),
    openings: clean(m.openings),
    years,
    education: clean(edu.required) || clean(m.education),
    responsibilities: responsibilities.slice(0, 12),
    mustHave: mustHave.slice(0, 14),
    goodToHave: goodToHave.slice(0, 10),
    skills: uniq([...core, ...list(skills.additional)]).slice(0, 20),
    keySkills: core.slice(0, 10),
    salary,
    reportsTo: clean(jd.reports_to) || clean(m.reporting_to),
    industry: clean(m.industry),
    companySize: clean(m.company_size),
    website: clean(m.url) || clean(m.careers_url),
    noticePeriod: clean(m.notice_period)
  };
}

// ---- wording that should not be published -----------------------------------
// Not legal advice — a guard against the common ways a JD ends up excluding
// people it has no reason to exclude (age, gender, marital status), which is
// unfair, off-putting to good candidates, and against the equal-opportunity
// rules of many boards and jurisdictions.
const BIAS = [
  { cat: 'Age', re: /\b(young(?:er)?|youthful|digital natives?|recent graduates?|fresh(?:ers?)? only|age limit|max(?:imum)? age|under (?:2|3|4)\d|below (?:2|3|4)\d|\d\d\s*(?:-|to)\s*\d\d\s*years old)\b/i,
    why: 'Reads as an age requirement.', fix: 'Describe the experience or skills you need instead of an age or life stage.' },
  { cat: 'Gender', re: /\b(?:(?:male|female|men|women|boys?|girls?|lady|ladies|gentlem[ae]n)\s+(?:candidates?|applicants?|only|preferred|required|preference)|(?:only|prefer(?:red|ably)?)\s+(?:male|female|men|women))\b/i,
    why: 'Restricts or prefers one gender.', fix: 'Remove it, unless a genuine occupational requirement applies and you have checked it.' },
  { cat: 'Marital status', re: /\b(unmarried|marital status|single (?:candidates?|only)|married (?:candidates?|only))\b/i,
    why: 'Marital status is not a job requirement.', fix: 'Remove it.' },
  { cat: 'Religion / caste', re: /\b(religion|caste|hindu|muslim|christian|sikh)\s+(?:candidates?|only|preferred)\b/i,
    why: 'Names a religion or caste.', fix: 'Remove it.' },
  { cat: 'Exclusionary phrasing', re: /\b(rockstar|ninja|guru|work hard,? play hard|culture fit only)\b/i,
    why: 'Jargon that tends to narrow who applies.', fix: 'State the actual skills and outcomes.' }
];
function scanWording(text) {
  const out = [];
  for (const b of BIAS) {
    const m = String(text || '').match(b.re);
    if (m) out.push({ category: b.cat, term: m[0], why: b.why, suggestion: b.fix });
  }
  return out;
}

// ---- rendering --------------------------------------------------------------
const bullets = (a, mark = '•') => a.map(x => `${mark} ${x}`).join('\n');
const H = (t, style) => (style === 'caps' ? t.toUpperCase() : style === 'md' ? `**${t}**` : t);

// The long-form plain-text posting. `style` controls headings only.
function bodyText(p, style = 'plain') {
  const L = [];
  if (p.summary) L.push(p.summary, '');
  else L.push(`${p.company} is hiring ${p.openings && p.openings !== '1' ? `${p.openings} ` : 'a '}${p.title}.`, '');
  const facts = [
    p.locations.length ? `Location: ${p.locations.join(' / ')}${p.workModel ? ` (${p.workModel})` : ''}` : (p.workModel ? `Work model: ${p.workModel}` : ''),
    p.years ? `Experience: ${p.years}` : '',
    p.education ? `Education: ${p.education}` : '',
    p.reportsTo ? `Reports to: ${p.reportsTo}` : '',
    p.salary ? `Compensation: ${p.salary}` : ''
  ].filter(Boolean);
  if (facts.length) L.push(...facts, '');
  if (p.responsibilities.length) L.push(H('What you will do', style), bullets(p.responsibilities), '');
  if (p.mustHave.length) L.push(H('What you need', style), bullets(p.mustHave), '');
  if (p.goodToHave.length) L.push(H('Nice to have', style), bullets(p.goodToHave), '');
  if (p.keySkills.length) L.push(H('Skills', style), listToText(p.keySkills), '');
  const about = [p.company, p.industry && `(${p.industry})`, p.companySize && `${p.companySize} people`].filter(Boolean).join(' ');
  if (about) L.push(H('About us', style), `${about}.${p.website ? ` ${p.website}` : ''}`, '');
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function bodyHtml(p) {
  const ul = a => `<ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const facts = [
    p.locations.length && `<strong>Location:</strong> ${esc(p.locations.join(' / '))}${p.workModel ? ` (${esc(p.workModel)})` : ''}`,
    p.years && `<strong>Experience:</strong> ${esc(p.years)}`,
    p.education && `<strong>Education:</strong> ${esc(p.education)}`,
    p.salary && `<strong>Compensation:</strong> ${esc(p.salary)}`
  ].filter(Boolean);
  return [
    `<h1>${esc(p.title)}</h1>`,
    p.summary ? `<p>${esc(p.summary)}</p>` : '',
    facts.length ? `<p>${facts.join('<br>')}</p>` : '',
    p.responsibilities.length ? `<h2>What you will do</h2>${ul(p.responsibilities)}` : '',
    p.mustHave.length ? `<h2>What you need</h2>${ul(p.mustHave)}` : '',
    p.goodToHave.length ? `<h2>Nice to have</h2>${ul(p.goodToHave)}` : '',
    p.keySkills.length ? `<h2>Skills</h2><p>${esc(listToText(p.keySkills))}</p>` : ''
  ].filter(Boolean).join('\n');
}

const short = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
function announcement(p) {
  const where = p.locations.length ? ` in ${p.locations.slice(0, 2).join(' / ')}` : '';
  const top = p.responsibilities.slice(0, 3);
  return [
    `We're hiring: ${p.title} at ${p.company}${where}.`,
    '',
    p.summary ? short(p.summary, 220) : '',
    top.length ? '\nYou will:\n' + bullets(top, '→') : '',
    p.years ? `\nExperience: ${p.years}.` : '',
    '\nKnow someone who fits? Tag or message them — or DM me.'
  ].filter(x => x !== '').join('\n').replace(/\n{3,}/g, '\n\n');
}
function referralMessage(p) {
  const where = p.locations.length ? ` (${p.locations.slice(0, 2).join(' / ')})` : '';
  return `Hi — we're hiring a ${p.title} at ${p.company}${where}.` +
    `${p.years ? ` Looking for ${p.years} of experience.` : ''}` +
    `${p.keySkills.length ? ` Key skills: ${p.keySkills.slice(0, 6).join(', ')}.` : ''}` +
    ' If you know someone strong, please forward this or send me their details — happy to talk to them confidentially.';
}

// One board's ready-to-paste version: a title, a body, and the structured fields
// that board asks for as separate boxes.
function render(platformKey, p) {
  const pf = BY_KEY[platformKey];
  if (!pf) throw new Error(`Unknown platform: ${platformKey}`);
  let body, title = p.title;
  const fields = {};
  switch (platformKey) {
    case 'linkedin': body = bodyText(p, 'plain'); Object.assign(fields, { 'Job title': p.title, 'Company': p.company, 'Workplace type': p.workModel, 'Job location': p.locations.join(' / '), 'Skills to tag': p.keySkills.slice(0, 5).join(', ') }); break;
    case 'naukri': body = bodyText(p, 'caps'); Object.assign(fields, { 'Job title': p.title, 'Experience': p.years, 'Salary': p.salary || '(not disclosed)', 'Job location': p.locations.join(' / '), 'Key skills': p.keySkills.join(', '), 'Education': p.education, 'Openings': p.openings }); break;
    case 'indeed': body = bodyText(p, 'caps'); Object.assign(fields, { 'Job title': p.title, 'Location': p.locations.join(' / '), 'Pay': p.salary || '(not disclosed)', 'Experience': p.years }); break;
    case 'foundit': body = bodyText(p, 'caps'); Object.assign(fields, { 'Job title': p.title, 'Experience': p.years, 'Salary': p.salary || '(not disclosed)', 'Location': p.locations.join(' / '), 'Skills': p.keySkills.join(', ') }); break;
    case 'iimjobs': body = bodyText(p, 'plain'); Object.assign(fields, { 'Job title': p.title, 'Experience': p.years, 'Reporting line': p.reportsTo, 'Location': p.locations.join(' / ') }); break;
    case 'wellfound': {
      const cut = { ...p, responsibilities: p.responsibilities.slice(0, 5), mustHave: p.mustHave.slice(0, 6), goodToHave: p.goodToHave.slice(0, 3) };
      body = bodyText(cut, 'plain'); Object.assign(fields, { 'Job title': p.title, 'Location': p.locations.join(' / '), 'Remote': /remote|hybrid/i.test(p.workModel) ? p.workModel : '' }); break;
    }
    case 'careers': body = bodyHtml(p); break;
    case 'linkedin_post': body = announcement(p); title = ''; break;
    case 'whatsapp': body = referralMessage(p); title = ''; break;
    default: body = bodyText(p);
  }
  for (const k of Object.keys(fields)) if (!clean(fields[k])) delete fields[k];
  return { key: pf.key, label: pf.label, format: pf.format, share: !!pf.share, postUrl: pf.postUrl, how: pf.how, tips: pf.tips,
    title, body, fields, chars: body.length, words: body.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length };
}

// What must be fixed or decided before this goes public.
function readiness(p, jd, opts = {}) {
  const issues = [];
  const add = (level, text) => issues.push({ level, text });
  if (!jd || !Object.keys(jd).length) add('warn', 'No JD document yet — this posting is built from the mandate form alone. Run The Super CHRO for a fuller, better-written JD.');
  if (!p.title) add('block', 'There is no job title.');
  if (!p.company) add('block', 'There is no company name.');
  if (!p.locations.length) add('warn', 'No location — boards will not surface this to local candidates.');
  if (!p.years) add('warn', 'No experience range — candidates cannot self-select, so expect more unsuitable applications.');
  if (!p.responsibilities.length) add('warn', 'No responsibilities listed.');
  if (!p.mustHave.length && !p.keySkills.length) add('warn', 'No requirements or skills listed.');
  if (opts.showSalary && !p.salary) add('warn', 'You chose to show salary, but the mandate has no compensation range.');
  if (!opts.showSalary) add('info', 'Salary is hidden. Some boards let candidates filter by pay, so hiding it can reduce visibility — turn it on if you are happy to disclose the band.');
  if (p.title.length > 100) add('warn', `The title is ${p.title.length} characters — most boards truncate long titles.`);
  return issues;
}

// The whole kit for one mandate.
function buildKit(m, jd, opts = {}) {
  const p = canonical(m, jd, opts);
  const pa = (m && m.portal_access) || {};
  const platforms = PLATFORMS.map(pf => ({ ...render(pf.key, p), holdsAccess: !!(pf.portal && pa[pf.portal]) }));
  const wording = scanWording([p.title, p.summary, ...p.responsibilities, ...p.mustHave, ...p.goodToHave].join('\n'));
  const issues = readiness(p, jd, opts);
  return {
    posting: p, platforms, wording, issues,
    blocked: issues.some(i => i.level === 'block'),
    showSalary: !!opts.showSalary,
    internalOnly: 'Never included in a posting: salary benchmark, SWOT, deal-breakers, sourcing SOP, where-to-look list, and the mandate budget (unless you switch salary on).'
  };
}

// ---- tracker ----------------------------------------------------------------
// Everything here is reported by the user. No number is ever inferred, scraped or
// modelled — an empty applicant count means "not entered", not zero.
const httpUrl = v => {
  const s = clean(v);
  if (!s) return '';
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.toString() : null; } catch { return null; }
};
function listPostings(mandateId) {
  return db.prepare('SELECT * FROM jd_postings WHERE mandate_id = ? ORDER BY id').all(mandateId);
}
function setPosting(mandateId, platform, patch = {}) {
  if (!BY_KEY[platform]) throw new Error(`Unknown platform: ${platform}`);
  const cur = db.prepare('SELECT * FROM jd_postings WHERE mandate_id = ? AND platform = ?').get(mandateId, platform);
  const status = patch.status != null ? String(patch.status) : (cur ? cur.status : 'draft');
  if (!STATUSES.includes(status)) throw new Error(`Status must be one of: ${STATUSES.join(', ')}`);
  let url = cur ? cur.posting_url : '';
  if (patch.url != null) {
    const u = httpUrl(patch.url);
    if (u === null) throw new Error('The posting link must be a full http(s) URL');
    url = u;
  }
  let applicants = cur ? cur.applicants : null;
  if (patch.applicants !== undefined) {
    if (patch.applicants === '' || patch.applicants === null) applicants = null;
    else {
      const n = Number(patch.applicants);
      if (!Number.isInteger(n) || n < 0) throw new Error('Applicants must be a whole number, 0 or more');
      applicants = n;
    }
  }
  const notes = patch.notes != null ? String(patch.notes).slice(0, 1000) : (cur ? cur.notes : '');
  const goingLive = (status === 'posted' || status === 'live') && !(cur && cur.posted_at);
  db.prepare(
    `INSERT INTO jd_postings(mandate_id,platform,status,posting_url,applicants,notes,posted_at,updated_at)
     VALUES(?,?,?,?,?,?,${goingLive ? "datetime('now')" : 'NULL'},datetime('now'))
     ON CONFLICT(mandate_id, platform) DO UPDATE SET status=excluded.status, posting_url=excluded.posting_url,
       applicants=excluded.applicants, notes=excluded.notes,
       posted_at=COALESCE(jd_postings.posted_at, excluded.posted_at), updated_at=datetime('now')`
  ).run(mandateId, platform, status, url, applicants, notes);
  return db.prepare('SELECT * FROM jd_postings WHERE mandate_id = ? AND platform = ?').get(mandateId, platform);
}

module.exports = { PLATFORMS, STATUSES, canonical, scanWording, render, readiness, buildKit, listPostings, setPosting };
