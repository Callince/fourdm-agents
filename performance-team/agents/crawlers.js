// Per-agent web crawling. Every agent gets its own crawl plan so the model
// receives the actual digital assets it needs to reason about — not a generic
// blob. Three Apify crawlers do the work (all verified against their live input
// schemas):
//
//   • apify/website-content-crawler  — deep site crawl → clean Markdown, the
//     canonical "feed an LLM a whole website" crawler.
//   • apify/rag-web-browser          — Google search + scrape top N results →
//     Markdown. Used for open-web evidence (reviews, news, ad intel, creators).
//   • apify/google-search-scraper    — raw SERP when we need the result list
//     itself rather than page content.
//
// Everything is capped and memoized per (project, updated_at, agent) so a run
// never re-crawls, and the whole layer no-ops without an Apify token.
const { getSetting } = require('../db');
const { apifyRunSync, scrapePlatform, scrapeAdLibrary, platformKey } = require('./data');

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
const enabled = () => !!apifyToken();

const WCC = () => getSetting('apify_actor_website_crawler') || 'apify/website-content-crawler';
const RAG = () => getSetting('apify_actor_rag_browser') || 'apify/rag-web-browser';
const SERP = () => getSetting('apify_actor_serp') || 'apify/google-search-scraper';

// ---- budget ------------------------------------------------------------------
// Crawling is billable, so every plan is bounded. These are per-agent ceilings.
const BUDGET = {
  sitePages: 18,        // pages per deep site crawl
  compSitePages: 6,     // pages per competitor site
  ragResults: 4,        // pages per open-web search
  ragQueries: 5,        // searches per agent
  competitors: 4,       // competitors crawled per agent
  charsPerDoc: 6000,    // chars kept per crawled document
  charsPerAgent: 60000  // total crawl text injected into one agent
};

const clip = (s, n) => { const t = String(s || '').replace(/\n{3,}/g, '\n\n').trim(); return t.length > n ? t.slice(0, n) + ' …[truncated]' : t; };
// Platform names from a free-text scope box. 'none' means the channel is out of
// scope, so it yields no names — otherwise we'd have paid Apify to search the web
// for a marketplace literally called "No Need any Quick Commerce plan".
const scopeNames = v => {
  const s = String(v || '').trim();
  if (!s || s.toLowerCase() === 'none') return [];
  return s.split(/[,\n]+/).map(x => x.trim()).filter(Boolean);
};
const hostOf = u => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname; } catch { return ''; } };
const normUrl = u => { if (!u) return ''; return /^https?:\/\//i.test(u) ? u : `https://${u}`; };

// ---- primitives --------------------------------------------------------------
// Deep-crawl a site into Markdown documents.
async function crawlSite(url, maxPages = BUDGET.sitePages) {
  if (!enabled() || !url) return [];
  const items = await apifyRunSync(WCC(), {
    startUrls: [{ url: normUrl(url) }],
    crawlerType: 'playwright:adaptive',
    maxCrawlPages: maxPages,
    maxCrawlDepth: 2,
    maxResults: maxPages,
    saveMarkdown: true,
    htmlTransformer: 'readableText',
    removeCookieWarnings: true,
    blockMedia: true,
    respectRobotsTxtFile: true,          // ethical scraping
    proxyConfiguration: { useApifyProxy: true }
  }, 240000);
  return items.map(i => ({
    url: i.url || '',
    title: i.metadata?.title || i.title || '',
    text: clip(i.markdown || i.text || '', BUDGET.charsPerDoc)
  })).filter(d => d.text);
}

// Search the open web and return the scraped pages as Markdown.
async function searchWeb(query, maxResults = BUDGET.ragResults) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(RAG(), {
    query,
    maxResults,
    outputFormats: ['markdown'],
    scrapingTool: 'raw-http',
    htmlTransformer: 'readableText',
    removeCookieWarnings: true,
    requestTimeoutSecs: 60,
    proxyConfiguration: { useApifyProxy: true }
  }, 180000);
  return items.map(i => ({
    url: i.metadata?.url || i.url || '',
    title: i.metadata?.title || i.title || '',
    text: clip(i.markdown || i.text || '', BUDGET.charsPerDoc)
  })).filter(d => d.text);
}

// Raw SERP — the result list itself (who ranks, which ads show).
async function serp(query, countryCode = 'us', pages = 1) {
  if (!enabled() || !query) return [];
  const items = await apifyRunSync(SERP(), {
    queries: query, maxPagesPerQuery: pages, countryCode,
    resultsPerPage: 10, focusOnPaidAds: false
  }, 120000);
  const out = [];
  for (const page of items) {
    for (const r of (page.organicResults || [])) out.push({ type: 'organic', title: r.title, url: r.url, snippet: r.description });
    for (const a of (page.paidResults || [])) out.push({ type: 'ad', title: a.title, url: a.url, snippet: a.description });
  }
  return out;
}

