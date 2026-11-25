// Performance Audit+ — SPA front end. Talks to the zero-dependency Node API.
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
    if (await openProject(row.dataset.id)) writeHash(VIEW);
  }));
}

// Load a brief into the form and unlock the later stages. Shared by the recent
// list and by the router, so a deep link lands on the same state a click does.
async function openProject(id, { quiet = false } = {}) {
  const p = await api('GET', `/api/projects/${id}`).catch(() => null);
  if (!p) return null;
  applyAutofill(p); currentId = p.id; hideAutofill();
  $('#brief').dataset.editing = p.id;
  $('#submit-btn').textContent = 'Update brief';
  renderSaved(p); showRunner(p);
  await hydrateRuns();
  if (!quiet) toast(`Loaded “${p.brand}” #${p.id}`);
  return p;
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
    note.innerHTML = '✓ <b>Deep research mode, run as a chain</b> — the first agent measures the accounts and competitors (a minute or two), then each agent reasons over those numbers with live web research, taking <b>several minutes</b>. Each row shows a live work log while it runs. Results are stored and reused until you ReRun or the data changes.';
  }
  if (project.output_format) $('#export-format').value = project.output_format;
  renderRunnerList();
  refreshChainCost();
  $('#runner').classList.remove('hidden');
  setNavReady(true);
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

// Run the Fact Checker over the current outputs, then apply its changes
// so the moderated output is the one shown on screen and exported.
async function verifyAndClean() {
  if (!currentId) { toast('Save a brief and run some agents first', true); return; }
  const btn = $('#verify-btn'); if (!btn) return;
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Verifying…';
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/verify-apply`);
    const res = await pollJob(job, (pct) => { btn.textContent = `Verifying… ${pct || 0}%`; });
    await hydrateRuns();   // reload every agent card — now showing the moderated output
    if (!res || !res.edits) toast('Fact Checker found nothing to change — every claim matches the measured facts or carries a source.');
    else toast(`Verified & cleaned: ${res.relabelled} claim(s) relabelled “Directional”, ${res.removed} removed across ${res.agentsChanged} agent(s). The output and the export now reflect this.`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}


// ---- boot -------------------------------------------------------------------
async function boot() {
  setTimeout(() => {
    $('#splash').classList.add('gone');
    $('#appbar').classList.remove('hidden');
    $('#sidenav').classList.remove('hidden');
    // Reveal the view the router settled on. Blanket-unhiding #app here raced
    // applyHash(): a deep link to #/run resolved first, then this timer put the
    // brief back on screen underneath it.
    showTab(VIEW, { silent: true });
  }, 1200);
  renderCompGrid([]);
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
  updateRangeLength();
  if (!(health.data && health.data.windsor)) renderWindsor();
  await Promise.all([loadBrands(), loadRecent(), loadConnSummary(), loadGoogle(), loadMeta()]);
  await applyHash();                                 // restore the view in the URL
}

function renderHealth(h) {
  HEALTH = h;
  const d = h.data || {};
  const pill = (id, on, onTxt, offTxt) => { $(`#pill-${id}`).classList.toggle('on', !!on); $(`#pill-${id}-txt`).textContent = on ? onTxt : offTxt; };
  pill('open', h.openrouter === 'connected', 'OpenRouter ready', 'No OpenRouter key');
  pill('google', d.google, d.google_accounts > 1 ? `GA4/GSC · ${d.google_accounts} logins` : (d.google_mode === 'oauth' ? 'Google signed in' : 'GA4/GSC service acct'), 'GA4/GSC via Windsor');
  pill('meta', d.meta, d.meta_accounts > 1 ? `Meta · ${d.meta_accounts} logins` : (d.meta_mode === 'system_user' ? 'Meta system user' : 'Facebook signed in'), 'Meta via Windsor');
  pill('windsor', d.windsor, 'Windsor.ai ready', 'No Windsor.ai key');
  pill('apify', d.apify, 'Apify ready', 'No Apify token');
}

// ---- competitors: six name + website rows -------------------------------------
function renderCompGrid(list) {
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const c = (list || [])[i] || {};
    rows.push(`<span class="n">${i + 1}</span>
      <input data-comp-name="${i}" placeholder="Competitor ${i + 1} name" value="${esc(c.name || '')}">
      <input data-comp-url="${i}" placeholder="https://competitor.com" value="${esc(c.url || '')}">`);
  }
  $('#comp-grid').innerHTML = rows.join('');
}
function getCompetitors() {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const name = ($(`[data-comp-name="${i}"]`) || {}).value || '';
    const url = ($(`[data-comp-url="${i}"]`) || {}).value || '';
    if (name.trim()) out.push({ name: name.trim(), url: url.trim() });
  }
  return out;
}

// ---- the audit window -----------------------------------------------------------
function updateRangeLength() {
  const s = $('#f-start').value, e = $('#f-end').value, el = $('#range-len');
  if (!s && !e) { el.textContent = 'Defaults to the last 90 days'; el.classList.add('empty'); return; }
  if (!s || !e) { el.textContent = 'Pick both dates'; el.classList.add('empty'); return; }
  const d = Math.round((new Date(e) - new Date(s)) / 86400000) + 1;
  if (!(d > 0)) { el.textContent = 'End is before start'; el.classList.add('empty'); return; }
  el.textContent = `${d} days · ${(d / 7).toFixed(1)} weeks`; el.classList.remove('empty');
}

// ---- autofill -------------------------------------------------------------------
function applyAutofill(p) {
  const f = $('#brief');
  const set = (name, val) => { const el = f.elements[name]; if (el) el.value = val ?? ''; };
  set('brand', p.brand); set('category', p.category); set('url', p.url);
  set('geography', p.geography); set('audit_start', p.audit_start); set('audit_end', p.audit_end);
  set('objective', p.objective); set('planned_budget', p.planned_budget);
  set('ga4_property', p.ga4_property); set('gsc_site', p.gsc_site);
  set('influencer_roster', p.influencer_roster); set('output_format', p.output_format);
  renderCompGrid(p.competitors || []);
  setSkills(p.skills);
  updateRangeLength();
  METASEL = p.meta_ad_accounts || []; METASEL_TOUCHED = METASEL.length > 0; if (METAACCTS.length) renderMeta();
  WSEL = p.windsor_accounts || {};
  WSEL_TOUCHED = Object.keys(WSEL).length > 0;
  renderLeadState(p.lead_file ? { name: p.lead_file } : null);
  if (WINDSOR.configured) renderWindsor();
}

// ---- connections summary ----------------------------------------------------------
async function loadConnSummary() {
  const s = await api('GET', '/api/settings').catch(() => ({}));
  const row = (label, on, detail) => `<div class="conn-head" style="margin:4px 0"><span class="conn-title">${esc(label)}</span><span class="conn-state ${on ? 'ok' : 'warn'}">${on ? '✓ ' : '— '}${esc(detail)}</span></div>`;
  $('#conn-summary').innerHTML = [
    row('OpenRouter (runs the agents)', s.openrouter_configured, s.openrouter_configured ? 'connected' : 'required — add it in Settings'),
    row('Google (GA4 + Search Console, direct)', s.google_configured, s.google_configured ? googleSummary(s.oauth && s.oauth.google, s.google_sa_set) : 'no login connected — Windsor.ai is used instead'),
    row('Meta Ads (direct)', s.meta_configured, s.meta_configured ? metaSummary(s.oauth && s.oauth.meta) : 'no login connected — Windsor.ai is used instead'),
    row('Windsor.ai (ad accounts; GA4/GSC fallback)', s.windsor_configured, s.windsor_configured ? 'connected' : 'not set — no ad-platform data'),
    row('Apify (competitor ad libraries)', s.apify_configured, s.apify_configured ? 'connected' : 'not set — no competitor ads'),
    row('DataForSEO (search footprint)', s.dfs_configured, s.dfs_configured ? `connected as ${s.dfs_login}` : 'not set'),
    row('Ahrefs (authority, paid traffic)', s.ahrefs_configured, s.ahrefs_configured ? 'connected' : 'not set'),
    '<div class="actions" style="margin-top:6px"><button class="btn ghost small" type="button" id="conn-open">Open Settings</button></div>'
  ].join('');
  $('#conn-open')?.addEventListener('click', openSettings);
}

