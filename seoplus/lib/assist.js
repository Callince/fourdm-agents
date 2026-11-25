// Helpers that make the New-audit wizard fill itself in:
//   inspect(url)        — fetch the site: final URL, title, site name, description,
//                         favicon, language → pre-fills brand + category
//   competitors(...)    — who actually ranks for the category in that market
//                         (Apify Google SERPs; directories/marketplaces/media excluded)
//   keywords(...)       — narrative ideas from Google Suggest + the brand's own
//                         Search Console queries when Windsor has the site
// All suggestions are just that: the user picks.
const C = require('./connectors');
const K = require('./keywords');
const { assertPublic } = require('./http');

const NOT_A_COMPETITOR = /facebook|instagram|linkedin|twitter|x\.com|youtube|wikipedia|justdial|indiamart|crunchbase|glassdoor|ambitionbox|zaubacorp|tofler|amazon\.|flipkart|myntra|clutch|goodfirms|sortlist|quora|reddit|medium\.com|pinterest|naukri|indeed|zoominfo|tracxn|owler|g2\.com|designrush|bloomberg|economictimes|yourstory|ndtv|timesofindia|hindustantimes|livemint|moneycontrol|business-standard|forbes|thehindu|indiatoday|news18|google\.|bing\.|bikedekho|bikewale|carwale|cardekho|zigwheels|91mobiles|smartprix|autocarindia|carandbike|team-bhp|gaadiwaadi|rushlane|droom|olx|quikr|sulekha|tripadvisor|yelp|trustpilot|mouthshut|nykaa|meesho|snapdeal|tatacliq|jiomart|bigbasket|swiggy|zomato|makemytrip|practo|1mg|blogspot|wordpress\.com|wix\.com|github|stackoverflow/i;

