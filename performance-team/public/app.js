// Performance Marketing - Team — SPA front end. Talks to the zero-dependency Node API.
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

let SKILLS = [], PIPELINE = [], PLAN_OPTS = { search: [], meta: [] };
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

// A grouped <select> of an agent's models: the five open-source options first
// (default is the closest match), the Anthropic equivalent last.
function modelOptionsHTML(options, selected) {
  const group = (label, kind) => {
    const items = (options || []).filter(o => o.kind === kind);
    if (!items.length) return '';
    return `<optgroup label="${esc(label)}">${items.map(o =>
      `<option value="${esc(o.id)}" ${o.id === selected ? 'selected' : ''} title="${esc(o.note || '')}">${esc(o.name)}</option>`
    ).join('')}</optgroup>`;
  };
  return group('Open-source', 'open') + group('Anthropic', 'anthropic');
}

// ---- boot -------------------------------------------------------------------
async function boot() {
  setTimeout(() => {
    $('#splash').classList.add('gone');
    $('#appbar').classList.remove('hidden');
    $('#app').classList.remove('hidden');
  }, 1200);

  const [health, skills, pipeline, planOpts] = await Promise.all([
    api('GET', '/api/health').catch(() => ({})),
    api('GET', '/api/skills').catch(() => []),
    api('GET', '/api/pipeline').catch(() => []),
    api('GET', '/api/planning-options').catch(() => ({ search: [], meta: [] }))
  ]);
  SKILLS = skills; PIPELINE = pipeline; PLAN_OPTS = planOpts; HEALTH = health;
  indexModelNames(PIPELINE);
  renderHealth(health);
  renderPlanning();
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
}

