// Automatic company-page discovery.
//
// The user never fills this section. As soon as a company, a URL or a competitor
// list is entered, this module finds the official pages for every entity and the
// form fills itself.
//
// For HireAI the prize is the LINKEDIN COMPANY URL: it is what turns the Talent
// Churner's competitor-bench search from a fuzzy name match into an exact
// `currentCompanies` filter. The careers page and the employer-review pages
// matter almost as much — they are the primary source for the Background
// Research agent.
//
// Strategy, cheapest and fastest first:
//   1. Fetch the entity's homepage directly (plain HTTPS, no token, ~1s) and
//      harvest the social links brands almost always put in their header/footer.
//   2. If no site is known, resolve one — via Apify search when a token exists,
//      otherwise via DataForSEO SERP.
//   3. If step 1 found little, search the open web for the official profiles and
//      harvest links out of the results.
//
// Everything degrades gracefully: with no credentials at all, step 1 still works
// whenever a URL is known.
const https = require('https');
const http = require('http');
const { getSetting } = require('../db');
const net = require('./net');

// Keep-alive for the discovery fetches too — several pages per entity, several
// entities per mandate.
const keepAliveHttps = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8 });

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';

// ---- plain HTTP GET with redirect following ---------------------------------
function httpGet(url, redirects = 4) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`); } catch { return resolve(''); }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      hostname: u.hostname, path: u.pathname + u.search, port: u.port || undefined, method: 'GET',
      timeout: 15000, agent: u.protocol === 'https:' ? keepAliveHttps : undefined,
      headers: {
        // A normal desktop UA — many sites serve a stripped page to unknown agents.
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml'
      }
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        const next = res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, u).href;
        return resolve(httpGet(next, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return resolve(''); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', d => { data += d; if (data.length > 1.5e6) { req.destroy(); resolve(data); } });
      res.on('end', () => resolve(data));
    });
    req.on('error', () => resolve(''));
    req.on('timeout', () => { req.destroy(); resolve(''); });
    req.end();
  });
}

// ---- social link extraction --------------------------------------------------
// Per platform: the URL matcher and how to turn a match into a stored handle.
// Share/intent/login endpoints are excluded so we never capture a share button.
const PLATFORMS = [
  { key: 'instagram', re: /https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_.]+)/gi,
    bad: /^(p|reel|reels|stories|explore|accounts|about|developer|directory)$/i },
  { key: 'facebook',  re: /https?:\/\/(?:www\.|m\.|web\.)?facebook\.com\/((?:pages\/)?[A-Za-z0-9_.\-]+)/gi,
    bad: /^(sharer|share|dialog|plugins|tr|login|help|policies|privacy|profile\.php|groups|events|watch|marketplace)$/i },
  { key: 'youtube',   re: /https?:\/\/(?:www\.|m\.)?youtube\.com\/((?:@|c\/|channel\/|user\/)[A-Za-z0-9_.\-]+)/gi },
  { key: 'linkedin',  re: /https?:\/\/(?:[a-z]{2}\.)?(?:www\.)?linkedin\.com\/(company\/[A-Za-z0-9_.\-]+)/gi },
  { key: 'x',         re: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([A-Za-z0-9_]+)/gi,
    bad: /^(intent|share|home|hashtag|i|search|privacy|tos|settings)$/i },
  { key: 'tiktok',    re: /https?:\/\/(?:www\.)?tiktok\.com\/(@[A-Za-z0-9_.]+)/gi },
  { key: 'pinterest', re: /https?:\/\/(?:[a-z]{2}\.)?(?:www\.)?pinterest\.[a-z.]+\/([A-Za-z0-9_\-]+)/gi,
    bad: /^(pin|pin-builder|search|categories|today|ideas)$/i },
  { key: 'threads',   re: /https?:\/\/(?:www\.)?threads\.(?:net|com)\/(@[A-Za-z0-9_.]+)/gi },
  { key: 'snapchat',  re: /https?:\/\/(?:www\.)?snapchat\.com\/add\/([A-Za-z0-9_.\-]+)/gi },
  { key: 'telegram',  re: /https?:\/\/(?:www\.)?t\.me\/([A-Za-z0-9_]+)/gi, bad: /^(share|joinchat)$/i },
  { key: 'reddit',    re: /https?:\/\/(?:www\.)?reddit\.com\/(r\/[A-Za-z0-9_]+)/gi },
  // Employer-review surfaces — the Background Research agent's primary source
  // for what this company is actually like to work at.
  { key: 'glassdoor',   re: /https?:\/\/(?:[a-z.]+\.)?glassdoor\.[a-z.]+\/(?:Overview|Reviews)\/([A-Za-z0-9_.\-]+)/gi },
  { key: 'ambitionbox', re: /https?:\/\/(?:www\.)?ambitionbox\.com\/(?:overview|reviews)\/([A-Za-z0-9_.\-]+)/gi }
];

// Harvest handles out of any HTML/Markdown blob. Returns { platform: handle }.
// The most-repeated candidate per platform wins — a brand links its own profile
// far more often than it links anyone else's.
function extractHandles(html) {
  const tally = {};
  for (const p of PLATFORMS) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(html)) !== null) {
      let h = (m[1] || '').replace(/[).,"'\]]+$/, '').trim();
      if (!h || h.length < 2) continue;
      const leaf = h.replace(/^@/, '').split('/').pop();
      if (p.bad && p.bad.test(leaf)) continue;
      if (/\.(png|jpe?g|svg|gif|webp|css|js)$/i.test(h)) continue;
      (tally[p.key] ||= {})[h] = (tally[p.key][h] || 0) + 1;
    }
  }
  const out = {};
  for (const [k, counts] of Object.entries(tally)) {
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (best) out[k] = best[0];
  }
  return out;
}

// ---- name matching -----------------------------------------------------------
// Handles harvested from a search are only *candidates* — a `site:instagram.com`
// query returns any profile that mentions the brand, not necessarily the brand's
// own. A wrong handle is worse than a missing one, because downstream agents
// treat these as verified accounts. So a searched handle is accepted only if it
// actually carries a distinctive token of the entity's name.
const STOPWORDS = new Set([
  'the', 'and', 'ltd', 'limited', 'inc', 'llc', 'plc', 'co', 'company', 'corp', 'group', 'brand',
  'official', 'india', 'indian', 'usa', 'uk', 'global', 'world', 'online', 'store', 'shop',
  'coffee', 'tea', 'foods', 'food', 'beverages', 'products', 'solutions', 'services', 'technologies'
]);
// Fold diacritics first, so "Nescafé" and "nescafe" are the same word.
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const norm = s => fold(s).replace(/[^a-z0-9]/g, '');
const tokens = s => fold(s).split(/[^a-z0-9]+/).filter(Boolean);

// The tokens that actually identify this entity (category words stripped).
function distinctiveTokens(name) {
  const toks = tokens(name);
  const kept = toks.filter(t => t.length >= 3 && !STOPWORDS.has(t));
  // If stripping left nothing (e.g. "The Coffee Co"), fall back to all tokens.
  return (kept.length ? kept : toks.filter(t => t.length >= 3));
}

function looksLikeEntity(handle, name) {
  const bare = handle.replace(/^(company\/|channel\/|c\/|user\/|@|pages\/)/i, '');
  const h = norm(bare);
  if (!h) return false;
  // Opaque platform IDs (e.g. youtube channel/UCxxxx) carry no name signal, so
  // they can never be validated from a search result — only from the brand's
  // own site, which is handled separately.
  if (/^uc[a-z0-9_-]{20,}$/i.test(h)) return false;
  const toks = distinctiveTokens(name);
  if (!toks.length) return false;
  const n = norm(name);
  if (!(toks.some(t => h.includes(t)) || (h.length >= 4 && n.includes(h)))) return false;

  // A separated handle (bru-coffee-and-gelato) exposes its own tokens. If any of
  // them is a distinctive word absent from the entity's name, this is a
  // different organisation that merely shares a word — reject it.
  const parts = tokens(bare);
  if (parts.length >= 2) {
    const nameToks = new Set(tokens(name));
    const foreign = parts.filter(pt => pt.length >= 4 && !STOPWORDS.has(pt) && !nameToks.has(pt) && !n.includes(pt));
    if (foreign.length) return false;
  }
  return true;
}

// Keep only the searched handles that plausibly belong to this entity.
function filterToEntity(found, name) {
  const out = {};
  for (const [k, v] of Object.entries(found)) {
    if (k === 'website') { out[k] = v; continue; }
    if (looksLikeEntity(v, name)) out[k] = v;
  }
  return out;
}

// Strip tracking params so the stored site URL is the clean origin/path.
function cleanUrl(u) {
  try {
    const url = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`);
    url.search = ''; url.hash = '';
    return url.href.replace(/\/$/, '');
  } catch { return u; }
}