// ---- per-agent crawl plans ---------------------------------------------------
// Each plan returns { blocks: [{label, docs|lines}], sources: [] }.
const countryOf = geo => (String(geo || '').toLowerCase().includes('india') ? 'in' : 'us');

function planFor(agentKey, p) {
  const brand = p.brand;
  const cat = p.category || '';
  const geo = p.geography || '';
  const comps = (p.competitors || []).slice(0, BUDGET.competitors);
  const plats = (p.platforms || []).slice(0, 6);

  switch (agentKey) {
    case 'brand_research':
      return {
        sites: [{ label: `${brand} website`, url: p.url, pages: BUDGET.sitePages }],
        compSites: comps.map(c => ({ label: `${c} website`, name: c })),
        searches: [
          `${brand} ${cat} company profile founders history`,
          `${brand} reviews complaints customer feedback`,
          `${brand} vs ${comps[0] || cat} comparison`,
          `${cat} market share leaders ${geo}`,
          `${brand} news funding expansion ${geo}`
        ]
      };
    case 'audit_brand':
      return {
        sites: [{ label: `${brand} site (landing & conversion paths)`, url: p.url, pages: BUDGET.sitePages }],
        adLibraries: [brand],
        searches: [
          `${brand} advertising campaign ${geo}`,
          `${brand} offers discount promotion`,
          `${cat} average CPC CPM conversion rate benchmarks ${geo}`
        ]
      };
    case 'audit_comp':
      return {
        compSites: comps.map(c => ({ label: `${c} website`, name: c })),
        adLibraries: comps,
        searches: comps.slice(0, 3).map(c => `${c} advertising campaign strategy ${geo}`)
          .concat([`${cat} competitor advertising spend benchmarks ${geo}`])
      };
    case 'algorithm':
      return {
        searches: [
          'Google Ads algorithm ad rank changes 2025 2026 update',
          'Meta ads delivery algorithm Andromeda learning phase changes',
          'YouTube ads auction ranking algorithm update',
          `${plats.slice(0, 2).join(' ')} ads algorithm ranking signals update`,
          'programmatic DSP bidding algorithm changes privacy signal loss'
        ]
      };
    case 'objective':
      return { searches: [`${cat} marketing funnel conversion rate benchmarks ${geo}`, `${cat} customer acquisition cost benchmarks ${geo}`] };
    case 'strategy':
      return {
        searches: [
          `${cat} performance marketing strategy ${geo} case study`,
          `${cat} media mix budget allocation benchmarks`,
          `${brand} ${cat} audience targeting ${geo}`
        ]
      };
    case 'retargeting':
      return { searches: [`${cat} retargeting strategy benchmarks conversion`, `${cat} abandoned cart remarketing benchmarks ${geo}`] };
    case 'media_plan':
      return { searches: [`${cat} advertising seasonality calendar ${geo}`, `${cat} digital ad rates ${geo} ${new Date().getFullYear()}`] };
    case 'marketplace': {
      // The brief names the marketplaces in the Planning Requirement; fall back
      // to the majors when it doesn't.
      const named = scopeNames(p.planning && p.planning.marketplace);
      const mps = (named.length ? named : ['Amazon', 'Flipkart']).slice(0, 3);
      return {
        searches: [
          `${brand} ${cat} ${mps[0] || 'Amazon'} listing reviews rating`,
          `${comps[0] || cat} ${mps[0] || 'Amazon'} best seller ${cat}`,
          `${mps.join(' ')} advertising ad types sponsored products ${geo}`,
          'Amazon A9 A10 ranking algorithm change sponsored products update',
          `${cat} marketplace ACOS TACOS ROAS benchmarks ${geo}`
        ]
      };
    }
    case 'quickcom': {
      const named = scopeNames(p.planning && p.planning.quickcom);
      const qs = (named.length ? named : ['Blinkit', 'Zepto', 'Instamart']).slice(0, 3);
      return {
        searches: [
          `${brand} ${cat} ${qs.join(' ')} availability listing`,
          `${comps[0] || cat} quick commerce ${qs[0] || 'Blinkit'} ${cat}`,
          `${qs.join(' ')} ads platform ad types sponsored ${geo}`,
          `quick commerce advertising ROAS benchmarks ${cat} ${geo}`,
          `${qs[0] || 'Blinkit'} ${qs[1] || 'Zepto'} algorithm ranking dark store availability change`
        ]
      };
    }
    case 'influencer':
      return {
        searches: [
          `top ${cat} influencers ${geo} instagram`,
          `${cat} youtube creators ${geo} subscribers`,
          `${cat} micro influencers ${geo} engagement rate`,
          `influencer marketing rates ${geo} ${cat}`,
          `${comps[0] || cat} influencer campaign ${geo}`
        ],
        socialProfiles: true
      };
    default:
      return {};
  }
}

