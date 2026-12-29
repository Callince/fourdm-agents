// Evidence builders — one per agent.
//
// Each turns the harness output into four things:
//   facts    numbered, citable statements. E-ids are measurements of the
//            BRAND's own site; R-ids are measurements of the reference corpus.
//            Every option an agent proposes must cite at least one of each, and
//            runner.js discards the ones that cite nothing real. This is what
//            stops a model inventing a competitor's hover animation.
//   tables   the full measured data, for the dashboard and the .xlsx export.
//   score    the aspect's 0-100 score, COMPUTED HERE IN CODE from the
//            measurements, with the formula stated. Models explain scores;
//            they do not invent them.
//   images   the screenshots to put in front of a vision-capable model, because
//            this is a design tool and half the evidence is visual.
'use strict';
/* A collected section carries counts of what it holds: media {img, video, canvas, svg}. */
const hasMedia = x => { const m = (x && x.media) || {}; return (m.img || 0) + (m.video || 0) + (m.canvas || 0) > 0; };
const D = require('./design');

class Facts {
  constructor() { this.list = []; }
  add(where, text) { const id = 'E' + (this.list.length + 1); this.list.push({ id, page: where || '', text: String(text) }); return id; }
  get ids() { return new Set(this.list.map(f => f.id)); }
  render(max = 60000) {
    let out = '', n = 0;
    for (const f of this.list) {
      const line = `${f.id} | ${f.page || 'site'} | ${f.text}\n`;
      if (out.length + line.length > max) { out += `… ${this.list.length - n} further facts omitted for length\n`; break; }
      out += line; n++;
    }
    return out;
  }
}
class RefFacts extends Facts {
  add(where, text) { const id = 'R' + (this.list.length + 1); this.list.push({ id, page: where || '', text: String(text) }); return id; }
}

const pathOf = u => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch { return u || ''; } };
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u || ''; } };
const kb = b => b == null ? '—' : b >= 1024 ? (b / 1024).toFixed(1) + ' MB' : Math.round(b) + ' KB';
const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
const list = a => (a || []).join(', ');
const fmt = v => v == null ? '—' : typeof v === 'number' ? D.round(v, 2) : String(v);

// Every page the harness measured, desktop then phone.
const pagesOf = probe => ((probe && probe.pages) || []).filter(p => p.collect && !p.collect.error && !p.error);
const mobileOf = probe => ((probe && probe.mobile) || []).filter(p => p.collect && !p.collect.error && !p.error);
const C = p => (p && p.collect) || {};

/* Flatten one measurement across every page: the design of a site is the union
   of its pages, and a token used on one page in ten is a different fact from
   one used on every page. */
function across(pages, pick) {
  const out = [];
  for (const p of pages) {
    const v = pick(C(p), p);
    if (v == null) continue;
    if (Array.isArray(v)) out.push(...v.map(x => ({ ...x, page: pathOf(p.url) })));
    else out.push({ ...v, page: pathOf(p.url) });
  }
  return out;
}
function merge(rows, key, weight = 'n') {
  const m = new Map();
  for (const r of rows) {
    const k = String(r[key]);
    const e = m.get(k) || { ...r, n: 0, pages: new Set() };
    e.n += Number(r[weight] || 1);
    e.pages.add(r.page);
    m.set(k, e);
  }
  return [...m.values()].map(e => ({ ...e, pages: [...e.pages], pageCount: e.pages.size }))
    .sort((a, b) => b.n - a.n);
}

// ------------------------------------------------------------ shared brief --
function siteShape(site) {
  const pages = pagesOf(site.brand), mob = mobileOf(site.brand);
  const stack = (C(pages[0]) || {}).stack || {};
  return {
    pages, mob, stack,
    competitors: site.competitors || [],
    urls: pages.map(p => pathOf(p.url)),
    sections: across(pages, c => (c.sections || {}).sections || []),
    controls: across(pages, c => (c.controls || []).map(x => ({ ...x }))),
    mobileControls: across(mob, c => (c.controls || []).map(x => ({ ...x }))),
    typeCombos: across(pages, c => (c.type || {}).combos || []),
    mobileTypeCombos: across(mob, c => (c.type || {}).combos || []),
    aesthetics: pages.map(p => (C(p).aesthetics) || {}),
    rhythm: pages.map(p => (C(p).rhythm) || {}),
    mobileRhythm: mob.map(p => (C(p).rhythm) || {}),
    timelines: pages.map(p => p.timeline).filter(Boolean),
    states: pages.map(p => p.states).filter(Boolean)
  };
}

/* Screenshots for a vision-capable model: the full page of the home page, then
   one crop per section, then the phone. Capped hard — every image is ~1,500
   tokens, and twelve pictures of the same hero teach a model nothing. */
function imagesFor(site, dir, opts = {}) {
  const want = opts.limit || 8;
  const files = [];
  const pages = pagesOf(site.brand);
  for (const p of pages) {
    const s = p.shots || {};
    if (s.full) files.push({ file: s.full, what: `${pathOf(p.url)} — full page (desktop)` });
    if (opts.sections !== false) for (const c of (s.sections || []).slice(0, 4)) files.push({ file: c.file, what: `${pathOf(p.url)} — section "${c.heading || c.section}"` });
    if (files.length >= want) break;
  }
  for (const p of mobileOf(site.brand)) {
    const s = p.shots || {};
    if (s.full) { files.push({ file: s.full, what: `${pathOf(p.url)} — full page (phone, 390px)` }); break; }
  }
  return files.slice(0, want);
}

// ======================================================= reference evidence =
/* The corpus, as facts. Every reference carries WHY it is in the corpus (award,
   market position, gallery, region), so an agent can weigh a Site of the Day
   differently from a search result — and the agent that cites R12 can be shown
   exactly which site that was. */
function refFacts(site, aspect) {
  const R = new RefFacts();
  const corpus = (site.refs && site.refs.measured) || [];
  const catalogue = (site.refs && site.refs.corpus) || [];
  const rows = [];
  for (const r of corpus) {
    const p = pagesOf(r.probe)[0];
    if (!p) continue;
    const c = C(p);
    const label = `${r.host} (${r.class}${r.award ? ', ' + r.award : ''})`;
    const bits = [];
    const t = c.type || {}, rh = c.rhythm || {}, ae = c.aesthetics || {}, sec = (c.sections || {});
    if (aspect === 'type' || !aspect) {
      const sc = D.scaleFit(t.sizes || []);
      bits.push(`type: ${(t.families || []).slice(0, 2).map(f => f.v).join(' + ') || 'unknown'}; ${(t.sizes || []).length} sizes ${sc.ratio ? `≈ ${sc.name} (${sc.ratio}) at ${sc.fit}% fit` : 'with no clear scale'}; ${t.distinctCombos || 0} distinct type styles; ${t.fontKb || 0} KB of fonts in ${(t.files || []).length} files; ${(t.fluid || []).length} fluid clamp() rules; ${(t.variableAxes || []).length} variable-font declarations`);
    }
    if (aspect === 'rhythm' || !aspect) {
      const g = D.gridFit(rh.padding || []);
      bits.push(`rhythm: body measure ${(rh.measure || {}).median || '?'} chars; spacing on a ${g.base || '?'}px grid at ${g.fit || 0}%; ${(rh.content || {}).words || 0} words, ${(rh.content || {}).paragraphs || 0} paragraphs`);
    }
    if (aspect === 'cta' || aspect === 'buttons' || !aspect) {
      const v = D.clusterVariants(c.controls || []);
      const tg = D.targets(c.controls || []);
      bits.push(`controls: ${(c.controls || []).length} (${(c.controlKinds || []).map(k => k.v + ' ' + k.n).join(', ')}); ${v.length} distinct button styles; smallest target ${(tg.worst[0] || {}).target || '?'}px`);
      const primary = (c.controls || []).find(x => x.kind === 'button' && x.aboveFold);
      if (primary) bits.push(`above-fold CTA "${primary.name}" ${primary.w}x${primary.h}px, ${primary.bg} on ${primary.ground}, radius ${primary.radius}px, contrast ${primary.contrast}`);
    }
    if (aspect === 'transitions' || !aspect) {
      const tl = p.timeline || {};
      bits.push(`transitions: ${tl.animated || 0} of ${tl.total || 0} sections animate on scroll; header ${tl.headerChangesOnScroll ? 'changes' : 'is static'} on scroll; libraries ${list(sec.libs) || 'none detected'}; scroll-driven CSS ${((sec.capability || {}).scrollTimeline) ? 'supported' : 'n/a'}`);
    }
    if (aspect === 'aesthetics' || !aspect) {
      bits.push(`aesthetics: palette ${(ae.colours || []).slice(0, 5).map(x => x.hex).join(' ')}; radii ${(ae.radii || []).slice(0, 4).map(x => x.px + 'px').join('/') || 'none'}; ${(ae.customProps || []).length} CSS custom properties; ${(ae.shadows || []).length} distinct shadows; dark mode ${((ae.darkMode || {}).mediaQueries || 0) > 0 ? 'yes' : 'no'}`);
    }
    const id = R.add(label, `${r.title ? r.title + ' — ' : ''}${r.why}. ${bits.join('. ')}`);
    rows.push({ id, host: r.host, url: r.url, class: r.class, award: r.award, region: r.region, why: r.why, score: r.score });
  }
  // The rest of the corpus, catalogued but not measured — provenance still
  // counts as evidence for "what the category's best sites are".
  const unmeasured = catalogue.filter(c => !corpus.find(m => m.host === c.host)).slice(0, 40);
  for (const c of unmeasured) {
    const id = R.add(c.host, `${c.title || c.host} — ${c.class}${c.award ? ' (' + c.award + ')' : ''}: ${c.why}. Catalogued, not opened in the browser this run.`);
    rows.push({ id, host: c.host, url: c.url, class: c.class, award: c.award, region: c.region, why: c.why, score: c.score, measured: false });
  }
  return { R, rows };
}

/* What the corpus does, in aggregate — the numbers an agent needs to say "the
   award winners in this category run 1.4x scales and 64ch measures". */
