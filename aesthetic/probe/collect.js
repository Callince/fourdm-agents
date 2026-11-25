/* Aesthetic+ in-page collector.
 *
 * Injected into every page the harness opens — the brand's own pages, its
 * competitors' and every reference site in the corpus — and returns ONE JSON
 * object describing that page's design, measured rather than guessed.
 *
 * It is deliberately one self-contained function with no dependencies: it runs
 * inside the page, under whatever CSP the site sets, on sites we do not control.
 * Everything it returns is a number, a string or a small array; nothing that
 * could clobber JSON.stringify (DOM nodes, cycles) ever leaves it.
 *
 * Returns { type, rhythm, cta, sections, buttons, aesthetics, doc, stack, css }.
 */
(function () {
  'use strict';
  var W = window, D = document, out = {}, T0 = Date.now();
  var VW = W.innerWidth || 1280, VH = W.innerHeight || 800;

  // ------------------------------------------------------------- utilities --
  function safe(fn, d) { try { var v = fn(); return v === undefined ? d : v; } catch (e) { return d; } }
  function n(v) { var x = parseFloat(v); return isFinite(x) ? Math.round(x * 100) / 100 : null; }
  function txt(el) { return safe(function () { return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(); }, ''); }
  function clip(s, k) { s = String(s || ''); return s.length > k ? s.slice(0, k) + '…' : s; }
  function sel(el) {
    return safe(function () {
      if (!el || !el.tagName) return '';
      var s = el.tagName.toLowerCase();
      var id = el.getAttribute && el.getAttribute('id');
      if (id && /^[A-Za-z][\w-]*$/.test(id)) return s + '#' + id;
      var cls = (el.getAttribute && el.getAttribute('class') || '').trim().split(/\s+/).filter(function (c) { return c && c.length < 40 && !/^(is-|has-|js-)/.test(c); }).slice(0, 2);
      return s + (cls.length ? '.' + cls.join('.') : '');
    }, '');
  }
  function rectOf(el) {
    return safe(function () {
      var r = el.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top + (W.scrollY || 0)), w: Math.round(r.width), h: Math.round(r.height) };
    }, { x: 0, y: 0, w: 0, h: 0 });
  }
  /* "Visible" has to mean visible to a person: not display:none, not zero-size,
     not clipped away by an overflow ancestor, not hidden behind opacity 0 or
     aria-hidden. Counting off-canvas menus as visible was the single largest
     source of wrong numbers in the sibling app. */
  function visible(el) {
    return safe(function () {
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      var node = el, depth = 0;
      while (node && node.nodeType === 1 && depth++ < 40) {
        var cs = W.getComputedStyle(node);
        if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        if (parseFloat(cs.opacity) === 0) return false;
        if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return false;
        if (node !== el && /hidden|clip/.test(cs.overflow)) {
          var pr = node.getBoundingClientRect();
          if (r.right < pr.left - 1 || r.left > pr.right + 1 || r.bottom < pr.top - 1 || r.top > pr.bottom + 1) return false;
        }
        node = node.parentElement;
      }
      return true;
    }, false);
  }
  function all(q, root) { return safe(function () { return Array.prototype.slice.call((root || D).querySelectorAll(q), 0, 4000); }, []); }

  // ---- colour ---------------------------------------------------------------
  function parseColour(c) {
    if (!c) return null;
    var m = /^rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    if (p.length < 3) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function hex(c) {
    if (!c) return '';
    var h = function (v) { var s = Math.max(0, Math.min(255, Math.round(v))).toString(16); return s.length === 1 ? '0' + s : s; };
    return '#' + h(c.r) + h(c.g) + h(c.b) + (c.a < 1 ? h(c.a * 255) : '');
  }
  function lum(c) {
    var f = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrast(fg, bg) {
    if (!fg || !bg) return null;
    var a = lum(fg), b = lum(bg);
    return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
  }
  function over(fg, bg) {   // fg composited onto bg
    if (!fg) return bg;
    if (fg.a >= 1) return fg;
    if (!bg) return fg;
    var a = fg.a;
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  }
  /* The colour a person actually sees behind this element: walk up until an
     ancestor paints something. Measuring the wrapper instead of the painting
     element is what produces phantom "1:1 invisible text" findings. A gradient
     or image ground is reported as such rather than guessed at. */
  function groundOf(el) {
    var node = el, depth = 0, acc = null, host = null;
    while (node && node.nodeType === 1 && depth++ < 40) {
      var cs = W.getComputedStyle(node);
      var img = cs.backgroundImage;
      if (img && img !== 'none') {
        var stops = String(img).match(/rgba?\([^)]+\)/g) || [];
        var parsed = stops.map(parseColour).filter(Boolean);
        return { colour: acc ? over(acc, parsed[0] || null) : (parsed[0] || null), host: sel(node), image: clip(img, 160),
          gradient: /gradient/.test(img), stops: parsed.map(hex).slice(0, 6), uncertain: true };
      }
      var bg = parseColour(cs.backgroundColor);
      if (bg && bg.a > 0) { acc = acc ? over(acc, bg) : bg; if (acc.a >= 1) return { colour: acc, host: sel(node), image: '', gradient: false, stops: [], uncertain: false }; }
      node = node.parentElement;
    }
    return { colour: acc || { r: 255, g: 255, b: 255, a: 1 }, host: acc ? 'composited' : 'canvas', image: '', gradient: false, stops: [], uncertain: !acc };
  }

  function tally(map, key, weight) { if (!key && key !== 0) return; map[key] = (map[key] || 0) + (weight || 1); }
  function topOf(map, k) {
    return Object.keys(map).map(function (x) { return { v: x, n: Math.round(map[x] * 100) / 100 }; })
      .sort(function (a, b) { return b.n - a.n; }).slice(0, k || 20);
  }

  // ============================================================ 1 TYPOGRAPHY =
  var TEXT_TAGS = 'h1,h2,h3,h4,h5,h6,p,li,a,span,button,label,blockquote,figcaption,td,th,dd,dt,strong,em,small,div';
  function roleOf(el, cs, px) {
    var t = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(t)) return t;
    if (t === 'button' || (t === 'a' && /inline-block|block|flex/.test(cs.display) && el.className && /btn|button|cta/i.test(el.className))) return 'button';
    if (t === 'blockquote') return 'quote';
    if (t === 'figcaption' || t === 'small') return 'caption';
    if (t === 'label' || t === 'th') return 'label';
    if (t === 'li') return 'list';
    if (t === 'a') return 'link';
    if (px >= 40) return 'display';
    if (px <= 13) return 'fine';
    return 'body';
  }
  function collectType() {
    var seen = [], combos = {}, families = {}, sizes = {}, weights = {}, roles = {}, samples = {};
    var els = all(TEXT_TAGS), counted = 0;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      // Only elements that paint their OWN text (a wrapper div inherits styles
      // but sets no type; counting it triples every number).
      var own = safe(function () {
        var s = '';
        for (var k = 0; k < el.childNodes.length; k++) if (el.childNodes[k].nodeType === 3) s += el.childNodes[k].nodeValue;
        return s.replace(/\s+/g, ' ').trim();
      }, '');
      if (!own || own.length < 2) continue;
      if (!visible(el)) continue;
      var cs = W.getComputedStyle(el);
      var px = n(cs.fontSize) || 16;
      var lhPx = cs.lineHeight === 'normal' ? Math.round(px * 1.2 * 100) / 100 : n(cs.lineHeight);
      // Always a RATIO here, as a designer states it; the pixel value rides
      // alongside. Reporting px in one place and a ratio in another was a real
      // source of nonsense in the evidence.
      var lh = px ? Math.round((lhPx / px) * 1000) / 1000 : lhPx;
      var fam = clip((cs.fontFamily || '').split(',')[0].replace(/["']/g, '').trim(), 60);
      var wt = cs.fontWeight || '400';
      var tr = cs.letterSpacing === 'normal' ? 0 : Math.round(((n(cs.letterSpacing) || 0) / px) * 1000) / 1000;
      var role = roleOf(el, cs, px);
      var r = rectOf(el);
      var key = [fam, px, wt, lh, tr, cs.textTransform, cs.fontStyle].join('|');
      counted++;
      tally(combos, key, 1);
      tally(families, fam, own.length);
      tally(sizes, px, 1);
      tally(weights, wt, 1);
      tally(roles, role, 1);
      if (!samples[key]) samples[key] = { role: role, sel: sel(el), text: clip(own, 90), w: r.w, y: r.y };
      if (seen.length < 600) seen.push({ role: role, sel: sel(el), px: px, lh: lh, lhPx: lhPx, fam: fam, wt: wt, tr: tr,
        tc: cs.textTransform === 'none' ? '' : cs.textTransform, style: cs.fontStyle === 'normal' ? '' : cs.fontStyle,
        col: hex(parseColour(cs.color)), w: r.w, h: r.h, y: r.y, chars: own.length, text: clip(own, 70) });
    }
    // Which font files the page actually loaded, and what they cost.
    var loaded = safe(function () {
      var f = [];
      D.fonts.forEach(function (ff) { if (ff.status === 'loaded') f.push({ family: ff.family.replace(/["']/g, ''), weight: ff.weight, style: ff.style, stretch: ff.stretch, unicodeRange: clip(ff.unicodeRange, 40) }); });
      return f.slice(0, 60);
    }, []);
    var fontFiles = safe(function () {
      return W.performance.getEntriesByType('resource').filter(function (e) { return /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(e.name) || e.initiatorType === 'css' && /font/i.test(e.name); })
        .map(function (e) { return { url: clip(e.name, 160), kb: Math.round((e.encodedBodySize || e.transferSize || 0) / 1024), ms: Math.round(e.duration), render: Math.round(e.responseEnd) }; }).slice(0, 40);
    }, []);
    // @font-face and variable-axis declarations, where the stylesheet is readable.
    var faces = [], fluid = [], varAxes = [];
    safe(function () {
      for (var s = 0; s < D.styleSheets.length; s++) {
        var rules = null;
        try { rules = D.styleSheets[s].cssRules; } catch (e) { continue; }   // cross-origin
        if (!rules) continue;
        for (var r = 0; r < rules.length && faces.length < 60; r++) {
          var rule = rules[r];
          if (rule.type === 5 || (rule.constructor && rule.constructor.name === 'CSSFontFaceRule')) {
            faces.push({ family: clip((rule.style.getPropertyValue('font-family') || '').replace(/["']/g, ''), 50),
              weight: rule.style.getPropertyValue('font-weight') || '', display: rule.style.getPropertyValue('font-display') || '',
              stretch: rule.style.getPropertyValue('font-stretch') || '', src: clip(rule.style.getPropertyValue('src'), 120),
              sizeAdjust: rule.style.getPropertyValue('size-adjust') || '', unicodeRange: clip(rule.style.getPropertyValue('unicode-range'), 40) });
            var w = rule.style.getPropertyValue('font-weight') || '';
            if (/\d+\s+\d+/.test(w)) varAxes.push({ family: clip((rule.style.getPropertyValue('font-family') || '').replace(/["']/g, ''), 50), axis: 'wght', range: w });
          }
          var cssText = safe(function () { return rule.cssText || ''; }, '');
          if (/clamp\(/.test(cssText) && /font-size/.test(cssText) && fluid.length < 25) fluid.push(clip(cssText.replace(/\s+/g, ' '), 180));
          if (/font-variation-settings/.test(cssText) && varAxes.length < 20) varAxes.push({ family: '', axis: 'variation-settings', range: clip((/font-variation-settings:([^;}]+)/.exec(cssText) || [])[1] || '', 80) });
        }
      }
    });
    return {
      elements: seen, counted: counted,
      distinctCombos: Object.keys(combos).length,
      combos: topOf(combos, 40).map(function (c) { var p = c.v.split('|'); var s = samples[c.v] || {};
        return { fam: p[0], px: +p[1], wt: p[2], lh: +p[3], lhPx: Math.round(+p[1] * +p[3] * 100) / 100, tr: +p[4], tc: p[5], style: p[6],
          count: c.n, role: s.role, sel: s.sel, sample: s.text, w: s.w }; }),
      families: topOf(families, 12), sizes: topOf(sizes, 30).map(function (s) { return { px: +s.v, n: s.n }; }).sort(function (a, b) { return a.px - b.px; }),
      weights: topOf(weights, 12), roles: topOf(roles, 14),
      loaded: loaded, files: fontFiles, faces: faces, fluid: fluid, variableAxes: varAxes.slice(0, 20),
      fontKb: fontFiles.reduce(function (s, f) { return s + f.kb; }, 0)
    };
  }

  // ========================================================== 2 RHYTHM =======
  function collectRhythm() {
    var paras = all('p'), blocks = [], gaps = {}, pads = {}, measures = [];
    var words = 0, chars = 0;
    for (var i = 0; i < paras.length && i < 400; i++) {
      var p = paras[i];
      if (!visible(p)) continue;
      var t = txt(p);
      if (t.length < 30) continue;
      var cs = W.getComputedStyle(p), r = rectOf(p);
      var px = n(cs.fontSize) || 16;
      var lh = cs.lineHeight === 'normal' ? px * 1.2 : n(cs.lineHeight);
      // Characters per line, measured exactly: a Range over the paragraph's
      // own text returns ONE client rect per line box, so the count is
      // characters ÷ lines actually painted. Dividing the element's width by a
      // mean glyph advance (the obvious approach) is wrong by 30-50% — the
      // mean advance of running prose is far narrower than the "0" glyph that
      // the ch unit is based on, and the error moves with the typeface.
      var lineBoxes = safe(function () {
        var range = D.createRange();
        range.selectNodeContents(p);
        var rects = range.getClientRects();
        var tops = [], out = 0;
        for (var q = 0; q < rects.length; q++) {
          if (rects[q].width < 1 || rects[q].height < 1) continue;
          var top = Math.round(rects[q].top);
          var known = false;
          for (var z = 0; z < tops.length; z++) if (Math.abs(tops[z] - top) <= 2) { known = true; break; }
          if (!known) { tops.push(top); out++; }
        }
        return out;
      }, 0);
      var ch = lineBoxes ? Math.round(t.length / lineBoxes)
        : (function () { var adv = measureAdvance(cs.font || (cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily), t.slice(0, 200)); return adv ? Math.round(r.w / adv) : null; })();
      if (ch) measures.push(ch);
      words += t.split(/\s+/).length; chars += t.length;
      var lines = lineBoxes || (lh ? Math.round(r.h / lh) : null);
      blocks.push({ sel: sel(p), px: px, lh: Math.round((lh / px) * 1000) / 1000, lhPx: Math.round(lh), w: r.w, ch: ch, lines: lines, chars: t.length, y: r.y });
      var mb = n(cs.marginBottom) || 0, mt = n(cs.marginTop) || 0;
      if (mb) tally(gaps, Math.round(mb), 1);
      if (mt) tally(gaps, Math.round(mt), 1);
    }
    function measureAdvance(font, sample) {
      return safe(function () {
        if (!collectRhythm._ctx) collectRhythm._ctx = D.createElement('canvas').getContext('2d');
        var c = collectRhythm._ctx;
        c.font = font;
        var m = c.measureText(sample);
        return m && m.width ? m.width / sample.length : null;
      }, null);
    }
    // Heading → body rhythm: the actual painted gap between a heading and what
    // follows it, which is what a reader perceives (margins collapse).
    var pairs = [];
    var heads = all('h1,h2,h3,h4');
    for (var h = 0; h < heads.length && pairs.length < 60; h++) {
      var el = heads[h];
      if (!visible(el)) continue;
      var next = el.nextElementSibling;
      if (!next || !visible(next)) continue;
      var a = el.getBoundingClientRect(), b = next.getBoundingClientRect();
      var gap = Math.round(b.top - a.bottom);
      if (gap < -50 || gap > 400) continue;
      pairs.push({ pair: el.tagName.toLowerCase() + ' → ' + next.tagName.toLowerCase(), gap: gap, sel: sel(el),
        headPx: n(W.getComputedStyle(el).fontSize), before: Math.round(spaceBefore(el)) });
    }
    function spaceBefore(el) {
      var prev = el.previousElementSibling;
      if (!prev) return 0;
      var a = prev.getBoundingClientRect(), b = el.getBoundingClientRect();
      return Math.max(0, b.top - a.bottom);
    }
    // The spacing values the site actually uses (padding/gap on layout blocks),
    // which is what reveals whether there is a scale or an accident.
    var layout = all('section,div,article,header,footer,main,aside,ul,ol');
    var usedGaps = {}, radii = {};
    for (var L = 0; L < layout.length && L < 1500; L++) {
      var e = layout[L];
      if (!visible(e)) continue;
      var c2 = W.getComputedStyle(e);
      ['paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight'].forEach(function (k) { var v = n(c2[k]); if (v) tally(pads, Math.round(v), 1); });
      var g = n(c2.gap) || n(c2.rowGap); if (g) tally(usedGaps, Math.round(g), 1);
      var rad = n(c2.borderTopLeftRadius); if (rad) tally(radii, Math.round(rad), 1);
    }
    var content = {
      words: words, chars: chars, paragraphs: blocks.length,
      headings: safe(function () { return { h1: all('h1').length, h2: all('h2').length, h3: all('h3').length, h4: all('h4').length }; }, {}),
      lists: all('ul,ol').length, tables: all('table').length, images: all('img').length,
      forms: all('form').length, inputs: all('input,textarea,select').length,
      longform: words > 600
    };
    measures.sort(function (a, b) { return a - b; });
    return { blocks: blocks.slice(0, 200), pairs: pairs, content: content,
      measure: { median: measures.length ? measures[Math.floor(measures.length / 2)] : null, min: measures[0] || null, max: measures[measures.length - 1] || null, n: measures.length },
      paragraphGaps: topOf(gaps, 14).map(function (x) { return { px: +x.v, n: x.n }; }),
      padding: topOf(pads, 20).map(function (x) { return { px: +x.v, n: x.n }; }),
      gaps: topOf(usedGaps, 14).map(function (x) { return { px: +x.v, n: x.n }; }),
      radii: topOf(radii, 10).map(function (x) { return { px: +x.v, n: x.n }; }) };
  }

  // ====================================================== 3 SECTIONS =========
  /* A "section" as a visitor experiences it: a wide, tall, top-level block. The
     DOM's own <section> tags are used when the site has them and a geometric
     fallback when it does not, because most sites do not. */
  function collectSections() {
    var main = D.querySelector('main') || D.body;
    var cands = [];
    var kids = safe(function () { return Array.prototype.slice.call(main.children); }, []);
    if (kids.length < 3) kids = all('section,[class*="section"],[class*="block"],[data-section]', main).slice(0, 60);
    // Descend through wrappers: a candidate taller than 2.5 viewports is a
    // container, and its children are the sections a visitor perceives.
    var flat = [];
    (function expand(nodes, depth) {
      for (var k = 0; k < nodes.length && flat.length < 120; k++) {
        var node = nodes[k];
        if (!node || node.nodeType !== 1) continue;
        var rr = safe(function () { return node.getBoundingClientRect(); }, null);
        if (!rr) continue;
        if (depth < 6 && rr.height > VH * 2.5) {
          var children = safe(function () { return Array.prototype.slice.call(node.children); }, []);
          var tall = children.filter(function (ch) { var cr = safe(function () { return ch.getBoundingClientRect(); }, null); return cr && cr.height >= 120; });
          // Two or more tall children: those are the sections. Exactly one:
          // this is a wrapper around the real content (page builders nest five
          // or six deep), so unwrap it and look again.
          if (tall.length >= 1) { expand(tall, depth + 1); continue; }
        }
        flat.push(node);
      }
    })(kids, 0);
    kids = flat;
    for (var i = 0; i < kids.length && i < 80; i++) {
      var el = kids[i];
      if (!el || el.nodeType !== 1) continue;
      var r = rectOf(el);
      if (r.h < 120 || r.w < VW * 0.5) continue;
      if (!visible(el)) continue;
      var cs = W.getComputedStyle(el);
      var g = groundOf(el);
      /* Two numberings exist and they must not be confused. The scroll
         timeline (states.js __apTag) numbers [data-ap-sec] BEFORE the scroll,
         without unwrapping page-builder wrappers; this list is numbered after
         both. So each section records which timeline section it is, or sits
         inside (`timelineId`), and is stamped with its OWN number
         (data-ap-col) for the section screenshots to find it by. */
      var tagged = safe(function () { return el.closest('[data-ap-sec]'); }, null);
      safe(function () { el.setAttribute('data-ap-col', String(cands.length)); });
      cands.push({
        i: cands.length, sel: sel(el), tag: el.tagName.toLowerCase(), y: r.y, h: r.h, w: r.w,
        timelineId: tagged ? +tagged.getAttribute('data-ap-sec') : null, timelineSelf: tagged === el,
        full: r.h >= VH * 0.8,
        ground: hex(g.colour), gradient: g.gradient, image: !!g.image, stops: g.stops,
        padTop: n(cs.paddingTop), padBottom: n(cs.paddingBottom),
        position: cs.position, overflow: cs.overflow, zIndex: cs.zIndex,
        transition: cs.transitionProperty === 'all' || cs.transitionProperty !== 'none' ? clip(cs.transitionProperty + ' ' + cs.transitionDuration + ' ' + cs.transitionTimingFunction, 90) : '',
        animation: cs.animationName !== 'none' ? clip(cs.animationName + ' ' + cs.animationDuration + ' ' + cs.animationTimingFunction, 90) : '',
        timeline: safe(function () { return cs.getPropertyValue('animation-timeline') || cs.getPropertyValue('view-timeline-name') || ''; }, ''),
        willChange: cs.willChange === 'auto' ? '' : cs.willChange,
        clip: cs.clipPath && cs.clipPath !== 'none' ? clip(cs.clipPath, 70) : '',
        mask: safe(function () { return cs.maskImage && cs.maskImage !== 'none' ? clip(cs.maskImage, 70) : ''; }, ''),
        backdrop: cs.backdropFilter && cs.backdropFilter !== 'none' ? clip(cs.backdropFilter, 50) : '',
        heading: clip(safe(function () { var h = el.querySelector('h1,h2,h3'); return h ? txt(h) : ''; }, ''), 110),
        words: safe(function () { return txt(el).split(/\s+/).length; }, 0),
        media: { img: all('img', el).length, video: all('video', el).length, canvas: all('canvas', el).length, svg: all('svg', el).length },
        ctas: all('a[class*="btn"],a[class*="button"],button,[role="button"]', el).length
      });
    }
    // Sticky/pinned elements and the scroll machinery the page carries.
    var sticky = [];
    all('*').slice(0, 3000).forEach(function (el) {
      var cs = safe(function () { return W.getComputedStyle(el); }, null);
      if (!cs) return;
      if ((cs.position === 'sticky' || cs.position === 'fixed') && visible(el) && sticky.length < 25) {
        var r = rectOf(el);
        sticky.push({ sel: sel(el), position: cs.position, top: cs.top, z: cs.zIndex, h: r.h, w: r.w, role: clip(txt(el), 50) });
      }
    });
    var libs = [];
    var LIB = { gsap: 'GSAP', ScrollTrigger: 'GSAP ScrollTrigger', Lenis: 'Lenis', LocomotiveScroll: 'Locomotive Scroll', AOS: 'AOS',
      ScrollMagic: 'ScrollMagic', Swiper: 'Swiper', barba: 'Barba', Alpine: 'Alpine', motion: 'Motion One', anime: 'Anime.js',
      THREE: 'three.js', Rellax: 'Rellax', SplitType: 'SplitType', Splitting: 'Splitting', lottie: 'Lottie' };
    for (var k in LIB) if (safe(function () { return !!W[k]; }, false)) libs.push(LIB[k]);
    safe(function () {
      var html = D.documentElement.outerHTML.slice(0, 400000);
      [['framer-motion', 'Framer Motion'], ['data-aos', 'AOS'], ['data-scroll', 'Locomotive/Lenis attrs'], ['wow.js', 'WOW.js'],
       ['scrollreveal', 'ScrollReveal'], ['data-framer', 'Framer'], ['elementor-motion', 'Elementor motion effects']].forEach(function (p) {
        if (html.indexOf(p[0]) >= 0 && libs.indexOf(p[1]) < 0) libs.push(p[1]);
      });
    });
    var capability = {
      scrollTimeline: safe(function () { return CSS.supports('animation-timeline: view()'); }, false),
      viewTransitions: safe(function () { return !!D.startViewTransition; }, false),
      hasIO: safe(function () { return !!W.IntersectionObserver; }, false),
      scrollBehaviour: safe(function () { return W.getComputedStyle(D.documentElement).scrollBehavior; }, ''),
      reducedMotionQueries: 0, containerQueries: safe(function () { return CSS.supports('container-type: inline-size'); }, false)
    };
    return { sections: cands, sticky: sticky, libs: libs, capability: capability,
      docHeight: safe(function () { return D.documentElement.scrollHeight; }, 0), viewport: { w: VW, h: VH } };
  }

  // ===================================================== 4 CTAs & BUTTONS ====
  var CTRL = 'button,[role="button"],a[class*="btn"],a[class*="button"],a[class*="cta"],input[type="submit"],input[type="button"],' +
             'input[type="reset"],[class*="btn"],[class*="Button"],a[href][class*="link--"],summary,[role="tab"],[role="menuitem"],' +
             '[aria-haspopup],[aria-expanded],nav a[href],header a[href],footer a[href],[class*="pagination"] a,[class*="filter"] button,' +
             'label[for],select,[role="switch"],[role="checkbox"]';
  /* What KIND of control this is, to a visitor.
     A link painted with a background and real padding is a button, whatever the
     markup says; a bare nav link is a nav item, not a button; and a <button>
     is a button even when it is styled to look like text. Class names lie —
     computed style and role do not. */
  function kindOf(el, cs) {
    var tag = el.tagName.toLowerCase();
    var role = safe(function () { return el.getAttribute('role') || ''; }, '');
    var bg = parseColour(cs.backgroundColor);
    var painted = (bg && bg.a > 0.05) || ((n(cs.borderTopWidth) || 0) > 0 && cs.borderTopStyle !== 'none');
    var padded = (n(cs.paddingLeft) || 0) >= 8 && (n(cs.paddingTop) || 0) >= 4;
    if (tag === 'summary' || role === 'tab' || safe(function () { return el.hasAttribute('aria-expanded'); }, false)) return 'disclosure';
    if (role === 'switch' || role === 'checkbox' || tag === 'select' || (tag === 'input' && /checkbox|radio/i.test(el.type || ''))) return 'form-control';
    if (tag === 'input') return /submit|button|reset/i.test(el.type || '') ? 'button' : '';
    if (tag === 'button' || role === 'button') return 'button';
    if (tag === 'label') return safe(function () { return !!el.htmlFor; }, false) ? 'form-control' : '';
    if (tag === 'a') {
      if (painted && padded) return 'button';
      if (safe(function () { return !!el.closest('nav,header'); }, false)) return 'nav';
      if (safe(function () { return !!el.closest('footer'); }, false)) return 'footer-link';
      if (safe(function () { return /btn|button|cta/i.test(el.className || ''); }, false)) return 'button';
      return '';
    }
    return '';
  }
  function accessibleName(el) {
    return safe(function () {
      var a = el.getAttribute('aria-label');
      if (a) return clip(a.trim(), 90);
      var lb = el.getAttribute('aria-labelledby');
      if (lb) { var t = D.getElementById(lb.split(/\s+/)[0]); if (t) return clip(txt(t), 90); }
      var t2 = txt(el);
      if (t2) return clip(t2, 90);
      var img = el.querySelector && el.querySelector('img[alt]');
      if (img) return clip(img.getAttribute('alt'), 90);
      var ttl = el.getAttribute('title');
      if (ttl) return clip(ttl, 90);
      var svgT = el.querySelector && el.querySelector('svg title');
      if (svgT) return clip(txt(svgT), 90);
      return '';
    }, '');
  }
  function styleSignature(cs) {
    return [hex(parseColour(cs.backgroundColor)), hex(parseColour(cs.color)), Math.round(n(cs.borderTopLeftRadius) || 0),
      Math.round(n(cs.borderTopWidth) || 0), cs.borderTopStyle, Math.round(n(cs.fontSize) || 0), cs.fontWeight,
      cs.textTransform, (cs.boxShadow === 'none' ? '' : 'shadow')].join('|');
  }
  function collectControls(sections) {
    var els = all(CTRL), list = [], seenEl = [];
    for (var i = 0; i < els.length && list.length < 400; i++) {
      var el = els[i];
      if (seenEl.indexOf(el) >= 0) continue;
      seenEl.push(el);
      var cs = safe(function () { return W.getComputedStyle(el); }, null);
      if (!cs) continue;
      var kind = kindOf(el, cs);
      if (!kind) continue;
      if (!visible(el)) continue;
      // A control inside another control is the inner label, not a second button.
      var inner = safe(function () { return !!(el.parentElement && el.parentElement.closest && el.parentElement.closest('button,[role="button"]')); }, false);
      if (inner) continue;
      var r = rectOf(el);
      var g = groundOf(el.parentElement || el);
      var bg = parseColour(cs.backgroundColor);
      var painted = bg && bg.a > 0.05 ? over(bg, g.colour) : g.colour;
      var fg = parseColour(cs.color);
      var ratio = contrast(over(fg, painted), painted);
      var sect = -1;
      for (var s = 0; s < sections.length; s++) if (r.y >= sections[s].y - 4 && r.y < sections[s].y + sections[s].h) { sect = sections[s].i; break; }
      var href = safe(function () { return el.getAttribute('href') || ''; }, '');
      // Stamp it: probe/states.py finds this exact element again, after a
      // scroll or a resize, to read its hover and focus states. The index IS
      // the position in this array — one numbering, not two.
      safe(function () { el.setAttribute('data-ap-ctrl', String(list.length)); });
      list.push({
        id: list.length, kind: kind,
        sel: sel(el), tag: el.tagName.toLowerCase(), name: accessibleName(el), href: clip(href, 120),
        x: r.x, y: r.y, w: r.w, h: r.h, aboveFold: r.y < VH,
        section: sect, sectionName: sect >= 0 ? (sections[sect].heading || sections[sect].sel) : '',
        bg: hex(painted), fg: hex(fg), ground: hex(g.colour), groundImage: !!g.image, groundUncertain: g.uncertain,
        contrast: ratio, radius: n(cs.borderTopLeftRadius), border: (n(cs.borderTopWidth) || 0) + ' ' + cs.borderTopStyle + ' ' + hex(parseColour(cs.borderTopColor)),
        shadow: cs.boxShadow === 'none' ? '' : clip(cs.boxShadow, 80),
        px: n(cs.fontSize), weight: cs.fontWeight, tracking: cs.letterSpacing === 'normal' ? 0 : n(cs.letterSpacing),
        transform: cs.textTransform === 'none' ? '' : cs.textTransform,
        padding: [n(cs.paddingTop), n(cs.paddingRight), n(cs.paddingBottom), n(cs.paddingLeft)],
        cursor: cs.cursor, transition: cs.transitionDuration === '0s' ? '' : clip(cs.transitionProperty + ' ' + cs.transitionDuration + ' ' + cs.transitionTimingFunction, 80),
        disabled: !!el.disabled, type: safe(function () { return el.getAttribute('type') || ''; }, ''),
        icon: safe(function () { return !!(el.querySelector('svg,i[class*="icon"],[class*="icon"]')); }, false),
        iconOnly: safe(function () { return !txt(el) && !!el.querySelector('svg,i'); }, false),
        sig: styleSignature(cs),
        tabbable: safe(function () { return el.tabIndex >= 0; }, true),
        target: Math.min(r.w, r.h)
      });
    }
    // Group by painted style: how many DISTINCT button styles the site really
    // has, which is the number that tells you whether there is a system.
    var groups = {};
    list.filter(function (b) { return b.kind === 'button' || b.kind === 'disclosure'; })
        .forEach(function (b) { (groups[b.sig] = groups[b.sig] || []).push(b); });
    var variants = Object.keys(groups).map(function (k) {
      var g = groups[k];
      return { sig: k, count: g.length, kind: g[0].kind, example: g[0].name || g[0].sel, bg: g[0].bg, fg: g[0].fg, radius: g[0].radius,
        px: g[0].px, weight: g[0].weight, contrast: g[0].contrast, sections: topOf(g.reduce(function (m, x) { tally(m, x.sectionName || 'unsectioned', 1); return m; }, {}), 6) };
    }).sort(function (a, b) { return b.count - a.count; });
    var byKind = {};
    list.forEach(function (b) { tally(byKind, b.kind, 1); });
    return { controls: list, variants: variants, byKind: topOf(byKind, 8) };
  }

  // ====================================================== 5 AESTHETICS =======
  function collectAesthetics() {
    var colours = {}, textColours = {}, radii = {}, shadows = {}, borders = {}, durations = {}, easings = {}, zs = {};
    var els = all('*').slice(0, 3000);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var cs = safe(function () { return W.getComputedStyle(el); }, null);
      if (!cs) continue;
      var r = safe(function () { return el.getBoundingClientRect(); }, null);
      if (!r || r.width < 2 || r.height < 2) continue;
      var area = Math.min(r.width * r.height, VW * VH * 3) / 1000;    // weight by painted area
      var bg = parseColour(cs.backgroundColor);
      if (bg && bg.a > 0.05) tally(colours, hex(bg), area);
      var fg = parseColour(cs.color);
      if (fg && fg.a > 0.05 && txt(el)) tally(textColours, hex(fg), 1);
      var rad = n(cs.borderTopLeftRadius); if (rad) tally(radii, Math.round(rad), 1);
      if (cs.boxShadow && cs.boxShadow !== 'none') tally(shadows, clip(cs.boxShadow, 70), 1);
      var bw = n(cs.borderTopWidth);
      if (bw && cs.borderTopStyle !== 'none') tally(borders, bw + 'px ' + cs.borderTopStyle + ' ' + hex(parseColour(cs.borderTopColor)), 1);
      if (cs.transitionDuration && cs.transitionDuration !== '0s') String(cs.transitionDuration).split(',').forEach(function (d) { tally(durations, d.trim(), 1); });
      if (cs.transitionTimingFunction && cs.transitionDuration !== '0s') String(cs.transitionTimingFunction).split(/,(?![^(]*\))/).forEach(function (e) { tally(easings, clip(e.trim(), 50), 1); });
      var z = cs.zIndex; if (z && z !== 'auto') tally(zs, z, 1);
    }
    var images = all('img').filter(visible).slice(0, 120).map(function (img) {
      var r = rectOf(img), cs = W.getComputedStyle(img);
      return { src: clip(safe(function () { return img.currentSrc || img.src; }, ''), 140), alt: clip(img.getAttribute('alt') || '', 60),
        w: r.w, h: r.h, natural: [img.naturalWidth || 0, img.naturalHeight || 0],
        ratio: r.h ? Math.round((r.w / r.h) * 100) / 100 : null,
        fit: cs.objectFit, radius: n(cs.borderTopLeftRadius), filter: cs.filter === 'none' ? '' : clip(cs.filter, 60),
        mix: cs.mixBlendMode === 'normal' ? '' : cs.mixBlendMode, loading: img.getAttribute('loading') || '' };
    });
    var container = safe(function () {
      var widths = {};
      all('section,div[class*="container"],div[class*="wrapper"],main,.container,.wrapper').slice(0, 400).forEach(function (el) {
        if (!visible(el)) return;
        var r = el.getBoundingClientRect();
        if (r.width > VW * 0.4 && r.width <= VW) tally(widths, Math.round(r.width / 10) * 10, 1);
      });
      return topOf(widths, 6).map(function (x) { return { px: +x.v, n: x.n }; });
    }, []);
    var grid = safe(function () {
      var g = [];
      all('*').slice(0, 2000).forEach(function (el) {
        var cs = W.getComputedStyle(el);
        if ((cs.display === 'grid' || cs.display === 'inline-grid') && visible(el) && g.length < 25) {
          g.push({ sel: sel(el), columns: clip(cs.gridTemplateColumns, 110), gap: cs.gap, rows: clip(cs.gridTemplateRows, 70) });
        }
      });
      return g;
    }, []);
    // Design tokens the site already declares — the fastest route to a token
    // system that will actually apply to this codebase.
    var customProps = safe(function () {
      var cs = W.getComputedStyle(D.documentElement), out = [];
      for (var i = 0; i < cs.length && out.length < 220; i++) {
        var p = cs[i];
        if (p.indexOf('--') === 0) out.push({ name: p, value: clip(cs.getPropertyValue(p).trim(), 90) });
      }
      return out;
    }, []);
    var darkMode = safe(function () {
      var found = { mediaQueries: 0, dataAttr: !!D.documentElement.getAttribute('data-theme'), classToggle: /dark/.test(D.documentElement.className), colorScheme: W.getComputedStyle(D.documentElement).colorScheme };
      for (var s = 0; s < D.styleSheets.length; s++) {
        var rules = null; try { rules = D.styleSheets[s].cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (var r = 0; r < rules.length; r++) if (rules[r].media && /prefers-color-scheme/.test(rules[r].conditionText || rules[r].media.mediaText || '')) found.mediaQueries++;
      }
      return found;
    }, {});
    var motionPrefs = safe(function () {
      var n2 = 0;
      for (var s = 0; s < D.styleSheets.length; s++) {
        var rules = null; try { rules = D.styleSheets[s].cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (var r = 0; r < rules.length; r++) if (rules[r].media && /prefers-reduced-motion/.test(rules[r].conditionText || rules[r].media.mediaText || '')) n2++;
      }
      return n2;
    }, 0);
    var cursors = topOf(safe(function () {
      var m = {};
      all('a,button,[role="button"],[onclick]').slice(0, 400).forEach(function (el) { if (visible(el)) tally(m, W.getComputedStyle(el).cursor, 1); });
      return m;
    }, {}), 6);
    var icons = { svg: all('svg').length, iconFont: all('i[class*="icon"],[class*="fa-"],[class*="material-icons"]').length,
      sprite: all('use[href],use[xlink\\:href]').length };
    return { colours: topOf(colours, 24).map(function (c) { return { hex: c.v, area: c.n }; }),
      textColours: topOf(textColours, 14).map(function (c) { return { hex: c.v, n: c.n }; }),
      radii: topOf(radii, 12).map(function (x) { return { px: +x.v, n: x.n }; }),
      shadows: topOf(shadows, 10), borders: topOf(borders, 10),
      durations: topOf(durations, 12), easings: topOf(easings, 10), zIndex: topOf(zs, 12),
      images: images, container: container, grid: grid, customProps: customProps,
      darkMode: darkMode, reducedMotionRules: motionPrefs, cursors: cursors, icons: icons,
      backdrop: all('*').slice(0, 2000).filter(function (el) { var c = safe(function () { return W.getComputedStyle(el).backdropFilter; }, 'none'); return c && c !== 'none'; }).length
    };
  }

  // ====================================================== 6 DOC / STACK ======
  function collectDoc() {
    var meta = function (nm) { return safe(function () { var m = D.querySelector('meta[name="' + nm + '"],meta[property="' + nm + '"]'); return m ? clip(m.getAttribute('content'), 300) : ''; }, ''); };
    return {
      url: location.href, title: clip(D.title, 200), lang: D.documentElement.lang || '',
      description: meta('description'), ogImage: meta('og:image'), themeColor: meta('theme-color'), colorScheme: meta('color-scheme'),
      viewportMeta: safe(function () { var m = D.querySelector('meta[name="viewport"]'); return m ? clip(m.getAttribute('content'), 120) : ''; }, ''),
      h1: clip(safe(function () { var h = D.querySelector('h1'); return h ? txt(h) : ''; }, ''), 160),
      scrollHeight: safe(function () { return D.documentElement.scrollHeight; }, 0),
      nodes: safe(function () { return D.getElementsByTagName('*').length; }, 0)
    };
  }
  function collectStack() {
    var d = [];
    var has = function (re) { return safe(function () { return re.test(D.documentElement.outerHTML.slice(0, 300000)); }, false); };
    if (safe(function () { return !!W.wp || !!D.querySelector('link[href*="wp-content"],script[src*="wp-includes"]'); }, false)) d.push('WordPress');
    if (has(/elementor/i)) d.push('Elementor');
    if (has(/et_pb_|divi/i)) d.push('Divi');
    if (safe(function () { return !!D.querySelector('#__next,script#__NEXT_DATA__'); }, false)) d.push('Next.js');
    if (safe(function () { return !!W.__NUXT__; }, false)) d.push('Nuxt');
    if (safe(function () { return !!D.querySelector('[data-wf-page],html.w-mod-js'); }, false)) d.push('Webflow');
    if (safe(function () { return !!W.Shopify; }, false)) d.push('Shopify');
    if (has(/wixstatic|_wixCssImports/i)) d.push('Wix');
    if (has(/squarespace/i)) d.push('Squarespace');
    if (has(/framerusercontent|data-framer/i)) d.push('Framer');
    if (has(/tailwind|\btw-\b/) || safe(function () { return /(^|\s)(flex|grid|hidden)(\s|$)/.test(D.body.className) && /-\[/.test(D.documentElement.outerHTML.slice(0, 120000)); }, false)) d.push('Tailwind CSS');
    if (has(/bootstrap/i)) d.push('Bootstrap');
    if (safe(function () { return !!D.querySelector('[data-reactroot],[data-react-helmet]') || !!W.React; }, false)) d.push('React');
    if (safe(function () { return !!W.Vue || !!D.querySelector('[data-v-app]'); }, false)) d.push('Vue');
    if (safe(function () { return !!W.jQuery; }, false)) d.push('jQuery');
    if (has(/fonts\.googleapis|fonts\.gstatic/)) d.push('Google Fonts');
    if (has(/use\.typekit|adobe.*fonts/i)) d.push('Adobe Fonts');
    var sheets = safe(function () {
      return Array.prototype.slice.call(D.styleSheets, 0, 40).map(function (s) {
        var rules = 0; try { rules = s.cssRules ? s.cssRules.length : 0; } catch (e) { rules = -1; }
        return { href: clip(s.href || '(inline)', 150), rules: rules };
      });
    }, []);
    return { detected: d, sheets: sheets, cssRules: sheets.reduce(function (a, b) { return a + Math.max(0, b.rules); }, 0),
      cssBytes: safe(function () { return Math.round(W.performance.getEntriesByType('resource').filter(function (e) { return e.initiatorType === 'link' && /\.css/.test(e.name); }).reduce(function (a, b) { return a + (b.encodedBodySize || 0); }, 0) / 1024); }, 0) };
  }

  // ------------------------------------------------------------------- run --
  out.doc = safe(collectDoc, {});
  out.stack = safe(collectStack, {});
  out.type = safe(collectType, {});
  out.rhythm = safe(collectRhythm, {});
  var sect = safe(collectSections, { sections: [] });
  out.sections = sect;
  var ctrls = safe(function () { return collectControls(sect.sections || []); }, { controls: [], variants: [], byKind: [] });
  out.controls = ctrls.controls;
  out.variants = ctrls.variants;
  out.controlKinds = ctrls.byKind;
  out.aesthetics = safe(collectAesthetics, {});
  out.ms = Date.now() - T0;
  return out;
})();
