// Evidence builders — one per agent.
//
// Each turns the raw probe data into three things:
//   facts    numbered, citable statements (E1, E2, …). The agent must cite these
//            ids for every finding; the runner discards findings that cite
//            nothing real. This is what keeps a model from inventing a broken
//            button that does not exist.
//   tables   the full measured data, for the dashboard and the .xlsx export.
//   score    the agent's 0–100 score, COMPUTED HERE IN CODE from the
//            measurements, with the formula stated. Models explain scores; they
//            do not make them up.
'use strict';

// ---------------------------------------------------------------- helpers --
class Facts {
  constructor() { this.list = []; }
  add(page, text) { const id = 'E' + (this.list.length + 1); this.list.push({ id, page: page || '', text: String(text) }); return id; }
  get ids() { return new Set(this.list.map(f => f.id)); }
  render(max = 60000) {
    let out = '', n = 0;
    for (const f of this.list) {
      const line = `${f.id} | ${f.page || 'site'} | ${f.text}\n`;
      if (out.length + line.length > max) { out += `… ${this.list.length - n} further facts omitted for length\n`; break; }
      out += line; n++;
    }
    return out;
  }
}
const pathOfRaw = u => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch { return u || ''; } };
const pathOf = pathOfRaw;
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u || ''; } };
const kb = b => b == null ? '—' : b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : Math.round(b / 1024) + ' KB';
const ms = v => v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms';
const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
const clamp = v => Math.max(0, Math.min(100, Math.round(v)));
const sum = a => a.reduce((x, y) => x + (Number(y) || 0), 0);
const uniq = a => [...new Set(a)];
const okPages = probe => ((probe && probe.pages) || []).filter(p => p.collect && !p.error && !p.blocked);
const C = p => p.collect || {};

// Lighthouse's own scoring curve (log-normal, anchored at the p10 and median
// of real-world HTTP Archive data), so a "speed score" here means what it means
// in PageSpeed Insights.
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
function lhScore(value, p10, median) {
  if (value == null || !isFinite(value)) return null;
  if (value <= 0) return 1;
  const std = Math.log(value / median) * 0.9061938024368232 / -Math.log(p10 / median);
  const c = (1 - erf(std)) / 2;
  if (value <= p10) return Math.max(0.9, Math.min(1, c));
  if (value <= median) return Math.max(0.5, Math.min(0.8999, c));
  return Math.max(0, Math.min(0.4999, c));
}
const LH = {
  mobile: { FCP: [1800, 3000, 10], SI: [3387, 5800, 10], LCP: [2500, 4000, 25], TBT: [200, 600, 30], CLS: [0.1, 0.25, 25] },
  desktop: { FCP: [934, 1600, 10], SI: [1311, 2300, 10], LCP: [1200, 2400, 25], TBT: [150, 350, 30], CLS: [0.1, 0.25, 25] }
};
function perfScore(m, profile) {
  let w = 0, s = 0;
  for (const [k, [p10, med, weight]] of Object.entries(LH[profile])) {
    const v = lhScore(m[k], p10, med);
    if (v == null) continue;
    s += v * weight; w += weight;
  }
  return w ? Math.round(100 * s / w) : null;
}
const VITALS = { LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25], FCP: [1800, 3000], TTFB: [800, 1800] };
const band = (k, v) => v == null ? 'n/a' : v <= VITALS[k][0] ? 'good' : v <= VITALS[k][1] ? 'needs improvement' : 'poor';

// Lab vitals for one page record: LCP/CLS/FCP read at load (before the harness
// scrolled), TBT from long tasks after first paint.
function labOf(p) {
  const v = p.vitalsAtLoad || p.vitals || {}, after = p.vitals || {};
  const fcp = v.fcp;
  const tbt = fcp == null ? null : sum((after.longTasks || []).filter(t => t.t >= fcp && t.t <= fcp + 10000).map(t => t.d - 50).filter(x => x > 0));
  return { FCP: fcp, LCP: v.lcp, CLS: v.cls != null ? +v.cls.toFixed(3) : null, CLSscroll: after.cls != null ? +after.cls.toFixed(3) : null,
    TBT: tbt, TTFB: p.nav && p.nav.ttfb, load: p.nav && p.nav.load, lcpEl: v.lcpEl, lcpUrl: v.lcpUrl, shifts: after.shifts || [], longTasks: (after.longTasks || []).length };
}
function weight(p) {
  const by = {}; let total = 0;
  for (const r of p.requests || []) { const t = r.type || 'Other'; by[t] = (by[t] || 0) + (r.bytes || 0); total += r.bytes || 0; }
  return { total, by, count: (p.requests || []).length };
}
function competitorsOf(site) { return (site.competitors || []).filter(c => c.probe && okPages(c.probe).length); }
function homeOf(probe) { return okPages(probe)[0] || null; }
const psiFor = (site, url, strategy) => ((site.psi && site.psi.brand) || []).find(x => x.url === url && x.strategy === strategy);
const psiHome = (site, strategy = 'mobile') => ((site.psi && site.psi.brand) || []).find(x => x.strategy === strategy) || null;

// ======================================================== 1 ARCHITECTURE ====
function architecture(site) {
  const F = new Facts(), inv = site.inventory || { pages: [] }, pages = inv.pages || [];
  const ok = pages.filter(p => p.status === 200);
  const depthOf = p => p.depth == null ? null : p.depth;
  const depths = {};
  ok.forEach(p => { const d = depthOf(p) ?? '∞'; depths[d] = (depths[d] || 0) + 1; });
  const maxDepth = Math.max(0, ...ok.map(p => p.depth || 0));
  const deep = ok.filter(p => (p.depth || 0) >= 4);
  F.add('', `Inventory: ${pages.length} URLs discovered (${ok.length} returned 200). Crawl limit ${site.options.inventory_pages}${inv.truncated ? `, ${inv.queued} more URLs were queued when the limit was reached` : ''}.`);
  F.add('', `Click depth from home (pages per level): ${Object.entries(depths).map(([d, n]) => `L${d}: ${n}`).join(', ')}. Deepest page is ${maxDepth} clicks from home.`);
  if (deep.length) F.add('', `${deep.length} pages sit 4+ clicks deep, e.g. ${deep.slice(0, 5).map(p => pathOf(p.url)).join(', ')}`);
  if (inv.hostProblem && inv.hostProblem.chainOnly) F.add(inv.hostProblem.url, `TLS: ${inv.hostProblem.error}.`);
  else if (inv.hostProblem) F.add(inv.hostProblem.url, `The address ${inv.hostProblem.url} fails (${inv.hostProblem.error}); ${inv.hostProblem.alternateWorks ? 'the ' + inv.hostProblem.alternate + ' variant works' : 'the alternate host also fails'}. Visitors typing this address hit a browser security error.`);
  F.add('', `robots.txt: ${inv.robots && inv.robots.found ? `present, ${inv.robots.disallow.length} Disallow rules, declares ${inv.robots.sitemaps.length} sitemap(s)` : 'NOT FOUND'}.`);
  F.add('', `XML sitemap: ${inv.sitemap && inv.sitemap.files.length ? `${inv.sitemap.files.length} file(s), ${inv.sitemap.urls.length} URLs listed` : 'NONE FOUND at /sitemap.xml or declared in robots.txt'}.`);
  if ((inv.orphans || []).length) F.add('', `${inv.orphans.length} orphan pages (in the sitemap, linked from no crawled page): ${inv.orphans.slice(0, 6).map(pathOf).join(', ')}`);
  if ((inv.notInSitemap || []).length && inv.sitemap.urls.length) F.add('', `${inv.notInSitemap.length} live pages missing from the sitemap, e.g. ${inv.notInSitemap.slice(0, 5).map(pathOf).join(', ')}`);
  const bad = pages.filter(p => typeof p.status === 'number' && p.status >= 400);
  bad.slice(0, 12).forEach(p => F.add(p.url, `Returns HTTP ${p.status} (linked from ${p.from ? pathOf(p.from) : 'sitemap'})`));
  const thin = ok.filter(p => p.words != null && p.words < 150 && !p.spa);
  if (thin.length) F.add('', `${thin.length} thin pages (<150 words of HTML text): ${thin.slice(0, 6).map(p => `${pathOf(p.url)} (${p.words})`).join(', ')}`);
  const noindex = ok.filter(p => /noindex/i.test(p.robots || ''));
  if (noindex.length) F.add('', `${noindex.length} pages carry meta robots noindex: ${noindex.slice(0, 5).map(p => pathOf(p.url)).join(', ')}`);
  const canonOff = ok.filter(p => p.canonical && hostOf(p.canonical) && p.canonical.replace(/\/$/, '') !== p.url.replace(/\/$/, '') && !p.canonical.startsWith('/'));
  if (canonOff.length) F.add('', `${canonOff.length} pages canonicalise to a different URL, e.g. ${canonOff.slice(0, 3).map(p => `${pathOf(p.url)} → ${pathOf(p.canonical)}`).join('; ')}`);
  // Near-duplicate URLs: same path once case, - vs _ and trailing noise are removed.
  const keyOf = u => pathOf(u).toLowerCase().replace(/[-_]+/g, '-').replace(/\/index\.(html?|php)$/, '').replace(/\/$/, '');
  const groups = {};
  ok.forEach(p => { const k = keyOf(p.url); (groups[k] = groups[k] || []).push(p.url); });
  const dups = Object.values(groups).filter(g => g.length > 1);
  dups.slice(0, 8).forEach(g => F.add('', `Near-duplicate URLs serving pages: ${g.map(pathOf).join('  vs  ')}`));
  const dupTitles = {};
  ok.forEach(p => { if (p.title) (dupTitles[p.title] = dupTitles[p.title] || []).push(p.url); });
  Object.entries(dupTitles).filter(([, u]) => u.length > 1).slice(0, 6).forEach(([t, u]) => F.add('', `${u.length} pages share the title "${t.slice(0, 70)}": ${u.slice(0, 4).map(pathOf).join(', ')}`));
  // Sections of the site by first path segment.
  const sections = {};
  ok.forEach(p => { const seg = pathOf(p.url).split('/').filter(Boolean)[0] || '(home)'; sections[seg] = (sections[seg] || 0) + 1; });
  F.add('', `URL sections (first path segment → pages): ${Object.entries(sections).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([s, n]) => `/${s} ${n}`).join(', ')}`);
  const home = homeOf(site.brand);
  const nav = home ? (C(home).links || []).filter(l => l.visible && (l.region === 'header' || l.region === 'nav')) : [];
  const navItems = uniq(nav.map(l => `${l.text || '(no text)'} → ${l.internal ? pathOf(l.href) : l.href}`)).slice(0, 40);
  if (navItems.length) F.add(home.url, `Main navigation (${navItems.length} links): ${navItems.join(' | ')}`);
  if (home && C(home).header) F.add(home.url, `Header menu nesting depth ${C(home).header.menuDepth}; breadcrumbs ${C(home).doc && C(home).doc.breadcrumbs ? 'present' : 'absent'} on the home page.`);
  const footerItems = home ? uniq((C(home).links || []).filter(l => l.visible && l.region === 'footer').map(l => l.text).filter(Boolean)) : [];
  if (footerItems.length) F.add(home.url, `Footer links (${footerItems.length}): ${footerItems.slice(0, 40).join(' | ')}`);
  const bc = okPages(site.brand).filter(p => C(p).doc && C(p).doc.breadcrumbs).length;
  F.add('', `Breadcrumb trails found on ${bc} of ${okPages(site.brand).length} deep-tested pages.`);
  const inl = ok.slice().sort((a, b) => b.inlinks - a.inlinks);
  F.add('', `Most internally linked: ${inl.slice(0, 8).map(p => `${pathOf(p.url)} (${p.inlinks})`).join(', ')}`);
  const weak = ok.filter(p => p.inlinks === 1 && p.url !== inv.start);
  if (weak.length) F.add('', `${weak.length} pages are reachable through only ONE internal link, e.g. ${weak.slice(0, 6).map(p => pathOf(p.url)).join(', ')}`);
  const spa = ok.filter(p => p.spa);
  if (spa.length) F.add('', `${spa.length} pages return an almost empty HTML shell (content rendered by JavaScript), e.g. ${spa.slice(0, 3).map(p => pathOf(p.url)).join(', ')}`);
  for (const c of site.competitors || []) {
    const ci = c.inventory, ch = homeOf(c.probe);
    const cnav = ch ? uniq((C(ch).links || []).filter(l => l.visible && (l.region === 'header' || l.region === 'nav')).map(l => l.text).filter(Boolean)).slice(0, 25) : [];
    if (ci && ci.hostProblem) F.add(c.url, `COMPETITOR ${hostOf(c.url)} TLS/host problem: ${ci.hostProblem.error}`);
    F.add(c.url, `COMPETITOR ${hostOf(c.url)}: ${ci ? `${(ci.pages || []).filter(p => p.status === 200).length} pages found, max depth ${Math.max(0, ...(ci.pages || []).map(p => p.depth || 0))}, sitemap ${ci.sitemap && ci.sitemap.files.length ? 'yes' : 'no'}` : 'inventory unavailable'}; nav: ${cnav.join(' | ') || '(not captured)'}; breadcrumbs ${ch && C(ch).doc && C(ch).doc.breadcrumbs ? 'yes' : 'no'}`);
  }
  let score = 100;
  const why = [];
  const hit = (n, reason) => { if (n > 0) { score -= n; why.push(`−${Math.round(n)} ${reason}`); } };
  hit(inv.hostProblem ? 10 : 0, 'host/certificate problem');
  hit(!(inv.sitemap && inv.sitemap.files.length) ? 10 : 0, 'no XML sitemap');
  hit(!(inv.robots && inv.robots.found) ? 5 : 0, 'no robots.txt');
  hit(Math.min(15, (inv.orphans || []).length * 2), 'orphan pages');
  hit(Math.min(20, pct(deep.length, ok.length) * 0.6), 'pages 4+ clicks deep');
  hit(Math.min(15, dups.length * 3), 'near-duplicate URLs');
  hit(Math.min(15, bad.length * 3), 'error URLs in the crawl');
  hit(Math.min(10, pct(thin.length, ok.length) * 0.2), 'thin pages');
  hit(maxDepth > 2 && bc === 0 ? 5 : 0, 'no breadcrumbs on a multi-level site');
  return {
    facts: F, score: clamp(score), scoreNote: why.join(', ') || 'no structural penalties',
    tables: [
      { name: 'Page inventory', columns: ['URL', 'Status', 'Depth', 'Inlinks', 'Links out', 'Words', 'Title'],
        rows: pages.slice(0, 1000).map(p => [p.url, p.status, p.depth ?? '', p.inlinks ?? '', p.linksOut ?? '', p.words ?? '', p.title || '']) },
      { name: 'Site sections', columns: ['Section', 'Pages'], rows: Object.entries(sections).sort((a, b) => b[1] - a[1]) }
    ],
    diagram: asIsDiagram(site, nav)
  };
}