function refAggregate(site) {
  const corpus = (site.refs && site.refs.measured) || [];
  const rows = corpus.map(r => {
    const p = pagesOf(r.probe)[0];
    if (!p) return null;
    const c = C(p), t = c.type || {}, rh = c.rhythm || {}, ae = c.aesthetics || {};
    const sc = D.scaleFit(t.sizes || []);
    const g = D.gridFit(rh.padding || []);
    const v = D.clusterVariants(c.controls || []);
    return {
      host: r.host, class: r.class, award: r.award,
      families: (t.families || []).length, sizes: (t.sizes || []).length, combos: t.distinctCombos || 0,
      ratio: sc.ratio, ratioName: sc.name, ratioFit: sc.fit, fontKb: t.fontKb || 0,
      fluid: (t.fluid || []).length, variable: (t.variableAxes || []).length,
      measure: (rh.measure || {}).median, gridBase: g.base, gridFit: g.fit,
      controls: (c.controls || []).length, buttonStyles: v.length,
      animated: (p.timeline || {}).animated || 0, sections: (p.timeline || {}).total || 0,
      libs: ((c.sections || {}).libs || []).join('/'),
      colours: (ae.colours || []).length, radii: (ae.radii || []).map(x => x.px).slice(0, 3).join('/'),
      tokens: (ae.customProps || []).length, darkMode: ((ae.darkMode || {}).mediaQueries || 0) > 0,
      shadows: (ae.shadows || []).length, reducedMotion: ae.reducedMotionRules || 0
    };
  }).filter(Boolean);
  const num = k => rows.map(r => r[k]).filter(v => typeof v === 'number' && isFinite(v));
  const med = k => D.median(num(k));
  return {
    rows, n: rows.length,
    median: { sizes: med('sizes'), combos: med('combos'), fontKb: med('fontKb'), measure: med('measure'),
      buttonStyles: med('buttonStyles'), animated: med('animated'), sections: med('sections'),
      colours: med('colours'), tokens: med('tokens'), radii: null },
    share: {
      fluid: pct(rows.filter(r => r.fluid > 0).length, rows.length),
      variable: pct(rows.filter(r => r.variable > 0).length, rows.length),
      darkMode: pct(rows.filter(r => r.darkMode).length, rows.length),
      reducedMotion: pct(rows.filter(r => r.reducedMotion > 0).length, rows.length),
      animates: pct(rows.filter(r => r.animated > 0).length, rows.length),
      libs: pct(rows.filter(r => r.libs).length, rows.length)
    },
    commonRatios: merge(rows.filter(r => r.ratio).map(r => ({ v: r.ratioName, n: 1 })), 'v').slice(0, 4),
    commonLibs: merge(rows.flatMap(r => (r.libs || '').split('/').filter(Boolean).map(v => ({ v, n: 1 }))), 'v').slice(0, 6)
  };
}

// ============================================================ 1 TYPOGRAPHY ==
function type(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'type');
  const agg = refAggregate(site);
  const declared = (site.client.font_family || '').trim();
  const guideFonts = ((site.guideline || {}).fonts) || [];

  const sizes = merge(S.typeCombos.map(c => ({ px: c.px, n: c.count })), 'px');
  const scale = D.scaleFit(sizes.map(s => ({ px: s.px, n: s.n })));
  const families = merge(S.typeCombos.map(c => ({ v: c.fam, n: c.count })), 'v');
  const weights = merge(S.typeCombos.map(c => ({ v: c.wt, n: c.count })), 'v');
  const combos = merge(S.typeCombos.map(c => ({ ...c, key: [c.fam, c.px, c.wt, c.lh, c.tr, c.tc].join('|'), n: c.count })), 'key');
  const faces = S.pages.flatMap(p => (C(p).type || {}).faces || []);
  const files = S.pages.flatMap(p => (C(p).type || {}).files || []);
  const fontKb = D.median(S.pages.map(p => (C(p).type || {}).fontKb || 0)) || 0;
  const fluid = S.pages.flatMap(p => (C(p).type || {}).fluid || []);
  const variable = S.pages.flatMap(p => (C(p).type || {}).variableAxes || []);
  const loadedFamilies = D.uniq(S.pages.flatMap(p => ((C(p).type || {}).loaded || []).map(f => f.family)));
  const mobileSizes = merge(S.mobileTypeCombos.map(c => ({ px: c.px, n: c.count })), 'px');

  F.add('site', `Font family declared on Form 1 (brand guidelines): ${declared || '(none given)'}`);
  if (guideFonts.length) F.add('guideline document', `Typefaces named in the uploaded brand guideline: ${guideFonts.map(f => f.name + (f.use ? ' (' + f.use + ')' : '')).join('; ')}`);
  F.add('site', `Font families actually painting text: ${families.slice(0, 6).map(f => `${f.v} (${f.n} elements, ${f.pageCount} pages)`).join('; ') || 'none measured'}`);
  F.add('site', `Font families the browser reports as LOADED: ${list(loadedFamilies.slice(0, 8)) || 'none'}`);
  /* One answer to "is the declared family on the site", used by the fact AND
     the score: painting text OR loaded. The score used to check loaded fonts
     only, so a system face such as Georgia was "IS present" in the evidence and
     0 in the score beside it. */
  const declaredKey = declared ? declared.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6) : '';
  const declaredHit = declared ? (families.find(f => f.v.toLowerCase().replace(/[^a-z]/g, '').includes(declaredKey))
    || loadedFamilies.find(f => f.toLowerCase().replace(/[^a-z]/g, '').includes(declaredKey)) || null) : null;
  if (declared) {
    const hit = declaredHit;
    F.add('site', hit ? `The declared family "${declared}" IS present on the site (as "${hit.v || hit}")`
      : `The declared family "${declared}" is NOT among the families painting text or loading on the site — the site and the guideline disagree`);
  }
  F.add('site', `${sizes.length} distinct font sizes in use: ${sizes.slice(0, 14).map(s => `${s.px}px x${s.n}`).join(', ')}`);
  F.add('site', scale.ratio
    ? `Those sizes fit a ${scale.name} scale (ratio ${scale.ratio}, base ${scale.base}px) for ${scale.fit}% of sizes, spanning ${scale.spread} steps`
    : `Those sizes do not form a recognisable modular scale (${scale.name})`);
  F.add('site', `${combos.length} distinct type styles (family+size+weight+leading+tracking+case) across ${S.pages.length} pages — the top ones: ${combos.slice(0, 8).map(c => `${c.fam} ${c.px}px/${c.lh} (${c.lhPx}px) ${c.wt}${c.tc ? ' ' + c.tc : ''} x${c.n}`).join(' | ')}`);
  F.add('site', `Weights in use: ${weights.slice(0, 8).map(w => `${w.v} x${w.n}`).join(', ')}`);
  F.add('site', `Font payload: ${fontKb} KB across ${files.length} files; ${faces.length} @font-face rules; font-display values: ${list(D.uniq(faces.map(f => f.display).filter(Boolean))) || 'none set (browsers default to block)'}; size-adjust used on ${faces.filter(f => f.sizeAdjust).length}`);
  F.add('site', `Fluid type: ${fluid.length} clamp() font-size rules. Variable fonts: ${variable.length} declarations${variable.length ? ' (' + variable.slice(0, 3).map(v => v.axis + ' ' + v.range).join('; ') + ')' : ''}`);
  if (site.inventory && site.inventory.pages) {
    F.add('whole site (Scrapy)', `The type system has to carry ${site.inventory.pages} pages across ${(site.inventory.templates || []).length} templates, ${(site.inventory.totals || {}).longformPages || 0} of them long-form. The ${S.pages.length} pages measured in the browser are a sample of that.`);
  }
  F.add('phone 390px', `On the phone the site uses ${mobileSizes.length} distinct sizes: ${mobileSizes.slice(0, 10).map(s => `${s.px}px x${s.n}`).join(', ') || 'not measured'}`);
  const display = combos.filter(c => c.px >= 36).sort((a, b) => b.px - a.px)[0];
  F.add('site', display ? `Largest display style: ${display.px}px ${display.wt} ${display.fam}${display.tc ? ' ' + display.tc : ''}, tracking ${display.tr}em — e.g. "${(display.sample || '').slice(0, 60)}"`
    : 'No display-scale type on the site: the largest text is below 36px');
  const body = combos.filter(c => c.role === 'body' || (c.px >= 14 && c.px <= 20)).sort((a, b) => b.n - a.n)[0];
  if (body) {
    const lead = D.leadingVerdict(body.px, body.lh);
    F.add('site', `Dominant body style: ${body.fam} ${body.px}px, line-height ${body.lh} (${body.lhPx || Math.round(body.px * body.lh)}px, ${lead.verdict} for this size; the band is ${(lead.band || []).join('-')})`);
  }
  for (const c of S.competitors || []) {
    const cp = pagesOf(c.probe)[0];
    if (!cp) continue;
    const ct = C(cp).type || {};
    F.add(`competitor ${c.host}`, `${(ct.families || []).slice(0, 2).map(f => f.v).join(' + ')}, ${(ct.sizes || []).length} sizes, ${ct.distinctCombos || 0} type styles, ${ct.fontKb || 0} KB of fonts`);
  }
  R.add('corpus', `Across the ${agg.n} reference sites measured: median ${agg.median.sizes} font sizes and ${agg.median.combos} distinct type styles per page, median ${agg.median.fontKb} KB of fonts; ${agg.share.fluid}% use fluid clamp() type, ${agg.share.variable}% use variable fonts. Most common scale ratios: ${agg.commonRatios.map(r => r.v + ' x' + r.n).join(', ') || 'no dominant ratio'}`);

  const s = D.score([
    { name: 'a recognisable type scale', weight: 3, value: scale.fit == null ? null : D.clamp((scale.fit / 100) - 0.02 * (scale.spread || 0) / 2, 0, 1), detail: `${scale.name} at ${scale.fit}% over ${scale.spread} steps` },
    { name: 'style restraint', weight: 2, value: combos.length ? D.band(combos.length, 12, 48) : null, detail: `${combos.length} distinct type styles (award winners' median ${agg.median.combos ?? '—'})` },
    { name: 'family discipline', weight: 1.5, value: families.length ? D.band(families.length, 2, 7) : null, detail: `${families.length} families painting text` },
    { name: 'guideline compliance', weight: 2, value: declared ? (declaredHit ? 1 : 0) : null, detail: declared ? `declared "${declared}"` : 'no family declared' },
    { name: 'loading hygiene', weight: 1.5, value: faces.length ? D.clamp((faces.filter(f => /swap|optional|fallback/.test(f.display)).length / faces.length) * 0.6 + (fontKb ? D.band(fontKb, 120, 500) : 0.5) * 0.4, 0, 1) : null, detail: `${fontKb} KB, font-display set on ${faces.filter(f => f.display).length}/${faces.length}` },
    { name: 'responsive type', weight: 1.5, value: (fluid.length || variable.length) ? 1 : (mobileSizes.length && sizes.length ? (JSON.stringify(mobileSizes.slice(0, 6).map(x => x.px)) !== JSON.stringify(sizes.slice(0, 6).map(x => x.px)) ? 0.6 : 0.2) : null), detail: `${fluid.length} clamp() rules, ${variable.length} variable declarations` }
  ]);

  return {
    facts: F, refs: R, refRows, score: s.score,
    scoreNote: `type scale coherence, style restraint, family discipline, guideline compliance, loading hygiene and responsive behaviour — ${s.note}`,
    scoreParts: s.parts,
    tables: { sizes, families, weights, combos: combos.slice(0, 40), faces: faces.slice(0, 40), files: files.slice(0, 30), fluid: fluid.slice(0, 20), variable, mobileSizes, scale, refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 6 })
  };
}

