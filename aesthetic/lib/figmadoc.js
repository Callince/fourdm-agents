// The Figma document.
//
// The same design document that becomes the website (lib/compose.js) is turned
// here into a BUILD PAYLOAD: a declarative tree of auto-layout frames, text and
// colour styles, components, and the prototype connections between pages. It is
// deliberately not pixel geometry — Figma's auto-layout does the arithmetic, so
// a frame described as "a vertical stack, 96px padding, 24px gap, fill width"
// comes out looking the same as the rendered page rather than approximately
// like it.
//
// Two things consume this payload:
//
//   figma-plugin/   a real Figma plugin shipped with the app. It fetches the
//                   payload from this server and builds the file natively:
//                   pages, desktop and phone frames, text styles, colour
//                   variables, button and card components, and ON_CLICK
//                   reactions so the pages are genuinely clickable in
//                   presentation mode.
//   the MCP route   Figma's own MCP server, where one is running and offers a
//                   write tool. lib/figma.js drives that.
//
// Why a plugin at all: Figma's REST API cannot create nodes. Anything that
// claims to "export to Figma" without a plugin is either writing SVG (which
// imports as flat artwork) or describing the design in a comment. The plugin is
// the only route that produces an editable, componentised, prototyped file.
'use strict';
const sitegen = require('./sitegen');

const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
/* The FIRST number in the string. Stripping every non-digit instead turned
   a button font of "16px/600" into 16600px. */
const num = (v, d) => { const n = parseFloat((/-?\d*\.?\d+/.exec(String(v == null ? '' : v)) || [''])[0]); return isFinite(n) ? n : d; };
const HEXV = /#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/i;
const hex = (v, d) => { const m = HEXV.exec(String(v == null ? '' : v)); return m ? m[0] : d; };
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

const DESKTOP = 1440, PHONE = 390;

/* The design system, resolved to the handful of values a Figma file needs.
   Everything downstream reads from this object, so a missing value is defaulted
   once, here, rather than in twenty places. */
function systemOf(doc) {
  const v = doc.system.vars || {};
  const a = doc.system.aspects || {};
  const role = t => {
    const r = ((a.aesthetics || {}).roles || []).find(x => x.token === t);
    return r ? hex(r.value, null) : null;
  };
  const C = {
    surface: role('surface') || hex(v['--ap-surface'], '#ffffff'),
    raised: role('surface-raised') || hex(v['--ap-surface-raised'], '#f4f4f6'),
    ink: role('ink') || hex(v['--ap-ink'], '#15171c'),
    muted: role('ink-muted') || hex(v['--ap-ink-muted'], '#5d6570'),
    accent: role('accent') || hex(v['--ap-accent'], '#2c6ef2'),
    accentInk: role('accent-ink') || hex(v['--ap-accent-ink'], '#ffffff'),
    line: role('line') || hex(v['--ap-line'], '#e2e4e9')
  };
  const fams = ((a.type || {}).families || []);
  const famFor = r => (fams.find(f => new RegExp(r, 'i').test(f.role)) || {}).family || '';
  const display = famFor('display|heading') || famFor('body') || 'Inter';
  const body = famFor('body|text') || display || 'Inter';

  const steps = ((a.type || {}).steps || []);
  const step = (re, dflt) => {
    const s = steps.find(x => new RegExp(re, 'i').test(x.token));
    return s ? { size: s.px || dflt.size, weight: s.weight || dflt.weight,
      lineHeight: s.lineHeight || dflt.lineHeight, tracking: num(s.tracking, dflt.tracking),
      case: s.case && s.case !== 'none' ? s.case : null, mobile: s.pxMobile || null } : { ...dflt };
  };
  const lead = r => { const l = ((a.rhythm || {}).leading || []).find(x => new RegExp(r, 'i').test(x.role)); return l ? l.lineHeight : null; };
  const T = {
    'display-1': step('display|hero|xl', { size: 72, weight: 700, lineHeight: lead('display') || 1.05, tracking: -0.025 }),
    'heading-2': step('^h2|heading-2|section', { size: 40, weight: 600, lineHeight: lead('h2|heading') || 1.15, tracking: -0.015 }),
    'heading-3': step('^h3|heading-3|sub', { size: 21, weight: 600, lineHeight: 1.3, tracking: 0 }),
    'lede': { size: 20, weight: 400, lineHeight: 1.5, tracking: 0 },
    'body': step('body|paragraph|base', { size: 17, weight: 400, lineHeight: lead('body') || 1.6, tracking: 0 }),
    'small': step('small|caption|label', { size: 13, weight: 500, lineHeight: 1.4, tracking: 0.02 }),
    'eyebrow': { size: 12, weight: 600, lineHeight: 1.3, tracking: 0.14, case: 'upper' },
    'stat': { size: 64, weight: 700, lineHeight: 1, tracking: -0.03 },
    'button': { size: num(((a.cta || {}).anatomy || {}).font, 16), weight: 600, lineHeight: 1, tracking: 0 }
  };
  const an = (a.cta || {}).anatomy || {};
  const sizes = ((a.buttons || {}).sizes || []);
  const md = sizes.find(s => /md|medium|default/i.test(s.size)) || sizes[0] || {};
  const B = {
    height: Math.max(num(an.height, 0), num(md.height, 0), num(v['--ap-btn-h'], 0), 48),
    padX: num(an.padding ? (an.padding.match(/\d+/g) || []).pop() : null, num(md.padX, num(v['--ap-btn-pad'], 26))),
    radius: num(an.radius, num(v['--ap-btn-radius'], 8)),
    variants: ((a.buttons || {}).variants || []).map(x => x.variant).slice(0, 4)
  };
  const comp = (a.aesthetics || {}).composition || {};
  return {
    colour: C, fonts: { display, body },
    text: T, button: B,
    radius: num(v['--ap-radius'], 12),
    container: num(comp.container, num(v['--ap-container'], 1180)),
    gutter: num(comp.gutter, num(v['--ap-gutter'], 32)),
    section: num(v['--ap-section-space'], 96),
    space: num(((a.rhythm || {}).base), 8),
    motion: { ms: num((((a.transitions || {}).transitions || [])[0] || {}).ms, 400) },
    // Headline sizes the design engine measured at 1440px, by headline text.
    fits: Object.fromEntries(Object.values((((doc.engine || {}).type || {}).fits) || {})
      .map(f => [String(f.text || '').trim().toLowerCase(), Math.round((f.used_px || [])[(f.used_px || []).length - 1] || 0)])
      .filter(([k, n]) => k && n > 0))
  };
}

