// Spelling and grammar evidence — from real references, before any model sees it.
//
// Four independent sources, so a flag is never one tool's opinion:
//   1. LanguageTool (api.languagetool.org) — a rule-based grammar and spelling
//      checker with ~5,000 English rules (agreement, confused words, tense,
//      articles, punctuation, style) and Morfologik dictionaries per variant.
//   2. Webster's Second New International Dictionary word list, which ships
//      with macOS at /usr/share/dict/web2 (235,976 headwords), with inflection
//      handling so "enquiries" is found via "enquiry".
//   3. Datamuse (api.datamuse.com) — a large modern lexicon with word
//      frequencies; also used as the thesaurus for suggestions.
//   4. Merriam-Webster Collegiate API, when a key is configured in Settings —
//      the actual Webster dictionary, with its own spelling suggestions.
// Oxford's and Cambridge's dictionaries have no open API; the agents are told
// to apply Oxford/Wren & Martin conventions in their judgement, and the report
// says which reference verified each word.
const fs = require('fs');
const { request, getJSON } = require('./net');
const { mapLimit } = require('./pool');
const config = require('./config');
const cancel = require('./cancel');

// ---------------------------------------------------------------- dictionary --
let DICT = null;
function dict() {
  if (DICT) return DICT;
  DICT = new Set();
  for (const f of ['/usr/share/dict/words', '/usr/share/dict/web2a', '/usr/share/dict/propernames']) {
    try { for (const w of fs.readFileSync(f, 'utf8').split('\n')) if (w) DICT.add(w.toLowerCase()); } catch { /* not on this OS */ }
  }
  // Web2 is a 1934 dictionary. It has "aeroplane" and not "website", so the
  // vocabulary of the web itself has to be added or every page would light up.
  MODERN.split(/\s+/).forEach(w => w && DICT.add(w));
  return DICT;
}
const MODERN = `website websites webpage webpages online offline email emails e-mail app apps login logout signup sign-up homepage
  smartphone smartphones blog blogs blogger vlog ecommerce e-commerce checkout wishlist faq faqs internet intranet download downloads
  upload uploads username password passwords cookie cookies browser browsers dashboard dashboards analytics chatbot chatbots
  inbox newsletter newsletters subscribe unsubscribe hashtag hashtags influencer influencers podcast podcasts livestream
  startup startups fintech edtech healthtech saas b2b b2c d2c omnichannel multichannel onboarding offboarding workflow workflows
  cybersecurity software hardware firmware wifi bluetooth gps ai ml api apis seo sem ppc cta ctas ux ui cms crm erp kpi kpis roi
  roas cpc cpm ctr gdpr url urls pdf pdfs html css javascript json xml metadata dataset datasets database databases
  realtime real-time customisable customizable personalised personalized optimise optimize optimised optimized optimisation optimization
  monetise monetize monetisation monetization digitise digitize digitisation digitization prioritise prioritize
  scalable scalability interoperability cloud multicloud devops fullstack full-stack frontend backend front-end back-end
  telecom telecast broadcaster broadcasters ott vernacular hyperlocal crore crores lakh lakhs rupee rupees inr gst pan aadhaar upi
  paytm whatsapp youtube instagram facebook linkedin twitter tiktok google microsoft amazon flipkart netflix spotify
  covid webinar webinars skillset mindset upskill upskilling reskill reskilling onsite offsite hybrid remote
  selfie selfies emoji emojis gif gifs meme memes screenshot screenshots touchscreen wearable wearables`;