// ============================================================ 2 RHYTHM ======
function rhythm(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'rhythm');
  const agg = refAggregate(site);

  const measures = S.rhythm.map(r => (r.measure || {}).median).filter(Boolean);
  const mobMeasures = S.mobileRhythm.map(r => (r.measure || {}).median).filter(Boolean);
  const desktopMeasure = D.median(measures), mobileMeasure = D.median(mobMeasures);
  const padding = merge(S.rhythm.flatMap((r, i) => (r.padding || []).map(x => ({ px: x.px, n: x.n, page: i }))), 'px');
  const gaps = merge(S.rhythm.flatMap(r => (r.gaps || []).map(x => ({ px: x.px, n: x.n }))), 'px');
  const paraGaps = merge(S.rhythm.flatMap(r => (r.paragraphGaps || []).map(x => ({ px: x.px, n: x.n }))), 'px');
  const grid = D.gridFit([...padding, ...gaps].map(x => ({ px: x.px, n: x.n })));
  const pairs = S.rhythm.flatMap(r => r.pairs || []);
  const blocks = S.rhythm.flatMap(r => r.blocks || []);
  const content = S.rhythm.map(r => r.content || {});
  const totalWords = D.sum(content.map(c => c.words || 0));
  const leadByRole = merge(blocks.map(b => ({ v: `${b.px}px / ${b.lh}`, n: 1, px: b.px, lh: b.lh })), 'v');

  F.add('site', `Body measure (characters per line): ${desktopMeasure || '?'} on desktop (${D.measureVerdict(desktopMeasure, false).verdict}; the readable band is 45-85) and ${mobileMeasure || '?'} on the phone (${D.measureVerdict(mobileMeasure, true).verdict}; band 30-45)`);
  F.add('site', `Measured across ${blocks.length} real paragraphs on ${S.pages.length} pages; narrowest ${Math.min(...measures.filter(Boolean), 999)}, widest ${Math.max(...measures.filter(Boolean), 0)} characters`);
  F.add('site', `Line-height in use: ${leadByRole.slice(0, 8).map(l => `${l.px}px text at ${l.lh}`).join(', ')}`);
  for (const b of blocks.slice(0, 3)) {
    const v = D.leadingVerdict(b.px, b.lh);
    F.add(b.page || 'site', `Paragraph ${b.sel}: ${b.px}px / line-height ${b.lh} (${v.verdict}), ${b.w}px wide = ${b.ch || '?'} characters, ${b.lines || '?'} lines`);
  }
  F.add('site', `Spacing values in use: padding ${padding.slice(0, 10).map(p => p.px + 'px').join(', ')}; gaps ${gaps.slice(0, 8).map(p => p.px + 'px').join(', ') || 'none'}`);
  F.add('site', `Those values sit on a ${grid.base}px grid for ${grid.fit}% of their uses (${grid.distinct} distinct values). Off-grid: ${grid.offGrid.slice(0, 6).map(o => o.px + 'px x' + o.n).join(', ') || 'none'}`);
  F.add('site', `Paragraph spacing: ${paraGaps.slice(0, 6).map(p => p.px + 'px x' + p.n).join(', ') || 'not measured'}`);
  const pairRows = merge(pairs.map(p => ({ v: p.pair, n: 1, gap: p.gap })), 'v');
  F.add('site', `Heading-to-body rhythm (the PAINTED gap, after margin collapse): ${pairs.slice(0, 8).map(p => `${p.pair} ${p.gap}px`).join(', ') || 'not measured'}`);
  F.add('site', `Content shape: ${totalWords} words across ${S.pages.length} pages; ${D.sum(content.map(c => c.paragraphs || 0))} paragraphs, ${D.sum(content.map(c => (c.headings || {}).h2 || 0))} h2, ${D.sum(content.map(c => (c.headings || {}).h3 || 0))} h3, ${D.sum(content.map(c => c.lists || 0))} lists, ${D.sum(content.map(c => c.images || 0))} images, ${D.sum(content.map(c => c.tables || 0))} tables. Long-form pages: ${content.filter(c => c.longform).length} of ${content.length}`);
  const containers = merge(S.aesthetics.flatMap(a => (a.container || []).map(c => ({ px: c.px, n: c.n }))), 'px');
  F.add('site', `Container widths measured: ${containers.slice(0, 5).map(c => c.px + 'px x' + c.n).join(', ') || 'not measured'}`);
  const inv = site.inventory;
  if (inv && inv.pages) {
    const t = inv.totals || {};
    F.add('whole site (Scrapy)', `The Scrapy crawl walked ${inv.pages} pages in ${(inv.templates || []).length} distinct templates. ${t.words} words in total, median ${t.medianWords} per page; ${t.longformPages} pages carry more than 600 words; ${t.pagesWithForms} have forms, ${t.pagesWithTables} have tables, ${t.pagesWithVideo} have video, ${t.imageHeavy} carry more than 12 images. THIS is the content the rhythm has to hold — not just the ${S.pages.length} pages the browser opened.`);
    for (const tpl of (inv.templates || []).slice(0, 8)) {
      F.add('whole site (Scrapy)', `Template ${tpl.template}: ${tpl.pages} pages, ${tpl.avgWords} words each on average, ${tpl.avgParagraphs} paragraphs, ${tpl.avgImages} images${tpl.longform ? ' — LONG-FORM, this template needs a reading design' : ''} (e.g. ${tpl.examples.join(', ')})`);
    }
  } else if (site.inventoryError) {
    F.add('site', `The whole-site content inventory could not be built (${site.inventoryError}); the content figures above come only from the ${S.pages.length} pages the browser measured.`);
  }
  const grids = S.aesthetics.flatMap(a => a.grid || []);
  F.add('site', `CSS grids in use: ${grids.length}${grids.length ? ' — e.g. ' + grids.slice(0, 3).map(g => `${g.sel} { ${g.columns}; gap ${g.gap} }`).join(' | ') : ''}`);
  R.add('corpus', `Reference sites measured: median body measure ${agg.median.measure || '?'} characters. This is the single most consistent number across award-winning sites in any category.`);

  const s = D.score([
    { name: 'desktop measure in the readable band', weight: 3, value: desktopMeasure == null ? null : (desktopMeasure >= 45 && desktopMeasure <= 85 ? 1 : desktopMeasure < 45 ? D.band(desktopMeasure, 45, 25) : D.band(desktopMeasure, 85, 130)), detail: `${desktopMeasure} characters` },
    { name: 'phone measure in the readable band', weight: 2, value: mobileMeasure == null ? null : (mobileMeasure >= 28 && mobileMeasure <= 48 ? 1 : mobileMeasure < 28 ? D.band(mobileMeasure, 28, 15) : D.band(mobileMeasure, 48, 80)), detail: `${mobileMeasure} characters` },
    { name: 'leading suits the size', weight: 2, value: blocks.length ? D.share(blocks.filter(b => D.leadingVerdict(b.px, b.lh).verdict === 'good').length, blocks.length) : null, detail: `${blocks.filter(b => D.leadingVerdict(b.px, b.lh).verdict === 'good').length} of ${blocks.length} paragraphs` },
    { name: 'spacing sits on a grid', weight: 2.5, value: grid.fit == null ? null : grid.fit / 100, detail: `${grid.fit}% on a ${grid.base}px grid` },
    { name: 'spacing restraint', weight: 1, value: grid.distinct ? D.band(grid.distinct, 8, 40) : null, detail: `${grid.distinct} distinct spacing values` },
    { name: 'a real container system', weight: 1, value: containers.length ? D.band(containers.length, 2, 8) : null, detail: `${containers.length} distinct container widths` }
  ]);

  return { facts: F, refs: R, refRows, score: s.score,
    scoreNote: `measure on both viewports, leading per size, spacing-grid discipline and container system — ${s.note}`,
    scoreParts: s.parts,
    tables: { measure: { desktop: desktopMeasure, mobile: mobileMeasure, blocks: blocks.slice(0, 60) }, padding, gaps, paraGaps, grid, pairs: pairRows, containers, grids: grids.slice(0, 20), content, refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 6 }) };
}

// ============================================================ 3 CTA =========
function cta(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'cta');
  const agg = refAggregate(site);

  const buttons = S.controls.filter(c => c.kind === 'button');
  const aboveFold = buttons.filter(c => c.aboveFold);
  const variants = D.clusterVariants(S.controls);
  const labels = D.labelQuality(S.controls);
  const tg = D.targets(S.controls);
  const ca = D.contrastAudit(S.controls);
  const cover = D.stateCoverage({ states: S.states.flatMap(s => (s || {}).states || []) });
  const mobileButtons = S.mobileControls.filter(c => c.kind === 'button');

  F.add('site', `${buttons.length} button-style calls to action across ${S.pages.length} pages (${S.controls.length} interactive controls in total: ${merge(S.controls.map(c => ({ v: c.kind, n: 1 })), 'v').map(k => k.v + ' ' + k.n).join(', ')})`);
  for (const p of S.pages) {
    const c = C(p);
    const own = (c.controls || []).filter(x => x.kind === 'button');
    const fold = own.filter(x => x.aboveFold);
    F.add(pathOf(p.url), `${own.length} CTAs, ${fold.length} above the fold${fold.length ? ': ' + fold.slice(0, 3).map(x => `"${x.name}" (${x.w}x${x.h}px, ${x.bg} on ${x.ground}, contrast ${x.contrast}, radius ${x.radius}px, y=${x.y})`).join('; ') : ' — a visitor must scroll before any action is offered'}`);
  }
  F.add('site', `${variants.length} visually distinct CTA/button styles: ${variants.slice(0, 6).map(v => `${v.bg} on ${v.fg} r${v.radius} ${v.px}px x${v.count} (e.g. "${v.example}")`).join(' | ')}`);
  F.add('site', `Labels: ${labels.total} CTAs, ${labels.generic} generic (${list(labels.genericExamples) || 'none'}), ${labels.unnamed} with no accessible name${labels.unnamed ? ' (' + list(labels.unnamedExamples.slice(0, 4)) + ')' : ''}`);
  F.add('site', `Contrast: ${ca.checked} controls checked against the colour actually behind them, ${ca.fails} fail WCAG AA${ca.uncertain ? `; ${ca.uncertain} sit on an image or gradient and could not be judged automatically` : ''}${ca.fails ? '. Worst: ' + ca.worst.slice(0, 4).map(w => `"${w.name}" ${w.ratio}:1 (needs ${w.need})`).join(', ') : ''}`);
  F.add('site', `Tap targets: ${tg.under44} of ${tg.total} controls are under 44px on their short side (${tg.under24} under the WCAG 2.2 minimum of 24px). Smallest: ${tg.worst.slice(0, 4).map(w => `"${w.name}" ${w.target}px`).join(', ')}`);
  if (cover.measured) {
    F.add('site', `States, measured by really hovering and really focusing ${cover.measured} controls: ${cover.withHover} change on hover (${list(cover.hoverProps)}), ${cover.withFocus} change on keyboard focus, ${cover.withFocusRing} show a focus ring. ${cover.noFocus} show NOTHING to a keyboard user.`);
    const sample = S.states.flatMap(s => (s || {}).states || []).filter(s => s.hover)[0];
    if (sample) F.add('site', `Example hover design: ${JSON.stringify(sample.hover).slice(0, 220)}`);
  }
  F.add('phone 390px', `${mobileButtons.length} CTAs on the phone; ${mobileButtons.filter(c => c.aboveFold).length} above the fold; smallest target ${Math.min(...mobileButtons.map(c => c.target || 999), 999)}px`);
  const sticky = S.pages.flatMap(p => ((C(p).sections || {}).sticky) || []);
  F.add('site', `Sticky/fixed elements that could carry a persistent CTA: ${sticky.length}${sticky.length ? ' — ' + sticky.slice(0, 4).map(s => `${s.sel} (${s.position}, ${s.h}px)`).join(', ') : ''}`);
  R.add('corpus', `Reference sites: median ${agg.median.buttonStyles} distinct button styles per page. A CTA system with more than about five styles stops reading as a system.`);

  const s = D.score([
    { name: 'a CTA above the fold on every page', weight: 3, value: S.pages.length ? D.share(S.pages.filter(p => (C(p).controls || []).some(x => x.kind === 'button' && x.aboveFold)).length, S.pages.length) : null, detail: `${S.pages.filter(p => (C(p).controls || []).some(x => x.kind === 'button' && x.aboveFold)).length} of ${S.pages.length} pages` },
    { name: 'contrast', weight: 3, value: ca.checked ? 1 - D.share(ca.fails, ca.checked) : null, detail: `${ca.fails} of ${ca.checked} fail AA` },
    { name: 'tap targets', weight: 2, value: tg.total ? 1 - D.share(tg.under44, tg.total) : null, detail: `${tg.under44} of ${tg.total} under 44px` },
    { name: 'hover design', weight: 1.5, value: cover.measured ? D.share(cover.withHover, cover.measured) : null, detail: `${cover.withHover || 0} of ${cover.measured || 0}` },
    { name: 'keyboard focus is visible', weight: 2.5, value: cover.measured ? D.share(cover.withFocusRing, cover.measured) : null, detail: `${cover.withFocusRing || 0} of ${cover.measured || 0}` },
    { name: 'label quality', weight: 1.5, value: labels.total ? 1 - D.share(labels.generic + labels.unnamed, labels.total) : null, detail: `${labels.generic} generic, ${labels.unnamed} unnamed` },
    { name: 'style consistency', weight: 1.5, value: variants.length ? D.band(variants.length, 3, 12) : null, detail: `${variants.length} distinct styles` }
  ]);

  return { facts: F, refs: R, refRows, score: s.score,
    scoreNote: `CTA presence above the fold, contrast, tap targets, hover and focus design, label quality and style consistency — ${s.note}`,
    scoreParts: s.parts,
    tables: { buttons: buttons.slice(0, 120), aboveFold, variants, labels, targets: tg, contrast: ca, states: cover, sticky, mobileButtons: mobileButtons.slice(0, 60), refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 6 }) };
}

