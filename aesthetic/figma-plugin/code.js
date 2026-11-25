/* Aesthetic+ — build this design.
 *
 * Reads the payload produced by lib/figmadoc.js and builds a real Figma file:
 * a page per website page, a 1440 desktop frame and a 390 phone frame on each,
 * every section as an auto-layout frame, text and colour styles created as
 * styles, the button and card as components, and ON_CLICK reactions so the
 * pages are clickable in presentation mode.
 *
 * Written against the plugin API as it stands, defensively: anything that a
 * particular Figma version or plan may not allow (variables, individual stroke
 * sides, async reactions) is attempted and then degraded, never fatal. A file
 * that builds with paint styles instead of variables is still the design; a
 * plugin that throws is not.
 */

figma.showUI(__html__, { width: 440, height: 600, title: 'Aesthetic+', themeColors: true });

const VERSION = '2.0';
let current = null;   // { cancelled } for the build in progress

const say = (text, bad) => figma.ui.postMessage({ type: 'log', text, bad: !!bad });

/* What the UI needs to introduce this file to Aesthetic+. fileKey is only
   exposed to development and private plugins; when it is missing the app still
   gets the file's name. */
function context() {
  let user = null;
  try { user = figma.currentUser ? figma.currentUser.name : null; } catch (e) { /* permission not granted */ }
  return { file: { name: figma.root.name, key: figma.fileKey || null }, user, version: VERSION };
}

figma.ui.onmessage = async msg => {
  if (!msg) return;
  if (msg.type === 'close') return figma.closePlugin();
  if (msg.type === 'hello') return figma.ui.postMessage({ type: 'context', context: context() });
  if (msg.type === 'store-get') {
    const value = await figma.clientStorage.getAsync(msg.key).catch(() => null);
    return figma.ui.postMessage({ type: 'store', key: msg.key, value });
  }
  if (msg.type === 'store-set') { await figma.clientStorage.setAsync(msg.key, msg.value).catch(() => {}); return; }
  if (msg.type === 'cancel') { if (current) current.cancelled = true; return; }
  if (msg.type === 'resize') { figma.ui.resize(440, Math.max(360, Math.min(820, msg.height || 600))); return; }
  if (msg.type !== 'build') return;
  current = { cancelled: false };
  try {
    const result = await build(msg.payload, { images: msg.images || {}, replace: msg.replace !== false, state: current });
    figma.ui.postMessage({ type: 'done', text: result.text, result: Object.assign({}, result, { file: context().file }) });
    figma.notify('Aesthetic+ built ' + result.text);
  } catch (e) {
    console.error(e);
    const text = String((e && e.message) || e);
    figma.ui.postMessage({ type: 'fail', text });
    figma.notify('Build failed: ' + text, { error: true });
  } finally { current = null; }
};

