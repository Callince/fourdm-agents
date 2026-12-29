// Pages and sections the user adds on top of the Site Architect's plan.
//
// The architect proposes; the user decides — and the user may want pages the
// architect never thought of ("a page for our trade fair"), or a section on an
// existing page that only they know is needed. Those additions are stored in
// their own table (db.additions) so re-running the architect never erases
// them, and merged into the architecture HERE, at read time, by everything
// that reads it: the Visualiser, compose(), and therefore every renderer.
//
// When a page is named, every section such a page could carry is suggested —
// by the architect's own model when a key is available, and from a library of
// page types otherwise — and the user ticks what they want and can still add
// sections of their own.
'use strict';
const { additions: addDb, picks: picksDb } = require('../db');

const slug = (s, fallback = '') => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44) || fallback;
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

/* The section patterns the renderers can actually draw (lib/sitegen.js). A
   suggestion is always one of these, so nothing suggested is unbuildable. */
const PATTERNS = {
  hero: 'Hero — the opening statement and the primary action',
  split: 'Split — text beside an image',
  cards: 'Cards — a grid of three or four items',
  stats: 'Stats — the numbers that prove it',
  quote: 'Quote — a testimonial or pull quote',
  gallery: 'Gallery — a grid of pictures',
  timeline: 'Timeline — steps or a process',
  accordion: 'Accordion — questions and answers',
  pricing: 'Pricing — plans or packages',
  table: 'Table — a comparison or specification',
  logos: 'Logos — clients, partners or certifications',
  form: 'Form — an enquiry or sign-up',
  band: 'Band — a closing call to action',
  editorial: 'Editorial — long-form prose'
};
const PATTERN_KEYS = Object.keys(PATTERNS);

// ------------------------------------------------------------ the library --
/* Used when no model is available, and as the floor the model's answer is
   checked against. Each entry: [name, purpose, pattern]. */
