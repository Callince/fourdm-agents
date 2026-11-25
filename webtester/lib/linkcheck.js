// Broken-link audit — every hyperlink the harness saw, checked for real.
//
// HEAD first (cheap), GET when a server refuses HEAD (many do, with 403/405),
// redirects followed by hand so the chain length is known, a per-host ceiling so
// one slow CDN cannot hog the pool, and a verdict per link that separates
// "broken" from "blocked a robot" — LinkedIn answers every bot with 999 and
// Cloudflare with 403, and calling those broken would bury the real 404s under
// noise nobody can fix.
const { request } = require('./net');
const cancel = require('./cancel');

const BOT_WALL = /linkedin\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|tiktok\.com|amazon\.|flipkart\.com|quora\.com/i;

async function checkOne(url) {
  const t = Date.now();
  const chain = [];
  let cur = url, method = 'HEAD';
  for (let hop = 0; hop < 8; hop++) {
    let r;
    try {
      r = await request(cur, { method, redirect: 'manual', timeout: 15000, as: 'none' });
    } catch (e) {
      if (e.cancelled || (cancel.isCancelled())) throw e;
      if (method === 'HEAD') { method = 'GET'; hop--; continue; }
      const code = (e.cause && e.cause.code) || (e.name === 'TimeoutError' ? 'TIMEOUT' : e.message);
      return { url, status: 0, error: code, chain, ms: Date.now() - t };
    }
    // Servers that dislike HEAD answer 403/405/501 (or 404!) to it and 200 to GET.
    if (method === 'HEAD' && [400, 403, 404, 405, 406, 429, 500, 501, 503].includes(r.status)) { method = 'GET'; hop--; continue; }
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      const next = new URL(r.headers.location, cur).toString();
      chain.push({ from: cur, status: r.status, to: next });
      cur = next;
      continue;
    }
    return { url, status: r.status, finalUrl: cur, chain, ms: Date.now() - t, type: (r.headers['content-type'] || '').split(';')[0], ...(r.status === 429 && r.headers['retry-after'] ? { retryAfter: Number(r.headers['retry-after']) || null } : {}), ...(r.tlsWarning ? { error: `incomplete certificate chain (${r.tlsWarning})` } : {}) };
  }
  return { url, status: 0, error: 'redirect loop (8+ hops)', chain, ms: Date.now() - t };
}

function verdict(r) {
  if (r.status >= 200 && r.status < 300) return r.chain.length > 1 ? 'redirect-chain' : r.chain.length === 1 ? 'redirected' : 'ok';
  // Social networks and marketplaces answer anonymous robots with 999, 403 —
  // and LinkedIn even with 404 for pages that exist. Those need a human check,
  // not a "broken" flag.
  if (r.status === 999 || (r.status >= 400 && r.status < 500 && BOT_WALL.test(r.url))) return 'bot-blocked';
  if (r.status === 429) return 'rate-limited';
  if (r.status === 401) return 'auth-required';
  if (r.status === 403) return 'forbidden';
  if (r.status >= 400 && r.status < 500) return 'broken';
  if (r.status >= 500) return 'server-error';
  if (r.error) return /TIMEOUT/i.test(r.error) ? 'timeout' : /CERT|SSL|TLS/i.test(r.error) ? 'tls-error' : /ENOTFOUND|EAI_AGAIN/.test(r.error) ? 'dns-failure' : 'unreachable';
  return 'unknown';
}

/* links: [{ href, pages:[url], texts:[..], regions:[..], internal }]
   Checks unique targets only; every source page is kept for the report. */
async function checkAll(links, { limit = 1500, onProgress = () => {} } = {}) {
  const list = links.slice(0, limit);
  const perHost = new Map();
  const results = new Array(list.length);
  let next = 0, done = 0;
  const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
  const worker = async () => {
    for (;;) {
      cancel.throwIfCancelled('the link check');
      const i = next++;
      if (i >= list.length) return;
      const l = list[i], h = hostOf(l.href);
      while ((perHost.get(h) || 0) >= 3) await new Promise(r => setTimeout(r, 60));
      perHost.set(h, (perHost.get(h) || 0) + 1);
      try {
        const r = await checkOne(l.href);
        results[i] = { ...l, ...r, verdict: verdict(r) };
      } catch (e) {
        if (e.cancelled) throw e;
        results[i] = { ...l, status: 0, error: e.message, verdict: 'unreachable' };
      } finally { perHost.set(h, perHost.get(h) - 1); }
      if (++done % 25 === 0) onProgress(done, list.length);
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));

  // Pass 2 — links a server rate-limited (HTTP 429) are retried slowly: one
  // request at a time per host, after the pause the server asked for, so they
  // end up verified instead of unknown. Bounded to two minutes; whatever is
  // still rate-limited is reported as unverified, never as broken.
  const limited = results.map((r, i) => (r && r.verdict === 'rate-limited' ? i : -1)).filter(i => i >= 0);
  let retried = 0;
  if (limited.length) {
    const byHost = new Map();
    for (const i of limited) { const h = hostOf(list[i].href); byHost.set(h, [...(byHost.get(h) || []), i]); }
    const until = Date.now() + 120000;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    await Promise.all([...byHost.values()].map(async idxs => {
      let wait = Math.min(30000, Math.max(5000, ...idxs.map(i => (results[i].retryAfter || 0) * 1000)));
      await sleep(Math.min(wait, Math.max(0, until - Date.now())));
      for (const i of idxs) {
        if (Date.now() > until) break;
        cancel.throwIfCancelled('the link check');
        const r = await checkOne(list[i].href).catch(e => { if (e.cancelled) throw e; return null; });
        if (!r) continue;
        retried++;
        results[i] = { ...list[i], ...r, verdict: verdict(r), retried: true };
        if (r.status === 429) { wait = Math.min(30000, wait * 2); await sleep(Math.min(wait, Math.max(0, until - Date.now()))); }
        else await sleep(1500);
      }
    }));
  }
  const stillLimited = results.filter(r => r && r.verdict === 'rate-limited').length;
  return { checked: results.filter(Boolean), skipped: Math.max(0, links.length - limit), rateLimited: { first: limited.length, retried, unverified: stillLimited } };
}

