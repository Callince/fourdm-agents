// Social Team — SPA front end. Talks to the zero-dependency Node API.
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

let SKILLS = [], PIPELINE = [], currentId = null, autofillModel = null;

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}
const modelClass = m => /opus/i.test(m) ? 'opus' : /fable/i.test(m) ? 'fable' : /sonnet/i.test(m) ? 'sonnet' : /haiku/i.test(m) ? 'sonnet' : 'openrouter';
const modelShort = m => /opus/i.test(m) ? 'Opus 5' : /fable/i.test(m) ? 'Fable 5' : /haiku/i.test(m) ? 'Haiku 4.5' : /sonnet/i.test(m) ? 'Sonnet 5'
  : /glm/i.test(m) ? 'GLM-5.2' : /kimi-k2/i.test(m) ? 'Kimi K2 Thinking' : /kimi/i.test(m) ? 'Kimi K3'
  : /deepseek-v4/i.test(m) ? 'DeepSeek V4 Pro' : /deepseek/i.test(m) ? 'DeepSeek V3.1' : /minimax/i.test(m) ? 'MiniMax M3'
  : /qwen3-max-thinking/i.test(m) ? 'Qwen3 Max Thinking' : /qwen/i.test(m) ? 'Qwen3 Max'
  : String(m || '').split('/').pop();
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- boot -------------------------------------------------------------------
async function boot() {
  setTimeout(() => {
    $('#splash').classList.add('gone');
    $('#appbar').classList.remove('hidden');
    $('#app').classList.remove('hidden');
  }, 1100);

  const [health, skills, pipeline] = await Promise.all([
    api('GET', '/api/health').catch(() => ({ anthropic: 'not connected', openrouter: 'not connected' })),
    api('GET', '/api/skills').catch(() => []),
    api('GET', '/api/pipeline').catch(() => [])
  ]);
  SKILLS = skills; PIPELINE = pipeline;
  renderHealth(health);
  renderSkills();
  renderPipeline();
  await Promise.all([loadBrands(), loadRecent()]);
}

function renderHealth(h) {
  const onA = h.anthropic === 'connected';
  const onO = h.openrouter === 'connected';
  $('#pill-claude').classList.toggle('on', onA);
  $('#pill-claude-txt').textContent = onA ? 'Anthropic connected' : 'Anthropic: no key';
  $('#pill-openrouter').classList.toggle('on', onO);
  $('#pill-openrouter-txt').textContent = onO ? 'OpenRouter connected' : 'OpenRouter: no key';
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
  // The chip is a <label> wrapping the checkbox, so the browser toggles the
  // checkbox natively on click — just sync the visual state off its change event
  // (manually toggling here would double-toggle and cancel the click out).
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
          <span class="tag ${modelClass(a.model)}">${modelShort(a.model)}</span>
          <span class="tag status-${a.status}">${a.status}</span>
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
  applyAutofill(project); // auto-fill the rest of the form from the last brief
  $('#autofill-txt').textContent = `“${project.brand}” found — prefilled from the last brief.`;
  $('#autofill').classList.add('show');
}
function applyAutofill(p) {
  const f = $('#brief');
  const set = (name, val) => { const el = f.elements[name]; if (el) el.value = val ?? ''; };
  set('brand', p.brand); set('category', p.category); set('url', p.url);
  set('competitors', (p.competitors || []).join('\n'));
  set('platforms', (p.platforms || []).join('\n'));
  set('geography', p.geography); set('objective', p.objective);
  set('core_audience', p.core_audience); set('key_brand_message', p.key_brand_message);
  set('period', p.period); set('creative_ref_count', p.creative_ref_count);
  set('hashtag_count', p.hashtag_count); set('output_format', p.output_format);
  const h = p.social_handles && typeof p.social_handles === 'object'
    ? Object.entries(p.social_handles).map(([k, v]) => `${k}: ${v}`).join('\n') : '';
  set('social_handles', h);
  set('competitor_handles', stringifyCompetitorHandles(p.competitor_handles || {}));
  setSkills(p.skills);
}
function hideAutofill() { $('#autofill').classList.remove('show'); autofillModel = null; }

