/* State and motion instrumentation for the Aesthetic+ harness.
 *
 * Three jobs the Python side drives:
 *
 *   __apTag()            stamps every control and every section with a stable
 *                        id so Selenium can find the same element again after a
 *                        scroll, a resize or a re-render.
 *   __apStyle(id)        reads back the design-relevant computed style of one
 *                        tagged element. Called before and after a real hover /
 *                        focus so the DIFFERENCE is measured, not assumed.
 *   __apSample()         one frame of the scroll timeline: where every section
 *                        is and what it currently looks like. Called at a dozen
 *                        scroll positions; the differences between frames are
 *                        the site's actual section transitions.
 */
(function () {
  if (window.__apTag) return;
  var D = document, W = window;
  function safe(fn, d) { try { var v = fn(); return v === undefined ? d : v; } catch (e) { return d; } }
  function n(v) { var x = parseFloat(v); return isFinite(x) ? Math.round(x * 1000) / 1000 : null; }
  function clip(s, k) { s = String(s || ''); return s.length > k ? s.slice(0, k) : s; }
  function vis(el) {
    return safe(function () {
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      var cs = W.getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    }, false);
  }

  var CTRL = 'button,[role="button"],a[class*="btn"],a[class*="button"],a[class*="cta"],input[type="submit"],input[type="button"],summary,[role="tab"]';

  /* Sections only. Controls are stamped by collect.js as it counts them, so
     data-ap-ctrl="N" is always controls[N] of the collected page — one
     numbering shared by the measurement and the state capture. */
  W.__apTag = function () {
    var sections = 0;
    safe(function () {
      var main = D.querySelector('main') || D.body;
      var kids = Array.prototype.slice.call(main.children);
      if (kids.length < 3) kids = Array.prototype.slice.call(D.querySelectorAll('section,[class*="section"],[data-section]')).slice(0, 60);
      for (var i = 0; i < kids.length && sections < 40; i++) {
        var el = kids[i];
        if (!el || el.nodeType !== 1) continue;
        var r = el.getBoundingClientRect();
        if (r.height < 120 || r.width < W.innerWidth * 0.5) continue;
        el.setAttribute('data-ap-sec', String(sections++));
      }
    });
    return { sections: sections, controls: safe(function () { return D.querySelectorAll('[data-ap-ctrl]').length; }, 0) };
  };

  function styleOf(el) {
    var cs = W.getComputedStyle(el), r = el.getBoundingClientRect();
    return {
      bg: cs.backgroundColor, fg: cs.color, border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
      radius: cs.borderTopLeftRadius, shadow: clip(cs.boxShadow, 90), transform: clip(cs.transform, 90),
      opacity: n(cs.opacity), filter: clip(cs.filter, 60), scale: clip(cs.scale, 30), translate: clip(cs.translate, 40),
      outline: cs.outlineWidth + ' ' + cs.outlineStyle + ' ' + cs.outlineColor, outlineOffset: cs.outlineOffset,
      textDecoration: clip(cs.textDecorationLine + ' ' + cs.textDecorationColor + ' ' + cs.textDecorationThickness, 60),
      letterSpacing: cs.letterSpacing, weight: cs.fontWeight, cursor: cs.cursor,
      transition: cs.transitionDuration === '0s' ? '' : clip(cs.transitionProperty + ' ' + cs.transitionDuration + ' ' + cs.transitionTimingFunction, 110),
      w: Math.round(r.width), h: Math.round(r.height)
    };
  }

  W.__apStyle = function (id) {
    var el = D.querySelector('[data-ap-ctrl="' + id + '"]');
    if (!el) return null;
    return styleOf(el);
  };
  W.__apPseudo = function (id) {
    var el = D.querySelector('[data-ap-ctrl="' + id + '"]');
    if (!el) return null;
    var out = {};
    ['::before', '::after'].forEach(function (p) {
      var cs = safe(function () { return W.getComputedStyle(el, p); }, null);
      if (!cs || cs.content === 'none' || !cs.content) return;
      out[p] = { content: clip(cs.content, 40), bg: cs.backgroundColor, w: cs.width, h: cs.height,
        transform: clip(cs.transform, 60), transition: clip(cs.transitionProperty + ' ' + cs.transitionDuration, 70), position: cs.position };
    });
    return out;
  };

  /* One frame of the scroll timeline. */
  W.__apSample = function () {
    var y = W.scrollY || D.documentElement.scrollTop || 0;
    var secs = [];
    safe(function () {
      var els = D.querySelectorAll('[data-ap-sec]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i], cs = W.getComputedStyle(el), r = el.getBoundingClientRect();
        // Progress of this section through the viewport: -1 fully below, 0 at
        // the top edge, 1 fully above. The x-axis of a scroll-linked animation.
        var progress = Math.round(((W.innerHeight - r.top) / (W.innerHeight + r.height)) * 1000) / 1000;
        secs.push({
          id: +el.getAttribute('data-ap-sec'), top: Math.round(r.top), h: Math.round(r.height), progress: progress,
          opacity: n(cs.opacity), transform: clip(cs.transform, 80), clip: cs.clipPath === 'none' ? '' : clip(cs.clipPath, 60),
          filter: cs.filter === 'none' ? '' : clip(cs.filter, 50), bg: cs.backgroundColor, pos: cs.position,
          // The first animating child is usually where the reveal actually lives.
          child: safe(function () {
            var kid = el.querySelector('h1,h2,h3,img,figure,[class*="reveal"],[class*="fade"],[data-aos],[data-scroll]');
            if (!kid) return null;
            var kc = W.getComputedStyle(kid), kr = kid.getBoundingClientRect();
            return { sel: kid.tagName.toLowerCase(), opacity: n(kc.opacity), transform: clip(kc.transform, 80),
              filter: kc.filter === 'none' ? '' : clip(kc.filter, 40), top: Math.round(kr.top),
              transition: kc.transitionDuration === '0s' ? '' : clip(kc.transitionProperty + ' ' + kc.transitionDuration + ' ' + kc.transitionTimingFunction, 100) };
          }, null)
        });
      }
    });
    var fixed = safe(function () {
      var out = [];
      var els = D.querySelectorAll('header,nav,[class*="header"],[class*="nav"]');
      for (var i = 0; i < els.length && out.length < 6; i++) {
        var el = els[i], cs = W.getComputedStyle(el), r = el.getBoundingClientRect();
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
        out.push({ sel: el.tagName.toLowerCase(), top: Math.round(r.top), h: Math.round(r.height), bg: cs.backgroundColor,
          backdrop: cs.backdropFilter === 'none' ? '' : clip(cs.backdropFilter, 40), shadow: clip(cs.boxShadow, 60),
          transform: clip(cs.transform, 50), opacity: n(cs.opacity) });
      }
      return out;
    }, []);
    return { y: y, vh: W.innerHeight, docH: D.documentElement.scrollHeight, sections: secs, chrome: fixed,
      bodyBg: safe(function () { return W.getComputedStyle(D.body).backgroundColor; }, ''),
      htmlBg: safe(function () { return W.getComputedStyle(D.documentElement).backgroundColor; }, '') };
  };

  /* Rect of one tagged section, for element screenshots. */
  /* A section as collect.js numbered it (data-ap-col), for the crops. */
  W.__apColRect = function (id) {
    var el = D.querySelector('[data-ap-col="' + id + '"]');
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left + (W.scrollX || 0)), y: Math.round(r.top + (W.scrollY || 0)), w: Math.round(r.width), h: Math.round(r.height) };
  };
  W.__apSecRect = function (id) {
    var el = D.querySelector('[data-ap-sec="' + id + '"]');
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left + (W.scrollX || 0)), y: Math.round(r.top + (W.scrollY || 0)), w: Math.round(r.width), h: Math.round(r.height) };
  };
  return true;
})();
