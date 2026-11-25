// The design document.
//
// Everything the user has chosen, resolved into ONE structure:
//
//   system   the design system — the merged tokens, type ramp, colour roles,
//            spacing scale, CTA and button anatomy, motion and composition —
//            assembled from the option the user picked for each of the six
//            aspects, with provenance so every value can be traced back to the
//            option and the agent that proposed it.
//   pages    the pages the Site Architect planned, filtered to the ones the
//            user ticked, each with the sections the user ticked, in order.
//   nav      the navigation and the visitor journeys, with every link resolved
//            to a page that exists in this document — so the links are real
//            links in the built website and real prototype connections in the
//            built Figma file.
//   content  the brand's OWN words, taken from the measurements: its headings,
//            its paragraphs, its button labels, its nav labels, its palette.
//
// Three renderers consume this and nothing else: lib/sitegen.js (the website),
// lib/figmadoc.js (the Figma document and plugin payload) and the PDF, which is
// the website printed. One document, so the three cannot disagree.
'use strict';
const { runs, results, brands, options: optionsDb, picks: picksDb } = require('../db');
const preview = require('./preview');
const tokens = require('./tokens');
const design = require('./design');
const { ASPECT_KEYS } = require('./agents');
const fs = require('fs');
const path = require('path');

const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
const str = (v, n = 400) => String(v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v)).slice(0, n);
const numOf = v => { const n = parseFloat((/-?\d*\.?\d+/.exec(String(v == null ? '' : v)) || [''])[0]); return isFinite(n) ? n : null; };

/* Which aspect OWNS which variable. Six options each declare a spec, and
   several of them touch colour or radius; without an owner the last one
   evaluated would silently win and the typographer's scale could be overwritten
   by the button designer's. The owner's value is taken first; a variable no
   owner supplied is then filled from whichever option did supply it, because a
   gap is worse than a borrowed value. */
const OWNS = {
  type: ['--ap-font-display', '--ap-font-body', '--ap-display-size', '--ap-display-weight',
    '--ap-display-tracking', '--ap-display-case', '--ap-h2-size', '--ap-body-size'],
  rhythm: ['--ap-leading-body', '--ap-leading-heading', '--ap-leading-display', '--ap-measure',
    '--ap-space', '--ap-section-space'],
  cta: ['--ap-btn-h', '--ap-btn-pad', '--ap-btn-radius', '--ap-btn-size', '--ap-accent-hover'],
  buttons: ['--ap-btn-h', '--ap-btn-pad', '--ap-btn-radius', '--ap-btn-size'],
  transitions: ['--ap-motion', '--ap-ease'],
  aesthetics: ['--ap-surface', '--ap-surface-raised', '--ap-ink', '--ap-ink-muted', '--ap-accent',
    '--ap-accent-ink', '--ap-line', '--ap-radius', '--ap-elevation', '--ap-container', '--ap-gutter']
};
// cta before buttons: the primary action's anatomy is the one the user came to
// the CTA agent for, and the button system is asked to accommodate it.
const OWNER_ORDER = ['aesthetics', 'type', 'rhythm', 'cta', 'buttons', 'transitions'];

function mergeVars(chosenByAspect) {
  const derived = {};
  for (const [aspect, o] of Object.entries(chosenByAspect)) {
    derived[aspect] = (preview.previewVars(o.data || {}, aspect) || {}).vars || {};
  }
  const vars = {}, from = {};
  for (const aspect of OWNER_ORDER) {
    const d = derived[aspect];
    if (!d) continue;
    for (const k of (OWNS[aspect] || [])) {
      if (vars[k] == null && d[k] != null) { vars[k] = d[k]; from[k] = aspect; }
    }
  }
  for (const [aspect, d] of Object.entries(derived)) {
    for (const [k, v] of Object.entries(d)) {
      if (!String(k).startsWith('--ap-')) continue;
      if (vars[k] == null && v != null) { vars[k] = v; from[k] = aspect + ' (borrowed)'; }
    }
  }
  return { vars, from, derived };
}

