// Talent sourcing — the actual people layer.
//
// The Talent Churner does not "imagine" a shortlist: it runs real searches and
// hands the model real profiles to reason over. Everything here is Apify, and
// every actor input below was built against that actor's live input schema.
//
//   • harvestapi/linkedin-profile-search   — LinkedIn people search with the
//     structured filters recruiters actually use (title, company, location,
//     seniority, years of experience, function, school, headcount, job-changers)
//   • harvestapi/linkedin-profile-scraper  — full profile detail in bulk
//   • harvestapi/linkedin-profile-posts    — what a person publishes
//   • harvestapi/linkedin-profile-comments — what a person engages with
//   • memo23/naukri-scraper                — Naukri / NaukriGulf market data
//   • apify/rag-web-browser                — the rest of the digital ecosystem
//
// Every actor id is overridable in Settings (`apify_actor_<key>`) so a user with
// their own preferred actor — or their own portal access — can swap it in
// without touching code. Without an Apify token every function no-ops cleanly.
//
// SOURCING ETHICS: only public professional data is collected, only for the
// purpose of assessing fitment for a role the person could be a candidate for.
// Nothing here touches private accounts, protected characteristics, or personal
// (non-professional) life.
const { getSetting } = require('../db');
const { apifyRunSync, apifyToken, countryCode } = require('./data');

const enabled = () => !!apifyToken();
const actor = (key, dflt) => getSetting(`apify_actor_${key}`) || dflt;

const ACTORS = {
  linkedin_search:   'harvestapi/linkedin-profile-search',
  linkedin_profile:  'harvestapi/linkedin-profile-scraper',
  linkedin_posts:    'harvestapi/linkedin-profile-posts',
  linkedin_comments: 'harvestapi/linkedin-profile-comments',
  naukri:            'memo23/naukri-scraper',
  email_finder:      'vulnv/linkedin-email-finder',
  email_crust:       'crustapi/linkedin-profile-scraper-email-finder',
  email_bounce:      'bounceverify/linkedin-profile-email-finder',
  email_pequod:      'pequod-labs/linkedin-profile-verified-email',
  email_byname:      'crustapi/email-finder-verifier',
  person_enrich:     'ryanclinton/person-enrichment-lookup',
  linkedin_phone:    'api-empire/linkedin-profile-phone-number-scraper',
  web:               'apify/rag-web-browser',
  serp:              'apify/google-search-scraper',
  site:              'apify/website-content-crawler'
};
const actorFor = key => actor(key, ACTORS[key]);

// ---- mandate → LinkedIn filter mapping ---------------------------------------
// These id sets come straight from the actor's input schema, so the mandate's
// free text has to be mapped onto them rather than passed through.
const SENIORITY_IDS = {
  'in training': '100', 'intern': '100', 'trainee': '100',
  'entry': '110', 'junior': '110', 'associate': '110', 'analyst': '110',
  'senior': '120', 'sr': '120', 'lead': '120', 'principal': '130', 'staff': '130', 'strategic': '130',
  'manager': '210', 'team lead': '200', 'entry level manager': '200', 'experienced manager': '210',
  'director': '220', 'head': '220', 'vp': '300', 'vice president': '300', 'avp': '300', 'svp': '300',
  'cxo': '310', 'chief': '310', 'ceo': '310', 'cto': '310', 'cfo': '310', 'chro': '310', 'coo': '310', 'cmo': '310',
  'founder': '320', 'partner': '320', 'owner': '320'
};
const FUNCTION_IDS = {
  accounting: '1', administrative: '2', design: '3', 'business development': '4',
  'social services': '5', consulting: '6', education: '7', engineering: '8',
  entrepreneurship: '9', finance: '10', healthcare: '11', 'human resources': '12', hr: '12',
  'information technology': '13', it: '13', legal: '14', marketing: '15',
  media: '16', communication: '16', 'protective services': '17', operations: '18',
  'product management': '19', product: '19', 'project management': '20', program: '20',
  purchasing: '21', procurement: '21', 'quality assurance': '22', qa: '22',
  'real estate': '23', research: '24', sales: '25', 'customer success': '26', support: '26'
};
const HEADCOUNT_IDS = {
  '1-10': 'B', '11-50': 'C', '51-200': 'D', '201-500': 'E',
  '501-1000': 'F', '1001-5000': 'G', '5001-10000': 'H', '10000+': 'I', '10001+': 'I'
};