// ---- GA4 / GSC direct ----------------------------------------------------------------
async function loadGoogle(refresh = false) {
  const g = await api('GET', `/api/google/properties${refresh ? '?refresh=1' : ''}`).catch(() => ({ configured: false }));
  const st = $('#google-state');
  if (!g.configured) { st.textContent = 'No Google login connected — GA4 and Search Console will come from Windsor.ai. Add client logins in Settings.'; st.className = 'conn-state warn'; $('#ga4-list').innerHTML = ''; $('#gsc-list').innerHTML = ''; return g; }
  const many = (g.identities || []).length > 1;
  $('#ga4-list').innerHTML = (g.properties || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.account ? ` — ${esc(p.account)}` : ''}${many ? ` · via ${esc(p.via)}` : ''}</option>`).join('');
  $('#gsc-list').innerHTML = (g.sites || []).map(s => `<option value="${esc(s.id)}">${esc(s.permission || '')}${many ? ` · via ${esc(s.via)}` : ''}</option>`).join('');
  const n = (g.properties || []).length, m = (g.sites || []).length, k = (g.identities || []).length;
  const bad = (g.identities || []).filter(i => (i.errors || []).length);
  st.textContent = `✓ ${k} Google login${k === 1 ? '' : 's'} — ${n} GA4 propert${n === 1 ? 'y' : 'ies'} and ${m} Search Console site(s) visible${bad.length ? ` · ${bad.length} login(s) need attention — see Settings` : ''}`;
  st.className = `conn-state ${bad.length ? 'warn' : (n || m ? 'ok' : 'warn')}`;
  return g;
}

// ---- Meta Ads direct account picker -----------------------------------------------------------
let METAACCTS = [], METASEL = [], METASEL_TOUCHED = false, METAIDS = [];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function googleSummary(g, saSet) {
  const c = (g && g.connections) || [];
  const bits = c.map(x => x.email || 'Google account');
  if (saSet) bits.push('service account');
  return bits.length ? `${plural(bits.length, 'identity', 'identities')}: ${bits.join(', ')}` : 'not connected';
}
function metaSummary(m) {
  const c = (m && m.connections) || [];
  const bits = c.map(x => `${x.name || 'Facebook user'}${x.days_left != null ? ` (${x.days_left}d left)` : ''}`);
  if (m && m.system_token_set) bits.push('System User token');
  return bits.length ? `${plural(bits.length, 'login', 'logins')}: ${bits.join(', ')}` : 'not connected';
}
function brandMatch(name) {
  const b = ($('#f-brand').value || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(t => t.length >= 3);
  const host = (($('#f-url').value || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[./]/)[0] || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  return (host.length >= 4 && n.replace(/[^a-z0-9]/g, '').includes(host)) || (b.length && b.every(t => n.includes(t)));
}
async function loadMeta(refresh = false) {
  const st = $('#meta-state'), box = $('#meta-accts');
  const r = await api('GET', `/api/meta/accounts${refresh ? '?refresh=1' : ''}`).catch(() => ({ configured: false, accounts: [] }));
  st.classList.remove('bad');
  if (!r.configured) { st.textContent = 'No Facebook login connected — Meta Ads will come from Windsor.ai. Add client logins in Settings.'; st.className = 'conn-state warn'; box.innerHTML = ''; METAACCTS = []; METAIDS = []; return r; }
  METAACCTS = r.accounts || []; METAIDS = r.identities || [];
  renderMeta();
  return r;
}
function renderMeta() {
  const st = $('#meta-state'), box = $('#meta-accts');
  const bad = METAIDS.filter(i => i.error);
  const badTxt = bad.length ? ` · ${bad.length} login(s) need attention — see Settings` : '';
  if (!METAACCTS.length) { box.innerHTML = ''; st.textContent = `Connected, but the Facebook login(s) see no ad accounts${badTxt}.`; st.className = 'conn-state warn'; return; }
  const many = METAIDS.length > 1;
  const sug = new Set(METAACCTS.filter(a => brandMatch(a.name) || brandMatch(a.business)).map(a => a.id));
  const sel = METASEL_TOUCHED ? new Set(METASEL) : sug;
  box.innerHTML = METAACCTS.map(a => `<label class="acct ${sug.has(a.id) ? 'sug' : ''}" title="act_${esc(a.id)}${a.business ? ' · ' + esc(a.business) : ''} · via ${esc(a.via)}"><input type="checkbox" data-macct value="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''}>${esc(a.name)}${sug.has(a.id) ? ' <small>match</small>' : ''}${many ? ` <small>· ${esc(a.via)}</small>` : ''}</label>`).join('');
  const n = [...sel].length;
  st.textContent = `✓ ${plural(METAACCTS.length, 'ad account', 'ad accounts')} across ${plural(METAIDS.length, 'login', 'logins')} · ${n ? `${n} selected` : 'none selected — the audit will auto-match by brand name'}${badTxt}`;
  st.className = `conn-state ${bad.length ? 'warn' : (n ? 'ok' : '')}`;
  $$('#meta-accts [data-macct]').forEach(cb => cb.addEventListener('change', () => { METASEL_TOUCHED = true; METASEL = $$('#meta-accts [data-macct]:checked').map(x => x.value); renderMeta(); }));
}