// ============================================================ 4 TRANSITIONS =
function transitions(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'transitions');
  const agg = refAggregate(site);

  const animated = D.sum(S.timelines.map(t => t.animated || 0));
  const totalSecs = D.sum(S.timelines.map(t => t.total || 0));
  const libs = D.uniq(S.pages.flatMap(p => ((C(p).sections || {}).libs) || []));
  const cap = (C(S.pages[0]) || {}).sections && C(S.pages[0]).sections.capability || {};
  const rmRules = D.sum(S.aesthetics.map(a => a.reducedMotionRules || 0));
  const rmMeasured = S.pages.map(p => p.reducedMotion).filter(Boolean)[0];
  const durations = merge(S.aesthetics.flatMap(a => (a.durations || []).map(d => ({ v: d.v, n: d.n }))), 'v');
  const easings = merge(S.aesthetics.flatMap(a => (a.easings || []).map(d => ({ v: d.v, n: d.n }))), 'v');

  F.add('site', `${totalSecs} sections measured across ${S.pages.length} pages; ${animated} of them change as they come through the viewport. ${totalSecs - animated} arrive with no transition at all.`);
  for (const p of S.pages) {
    const tl = p.timeline;
    if (!tl) continue;
    const secs = C(p).sections && C(p).sections.sections || [];
    F.add(pathOf(p.url), `${tl.animated} of ${tl.total} sections animate; the header ${tl.headerChangesOnScroll ? 'CHANGES as you scroll (' + (tl.headerStates || []).slice(0, 2).map(h => `${h.bg}${h.backdrop ? ' + ' + h.backdrop : ''}`).join(' → ') + ')' : 'never changes as you scroll'}`);
    for (const s2 of (tl.sections || []).slice(0, 8)) {
      /* The timeline numbers sections before the collector unwraps page-builder
         wrappers, so the join is on the timeline id each collected section
         recorded — not on the collector's own index, which only coincides on
         simple pages. A timeline section that wraps several collected ones is
         described as the wrapper it is. Measurements taken before timelineId
         existed fall back to the old index join. */
      const tagged = secs.some(x => 'timelineId' in x);
      const inside = tagged ? secs.filter(x => x.timelineId === s2.section) : secs.filter(x => x.i === s2.section);
      const meta = inside.length === 1 ? inside[0] : (inside.find(x => x.timelineSelf) || null);
      const detail = meta
        ? ` (${meta.h || '?'}px tall, ground ${meta.ground || '?'}${meta.gradient ? ' gradient' : ''}${meta.image ? ' + image' : ''}, ${meta.words || 0} words, ${meta.ctas || 0} CTAs)`
        : inside.length > 1 ? ` (a wrapper around ${inside.length} measured sections${inside[0].heading ? `, starting "${inside[0].heading}"` : ''})` : '';
      F.add(pathOf(p.url), `Section ${s2.section}${meta && meta.heading ? ' "' + meta.heading + '"' : ''}${detail}: ${s2.static ? 'NO transition — it is simply there' : 'animates ' + [...s2.animates, ...s2.childAnimates].join(' + ')}${s2.childTransition ? `; declared transition "${s2.childTransition}"` : ''}${s2.groundChanges ? '; the ground colour changes through the scroll' : ''}`);
    }
  }
  F.add('site', `Animation libraries loaded: ${list(libs) || 'none — any transition here is hand-written CSS or nothing'}`);
  F.add('site', `Browser capability on this page: CSS scroll-driven animations ${cap.scrollTimeline ? 'supported' : 'unsupported'}, View Transitions ${cap.viewTransitions ? 'supported' : 'unsupported'}, container queries ${cap.containerQueries ? 'supported' : 'unsupported'}, scroll-behavior "${cap.scrollBehaviour || 'auto'}"`);
  F.add('site', `Transition durations declared in the CSS: ${durations.slice(0, 8).map(d => `${d.v} x${d.n}`).join(', ') || 'none'}. Easings: ${easings.slice(0, 5).map(d => `${d.v} x${d.n}`).join(', ') || 'none'}`);
  F.add('site', `prefers-reduced-motion: ${rmRules} CSS rules respond to it${rmMeasured ? `. Measured with reduced motion ON, ${rmMeasured.animatedSections} of ${rmMeasured.totalSections} sections still animate` : ''}`);
  const sticky = S.pages.flatMap(p => ((C(p).sections || {}).sticky) || []);
  F.add('site', `Sticky/pinned elements (the raw material of a pinned-section transition): ${sticky.slice(0, 5).map(s => `${s.sel} ${s.position} top:${s.top} ${s.h}px`).join(', ') || 'none'}`);
  const grounds = merge(S.sections.map(s => ({ v: s.ground, n: 1 })), 'v');
  F.add('site', `Section grounds in order — the colour rhythm of the page: ${S.sections.slice(0, 12).map(s => s.ground + (s.gradient ? '(gradient)' : '')).join(' → ')}`);
  R.add('corpus', `Reference sites: ${agg.share.animates}% animate at least one section on scroll; median ${agg.median.animated} animated of ${agg.median.sections} sections. ${agg.share.libs}% load an animation library (${agg.commonLibs.map(l => l.v).join(', ') || 'none common'}). ${agg.share.reducedMotion}% ship prefers-reduced-motion rules.`);

  const s = D.score([
    { name: 'sections have a considered arrival', weight: 3, value: totalSecs ? D.clamp((animated / totalSecs) / 0.65, 0, 1) : null, detail: `${animated} of ${totalSecs}` },
    { name: 'variety of technique', weight: 2, value: S.timelines.length ? D.band(D.uniq(S.timelines.flatMap(t => (t.sections || []).flatMap(x => x.animates))).length, 4, 0) : null, detail: `${D.uniq(S.timelines.flatMap(t => (t.sections || []).flatMap(x => x.animates))).length} distinct animated properties` },
    { name: 'the header responds to scroll', weight: 1, value: S.timelines.length ? D.share(S.timelines.filter(t => t.headerChangesOnScroll).length, S.timelines.length) : null },
    { name: 'reduced motion is honoured', weight: 2.5, value: rmMeasured ? (rmMeasured.animatedSections === 0 ? 1 : rmRules ? 0.5 : 0) : (rmRules ? 0.5 : 0), detail: `${rmRules} rules; ${rmMeasured ? rmMeasured.animatedSections + ' sections still move' : 'not measured'}` },
    { name: 'motion timing discipline', weight: 1.5, value: durations.length ? D.band(durations.length, 4, 16) : null, detail: `${durations.length} distinct durations` },
    { name: 'ground rhythm', weight: 1, value: grounds.length ? D.band(grounds.length, 3, 10) : null, detail: `${grounds.length} distinct section grounds` }
  ]);

  return { facts: F, refs: R, refRows, score: s.score,
    scoreNote: `how many sections have a considered arrival, the variety of technique, the header's response, reduced-motion compliance, timing discipline and the colour rhythm of the page — ${s.note}`,
    scoreParts: s.parts,
    tables: { timelines: S.timelines, sections: S.sections, libs, capability: cap, durations, easings, sticky, reducedMotion: { rules: rmRules, measured: rmMeasured }, grounds, refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 8 }) };
}

