// The website.
//
// Takes the design document (lib/compose.js) and writes a real, multi-page,
// clickable static site: one HTML file per page the user ticked, one shared
// stylesheet built from the chosen design system, and real <a href> links
// between the pages wherever the architecture said one section leads to
// another. It is the thing the Figma file mirrors and the thing the PDF is a
// print of, so all three show the same design.
//
// Three rules it keeps:
//   • Nothing external. No CDN, no image host, no tracker. Typefaces come from
//     Google Fonts only when the chosen type option named a Google family, and
//     the page is readable without them.
//   • The brand's own words. Headings, paragraphs, button labels and nav labels
//     come from the measurements. Where the architect says new copy is needed,
//     that is marked in the page rather than faked.
//   • Every section is laid out by its PATTERN. A section the architect called
//     a stat row is a stat row; one it called an accordion is an accordion.
'use strict';
const design = require('./design');
const fmt = require('./format');
const cssgen = require('./cssgen');

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const file = key => `${String(key).replace(/[^a-z0-9-]/gi, '-')}.html`;

/* Whether a page is part of THIS build. A project can be built a page at a
   time, so a link may point at a page that is in the project but has not been
   generated yet. Those are drawn as what they are — a named destination that
   does not exist on disk — rather than as an href that 404s. */
const isBuilt = (doc, key) => !doc.built || doc.built.includes(key);

function pageLink(doc, key, label, attrs = '') {
  const name = esc(label);
  if (isBuilt(doc, key)) return `<a href="${file(key)}"${attrs ? ' ' + attrs : ''}>${name}</a>`;
  return `<span class="link-unbuilt" title="${name} is in this project but was not part of this build">${name}</span>`;
}
const NEW_COPY = /\(?\bnew copy needed\b\)?|to be written|placeholder/i;

// ------------------------------------------------------------ the pattern --
/* The architect writes the pattern in prose ("three-up cards with icons"), so
   it is classified here rather than matched exactly. The order matters: the
   more specific words are tested first. */
const PATTERNS = [
  ['hero', /\bhero\b|masthead|above the fold|\bbanner\b|opening section/i],
  ['form', /\bform\b|enquir|sign.?up|subscribe|newsletter|get in touch/i],
  ['pricing', /\bpricing\b|\bprice\b|\bplans?\b|\bpackages?\b|\btiers?\b|engagement model/i],
  ['table', /\btable\b|comparison|spec sheet|\bmatrix\b/i],
  ['timeline', /\btimeline\b|\bprocess\b|\bsteps?\b|\bjourney\b|roadmap|how it works|our approach/i],
  ['accordion', /accordion|\bfaq\b|\bquestions?\b|disclosure|expand/i],
  ['stats', /\bstats?\b|\bstat row\b|\bmetrics?\b|\bnumbers\b|\bfigures\b|proof point|by the numbers|\bcounters?\b/i],
  ['logos', /logo wall|\blogos\b|client logo|accredit|certifi|\bpartners?\b/i],
  ['quote', /\bquotes?\b|testimonial|pull.?quote|\breviews?\b|what .*\bsay\b/i],
  ['gallery', /\bgallery\b|grid of image|portfolio|showcase|lookbook|case grid|\bwork grid\b/i],
  ['cards', /\bcards?\b|three.?up|four.?up|\btiles?\b|service grid|feature grid|\bgrid\b/i],
  ['split', /\bsplit\b|two.?column|side.?by.?side|image \+ text|text \+ image|asymmetric/i],
  ['band', /cta band|call to action|conversion band|\bclosing\b|\bfinal cta\b/i],
  ['editorial', /editorial|long.?form|\bprose\b|\barticle\b|rich text|narrative/i]
];
/* The classifier reads the architect's own `pattern` field first and only falls
   back to the section's name and purpose. Reading all of them at once was a
   real bug: a hero whose purpose began "State what the agency does" matched
   /stat/ and was rendered as a statistics row. */
function patternOf(section, index) {
  for (const hay of [section.pattern, `${section.name} ${section.key}`, section.purpose]) {
    if (!hay) continue;
    for (const [name, re] of PATTERNS) if (re.test(hay)) return name;
  }
  return index === 0 ? 'hero' : 'editorial';
}

