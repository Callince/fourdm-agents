// The design engine pass of a website build — measured decisions, not guesses.
//
// Runs after the photography is collected and before the pages are written,
// so the pages are generated WITH the measurements:
//
//   colour   every text/ground pair of the palette judged by WCAG 2 and APCA;
//            the nearest lightness-only fix for any pair that fails; tonal
//            scales in OKLCH; the dominant colours of every photograph and how
//            far each sits from the brand
//   type     every headline shaped with the real font (HarfBuzz) at 390, 768
//            and 1440px: the largest size at which its longest word fits the
//            column and it takes no more lines than the design allows. The hero
//            always uses the measured size (it replaces a per-character guess);
//            any other heading only where the specified size would overflow
//   layout   the hero composition solved by constraint (grid, baseline,
//            clear-space, optical centre) at desktop and phone, and the spacing
//            scale checked against the baseline
//   plates   an art-direction plate drawn with Skia for every section still
//            waiting for a photograph (JPEG for the page, SVG for Figma)
//
// Everything lands in design/engine.json and css/engine.css. The engine is an
// enrichment: if the Python side is unavailable, the build carries on exactly
// as before and says so once.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('./engine');
const fmt = require('./format');

const WIDTHS = [390, 768, 1440];
const VERSION = 1;

const pxOf = (v, d = null) => {
  const s = String(v == null ? '' : v);
  const m = /(-?[\d.]+)\s*(px|rem|em)?/.exec(s);
  if (!m) return d;
  const n = parseFloat(m[1]);
  return isFinite(n) ? (m[2] === 'rem' || m[2] === 'em' ? n * 16 : n) : d;
};
const emOf = v => { const m = /(-?[\d.]+)\s*em/.exec(String(v || '')); return m ? parseFloat(m[1]) : 0; };
const hexOf = v => (/^#[0-9a-f]{3,8}$/i.test(String(v || '').trim()) ? String(v).trim() : null);

/* The geometry the stylesheet gives the copy, per viewport width — the same
   numbers sitegen's CSS produces, so the measure the engine fits to is the
   measure the browser lays out. */
function geometry(doc) {
  const v = doc.system.vars || {};
  const maxw = pxOf(v['--ap-container'], 1180);
  const gutter = pxOf(v['--ap-gutter'], 32);
  return {
    maxw, gutter,
    gut: vw => (vw <= 900 ? 22 : gutter),
    wrap: vw => Math.min(maxw, vw) - 2 * (vw <= 900 ? 22 : gutter),
    heroText: (vw, stacked) => {
      const wrap = Math.min(maxw, vw) - 2 * (vw <= 900 ? 22 : gutter);
      if (stacked || vw <= 900) return wrap;
      const gap = Math.max(32, Math.min(72, vw * 0.05));
      return (wrap - gap) * 1.05 / 2;
    },
    headMeasure: vw => Math.min(Math.min(maxw, vw) - 2 * (vw <= 900 ? 22 : gutter), 70 * 0.5 * pxOf(v['--ap-body-size'], 17) * 1.9),
  };
}

/* Every heading the pages will carry, with the text the page will show. */
function headingsOf(doc) {
  const sitegen = require('./sitegen');
  const out = [];
  for (const page of doc.pages) {
    const heroAt = page.sections.findIndex((s, i) => (sitegen.directed(doc, page, s).pattern || sitegen.patternOf(s, i)) === 'hero');
    page.sections.forEach((section, i) => {
      const D = sitegen.directed(doc, page, section);
      const kind = D.pattern || sitegen.patternOf(section, i);
      const C = sitegen.copyOf(section);
      if (kind === 'hero') {
        const t = D.headline || C.headline || (page.content && page.content.h1) || section.name;
        out.push({ id: `${page.key}/${section.key}`, page: page.key, section: section.key, tag: 'h1', hero: true, text: String(t), kind });
      } else {
        const t = D.headline || ((C.headline && C.headline.length < 60) ? C.headline : section.name);
        out.push({ id: `${page.key}/${section.key}`, page: page.key, section: section.key, tag: heroAt < 0 && i === 0 ? 'h1' : 'h2', hero: false, text: String(t), kind });
      }
    });
  }
  return out;
}

function fingerprint(doc) {
  const h = crypto.createHash('sha1');
  h.update(JSON.stringify(doc.system.vars || {}));
  h.update(JSON.stringify(headingsOf(doc).map(x => [x.id, x.tag, x.text])));
  h.update(JSON.stringify(Object.keys(((doc.images || {}).images) || {}).sort()));
  h.update(String(VERSION));
  return h.digest('hex').slice(0, 16);
}

/* The engine's last result for this design, if it still describes it. */
function load(dir, doc) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'engine.json'), 'utf8'));
    if (doc && data.fingerprint !== fingerprint(doc)) return null;
    return data;
  } catch { return null; }
}

