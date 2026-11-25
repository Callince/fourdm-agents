/* The quality gate, run inside the page.
 *
 * Returns the things that are wrong with a built page, measured in a real
 * browser at a real width — not inferred from the markup. Everything here is
 * either a standard with a number behind it (WCAG 2.2 contrast and target
 * size, the readable measure) or a rule a reviewer would raise in a pull
 * request (a heading level skipped, an image with no dimensions, a control
 * with no accessible name).
 *
 * It never changes the page itself. Where a problem has a concrete remedy, the
 * issue carries it as data — `fixes: [{ sel, xpath, tag, css, attr }]`, aimed
 * at the exact element — and lib/repair.js applies those remedies to the built
 * files, in the open, and records every one in the final specification. The
 * page is then audited again, so a remedy is only ever reported as applied
 * once the browser has confirmed it.
 */
(() => {
  const issues = [];
  const add = (level, rule, detail, where, fixes) => {
    const issue = { level, rule, detail, where: String(where || '').slice(0, 120) };
    if (fixes && fixes.length) issue.fixes = fixes.filter(Boolean).slice(0, 40);
    issues.push(issue);
    return issue;
  };
  /* Where an element is, two ways: a CSS path scoped to this page (for a
     stylesheet remedy) and an XPath (for a markup remedy). Both count only
     element siblings of the same tag, which is what :nth-of-type and XPath
     indices both mean. */
  const nth = n => { let i = 1, sib = n; while ((sib = sib.previousElementSibling)) if (sib.tagName === n.tagName) i++; return i; };
  const pageClass = [...document.body.classList].find(c => /^page-/.test(c));
  const selOf = el => {
    if (el === document.body) return `body${pageClass ? '.' + pageClass : ''}`;
    const parts = [];
    for (let n = el; n && n !== document.body && n.nodeType === 1; n = n.parentElement) parts.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${nth(n)})`);
    return `body${pageClass ? '.' + pageClass : ''} > ${parts.join(' > ')}`;
  };
  const xpathOf = el => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) parts.unshift(`${n.tagName.toLowerCase()}[${nth(n)}]`);
    return '/' + parts.join('/');
  };
  const fixCss = (el, css) => ({ sel: selOf(el), tag: el.tagName.toLowerCase(), css });
  const fixAttr = (el, attr) => ({ xpath: xpathOf(el), tag: el.tagName.toLowerCase(), attr });
  const headingOf = el => { const s = el.closest('section, header, footer, main'); const h = s && s.querySelector('h1, h2, h3');
    return h ? (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) : ''; };
  const name = el => {
    const id = el.id ? `#${el.id}` : '';
    const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const text = el => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);

  // ---- layout -----------------------------------------------------------
  const doc = document.documentElement;
  const overflow = doc.scrollWidth - doc.clientWidth;
  if (overflow > 1) {
    const found = [...document.querySelectorAll('body *')]
      .map(el => { const r = el.getBoundingClientRect(); return { el, past: Math.round(r.right - doc.clientWidth), w: Math.round(r.width) }; })
      .filter(x => x.w > 0 && x.past > 0)
      .sort((a, b) => b.past - a.past)
      .filter((x, i, all) => !all.slice(0, i).some(y => y.el.contains(x.el) && y.past >= x.past))
      .slice(0, 6);
    const culprits = found.slice(0, 3).map(x => `${name(x.el)} +${x.past}px (${x.w}px wide)`);
    // Each culprit, and its parent row, is allowed to shrink to the viewport.
    const fixes = [];
    for (const x of found) {
      fixes.push(fixCss(x.el, { 'max-width': '100%', 'min-width': '0', 'overflow-wrap': 'anywhere' }));
      const parent = x.el.parentElement;
      if (parent && parent !== document.body) {
        const d = getComputedStyle(parent).display;
        if (/flex|grid/.test(d)) fixes.push(fixCss(parent, { 'min-width': '0', 'max-width': '100%', 'flex-wrap': d.includes('flex') ? 'wrap' : null }));
      }
    }
    add('error', 'horizontal-overflow', `the page is ${overflow}px wider than the viewport`,
      culprits.length ? culprits.join('; ') : 'no single element — check a width:100vw or a min-width on a grid track',
      fixes.length ? fixes : [fixCss(document.body, { 'overflow-x': 'clip' })]);
  }

  // ---- contrast ---------------------------------------------------------
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const parse = s => { const m = /rgba?\(([^)]+)\)/.exec(s); if (!m) return null;
    const p = m[1].split(',').map(x => parseFloat(x)); return p.length >= 3 ? p : null; };
  const over = (fg, bg) => { const a = fg[3] == null ? 1 : fg[3];
    return [0, 1, 2].map(i => Math.round(fg[i] * a + bg[i] * (1 - a))); };
  function backdrop(el) {
    let n = el;
    while (n && n !== document.documentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && (c[3] == null || c[3] > 0.5)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  }
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

  const textNodes = [...document.querySelectorAll('p, li, h1, h2, h3, h4, a, span, button, figcaption, td, th, label, small')]
    .filter(el => {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') return false;
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1);
      return own;
    });
  /* The nearest colour that passes: the text colour mixed toward black or
     toward white, whichever needs the smaller step, until it clears the
     threshold with a small margin. The design's hue is kept where it can be. */
  const passing = (fg, bg, need) => {
    let best = null;
    for (const end of [[0, 0, 0], [255, 255, 255]]) {
      for (let t = 0.05; t <= 1.0001; t += 0.05) {
        const c = [0, 1, 2].map(i => Math.round(fg[i] * (1 - t) + end[i] * t));
        if (ratio(c, bg) >= need + 0.15) { if (!best || t < best.t) best = { c, t }; break; }
      }
    }
    return best ? `rgb(${best.c.join(', ')})` : null;
  };
  const contrastIssues = new Map();
  for (const el of textNodes.slice(0, 400)) {
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = backdrop(el);
    const shown = over(fg, bg);
    const r = ratio(shown, bg);
    const size = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const need = large ? 3 : 4.5;
    if (r + 0.01 < need) {
      const key = `${cs.color}|${size}`;
      const colour = passing(shown, bg, need);
      const fix = colour ? fixCss(el, { color: colour }) : null;
      // Reported once per colour and size; remedied on every element it affects.
      if (contrastIssues.has(key)) { if (fix) contrastIssues.get(key).fixes = [...(contrastIssues.get(key).fixes || []), fix].slice(0, 40); continue; }
      contrastIssues.set(key, add('error', 'contrast', `${r.toFixed(2)}:1 at ${Math.round(size)}px needs ${need}:1`, `${name(el)} "${text(el)}"`, [fix]));
    }
    if (size < 12) add('warn', 'font-size', `${size.toFixed(1)}px is below the 12px floor`, `${name(el)} "${text(el)}"`, [fixCss(el, { 'font-size': '12px' })]);
  }

  // ---- targets ----------------------------------------------------------
  for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button]')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const inline = el.tagName === 'A' && getComputedStyle(el).display.includes('inline')
      && el.closest('p, li, figcaption, .media-credit, .foot-credits');
    if (inline) continue;                              // a link inside a sentence is exempt by the standard
    // The control grows to the target; an inline one becomes inline-flex so a
    // minimum height applies to it at all.
    const grow = { 'min-height': '44px', 'min-width': r.width < 24 ? '24px' : null,
      display: getComputedStyle(el).display === 'inline' ? 'inline-flex' : null, 'align-items': 'center' };
    if (r.height < 24 || r.width < 24) {
      add('error', 'target-size', `${Math.round(r.width)}×${Math.round(r.height)}px is below the 24px minimum`, `${name(el)} "${text(el)}"`, [fixCss(el, grow)]);
    } else if (r.height < 44) {
      add('warn', 'target-size', `${Math.round(r.width)}×${Math.round(r.height)}px is under the 44px comfortable target`, `${name(el)} "${text(el)}"`, [fixCss(el, grow)]);
    }
  }

  // ---- images -----------------------------------------------------------
  for (const img of document.images) {
    const about = headingOf(img);
    if (!img.hasAttribute('alt')) add('error', 'img-alt', 'an image with no alt attribute', img.getAttribute('src'),
      [fixAttr(img, { alt: about ? `Photograph for “${about}”` : '' })]);
    else if (img.alt.trim() && img.alt.trim().length < 6 && !img.closest('[aria-hidden=true]')) {
      add('warn', 'img-alt', `alt text "${img.alt}" is too short to describe anything`, img.getAttribute('src'),
        about ? [fixAttr(img, { alt: `${img.alt.trim()} — ${about}` })] : null);
    }
    if (!img.getAttribute('width') || !img.getAttribute('height')) {
      const w = img.naturalWidth || Math.round(img.getBoundingClientRect().width), h = img.naturalHeight || Math.round(img.getBoundingClientRect().height);
      add('warn', 'img-dimensions', 'no width/height attributes — the page will shift as it loads', img.getAttribute('src'),
        w && h ? [fixAttr(img, { width: String(w), height: String(h) })] : null);
    }
    if (img.naturalWidth === 0 && img.complete) add('error', 'img-broken', 'the image did not load', img.getAttribute('src'));
  }

  // ---- structure --------------------------------------------------------
  /* A heading's level is what assistive technology is told: aria-level when
     it is set (that is how a repair corrects the outline without restyling
     the heading), the tag otherwise. */
  const levelOf = h => +(h.getAttribute('aria-level') || h.tagName[1]);
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const h1s = headings.filter(h => levelOf(h) === 1);
  if (!h1s.length) add('error', 'heading-h1', 'the page has no h1', '',
    headings[0] ? [fixAttr(headings[0], { 'aria-level': '1' })] : null);
  if (h1s.length > 1) add('warn', 'heading-h1', `${h1s.length} h1 elements — a page has one`, '',
    h1s.slice(1).map(h => fixAttr(h, { 'aria-level': '2' })));
  let last = 0;
  for (const h of headings) {
    let level = levelOf(h);
    if (last && level > last + 1) {
      add('warn', 'heading-order', `h${last} is followed by h${level}`, text(h), [fixAttr(h, { 'aria-level': String(last + 1) })]);
      level = last + 1;
    }
    last = level;
  }
  const ids = {};
  for (const el of document.querySelectorAll('[id]')) { (ids[el.id] = ids[el.id] || []).push(el); }
  for (const [id, els] of Object.entries(ids)) if (els.length > 1) add('error', 'duplicate-id', `#${id} appears ${els.length} times`, '',
    els.slice(1).map((el, k) => fixAttr(el, { id: `${id}-${k + 2}` })));
  if (!document.querySelector('main')) add('warn', 'landmark', 'no <main> landmark');
  if (!document.querySelector('header')) add('warn', 'landmark', 'no <header> landmark');
  if (!document.querySelector('nav')) add('warn', 'landmark', 'no <nav> landmark');
  if (!document.documentElement.lang) add('error', 'lang', 'the html element has no lang attribute', '', [fixAttr(document.documentElement, { lang: 'en' })]);
  if (!document.querySelector('title') || !document.title.trim()) add('error', 'title', 'the page has no title');

  // ---- forms ------------------------------------------------------------
  for (const f of document.querySelectorAll('input:not([type=hidden]):not([type=submit]), select, textarea')) {
    const labelled = f.labels && f.labels.length || f.getAttribute('aria-label') || f.getAttribute('aria-labelledby');
    if (!labelled) add('error', 'form-label', 'a form control with no label', `${name(f)} ${f.getAttribute('placeholder') || ''}`,
      [fixAttr(f, { 'aria-label': (f.getAttribute('placeholder') || f.getAttribute('name') || 'Field').slice(0, 60) })]);
  }

  // ---- links ------------------------------------------------------------
  for (const a of document.querySelectorAll('a[href]')) {
    if (!text(a) && !a.getAttribute('aria-label') && !a.querySelector('img[alt]:not([alt=""])')) {
      const href = a.getAttribute('href') || '';
      const words = href.replace(/^.*\//, '').replace(/\.html?$/, '').replace(/[#?].*$/, '').replace(/[-_]+/g, ' ').trim();
      add('error', 'link-name', 'a link with no accessible name', href,
        [fixAttr(a, { 'aria-label': words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Link' })]);
    }
  }

  // ---- reading measure --------------------------------------------------
  const ch = (() => {
    const probe = document.createElement('span');
    probe.textContent = '0'.repeat(50);
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    const body = document.querySelector('.prose p, main p');
    (body || document.body).appendChild(probe);
    const w = probe.getBoundingClientRect().width / 50;
    probe.remove();
    return w;
  })();
  const paras = [...document.querySelectorAll('.prose p, main p')].filter(p => text(p).length > 90);
  for (const p of paras.slice(0, 6)) {
    const chars = p.getBoundingClientRect().width / ch;
    if (chars > 85) { add('warn', 'measure', `${Math.round(chars)} characters a line — over the 85 readable maximum`, text(p), [fixCss(p, { 'max-width': '66ch' })]); break; }
    if (chars < 35) { add('warn', 'measure', `${Math.round(chars)} characters a line — under the 35 readable minimum`, text(p)); break; }
  }

  return {
    width: window.innerWidth,
    url: location.pathname.split('/').pop(),
    issues,
    counts: { error: issues.filter(i => i.level === 'error').length, warn: issues.filter(i => i.level === 'warn').length },
    stats: { sections: document.querySelectorAll('.section').length, images: document.images.length,
      controls: document.querySelectorAll('a[href],button').length, scrollWidth: doc.scrollWidth }
  };
})()