// ------------------------------------------------------------ the system ---
function typeSystem(o) {
  const sp = obj((o || {}).data).spec;
  const families = arr(sp.families).map(f => ({
    role: str(f.role, 24) || 'body', family: str(f.family, 60),
    stack: str(f.fallback_stack, 160), source: str(f.source, 40),
    weights: arr(f.weights).map(w => numOf(w)).filter(Boolean),
    axes: str(f.variable_axes, 80), licence: str(f.licence_note, 160)
  })).filter(f => f.family);
  const scale = obj(sp.scale);
  const steps = arr(scale.steps).map(s => ({
    token: str(s.token, 32), px: numOf(s.px_desktop) || numOf(s.px), pxMobile: numOf(s.px_mobile),
    clamp: str(s.clamp, 80), weight: numOf(s.weight) || 400,
    tracking: str(s.tracking_em, 16), case: str(s.case, 16), use: str(s.use, 120),
    lineHeight: numOf(s.line_height)
  })).filter(s => s.token && (s.px || s.clamp));
  return { families, scale: { method: str(scale.method, 60), base: numOf(scale.base_px) || 16, ratio: numOf(scale.ratio) },
    steps, creative: arr(sp.creative_uses).map(c => ({ idea: str(c.idea, 90), where: str(c.where, 90), how: str(c.how, 300) })),
    loading: obj(sp.loading) };
}

function colourSystem(o) {
  const sp = obj((o || {}).data).spec;
  const c = obj(sp.colour);
  /* A token named twice ("surface" for the warm sections, "surface" again for
     the cool ones) is two roles. The first keeps the name — it is the one the
     option leads with — and a repeat becomes surface-2, so neither the
     variables nor the specification silently pick a different one. */
  const seen = {};
  const roles = arr(c.roles).map(r => ({ token: str(r.token, 32), value: str(r.value, 40),
    use: str(r.use, 120), on: str(r.contrast_on, 40), ratio: numOf(r.ratio) })).filter(r => r.token && r.value)
    .map(r => { const k = r.token.toLowerCase(); seen[k] = (seen[k] || 0) + 1; return seen[k] > 1 ? { ...r, token: `${r.token}-${seen[k]}` } : r; });
  return { ground: str(c.ground, 80), roles, dark: str(c.dark_mode, 300), texture: str(c.gradient_or_grain, 200),
    imagery: obj(sp.imagery), depth: obj(sp.depth), composition: obj(sp.composition),
    micro: arr(sp.micro_interactions).map(m => ({ where: str(m.where, 80), what: str(m.what, 200), ms: numOf(m.duration_ms), easing: str(m.easing, 60) })),
    signature: obj(sp.signature_detail), states: obj(sp.states) };
}

function rhythmSystem(o) {
  const sp = obj((o || {}).data).spec;
  const ss = obj(sp.spacing_scale);
  return {
    leading: arr(sp.leading).map(l => ({ role: str(l.role, 24), lineHeight: numOf(l.line_height), why: str(l.why, 160) })).filter(l => l.role && l.lineHeight),
    measure: obj(sp.measure), base: numOf(ss.base_px) || 8,
    steps: arr(ss.steps).map(numOf).filter(Boolean),
    spaceTokens: arr(ss.tokens).map(t => ({ token: str(t.token, 32), px: numOf(t.px), use: str(t.use, 100) })).filter(t => t.token && t.px),
    rules: arr(sp.rhythm_rules).map(r => ({ pair: str(r.pair, 40), px: numOf(r.space_px), rule: str(r.rule, 120) })),
    patterns: arr(sp.layout_patterns).map(p => ({ pattern: str(p.pattern, 80), where: str(p.where, 90), how: str(p.how, 300), mobile: str(p.mobile_behaviour, 200) }))
  };
}

function ctaSystem(o) {
  const sp = obj((o || {}).data).spec;
  const an = obj(sp.anatomy);
  return {
    hierarchy: arr(sp.hierarchy).map(h => ({ level: str(h.level, 24), use: str(h.use, 120), appearance: str(h.appearance, 220), ratio: numOf(h.contrast_ratio) })).filter(h => h.level),
    anatomy: { height: numOf(an.height_px), padding: str(an.padding, 60), radius: numOf(an.radius_px),
      font: str(an.font, 90), icon: str(an.icon, 60), minTap: numOf(an.min_tap_px) || 44 },
    states: arr(sp.states).map(s => ({ state: str(s.state, 24), change: str(s.change, 200), ms: numOf(s.duration_ms), easing: str(s.easing, 60) })).filter(s => s.state),
    placement: arr(sp.placement).map(p => ({ pageType: str(p.page_type, 30), cta: str(p.primary_cta, 60),
      position: str(p.position, 120), repeatAfter: numOf(p.repeat_after_px), sticky: str(p.sticky, 90) })),
    copy: arr(sp.copy).map(c => ({ insteadOf: str(c.instead_of, 60), use: str(c.use, 60), why: str(c.why, 160) })),
    treatment: obj(sp.creative_treatment),
    specimen: specimenOf(sp.specimen)
  };
}