// The as-is map, drawn from what was measured: home → the main navigation →
// the pages under each nav section (by URL path), capped for legibility.
function asIsDiagram(site, nav) {
  const inv = site.inventory || { pages: [] };
  const ok = (inv.pages || []).filter(p => p.status === 200);
  const esc = s => String(s || '').replace(/["[\]{}()<>|#;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 38) || 'page';
  // Compare paths without a trailing slash: the nav links /about/ and the
  // crawler stores /about — the same page.
  const pathOf = u => { const q = pathOfRaw(u); return q.length > 1 ? q.replace(/\/$/, '') : q; };
  const lines = ['flowchart LR', `  H(["Home"])`];
  const seen = new Set(['/']); let n = 0;
  const navLinks = uniq(nav.filter(l => l.internal).map(l => pathOf(l.href))).filter(p => p !== '/').slice(0, 10);
  navLinks.forEach((p, i) => {
    const label = (nav.find(l => pathOf(l.href) === p) || {}).text || p;
    lines.push(`  N${i}["${esc(label)}"]`); lines.push(`  H --> N${i}`); seen.add(p);
    const kids = ok.filter(x => { const q = pathOf(x.url); return q !== p && q.startsWith(p.replace(/\/$/, '') + '/') && !seen.has(q); }).slice(0, 5);
    kids.forEach((k, j) => { seen.add(pathOf(k.url)); lines.push(`  N${i}_${j}["${esc(k.title || pathOf(k.url))}"]`); lines.push(`  N${i} --> N${i}_${j}`); n++; });
    const more = ok.filter(x => pathOf(x.url).startsWith(p.replace(/\/$/, '') + '/')).length - kids.length;
    if (more > 0) { lines.push(`  N${i}_m[/"+${more} more"/]`); lines.push(`  N${i} -.-> N${i}_m`); }
  });
  const rest = ok.filter(x => !seen.has(pathOf(x.url)) && (x.depth || 0) <= 2).slice(0, 6);
  if (rest.length) {
    lines.push('  O["Not in main navigation"]'); lines.push('  H -.-> O');
    rest.forEach((r, j) => { lines.push(`  O${j}["${esc(r.title || pathOf(r.url))}"]`); lines.push(`  O --> O${j}`); });
  }
  return lines.join('\n');
}

// ============================================================ 2 CODE ========
function code(site) {
  const F = new Facts(), pages = okPages(site.brand);
  const rows = [];
  const SEC = ['strict-transport-security', 'content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy'];
  let penalty = 0;
  const stack = (C(pages[0] || {}).stack) || {};
  F.add('', `Detected stack: ${(stack.detected || []).join(', ') || 'no framework fingerprint'}${stack.generator ? '; generator: ' + stack.generator : ''}. Tags: ${(stack.tags || []).join(', ') || 'none'}. Widgets: ${(stack.widgets || []).join(', ') || 'none'}.`);
  for (const p of pages) {
    const c = C(p), d = c.doc || {}, w = weight(p);
    const js = (p.requests || []).filter(r => r.type === 'Script');
    const jsBytes = sum(js.map(r => r.bytes));
    const cov = p.coverage && p.coverage.js ? p.coverage.js : null;
    const covTotal = cov ? sum(cov.map(x => x.bytes)) : 0, covUsed = cov ? sum(cov.map(x => x.usedBytes)) : 0;
    const errs = (p.console || []).filter(x => x.level === 'SEVERE');
    const uncompressed = (p.requests || []).filter(r => /Script|Stylesheet|Document/.test(r.type || '') && (r.bytes || 0) > 2048 && !r.encoding && r.status === 200);
    const noCache = (p.requests || []).filter(r => /Script|Stylesheet|Font|Image/.test(r.type || '') && r.status === 200 && !/max-age=\d{4,}|immutable/.test(r.cache || '') && (r.bytes || 0) > 1024);
    const httpOnHttps = /^https/.test(p.finalUrl || p.url) ? (p.requests || []).filter(r => /^http:\/\//.test(r.url)) : [];
    const secMissing = SEC.filter(h => !(p.docHeaders || {})[h]);
    const htmlBytes = p.nav && p.nav.decoded;
    const jq = (c.stack && c.stack.detected || []).filter(x => /^jQuery/.test(x));
    rows.push([p.url, htmlBytes || '', d.domNodes, d.maxDepth, d.scripts && d.scripts.total, d.scripts && d.scripts.inlineBytes, (d.scripts && d.scripts.renderBlocking || []).length,
      jsBytes, covTotal ? pct(covTotal - covUsed, covTotal) + '%' : '', errs.length, (d.scripts && d.scripts.thirdPartyHosts || []).length, p.protocol || '', secMissing.length]);
    const pg = pathOf(p.url);
    F.add(pg, `HTML ${kb(htmlBytes)} decoded (${kb(p.nav && p.nav.transfer)} transferred), ${d.domNodes} DOM nodes, max nesting depth ${d.maxDepth}, ${d.words} words.`);
    if (d.scripts) F.add(pg, `Scripts: ${d.scripts.total} (${d.scripts.external} external, ${d.scripts.inline} inline = ${kb(d.scripts.inlineBytes)}, ${d.scripts.async} async, ${d.scripts.defer} defer, ${d.scripts.module} module). JS transferred ${kb(jsBytes)} across ${js.length} files. Render-blocking in <head>: ${d.scripts.renderBlocking.length ? d.scripts.renderBlocking.map(pathOf).slice(0, 5).join(', ') : 'none'}.`);
    if (cov && cov.length) F.add(pg, `JS coverage at load: ${kb(covUsed)} of ${kb(covTotal)} executed — ${pct(covTotal - covUsed, covTotal)}% unused. Worst files: ${cov.slice().sort((a, b) => (b.bytes - b.usedBytes) - (a.bytes - a.usedBytes)).slice(0, 4).map(x => `${pathOf(x.url)} ${pct(x.bytes - x.usedBytes, x.bytes)}% unused of ${kb(x.bytes)}`).join('; ')}`);
    if (d.scripts && d.scripts.thirdPartyHosts.length) F.add(pg, `Third-party script hosts (${d.scripts.thirdPartyHosts.length}): ${d.scripts.thirdPartyHosts.slice(0, 12).join(', ')}`);
    errs.slice(0, 4).forEach(e => F.add(pg, `Console error: ${e.msg.slice(0, 220)}`));
    if (uncompressed.length) F.add(pg, `${uncompressed.length} text resources served WITHOUT gzip/brotli: ${uncompressed.slice(0, 4).map(r => `${pathOf(r.url)} (${kb(r.bytes)})`).join(', ')}`);
    if (noCache.length > 3) F.add(pg, `${noCache.length} static assets lack a long cache lifetime (max-age < ~3h or none), e.g. ${noCache.slice(0, 3).map(r => `${pathOf(r.url)} [${r.cache || 'no cache-control'}]`).join('; ')}`);
    if (httpOnHttps.length) F.add(pg, `Mixed content: ${httpOnHttps.length} http:// requests on an https page, e.g. ${httpOnHttps[0].url}`);
    if (secMissing.length) F.add(pg, `Security headers missing on the document: ${secMissing.join(', ')}`);
    if (jq.length) F.add(pg, `Library: ${jq.join(', ')}`);
    if (d.dupIds) F.add(pg, `${d.dupIds} duplicate id attributes in the DOM (invalid HTML; breaks label/aria references).`);
    if (d.inlineStyleAttrs > 40) F.add(pg, `${d.inlineStyleAttrs} elements carry inline style="" attributes.`);
    if (d.horizontalOverflow) F.add(pg, `The page is wider than the viewport (horizontal scroll) at 1366px.`);
    penalty += (d.domNodes > 1500 ? 3 : 0) + (d.scripts && d.scripts.renderBlocking.length ? 3 : 0) + Math.min(6, errs.length * 2) +
      (uncompressed.length ? 4 : 0) + (httpOnHttps.length ? 4 : 0) + (covTotal && (covTotal - covUsed) / covTotal > 0.5 ? 3 : 0) + (d.dupIds > 5 ? 1 : 0);
  }
  for (const v of (site.assets && site.assets.validator) || []) {
    const errs = (v.messages || []).filter(m => m.type === 'error');
    F.add(pathOf(v.url), `W3C HTML validator: ${errs.length} errors, ${(v.messages || []).length - errs.length} warnings. ${errs.slice(0, 5).map(m => `L${m.line || '?'}: ${m.message.slice(0, 120)}`).join(' | ')}`);
    penalty += Math.min(6, errs.length * 0.3);
  }
  for (const a of ((site.assets && site.assets.files) || []).filter(a => a.type === 'js' && a.minified === false).slice(0, 6))
    F.add(pathOf(a.url), `JS file is NOT minified (${kb(a.bytes)}, avg line ${a.avgLine} chars, ${a.whitespacePct}% whitespace).`);
  const ph = psiHome(site);
  if (ph) ['unused-javascript', 'legacy-javascript', 'duplicated-javascript', 'unminified-javascript', 'bootup-time', 'mainthread-work-breakdown', 'third-party-summary', 'errors-in-console', 'valid-source-maps']
    .forEach(k => { const a = ph.audits[k]; if (a && a.score != null && a.score < 0.9) F.add(ph.url, `PageSpeed (mobile) "${a.title}": ${a.value || ''}${a.savingsBytes ? ` — ${kb(a.savingsBytes)} saveable` : ''}${a.items.length ? ' — ' + a.items.slice(0, 3).map(i => pathOf(i.url || '') + (i.wastedBytes ? ` ${kb(i.wastedBytes)}` : '') + (i.duration ? ` ${ms(i.duration)}` : '')).join(', ') : ''}`); });
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), d = C(h).doc || {};
    const js = sum((h.requests || []).filter(r => r.type === 'Script').map(r => r.bytes));
    const cov = h.coverage && h.coverage.js || [];
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} home: ${d.domNodes} DOM nodes, JS ${kb(js)}, ${cov.length ? pct(sum(cov.map(x => x.bytes - x.usedBytes)), sum(cov.map(x => x.bytes))) + '% unused JS, ' : ''}${(d.scripts || {}).renderBlocking ? d.scripts.renderBlocking.length : '?'} render-blocking scripts, ${(h.console || []).filter(x => x.level === 'SEVERE').length} console errors, stack: ${((C(h).stack || {}).detected || []).join(', ') || '?'}`);
  }
  const noCov = !pages.some(p => p.coverage && (p.coverage.js || []).length);
  let lhPen = 0;
  if (noCov && ph) {
    const u = ph.audits['unused-javascript'], b = ph.audits['bootup-time'];
    if (u && u.savingsBytes) lhPen += Math.min(12, u.savingsBytes / 20480);
    if (b && b.numeric) lhPen += Math.min(8, b.numeric / 500);
  }
  return { facts: F, score: clamp(100 - penalty / Math.max(1, pages.length) * 3.2 - lhPen), scoreNote: `penalties per page for DOM size, render-blocking JS, console errors, missing compression, mixed content, unused JS, invalid HTML — averaged across pages${noCov && ph ? '; unused JS and script boot-up cost taken from ' + (ph.source || 'Lighthouse') : ''}`,
    tables: [{ name: 'Code metrics per page', columns: ['URL', 'HTML bytes', 'DOM nodes', 'DOM depth', 'Scripts', 'Inline JS bytes', 'Render-blocking scripts', 'JS bytes', 'Unused JS', 'Console errors', '3P hosts', 'Protocol', 'Missing sec headers'], rows },
      { name: 'Asset files', columns: ['URL', 'Type', 'Bytes', 'Minified', 'Compression', 'Cache-Control'], rows: ((site.assets && site.assets.files) || []).map(a => [a.url, a.type, a.bytes, a.minified == null ? '?' : a.minified ? 'yes' : 'NO', a.encoding || 'none', a.cache || '']) }] };
}

// ============================================================ 3 SPEED =======
function speed(site) {
  const F = new Facts(), pages = okPages(site.brand), mob = okPages({ pages: (site.brand && site.brand.mobile) || [] }).filter(p => p.lab !== false);
  const rows = [];
  const parallel = (site.brand && site.brand.workers || 1) > 1;
  const ref = (site.perf && site.perf.source) || 'none';
  F.add('', `Reference measurements: ${ref === 'none' ? 'none available' : ref}${ref.startsWith('Lighthouse') ? ' (the same engine PageSpeed Insights uses, run on this machine with simulated mobile throttling; no real-user field data without a PageSpeed key)' : ''}. ${parallel ? `WebTester+'s own Chrome timings below were taken with ${site.brand.workers} pages loading in parallel — treat them as indicative; the ${ref} figures are the reference.` : 'WebTester+ Chrome timings were taken one page at a time on an idle machine.'}`);
  for (const p of pages) {
    const L = labOf(p), w = weight(p);
    rows.push(['desktop', p.url, L.TTFB, L.FCP, L.LCP, L.TBT, L.CLS, p.nav && p.nav.load, w.total, w.count, perfScore(L, 'desktop')]);
    F.add(pathOf(p.url), `Desktop (unthrottled, cold cache): TTFB ${ms(L.TTFB)}, FCP ${ms(L.FCP)}, LCP ${ms(L.LCP)}, TBT ${ms(L.TBT)}, load ${ms(p.nav && p.nav.load)}; ${w.count} requests, ${kb(w.total)} transferred (JS ${kb(w.by.Script)}, CSS ${kb(w.by.Stylesheet)}, images ${kb(w.by.Image)}, fonts ${kb(w.by.Font)}, media ${kb(w.by.Media)}).`);
  }
  for (const p of mob) {
    const L = labOf(p), w = weight(p);
    rows.push(['mobile (4x CPU, Slow 4G)', p.url, L.TTFB, L.FCP, L.LCP, L.TBT, L.CLS, p.nav && p.nav.load, w.total, w.count, perfScore(L, 'mobile')]);
    F.add(pathOf(p.url), `MOBILE (4x CPU slowdown, Slow-4G): TTFB ${ms(L.TTFB)}, FCP ${ms(L.FCP)}, LCP ${ms(L.LCP)}, TBT ${ms(L.TBT)} (${L.longTasks} long tasks), fully loaded ${ms(p.nav && p.nav.load)}, ${kb(w.total)}. Lab score (Lighthouse curves, no Speed Index): ${perfScore(L, 'mobile')}.`);
  }
  const biggest = [];
  for (const p of pages) for (const r of p.requests || []) if ((r.bytes || 0) > 150000) biggest.push({ page: p.url, ...r });
  biggest.sort((a, b) => b.bytes - a.bytes).slice(0, 10).forEach(r => F.add(pathOf(r.page), `Heavy resource: ${r.url.slice(0, 140)} — ${kb(r.bytes)} (${r.type}${r.encoding ? ', ' + r.encoding : ''})`));
  for (const x of (site.psi && site.psi.brand) || []) {
    if (x.scores.performance == null) { F.add(pathOf(x.url), `${x.source || 'PageSpeed Insights'} ${x.strategy}: NO lab result — ${x.labError || 'the test did not complete'}${fieldNote(x)}. Not a speed measurement; do not read missing numbers as fast or slow.`); continue; }
    F.add(pathOf(x.url), `${x.source || 'PageSpeed Insights'} ${x.strategy}: ${x.note ? `(${x.note}) ` : ''}Performance ${x.scores.performance}/100 (accessibility ${x.scores.accessibility}, best practices ${x.scores['best-practices']}, SEO ${x.scores.seo}); FCP ${ms(x.lab.FCP)}, LCP ${ms(x.lab.LCP)}, TBT ${ms(x.lab.TBT)}, CLS ${x.lab.CLS != null ? (+x.lab.CLS).toFixed(3) : '—'}, Speed Index ${ms(x.lab.SI)}, time to interactive ${ms(x.lab.TTI)}, server response ${ms(x.lab.TTFB)}.`);
    const rs = x.audits['resource-summary'];
    if (rs && rs.items.length) F.add(pathOf(x.url), `${x.strategy} load analytics — resources by type: ${rs.items.filter(i => i.type !== 'total').sort((a, b) => b.bytes - a.bytes).map(i => `${i.label} ${i.requests} req / ${kb(i.bytes)}`).join(', ')}; total ${(rs.items.find(i => i.type === 'total') || {}).requests || '?'} requests, ${kb((rs.items.find(i => i.type === 'total') || {}).bytes)}.`);
    const nr = x.audits['network-requests'];
    if (nr && nr.items.length && x.strategy === 'mobile') F.add(pathOf(x.url), `Heaviest requests (mobile): ${nr.items.slice(0, 5).map(i => `${pathOf(i.url)} ${kb(i.bytes)} [${i.type}, ${i.start}–${i.end} ms, priority ${i.priority || '?'}]`).join('; ')}`);
    const mt = x.audits['mainthread-work-breakdown'];
    if (mt && mt.items.length && x.strategy === 'mobile') F.add(pathOf(x.url), `Main-thread work (mobile) ${mt.value}: ${mt.items.slice(0, 5).map(i => `${i.groupLabel || i.label || '?'} ${ms(i.duration)}`).join(', ')}`);
    const tp = x.audits['third-party-summary'];
    if (tp && tp.items.length && x.strategy === 'mobile') F.add(pathOf(x.url), `Third-party cost (mobile): ${tp.items.slice(0, 5).map(i => `${i.entity || '?'} ${kb(i.transferSize)}${i.blockingTime ? ` / ${ms(i.blockingTime)} blocking` : ''}`).join('; ')}`);
    ['render-blocking-resources', 'unused-css-rules', 'unused-javascript', 'modern-image-formats', 'uses-optimized-images', 'offscreen-images', 'uses-responsive-images', 'efficient-animated-content', 'uses-text-compression', 'uses-long-cache-ttl', 'redirects', 'uses-rel-preconnect', 'server-response-time', 'total-byte-weight', 'critical-request-chains']
      .forEach(k => { const a = x.audits[k]; if (a && a.score != null && a.score < 0.9 && (a.savingsMs || a.savingsBytes || a.value)) F.add(pathOf(x.url), `PSI ${x.strategy} opportunity "${a.title}": ${a.value || ''}${a.savingsMs ? ` ~${ms(a.savingsMs)} saving` : ''}${a.savingsBytes ? ` ${kb(a.savingsBytes)}` : ''}; ${a.items.slice(0, 3).map(i => pathOf(i.url || '')).join(', ')}`); });
  }
  if (site.psiError) F.add('', `Google/Lighthouse reference unavailable: ${site.psiError}. Scores below use WebTester+'s own Chrome lab runs.`);
  const cRows = [];
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), L = labOf(h), w = weight(h);
    const m = okPages({ pages: c.probe.mobile || [] })[0]; const Lm = m ? labOf(m) : {};
    const cp = c.psi;
    cRows.push([hostOf(c.url), L.TTFB, L.FCP, L.LCP, cp ? cp.lab.LCP : Lm.LCP, cp ? cp.lab.TBT : Lm.TBT, w.total, w.count, cp ? cp.scores.performance : '']);
    if (cp && cp.scores.performance == null) F.add(c.url, `COMPETITOR ${hostOf(c.url)} home — ${cp.source} ${cp.strategy}: NO lab result — ${cp.labError || 'the test did not complete'}${fieldNote(cp)}; WebTester+ desktop TTFB ${ms(L.TTFB)}, LCP ${ms(L.LCP)}; ${kb(w.total)} in ${w.count} requests.`);
    else F.add(c.url, `COMPETITOR ${hostOf(c.url)} home — ${cp ? `${cp.source} ${cp.strategy}: performance ${cp.scores.performance}/100, LCP ${ms(cp.lab.LCP)}, TBT ${ms(cp.lab.TBT)}, CLS ${cp.lab.CLS != null ? (+cp.lab.CLS).toFixed(3) : '—'}, Speed Index ${ms(cp.lab.SI)}; ` : ''}WebTester+ desktop TTFB ${ms(L.TTFB)}, LCP ${ms(L.LCP)}; ${kb(w.total)} in ${w.count} requests.`);
  }
  const home = pages[0], mh = mob[0];
  const bh = home ? labOf(home) : {}, bm = mh ? labOf(mh) : {};
  const bp = psiHome(site, 'mobile');
  cRows.unshift([hostOf(site.client.url) + ' (brand)', bh.TTFB, bh.FCP, bh.LCP, bp ? bp.lab.LCP : bm.LCP, bp ? bp.lab.TBT : bm.TBT, home ? weight(home).total : null, home ? weight(home).count : null, bp ? bp.scores.performance : '']);
  const ph = psiHome(site, 'mobile');
  const mobileScores = mob.map(p => perfScore(labOf(p), 'mobile')).filter(x => x != null);
  const deskScores = pages.map(p => perfScore(labOf(p), 'desktop')).filter(x => x != null);
  const score = ph && ph.scores.performance != null ? ph.scores.performance
    : mobileScores.length ? Math.round(0.7 * (sum(mobileScores) / mobileScores.length) + 0.3 * (deskScores.length ? sum(deskScores) / deskScores.length : 50))
      : deskScores.length ? Math.round(sum(deskScores) / deskScores.length) : null;
  // With several reference pages, the score is their mobile average (desktop
  // counted at 30%), not the home page alone.
  const refs = ((site.psi && site.psi.brand) || []);
  const avg = (st) => { const v = refs.filter(x => x.strategy === st && x.scores.performance != null).map(x => x.scores.performance); return v.length ? sum(v) / v.length : null; };
  const refScore = avg('mobile') != null ? Math.round(0.7 * avg('mobile') + 0.3 * (avg('desktop') ?? avg('mobile'))) : null;
  return { facts: F, score: refScore ?? score, scoreNote: refScore != null ? `${ref} performance scores — 70% mobile, 30% desktop, averaged over ${refs.length / 2 | 0 || 1} page(s)` : 'Lighthouse scoring curves applied to WebTester+ lab runs — 70% mobile (throttled), 30% desktop',
    tables: [{ name: 'Page speed (lab)', columns: ['Profile', 'URL', 'TTFB ms', 'FCP ms', 'LCP ms', 'TBT ms', 'CLS', 'Load ms', 'Bytes', 'Requests', 'Score'], rows },
      { name: 'Speed vs competitors (home)', columns: ['Site', 'TTFB', 'FCP', 'LCP desktop', 'LCP mobile', 'TBT mobile', 'Bytes', 'Requests', 'Performance score'], rows: cRows },
      { name: 'Load analytics (reference)', columns: ['Page', 'Strategy', 'Source', 'Performance', 'Accessibility', 'Best practices', 'SEO', 'FCP ms', 'LCP ms', 'TBT ms', 'CLS', 'Speed Index ms', 'TTI ms', 'Requests', 'Bytes'],
        rows: ((site.psi && site.psi.brand) || []).map(x => { const t = ((x.audits['resource-summary'] || {}).items || []).find(i => i.type === 'total') || {};
          return [x.url, x.strategy, x.source, x.scores.performance, x.scores.accessibility, x.scores['best-practices'], x.scores.seo, Math.round(x.lab.FCP || 0), Math.round(x.lab.LCP || 0), Math.round(x.lab.TBT || 0), x.lab.CLS != null ? (+x.lab.CLS).toFixed(3) : '', Math.round(x.lab.SI || 0), Math.round(x.lab.TTI || 0), t.requests || '', t.bytes || '']; }) }],
    loadAnalytics: ((site.psi && site.psi.brand) || []).map(x => ({ url: x.url, strategy: x.strategy, source: x.source, scores: x.scores, lab: x.lab,
      resources: ((x.audits['resource-summary'] || {}).items || []), heaviest: ((x.audits['network-requests'] || {}).items || []).slice(0, 8),
      opportunities: Object.entries(x.audits).filter(([k, a]) => a && a.score != null && a.score < 0.9 && (a.savingsMs || a.savingsBytes) && !['resource-summary', 'network-requests'].includes(k)).map(([k, a]) => ({ id: k, title: a.title, ms: a.savingsMs, bytes: a.savingsBytes })).sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, 8),
      mainThread: ((x.audits['mainthread-work-breakdown'] || {}).items || []).slice(0, 6).map(i => ({ label: i.groupLabel || i.label, ms: i.duration })),
      thirdParty: ((x.audits['third-party-summary'] || {}).items || []).slice(0, 6).map(i => ({ entity: i.entity, bytes: i.transferSize, blocking: i.blockingTime })) })) };
}

