// Pure design mathematics.
//
// Everything in here is a calculation, not a judgement: does this set of font
// sizes form a modular scale, is this spacing on an 8px grid, what is the
// contrast between these two colours, how many genuinely different button
// styles are there. The agents argue about what the numbers MEAN; these
// functions decide what the numbers ARE, so two runs on the same site produce
// the same figures and a model cannot talk a score up.
'use strict';

const round = (v, k = 2) => Math.round(v * Math.pow(10, k)) / Math.pow(10, k);
const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const uniq = a => [...new Set(a)];
const sum = a => a.reduce((x, y) => x + (Number(y) || 0), 0);

// ------------------------------------------------------------------ colour --
function parseHex(h) {
  if (!h) return null;
  const s = String(h).trim().replace('#', '');
  if (!/^[0-9a-f]{6,8}$/i.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16),
    a: s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1 };
}
function luminance(c) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}
function contrast(a, b) {
  const x = typeof a === 'string' ? parseHex(a) : a, y = typeof b === 'string' ? parseHex(b) : b;
  if (!x || !y) return null;
  const l1 = luminance(x), l2 = luminance(y);
  return round((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05), 2);
}
/* WCAG 2.2: normal text needs 4.5:1, large text (>=24px, or >=18.66px bold)
   3:1, and a non-text control boundary 3:1. */
function wcag(ratio, px, weight) {
  if (ratio == null) return { pass: null, need: null };
  const big = px >= 24 || (px >= 18.66 && Number(weight) >= 700);
  const need = big ? 3 : 4.5;
  return { pass: ratio >= need, need, aaa: ratio >= (big ? 4.5 : 7), large: big };
}
// Perceived lightness, for sorting a palette into ink / surface / accent roles.
const lightness = hex => { const c = parseHex(hex); return c ? round(luminance(c) * 100, 1) : null; };

function paletteRoles(colours) {
  const out = [];
  for (const c of colours || []) {
    const p = parseHex(c.hex);
    if (!p) continue;
    const L = luminance(p) * 100;
    const max = Math.max(p.r, p.g, p.b), min = Math.min(p.r, p.g, p.b);
    const sat = max === 0 ? 0 : round(((max - min) / max) * 100, 1);
    out.push({ hex: c.hex, area: c.area || c.n || 0, lightness: round(L, 1), saturation: sat,
      role: L > 88 && sat < 12 ? 'surface' : L < 18 && sat < 18 ? 'ink' : sat > 28 ? 'accent'
        : L > 60 ? 'surface-muted' : 'ink-muted' });
  }
  return out.sort((a, b) => b.area - a.area);
}

// -------------------------------------------------------------- type scale --
const RATIOS = [
  ['minor second', 1.067], ['major second', 1.125], ['minor third', 1.2], ['major third', 1.25],
  ['perfect fourth', 1.333], ['augmented fourth', 1.414], ['perfect fifth', 1.5], ['golden', 1.618]
];
/* Does this set of sizes form a modular scale, and which one?

   For each candidate ratio, every measured size is compared with the nearest
   step of the scale built on the most common size; the fit is the share of
   sizes within 4% of a step. A hand-set scale can beat every named ratio, so
   the STEP COUNT is reported too: eight sizes that fit nothing are an accident,
   eight sizes that fit a fourth are a decision. */
function scaleFit(sizes) {
  const list = uniq((sizes || []).map(s => Number(s.px || s)).filter(n => n > 0 && n < 400)).sort((a, b) => a - b);
  if (list.length < 3) return { ratio: null, name: '(too few sizes to judge)', fit: null, sizes: list, steps: list.length };
  const counts = {};
  for (const s of sizes || []) counts[Number(s.px || s)] = (counts[Number(s.px || s)] || 0) + (s.n || 1);
  const base = Number(Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]) || 16;
  let best = { rank: -1 };
  for (const [name, r] of RATIOS) {
    let hit = 0;
    const idx = [];
    for (const s of list) {
      const steps = Math.log(s / base) / Math.log(r);
      const k = Math.round(steps);
      const nearest = base * Math.pow(r, k);
      if (Math.abs(s - nearest) / s <= 0.04) { hit++; idx.push(k); }
    }
    const fit = hit / list.length;
    // A small ratio fits almost anything: 1.067 has a step every 6.7%, so six
    // unrelated sizes all land "on the scale" while spanning seventeen steps.
    // The scale a designer would recognise is the one that explains the sizes
    // in the FEWEST steps, so the span is penalised and ties go to the larger
    // ratio. Two sizes sharing one step means it is not really that scale.
    const spread = idx.length ? Math.max(...idx) - Math.min(...idx) : 99;
    const collisions = idx.length - uniq(idx).length;
    const rank = fit - 0.02 * spread - 0.15 * collisions;
    if (rank > best.rank) best = { ratio: r, name, fit: round(fit * 100, 1), hits: hit, spread, collisions, rank: round(rank, 3) };
  }
  return { ...best, base, sizes: list, steps: list.length };
}

