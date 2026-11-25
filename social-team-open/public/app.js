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
const modelShort = m => /opus/i.test(m) ? 'Opus 5' : /fable/i.test(m) ? 'Fable 5' : /haiku/i.test(m) ? 'Haiku 4.5' : /sonnet/i.test(m) ? 'Sonnet 5' : /glm/i.test(m) ? 'GLM-5.2' : /kimi/i.test(m) ? 'Kimi K3' : String(m || '').split('/').pop();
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
  setSkills(p.skills);
}
function hideAutofill() { $('#autofill').classList.remove('show'); autofillModel = null; }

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
    social_handles: v('social_handles'),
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
  $('#runner-list').innerHTML = RUN_AGENTS().map(a => `
    <div class="arun" id="arun-${a.key}" data-key="${a.key}">
      <div class="arun-top">
        <input type="checkbox" class="arun-pick" data-pick="${a.key}" checked title="Include this agent when you Run selected">
        <span class="num">${a.n}</span>
        <div class="arun-meta">
          <div class="arun-name">${esc(a.name)}
            <span class="tag ${modelClass(a.model)}">${modelShort(a.model)}</span>
          </div>
          <div class="arun-sub">${esc(a.role)}</div>
        </div>
        <div class="arun-state">
          <span class="mode-pill hidden"></span>
          <span class="state-pill">idle</span>
          <button class="run-btn" data-run="${a.key}" title="Run — reuses saved result if inputs are unchanged">Run</button>
          <button class="run-btn rerun" data-rerun="${a.key}" title="ReRun — always re-runs the model from scratch (ignores saved result)">ReRun</button>
          <button class="run-btn stop" data-stop="${a.key}" title="Stop this run">Stop</button>
          <span class="caret">▶</span>
        </div>
      </div>
      <div class="prog"><span></span></div>
      <div class="arun-body"><div class="empty" style="color:var(--muted);font-size:13px;padding:10px 0">Not run yet.</div></div>
    </div>`).join('');

  $$('#runner-list .arun').forEach(row => {
    const key = row.dataset.key;
    $('.arun-top', row).addEventListener('click', e => {
      if (e.target.closest('[data-run],[data-rerun],[data-stop],[data-pick]')) return;
      row.classList.toggle('open');
    });
    $('[data-run]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key); });
    $('[data-rerun]', row).addEventListener('click', e => { e.stopPropagation(); runOne(key, false, true); });
    $('[data-stop]', row).addEventListener('click', e => { e.stopPropagation(); stopAgent(key); });
    $('[data-pick]', row).addEventListener('change', syncPickAll);
  });
  syncPickAll();
}
// Keep the "Select all" master checkbox in sync with the per-agent ticks.
function syncPickAll() {
  const picks = $$('#runner-list [data-pick]');
  const master = $('#pick-all');
  if (!master || !picks.length) return;
  const on = picks.filter(c => c.checked).length;
  master.checked = on === picks.length;
  master.indeterminate = on > 0 && on < picks.length;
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
const runningJobs = {};   // agentKey -> jobId currently running (for Stop)
const stoppedKeys = new Set();
// Stop a running agent: abort its in-flight model call on the server.
async function stopAgent(key) {
  const jid = runningJobs[key];
  if (!jid) return;
  stoppedKeys.add(key);
  setState(key, 'running', { label: 'stopping…' });
  try { await api('POST', `/api/jobs/${jid}/stop`); } catch { /* the poll will settle it */ }
}
// forceFreshArg: null = follow the global toggle (Run); true = ReRun (always fresh).
async function runOne(key, silent = false, forceFreshArg = null) {
  if (runnerBusy && !silent) return;
  stoppedKeys.delete(key);
  setState(key, 'running', { label: 'running' }); setProg(key, 8);
  try {
    const fresh = forceFreshArg !== null ? forceFreshArg : forceFresh();
    const qs = fresh ? '?fresh=1' : '';
    const { job } = await api('POST', `/api/projects/${currentId}/run/${key}${qs}`);
    runningJobs[key] = job;
    const res = await pollJob(job, (pct) => setProg(key, Math.max(8, pct)));
    setProg(key, 100);
    setState(key, 'done', { label: res.cached ? 'cached' : 'done', mode: res.mode });
    await loadRunOutput(key, true);
    if (!silent) toast(res.cached ? `${res.agent} retrieved from saved results — no tokens used` : `${res.agent || key} complete (${res.mode})`);
    return res;
  } catch (err) {
    const wasStopped = stoppedKeys.has(key) || /stopped/i.test(err.message);
    if (wasStopped) {
      setState(key, 'idle', { label: 'stopped' }); setProg(key, 0);
      $(`#arun-${key} .arun-body`).innerHTML = `<p style="color:var(--muted);font-size:13px;padding:10px 0">Run stopped by user.</p>`;
      if (!silent) toast(`${key} run stopped`);
    } else {
      setState(key, 'error', { label: 'error' });
      $(`#arun-${key} .arun-body`).innerHTML = `<p style="color:var(--bad);font-size:13px;padding:10px 0">${esc(err.message)}</p>`;
      if (!silent) toast(err.message, true);
    }
    throw err;
  } finally {
    delete runningJobs[key];
    stoppedKeys.delete(key);
  }
}

const isPicked = k => { const c = $(`[data-pick="${k}"]`); return c ? c.checked : true; };
async function runAll() {
  if (runnerBusy) return;
  // Run only the ticked agents — still in pipeline order (2 → 9), so the sequence
  // stays valid; the dependency gate ensures each picked agent has all prior
  // context (from this run or already saved).
  const order = RUN_AGENTS().map(a => a.key).filter(isPicked);
  if (!order.length) { toast('Tick at least one agent to run', true); return; }
  runnerBusy = true;
  const btn = $('#run-all'); btn.disabled = true; btn.textContent = 'Running…';
  order.forEach(k => { setState(k, 'idle', { label: 'waiting' }); setProg(k, 0); });
  try {
    let cached = 0, ran = 0, halted = null;
    for (let i = 0; i < order.length; i++) {
      const k = order[i];
      const r = await runOne(k, true).catch(() => null);   // await each before the next
      if (r && r.cached) cached++;
      else if (r) ran++;
      else {
        // Chain broke here — HALT; mark downstream agents as waiting.
        halted = k;
        for (const rest of order.slice(i + 1)) { setState(rest, 'idle', { label: 'waiting' }); setProg(rest, 0); }
        break;
      }
    }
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
  const agent_models = {};
  $$('#s-models input').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models };
  const key = $('#s-key').value.trim();
  if (key) body.anthropic_key = key;
  const orkey = $('#s-orkey').value.trim();
  if (orkey) body.openrouter_key = orkey;
  body.dfs_login = $('#s-dfs-login').value.trim();
  const apifyTok = $('#s-apify').value.trim(); if (apifyTok) body.apify_token = apifyTok;
  const dfsPass = $('#s-dfs-pass').value.trim(); if (dfsPass) body.dfs_password = dfsPass;
  const win = $('#s-windsor').value.trim(); if (win) body.windsor_api_key = win;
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
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

boot();