// ============================================================ 5 BUTTONS =====
function buttons(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'buttons');
  const agg = refAggregate(site);

  const byKind = merge(S.controls.map(c => ({ v: c.kind, n: 1 })), 'v');
  const variants = D.clusterVariants(S.controls);
  const tg = D.targets(S.controls);
  const ca = D.contrastAudit(S.controls);
  const labels = D.labelQuality(S.controls);
  const allStates = S.states.flatMap(s => (s || {}).states || []);
  const cover = D.stateCoverage({ states: allStates });
  const bySection = merge(S.controls.map(c => ({ v: c.sectionName || '(unsectioned)', n: 1 })), 'v');
  const mobileTargets = D.targets(S.mobileControls);
  const iconOnly = S.controls.filter(c => c.iconOnly);
  const radii = merge(S.controls.filter(c => c.kind === 'button').map(c => ({ v: c.radius, n: 1 })), 'v');

  F.add('site', `Every interactive control on ${S.pages.length} pages: ${S.controls.length} total — ${byKind.map(k => `${k.n} ${k.v}`).join(', ')}`);
  F.add('site', `Grouped by what they LOOK like, there are ${variants.length} distinct button styles: ${variants.map(v => `[${v.bg} / ${v.fg}, r${v.radius}, ${v.px}px ${v.weight}] x${v.count} in ${list(v.sections.slice(0, 3)) || 'unsectioned'}`).join(' | ')}`);
  F.add('site', `Controls by section: ${bySection.slice(0, 10).map(s => `${s.v} (${s.n})`).join(', ')}`);
  F.add('site', `Border radii used on buttons: ${radii.slice(0, 6).map(r => `${r.v}px x${r.n}`).join(', ')} — ${radii.length > 3 ? 'more than three radii means there is no radius decision' : 'a consistent radius decision'}`);
  F.add('site', `Tap targets: ${tg.under44} of ${tg.total} below 44px, ${tg.under24} below the WCAG 2.2 AA minimum of 24px. Smallest: ${tg.worst.slice(0, 6).map(w => `"${w.name || '(unnamed)'}" ${w.target}px`).join(', ')}`);
  F.add('phone 390px', `On the phone: ${mobileTargets.under44} of ${mobileTargets.total} controls below 44px — ${mobileTargets.worst.slice(0, 4).map(w => `"${w.name}" ${w.target}px`).join(', ')}`);
  F.add('site', `Contrast: ${ca.fails} of ${ca.checked} controls fail WCAG AA against the colour actually behind them${ca.uncertain ? ` (${ca.uncertain} sit on imagery and need a human eye)` : ''}`);
  F.add('site', `Accessible names: ${labels.unnamed} controls have none${labels.unnamed ? ' (' + list(labels.unnamedExamples.slice(0, 5)) + ')' : ''}; ${iconOnly.length} are icon-only${iconOnly.length ? ', of which ' + iconOnly.filter(c => !c.name).length + ' have no label at all' : ''}`);
  if (cover.measured) F.add('site', `States measured by real interaction on ${cover.measured} controls: ${cover.withHover} have a hover design, ${cover.withFocusRing} a visible focus ring, ${cover.noFocus} nothing for a keyboard user. Properties that change on hover: ${list(cover.hoverProps)}`);
  const disclosure = S.controls.filter(c => c.kind === 'disclosure');
  if (disclosure.length) F.add('site', `Disclosure controls (accordions, tabs, menus): ${disclosure.length} — ${disclosure.slice(0, 4).map(d => `"${d.name}" (${d.tag}, ${d.target}px)`).join(', ')}`);
  const forms = S.controls.filter(c => c.kind === 'form-control');
  if (forms.length) F.add('site', `Form controls: ${forms.length} — ${forms.slice(0, 5).map(f => `${f.tag} "${f.name}" ${f.w}x${f.h}px`).join(', ')}`);
  for (const c of S.competitors || []) {
    const cp = pagesOf(c.probe)[0];
    if (!cp) continue;
    const cv = D.clusterVariants(C(cp).controls || []);
    F.add(`competitor ${c.host}`, `${(C(cp).controls || []).length} controls, ${cv.length} distinct button styles, smallest target ${(D.targets(C(cp).controls || []).worst[0] || {}).target || '?'}px`);
  }
  R.add('corpus', `Reference sites: median ${agg.median.buttonStyles} distinct button styles per page. The best button systems in the corpus carry every control type — nav, filter, card, form, player — on three to five variants and one size scale.`);

  const s = D.score([
    { name: 'one system, not many styles', weight: 3, value: variants.length ? D.band(variants.length, 4, 14) : null, detail: `${variants.length} distinct styles` },
    { name: 'tap targets', weight: 2.5, value: tg.total ? 1 - D.share(tg.under44, tg.total) : null, detail: `${tg.under44} of ${tg.total} under 44px` },
    { name: 'WCAG 2.2 minimum target', weight: 2, value: tg.total ? 1 - D.share(tg.under24, tg.total) : null, detail: `${tg.under24} under 24px` },
    { name: 'contrast', weight: 2.5, value: ca.checked ? 1 - D.share(ca.fails, ca.checked) : null, detail: `${ca.fails} of ${ca.checked}` },
    { name: 'every control has a name', weight: 2, value: labels.total ? 1 - D.share(labels.unnamed, labels.total) : null, detail: `${labels.unnamed} unnamed` },
    { name: 'keyboard focus is visible', weight: 2.5, value: cover.measured ? D.share(cover.withFocusRing, cover.measured) : null, detail: `${cover.withFocusRing || 0} of ${cover.measured || 0}` },
    { name: 'radius discipline', weight: 1, value: radii.length ? D.band(radii.length, 2, 8) : null, detail: `${radii.length} distinct radii` }
  ]);

  return { facts: F, refs: R, refRows, score: s.score,
    scoreNote: `how many distinct styles the system really has, tap targets on both viewports, contrast, accessible names, visible focus and radius discipline — ${s.note}`,
    scoreParts: s.parts,
    tables: { controls: S.controls.slice(0, 200), byKind, variants, targets: tg, mobileTargets, contrast: ca, labels, states: cover, bySection, radii, iconOnly: iconOnly.slice(0, 20), refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 6 }) };
}

// ============================================================ 6 AESTHETICS ==
function aesthetics(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R, rows: refRows } = refFacts(site, 'aesthetics');
  const agg = refAggregate(site);

  const colours = merge(S.aesthetics.flatMap(a => (a.colours || []).map(c => ({ v: c.hex, n: c.area }))), 'v');
  const palette = D.paletteRoles(colours.map(c => ({ hex: c.v, area: c.n })));
  const textColours = merge(S.aesthetics.flatMap(a => (a.textColours || []).map(c => ({ v: c.hex, n: c.n }))), 'v');
  const radii = merge(S.aesthetics.flatMap(a => (a.radii || []).map(c => ({ v: c.px, n: c.n }))), 'v');
  const shadows = merge(S.aesthetics.flatMap(a => (a.shadows || []).map(c => ({ v: c.v, n: c.n }))), 'v');
  const borders = merge(S.aesthetics.flatMap(a => (a.borders || []).map(c => ({ v: c.v, n: c.n }))), 'v');
  const tokens = merge(S.aesthetics.flatMap(a => (a.customProps || []).map(c => ({ v: c.name, n: 1, value: c.value }))), 'v');
  const images = S.aesthetics.flatMap(a => a.images || []);
  const ratios = merge(images.filter(i => i.ratio).map(i => ({ v: D.round(i.ratio, 2), n: 1 })), 'v');
  const dark = S.aesthetics.map(a => a.darkMode || {})[0] || {};
  const cursors = merge(S.aesthetics.flatMap(a => (a.cursors || []).map(c => ({ v: c.v, n: c.n }))), 'v');
  const icons = S.aesthetics.map(a => a.icons || {})[0] || {};
  const backdrop = D.sum(S.aesthetics.map(a => a.backdrop || 0));
  const zIndex = merge(S.aesthetics.flatMap(a => (a.zIndex || []).map(c => ({ v: c.v, n: c.n }))), 'v');
  const guideColours = ((site.guideline || {}).colours) || [];

  F.add('site', `Palette by painted area: ${palette.slice(0, 10).map(p => `${p.hex} (${p.role}, L${p.lightness}, S${p.saturation})`).join(', ')}`);
  F.add('site', `Text colours: ${textColours.slice(0, 8).map(c => `${c.v} x${c.n}`).join(', ')}`);
  if (guideColours.length) F.add('guideline document', `Colours named in the uploaded brand guideline: ${guideColours.map(c => c.hex + (c.name ? ' (' + c.name + ')' : '')).join(', ')}`);
  const ink = palette.find(p => p.role === 'ink'), surface = palette.find(p => p.role === 'surface');
  if (ink && surface) {
    const r = D.contrast(ink.hex, surface.hex);
    F.add('site', `Primary ink ${ink.hex} on primary surface ${surface.hex} = ${r}:1 (${D.wcag(r, 16, 400).pass ? 'passes' : 'FAILS'} WCAG AA for body text)`);
  }
  const accent = palette.find(p => p.role === 'accent');
  if (accent && surface) F.add('site', `Accent ${accent.hex} on ${surface.hex} = ${D.contrast(accent.hex, surface.hex)}:1`);
  F.add('site', `Corner radii: ${radii.slice(0, 8).map(r => `${r.v}px x${r.n}`).join(', ') || 'none — everything is square'}`);
  F.add('site', `Elevation: ${shadows.length} distinct box-shadows${shadows.length ? ' — ' + shadows.slice(0, 3).map(s => s.v).join(' | ') : ' (a flat design, by omission or by decision)'}`);
  F.add('site', `Borders: ${borders.slice(0, 5).map(b => `${b.v} x${b.n}`).join(', ') || 'none'}`);
  F.add('site', `Design tokens already declared as CSS custom properties: ${tokens.length}${tokens.length ? ' — e.g. ' + tokens.slice(0, 10).map(t => `${t.v}: ${t.value}`).join('; ') : ' (none — a token system would be new work)'}`);
  F.add('site', `Imagery: ${images.length} images measured; aspect ratios in use ${ratios.slice(0, 6).map(r => `${r.v}:1 x${r.n}`).join(', ') || 'none'}; object-fit ${list(D.uniq(images.map(i => i.fit)).filter(Boolean))}; ${images.filter(i => i.filter).length} carry a CSS filter; ${images.filter(i => i.radius).length} are rounded; ${images.filter(i => !i.alt).length} have no alt text`);
  const undersized = images.filter(i => i.natural && i.natural[0] && i.w && i.natural[0] < i.w * 1.2);
  F.add('site', `${undersized.length} images are served at or below their displayed width (they will look soft on a retina screen)`);
  F.add('site', `Dark mode: ${dark.mediaQueries || 0} prefers-color-scheme rules, color-scheme "${dark.colorScheme || 'normal'}", ${dark.dataAttr ? 'a data-theme attribute is present' : 'no theme attribute'}`);
  F.add('site', `Cursors on interactive elements: ${cursors.slice(0, 5).map(c => `${c.v} x${c.n}`).join(', ')}`);
  F.add('site', `Icons: ${icons.svg || 0} inline SVG, ${icons.iconFont || 0} icon-font glyphs, ${icons.sprite || 0} sprite uses. backdrop-filter used on ${backdrop} elements.`);
  F.add('site', `z-index layers declared: ${zIndex.slice(0, 8).map(z => z.v).join(', ') || 'none'}`);
  const stack = S.stack || {};
  F.add('site', `Built with: ${list(stack.detected) || 'stack not detected'}; ${stack.cssRules || 0} CSS rules in ${(stack.sheets || []).length} stylesheets, ${stack.cssBytes || 0} KB of CSS`);
  R.add('corpus', `Reference sites: median ${agg.median.colours} distinct background colours and ${agg.median.tokens} CSS custom properties per page; ${agg.share.darkMode}% implement dark mode; ${agg.share.reducedMotion}% ship reduced-motion rules.`);

  const s = D.score([
    { name: 'palette discipline', weight: 2.5, value: colours.length ? D.band(colours.length, 8, 30) : null, detail: `${colours.length} distinct background colours` },
    { name: 'body contrast', weight: 3, value: (ink && surface) ? (D.wcag(D.contrast(ink.hex, surface.hex), 16, 400).pass ? 1 : 0.2) : null, detail: ink && surface ? `${D.contrast(ink.hex, surface.hex)}:1` : 'not measurable' },
    { name: 'radius system', weight: 1.5, value: radii.length ? D.band(radii.length, 3, 9) : null, detail: `${radii.length} distinct radii` },
    { name: 'elevation system', weight: 1.5, value: shadows.length ? D.band(shadows.length, 4, 14) : null, detail: `${shadows.length} distinct shadows` },
    { name: 'a token layer exists', weight: 2, value: tokens.length ? D.clamp(tokens.length / 40, 0, 1) : 0, detail: `${tokens.length} custom properties` },
    { name: 'image art direction', weight: 1.5, value: ratios.length ? D.band(ratios.length, 3, 12) : null, detail: `${ratios.length} distinct aspect ratios` },
    { name: 'image quality for retina', weight: 1, value: images.length ? 1 - D.share(undersized.length, images.length) : null, detail: `${undersized.length} of ${images.length} undersized` },
    { name: 'dark mode', weight: 1, value: (dark.mediaQueries || 0) > 0 ? 1 : 0 },
    { name: 'alt text', weight: 1, value: images.length ? 1 - D.share(images.filter(i => !i.alt).length, images.length) : null, detail: `${images.filter(i => !i.alt).length} without alt` }
  ]);

  return { facts: F, refs: R, refRows, score: s.score,
    scoreNote: `palette discipline, body contrast, radius and elevation systems, whether a token layer exists, image art direction and quality, dark mode and alt text — ${s.note}`,
    scoreParts: s.parts,
    tables: { palette, colours, textColours, radii, shadows, borders, tokens: tokens.slice(0, 120), images: images.slice(0, 80), ratios, dark, cursors, icons, zIndex, stack, refAggregate: agg.rows },
    images: imagesFor(site, dir, { limit: 8 }) };
}

