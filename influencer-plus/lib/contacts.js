// CONTACT DETAILS — how to get in touch with each creator, from what they
// publish themselves, each value with the place it was found:
//
//   1. their own text: Instagram/TikTok bio, YouTube channel description,
//      Facebook page fields (e-mail, phone, website), and "for collabs mail …"
//      lines in recent captions — e-mails (incl. "name [at] gmail [dot] com"),
//      phone / WhatsApp numbers, "managed by @agency" style manager handles;
//   2. the links they publish (website, link-in-bio pages): read by our Scrapy
//      contact crawler (probe/contacts.py) — robots.txt obeyed, challenges
//      skipped and reported (Linktree, for one, forbids all crawlers).
// Nothing is guessed: no pattern-generated addresses, no paid data brokers.
const path = require('path');
const probe = require('./probe');
const db = require('../db');

const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,120}\.[A-Za-z]{2,12}/g;
const OBF = /([A-Za-z0-9._%+-]{2,64})\s*[[({]\s*(?:at|@)\s*[\])}]\s*([A-Za-z0-9-]{2,60})\s*[[({]\s*(?:dot|\.)\s*[\])}]\s*([A-Za-z]{2,12})/gi;
const JUNK = /(example\.|sentry|wixpress|@2x|\.(png|jpe?g|gif|webp|svg)$|noreply|no-reply|donotreply|yourname|domain\.com)/i;
const PHONE_INTL = /(?<![\w+])\+\d[\d \-().]{8,17}\d/g;
const PHONE_LABELLED = /(?:call|ph(?:one)?|mob(?:ile)?|contact|whats\s?app|wa|📞|☎️?|📱)\s*[:\-–]?\s*(\+?\d[\d \-]{8,15}\d)/gi;
const WA_LINK = /(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{8,15})/gi;
const MANAGER = /(?:managed by|management|mgmt|represented by|talent(?: manager)?|agency|for (?:collab(?:oration)?s?|business|brand deals|paid partnerships?|promotions?|enquiries|inquiries)[^@\n]{0,30}?(?:dm|contact|reach(?: out)?|mail|email|write)?(?: to| at)?)\s*[:\-–]?\s*@([A-Za-z0-9_.]{2,30})/gi;
const URL_RE = /https?:\/\/[^\s<>"')]+/gi;
const SOCIAL = /(instagram|tiktok|youtube|youtu\.be|facebook|fb\.com|twitter|x\.com|threads\.net|snapchat|pinterest|t\.me)\./i;
const SHOP = /(amazon\.|amzn\.|flipkart|myntra|meesho|nykaa|ajio|apps\.apple|play\.google|spotify)/i;

const digits = p => { const d = String(p).replace(/[^\d+]/g, ''); return d.replace(/^\+/, '').length >= 10 && d.replace(/^\+/, '').length <= 15 ? d : null; };

function fromText(text, source, out) {
  const t = String(text || '');
  if (!t.trim()) return out;
  const add = (k, v, extra = {}) => { if (v && !out[k].some(x => x.value === v)) out[k].push({ value: v, source, ...extra }); };
  for (const e of [...(t.match(EMAIL) || []), ...[...t.matchAll(OBF)].map(m => `${m[1]}@${m[2]}.${m[3]}`)]) { const v = e.toLowerCase().replace(/\.$/, ''); if (!JUNK.test(v)) add('emails', v); }
  for (const m of t.matchAll(WA_LINK)) add('whatsapp', `+${m[1].replace(/^\+/, '')}`);
  for (const m of t.matchAll(PHONE_LABELLED)) { const d = digits(m[1]); if (d) add(/whats|wa/i.test(m[0]) ? 'whatsapp' : 'phones', d); }
  for (const p of t.match(PHONE_INTL) || []) { const d = digits(p); if (d && !out.whatsapp.some(x => x.value === d)) add('phones', d); }
  for (const m of t.matchAll(MANAGER)) add('managers', `@${m[1].replace(/\.$/, '')}`, { context: m[0].slice(0, 80) });
  for (const u of t.match(URL_RE) || []) if (!SOCIAL.test(u) && !SHOP.test(u)) add('links', u.replace(/[.,]$/, ''));
  return out;
}
const empty = () => ({ emails: [], phones: [], whatsapp: [], managers: [], links: [], websites: [], forms: [], blocked: [] });

/* Everything a stored profile says about itself. */
function fromProfile(p) {
  const out = empty();
  const label = { instagram: 'Instagram bio', tiktok: 'TikTok bio', youtube: 'YouTube channel description', facebook: 'Facebook page' }[p.platform] || 'bio';
  fromText(p.bio, label, out);
  if (p.email) fromText(p.email, 'Facebook page contact', out);
  if (p.phone) fromText(`phone: ${p.phone}`, 'Facebook page contact', out);
  for (const l of [p.external_url, ...(p.links || [])].filter(Boolean)) if (!SOCIAL.test(l) && !SHOP.test(l) && !out.links.some(x => x.value === l)) out.links.push({ value: l, source: `${label} link` });
  // recent captions: only e-mail / WhatsApp lines ("for collabs mail …")
  for (const post of (p.posts || []).slice(0, 12)) if (/@\S+\.\w|wa\.me|whatsapp|\[at\]/i.test(post.caption || '')) { const tmp = empty(); fromText(post.caption, 'a recent post', tmp); for (const k of ['emails', 'whatsapp']) for (const x of tmp[k]) if (!out[k].some(y => y.value === x.value)) out[k].push(x); }
  return out;
}

function merge(a, crawl) {
  if (!crawl) return a;
  const out = { ...a };
  for (const k of ['emails', 'phones', 'whatsapp']) for (const x of crawl[k] || []) if (!out[k].some(y => y.value === x.value)) out[k] = [...out[k], { value: x.value, source: x.source }];
  out.websites = [...new Set([...(a.websites || []), ...(crawl.websites || [])])].slice(0, 5);
  out.forms = [...new Set([...(a.forms || []), ...(crawl.forms || [])])].slice(0, 3);
  out.blocked = (crawl.blocked || []).slice(0, 3);
  return out;
}

// Business-looking addresses first (collab@, business@, mgmt@, agency domains).
const rankEmail = e => (/collab|business|brand|work|partner|mgmt|manage|booking|press|pr@|media|enquir|inquir|team|hello|contact/.test(e) ? 0 : 1) + (/gmail|yahoo|hotmail|outlook|icloud|rediff/.test(e) ? 0.5 : 0);
function best(c) {
  if (!c) return {};
  c = { emails: [], phones: [], whatsapp: [], managers: [], websites: [], forms: [], links: [], ...c };
  const e = [...(c.emails || [])].sort((x, y) => rankEmail(x.value) - rankEmail(y.value))[0];
  return { email: e ? e.value : null, phone: (c.phones[0] || {}).value || null, whatsapp: (c.whatsapp[0] || {}).value || null, manager: (c.managers[0] || {}).value || null,
    website: c.websites[0] || ((c.links || [])[0] || {}).value || null, form: c.forms[0] || null };
}
function line(c) {
  const b = best(c);
  return [b.email, b.phone && `☎ ${b.phone}`, b.whatsapp && `WhatsApp ${b.whatsapp}`, b.manager && `manager ${b.manager}`, !b.email && b.form && `form ${b.form}`, !b.email && !b.phone && !b.whatsapp && b.website].filter(Boolean).join(' · ');
}
const has = c => !!(c && ((c.emails || []).length || (c.phones || []).length || (c.whatsapp || []).length || (c.managers || []).length));

/* Contacts for many creators: their own text first, then one crawler pass over
   every published link (personal sites, link-in-bio pages). */
async function collect(profiles, { dir, cancel, say = () => {}, crawl = true } = {}) {
  const res = new Map();
  for (const p of profiles) res.set(p.id, fromProfile(p));
  const jobs = [];
  for (const p of profiles) {
    const c = res.get(p.id);
    const urls = [...new Set(c.links.map(l => l.value))].filter(u => /^https?:\/\//.test(u)).slice(0, 4);
    if (urls.length) jobs.push({ id: p.id, urls });
  }
  if (crawl && jobs.length && !(cancel && cancel.cancelled)) {
    say(`Contacts: reading ${jobs.length} creators' websites and link-in-bio pages`);
    const fs = require('fs');
    fs.mkdirSync(dir, { recursive: true });
    const inp = path.join(dir, `contact-jobs-${Date.now()}.json`), out = inp.replace('jobs', 'out');
    fs.writeFileSync(inp, JSON.stringify(jobs));
    const timeout = Math.min(900, 90 + jobs.length);
    await probe.run('contacts.py', ['--jobs', inp, '--out', out, '--timeout', String(timeout)], { timeoutMs: (timeout + 60) * 1000, cancel });
    const got = probe.readJSON(out, {});
    for (const [id, c] of Object.entries(got)) res.set(id, merge(res.get(id), c));
  }
  const now = new Date().toISOString();
  for (const c of res.values()) c.checked_at = now;
  const n = [...res.values()].filter(has).length;
  say(`Contacts found for ${n} of ${profiles.length} creators (e-mail ${[...res.values()].filter(c => c.emails.length).length}, phone/WhatsApp ${[...res.values()].filter(c => c.phones.length || c.whatsapp.length).length}, manager ${[...res.values()].filter(c => c.managers.length).length})`);
  return res;
}

module.exports = { collect, fromProfile, fromText, merge, best, line, has };