// ============================================================ 4 VITALS ======
function vitals(site) {
  const F = new Facts();
  const pages = okPages(site.brand), mobAll = okPages({ pages: (site.brand && site.brand.mobile) || [] });
  const mob = mobAll.filter(p => p.lab !== false);
  const tapped = mobAll.find(p => p.interaction && p.interaction.latencyMs != null);
  const ph = psiHome(site, 'mobile');
  const field = ph && (ph.fieldUrl && ph.fieldUrl.LCP ? ph.fieldUrl : ph.fieldOrigin);
  if (field && field.LCP) {
    F.add(ph.url, `FIELD DATA (CrUX, real Chrome users, p75, last 28 days, ${field === ph.fieldUrl ? 'this URL' : 'whole origin'}): LCP ${ms(field.LCP && field.LCP.p75)} (${field.LCP && field.LCP.category}), INP ${ms(field.INP && field.INP.p75)} (${field.INP ? field.INP.category : 'n/a'}), CLS ${field.CLS ? field.CLS.p75 : 'n/a'} (${field.CLS ? field.CLS.category : 'n/a'}), FCP ${ms(field.FCP && field.FCP.p75)}, TTFB ${ms(field.TTFB && field.TTFB.p75)}. Core Web Vitals assessment: ${field.overall || 'n/a'}.`);
  } else F.add('', `No Chrome UX Report field data available${site.psiError ? ' (PageSpeed Insights unavailable: ' + site.psiError + ')' : ' — the site has too little Chrome traffic for CrUX'}. Vitals below are LAB measurements.`);
  const rows = [];
  const add = (p, profile) => {
    const L = labOf(p);
    rows.push([profile, p.url, L.LCP, band('LCP', L.LCP), L.CLS, band('CLS', L.CLS), L.CLSscroll, L.TBT, L.FCP, L.TTFB, L.lcpEl ? L.lcpEl.sel : '']);
    const pg = pathOf(p.url);
    F.add(pg, `${profile} LAB: LCP ${ms(L.LCP)} [${band('LCP', L.LCP)}], CLS ${L.CLS} at load [${band('CLS', L.CLS)}] / ${L.CLSscroll} including scroll, TBT ${ms(L.TBT)} (lab stand-in for INP), FCP ${ms(L.FCP)}, TTFB ${ms(L.TTFB)} [${band('TTFB', L.TTFB)}].`);
    if (L.lcpEl) {
      const img = (C(p).images && C(p).images.imgs || []).find(i => i.src && L.lcpUrl && i.src === L.lcpUrl);
      F.add(pg, `${profile} LCP element: <${L.lcpEl.sel}> "${(L.lcpEl.text || '').slice(0, 60)}"${L.lcpUrl ? ` image ${L.lcpUrl.slice(0, 120)}` : ' (text)'}${img ? ` — loading="${img.loading || 'eager'}", fetchpriority="${img.fetchpriority || 'auto'}", ${img.natW}x${img.natH} natural for ${img.w}x${img.h} rendered` : ''}.`);
    }
    const bigShifts = (L.shifts || []).filter(s => s.value >= 0.02).slice(0, 4);
    bigShifts.forEach(s => F.add(pg, `${profile} layout shift ${s.value} at ${ms(s.t)} caused by: ${(s.sources || []).map(x => x.sel + (x.text ? ` "${x.text.slice(0, 40)}"` : '')).join(', ') || 'unattributed'}`));
    if (p.interaction && p.interaction.latencyMs != null) F.add(pg, `${profile} MEASURED INTERACTION: tapping the menu toggle (${p.interaction.selector}) took ${p.interaction.latencyMs} ms to paint the response [INP band: ${band('INP', p.interaction.latencyMs)}].`);
  };
  pages.slice(0, 12).forEach(p => add(p, (site.brand.workers || 1) > 1 ? 'Desktop (indicative, parallel run)' : 'Desktop'));
  mob.forEach(p => add(p, 'Mobile'));
  if (tapped && !mob.includes(tapped)) F.add(pathOf(tapped.url), `MEASURED INTERACTION on ${tapped.interaction.profile || 'a phone'}: tapping the menu toggle (${tapped.interaction.selector}) took ${tapped.interaction.latencyMs} ms to paint the response [INP band: ${band('INP', tapped.interaction.latencyMs)}].`);
  for (const x of ((site.psi && site.psi.brand) || [])) F.add(pathOf(x.url), `${x.source} ${x.strategy} LAB: LCP ${ms(x.lab.LCP)} [${band('LCP', x.lab.LCP)}], CLS ${x.lab.CLS != null ? (+x.lab.CLS).toFixed(3) : '—'} [${band('CLS', x.lab.CLS)}], TBT ${ms(x.lab.TBT)} (INP stand-in), FCP ${ms(x.lab.FCP)}, server response ${ms(x.lab.TTFB)}.`);
  const unsized = sum(pages.map(p => (C(p).images && C(p).images.imgs || []).filter(i => i.visible && !i.dimsAttr && !i.cssAspect && !i.noShiftRisk).length));
  if (unsized) F.add('', `${unsized} visible images have no width/height attributes and no CSS aspect-ratio — each can shift layout as it loads.`);
  const cmp = pages.map(p => (C(p).stack || {}).cmp || []).flat();
  if (cmp.length) F.add('', `Consent management platform (CMP) banner present: ${uniq(cmp).join(', ')}. A consent banner that injects late and pushes content down adds CLS; one that is the largest element can become the LCP.`);
  for (const x of (site.psi && site.psi.brand) || []) ['largest-contentful-paint-element', 'lcp-lazy-loaded', 'prioritize-lcp-image', 'layout-shift-elements', 'unsized-images', 'non-composited-animations']
    .forEach(k => { const a = x.audits[k]; if (a && a.score != null && a.score < 0.9) F.add(pathOf(x.url), `PSI ${x.strategy} "${a.title}": ${a.value || ''} ${a.items.slice(0, 2).map(i => i.node ? i.node.selector || i.node.snippet : pathOf(i.url || '')).join(' | ')}`); });
  const cRows = [];
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), L = labOf(h), m = okPages({ pages: c.probe.mobile || [] })[0], Lm = m ? labOf(m) : {};
    const cf = c.psi && (c.psi.fieldOrigin || c.psi.fieldUrl);
    cRows.push([hostOf(c.url), L.LCP, L.CLS, Lm.LCP, Lm.CLS, Lm.TBT, cf && cf.LCP ? cf.LCP.p75 : '', cf && cf.INP ? cf.INP.p75 : '', cf && cf.CLS ? cf.CLS.p75 : '']);
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} home LAB — desktop LCP ${ms(L.LCP)}, CLS ${L.CLS}; mobile LCP ${ms(Lm.LCP)}, CLS ${Lm.CLS}, TBT ${ms(Lm.TBT)}${cf && cf.LCP ? `; FIELD p75 LCP ${ms(cf.LCP.p75)}, INP ${ms(cf.INP && cf.INP.p75)}, CLS ${cf.CLS && cf.CLS.p75}` : ''}.`);
  }
  // Score: the three Core Web Vitals, field when Google has it, otherwise the
  // mobile lab run (the one closest to what Google assesses).
  const pts = b => b === 'good' ? 100 : b === 'needs improvement' ? 55 : b === 'poor' ? 10 : null;
  let parts = [], note;
  if (field && field.LCP) {
    parts = [pts(field.LCP && field.LCP.category === 'FAST' ? 'good' : field.LCP.category === 'AVERAGE' ? 'needs improvement' : 'poor'),
      field.INP ? pts(field.INP.category === 'FAST' ? 'good' : field.INP.category === 'AVERAGE' ? 'needs improvement' : 'poor') : null,
      field.CLS ? pts(field.CLS.category === 'FAST' ? 'good' : field.CLS.category === 'AVERAGE' ? 'needs improvement' : 'poor') : null];
    note = 'Chrome UX Report field data — LCP, INP, CLS each scored good 100 / needs improvement 55 / poor 10';
  } else {
    const refMob = ((site.psi && site.psi.brand) || []).filter(x => x.strategy === 'mobile');
    const inpProxy = tapped ? tapped.interaction.latencyMs : null;
    if (refMob.length) {
      parts = [pts(band('LCP', Math.max(...refMob.map(x => x.lab.LCP || 0)))), pts(band('CLS', Math.max(...refMob.map(x => x.lab.CLS || 0)))),
        pts(band('INP', inpProxy ?? Math.max(...refMob.map(x => x.lab.TBT || 0))))];
      note = `${refMob[0].source} mobile lab data, worst of ${refMob.length} page(s) per metric; INP from the measured menu tap${inpProxy == null ? ' (TBT stand-in: no tap measured)' : ''}`;
    } else {
      const src = mob.length ? mob : pages;
      const L = src.map(labOf);
      parts = [pts(band('LCP', Math.max(...L.map(x => x.LCP || 0)))), pts(band('CLS', Math.max(...L.map(x => x.CLS || 0)))), pts(band('INP', inpProxy ?? (L[0] ? L[0].TBT : null)))];
      note = `WebTester+ lab data (${mob.length ? 'mobile, throttled' : 'desktop'}), worst page per metric; INP from the measured menu interaction (or TBT when none)`;
    }
  }
  const valid = parts.filter(x => x != null);
  return { facts: F, score: valid.length ? Math.round(sum(valid) / valid.length) : null, scoreNote: note,
    tables: [{ name: 'Web Vitals per page', columns: ['Profile', 'URL', 'LCP ms', 'LCP band', 'CLS (load)', 'CLS band', 'CLS incl. scroll', 'TBT ms', 'FCP ms', 'TTFB ms', 'LCP element'], rows },
      { name: 'Vitals vs competitors', columns: ['Site', 'Desktop LCP', 'Desktop CLS', 'Mobile LCP', 'Mobile CLS', 'Mobile TBT', 'Field LCP p75', 'Field INP p75', 'Field CLS p75'], rows: cRows }] };
}

// ============================================================ 5 IMAGES ======
const fmtOf = (url, mime) => {
  const m = String(mime || '').replace('image/', '');
  if (m && m !== 'octet-stream') return m.replace('svg+xml', 'svg').replace('jpeg', 'jpg');
  const e = (String(url).split('?')[0].match(/\.(avif|webp|jpe?g|png|gif|svg|bmp|tiff?)$/i) || [])[1];
  return e ? e.toLowerCase().replace('jpeg', 'jpg') : '?';
};
function images(site) {
  const F = new Facts(), pages = okPages(site.brand);
  const rows = []; let bytes = 0, legacyBytes = 0, oversizeBytes = 0, n = 0, issues = 0;
  const seen = new Set();
  for (const p of pages) {
    const reqs = new Map((p.requests || []).filter(r => r.type === 'Image' || /^image\//.test(r.mime || '')).map(r => [r.url, r]));
    const imgs = (C(p).images && C(p).images.imgs) || [];
    const L = labOf(p), pg = pathOf(p.url);
    for (const im of imgs) {
      if (!im.src || /^data:/.test(im.src)) continue;
      const r = reqs.get(im.src) || {};
      const fmt = fmtOf(im.src, r.mime);
      const dpr = im.dpr || 1;
      const ratio = im.w && im.h && im.natW ? (im.natW * im.natH) / (im.w * im.h * dpr * dpr) : null;
      const problems = [];
      if (im.broken) problems.push('BROKEN (failed to load)');
      if (im.visible && !im.hasAlt) problems.push('no alt attribute');
      if (ratio && ratio > 2.5 && (r.bytes || 0) > 30000) problems.push(`oversized ${ratio.toFixed(1)}x (${im.natW}x${im.natH} served for ${im.w}x${im.h})`);
      if (/^(jpg|png|gif|bmp|tiff?)$/.test(fmt) && (r.bytes || 0) > 40000) problems.push(`legacy format ${fmt.toUpperCase()} (${kb(r.bytes)}) — WebP/AVIF would be ~30–50% smaller`);
      if (im.fold && im.loading === 'lazy') problems.push(L.lcpUrl === im.src ? 'LCP IMAGE IS LAZY-LOADED' : 'lazy-loaded above the fold');
      if (!im.fold && im.visible && im.loading !== 'lazy' && (r.bytes || 0) > 20000) problems.push('below the fold but not lazy-loaded');
      if (im.visible && !im.dimsAttr && !im.cssAspect && !im.noShiftRisk) problems.push('no width/height (layout shift risk)');
      if (im.w > 500 && !im.srcset && (r.bytes || 0) > 60000) problems.push('large image with no srcset/sizes (same file for every screen)');
      if (L.lcpUrl && L.lcpUrl === im.src && im.fetchpriority !== 'high') problems.push('LCP image without fetchpriority="high"');
      if ((r.bytes || 0) > 250000) problems.push(`heavy file ${kb(r.bytes)}`);
      const key = im.src + '|' + problems.join();
      if (!seen.has(im.src)) {
        seen.add(im.src); n++; bytes += r.bytes || 0;
        if (/^(jpg|png|gif|bmp)$/.test(fmt)) legacyBytes += r.bytes || 0;
        if (ratio && ratio > 2.5) oversizeBytes += (r.bytes || 0) * (1 - 1 / ratio);
      }
      rows.push([p.url, im.src, fmt, r.bytes || '', `${im.natW}x${im.natH}`, `${im.w}x${im.h}`, ratio ? ratio.toFixed(1) : '', im.hasAlt ? (im.alt === '' ? '(empty)' : im.alt) : 'MISSING', im.loading || 'eager', im.fold ? 'yes' : 'no', problems.join('; ')]);
      if (problems.length && !seen.has(key)) { seen.add(key); issues++; if (issues <= 70) F.add(pg, `IMG ${im.src.slice(0, 120)} — ${problems.join('; ')}${im.alt ? ` [alt: "${im.alt.slice(0, 50)}"]` : ''}`); }
    }
    for (const bg of ((C(p).images && C(p).images.bgs) || []).slice(0, 6)) {
      const r = reqs.get(bg.src) || {};
      if ((r.bytes || 0) > 80000 || bg.fold) F.add(pg, `CSS background image ${bg.src.slice(0, 110)} (${kb(r.bytes)}, ${bg.w}x${bg.h}${bg.fold ? ', above the fold' : ''}) — CSS backgrounds cannot carry alt text, srcset or native lazy-loading${bg.text ? `; overlaid text: "${bg.text.slice(0, 60)}"` : ''}`);
    }
  }
  F.add('', `TOTAL: ${n} unique images, ${kb(bytes)} transferred; ${kb(legacyBytes)} in legacy formats (JPG/PNG/GIF); ~${kb(oversizeBytes)} spent on pixels larger than displayed.`);
  const cRows = [[hostOf(site.client.url) + ' (brand)', n, bytes, pct(legacyBytes, bytes) + '%']];
  for (const c of competitorsOf(site)) {
    const ps = okPages(c.probe); let cb = 0, cl = 0, cn = 0, modern = 0;
    for (const p of ps) for (const r of p.requests || []) if (r.type === 'Image') { cn++; cb += r.bytes || 0; const f = fmtOf(r.url, r.mime); if (/jpg|png|gif/.test(f)) cl += r.bytes || 0; if (/webp|avif/.test(f)) modern++; }
    cRows.push([hostOf(c.url), cn, cb, pct(cl, cb) + '%']);
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} (${ps.length} pages): ${cn} image requests, ${kb(cb)}, ${pct(cl, cb)}% of image bytes in legacy formats, ${modern} WebP/AVIF files.`);
  }
  const alts = rows.filter(r => r[7] === 'MISSING').length;
  const score = clamp(100 - Math.min(35, pct(legacyBytes, Math.max(bytes, 1)) * 0.35) - Math.min(25, pct(oversizeBytes, Math.max(bytes, 1)) * 0.5) - Math.min(20, alts * 1.5) - Math.min(20, rows.filter(r => /LCP IMAGE IS LAZY|lazy-loaded above/.test(r[10])).length * 8) - Math.min(10, rows.filter(r => /BROKEN/.test(r[10])).length * 5));
  return { facts: F, score, scoreNote: 'penalties for share of bytes in legacy formats, bytes wasted on oversizing, missing alt text, lazy-loaded above-the-fold images, broken images',
    tables: [{ name: 'Images', columns: ['Page', 'Image', 'Format', 'Bytes', 'Natural', 'Rendered', 'Oversize x', 'Alt', 'Loading', 'Above fold', 'Issues'], rows },
      { name: 'Images vs competitors', columns: ['Site', 'Images', 'Bytes', 'Legacy-format share'], rows: cRows }] };
}

