// Per-agent web crawling. Every agent gets its own crawl plan, so the model
// receives the actual material it needs to reason about rather than a generic
// blob — and, for this app, so its claims about Reddit come from Reddit and from
// Reddit's own documentation rather than from training data.
//
// Sources:
//   • Reddit's own API               — the communities themselves: real sizes, real
//     post scores, where a term's conversation concentrates (via data.js →
//     agents/reddit.js). Free, and gated independently of Apify.
//   • apify/website-content-crawler  — deep site crawl → clean Markdown. Used on
//     the brand's own site, and on Reddit's help, policy and advertiser
//     documentation, which is the primary source for the algorithm agent.
//   • apify/rag-web-browser          — search + scrape top N results → Markdown.
//     Open-web evidence: practitioner teardowns, moderator write-ups, the ranking
//     changes Reddit did not announce.
//
// Everything is capped and memoised per (project, updated_at, agent) so a run
// never re-crawls, and each half no-ops without its own credential.
const { getSetting } = require('../db');
const { apifyRunSync, searchReddit, scrapeSubreddit, stripPrefix } = require('./data');

const reddit = require('./reddit');

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
// Two independent capabilities, and they are gated separately on purpose. The
// Reddit reads work on a free Reddit app alone; the site, documentation and
// open-web crawls need Apify. A user with only Reddit credentials should still
// get the Reddit half rather than nothing at all.
const canReddit = () => reddit.hasOAuth() || !!apifyToken();
const canCrawl = () => !!apifyToken();
const enabled = () => canReddit() || canCrawl();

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
  subreddits: 4,        // communities read per agent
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

// Reddit's own published rules and mechanics. The algorithm and rules agents are
// required to be factual about a platform that documents most of what it does;
// reading the documentation is cheaper and more reliable than inferring it.
const REDDIT_DOCS = [
  'https://support.reddithelp.com/hc/en-us/categories/360003246511',   // Reddit help centre
  'https://www.redditinc.com/policies/content-policy',                 // content policy
  'https://redditforbusiness.com/help'                                 // advertiser documentation
];

// ---- per-agent crawl plans ---------------------------------------------------
function planFor(agentKey, p) {
  const brand = p.brand;
  const cat = p.category || '';
  const geo = p.geography || '';
  const comps = (p.competitors || []).slice(0, BUDGET.competitors);
  const subs = ((p.reddit_presence || {}).subreddits || []).slice(0, BUDGET.subreddits);

  switch (agentKey) {
    case 'brand':
      return {
        sites: [{ label: `${brand} website`, url: p.url, pages: BUDGET.sitePages }],
        redditSearches: [brand, `${brand} review`, cat, ...comps].filter(Boolean),
        subreddits: subs,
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
        docs: REDDIT_DOCS,
        searches: [
          'Reddit ranking algorithm how posts are sorted hot best top explained',
          'Reddit algorithm change 2026 feed ranking update',
          'Reddit shadowban spam filter automod removal reasons explained',
          'Reddit karma account age posting restrictions subreddit requirements',
          'Reddit ads auction bidding delivery how it works advertiser guide',
          `${cat} discussion on Reddit which subreddits are active`
        ]
      };

    case 'rules':
      return {
        docs: [REDDIT_DOCS[1]],
        redditSearches: [`${cat} self promotion`, `${brand}`].filter(Boolean),
        subreddits: subs.slice(0, 2),
        searches: [
          'Reddit self promotion rules 90/10 rule brand marketing guidelines',
          'brands banned from Reddit astroturfing backlash case study',
          'Reddit AMA brand best practice what works',
          'Reddit promoted post conversation ads format best practice',
          'subreddit moderator rules brand participation what gets removed'
        ]
      };

    case 'strategy':
      return {
        redditSearches: [cat, `best ${cat}`, ...comps].filter(Boolean),
        subreddits: subs,
        searches: [
          `${cat} brand Reddit marketing case study results`,
          `${comps[0] || cat} Reddit presence community strategy`,
          `Reddit advertising cost CPM CPC benchmarks ${geo || 'India'} 2026`,
          `Reddit community building brand share of voice measurement`
        ]
      };

    case 'execution':
      return {
        searches: [
          'Reddit posting frequency best time to post engagement data',
          'Reddit community management daily workflow moderation engagement',
          `${cat} content calendar Reddit engagement cadence`
        ]
      };

    case 'verify':
      return {
        searches: [
          'Reddit user statistics daily active users 2026 official',
          `Reddit advertising benchmark CPM CTR ${geo || 'India'} published data`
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

  // 1) Reddit itself — what the platform is actually saying about this brand,
  //    these competitors and this category, right now.
  for (const q of (plan.redditSearches || []).slice(0, 4)) {
    if (budget <= 0) break;
    try {
      progress(20, `Reading Reddit for "${String(q).slice(0, 40)}"…`);
      pushText(`Reddit — "${q}"`, await searchReddit(q));
    } catch (e) { sources.push(`Reddit "${q}": skipped (${e.message})`); }
  }

  // 2) The specific communities this brief plays in.
  for (const sub of (plan.subreddits || []).slice(0, BUDGET.subreddits)) {
    if (budget <= 0) break;
    try {
      progress(26, `Reading r/${stripPrefix(sub)}…`);
      pushText(`Community — r/${stripPrefix(sub)}`, await scrapeSubreddit(sub));
    } catch (e) { sources.push(`r/${stripPrefix(sub)}: skipped (${e.message})`); }
  }

  // 3) Reddit's own published documentation — the factual base for the
  //    algorithm and rules agents.
  for (const url of (plan.docs || [])) {
    if (budget <= 0) break;
    try {
      progress(32, `Reading ${hostOf(url)} documentation…`);
      push(`Reddit documentation — ${hostOf(url)}`, await crawlSite(url, BUDGET.docPages));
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

module.exports = { crawlForAgent, crawlSite, searchWeb, enabled, canReddit, canCrawl, BUDGET, planFor, REDDIT_DOCS };