// ---- live social-handle autofill (web search, debounced) --------------------
// As the brand/category/url/competitors/platforms fields are typed in, quietly
// look up verified official handles and merge them in — never overwrites a
// platform the user already filled in by hand, only adds what's missing.
function parseHandlesText(str) {
  const map = {};
  String(str || '').split(/[\n,]+/).forEach(line => {
    const m = line.match(/^\s*([a-z0-9 .()/+-]+?)\s*[:=]\s*(.+?)\s*$/i);
    if (m) map[m[1].trim().toLowerCase()] = m[2].trim();
  });
  return map;
}
const stringifyHandles = map => Object.entries(map).map(([k, v]) => `${k}: ${v}`).join('\n');
function parseCompetitorHandlesText(str) {
  const map = {};
  String(str || '').split('\n').forEach(rawLine => {
    const line = rawLine.trim();
    if (!line) return;
    const bar = line.indexOf('|');
    if (bar < 0) return;
    const name = line.slice(0, bar).trim();
    const m = line.slice(bar + 1).trim().match(/^\s*([a-z0-9 .()/+-]+?)\s*[:=]\s*(.+?)\s*$/i);
    if (!name || !m) return;
    (map[name] || (map[name] = {}))[m[1].trim().toLowerCase()] = m[2].trim();
  });
  return map;
}
function stringifyCompetitorHandles(map) {
  const lines = [];
  for (const [name, handles] of Object.entries(map || {}))
    for (const [k, v] of Object.entries(handles || {})) lines.push(`${name} | ${k}: ${v}`);
  return lines.join('\n');
}
function setHandleStatus(msg, isError = false) {
  const el = $('#handle-status');
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? '' : 'none';
  el.style.color = isError ? 'var(--bad)' : '';
}
function mergeBrandHandles(found) {
  const el = $('#brief').elements['social_handles'];
  if (!el) return 0;
  const current = parseHandlesText(el.value);
  let added = 0;
  for (const [k, val] of Object.entries(found || {})) if (!current[k]) { current[k] = val; added++; }
  el.value = stringifyHandles(current);
  return added;
}
function mergeCompetitorHandles(foundComps, currentNames) {
  const el = $('#brief').elements['competitor_handles'];
  if (!el) return 0;
  const current = parseCompetitorHandlesText(el.value);
  let added = 0;
  const result = {};
  for (const name of currentNames) {
    const existingEntry = Object.entries(current).find(([n]) => n.toLowerCase() === name.toLowerCase());
    const handles = existingEntry ? { ...existingEntry[1] } : {};
    const foundEntry = Object.entries(foundComps || {}).find(([n]) => n.toLowerCase() === name.toLowerCase());
    if (foundEntry) for (const [k, val] of Object.entries(foundEntry[1])) if (!handles[k]) { handles[k] = val; added++; }
    if (Object.keys(handles).length) result[name] = handles;
  }
  el.value = stringifyCompetitorHandles(result);
  return added;
}
let handleLookupTimer = null, lastHandleSignature = '', handleLookupInFlight = false;
function scheduleHandleLookup() { clearTimeout(handleLookupTimer); handleLookupTimer = setTimeout(runHandleLookup, 1200); }
async function runHandleLookup() {
  const f = $('#brief');
  const brand = (f.elements['brand']?.value || '').trim();
  if (brand.length < 2) { setHandleStatus(''); return; }
  const competitors = (f.elements['competitors']?.value || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  const category = (f.elements['category']?.value || '').trim();
  const url = (f.elements['url']?.value || '').trim();
  const platforms = (f.elements['platforms']?.value || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  const sig = JSON.stringify([brand.toLowerCase(), category.toLowerCase(), url.toLowerCase(),
    [...competitors].map(c => c.toLowerCase()).sort(), [...platforms].map(p => p.toLowerCase()).sort()]);
  if (sig === lastHandleSignature || handleLookupInFlight) return;
  handleLookupInFlight = true;
  setHandleStatus('Looking up official social handles…');
  try {
    const res = await api('POST', '/api/handles/lookup', { brand, category, url, competitors, platforms });
    lastHandleSignature = sig;
    if (!res.ok) {
      setHandleStatus(res.reason === 'no provider key configured'
        ? 'Add an Anthropic or OpenRouter key in Settings ⚙ to enable handle auto-fill.'
        : `Handle lookup skipped: ${res.reason || 'unknown reason'}`);
      return;
    }
    const addedBrand = mergeBrandHandles(res.brand);
    const addedComp = mergeCompetitorHandles(res.competitors, competitors);
    const total = addedBrand + addedComp;
    setHandleStatus(total ? `Auto-filled ${total} handle${total > 1 ? 's' : ''} from web search — review before running.` : 'No new verifiable handles found for this brand/competitors yet.');
  } catch (e) {
    lastHandleSignature = ''; // let the next keystroke retry — this attempt errored outright
    setHandleStatus(`Handle lookup failed: ${e.message}`, true);
  } finally {
    handleLookupInFlight = false;
  }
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
    period: v('period'), creative_ref_count: v('creative_ref_count'),
    hashtag_count: v('hashtag_count'), output_format: v('output_format'),
    social_handles: v('social_handles'), competitor_handles: v('competitor_handles'),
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
    delete $('#brief').dataset.editing;
    renderSaved(saved);
    showRunner(saved);
    await Promise.all([loadBrands(), loadRecent(), hydrateRuns()]);
    toast(editing ? `Brief #${saved.id} updated` : `Brief saved — “${saved.brand}” #${saved.id}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = 'Save brief & build';
  }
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
    kv('Period', p.period) +
    kv('Creative refs', p.creative_ref_count) +
    kv('Hashtags/item', p.hashtag_count) +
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
  const btn = $('#submit-btn'); btn.textContent = 'Update brief';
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
  const onA = $('#pill-claude').classList.contains('on');
  const onO = $('#pill-openrouter').classList.contains('on');
  const note = $('#runner-mode-note');
  if (onA && onO) {
    note.className = 'mode-callout live';
    note.innerHTML = '✓ <b>Live mode</b> — each agent runs on its assigned model (Anthropic or OpenRouter) with extended thinking; research/audit/algorithm agents also run live web search. If a run can\'t complete (e.g. no API credits) it shows an <b>error</b>, never demo output.';
  } else {
    const missing = [!onA && 'Anthropic', !onO && 'OpenRouter'].filter(Boolean).join(' and ');
    note.className = 'mode-callout demo';
    note.innerHTML = `⚠️ <b>${esc(missing)} key missing</b> — the agents routed to ${esc(missing)} will error until it's added in Settings; agents on the other provider still run fine. This app is <b>live-only</b> (no demo output). <button class="link-cta" id="add-key-cta">Add API keys →</button>`;
    const cta = $('#add-key-cta'); if (cta) cta.addEventListener('click', openSettings);
  }
  if (project.output_format) $('#export-format').value = project.output_format;
  renderRunnerList();
  $('#runner').classList.remove('hidden');
}

function renderRunnerList() {
  $('#runner-list').innerHTML = RUN_AGENTS().map(a => {
    const current = `${a.provider}:${a.model}`;
    const hasCatalog = Array.isArray(a.catalog) && a.catalog.length;
    const picker = hasCatalog ? `
            <select class="model-select tag ${modelClass(a.model)}" data-agent="${a.key}" title="Pick the model this agent runs on — takes effect on the next Run">
              ${a.catalog.map(o => `<option value="${esc(o.value)}" title="${esc(o.note)}" ${o.value === current ? 'selected' : ''}>${o.provider === 'anthropic' ? '★ ' : ''}${esc(o.label)}</option>`).join('')}
            </select>`
      : `<span class="tag ${modelClass(a.model)}">${modelShort(a.model)}</span>`;
    return `
    <div class="arun" id="arun-${a.key}" data-key="${a.key}">
      <div class="arun-top">
        <input type="checkbox" class="arun-pick" data-pick="${a.key}" checked title="Include this agent when you Run selected">
        <span class="num">${a.n}</span>
        <div class="arun-meta">
          <div class="arun-name">${esc(a.name)}
            ${picker}
          </div>
          <div class="arun-sub">${esc(a.role)}</div>
        </div>
        <div class="arun-state">
          <span class="mode-pill hidden"></span>
          <span class="state-pill">idle</span>
          <button class="run-btn" data-run="${a.key}" title="Run — reuses saved result if inputs are unchanged">Run</button>
          <button class="run-btn rerun" data-rerun="${a.key}" title="ReRun — always re-runs the model from scratch (ignores saved result)">ReRun</button>
          <span class="caret">▶</span>
        </div>
      </div>
      <div class="prog"><span></span></div>
      <div class="arun-body"><div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div></div>
    </div>`;
  }).join('');

  $$('#runner-list .arun').forEach(row => {
    const key = row.dataset.key;
    $('.arun-top', row).addEventListener('click', e => {
      if (e.target.closest('[data-run],[data-rerun],[data-pick],.model-select')) return;
      row.classList.toggle('open');
    });
    $('[data-run]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key); });
    $('[data-rerun]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key, false, true); });
    $('[data-pick]', row).addEventListener('change', syncPickAll);
    const sel = $('.model-select', row);
    if (sel) sel.addEventListener('click', e => e.stopPropagation());
    if (sel) sel.addEventListener('change', e => { e.stopPropagation(); setAgentModel(key, sel); });
  });
  syncPickAll();
}
// Agent selection (checkboxes) — pick which agents "Run selected" will run.
const isPicked = k => { const c = $(`[data-pick="${k}"]`); return c ? c.checked : true; };
function syncPickAll() {
  const picks = $$('#runner-list [data-pick]');
  const master = $('#pick-all');
  if (!master || !picks.length) return;
  const on = picks.filter(c => c.checked).length;
  master.checked = on === picks.length;
  master.indeterminate = on > 0 && on < picks.length;
}

// Runner-inline model picker — persists the choice as this agent's override
// (same mechanism as the Settings ⚙ per-agent field) so it's in effect the
// moment "Run" is clicked, without needing to open Settings first.
async function setAgentModel(key, selectEl) {
  const value = selectEl.value; // "provider:model"
  const [provider, ...rest] = value.split(':');
  const model = rest.join(':');
  selectEl.disabled = true;
  try {
    await api('POST', '/api/settings', { agent_models: { [key]: value } });
    const p = PIPELINE.find(x => x.key === key);
    if (p) { p.provider = provider; p.model = model; }
    selectEl.className = `model-select tag ${modelClass(model)}`;
    toast(`${p ? p.name : key} set to ${modelShort(model)} (${provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'}) for the next run`);
  } catch (e) {
    toast(`Couldn't change model: ${e.message}`, true);
  } finally {
    selectEl.disabled = false;
  }
}

function setState(key, state, extra = {}) {
  const row = $(`#arun-${key}`); if (!row) return;
  row.classList.remove('done', 'running', 'error');
  if (state === 'done' || state === 'running' || state === 'error') row.classList.add(state);
  $('.state-pill', row).textContent = extra.label || state;
  const btn = $('[data-run]', row); if (btn) btn.disabled = state === 'running';
  const mp = $('.mode-pill', row);
  if (extra.mode) { mp.textContent = extra.mode; mp.className = `mode-pill ${extra.mode}`; }
  else if (state === 'idle') mp.classList.add('hidden');
}
function setProg(key, pct) { const s = $(`#arun-${key} .prog span`); if (s) s.style.width = `${pct}%`; }

async function pollJob(jobId, onProg) {
  while (true) {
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
  if (runnerBusy && !silent) return;
  setState(key, 'running', { label: 'running' }); setProg(key, 8);
  try {
    const fresh = forceFreshArg !== null ? forceFreshArg : forceFresh();
    const qs = fresh ? '?fresh=1' : '';
    const { job } = await api('POST', `/api/projects/${currentId}/run/${key}${qs}`);
    const res = await pollJob(job, (pct) => setProg(key, Math.max(8, pct)));
    setProg(key, 100);
    setState(key, 'done', { label: res.cached ? 'cached' : 'done', mode: res.mode });
    await loadRunOutput(key, true);
    if (!silent) toast(res.cached ? `${res.agent} retrieved from saved results — no tokens used` : `${res.agent || key} complete (${res.mode})`);
    return res;
  } catch (err) {
    setState(key, 'error', { label: 'error' });
    $(`#arun-${key} .arun-body`).innerHTML = `<p style="color:var(--bad);font-size:13px;padding:10px 0">${esc(err.message)}</p>`;
    if (!silent) toast(err.message, true);
    throw err;
  }
}

// ---- run status: which agent is running, elapsed clock, estimated time left ----
const fmtClock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const agentMeta = k => RUN_AGENTS().find(a => a.key === k) || {};
const runStatus = { active: false, total: 0, done: 0, curKey: null, curStart: 0, runStart: 0, durations: [], timer: null };
function runStatusStart(order) {
  const el = $('#run-status'); if (!el) return;
  Object.assign(runStatus, { active: true, total: order.length, done: 0, curKey: null, curStart: 0, runStart: performance.now(), durations: [] });
  el.classList.remove('hidden');
  clearInterval(runStatus.timer);
  runStatus.timer = setInterval(renderRunStatus, 500);
  renderRunStatus();
}
function runStatusAgent(k) { runStatus.curKey = k; runStatus.curStart = performance.now(); renderRunStatus(); }
function runStatusDone(k, durMs, wasLive) { if (wasLive) runStatus.durations.push(durMs); runStatus.done++; runStatus.curKey = null; renderRunStatus(); }
function runStatusEnd(halted) {
  clearInterval(runStatus.timer); runStatus.active = false;
  const el = $('#run-status'); if (!el) return;
  const elapsed = fmtClock(performance.now() - runStatus.runStart);
  el.innerHTML = halted
    ? `<div class="rs-line"><span class="rs-dot bad"></span> Halted at <b>${esc(agentMeta(halted).name || halted)}</b> <span class="rs-time">· total ${elapsed}</span></div>`
    : `<div class="rs-line"><span class="rs-dot ok"></span> Complete — ${runStatus.total} agent${runStatus.total > 1 ? 's' : ''} <span class="rs-time">· total ${elapsed}</span></div>`;
  setTimeout(() => { if (!runStatus.active) el.classList.add('hidden'); }, 9000);
}
function renderRunStatus() {
  const el = $('#run-status'); if (!el || !runStatus.active) return;
  const elapsed = performance.now() - runStatus.runStart;
  const avg = runStatus.durations.length ? runStatus.durations.reduce((a, b) => a + b, 0) / runStatus.durations.length : 75000;
  let eta = avg * (runStatus.total - runStatus.done);
  if (runStatus.curKey) eta -= Math.min(avg, performance.now() - runStatus.curStart);   // discount time already on current agent
  eta = Math.max(0, eta);
  const cur = runStatus.curKey ? agentMeta(runStatus.curKey) : null;
  const idx = runStatus.done + (runStatus.curKey ? 1 : 0);
  const head = cur
    ? `<span class="rs-dot busy"></span> Running <b>${idx}/${runStatus.total}</b> · <b>${esc(cur.name)}</b>`
    : `<span class="rs-dot busy"></span> Preparing…`;
  const syn = cur && cur.role ? `<div class="rs-syn">${esc(cur.role)}</div>` : '';
  el.innerHTML = `<div class="rs-line">${head} <span class="rs-time">elapsed ${fmtClock(elapsed)} · ~${fmtClock(eta)} left</span></div>${syn}`;
}

async function runAll() {
  if (runnerBusy) return;
  // Run only the ticked agents, still in pipeline order (2 → 9) so the sequence
  // stays valid; the dependency gate ensures each has all prior context.
  const order = RUN_AGENTS().map(a => a.key).filter(isPicked);
  if (!order.length) { toast('Tick at least one agent to run', true); return; }
  runnerBusy = true;
  const btn = $('#run-all'); btn.disabled = true; btn.textContent = 'Running…';
  order.forEach(k => { setState(k, 'idle', { label: 'waiting' }); setProg(k, 0); });
  runStatusStart(order);                                    // synopsis + clock + ETA panel
  try {
    let cached = 0, ran = 0, halted = null;
    for (let i = 0; i < order.length; i++) {
      const k = order[i];
      runStatusAgent(k, i, order.length);                  // "running agent i/N: <name>"
      const t0 = performance.now();
      const r = await runOne(k, true).catch(() => null);   // await each before the next
      runStatusDone(k, performance.now() - t0, !!(r && !r.cached));
      if (r && r.cached) cached++;
      else if (r) ran++;
      else {
        // Chain broke here — HALT; mark downstream agents as waiting.
        halted = k;
        for (const rest of order.slice(i + 1)) { setState(rest, 'idle', { label: 'waiting' }); setProg(rest, 0); }
        break;
      }
    }
    runStatusEnd(halted);
    if (halted) toast(`Chain halted at "${halted}" — fix/ReRun it, then continue. Downstream agents are waiting.`, true);
    else toast(cached ? `Done — ${ran} run live, ${cached} reused (tokens saved)` : 'Done — selected agents run live');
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
      html += `<div class="otable-wrap"><table class="otable"><thead><tr>${(t.columns || []).map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${(t.rows || []).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else if (s.text) html += `<p>${esc(s.text)}</p>`;
    html += '</div>';
  }
  return html;
}

// Load any existing runs for the current brief into the runner.
async function hydrateRuns() {
  const runs = await api('GET', `/api/projects/${currentId}/runs`).catch(() => []);
  const done = new Set(runs.map(r => r.agent));
  for (const a of RUN_AGENTS()) if (done.has(a.key)) await loadRunOutput(a.key, false);
  await Promise.all([loadOutputs(), loadContext()]);
}

// ---- context files ----------------------------------------------------------
const KIND_LABEL = { text: 'TXT', office: 'DOC', pdf: 'PDF', binary: 'BIN' };
function fmtBytes(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b > 1024 ? (b / 1024).toFixed(0) + ' KB' : b + ' B'; }

async function loadContext() {
  const files = await api('GET', `/api/projects/${currentId}/context`).catch(() => []);
  const el = $('#context-files');
  el.innerHTML = files.map(f => {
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
    await loadContext();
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
  await loadContext();
  toast(`${files.length} file${files.length > 1 ? 's' : ''} attached`);
}

// ---- export -----------------------------------------------------------------
async function doExport() {
  const runsDone = $$('#runner-list .arun.done').length;
  if (!runsDone) return toast('Run at least one agent first', true);
  const btn = $('#export-btn'); btn.disabled = true; btn.textContent = 'Generating…';
  try {
    const fmt = $('#export-format').value;
    const { job } = await api('POST', `/api/projects/${currentId}/export`, { format: fmt });
    const res = await pollJob(job);
    await loadOutputs();
    // trigger the browser download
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
  const el = $('#export-files');
  el.innerHTML = files.map(f => `
    <div class="ef">
      <span class="ic">${esc(f.format)}</span>
      <div><b>${esc(f.filename)}</b> <small>· ${esc(f.summary || '')} · ${esc((f.created_at || '').slice(0, 10))}</small></div>
      <a href="/api/outputs/${f.id}/download" download>Download</a>
    </div>`).join('');
}

// ---- settings ---------------------------------------------------------------
async function openSettings() {
  const s = await api('GET', '/api/settings').catch(() => ({}));
  $('#s-key').value = '';
  $('#s-orkey').value = '';
  $('#s-brain').value = s.project_brain || '';
  $('#s-brain-chars').textContent = s.brain_chars || 0;
  const stat = (id, on) => { const e = $(id); e.textContent = on ? 'Connected.' : 'Not connected.'; e.style.color = on ? 'var(--ok)' : 'var(--muted)'; };
  $('#s-apify').value = '';
  stat('#s-apify-note', s.apify_configured);
  // Actors are auto-selected per platform — show the mapping read-only.
  const PLAT_LABEL = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', linkedin: 'LinkedIn', x: 'X' };
  $('#apify-auto').innerHTML = Object.entries(s.apify_actors_auto || {}).map(([k, actor]) =>
    `<span class="aa"><span class="tick">✓</span><span class="pl">${esc(PLAT_LABEL[k] || k)}</span><span class="ac">${esc(actor)}</span></span>`).join('');
  $('#s-windsor').value = '';
  stat('#s-windsor-note', s.windsor_configured);
  $('#s-dfs-login').value = s.dfs_login || '';
  $('#s-dfs-pass').value = '';
  stat('#s-dfs-note', s.dfs_configured);
  $('#s-ahrefs').value = '';
  stat('#s-ahrefs-note', s.ahrefs_configured);
  loadBrain();
  $('#s-models').innerHTML = (s.agent_models || []).map(m => {
    const a = PIPELINE.find(p => p.key === m.key) || {};
    const provider = m.provider || 'anthropic';
    return `<div class="model-row">
      <div class="mr-name">${esc(a.name || m.key)}<small>Agent ${a.n || '?'} · <span class="tag ${provider === 'openrouter' ? 'openrouter' : modelClass(m.model)}" style="margin-left:0">${provider}</span></small></div>
      <input class="mono" data-key="${esc(m.key)}" value="${esc(provider)}:${esc(m.model)}">
    </div>`;
  }).join('');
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
  // Safety guard: never save while the settings form isn't actually open — a
  // stray/programmatic click must not persist a blank, unrendered form and wipe
  // stored values (dfs_login, project_brain, model overrides).
  if ($('#settings-modal').classList.contains('hidden')) return;
  const agent_models = {};
  $$('#s-models input').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models };
  const key = $('#s-key').value.trim();
  if (key) body.anthropic_key = key;
  const orkey = $('#s-orkey').value.trim();
  if (orkey) body.openrouter_key = orkey;
  // Only overwrite the stored DataForSEO login when the field has a value, so a
  // blank field can never clear a saved login (mirrors how the keys are guarded).
  const dfsLogin = $('#s-dfs-login').value.trim(); if (dfsLogin) body.dfs_login = dfsLogin;
  const apifyTok = $('#s-apify').value.trim(); if (apifyTok) body.apify_token = apifyTok;
  const dfsPass = $('#s-dfs-pass').value.trim(); if (dfsPass) body.dfs_password = dfsPass;
  const win = $('#s-windsor').value.trim(); if (win) body.windsor_api_key = win;
  const ahrefs = $('#s-ahrefs').value.trim(); if (ahrefs) body.ahrefs_api_key = ahrefs;
  try {
    await api('POST', '/api/settings', body);
    $('#settings-modal').classList.add('hidden');
    toast('Settings saved');
    const [health, pipeline] = await Promise.all([api('GET', '/api/health'), api('GET', '/api/pipeline')]);
    PIPELINE = pipeline; renderHealth(health); renderPipeline();
  } catch (err) { toast(err.message, true); }
}

// ---- wire up ----------------------------------------------------------------
$('#brief').addEventListener('submit', submit);
$('#reset-btn').addEventListener('click', () => {
  setTimeout(() => { setSkills([]); hideAutofill(); currentId = null;
    $('#runner').classList.add('hidden'); $('#saved-card').classList.add('hidden');
    $('#context-files').innerHTML = '';
    const btn = $('#submit-btn'); btn.textContent = 'Save brief & build'; delete $('#brief').dataset.editing; }, 0);
});
$('#run-all').addEventListener('click', runAll);
$('#verify-btn').addEventListener('click', verifyAndClean);
$('#sharpen-btn')?.addEventListener('click', sharpenToBar);
$('#calibrate-btn')?.addEventListener('click', calibrateBar);

// Sharpen: score the quality agents and refine them toward the bar; the sharpened
// output becomes the one shown and exported.
async function sharpenToBar() {
  if (!currentId) { toast('Run the agents first, then sharpen', true); return; }
  if (runnerBusy) { toast('Wait for the current run to finish', true); return; }
  const btn = $('#sharpen-btn'); btn.disabled = true; const label = btn.textContent; btn.textContent = 'Sharpening…';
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

// Calibrate: one-time, run the quality agents on Claude and set each bar to what
// Claude scores. Opt-in and Anthropic-billable.
async function calibrateBar() {
  if (!currentId) { toast('Run the agents first, then calibrate', true); return; }
  if (!confirm('Calibrate the quality bar by running the brand, algorithm, strategy and ideas agents on Claude for this brief. This uses Anthropic credits. Continue?')) return;
  const btn = $('#calibrate-btn'); btn.disabled = true; const label = btn.textContent; btn.textContent = 'Calibrating…';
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
  if (runnerBusy) { toast('Wait for the current run to finish', true); return; }
  const btn = $('#verify-btn'); btn.disabled = true; const label = btn.textContent; btn.textContent = 'Verifying…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/verify-apply`);
    const res = await pollJob(job, (pct, msg) => { btn.textContent = msg ? `Verifying… ${pct}%` : 'Verifying…'; });
    await hydrateRuns(); // reload every agent card — now showing the moderated output
    if (!res || !res.edits) toast('Verifier found nothing to change — the output is already sourced.');
    else toast(`Verified & cleaned: ${res.relabelled} claim(s) relabelled “Directional”, ${res.removed} removed across ${res.agentsChanged} agent(s). The output and export now reflect this.`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}
$('#pick-all').addEventListener('change', e => { $$('#runner-list [data-pick]').forEach(c => { c.checked = e.target.checked; }); });
$('#export-btn').addEventListener('click', doExport);

// context dropzone
const dz = $('#dropzone');
$('#context-input').addEventListener('change', e => { uploadContextFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); if (ev !== 'drop' && e.relatedTarget && dz.contains(e.relatedTarget)) return; dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) uploadContextFiles(e.dataTransfer.files); });
$('#f-brand').addEventListener('change', e => tryAutofill(e.target.value));
$('#f-brand').addEventListener('blur', e => tryAutofill(e.target.value));
['brand', 'category', 'url', 'competitors', 'platforms'].forEach(name => {
  const el = $('#brief').elements[name];
  if (el) el.addEventListener('input', scheduleHandleLookup);
});
$('#autofill-dismiss').addEventListener('click', () => { $('#brief').reset(); setSkills([]); hideAutofill(); $('#f-brand').focus(); });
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
$('#data-selftest').addEventListener('click', runDataSelfTest);

// Probe each configured data connector and render pass/fail + the exact detail,
// so credential problems (e.g. DataForSEO 40100) are caught in Settings, not mid-run.
async function runDataSelfTest() {
  const btn = $('#data-selftest'); const box = $('#s-selftest-results');
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Testing…';
  box.innerHTML = '<div class="empty">Probing connectors…</div>';
  try {
    const { results } = await api('GET', '/api/data/selftest');
    box.innerHTML = (results || []).map(r => {
      const icon = r.ok === true ? '✓' : r.ok === false ? '✕' : '○';
      const cls = r.ok === true ? 'ok' : r.ok === false ? 'bad' : 'muted';
      return `<div class="bf"><b>${icon} ${esc(r.source)}</b><small class="${cls}">${esc(r.detail || '')}</small></div>`;
    }).join('') || '<div class="empty">No connectors configured.</div>';
  } catch (err) { box.innerHTML = `<div class="empty">${esc(err.message)}</div>`; }
  btn.disabled = false; btn.textContent = label;
}
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

boot();
