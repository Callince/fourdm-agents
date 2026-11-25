// The design brief, written as a prompt.
//
// Everything the user chose — the option per aspect, the pages and sections
// they ticked, the art direction Opus 5.5 composed, the copy Kimi K3 wrote — is
// already a complete specification. This turns it into the form a generative
// design tool actually takes: one piece of prose, specific, ordered, with the
// real values in it, and with the things NOT to do stated as plainly as the
// things to do.
//
// It is written for Figma Make, and it is deliberately plain enough to paste
// into any of them.
//
// WHY A PROMPT AND NOT AN API CALL
// Figma's REST API cannot create design content — it reads files, styles,
// variables and comments, and writes comments. There is no Figma Make endpoint,
// and the remote MCP server authenticates with OAuth, so a personal access
// token cannot drive it either (it answers 401 to every auth style). The two
// routes that genuinely create a file are the plugin shipped in figma-plugin/,
// which builds it node by node, and a local Dev Mode MCP server, which this
// prompt is also handed to. This file covers the third: a human pasting a very
// good brief into Figma Make.
//
// WHAT MAKES IT A GOOD PROMPT
// Specificity. A generative tool asked for "a modern agency site" invents a
// design; asked for "Archivo 300 at 260px over a #e5dfe1 hairline grid, crimson
// #b50839 spent only where the page turns", it executes one. Every number here
// is one the client chose.
'use strict';
const sitegen = require('./sitegen');

const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const list = a => (Array.isArray(a) ? a : []).filter(Boolean).join(', ');
const n = (v, d) => { const x = parseFloat(String(v == null ? '' : v)); return isFinite(x) ? x : d; };

/* The design system, in one paragraph per thing a designer would ask about. */
function systemLines(doc) {
  const a = doc.system.aspects || {};
  const v = doc.system.vars || {};
  const out = [];

  const fams = ((a.type || {}).families || []);
  if (fams.length) {
    out.push(`TYPEFACES. ${fams.map(f => `${f.family} for ${f.role}${(f.weights || []).length ? ` (weights ${list(f.weights)})` : ''}`).join('; ')}. Use these exactly — do not substitute a similar face.`);
  }
  const steps = ((a.type || {}).steps || []);
  if (steps.length) {
    out.push(`TYPE SCALE. ${steps.map(s => `${s.token} at ${s.px ? s.px + 'px' : s.clamp}${s.pxMobile ? ` (${s.pxMobile}px on mobile)` : ''}, weight ${s.weight}${s.lineHeight ? `, line-height ${s.lineHeight}` : ''}${s.tracking ? `, tracking ${s.tracking}em` : ''}${s.case && s.case !== 'none' ? `, ${s.case}case` : ''}`).join('; ')}.`);
  }
  const roles = ((a.aesthetics || {}).roles || []);
  if (roles.length) {
    out.push(`COLOUR. ${roles.map(r => `${r.value} as ${r.token}${r.use ? ` (${clean(r.use)})` : ''}`).join('; ')}. Nothing outside this palette.`);
  }
  const comp = (a.aesthetics || {}).composition || {};
  out.push(`LAYOUT. ${n(comp.container, n(v['--ap-container'], 1180))}px container, ${n(comp.gutter, n(v['--ap-gutter'], 32))}px gutters, ${n(v['--ap-section-space'], 96)}px of vertical space between sections, built on a ${n((a.rhythm || {}).base, 8)}px spacing grid. Body text sits on a ${n(((a.rhythm || {}).measure || {}).body_ch_desktop, 66)}-character measure — never wider.`);

  const an = (a.cta || {}).anatomy || {};
  if (an.height || an.radius) {
    out.push(`THE PRIMARY ACTION. ${n(an.height, 52)}px tall, ${n(an.radius, 8)}px corner radius, ${clean(an.padding) || '0 26px'} padding, label ${clean(an.font) || '16px/600'}. Minimum tap target ${n(an.minTap, 44)}px.`);
  }
  const variants = ((a.buttons || {}).variants || []);
  if (variants.length) {
    out.push(`BUTTON SYSTEM. ${variants.map(x => `${x.variant}: ${clean(x.appearance) || clean(x.use)}`).join('; ')}.`);
  }
  const states = ((a.cta || {}).states || []).concat((a.buttons || {}).states || []);
  if (states.length) {
    const seen = new Set();
    const uniq = states.filter(s => s.state && !seen.has(s.state) && seen.add(s.state));
    out.push(`STATES. ${uniq.map(s => `${s.state} — ${clean(s.change)}${s.ms ? ` over ${s.ms}ms` : ''}${s.easing ? ` ${s.easing}` : ''}`).join('; ')}.`);
  }
  const motion = ((a.transitions || {}).transitions || [])[0];
  if (motion) {
    out.push(`MOTION. Sections arrive by ${clean(motion.technique)}${motion.ms ? ` over ${motion.ms}ms` : ''}${motion.easing ? `, easing ${motion.easing}` : ''}${motion.distance ? `, travelling ${motion.distance}px` : ''}. One idea, applied consistently — no second animation language.`);
  }
  const sig = (a.aesthetics || {}).signature || {};
  if (sig.idea) out.push(`SIGNATURE DETAIL. ${clean(sig.idea)}${sig.how ? ` — ${clean(sig.how)}` : ''}`);
  return out;
}