const S = (name, purpose, pattern) => ({ name, purpose, pattern });
const COMMON_CLOSE = [S('Call to action', 'Close the page with the one next step a visitor should take', 'band')];
const LIBRARY = [
  [/\bhome|landing|start\b/i, [
    S('Hero', 'State what the brand offers and to whom, with the primary action', 'hero'),
    S('Proof in numbers', 'Years, customers, results — the figures that earn trust', 'stats'),
    S('What we offer', 'The main products or services, each with a link to its page', 'cards'),
    S('Why choose us', 'The differentiators, stated plainly', 'split'),
    S('How it works', 'The steps from first contact to result', 'timeline'),
    S('Featured work', 'A selection of products, projects or stories', 'gallery'),
    S('Testimonials', 'What customers say, in their words', 'quote'),
    S('Trusted by', 'Clients, partners or certifications', 'logos'),
    S('Latest news', 'Recent articles or announcements', 'cards'),
    S('Questions', 'The questions a first-time visitor asks', 'accordion'),
    ...COMMON_CLOSE]],
  [/\babout|story|who we are|our company|heritage|history\b/i, [
    S('Opening statement', 'Who the company is in one sentence', 'hero'),
    S('Our story', 'How it began and how it got here', 'editorial'),
    S('Milestones', 'The moments that shaped the company', 'timeline'),
    S('Mission and values', 'What the company stands for and how it behaves', 'cards'),
    S('By the numbers', 'Scale, reach and track record', 'stats'),
    S('Leadership and team', 'The people behind the work', 'cards'),
    S('Where we work', 'Offices, facilities or the places that matter', 'split'),
    S('Recognition', 'Awards, certifications and partners', 'logos'),
    S('What people say', 'A voice from a customer or partner', 'quote'),
    ...COMMON_CLOSE]],
  [/\bservices?|solutions?|what we do|capabilit|offering\b/i, [
    S('Overview', 'The service in one statement and who it is for', 'hero'),
    S('The problem it solves', 'The situation the client is in before', 'split'),
    S('What is included', 'The components of the service', 'cards'),
    S('How we work', 'The process, step by step', 'timeline'),
    S('Results', 'Outcomes delivered, in numbers', 'stats'),
    S('Case study', 'One engagement told briefly', 'split'),
    S('Packages', 'The ways to engage and what each costs', 'pricing'),
    S('Compare options', 'What differs between the packages', 'table'),
    S('Client voices', 'Testimonials about this service', 'quote'),
    S('Questions', 'Objections and practical questions answered', 'accordion'),
    ...COMMON_CLOSE]],
  [/\bproducts?|shop|store|collection|catalog|range\b/i, [
    S('Product hero', 'The product, its promise and the buy action', 'hero'),
    S('Highlights', 'The three or four things that make it worth buying', 'cards'),
    S('Gallery', 'The product from every angle and in use', 'gallery'),
    S('Specifications', 'Sizes, ingredients, materials and dimensions', 'table'),
    S('How it is made', 'Sourcing and process', 'timeline'),
    S('Reviews', 'What buyers say', 'quote'),
    S('Pricing and pack sizes', 'Options and prices', 'pricing'),
    S('Questions', 'Delivery, storage, returns', 'accordion'),
    S('Related products', 'What goes with it', 'cards'),
    ...COMMON_CLOSE]],
  [/\bpric|plans?|packages?|membership|subscri/i, [
    S('Pricing headline', 'What it costs, simply', 'hero'),
    S('Plans', 'Each plan, its price and what it includes', 'pricing'),
    S('Compare plans', 'Feature by feature', 'table'),
    S('What every plan includes', 'The shared foundations', 'cards'),
    S('Customer proof', 'Who is on which plan and why', 'quote'),
    S('Billing questions', 'Payment, cancellation, upgrades', 'accordion'),
    ...COMMON_CLOSE]],
  [/\bcontact|enquir|get in touch|reach us|support\b/i, [
    S('Contact headline', 'How to reach the team and how fast they reply', 'hero'),
    S('Enquiry form', 'The form, with only the fields that matter', 'form'),
    S('Ways to reach us', 'Phone, email, chat and hours', 'cards'),
    S('Locations', 'Addresses and how to get there', 'split'),
    S('What happens next', 'The steps after an enquiry is sent', 'timeline'),
    S('Common questions', 'Answers that save an email', 'accordion')]],
  [/\bcareers?|jobs?|join us|work with us|hiring\b/i, [
    S('Careers headline', 'Why work here', 'hero'),
    S('Life here', 'Culture, told through people and pictures', 'gallery'),
    S('Benefits', 'What the company offers its people', 'cards'),
    S('Open roles', 'Current vacancies by team', 'table'),
    S('Hiring process', 'The steps from application to offer', 'timeline'),
    S('Team voices', 'Employees in their own words', 'quote'),
    S('Questions', 'Remote work, relocation, internships', 'accordion'),
    S('Apply', 'Send a CV or register interest', 'form')]],
  [/\bblog|news|articles?|insights?|journal|stories|press|media\b/i, [
    S('Section headline', 'What is published here and how often', 'hero'),
    S('Featured story', 'The lead piece', 'split'),
    S('Latest articles', 'A grid of recent posts', 'cards'),
    S('Topics', 'Browse by category', 'cards'),
    S('Press coverage', 'Where the brand has been featured', 'logos'),
    S('Newsletter', 'Subscribe for new posts', 'form')]],
  [/\bcase stud|work|portfolio|projects?|clients?\b/i, [
    S('Work headline', 'The kind of work and the results', 'hero'),
    S('Featured projects', 'The strongest work, large', 'gallery'),
    S('All projects', 'A filterable grid', 'cards'),
    S('Results', 'Outcomes across the portfolio', 'stats'),
    S('Clients', 'Who the work was for', 'logos'),
    S('Client voices', 'What clients said', 'quote'),
    ...COMMON_CLOSE]],
  [/\bteam|people|leadership|founders?\b/i, [
    S('Team headline', 'Who the people are', 'hero'),
    S('Leadership', 'The leaders and their roles', 'cards'),
    S('The wider team', 'Everyone else, by department', 'gallery'),
    S('How we work together', 'Culture and principles', 'split'),
    S('Join the team', 'A link to careers', 'band')]],
  [/\bfaq|questions|help\b/i, [
    S('Help headline', 'What can be answered here', 'hero'),
    S('Questions by topic', 'Grouped answers', 'accordion'),
    S('Still need help', 'How to reach a person', 'form')]],
  [/\brecipe|kitchen|cook|menu\b/i, [
    S('Kitchen headline', 'What to cook with the products', 'hero'),
    S('Featured recipe', 'One recipe, step by step', 'split'),
    S('Recipes', 'A grid of recipes', 'cards'),
    S('Method', 'The steps of the featured recipe', 'timeline'),
    S('Ingredients', 'What is needed', 'table'),
    S('Shop the ingredients', 'Products used', 'band')]],
  [/\bquality|process|sustainab|sourcing|farm|how it.?s made\b/i, [
    S('Quality headline', 'The standard the brand holds itself to', 'hero'),
    S('From source to shelf', 'Every step of the process', 'timeline'),
    S('Standards and tests', 'What is tested and to what limit', 'table'),
    S('Certifications', 'The bodies that audit the brand', 'logos'),
    S('In numbers', 'Measured outcomes', 'stats'),
    S('Behind the scenes', 'Pictures of the process', 'gallery'),
    S('Questions', 'Common concerns answered', 'accordion')]],
  [/\btrade|wholesale|export|b2b|partners?|distribut|dealer\b/i, [
    S('Trade headline', 'Who the trade offer is for', 'hero'),
    S('Why partner with us', 'Margins, support and reliability', 'cards'),
    S('Capacity and reach', 'Volumes, markets and lead times', 'stats'),
    S('Product range for trade', 'Pack sizes and formats', 'table'),
    S('How to become a partner', 'The onboarding steps', 'timeline'),
    S('Partners', 'Current distributors', 'logos'),
    S('Trade enquiry', 'The enquiry form', 'form')]],
  [/\bevents?|webinar|conference|summit|expo|fair\b/i, [
    S('Event headline', 'What, where and when', 'hero'),
    S('Agenda', 'The programme, hour by hour', 'timeline'),
    S('Speakers', 'Who is speaking', 'cards'),
    S('Venue', 'Location and travel', 'split'),
    S('Tickets', 'Passes and prices', 'pricing'),
    S('Past editions', 'Pictures from before', 'gallery'),
    S('Questions', 'Practical details', 'accordion'),
    S('Register', 'Sign up', 'form')]],
  [/\blocation|stores?|branches|outlets|find us\b/i, [
    S('Locations headline', 'Where to find the brand', 'hero'),
    S('All locations', 'Each location with hours', 'cards'),
    S('Opening hours', 'Hours by location', 'table'),
    S('Visit us', 'What to expect', 'split')]],
  [/\bpolicy|terms|privacy|shipping|returns|legal|refund\b/i, [
    S('Policy headline', 'What this policy covers and when it was updated', 'hero'),
    S('The policy', 'The full text', 'editorial'),
    S('In short', 'The key points', 'cards'),
    S('Questions', 'Common questions about it', 'accordion')]],
  [/\bbook|booking|appointment|reserv/i, [
    S('Booking headline', 'What can be booked', 'hero'),
    S('Options', 'Each service or slot type', 'pricing'),
    S('How booking works', 'The steps', 'timeline'),
    S('Book now', 'The booking form', 'form'),
    S('Questions', 'Changes and cancellations', 'accordion')]]
];
const GENERIC = [
  S('Page headline', 'What this page is for, in one sentence', 'hero'),
  S('Introduction', 'The context a visitor needs', 'editorial'),
  S('Key points', 'The three or four things to know', 'cards'),
  S('Details', 'The full detail', 'split'),
  S('Proof', 'Evidence that it works', 'stats'),
  S('What people say', 'A testimonial', 'quote'),
  S('Questions', 'Common questions', 'accordion'),
  ...COMMON_CLOSE
];

