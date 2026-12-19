// Q+ AI — SPA front end. Talks to the zero-dependency Node API.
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
let currentId = null, autofillModel = null, HEALTH = {};
let MODEL_NAMES = {};   // id → display name, built from the options the server sends

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 3600);
}
const isOpen = m => String(m || '').includes('/');
const modelClass = m => isOpen(m) ? 'open' : 'opus';
const modelShort = m => MODEL_NAMES[m] || String(m || '').split('/').pop().replace(/-/g, ' ');
function indexModelNames(list) {
  for (const a of list || []) for (const o of (a.options || [])) MODEL_NAMES[o.id] = o.name;
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const usd = v => v == null ? '—' : v < 0.01 ? `$${v.toFixed(4)}` : v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`;
const mins = v => v == null ? '—' : v < 60 ? `~${v} min` : `~${(v / 60).toFixed(1)} hr`;

/* A grouped <select> of an agent's models. Each option carries the cost of
   running THIS agent on THAT model and the expected time, because the
   specification asks the user to choose with both in front of them — a dropdown
   of five model names alone does not let anyone make that decision. */
function modelOptionsHTML(options, selected) {
  const group = (label, kind) => {
    const items = (options || []).filter(o => o.kind === kind);
    if (!items.length) return '';
    return `<optgroup label="${esc(label)}">${items.map(o => {
      const cost = o.measured_usd != null ? `${usd(o.measured_usd)} measured` : `~${usd(o.est_usd)}`;
      const time = o.measured_minutes != null ? `${o.measured_minutes} min measured` : `~${o.est_minutes} min`;
      return `<option value="${esc(o.id)}" ${o.id === selected ? 'selected' : ''} title="${esc(o.note || '')}">${esc(o.name)} · ${esc(cost)} · ${esc(time)}</option>`;
    }).join('')}</optgroup>`;
  };
  return group('OpenRouter — open weights', 'open') + group('Anthropic', 'anthropic');
}

// The cost and time chips shown under an agent's name.
function metaChips(a) {
  const measured = a.measured_runs > 0;
  const cost = measured && a.measured_usd != null
    ? `<span class="meta-chip cost measured" title="Median of ${a.measured_runs} completed run(s) of this agent on this model"><b>${esc(usd(a.measured_usd))}</b> measured</span>`
    : `<span class="meta-chip cost" title="Estimated from this agent's token shape and this model's published price"><b>~${esc(usd(a.est_usd))}</b> per run</span>`;
  const time = measured && a.measured_minutes != null
    ? `<span class="meta-chip time measured" title="Median of ${a.measured_runs} completed run(s)"><b>${a.measured_minutes} min</b> measured</span>`
    : `<span class="meta-chip time" title="Expected run time on this model"><b>${esc(mins(a.est_minutes))}</b></span>`;
  return `<div class="agent-meta">${cost}${time}</div>`;
}

// ---- boot -------------------------------------------------------------------
async function boot() {
  setTimeout(() => {
    $('#splash').classList.add('gone');
    $('#appbar').classList.remove('hidden');
    $('#app').classList.remove('hidden');
  }, 1200);

  const [health, skills, pipeline] = await Promise.all([
    api('GET', '/api/health').catch(() => ({})),
    api('GET', '/api/skills').catch(() => []),
    api('GET', '/api/pipeline').catch(() => [])
  ]);
  SKILLS = skills; PIPELINE = pipeline; HEALTH = health;
  indexModelNames(PIPELINE);
  renderHealth(health);
  renderSkills();
  renderPipeline();
  await Promise.all([loadBrands(), loadRecent()]);
}

function renderHealth(h) {
  HEALTH = h;
  const onO = h.openrouter === 'connected';
  $('#pill-open').classList.toggle('on', onO);
  $('#pill-open-txt').textContent = onO ? 'OpenRouter ready' : 'No OpenRouter key';
  const onA = h.anthropic === 'connected';
  $('#pill-anthropic').classList.toggle('on', onA);
  $('#pill-anthropic-txt').textContent = onA ? 'Anthropic ready' : 'Anthropic (optional)';
  const onR = !!(h.data && h.data.quora); // /api/health words Quora as 'readable', not 'connected' like the model keys
  const pr = $('#pill-quora');
  if (pr) {
    pr.classList.toggle('on', onR);
    // There is no "Quora app" to connect — Quora publishes no API. Reading Quora
    // is entirely a function of whether Apify is configured, so say that.
    $('#pill-quora-txt').textContent = onR ? 'Quora readable (Apify)' : 'Quora unreadable — add Apify';
  }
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
    cb.addEventListener('change', () => { chip.classList.toggle('on', cb.checked); updateSkillCount(); });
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

// ---- the period -------------------------------------------------------------
// The length between the two dates is what the execution agent builds its daily
// chart against, so it is computed and shown rather than left to be worked out.
function updateRangeLength() {
  const s = $('#f-start').value, e = $('#f-end').value;
  const el = $('#range-len');
  if (!s || !e) { el.className = 'range-len empty'; el.textContent = 'Pick both dates'; return; }
  const days = Math.round((new Date(e) - new Date(s)) / 86400000);
  if (days < 0) { el.className = 'range-len empty'; el.textContent = 'End date is before the start'; return; }
  el.className = 'range-len';
  el.textContent = `${days} days · ${Math.round(days / 7)} weeks`;
}

// ---- pipeline ---------------------------------------------------------------
function renderPipeline() {
  $('#pipe').innerHTML = PIPELINE.filter(a => a.key !== 'form').map(a => `
    <li class="${a.status === 'live' ? 'live' : ''}">
      <span class="num">${esc(a.specN || a.badge || a.n)}</span>
      <div>
        <div class="pl-name">${esc(a.name)}
          <span class="tag ${modelClass(a.model)}" title="Deep research — maximum reasoning effort with live web search">${esc(modelShort(a.model))}</span>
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
  if ($('#brief').dataset.editing) return;   // don't clobber an in-progress edit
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
  set('brand', p.brand); set('category', p.category); set('url', p.url);
  set('competitors', (p.competitors || []).join('\n'));
  set('period_start', p.period_start); set('period_end', p.period_end);
  set('objective', p.objective); set('inorganic_budget', p.inorganic_budget);
  set('geography', p.geography); set('output_format', p.output_format);
  setSkills(p.skills);
  updateRangeLength();
  // Re-hydrate the discovered panel from what was saved with the brief.
  DISCOVERED = {
    brand: p.quora_presence || {},
    competitors: p.competitor_presence || {},
    category_communities: (p.quora_presence && p.quora_presence.category_communities) || []
  };
  renderDiscovered();
  const n = ((p.quora_presence || {}).community_detail || []).length;
  setDiscoState(n ? `${n} communities saved with this brief` : '', n ? 'ok' : '');
  lastDiscoKey = `${p.brand}|${(p.competitors || []).join('\n')}|${p.category || ''}|${p.geography || ''}`;
}
function hideAutofill() { $('#autofill').classList.remove('show'); autofillModel = null; }

