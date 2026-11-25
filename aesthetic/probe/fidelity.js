/* Does the page actually look like the specification?
 *
 * The build spec carries, for every value the user chose, the selector and the
 * property it governs. This reads the COMPUTED style of those elements in a
 * real browser and compares. It is the difference between "the design was
 * implemented faithfully" as a claim and as a count.
 *
 * It is deliberately strict about colour and length and forgiving about nothing
 * else: a value that cannot be compared is reported as unchecked rather than
 * quietly counted as a match.
 *
 * Called as a function with the spec's `values` array.
 */
values => {
  const norm = {
    colour(v) {
      const s = String(v).trim();
      let m = /^#([0-9a-f]{3})$/i.exec(s);
      if (m) return [0, 1, 2].map(i => parseInt(m[1][i] + m[1][i], 16));
      m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
      if (m) return [0, 2, 4].map(i => parseInt(m[1].substr(i, 2), 16));
      m = /rgba?\(([^)]+)\)/i.exec(s);
      if (m) {
        const p = m[1].split(/[,\s/]+/).filter(Boolean).map(parseFloat);
        return p.length >= 3 ? [p[0], p[1], p[2]] : null;
      }
      return null;
    },
    length(v) {
      const s = String(v).trim();
      if (/^-?\d*\.?\d+px$/.test(s)) return parseFloat(s);
      if (/^-?\d*\.?\d+$/.test(s)) return parseFloat(s);
      return null;
    },
    number(v) { const n = parseFloat(String(v)); return isFinite(n) ? n : null; }
  };

  /* A specification describes a CLASS, not whichever element happens to be
     first on the page. Measuring `.btn` found the small header button and
     reported the design as wrong; measuring `.btn--quiet` found one sitting on
     an accent band, where it is correctly a different colour. So anything the
     spec marks with a probe is measured on a purpose-built element, placed on
     the page's own default ground, off-screen, and removed afterwards. */
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.style.cssText = 'position:absolute;left:-9999px;top:0;width:1200px;visibility:hidden';
  document.body.appendChild(stage);
  const probeFor = desc => {
    const [tag, ...classes] = String(desc).split('.');
    const el = document.createElement(tag || 'div');
    for (const c of classes) if (c) el.classList.add(c);
    el.textContent = 'Probe';
    stage.appendChild(el);
    return el;
  };

  const width = window.innerWidth;
  const appliesHere = v => {
    if (!v.at || v.at === 'all') return true;
    if (v.at === 'desktop') return width >= 1080;
    if (v.at === 'tablet') return width >= 760 && width < 1080;
    if (v.at === 'phone') return width < 760;
    if (v.at === 'wide') return width >= 760;
    return true;
  };

  const results = [];
  for (const v of values) {
    if (!v.selector || !v.property) continue;
    if (!appliesHere(v)) continue;

    // A custom property is read off the element it is declared on.
    const custom = v.property.startsWith('--');
    const el = v.probe ? probeFor(v.probe)
      : v.selector === ':root' ? document.documentElement
        : document.querySelector(v.selector);
    if (!el) { results.push({ ...v, status: 'absent', got: null, note: 'no element matches this selector on this page' }); continue; }

    const cs = getComputedStyle(el);
    const got = custom ? cs.getPropertyValue(v.property).trim() : cs.getPropertyValue(v.property);
    if (!got) { results.push({ ...v, status: 'unchecked', got: null, note: 'the browser reported no value' }); continue; }

    const wantC = norm.colour(v.value), gotC = norm.colour(got);
    if (wantC && gotC) {
      const same = wantC.every((x, i) => Math.abs(x - gotC[i]) <= 1);
      results.push({ ...v, status: same ? 'match' : 'differs', got, kind: 'colour' });
      continue;
    }
    /* getComputedStyle always resolves line-height to pixels, so a specified
       `1.1` has to be compared as a ratio of the element's own font size.
       Comparing it to "132px" reported twenty-five divergences that were not
       divergences. */
    if (v.property === 'line-height' && /^\d*\.?\d+$/.test(String(v.value).trim())) {
      const size = parseFloat(cs.fontSize);
      const ratio = /px$/.test(got) ? parseFloat(got) / size : parseFloat(got);
      const want = parseFloat(v.value);
      if (isFinite(ratio) && isFinite(want)) {
        results.push({ ...v, status: Math.abs(ratio - want) <= 0.03 ? 'match' : 'differs',
          got: `${got} (${ratio.toFixed(2)} at ${Math.round(size)}px)`, kind: 'ratio' });
        continue;
      }
    }
    const wantL = norm.length(v.value), gotL = norm.length(got);
    if (wantL != null && gotL != null) {
      // A min-block-size raised to the tap-target floor is the spec doing what
      // it says, not a divergence — so a value at or above the specified one
      // counts for the properties where the spec states a minimum.
      const floor = /^min-/.test(v.property);
      const same = floor ? gotL >= wantL - 0.5 : Math.abs(wantL - gotL) <= 0.5;
      results.push({ ...v, status: same ? 'match' : 'differs', got, kind: 'length' });
      continue;
    }
    const wantN = norm.number(v.value), gotN = norm.number(got);
    if (wantN != null && gotN != null && !/[a-z%]/i.test(String(v.value).replace(/^-?[\d.]+/, ''))) {
      results.push({ ...v, status: Math.abs(wantN - gotN) <= 0.02 ? 'match' : 'differs', got, kind: 'number' });
      continue;
    }
    // A clamp(), a font stack or a shorthand: compared as text, and reported as
    // unchecked when it cannot be compared honestly.
    const a = String(v.value).replace(/\s+/g, '').toLowerCase();
    const b = String(got).replace(/\s+/g, '').toLowerCase();
    if (a === b || b.includes(a) || a.includes(b)) results.push({ ...v, status: 'match', got, kind: 'text' });
    else results.push({ ...v, status: 'unchecked', got, kind: 'text', note: 'this value is not comparable to a computed style' });
  }

  stage.remove();

  const by = k => results.filter(r => r.status === k).length;
  return {
    page: location.pathname.split('/').pop(),
    width: window.innerWidth,
    checked: results.length,
    matched: by('match'),
    differs: by('differs'),
    absent: by('absent'),
    unchecked: by('unchecked'),
    divergences: results.filter(r => r.status === 'differs')
      .map(r => ({ path: r.path, selector: r.selector, property: r.property, want: r.value, got: r.got, kind: r.kind, at: r.at || 'all' }))
  };
}