/* A drawn button, as the CTA and Button agents specify it: values, not prose.
   The specification compiler reads these before it falls back to the words. */
function specimenOf(x) {
  const o = obj(x);
  const out = {};
  for (const [k, n] of [['variant', 24], ['label', 60], ['shape', 24], ['fill', 60], ['ink', 60], ['stroke', 60],
    ['shadow', 120], ['icon', 24], ['icon_side', 12], ['hover_change', 200], ['press_change', 200]]) {
    const v = str(o[k], n);
    if (v) out[k] = v;
  }
  return out;
}

function buttonSystem(o) {
  const sp = obj((o || {}).data).spec;
  return {
    variants: arr(sp.variants).map(v => ({ variant: str(v.variant, 24), use: str(v.use, 120), appearance: str(v.appearance, 240), ratio: numOf(v.contrast_ratio) })).filter(v => v.variant),
    /* Both spellings: the renderers (sitegen, figmadoc) read the short names,
       the specification compiler (buildspec, cssgen) reads the agent's own
       *_px names. Dropping either silently discarded every chosen size. */
    sizes: arr(sp.sizes).map(s => {
      const height = numOf(s.height_px), padX = numOf(s.padding_x_px), font = numOf(s.font_px),
        icon = numOf(s.icon_px), minTarget = numOf(s.min_target_px);
      return { size: str(s.size, 12), height, padX, font, icon, minTarget,
        height_px: height, padding_x_px: padX, font_px: font, icon_px: icon, min_target_px: minTarget };
    }).filter(s => s.size),
    specimens: arr(sp.specimens).map(specimenOf).filter(x => x.variant || x.fill || x.shape),
    states: arr(sp.states).map(s => ({ state: str(s.state, 24), change: str(s.change, 200), ms: numOf(s.duration_ms) })).filter(s => s.state),
    perSection: arr(sp.per_section).map(x => ({ section: str(x.section, 40), controls: str(x.controls, 200), variant: str(x.variant_to_use, 40), note: str(x.note, 160) })),
    icons: obj(sp.icons), api: obj(sp.api), accessibility: obj(sp.accessibility)
  };
}

function motionSystem(o) {
  const sp = obj((o || {}).data).spec;
  const im = obj(sp.implementation);
  return {
    narrative: arr(sp.narrative).map(n => ({ section: str(n.section, 60), says: str(n.says, 200), handOff: str(n.hand_off_to_next, 200) })),
    transitions: arr(sp.transitions).map(t => ({ between: str(t.between, 60), technique: str(t.technique, 120),
      trigger: str(t.trigger, 120), properties: str(t.properties, 90), ms: numOf(t.duration_ms),
      easing: str(t.easing, 60), stagger: numOf(t.stagger_ms), distance: numOf(t.distance_px) })).filter(t => t.technique),
    approach: str(im.approach, 120), jsKb: numOf(im.js_kb), fallback: str(im.fallback_for_unsupported, 200),
    accessibility: obj(sp.accessibility), performance: obj(sp.performance)
  };
}

const BUILD = { type: typeSystem, rhythm: rhythmSystem, cta: ctaSystem, buttons: buttonSystem,
  transitions: motionSystem, aesthetics: colourSystem };

// ----------------------------------------------------------- the content ---
/* The brand's own words, per page. The architect names the page's real URL
   where it exists, so the page can be rendered with its actual title and h1
   rather than with the home page's. */
function pageContent(site, page) {
  const crawled = ((site.inventory || {}).crawled || []).find(p => p.path === page.url || p.url === page.url);
  const measured = ((site.brand || {}).pages || []).find(p => {
    try { return new URL(p.url).pathname === page.url; } catch { return false; }
  });
  const c = (measured || {}).collect || {};
  return {
    title: (crawled && crawled.title) || (c.doc || {}).title || page.name,
    h1: (crawled && crawled.h1) || (c.doc || {}).h1 || page.name,
    description: ((c.doc || {}).description || '').slice(0, 220),
    words: (crawled && crawled.words) || null,
    headings: ((c.sections || {}).sections || []).map(s => s.heading).filter(Boolean).slice(0, 14),
    measured: !!measured, crawled: !!crawled
  };
}

