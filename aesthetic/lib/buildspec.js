// The build specification.
//
// Everything between the user's choices and the finished website used to be
// interpretation: the renderer looked at the chosen options and decided how to
// express them. Interpretation is where a design gets diluted — a radius
// becomes "about right", a state becomes "something on hover", a value nobody
// stated becomes a house style that nobody chose.
//
// This file removes the interpretation. It compiles the selections into ONE
// fully-resolved specification in which every value is final, every component
// has a complete rule set, every section pattern has an exact markup contract,
// and every behaviour names its trigger and its fallback. The renderers consume
// it; they no longer decide anything.
//
// Two properties make it trustworthy rather than merely large:
//
//   RESOLVED      Nothing is left to a default silently. Where the chosen
//                 options did not state a value, the spec records what was used
//                 instead and why, in `resolutions`. A reader can see exactly
//                 where their choice ran out and something else began.
//   CHECKABLE     Every value carries the element and property it governs, so
//                 the built page can be measured against the spec in a real
//                 browser and any divergence reported. "It matches the design"
//                 becomes a number instead of a claim.
'use strict';
const cssgen = require('./cssgen');

const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
const txt = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const hex = v => (HEX.exec(txt(v)) || [null])[0];
const px = (v, d = null) => { const n = cssgen.num(v, null); return n == null ? d : `${n}px`; };

/* A specification is built through this, so that every value records where it
   came from — the option a user chose, or a resolution this file made. */
function Spec() {
  const resolutions = [];
  const values = [];
  return {
    resolutions, values,
    /* A value the user chose. `where` is the CSS selector and property it will
       govern, which is what makes the fidelity check possible. */
    chose(path, value, { from, selector, property, note, at, probe } = {}) {
      if (value == null || value === '') return null;
      values.push({ path, value: txt(value), from: from || 'the chosen option', selector, property, note,
        at: at || 'all', probe: probe || null, resolved: false });
      return txt(value);
    },
    /* A value nobody chose. Recorded out loud. */
    resolve(path, value, reason, { selector, property, at, probe } = {}) {
      resolutions.push({ path, value: txt(value), reason });
      values.push({ path, value: txt(value), from: `resolved — ${reason}`, selector, property,
        at: at || 'all', probe: probe || null, resolved: true });
      return txt(value);
    }
  };
}