// Years of experience → the actor's 1–5 bands, expanded to cover the whole
// requested range rather than collapsing it to one band.
function experienceIds(min, max) {
  const lo = Number(String(min).replace(/\D/g, '')) || 0;
  const hi = Number(String(max).replace(/\D/g, '')) || (lo ? lo + 4 : 0);
  if (!lo && !hi) return [];
  const bands = [[0, 1, '1'], [1, 2, '2'], [3, 5, '3'], [6, 10, '4'], [11, 60, '5']];
  return bands.filter(([bLo, bHi]) => bHi >= lo && bLo <= (hi || 60)).map(([, , id]) => id);
}
function seniorityIds(text) {
  const t = String(text || '').toLowerCase();
  const ids = new Set();
  for (const [k, v] of Object.entries(SENIORITY_IDS)) if (t.includes(k)) ids.add(v);
  return [...ids];
}
function functionIds(domain, role) {
  const t = `${domain || ''} ${role || ''}`.toLowerCase();
  const ids = new Set();
  for (const [k, v] of Object.entries(FUNCTION_IDS)) if (t.includes(k)) ids.add(v);
  return [...ids].slice(0, 3);
}
function headcountIds(size) {
  const t = String(size || '').replace(/[,\s]/g, '').toLowerCase();
  for (const [k, v] of Object.entries(HEADCOUNT_IDS)) if (t.includes(k.replace(/[,\s]/g, ''))) return [v];
  return [];
}
// LinkedIn misreads short forms ("UK" → Ukraine), so hand it the long name.
const LOCATION_FIX = { uk: 'United Kingdom', us: 'United States', usa: 'United States', uae: 'United Arab Emirates', ncr: 'Delhi' };
const fixLocation = l => LOCATION_FIX[String(l || '').trim().toLowerCase()] || String(l || '').trim();

// ---- query building ----------------------------------------------------------
// LinkedIn's fuzzy `searchQuery` is a phrase match, not a bag of requirements:
// the longer the string, the fewer people match, and a full sentence lifted from
// a job description ("Digital Marketing Strategy and execution at macro levels.")
// matches nobody at all. So mandate skills are compacted to short keyword
// phrases and the whole query is capped before it ever reaches the actor.
const FILLER = /^(and|or|the|a|an|of|at|in|for|with|to|on|across|level|levels|macro|micro|etc|end|end-to-end|overall|various|multiple|strong|excellent|good|deep)$/i;
function keywordize(skills = [], maxTerms = 2, maxWords = 3) {
  const out = [];
  for (const raw of skills) {
    const words = String(raw || '').replace(/[.,;:&()]+/g, ' ').split(/\s+/).filter(w => w && !FILLER.test(w));
    if (!words.length) continue;
    const term = words.slice(0, maxWords).join(' ');
    if (term && !out.includes(term)) out.push(term);
    if (out.length >= maxTerms) break;
  }
  return out;
}
// Join query parts and cap the result — past roughly this length LinkedIn's
// recall collapses.
const QUERY_CAP = 90;
const buildQuery = (...parts) =>
  parts.flat().filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, QUERY_CAP);

// ---- normalisation -----------------------------------------------------------
// harvestapi returns rich nested objects and the shape shifts a little between
// its search and profile modes, so read defensively and never throw.
const s = v => (v == null ? '' : String(v)).trim();
const firstOf = (...vals) => { for (const v of vals) { const x = s(v); if (x) return x; } return ''; };

function normProfile(p) {
  if (!p || typeof p !== 'object') return null;
  const name = firstOf(p.name, [p.firstName, p.lastName].filter(Boolean).join(' '), p.fullName, p.title);
  const url = firstOf(p.linkedinUrl, p.profileUrl, p.url, p.publicIdentifier && `https://www.linkedin.com/in/${p.publicIdentifier}`);
  if (!name && !url) return null;
  const cur = (Array.isArray(p.currentPosition) && p.currentPosition[0]) || p.currentPosition || {};
  const exp0 = (Array.isArray(p.experience) && p.experience[0]) || {};
  const edu = (Array.isArray(p.education) ? p.education : []).map(e =>
    [firstOf(e.schoolName, e.school, e.title), firstOf(e.degree, e.fieldOfStudy, e.subtitle), firstOf(e.period, e.dateRange)]
      .filter(Boolean).join(' · ')).filter(Boolean);
  const skills = (Array.isArray(p.skills) ? p.skills : []).map(k => firstOf(k.name, k.title, k)).filter(Boolean);
  const experience = (Array.isArray(p.experience) ? p.experience : []).slice(0, 8).map(e =>
    [firstOf(e.position, e.title), firstOf(e.companyName, e.company, e.subtitle), firstOf(e.duration, e.period, e.dateRange)]
      .filter(Boolean).join(' — ')).filter(Boolean);
  return {
    name,
    profile_url: url,
    headline: firstOf(p.headline, p.description, p.subtitle),
    current_title: firstOf(cur.position, cur.title, exp0.position, exp0.title),
    current_company: firstOf(cur.companyName, cur.company, exp0.companyName, exp0.company),
    location: firstOf(p.location && (p.location.linkedinText || p.location.text || p.location.name), p.location, p.locationName, p.geo),
    about: firstOf(p.about, p.summary).slice(0, 900),
    education: edu,
    skills: skills.slice(0, 30),
    experience,
    connections: firstOf(p.connectionsCount, p.connections),
    followers: firstOf(p.followerCount, p.followers),
    open_to_work: !!(p.openToWork || p.isOpenToWork)
  };
}