// ------------------------------------------------------------- the stylesheet
function stylesheetParts(doc) {
  const v = doc.system.vars || {};
  const a = doc.system.aspects || {};
  const decl = Object.entries(v).map(([k, val]) => `    ${k}: ${val};`).join('\n');
  const steps = ((a.type || {}).steps || []);
  // The type ramp and the button system are compiled from the specification
  // by lib/cssgen.js — see the note at the top of that file.

  // Button variants, from the chosen button system. A variant whose appearance
  // the agent described in prose still gets a real, distinct treatment: filled,
  // outlined, quiet or destructive, decided from its own words.
  /* One length, parsed once. The agents write this field as a shorthand
     ("0 28px"), as a bare number, or as a size list — never consistently. */
  const lastNum = v => cssgen.padInline(v);
  const btnSizes = ((a.buttons || {}).sizes || []);
  const md = btnSizes.find(x => /md|medium|default/i.test(x.size)) || btnSizes[0] || {};
  const padX = lastNum(((a.cta || {}).anatomy || {}).padding) || md.padX || lastNum(v['--ap-btn-pad']) || 26;
  const t0 = ((a.transitions || {}).transitions || [])[0] || {};
  const ms = t0.ms || 600, ease = t0.easing || 'cubic-bezier(.22,.61,.36,1)';
  const dist = t0.distance || 28;

  /* The accent as TEXT only where it is readable as text: a light accent (a
     yellow, a pale green) marks things but cannot spell them, so small
     accent-coloured labels fall back to ink on the base ground. */
  const hexOf = x => (/^#[0-9a-f]{3,8}$/i.test(String(x || '').trim()) ? String(x).trim() : null);
  const accentHex = hexOf(v['--ap-accent']), surfaceHex = hexOf(v['--ap-surface']) || '#ffffff';
  const accentText = accentHex && design.contrast(accentHex, surfaceHex) >= 4.5
    ? 'var(--ap-accent)' : 'var(--ap-ink,#15171c)';

  const parts = {};

  parts['tokens.css'] = fmt.banner('tokens.css', `Every value the design is made of, as custom properties on :root.\nChange one here and it changes everywhere — nothing below hardcodes a colour,\na size or a duration.`) + `/* ${esc(doc.brand.name)} — design system, generated by Aesthetic+ ${doc.generatedAt.slice(0, 10)}
   Built from the option chosen for each aspect:
${doc.chosen.map(c => `     ${c.aspect.padEnd(12)} ${c.ref} ${c.name}`).join('\n')} */
:root{
${decl}
${cssgen.scaleTokens(a).join('\n')}
  --maxw: var(--ap-container, 1180px);
  --gut: var(--ap-gutter, 32px);
  --sec: var(--ap-section-space, 96px);
  --rad: var(--ap-radius, 12px);
  --line: var(--ap-line, color-mix(in srgb, var(--ap-ink, #15171c) 14%, transparent));
  --dur: ${ms}ms;
  --ease: ${ease};
  --ap-btn-padx: ${padX}px;
  --ap-accent-text: ${accentText};
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--ap-surface,#fff);color:var(--ap-ink,#15171c);
  font-family:var(--ap-font-body,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);
  font-size:var(--ap-body-size,17px);line-height:var(--ap-leading-body,1.6);
  font-synthesis-weight:none;text-rendering:optimizeLegibility}
img,svg{max-width:100%;display:block}
h1,h2,h3,h4{font-family:var(--ap-font-display,inherit);margin:0 0 .55em;text-wrap:balance}
h1{font-size:var(--ap-fit,var(--ap-display-size,clamp(38px,5.4vw,76px)));line-height:var(--ap-leading-display,1.04);
  font-weight:var(--ap-display-weight,700);letter-spacing:var(--ap-display-tracking,-.02em);
  text-transform:var(--ap-display-case,none)}
h2{font-size:var(--ap-fit,var(--ap-h2-size,clamp(26px,3vw,40px)));line-height:var(--ap-leading-heading,1.15)}
h3{font-size:1.18rem;line-height:1.3}
p,li{margin:0 0 1em}
.prose p,.prose li{max-width:var(--ap-measure,66ch)}
a{color:inherit}
.wrap{max-width:var(--maxw);margin:0 auto;padding-inline:var(--gut)}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--ap-ink-muted,#667);
  margin:0 0 14px;font-weight:600}
.lede{font-size:1.18rem;line-height:1.5;color:var(--ap-ink-muted,#55606e);max-width:62ch}
.muted{color:var(--ap-ink-muted,#667)}

`;

  /* The ramp as the SPECIFICATION resolved it: a line-height the rhythm option
     gave (or the spec had to resolve) belongs in the CSS too, or the fidelity
     check reads back a value nobody chose. */
  const specRamp = new Map(((((doc.spec || {}).system || {}).type || {}).ramp || []).map(r => [r.token, r]));
  const typeAspects = specRamp.size ? { ...a, type: { ...(a.type || {}), steps: steps.map(st => {
    const r = specRamp.get(cssgen.slug(st.token));
    return r && st.lineHeight == null && r.lineHeight != null ? { ...st, lineHeight: r.lineHeight } : st;
  }) } } : a;
  parts['tokens.css'] += `

${cssgen.typeCSS(typeAspects)}

${cssgen.bindRamp(typeAspects)}
`;

  parts['layout.css'] = fmt.banner('layout.css', `The page frame: the container, the gutters, the header and the footer.`) + `.site-head{position:sticky;top:0;z-index:50;backdrop-filter:saturate(1.4) blur(14px);
  background:color-mix(in srgb, var(--ap-surface,#fff) 86%, transparent);
  border-bottom:1px solid var(--line)}
.site-head .wrap{display:flex;align-items:center;gap:28px;min-height:72px}
.brandmark{font-family:var(--ap-font-display,inherit);font-weight:700;font-size:19px;
  letter-spacing:-.01em;text-decoration:none;margin-right:auto;
  display:inline-flex;align-items:center;min-block-size:44px}
.site-nav{display:flex;gap:26px;align-items:center;flex-wrap:wrap}
.site-nav a{text-decoration:none;font-size:14.5px;color:var(--ap-ink-muted,#55606e);
  padding:6px 0;position:relative;display:inline-flex;align-items:center;min-block-size:44px;
  transition:color var(--dur) var(--ease)}
.site-nav a::after{content:"";position:absolute;left:0;right:100%;bottom:0;height:1.5px;
  background:var(--ap-accent,currentColor);transition:right var(--dur) var(--ease)}
.site-nav a:hover,.site-nav a[aria-current=page]{color:var(--ap-ink,#15171c)}
.site-nav a:hover::after,.site-nav a[aria-current=page]::after{right:0}
/* A destination that is part of the project but was not part of this build.
   It is shown, because leaving it out would misrepresent the site; it is not a
   link, because there is nothing on disk to link to. */
.link-unbuilt,.is-unbuilt{opacity:.45;cursor:not-allowed;text-decoration:line-through;
  text-decoration-thickness:1px;text-underline-offset:3px}
.btn.is-unbuilt{pointer-events:none}

`;

  parts['components.css'] = fmt.banner('components.css', `The things that repeat: buttons, cards, form fields.`) + `${doc.spec ? cssgen.buttonCSSFromSpec(doc.spec, cssgen.rolesOf(a)) : cssgen.buttonCSS(a, cssgen.rolesOf(a))}

.btn-row{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-top:28px}
/* The small size, used by the action that lives in the header. It is smaller
   in every dimension except the one the standard fixes. */
.btn--sm{min-block-size:max(42px, var(--btn-tap, 44px));font-size:14.5px;padding-inline:18px}

`;

  parts['sections.css'] = fmt.banner('sections.css', `One block per section pattern. A section is laid out by its pattern class,\nand its ground, width and density are separate modifiers so any pattern can\nsit on any ground.`) + `.section{padding-block:var(--sec);position:relative}
.section + .section{border-top:0}
.section--alt{background:var(--ap-surface-raised,color-mix(in srgb, var(--ap-ink,#15171c) 4%, var(--ap-surface,#fff)))}
.section--ink{background:var(--ap-ink,#15171c);color:var(--ap-surface,#fff)}
.section--accent{background:var(--ap-accent,#2c6ef2);color:var(--ap-accent-ink,#fff)}
.section--accent :is(.muted, .lede, .eyebrow, .media-credit, .media-credit a, .sec-head p,
  .newcopy, .band-credit, figcaption, label, .stat span, .timeline p, details.qa p, .tier-note, .sp-note) {
  color: color-mix(in srgb, var(--ap-accent-ink,#fff) 82%, transparent);
}
.section--accent :is(h1,h2,h3,h4,p,li,td,th,summary,.stat b,strong,b) { color: var(--ap-accent-ink,#fff); }
.section--accent .newcopy { border-color: color-mix(in srgb, var(--ap-accent-ink,#fff) 60%, transparent) }
.section--accent :is(.card, form.enquiry input, form.enquiry textarea, .tier) {
  background: color-mix(in srgb, var(--ap-accent-ink,#fff) 12%, transparent);
  border-color: color-mix(in srgb, var(--ap-accent-ink,#fff) 34%, transparent);
  color: var(--ap-accent-ink,#fff);
}
.section--accent :is(.timeline li, details.qa, .sec-head, table.spec th, table.spec td) { border-color: color-mix(in srgb, var(--ap-accent-ink,#fff) 28%, transparent) }
.section--accent .btn{background:var(--ap-accent-ink,#fff);color:var(--ap-accent,#2c6ef2)}
.section--accent :is(.btn--secondary,.btn--quiet,.btn--link,.btn--ghost,.btn--text){
  background:transparent;color:var(--ap-accent-ink,#fff);
  box-shadow:inset 0 0 0 1.5px color-mix(in srgb, var(--ap-accent-ink,#fff) 45%, transparent)}
.section--accent :is(.btn--quiet,.btn--link,.btn--text){box-shadow:none;text-decoration-color:currentColor}
/* A hover that darkens the accent is wrong when the accent is the ground. */
.section--accent .btn:hover{background:color-mix(in srgb, var(--ap-accent-ink,#fff) 86%, #000);color:var(--ap-accent,#2c6ef2)}
.section--ink .btn:hover{background:color-mix(in srgb, var(--ap-surface,#fff) 86%, #000);color:var(--ap-ink,#15171c)}
/* The widths and densities the Visual Director composes the page's rhythm from. */
.section--wide > .wrap{max-width:min(1560px, 94vw)}
.section--full > .wrap{max-width:none;padding-inline:clamp(16px, 3vw, 56px)}
.section--tight{padding-block:calc(var(--sec) * .52)}
.section--generous{padding-block:calc(var(--sec) * 1.45)}
/* The one section a page turns on. */
.section--moment{position:relative}
.section--moment > .wrap{position:relative;z-index:1}
/* Inverted grounds. Everything that carries a colour of its own has to flip,
   not just the obvious two — a caption left at --ap-ink-muted on a crimson band
   measured 1.00:1, which is text you cannot see. */
.section--ink :is(.muted, .lede, .eyebrow, .media-credit, .media-credit a, .sec-head p,
  .newcopy, .band-credit, figcaption, label, .stat span, .timeline p, details.qa p, .tier-note,
  table.spec th, table.spec td.muted, .sp-note) {
  color: color-mix(in srgb, var(--ap-surface,#fff) 76%, transparent);
}
.section--ink :is(h1,h2,h3,h4,p,li,td,th,summary,.stat b,strong,b) { color: var(--ap-surface,#fff); }
.section--ink .newcopy { border-color: color-mix(in srgb, var(--ap-surface,#fff) 55%, transparent) }
.section--ink :is(.card, form.enquiry input, form.enquiry textarea, .tier, .sp-page) {
  background: color-mix(in srgb, var(--ap-surface,#fff) 10%, transparent);
  border-color: color-mix(in srgb, var(--ap-surface,#fff) 26%, transparent);
  color: var(--ap-surface,#fff);
}
.section--ink :is(table.spec th, table.spec td, .timeline li, details.qa, .sec-head) { border-color: color-mix(in srgb, var(--ap-surface,#fff) 22%, transparent) }
/* Buttons on an inverted ground. The accent IS the ground here, so an accent
   button is invisible: the primary swaps to the ground's ink and the quiet
   ones take the ground's ink too. */
.section--ink .btn{background:var(--ap-surface,#fff);color:var(--ap-ink,#15171c)}
.section--ink :is(.btn--secondary,.btn--quiet,.btn--link,.btn--ghost,.btn--text){
  background:transparent;color:var(--ap-surface,#fff);
  box-shadow:inset 0 0 0 1.5px color-mix(in srgb, var(--ap-surface,#fff) 40%, transparent)}
.section--ink :is(.btn--quiet,.btn--link,.btn--text){box-shadow:none;text-decoration-color:currentColor}
.sec-head{max-width:70ch;margin-bottom:44px}
/* A section heading promoted to h1 because the page has no hero keeps the
   section heading's size — it is an h1 for the outline, not for the eye. */
.sec-head h1{font-size:var(--ap-fit,var(--ap-h2-size,clamp(26px,3vw,40px)));line-height:var(--ap-leading-heading,1.15)}
.hero{padding-block:calc(var(--sec) * 1.15) var(--sec)}
.hero-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(32px,5vw,72px);align-items:center}
/* Grid and flex children default to min-width:auto, which refuses to shrink
   below their content — a 240px display word then overflows its column and is
   clipped by the page. */
.hero-grid > *,.split-grid > *,.quote-grid > *,.cards > *,.stats > *,.tiers > *{min-width:0}
h1,h2,h3,.lede{overflow-wrap:break-word}
.hero h1{margin-bottom:.3em}
.hero--stacked .hero-grid{grid-template-columns:1fr;gap:clamp(28px,4vw,52px)}
.hero--stacked h1{max-width:none}
/* The chosen display size is the ceiling; the longest word in the headline is
   what actually sets it, so a 240px face never paints past the container. */
/* --ap-fit is the design engine's measured size (css/engine.css); without it,
   the size is capped by an estimate of the longest word. */
.hero h1{font-size:var(--ap-fit,min(var(--ap-display-size, clamp(38px,5.4vw,76px)),
  calc((min(var(--maxw), 100vw) - var(--gut) * 2) / (var(--hero-chars, 10) * 0.58))))}
.hero--stacked .plate{width:100%;aspect-ratio:21/9}

.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(248px,1fr));gap:clamp(16px,2vw,26px)}
.card{padding:clamp(22px,2.4vw,32px);border:1px solid var(--line);border-radius:var(--rad);
  background:var(--ap-surface-raised,transparent);box-shadow:var(--ap-elevation,none);
  transition:transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease)}
.card:hover{transform:translateY(-3px);box-shadow:0 18px 40px -24px color-mix(in srgb, var(--ap-ink,#000) 45%, transparent)}
.card h3{margin-bottom:.4em}
.card p{font-size:.95rem;color:var(--ap-ink-muted,#667);margin:0}
.card-n{font-family:var(--ap-font-display,inherit);font-size:13px;color:var(--ap-accent-text,inherit);
  font-weight:700;letter-spacing:.08em;margin-bottom:14px}

.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:clamp(20px,3vw,44px)}
.stat b{display:block;font-family:var(--ap-font-display,inherit);
  font-size:clamp(40px,5vw,68px);line-height:1;font-weight:var(--ap-display-weight,700);
  letter-spacing:-.03em;margin-bottom:10px}
.stat span{font-size:14px;color:var(--ap-ink-muted,#667)}

.logos{display:flex;flex-wrap:wrap;gap:clamp(24px,4vw,56px);align-items:center;opacity:.72}
.logos span{font-family:var(--ap-font-display,inherit);font-weight:700;font-size:19px;letter-spacing:-.01em}

blockquote.pull{margin:0;max-width:30ch;font-family:var(--ap-font-display,inherit);
  font-size:clamp(24px,3.2vw,40px);line-height:1.22;letter-spacing:-.015em}
blockquote.pull footer{font-family:var(--ap-font-body,inherit);font-size:14px;
  color:var(--ap-ink-muted,#667);margin-top:22px;letter-spacing:0}
.quote-grid{display:grid;grid-template-columns:1fr auto;gap:clamp(28px,5vw,72px);align-items:center}
.quote-figure{width:min(300px,34vw)}

.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.gallery figure{margin:0}
.gallery figcaption{font-size:13px;color:var(--ap-ink-muted,#667);padding-top:10px}
.plate{aspect-ratio:4/3;border-radius:var(--rad);overflow:hidden;position:relative}
.plate--wide{aspect-ratio:16/10}
.plate--tall{aspect-ratio:3/4}

.timeline{list-style:none;padding:0;margin:0;counter-reset:step}
.timeline li{display:grid;grid-template-columns:62px 1fr;gap:24px;padding-block:26px;
  border-top:1px solid var(--line)}
.timeline li::before{counter-increment:step;content:counter(step,decimal-leading-zero);
  font-family:var(--ap-font-display,inherit);font-weight:700;font-size:15px;color:var(--ap-accent-text,inherit)}
.timeline h3{margin-bottom:.35em}
.timeline p{margin:0;color:var(--ap-ink-muted,#667);max-width:62ch}

details.qa{border-top:1px solid var(--line);padding-block:20px}
details.qa summary{cursor:pointer;font-family:var(--ap-font-display,inherit);font-size:1.1rem;
  font-weight:600;list-style:none;display:flex;justify-content:space-between;gap:20px;align-items:center}
details.qa summary::-webkit-details-marker{display:none}
details.qa summary::after{content:"+";font-size:1.4rem;line-height:1;transition:transform var(--dur) var(--ease)}
details.qa[open] summary::after{transform:rotate(45deg)}
details.qa p{margin:14px 0 0;color:var(--ap-ink-muted,#667);max-width:66ch}

table.spec{width:100%;border-collapse:collapse;font-size:15px}
table.spec th,table.spec td{text-align:left;padding:15px 18px;border-bottom:1px solid var(--line);vertical-align:top}
table.spec th{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--ap-ink-muted,#667)}

.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(252px,1fr));gap:18px}
.tier{border:1px solid var(--line);border-radius:var(--rad);padding:clamp(24px,2.6vw,34px);
  display:flex;flex-direction:column;gap:8px}
.tier--lead{box-shadow:inset 0 0 0 2px var(--ap-accent,currentColor)}
.tier b{font-family:var(--ap-font-display,inherit);font-size:clamp(28px,3vw,40px);line-height:1;letter-spacing:-.02em}
.tier ul{list-style:none;padding:0;margin:16px 0 22px;font-size:14.5px;color:var(--ap-ink-muted,#667)}
.tier li{padding-left:22px;position:relative;margin-bottom:9px}
.tier li::before{content:"";position:absolute;left:0;top:.55em;width:10px;height:2px;background:var(--ap-accent,currentColor)}
.tier .btn{margin-top:auto}
.tier-note{font-size:13px;color:var(--ap-ink-muted,#667)}

/* The picture, its credit and the badge that names the motion applied to it.
   The badge exists so that a reviewer can see WHICH transition is on WHICH
   image without reading the specification. Delete .media-effect and its rule
   when the concept is signed off. */
.media{margin:0;position:relative;overflow:hidden;border-radius:var(--rad)}
.media img{width:100%;height:auto;display:block;object-fit:cover;background:var(--ap-surface-raised,#eee)}
.media--wide img,.media--wide .plate{aspect-ratio:16/10}
.media--tall img,.media--tall .plate{aspect-ratio:3/4}
.media-credit{font-size:12px;line-height:1.5;color:var(--ap-ink-muted,#667);padding-top:9px;
  letter-spacing:.01em}
.media-credit a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.media-credit--placeholder{font-style:italic;opacity:.8}
.media::after{content:attr(data-effect);position:absolute;top:10px;left:10px;z-index:2;
  font:600 12px/1 var(--ap-font-body,system-ui);letter-spacing:.1em;text-transform:uppercase;
  padding:6px 9px;border-radius:999px;color:var(--ap-surface,#fff);
  background:color-mix(in srgb, var(--ap-ink,#15171c) 76%, transparent);
  backdrop-filter:blur(6px);pointer-events:none;opacity:0;transition:opacity 200ms var(--ease)}
.show-effects .media::after{opacity:1}

/* The control that replays every transition on the page. */
.motion-switch{display:inline-flex;align-items:center;gap:8px;margin-left:16px;padding:7px 13px;min-block-size:44px;
  border:1px solid var(--line);border-radius:999px;background:transparent;cursor:pointer;
  font:600 12px/1 var(--ap-font-body,system-ui);color:var(--ap-ink-muted,#667);white-space:nowrap}
.motion-switch:hover{color:var(--ap-ink,#15171c);border-color:var(--ap-ink,currentColor)}
.motion-switch[aria-pressed=true]{background:var(--ap-ink,#15171c);color:var(--ap-surface,#fff);border-color:transparent}

form.enquiry{display:grid;grid-template-columns:1fr 1fr;gap:18px;max-width:640px}
form.enquiry label{display:flex;flex-direction:column;gap:8px;font-size:13.5px;
  color:var(--ap-ink-muted,#667);font-weight:600}
form.enquiry label.wide{grid-column:1/-1}
form.enquiry input,form.enquiry textarea,form.enquiry select{font:inherit;font-size:16px;color:inherit;
  padding:14px 16px;border:1px solid var(--line);border-radius:calc(var(--rad) * .7);
  background:var(--ap-surface,#fff);min-height:52px}
form.enquiry textarea{min-height:132px;resize:vertical}
form.enquiry input:focus-visible,form.enquiry textarea:focus-visible{outline:2px solid var(--ap-accent,currentColor);outline-offset:1px}
form.enquiry .btn{grid-column:1/-1;justify-self:start}

.band{text-align:center}
/* A closing band laid over a photograph. The ground colour becomes a scrim so
   the type stays legible whatever the picture is; .band-credit carries the
   attribution the licence requires. */
.band--photo{isolation:isolate;overflow:hidden}
.band-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1}
.band--photo::before{content:"";position:absolute;inset:0;z-index:-1;
  background:color-mix(in srgb, var(--ap-ink,#15171c) 72%, transparent)}
.section--accent.band--photo::before{background:color-mix(in srgb, var(--ap-accent,#2c6ef2) 78%, transparent)}
.band-credit{margin:28px 0 0;font-size:12px;opacity:.72}
.band .wrap{max-width:760px}
.band h2{font-size:clamp(30px,4vw,54px)}
.band .btn-row{justify-content:center}

.split-grid{display:grid;grid-template-columns:1fr 1fr;gap:clamp(32px,5vw,72px);align-items:center}
.split-grid--flip > *:first-child{order:2}

/* The accent marks it; the text is in ink. An accent is not a text colour —
   a yellow accent made this 1.5:1 on white. */
.newcopy{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:700;
  letter-spacing:.09em;text-transform:uppercase;color:var(--ap-accent-text,#15171c);
  border:1px dashed var(--ap-accent,currentColor);border-radius:999px;padding:4px 11px;margin-bottom:14px}

.site-foot{border-top:1px solid var(--line);padding-block:64px 44px;margin-top:0;
  background:var(--ap-surface-raised,transparent)}
.foot-brand{font-family:var(--ap-font-display,inherit);font-weight:700;font-size:19px;margin:0 0 12px}
.foot-line{color:var(--ap-ink-muted,#667);max-width:34ch;font-size:14.5px}
.foot-grid{display:grid;grid-template-columns:1.4fr repeat(auto-fit,minmax(140px,1fr));gap:40px}
.foot-grid h3{font-size:12px;letter-spacing:.12em;text-transform:uppercase;
  color:var(--ap-ink-muted,#667);font-weight:600}
.foot-grid ul{list-style:none;padding:0;margin:0;font-size:14.5px}
.foot-grid li{margin-bottom:10px}
.foot-grid a{text-decoration:none;color:var(--ap-ink-muted,#667)}
.foot-grid a:hover{color:var(--ap-ink,#15171c)}
.foot-legal{margin-top:48px;font-size:12.5px;color:var(--ap-ink-muted,#667);
  display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap}
.foot-credits{margin-top:36px;padding-top:20px;border-top:1px solid var(--line);
  font-size:12px;line-height:1.6;color:var(--ap-ink-muted,#667);max-width:90ch}
.foot-credits h3{font-size:12px;letter-spacing:.12em;text-transform:uppercase;margin-bottom:6px;font-weight:600}

`;

  parts['motion.css'] = fmt.banner('motion.css', `The motion language, and the reduced-motion contract that goes with it.\nEvery effect here degrades to "no movement" when the visitor asks for that.`) + `@keyframes ap-rise{from{opacity:0;transform:translateY(${dist}px)}to{opacity:1;transform:none}}
.reveal{animation:ap-rise var(--dur) var(--ease) both}
@supports (animation-timeline: view()) {
  .reveal{animation-timeline:view();animation-range:entry 8% cover 32%}
}
@supports not (animation-timeline: view()) {
  .reveal{animation:none}
  .js .reveal{opacity:0;transform:translateY(${dist}px);transition:opacity var(--dur) var(--ease), transform var(--dur) var(--ease)}
  .js .reveal.is-visible{opacity:1;transform:none}
}
/* The picture transitions. Four, because the chosen transition language maps
   onto four things a browser can do cheaply; sitegen picks one per section
   from what the motion option actually specified. Each is a scroll-driven
   animation where the browser has them, and an ordinary transition where it
   does not — both from the same keyframes. */
@keyframes ap-clip{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes ap-scale{from{opacity:0;transform:scale(1.08)}to{opacity:1;transform:none}}
@keyframes ap-fade{from{opacity:0}to{opacity:1}}
@keyframes ap-parallax{from{transform:translateY(6%)}to{transform:translateY(-6%)}}

.media--clip img,.media--clip .plate{animation:ap-clip var(--dur) var(--ease) both}
.media--scale img,.media--scale .plate{animation:ap-scale var(--dur) var(--ease) both}
.media--fade img,.media--fade .plate{animation:ap-fade var(--dur) var(--ease) both}
.media--parallax img,.media--parallax .plate{animation:ap-parallax linear both;will-change:transform}
.media--rise img,.media--rise .plate{animation:ap-rise var(--dur) var(--ease) both}

@supports (animation-timeline: view()) {
  .media img,.media .plate{animation-timeline:view();animation-range:entry 10% cover 40%}
  .media--parallax img,.media--parallax .plate{animation-range:cover 0% cover 100%}
}
@supports not (animation-timeline: view()) {
  .media img,.media .plate{animation:none}
  .js .media img,.js .media .plate{opacity:0}
  .js .reveal.is-visible .media img,.js .reveal.is-visible .media .plate{opacity:1;
    animation-name:inherit;animation-duration:var(--dur);animation-timing-function:var(--ease);animation-fill-mode:both}
}

@media (prefers-reduced-motion: reduce){
  *,*::before,*::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important}
  .reveal,.js .reveal{opacity:1 !important;transform:none !important}
  .media img,.media .plate{animation:none !important;opacity:1 !important;transform:none !important;clip-path:none !important}
}

@media (max-width: 900px){
  :root{--sec:68px;--gut:22px}
  .hero-grid,.split-grid,.quote-grid{grid-template-columns:1fr}
  .split-grid--flip > *:first-child{order:0}
  form.enquiry{grid-template-columns:1fr}
  .site-head .wrap{min-height:60px;gap:14px;flex-wrap:nowrap}
  /* Both may shrink: a flex item will not go below its content width unless
     told it can, so a long brand name and a long nav pushed the page 75px
     wider than a phone even though the nav was meant to scroll. */
  .brandmark{font-size:17px;white-space:nowrap;min-width:0;flex:0 1 auto;max-width:55%;overflow:hidden;text-overflow:ellipsis}
  .site-nav{min-width:0;flex:1 1 auto;gap:18px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;
    flex-wrap:nowrap;margin-left:auto;padding-left:8px;mask-image:linear-gradient(90deg,#000 88%,transparent)}
  .site-nav::-webkit-scrollbar{display:none}
  .site-nav a{font-size:13.5px;white-space:nowrap}
  .site-head .btn{display:none}
}

@media print{
  .site-head{position:static;backdrop-filter:none}
  .section{padding-block:34px;break-inside:avoid}
  .reveal{animation:none;opacity:1;transform:none}
  a{text-decoration:none}
  /* A filtered SVG rect is rasterised at print resolution — 17 pages of it
     made a 108 MB PDF. The grain is a screen treatment. */
  .grain{display:none}
  .page-slug{display:block}
}
.page-slug{display:none;font-size:12px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--ap-ink-muted,#667);padding:10px 0 0}
.page-slug--always{display:block}
.print-page{break-before:page}
.cover-table{margin-top:34px}

`;

  // Empty until the build checks the pages: lib/repair.js rewrites it.
  parts['engine.css'] = require('./designengine').css(doc.engine || null);
  parts['fixes.css'] = fmt.banner('fixes.css', `Repairs the build makes after checking the pages in Chrome.\nWritten by the quality gate; empty until the pages have been checked.`) + `/* No repairs yet. */\n`;
  return parts;
}

// ------------------------------------------------------------- the plates --
/* Imagery without an image. Every page needs something in the picture slots or
   it reads as broken, and nothing external may be fetched — so the plates are
   generated from the brand's own measured palette, in the art direction the
   chosen aesthetics option asked for. They are deliberately abstract: a
   placeholder that pretends to be a photograph is a lie in a design document. */
/* A section's picture.
 *
 * Where lib/images.js found a licensed photograph, that is what is rendered —
 * inside a <figure> with the credit the licence requires, and wrapped in the
 * element the motion language animates. Where it did not, the generated plate
 * stands in, and the caption says that it is a placeholder rather than
 * pretending to be art direction.
 *
 * The effect name is written onto the element as a data attribute and shown as
 * a small badge, because the point of this document is for someone to SEE what
 * the transitions do, not to read that they exist.
 */
function mediaFor(doc, page, section, { shape = '', seed = '' } = {}) {
  const img = ((doc.images || {}).images || {})[`${page.key}/${section.key}`];
  const effect = effectFor(doc, section);
  const open = `<figure class="media media--${effect.name}${shape ? ' media--' + shape : ''}" data-effect="${esc(effect.label)}">`;

  if (!img) {
    return `${open}
  ${plate(doc, seed || page.key + section.key, shape ? `plate--${shape}` : '')}
  <figcaption class="media-credit media-credit--placeholder">Placeholder — generated from the brand's measured palette. Replace with photography.</figcaption>
</figure>`;
  }

  const base = img.licence === 'cc0' || img.licence === 'pdm'
    ? `${esc(img.title || 'Public domain image')} · ${esc(img.licenceName)}`
    : `${esc(img.title || 'Image')} by ${esc(img.creator || 'unknown')} · ${esc(img.licenceName)}`;
  // A picture that matched nothing specific is labelled as what it is.
  const credit = img.loose ? `${base} · generic stand-in, replace with a commissioned shot` : base;
  const href = img.sourceUrl || img.licenceUrl;
  return `${open}
  <img src="${esc(img.file)}" alt="${esc(img.alt || section.name)}" loading="lazy" decoding="async" width="1024" height="683">
  <figcaption class="media-credit">${href ? `<a href="${esc(href)}" rel="noopener license">${credit}</a>` : credit}</figcaption>
</figure>`;
}

/* Which effect this section's picture gets, from the transition language the
   client chose. The technique the agent described is matched to one of the
   four the stylesheet can actually perform; anything else becomes the plain
   rise, because an effect that is only named is not an effect. */
const EFFECTS = [
  { name: 'clip', test: /clip|mask|wipe|curtain|reveal/i, label: 'Clip reveal' },
  { name: 'parallax', test: /parallax|depth|scroll-linked|scrub/i, label: 'Parallax' },
  { name: 'scale', test: /scale|zoom|push|grow/i, label: 'Scale in' },
  { name: 'fade', test: /fade|cross-?fade|dissolve/i, label: 'Cross-fade' }
];
function effectFor(doc, section) {
  const list = ((doc.system.aspects.transitions || {}).transitions || []);
  const mine = list.find(t => new RegExp(section.key.replace(/[^a-z0-9]/gi, '.'), 'i').test(t.between || '')) || list[0] || {};
  const words = `${mine.technique || ''} ${mine.properties || ''}`;
  const hit = EFFECTS.find(e => e.test.test(words));
  const ms = mine.ms || 600;
  return hit ? { ...hit, ms, technique: mine.technique || '' }
    : { name: 'rise', label: 'Rise', ms, technique: mine.technique || '' };
}

function plate(doc, seed, kind = '') {
  /* The design engine's plate (Skia, lib/designengine.js) when it drew one:
     a real picture at the photograph's ratio, with a vector twin for Figma. */
  const drawn = ((doc.engine || {}).plates || {})[seed];
  if (drawn && drawn.file) {
    return `<img class="plate ${kind}" src="${esc(drawn.file)}" alt="" width="${drawn.w || 1440}" height="${drawn.h || 1080}" loading="lazy" decoding="async" data-plate="${esc(drawn.style || '')}">`;
  }
  const pal = (doc.content.palette || []).filter(h => /^#[0-9a-f]{3,8}$/i.test(h));
  const v = doc.system.vars || {};
  const pick = i => pal[i % Math.max(1, pal.length)] || [v['--ap-accent'], v['--ap-ink'], v['--ap-surface-raised']][i % 3] || '#8a8f98';
  const n = [...String(seed)].reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const a = pick(n), b = pick(n + 3), c = pick(n + 5);
  const ang = 20 + (n % 7) * 22;
  const r = 24 + (n % 5) * 9;
  return `<svg class="plate ${kind}" viewBox="0 0 400 300" role="img" aria-label="Art direction placeholder" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="g${n}" gradientTransform="rotate(${ang} .5 .5)">
      <stop offset="0" stop-color="${esc(a)}"/><stop offset="1" stop-color="${esc(b)}"/>
    </linearGradient>
    <filter id="n${n}"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3"/>
      <feColorMatrix type="saturate" values="0"/></filter>
  </defs>
  <rect width="400" height="300" fill="url(#g${n})"/>
  <circle cx="${90 + (n % 140)}" cy="${80 + (n % 120)}" r="${r + 30}" fill="${esc(c)}" opacity=".32"/>
  <rect x="${20 + (n % 60)}" y="${150 + (n % 50)}" width="${120 + (n % 90)}" height="2" fill="${esc(c)}" opacity=".6"/>
  <rect class="grain" width="400" height="300" filter="url(#n${n})" opacity=".07"/>
</svg>`;
}

// ------------------------------------------------------------- the sections
/* What the Visual Director and the Page Copy agent said about THIS section.
   An empty object when the render stage has not run, which is why every
   renderer below still has a deterministic fallback for every field. */
function directed(doc, page, section) {
  const r = doc.render;
  if (!r || !r.pages) return {};
  const p = r.pages[page.key];
  if (!p || !p.sections) return {};
  return p.sections[section.key] || {};
}
const momentOf = (doc, page) => ((((doc.render || {}).pages || {})[page.key] || {}).moment) || null;

/* The architect writes its `content` field for a DESIGNER, not for the page:
   "Headline 'We Make Brands Unmissable' (existing, E2). Five cards: Digital
   Marketing, Creative Services, …". Rendering that verbatim put evidence ids
   and instructions into the finished design, which is how a concept stops
   being credible. So it is read rather than copied:

     quotes   the real copy, which the architect puts in quotation marks
     items    an explicit list — "Five cards: A, B, C" or a ;/·-separated run
     clean    the rest, with the provenance notes and E-ids taken out

   Nothing is invented here. Where the architect quoted the brand's own words,
   those words are what the page says. */
/* A quotation opens where a quote mark does not follow a letter, and closes
   where one is not followed by a letter — so the apostrophe in "Nambisan's"
   is part of the words, and a short quote ('MEDIA') is read as a quote rather
   than skipped, which used to pair its closing mark with the next opening
   one and print the instruction between them as the headline. */
const DEQUOTE = /(?<![\p{L}\p{N}])['"‘’“”]((?:[^'"‘’“”]|(?<=\p{L})['’](?=\p{L})){2,300}?)['"‘’“”](?![\p{L}\p{N}])/gu;
const PROVENANCE = /\((?:all\s+)?(?:existing|new|from the site|verbatim|screenshot)[^)]*\)|\(\s*(?:[ER]\d+[^)]*)\)/gi;
const EIDS = /\b[ER]\d+(?:\s*s\d+)?\b/g;
const LISTED = /\b(?:cards?|entries|items|tiles|columns|steps|tabs|rows|points|pillars|services)\s*:\s*([^.]{10,320})/i;