// ====================================================== support agents ======
function brand(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const R = new RefFacts();
  const c = site.client;
  F.add('Form 1', `Brand: ${c.brand}. Category: ${c.category || '(not given)'}. Site: ${c.url || 'NONE — the brand has no website yet, so nothing was measured; the brief must come from what it supplied'}. Competitors: ${list(c.competitors) || '(none given)'}. Declared font family: ${c.font_family || '(none given)'}`);
  const g = site.guideline || {};
  if (g.text) {
    F.add('guideline document', `A brand guideline document was uploaded (${g.filename || 'file'}, ${g.pages || '?'} pages, ${Math.round((g.text || '').length / 1024)} KB of text extracted).`);
    if ((g.fonts || []).length) F.add('guideline document', `Typefaces named: ${g.fonts.map(f => f.name).join(', ')}`);
    if ((g.colours || []).length) F.add('guideline document', `Colours named: ${g.colours.map(x => x.hex).join(', ')}`);
    F.add('guideline document', `Extract (first 3,000 characters):\n${(g.text || '').slice(0, 3000)}`);
  } else {
    F.add('Form 1', 'No brand guideline document was uploaded — the only stated constraint is the declared font family, and everything else must be inferred from the site itself.');
  }
  for (const p of S.pages) {
    const cc = C(p);
    F.add(pathOf(p.url), `"${(cc.doc || {}).title || ''}" — h1 "${(cc.doc || {}).h1 || ''}"; ${(cc.rhythm || {}).content ? (cc.rhythm.content.words || 0) + ' words, ' + ((cc.rhythm.content.headings || {}).h2 || 0) + ' h2 sections' : ''}; meta description "${((cc.doc || {}).description || '').slice(0, 160)}"`);
    const secs = (cc.sections || {}).sections || [];
    F.add(pathOf(p.url), `Section order: ${secs.map(s => `[${s.heading || s.sel} ${s.h}px ${s.ground}]`).join(' → ').slice(0, 900)}`);
  }
  const inv2 = site.inventory;
  if (inv2 && inv2.pages) {
    F.add('whole site (Scrapy)', `The site is ${inv2.pages} crawled pages across ${(inv2.templates || []).length} templates: ${(inv2.templates || []).slice(0, 8).map(t => `${t.template} (${t.pages} pages, ~${t.avgWords} words)`).join('; ')}. A design system here has to cover every one of those templates, not the home page.`);
  }
  const research = site.research;
  if (research && (research.queries || []).length) {
    for (const qy of research.queries) {
      const rows = (qy.results || []).filter(r => !r.own_site);
      if (!rows.length) continue;
      F.add(`web research — ${qy.kind}`, `Searching "${qy.query}": ${rows.slice(0, 6).map(r => `${r.host} — "${r.title}"${r.snippet ? `: ${r.snippet.slice(0, 180)}` : ''}`).join(' || ')}`);
    }
    F.add('web research', `${research.found} results across ${(research.queries || []).length} searches. This is what the web says about the brand, as distinct from what the brand says about itself — treat it as context, not as fact, and never repeat a claim from it as though the brand had made it.`);
  } else if (site.researchError) {
    F.add('web research', `The brand research pass did not run (${site.researchError}); this study reads the brand from its own site, its guideline and its competitors only.`);
  }
  const fams = merge(S.typeCombos.map(x => ({ v: x.fam, n: x.count })), 'v');
  const palette = D.paletteRoles(merge(S.aesthetics.flatMap(a => (a.colours || []).map(x => ({ v: x.hex, n: x.area }))), 'v').map(x => ({ hex: x.v, area: x.n })));
  if (S.pages.length) {
    F.add('site', `Families painting text: ${fams.slice(0, 5).map(f => f.v).join(', ')}. Built with: ${list((S.stack || {}).detected)}`);
    F.add('site', `Palette: ${palette.slice(0, 8).map(p => `${p.hex} (${p.role})`).join(', ')}`);
  }
  for (const comp of site.competitors || []) {
    const cp = pagesOf(comp.probe)[0];
    if (!cp) { F.add(`competitor ${comp.host}`, 'could not be measured'); continue; }
    const cc = C(cp);
    F.add(`competitor ${comp.host}`, `"${(cc.doc || {}).title || ''}"; families ${((cc.type || {}).families || []).slice(0, 2).map(f => f.v).join(' + ')}; palette ${((cc.aesthetics || {}).colours || []).slice(0, 4).map(x => x.hex).join(' ')}; ${((cc.sections || {}).sections || []).length} sections; ${(cc.controls || []).length} controls`);
  }
  const disc = (site.refs && site.refs.discovery) || {};
  R.add('corpus', `The reference corpus for "${c.category}" holds ${(disc.chosen || 0)} sites of ${(disc.found || 0)} found: ${Object.entries(disc.byClass || {}).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}.`);
  return { facts: F, refs: R, refRows: [], score: null, scoreNote: 'not scored — this agent writes the brief the others design against',
    tables: { guideline: g, pages: S.urls, families: fams, palette }, images: imagesFor(site, dir, { limit: 6 }) };
}

function reference(site, dir) {
  const F = new Facts();
  const { R, rows } = refFacts(site, null);
  const agg = refAggregate(site);
  const disc = (site.refs && site.refs.discovery) || {};
  F.add('Form 1', `Brand ${site.client.brand}, category "${site.client.category}". The corpus was assembled for this category.`);
  F.add('discovery', `${disc.raw || 0} candidate references found, ${disc.found || 0} unique sites after de-duplication, ${disc.chosen || 0} kept. By class: ${Object.entries(disc.byClass || {}).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}. Awwwards category used: "${disc.slug}".`);
  const st = disc.stats || {};
  F.add('discovery', `Sources that answered: ${Object.entries(st.perSource || {}).map(([k, v]) => `${k} ${v}`).join(', ')}. ${st.blockedByRobots || 0} requests were refused by robots.txt and were not retried. ${st.listicles || 0} category round-ups were opened, yielding ${st.listicleBrands || 0} brand sites.`);
  F.add('measurement', `${(site.refs.measured || []).length} of them were opened in Chrome and measured in full; the rest are catalogued with their provenance.`);
  F.add('aggregate', `Across the measured references: median ${agg.median.sizes} font sizes, ${agg.median.combos} type styles, ${agg.median.measure} character measure, ${agg.median.buttonStyles} button styles, ${agg.median.animated}/${agg.median.sections} sections animating, ${agg.median.tokens} CSS custom properties. ${agg.share.fluid}% fluid type, ${agg.share.variable}% variable fonts, ${agg.share.darkMode}% dark mode, ${agg.share.reducedMotion}% reduced-motion rules.`);
  return { facts: F, refs: R, refRows: rows, score: null, scoreNote: 'not scored — this agent assesses the corpus',
    tables: { discovery: disc, aggregate: agg, refs: rows }, images: [] };
}

/* The Art Direction Lock does not re-measure anything: its evidence IS the six
   specialists' work, plus the constraints and the corpus they all designed
   against. Every direction it proposes must still cite real E-ids and R-ids,
   which is why the aspect options are presented as citable facts rather than
   pasted into the prompt as prose. */
function artdirection(site, dir) {
  const F = new Facts();
  const { R } = refFacts(site, null);
  const agg = refAggregate(site);
  const results = site.aspectResults || {};
  const b = site.brandResult || {};
  F.add('brand brief', `Brand DNA: ${JSON.stringify(b.brand_dna || {}).slice(0, 1200)}`);
  F.add('brand brief', `HARD constraints: ${((b.constraints || {}).hard || []).join(' | ') || 'none stated'}`);
  F.add('brand brief', `The opportunity, as the Brand Study stated it: ${(b.opportunity || '').slice(0, 700)}`);
  for (const [aspect, r] of Object.entries(results)) {
    const name = (require('./agents').byKey(aspect) || {}).name || aspect;
    F.add(name, `${name} — headline: ${r.headline || ''}. Recommended ${(r.recommendation || {}).option || '?'}: ${((r.recommendation || {}).why || '').slice(0, 300)}`);
    for (const o of r.options || []) {
      F.add(name, `${aspect} ${o.ref} "${o.name}" — ${o.one_liner || ''} [mood ${(o.mood || []).join('/')}; suits ${o.suits || '?'}; effort ${o.effort || '?'}]. Fit: ${(o.why_it_fits_brand || '').slice(0, 220)}. Accessibility: ${String(o.accessibility || '').slice(0, 160)}. Cost: ${String(o.performance_cost || '').slice(0, 160)}. Spec: ${JSON.stringify(o.spec || {}).slice(0, 700)}`);
    }
  }
  R.add('corpus', `Across the measured corpus: median ${agg.median.combos} type styles, ${agg.median.measure}-character measure, ${agg.median.buttonStyles} button styles, ${agg.median.animated} of ${agg.median.sections} sections animating, ${agg.median.tokens} custom properties. ${agg.share.darkMode}% dark mode, ${agg.share.reducedMotion}% reduced-motion rules.`);
  return { facts: F, refs: R, refRows: [], score: null,
    scoreNote: 'not scored — this agent combines the six specialists\' options into whole directions',
    tables: { aspects: Object.keys(results), aggregate: agg }, images: imagesFor(site, dir, { limit: 6 }) };
}