// ---- site resolution ---------------------------------------------------------
const BAD_HOST = /(facebook|instagram|twitter|x\.com|youtube|linkedin|tiktok|pinterest|wikipedia|amazon|flipkart|justdial|indiamart|glassdoor|crunchbase|zaubacorp|tofler)\./i;

// Find an entity's official website. Apify first (cheap search+scrape), then
// DataForSEO SERP.
// `ctx` carries the brief's category and geography — without them a bare
// competitor name like "Bru" resolves to whichever unrelated business ranks
// first worldwide, so the context is what makes entity resolution correct.
// A candidate is only the entity's own site if the DOMAIN carries the entity's
// name. Otherwise we have found a retailer, a marketplace listing or a news
// article about the brand — whose social links belong to someone else entirely.
function domainMatchesEntity(url, name) {
  let host = '';
  try { host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname; } catch { return false; }
  const h = norm(host.replace(/^www\./, ''));
  return distinctiveTokens(name).some(t => h.includes(t));
}

async function findOfficialSite(name, ctx = {}) {
  const q = `${name} ${ctx.category || ''} ${ctx.geography || ''} official website`.replace(/\s+/g, ' ').trim();
  const pick = (urls) => {
    const clean = urls.filter(u => u && !BAD_HOST.test(u));
    // Prefer a domain that actually carries the entity's name; never fall back
    // to "first result", which is how a retailer page gets mistaken for the brand.
    return clean.find(u => domainMatchesEntity(u, name)) || '';
  };
  // 1) Apify RAG browser — returns the scraped top results with their URLs.
  if (apifyToken()) {
    try {
      const { searchWeb } = require('./talent');
      const hits = await searchWeb(q, 4);
      const url = pick(hits.map(h => h.url));
      if (url) return url;
    } catch { /* fall through */ }
  }
  // 2) SERP via Apify, when the RAG browser found nothing usable.
  try {
    const { serp } = require('./talent');
    const rows = await serp(q, ctx.geography || '');
    const url = pick((rows || []).map(r => r.url));
    if (url) return url;
  } catch { /* fall through */ }
  return '';
}

