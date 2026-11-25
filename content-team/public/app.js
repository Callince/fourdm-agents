// Content - Team — SPA front end. Talks to the zero-dependency Node API.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = async (m, url, body) => {
  const r = await fetch(url, {
    method: m,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status}`);
  return data;
};

let SKILLS = [], PIPELINE = [];
// The eight Content workflows and their own forms, plus the option lists for the
// content specification. Loaded once at boot from /api/content-options.
let CONTENT = { types: [], shared: [], surfaces: [], cms: [], locales: [], reading_levels: [], page_types: [], work_types: [] };
// Which workflow the brief is currently on. It selects the writer agent, so it
// also decides which form is rendered and which chain the network runs.
let CONTENT_TYPE = 'blog';
let currentId = null, autofillModel = null, HEALTH = {};
// id → display name, built from the options the server sends with each agent.
let MODEL_NAMES = {};

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}
const isOpen = m => String(m || '').includes('/');
// Open models badge teal, the Anthropic deep-research option purple, so the two
// provider paths stay visually distinct at a glance.
const modelClass = m => isOpen(m) ? 'open' : 'opus';
const modelShort = m => MODEL_NAMES[m] || String(m || '').split('/').pop().replace(/-/g, ' ');
function indexModelNames(list) {
  for (const a of list || []) for (const o of (a.options || [])) MODEL_NAMES[o.id] = o.name;
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// A grouped <select> of an agent's models: the five frontier deep-research
// options first (default is the strongest general match), Anthropic last. The
// option's title carries its context window, output ceiling and price, so the
// trade-off is visible at the point of choosing.
/* Price every option in the dropdown.

   A model choice is a spending decision, and it was being made blind — the names
   gave no clue that one option cost ten times another for the same run. The
   figure is what this app's own workload costs on that model: 120k tokens in,
   30k out, measured from real runs. Cheapest first, premium marked. */
const RUN_IN = 120000, RUN_OUT = 30000;
const runCost = o => (o && o.usd) ? (o.usd[0] * RUN_IN + o.usd[1] * RUN_OUT) / 1e6 : null;

function modelOptionsHTML(options, selected) {
  const group = (label, kind) => {
    const items = (options || []).filter(o => o.kind === kind);
    if (!items.length) return '';
    return `<optgroup label="${esc(label)}">${items.map(o => {
      const c = runCost(o);
      const price = c === null ? '' : ` — $${c.toFixed(2)}/run`;
      const tag = o.premium ? ' ⚠' : '';
      return `<option value="${esc(o.id)}" ${o.id === selected ? 'selected' : ''} title="${esc(o.note || '')}">${esc(o.name)}${price}${tag}</option>`;
    }).join('')}</optgroup>`;
  };
  return group('Deep research — cheapest capable first', 'frontier') + group('Anthropic', 'anthropic');
}

// ---- boot -------------------------------------------------------------------
async function boot() {
  setTimeout(() => {
    $('#splash').classList.add('gone');
    $('#appbar').classList.remove('hidden');
    $('#app').classList.remove('hidden');
  }, 1200);

  const [health, skills, pipeline, contentOpts] = await Promise.all([
    api('GET', '/api/health').catch(() => ({})),
    api('GET', '/api/skills').catch(() => []),
    api('GET', '/api/pipeline').catch(() => []),
    api('GET', '/api/content-options').catch(() => ({ types: [], shared: [], surfaces: [], cms: [], locales: [], reading_levels: [] }))
  ]);
  SKILLS = skills; PIPELINE = pipeline; CONTENT = contentOpts; HEALTH = health;
  indexModelNames(PIPELINE);
  renderHealth(health);
  renderContentTypes();
  renderSpec();
  renderWorkflowForm();
  renderSkills();
  renderPipeline();
  await Promise.all([loadBrands(), loadRecent()]);
}

function renderHealth(h) {
  HEALTH = h;
  const onO = h.openrouter === 'connected';
  $('#pill-open').classList.toggle('on', onO);
  $('#pill-open-txt').textContent = onO ? 'Open models ready' : 'No OpenRouter key';
  const onA = h.anthropic === 'connected';
  $('#pill-anthropic').classList.toggle('on', onA);
  $('#pill-anthropic-txt').textContent = onA ? 'Anthropic ready' : 'No Anthropic key';
  // One pill for the whole data layer: it names which connectors are live, so a
  // run that quietly had no SEO data can never be mistaken for a grounded one.
  const d = h.data || {};
  const live = Object.entries(d).filter(([, v]) => v).map(([k]) => LABEL[k] || k);
  $('#pill-data').classList.toggle('on', live.length > 0);
  $('#pill-data-txt').textContent = live.length ? live.join(' · ') : 'No connectors';
  $('#pill-data').title = live.length
    ? `Live: ${live.join(', ')}`
    : 'No SEO connectors configured — agents will run on the brief and research alone.';
}
const LABEL = {
  apify: 'Apify', dataforseo: 'DataForSEO', ahrefs: 'Ahrefs',
  semrush: 'Semrush', windsor: 'GSC/GA4', wordpress: 'WordPress'
};

/* ---- the workflow picker ----------------------------------------------------

   Eight cards, one per Content-group workflow. Choosing one is the single most
   consequential control on the page: it selects the writer agent, and therefore
   the prompt that produces the deliverable, the form the user fills in, and the
   chain the network runs. */
function renderContentTypes() {
  $('#content-types').innerHTML = (CONTENT.types || []).map(t => `
    <label class="type" data-id="${esc(t.id)}">
      <input type="radio" name="content_type" value="${esc(t.id)}"${t.id === CONTENT_TYPE ? ' checked' : ''}>
      <span class="t-name">${esc(t.name)}</span>
      <span class="t-note">${esc(t.note)}</span>
    </label>`).join('');
  $$('#content-types .type').forEach(el => {
    const rb = $('input', el);
    el.classList.toggle('on', rb.checked);
    rb.addEventListener('change', () => {
      CONTENT_TYPE = rb.value;
      $$('#content-types .type').forEach(x => x.classList.toggle('on', $('input', x).checked));
      // Re-render the form to this workflow's own fields, preserving anything
      // already typed that the new workflow also asks for. Switching from a
      // category page to a blog must not silently discard the narrative.
      renderWorkflowForm(readWorkflowValues());
      loadPipelineForType();
      /* If a brief is already open, the Runner is showing the OLD writer with a
         Run button next to it. Re-render it against the new chain, and re-hydrate
         so any stored runs for the newly selected writer appear. */
      if (currentId) { renderRunnerList(); hydrateRuns(); }
    });
  });
}

/* The pipeline view is dependency-derived, and the writer slot in that graph is
   whichever workflow is selected. Re-fetching on change is what makes the agent
   list show the right writer rather than always the blog writer. */
async function loadPipelineForType() {
  try {
    PIPELINE = await api('GET', `/api/pipeline?content_type=${encodeURIComponent(CONTENT_TYPE)}`);
    indexModelNames(PIPELINE);
    if (typeof renderPipeline === 'function') renderPipeline();
  } catch { /* the form still works without the refreshed graph */ }
}

const typeDef = id => (CONTENT.types || []).find(t => t.id === id) || (CONTENT.types || [])[0] || { fields: [] };

/* ---- the workflow's own form ------------------------------------------------

   Rendered from the field list the server carries for that workflow, which is
   the field list the 4DM library page itself renders. That is why a rewrite asks
   for the source blog and a cluster set asks how many blogs: the difference is
   in the library, so it is in the data rather than in eight branches here.

   `keep` is the previously typed values, so switching workflow preserves every
   field the new workflow also has. */
function renderWorkflowForm(keep = {}) {
  const t = typeDef(CONTENT_TYPE);
  $('#wf-label').innerHTML = `The brief <span class="opt">${esc(t.name)} — the fields this workflow asks for</span>`;
  const val = f => keep[f.name] !== undefined && keep[f.name] !== '' ? keep[f.name] : (f.default || '');
  $('#workflow-fields').innerHTML = `<div class="wf-grid">` + (t.fields || []).map(f => {
    const id = `wf-${f.name.replace(/\./g, '-')}`;
    const lbl = `<label>${esc(f.label)}</label>`;
    if (f.type === 'select') {
      return `<div class="field">${lbl}
        <select id="${id}" data-wf="${esc(f.name)}">${(f.options || []).map(o =>
          `<option value="${esc(o)}"${o === val(f) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
    }
    if (f.type === 'textarea') {
      return `<div class="field${f.big ? ' span2 tall' : ''}">${lbl}
        <textarea id="${id}" data-wf="${esc(f.name)}" placeholder="${esc(f.placeholder || '')}">${esc(val(f))}</textarea></div>`;
    }
    return `<div class="field">${lbl}
      <input id="${id}" data-wf="${esc(f.name)}" value="${esc(val(f))}" placeholder="${esc(f.placeholder || '')}"></div>`;
  }).join('') + `</div>`;
}

// Everything currently typed into the workflow form, keyed by field name.
function readWorkflowValues() {
  const out = {};
  $$('#workflow-fields [data-wf]').forEach(el => { out[el.dataset.wf] = (el.value || '').trim(); });
  return out;
}

/* Split the workflow values into top-level brief fields and `spec.*` fields.
   The home workflow's "page to write" and "work or rework" belong to the content
   specification rather than to the brief proper, and the library models them
   that way too. */
function splitWorkflowValues(vals) {
  const flat = {}, spec = {};
  for (const [k, v] of Object.entries(vals)) {
    if (k.startsWith('spec.')) spec[k.slice(5)] = v; else flat[k] = v;
  }
  return { flat, spec };
}

// ---- content specification --------------------------------------------------
function renderSpec() {
  const chip = (group, val) => `
    <label class="chip" data-group="${group}">
      <input type="checkbox" value="${esc(val)}"><span class="tick">✓</span>${esc(val)}
    </label>`;
  $('#spec-surfaces').innerHTML = (CONTENT.surfaces || []).map(s => chip('surfaces', s)).join('');
  const opts = (list, sel) => '<option value="">—</option>' +
    (list || []).map(c => `<option value="${esc(c)}"${c === sel ? ' selected' : ''}>${esc(c)}</option>`).join('');
  $('#spec-cms').innerHTML = opts(CONTENT.cms, 'WordPress');
  $('#spec-locale').innerHTML = opts(CONTENT.locales, (CONTENT.locales || [])[0]);
  $('#spec-reading').innerHTML = opts(CONTENT.reading_levels);
  $$('.plan-grid .chip').forEach(c => {
    const cb = $('input', c);
    cb.addEventListener('change', () => c.classList.toggle('on', cb.checked));
  });
  setSpec({ surfaces: ['Organic web', 'AI Overviews / AI Mode', 'Featured snippet', 'People Also Ask'] });
}

function getSpec() {
  const picked = g => $$(`.plan-grid .chip[data-group="${g}"] input:checked`).map(i => i.value);
  const t = id => ($(id)?.value || '').trim();
  const { spec: fromWorkflow } = splitWorkflowValues(readWorkflowValues());
  return {
    ...fromWorkflow,
    tone: t('#spec-tone'),
    locale: t('#spec-locale'),
    reading_level: t('#spec-reading'),
    banned_terms: t('#spec-banned'),
    author_entity: t('#spec-author'),
    must_cover: t('#spec-cover'),
    must_avoid: t('#spec-avoid'),
    compliance: t('#spec-compliance'),
    product_focus: t('#spec-product'),
    cta_goal: t('#spec-cta'),
    cta_url: t('#spec-cta-url'),
    internal_links: t('#spec-links'),
    cms: t('#spec-cms'),
    publish_url: t('#spec-publish-url'),
    surfaces: picked('surfaces')
  };
}

function setSpec(sc) {
  const p = sc && typeof sc === 'object' ? sc : {};
  const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
  if (p.surfaces) {
    const set2 = new Set((p.surfaces || []).map(v => String(v).toLowerCase()));
    $$('.plan-grid .chip[data-group="surfaces"]').forEach(c => {
      const cb = $('input', c);
      cb.checked = set2.has(cb.value.toLowerCase());
      c.classList.toggle('on', cb.checked);
    });
  }
  set('#spec-tone', p.tone); set('#spec-banned', p.banned_terms);
  set('#spec-author', p.author_entity);
  set('#spec-cover', p.must_cover); set('#spec-avoid', p.must_avoid);
  set('#spec-compliance', p.compliance);
  set('#spec-product', p.product_focus); set('#spec-cta', p.cta_goal);
  set('#spec-cta-url', p.cta_url); set('#spec-links', p.internal_links);
  set('#spec-publish-url', p.publish_url);
  if (p.locale) set('#spec-locale', p.locale);
  if (p.reading_level) set('#spec-reading', p.reading_level);
  if (p.cms) set('#spec-cms', p.cms);
}


// ---- skills selector --------------------------------------------------------
function renderSkills() {
  const groups = {};
  for (const s of SKILLS) (groups[s.group] ||= []).push(s);
  $('#skills').innerHTML = Object.entries(groups).map(([g, items]) => `
    <div class="skill-group">
      <h4>${esc(g)}</h4>
      <div class="chips">
        ${items.map(s => `
          <label class="chip" data-id="${esc(s.id)}" title="${esc(s.id)}">
            <input type="checkbox" value="${esc(s.id)}">
            <span class="tick">✓</span>${esc(s.name)}
          </label>`).join('')}
      </div>
    </div>`).join('');
  $$('#skills .chip').forEach(chip => {
    const cb = $('input', chip);
    cb.addEventListener('change', () => {
      chip.classList.toggle('on', cb.checked);
      updateSkillCount();
    });
  });
}
function updateSkillCount() { $('#skills-count').textContent = $$('#skills input:checked').length; }
function setSkills(ids) {
  const set = new Set(ids || []);
  $$('#skills .chip').forEach(chip => {
    const cb = $('input', chip);
    cb.checked = set.has(cb.value);
    chip.classList.toggle('on', cb.checked);
  });
  updateSkillCount();
}
const getSkills = () => $$('#skills input:checked').map(cb => cb.value);

// ---- pipeline ---------------------------------------------------------------
/* The agent network, as this brief will actually run it.

   The seven writers the brief did not select are filtered out rather than shown
   greyed: they are not part of this chain, and listing eight writers when
   exactly one runs makes the network look like it does eight times the work. */
function activeAgents() {
  const writers = new Set((CONTENT.types || []).map(t => t.agent));
  const chosen = (typeDef(CONTENT_TYPE) || {}).agent;
  return PIPELINE.filter(a => !writers.has(a.key) || a.key === chosen);
}
function renderPipeline() {
  const list = activeAgents();
  const note = $('#pipe-note');
  if (note) {
    note.textContent = `${list.length} agents run off this brief — the ${list.length - 1} shared agents plus the one writer “${contentTypeName(CONTENT_TYPE)}” selects. `
      + 'Agent 1 is the form. The rest run one after another, top to bottom, each reading the complete output of everything above it.';
  }
  $('#pipe').innerHTML = list.map((a, i) => `
    <li class="${a.status === 'live' ? 'live' : ''}">
      <span class="num">${i + 1}</span>
      <div>
        <div class="pl-name">${esc(a.name)}
          <span class="tag ${modelClass(a.model)}" title="Deep research — max reasoning effort + live web search">${esc(modelShort(a.model))}</span>
        </div>
        <div class="pl-role">${esc(a.role)}</div>
      </div>
    </li>`).join('');
}

// ---- brands / autofill ------------------------------------------------------
async function loadBrands() {
  const brands = await api('GET', '/api/brands').catch(() => []);
  $('#brandlist').innerHTML = brands.map(b => `<option value="${esc(b.brand)}">`).join('');
}
async function tryAutofill(brand) {
  brand = brand.trim();
  if (!brand) return;
  if ($('#brief').dataset.editing) return; // don't clobber an in-progress edit
  const { found, project } = await api('GET', `/api/brands/latest?brand=${encodeURIComponent(brand)}`).catch(() => ({ found: false }));
  if (!found) { hideAutofill(); return; }
  autofillModel = project;
  applyAutofill(project);
  $('#autofill-txt').textContent = `“${project.brand}” found — prefilled from the last brief.`;
  $('#autofill').classList.add('show');
}
function applyAutofill(p) {
  const f = $('#brief');
  const set = (name, val) => { const el = f.elements[name]; if (el) el.value = val ?? ''; };
  const kv = m => (m && typeof m === 'object') ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join('\n') : '';
  set('brand', p.brand); set('category', p.category); set('url', p.url);
  set('competitors', (p.competitors || []).join('\n'));
  set('geography', p.geography); set('audience', p.audience);
  set('objective', p.objective); set('period', p.period);
  set('output_format', p.output_format);
  set('seo_accounts', kv(p.seo_accounts));
  // Restore the workflow first: it decides which form is on screen, so the
  // values below have somewhere to land.
  CONTENT_TYPE = (CONTENT.types || []).some(t => t.id === p.content_type) ? p.content_type : 'blog';
  const rb = $(`#content-types input[value="${CSS.escape(CONTENT_TYPE)}"]`);
  if (rb) { rb.checked = true; $$('#content-types .type').forEach(x => x.classList.toggle('on', $('input', x).checked)); }
  const sp = p.spec && typeof p.spec === 'object' ? p.spec : {};
  renderWorkflowForm({
    narrative: p.narrative, primary_keywords: p.primary_keywords,
    secondary_keywords: p.secondary_keywords, longtail_keywords: p.longtail_keywords,
    word_count: p.word_count, content_outputs: p.content_outputs,
    source_content: p.source_content, source_url: p.source_url,
    'spec.page_type': sp.page_type, 'spec.work_type': sp.work_type
  });
  setSpec(sp);
  loadPipelineForType();
  setSkills(p.skills);
  // Re-hydrate the auto-discovered panel from what was saved with the brief.
  DISCOVERED = { brand: p.url ? { website: p.url } : {}, competitors: p.competitor_handles || {} };
  renderDiscovered();
  const c = Object.keys(DISCOVERED.competitors).length;
  setDiscoState(c ? `${c} competitor propert${c > 1 ? 'ies' : 'y'} saved with this brief` : '', c ? 'ok' : '');
  lastDiscoKey = `${p.brand}|${p.url || ''}|${(p.competitors || []).join('\n')}`;
}
function hideAutofill() { $('#autofill').classList.remove('show'); autofillModel = null; }

// ---- automatic social-handle discovery --------------------------------------
// The user never fills this section. Whenever the brand, URL or competitor list
// settles, we go and find the official handles for the brand and every
// competitor, and render them straight into the form.
let DISCOVERED = { brand: {}, competitors: {} };
let discoTimer = null, discoSeq = 0, lastDiscoKey = '';

const PLATFORM_URL = {
  instagram: h => `https://instagram.com/${h.replace(/^@/, '')}`,
  facebook: h => `https://facebook.com/${h}`,
  youtube: h => `https://youtube.com/${h}`,
  linkedin: h => `https://linkedin.com/${h}`,
  x: h => `https://x.com/${h.replace(/^@/, '')}`,
  tiktok: h => `https://tiktok.com/${h}`,
  pinterest: h => `https://pinterest.com/${h}`,
  threads: h => `https://threads.net/${h}`,
  snapchat: h => `https://snapchat.com/add/${h}`,
  telegram: h => `https://t.me/${h}`,
  reddit: h => `https://reddit.com/${h}`,
  website: h => h
};
const handleLink = (k, v) => (PLATFORM_URL[k] ? PLATFORM_URL[k](v) : '#');

function setDiscoState(text, cls = '') {
  const el = $('#disco-state');
  el.textContent = text ? `· ${text}` : '';
  el.className = `disco-state ${cls}`;
}

function renderDiscovered() {
  const groups = $('#disco-groups');
  const empty = $('#disco-empty');
  const entities = [];
  if (Object.keys(DISCOVERED.brand || {}).length) entities.push({ name: $('#f-brand').value.trim() || 'Brand', h: DISCOVERED.brand, own: true });
  for (const [n, h] of Object.entries(DISCOVERED.competitors || {})) entities.push({ name: n, h, own: false });
  if (!entities.length) { groups.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  groups.innerHTML = entities.map(e => {
    const pairs = Object.entries(e.h).filter(([k]) => k !== '_method');
    const chips = pairs.length
      ? `<div class="disco-h">${pairs.map(([k, v]) =>
          `<a href="${esc(handleLink(k, v))}" target="_blank" rel="noopener" title="${esc(v)}"><b>${esc(k)}</b> ${esc(String(v).replace(/^https?:\/\//, '').slice(0, 32))}</a>`).join('')}</div>`
      : `<div class="de-none">No official handles found — add them under “Override manually”.</div>`;
    return `<div class="disco-ent">
      <div class="de-name">${esc(e.name)} <span class="de-tag ${e.own ? '' : 'comp'}">${e.own ? 'brand' : 'competitor'}</span></div>
      ${chips}
    </div>`;
  }).join('');
}

// If the user didn't type a Brand URL, adopt the official site discovery found —
// every audit agent crawls that domain, so it must not be left blank.
function syncHandlesField() {
  const el = $('#brief').elements.url;
  const site = (DISCOVERED.brand || {}).website;
  if (el && site && !el.value.trim()) el.value = site;
}

async function discoverHandles(force = false) {
  const brand = $('#f-brand').value.trim();
  const url = ($('#brief').elements.url?.value || '').trim();
  const competitors = ($('#brief').elements.competitors?.value || '').trim();
  // Category + geography disambiguate generic competitor names.
  const category = ($('#brief').elements.category?.value || '').trim();
  const geography = ($('#brief').elements.geography?.value || '').trim();
  if (!brand) return;
  const key = `${brand}|${url}|${competitors}|${category}|${geography}`;
  if (!force && key === lastDiscoKey) return;   // nothing changed
  lastDiscoKey = key;

  const seq = ++discoSeq;
  setDiscoState('detecting official handles…', 'working');
  try {
    const { job } = await api('POST', '/api/discover-handles', { brand, url, competitors, category, geography });
    const res = await pollJob(job);
    if (seq !== discoSeq) return;               // a newer discovery superseded this one
    DISCOVERED = res || { brand: {}, competitors: {} };
    renderDiscovered();
    syncHandlesField();
    const n = Object.keys(DISCOVERED.brand || {}).filter(k => k !== '_method' && k !== 'website').length;
    const c = Object.keys(DISCOVERED.competitors || {}).length;
    setDiscoState(n ? `${n} handle${n > 1 ? 's' : ''} for the brand${c ? ` · ${c} competitor${c > 1 ? 's' : ''}` : ''}` : 'none found', n ? 'ok' : 'warn');
  } catch (err) {
    if (seq !== discoSeq) return;
    setDiscoState(`detection failed — ${err.message}`, 'warn');
  }
}

// Debounced trigger so it fires as soon as the user stops typing.
function scheduleDiscovery(delay = 900) {
  clearTimeout(discoTimer);
  discoTimer = setTimeout(() => discoverHandles(), delay);
}

// ---- recent -----------------------------------------------------------------
async function loadRecent() {
  const rows = await api('GET', '/api/projects').catch(() => []);
  const el = $('#recent');
  if (!rows.length) { el.innerHTML = '<div class="empty">No briefs yet.</div>'; return; }
  el.innerHTML = rows.slice(0, 8).map(r => `
    <div class="r" data-id="${r.id}">
      <b>${esc(r.brand)}</b>
      <small>${esc((r.output_format || '').toUpperCase())} · #${r.id}</small>
    </div>`).join('');
  $$('#recent .r').forEach(row => row.addEventListener('click', async () => {
    const p = await api('GET', `/api/projects/${row.dataset.id}`).catch(() => null);
    if (!p) return;
    applyAutofill(p); currentId = p.id; hideAutofill();
    $('#brief').dataset.editing = p.id;
    $('#submit-btn').textContent = 'Update brief';
    renderSaved(p); showRunner(p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    await hydrateRuns();
    toast(`Loaded “${p.brand}” #${p.id}`);
  }));
}

// ---- submit -----------------------------------------------------------------
function collect() {
  const f = $('#brief');
  const v = name => (f.elements[name]?.value || '').trim();
  return {
    brand: v('brand'), category: v('category'), url: v('url'),
    competitors: v('competitors'),
    geography: v('geography'), audience: v('audience'),
    objective: v('objective'), period: v('period'),
    output_format: v('output_format'),
    seo_accounts: v('seo_accounts'),
    competitor_handles: DISCOVERED.competitors || {},
    content_type: CONTENT_TYPE,
    // The workflow's own fields, split into brief fields and spec fields.
    ...splitWorkflowValues(readWorkflowValues()).flat,
    spec: getSpec(),
    skills: getSkills()
  };
}
async function submit(e) {
  e.preventDefault();
  const brandField = $('#f-brand').closest('.field');
  if (!$('#f-brand').value.trim()) {
    brandField.classList.add('invalid'); $('#f-brand').focus();
    return toast('Brand is required', true);
  }
  brandField.classList.remove('invalid');
  const editing = $('#brief').dataset.editing;
  const btn = $('#submit-btn');
  btn.disabled = true; btn.textContent = editing ? 'Updating…' : 'Saving…';
  try {
    const saved = editing
      ? await api('PUT', `/api/projects/${editing}`, collect())
      : await api('POST', '/api/projects', collect());
    currentId = saved.id;
    // Stay on the brief we just saved. Clearing this made every subsequent save
    // POST a brand-new brief, so a brand accumulated duplicate briefs and the
    // runner — now pointed at an empty one — looked as though it had lost its
    // agent outputs. Use "Clear" to deliberately start a new brief.
    $('#brief').dataset.editing = saved.id;
    renderSaved(saved);
    showRunner(saved);
    await Promise.all([loadBrands(), loadRecent(), hydrateRuns()]);
    // `reused` means the save landed on this brand's existing brief rather than
    // making another one. Say so — otherwise "saved" reads as "a new brief",
    // and the user goes looking for a second entry that deliberately isn't there.
    toast(editing || saved.reused
      ? `Brief #${saved.id} updated — “${saved.brand}”`
      : `Brief saved — “${saved.brand}” #${saved.id}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = $('#brief').dataset.editing ? 'Update brief' : 'Save brief & build';
  }
}

function specSummary(sc) {
  const p = sc && typeof sc === 'object' ? sc : {};
  const bits = [];
  if (p.page_type) bits.push(p.page_type);
  if (p.work_type) bits.push(p.work_type);
  if (p.tone) bits.push(`Tone: ${p.tone}`);
  if (p.locale) bits.push(p.locale);
  if (p.author_entity) bits.push(`By: ${p.author_entity}`);
  if (p.surfaces?.length) bits.push(`Surfaces: ${p.surfaces.join(', ')}`);
  if (p.cms) bits.push(p.cms);
  return bits.join(' · ');
}
const contentTypeName = id =>
  ((CONTENT.types || []).find(t => t.id === id) || {}).name || id || '—';

function renderSaved(p) {
  const card = $('#saved-card');
  $('#saved-brand').textContent = p.brand;
  const kv = (label, val) => val ? `<div class="kv"><span>${esc(label)}</span><b>${esc(val)}</b></div>` : '';
  const list = a => (a || []).length ? a.join(', ') : '';
  $('#saved-kvs').innerHTML =
    kv('Brief ID', `#${p.id}`) +
    kv('Category', p.category) +
    kv('URL', p.url) +
    kv('Competitors', list(p.competitors)) +
    kv('Geography', p.geography) +
    kv('Writing', contentTypeName(p.content_type)) +
    kv('Narrative', p.narrative) +
    kv('Primary keywords', p.primary_keywords) +
    kv('Word count', p.content_outputs > 1 ? `${p.word_count} × ${p.content_outputs} pieces` : p.word_count) +
    kv('Specification', specSummary(p.spec)) +
    kv('Period', p.period) +
    kv('Output', (p.output_format || '').toUpperCase()) +
    kv('Skills attached', (p.skills || []).length) +
    `<div class="savebtns">
       <button class="btn ghost small" id="saved-edit">Edit this brief</button>
     </div>`;
  card.classList.remove('hidden');
  $('#saved-edit').addEventListener('click', () => editSaved(p.id));
}
async function editSaved(id) {
  const p = await api('GET', `/api/projects/${id}`).catch(() => null);
  if (!p) return;
  applyAutofill(p); currentId = id; hideAutofill();
  $('#submit-btn').textContent = 'Update brief';
  $('#brief').dataset.editing = id;
  showRunner(p); await hydrateRuns();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast(`Editing brief #${id}`);
}

// ---- pipeline runner --------------------------------------------------------
/* The agents this brief actually runs, in order — everything except the form,
   and of the eight writers ONLY the one the chosen content type selects.

   This drives the Runner: the rows, the Run buttons, the progress denominator,
   the ordering and the hydration. It previously returned all eighteen, which
   listed eight writers with eight Run buttons for a brief that runs one — and
   made it possible to click Run on the cluster writer for a blog brief, which
   the server would have honoured. */
const RUN_AGENTS = () => activeAgents().filter(a => a.n >= 2);
let runnerBusy = false;

function showRunner(project) {
  $('#runner-brand').textContent = project.brand;
  const blocked = RUN_AGENTS().filter(a => a.blocked);
  const note = $('#runner-mode-note');
  if (blocked.length === RUN_AGENTS().length) {
    note.className = 'mode-callout demo';
    note.innerHTML = `⚠️ <b>Agents can't run</b> — ${esc(blocked[0].blocked)} This app is <b>live-only</b>: it never emits placeholder output. <button class="link-cta" id="add-key-cta">Open Settings →</button>`;
    $('#add-key-cta')?.addEventListener('click', openSettings);
  } else if (blocked.length) {
    note.className = 'mode-callout demo';
    note.innerHTML = `⚠️ <b>${blocked.length} agent${blocked.length > 1 ? 's are' : ' is'} set to a model with no key</b> — ${esc(blocked.map(a => a.name).join(', '))}. <button class="link-cta" id="add-key-cta">Open Settings →</button>`;
    $('#add-key-cta')?.addEventListener('click', openSettings);
  } else {
    note.className = 'mode-callout live';
    note.innerHTML = `✓ <b>Deep research mode, run as a chain</b> — agents run strictly one after another so each inherits the full context of everything above it. Every agent runs at maximum reasoning effort with live web search, so a single agent typically takes <b>several minutes</b> and the full ${RUN_AGENTS().length}-agent chain considerably longer. The row shows a live timer while it works. Results are stored against the brand and reused until you ReRun.`;
  }
  if (project.output_format) $('#export-format').value = project.output_format;
  renderRunnerList();
  $('#runner').classList.remove('hidden');
}

function modelSelect(a) {
  return `<span class="model-pick" title="Deep-research model for this agent. Priced per run of THIS app (120k in / 30k out), cheapest capable first. ⚠ marks a premium model — same job, several times the cost.">
    <select data-model="${esc(a.key)}">${modelOptionsHTML(a.options, a.model)}</select>
  </span>`;
}

// The dependency line under each agent: what it needs before it can be
// trusted, and what re-running it makes stale. This is the whole point of
// running agents individually — an agent read out of order is worthless, so the
// chain has to be visible before the user commits to a run.
const agentNameOf = k => (PIPELINE.find(a => a.key === k) || {}).name || k;
function depLine(a) {
  const needs = a.requiresAll || [];
  const breaks = a.invalidates || [];
  if (!needs.length && !breaks.length) return '';
  const bits = [];
  if (needs.length) {
    bits.push(`<span class="dep-needs" title="${esc(needs.map(agentNameOf).join(' → '))}">needs ${needs.length} agent${needs.length > 1 ? 's' : ''} first</span>`);
  } else {
    bits.push('<span class="dep-none">runs standalone</span>');
  }
  if (breaks.length) {
    bits.push(`<span class="dep-breaks" title="${esc(breaks.map(agentNameOf).join(', '))}">re-running invalidates ${breaks.length}</span>`);
  }
  return `<div class="arun-deps">${bits.join('')}</div>`;
}

// Which agents have something in the archive. The button is hidden where there
// is nothing to restore, so it never promises something it cannot deliver.
async function refreshArchiveButtons() {
  if (!currentId) return;
  const v = await api('GET', '/api/vector').catch(() => ({ configured: false }));
  if (!v.configured) return;                       // no knowledge base, no archive
  for (const a of RUN_AGENTS()) {
    const btn = $(`#arun-${a.key} [data-archived]`);
    if (!btn) continue;
    try {
      const r = await api('GET', `/api/projects/${currentId}/archive/${a.key}`);
      const n = (r.runs || []).length;
      btn.classList.toggle('hidden', n === 0);
      if (n) {
        btn.textContent = n > 1 ? `Archived (${n})` : 'Archived';
        const newest = r.runs[0];
        btn.title = `Rebuild the run from ${String(newest.createdAt).slice(0, 16).replace('T', ' ')} out of the knowledge base — no model call, no tokens.` +
          (newest.matchesCurrentInputs ? ' The brief is unchanged since it ran.' : ' NOTE: the brief has changed since it ran.');
      }
    } catch { /* leave hidden */ }
  }
}

// Pick an archived run and rebuild it. With one archived run it restores straight
// away; with several the user chooses, because they were produced under different
// briefs and only a person can say which one they mean.
async function openArchive(key) {
  if (!currentId) { toast('Save a brief first', true); return; }
  let list;
  try { list = await api('GET', `/api/projects/${currentId}/archive/${key}`); }
  catch (err) { return toast(err.message, true); }
  const runs = list.runs || [];
  if (!runs.length) return toast(`Nothing archived for ${agentName(key)} on this brand`, true);

  let chosen = runs[0];
  if (runs.length > 1) {
    const lines = runs.map((r, i) =>
      `${i + 1}. ${String(r.createdAt).slice(0, 16).replace('T', ' ')} · ${r.chunks} chunks · ${r.model}` +
      `${r.matchesCurrentInputs ? '  ← matches the brief as it stands' : ''}`).join('\n');
    const pick = prompt(
      `${agentName(key)} — ${runs.length} archived runs for this brand.\n\n${lines}\n\n` +
      `These were produced under different briefs, so choose the one you mean.\nEnter a number (1-${runs.length}):`, '1');
    if (pick === null) return;
    const i = parseInt(pick, 10) - 1;
    if (!(i >= 0 && i < runs.length)) return toast('Not a valid choice', true);
    chosen = runs[i];
  }

  RUNNING.add(key);
  setState(key, 'running', { label: 'restoring…' });
  setProg(key, 10);
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/archive/${key}/restore`, { runId: chosen.runId });
    const res = await pollJob(job, pct => setProg(key, Math.max(10, pct)));
    setProg(key, 100);
    setState(key, 'done', { label: 'from archive', mode: 'archived' });
    await loadRunOutput(key, true);
    toast(`${agentName(key)} rebuilt from the archive (${String(res.archivedAt).slice(0, 10)}) — no tokens used`);
    refreshCachedFlags(); refreshAgentStatus();
  } catch (err) {
    setState(key, 'error', { label: 'restore failed' });
    toast(err.message, true);
  } finally {
    RUNNING.delete(key);
    const row = $(`#arun-${key}`);
    if (row) $$('[data-run],[data-rerun],[data-archived]', row).forEach(b => { b.disabled = false; });
  }
}

// A chain lives on the SERVER, so a page reload otherwise shows idle rows while
// the work is still going — which is what makes a working run look broken and
// invites a second click on top of it. Reattach to whatever is in flight.
async function reattachActive() {
  if (!currentId) return;
  const active = await api('GET', `/api/projects/${currentId}/active`).catch(() => []);
  for (const a of active) {
    if (RUNNING.has(a.agent)) continue;
    RUNNING.add(a.agent);
    const mins = Math.floor(a.runningForSeconds / 60);
    setState(a.agent, 'running', { label: mins ? `running ${mins}m` : 'running' });
    setProg(a.agent, Math.max(6, a.progress));
    startClock(a.agent);
    toast(`${agentName(a.agent)} is already running (${mins}m so far) — reattached`);
    pollJob(a.job, pct => setProg(a.agent, Math.max(6, pct)))
      .then(async () => {
        stopClock(a.agent); setProg(a.agent, 100);
        setState(a.agent, 'done', { label: 'done' });
        await loadRunOutput(a.agent, true);
        refreshCachedFlags(); refreshAgentStatus();
      })
      .catch(err => { stopClock(a.agent); setState(a.agent, 'error', { label: 'error' }); toast(err.message, true); })
      .finally(() => RUNNING.delete(a.agent));
  }
}

// Freshness chip per agent: fresh / stale / not run. Drives what Run will cost.
async function refreshAgentStatus() {
  if (!currentId) return;
  const st = await api('GET', `/api/projects/${currentId}/status`).catch(() => ({}));
  for (const [key, state] of Object.entries(st)) {
    const pill = $(`#arun-${key} .fresh-pill`);
    if (!pill) continue;
    pill.classList.remove('hidden', 'ok', 'warn', 'none');
    if (state === 'fresh') { pill.textContent = 'current'; pill.classList.add('ok'); pill.title = 'Stored result matches the brief as it stands — Run costs nothing.'; }
    else if (state === 'stale') { pill.textContent = 'stale'; pill.classList.add('warn'); pill.title = 'Inputs or an upstream agent changed since this ran — Run will regenerate it.'; }
    else { pill.textContent = 'not run'; pill.classList.add('none'); pill.title = 'Never run for this brief.'; }
  }
}

// Ask the server what a Run would actually do, and confirm when it means running
// prerequisites the user did not explicitly ask for.
async function confirmPlan(key) {
  const plan = await api('GET', `/api/projects/${currentId}/plan/${key}`).catch(() => null);
  if (!plan) return true;
  const prereqs = plan.steps.filter(s => s.willRun && !s.target);
  if (!prereqs.length) return true;
  return confirm(
    `${agentNameOf(key)} depends on work that is missing or out of date.\n\n` +
    `These will run first:\n${prereqs.map(s => `  ${s.n}. ${s.name}`).join('\n')}\n\n` +
    `${plan.fromCache.length} other prerequisite(s) are already current and will be served from the database at no cost.\n\n` +
    `Proceed?`);
}

function renderRunnerList() {
  // Numbered by POSITION IN THIS CHAIN, not by the agent's index in the full
  // registry. A blog brief that jumped 9 → 17 would read as though six agents
  // had been skipped or had failed.
  $('#runner-list').innerHTML = RUN_AGENTS().map((a, i) => `
    <div class="arun" id="arun-${a.key}" data-key="${a.key}">
      <div class="arun-top">
        <input type="checkbox" class="arun-pick" data-pick="${a.key}" checked title="Include this agent when you Run selected agents">
        <span class="num">${i + 2}</span>
        <div class="arun-meta">
          <div class="arun-name">${esc(a.name)}
            <span class="tag ${modelClass(a.model)}" title="Deep research — max reasoning effort + live web search">${esc(modelShort(a.model))}</span>
          </div>
          <div class="arun-sub">${esc(a.role)}</div>
          ${depLine(a)}
          ${a.contextRisk ? `<div class="ctx-risk">⚠ ${esc(a.contextRisk)}</div>` : ''}
        </div>
        <div class="arun-state">
          ${modelSelect(a)}
          <span class="fresh-pill hidden"></span>
          <span class="saved-pill hidden">saved</span>
          <span class="mode-pill hidden"></span>
          <span class="state-pill">idle</span>
          <button class="run-btn" data-run="${a.key}" title="Run — resolves this agent's prerequisite chain first, serving anything already current from the database">Run</button>
          <button class="run-btn rerun" data-rerun="${a.key}" title="ReRun — always re-runs the model from scratch (ignores the stored result)">ReRun</button>
          <button class="run-btn archived hidden" data-archived="${a.key}" title="Archived — rebuild a past run for this brand from the knowledge base. No model is called.">Archived</button>
          <button class="run-btn stop hidden" data-stop="${a.key}" title="Stop this run. The generation in flight is cut immediately, so it stops costing straight away. Nothing partial is saved — anything already finished stays.">Stop</button>
          <span class="caret">▶</span>
        </div>
      </div>
      <div class="prog"><span></span></div>
      <div class="arun-body"><div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div></div>
    </div>`).join('');

  $$('#runner-list .arun').forEach(row => {
    const key = row.dataset.key;
    $('.arun-top', row).addEventListener('click', e => {
      if (e.target.closest('[data-run],[data-rerun],[data-model],[data-stop],[data-pick]')) return;
      row.classList.toggle('open');
    });
    $('[data-pick]', row).addEventListener('click', e => e.stopPropagation());
    $('[data-pick]', row).addEventListener('change', syncPickAll);
    $('[data-run]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key); });
    $('[data-rerun]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key, false, true); });
    $('[data-archived]', row).addEventListener('click', e => { e.stopPropagation(); openArchive(key); });
    $('[data-stop]', row).addEventListener('click', e => { e.stopPropagation(); stopAgent(key); });
    $('[data-model]', row).addEventListener('click', e => e.stopPropagation());
    $('[data-model]', row).addEventListener('change', e => setAgentModel(key, e.target.value));
  });
}

// Persist a per-agent model choice and refresh the pipeline metadata.
async function setAgentModel(agentKey, model) {
  try {
    const r = await api('POST', '/api/agent-model', { agent: agentKey, model });
    const a = PIPELINE.find(x => x.key === agentKey);
    if (a) { a.model = r.model; a.provider = r.provider; a.runnable = r.runnable; a.blocked = r.blocked; }
    if (r.name) MODEL_NAMES[r.model] = r.name;
    const row = $(`#arun-${agentKey}`);
    if (row) {
      const tag = $('.arun-name .tag', row);
      tag.className = `tag ${modelClass(r.model)}`;
      tag.textContent = modelShort(r.model);
    }
    renderPipeline();
    // Model is part of the cache fingerprint — a change means a new run is needed.
    await refreshCachedFlags();
    toast(r.blocked ? `${agentKey}: ${r.blocked}` : `${agentKey} → ${modelShort(r.model)}`, !!r.blocked);
  } catch (err) { toast(err.message, true); }
}

// Agents with a job in flight, and their elapsed-time clocks. Deep-research runs
// take minutes, so the row must visibly keep counting or it looks dead.
const RUNNING = new Set();
// The job id currently in flight for each agent, so Stop knows what to cancel;
// and which agents have a stop already requested, so the button reports
// "stopping…" rather than looking dead while the run unwinds.
const JOB_OF = {};
const STOPPING = new Set();

async function stopAgent(key) {
  const job = JOB_OF[key];
  if (!job) return toast('Nothing running for this agent', true);
  if (STOPPING.has(key)) return;
  STOPPING.add(key);
  const btn = $(`#arun-${key} [data-stop]`);
  if (btn) { btn.disabled = true; btn.textContent = 'stopping…'; }
  try {
    const r = await api('POST', `/api/jobs/${job}/stop`);
    toast(r.alreadyFinished
      ? `${agentName(key)} had already finished`
      : `Stopping ${agentName(key)} — the generation in flight was cut, so it has stopped costing`);
  } catch (e) {
    STOPPING.delete(key);
    if (btn) { btn.disabled = false; btn.textContent = 'Stop'; }
    toast(`Could not stop: ${e.message}`, true);
  }
}
const CLOCKS = {};
const agentName = key => (PIPELINE.find(a => a.key === key) || {}).name || key;

function startClock(key) {
  stopClock(key);
  const t0 = Date.now();
  CLOCKS[key] = setInterval(() => {
    const pill = $(`#arun-${key} .state-pill`);
    if (!pill) return stopClock(key);
    const s = Math.round((Date.now() - t0) / 1000);
    pill.textContent = s < 60 ? `running ${s}s` : `running ${Math.floor(s / 60)}m ${s % 60}s`;
  }, 1000);
}
function stopClock(key) { if (CLOCKS[key]) { clearInterval(CLOCKS[key]); delete CLOCKS[key]; } }

function setState(key, state, extra = {}) {
  const row = $(`#arun-${key}`); if (!row) return;
  row.classList.remove('done', 'running', 'error');
  if (state === 'done' || state === 'running' || state === 'error') row.classList.add(state);
  $('.state-pill', row).textContent = extra.label || state;
  // Both Run and ReRun lock while this agent is in flight — otherwise repeated
  // clicks stack duplicate concurrent jobs for the same agent.
  $$('[data-run],[data-rerun],[data-archived]', row).forEach(b => { b.disabled = state === 'running'; });
  // Stop is the mirror image: only offered while something is actually running.
  const stopBtn = $('[data-stop]', row);
  if (stopBtn) {
    const live = state === 'running' && !!JOB_OF[key];
    stopBtn.classList.toggle('hidden', !live);
    if (live && !STOPPING.has(key)) { stopBtn.disabled = false; stopBtn.textContent = 'Stop'; }
  }
  const mp = $('.mode-pill', row);
  if (extra.mode) { mp.textContent = extra.mode; mp.className = `mode-pill ${extra.mode}`; mp.classList.remove('hidden'); }
  else if (state === 'idle' || state === 'running') mp.classList.add('hidden');
}
function setProg(key, pct) { const s = $(`#arun-${key} .prog span`); if (s) s.style.width = `${pct}%`; }

async function pollJob(jobId, onProg) {
  for (;;) {
    const j = await api('GET', `/api/jobs/${jobId}`).catch(() => null);
    if (!j) throw new Error('job lost');
    if (onProg) onProg(j.progress, j.message, j.steps);
    if (j.done) { if (j.error) throw new Error(j.error); return j.result; }
    await new Promise(r => setTimeout(r, 700));
  }
}

/* Live work log under a running agent.

   A deep-research run takes half an hour, and a bare percentage tells you
   nothing about whether it is making progress or what it has established. These
   are the job's steps: what it did, how long each took, and — where the step
   knows — the actual numbers (sources reached, pages scraped, sections drafted).
   The newest step is last and highlighted; earlier ones stay so the run reads as
   an account of the work. */
const fmtDur = ms => !ms ? '' : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60000)}m`;

function renderLog(key, steps) {
  const row = $(`#arun-${key}`);
  if (!row || !steps || !steps.length) return;
  let box = $('.worklog', row);
  if (!box) {
    box = document.createElement('div');
    box.className = 'worklog';
    (row.querySelector('.prog') || row).insertAdjacentElement('afterend', box);
  }
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  box.innerHTML = steps.slice(-40).map((s, i, a) => {
    const last = i === a.length - 1;
    const dur = fmtDur(last ? Date.now() - s.at : s.ms);
    return `<div class="wl-step${last ? ' now' : ''}">
      <span class="wl-dot"></span>
      <span class="wl-msg">${esc(s.message)}</span>
      ${dur ? `<span class="wl-dur">${dur}</span>` : ''}
    </div>`;
  }).join('');
  // Follow the tail unless the user has scrolled up to read something.
  if (atEnd) box.scrollTop = box.scrollHeight;
}

function clearLog(key) {
  const box = $(`#arun-${key} .worklog`);
  if (box) box.remove();
}

const forceFresh = () => $('#force-fresh')?.checked;
// forceFreshArg: null = follow the global toggle (Run); true = ReRun (always fresh).
async function runOne(key, silent = false, forceFreshArg = null) {
  // Never swallow a click silently — say why nothing is happening.
  if (RUNNING.has(key)) {
    if (!silent) toast(`${agentName(key)} is already running — wait for it to finish`, true);
    return;
  }
  if (runnerBusy && !silent) {
    toast('The full pipeline is running — wait for it to finish, then Run or ReRun this agent', true);
    return;
  }
  if (!currentId) { if (!silent) toast('Save a brief first', true); return; }

  // Running one agent means satisfying its prerequisite chain. Show the user
  // what that entails before spending anything.
  if (!silent && !(await confirmPlan(key))) return;

  RUNNING.add(key);
  clearLog(key);                       // a new run starts with a clean log
  const fresh = forceFreshArg !== null ? forceFreshArg : forceFresh();
  setState(key, 'running', { label: fresh ? 'starting fresh run…' : 'starting…' });
  setProg(key, 8);
  startClock(key);
  try {
    // silent = the full-pipeline pass, which walks the chain itself in order, so
    // per-agent dependency resolution would be redundant work there.
    const qs = [fresh ? 'fresh=1' : '', silent ? 'deps=0' : ''].filter(Boolean).join('&');
    const started = await api('POST', `/api/projects/${currentId}/run/${key}${qs ? `?${qs}` : ''}`);
    const job = started.job;
    JOB_OF[key] = job;                 // so Stop knows which job to cancel
    setState(key, 'running');          // re-render now that Stop has a job to cancel
    if (started.alreadyRunning && !silent) {
      const mins = Math.floor((Date.now() - started.startedAt) / 60000);
      toast(`${agentName(key)} was already running (${mins}m) — following that run rather than starting a second one`);
    }
    const jobResult = await pollJob(job, (pct, msg, steps) => {
      setProg(key, Math.max(8, pct));
      renderLog(key, steps);
    });
    stopClock(key);
    setProg(key, 100);
    // A dependency-aware run returns the whole chain; the target is the last step.
    const chain = jobResult && jobResult.agents ? jobResult.agents : null;
    const res = chain ? (chain.find(r => r && r.agent === key) || chain[chain.length - 1] || {}) : (jobResult || {});
    const alsoRan = chain ? chain.filter(r => r && r.agent !== key && !r.cached && !r.error).length : 0;
    setState(key, 'done', { label: res.cached ? 'from database' : 'done', mode: res.mode });
    // Prerequisites that ran now have fresh output of their own — show it.
    if (chain) for (const r of chain) if (r && r.agent && r.agent !== key) await loadRunOutput(r.agent, false).catch(() => {});
    await loadRunOutput(key, true);
    if (!silent) toast(res.cached
      ? `${agentName(key)} served from the database — no tokens used`
      : `${agentName(key)} complete${alsoRan ? ` (+${alsoRan} prerequisite${alsoRan > 1 ? 's' : ''})` : ''} (${res.mode})`);
    if (!silent) { refreshCachedFlags(); refreshAgentStatus(); }
    return res;
  } catch (err) {
    stopClock(key);
    // A run the user stopped is not a failure. Say so plainly, keep whatever
    // output was already stored, and do not paint the row red.
    if (STOPPING.has(key) || /stopped by the user/i.test(err.message)) {
      // Restore whatever was already stored for this agent FIRST — loadRunOutput
      // marks the row 'done', so setting the stopped state before it would be
      // overwritten and the run would look like it had completed.
      await loadRunOutput(key, false).catch(() => {});
      setState(key, 'idle', { label: 'stopped' });
      setProg(key, 0);
      if (!silent) toast(`${agentName(key)} stopped — nothing partial was saved`);
      return null;
    }
    setState(key, 'error', { label: 'error' });
    $(`#arun-${key} .arun-body`).innerHTML = `<p style="color:var(--bad);font-size:13px;padding:10px 0">${esc(err.message)}</p>`;
    if (!silent) toast(err.message, true);
    throw err;
  } finally {
    RUNNING.delete(key);
    STOPPING.delete(key);
    delete JOB_OF[key];
    stopClock(key);
    // Re-enable the buttons whatever happened, so the row is never left dead.
    const row = $(`#arun-${key}`);
    if (row) {
      $$('[data-run],[data-rerun]', row).forEach(b => { b.disabled = false; });
      const sb = $('[data-stop]', row);
      if (sb) { sb.classList.add('hidden'); sb.disabled = false; sb.textContent = 'Stop'; }
    }
  }
}

// Strictly sequential, top to bottom — mirrors the server. One agent at a time,
// each starting only after the previous has finished, so every agent reads the
// complete output of every agent above it.
// Checkbox agent-selection — tick a subset, run only those (still in chain order).
const isPicked = k => { const el = document.querySelector(`[data-pick="${k}"]`); return !el || el.checked; };
function syncPickAll() {
  const boxes = [...document.querySelectorAll('#runner-list [data-pick]')];
  const all = $('#pick-all'); if (!all || !boxes.length) return;
  const on = boxes.filter(b => b.checked).length;
  all.checked = on === boxes.length; all.indeterminate = on > 0 && on < boxes.length;
}

async function runAll() {
  if (runnerBusy) return;
  const order = RUN_AGENTS().map(a => a.key).filter(isPicked);   // only the ticked agents, still in 2 → order
  if (!order.length) { toast('Tick at least one agent to run', true); return; }
  runnerBusy = true;
  const btn = $('#run-all'); btn.disabled = true;
  order.forEach(k => { setState(k, 'running', { label: 'queued' }); setProg(k, 4); });
  try {
    let cached = 0, ran = 0, failed = 0;
    for (let i = 0; i < order.length; i++) {
      btn.textContent = `Running ${i + 1}/${order.length}…`;
      const r = await runOne(order[i], true).catch(() => null);
      if (r && r.cached) cached++; else if (r) ran++; else failed++;
    }
    if (failed) toast(`${failed} agent${failed > 1 ? 's' : ''} failed (see each agent) · ${ran + cached} succeeded`, true);
    else toast(cached ? `Network complete — ${ran} run live, ${cached} served from the database` : 'Network complete — all agents run live');
    refreshCachedFlags(); refreshAgentStatus();
  } finally {
    runnerBusy = false; btn.disabled = false; btn.textContent = 'Run selected agents';
  }
}

async function loadRunOutput(key, open = false) {
  const out = await api('GET', `/api/projects/${currentId}/runs/${key}`).catch(() => null);
  const row = $(`#arun-${key}`); if (!row) return;
  if (!out) return;
  setState(key, 'done', { label: 'done', mode: out.mode });
  setProg(key, 100);
  $('.arun-body', row).innerHTML = renderSections(out.data);
  if (open) row.classList.add('open');
}

function renderSections(data) {
  if (!data || !data.sections) return '<p class="note">No structured output.</p>';
  let html = data.summary ? `<div class="osummary">${esc(data.summary)}</div>` : '';
  for (const s of data.sections) {
    html += `<div class="osec"><h4>${esc(s.heading || '')}</h4>`;
    if (s.bullets) html += `<ul>${s.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>`;
    else if (s.table) {
      const t = s.table;
      html += `<div class="otable-wrap"><table class="otable"><thead><tr>${(t.columns || []).map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${(t.rows || []).map(r => `<tr>${(r || []).map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else if (s.text) html += `<p>${esc(s.text)}</p>`;
    html += '</div>';
  }
  return html;
}

// Show which agents would be served straight from the database for these inputs.
async function refreshCachedFlags() {
  if (!currentId) return;
  const map = await api('GET', `/api/projects/${currentId}/cached`).catch(() => ({}));
  for (const [key, hit] of Object.entries(map)) {
    const pill = $(`#arun-${key} .saved-pill`);
    if (pill) pill.classList.toggle('hidden', !hit);
  }
}

// Load any existing runs for the current brief into the runner.
async function hydrateRuns() {
  const runs = await api('GET', `/api/projects/${currentId}/runs`).catch(() => []);
  const done = new Set(runs.map(r => r.agent));
  for (const a of RUN_AGENTS()) if (done.has(a.key)) await loadRunOutput(a.key, false);
  await Promise.all([loadOutputs(), loadContext(), refreshCachedFlags(), refreshAgentStatus(), refreshArchiveButtons()]);
  await reattachActive();
}

// ---- context files ----------------------------------------------------------
const KIND_LABEL = { text: 'TXT', office: 'DOC', pdf: 'PDF', binary: 'BIN' };
const fmtBytes = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b > 1024 ? (b / 1024).toFixed(0) + ' KB' : b + ' B';

async function loadContext() {
  const files = await api('GET', `/api/projects/${currentId}/context`).catch(() => []);
  $('#context-files').innerHTML = files.map(f => {
    const noText = f.chars === 0;
    return `<div class="cf" data-id="${f.id}">
      <span class="ic ${esc(f.kind)}">${KIND_LABEL[f.kind] || 'BIN'}</span>
      <div class="cf-meta">
        <b title="${esc(f.filename)}">${esc(f.filename)}</b>
        <small>${esc(fmtBytes(f.bytes))} · ${noText ? '<span class="warn">no text extracted</span>' : esc(f.chars.toLocaleString()) + ' chars extracted'}</small>
      </div>
      <div class="cf-act">
        <a href="/api/context/${f.id}/download" download>Download</a>
        <button class="rm" data-rm="${f.id}">Remove</button>
      </div>
    </div>`;
  }).join('');
  $$('#context-files [data-rm]').forEach(b => b.addEventListener('click', async () => {
    await api('DELETE', `/api/context/${b.dataset.rm}`).catch(() => {});
    await loadContext(); refreshCachedFlags();
    toast('Context file removed');
  }));
}

async function uploadContextFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  // Context files attach to a saved brief — auto-save on first upload.
  if (!currentId) {
    if (!$('#f-brand').value.trim()) { $('#f-brand').focus(); return toast('Enter a brand first, then add files', true); }
    try {
      const saved = await api('POST', '/api/projects', collect());
      currentId = saved.id;
      $('#brief').dataset.editing = saved.id;
      $('#submit-btn').textContent = 'Update brief';
      renderSaved(saved); showRunner(saved);
      await Promise.all([loadBrands(), loadRecent()]);
      toast(saved.reused
        ? `Attaching to “${saved.brand}” #${saved.id}`
        : `Brief saved — “${saved.brand}” #${saved.id}`);
    } catch (err) { return toast(err.message, true); }
  }
  const dz = $('#dropzone'); const orig = $('.dz-inner', dz).innerHTML;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    $('.dz-inner', dz).innerHTML = `Uploading <b>${esc(f.name)}</b> (${i + 1}/${files.length})…`;
    try {
      const r = await fetch(`/api/projects/${currentId}/context?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || r.status); }
    } catch (err) { toast(`${f.name}: ${err.message}`, true); }
  }
  $('.dz-inner', dz).innerHTML = orig;
  await loadContext(); refreshCachedFlags();
  toast(`${files.length} file${files.length > 1 ? 's' : ''} attached`);
}

// ---- export -----------------------------------------------------------------
async function doExport() {
  if (!$$('#runner-list .arun.done').length) return toast('Run at least one agent first', true);
  const btn = $('#export-btn'); btn.disabled = true; btn.textContent = 'Generating…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/export`, { format: $('#export-format').value });
    const res = await pollJob(job);
    await loadOutputs();
    const a = document.createElement('a');
    a.href = `/api/outputs/${res.id}/download`; a.download = res.filename;
    document.body.appendChild(a); a.click(); a.remove();
    toast(`Exported ${res.filename} (${res.agents} agents)`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = 'Generate & download';
  }
}
async function loadOutputs() {
  const files = await api('GET', `/api/projects/${currentId}/outputs`).catch(() => []);
  $('#export-files').innerHTML = files.map(f => `
    <div class="ef">
      <span class="ic">${esc(f.format)}</span>
      <div><b>${esc(f.filename)}</b> <small>· ${esc(f.summary || '')} · ${esc((f.created_at || '').slice(0, 10))}</small></div>
      <a href="/api/outputs/${f.id}/download" download>Download</a>
    </div>`).join('');
}

// ---- settings ---------------------------------------------------------------
async function openSettings() {
  const s = await api('GET', '/api/settings').catch(() => ({}));
  const stat = (id, on) => { const e = $(id); e.textContent = on ? 'Connected.' : 'Not connected.'; e.style.color = on ? 'var(--ok)' : 'var(--muted)'; };
  $('#s-openrouter').value = ''; stat('#s-open-note', s.openrouter_configured);
  $('#s-key').value = ''; stat('#s-key-note', s.anthropic_configured);
  $('#s-brain').value = s.project_brain || '';
  $('#s-brain-chars').textContent = s.brain_chars || 0;
  $('#s-apify').value = ''; stat('#s-apify-note', s.apify_configured);
  const actors = s.apify_actors || {};
  $('#s-actor-site').value = actors.website_crawler || '';
  $('#s-actor-rag').value = actors.rag_browser || '';
  $('#s-actor-serp').value = actors.serp || '';
  $('#s-ahrefs').value = '';
  $('#s-ahrefs-login').value = s.ahrefs_login || '';
  $('#s-ahrefs-pass').value = '';
  stat('#s-ahrefs-note', s.ahrefs_configured);
  if (!s.ahrefs_configured && (s.ahrefs_login || s.ahrefs_password_set)) {
    $('#s-ahrefs-note').textContent = 'Login stored, but no API key — Ahrefs will not be called until a key is added.';
  }
  $('#s-semrush').value = ''; stat('#s-semrush-note', s.semrush_configured);
  $('#s-windsor').value = ''; stat('#s-windsor-note', s.windsor_configured);
  $('#s-dfs-login').value = s.dfs_login || '';
  $('#s-dfs-key').value = '';
  stat('#s-dfs-note', s.dfs_configured);
  if (s.dfs_key_set && !s.dfs_configured) $('#s-dfs-note').textContent = 'Key saved but the Login ID is missing.';
  $('#s-wp-url').value = s.wp_url || '';
  $('#s-wp-user').value = s.wp_user || '';
  $('#s-wp-pass').value = ''; stat('#s-wp-note', s.wp_configured);
  $('#s-pinecone').value = ''; stat('#s-pinecone-note', s.pinecone_configured);
  $('#s-pc-index').value = s.pinecone_index || '';
  $('#s-pc-cloud').value = s.pinecone_cloud || '';
  $('#s-pc-region').value = s.pinecone_region || '';
  /* Default to OFF, matching framework.js. This read 'standard', so simply
     opening Settings and saving switched the deliberation layer on — and because
     saving persists every field, most installs ended up paying for it without
     anyone choosing it. The layer is real and useful; it just must be opted into. */
  $('#s-cognition').value = s.cognition_mode || 'off';
  loadVectorStats();
  loadBrain();
  indexModelNames(s.agent_models);
  /* The roster sentence is RENDERED FROM THE ACTUAL ROSTER, never written out by
     hand. The hardcoded version inherited from SEO Team listed five models that
     this app no longer offers, which is what a hand-written list of a thing the
     code owns always eventually does. */
  renderRosterNote(s.agent_models || []);

  $('#s-models').innerHTML = (s.agent_models || []).map(m => `
    <div class="model-row">
      <div class="mr-name">${esc(m.name)}<small>Agent ${m.n} · ${esc(m.tier_label || 'Deep research')}</small></div>
      <select data-key="${esc(m.key)}">${modelOptionsHTML(m.options, m.model)}</select>
    </div>`).join('');
  $('#settings-modal').classList.remove('hidden');
}
/* Describe the model roster from what the server actually offers, and name the
   two defaults so the role split is visible before anyone opens a dropdown. */
function renderRosterNote(agentModels) {
  const el = $('#s-roster-note');
  if (!el) return;
  const opts = (agentModels.find(m => (m.options || []).length) || {}).options || [];
  if (!opts.length) { el.textContent = 'Every agent runs on this one key.'; return; }

  // What the writers and what the analysis agents currently default to. Read off
  // the live per-agent models rather than restated, so it stays true after an
  // override is saved.
  const byKey = k => (agentModels.find(m => m.key === k) || {}).model;
  const nameOf = id => (opts.find(o => o.id === id) || {}).name || id || '—';
  const writer = nameOf(byKey('blog_writer'));
  const analyst = nameOf(byKey('research'));

  const names = opts.map(o => o.name).join(' · ');
  el.innerHTML = `<b>${opts.length} models, all through this one key:</b> ${esc(names)}.`
    + `<br>Writers and the voice edit default to <b>${esc(writer)}</b>; the analysis agents default to <b>${esc(analyst)}</b>.`;
}

// Save one connector's credentials and immediately prove they work, so an
// invalid key is caught here rather than silently mid-run.
async function saveAndTest({ key, label, btnSel, noteSel, body, clear, missingMsg }) {
  const btn = $(btnSel); const note = $(noteSel);
  const original = btn.textContent;
  btn.disabled = true; btn.textContent = 'Testing…';
  try {
    await api('POST', '/api/settings', body());
    (clear || []).forEach(sel => { const el = $(sel); if (el) el.value = ''; });
    const r = await api('GET', '/api/connectors/test');
    const d = (r.results || {})[key] || {};
    if (!d.configured) { note.textContent = missingMsg; note.style.color = 'var(--muted)'; toast(`${label}: ${missingMsg}`, true); }
    else if (d.ok) { note.textContent = `Connected — ${d.detail}`; note.style.color = 'var(--ok)'; toast(`${label} connected — ${d.detail}`); }
    else { note.textContent = `FAILING — ${d.detail}`; note.style.color = 'var(--bad)'; toast(`${label} rejected these credentials`, true); }
    const h = await api('GET', '/api/health').catch(() => null); if (h) renderHealth(h);
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = original; }
}

const saveAndTestDfs = () => saveAndTest({
  key: 'dataforseo', label: 'DataForSEO', btnSel: '#s-dfs-test', noteSel: '#s-dfs-note',
  clear: ['#s-dfs-key'], missingMsg: 'Not connected — enter both the Login ID and the API key.',
  body: () => { const b = { dfs_login: $('#s-dfs-login').value.trim() };
    const k = $('#s-dfs-key').value.trim(); if (k) b.dfs_api_key = k; return b; }
});

const saveAndTestAhrefs = () => saveAndTest({
  key: 'ahrefs', label: 'Ahrefs', btnSel: '#s-ahrefs-test', noteSel: '#s-ahrefs-note',
  clear: ['#s-ahrefs', '#s-ahrefs-pass'],
  missingMsg: 'Not connected — an API key is required (the login and password alone cannot call the API).',
  body: () => { const b = { ahrefs_login: $('#s-ahrefs-login').value.trim() };
    const k = $('#s-ahrefs').value.trim(); if (k) b.ahrefs_api_key = k;
    const p = $('#s-ahrefs-pass').value.trim(); if (p) b.ahrefs_password = p; return b; }
});

// ---- connector test ---------------------------------------------------------
const CONN_LABEL = {
  apify: 'Apify (master scraper)', dataforseo: 'DataForSEO', ahrefs: 'Ahrefs',
  semrush: 'Semrush', windsor: 'Search Console + GA4', wordpress: 'WordPress backend'
};
async function testConnections() {
  const btn = $('#conn-test-btn'); const el = $('#conn-test');
  btn.disabled = true; btn.textContent = 'Testing…';
  el.innerHTML = '<div class="empty">Calling each API…</div>';
  try {
    const r = await api('GET', '/api/connectors/test');
    const order = ['apify', 'ahrefs', 'dataforseo', 'semrush', 'windsor', 'wordpress'];
    el.innerHTML = order.map(k => {
      const v = r.results[k] || {};
      const cls = !v.configured ? 'off' : (v.ok ? 'ok' : 'bad');
      const state = !v.configured ? 'not set' : (v.ok ? 'working' : 'FAILING');
      return `<div class="ct-row ${cls}"><span class="ct-name">${esc(CONN_LABEL[k] || k)}</span>
        <span class="ct-state">${state}</span><span class="ct-detail">${esc(v.detail || '')}</span></div>`;
    }).join('') + (r.failing.length
      ? `<div class="ct-warn">${r.failing.length} configured connector${r.failing.length > 1 ? 's are' : ' is'} failing authentication — ${r.failing.map(k => CONN_LABEL[k] || k).join(', ')}. Those contribute nothing to a run until fixed.</div>`
      : '')
      + (r.substituting && !r.substitutionUsable
        ? '<div class="ct-warn">First-party data is missing AND no third-party tool is working, so there is nothing to substitute with. Quantitative findings will be written as [data needed] rather than estimated.</div>'
        : '');
    // Push the verified state into each connector's own note too. Otherwise one
    // field says FAILING while the one below it still says "Connected." purely
    // because a key is present — the exact ambiguity this panel exists to remove.
    const NOTE = {
      apify: '#s-apify-note', ahrefs: '#s-ahrefs-note', dataforseo: '#s-dfs-note',
      semrush: '#s-semrush-note', windsor: '#s-windsor-note', wordpress: '#s-wp-note'
    };
    for (const [k, sel] of Object.entries(NOTE)) {
      const el = $(sel); const v = r.results[k];
      if (!el || !v) continue;
      if (!v.configured) { el.textContent = 'Not connected.'; el.style.color = 'var(--muted)'; }
      else if (v.ok) { el.textContent = `Connected — ${v.detail}`; el.style.color = 'var(--ok)'; }
      else { el.textContent = `FAILING — ${v.detail}`; el.style.color = 'var(--bad)'; }
    }
    if (r.failing.length) toast(`${r.failing.length} connector(s) failing — see Settings`, true);
    else toast('All configured connectors are working');
  } catch (err) {
    el.innerHTML = `<div class="ct-warn">${esc(err.message)}</div>`;
  } finally { btn.disabled = false; btn.textContent = 'Test all connections'; }
}

// ---- vector store -----------------------------------------------------------
async function loadVectorStats() {
  const el = $('#vector-stats');
  if (!el) return;
  const v = await api('GET', '/api/vector').catch(() => ({ configured: false }));
  if (!v.configured) {
    el.innerHTML = '<div class="empty">Not connected — add a Pinecone API key above. Everything still works without it; results are simply cached locally only.</div>';
    return;
  }
  const st = v.stats;
  const ns = (st && st.namespaces) || [];
  const total = st ? Number(st.totalRecords || 0) : 0;
  const ls = v.lastStore;
  // "Connected but empty" and "connected but silently failing" look identical
  // from a record count alone, so always say which one this is.
  let storeLine = '';
  if (ls && ls.ok) {
    storeLine = `<div class="vs-row"><span>Last stored</span><b>${esc(String(ls.at).slice(0, 16).replace('T', ' '))} · ${ls.records} records (${esc(ls.agent)})</b></div>`;
  } else if (ls && !ls.ok) {
    storeLine = `<div class="vs-err">Last store FAILED — ${esc(ls.error || 'unknown')} (${esc(String(ls.at).slice(0, 16).replace('T', ' '))})</div>`;
  } else if (!total) {
    storeLine = '<div class="vs-row"><span>Last stored</span><b>never — nothing has run since Pinecone was connected</b></div>';
  }
  const backfill = v.unsynced
    ? `<div class="vs-sync">${v.unsynced} local run${v.unsynced > 1 ? 's' : ''} available to push into the knowledge base
         <button class="btn ghost small" id="vector-backfill" type="button">Backfill</button></div>`
    : '';
  el.innerHTML = `
    <div class="vs-head"><b>${esc(v.index)}</b> · ${esc(v.model)} · ${v.dimension}d · ${esc(v.cloud)}/${esc(v.region)}</div>
    <div class="vs-row"><span>Records stored</span><b>${total.toLocaleString()}</b></div>
    <div class="vs-row"><span>Brands</span><b>${ns.length}</b></div>
    ${ns.slice(0, 8).map(n => `<div class="vs-ns"><span>${esc(n.name.replace(/^brand__/, ''))}</span><b>${Number(n.records || 0).toLocaleString()}</b></div>`).join('')}
    ${storeLine}
    ${v.lastOptimised ? `<div class="vs-row"><span>Last optimised</span><b>${esc(String(v.lastOptimised).slice(0, 16).replace('T', ' '))}</b></div>` : ''}
    ${backfill}
    ${v.error ? `<div class="vs-err">${esc(v.error)}</div>` : ''}`;
  const bf = $('#vector-backfill');
  if (bf) bf.addEventListener('click', backfillVector);
}

async function backfillVector() {
  const btn = $('#vector-backfill');
  btn.disabled = true; btn.textContent = 'Backfilling…';
  try {
    const r = await api('POST', '/api/vector/backfill');
    toast(`Backfilled ${r.runs} run(s) → ${r.records} records stored`);
    await loadVectorStats();
  } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Backfill'; }
}

async function optimiseVector(dryRun) {
  const btn = dryRun ? $('#vector-dry') : $('#vector-optimise');
  btn.disabled = true; btn.textContent = dryRun ? 'Checking…' : 'Optimising…';
  try {
    const r = await api('POST', '/api/vector/optimise', { dry_run: !!dryRun });
    const tot = (r.results || []).reduce((a, x) => a + (dryRun ? (x.wouldRemove || 0) : (x.recordsRemoved || 0)), 0);
    const runs = (r.results || []).reduce((a, x) => a + (x.supersededRuns || 0), 0);
    toast(dryRun
      ? `${runs} superseded run(s) → ${tot} record(s) would be removed`
      : `Optimised — ${runs} superseded run(s), ${tot} record(s) removed`);
    await loadVectorStats();
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = dryRun ? 'Preview optimisation' : 'Optimise now'; }
}

async function consolidateMemory() {
  const btn = $('#vector-consolidate');
  btn.disabled = true; btn.textContent = 'Consolidating…';
  try {
    const r = await api('POST', '/api/vector/consolidate', {});
    const facts = (r.results || []).reduce((a, x) => a + (x.facts || 0), 0);
    toast(facts ? `Consolidated ${facts} durable fact(s) across ${r.brands} brand(s)` : 'Nothing to consolidate yet');
    await loadVectorStats();
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Consolidate memory'; }
}

// ---- project brain files ----------------------------------------------------
async function loadBrain() {
  const r = await api('GET', '/api/brain').catch(() => ({ files: [], brain_chars: 0 }));
  $('#s-brain-chars').textContent = r.brain_chars || 0;
  const el = $('#brain-list');
  if (!r.files.length) { el.innerHTML = '<div class="empty">No brain files yet.</div>'; return; }
  el.innerHTML = r.files.map(f => `
    <div class="bf">
      <b title="${esc(f.name)}">${esc(f.name)}</b>
      <small>${esc(fmtBytes(f.bytes))}</small>
      <button data-brm="${esc(f.name)}">Remove</button>
    </div>`).join('');
  $$('#brain-list [data-brm]').forEach(b => b.addEventListener('click', async () => {
    await api('DELETE', `/api/brain?name=${encodeURIComponent(b.dataset.brm)}`).catch(() => {});
    await loadBrain();
    toast('Brain file removed');
  }));
}
async function uploadBrainFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const btnLabels = $$('#brain-files, #brain-folder').map(i => i.closest('label'));
  btnLabels.forEach(l => l.style.opacity = '.6');
  let ok = 0;
  for (const f of files) {
    const name = f.webkitRelativePath || f.name;
    try {
      const r = await fetch(`/api/brain?name=${encodeURIComponent(name)}`, { method: 'POST', body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
      ok++;
    } catch (err) { toast(`${name}: ${err.message}`, true); }
  }
  btnLabels.forEach(l => l.style.opacity = '');
  await loadBrain();
  toast(`${ok} file${ok !== 1 ? 's' : ''} added to Project Brain`);
}

async function saveSettings() {
  const agent_models = {};
  $$('#s-models select').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models };
  const key = $('#s-key').value.trim(); if (key) body.anthropic_key = key;
  const orKey = $('#s-openrouter').value.trim(); if (orKey) body.openrouter_key = orKey;
  body.dfs_login = $('#s-dfs-login').value.trim();
  body.wp_url = $('#s-wp-url').value.trim();
  body.wp_user = $('#s-wp-user').value.trim();
  body.apify_actors = {
    website_crawler: $('#s-actor-site').value.trim(),
    rag_browser: $('#s-actor-rag').value.trim(),
    serp: $('#s-actor-serp').value.trim()
  };
  const apifyTok = $('#s-apify').value.trim(); if (apifyTok) body.apify_token = apifyTok;
  const dfsKey = $('#s-dfs-key').value.trim(); if (dfsKey) body.dfs_api_key = dfsKey;
  body.ahrefs_login = $('#s-ahrefs-login').value.trim();
  const ahrefs = $('#s-ahrefs').value.trim(); if (ahrefs) body.ahrefs_api_key = ahrefs;
  const ahPass = $('#s-ahrefs-pass').value.trim(); if (ahPass) body.ahrefs_password = ahPass;
  const semrush = $('#s-semrush').value.trim(); if (semrush) body.semrush_key = semrush;
  const win = $('#s-windsor').value.trim(); if (win) body.windsor_api_key = win;
  const wpPass = $('#s-wp-pass').value.trim(); if (wpPass) body.wp_app_password = wpPass;
  body.pinecone_index = $('#s-pc-index').value.trim();
  body.pinecone_cloud = $('#s-pc-cloud').value.trim();
  body.pinecone_region = $('#s-pc-region').value.trim();
  body.cognition_mode = $('#s-cognition').value;
  const pc = $('#s-pinecone').value.trim(); if (pc) body.pinecone_key = pc;
  try {
    await api('POST', '/api/settings', body);
    $('#settings-modal').classList.add('hidden');
    toast('Settings saved');
    const [health, pipeline] = await Promise.all([api('GET', '/api/health'), api('GET', '/api/pipeline')]);
    PIPELINE = pipeline; indexModelNames(PIPELINE); renderHealth(health); renderPipeline();
    if (currentId) { renderRunnerList(); await hydrateRuns(); }
  } catch (err) { toast(err.message, true); }
}

// ---- wire up ----------------------------------------------------------------
$('#brief').addEventListener('submit', submit);
$('#reset-btn').addEventListener('click', () => {
  setTimeout(() => {
    setSkills([]); renderSpec(); renderWorkflowForm(); hideAutofill(); currentId = null;
    DISCOVERED = { brand: {}, competitors: {} }; lastDiscoKey = '';
    renderDiscovered(); setDiscoState('');
    $('#runner').classList.add('hidden'); $('#saved-card').classList.add('hidden');
    $('#context-files').innerHTML = '';
    $('#submit-btn').textContent = 'Save brief & build';
    delete $('#brief').dataset.editing;
  }, 0);
});
$('#run-all').addEventListener('click', runAll);
$('#pick-all')?.addEventListener('change', e => { [...document.querySelectorAll('#runner-list [data-pick]')].forEach(b => b.checked = e.target.checked); syncPickAll(); });
$('#verify-btn')?.addEventListener('click', verifyAndClean);
$('#sharpen-btn')?.addEventListener('click', sharpenToBar);
$('#calibrate-btn')?.addEventListener('click', calibrateBar);

async function sharpenToBar() {
  if (!currentId) { toast('Run the agents first, then sharpen', true); return; }
  const btn = $('#sharpen-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Sharpening…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/sharpen`);
    const res = await pollJob(job, (pct, msg) => { btn.textContent = msg ? `Sharpening… ${pct}%` : 'Sharpening…'; });
    await hydrateRuns();
    const changed = (res.agents || []).filter(a => a.improved);
    if (!changed.length) toast(res.message || 'Already at the bar — nothing needed sharpening.');
    else toast('Sharpened: ' + changed.map(a => `${a.name} ${a.before}→${a.after}${a.met ? ' ✓' : ''}`).join(' · '));
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = label; }
}
async function calibrateBar() {
  if (!currentId) { toast('Run the agents first, then calibrate', true); return; }
  if (!confirm('Calibrate the quality bar by running the quality agents on Claude for this brief. This uses Anthropic credits. Continue?')) return;
  const btn = $('#calibrate-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Calibrating…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/calibrate`);
    const res = await pollJob(job, (pct, msg) => { btn.textContent = msg ? `Calibrating… ${pct}%` : 'Calibrating…'; });
    const ok = (res.bars || []).filter(b => b.bar != null);
    if (!ok.length) toast('Calibration could not set a bar — check the Anthropic key/credits. Default bar (8.5) stays in effect.', true);
    else toast('Bar calibrated on Claude: ' + ok.map(b => `${b.name} ${b.bar}`).join(' · '));
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = label; }
}

// Re-run the verifier → final spine so the moderated final pack is the one shown
// on-screen and exported.
async function verifyAndClean() {
  if (!currentId) { toast('Run the chain first, then verify', true); return; }
  const btn = $('#verify-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Verifying…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/verify-apply`);
    await pollJob(job, (pct, msg) => { btn.textContent = msg ? `Verifying… ${pct || 0}%` : 'Verifying…'; });
    await hydrateRuns();
    toast('Verified & cleaned — the final pack now reflects the verifier’s fixes (sourced, relabelled “Directional”, or removed).');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}
$('#export-btn').addEventListener('click', doExport);

// context dropzone
const dz = $('#dropzone');
$('#context-input').addEventListener('change', e => { uploadContextFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); if (ev !== 'drop' && e.relatedTarget && dz.contains(e.relatedTarget)) return; dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) uploadContextFiles(e.dataTransfer.files); });
$('#f-brand').addEventListener('change', e => tryAutofill(e.target.value));
$('#f-brand').addEventListener('blur', e => tryAutofill(e.target.value));

// Auto-discovery triggers: the brand, its URL and the competitor list are the
// only inputs it needs, so it fires as soon as any of them settles.
['brand', 'url', 'competitors', 'category', 'geography'].forEach(name => {
  const el = $('#brief').elements[name];
  if (!el) return;
  el.addEventListener('blur', () => scheduleDiscovery(150));
  el.addEventListener('input', () => scheduleDiscovery(1400));
});
$('#autofill-dismiss').addEventListener('click', () => { $('#brief').reset(); setSkills([]); renderSpec(); renderWorkflowForm(); hideAutofill(); $('#f-brand').focus(); });
$('#autofill').addEventListener('click', e => {
  if (e.target.id === 'autofill-dismiss') return;
  if (autofillModel) { applyAutofill(autofillModel); toast(`Prefilled from “${autofillModel.brand}”`); }
});
$('#btn-settings').addEventListener('click', openSettings);
// Brain uploads: files + whole folder (webkitdirectory).
$('#brain-folder').webkitdirectory = true;
$('#brain-files').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#brain-folder').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#s-dfs-test').addEventListener('click', saveAndTestDfs);
$('#s-ahrefs-test').addEventListener('click', saveAndTestAhrefs);
$('#conn-test-btn').addEventListener('click', testConnections);
$('#vector-refresh').addEventListener('click', loadVectorStats);
$('#vector-dry').addEventListener('click', () => optimiseVector(true));
$('#vector-optimise').addEventListener('click', () => optimiseVector(false));
$('#vector-consolidate').addEventListener('click', consolidateMemory);
$('#settings-close').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-save').addEventListener('click', saveSettings);
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

boot();