// A profile rendered for the prompt. `compact` trades the long-form fields for
// headroom: a 30-person shortlist needs ~90 profiles in context, and at full
// length they simply do not fit a 64k-context model.
function renderProfile(p, i, mode = 'full') {
  const compact = mode === 'compact';
  const L = [`${i != null ? `${i + 1}. ` : ''}${p.name}${p.profile_url ? ` — ${p.profile_url}` : ''}`];
  if (p.headline) L.push(`   headline: ${compact ? p.headline.slice(0, 120) : p.headline}`);
  const now = [p.current_title, p.current_company].filter(Boolean).join(' @ ');
  if (now) L.push(`   now: ${now}`);
  if (p.location) L.push(`   location: ${p.location}`);
  if (p.experience?.length) L.push(`   experience: ${p.experience.slice(0, compact ? 4 : 8).join(' | ')}`);
  if (p.education?.length) L.push(`   education: ${p.education.slice(0, compact ? 2 : 8).join(' | ')}`);
  if (p.skills?.length) L.push(`   skills: ${p.skills.slice(0, compact ? 10 : 18).join(', ')}`);
  if (p.about && !compact) L.push(`   about: ${p.about.slice(0, 400)}`);
  if (p.open_to_work) L.push('   signal: OPEN TO WORK flag set');
  if (p.followers && !compact) L.push(`   followers: ${p.followers}`);
  return L.join('\n');
}

// ---- searches ----------------------------------------------------------------
// One LinkedIn people search. `spec` is already filter-shaped; everything empty
// is dropped so the actor never receives a filter it cannot use.
async function linkedinSearch(spec = {}, max = 25) {
  if (!enabled()) return [];
  const input = { profileScraperMode: spec.mode || 'Full', maxItems: Math.max(1, Math.min(100, max)) };
  const put = (k, v) => { if (Array.isArray(v) ? v.length : s(v)) input[k] = v; };
  put('searchQuery', spec.query);
  put('locations', (spec.locations || []).map(fixLocation).filter(Boolean).slice(0, 5));
  put('currentJobTitles', (spec.titles || []).slice(0, 8));
  put('pastJobTitles', (spec.pastTitles || []).slice(0, 6));
  put('currentCompanies', (spec.companies || []).slice(0, 10));   // full LinkedIn company URLs
  put('pastCompanies', (spec.pastCompanies || []).slice(0, 10));
  put('schools', (spec.schools || []).slice(0, 6));
  put('yearsOfExperienceIds', spec.experienceIds || []);
  put('seniorityLevelIds', spec.seniorityIds || []);
  put('functionIds', spec.functionIds || []);
  put('companyHeadcount', spec.headcountIds || []);
  put('industryIds', spec.industryIds || []);
  if (spec.recentlyChangedJobs) input.recentlyChangedJobs = true;
  if (spec.recentlyPosted) input.recentlyPostedOnLinkedIn = true;
  const items = await apifyRunSync(actorFor('linkedin_search'), input, 300000);
  return items.map(normProfile).filter(Boolean);
}

// A sourcer who gets no results WIDENS the search — they do not conclude the
// talent doesn't exist. Every filter is an AND, so stacking title + seniority +
// experience + function + headcount + a keyword query can easily describe nobody
// alive. Each rung of this ladder drops the most over-constraining filter and
// tries again, keeping everything found along the way.
const RELAX = [
  { name: 'as specified',                 drop: [] },
  { name: 'without the keyword query',    drop: ['query'] },
  { name: 'without the function filter',  drop: ['query', 'functionIds'] },
  { name: 'without the seniority filter', drop: ['query', 'functionIds', 'seniorityIds'] },
  { name: 'without the experience band',  drop: ['query', 'functionIds', 'seniorityIds', 'experienceIds'] },
  { name: 'title + location only',        drop: ['query', 'functionIds', 'seniorityIds', 'experienceIds', 'headcountIds', 'pastTitles'] }
];

// Run one search pass, widening until it yields `want` profiles or the ladder is
// exhausted. Returns { profiles, steps } — `steps` is the audit trail of what was
// actually tried, which the agent is shown so it can report the real pool ceiling
// rather than silently returning a short list.
async function linkedinSearchWiden(spec, { want = 25, perCall = 25, maxRungs = 4 } = {}) {
  const seen = new Set();
  const profiles = [];
  const steps = [];
  let rungsTried = 0;
  for (const rung of RELAX) {
    if (profiles.length >= want || rungsTried >= maxRungs) break;
    const s = { ...spec };
    for (const k of rung.drop) delete s[k];
    // A rung with nothing left to match on is not a search, it's a scrape of
    // everyone in the city — skip it rather than burn the budget.
    if (!s.query && !(s.titles || []).length && !(s.companies || []).length) continue;
    rungsTried++;
    let hits = [];
    try {
      hits = await linkedinSearch(s, Math.max(perCall, want - profiles.length));
    } catch (e) {
      steps.push({ rung: rung.name, found: 0, error: e.message });
      continue;
    }
    const fresh = hits.filter(p => {
      const k = String(p.profile_url || p.name).toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    profiles.push(...fresh);
    steps.push({ rung: rung.name, found: fresh.length, total: profiles.length });
  }
  return { profiles, steps };
}

// Full detail for a set of profile URLs (used to deepen a shortlist).
async function linkedinProfiles(urls = []) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('linkedin_profile'), {
    profileScraperMode: 'Full', urls: urls.slice(0, 40)
  }, 300000);
  return items.map(normProfile).filter(Boolean);
}