// ---- discovery ---------------------------------------------------------------
// Discover the official handles for one entity.
// Returns { website, instagram, facebook, … , _method }.
async function discoverEntity(name, knownUrl = '', ctx = {}) {
  const result = {};
  let site = (knownUrl || '').trim();
  let method = [];
  // Category + geography disambiguate the entity; without them a generic name
  // matches the wrong company entirely.
  const qualifier = [ctx.category, ctx.geography].filter(Boolean).join(' ').trim();

  // A URL the user typed is authoritative. A URL we resolved by search is a
  // guess, so anything harvested from it still has to pass the name guard.
  const trusted = !!site;
  if (!site && name) {
    site = await findOfficialSite(name, ctx);
    if (site) method.push('site resolved by search');
  }
  const vet = found => (trusted ? found : filterToEntity(found, name));

  // 1) The entity's own pages — the best source for its own handles.
  if (site) {
    site = cleanUrl(site);
    result.website = site;
    const html = await httpGet(site);
    if (html) {
      Object.assign(result, vet(extractHandles(html)));
      method.push('homepage links');
    }
    // Contact/about pages often carry handles the homepage omits.
    if (Object.keys(result).length <= 2) {
      for (const path of ['/contact', '/contact-us', '/about', '/about-us']) {
        try {
          const extra = await httpGet(new URL(path, /^https?:\/\//i.test(site) ? site : `https://${site}`).href);
          if (extra) {
            const found = vet(extractHandles(extra));
            for (const [k, v] of Object.entries(found)) if (!result[k]) result[k] = v;
            if (Object.keys(found).length) method.push(`${path} links`);
          }
        } catch { /* skip */ }
        if (Object.keys(result).length > 3) break;
      }
    }
  }

  // 2) Still thin → search the open web for the official profiles. Many brand
  //    sites render their social links in JavaScript, so the direct fetch alone
  //    is often incomplete.
  const platformCount = () => Object.keys(result).filter(k => k !== 'website' && k !== '_method').length;
  const merge = (found) => { let n = 0; for (const [k, v] of Object.entries(found)) if (!result[k]) { result[k] = v; n++; } return n; };

  if (platformCount() < CORE.length && apifyToken() && name) {
    try {
      const { searchWeb } = require('./talent');
      const hits = await searchWeb(`${name} ${qualifier} official instagram facebook youtube linkedin profile`.replace(/\s+/g, ' ').trim(), 4);
      const found = filterToEntity(extractHandles(hits.map(h => `${h.url}\n${h.text}`).join('\n')), name);
      if (merge(found)) method.push('web search');
    } catch { /* skip */ }
  }

  // 3) Targeted sweep for whichever CORE platforms are still missing — one
  //    site:-scoped search covering them all rather than one search per platform.
  const missing = CORE.filter(k => !result[k]);
  if (missing.length && apifyToken() && name) {
    try {
      const { searchWeb } = require('./talent');
      const scoped = missing.map(k => `site:${DOMAIN[k]}`).join(' OR ');
      const hits = await searchWeb(`"${name}" ${qualifier} official account (${scoped})`.replace(/\s+/g, ' ').trim(), Math.min(5, missing.length + 2));
      const found = filterToEntity(extractHandles(hits.map(h => `${h.url}\n${h.text}`).join('\n')), name);
      if (merge(found)) method.push('targeted platform search');
    } catch { /* skip */ }
  }

  // 4) The careers page. Background Research reads it directly, so resolve it
  //    from the site's own navigation before falling back to a search.
  if (site && !result.careers) {
    const careers = await findCareersPage(site, name, qualifier);
    if (careers) { result.careers = careers; method.push('careers page'); }
  }

  // 5) Normalise the LinkedIn company handle to a FULL URL. The Talent Churner
  //    passes it straight into the actor's `currentCompanies` filter, which only
  //    accepts full LinkedIn URLs — a bare `company/foo` handle silently matches
  //    nothing, which looks like an empty talent pool rather than a bad input.
  if (result.linkedin && !/^https?:\/\//i.test(result.linkedin)) {
    result.linkedin = `https://www.linkedin.com/${result.linkedin.replace(/^\/+/, '')}`;
  }

  result._method = method.join(' + ') || 'not found';
  return result;
}

// Find an entity's careers/jobs page. The site's own links first (authoritative
// and free), then a scoped search.
const CAREER_PATHS = ['/careers', '/career', '/jobs', '/work-with-us', '/join-us', '/life-at', '/people'];
async function findCareersPage(site, name, qualifier = '') {
  const base = /^https?:\/\//i.test(site) ? site : `https://${site}`;
  let host = '';
  try { host = new URL(base).hostname.replace(/^www\./, ''); } catch { return ''; }

  // 1) A careers link on the homepage — this is how almost every company does it.
  const html = await httpGet(base);
  if (html) {
    const re = /href=["']([^"']*(?:career|careers|jobs|join-us|work-with-us|life-at)[^"']*)["']/gi;
    const seen = [];
    let m;
    while ((m = re.exec(html)) !== null && seen.length < 12) {
      try {
        const abs = new URL(m[1], base).href;
        const h = new URL(abs).hostname.replace(/^www\./, '');
        // Keep the company's own domain, or a known ATS subdomain/host it uses.
        if (h === host || h.endsWith(`.${host}`) || /(greenhouse|lever|workable|smartrecruiters|ashbyhq|workday|myworkdayjobs|darwinbox|keka|zohorecruit|successfactors|taleo|icims)\./i.test(h)) {
          seen.push(cleanUrl(abs));
        }
      } catch { /* skip a malformed href */ }
    }
    if (seen.length) {
      // Prefer the shortest — the section index rather than one job posting.
      return seen.sort((a, b) => a.length - b.length)[0];
    }
  }

  // 2) Common paths, probed directly.
  for (const path of CAREER_PATHS) {
    try {
      const url = new URL(path, base).href;
      const body = await httpGet(url);
      if (body && /career|job opening|we're hiring|we are hiring|open (roles|positions)|join our team/i.test(body)) return cleanUrl(url);
    } catch { /* try the next */ }
  }

  // 3) Search, as a last resort.
  if (apifyToken() && name) {
    try {
      const { searchWeb } = require('./talent');
      const hits = await searchWeb(`${name} ${qualifier} careers jobs official`.replace(/\s+/g, ' ').trim(), 3);
      const hit = (hits || []).map(h => h.url).find(u => u && /career|job/i.test(u) && !BAD_HOST.test(u));
      if (hit) return cleanUrl(hit);
    } catch { /* give up quietly */ }
  }
  return '';
}

// The platforms worth chasing explicitly when a site doesn't expose them.
// The pages worth chasing explicitly when a site doesn't expose them. LinkedIn
// leads because the sourcing filters depend on it; the employer-review sites
// follow because they carry the employer-brand truth.
const CORE = ['linkedin', 'glassdoor', 'ambitionbox', 'instagram', 'x', 'youtube'];
const DOMAIN = {
  linkedin: 'linkedin.com', glassdoor: 'glassdoor.com', ambitionbox: 'ambitionbox.com',
  instagram: 'instagram.com', x: 'x.com', youtube: 'youtube.com', facebook: 'facebook.com'
};

// Discover the official pages for the hiring company and every talent
// competitor, in parallel.
// Returns { brand: {...}, competitors: { name: {...} } } — `brand` is kept as
// the key so the form's rendering stays uniform across the app family.
async function discoverAll({ brand, url, competitors = [], category = '', geography = '' }, progress = () => {}) {
  const comps = competitors.map(c => String(c).trim()).filter(Boolean).slice(0, 8);
  const ctx = { category, geography };
  progress(10, `Finding official pages for ${brand}…`);

  const [companyPages, ...compPages] = await Promise.all([
    discoverEntity(brand, url, ctx).catch(() => ({ _method: 'failed' })),
    // Competitors have no URL on the mandate, so they lean entirely on the
    // industry/geography qualifier to resolve to the right company.
    ...comps.map(c => discoverEntity(c, '', ctx).catch(() => ({ _method: 'failed' })))
  ]);

  progress(90, 'Compiling pages…');
  const competitorsOut = {};
  comps.forEach((c, i) => { competitorsOut[c] = compPages[i] || {}; });
  return { brand: companyPages, competitors: competitorsOut };
}

module.exports = {
  discoverAll, discoverEntity, extractHandles, findOfficialSite, findCareersPage, httpGet, PLATFORMS,
  looksLikeEntity, filterToEntity, distinctiveTokens, cleanUrl
};
