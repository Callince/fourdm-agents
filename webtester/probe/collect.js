// The in-page collector. site_probe.py runs this once per page, after the page
// has loaded and been scrolled end to end (so lazy content has had its chance to
// appear), and gets back one plain JSON object.
//
// It MEASURES; it does not judge. Every number here is something the browser
// actually reported — rendered size, computed colour, the font that actually
// resolved — so the agents downstream reason from the page as a user's browser
// built it, not from the HTML source.
return (function () {
  const T0 = performance.now();
  const VW = window.innerWidth, VH = window.innerHeight;
  const HOST = location.hostname.replace(/^www\./, '');
  const out = { url: location.href, errors: [] };
  const safe = (name, fn) => { try { return fn(); } catch (e) { out.errors.push(name + ': ' + (e && e.message)); return null; } };

  // ---------- helpers ----------
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const clip = (s, n) => { s = clean(s); return s.length > n ? s.slice(0, n) + '…' : s; };
  const rectOf = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  // Visible to a user, not merely rendered: off-canvas menus parked beside the
  // viewport, fully transparent ancestors and aria-hidden clones (a desktop nav
  // duplicated for mobile) all have a size and a display value but nobody sees them.
  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.right <= 0 || r.left >= VW) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    for (let n = el.parentElement, i = 0; n && n !== document.body && i < 12; n = n.parentElement, i++) {
      if (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert')) return false;
      const ps = getComputedStyle(n);
      if (Number(ps.opacity) === 0) return false;
      // Clipped away by a scroll/overflow container — the later slides of a
      // carousel or multi-step form have a size but sit outside the window.
      if (ps.overflowX !== 'visible' || ps.overflowY !== 'visible') {
        const q = n.getBoundingClientRect();
        if (r.right <= q.left + 1 || r.left >= q.right - 1 || r.bottom <= q.top + 1 || r.top >= q.bottom - 1) return false;
      }
    }
    return true;
  }
  function selector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return el.tagName.toLowerCase() + '#' + el.id;
    const parts = [];
    let n = el, depth = 0;
    while (n && n.nodeType === 1 && depth < 4) {
      let s = n.tagName.toLowerCase();
      if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) { parts.unshift(s + '#' + n.id); break; }
      const cls = (typeof n.className === 'string' ? n.className : '').trim().split(/\s+/).filter(c => c && c.length < 40 && !/[:\[\]\/]/.test(c)).slice(0, 2);
      if (cls.length) s += '.' + cls.join('.');
      const p = n.parentElement;
      if (p) {
        const same = Array.from(p.children).filter(c => c.tagName === n.tagName);
        if (same.length > 1) s += `:nth-of-type(${same.indexOf(n) + 1})`;
      }
      parts.unshift(s); n = n.parentElement; depth++;
    }
    return parts.join(' > ');
  }
  function region(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const t = n.tagName.toLowerCase(), role = n.getAttribute && n.getAttribute('role');
      const idc = ((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '')).toLowerCase();
      if (t === 'header' || role === 'banner' || /(^|\W)(site-?header|masthead|top-?bar)(\W|$)/.test(idc)) return 'header';
      if (t === 'footer' || role === 'contentinfo' || /(^|\W)(site-?footer|footer)(\W|$)/.test(idc)) return 'footer';
      if (t === 'nav' || role === 'navigation') return 'nav';
      if (t === 'aside' || role === 'complementary') return 'aside';
      if (t === 'main' || role === 'main') return 'main';
      if (t === 'form') return 'form';
    }
    return 'body';
  }
  const abs = u => { try { return new URL(u, location.href).href; } catch (e) { return ''; } };
  const isInternal = u => { try { return new URL(u, location.href).hostname.replace(/^www\./, '') === HOST; } catch (e) { return false; } };
  function parseRGB(c) {
    const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null;
    const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  // The colours actually behind the text. A gradient contributes its colour
  // stops (the text is judged against the WORST of them); a photo or any other
  // image means contrast cannot be computed and is reported unknown rather than
  // guessed — skipping a gradient and measuring against the white page behind
  // it once reported white-on-gradient CTAs as "1:1, invisible".
  function effectiveBgs(el) {
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const bi = cs.backgroundImage || 'none';
      if (bi !== 'none') {
        if (/gradient/.test(bi)) {
          const stops = (bi.match(/rgba?\([^)]+\)/g) || []).map(parseRGB).filter(c => c && c.a > 0.3);
          if (stops.length) return stops;
        }
        return null;
      }
      const c = parseRGB(cs.backgroundColor);
      if (c && c.a > 0.5) return [c];
    }
    return [{ r: 255, g: 255, b: 255, a: 1 }];
  }
  // Contrast belongs to the element that actually paints the text. A button's
  // own `color` is often irrelevant — the label sits in a child <span> with its
  // own colour (a white link whose red span reads fine measured 1:1).
  function textHost(el) {
    const own = e => Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
    if (own(el)) return el;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (own(n) && visible(n)) return n;
    return el;
  }
  function contrast(target) {
    const el = textHost(target);
    const cs = getComputedStyle(el);
    const fg = parseRGB(cs.color);
    // Transparent text is gradient-filled (background-clip: text) — not measurable.
    if (!fg || fg.a < 0.3 || /text/.test(cs.webkitBackgroundClip || cs.backgroundClip || '')) return null;
    const bgs = effectiveBgs(el);
    if (!bgs) return null;
    const a = lum(fg);
    const ratios = bgs.map(bg => { const b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); });
    return Math.round(Math.min(...ratios) * 100) / 100;
  }
  function accName(el) {
    const lb = el.getAttribute('aria-labelledby');
    if (lb) { const t = lb.split(/\s+/).map(id => { const e = document.getElementById(id); return e ? e.innerText : ''; }).join(' '); if (clean(t)) return clean(t); }
    const al = el.getAttribute('aria-label'); if (al && clean(al)) return clean(al);
    if (el.tagName === 'INPUT') { const v = el.value || el.getAttribute('value') || el.alt; if (clean(v)) return clean(v); }
    const txt = clean(el.innerText || el.textContent); if (txt) return txt;
    const img = el.querySelector && el.querySelector('img[alt]'); if (img && clean(img.alt)) return clean(img.alt);
    const svgT = el.querySelector && el.querySelector('svg title'); if (svgT && clean(svgT.textContent)) return clean(svgT.textContent);
    const ti = el.getAttribute('title'); if (ti && clean(ti)) return clean(ti);
    return '';
  }
  const aboveFold = r => r.y < VH;

  // ---------- document ----------
  out.doc = safe('doc', () => {
    const meta = n => { const m = document.querySelector(`meta[name="${n}"],meta[property="${n}"]`); return m ? m.getAttribute('content') || '' : null; };
    const heads = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).filter(visible);
    const all = document.getElementsByTagName('*');
    let maxDepth = 0;
    const walk = (n, d) => { if (d > maxDepth) maxDepth = d; if (d > 60) return; for (const c of n.children) walk(c, d + 1); };
    walk(document.documentElement, 0);
    const scripts = Array.from(document.scripts);
    const headScripts = Array.from(document.head ? document.head.querySelectorAll('script[src]') : []);
    const ids = {}; let dupIds = 0;
    document.querySelectorAll('[id]').forEach(e => { ids[e.id] = (ids[e.id] || 0) + 1; if (ids[e.id] === 2) dupIds++; });
    const jsonld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(s => {
      try { const j = JSON.parse(s.textContent); const arr = Array.isArray(j) ? j : (j['@graph'] || [j]); return arr.map(x => x && x['@type']).flat().filter(Boolean); } catch (e) { return ['(invalid JSON-LD)']; }
    }).flat();
    const bodyText = clean(document.body ? document.body.innerText : '');
    return {
      title: document.title, description: meta('description'), robots: meta('robots'),
      canonical: (document.querySelector('link[rel="canonical"]') || {}).href || null,
      lang: document.documentElement.getAttribute('lang') || '',
      viewport: meta('viewport'), generator: meta('generator'),
      charset: document.characterSet,
      ogTitle: meta('og:title'), ogImage: meta('og:image'), twitterCard: meta('twitter:card'),
      favicon: !!document.querySelector('link[rel~="icon"]'),
      h1: heads.filter(h => h.tagName === 'H1').map(h => clip(h.innerText, 120)),
      outline: heads.slice(0, 60).map(h => ({ l: +h.tagName[1], t: clip(h.innerText, 100) })),
      words: bodyText ? bodyText.split(/\s+/).length : 0,
      domNodes: all.length, maxDepth,
      iframes: document.querySelectorAll('iframe').length,
      scripts: {
        total: scripts.length, external: scripts.filter(s => s.src).length,
        inline: scripts.filter(s => !s.src).length,
        inlineBytes: scripts.filter(s => !s.src).reduce((a, s) => a + (s.textContent || '').length, 0),
        async: scripts.filter(s => s.async).length, defer: scripts.filter(s => s.defer).length,
        module: scripts.filter(s => s.type === 'module').length,
        renderBlocking: headScripts.filter(s => !s.async && !s.defer && s.type !== 'module').map(s => s.src).slice(0, 30),
        thirdPartyHosts: Array.from(new Set(scripts.filter(s => s.src && !isInternal(s.src)).map(s => { try { return new URL(s.src).hostname; } catch (e) { return ''; } }))).filter(Boolean)
      },
      hints: {
        preload: Array.from(document.querySelectorAll('link[rel="preload"]')).map(l => ({ as: l.getAttribute('as'), href: l.href })).slice(0, 30),
        preconnect: Array.from(document.querySelectorAll('link[rel="preconnect"],link[rel="dns-prefetch"]')).map(l => l.href).slice(0, 20),
        prefetch: document.querySelectorAll('link[rel="prefetch"],link[rel="prerender"],script[type="speculationrules"]').length
      },
      jsonld, dupIds, tabindexPositive: document.querySelectorAll('[tabindex]:not([tabindex="0"]):not([tabindex^="-"])').length,
      skipLink: !!Array.from(document.querySelectorAll('a[href^="#"]')).slice(0, 5).find(a => /skip/i.test(a.textContent)),
      breadcrumbs: !!document.querySelector('nav[aria-label*="readcrumb" i], .breadcrumb, .breadcrumbs, [itemtype*="BreadcrumbList"]') || jsonld.includes('BreadcrumbList'),
      inlineStyleAttrs: document.querySelectorAll('[style]').length,
      docHeight: document.documentElement.scrollHeight,
      horizontalOverflow: document.documentElement.scrollWidth > VW + 2
    };
  });

  // ---------- stack fingerprint ----------
  out.stack = safe('stack', () => {
    const html = document.documentElement.outerHTML.slice(0, 400000);
    const has = re => re.test(html);
    const s = [];
    const w = window;
    if (has(/\/wp-content\/|\/wp-includes\//)) s.push('WordPress');
    if (has(/elementor/)) s.push('Elementor');
    if (has(/et_pb_|\/themes\/Divi\//)) s.push('Divi');
    if (has(/woocommerce/)) s.push('WooCommerce');
    if (w.Shopify || has(/cdn\.shopify\.com/)) s.push('Shopify');
    if (w.__NEXT_DATA__ || has(/\/_next\/static\//)) s.push('Next.js');
    if (w.__NUXT__ || has(/\/_nuxt\//)) s.push('Nuxt');
    if (has(/___gatsby/)) s.push('Gatsby');
    if (document.querySelector('[ng-version]')) s.push('Angular');
    if (has(/data-reactroot|__reactFiber|react-dom/) || w.React) s.push('React');
    if (w.Vue || has(/data-v-[0-9a-f]{6,}/)) s.push('Vue');
    if (has(/data-svelte|svelte-/)) s.push('Svelte');
    if (has(/data-wf-site|webflow/i)) s.push('Webflow');
    if (has(/static\.wixstatic\.com|wix\.com/)) s.push('Wix');
    if (has(/squarespace/)) s.push('Squarespace');
    if (has(/Magento_|\/static\/version\d+\/|mage\/cookies/)) s.push('Magento');
    if (has(/drupal-settings-json|\/sites\/default\/files/)) s.push('Drupal');
    if (has(/\/media\/jui\/|\/components\/com_|content="Joomla/)) s.push('Joomla');
    if (has(/hs-scripts\.com|js\.hsforms\.net|hubspot\.com\/hs/)) s.push('HubSpot');
    if (has(/framerusercontent|framer\.com/)) s.push('Framer');
    if (has(/astro-island|data-astro/)) s.push('Astro');
    if (w.jQuery) s.push('jQuery ' + (w.jQuery.fn && w.jQuery.fn.jquery || ''));
    if (has(/bootstrap(\.min)?\.(css|js)|class="[^"]*\b(container-fluid|col-md-\d)/)) s.push('Bootstrap');
    if (has(/class="[^"]*\b(flex|grid) [^"]*\b(px|py|mt|mb)-\d/)) s.push('Tailwind CSS (utility classes)');
    const tags = [];
    if (w.gtag || has(/googletagmanager\.com\/gtag/)) tags.push('Google Analytics (gtag)');
    if (w.google_tag_manager || has(/googletagmanager\.com\/gtm\.js/)) tags.push('Google Tag Manager');
    if (w.fbq) tags.push('Meta Pixel');
    if (w.hj) tags.push('Hotjar');
    if (w.clarity) tags.push('Microsoft Clarity');
    const widgets = [];
    [['Intercom', /intercom/i], ['Drift', /drift\.com|driftt/i], ['Tawk.to', /tawk\.to/i], ['Zendesk', /zdassets|zendesk/i],
     ['Freshchat', /freshchat|freshworks/i], ['HubSpot chat', /js\.usemessages\.com/i], ['WhatsApp widget', /wa\.me|whatsapp/i], ['Crisp', /crisp\.chat/i]]
      .forEach(([n, re]) => { if (has(re)) widgets.push(n); });
    const cmp = [];
    [['OneTrust', '#onetrust-banner-sdk,#onetrust-consent-sdk'], ['Cookiebot', '#CybotCookiebotDialog'], ['CookieYes', '.cky-consent-container,#cookie-law-info-bar'],
     ['Osano', '.osano-cm-window'], ['Complianz', '#cmplz-cookiebanner-container,.cmplz-cookiebanner'], ['Quantcast', '.qc-cmp2-container'], ['TrustArc', '#truste-consent-track'],
     ['Usercentrics', '#usercentrics-root'], ['Didomi', '#didomi-host']].forEach(([n, sel]) => { if (document.querySelector(sel)) cmp.push(n); });
    if (!cmp.length) {
      const f = Array.from(document.querySelectorAll('div,section,aside')).find(e => {
        const cs = getComputedStyle(e); if (!/(fixed|sticky)/.test(cs.position)) return false;
        return visible(e) && /cookie|consent|gdpr|privacy preferences/i.test(e.innerText || '') && (e.innerText || '').length < 1500;
      });
      if (f) cmp.push('Custom consent banner');
    }
    return { detected: s, tags, widgets, cmp, generator: (document.querySelector('meta[name="generator"]') || {}).content || '' };
  });

  // ---------- links ----------
  const btnLike = el => {
    const c = ((typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || '')).toLowerCase();
    if (/(^|[\s_-])(btn|button|cta)([\s_-]|$)/.test(c) || el.getAttribute('role') === 'button') return true;
    const cs = getComputedStyle(el);
    const bg = parseRGB(cs.backgroundColor);
    return !!(bg && bg.a > 0.5 && parseFloat(cs.paddingLeft) >= 10 && parseFloat(cs.paddingTop) >= 5 && /inline-block|flex|inline-flex|block/.test(cs.display));
  };
  out.links = safe('links', () => Array.from(document.querySelectorAll('a[href], area[href]')).slice(0, 1500).map(a => {
    const raw = a.getAttribute('href') || '';
    const r = rectOf(a);
    return {
      href: abs(raw), raw: raw.slice(0, 300), text: clip(accName(a), 120),
      rel: a.getAttribute('rel') || '', target: a.getAttribute('target') || '',
      visible: visible(a), region: region(a), internal: isInternal(raw),
      cta: visible(a) && btnLike(a), fold: aboveFold(r),
      scheme: (raw.match(/^([a-z][a-z0-9+.-]*):/i) || [, ''])[1].toLowerCase(),
      sel: selector(a)
    };
  }));

  // ---------- buttons ----------
  out.buttons = safe('buttons', () => {
    const els = new Set([
      ...document.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="reset"], input[type="image"], [role="button"]'),
      ...Array.from(document.querySelectorAll('a[href]')).filter(a => visible(a) && btnLike(a))
    ]);
    return Array.from(els).slice(0, 400).map(el => {
      const r = rectOf(el), cs = getComputedStyle(el), vis = visible(el);
      return {
        tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', text: clip(accName(el), 100),
        visibleText: clip(el.innerText || el.value || '', 100),
        hasAccName: !!accName(el), visible: vis, w: r.w, h: r.h, x: r.x, y: r.y, fold: vis && aboveFold(r),
        region: region(el), href: el.tagName === 'A' ? abs(el.getAttribute('href')) : '',
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
        contrast: vis ? contrast(el) : null, fontSize: parseFloat(cs.fontSize), fontWeight: cs.fontWeight,
        cursor: cs.cursor, bg: cs.backgroundColor, color: cs.color, radius: cs.borderRadius,
        inForm: !!el.closest('form'), expanded: el.getAttribute('aria-expanded'), sel: selector(el)
      };
    });
  });

  // ---------- images ----------
  out.images = safe('images', () => {
    const imgs = Array.from(document.images).slice(0, 400).map(img => {
      const r = rectOf(img), vis = visible(img);
      return {
        src: img.currentSrc || img.src, alt: img.getAttribute('alt'), hasAlt: img.hasAttribute('alt'),
        natW: img.naturalWidth, natH: img.naturalHeight, w: r.w, h: r.h, y: r.y, visible: vis,
        fold: vis && aboveFold(r), loading: img.getAttribute('loading') || '', decoding: img.getAttribute('decoding') || '',
        fetchpriority: img.getAttribute('fetchpriority') || '', srcset: !!img.getAttribute('srcset') || !!(img.parentElement && img.parentElement.tagName === 'PICTURE'),
        sizes: img.getAttribute('sizes') || '', dimsAttr: img.hasAttribute('width') && img.hasAttribute('height'),
        cssAspect: getComputedStyle(img).aspectRatio !== 'auto',
        // Absolutely positioned images (Next.js <Image fill>, cover heroes) sit
        // in a box sized by their parent — their loading cannot shift layout.
        noShiftRisk: /absolute|fixed/.test(getComputedStyle(img).position) || (img.style.width !== '' && img.style.height !== ''),
        complete: img.complete, broken: img.complete && img.naturalWidth === 0 && !!(img.currentSrc || img.src),
        region: region(img), sel: selector(img), dpr: devicePixelRatio,
        objectFit: getComputedStyle(img).objectFit
      };
    });
    // Large CSS background images — banners are very often these, and they are
    // invisible to an <img>-only audit (no alt, no lazy loading, no srcset).
    const bgs = [];
    const cands = Array.from(document.querySelectorAll('section,div,header,a,figure,span')).slice(0, 4000);
    for (const el of cands) {
      if (bgs.length >= 40) break;
      const bi = getComputedStyle(el).backgroundImage;
      if (!bi || bi === 'none' || !/url\(/.test(bi)) continue;
      const r = rectOf(el); if (r.w * r.h < 20000) continue;
      const m = bi.match(/url\(["']?([^"')]+)["']?\)/);
      if (m && !/^data:image\/svg/.test(m[1])) bgs.push({ src: abs(m[1]), w: r.w, h: r.h, y: r.y, fold: aboveFold(r), region: region(el), sel: selector(el), cssBackground: true, text: clip(el.innerText, 160) });
    }
    return { imgs, bgs, svgInline: document.querySelectorAll('svg').length };
  });

  // ---------- video ----------
  out.videos = safe('videos', () => {
    const vids = Array.from(document.querySelectorAll('video')).slice(0, 30).map(v => {
      const r = rectOf(v);
      return {
        src: v.currentSrc || v.src || '', sources: Array.from(v.querySelectorAll('source')).map(s => ({ src: abs(s.getAttribute('src')), type: s.type || '' })),
        poster: v.poster || '', autoplay: v.autoplay, muted: v.muted, loop: v.loop, playsinline: v.playsInline,
        preload: v.getAttribute('preload') || '(default)', controls: v.controls, w: r.w, h: r.h, y: r.y, fold: aboveFold(r),
        videoW: v.videoWidth, videoH: v.videoHeight, duration: isFinite(v.duration) ? Math.round(v.duration) : null,
        readyState: v.readyState, tracks: Array.from(v.querySelectorAll('track')).map(t => t.kind),
        ariaLabel: v.getAttribute('aria-label') || v.getAttribute('title') || '', region: region(v), sel: selector(v)
      };
    });
    const embeds = Array.from(document.querySelectorAll('iframe')).map(f => {
      const src = f.src || f.getAttribute('data-src') || '';
      let provider = '';
      if (/youtube(-nocookie)?\.com|youtu\.be/.test(src)) provider = 'YouTube';
      else if (/vimeo\.com/.test(src)) provider = 'Vimeo';
      else if (/wistia/.test(src)) provider = 'Wistia';
      else if (/loom\.com/.test(src)) provider = 'Loom';
      else if (/facebook\.com\/plugins\/video/.test(src)) provider = 'Facebook';
      if (!provider) return null;
      const r = rectOf(f);
      const id = (src.match(/(?:embed\/|youtu\.be\/|v=)([\w-]{11})/) || [])[1] || '';
      return { provider, src, videoId: id, loading: f.getAttribute('loading') || '', title: f.getAttribute('title') || '', w: r.w, h: r.h, y: r.y, fold: aboveFold(r), nocookie: /youtube-nocookie/.test(src), sel: selector(f) };
    }).filter(Boolean);
    // Facades: a thumbnail + play button standing in for the heavy player
    // until clicked — lite-youtube and friends.
    const facades = document.querySelectorAll('lite-youtube, lite-vimeo, [data-youtube-id], .youtube-facade, .video-facade').length;
    return { vids, embeds, facades };
  });

  // ---------- forms ----------
  out.forms = safe('forms', () => Array.from(document.forms).slice(0, 20).map((f, fi) => {
    const fields = Array.from(f.elements).filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|reset|image)$/.test(e.type)).slice(0, 40).map(e => {
      const id = e.id;
      const lbl = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) || e.closest('label');
      return {
        tag: e.tagName.toLowerCase(), type: e.type, name: e.name || '', id: id || '',
        label: clip(lbl ? lbl.innerText : '', 80), ariaLabel: e.getAttribute('aria-label') || '',
        placeholder: e.getAttribute('placeholder') || '', required: e.required || e.getAttribute('aria-required') === 'true',
        autocomplete: e.getAttribute('autocomplete') || '', pattern: e.getAttribute('pattern') || '',
        inputmode: e.getAttribute('inputmode') || '', visible: visible(e),
        h: rectOf(e).h, fontSize: parseFloat(getComputedStyle(e).fontSize)
      };
    });
    const submit = f.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
    const role = (() => {
      const names = fields.map(x => (x.name + ' ' + x.type + ' ' + x.label + ' ' + x.placeholder).toLowerCase()).join(' ');
      if (fields.some(x => x.type === 'password')) return /confirm|repeat|register|sign ?up/.test(names) ? 'registration' : 'login';
      if (f.getAttribute('role') === 'search' || f.closest('[role="search"]') || (fields.length <= 2 && fields.some(x => x.type === 'search' || /^(q|s|search|query)$/.test(x.name)))) return 'search';
      if (fields.length <= 2 && fields.some(x => x.type === 'email' || /email/.test(x.name))) return 'newsletter';
      if (/card|cvv|expiry|billing/.test(names)) return 'payment';
      if (/message|comment|enquiry|inquiry|phone|tel/.test(names)) return 'contact/lead';
      return 'other';
    })();
    return {
      index: fi, id: f.getAttribute('id') || '', action: f.getAttribute('action') ? abs(f.getAttribute('action')) : '(same page)',
      method: (f.getAttribute('method') || 'get').toLowerCase(), novalidate: f.noValidate, role,
      fields, submitText: submit ? clip(accName(submit), 60) : '', hasSubmit: !!submit,
      captcha: !!f.querySelector('.g-recaptcha, [data-sitekey], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .cf-turnstile'),
      visible: visible(f), region: region(f), sel: selector(f), y: rectOf(f).y
    };
  }));

  // ---------- fonts ----------
  out.fonts = safe('fonts', () => {
    const faces = [];
    try { document.fonts.forEach(ff => faces.push({ family: ff.family.replace(/["']/g, ''), weight: ff.weight, style: ff.style, status: ff.status, display: ff.display })); } catch (e) { /* no FontFaceSet */ }
    const sample = sel => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e); return { family: cs.fontFamily, size: cs.fontSize, weight: cs.fontWeight, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing }; };
    const fam = {}, sizes = {}; let tiny = 0, counted = 0, minBody = 99;
    const textEls = Array.from(document.querySelectorAll('p,li,span,a,h1,h2,h3,h4,h5,h6,button,label,td,th,small,strong,em,blockquote')).slice(0, 5000);
    for (const e of textEls) {
      if (!e.firstChild || !Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 1)) continue;
      if (!visible(e)) continue;
      const cs = getComputedStyle(e); counted++;
      const f1 = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      fam[f1] = (fam[f1] || 0) + 1;
      const px = Math.round(parseFloat(cs.fontSize)); sizes[px] = (sizes[px] || 0) + 1;
      if (px < 12) tiny++;
      if (/^(P|LI|TD)$/.test(e.tagName) && px < minBody) minBody = px;
    }
    return {
      faces: faces.slice(0, 80), familiesRendered: fam, sizeHistogram: sizes, tinyTextElements: tiny, textElements: counted,
      minBodyPx: minBody === 99 ? null : minBody,
      samples: { body: sample('body'), h1: sample('h1'), h2: sample('h2'), p: sample('main p, article p, p'), button: sample('button, .btn, a.button'), nav: sample('nav a, header a'), footer: sample('footer a, footer p') },
      preloads: Array.from(document.querySelectorAll('link[rel="preload"][as="font"]')).map(l => l.href),
      googleFonts: Array.from(document.querySelectorAll('link[href*="fonts.googleapis.com"]')).map(l => l.href),
      adobeFonts: !!document.querySelector('link[href*="use.typekit.net"], script[src*="use.typekit.net"]'),
      iconFonts: Array.from(document.querySelectorAll('link[href*="font-awesome"], link[href*="fontawesome"], link[href*="icomoon"], link[href*="material-icons"], link[href*="Material+Icons"]')).map(l => l.href)
    };
  });

  // ---------- CSS ----------
  out.css = safe('css', () => {
    const sheets = []; let important = 0, vars = new Set(), mq = 0, keyframes = 0, fontFaceRules = [], prefixed = 0, deepSel = 0, rules = 0, colors = new Set();
    const scan = (list, sheet) => {
      for (const r of list) {
        rules++;
        if (r.type === 1) {
          const txt = r.cssText;
          important += (txt.match(/!important/g) || []).length;
          (txt.match(/--[\w-]+(?=\s*:)/g) || []).forEach(v => vars.add(v));
          prefixed += (txt.match(/-(webkit|moz|ms|o)-/g) || []).length;
          if ((r.selectorText || '').split(',').some(s => s.trim().split(/\s+|>|\+|~/).filter(Boolean).length > 4)) deepSel++;
          (txt.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/gi) || []).forEach(c => colors.add(c.toLowerCase().replace(/\s/g, '')));
        } else if (r.type === 4) { mq++; try { scan(r.cssRules, sheet); } catch (e) { } }
        else if (r.type === 7) keyframes++;
        else if (r.type === 5) fontFaceRules.push({ family: (r.style.getPropertyValue('font-family') || '').replace(/["']/g, ''), display: r.style.getPropertyValue('font-display') || '(not set)', src: clip(r.style.getPropertyValue('src'), 160), sheet });
        else if (r.cssRules) { try { scan(r.cssRules, sheet); } catch (e) { } }
      }
    };
    Array.from(document.styleSheets).forEach((s, i) => {
      let count = null, accessible = true;
      try { count = s.cssRules.length; scan(s.cssRules, s.href || `inline #${i}`); } catch (e) { accessible = false; }
      sheets.push({ href: s.href || '', inline: !s.href, media: s.media ? s.media.mediaText : '', rules: count, accessible, disabled: s.disabled,
        inHead: !!(s.ownerNode && s.ownerNode.parentElement && s.ownerNode.parentElement.tagName === 'HEAD') });
    });
    const inlineStyles = Array.from(document.querySelectorAll('style'));
    return {
      sheets, rulesScanned: rules, important, cssVariables: vars.size, mediaQueries: mq, keyframes, vendorPrefixed: prefixed,
      deepSelectors: deepSel, distinctColors: colors.size, fontFaceRules: fontFaceRules.slice(0, 60),
      inlineStyleBlocks: inlineStyles.length, inlineStyleBytes: inlineStyles.reduce((a, s) => a + (s.textContent || '').length, 0),
      styleAttrs: document.querySelectorAll('[style]').length,
      renderBlockingSheets: Array.from(document.querySelectorAll('head link[rel="stylesheet"]')).filter(l => !l.media || l.media === 'all' || l.media === 'screen').map(l => l.href).slice(0, 30)
    };
  });

  // ---------- header & footer ----------
  const pickHeader = () => document.querySelector('header, [role="banner"], #header, .site-header, #masthead') ||
    Array.from(document.body.children).find(e => visible(e) && rectOf(e).y < 20 && e.querySelector('nav, a'));
  const pickFooter = () => { const f = document.querySelectorAll('footer, [role="contentinfo"], #footer, .site-footer'); return f.length ? f[f.length - 1] : null; };
  function menuDepth(el) { let max = 0; el.querySelectorAll('ul, ol').forEach(u => { let d = 0; for (let n = u; n && n !== el; n = n.parentElement) if (/^(UL|OL)$/.test(n.tagName)) d++; if (d > max) max = d; }); return max; }
  const SOCIAL = /facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com\/|youtube\.com|pinterest\.|tiktok\.com|threads\.net|wa\.me|whatsapp/i;
  out.header = safe('header', () => {
    const h = pickHeader(); if (!h) return { found: false };
    const cs = getComputedStyle(h), r = rectOf(h);
    const links = Array.from(h.querySelectorAll('a[href]'));
    const logo = h.querySelector('img[alt*="logo" i], img[src*="logo" i], img[class*="logo" i], svg[class*="logo" i], .logo img, .logo svg, [class*="logo"] img, a[href="/"] img, a[href="/"] svg');
    const logoLink = logo && logo.closest('a');
    const toggle = h.querySelector('button[aria-controls], button[aria-expanded], .menu-toggle, .hamburger, .navbar-toggler, [class*="burger"]');
    return {
      found: true, sel: selector(h), h: r.h, w: r.w, position: cs.position, sticky: /fixed|sticky/.test(cs.position),
      bg: cs.backgroundColor, zIndex: cs.zIndex, links: links.filter(visible).length, linksInMarkup: links.length,
      linkTexts: links.filter(visible).map(a => clip(accName(a), 40)).filter(Boolean).slice(0, 60),
      menuDepth: menuDepth(h), logo: !!logo, logoAlt: logo ? (logo.getAttribute('alt') || '') : '',
      logoLinksHome: !!(logoLink && /^(\/|\.\/)?$|^https?:\/\/[^\/]+\/?$/.test(logoLink.getAttribute('href') || '')),
      search: !!h.querySelector('input[type="search"], [role="search"], form[action*="search"], [class*="search"]'),
      cta: Array.from(h.querySelectorAll('a[href], button')).filter(e => visible(e) && btnLike(e)).map(e => clip(accName(e), 40)).slice(0, 5),
      phone: !!h.querySelector('a[href^="tel:"]'), email: !!h.querySelector('a[href^="mailto:"]'),
      cart: !!h.querySelector('[class*="cart" i], a[href*="cart"], [aria-label*="cart" i], [class*="basket" i]'),
      account: !!h.querySelector('a[href*="account"], a[href*="login"], [aria-label*="account" i]'),
      langSwitch: !!h.querySelector('[hreflang], [class*="lang" i] select, [class*="language" i]'),
      toggle: !!(toggle && visible(toggle)), toggleHasName: toggle ? !!accName(toggle) : null, ariaExpanded: !!h.querySelector('[aria-expanded]'),
      navLandmark: !!h.querySelector('nav') || h.tagName === 'NAV',
      heightShareOfViewport: Math.round(100 * r.h / VH)
    };
  });
  out.footer = safe('footer', () => {
    const f = pickFooter(); if (!f) return { found: false };
    const r = rectOf(f), links = Array.from(f.querySelectorAll('a[href]')), txt = f.innerText || '';
    const year = (txt.match(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/i) || [])[1] || null;
    const cols = Array.from(f.querySelectorAll('ul, nav, [class*="col"], [class*="widget"]')).filter(e => visible(e) && e.querySelectorAll('a').length >= 2).length;
    return {
      found: true, sel: selector(f), h: r.h, links: links.filter(visible).length,
      linkTexts: links.filter(visible).map(a => clip(accName(a), 40)).filter(Boolean).slice(0, 80),
      columns: cols, social: Array.from(new Set(links.map(a => a.href).filter(h => SOCIAL.test(h)).map(h => { try { return new URL(h).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }))),
      legal: links.map(a => clip(a.innerText, 40)).filter(t => /privacy|terms|cookie|refund|return|shipping|disclaimer|gdpr|accessibility|legal/i.test(t)),
      phone: !!f.querySelector('a[href^="tel:"]'), email: !!f.querySelector('a[href^="mailto:"]'),
      address: !!f.querySelector('address') || /\b\d{6}\b|\bstreet|road|floor|suite|nagar|sector\b/i.test(txt),
      copyrightYear: year, currentYear: new Date().getFullYear(),
      newsletter: !!f.querySelector('input[type="email"]'), sitemapLink: links.some(a => /sitemap/i.test(a.href + a.innerText)),
      appBadges: !!f.querySelector('a[href*="apps.apple.com"], a[href*="play.google.com"]'),
      paymentIcons: /visa|mastercard|paypal|upi|rupay|amex/i.test(f.innerHTML.slice(0, 50000)),
      backToTop: !!document.querySelector('a[href="#top"], a[href="#"], [class*="back-to-top" i], [class*="scroll-top" i]'),
      contrastSample: (() => { const a = links.find(visible); return a ? contrast(a) : null; })()
    };
  });

  // ---------- page sections ----------
  out.sections = safe('sections', () => {
    const root = document.querySelector('main, [role="main"], #main, #content, .site-content') || document.body;
    let blocks = Array.from(root.children).filter(e => visible(e) && rectOf(e).h > 120 && !/^(SCRIPT|STYLE|NOSCRIPT|LINK)$/.test(e.tagName));
    // Unwrap single full-width wrappers until we reach the real row of sections.
    for (let i = 0; i < 4 && blocks.length === 1; i++) {
      const kids = Array.from(blocks[0].children).filter(e => visible(e) && rectOf(e).h > 120);
      if (kids.length > 1) blocks = kids; else if (kids.length === 1) blocks = kids; else break;
    }
    const hdr = pickHeader(), ftr = pickFooter();
    blocks = blocks.filter(b => b !== hdr && b !== ftr && !(hdr && hdr.contains(b)) && !(ftr && ftr.contains(b))).slice(0, 24);
    return blocks.map((b, i) => {
      const r = rectOf(b), text = b.innerText || '';
      const head = b.querySelector('h1,h2,h3');
      const idc = ((b.id || '') + ' ' + (typeof b.className === 'string' ? b.className : '') + ' ' + (head ? head.innerText : '')).toLowerCase();
      const ctas = Array.from(b.querySelectorAll('a[href], button')).filter(e => visible(e) && btnLike(e)).map(e => clip(accName(e), 40));
      const imgs = b.querySelectorAll('img').length, vids = b.querySelectorAll('video, iframe[src*="youtube"], iframe[src*="vimeo"]').length;
      let kind = 'content';
      if (i === 0 && (b.querySelector('h1') || r.y < VH)) kind = 'hero';
      else if (/testimonial|review|what (our )?(clients|customers) say|stars|rating/.test(idc) || b.querySelectorAll('blockquote').length > 1) kind = 'testimonials';
      else if (/pricing|plans?\b|per month|\/mo\b/.test(idc) || /₹|\$|€|£/.test(text.slice(0, 600)) && /month|year|plan/i.test(text)) kind = 'pricing';
      else if (/faq|frequently asked|questions/.test(idc) || b.querySelectorAll('details').length > 2) kind = 'faq';
      else if (/client|partner|trusted|brands we|logos|as seen/.test(idc) && imgs > 3 && text.length < 400) kind = 'logos / social proof';
      else if (/feature|benefit|why (choose|us)|how it works|services?/.test(idc)) kind = 'features / services';
      else if (/stat|numbers|impact|results/.test(idc) || (text.match(/\d+[+%kKmM]/g) || []).length >= 3) kind = 'stats';
      else if (/blog|news|article|insight|latest/.test(idc)) kind = 'blog / content';
      else if (/product|shop|collection|add to cart|buy now/.test(idc)) kind = 'products';
      else if (/team|founder|leadership|about/.test(idc)) kind = 'about / team';
      else if (b.querySelector('form') || /contact|get in touch|enquire/.test(idc)) kind = 'contact / form';
      else if (ctas.length && text.length < 350) kind = 'cta band';
      return {
        i, kind, sel: selector(b), y: r.y, h: r.h, w: r.w, heading: head ? clip(head.innerText, 120) : '',
        words: text.split(/\s+/).filter(Boolean).length, ctas: ctas.slice(0, 6), images: imgs, videos: vids,
        forms: b.querySelectorAll('form').length, links: b.querySelectorAll('a[href]').length,
        bg: getComputedStyle(b).backgroundColor, headingContrast: head ? contrast(head) : null,
        excerpt: clip(text, 400)
      };
    });
  });

  // ---------- text for spelling & grammar ----------
  out.text = safe('text', () => {
    const seen = new Set(), blocks = [];
    let total = 0;
    const push = (t, where, tag) => {
      t = clean(t); if (t.length < 2 || seen.has(t) || total > 30000) return;
      seen.add(t); total += t.length; blocks.push({ t, where, tag });
    };
    push(document.title, 'meta', 'title');
    const md = document.querySelector('meta[name="description"]'); if (md) push(md.content, 'meta', 'description');
    const els = document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,a,button,label,td,th,figcaption,blockquote,dt,dd,summary,caption,legend,span,strong,em,small,div');
    for (const e of els) {
      if (total > 30000) break;
      // Only text that belongs to THIS element (a direct text node), so a
      // sentence is recorded once at its own level rather than again by every
      // ancestor that contains it.
      const own = Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join(' ');
      if (clean(own).length < 2) continue;
      if (!visible(e)) continue;
      const block = /^(P|LI|H\d|BLOCKQUOTE|TD|DD|FIGCAPTION|SUMMARY)$/.test(e.tagName) ? e.innerText : own;
      push(block, region(e), e.tagName.toLowerCase());
    }
    document.querySelectorAll('img[alt]').forEach(i => push(i.alt, 'img-alt', 'alt'));
    document.querySelectorAll('[placeholder]').forEach(i => push(i.getAttribute('placeholder'), 'form', 'placeholder'));
    document.querySelectorAll('[title]').forEach(i => { if (i.tagName !== 'IFRAME') push(i.getAttribute('title'), 'attr', 'title'); });
    return blocks;
  });

  // ---------- accessibility quick checks ----------
  out.a11y = safe('a11y', () => {
    const imgsNoAlt = Array.from(document.images).filter(i => visible(i) && !i.hasAttribute('alt')).length;
    const linksNoName = Array.from(document.querySelectorAll('a[href]')).filter(a => visible(a) && !accName(a)).length;
    const btnNoName = Array.from(document.querySelectorAll('button,[role="button"]')).filter(b => visible(b) && !accName(b)).length;
    const inputs = Array.from(document.querySelectorAll('input,select,textarea')).filter(e => visible(e) && !/^(hidden|submit|button|reset|image)$/.test(e.type));
    const noLabel = inputs.filter(e => !((e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)) || e.closest('label') || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'))).length;
    const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).filter(visible).map(h => +h.tagName[1]);
    let skips = 0; for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 1) skips++;
    return { imgsNoAlt, linksNoName, btnNoName, inputsNoLabel: noLabel, headingSkips: skips, htmlLang: !!document.documentElement.lang };
  });

  // Anchor targets that exist on this page — lets the link checker verify
  // same-page #fragment links without refetching.
  out.anchors = safe('anchors', () => Array.from(document.querySelectorAll('[id], a[name]')).map(e => e.id || e.getAttribute('name')).slice(0, 3000));

  out.viewport = { w: VW, h: VH, dpr: devicePixelRatio };
  out.collectMs = Math.round(performance.now() - T0);
  return out;
})();