// What a person publishes — the Social Validator's primary evidence.
async function linkedinPosts(urls = [], maxPosts = 10) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('linkedin_posts'), {
    targetUrls: urls.slice(0, 20), maxPosts, postedLimit: 'any',
    includeReposts: true, scrapeReactions: false, scrapeComments: false
  }, 300000);
  return items.map(it => ({
    author: firstOf(it.author && (it.author.name || it.author.fullName), it.authorName),
    author_url: firstOf(it.author && (it.author.linkedinUrl || it.author.url), it.authorUrl, it.profileUrl),
    url: firstOf(it.linkedinUrl, it.url, it.postUrl),
    posted: firstOf(it.postedAt && (it.postedAt.date || it.postedAt), it.date, it.publishedAt),
    text: firstOf(it.content, it.text, it.description).slice(0, 700),
    reactions: firstOf(it.engagement && it.engagement.likes, it.numLikes, it.reactionsCount),
    comments: firstOf(it.engagement && it.engagement.comments, it.numComments, it.commentsCount),
    repost: !!it.repost
  })).filter(p => p.text || p.url);
}

// What a person engages with — communities, peers, points of view.
async function linkedinComments(urls = [], maxItems = 10) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('linkedin_comments'), {
    profiles: urls.slice(0, 15), maxItems, postedLimit: 'any'
  }, 240000);
  return items.map(it => ({
    author_url: firstOf(it.profileUrl, it.actor && it.actor.linkedinUrl, it.author && it.author.linkedinUrl),
    text: firstOf(it.commentary, it.text, it.content).slice(0, 400),
    on_post: firstOf(it.post && (it.post.text || it.post.content), it.postText).slice(0, 300),
    posted: firstOf(it.createdAt && (it.createdAt.date || it.createdAt), it.date)
  })).filter(c => c.text);
}

// ---- contact enrichment ------------------------------------------------------
// Email and phone for a shortlisted candidate.
//
// This is the ONLY code path in HireAI allowed to produce a contact detail. No
// agent prompt may emit one and no model output is ever accepted as a source: a
// plausible-looking fabricated email address is far worse than an empty field,
// because a recruiter will actually send to it.
//
// Three sources, cheapest and most reliable first:
//   1. harvestapi's own email-search mode on the profile scraper — no extra key,
//      $10/1k, and it is the same actor that produced the profile.
//   2. vulnv/linkedin-email-finder — a second pass over the URLs still missing.
//   3. ryanclinton/person-enrichment-lookup (People Data Labs) — the only one of
//      the three that returns a PHONE number, and it needs the user's own PDL key.
//
// Phone numbers are simply not present in public LinkedIn data. Where none is
// found the field stays empty and the candidate is marked `partial` — it is
// never guessed and never inferred from a pattern.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const cleanEmail = e => { const v = String(e || '').trim().toLowerCase(); return EMAIL_RE.test(v) ? v : ''; };
const cleanPhone = p => {
  const v = String(p || '').replace(/[^\d+]/g, '');
  return v.replace(/^\+?0+/, '').length >= 8 ? String(p).trim() : '';
};

// Pass 1 — re-scrape the profiles in email-search mode. Same actor that produced
// the profile, so it is the cheapest possible first look.
async function contactsViaProfile(urls = []) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('linkedin_profile'), {
    profileScraperMode: 'Full + email search', urls: urls.slice(0, 40)
  }, 300000);
  return items.map(it => ({
    profile_url: firstOf(it.linkedinUrl, it.profileUrl, it.url),
    name: firstOf(it.name, [it.firstName, it.lastName].filter(Boolean).join(' ')),
    email: cleanEmail(firstOf(it.email, it.workEmail, it.emailAddress, Array.isArray(it.emails) && it.emails[0])),
    phone: cleanPhone(firstOf(it.phone, it.phoneNumber, Array.isArray(it.phones) && it.phones[0])),
    confidence: 'verified', source: 'linkedin profile email search'
  })).filter(c => c.email || c.phone);
}