async function analyse(doc, dir, { log = () => {} } = {}) {
  const t0 = Date.now();
  const v = doc.system.vars || {};
  const G = geometry(doc);
  const out = { version: VERSION, at: new Date().toISOString(), fingerprint: fingerprint(doc), notes: [] };

  // ---- colour ----------------------------------------------------------
  const roles = {};
  for (const [role, key] of [['surface', '--ap-surface'], ['raised', '--ap-surface-raised'], ['ink', '--ap-ink'],
    ['muted', '--ap-ink-muted'], ['accent', '--ap-accent'], ['accent-ink', '--ap-accent-ink'], ['line', '--ap-line']]) {
    if (hexOf(v[key])) roles[role] = hexOf(v[key]);
  }
  const pairs = [['ink', 'surface', 'body'], ['muted', 'surface', 'body'], ['ink', 'raised', 'body'], ['muted', 'raised', 'body'],
    ['accent', 'surface', 'large'], ['accent-ink', 'accent', 'ui'], ['surface', 'ink', 'body'], ['accent', 'ink', 'large'],
    ['line', 'surface', 'nontext']];
  const photos = Object.values(((doc.images || {}).images) || {}).map(i => i && i.file && path.join(dir, i.file)).filter(f => f && fs.existsSync(f));
  out.colour = await engine.call('colour.analyse', { roles, pairs, images: photos, k: 5 }, { timeout: 180000 });
  const fails = out.colour.fixes.filter(f => f.severity === 'error');
  const adv = out.colour.fixes.filter(f => f.severity !== 'error');
  log(`Design engine — colour: ${out.colour.pairs.length} pairs judged by WCAG and APCA (${out.colour.harmony} palette)` +
    (fails.length ? `; ${fails.length} fail WCAG (${fails.map(f => f.role).join(', ')})` : '; all pass WCAG') +
    (adv.length ? `; ${adv.length} below the APCA reading target, with the nearest fix noted in the specification` : '') + '.',
    fails.length ? 'warn' : 'info');

  // ---- type ------------------------------------------------------------
  const heads = headingsOf(doc);
  const sitegen = require('./sitegen');
  const stacked = sitegen.bigDisplay ? sitegen.bigDisplay(doc) : false;
  const display = { stack: v['--ap-font-display'] || v['--ap-font-body'] || 'system-ui, sans-serif',
    weight: Math.round(pxOf(v['--ap-display-weight'], 700)) || 700, case: v['--ap-display-case'] || 'none',
    tracking_em: emOf(v['--ap-display-tracking']), line_height: pxOf(v['--ap-leading-display'], 1.08) };
  const items = heads.map(h => ({
    id: h.id, stack: display.stack, text: h.text,
    weight: h.tag === 'h1' ? display.weight : 700,
    case: h.tag === 'h1' ? display.case : 'none',
    tracking_em: h.tag === 'h1' ? display.tracking_em : 0,
    // An h1 that heads a section (no hero on the page) keeps the display face's
    // weight, case and tracking but takes the h2 size (.sec-head h1).
    line_height: h.hero ? display.line_height : pxOf(v['--ap-leading-heading'], 1.15),
    max_lines: h.hero ? 4 : 3, min_px: h.hero ? 26 : 20, max_px: h.hero ? 200 : 96,
    ramp: h.hero ? (v['--ap-display-size'] || 'clamp(38px, 5.4vw, 76px)') : (v['--ap-h2-size'] || 'clamp(26px, 3vw, 40px)'),
    widths: WIDTHS.map(vw => ({ vw, measure: Math.round(h.hero ? G.heroText(vw, stacked) : G.headMeasure(vw)) })),
  }));
  const fits = items.length ? await engine.call('type.fit_many', { items }, { timeout: 300000,
    onProgress: p => log(`  ${p}`) }) : [];
  out.type = { display: { ...display }, fits: {} };
  let overrides = 0, substituted = null;
  for (const f of fits) {
    const h = heads.find(x => x.id === f.id);
    if (!f.ok || !h) continue;
    if (f.font && f.font.substituted && !substituted) substituted = `${f.font.family} is not on Google Fonts — measured with ${f.font.measured_with || 'a fallback'}`;
    const apply = h.hero || f.needs_override;
    if (apply && !h.hero) overrides++;
    out.type.fits[f.id] = { tag: h.tag, hero: h.hero, page: h.page, section: h.section, text: f.text, clamp: f.clamp, apply,
      used_px: f.used_px, rows: f.rows.map(r => ({ vw: r.vw, measure: r.measure, fit_px: r.fit_px, spec_px: r.spec_px,
        overflows: !!r.spec_overflows, overflow_px: r.spec_overflow_px || 0, lines: r.lines.length, spec_lines: r.spec_lines })),
      font: f.font ? { family: f.font.family, substituted: f.font.substituted, measured_with: f.font.measured_with || null } : null };
  }
  if (substituted) out.notes.push(substituted);
  const heroes = Object.values(out.type.fits).filter(f => f.hero).length;
  const overflowAvoided = Object.values(out.type.fits).filter(f => f.rows.some(r => r.overflows)).length;
  log(`Design engine — type: ${fits.length} headline${fits.length === 1 ? '' : 's'} shaped with the real font at ${WIDTHS.join('/')}px; ` +
    `${heroes} hero size${heroes === 1 ? '' : 's'} fitted` + (overrides ? `, ${overrides} heading${overrides === 1 ? '' : 's'} resized` : '') +
    (overflowAvoided ? ` — ${overflowAvoided} would have overflowed at the specified size` : '') + '.' + (substituted ? ` (${substituted})` : ''));

  // ---- layout ----------------------------------------------------------
  out.layout = { heroes: {} };
  const bodyPx = pxOf(v['--ap-body-size'], 17);
  for (const f of Object.values(out.type.fits).filter(x => x.hero)) {
    const at = w => f.rows.find(r => r.vw === w) || f.rows[f.rows.length - 1];
    const copyH = w => {
      const r = at(w), size = f.used_px[WIDTHS.indexOf(w)] || r.fit_px;
      return Math.round(24 + 12 + (r.spec_lines || r.lines) * size * display.line_height + 3 * 1.18 * 16 * 1.5 + bodyPx);
    };
    const common = { pattern: stacked ? 'hero-stack' : 'split', gutter: G.gutter, baseline: 8, media_ratio: '16:9',
      measure_px: Math.round(G.heroText(1440, stacked)), cta_h: pxOf(v['--ap-btn-h'], 52) };
    try {
      out.layout.heroes[f.page] = {
        desktop: await engine.call('layout.section', { ...common, frame_w: 1440, copy_h: copyH(1440), space: pxOf(v['--ap-section-space'], 96) }),
        phone: await engine.call('layout.section', { ...common, frame_w: 390, gutter: 22, copy_h: copyH(390), space: 68 }),
      };
    } catch (e) { out.notes.push(`hero layout for ${f.page}: ${e.message.slice(0, 120)}`); }
  }
  out.layout.rhythm = await engine.call('layout.rhythm', { baseline: 8, values: {
    space: pxOf(v['--ap-space'], 16), gutter: G.gutter, section: pxOf(v['--ap-section-space'], 96), radius: pxOf(v['--ap-radius'], 12) } });
  if (out.layout.rhythm.too_close.length) out.notes.push(`spacing steps too close to tell apart: ${out.layout.rhythm.too_close.join('; ')}`);

  // ---- plates ----------------------------------------------------------
  const imgs = ((doc.images || {}).images) || {};
  const palette = [roles.surface || '#f2efe9', roles.accent || roles.ink || '#8a8f98', roles['accent-ink'] || roles.ink || '#2c2f36',
    ...((doc.content || {}).palette || []).filter(hexOf)];
  /* Only the sections whose pattern shows a picture get a plate, keyed by the
     seed sitegen.mediaFor uses for them (a gallery has four, keyed without the
     page — as sitegen does). */
  const want = [];
  for (const h of heads) {
    if (['hero', 'split', 'quote'].includes(h.kind)) {
      if (!imgs[`${h.page}/${h.section}`]) want.push({ seed: h.page + h.section, ratio: h.kind === 'quote' ? '3:4' : '4:3', width: 1440 });
    } else if (h.kind === 'gallery') {
      for (let j = 0; j < 4; j++) if (!imgs[`${h.page}/${h.section}-${j}`]) want.push({ seed: h.section + j, ratio: '4:3', width: 1200 });
    }
  }
  const plateDir = path.join(dir, 'img', 'plates');
  out.plates = {};
  if (want.length) {
    const drawn = await engine.call('plate.many', { items: want, palette: palette.slice(0, 3), out_dir: plateDir }, { timeout: 300000 });
    for (const p of drawn) {
      if (p.error || !p.jpg) continue;
      out.plates[p.seed] = { file: `img/plates/${path.basename(p.jpg)}`, svg: `img/plates/${path.basename(p.svg)}`, style: p.style, w: p.w, h: p.h, bytes: p.bytes };
    }
    // Plates from an earlier palette are not this design's: remove them.
    const keep = new Set(Object.values(out.plates).flatMap(p => [path.basename(p.file), path.basename(p.svg)]));
    try { for (const f of fs.readdirSync(plateDir)) if (!keep.has(f)) fs.unlinkSync(path.join(plateDir, f)); } catch { /* none */ }
    log(`Design engine — plates: ${Object.keys(out.plates).length} art-direction plate${Object.keys(out.plates).length === 1 ? '' : 's'} drawn in the brand's colours for sections still waiting for photography.`);
  }

  out.ms = Date.now() - t0;
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(out, null, 1));
  return out;
}

