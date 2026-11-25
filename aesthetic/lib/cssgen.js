// Compiling the chosen design into CSS.
//
// The six agents do not describe a design in prose and leave the rest to
// taste — they specify it: "#b50839 fill, #ffffff label, radius 0, 1.5px
// stroke", "hover: fill #99062f, label translates -2px, 160ms". Everything a
// developer would need is in there, and the job of this file is to lose none of
// it on the way to a stylesheet.
//
// The previous approach read those strings for KEYWORDS — "does it say
// outline?" — and then applied a house style. That is why a primary button
// specified at radius 0 came out at 10px and a destructive variant specified as
// a stroke came out as a red fill: the design was being approximated rather
// than implemented. This file parses the values instead, and only falls back to
// a sensible default for a field the option genuinely did not state.
//
// Everything here is deterministic. No model is asked what a value should be;
// the models already said.
'use strict';

const HEX = /#[0-9a-fA-F]{3,8}\b/;
const HEX_G = /#[0-9a-fA-F]{3,8}\b/g;
const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
const txt = v => String(v == null ? '' : v);
const slug = v => txt(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* The first number in a string, which is almost never the same as "every digit
   in a string" — "16px/600" is a 16px font, not a 16600px one. */
function num(v, dflt = null) {
  const m = /-?\d*\.?\d+/.exec(txt(v));
  return m ? parseFloat(m[0]) : dflt;
}

/* A length written any of the ways a designer writes one. */
function len(v, dflt = null) {
  const s = txt(v).trim();
  if (!s) return dflt;
  const m = /(-?\d*\.?\d+)\s*(px|rem|em|%|ch|vw|vh)/.exec(s);
  if (m) return m[0].replace(/\s+/g, '');
  const n = num(s);
  return n == null ? dflt : `${n}px`;
}

/* ---------------------------------------------------------------- colour --
   A hex that appears immediately before a word, which is how these specs are
   written: "#b50839 fill", "#ffffff label", "1.5px #b50839 stroke". */
/* The inline (horizontal) padding out of a CSS padding shorthand, read as CSS
   reads it — 1 value: all sides; 2+: the second is inline. Anything after a
   comma, semicolon or bracket is a designer's note ("0 30px, optical +2px left
   when arrow present"); its numbers are not the padding. */
function padInline(v) {
  const head = txt(v).replace(/\([^)]*\)/g, '').split(/[,;]/)[0];
  const m = head.match(/\d*\.?\d+/g);
  if (!m) return null;
  const n = m.map(parseFloat);
  // 4 values are top right bottom left: an optical bias makes them differ, and
  // the larger side is the padding the label needs.
  const x = n.length >= 4 ? Math.max(n[1], n[3]) : n.length >= 2 ? n[1] : n[0];
  return x > 0 ? x : null;
}

function hexBefore(text, words) {
  const s = txt(text);
  for (const w of words) {
    const at = new RegExp(`\\b${w}\\b`, 'i').exec(s);
    if (!at) continue;
    const before = s.slice(Math.max(0, at.index - 40), at.index);
    const hits = before.match(HEX_G);
    if (hits && hits.length) return hits[hits.length - 1];
  }
  return null;
}
function saysNo(text, word) {
  return new RegExp(`\\b(no|none|without|zero)\\s+${word}\\b`, 'i').test(txt(text))
    || new RegExp(`\\b${word}\\s*:?\\s*(none|0)\\b`, 'i').test(txt(text));
}

/* ------------------------------------------------------------ one variant --
   Resolved from the structured specimen first — the agents now emit one per
   variant, with the fields already separated — and from the prose only for
   whatever the specimen left out. */