// Pass 2 — a scraper that resolves the company's mail domain and then finds the
// person on it. This is the one that converts most of the remainder, because the
// failure mode in pass 1 is usually "no email published", not "no such person".
async function contactsViaCrust(people = [], minConfidence = 70) {
  if (!enabled() || !people.length) return [];
  const items = await apifyRunSync(actorFor('email_crust'), {
    profiles: people.slice(0, 40).map(p => (p.profile_url
      ? { url: p.profile_url, fullName: p.name, companyName: p.current_company }
      : { fullName: p.name, companyName: p.current_company })),
    findEmail: true, resolveCompanyDomains: true, emailMinConfidence: minConfidence,
    maxItems: Math.min(40, people.length)
  }, 300000);
  return items.map(it => ({
    profile_url: firstOf(it.url, it.linkedinUrl, it.profileUrl, it.input && it.input.url),
    name: firstOf(it.fullName, it.name),
    email: cleanEmail(firstOf(it.email, it.workEmail, it.foundEmail, Array.isArray(it.emails) && (it.emails[0]?.address || it.emails[0]))),
    phone: '', confidence: firstOf(it.emailStatus, it.emailConfidence, 'verified'),
    source: 'linkedin profile + company domain'
  })).filter(c => c.email);
}

// Pass 3 — real-time verification. Only bills when it actually finds one, so it
// is a cheap sweep over whatever is still missing.
async function contactsViaBounce(urls = []) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('email_bounce'), {
    mode: 'profile', urls: urls.slice(0, 40), maxResults: Math.min(40, urls.length)
  }, 240000);
  return items.map(it => ({
    profile_url: firstOf(it.url, it.linkedinUrl, it.profileUrl),
    name: firstOf(it.fullName, it.name),
    email: cleanEmail(firstOf(it.email, it.verifiedEmail, it.workEmail)),
    phone: '', confidence: firstOf(it.verificationStatus, it.status, 'verified'),
    source: 'real-time verified finder'
  })).filter(c => c.email);
}

// Pass 4 — the last LinkedIn-side attempt, and the only one that can fall back
// to a derived pattern. `acceptPatternEmails` is opt-in per mandate and anything
// it returns is labelled `pattern` all the way through to the UI, because a
// pattern-derived address is a good lead and a bad guarantee.
async function contactsViaPequod(urls = [], acceptPattern = false) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('email_pequod'), {
    profileUrls: urls.slice(0, 40), findEmail: true,
    acceptPatternEmails: !!acceptPattern, skipDuplicates: true
  }, 300000);
  return items.map(it => ({
    profile_url: firstOf(it.profileUrl, it.url, it.linkedinUrl),
    name: firstOf(it.fullName, it.name),
    email: cleanEmail(firstOf(it.email, it.workEmail)),
    phone: '',
    confidence: /pattern/i.test(String(firstOf(it.emailType, it.emailStatus, ''))) ? 'pattern' : 'verified',
    source: 'verified email finder'
  })).filter(c => c.email);
}

// Pass 5 — name + company, no LinkedIn URL required. Catches the people sourced
// from somewhere other than LinkedIn, which the URL-driven passes cannot see.
async function contactsByName(people = [], minConfidence = 70) {
  if (!enabled() || !people.length) return [];
  const leads = people.slice(0, 40)
    .filter(p => p.name && p.current_company)
    .map(p => ({ fullName: p.name, companyName: p.current_company, linkedinUrl: p.profile_url || undefined }));
  if (!leads.length) return [];
  const items = await apifyRunSync(actorFor('email_byname'), {
    leads, maxItems: leads.length, emailMinConfidence: minConfidence
  }, 240000);
  return items.map(it => ({
    profile_url: firstOf(it.linkedinUrl, it.url),
    name: firstOf(it.fullName, it.name),
    email: cleanEmail(firstOf(it.email, it.workEmail)),
    phone: '', confidence: firstOf(it.status, it.confidence, 'verified'),
    source: 'name + company lookup'
  })).filter(c => c.email);
}

// Pass 6 — People Data Labs, the only path that returns a PHONE number. Needs
// the user's own PDL key.
async function contactsViaPDL(people = [], pdlApiKey = '') {
  if (!enabled() || !people.length || !pdlApiKey) return [];
  const items = await apifyRunSync(actorFor('person_enrich'), {
    persons: people.slice(0, 40).map(p => ({
      name: p.name, company: p.current_company, linkedin: p.profile_url
    })),
    pdlApiKey, validateEmails: true, maxPersons: Math.min(40, people.length)
  }, 300000);
  return items.map(it => ({
    profile_url: firstOf(it.linkedin, it.linkedin_url, it.profile_url),
    name: firstOf(it.name, it.full_name),
    email: cleanEmail(firstOf(it.work_email, it.email, Array.isArray(it.emails) && (it.emails[0]?.address || it.emails[0]))),
    phone: cleanPhone(firstOf(it.mobile_phone, it.phone, Array.isArray(it.phone_numbers) && it.phone_numbers[0])),
    confidence: 'verified', source: 'people data labs'
  })).filter(c => c.email || c.phone);
}