// ------------------------------------------------------------------ colour --
function rgb(h) {
  let s = String(h || '').trim().replace('#', '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (s.length === 8) s = s.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(s)) s = '888888';
  return { r: parseInt(s.slice(0, 2), 16) / 255, g: parseInt(s.slice(2, 4), 16) / 255, b: parseInt(s.slice(4, 6), 16) / 255 };
}
const solid = h => [{ type: 'SOLID', color: rgb(h) }];

// ------------------------------------------------------------------- fonts --
/* Figma needs the exact family AND style name, and the family the client chose
   may simply not be installed. Each weight is tried against the real family,
   then against Inter, and the result is remembered so a 300-node page does not
   make 300 failed load attempts. */
const WEIGHT = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium',
  600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
const ALT = { SemiBold: ['Semi Bold', 'Demi Bold', 'DemiBold', 'Medium', 'Bold'], ExtraBold: ['Extra Bold', 'Black', 'Bold'],
  ExtraLight: ['Extra Light', 'Light', 'Thin'], Medium: ['Regular', 'SemiBold'], Light: ['Regular'],
  Regular: ['Book', 'Normal'], Bold: ['SemiBold', 'Black'], Thin: ['ExtraLight', 'Light'], Black: ['ExtraBold', 'Bold'] };
const fontCache = {};
const missing = {};

async function font(family, weight) {
  const want = WEIGHT[Math.round((Number(weight) || 400) / 100) * 100] || 'Regular';
  const key = family + '|' + want;
  if (fontCache[key]) return fontCache[key];
  const families = [family, 'Inter'];
  for (const fam of families) {
    if (!fam) continue;
    for (const style of [want].concat(ALT[want] || [], ['Regular'])) {
      try {
        await figma.loadFontAsync({ family: fam, style });
        if (fam !== family) missing[family] = true;
        fontCache[key] = { family: fam, style };
        return fontCache[key];
      } catch (e) { /* next */ }
    }
  }
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  fontCache[key] = { family: 'Inter', style: 'Regular' };
  return fontCache[key];
}

// ------------------------------------------------------------------ layout --
function applyBox(node, spec, parentDir) {
  if (spec.fill) node.fills = solid(spec.fill);
  else if (spec.fill === null) node.fills = [];
  if (spec.gradient) {
    node.fills = [{ type: 'GRADIENT_LINEAR',
      gradientTransform: [[0.82, 0.57, -0.2], [-0.57, 0.82, 0.3]],
      gradientStops: [{ position: 0, color: Object.assign({}, rgb(spec.gradient[0]), { a: 1 }) },
        { position: 1, color: Object.assign({}, rgb(spec.gradient[1]), { a: 1 }) }] }];
  }
  if (spec.radius != null) node.cornerRadius = spec.radius;
  if (spec.opacity != null) node.opacity = spec.opacity;
  if (spec.stroke) {
    node.strokes = solid(spec.stroke);
    node.strokeWeight = spec.strokeWidth || 1;
    node.strokeAlign = 'INSIDE';
  }
  // A rule on one side only. Older editors reject the per-side weights, in
  // which case the rule is simply not drawn rather than the build stopping.
  for (const [k, side] of [['borderTop', 'Top'], ['borderBottom', 'Bottom']]) {
    if (!spec[k]) continue;
    try {
      node.strokes = solid(spec[k]);
      node.strokeAlign = 'INSIDE';
      node.strokeTopWeight = side === 'Top' ? 1 : 0;
      node.strokeBottomWeight = side === 'Bottom' ? 1 : 0;
      node.strokeLeftWeight = 0; node.strokeRightWeight = 0;
    } catch (e) { node.strokes = []; }
  }
  // Width: 'fill' means fill the parent — which is layoutAlign on the cross
  // axis and layoutGrow on the main axis, and they are not interchangeable.
  if (spec.w === 'fill') {
    if (parentDir === 'h') { node.layoutGrow = 1; node.layoutAlign = 'INHERIT'; }
    else node.layoutAlign = 'STRETCH';
  } else if (typeof spec.w === 'number') {
    try { node.resize(spec.w, Math.max(1, node.height || 1)); } catch (e) { /* text sizes itself */ }
    if (node.type === 'FRAME') node.counterAxisSizingMode = 'FIXED';
  }
  if (typeof spec.h === 'number' && node.type !== 'TEXT') {
    try { node.resize(Math.max(1, node.width || 1), spec.h); } catch (e) { /* ignore */ }
    if (node.type === 'FRAME') node.primaryAxisSizingMode = 'FIXED';
  }
  if (spec.selfAlign === 'center') node.layoutAlign = 'INHERIT';
}

async function makeText(spec, styles, S, parentDir) {
  const st = styles.text[spec.style] || {};
  const fam = st.family || S.fonts.body;
  const f = await font(fam, st.weight || 400);
  const t = figma.createText();
  t.fontName = f;
  t.characters = String(spec.chars == null ? '' : spec.chars);
  t.fontSize = spec.size || st.size || 16;
  if (st.lineHeight) t.lineHeight = { value: Math.round(st.lineHeight * 100), unit: 'PERCENT' };
  if (st.tracking) t.letterSpacing = { value: Math.round(st.tracking * 100), unit: 'PERCENT' };
  if (st.case) t.textCase = String(st.case).toUpperCase() === 'UPPER' ? 'UPPER' : 'ORIGINAL';
  if (spec.align === 'center') t.textAlignHorizontal = 'CENTER';
  t.fills = solid(spec.color || S.colour.ink);
  t.name = String(spec.chars || spec.style).slice(0, 40) || spec.style;
  if (styles.textStyleIds && styles.textStyleIds[spec.style]) {
    try { await t.setTextStyleIdAsync(styles.textStyleIds[spec.style]); }
    catch (e) { try { t.textStyleId = styles.textStyleIds[spec.style]; } catch (e2) { /* keep local */ } }
  }
  if (typeof spec.maxWidth === 'number') { t.textAutoResize = 'HEIGHT'; try { t.resize(spec.maxWidth, t.height); } catch (e) { /* ignore */ } }
  else if (spec.w === 'hug' || typeof spec.w === 'number') t.textAutoResize = 'WIDTH_AND_HEIGHT';
  else t.textAutoResize = 'HEIGHT';
  applyBox(t, spec, parentDir);
  return t;
}

/* One Figma image per picture, however many frames use it (every section is
   drawn twice — desktop and phone). */
function imageHash(ctx, file) {
  if (ctx.hashes[file] !== undefined) return ctx.hashes[file];
  let hash = null;
  const bytes = ctx.images[file];
  if (bytes && bytes.length) {
    try { hash = figma.createImage(bytes).hash; } catch (e) { hash = null; }
  }
  ctx.hashes[file] = hash;
  return hash;
}

async function makeNode(spec, ctx, parentDir) {
  const { styles, S, comps } = ctx;
  if (spec.t === 'text') return makeText(spec, styles, S, parentDir);

  if (spec.t === 'button') {
    const inst = comps.button ? instanceOf(comps.button, spec.variant) : null;
    if (inst) {
      await setInstanceLabel(inst, spec.label, S, styles);
      applyBox(inst, { w: 'hug' }, parentDir);
      if (spec.link) ctx.links.push({ node: inst, page: spec.link });
      return inst;
    }
    return buttonFrame(spec, ctx, parentDir);
  }

  if (spec.t === 'card') {
    const f = figma.createFrame();
    f.name = spec.name || 'Card';
    f.layoutMode = 'VERTICAL';
    f.itemSpacing = S.space * 1.6;
    f.paddingTop = f.paddingBottom = f.paddingLeft = f.paddingRight = 32;
    f.primaryAxisSizingMode = 'AUTO';
    f.counterAxisSizingMode = 'AUTO';
    f.cornerRadius = S.radius;
    f.fills = solid(S.colour.raised);
    f.strokes = solid(S.colour.line);
    f.strokeWeight = 1;
    f.appendChild(await makeText({ style: 'eyebrow', chars: spec.index, color: S.colour.accent, w: 'hug' }, styles, S, 'v'));
    f.appendChild(await makeText({ style: 'heading-3', chars: spec.title, color: S.colour.ink, w: 'fill' }, styles, S, 'v'));
    f.appendChild(await makeText({ style: 'body', chars: spec.body, color: S.colour.muted, w: 'fill' }, styles, S, 'v'));
    applyBox(f, spec, parentDir);
    return f;
  }

  if (spec.t === 'rect') {
    const r = figma.createRectangle();
    r.name = spec.name || 'Rectangle';
    r.resize(typeof spec.w === 'number' ? spec.w : 100, typeof spec.h === 'number' ? spec.h : 100);
    applyBox(r, spec, parentDir);
    if (spec.plate) r.name = 'Art direction plate — replace with photography';
    // The section's photograph, when the app sent it. The plate's gradient is
    // already painted underneath as the fallback, so a picture that cannot be
    // decoded leaves the design intact rather than a hole in it.
    if (spec.image) {
      const hash = imageHash(ctx, spec.image);
      if (hash) {
        r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
        r.name = 'Photo — ' + String(spec.credit || spec.alt || spec.image).slice(0, 80);
        try { r.setPluginData('alt', String(spec.alt || '')); r.setPluginData('credit', String(spec.credit || '')); } catch (e) { /* ignore */ }
        ctx.photos.used++;
      } else {
        r.name = 'Art direction plate — replace with photography';
        ctx.photos.missing++;
      }
    }
    return r;
  }

  // frame
  const f = figma.createFrame();
  f.name = spec.name || 'Frame';
  f.layoutMode = spec.dir === 'h' ? 'HORIZONTAL' : 'VERTICAL';
  f.itemSpacing = spec.gap || 0;
  const pad = spec.padding || [0, 0, 0, 0];
  f.paddingTop = pad[0] || 0; f.paddingRight = pad[1] || 0;
  f.paddingBottom = pad[2] || 0; f.paddingLeft = pad[3] || 0;
  f.primaryAxisSizingMode = 'AUTO';
  f.counterAxisSizingMode = 'AUTO';
  f.fills = spec.fill ? solid(spec.fill) : [];
  f.clipsContent = false;
  if (spec.align === 'center') f.counterAxisAlignItems = 'CENTER';
  else if (spec.align === 'start') f.counterAxisAlignItems = 'MIN';
  applyBox(f, spec, parentDir);
  for (const child of (spec.children || [])) {
    const node = await makeNode(child, ctx, spec.dir === 'h' ? 'h' : 'v');
    f.appendChild(node);
    // appendChild can reset sizing, so the child's own rules are re-applied.
    applyBox(node, child, spec.dir === 'h' ? 'h' : 'v');
    if (spec.align === 'stretch') node.layoutAlign = 'STRETCH';
    if (child.link) ctx.links.push({ node, page: child.link });
  }
  // A container that must sit centred in a full-width band.
  if (spec.selfAlign === 'center') { f.layoutAlign = 'INHERIT'; }
  return f;
}

async function buttonFrame(spec, ctx, parentDir) {
  const { styles, S } = ctx;
  const f = figma.createFrame();
  f.name = spec.name || 'Button';
  f.layoutMode = 'HORIZONTAL';
  f.counterAxisAlignItems = 'CENTER';
  f.primaryAxisAlignItems = 'CENTER';
  f.paddingLeft = f.paddingRight = spec.padX || 24;
  f.primaryAxisSizingMode = 'AUTO';
  f.counterAxisSizingMode = 'FIXED';
  f.cornerRadius = spec.radius || 8;
  const v = String(spec.variant || 'primary').toLowerCase();
  if (/second|outline|ghost|stroke/.test(v)) { f.fills = []; f.strokes = solid(S.colour.line); f.strokeWeight = 1.5; }
  else if (/quiet|text|link|tertiary/.test(v)) { f.fills = []; f.paddingLeft = f.paddingRight = 2; }
  else f.fills = solid(S.colour.accent);
  const label = await makeText({ style: 'button', chars: spec.label,
    color: /second|outline|ghost|stroke/.test(v) ? S.colour.ink : /quiet|text|link/.test(v) ? S.colour.accent : S.colour.accentInk,
    w: 'hug' }, styles, S, 'h');
  f.appendChild(label);
  f.resize(Math.max(f.width, label.width + (f.paddingLeft + f.paddingRight)), spec.h || S.button.height);
  applyBox(f, { w: 'hug' }, parentDir);
  if (spec.link) ctx.links.push({ node: f, page: spec.link });
  return f;
}

function instanceOf(set, variant) {
  try {
    if (set.type === 'COMPONENT_SET') {
      const want = String(variant || 'primary').toLowerCase();
      const child = set.children.find(c => String(c.name).toLowerCase().indexOf(want) >= 0) || set.children[0];
      return child.createInstance();
    }
    return set.createInstance();
  } catch (e) { return null; }
}

async function setInstanceLabel(inst, label, S, styles) {
  try {
    const t = inst.findOne(n => n.type === 'TEXT');
    if (!t) return;
    await figma.loadFontAsync(t.fontName);
    t.characters = String(label || '');
  } catch (e) { /* the instance keeps its default label */ }
}

// ------------------------------------------------------------ styles/comps --
async function makeStyles(payload) {
  const out = { text: {}, textStyleIds: {}, colour: {} };
  for (const t of payload.styles.text) out.text[t.key] = t;

  /* Styles are matched by name and updated, so pushing the same design twice
     leaves one "Colour/accent", not two — and a changed choice in the app
     changes the existing style everywhere it is used. */
  let paintStyles = [], textStyles = [];
  try { paintStyles = await figma.getLocalPaintStylesAsync(); } catch (e) { /* older editor */ }
  try { textStyles = await figma.getLocalTextStylesAsync(); } catch (e) { /* older editor */ }
  let updated = 0;

  for (const c of payload.styles.colour) {
    try {
      let st = paintStyles.find(x => x.name === c.name);
      if (st) updated++; else { st = figma.createPaintStyle(); st.name = c.name; }
      st.paints = solid(c.value);
      st.description = c.use || '';
      out.colour[c.key] = st.id;
    } catch (e) { /* styles unavailable — the raw fills still carry the design */ }
  }
  for (const t of payload.styles.text) {
    try {
      const f = await font(t.family, t.weight);
      let st = textStyles.find(x => x.name === t.name);
      if (st) updated++; else { st = figma.createTextStyle(); st.name = t.name; }
      st.fontName = f;
      st.fontSize = t.size;
      if (t.lineHeight) st.lineHeight = { value: Math.round(t.lineHeight * 100), unit: 'PERCENT' };
      if (t.tracking) st.letterSpacing = { value: Math.round(t.tracking * 100), unit: 'PERCENT' };
      st.textCase = t.case ? 'UPPER' : 'ORIGINAL';
      out.textStyleIds[t.key] = st.id;
    } catch (e) { /* local text properties still carry the design */ }
  }

  // Variables, where this editor and plan allow them — reused by name too.
  try {
    const name = 'Aesthetic+ / ' + payload.meta.brand;
    const colls = await figma.variables.getLocalVariableCollectionsAsync();
    const coll = colls.find(c => c.name === name) || figma.variables.createVariableCollection(name);
    const mode = coll.modes[0].modeId;
    const existing = await figma.variables.getLocalVariablesAsync('COLOR');
    for (const c of payload.styles.colour) {
      let v = existing.find(x => x.variableCollectionId === coll.id && x.name === c.key);
      if (!v) v = figma.variables.createVariable(c.key, coll, 'COLOR');
      v.setValueForMode(mode, rgb(c.value));
      v.description = c.use || '';
    }
    say('Colour variables and ' + payload.styles.text.length + ' text styles ready' + (updated ? ' (' + updated + ' existing styles updated, none duplicated)' : '') + '.');
  } catch (e) {
    say('Colour variables are not available here — paint styles carry the colours instead.');
  }
  return out;
}

/* Pages from an earlier push of the same study, so a re-push replaces rather
   than piles up. Only pages this plugin made AND tagged with this study are
   ever removed; anything a designer made by hand is untouched. */
async function removePrevious(runId) {
  const doomed = figma.root.children.filter(pg => {
    try { return pg.getPluginData('ap-run') === String(runId); } catch (e) { return false; }
  });
  if (!doomed.length) return 0;
  // A file must always keep one page, and the current page cannot be removed.
  const keep = figma.root.children.find(pg => doomed.indexOf(pg) < 0);
  let holder = keep;
  if (!holder) { holder = figma.createPage(); holder.name = 'Page 1'; }
  if (doomed.indexOf(figma.currentPage) >= 0) await figma.setCurrentPageAsync(holder);
  for (const pg of doomed) { try { pg.remove(); } catch (e) { /* locked or in use */ } }
  return doomed.length;
}

function tag(page, runId, key) {
  try { page.setPluginData('ap-run', String(runId)); page.setPluginData('ap-page', String(key || '')); } catch (e) { /* ignore */ }
}

async function makeComponents(payload, styles, S, page) {
  const comps = {};
  try {
    const variants = (payload.components.button.variants || ['primary', 'secondary']).slice(0, 4);
    const made = [];
    let x = 0;
    for (const v of variants) {
      const ctx = { styles, S, comps: {}, links: [], images: {}, hashes: {}, photos: { used: 0, missing: 0 } };
      const f = await buttonFrame({ variant: v, label: 'Button', padX: payload.components.button.padX,
        radius: payload.components.button.radius, h: payload.components.button.height, name: 'Button' }, ctx, 'v');
      page.appendChild(f);
      const c = figma.createComponentFromNode(f);
      c.name = 'Variant=' + v;
      c.x = x; c.y = 0; x += 220;
      made.push(c);
    }
    if (made.length > 1) {
      const set = figma.combineAsVariants(made, page);
      set.name = 'Button';
      set.x = 0; set.y = 0;
      comps.button = set;
    } else if (made.length === 1) { made[0].name = 'Button'; comps.button = made[0]; }
  } catch (e) {
    say('Could not build the button component (' + String(e.message || e).slice(0, 80) + ') — buttons are drawn as frames.');
  }
  return comps;
}

// ------------------------------------------------------------------- build --
async function build(payload, opts) {
  opts = opts || {};
  // A hand-written payload may leave out the optional parts.
  payload.flows = payload.flows || [];
  payload.coverNotes = payload.coverNotes || {};
  payload.meta = Object.assign({ brand: 'Untitled', sections: 0, generatedAt: new Date().toISOString() }, payload.meta);
  payload.components = payload.components || {};
  payload.components.button = Object.assign({ variants: ['primary', 'secondary'], height: 48, padX: 24, radius: 8 }, payload.components.button);
  const S = payload.system;
  const runId = (payload.meta && payload.meta.runId) || 'x';
  const images = opts.images || {};
  const hashes = {};
  const photos = { used: 0, missing: 0 };
  const stop = () => { if (opts.state && opts.state.cancelled) throw new Error('Cancelled from Aesthetic+.'); };
  if (opts.replace) {
    const n = await removePrevious(runId);
    if (n) say('Replaced <b>' + n + '</b> page' + (n === 1 ? '' : 's') + ' from the previous push of this study.');
  }
  say('Loading typefaces…');
  await font(S.fonts.display, 700);
  await font(S.fonts.body, 400);
  if (Object.keys(missing).length) {
    say('Not installed here: <b>' + Object.keys(missing).join(', ') + '</b> — Inter was substituted. Install the typeface and the styles will pick it up.', true);
  }

  const styles = await makeStyles(payload);

  // Everything is built on new pages; nothing existing in the file is touched.
  const sysPage = figma.createPage();
  sysPage.name = '◆ Design system';
  tag(sysPage, runId, '_system');
  const comps = await makeComponents(payload, styles, S, sysPage);
  await systemSheet(payload, styles, S, sysPage, comps);

  const links = [];
  const frameOfPage = {};
  const madePages = [];
  let built = 0;

  for (const p of payload.pages) {
    stop();
    const page = figma.createPage();
    page.name = (p.status === 'new' ? '＋ ' : '') + p.name;
    tag(page, runId, p.key);
    madePages.push({ key: p.key, name: p.name, page });
    let x = 0;
    for (const spec of p.frames) {
      stop();
      const ctx = { styles, S, comps, links, images, hashes, photos };
      const frame = figma.createFrame();
      frame.name = spec.name;
      frame.layoutMode = 'VERTICAL';
      frame.itemSpacing = 0;
      frame.primaryAxisSizingMode = 'AUTO';
      frame.counterAxisSizingMode = 'FIXED';
      frame.resize(spec.width, 900);
      frame.fills = solid(S.colour.surface);
      frame.clipsContent = true;
      frame.x = x; frame.y = 0;
      x += spec.width + 160;
      page.appendChild(frame);
      for (const child of spec.children) {
        const node = await makeNode(child, ctx, 'v');
        frame.appendChild(node);
        node.layoutAlign = 'STRETCH';
      }
      if (spec.device === 'desktop') frameOfPage[p.key] = frame;
      built++;
      say('Built <b>' + spec.name + '</b>');
    }
    try { page.flowStartingPoints = [{ nodeId: (frameOfPage[p.key] || page.children[0]).id, name: p.name }]; }
    catch (e) { /* not fatal */ }
  }

  // The prototype. Every nav item, every button and every section link that
  // named a page becomes a real ON_CLICK navigation, which is what makes the
  // file clickable rather than a set of pictures.
  let wired = 0;
  for (const l of links) {
    const dest = frameOfPage[l.page];
    if (!dest || !l.node) continue;
    const reaction = { trigger: { type: 'ON_CLICK' },
      action: { type: 'NODE', destinationId: dest.id, navigation: 'NAVIGATE',
        transition: { type: 'SMART_ANIMATE', easing: { type: 'EASE_OUT' }, duration: Math.min(0.6, (S.motion.ms || 400) / 1000) },
        preserveScrollPosition: false, resetVideoPosition: false } };
    try {
      if (l.node.setReactionsAsync) await l.node.setReactionsAsync([reaction]);
      else l.node.reactions = [reaction];
      wired++;
    } catch (e) { /* a node that cannot carry a reaction is left as it is */ }
  }
  say('Wired <b>' + wired + '</b> clickable links.');

  if (photos.used || photos.missing) {
    say('Placed <b>' + photos.used + '</b> photographs' + (photos.missing ? ' — ' + photos.missing + ' could not be loaded and kept their plates' : '') + '.', !!photos.missing);
  }

  const cover = await coverPage(payload, styles, S);
  tag(cover, runId, '_cover');
  try { await figma.setCurrentPageAsync(cover); } catch (e) { /* ignore */ }
  try { figma.viewport.scrollAndZoomIntoView(cover.children); } catch (e) { /* ignore */ }
  const text = built + ' frames across ' + payload.pages.length + ' pages, ' + wired + ' links wired, ' + photos.used + ' photos.';
  return {
    text,
    counts: { frames: built, pages: payload.pages.length, links: wired, photos: photos.used },
    pages: [{ key: '_cover', name: 'Cover', nodeId: cover.id }, { key: '_system', name: 'Design system', nodeId: sysPage.id }]
      .concat(madePages.map(m => ({ key: m.key, name: m.name, nodeId: (frameOfPage[m.key] || m.page).id })))
  };
}

/* The page a designer opens first: what was chosen, and why the file looks the
   way it does. A design file that does not say what it is gets argued about. */
async function coverPage(payload, styles, S) {
  const page = figma.createPage();
  page.name = '● Cover';
  figma.root.insertChild(0, page);
  const ctx = { styles, S, comps: {}, links: [], images: {}, hashes: {}, photos: { used: 0, missing: 0 } };
  const rows = [];
  rows.push({ t: 'text', style: 'eyebrow', chars: (payload.meta.category || '') + ' · design concept', color: S.colour.accent, w: 'hug' });
  rows.push({ t: 'text', style: 'display-1', chars: payload.meta.brand, color: S.colour.ink, maxWidth: 1000 });
  rows.push({ t: 'text', style: 'lede', chars: payload.pages.length + ' pages, ' + payload.meta.sections
    + ' sections, built from the option chosen for each aspect. Generated by Aesthetic+ on '
    + String(payload.meta.generatedAt).slice(0, 10) + '.', color: S.colour.muted, maxWidth: 820 });
  if (payload.coverNotes.principle) {
    rows.push({ t: 'rect', name: 'rule', w: 'fill', h: 1, fill: S.colour.line });
    rows.push({ t: 'text', style: 'eyebrow', chars: 'The principle', color: S.colour.muted, w: 'hug' });
    rows.push({ t: 'text', style: 'heading-3', chars: payload.coverNotes.principle, color: S.colour.ink, maxWidth: 900 });
  }
  if ((payload.coverNotes.directedBy || []).length) {
    rows.push({ t: 'text', style: 'small', chars: 'Art-directed by ' + payload.coverNotes.directedBy.join(' and '), color: S.colour.muted, maxWidth: 900 });
  }
  rows.push({ t: 'rect', name: 'rule', w: 'fill', h: 1, fill: S.colour.line });
  for (const line of (payload.coverNotes.system || [])) {
    rows.push({ t: 'text', style: 'body', chars: line, color: S.colour.ink, maxWidth: 980 });
  }
  if ((payload.coverNotes.newPages || []).length) {
    rows.push({ t: 'rect', name: 'rule', w: 'fill', h: 1, fill: S.colour.line });
    rows.push({ t: 'text', style: 'small', chars: 'Pages the site does not have yet: ' + payload.coverNotes.newPages.join(', '), color: S.colour.muted, maxWidth: 980 });
  }
  for (const f of (payload.coverNotes.fallbacks || [])) {
    rows.push({ t: 'text', style: 'small', chars: f, color: S.colour.muted, maxWidth: 980 });
  }
  if ((payload.flows || []).length) {
    rows.push({ t: 'rect', name: 'rule', w: 'fill', h: 1, fill: S.colour.line });
    rows.push({ t: 'text', style: 'eyebrow', chars: 'Visitor journeys', color: S.colour.muted, w: 'hug' });
    for (const fl of payload.flows) rows.push({ t: 'text', style: 'body', chars: fl.name + ': ' + fl.steps.join('  →  '), color: S.colour.ink, maxWidth: 980 });
  }
  const frame = await makeNode({ t: 'frame', name: 'Cover', dir: 'v', gap: 18, w: 1200,
    padding: [96, 96, 96, 96], fill: S.colour.surface, children: rows }, ctx, 'v');
  page.appendChild(frame);
  frame.x = 0; frame.y = 0;
  return page;
}

/* The design system, drawn: the type ramp at its real sizes, the colour roles
   as swatches with their values, and the button component in every variant. */
async function systemSheet(payload, styles, S, page, comps) {
  const ctx = { styles, S, comps, links: [], images: {}, hashes: {}, photos: { used: 0, missing: 0 } };
  const typeRows = payload.styles.text.map(t => ({ t: 'frame', name: t.name, dir: 'h', gap: 32, w: 'fill', align: 'center', children: [
    { t: 'text', style: 'small', chars: t.key, color: S.colour.muted, w: 180 },
    { t: 'text', style: t.key, chars: t.size >= 40 ? payload.meta.brand : 'The quick brown fox jumps over the lazy dog', color: S.colour.ink, maxWidth: 820 },
    { t: 'text', style: 'small', chars: t.size + '/' + t.weight, color: S.colour.muted, w: 90 }
  ] }));
  const swatches = payload.styles.colour.map(c => ({ t: 'frame', name: c.name, dir: 'v', gap: 10, w: 180, children: [
    { t: 'rect', name: c.key, w: 180, h: 110, radius: S.radius, fill: c.value, stroke: S.colour.line },
    { t: 'text', style: 'small', chars: c.key, color: S.colour.ink, w: 'fill' },
    { t: 'text', style: 'small', chars: c.value, color: S.colour.muted, w: 'fill' }
  ] }));
  const buttons = (payload.components.button.variants || []).map(v =>
    ({ t: 'button', variant: v, label: v, padX: payload.components.button.padX,
      radius: payload.components.button.radius, h: payload.components.button.height, name: 'Button / ' + v }));

  const frame = await makeNode({ t: 'frame', name: 'Design system', dir: 'v', gap: 56, w: 1400,
    padding: [96, 96, 96, 96], fill: S.colour.surface, children: [
      { t: 'text', style: 'heading-2', chars: 'Design system', color: S.colour.ink, maxWidth: 900 },
      { t: 'text', style: 'eyebrow', chars: 'Type ramp', color: S.colour.muted, w: 'hug' },
      { t: 'frame', name: 'Type', dir: 'v', gap: 22, w: 'fill', children: typeRows },
      { t: 'text', style: 'eyebrow', chars: 'Colour roles', color: S.colour.muted, w: 'hug' },
      { t: 'frame', name: 'Colour', dir: 'h', gap: 18, w: 'fill', children: swatches },
      { t: 'text', style: 'eyebrow', chars: 'Buttons', color: S.colour.muted, w: 'hug' },
      { t: 'frame', name: 'Buttons', dir: 'h', gap: 18, w: 'fill', align: 'center', children: buttons }
    ] }, ctx, 'v');
  page.appendChild(frame);
  frame.x = 0; frame.y = 240;
}