// ---- planning requirement ---------------------------------------------------
function renderPlanning() {
  const chip = (group, val) => `
    <label class="chip" data-group="${group}">
      <input type="checkbox" value="${esc(val)}"><span class="tick">✓</span>${esc(val)}
    </label>`;
  $('#plan-search').innerHTML = (PLAN_OPTS.search || []).map(s => chip('search', s)).join('');
  $('#plan-meta').innerHTML = (PLAN_OPTS.meta || []).map(s => chip('meta', s)).join('');
  // The chip is a <label> wrapping the checkbox, so the browser toggles it
  // natively on click — just mirror the visual state off its change event.
  $$('#plan-search .chip, #plan-meta .chip').forEach(c => {
    const cb = $('input', c);
    cb.addEventListener('change', () => c.classList.toggle('on', cb.checked));
  });
}
function getPlanning() {
  const picked = g => $$(`.plan-grid .chip[data-group="${g}"] input:checked`).map(i => i.value);
  return {
    search: picked('search'),
    display: $('#plan-display').checked,
    meta: picked('meta'),
    dsp: $('#plan-dsp').checked,
    marketplace: $('#plan-marketplace').value.trim(),
    quickcom: $('#plan-quickcom').value.trim(),
    other_platforms: $('#plan-other').value.trim()
  };
}
function setPlanning(pl) {
  const p = pl && typeof pl === 'object' ? pl : {};
  const apply = (g, vals) => {
    const set = new Set((vals || []).map(v => String(v).toLowerCase()));
    $$(`.plan-grid .chip[data-group="${g}"]`).forEach(c => {
      const cb = $('input', c);
      cb.checked = set.has(cb.value.toLowerCase());
      c.classList.toggle('on', cb.checked);
    });
  };
  apply('search', p.search); apply('meta', p.meta);
  const flag = (id, on, sel) => {
    $(id).checked = !!on;
    $(sel).classList.toggle('on', !!on);
  };
  flag('#plan-display', p.display, '.chip[data-toggle="display"]');
  flag('#plan-dsp', p.dsp, '.chip[data-toggle="dsp"]');
  $('#plan-marketplace').value = p.marketplace || '';
  $('#plan-quickcom').value = p.quickcom || '';
  $('#plan-other').value = p.other_platforms || '';
}
// The two standalone tick-boxes need their own visual sync.
['display', 'dsp'].forEach(k => {
  const chip = $(`.chip[data-toggle="${k}"]`);
  if (!chip) return;
  $('input', chip).addEventListener('change', e => chip.classList.toggle('on', e.target.checked));
});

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
function renderPipeline() {
  $('#pipe').innerHTML = PIPELINE.map(a => `
    <li class="${a.status === 'live' ? 'live' : ''}">
      <span class="num">${a.n}</span>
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
  set('platforms', (p.platforms || []).join('\n'));
  set('geography', p.geography); set('objective', p.objective);
  set('core_audience', p.core_audience); set('key_brand_message', p.key_brand_message);
  set('period', p.period); set('budget', p.budget);
  set('influencer_brief', p.influencer_brief);
  set('output_format', p.output_format);
  set('social_handles', kv(p.social_handles));
  set('ad_accounts', kv(p.ad_accounts));
  setPlanning(p.planning);
  setSkills(p.skills);
  // Re-hydrate the auto-discovered panel from what was saved with the brief.
  DISCOVERED = { brand: { ...(p.social_handles || {}) }, competitors: p.competitor_handles || {} };
  if (p.url) DISCOVERED.brand.website = p.url;
  renderDiscovered();
  const n = Object.keys(DISCOVERED.brand).filter(k => k !== '_method' && k !== 'website').length;
  setDiscoState(n ? `${n} handle${n > 1 ? 's' : ''} saved with this brief` : '', n ? 'ok' : '');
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

// Mirror the brand's handles into the hidden manual textarea, which is what the
// brief actually saves.
function syncHandlesField() {
  const el = $('#brief').elements.social_handles;
  if (!el) return;
  const pairs = Object.entries(DISCOVERED.brand || {}).filter(([k]) => k !== '_method' && k !== 'website');
  if (pairs.length) el.value = pairs.map(([k, v]) => `${k}: ${v}`).join('\n');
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
    competitors: v('competitors'), platforms: v('platforms'),
    geography: v('geography'), objective: v('objective'),
    core_audience: v('core_audience'), key_brand_message: v('key_brand_message'),
    period: v('period'), budget: v('budget'),
    influencer_brief: v('influencer_brief'),
    output_format: v('output_format'),
    social_handles: v('social_handles'),
    competitor_handles: DISCOVERED.competitors || {},
    ad_accounts: v('ad_accounts'),
    planning: getPlanning(),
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
    toast(editing ? `Brief #${saved.id} updated` : `Brief saved — “${saved.brand}” #${saved.id}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = $('#brief').dataset.editing ? 'Update brief' : 'Save brief & build';
  }
}

function planSummary(pl) {
  const p = pl && typeof pl === 'object' ? pl : {};
  const bits = [];
  if (p.search?.length) bits.push(`Search: ${p.search.join(', ')}`);
  if (p.display) bits.push('Display');
  if (p.meta?.length) bits.push(`Meta: ${p.meta.join(', ')}`);
  if (p.dsp) bits.push('DSP');
  if (p.marketplace) bits.push(`Marketplace: ${p.marketplace}`);
  if (p.quickcom) bits.push(`Q-com: ${p.quickcom}`);
  if (p.other_platforms) bits.push(`Other: ${p.other_platforms}`);
  return bits.join(' · ');
}

function renderSaved(p) {
  const card = $('#saved-card');
  $('#saved-brand').textContent = p.brand;
  const kv = (label, val) => val ? `<div class="kv"><span>${esc(label)}</span><b>${esc(val)}</b></div>` : '';
  const list = a => (a || []).length ? a.join(', ') : '';
  $('#saved-kvs').innerHTML =
    kv('Brief ID', `#${p.id}`) +
    kv('Category', p.category) +
    kv('Platforms', list(p.platforms)) +
    kv('Competitors', list(p.competitors)) +
    kv('Geography', p.geography) +
    kv('Planning', planSummary(p.planning)) +
    kv('Period', p.period) +
    kv('Budget', p.budget) +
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
const RUN_AGENTS = () => PIPELINE.filter(a => a.n >= 2);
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
    note.innerHTML = '✓ <b>Deep research mode, run as a chain</b> — agents run strictly one after another so each inherits the full context of everything above it. Every agent runs at maximum reasoning effort with live web search, so a single agent typically takes <b>several minutes</b> and the full 11-agent chain considerably longer. The row shows a live timer while it works. Results are stored against the brand and reused until you ReRun.';
  }
  if (project.output_format) $('#export-format').value = project.output_format;
  renderRunnerList();
  $('#runner').classList.remove('hidden');
}