/* The licensed photograph for a section, as the website has it on disk. */
function photoOf(doc, page, section) {
  const img = ((doc.images || {}).images || {})[`${page.key}/${section.key}`];
  if (!img || !img.file) {
    // The design engine's plate for this section, when it drew one.
    const drawn = ((doc.engine || {}).plates || {})[page.key + section.key];
    return drawn ? { file: drawn.file, alt: '', credit: 'Art-direction plate — replace with photography', plate: true } : null;
  }
  const credit = img.licence === 'cc0' || img.licence === 'pdm'
    ? `${img.title || 'Public domain image'} · ${img.licenceName || ''}`
    : `${img.title || 'Image'} by ${img.creator || 'unknown'} · ${img.licenceName || ''}`;
  return { file: String(img.file).replace(/^\/+/, ''), alt: clip(img.alt || section.name, 200), credit: clip(credit, 240) };
}

/* Every picture a payload references, once — what the plugin has to fetch. */
function assetsOf(pages) {
  const out = new Set();
  const walk = n => { if (!n) return; if (n.image) out.add(n.image); (n.children || []).forEach(walk); };
  for (const p of pages) for (const f of p.frames) (f.children || []).forEach(walk);
  return [...out];
}

// ----------------------------------------------------------- node helpers --
const F = (name, o = {}) => ({ t: 'frame', name, dir: 'v', gap: 0, w: 'fill', h: 'hug', children: [], ...o });
const T = (style, chars, o = {}) => ({ t: 'text', style, chars: clip(chars, 1200), w: 'fill', ...o });
const R = (name, o = {}) => ({ t: 'rect', name, ...o });
const SP = h => ({ t: 'rect', name: 'spacer', h, w: 'fill', fill: null, opacity: 0 });

/* A headline set at the chosen display size, capped so its longest word fits
   the space it is given — the same rule the website uses, so the two agree. */
function fitted(S, style, chars, o = {}) {
  const t = String(chars || '');
  const longest = Math.max(6, ...t.split(/\s+/).map(w => w.length));
  const room = o.maxWidth || (DESKTOP - S.gutter * 2);
  // The design engine's measurement at 1440px when it shaped this headline;
  // otherwise an estimate of the longest word.
  const measured = (S.fits || {})[t.trim().toLowerCase()];
  const max = measured || Math.floor(room / (longest * 0.58));
  const size = Math.min((S.text[style] || {}).size || 72, max);
  return T(style, t, { ...o, size });
}