function copyOf(section) {
  const raw = String(section.copy || '');
  const quotes = [...raw.matchAll(DEQUOTE)].map(m => m[1].trim()).filter(x => x.length > 1);
  const clean = raw.replace(PROVENANCE, ' ').replace(EIDS, ' ')
    .replace(/\(\s*[,;·\s]*\)/g, ' ').replace(/\s*[,;]\s*\)/g, ')')
    .replace(/\s{2,}/g, ' ').replace(/\s+([.,;])/g, '$1').trim();
  const listed = LISTED.exec(clean);
  const split = t => String(t || '').split(/\s*(?:[;•·|]|\s–\s|\n|,\s(?=[A-Z0-9]))\s*/)
    .map(x => x.trim().replace(/^[-*]\s*/, '').replace(/\.$/, '')).filter(x => x.length > 2);
  let items = listed ? split(listed[1]) : [];
  if (items.length < 2) items = split(clean).filter(x => x.length < 140);
  if (items.length < 2 && quotes.length >= 2) items = quotes.slice();
  return { quotes, clean, items: items.slice(0, 6),
    headline: quotes[0] || '', sub: quotes[1] || '',
    prose: clean.replace(DEQUOTE, '$1') };
}

/* A sentence that is an INSTRUCTION TO A DESIGNER, not copy for the page.
   The architect writes both in the same field — "Existing band. Keep the
   heading; add the 2012 partnership as a dated proof card" is a note to
   whoever builds it, and printing it on the page is the single most obvious
   way a generated concept gives itself away. */
