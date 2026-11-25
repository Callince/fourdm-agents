// A picture of each option.
//
// An option described only in numbers and CSS is a specification, not a design
// presentation — you cannot choose between six directions you cannot see. This
// renders every option as a real, standalone page: the option's own tokens and
// CSS applied to a harness built from the BRAND'S OWN measured content, so the
// six previews differ by design rather than by placeholder text.
//
// Two sources for the markup, in order:
//   1. what the agent wrote — `preview.html` (it is asked for one), else `code.html`
//   2. a shared harness, so options can be compared like for like
//
// The CSS and markup come from a language model, so nothing executes: scripts,
// event-handler attributes and javascript: URLs are stripped, the page is
// served with a restrictive CSP, and the UI frames it sandboxed.
'use strict';
const tokens = require('./tokens');

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uniq = a => [...new Set(a)];

/* Model-written markup is untrusted. Keep the design, remove the behaviour. */
function sanitiseHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    .replace(/(href|src|action)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"')
    .slice(0, 60000);
}
function sanitiseCss(css) {
  return String(css || '')
    .replace(/<\/?(style|script)[^>]*>/gi, '')
    .replace(/expression\s*\(/gi, 'x(')
    .replace(/@import[^;]*;/gi, '')            // no external fetches from the preview
    .replace(/behavior\s*:/gi, 'x:')
    // A site-relative url() (the brand's /fonts/…, /img/…) cannot load inside
    // the sandboxed preview and only fills the console with CSP refusals.
    // The entry is removed with its format() and comma so a src list stays valid.
    .replace(/url\(\s*(['"]?)(?!https:|data:)[^)'"]*\1\s*\)\s*(?:format\([^)]*\)\s*)?,?/gi, '')
    .replace(/,\s*(?=[;}])/g, '')
    .slice(0, 120000);
}

/* The brand's own words and colours, pulled out of the measurements. A preview
   set in the client's real headings reads as their site; one set in lorem ipsum
   reads as a template. */
function brandContent(site) {
  const pages = ((site.brand || {}).pages || []).filter(p => p.collect && !p.collect.error);
  const c = (pages[0] || {}).collect || {};
  const sections = ((c.sections || {}).sections || []).map(s => s.heading).filter(Boolean);
  const controls = c.controls || [];
  const combos = (c.type || {}).combos || [];
  const samples = combos.map(x => (x.sample || '').trim()).filter(t => t.length > 3);
  const longest = samples.slice().sort((a, b) => b.length - a.length);
  const colours = ((c.aesthetics || {}).colours || []).map(x => x.hex);

  const cta = uniq(controls.filter(x => x.kind === 'button' && x.name).map(x => x.name));
  const nav = uniq(controls.filter(x => x.kind === 'nav' && x.name && x.name.length < 26).map(x => x.name));
  return {
    brand: (site.client || {}).brand || 'Brand',
    title: (c.doc || {}).title || '',
    h1: (c.doc || {}).h1 || (site.client || {}).brand || 'Headline',
    tagline: ((c.doc || {}).description || '').slice(0, 150),
    sections: sections.length ? sections : ['Services', 'Why us', 'Our work', 'Contact'],
    nav: nav.length ? nav.slice(1, 7) : ['About', 'Services', 'Work', 'Contact'],
    cta: cta.length ? cta : ['Get in touch'],
    secondaryCta: cta[1] || 'See our work',
    body: longest.find(t => t.length > 60)
      || ((c.doc || {}).description || '')
      || 'This paragraph is set in the brand’s own words wherever the measurements captured enough of them.',
    lede: longest.find(t => t.length > 25 && t.length <= 90) || sections[1] || '',
    stat: samples.find(t => /^\d+\+?$/.test(t)) || '500+',
    statLabel: samples.find(t => /^[A-Z][a-z].{6,30}$/.test(t)) || 'Clients served',
    palette: colours.slice(0, 6)
  };
}

/* Every option's CSS targets the SITE's selectors, not this harness's, so a
   preview built on CSS alone comes out looking identical for all six. The
   spec, however, is structured — colour roles, scale steps, button anatomy,
   leading, spacing — and those ARE the design decisions. They are read out
   here into one normalised set of --ap-* variables that the harness consumes,
   so each preview differs because the option differs, deterministically.
   The option's own CSS is still appended afterwards and still wins. */
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const firstHex = v => { const m = HEX.exec(String(v == null ? '' : v)); return m ? m[0] : null; };
const px = v => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? `${v}px` : null;
  const s2 = String(v).trim();
  if (/^-?[\d.]+$/.test(s2)) return `${s2}px`;
  const m = /(-?[\d.]+)\s*(px|rem|em|%|ch|vw)/.exec(s2);
  return m ? m[0].replace(/\s+/g, '') : null;
};
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };
// A model fills these fields, so a list is sometimes an object, a string, or
// absent. Nothing in previewVars may assume a shape.
const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object') ? Object.values(v) : [];
const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};

function previewVars(option, aspect) {
  try { return derive(option, aspect); }
  catch (e) { return { css: '', vars: {}, error: String(e.message).slice(0, 160) }; }
}
function derive(option, aspect) {
  const spec = obj(option.spec);
  const out = {};
  const set = (k, v) => {
    if (v == null || v === '' || v === 'none') return;
    const val = String(v).trim();
    // A value with a prose tail ("#14050c (near-black maroon)") is cut at the
    // first em dash, bracket or semicolon; a value that is ONLY prose is dropped.
    const clean = val.split(/\s+[—–]|\s+\(|;|\{|\}/)[0].trim();
    if (!clean || /^[A-Za-z][A-Za-z\s,']{14,}$/.test(clean)) return;   // a sentence, not a value
    out[k] = clean;
  };

  // ---- colour (aesthetics, but any option may declare roles) --------------
  const roles = {};
  for (const r of arr(obj(spec.colour).roles)) {
    const key = String(r.token || '').toLowerCase().replace(/[^a-z-]/g, '');
    const hex = firstHex(r.value);
    if (key && hex) roles[key] = hex;
  }
  set('--ap-surface', roles.surface || firstHex(obj(spec.colour).ground));
  set('--ap-surface-raised', roles['surface-raised'] || roles.surfaceraised);
  set('--ap-ink', roles.ink);
  set('--ap-ink-muted', roles['ink-muted'] || roles.inkmuted);
  set('--ap-accent', roles.accent);
  set('--ap-accent-ink', roles['accent-ink'] || roles.accentink);
  set('--ap-line', roles.line);

  // ---- type ---------------------------------------------------------------
  for (const f of arr(spec.families)) {
    // The family name comes FIRST. Several agents put only the fallback in
    // `fallback_stack`, and taking that verbatim set the whole typography
    // preview in Arial — for a typography option, that is the one thing it
    // must not do.
    const named = String(f.family || '').replace(/\b(variable|vf|web)\b/gi, '').trim();
    const stack = [named ? `"${named}"` : '', f.fallback_stack || 'system-ui, sans-serif']
      .filter(Boolean).join(', ');
    const role = String(f.role || '').toLowerCase();
    if (!stack) continue;
    if (/display|heading|headline/.test(role)) set('--ap-font-display', stack);
    if (/body|text/.test(role)) set('--ap-font-body', stack);
    if (!out['--ap-font-display']) set('--ap-font-display', stack);
    if (!out['--ap-font-body']) set('--ap-font-body', stack);
  }
  const steps = arr(obj(spec.scale).steps);
  const pick = re => steps.find(x => re.test(String(x.token || x.use || '').toLowerCase()));
  const display = pick(/display|hero|h1|headline|stat/) || steps[0];
  const h2 = pick(/h2|section|title|sub/) || steps[1];
  const body = pick(/body|paragraph|base|prose/) || steps[steps.length - 1];
  const sizeOf = st => st && (st.clamp || px(st.px_desktop) || px(st.px));
  set('--ap-display-size', sizeOf(display));
  set('--ap-display-weight', display && display.weight);
  set('--ap-display-tracking', display && display.tracking_em != null ? `${display.tracking_em}em` : null);
  set('--ap-display-case', display && display.case && display.case !== 'none' ? (display.case === 'upper' ? 'uppercase' : display.case) : null);
  set('--ap-h2-size', sizeOf(h2));
  set('--ap-body-size', sizeOf(body) || px(obj(spec.scale).base_px));

  // ---- rhythm -------------------------------------------------------------
  for (const l of arr(spec.leading)) {
    const r = String(l.role || '').toLowerCase(), v = num(l.line_height);
    if (v == null) continue;
    if (/body|paragraph|base/.test(r)) set('--ap-leading-body', v);
    if (/display|h1|hero/.test(r)) set('--ap-leading-display', v);
    if (/h2|heading/.test(r)) set('--ap-leading-heading', v);
  }
  const measure = obj(spec.measure);
  set('--ap-measure', measure.body_ch_desktop ? `${measure.body_ch_desktop}ch` : px((measure.max_width_rule || '').replace(/.*:/, '')));
  const scale = obj(spec.spacing_scale);
  const stepPx = arr(scale.steps).map(num).filter(Boolean).sort((a, b) => a - b);
  set('--ap-space', px(stepPx.find(x => x >= 16 && x <= 32) || scale.base_px));
  set('--ap-section-space', px(stepPx.filter(x => x >= 48)[0] || stepPx[stepPx.length - 1]));

  // ---- controls (cta / buttons) -------------------------------------------
  const an = obj(spec.anatomy);
  const sizes = arr(spec.sizes);
  const md = sizes.find(x => /md|medium|default|base/i.test(String(x.size))) || sizes[0] || {};
  set('--ap-btn-h', px(an.height_px || md.height_px));
  set('--ap-btn-pad', an.padding || (md.padding_x_px ? `0 ${md.padding_x_px}px` : null));
  set('--ap-btn-radius', px(an.radius_px != null ? an.radius_px : md.radius_px));
  set('--ap-btn-size', px(md.font_px));
  const hier = arr(spec.hierarchy).concat(arr(spec.variants));
  const primary = hier.find(x => /primary/i.test(String(x.level || x.variant))) || hier[0];
  if (primary) {
    set('--ap-accent', out['--ap-accent'] || firstHex(primary.appearance));
    const hexes = String(primary.appearance || '').match(new RegExp(HEX.source, 'g')) || [];
    if (hexes[1]) set('--ap-accent-ink', hexes[1]);
  }
  for (const st of arr(spec.states)) {
    if (/hover/i.test(String(st.state))) { set('--ap-accent-hover', firstHex(st.change)); set('--ap-motion', st.duration_ms ? `${st.duration_ms}ms` : null); set('--ap-ease', st.easing && st.easing !== 'none' ? st.easing : null); }
  }

  // ---- depth / composition ------------------------------------------------
  const depth = obj(spec.depth);
  set('--ap-radius', px(arr(depth.radius_scale_px).map(num).filter(x => x > 0)[0]));
  // Spec fields carry prose as often as values ("none — 1px hairline instead"),
  // so a shadow is only used when it actually parses as one.
  const isShadow = v => /^(inset\s+)?-?[\d.]+(px|rem|em)\s+-?[\d.]+(px|rem|em)/.test(String(v || '').trim());
  const elev = arr(depth.elevation).find(e => e && isShadow(e.shadow));
  set('--ap-elevation', elev && String(elev.shadow).split(/\s+—|\s+--|;/)[0].trim());
  const comp = obj(spec.composition);
  set('--ap-container', px(comp.container_px));
  set('--ap-gutter', px(comp.gutter_px));

  // ---- motion (transitions) ----------------------------------------------
  const t0 = arr(spec.transitions)[0];
  if (t0) { set('--ap-motion', t0.duration_ms ? `${t0.duration_ms}ms` : null); set('--ap-ease', t0.easing); }

  const body2 = Object.entries(out).map(([k, v]) => `  ${k}: ${String(v).replace(/[;{}<>]/g, '')};`).join('\n');
  return { css: body2 ? `:root{\n${body2}\n}` : '', vars: out };
}

/* A neutral base so that whatever the option does NOT style still looks like a
   page rather than an unstyled document. Deliberately plain: every visible
   decision in the preview should come from the option, not from here. */
const BASE = `
  *,*::before,*::after{box-sizing:border-box}
  html{-webkit-text-size-adjust:100%}
  body{margin:0;
       font-family:var(--ap-font-body, system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);
       font-size:var(--ap-body-size, 16px);
       line-height:var(--ap-leading-body, 1.55);
       color:var(--ap-ink, #15171c);
       background:var(--ap-surface, #fff)}
  img{max-width:100%;display:block}
  a{color:inherit}
  h1{font-family:var(--ap-font-display, inherit);
     font-size:var(--ap-display-size, clamp(34px,5vw,60px));
     line-height:var(--ap-leading-display, 1.05);
     font-weight:var(--ap-display-weight, 700);
     letter-spacing:var(--ap-display-tracking, -0.02em);
     text-transform:var(--ap-display-case, none);
     margin:0 0 .4em}
  h2{font-family:var(--ap-font-display, inherit);
     font-size:var(--ap-h2-size, clamp(22px,2.6vw,32px));
     line-height:var(--ap-leading-heading, 1.2);
     margin:0 0 .5em}
  h3{font-family:var(--ap-font-display, inherit);font-size:1.12em;margin:0 0 .5em}
  p,li{max-width:var(--ap-measure, 66ch);margin:0 0 1em}
  .lede{font-size:1.1em;opacity:.85}
  .ap-wrap{max-width:var(--ap-container, 1120px);margin:0 auto;padding:0 var(--ap-gutter, 32px)}
  .ap-nav{display:flex;align-items:center;gap:28px;padding:20px 0;flex-wrap:wrap}
  .ap-nav .ap-brand{font-weight:700;margin-right:auto;font-family:var(--ap-font-display, inherit)}
  .ap-nav a{text-decoration:none;font-size:14px;color:var(--ap-ink-muted, inherit)}
  .section{padding:var(--ap-section-space, 72px) 0}
  .hero{padding-top:calc(var(--ap-section-space, 72px) * .6)}
  .ap-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:var(--ap-space, 20px);
            margin-top:var(--ap-space, 24px)}
  .card{padding:var(--ap-space, 22px);
        background:var(--ap-surface-raised, transparent);
        border:1px solid var(--ap-line, rgba(128,128,128,.24));
        border-radius:var(--ap-radius, 10px);
        box-shadow:var(--ap-elevation, none)}
  .card p{font-size:.92em;color:var(--ap-ink-muted, inherit)}
  .ap-stats{display:flex;gap:48px;flex-wrap:wrap;margin-top:var(--ap-space, 28px)}
  .stat{font-family:var(--ap-font-display, inherit);
        font-size:var(--ap-display-size, clamp(34px,5vw,60px));
        line-height:1;font-weight:var(--ap-display-weight, 700);
        letter-spacing:var(--ap-display-tracking, -0.02em);
        color:var(--ap-accent, inherit);font-variant-numeric:tabular-nums}
  .stat-label{font-size:.86em;color:var(--ap-ink-muted, inherit);margin-top:.4em}
  .ap-row{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-top:var(--ap-space, 24px)}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;
       min-height:var(--ap-btn-h, 48px);
       padding:var(--ap-btn-pad, 0 26px);
       border-radius:var(--ap-btn-radius, var(--ap-radius, 8px));
       border:2px solid transparent;
       background:var(--ap-accent, #15171c);
       color:var(--ap-accent-ink, #fff);
       font:inherit;font-size:var(--ap-btn-size, 1em);font-weight:600;cursor:pointer;text-decoration:none;
       transition:background var(--ap-motion, 160ms) var(--ap-ease, ease)}
  .btn:hover{background:var(--ap-accent-hover, var(--ap-accent, #15171c))}
  .btn--secondary,.btn--ghost{background:transparent;color:var(--ap-accent, inherit);border-color:currentColor}
  .btn--sm{min-height:auto;padding:8px 16px;font-size:.86em}
  .btn--lg{min-height:calc(var(--ap-btn-h, 48px) + 8px);font-size:1.1em;padding:0 34px}
  .btn[disabled]{opacity:.45;cursor:not-allowed}
  .link{color:var(--ap-accent, inherit);text-underline-offset:4px}
  input,select{min-height:var(--ap-btn-h, 44px);padding:0 12px;
       border:1px solid var(--ap-line, rgba(128,128,128,.4));
       border-radius:var(--ap-btn-radius, var(--ap-radius, 8px));
       background:var(--ap-surface, #fff);color:inherit;font:inherit}
  input[type=checkbox]{min-height:auto}
  .band{border-top:1px solid var(--ap-line, rgba(128,128,128,.2))}
  .band--b{background:var(--ap-accent, #15171c);color:var(--ap-accent-ink, #fff)}
  .band--b .btn{background:var(--ap-accent-ink, #fff);color:var(--ap-accent, #15171c)}
  .band--b .btn--secondary{background:transparent;color:var(--ap-accent-ink, #fff)}
  .band--c{background:var(--ap-surface-raised, transparent)}
  .ap-hand{font:12px/1.6 ui-monospace,Menlo,monospace;opacity:.6;margin:0;max-width:none;
       padding:10px 0;border-top:1px dashed var(--ap-line, rgba(128,128,128,.35))}
  .ap-swatches{display:flex;gap:10px;flex-wrap:wrap;margin-top:var(--ap-space, 22px)}
  .ap-swatch{width:82px}
  .ap-swatch i{display:block;height:58px;border-radius:var(--ap-radius, 8px);border:1px solid rgba(128,128,128,.28)}
  .ap-swatch span{display:block;font:11px/1.5 ui-monospace,Menlo,monospace;opacity:.7;margin-top:5px}
  .ap-note{font:12px/1.6 ui-monospace,Menlo,monospace;opacity:.55;max-width:none;
       padding:14px 0 0;border-top:1px solid var(--ap-line, rgba(128,128,128,.2));margin-top:44px}
`;

/* One skeleton for every aspect, so six previews can be compared like for like,
   with the part that aspect governs given the room. It carries both semantic
   elements and the class names option CSS conventionally targets (.btn, .card,
   .section), which is what lets an option's own stylesheet actually bite. */
function harness(aspect, b) {
  const nav = b.nav.map(n => `<a href="#">${esc(n)}</a>`).join('');
  const cta = `<a class="btn btn--primary" href="#">${esc(b.cta[0])}</a>
      <a class="btn btn--secondary" href="#">${esc(b.secondaryCta)}</a>`;
  const hero = `
    <header class="ap-wrap">
      <nav class="ap-nav"><span class="ap-brand">${esc(b.brand)}</span>${nav}</nav>
    </header>
    <section class="section hero">
      <div class="ap-wrap">
        <h1>${esc(b.h1)}</h1>
        ${b.tagline ? `<p class="lede">${esc(b.tagline)}</p>` : ''}
        <div class="ap-row">${cta}</div>
      </div>
    </section>`;

  const prose = `
    <section class="section">
      <div class="ap-wrap">
        <h2>${esc(b.sections[1] || 'What we do')}</h2>
        <p>${esc(b.body)}</p>
        <p>${esc(b.body.split('. ').slice(0, 2).join('. '))}</p>
        <h3>${esc(b.sections[2] || 'How it works')}</h3>
        <ul><li>${esc(b.sections[3] || 'One partner')}</li><li>${esc(b.sections[4] || 'Measured end to end')}</li><li>${esc(b.lede || 'Built to last')}</li></ul>
      </div>
    </section>`;

  const cards = `
    <section class="section">
      <div class="ap-wrap">
        <h2>${esc(b.sections[2] || 'Services')}</h2>
        <div class="ap-cards">
          ${b.sections.slice(0, 3).map(s => `<div class="card"><h3>${esc(s)}</h3><p>${esc(b.body.slice(0, 90))}…</p><a class="btn btn--sm btn--ghost" href="#">${esc(b.cta[0])}</a></div>`).join('')}
        </div>
      </div>
    </section>`;

  const stats = `
    <section class="section stats">
      <div class="ap-wrap">
        <h2>${esc(b.sections[5] || 'By the numbers')}</h2>
        <div class="ap-stats">
          ${['15+', b.stat, '100+'].map((n, i) => `<div><div class="stat">${esc(n)}</div><div class="stat-label">${esc(i === 1 ? b.statLabel : i ? 'Specialists' : 'Years')}</div></div>`).join('')}
        </div>
      </div>
    </section>`;

  const buttons = `
    <section class="section">
      <div class="ap-wrap">
        <h2>The control system</h2>
        <div class="ap-row">
          <button class="btn btn--primary btn--lg">${esc(b.cta[0])}</button>
          <button class="btn btn--primary">${esc(b.cta[0])}</button>
          <button class="btn btn--primary btn--sm">${esc(b.cta[0])}</button>
        </div>
        <div class="ap-row">
          <button class="btn btn--secondary">${esc(b.secondaryCta)}</button>
          <button class="btn btn--ghost">${esc(b.nav[0] || 'Learn more')}</button>
          <button class="btn btn--primary" disabled>Disabled</button>
          <a class="link" href="#">${esc(b.nav[1] || 'A text link')}</a>
        </div>
        <div class="ap-row">
          <label><input type="checkbox"> Remember me</label>
          <select><option>${esc(b.sections[1] || 'Choose')}</option></select>
          <input type="text" placeholder="Your email">
        </div>
      </div>
    </section>`;

  const swatch = (hex, label) => `<div class="ap-swatch"><i style="background:${esc(hex)}"></i><span>${esc(label || hex)}</span></div>`;
  const swatches = (b.optionPalette && b.optionPalette.length) ? `
    <section class="section">
      <div class="ap-wrap">
        <h2>Ground and accent</h2>
        <div class="ap-swatches">${b.optionPalette.map(c => swatch(c.value, c.token)).join('')}</div>
        <p class="ap-hand">This option’s palette. The site’s current colours, for comparison: ${b.palette.map(esc).join('  ')}</p>
      </div>
    </section>` : (b.palette.length ? `
    <section class="section">
      <div class="ap-wrap">
        <h2>The site’s colours today</h2>
        <div class="ap-swatches">${b.palette.map(h => swatch(h)).join('')}</div>
        <p class="ap-hand">This option does not restate the palette, so the measured one is shown.</p>
      </div>
    </section>` : '');

  const bands = `
    <section class="section band band--a"><div class="ap-wrap"><h2>${esc(b.sections[0] || 'First')}</h2><p>${esc(b.body.slice(0, 160))}</p></div></section>
    <section class="section band band--b"><div class="ap-wrap"><h2>${esc(b.sections[1] || 'Second')}</h2><p>${esc(b.body.slice(0, 160))}</p><div class="ap-row">${cta}</div></div></section>
    <section class="section band band--c"><div class="ap-wrap"><h2>${esc(b.sections[2] || 'Third')}</h2><p>${esc(b.body.slice(0, 160))}</p></div></section>`;

  switch (aspect) {
    case 'type': return hero + prose + stats + cards;
    case 'rhythm': return hero + prose + cards;
    case 'cta': return hero + cards + stats + `<section class="section"><div class="ap-wrap"><h2>Ready when you are</h2><div class="ap-row">${cta}</div></div></section>`;
    case 'buttons': return hero + buttons + cards;
    case 'transitions': return hero + bands;
    case 'aesthetics': return hero + swatches + cards + stats;
    default: return hero + prose + cards;
  }
}

/* The note under every preview. A still image cannot show motion, and saying so
   is better than letting someone conclude the transition option does nothing. */
const NOTE = {
  transitions: 'Section transitions are motion — this still shows the grounds, type and spacing the option sets, not the movement between them. The specification states every duration, easing and distance.',
  default: 'Rendered from this option’s own tokens and CSS, applied to your site’s real headings, copy and button labels. It is a demonstration of the design decisions, not a rebuild of your page.'
};

/* Families the preview can really load. Anything the spec names is offered to
   Google Fonts; if Google does not have it the stylesheet 404s harmlessly and
   the fallback stack applies, which is exactly the behaviour the option
   specifies anyway. Only the family NAME is sent — nothing about the brand. */
function fontLink(option) {
  const fams = [];
  for (const f of arr(obj(option.spec).families)) {
    const n = String(f.family || '').replace(/\b(variable|vf|web|fallback)\b/gi, '').replace(/["']/g, '').trim();
    if (n && /^[A-Za-z][A-Za-z0-9 .-]{2,34}$/.test(n) && !/^(system|arial|helvetica|georgia|times|courier|verdana|tahoma|impact)/i.test(n)) {
      const weights = arr(f.weights).map(w => parseInt(w, 10)).filter(w => w >= 100 && w <= 900);
      fams.push(encodeURIComponent(n).replace(/%20/g, '+') + (weights.length ? ':wght@' + [...new Set(weights)].sort((a, b) => a - b).join(';') : ':wght@300;400;600;700'));
    }
  }
  const uniqFams = [...new Set(fams)].slice(0, 3);
  return uniqFams.length
    ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?${uniqFams.map(f => 'family=' + f).join('&')}&display=swap">`
    : '';
}

function compose(option, aspect, site, { viewport = 'desktop', scheme = 'auto' } = {}) {
  const b = brandContent(site);
  // The option's own colour roles, so the swatch row shows what it proposes
  // rather than what the site has today.
  b.optionPalette = arr(obj(obj(option.spec).colour).roles)
    .map(r => ({ token: String(r.token || '').slice(0, 24), value: firstHex(r.value) }))
    .filter(r => r.value).slice(0, 8);
  const tk = tokens.fromOption(option, aspect);
  /* `preview.html` is written to BE looked at, so it replaces the harness.
     `code.html` is implementation markup — a fragment showing one rule — and
     using it as the whole preview produced a page with a single heading on it.
     It is appended to the harness instead, as what the option introduces. */
  const demo = String((option.preview && option.preview.html) || '').trim();
  const codeHtml = String((option.code && option.code.html) || '').trim();
  const agentCss = (option.preview && option.preview.css) || '';
  const body = demo.length > 120
    ? sanitiseHtml(demo)
    : harness(aspect, b) + (codeHtml.length > 40
      ? `<section class="section ap-markup"><div class="ap-wrap"><h2>The markup this option introduces</h2>${sanitiseHtml(codeHtml)}</div></section>`
      : '');
  const derived = previewVars(option, aspect);
  const css = [
    // Order matters: the derived variables first, then the base that consumes
    // them, then the option's own tokens and CSS — which still win outright
    // wherever they actually target these elements.
    derived.css,
    BASE,
    tk.length ? tokens.css(tk) : '',
    sanitiseCss((option.code && option.code.css) || ''),
    sanitiseCss(agentCss)
  ].filter(Boolean).join('\n');
  const width = viewport === 'phone' ? 390 : 1200;
  const fonts = fontLink(option);
  /* Options that ship a dark mode put it behind `prefers-color-scheme` AND the
     `[data-theme]` convention. A document cannot force the media query, so the
     toggle drives the attribute — which is what the options actually write. */
  const dark = scheme === 'dark';
  /* An option only has a dark register if it wrote one — either with the
     [data-theme] convention, a prefers-color-scheme block, or colour roles
     whose surface is actually dark. Asked for dark when there is none, the
     preview would render identically and quietly imply the option covers it. */
  const hasDarkRules = /\[data-theme\s*=\s*["']?dark|prefers-color-scheme\s*:\s*dark/i.test(css);
  const surface = derived.vars['--ap-surface'];
  const darkSurface = surface ? (() => {
    const m = /^#([0-9a-f]{6})/i.exec(surface);
    if (!m) return false;
    const n2 = parseInt(m[1], 16);
    return (((n2 >> 16 & 255) * 0.299 + (n2 >> 8 & 255) * 0.587 + (n2 & 255) * 0.114) / 255) < 0.4;
  })() : false;
  const noDark = dark && !hasDarkRules && !darkSurface;
  return `<!doctype html><html lang="en"${dark ? ' data-theme="dark" style="color-scheme:dark"' : ' data-theme="light"'}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; img-src data: https:; font-src https://fonts.gstatic.com data:; form-action 'none'; base-uri 'none'">
<title>${esc(option.name || option.ref || 'Option')} — preview</title>
${fonts}
<style>${css}</style></head>
<body class="ap-preview ap-${esc(aspect)} ap-${esc(viewport)}" style="max-width:${width}px;margin:0 auto">
${body}
<div class="ap-wrap">${noDark ? `<p class="ap-hand">You asked to see this option in dark. It does not define a dark register — no prefers-color-scheme block, no [data-theme] rules and no dark surface in its colour roles — so this is its only scheme.</p>` : ''}<p class="ap-note">${esc(NOTE[aspect] || NOTE.default)}</p></div>
</body></html>`;
}

module.exports = { compose, brandContent, harness, previewVars, sanitiseHtml, sanitiseCss, BASE };