function button(S, label, variant = 'primary', link) {
  return { t: 'button', name: `Button / ${variant}`, variant, label: clip(label, 40), link,
    h: S.button.height, padX: S.button.padX, radius: S.button.radius };
}

/* The section, as Figma frames. Deliberately the same classifier the website
   uses, so a section that is a stat row in the browser is a stat row in the
   file — a design document whose two halves disagree is worse than one half. */
function sectionNode(doc, S, page, section, i) {
  // The same art direction the website reads, so the Figma file composes the
  // page the same way: the same pattern, the same ground, the same moment.
  const D = sitegen.directed(doc, page, section);
  const kind = D.pattern || sitegen.patternOf(section, i);
  const C = S.colour;
  const inverted = D.ground ? (D.ground === 'ink' || D.ground === 'accent') : (kind === 'stats' || kind === 'band');
  const GROUND = { base: C.surface, raised: C.raised, ink: C.ink, accent: C.accent };
  const bg = D.ground ? (GROUND[D.ground] || C.surface)
    : (kind === 'stats' || kind === 'band' ? C.ink : (i % 3 === 2 ? C.raised : C.surface));
  const ink = inverted ? (D.ground === 'accent' ? C.accentInk : C.surface) : C.ink;
  const muted = inverted ? (D.ground === 'accent' ? C.accentInk : C.surface) : C.muted;
  /* The photograph the website uses for this section, when lib/images.js found
     one. The plate's gradient stays in the spec as the fallback the plugin
     paints if the picture cannot be fetched. */
  const photo = photoOf(doc, page, section);
  const P = (name, o, use = true) => R(photo && use ? 'Photo' : name, photo && use
    ? { ...o, plate: false, image: photo.file, alt: photo.alt, credit: photo.credit }
    : o);
  const pad = D.space === 'tight' ? 0.52 : D.space === 'generous' ? 1.45 : 1;
  const frameW = D.width === 'full' ? DESKTOP - S.gutter * 2 : D.width === 'wide' ? Math.min(1560, DESKTOP - S.gutter * 2) : S.container;
  const CP = sitegen.copyOf(section);
  const needsCopy = /\(?\bnew copy needed\b\)?/i.test(section.copy || '');
  const prose = sitegen.readableProse(needsCopy ? section.purpose : (CP.prose || section.purpose));
  const lede = D.sub || (CP.sub && CP.sub.length < 220 ? CP.sub : '') || prose.slice(0, 2).join(' ');
  const bullets = (D.items && D.items.length >= 2) ? D.items : (CP.items.length >= 2 ? CP.items : []);
  const headingText = D.headline || ((CP.headline && CP.headline.length < 60 && kind !== 'hero') ? CP.headline : section.name);
  const link = section.linksTo[0] || (doc.nav.cta ? doc.nav.cta.page : null);
  const cta = clip(page.primaryAction || (doc.content.cta || [])[0] || 'Get in touch', 40);

  const wrap = (children, o = {}) => F(`Section / ${section.name}${D.emphasis || sitegen.momentOf(doc, page) === section.key ? ' ★' : ''}`, {
    fill: bg, padding: [Math.round(S.section * pad), S.gutter, Math.round(S.section * pad), S.gutter], gap: S.space * 5,
    sectionKey: section.key, pattern: kind, note: D.note || '', ...o,
    children: [F('Container', { w: frameW, gap: S.space * 5, selfAlign: 'center', children })]
  });
  const head = (extra = []) => F('Head', { gap: S.space * 2, w: 'fill', children: [
    ...(section.presentToday === false ? [T('eyebrow', 'New section', { color: C.accent })] : []),
    T('heading-2', headingText, { color: ink, maxWidth: 820 }),
    ...(lede ? [T('lede', lede, { color: muted, maxWidth: 680 })] : []), ...extra] });

  switch (kind) {
    case 'hero':
      return wrap([F('Hero row', { dir: 'h', gap: S.space * 8, w: 'fill', align: 'center', children: [
        F('Hero copy', { gap: S.space * 2, w: 'fill', children: [
          T('eyebrow', doc.brand.category || doc.brand.name, { color: C.accent }),
          fitted(S, 'display-1', D.headline || CP.headline || (page.content && page.content.h1) || section.name, { color: ink, maxWidth: DESKTOP - S.gutter * 2 }),
          T('lede', D.sub || CP.sub || lede || doc.content.tagline, { color: muted, maxWidth: 560 }),
          SP(S.space * 2),
          F('Actions', { dir: 'h', gap: 14, h: 'hug', w: 'hug', children: [
            button(S, cta, 'primary', link),
            ...(doc.content.secondaryCta ? [button(S, doc.content.secondaryCta, 'secondary', section.linksTo[1])] : [])
          ] })
        ] }),
        P('Art direction plate', { w: 560, h: 420, radius: S.radius, gradient: [C.ink, C.accent], plate: true })
      ] })], { padding: [S.section * 1.2, S.gutter, S.section, S.gutter] });

    case 'stats': {
      const FIG = /^\s*([£$€]?\d[\d,.]*(?:%|\+|k|m|bn|x|hrs?|h|mins?)?)\s*[—–:-]?\s*(.*)$/i;
      const items = bullets.map(b => { const m = FIG.exec(b); return m && /\d/.test(m[1]) ? [m[1], m[2]] : null; }).filter(Boolean);
      const use = items.length >= 2 ? items.slice(0, 4) : [[doc.content.stat, doc.content.statLabel], ['100%', 'Of the brief, delivered']];
      return wrap([head(), F('Stats', { dir: 'h', gap: S.space * 6, w: 'fill', children: use.map(([n, l]) =>
        F('Stat', { gap: S.space, w: 'fill', children: [T('stat', n, { color: ink }), T('small', l || doc.content.statLabel, { color: muted })] })) })]);
    }

    case 'cards': {
      const items = bullets.length >= 2 ? bullets : (doc.content.sections || []).slice(0, 3);
      return wrap([head(), F('Cards', { dir: 'h', gap: S.space * 3, w: 'fill', align: 'stretch',
        children: items.slice(0, 4).map((x, j) => ({ t: 'card', name: `Card / ${j + 1}`, w: 'fill',
          index: String(j + 1).padStart(2, '0'),
          title: clip(String(x).split(/[:—–]/)[0], 60),
          body: clip(String(x).split(/[:—–]/).slice(1).join(' ') || prose[j + 1] || section.purpose, 180) })) })]);
    }

    case 'logos':
      return wrap([head(), F('Logos', { dir: 'h', gap: S.space * 7, w: 'fill', align: 'center',
        children: (bullets.length ? bullets : ['Client', 'Partner', 'Member']).slice(0, 6)
          .map(x => T('heading-3', clip(x, 24), { color: muted, w: 'hug' })) })]);

    case 'quote':
      return wrap([F('Quote row', { dir: 'h', gap: S.space * 8, w: 'fill', align: 'center', children: [
        F('Quote', { gap: S.space * 3, w: 'fill', children: [
          T('heading-2', `“${clip(CP.quotes[0] || lede, 220)}”`, { color: ink, maxWidth: 560 }),
          T('small', clip(CP.quotes[1] || bullets[1] || `Client, ${doc.brand.name}`, 60), { color: muted })] }),
        P('Portrait plate', { w: 300, h: 400, radius: S.radius, gradient: [C.accent, C.raised], plate: true })
      ] })]);

    case 'gallery':
      // Each gallery slot has its own photograph (page/section-N), as on the website.
      return wrap([head(), F('Gallery', { dir: 'h', gap: S.space * 1.5, w: 'fill', children: [0, 1, 2].map(j => {
        const ph = photoOf(doc, page, { ...section, key: `${section.key}-${j}` }) || (j === 0 ? photo : null);
        const plate = { w: 'fill', h: 280, radius: S.radius, gradient: [C.ink, C.accent] };
        return F('Item', { gap: S.space * 1.5, w: 'fill', children: [
          ph ? R('Photo', { ...plate, plate: false, image: ph.file, alt: ph.alt, credit: ph.credit }) : R('Plate', { ...plate, plate: true }),
          T('small', clip(bullets[j] || (doc.content.sections || [])[j] || 'Selected work', 60), { color: muted })] });
      }) })]);

    case 'timeline':
      return wrap([head(), F('Steps', { gap: 0, w: 'fill', children: (bullets.length >= 2 ? bullets : ['Discover', 'Define', 'Deliver', 'Reconcile']).slice(0, 5).map((x, j) =>
        F('Step', { dir: 'h', gap: S.space * 3, w: 'fill', padding: [S.space * 3, 0, S.space * 3, 0], borderTop: C.line, children: [
          T('small', String(j + 1).padStart(2, '0'), { color: C.accent, w: 62 }),
          F('Step copy', { gap: S.space, w: 'fill', children: [
            T('heading-3', clip(String(x).split(/[:—–]/)[0], 54), { color: ink }),
            T('body', clip(String(x).split(/[:—–]/).slice(1).join(' ') || prose[1] || section.purpose, 220), { color: muted, maxWidth: 620 })] })] })) })]);

    case 'accordion':
      return wrap([head(), F('Questions', { gap: 0, w: 'fill', children: (bullets.length ? bullets : ['What does it cost?', 'How long does it take?']).slice(0, 5).map(x =>
        F('Row', { dir: 'h', gap: S.space * 2, w: 'fill', padding: [S.space * 2.5, 0, S.space * 2.5, 0], borderTop: C.line, align: 'center', children: [
          T('heading-3', clip(String(x).split(/[:?]/)[0] + (/\?$/.test(String(x).trim()) ? '?' : ''), 90), { color: ink, w: 'fill' }),
          T('heading-3', '+', { color: C.accent, w: 'hug' })] })) })]);

    case 'table':
      return wrap([head(), F('Table', { gap: 0, w: 'fill', children: [
        F('Head row', { dir: 'h', gap: S.space * 2, w: 'fill', padding: [S.space * 1.5, 0, S.space * 1.5, 0], borderTop: C.line, children: [
          T('eyebrow', 'Item', { color: muted, w: 'fill' }), T('eyebrow', 'Detail', { color: muted, w: 'fill' })] }),
        ...(bullets.length ? bullets : (doc.content.sections || []).slice(0, 4)).map(x =>
          F('Row', { dir: 'h', gap: S.space * 2, w: 'fill', padding: [S.space * 2, 0, S.space * 2, 0], borderTop: C.line, children: [
            T('body', clip(String(x).split(/[:—–]/)[0], 60), { color: ink, w: 'fill' }),
            T('body', clip(String(x).split(/[:—–]/).slice(1).join(' ') || '—', 120), { color: muted, w: 'fill' })] }))] })]);

    case 'pricing':
      return wrap([head(), F('Tiers', { dir: 'h', gap: S.space * 2.5, w: 'fill', align: 'stretch',
        children: (bullets.length >= 2 ? bullets : ['Starter', 'Studio', 'Enterprise']).slice(0, 3).map((x, j) =>
          F(`Tier / ${j + 1}`, { w: 'fill', gap: S.space * 2, fill: C.surface, stroke: j === 1 ? C.accent : C.line,
            strokeWidth: j === 1 ? 2 : 1, radius: S.radius, padding: [S.space * 4, S.space * 4, S.space * 4, S.space * 4], children: [
            T('eyebrow', clip(String(x).split(/[:—–]/)[0], 28), { color: muted }),
            T('heading-2', clip((String(x).match(/[£$€]\s?[\d,.]+k?|\bPOA\b/i) || ['On request'])[0], 24), { color: ink }),
            T('body', clip(prose[0] || section.purpose, 140), { color: muted }),
            SP(S.space), button(S, cta, j === 1 ? 'primary' : 'secondary', link)] })) })]);

    case 'form':
      return wrap([F('Form row', { dir: 'h', gap: S.space * 8, w: 'fill', align: 'start', children: [
        F('Form copy', { gap: S.space * 2, w: 'fill', children: [head()] }),
        F('Form', { gap: S.space * 2, w: 'fill', children: [
          ...['Name', 'Company', 'Email', 'What do you need?'].map(l =>
            F(`Field / ${l}`, { gap: S.space, w: 'fill', children: [
              T('small', l, { color: muted }),
              R('Input', { w: 'fill', h: l.startsWith('What') ? 132 : 52, radius: S.radius * 0.7, fill: C.surface, stroke: C.line })] })),
          button(S, cta, 'primary', link)] })] })]);

    case 'band':
      return wrap([F('Band', { gap: S.space * 3, w: 'fill', align: 'center', children: [
        fitted(S, 'display-1', headingText, { color: ink, align: 'center', maxWidth: 760 }),
        ...(lede ? [T('lede', lede, { color: muted, align: 'center', maxWidth: 620 })] : []),
        button(S, cta, 'primary', link)] })]);

    case 'split':
      return wrap([F('Split', { dir: 'h', gap: S.space * 8, w: 'fill', align: 'center',
        children: (i % 2 ? [P('Plate', { w: 520, h: 400, radius: S.radius, gradient: [C.raised, C.accent], plate: true }),
          F('Copy', { gap: S.space * 2, w: 'fill', children: [head()] })]
          : [F('Copy', { gap: S.space * 2, w: 'fill', children: [head()] }),
            P('Plate', { w: 520, h: 400, radius: S.radius, gradient: [C.raised, C.accent], plate: true })]) })]);

    default:
      return wrap([head(), F('Prose', { gap: S.space * 2, w: 'fill', children:
        (prose.slice(2, 6).length ? prose.slice(2, 6) : [section.purpose])
          .map(p => T('body', p, { color: muted, maxWidth: 680 })) })]);
  }
}