// ------------------------------------------------------------- the system --
function typeSpec(S, a) {
  const t = obj(a.type);
  /* The typographer gives the sizes; the editorial designer gives the leading.
     Looking only at the type option and then "resolving" a line-height is how a
     value the user chose gets thrown away — so the rhythm option's leading is
     matched to the ramp by role first. */
  const leading = arr(obj(a.rhythm).leading).filter(l => l.role && l.lineHeight);
  const leadFor = token => {
    const t2 = txt(token).toLowerCase();
    const hit = leading.find(l => {
      const role = txt(l.role).toLowerCase();
      if (role === t2) return true;
      if (/display|hero|numeral-hero|^xl/.test(t2) && /display|hero|h1/.test(role)) return true;
      if (/^h2|heading|section/.test(t2) && /^h2|heading/.test(role)) return true;
      if (/^h3|sub/.test(t2) && /^h3|sub/.test(role)) return true;
      if (/body|paragraph|prose|base/.test(t2) && /body|paragraph|prose/.test(role)) return true;
      if (/caption|label|small|eyebrow|meta/.test(t2) && /small|caption|label/.test(role)) return true;
      if (/stat|numeral|metric|figure/.test(t2) && /display|stat|numeral/.test(role)) return true;
      return false;
    });
    return hit ? { value: hit.lineHeight, why: txt(hit.why), from: `the rhythm option's leading for "${hit.role}"` } : null;
  };
  const families = arr(t.families).filter(f => f.family).map(f => ({
    role: txt(f.role) || 'body',
    family: txt(f.family),
    stack: txt(f.stack) || `${JSON.stringify(txt(f.family))}, system-ui, sans-serif`,
    weights: arr(f.weights).map(w => cssgen.num(w)).filter(Boolean),
    source: txt(f.source) || 'unstated',
    loading: /google/i.test(txt(f.source)) ? 'Google Fonts stylesheet, display=swap'
      : /self|woff|host/i.test(txt(f.source)) ? 'self-hosted woff2, preloaded, font-display: swap'
      : 'not stated — the stylesheet links Google Fonts and falls back to the stack above'
  }));
  if (!families.length) {
    S.resolve('type.families', 'system-ui', 'the chosen typography option named no family');
  }
  const display = families.find(f => /display|heading/i.test(f.role)) || families[0];
  const body = families.find(f => /body|text/i.test(f.role)) || display;

  const ramp = arr(t.steps).filter(s => s.token && (s.px || s.clamp)).map(s => ({
    token: cssgen.slug(s.token),
    desktop: s.clamp || px(s.px),
    mobile: s.pxMobile ? px(s.pxMobile) : null,
    weight: cssgen.num(s.weight, 400),
    lineHeight: s.lineHeight || (leadFor(s.token) || {}).value || null,
    lineHeightFrom: s.lineHeight ? 'the type option' : (leadFor(s.token) || {}).from || null,
    tracking: s.tracking ? (/em|px/.test(txt(s.tracking)) ? txt(s.tracking) : `${s.tracking}em`) : null,
    case: s.case && s.case !== 'none' ? txt(s.case) : null,
    use: txt(s.use),
    family: /display|hero|heading|numeral|stat/i.test(s.token) ? (display || {}).family : (body || {}).family
  }));
  for (const step of ramp) {
    /* Measured on a purpose-built element wearing the step's class: the ramp
       is a set of classes, and no page is obliged to use every one of them.
       Without a probe every step was reported "absent". A step with its own
       phone size is checked at that size below 760px, and at its desktop size
       above. */
    const probe = `div.t-${step.token}`;
    S.chose(`type.ramp.${step.token}`, step.desktop,
      { selector: `.t-${step.token}`, property: 'font-size', probe, at: step.mobile ? 'wide' : undefined });
    if (step.mobile) {
      S.chose(`type.ramp.${step.token}.phone`, step.mobile,
        { selector: `.t-${step.token}`, property: 'font-size', probe, at: 'phone' });
    }
    if (step.lineHeight) {
      S.chose(`type.ramp.${step.token}.line-height`, String(step.lineHeight),
        { from: step.lineHeightFrom, selector: `.t-${step.token}`, property: 'line-height', probe });
    } else {
      step.lineHeight = cssgen.num(S.resolve(`type.ramp.${step.token}.line-height`, step.weight >= 600 ? '1.15' : '1.5',
        'neither the type option nor the rhythm option gave a line-height for this step'), 1.5);
    }
  }
  return { families, display: display || null, body: body || null, ramp,
    scale: { method: txt(t.scale && t.scale.method), base: cssgen.num((t.scale || {}).base, 16), ratio: (t.scale || {}).ratio || null },
    bindings: cssgen.bindRamp(a) ? bindingTable(ramp) : [] };
}

/* Which element wears which step. The same matching cssgen uses, written out
   so the document states it rather than implying it. */
function bindingTable(ramp) {
  const find = (want, avoid) => ramp.find(s => want.test(`${s.token} ${s.use}`) && !(avoid && avoid.test(`${s.token} ${s.use}`)));
  return [
    ['h1, .t-display', find(/display|hero|^xl|^h1\b/i)],
    ['h2', find(/^h2\b|heading|section/i, /h3|sub|small/i)],
    ['h3, h4', find(/^h3\b|sub-?head|small heading/i)],
    ['body, p, li', find(/^body\b|paragraph|prose|^base\b/i)],
    ['.stat b', find(/\bstat\b|metric|figure|counter/i, /hero|display/i)],
    ['.eyebrow, .media-credit', find(/caption|label|^small\b|eyebrow|meta/i)]
  ].filter(([, s]) => s).map(([selector, s]) => ({ selector, token: s.token, size: s.desktop }));
}