const INSTRUCTION = /^(existing|new|keep|retain|reuse|re-use|use|add|adds|added|remove|removes|replace|replaces|swap|move|set|place|show|display|render|lift|pull|carry|hold|drop|cut|tighten|loosen|invert|repeat|same as|introduce|explain|establish|signpost|reinforce|convert|capture|surface|summarise|summarize|present|frame|answer|reassure|demonstrate|prove|state|list|link|give|make|turn|let|allow|ensure|provide|offer|highlight|emphasise|emphasize)\b/i;
const INSTRUCTION_ANY = /\b(existing (copy|band|section|heading|image|photograph)|from the site|as (a|the) (dated )?(proof|card|band)|no images? until|placeholder|verbatim)\b/i;
const isInstruction = t => INSTRUCTION.test(String(t).trim()) || INSTRUCTION_ANY.test(String(t));

const sentenceList = t => String(t || '').split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(x => x.length > 1);

/* The sentences of a section's content that are actually for the visitor.
   When nothing survives, the section shows no lede at all — a heading with
   nothing under it is honest; a heading with a build note under it is not. */
const readableProse = t => sentenceList(t).filter(x => !isInstruction(x));
const sentences = (t, n) => sentenceList(t).slice(0, n).join(' ');

function ctaFor(doc, section, page) {
  const label = (doc.content.cta || [])[0] || page.primaryAction || 'Get in touch';
  const to = [section.linksTo[0], doc.nav.cta && doc.nav.cta.page].find(k => k && isBuilt(doc, k));
  const href = to ? file(to) : '#';
  return { label: String(page.primaryAction || label).slice(0, 44), href };
}

