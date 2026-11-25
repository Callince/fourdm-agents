// Audit data layer — the same principle as the keyword universe, applied to
// every other thing the audits are asked to verify.
//
// The prompts demand exhaustive, checkable tables: backlinks banded by DA tier,
// toxic domains to disavow, anchor distribution, a meta ledger for EVERY live
// page, an exception list of every image missing alt text or in the wrong
// format, and a schema scorecard per page against competitors. Handing an agent
// summary counts and asking for those tables guarantees either [data needed] or
// invention. So the rows are assembled here, from the connectors, and the agent
// is given data to analyse rather than gaps to fill.
//
// Nothing here calls a model. Every function degrades to an empty block when its
// source is unavailable, and says so.
'use strict';

const hostOf = u => {
  if (!u) return '';
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); }
  catch { return String(u).replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, ''); }
};
const num = v => (v === 0 || v ? Number(v).toLocaleString() : '—');

/* ============================================================================
   BACKLINKS — the DA-tier table the off-page prompt asks for, by name
   ==========================================================================*/
// The prompt asks for backlinks banded 0-20 / 20-40 / 40-60 / 60-80 / 80-90 /
// 90+. That is only answerable from a per-referring-domain list with an
// authority score on each, so the list is pulled and banded here rather than
// left to the agent to estimate.
const BANDS = [[0, 20], [20, 40], [40, 60], [60, 80], [80, 90], [90, 101]];
const bandOf = dr => {
  const d = Number(dr);
  if (!isFinite(d)) return null;
  const b = BANDS.find(([lo, hi]) => d >= lo && d < hi);
  return b ? `${b[0]}-${b[1] === 101 ? '100' : b[1]}` : null;
};