function fromLibrary(name, purpose) {
  const hay = `${name} ${purpose || ''}`;
  const hit = LIBRARY.find(([re]) => re.test(hay));
  return (hit ? hit[1] : GENERIC).map((s, i) => ({ ...s, priority: i < 4 ? 'essential' : 'recommended', content: '' }));
}

// --------------------------------------------------------------- suggest --
/* Every section a page of this kind could carry. The architect's own model is
   asked first, with the brand, the category, the pages already planned and the
   patterns the renderer can draw; the library answers if it cannot. The answer
   is normalised either way, so a suggestion is always buildable. */
async function suggestSections({ name, purpose = '', existing = [], brand = {}, siteType = '', pages = [] } = {}, { llm, models, keys, onLog = () => {} } = {}) {
  const pageName = clip(name, 80);
  if (!pageName) throw Object.assign(new Error('Name the page first'), { status: 400 });
  const have = new Set(existing.map(x => slug(x)));
  const norm = list => {
    const seen = new Set(have);
    return (Array.isArray(list) ? list : []).map(x => {
      const s = x || {};
      const nm = clip(s.name, 90);
      const pattern = PATTERN_KEYS.includes(String(s.pattern || '').toLowerCase()) ? String(s.pattern).toLowerCase() : guessPattern(`${s.pattern || ''} ${nm} ${s.purpose || ''}`);
      return { name: nm, purpose: clip(s.purpose, 300), pattern, content: clip(s.content, 400),
        priority: ['essential', 'recommended', 'optional'].includes(String(s.priority || '').toLowerCase()) ? String(s.priority).toLowerCase() : 'recommended' };
    }).filter(s => s.name && !seen.has(slug(s.name)) && seen.add(slug(s.name))).slice(0, 18);
  };

  let source = 'library', note = '', sections = [];
  if (llm && models && keys) {
    try {
      const model = models.modelFor('architect'), provider = models.providerFor('architect');
      const ready = await keys.providerReady(provider);
      if (!ready.ok) throw new Error(ready.message);
      const r = await llm.chat({
        model, maxTokens: 3500, effort: 'low', temperature: 0.4, budgetMs: 90000,
        system: 'You are the Site Architect of a web design studio. You plan the sections of web pages: what each section is for and what goes in it. Reply with ONE JSON object and nothing else.',
        user: `Brand: ${clip(brand.name, 80)} (${clip(brand.category, 80) || 'category not given'}), ${clip(brand.url, 120) || 'no website yet'}.
${siteType ? `Site type: ${clip(siteType, 160)}.\n` : ''}Pages already planned: ${pages.map(p => clip(p, 40)).join(', ') || 'none'}.

The client wants to add a page: "${pageName}"${purpose ? ` — ${clip(purpose, 300)}` : ''}.
${existing.length ? `It already has these sections, do not repeat them: ${existing.map(x => clip(x, 50)).join('; ')}.\n` : ''}
List EVERY section such a page could carry to be comprehensive for this brand — typically 8 to 14, in the order they would appear, the essential ones first in priority.
Each section's "pattern" must be exactly one of: ${PATTERN_KEYS.join(', ')}.

{"sections":[{"name":"two to four words","purpose":"what the section is for, one sentence","content":"what goes in it, specific to this brand","pattern":"one of the list","priority":"essential|recommended|optional"}]}`
      });
      const out = llm.parseJSON(r.text);
      sections = norm(out && out.sections);
      if (sections.length >= 3) { source = 'model'; note = `${models.nameOf ? models.nameOf(model) : model}`; }
      else throw new Error('the model returned too few sections');
    } catch (e) {
      onLog(`Section suggestions for "${pageName}" fell back to the library: ${String(e.message).slice(0, 140)}`, 'warn');
      note = `the architect's model was not available (${String(e.message).slice(0, 100)}), so these come from the page-type library`;
      sections = [];
    }
  }
  if (!sections.length) sections = norm(fromLibrary(pageName, purpose));
  return { page: { name: pageName, purpose: clip(purpose, 300) }, sections, source, note };
}