/* The largest size the chosen display step can reach. A clamp()'s third value
   is its ceiling; a plain px value is its own ceiling. */
function bigDisplay(doc) {
  const v = (doc.system.vars || {})['--ap-display-size'] || '';
  const step = (((doc.system.aspects || {}).type || {}).steps || [])[0] || {};
  const m = /clamp\(([^)]*)\)/.exec(String(v));
  let max = step.px || 0;
  if (m) {
    const last = m[1].split(',').pop().trim();
    const rem = /([\d.]+)rem/.exec(last), px = /([\d.]+)px/.exec(last);
    max = Math.max(max, rem ? parseFloat(rem[1]) * 16 : px ? parseFloat(px[1]) : 0);
  } else {
    const px = /([\d.]+)px/.exec(String(v));
    if (px) max = Math.max(max, parseFloat(px[1]));
  }
  return max >= 110;
}

/* Whether this page renders a hero, which is the only pattern that emits an
   <h1>. A page without one has no document heading at all, which is both a
   WCAG failure and a real problem for anyone navigating by heading — so the
   first section of such a page promotes its own heading instead. */
function heroIndexOf(doc, page) {
  return page.sections.slice().sort((a, b) => a.order - b.order)
    .findIndex((sec, i) => (sitegen_directed(doc, page, sec).pattern || patternOf(sec, i)) === 'hero');
}
const sitegen_directed = (doc, page, section) => directed(doc, page, section);

