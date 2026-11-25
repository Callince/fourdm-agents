// Per-agent web crawling. Every agent gets its own crawl plan, so the model
// receives the actual material it needs to reason about rather than a generic
// blob — and, for this app, so its claims about Quora come from Quora and from
// Quora's own documentation rather than from training data.
//
// Sources:
//   • Quora's own API               — the communities themselves: real sizes, real
//     post scores, where a term's conversation concentrates (via data.js →
//     agents/quora.js). Free, and gated independently of Apify.
//   • apify/website-content-crawler  — deep site crawl → clean Markdown. Used on
//     the brand's own site, and on Quora's help, policy and advertiser
//     documentation, which is the primary source for the algorithm agent.
//   • apify/rag-web-browser          — search + scrape top N results → Markdown.
//     Open-web evidence: practitioner teardowns, Space-owner write-ups, the ranking
//     changes Quora did not announce.
//
// Everything is capped and memoised per (project, updated_at, agent) so a run
// never re-crawls, and each half no-ops without its own credential.
const { getSetting } = require('../db');
const { apifyRunSync, searchQuora, scrapeCommunity, stripPrefix } = require('./data');

const quora = require('./quora');
const qref = require('./qref');

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
// Two independent capabilities, and they are gated separately on purpose. The
// Quora reads work on a free Quora app alone; the site, documentation and
// open-web crawls need Apify. A user with only Quora credentials should still
// get the Quora half rather than nothing at all.
const canQuora = () => quora.hasAccess() || !!apifyToken();
const canCrawl = () => !!apifyToken();
const enabled = () => canQuora() || canCrawl();

const WCC = () => getSetting('apify_actor_website') || 'apify/website-content-crawler';
const RAG = () => getSetting('apify_actor_search') || 'apify/rag-web-browser';

// ---- budget ------------------------------------------------------------------
// Crawling is billable, so every plan is bounded. These are per-agent ceilings.
const BUDGET = {
  sitePages: 14,        // pages per deep site crawl
  docPages: 20,         // pages of platform documentation
  ragResults: 4,        // pages per open-web search
  ragQueries: 6,        // searches per agent
  competitors: 3,       // competitors read per agent
  communities: 4,        // communities read per agent
  charsPerDoc: 6000,    // chars kept per crawled document
  charsPerAgent: 60000  // total crawl text injected into one agent
};