/* Is this set of spacing values on a grid, and what is the grid?
   Tries 4 and 8 (and 6, for the 6/12/24 systems), and reports the share of
   values that are exact multiples weighted by how often each value is used. */
function gridFit(values) {
  const rows = (values || []).map(v => ({ px: Math.round(Number(v.px || v)), n: Number(v.n || 1) })).filter(v => v.px > 0);
  if (!rows.length) return { base: null, fit: null, offGrid: [] };
  const total = sum(rows.map(r => r.n));
  // Every multiple of 8 is also a multiple of 4, so a pure 8px system scores
  // 100% on both. The grid a designer would NAME is the largest base that
  // still explains the values, so among bases within three points of the best
  // fit, the largest wins.
  const scored = [4, 6, 8, 10, 12].map(base => {
    const on = sum(rows.filter(r => r.px % base === 0).map(r => r.n));
    return { base, fit: total ? on / total : 0 };
  });
  const top = Math.max(...scored.map(x => x.fit));
  const best = scored.filter(x => x.fit >= top - 0.03).sort((a, b) => b.base - a.base)[0];
  best.fit = round(best.fit * 100, 1);
  const offGrid = rows.filter(r => r.px % best.base !== 0).sort((a, b) => b.n - a.n).slice(0, 10);
  return { ...best, distinct: rows.length, offGrid };
}

// ------------------------------------------------------------ text measure --
/* The readable band. Typography research and every editorial style guide land
   in the same place: 45-85 characters a line on a desktop, 30-45 on a phone.
   Outside it, reading speed and comprehension both fall. */
function measureVerdict(ch, mobile) {
  if (ch == null) return { verdict: 'not measured', ideal: mobile ? '30-45' : '45-85' };
  const [lo, hi] = mobile ? [28, 48] : [45, 85];
  return { verdict: ch < lo ? 'too narrow' : ch > hi ? 'too wide' : 'good', ideal: mobile ? '30-45' : '45-85', ch };
}
/* Leading that suits the size: small text needs more, display text needs less.
   These are the bands a type director works to, not arbitrary numbers. */
function leadingVerdict(px, lh) {
  if (!px || !lh) return { verdict: 'not measured' };
  const ratio = lh > 4 ? lh / px : lh;      // the collector may report either
  const band = px >= 40 ? [0.95, 1.2] : px >= 24 ? [1.15, 1.35] : px >= 18 ? [1.3, 1.55] : [1.4, 1.75];
  return { ratio: round(ratio, 3), band, verdict: ratio < band[0] ? 'too tight' : ratio > band[1] ? 'too loose' : 'good' };
}

// ------------------------------------------------------------- control sets --
/* How many genuinely different button styles are there?
   Controls are grouped by painted signature; groups that differ only in a
   property a person cannot name (a 1px radius, a 2% colour shift) are merged,
   because to a visitor they are the same button in two accidents. */