function navNode(doc, S, current) {
  const items = doc.nav.primary.length ? doc.nav.primary : doc.pages.slice(0, 6).map(p => ({ label: p.name, page: p.key }));
  return F('Navigation', { fill: S.colour.surface, borderBottom: S.colour.line, w: 'fill',
    padding: [20, S.gutter, 20, S.gutter], sticky: true, children: [
      F('Nav row', { dir: 'h', gap: 26, w: S.container, selfAlign: 'center', align: 'center', children: [
        T('heading-3', doc.brand.name, { color: S.colour.ink, w: 'hug', link: doc.pages[0] && doc.pages[0].key }),
        F('spacer', { w: 'fill', h: 1, fill: null }),
        ...items.map(x => T('small', x.label, { color: x.page === current ? S.colour.ink : S.colour.muted, w: 'hug', link: x.page })),
        ...(doc.nav.cta ? [button(S, doc.nav.cta.label, 'primary', doc.nav.cta.page)] : [])
      ] })] });
}

function footNode(doc, S) {
  const groups = doc.nav.footer.length ? doc.nav.footer
    : [{ group: 'Pages', links: doc.pages.slice(0, 6).map(p => ({ label: p.name, page: p.key })) }];
  return F('Footer', { fill: S.colour.raised, w: 'fill', borderTop: S.colour.line,
    padding: [64, S.gutter, 44, S.gutter], children: [
      F('Footer grid', { dir: 'h', gap: 48, w: S.container, selfAlign: 'center', align: 'start', children: [
        F('Brand', { gap: 12, w: 'fill', children: [
          T('heading-3', doc.brand.name, { color: S.colour.ink }),
          T('small', clip(doc.content.tagline || doc.brand.category, 120), { color: S.colour.muted, maxWidth: 280 })] }),
        ...groups.slice(0, 3).map(g => F(g.group || 'Links', { gap: 12, w: 'fill', children: [
          T('eyebrow', g.group || 'Links', { color: S.colour.muted }),
          ...g.links.slice(0, 6).map(l => T('small', l.label, { color: S.colour.muted, link: l.page }))] }))
      ] })] });
}