async function backlinkUniverse(project, data, { competitorDomains = [], progress = () => {} }) {
  if (!data.hasDFS() && !data.hasAhrefs()) return null;
  const brandHost = hostOf(project.url);
  const domains = [brandHost, ...competitorDomains].filter(Boolean);
  if (!domains.length) return null;

  const notes = [];
  const safe = async (label, fn) => { try { return await fn(); } catch (e) { notes.push(`${label}: ${e.message.slice(0, 80)}`); return null; } };
  const parts = [];

  // ---- per-domain referring-domain lists, banded --------------------------
  progress(68, 'Building the backlink profile — referring domains by authority…');
  const byDomain = {};
  for (const host of domains) {
    const [ahref, dfs] = await Promise.all([
      data.hasAhrefs() ? safe(`Ahrefs refdomains ${host}`, () => data.ahrefsRefDomains(host, 300)) : null,
      data.hasDFS() ? safe(`DFS refdomains ${host}`, () => data.dfsReferringDomains(host, 300)) : null
    ]);
    const merged = new Map();
    for (const r of (ahref || [])) {
      const d = hostOf(r.domain); if (!d) continue;
      merged.set(d, { domain: d, dr: r.dr, links: r.links, dofollow: r.dofollow, spam: null, src: 'ahrefs' });
    }
    for (const r of (dfs || [])) {
      const d = hostOf(r.domain); if (!d) continue;
      const cur = merged.get(d) || { domain: d, dr: null, links: null, dofollow: null, spam: null, src: 'dfs' };
      // SCALE TRAP: DataForSEO's backlink `rank` runs 0–1000, while Ahrefs DR
      // runs 0–100. Dropping the raw value into the same column produced
      // "authority 366" and silently corrupted the 0–100 band table. It is
      // divided by 10 to sit on a comparable scale, used ONLY where Ahrefs has
      // no DR for that domain, and every row carries its source so the
      // approximation is visible rather than passed off as a DR.
      if (cur.dr == null || cur.dr === '') {
        const rank = Number(r.rank);
        cur.dr = isFinite(rank) ? Math.min(100, Math.round(rank / 10)) : null;
        cur.approx = isFinite(rank);
      }
      if (cur.links == null) cur.links = r.backlinks;
      if (cur.spam == null) cur.spam = r.spamScore;
      cur.src = cur.src === 'ahrefs' ? 'both' : cur.src;
      merged.set(d, cur);
    }
    byDomain[host] = [...merged.values()];
  }

  // Band table across brand + competitors — the head-to-head the prompt wants.
  const bandRows = BANDS.map(([lo, hi]) => {
    const label = `${lo}-${hi === 101 ? '100' : hi}`;
    const cells = domains.map(h => (byDomain[h] || []).filter(r => bandOf(r.dr) === label).length);
    return `  ${label.padEnd(7)} | ${cells.map((c, i) => `${domains[i]}: ${c}`).join(' | ')}`;
  });
  parts.push(
    `REFERRING DOMAINS BY AUTHORITY BAND (sampled from the top referring domains of each site, ranked by authority — this is the DA-tier table, built from the real per-domain list rather than estimated):\n` +
    `  Band    | ${domains.map(h => `${h}${h === brandHost ? ' (BRAND)' : ''}`).join(' | ')}\n` +
    bandRows.join('\n') +
    `\n  Sampled: ${domains.map(h => `${h}=${(byDomain[h] || []).length}`).join(' · ')} referring domains. Authority is Ahrefs DR (0-100) where available; where only DataForSEO held the domain, its 0-1000 rank is divided by 10 to sit on a comparable scale and the value is prefixed "~". Treat a "~" figure as an approximation of DR, not as a DR — they are different proprietary measures.`
  );

  // ---- the brand's own referring domains, listed --------------------------
  const brandRefs = (byDomain[brandHost] || []).sort((a, b) => (Number(b.dr) || 0) - (Number(a.dr) || 0));
  if (brandRefs.length) {
    parts.push(
      `${brandHost} REFERRING DOMAINS (top ${Math.min(brandRefs.length, 120)} by authority) — Domain | Authority | Links | Dofollow | Spam score | Source:\n` +
      brandRefs.slice(0, 120).map(r =>
        `  ${r.domain} | ${r.dr == null ? '—' : `${r.approx ? '~' : ''}${r.dr}`} | ${num(r.links)} | ${r.dofollow ?? '—'} | ${r.spam ?? '—'} | ${r.src}`).join('\n')
    );
    // Toxic candidates — the disavow list the prompt asks for, evidenced.
    const toxic = brandRefs.filter(r => Number(r.spam) >= 30 || (Number(r.dr) <= 5 && Number(r.links) > 20));
    parts.push(toxic.length
      ? `TOXIC / POTENTIALLY TOXIC CANDIDATES (spam score ≥30, or authority ≤5 with an implausible link count — these are CANDIDATES with their evidence, not a decided disavow list; each must be reviewed before disavowing, because disavowing a good domain is irreversible damage):\n` +
        toxic.slice(0, 60).map(r => `  ${r.domain} | authority ${r.dr == null ? '—' : `${r.approx ? '~' : ''}${r.dr}`} | ${num(r.links)} links | spam ${r.spam ?? '—'}`).join('\n')
      : 'TOXIC CANDIDATES: none of the sampled referring domains met the toxicity thresholds (spam ≥30, or authority ≤5 with an implausible link count).');
  }

  // ---- the link gap — domains linking to competitors but not the brand ----
  if (brandHost && competitorDomains.length) {
    const brandSet = new Set(brandRefs.map(r => r.domain));
    const gap = [];
    for (const comp of competitorDomains) {
      for (const r of (byDomain[comp] || [])) {
        if (!brandSet.has(r.domain)) gap.push({ ...r, linksTo: comp });
      }
    }
    gap.sort((a, b) => (Number(b.dr) || 0) - (Number(a.dr) || 0));
    if (gap.length) {
      parts.push(
        `LINK GAP — domains linking to a competitor but NOT to ${brandHost} (top ${Math.min(gap.length, 120)} by authority). This is the outreach target list, evidenced rather than imagined:\n` +
        gap.slice(0, 120).map(r => `  ${r.domain} | authority ${r.dr == null ? '—' : `${r.approx ? '~' : ''}${r.dr}`} | links to ${r.linksTo} | spam ${r.spam ?? '—'}`).join('\n')
      );
    }
  }

  // ---- anchors ------------------------------------------------------------
  if (data.hasDFS() && brandHost) {
    progress(71, 'Reading anchor-text distribution…');
    const anchors = await safe('DFS anchors', () => data.dfsAnchors(brandHost, 60));
    if (anchors && anchors.length) {
      parts.push(
        `ANCHOR TEXT DISTRIBUTION for ${brandHost} (top ${anchors.length}) — Anchor | Backlinks | Referring domains. Use this to judge over-optimisation and brand/exact/generic mix:\n` +
        anchors.map(a => `  "${a.anchor}" | ${num(a.backlinks)} | ${num(a.refDomains)}`).join('\n')
      );
    }
  }

  // ---- spam score per domain ---------------------------------------------
  if (data.hasDFS()) {
    const spam = await safe('DFS bulk_spam_score', () => data.dfsBulkSpamScore(domains));
    if (spam && spam.length) {
      parts.push(`DOMAIN-LEVEL SPAM SCORE (DataForSEO, 0-100 — higher is worse):\n` +
        spam.map(s => `  ${s.target}: ${s.spamScore}`).join('\n'));
    }
  }

  if (notes.length) parts.push(`Backlink sources that failed: ${notes.join(' · ')}`);
  return { text: parts.join('\n\n'), domains: domains.length,
    sources: [`Backlink universe: ${domains.length} domains, ${brandRefs.length} brand referring domains banded by authority`] };
}