function resolveVariant(variant, { specimen = {}, anatomy = {}, roles = {}, sizes = {} } = {}) {
  const name = txt(variant.variant || variant.level || specimen.variant || 'primary');
  const appearance = `${txt(variant.appearance)} ${txt(variant.use)}`;
  const sp = obj(specimen);

  const kind = (() => {
    const n = name.toLowerCase();
    if (/destruct|danger|delete/.test(n)) return 'destructive';
    if (/quiet|text|link|tertiary/.test(n)) return 'quiet';
    if (/second|outline|ghost|stroke/.test(n)) return 'outline';
    if (/icon/.test(n)) return 'icon';
    if (/toggle/.test(n)) return 'toggle';
    return 'solid';
  })();

  // fill
  let fill = sp.fill && sp.fill !== 'none' ? (HEX.exec(sp.fill) || [sp.fill])[0] : null;
  if (!fill) fill = hexBefore(appearance, ['fill', 'background', 'ground']);
  if (!fill && saysNo(appearance, 'fill')) fill = 'transparent';
  if (!fill && /\btransparent\s+fill\b/i.test(appearance)) fill = 'transparent';
  if (!fill) fill = (kind === 'solid') ? (roles.accent || 'var(--ap-ink)') : 'transparent';

  // label colour
  let ink = sp.ink ? (HEX.exec(sp.ink) || [sp.ink])[0] : null;
  if (!ink) ink = hexBefore(appearance, ['label', 'text', 'ink', 'type']);
  if (!ink) ink = fill === 'transparent' ? (roles.ink || 'var(--ap-ink)') : (roles['accent-ink'] || '#fff');

  // stroke
  let stroke = null;
  if (sp.stroke && sp.stroke !== 'none') stroke = txt(sp.stroke).trim();
  else if (!saysNo(appearance, 'stroke') && !saysNo(appearance, 'border')) {
    const m = /(\d*\.?\d+\s*px)\s+(#[0-9a-fA-F]{3,8})\s*(?:solid\s*)?(?:stroke|border|outline)/i.exec(appearance)
      || /(?:stroke|border)\s*:?\s*(\d*\.?\d+\s*px)\s+(#[0-9a-fA-F]{3,8})/i.exec(appearance);
    if (m) stroke = `${m[1].replace(/\s+/g, '')} ${m[2]}`;
  }
  if (!stroke && (kind === 'outline' || kind === 'icon')) stroke = `1.5px ${ink}`;

  // radius — "radius 0" means 0, and 0 is not missing
  let radius = sp.shape ? shapeRadius(sp.shape) : null;
  if (radius == null) {
    const m = /\bradius\s*:?\s*(\d*\.?\d+)\s*(px)?/i.exec(appearance);
    if (m) radius = `${parseFloat(m[1])}px`;
  }
  if (radius == null && anatomy.radius_px != null) radius = `${num(anatomy.radius_px, 8)}px`;
  if (radius == null) radius = 'var(--btn-radius)';

  const shadow = sp.shadow && sp.shadow !== 'none' ? txt(sp.shadow)
    : saysNo(appearance, 'shadow') ? 'none' : null;

  const underline = kind === 'quiet' || /underline/i.test(`${appearance} ${sp.shape || ''}`);
  const underlineColour = hexBefore(appearance, ['underline']) || null;

  /* A square BUTTON (fixed width, no side padding) is an icon button. The
     specimen's shape "square" means square CORNERS — radius 0, handled by
     SHAPES — and reading it as a square box squeezed every labelled button of
     that design into a 52px tile that cut its label off. Only an icon-only
     variant, or prose that says the button itself is square, is one. */
  const square = kind === 'icon' || /\bsquare\s+(icon|button|tile)\b|\bicon.only\b|\b1\s*[:x×]\s*1\b/i.test(appearance);
  const size = num(/(\d+)\s*[x×]\s*(\d+)\s*px/i.exec(appearance)?.[1], null);

  /* A variant is an APPEARANCE. Its size is the anatomy's (.btn, owned by the
     CTA option) or a size modifier's (.btn--sm/--md/--lg, from the button
     option's scale). Copying the md size onto every variant overrode the
     anatomy the user chose — a 52px CTA rendered at the 44px md height. */
  void sizes;
  return { name, key: slug(name), kind, fill, ink, stroke, radius, shadow, underline, underlineColour, square, size,
    padX: null, height: null, font: null };
}

const SHAPES = { pill: '999px', rounded: null, square: '0px', 'cut-corner': '0px', circle: '50%', underline: '0px' };
const shapeRadius = shape => (SHAPES[txt(shape).toLowerCase()] !== undefined ? SHAPES[txt(shape).toLowerCase()] : null);

function variantCSS(v) {
  const decls = [];
  decls.push(`background: ${v.fill}`);
  decls.push(`color: ${v.ink}`);
  if (v.radius) decls.push(`border-radius: ${v.radius}`);
  if (v.stroke) decls.push(`box-shadow: inset 0 0 0 ${v.stroke}`);
  else if (v.shadow && v.shadow !== 'none') decls.push(`box-shadow: ${v.shadow}`);
  else decls.push('box-shadow: none');
  if (v.underline) {
    decls.push('padding-inline: 2px');
    decls.push('text-decoration: underline');
    decls.push('text-underline-offset: 4px');
    decls.push('text-decoration-thickness: 2px');
    if (v.underlineColour) decls.push(`text-decoration-color: ${v.underlineColour}`);
  }
  if (v.square) {
    decls.push(`inline-size: ${v.size ? v.size + 'px' : 'var(--btn-h)'}`);
    decls.push('padding-inline: 0');
  }
  if (v.padX != null && !v.underline && !v.square) decls.push(`padding-inline: ${v.padX}px`);
  if (v.height != null) decls.push(`min-block-size: ${v.height}px`);
  if (v.font != null) decls.push(`font-size: ${v.font}px`);
  return `.btn--${v.key} {\n${decls.map(d => '  ' + d + ';').join('\n')}\n}`;
}

/* ----------------------------------------------------------- the states --
   "fill #99062f; label translates -2px; shadow 0 6px 16px rgba(...)" is a list
   of declarations written in English. Each clause is read for the one thing it
   changes; a clause nobody can parse is emitted as a comment rather than
   dropped, so the developer can see what was asked for. */
const STATE_SELECTOR = {
  rest: '', hover: ':hover', 'focus-visible': ':focus-visible', focus: ':focus-visible',
  active: ':active', pressed: ':active', disabled: ':disabled,.btn[aria-disabled=true]',
  loading: '.is-loading', selected: '[aria-pressed=true]'
};

function stateCSS(state, { base = '.btn' } = {}) {
  const key = txt(state.state).toLowerCase().trim();
  const sel = STATE_SELECTOR[key];
  if (sel === undefined) return '';
  const change = txt(state.change);
  const decls = [];
  const unread = [];

  for (const clause of change.split(/[;,](?![^(]*\))/)) {
    const c = clause.trim();
    if (!c) continue;
    let done = false;

    const fill = hexBefore(c, ['fill', 'background', 'ground']) || (/^fill\s*:?\s*(#[0-9a-fA-F]{3,8})/i.exec(c) || [])[1];
    if (fill) { decls.push(`background: ${fill}`); done = true; }

    const ink = hexBefore(c, ['label', 'text', 'ink']);
    if (ink) { decls.push(`color: ${ink}`); done = true; }

    const shadow = /shadow\s*:?\s*((?:inset\s+)?-?[\d.]+(?:px)?(?:\s+-?[\d.]+(?:px)?){1,3}[^;]*)/i.exec(c);
    if (shadow) { decls.push(`box-shadow: ${shadow[1].trim()}`); done = true; }

    const outline = /(\d*\.?\d+\s*px)\s+(solid\s+)?(#[0-9a-fA-F]{3,8})[^,;]*outline/i.exec(c)
      || /outline\s*:?\s*(\d*\.?\d+\s*px)\s+(solid\s+)?(#[0-9a-fA-F]{3,8})/i.exec(c);
    if (outline) { decls.push(`outline: ${outline[1].replace(/\s+/g, '')} solid ${outline[3]}`); done = true; }
    const offset = /(\d*\.?\d+\s*px)\s+offset/i.exec(c);
    if (offset) { decls.push(`outline-offset: ${offset[1].replace(/\s+/g, '')}`); done = true; }

    const translate = /translate(?:s|Y)?\s*\(?\s*(-?\d*\.?\d+\s*px)\s*\)?/i.exec(c);
    if (translate && /label|button|it|translate/i.test(c)) {
      decls.push(`transform: translateY(${translate[1].replace(/\s+/g, '')})`); done = true;
    }

    const pct = /(\d{1,3})\s*%\s*opacity|opacity\s*:?\s*(\d{1,3})\s*%/i.exec(c);
    const frac = /opacity\s*:?\s*(0?\.\d+)/i.exec(c);
    if (pct || frac) {
      const v = pct ? parseFloat(pct[1] || pct[2]) / 100 : parseFloat(frac[1]);
      decls.push(`opacity: ${Math.max(0, Math.min(1, v))}`); done = true;
    }

    if (/not-allowed/i.test(c)) { decls.push('cursor: not-allowed'); done = true; }
    if (!done && saysNo(c, 'shadow')) { decls.push('box-shadow: none'); done = true; }
    if (/underline/i.test(c) && /\bgains?\b|\badds?\b/i.test(c)) { decls.push('text-decoration: underline'); done = true; }

    if (!done) unread.push(c);
  }

  if (!decls.length && !unread.length) return '';
  const ms = num(state.ms ?? state.duration_ms, null);
  if (ms && key !== 'rest' && key !== 'disabled') decls.unshift(`transition-duration: ${ms}ms`);
  const selectors = sel
    ? sel.split(',').map(x => { const f = x.trim(); return /^[:[.]/.test(f) && !f.startsWith('.btn') ? `${base}${f}` : f.startsWith('.') ? f : `${base}${f}`; }).join(',\n')
    : base;
  return `${unread.length ? `/* ${key}: not expressible in CSS alone — ${unread.join('; ')} */\n` : ''}`
    + (decls.length ? `${selectors} {\n${decls.map(d => '  ' + d + ';').join('\n')}\n}` : '');
}

/* ------------------------------------------------------------- the scales --
   A spacing scale with nine steps, a radius scale with four and three
   elevation levels are all part of the design. They were specified and then
   not emitted at all, which meant every gap in the built page was whatever the
   template happened to hardcode. */
function scaleTokens(aspects) {
  const out = [];
  const rhythm = obj(aspects.rhythm);
  const steps = arr(rhythm.steps).map(x => num(x)).filter(x => x != null);
  if (steps.length) {
    out.push('  /* The spacing scale. Every gap on the page is one of these. */');
    steps.forEach((px, i) => out.push(`  --space-${i + 1}: ${px}px;`));
  }
  for (const t of arr(rhythm.spaceTokens)) {
    if (t.token && t.px != null) out.push(`  --${slug(t.token)}: ${num(t.px)}px;${t.use ? ` /* ${txt(t.use).slice(0, 60)} */` : ''}`);
  }
  const depth = obj(obj(aspects.aesthetics).depth);
  const radii = arr(depth.radius_scale_px).map(x => num(x)).filter(x => x != null);
  if (radii.length) {
    out.push('  /* The radius scale. */');
    radii.forEach((px, i) => out.push(`  --radius-${i}: ${px}px;`));
  }
  const elev = arr(depth.elevation).filter(e => e && e.shadow);
  if (elev.length) {
    out.push('  /* Elevation. */');
    elev.forEach((e, i) => out.push(`  --elev-${e.level != null ? num(e.level, i) : i}: ${txt(e.shadow)};${e.use ? ` /* ${txt(e.use).slice(0, 50)} */` : ''}`));
  }
  const type = obj(aspects.type);
  const ramp = arr(type.steps);
  if (ramp.length) {
    out.push('  /* The type ramp, as tokens as well as classes. */');
    for (const s of ramp) {
      const size = s.clamp || (s.px ? `${s.px}px` : null);
      if (!size) continue;
      out.push(`  --type-${slug(s.token)}: ${size};`);
      if (s.weight) out.push(`  --weight-${slug(s.token)}: ${s.weight};`);
    }
  }
  return out;
}

/* The ramp as classes, and bound to the elements that should wear them. */
function typeCSS(aspects) {
  const ramp = arr(obj(aspects.type).steps);
  if (!ramp.length) return '';
  const rule = s => {
    const size = s.clamp || (s.px ? `${s.px}px` : null);
    if (!size) return '';
    const d = [`font-size: ${size}`];
    if (s.weight) d.push(`font-weight: ${s.weight}`);
    if (s.lineHeight) d.push(`line-height: ${s.lineHeight}`);
    if (s.tracking) d.push(`letter-spacing: ${/em|px/.test(txt(s.tracking)) ? s.tracking : s.tracking + 'em'}`);
    if (s.case && s.case !== 'none') {
      d.push(s.case === 'small-caps' ? 'font-variant-caps: small-caps' : `text-transform: ${s.case}`);
    }
    return `.t-${slug(s.token)} {\n${d.map(x => '  ' + x + ';').join('\n')}\n}`;
  };
  const mobile = ramp.filter(s => s.pxMobile).map(s => `  .t-${slug(s.token)} { font-size: ${s.pxMobile}px; }`).join('\n');
  return [ramp.map(rule).filter(Boolean).join('\n\n'),
    mobile ? `@media (max-width: 760px) {\n${mobile}\n}` : ''].filter(Boolean).join('\n\n');
}

/* Which ramp step each element wears. A ramp that exists but is never applied
   is a specification nobody implemented. */
function bindRamp(aspects) {
  const ramp = arr(obj(aspects.type).steps);
  if (!ramp.length) return '';
  const find = (want, avoid) => ramp.find(s => {
    const hay = `${s.token} ${s.use || ''}`;
    return want.test(hay) && !(avoid && avoid.test(hay));
  });
  const bySize = (lo, hi) => ramp.filter(s => s.px >= lo && s.px <= hi).sort((a, b) => b.px - a.px)[0];
  const pairs = [
    ['h1, .t-display', find(/display|hero|^xl|^h1\b/i) || bySize(48, 400)],
    ['h2', find(/^h2\b|heading|section/i, /h3|sub|small/i) || bySize(28, 47)],
    ['h3, h4', find(/^h3\b|sub-?head|small heading/i) || bySize(18, 27)],
    ['body, p, li', find(/^body\b|paragraph|prose|^base\b/i)],
    ['.stat b', find(/\bstat\b|metric|figure|counter/i, /hero|display/i)],
    ['.eyebrow, .media-credit, .sp-label', find(/caption|label|^small\b|eyebrow|meta/i)]
  ].filter(([, s]) => s);
  if (!pairs.length) return '';
  const statStep = (pairs.find(([sel]) => sel === '.stat b') || [])[1];
  const statVar = statStep ? `:root { --stat-size: var(--type-${slug(statStep.token)}); }\n\n` : '';
  /* The phone sizes come AFTER the bindings. Written before them (in the
     .t-* block) they lost to these rules — equal specificity, later wins — so
     no element ever took its specified phone size. */
  const phone = pairs.filter(([, s]) => s.pxMobile).map(([sel, s]) => `  ${sel} { font-size: ${s.pxMobile}px; }`);
  return statVar + '/* The ramp, bound to the elements that wear it. */\n'
    + pairs.map(([sel, s]) => `${sel} {\n  font-size: var(--type-${slug(s.token)});\n`
      + (s.weight ? `  font-weight: var(--weight-${slug(s.token)});\n` : '')
      + (s.lineHeight ? `  line-height: ${s.lineHeight};\n` : '')
      + (s.case && s.case !== 'none' && !/body|p, li/.test(sel) ? `  text-transform: ${s.case};\n` : '')
      + '}').join('\n\n')
    + (phone.length ? `\n\n@media (max-width: 760px) {\n${phone.join('\n')}\n}` : '');
}

/* ------------------------------------------------------------ the button --
   The whole component, compiled: the base, every variant at its own values,
   every size, and every state the option specified. */
/* The button, transcribed from the build specification.
 *
 * buildspec.js has already resolved every value — the anatomy, each variant,
 * each size, each state — and recorded where it came from. This writes that
 * out as CSS and decides nothing. It exists so there is exactly ONE place a
 * value is derived; the version below, which derives from the raw options, is
 * kept only for a document built before the spec existed.
 */
function buttonCSSFromSpec(spec, roles) {
  const b = obj(obj(spec.components).button);
  const an = obj(b.anatomy);
  const out = [];
  out.push(`:root {
  --btn-h: ${an.height}px;
  --btn-pad-x: ${an.padX}px;
  --btn-radius: ${an.radius}px;
  --btn-font: ${an.font}px;
  --btn-tap: ${an.tap}px;
}`);
  out.push(`/* The base. Every variant below changes only what its own
   specification changes — nothing here is a house style.${an.note ? `\n   ${an.note}.` : ''} */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-block-size: max(var(--btn-h), var(--btn-tap));
  padding-inline: var(--btn-pad-x);
  border: 0;
  border-radius: var(--btn-radius);
  font: inherit;
  font-size: var(--btn-font);
  font-weight: 600;
  line-height: 1;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  transition-property: background-color, color, box-shadow, transform, opacity, outline-color;
  transition-duration: 160ms;
  transition-timing-function: var(--ease, ease);
}`);

  const rest = arr(b.states).find(st => st.state === 'rest');
  if (rest && rest.css) out.push(`/* The resting appearance of the primary action, as specified. */\n${rest.css}`);

  const primary = arr(b.variants).find(v => v.kind === 'solid') || arr(b.variants)[0];
  if (primary) {
    out.push(`/* A button with no modifier is the primary one — that is what the
   hierarchy means. The modifier below is an alias for markup that says so. */
${variantCSS({ ...primary, key: 'is-base' }).replace('.btn--is-base', '.btn')}`);
  }
  for (const v of arr(b.variants)) out.push(variantCSS(v));

  for (const sz of arr(b.sizes)) {
    if (!sz.size) continue;
    const d = [];
    if (sz.height != null) d.push(`min-block-size: max(${sz.height}px, var(--btn-tap))`);
    if (sz.padX != null) d.push(`padding-inline: ${sz.padX}px`);
    if (sz.font != null) d.push(`font-size: ${sz.font}px`);
    if (d.length) out.push(`.btn--${sz.size} {\n${d.map(x => '  ' + x + ';').join('\n')}\n}`);
  }

  for (const st of arr(b.states)) {
    if (st.state === 'rest' || !st.css) continue;
    out.push(st.css);
  }
  const named = new Set(arr(b.states).map(st => st.state));
  if (!named.has('focus-visible') && !named.has('focus')) {
    out.push(`/* No focus state was specified, so the one the law requires is supplied. */
.btn:focus-visible {
  outline: 3px solid ${roles.accent || 'currentColor'};
  outline-offset: 3px;
}`);
  }
  return out.join('\n\n');
}

function buttonCSS(aspects, roles) {
  const cta = obj(aspects.cta);
  const buttons = obj(aspects.buttons);
  const anatomy = obj(cta.anatomy);
  const sizes = arr(buttons.sizes);
  const md = sizes.find(s => /md|medium|default/i.test(txt(s.size))) || sizes[0] || {};
  const specimens = arr(buttons.specimens);
  const variants = arr(buttons.variants).length ? arr(buttons.variants)
    : arr(cta.hierarchy).map(h => ({ variant: h.level, appearance: h.appearance, use: h.use }));

  // A parenthetical note after a shorthand is not part of it: "0 26px 0 28px
  // (2px optical left bias)" is 28px of horizontal padding, not 2px.
  const padLast = v => padInline(v);
  const h = num(anatomy.height, null) ?? num(md.height_px, 48);
  const padX = padLast(anatomy.padding) ?? num(md.padding_x_px, 24);
  const radius = num(anatomy.radius, 8);
  const font = num(md.font_px, null) ?? num(txt(anatomy.font).match(/\d+/), 16);

  const out = [];
  out.push(`:root {
  --btn-h: ${h}px;
  --btn-pad-x: ${padX}px;
  --btn-radius: ${radius}px;
  --btn-font: ${font}px;
  --btn-tap: ${num(anatomy.minTap, 44)}px;
}`);
  out.push(`/* The base. Every variant below changes only what its own
   specification changes — nothing here is a house style. */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-block-size: max(var(--btn-h), var(--btn-tap));
  padding-inline: var(--btn-pad-x);
  border: 0;
  border-radius: var(--btn-radius);
  font: inherit;
  font-size: var(--btn-font);
  font-weight: 600;
  line-height: 1;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  transition-property: background-color, color, box-shadow, transform, opacity, outline-color;
  transition-duration: 160ms;
  transition-timing-function: var(--ease, ease);
}`);

  const resolved = variants.map((v, i) => resolveVariant(v, {
    specimen: specimens.find(s => slug(s.variant) === slug(v.variant)) || (i === 0 ? obj(cta.specimen || cta.treatment) : {}),
    anatomy: { radius_px: anatomy.radius, height_px: h },
    roles,
    sizes: sizes.find(s => /md|medium|default/i.test(txt(s.size))) || md
  }));
  /* The resting appearance, folded into the base before any variant is written
     so that a variant can override it. */
  const rest = [...arr(cta.states), ...arr(buttons.states)].find(st => slug(st.state) === 'rest');
  if (rest) {
    const css = stateCSS(rest);
    if (css) out.push(`/* The resting appearance of the primary action, as specified. */\n${css}`);
  }

  const primary = resolved.find(v => v.kind === 'solid') || resolved[0];
  if (primary) {
    out.push(`/* A button with no modifier is the primary one — that is what the
   hierarchy means. The modifier below is an alias for markup that says so. */
${variantCSS({ ...primary, key: 'is-base' }).replace('.btn--is-base', '.btn')}`);
  }
  for (const v of resolved) out.push(variantCSS(v));

  for (const s of sizes) {
    const key = slug(s.size);
    if (!key) continue;
    const d = [];
    if (s.height_px != null) d.push(`min-block-size: max(${num(s.height_px)}px, var(--btn-tap))`);
    if (s.padding_x_px != null) d.push(`padding-inline: ${num(s.padding_x_px)}px`);
    if (s.font_px != null) d.push(`font-size: ${num(s.font_px)}px`);
    if (d.length) out.push(`.btn--${key} {\n${d.map(x => '  ' + x + ';').join('\n')}\n}`);
  }

  const states = [...arr(cta.states), ...arr(buttons.states)];
  const seen = new Set();
  for (const st of states) {
    const key = slug(st.state);
    if (!key || seen.has(key) || key === 'rest') continue;
    seen.add(key);
    const css = stateCSS(st);
    if (css) out.push(css);
  }
  if (!seen.has('focus-visible') && !seen.has('focus')) {
    out.push(`/* No focus state was specified, so the one the law requires is supplied. */
.btn:focus-visible {
  outline: 3px solid ${roles.accent || 'currentColor'};
  outline-offset: 3px;
}`);
  }
  return out.join('\n\n');
}

const rolesOf = aspects => Object.fromEntries(
  arr(obj(aspects.aesthetics).roles).filter(r => r.token && r.value)
    .map(r => [slug(r.token), (HEX.exec(r.value) || [r.value])[0]]));

module.exports = { padInline, scaleTokens, typeCSS, bindRamp, buttonCSS, buttonCSSFromSpec, resolveVariant, variantCSS, stateCSS, rolesOf, slug, num, len };