function guessPattern(text) {
  // The same classifier the renderer uses, so a guessed pattern is the one it would draw.
  const sitegen = require('./sitegen');
  const p = sitegen.patternOf({ pattern: text, name: '', key: '', purpose: '' }, 1);
  return PATTERN_KEYS.includes(p) ? p : 'editorial';
}

// ----------------------------------------------------------------- store --
function addPage(runId, { name, purpose = '', primaryAction = '', sections = [] } = {}, existingKeys = []) {
  const nm = clip(name, 80);
  if (!nm) throw Object.assign(new Error('A page needs a name'), { status: 400 });
  const taken = new Set([...existingKeys, ...addDb.forRun(runId).filter(r => !r.section_key).map(r => r.page_key)]);
  let key = `u-${slug(nm, 'page')}`, n = 2;
  while (taken.has(key)) key = `u-${slug(nm, 'page')}-${n++}`;
  addDb.add(runId, key, '', { name: nm, purpose: clip(purpose, 300), primaryAction: clip(primaryAction, 80) });
  picksDb.set(runId, key, '', true);
  const added = (Array.isArray(sections) ? sections : []).map(s => addSection(runId, key, s, []));
  return { key, sections: added.map(s => s.key) };
}

function addSection(runId, pageKey, { name, purpose = '', pattern = '', content = '', priority = 'essential' } = {}, existingKeys = []) {
  const nm = clip(name, 90);
  if (!nm) throw Object.assign(new Error('A section needs a name'), { status: 400 });
  const taken = new Set([...existingKeys, ...addDb.forRun(runId).filter(r => r.page_key === pageKey && r.section_key).map(r => r.section_key)]);
  let key = `u-${slug(nm, 'section')}`, n = 2;
  while (taken.has(key)) key = `u-${slug(nm, 'section')}-${n++}`;
  const pat = PATTERN_KEYS.includes(String(pattern).toLowerCase()) ? String(pattern).toLowerCase() : guessPattern(`${nm} ${purpose}`);
  addDb.add(runId, pageKey, key, { name: nm, purpose: clip(purpose, 300), pattern: pat, content: clip(content, 600),
    priority: ['essential', 'recommended', 'optional'].includes(priority) ? priority : 'essential' });
  picksDb.set(runId, pageKey, key, true);
  return { key };
}