const clip = (s, n) => { const t = String(s || '').replace(/\n{3,}/g, '\n\n').trim(); return t.length > n ? t.slice(0, n) + ' …[truncated]' : t; };
const hostOf = u => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname; } catch { return ''; } };
const normUrl = u => { if (!u) return ''; return /^https?:\/\//i.test(u) ? u : `https://${u}`; };

// ---- primitives --------------------------------------------------------------
async function crawlSite(url, maxPages = BUDGET.sitePages) {
  if (!canCrawl() || !url) return [];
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

async function searchWeb(query, maxResults = BUDGET.ragResults) {
  if (!canCrawl() || !query) return [];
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

// Quora's own published rules and mechanics. The algorithm and rules agents are
// required to be factual about a platform that documents most of what it does;
// reading the documentation is cheaper and more reliable than inferring it.
const QUORA_DOCS = [
  // Verified 2026-09-06. These return 403 to a plain fetch because Quora blocks
  // unauthenticated bots — which is exactly why they are crawled through Apify's
  // proxy rather than fetched directly. The paths themselves are real; the
  // Reddit-era equivalents (support.reddithelp.com, redditinc.com) have no Quora
  // counterpart and must never be guessed at by analogy.
  'https://help.quora.com/hc/en-us',              // Quora Help Centre
  'https://www.quora.com/about/policies',         // policies index
  'https://www.quora.com/about/bnbr',             // Be Nice, Be Respectful — the core moderation doctrine
  'https://business.quora.com/'                   // advertiser documentation (Quora Ads)
];

// ---- per-agent crawl plans ---------------------------------------------------
function planFor(agentKey, p) {
  const brand = p.brand;
  const cat = p.category || '';
  const geo = p.geography || '';
  const comps = (p.competitors || []).slice(0, BUDGET.competitors);
  const subs = ((p.quora_presence || {}).communities || []).slice(0, BUDGET.communities);

  switch (agentKey) {
    case 'brand':
      return {
        sites: [{ label: `${brand} website`, url: p.url, pages: BUDGET.sitePages }],
        quoraSearches: [brand, `${brand} review`, cat, ...comps].filter(Boolean),
        communities: subs,
        searches: [
          `${brand} ${cat} company profile positioning`,
          `${brand} reviews complaints customer sentiment`,
          `${cat} category trends ${geo || 'India'} 2026`,
          `${cat} global trends digital 2026`,
          `${comps[0] || cat} vs ${brand} comparison`,
          `${cat} audience behaviour online communities`
        ]
      };

    case 'algorithm':
      return {
        docs: QUORA_DOCS,
        searches: [
          'Quora answer ranking how answers are ordered within a question explained',
          'Quora algorithm change 2026 feed ranking update',
          'Quora answer collapse why answers get collapsed moderation explained',
          'Quora credentials how author credential affects answer visibility',
          'Quora Digest email how answers are selected for the digest',
          'Quora SEO how Quora question pages rank in Google organic traffic',
          'Quora Spaces algorithm distribution followers reach explained',
          'Quora Ads auction bidding Promoted Answers targeting advertiser guide',
          `${cat} questions on Quora which topics and Spaces are active`
        ]
      };

    case 'rules':
      return {
        docs: [QUORA_DOCS[1]],
        quoraSearches: [`${cat} self promotion`, `${brand}`].filter(Boolean),
        communities: subs.slice(0, 2),
        searches: [
          'Quora BNBR policy Be Nice Be Respectful what violates it',
          'Quora self promotion spam policy brand marketing guidelines links',
          'brands caught astroturfing on Quora sockpuppet backlash case study',
          'Quora answer collapsed for promotional content how to avoid',
          'Quora Space owner rules brand participation what gets removed',
          'Quora Promoted Answers format best practice advertiser'
        ]
      };

    case 'strategy':
      return {
        quoraSearches: [cat, `best ${cat}`, ...comps].filter(Boolean),
        communities: subs,
        searches: [
          `${cat} brand Quora marketing case study results`,
          `${comps[0] || cat} Quora presence community strategy`,
          `Quora advertising cost CPM CPC benchmarks ${geo || 'India'} 2026`,
          `Quora community building brand share of voice measurement`
        ]
      };

    case 'execution':
      return {
        searches: [
          'Quora answering cadence how often to answer engagement data',
          'Quora Space management daily workflow moderation engagement',
          'Quora answer request A2A how to use for distribution',
          `${cat} content calendar Quora answering cadence`
        ]
      };

    case 'verify':
      return {
        searches: [
          'Quora monthly active users statistics 2026 official',
          'Quora traffic from Google organic share published data',
          `Quora Ads benchmark CPM CTR ${geo || 'India'} published data`
        ]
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
  const pushText = (label, text) => {
    if (!text || budget <= 0) return;
    const block = `### ${label}\n${clip(text, Math.min(budget, 12000))}`;
    parts.push(block); budget -= block.length; sources.push(label);
  };

  // 1) Quora itself — what the platform is actually saying about this brand,
  //    these competitors and this category, right now.
  for (const q of (plan.quoraSearches || []).slice(0, 4)) {
    if (budget <= 0) break;
    try {
      progress(20, `Reading Quora for "${String(q).slice(0, 40)}"…`);
      pushText(`Quora — "${q}"`, await searchQuora(q));
    } catch (e) { sources.push(`Quora "${q}": skipped (${e.message})`); }
  }

  // 2) The specific communities this brief plays in.
  for (const sub of (plan.communities || []).slice(0, BUDGET.communities)) {
    if (budget <= 0) break;
    try {
      const _ref = qref.asRef(sub);
      progress(26, `Reading ${qref.label(_ref)}…`);
      pushText(`Community — ${qref.label(_ref)}`, await scrapeCommunity(_ref.name, _ref.kind));
    } catch (e) { sources.push(`${qref.label(qref.asRef(sub))}: skipped (${e.message})`); }
  }

  // 3) Quora's own published documentation — the factual base for the
  //    algorithm and rules agents.
  for (const url of (plan.docs || [])) {
    if (budget <= 0) break;
    try {
      progress(32, `Reading ${hostOf(url)} documentation…`);
      push(`Quora documentation — ${hostOf(url)}`, await crawlSite(url, BUDGET.docPages));
    } catch (e) { sources.push(`${hostOf(url)}: crawl skipped (${e.message})`); }
  }

  // 4) The brand's own digital estate.
  for (const s of (plan.sites || [])) {
    if (!s.url || budget <= 0) continue;
    try {
      progress(36, `Crawling ${hostOf(s.url) || s.label}…`);
      push(s.label, await crawlSite(s.url, s.pages));
    } catch (e) { sources.push(`${s.label}: crawl skipped (${e.message})`); }
  }

  // 5) Open-web research — practitioner evidence, changelogs, case studies.
  for (const q of (plan.searches || []).slice(0, BUDGET.ragQueries)) {
    if (budget <= 0) break;
    try {
      progress(46, `Researching: ${q.slice(0, 48)}…`);
      push(`Web research — "${q}"`, await searchWeb(q));
    } catch (e) { sources.push(`Search "${q}": skipped (${e.message})`); }
  }

  const result = { text: parts.join('\n\n'), sources };
  cache.set(ck, result);
  return result;
}

module.exports = { crawlForAgent, crawlSite, searchWeb, enabled, canQuora, canCrawl, BUDGET, planFor, QUORA_DOCS };