// ---- automatic Quora-presence discovery ------------------------------------
// The user never fills this section. Whenever the brand, category or competitor
// list settles, we go and find where the conversation actually lives and render
// it straight into the form.
let DISCOVERED = { brand: {}, competitors: {}, category_communities: [] };
let discoTimer = null, discoSeq = 0, lastDiscoKey = '';

const subUrl = (c) => {
  const name = typeof c === 'string' ? c : (c && (c.name || c.slug)) || '';
  const kind = (c && c.kind) === 'space' ? 'space' : 'topic';
  if (c && c.url) return c.url;
  return kind === 'space'
    ? `https://${String(name).toLowerCase().replace(/[^a-z0-9-]/g, '')}.quora.com/`
    : `https://www.quora.com/topic/${encodeURIComponent(String(name).trim().replace(/\s+/g, '-'))}`;
};
const kindTag = c => ((c && c.kind) === 'space' ? 'Space' : 'Topic');
const compact = n => !n ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);

function setDiscoState(text, cls = '') {
  const el = $('#disco-state');
  el.textContent = text ? `· ${text}` : '';
  el.className = `disco-state ${cls}`;
}

function subChips(list, ownName) {
  if (!list || !list.length) return '<div class="de-none">No communities found.</div>';
  return `<div class="sub-list">${list.slice(0, 14).map(s => {
    const own = ownName && s.name === ownName;
    return `<a class="sub${own ? ' own' : ''}" href="${esc(subUrl(s.name))}" target="_blank" rel="noopener" title="${esc(s.title || '')}">
      <b>${esc(s.name)}</b> <span class="kind">${kindTag(s)}</span>${s.followers != null ? `<span class="n">${esc(compact(s.followers))}</span>` : ''}</a>`;
  }).join('')}</div>`;
}

