// The seven audits, computed IN CODE from measurements — never by a model.
//
// Each check produces a finding only when the data shows the defect, with the
// exact affected URLs, the measured evidence, a fix, an effort estimate and an
// impact class (impact.js turns that into a traffic/SOV estimate). Models later
// explain and prescribe; they cannot add or remove a finding or change a count.
//
// Audits: technical · meta · backend · schema · onpage · backlinks · code
const { hostOf } = require('./connectors');

const SEV_W = { critical: 18, high: 9, medium: 4, low: 1.5, info: 0 };
const AUDITS = {
  technical: 'Technical SEO', meta: 'Meta data', backend: 'Website back end', schema: 'Schema / structured data',
  onpage: 'On-page', backlinks: 'Backlinks', code: 'Code',
  local: 'Google Business listings', merchant: 'Google Merchant Center / Shopping'
};

const strip = u => String(u || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase();
const median = a => { const s = a.filter(x => x != null && !isNaN(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const pct = (a, p) => { const s = a.filter(x => x != null).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const uniq = a => [...new Set(a)];

function finding(audit, code, severity, title, o = {}) {
  const urls = uniq(o.urls || []);
  const affected = o.affected ?? urls.length;
  return {
    id: `${audit}.${code}`, audit, code, severity, title, affected, total: o.total ?? null,
    urls: urls.slice(0, 200), evidence: o.evidence || {}, fix: o.fix || '',
    effort_h: Math.round(((o.effort?.[0] || 1) + (o.effort?.[1] || 0) * Math.min(affected, 200)) * 10) / 10,
    impact_class: o.impact || code, owner: o.owner || 'SEO'
  };
}

/* ---------------------------------------------------------------------------
   Page model: one entry per crawled URL, with the derived facts every audit
   uses (indexability, inlinks, the URL's final status).
   ------------------------------------------------------------------------- */
// Pages store their site-wide navigation once (`nav_ref` → summary.nav_sets);
// re-attach it so every audit sees each page's full link list (the arrays of
// nav links are shared, so this costs no memory per page).
function expandNav(crawl) {
  const sets = (crawl.summary || {}).nav_sets || {};
  for (const p of crawl.pages || []) if (p.nav_ref && !p._nav) { Object.defineProperty(p, '_nav', { value: true, enumerable: false }); p.links = (sets[p.nav_ref] || []).concat(p.links || []); }
}
function model(crawl) {
  expandNav(crawl);
  // A bot-protection challenge is not a page of the site: it is reported as a coverage gap, never audited.
  const recs = (crawl.pages || []).filter(r => !r.blocked);
  const byUrl = new Map();
  for (const r of recs) if (!byUrl.has(r.url) || r.status === 200) byUrl.set(r.url, r);
  const html = [...byUrl.values()].filter(r => r.status === 200 && r.title !== undefined);
  const inl = new Map();
  // A link through a redirect still reaches the page: it is credited to the final URL too.
  const hop = new Map(recs.filter(r => r.status >= 300 && r.status < 400 && r.location).map(r => [r.url, r.location]));
  const finalOf = u => { let c = u; for (let i = 0; i < 8 && hop.has(c); i++) c = hop.get(c); return c; };
  for (const p of html) for (const l of p.links || []) if (l.internal) {
    for (const tgt of new Set([l.href, finalOf(l.href)])) { const set = inl.get(tgt) || new Set(); set.add(p.url); inl.set(tgt, set); }
  }
  // Click depth from the home page, over the link graph. Pages first seen in the sitemap have no depth
  // from the crawl itself (2,231 of Komaki's 2,594), which hid most deep pages.
  const start = (crawl.summary || {}).start;
  if (start) {
    const home = byUrl.get(start) || byUrl.get(String(start).replace(/\/$/, '')) || byUrl.get(`${String(start).replace(/\/$/, '')}/`);
    if (home) {
      const out = new Map(html.map(p => [p.url, p])), dist = new Map([[home.url, 0]]); let frontier = [home.url];
      for (let d = 1; frontier.length && d < 30; d++) {
        const next = [];
        for (const u of frontier) for (const l of (out.get(u) || {}).links || []) { if (!l.internal || /nofollow/.test(l.rel || '')) continue; const t = finalOf(l.href); if (out.has(t) && !dist.has(t)) { dist.set(t, d); next.push(t); } }
        frontier = next;
      }
      for (const p of html) p.depth = dist.has(p.url) ? dist.get(p.url) : null;
    }
  }
  for (const p of html) {
    const robots = `${p.meta_robots || ''} ${((p.headers || {})['X-Robots-Tag'] || '').toLowerCase()}`;
    p.noindex = /noindex/.test(robots);
    p.canonical_other = !!(p.canonical && strip(p.canonical) !== strip(p.url));
    p.indexable = !p.noindex && !p.canonical_other;
    p.inlinks = (inl.get(p.url) || new Set()).size;
  }
  const statusOf = u => { const r = byUrl.get(u); return r ? r.status : undefined; };
  return { recs, byUrl, html, indexable: html.filter(p => p.indexable), inl, statusOf, summary: crawl.summary || {} };
}

/* =============================== TECHNICAL ================================ */
function technical(M, ctx) {
  const F = [], A = 'technical';
  const { html, recs, summary } = M;
  const total = html.length;
  const linkedFrom = u => [...(M.inl.get(u) || [])];

  // 429 = rate-limited by the server/WAF: the page was not measured, it is not broken.
  const e4 = recs.filter(r => r.status >= 400 && r.status < 500 && r.status !== 429 && !r.blocked);
  if (e4.length) {
    const linked = e4.filter(r => linkedFrom(r.url).length);
    F.push(finding(A, 'T01', linked.length ? 'critical' : 'high', `${e4.length} URLs return 4xx (${linked.length} still linked internally)`, {
      urls: e4.map(r => r.url), total: recs.length,
      evidence: { examples: e4.slice(0, 15).map(r => ({ url: r.url, status: r.status, linked_from: linkedFrom(r.url).slice(0, 3) })) },
      fix: 'Restore the page, or 301 it to the closest live equivalent, and update every internal link that points at it.',
      effort: [1, 0.15], impact: 'broken_pages', owner: 'Dev'
    }));
  }
  const e5 = recs.filter(r => (r.status >= 500 && r.status !== 503) || r.status === 0 && !/IgnoreRequest/.test(r.error || ''));
  const limited = recs.filter(r => r.status === 429 || r.status === 503);
  if (limited.length) F.push(finding(A, 'T00', 'info', `${limited.length} URLs could not be measured — the server rate-limited the crawler even after back-off`, { affected: 0, urls: limited.map(r => r.url),
    fix: 'Not a defect in itself (see back-end B15). Re-run later or allow-list the audit crawler; these URLs are excluded from every other check.' }));
  if (e5.length) F.push(finding(A, 'T02', 'critical', `${e5.length} URLs fail with 5xx or no response`, {
    urls: e5.map(r => r.url), evidence: { examples: e5.slice(0, 10).map(r => ({ url: r.url, status: r.status, error: r.error })) },
    fix: 'Check server logs for these URLs; fix the failing handler or capacity limit. Google drops URLs that keep failing.', effort: [3, 0.3], impact: 'server_errors', owner: 'Dev'
  }));
  const robotsBlocked = recs.filter(r => r.status === 0 && /IgnoreRequest/.test(r.error || ''));
  if (robotsBlocked.length) F.push(finding(A, 'T03', robotsBlocked.length > 5 ? 'high' : 'medium', `${robotsBlocked.length} internally linked URLs are blocked by robots.txt`, {
    urls: robotsBlocked.map(r => r.url), fix: 'Either stop linking to these URLs or allow them in robots.txt if they should rank. Blocked URLs that are linked waste link equity.', effort: [1, 0.05], impact: 'crawl_waste'
  }));

  const redirects = recs.filter(r => r.status >= 300 && r.status < 400);
  // Chains are measured from the redirect GRAPH — each redirecting URL's own Location,
  // followed hop by hop through the crawl — so the count does not depend on the order
  // pages were fetched or on which records were reused from the last crawl. One chain =
  // one redirecting URL that needs 2+ hops to reach its final URL (a loop counts too).
  const normU = u => { try { const x = new URL(u); x.hash = ''; x.hostname = x.hostname.toLowerCase(); return x.toString(); } catch { return u; } };
  const locOf = new Map(redirects.filter(r => r.location).map(r => [normU(r.url), normU(r.location)]));
  const statusAt = u => (M.byUrl.get(u) || M.byUrl.get(normU(u)) || {}).status;
  const chains = [];
  for (const start of locOf.keys()) {
    const path = [start], seen = new Set([start]);
    let cur = start;
    while (locOf.has(cur) && path.length < 12) { const nx = locOf.get(cur); path.push(nx); if (seen.has(nx)) break; seen.add(nx); cur = nx; }
    if (path.length - 1 >= 2) chains.push({ url: start, path });
  }
  if (chains.length) F.push(finding(A, 'T04', 'medium', `${chains.length} redirect chains of 2+ hops`, {
    urls: chains.map(c => c.url), evidence: { examples: chains.slice(0, 10).map(c => c.path.map((u, k) => k < c.path.length - 1 ? `${statusAt(u) || '3xx'} ${u}` : u)) },
    fix: 'Point every redirect straight at the final URL (one hop) and update internal links to the destination.', effort: [1, 0.1], impact: 'redirect_chain', owner: 'Dev'
  }));
  const temp = redirects.filter(r => r.status === 302 || r.status === 307);
  if (temp.length) F.push(finding(A, 'T05', 'medium', `${temp.length} temporary (302/307) redirects used for permanent moves`, {
    urls: temp.map(r => r.url), fix: 'Use 301/308 for permanent moves so ranking signals consolidate on the destination.', effort: [0.5, 0.05], impact: 'redirect_chain', owner: 'Dev'
  }));
  const linkToRedirect = html.filter(p => (p.links || []).some(l => l.internal && redirects.some(r => r.url === l.href)));
  if (linkToRedirect.length) F.push(finding(A, 'T06', 'low', `${linkToRedirect.length} pages link to URLs that redirect`, {
    urls: linkToRedirect.map(p => p.url), fix: 'Update internal links to point at the final destination URL.', effort: [1, 0.05], impact: 'internal_links'
  }));

  // Sitemap vs crawl.
  const smUrls = new Set((summary.sitemap_urls || []).map(strip));
  const sitemaps = summary.sitemaps || [];
  const okMaps = sitemaps.filter(s => s.status === 200 && !s.not_xml && (s.urls || s.index));
  const unverifiedMaps = sitemaps.filter(s => [0, 429, 503].includes(s.status));
  if (!okMaps.length && unverifiedMaps.length) F.push(finding(A, 'T07', 'info', 'Sitemap could not be verified — the request was rate-limited or failed', { affected: 0, evidence: { tried: sitemaps } }));
  else if (!okMaps.length) F.push(finding(A, 'T07', 'high', 'No valid XML sitemap found', {
    affected: 1, evidence: { tried: sitemaps.map(s => ({ url: s.url, status: s.status, not_xml: !!s.not_xml, content_type: s.content_type })), robots_declares: (summary.robots || {}).sitemaps || [] },
    fix: 'Publish /sitemap.xml (or a sitemap index) listing every indexable canonical URL, declare it in robots.txt and submit it in Search Console.', effort: [2, 0], impact: 'sitemap'
  }));
  const fakeMaps = sitemaps.filter(s => s.status === 200 && s.not_xml);
  if (fakeMaps.length) F.push(finding(A, 'T08', 'low', `${fakeMaps.length} sitemap URL(s) answer 200 with HTML instead of XML`, {
    affected: fakeMaps.length, urls: fakeMaps.map(s => s.url), fix: 'Return 404 for sitemap paths that do not exist, or serve the real XML there.', effort: [0.5, 0], impact: 'sitemap', owner: 'Dev'
  }));
  if (smUrls.size) {
    const smHosts = uniq((summary.sitemap_urls || []).slice(0, 500).map(u => { try { return new URL(u).host; } catch { return ''; } }));
    const siteHost = (() => { try { return new URL(ctx.startUrl).host; } catch { return ''; } })();
    if (siteHost && smHosts.length && !smHosts.includes(siteHost)) F.push(finding(A, 'T09', 'medium', `Sitemap lists URLs on ${smHosts.join(', ')} but the site serves ${siteHost}`, {
      affected: smUrls.size, evidence: { sitemap_hosts: smHosts, served_host: siteHost }, fix: `List the canonical host (${siteHost}) in the sitemap so every listed URL is final, not redirected.`, effort: [1, 0], impact: 'sitemap'
    }));
    const nonIndexInSm = recs.filter(r => smUrls.has(strip(r.url)) && ![0, 429, 503].includes(r.status) && (r.status !== 200 || (M.byUrl.get(r.url) || {}).indexable === false));
    if (nonIndexInSm.length) F.push(finding(A, 'T10', 'medium', `${nonIndexInSm.length} sitemap URLs are not indexable (error, redirect, noindex or canonicalised)`, {
      urls: nonIndexInSm.map(r => r.url), fix: 'Remove non-200, noindexed and canonicalised URLs from the sitemap; list only final canonical URLs.', effort: [1, 0.02], impact: 'sitemap'
    }));
    const notInSm = M.indexable.filter(p => !smUrls.has(strip(p.url)));
    if (notInSm.length > Math.max(2, total * 0.1)) F.push(finding(A, 'T11', 'low', `${notInSm.length} indexable pages are missing from the sitemap`, {
      urls: notInSm.map(p => p.url), total, fix: 'Generate the sitemap from the CMS/route list so every indexable page is included automatically.', effort: [2, 0], impact: 'sitemap'
    }));
    const orphans = M.indexable.filter(p => p.inlinks === 0 && strip(p.url) !== strip(ctx.startUrl));
    if (orphans.length) F.push(finding(A, 'T12', 'medium', `${orphans.length} orphan pages (no internal links point to them)`, {
      urls: orphans.map(p => p.url), fix: 'Link each orphan from a relevant hub/category page or navigation; orphans get little crawl priority or PageRank.', effort: [0.5, 0.15], impact: 'orphan'
    }));
  }

  // robots.txt.
  const rb = summary.robots || {};
  if (rb.status !== 200) F.push(finding(A, 'T13', 'medium', `robots.txt missing (HTTP ${rb.status ?? 'no response'})`, { affected: 1, fix: 'Serve a robots.txt (even "User-agent: *\\nAllow: /") with a Sitemap: line.', effort: [0.5, 0], impact: 'robots' }));
  else {
    const t = rb.text || '';
    // Only "Disallow: /" inside the "User-agent: *" group blocks everyone (blocking one AI bot does not).
    const starBlocks = (() => { let agents = [], inRules = false, hit = false; for (const raw of t.split(/\r?\n/)) { const ln = raw.replace(/#.*/, '').trim(); const m = /^(user-agent|disallow|allow)\s*:\s*(.*)$/i.exec(ln); if (!m) continue; const k = m[1].toLowerCase(); if (k === 'user-agent') { if (inRules) { agents = []; inRules = false; } agents.push(m[2].trim()); } else { inRules = true; if (k === 'disallow' && m[2].trim() === '/' && agents.includes('*')) hit = true; } } return hit; })();
    if (starBlocks) F.push(finding(A, 'T14', 'critical', 'robots.txt disallows the whole site for all crawlers', { affected: 1, evidence: { robots: t.slice(0, 800) }, fix: 'Remove "Disallow: /" from the "User-agent: *" group.', effort: [0.25, 0], impact: 'robots' }));
    // Rules stranded under a bot-specific group: a frequent copy-paste error.
    const grp = robotsGroups(t);
    const star = grp.find(x => x.agents.includes('*'));
    const other = grp.filter(x => !x.agents.includes('*') && x.rules.filter(r => !r.allow).length >= 3);
    if (star && star.rules.filter(r => !r.allow && r.path).length === 0 && other.length) F.push(finding(A, 'T40', 'high', `robots.txt: ${other.reduce((n, g) => n + g.rules.filter(r => !r.allow).length, 0)} Disallow rules sit under "${other.map(g => g.agents.join(', ')).join(' / ')}" only — Googlebot and every other crawler ignore them`, {
      affected: 1, evidence: { star_group: star, stranded: other.map(g => ({ agents: g.agents, disallows: g.rules.filter(r => !r.allow).map(r => r.path).slice(0, 25) })) },
      fix: 'Move the shared Allow/Disallow rules under "User-agent: *" (a group ends at the next User-agent line that follows a rule). Keep bot-specific groups only for genuinely different rules.', effort: [0.5, 0], impact: 'robots'
    }));
    // Test the CSS/JS the pages ACTUALLY load against the rules Googlebot obeys.
    const allowed = robotsMatcher(t, 'googlebot');
    const host = (() => { try { return new URL(ctx.startUrl).host.replace(/^www\./, ''); } catch { return ''; } })();
    const res = uniq(html.flatMap(p => [...(p.scripts || []).map(x => x.src), ...(p.stylesheets || []).map(x => x.href)]))
      .filter(u => { try { return new URL(u).host.replace(/^www\./, '') === host; } catch { return false; } });
    const blocked = res.filter(u => { try { const x = new URL(u); return !allowed(x.pathname + x.search); } catch { return false; } });
    if (blocked.length) F.push(finding(A, 'T15', 'high', `robots.txt blocks ${blocked.length} CSS/JS files the pages load`, { affected: blocked.length, urls: blocked, evidence: { blocked: blocked.slice(0, 15) }, fix: 'Allow the blocked CSS/JS paths for Googlebot; it renders pages with them.', effort: [0.25, 0], impact: 'robots' }));
    if (!(rb.sitemaps || []).length) F.push(finding(A, 'T16', 'low', 'robots.txt does not declare a sitemap', { affected: 1, fix: 'Add "Sitemap: https://<host>/sitemap.xml" to robots.txt.', effort: [0.1, 0], impact: 'sitemap' }));
  }

  // Host / protocol consolidation.
  const pr = summary.probes || {};
  const variants = Object.entries(pr).filter(([k]) => k.startsWith('variant:'));
  const served200 = variants.filter(([, v]) => v.status === 200).map(([k]) => k.slice(8));
  if (served200.length > 1) F.push(finding(A, 'T17', 'high', `${served200.length} host/protocol variants answer 200 instead of redirecting to one`, {
    affected: served200.length, urls: served200, evidence: { variants: Object.fromEntries(variants.map(([k, v]) => [k.slice(8), `${v.status}${v.location ? ' → ' + v.location : ''}`])) },
    fix: 'Pick one canonical origin (https + www or apex) and 301 every other variant to it.', effort: [1, 0], impact: 'duplicate', owner: 'Dev'
  }));
  const httpOk = variants.find(([k, v]) => k.includes('http://') && v.status === 200);
  if (httpOk) F.push(finding(A, 'T18', 'critical', 'HTTP (insecure) version of the site is served without redirecting to HTTPS', { affected: 1, urls: [httpOk[0].slice(8)], fix: 'Force HTTPS with a 301 on every http:// URL and add HSTS.', effort: [1, 0], impact: 'https', owner: 'Dev' }));
  const mixed = html.filter(p => p.mixed_content > 0);
  if (mixed.length) F.push(finding(A, 'T19', 'high', `${mixed.length} HTTPS pages load insecure (http://) resources`, { urls: mixed.map(p => p.url), fix: 'Load every image/script/style over https:// (or protocol-relative).', effort: [1, 0.1], impact: 'https', owner: 'Dev' }));

  // Canonicals.
  const noCanon = M.html.filter(p => !p.canonical && !p.noindex);
  if (noCanon.length) F.push(finding(A, 'T20', noCanon.length > total * 0.3 ? 'medium' : 'low', `${noCanon.length} indexable pages have no canonical tag`, { urls: noCanon.map(p => p.url), total, fix: 'Add a self-referencing <link rel="canonical"> to every indexable page.', effort: [1, 0.02], impact: 'canonical', owner: 'Dev' }));
  const multiCanon = html.filter(p => (p.canonicals || []).length > 1);
  if (multiCanon.length) F.push(finding(A, 'T21', 'high', `${multiCanon.length} pages declare more than one canonical`, { urls: multiCanon.map(p => p.url), fix: 'Emit exactly one canonical (theme and SEO plugin are usually both adding one).', effort: [1, 0.02], impact: 'canonical', owner: 'Dev' }));
  const badCanon = html.filter(p => p.canonical_other && (() => { const s = M.statusOf(p.canonical); return s !== undefined && s !== 200; })());
  if (badCanon.length) F.push(finding(A, 'T22', 'high', `${badCanon.length} canonicals point at a non-200 URL`, { urls: badCanon.map(p => p.url), evidence: { examples: badCanon.slice(0, 10).map(p => ({ page: p.url, canonical: p.canonical, status: M.statusOf(p.canonical) })) }, fix: 'Point canonicals only at live 200 URLs.', effort: [0.5, 0.05], impact: 'canonical' }));
  const canonOther = html.filter(p => p.canonical_other);
  if (canonOther.length > Math.max(3, total * 0.2)) F.push(finding(A, 'T23', 'medium', `${canonOther.length} pages canonicalise to a different URL`, { urls: canonOther.map(p => p.url), total, evidence: { examples: canonOther.slice(0, 10).map(p => ({ page: p.url, canonical: p.canonical })) }, fix: 'Check these are true duplicates; if not, make the canonical self-referencing. If they are, stop linking to the duplicates.', effort: [1, 0.05], impact: 'canonical' }));

  // Noindex on pages that matter.
  const noidx = html.filter(p => p.noindex);
  const noidxImportant = noidx.filter(p => p.inlinks >= 3 || (p.links && false));
  if (noidx.length) F.push(finding(A, 'T24', noidxImportant.length ? 'high' : 'low', `${noidx.length} pages are noindex (${noidxImportant.length} linked from 3+ pages)`, { urls: noidx.map(p => p.url), evidence: { heavily_linked: noidxImportant.slice(0, 10).map(p => ({ url: p.url, inlinks: p.inlinks })) }, fix: 'Confirm each noindex is intentional; remove it from pages meant to rank (they are invisible in Search).', effort: [0.5, 0.05], impact: 'noindex' }));

  // Depth.
  const deep = M.indexable.filter(p => p.depth != null && p.depth > 3);
  if (deep.length) F.push(finding(A, 'T25', deep.length > total * 0.2 ? 'medium' : 'low', `${deep.length} indexable pages are more than 3 clicks from the home page`, { urls: deep.map(p => p.url), total, evidence: { max_depth: Math.max(...deep.map(p => p.depth)) }, fix: 'Flatten the architecture: link deep pages from category hubs, breadcrumbs or HTML sitemaps.', effort: [3, 0.05], impact: 'depth' }));

  // Response time.
  const ttfb = html.map(p => p.ttfb_ms).filter(Boolean);
  const slow = html.filter(p => p.ttfb_ms > 800);
  if (slow.length) F.push(finding(A, 'T26', slow.length > total * 0.3 ? 'high' : 'medium', `${slow.length} pages respond slower than 800 ms (median ${median(ttfb)} ms, p90 ${pct(ttfb, 0.9)} ms)`, { urls: slow.map(p => p.url), total, evidence: { median_ms: median(ttfb), p90_ms: pct(ttfb, 0.9) }, fix: 'Add full-page caching / CDN edge caching for HTML, and profile slow server routes.', effort: [6, 0], impact: 'speed', owner: 'Dev' }));
  const heavy = html.filter(p => p.bytes > 600 * 1024);
  if (heavy.length) F.push(finding(A, 'T27', 'low', `${heavy.length} HTML documents exceed 600 KB`, { urls: heavy.map(p => p.url), evidence: { largest_kb: Math.round(Math.max(...heavy.map(p => p.bytes)) / 1024) }, fix: 'Move inline data/JSON and SVG sprites out of the HTML; paginate very long listings.', effort: [2, 0.1], impact: 'speed', owner: 'Dev' }));

  // Duplicates.
  const byHash = {};
  for (const p of M.indexable) if (p.text_hash && p.words > 50) (byHash[p.text_hash] = byHash[p.text_hash] || []).push(p.url);
  const dupGroups = Object.values(byHash).filter(g => g.length > 1);
  if (dupGroups.length) F.push(finding(A, 'T28', 'high', `${dupGroups.reduce((s, g) => s + g.length, 0)} indexable pages are exact duplicates (${dupGroups.length} groups)`, { urls: dupGroups.flat(), evidence: { groups: dupGroups.slice(0, 10) }, fix: 'Consolidate each duplicate group into one URL (301) or canonicalise the copies to the primary.', effort: [1, 0.2], impact: 'duplicate' }));
  const near = nearDuplicates(M.indexable);
  if (near.length) F.push(finding(A, 'T29', 'medium', `${near.length} near-duplicate page pairs (≥90% similar body text)`, { urls: uniq(near.flat()), evidence: { pairs: near.slice(0, 12) }, fix: 'Differentiate the copy on each page (unique intro, specs, FAQs) or merge pages targeting the same intent.', effort: [1, 0.8], impact: 'duplicate', owner: 'Content' }));

  // URL hygiene.
  const ugly = html.filter(p => /[A-Z]/.test(new URL(p.url).pathname) || /_/.test(new URL(p.url).pathname) || p.url.length > 115 || (new URL(p.url).search.split('&').length > 2));
  if (ugly.length) F.push(finding(A, 'T30', 'low', `${ugly.length} URLs with uppercase, underscores, long paths or many parameters`, { urls: ugly.map(p => p.url), fix: 'Use short, lowercase, hyphenated URLs; 301 old variants when changing.', effort: [1, 0.05], impact: 'url', owner: 'Dev' }));

  // hreflang.
  const hl = html.filter(p => (p.hreflang || []).length);
  if (hl.length) {
    const invalid = hl.filter(p => p.hreflang.some(h => !/^(x-default|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/.test(h.lang || '')));
    const noSelf = hl.filter(p => !p.hreflang.some(h => strip(h.href) === strip(p.url)));
    if (invalid.length || noSelf.length) F.push(finding(A, 'T31', 'medium', `hreflang errors on ${uniq([...invalid, ...noSelf].map(p => p.url)).length} pages`, { urls: [...invalid, ...noSelf].map(p => p.url), evidence: { invalid_codes: invalid.length, missing_self_reference: noSelf.length }, fix: 'Use valid ISO language(-region) codes and include a self-referencing hreflang + x-default in every set.', effort: [2, 0.05], impact: 'hreflang', owner: 'Dev' }));
  }

  // Viewport / mobile.
  const noVp = html.filter(p => !p.viewport);
  if (noVp.length) F.push(finding(A, 'T32', 'high', `${noVp.length} pages have no mobile viewport meta tag`, { urls: noVp.map(p => p.url), fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">. Google indexes the mobile rendering.', effort: [0.5, 0], impact: 'mobile', owner: 'Dev' }));
  const mob = ctx.render && ctx.render.mobile_home;
  if (mob && mob.viewport_overflow) F.push(finding(A, 'T33', 'medium', 'Home page scrolls horizontally on a 412px phone screen', { affected: 1, urls: [mob.url], fix: 'Find the element wider than the viewport (often a fixed-width image, table or carousel) and constrain it with max-width:100%.', effort: [2, 0], impact: 'mobile', owner: 'Dev' }));
  if (mob && mob.tap_small > 10) F.push(finding(A, 'T34', 'low', `${mob.tap_small} tap targets smaller than 24px on mobile (home page)`, { affected: mob.tap_small, urls: [mob.url], fix: 'Give links/buttons at least 24×24px (48px recommended) of tappable area.', effort: [2, 0], impact: 'mobile', owner: 'Dev' }));

  // Core Web Vitals — field data (CrUX via PSI) first, lab second.
  cwv(F, A, ctx);

  // Google's OWN view of the priority URLs (URL Inspection API), when a Google login is connected.
  inspection(F, A, M, ctx);
  indexSample(F, A, ctx);

  // JS-only content: raw HTML vs rendered DOM.
  const diffs = renderDiffs(M, ctx);
  if (diffs.length) F.push(finding(A, 'T35', diffs.some(d => d.critical) ? 'high' : 'medium', `${diffs.length} pages change materially after JavaScript runs`, {
    urls: diffs.map(d => d.url), evidence: { pages: diffs.slice(0, 10) },
    fix: 'Server-render (SSR/SSG) the title, meta, canonical, H1, body copy and links so they exist in the initial HTML; do not rely on Google rendering JS to see them.', effort: [8, 0.5], impact: 'js_content', owner: 'Dev'
  }));
  return F;
}

// RFC 9309: the group for the most specific matching user-agent (else *),
// longest matching rule wins, Allow wins ties, * and $ supported.
function robotsGroups(text) {
  const groups = []; let cur = null, lastWasUA = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!lastWasUA || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasUA = true; }
    else { lastWasUA = false; if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ allow: k === 'allow', path: v }); }
  }
  return groups;
}
function robotsMatcher(text, agent) {
  const groups = robotsGroups(text);
  const g = groups.filter(x => x.agents.some(a => a !== '*' && agent.includes(a)));
  const rules = (g.length ? g : groups.filter(x => x.agents.includes('*'))).flatMap(x => x.rules).filter(r => r.path);
  const rx = p => new RegExp('^' + p.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  return path => {
    let best = null;
    for (const r of rules) if (rx(r.path).test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    return !best || best.allow;
  };
}

function cwv(F, A, ctx) {
  const psi = (ctx.psi || []).filter(Boolean);
  const urls = [];
  const bad = { lcp: [], cls: [], inp: [], tbt: [] };
  let source = '';
  for (const p of psi) {
    urls.push(p.url);
    const f = p.field || {}, l = p.lab || {};
    if (f.lcp && f.lcp.p75 > 2500) bad.lcp.push({ url: p.url, value: f.lcp.p75, kind: 'field' }); else if (!f.lcp && l.lcp > 2500) bad.lcp.push({ url: p.url, value: Math.round(l.lcp), kind: 'lab' });
    if (f.cls && f.cls.p75 / 100 > 0.1) bad.cls.push({ url: p.url, value: f.cls.p75 / 100, kind: 'field' }); else if (!f.cls && l.cls > 0.1) bad.cls.push({ url: p.url, value: Math.round(l.cls * 1000) / 1000, kind: 'lab' });
    if (f.inp && f.inp.p75 > 200) bad.inp.push({ url: p.url, value: f.inp.p75, kind: 'field' });
    if (l.tbt > 300) bad.tbt.push({ url: p.url, value: Math.round(l.tbt), kind: 'lab' });
    source = 'PageSpeed Insights (CrUX field where available, Lighthouse lab otherwise)';
  }
  if (!psi.length && ctx.render) {
    source = 'SEOAudit++ Chrome lab run (desktop, unthrottled — field data needs a PageSpeed key)';
    for (const p of (ctx.render.pages || [])) {
      if (p.lcp > 2500) bad.lcp.push({ url: p.url, value: p.lcp, kind: 'lab' });
      if (p.cls > 0.1) bad.cls.push({ url: p.url, value: p.cls, kind: 'lab' });
      if (p.tbt > 300) bad.tbt.push({ url: p.url, value: p.tbt, kind: 'lab' });
    }
  }
  const fix = {
    lcp: 'Preload the LCP image/font, serve it in AVIF/WebP at the displayed size, cut render-blocking CSS/JS, and cache HTML at the edge.',
    cls: 'Reserve space for images, embeds and ads (width/height or aspect-ratio), and avoid inserting banners above existing content.',
    inp: 'Break up long JavaScript tasks, defer third-party scripts and reduce hydration work on interaction.',
    tbt: 'Reduce main-thread JavaScript: code-split, remove unused libraries, defer third-party tags.'
  };
  const label = { lcp: 'LCP above 2.5 s', cls: 'CLS above 0.1', inp: 'INP above 200 ms', tbt: 'Total Blocking Time above 300 ms' };
  const code = { lcp: 'T36', cls: 'T37', inp: 'T38', tbt: 'T39' };
  for (const k of Object.keys(bad)) if (bad[k].length) F.push(finding(A, code[k], k === 'tbt' ? 'medium' : 'high', `Core Web Vitals: ${label[k]} on ${bad[k].length} tested pages`, {
    urls: bad[k].map(b => b.url), evidence: { measurements: bad[k], source }, fix: fix[k], effort: [8, 0.5], impact: 'cwv', owner: 'Dev'
  }));
}

function inspection(F, A, M, ctx) {
  const ins = ctx.inspection; if (!ins || !ins.ok) return;
  const R = (ins.results || []).filter(r => !r.error);
  const page = u => M.byUrl.get(u) || M.byUrl.get(String(u).replace(/\/?$/, '/')) || M.byUrl.get(String(u).replace(/\/$/, ''));
  const ev = { source: 'Search Console URL Inspection API', property: ins.site, inspected: R.length };
  const notIdx = R.filter(r => r.verdict !== 'PASS' && (page(r.url) || {}).indexable);
  if (notIdx.length) F.push(finding(A, 'T41', notIdx.length > R.length * 0.1 ? 'high' : 'medium', `Google has not indexed ${notIdx.length} of ${R.length} inspected pages that should rank`, {
    urls: notIdx.map(r => r.url), total: R.length, evidence: { ...ev, by_state: Object.entries(notIdx.reduce((o, r) => { o[r.coverage || 'unknown'] = (o[r.coverage || 'unknown'] || 0) + 1; return o; }, {})).map(([state, n]) => ({ state, n })), examples: notIdx.slice(0, 8).map(r => ({ url: r.url, coverage: r.coverage, last_crawl: r.last_crawl })) },
    fix: '"Discovered – not indexed": raise internal links to these URLs and list them in the sitemap. "Crawled – not indexed": make each page clearly distinct and substantial (Google judged it low-value or duplicate). Then request indexing in Search Console.', effort: [2, 0.3], impact: 'noindex', owner: 'SEO' }));
  const canon = R.filter(r => r.google_canonical && r.user_canonical && r.google_canonical.replace(/\/$/, '') !== r.user_canonical.replace(/\/$/, ''));
  if (canon.length) F.push(finding(A, 'T42', 'medium', `Google ignores the declared canonical on ${canon.length} inspected pages`, {
    urls: canon.map(r => r.url), total: R.length, evidence: { ...ev, examples: canon.slice(0, 8).map(r => ({ url: r.url, declared: r.user_canonical, google_chose: r.google_canonical })) },
    fix: 'Make the declared canonical consistent with every other signal Google uses: internal links, sitemap entry, hreflang and redirects should all point to the same URL; remove near-duplicate variants.', effort: [1, 0.2], impact: 'canonical', owner: 'SEO' }));
  const stale = R.filter(r => r.last_crawl && Date.now() - new Date(r.last_crawl).getTime() > 90 * 864e5 && (page(r.url) || {}).indexable);
  if (stale.length) F.push(finding(A, 'T43', 'low', `${stale.length} important pages were last crawled by Google more than 90 days ago`, {
    urls: stale.map(r => r.url), total: R.length, evidence: { ...ev, examples: stale.slice(0, 8).map(r => ({ url: r.url, last_crawl: r.last_crawl })) },
    fix: 'Link to these pages from frequently crawled pages (home, category hubs), keep their <lastmod> accurate in the sitemap and update their content.', effort: [1, 0.1], impact: 'crawl_waste', owner: 'SEO' }));
  const blocked = R.filter(r => (r.fetch && r.fetch !== 'SUCCESSFUL') || r.robots === 'DISALLOWED');
  if (blocked.length) F.push(finding(A, 'T44', 'high', `Google cannot fetch ${blocked.length} inspected pages (robots.txt block or fetch error)`, {
    urls: blocked.map(r => r.url), total: R.length, evidence: { ...ev, examples: blocked.slice(0, 8).map(r => ({ url: r.url, page_fetch: r.fetch, robots: r.robots })) },
    fix: 'Allow these URLs in robots.txt if they should rank; fix server/soft-404/redirect errors Google reports for them, then re-inspect.', effort: [1, 0.1], impact: 'robots', owner: 'Dev' }));
}

// Without Search Console: pages the sampled site: query could not find. Never called "not indexed", since site: can miss.
function indexSample(F, A, ctx) {
  const x = ctx.indexCheck; if (!x || !x.not_found.length) return;
  const seen = x.checked - x.unknown, share = seen ? x.not_found.length / seen : 0;
  F.push(finding(A, 'T50', share >= 0.2 ? 'high' : 'medium', `${x.not_found.length} of ${seen} sampled pages were not found in Google`, {
    urls: x.not_found, total: seen, evidence: { method: x.method, indexable: x.indexable, proven_by_rankings: x.proven_by_rankings, found: x.found, could_not_check: x.unknown, caution: 'site: can miss a page. Confirm in Search Console before acting on one URL.' },
    fix: 'Check each page is linked internally and in the sitemap, then connect Search Console and request indexing for those that still matter.', effort: [1, 0.2], impact: 'noindex', owner: 'SEO'
  }));
}
function renderDiffs(M, ctx) {
  const out = [];
  for (const r of ((ctx.render || {}).pages || [])) {
    const raw = M.byUrl.get(r.url) || M.byUrl.get(r.url.replace(/\/?$/, '/'));
    if (!raw || r.error || raw.status !== 200 || !r.title) continue;   // no raw page to compare
    const d = { url: r.url, changes: [] };
    if (strip(raw.title) !== strip(r.title)) d.changes.push({ field: 'title', raw: raw.title || '(none)', rendered: r.title });
    if (String(raw.meta_description || '').replace(/\s+/g, ' ').trim() !== String(r.meta_description || '').replace(/\s+/g, ' ').trim() && r.meta_description) d.changes.push({ field: 'meta description', raw: raw.meta_description || '(none)', rendered: r.meta_description.slice(0, 120) });
    if (strip(raw.canonical) !== strip(r.canonical) && r.canonical) d.changes.push({ field: 'canonical', raw: raw.canonical || '(none)', rendered: r.canonical });
    if (!(raw.h1 || []).length && (r.h1 || []).length) d.changes.push({ field: 'H1', raw: '(none)', rendered: r.h1[0] });
    if (raw.words > 0 && r.words > raw.words * 1.6 && r.words - raw.words > 150) d.changes.push({ field: 'body words', raw: raw.words, rendered: r.words });
    if (!raw.words && r.words > 150) d.changes.push({ field: 'body words', raw: 0, rendered: r.words });
    if (!(raw.jsonld || []).length && (r.jsonld || []).length) d.changes.push({ field: 'JSON-LD', raw: 0, rendered: r.jsonld.length });
    const rawLinks = (raw.links || []).filter(l => l.internal).length;
    if (r.internal_links > rawLinks * 1.5 && r.internal_links - rawLinks > 15) d.changes.push({ field: 'internal links', raw: rawLinks, rendered: r.internal_links });
    d.critical = d.changes.some(c => ['title', 'canonical', 'H1'].includes(c.field) || (c.field === 'body words' && c.raw < 100));
    if (d.changes.length) out.push(d);
  }
  return out;
}

function nearDuplicates(pages) {
  const ps = pages.filter(p => p.simhash).slice(0, 600);
  const pairs = [];
  const bits = h => BigInt('0x' + h);
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    if (ps[i].text_hash === ps[j].text_hash) continue;
    let x = bits(ps[i].simhash) ^ bits(ps[j].simhash), d = 0;
    while (x) { d += Number(x & 1n); x >>= 1n; }
    if (d <= 4) pairs.push([ps[i].url, ps[j].url]);
    if (pairs.length > 80) return pairs;
  }
  return pairs;
}

/* ================================== META ================================== */
function meta(M, ctx) {
  const F = [], A = 'meta';
  const P = M.indexable.length ? M.indexable : M.html;
  const total = P.length;
  const dupe = field => {
    const by = {};
    for (const p of P) { const v = strip(p[field]); if (v) (by[v] = by[v] || []).push(p.url); }
    return Object.entries(by).filter(([, u]) => u.length > 1);
  };
  const tLen = p => (p.title || '').length, dLen = p => (p.meta_description || '').length;
  const pushIf = (cond, ...args) => { if (cond) F.push(finding(...args)); };

  const noT = P.filter(p => !p.title);
  pushIf(noT.length, A, 'M01', 'critical', `${noT.length} pages have no <title>`, { urls: noT.map(p => p.url), total, fix: 'Write a unique, keyword-led title (50–60 characters) for each page.', effort: [0.5, 0.1], impact: 'title', owner: 'Content' });
  const dt = dupe('title');
  pushIf(dt.length, A, 'M02', 'high', `${dt.reduce((s, [, u]) => s + u.length, 0)} pages share ${dt.length} duplicate titles`, { urls: dt.flatMap(([, u]) => u), total, evidence: { groups: dt.slice(0, 12).map(([t, u]) => ({ title: t, pages: u.slice(0, 6), count: u.length })) }, fix: 'Make every title unique to the page’s own primary keyword; templates must inject the page-specific term.', effort: [0.5, 0.1], impact: 'title', owner: 'Content' });
  const longT = P.filter(p => tLen(p) > 60);
  pushIf(longT.length, A, 'M03', 'medium', `${longT.length} titles exceed 60 characters (truncated in results)`, { urls: longT.map(p => p.url), total, evidence: { examples: longT.slice(0, 8).map(p => ({ url: p.url, chars: tLen(p), title: p.title })) }, fix: 'Front-load the primary keyword and keep titles to ~50–60 characters.', effort: [0.3, 0.08], impact: 'title', owner: 'Content' });
  const shortT = P.filter(p => p.title && tLen(p) < 30);
  pushIf(shortT.length, A, 'M04', 'low', `${shortT.length} titles are under 30 characters`, { urls: shortT.map(p => p.url), total, evidence: { examples: shortT.slice(0, 8).map(p => ({ url: p.url, title: p.title })) }, fix: 'Expand thin titles with the primary keyword + qualifier + brand.', effort: [0.3, 0.08], impact: 'title', owner: 'Content' });
  const multiT = P.filter(p => p.titles > 1);
  pushIf(multiT.length, A, 'M05', 'medium', `${multiT.length} pages output more than one <title>`, { urls: multiT.map(p => p.url), fix: 'Emit a single <title> in <head>.', effort: [1, 0], impact: 'title', owner: 'Dev' });

  const noD = P.filter(p => !p.meta_description);
  pushIf(noD.length, A, 'M06', noD.length > total * 0.3 ? 'high' : 'medium', `${noD.length} pages have no meta description`, { urls: noD.map(p => p.url), total, fix: 'Write a 140–160 character description per page that answers the query and carries a call to action.', effort: [0.5, 0.1], impact: 'description', owner: 'Content' });
  const dd = dupe('meta_description');
  pushIf(dd.length, A, 'M07', 'medium', `${dd.reduce((s, [, u]) => s + u.length, 0)} pages share ${dd.length} duplicate meta descriptions`, { urls: dd.flatMap(([, u]) => u), evidence: { groups: dd.slice(0, 10).map(([t, u]) => ({ description: t.slice(0, 120), count: u.length, pages: u.slice(0, 5) })) }, fix: 'Rewrite each description for its own page and intent.', effort: [0.5, 0.1], impact: 'description', owner: 'Content' });
  const longD = P.filter(p => dLen(p) > 160), shortD = P.filter(p => p.meta_description && dLen(p) < 70);
  pushIf(longD.length, A, 'M08', 'low', `${longD.length} meta descriptions exceed 160 characters`, { urls: longD.map(p => p.url), fix: 'Trim to ~150–160 characters; keep the hook in the first 120.', effort: [0.3, 0.05], impact: 'description', owner: 'Content' });
  pushIf(shortD.length, A, 'M09', 'low', `${shortD.length} meta descriptions are under 70 characters`, { urls: shortD.map(p => p.url), fix: 'Expand with benefit + proof + call to action.', effort: [0.3, 0.05], impact: 'description', owner: 'Content' });

  const noH1 = P.filter(p => !(p.h1 || []).length);
  pushIf(noH1.length, A, 'M10', 'high', `${noH1.length} pages have no H1`, { urls: noH1.map(p => p.url), total, fix: 'Give each page one visible H1 stating its primary topic/keyword.', effort: [0.3, 0.1], impact: 'h1', owner: 'Content' });
  const multiH1 = P.filter(p => (p.h1 || []).length > 1);
  pushIf(multiH1.length, A, 'M11', 'low', `${multiH1.length} pages have multiple H1s`, { urls: multiH1.map(p => p.url), evidence: { examples: multiH1.slice(0, 6).map(p => ({ url: p.url, h1: p.h1.slice(0, 4) })) }, fix: 'Keep one H1; demote the rest to H2.', effort: [0.3, 0.05], impact: 'h1', owner: 'Dev' });

  const noOg = P.filter(p => !(p.og || {}).title || !(p.og || {}).image);
  pushIf(noOg.length, A, 'M12', 'low', `${noOg.length} pages are missing og:title or og:image`, { urls: noOg.map(p => p.url), total, fix: 'Add Open Graph title, description and a 1200×630 image so shares render as rich cards.', effort: [1, 0.02], impact: 'social', owner: 'Dev' });
  const noLang = P.filter(p => !p.lang);
  pushIf(noLang.length, A, 'M13', 'low', `${noLang.length} pages have no <html lang>`, { urls: noLang.map(p => p.url), fix: 'Set <html lang="en-IN"> (or the correct locale).', effort: [0.25, 0], impact: 'lang', owner: 'Dev' });

  // Data-led: the query a page actually earns impressions for is absent from its title.
  const gscPages = (ctx.gsc && ctx.gsc.current && ctx.gsc.current.byPageQuery) || null;
  if (gscPages) {
    const miss = [];
    for (const p of P) {
      const top = gscPages[strip(p.url)];
      if (!top || !top.query || top.impressions < 50) continue;
      const toks = top.query.split(/\s+/).filter(t => t.length > 2);
      const t = (p.title || '').toLowerCase();
      if (toks.length && toks.filter(x => t.includes(x)).length / toks.length < 0.5) miss.push({ url: p.url, query: top.query, impressions: top.impressions, position: top.position, title: p.title });
    }
    pushIf(miss.length, A, 'M14', 'medium', `${miss.length} pages' titles omit the query they get most impressions for`, { urls: miss.map(m => m.url), evidence: { pages: miss.sort((a, b) => b.impressions - a.impressions).slice(0, 15) }, fix: 'Put the page’s highest-impression query (from Search Console) into the title and H1.', effort: [0.3, 0.1], impact: 'ctr', owner: 'Content' });
  }
  // Without Search Console: the keyword a page ranks for with the most demand stands in for its top query.
  if (!gscPages && ctx.rankedPages) {
    const miss = [];
    for (const p of P) {
      const top = ctx.rankedPages[strip(p.url)];
      if (!top || top.volume < 50) continue;
      const toks = top.query.split(/\s+/).filter(t => t.length > 2), t = (p.title || '').toLowerCase();
      if (toks.length && toks.filter(x => t.includes(x)).length / toks.length < 0.5) miss.push({ url: p.url, keyword: top.query, searches: top.volume, position: top.position, title: p.title });
    }
    pushIf(miss.length, A, 'M14', 'medium', `${miss.length} pages' titles omit the keyword they rank for with the most searches`, { urls: miss.map(m => m.url), total: P.length, evidence: { source: 'DataForSEO ranked keywords (Search Console not connected)', pages: miss.sort((a, b) => b.searches - a.searches).slice(0, 15) }, fix: 'Put that keyword into the title and H1 where it matches the page.', effort: [0.5, 0.1], impact: 'title', owner: 'SEO' });
  }
  // Google replacing a title usually means it found it unhelpful; visible without any first-party data.
  const shown = (ctx.indexCheck || {}).titles || {};
  const rewritten = P.filter(p => shown[p.url] && require('./indexcheck').titleRewritten(p.title, shown[p.url])).map(p => ({ url: p.url, title: p.title, google_shows: shown[p.url] }));
  pushIf(rewritten.length, A, 'M16', 'low', `Google shows a different title on ${rewritten.length} sampled pages`, { urls: rewritten.map(r => r.url), total: Object.keys(shown).length, evidence: { pages: rewritten.slice(0, 15) }, fix: 'Rewrite these titles to say what the page delivers, so Google uses them as written.', effort: [0.25, 0.05], impact: 'title', owner: 'SEO' });
  // Data-led: CTR below what the page's position should earn.
  const lowCtr = (ctx.gsc && ctx.gsc.current && ctx.gsc.current.lowCtrPages) || [];
  pushIf(lowCtr.length, A, 'M15', 'high', `${lowCtr.length} pages earn a CTR well below their position's norm (Search Console)`, { urls: lowCtr.map(p => p.url), evidence: { pages: lowCtr.slice(0, 15), curve: lowCtr.length ? ctx.gsc.current.ctrCurveSource : '' }, fix: 'Rewrite title + description for these pages first: the impressions are already there, the snippet is losing the click.', effort: [0.5, 0.15], impact: 'ctr', owner: 'Content' });
  return F;
}

/* ================================ BACK END ================================= */
function backend(M, ctx) {
  const F = [], A = 'backend';
  const { html, summary } = M;
  const pr = summary.probes || {};
  const hdrs = html.map(p => p.headers || {});
  const any = k => hdrs.find(h => h[k]);
  const assets = Object.entries(summary.assets || {}).map(([url, a]) => ({ url, ...a }));
  const stack = stackOf(M, ctx);

  F.push(finding(A, 'B01', 'info', `Stack detected: ${stack.summary || 'not identified'}`, { affected: 0, evidence: stack, fix: 'Informational — the remedies below are written for this stack.' }));

  const leak = hdrs.filter(h => /\d/.test(h['X-Powered-By'] || '') || /\/\d/.test(h.Server || '')).length;
  if (leak) F.push(finding(A, 'B02', 'low', 'Server/framework version disclosed in response headers', { affected: leak, evidence: { server: (any('Server') || {}).Server, x_powered_by: (any('X-Powered-By') || {})['X-Powered-By'] }, fix: 'Remove version numbers from Server / X-Powered-By headers.', effort: [0.5, 0], impact: 'security', owner: 'Dev' }));

  const htmlNoComp = html.filter(p => !(p.headers || {})['Content-Encoding']);
  const assetNoComp = assets.filter(a => !a.third_party && /javascript|css|svg|json|text/.test(a.type || '') && !a.encoding && a.bytes > 1400);
  if (htmlNoComp.length > html.length * 0.5 || assetNoComp.length) F.push(finding(A, 'B03', 'high', `Text responses served uncompressed (${htmlNoComp.length} HTML pages, ${assetNoComp.length} CSS/JS files)`, {
    urls: [...htmlNoComp.map(p => p.url), ...assetNoComp.map(a => a.url)], evidence: { assets: assetNoComp.slice(0, 10).map(a => ({ url: a.url, kb: Math.round(a.bytes / 1024) })) },
    fix: 'Enable Brotli (preferred) or gzip for text/html, CSS, JS, SVG and JSON at the server/CDN.', effort: [1, 0], impact: 'speed', owner: 'Dev'
  }));
  const noCache = assets.filter(a => !a.third_party && a.status === 200 && !/max-age=(\d{6,}|[6-9]\d{5})|immutable/.test(a.cache || ''));
  if (noCache.length) F.push(finding(A, 'B04', 'medium', `${noCache.length} static files have short or no browser caching`, { urls: noCache.map(a => a.url), evidence: { examples: noCache.slice(0, 10).map(a => ({ url: a.url, cache_control: a.cache || '(none)' })) }, fix: 'Serve fingerprinted static assets with "Cache-Control: public, max-age=31536000, immutable".', effort: [1, 0], impact: 'speed', owner: 'Dev' }));

  const protos = ((ctx.render || {}).pages || []).map(p => (p.timing || {}).proto).filter(Boolean);
  if (protos.length && protos.every(p => p === 'http/1.1')) F.push(finding(A, 'B05', 'medium', 'Site is served over HTTP/1.1 (no HTTP/2 or HTTP/3)', { affected: 1, evidence: { protocols: uniq(protos) }, fix: 'Enable HTTP/2 (and HTTP/3) at the server or put the site behind a CDN that does.', effort: [2, 0], impact: 'speed', owner: 'Dev' }));

  const sec = ['Strict-Transport-Security', 'X-Content-Type-Options', 'Content-Security-Policy', 'Referrer-Policy', 'X-Frame-Options'];
  const missing = sec.filter(k => !hdrs.some(h => h[k]));
  if (missing.length) F.push(finding(A, 'B06', missing.includes('Strict-Transport-Security') ? 'medium' : 'low', `Missing security headers: ${missing.join(', ')}`, { affected: missing.length, evidence: { missing }, fix: 'Add HSTS (max-age≥31536000; includeSubDomains), nosniff, a CSP, Referrer-Policy and frame protection. They are trust signals and protect against injected spam.', effort: [2, 0], impact: 'security', owner: 'Dev' }));

  if (pr.soft404 && pr.soft404.status === 200) F.push(finding(A, 'B07', 'high', 'Soft 404: a non-existent URL returns 200 OK', { affected: 1, evidence: { status: 200 }, fix: 'Return a real 404 status for unknown URLs (keep the friendly page, change the status code).', effort: [1, 0], impact: 'crawl_waste', owner: 'Dev' }));
  if (pr.wp_users && pr.wp_users.status === 200 && /"slug"/.test(pr.wp_users.snippet || '')) F.push(finding(A, 'B08', 'medium', 'WordPress REST API exposes user accounts (/wp-json/wp/v2/users)', { affected: 1, fix: 'Restrict the users endpoint to authenticated requests (security plugin or rest_endpoints filter).', effort: [0.5, 0], impact: 'security', owner: 'Dev' }));
  if (pr.xmlrpc && pr.xmlrpc.status === 405 || pr.xmlrpc && pr.xmlrpc.status === 200) F.push(finding(A, 'B09', 'low', 'xmlrpc.php is enabled', { affected: 1, fix: 'Disable XML-RPC unless Jetpack/app publishing needs it — it is a brute-force and spam vector.', effort: [0.5, 0], impact: 'security', owner: 'Dev' }));
  if (pr.author_enum && pr.author_enum.status >= 300 && pr.author_enum.status < 400 && /author\//.test(pr.author_enum.location || '')) F.push(finding(A, 'B10', 'low', 'Author archives reveal usernames (?author=1 redirects to /author/<name>)', { affected: 1, evidence: { location: pr.author_enum.location }, fix: 'Block author enumeration and noindex thin author archives.', effort: [0.5, 0], impact: 'security', owner: 'Dev' }));
  const wpGen = html.find(p => /wordpress\s*\d/i.test(p.generator || ''));
  if (wpGen) F.push(finding(A, 'B11', 'low', `CMS version published in the generator tag (${wpGen.generator})`, { affected: 1, fix: 'Remove the generator meta tag.', effort: [0.25, 0], impact: 'security', owner: 'Dev' }));

  // Trailing-slash / case variants resolving separately.
  const slashDup = html.filter(p => html.some(q => q !== p && strip(q.url) === strip(p.url) && q.url !== p.url));
  if (slashDup.length) F.push(finding(A, 'B12', 'medium', `${slashDup.length} URLs resolve both with and without a trailing slash`, { urls: slashDup.map(p => p.url), fix: 'Pick one convention and 301 the other.', effort: [1, 0], impact: 'duplicate', owner: 'Dev' }));
  const rbType = (summary.robots || {}).content_type || '';
  if ((summary.robots || {}).status === 200 && rbType && !/text\/plain/.test(rbType)) F.push(finding(A, 'B13', 'low', `robots.txt served as ${rbType}`, { affected: 1, fix: 'Serve robots.txt as text/plain.', effort: [0.25, 0], impact: 'robots', owner: 'Dev' }));
  if (!pr.llms_txt || pr.llms_txt.status !== 200) F.push(finding(A, 'B14', 'info', 'No /llms.txt for AI answer engines', { affected: 0, fix: 'Optional: publish /llms.txt summarising key pages for LLM crawlers (emerging convention, no ranking effect proven).', effort: [1, 0], impact: 'none' }));

  // Server behaviour under the crawl.
  const refusals = summary.refusals || 0;
  if (refusals > 3) F.push(finding(A, 'B15', 'medium', `Server rate-limited or refused ${refusals} requests during a polite crawl`, { affected: refusals, fix: 'Check WAF/CDN bot rules so verified search-engine crawlers are never throttled (allow-list Googlebot/Bingbot by reverse DNS).', effort: [2, 0], impact: 'crawl_waste', owner: 'Dev' }));
  const wp = ctx.wordpress;
  if (wp && wp.ok) {
    if (wp.plugins_outdated && wp.plugins_outdated.length) F.push(finding(A, 'B16', 'medium', `${wp.plugins_outdated.length} WordPress plugins need updates`, { affected: wp.plugins_outdated.length, evidence: { plugins: wp.plugins_outdated.slice(0, 20) }, fix: 'Update plugins on staging first, then production.', effort: [2, 0.2], impact: 'security', owner: 'Dev' }));
  }
  return F;
}

function stackOf(M, ctx) {
  const hints = {};
  for (const p of M.html) for (const t of p.tech_hints || []) hints[t] = (hints[t] || 0) + 1;
  for (const p of ((ctx.render || {}).pages || [])) for (const t of p.tech || []) hints[t] = (hints[t] || 0) + 5;
  const hdr = (M.html[0] || {}).headers || {};
  const cdn = hdr['CF-Ray'] ? 'Cloudflare' : hdr['X-Vercel-Id'] ? 'Vercel' : /cloudfront/i.test(hdr.Via || '') ? 'CloudFront' : /fastly|varnish/i.test(`${hdr['X-Served-By'] || ''} ${hdr.Via || ''}`) ? 'Fastly/Varnish' : /akamai/i.test(hdr.Server || '') ? 'Akamai' : '';
  const order = ['wordpress', 'shopify', 'magento', 'drupal', 'wix', 'squarespace', 'webflow', 'nextjs', 'nuxt', 'gatsby', 'angular', 'vue', 'react', 'svelte', 'elementor', 'divi'];
  const found = order.filter(t => hints[t]);
  const jq = (M.html.find(p => p.jquery_version) || {}).jquery_version || ((ctx.render || {}).pages || []).map(p => p.jquery).find(Boolean) || '';
  return { cms_framework: found, server: hdr.Server || '', powered_by: hdr['X-Powered-By'] || '', cdn, generator: (M.html.find(p => p.generator) || {}).generator || '', jquery: jq,
    analytics: ['gtm', 'ga4', 'hubspot'].filter(t => hints[t]), summary: [found.slice(0, 3).join(' + '), cdn && `on ${cdn}`, hdr.Server && `(${hdr.Server})`].filter(Boolean).join(' ') };
}

/* ================================= SCHEMA ================================== */
const REQUIRED = {
  Organization: ['name'], LocalBusiness: ['name', 'address'], WebSite: ['name', 'url'], Product: ['name', ['offers', 'review', 'aggregateRating']],
  Offer: ['price', 'priceCurrency'], Article: ['headline', 'image', 'datePublished', 'author'], BlogPosting: ['headline', 'image', 'datePublished', 'author'], NewsArticle: ['headline', 'image', 'datePublished'],
  BreadcrumbList: ['itemListElement'], FAQPage: ['mainEntity'], Event: ['name', 'startDate', 'location'], VideoObject: ['name', 'thumbnailUrl', 'uploadDate'],
  Review: ['author', 'reviewRating'], AggregateRating: ['ratingValue', ['reviewCount', 'ratingCount']], JobPosting: ['title', 'datePosted', 'hiringOrganization', 'jobLocation'], Course: ['name', 'description', 'provider'],
  Recipe: ['name', 'image'], Person: ['name'], Service: ['name'], HowTo: ['name', 'step']
};
function flattenLd(blocks) {
  const out = [];
  const walk = n => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (n['@graph']) walk(n['@graph']);
    if (n['@type']) out.push(n);
    for (const [k, v] of Object.entries(n)) if (k !== '@graph' && typeof v === 'object') walk(v);
  };
  walk(blocks);
  return out;
}
const typesOf = n => [].concat(n['@type'] || []).map(String);
function template(p) {
  const path = (() => { try { return new URL(p.url).pathname.toLowerCase(); } catch { return ''; } })();
  if (path === '/' || path === '') return 'home';
  if (/\/(product|products|shop|item|p)\//.test(path) || (p.og || {}).type === 'product') return 'product';
  if (/\/(blog|blogs|news|article|articles|insights|post|posts)\/.+/.test(path) || (p.og || {}).type === 'article') return 'article';
  // Real location pages only: /policies/contact-information and /become-a-dealer are not store pages.
  if (/polic|support|become|terms|privacy/.test(path)) return 'page';
  if (/(^|\/)(store-locator|stores?|locations?|branch(es)?|dealers?|dealer-locator|showrooms?|find-a-[a-z-]+)(\/|$)/.test(path)) return 'local';
  if (/contact/.test(path)) return 'contact';
  if (/faq/.test(path)) return 'faq';
  if (/\/(careers?|jobs?)\/.+/.test(path)) return 'job';
  if (/event|summit|webinar/.test(path)) return 'event';
  return 'page';
}
const EXPECT = { home: ['Organization', 'WebSite'], product: ['Product'], article: ['Article', 'BlogPosting', 'NewsArticle'], local: ['LocalBusiness', 'Organization'], contact: ['Organization', 'LocalBusiness', 'ContactPage'], faq: ['FAQPage'], job: ['JobPosting'], event: ['Event'] };

function schema(M, ctx) {
  const F = [], A = 'schema';
  const P = M.indexable.length ? M.indexable : M.html;
  const typeCount = {};
  const none = [], errors = [], missingProps = [], wrongTemplate = [], assumed = [];
  // Google renders JavaScript, so JSON-LD injected by a script counts. Only the rendered sample shows it;
  // the other pages of a template where the sample gained JSON-LD are unverified, not "no schema".
  const rendered = new Map(((ctx.render || {}).pages || []).filter(r => (r.jsonld || []).length).map(r => [strip(r.url), r]));
  const injected = new Set(P.filter(p => !(p.jsonld || []).length && rendered.has(strip(p.url))).map(template));
  for (const p of P) {
    const nodes = flattenLd((p.jsonld || []).length ? p.jsonld : (rendered.get(strip(p.url)) || {}).jsonld || []);
    const types = uniq(nodes.flatMap(typesOf).concat((p.microdata || []).map(t => t.split('/').pop())));
    p.schema_types = types;
    types.forEach(t => typeCount[t] = (typeCount[t] || 0) + 1);
    if (!types.length && injected.has(template(p))) { assumed.push(p.url); p.schema_assumed = true; continue; }
    if (!types.length) none.push(p.url);
    if ((p.jsonld_errors || []).length) errors.push({ url: p.url, errors: p.jsonld_errors });
    for (const n of nodes) for (const t of typesOf(n)) {
      const req = REQUIRED[t];
      if (!req) continue;
      const miss = req.filter(r => Array.isArray(r) ? !r.some(x => n[x] != null) : n[r] == null || n[r] === '').map(r => Array.isArray(r) ? r.join('|') : r);
      if (miss.length) missingProps.push({ url: p.url, type: t, missing: miss });
    }
    const tpl = template(p);
    if (EXPECT[tpl] && !EXPECT[tpl].some(t => types.includes(t))) wrongTemplate.push({ url: p.url, template: tpl, expected: EXPECT[tpl], found: types });
  }
  const total = P.length;
  if (none.length) F.push(finding(A, 'S01', none.length > total * 0.5 ? 'high' : 'medium', `${none.length} of ${total} indexable pages carry no structured data`, { urls: none, total, fix: 'Add JSON-LD matching each template (Organization/WebSite site-wide, BreadcrumbList on inner pages, Product/Article/LocalBusiness/FAQ where relevant).', effort: [4, 0.05], impact: 'schema', owner: 'Dev' }));
  if (errors.length) F.push(finding(A, 'S02', 'high', `${errors.length} pages have JSON-LD that does not parse`, { urls: errors.map(e => e.url), evidence: { examples: errors.slice(0, 8) }, fix: 'Fix the JSON syntax (usually unescaped quotes or trailing commas from a template); invalid blocks are ignored entirely.', effort: [1, 0.1], impact: 'schema', owner: 'Dev' }));
  if (missingProps.length) F.push(finding(A, 'S03', 'medium', `${missingProps.length} schema entities miss properties required for rich results`, { urls: missingProps.map(m => m.url), evidence: { examples: missingProps.slice(0, 15) }, fix: 'Complete the required properties per type (see examples) so the entity is eligible for rich results.', effort: [1, 0.1], impact: 'schema', owner: 'Dev' }));
  if (wrongTemplate.length) F.push(finding(A, 'S04', 'medium', `${wrongTemplate.length} pages lack the schema type their template calls for`, { urls: wrongTemplate.map(w => w.url), evidence: { examples: wrongTemplate.slice(0, 15) }, fix: 'Add the expected type to each template (e.g. Product on product pages, Article on posts, Organization+WebSite on home).', effort: [2, 0.1], impact: 'schema', owner: 'Dev' }));
  if (assumed.length) F.push(finding(A, 'S10', 'info', `Structured data on ${assumed.length} pages is added by JavaScript and could not be verified page by page`, { affected: 0, evidence: { templates: [...injected], rendered_sample: rendered.size }, fix: 'Server-render JSON-LD where possible, so every crawler sees it without running scripts.', effort: [0, 0], impact: 'none' }));
  const deep = P.filter(p => p.depth >= 2 && !p.schema_assumed && !(p.schema_types || []).includes('BreadcrumbList'));
  if (deep.length > total * 0.3) F.push(finding(A, 'S05', 'low', `${deep.length} inner pages have no BreadcrumbList`, { urls: deep.map(p => p.url), fix: 'Emit BreadcrumbList JSON-LD matching the visible breadcrumb on all inner pages.', effort: [2, 0], impact: 'schema', owner: 'Dev' }));
  const home = P.find(p => template(p) === 'home');
  if (home && !(home.schema_types || []).some(t => /Organization|LocalBusiness|Corporation/.test(t))) F.push(finding(A, 'S06', 'high', 'Home page has no Organization entity (logo, sameAs, contact)', { affected: 1, urls: [home.url], fix: 'Add Organization JSON-LD on the home page with name, url, logo, sameAs (social profiles) and contactPoint — it feeds the knowledge panel.', effort: [1, 0], impact: 'schema', owner: 'Dev' }));
  const restricted = Object.keys(typeCount).filter(t => ['HowTo'].includes(t) || t === 'FAQPage' && typeCount[t] > 3);
  if (restricted.length) F.push(finding(A, 'S07', 'info', `Uses ${restricted.join(', ')} — rich results for these are restricted by Google now`, { affected: 0, fix: 'Keep the markup (harmless, helps AI answers) but do not count on the rich result.', effort: [0, 0], impact: 'none' }));

  // Competitor gap: types competitors use that the brand does not.
  const comp = {};
  for (const [dom, c] of Object.entries(ctx.competitorCrawls || {})) {
    const ts = uniq((c.pages || []).filter(p => p.status === 200).flatMap(p => flattenLd(p.jsonld || []).flatMap(typesOf)));
    for (const t of ts) (comp[t] = comp[t] || []).push(dom);
  }
  const gap = Object.entries(comp).filter(([t, d]) => !typeCount[t] && d.length >= 2 && !/WebPage|ImageObject|ListItem|SiteNavigationElement|EntryPoint|SearchAction|ReadAction|PropertyValue|ContactPoint|PostalAddress|GeoCoordinates|Thing|Brand|Offer|Place|WPHeader|WPFooter/.test(t));
  if (gap.length) F.push(finding(A, 'S08', 'medium', `${gap.length} schema types used by 2+ competitors are absent from the brand`, { affected: gap.length, evidence: { types: gap.map(([t, d]) => ({ type: t, competitors: d })) }, fix: 'Adopt the types that match real content on the site (never mark up content that is not visible).', effort: [3, 0], impact: 'schema', owner: 'Dev' }));
  // Rich-result errors Google itself reports (URL Inspection), when connected.
  const rich = ((ctx.inspection && ctx.inspection.ok && ctx.inspection.results) || []).filter(r => r.rich && r.rich.verdict === 'FAIL');
  if (rich.length) F.push(finding(A, 'S09', 'medium', `Google reports invalid rich-result markup on ${rich.length} inspected pages`, {
    urls: rich.map(r => r.url), evidence: { source: 'Search Console URL Inspection API', examples: rich.slice(0, 8).map(r => ({ url: r.url, items: r.rich.types })) },
    fix: 'Fix the listed errors in the JSON-LD (required properties, wrong types), validate with the Rich Results Test, then re-inspect.', effort: [1, 0.2], impact: 'schema', owner: 'Dev' }));
  return { findings: F, typeCount, competitorTypes: comp };
}

/* ================================= ON-PAGE ================================= */
function onpage(M, ctx) {
  const F = [], A = 'onpage';
  const P = M.indexable.length ? M.indexable : M.html;
  const total = P.length;
  const commercial = p => !/privacy|terms|cookie|disclaimer|login|cart|checkout|account|sitemap/.test(p.url);
  const thin = P.filter(p => commercial(p) && p.words < 300);
  if (thin.length) F.push(finding(A, 'O01', thin.length > total * 0.3 ? 'high' : 'medium', `${thin.length} indexable pages have thin content (<300 words)`, { urls: thin.map(p => p.url), total, evidence: { examples: thin.slice(0, 12).map(p => ({ url: p.url, words: p.words })) }, fix: 'Expand with the questions, specs, comparisons and proof searchers need — or merge/noindex pages with no unique purpose.', effort: [1, 1.5], impact: 'thin', owner: 'Content' }));
  const skip = P.filter(p => (p.heading_order || []).some((h, i, a) => i > 0 && h - a[i - 1] > 1));
  if (skip.length) F.push(finding(A, 'O02', 'low', `${skip.length} pages skip heading levels (e.g. H2 → H4)`, { urls: skip.map(p => p.url), fix: 'Keep a logical H1 → H2 → H3 outline; style with CSS, not heading level.', effort: [0.5, 0.05], impact: 'headings', owner: 'Dev' }));

  // Unique images by src — a logo in the header of 100 pages is one image to fix.
  const imgMap = new Map();
  for (const p of P) for (const i of (p.images || [])) { const k = i.src || `${p.url}#${imgMap.size}`; if (!imgMap.has(k)) imgMap.set(k, { ...i, page: p.url, pages: 0 }); imgMap.get(k).pages++; }
  const imgs = [...imgMap.values()];
  const noAlt = imgs.filter(i => i.alt === null || i.alt === undefined);
  if (noAlt.length) F.push(finding(A, 'O03', noAlt.length > imgs.length * 0.2 ? 'high' : 'medium', `${noAlt.length} of ${imgs.length} images have no alt attribute`, { urls: uniq(noAlt.map(i => i.page)), affected: noAlt.length, total: imgs.length, evidence: { examples: noAlt.slice(0, 15).map(i => ({ page: i.page, src: i.src })) }, fix: 'Describe each meaningful image in alt text (with the keyword where natural); use alt="" only for decoration.', effort: [0.5, 0.02], impact: 'images', owner: 'Content' }));
  const noDims = imgs.filter(i => !i.width && !i.height && !i.in_picture);
  if (noDims.length > 5) F.push(finding(A, 'O04', 'medium', `${noDims.length} images have no width/height (layout shift risk)`, { urls: uniq(noDims.map(i => i.page)), affected: noDims.length, fix: 'Set width and height (or CSS aspect-ratio) on every <img>.', effort: [1, 0.01], impact: 'cwv', owner: 'Dev' }));
  const legacy = imgs.filter(i => /\.(jpe?g|png|gif)(\?|$)/i.test(i.src) && !i.in_picture);
  // Image CDNs serve WebP/AVIF behind a .jpg address: judge by what was actually served.
  const servedImg = Object.values((M.summary || {}).assets || {}).filter(a => a && /^image\//.test(a.type || '') && !/svg/.test(a.type || ''));
  const servedModern = servedImg.length >= 3 && servedImg.filter(a => /webp|avif/.test(a.type)).length / servedImg.length >= 0.5;
  if (!servedModern && legacy.length > Math.max(5, imgs.length * 0.3)) F.push(finding(A, 'O05', 'medium', `${legacy.length} images served as JPEG/PNG/GIF without a WebP/AVIF source`, { urls: uniq(legacy.map(i => i.page)), affected: legacy.length, fix: 'Serve AVIF/WebP via <picture> or the CDN’s image transformer; typically 30–60% smaller.', effort: [2, 0.01], impact: 'speed', owner: 'Dev' }));
  const eager = P.filter(p => (p.images || []).length > 6 && (p.images || []).slice(4).every(i => i.loading !== 'lazy'));
  if (eager.length) F.push(finding(A, 'O06', 'low', `${eager.length} image-heavy pages load every image eagerly`, { urls: eager.map(p => p.url), fix: 'Add loading="lazy" to below-the-fold images (never to the LCP image).', effort: [1, 0], impact: 'speed', owner: 'Dev' }));

  const weak = P.filter(p => p.inlinks > 0 && p.inlinks < 3 && p.depth > 0);
  if (weak.length) F.push(finding(A, 'O07', 'medium', `${weak.length} indexable pages receive fewer than 3 internal links`, { urls: weak.map(p => p.url), evidence: { examples: weak.slice(0, 12).map(p => ({ url: p.url, inlinks: p.inlinks })) }, fix: 'Add contextual links from related pages using descriptive, keyword-rich anchors.', effort: [0.5, 0.2], impact: 'internal_links' }));
  const generic = P.flatMap(p => (p.links || []).filter(l => l.internal && l.generic && !l.in_nav).map(l => ({ page: p.url, anchor: l.anchor, href: l.href })));
  if (generic.length > 5) F.push(finding(A, 'O08', 'low', `${generic.length} internal links use generic anchors ("read more", "click here")`, { urls: uniq(generic.map(g => g.page)), affected: generic.length, evidence: { examples: generic.slice(0, 12) }, fix: 'Replace generic anchors with text that names the destination topic.', effort: [1, 0.02], impact: 'internal_links', owner: 'Content' }));

  // Keyword targeting from real ranking data.
  const cannibal = (ctx.cannibalisation || []).filter(c => c.urls.length > 1);
  if (cannibal.length) F.push(finding(A, 'O09', 'high', `${cannibal.length} keywords where 2+ brand URLs compete (cannibalisation)`, { urls: uniq(cannibal.flatMap(c => c.urls)), affected: cannibal.length, evidence: { keywords: cannibal.slice(0, 15) }, fix: 'Choose one target URL per keyword; consolidate or differentiate the others and point internal anchors at the target.', effort: [1, 0.5], impact: 'cannibal', owner: 'SEO' }));
  const unmapped = (ctx.unmappedPrimaries || []);
  if (unmapped.length) F.push(finding(A, 'O10', 'high', `${unmapped.length} narrative primary keywords have no page targeting them`, { affected: unmapped.length, evidence: { keywords: unmapped.slice(0, 20) }, fix: 'Create (or re-purpose) one dedicated page per primary keyword with it in the title, H1, URL and opening paragraph.', effort: [6, 0], impact: 'content_gap', owner: 'Content' }));
  const depthGap = ctx.contentDepth;
  if (depthGap && depthGap.competitor_median && depthGap.brand_median != null && depthGap.brand_median < depthGap.competitor_median * 0.6) F.push(finding(A, 'O11', 'medium', `Brand pages carry ${depthGap.brand_median} words vs competitors' ${depthGap.competitor_median} (median, comparable pages)`, { affected: 1, evidence: depthGap, fix: 'Bring key commercial pages to parity in depth: FAQs, specs, comparisons, proof.', effort: [4, 0], impact: 'thin', owner: 'Content' }));
  return F;
}

/* ================================ BACKLINKS ================================= */
function backlinks(L, ctx) {
  const F = [], A = 'backlinks';
  if (!L || !L.brand) return [finding(A, 'L00', 'info', 'Backlink data unavailable — connect Ahrefs or DataForSEO in Settings', { affected: 0, fix: 'Add an Ahrefs token or DataForSEO credentials.' })];
  const b = L.brand, comps = L.competitors || [];
  const rd = c => c.refdomains ?? null;
  // Clean counts compare like with like when every domain has one: a competitor can be just as inflated.
  const allClean = comps.length && [b, ...comps].every(c => c.refdomains_clean != null);
  const rdC = c => (allClean ? c.refdomains_clean : rd(c));
  const leader = comps.filter(c => rdC(c) != null).sort((x, y) => rdC(y) - rdC(x))[0];
  // A link-spam blast inflates the count: Dukes showed 2,897 referring domains, 2,769 of them one anchor.
  const SPAM_ANCHOR = /\b(seo|backlinks?|casino|betting|slots?|viagra|porn|loan|escort)\b/i;
  const spamAnchors = (L.anchors || []).filter(a => SPAM_ANCHOR.test(a.anchor || '') && !(ctx.seeds || []).some(s => SPAM_ANCHOR.test(s)));
  // DataForSEO's filter counts them all; a spam anchor alone only catches the blast it can read.
  const measuredClean = b.refdomains_clean != null && (b.refdomains_dfs ?? rd(b)) != null;
  const rawRd = measuredClean ? (b.refdomains_dfs ?? rd(b)) : rd(b);
  const spamRd = measuredClean ? Math.max(0, rawRd - b.refdomains_clean) : Math.min(rd(b) || 0, spamAnchors.reduce((s, a) => s + (a.refdomains || 0), 0));
  const spamShare = rawRd ? spamRd / rawRd : 0;
  const cleanRd = measuredClean ? b.refdomains_clean : (rd(b) != null ? rd(b) - (spamShare >= 0.2 ? spamRd : 0) : null);
  if (spamShare >= 0.2 && rawRd >= 20) F.push(finding(A, 'L09', 'high', measuredClean ? `${spamRd} of ${rawRd} referring domains are spam (spam score 30 or more); ${cleanRd} are clean` : `${spamRd} of ${rawRd} referring domains look like a link-spam blast (the same spam anchor)`, { affected: spamRd, total: rawRd, evidence: { anchors: spamAnchors.slice(0, 8), clean_referring_domains: cleanRd, source: measuredClean ? 'DataForSEO referring domains, spam score under 30' : 'anchor text' }, fix: 'Do not count these as authority. Review a sample, and disavow only if a manual action or a clear ranking drop follows, since Google usually ignores them. Then build real links from the link-gap list.', effort: [4, 0], impact: 'toxic', owner: 'SEO' }));
  if (leader && cleanRd != null && rdC(leader) > cleanRd * 1.3) F.push(finding(A, 'L01', rdC(leader) > cleanRd * 3 ? 'critical' : 'high', `${allClean ? 'Clean referring' : 'Referring'} domains: brand ${cleanRd}${!allClean && cleanRd !== rd(b) ? ` (after removing ${rd(b) - cleanRd} spam)` : ''} vs leader ${leader.domain} ${rdC(leader)}`, {
    affected: rdC(leader) - cleanRd, evidence: { table: [b, ...comps].map(c => ({ domain: c.domain, refdomains: rd(c), refdomains_clean: c.refdomains_clean, dr: c.dr, dfs_rank: c.rank })) },
    fix: 'Close the referring-domain gap with the link-gap list (sites linking to 2+ competitors but not you), digital PR and partner links.', effort: [40, 0], impact: 'authority', owner: 'SEO'
  }));
  const avgDr = comps.map(c => c.dr).filter(x => x != null);
  if (b.dr != null && avgDr.length && b.dr < (avgDr.reduce((s, x) => s + x, 0) / avgDr.length) - 5) F.push(finding(A, 'L02', 'high', `Domain Rating ${b.dr} vs competitor average ${Math.round(avgDr.reduce((s, x) => s + x, 0) / avgDr.length)}`, { affected: 1, evidence: { brand: b.dr, competitors: comps.map(c => ({ domain: c.domain, dr: c.dr })) }, fix: 'Prioritise links from high-DR, topically relevant domains; DR moves slowly so start now.', effort: [0, 0], impact: 'authority' }));
  // Without Ahrefs, DataForSEO's rank (0–1000) gives the same comparison.
  const compRank = comps.map(c => c.rank).filter(x => x != null);
  if (b.dr == null && b.rank != null && compRank.length) { const av = compRank.reduce((s, x) => s + x, 0) / compRank.length; if (b.rank < av * 0.85) F.push(finding(A, 'L02', 'high', `Authority rank ${b.rank} vs competitor average ${Math.round(av)} (DataForSEO, 0–1000)`, { affected: 1, evidence: { table: [b, ...comps].map(c => ({ domain: c.domain, dfs_rank: c.rank })) }, fix: 'Earn links from higher-authority sites: the gap decides how fast the brand can out-rank them.', effort: [40, 0], impact: 'authority', owner: 'SEO' })); }
  if (L.velocity && L.velocity.brand && L.velocity.brand.change != null && L.velocity.brand.change < 0) F.push(finding(A, 'L03', 'high', `Referring domains fell ${Math.abs(L.velocity.brand.change)} over the audit period`, { affected: Math.abs(L.velocity.brand.change), evidence: L.velocity, fix: 'Investigate lost links (broken pages, removed mentions) and reclaim them.', effort: [6, 0], impact: 'authority' }));
  const gap = L.linkGap || [];
  if (gap.length) F.push(finding(A, 'L04', 'high', `${gap.length} domains link to 2+ competitors but not to the brand`, { affected: gap.length, evidence: { top: gap.slice(0, 40) }, fix: 'Work this list top-down: these sites already link in the category, so a relevant asset or relationship converts best.', effort: [2, 0.4], impact: 'authority' }));
  const toxic = (L.toxic || []);
  if (toxic.length && !(measuredClean && spamShare >= 0.2)) F.push(finding(A, 'L05', toxic.length > 20 ? 'medium' : 'low', `${toxic.length}${L.toxic_sample ? ` of the ${L.toxic_sample} highest-ranked` : ''} referring domains sampled look toxic (spam score ≥ 30)`, { affected: toxic.length, evidence: { domains: toxic.slice(0, 30) }, fix: 'Review manually; disavow only clearly manipulative domains (most low-quality links are simply ignored by Google).', effort: [2, 0.05], impact: 'toxic' }));
  const anchors = L.anchors || [];
  if (anchors.length) {
    const tot = anchors.reduce((s, a) => s + (a.refdomains || 0), 0) || 1;
    const brandTok = String(ctx.brand || '').toLowerCase().split(/\s+/)[0];
    const branded = anchors.filter(a => String(a.anchor || '').toLowerCase().includes(brandTok) || String(a.anchor || '').includes(hostOf(ctx.domain))).reduce((s, a) => s + a.refdomains, 0);
    const isBranded = a => String(a.anchor || '').toLowerCase().includes(brandTok) || String(a.anchor || '').includes(hostOf(ctx.domain));
    const wholeWord = (t, w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(t);
    const money = anchors.filter(a => !isBranded(a) && !SPAM_ANCHOR.test(a.anchor || '') && (ctx.seeds || []).some(s => wholeWord(String(a.anchor || '').toLowerCase(), s.toLowerCase()))).reduce((s, a) => s + a.refdomains, 0);
    if (money / tot > 0.15) F.push(finding(A, 'L06', 'medium', `Exact-match commercial anchors are ${Math.round(100 * money / tot)}% of the anchor profile`, { affected: 1, evidence: { branded_pct: Math.round(100 * branded / tot), commercial_pct: Math.round(100 * money / tot), top: anchors.slice(0, 15) }, fix: 'Diversify new links toward branded and natural anchors.', effort: [0, 0], impact: 'toxic' }));
  }
  // A target our crawl saw answering is not broken, whatever a link index last recorded.
  const answered = new Set(((ctx.crawl || {}).pages || []).filter(r => r.status >= 200 && r.status < 400).map(r => strip(r.url)));
  const broken = (L.broken || []).filter(x => !answered.has(strip(x.to)));
  if (broken.length) F.push(finding(A, 'L07', 'high', `${broken.length} backlinks point at broken brand URLs`, { affected: broken.length, urls: uniq(broken.map(x => x.to)), evidence: { examples: broken.slice(0, 20) }, fix: '301 each broken target to its closest live page — reclaimed equity with zero outreach.', effort: [1, 0.05], impact: 'authority', owner: 'Dev' }));
  if (b.dofollow_ratio != null && b.dofollow_ratio < 0.5) F.push(finding(A, 'L08', 'low', `Only ${Math.round(b.dofollow_ratio * 100)}% of referring domains pass followed links`, { affected: 1, fix: 'Weight outreach toward editorial (followed) placements rather than directories/social.', effort: [0, 0], impact: 'authority' }));
  return F;
}

/* =================================== CODE =================================== */
function code(M, ctx) {
  const F = [], A = 'code';
  const P = M.html;
  const blockJs = P.filter(p => (p.scripts || []).some(s => s.in_head && !s.async && !s.defer && !s.module));
  if (blockJs.length) F.push(finding(A, 'C01', 'high', `${blockJs.length} pages load render-blocking scripts in <head>`, { urls: blockJs.map(p => p.url), evidence: { examples: blockJs.slice(0, 6).map(p => ({ url: p.url, scripts: p.scripts.filter(s => s.in_head && !s.async && !s.defer).map(s => s.src).slice(0, 6) })) }, fix: 'Add defer (or async for independent scripts) or move them before </body>.', effort: [2, 0], impact: 'speed', owner: 'Dev' }));
  const manyCss = P.filter(p => (p.stylesheets || []).filter(s => s.in_head && !/print/.test(s.media)).length > 4);
  if (manyCss.length) F.push(finding(A, 'C02', 'medium', `${manyCss.length} pages load more than 4 render-blocking stylesheets`, { urls: manyCss.map(p => p.url), fix: 'Inline critical CSS, combine/minify the rest and load non-critical CSS asynchronously.', effort: [4, 0], impact: 'speed', owner: 'Dev' }));
  const R = ((ctx.render || {}).pages || []).filter(p => !p.error);
  // One entry per FILE (a bundle shared by six pages is one bundle), keeping the
  // page where most of it went unused.
  const dedupe = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); const c = m.get(k); if (!c || x.pct_unused > c.pct_unused) m.set(k, x); } return [...m.values()]; };
  const jsCov = dedupe(R.flatMap(p => (p.js_coverage || []).filter(j => j.url && j.url !== p.url && !j.error && j.bytes > 20000)), j => j.url.split('?')[0]);
  const cssCov = dedupe(R.flatMap(p => (p.css_coverage || []).filter(c => !c.error && c.bytes > 10000)), c => `${c.bytes}`);
  const unusedJs = jsCov.reduce((s, j) => s + j.unused, 0), totJs = jsCov.reduce((s, j) => s + j.bytes, 0);
  if (totJs && unusedJs / totJs > 0.4) F.push(finding(A, 'C03', 'high', `${Math.round(100 * unusedJs / totJs)}% of JavaScript is unused on load (${Math.round(unusedJs / 1024)} KB of ${Math.round(totJs / 1024)} KB, sampled pages)`, { affected: jsCov.filter(j => j.pct_unused > 50).length, urls: R.map(p => p.url), evidence: { files: uniq(jsCov.sort((a, b) => b.unused - a.unused).map(j => JSON.stringify({ url: j.url, kb: Math.round(j.bytes / 1024), unused_pct: j.pct_unused }))).slice(0, 12).map(s => JSON.parse(s)) }, fix: 'Code-split by route, lazy-load below-the-fold widgets, drop unused libraries.', effort: [12, 0], impact: 'speed', owner: 'Dev' }));
  const unusedCss = cssCov.reduce((s, c) => s + c.unused, 0), totCss = cssCov.reduce((s, c) => s + c.bytes, 0);
  if (totCss && unusedCss / totCss > 0.5) F.push(finding(A, 'C04', 'medium', `${Math.round(100 * unusedCss / totCss)}% of CSS is unused on load (${Math.round(unusedCss / 1024)} KB)`, { affected: cssCov.length, urls: R.map(p => p.url), fix: 'Purge unused CSS at build time and split CSS per template.', effort: [6, 0], impact: 'speed', owner: 'Dev' }));
  const weights = R.map(p => {
    const res = p.resources || [];
    const js = res.filter(r => r.type === 'script').reduce((s, r) => s + r.bytes, 0);
    const host = hostOf(p.url);
    const third = res.filter(r => { try { return !hostOf(r.url).endsWith(host); } catch { return false; } });
    return { url: p.url, requests: res.length, js_kb: Math.round(js / 1024), total_kb: Math.round(res.reduce((s, r) => s + r.bytes, 0) / 1024), third_party: third.length, third_domains: uniq(third.map(r => hostOf(r.url))).length };
  });
  const heavyJs = weights.filter(w => w.js_kb > 500);
  if (heavyJs.length) F.push(finding(A, 'C05', 'high', `${heavyJs.length} sampled pages ship more than 500 KB of JavaScript`, { urls: heavyJs.map(w => w.url), evidence: { pages: weights }, fix: 'Set a JS budget (≤300 KB compressed), audit third-party tags, remove duplicate libraries.', effort: [10, 0], impact: 'speed', owner: 'Dev' }));
  const manyReq = weights.filter(w => w.requests > 120);
  if (manyReq.length) F.push(finding(A, 'C06', 'medium', `${manyReq.length} pages make more than 120 requests`, { urls: manyReq.map(w => w.url), evidence: { pages: manyReq }, fix: 'Bundle, sprite and lazy-load; cap third-party tags.', effort: [6, 0], impact: 'speed', owner: 'Dev' }));
  // A failed image or favicon request is not a JavaScript error.
  const realErr = c => c.level === 'SEVERE' && !/Failed to load resource/i.test(c.msg || '');
  const errs = R.filter(p => (p.console || []).some(realErr) || (p.page_errors || []).length);
  if (errs.length) F.push(finding(A, 'C07', 'medium', `${errs.length} sampled pages throw JavaScript errors`, { urls: errs.map(p => p.url), evidence: { examples: errs.slice(0, 6).map(p => ({ url: p.url, errors: [...(p.page_errors || []), ...(p.console || []).filter(realErr).map(c => c.msg)].slice(0, 5) })) }, fix: 'Fix the errors — a thrown error can stop content or links rendering for Google too.', effort: [2, 0.5], impact: 'js_content', owner: 'Dev' }));
  const bigDom = P.filter(p => p.dom_nodes > 1500);
  if (bigDom.length) F.push(finding(A, 'C08', bigDom.length > P.length * 0.3 ? 'medium' : 'low', `${bigDom.length} pages exceed 1,500 DOM nodes`, { urls: bigDom.map(p => p.url), evidence: { largest: Math.max(...bigDom.map(p => p.dom_nodes)) }, fix: 'Simplify page-builder markup, virtualise long lists, remove hidden duplicate menus.', effort: [6, 0], impact: 'speed', owner: 'Dev' }));
  const inlineBloat = P.filter(p => p.inline_js_bytes + p.inline_css_bytes > 100 * 1024);
  if (inlineBloat.length) F.push(finding(A, 'C09', 'low', `${inlineBloat.length} pages carry >100 KB of inline JS/CSS`, { urls: inlineBloat.map(p => p.url), fix: 'Move large inline blocks to cacheable external files.', effort: [3, 0], impact: 'speed', owner: 'Dev' }));
  const dupIds = P.filter(p => p.duplicate_ids > 0);
  if (dupIds.length) F.push(finding(A, 'C10', 'low', `${dupIds.length} pages repeat element IDs`, { urls: dupIds.map(p => p.url), fix: 'Make IDs unique (breaks anchors, labels and scripts).', effort: [1, 0.05], impact: 'quality', owner: 'Dev' }));
  const depr = P.filter(p => Object.keys(p.deprecated_tags || {}).length);
  if (depr.length) F.push(finding(A, 'C11', 'low', `${depr.length} pages use deprecated HTML tags`, { urls: depr.map(p => p.url), evidence: { tags: depr.slice(0, 5).map(p => p.deprecated_tags) }, fix: 'Replace <font>/<center>/<marquee> etc. with CSS.', effort: [1, 0.05], impact: 'quality', owner: 'Dev' }));
  const noDoctype = P.filter(p => !p.doctype);
  if (noDoctype.length) F.push(finding(A, 'C12', 'low', `${noDoctype.length} pages have no <!DOCTYPE html>`, { urls: noDoctype.map(p => p.url), fix: 'Start every document with <!DOCTYPE html> (quirks mode otherwise).', effort: [0.5, 0], impact: 'quality', owner: 'Dev' }));
  const jsLinks = P.filter(p => p.js_links > 3);
  if (jsLinks.length) F.push(finding(A, 'C13', 'medium', `${jsLinks.length} pages navigate with JavaScript-only links (onclick / javascript:)`, { urls: jsLinks.map(p => p.url), evidence: { examples: jsLinks.slice(0, 6).map(p => ({ url: p.url, js_links: p.js_links })) }, fix: 'Use real <a href> links; crawlers do not click.', effort: [2, 0.1], impact: 'internal_links', owner: 'Dev' }));
  const jq = (M.html.find(p => p.jquery_version) || {}).jquery_version || R.map(p => p.jquery).find(Boolean);
  if (jq && /^(1\.|2\.|3\.[0-4]\.)/.test(jq)) F.push(finding(A, 'C14', 'medium', `jQuery ${jq} is outdated (known XSS issues below 3.5)`, { affected: 1, fix: 'Upgrade to jQuery 3.7+ (with jquery-migrate while testing) or remove it.', effort: [4, 0], impact: 'security', owner: 'Dev' }));
  return { findings: F, weights };
}


/* ======================= GOOGLE BUSINESS LISTINGS (LOCAL) ======================= */
// Brand vs each competitor: the listing itself (DataForSEO Business Data per city, the live
// Google Maps panel read in a browser, the owner's Business Profile API when connected),
// local-pack share in the fetched results pages, and the site's own local markup (crawl).
const medianOf = a => { const s = a.filter(x => x != null && !isNaN(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
function listingSummary(lm, d) {
  const L = ((lm.collect || {}).listings || {})[d] || [];
  const words = ((lm.collect || {}).words || {})[d] || [];
  const live0 = (((lm.collect || {}).live || {}).results || []).find(r => r.kind === 'maps' && r.domain === d && !r.error);
  // The live panel counts only if it is provably this brand's listing (its website, or its name and no dealer wording).
  const liveSite = live0 ? hostOf(live0.website || '') : '';
  const live = live0 && live0.name && ((liveSite && (liveSite === d || liveSite.endsWith(`.${d}`))) || (words.some(w => new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(String(live0.name).toLowerCase())) && !/\b(dealer|distributor|authori[sz]ed|service cent(er|re))\b/i.test(live0.name))) ? live0 : null;
  const ok = L.filter(x => !x.error);
  const found = ok.filter(x => x.found);
  const site = x => x.domain || hostOf(x.website || '') || '';
  return {
    cities_checked: ok.length, found: found.length,
    claimed: found.length ? found.filter(x => x.claimed === true).length : null, unclaimed: found.filter(x => x.claimed === false).map(x => x.city),
    rating: found.length ? medianOf(found.map(x => x.rating)) : (live && live.rating) || null,
    reviews: found.length ? medianOf(found.map(x => x.reviews)) : (live && live.reviews) || null,
    website_ok: found.length ? found.filter(x => site(x) && (site(x) === d || site(x).endsWith('.' + d))).length : null,
    no_website: found.filter(x => !site(x)).map(x => x.city), no_hours: found.filter(x => !x.hours).map(x => x.city), no_phone: found.filter(x => !x.phone).map(x => x.city),
    photos: medianOf(found.map(x => x.photos)), categories: [...new Set(found.flatMap(x => [x.category, ...(x.additional_categories || [])]).filter(Boolean))],
    live: live ? { name: live.name, rating: live.rating, reviews: live.reviews, category: live.category, website: live.website, claim_prompt: live.claim_prompt, hours: live.hours, url: live.url } : null
  };
}
function local(M, ctx) {
  const F = [], A = 'local', lm = ctx.localMerchant || {};
  const d = ctx.domain, comps = (ctx.competitorDomains || []).filter(Boolean);
  const brand = listingSummary(lm, d), others = comps.map(c => ({ domain: c, ...listingSummary(lm, c) }));
  const vis = (lm.visibility || {}).by || {};
  const measured = brand.cities_checked || brand.live || (lm.visibility && lm.visibility.local_pack_pages) || (lm.gbp && lm.gbp.ok);
  if (!measured) {
    F.push(finding(A, 'G00', 'info', 'Google Business listings not measured', { affected: 0, evidence: { why: 'Needs DataForSEO, the browser check or a connected Business Profile.' }, fix: 'Connect a source in Settings.', impact: 'none' }));
    return F;
  }
  const table = [{ domain: d, ...brand, local_pack_share: (vis[d] || {}).local_pack_share }, ...others.map(o => ({ ...o, local_pack_share: (vis[o.domain] || {}).local_pack_share }))]
    .map(r => ({ domain: r.domain, found: `${r.found}/${r.cities_checked}`, claimed: r.claimed, rating: r.rating, reviews: r.reviews, local_pack_share_pct: r.local_pack_share ?? null, categories: r.categories.slice(0, 4) }));
  const ev = { comparison: table, sources: ['DataForSEO Business Data', 'Google Maps (browser check)', lm.visibility ? lm.visibility.source : null].filter(Boolean) };
  if (brand.cities_checked && brand.found < brand.cities_checked) F.push(finding(A, 'G01', 'high', `No Google Business listing found for the brand in ${brand.cities_checked - brand.found} of ${brand.cities_checked} cities checked`, {
    affected: brand.cities_checked - brand.found, total: brand.cities_checked, evidence: ev, impact: 'authority', owner: 'SEO', effort: [3, 1],
    fix: 'Create (or claim) a Business Profile for each showroom/dealer location with the exact legal brand name, the primary category competitors rank with, the local address and phone, and a link to that city\'s page on the site; verify every location.' }));
  const unclaimed = [...brand.unclaimed, ...((brand.live && brand.live.claim_prompt) ? ['live listing shows "Own this business?"'] : [])];
  if (unclaimed.length) F.push(finding(A, 'G02', 'high', `The brand's Google listing is unclaimed (${unclaimed.join(', ')})`, { affected: unclaimed.length, evidence: { ...ev, unclaimed }, impact: 'authority', owner: 'SEO', effort: [1, 0.5],
    fix: 'Claim and verify the listing from business.google.com (owner or an authorised manager); until it is claimed anyone can suggest edits and the brand cannot reply to reviews.' }));
  const cR = medianOf(others.map(o => o.rating)), cV = medianOf(others.map(o => o.reviews));
  if (brand.rating != null && ((cR != null && brand.rating < cR - 0.2) || brand.rating < 4.0)) F.push(finding(A, 'G03', 'medium', `Google rating ${brand.rating} vs competitors' median ${cR ?? 'not measured'}`, { affected: 1, evidence: ev, impact: 'ctr', owner: 'SEO', effort: [4, 0],
    fix: 'Ask every delivered customer for a review (SMS/WhatsApp link to the listing\'s review form), reply to every negative review within 48 h with a fix, and resolve the recurring complaint themes the reviews name.' }));
  if (brand.reviews != null && cV != null && brand.reviews < cV * 0.5) F.push(finding(A, 'G04', 'medium', `${brand.reviews} Google reviews vs competitors' median ${cV}`, { affected: 1, evidence: ev, impact: 'ctr', owner: 'SEO', effort: [4, 0],
    fix: 'Build a review request into delivery and service hand-over at every location; review count and recency are local-ranking signals and drive the local pack.' }));
  const compCats = [...new Set(others.flatMap(o => o.categories))];
  const missingCats = compCats.filter(c => !brand.categories.includes(c) && others.filter(o => o.categories.includes(c)).length >= 2);
  if (brand.found && missingCats.length) F.push(finding(A, 'G05', 'low', `Business categories competitors use that the brand's listing lacks: ${missingCats.slice(0, 4).join(', ')}`, { affected: missingCats.length, evidence: { ...ev, missing_categories: missingCats }, impact: 'authority', owner: 'SEO', effort: [0.5, 0.1],
    fix: 'Add the relevant secondary categories (only those that describe what the location really offers) in Business Profile → Edit profile → Business category.' }));
  const gaps = [...brand.no_website.map(c => `${c}: no website`), ...brand.no_hours.map(c => `${c}: no hours`), ...brand.no_phone.map(c => `${c}: no phone`), ...(brand.website_ok != null && brand.found && brand.website_ok < brand.found ? [`${brand.found - brand.website_ok} listing(s) link to another site`] : [])];
  if (gaps.length) F.push(finding(A, 'G06', 'medium', `Incomplete Google listing details (${gaps.length})`, { affected: gaps.length, evidence: { ...ev, gaps }, impact: 'ctr', owner: 'SEO', effort: [0.5, 0.2],
    fix: 'Complete every listing: the brand\'s own city/dealer page as the website, opening hours (incl. holidays), a local phone number, photos and products. Incomplete listings rank lower in the local pack.' }));
  const v = vis[d] || {}, best = others.map(o => ({ d: o.domain, s: (vis[o.domain] || {}).local_pack_share })).filter(x => x.s != null).sort((a, b) => b.s - a.s)[0];
  if (lm.visibility && lm.visibility.local_pack_pages >= 5 && best && best.s >= 5 && (v.local_pack_share || 0) < best.s / 2) F.push(finding(A, 'G07', (v.local_pack_share || 0) === 0 ? 'high' : 'medium', `In the local pack on ${v.local_pack_share || 0}% of results pages that show one, vs ${best.s}% for ${best.d}`, {
    affected: lm.visibility.local_pack_pages - (v.local_pack_pages || 0), total: lm.visibility.local_pack_pages, evidence: { ...ev, brand_examples: v.local_examples, competitor_examples: (vis[best.d] || {}).local_examples }, impact: 'authority', owner: 'SEO', effort: [6, 0],
    fix: 'Local-pack ranking = relevance (category + name + services), distance (a verified location in each city) and prominence (reviews, links, citations). Fix G01–G06 first, then build consistent citations (same name/address/phone) on the main Indian directories.' }));
  const g = lm.gbp;
  if (g && g.ok) {
    if (g.reviews && g.reviews.replied_pct != null && g.reviews.replied_pct < 50) F.push(finding(A, 'G08', 'medium', `Only ${g.reviews.replied_pct}% of recent Google reviews have an owner reply`, { affected: 1, evidence: { source: g.source, reviews: g.reviews }, impact: 'ctr', owner: 'SEO', effort: [3, 0],
      fix: 'Reply to every review (thank positives, resolve negatives publicly with a contact); assign one owner per location and track the reply rate monthly.' }));
    if (g.unverified) F.push(finding(A, 'G09', 'medium', `${g.unverified} of the brand's ${g.locations} Business Profile locations are not verified`, { affected: g.unverified, total: g.locations, evidence: { source: g.source }, impact: 'authority', owner: 'SEO', effort: [1, 0.3],
      fix: 'Verify each location (video or postcard verification in Business Profile); unverified listings do not show reliably in Maps or the local pack.' }));
  }
  // The site's own local signals (Scrapy crawl): dealer / store pages.
  const locPages = M.indexable.filter(p => template(p) === 'local');
  if (locPages.length) {
    const noLd = locPages.filter(p => !flattenLd(p.jsonld || []).some(n => typesOf(n).some(t => /LocalBusiness|AutoDealer|Store|AutomotiveBusiness|MotorcycleDealer/.test(t))));
    if (noLd.length) F.push(finding(A, 'G10', 'medium', `${noLd.length} of ${locPages.length} dealer/store pages have no LocalBusiness markup`, { urls: noLd.map(p => p.url), total: locPages.length, impact: 'schema', owner: 'Dev', effort: [2, 0.05],
      fix: 'Add LocalBusiness (AutoDealer / MotorcycleDealer where it fits) JSON-LD per location page: name, address, geo, telephone, openingHoursSpecification, url, and sameAs → the location\'s Google Maps URL.' }));
    const noMap = locPages.filter(p => !(p.links || []).some(l => /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|g\.page\//.test(l.href || '')));
    if (noMap.length > locPages.length * 0.5) F.push(finding(A, 'G11', 'low', `${noMap.length} dealer/store pages do not link to their Google Maps listing`, { urls: noMap.map(p => p.url), total: locPages.length, impact: 'internal_links', owner: 'Content', effort: [1, 0.05],
      fix: 'Link each location page to its own Google Maps listing ("Get directions" / reviews) and link the listing back to that page — the page and listing then reinforce each other.' }));
  }
  return F;
}

/* ===================== GOOGLE MERCHANT CENTER / SHOPPING ===================== */
// Brand vs each competitor on Google Shopping (DataForSEO Merchant + the live Shopping page
// in a browser), product-carousel share in the fetched results pages, Google's own item
// issues from the brand's Merchant Center (Merchant API, when connected), and the product
// pages' merchant-listing markup (crawl), compared with the competitors' crawled pages.
function productLd(p) { return flattenLd(p.jsonld || []).filter(n => typesOf(n).some(t => /^(Product|ProductGroup|Car|Vehicle|Motorcycle)$/.test(t))); }
function offerOf(n) { const o = [].concat(n.offers || [])[0] || {}; return typesOf(o).includes('AggregateOffer') ? { ...o, price: o.price ?? o.lowPrice } : o; }
// A page's product facts across every node: a ProductGroup keeps offers and identifiers on its hasVariant Products.
const productNodes = n => [n, ...[].concat(n.hasVariant || [])].filter(x => x && typeof x === 'object');
function merchantMarkup(pages) {
  const prods = pages.filter(p => productLd(p).length);
  const miss = { offer: [], gtin: [], brand: [], returns: [], shipping: [], rating: [] };
  for (const p of prods) {
    const nodes = productLd(p).flatMap(productNodes), offers = nodes.map(offerOf);
    if (!offers.some(o => o.price != null && o.priceCurrency && o.availability)) miss.offer.push(p.url);
    if (!nodes.some(n => ['gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'mpn', 'sku'].some(k => n[k])) && !offers.some(o => ['gtin', 'gtin13', 'mpn', 'sku'].some(k => o[k]))) miss.gtin.push(p.url);
    if (!nodes.some(n => n.brand)) miss.brand.push(p.url);
    if (![...nodes, ...offers].some(x => x.hasMerchantReturnPolicy)) miss.returns.push(p.url);
    if (![...nodes, ...offers].some(x => x.shippingDetails)) miss.shipping.push(p.url);
    if (!nodes.some(n => n.aggregateRating)) miss.rating.push(p.url);
  }
  return { product_pages: prods.length, miss, pct: k => prods.length ? Math.round((prods.length - miss[k].length) / prods.length * 100) : null };
}
function merchant(M, ctx) {
  const F = [], A = 'merchant', lm = ctx.localMerchant || {}, col = lm.collect || {};
  const d = ctx.domain, comps = (ctx.competitorDomains || []).filter(Boolean);
  const names = { ...(col.names || {}) };
  const nameOf = x => String(names[x] || x.split('.')[0]).toLowerCase();
  const vis = (lm.visibility || {}).by || {};
  const productTpl = M.indexable.filter(p => template(p) === 'product');
  const mine = merchantMarkup(M.indexable);
  const shop = col.shopping || {}, liveShop = ((col.live || {}).results || []).filter(r => r.kind === 'shopping' && !r.error);
  const measured = Object.values(shop).some(x => x && x.items) || liveShop.length || (lm.visibility && lm.visibility.product_pages) || (lm.merchant && lm.merchant.ok) || mine.product_pages || productTpl.length;
  if (!measured) { F.push(finding(A, 'P00', 'info', 'Google Shopping not applicable or not measured', { affected: 0, evidence: { why: 'No product pages on the site and no Shopping source connected.' }, fix: 'Connect DataForSEO or Merchant Center in Settings if the brand sells online.', impact: 'none' })); return F; }
  // Who sells each brand's products on Shopping (own store vs third-party sellers).
  const sellerTable = [d, ...comps].map(x => {
    // Only results for this brand's products, and "own store" only on a whole-word seller match ("royal" is not "royal erado").
    const it = (shop[x] || {}).brand_items || (shop[x] || {}).items || [];
    const sellerWords = [...new Set([...((col.words || {})[x] || []), x.replace(/^www\./, '').split('.')[0]])].filter(w => w.length >= 3);
    const own = it.filter(i => i.seller && sellerWords.some(w => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(String(i.seller).toLowerCase())));
    const lv = liveShop.find(r => r.domain === x);
    return { domain: x, shopping_results: it.length, own_store_results: own.length, third_party: it.length - own.length, rated: it.filter(i => i.rating).length, live_tiles: lv ? (lv.tiles || []).length : null,
      carousel_share_pct: (vis[x] || {}).product_share ?? null };
  });
  const ev = { comparison: sellerTable, sources: ['DataForSEO Merchant (Google Shopping)', 'Google Shopping (browser check)', lm.visibility ? lm.visibility.source : null].filter(Boolean) };
  const me = sellerTable[0], rivals = sellerTable.slice(1);
  const rivalOwn = rivals.filter(r => r.own_store_results > 0);
  if (me.shopping_results != null && shop[d] && shop[d].items && me.own_store_results === 0 && rivalOwn.length) F.push(finding(A, 'P01', 'high', `The brand's own store does not appear on Google Shopping for "${shop[d].query}"; ${rivalOwn.length} competitors' stores do`, {
    affected: 1, evidence: ev, impact: 'content_gap', owner: 'SEO', effort: [8, 0],
    fix: 'Create/verify a Merchant Center account for the brand\'s store, claim the website, submit a product feed (or let Google crawl the Product markup — see P03–P05) and enable free listings; then add a Performance Max / Shopping campaign for the head models.' }));
  if (me.shopping_results && me.third_party > me.own_store_results) F.push(finding(A, 'P02', 'medium', `${me.third_party} of ${me.shopping_results} Shopping results for the brand's products are sold by third parties`, {
    affected: me.third_party, total: me.shopping_results, evidence: { ...ev, sellers: [...new Set(((shop[d] || {}).items || []).map(i => i.seller).filter(Boolean))].slice(0, 15) }, impact: 'content_gap', owner: 'SEO', effort: [4, 0],
    fix: 'Win the brand\'s own product queries: a complete feed with the official title, GTIN/MPN, price and images, product ratings, and price/delivery at least as good as the resellers\'.' }));
  const bestC = rivals.filter(r => r.carousel_share_pct != null).sort((a, b) => b.carousel_share_pct - a.carousel_share_pct)[0];
  if (lm.visibility && lm.visibility.product_pages >= 5 && bestC && bestC.carousel_share_pct >= 5 && (me.carousel_share_pct || 0) < bestC.carousel_share_pct / 2) F.push(finding(A, 'P03', (me.carousel_share_pct || 0) === 0 ? 'high' : 'medium', `In the Google product carousel on ${me.carousel_share_pct || 0}% of results pages that show one, vs ${bestC.carousel_share_pct}% for ${bestC.domain}`, {
    affected: Math.round(lm.visibility.product_pages * (bestC.carousel_share_pct - (me.carousel_share_pct || 0)) / 100), total: lm.visibility.product_pages, evidence: { ...ev, brand_examples: (vis[d] || {}).product_examples, competitor_examples: (vis[bestC.domain] || {}).product_examples }, impact: 'content_gap', owner: 'SEO', effort: [6, 0],
    fix: 'Product carousels in organic results are filled from Merchant Center free listings and Product markup: get every model into Merchant Center with complete attributes (P04–P06) and keep price/availability in sync.' }));
  if (mine.product_pages) {
    const urls = mine.miss.offer;
    if (urls.length) F.push(finding(A, 'P04', 'high', `${urls.length} of ${mine.product_pages} product pages' markup lacks price, currency or availability`, { urls, total: mine.product_pages, impact: 'schema', owner: 'Dev', effort: [2, 0.05],
      evidence: { competitors_complete_pct: Object.fromEntries(comps.map(c => [c, merchantMarkup(((ctx.competitorCrawls || {})[c] || {}).pages || []).pct('offer')])) },
      fix: 'Every Product needs offers: { "@type": "Offer", "price", "priceCurrency": "INR", "availability": "https://schema.org/InStock", "url" } matching the visible price — Google uses it for merchant listings and price drops.' }));
    if (mine.miss.gtin.length > mine.product_pages * 0.3) F.push(finding(A, 'P05', 'medium', `${mine.miss.gtin.length} product pages have no GTIN / MPN / SKU in their markup`, { urls: mine.miss.gtin, total: mine.product_pages, impact: 'schema', owner: 'Dev', effort: [2, 0.05],
      fix: 'Add gtin13 (or mpn + brand when no GTIN exists) to each Product; identifiers let Google match the product across sellers and show it in Shopping comparisons.' }));
    const pol = [...new Set([...mine.miss.returns, ...mine.miss.shipping])];
    if (pol.length > mine.product_pages * 0.5) F.push(finding(A, 'P06', 'medium', `${pol.length} product pages declare no shipping or return policy in markup`, { urls: pol, total: mine.product_pages, impact: 'schema', owner: 'Dev', effort: [3, 0],
      fix: 'Add shippingDetails (OfferShippingDetails) and hasMerchantReturnPolicy (MerchantReturnPolicy) to the Offer — or set them once at Organization level / in Merchant Center; Google shows delivery and returns in listings.' }));
    if (mine.miss.rating.length === mine.product_pages && comps.some(c => (merchantMarkup(((ctx.competitorCrawls || {})[c] || {}).pages || []).pct('rating') || 0) > 0)) F.push(finding(A, 'P07', 'low', 'No product page carries aggregateRating; competitors\' product pages do', { urls: mine.miss.rating, total: mine.product_pages, impact: 'ctr', owner: 'Dev', effort: [4, 0],
      fix: 'Show genuine customer ratings on product pages and mark them up as aggregateRating (only real, on-page reviews); feed product reviews to Merchant Center for Shopping stars.' }));
  } else if (productTpl.length) F.push(finding(A, 'P04', 'high', `${productTpl.length} product pages carry no Product markup at all`, { urls: productTpl.map(p => p.url), impact: 'schema', owner: 'Dev', effort: [3, 0.05],
    fix: 'Add Product JSON-LD with offers (price, priceCurrency, availability), brand, image and a GTIN/MPN to every product page — the minimum for merchant listings and Shopping free listings.' }));
  const mc = lm.merchant;
  if (mc && mc.ok) {
    const dis = mc.issues.filter(i => i.severity === 'DISAPPROVED' || /disapprov/i.test(i.severity));
    if (mc.disapproved) F.push(finding(A, 'P08', 'critical', `Google has disapproved ${mc.disapproved} of ${mc.products} products in Merchant Center`, { affected: mc.disapproved, total: mc.products, impact: 'content_gap', owner: 'SEO', effort: [2, 0.2],
      evidence: { source: mc.source, top_issues: dis.slice(0, 10).map(i => ({ code: i.code, attribute: i.attribute, products: i.products, description: i.description, resolution: i.resolution, doc: i.doc, examples: i.examples })) },
      fix: 'Fix each issue code in the order listed (Google\'s own resolution is given per code), then request a re-review in Merchant Center → Products → Needs attention.' }));
    const warn = mc.issues.filter(i => !dis.includes(i));
    if (warn.length) F.push(finding(A, 'P09', 'medium', `${warn.reduce((a, i) => a + i.products, 0)} product warnings in Merchant Center (${warn.length} issue types)`, { affected: mc.with_issues, total: mc.products, impact: 'content_gap', owner: 'SEO', effort: [2, 0.1],
      evidence: { source: mc.source, issues: warn.slice(0, 12).map(i => ({ code: i.code, attribute: i.attribute, products: i.products, description: i.description, resolution: i.resolution })) },
      fix: 'Resolve the warnings (they limit reach rather than block): missing identifiers, image quality, shipping/tax settings, price mismatches with the landing page.' }));
    if (mc.homepage && !mc.homepage_claimed) F.push(finding(A, 'P10', 'high', 'The website is not claimed in Merchant Center', { affected: 1, evidence: { source: mc.source, homepage: mc.homepage }, impact: 'content_gap', owner: 'Dev', effort: [0.5, 0],
      fix: 'Verify and claim the homepage in Merchant Center → Settings → Business info → Website (HTML tag, Google Analytics or Tag Manager); unclaimed sites cannot serve listings.' }));
  }
  return F;
}

/* ================================ SCORING ================================== */
// Score = 100 − Σ severity weight × (0.35 + 0.65 × share of pages affected).
// Stated on the dashboard so nobody has to guess where a number came from.
function score(findings) {
  let pen = 0;
  for (const f of findings) {
    const w = SEV_W[f.severity] || 0;
    const share = f.total ? Math.min(1, f.affected / f.total) : 0.5;
    pen += w * (0.35 + 0.65 * share);
  }
  return Math.max(0, Math.round(100 - pen));
}
// Local and Merchant count only when measured (their score is null otherwise), so a site
// without a Shopping presence is not marked down for it.
const HEALTH_WEIGHTS = { technical: 0.22, meta: 0.12, backend: 0.1, schema: 0.1, onpage: 0.18, backlinks: 0.18, code: 0.1, local: 0.08, merchant: 0.06 };
function health(scores) {
  let s = 0, w = 0;
  for (const [k, v] of Object.entries(scores)) if (v != null && HEALTH_WEIGHTS[k]) { s += v * HEALTH_WEIGHTS[k]; w += HEALTH_WEIGHTS[k]; }
  return w ? Math.round(s / w) : null;
}

function runAll(ctx) {
  const M = model(ctx.crawl);
  // Each area is computed on its own: an error in one (unexpected data) is reported as that
  // area's single info finding — scored "not measured" — and never stops the other areas.
  const errors = [];
  const guard = (key, fn, empty) => { try { return fn(); } catch (e) { errors.push({ audit: key, error: e.message }); console.error(`[audits] ${key}:`, e); return empty(e); } };
  const failed = (key, e) => [finding(key, 'X00', 'info', `${AUDITS[key]} audit could not be completed`, { affected: 0, evidence: { error: String(e.message).slice(0, 200) }, fix: 'Re-run the audit; if it repeats, the error above names the cause.', impact: 'none' })];
  const sch = guard('schema', () => schema(M, ctx), e => ({ findings: failed('schema', e), typeCount: {}, competitorTypes: {} }));
  const cod = guard('code', () => code(M, ctx), e => ({ findings: failed('code', e), weights: [] }));
  const byAudit = {
    technical: guard('technical', () => technical(M, ctx), e => failed('technical', e)), meta: guard('meta', () => meta(M, ctx), e => failed('meta', e)),
    backend: guard('backend', () => backend(M, ctx), e => failed('backend', e)), schema: sch.findings,
    onpage: guard('onpage', () => onpage(M, ctx), e => failed('onpage', e)), backlinks: guard('backlinks', () => backlinks(ctx.links, ctx), e => failed('backlinks', e)), code: cod.findings,
    local: guard('local', () => local(M, ctx), e => failed('local', e)), merchant: guard('merchant', () => merchant(M, ctx), e => failed('merchant', e))
  };
  // A page-level finding always carries its denominator: without one, one page scored like half the site.
  for (const k of ['technical', 'meta', 'schema', 'onpage', 'code']) for (const f of byAudit[k]) {
    if (f.total == null && f.urls.length && f.affected === f.urls.length && f.urls.every(u => M.byUrl.has(u))) f.total = M.html.length;
  }
  const scores = Object.fromEntries(Object.entries(byAudit).map(([k, f]) => [k, (f.length === 1 && ['L00', 'G00', 'P00', 'X00'].includes(f[0].code)) ? null : score(f)]));
  const findings = Object.values(byAudit).flat();
  return {
    findings, scores, health: health(scores), errors, stack: (() => { try { return stackOf(M, ctx); } catch { return { cms_framework: [], summary: '' }; } })(),
    stats: {
      crawled: M.recs.length, html: M.html.length, indexable: M.indexable.length,
      status: M.recs.reduce((o, r) => { const k = r.status ? `${String(r.status)[0]}xx` : 'error'; o[k] = (o[k] || 0) + 1; return o; }, {}),
      words_median: median(M.indexable.map(p => p.words)), ttfb_median: median(M.html.map(p => p.ttfb_ms)),
      schema_types: sch.typeCount, competitor_schema: sch.competitorTypes, weights: cod.weights,
      sitemap_urls: (M.summary.sitemap_urls || []).length
    },
    pages: M.html.map(p => ({ url: p.url, status: p.status, depth: p.depth, title: p.title, meta_description: p.meta_description, h1: p.h1, canonical: p.canonical,
      indexable: p.indexable, words: p.words, inlinks: p.inlinks, ttfb_ms: p.ttfb_ms, bytes: p.bytes, schema_types: p.schema_types || [], template: template(p) }))
  };
}

module.exports = { expandNav, robotsMatcher, runAll, model, score, health, AUDITS, SEV_W, HEALTH_WEIGHTS, template, flattenLd, strip, stackOf, scoreFn: score };