// ---- Windsor.ai account pickers ----------------------------------------------------------
let WINDSOR = { configured: false, connectors: {}, suggestion: {} };
let WSEL = {};             // the brief's explicit selection {connector: [ids]}
let WSEL_TOUCHED = false;  // until the user ticks something, the suggestion is shown ticked
async function detectWindsor(force = false) {
  const brand = $('#f-brand').value.trim();
  const btn = $('#windsor-detect'); btn.disabled = true; btn.textContent = 'Detecting…';
  try {
    WINDSOR = await api('POST', '/api/windsor/accounts', { brand, url: $('#f-url').value.trim(), force });
    renderWindsor();
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Detect accounts on Windsor.ai'; }
}
function renderWindsor() {
  const el = $('#windsor-conn');
  if (!WINDSOR.configured) { el.innerHTML = '<div class="conn"><span class="conn-state warn">No Windsor.ai key — add it in Settings to read the ad accounts.</span></div>'; return; }
  const direct = HEALTH.data && HEALTH.data.google;
  el.innerHTML = Object.entries(WINDSOR.connectors || {}).map(([id, c]) => {
    const sug = new Set((WINDSOR.suggestion || {})[id] || []);
    const sel = WSEL_TOUCHED ? new Set(WSEL[id] || []) : sug;
    const ga = (id === 'googleanalytics4' || id === 'searchconsole') && direct
      ? '<div class="hint">A Google key is set, so this is only used if the direct read cannot resolve the property.</div>' : '';
    if (!c.connected) {
      return `<div class="conn"><div class="conn-head"><span class="conn-title">${esc(c.label)}</span><span class="conn-state">${c.code === 'no_accounts_configured' ? 'not connected' : esc(c.error || 'unavailable')}</span></div>${c.connectUrl ? `<div class="hint"><a href="${esc(c.connectUrl)}" target="_blank" rel="noopener">Connect it on Windsor.ai →</a></div>` : ''}</div>`;
    }
    const chips = c.accounts.map(a => `<label class="acct ${sug.has(a.id) ? 'sug' : ''}" title="${esc(a.id)}"><input type="checkbox" data-wacct="${esc(id)}" value="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''}>${esc(a.name)}${sug.has(a.id) ? ' <small>match</small>' : ''}</label>`).join('');
    const nsel = [...sel].length;
    return `<div class="conn"><div class="conn-head"><span class="conn-title">${esc(c.label)}</span><span class="conn-state ${nsel ? 'ok' : ''}">${nsel ? `${nsel} selected` : 'none selected'} · ${c.accounts.length} on Windsor</span></div><div class="acct-list">${chips}</div>${ga}${nsel > 1 ? '<div class="hint">More than one account selected — their figures are added together. Keep only the ones that belong to this brand.</div>' : ''}</div>`;
  }).join('');
  $$('#windsor-conn [data-wacct]').forEach(cb => cb.addEventListener('change', () => {
    WSEL_TOUCHED = true; WSEL = getWindsorSelection(); renderWindsor();
  }));
}
function getWindsorSelection() {
  const out = {};
  $$('#windsor-conn [data-wacct]:checked').forEach(cb => { (out[cb.dataset.wacct] = out[cb.dataset.wacct] || []).push(cb.value); });
  return out;
}

// ---- the lead file ---------------------------------------------------------------------
function renderLeadState(info) {
  const st = $('#lead-state');
  if (!info) { st.textContent = 'No lead file attached.'; $('#lead-remove').classList.add('hidden'); return; }
  st.innerHTML = `✓ <b>${esc(info.name)}</b>${info.preview ? (info.preview.error ? ` — <span style="color:var(--bad)">${esc(info.preview.error)}</span>` : ` — ${Number(info.preview.leads_in_window || 0).toLocaleString()} leads in the window of ${Number(info.preview.rows_in_file || 0).toLocaleString()} rows · columns found: ${esc(Object.keys(info.preview.columns || {}).join(', ') || 'none recognised')}`) : ''}`;
  $('#lead-remove').classList.remove('hidden');
}
async function ensureSaved() {
  if (currentId) return true;
  if (!$('#f-brand').value.trim()) { $('#f-brand').focus(); toast('Enter a brand first', true); return false; }
  const saved = await api('POST', '/api/projects', collect());
  currentId = saved.id; $('#brief').dataset.editing = saved.id;
  $('#submit-btn').textContent = 'Update brief';
  renderSaved(saved); showRunner(saved);
  await Promise.all([loadBrands(), loadRecent()]);
  return true;
}
async function uploadLead(file) {
  if (!file) return;
  try {
    if (!(await ensureSaved())) return;
    $('#lead-state').textContent = `Uploading ${file.name}…`;
    const r = await fetch(`/api/projects/${currentId}/leads?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    renderLeadState({ name: file.name, preview: j.preview });
    toast('Lead file attached — analysed as aggregates only');
  } catch (e) { toast(e.message, true); renderLeadState(null); }
}
async function removeLead() {
  if (!currentId) return;
  await api('DELETE', `/api/projects/${currentId}/leads`).catch(() => {});
  renderLeadState(null); toast('Lead file removed');
}

// ---- submit ------------------------------------------------------------------------------
function collect() {
  const f = $('#brief').elements;
  const v = n => (f[n] ? f[n].value : '');
  return {
    brand: v('brand'), category: v('category'), url: v('url'), competitors: getCompetitors(),
    geography: v('geography'), audit_start: v('audit_start'), audit_end: v('audit_end'),
    objective: v('objective'), planned_budget: v('planned_budget'),
    ga4_property: v('ga4_property'), gsc_site: v('gsc_site'),
    windsor_accounts: WINDSOR.configured ? getWindsorSelection() : WSEL,
    meta_ad_accounts: METAACCTS.length ? $$('#meta-accts [data-macct]:checked').map(x => x.value) : METASEL,
    influencer_roster: v('influencer_roster'), output_format: v('output_format'), skills: getSkills()
  };
}
async function submit(e) {
  e.preventDefault();
  const body = collect();
  if (!body.brand.trim()) { $('#f-brand').focus(); return toast('Brand is required', true); }
  if (body.audit_start && body.audit_end && body.audit_start > body.audit_end) return toast('The audit end date is before the start date', true);
  const btn = $('#submit-btn'); btn.disabled = true;
  try {
    const editing = $('#brief').dataset.editing;
    const saved = editing ? await api('PUT', `/api/projects/${editing}`, body) : await api('POST', '/api/projects', body);
    currentId = saved.id;
    $('#brief').dataset.editing = saved.id;   // keep editing this brief — see the duplicate-brief bug in performance-team
    btn.textContent = 'Update brief';
    renderSaved(saved); showRunner(saved); hideAutofill();
    await Promise.all([loadBrands(), loadRecent()]);
    await hydrateRuns();
    loadDashboard({ quiet: true });
    toast(`Brief saved — “${saved.brand}” #${saved.id}`);
    showTab('run');
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; }
}
function renderSaved(p) {
  $('#saved-brand').textContent = p.brand;
  const w = p.window || {};
  const kv = (k, v) => v ? `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : '';
  $('#saved-kvs').innerHTML = [
    kv('Category', p.category), kv('URL', p.url),
    kv('Competitors', (p.competitors || []).map(c => c.name).join(', ')),
    kv('Audit window', w.from ? `${w.from} → ${w.to} (${w.days} days)` : ''),
    kv('Market', p.geography), kv('Planned budget', p.planned_budget),
    kv('GA4 (direct)', p.ga4_property), kv('Search Console (direct)', p.gsc_site),
    kv('Windsor accounts', Object.entries(p.windsor_accounts || {}).map(([k, v]) => `${k} ${v.length}`).join(' · ')),
    kv('Lead file', p.lead_file ? 'attached' : ''), kv('Brief', `#${p.id}`)
  ].join('');
  $('#saved-card').classList.remove('hidden');
}

// ---- settings --------------------------------------------------------------------------------
async function openSettings() {
  const s = await api('GET', '/api/settings').catch(() => ({}));
  const stat = (id, on, txt) => { const e = $(id); e.textContent = on ? (txt || 'Connected.') : 'Not connected.'; e.style.color = on ? 'var(--ok)' : 'var(--muted)'; };
  $('#s-openrouter').value = ''; stat('#s-open-note', s.openrouter_configured);
  $('#s-key').value = ''; stat('#s-key-note', s.anthropic_configured);
  $('#s-google').value = '';
  const sn = $('#s-google-note'); sn.textContent = s.google_sa_set ? 'Service-account key saved.' : 'Not set.'; sn.style.color = s.google_sa_set ? 'var(--ok)' : 'var(--muted)';
  renderSignIn(s);
  $('#s-windsor').value = ''; stat('#s-windsor-note', s.windsor_configured);
  $('#s-apify').value = ''; stat('#s-apify-note', s.apify_configured);
  $('#apify-auto').innerHTML = Object.entries(s.apify_actors_auto || {}).map(([k, actor]) =>
    `<span class="aa"><span class="tick">✓</span><span class="pl">${esc(k.replace('_', ' '))}</span><span class="ac">${esc(actor)}</span></span>`).join('');
  $('#s-dfs-login').value = s.dfs_login || ''; $('#s-dfs-key').value = '';
  stat('#s-dfs-note', s.dfs_configured);
  if (!s.dfs_configured && (s.dfs_login || s.dfs_key_set)) { const e = $('#s-dfs-note'); e.textContent = s.dfs_key_set ? 'API key saved, but the Login ID is missing.' : 'Login ID saved, but the API key is missing.'; e.style.color = 'var(--warn)'; }
  $('#s-ahrefs-login').value = s.ahrefs_login || ''; $('#s-ahrefs-pass').value = ''; $('#s-ahrefs-key').value = '';
  stat('#s-ahrefs-note', s.ahrefs_configured);
  if (!s.ahrefs_configured && (s.ahrefs_login || s.ahrefs_password_set)) { const e = $('#s-ahrefs-note'); e.textContent = 'Login details saved, but the API key is missing — Ahrefs cannot be called without it.'; e.style.color = 'var(--warn)'; }
  $('#s-brain').value = s.project_brain || '';
  $('#s-brain-chars').textContent = s.brain_chars || 0;
  loadBrain();
  indexModelNames(s.agent_models);
  $('#s-models').innerHTML = (s.agent_models || []).map(m => `
    <div class="model-row">
      <div class="mr-name">${esc(m.name)}<small>${m.specN ? `Agent ${m.specN}` : esc(m.badge || `Agent ${m.n}`)} · ${m.measured_runs ? `${esc(usd(m.measured_usd))} measured over ${m.measured_runs} run(s)` : `~${esc(usd(m.est_usd))} per run, ${esc(mins(m.est_minutes))}`}</small></div>
      <select data-key="${esc(m.key)}">${modelOptionsHTML(m.options, m.model)}</select>
    </div>`).join('');
  $('#settings-modal').classList.remove('hidden');
}
let OAUTH_CHANGES = null, OAUTH_IDS = null, OAUTH_WATCH = null;
const fmtDate = d => d ? new Date(String(d).replace(' ', 'T') + (/[Z+]/.test(d) ? '' : 'Z')).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
function connRow(provider, id, who, sub, what, whatCls, removable) {
  return `<div class="conn-row" data-prov="${provider}" data-id="${esc(id)}"><div class="who">${esc(who)}<small>${esc(sub)}</small></div>` +
    `<div class="what ${whatCls || ''}">${esc(what)}</div><div class="acts"><button class="btn ghost small" type="button" data-act="test">Test</button>` +
    `${removable ? '<button class="btn ghost small" type="button" data-act="remove">Remove</button>' : ''}</div></div>`;
}
// fields: also reset the setup inputs (only when Settings is opened, never on a
// background refresh — that would wipe what the user is typing).
function renderSignIn(s, { fields = true } = {}) {
  const o = s.oauth || {}, g = o.google || {}, m = o.meta || {};
  const set = (id, cls, txt) => { const e = $(id); e.className = `signin-state ${cls}`; e.textContent = txt; };
  const gc = g.connections || [], mc = m.connections || [];
  OAUTH_CHANGES = o.changes; OAUTH_IDS = new Set([...gc.map(c => `g${c.id}`), ...mc.map(c => `m${c.id}`)]);

  // Google
  $('#g-signin-txt').textContent = gc.length ? 'Add another Google account' : 'Sign in with Google';
  if (!g.ready) set('#g-state', 'warn', 'One-time setup needed first — open it below.');
  else if (gc.length) set('#g-state', 'ok', `✓ ${plural(gc.length, 'Google login', 'Google logins')} connected`);
  else set('#g-state', '', 'No client logins yet — press the button to add one.');
  $('#g-conns').innerHTML = gc.map(c => connRow('google', c.id, c.email || 'Google account', `connected ${fmtDate(c.since)}`, c.error || 'checking what it can see…', c.error ? 'bad' : '', true)).join('') +
    (s.google_sa_set ? connRow('google', 'sa', 'Service-account key', 'unattended alternative', 'checking what it can see…', '', false) : '');
  $('#g-app-clear').classList.toggle('hidden', !(g.client_id_set || g.client_secret_set));
  if (fields) {
    $('#s-g-client-id').value = ''; $('#s-g-client-id').placeholder = g.client_id_set ? 'saved — type to replace' : '…apps.googleusercontent.com';
    $('#s-g-client-secret').value = ''; $('#s-g-client-secret').placeholder = g.client_secret_set ? 'saved — leave blank to keep' : 'GOCSPX-…';
    $('#g-setup').open = !g.ready;
  }
  if (o.redirect) { $('#g-redirect').textContent = o.redirect.google; $('#m-redirect').textContent = o.redirect.meta; }

  // Meta
  $('#m-signin-txt').textContent = mc.length ? 'Add another Facebook account' : 'Continue with Facebook';
  if (!m.ready && !m.system_token_set) set('#m-state', 'warn', 'One-time setup needed first — open it below.');
  else if (mc.length || m.system_token_set) {
    const soon = mc.filter(c => c.days_left != null && c.days_left <= 7);
    set('#m-state', soon.length ? 'warn' : 'ok', `✓ ${plural(mc.length, 'Facebook login', 'Facebook logins')} connected${m.system_token_set ? ' + System User token' : ''}${soon.length ? ` — ${soon.length} expiring within a week` : ''}`);
  } else set('#m-state', '', 'No client logins yet — press the button to add one.');
  $('#m-conns').innerHTML = mc.map(c => {
    const d = c.days_left, exp = d == null ? '' : d < 0 ? `expired ${fmtDate(c.expires)} — log in again` : `${plural(d, 'day', 'days')} left`;
    return connRow('meta', c.id, c.name || 'Facebook user', `connected ${fmtDate(c.since)}${exp ? ' · ' + exp : ''}`, 'checking what it can see…', d != null && d <= 7 ? 'warn' : '', true);
  }).join('') + (m.system_token_set ? connRow('meta', 'system', 'System User token', 'does not expire', 'checking what it can see…', '', false) : '');
  $('#m-app-clear').classList.toggle('hidden', !(m.app_id || m.app_secret_set));
  if (fields) {
    $('#s-m-app-id').value = m.app_id || '';
    $('#s-m-app-secret').value = ''; $('#s-m-app-secret').placeholder = m.app_secret_set ? 'saved — leave blank to keep' : '32-character secret';
    $('#s-m-config').value = m.config_id || '';
    $('#s-m-version').value = m.graph_version || 'v26.0';
    $('#s-m-system').value = '';
    $('#m-setup').open = !m.ready && !m.system_token_set;
  }
  const ms = $('#s-m-system-note'); ms.textContent = m.system_token_set ? 'System User token saved — listed with the logins above.' : 'Not set.'; ms.style.color = m.system_token_set ? 'var(--ok)' : 'var(--muted)';
  fillConnCounts();
}

// What each login can see — filled in after the list renders (the server caches
// the listing for five minutes).
async function fillConnCounts(refresh = false) {
  const q = refresh ? '?refresh=1' : '';
  const [g, m] = await Promise.all([
    $('#g-conns').children.length ? api('GET', `/api/google/properties${q}`).catch(() => null) : null,
    $('#m-conns').children.length ? api('GET', `/api/meta/accounts${q}`).catch(() => null) : null
  ]);
  const put = (prov, id, txt, cls) => { const el = $(`.conn-row[data-prov="${prov}"][data-id="${id}"] .what`); if (el) { el.textContent = txt; el.className = `what ${cls}`; } };
  for (const i of (g && g.identities) || []) {
    const errs = i.errors || [];
    put('google', i.id, errs.length ? errs.join(' · ') : `${plural(i.properties, 'GA4 property', 'GA4 properties')} · ${plural(i.sites, 'Search Console site', 'Search Console sites')}${!i.properties && !i.sites ? ' — this account has no access to either' : ''}`,
      errs.length ? 'bad' : (i.properties || i.sites ? 'ok' : 'warn'));
  }
  for (const i of (m && m.identities) || []) {
    put('meta', i.id, i.error || `${plural(i.accounts, 'ad account', 'ad accounts')}${!i.accounts ? ' — this login has no ad-account access' : ''}`, i.error ? 'bad' : (i.accounts ? 'ok' : 'warn'));
  }
}

// Background refresh of just the sign-in blocks (never the rest of Settings).
async function refreshConnections({ announce = false } = {}) {
  const s = await api('GET', '/api/settings').catch(() => null);
  if (!s) return;
  const before = OAUTH_IDS || new Set();
  const o = s.oauth || {};
  const added = [...((o.google || {}).connections || []).filter(c => !before.has(`g${c.id}`)).map(c => c.email),
                 ...((o.meta || {}).connections || []).filter(c => !before.has(`m${c.id}`)).map(c => c.name)];
  if (!$('#settings-modal').classList.contains('hidden')) renderSignIn(s, { fields: false });
  else { OAUTH_CHANGES = o.changes; OAUTH_IDS = new Set([...((o.google || {}).connections || []).map(c => `g${c.id}`), ...((o.meta || {}).connections || []).map(c => `m${c.id}`)]); }
  if (announce && added.length) toast(`✓ Connected ${added.filter(Boolean).join(', ') || 'a new login'}`);
  afterSettingsChange();
}
// While a sign-in may be under way — including in a private window, which cannot
// message this page — check for new logins every few seconds for 15 minutes.
function watchSignIns() {
  clearInterval(OAUTH_WATCH);
  const until = Date.now() + 15 * 60 * 1000;
  OAUTH_WATCH = setInterval(async () => {
    if (Date.now() > until) return clearInterval(OAUTH_WATCH);
    const st = await api('GET', '/api/oauth/status').catch(() => null);
    if (st && st.changes !== OAUTH_CHANGES) await refreshConnections({ announce: true });
  }, 3000);
}

// Settings are saved first so a freshly pasted Client ID / App ID is in place.
async function ensureReady(provider) {
  try { await saveSettings({ keepOpen: true }); } catch { return false; }
  const st = await api('GET', '/api/settings').catch(() => ({}));
  const o = (st.oauth || {})[provider] || {};
  if (o.ready) return true;
  $(provider === 'google' ? '#g-setup' : '#m-setup').open = true;
  toast(provider === 'google' ? 'Paste the Google OAuth Client ID and Client secret first (one-time setup).' : 'Paste the Meta App ID and App secret first (one-time setup).', true);
  return false;
}
// Opens the provider's own login page in a pop-up.
async function signIn(provider) {
  if (!(await ensureReady(provider))) return;
  const w = window.open(`/oauth/${provider}/start`, `oauth-${provider}`, 'width=520,height=700');
  if (!w) return toast('The browser blocked the sign-in window — allow pop-ups for this page, or use "Copy sign-in link".', true);
  watchSignIns();
  toast(provider === 'google' ? 'Finish the sign-in in the new window. For a client, choose "Use another account" and enter their email and password.' : 'Finish the Facebook login in the new window. It uses whoever is logged in to this browser; for a client, use "Copy sign-in link" in a private window.');
}
// A link for a private / incognito window: the client's login then never stays
// signed in to this browser. Every visit to the link starts a fresh sign-in.
async function copySignInLink(provider) {
  if (!(await ensureReady(provider))) return;
  const link = `${location.origin}/oauth/${provider}/start`;
  try { await navigator.clipboard.writeText(link); } catch { /* shown in the toast instead */ }
  watchSignIns();
  toast(`Link copied: ${link}. Open a private window (⌘⇧N in Chrome or Safari, ⌘⇧P in Firefox), paste it, and log in with the client's account. This list updates by itself.`);
}
async function connAction(e) {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const row = b.closest('.conn-row'), prov = row.dataset.prov, id = row.dataset.id;
  const who = row.querySelector('.who').firstChild.textContent;
  const what = row.querySelector('.what');
  if (b.dataset.act === 'test') {
    b.disabled = true; what.textContent = 'Testing…'; what.className = 'what';
    const r = await api('POST', '/api/test-source', { source: prov, conn: id }).catch(err => ({ ok: false, message: err.message }));
    what.textContent = r.message; what.className = `what ${r.ok ? 'ok' : 'bad'}`; b.disabled = false;
    return;
  }
  if (!confirm(`Remove ${who}? The app gives up its access (the client can also revoke it themselves). Audits that relied on this login will fall back to Windsor.ai.`)) return;
  await api('POST', `/api/oauth/${prov}/disconnect`, { id: Number(id) }).catch(err => toast(err.message, true));
  toast(`${who} removed`);
  await refreshConnections();
}
window.addEventListener('message', async (e) => {
  if (!e.data || !e.data.oauth) return;
  if (!e.data.ok) toast(`${e.data.oauth === 'google' ? 'Google' : 'Facebook'} sign-in did not complete — see the pop-up for why.`, true);
  await refreshConnections({ announce: true });
});
window.addEventListener('focus', () => { if (!$('#settings-modal').classList.contains('hidden')) refreshConnections({ announce: true }); });

async function saveSettings(opts = {}) {
  const agent_models = {};
  $$('#s-models select').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models };
  const put = (id, key) => { const v = $(id).value.trim(); if (v) body[key] = v; };
  put('#s-key', 'anthropic_key'); put('#s-openrouter', 'openrouter_key'); put('#s-google', 'google_sa_json');
  put('#s-windsor', 'windsor_api_key'); put('#s-apify', 'apify_token');
  body.dfs_login = $('#s-dfs-login').value.trim(); put('#s-dfs-key', 'dfs_api_key');
  body.ahrefs_login = $('#s-ahrefs-login').value.trim(); put('#s-ahrefs-pass', 'ahrefs_password'); put('#s-ahrefs-key', 'ahrefs_api_key');
  put('#s-g-client-id', 'google_oauth_client_id'); put('#s-g-client-secret', 'google_oauth_client_secret');
  body.meta_app_id = $('#s-m-app-id').value.trim(); put('#s-m-app-secret', 'meta_app_secret');
  body.meta_login_config_id = $('#s-m-config').value.trim();
  if ($('#s-m-version').value.trim()) body.meta_graph_version = $('#s-m-version').value.trim();
  put('#s-m-system', 'meta_system_token');
  try {
    await api('POST', '/api/settings', body);
    $('#s-google').value = '';
    if (opts.keepOpen) return;
    $('#settings-modal').classList.add('hidden');
    toast('Settings saved');
    await afterSettingsChange();
  } catch (err) { toast(err.message, true); throw err; }
}
async function afterSettingsChange() {
  const [health, pipeline] = await Promise.all([api('GET', '/api/health'), api('GET', '/api/pipeline')]);
  PIPELINE = pipeline; indexModelNames(PIPELINE); renderHealth(health); renderPipeline();
  await Promise.all([loadConnSummary(), loadGoogle(), loadMeta()]);
  if (currentId) { renderRunnerList(); await hydrateRuns(); }
}

