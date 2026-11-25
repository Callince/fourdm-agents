// Google PageSpeed Insights — Google's own measurement of a page.
//
// Two different truths come back in one call, and the report never blurs them:
//   field data  (CrUX) — the 75th percentile of what real Chrome users on real
//               devices experienced over the last 28 days. This is what Google
//               uses for the Core Web Vitals ranking signal. Only exists for
//               pages/origins with enough traffic.
//   lab data    (Lighthouse) — one simulated load on a mid-tier phone. Precise
//               and repeatable, but a simulation.
//
// Works without a key on a small shared quota; a free Google Cloud API key
// (Settings → PageSpeed key) raises it to 25,000 calls a day.
const { getJSON } = require('./net');
const config = require('./config');

const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
// The Lighthouse audits the agents actually use. Keeping this list explicit
// keeps the evidence compact — a raw PSI response is ~1.5 MB.
const AUDITS = [
  'first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index', 'interactive',
  'server-response-time', 'render-blocking-resources', 'unused-css-rules', 'unused-javascript', 'unminified-css', 'unminified-javascript',
  'modern-image-formats', 'uses-optimized-images', 'uses-responsive-images', 'offscreen-images', 'efficient-animated-content',
  'uses-text-compression', 'uses-long-cache-ttl', 'total-byte-weight', 'dom-size', 'mainthread-work-breakdown', 'bootup-time',
  'third-party-summary', 'font-display', 'largest-contentful-paint-element', 'lcp-lazy-loaded', 'prioritize-lcp-image',
  'layout-shift-elements', 'unsized-images', 'non-composited-animations', 'redirects', 'uses-rel-preconnect', 'duplicated-javascript',
  'legacy-javascript', 'critical-request-chains', 'network-rtt', 'viewport', 'image-aspect-ratio', 'image-size-responsive',
  'color-contrast', 'tap-targets', 'font-size', 'link-text', 'crawlable-anchors', 'errors-in-console', 'inspector-issues', 'valid-source-maps',
  'resource-summary', 'network-requests', 'diagnostics', 'long-tasks', 'max-potential-fid', 'first-meaningful-paint'
];
const FIELD = {
  LARGEST_CONTENTFUL_PAINT_MS: 'LCP', INTERACTION_TO_NEXT_PAINT: 'INP', CUMULATIVE_LAYOUT_SHIFT_SCORE: 'CLS',
  FIRST_CONTENTFUL_PAINT_MS: 'FCP', EXPERIMENTAL_TIME_TO_FIRST_BYTE: 'TTFB'
};

function field(block) {
  if (!block || !block.metrics) return null;
  const out = { overall: block.overall_category || '', id: block.id || '' };
  for (const [k, short] of Object.entries(FIELD)) {
    const m = block.metrics[k];
    if (!m) continue;
    out[short] = { p75: short === 'CLS' ? m.percentile / 100 : m.percentile, category: m.category,
      good: Math.round(((m.distributions || [])[0] || {}).proportion * 100) || null };
  }
  return out;
}

function compactAudit(a, id) {
  const d = a.details || {};
  // Load analytics: the resource breakdown by type, and the heaviest requests.
  if (id === 'resource-summary') return { title: a.title, value: a.displayValue || '', items: (d.items || []).map(it => ({ type: it.resourceType, label: it.label, requests: it.requestCount, bytes: it.transferSize })) };
  if (id === 'network-requests') {
    const all = d.items || [];
    return { title: a.title, count: all.length, items: all.slice().sort((x, y) => (y.transferSize || 0) - (x.transferSize || 0)).slice(0, 15)
      .map(it => ({ url: String(it.url).slice(0, 200), type: it.resourceType, bytes: it.transferSize, start: Math.round(it.networkRequestTime ?? it.startTime ?? 0), end: Math.round(it.networkEndTime ?? it.endTime ?? 0), priority: it.priority })) };
  }
  if (id === 'diagnostics') return { title: a.title, items: [(d.items || [])[0] || {}] };
  const items = (d.items || []).slice(0, 8).map(it => {
    const o = {};
    for (const k of ['url', 'wastedBytes', 'wastedMs', 'totalBytes', 'transferSize', 'blockingTime', 'mainThreadTime', 'entity', 'node', 'score', 'cacheLifetimeMs', 'label', 'groupLabel', 'duration']) {
      if (it[k] == null) continue;
      o[k] = k === 'node' ? { snippet: String(it.node.snippet || '').slice(0, 200), selector: it.node.selector, label: it.node.nodeLabel } : k === 'entity' ? (it.entity.text || it.entity) : it[k];
    }
    return o;
  });
  return { title: a.title, score: a.score, value: a.displayValue || '', numeric: a.numericValue ?? null,
    savingsMs: (d.overallSavingsMs ?? a.metricSavings?.LCP) || null, savingsBytes: d.overallSavingsBytes || null, items };
}

// One shape for both sources — Google's PageSpeed Insights API and a local
// Lighthouse run — so every consumer reads the same fields.
function shape(lh, url, strategy, extra = {}) {
  const audits = {};
  for (const id of AUDITS) if (lh.audits && lh.audits[id]) audits[id] = compactAudit(lh.audits[id], id);
  return {
    url, strategy, fetchedAt: lh.fetchTime, lighthouse: lh.lighthouseVersion, source: extra.source || 'PageSpeed Insights',
    scores: Object.fromEntries(CATEGORIES.map(c => [c, lh.categories && lh.categories[c] && lh.categories[c].score != null ? Math.round(lh.categories[c].score * 100) : null])),
    fieldUrl: field(extra.loadingExperience), fieldOrigin: field(extra.originLoadingExperience),
    lab: {
      FCP: audits['first-contentful-paint']?.numeric, LCP: audits['largest-contentful-paint']?.numeric,
      TBT: audits['total-blocking-time']?.numeric, CLS: audits['cumulative-layout-shift']?.numeric,
      SI: audits['speed-index']?.numeric, TTI: audits['interactive']?.numeric, TTFB: audits['server-response-time']?.numeric
    },
    audits
  };
}

async function run(url, strategy = 'mobile') {
  const key = config.get('psi_key');
  const qs = new URLSearchParams({ url, strategy });
  CATEGORIES.forEach(c => qs.append('category', c));
  if (key) qs.set('key', key);
  const r = await getJSON(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`, { timeout: 120000, maxBytes: 20e6 });
  if (r.status !== 200 || !r.json) {
    const msg = (r.json && r.json.error && r.json.error.message) || `HTTP ${r.status}`;
    const e = new Error(/quota|rate/i.test(msg) || r.status === 429
      ? 'PageSpeed Insights quota exhausted — add a free Google API key in Settings (PageSpeed key) to lift the limit' : `PageSpeed Insights: ${msg}`);
    e.status = r.status;
    throw e;
  }
  const j = r.json;
  const lh = j.lighthouseResult || {};
  const out = shape(lh, url, strategy, { loadingExperience: j.loadingExperience, originLoadingExperience: j.originLoadingExperience, source: 'Google PageSpeed Insights' });
  // Google's servers could not load the page (a bot wall answering 403, a
  // timeout): no lab numbers — but the real-user field data is still valid.
  if (out.scores.performance == null) {
    const warn = (lh.runWarnings || []).find(w => /unable to reliably load|status code/i.test(w)) || (lh.runWarnings || [])[0];
    out.labError = String((lh.runtimeError && lh.runtimeError.message) || warn || 'no lab result').replace(/\s+/g, ' ').slice(0, 240);
  }
  return out;
}

module.exports = { run, shape, CATEGORIES };