function renderDiscovered() {
  const groups = $('#disco-groups');
  const empty = $('#disco-empty');
  const b = DISCOVERED.brand || {};
  const entities = [];
  const brandSubs = b.community_detail || [];
  if (brandSubs.length || b.own) {
    entities.push({
      name: $('#f-brand').value.trim() || 'Brand', own: true,
      subs: brandSubs, ownName: b.own && b.own.name,
      note: b.own_space ? `runs Space ${b.own_space.name}${b.own_space.followers != null ? ` · ${compact(b.own_space.followers)} followers` : ''}` : 'runs no Space of its own'
    });
  }
  for (const [n, c] of Object.entries(DISCOVERED.competitors || {})) {
    entities.push({
      name: n, own: false,
      subs: (c.discussion || []).map(d => ({ name: d.name, title: `${d.mentions} post(s) in the last year` })),
      ownName: c.own && c.own.name,
      note: c.own_space ? `runs Space ${c.own_space.name}${c.own_space.followers != null ? ` · ${compact(c.own_space.followers)} followers` : ''}` : 'runs no Space of its own'
    });
  }
  const cat = DISCOVERED.category_communities || [];
  if (cat.length) entities.push({ name: 'Category communities', own: false, category: true, subs: cat, note: 'unclaimed territory — nobody\'s brand ground' });

  if (!entities.length) { groups.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  groups.innerHTML = entities.map(e => `
    <div class="disco-ent">
      <div class="de-name">${esc(e.name)}
        <span class="de-tag ${e.own ? '' : 'comp'}">${e.category ? 'category' : e.own ? 'brand' : 'competitor'}</span>
        <span style="font-weight:600;color:var(--muted);text-transform:none">${esc(e.note || '')}</span>
      </div>
      ${subChips(e.subs, e.ownName)}
    </div>`).join('');
}

async function discoverQuora(force = false) {
  const f = $('#brief').elements;
  const brand = $('#f-brand').value.trim();
  const competitors = (f.competitors?.value || '').trim();
  const category = (f.category?.value || '').trim();
  const geography = (f.geography?.value || '').trim();
  if (!brand) return;
  const key = `${brand}|${competitors}|${category}|${geography}`;
  if (!force && key === lastDiscoKey) return;   // nothing changed
  lastDiscoKey = key;

  const seq = ++discoSeq;
  setDiscoState('finding the communities…', 'working');
  try {
    const { job } = await api('POST', '/api/discover-quora', { brand, competitors, category, geography });
    const res = await pollJob(job);
    if (seq !== discoSeq) return;               // a newer discovery superseded this one
    if (res && res.unconfigured) {
      // Say what is missing and how to fix it, rather than showing an empty panel
      // that looks like "this brand is not on Quora".
      DISCOVERED = { brand: {}, competitors: {}, category_communities: [] };
      renderDiscovered();
      $('#disco-empty').innerHTML = `${esc(res.message)} <button class="link-cta" id="disco-settings-cta">Open Settings →</button>`;
      $('#disco-settings-cta')?.addEventListener('click', openSettings);
      setDiscoState('lookup not configured', 'warn');
      return;
    }
    DISCOVERED = res || { brand: {}, competitors: {}, category_communities: [] };
    renderDiscovered();
    const n = ((DISCOVERED.brand || {}).community_detail || []).length;
    const c = Object.keys(DISCOVERED.competitors || {}).length;
    setDiscoState(n ? `${n} communities for the brand${c ? ` · ${c} competitor${c > 1 ? 's' : ''} checked` : ''}` : 'none found', n ? 'ok' : 'warn');
  } catch (err) {
    if (seq !== discoSeq) return;
    setDiscoState(`lookup failed — ${err.message}`, 'warn');
  }
}
function scheduleDiscovery(delay = 900) {
  clearTimeout(discoTimer);
  discoTimer = setTimeout(() => discoverQuora(), delay);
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
    period_start: v('period_start'), period_end: v('period_end'),
    objective: v('objective'), inorganic_budget: v('inorganic_budget'),
    geography: v('geography'), output_format: v('output_format'),
    quora_presence: DISCOVERED.brand || {},
    competitor_presence: DISCOVERED.competitors || {},
    skills: getSkills()
  };
}
async function submit(e) {
  e.preventDefault();
  const brandField = $('#f-brand').closest('.field');
  if (!$('#f-brand').value.trim()) {
    brandField.classList.add('invalid'); $('#f-brand').focus();
    return toast('Brand Name is required', true);
  }
  brandField.classList.remove('invalid');
  const s = $('#f-start').value, en = $('#f-end').value;
  if (s && en && new Date(en) < new Date(s)) return toast('The end date is before the start date', true);

  const editing = $('#brief').dataset.editing;
  const btn = $('#submit-btn');
  btn.disabled = true; btn.textContent = editing ? 'Updating…' : 'Saving…';
  try {
    const saved = editing
      ? await api('PUT', `/api/projects/${editing}`, collect())
      : await api('POST', '/api/projects', collect());
    currentId = saved.id;
    // Stay on the brief just saved — otherwise every subsequent save would POST
    // a brand-new brief and the runner would look as though it lost its outputs.
    // Use "Clear" to deliberately start a new one.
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

function periodText(p) {
  if (!p.period_start || !p.period_end) return p.period_start || p.period_end || '';
  const days = Math.round((new Date(p.period_end) - new Date(p.period_start)) / 86400000);
  return `${p.period_start} → ${p.period_end} (${days} days)`;
}

function renderSaved(p) {
  const card = $('#saved-card');
  $('#saved-brand').textContent = p.brand;
  const kv = (label, val) => val ? `<div class="kv"><span>${esc(label)}</span><b>${esc(val)}</b></div>` : '';
  const list = a => (a || []).length ? a.join(', ') : '';
  const subs = ((p.quora_presence || {}).community_detail || []).length;
  $('#saved-kvs').innerHTML =
    kv('Brief ID', `#${p.id}`) +
    kv('Category', p.category) +
    kv('Competitors', list(p.competitors)) +
    kv('Period', periodText(p)) +
    kv('Objective', (p.objective || '').slice(0, 90)) +
    kv('In-organic budget', p.inorganic_budget) +
    kv('Geography', p.geography) +
    kv('Communities found', subs || '') +
    kv('Output', (p.output_format || '').toUpperCase()) +
    kv('Skills attached', (p.skills || []).length) +
    `<div class="savebtns"><button class="btn ghost small" id="saved-edit">Edit this brief</button></div>`;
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
const RUN_AGENTS = () => PIPELINE.filter(a => a.key !== 'form');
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
    note.innerHTML = '✓ <b>Deep research mode, run as a chain</b> — every agent runs at maximum reasoning effort with live web research, so a single agent takes <b>several minutes</b> and the full chain considerably longer. Each row shows a live work log while it runs. Results are stored against the brand and reused until you ReRun.';
  }
  if (project.output_format) $('#export-format').value = project.output_format;
  renderRunnerList();
  refreshChainCost();
  $('#runner').classList.remove('hidden');
}

// What the whole chain costs and takes on the currently selected models — shown
// before the user presses Run all, not discovered afterwards on the bill.
async function refreshChainCost() {
  const el = $('#chain-cost');
  if (!el) return;
  const [c, spend] = await Promise.all([
    api('GET', '/api/chain-cost').catch(() => null),
    currentId ? api('GET', `/api/projects/${currentId}/spend`).catch(() => null) : Promise.resolve(null)
  ]);
  if (!c) { el.innerHTML = ''; return; }
  const bits = [
    `Full chain on the models selected: <span class="cc-num">${esc(c.formatted)}</span>`,
    `<span class="cc-sep">·</span> about <span class="cc-num">${esc(mins(c.minutes))}</span> of run time`
  ];
  if (spend && spend.live_runs) {
    bits.push(`<span class="cc-sep">·</span> spent on this brief so far: <span class="cc-num">${esc(spend.spent_formatted)}</span> across ${spend.live_runs} live run${spend.live_runs > 1 ? 's' : ''}`);
    if (spend.remaining_agents) bits.push(`<span class="cc-sep">·</span> ${spend.remaining_agents} agent${spend.remaining_agents > 1 ? 's' : ''} left, about <span class="cc-num">${esc(spend.remaining_formatted)}</span>`);
  }
  el.innerHTML = bits.join(' ');
}

function modelSelect(a) {
  return `<span class="model-pick" title="The five OpenRouter models, each with what this agent costs on it and how long it takes">
    <select data-model="${esc(a.key)}">${modelOptionsHTML(a.options, a.model)}</select>
  </span>`;
}

// The agent's declared workflow — always visible in the expanded row, so the
// user can see what an agent is going to do before running it and what it is
// doing while it runs.
function workflowPanel(a) {
  if (!a.workflow || !a.workflow.length) return '';
  return `<div class="wf-panel">
    <h5>Workflow — what this agent does</h5>
    <ol>${a.workflow.map(w => `<li>${esc(w)}</li>`).join('')}</ol>
  </div>`;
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
        <span class="num">${esc(a.specN || a.badge || a.n)}</span>
        <div class="arun-meta">
          <div class="arun-name">${esc(a.name)}
            <span class="tag ${modelClass(a.model)}" title="Deep research — maximum reasoning effort + live web search">${esc(modelShort(a.model))}</span>
            ${a.optional ? '<span class="opt-tag">optional</span>' : ''}
          </div>
          <div class="arun-sub">${esc(a.role)}</div>
          ${metaChips(a)}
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
      <div class="arun-body">
        ${workflowPanel(a)}
        <div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div>
      </div>
    </div>`).join('');

  $$('#runner-list .arun').forEach(row => {
    const key = row.dataset.key;
    $('.arun-top', row).addEventListener('click', e => {
      if (e.target.closest('[data-run],[data-rerun],[data-stop],[data-model],[data-enable]')) return;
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

// Persist a per-agent model choice and refresh its cost, runtime and metadata.
async function setAgentModel(agentKey, model) {
  try {
    const r = await api('POST', '/api/agent-model', { agent: agentKey, model });
    const i = PIPELINE.findIndex(x => x.key === agentKey);
    if (i >= 0) PIPELINE[i] = { ...PIPELINE[i], ...r };
    indexModelNames(PIPELINE);
    const row = $(`#arun-${agentKey}`);
    if (row) {
      const tag = $('.arun-name .tag', row);
      tag.className = `tag ${modelClass(r.model)}`;
      tag.textContent = modelShort(r.model);
      const meta = $('.agent-meta', row);
      if (meta) meta.outerHTML = metaChips(r);
    }
    renderPipeline();
    // The model is part of the cache fingerprint — a change means a new run is needed.
    await Promise.all([refreshCachedFlags(), refreshChainCost()]);
    toast(r.blocked ? `${r.name}: ${r.blocked}` : `${r.name} → ${modelShort(r.model)} · ~${usd(r.est_usd)} per run`, !!r.blocked);
  } catch (err) { toast(err.message, true); }
}