// Phone via Apify's LinkedIn phone-number scraper. It runs site-restricted Google
// SERP queries (site:linkedin.com "<keyword>"), pulls phone-shaped text out of the
// result snippets, normalises to E.164 and filters by the country's dial code. It
// runs on the Apify token already configured — no extra key, unlike PDL. Because
// public LinkedIn rarely exposes a phone, coverage is partial by nature: it
// produces a number only where one is actually published, and we attach it ONLY to
// the candidate it can be tied to (by the exact keyword we searched, or a matching
// profile-URL slug). Anything it cannot tie to a specific person is dropped, never
// guessed — the same anti-fabrication rule as every other contact source.
const COUNTRY_ENUM = {
  in: 'India (+91)', us: 'United States (+1)', gb: 'United Kingdom (+44)',
  sg: 'Singapore (+65)', ae: 'United Arab Emirates (+971)', au: 'Australia (+61)',
  ca: 'Canada (+1)', ph: 'Philippines (+63)', my: 'Malaysia (+60)', id: 'Indonesia (+62)'
};
const countryEnumFor = geo => COUNTRY_ENUM[countryCode(geo)] || COUNTRY_ENUM.us;
// The /in/<slug> part of a LinkedIn profile URL, for matching a SERP result back
// to a specific candidate.
const liSlug = u => {
  const m = String(u || '').toLowerCase().match(/\/in\/([a-z0-9%\-_.]+)/);
  return m ? decodeURIComponent(m[1]).replace(/\/+$/, '') : '';
};
async function contactsViaApifyPhone(people = [], country = '') {
  if (!enabled() || !people.length || !country) return [];
  const batch = people.slice(0, 40);
  // One keyword per person — their profile URL where we have it (the actor accepts
  // keywords, usernames OR profile URLs), else name + company.
  const kwOf = p => (p.profile_url && /linkedin\.com/i.test(p.profile_url))
    ? p.profile_url
    : [p.name, p.current_company].filter(Boolean).join(' ');
  const kwMap = new Map();
  const keywords = [];
  for (const p of batch) { const kw = kwOf(p); if (!kw) continue; kwMap.set(kw.toLowerCase(), p); keywords.push(kw); }
  if (!keywords.length) return [];
  const items = await apifyRunSync(actorFor('linkedin_phone'), {
    keywords, platform: 'Linkedin', country, maxPhoneNumbers: 3, engine: 'legacy'
  }, 300000);
  const out = [];
  for (const it of items) {
    const phone = cleanPhone(firstOf(it.phone, it.phoneNumber, it.normalizedPhone, it.number, it.phone_e164, it.phoneE164));
    if (!phone) continue;
    const srcUrl = firstOf(it.url, it.linkedinUrl, it.sourceUrl, it.profileUrl, it.source_url, it.link, it.resultUrl);
    const kw = String(firstOf(it.keyword, it.query, it.input, it.searchKeyword, it.term)).toLowerCase();
    // Tie the number to a specific candidate: the keyword we searched, or a
    // matching profile-URL slug. Never attach an unmatched number.
    let person = kwMap.get(kw);
    if (!person && srcUrl) {
      const slug = liSlug(srcUrl);
      if (slug) person = batch.find(p => liSlug(p.profile_url) === slug);
    }
    if (!person) continue;
    out.push({ profile_url: person.profile_url, name: person.name, email: '', phone, confidence: 'verified', source: 'linkedin phone scraper' });
  }
  return out;
}

// The legacy single-purpose finder, kept as a further fallback.
async function contactsViaEmailFinder(urls = []) {
  if (!enabled() || !urls.length) return [];
  const items = await apifyRunSync(actorFor('email_finder'), { urls: urls.slice(0, 40) }, 240000);
  return items.map(it => ({
    profile_url: firstOf(it.url, it.linkedinUrl, it.profileUrl),
    email: cleanEmail(firstOf(it.email, it.workEmail, Array.isArray(it.emails) && it.emails[0])),
    phone: '', confidence: 'verified', source: 'linkedin email finder'
  })).filter(c => c.email);
}