function colourSpec(S, a, corrections = []) {
  const roles = arr(obj(a.aesthetics).roles).filter(r => r.token && hex(r.value)).map(r => ({
    token: cssgen.slug(r.token), value: hex(r.value), use: txt(r.use), on: txt(r.on), ratio: r.ratio || null
  }));
  for (const r of roles) {
    // A value compose had to correct for legibility is a resolution, said out loud.
    const fix = corrections.find(c => c.role === r.token);
    if (fix) S.resolve(`colour.${r.token}`, r.value, fix.why, { selector: ':root', property: `--ap-${r.token}` });
    else S.chose(`colour.${r.token}`, r.value, { selector: ':root', property: `--ap-${r.token}` });
  }
  const by = Object.fromEntries(roles.map(r => [r.token, r.value]));
  const need = ['surface', 'ink', 'accent', 'accent-ink', 'line'];
  for (const k of need) {
    if (by[k]) continue;
    const fallback = { surface: '#ffffff', ink: '#15171c', accent: by.ink || '#15171c',
      'accent-ink': '#ffffff', line: 'color-mix(in srgb, currentColor 14%, transparent)' }[k];
    by[k] = S.resolve(`colour.${k}`, fallback, 'the chosen aesthetic option did not name this role');
  }
  /* The grounds a section can sit on, and what every kind of text becomes on
     each. Stated explicitly because leaving it implicit is what produced
     1.00:1 text on an accent band. */
  const grounds = [
    { name: 'base', background: by.surface, ink: by.ink, muted: by['ink-muted'] || `color-mix(in srgb, ${by.ink} 62%, ${by.surface})`, rule: by.line, action: { fill: by.accent, ink: by['accent-ink'] } },
    { name: 'raised', background: by['surface-raised'] || `color-mix(in srgb, ${by.ink} 4%, ${by.surface})`, ink: by.ink, muted: by['ink-muted'] || `color-mix(in srgb, ${by.ink} 62%, ${by.surface})`, rule: by.line, action: { fill: by.accent, ink: by['accent-ink'] } },
    { name: 'ink', background: by.ink, ink: by.surface, muted: `color-mix(in srgb, ${by.surface} 76%, transparent)`, rule: `color-mix(in srgb, ${by.surface} 22%, transparent)`, action: { fill: by.surface, ink: by.ink } },
    { name: 'accent', background: by.accent, ink: by['accent-ink'], muted: `color-mix(in srgb, ${by['accent-ink']} 82%, transparent)`, rule: `color-mix(in srgb, ${by['accent-ink']} 28%, transparent)`, action: { fill: by['accent-ink'], ink: by.accent } }
  ];
  return { roles, by, grounds, dark: txt(obj(a.aesthetics).dark), texture: txt(obj(a.aesthetics).texture) };
}

function spaceSpec(S, a) {
  const r = obj(a.rhythm);
  const base = cssgen.num(r.base, null) || S.resolve('space.base', '8', 'the chosen rhythm option gave no spacing base');
  const steps = arr(r.steps).map(x => cssgen.num(x)).filter(Boolean);
  if (!steps.length) S.resolve('space.steps', '4, 8, 16, 24, 32, 48, 64, 96', 'the option gave a base but no scale');
  const comp = obj(obj(a.aesthetics).composition);
  const measure = cssgen.num(obj(r.measure).body_ch_desktop, null);
  return {
    base: cssgen.num(base, 8),
    steps: steps.length ? steps : [4, 8, 16, 24, 32, 48, 64, 96],
    container: cssgen.num(comp.container_px ?? comp.container, null)
      || S.resolve('space.container', '1180', 'no container width was specified'),
    gutter: cssgen.num(comp.gutter_px ?? comp.gutter, null)
      || S.resolve('space.gutter', '32', 'no gutter was specified'),
    section: null,   // filled by build(), which can see the resolved variables
    measure: measure || cssgen.num(S.resolve('space.measure', '66', 'no reading measure was specified'), 66),
    measureMobile: cssgen.num(obj(r.measure).body_ch_mobile, null),
    leading: arr(r.leading).map(l => ({ role: txt(l.role), value: l.lineHeight, why: txt(l.why) })).filter(l => l.value),
    densities: { tight: 0.52, normal: 1, generous: 1.45 }
  };
}