// ------------------------------------------------------------- the payload --
function build(doc) {
  const S = systemOf(doc);
  const C = S.colour;

  const pages = doc.pages.map(p => {
    const sections = p.sections.slice().sort((a, b) => a.order - b.order);
    const body = sections.map((s, i) => sectionNode(doc, S, p, s, i));
    return {
      key: p.key, name: p.name, status: p.status, url: p.url,
      intent: clip(p.intent, 300), primaryAction: clip(p.primaryAction, 60),
      frames: [
        { name: `${p.name} — Desktop`, device: 'desktop', width: DESKTOP, pageKey: p.key,
          children: [navNode(doc, S, p.key), ...body, footNode(doc, S)] },
        { name: `${p.name} — Phone`, device: 'phone', width: PHONE, pageKey: p.key, scale: PHONE / DESKTOP,
          children: [navNode(doc, S, p.key), ...body, footNode(doc, S)] }
      ],
      sections: sections.map(s => ({ key: s.key, name: s.name, pattern: sitegen.patternOf(s, 0), priority: s.priority }))
    };
  });

  const textStyles = Object.entries(S.text).map(([name, t]) => ({
    name: `${/display|heading|stat/.test(name) ? 'Display' : 'Text'}/${name}`, key: name,
    family: /display|heading|stat/.test(name) ? S.fonts.display : S.fonts.body,
    size: t.size, weight: t.weight, lineHeight: t.lineHeight, tracking: t.tracking || 0, case: t.case || null
  }));
  const colourStyles = [
    ['surface', C.surface, 'Page ground'], ['surface-raised', C.raised, 'Cards and alternating bands'],
    ['ink', C.ink, 'Body and headings'], ['ink-muted', C.muted, 'Secondary text'],
    ['accent', C.accent, 'The action'], ['accent-ink', C.accentInk, 'Label on the action'],
    ['line', C.line, 'Rules and borders']
  ].map(([name, value, use]) => ({ name: `Colour/${name}`, key: name, value, use }));

  return {
    version: 4,
    assets: assetsOf(pages),
    meta: { brand: doc.brand.name, url: doc.brand.url, category: doc.brand.category,
      generatedAt: doc.generatedAt, runId: doc.runId, generator: 'Aesthetic+',
      pages: pages.length, sections: doc.counts.sections,
      chosen: doc.chosen.map(c => ({ aspect: c.aspect, ref: c.ref, name: c.name, chosen: c.chosen })) },
    system: S,
    styles: { text: textStyles, colour: colourStyles },
    components: {
      button: { height: S.button.height, padX: S.button.padX, radius: S.button.radius,
        variants: (S.button.variants.length ? S.button.variants : ['primary', 'secondary', 'quiet']) },
      card: { radius: S.radius, padding: 32 }
    },
    pages,
    flows: doc.flows.map(f => ({ name: f.name, who: f.who, steps: f.steps.map(s => s.page) })),
    coverNotes: {
      principle: (doc.render || {}).principle || '',
      directedBy: (doc.render || {}).meta
        ? [((doc.render.meta.director || {}).model || 'not run'), ((doc.render.meta.copy || {}).model || 'not run')]
        : [],
      system: doc.chosen.map(c => `${c.aspect}: ${c.ref} ${c.name} — ${c.oneLiner}`),
      newPages: doc.pages.filter(p => p.status === 'new').map(p => p.name),
      fallbacks: (doc.fallbacks || []).map(f => `${f.aspect}: no option was chosen, so ${f.ref} was used (${f.why})`)
    }
  };
}