function clusterVariants(controls) {
  const buttons = (controls || []).filter(c => c.kind === 'button' || c.kind === 'disclosure');
  const groups = new Map();
  for (const b of buttons) {
    const key = [b.bg, b.fg, Math.round((b.radius || 0) / 4) * 4, Math.round((b.px || 0) / 2) * 2, b.weight, b.transform].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  return [...groups.entries()].map(([key, list]) => ({
    key, count: list.length, bg: list[0].bg, fg: list[0].fg, radius: list[0].radius, px: list[0].px,
    weight: list[0].weight, contrast: list[0].contrast, example: list[0].name || list[0].sel,
    sections: uniq(list.map(x => x.sectionName).filter(Boolean)).slice(0, 5),
    pages: uniq(list.map(x => x.page).filter(Boolean)).length
  })).sort((a, b) => b.count - a.count);
}

const GENERIC = /^(click here|read more|learn more|more|submit|send|go|here|link|button|continue|next|view|see more|details|know more|explore)$/i;
function labelQuality(controls) {
  const named = (controls || []).filter(c => c.kind === 'button');
  const unnamed = named.filter(c => !c.name);
  const generic = named.filter(c => c.name && GENERIC.test(c.name.trim()));
  return { total: named.length, unnamed: unnamed.length, generic: generic.length,
    genericExamples: uniq(generic.map(c => c.name)).slice(0, 8),
    unnamedExamples: unnamed.map(c => c.sel).slice(0, 8) };
}

/* WCAG 2.2 target size (2.5.8, AA) is 24x24 CSS px; 44x44 is the AAA level and
   the figure every platform guideline uses. Both are reported: a control under
   24 fails the standard, one under 44 fails the guidance. */
function targets(controls) {
  const list = (controls || []).filter(c => c.kind === 'button' || c.kind === 'disclosure' || c.kind === 'form-control');
  const under24 = list.filter(c => (c.target || 0) < 24);
  const under44 = list.filter(c => (c.target || 0) < 44);
  return { total: list.length, under24: under24.length, under44: under44.length,
    worst: [...list].sort((a, b) => (a.target || 0) - (b.target || 0)).slice(0, 8)
      .map(c => ({ name: c.name || c.sel, target: c.target, w: c.w, h: c.h, page: c.page })) };
}

function contrastAudit(controls) {
  const list = (controls || []).filter(c => c.contrast != null && !c.groundUncertain);
  const fails = list.filter(c => !wcag(c.contrast, c.px, c.weight).pass);
  return { checked: list.length, uncertain: (controls || []).filter(c => c.groundUncertain).length,
    fails: fails.length,
    worst: fails.sort((a, b) => a.contrast - b.contrast).slice(0, 8)
      .map(c => ({ name: c.name || c.sel, ratio: c.contrast, fg: c.fg, bg: c.bg, px: c.px,
        need: wcag(c.contrast, c.px, c.weight).need, page: c.page })) };
}

/* Does every control show a hover AND a focus state?
   Measured, not read off the stylesheet: the harness really hovered and really
   focused each one. A control with no focus state is invisible to a keyboard. */
function stateCoverage(states) {
  const list = (states || {}).states || [];
  if (!list.length) return { measured: 0 };
  const hover = list.filter(s => s.hover && Object.keys(s.hover).length);
  const focus = list.filter(s => s.focus && Object.keys(s.focus).length);
  const ring = focus.filter(s => s.focus.outline || s.focus.shadow || s.focus.border);
  return { measured: list.length, withHover: hover.length, withFocus: focus.length, withFocusRing: ring.length,
    noHover: list.length - hover.length, noFocus: list.length - focus.length,
    hoverProps: uniq(hover.flatMap(s => Object.keys(s.hover))).slice(0, 10),
    focusProps: uniq(focus.flatMap(s => Object.keys(s.focus))).slice(0, 10) };
}

// -------------------------------------------------------------- scoring -----
/* Every score in Aesthetic+ is built the same way: a list of weighted criteria,
   each of which is a measurement mapped to 0-1, and a stated formula. The
   agents are shown the formula and must explain the number, never restate it. */
function score(criteria) {
  const used = criteria.filter(c => c.value != null);
  if (!used.length) return { score: null, note: 'nothing measurable for this aspect', parts: [] };
  const w = sum(used.map(c => c.weight));
  const s = sum(used.map(c => c.weight * clamp(c.value, 0, 1)));
  return {
    score: Math.round(100 * s / w),
    note: used.map(c => `${c.name} ${Math.round(clamp(c.value, 0, 1) * 100)}% x${c.weight}`).join(', '),
    parts: used.map(c => ({ name: c.name, pct: Math.round(clamp(c.value, 0, 1) * 100), weight: c.weight, detail: c.detail || '' }))
  };
}
// Map a measurement onto 0-1 with a good band and a floor.
const band = (v, good, bad) => v == null ? null : good > bad
  ? clamp((v - bad) / (good - bad), 0, 1)
  : clamp((bad - v) / (bad - good), 0, 1);
const has = b => b ? 1 : 0;
const share = (part, whole) => whole ? clamp(part / whole, 0, 1) : null;

module.exports = {
  round, clamp, median, uniq, sum, parseHex, luminance, contrast, wcag, lightness, paletteRoles,
  scaleFit, gridFit, measureVerdict, leadingVerdict, clusterVariants, labelQuality, targets,
  contrastAudit, stateCoverage, score, band, has, share, RATIOS, GENERIC
};