// --------------------------------------------------------- the components --
/* A component's specification is its complete rule set — not a description of
   it. Every property the renderer will set appears here with its final value,
   so the CSS is a transcription rather than an interpretation. */
function buttonSpec(S, a, colour) {
  const cta = obj(a.cta);
  const buttons = obj(a.buttons);
  const anatomy = obj(cta.anatomy);
  const sizes = arr(buttons.sizes);
  const md = sizes.find(s => /md|medium|default/i.test(txt(s.size))) || sizes[0] || {};
  /* "0 26px 0 28px (2px optical left bias for the arrow)" is a shorthand with a
     note after it. Taking the last number in the whole string gave 2px of
     horizontal padding instead of 28. */
  const padLast = v => cssgen.padInline(v);

  const height = cssgen.num(anatomy.height, null) ?? cssgen.num(md.height_px, null)
    ?? cssgen.num(S.resolve('button.height', '48', 'no button height was specified'), 48);
  const tap = cssgen.num(anatomy.minTap, 44);
  const padX = padLast(anatomy.padding) ?? cssgen.num(md.padding_x_px, null)
    ?? cssgen.num(S.resolve('button.padding-inline', '24', 'no horizontal padding was specified'), 24);
  const radius = cssgen.num(anatomy.radius, null)
    ?? cssgen.num(S.resolve('button.radius', '8', 'no corner radius was specified'), 8);
  const font = cssgen.num(md.font_px, null) ?? cssgen.num(txt(anatomy.font).match(/\d+/), 16);

  S.chose('button.height', `${Math.max(height, tap)}px`, { selector: '.btn', property: 'min-block-size', probe: 'button.btn' });
  S.chose('button.padding-inline', `${padX}px`, { selector: '.btn', property: 'padding-inline', probe: 'button.btn' });
  // Recorded after the variants resolve, because a variant that states its own
  // radius is what .btn actually renders at.
  S.chose('button.font-size', `${font}px`, { selector: '.btn', property: 'font-size', probe: 'button.btn' });

  const specimens = arr(buttons.specimens);
  const declared = arr(buttons.variants).length ? arr(buttons.variants)
    : arr(cta.hierarchy).map(h => ({ variant: h.level, appearance: h.appearance, use: h.use }));
  const variants = declared.map((v, i) => {
    const r = cssgen.resolveVariant(v, {
      specimen: specimens.find(sp => cssgen.slug(sp.variant) === cssgen.slug(v.variant)) || (i === 0 ? obj(cta.specimen) : {}),
      anatomy: { radius_px: radius, height_px: height },
      roles: colour.by,
      sizes: md
    });
    const probe = `button.btn.btn--${r.key}`;
    S.chose(`button.${r.key}.background`, r.fill, { selector: `.btn--${r.key}`, property: 'background-color', probe });
    S.chose(`button.${r.key}.color`, r.ink, { selector: `.btn--${r.key}`, property: 'color', probe });
    if (r.radius) S.chose(`button.${r.key}.radius`, r.radius, { selector: `.btn--${r.key}`, property: 'border-radius', probe });
    return { ...r, use: txt(v.use), contrast: v.ratio || v.contrast_ratio || null };
  });

  const states = [...arr(cta.states), ...arr(buttons.states)];
  const seen = new Set();
  const stateList = states.filter(st => {
    const k = cssgen.slug(st.state);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map(st => ({ state: cssgen.slug(st.state), change: txt(st.change), ms: cssgen.num(st.ms ?? st.duration_ms, null),
    easing: txt(st.easing), css: cssgen.stateCSS(st) }));
  if (!seen.has('focus-visible') && !seen.has('focus')) {
    S.resolve('button.state.focus-visible', `3px solid ${colour.by.accent}, 3px offset`,
      'no focus state was specified, and a control without a visible focus ring fails WCAG 2.4.7');
  }

  const effectiveRadius = cssgen.num((variants[0] || {}).radius, radius);
  S.chose('button.radius', `${effectiveRadius}px`,
    { selector: '.btn', property: 'border-radius', probe: 'button.btn',
      note: effectiveRadius !== radius ? `the CTA option asked for ${radius}px; the primary variant states ${effectiveRadius}px and a variant's own value wins` : undefined });

  return {
    anatomy: { height, tap, padX, radius: effectiveRadius, ctaRadius: radius, font,
      minBlockSize: `max(${height}px, ${tap}px)`,
      note: tap > height ? `the specified height of ${height}px is below the ${tap}px target minimum, so the rendered minimum is ${tap}px` : null },
    variants,
    sizes: sizes.map(s => ({ size: cssgen.slug(s.size), height: cssgen.num(s.height_px), padX: cssgen.num(s.padding_x_px),
      font: cssgen.num(s.font_px), minTarget: cssgen.num(s.minTarget ?? s.min_target_px, tap) })),
    states: stateList,
    markup: {
      element: 'button for an action, a[href] for a navigation',
      classes: '.btn plus one .btn--<variant> and optionally one .btn--<size>',
      content: 'a single text node; an icon is an <i class="sp-icon"> containing inline SVG with aria-hidden',
      aria: 'aria-disabled on a link that cannot be followed; aria-pressed on a toggle; no role attribute on a real button'
    }
  };
}

// ----------------------------------------------------------- the patterns --
/* The markup contract for every section pattern the renderer can build. This
   is the part that makes the HTML predictable: a developer reading it knows
   exactly what element, what classes and what children each section produces,
   before they open a single generated file. */
const PATTERNS = {
  hero: { element: 'section.section.hero', heading: 'h1',
    children: ['.wrap > .hero-grid', 'left: .eyebrow, h1[style="--hero-chars:N"], .lede, .btn-row', 'right: figure.media'],
    note: 'the only pattern that emits an h1; --hero-chars carries the longest word so the headline is fitted to the container' },
  stats: { element: 'section.section', heading: 'h2',
    children: ['.wrap > .sec-head', '.wrap > .stats > .stat > b + span'],
    note: 'each .stat is a container-query context so the figure can never exceed its own cell' },
  cards: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > .cards > article.card > .card-n + h3 + p'] },
  logos: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > .logos > span'] },
  quote: { element: 'section.section', heading: null, children: ['.wrap > .quote-grid > blockquote.pull > footer', '.quote-figure > figure.media'] },
  gallery: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > .gallery > figure.media'] },
  timeline: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > ol.timeline > li > div > h3 + p'],
    note: 'the step number is a CSS counter, not markup' },
  accordion: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > details.qa > summary + p'],
    note: 'native details/summary — no JavaScript, keyboard and screen-reader behaviour for free' },
  table: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > table.spec > thead > tr > th', 'tbody > tr > td'] },
  pricing: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > .tiers > .tier > .eyebrow + h2 + .tier-note + .btn'] },
  form: { element: 'section.section', heading: 'h2', children: ['.wrap > .split-grid', 'form.enquiry > label > input|textarea', 'form.enquiry > button.btn'],
    note: 'every control is wrapped in its own label — no placeholder-as-label' },
  band: { element: 'section.section.band', heading: 'h2', children: ['img.band-bg (optional)', '.wrap > h2 + .lede + .btn-row + .band-credit'],
    note: 'when a photograph is present the ground colour becomes a scrim over it so the type stays legible' },
  split: { element: 'section.section', heading: 'h2', children: ['.wrap > .split-grid > (.sec-head | figure.media)'],
    note: 'alternates side by index so two adjacent splits do not mirror each other' },
  editorial: { element: 'section.section', heading: 'h2', children: ['.wrap > .sec-head', '.wrap > .prose > p', 'figure.media (optional)'] }
};