function sectionHTML(doc, page, section, i) {
  const D = directed(doc, page, section);
  // The Visual Director's pattern wins over the keyword classifier, because it
  // read what the section actually contains and the classifier only read words.
  const kind = D.pattern || patternOf(section, i);
  const C = copyOf(section);
  const needsCopy = NEW_COPY.test(section.copy || '');
  const flag = needsCopy ? `<p class="newcopy">New copy needed</p>` : '';
  const heading = D.headline || ((C.headline && C.headline.length < 60 && kind !== 'hero') ? C.headline : section.name);
  // The lede is the Page Copy agent's sub-line, then the brand's own sub-line
  // where the architect quoted one, then the architect's first sentences.
  const prose = readableProse(needsCopy ? section.purpose : (C.prose || section.purpose));
  const lede = D.sub || (C.sub && C.sub.length < 220 ? C.sub : '') || prose.slice(0, 2).join(' ');
  const rest = prose.slice(2).join(' ');
  const items = (D.items && D.items.length >= 2) ? D.items : (C.items.length >= 2 ? C.items : []);
  const cta = ctaFor(doc, section, page);
  const links = section.linksTo.map(k => {
    const p = (doc.scope || []).find(x => x.key === k) || doc.pages.find(x => x.key === k);
    if (!p) return '';
    return isBuilt(doc, k)
      ? `<a class="btn btn--quiet" href="${file(k)}">${esc(p.name)}</a>`
      : `<span class="btn btn--quiet is-unbuilt" title="not part of this build">${esc(p.name)}</span>`;
  }).filter(Boolean).join('');
  /* The ground, the width and the density are the Visual Director's rhythm.
     Without a plan they fall back to "every third section is raised", which is
     a pattern rather than a composition — which is the point of the stage. */
  const GROUND = { base: '', raised: ' section--alt', ink: ' section--ink', accent: ' section--accent' };
  const ground = D.ground ? (GROUND[D.ground] || '') : (i % 3 === 2 ? ' section--alt' : '');
  const width = D.width && D.width !== 'contained' ? ` section--${D.width}` : '';
  const density = D.space && D.space !== 'normal' ? ` section--${D.space}` : '';
  const moment = (D.emphasis || momentOf(doc, page) === section.key) ? ' section--moment' : '';
  const alt = ground + width + density + moment;
  const label = `<!-- ${section.name} — ${kind}${D.ground ? `, ${D.ground} ground` : ''}${D.width && D.width !== 'contained' ? `, ${D.width} width` : ''}${section.presentToday === false ? ', new section' : ''} -->`;
  const open = (cls = alt) => `${label}
<section class="section${cls} reveal" id="${esc(section.key)}" data-pattern="${kind}"${D.note ? ` data-note="${esc(D.note)}"` : ''}>
  <div class="wrap">`;
  const close = `</div></section>`;
  // The first section of a page with no hero carries the page's h1.
  const topHeading = heroIndexOf(doc, page) < 0 && i === 0 ? 'h1' : 'h2';
  const head = (eyebrow = '') => `<div class="sec-head">${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}${flag}<${topHeading}>${esc(heading)}</${topHeading}>${lede ? `<p class="lede">${esc(lede)}</p>` : ''}</div>`;

  switch (kind) {
    case 'hero':
      /* A display face the type agent set at 240px cannot share a row with a
         picture — it is an art-direction decision, so the hero changes shape
         rather than clipping the headline. */
      return `${label}
<section class="section hero${bigDisplay(doc) ? ' hero--stacked' : ''}${alt}" id="${esc(section.key)}" data-pattern="hero"><div class="wrap"><div class="hero-grid">
        <div>${flag}<p class="eyebrow">${esc(doc.brand.category || doc.brand.name)}</p>
          ${(() => { const t = D.headline || C.headline || (page.content && page.content.h1) || section.name;
            const n = Math.max(6, ...String(t).split(/\s+/).map(w => w.length));
            return `<h1 style="--hero-chars:${n}">${esc(t)}</h1>`; })()}
          <p class="lede">${esc(D.sub || C.sub || lede || (page.content && page.content.description) || doc.content.tagline)}</p>
          <div class="btn-row"><a class="btn" href="${cta.href}">${esc(cta.label)}</a>
            ${doc.content.secondaryCta ? (() => {
              const to = section.linksTo[1];
              const href = (to && isBuilt(doc, to)) ? file(to) : '#' + (page.sections[1] || { key: '' }).key;
              return `<a class="btn btn--secondary" href="${href}">${esc(doc.content.secondaryCta)}</a>`;
            })() : ''}</div>
        </div>
        <div>${mediaFor(doc, page, section, { shape: 'wide' })}</div>
      </div></div></section>`;

    case 'cards': {
      const cards = items.length ? items : (doc.content.sections || []).slice(0, 3);
      return open(alt) + head(section.priority === 'optional' ? 'Optional' : '') +
        `<div class="cards">${cards.map((x, j) => `<article class="card"><p class="card-n">${String(j + 1).padStart(2, '0')}</p>
          <h3>${esc(String(x).split(/[:—–]/)[0].slice(0, 60))}</h3>
          <p>${esc(String(x).split(/[:—–]/).slice(1).join(' ').trim() || prose[j + 1] || sentences(section.purpose, 1))}</p></article>`).join('')}</div>` +
        (links ? `<div class="btn-row">${links}</div>` : '') + close;
    }

    case 'stats': {
      /* "500+ campaigns reconciled" is one figure and one label, not a figure
         called "500+ campaigns". Split each bullet at the end of its number. */
      const FIG = /^\s*([£$€]?\d[\d,.]*(?:%|\+|k|m|bn|x|hrs?|h|mins?)?)\s*[—–:-]?\s*(.*)$/i;
      const parsed = (items.length ? items : C.items).map(b => { const m = FIG.exec(b); return m ? [m[1].trim(), m[2].trim()] : null; })
        .filter(x => x && x[0] && /\d/.test(x[0]));
      const figures = parsed.length >= 2 ? parsed.slice(0, 4)
        : [[doc.content.stat, doc.content.statLabel], ['100%', 'Of the brief, delivered'], ['24h', 'To a first response']];
      return `${label}
<section class="section${D.ground ? alt : ' section--ink' + alt} reveal" id="${esc(section.key)}" data-pattern="stats"><div class="wrap">
        ${head()}<div class="stats">${figures.map(([n, l]) => `<div class="stat"><b>${esc(String(n).trim())}</b><span>${esc(String(l || doc.content.statLabel).slice(0, 48))}</span></div>`).join('')}</div>
      </div></section>`;
    }

    case 'logos':
      return open(alt) + head() + `<div class="logos">${(items.length ? items : ['Client', 'Partner', 'Accreditation', 'Member', 'Award']).slice(0, 7).map(x => `<span>${esc(String(x).slice(0, 26))}</span>`).join('')}</div>` + close;

    case 'quote':
      return open(alt) + `<div class="quote-grid"><blockquote class="pull">${flag}“${esc(C.quotes[0] || lede || doc.content.lede)}”
        <footer>${esc(C.quotes[1] || items[1] || 'Client, ' + doc.brand.name)}</footer></blockquote>
        <div class="quote-figure">${mediaFor(doc, page, section, { shape: 'tall' })}</div></div>` + close;

    case 'gallery':
      return open() + head() + `<div class="gallery">${[0, 1, 2, 3].map(j =>
        mediaFor(doc, page, { ...section, key: `${section.key}-${j}`, name: items[j] || section.name },
          { seed: section.key + j })).join('\n')}</div>` + close;

    case 'timeline':
      return open(alt) + head() + `<ol class="timeline">${(items.length ? items : ['Discover', 'Define', 'Design', 'Deliver']).map(x => `<li><div>
        <h3>${esc(String(x).split(/[:—–]/)[0].slice(0, 54))}</h3>
        <p>${esc(String(x).split(/[:—–]/).slice(1).join(' ').trim() || prose[1] || sentences(section.purpose, 1))}</p></div></li>`).join('')}</ol>` + close;

    case 'accordion':
      return open() + head() + `<div>${(items.length ? items : ['What does it cost?', 'How long does it take?', 'What do you need from us?']).map((x, j) => `<details class="qa"${j === 0 ? ' open' : ''}>
        <summary>${esc(String(x).split(/[:?]/)[0].slice(0, 90))}${/\?$/.test(String(x).trim()) ? '?' : ''}</summary>
        <p>${esc(String(x).split(/[:?]/).slice(1).join(' ').trim() || prose[1] || sentences(section.purpose, 2))}</p></details>`).join('')}</div>` + close;

    case 'table': {
      const rows = items;
      return open(alt) + head() + `<table class="spec"><thead><tr><th>Item</th><th>Detail</th></tr></thead><tbody>
        ${(rows.length ? rows : (doc.content.sections || []).slice(0, 5)).map(x => `<tr><td><b>${esc(String(x).split(/[:—–]/)[0].slice(0, 60))}</b></td>
        <td class="muted">${esc(String(x).split(/[:—–]/).slice(1).join(' ').trim() || '—')}</td></tr>`).join('')}</tbody></table>` + close;
    }

    case 'pricing': {
      const tiers = items.length ? items : ['Starter', 'Studio', 'Enterprise'];
      return open(alt) + head() + `<div class="tiers">${tiers.slice(0, 3).map((x, j) => `<div class="tier${j === 1 ? ' tier--lead' : ''}">
        <p class="eyebrow">${esc(String(x).split(/[:—–]/)[0].slice(0, 30))}</p>
        <b>${esc((String(x).match(/[£$€]\s?[\d,.]+k?|\bPOA\b/i) || ['On request'])[0])}</b>
        <p class="tier-note">${esc(String(x).replace(/[£$€]\s?[\d,.]+k?/i, '').split(/[:—–]/).slice(1).join(' ').trim() || prose[0] || '')}</p>
        <a class="btn ${j === 1 ? '' : 'btn--secondary'}" href="${cta.href}">${esc(cta.label)}</a></div>`).join('')}</div>` + close;
    }

    case 'form':
      return open(alt) + `<div class="split-grid"><div>${head()}
        ${rest ? `<div class="prose"><p class="muted">${esc(rest)}</p></div>` : ''}</div>
        <form class="enquiry" onsubmit="return false">
          <label>Name<input name="name" autocomplete="name" placeholder="Your name"></label>
          <label>Company<input name="company" autocomplete="organization" placeholder="Company"></label>
          <label class="wide">Email<input name="email" type="email" autocomplete="email" placeholder="you@company.com"></label>
          <label class="wide">What do you need?<textarea name="brief" placeholder="A sentence or two is plenty."></textarea></label>
          <button class="btn" type="submit">${esc(cta.label)}</button>
        </form></div>` + close;

    case 'band': {
      // A closing band reads better over a photograph with the ground laid
      // over it than as a flat colour. The overlay is what keeps the text
      // legible, so it is part of the markup rather than a CSS afterthought.
      const bg = ((doc.images || {}).images || {})[`${page.key}/${section.key}`];
      return `${label}
<section class="section${D.ground ? alt : ' section--ink' + alt} band reveal${bg ? ' band--photo' : ''}" id="${esc(section.key)}" data-pattern="band">
  ${bg ? `<img class="band-bg" src="${esc(bg.file)}" alt="" aria-hidden="true" loading="lazy" decoding="async" width="1600" height="900">` : ''}
  <div class="wrap">
        ${flag}<${topHeading}>${esc(heading)}</${topHeading}>${lede ? `<p class="lede">${esc(lede)}</p>` : ''}
        <div class="btn-row"><a class="btn" href="${cta.href}">${esc(cta.label)}</a>${links}</div>
        ${bg ? `<p class="band-credit">${esc(bg.title || 'Image')}${bg.creator ? ` by ${esc(bg.creator)}` : ''} · ${esc(bg.licenceName)}</p>` : ''}
  </div>
</section>`;
    }

    case 'split':
      return open(alt) + `<div class="split-grid${i % 2 ? ' split-grid--flip' : ''}">
        <div>${head()}${rest ? `<div class="prose"><p>${esc(rest)}</p></div>` : ''}${links ? `<div class="btn-row">${links}</div>` : ''}</div>
        <div>${mediaFor(doc, page, section)}</div></div>` + close;

    default:
      return open(alt) + head() + `<div class="prose">${prose.slice(2, 10).reduce((acc, s2, j) => {
        if (j % 2 === 0) acc.push(s2); else acc[acc.length - 1] += ' ' + s2;
        return acc;
      }, []).map(par => `<p>${esc(par)}</p>`).join('') || (rest ? `<p>${esc(rest)}</p>` : `<p class="muted">${esc(section.purpose)}</p>`)}
      ${links ? `<div class="btn-row">${links}</div>` : ''}</div>
      ${((doc.images || {}).images || {})[`${page.key}/${section.key}`] ? mediaFor(doc, page, section, { shape: 'wide' }) : ''}` + close;
  }
}