// ---- runner ------------------------------------------------------------------
const cache = new Map();   // `${projectId}:${updated_at}:${agent}` → { text, sources }

async function crawlForAgent(agentKey, p, progress = () => {}) {
  if (!enabled()) return { text: '', sources: [] };
  const ck = `${p.id}:${p.updated_at || ''}:${agentKey}`;
  if (cache.has(ck)) return cache.get(ck);

  const plan = planFor(agentKey, p);
  const cc = countryOf(p.geography);
  const parts = [];
  const sources = [];
  let budget = BUDGET.charsPerAgent;

  const push = (label, docs) => {
    if (!docs.length || budget <= 0) return;
    const body = docs.map(d => `[${d.title || d.url}] ${d.url}\n${d.text}`).join('\n\n');
    const block = `### ${label}\n${clip(body, Math.min(budget, BUDGET.charsPerAgent))}`;
    parts.push(block);
    budget -= block.length;
    sources.push(`${label} (${docs.length} page${docs.length > 1 ? 's' : ''}, crawled)`);
  };

  // 1) Deep site crawls (the brand's own digital estate).
  for (const s of (plan.sites || [])) {
    if (!s.url || budget <= 0) continue;
    try {
      progress(22, `Crawling ${hostOf(s.url) || s.label}…`);
      push(s.label, await crawlSite(s.url, s.pages));
    } catch (e) { sources.push(`${s.label}: crawl skipped (${e.message})`); }
  }

  // 2) Competitor sites — resolve each competitor's site from its handles or a
  //    search, then crawl it shallowly.
  for (const c of (plan.compSites || [])) {
    if (budget <= 0) break;
    try {
      const known = (p.competitor_handles || {})[c.name] || {};
      let url = known.website;
      if (!url) {
        const hits = await searchWeb(`${c.name} official site`, 1);
        url = hits[0] && hits[0].url;
      }
      if (!url) continue;
      progress(34, `Crawling ${hostOf(url) || c.name}…`);
      push(c.label, await crawlSite(url, BUDGET.compSitePages));
    } catch (e) { sources.push(`${c.label}: crawl skipped (${e.message})`); }
  }

  // 3) Open-web research (reviews, news, benchmarks, platform changelogs).
  for (const q of (plan.searches || []).slice(0, BUDGET.ragQueries)) {
    if (budget <= 0) break;
    try {
      progress(48, `Researching: ${q.slice(0, 48)}…`);
      push(`Web research — "${q}"`, await searchWeb(q));
    } catch (e) { sources.push(`Search "${q}": skipped (${e.message})`); }
  }

  // 4) Live ad observation (what is actually running right now).
  for (const b of (plan.adLibraries || []).slice(0, 4)) {
    if (budget <= 0) break;
    try {
      progress(62, `Observing live ads for ${b}…`);
      const s = await scrapeAdLibrary(b, cc.toUpperCase());
      if (s) { parts.push(`### Live ads — ${b}\n${s}`); sources.push(`Ad library: ${b}`); }
    } catch (e) { sources.push(`Ad library ${b}: skipped (${e.message})`); }
  }

  // 5) Social profiles (influencer agent: the brand's own creator surfaces).
  if (plan.socialProfiles) {
    const handles = p.social_handles && typeof p.social_handles === 'object' ? p.social_handles : {};
    const lines = [];
    for (const [k, v] of Object.entries(handles).slice(0, 4)) {
      const key = platformKey(k) || k;
      try { const s = await scrapePlatform(key, v); if (s) lines.push(`  - ${k}: ${s}`); }
      catch { /* skip */ }
    }
    if (lines.length) { parts.push(`### Brand social profiles\n${lines.join('\n')}`); sources.push('Social profile scrape'); }
  }

  // 6) SERP shape for the search-facing agents.
  if (agentKey === 'audit_brand' || agentKey === 'audit_comp') {
    try {
      const q = agentKey === 'audit_brand' ? `${p.brand} ${p.category || ''}`.trim() : `${p.category || p.brand}`.trim();
      const rows = await serp(q, cc);
      if (rows.length) {
        parts.push(`### SERP for "${q}" (${cc})\n` + rows.slice(0, 15)
          .map(r => `  - [${r.type}] ${r.title} — ${r.url}`).join('\n'));
        sources.push(`SERP: "${q}"`);
      }
    } catch (e) { sources.push(`SERP: skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), sources };
  cache.set(ck, result);
  return result;
}

module.exports = { crawlForAgent, crawlSite, searchWeb, serp, enabled, BUDGET, planFor, scopeNames };
