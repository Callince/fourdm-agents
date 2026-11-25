// The page inventory — "crawl through every page of the website".
//
// Selenium is thorough and slow (15–30s a page), so it cannot be the thing that
// visits every page of a 500-page site. This is the fast, wide pass that can:
// a polite HTTP crawler (robots.txt honoured, 6 at a time) that reads each
// page's HTML for its title, status, depth, links in and out, and the
// sitemap(s) the site declares. It produces the map; the Selenium harness then
// tests a smart sample of it in depth.
//
// With an Apify token configured, the same inventory can instead come from
// Apify's Website Content Crawler (a real browser in the cloud), which reaches
// pages that only render with JavaScript — see apify.js.
const { request } = require('./net');
const { mapLimit } = require('./pool');
const cancel = require('./cancel');

const SKIP = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|rar|7z|gz|mp4|webm|mov|mp3|wav|docx?|xlsx?|pptx?|csv|xml|json|txt|md|rss|atom|woff2?|ttf|otf|eot|css|js)(\?|$)/i;
const TRACKING = /^(utm_|gclid|fbclid|mc_|_ga|ref$|source$)/i;

let norm = function (u, base) {
  try {
    const x = new URL(u, base);
    if (!/^https?:$/.test(x.protocol)) return null;
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (TRACKING.test(k)) x.searchParams.delete(k);
    let p = x.pathname || '/';
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    x.pathname = p;
    x.hostname = x.hostname.toLowerCase();
    return x.toString();
  } catch { return null; }
};
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

/* robots.txt, read the way Google reads it (RFC 9309): records are groups of
   consecutive User-agent lines followed by their rules; the group for "*"
   applies to us. A rule's path may contain * (any run of characters) and end
   in $ (end of URL); it is matched against the path AND query. The most
   specific (longest) matching rule wins, and Allow wins a tie — so
   "Disallow: /*?*" blocks URLs with a query string, not the whole site. */