// Agents with a job in flight, and their elapsed-time clocks. Deep-research runs
// take minutes, so the row must visibly keep counting or it looks dead.
const RUNNING = new Set();
const JOB_OF = {};          // agent key → the job id currently running for it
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
    if (onProg) onProg(j.progress, j.message, j.steps);
    if (j.done) { if (j.error) throw new Error(j.error); return j.result; }
    await new Promise(r => setTimeout(r, 900));
  }
}

/* The live work log under a running agent.

   A deep-research run takes minutes and a bare percentage says nothing about
   whether it is making progress or what it has established. These are the job's
   real steps — what it did, how long each took, and where the step knows it, the
   actual figures (sources read, characters generated). The newest step is last
   and highlighted; earlier ones stay, so the run reads as an account of the work.
   This is the "showcase what the agent is doing" the specification asks for. */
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
      ${dur ? `<span class="wl-dur">${esc(dur)}</span>` : ''}
    </div>`;
  }).join('');
  if (atEnd) box.scrollTop = box.scrollHeight;   // follow the tail unless the user scrolled up
}
function clearLog(key) {
  const box = $(`#arun-${key} .worklog`);
  if (box) box.remove();
}

const forceFresh = () => $('#force-fresh')?.checked;
// forceFreshArg: null = follow the global toggle (Run); true = ReRun (always fresh).
async function runOne(key, silent = false, forceFreshArg = null) {
  if (RUNNING.has(key)) {
    if (!silent) toast(`${agentName(key)} is already running — wait for it to finish`, true);
    return;
  }
  if (runnerBusy && !silent) {
    toast('The full chain is running — wait for it to finish, then Run or ReRun this agent', true);
    return;
  }
  if (!currentId) { if (!silent) toast('Save a brief first', true); return; }

  RUNNING.add(key);
  clearLog(key);                               // a new run starts with a clean log
  $(`#arun-${key}`)?.classList.add('open');    // so the work log is visible immediately
  const fresh = forceFreshArg !== null ? forceFreshArg : forceFresh();
  setState(key, 'running', { label: fresh ? 'starting fresh run…' : 'starting…' });
  setProg(key, 6);
  startClock(key);
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/run/${key}${fresh ? '?fresh=1' : ''}`);
    JOB_OF[key] = job;
    const res = await pollJob(job, (pct, msg, steps) => { setProg(key, Math.max(6, pct)); renderLog(key, steps); });
    stopClock(key);
    setProg(key, 100);
    setState(key, 'done', { label: res.cached ? 'from database' : 'done', mode: res.mode });
    await loadRunOutput(key, true);
    if (!silent) toast(res.cached
      ? `${agentName(key)} served from the database — nothing spent`
      : `${agentName(key)} complete (${res.mode})${res.cost_formatted ? ` · ${res.cost_formatted}` : ''}`);
    if (!silent) { refreshCachedFlags(); refreshChain(); refreshChainCost(); }
    return res;
  } catch (err) {
    stopClock(key);
    const wasStopped = STOPPED.has(key) || /stopped by user/i.test(err.message);
    STOPPED.delete(key);
    setState(key, wasStopped ? 'idle' : 'error', { label: wasStopped ? 'stopped' : 'error' });
    const body = $(`#arun-${key} .arun-body`);
    const wf = $(`#arun-${key} .wf-panel`)?.outerHTML || '';
    body.innerHTML = wf + (wasStopped
      ? '<p class="note" style="padding:10px 0">Stopped by you. Nothing was saved for this agent — press Run to start it again.</p>'
      : `<p style="color:var(--bad);font-size:13px;padding:10px 0">${esc(err.message)}</p>`);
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
  if (!currentId) return toast('Save a brief first', true);
  const c = await api('GET', '/api/chain-cost').catch(() => null);
  if (c && !confirm(`Run the full chain?\n\nApproximate cost on the models currently selected: ${c.formatted}\nApproximate run time: ${mins(c.minutes)}\n\nAgents already run with these exact inputs are served from the database and cost nothing.`)) return;

  runnerBusy = true;
  const btn = $('#run-all'); btn.disabled = true;
  const chain = await api('GET', `/api/projects/${currentId}/chain`).catch(() => ({}));
  const order = RUN_AGENTS().map(a => a.key).filter(k => !chain[k] || chain[k].enabled !== false);
  order.forEach(k => { setState(k, 'running', { label: 'queued' }); setProg(k, 4); });
  try {
    let cached = 0, ran = 0, spent = 0;
    for (let i = 0; i < order.length; i++) {
      btn.textContent = `Running ${i + 1}/${order.length}…`;
      const r = await runOne(order[i], true).catch(() => null);
      if (r && r.cached) { cached++; continue; }
      if (r) { ran++; spent += r.cost_usd || 0; continue; }
      // This agent broke (or was stopped). Everything below depends on its
      // output, so the chain HALTS here — the rest wait rather than running on a
      // hole in the context.
      const waiting = order.slice(i + 1);
      waiting.forEach(k => { setState(k, 'idle', { label: 'waiting' }); setProg(k, 0); });
      const stopped = $(`#arun-${order[i]} .state-pill`)?.textContent === 'stopped';
      toast(stopped
        ? `Chain stopped at ${agentName(order[i])} — ${waiting.length} agent${waiting.length === 1 ? '' : 's'} below are waiting. Run all again to resume from here.`
        : `Chain halted at ${agentName(order[i])} — ${waiting.length} agent${waiting.length === 1 ? '' : 's'} below are waiting for its output. Fix or ReRun it, then Run all again.`, true);
      return;
    }
    toast(cached
      ? `Chain complete — ${ran} run live (${usd(spent)}), ${cached} served from the database`
      : `Chain complete — all agents run live · ${usd(spent)}`);
  } finally {
    runnerBusy = false; btn.disabled = false; btn.textContent = 'Run all agents';
    refreshChain(); refreshChainCost();
  }
}