/* The Critic is handed the deterministic checks as FACTS — contrast ratios,
   target sizes, measure, motion budget, font weight — so its criticism argues
   with arithmetic rather than with taste alone. */
function critic(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R } = refFacts(site, null);
  const results = site.aspectResults || {};
  const ca = D.contrastAudit(S.controls), tg = D.targets(S.controls);
  const cover = D.stateCoverage({ states: S.states.flatMap(s => (s || {}).states || []) });
  const measures = S.rhythm.map(r => (r.measure || {}).median).filter(Boolean);
  const mobMeasures = S.mobileRhythm.map(r => (r.measure || {}).median).filter(Boolean);
  const fontKb = D.median(S.pages.map(p => (C(p).type || {}).fontKb || 0)) || 0;
  const rmRules = D.sum(S.aesthetics.map(a => a.reducedMotionRules || 0));
  const rmMeasured = S.pages.map(p => p.reducedMotion).filter(Boolean)[0];

  F.add('computed', `WCAG 2.2 AA thresholds these options must clear: 4.5:1 for body text, 3:1 for text at 24px+ (or 18.66px bold) and for control boundaries, 24x24 CSS px minimum target size (44px is the platform guidance).`);
  if (S.pages.length) {
  F.add('computed', `As measured TODAY on the brand site: ${ca.fails} of ${ca.checked} controls fail AA contrast; ${tg.under24} of ${tg.total} are under 24px and ${tg.under44} under 44px; ${cover.noFocus || 0} of ${cover.measured || 0} controls show nothing to a keyboard user.`);
  F.add('computed', `Body measure today: ${D.median(measures) || '?'} characters on desktop, ${D.median(mobMeasures) || '?'} on the phone. The readable band is 45-85 and 30-45.`);
  F.add('computed', `Font payload today: ${fontKb} KB. prefers-reduced-motion: ${rmRules} CSS rules${rmMeasured ? `; with it ON, ${rmMeasured.animatedSections} of ${rmMeasured.totalSections} sections still move` : ''}.`);
  } else {
    F.add('Form 1', `${site.client.brand} has no website yet, so there is no "today" to compare against: judge every option on its own merits, against the thresholds above and the references.`);
  }
  for (const [aspect, r] of Object.entries(results)) {
    for (const o of r.options || []) {
      F.add(aspect, `${aspect} ${o.ref} "${o.name}": ${o.one_liner || ''}. Claimed accessibility: ${String(o.accessibility || 'not stated').slice(0, 260)}. Claimed cost: ${String(o.performance_cost || 'not stated').slice(0, 220)}. Spec: ${JSON.stringify(o.spec || {}).slice(0, 900)}`);
    }
  }
  const agg = refAggregate(site);
  R.add('corpus', `For scale: the measured references run a median ${agg.median.fontKb} KB of fonts and ${agg.median.animated} animated sections. An option far outside that is not automatically wrong, but it must justify itself.`);
  return { facts: F, refs: R, refRows: [], score: null,
    scoreNote: 'not scored — this agent attacks the work',
    tables: { contrast: ca, targets: tg, states: cover, fontKb, reducedMotion: { rules: rmRules, measured: rmMeasured } },
    images: imagesFor(site, dir, { limit: 6 }) };
}

/* The Site Architect's evidence is a different shape from the six aspects'.
   It does not need every letter-spacing value; it needs the SITE — every page
   the Scrapy crawl found, with what is actually on it — plus the section stacks
   the browser measured, plus the design system the user has just chosen, so the
   sections it plans are sections that system can actually carry. */
function architect(site, dir) {
  const S = siteShape(site);
  const F = new Facts();
  const { R } = refFacts(site, null);
  const c = site.client;

  F.add('Form 1', `Brand: ${c.brand}. Category: ${c.category || '(not given)'}. Site: ${c.url || 'NONE — the brand has no website yet, so nothing was measured; the brief must come from what it supplied'}.`);
  const b = site.brandResult || {};
  const dna = b.brand_dna || {};
  if (dna.what_it_sells) {
    F.add('brand brief', `Sells: ${dna.what_it_sells}. Audience: ${dna.audience || '?'}. Promise: ${dna.promise || '?'}. Tone: ${dna.tone || '?'}.`);
    if ((dna.category_conventions || []).length) F.add('brand brief', `Category conventions a visitor has already seen: ${list(dna.category_conventions)}`);
    if (b.opportunity) F.add('brand brief', `The design opportunity, as the Brand Study stated it: ${b.opportunity}`);
  }

  // The crawled site, page by page. This is the architect's primary material,
  // so it is given whole rather than summarised: a plan that invents pages the
  // site does not have, or ignores pages it does, is worthless.
  const inv = site.inventory || {};
  const crawled = (inv.crawled || []).filter(p => p.status === 200 || !p.status);
  if (crawled.length) {
    F.add('whole site (Scrapy)', `The crawl found ${inv.pages} pages in ${(inv.templates || []).length} templates. Totals: ${(inv.totals || {}).words} words, median ${(inv.totals || {}).medianWords} per page, ${(inv.totals || {}).longformPages} long-form pages, ${(inv.totals || {}).pagesWithForms} with forms, ${(inv.totals || {}).pagesWithTables} with tables, ${(inv.totals || {}).imageHeavy} image-heavy.`);
    for (const t of (inv.templates || []).slice(0, 40)) {
      F.add('template', `${t.template} — ${t.pages} page${t.pages === 1 ? '' : 's'}, ~${t.avgWords} words each, ${t.avgParagraphs || 0} paragraphs, ${t.h2 || 0} h2, ${t.lists || 0} lists, ${t.tables || 0} tables, ${t.forms || 0} forms, ${t.avgImages || 0} images. ${t.longform ? 'Long-form.' : ''} Examples: ${(t.examples || []).slice(0, 3).join(', ')}`);
    }
    // Every page, in blocks, so no page is invisible to the plan.
    const line = p => `${p.path} · "${(p.title || '').slice(0, 90)}"${p.h1 ? ` · h1 "${String(p.h1).slice(0, 70)}"` : ''} · ${p.words}w, ${p.paragraphs || 0}p, h2 ${p.h2 || 0}, h3 ${p.h3 || 0}, lists ${p.lists || 0}, tables ${p.tables || 0}, img ${p.images || 0}${p.forms ? `, forms ${p.forms}` : ''}`;
    for (let i = 0; i < crawled.length; i += 12) {
      F.add('crawled pages', crawled.slice(i, i + 12).map(line).join('\n'));
    }
  } else if (!S.pages.length && !c.url) {
    F.add('whole site', `${c.brand} has NO WEBSITE yet, so there are no existing pages to keep, merge or retire. Plan the site a ${c.category || 'brand like this'} needs from scratch: every page and every section is new (present_today false), justified by the brand brief, the chosen design system and what the best sites in the category carry.`);
  } else {
    F.add('whole site', `The Scrapy content inventory is not available for this study${site.inventoryError ? ` (${site.inventoryError})` : ''}. Plan only from the ${S.pages.length} pages the browser measured, and say in data_gaps that the rest of the site was not seen.`);
  }

  // What sections the measured pages carry TODAY — the ground truth for
  // "present_today" on every section the architect proposes.
  for (const p of S.pages) {
    const cc = C(p);
    const secs = ((cc.sections || {}).sections || []);
    F.add(pathOf(p.url), `Measured section stack (${secs.length} sections, in document order): ${secs.map((x, i) => `${i + 1}. ${(x.heading || x.sel || '?').slice(0, 60)} [${x.h}px tall, ground ${x.ground}${hasMedia(x) ? ', has media' : ''}]`).join(' | ').slice(0, 1600)}`);
    const ctrls = (cc.controls || []);
    // The collector names a control's accessible name `name` and marks a link
    // in the header or <nav> as kind 'nav'; `ground` is a colour, not a place.
    if (ctrls.length) F.add(pathOf(p.url), `Controls on this page: ${ctrls.slice(0, 24).map(x => `"${(x.name || '').slice(0, 30)}" (${x.kind}${x.sectionName ? ' in "' + String(x.sectionName).slice(0, 40) + '"' : ''})`).join(', ')}`);
    const nav = ctrls.filter(x => x.kind === 'nav' && x.name);
    if (nav.length) F.add(pathOf(p.url), `Navigation as measured: ${nav.slice(0, 20).map(x => `"${x.name.slice(0, 28)}"`).join(', ')}`);
  }

  // The design system the user has CHOSEN. The architect plans into this.
  const chosen = site.chosen || [];
  if (chosen.length) {
    F.add('the chosen design system', `The user has already chosen the design direction for ${chosen.length} aspect${chosen.length === 1 ? '' : 's'}. Plan sections that THIS system can carry — its type scale, its spacing, its CTA treatment, its transitions, its button variants and its aesthetic layer.`);
    for (const o of chosen) {
      const d = o.data || {};
      F.add(`chosen · ${o.agent}`, `${o.ref} "${d.name || ''}" — ${String(d.one_liner || '').slice(0, 200)} Mood: ${list(d.mood)}. ${String(d.why_it_fits_brand || '').slice(0, 260)}`);
      const sp = d.spec || {};
      const bits = [];
      if (sp.scale && (sp.scale.steps || []).length) bits.push(`type steps: ${sp.scale.steps.slice(0, 8).map(x => `${x.token} ${x.px_desktop || x.px || ''}px/${x.weight || ''}`).join(', ')}`);
      if (sp.spacing_scale) bits.push(`spacing base ${sp.spacing_scale.base_px}px, steps ${list((sp.spacing_scale.steps || []).slice(0, 10))}`);
      if ((sp.hierarchy || []).length) bits.push(`CTA levels: ${sp.hierarchy.map(x => x.level).join(', ')}`);
      if ((sp.placement || []).length) bits.push(`CTA placement rules: ${sp.placement.map(x => `${x.page_type}: ${x.primary_cta} at ${x.position}`).join(' | ').slice(0, 400)}`);
      if ((sp.transitions || []).length) bits.push(`transitions: ${sp.transitions.map(x => `${x.between} via ${x.technique}`).join(' | ').slice(0, 400)}`);
      if ((sp.variants || []).length) bits.push(`button variants: ${sp.variants.map(x => x.variant).join(', ')}`);
      if (sp.colour && (sp.colour.roles || []).length) bits.push(`colour roles: ${sp.colour.roles.map(x => `${x.token} ${x.value}`).join(', ').slice(0, 300)}`);
      if ((sp.layout_patterns || []).length) bits.push(`layout patterns available: ${sp.layout_patterns.map(x => x.pattern).join(', ')}`);
      if (bits.length) F.add(`chosen · ${o.agent}`, bits.join('. '));
    }
  } else {
    F.add('the chosen design system', 'The user has not yet chosen an option for any aspect. Plan the architecture on its own merits and keep the section patterns neutral enough that any of the directions could carry them.');
  }

  // What the best sites in the category actually put on a page.
  const rr = site.referenceResult || {};
  for (const pat of (rr.patterns || []).slice(0, 14)) {
    R.add('corpus pattern', `[${pat.aspect}] ${pat.pattern} — ${pat.how_common}, seen on ${list(pat.seen_on)}${pat.transfers_to_brand === false ? '. Does NOT transfer to this brand.' : ''}`);
  }
  for (const t of (rr.top_references || []).slice(0, 10)) {
    R.add('top reference', `${t.ref} ${t.site} — take: ${t.take}${t.do_not_take ? `; do not take: ${t.do_not_take}` : ''}`);
  }

  return { facts: F, refs: R, refRows: [], score: null,
    scoreNote: 'not scored — this agent plans the pages and sections, it does not grade them',
    tables: { templates: inv.templates || [], crawled: crawled.map(p => ({ path: p.path, title: p.title, words: p.words, template: p.template })) },
    images: imagesFor(site, dir, { limit: 6 }) };
}