/* Everything that is a link but cannot be checked over HTTP still gets audited:
   empty hrefs, "#", javascript:, malformed tel:/mailto:, http links on an https
   page (mixed content), target=_blank without rel=noopener, and same-page
   #anchors whose target id does not exist. */
function staticChecks(pages) {
  const issues = [];
  for (const p of pages) {
    const c = p.collect || {};
    const anchors = new Set(c.anchors || []);
    const https = /^https:/.test(p.finalUrl || p.url);
    for (const l of c.links || []) {
      const raw = (l.raw || '').trim();
      const add = (kind, detail) => issues.push({ page: p.url, kind, href: raw || l.href, text: l.text, region: l.region, detail, sel: l.sel });
      if (!raw || raw === '#') { if (l.visible) add('empty-or-hash-href', 'Link goes nowhere (href is empty or "#") — a click does nothing unless JavaScript handles it'); continue; }
      if (/^javascript:/i.test(raw)) { add('javascript-href', 'javascript: URL — not crawlable, breaks middle-click/new-tab, no destination for assistive tech'); continue; }
      if (/^tel:/i.test(raw) && !/^tel:\+?[\d\s().-]{6,}$/i.test(raw)) add('malformed-tel', 'tel: link is not a dialable number');
      if (/^mailto:/i.test(raw) && !/^mailto:[^@\s]+@[^@\s]+\.[a-z]{2,}/i.test(raw)) add('malformed-mailto', 'mailto: address is not a valid email');
      if (https && /^http:\/\//i.test(l.href) && l.internal) add('insecure-internal-link', 'Internal link uses http:// on an https site — costs a redirect and can trigger mixed-content warnings');
      if (l.target === '_blank' && !/noopener|noreferrer/i.test(l.rel) && !l.internal) add('blank-without-noopener', 'Opens a new tab without rel="noopener" — the new page can control this tab (reverse tabnabbing)');
      if (l.visible && !l.text) add('no-accessible-name', 'Link has no text or aria-label — screen readers announce only "link"');
      if (/^#./.test(raw) && !anchors.has(decodeURIComponent(raw.slice(1)))) add('missing-anchor', `Same-page anchor ${raw} — no element with that id exists on the page`);
      if (/click here|read more|learn more|here$/i.test(l.text || '') && (l.text || '').length < 14) add('vague-link-text', `"${l.text}" — link text does not say where it goes (hurts accessibility and SEO)`);
    }
  }
  return issues;
}

// Collapse all links from all pages to unique targets, remembering every source.
function uniqueTargets(pages) {
  const map = new Map();
  for (const p of pages) {
    for (const l of (p.collect && p.collect.links) || []) {
      if (!/^https?:/i.test(l.href || '')) continue;
      const key = l.href.split('#')[0];
      let e = map.get(key);
      if (!e) { e = { href: key, internal: l.internal, pages: new Set(), texts: new Set(), regions: new Set(), cta: false }; map.set(key, e); }
      e.pages.add(p.url); if (l.text) e.texts.add(l.text); e.regions.add(l.region); if (l.cta) e.cta = true;
    }
    // Images that failed to load in the browser are requested directly too, so a
    // "broken image" is only reported when the server really fails to serve it.
    for (const im of ((p.collect && p.collect.images && p.collect.images.imgs) || []).filter(i => i.broken)) {
      const src = String(im.currentSrc || im.src || '');
      if (!/^https?:/i.test(src)) continue;
      let e = map.get(src);
      if (!e) { let internal = false; try { internal = new URL(src).hostname.replace(/^www\./, '') === new URL(p.url).hostname.replace(/^www\./, ''); } catch { /* keep */ } e = { href: src, internal, pages: new Set(), texts: new Set(['(image)']), regions: new Set(['image']), cta: false, image: true }; map.set(src, e); }
      e.pages.add(p.url);
    }
  }
  // Internal and CTA targets first — if the cap is hit, what gets dropped is the
  // long tail of external links, not the site's own pages.
  return [...map.values()].map(e => ({ ...e, pages: [...e.pages], texts: [...e.texts].slice(0, 4), regions: [...e.regions] }))
    .sort((a, b) => (b.cta - a.cta) || (b.internal - a.internal) || (b.pages.length - a.pages.length));
}

module.exports = { checkAll, checkOne, staticChecks, uniqueTargets, verdict };