const esc = s => String(s || '').replace(/\s+/g, ' ').trim();
const meta = (html, re) => { const m = html.match(re); return m ? esc(m[1]).replace(/&amp;/g, '&').replace(/&#39;|&#039;/g, "'").replace(/&quot;/g, '"') : ''; };

async function inspect(url) {
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  // Redirects are followed by hand so a public deployment (SP_PUBLIC) can refuse every
  // hop that points at the droplet itself, its private network or cloud metadata.
  let r, final = full;
  const signal = AbortSignal.timeout(20000);
  try {
    for (let hop = 0; ; hop++) {
      if (process.env.SP_PUBLIC) await assertPublic(final);
      r = await fetch(final, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', Accept: 'text/html' } });
      const loc = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!loc || hop >= 10) break;
      if (r.body) await r.body.cancel();
      final = new URL(loc, final).href;
    }
  } catch (e) { return { ok: false, error: `Could not reach ${C.hostOf(full)} (${(e.cause && e.cause.code) || e.message})` }; }
  // Read at most ~400 KB: r.text() buffered the whole body first (a huge page could exhaust memory).
  let html = '';
  const dec = new TextDecoder();
  try { for await (const c of r.body || []) { html += dec.decode(c, { stream: true }); if (html.length >= 400000) break; } } catch { /* partial page is fine */ }
  html = html.slice(0, 400000);
  // A firewall challenge is not the site: never take its title, name or icon.
  const challenge = /attention required|just a moment|verify you are human|access denied|cf-chl|captcha/i.test(html.slice(0, 5000));
  if (challenge) html = '';
  const title = meta(html, /<title[^>]*>([^<]{1,200})<\/title>/i);
  const site = meta(html, /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i) || meta(html, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name/i);
  const desc = meta(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i) || meta(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i);
  const lang = meta(html, /<html[^>]+lang=["']([^"']+)/i);
  const icon = meta(html, /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)/i);
  const host = C.hostOf(final);
  // Brand guess: og:site_name, else the title segment that looks like a name, else the domain label.
  const parts = title.split(/\s[|\-–—:·]\s/).map(esc).filter(Boolean);
  const label = host.split('.')[0];
  const brand = site || parts.find(p => p.toLowerCase().replace(/[^a-z0-9]/g, '').includes(label.replace(/[^a-z0-9]/g, ''))) || (label[0] || '').toUpperCase() + label.slice(1);
  return {
    ok: r.status < 400, status: r.status, url: final, host, title, description: desc, brand: brand.slice(0, 60), lang,
    favicon: icon ? new URL(icon, final).href : `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
    blocked: [401, 403, 429, 503].includes(r.status) || challenge
  };
}

async function competitors({ category, geo, url, brand }) {
  const loc = C.locale(geo);
  const own = C.hostOf(url || '');
  const queries = [`${category}`, `best ${category} brands in ${loc.name}`, `${category} companies ${loc.name}`, `buy ${category} online`].filter(q => q.trim().length > 3);
  // Results pages come from DataForSEO (Python SERP module); Apify only when it is not configured.
  let serps = [];
  if (C.available().dfs) serps = (await require('./serp').live(queries.map(q => ({ keyword: q, device: 'mobile', depth: 20 })), { loc: loc.code }).catch(() => [])).filter(s => s && !s.error);
  else if (C.available().apify) serps = (await C.apifySerp(queries, loc.iso2, 'en', 20).catch(() => [])) || [];
  const tally = new Map();
  for (const s of serps) for (const o of (s.organic || [])) {
    const d = o.domain;
    if (!d || d === own || NOT_A_COMPETITOR.test(d) || /\.(gov|edu)(\.|$)/.test(d)) continue;
    const t = tally.get(d) || { domain: d, hits: 0, best: 99, title: o.title || '' };
    t.hits++; t.best = Math.min(t.best, o.pos || 99);
    tally.set(d, t);
  }
  const brandTok = String(brand || '').toLowerCase();
  let list = [...tally.values()].filter(t => !brandTok || !t.domain.includes(brandTok.split(/\s+/)[0]))
    .sort((a, b) => (b.hits - a.hits) || (a.best - b.best)).slice(0, 18)
    .map(t => ({ domain: t.domain, name: nameFrom(t), title: t.title, hits: t.hits, best: t.best, favicon: `https://www.google.com/s2/favicons?domain=${t.domain}&sz=64` }));
  // One cheap model pass, grounded on the titles Google showed: proper brand
  // names, and drop what is not a competitor (insurers, directories, media).
  if (list.length && (C.available().openrouter || C.available().anthropic)) {
    try {
      const llm = require('./llm'), models = require('./models');
      const r = await llm.runAgent('keywords', models.assignment().keywords,
        'You classify search results for a competitor list. Use only the domain and the result title given. JSON only.',
        `Category: ${category}. Market: ${geo}. Our brand: ${brand || own}.\nResults: ${JSON.stringify(list.map(t => ({ domain: t.domain, title: t.title })))}\n` +
        'Return {"items":[{"domain":"...","name":"the brand name as customers write it","competitor":true|false,"why":"few words"}]} — competitor=true only for brands that SELL in this category (makers, retailers of their own brand); false for marketplaces, directories, comparison/review sites, media, insurers, finance, unrelated businesses.', { maxTokens: 2500, effort: 'low', timeoutMs: 60000 });
      const by = new Map(((r.data || {}).items || []).map(i => [String(i.domain).toLowerCase(), i]));
      list = list.filter(t => !by.has(t.domain) || by.get(t.domain).competitor !== false)
        .map(t => ({ ...t, name: (by.get(t.domain) || {}).name || t.name }));
    } catch { /* keep the unfiltered list */ }
  }
  return list.slice(0, 12).map(({ title, ...t }) => t);
}
function nameFrom(t) {
  const label = t.domain.split('.')[0].replace(/-/g, ' ');
  const seg = String(t.title || '').split(/\s[|\-–—:·]\s/).map(esc).find(p => p.toLowerCase().replace(/[^a-z0-9]/g, '').includes(label.replace(/[^a-z0-9]/g, '')));
  return (seg && seg.length <= 40 ? seg : label.replace(/\b\w/g, c => c.toUpperCase()));
}

async function keywords({ category, geo, url, brand }) {
  const loc = C.locale(geo);
  const seed = K.norm(category);
  const prefixes = [seed, `best ${seed}`, `${seed} price`, `${seed} near me`, `${seed} in`, `${seed} for`, `${seed} online`, `top ${seed}`, `${seed} vs`];
  const counts = new Map();
  await Promise.all(prefixes.map(async p => {
    for (const k of await C.googleSuggest(p, 'en', loc.iso2).catch(() => [])) {
      const n = K.norm(k);
      if (!n || n.split(' ').length > 6 || (brand && n.includes(String(brand).toLowerCase()))) continue;
      counts.set(n, (counts.get(n) || 0) + 1);
    }
  }));
  const suggest = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, 18).map(([k]) => ({ keyword: k, source: 'Google Suggest' }));
  // The brand's own non-brand queries with the most impressions, if Search Console is connected.
  let gsc = [];
  if (C.available().windsor && url) {
    try {
      const acc = await C.gsc.accounts();
      const mine = acc.ok ? C.matchAccounts(acc.accounts, brand, url).map(a => a.id) : [];
      if (mine.length) {
        const to = new Date(Date.now() - 3 * 86400e3).toISOString().slice(0, 10), from = new Date(Date.now() - 31 * 86400e3).toISOString().slice(0, 10);
        const r = await C.gsc.range(mine, from, to, 'query');
        const bt = K.tokens(brand || '');
        gsc = (r.ok ? r.rows : []).filter(q => q.query && !(bt.length && bt.every(t => K.tokens(q.query).includes(t))))
          .sort((a, b) => b.impressions - a.impressions).slice(0, 12).map(q => ({ keyword: K.norm(q.query), source: 'Search Console', impressions: Math.round(q.impressions) }));
      }
    } catch { /* optional */ }
  }
  const seen = new Set();
  return [...gsc, ...suggest].filter(k => !seen.has(k.keyword) && seen.add(k.keyword)).slice(0, 24);
}

module.exports = { inspect, competitors, keywords };