function modelSelect(a) {
  return `<span class="model-pick" title="Deep-research model for this agent — the 5 strongest open-source reasoning models, plus the Anthropic equivalent">
    <select data-model="${esc(a.key)}">${modelOptionsHTML(a.options, a.model)}</select>
  </span>`;
}

function renderRunnerList() {
  $('#runner-list').innerHTML = RUN_AGENTS().map(a => `
    <div class="arun" id="arun-${a.key}" data-key="${a.key}">
      <div class="arun-top">
        ${a.optional
          ? `<label class="agent-pick" title="Include ${esc(a.name)} in this brief's chain — untick to skip it entirely">
               <input type="checkbox" data-enable="${a.key}" checked><span class="tick">✓</span>
             </label>`
          : `<span class="agent-pick fixed" title="Compulsory — the chain's context is built on this agent">✓</span>`}
        <span class="num">${a.n}</span>
        <div class="arun-meta">
          <div class="arun-name">${esc(a.name)}
            <span class="tag ${modelClass(a.model)}" title="Deep research — max reasoning effort + live web search">${esc(modelShort(a.model))}</span>
            ${a.optional ? '<span class="opt-tag">optional</span>' : ''}
          </div>
          <div class="arun-sub">${esc(a.role)}</div>
        </div>
        <div class="arun-state">
          ${modelSelect(a)}
          <span class="saved-pill hidden">saved</span>
          <span class="mode-pill hidden"></span>
          <span class="state-pill">idle</span>
          <button class="run-btn" data-run="${a.key}" title="Run — serves the stored result when the inputs are unchanged">Run</button>
          <button class="run-btn rerun" data-rerun="${a.key}" title="ReRun — always re-runs the model from scratch (ignores the stored result)">ReRun</button>
          <button class="run-btn stop hidden" data-stop="${a.key}" title="Stop this agent now — cancels the model call in flight">Stop</button>
          <span class="caret">▶</span>
        </div>
      </div>
      <div class="prog"><span></span></div>
      <div class="arun-body"><div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div></div>
    </div>`).join('');

  $$('#runner-list .arun').forEach(row => {
    const key = row.dataset.key;
    $('.arun-top', row).addEventListener('click', e => {
      if (e.target.closest('[data-run],[data-rerun],[data-model]')) return;
      row.classList.toggle('open');
    });
    $('[data-run]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key); });
    $('[data-rerun]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key, false, true); });
    $('[data-model]', row).addEventListener('click', e => e.stopPropagation());
    $('[data-model]', row).addEventListener('change', e => setAgentModel(key, e.target.value));
    $('[data-stop]', row).addEventListener('click', e => { e.stopPropagation(); stopOne(key); });
    const pick = $('[data-enable]', row);
    if (pick) {
      pick.closest('.agent-pick').addEventListener('click', e => e.stopPropagation());
      pick.addEventListener('change', e => setAgentEnabled(key, e.target.checked));
    }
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
const JOB_OF = {};   // agent key → the job id currently running for it
const STOPPED = new Set();  // agents the user stopped, so the error reads as "stopped"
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
  $$('[data-run],[data-rerun]', row).forEach(b => { b.disabled = state === 'running'; });
  // Stop replaces Run/ReRun for the duration of the run.
  const stopBtn = $('[data-stop]', row);
  if (stopBtn) { stopBtn.classList.toggle('hidden', state !== 'running'); stopBtn.disabled = false; }
  const mp = $('.mode-pill', row);
  if (extra.mode) { mp.textContent = extra.mode; mp.className = `mode-pill ${extra.mode}`; }
  else if (state === 'idle' || state === 'running') mp.classList.add('hidden');
}
function setProg(key, pct) { const s = $(`#arun-${key} .prog span`); if (s) s.style.width = `${pct}%`; }

async function pollJob(jobId, onProg) {
  for (;;) {
    const j = await api('GET', `/api/jobs/${jobId}`).catch(() => null);
    if (!j) throw new Error('job lost');
    if (onProg) onProg(j.progress, j.message);
    if (j.done) { if (j.error) throw new Error(j.error); return j.result; }
    await new Promise(r => setTimeout(r, 700));
  }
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

  RUNNING.add(key);
  const fresh = forceFreshArg !== null ? forceFreshArg : forceFresh();
  setState(key, 'running', { label: fresh ? 'starting fresh run…' : 'starting…' });
  setProg(key, 8);
  startClock(key);
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/run/${key}${fresh ? '?fresh=1' : ''}`);
    JOB_OF[key] = job;
    const res = await pollJob(job, (pct) => setProg(key, Math.max(8, pct)));
    stopClock(key);
    setProg(key, 100);
    setState(key, 'done', { label: res.cached ? 'from database' : 'done', mode: res.mode });
    await loadRunOutput(key, true);
    if (!silent) toast(res.cached
      ? `${agentName(key)} served from the database — no tokens used`
      : `${agentName(key)} complete (${res.mode})`);
    if (!silent) { refreshCachedFlags(); refreshChain(); }
    return res;
  } catch (err) {
    stopClock(key);
    const wasStopped = STOPPED.has(key) || /stopped by user/i.test(err.message);
    STOPPED.delete(key);
    setState(key, wasStopped ? 'idle' : 'error', { label: wasStopped ? 'stopped' : 'error' });
    $(`#arun-${key} .arun-body`).innerHTML = wasStopped
      ? '<p class="note" style="padding:10px 0">Stopped by you. Nothing was saved for this agent — press Run to start it again.</p>'
      : `<p style="color:var(--bad);font-size:13px;padding:10px 0">${esc(err.message)}</p>`;
    if (!silent) toast(wasStopped ? `${agentName(key)} stopped` : err.message, !wasStopped);
    throw err;
  } finally {
    RUNNING.delete(key);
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
async function runAll() {
  if (runnerBusy) return;
  runnerBusy = true;
  const btn = $('#run-all'); btn.disabled = true;
  // Only the agents ticked for this brief, still in 2 → 12 order.
  const chain = await api('GET', `/api/projects/${currentId}/chain`).catch(() => ({}));
  const order = RUN_AGENTS().map(a => a.key).filter(k => !chain[k] || chain[k].enabled !== false);
  order.forEach(k => { setState(k, 'running', { label: 'queued' }); setProg(k, 4); });
  try {
    let cached = 0, ran = 0;
    for (let i = 0; i < order.length; i++) {
      btn.textContent = `Running ${i + 1}/${order.length}…`;
      const r = await runOne(order[i], true).catch(() => null);
      if (r && r.cached) { cached++; continue; }
      if (r) { ran++; continue; }
      // This agent broke (or was stopped). Everything below depends on its
      // output, so the chain HALTS here — the rest wait rather than running on
      // a hole in the context.
      const waiting = order.slice(i + 1);
      waiting.forEach(k => { setState(k, 'idle', { label: 'waiting' }); setProg(k, 0); });
      const stopped = $(`#arun-${order[i]} .state-pill`)?.textContent === 'stopped';
      toast(stopped
        ? `Chain stopped at ${agentName(order[i])} — ${waiting.length} agent${waiting.length === 1 ? '' : 's'} below are waiting. Run all again to resume from here.`
        : `Chain halted at ${agentName(order[i])} — ${waiting.length} agent${waiting.length === 1 ? '' : 's'} below are waiting for its output. Fix or ReRun it, then Run all again.`, true);
      return;
    }
    toast(cached ? `Chain complete — ${ran} run live, ${cached} served from the database` : 'Chain complete — all agents run live');
  } finally {
    runnerBusy = false; btn.disabled = false; btn.textContent = 'Run all agents';
    refreshChain();
  }
}

// Switch an optional agent on or off for this brief. A switched-off agent is
// skipped by Run all, can't be run individually, and — importantly — no longer
// blocks the agents below it in the chain.
async function setAgentEnabled(key, enabled) {
  const box = $(`#arun-${key} [data-enable]`);
  try {
    await api('POST', `/api/projects/${currentId}/agents`, { agent: key, enabled });
    toast(enabled ? `${agentName(key)} included in the chain` : `${agentName(key)} will be skipped`);
    await refreshChain();
  } catch (err) {
    if (box) box.checked = !enabled;          // put the tick back
    toast(err.message, true);
  }
}

// Stop one agent mid-run: cancels the model call in flight on the server.
async function stopOne(key) {
  const job = JOB_OF[key];
  if (!job) return toast(`${agentName(key)} is not running`, true);
  const btn = $(`#arun-${key} [data-stop]`);
  if (btn) { btn.disabled = true; btn.textContent = 'Stopping…'; }
  STOPPED.add(key);
  try {
    await api('POST', `/api/jobs/${job}/stop`);
    toast(`Stopping ${agentName(key)}…`);
  } catch (err) {
    STOPPED.delete(key);
    toast(err.message, true);
    if (btn) { btn.disabled = false; btn.textContent = 'Stop'; }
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

// Reflect chain integrity: an agent that is still waiting on agents above it
// is marked "waiting", and its Run buttons are disabled so it can't be started
// into an incomplete context.
async function refreshChain() {
  if (!currentId) return;
  const chain = await api('GET', `/api/projects/${currentId}/chain`).catch(() => ({}));
  for (const [key, s] of Object.entries(chain)) {
    const row = $(`#arun-${key}`); if (!row) continue;
    // Mirror the stored on/off state, then reflect skipped vs waiting.
    const box = $('[data-enable]', row);
    if (box) box.checked = s.enabled;
    row.classList.toggle('skipped', !s.enabled);
    if (!s.enabled) {
      row.classList.remove('blocked');
      $('.state-pill', row).textContent = 'skipped';
      $$('[data-run],[data-rerun]', row).forEach(b => {
        b.disabled = true;
        b.title = `${agentName(key)} is switched off for this brief — tick it to include it`;
      });
      const body = $('.arun-body', row);
      if (body && body.textContent.trim().length < 90) {
        body.innerHTML = '<p class="note" style="padding:10px 0">Switched off for this brief. It is skipped by <b>Run all</b> and does not hold up the agents below it. Tick the box to include it.</p>';
      }
      continue;
    }
    // Coming back from skipped: restore the idle state rather than leaving the
    // "skipped" pill and message behind.
    if ($('.state-pill', row).textContent === 'skipped') {
      $('.state-pill', row).textContent = s.done ? 'done' : 'idle';
      const body = $('.arun-body', row);
      if (body && /Switched off for this brief/.test(body.textContent)) {
        body.innerHTML = '<div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div>';
        if (s.done) loadRunOutput(key, false);
      }
    }
    const blocked = s.blocked && !s.done;
    row.classList.toggle('blocked', blocked);
    $$('[data-run],[data-rerun]', row).forEach(b => {
      b.disabled = blocked;
      b.title = blocked
        ? `Waiting for ${s.missingNames.join(', ')} — this agent needs the finished output of every agent above it`
        : b.dataset.rerun ? 'ReRun — always re-runs the model from scratch' : 'Run — serves the stored result when the inputs are unchanged';
    });
    if (blocked && !row.classList.contains('running')) {
      $('.state-pill', row).textContent = 'waiting';
      const body = $('.arun-body', row);
      if (body && body.textContent.trim().length < 40) {
        body.innerHTML = `<p class="note" style="padding:10px 0">Waiting for <b>${esc(s.missingNames.join(', '))}</b>. Every agent works from the complete output of the agents above it, so this one starts only once they have finished.</p>`;
      }
    }
  }
}

// Load any existing runs for the current brief into the runner.
async function hydrateRuns() {
  const runs = await api('GET', `/api/projects/${currentId}/runs`).catch(() => []);
  const done = new Set(runs.map(r => r.agent));
  for (const a of RUN_AGENTS()) if (done.has(a.key)) await loadRunOutput(a.key, false);
  await Promise.all([loadOutputs(), loadContext(), refreshCachedFlags(), refreshChain()]);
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
      toast(`Brief saved — “${saved.brand}” #${saved.id}`);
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
  const PLAT_LABEL = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', linkedin: 'LinkedIn', x: 'X', pinterest: 'Pinterest', reddit: 'Reddit' };
  $('#apify-auto').innerHTML = Object.entries(s.apify_actors_auto || {}).map(([k, actor]) =>
    `<span class="aa"><span class="tick">✓</span><span class="pl">${esc(PLAT_LABEL[k] || k)}</span><span class="ac">${esc(actor)}</span></span>`).join('');
  $('#s-windsor').value = ''; stat('#s-windsor-note', s.windsor_configured);
  $('#s-dfs-login').value = s.dfs_login || '';
  $('#s-dfs-pass').value = ''; stat('#s-dfs-note', s.dfs_configured);
  loadBrain();
  indexModelNames(s.agent_models);
  $('#s-models').innerHTML = (s.agent_models || []).map(m => `
    <div class="model-row">
      <div class="mr-name">${esc(m.name)}<small>Agent ${m.n} · ${esc(m.tier_label || 'Deep research')}</small></div>
      <select data-key="${esc(m.key)}">${modelOptionsHTML(m.options, m.model)}</select>
    </div>`).join('');
  $('#settings-modal').classList.remove('hidden');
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
  const apifyTok = $('#s-apify').value.trim(); if (apifyTok) body.apify_token = apifyTok;
  const dfsPass = $('#s-dfs-pass').value.trim(); if (dfsPass) body.dfs_password = dfsPass;
  const win = $('#s-windsor').value.trim(); if (win) body.windsor_api_key = win;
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
    setSkills([]); setPlanning({}); hideAutofill(); currentId = null;
    DISCOVERED = { brand: {}, competitors: {} }; lastDiscoKey = '';
    renderDiscovered(); setDiscoState('');
    $('#runner').classList.add('hidden'); $('#saved-card').classList.add('hidden');
    $('#context-files').innerHTML = '';
    $('#submit-btn').textContent = 'Save brief & build';
    delete $('#brief').dataset.editing;
  }, 0);
});
$('#run-all').addEventListener('click', runAll);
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

// Run the Fact & Source Verifier over the current outputs, then apply its changes
// so the moderated output is the one shown on-screen and exported.
async function verifyAndClean() {
  if (!currentId) { toast('Save a brief and run some agents first', true); return; }
  const btn = $('#verify-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Verifying…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/verify-apply`);
    const res = await pollJob(job, (pct) => { btn.textContent = `Verifying… ${pct || 0}%`; });
    await hydrateRuns(); // reload every agent card — now showing the moderated output
    if (!res || !res.edits) toast('Verifier found nothing to change — the output is already sourced.');
    else toast(`Verified & cleaned: ${res.relabelled} claim(s) relabelled “Directional”, ${res.removed} removed across ${res.agentsChanged} agent(s). Output and export now reflect this.`);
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
$('#autofill-dismiss').addEventListener('click', () => { $('#brief').reset(); setSkills([]); setPlanning({}); hideAutofill(); $('#f-brand').focus(); });
$('#autofill').addEventListener('click', e => {
  if (e.target.id === 'autofill-dismiss') return;
  if (autofillModel) { applyAutofill(autofillModel); toast(`Prefilled from “${autofillModel.brand}”`); }
});
$('#btn-settings').addEventListener('click', openSettings);
// Brain uploads: files + whole folder (webkitdirectory).
$('#brain-folder').webkitdirectory = true;
$('#brain-files').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#brain-folder').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#settings-close').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-save').addEventListener('click', saveSettings);
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

boot();