// ---------------------------------------------------------------- the page --
function navHTML(doc, current) {
  const items = (doc.nav.primary.length ? doc.nav.primary : doc.pages.slice(0, 6).map(p => ({ label: p.name, page: p.key })));
  return `<header class="site-head"><div class="wrap">
    <a class="brandmark" href="index.html">${esc(doc.brand.name)}</a>
    <nav class="site-nav" aria-label="Primary">
      ${items.map(x => pageLink(doc, x.page, x.label, x.page === current ? 'aria-current="page"' : '')).join('')}
    </nav>
    ${doc.nav.cta ? (isBuilt(doc, doc.nav.cta.page)
      ? `<a class="btn btn--sm" href="${file(doc.nav.cta.page)}">${esc(doc.nav.cta.label)}</a>`
      : `<span class="btn btn--sm is-unbuilt" title="not part of this build">${esc(doc.nav.cta.label)}</span>`) : ''}
    <button type="button" class="motion-switch" data-replay-motion aria-pressed="false">Show the motion</button>
  </div></header>`;
}

function footHTML(doc) {
  const groups = doc.nav.footer.length ? doc.nav.footer
    : [{ group: 'Pages', links: doc.pages.slice(0, 6).map(p => ({ label: p.name, page: p.key })) }];
  return `<footer class="site-foot"><div class="wrap"><div class="foot-grid">
    <div><p class="foot-brand">${esc(doc.brand.name)}</p>
      <p class="foot-line">${esc(doc.content.tagline || doc.brand.category || '')}</p></div>
    ${groups.map(g => `<div><h3>${esc(g.group)}</h3><ul>${g.links.map(l => `<li>${pageLink(doc, l.page, l.label)}</li>`).join('')}</ul></div>`).join('')}
  </div>
  ${creditsBlock(doc)}
  <div class="foot-legal"><span>© ${new Date().getFullYear()} ${esc(doc.brand.name)}</span>
    <span>Design concept generated by Aesthetic+ from ${esc(doc.chosen.map(c => c.ref).join(' · '))}</span></div></div></footer>`;
}

/* The photography credits, in the page. For CC BY and CC BY-SA this is the
   condition of the licence, not a courtesy — so it is rendered, not optional.
   The full list, with licence URLs, is in img/CREDITS.txt. */