/* ============================================================================
   ON-PAGE: meta ledger, heading map, image/alt exceptions, schema scorecard
   ==========================================================================*/
// All four come from one thing — the raw HTML Apify already fetches. Rather
// than counting images and headings, every element is extracted so the audits
// can be page-by-page and exception lists can name the actual asset.

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return m ? m[1] : null;
};
const textOf = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// Everything one page's HTML can tell us about its on-page state.
function parsePage(url, html) {
  const h = String(html || '');
  const head = (h.match(/<head[\s\S]*?<\/head>/i) || [''])[0];

  const title = textOf((head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1]);
  const metaTag = name => {
    const re = new RegExp(`<meta[^>]+(?:name|property)\\s*=\\s*["']${name}["'][^>]*>`, 'i');
    const m = head.match(re);
    return m ? attr(m[0], 'content') : null;
  };
  const description = metaTag('description') || '';
  const canonical = (() => { const m = head.match(/<link[^>]+rel\s*=\s*["']canonical["'][^>]*>/i); return m ? attr(m[0], 'href') : null; })();
  const robots = metaTag('robots');

  const htags = {};
  for (let lvl = 1; lvl <= 4; lvl++) {
    htags[`h${lvl}`] = [...h.matchAll(new RegExp(`<h${lvl}[^>]*>([\\s\\S]*?)</h${lvl}>`, 'gi'))]
      .map(m => textOf(m[1])).filter(Boolean).slice(0, 12);
  }

  // Every image, with the attributes the audits ask about by name.
  const images = [...h.matchAll(/<img\b[^>]*>/gi)].map(m => {
    const tag = m[0];
    const src = attr(tag, 'src') || attr(tag, 'data-src') || '';
    const alt = attr(tag, 'alt');
    const ext = (src.match(/\.(webp|avif|jpe?g|png|gif|svg)(?:\?|$)/i) || [, ''])[1].toLowerCase();
    return {
      src: src.slice(0, 180),
      alt: alt === null ? null : alt.trim(),
      hasAlt: alt !== null && alt.trim().length > 0,
      format: ext || 'unknown',
      nextGen: ext === 'webp' || ext === 'avif' || ext === 'svg',
      lazy: /loading\s*=\s*["']lazy["']/i.test(tag),
      sized: /\bwidth\s*=/i.test(tag) && /\bheight\s*=/i.test(tag)
    };
  });

  const jsonLd = [...h.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
    .map(m => {
      const body = m[1].trim();
      try {
        const j = JSON.parse(body);
        const collect = o => Array.isArray(o) ? o.flatMap(collect)
          : (o && typeof o === 'object' ? [].concat(o['@type'] || [], ...(o['@graph'] ? [collect(o['@graph'])] : [])) : []);
        return { types: [...new Set(collect(j).flat().filter(Boolean))], valid: true };
      } catch { return { types: [], valid: false }; }
    });

  const wordCount = textOf(h.replace(/<(script|style|nav|footer|header)[\s\S]*?<\/\1>/gi, '')).split(' ').length;
  const internal = [...h.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
  const host = hostOf(url);
  const internalLinks = internal.filter(a => a.startsWith('/') || (host && a.includes(host))).length;

  return {
    url, title, titleLen: title.length, description, descLen: description.length,
    canonical, robots, htags, images, jsonLd, wordCount,
    internalLinks, externalLinks: internal.length - internalLinks
  };
}

function onPageInventory(pages, label) {
  if (!pages || !pages.length) return null;
  const parsed = pages.map(p => parsePage(p.url, p.html)).filter(p => p.url);
  if (!parsed.length) return null;
  const parts = [];

  // ---- meta ledger --------------------------------------------------------
  parts.push(
    `META LEDGER — ${label} (${parsed.length} pages, read from the live HTML). URL | Title | Title len | Meta description | Desc len | H1 | Canonical | Robots:\n` +
    parsed.map(p =>
      `  ${p.url} | ${p.title || '(MISSING)'} | ${p.titleLen} | ${p.description || '(MISSING)'} | ${p.descLen} | ${(p.htags.h1[0] || '(MISSING)')} | ${p.canonical || '(none)'} | ${p.robots || '(default)'}`
    ).join('\n')
  );

  // Duplicates and length breaches, which the prompts ask to be flagged.
  const byTitle = {}, byDesc = {};
  for (const p of parsed) {
    if (p.title) (byTitle[p.title] ||= []).push(p.url);
    if (p.description) (byDesc[p.description] ||= []).push(p.url);
  }
  const dupT = Object.entries(byTitle).filter(([, u]) => u.length > 1);
  const dupD = Object.entries(byDesc).filter(([, u]) => u.length > 1);
  const issues = [
    ...parsed.filter(p => !p.title).map(p => `MISSING TITLE: ${p.url}`),
    ...parsed.filter(p => !p.description).map(p => `MISSING DESCRIPTION: ${p.url}`),
    ...parsed.filter(p => p.titleLen > 60).map(p => `TITLE TOO LONG (${p.titleLen} chars, truncates in SERP): ${p.url}`),
    ...parsed.filter(p => p.title && p.titleLen < 30).map(p => `TITLE TOO SHORT (${p.titleLen}): ${p.url}`),
    ...parsed.filter(p => p.descLen > 160).map(p => `DESCRIPTION TOO LONG (${p.descLen}): ${p.url}`),
    ...parsed.filter(p => p.description && p.descLen < 70).map(p => `DESCRIPTION TOO SHORT (${p.descLen}): ${p.url}`),
    ...parsed.filter(p => p.htags.h1.length === 0).map(p => `NO H1: ${p.url}`),
    ...parsed.filter(p => p.htags.h1.length > 1).map(p => `MULTIPLE H1 (${p.htags.h1.length}): ${p.url}`),
    ...dupT.map(([t, u]) => `DUPLICATE TITLE across ${u.length} pages ("${t.slice(0, 70)}"): ${u.join(', ')}`),
    ...dupD.map(([, u]) => `DUPLICATE DESCRIPTION across ${u.length} pages: ${u.join(', ')}`)
  ];
  parts.push(issues.length
    ? `META DEFECTS FOUND (${issues.length}) — each is a measured fact from the HTML above, not an inference:\n${issues.slice(0, 80).map(i => `  ${i}`).join('\n')}`
    : 'META DEFECTS: none found on the crawled pages.');

  // ---- heading map --------------------------------------------------------
  parts.push(
    `HEADING MAP — ${label}. URL | H1 | H2s | H3s:\n` +
    parsed.map(p => `  ${p.url}\n     H1: ${p.htags.h1.join(' ⁄ ') || '(none)'}\n     H2: ${p.htags.h2.join(' ⁄ ') || '(none)'}\n     H3: ${p.htags.h3.slice(0, 8).join(' ⁄ ') || '(none)'}`).join('\n')
  );

  // ---- image / alt exception list ----------------------------------------
  const allImgs = parsed.flatMap(p => p.images.map(i => ({ ...i, page: p.url })));
  const noAlt = allImgs.filter(i => !i.hasAlt);
  const legacy = allImgs.filter(i => !i.nextGen && i.format !== 'unknown');
  const noLazy = allImgs.filter(i => !i.lazy);
  const noSize = allImgs.filter(i => !i.sized);
  parts.push(
    `IMAGE & ALT-TEXT AUDIT — ${label}: ${allImgs.length} images across ${parsed.length} pages · ${noAlt.length} missing alt text · ${legacy.length} not in a next-gen format · ${noLazy.length} without lazy-loading · ${noSize.length} without explicit width/height (a CLS risk).\n\n` +
    (noAlt.length
      ? `EXCEPTION LIST — IMAGES MISSING ALT TEXT (write alt text for each of these):\n${noAlt.slice(0, 80).map(i => `  ${i.page} → ${i.src}`).join('\n')}${noAlt.length > 80 ? `\n  …and ${noAlt.length - 80} more` : ''}`
      : 'Every crawled image carries alt text.') +
    (legacy.length
      ? `\n\nEXCEPTION LIST — IMAGES NOT IN .webp/.avif (convert these):\n${legacy.slice(0, 60).map(i => `  ${i.page} → ${i.src} (${i.format})`).join('\n')}${legacy.length > 60 ? `\n  …and ${legacy.length - 60} more` : ''}`
      : '')
  );

  // ---- schema scorecard ---------------------------------------------------
  const schemaRows = parsed.map(p => {
    const types = [...new Set(p.jsonLd.flatMap(s => s.types))];
    const invalid = p.jsonLd.filter(s => !s.valid).length;
    return `  ${p.url} | ${types.join(', ') || '(NONE)'} | ${p.jsonLd.length} block(s)${invalid ? ` | ${invalid} INVALID JSON` : ''}`;
  });
  const allTypes = [...new Set(parsed.flatMap(p => p.jsonLd.flatMap(s => s.types)))];
  parts.push(
    `SCHEMA (JSON-LD) — ${label}. URL | @types present | Blocks:\n${schemaRows.join('\n')}\n` +
    `  Distinct types across the site: ${allTypes.join(', ') || 'NONE — the site carries no structured data'}.\n` +
    `  Pages with no structured data at all: ${parsed.filter(p => !p.jsonLd.length).length} of ${parsed.length}.`
  );

  // ---- content depth ------------------------------------------------------
  parts.push(
    `CONTENT DEPTH & INTERNAL LINKING — ${label}. URL | Words | Internal links | External links:\n` +
    parsed.map(p => `  ${p.url} | ${p.wordCount} | ${p.internalLinks} | ${p.externalLinks}`).join('\n')
  );

  return { text: parts.join('\n\n'), pages: parsed.length, images: allImgs.length, noAlt: noAlt.length };
}

module.exports = { backlinkUniverse, onPageInventory, parsePage, bandOf };