/* The render stage's evidence. Both agents see the same thing — the chosen
   design system, the page-and-section plan the user actually ticked, and the
   brand's own content — because they are directing and writing the SAME build
   and must not diverge. The Visual Director additionally gets the pictures. */
function renderEvidence(site, dir, { pictures = false } = {}) {
  const S = siteShape(site);
  const F = new Facts();
  const { R } = refFacts(site, null);
  const c = site.client;
  const b = site.brandResult || {};
  const dna = b.brand_dna || {};

  F.add('Form 1', `Brand: ${c.brand}. Category: ${c.category || '(not given)'}. Site: ${c.url || 'NONE — the brand has no website yet, so nothing was measured; the brief must come from what it supplied'}.`);
  if (dna.what_it_sells) F.add('brand brief', `Sells: ${dna.what_it_sells}. Audience: ${dna.audience || '?'}. Promise: ${dna.promise || '?'}. Tone of voice: ${dna.tone || '?'}.`);
  if (((b.constraints || {}).hard || []).length) F.add('brand brief', `HARD constraints you may not break: ${list(b.constraints.hard)}`);

  // The chosen system, in the terms the renderer actually uses.
  const sys = site.designSystem || {};
  const vars = sys.vars || {};
  if (Object.keys(vars).length) {
    F.add('the chosen design system', `Resolved values the build uses literally: ${Object.entries(vars).map(([k, v]) => `${k}: ${v}`).join('; ')}`);
  }
  for (const pick of (sys.chosen || [])) {
    F.add(`chosen · ${pick.aspect}`, `${pick.ref} "${pick.name}" — ${pick.oneLiner || ''}${pick.chosen ? '' : ' (not chosen by the user; the agent\'s own recommendation is being used)'}`);
  }
  const asp = sys.aspects || {};
  if ((asp.type || {}).steps) F.add('type scale', `Steps available: ${(asp.type.steps || []).map(x => `${x.token} ${x.px || x.clamp}px/${x.weight}`).join(', ')}. Families: ${((asp.type || {}).families || []).map(f => `${f.role} ${f.family}`).join(', ')}`);
  if ((asp.aesthetics || {}).roles) F.add('colour roles', `${asp.aesthetics.roles.map(r => `${r.token} ${r.value} (${r.use || ''})`).join('; ')}`);
  if ((asp.rhythm || {}).base) F.add('spacing', `Base ${asp.rhythm.base}px, steps ${list(asp.rhythm.steps)}. Measure ${((asp.rhythm.measure || {}).body_ch_desktop) || '?'}ch.`);
  if ((asp.cta || {}).anatomy) F.add('the action', `Primary button ${asp.cta.anatomy.height}px tall, ${asp.cta.anatomy.radius}px radius, padding ${asp.cta.anatomy.padding}. Levels: ${((asp.cta || {}).hierarchy || []).map(h => h.level).join(', ')}`);
  if ((asp.transitions || {}).transitions) F.add('motion', `${(asp.transitions.transitions || []).map(t => `${t.between}: ${t.technique} ${t.ms}ms ${t.easing}`).join(' | ')}`);
  if ((asp.rhythm || {}).patterns) F.add('layout patterns the rhythm option offers', list((asp.rhythm.patterns || []).map(p => p.pattern)));

  /* A large build is directed in batches of pages so that no reply is cut off
     at the model's output limit. Every batch after the first is told what the
     first one decided, so the whole site reads as one direction. */
  const ctx = site.renderContext || null;
  if (ctx) {
    F.add('this build is directed in parts', `You are directing ${ctx.batch} of ${ctx.batches} batches of pages. Other pages of the same site, directed in the other batches: ${list(ctx.otherPages || [])}. Keep to ONE direction across all of them.`);
    if (ctx.principle) F.add('the governing principle already set for this site', ctx.principle);
    if (ctx.voice) F.add('the voice already set for this site', ctx.voice);
    if ((ctx.moments || []).length) F.add('the moments already chosen on other pages', list(ctx.moments));
  }

  // The plan being built, page by page. Only what the user ticked.
  const pages = site.renderPages || [];
  F.add('what is being built', `${pages.length} pages, ${pages.reduce((n, p) => n + p.sections.length, 0)} sections — only the ones the user ticked in the Design Visualiser. Direct every one of them; a section you do not mention falls back to a keyword guess.`);
  F.add('the renderer\'s pattern vocabulary', 'hero, stats, cards, logos, quote, gallery, timeline, accordion, table, pricing, form, band, split, editorial. Spell them exactly. A pattern outside this list cannot be built.');
  for (const p of pages) {
    F.add(`page ${p.key}`, `"${p.name}" at ${p.url || '(new page)'} — ${p.status}. Visitor wants: ${String(p.intent || '').slice(0, 220)}. Business goal: ${String(p.goal || '').slice(0, 160)}. Primary action: ${p.primaryAction || '?'}.${p.content ? ` Real page title "${p.content.title}", real h1 "${p.content.h1}".` : ''}`);
    for (const sec of p.sections) {
      F.add(`page ${p.key} · section ${sec.key}`, [
        `"${sec.name}" (${sec.priority}, ${sec.presentToday ? 'already on the page' : 'NEW section'})`,
        `For: ${String(sec.purpose || '').slice(0, 200)}`,
        sec.copy ? `Content the architect specified: ${String(sec.copy).slice(0, 700)}` : '',
        sec.pattern ? `Pattern it suggested: ${sec.pattern}` : '',
        (sec.components || []).length ? `Needs: ${list(sec.components)}` : '',
        (sec.linksTo || []).length ? `Links to: ${list(sec.linksTo)}` : '',
        sec.media ? `Media note: ${String(sec.media).slice(0, 160)}` : ''
      ].filter(Boolean).join(' | '));
    }
  }

  // The brand's own words, as the measurements captured them.
  const content = site.brandContent || {};
  if (content.h1) F.add('the brand\'s own words', `Home h1 "${content.h1}". Tagline "${content.tagline || ''}". Section headings seen on the site: ${list(content.sections)}. Button labels in use: ${list(content.cta)}. Nav labels: ${list(content.nav)}.`);
  for (const pg of S.pages.slice(0, 6)) {
    const cc = C(pg);
    const heads = ((cc.sections || {}).sections || []).map(x => x.heading).filter(Boolean);
    if (heads.length) F.add(pathOf(pg.url), `Headings actually on this page: ${heads.slice(0, 14).join(' | ')}`);
  }

  const rr = site.referenceResult || {};
  for (const pat of (rr.patterns || []).slice(0, 10)) {
    R.add('corpus pattern', `[${pat.aspect}] ${pat.pattern} — ${pat.how_common}, seen on ${list(pat.seen_on)}`);
  }

  return { facts: F, refs: R, refRows: [], score: null,
    scoreNote: 'not scored — this agent directs the build',
    tables: { pages: pages.map(p => ({ key: p.key, name: p.name, sections: p.sections.length })) },
    images: pictures ? imagesFor(site, dir, { limit: 8 }) : [] };
}

const visualdirector = (site, dir) => renderEvidence(site, dir, { pictures: true });
const visualcopy = (site, dir) => renderEvidence(site, dir, { pictures: true });

/* A brand with no website yet. The aspect builders above would describe an
   empty site ("CSS grids in use: 0") and score it 0/100 — facts about nothing,
   and a number that reads as a verdict. What the brand DID supply becomes its
   evidence instead, so every option still has real E-ids to stand on, and the
   aspect says it was not measured rather than pretending to a score. */
const noSite = site => !pagesOf(site.brand).length;
function suppliedFacts(site) {
  const F = new Facts(), c = site.client, g = site.guideline || {};
  F.add('Form 1', `${c.brand} has NO WEBSITE yet — no URL was given, so nothing here is a measurement. Design the site it will have, from what the brand supplied. Category: ${c.category || '(not given)'}. Declared font family: ${c.font_family || '(none given)'}.`);
  if (g.text) {
    if ((g.fonts || []).length) F.add('guideline document', `Typefaces named: ${g.fonts.map(f => f.name + (f.use ? ' (' + f.use + ')' : '')).join('; ')}`);
    if ((g.colours || []).length) F.add('guideline document', `Colours named: ${g.colours.map(x => x.hex + (x.name ? ' (' + x.name + ')' : '')).join(', ')}`);
    if ((g.rules || []).length) F.add('guideline document', `Stated rules: ${g.rules.slice(0, 15).map(String).join(' | ')}`);
    F.add('guideline document', `Extract (first 2,000 characters):\n${g.text.slice(0, 2000)}`);
  } else {
    F.add('Form 1', 'No brand guideline document was uploaded either: the name, the category and the declared font family are all the brand has said about itself. Every other decision is yours to justify from the references.');
  }
  for (const comp of site.competitors || []) {
    const cp = pagesOf(comp.probe)[0];
    if (!cp) continue;
    const cc = C(cp);
    F.add(`competitor ${comp.host}`, `"${(cc.doc || {}).title || ''}"; families ${((cc.type || {}).families || []).slice(0, 2).map(f => f.v).join(' + ')}; palette ${((cc.aesthetics || {}).colours || []).slice(0, 4).map(x => x.hex).join(' ')}; ${(cc.controls || []).length} controls — what the brand will be measured against`);
  }
  return F;
}
const orSupplied = build => (site, dir) => {
  const ev = build(site, dir);
  return noSite(site) ? { ...ev, facts: suppliedFacts(site), score: null, scoreNote: 'not scored — the brand has no website to measure', images: [] } : ev;
};

module.exports = { Facts, RefFacts, brand, reference, artdirection, critic, architect, visualdirector, visualcopy, renderEvidence,
  type: orSupplied(type), rhythm: orSupplied(rhythm), cta: orSupplied(cta), transitions: orSupplied(transitions),
  buttons: orSupplied(buttons), aesthetics: orSupplied(aesthetics), noSite,
  siteShape, refFacts, refAggregate, imagesFor, pagesOf, mobileOf, pathOf, hostOf };