function patternSpec(doc, colour) {
  const used = {};
  const sitegen = require('./sitegen');
  for (const page of doc.pages) {
    page.sections.slice().sort((a, b) => a.order - b.order).forEach((section, i) => {
      const d = sitegen.directed(doc, page, section);
      const kind = d.pattern || sitegen.patternOf(section, i);
      const row = used[kind] || (used[kind] = { ...(PATTERNS[kind] || { element: 'section.section', heading: 'h2' }), kind, instances: [] });
      row.instances.push({ page: page.key, section: section.key,
        ground: d.ground || (i % 3 === 2 ? 'raised' : 'base'),
        width: d.width || 'contained', density: d.space || 'normal',
        moment: d.emphasis === true || sitegen.momentOf(doc, page) === section.key });
    });
  }
  for (const row of Object.values(used)) {
    row.count = row.instances.length;
    row.grounds = [...new Set(row.instances.map(i => i.ground))];
  }
  return used;
}

// ---------------------------------------------------------- the behaviour --
function behaviourSpec(S, a) {
  const t = obj(a.transitions);
  const first = arr(t.transitions)[0] || {};
  const ms = cssgen.num(first.ms, null) ?? cssgen.num(S.resolve('motion.duration', '600', 'the chosen transition option gave no duration'), 600);
  const easing = txt(first.easing) || S.resolve('motion.easing', 'cubic-bezier(.22,.61,.36,1)', 'no easing curve was specified');
  const distance = cssgen.num(first.distance, null) ?? cssgen.num(S.resolve('motion.distance', '28', 'no travel distance was specified'), 28);

  return {
    sectionReveal: { technique: txt(first.technique) || 'rise', ms, easing, distance,
      primary: 'CSS scroll-driven animation — animation-timeline: view(), animation-range: entry 8% cover 32%',
      fallback: 'IntersectionObserver adds .is-visible once, then unobserves; without IntersectionObserver everything is shown immediately',
      noJs: 'the stylesheet shows everything; .js on <html> is what opts into hiding it first' },
    mediaEffects: arr(t.transitions).map(x => ({ between: txt(x.between), technique: txt(x.technique),
      ms: cssgen.num(x.ms, ms), easing: txt(x.easing) || easing })),
    reducedMotion: 'every animation and transition is reduced to 0.01ms and every revealed element is forced visible; clip-path is reset',
    modules: [{
      file: 'js/site.js',
      bytes: '~2 KB, no dependencies, no build step',
      purpose: 'the reveal fallback and the motion replay — nothing else',
      api: [
        'adds .js to <html> so the stylesheet knows scripting is available',
        'observeReveals() — one IntersectionObserver for the page, each element unobserved after it appears',
        'showEverything() — the no-support and reduced-motion path',
        '[data-replay-motion] — removes and re-adds the reveal classes across two animation frames to restart them, and toggles .show-effects to label each effect'
      ],
      events: ['click on [data-replay-motion]'],
      failureMode: 'if the script does not load the page is fully visible and fully usable'
    }],
    progressive: [
      'All content is in the HTML. No section, heading, image or link depends on JavaScript.',
      'The accordion is native details/summary.',
      'The form is a real form element; it has no submit handler because this is a design concept.',
      'Images use loading="lazy" and carry intrinsic width/height so nothing shifts as they arrive.'
    ]
  };
}

