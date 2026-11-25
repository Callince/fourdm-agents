// Building the site the way a senior engineer would.
//
// The generated folder is correct: the right values, the real copy, licensed
// photography, and a quality gate it passes. It is still generated — the markup
// comes from a template and the CSS from a compiler, and both show it.
//
// This hands the whole folder to Claude Opus 5.5 exactly as a studio would hand
// it to an engineer: the build specification, the files, the quality report,
// and the assets. It comes back with the implementation. Then the same gate is
// run over the result, at the same widths, so the claim that it is better is a
// measurement rather than an opinion.
//
// HOW THE WORK IS SPLIT
// One pass for the system — the stylesheets and the script — because those are
// what every page depends on and they have to be decided once. Then one pass
// per page, each given the system that was just written, so a page is built
// against real class names rather than against a promise of them. That is also
// how a person would do it, and it keeps every reply inside a size the model
// can actually finish.
//
// WHAT IS NOT NEGOTIABLE
// The values in the specification, the brand's own copy, the photography and
// its credits. The engineer may rebuild anything about HOW those are expressed;
// it may not change WHAT is expressed. The fidelity check that runs afterwards
// is what makes that stick.
'use strict';
const fs = require('fs');
const path = require('path');
const llm = require('./llm');
const models = require('./models');
const config = require('./config');
const sitegen = require('./sitegen');
const { ENGINEER } = require('./agents');

let RAW_DIR = require('os').tmpdir();
const setRawDir = d => { RAW_DIR = d; };
function saveRaw(text, name) {
  try {
    const f = path.join(RAW_DIR, `${name}-${Date.now()}.txt`);
    fs.writeFileSync(f, String(text || ''));
    return f;
  } catch { return '(it could not be written to disk)'; }
}

const MARK = /^===\s*FILE:\s*(.+?)\s*===$/;
const END = /^===\s*END\s*===$/;

/* Code is returned between delimiters, not as JSON.
 *
 * A stylesheet inside a JSON string has every quote, backslash and newline
 * escaped, and one mistake anywhere in 20KB loses the whole reply. A delimited
 * block is read line by line and a damaged file costs only that file. */
