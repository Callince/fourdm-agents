// Design tokens, emitted in the two forms anything downstream actually wants:
// CSS custom properties (which the site consumes) and W3C DTCG JSON (which
// Figma, Style Dictionary and Tokens Studio consume).
//
// The tokens come from the OPTIONS the agents produced, not from a template —
// a typography option's scale steps become type tokens, an aesthetics option's
// colour roles become colour tokens, and so on — so what a developer pastes is
// the direction the client actually chose.
'use strict';

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const isColour = v => /^(#|rgb|hsl|oklch|color\()/i.test(String(v || '').trim());
const isDim = v => /^-?[\d.]+(px|rem|em|%|vw|vh|ch)$/i.test(String(v || '').trim());
const isDur = v => /^[\d.]+m?s$/i.test(String(v || '').trim());
const typeOf = v => isColour(v) ? 'color' : isDur(v) ? 'duration' : isDim(v) ? 'dimension'
  : /^(cubic-bezier|linear|ease)/i.test(String(v || '')) ? 'cubicBezier' : 'other';

/* Pull every token an option declares, plus the ones implied by its spec.
   An agent is asked for `tokens` explicitly, but a type scale with eight steps
   and no token list is still a token set — it just has not been written down
   yet, so it is derived here. */
function fromOption(option, aspect) {
  const out = [];
  const push = (name, value, note, group) => {
    const v = String(value == null ? '' : value).trim();
    if (!v || v === 'undefined' || v === 'null') return;
    out.push({ name: name.startsWith('--') ? name : `--${name}`, value: v, note: note || '', group: group || aspect, type: typeOf(v) });
  };
  for (const t of option.tokens || []) push(t.name, t.value, t.note, aspect);
  const spec = option.spec || {};

  if (aspect === 'type') {
    for (const f of spec.families || []) push(`font-${slug(f.role || 'body')}`, f.fallback_stack || f.family, `${f.role}: ${f.family}`, 'type');
    for (const s of (spec.scale || {}).steps || []) {
      push(`text-${slug(s.token || s.use || '')}`, s.clamp || (s.px_desktop ? s.px_desktop + 'px' : ''), s.use, 'type');
      if (s.weight) push(`text-${slug(s.token || s.use || '')}-weight`, s.weight, '', 'type');
      if (s.tracking_em != null && s.tracking_em !== 0) push(`text-${slug(s.token || s.use || '')}-tracking`, `${s.tracking_em}em`, '', 'type');
    }
  }
  if (aspect === 'rhythm') {
    for (const l of spec.leading || []) push(`leading-${slug(l.role)}`, l.line_height, l.why, 'rhythm');
    for (const t of (spec.spacing_scale || {}).tokens || []) push(t.token, t.px ? `${t.px}px` : '', t.use, 'rhythm');
    if ((spec.measure || {}).max_width_rule) push('measure', String(spec.measure.max_width_rule).replace(/.*:\s*/, ''), 'body line length', 'rhythm');
  }
  if (aspect === 'cta' || aspect === 'buttons') {
    const an = spec.anatomy || {};
    if (an.height_px) push('btn-height', `${an.height_px}px`, '', 'control');
    if (an.radius_px != null) push('btn-radius', `${an.radius_px}px`, '', 'control');
    if (an.min_tap_px) push('btn-min-target', `${an.min_tap_px}px`, 'WCAG target size', 'control');
    for (const s of spec.sizes || []) {
      push(`btn-${slug(s.size)}-height`, s.height_px ? `${s.height_px}px` : '', '', 'control');
      push(`btn-${slug(s.size)}-pad-x`, s.padding_x_px ? `${s.padding_x_px}px` : '', '', 'control');
      push(`btn-${slug(s.size)}-text`, s.font_px ? `${s.font_px}px` : '', '', 'control');
    }
    for (const p of (spec.api || {}).custom_properties || []) push(p.name, p.value, '', 'control');
    for (const s of spec.states || []) if (s.duration_ms) push(`btn-${slug(s.state)}-duration`, `${s.duration_ms}ms`, s.change, 'control');
  }
  if (aspect === 'transitions') {
    for (const t of spec.transitions || []) {
      const n = slug(t.between || t.technique || 'section');
      if (t.duration_ms) push(`motion-${n}-duration`, `${t.duration_ms}ms`, t.technique, 'motion');
      if (t.easing) push(`motion-${n}-ease`, t.easing, '', 'motion');
      if (t.distance_px) push(`motion-${n}-distance`, `${t.distance_px}px`, '', 'motion');
      if (t.stagger_ms) push(`motion-${n}-stagger`, `${t.stagger_ms}ms`, '', 'motion');
    }
  }
  if (aspect === 'aesthetics') {
    for (const r of (spec.colour || {}).roles || []) push(`color-${slug(r.token)}`, r.value, `${r.use}${r.ratio ? ` (${r.ratio}:1 on ${r.contrast_on})` : ''}`, 'colour');
    ((spec.depth || {}).elevation || []).forEach(e => push(`elevation-${e.level}`, e.shadow, e.use, 'depth'));
    ((spec.depth || {}).radius_scale_px || []).forEach((r, i) => push(`radius-${i}`, `${r}px`, '', 'depth'));
    const comp = spec.composition || {};
    if (comp.container_px) push('container', `${comp.container_px}px`, '', 'layout');
    if (comp.gutter_px) push('gutter', `${comp.gutter_px}px`, '', 'layout');
    for (const m of spec.micro_interactions || []) if (m.duration_ms) push(`motion-${slug(m.where)}`, `${m.duration_ms}ms`, m.what, 'motion');
  }
  // One name, one value: a later duplicate is a refinement of the earlier one.
  const seen = new Map();
  for (const t of out) seen.set(t.name, t);
  return [...seen.values()];
}

function css(tokens, selector = ':root') {
  const groups = {};
  for (const t of tokens) (groups[t.group] = groups[t.group] || []).push(t);
  const body = Object.entries(groups).map(([g, list]) =>
    `  /* ${g} */\n` + list.map(t => `  ${t.name}: ${t.value};${t.note ? `   /* ${String(t.note).slice(0, 70)} */` : ''}`).join('\n')
  ).join('\n\n');
  return `${selector} {\n${body}\n}\n`;
}

/* W3C Design Tokens Community Group format — what Figma's variables importers,
   Tokens Studio and Style Dictionary all read. */
function dtcg(tokens, name = 'Aesthetic+') {
  const root = { $description: `${name} design tokens, generated by Aesthetic+ on ${new Date().toISOString().slice(0, 10)}` };
  for (const t of tokens) {
    const group = t.group || 'other';
    root[group] = root[group] || {};
    const key = t.name.replace(/^--/, '').replace(new RegExp(`^${group}-`), '');
    root[group][key] = { $type: t.type === 'other' ? 'string' : t.type, $value: t.value, ...(t.note ? { $description: t.note } : {}) };
  }
  return root;
}

/* A Figma-plugin-shaped payload: variables grouped into collections, which is
   what the Figma REST variables API and every token plugin expect. */
function figmaVariables(tokens, name = 'Aesthetic+') {
  const collections = {};
  for (const t of tokens) {
    const c = collections[t.group || 'other'] = collections[t.group || 'other'] || { name: t.group || 'other', modes: ['Default'], variables: [] };
    c.variables.push({ name: t.name.replace(/^--/, ''), resolvedType: t.type === 'color' ? 'COLOR' : t.type === 'dimension' ? 'FLOAT' : 'STRING',
      valuesByMode: { Default: t.value }, description: t.note || '' });
  }
  return { name, collections: Object.values(collections) };
}

function forRun(rows) {
  const all = [];
  for (const r of rows) for (const o of (r.data.options || [])) if (o.__chosen || rows.length === 1) all.push(...fromOption(o, r.agent));
  return all;
}

module.exports = { fromOption, css, dtcg, figmaVariables, forRun, slug, typeOf };
