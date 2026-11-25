// Per-agent web crawling — APIFY IS THE MASTER SCRAPER. Every page, SERP and
// open-web document this network reasons about is pulled through Apify, so each
// agent receives the actual digital assets it must audit rather than a generic
// blob. Three actors do the work (all verified against their live input schemas):
//
//   • apify/website-content-crawler  — deep site crawl → clean Markdown (and raw
//     HTML when an agent needs <head>, JSON-LD or meta tags).
//   • apify/rag-web-browser          — Google search + scrape top N results →
//     Markdown. Used for open-web evidence (algorithm changelogs, competitor
//     coverage, digital-PR targets, backlink prospects).
//   • apify/google-search-scraper    — raw SERP when we need the result list and
//     its features (AI Overview, PAA, sitelinks) rather than page content.
//
// Everything is capped and memoized per (project, updated_at, agent) so a run
// never re-crawls, and the whole layer no-ops without an Apify token.
const { getSetting } = require('../db');
const data = require('./data');
const { apifyRunSync, ACTOR_WEBSITE, ACTOR_RAG, ACTOR_SERP } = data;

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
const enabled = () => !!apifyToken();

// ---- budget ------------------------------------------------------------------
// Crawling is billable, so every plan is bounded. These are per-agent ceilings.
const BUDGET = {
  sitePages: 25,        // pages per deep crawl of the brand's own site
  compSitePages: 8,     // pages per competitor site
  headPages: 10,        // pages fetched as raw HTML (schema / meta / head audits)
  ragResults: 4,        // pages per open-web search
  ragQueries: 5,        // searches per agent
  competitors: 4,       // competitors crawled per agent
  charsPerDoc: 6000,    // chars kept per crawled document
  charsPerAgent: 70000  // total crawl text injected into one agent
};

/* Run `fn` over `items` with bounded concurrency, preserving input order.

   Everything this module fetches is an independent network call to Apify or
   DataForSEO, and they were being awaited one at a time — so an agent needing
   five SERPs, three competitor crawls and five open-web searches sat through
   thirteen round trips end to end, each of which can take tens of seconds. The
   model call was never the whole wait.

   Bounded rather than unbounded: these are metered, rate-limited APIs, and
   firing thirty actor runs at once trades a latency problem for a 429 problem.
   Four is comfortably inside the providers' limits while removing most of the
   serial time.

   Results come back in order and never throw — a failed item resolves to
   `{ ok:false, error }` so one dead URL cannot take down a whole phase, which is
   exactly what the original per-item try/catch guaranteed. */