// Switch an optional agent on or off for this brief.
async function setAgentEnabled(key, enabled) {
  const box = $(`#arun-${key} [data-enable]`);
  try {
    await api('POST', `/api/projects/${currentId}/agents`, { agent: key, enabled });
    toast(enabled ? `${agentName(key)} included in the chain` : `${agentName(key)} will be skipped`);
    await Promise.all([refreshChain(), refreshChainCost()]);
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
  const agent = PIPELINE.find(a => a.key === key) || {};
  // What this run actually cost and took — the estimate, settled.
  const actual = (out.cost_usd || out.elapsed_ms)
    ? `<div class="agent-meta" style="margin:0 0 10px">
         ${out.cost_usd ? `<span class="meta-chip actual" title="What this run actually cost"><b>${esc(usd(out.cost_usd))}</b> this run</span>` : ''}
         ${out.elapsed_ms ? `<span class="meta-chip actual"><b>${Math.max(1, Math.round(out.elapsed_ms / 60000))} min</b> taken</span>` : ''}
         ${out.model ? `<span class="meta-chip">${esc(modelShort(out.model))}</span>` : ''}
       </div>` : '';
  $('.arun-body', row).innerHTML = workflowPanel(agent) + actual + renderSections(out.data);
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

// Reflect chain integrity: an agent still waiting on agents above it is marked
// "waiting", and its Run buttons are disabled so it cannot be started into an
// incomplete context.
async function refreshChain() {
  if (!currentId) return;
  const chain = await api('GET', `/api/projects/${currentId}/chain`).catch(() => ({}));
  for (const [key, s] of Object.entries(chain)) {
    const row = $(`#arun-${key}`); if (!row) continue;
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
      continue;
    }
    if ($('.state-pill', row).textContent === 'skipped') {
      $('.state-pill', row).textContent = s.done ? 'done' : 'idle';
      if (s.done) loadRunOutput(key, false);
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
    }
  }
}

// Load any existing runs for the current brief into the runner.
async function hydrateRuns() {
  const runs = await api('GET', `/api/projects/${currentId}/runs`).catch(() => []);
  const done = new Set(runs.map(r => r.agent));
  for (const a of RUN_AGENTS()) if (done.has(a.key)) await loadRunOutput(a.key, false);
  await Promise.all([loadOutputs(), loadContext(), refreshCachedFlags(), refreshChain(), refreshChainCost()]);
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
  const qa = $('#s-quora-actor'); if (qa) qa.value = s.quora_actor || '';
  stat('#s-quora-note', s.quora_configured);
  if (s.quora_configured && s.quora_status) {
    // A configured-but-failing app is worse than an unconfigured one, because the
    // panel just looks empty. Say what went wrong.
    const e = $('#s-quora-note');
    e.textContent = s.quora_status; e.style.color = 'var(--warn)';
  }
  $('#s-apify').value = ''; stat('#s-apify-note', s.apify_configured);
  $('#apify-auto').innerHTML = Object.entries(s.apify_actors_auto || {}).map(([k, actor]) =>
    `<span class="aa"><span class="tick">✓</span><span class="pl">${esc(k)}</span><span class="ac">${esc(actor)}</span></span>`).join('');
  $('#s-windsor').value = ''; stat('#s-windsor-note', s.windsor_configured);

  // DataForSEO — the login name is an email, not a secret, so it is shown back;
  // the key is only ever reported as set or not set.
  $('#s-dfs-login').value = s.dfs_login || '';
  $('#s-dfs-key').value = '';
  stat('#s-dfs-note', s.dfs_configured);
  if (!s.dfs_configured && (s.dfs_login || s.dfs_key_set)) {
    // Half-configured is the state worth calling out: it looks filled in and
    // then fails on the first real call.
    const e = $('#s-dfs-note');
    e.textContent = s.dfs_key_set
      ? 'API key saved, but the login name is missing.'
      : 'Login name saved, but the API key is missing.';
    e.style.color = 'var(--warn)';
  }

  // Ahrefs — all three fields the brief asks for; only the key authenticates.
  $('#s-ahrefs-login').value = s.ahrefs_login || '';
  $('#s-ahrefs-pass').value = '';
  $('#s-ahrefs-key').value = '';
  stat('#s-ahrefs-note', s.ahrefs_configured);
  if (!s.ahrefs_configured && (s.ahrefs_login || s.ahrefs_password_set)) {
    const e = $('#s-ahrefs-note');
    e.textContent = 'Login details saved, but the API key is missing — Ahrefs cannot be called without it.';
    e.style.color = 'var(--warn)';
  }
  loadBrain();
  indexModelNames(s.agent_models);
  $('#s-models').innerHTML = (s.agent_models || []).map(m => `
    <div class="model-row">
      <div class="mr-name">${esc(m.name)}<small>${m.specN ? `Agent ${m.specN}` : esc(m.badge || `Agent ${m.n}`)} · ${esc(m.tier_label || 'Deep research')} · ${m.measured_runs ? `${esc(usd(m.measured_usd))} measured over ${m.measured_runs} run(s)` : `~${esc(usd(m.est_usd))} per run, ${esc(mins(m.est_minutes))}`}</small></div>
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

async function saveSettings(opts = {}) {
  const agent_models = {};
  $$('#s-models select').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models };
  const key = $('#s-key').value.trim(); if (key) body.anthropic_key = key;
  const orKey = $('#s-openrouter').value.trim(); if (orKey) body.openrouter_key = orKey;
  const qaEl = $('#s-quora-actor'); if (qaEl) body.apify_actor_quora = qaEl.value.trim();
  const apifyTok = $('#s-apify').value.trim(); if (apifyTok) body.apify_token = apifyTok;
  body.dfs_login = $('#s-dfs-login').value.trim();
  const dfsKey = $('#s-dfs-key').value.trim(); if (dfsKey) body.dfs_api_key = dfsKey;
  body.ahrefs_login = $('#s-ahrefs-login').value.trim();
  const ahPass = $('#s-ahrefs-pass').value.trim(); if (ahPass) body.ahrefs_password = ahPass;
  const ahKey = $('#s-ahrefs-key').value.trim(); if (ahKey) body.ahrefs_api_key = ahKey;
  const win = $('#s-windsor').value.trim(); if (win) body.windsor_api_key = win;
  try {
    await api('POST', '/api/settings', body);
    if (opts.keepOpen) return;                 // a Save & test keeps the panel up
    $('#settings-modal').classList.add('hidden');
    toast('Settings saved');
    const [health, pipeline] = await Promise.all([api('GET', '/api/health'), api('GET', '/api/pipeline')]);
    PIPELINE = pipeline; indexModelNames(PIPELINE); renderHealth(health); renderPipeline();
    if (currentId) { renderRunnerList(); await hydrateRuns(); }
  } catch (err) { toast(err.message, true); }
}

// ---- quality passes ---------------------------------------------------------
/* Save-and-test for one connector.

   A saved key proves nothing. The failure worth catching is the one where a
   website sign-in password has been pasted where an API key belongs: it looks
   configured, and it returns 401 on the first real run half an hour later. These
   buttons save what is typed and then make one real authenticated call. */
async function testSource(source, noteSel, btnSel) {
  const btn = $(btnSel), note = $(noteSel);
  if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Testing…';
  if (note) { note.textContent = 'Testing…'; note.style.color = 'var(--muted)'; }
  try {
    await saveSettings({ keepOpen: true });
    const r = await api('POST', '/api/test-source', { source });
    if (note) {
      note.textContent = r.message || (r.ok ? 'Connected.' : 'Not connected.');
      note.style.color = r.ok ? 'var(--ok)' : 'var(--bad)';
    }
    toast(`${source}: ${r.message || (r.ok ? 'connected' : 'not connected')}`, !r.ok);
    const health = await api('GET', '/api/health').catch(() => null);
    if (health) renderHealth(health);
  } catch (err) {
    if (note) { note.textContent = err.message; note.style.color = 'var(--bad)'; }
    toast(err.message, true);
  } finally { btn.disabled = false; btn.textContent = label; }
}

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

// Run the Fact & Source Verifier over the current outputs, then apply its changes
// so the moderated output is the one shown on screen and exported.
async function verifyAndClean() {
  if (!currentId) { toast('Save a brief and run some agents first', true); return; }
  const btn = $('#verify-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Verifying…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/verify-apply`);
    const res = await pollJob(job, (pct) => { btn.textContent = `Verifying… ${pct || 0}%`; });
    await hydrateRuns();   // reload every agent card — now showing the moderated output
    if (!res || !res.edits) toast('Verifier found nothing to change — every claim is already sourced.');
    else toast(`Verified & cleaned: ${res.relabelled} claim(s) relabelled “Directional”, ${res.removed} removed across ${res.agentsChanged} agent(s). The output and the export now reflect this.`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

// ---- wire up ----------------------------------------------------------------
$('#brief').addEventListener('submit', submit);
$('#reset-btn').addEventListener('click', () => {
  setTimeout(() => {
    setSkills([]); hideAutofill(); currentId = null;
    DISCOVERED = { brand: {}, competitors: {}, category_communities: [] }; lastDiscoKey = '';
    renderDiscovered(); setDiscoState(''); updateRangeLength();
    $('#runner').classList.add('hidden'); $('#saved-card').classList.add('hidden');
    $('#context-files').innerHTML = '';
    $('#submit-btn').textContent = 'Save brief & build';
    delete $('#brief').dataset.editing;
  }, 0);
});
$('#run-all').addEventListener('click', runAll);
$('#verify-btn')?.addEventListener('click', verifyAndClean);
$('#sharpen-btn')?.addEventListener('click', sharpenToBar);
$('#export-btn').addEventListener('click', doExport);

// context dropzone
const dz = $('#dropzone');
$('#context-input').addEventListener('change', e => { uploadContextFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); if (ev !== 'drop' && e.relatedTarget && dz.contains(e.relatedTarget)) return; dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) uploadContextFiles(e.dataTransfer.files); });

$('#f-brand').addEventListener('change', e => tryAutofill(e.target.value));
$('#f-brand').addEventListener('blur', e => tryAutofill(e.target.value));
$('#f-start').addEventListener('change', updateRangeLength);
$('#f-end').addEventListener('change', updateRangeLength);

// Discovery triggers: the brand, its category, the competitor list and the
// geography are the only inputs it needs, so it fires as soon as any settles.
['brand', 'category', 'competitors', 'geography'].forEach(name => {
  const el = $('#brief').elements[name];
  if (!el) return;
  el.addEventListener('blur', () => scheduleDiscovery(150));
  el.addEventListener('input', () => scheduleDiscovery(1500));
});
$('#autofill-dismiss').addEventListener('click', () => {
  $('#brief').reset(); setSkills([]); hideAutofill(); updateRangeLength(); $('#f-brand').focus();
});
$('#autofill').addEventListener('click', e => {
  if (e.target.id === 'autofill-dismiss') return;
  if (autofillModel) { applyAutofill(autofillModel); toast(`Prefilled from “${autofillModel.brand}”`); }
});
$('#btn-settings').addEventListener('click', openSettings);
$('#brain-folder').webkitdirectory = true;
$('#brain-files').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#brain-folder').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#s-dfs-test')?.addEventListener('click', () => testSource('dataforseo', '#s-dfs-note', '#s-dfs-test'));
$('#s-ahrefs-test')?.addEventListener('click', () => testSource('ahrefs', '#s-ahrefs-note', '#s-ahrefs-test'));
$('#s-quora-test')?.addEventListener('click', () => testSource('quora', '#s-quora-note', '#s-quora-test'));
$('#settings-close').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-save').addEventListener('click', saveSettings);
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

boot();
