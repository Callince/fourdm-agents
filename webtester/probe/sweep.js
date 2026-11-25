/* WebTester+ site sweep — the light per-page check run on EVERY page of the
   site (the deep collector, collect.js, runs on the sample). Cheap enough for
   hundreds of pages; returns only facts that matter site-wide. */
(() => {
  const q = s => Array.from(document.querySelectorAll(s));
  const host = location.hostname.replace(/^www\./, '');
  const internal = new Set(); let external = 0, empty = 0;
  for (const a of q('a[href]')) {
    const raw = (a.getAttribute('href') || '').trim();
    if (!raw || raw === '#' || /^javascript:/i.test(raw)) { empty++; continue; }
    let u; try { u = new URL(raw, location.href); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (u.hostname.replace(/^www\./, '') === host) { u.hash = ''; internal.add(u.href); } else external++;
  }
  const imgs = q('img');
  const src = i => i.currentSrc || i.getAttribute('src') || '';
  const W = window.__wt || {};
  const meta = n => (document.querySelector(`meta[name="${n}"]`) || {}).content || '';
  const text = (document.body && document.body.innerText) || '';
  return {
    title: document.title.slice(0, 200), lang: document.documentElement.lang || '',
    h1: q('h1').map(h => (h.innerText || '').trim().slice(0, 120)).filter(Boolean).slice(0, 3), h1Count: q('h1').length,
    metaDescription: meta('description').slice(0, 300), robotsMeta: meta('robots'),
    canonical: (document.querySelector('link[rel="canonical"]') || {}).href || '',
    words: text.split(/\s+/).filter(Boolean).length,
    images: imgs.length,
    brokenImages: imgs.filter(i => i.complete && i.naturalWidth === 0 && src(i) && !/^data:/.test(src(i))).map(i => src(i).slice(0, 200)).slice(0, 10),
    missingAlt: imgs.filter(i => !i.hasAttribute('alt')).length,
    overflowXpx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    internalLinks: Array.from(internal).slice(0, 500), externalLinks: external, emptyLinks: empty,
    forms: q('form').length, buttons: q('button, [role="button"], input[type="submit"]').length,
    iframes: q('iframe').map(f => (f.getAttribute('src') || f.getAttribute('data-src') || '').slice(0, 140)).slice(0, 6),
    mixedContent: location.protocol === 'https:' ? q('img[src^="http:"], script[src^="http:"], link[rel="stylesheet"][href^="http:"], iframe[src^="http:"], video[src^="http:"]').map(e => (e.getAttribute('src') || e.getAttribute('href')).slice(0, 160)).slice(0, 6) : [],
    vitals: { lcp: W.lcp != null ? Math.round(W.lcp) : null, cls: W.cls != null ? Math.round(W.cls * 1000) / 1000 : null, fcp: W.fcp != null ? Math.round(W.fcp) : null,
              longTasks: (W.longTasks || []).length, blockingMs: (W.longTasks || []).reduce((s, t) => s + Math.max(0, t.d - 50), 0) }
  };
})();