const FETCH_CONCURRENCY = 4;
async function mapLimit(items, fn, limit = FETCH_CONCURRENCY) {
  const list = [...items];
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      try { out[i] = { ok: true, value: await fn(list[i], i) }; }
      catch (e) { out[i] = { ok: false, error: e && e.message ? e.message : String(e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

const clip = (s, n) => { const t = String(s || '').replace(/\n{3,}/g, '\n\n').trim(); return t.length > n ? t.slice(0, n) + ' …[truncated]' : t; };
const hostOf = data.hostOf;
const normUrl = u => { if (!u) return ''; return /^https?:\/\//i.test(u) ? u : `https://${u}`; };
const lines = a => a.filter(Boolean).join('\n');

// ---- primitives --------------------------------------------------------------
// Deep-crawl a site into Markdown documents.
async function crawlSite(url, maxPages = BUDGET.sitePages) {
  if (!enabled() || !url) return [];
  const items = await apifyRunSync(ACTOR_WEBSITE(), {
    startUrls: [{ url: normUrl(url) }],
    crawlerType: 'playwright:adaptive',
    maxCrawlPages: maxPages,
    maxCrawlDepth: 3,
    maxResults: maxPages,
    saveMarkdown: true,
    htmlTransformer: 'readableText',
    removeCookieWarnings: true,
    blockMedia: true,
    respectRobotsTxtFile: true,          // ethical scraping
    proxyConfiguration: { useApifyProxy: true }
  }, 300000);
  return items.map(i => ({
    url: i.url || '',
    title: i.metadata?.title || i.title || '',
    description: i.metadata?.description || '',
    text: clip(i.markdown || i.text || '', BUDGET.charsPerDoc)
  })).filter(d => d.text);
}

// Crawl a site keeping the RAW HTML — the only way to audit <head>, meta tags,
// canonicals, hreflang, JSON-LD schema blocks and inline script/CSS weight.
async function crawlHtml(url, maxPages = BUDGET.headPages) {
  if (!enabled() || !url) return [];
  const items = await apifyRunSync(ACTOR_WEBSITE(), {
    startUrls: [{ url: normUrl(url) }],
    crawlerType: 'playwright:adaptive',
    maxCrawlPages: maxPages,
    maxCrawlDepth: 2,
    maxResults: maxPages,
    saveHtml: true,
    saveMarkdown: false,
    // `htmlTransformer` MUST be 'none' here. The default ('readableText') runs
    // Readability, which returns only the article body wrapped in
    // <div id="readability-content"> — the entire <head> is discarded. With it,
    // every page came back with no title, no meta description, no canonical and
    // no JSON-LD, so the schema audit reported "NO JSON-LD FOUND" on every page
    // and the meta ledger reported every title missing. Both were artefacts of
    // the transformer, not findings about the site.
    htmlTransformer: 'none',
    removeElementsCssSelector: '',       // keep everything — head, scripts, styles
    removeCookieWarnings: false,
    blockMedia: true,
    respectRobotsTxtFile: true,
    proxyConfiguration: { useApifyProxy: true }
  }, 300000);
  return items.map(i => {
    const html = i.html || i.body || '';
    return {
      url: i.url || '',
      title: i.metadata?.title || '',
      head: headOf(html),
      schema: jsonLdOf(html),
      weight: weightOf(html),
      // The full HTML is retained so agents/audit.js can build the meta ledger,
      // heading map, per-image alt exception list and schema scorecard from the
      // same fetch, rather than crawling the site a second time.
      html
    };
  }).filter(d => d.url);
}

// Extract the <head> block (capped) — titles, metas, canonical, hreflang, OG.
function headOf(html) {
  const m = String(html || '').match(/<head[\s\S]*?<\/head>/i);
  if (!m) return '';
  return clip(m[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')   // JSON-LD is captured separately
    .replace(/<style[\s\S]*?<\/style>/gi, '[inline <style> block]')
    .replace(/\s+/g, ' '), 3000);
}
// Extract every JSON-LD block on the page — the schema audit's raw material.
function jsonLdOf(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 12) {
    const body = m[1].trim();
    let types = '';
    try {
      const j = JSON.parse(body);
      const collect = o => Array.isArray(o) ? o.flatMap(collect) : (o && o['@type'] ? [].concat(o['@type']) : []);
      types = [...new Set(collect(j))].join(', ');
    } catch { types = 'INVALID JSON — parse error'; }
    out.push({ types, body: clip(body, 1800) });
  }
  return out;
}
// Rough page-weight signals the technical + WordPress agents act on.
function weightOf(html) {
  const s = String(html || '');
  const count = re => (s.match(re) || []).length;
  return {
    bytes: s.length,
    scripts: count(/<script\b/gi),
    inlineScripts: count(/<script(?![^>]*\bsrc=)/gi),
    stylesheets: count(/<link[^>]+rel=["']stylesheet/gi),
    inlineStyles: count(/<style\b/gi),
    images: count(/<img\b/gi),
    imagesNoAlt: count(/<img(?![^>]*\balt=)[^>]*>/gi),
    imagesNoLazy: count(/<img(?![^>]*loading=)[^>]*>/gi),
    nextGen: count(/\.(webp|avif)\b/gi),
    legacyImages: count(/\.(jpe?g|png|gif)\b/gi),
    iframes: count(/<iframe\b/gi)
  };
}

// Search the open web and return the scraped pages as Markdown.
async function searchWeb(query, maxResults = BUDGET.ragResults) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(ACTOR_RAG(), {
    query,
    maxResults,
    outputFormats: ['markdown'],
    scrapingTool: 'raw-http',
    htmlTransformer: 'readableText',
    removeCookieWarnings: true,
    requestTimeoutSecs: 60,
    proxyConfiguration: { useApifyProxy: true }
  }, 200000);
  return items.map(i => ({
    url: i.metadata?.url || i.url || '',
    title: i.metadata?.title || i.title || '',
    text: clip(i.markdown || i.text || '', BUDGET.charsPerDoc)
  })).filter(d => d.text);
}

// Raw SERP — the result list and its features (who ranks, what SERP features fire).
async function serp(query, countryCode = 'us', pages = 1) {
  if (!enabled() || !query) return { organic: [], features: [], paa: [] };
  const items = await apifyRunSync(ACTOR_SERP(), {
    queries: query, maxPagesPerQuery: pages, countryCode,
    resultsPerPage: 10, focusOnPaidAds: false
  }, 150000);
  const organic = [], paa = [], features = new Set();
  for (const page of items) {
    for (const r of (page.organicResults || [])) organic.push({ position: r.position, title: r.title, url: r.url, snippet: r.description });
    for (const q of (page.peopleAlsoAsk || [])) paa.push(q.question || q.title);
    for (const k of Object.keys(page)) {
      if (/aiOverview|relatedQueries|peopleAlsoAsk|siteLinks|paidResults/i.test(k) && page[k] && (page[k].length || Object.keys(page[k]).length)) features.add(k);
    }
  }
  return { organic, paa: paa.slice(0, 20), features: [...features] };
}

// ---- per-agent crawl plans ---------------------------------------------------
// Each plan says exactly which digital assets THAT agent needs scraped. The
// eight writers share one plan, because they are one slot filled eight ways and
// a product-page writer needs the same evidence a blog writer does: the SERP it
// competes in, the pages that currently win it, and the brand's own site for
// real internal links and real product URLs.
function planFor(agentKey, p) {
  const brand = p.brand;
  const cat = p.category || '';
  const geo = p.geography || '';
  const year = new Date().getFullYear();
  const comps = (p.competitors || []).slice(0, BUDGET.competitors);
  const spec = (p.spec && typeof p.spec === 'object') ? p.spec : {};
  const engines = ['Google'];
  const topic = (p.narrative || p.primary_keywords || cat || brand).split(/[\n,]+/)[0].trim();
  const seedKw = (p.primary_keywords || p.narrative || cat || brand)
    .split(/[\n,]+/).map(s => s.trim()).filter(Boolean).slice(0, 3);
  const allKw = [p.primary_keywords, p.secondary_keywords, p.longtail_keywords]
    .filter(Boolean).join(',').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  const internal = (spec.internal_links || '').split(/[\n,\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 8);

  // The brand's own site, needed by everything that has to name a real URL.
  const brandSite = (pages, label) => p.url
    ? [{ label: label || `${brand} site`, url: p.url, pages }] : [];

  // What every writer needs. Declared once so the eight cannot drift apart.
  const WRITER_PLAN = {
    serps: seedKw.slice(0, 3).map(k => ({ q: k, engines })),
    sites: brandSite(14, `${brand} site — for real internal links, product URLs and voice`),
    compSites: comps.slice(0, 3).map(c => ({ label: `${c} — what they published on this subject`, name: c })),
    instantPages: [...internal, ...(p.source_url ? [p.source_url] : [])].slice(0, 8),
    searches: [
      `${topic} in depth guide`,
      `${topic} ${geo} data statistics ${year}`,
      `${topic} people also ask questions`,
      `${comps[0] || cat} ${topic}`
    ]
  };

  switch (agentKey) {
    // Reads the attachment above all, but needs the brand's own site to resolve
    // what the workflow document refers to.
    case 'doc_decode':
      return {
        sites: brandSite(8),
        searches: [
          `${cat} market overview ${geo}`,
          `${cat} how the category works buying cycle`,
          `${brand} ${cat}`
        ]
      };

    // The full communication footprint: site, blog and every platform.
    case 'brand':
      return {
        sites: brandSite(BUDGET.sitePages, `${brand} website + blog`),
        compSites: comps.map(c => ({ label: `${c} website`, name: c })),
        searches: [
          `${brand} instagram youtube linkedin facebook`,
          `${brand} ${cat} brand story positioning founders`,
          `${brand} reviews customer sentiment complaints`,
          `${brand} awards certifications`,
          `${cat} audience buying behaviour ${geo}`
        ]
      };

    case 'algorithm':
      return {
        searches: [
          'Google core update ranking systems changes 2025 2026 search central',
          'Google helpful content spam policy scaled content abuse documentation',
          'Instagram algorithm ranking signals reach 2026 official',
          'YouTube algorithm recommendation system how it works 2026',
          'LinkedIn feed algorithm distribution changes 2026',
          'Facebook feed ranking signals 2026 official',
          'Pinterest X Reddit Quora algorithm distribution changes 2026',
          `${cat} organic reach benchmarks ${geo}`
        ],
        serps: seedKw.slice(0, 2).map(k => ({ q: k, engines }))
      };

    // The anti-hallucination layer gets the widest research budget.
    case 'research':
      return {
        searches: [
          `${cat} market size growth ${geo} ${year}`,
          `${cat} industry report statistics ${geo}`,
          `${cat} regulation advertising code ${geo}`,
          `${cat} consumer behaviour research ${geo}`,
          `${comps[0] || cat} funding revenue scale`,
          `${cat} digital media consumption ${geo} ${year}`,
          `${cat} social media benchmarks engagement rate`,
          `${cat} site:gov OR site:edu OR site:org ${geo}`
        ],
        serps: seedKw.slice(0, 2).map(k => ({ q: k, engines })),
        sites: brandSite(6)
      };

    // The acclaimed set, plus the full brand + competitor social footprint.
    case 'benchmark':
      return {
        sites: brandSite(10),
        compSites: comps.map(c => ({ label: `${c} — communication and creative`, name: c })),
        searches: [
          `most acclaimed ${cat} brands international creative campaigns`,
          `best ${cat} brand campaigns India award winning`,
          `${cat} Cannes Effie award winning campaign ${year}`,
          `${comps[0] || cat} campaign creative`,
          `${brand} vs ${comps[0] || cat} brand comparison`,
          `${cat} brand positioning india international benchmark`
        ],
        serps: seedKw.slice(0, 2).map(k => ({ q: k, engines }))
      };

    /* The competitor track is the most scrape-heavy agent in the network: it has
       to run the priority SERP set, read every competitor property and check
       their local presence. */
    case 'competitor_strategy':
      return {
        serps: [...new Set([...allKw.slice(0, 8), ...seedKw])].filter(Boolean).map(q => ({ q, engines })),
        sites: brandSite(BUDGET.sitePages),
        compSites: comps.map(c => ({ label: `${c} — full property`, name: c })),
        html: p.url ? [{ label: `${brand} head/meta/schema`, url: p.url, pages: BUDGET.headPages }] : [],
        instantPages: [p.url].filter(Boolean),
        searches: [
          `${comps[0] || cat} content strategy blog frequency`,
          `${cat} google business profile ${geo}`,
          `${brand} ${geo} local listing reviews`
        ]
      };

    case 'brand_strategy':
      return {
        sites: brandSite(10),
        compSites: comps.slice(0, 3).map(c => ({ label: `${c} — tone and creative`, name: c })),
        searches: [
          `${cat} brand strategy positioning trends ${year}`,
          `${cat} consumer insight ${geo}`,
          `award winning brand strategy ${cat}`
        ]
      };

    case 'digital_strategy':
      return {
        sites: brandSite(12),
        compSites: comps.slice(0, 3).map(c => ({ label: `${c} — digital footprint`, name: c })),
        serps: seedKw.slice(0, 4).map(k => ({ q: k, engines })),
        searches: [
          `${cat} digital marketing benchmarks ${geo} ${year}`,
          `${cat} social media strategy platform benchmarks`,
          `${cat} customer journey research ${geo}`,
          `${cat} paid media cost benchmarks ${geo}`
        ]
      };

    /* The QA agents deliberately crawl nothing. An editor given fresh source
       material starts writing; a verifier that fetches new evidence mid-check
       turns a verification into a second research pass nothing reconciles; and
       the final pack applies a fix list. All three work from the chain. */
    case 'humanise':
    case 'verify':
    case 'final':
      return {};

    default:
      return {};
  }
}


// ---- runner ------------------------------------------------------------------
const cache = new Map();   // `${projectId}:${updated_at}:${agent}` → { text, sources }

/* Crawls are billed Apify actor runs, and this memo was in memory only — so a
   service restart meant re-scraping the same pages and paying for them again.
   Sharing the context_cache table keeps them across restarts, under the same TTL
   so a crawl never goes stale enough to mislead an audit. */
const crawlDb = () => require('../db').db;
const crawlTtl = () => {
  const raw = Number(require('../db').getSetting('context_ttl_hours'));
  return Number.isFinite(raw) && raw > 0 ? raw : 6;
};
function crawlFromDb(key) {
  try {
    const row = crawlDb().prepare(
      `SELECT payload FROM context_cache WHERE cache_key = ? AND created_at > datetime('now', ?)`
    ).get(`crawl:${key}`, `-${crawlTtl()} hours`);
    return row ? JSON.parse(row.payload) : null;
  } catch { return null; }
}
function crawlToDb(key, projectId, result) {
  try {
    crawlDb().prepare(
      `INSERT INTO context_cache(cache_key, project_id, payload, created_at)
       VALUES(?, ?, ?, datetime('now'))
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`
    ).run(`crawl:${key}`, projectId, JSON.stringify(result));
  } catch { /* never fail a run over a cache write */ }
}

// Resolve a competitor name to its website (from the brief's discovered handles,
// else a one-result web search).
async function resolveSite(p, name) {
  const known = (p.competitor_handles || {})[name] || {};
  if (known.website) return known.website;
  const hits = await searchWeb(`${name} official website`, 1);
  return hits[0] && hits[0].url;
}

async function crawlForAgent(agentKey, p, progress = () => {}) {
  if (!enabled()) return { text: '', sources: [] };
  const ck = `${p.id}:${p.updated_at || ''}:${agentKey}`;
  if (cache.has(ck)) return cache.get(ck);

  const stored = crawlFromDb(ck);
  if (stored) {
    progress(60, 'Reusing this agent’s scrape — pages already crawled for this brief.');
    cache.set(ck, stored);
    return stored;
  }

  const plan = planFor(agentKey, p);
  const cc = data.iso2For(p.geography);
  const loc = data.locationCode(p.geography);
  const parts = [];
  const sources = [];
  let budget = BUDGET.charsPerAgent;

  const push = (label, body, srcNote) => {
    if (!body || budget <= 0) return;
    const block = `### ${label}\n${clip(body, Math.min(budget, BUDGET.charsPerAgent))}`;
    parts.push(block);
    budget -= block.length;
    sources.push(srcNote || label);
  };
  const pushDocs = (label, docs) => {
    if (!docs.length) return;
    push(label,
      docs.map(d => `[${d.title || d.url}] ${d.url}${d.description ? `\nMETA DESCRIPTION: ${d.description}` : ''}\n${d.text}`).join('\n\n'),
      `${label} (${docs.length} page${docs.length > 1 ? 's' : ''}, scraped via Apify)`);
  };

  // 1) Deep site crawls — the brand's own digital estate, as Markdown.
  //    Fetched concurrently, then pushed IN ORDER so the budget accounting and
  //    the document ordering stay exactly as they were.
  const siteJobs = (plan.sites || []).filter(s => s.url);
  if (siteJobs.length && budget > 0) {
    progress(22, `Apify: crawling ${siteJobs.length} site${siteJobs.length > 1 ? 's' : ''}…`);
    const got = await mapLimit(siteJobs, s => crawlSite(s.url, s.pages));
    got.forEach((r, i) => {
      const s = siteJobs[i];
      if (budget <= 0) return;
      if (r.ok) pushDocs(s.label, r.value);
      else sources.push(`${s.label}: crawl skipped (${r.error})`);
    });
  }

  // 2) Competitor sites. Resolution and crawl are both network calls, so the
  //    pair is done per competitor inside one concurrent job.
  const compJobs = (plan.compSites || []);
  if (compJobs.length && budget > 0) {
    progress(30, `Apify: crawling ${compJobs.length} competitor site${compJobs.length > 1 ? 's' : ''}…`);
    const got = await mapLimit(compJobs, async c => {
      const url = await resolveSite(p, c.name);
      if (!url) return null;
      return crawlSite(url, BUDGET.compSitePages);
    });
    got.forEach((r, i) => {
      const c = compJobs[i];
      if (budget <= 0) return;
      if (r.ok && r.value) pushDocs(c.label, r.value);
      else if (!r.ok) sources.push(`${c.label}: crawl skipped (${r.error})`);
    });
  }

  // 3) Raw-HTML crawls — <head>, meta, canonical, hreflang, JSON-LD, page weight.
  for (const h of (plan.html || [])) {
    if (budget <= 0) break;
    try {
      const url = h.url || await resolveSite(p, h.name);
      if (!url) continue;
      progress(38, `Apify: reading raw HTML for ${hostOf(url) || h.label}…`);
      const pages = await crawlHtml(url, h.pages || BUDGET.headPages);
      if (!pages.length) continue;
      const body = pages.map(d => {
        const w = d.weight || {};
        const schema = d.schema && d.schema.length
          ? d.schema.map(s => `    · @type: ${s.types}\n      ${s.body.replace(/\n/g, '\n      ')}`).join('\n')
          : '    · NO JSON-LD FOUND ON THIS PAGE';
        return lines([
          `URL: ${d.url}`,
          `HEAD: ${d.head || '(no head captured)'}`,
          `PAGE WEIGHT: ${w.bytes} bytes HTML · ${w.scripts} <script> (${w.inlineScripts} inline) · ${w.stylesheets} stylesheets · ${w.inlineStyles} inline <style> · ${w.iframes} iframes`,
          `IMAGES: ${w.images} total · ${w.imagesNoAlt} without alt · ${w.imagesNoLazy} without loading=lazy · ${w.nextGen} next-gen (webp/avif) refs vs ${w.legacyImages} legacy (jpg/png/gif) refs`,
          `JSON-LD SCHEMA:\n${schema}`
        ]);
      }).join('\n\n---\n\n');
      push(h.label, body, `${h.label} (${pages.length} pages, raw HTML via Apify)`);

      // The structured audit tables — meta ledger, defects, heading map,
      // image/alt exceptions and schema scorecard — built from this same HTML.
      try {
        const audit = require('./audit');
        const inv = audit.onPageInventory(pages.filter(x => x.html), h.label);
        if (inv && inv.text) {
          push(`AUDIT INVENTORY — ${h.label}`, inv.text,
            `${h.label}: ${inv.pages} pages, ${inv.images} images (${inv.noAlt} missing alt)`);
        }
      } catch (e) { sources.push(`${h.label}: inventory skipped (${e.message})`); }
    } catch (e) { sources.push(`${h.label}: HTML crawl skipped (${e.message})`); }
  }

  // 4) The blog being optimised — scraped in full.
  for (const url of (plan.blogPages || [])) {
    if (budget <= 0) break;
    try {
      progress(42, 'Apify: scraping the blog to optimise…');
      const docs = await crawlSite(url, 1);
      pushDocs('THE BLOG TO OPTIMISE (full current text — rewrite THIS)', docs);
    } catch (e) { sources.push(`Blog scrape skipped (${e.message})`); }
  }

  /* 5) Live SERPs — who ranks, and which SERP features fire, per engine in scope.

        The (query x engine) pairs are flattened into one job list so every SERP
        is fetched concurrently rather than query-by-query then engine-by-engine,
        which was the single slowest phase on the SERP-gap agent. */
  const serpJobs = [];
  for (const s of (plan.serps || [])) {
    for (const eng of (s.engines || ['Google']).slice(0, 3)) serpJobs.push({ q: s.q, eng });
  }
  if (serpJobs.length && budget > 0) {
    progress(50, `Fetching ${serpJobs.length} SERP${serpJobs.length > 1 ? 's' : ''} in parallel…`);
    const got = await mapLimit(serpJobs, async ({ q, eng }) => {
      const engine = String(eng).toLowerCase();
      // Google/other → Apify SERP scraper; Bing & Yahoo → DataForSEO's Bing index.
      if (engine === 'google') return { engine, r: await serp(q, cc) };
      if (data.hasDFS()) return { engine, r: await data.serpOrganic(q, loc, engine === 'yahoo' ? 'bing' : engine) };
      return null;
    });

    got.forEach((res, i) => {
      if (budget <= 0) return;
      const { q, eng } = serpJobs[i];
      if (!res.ok) { sources.push(`SERP "${q}" on ${eng}: skipped (${res.error})`); return; }
      if (!res.value) return;
      const { engine, r } = res.value;
      if (!r.organic.length) return;
      if (engine === 'google') {
        push(`Google SERP — "${q}" (${cc})`, lines([
          `SERP features present: ${r.features.join(', ') || 'none detected'}`,
          ...r.organic.slice(0, 10).map(o => `  #${o.position} ${o.title} — ${o.url}\n     ${o.snippet || ''}`),
          r.paa.length ? `People Also Ask: ${r.paa.join(' | ')}` : ''
        ]), `Google SERP: "${q}"`);
      } else {
        push(`${eng} SERP — "${q}"${engine === 'yahoo' ? ' (Yahoo is served by the Bing index)' : ''}`,
          lines([
            `SERP features present: ${r.features.join(', ') || 'none detected'}`,
            ...r.organic.slice(0, 10).map(o => `  #${o.position} ${o.title} — ${o.url}\n     ${o.snippet || ''}`)
          ]), `${eng} SERP: "${q}"`);
      }
    });
  }

  // 6) On-page technical snapshots (DataForSEO instant pages).
  for (const url of (plan.instantPages || [])) {
    if (budget <= 0 || !data.hasDFS()) break;
    try {
      progress(58, `On-page snapshot: ${hostOf(url)}…`);
      const ip = await data.dfsInstantPage(url);
      if (!ip) continue;
      push(`On-page snapshot — ${ip.url}`, lines([
        `HTTP ${ip.statusCode} · on-page score ${ip.onpageScore}`,
        `TITLE (${ip.titleLength} chars): ${ip.title}`,
        `DESCRIPTION (${ip.descriptionLength} chars): ${ip.description}`,
        `H1: ${ip.h1} · ${ip.h2Count} H2 · ${ip.h3Count} H3`,
        `CONTENT: ${ip.wordCount} words · readability index ${ip.readability}`,
        `LINKS: ${ip.internalLinks} internal · ${ip.externalLinks} external`,
        `TIMING: LCP ${ip.lcp} · DOM complete ${ip.domComplete} · TTI ${ip.ttfb}`,
        `FAILED CHECKS: ${ip.checks.join(', ') || 'none flagged'}`
      ]), `On-page snapshot: ${hostOf(url)}`);
    } catch (e) { sources.push(`On-page ${hostOf(url)}: skipped (${e.message})`); }
  }

  // 7) Lighthouse / Core Web Vitals, mobile first then desktop.
  for (const url of (plan.lighthouse || [])) {
    if (budget <= 0 || !data.hasDFS() || !url) break;
    for (const strategy of ['mobile', 'desktop']) {
      try {
        progress(66, `Lighthouse (${strategy}): ${hostOf(url)}…`);
        const lh = await data.dfsLighthouse(url, strategy);
        if (!lh) continue;
        push(`Core Web Vitals — ${hostOf(url)} (${strategy})`, lines([
          `Scores: performance ${lh.performance} · SEO ${lh.seo} · accessibility ${lh.accessibility} · best practices ${lh.bestPractices}`,
          `LCP ${lh.lcp} · CLS ${lh.cls} · TBT ${lh.tbt} · FCP ${lh.fcp} · Speed Index ${lh.si}`,
          `Opportunities: unused CSS ${lh.unusedCss} · unused JS ${lh.unusedJs} · next-gen images ${lh.nextGenImages} · text compression ${lh.textCompression}`
        ]), `Lighthouse ${strategy}: ${hostOf(url)}`);
      } catch (e) { sources.push(`Lighthouse ${strategy} ${hostOf(url)}: skipped (${e.message})`); }
    }
    // Lighthouse returned nothing for either strategy. Rather than leave the
    // technical audit with no Core Web Vitals at all, fall back to the on-page
    // timing already captured and label it for what it is.
    if (!parts.some(p => p.includes(`Core Web Vitals — ${hostOf(url)}`))) {
      try {
        const ip = await data.dfsInstantPage(url);
        if (ip) {
          push(`Core Web Vitals — ${hostOf(url)} (LIGHTHOUSE UNAVAILABLE — on-page timing substituted)`, lines([
            'Lighthouse returned no data for this URL, so the figures below are the on-page timing measured during the crawl, NOT a Lighthouse run.',
            'They are indicative only: report them as such, do not present them as Lighthouse scores, and state that a Lighthouse/PageSpeed run is still needed for a defensible Core Web Vitals verdict.',
            `LCP ${ip.lcp} · DOM complete ${ip.domComplete} · time to interactive ${ip.ttfb} · on-page score ${ip.onpageScore}`,
            `Failed checks: ${ip.checks.join(', ') || 'none flagged'}`
          ]), `On-page timing fallback: ${hostOf(url)}`);
        }
      } catch { /* nothing further to offer */ }
    }
  }

  // 8) Open-web research (algorithm changelogs, benchmarks, source hunting).
  //    Typically the largest item count on the research agents, and every query
  //    is independent — so this is where concurrency pays most.
  const queries = (plan.searches || []).slice(0, BUDGET.ragQueries);
  if (queries.length && budget > 0) {
    progress(78, `Researching ${queries.length} queries in parallel…`);
    const got = await mapLimit(queries, q => searchWeb(q));
    got.forEach((r, i) => {
      if (budget <= 0) return;
      if (r.ok) pushDocs(`Web research — "${queries[i]}"`, r.value);
      else sources.push(`Search "${queries[i]}": skipped (${r.error})`);
    });
  }

  const result = { text: parts.join('\n\n'), sources };
  cache.set(ck, result);
  // As with the connector snapshot: don't persist a crawl that returned nothing,
  // or a transient Apify failure gets cached for the whole TTL.
  if (result.text) crawlToDb(ck, p.id, result);
  return result;
}

module.exports = { crawlForAgent, crawlSite, crawlHtml, searchWeb, serp, enabled, BUDGET, planFor };