// --------------------------------------------------------------- compose ---
/* `only` builds a SUBSET: a list of page keys to compose this time. The scope —
   everything the user ticked in the Design Visualiser — is reported separately
   and unchanged, so a document built for one page still knows it belongs to a
   seventeen-page project and can say so rather than pretending the rest do not
   exist. */
function compose(runId, { site, includeAll = false, only = null } = {}) {
  const run = runs.get(runId);
  if (!run) throw new Error('No such study');
  const brand = brands.get(run.brand_id);
  const rows = results.forRun(runId);
  const chosenRows = optionsDb.chosenFor(runId);
  const chosenByAspect = {};
  for (const o of chosenRows) if (ASPECT_KEYS.includes(o.agent)) chosenByAspect[o.agent] = o;

  // Nothing chosen for an aspect is not an error: the recommended option is the
  // agent's own best answer, and it is used with that fact recorded, so the
  // document is always complete enough to build from.
  const fallbacks = [];
  for (const key of ASPECT_KEYS) {
    if (chosenByAspect[key]) continue;
    const r = rows.find(x => x.agent === key && x.status === 'done');
    if (!r) continue;
    const recRef = ((r.data || {}).recommendation || {}).option;
    const list = optionsDb.forAgent(runId, key);
    const pick = list.find(o => o.ref === recRef) || list[0];
    if (pick) { chosenByAspect[key] = pick; fallbacks.push({ aspect: key, ref: pick.ref, why: recRef === pick.ref ? 'the agent’s own recommendation' : 'the agent’s first option' }); }
  }

  const { vars, from } = mergeVars(chosenByAspect);
  const system = { vars, varSource: from, aspects: {}, provenance: [] };
  for (const [aspect, o] of Object.entries(chosenByAspect)) {
    system.aspects[aspect] = BUILD[aspect] ? BUILD[aspect](o) : {};
    system.provenance.push({ aspect, ref: o.ref, name: o.name || (o.data || {}).name || '',
      chosen: !!o.chosen, oneLiner: str((o.data || {}).one_liner, 220),
      mood: arr((o.data || {}).mood).map(x => str(x, 24)).slice(0, 3) });
  }
  /* Colour is owned by the aesthetics option, and its ROLES are what the
     specification states. The preview variables can carry a different value
     for the same role (a "ground" description read as the surface), and the
     page then painted a colour nobody chose. The roles win. */
  for (const r of ((system.aspects.aesthetics || {}).roles || [])) {
    const m = /#[0-9a-f]{3,8}\b/i.exec(String(r.value || ''));
    const key = `--ap-${String(r.token || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
    if (!m || key === '--ap-') continue;
    if (vars[key] !== m[0]) { vars[key] = m[0]; from[key] = 'aesthetics'; }
  }
  system.corrections = readableAccentInk(system);
  /* tokens.forRun() reads RESULT rows; here the chosen options are already in
     hand, so the token set is built straight from them — one pass per aspect,
     last writer losing, so an earlier aspect's token is never silently
     replaced by a later aspect's token of the same name. */
  const tokenSeen = new Set();
  system.tokens = [];
  for (const aspect of OWNER_ORDER) {
    const o = chosenByAspect[aspect];
    if (!o) continue;
    for (const t of tokens.fromOption(o.data || {}, aspect)) {
      if (tokenSeen.has(t.name)) continue;
      tokenSeen.add(t.name);
      system.tokens.push({ ...t, aspect });
    }
  }
  system.css = tokens.css(system.tokens);

  // the architecture, filtered to what the user ticked
  const archRow = rows.find(r => r.agent === 'architect' && r.status === 'done');
  // The architect's plan with the user's own pages and sections merged in.
  const arch = require('./additions').mergedFor(runId, (archRow && (archRow.data || {}).architecture) || null);
  const pickMap = picksDb.map(runId);
  const on = (pk, sk = '') => { const v = pickMap[`${pk}::${sk}`]; return v ? v.on : null; };

  let pages = [];
  if (arch) {
    pages = arr(arch.pages).filter(p => includeAll || on(p.key) !== false).map(p => ({
      key: p.key, name: p.name, url: p.url, status: p.status, claimedStatus: p.claimed_status, source: p.source === 'user' ? 'user' : 'architect',
      template: str(p.template, 90), intent: str(p.intent, 300), goal: str(p.business_goal, 300),
      primaryAction: str(p.primary_action, 120),
      content: site ? pageContent(site, p) : null,
      sections: arr(p.sections).filter(s => includeAll || on(p.key, s.key) !== false).map(s => ({
        key: s.key, name: s.name, purpose: str(s.purpose, 400), copy: str(s.content, 900),
        priority: s.priority, order: s.order, presentToday: s.present_today !== false,
        pattern: str(s.pattern, 90), components: arr(s.components).map(x => str(x, 40)),
        linksTo: arr(s.links_to).map(x => str(x, 48)), media: str(s.media, 200),
        why: str(s.why, 400), reference: str(s.reference, 12),
        alternatives: arr(s.alternatives).map(a => ({ instead: str(a.instead, 200), when: str(a.when, 160) })),
        picked: on(p.key, s.key) !== false, note: (pickMap[`${p.key}::${s.key}`] || {}).note || '',
        source: s.source === 'user' ? 'user' : 'architect'
      }))
    }));
  }
  /* The full scope first: every page and section the user ticked. The build
     subset is taken from it afterwards, so narrowing what is built never
     changes what the project IS. */
  const scope = pages.map(p => ({ key: p.key, name: p.name, status: p.status,
    sections: p.sections.map(s => s.key) }));
  const wanted = only && only.length ? new Set(only.map(String)) : null;
  const skipped = wanted ? pages.filter(p => !wanted.has(p.key)).map(p => ({ key: p.key, name: p.name })) : [];
  if (wanted) pages = pages.filter(p => wanted.has(p.key));

  // Links are resolved against the pages being BUILT. A link to a page that is
  // in the project but not in this build is kept — the renderer draws it as a
  // page that has not been built yet rather than as a broken href.
  const keys = new Set(pages.map(p => p.key));
  const inScope = new Set(scope.map(p => p.key));
  for (const p of pages) for (const s of p.sections) s.linksTo = s.linksTo.filter(k => inScope.has(k));

  const navOf = list => arr(list).filter(x => inScope.has(x.page_key)).map(x => ({ label: x.label, page: x.page_key }));
  const nav = arch ? {
    primary: navOf(obj(arch.navigation).primary),
    secondary: navOf(obj(arch.navigation).secondary),
    footer: arr(obj(arch.navigation).footer_groups).map(g => ({ group: g.group, links: navOf(g.links) })).filter(g => g.links.length),
    cta: obj(arch.navigation).persistent_cta && inScope.has(obj(arch.navigation).persistent_cta.page_key)
      ? { label: obj(arch.navigation).persistent_cta.label, page: obj(arch.navigation).persistent_cta.page_key } : null
  } : { primary: [], secondary: [], footer: [], cta: null };
  const flows = arch ? arr(arch.flows).map(f => ({ name: str(f.name, 60), who: str(f.who, 120),
    steps: arr(f.steps).filter(s => inScope.has(s.page_key)).map(s => ({ page: s.page_key, section: str(s.section_key, 48), then: str(s.then, 160) })) })).filter(f => f.steps.length > 1) : [];

  const content = site ? preview.brandContent(site) : { brand: brand.brand, nav: [], cta: ['Get in touch'], sections: [] };
  // Nav with nothing in it still has to render as a navigation bar, so it falls
  // back to the one the browser actually measured on the site.
  if (!nav.primary.length && pages.length) nav.primary = pages.slice(0, 6).map(p => ({ label: p.name, page: p.key }));

  /* The art direction, where the render stage has produced one. Read straight
     off disk rather than through the pipeline, which already requires this
     module. A build without a plan is still a build — every renderer falls back
     to its own defaults — so this is never fatal. */
  let render = null;
  try { render = JSON.parse(fs.readFileSync(path.join(runs.dir(runId), 'render.json'), 'utf8')); } catch { render = null; }

  /* The photography that has already been found and downloaded for this study,
     with its licences. Read the same way and for the same reason: a document
     without pictures is still a document. */
  let images = null;
  try { images = JSON.parse(fs.readFileSync(path.join(runs.dir(runId), 'design', 'img', 'credits.json'), 'utf8')); } catch { images = null; }

  const out = {
    runId, generatedAt: new Date().toISOString(), render, images,
    brand: { name: brand.brand, url: brand.url, category: brand.category, fontFamily: brand.font_family || '' },
    system, pages, nav, flows, content, scope, skipped,
    built: pages.map(p => p.key),
    architecture: arch ? { siteType: str(arch.site_type, 200), pageTypes: arr(arch.page_types),
      missing: arr(arch.missing_pages_rationale), contentWork: arr(arch.content_work) } : null,
    chosen: system.provenance, fallbacks,
    counts: { pages: pages.length, sections: pages.reduce((n, p) => n + p.sections.length, 0),
      newPages: pages.filter(p => p.status === 'new').length, aspects: Object.keys(chosenByAspect).length,
      inScope: scope.length, scopeSections: scope.reduce((n, p) => n + p.sections.length, 0),
      partial: !!(wanted && skipped.length) },
    ready: { architecture: !!arch, anyChosen: chosenRows.length > 0, directed: !!render,
      pictures: !!(images && Object.keys(images.images || {}).length) }
  };

  /* The build specification: every choice resolved to a final value, with the
     element and property each one governs. It is what the renderers execute
     and what the fidelity check measures the built page against, so it is part
     of the document rather than something derived from it later. */
  try { out.spec = require('./buildspec').build(out); }
  catch (e) { out.specError = e.message; }
  return out;
}

/* The deterministic audit of the document the user is about to build from.
   Computed in code, never asked of a model: the contrast of the colour roles
   the chosen aesthetic declares, the tap target of the chosen CTA, and whether
   the chosen measure is inside the readable band. */
function audit(doc) {
  const out = [];
  const a = (doc.system.aspects || {});
  const roles = ((a.aesthetics || {}).roles || []);
  const hex = t => (roles.find(r => r.token === t) || {}).value;
  const ink = hex('ink') || doc.system.vars['--ap-ink'];
  const surface = hex('surface') || doc.system.vars['--ap-surface'];
  if (ink && surface) {
    const ratio = design.contrast(ink, surface);
    if (ratio) out.push({ check: 'Body text contrast', value: `${ratio.toFixed(2)}:1`,
      pass: ratio >= 4.5, want: '4.5:1 (WCAG 2.2 AA)', detail: `${ink} on ${surface}` });
  }
  const accent = hex('accent') || doc.system.vars['--ap-accent'];
  const accentInk = hex('accent-ink') || doc.system.vars['--ap-accent-ink'];
  if (accent && accentInk) {
    const ratio = design.contrast(accentInk, accent);
    if (ratio) out.push({ check: 'CTA label contrast', value: `${ratio.toFixed(2)}:1`,
      pass: ratio >= 4.5, want: '4.5:1', detail: `${accentInk} on ${accent}` });
  }
  const h = ((a.cta || {}).anatomy || {}).height || numOf(doc.system.vars['--ap-btn-h']);
  if (h) out.push({ check: 'Primary action height', value: `${h}px`, pass: h >= 44, want: '44px minimum', detail: 'WCAG 2.2 target size' });
  const ch = numOf(((a.rhythm || {}).measure || {}).body_ch_desktop) || numOf(doc.system.vars['--ap-measure']);
  if (ch) out.push({ check: 'Line length', value: `${ch}ch`, pass: ch >= 45 && ch <= 80, want: '45–80ch', detail: 'the readable band for body prose' });
  const body = (((a.rhythm || {}).leading || []).find(l => /body/i.test(l.role)) || {}).lineHeight;
  if (body) out.push({ check: 'Body leading', value: String(body), pass: body >= 1.4 && body <= 1.8, want: '1.4–1.8', detail: 'long-form readability' });
  if (!doc.pages.length) out.push({ check: 'Pages selected', value: '0', pass: false, want: 'at least one', detail: 'run the Site Architect and tick the pages you want' });
  return out;
}

/* What the art direction was made FOR. If the user then chooses a different
   typography option, or ticks three more sections, the plan on disk describes a
   build that no longer exists — so it is stamped with a fingerprint of the two
   things it depends on, and anything that reads it can tell whether it is still
   current. */
function fingerprint(doc) {
  // Of the SCOPE — everything ticked — not of the subset being built. Building
  // the home page on its own must not make a plan for all seventeen look stale.
  const pages = doc.scope || doc.pages.map(p => ({ key: p.key, sections: p.sections.map(s => s.key) }));
  const parts = [
    doc.chosen.map(c => `${c.aspect}:${c.ref}`).sort().join(','),
    pages.map(p => `${p.key}[${[...p.sections].sort().join('|')}]`).sort().join(',')
  ].join('::');
  return require('crypto').createHash('sha1').update(parts).digest('hex').slice(0, 16);
}

/* The one chosen value the build will not render as chosen: a label colour on
   the accent that fails WCAG AA. A pair at 2.73:1 put unreadable buttons and
   headings on every accent band of a site. The most legible of the system's own
   colours (then white or black) is used instead, and the change is recorded so
   the specification reports it as a resolution with its reason rather than as
   the user's choice. */
function readableAccentInk(system) {
  const roles = ((system.aspects.aesthetics || {}).roles) || [];
  const HEX = /#[0-9a-f]{3,8}\b/i;
  const roleHex = t => { const r = roles.find(x => x.token === t); const m = r && HEX.exec(String(r.value)); return m ? m[0] : null; };
  const varHex = k => { const m = HEX.exec(String(system.vars[k] || '')); return m ? m[0] : null; };
  const accent = roleHex('accent') || varHex('--ap-accent');
  const chosen = roleHex('accent-ink') || varHex('--ap-accent-ink');
  if (!accent || !chosen) return [];
  const before = design.contrast(chosen, accent);
  if (!before || before >= 4.5) return [];
  const best = [roleHex('ink') || varHex('--ap-ink'), roleHex('surface') || varHex('--ap-surface'), '#ffffff', '#000000']
    .filter(Boolean).map(c => ({ c, r: design.contrast(c, accent) || 0 })).sort((x, y) => y.r - x.r)[0];
  if (!best || best.r <= before) return [];
  system.vars['--ap-accent-ink'] = best.c;
  if (system.varSource) system.varSource['--ap-accent-ink'] = 'corrected for contrast';
  const role = roles.find(x => x.token === 'accent-ink');
  if (role) role.value = best.c;
  return [{ role: 'accent-ink', chosen, used: best.c, before: Math.round(before * 100) / 100, after: Math.round(best.r * 100) / 100,
    why: `the chosen label colour ${chosen} is ${before.toFixed(2)}:1 on the accent ${accent}, below the 4.5:1 WCAG AA minimum; ${best.c} (${best.r.toFixed(2)}:1) is used instead` }];
}

/* Of the DESIGN alone — which option is chosen for each aspect. Direction
   written for one page stays valid when other pages are ticked or unticked,
   but not when the design it was written for has changed. */
function designFingerprint(doc) {
  const parts = doc.chosen.map(c => `${c.aspect}:${c.ref}`).sort().join(',');
  return require('crypto').createHash('sha1').update(parts).digest('hex').slice(0, 16);
}

/* A section is directed only when BOTH render agents have covered it: the
   layout (Visual Director) and the words (Page Copy). With only one, the plan
   is not complete — a director that could not run (no credit) must be run
   again once it can, not stamped as done. Plans written before the two were
   recorded separately count any entry as complete. */
function sectionComplete(render, pageKey, sectionKey) {
  const e = (((render || {}).pages || {})[pageKey] || {}).sections;
  const x = e && e[sectionKey];
  if (!x) return false;
  if (x.directed === undefined && x.copied === undefined) return true;
  return !!(x.directed && x.copied);
}

/* Whether the plan on disk still describes the build that would happen now.
   Returns the reason when it does not, because "stale" is not an answer. */
function renderState(doc) {
  if (!doc.render) return { have: false, current: false, why: 'the build has not been art-directed yet' };
  const now = fingerprint(doc);
  if (!doc.render.fingerprint) {
    return { have: true, current: false, unstamped: true,
      why: 'it was directed before the app started recording what a plan was made for, so it cannot be checked against what is ticked now' };
  }
  if (doc.render.fingerprint !== now) {
    return { have: true, current: false, why: 'what you chose or ticked has changed since it was directed' };
  }
  const missing = doc.pages.reduce((n, p) => n + p.sections.filter(s => !sectionComplete(doc.render, p.key, s.key)).length, 0);
  // Every section is directed or the plan is not current: a section left to
  // the renderer's keyword guess is not rendered as the build intends.
  if (missing > 0) return { have: true, current: false, why: `${missing} section${missing === 1 ? ' has' : 's have'} no direction yet`, missing };
  return { have: true, current: true, why: '', missing };
}

module.exports = { compose, audit, mergeVars, pageContent, fingerprint, designFingerprint, renderState, sectionComplete, OWNS, OWNER_ORDER, systems: BUILD, _readableAccentInk: readableAccentInk };