function parseFiles(text, { allow }) {
  const out = [];
  let name = null, buf = [];
  for (const line of String(text || '').split('\n')) {
    const m = MARK.exec(line.trim());
    if (m) { if (name) out.push({ name, contents: buf.join('\n') }); name = m[1]; buf = []; continue; }
    if (END.test(line.trim())) { if (name) out.push({ name, contents: buf.join('\n') }); name = null; buf = []; continue; }
    if (name) buf.push(line);
  }
  if (name && buf.length) out.push({ name, contents: buf.join('\n') });

  const clean = [];
  const rejected = [];
  for (const f of out) {
    const raw = String(f.name).replace(/\\/g, '/').trim();
    // Judged as written: anything absolute, anything that climbs, anything with
    // a drive letter or a scheme, and anything under img/ — which holds the
    // licensed photography the engineer was given, not asked to replace.
    if (raw.startsWith('/') || raw.startsWith('~') || /^[a-zA-Z]:/.test(raw) || /^[a-z][\w+.-]*:/i.test(raw)
      || raw.split('/').includes('..') || /(^|\/)img\//.test(raw) || raw.includes('\0')) {
      rejected.push({ name: raw, why: 'outside the files this pass may write' });
      continue;
    }
    const rel = raw.replace(/^\.\//, '');
    if (allow && !allow.test(rel)) { rejected.push({ name: rel, why: 'not a file this pass was asked for' }); continue; }
    const body = f.contents.replace(/^```[\w]*\n?/, '').replace(/\n?```\s*$/, '').trim();
    if (body.length < 40) { rejected.push({ name: rel, why: 'came back empty' }); continue; }
    if (/\b(TODO|FIXME|\.\.\.|your styles here|rest of the|omitted for brevity)\b/i.test(body.slice(0, 4000)) && body.length < 900) {
      rejected.push({ name: rel, why: 'came back as a placeholder rather than a file' });
      continue;
    }
    clean.push({ name: rel, contents: body + '\n' });
  }
  return { files: clean, rejected };
}

/* What the engineer is told, before anything specific to a pass. */
function brief(doc, spec) {
  return [
    `You have been given a folder and a build specification for ${doc.brand.name}, ${doc.brand.category || 'a business'}.`,
    `The site is ${doc.counts.inScope || doc.counts.pages} pages. ${doc.counts.newPages} of them do not exist on the live site yet.`,
    spec.principle ? `The art direction the client signed off: ${spec.principle}` : '',
    '',
    'THE RULES OF THIS JOB',
    '• Every value in the specification was chosen by the client. Implement it exactly. If you think one is wrong, implement it anyway and say so in NOTES.',
    '• The copy is the brand\'s own, taken from their site. Do not rewrite it, shorten it or improve it.',
    '• The photography is licensed and credited. Keep every <img> src, its alt text and its credit exactly as given.',
    '• No framework, no build step, no dependency, no CDN. The folder must work opened from the filesystem.',
    '• Modern CSS is expected: cascade layers, logical properties, clamp(), container queries, :is()/:where(), color-mix(). Nothing that needs a polyfill.',
    '• Responsive from 320px to 2560px with nothing breaking in between. Breakpoints only where a layout must change shape; everything else intrinsic.',
    '• Accessible by construction: landmarks, heading order, labelled controls, described images, a visible focus style of your own, and a 44px minimum target.',
    ''
  ].filter(Boolean).join('\n');
}

/* The specification as a briefing, not as a database dump.
 *
 * Sixty thousand characters of JSON is not how you hand a specification to an
 * engineer, and it crowded out the reply: the first attempt spent its whole
 * output budget and came back empty. This is the same information, written the
 * way it would be written on paper. */
function digest(spec) {
  const t = spec.system.type, c = spec.system.colour, sp = spec.system.space, b = spec.components.button;
  const L = [];
  L.push('TYPEFACES');
  for (const f of (t.families || [])) L.push(`  ${f.role}: ${f.family} (${(f.weights || []).join(', ')}) — ${f.loading}`);
  L.push('TYPE RAMP (token, desktop, phone, weight, line-height, tracking, case)');
  for (const r of (t.ramp || [])) {
    L.push(`  ${r.token}: ${r.desktop}${r.mobile ? ` / ${r.mobile}` : ''}, ${r.weight}, lh ${r.lineHeight || '—'}, ${r.tracking || 'no tracking'}${r.case ? `, ${r.case}case` : ''}${r.use ? ` — ${r.use}` : ''}`);
  }
  L.push('RAMP BINDINGS (which element wears which step)');
  for (const x of (t.bindings || [])) L.push(`  ${x.selector} → ${x.token} (${x.size})`);
  L.push('COLOUR ROLES');
  for (const r of (c.roles || [])) L.push(`  --ap-${r.token}: ${r.value}${r.use ? ` — ${r.use}` : ''}`);
  L.push('GROUNDS (a section sits on one; every kind of text takes its colour from it)');
  for (const g of (c.grounds || [])) L.push(`  ${g.name}: bg ${g.background}, text ${g.ink}, secondary ${g.muted}, rules ${g.rule}, action ${g.action.fill} on ${g.action.ink}`);
  L.push('SPACE');
  L.push(`  base ${sp.base}px; scale ${(sp.steps || []).join(', ')}; container ${sp.container}px; gutter ${sp.gutter}px`);
  L.push(`  section padding ${sp.section} (tight x${sp.densities.tight}, generous x${sp.densities.generous}); measure ${sp.measure}ch${sp.measureMobile ? ` (${sp.measureMobile}ch on a phone)` : ''}`);
  for (const l of (sp.leading || [])) L.push(`  leading ${l.role}: ${l.value}${l.why ? ` — ${l.why}` : ''}`);
  L.push('BUTTON');
  L.push(`  ${b.anatomy.height}px tall (rendered ${b.anatomy.minBlockSize}), ${b.anatomy.padX}px padding-inline, ${b.anatomy.radius}px radius, label ${b.anatomy.font}px/600, target floor ${b.anatomy.tap}px`);
  for (const v of (b.variants || [])) L.push(`  .btn--${v.key}: background ${v.fill}, label ${v.ink}${v.stroke ? `, stroke ${v.stroke}` : ''}, radius ${v.radius}${v.use ? ` — ${v.use}` : ''}`);
  for (const sz of (b.sizes || [])) L.push(`  .btn--${sz.size}: ${sz.height}px tall, ${sz.padX}px padding, ${sz.font}px label`);
  for (const st of (b.states || [])) L.push(`  ${st.state}: ${st.change}${st.ms ? ` over ${st.ms}ms` : ''}`);
  L.push('MOTION');
  const be = spec.behaviour;
  L.push(`  ${be.sectionReveal.technique}, ${be.sectionReveal.ms}ms ${be.sectionReveal.easing}, ${be.sectionReveal.distance}px`);
  L.push(`  primary: ${be.sectionReveal.primary}`);
  L.push(`  fallback: ${be.sectionReveal.fallback}`);
  L.push(`  reduced motion: ${be.reducedMotion}`);
  L.push('SECTION PATTERNS AND THEIR MARKUP CONTRACTS');
  for (const p of Object.values(spec.patterns || {})) {
    L.push(`  ${p.kind} (${p.count} on the site, grounds: ${(p.grounds || []).join('/')}) — ${p.element}, heading ${p.heading || 'none'}`);
    for (const ch of (p.children || [])) L.push(`      ${ch}`);
    if (p.note) L.push(`      note: ${p.note}`);
  }
  if ((spec.conflicts || []).length) {
    L.push('WHERE TWO CHOSEN OPTIONS DISAGREED (both were chosen; the second value is the one that renders)');
    for (const x of spec.conflicts) L.push(`  ${x.property}: ${x.values.map(v => `${v.value} (${v.from})`).join(' vs ')} → ${x.used}; ${x.why}`);
  }
  L.push('ACCEPTANCE CRITERIA — your build is measured against these');
  for (const a of (spec.acceptance || [])) L.push(`  ${a.check}: ${a.expect}`);
  return L.join('\n');
}

const trimSpec = spec => ({
  brand: spec.brand, principle: spec.principle, chosen: spec.chosen,
  system: spec.system, components: spec.components, patterns: spec.patterns,
  behaviour: spec.behaviour, breakpoints: spec.breakpoints, acceptance: spec.acceptance,
  conflicts: spec.conflicts, resolutions: spec.resolutions
});

function qaLines(qa) {
  if (!qa) return 'No quality report was available.';
  const out = [];
  if (qa.clean) out.push('The generated build passes every check at 390, 768 and 1440. Do not regress it.');
  else {
    out.push(`The generated build has ${qa.errors} error(s) and ${qa.warnings} warning(s). Each of these is a defect you are expected to have fixed:`);
    for (const i of (qa.issues || []).slice(0, 25)) {
      out.push(`  [${i.level}] ${i.rule}: ${i.detail}${i.where ? ` — ${i.where}` : ''} (at ${(i.widths || []).join('/')}px)`);
    }
  }
  const f = qa.fidelity;
  if (f) {
    out.push(f.faithful
      ? `${f.matched} of ${f.checked} specified values were measured in the rendered page and every one matched. The same check will be run on your build.`
      : `${f.diverged} specified value(s) did not match the rendered page. The same check will be run on your build, so fix them: `
        + (f.divergences || []).slice(0, 10).map(d => `${d.selector} { ${d.property} } should be ${d.want}, was ${d.got}`).join('; '));
  }
  return out.join('\n');
}

// ------------------------------------------------------------ the system --
const SYSTEM_PASSES = [
  { files: ['css/tokens.css', 'css/base.css'], replaces: ['css/tokens.css', 'css/base.css'],
    what: [
      '  css/tokens.css — the @layer order first (tokens, base, layout, components, sections, motion), then every custom property in the specification on :root, grouped and commented. Nothing else.',
      '  css/base.css   — the reset, element defaults, the type ramp as .t-<token> classes AND bound to the elements listed under RAMP BINDINGS, the focus style, and the .wrap container.'
    ] },
  { files: ['css/layout.css'], replaces: ['css/layout.css'],
    what: ['  css/layout.css — the sticky header, the navigation, the footer, and the section modifiers: ground (base/raised/ink/accent), width (contained/wide/full) and density (tight/normal/generous). Every kind of text must take its colour from the ground it sits on; a caption left at the page ink colour on an accent band measures 1.00:1.'] },
  { files: ['css/components.css'], replaces: ['css/components.css'],
    what: ['  css/components.css — buttons (the base, every variant, every size, every state), cards, form fields, media figures and their credits. Keep the file tight: this is the one that ran out of room last time.'] },
  { files: ['css/sections.css'], replaces: ['css/sections.css'],
    what: ['  css/sections.css — one block per section pattern listed in the specification, each matching its markup contract.'] },
  { files: ['css/motion.css', 'js/site.js'], replaces: ['css/motion.css'], notes: true,
    what: [
      '  css/motion.css — the motion language and the reduced-motion contract.',
      '  js/site.js     — only what the specification says it does, commented so a maintainer can follow it.'
    ] }
];

/* What a stylesheet DEFINES, rather than the stylesheet. A later pass needs to
   know which classes and custom properties exist, not to read ten kilobytes of
   rules it is not editing — and sending the lot is what made each pass more
   expensive than the last. */
function digestCss(files) {
  const out = [];
  for (const f of files) {
    if (!/\.css$/.test(f.name)) continue;
    const props = [...new Set((f.contents.match(/--[\w-]+(?=\s*:)/g) || []))];
    const sels = [...new Set((f.contents.match(/^[ \t]*([.#:a-zA-Z][^{@\n]{0,80}?)\s*\{/gm) || [])
      .map(x => x.replace(/\s*\{$/, '').trim()).filter(x => x && !x.startsWith('@')))];
    out.push(`${f.name} defines:\n  custom properties: ${props.slice(0, 60).join(', ') || 'none'}\n  selectors: ${sels.slice(0, 70).join(', ')}`);
  }
  return out.join('\n');
}

/* A stylesheet with unbalanced braces was cut off. Writing it to disk and
   calling the build finished is how a truncated reply became a broken site. */
function balanced(css) {
  const stripped = String(css).replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  let depth = 0;
  for (const ch of stripped) {
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth < 0) return false; }
  }
  return depth === 0;
}

function checkPass(pass, files) {
  const problems = [];
  for (const want of pass.files) {
    const got = files.find(f => f.name === want);
    if (!got) { problems.push({ file: want, why: 'did not come back at all' }); continue; }
    if (/\.css$/.test(want) && !balanced(got.contents)) problems.push({ file: want, why: 'has unbalanced braces — the reply was cut off' });
    if (got.contents.length < 200) problems.push({ file: want, why: `came back as only ${got.contents.length} characters` });
  }
  return problems;
}

async function buildSystem(doc, spec, qa, current, { onLog = () => {}, budgetMs } = {}) {
  const model = models.modelFor('engineer');
  const provider = models.providerFor('engineer');
  onLog(`Build Engineer: writing the system in ${SYSTEM_PASSES.length} passes — ${models.nameOf(model)} on ${provider}`);

  const files = [];
  let usage = { in: 0, out: 0, cost: 0 };
  let truncated = false;
  const add = list => { for (const f of list) { const at = files.findIndex(x => x.name === f.name); if (at >= 0) files[at] = f; else files.push(f); } };

  const ask = async (pass, only, attempt) => {
    const wanted = only || pass.files;
    const system = [
      ENGINEER.role, '',
      `OBJECTIVE: ${ENGINEER.objective}`, '',
      'HOW YOU WORK:',
      ...ENGINEER.workflow.map((w, j) => `${j + 1}. ${w}`), '',
      'OUTPUT FORMAT — this exactly, and nothing outside it. No preamble before the first block:',
      '',
      '===FILE: css/example.css===',
      '<the complete file>',
      '===END===',
      '',
      `Write ${wanted.length === 1 ? 'this one file' : `these ${wanted.length} files`} and nothing else: ${wanted.join(', ')}.`,
      'Every file must be COMPLETE and every brace closed. No ellipses, no "rest unchanged", no placeholder comments.',
      'Keep the header comment to four lines. The budget is better spent on rules than on prose.',
      pass.notes && !only ? 'After the last file add one more block: ===FILE: NOTES.md=== with what you changed and why, and anything in the specification you believe is wrong.' : ''
    ].filter(Boolean).join('\n');

    const replaced = (pass.replaces || []).map(n => current.css.find(f => f.name === n)).filter(Boolean);
    const user = [
      brief(doc, spec), '',
      'THE BUILD SPECIFICATION', digest(spec), '',
      'THE QUALITY REPORT ON THE GENERATED BUILD', qaLines(qa), '',
      files.length ? `WHAT YOU HAVE ALREADY WRITTEN — these exist; use them, do not restate them:\n${digestCss(files)}\n` : '',
      replaced.length ? `THE GENERATED FILE${replaced.length === 1 ? '' : 'S'} YOU ARE REPLACING (a working starting point, not a style to preserve):\n${replaced.map(f => `--- ${f.name} ---\n${f.contents.slice(0, 7000)}`).join('\n')}\n` : '',
      (!files.length && current.sample) ? `A REPRESENTATIVE PAGE, so you can see the markup your CSS has to style:\n${current.sample.slice(0, 7000)}\n` : '',
      (/js\/site\.js/.test(wanted.join(' ')) && current.js) ? `THE GENERATED SCRIPT:\n${current.js.slice(0, 3500)}\n` : '',
      attempt > 1 ? `YOUR PREVIOUS ATTEMPT AT ${wanted.join(', ')} WAS INCOMPLETE — it was cut off. Write it again, shorter, with every brace closed.` : '',
      'WRITE EXACTLY THESE FILES:',
      ...(only ? only.map(n => `  ${n}`) : pass.what)
    ].filter(Boolean).join('\n');

    const r = await llm.chat({
      model, system, user,
      maxTokens: 28000, effort: 'high', temperature: 0.3,
      budgetMs: budgetMs || Math.max(config.num('agent_budget_minutes'), 16) * 60000,
      onRetry: (n, why) => onLog(`    retry ${n} — ${why}`, 'warn')
    });
    usage = { in: usage.in + ((r.usage || {}).in || 0), out: usage.out + ((r.usage || {}).out || 0),
      cost: usage.cost + ((r.usage || {}).cost || 0) };
    truncated = truncated || !!r.truncated;
    const parsed = parseFiles(r.text, { allow: /^(css\/[\w.-]+\.css|js\/[\w.-]+\.js|NOTES\.md)$/ });
    for (const x of parsed.rejected) onLog(`    ignored ${x.name}: ${x.why}`, 'warn');
    if (!parsed.files.length) {
      const where = saveRaw(r.text, `engineer-${wanted[0].replace(/\W+/g, '-')}`);
      throw new Error(`nothing usable came back for ${wanted.join(', ')}${r.truncated ? ' (the reply was cut off)' : ''}`
        + ` — finish "${r.finish}", ${String(r.text || '').length} characters, saved at ${where}`);
    }
    return parsed.files;
  };

  for (const [i, pass] of SYSTEM_PASSES.entries()) {
    onLog(`  pass ${i + 1} of ${SYSTEM_PASSES.length}: ${pass.files.join(', ')}`);
    add(await ask(pass, null, 1));

    /* A file that did not arrive, or arrived cut off, is asked for again on its
       own. Shipping a stylesheet with an unclosed rule is how the first
       engineered build came out worse than the generated one. */
    let problems = checkPass(pass, files);
    for (let attempt = 2; problems.length && attempt <= 3; attempt++) {
      for (const p of problems) onLog(`    ${p.file} ${p.why} — asking again`, 'warn');
      add(await ask(pass, problems.map(p => p.file), attempt));
      problems = checkPass(pass, files);
    }
    if (problems.length) {
      throw new Error(`${problems.map(p => `${p.file} ${p.why}`).join('; ')} after three attempts — the generated folder is unchanged`);
    }
    onLog(`    ${pass.files.map(n => { const f = files.find(x => x.name === n); return `${n} (${Math.round(f.contents.length / 1024)} KB)`; }).join(', ')}`);
  }

  if (!files.some(f => /\.css$/.test(f.name))) throw new Error('the engineer returned no stylesheet');
  return { files, usage, model, provider, truncated };
}

// -------------------------------------------------------------- one page --
async function buildPage(doc, spec, page, systemFiles, generated, { onLog = () => {}, budgetMs }) {
  const model = models.modelFor('engineer');
  const classes = systemFiles.filter(f => /\.css$/.test(f.name))
    .map(f => `/* ${f.name} */\n${f.contents}`).join('\n').slice(0, 26000);

  const system = [
    ENGINEER.role, '',
    'You are writing ONE page of a site whose stylesheets you have already written.',
    'Use only the classes those stylesheets define. Do not add inline styles except for a per-instance',
    'custom property the specification calls for.', '',
    'OUTPUT FORMAT — this exactly, and nothing outside it:', '',
    `===FILE: ${sitegen.file(page.key)}===`,
    '<the complete HTML document>',
    '===END===', '',
    'The document must be complete, valid, and open correctly from the filesystem.'
  ].join('\n');

  const user = [
    brief(doc, spec), '',
    `THE PAGE: ${page.name}${page.status === 'new' ? ' (a page the live site does not have)' : ` — currently at ${page.url}`}`,
    `What the visitor wants here: ${page.intent}`,
    `The one action on it: ${page.primaryAction}`, '',
    'THE SECTIONS, in this order. The pattern, ground, width and density were decided by the art director',
    'and are not yours to change; the copy is the brand\'s own.',
    ...page.sections.slice().sort((a, b) => a.order - b.order).map((sec, i) => {
      const d = sitegen.directed(doc, page, sec);
      const kind = d.pattern || sitegen.patternOf(sec, i);
      const C = sitegen.copyOf(sec);
      const img = ((doc.images || {}).images || {})[`${page.key}/${sec.key}`];
      return [
        `${i + 1}. ${sec.name} — pattern "${kind}", ground "${d.ground || 'base'}", width "${d.width || 'contained'}", density "${d.space || 'normal'}"${d.emphasis || sitegen.momentOf(doc, page) === sec.key ? ', THE MOMENT OF THE PAGE' : ''}`,
        `   id: ${sec.key}`,
        `   heading: ${d.headline || C.headline || sec.name}`,
        (d.sub || C.sub) ? `   sub: ${d.sub || C.sub}` : '',
        (d.items || C.items || []).length ? `   items: ${(d.items || C.items).map(x => `"${x}"`).join(', ')}` : '',
        sitegen.readableProse(C.prose || sec.purpose).length ? `   prose: ${sitegen.readableProse(C.prose || sec.purpose).join(' ')}` : '',
        sec.linksTo.length ? `   links to: ${sec.linksTo.map(k => `${k} (${sitegen.file(k)})`).join(', ')}` : '',
        img ? `   image: src "img/${path.basename(img.file)}", alt "${img.alt}", credit "${img.title || 'Image'}${img.creator ? ` by ${img.creator}` : ''} · ${img.licenceName}"${img.sourceUrl ? `, link ${img.sourceUrl}` : ''}` : '   image: none — do not invent one',
        d.note ? `   art direction note: ${d.note}` : ''
      ].filter(Boolean).join('\n');
    }), '',
    'THE NAVIGATION, identical on every page:',
    `  wordmark "${doc.brand.name}" linking to index.html`,
    ...doc.nav.primary.map(x => `  "${x.label}" → ${sitegen.file(x.page)}${(doc.built && !doc.built.includes(x.page)) ? ' — NOT BUILT: render as text, not a link' : ''}`),
    doc.nav.cta ? `  the header action "${doc.nav.cta.label}" → ${sitegen.file(doc.nav.cta.page)}` : '',
    '',
    'THE FOOTER:',
    ...doc.nav.footer.map(g => `  ${g.group}: ${g.links.map(l => `${l.label} → ${sitegen.file(l.page)}`).join(', ')}`),
    'Photography credits must appear in the footer where any CC BY or CC BY-SA image is used on the page.',
    '',
    'THE MARKUP CONTRACTS for the patterns on this page:',
    '```json', JSON.stringify(Object.fromEntries(Object.entries(spec.patterns)
      .filter(([k]) => page.sections.some((sec, i) => (sitegen.directed(doc, page, sec).pattern || sitegen.patternOf(sec, i)) === k))), null, 1), '```', '',
    'THE STYLESHEETS YOU WROTE — use these classes:', '```css', classes, '```', '',
    'FOR REFERENCE, the generated version of this page. Its structure is a starting point, not a model:',
    '```html', (generated || '').slice(0, 11000), '```'
  ].filter(Boolean).join('\n');

  const r = await llm.chat({
    model, system, user,
    maxTokens: 20000, effort: 'high', temperature: 0.25,
    budgetMs: budgetMs || Math.max(config.num('agent_budget_minutes'), 15) * 60000,
    onRetry: (n, why) => onLog(`Build Engineer (${page.key}): retry ${n} — ${why}`, 'warn')
  });
  const { files, rejected } = parseFiles(r.text, { allow: new RegExp(`^${sitegen.file(page.key).replace('.', '\\.')}$`) });
  for (const x of rejected) onLog(`  ${page.key}: ignored ${x.name} — ${x.why}`, 'warn');
  if (!files.length) {
    const where = saveRaw(r.text, `engineer-${page.key}`);
    throw new Error(`no HTML came back for ${page.key}${r.truncated ? ' (the reply was cut off)' : ''} — raw reply at ${where}`);
  }
  return { file: files[0], usage: r.usage };
}

/* The repair round.
 *
 * A senior engineer does not hand over the first draft. They open it, resize
 * the window, find the navigation that will not collapse at 390px, and fix it.
 * This is that: the quality report goes back with the files most likely to be
 * responsible, and only the files that need changing come back.
 *
 * It is deliberately narrow. The engineer is not invited to redesign anything —
 * it is given a list of defects and the code that produced them.
 */
const LIKELY = {
  'horizontal-overflow': ['css/layout.css', 'css/sections.css'],
  'target-size': ['css/components.css', 'css/layout.css'],
  contrast: ['css/layout.css', 'css/components.css'],
  'font-size': ['css/base.css', 'css/components.css'],
  measure: ['css/base.css', 'css/layout.css'],
  'heading-h1': ['PAGE'], 'heading-order': ['PAGE'], 'landmark': ['PAGE'],
  'form-label': ['PAGE'], 'link-name': ['PAGE'], 'img-alt': ['PAGE'],
  'img-dimensions': ['PAGE'], 'duplicate-id': ['PAGE'], lang: ['PAGE'], title: ['PAGE']
};

async function repair(doc, spec, qa, files, pageFiles, { onLog = () => {}, budgetMs } = {}) {
  const model = models.modelFor('engineer');
  const errors = (qa.issues || []).filter(i => i.level === 'error');
  if (!errors.length) return { files: [], usage: {} };

  const suspects = new Set();
  let needsPages = false;
  for (const e of errors) {
    for (const f of (LIKELY[e.rule] || ['css/layout.css'])) {
      if (f === 'PAGE') needsPages = true; else suspects.add(f);
    }
  }
  const send = files.filter(f => suspects.has(f.name));
  const pages = needsPages ? pageFiles.slice(0, 2) : [];
  const allowed = [...suspects, ...pages.map(p => p.name)];

  const system = [
    ENGINEER.role, '',
    'You built this site. It has been opened in Chrome at 390px, 768px and 1440px and these defects were found.',
    'Fix them. Change as little as possible: do not restyle anything that is not implicated, and do not change',
    'any value the build specification states.', '',
    'OUTPUT FORMAT — this exactly, and nothing outside it:', '',
    '===FILE: css/example.css===',
    '<the complete corrected file>',
    '===END===', '',
    `Return only the files you actually changed, from: ${allowed.join(', ')}.`,
    'Each one complete, every brace closed. If a defect cannot be fixed without changing a specified value,',
    'leave it and add a ===FILE: NOTES.md=== block explaining why.'
  ].join('\n');

  const user = [
    `THE DEFECTS, measured in the browser:`,
    ...errors.map(e => `  [${e.rule}] ${e.detail}${e.where ? ` — ${e.where}` : ''} (at ${(e.widths || []).join('/')}px)`),
    ((qa.issues || []).filter(i => i.level === 'warn').length
      ? ['', 'And these warnings, if they can be fixed without risk:',
        ...(qa.issues || []).filter(i => i.level === 'warn').slice(0, 10)
          .map(w => `  [${w.rule}] ${w.detail}${w.where ? ` — ${w.where}` : ''}`)].join('\n')
      : ''),
    '',
    'THE VALUES YOU MAY NOT CHANGE:', digest(spec), '',
    'THE FILES:',
    ...send.map(f => `===CURRENT: ${f.name} ===\n${f.contents}`),
    ...pages.map(f => `===CURRENT: ${f.name} ===\n${f.contents.slice(0, 14000)}`)
  ].filter(Boolean).join('\n');

  onLog(`  repairing ${errors.length} defect${errors.length === 1 ? '' : 's'} in ${allowed.join(', ')}`);
  const r = await llm.chat({
    model, system, user,
    maxTokens: 28000, effort: 'high', temperature: 0.2,
    budgetMs: budgetMs || Math.max(config.num('agent_budget_minutes'), 16) * 60000,
    onRetry: (n, why) => onLog(`    retry ${n} — ${why}`, 'warn')
  });
  const allow = new RegExp(`^(${allowed.map(x => x.replace(/[.]/g, '\\.')).join('|')}|NOTES\\.md)$`);
  const parsed = parseFiles(r.text, { allow });
  for (const x of parsed.rejected) onLog(`    ignored ${x.name}: ${x.why}`, 'warn');
  // A repaired stylesheet that is cut off is worse than the one it replaces.
  const good = parsed.files.filter(f => {
    if (!/\.css$/.test(f.name) || balanced(f.contents)) return true;
    onLog(`    ${f.name} came back cut off — keeping the previous version`, 'warn');
    return false;
  });
  onLog(good.length ? `    rewrote ${good.map(f => f.name).join(', ')}` : '    nothing came back to apply', good.length ? 'info' : 'warn');
  return { files: good, usage: r.usage };
}

module.exports = { buildSystem, buildPage, repair, parseFiles, brief, qaLines, setRawDir, balanced, checkPass, digestCss, SYSTEM_PASSES, LIKELY };