// ============================================================ 6 VIDEOS ======
function videos(site) {
  const F = new Facts(), pages = okPages(site.brand);
  const rows = []; let penalty = 0, count = 0;
  for (const p of pages) {
    const v = C(p).videos || {}, pg = pathOf(p.url);
    const media = (p.requests || []).filter(r => r.type === 'Media' || /^video\//.test(r.mime || ''));
    const mediaBytes = sum(media.map(r => r.bytes));
    for (const x of v.vids || []) {
      count++;
      const pr = [];
      if (x.autoplay && !x.muted) pr.push('autoplays WITH sound — browsers block this, and it is hostile to users');
      if (x.autoplay && !x.playsinline) pr.push('autoplay without playsinline — iOS opens it fullscreen or refuses');
      if (!x.poster) pr.push('no poster image — blank box until the first frame decodes (LCP/CLS risk)');
      if (x.preload === 'auto' || (x.preload === '(default)' && !x.fold)) pr.push(`preload="${x.preload}" — video bytes download even if never played`);
      if (!x.controls && !x.autoplay) pr.push('no controls on a non-autoplaying video — the user cannot start it');
      if (!x.tracks.includes('captions') && !x.tracks.includes('subtitles') && (x.duration || 0) > 15 && !x.muted) pr.push('no captions track');
      if (x.videoH && x.h && x.videoH > x.h * 2.2) pr.push(`encoded ${x.videoW}x${x.videoH} for a ${x.w}x${x.h} box — ${(x.videoH / x.h).toFixed(1)}x more pixels than shown`);
      if (!x.sources.some(s => /webm|av1|hevc/.test(s.type)) && !/\.webm/.test(x.src)) pr.push('single MP4 source — no WebM/AV1 alternative (usually 30–50% smaller)');
      if (x.autoplay && x.loop && !x.ariaLabel) pr.push('decorative looping video with no pause control/aria label (WCAG 2.2.2 Pause, Stop, Hide)');
      rows.push([p.url, x.src || (x.sources[0] || {}).src || '', x.autoplay, x.muted, x.preload, x.poster ? 'yes' : 'no', `${x.videoW}x${x.videoH}`, `${x.w}x${x.h}`, x.duration ?? '', pr.join('; ')]);
      F.add(pg, `VIDEO ${String(x.src || (x.sources[0] || {}).src || '').slice(0, 110)} — ${x.duration ?? '?'}s, autoplay ${x.autoplay}, muted ${x.muted}, loop ${x.loop}, preload ${x.preload}, controls ${x.controls}${x.fold ? ', above the fold' : ''}. ${pr.length ? 'Issues: ' + pr.join('; ') : 'No issues measured.'}`);
      penalty += pr.length * 4;
    }
    for (const e of v.embeds || []) {
      count++;
      const pr = [];
      if (e.loading !== 'lazy' && !e.fold) pr.push('iframe not lazy-loaded — the player (~500 KB–1 MB of JS) loads even if never watched');
      if (e.provider === 'YouTube' && !e.nocookie) pr.push('youtube.com (not youtube-nocookie.com) — sets tracking cookies before consent');
      if (!e.title) pr.push('iframe has no title attribute (screen readers announce "frame")');
      if (!v.facades) pr.push('no lightweight facade (click-to-load thumbnail)');
      rows.push([p.url, e.src, '', '', e.loading || 'eager', 'n/a', '', `${e.w}x${e.h}`, '', pr.join('; ')]);
      F.add(pg, `EMBED ${e.provider} ${e.videoId || e.src.slice(0, 80)} (${e.w}x${e.h}${e.fold ? ', above the fold' : ''}) — ${pr.length ? pr.join('; ') : 'lazy, titled'}`);
      penalty += pr.length * 3;
    }
    if (mediaBytes > 500000) F.add(pg, `${kb(mediaBytes)} of video downloaded during the initial page load (${media.length} media requests).`);
    penalty += mediaBytes > 2e6 ? 10 : mediaBytes > 5e5 ? 4 : 0;
  }
  for (const o of (site.ocr || []).filter(o => o.kind === 'video-frame' && o.text)) F.add(pathOf(o.page), `Text read from a frame at ${o.time}s of ${o.url.slice(0, 80)}: "${o.text.slice(0, 200)}"`);
  if (!count) F.add('', 'No <video> elements or video embeds were found on the tested pages.');
  const cRows = [[hostOf(site.client.url) + ' (brand)', count]];
  for (const c of competitorsOf(site)) {
    const ps = okPages(c.probe);
    const cv = sum(ps.map(p => ((C(p).videos || {}).vids || []).length + ((C(p).videos || {}).embeds || []).length));
    const cm = sum(ps.map(p => sum((p.requests || []).filter(r => r.type === 'Media').map(r => r.bytes))));
    cRows.push([hostOf(c.url), cv]);
    F.add(c.url, `COMPETITOR ${hostOf(c.url)}: ${cv} videos/embeds on ${ps.length} pages, ${kb(cm)} of video loaded up front.`);
  }
  return { facts: F, score: count ? clamp(100 - penalty / Math.max(1, count) * 3) : null, scoreNote: count ? 'penalties per video for autoplay/preload/poster/format/captions/oversized encoding and up-front video bytes' : 'no video on the site — not scored',
    tables: [{ name: 'Videos', columns: ['Page', 'Source', 'Autoplay', 'Muted', 'Preload', 'Poster', 'Encoded', 'Rendered', 'Duration s', 'Issues'], rows }, { name: 'Video use vs competitors', columns: ['Site', 'Videos + embeds'], rows: cRows }] };
}

// ========================================================== 7 CLICK FLOW ====
const CONVERT = [['contact', /contact|get-in-touch|enquir|reach-us/], ['pricing', /pricing|plans|price/], ['demo / quote', /demo|quote|consult|book|appointment|schedule/],
  ['sign-up', /sign-?up|register|join|get-started|trial/], ['cart / checkout', /cart|checkout|basket|buy/], ['careers / apply', /career|jobs|apply/], ['products / services', /product|service|shop|solutions/]];
function clickflow(site) {
  const F = new Facts(), inv = site.inventory || { pages: [] };
  const byUrl = new Map((inv.pages || []).map(p => [p.url, p]));
  const start = inv.start;
  // Shortest click path from home to each conversion destination, from the
  // crawled link graph (BFS over outlinks).
  const parent = new Map([[start, null]]); const q = [start];
  while (q.length) { const u = q.shift(); for (const v of (byUrl.get(u) || {}).outlinks || []) if (!parent.has(v)) { parent.set(v, u); q.push(v); } }
  const pathTo = u => { const out = []; for (let x = u; x; x = parent.get(x)) out.unshift(x); return out; };
  const rows = [];
  for (const [label, re] of CONVERT) {
    const hits = (inv.pages || []).filter(p => p.status === 200 && re.test(pathOf(p.url).toLowerCase())).sort((a, b) => (a.depth ?? 9) - (b.depth ?? 9));
    if (!hits.length) { F.add('', `No ${label} page found in the ${inv.pages.length}-URL inventory.`); rows.push([label, '(none found)', '', '']); continue; }
    const h = hits[0], path = parent.has(h.url) ? pathTo(h.url) : [];
    rows.push([label, h.url, path.length ? path.length - 1 : 'unreachable by links', path.map(pathOf).join(' → ')]);
    F.add(h.url, `${label.toUpperCase()} destination ${pathOf(h.url)} is ${path.length ? path.length - 1 + ' click(s)' : 'NOT reachable by links'} from home${path.length > 1 ? ': ' + path.map(u => (byUrl.get(u) || {}).title ? `"${byUrl.get(u).title.slice(0, 40)}"` : pathOf(u)).join(' → ') : ''}. Linked from ${h.inlinks} pages.`);
  }
  const pages = okPages(site.brand);
  for (const p of pages.slice(0, 20)) {
    const c = C(p), pg = pathOf(p.url);
    const ctas = (c.buttons || []).filter(b => b.visible && b.text);
    const fold = ctas.filter(b => b.fold && b.region !== 'header' && b.region !== 'nav');
    const intLinks = (c.links || []).filter(l => l.visible && l.internal && l.region !== 'header' && l.region !== 'nav' && l.region !== 'footer').length;
    F.add(pg, `Page CTAs: ${fold.length} in the first screen outside the header (${uniq(fold.map(b => b.text)).slice(0, 5).join(' | ') || 'none'}); ${ctas.length} buttons/CTAs total; ${intLinks} in-content internal links; H1 "${((c.doc || {}).h1 || [])[0] || '(none)'}".`);
    if (!fold.length && p.idx === 0) F.add(pg, 'The HOME page has no call-to-action in the first screen outside the header.');
    if (intLinks === 0 && ctas.filter(b => b.region === 'main' || b.region === 'body').length === 0) F.add(pg, 'Dead end: no in-content links or CTAs — the only way on is the header, footer or Back.');
  }
  const m = ((site.brand && site.brand.mobile) || [])[0];
  if (m && m.interaction) F.add(pathOf(m.url), m.interaction.selector ? `Mobile menu opens via ${m.interaction.selector}; aria-expanded after tap: ${m.interaction.ariaExpandedAfter}; response ${m.interaction.latencyMs ?? '?'} ms on a throttled phone.` : 'No visible mobile menu toggle was found on the phone layout.');
  const edges = (site.brand && site.brand.edges) || [];
  const navShare = pct(edges.filter(e => e[2] === 'header' || e[2] === 'nav').length, edges.length);
  F.add('', `Internal link graph from the deep-tested pages: ${edges.length} links, ${navShare}% from header/nav, ${pct(edges.filter(e => e[2] === 'footer').length, edges.length)}% from footer, the rest in-content.`);
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe);
    const fold = (C(h).buttons || []).filter(b => b.visible && b.fold && b.text && b.region !== 'header' && b.region !== 'nav');
    const hdr = (C(h).header || {}).cta || [];
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} home: first-screen CTAs ${uniq(fold.map(b => b.text)).slice(0, 5).join(' | ') || 'none'}; header CTA ${hdr.join(' | ') || 'none'}.`);
  }
  const found = rows.filter(r => r[1] !== '(none found)');
  const depthPen = sum(found.map(r => typeof r[2] === 'number' ? Math.max(0, r[2] - 2) * 6 : 12));
  const homeNoCta = pages[0] && !(C(pages[0]).buttons || []).some(b => b.visible && b.fold && b.region !== 'header' && b.region !== 'nav') ? 15 : 0;
  const contactMissing = rows.find(r => r[0] === 'contact' && r[1] === '(none found)') ? 15 : 0;
  return { facts: F, score: clamp(100 - depthPen - homeNoCta - contactMissing), scoreNote: 'penalties for conversion pages more than 2 clicks deep (or unreachable), no first-screen CTA on home, no contact page',
    tables: [{ name: 'Conversion paths', columns: ['Goal', 'Destination', 'Clicks from home', 'Shortest path'], rows }], diagram: flowDiagram(rows) };
}
function flowDiagram(rows) {
  const esc = s => String(s || '').replace(/["[\]{}()<>|#;]/g, ' ').slice(0, 30);
  const lines = ['flowchart LR', '  H(["Home"])'];
  rows.filter(r => r[3]).forEach((r, i) => {
    const steps = r[3].split(' → ').slice(1);
    let prev = 'H';
    steps.forEach((s, j) => { const id = `G${i}_${j}`; lines.push(`  ${id}["${esc(s)}"]`); lines.push(`  ${prev} --> ${id}`); prev = id; });
    lines.push(`  ${prev} -.- T${i}{{"${esc(r[0])}"}}`);
  });
  return lines.join('\n');
}

// ============================================================ 8 BUTTONS =====
function buttons(site) {
  const F = new Facts(), pages = okPages(site.brand), mob = okPages({ pages: (site.brand && site.brand.mobile) || [] });
  const rows = []; let bad = 0, total = 0;
  const VAGUE = /^(submit|click here|click|go|here|more|read more|learn more|ok|send|button|continue)$/i;
  const labelDest = new Map();
  const styles = new Set();
  const scan = (p, profile) => {
    const pg = pathOf(p.url);
    for (const b of (C(p).buttons || []).filter(x => x.visible)) {
      total++;
      const pr = [];
      const large = b.fontSize >= 24 || (b.fontSize >= 18.66 && +b.fontWeight >= 700);
      if (!b.hasAccName) pr.push('no accessible name');
      if (b.contrast != null && b.contrast < (large ? 3 : 4.5)) pr.push(`contrast ${b.contrast}:1 (needs ${large ? '3' : '4.5'}:1)`);
      if (profile === 'mobile' && (b.w < 44 || b.h < 44) && b.w > 0) pr.push(`tap target ${b.w}x${b.h}px (44x44 recommended; 24x24 WCAG 2.2 minimum${b.w < 24 || b.h < 24 ? ' — FAILS the minimum' : ''})`);
      if (profile === 'desktop' && (b.w < 24 || b.h < 24)) pr.push(`target ${b.w}x${b.h}px (below the 24x24 WCAG 2.2 minimum)`);
      if (VAGUE.test((b.visibleText || b.text || '').trim())) pr.push(`vague label "${b.visibleText || b.text}"`);
      if (b.cursor && b.cursor !== 'pointer' && !b.disabled && b.tag !== 'input') pr.push(`cursor is "${b.cursor}", not pointer`);
      if (b.disabled) pr.push('rendered disabled');
      if (b.tag === 'a' && /#$|javascript:/i.test(b.href || '')) pr.push('button-styled link goes nowhere');
      if (b.text && b.href) { const k = b.text.toLowerCase(); const s = labelDest.get(k) || new Set(); s.add(b.href.split('#')[0]); labelDest.set(k, s); }
      if (b.region !== 'header' && b.region !== 'nav' && b.bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(b.bg)) styles.add(`${b.bg}|${b.radius}`);
      rows.push([profile, p.url, b.text || '(no name)', b.tag, `${b.w}x${b.h}`, b.contrast ?? '', b.fontSize, b.region, b.fold ? 'yes' : 'no', b.href || '', pr.join('; ')]);
      if (pr.length) { bad++; if (bad <= 80) F.add(pg, `${profile} BUTTON "${(b.text || '(no name)').slice(0, 50)}" <${b.tag}> ${b.w}x${b.h}px in ${b.region} — ${pr.join('; ')} [${b.sel.slice(0, 90)}]`); }
    }
  };
  pages.forEach(p => scan(p, 'desktop'));
  mob.forEach(p => scan(p, 'mobile'));
  [...labelDest].filter(([, s]) => s.size > 1).slice(0, 8).forEach(([k, s]) => F.add('', `The label "${k}" leads to ${s.size} different destinations: ${[...s].slice(0, 4).map(pathOf).join(', ')}`));
  F.add('', `${styles.size} distinct primary-button styles (background + corner radius) across the tested pages${styles.size > 4 ? ' — inconsistent CTA design' : ''}: ${[...styles].slice(0, 6).join(' ; ')}`);
  const home = pages[0];
  if (home) { const fold = (C(home).buttons || []).filter(b => b.visible && b.fold); F.add(pathOf(home.url), `Home first screen: ${fold.length} buttons/CTAs: ${uniq(fold.map(b => b.text)).slice(0, 8).join(' | ')}`); }
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), bs = (C(h).buttons || []).filter(b => b.visible);
    const fold = bs.filter(b => b.fold);
    const lowC = bs.filter(b => b.contrast != null && b.contrast < 4.5).length;
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} home: ${bs.length} buttons, ${fold.length} in the first screen (${uniq(fold.map(b => b.text)).slice(0, 5).join(' | ')}), ${lowC} with contrast under 4.5:1.`);
  }
  return { facts: F, score: clamp(100 - pct(bad, total) * 0.9 - (styles.size > 4 ? 6 : 0)), scoreNote: 'share of visible buttons with at least one measured defect (name, contrast, target size, vague label, dead link, cursor), minus inconsistency',
    tables: [{ name: 'Buttons & CTAs', columns: ['Profile', 'Page', 'Label', 'Tag', 'Size', 'Contrast', 'Font px', 'Region', 'Above fold', 'Target', 'Issues'], rows }] };
}