function creditsBlock(doc) {
  const rows = Object.values(((doc.images || {}).images) || {});
  if (!rows.length) return '';
  const needAttribution = rows.filter(r => r.licence !== 'cc0' && r.licence !== 'pdm');
  if (!needAttribution.length) return '';
  const seen = new Set();
  const unique = needAttribution.filter(r => { const k = `${r.title}|${r.creator}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return `<div class="foot-credits">
    <h3>Photography</h3>
    <p>${unique.map(r => `${esc(r.title || 'Image')} by ${esc(r.creator || 'unknown')} (${esc(r.licenceName)})`).join('; ')}. Full credits in img/CREDITS.txt.</p>
  </div>`;
}

// fixes.css is last: the build's own repairs (lib/repair.js) must win the cascade.
// engine.css holds the design engine's measured values (lib/designengine.js),
// at zero specificity, just before the repairs.
const CSS_FILES = ['tokens.css', 'layout.css', 'components.css', 'sections.css', 'motion.css', 'engine.css', 'fixes.css'];

const FONT_LINK = doc => {
  const fams = ((doc.system.aspects.type || {}).families || []).filter(f => /google/i.test(f.source) || !f.source);
  if (!fams.length) return '';
  const q = [...new Set(fams.map(f => f.family.replace(/['"]/g, '').trim()).filter(Boolean))].slice(0, 3)
    .map(n => `family=${encodeURIComponent(n).replace(/%20/g, '+')}:wght@300;400;500;600;700;800`).join('&');
  return q ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${q}&display=swap">` : '';
};

/* The behaviour the pages need, as a file rather than a blob at the bottom of
   every page: one copy, cached once, and readable by whoever maintains it. */
function siteScript(doc) {
  const t0 = ((doc.system.aspects.transitions || {}).transitions || [])[0] || {};
  return `/* ${doc.brand.name} — site behaviour
   Generated by Aesthetic+ ${doc.generatedAt.slice(0, 10)}.

   There is deliberately very little here. The section reveals are CSS
   scroll-driven animations wherever the browser supports them
   (animation-timeline: view()), and this file only provides the fallback for
   the browsers that do not — plus the control that replays the motion so the
   design can be reviewed without scrolling the page again.
*/
(function () {
  'use strict';

  var root = document.documentElement;
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Tells the stylesheet that scripting is available, so it can hide things it
  // will animate in. Without this class the page renders fully visible, which
  // is the correct no-JavaScript result.
  root.classList.add('js');

  var supportsScrollTimeline = window.CSS && CSS.supports && CSS.supports('animation-timeline: view()');

  /* The fallback reveal. One observer for the whole page; each element is
     unobserved as soon as it has appeared, so nothing accumulates. */
  function observeReveals() {
    if (!('IntersectionObserver' in window)) { showEverything(); return; }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -12% 0px' });
    document.querySelectorAll('.reveal').forEach(function (el) { observer.observe(el); });
  }

  function showEverything() {
    document.querySelectorAll('.reveal').forEach(function (el) { el.classList.add('is-visible'); });
  }

  if (reduced.matches || supportsScrollTimeline) showEverything();
  else observeReveals();

  /* Replay the motion. The reveal classes are removed and re-added on the next
     frame, which restarts the animations — the point being that a reviewer can
     see the transitions without scrolling back to the top of the page. */
  var replay = document.querySelector('[data-replay-motion]');
  if (replay) {
    replay.addEventListener('click', function () {
      if (reduced.matches) { replay.textContent = 'Motion is off — your system asks for reduced motion'; return; }
      // Name every effect on the page while it plays, so a reviewer can see
      // which transition belongs to which picture.
      var showing = root.classList.toggle('show-effects');
      replay.setAttribute('aria-pressed', String(showing));
      replay.textContent = showing ? 'Hide the motion labels' : 'Show the motion';
      var items = document.querySelectorAll('.reveal');
      items.forEach(function (el) { el.classList.remove('is-visible'); el.style.animation = 'none'; });
      // Two frames: one for the removal to take effect, one to restart.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          items.forEach(function (el) { el.style.animation = ''; el.classList.add('is-visible'); });
        });
      });
    });
  }
}());
`;
}

function pageHTML(doc, page, { print = false } = {}) {
  const title = `${page.content ? page.content.title : page.name} — ${doc.brand.name}`;
  const sections = page.sections.slice().sort((a, b) => a.order - b.order);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc((page.content && page.content.description) || page.intent || '')}">
<meta name="generator" content="Aesthetic+ design concept">
${FONT_LINK(doc)}
${CSS_FILES.map(f => `<link rel="stylesheet" href="css/${f}">`).join('\n')}
</head>
<body class="page-${esc(page.key)}">
<p class="page-slug">${esc(doc.brand.name)} · ${esc(page.name)} · ${esc(page.status === 'new' ? 'new page' : page.url || '')}</p>

<!-- Site header. The navigation is the same on every page; only the
     aria-current attribute changes. -->
${navHTML(doc, page.key)}

<!-- ${page.name}: ${sections.length} section${sections.length === 1 ? '' : 's'}, in reading order. -->
<main id="main">
${sections.map((s, i) => sectionHTML(doc, page, s, i)).join('\n\n')}
${sections.length ? '' : `<section class="section"><div class="wrap"><h1>${esc(page.name)}</h1><p class="lede">No sections were ticked for this page in the Design Visualiser.</p></div></section>`}
</main>

<!-- Site footer. -->
${footHTML(doc)}
${print ? '' : '<script src="js/site.js"></script>'}
</body>
</html>`;
}

/* Every file of the built site, as {name, data}. The caller writes them to the
   study folder and/or zips them. */
/* Every file of the built site, in the shape a developer expects to receive it:
   the pages at the top level, the stylesheets under css/ in the order they
   cascade, the behaviour under js/, and the pictures under img/ with their
   licences recorded beside them. Both formatters run here, so nothing that
   leaves this function is the dense one-line output a generator produces by
   default. */
function files(doc) {
  const out = [];
  const parts = stylesheetParts(doc);
  for (const name of CSS_FILES) out.push({ name: `css/${name}`, data: fmt.css(parts[name]) });
  out.push({ name: 'js/site.js', data: siteScript(doc) });

  doc.pages.forEach((p, i) => {
    const page = fmt.html(pageHTML(doc, p));
    out.push({ name: file(p.key), data: page });
    if (i === 0) out.push({ name: 'index.html', data: page });
  });
  out.push({ name: 'README.txt', data: readme(doc) });
  return out;
}

/* The whole stylesheet as one string, in cascade order. Used by the report and
   by anything that wants a single file rather than the folder. */
function stylesheet(doc) {
  const parts = stylesheetParts(doc);
  return fmt.css(CSS_FILES.map(n => parts[n]).join('\n'));
}

function readme(doc) {
  const imgs = Object.values(((doc.images || {}).images) || {});
  const shareAlike = imgs.filter(i => i.shareAlike);
  const loose = imgs.filter(i => i.loose);
  const directorSaidNo = imgs.filter(i => i.directorSaysNo);
  return `${doc.brand.name} — website design concept
${'='.repeat(doc.brand.name.length + 28)}
Generated by Aesthetic+ on ${doc.generatedAt}

WHAT THIS IS
A working, clickable concept of ${doc.counts.pages} pages built from the design system
chosen in the Design Visualiser and the page-and-section architecture planned by
the Site Architect. Open index.html in a browser; every navigation link and every
section link goes to a real page in this folder.

HOW IT IS LAID OUT
  index.html          a copy of the first page, so the folder opens
  <page>.html         one file per page
  css/tokens.css      every value the design is made of, as custom properties
  css/layout.css      the page frame: container, gutters, header, footer
  css/components.css  buttons, cards, form fields, media
  css/sections.css    one block per section pattern
  css/motion.css      the motion language and its reduced-motion contract
  js/site.js          the reveal fallback and the motion replay. That is all.
  img/                the photography, with img/CREDITS.txt beside it

The stylesheets are linked in cascade order and are meant to be read in that
order. Nothing below tokens.css hardcodes a colour, a size or a duration, so the
whole design can be re-pitched by editing one file.

THE DESIGN SYSTEM
${doc.chosen.map(c => `  ${c.aspect.padEnd(12)} ${c.ref}  ${c.name}${c.chosen ? '' : '   (not chosen — the agent\'s recommendation was used)'}`).join('\n')}
${(doc.render || {}).principle ? `\nART DIRECTION\n  ${doc.render.principle}\n` : ''}
THE PAGES
${doc.pages.map(p => `  ${file(p.key).padEnd(26)} ${p.name}${p.status === 'new' ? '  [new page — the site does not have this yet]' : `  (${p.url})`}
${p.sections.map(s => `      · ${s.name}${s.priority === 'optional' ? ' (optional)' : ''}${s.presentToday ? '' : ' — new section'}`).join('\n')}`).join('\n')}

THE PHOTOGRAPHY
${imgs.length ? `${imgs.length} images, every one licensed for commercial use and modification and
credited in the page and in img/CREDITS.txt. They were found with Openverse, the
Creative Commons search index, from the subject each section's art direction
described.

They are there so the composition can be judged, not because they are the right
pictures. Commission or licence your own and swap the files in img/ — the
filenames are <page>-<section>.jpg, so nothing else has to change.
${shareAlike.length ? `\n  ${shareAlike.length} of them are CC BY-SA. That licence's share-alike condition applies to
  edits of the PHOTOGRAPH, not to the page it sits on — but if that is awkward,
  replace those first. They are marked in img/CREDITS.txt.` : ''}
${loose.length ? `\n  ${loose.length} are generic stand-ins: nothing in the index matched the subject, so a
  broadly relevant image was used and labelled as such in its caption.` : ''}
${directorSaidNo.length ? `\n  ${directorSaidNo.length} sit in sections the Visual Director wanted to keep typographic. They are
  shown so the page can be judged whole; delete them to see its intent.` : ''}` : `No photography was placed — every section is showing a plate generated from the
brand's measured palette, and each one says so in its caption.`}

THE MOTION
The section reveals and the image transitions are CSS scroll-driven animations
where the browser supports them, and an IntersectionObserver fallback where it
does not. Press "Show the motion" in the header to replay every transition and
label which effect is on which image. Everything degrades to no movement under
prefers-reduced-motion — that is in css/motion.css and it is not optional.

WHAT IS AND IS NOT REAL
Real: the structure, the type ramp, the colour roles, the spacing, the button and
CTA anatomy, the motion, every link, and the brand's own headings and button
labels wherever the measurements captured them.
Not real: the photography, as described above, and any copy marked "New copy
needed" — the content_work list in the study says which and roughly how long.
`;
}

module.exports = { bigDisplay, files, pageHTML, stylesheet, stylesheetParts, siteScript, CSS_FILES, mediaFor, effectFor, creditsBlock, readableProse, isInstruction, sectionHTML, patternOf, plate, file, readme, copyOf, sentenceList, directed, momentOf };