// ---- dashboard ------------------------------------------------------------------------------------
const nf = v => v == null ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pf = v => v == null ? '—' : `${nf(v)}%`;
let DASH = null;

async function loadDashboard({ quiet = false } = {}) {
  if (!currentId) return;
  try {
    DASH = await api('GET', `/api/projects/${currentId}/dashboard`);
    renderDashboard();
  } catch (e) { if (!quiet) toast(e.message, true); }
}
async function refreshData() {
  if (!(await ensureSaved().catch(e => { toast(e.message, true); return false; }))) return;
  const btn = $('#dash-refresh'); if (btn) { btn.disabled = true; btn.textContent = 'Measuring…'; }
  const note = $('#dash-progress');
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/snapshot`);
    const res = await pollJob(job, (pct, msg) => { if (note) note.textContent = msg || `${pct}%`; });
    toast(`Data refreshed${res.failed ? ` — ${res.failed} source(s) could not be read (see provenance)` : ''}`);
    await loadDashboard();
    refreshCachedFlags();
  } catch (e) { toast(e.message, true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Refresh data'; } if (note) note.textContent = ''; }
}
async function exportFormat(fmt) {
  if (!currentId) return toast('Save a brief first', true);
  try {
    const { job } = await api('POST', `/api/projects/${currentId}/export`, { format: fmt });
    const res = await pollJob(job);
    await loadOutputs();
    const a = document.createElement('a'); a.href = `/api/outputs/${res.id}/download`; a.download = res.filename;
    document.body.appendChild(a); a.click(); a.remove();
    toast(`Exported ${res.filename}`);
  } catch (e) { toast(e.message, true); }
}

function tableHTML(cols, rows, { wide = [] } = {}) {
  if (!rows || !rows.length) return '<div class="ph">No rows.</div>';
  return `<div class="tbl"><table><thead><tr>${cols.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(([, k], i) => {
    const v = typeof k === 'function' ? k(r) : r[k];
    return `<td class="${wide.includes(i) ? 'w' : ''}">${typeof v === 'string' && v.startsWith('<') ? v : esc(typeof v === 'number' ? nf(v) : (v ?? '—'))}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// A bento tile. `span` is its width on a 12-column grid, and it should say how
// much the tile matters: 12 for a table you read across, 8 for the headline
// comparison, 6 for a pair, 4 for a single measure. `true` is the old "wide".
function panel(title, sub, inner, span = 6) {
  const n = span === true ? 12 : (span === false ? 6 : span);
  return `<div class="panel s-${n}"><h3>${esc(title)}</h3>${sub ? `<div class="ph">${sub}</div>` : ''}${inner}</div>`;
}

// Platform markers. Colour identifies the SOURCE of a number — the one thing the
// old single KPI strip could not tell you — and is used for nothing else.
const SOURCES = {
  meta:   { name: 'Meta Ads',       cls: 'src-meta' },
  gads:   { name: 'Google Ads',     cls: 'src-gads' },
  ga4:    { name: 'Google Analytics 4', cls: 'src-ga4' },
  gsc:    { name: 'Search Console', cls: 'src-gsc' }
};
const srcTag = k => `<span class="src ${SOURCES[k].cls}">${SOURCES[k].name}</span>`;

// A headline figure: the money, and what the money bought.
function statTile(label, value, sub, span = 4) {
  return `<div class="panel stat s-${span}"><div class="stat-l">${esc(label)}</div>` +
    `<div class="stat-v">${esc(value)}</div>${sub ? `<div class="stat-s">${sub}</div>` : ''}</div>`;
}

// One platform's measures together, so every number carries its source.
function sourceTile(key, rows, note = '', span = 4) {
  const body = rows.filter(r => r).map(([l, v]) =>
    `<div class="m"><span class="m-l">${esc(l)}</span><span class="m-v">${esc(v)}</span></div>`).join('');
  return `<div class="panel source s-${span}">${srcTag(key)}<div class="mlist">${body}</div>${note ? `<div class="ph">${note}</div>` : ''}</div>`;
}

// One paid platform's OWN totals. The headline sums every connected platform, so
// it must never fill a single platform's tile: with Google Ads connected, the
// "Meta" tile showed a 4.91% CTR that was really Meta 1.90% blended with Search.
const paidRows = t => [
  ['Impressions', nf(t.impressions)],
  t.reach ? ['Unique reach', nf(t.reach)] : null,
  t.frequency ? ['Frequency', nf(t.frequency)] : null,
  t.link_clicks ? ['Link clicks', nf(t.link_clicks)] : ['Clicks', nf(t.clicks)],
  ['CTR', pf(t.link_clicks ? t.link_ctr : t.ctr)],
  ['CPC', nf(t.cpc)],
  ['CPM', nf(t.cpm)],
  ['Outcomes', nf(t.outcome)],
  ['Cost / outcome', nf(t.cpl)]
];

// Lay tiles into rows of 12 IN THE ORDER GIVEN. CSS dense packing filled gaps by
// pulling a later tile up — on a real account it put Meta's Entry → Exit beside
// GA4 channels, and split Search Console across two rows. A tile with no room
// for its partner is stretched to close its row instead, so related panels stay
// together and nothing leaves a hole. Optional panels coming and going (no
// fatigue, no targets) cannot scramble the order.
function packRows(tiles) {
  const out = []; let row = [], used = 0;
  const spanOf = h => Number((h.match(/\bs-(\d+)\b/) || [])[1] || 12);
  const close = () => {
    if (row.length && used < 12) {
      const last = row.length - 1, w = spanOf(row[last]) + (12 - used);
      row[last] = row[last].replace(/\bs-\d+\b/, `s-${w}`);
    }
    out.push(...row); row = []; used = 0;
  };
  for (const t of tiles) {
    const w = spanOf(t);
    if (used + w > 12) close();
    row.push(t); used += w;
    if (used === 12) close();
  }
  close();
  return out;
}

// What the numbers say: the ranked plan from metrics.actionPlan(). Each row is the
// amount at stake, what the numbers show, the evidence, and the fix — so the page
// explains itself in rupees and counts instead of leaving the reader to connect
// a tile here with a table row further down.
const inrFig = v => '₹' + Math.round(v).toLocaleString('en-IN');
function planTile(items) {
  if (!items || !items.length) return '';
  const rows = items.map(it => {
    const fig = it.stake != null ? inrFig(it.stake) : (it.impact ? nf(it.impact.value) : '—');
    const figLabel = it.stake != null ? 'at stake' : (it.impact ? 'uncounted' : '');
    const est = it.impact ? `<div class="pi-imp ${/^ESTIMATE/.test(it.impact.basis) ? 'is-est' : 'is-meas'}">
        <b>${/^ESTIMATE/.test(it.impact.basis) ? 'Estimate' : 'Measured'}</b> ${esc(it.impact.label)}</div>` : '';
    return `<li class="plan-item sev-${esc(it.severity)}">
      <div class="pi-rank">${it.rank}</div>
      <div class="pi-fig"><b>${esc(fig)}</b><span>${esc(it.area)}${figLabel ? ' · ' + figLabel : ''}</span></div>
      <div class="pi-body"><div class="pi-h">${esc(it.headline)}</div><div class="pi-e">${esc(it.evidence)}</div></div>
      <div class="pi-fix"><span class="pi-do">Do this</span>${esc(it.fix)}${est}</div>
    </li>`;
  }).join('');
  return `<div class="panel plan s-12">
    <h3>What the numbers say</h3>
    <div class="ph">Ranked by money at stake. Every figure is computed from the connected accounts; projections are labelled Estimate.</div>
    <ol class="plan-list">${rows}</ol>
  </div>`;
}

const VERDICT = {
  broken:     ['Broken',      'v-bad'],
  over:       ['Over-counted', 'v-bad'],
  lossy:      ['Leaky',       'v-warn'],
  unmeasured: ['Unmeasured',  'v-warn'],
  aligned:    ['Aligned',     'v-ok'],
  info:       ['Context',     'v-muted'],
  none:       ['No data',     'v-muted']
};

// Google vs Meta: the same visits and conversions, counted by each platform.
// The verdicts come from metrics.comparePlatforms() — computed once in code and
// quoted here, exactly as the agents and the export quote them.
function compareTile(pc) {
  if (!pc || !pc.available) {
    return `<div class="panel compare s-8 r-2"><h3>GA4 vs Meta</h3>` +
      `<div class="ph">${esc((pc && pc.reason) || 'Connect both Meta Ads and GA4 on the brief to compare them.')}</div></div>`;
  }
  const val = (r, v) => r.percent ? pf(v) : nf(v);
  const rows = pc.rows.map(r => {
    const [word, cls] = VERDICT[r.verdict] || VERDICT.none;
    return `<div class="cmp-row">
      <div class="cmp-m">${esc(r.measure)}</div>
      <div class="cmp-side"><span class="src-dot src-meta"></span><span class="cmp-l" title="${esc(r.meta_label)}">${esc(r.meta_label)}</span><b>${val(r, r.meta)}</b></div>
      <div class="cmp-side"><span class="src-dot src-ga4"></span><span class="cmp-l" title="${esc(r.google_label)}">${esc(r.google_label)}</span><b>${val(r, r.google)}</b></div>
      <div class="cmp-v"><span class="verdict ${cls}">${word}</span></div>
      <div class="cmp-note">${esc(r.note)}</div>
    </div>`;
  }).join('');
  const extra = (pc.google_only || []).length
    ? `<div class="ph cmp-foot">Google-only, invisible to Meta: ${pc.google_only.map(g => `${esc(g.channel)} ${nf(g.sessions)} sessions`).join(' · ')}.</div>` : '';
  return `<div class="panel compare s-8 r-2">
    <h3>GA4 vs Meta</h3>
    <div class="ph">The same visits and conversions, counted by Meta at the click and by Google Analytics on the site. The gap is the finding.</div>
    <div class="cmp-head"><span></span><span>${srcTag('meta')}</span><span>${srcTag('ga4')}</span><span></span></div>
    ${rows}${extra}
  </div>`;
}
// A dependency-free line chart: one or two series over dates, each on its own scale.
function lineChart(points, series) {
  if (!points || points.length < 2) return '<div class="ph">Not enough days to chart.</div>';
  const W = 640, H = 200, L = 14, R = 14, T = 20, B = 26;
  const x = i => L + (i / (points.length - 1)) * (W - L - R);
  const paths = series.map((s, si) => {
    const vals = points.map(p => Number(p[s.key]) || 0);
    const max = Math.max(...vals, 1);
    const y = v => T + (1 - v / max) * (H - T - B);
    const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const lbl = si === 0 ? `<text x="${L}" y="10">${esc(s.label)} max ${esc(nf(max))}</text>` : `<text x="${W - R}" y="10" text-anchor="end">${esc(s.label)} max ${esc(nf(max))}</text>`;
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2"/>${lbl}`;
  }).join('');
  const ticks = [0, Math.floor((points.length - 1) / 2), points.length - 1].map(i => `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(String(points[i].date).slice(5))}</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img"><line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#e2e6f0"/>${paths}${ticks}</svg>
    <div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
}
function barsHTML(rows, labelKey, valueKey, fmtV = nf, alt = false) {
  if (!rows || !rows.length) return '<div class="ph">No data.</div>';
  const max = Math.max(...rows.map(r => Number(r[valueKey]) || 0), 1);
  return `<div class="bars">${rows.map(r => `<div class="br"><span title="${esc(r[labelKey])}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r[labelKey])}</span><div class="bt ${alt ? 'alt' : ''}" style="width:${Math.max(2, (Number(r[valueKey]) || 0) / max * 100)}%"></div><span>${esc(fmtV(r[valueKey]))}</span></div>`).join('')}</div>`;
}
function funnelHTML(stages) {
  const vals = stages.filter(s => s.value != null);
  if (!vals.length) return '<div class="ph">Not measured.</div>';
  const max = Math.max(...vals.map(s => s.value), 1);
  return vals.map((s, i) => {
    const w = Math.max(1.5, Math.sqrt(s.value / max) * 100);   // sqrt so the lower stages stay visible
    const next = vals[i + 1];
    const rate = next && s.value ? Math.round(next.value / s.value * 10000) / 100 : null;
    const up = rate != null && rate > 100;
    return `<div class="funnel-row"><span>${esc(s.stage)}</span><div class="funnel-bar" style="width:${w}%"></div><b>${esc(nf(s.value))}</b></div>${next ? `<div class="funnel-rate" ${up ? 'style="color:var(--bad)"' : ''}>${up ? `↑ ${pf(rate)} — the next stage is LARGER than this one, so these two sources are not measuring the same audience` : `↓ ${pf(rate)}`}</div>` : ''}`;
  }).join('') + '<div class="ph" style="margin-top:6px">Bar widths are square-rooted so the lower stages stay visible; the numbers are exact.</div>';
}
const statusPill = s => { const cls = /BEAT|ON /.test(s) ? 'ok' : /NEAR/.test(s) ? 'mid' : /MISSED/.test(s) ? 'bad' : 'na'; return `<span class="status-pill ${cls}">${esc(s)}</span>`; };

function renderDashboard() {
  const d = DASH || {};
  const s = d.snapshot;
  $('#dash-empty').classList.toggle('hidden', !!s);
  $('#dash-body').classList.toggle('hidden', !s);
  $('#dash-count').textContent = s ? ' ●' : '';
  if (!s) {
    $('#dash-empty').innerHTML = `No measured snapshot yet for this brief. <br><br><button class="btn" id="dash-refresh">Measure now</button> <span class="dash-sub" id="dash-progress"></span><br><br><span class="dash-sub">Reads the ad accounts, GA4, Search Console, the competitor ad libraries and the lead file, then computes every KPI in code. Usually one to three minutes.</span>`;
    $('#dash-refresh')?.addEventListener('click', refreshData);
    return;
  }
  const h = s.headline || {};
  const w = s.window || {};
  const kpi = (l, v, sub = '') => `<div class="kpi"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`;
  const metaP = (s.paid || []).find(p => p.platform === 'facebook') || (s.paid || [])[0];
  const findings = [];
  const planned = (s.action_plan || []).length > 0;
  if (!planned && s.site && s.site.key_event_gap) findings.push(`⚠ Tracking: ${s.site.key_event_gap}`);
  for (const c of (s.funnel && s.funnel.consistency) || []) findings.push(`⚠ Data consistency: ${c}`);
  for (const p of s.paid || []) if (!planned && p.zero_outcome_campaigns.length) findings.push(`⚠ ${p.platform}: ${p.zero_outcome_campaigns.length} campaign(s) spent ${nf(p.zero_outcome_spend)} (${pf(p.zero_outcome_share)} of spend) with zero outcomes.`);
  for (const x of s.provenance || []) if (/auto-matched/i.test(x.detail || '')) findings.push(`⚠ ${x.source}: ${x.detail}`);
  if (s.site && s.site.utm && s.site.utm.paid_not_set_pct > 20) findings.push(`⚠ UTM hygiene: ${pf(s.site.utm.paid_not_set_pct)} of paid sessions arrive with no campaign name.`);

  const P = [];
  // Provenance is what makes the numbers trustworthy, not what they say — it
  // closes the dashboard rather than opening it.
  const provenance = panel('Data provenance', 'Where every source came from — direct Google access first, Windsor.ai as the fallback.',
    `<div class="tbl prov">${tableHTML([['Source', 'source'], ['Read via', 'via'], ['Detail', 'detail']], s.provenance, { wide: [2] })}</div>` +
    ((s.diagnostics || []).filter(x => !x.ok).length ? `<div class="ph" style="margin-top:8px"><b>Could not be read:</b> ${(s.diagnostics || []).filter(x => !x.ok).map(x => `${esc(x.source)} — ${esc(x.error || x.code || '')}`).join(' · ')}</div>` : ''), 12);
  if (s.funnel) {
    const m = s.funnel.stages.media, st = s.funnel.stages.site;
    // One media funnel per platform: rates never cross platforms, because Meta
    // reports reach and link clicks while Google Ads reports impressions and clicks.
    const mf = s.funnel.by_platform && s.funnel.by_platform.length
      ? s.funnel.by_platform
      : [{ name: 'Media', basis: 'reach → link clicks → outcomes', stages: s.funnel.media, ...m }];
    const fspan = mf.length > 1 ? 4 : 6;
    for (const x of mf) P.push(panel(`Funnel — ${x.name}`, `${esc(x.basis)} · TOFL→MOFL ${pf(x.TOFL_to_MOFL_pct)} · MOFL→BOFL ${pf(x.MOFL_to_BOFL_pct)}`, funnelHTML(x.stages), fspan));
    P.push(panel('Funnel — site view (GA4)', `TOFL→MOFL ${pf(st.TOFL_to_MOFL_pct)} · MOFL→BOFL ${pf(st.MOFL_to_BOFL_pct)}`,
      funnelHTML(s.funnel.site && s.funnel.site.length ? s.funnel.site : [{ stage: 'Sessions', value: st.TOFL }, { stage: 'Engaged sessions', value: st.MOFL }, { stage: 'Key events', value: st.BOFL }]) +
      (s.site && s.site.conversion_proxy ? `<div class="ph">Conversion proxy: <b>${nf(s.site.conversion_proxy.value)}</b> (${esc(s.site.conversion_proxy.basis)})</div>` : ''), fspan));
  }
  for (const p of s.paid || []) {
    P.push(panel(`${p.platform.toUpperCase()} — daily spend and outcomes`, `${w.from} → ${w.to}`, lineChart(p.daily, [{ key: 'spend', label: 'Spend', color: '#0EA5A0' }, { key: 'outcome', label: 'Outcomes', color: '#8b63f0' }]), 8));
    P.push(panel(`${p.platform.toUpperCase()} — spend by funnel stage and audience type`, 'Stage from objective + naming; audience type from campaign and ad-set names.',
      '<b style="font-size:12px">Funnel stage</b>' + barsHTML(p.stage_mix, 'key', 'spend_share', pf) + '<b style="font-size:12px">Audience type</b>' + barsHTML(p.targeting_mix, 'key', 'spend_share', pf, true), 4));
    P.push(panel(`${p.platform.toUpperCase()} — campaigns`, `What counts as an outcome: ${esc((p.total.outcome_types || []).map(o => `${o.type} (${o.campaigns})`).join('; ') || 'none recorded')}`,
      tableHTML([['Campaign', 'campaign'], ['Stage', 'stage'], ['Audience', 'audience'], ['Spend', 'spend'], ['Share %', 'spend_share'], ['Freq.', 'frequency'], p.total.link_clicks ? ['Link clicks', 'link_clicks'] : ['Clicks', 'clicks'], ['Outcomes', 'outcome'], ['CTR %', 'ctr'], ['CPC', 'cpc'], ['CPM', 'cpm'], ['Cost/outcome', 'cpl'], ['CVR %', 'cvr']], p.campaigns, { wide: [0] }), 12));
    if (p.entry_exit) {
      const e = p.entry_exit;
      P.push(panel(`${p.platform.toUpperCase()} — Entry → Exit`, `First ${e.window_days} days vs last ${e.window_days} days`,
        tableHTML([['Metric', 'm'], ['Entry', 'a'], ['Exit', 'b'], ['Change', 'c']], ['cpc', 'cpm', 'cpl', 'ctr', 'link_ctr', 'cvr'].map(k => ({ m: k.toUpperCase().replace('_', ' '), a: /ctr|cvr/.test(k) ? pf(e.entry[k]) : nf(e.entry[k]), b: /ctr|cvr/.test(k) ? pf(e.exit[k]) : nf(e.exit[k]), c: pf(e.change_pct[k]) })))));
    }
    if (p.fatigue.length) P.push(panel(`${p.platform.toUpperCase()} — creative fatigue`, 'Link CTR down ≥20% from the first week to the last.', tableHTML([['Campaign', 'campaign'], ['CTR wk1 %', 'ctr_first_week'], ['CTR last %', 'ctr_last_week'], ['Change %', 'ctr_change_pct']], p.fatigue, { wide: [0] })));
  }
  if (s.targets && s.targets.length) P.push(panel('Actual vs target', 'Targets read from the strategy document by Agent 2; compared in code.', tableHTML([['KPI', 'metric'], ['Target', 'target'], ['Actual', 'actual'], ['Gap %', r => pf(r.gap_pct)], ['Status', r => statusPill(r.status)], ['Where in document', 'source']], s.targets, { wide: [0, 5] }), 12));
  if (s.budget) {
    const b = s.budget;
    P.push(panel('Actual vs budgeted', b.planned ? `${pf(b.utilisation_pct)} utilised · pacing ${pf(b.pacing_pct)}` : esc(b.note || ''),
      b.planned ? barsHTML([{ k: 'Planned', v: b.planned }, { k: 'Expected by now', v: b.expected_by_now }, { k: 'Spent', v: b.spent }, { k: 'Projected (window)', v: b.projected_full_window }], 'k', 'v') : `<div class="ph">Spent ${nf(b.spent)}.</div>`, 6));
  }
  if (s.site) {
    const g = s.site;
    P.push(panel('GA4 — channels', `${nf(g.total.sessions)} sessions · engagement ${pf(g.total.engagement_rate)} · UTM: ${pf(g.utm.paid_not_set_pct)} of paid sessions untagged`, barsHTML(g.channels.slice(0, 10), 'channel', 'sessions')));
    P.push(panel('GA4 — conversion signals', g.key_event_gap ? '<span style="color:var(--bad)">Key events read zero — see tracking finding.</span>' : 'Events whose names indicate a conversion.', tableHTML([['Event', 'event'], ['Count', 'count']], g.conversion_signals.slice(0, 12))));
    P.push(panel('GA4 — landing pages', '', tableHTML([['Landing page', 'landing_page'], ['Sessions', 'sessions'], ['Engaged %', 'engagement_rate'], ['Key events', 'conversions'], ['CVR %', 'cvr']], g.landing_pages.slice(0, 20), { wide: [0] }), 12));
  }
  if (s.search) {
    const q = s.search;
    P.push(panel('Search Console', `${nf(q.total.clicks)} clicks · avg position ${nf(q.total.avg_position)} · brand share ${pf(q.brand_split.brand_share)}`,
      tableHTML([['Query', 'query'], ['Clicks', 'clicks'], ['Impr.', 'impressions'], ['CTR %', 'ctr'], ['Pos.', 'position']], q.top_queries.slice(0, 15), { wide: [0] })));
    P.push(panel('Search Console — striking distance', 'Positions 8–20 with ≥100 impressions: the cheapest organic wins.', tableHTML([['Query', 'query'], ['Impr.', 'impressions'], ['Clicks', 'clicks'], ['Pos.', 'position']], q.striking_distance, { wide: [0] })));
  }
  const comps = Object.entries(s.competitors || {});
  if (comps.length) P.push(panel('Competitor ad activity', 'From the Meta Ad Library and Google Ads Transparency Center. Libraries do not disclose spend; search figures are modelled estimates.',
    tableHTML([['Advertiser', 'n'], ['Meta ads', 'm'], ['Active', 'a'], ['Offer-led', 'o'], ['Formats', 'f'], ['Landing stage', 'ls'], ['Google ads', 'g'], ['Paid kw (DFS)', 'pk'], ['DR', 'dr']], comps.map(([n, c]) => ({
      n: n + (c.role === 'brand' ? ' (brand)' : ''), m: c.meta ? c.meta.ads : 'not read', a: c.meta ? c.meta.active : '—', o: c.meta ? `${c.meta.offerShare}%` : '—',
      f: c.meta ? c.meta.formats.slice(0, 3).map(x => `${x.key} ${x.count}`).join(', ') : '—', ls: c.meta ? c.meta.stages.map(x => `${x.key} ${x.count}`).join(', ') : '—',
      g: c.google ? c.google.ads : 'not read', pk: c.dfs ? c.dfs.paid.keywords : '—', dr: c.ahrefs ? c.ahrefs.dr : '—'
    })), { wide: [0] }), 12));
  const l = s.leads;
  if (l && l.ok) P.push(panel('Lead quality', `${nf(l.leads_in_window)} leads · ${pf(l.duplicate_pct)} duplicates · ${pf(l.no_valid_contact_pct)} no valid contact`,
    barsHTML(Object.entries(l.buckets || {}).map(([k, v]) => ({ k, v })), 'k', 'v') +
    tableHTML([['Source', 'key'], ['Leads', 'leads'], ['Qualified %', 'qualified_pct'], ['Converted %', 'converted_pct'], ['Junk %', 'junk_pct']], l.quality_by_source || [])));
  else P.push(panel('Lead quality', '', `<div class="ph">${l && !l.ok ? esc(l.error) : 'No lead file attached — upload a CRM or lead-form export on the brief to measure lead quality.'}</div>`));
  if (s.site && s.site.influencer) P.push(panel('Influencer traffic', `${nf(s.site.influencer.sessions)} tagged sessions · CVR ${pf(s.site.influencer.cvr)}`,
    (s.roster && s.roster.length ? tableHTML([['Name', 'name'], ['Platform', 'platform'], ['Sessions', 'tagged_sessions'], ['Key events', 'conversions'], ['Cost/session', 'cost_per_session'], ['Attributable', r => r.attributable ? 'yes' : 'no UTM match']], s.roster) : '') +
    tableHTML([['Source / medium / campaign', 'source_medium_campaign'], ['Sessions', 'sessions'], ['Engaged %', 'engagement_rate'], ['CVR %', 'cvr']], s.site.influencer.by.slice(0, 12), { wide: [0] })));

  // The top of the bento: the verdict, the money, then each source on its own.
  const q = s.search;
  const gads = (s.paid || []).find(p => p.platform === 'google_ads');
  const nPaid = (s.paid || []).length;
  const sources = [
    metaP ? sourceTile('meta', paidRows(metaP.total)) : sourceTile('meta', [], 'Not connected for this brief.'),
    gads ? sourceTile('gads', paidRows(gads.total)) : null,
    s.site ? sourceTile('ga4', [
      ['Sessions', nf(s.site.total.sessions)],
      ['Users', nf(s.site.total.users)],
      ['Engaged sessions', nf(s.site.total.engaged_sessions)],
      ['Engagement rate', pf(s.site.total.engagement_rate)],
      ['Key events', nf(s.site.total.conversions)],
      ['Site CVR', pf(s.site.total.site_cvr)]
    ], s.site.key_event_gap ? '<span class="warn-t">Key events read zero — see the tracking finding.</span>' : '')
      : sourceTile('ga4', [], 'Not connected for this brief.'),
    q && q.total ? sourceTile('gsc', [
      ['Clicks', nf(q.total.clicks)],
      ['Impressions', nf(q.total.impressions)],
      ['CTR', pf(q.total.ctr)],
      ['Avg position', nf(q.total.avg_position)]
    ]) : sourceTile('gsc', [], 'Not read — the connected Google login has no access to this site. Add it as a user in Search Console.')
  ].filter(Boolean);
  // Three sources share a row in thirds, four in quarters.
  const each = sources.length >= 4 ? 3 : 4;
  const both = nPaid > 1 ? `all ${nPaid} paid platforms combined` : 'all connected paid platforms';
  const top = [
    planTile(s.action_plan),
    compareTile(s.platform_compare),
    statTile('Spend', nf(h.spend), `${w.days} days · ${both}`),
    statTile('Cost per outcome', nf(h.cpl), `${nf(h.leads)} outcomes · ${both}`),
    ...sources.map(t => t.replace(/\bs-4\b/, `s-${each}`))
  ];

  $('#dash-body').innerHTML = `
    <div class="dash-head">
      <div><h2>${esc(DASH.snapshot.brand || '')} — measured performance</h2>
        <div class="dash-sub">${esc(w.from)} → ${esc(w.to)} (${w.days} days) · snapshot built ${esc(s.stored_at || s.built_at || '')} · every figure computed in code</div></div>
      <div class="dash-actions">
        <button class="btn ghost small" id="dash-refresh">Refresh data</button>
        ${['docx', 'pptx', 'xlsx', 'pdf'].map(f => `<button class="btn ghost small" data-dl="${f}">.${f}</button>`).join('')}
        <span class="dash-sub" id="dash-progress"></span>
      </div>
    </div>
    ${d.stale ? '<div class="stale">The brief has changed since this snapshot was built — refresh the data so the dashboard and the agents use the current inputs.</div>' : ''}
    ${findings.map(f => `<div class="finding">${esc(f)}</div>`).join('')}
    <div class="dgrid">${top.join('')}${packRows([...P, provenance]).join('')}</div>`;
  $('#dash-refresh')?.addEventListener('click', refreshData);
  $$('#dash-body [data-dl]').forEach(b => b.addEventListener('click', () => exportFormat(b.dataset.dl)));
}

// ---- views ------------------------------------------------------------------------------------------
// Three stops in one order: write the brief, run the chain, read what it
// measured. The last two need a saved brief, so they stay locked until there is
// one — and the rail says why rather than leaving a dead button.
function setNavReady(ready) {
  $$('#sidenav .snav').forEach(b => {
    if (b.dataset.tab === 'brief') return;
    b.disabled = !ready;
    b.setAttribute('aria-disabled', String(!ready));
  });
  $('#sn-hint')?.classList.toggle('hidden', !!ready);
}

let VIEW = 'brief';                                // the view the router settled on

function showTab(t, { silent = false } = {}) {
  const btn = $(`#sidenav .snav[data-tab="${t}"]`);
  if (btn && btn.disabled) return;                 // locked stage: ignore
  VIEW = t;
  $$('#sidenav .snav').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('#app').classList.toggle('hidden', t !== 'brief');
  $('#run').classList.toggle('hidden', t !== 'run');
  $('#dash').classList.toggle('hidden', t !== 'dash');
  window.scrollTo(0, 0);
  if (t === 'dash') { if (currentId) loadDashboard({ quiet: true }); else renderDashboard(); }
  if (!silent) writeHash(t);
}

// ---- hash routing -----------------------------------------------------------
// #/run/12 — the view, and the brief it belongs to. The id is in the URL because
// a link to "the chain" with no brief attached would land on a locked stage; with
// it, a bookmark reopens the same audit. Back and forward work for free.
let routing = false;                                // set while we drive the hash

function writeHash(view, { replace = false } = {}) {
  const want = `#/${view}${currentId ? `/${currentId}` : ''}`;
  if (location.hash === want) return;
  routing = true;
  // Corrections replace: landing on a dead link should not leave a Back step
  // that returns you straight to the same dead link.
  history[replace ? 'replaceState' : 'pushState'](null, '', want);
  routing = false;
}

function parseHash() {
  const m = /^#\/(brief|run|dash)(?:\/(\d+))?$/.exec(location.hash || '');
  return m ? { view: m[1], id: m[2] ? Number(m[2]) : null } : null;
}

async function applyHash() {
  if (routing) return;
  const r = parseHash();
  if (!r) { showTab('brief', { silent: true }); writeHash('brief', { replace: true }); return; }
  if (r.id && r.id !== currentId) await openProject(r.id, { quiet: true });
  // A brief-less deep link to a later stage has nothing to show: fall back
  // rather than presenting a locked, empty view.
  const view = (r.view !== 'brief' && !currentId) ? 'brief' : r.view;
  showTab(view, { silent: true });
  if (view !== r.view) writeHash(view, { replace: true });
}

// ---- wire up ------------------------------------------------------------------------------------------
$('#brief').addEventListener('submit', submit);
$('#reset-btn').addEventListener('click', () => {
  setTimeout(() => {
    setSkills([]); hideAutofill(); currentId = null; DASH = null;
    WSEL = {}; WSEL_TOUCHED = false; renderCompGrid([]); updateRangeLength(); renderLeadState(null);
    if (WINDSOR.configured) renderWindsor();
    $('#runner').classList.add('hidden'); $('#saved-card').classList.add('hidden');
    setNavReady(false); showTab('brief');
    $('#context-files').innerHTML = '';
    $('#submit-btn').textContent = 'Save brief & build';
    delete $('#brief').dataset.editing;
  }, 0);
});
$('#run-all').addEventListener('click', runAll);
$('#verify-btn')?.addEventListener('click', verifyAndClean);
$('#sharpen-btn')?.addEventListener('click', sharpenToBar);
$('#export-btn').addEventListener('click', doExport);
$$('#sidenav .snav').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
window.addEventListener('hashchange', applyHash);
window.addEventListener('popstate', applyHash);

const dz = $('#dropzone');
$('#context-input').addEventListener('change', e => { uploadContextFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); if (ev !== 'drop' && e.relatedTarget && dz.contains(e.relatedTarget)) return; dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) uploadContextFiles(e.dataTransfer.files); });