// ======================================================= 9 SPELL, 10 GRAMMAR =
function spell(site) {
  const F = new Facts(), L = site.language || {};
  const typos = (L.lt && L.lt.matches || []).filter(m => m.category === 'TYPOS' || /MORFOLOGIK|SPELL/.test(m.rule));
  const cands = L.spelling || [];
  const rows = [];
  const seen = new Set();
  for (const m of typos) {
    const k = m.text.toLowerCase();
    const dictHit = cands.find(c => c.word.toLowerCase() === k);
    const verified = dictHit && dictHit.verifiedBy && dictHit.verifiedBy.length ? dictHit.verifiedBy.join('+') : '';
    rows.push([m.source, (m.pages || [])[0] || '', m.text, m.replacements.join(', '), m.block, 'LanguageTool', verified ? `known to ${verified}` : 'not in Webster web2 / Datamuse']);
    if (seen.has(k)) continue; seen.add(k);
    F.add(pathOf((m.pages || [])[0]), `[${m.source === 'page' ? 'page text' : m.source}] LanguageTool flags "${m.text}" (${m.message}) → suggests ${m.replacements.join(', ') || 'nothing'}. Context: "…${m.block}…"${verified ? ` — NOTE: the word IS known to ${verified} (likely a proper noun / jargon / variant)` : ''}${(m.pages || []).length > 1 ? ` (on ${m.pages.length} pages)` : ''}`);
  }
  for (const c of cands) {
    if (seen.has(c.word.toLowerCase())) continue;
    if (c.verifiedBy && c.verifiedBy.length && c.datamuse && c.datamuse.freq > 0.5) continue;   // a real, reasonably common word
    seen.add(c.word.toLowerCase());
    rows.push([c.contexts[0] ? c.contexts[0].source : 'page', c.pages[0] || '', c.word, (c.suggestions || []).join(', '), c.contexts[0] ? c.contexts[0].text : '', 'Webster web2 dictionary', (c.verifiedBy || []).length ? `known to ${c.verifiedBy.join('+')}` : 'unknown to Datamuse' + (c.merriamWebster ? ' and Merriam-Webster' : '')]);
    F.add(pathOf(c.pages[0]), `Not in Webster's dictionary: "${c.word}" ×${c.occurrences}${c.properNounLikely ? ' (always capitalised — probably a name)' : ''}; ${(c.verifiedBy || []).length ? 'but known to ' + c.verifiedBy.join('+') : 'unknown to Datamuse' + (c.merriamWebster ? '/Merriam-Webster' : '')}; suggestions: ${(c.suggestions || []).join(', ') || 'none'}. Context: "${c.contexts[0] ? c.contexts[0].text : ''}"`);
  }
  const vc = L.consistency || {};
  (vc.mixed || []).forEach(x => F.add('', `British/American MIX: "${x.british}" ×${x.britishCount} and "${x.american}" ×${x.americanCount} both used.`));
  if (vc.iseForms && vc.izeForms) F.add('', `-ise spellings ×${vc.iseForms} and -ize spellings ×${vc.izeForms} both appear.`);
  F.add('', `Language variant checked: ${L.variant || 'en-US'} — chosen from ${L.variantReason || 'the audit settings'}. Words that are correct in this variant are not errors. ${L.lt ? `${kb(L.lt.checkedBytes)} of unique text checked by LanguageTool${L.lt.truncated ? ' (capped)' : ''}.` : 'LanguageTool unavailable: ' + (L.error || 'not run')}`);
  const ocrN = (site.ocr || []).filter(o => o.text).length;
  F.add('', `Text read from images/banners/video frames by the vision model: ${ocrN} items${site.ocrError ? ' (OCR problem: ' + site.ocrError + ')' : ''} — included above with source "image"/"video-frame".`);
  // High confidence = flagged by LanguageTool, unknown to every dictionary, and
  // written in lower case (a capitalised word is far more often a name — a
  // person, a street, a product — than a typo). Everything else is a
  // lower-confidence flag, capped so a site full of local place names is not
  // scored as illiterate before anyone has looked.
  const isHigh = r => r[5] === 'LanguageTool' && /not in/.test(r[6]) && /^[a-z]/.test(String(r[2]));
  const high = rows.filter(isHigh).length;
  const imageFlags = rows.filter(r => /image|banner|video/.test(r[0]) && /not in|unknown/.test(r[6])).length;
  return { facts: F, score: clamp(100 - high * 6 - imageFlags * 4 - Math.min(30, (rows.length - high - imageFlags) * 1) - (vc.mixed || []).length * 2),
    scoreNote: '−6 per lower-case word flagged by LanguageTool and unknown to every dictionary, −4 per unknown word inside an image/video, −1 per other flag (max −30; capitalised words are usually names), −2 per British/American mix',
    tables: [{ name: 'Spelling flags', columns: ['Source', 'Page', 'Word', 'Suggestions', 'Context', 'Flagged by', 'Dictionary check'], rows }] };
}
function grammar(site) {
  const F = new Facts(), L = site.language || {};
  const ms_ = (L.lt && L.lt.matches || []).filter(m => !(m.category === 'TYPOS' || /MORFOLOGIK|SPELL/.test(m.rule)));
  const rows = []; const cats = {};
  const seen = new Set();
  for (const m of ms_) {
    cats[m.category] = (cats[m.category] || 0) + 1;
    rows.push([m.source, (m.pages || [])[0] || '', m.category, m.rule, m.text, m.replacements.join(' / '), (m.synonyms || []).join(', '), m.message, m.sentence || m.block]);
    const k = m.rule + '|' + m.block;
    if (seen.has(k) || seen.size > 160) continue; seen.add(k);
    F.add(pathOf((m.pages || [])[0]), `[${m.category}] "${m.text}" — ${m.message}${m.replacements.length ? ' → ' + m.replacements.slice(0, 3).join(' / ') : ''}${m.synonyms ? ` (alternatives from ${m.synonymSource}: ${m.synonyms.slice(0, 5).join(', ')})` : ''}. Sentence: "${(m.sentence || m.block).slice(0, 220)}"${m.source !== 'page' ? ` (from ${m.source})` : ''}`);
  }
  F.add('', `LanguageTool issue counts by category: ${Object.entries(cats).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`);
  // The model also reads the prose itself — rules miss tense drift, dangling
  // modifiers, faulty parallelism, run-ons and meaning-level errors.
  const pages = okPages(site.brand).slice(0, 8);
  for (const p of pages) {
    const prose = (C(p).text || []).filter(b => /^(p|li|h\d|blockquote|td|dd|figcaption)$/.test(b.tag) && b.t.split(' ').length >= 6).map(b => b.t);
    if (prose.length) F.add(pathOf(p.url), `PROSE: ${prose.join(' ¶ ').slice(0, 2600)}`);
  }
  const w = { GRAMMAR: 3, CONFUSED_WORDS: 3, PUNCTUATION: 1, CASING: 1, TYPOGRAPHY: 0.3, STYLE: 0.5, REDUNDANCY: 0.7, SEMANTICS: 2, COLLOCATIONS: 1.5, MISC: 1 };
  const pen = sum(Object.entries(cats).map(([k, v]) => (w[k] ?? 1) * v));
  return { facts: F, score: clamp(100 - pen), scoreNote: 'weighted LanguageTool issues: grammar & confused words 3, semantics 2, collocations 1.5, punctuation/casing 1, redundancy 0.7, style 0.5, typography 0.3',
    tables: [{ name: 'Grammar flags', columns: ['Source', 'Page', 'Category', 'Rule', 'Text', 'Suggestion', 'Thesaurus', 'Message', 'Sentence'], rows }] };
}

// ======================================================= 11 BROKEN LINKS ===
function links(site) {
  const F = new Facts(), L = site.links || { checked: [], static: [] };
  const bad = L.checked.filter(r => ['broken', 'server-error', 'dns-failure', 'tls-error', 'timeout', 'unreachable', 'forbidden'].includes(r.verdict));
  const chains = L.checked.filter(r => r.verdict === 'redirect-chain');
  const redirected = L.checked.filter(r => r.verdict === 'redirected' && r.internal);
  const bot = L.checked.filter(r => r.verdict === 'bot-blocked');
  F.add('', `${L.checked.length} unique link targets checked (${L.checked.filter(r => r.internal).length} internal, ${L.checked.filter(r => !r.internal).length} external)${L.skipped ? `; ${L.skipped} more not checked (limit)` : ''}. Broken/failing: ${bad.length}; redirect chains: ${chains.length}; internal links that redirect: ${redirected.length}; blocked-a-robot (verify by hand): ${bot.length}.`);
  const rl = L.checked.filter(r => r.verdict === 'rate-limited').length;
  if (rl || (L.rateLimited && L.rateLimited.first)) F.add('', `Rate limiting: the site answered ${L.rateLimited ? L.rateLimited.first : rl} link checks with HTTP 429 (Too Many Requests); ${L.rateLimited ? L.rateLimited.retried : 0} were retried slowly${rl ? `, ${rl} stayed rate-limited and are UNVERIFIED (not counted as broken)` : ' and all were verified'}. An aggressive rate limit can also throttle real visitors and search-engine crawlers.`);
  bad.slice(0, 60).forEach(r => F.add(pathOf(r.pages[0]), `${r.verdict.toUpperCase()} ${r.status || r.error} — ${r.href} (link text "${(r.texts || [])[0] || ''}", in ${r.regions.join('/')}, on ${r.pages.length} page(s): ${r.pages.slice(0, 3).map(pathOf).join(', ')})${r.cta ? ' — this is a CTA' : ''}`));
  chains.slice(0, 15).forEach(r => F.add(pathOf(r.pages[0]), `Redirect chain (${r.chain.length} hops): ${[r.href, ...r.chain.map(c => `${c.status}→ ${c.to}`)].join(' ')}`));
  redirected.slice(0, 15).forEach(r => F.add(pathOf(r.pages[0]), `Internal link redirects: ${r.href} → ${r.finalUrl} (update the link to point straight at the destination)`));
  bot.slice(0, 8).forEach(r => F.add(pathOf(r.pages[0]), `Bot-blocked (${r.status}) — ${r.href}; cannot be verified automatically, check by hand`));
  const kinds = {};
  (L.static || []).forEach(s => { kinds[s.kind] = (kinds[s.kind] || 0) + 1; });
  const seenS = new Set();
  (L.static || []).forEach(s => { const k = s.kind + s.href; if (seenS.has(k) || seenS.size > 60) return; seenS.add(k); F.add(pathOf(s.page), `${s.kind}: ${s.href.slice(0, 120)} ("${(s.text || '').slice(0, 40)}", ${s.region}) — ${s.detail}`); });
  // An image that failed in the browser counts as broken only if a direct
  // request fails too; one that loads directly failed for a passing reason
  // (rate limiting, a lazy image the test did not reach).
  const imgCheck = new Map(L.checked.filter(r => r.image).map(r => [r.href, r]));
  // A 429/503 — in the browser or on the direct re-check — means the site's
  // rate limiter refused the test, not that the image is missing: unverified.
  const brokenImgs = [], flaky = [], throttledImgs = new Set();
  okPages(site.brand).forEach(p => ((C(p).images || {}).imgs || []).filter(i => i.broken).forEach(i => {
    const src = i.currentSrc || i.src, chk = imgCheck.get(src);
    if (chk && ['ok', 'redirected', 'redirect-chain'].includes(chk.verdict)) flaky.push([p.url, src]);
    else if (i.throttled || (chk && (chk.verdict === 'rate-limited' || [429, 503].includes(chk.status)))) throttledImgs.add(src);
    else if (!brokenImgs.some(b => b[1] === src)) brokenImgs.push([p.url, src, `${i.netStatus ? `in the browser: ${i.netStatus}; ` : ''}direct request: ${chk ? `${chk.status || chk.error || chk.verdict}` : 'not re-checked'}`]);
  }));
  brokenImgs.slice(0, 15).forEach(([p, s, st]) => F.add(pathOf(p), `Broken image (did not load — ${st}): ${s}`));
  if (brokenImgs.length > 15) F.add('', `${brokenImgs.length} distinct broken images in total on the deep-tested pages.`);
  if (flaky.length) F.add('', `${flaky.length} images failed to load during the test but load fine when requested directly — not counted as broken (likely rate limiting or lazy loading), e.g. ${flaky[0][1].slice(0, 120)}.`);
  const sweptThrottled = sum(sweepPages(site).map(p => p.imagesThrottled || 0));
  if (throttledImgs.size || sweptThrottled) F.add('', `Rate-limited images: the site refused ${throttledImgs.size + sweptThrottled} image requests with HTTP 429/503 during the test${throttledImgs.size ? `, e.g. ${[...throttledImgs][0].slice(0, 120)}` : ''} — UNVERIFIED, not counted as broken (they load when requested slowly). A visitor who opens several pages quickly can hit the same limit and see missing images, so the limit on the image server may be too strict.`);
  const inv404 = ((site.inventory || {}).pages || []).filter(p => typeof p.status === 'number' && p.status >= 400);
  inv404.slice(0, 15).forEach(p => F.add(p.url, `Crawled page returns ${p.status}; linked from ${p.from ? pathOf(p.from) : 'the sitemap'}`));
  // Broken images are scored once, below — not again as broken links.
  const badLinks = bad.filter(r => !r.image), intBad = badLinks.filter(r => r.internal).length;
  return { facts: F, score: clamp(100 - intBad * 6 - (badLinks.length - intBad) * 2 - chains.length * 1 - Math.min(10, redirected.length * 0.5) - brokenImgs.length * 3 - Math.min(10, (kinds['empty-or-hash-href'] || 0) * 0.5)),
    scoreNote: '−6 per broken internal link, −2 per broken external, −3 per broken image, −1 per redirect chain, small penalties for internal redirects and dead # links',
    tables: [{ name: 'Link check', columns: ['Target', 'Verdict', 'Status', 'Error', 'Hops', 'Internal', 'CTA', 'Link text', 'Found on (count)', 'First page'],
      rows: L.checked.map(r => [r.href, r.verdict, r.status, r.error || '', (r.chain || []).length, r.internal ? 'yes' : 'no', r.cta ? 'yes' : '', (r.texts || [])[0] || '', r.pages.length, r.pages[0]]) },
      { name: 'Link hygiene', columns: ['Page', 'Issue', 'href', 'Text', 'Region', 'Detail'], rows: (L.static || []).map(s => [s.page, s.kind, s.href, s.text, s.region, s.detail]) }] };
}

// ============================================================ 12 CSS ========
function css(site) {
  const F = new Facts(), pages = okPages(site.brand);
  const rows = []; let pen = 0;
  for (const p of pages.slice(0, 15)) {
    const c = C(p).css || {}, pg = pathOf(p.url);
    const sheets = (p.requests || []).filter(r => r.type === 'Stylesheet');
    const bytes = sum(sheets.map(r => r.bytes));
    const cov = p.coverage && p.coverage.css || [];
    const ct = sum(cov.map(x => x.bytes)), cu = sum(cov.map(x => x.usedBytes));
    const imports = cov.filter(x => /^@import/.test(x.head)).length;
    rows.push([p.url, sheets.length, bytes, ct ? pct(ct - cu, ct) + '%' : '', c.rulesScanned, c.important, c.cssVariables, c.mediaQueries, c.inlineStyleBlocks, c.inlineStyleBytes, c.styleAttrs, (c.renderBlockingSheets || []).length, c.distinctColors]);
    F.add(pg, `CSS: ${sheets.length} stylesheet files (${kb(bytes)} transferred), ${c.inlineStyleBlocks} <style> blocks (${kb(c.inlineStyleBytes)}), ${c.styleAttrs} style="" attributes; ${c.rulesScanned} rules readable, ${c.important} !important, ${c.cssVariables} custom properties, ${c.mediaQueries} media queries, ${c.keyframes} @keyframes, ${c.vendorPrefixed} vendor-prefixed declarations, ${c.deepSelectors} selectors deeper than 4 levels, ${c.distinctColors} distinct colour values.`);
    if (ct) F.add(pg, `CSS coverage at load: ${pct(ct - cu, ct)}% of ${kb(ct)} unused on this page. Largest: ${cov.slice().sort((a, b) => (b.bytes - b.usedBytes) - (a.bytes - a.usedBytes)).slice(0, 3).map(x => `${x.head.slice(0, 60)}… ${pct(x.bytes - x.usedBytes, x.bytes)}% unused of ${kb(x.bytes)}`).join('; ')}`);
    if ((c.renderBlockingSheets || []).length > 2) F.add(pg, `${c.renderBlockingSheets.length} render-blocking stylesheets in <head>: ${c.renderBlockingSheets.slice(0, 5).map(pathOf).join(', ')}`);
    if (imports) F.add(pg, `${imports} stylesheet(s) begin with @import — a serial request chain that delays first paint.`);
    (c.sheets || []).filter(s => !s.accessible && s.href).slice(0, 3).forEach(s => F.add(pg, `Cross-origin stylesheet (rules unreadable to the page): ${s.href}`));
    pen += (ct && (ct - cu) / ct > 0.6 ? 5 : 0) + ((c.renderBlockingSheets || []).length > 3 ? 3 : 0) + (c.important > 100 ? 3 : 0) + (c.styleAttrs > 80 ? 2 : 0) + (imports ? 3 : 0) + (bytes > 150000 ? 3 : 0);
  }
  for (const a of ((site.assets && site.assets.files) || []).filter(a => a.type === 'css')) {
    if (a.minified === false || !a.encoding) F.add(pathOf(a.url), `Stylesheet ${a.minified === false ? 'NOT minified' : 'minified'}, ${a.encoding ? a.encoding + '-compressed' : 'served WITHOUT compression'}, ${kb(a.bytes)}, cache-control "${a.cache || 'none'}".`);
  }
  const fw = ((C(pages[0] || {}).stack || {}).detected || []).filter(x => /Bootstrap|Tailwind|Foundation|Bulma/.test(x));
  if (fw.length) F.add('', `CSS framework detected: ${fw.join(', ')}.`);
  const ph = psiHome(site);
  if (ph) ['unused-css-rules', 'unminified-css', 'render-blocking-resources', 'non-composited-animations'].forEach(k => { const a = ph.audits[k]; if (a && a.score != null && a.score < 0.9) F.add(ph.url, `PSI mobile "${a.title}": ${a.value || ''}${a.savingsBytes ? ' ' + kb(a.savingsBytes) : ''}${a.savingsMs ? ' ~' + ms(a.savingsMs) : ''}`); });
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), cs = C(h).css || {};
    const b = sum((h.requests || []).filter(r => r.type === 'Stylesheet').map(r => r.bytes));
    const cov = h.coverage && h.coverage.css || [];
    F.add(c.url, `COMPETITOR ${hostOf(c.url)} home: ${kb(b)} CSS in ${(h.requests || []).filter(r => r.type === 'Stylesheet').length} files, ${cov.length ? pct(sum(cov.map(x => x.bytes - x.usedBytes)), sum(cov.map(x => x.bytes))) + '% unused, ' : ''}${cs.important} !important, ${cs.cssVariables} CSS variables.`);
  }
  // Fast mode runs without coverage; Lighthouse's own unused-CSS and
  // render-blocking audits carry that part of the score instead.
  const noCov = !pages.some(p => p.coverage && (p.coverage.css || []).length);
  let lhPen = 0;
  if (noCov && ph) {
    const u = ph.audits['unused-css-rules'], rb = ph.audits['render-blocking-resources'];
    if (u && u.savingsBytes) lhPen += Math.min(15, u.savingsBytes / 4096);
    if (rb && rb.savingsMs) lhPen += Math.min(10, rb.savingsMs / 150);
  }
  return { facts: F, score: clamp(100 - pen / Math.max(1, Math.min(15, pages.length)) * 4.5 - lhPen), scoreNote: `per-page penalties for >60% unused CSS, render-blocking sheets, @import chains, heavy !important/inline-style use, CSS weight — averaged${noCov && ph ? '; unused CSS and render-blocking cost taken from ' + (ph.source || 'Lighthouse') : ''}`,
    tables: [{ name: 'CSS per page', columns: ['URL', 'Files', 'Bytes', 'Unused', 'Rules', '!important', 'CSS vars', 'Media queries', '<style> blocks', 'Inline CSS bytes', 'style attrs', 'Render-blocking', 'Distinct colours'], rows }] };
}