function parseRobots(txt) {
  const lines = String(txt || '').split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
  const sitemaps = [], groups = [];
  let cur = null, lastWasAgent = false;
  for (const l of lines) {
    const i = l.indexOf(':'); if (i < 0) continue;
    const key = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    if (key === 'sitemap') { if (v) sitemaps.push(v); continue; }
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase()); lastWasAgent = true; continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'allow' || key === 'disallow') cur.rules.push({ allow: key === 'allow', path: v });
  }
  const mine = groups.filter(g => g.agents.includes('*'));
  const rules = mine.flatMap(g => g.rules).filter(r => r.path);    // "Disallow:" (empty) allows everything
  return { sitemaps, rules, disallow: rules.filter(r => !r.allow).map(r => r.path) };
}
const ruleRe = path => new RegExp('^' + path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$').replace(/\$(?!$)/g, '\\$'));
function robotsVerdict(u, rules) {
  let target; try { const x = new URL(u); target = x.pathname + x.search; } catch { return { blocked: false }; }
  let best = null;
  for (const r of rules || []) {
    let re; try { re = ruleRe(r.path); } catch { continue; }
    if (!re.test(target)) continue;
    const spec = r.path.replace(/\*/g, '').length;
    if (!best || spec > best.spec || (spec === best.spec && r.allow && !best.allow)) best = { ...r, spec };
  }
  return { blocked: !!(best && !best.allow), rule: best ? `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` : '' };
}
const blockedByRobots = (u, robots) => robotsVerdict(u, (robots && robots.rules) || []).blocked;

/* Sitemaps — where a site lists every page it wants found. Declared ones
   (robots.txt) first, then the places platforms put them: sitemap.xml and
   sitemap_index.xml (most, Yoast), wp-sitemap.xml (WordPress core),
   sitemap-index.xml, pub/sitemap.xml (Magento), sitemap/sitemap.xml.
   Gzipped files are unpacked. Index files are followed in parallel within a
   time cap; every <loc> is COUNTED (the site-size tier comes from this), up
   to 20,000 are kept for template analysis, and when a huge index has more
   child sitemaps than the cap allows, the total is estimated from the ones read. */
const zlib = require('zlib');
async function readSitemaps(start, declared, { maxMs = 25000, maxFiles = 120 } = {}) {
  const origin = new URL(start).origin;
  const guesses = ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml', '/sitemap-index.xml', '/pub/sitemap.xml', '/sitemap/sitemap.xml'].map(p => origin + p);
  const queue = declared.length ? [...declared] : guesses;
  const seen = new Set(), urls = new Set(), files = [];
  let total = 0, urlsets = 0, pendingChildren = 0;
  const stopAt = Date.now() + maxMs;
  const fetchOne = async sm => {
    try {
      const r = await request(sm, { timeout: 15000, maxBytes: 40e6, as: 'buffer' });
      if (r.status !== 200 || !r.body) return;
      let buf = r.body;
      if (buf[0] === 0x1f && buf[1] === 0x8b) { try { buf = zlib.gunzipSync(buf); } catch { return; } }
      const body = buf.toString('utf8');
      if (!/<(urlset|sitemapindex)/i.test(body)) return;
      files.push(sm);
      const locs = [...body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map(m => m[1].trim().replace(/&amp;/g, '&'));
      if (/<sitemapindex/i.test(body)) { for (const l of locs) if (!seen.has(l)) queue.push(l); }
      else { urlsets++; total += locs.length; for (const l of locs) { if (urls.size >= 20000) break; urls.add(l); } }
    } catch { /* unreachable sitemap — reported by absence */ }
  };
  while (queue.length && Date.now() < stopAt && seen.size < maxFiles) {
    cancel.throwIfCancelled('reading sitemaps');
    const batch = [];
    while (queue.length && batch.length < 6 && seen.size < maxFiles) { const sm = queue.shift(); if (!seen.has(sm)) { seen.add(sm); batch.push(sm); } }
    await Promise.all(batch.map(fetchOne));
    // Guessed locations: stop guessing once one of them is a real sitemap.
    if (!declared.length && files.length) for (let i = queue.length - 1; i >= 0; i--) if (guesses.includes(queue[i])) queue.splice(i, 1);
  }
  pendingChildren = queue.filter(q => !seen.has(q)).length;
  const estimated = pendingChildren > 0 && urlsets > 0;
  if (estimated) total = Math.round(total + (total / urlsets) * pendingChildren);
  return { files, urls: [...urls], total, estimated, unread: pendingChildren };
}

function extract(html, base) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const robots = (html.match(/<meta[^>]+name=["']robots["'][^>]*content=["']([^"']+)/i) || [])[1] || '';
  const canonical = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)/i) || [])[1] || '';
  const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '';
  const links = [...html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#][^"']*)["']/gi)].map(m => m[1]);
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  const words = (text.match(/[A-Za-zÀ-ɏ]{2,}/g) || []).length;
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
  const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
  const strip = s => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 160);
  return { title: strip(title), robots, canonical, h1: strip(h1), links, words, spa: words < 60 && /<div id=["'](root|__next|app)["']/i.test(html) };
}

async function crawl(startUrl, { limit = 300, onProgress = () => {}, maxMs = 0 } = {}) {
  // Settle on the host the site actually serves (www. or bare) before crawling,
  // so https://www.x.com/about and https://x.com/about are one page, not two.
  let canonHost = '', hostProblem = null;
  try {
    const r0 = await request(startUrl, { timeout: 20000, as: 'none' });
    canonHost = new URL(r0.url).hostname.toLowerCase();
    if (r0.tlsWarning) hostProblem = { url: startUrl, error: `${r0.tlsWarning} — the server does not send its intermediate certificate (Chrome repairs this itself; curl, bots, payment gateways and some older phones fail)`, alternate: canonHost, alternateWorks: true, chainOnly: true };
  }
  catch (e) {
    // The address as typed does not answer (commonly a certificate that covers
    // only the bare domain, or only www). Record that — it IS a finding: anyone
    // typing this address hits the same wall — then try the other variant.
    const x = new URL(startUrl);
    const alt = x.hostname.startsWith('www.') ? x.hostname.slice(4) : 'www.' + x.hostname;
    hostProblem = { url: startUrl, error: (e.cause && (e.cause.code || e.cause.message)) || e.message, alternate: alt };
    try { x.hostname = alt; const r1 = await request(x.toString(), { timeout: 20000, as: 'none' }); canonHost = new URL(r1.url).hostname.toLowerCase(); startUrl = r1.url; hostProblem.alternateWorks = true; }
    catch { hostProblem.alternateWorks = false; }
  }
  const baseNorm = norm;
  norm = (u, base) => {
    const n = baseNorm(u, base);
    if (!n || !canonHost) return n;
    const x = new URL(n);
    if (x.hostname.replace(/^www\./, '') === canonHost.replace(/^www\./, '')) x.hostname = canonHost;
    return x.toString();
  };
  try { const out = await crawlInner(startUrl, limit, onProgress, maxMs); out.hostProblem = hostProblem; return out; } finally { norm = baseNorm; }
}

async function crawlInner(startUrl, limit, onProgress, maxMs) {
  const stopAt = maxMs ? Date.now() + maxMs : Infinity;
  const start = norm(startUrl) || startUrl;
  const host = hostOf(start);
  const origin = new URL(start).origin;
  const out = { start, pages: [], sitemap: { files: [], urls: [] }, robots: { found: false, disallow: [], rules: [], sitemaps: [] }, errors: [] };

  try {
    const r = await request(`${origin}/robots.txt`, { timeout: 15000 });
    if (r.status === 200 && !/<html/i.test(r.body)) { out.robots = { found: true, ...parseRobots(r.body) }; out.robots.raw = r.body.slice(0, 3000); }
  } catch (e) { out.errors.push('robots.txt: ' + e.message); }
  out.sitemap = await readSitemaps(start, out.robots.sitemaps || [], { maxMs: maxMs ? Math.min(25000, maxMs / 2) : 60000 });

  const pages = new Map();                // url -> record
  const inbound = new Map();              // url -> count of internal pages linking to it
  const queue = [{ url: start, depth: 0, from: null }];
  const enqueued = new Set([start]);
  const waiting = new Map([[start, queue[0]]]);   // url -> queue item, while still queued
  // Sitemap URLs join the queue after the link-discovered ones, at a notional
  // depth; if a page is only reachable through the sitemap, that is itself a
  // finding (an orphan) and the depth is recomputed from links below.
  for (const u of out.sitemap.urls.slice(0, limit * 2)) {
    const n = norm(u); if (n && hostOf(n) === host && !enqueued.has(n) && !SKIP.test(n)) { enqueued.add(n); const it = { url: n, depth: null, from: 'sitemap' }; queue.push(it); waiting.set(n, it); }
  }

  let active = 0, idx = 0, pauseUntil = 0, width = 6;
  const retried = new Set();
  const worker = async (wi) => {
    while (pages.size < limit) {
      cancel.throwIfCancelled('the page inventory');
      if (Date.now() > stopAt) { out.timeCapped = true; return; }
      // A site that answered 429 is given the pause it asked for, and the
      // crawl narrows: politeness first, and a throttled crawl measures nothing.
      if (Date.now() < pauseUntil || wi >= width) { await new Promise(r => setTimeout(r, Math.min(1000, Math.max(200, pauseUntil - Date.now())))); if (wi >= width && Date.now() >= pauseUntil && active === 0 && !queue.length) return; continue; }
      // Breadth-first on link depth: take the shallowest known item next.
      let bi = -1, bd = Infinity;
      for (let i = 0; i < queue.length; i++) { const d = queue[i].depth == null ? 999 : queue[i].depth; if (d < bd) { bd = d; bi = i; } if (d === 0) break; }
      if (bi < 0) { if (active === 0) return; await new Promise(r => setTimeout(r, 150)); if (!queue.length && active === 0) return; continue; }
      const item = queue.splice(bi, 1)[0];
      waiting.delete(item.url);
      // The start page is always fetched — it is the page the user asked us to
      // audit — but a robots.txt that blocks it is recorded: search engines obey it.
      if (item.url !== start && blockedByRobots(item.url, out.robots)) { pages.set(item.url, { url: item.url, depth: item.depth, status: 'robots-disallowed', rule: robotsVerdict(item.url, out.robots.rules).rule, from: item.from }); continue; }
      if (item.url === start && blockedByRobots(item.url, out.robots)) out.robots.blocksStart = robotsVerdict(item.url, out.robots.rules).rule;
      active++;
      const t = Date.now();
      try {
        const r = await request(item.url, { timeout: 20000, maxBytes: 4e6 });
        if ((r.status === 429 || r.status === 503) && !retried.has(item.url)) {
          retried.add(item.url);
          const ra = Number(r.headers['retry-after']);
          pauseUntil = Date.now() + Math.min(30, Number.isFinite(ra) && ra > 0 ? ra : 8) * 1000;
          width = Math.max(1, Math.floor(width / 2));
          out.rateLimited = (out.rateLimited || 0) + 1;
          queue.unshift(item); waiting.set(item.url, item);
          continue;
        }
        const rec = { url: item.url, finalUrl: norm(r.url) || r.url, status: r.status, depth: item.depth, from: item.from,
          ms: Date.now() - t, type: (r.headers['content-type'] || '').split(';')[0], bytes: Buffer.byteLength(r.body || '') };
        if (item.depth === 0 && !out.platform) {
          out.platform = detectPlatform(r.body, r.headers);
          const gate = gateOf(r.url || item.url, r.body, r.status);
          if (gate) out.gate = gate;
        }
        if (/html/.test(rec.type) && r.status < 400) {
          const x = extract(r.body, r.url);
          Object.assign(rec, { title: x.title, h1: x.h1, robots: x.robots, canonical: x.canonical, words: x.words, spa: x.spa });
          const outs = new Set();
          for (const href of x.links) {
            const n = norm(href, r.url);
            if (!n || hostOf(n) !== host || SKIP.test(n)) continue;
            outs.add(n);
          }
          rec.linksOut = outs.size;
          rec.outlinks = [...outs].slice(0, 400);
          for (const n of outs) {
            inbound.set(n, (inbound.get(n) || 0) + 1);
            if (!enqueued.has(n)) { enqueued.add(n); const it = { url: n, depth: (item.depth ?? 0) + 1, from: item.url }; queue.push(it); waiting.set(n, it); }
            else { const q = waiting.get(n); if (q && q.depth == null) { q.depth = (item.depth ?? 0) + 1; q.from = item.url; } }
          }
        }
        pages.set(item.url, rec);
      } catch (e) {
        if (e.cancelled) throw e;
        pages.set(item.url, { url: item.url, depth: item.depth, status: 'error', error: e.name === 'TimeoutError' ? 'timeout' : e.message, from: item.from });
      } finally { active--; }
      if (++idx % 10 === 0) onProgress(pages.size, limit);
    }
  };
  await Promise.all(Array.from({ length: 6 }, (_, i) => worker(i)));

  for (const p of pages.values()) p.inlinks = inbound.get(p.url) || 0;
  out.pages = [...pages.values()];
  const linked = new Set(out.pages.filter(p => p.inlinks > 0 || p.url === start).map(p => p.url));
  out.orphans = out.pages.filter(p => p.from === 'sitemap' && !linked.has(p.url)).map(p => p.url).slice(0, 200);
  out.notInSitemap = out.sitemap.urls.length
    ? out.pages.filter(p => p.status === 200 && !out.sitemap.urls.some(s => norm(s) === p.url)).map(p => p.url).slice(0, 200) : [];
  out.truncated = queue.length > 0;
  out.queued = queue.length;
  return out;
}

/* The platform a site is built on, from its home page HTML and headers.
   Decides where to look for sitemaps, which consent banner to expect, how a
   template is shaped, and what the Builder should write. */
const PLATFORMS = [
  ['Shopify', (h, H) => /cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(h) || H['x-shopid'] || H['x-shopify-stage']],
  ['WooCommerce', h => /woocommerce/i.test(h) && /wp-content/i.test(h)],
  ['WordPress', (h, H) => /wp-content\/|wp-includes\/|<meta[^>]+generator[^>]+WordPress/i.test(h) || /wp-json/i.test(H.link || '')],
  ['Magento', (h, H) => /Magento_|mage\/cookies|data-mage-init|\/static\/version\d+\/frontend\//i.test(h) || H['x-magento-cache-debug'] || H['x-magento-tags']],
  ['Wix', (h, H) => /static\.wixstatic\.com|wix-thunderbolt|_wixCIDX|wix-essential/i.test(h) || H['x-wix-request-id']],
  ['Squarespace', h => /static1\.squarespace\.com|Static\.SQUARESPACE_CONTEXT|squarespace-cdn/i.test(h)],
  ['Webflow', h => /data-wf-page|data-wf-site|website-files\.com|webflow\.js/i.test(h)],
  ['BigCommerce', h => /cdn\d*\.bigcommerce\.com|stencil-utils/i.test(h)],
  ['PrestaShop', h => /prestashop|\/themes\/[^"']+\/assets\/js\/theme\.js/i.test(h)],
  ['OpenCart', h => /catalog\/view\/theme|index\.php\?route=common/i.test(h)],
  ['Drupal', (h, H) => /Drupal\.settings|drupal-settings-json|\/sites\/default\/files\/|<meta[^>]+generator[^>]+Drupal/i.test(h) || H['x-drupal-cache'] || H['x-generator'] && /Drupal/i.test(H['x-generator'])],
  ['Joomla', h => /\/media\/jui\/|<meta[^>]+generator[^>]+Joomla/i.test(h)],
  ['HubSpot CMS', h => /hs-scripts\.com|hubspot\.net\/hub|hs-sites\.com/i.test(h) && /hs_cos_wrapper|hubspot/i.test(h)],
  ['Ghost', h => /<meta[^>]+generator[^>]+Ghost/i.test(h)],
  ['Duda', h => /dudamobile|irp\.cdn-website\.com|d-js-one-runtime/i.test(h)],
  ['GoDaddy Builder', h => /img1\.wsimg\.com\/isteam|godaddy website builder/i.test(h)],
  ['Framer', h => /framerusercontent\.com|framer-/i.test(h) && /data-framer/i.test(h)],
  ['Next.js', h => /__NEXT_DATA__|\/_next\/static\//i.test(h)],
  ['Nuxt', h => /__NUXT__|\/_nuxt\//i.test(h)],
  ['Gatsby', h => /___gatsby|gatsby-/i.test(h)],
  ['Angular', h => /ng-version=|<app-root/i.test(h)],
  ['React app', h => /<div id="root"><\/div>|<div id="app"><\/div>/i.test(h)]
];
function detectPlatform(html, headers = {}) {
  const h = String(html || '').slice(0, 800000), H = {};
  for (const [k, v] of Object.entries(headers || {})) H[k.toLowerCase()] = String(v);
  const found = PLATFORMS.filter(([, t]) => { try { return !!t(h, H); } catch { return false; } }).map(([n]) => n);
  const cms = found.find(n => !['Next.js', 'Nuxt', 'Gatsby', 'Angular', 'React app'].includes(n));
  const fw = found.find(n => ['Next.js', 'Nuxt', 'Gatsby', 'Angular', 'React app'].includes(n));
  const jsRendered = /Wix|Squarespace|Framer|Angular|React app/.test(found.join(' ')) || (h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').split(/\s+/).filter(w => w.length > 2).length < 60);
  const name = cms === 'WooCommerce' ? 'WordPress (WooCommerce)' : cms;
  return { name: name || fw || 'Custom / hand-coded', framework: fw && cms ? fw : null, all: found, jsRendered,
    server: H.server || '', poweredBy: H['x-powered-by'] || '' };
}
// A store behind a password page, or a site in maintenance mode, cannot be audited as-is.
function gateOf(url, html, status) {
  const h = String(html || '').slice(0, 200000);
  if (/\/password(\?|$)/.test(url) && /password/i.test(h)) return 'password-protected store (Shopify password page)';
  if (status === 503 && /maintenance|be right back|back soon/i.test(h)) return 'maintenance mode (HTTP 503)';
  if (/<title>[^<]*(coming soon|under construction|maintenance mode)[^<]*<\/title>/i.test(h)) return 'coming-soon / maintenance page';
  if (/wp-login\.php/.test(url) || (/<form[^>]+wp-login/i.test(h) && /<title>[^<]*log ?in/i.test(h))) return 'login wall';
  return null;
}

/* A page's TEMPLATE, from the shape of its URL: /products/red-shoe and
   /products/blue-hat are one template; /blog/2024/05/post is another. Section
   names are kept, slugs, numbers and dates become placeholders. */
function templateOf(u) {
  let x; try { x = new URL(u); } catch { return u; }
  const segs = x.pathname.split('/').filter(Boolean);
  if (!segs.length) return '/';
  const shape = segs.map((seg, i) => {
    if (/^\d{4}$/.test(seg) && +seg > 1990 && +seg < 2100) return '{yyyy}';
    if (/^\d+$/.test(seg)) return '{n}';
    if (/\.(html?|php|aspx?|jsp)$/i.test(seg)) return '{page}' + seg.match(/\.\w+$/)[0].toLowerCase();
    const sluggy = seg.length > 24 || (seg.match(/[-_]/g) || []).length >= 2 || /\d/.test(seg);
    if (i === 0 && !(segs.length === 1 && sluggy)) return seg.toLowerCase();
    return sluggy || i > 0 ? '{slug}' : seg.toLowerCase();
  });
  return '/' + shape.join('/') + (x.search ? '?' : '');
}
/* A site with MANY one-word top-level pages (/ai, /apps, /cannes … 8,000 of
   them on webflow.com) uses them as one template, not thousands: past 40 such
   one-off patterns they are grouped as /{page}. */
function templateKeyer(inv) {
  if (inv._tplKey) return inv._tplKey;
  const all = [...(inv.pages || []).map(p => p.finalUrl || p.url), ...(((inv.sitemap && inv.sitemap.urls) || []).filter(u => !SKIP.test(u)))];
  const counts = new Map();
  for (const u of all) { const t = templateOf(u); counts.set(t, (counts.get(t) || 0) + 1); }
  const singles = [...counts.entries()].filter(([t, n]) => /^\/[^/{]+$/.test(t) && n === 1);
  const collapse = singles.length > 40 ? new Set(singles.map(([t]) => t)) : null;
  const keyer = u => { const t = templateOf(u); return collapse && collapse.has(t) ? '/{page}' : t; };
  Object.defineProperty(inv, '_tplKey', { value: keyer, enumerable: false });
  return keyer;
}
const TIERS = [['small', 50], ['medium', 500], ['large', 10000], ['very large', Infinity]];
function profile(inv) {
  const pages = (inv.pages || []).filter(p => p.status === 200 || p.via === 'apify').map(p => p.finalUrl || p.url);
  const smUrls = ((inv.sitemap && inv.sitemap.urls) || []).filter(u => !SKIP.test(u));
  const templates = new Map();
  const tpl = templateKeyer(inv);
  for (const u of [...pages, ...smUrls]) { const t = tpl(u); const e = templates.get(t) || { pattern: t, count: 0, crawled: 0, example: u }; e.count++; if (pages.includes(u)) e.crawled++; templates.set(t, e); }
  const size = Math.max(pages.length, (inv.sitemap && inv.sitemap.total) || smUrls.length, (inv.pages || []).length);
  const tier = TIERS.find(([, max]) => size < max)[0];
  return { size, sizeEstimated: !!(inv.sitemap && inv.sitemap.estimated), tier, templates: [...templates.values()].sort((a, b) => b.count - a.count) };
}

/* Pick the pages the Selenium harness will test in depth.

   Not the first N by crawl order — that is "the home page and whatever it
   happens to link first". The order is: home, then the main navigation (the
   pages most users reach), then one page from every distinct template (a
   /blog/<slug> page stands in for all of them, a /products/<slug> for its
   siblings), then the most-linked of the rest. A 30-page sample chosen this way
   covers far more of the site's real surface than 30 pages in crawl order. */
function sample(inv, n) {
  const ok = inv.pages.filter(p => p.status === 200 && /html/.test(p.type || 'html'));
  const chosen = [], seen = new Set();
  const pathKey = u => { try { const x = new URL(u); return x.host + x.pathname.replace(/\/$/, ''); } catch { return u; } };
  // One page per path: /?r=0 is the home page again, not a new page to test.
  const take = u => { const k = u && pathKey(u); if (u && !seen.has(k) && chosen.length < n) { seen.add(k); chosen.push(u); return true; } return false; };
  const home = ok.find(p => p.url === inv.start) || ok[0];
  take(home ? home.url : inv.start);
  // 1. The main navigation — the pages most visitors reach.
  ok.filter(p => p.depth === 1).sort((a, b) => b.inlinks - a.inlinks).slice(0, Math.ceil(n * 0.35)).forEach(p => take(p.url));
  // 2. One page of EVERY template, biggest templates first (a template may be
  //    known only from the sitemap — its first listed URL is used).
  const prof = profile(inv);
  const byTpl = new Map(), tpl = templateKeyer(inv);
  for (const p of ok) { const t = tpl(p.url); if (!byTpl.has(t)) byTpl.set(t, []); byTpl.get(t).push(p.url); }
  for (const u of ((inv.sitemap && inv.sitemap.urls) || []).filter(x => !SKIP.test(x))) { const t = tpl(u); if (!byTpl.has(t)) byTpl.set(t, []); const l = byTpl.get(t); if (l.length < 6 && !l.includes(u)) l.push(u); }
  for (const t of prof.templates) { const l = byTpl.get(t.pattern) || []; take(l[0]); }
  // 3. Extra pages from the big templates, in proportion to their size
  //    (on a store, product pages ARE the site).
  const big = prof.templates.filter(t => t.count >= 20);
  for (let round = 1; round < 6 && chosen.length < n; round++) {
    for (const t of big) { if (chosen.length >= n) break; if (t.count / Math.max(1, prof.size) > 0.1 / round) take((byTpl.get(t.pattern) || [])[round]); }
  }
  // 4. The most-linked of the rest.
  ok.sort((a, b) => b.inlinks - a.inlinks).forEach(p => take(p.url));
  return chosen;
}

module.exports = { crawl, sample, profile, templateOf, templateKeyer, detectPlatform, gateOf, norm: (u, b) => norm(u, b), hostOf, parseRobots, robotsVerdict };