/* Where two chosen options specify the same thing differently.
 *
 * The CTA agent owns the primary action's anatomy and the Button agent owns the
 * system both of them live in, so the two can disagree about a radius or a
 * height — and both values were chosen by the user. Picking one silently is
 * exactly the dilution this file exists to prevent, so the disagreement is
 * recorded with which value is used and why. The rule is the same one the
 * variable merge uses: the aspect that OWNS the property wins.
 */
function findConflicts(a) {
  const out = [];
  const cta = obj(obj(a.cta).anatomy);
  const buttons = arr(obj(a.buttons).variants);
  const sizes = arr(obj(a.buttons).sizes);
  const md = sizes.find(s => /md|medium|default/i.test(txt(s.size))) || sizes[0] || {};

  const ctaRadius = cssgen.num(cta.radius, null);
  const primary = buttons[0];
  const statedRadius = primary && /radius\s*:?\s*(\d+)/i.exec(txt(primary.appearance));
  if (ctaRadius != null && statedRadius && cssgen.num(statedRadius[1], null) !== ctaRadius) {
    out.push({ property: 'border-radius on the primary action',
      values: [{ from: 'the CTA option', value: `${ctaRadius}px` }, { from: 'the button option', value: `${statedRadius[1]}px` }],
      used: `${statedRadius[1]}px`,
      why: 'a variant that states its own radius keeps it; the CTA anatomy supplies the radius only for variants that do not state one' });
  }
  const ctaHeight = cssgen.num(cta.height, null);
  const mdHeight = cssgen.num(md.height_px, null);
  if (ctaHeight != null && mdHeight != null && ctaHeight !== mdHeight) {
    out.push({ property: 'height of the medium button',
      values: [{ from: 'the CTA option', value: `${ctaHeight}px` }, { from: 'the button option', value: `${mdHeight}px` }],
      used: `${ctaHeight}px`,
      why: 'the CTA option owns the primary action, which is what .btn is; the button option\'s size scale applies to .btn--sm and .btn--lg' });
  }
  return out;
}