// The cascade.
//
// Every pass is tried, in cost-and-confidence order, and each one only ever sees
// the people the previous passes could not resolve. That ordering matters: the
// cheap high-confidence sources get first refusal, and the expensive or
// lower-confidence ones are only paid for on the remainder.
//
// It runs until every shortlisted candidate has an email or every source is
// exhausted. Anything still missing is reported as missing — never filled in.
async function enrichContacts(people = [], opts = {}, progress = () => {}) {
  const out = new Map();
  const report = [];
  const key = p => String(p.profile_url || p.name || '').toLowerCase();

  const take = (rows, passName) => {
    let gained = 0;
    for (const r of rows) {
      const k = key(r);
      if (!k) continue;
      const prev = out.get(k) || { profile_url: r.profile_url, name: r.name, email: '', phone: '', source: '', confidence: '' };
      if (!prev.email && r.email) { prev.email = r.email; prev.source = r.source; prev.confidence = r.confidence || 'verified'; gained++; }
      if (!prev.phone && r.phone) { prev.phone = r.phone; prev.source = prev.source || r.source; }
      out.set(k, prev);
    }
    const have = [...out.values()].filter(c => c.email).length;
    report.push(`${passName}: +${gained} → ${have}/${people.length} with an email`);
    return gained;
  };
  const missing = () => people.filter(p => { const h = out.get(key(p)); return !h || !h.email; });
  const missingUrls = () => missing().map(p => p.profile_url).filter(Boolean);

  const passes = [
    { name: 'LinkedIn profile email search', run: () => contactsViaProfile(missingUrls()), needsUrl: true },
    { name: 'Company-domain resolution',     run: () => contactsViaCrust(missing(), opts.minConfidence) },
    { name: 'Real-time verification',        run: () => contactsViaBounce(missingUrls()), needsUrl: true },
    { name: 'Verified email finder',         run: () => contactsViaPequod(missingUrls(), opts.acceptPattern), needsUrl: true },
    { name: 'Name + company lookup',         run: () => contactsByName(missing(), opts.minConfidence) },
    { name: 'Legacy email finder',           run: () => contactsViaEmailFinder(missingUrls()), needsUrl: true }
  ];

  const total = people.length;
  for (let i = 0; i < passes.length; i++) {
    const left = missing().length;
    if (!left) { report.push('Every candidate resolved — remaining passes skipped.'); break; }
    const p = passes[i];
    if (p.needsUrl && !missingUrls().length) continue;
    progress(66 + Math.round((i / passes.length) * 18), `Finding emails — ${p.name} (${total - left}/${total} done)…`);
    try { take(await p.run(), p.name); }
    catch (e) { report.push(`${p.name}: failed (${e.message})`); }
  }

  // Phones. First the Apify LinkedIn phone scraper — runs on the Apify token with
  // no extra key, so it is part of every enrichment. Then People Data Labs where a
  // key is configured, for the remainder. Each only ever attaches a number tied to
  // that exact candidate; a number is produced where one is publicly available and
  // the field is left "not available" everywhere else — never guessed.
  const noPhone = () => people.filter(p => { const h = out.get(key(p)); return !h || !h.phone; });
  if (opts.country && noPhone().length) {
    progress(85, `Phone lookup (LinkedIn) for ${noPhone().length}…`);
    try { take(await contactsViaApifyPhone(noPhone(), opts.country), 'LinkedIn phone scraper'); }
    catch (e) { report.push(`LinkedIn phone scraper: failed (${e.message})`); }
  }
  if (opts.pdlApiKey && noPhone().length) {
    progress(88, `Phone lookup (PDL) for ${noPhone().length}…`);
    try { take(await contactsViaPDL(noPhone(), opts.pdlApiKey), 'People Data Labs (phone)'); }
    catch (e) { report.push(`People Data Labs: failed (${e.message})`); }
  }

  const found = [...out.values()];
  const emails = found.filter(c => c.email);
  const patterns = emails.filter(c => c.confidence === 'pattern').length;
  report.push(`RESULT: ${emails.length}/${total} emails${patterns ? ` (${patterns} pattern-derived, flagged as lower confidence)` : ''} · ${found.filter(c => c.phone).length}/${total} phones`);
  if (emails.length < total) {
    report.push(`${total - emails.length} candidate(s) have no email from any source. Their field is left "Not available" rather than guessed — a fabricated address gets sent to.`);
  }
  const phones = found.filter(c => c.phone).length;
  if (phones < total) {
    report.push(`${total - phones} candidate(s) have no publicly available phone number — listed as "Not available" rather than guessed.`);
  }
  return { contacts: found, report, resolved: emails.length, phones, total };
}

// ---- job-portal / market signal ----------------------------------------------
// Job-board data is read for TALENT-MARKET intelligence, not to list vacancies:
// who is hiring this profile, at what experience band, for what money, demanding
// which skills. That is what tells you how contested the pool is.
async function naukriMarket(query, location, max = 40) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(actorFor('naukri'), {
    platform: 'naukri', searchQuery: query, location: location || '', maximumJobs: max, sortBy: 'relevance'
  }, 240000);
  return items.map(j => ({
    title: firstOf(j.title, j.jobTitle),
    company: firstOf(j.companyName, j.company),
    location: firstOf(j.location, j.jobLocation),
    experience: firstOf(j.experience, j.experienceRange),
    salary: firstOf(j.salary, j.salaryRange, j.ctc),
    skills: Array.isArray(j.skills) ? j.skills.slice(0, 12).join(', ') : s(j.keySkills),
    rating: firstOf(j.companyRating, j.ambitionBoxRating),
    posted: firstOf(j.postedDate, j.date),
    url: firstOf(j.url, j.jobUrl)
  })).filter(j => j.title);
}
function renderJobs(rows) {
  return rows.slice(0, 30).map(j =>
    `  - ${j.title} · ${j.company}${j.rating ? ` (${j.rating}★)` : ''} · ${j.location} · exp ${j.experience || '?'} · ${j.salary || 'salary undisclosed'}${j.skills ? ` · skills: ${j.skills}` : ''}`
  ).join('\n');
}