/* css/engine.css — the measured values, at the lowest specificity that
   applies them (:where), so css/fixes.css always wins over them. Headings get
   a custom property the base rules read (--ap-fit), never a hard font-size. */
function css(E) {
  const head = fmt.banner('engine.css', `Measured by the design engine (engine/ — HarfBuzz, OKLCH/APCA, Skia).\nHeadline sizes are fitted to the real font so no word overflows its column;\nthe tonal scales are perceptual (OKLCH). Loaded before fixes.css, at zero\nspecificity, so the build's repairs always win.`);
  if (!E) return head + `/* The design engine did not run for this build — nothing measured. */\n`;
  const lines = [];
  const scales = ((E.colour || {}).scales) || {};
  const tokens = [];
  for (const [role, steps] of Object.entries(scales)) {
    for (const [k, hex] of Object.entries(steps)) tokens.push(`  --ap-${role}-${k}: ${hex};`);
  }
  if (tokens.length) lines.push(`/* Tonal scales in OKLCH — the brand colour sits on its nearest step. */\n:root{\n${tokens.join('\n')}\n}`);
  const fits = Object.values(((E.type || {}).fits) || {}).filter(f => f.apply);
  if (fits.length) {
    lines.push(fits.map(f => {
      const why = f.rows.some(r => r.overflows)
        ? `specified size overflows at ${f.rows.filter(r => r.overflows).map(r => `${r.vw}px (+${r.overflow_px}px)`).join(', ')}`
        : `fitted to ${f.rows.map(r => `${r.vw}px: ${Math.round(Math.min(r.spec_px || r.fit_px, r.fit_px))}px`).join(', ')}`;
      return `/* ${String(f.text).replace(/\*\//g, '').slice(0, 70)} — ${why} */\n:where(body.page-${f.page} #${cssId(f.section)}) ${f.tag}{--ap-fit:${f.clamp}}`;
    }).join('\n'));
  }
  lines.push(`/* Art-direction plates are pictures: cover their frame like a photograph. */\nimg.plate{width:100%;height:auto;object-fit:cover}`);
  return head + lines.join('\n\n') + '\n';
}
const cssId = s => String(s).replace(/[^a-zA-Z0-9_-]/g, c => `\\${c}`);

/* For the final specification: what the engine measured and decided. */
function summary(E) {
  if (!E) return null;
  const fits = Object.values(((E.type || {}).fits) || {});
  return {
    harmony: (E.colour || {}).harmony,
    pairs: ((E.colour || {}).pairs || []).map(p => ({ role: p.role, use: p.use, wcag: p.wcag, apca: p.apca, pass: p.passes_wcag_aa && p.passes_apca_body, wcagPass: p.passes_wcag_aa })),
    fixes: (E.colour || {}).fixes || [],
    photos: ((E.colour || {}).photos || []).filter(p => p.palette).map(p => ({ file: path.basename(p.file), brandFit: p.brand_fit, top: p.palette.slice(0, 3).map(c => c.hex) })),
    headlines: fits.length, applied: fits.filter(f => f.apply).length, overflowed: fits.filter(f => f.rows.some(r => r.overflows)).map(f => ({ id: `${f.page}/${f.section}`, text: f.text, rows: f.rows.filter(r => r.overflows) })),
    plates: Object.keys(E.plates || {}).length, layout: E.layout, notes: E.notes || [], ms: E.ms,
  };
}

module.exports = { analyse, load, css, summary, fingerprint, headingsOf, geometry, WIDTHS };