// --------------------------------------------------------------- assemble --
function build(doc) {
  const S = Spec();
  const a = doc.system.aspects || {};
  const type = typeSpec(S, a);
  const colour = colourSpec(S, a, doc.system.corrections || []);
  const space = spaceSpec(S, a);
  const vars = doc.system.vars || {};
  space.section = S.chose('space.section', vars['--ap-section-space'] || '96px',
    { selector: ':root', property: '--sec', at: 'desktop' }) || '96px';
  const button = buttonSpec(S, a, colour);
  const patterns = patternSpec(doc, colour);
  const behaviour = behaviourSpec(S, a);
  const conflicts = findConflicts(a);

  const breakpoints = [
    { at: '0–759px', name: 'phone', rules: [
      `container is the viewport less ${Math.max(16, Math.round(space.gutter * 0.7))}px of gutter`,
      'the hero stacks; every two-column grid becomes one column',
      'the navigation becomes a horizontally scrolling rail and the header action is hidden',
      type.ramp.filter(s => s.mobile).map(s => `${s.token} drops to ${s.mobile}`).join('; ') || 'the ramp is unchanged',
      space.measureMobile ? `the reading measure is ${space.measureMobile} characters` : 'the reading measure is unchanged'
    ].filter(Boolean) },
    { at: '760–1079px', name: 'tablet', rules: ['two-column grids keep two columns', 'section padding is unchanged', 'the card grid reflows on its own minimum, not on a breakpoint'] },
    { at: '1080px+', name: 'desktop', rules: [`container ${space.container}px`, `gutter ${space.gutter}px`, `section padding ${space.section}`] }
  ];

  const acceptance = [
    { check: 'Primary action', expect: `background ${(button.variants[0] || {}).fill}, radius ${button.anatomy.radius}px, at least ${button.anatomy.tap}px tall`, how: 'computed style on .btn' },
    { check: 'Body text contrast', expect: '4.5:1 or better on every ground', how: 'computed in the browser against the painted backdrop' },
    { check: 'Target size', expect: `every control at least ${button.anatomy.tap}px`, how: 'getBoundingClientRect on every a[href], button, input, select, textarea' },
    { check: 'Reading measure', expect: `${space.measure} characters, never above 85`, how: 'measured against a 50-character probe in the page' },
    { check: 'Type ramp', expect: type.bindings.map(b => `${b.selector} at ${b.size}`).join('; '), how: 'computed font-size per selector' },
    { check: 'No horizontal overflow', expect: 'scrollWidth equals clientWidth at 390, 768 and 1440', how: 'documentElement measurement at each width' },
    { check: 'Reduced motion', expect: 'no animation or transition runs', how: 'prefers-reduced-motion media query in css/motion.css' },
    { check: 'Without JavaScript', expect: 'every section, heading, image and link present and usable', how: 'the reveal is opt-in via the .js class' }
  ];

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    brand: doc.brand,
    chosen: doc.chosen,
    principle: (doc.render || {}).principle || '',
    system: { type, colour, space },
    components: { button },
    patterns,
    behaviour,
    breakpoints,
    acceptance,
    values: S.values,
    resolutions: S.resolutions,
    conflicts,
    counts: {
      values: S.values.length,
      chosen: S.values.filter(v => !v.resolved).length,
      resolved: S.resolutions.length,
      conflicts: conflicts.length,
      patterns: Object.keys(patterns).length,
      variants: button.variants.length,
      states: button.states.length
    }
  };
}

module.exports = { build, PATTERNS };