function remove(runId, pageKey, sectionKey = '') {
  const rows = addDb.forRun(runId).filter(r => r.page_key === pageKey && (!sectionKey || r.section_key === sectionKey));
  if (!rows.length) return false;
  addDb.remove(runId, pageKey, sectionKey);
  // Its ticks go with it, so a later page of the same name starts clean.
  for (const r of rows) picksDb.set(runId, r.page_key, r.section_key, false);
  return true;
}

// ----------------------------------------------------------------- merge --
/* The architecture with the user's additions in it. Never mutates the input
   (it is the stored architect result). A user page joins the navigation; a
   user section goes after the page's existing sections in the order it was
   added. A section whose page no longer exists is left out, not crashed on. */
function merge(arch, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!arch && !list.length) return arch || null;
  const a = JSON.parse(JSON.stringify(arch || { pages: [], navigation: { primary: [], secondary: [], footer_groups: [] }, flows: [] }));
  a.pages = Array.isArray(a.pages) ? a.pages : [];
  a.navigation = a.navigation || {};
  a.navigation.primary = Array.isArray(a.navigation.primary) ? a.navigation.primary : [];
  a.navigation.footer_groups = Array.isArray(a.navigation.footer_groups) ? a.navigation.footer_groups : [];

  for (const r of list.filter(x => !x.section_key)) {
    if (a.pages.some(p => p.key === r.page_key)) continue;
    const d = r.data || {};
    a.pages.push({ key: r.page_key, name: d.name || r.page_key, url: '(new)', status: 'new', claimed_status: 'new',
      source: 'user', intent: d.purpose || '', primary_action: d.primaryAction || '', sections: [] });
    if (a.navigation.primary.length < 7) a.navigation.primary.push({ label: clip(d.name, 40), page_key: r.page_key });
    else {
      let more = a.navigation.footer_groups.find(g => g.group === 'More');
      if (!more) { more = { group: 'More', links: [] }; a.navigation.footer_groups.push(more); }
      more.links.push({ label: clip(d.name, 40), page_key: r.page_key });
    }
  }
  for (const r of list.filter(x => x.section_key)) {
    const page = a.pages.find(p => p.key === r.page_key);
    if (!page) continue;
    page.sections = Array.isArray(page.sections) ? page.sections : [];
    if (page.sections.some(s => s.key === r.section_key)) continue;
    const d = r.data || {};
    const order = page.sections.reduce((m, s) => Math.max(m, +s.order || 0), 0) + 1;
    page.sections.push({ key: r.section_key, name: d.name || r.section_key, purpose: d.purpose || '', content: d.content || '',
      pattern: d.pattern || '', priority: d.priority || 'essential', order, present_today: false, source: 'user',
      components: [], links_to: [], alternatives: [] });
  }
  return a;
}

const mergedFor = (runId, arch) => merge(arch, addDb.forRun(runId));

module.exports = { merge, mergedFor, suggestSections, fromLibrary, addPage, addSection, remove, PATTERNS, PATTERN_KEYS };