/* One page, as the prompt describes it: the sections in order, what each one is
   and what it says. */
function pageLines(doc, page) {
  const moment = sitegen.momentOf(doc, page);
  const lines = [`${page.name.toUpperCase()}${page.status === 'new' ? ' (a new page)' : ''} — ${clean(page.intent) || 'a page of the site'}${page.primaryAction ? ` The one action on it is "${clean(page.primaryAction)}".` : ''}`];
  page.sections.slice().sort((x, y) => x.order - y.order).forEach((section, i) => {
    const D = sitegen.directed(doc, page, section);
    const kind = D.pattern || sitegen.patternOf(section, i);
    const C = sitegen.copyOf(section);
    const head = D.headline || C.headline || section.name;
    const sub = D.sub || C.sub || sitegen.readableProse(C.prose || section.purpose)[0] || '';
    const bits = [`  ${i + 1}. ${kind}`];
    if (D.ground && D.ground !== 'base') bits.push(`on the ${D.ground} ground`);
    if (D.width && D.width !== 'contained') bits.push(`${D.width} width`);
    if (D.space && D.space !== 'normal') bits.push(`${D.space} spacing`);
    if (section.key === moment || D.emphasis) bits.push('— THIS IS THE MOMENT OF THE PAGE');
    lines.push(`${bits.join(', ')}. Heading "${clean(head)}".${sub ? ` Beneath it: "${clean(sub)}".` : ''}${(D.items || C.items || []).length ? ` Items: ${(D.items || C.items).map(x => `"${clean(x)}"`).join(', ')}.` : ''}${D.note ? ` ${clean(D.note)}` : ''}`);
  });
  return lines;
}

/* The whole thing. `page` narrows it to one page, which is how these tools
   produce their best work — a seventeen-page prompt gets a seventeen-page
   compromise. */