// ---- open web ----------------------------------------------------------------
async function searchWeb(query, maxResults = 4) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(actorFor('web'), {
    query, maxResults, outputFormats: ['markdown'], scrapingTool: 'raw-http',
    htmlTransformer: 'readableText', removeCookieWarnings: true, requestTimeoutSecs: 60,
    proxyConfiguration: { useApifyProxy: true }
  }, 180000);
  return items.map(i => ({
    url: firstOf(i.metadata && i.metadata.url, i.url),
    title: firstOf(i.metadata && i.metadata.title, i.title),
    text: firstOf(i.markdown, i.text).slice(0, 6000)
  })).filter(d => d.text);
}

async function crawlSite(url, maxPages = 12) {
  if (!enabled() || !url) return [];
  const start = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const items = await apifyRunSync(actorFor('site'), {
    startUrls: [{ url: start }], crawlerType: 'playwright:adaptive',
    maxCrawlPages: maxPages, maxCrawlDepth: 2, maxResults: maxPages,
    saveMarkdown: true, htmlTransformer: 'readableText', removeCookieWarnings: true,
    blockMedia: true, respectRobotsTxtFile: true,
    proxyConfiguration: { useApifyProxy: true }
  }, 300000);
  return items.map(i => ({
    url: firstOf(i.url), title: firstOf(i.metadata && i.metadata.title, i.title),
    text: firstOf(i.markdown, i.text).slice(0, 6000)
  })).filter(d => d.text);
}

async function serp(query, geo, pages = 1) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(actorFor('serp'), {
    queries: query, maxPagesPerQuery: pages, countryCode: countryCode(geo), resultsPerPage: 10
  }, 150000);
  const out = [];
  for (const page of items) for (const r of (page.organicResults || []))
    out.push({ title: r.title, url: r.url, snippet: r.description });
  return out;
}

// ---- the search plan the Churner actually executes -----------------------------
// Several complementary passes rather than one query: the ideal-profile search,
// the competitor-bench search, the adjacent-pool search and the job-changer
// search. Different passes surface genuinely different people; one query does
// not.
function searchPlan(m, opts = {}) {
  const role = m.role_title || '';
  const titles = [role, ...(opts.altTitles || [])].filter(Boolean);
  const locations = (m.locations || []).slice(0, 4);
  const base = {
    locations,
    experienceIds: experienceIds(m.experience_min, m.experience_max),
    seniorityIds: seniorityIds(`${m.seniority} ${role}`),
    functionIds: functionIds(m.job_domain, role),
    headcountIds: headcountIds(m.company_size)
  };
  // Two short keyword terms, never the raw must-have sentences.
  const kw = keywordize(m.must_have_skills);
  const companies = opts.competitorCompanyUrls || [];
  const plan = [
    { label: 'Ideal-profile search',
      spec: { ...base, titles, query: buildQuery(role, kw) } },
    { label: 'Competitor bench search',
      // With real company URLs this is an exact filter; without them the name
      // list in a fuzzy query is the best available fallback, and the caller is
      // told which of the two it got.
      spec: companies.length
        ? { ...base, titles, companies, query: buildQuery(role) }
        : { ...base, titles, query: buildQuery(role, (m.competitors || []).slice(0, 2)) } },
    { label: 'Adjacent-pool search',
      spec: { ...base, titles: (opts.altTitles || []).slice(0, 6), query: buildQuery(m.job_domain, kw) } },
    { label: 'Recent job-changers',
      spec: { ...base, titles, query: buildQuery(role), recentlyChangedJobs: true } },
    // Deliberately the loosest pass, and last: title + location with no other
    // constraint. On a scarce mandate this is often the only one that fills the
    // list, and it is the pass a human sourcer reaches for when the market is thin.
    { label: 'Broad title sweep',
      spec: { locations, titles, query: buildQuery(role) } }
  ];
  return plan.filter(p => p.spec.query || (p.spec.titles || []).length || (p.spec.companies || []).length);
}

module.exports = {
  enabled, ACTORS, actorFor,
  linkedinSearch, linkedinSearchWiden, linkedinProfiles, linkedinPosts, linkedinComments,
  naukriMarket, renderJobs, searchWeb, crawlSite, serp,
  enrichContacts, contactsViaProfile, contactsViaCrust, contactsViaBounce,
  contactsViaPequod, contactsByName, contactsViaEmailFinder, contactsViaPDL,
  contactsViaApifyPhone, countryEnumFor,
  normProfile, renderProfile, searchPlan,
  experienceIds, seniorityIds, functionIds, headcountIds, fixLocation,
  keywordize, buildQuery, RELAX
};