// Strip common inflections so a word is judged on its base form.
function inDict(w) {
  const D = dict(), x = w.toLowerCase().replace(/[’']/g, "'");
  if (D.has(x)) return true;
  const base = x.replace(/'s$/, '');
  if (D.has(base)) return true;
  const tries = [];
  if (/ies$/.test(base)) tries.push(base.slice(0, -3) + 'y');
  if (/es$/.test(base)) tries.push(base.slice(0, -2));
  if (/s$/.test(base)) tries.push(base.slice(0, -1));
  if (/ied$/.test(base)) tries.push(base.slice(0, -3) + 'y');
  if (/ed$/.test(base)) { tries.push(base.slice(0, -2), base.slice(0, -1)); if (/(.)\1ed$/.test(base)) tries.push(base.slice(0, -3)); }
  if (/ing$/.test(base)) { tries.push(base.slice(0, -3), base.slice(0, -3) + 'e'); if (/(.)\1ing$/.test(base)) tries.push(base.slice(0, -4)); }
  if (/ly$/.test(base)) { tries.push(base.slice(0, -2)); if (/ily$/.test(base)) tries.push(base.slice(0, -3) + 'y'); }
  if (/(er|est)$/.test(base)) tries.push(base.replace(/(er|est)$/, ''), base.replace(/(er|est)$/, 'e'), base.replace(/i(er|est)$/, 'y'));
  if (/ness$/.test(base)) tries.push(base.slice(0, -4), base.slice(0, -5) + 'y');
  if (/ment$/.test(base)) tries.push(base.slice(0, -4));
  if (/(ise|ize|ised|ized|ising|izing|isation|ization)$/.test(base)) tries.push(base.replace(/is(e|ed|ing|ation)$/, 'iz$1'), base.replace(/iz(e|ed|ing|ation)$/, 'is$1'));
  if (/^(un|re|pre|non|over|under|co|multi|sub|inter|anti|mis|dis|self)-?/.test(base)) tries.push(base.replace(/^(un|re|pre|non|over|under|co|multi|sub|inter|anti|mis|dis|self)-?/, ''));
  if (base.includes('-')) return base.split('-').every(p => !p || D.has(p) || inDict(p));
  return tries.some(t => t.length > 2 && D.has(t));
}

// --------------------------------------------------------------- language --
/* Which English the site is written in. An explicit audit option wins; then a
   regional lang attribute (en-GB, en-IN …); then a national domain. When the
   page only says lang="en" on a .com, the site's OWN spelling decides — an
   Indian or British site writing "optimise" and "colour" is not misspelling
   American English, and checking it as en-US would flag every such word. */
function variantFor(lang, host, override, consistency) {
  if (override && override !== 'auto') return { variant: override === 'en-IN' ? 'en-GB' : override, reason: `the audit setting (${override})` };
  const l = String(lang || '').toLowerCase();
  if (/en-(gb|in|ie|za|nz|sg)/.test(l)) return { variant: 'en-GB', reason: `the page's lang="${lang}"` };
  if (/en-au/.test(l)) return { variant: 'en-AU', reason: `the page's lang="${lang}"` };
  if (/en-ca/.test(l)) return { variant: 'en-CA', reason: `the page's lang="${lang}"` };
  if (/en-us/.test(l)) return { variant: 'en-US', reason: `the page's lang="${lang}"` };
  if (/\.(in|uk|ie|sg|za|nz)$/.test(host || '')) return { variant: 'en-GB', reason: `the .${host.split('.').pop()} domain` };
  if (/\.au$/.test(host || '')) return { variant: 'en-AU', reason: 'the .au domain' };
  const c = consistency || {};
  const uk = (c.britishForms || 0) + (c.iseForms || 0), us = (c.americanForms || 0) + (c.izeForms || 0);
  if (uk > us) return { variant: 'en-GB', reason: `the site's own spelling (${uk} British vs ${us} American forms; lang="${lang || 'none'}" names no region)` };
  return { variant: 'en-US', reason: `the site's own spelling (${us} American vs ${uk} British forms; lang="${lang || 'none'}" names no region)` };
}

// British/American pairs — mixing them on one site reads as careless even when
// every individual word is "correct".
const PAIRS = [
  ['colour', 'color'], ['favourite', 'favorite'], ['behaviour', 'behavior'], ['honour', 'honor'], ['labour', 'labor'],
  ['centre', 'center'], ['metre', 'meter'], ['theatre', 'theater'], ['fibre', 'fiber'], ['catalogue', 'catalog'],
  ['programme', 'program'], ['analyse', 'analyze'], ['organisation', 'organization'], ['organise', 'organize'],
  ['optimise', 'optimize'], ['customise', 'customize'], ['realise', 'realize'], ['recognise', 'recognize'],
  ['specialise', 'specialize'], ['personalise', 'personalize'], ['licence', 'license'], ['defence', 'defense'],
  ['travelling', 'traveling'], ['cancelled', 'canceled'], ['jewellery', 'jewelry'], ['grey', 'gray'], ['enquiry', 'inquiry'],
  ['cheque', 'check'], ['tyre', 'tire'], ['aluminium', 'aluminum'], ['modelling', 'modeling'], ['fulfil', 'fulfill'], ['judgement', 'judgment']
];
function variantConsistency(allText) {
  const lower = allText.toLowerCase();
  const count = w => (lower.match(new RegExp(`\\b${w}\\w{0,4}\\b`, 'g')) || []).length;
  const mixed = [];
  let uk = 0, us = 0;
  for (const [b, a] of PAIRS) {
    const cb = count(b), ca = count(a);
    uk += cb; us += ca;
    if (cb && ca) mixed.push({ british: b, american: a, britishCount: cb, americanCount: ca });
  }
  const ise = (lower.match(/\b\w{3,}(ise|ised|ising|isation)\b/g) || []).filter(w => !/(advise|wise|rise|exercise|surprise|franchise|premise|expertise|merchandise|promise|comprise|enterprise|otherwise|revise|devise|televise|supervise|compromise|precise|concise|noise|praise|raise|cruise|disguise|arise|despise|improvise)/.test(w)).length;
  const ize = (lower.match(/\b\w{3,}(ize|ized|izing|ization)\b/g) || []).filter(w => !/(size|prize|seize|capsize)/.test(w)).length;
  return { mixed, britishForms: uk, americanForms: us, iseForms: ise, izeForms: ize };
}

// ------------------------------------------------------------ LanguageTool --
/* The free LanguageTool API allows 20 requests and 75 KB of text per minute
   per IP, 20 KB per request. The pacer keeps a sliding one-minute window of
   what has been sent and waits rather than collecting 429s. A Premium username
   + key in Settings lifts the limits and uses the same code path. */
const sent = [];
async function pace(bytes, premium) {
  if (premium) return;
  for (;;) {
    cancel.throwIfCancelled('grammar checking');
    const now = Date.now();
    while (sent.length && now - sent[0].t > 61000) sent.shift();
    const used = sent.reduce((a, s) => a + s.b, 0);
    if (sent.length < 18 && used + bytes < 70000) { sent.push({ t: now, b: bytes }); return; }
    await new Promise(r => setTimeout(r, 1500));
  }
}

async function languageTool(text, variant) {
  const user = config.get('languagetool_user'), key = config.get('languagetool_key');
  const premium = !!(user && key);
  const base = config.get('languagetool_url') || (premium ? 'https://api.languagetoolplus.com/v2/check' : 'https://api.languagetool.org/v2/check');
  await pace(Buffer.byteLength(text), premium);
  const body = new URLSearchParams({ text, language: variant, enabledOnly: 'false', level: 'picky' });
  if (premium) { body.set('username', user); body.set('apiKey', key); }
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await request(base, { method: 'POST', body, as: 'json', timeout: 60000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } });
    if (r.status === 200 && r.json) return r.json.matches || [];
    if (r.status === 429 || r.status >= 500) { await new Promise(res => setTimeout(res, 20000 * (attempt + 1))); continue; }
    throw new Error(`LanguageTool HTTP ${r.status}: ${(r.body || '').slice(0, 160)}`);
  }
  throw new Error('LanguageTool: rate-limited after 3 attempts');
}

/* blocks: [{ t, pages:[url], where, tag, source }] — already de-duplicated
   across the site, so the header and footer are checked once, not thirty times. */
async function checkBlocks(blocks, variant, { maxBytes = 400000, onProgress = () => {} } = {}) {
  const batches = [];
  let cur = [], size = 0, total = 0;
  for (const b of blocks) {
    const len = Buffer.byteLength(b.t) + 2;
    if (total + len > maxBytes) break;
    if (size + len > 18000 && cur.length) { batches.push(cur); cur = []; size = 0; }
    cur.push(b); size += len; total += len;
  }
  if (cur.length) batches.push(cur);
  const matches = [];
  let done = 0;
  for (const batch of batches) {
    const starts = []; let text = '';
    for (const b of batch) { starts.push(text.length); text += b.t + '\n\n'; }
    const res = await languageTool(text, variant);
    for (const m of res) {
      let bi = 0; while (bi + 1 < starts.length && starts[bi + 1] <= m.offset) bi++;
      const b = batch[bi], rel = m.offset - starts[bi];
      const bad = text.substr(m.offset, m.length);
      matches.push({
        text: bad, message: m.message, short: m.shortMessage || '', rule: m.rule.id, category: m.rule.category.id,
        issueType: m.rule.issueType, replacements: (m.replacements || []).slice(0, 4).map(r => r.value),
        sentence: (m.sentence || '').slice(0, 300), block: b.t.slice(Math.max(0, rel - 80), rel + m.length + 80),
        pages: b.pages, where: b.where, tag: b.tag, source: b.source || 'page'
      });
    }
    onProgress(++done, batches.length);
  }
  return { matches, checkedBytes: total, truncated: total < blocks.reduce((a, b) => a + Buffer.byteLength(b.t) + 2, 0) };
}

// ----------------------------------------------------------- online lexicon --
async function datamuse(word) {
  const r = await getJSON(`https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&max=6&md=f`, { timeout: 12000 });
  const list = Array.isArray(r.json) ? r.json : [];
  const freq = x => Number(((x.tags || []).find(t => t.startsWith('f:')) || 'f:0').slice(2));
  const exact = list.find(x => x.word.toLowerCase() === word.toLowerCase());
  return { known: !!exact, freq: exact ? freq(exact) : 0, suggestions: list.filter(x => x !== exact).slice(0, 4).map(x => x.word) };
}
async function merriamWebster(word) {
  const key = config.get('mw_key');
  if (!key) return null;
  const r = await getJSON(`https://www.dictionaryapi.com/api/v3/references/collegiate/json/${encodeURIComponent(word.toLowerCase())}?key=${encodeURIComponent(key)}`, { timeout: 12000 });
  if (!Array.isArray(r.json)) return null;
  if (!r.json.length) return { known: false, suggestions: [] };
  if (typeof r.json[0] === 'string') return { known: false, suggestions: r.json.slice(0, 5) };   // MW returns suggestions as bare strings
  return { known: true, suggestions: [] };
}
// Synonyms for a word LanguageTool flags as weak or wordy: Merriam-Webster's
// Thesaurus when its key is set, Datamuse otherwise.
async function thesaurus(word) {
  const key = config.get('mw_thesaurus_key');
  if (key) {
    const r = await getJSON(`https://www.dictionaryapi.com/api/v3/references/thesaurus/json/${encodeURIComponent(word.toLowerCase())}?key=${encodeURIComponent(key)}`, { timeout: 12000 }).catch(() => ({}));
    const hit = Array.isArray(r.json) && r.json.find(x => x && typeof x === 'object' && x.meta && (x.meta.id || '').split(':')[0].toLowerCase() === word.toLowerCase());
    const syns = hit ? [...new Set((hit.meta.syns || []).flat())].slice(0, 6) : [];
    if (syns.length) return { source: 'Merriam-Webster Thesaurus', words: syns };
  }
  const r = await getJSON(`https://api.datamuse.com/words?rel_syn=${encodeURIComponent(word)}&max=6`, { timeout: 10000 });
  return { source: 'Datamuse', words: Array.isArray(r.json) ? r.json.map(x => x.word) : [] };
}

// --------------------------------------------------------------- spelling --
const TOKEN = /[A-Za-z][A-Za-z’'-]*[A-Za-z]/g;

/* Candidate misspellings from the site's own text, before any model looks.
   Skipped as not-a-spelling-question: ALLCAPS acronyms, CamelCase product names,
   anything with digits, the brand and competitor names, and words the site
   itself uses consistently 4+ times (a house term, not a typo). Capitalised
   words mid-sentence are kept but marked as likely proper nouns. */
function spellingCandidates(blocks, protectedNames = []) {
  const protect = new Set(protectedNames.flatMap(n => String(n || '').toLowerCase().split(/[^a-z0-9]+/)).filter(x => x.length > 1));
  const counts = new Map();
  for (const b of blocks) {
    if (/^(https?:|www\.)/.test(b.t)) continue;
    const words = b.t.replace(/\S+@\S+|https?:\/\/\S+|www\.\S+/g, ' ').match(TOKEN) || [];
    words.forEach((w, i) => {
      if (w.length < 3 || /[A-Z]{2,}/.test(w) || /[a-z][A-Z]/.test(w)) return;
      const lw = w.toLowerCase().replace(/[’']s$/, '');
      if (protect.has(lw)) return;
      let e = counts.get(lw);
      if (!e) { e = { word: w, lower: lw, n: 0, capitalOnly: true, pages: new Set(), contexts: [] }; counts.set(lw, e); }
      e.n++;
      if (w[0] === w[0].toLowerCase()) e.capitalOnly = false;
      b.pages.forEach(p => e.pages.add(p));
      if (e.contexts.length < 2) { const k = b.t.indexOf(w); e.contexts.push({ text: b.t.slice(Math.max(0, k - 70), k + w.length + 70), where: b.where, source: b.source || 'page' }); }
    });
  }
  const out = [];
  for (const e of counts.values()) {
    if (inDict(e.lower)) continue;
    if (e.n >= 4 && e.pages.size >= 2) continue;       // consistent house term
    out.push({ word: e.word, occurrences: e.n, properNounLikely: e.capitalOnly, pages: [...e.pages].slice(0, 6), contexts: e.contexts });
  }
  return out;
}

async function verifyWords(cands, limit = 250) {
  const list = cands.slice(0, limit);
  await mapLimit(list, 5, async c => {
    try {
      const [dm, mw] = await Promise.all([datamuse(c.word).catch(() => null), merriamWebster(c.word).catch(() => null)]);
      c.datamuse = dm; c.merriamWebster = mw;
      c.verifiedBy = [dm && dm.known ? 'Datamuse' : null, mw && mw.known ? 'Merriam-Webster' : null].filter(Boolean);
      c.suggestions = [...new Set([...(mw && mw.suggestions || []), ...(dm && dm.suggestions || [])])].slice(0, 5);
    } catch { /* leave unverified */ }
  });
  return list;
}

module.exports = { inDict, variantFor, variantConsistency, checkBlocks, spellingCandidates, verifyWords, thesaurus, dict };
