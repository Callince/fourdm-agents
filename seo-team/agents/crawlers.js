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
const { mapLimit, LIMITS } = require('./pool');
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
// Each plan says exactly which digital assets THAT agent needs scraped.
function planFor(agentKey, p) {
  const brand = p.brand;
  const cat = p.category || '';
  const geo = p.geography || '';
  const comps = (p.competitors || []).slice(0, BUDGET.competitors);
  const scope = (p.scope && typeof p.scope === 'object') ? p.scope : {};
  const engines = (scope.engines && scope.engines.length) ? scope.engines : ['Google'];
  const seedKw = (p.primary_keywords || p.blog_keywords || p.target_keywords || cat || brand)
    .split(/[\n,]+/).map(s => s.trim()).filter(Boolean).slice(0, 3);
  const priority = (scope.priority_urls || '').split(/[\n,\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 6);

  switch (agentKey) {
    case 'brand':
      return {
        sites: [{ label: `${brand} website`, url: p.url, pages: BUDGET.sitePages }],
        compSites: comps.map(c => ({ label: `${c} website`, name: c })),
        searches: [
          `${brand} ${cat} brand story positioning founders`,
          `${brand} reviews customer sentiment complaints`,
          `${cat} category leaders brand positioning ${geo}`,
          `${brand} vs ${comps[0] || cat} comparison`,
          `${cat} audience segments buying behaviour ${geo}`
        ]
      };
    case 'algorithm':
      return {
        searches: [
          'Google core update ranking systems changes 2025 2026 search central',
          'Google helpful content spam policy E-E-A-T update documentation',
          'Google AI Overviews AI Mode ranking citation criteria how to get cited',
          'Bing Webmaster ranking factors IndexNow update 2026',
          `${cat} SEO ranking factors organic growth benchmarks ${geo}`
        ],
        serps: seedKw.slice(0, 2).map(k => ({ q: k, engines }))
      };
    case 'audit_deck':
      return {
        sites: [{ label: `${brand} full site`, url: p.url, pages: BUDGET.sitePages }],
        compSites: comps.map(c => ({ label: `${c} website`, name: c })),
        html: [{ label: `${brand} head/meta/schema`, url: p.url, pages: BUDGET.headPages }],
        serps: seedKw.map(k => ({ q: k, engines })),
        searches: [
          `${cat} SEO benchmarks organic traffic ${geo}`,
          `${comps[0] || cat} SEO strategy content`,
          `${brand} google business profile merchant listing`
        ]
      };
    case 'keyword_planner':
      return {
        sites: [{ label: `${brand} site (for keyword coverage)`, url: p.url, pages: BUDGET.sitePages }],
        compSites: comps.slice(0, 3).map(c => ({ label: `${c} site (keyword coverage)`, name: c })),
        serps: seedKw.map(k => ({ q: k, engines })),
        searches: [
          `${cat} keywords search demand ${geo}`,
          `${cat} people also ask questions ${geo}`,
          `${cat} long tail keywords buyers search`,
          `${scope.local_focus || geo} ${cat} local search`
        ]
      };
    case 'meta_optimiser':
      return {
        html: [
          { label: `${brand} head/meta across pages`, url: p.url, pages: BUDGET.headPages },
          ...comps.slice(0, 2).map(c => ({ label: `${c} head/meta`, name: c, pages: 5 }))
        ],
        serps: seedKw.map(k => ({ q: k, engines })),
        searches: [`${cat} meta title description best practice SERP CTR 2026`]
      };
    case 'technical_audit':
      return {
        html: [
          { label: `${brand} raw HTML / head / weight`, url: p.url, pages: BUDGET.headPages },
          ...comps.slice(0, 2).map(c => ({ label: `${c} raw HTML / head / weight`, name: c, pages: 5 }))
        ],
        lighthouse: [p.url, ...comps.slice(0, 2)],
        instantPages: [p.url, ...priority].filter(Boolean).slice(0, 5),
        searches: [
          'Core Web Vitals INP LCP CLS thresholds 2026 documentation',
          `${cat} website performance benchmarks mobile`
        ]
      };
    case 'wordpress_audit':
      return {
        html: [{ label: `${brand} rendered HTML (theme + plugin footprint)`, url: p.url, pages: BUDGET.headPages }],
        lighthouse: [p.url],
        instantPages: [p.url, ...priority].filter(Boolean).slice(0, 4),
        searches: [
          'WordPress Core Web Vitals unused CSS JS render blocking fix 2026',
          `${(scope.cms || 'WordPress')} performance plugin best practice page speed`
        ]
      };
    case 'schema_audit':
      return {
        html: [
          { label: `${brand} JSON-LD schema`, url: p.url, pages: BUDGET.headPages },
          ...comps.slice(0, 3).map(c => ({ label: `${c} JSON-LD schema`, name: c, pages: 5 }))
        ],
        searches: [
          'Google structured data documentation eligible rich results 2026',
          `${cat} schema markup product organization FAQ rich results`
        ]
      };
    case 'onpage_audit':
      return {
        sites: [{ label: `${brand} every page (content audit)`, url: p.url, pages: BUDGET.sitePages }],
        compSites: comps.map(c => ({ label: `${c} pages (content benchmark)`, name: c })),
        // The raw-HTML pass is what produces the meta ledger, heading map,
        // per-image alt exception list and schema scorecard. Without it this
        // agent is asked for page-by-page tables with only prose to work from.
        html: [
          { label: `${brand} on-page inventory`, url: p.url, pages: BUDGET.headPages },
          ...comps.slice(0, 2).map(c => ({ label: `${c} on-page inventory`, name: c, pages: 5 }))
        ],
        instantPages: [p.url, ...priority].filter(Boolean).slice(0, 6),
        searches: [
          `${cat} E-E-A-T content requirements ${geo}`,
          `${comps[0] || cat} category page product page content structure`
        ]
      };
    case 'offpage_audit':
      return {
        searches: [
          `${cat} industry publications guest post digital PR ${geo}`,
          `${comps[0] || cat} backlinks press coverage`,
          `${cat} directories associations high authority listing ${geo}`,
          `${brand} mentions news coverage ${geo}`,
          `digital PR link building strategy ${cat} 2026`
        ]
      };
    case 'execution':
      return {
        html: [{ label: `${brand} current state (verification pass)`, url: p.url, pages: BUDGET.headPages }],
        instantPages: [p.url, ...priority].filter(Boolean).slice(0, 5),
        searches: [
          `${brand} google business profile listing ${geo}`,
          'Google Merchant Center free listings requirements feed 2026',
          'Google Search Console indexing coverage fix workflow'
        ]
      };
    case 'blog_writer': {
      const topic = p.narrative || cat || brand;
      return {
        serps: [{ q: topic, engines: ['Google'] }],
        searches: [
          `${topic} in depth guide`,
          `${topic} ${geo} data statistics ${new Date().getFullYear()}`,
          `${comps[0] || cat} ${topic} article`,
          `${topic} people also ask questions`
        ],
        sites: p.url ? [{ label: `${brand} site (for internal links + product refs)`, url: p.url, pages: 12 }] : []
      };
    }
    case 'blog_optimiser': {
      const topic = p.narrative || p.target_keywords || cat;
      return {
        blogPages: [p.blog_url].filter(Boolean),
        serps: [{ q: topic, engines: ['Google'] }],
        searches: [
          `${topic} top ranking article analysis`,
          `${topic} latest data ${new Date().getFullYear()}`
        ]
      };
    }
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

  /* 1+2) Deep site crawls — the brand's estate and every competitor's.

     These were three sequential loops, and an Apify crawl of one site takes
     around a minute: measured on 2026-08-22, aidaindia.org alone took 67s while
     every other site waited its turn. They are entirely independent of each
     other, so they now run together under a small concurrency cap (each actor
     run spins up a container, so the cap stays low). Results are folded back in
     INPUT ORDER, so the brand's own site still leads the section exactly as
     before and the output is byte-identical to the serial version. */
  const crawlJobs = [
    ...(plan.sites || []).filter(s => s.url).map(s => ({ label: s.label, url: s.url, pages: s.pages })),
    ...(plan.compSites || []).map(c => ({ label: c.label, name: c.name, pages: BUDGET.compSitePages }))
  ];
  if (crawlJobs.length && budget > 0) {
    progress(24, `Apify: crawling ${crawlJobs.length} site(s), ${LIMITS.crawl} at a time…`);
    let done = 0;
    const crawled = await mapLimit(crawlJobs, LIMITS.crawl, async (job) => {
      try {
        const url = job.url || await resolveSite(p, job.name);
        if (!url) return { job, err: 'no website could be resolved' };
        const docs = await crawlSite(url, job.pages);
        progress(24, `Apify: crawled ${++done}/${crawlJobs.length} — ${hostOf(url) || job.label}`);
        return { job, docs };
      } catch (e) { return { job, err: e.message }; }
    });
    for (const r of crawled) {
      if (!r) continue;
      if (r.err) { sources.push(`${r.job.label}: crawl skipped (${r.err})`); continue; }
      pushDocs(r.job.label, r.docs);
    }
  }

  // 3) Raw-HTML crawls — <head>, meta, canonical, hreflang, JSON-LD, page weight.
  // Raw-HTML crawls fan out the same way — resolve and fetch concurrently, then
  // render each result in input order.
  const htmlJobs = await mapLimit(plan.html || [], LIMITS.crawl, async (h) => {
    try {
      const url = h.url || await resolveSite(p, h.name);
      if (!url) return null;
      const pages = await crawlHtml(url, h.pages || BUDGET.headPages);
      return pages.length ? { h, url, pages } : null;
    } catch (e) { sources.push(`${h.label}: HTML crawl skipped (${e.message})`); return null; }
  });
  for (const jobres of htmlJobs) {
    if (budget <= 0) break;
    if (!jobres) continue;
    { const h = jobres.h, url = jobres.url, pages = jobres.pages;
      progress(38, `Apify: raw HTML for ${hostOf(url) || h.label} (${pages.length} pages)`);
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
    }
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

  // 5) Live SERPs — who ranks, and which SERP features fire, per engine in scope.
  for (const s of (plan.serps || [])) {
    if (budget <= 0) break;
    for (const eng of (s.engines || ['Google']).slice(0, 3)) {
      const engine = String(eng).toLowerCase();
      try {
        progress(50, `SERP: "${String(s.q).slice(0, 40)}" on ${eng}…`);
        // Google/other → Apify SERP scraper; Bing & Yahoo → DataForSEO's Bing index.
        if (engine === 'google') {
          const r = await serp(s.q, cc);
          if (r.organic.length) {
            push(`Google SERP — "${s.q}" (${cc})`, lines([
              `SERP features present: ${r.features.join(', ') || 'none detected'}`,
              ...r.organic.slice(0, 10).map(o => `  #${o.position} ${o.title} — ${o.url}\n     ${o.snippet || ''}`),
              r.paa.length ? `People Also Ask: ${r.paa.join(' | ')}` : ''
            ]), `Google SERP: "${s.q}"`);
          }
        } else if (data.hasDFS()) {
          const r = await data.serpOrganic(s.q, loc, engine === 'yahoo' ? 'bing' : engine);
          if (r.organic.length) {
            push(`${eng} SERP — "${s.q}"${engine === 'yahoo' ? ' (Yahoo is served by the Bing index)' : ''}`,
              lines([
                `SERP features present: ${r.features.join(', ') || 'none detected'}`,
                ...r.organic.slice(0, 10).map(o => `  #${o.position} ${o.title} — ${o.url}\n     ${o.snippet || ''}`)
              ]), `${eng} SERP: "${s.q}"`);
          }
        }
      } catch (e) { sources.push(`SERP "${s.q}" on ${eng}: skipped (${e.message})`); }
    }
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
  // Lighthouse is a task-based poll that can take a minute per audit, and the
  // mobile and desktop runs for a URL are wholly independent — as are the URLs.
  // Serially that was minutes of waiting; concurrently it is one wait.
  if (data.hasDFS() && (plan.lighthouse || []).length && budget > 0) {
    const jobs = [];
    for (const url of plan.lighthouse) {
      if (!url) continue;
      for (const strategy of ['mobile', 'desktop']) jobs.push({ url, strategy });
    }
    progress(66, `Lighthouse: ${jobs.length} audit(s) across ${plan.lighthouse.length} URL(s), ${LIMITS.light * 2} at a time…`);
    const results = await mapLimit(jobs, LIMITS.light * 2, async ({ url, strategy }) => {
      try { return { url, strategy, lh: await data.dfsLighthouse(url, strategy) }; }
      catch (e) { return { url, strategy, err: e.message }; }
    });
    for (const r of results) {
      if (!r) continue;
      if (r.err || !r.lh) { sources.push(`Lighthouse ${r.strategy} ${hostOf(r.url)}: skipped (${r.err || 'no data'})`); continue; }
      const lh = r.lh;
      push(`Core Web Vitals — ${hostOf(r.url)} (${r.strategy})`, lines([
        `Scores: performance ${lh.performance} · SEO ${lh.seo} · accessibility ${lh.accessibility} · best practices ${lh.bestPractices}`,
        `LCP ${lh.lcp} · CLS ${lh.cls} · TBT ${lh.tbt} · FCP ${lh.fcp} · Speed Index ${lh.si}`,
        `Opportunities: unused CSS ${lh.unusedCss} · unused JS ${lh.unusedJs} · next-gen images ${lh.nextGenImages} · text compression ${lh.textCompression}`
      ]), `Lighthouse ${r.strategy}: ${hostOf(r.url)}`);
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

  // 8) Open-web research (algorithm changelogs, benchmarks, PR targets).
  for (const q of (plan.searches || []).slice(0, BUDGET.ragQueries)) {
    if (budget <= 0) break;
    try {
      progress(78, `Researching: ${String(q).slice(0, 48)}…`);
      pushDocs(`Web research — "${q}"`, await searchWeb(q));
    } catch (e) { sources.push(`Search "${q}": skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), sources };
  cache.set(ck, result);
  // As with the connector snapshot: don't persist a crawl that returned nothing,
  // or a transient Apify failure gets cached for the whole TTL.
  if (result.text) crawlToDb(ck, p.id, result);
  return result;
}

module.exports = { crawlForAgent, crawlSite, crawlHtml, searchWeb, serp, enabled, BUDGET, planFor };
