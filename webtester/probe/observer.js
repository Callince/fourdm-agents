// Injected before any page script runs (Page.addScriptToEvaluateOnNewDocument),
// so the observers see the page from its first paint. Everything lands on
// window.__wt and is read back by site_probe.py after the page settles.
//
// These are the same PerformanceObserver entry types Google's web-vitals
// library reads. They are LAB numbers from one headless load — the field truth
// (what real users on real devices see) comes from CrUX via PageSpeed Insights,
// and the report always labels which is which.
(() => {
  if (window.__wt) return;
  const W = window.__wt = {
    lcp: null, lcpSize: 0, lcpUrl: '', lcpEl: null, lcpRenderTime: null,
    cls: 0, shifts: [], fcp: null, fp: null,
    longTasks: [], events: [], inp: null
  };

  function describe(el) {
    try {
      if (!el || el.nodeType !== 1) return null;
      let s = el.tagName.toLowerCase();
      if (el.id) s += '#' + el.id;
      const cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
      if (cls.length) s += '.' + cls.join('.');
      const txt = (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      return { sel: s, text: txt, src: el.currentSrc || el.src || '' };
    } catch (e) { return null; }
  }

  const observe = (type, cb, extra) => {
    try { new PerformanceObserver(list => list.getEntries().forEach(cb)).observe(Object.assign({ type, buffered: true }, extra || {})); }
    catch (e) { /* entry type unsupported in this Chrome */ }
  };

  observe('largest-contentful-paint', e => {
    W.lcp = e.startTime; W.lcpSize = e.size; W.lcpUrl = e.url || '';
    W.lcpRenderTime = e.renderTime || null;
    W.lcpEl = describe(e.element);
  });

  // CLS the way Google defines it since 2021: the largest burst ("session
  // window") of shifts — gaps under 1s, window capped at 5s — not the sum of
  // every shift across the page's life.
  let sess = 0, sessStart = 0, last = -Infinity;
  observe('layout-shift', e => {
    if (e.hadRecentInput) return;
    if (e.startTime - last > 1000 || e.startTime - sessStart > 5000) { sess = 0; sessStart = e.startTime; }
    sess += e.value; last = e.startTime;
    if (sess > W.cls) W.cls = sess;
    if (W.shifts.length < 40) {
      W.shifts.push({
        value: +e.value.toFixed(4), t: Math.round(e.startTime),
        sources: (e.sources || []).slice(0, 3).map(s => describe(s.node)).filter(Boolean)
      });
    }
  });

  observe('paint', e => {
    if (e.name === 'first-contentful-paint') W.fcp = e.startTime;
    if (e.name === 'first-paint') W.fp = e.startTime;
  });

  observe('longtask', e => {
    if (W.longTasks.length < 200) W.longTasks.push({ t: Math.round(e.startTime), d: Math.round(e.duration) });
  });

  // Event Timing — the raw material of INP. A headless load has no real user,
  // so this only fills when the probe performs a scripted interaction.
  observe('event', e => {
    if (!e.interactionId) return;
    const d = Math.round(e.duration);
    if (W.events.length < 100) W.events.push({ name: e.name, d, target: describe(e.target) });
    if (W.inp === null || d > W.inp) W.inp = d;
  }, { durationThreshold: 16 });

  // Activity counters for the harness's "has the page settled?" wait: DOM
  // mutations and network requests. The harness proceeds the moment both go
  // quiet, instead of sleeping a fixed time on every page.
  W.mut = 0; W.net = 0;
  const startMO = () => {
    try { new MutationObserver(m => { W.mut += m.length; }).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) { /* no DOM yet */ }
  };
  if (document.documentElement) startMO(); else document.addEventListener('readystatechange', startMO, { once: true });
  // Speculative <link rel=prefetch/preload> fetches (Shopify prefetches its
  // whole checkout in the background) and analytics beacons change nothing on
  // the page, so they do not count as activity.
  observe('resource', e => { if (!/^(link|beacon|other)$/.test(e.initiatorType)) W.net++; });
})();