// ============================================================ 13 FONTS ======
function fonts(site) {
  const F = new Facts(), pages = okPages(site.brand), mob = okPages({ pages: (site.brand && site.brand.mobile) || [] });
  const home = pages[0];
  if (!home) return { facts: F, score: null, scoreNote: 'no page data', tables: [] };
  const f = C(home).fonts || {};
  const fam = Object.entries(f.familiesRendered || {}).sort((a, b) => b[1] - a[1]);
  F.add(pathOf(home.url), `Font families actually rendered (elements): ${fam.map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  const loaded = (f.faces || []).filter(x => x.status === 'loaded');
  const declared = f.faces || [];
  F.add(pathOf(home.url), `@font-face: ${declared.length} declared, ${loaded.length} actually loaded: ${uniq(loaded.map(x => `${x.family} ${x.weight}${x.style !== 'normal' ? ' ' + x.style : ''}`)).slice(0, 20).join(', ')}.`);
  const displays = {};
  declared.forEach(x => { displays[x.display || 'auto'] = (displays[x.display || 'auto'] || 0) + 1; });
  F.add(pathOf(home.url), `font-display values across declared faces: ${Object.entries(displays).map(([k, v]) => `${k} ×${v}`).join(', ')}. ('auto'/'block' hide text for up to 3s while fonts load.)`);
  const reqs = [];
  pages.forEach(p => (p.requests || []).filter(r => r.type === 'Font' || /font/.test(r.mime || '')).forEach(r => reqs.push(r)));
  const fontFiles = uniq(reqs.map(r => r.url));
  const fBytes = sum(uniq(reqs.map(r => r.url)).map(u => (reqs.find(r => r.url === u) || {}).bytes));
  const fmt = {};
  fontFiles.forEach(u => { const e = (u.split('?')[0].match(/\.(woff2|woff|ttf|otf|eot|svg)$/i) || [, 'other'])[1].toLowerCase(); fmt[e] = (fmt[e] || 0) + 1; });
  F.add('', `${fontFiles.length} font files downloaded (${kb(fBytes)}); formats: ${Object.entries(fmt).map(([k, v]) => `${k} ×${v}`).join(', ')}.`);
  F.add(pathOf(home.url), `Preloaded fonts: ${(f.preloads || []).length ? f.preloads.map(pathOf).join(', ') : 'none'}. Google Fonts stylesheets: ${(f.googleFonts || []).length ? f.googleFonts.map(u => decodeURIComponent(u).slice(0, 180)).join(' | ') : 'none'}. Adobe Fonts: ${f.adobeFonts ? 'yes' : 'no'}. Icon fonts: ${(f.iconFonts || []).length ? f.iconFonts.join(', ') : 'none'}.`);
  const g = (f.googleFonts || [])[0];
  if (g) { const fams = (decodeURIComponent(g).match(/family=([^&]+)/g) || []).map(x => x.slice(7)); F.add(pathOf(home.url), `The Google Fonts request asks for ${fams.length} families: ${fams.join(' ; ')} — compare with the ${fam.length} families actually rendered.`); }
  const sizes = Object.keys(f.sizeHistogram || {}).map(Number).sort((a, b) => a - b);
  F.add(pathOf(home.url), `${sizes.length} distinct font sizes in use (${sizes.join(', ')} px); smallest body-text size ${f.minBodyPx ?? '?'}px; ${f.tinyTextElements} text elements under 12px.`);
  const s = f.samples || {};
  ['body', 'h1', 'h2', 'p', 'button', 'nav', 'footer'].forEach(k => { const x = s[k]; if (x) F.add(pathOf(home.url), `${k}: ${x.family.slice(0, 60)} ${x.size} / weight ${x.weight} / line-height ${x.lineHeight}`); });
  for (const m of mob) { const mf = C(m).fonts || {}; F.add(pathOf(m.url), `MOBILE: smallest body text ${mf.minBodyPx ?? '?'}px, ${mf.tinyTextElements} elements under 12px, sizes ${Object.keys(mf.sizeHistogram || {}).join(', ')}px.`); }
  const ffr = ((C(home).css || {}).fontFaceRules || []).filter(r => r.display === '(not set)');
  if (ffr.length) F.add(pathOf(home.url), `${ffr.length} readable @font-face rules have NO font-display: ${uniq(ffr.map(r => r.family)).slice(0, 8).join(', ')}`);
  for (const c of competitorsOf(site)) {
    const h = homeOf(c.probe), cf = C(h).fonts || {};
    const cfam = Object.keys(cf.familiesRendered || {});
    const cfiles = uniq((h.requests || []).filter(r => r.type === 'Font').map(r => r.url));
    F.add(c.url, `COMPETITOR ${hostOf(c.url)}: ${cfam.length} families rendered (${cfam.slice(0, 5).join(', ')}), ${cfiles.length} font files, ${Object.keys(cf.sizeHistogram || {}).length} distinct sizes, smallest body ${cf.minBodyPx ?? '?'}px.`);
  }
  const pen = Math.max(0, fam.length - 3) * 6 + Math.max(0, fontFiles.length - 6) * 2 + ((displays.auto || 0) + (displays.block || 0)) * 1.5 + (fmt.ttf || 0) * 4 + (fmt.otf || 0) * 4 + (fmt.eot || 0) * 4 +
    (f.minBodyPx && f.minBodyPx < 14 ? 8 : 0) + Math.max(0, sizes.length - 10) * 1.5 + (f.tinyTextElements > 10 ? 5 : 0);
  return { facts: F, score: clamp(100 - pen), scoreNote: 'penalties for >3 families, >6 font files, font-display auto/block, non-WOFF2 formats, body text under 14px, >10 distinct sizes, tiny text',
    tables: [{ name: 'Font files', columns: ['URL', 'Bytes', 'Format'], rows: fontFiles.map(u => [u, (reqs.find(r => r.url === u) || {}).bytes || '', (u.split('?')[0].match(/\.(\w+)$/) || [, ''])[1]]) },
      { name: 'Font faces', columns: ['Family', 'Weight', 'Style', 'Status', 'font-display'], rows: declared.map(x => [x.family, x.weight, x.style, x.status, x.display]) }] };
}

// ========================================================== 14 SECTIONS =====
function sections(site) {
  const F = new Facts();
  const all = [{ name: hostOf(site.client.url) + ' (brand)', url: site.client.url, probe: site.brand, brand: true }, ...competitorsOf(site).map(c => ({ name: hostOf(c.url), url: c.url, probe: c.probe }))];
  const kindsBy = {};
  const rows = [];
  for (const s of all) {
    const h = homeOf(s.probe); if (!h) continue;
    const secs = C(h).sections || [];
    kindsBy[s.name] = new Set(secs.map(x => x.kind));
    secs.forEach(x => {
      rows.push([s.name, x.i + 1, x.kind, x.heading, x.words, x.ctas.join(' | '), x.images, x.videos, x.h]);
      F.add(s.url, `${s.brand ? 'BRAND' : 'COMPETITOR ' + s.name} section ${x.i + 1} [${x.kind}] "${x.heading || '(no heading)'}" — ${x.words} words, ${x.h}px tall, CTAs: ${x.ctas.join(' | ') || 'none'}, ${x.images} images, ${x.videos} videos${x.forms ? ', form' : ''}${x.headingContrast ? `, heading contrast ${x.headingContrast}:1` : ''}. Excerpt: "${x.excerpt.slice(0, 260)}"`);
    });
    const hd = C(h).header || {}, ft = C(h).footer || {};
    F.add(s.url, `${s.brand ? 'BRAND' : 'COMPETITOR ' + s.name} header: ${hd.links || 0} links, CTA ${(hd.cta || []).join('|') || 'none'}; footer: ${ft.links || 0} links, ${ft.columns || 0} columns. Page: ${(C(h).doc || {}).words} words, H1 "${((C(h).doc || {}).h1 || [])[0] || '(none)'}".`);
  }
  const brandKinds = kindsBy[all[0].name] || new Set();
  const comps = all.slice(1).map(s => kindsBy[s.name]).filter(Boolean);
  const common = {};
  comps.forEach(k => k.forEach(x => { common[x] = (common[x] || 0) + 1; }));
  const missing = Object.entries(common).filter(([k, n]) => n >= Math.ceil(comps.length / 2) && !brandKinds.has(k) && k !== 'content').map(([k]) => k);
  if (missing.length) F.add('', `Section types used by at least half the competitors but ABSENT on the brand home page: ${missing.join(', ')}.`);
  F.add('', `Section order — ${all.map(s => `${s.name}: ${((C(homeOf(s.probe) || {}).sections) || []).map(x => x.kind).join(' → ')}`).join(' || ')}`);
  return { facts: F, score: comps.length ? clamp(100 - missing.length * 12) : null, scoreNote: comps.length ? 'coverage of section types that most competitors use (−12 per missing type); the per-section quality scores are the agent\'s rubric judgement' : 'no competitor data — coverage not scored',
    tables: [{ name: 'Home page sections', columns: ['Site', '#', 'Type', 'Heading', 'Words', 'CTAs', 'Images', 'Videos', 'Height px'], rows }],
    shots: { brand: (site.brand.shots || {}).sections || [], competitors: competitorsOf(site).map(c => ({ site: hostOf(c.url), label: c.label, sections: (c.probe.shots || {}).sections || [] })) } };
}

// ====================================================== 15 FORMS & CTAs =====
function forms(site) {
  const F = new Facts(), pages = okPages(site.brand);
  const tests = (site.brand && site.brand.forms) || [];
  const rows = []; let fails = 0, warns = 0, n = 0;
  for (const t of tests) {
    for (const [scen, r] of Object.entries(t.scenarios || {})) {
      const v = r.verdict || r.skipped || r.error || '';
      if (/^FAIL/.test(v)) fails++; if (/^WARN/.test(v)) warns++; n++;
      rows.push([t.page, t.role, t.action, t.method, t.fields, scen, v, (r.observed && (r.observed.errorTexts || []).join(' | ')) || '', (r.observed && r.observed.successText) || '']);
      F.add(pathOf(t.page), `FORM TEST [${t.role} form, ${t.fields} fields, "${t.submitText}"] scenario ${scen.toUpperCase()}: ${v}${r.observed && r.observed.errorTexts && r.observed.errorTexts.length ? ` — messages shown: ${r.observed.errorTexts.slice(0, 3).join(' | ')}` : ''}`);
    }
  }
  if (!tests.length) F.add('', `No testable forms were found on the ${pages.length} deep-tested pages${site.options.forms === 'off' ? ' (form testing was switched off)' : ''}.`);
  for (const p of pages) for (const f of (C(p).forms || []).filter(x => x.visible)) {
    const pr = [];
    f.fields.forEach(x => {
      if (!x.label && !x.ariaLabel && x.placeholder) pr.push(`"${x.placeholder}" uses placeholder as its only label`);
      else if (!x.label && !x.ariaLabel && x.type !== 'checkbox' && x.type !== 'radio') pr.push(`${x.type} field "${x.name || x.id || '?'}" has no label`);
      if (/email/i.test(x.name + x.label + x.placeholder) && x.type !== 'email') pr.push(`email field typed "${x.type}" (no email keyboard/validation)`);
      if (/phone|mobile|tel/i.test(x.name + x.label + x.placeholder) && x.type !== 'tel') pr.push(`phone field typed "${x.type}"`);
      if (/name|email|phone|tel|address|city|zip|postal/i.test(x.name + x.label) && !x.autocomplete) pr.push(`no autocomplete on ${x.name || x.label || x.type}`);
      if (x.fontSize && x.fontSize < 16) pr.push(`input font ${x.fontSize}px — iOS zooms the page on focus below 16px`);
    });
    if (!f.fields.some(x => x.name)) pr.push('fields have no name attributes — a native submission would send nothing');
    if (pr.length) F.add(pathOf(p.url), `FORM MARKUP [${f.role}] ${f.sel.slice(0, 60)}: ${uniq(pr).slice(0, 8).join('; ')}`);
  }
  const L = site.links || { checked: [] };
  // A destination the server rate-limited was never verified — not a failure.
  const ctaBad = L.checked.filter(r => r.cta && !['ok', 'redirected', 'bot-blocked', 'rate-limited'].includes(r.verdict));
  const ctaUnverified = L.checked.filter(r => r.cta && r.verdict === 'rate-limited').length;
  if (ctaUnverified) F.add('', `${ctaUnverified} CTA destinations could not be verified — the site rate-limited the checker (HTTP 429) even after slow retries. They are not counted as failures.`);
  ctaBad.slice(0, 20).forEach(r => F.add(pathOf(r.pages[0]), `CTA "${(r.texts || [])[0] || ''}" → ${r.href} : ${r.verdict} ${r.status || r.error || ''}`));
  const ctaOk = L.checked.filter(r => r.cta && r.verdict === 'ok').length;
  F.add('', `CTA destinations checked: ${L.checked.filter(r => r.cta).length} (${ctaOk} resolve cleanly, ${ctaBad.length} fail or redirect).`);
  const deadCta = (L.static || []).filter(s => s.kind === 'empty-or-hash-href' || s.kind === 'javascript-href');
  if (deadCta.length) F.add('', `${deadCta.length} links/CTAs have href="#" / empty / javascript: — ${uniq(deadCta.map(s => s.text).filter(Boolean)).slice(0, 8).join(' | ')}`);
  const hl = { internal: 0, external: 0, tel: 0, mailto: 0 };
  pages.forEach(p => (C(p).links || []).forEach(l => { if (l.scheme === 'tel') hl.tel++; else if (l.scheme === 'mailto') hl.mailto++; else if (l.internal) hl.internal++; else hl.external++; }));
  F.add('', `Hyperlinks on tested pages: ${hl.internal} internal, ${hl.external} external, ${hl.tel} tel:, ${hl.mailto} mailto:. Broken-link status is in the Broken Link Audit.`);
  for (const c of competitorsOf(site)) {
    const cf = okPages(c.probe).map(p => (C(p).forms || []).filter(x => x.visible)).flat();
    F.add(c.url, `COMPETITOR ${hostOf(c.url)}: ${cf.length} visible forms (${uniq(cf.map(x => x.role)).join(', ') || 'none'}); average ${cf.length ? Math.round(sum(cf.map(x => x.fields.length)) / cf.length) : 0} fields; CAPTCHA on ${cf.filter(x => x.captcha).length}.`);
  }
  return { facts: F, score: clamp(100 - fails * 12 - warns * 4 - ctaBad.length * 5 - Math.min(10, deadCta.length)), scoreNote: '−12 per failed form scenario, −4 per warning, −5 per failing CTA destination, up to −10 for dead #/javascript: links',
    tables: [{ name: 'Form tests', columns: ['Page', 'Form type', 'Action', 'Method', 'Fields', 'Scenario', 'Verdict', 'Error messages shown', 'Success message'], rows }] };
}

// ===================================================== 16 HEADER & FOOTER ===
function headerFooter(site) {
  const F = new Facts(), pages = okPages(site.brand), mob = okPages({ pages: (site.brand && site.brand.mobile) || [] });
  const home = pages[0];
  if (!home) return { facts: F, score: null, scoreNote: 'no page data', tables: [] };
  const h = C(home).header || {}, f = C(home).footer || {};
  let pen = 0;
  if (!h.found) { F.add(pathOf(home.url), 'No <header>/banner landmark could be identified.'); pen += 15; }
  else {
    F.add(pathOf(home.url), `DESKTOP HEADER: ${h.h}px tall (${h.heightShareOfViewport}% of the first screen), position ${h.position}${h.sticky ? ' (sticky/fixed)' : ''}; ${h.links} links; nav items: ${h.linkTexts.slice(0, 20).join(' | ')}; menu nesting ${h.menuDepth}; logo ${h.logo ? `yes (alt "${h.logoAlt}", ${h.logoLinksHome ? 'links home' : 'does NOT link home'})` : 'NOT FOUND'}; search ${h.search ? 'yes' : 'no'}; CTA ${(h.cta || []).join(' | ') || 'none'}; phone ${h.phone ? 'yes' : 'no'}; cart ${h.cart ? 'yes' : 'no'}; account ${h.account ? 'yes' : 'no'}; <nav> landmark ${h.navLandmark ? 'yes' : 'no'}; skip link ${(C(home).doc || {}).skipLink ? 'yes' : 'no'}.`);
    const navCount = uniq(h.linkTexts).length;
    if (navCount > 9) { F.add(pathOf(home.url), `${navCount} distinct top-level header items — above the 5–9 users can scan comfortably.`); pen += 6; }
    if (h.heightShareOfViewport > 18) { F.add(pathOf(home.url), `The header takes ${h.heightShareOfViewport}% of the first screen${h.sticky ? ' and stays fixed while scrolling' : ''}.`); pen += 5; }
    if (!h.logoLinksHome) pen += 4; if (!(C(home).doc || {}).skipLink) pen += 3; if (!h.navLandmark) pen += 3;
  }
  for (const m of mob) {
    const mh = C(m).header || {};
    if (!mh.found) continue;
    F.add(pathOf(m.url), `MOBILE HEADER: ${mh.h}px (${mh.heightShareOfViewport}% of the phone screen), ${mh.sticky ? 'sticky' : 'static'}; menu toggle ${mh.toggle ? `visible${mh.toggleHasName ? '' : ' but has NO accessible name'}` : 'NOT visible'}; aria-expanded used ${mh.ariaExpanded ? 'yes' : 'no'}; logo ${mh.logo ? 'yes' : 'no'}.`);
    if (m.interaction) F.add(pathOf(m.url), `Mobile menu tap measured: ${m.interaction.latencyMs ?? '?'} ms response; aria-expanded became "${m.interaction.ariaExpandedAfter}".`);
    if (mh.heightShareOfViewport > 15) pen += 4; if (mh.toggle && !mh.toggleHasName) pen += 5;
    break;
  }
  if (!f.found) { F.add(pathOf(home.url), 'No <footer>/contentinfo landmark could be identified.'); pen += 12; }
  else {
    F.add(pathOf(home.url), `FOOTER: ${f.links} links in ${f.columns} columns; social: ${f.social.join(', ') || 'none'}; legal: ${f.legal.join(' | ') || 'NONE (no privacy policy / terms link)'}; contact: phone ${f.phone ? 'yes' : 'no'}, email ${f.email ? 'yes' : 'no'}, address ${f.address ? 'yes' : 'no'}; newsletter ${f.newsletter ? 'yes' : 'no'}; sitemap link ${f.sitemapLink ? 'yes' : 'no'}; copyright year ${f.copyrightYear || 'none'} (current year ${f.currentYear}); link contrast ${f.contrastSample ?? '?'}:1.`);
    F.add(pathOf(home.url), `Footer link labels: ${f.linkTexts.slice(0, 50).join(' | ')}`);
    if (!f.legal.some(t => /privacy/i.test(t))) pen += 8;
    if (f.copyrightYear && +f.copyrightYear < f.currentYear) { F.add(pathOf(home.url), `Copyright year ${f.copyrightYear} is out of date.`); pen += 3; }
    if (!f.phone && !f.email && !f.address) pen += 5;
  }
  // Consistency: the same header and footer on every page, or not?
  const sigs = pages.map(p => ({ url: p.url, h: uniq((C(p).header || {}).linkTexts || []).join('|'), f: ((C(p).footer || {}).links) || 0 }));
  const hVar = uniq(sigs.map(s => s.h)).length, fVar = uniq(sigs.map(s => s.f)).length;
  F.add('', `Across ${pages.length} tested pages: ${hVar} different header link sets and ${fVar} different footer link counts${hVar > 2 ? ' — the header changes from page to page' : ''}.`);
  if (hVar > 2) pen += 4;
  for (const c of competitorsOf(site)) {
    const ch = homeOf(c.probe), hh = C(ch).header || {}, ff = C(ch).footer || {};
    F.add(c.url, `COMPETITOR ${hostOf(c.url)}: header ${hh.h || '?'}px, ${uniq(hh.linkTexts || []).length} items (${uniq(hh.linkTexts || []).slice(0, 10).join(' | ')}), CTA ${(hh.cta || []).join('|') || 'none'}, search ${hh.search ? 'yes' : 'no'}, sticky ${hh.sticky ? 'yes' : 'no'}; footer ${ff.links || 0} links, ${ff.columns || 0} columns, social ${(ff.social || []).length}, legal ${(ff.legal || []).length}, newsletter ${ff.newsletter ? 'yes' : 'no'}.`);
  }
  return { facts: F, score: clamp(100 - pen), scoreNote: 'penalties for missing landmarks, >9 nav items, oversized/sticky header, logo not linking home, no skip link, unnamed mobile toggle, no privacy link, stale copyright, no contact info, inconsistent header',
    tables: [{ name: 'Header/footer per page', columns: ['Page', 'Header links', 'Footer links'], rows: sigs.map(s => [s.url, s.h, s.f]) }],
    shots: { header: (site.brand.shots || {}).header, footer: (site.brand.shots || {}).footer, mobileHeader: (site.brand.shots || {}).mobileHeader } };
}

// ======================================================== 17 RESPONSIVE =====
function responsive(site) {
  const F = new Facts(), R = site.responsive;
  if (!R || !(R.matrix || []).length) {
    F.add('', `The device test did not run${site.responsiveError ? ': ' + site.responsiveError : ''}.`);
    return { facts: F, score: null, scoreNote: 'no device data', tables: [] };
  }
  const dev = Object.fromEntries(R.devices.map(d => [d.id, d]));
  F.add('', `Rendering engine: ${R.engine}. Apple devices use their exact viewport, touch input and Safari user agent, but Safari's WebKit engine itself was not run — WebKit-only rendering bugs are outside this test.${R.fast ? ' Fast mode rendered at 1x pixel density (CSS layout is identical; which srcset image a high-density screen picks is covered by the Image agent).' : ''}`);
  F.add('', `${R.pages.length} pages × ${R.devices.length} devices = ${R.matrix.length} checks: ${R.devices.map(d => d.label).join(', ')}.`);
  const rows = []; let pen = 0, n = 0;
  const byDevice = {};
  for (const c of R.matrix) {
    const d = dev[c.device] || { label: c.device }, k = c.check || {}, pg = pathOf(c.page);
    const issues = [];
    if (c.error) issues.push('page failed to load: ' + c.error);
    if (k.overflowX > 4) issues.push(`sideways scroll: page is ${k.overflowX}px wider than the ${d.w}px screen (widest: ${(k.overflowing || []).slice(0, 2).map(o => `${o.sel} → ${o.right}px`).join(', ')})`);
    if (!k.viewportMeta && d.mobile) issues.push('no viewport meta tag');
    if (k.smallText > 3) issues.push(`${k.smallText} text elements under ${d.touch ? 12 : 11}px (e.g. ${(k.smallSamples || []).slice(0, 2).map(x => `"${x.text}" ${x.px}px`).join(', ')})`);
    if (d.touch && k.failTargets > 0) issues.push(`${k.failTargets} tap targets under 24×24px (WCAG 2.2 minimum), ${k.smallTargets} under 44px (e.g. ${(k.targetSamples || []).slice(0, 2).map(x => `"${x.text || x.sel}" ${x.w}×${x.h}`).join(', ')})`);
    // A dialog/popup counts from 25% of the screen; any other fixed layer only
    // between 25% and 95% (a 100% fixed layer is the page's own full-screen scene).
    const cover = (k.fixed || []).filter(f => f.cover >= 25 && (f.dialog || f.cover < 95));
    if (cover.length) issues.push(`fixed/sticky layer covers ${cover[0].cover}% of the screen (${cover[0].sel})`);
    if (k.imgWide) issues.push(`${k.imgWide} images wider than the screen`);
    if (k.imgDistorted) issues.push(`${k.imgDistorted} images squashed out of their aspect ratio`);
    if (d.w < 700 && k.nav && k.nav.visibleLinks > 8 && !k.nav.toggle) issues.push(`navigation does not collapse: ${k.nav.visibleLinks} header links shown on a ${d.w}px screen`);
    if (d.w < 500 && k.h1px && k.h1px > 44) issues.push(`H1 is ${k.h1px}px on a ${d.w}px phone`);
    n++;
    pen += (k.overflowX > 4 ? 10 : 0) + (k.smallText > 3 ? 3 : 0) + (d.touch && k.failTargets > 0 ? Math.min(4, k.failTargets * 0.5) : 0) + (cover.length ? 4 : 0) + (k.imgWide ? 3 : 0) + (k.imgDistorted ? 2 : 0) + (c.error ? 10 : 0);
    (byDevice[c.device] = byDevice[c.device] || []).push(issues.length);
    rows.push([d.label, d.group, c.page, k.overflowX ?? '', k.smallText ?? '', d.touch ? (k.failTargets ?? '') : 'n/a', (k.fixed || []).map(f => f.cover + '%').join(' '), k.imgWide ?? '', k.imgDistorted ?? '', k.nav ? (k.nav.toggle ? 'menu button' : `${k.nav.visibleLinks} links`) : '', k.pageHeight || '', issues.join('; ') || 'OK', c.shot || '']);
    if (issues.length) F.add(pg, `${d.label} (${d.group}): ${issues.join('; ')}`);
  }
  for (const d of R.devices) {
    const v = byDevice[d.id] || [];
    F.add('', `${d.label}: ${v.filter(x => x === 0).length} of ${v.length} pages clean.`);
  }
  (R.errors || []).forEach(e => F.add('', `Device test error: ${e}`));
  const tapped = (R.full || []).find(f => f.interaction && f.interaction.latencyMs != null);
  if (tapped) F.add(pathOf(tapped.url), `Menu tap on ${tapped.interaction.profile}: ${tapped.interaction.latencyMs} ms to respond (aria-expanded → ${tapped.interaction.ariaExpandedAfter}).`);
  for (const c of competitorsOf(site)) {
    const cr = ((c.probe && c.probe.pages) || [])[0];
    const vp = cr && cr.collect && cr.collect.doc && cr.collect.doc.viewport;
    if (cr) F.add(c.url, `COMPETITOR ${hostOf(c.url)}: viewport meta ${vp ? `"${vp}"` : 'missing'}; horizontal overflow at 1366px desktop: ${cr.collect.doc.horizontalOverflow ? 'yes' : 'no'}. (The device matrix is run for the brand only.)`);
  }
  return { facts: F, score: clamp(100 - pen / Math.max(1, n) * 6), scoreNote: 'average per page×device: −10 sideways scroll, −10 load failure, −4 screen-covering fixed layer, up to −4 undersized tap targets, −3 small text, −3 over-wide images, −2 distorted images',
    tables: [{ name: 'Device matrix', columns: ['Device', 'Class', 'Page', 'Overflow px', 'Small text', 'Tap targets <24px', 'Fixed layers', 'Wide images', 'Distorted images', 'Navigation', 'Page height px', 'Issues', 'Screenshot'], rows }],
    devices: { devices: R.devices, pages: R.pages, cells: R.matrix.map(c => ({ device: c.device, page: c.page, pi: c.pi, shot: c.shot, issues: rows.find(r => r[2] === c.page && r[0] === (dev[c.device] || {}).label)?.[11] || '' })) } };
}

// ============================================ ROBUST-HARNESS EVIDENCE ===
// What the hardened Selenium harness met on the way — pop-ups, consent
// banners, alerts, windows, pages that stopped responding — and the site
// sweep (every page, lightly). Added to the agents it concerns, on top of each
// builder's own facts, so no builder has to know about the harness.
function interruptions(site) {
  const rows = [];
  const add = (where, page, device, e) => rows.push({ where, page, device, ...e });
  for (const p of ((site.brand || {}).pages) || []) {
    (p.popups || []).forEach(e => add('deep test', p.url, 'desktop', e));
    (p.events || []).filter(e => e.type === 'alert' || e.type === 'window').forEach(e => add('deep test', p.url, 'desktop', { type: e.type, text: e.text || e.url || '', action: e.action || 'closed' }));
  }
  for (const p of ((site.brand || {}).mobile) || []) (p.popups || []).forEach(e => add('phone profile', p.url, 'phone', e));
  for (const c of ((site.responsive || {}).matrix) || []) (c.popups || []).forEach(e => add('device test', c.page, c.device, e));
  for (const p of ((site.sweep || {}).pages) || []) {
    (p.popups || []).forEach(e => add('site sweep', p.url, 'desktop', e));
    (p.alerts || []).forEach(t => add('site sweep', p.url, 'desktop', { type: 'alert', text: t, action: 'dismissed' }));
    (p.windows || []).forEach(u => add('site sweep', p.url, 'desktop', { type: 'window', text: u, action: 'closed' }));
  }
  return rows;
}
function freezes(site) {
  const rows = [];
  for (const p of ((site.brand || {}).pages) || []) if (p.froze) rows.push({ where: 'deep test', page: p.url, device: 'desktop', ...p.froze });
  for (const p of ((site.brand || {}).mobile) || []) if (p.froze) rows.push({ where: 'phone profile', page: p.url, device: 'phone', ...p.froze });
  for (const c of ((site.responsive || {}).matrix) || []) if (c.froze && !rows.some(r => r.where === 'device test' && r.page === c.page)) rows.push({ where: 'device test', page: c.page, device: c.device, ...c.froze });
  for (const p of ((site.sweep || {}).pages) || []) if (p.froze) rows.push({ where: 'site sweep', page: p.url, device: 'desktop', ...p.froze });
  return rows;
}
const TYPE_WORD = { consent: 'Consent banner', popup: 'Pop-up', alert: 'Browser alert()', window: 'New window/tab', 'scroll-lock': 'Scroll lock' };
function interruptionFacts(F, site) {
  const rows = interruptions(site);
  if (!rows.length) { F.add('', 'Pop-ups & interruptions: the harness met no cookie banner, pop-up, alert() or new window on the pages it tested.'); return rows; }
  const groups = new Map();
  for (const r of rows) {
    const k = r.type + '|' + (r.vendor || '') + '|' + String(r.text || '').slice(0, 60);
    const g = groups.get(k) || { ...r, pages: new Set(), devices: new Set(), maxCover: 0, actions: new Set(), stages: new Set() };
    g.pages.add(r.page); g.devices.add(r.device); g.maxCover = Math.max(g.maxCover, r.cover || 0); if (r.action) g.actions.add(r.action); if (r.stage) g.stages.add(String(r.stage).split(':')[0]);
    groups.set(k, g);
  }
  for (const g of [...groups.values()].sort((a, b) => b.pages.size - a.pages.size).slice(0, 14)) {
    const where = `${g.pages.size} page${g.pages.size > 1 ? 's' : ''} (${[...g.pages].slice(0, 3).map(pathOf).join(', ')}${g.pages.size > 3 ? ', …' : ''}) on ${[...g.devices].slice(0, 4).join(', ')}`;
    const when = g.stages.size ? `; appears ${[...g.stages].map(s => s === 'load' ? 'on load' : s === 'scroll' ? 'while scrolling' : s === 'device' ? 'on device load' : 'during ' + s).join(' / ')}` : '';
    const acts = [...g.actions].join(' / ');
    let extra = '';
    if (g.type === 'consent') extra = g.rejectOffered === false ? ' — offers NO reject / necessary-only choice (only accept)' : ' — offers a reject / necessary-only choice';
    if (g.type === 'popup') extra = (g.closeOffered === false || /hidden by the tester/.test(acts) ? ' — has NO working close control (the tester had to hide it)' : ' — closable') + (g.hasForm ? '; it asks for contact details' : '');
    F.add([...g.pages][0], `${TYPE_WORD[g.type] || g.type}${g.vendor ? ' (' + g.vendor + ')' : ''}${g.text ? ': "' + String(g.text).slice(0, 110) + '"' : ''} — ${where}${g.maxCover ? `; covers up to ${g.maxCover}% of the screen` : ''}${when}${extra}. Tester: ${acts || 'recorded'}.`);
  }
  return rows;
}
function interruptionTable(rows) {
  return { name: 'Pop-ups & interruptions', columns: ['Found in', 'Page', 'Device', 'Type', 'Vendor', 'Text', 'Covers %', 'Close/reject offered', 'What the tester did', 'When'],
    rows: rows.map(r => [r.where, r.page, r.device, TYPE_WORD[r.type] || r.type, r.vendor || '', String(r.text || '').slice(0, 200), r.cover ?? '', r.type === 'consent' ? (r.rejectOffered ? 'reject offered' : 'NO reject') : r.type === 'popup' ? (r.closeOffered === false ? 'NO close control' : 'close offered') : '', r.action || '', r.stage || '']) };
}
// The harness's raw error, in words a client can read.
function plainFreeze(msg) {
  const m = String(msg || '').replace(/^Message:\s*/, '');
  let x;
  if ((x = m.match(/took ([\d.]+)s to answer a no-op/))) return `answered a do-nothing command only after ${x[1]} s — the main thread was saturated`;
  if ((x = m.match(/took ([\d.]+)s to (?:answer a scroll|report its load state)/))) return `took ${x[1]} s to respond to ${/scroll/.test(m) ? 'a scroll' : 'a status check'}`;
  if ((x = m.match(/used its (\d+)s test budget/))) return `still not usable after its ${x[1]} s test budget — every step answered slowly`;
  if ((x = m.match(/(?:Read timed out\. \(read timeout=|renderer: )([\d.]+)/))) return `gave no answer at all for ${Math.round(Number(x[1]))}+ s`;
  if (/script timeout/i.test(m)) return 'a short script could not run to completion — the page was busy';
  if (/did not finish loading/i.test(m)) return 'did not finish loading and stopped answering';
  return m.slice(0, 140);
}
function freezeFacts(F, site) {
  const rows = freezes(site);
  if (!rows.length) return rows;
  if (((site.brand || {}).env || {}).translated) {
    // The test browser itself ran under emulation (Intel code on Apple Silicon):
    // slowness is the tester's, not the site's. Report it as such, never as a site defect.
    F.add('', `Responsiveness could NOT be measured reliably: the test browser ran under Rosetta emulation, which makes heavy pages 20–100× slower. ${rows.length} page(s) looked unresponsive for that reason — use Google PageSpeed's Total Blocking Time for this site instead.`);
    return [];
  }
  const tbt = u => { const x = ((site.psi && site.psi.brand) || []).find(p => p.url === u && p.strategy === 'mobile'); const v = x && x.lab && x.lab.TBT; return v != null ? ` (Google/Lighthouse Total Blocking Time on this page: ${ms(v)})` : ''; };
  F.add('', `${rows.length} page${rows.length > 1 ? 's' : ''} stopped responding to the browser under test — the main thread was saturated by the page's own JavaScript, so scrolling and clicks got no answer for seconds (the tester then measured the page with its scripts switched off): ${rows.slice(0, 6).map(r => `${pathOf(r.page)} (${r.device}, during ${r.stage || 'load'}, after ${r.afterSeconds ?? '?'}s)`).join('; ')}.`);
  rows.slice(0, 6).forEach(r => F.add(r.page, `Unresponsive during ${r.stage || 'load'} on ${r.device} after ${r.afterSeconds ?? '?'}s — the page ${plainFreeze(r.message)}${tbt(r.page)}.`));
  return rows;
}
const freezeTable = rows => ({ name: 'Pages that stopped responding', columns: ['Found in', 'Page', 'Device', 'While', 'After (s)', 'What happened'], rows: rows.map(r => [r.where, r.page, r.device, r.stage || 'load', r.afterSeconds ?? '', plainFreeze(r.message)]) });

// Real-user (CrUX) numbers that survive a failed lab run.
function fieldNote(x) {
  const f = x.fieldUrl && x.fieldUrl.LCP ? x.fieldUrl : x.fieldOrigin;
  return f && f.LCP ? `; real Chrome users (${f === x.fieldUrl ? 'this page' : 'whole site'}, 75th percentile): LCP ${ms(f.LCP.p75)}${f.CLS ? `, CLS ${f.CLS.p75}` : ''}${f.INP ? `, INP ${ms(f.INP.p75)}` : ''}` : '';
}
function sweepPages(site) { return ((site.sweep || {}).pages) || []; }
// Distinct broken image URLs in the sweep → { why, pages } (one template image
// missing on 40 pages is one defect, not 40).
// Only images with the browser's own reason (brokenImageWhy) count: sweeps
// recorded before that check cannot tell a missing image from a rate limit.
function sweepBrokenImages(site) {
  const m = new Map();
  sweepPages(site).filter(p => p.brokenImageWhy).forEach(p => (p.brokenImages || []).forEach((u, i) => {
    if (!m.has(u)) m.set(u, { why: (p.brokenImageWhy || [])[i] || 'failed to load', pages: [] });
    m.get(u).pages.push(p.url);
  }));
  return m;
}
function sweepFacts(F, site, focus) {
  const sw = site.sweep, pages = sweepPages(site);
  if (!sw) return;
  const deepN = okPages(site.brand).length;
  if (focus === 'architecture') {
    F.add('', `Site sweep (every page, in Chrome${pages.some(p => p.static) ? ' — read with page scripts off, because this site freezes the browser' : ''}): ${pages.length} pages checked in ${sw.seconds}s on top of the ${deepN} deep-tested${sw.discovered ? `; ${sw.discovered} of them were found only by following links in the RENDERED pages (the HTTP crawl did not see them)` : ''}${sw.unvisited ? `; ${sw.unvisited} listed pages were not reached before the time cap` : ''}${sw.partial ? ' (sweep stopped early — partial)' : ''}.`);
    const st = {}; pages.forEach(p => { const k = p.error ? 'error' : p.blocked ? 'blocked' : String(p.status || '?'); st[k] = (st[k] || 0) + 1; });
    F.add('', `Site sweep status codes: ${Object.entries(st).map(([k, v]) => `${k}: ${v}`).join(', ')}.`);
    const slow = pages.filter(p => p.loadSeconds > 8).sort((a, b) => b.loadSeconds - a.loadSeconds);
    if (slow.length) F.add('', `${slow.length} pages took over 8 s to become usable in Chrome: ${slow.slice(0, 6).map(p => `${pathOf(p.url)} (${p.loadSeconds}s)`).join(', ')}.`);
    const noH1 = pages.filter(p => !p.error && p.h1Count === 0), multiH1 = pages.filter(p => p.h1Count > 1);
    if (noH1.length) F.add('', `${noH1.length} swept pages have no <h1>: ${noH1.slice(0, 6).map(p => pathOf(p.url)).join(', ')}.`);
    if (multiH1.length) F.add('', `${multiH1.length} swept pages have more than one <h1>: ${multiH1.slice(0, 5).map(p => `${pathOf(p.url)} (${p.h1Count})`).join(', ')}.`);
    const noDesc = pages.filter(p => !p.error && p.title && !p.metaDescription);
    if (noDesc.length) F.add('', `${noDesc.length} swept pages have no meta description: ${noDesc.slice(0, 6).map(p => pathOf(p.url)).join(', ')}.`);
    const titles = {}; pages.forEach(p => { if (p.title) (titles[p.title] = titles[p.title] || []).push(p.url); });
    Object.entries(titles).filter(([, u]) => u.length > 2).slice(0, 4).forEach(([t, u]) => F.add('', `${u.length} swept pages share the title "${t.slice(0, 70)}".`));
    const noindex = pages.filter(p => /noindex/i.test(p.robotsMeta || ''));
    if (noindex.length) F.add('', `${noindex.length} swept pages are noindex: ${noindex.slice(0, 5).map(p => pathOf(p.url)).join(', ')}.`);
  }
  if (focus === 'links') {
    const broken = pages.filter(p => p.brokenImageWhy && (p.brokenImages || []).length);
    const uniq = sweepBrokenImages(site);
    if (broken.length) F.add('', `Site sweep: ${uniq.size} distinct broken image${uniq.size === 1 ? '' : 's'} across ${broken.length} further pages — ${[...uniq].slice(0, 5).map(([u, x]) => `${u.slice(0, 140)} (${x.why}; on ${x.pages.length} page${x.pages.length === 1 ? '' : 's'}, e.g. ${pathOf(x.pages[0])})`).join('; ')}.`);
    const legacy = pages.filter(p => !p.brokenImageWhy && (p.brokenImages || []).length);
    if (legacy.length) F.add('', `Site sweep: images failed to load on ${legacy.length} further pages, but this sweep predates the rate-limit check, so a missing image cannot be told apart from the site refusing the test — UNVERIFIED, not counted as broken.`);
    const empty = pages.filter(p => p.emptyLinks > 0);
    if (empty.length) F.add('', `Site sweep: ${sum(empty.map(p => p.emptyLinks))} empty / "#" / javascript: links across ${empty.length} pages (dead ends for visitors and crawlers).`);
    const bad = pages.filter(p => typeof p.status === 'number' && p.status >= 400 && ![429, 503].includes(p.status));
    bad.slice(0, 8).forEach(p => F.add(p.url, `Site sweep: page returns HTTP ${p.status}${p.blocked ? ' (bot challenge)' : ''}.`));
    const rl = pages.filter(p => [429, 503].includes(p.status));
    if (rl.length) F.add('', `Site sweep: the site rate-limited ${rl.length} page load${rl.length === 1 ? '' : 's'} (HTTP ${[...new Set(rl.map(p => p.status))].join('/')}) even after a slow retry — ${rl.slice(0, 4).map(p => pathOf(p.url)).join(', ')} — UNVERIFIED, not broken.`);
  }
  if (focus === 'code') {
    const errs = pages.filter(p => p.jsErrors > 0).sort((a, b) => b.jsErrors - a.jsErrors);
    if (errs.length) F.add('', `Site sweep: JavaScript errors in the console on ${errs.length} of ${pages.length} further pages, e.g. ${errs.slice(0, 3).map(p => `${pathOf(p.url)}: ${(p.jsErrorSamples || [])[0] || p.jsErrors + ' errors'}`).join(' | ').slice(0, 600)}.`);
    const mixed = pages.filter(p => (p.mixedContent || []).length);
    if (mixed.length) F.add('', `Site sweep: insecure http:// resources on ${mixed.length} https pages, e.g. ${mixed[0].mixedContent[0]}.`);
    const heavy = pages.filter(p => p.vitals && p.vitals.blockingMs > 600).sort((a, b) => b.vitals.blockingMs - a.vitals.blockingMs);
    if (heavy.length) F.add('', `Site sweep: long main-thread tasks (over 600 ms blocking in Chrome) on ${heavy.length} pages, worst ${heavy.slice(0, 4).map(p => `${pathOf(p.url)} ${ms(p.vitals.blockingMs)}`).join(', ')} — indicative (parallel lab browsers).`);
  }
  if (focus === 'responsive') {
    const wide = pages.filter(p => p.overflowXpx > 8);
    if (wide.length) F.add('', `Site sweep (desktop 1366 px): ${wide.length} pages scroll sideways — ${wide.slice(0, 5).map(p => `${pathOf(p.url)} +${p.overflowXpx}px`).join(', ')}.`);
  }
}
const sweepTable = site => ({ name: 'Site sweep', columns: ['Page', 'Status', 'Usable in (s)', 'Title', 'H1s', 'Meta description', 'Words', 'Broken images', 'Missing alt', 'JS errors', 'Sideways px', 'Pop-ups', 'Stopped responding', 'Internal links'],
  rows: sweepPages(site).map(p => [p.url, p.error ? 'error' : p.blocked ? `${p.status} (challenge)` : p.status ?? '', p.loadSeconds ?? '', p.title || '', p.h1Count ?? '', p.metaDescription ? 'yes' : 'no', p.words ?? '', (p.brokenImages || []).length, p.missingAlt ?? '', p.jsErrors ?? '', p.overflowXpx || 0, (p.popups || []).length, p.froze ? `yes (${p.froze.stage})` : '', p.internalLinkCount ?? '']) });

// ============================================== HUMAN-LIKE TESTING =======
// What the harness found by using the home page as a person does: the
// keyboard, the menus, the calls-to-action, search, forms typed key by key,
// iframes, web components, and the cookies set before/after consent.
function humanFacts(key, site, r) {
  const H = (site.brand || {}).human, F = r.facts;
  const home = ((site.brand || {}).pages || [])[0] || {};
  const note = t => { r.scoreNote = (r.scoreNote ? r.scoreNote + '; ' : '') + t; };
  const pen = (n, why) => { if (n && r.score != null) { r.score = clamp(r.score - n); note(why); } };
  const rows = [];
  if (!H && !home.cookiesBefore) return;
  const page = (H && H.page) || home.url || '';
  const kb = (H && H.keyboard) || {};
  const nav = (H && H.navigation) || {};
  const ctas = ((H && H.ctas) || {}).clicks || [];
  if (['buttons', 'headerfooter', 'clickflow'].includes(key) && kb.reached != null) {
    F.add(page, `Keyboard test (Tab key, ${kb.steps} presses): ${kb.reached} different elements reached${kb.skipLink ? '; the first stop is a skip link' : '; NO skip-to-content link (keyboard users tab through the whole header on every page)'}${kb.trap ? '; ⚠ KEYBOARD TRAP — focus gets stuck and cannot move on' : ''}.`);
    if ((kb.noVisibleFocus || []).length) F.add(page, `Keyboard focus is INVISIBLE on ${kb.noVisibleFocus.length} of the elements tabbed to — nothing changes on screen when they receive focus: ${kb.noVisibleFocus.slice(0, 6).map(o => `${o.tag} "${o.text}"`).join(', ')}.`);
    if ((kb.focusOnHidden || []).length) F.add(page, `Keyboard focus lands on ${kb.focusOnHidden.length} element(s) the visitor cannot see (hidden menus, off-screen or invisible controls): ${kb.focusOnHidden.slice(0, 6).map(o => `${o.tag} "${o.text}"`).join(', ')}.`);
    (kb.order || []).forEach((o, i) => rows.push(['keyboard', `Tab stop ${i + 1}`, `${o.tag} "${o.text}"`, o.visibleFocus ? 'focus visible' : 'NO visible focus', o.hidden ? 'element not visible' : '']));
    if (key === 'buttons') pen(Math.min(10, (kb.noVisibleFocus || []).length), 'keyboard: −1 per element with no visible focus (max 10)');
    if (key === 'headerfooter') { pen(kb.skipLink ? 0 : 4, 'keyboard: −4 for no skip link'); pen(Math.min(8, 2 * (kb.focusOnHidden || []).length), 'keyboard: −2 per focusable hidden element (max 8)'); }
    if (key === 'clickflow') pen(kb.trap ? 15 : 0, 'keyboard: −15 for a keyboard trap');
  }
  if (['headerfooter', 'clickflow'].includes(key) && (nav.hover || nav.clicks)) {
    for (const h of nav.hover || []) F.add(page, `Main menu: hovering ${h.item} reveals ${h.revealed} more links (a hover-only submenu — check it also opens on tap and with the keyboard).`);
    for (const c of nav.clicks || []) {
      F.add(c.landed || page, `Menu link "${c.link}" clicked with the mouse → ${c.result}${c.ms ? ` in ${(c.ms / 1000).toFixed(1)} s` : ''}${c.status ? `, HTTP ${c.status}` : ''}${c.back ? `; Back button: ${c.back}` : ''}.`);
      rows.push(['menu', c.link, c.result, c.ms ? `${(c.ms / 1000).toFixed(1)} s` : '', c.back || '']);
    }
    const backBroken = (nav.clicks || []).filter(c => /did NOT/.test(c.back || '')).length;
    const failed = (nav.clicks || []).filter(c => !/navigated|new tab|submenu|not visible/.test(c.result || '')).length;
    if (key === 'clickflow') { pen(backBroken ? 10 : 0, 'navigation: −10 when Back does not return'); pen(Math.min(12, failed * 4), 'navigation: −4 per menu link that fails when clicked'); }
  }
  if (['buttons', 'clickflow', 'forms'].includes(key) && ctas.length) {
    for (const c of ctas) {
      F.add(c.landed || page, `Call-to-action "${c.cta}" clicked like a visitor → ${c.result}${c.ms ? ` (${(c.ms / 1000).toFixed(1)} s)` : ''}${c.interruptedBy ? ' — a pop-up was in the way first and had to be closed' : ''}.`);
      rows.push(['call-to-action', c.cta, c.result, c.ms ? `${(c.ms / 1000).toFixed(1)} s` : '', c.interruptedBy ? 'a pop-up covered it first' : '']);
    }
    const dead = ctas.filter(c => /^DEAD/.test(c.result || '')).length, covered = ctas.filter(c => /COULD NOT CLICK|^COVERED/.test(c.result || '')).length;
    if (key === 'buttons') pen(Math.min(24, (dead + covered) * 8), 'calls-to-action: −8 per dead or covered CTA (max 24)');
    if (key === 'clickflow') pen(Math.min(16, (dead + covered) * 5), 'calls-to-action: −5 per dead or covered CTA');
  }
  if (key === 'clickflow' && H && H.search) {
    const s = H.search;
    F.add(page, s.found ? `Site search, used like a visitor (typed "${s.query || ''}" + Enter): ${s.result}${s.ms ? ` in ${(s.ms / 1000).toFixed(1)} s` : ''}${s.noResults ? ' — it reported NO results for a word from the site\'s own title' : ''}${s.suggestions ? `; ${s.suggestions} instant suggestions` : ''}.` : 'No site search box was found on the home page.');
  }
  if (key === 'forms' && H && H.unlabeled && (H.unlabeled.fields || []).length) {
    for (const u of H.unlabeled.fields) F.add(page, `Field "${u.field}" has NO programmatic label (screen readers announce nothing)${u.visibleText ? `; the text a sighted visitor reads beside it is "${u.visibleText}" — connect it with <label for>` : ''}${u.placeholder ? `; placeholder only: "${u.placeholder}"` : ''}.`);
    pen(Math.min(12, H.unlabeled.fields.length * 3), 'unlabeled fields: −3 each (max 12)');
  }
  if (['forms', 'code', 'buttons'].includes(key) && H && H.frames) {
    const fr = H.frames;
    for (const f of fr.iframes || []) {
      if (key === 'forms' && f.inputs) F.add(page, `Embedded form in an iframe (${f.src.slice(0, 80)}): ${f.inputs} fields${f.unlabeled ? `, ${f.unlabeled} unlabeled` : ''}${f.title ? '' : '; the iframe has no title attribute (screen readers announce "frame")'}. Tested read-only: third-party forms are not submitted.`);
      if (key === 'code' && !f.title) F.add(page, `iframe without a title: ${f.src.slice(0, 100)}${f.lazy ? '' : ' (and not lazy-loaded)'}.`);
    }
    if (fr.shadowHosts && ['code', 'buttons'].includes(key)) F.add(page, `Web components: ${fr.shadowHosts} element(s) render inside shadow DOM, holding ${fr.shadow.links} links, ${fr.shadow.buttons} buttons and ${fr.shadow.inputs} fields${fr.shadow.unnamed ? ` — ${fr.shadow.unnamed} of them have no accessible name` : ''} (inspected through Selenium's shadow_root).`);
  }
  if (['code', 'clickflow'].includes(key) && home.cookiesBefore) {
    const b = home.cookiesBefore, a = home.cookiesAfter || {};
    F.add(home.url, `Cookies on a first visit, BEFORE any consent choice: ${b.total} (${b.firstParty} first-party, ${b.thirdParty} third-party${b.thirdPartyDomains.length ? ' from ' + b.thirdPartyDomains.slice(0, 5).join(', ') : ''})${b.trackers.length ? `; tracking/analytics cookies already set: ${b.trackers.slice(0, 8).join(', ')}` : ''}.`);
    if (home.consentChoice) F.add(home.url, `After the tester's consent choice (${home.consentChoice}): ${a.total} cookies; tracking cookies present: ${(a.trackers || []).slice(0, 8).join(', ') || 'none'}${/reject/.test(home.consentChoice) && (a.trackers || []).length ? ' — tracking cookies remain AFTER non-essential cookies were rejected' : ''}.`);
    else if (b.trackers.length) F.add(home.url, 'No consent banner was shown, yet tracking cookies were set on the first visit — no way to refuse them (GDPR / India DPDP Act consent requirements).');
    if ((b.insecure || []).length) F.add(home.url, `Cookies without the Secure flag: ${b.insecure.slice(0, 6).join(', ')}.`);
    if (key === 'code') pen(b.trackers.length && !home.consentChoice ? 8 : (/reject/.test(home.consentChoice || '') && (a.trackers || []).length ? 8 : 0), 'privacy: −8 for tracking cookies set without (or despite) consent');
  }
  if (rows.length) r.tables.push({ name: 'Used like a visitor', columns: ['Test', 'Element', 'Result', 'Time', 'Note'], rows });
  const shots = ((H && H.shots) || []).filter(s => (key === 'forms' && /unlabeled/.test(s.caption)) || (['buttons', 'clickflow'].includes(key) && /CTA|menu/.test(s.caption)));
  if (shots.length) r.shots = { ...(r.shots || {}), issues: shots };
}

function extras(key, site, r) {
  if (!r || !r.facts) return r;
  r.tables = r.tables || [];
  const note = t => { r.scoreNote = (r.scoreNote ? r.scoreNote + '; ' : '') + t; };
  const inv = site.inventory || {};
  if (key === 'architecture' && site.profile) {
    const P = site.profile, pl = P.platform || {};
    r.facts.add('', `Platform: ${pl.name || 'unknown'}${pl.framework ? ` (front end: ${pl.framework})` : ''}${pl.jsRendered ? '; pages are rendered by JavaScript, so crawlers that do not run scripts see little' : ''}${pl.server ? `; server: ${pl.server}` : ''}.`);
    r.facts.add('', `Site size: ${P.tier} — ${P.size.toLocaleString()} URLs${P.sizeEstimated ? ' (estimated from the sitemaps read)' : ''} in ${P.templateCount} page templates. Largest templates: ${(P.templates || []).slice(0, 6).map(t => `${t.pattern} (${t.count})`).join(', ')}.`);
    const deep = okPages(site.brand).length, swept = sweepPages(site).length;
    r.facts.add('', `Audit coverage: ${deep} pages tested in depth${P.sampledTemplates ? `, covering ${Math.min(P.sampledTemplates, P.templateCount)} of the ${P.templateCount} templates` : ''}; ${swept} more checked in the site sweep — ${Math.min(100, Math.round(100 * (deep + swept) / Math.max(1, P.size)))}% of all URLs, every template represented. Pages of one template share their code, so a defect found on one is likely on all of them.`);
    r.tables.push({ name: 'Page templates', columns: ['Template (URL shape)', 'URLs', 'Crawled', 'Example'], rows: (P.templates || []).map(t => [t.pattern, t.count, t.crawled, t.example]) });
  }
  if (key === 'architecture') {
    if (inv.robots && inv.robots.blocksStart) r.facts.add(inv.start || '', `robots.txt blocks the home page itself (${inv.robots.blocksStart}) — search engines are told not to crawl it.`);
    const rd = ((inv.pages || []).filter(p => p.status === 'robots-disallowed'));
    if (rd.length) r.facts.add('', `${rd.length} linked pages are disallowed by robots.txt, e.g. ${rd.slice(0, 4).map(p => `${pathOf(p.url)} (${p.rule || 'rule'})`).join(', ')}.`);
    const to = (inv.pages || []).filter(p => p.error === 'timeout');
    if (to.length) r.facts.add('', `${to.length} pages did not answer within 20 s when crawled (server too slow or rate-limiting): ${to.slice(0, 6).map(p => pathOf(p.url)).join(', ')}.`);
    if (inv.apify) r.facts.add('', `Apify cloud crawl: ${inv.apify.pages} pages rendered, ${inv.apify.added} URLs the HTTP crawl had not found.`);
    sweepFacts(r.facts, site, 'architecture');
    if (site.sweep) r.tables.push(sweepTable(site));
  }
  if (key === 'links') {
    sweepFacts(r.facts, site, 'links');
    const extraBroken = sweepBrokenImages(site).size;
    if (extraBroken && r.score != null) { r.score = clamp(r.score - Math.min(15, extraBroken * 2)); note(`−2 per further broken image found by the site sweep (${extraBroken} distinct)`); }
    if (site.sweep) r.tables.push(sweepTable(site));
  }
  if (key === 'code') {
    sweepFacts(r.facts, site, 'code');
    const fr = freezeFacts(r.facts, site);
    if (fr.length) { r.tables.push(freezeTable(fr)); if (r.score != null) { r.score = clamp(r.score - Math.min(20, fr.length * 5)); note(`−5 per page whose JavaScript made it stop responding (${fr.length})`); } }
  }
  if (key === 'speed' || key === 'vitals') {
    const fr = freezeFacts(r.facts, site);
    if (fr.length) r.tables.push(freezeTable(fr));
  }
  if (key === 'clickflow' || key === 'buttons' || key === 'vitals' || key === 'responsive' || key === 'headerfooter' || key === 'forms') {
    const rows = interruptionFacts(r.facts, site);
    if (rows.length) r.tables.push(interruptionTable(rows));
    if (key === 'clickflow' && r.score != null) {
      const trap = rows.filter(x => x.type === 'popup' && (x.closeOffered === false || /hidden by the tester/.test(x.action || ''))).length;
      const lock = rows.filter(x => x.type === 'scroll-lock').length, alerts = rows.filter(x => x.type === 'alert').length;
      const pen = Math.min(25, (trap ? 12 : 0) + (lock ? 6 : 0) + (alerts ? 6 : 0));
      if (pen) { r.score = clamp(r.score - pen); note(`interruptions: −12 for a pop-up with no working close control, −6 for a scroll lock, −6 for alert() dialogs`); }
    }
  }
  if (key === 'responsive') sweepFacts(r.facts, site, 'responsive');
  humanFacts(key, site, r);
  return r;
}
const withExtras = (key, fn) => site => { const r = fn(site); try { extras(key, site, r); } catch (e) { if (r && r.facts) r.facts.add('', `(harness evidence unavailable: ${e.message})`); } return r; };

module.exports = {
  architecture: withExtras('architecture', architecture), code: withExtras('code', code), speed: withExtras('speed', speed), vitals: withExtras('vitals', vitals),
  images, videos, clickflow: withExtras('clickflow', clickflow), buttons: withExtras('buttons', buttons), spell, grammar, links: withExtras('links', links), css, fonts, sections,
  forms: withExtras('forms', forms), headerFooter: withExtras('headerfooter', headerFooter), responsive: withExtras('responsive', responsive),
  helpers: { pathOf, hostOf, kb, ms, okPages, labOf, weight, perfScore, band }
};