$('#lead-input').addEventListener('change', e => { uploadLead(e.target.files[0]); e.target.value = ''; });
$('#lead-remove').addEventListener('click', removeLead);
$('#windsor-detect').addEventListener('click', () => detectWindsor(true));
$('#f-brand').addEventListener('change', e => { tryAutofill(e.target.value); if (HEALTH.data && HEALTH.data.windsor) detectWindsor(false); });
$('#f-brand').addEventListener('blur', e => tryAutofill(e.target.value));
$('#f-url').addEventListener('change', () => { if (HEALTH.data && HEALTH.data.windsor) detectWindsor(false); if (METAACCTS.length) renderMeta(); });
$('#f-brand').addEventListener('input', () => { if (METAACCTS.length && !METASEL_TOUCHED) renderMeta(); });
$('#f-start').addEventListener('change', updateRangeLength);
$('#f-end').addEventListener('change', updateRangeLength);
$('#autofill-dismiss').addEventListener('click', () => {
  $('#brief').reset(); setSkills([]); hideAutofill(); renderCompGrid([]); updateRangeLength(); $('#f-brand').focus();
});
$('#autofill').addEventListener('click', e => {
  if (e.target.id === 'autofill-dismiss') return;
  if (autofillModel) { applyAutofill(autofillModel); toast(`Prefilled from “${autofillModel.brand}”`); }
});
$('#btn-settings').addEventListener('click', openSettings);
$('#brain-folder').webkitdirectory = true;
$('#brain-files').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#brain-folder').addEventListener('change', e => { uploadBrainFiles(e.target.files); e.target.value = ''; });
$('#s-google-test').addEventListener('click', async () => { await testSource('google', '#g-state', '#s-google-test'); fillConnCounts(true); afterSettingsChange(); });
$('#s-meta-test').addEventListener('click', async () => { await testSource('meta', '#m-state', '#s-meta-test'); fillConnCounts(true); afterSettingsChange(); });
$('#g-signin').addEventListener('click', () => signIn('google'));
$('#m-signin').addEventListener('click', () => signIn('meta'));
$('#g-copylink').addEventListener('click', () => copySignInLink('google'));
$('#m-copylink').addEventListener('click', () => copySignInLink('meta'));
$('#g-conns').addEventListener('click', connAction);
$('#m-conns').addEventListener('click', connAction);
$('#g-app-clear').addEventListener('click', async () => { if (!confirm('Remove the saved Google OAuth client? Every connected Google login is removed with it.')) return; await api('POST', '/api/settings', { google_oauth_app_clear: true }).catch(e => toast(e.message, true)); toast('Google OAuth client removed'); openSettings(); afterSettingsChange(); });
$('#m-app-clear').addEventListener('click', async () => { if (!confirm('Remove the saved Meta app? Every connected Facebook login is removed with it.')) return; await api('POST', '/api/settings', { meta_app_clear: true }).catch(e => toast(e.message, true)); toast('Meta app removed'); openSettings(); afterSettingsChange(); });
$('#s-m-system-clear').addEventListener('click', async () => { await api('POST', '/api/settings', { meta_system_token_clear: true }).catch(e => toast(e.message, true)); toast('System User token removed'); openSettings(); afterSettingsChange(); });
$$('[data-copy]').forEach(b => b.addEventListener('click', async () => {
  const t = $(b.dataset.copy).textContent;
  try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast(t); }
}));
$('#s-google-clear').addEventListener('click', async () => { await api('POST', '/api/settings', { google_sa_clear: true }).catch(e => toast(e.message, true)); toast('Service-account key removed'); openSettings(); afterSettingsChange(); });
$('#s-windsor-test').addEventListener('click', async () => { await testSource('windsor', '#s-windsor-note', '#s-windsor-test'); afterSettingsChange(); });
$('#s-apify-test').addEventListener('click', () => testSource('apify', '#s-apify-note', '#s-apify-test'));
$('#s-dfs-test').addEventListener('click', () => testSource('dataforseo', '#s-dfs-note', '#s-dfs-test'));
$('#s-ahrefs-test').addEventListener('click', () => testSource('ahrefs', '#s-ahrefs-note', '#s-ahrefs-test'));
$('#settings-close').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-save').addEventListener('click', () => saveSettings().catch(() => {}));
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });

// The first agent run builds the snapshot, and Agent 2 supplies the targets — so
// whenever the chain state refreshes, the dashboard does too.
const _refreshChain = refreshChain;
refreshChain = async (...a) => { const r = await _refreshChain(...a); loadDashboard({ quiet: true }); return r; };

boot();