function build(doc, { page = null, includeCopy = true } = {}) {
  const pages = page ? doc.pages.filter(p => p.key === page) : doc.pages;
  if (!pages.length) throw new Error('No pages to describe — tick at least one in the Design Visualiser.');
  const one = pages.length === 1;
  const principle = (doc.render || {}).principle || '';
  const imgs = Object.values(((doc.images || {}).images) || {});

  const P = [];
  P.push(one
    ? `Design the ${pages[0].name} page of a website for ${doc.brand.name}, ${doc.brand.category || 'a business'}. Desktop at 1440px and a 390px mobile version of the same page.`
    : `Design a ${pages.length}-page website for ${doc.brand.name}, ${doc.brand.category || 'a business'}. Desktop at 1440px, with a 390px mobile version of each page.`);
  P.push('');
  if (doc.content.tagline) P.push(`What they do: ${clean(doc.content.tagline)}`);
  if (principle) P.push(`The idea the whole design turns on: ${clean(principle)}`);
  P.push('');
  P.push('Use this design system exactly. Every value below was chosen by the client; none of it is a suggestion.');
  P.push('');
  for (const line of systemLines(doc)) { P.push(line); P.push(''); }

  P.push(one ? 'THE PAGE' : `THE ${pages.length} PAGES, in order. For each, the sections run top to bottom exactly as listed.`);
  P.push('');
  for (const p of pages) { P.push(...pageLines(doc, p)); P.push(''); }

  if (!one && doc.nav.primary.length) {
    P.push(`NAVIGATION. A sticky header carrying the wordmark on the left, then ${doc.nav.primary.map(x => `"${clean(x.label)}"`).join(', ')}${doc.nav.cta ? `, and the primary action "${clean(doc.nav.cta.label)}" on the right` : ''}. The same header on every page, with the current page marked.`);
    P.push('');
  }
  if (doc.flows && doc.flows.length && !one) {
    P.push(`JOURNEYS to wire as clickable prototype links: ${doc.flows.map(f => `${f.name} (${f.steps.map(s => (doc.pages.find(x => x.key === s.page) || {}).name || s.page).join(' → ')})`).join('; ')}.`);
    P.push('');
  }

  const shots = imgs.map(i => clean(i.alt)).filter(t => t && t.length > 12).slice(0, 3);
  P.push('IMAGERY. ' + (shots.length
    ? `Photography is editorial and specific, never stock-looking people smiling at laptops. Each picture should show what its section is about — for example ${shots.map(t => `"${t}"`).join('; ')}. Crop generously and let the type sit over or beside the image rather than inside a box.`
    : 'Photography is editorial and specific, never stock-looking. Crop generously; let type sit over or beside a picture rather than inside a box.'));
  P.push('');

  P.push('CONSTRAINTS — these are not stylistic preferences:');
  P.push('• Body text must hold 4.5:1 contrast against its background, and every control must have a 44px minimum tap target.');
  P.push('• Keep the vertical rhythm on the spacing grid above. Do not invent intermediate sizes.');
  P.push('• One accent colour, used where the page turns — not spread across every element.');
  P.push('• Vary the ground, the width and the density between adjacent sections. Two neighbours must not share all three.');
  P.push('• Every page has exactly one visual moment. The rest of the page serves it.');
  P.push('');
  P.push('DO NOT:');
  P.push('• Do not add a gradient mesh, a glassmorphism panel, a floating 3D blob or a dark-mode-by-default hero unless the system above asks for one.');
  P.push('• Do not centre everything. Do not give every section the same full-width container.');
  P.push('• Do not use placeholder lorem text — the copy is given above and is the client\'s own.');
  P.push('• Do not change the typefaces, the hex values, the button height or the radius.');
  P.push('');
  P.push(one
    ? 'Produce the page as editable frames with auto-layout, real text styles and colour styles, and the button as a component.'
    : 'Produce each page as an editable frame with auto-layout, real text styles and colour styles, the button as a component with its variants, and the navigation wired between pages.');

  return P.join('\n');
}

/* A short form, for tools that take a sentence rather than a page. */
function oneLiner(doc) {
  const a = doc.system.aspects || {};
  const fams = ((a.type || {}).families || []).map(f => f.family);
  const accent = (((a.aesthetics || {}).roles || []).find(r => r.token === 'accent') || {}).value;
  return clean(`A ${doc.counts.pages}-page website for ${doc.brand.name}, ${doc.brand.category || 'a business'}`
    + `${fams.length ? `, set in ${fams.join(' and ')}` : ''}${accent ? ` with ${accent} as the single accent` : ''}`
    + `${(doc.render || {}).principle ? `. ${doc.render.principle}` : '.'}`).slice(0, 600);
}

module.exports = { build, oneLiner, systemLines, pageLines };
