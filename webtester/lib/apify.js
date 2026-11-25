// Apify — cloud crawling for the pages a plain HTTP crawler cannot see.
//
// The built-in inventory crawler reads raw HTML, so on a site whose pages are
// rendered by JavaScript it finds a near-empty shell and few links. Apify's
// Website Content Crawler runs a real browser in the cloud (behind Apify's
// proxy pool), renders every page, and returns each URL with its title,
// status, depth and text. Its results are merged into the inventory, marked
// `via: apify`, so the architecture map covers the pages a browser can reach.
//
// Runs only when an Apify token is configured AND the audit ticks "Apify cloud
// crawl". It is billed to the user's Apify account, so it is capped by pages
// and by time. The run is started asynchronously and watched: when the time
// cap is reached it is ABORTED and every page it had already rendered is kept
// (a synchronous run that times out returns nothing — 5 minutes lost).
const { request } = require('./net');
const config = require('./config');
const cancel = require('./cancel');

const API = 'https://api.apify.com/v2';
const auth = token => ({ Authorization: `Bearer ${token}` });

async function crawl(url, { maxPages = 150, maxSeconds = 240, onLog = () => {} } = {}) {
  const token = config.get('apify_token');
  if (!token) throw new Error('No Apify token configured');
  const actor = (config.get('apify_actor_website_crawler') || 'apify~website-content-crawler').replace('/', '~');
  const input = {
    startUrls: [{ url }], maxCrawlPages: maxPages, maxCrawlDepth: 20, crawlerType: 'playwright:adaptive',
    saveMarkdown: false, saveHtml: false, htmlTransformer: 'readableText', readableTextCharThreshold: 100,
    respectRobotsTxtFile: true, proxyConfiguration: { useApifyProxy: true }, removeCookieWarnings: true
  };
  const start = await request(`${API}/acts/${actor}/runs?timeout=${Math.round(maxSeconds + 60)}`, {
    method: 'POST', body: JSON.stringify(input), as: 'json', timeout: 30000, headers: { ...auth(token), 'Content-Type': 'application/json' }
  });
  const run = start.json && start.json.data;
  if (start.status >= 400 || !run) throw new Error(`Apify HTTP ${start.status}: ${(start.body || '').slice(0, 200)}`);
  const t0 = Date.now();
  let status = run.status, aborted = false;
  try {
    while (!/SUCCEEDED|FAILED|TIMED-OUT|ABORTED/.test(status)) {
      if (cancel.isCancelled()) { aborted = true; break; }
      if (Date.now() - t0 > maxSeconds * 1000) { aborted = true; break; }
      await new Promise(r => setTimeout(r, 5000));
      const st = await request(`${API}/actor-runs/${run.id}`, { as: 'json', timeout: 15000, headers: auth(token) }).catch(() => null);
      if (st && st.json && st.json.data) status = st.json.data.status;
    }
  } finally {
    // Stop billing the moment we stop waiting (time cap, or the user pressed Stop).
    if (aborted) await request(`${API}/actor-runs/${run.id}/abort`, { method: 'POST', as: 'json', timeout: 15000, headers: auth(token) }).catch(() => null);
  }
  cancel.throwIfCancelled('the Apify crawl');
  // Whatever the run rendered — all of it, or everything up to the cap.
  const items = await request(`${API}/datasets/${run.defaultDatasetId}/items?clean=true&format=json&fields=url,crawl,metadata,text&limit=${maxPages}`, {
    as: 'json', timeout: 60000, maxBytes: 60e6, headers: auth(token)
  });
  const list = Array.isArray(items.json) ? items.json : [];
  onLog(`Apify: run ${aborted ? `stopped at the ${maxSeconds}s cap` : status.toLowerCase()} — ${list.length} rendered pages kept`);
  const pages = list.map(it => ({
    url: (it.crawl && it.crawl.loadedUrl) || it.url, status: (it.crawl && it.crawl.httpStatusCode) || 200,
    depth: it.crawl ? it.crawl.depth : null, from: it.crawl ? it.crawl.referrerUrl : null,
    title: (it.metadata && it.metadata.title) || '', words: String(it.text || '').split(/\s+/).filter(Boolean).length, via: 'apify'
  }));
  pages.runStatus = aborted ? 'capped' : status;
  return pages;
}

// Merge Apify pages into the HTTP inventory without disturbing its link graph.
function merge(inv, pages, norm) {
  const have = new Set(inv.pages.map(p => p.url));
  let added = 0;
  for (const p of pages) {
    const n = norm(p.url);
    if (!n || have.has(n)) continue;
    have.add(n);
    inv.pages.push({ ...p, url: n, type: 'text/html', inlinks: 0 });
    added++;
  }
  inv.apify = { pages: pages.length, added };
  return added;
}

module.exports = { crawl, merge };