/* What to say to a Figma MCP server that can write. It gets the design in
   words, because that is the interface those tools take — the plugin route is
   the one that builds the file node by node. */
function mcpBrief(payload) {
  const p = payload;
  return [
    `Build a website design file for ${p.meta.brand}${p.meta.category ? ` (${p.meta.category})` : ''}.`,
    '',
    'DESIGN SYSTEM — use exactly these values, they were chosen by the client:',
    `  Typefaces: ${p.system.fonts.display} for display and headings, ${p.system.fonts.body} for body.`,
    ...p.styles.text.map(t => `  ${t.name}: ${t.size}px / ${t.weight} / line-height ${t.lineHeight}${t.tracking ? ` / tracking ${t.tracking}em` : ''}${t.case ? ` / ${t.case}case` : ''}`),
    ...p.styles.colour.map(c => `  ${c.name}: ${c.value} — ${c.use}`),
    `  Container ${p.system.container}px, gutter ${p.system.gutter}px, section padding ${p.system.section}px, spacing base ${p.system.space}px, corner radius ${p.system.radius}px.`,
    `  Primary button: ${p.components.button.height}px tall, ${p.components.button.padX}px horizontal padding, ${p.components.button.radius}px radius. Variants: ${p.components.button.variants.join(', ')}.`,
    '',
    `PAGES — one Figma page each, with a ${DESKTOP}px desktop frame and a ${PHONE}px phone frame:`,
    ...p.pages.map(pg => `  ${pg.name}${pg.status === 'new' ? ' (a new page — the site does not have it yet)' : ''}: ${pg.sections.map(s => `${s.name} [${s.pattern}]`).join(' → ')}`),
    '',
    'PROTOTYPE — wire these as ON_CLICK navigation between the desktop frames:',
    ...p.flows.map(f => `  ${f.name}: ${f.steps.join(' → ')}`),
    '',
    'Use auto-layout throughout, create the text and colour styles above as real styles, make the button a component with its variants, and keep every frame editable. Do not invent values that are not listed here.'
  ].join('\n');
}

module.exports = { build, systemOf, sectionNode, mcpBrief, photoOf, assetsOf, DESKTOP, PHONE };
