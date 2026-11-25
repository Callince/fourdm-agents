// The Brain — frontend.
const $  = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = async (path, opts) => {
  const r = await fetch(path, opts ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts) } : undefined);
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j;
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Minimal markdown for model output. Escapes first, then formats — the input is
// never trusted as HTML.
function md(s) {
  let h = esc(s);
  h = h.replace(/```[a-z]*\n?([\s\S]*?)```/g, (m, c) => `<pre class="md-pre">${c.trim()}</pre>`);
  h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  h = h.replace(/^\s{0,3}#{1,3}\s+(.+)$/gm, '<span class="md-h">$1</span>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return h;
}

const REGION_COLOR = { prefrontal: 'var(--r-prefrontal)', analytical: 'var(--r-analytical)', associative: 'var(--r-associative)', creative: 'var(--r-creative)' };

let state = { sessionId: null, memKind: 'all' };
window.state = state;

/* ---------- mobile drawer ---------- */
const setNav = open => {
  document.body.classList.toggle('nav-open', open);
  $('#navToggle')?.setAttribute('aria-expanded', String(open));
};
$('#navToggle')?.addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')));
$('#navScrim')?.addEventListener('click', () => setNav(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape') setNav(false); });

/* ---------- tabs ---------- */
$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x => x.classList.remove('active'));
  $$('.view').forEach(v => v.classList.remove('active'));
  t.classList.add('active');
  $(`#view-${t.dataset.view}`).classList.add('active');
  if (t.dataset.view === 'memory') loadMemory();
  if (t.dataset.view === 'identity') loadIdentity();
  if (t.dataset.view === 'prompts') { loadPrompts(); loadPmSkills(); }
  if (t.dataset.view === 'traits') loadTraits();
  if (t.dataset.view === 'knowledge') loadKnowledge();
  if (t.dataset.view === 'skills') loadSkills();   // Prompt Master refreshes on its own entry
  if (t.dataset.view === 'connectors') loadConnectors();
  if (t.dataset.view === 'settings') { renderCredits(); renderBrainRegions(); }
  flushBrief();        // commit any in-flight draft before the view changes
  setNav(false);
});

/* ---------- boot ---------- */
async function boot() {
  const h = await api('/api/health');

  $('#regionList').innerHTML = h.regions.map(r => `
    <div class="region">
      <div class="region-top">
        <span class="dot ${r.online ? '' : 'off'}" style="background:${REGION_COLOR[r.key] || 'var(--ink-3)'};box-shadow:0 0 7px ${REGION_COLOR[r.key] || 'var(--ink-4)'}"></span>
        <span class="region-name">${esc(r.name)}</span>
      </div>
      <div class="region-model">${esc(r.model)}</div>
      <div class="region-role">${esc(r.role)}</div>
    </div>`).join('');

  renderMemStat(h.memory);

  const on = (el, ok) => { el.className = `status ${ok ? 'on' : 'off'}`; el.textContent = ok ? '● connected' : '○ not configured'; };
  on($('#anthropicStatus'), h.anthropic);
  on($('#openrouterStatus'), h.openrouter);

  regionState = h.regions;
  const st = await api('/api/settings');
  $('#marketCountry').value = st.market_country;
  $('#marketLanguage').value = st.market_language;
  loadPinecone();
  loadScraper();

  await loadPrompts();
  await loadSessions();
  renderCredits();
  renderBrainRegions();

  // Fetch the live catalogue in the background — the picker works without it.
  if (h.openrouter && !allModels.length) {
    api('/api/models').then(r => {
      allModels = [...(r.anthropic || []), ...(r.openrouter || [])];
      loadPrompts();
      renderBrainRegions();
    }).catch(() => {});
  }
}

function renderMemStat(m) {
  $('#memStat').innerHTML =
    `<b>${m.semantic}</b> semantic · <b>${m.procedural}</b> procedural<br>` +
    `<b>${m.episodic}</b> episodic · <b>${m.pending}</b> to consolidate`;
}

/* ---------- sessions ---------- */
const RECENT_SESSIONS = 3;
let sessionsExpanded = false;

async function loadSessions() {
  const list = await api('/api/sessions');
  renderSessions(list);
}

// Only the few most recent are worth permanent space; the rest are history and
// live behind a toggle. The active session is always shown even when it has
// aged out of the top three, so the list never hides where you actually are.
function renderSessions(list) {
  const el = $('#sessionList');
  if (!list.length) {
    el.innerHTML = '<div class="sess" style="color:var(--ink-3);cursor:default">No sessions yet</div>';
    return;
  }

  const activeIdx = list.findIndex(s => s.id === state.sessionId);
  const shownCount = sessionsExpanded
    ? list.length
    : Math.max(RECENT_SESSIONS, activeIdx + 1);

  const shown = list.slice(0, shownCount);
  const hidden = list.length - shown.length;

  const row = s =>
    `<div class="sess ${s.id === state.sessionId ? 'active' : ''}" data-id="${s.id}">${esc(s.title)}</div>`;

  el.innerHTML = shown.map(row).join('') + (
    hidden > 0
      ? `<button class="sess-more" id="sessMore">▸ ${hidden} earlier</button>`
      : (sessionsExpanded && list.length > RECENT_SESSIONS
          ? `<button class="sess-more" id="sessMore">▾ Show fewer</button>`
          : '')
  );

  $$('.sess[data-id]').forEach(x => x.onclick = () => openSession(Number(x.dataset.id)));
  const more = $('#sessMore');
  if (more) more.onclick = () => { sessionsExpanded = !sessionsExpanded; renderSessions(list); };
}

async function openSession(id) {
  state.sessionId = id;
  const { turns } = await api(`/api/session?id=${id}`);
  $('#stream').innerHTML = '';
  for (const t of turns) {
    if (t.role === 'user') addUser(t.content);
    else addBrain(t.content, t.trace ? JSON.parse(t.trace) : null);
  }
  await loadSessions();
  $('#stream').scrollTop = $('#stream').scrollHeight;
}

$('#btnNew').onclick = async () => {
  state.sessionId = null;
  $('#stream').innerHTML = `<div class="empty"><div class="empty-mark">◉</div>
    <h2>Nothing on my mind yet</h2>
    <p>Ask something. I'll recall what I know, deliberate across regions, and commit to an answer.</p></div>`;
  await loadSessions();
};

/* ---------- rendering ---------- */
function addUser(text, files = []) {
  $('.empty')?.remove();
  const d = document.createElement('div');
  d.className = 'msg-user';
  d.textContent = text;
  if (files.length) {
    const tag = document.createElement('div');
    tag.className = 'msg-files';
    tag.textContent = `📎 ${files.join(', ')}`;
    d.append(tag);
  }
  $('#stream').append(d);
  $('#stream').scrollTop = $('#stream').scrollHeight;
}

function addBrain(answer, trace) {
  $('.empty')?.remove();
  const d = document.createElement('div');
  d.className = 'msg-brain';

  const sigs = (trace?.signals || []).filter(s => s.text || s.error);
  const rec = trace?.recalled || [];

  d.innerHTML = `
    <div class="brain-head">
      <div class="brain-mark">◉</div>
      <span class="mode-tag">${esc(trace?.label || 'response')}</span>
      ${trace?.ms ? `<span class="mode-tag">${(trace.ms / 1000).toFixed(1)}s</span>` : ''}
      ${trace?.degraded ? `<span class="mode-tag degraded">⚠ degraded</span>` : ''}
      ${trace?.matched?.length ? `<span class="mode-tag">◈ ${esc(trace.matched[0])}</span>` : ''}
      ${(trace?.toolCalls || []).length ? `<span class="mode-tag">⚡ ${trace.toolCalls.length} source${trace.toolCalls.length === 1 ? '' : 's'}</span>` : ''}
    </div>
    ${trace?.degraded ? `<div class="degraded-note">${esc(trace.degraded)}</div>` : ''}
    <div class="answer">${md(answer)}</div>
    ${confidenceHtml(trace?.confidence)}
    ${cognitionHtml(trace)}
    ${verifyHtml(trace)}
    ${trace?.turnId ? ratingHtml('t' + trace.turnId) : ''}
    ${(sigs.length || rec.length || (trace?.toolCalls || []).length) ? `
    <details class="trace">
      <summary>▸ Trace — ${trace?.memoryGated ? 'memory not used' : `${rec.length} memories`}${(trace?.toolCalls || []).length ? `, ${trace.toolCalls.length} live source${trace.toolCalls.length === 1 ? '' : 's'}` : ''}, ${sigs.length} region signal${sigs.length === 1 ? '' : 's'}</summary>
      <div class="trace-body">
        ${(trace?.toolCalls || []).length ? `<div class="recalled"><b>Live data fetched</b><ul>${
          trace.toolCalls.map(c => `<li>${esc(c.connector)} / <code>${esc(c.tool)}</code> — ${c.error ? `<span style="color:var(--bad)">${esc(String(c.error).slice(0, 90))}</span>` : `${(c.text || '').length} chars`}${c.why ? `<br><span style="opacity:.6">${esc(c.why)}</span>` : ''}</li>`).join('')
        }</ul></div>` : ''}
        ${trace?.knowledge ? `<div class="recalled"><b>Knowledge base${trace.knowledge.cached ? ' (reused from a recent run)' : ''}</b>${
          trace.knowledge.skipped
            ? `<br><span style="opacity:.7">Not built — ${esc(trace.knowledge.skipped)}</span>`
            : `<ul>${(trace.knowledge.angles || []).map(a => `<li>${esc(a)}</li>`).join('')}</ul>
               <span style="opacity:.6">${(trace.knowledge.sources || []).filter(s => !s.error).length} of ${(trace.knowledge.sources || []).length} sources returned data in ${((trace.knowledge.ms || 0) / 1000).toFixed(0)}s</span>`
        }</div>` : ''}
        ${(trace?.lessons || []).length ? `<div class="recalled"><b>Lessons applied from your past feedback</b><ul>${
          trace.lessons.map(l => `<li>[${esc(l.scope)}${l.subject ? ': ' + esc(l.subject) : ''}] ${esc(l.rule)}</li>`).join('')
        }</ul></div>` : ''}
        ${trace?.memoryGated ? `<div class="recalled"><b>Memory</b> — not consulted; the question named no brand or site I already know.</div>` : ''}
        ${rec.length ? `<div class="recalled"><b>Recalled from memory</b><ul>${
          rec.map(m => `<li>[${m.kind}] ${esc(m.content.slice(0, 190))}${m.content.length > 190 ? '…' : ''} <span style="opacity:.55">· ${m.score}</span></li>`).join('')
        }</ul></div>` : ''}
        ${sigs.map(s => `
          <div class="sig" style="border-left-color:${REGION_COLOR[s.region] || 'var(--line)'}">
            <div class="sig-head" style="color:${REGION_COLOR[s.region] || 'var(--ink-2)'}">
              ${esc(s.name || s.region)}
              <span class="sig-ms">${esc(s.model || '')} · ${s.ms ? (s.ms / 1000).toFixed(1) + 's' : ''}</span>
            </div>
            <div class="sig-text">${s.text ? esc(s.text) : `<span style="color:var(--bad)">failed: ${esc(s.error)}</span>`}</div>
          </div>`).join('')}
      </div>
    </details>` : ''}`;
  $('#stream').append(d);
  // Wired after the node is in the document, or the handlers have nothing to bind to.
  if (trace?.turnId) {
    wireRating('t' + trace.turnId, {
      turnId: trace.turnId, mode: trace.mode,
      entities: trace.matched || [], skills: trace.skills || []
    });
  }
  $('#stream').scrollTop = $('#stream').scrollHeight;
}

/* ---------- thinking ---------- */
async function poll(jobId, onTick) {
  for (;;) {
    const j = await api(`/api/job?id=${jobId}`);
    onTick?.(j);
    if (j.done) {
      if (j.error) throw new Error(j.error);
      return j.result;
    }
    await new Promise(r => setTimeout(r, 700));
  }
}

async function think() {
  const prompt = $('#prompt').value.trim();
  if (!prompt) return;

  $('#btnThink').disabled = true;
  $('#prompt').value = '';
  addUser(prompt, thinkAttach.names());
  $('#progress').hidden = false;

  try {
    const attachments = thinkAttach.ids();
    const { jobId, sessionId } = await api('/api/think',
      { prompt, mode: $('#modeSel').value, sessionId: state.sessionId, attachments });
    state.sessionId = sessionId;
    // A deliberate run can take minutes. Without a running clock a working
    // system is indistinguishable from a hung one, and the instinct is to reload.
    const t0 = Date.now();
    const tick = setInterval(() => {
      const el = $('#progressElapsed');
      if (el) el.textContent = `${Math.round((Date.now() - t0) / 1000)}s`;
    }, 1000);

    let result;
    try {
      result = await poll(jobId, j => {
        $('.bar i').style.width = j.progress + '%';
        $('#progressMsg').textContent = j.message;
      });
    } finally { clearInterval(tick); }

    addBrain(result.answer, result.trace);
    thinkAttach.clear();
    await loadSessions();
    renderMemStat(await api('/api/memory/stats'));
  } catch (e) {
    addBrain(`I couldn't complete that thought.\n\n${e.message}`, null);
  } finally {
    $('#btnThink').disabled = false;
    $('#progress').hidden = true;
    $('.bar i').style.width = '0%';
  }
}

$('#btnThink').onclick = think;
// Enter sends; Shift+Enter (and the modifier combinations people have muscle
// memory for) insert a newline instead.
$('#prompt').onkeydown = e => {
  if (e.key !== 'Enter') return;
  if (e.shiftKey || e.altKey) return;          // deliberate newline
  e.preventDefault();
  think();
};

/* ---------- consolidation ---------- */
$('#btnSleep').onclick = async () => {
  const b = $('#btnSleep');
  b.disabled = true; b.textContent = 'Consolidating…';
  try {
    const { jobId } = await api('/api/memory/consolidate', {});
    const r = await poll(jobId);
    b.textContent = r.note || r.error || 'Done';
    renderMemStat(await api('/api/memory/stats'));
    if ($('#view-memory').classList.contains('active')) loadMemory();
  } catch (e) {
    b.textContent = e.message.slice(0, 40);
  }
  setTimeout(() => { b.disabled = false; b.textContent = 'Consolidate memory'; }, 3500);
};

$('#btnPrune').onclick = async () => {
  const r = await api('/api/memory/prune', {});
  alert(`Decay applied. ${r.forgotten} fully-faded episode${r.forgotten === 1 ? '' : 's'} forgotten, ${r.remaining} memories remain.`);
  loadMemory();
  renderMemStat(await api('/api/memory/stats'));
};

/* ---------- memory view ---------- */
$$('#memFilters .chip').forEach(c => c.onclick = () => {
  $$('#memFilters .chip').forEach(x => x.classList.remove('active'));
  c.classList.add('active');
  state.memKind = c.dataset.kind;
  loadMemory();
});

let searchTimer;
$('#memSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadMemory, 280); };

async function loadMemory() {
  const q = $('#memSearch').value.trim();
  const rows = await api(q ? `/api/memory?q=${encodeURIComponent(q)}` : `/api/memory?kind=${state.memKind}`);
  $('#memList').innerHTML = rows.map(m => `
    <div class="mem">
      <div class="mem-main">
        <span class="mem-kind k-${m.kind}">${m.kind}</span>
        <div class="mem-content">${esc(m.content)}</div>
        <div class="mem-meta">
          <span>strength ${(m.strength_now ?? m.strength).toFixed(2)}
            <span class="strength"><i style="width:${Math.min(100, (m.strength_now ?? m.strength) * 66)}%"></i></span></span>
          <span>recalled ${m.access_count}×</span>
          <span>importance ${Number(m.importance).toFixed(2)}</span>
          <span>${esc((m.created_at || '').slice(0, 10))}</span>
          ${m.origin === 'consolidation' ? '<span>via consolidation</span>' : ''}
          ${q ? `<span>match ${m.score}</span>` : ''}
        </div>
      </div>
      <button class="mem-del" data-id="${m.id}" title="Forget">×</button>
    </div>`).join('') || '<div class="empty" style="margin:40px auto"><p>No memories here yet.</p></div>';

  $$('.mem-del').forEach(b => b.onclick = async () => {
    await api('/api/memory/delete', { id: Number(b.dataset.id) });
    loadMemory();
  });

  renderMemStat(await api('/api/memory/stats'));
}

$('#btnAddMem').onclick = async () => {
  const content = $('#newMemContent').value.trim();
  if (!content) return;
  await api('/api/memory', { kind: $('#newMemKind').value, content, importance: 0.8 });
  $('#newMemContent').value = '';
  loadMemory();
  renderMemStat(await api('/api/memory/stats'));
};

/* ---------- identity ---------- */
async function loadIdentity() {
  const rows = await api('/api/identity');
  $('#idList').innerHTML = rows.map(i => `
    <div class="mem">
      <div class="mem-main">
        <span class="mem-kind k-procedural">${esc(i.label)}</span>
        <div class="mem-content">${esc(i.content)}</div>
      </div>
      <button class="mem-del" data-id="${i.id}" title="Remove">×</button>
    </div>`).join('') || '<div class="empty" style="margin:40px auto"><p>No standing directives yet. These are injected into every single thought.</p></div>';

  $$('#idList .mem-del').forEach(b => b.onclick = async () => {
    await api('/api/identity/delete', { id: Number(b.dataset.id) });
    loadIdentity();
  });
}

$('#btnAddId').onclick = async () => {
  const content = $('#newIdContent').value.trim();
  if (!content) return;
  await api('/api/identity', { label: $('#newIdLabel').value.trim() || 'directive', content });
  $('#newIdContent').value = ''; $('#newIdLabel').value = '';
  loadIdentity();
};

/* ---------- prompt master ---------- */
let allModels = [];
let promptData = null;

async function loadPrompts() {
  promptData = await api('/api/prompts');

  // The master brief — filled once, persisted, reused.
  // Only hydrate from the server when there is no unsaved local edit. loadPrompts
  // also fires on tab switch and when the model catalogue finishes loading in the
  // background — without this guard either can wipe what you are mid-way through
  // typing.
  if (!briefDirty) {
    $('#briefPersona').value = promptData.brief.persona;
    $('#briefDirective').value = promptData.brief.directive;
    $('#briefTask').value = promptData.brief.task;
  }

  $('#pmOperator').value = promptData.operator;
  $('#pmOperatorFlag').textContent = promptData.operatorIsDefault ? 'using built-in default' : 'customised';
  $('#pmOperatorFlag').className = `pm-flag ${promptData.operatorIsDefault ? '' : 'custom'}`;

  $('#pmRegions').innerHTML = promptData.regions.map(r => {
    const presetIds = (r.presets || []).map(p => p.id);
    const isCustom = !presetIds.includes(r.model);
    return `
    <div class="card pm-region" data-region="${r.key}">
      <div class="rc-head">
        <span class="dot ${r.online ? '' : 'off'}" style="background:${REGION_COLOR[r.key] || 'var(--ink-3)'};box-shadow:0 0 7px ${REGION_COLOR[r.key] || 'var(--ink-4)'}"></span>
        <h3>${esc(r.name)}</h3>
        <span class="rc-transport">${r.transport === 'anthropic' ? 'Anthropic direct' : 'OpenRouter'}</span>
      </div>
      <p class="muted">${esc(r.role)}</p>

      <label class="pm-label">Model</label>
      <select class="sel rc-preset">
        ${(r.presets || []).map(p => `<option value="${esc(p.id)}" ${p.id === r.model ? 'selected' : ''}>${esc(p.id)} — ${esc(p.note)}</option>`).join('')}
        <option value="__custom__" ${isCustom ? 'selected' : ''}>Custom — pick from all ${allModels.length || '…'} models</option>
      </select>
      <input class="sel rc-custom" list="modelList" placeholder="vendor/model" value="${isCustom ? esc(r.model) : ''}" ${isCustom ? '' : 'hidden'}>

      <label class="pm-label">Persona <span class="pm-hint">— who this region is</span>
        <span class="pm-flag ${r.personaIsDefault ? '' : 'custom'}">${r.personaIsDefault ? 'default' : 'customised'}</span></label>
      <textarea class="pm-text pm-persona" rows="4" placeholder="Leave empty to use the built-in default">${esc(r.persona)}</textarea>

      <label class="pm-label">Directive <span class="pm-hint">— what it must do</span>
        <span class="pm-flag ${r.directiveIsDefault ? '' : 'custom'}">${r.directiveIsDefault ? 'default' : 'customised'}</span></label>
      <textarea class="pm-text pm-directive" rows="4" placeholder="Leave empty to use the built-in default">${esc(r.directive)}</textarea>

      <div class="rc-actions">
        <button class="btn btn-sm rc-test">Test region</button>
        <button class="btn btn-sm btn-ghost pm-reset">Reset prompts</button>
        <button class="btn btn-sm btn-ghost pm-preview">View full prompt</button>
        <span class="rc-status"></span>
      </div>
      <pre class="pm-resolved" hidden>${esc(r.resolved)}</pre>
    </div>`;
  }).join('') + `<datalist id="modelList">${allModels.map(m => `<option value="${esc(m)}">`).join('')}</datalist>`;

  wirePromptCards();
}

function wirePromptCards() {
  $$('.pm-region').forEach(card => {
    const region = card.dataset.region;
    const preset = card.querySelector('.rc-preset');
    const custom = card.querySelector('.rc-custom');
    const status = card.querySelector('.rc-status');
    const def = promptData.regions.find(r => r.key === region).defaults;

    preset.onchange = () => {
      const c = preset.value === '__custom__';
      custom.hidden = !c;
      if (c) custom.focus();
    };

    card.querySelector('.pm-reset').onclick = () => {
      card.querySelector('.pm-persona').value = def.persona;
      card.querySelector('.pm-directive').value = def.directive;
      status.textContent = 'Defaults restored — press Save all'; status.className = 'rc-status';
    };

    card.querySelector('.pm-preview').onclick = () => {
      const pre = card.querySelector('.pm-resolved');
      pre.hidden = !pre.hidden;
    };

    card.querySelector('.rc-test').onclick = async () => {
      status.textContent = 'Firing…'; status.className = 'rc-status';
      try {
        const { jobId } = await api('/api/region/test', { region });
        const r = await poll(jobId);
        status.textContent = r.ok ? `OK — ${r.model} · ${(r.ms / 1000).toFixed(1)}s` : `FAILED — ${r.error}`;
        status.className = `rc-status ${r.ok ? 'ok' : 'bad'}`;
      } catch (e) { status.textContent = e.message; status.className = 'rc-status bad'; }
    };
  });
}

$('#pmOperatorReset').onclick = () => {
  $('#pmOperator').value = promptData.defaults.operator;
};

/* ---- brief draft persistence ------------------------------------------------
   What you type in Prompt Master is a working draft, not a form submission. It
   is written back on a short debounce so switching tabs, reloading, or closing
   the window never loses it — the text stays until you execute it or clear it
   yourself.                                                                   */
let briefDirty = false;
let briefTimer = null;

function markBriefSaved(text = 'Draft saved') {
  const el = $('#briefStatus');
  if (!el) return;
  el.textContent = text;
  el.className = 'brief-status saved';
}

async function flushBrief() {
  clearTimeout(briefTimer);
  if (!briefDirty) return;
  briefDirty = false;
  try {
    await api('/api/prompts', { brief: currentBrief() });
    markBriefSaved();
  } catch { briefDirty = true; }   // keep it dirty so the next attempt retries
}

function queueBriefSave() {
  briefDirty = true;
  const el = $('#briefStatus');
  if (el) { el.textContent = 'Unsaved…'; el.className = 'brief-status dirty'; }
  clearTimeout(briefTimer);
  briefTimer = setTimeout(flushBrief, 700);
}

['#briefPersona', '#briefDirective', '#briefTask'].forEach(sel => {
  $(sel)?.addEventListener('input', queueBriefSave);
});

// Last-resort save when the tab is closed or hidden — sendBeacon survives unload
// where a normal fetch would be cancelled.
const beaconBrief = () => {
  if (!briefDirty) return;
  try {
    navigator.sendBeacon('/api/prompts',
      new Blob([JSON.stringify({ brief: currentBrief() })], { type: 'application/json' }));
    briefDirty = false;
  } catch { /* nothing more we can do at unload */ }
};
window.addEventListener('pagehide', beaconBrief);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushBrief(); });

const currentBrief = () => ({
  persona: $('#briefPersona').value.trim(),
  directive: $('#briefDirective').value.trim(),
  task: $('#briefTask').value.trim()
});

async function savePrompts(btn, label, includeAdvanced) {
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const body = { brief: currentBrief() };
    if (includeAdvanced) {
      body.operator = $('#pmOperator').value.trim();
      body.regions = {};
      $$('.pm-region').forEach(card => {
        const preset = card.querySelector('.rc-preset');
        const custom = card.querySelector('.rc-custom');
        body.regions[card.dataset.region] = {
          model: preset.value === '__custom__' ? custom.value.trim() : preset.value,
          persona: card.querySelector('.pm-persona').value.trim(),
          directive: card.querySelector('.pm-directive').value.trim()
        };
      });
    }
    await api('/api/prompts', body);
    btn.textContent = 'Saved';
    if (includeAdvanced) { await loadPrompts(); await boot(); }
  } catch (e) {
    btn.textContent = e.message.slice(0, 40);
  }
  setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 1800);
}

$('#btnSavePrompts').onclick = () => savePrompts($('#btnSavePrompts'), 'Save brief', false);

// The only thing that empties the brief besides the user editing it by hand.
$('#btnClearBrief').onclick = async () => {
  const filled = ['#briefPersona', '#briefDirective', '#briefTask'].some(s => $(s).value.trim());
  if (filled && !confirm('Clear the persona, directive and task? This cannot be undone.')) return;
  ['#briefPersona', '#briefDirective', '#briefTask'].forEach(s => $(s).value = '');
  briefDirty = true;
  await flushBrief();
  markBriefSaved('Cleared');
};
$('#btnSaveAdvanced').onclick = () => savePrompts($('#btnSaveAdvanced'), 'Save advanced settings', true);

/* ---------- execute ---------- */
$('#btnExecute').onclick = async () => {
  const brief = currentBrief();
  if (!brief.task) {
    $('#briefTask').focus();
    $('#execOutput').innerHTML = `<div class="exec-error">Nothing to execute — fill in <strong>What you must do</strong> first.</div>`;
    return;
  }

  briefDirty = false;
  clearTimeout(briefTimer);
  markBriefSaved('Executing…');

  const btn = $('#btnExecute');
  btn.disabled = true; btn.textContent = 'Working…';
  $('#execProgress').hidden = false;
  $('#execOutput').innerHTML = '';

  try {
    const { jobId } = await api('/api/execute', { ...brief, attachments: pmAttach.ids(), sessionId: null });
    const result = await poll(jobId, j => {
      $('#execProgress .bar i').style.width = j.progress + '%';
      $('#execProgressMsg').textContent = j.message;
    });
    renderExecOutput(result);
    pmAttach.clear();
    await loadSessions();
    renderMemStat(await api('/api/memory/stats'));
  } catch (e) {
    $('#execOutput').innerHTML = `<div class="exec-error">Execution failed: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false; btn.textContent = '▶ Execute';
    $('#execProgress').hidden = true;
    $('#execProgress .bar i').style.width = '0%';
  }
};

function renderExecOutput({ answer, trace }) {
  const sigs = (trace?.signals || []).filter(s => s.text || s.error);
  const rec = trace?.recalled || [];
  $('#execOutput').innerHTML = `
    <div class="card exec-card">
      <div class="exec-head">
        <h3>The work</h3>
        <span class="mode-tag">${(trace.ms / 1000).toFixed(0)}s</span>
        <span class="mode-tag">${rec.length} memories used</span>
        <button class="btn btn-sm btn-ghost" id="btnCopyWork">Copy</button>
      </div>

      <div class="cv-bar">
        <span class="cv-label">Export as</span>
        <div class="cv-formats" id="cvFormats">
          <button class="cv-fmt active" data-fmt="docx">.docx</button>
          <button class="cv-fmt" data-fmt="pdf">.pdf</button>
          <button class="cv-fmt" data-fmt="pptx">.pptx</button>
          <button class="cv-fmt" data-fmt="xlsx">.xlsx</button>
        </div>
        <span class="cv-label">Brand</span>
        <select class="cv-brand" id="cvBrand"><option value="">Unbranded</option></select>
        <button class="btn btn-sm btn-primary" id="btnConvert">Convert</button>
        <span class="rc-status" id="cvStatus"></span>
        <div class="progress cv-progress" id="cvProgress" hidden><div class="bar"><i></i></div><span id="cvProgressMsg"></span></div>
      </div>
      <div class="answer exec-answer">${md(answer)}</div>
      ${confidenceHtml(trace.confidence)}
      ${cognitionHtml(trace)}
      ${verifyHtml(trace)}
      ${ratingHtml('exec')}
      <details class="trace">
        <summary>▸ How this was produced — ${sigs.length} stages${(trace.toolCalls||[]).length ? `, ${trace.toolCalls.length} tool calls` : ''}</summary>
        <div class="trace-body">
          ${(trace.toolCalls || []).length ? `<div class="recalled"><b>Data fetched from connectors</b><ul>${
            trace.toolCalls.map(c => `<li>${esc(c.connector)} / <code>${esc(c.tool)}</code> — ${c.error ? `<span style="color:var(--bad)">${esc(c.error)}</span>` : `${(c.text||'').length} chars in ${(c.ms/1000).toFixed(1)}s`}${c.why ? ` <span style="opacity:.6">· ${esc(c.why)}</span>` : ''}</li>`).join('')
          }</ul></div>` : ''}
          ${(trace.lessons || []).length ? `<div class="recalled"><b>Lessons applied from your past feedback</b><ul>${
            trace.lessons.map(l => `<li>[${esc(l.scope)}${l.subject ? ': ' + esc(l.subject) : ''}] ${esc(l.rule)}</li>`).join('')
          }</ul></div>` : ''}
          ${rec.length ? `<div class="recalled"><b>Recalled from memory</b><ul>${
            rec.map(m => `<li>[${m.kind}] ${esc(m.content.slice(0, 190))}${m.content.length > 190 ? '…' : ''}</li>`).join('')
          }</ul></div>` : ''}
          ${sigs.map(s => `
            <div class="sig" style="border-left-color:${REGION_COLOR[s.region] || 'var(--line)'}">
              <div class="sig-head" style="color:${REGION_COLOR[s.region] || 'var(--ink-2)'}">
                ${esc(s.name || s.region)}
                <span class="sig-ms">${esc(s.model || '')} · ${s.ms ? (s.ms / 1000).toFixed(1) + 's' : ''}</span>
              </div>
              <div class="sig-text">${s.text ? esc(s.text) : `<span style="color:var(--bad)">failed: ${esc(s.error)}</span>`}</div>
            </div>`).join('')}
        </div>
      </details>
    </div>`;

  wireRating('exec', {
    turnId: trace.turnId, mode: 'execute',
    entities: trace.entities || [], skills: trace.skills || []
  });

  $('#btnCopyWork').onclick = () => {
    navigator.clipboard.writeText(answer);
    $('#btnCopyWork').textContent = 'Copied';
    setTimeout(() => $('#btnCopyWork').textContent = 'Copy', 1500);
  };

  // Brand kits are loaded lazily — the list is short and changes rarely, and a
  // failed load should leave the Unbranded default working rather than break Convert.
  api('/api/brand/kits').then(({ kits }) => {
    const sel = $('#cvBrand');
    if (!sel) return;
    for (const k of kits) {
      const o = document.createElement('option');
      o.value = k.id; o.textContent = k.name;
      sel.appendChild(o);
    }
  }).catch(() => {});

  let chosenFormat = 'docx';
  $$('.cv-fmt').forEach(b => b.onclick = () => {
    $$('.cv-fmt').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    chosenFormat = b.dataset.fmt;
  });

  $('#btnConvert').onclick = async () => {
    const btn = $('#btnConvert');
    const st = $('#cvStatus');
    btn.disabled = true; btn.textContent = 'Converting…';
    $('#cvProgress').hidden = false;
    st.textContent = ''; st.className = 'rc-status';
    try {
      const brandKitId = $('#cvBrand')?.value || null;
      const { jobId } = await api('/api/convert', { content: answer, format: chosenFormat, brandKitId });
      const r = await poll(jobId, j => {
        $('#cvProgress .bar i').style.width = j.progress + '%';
        $('#cvProgressMsg').textContent = j.message;
      });
      // Trigger the download without navigating away from the app.
      const a = document.createElement('a');
      a.href = `/api/download?id=${encodeURIComponent(r.downloadId)}`;
      a.download = r.filename;
      document.body.appendChild(a); a.click(); a.remove();

      st.innerHTML = `Downloaded <code>${esc(r.filename)}</code> — ${(r.bytes / 1024).toFixed(0)} KB, ${esc(r.structure)}${r.brandKit ? `, ${esc(r.brandKit)} branding` : ''}`;
      st.className = 'rc-status ok';
    } catch (e) {
      st.textContent = e.message;
      st.className = 'rc-status bad';
    } finally {
      btn.disabled = false; btn.textContent = 'Convert';
      $('#cvProgress').hidden = true;
      $('#cvProgress .bar i').style.width = '0%';
    }
  };
}


/* ---------- attachments ---------- */
// Files attached to the next run. They are read and understood on upload, so by
// the time Think or Execute runs the content is already in hand. The same widget
// serves both places, so it is built as a factory rather than hardcoded to one.
function makeAttacher({ strip, btn, input, dropZone, pasteEl }) {
  const state = { pending: [] };

  function render() {
    const el = $(strip);
    if (!el) return;
    if (!state.pending.length) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = state.pending.map(a => `
      <span class="chip ${a.state}" data-att="${a.key}">
        <span class="chip-name">${esc(a.name)}</span>
        <span class="chip-meta">${
          a.state === 'reading' ? 'reading…'
          : a.state === 'failed' ? esc(a.error || 'failed')
          : a.researched ? `${a.kind} · ${(a.chars / 1000).toFixed(1)}k · researched`
          : a.readable ? `${a.kind} · ${(a.chars / 1000).toFixed(1)}k chars`
          : 'unreadable'}</span>
        <button class="chip-x" data-drop="${a.key}" title="Remove">×</button>
      </span>`).join('');

    el.querySelectorAll('[data-drop]').forEach(x => x.onclick = () => {
      const key = x.dataset.drop;
      const a = state.pending.find(y => y.key === key);
      if (a?.id) api('/api/attachment/delete', { id: a.id }).catch(() => {});
      state.pending = state.pending.filter(y => y.key !== key);
      render();
    });
    el.querySelectorAll('.chip').forEach(c => {
      const a = state.pending.find(y => y.key === c.dataset.att);
      if (a?.note) c.title = a.note;
    });
  }

  async function upload(file) {
    const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
    state.pending.push({ key, name: file.name, state: 'reading' });
    render();
    const entry = () => state.pending.find(x => x.key === key);
    try {
      const res = await fetch(`/api/attach?sessionId=${window.state?.sessionId || ''}`, {
        method: 'POST',
        headers: { 'X-Filename': encodeURIComponent(file.name),
                   'Content-Type': file.type || 'application/octet-stream' },
        body: file
      });
      const { jobId, error } = await res.json();
      if (error) throw new Error(error);
      const r = await poll(jobId, () => {});
      const e = entry();
      if (!e) return;
      Object.assign(e, { state: r.readable ? 'ready' : 'unreadable', ...r });
    } catch (err) {
      const e = entry();
      if (e) Object.assign(e, { state: 'failed', error: err.message });
    }
    render();
  }

  const b = $(btn), inp = $(input);
  if (b && inp) {
    b.onclick = () => inp.click();
    inp.onchange = e => { for (const f of e.target.files) upload(f); e.target.value = ''; };
  }
  const dz = dropZone && $(dropZone);
  if (dz) {
    ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => {
      e.preventDefault(); dz.classList.add('drop-target');
    }));
    ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => {
      e.preventDefault(); dz.classList.remove('drop-target');
    }));
    dz.addEventListener('drop', e => { for (const f of e.dataTransfer?.files || []) upload(f); });
  }
  const pe = pasteEl && $(pasteEl);
  if (pe) pe.addEventListener('paste', e => {
    for (const item of e.clipboardData?.items || []) {
      if (item.kind === 'file') { const f = item.getAsFile(); if (f) upload(f); }
    }
  });

  return {
    upload,
    ids: () => state.pending.filter(a => a.id).map(a => a.id),
    names: () => state.pending.filter(a => a.id).map(a => a.name),
    clear: () => { state.pending = []; render(); }
  };
}

// window.state is set below; the attachers read it lazily so session id is live.
const thinkAttach = makeAttacher({
  strip: '#attachStrip', btn: '#btnAttach', input: '#fileInput',
  dropZone: '#stream', pasteEl: '#prompt'
});
const pmAttach = makeAttacher({
  strip: '#pmAttachStrip', btn: '#pmBtnAttach', input: '#pmFileInput',
  dropZone: '#briefTask', pasteEl: '#briefTask'
});


/* ---------- knowledge base ---------- */
// The research pass. Its model is picked from the full catalogue, separately
// from the four regions, because the job is different in kind: it has to follow
// tool schemas exactly and read a lot, not exercise judgement.
let kbState = null;

async function loadKnowledge() {
  const d = await api('/api/knowledge');
  kbState = d;

  $('#kbEnabled').checked = d.enabled;
  $('#kbBudget').value = d.budget;
  $('#kbBudgetVal').textContent = `${d.budget} angle${d.budget === 1 ? '' : 's'}`;
  $('#kbStat').textContent = d.briefs
    ? `${d.briefs} briefing${d.briefs === 1 ? '' : 's'} built · ${(d.avgMs / 1000).toFixed(0)}s average`
    : 'No briefings yet';

  // The catalogue is large, so it is loaded once and reused.
  const sel = $('#kbModel');
  if (!sel.options.length) {
    try {
      const m = await api('/api/models');
      const all = [...(m.anthropic || []), ...(m.openrouter || [])];
      sel.innerHTML = all.map(id => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
    } catch { sel.innerHTML = `<option value="${esc(d.model)}">${esc(d.model)}</option>`; }
  }
  sel.value = d.model;
  if (sel.value !== d.model) {          // a model no longer in the catalogue
    sel.insertAdjacentHTML('afterbegin', `<option value="${esc(d.model)}">${esc(d.model)} (not in catalogue)</option>`);
    sel.value = d.model;
  }

  renderBriefs(d.recent || []);
}

function renderBriefs(list) {
  const el = $('#kbList');
  if (!list.length) {
    el.innerHTML = `<div class="card empty">No briefings yet. Ask something in Think, or research a subject above.</div>`;
    return;
  }
  el.innerHTML = list.map(b => {
    const ok = (b.sources || []).filter(s => !s.error).length;
    const bad = (b.sources || []).length - ok;
    return `<div class="card kb-item">
      <div class="kb-head">
        <span class="kb-q">${esc(b.query)}</span>
        <span class="kb-meta">${(b.ms / 1000).toFixed(0)}s · ${ok} source${ok === 1 ? '' : 's'}${bad ? ` · <span class="kb-fail">${bad} failed</span>` : ''}</span>
      </div>
      <div class="kb-angles">${(b.angles || []).map(a => `<span class="kb-angle">${esc(a)}</span>`).join('')}</div>
      <div class="kb-foot">
        <span class="kb-model">${esc(b.model || '')}</span>
        <button class="btn btn-sm btn-ghost" data-brief="${b.id}">Read briefing</button>
      </div>
      <div class="kb-brief" id="kbBrief-${b.id}" hidden></div>
    </div>`;
  }).join('');

  $$('[data-brief]').forEach(btn => btn.onclick = async () => {
    const box = $(`#kbBrief-${btn.dataset.brief}`);
    if (!box.hidden) { box.hidden = true; btn.textContent = 'Read briefing'; return; }
    btn.disabled = true;
    try {
      const b = await api(`/api/knowledge/brief?id=${btn.dataset.brief}`);
      box.innerHTML = md(b.brief);
      box.hidden = false;
      btn.textContent = 'Hide';
    } catch (e) { box.textContent = e.message; box.hidden = false; }
    finally { btn.disabled = false; }
  });
}

$('#kbBudget').oninput = e =>
  $('#kbBudgetVal').textContent = `${e.target.value} angle${e.target.value === '1' ? '' : 's'}`;

$('#btnKbSave').onclick = async () => {
  const st = $('#kbSaveStatus');
  st.textContent = ''; st.className = 'rc-status';
  try {
    await api('/api/knowledge/settings', {
      enabled: $('#kbEnabled').checked,
      model: $('#kbModel').value,
      budget: Number($('#kbBudget').value)
    });
    st.textContent = 'Saved'; st.className = 'rc-status ok';
    setTimeout(() => { st.textContent = ''; }, 2500);
  } catch (e) { st.textContent = e.message; st.className = 'rc-status bad'; }
};

$('#btnKbBuild').onclick = async () => {
  const q = $('#kbQuery').value.trim();
  const st = $('#kbBuildStatus');
  if (!q) { st.textContent = 'Give something to research.'; st.className = 'rc-status bad'; return; }

  const btn = $('#btnKbBuild');
  btn.disabled = true; btn.textContent = 'Researching…';
  $('#kbProgress').hidden = false;
  st.textContent = ''; st.className = 'rc-status';
  try {
    const { jobId } = await api('/api/knowledge/build', { query: q });
    const r = await poll(jobId, j => {
      $('#kbProgress .bar i').style.width = j.progress + '%';
      $('#kbProgressMsg').textContent = j.message;
    });
    if (r.skipped) {
      st.textContent = `Nothing gathered — ${r.skipped}`;
      st.className = 'rc-status bad';
    } else {
      const ok = (r.sources || []).filter(x => !x.error).length;
      st.textContent = `Briefing built — ${ok} of ${(r.sources || []).length} sources in ${(r.ms / 1000).toFixed(0)}s`;
      st.className = 'rc-status ok';
      $('#kbQuery').value = '';
    }
    await loadKnowledge();
  } catch (e) {
    st.textContent = e.message; st.className = 'rc-status bad';
  } finally {
    btn.disabled = false; btn.textContent = 'Research';
    $('#kbProgress').hidden = true;
    $('#kbProgress .bar i').style.width = '0%';
  }
};


/* ---------- confidence + rating ---------- */
// Two halves of the same loop: the system says how sure it is, the operator says
// whether it was right, and the correction becomes a standing rule.

// Shown above the rating because it changes how the work should be read — an
// answer resting on nothing must not look like one resting on retrieved data.
function confidenceHtml(c) {
  if (!c) return '';
  const label = { high: 'Grounded', medium: 'Partly grounded', low: 'Reasoning, not data' }[c.level];
  const bits = [];
  if (c.unverified?.length)
    bits.push(`<div class="cf-list"><b>Not verified against data</b><ul>${
      c.unverified.map(u => `<li>${esc(u)}</li>`).join('')}</ul></div>`);
  if (c.disagreements?.length)
    bits.push(`<div class="cf-list"><b>Where the regions disagreed</b><ul>${
      c.disagreements.map(d => `<li>${esc(d)}</li>`).join('')}</ul></div>`);

  const pct = c.score != null ? ` · ${Math.round(c.score * 100)}%` : '';
  return `<div class="cf cf-${c.level}">
    <div class="cf-head"><span class="cf-dot"></span>${esc(label)}${pct}${
      c.unverified?.length ? ` · ${c.unverified.length} unverified claim${c.unverified.length === 1 ? '' : 's'}` : ''}${
      c.computed ? ` <span class="cf-src" title="Confidence is computed from how much the regions diverged and whether the answer was grounded — not the model's own say-so">· measured</span>` : ''}</div>
    ${bits.length ? `<details class="cf-more"><summary>What that rests on</summary>${bits.join('')}</details>` : ''}
  </div>`;
}

// A short line when the run was under pressure or wandered off the goal — the
// affect and goal-neglect signals from the cognitive kernel.
function cognitionHtml(trace) {
  const out = [];
  if (trace?.affect?.mode === 'habitual') {
    out.push(`<div class="cog-note cog-pressure">⚡ Worked under pressure (${Math.round((trace.affect.pressure||0)*100)}%) — leaned on what was already known and thought shallower. Novel angles may be missed.</div>`);
  }
  if (trace?.drift) {
    out.push(`<div class="cog-note cog-drift">⚠ The answer drifted from the question (overlap ${Math.round((trace.drift.overlap||0)*100)}%). Re-anchor before relying on it.</div>`);
  }
  return out.join('');
}

// The adversarial verification block — a separate hostile reviewer's attempt to
// break the answer. Shown only when the verify stage actually ran (high-stakes
// answers). Purely a read-out; it never altered the answer above it.
function verifyHtml(trace) {
  const v = trace?.verification;
  if (!v) return '';
  const label = { holds: 'Adversarial check — held up', shaky: 'Adversarial check — shaky in places', broken: 'Adversarial check — a load-bearing claim may be wrong' }[v.verdict] || 'Adversarial check';
  const cls = v.verdict === 'broken' ? 'vf-broken' : v.verdict === 'holds' ? 'vf-holds' : 'vf-shaky';
  const bits = [];
  if (v.falsifiers?.length)
    bits.push(`<div class="vf-list"><b>What would break it</b><ul>${
      v.falsifiers.map(f => `<li>${esc(f.claim)} — <span class="vf-obs">breaks if: ${esc(f.breakingObservation)}</span></li>`).join('')}</ul></div>`);
  if (v.challenge)
    bits.push(`<div class="vf-list"><b>The strongest case against</b><p>${esc(v.challenge)}</p></div>`);
  return `<div class="vf ${cls}">
    <div class="vf-head"><span class="vf-mark">⚔</span>${esc(label)}</div>
    ${bits.length ? `<details class="vf-more"><summary>See the challenge</summary>${bits.join('')}</details>` : ''}
  </div>`;
}

function ratingHtml(id) {
  return `<div class="rate" id="rate-${id}">
    <div class="rate-row">
      <span class="rate-q">How was this?</span>
      <div class="rate-stars">${[1,2,3,4,5].map(n =>
        `<button class="rate-star" data-r="${n}" title="${n} of 5">★</button>`).join('')}</div>
      <span class="rate-msg"></span>
    </div>
    <div class="rate-detail" hidden>
      <textarea class="rate-note" rows="2" placeholder="What was wrong? (optional, but this is what actually teaches it)"></textarea>
      <textarea class="rate-fix" rows="2" placeholder="What should it have said or done instead?"></textarea>
      <button class="btn btn-sm btn-primary rate-send">Save and learn from this</button>
    </div>
  </div>`;
}

// A low score means something went wrong, so the correction boxes open on their
// own — asking for the detail at the moment of annoyance is the only time it
// reliably gets written.
function wireRating(id, { turnId, mode, entities = [], skills = [] }) {
  const root = $(`#rate-${id}`);
  if (!root) return;
  let picked = null;

  const detail = root.querySelector('.rate-detail');
  const msg = root.querySelector('.rate-msg');

  root.querySelectorAll('.rate-star').forEach(b => b.onclick = () => {
    picked = Number(b.dataset.r);
    root.querySelectorAll('.rate-star').forEach(x =>
      x.classList.toggle('on', Number(x.dataset.r) <= picked));
    detail.hidden = false;
    msg.textContent = picked <= 3 ? 'What went wrong?' : 'Anything to note?';
    msg.className = 'rate-msg';
  });

  root.querySelector('.rate-send').onclick = async () => {
    if (!picked) { msg.textContent = 'Pick a score first.'; msg.className = 'rate-msg bad'; return; }
    const btn = root.querySelector('.rate-send');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const r = await api('/api/feedback', {
        turnId, sessionId: state.sessionId, mode, rating: picked,
        note: root.querySelector('.rate-note').value,
        correction: root.querySelector('.rate-fix').value,
        entities, skills
      });
      detail.hidden = true;
      msg.textContent = 'Saved — working out what it teaches…';
      // Lesson extraction is a model call, so the outcome arrives a beat later.
      const out = await poll(r.jobId, () => {});
      msg.textContent = out.lessons?.length
        ? `Learned: ${out.lessons.map(l => l.rule).join(' · ').slice(0, 160)}`
        : (out.skipped || 'Noted — nothing durable to learn from this one');
      msg.className = 'rate-msg ok';
    } catch (e) {
      msg.textContent = e.message; msg.className = 'rate-msg bad';
      btn.disabled = false; btn.textContent = 'Save and learn from this';
    }
  };
}


/* ---------- skills picker inside Prompt Master ---------- */
// The same selection the Skills tab owns, surfaced where the work actually
// starts. Both views write through the one endpoint, so they cannot disagree.
let pmSkillCache = { list: [], load: null };

// The summary has to read correctly while collapsed — that is the state the box
// is in when someone hits Execute.
function updatePmSummary() {
  const sum = $('#pmSkillSummary');
  if (!sum) return;
  const on = pmSkillCache.list.filter(s => s.selected).length;
  const tk = pmSkillCache.load?.approxTokens || 0;
  sum.textContent = on
    ? `${on} selected · ~${tk.toLocaleString()} tokens per stage`
    : 'none selected';
  sum.className = 'pm-sk-sum' + (on ? (tk > 25000 ? ' pm-sk-hi' : ' pm-sk-on') : '');
}

function drawPmSkills() {
  const { list } = pmSkillCache;
  const q = ($('#pmSkFilter')?.value || '').trim().toLowerCase();
  const onlySel = $('#pmSkOnlySel')?.checked;
  const shown = list.filter(s =>
    (!onlySel || s.selected) &&
    (!q || s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q)));

  updatePmSummary();

  const el = $('#pmSkillList');
  if (!el) return;
  if (!shown.length) {
    el.innerHTML = `<p class="pm-sk-empty">${list.length ? 'No skill matches that filter.' : 'No skills imported yet — add them in the Skills tab.'}</p>`;
    return;
  }
  el.innerHTML = shown.map(s => `
    <label class="pm-sk-row${s.selected ? ' on' : ''}">
      <input type="checkbox" data-pmsk="${s.id}"${s.selected ? ' checked' : ''}>
      <span class="pm-sk-name">${esc(s.name)}</span>
      <span class="pm-sk-desc">${esc((s.description || '').slice(0, 120))}</span>
    </label>`).join('');

  // Ticking updates this row in place. Redrawing the whole list on every tick
  // destroys the node under the cursor, which silently swallows the next click
  // when someone selects several skills in a row.
  $$('[data-pmsk]').forEach(cb => cb.onchange = async () => {
    const id = Number(cb.dataset.pmsk);
    const row = cb.closest('.pm-sk-row');
    cb.disabled = true;
    try {
      const r = await api('/api/skills/select', { id, selected: cb.checked });
      pmSkillCache = { list: r.skills, load: r.load };
      row.classList.toggle('on', cb.checked);
      updatePmSummary();
    } catch (e) {
      cb.checked = !cb.checked;          // the server is the truth; put the box back
    } finally { cb.disabled = false; }
  });
}

async function loadPmSkills() {
  try {
    const r = await api('/api/skills');
    pmSkillCache = { list: r.skills, load: r.load };
    drawPmSkills();
  } catch { /* the brief still runs without a skill picker */ }
}

$('#pmSkFilter').oninput = drawPmSkills;
$('#pmSkOnlySel').onchange = drawPmSkills;
$('#pmSkClear').onclick = async (e) => {
  e.preventDefault();          // the button sits inside <summary>'s details
  const r = await api('/api/skills/clear', {});
  pmSkillCache = { list: r.skills, load: r.load };
  drawPmSkills();
};


/* ---------- skills ---------- */
// Skills are the operator's own playbooks. Selection is the whole interaction:
// tick what this run should follow, and the Execute pipeline picks it up.
let skillCache = { list: [], load: null };

function renderSkills(list, load) {
  skillCache = { list, load };
  applySkillFilter();
}

// Filtering is presentation only — the full set stays in skillCache so ticking a
// box while filtered still reports the true selected count and token cost.
function applySkillFilter() {
  const { list, load } = skillCache;
  const q = ($('#skFilter')?.value || '').trim().toLowerCase();
  const onlySel = $('#skOnlySel')?.checked;
  const shown = list.filter(s =>
    (!onlySel || s.selected) &&
    (!q || s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q)));
  drawSkills(shown, list, load);
}

function drawSkills(list, all, load) {
  const el = $('#skillsList');
  const on = all.filter(s => s.selected).length;
  if (!list.length) {
    el.innerHTML = `<div class="card empty">${all.length
      ? 'No skill matches that filter.'
      : 'No skills yet. Import a folder of <code>SKILL.md</code> files above.'}</div>`;
    return;
  }
  // Every selected skill is re-sent to every region, so a quiet tick can add
  // tens of thousands of tokens per stage. Say so before the run, not after.
  const tk = load?.approxTokens || 0;
  const heavy = tk > 25000;
  el.innerHTML = `
    <div class="sk-count">${all.length} skill${all.length === 1 ? '' : 's'}${list.length !== all.length ? ` · ${list.length} shown` : ''} · <b>${on} selected</b> for each run${
      on ? ` · <span class="sk-cost${heavy ? ' sk-cost-hi' : ''}">~${tk.toLocaleString()} tokens added to every stage${
        heavy ? ' — that is a lot; deselect what this run does not need' : ''}</span>` : ''}</div>
    ${list.map(s => `
      <div class="card sk-item${s.selected ? ' sk-on' : ''}">
        <label class="sk-pick">
          <input type="checkbox" data-sk="${s.id}"${s.selected ? ' checked' : ''}>
          <span class="sk-name">${esc(s.name)}</span>
        </label>
        <p class="sk-desc">${esc(s.description || 'No description in the skill file.')}</p>
        <div class="sk-meta">
          <span>${(s.bytes / 1024).toFixed(1)} KB</span>
          <span class="sk-src">${esc(s.source_path || '')}</span>
          <button class="btn btn-sm btn-ghost sk-del" data-del="${s.id}">Remove</button>
        </div>
      </div>`).join('')}`;

  $$('[data-sk]').forEach(cb => cb.onchange = async () => {
    const r = await api('/api/skills/select', { id: cb.dataset.sk, selected: cb.checked });
    renderSkills(r.skills, r.load);   // keeps the active filter, updates the true counts
  });
  $$('[data-del]').forEach(b => b.onclick = async () => {
    const r = await api('/api/skills/delete', { id: b.dataset.del });
    renderSkills(r.skills, r.load);
  });
}

async function loadSkills() {
  try { const r = await api('/api/skills'); renderSkills(r.skills, r.load); }
  catch (e) { $('#skillsList').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
}

$('#skFilter').oninput = applySkillFilter;
$('#skOnlySel').onchange = applySkillFilter;

$('#btnSkImport').onclick = async () => {
  const st = $('#skImportStatus');
  const btn = $('#btnSkImport');
  btn.disabled = true; st.textContent = ''; st.className = 'rc-status';
  try {
    const r = await api('/api/skills/import', { path: $('#skPath').value });
    st.textContent = `Imported ${r.count} skill${r.count === 1 ? '' : 's'}: ${r.imported.join(', ')}`;
    st.className = 'rc-status ok';
    $('#skPath').value = '';
    renderSkills(r.skills, r.load);
  } catch (e) {
    st.textContent = e.message;
    st.className = 'rc-status bad';
  } finally { btn.disabled = false; }
};


/* ---------- connectors (MCP) ---------- */
let connectorData = null;
let editingId = null;

const kvParse = (text, sep) => Object.fromEntries(
  text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const i = l.indexOf(sep);
    return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  })
);
const kvFormat = (obj, sep) => Object.entries(obj || {}).map(([k, v]) => `${k}${sep}${v}`).join('\n');

async function loadConnectors() {
  connectorData = await api('/api/connectors');
  renderVendors();

  $('#cnPreset').innerHTML = '<option value="">Custom — configure manually</option>' +
    connectorData.presets.map(p => `<option value="${esc(p.key)}">${esc(p.name)}</option>`).join('');

  $('#connectorList').innerHTML = connectorData.connectors.length
    ? connectorData.connectors.map(c => `
      <div class="card cn-card" data-id="${c.id}">
        <div class="rc-head">
          <span class="dot ${c.last_error ? 'bad' : (c.tools.length ? '' : 'off')}"
                style="background:${c.last_error ? 'var(--bad)' : (c.tools.length ? 'var(--ok)' : 'var(--ink-3)')}"></span>
          <h3>${esc(c.name)}</h3>
          <span class="rc-transport">${c.transport}</span>
        </div>
        <div class="cn-target">${esc(c.transport === 'http' ? c.url : `${c.command} ${c.args.join(' ')}`)}</div>
        ${c.last_error
          ? `<div class="cn-err">${esc(c.last_error)}</div>`
          : `<div class="cn-tools">${c.tools.length
              ? `<b>${c.tools.length} tools</b> — ${esc(c.tools.slice(0, 6).map(t => t.name).join(', '))}${c.tools.length > 6 ? '…' : ''}`
              : 'Not yet tested — press Test to discover tools.'}</div>`}
        ${c.oauth?.authorized ? `<div class="cn-auth ok">✓ Authorized by sign-in${c.oauth.expired ? ' — token expired, will refresh on next call' : ''}</div>` : ''}
        <div class="rc-actions">
          <button class="btn btn-sm cn-test">Test</button>
          ${c.transport === 'http'
            ? (c.oauth?.authorized
                ? '<button class="btn btn-sm btn-ghost cn-signout">Sign out</button>'
                : '<button class="btn btn-sm cn-connect">Connect with sign-in</button>')
            : ''}
          <button class="btn btn-sm btn-ghost cn-edit">Edit</button>
          <button class="btn btn-sm btn-ghost cn-toggle">${c.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm btn-ghost cn-del">Delete</button>
          <span class="rc-status"></span>
        </div>
      </div>`).join('')
    : '<div class="empty" style="margin:30px auto"><p>No connectors yet. Without them the Brain reasons from memory alone — it will tell you what data it needs rather than inventing it.</p></div>';

  $$('.cn-card').forEach(card => {
    const id = Number(card.dataset.id);
    const status = card.querySelector('.rc-status');
    const conn = connectorData.connectors.find(c => c.id === id);

    card.querySelector('.cn-test').onclick = async () => {
      status.textContent = 'Connecting…'; status.className = 'rc-status';
      try {
        const { jobId } = await api('/api/connectors/probe', { id });
        const r = await poll(jobId);
        status.textContent = r.ok ? `OK — ${r.count} tools discovered` : `FAILED — ${r.error}`;
        status.className = `rc-status ${r.ok ? 'ok' : 'bad'}`;
        await loadConnectors();
      } catch (e) { status.textContent = e.message; status.className = 'rc-status bad'; }
    };
    card.querySelector('.cn-connect')?.addEventListener('click', async () => {
      status.textContent = 'Discovering authorization server…'; status.className = 'rc-status';
      try {
        const r = await api('/api/connectors/oauth/begin', { id });
        status.textContent = 'Consent window opened — approve there, then press Test.';
        status.className = 'rc-status ok';
        window.open(r.url, 'brain-oauth', 'width=520,height=720');
      } catch (e) {
        status.textContent = e.message;
        status.className = 'rc-status bad';
      }
    });

    card.querySelector('.cn-signout')?.addEventListener('click', async () => {
      await api('/api/connectors/oauth/revoke', { id });
      loadConnectors();
    });

    card.querySelector('.cn-edit').onclick = () => openEditor(conn);
    card.querySelector('.cn-toggle').onclick = async () => {
      await api('/api/connectors', { ...conn, enabled: !conn.enabled });
      loadConnectors();
    };
    card.querySelector('.cn-del').onclick = async () => {
      await api('/api/connectors/delete', { id });
      loadConnectors();
    };
  });
}

// The simple surface: one row per vendor, one button. Everything about
// transports and JSON lives in the collapsed Advanced section.
function renderVendors() {
  const byName = Object.fromEntries(connectorData.connectors.map(c => [c.name, c]));

  $('#vendorList').innerHTML = connectorData.presets.map(p => {
    // Multi-site preset: render the sites already added, then an "add another" row.
    if (p.multi) {
      const sites = connectorData.connectors.filter(c => c.name.startsWith('WordPress — '));
      return `
        <div class="vn-row vn-multi" data-key="${p.key}">
          <div class="vn-main">
            <div class="vn-top"><span class="dot" style="background:${sites.length ? 'var(--ok)' : 'var(--ink-3)'}"></span>
              <span class="vn-name">${esc(p.name)}s</span></div>
            <div class="vn-blurb">${esc(p.blurb)}</div>
            ${sites.length ? `<div class="vn-sites">${sites.map(s => `
              <div class="vn-site">
                <span class="vn-site-name">${esc(s.name.replace('WordPress — ', ''))}</span>
                <span class="vn-state ${s.tools.length ? 'ok' : ''}">${s.tools.length ? `✓ ${s.tools.length} tools` : (s.oauth?.authorized ? 'authorized — press Finish' : 'not connected')}</span>
                ${s.tools.length ? ''
                  : (s.oauth?.authorized
                      ? `<button class="btn btn-sm vn-test" data-id="${s.id}">Finish</button>`
                      : `<button class="btn btn-sm btn-primary vn-site-connect" data-id="${s.id}">Connect</button>`)}
                <button class="btn btn-sm btn-ghost vn-disconnect" data-id="${s.id}">Remove</button>
              </div>`).join('')}</div>` : `<span class="vn-state">One click per site — sign in on the site itself, no key needed</span>`}
            <div class="vn-addsite">
              <input class="sel vn-site-input" placeholder="cimidaxil.com">
              <button class="btn btn-sm btn-primary vn-site-add" data-key="${p.key}">Add site</button>
              <span class="rc-status vn-status"></span>
            </div>
            <div class="vn-note" style="margin-top:9px">${esc(p.verified)}</div>
          </div>
        </div>`;
    }

    const c = byName[p.name];
    const live = c && (c.tools.length > 0);
    const authed = c?.oauth?.authorized;

    let state, action;
    if (live) {
      state = `<span class="vn-state ok">✓ Connected — ${c.tools.length} tools</span>`;
      action = `<button class="btn btn-sm btn-ghost vn-disconnect" data-id="${c.id}">Disconnect</button>`;
    } else if (authed) {
      state = `<span class="vn-state ok">✓ Authorized — press Finish to load tools</span>`;
      action = `<button class="btn btn-sm vn-test" data-id="${c.id}">Finish</button>`;
    } else if (p.auth === 'oauth') {
      state = `<span class="vn-state">One click — sign in at ${esc(p.name)}, no key needed</span>`;
      action = `<button class="btn btn-sm btn-primary vn-connect" data-key="${p.key}">Connect</button>`;
    } else if (p.auth === 'none') {
      state = `<span class="vn-state">No key needed — just have the app running</span>`;
      action = `<button class="btn btn-sm btn-primary vn-connect" data-key="${p.key}">Connect</button>`;
    } else {
      state = `<span class="vn-state warn">Needs details you'll have to supply</span>`;
      action = `<button class="btn btn-sm vn-setup" data-key="${p.key}">Set up</button>`;
    }

    return `
      <div class="vn-row" data-key="${p.key}">
        <div class="vn-main">
          <div class="vn-top">
            <span class="dot" style="background:${live ? 'var(--ok)' : (authed ? 'var(--warn)' : 'var(--ink-3)')}"></span>
            <span class="vn-name">${esc(p.name)}</span>
          </div>
          <div class="vn-blurb">${esc(p.blurb)}</div>
          ${state}
        </div>
        <div class="vn-actions">
          ${action}
          <button class="btn btn-sm btn-ghost vn-edit" title="Change the endpoint or credentials">Configure</button>
          <span class="rc-status vn-status"></span>
        </div>
        <div class="vn-setup-box" hidden>
          <div class="vn-note">${esc(p.verified)}</div>
          ${p.transport === 'http' ? `
            <label class="pm-label" style="margin:2px 0 0">Endpoint</label>
            <input class="sel vn-url" value="${esc(c?.url || p.url || '')}" placeholder="https://…">` : ''}
          ${p.transport === 'http' && p.auth !== 'none' ? `
            <label class="pm-label" style="margin:2px 0 0">Token <span class="pm-hint">— only if you're not using Connect</span></label>
            <input class="sel vn-token" placeholder="Leave empty to authorise by sign-in instead">` : ''}
          ${p.auth === 'env' ? (p.envKeys || []).map(k => `
            <label class="pm-label" style="margin:2px 0 0">${esc(k)}</label>
            <input class="sel vn-env" data-k="${esc(k)}" placeholder="${esc(k)}">`).join('') : ''}
          <button class="btn btn-sm btn-primary vn-save" data-key="${p.key}">Save and test</button>
        </div>
      </div>`;
  }).join('');

  wireVendors();
}

function wireVendors() {
  const run = async (row, fn) => {
    const s = row.querySelector('.vn-status');
    s.textContent = 'Working…'; s.className = 'rc-status vn-status';
    try { await fn(s); } catch (e) { s.textContent = e.message; s.className = 'rc-status vn-status bad'; }
  };

  $$('.vn-connect').forEach(b => b.onclick = () => {
    const row = b.closest('.vn-row');
    run(row, async s => {
      const r = await api('/api/connectors/quick-add', { key: b.dataset.key });
      if (r.oauthUrl) {
        window.open(r.oauthUrl, 'brain-oauth', 'width=520,height=760');
        s.textContent = 'Approve in the window, then press Finish.';
        s.className = 'rc-status vn-status ok';
        await loadConnectors();
      } else {
        const { jobId } = await api('/api/connectors/probe', { id: r.id });
        const pr = await poll(jobId);
        s.textContent = pr.ok ? `Connected — ${pr.count} tools` : pr.error;
        s.className = `rc-status vn-status ${pr.ok ? 'ok' : 'bad'}`;
        await loadConnectors();
      }
    });
  });

  $$('.vn-test').forEach(b => b.onclick = () => {
    const row = b.closest('.vn-row');
    run(row, async s => {
      const { jobId } = await api('/api/connectors/probe', { id: Number(b.dataset.id) });
      const pr = await poll(jobId);
      s.textContent = pr.ok ? `Connected — ${pr.count} tools` : pr.error;
      s.className = `rc-status vn-status ${pr.ok ? 'ok' : 'bad'}`;
      await loadConnectors();
    });
  });

  $$('.vn-setup, .vn-edit').forEach(b => b.onclick = () => {
    const box = b.closest('.vn-row').querySelector('.vn-setup-box');
    box.hidden = !box.hidden;
  });

  $$('.vn-save').forEach(b => b.onclick = () => {
    const row = b.closest('.vn-row');
    run(row, async s => {
      const env = {};
      row.querySelectorAll('.vn-env').forEach(i => { if (i.value.trim()) env[i.dataset.k] = i.value.trim(); });
      const token = row.querySelector('.vn-token')?.value.trim() || '';

      const r = await api('/api/connectors/quick-add', {
        key: b.dataset.key,
        url: row.querySelector('.vn-url')?.value.trim() || '',
        token, env,
        // A pasted token means "use this instead of signing in".
        skipOauth: !!token || Object.keys(env).length > 0
      });

      // No credential supplied and the vendor does OAuth → send them to sign in
      // rather than probing and returning a confusing 401.
      if (r.oauthUrl) {
        window.open(r.oauthUrl, 'brain-oauth', 'width=520,height=760');
        s.textContent = 'Approve in the window, then press Finish.';
        s.className = 'rc-status vn-status ok';
        await loadConnectors();
        return;
      }

      const { jobId } = await api('/api/connectors/probe', { id: r.id });
      const pr = await poll(jobId);
      s.textContent = pr.ok ? `Connected — ${pr.count} tools` : pr.error;
      s.className = `rc-status vn-status ${pr.ok ? 'ok' : 'bad'}`;
      await loadConnectors();
    });
  });

  $$('.vn-site-connect').forEach(b => b.onclick = () => {
    const row = b.closest('.vn-row');
    run(row, async s => {
      const r = await api('/api/connectors/oauth/begin', { id: Number(b.dataset.id) });
      window.open(r.url, 'brain-oauth', 'width=520,height=760');
      s.textContent = 'Approve in the window, then press Finish.';
      s.className = 'rc-status vn-status ok';
    });
  });

  $$('.vn-site-add').forEach(b => b.onclick = () => {
    const row = b.closest('.vn-row');
    const input = row.querySelector('.vn-site-input');
    run(row, async s => {
      const site = input.value.trim();
      if (!site) { s.textContent = 'Enter a domain first'; s.className = 'rc-status vn-status bad'; return; }
      const r = await api('/api/connectors/quick-add', { key: b.dataset.key, site });
      if (r.oauthUrl) {
        window.open(r.oauthUrl, 'brain-oauth', 'width=520,height=760');
        s.textContent = 'Approve in the window, then press Finish.';
        s.className = 'rc-status vn-status ok';
      }
      input.value = '';
      await loadConnectors();
    });
  });

  $$('.vn-disconnect').forEach(b => b.onclick = async () => {
    await api('/api/connectors/delete', { id: Number(b.dataset.id) });
    loadConnectors();
  });
}

function openEditor(conn) {
  editingId = conn?.id || null;
  $('#connectorEditor').hidden = false;
  $('#cnEditorTitle').textContent = conn ? `Edit ${conn.name}` : 'New connector';
  $('#cnPreset').value = '';
  $('#cnHelp').textContent = '';
  $('#cnName').value = conn?.name || '';
  $('#cnTransport').value = conn?.transport || 'http';
  $('#cnUrl').value = conn?.url || '';
  $('#cnHeaders').value = kvFormat(conn?.headers, ': ');
  $('#cnCommand').value = conn?.command || '';
  $('#cnArgs').value = (conn?.args || []).join('\n');
  $('#cnEnv').value = kvFormat(conn?.env, '=');
  $('#cnStatus').textContent = '';
  syncTransportFields();
  $('#connectorEditor').scrollIntoView({ block: 'center' });
}

function syncTransportFields() {
  const stdio = $('#cnTransport').value === 'stdio';
  $('#cnHttpFields').hidden = stdio;
  $('#cnStdioFields').hidden = !stdio;
}
$('#cnTransport').onchange = syncTransportFields;

$('#cnPreset').onchange = () => {
  const p = connectorData.presets.find(x => x.key === $('#cnPreset').value);
  if (!p) { $('#cnHelp').textContent = ''; return; }
  $('#cnHelp').textContent = p.help;
  $('#cnName').value = p.name;
  $('#cnTransport').value = p.transport;
  $('#cnUrl').value = p.url || '';
  $('#cnCommand').value = p.command || '';
  $('#cnArgs').value = (p.args || []).join('\n');
  $('#cnHeaders').value = (p.headerKeys || []).map(k => `${k}: `).join('\n');
  $('#cnEnv').value = (p.envKeys || []).map(k => `${k}=`).join('\n');
  syncTransportFields();
};

$('#btnAddConnector')?.addEventListener('click', () => openEditor(null));
$('#cnCancel').onclick = () => { $('#connectorEditor').hidden = true; editingId = null; };

$('#cnSave').onclick = async () => {
  const stdio = $('#cnTransport').value === 'stdio';
  const body = {
    id: editingId,
    name: $('#cnName').value.trim(),
    transport: $('#cnTransport').value,
    url: $('#cnUrl').value.trim(),
    command: $('#cnCommand').value.trim(),
    args: $('#cnArgs').value.split('\n').map(s => s.trim()).filter(Boolean),
    headers: stdio ? {} : kvParse($('#cnHeaders').value, ':'),
    env: stdio ? kvParse($('#cnEnv').value, '=') : {}
  };
  $('#cnStatus').textContent = 'Saving…'; $('#cnStatus').className = 'rc-status';
  try {
    await api('/api/connectors', body);
    $('#connectorEditor').hidden = true;
    editingId = null;
    await loadConnectors();
  } catch (e) { $('#cnStatus').textContent = e.message; $('#cnStatus').className = 'rc-status bad'; }
};

/* ---------- traits ---------- */
let traitState = null;

async function loadTraits() {
  traitState = await api('/api/traits');
  $('#traitValues').value = traitState.values;
  $('#trFloorText').textContent = traitState.integrityFloor;
  $('#trPreview').textContent = traitState.preview;
  renderDerived();

  const groups = {};
  for (const t of traitState.traits) (groups[t.group] ||= []).push(t);

  $('#traitGroups').innerHTML = Object.entries(groups).map(([group, list]) => `
    <div class="card tr-group">
      <h3>${esc(group)}</h3>
      ${list.map(t => `
        <div class="tr-row" data-key="${t.key}">
          <div class="tr-top">
            <span class="tr-label">${esc(t.label)}</span>
            ${t.wired ? '<span class="tr-wired" title="Changes real parameters, not just wording">wired</span>' : ''}
            <span class="tr-val">${t.value}</span>
          </div>
          <input type="range" min="0" max="100" value="${t.value}" class="tr-slider">
          <div class="tr-poles"><span>${esc(t.low)}</span><span>${esc(t.high)}</span></div>
          <div class="tr-affects">${esc(t.affects)}</div>
        </div>`).join('')}
    </div>`).join('');

  $$('.tr-row').forEach(row => {
    const slider = row.querySelector('.tr-slider');
    slider.oninput = () => {
      row.querySelector('.tr-val').textContent = slider.value;
      renderDerived(collectTraits());
    };
  });
}

const collectTraits = () => Object.fromEntries(
  $$('.tr-row').map(r => [r.dataset.key, Number(r.querySelector('.tr-slider').value)])
);

// Show what the wired traits currently buy, recomputed live as sliders move.
function renderDerived(live) {
  const v = live || Object.fromEntries(traitState.traits.map(t => [t.key, t.value]));
  const recall = Math.round(4 + (v.memoryDepth / 100) * 20);
  const budget = Math.round(4000 * (0.55 + (v.rigour / 100) * 0.9));
  $('#trDerived').innerHTML = `
    <h3>What the wired traits currently buy</h3>
    <div class="tr-derived-grid">
      <div><b>${recall}</b><span>memories recalled per thought</span></div>
      <div><b>${budget.toLocaleString()}</b><span>token budget per region</span></div>
    </div>`;
}

$('#btnSaveTraits').onclick = async () => {
  const btn = $('#btnSaveTraits');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    traitState = await api('/api/traits', { traits: collectTraits(), values: $('#traitValues').value.trim() });
    $('#trPreview').textContent = traitState.preview;
    btn.textContent = 'Saved';
  } catch (e) { btn.textContent = e.message.slice(0, 30); }
  setTimeout(() => { btn.disabled = false; btn.textContent = 'Save traits'; }, 1600);
};

$('#btnResetTraits').onclick = async () => {
  await api('/api/traits/reset', {});
  await loadTraits();
};

/* ---------- brain regions in settings ---------- */
let regionState = [];

async function renderBrainRegions() {
  if (!regionState.length) regionState = (await api('/api/health')).regions;

  // The knowledge base is not a region, but it is a model the operator chooses
  // and tests in exactly the same way — so it is rendered as one more card
  // rather than as a second, differently-shaped picker somewhere else.
  let kb = null;
  try { kb = await api('/api/knowledge'); } catch { /* settings still usable */ }

  const cards = [...regionState];
  if (kb) cards.push({
    key: '__knowledge__',
    name: 'Knowledge Base',
    description: 'Researches every request before the regions think — decides what needs looking ' +
                 'up, runs several angles across the connectors at once, and compiles what it finds ' +
                 'into the briefing they deliberate over.',
    model: kb.model, presets: kb.presets || [], transport: kb.transport,
    online: kb.enabled
  });

  $('#brainRegions').innerHTML = cards.map(r => {
    const presetIds = r.presets.map(p => p.id);
    const isCustom = !presetIds.includes(r.model);
    return `
    <div class="card br-card" data-region="${r.key}">
      <div class="rc-head">
        <span class="dot ${r.online ? '' : 'off'}" style="background:${REGION_COLOR[r.key] || 'var(--ink-3)'};box-shadow:0 0 7px ${REGION_COLOR[r.key] || 'var(--ink-4)'}"></span>
        <h3>${esc(r.name)}</h3>
        <span class="rc-transport">${r.transport === 'anthropic' ? 'Anthropic direct' : 'OpenRouter'}</span>
      </div>
      <p class="br-desc">${esc(r.description || r.role)}</p>

      <div class="br-recos">
        <div class="br-recos-title">${r.key === '__knowledge__' ? 'Best suited models for research' : 'Best suited models for this region'}</div>
        <ol>${r.presets.map(p => `<li><code>${esc(p.id)}</code> — ${esc(p.note)}</li>`).join('')}</ol>
      </div>

      <label class="pm-label">Model in use</label>
      <select class="sel br-preset">
        ${r.presets.map(p => `<option value="${esc(p.id)}" ${p.id === r.model ? 'selected' : ''}>${esc(p.id)}</option>`).join('')}
        <option value="__custom__" ${isCustom ? 'selected' : ''}>Any other model — search all ${allModels.length || '…'}</option>
      </select>
      <div class="br-picker" ${isCustom ? '' : 'hidden'}>
        <input class="sel br-custom" placeholder="Search ${allModels.length} models…"
               value="${isCustom ? esc(r.model) : ''}" autocomplete="off">
        <div class="br-options"></div>
      </div>

      <div class="rc-actions" style="margin-top:12px">
        <button class="btn btn-sm btn-primary br-save">Save</button>
        <button class="btn btn-sm btn-ghost br-test">Test</button>
        <span class="rc-status br-status">Currently running <code>${esc(r.model)}</code></span>
      </div>
    </div>`;
  }).join('');

  $$('.br-card').forEach(card => {
    const region = card.dataset.region;
    const preset = card.querySelector('.br-preset');
    const custom = card.querySelector('.br-custom');
    const status = card.querySelector('.br-status');

    const picker = card.querySelector('.br-picker');
    const options = card.querySelector('.br-options');

    preset.onchange = () => {
      const c = preset.value === '__custom__';
      picker.hidden = !c;
      if (c) { renderOptions(''); custom.focus(); }
    };

    // Filtered, scrollable list — a native <datalist> can't be scrolled or styled,
    // and 344 entries in one is unusable.
    function renderOptions(q) {
      const needle = q.trim().toLowerCase();
      const matches = (needle ? allModels.filter(m => m.toLowerCase().includes(needle)) : allModels).slice(0, 400);
      options.innerHTML = matches.length
        ? matches.map(m => `<div class="br-opt${m === custom.value.trim() ? ' sel-now' : ''}" data-m="${esc(m)}">${esc(m)}</div>`).join('')
        : `<div class="br-opt empty">No model matches "${esc(q)}"</div>`;
      options.querySelectorAll('.br-opt[data-m]').forEach(o => {
        o.onclick = () => {
          custom.value = o.dataset.m;
          renderOptions(o.dataset.m);
          status.innerHTML = `Selected <code>${esc(o.dataset.m)}</code> — press Save to apply`;
          status.className = 'rc-status br-status';
        };
      });
    }
    custom.oninput = () => renderOptions(custom.value);
    if (!picker.hidden) renderOptions('');

    const chosen = () => (preset.value === '__custom__' ? custom.value.trim() : preset.value);

    card.querySelector('.br-save').onclick = async () => {
      const model = chosen();
      if (!model) { status.textContent = 'Pick or type a model first'; status.className = 'rc-status br-status bad'; return; }
      status.textContent = 'Saving…'; status.className = 'rc-status br-status';
      try {
        if (region === '__knowledge__') {
          await api('/api/knowledge/settings', { model });
        } else {
          await api('/api/region/model', { region, model });
          regionState = (await api('/api/health')).regions;
        }
        status.innerHTML = `Saved — now running <code>${esc(model)}</code>`;
        status.className = 'rc-status br-status ok';
        boot();
      } catch (e) { status.textContent = e.message; status.className = 'rc-status br-status bad'; }
    };

    card.querySelector('.br-test').onclick = async () => {
      status.textContent = 'Firing…'; status.className = 'rc-status br-status';
      try {
        const { jobId } = region === '__knowledge__'
          ? await api('/api/knowledge/test', {})
          : await api('/api/region/test', { region });
        const r = await poll(jobId);
        status.innerHTML = r.ok
          ? `Working — <code>${esc(r.model)}</code> replied in ${(r.ms / 1000).toFixed(1)}s`
          : `Failed — ${esc(r.error)}`;
        status.className = `rc-status br-status ${r.ok ? 'ok' : 'bad'}`;
      } catch (e) { status.textContent = e.message; status.className = 'rc-status br-status bad'; }
    };
  });
}

async function renderCredits() {
  let c;
  try { c = await api('/api/credits'); } catch { return; }
  const rows = [];

  if (c.openrouter.available) {
    const r = c.openrouter;
    rows.push(`<div class="cr-row ${r.low ? 'low' : ''}">
      <b>OpenRouter</b>
      <span>$${r.remaining.toFixed(2)} left</span>
      <span class="cr-sub">$${r.used.toFixed(2)} used of $${r.total.toFixed(2)}</span>
      ${r.low ? `<span class="cr-warn">⚠ Below $${c.threshold} — top up at openrouter.ai/credits before this stops working</span>` : ''}
    </div>`);
  } else {
    rows.push(`<div class="cr-row"><b>OpenRouter</b><span class="cr-sub">balance unavailable — check the key</span></div>`);
  }

  const a = c.anthropicSpend;
  if (a) {
    const cls = a.overLimit ? 'over' : (a.warning ? 'low' : '');
    rows.push(`<div class="cr-row ${cls}">
      <b>Anthropic</b>
      <span>$${a.monthSpend.toFixed(2)} of $${a.limit.toFixed(2)} this month</span>
      <span class="cr-sub">${a.monthCalls} calls \u00b7 $${a.remaining.toFixed(2)} left</span>
      <div class="cr-bar"><i style="width:${a.percent.toFixed(1)}%"></i></div>
      ${a.overLimit
        ? `<span class="cr-warn">\u26a0 Over the $${a.limit} cap \u2014 add funds at console.anthropic.com \u2192 Billing, or raise the cap below.</span>`
        : a.warning
          ? `<span class="cr-warn">\u26a0 Past $${a.warnAt} \u2014 top up your Anthropic balance before you hit the $${a.limit} cap.</span>`
          : ''}
      <span class="cr-sub cr-caveat">${esc(a.caveat)}</span>
    </div>`);
    rows.push(`<div class="cr-row cr-limits">
      <b>Cap</b>
      <input id="spendLimit" class="sel sel-sm" value="${a.limit}">
      <b style="min-width:auto">Warn at</b>
      <input id="spendWarn" class="sel sel-sm" value="${a.warnAt}">
      <button class="btn btn-sm" id="btnSaveSpend">Save</button>
      <span class="rc-status" id="spendStatus"></span>
    </div>`);
  } else {
    rows.push(`<div class="cr-row"><b>Anthropic</b><span class="cr-sub">${esc(c.anthropic.note)}</span></div>`);
  }

  $('#creditBanner').innerHTML = `<div class="card cr-card">
    <h3>Account credit</h3>${rows.join('')}</div>`;

  const btn = $('#btnSaveSpend');
  if (btn) btn.onclick = async () => {
    const st = $('#spendStatus');
    st.textContent = 'Saving\u2026'; st.className = 'rc-status';
    try {
      await api('/api/spend/limits', { limit: $('#spendLimit').value, warnAt: $('#spendWarn').value });
      await renderCredits();
    } catch (e) { st.textContent = e.message; st.className = 'rc-status bad'; }
  };
}

/* ---------- settings ---------- */
$('#btnSaveMarket').onclick = async () => {
  const b = $('#btnSaveMarket');
  b.disabled = true; b.textContent = 'Saving…';
  await api('/api/settings', {
    market_country: $('#marketCountry').value.trim() || 'India',
    market_language: $('#marketLanguage').value.trim() || 'English'
  });
  b.textContent = 'Saved';
  setTimeout(() => { b.disabled = false; b.textContent = 'Save'; }, 1500);
};

/* ---------- Pinecone semantic memory ---------- */
async function loadPinecone() {
  try {
    const p = await api('/api/pinecone');
    const s = $('#pineconeStatus');
    s.className = `status ${p.configured ? 'on' : 'off'}`;
    s.textContent = p.configured ? '● configured' : '○ not configured';
    if (p.index) $('#pineconeIndex').value = p.index;
    if (p.model) $('#pineconeModel').value = p.model;
  } catch { /* settings panel still works without it */ }
}

$('#btnSavePinecone').onclick = async () => {
  const b = $('#btnSavePinecone');
  b.disabled = true; b.textContent = 'Saving…';
  const body = {
    index: $('#pineconeIndex').value.trim() || 'the-brain',
    model: $('#pineconeModel').value.trim() || 'llama-text-embed-v2'
  };
  if ($('#pineconeKey').value.trim()) body.key = $('#pineconeKey').value.trim();
  await api('/api/pinecone', body);
  $('#pineconeKey').value = '';
  $('#pineconeMsg').textContent = 'Saved. Run “Test connection” to verify, then “Sync memory now”.';
  b.disabled = false; b.textContent = 'Save';
  loadPinecone();
};

$('#btnTestPinecone').onclick = async () => {
  const b = $('#btnTestPinecone');
  b.disabled = true; b.textContent = 'Testing…';
  $('#pineconeMsg').textContent = 'Resolving the index (creating it on first run can take ~30s)…';
  try {
    const { jobId } = await api('/api/pinecone/test', {});
    const r = await poll(jobId);
    $('#pineconeMsg').textContent = r.ok
      ? `✓ Connected — index “${r.index}” (${r.model}) on ${r.host}.`
      : `✗ ${r.error}`;
  } catch (e) {
    $('#pineconeMsg').textContent = `✗ ${e.message}`;
  }
  b.disabled = false; b.textContent = 'Test connection';
  loadPinecone();
};

$('#btnSyncPinecone').onclick = async () => {
  const b = $('#btnSyncPinecone');
  b.disabled = true; b.textContent = 'Syncing…';
  $('#pineconeMsg').textContent = 'Mirroring existing memory into Pinecone…';
  try {
    const { jobId } = await api('/api/pinecone/sync', {});
    const r = await poll(jobId);
    $('#pineconeMsg').textContent = r.ok
      ? `✓ Synced ${r.synced} memories into Pinecone.`
      : `✗ ${r.error}`;
  } catch (e) {
    $('#pineconeMsg').textContent = `✗ ${e.message}`;
  }
  b.disabled = false; b.textContent = 'Sync memory now';
};

$('#btnSaveKeys').onclick = async () => {
  const body = {};
  if ($('#anthropicKey').value.trim()) body.anthropic_key = $('#anthropicKey').value.trim();
  if ($('#openrouterKey').value.trim()) body.openrouter_key = $('#openrouterKey').value.trim();
  await api('/api/settings', body);
  $('#anthropicKey').value = ''; $('#openrouterKey').value = '';
  $('#btnSaveKeys').textContent = 'Saved';
  setTimeout(() => $('#btnSaveKeys').textContent = 'Save keys', 1800);
  boot();
};

boot();

/* ---------- theme toggle (light / dark, persisted) ---------- */
(function () {
  const root = document.documentElement;
  const btn = document.getElementById('themeToggle');
  const icon = document.getElementById('themeIcon');
  const label = document.getElementById('themeLabel');
  if (!btn) return;

  const systemDark = () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effective = () => root.getAttribute('data-theme') || (systemDark() ? 'dark' : 'light');

  function paint() {
    const dark = effective() === 'dark';
    if (icon) icon.textContent = dark ? '☾' : '☀';
    if (label) label.textContent = dark ? 'Dark' : 'Light';
  }

  btn.addEventListener('click', () => {
    const next = effective() === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('brain-theme', next); } catch (e) {}
    paint();
  });

  paint();
})();

/* ---------- companion crawler (Scrapy + Playwright) ---------- */
async function loadScraper() {
  try {
    const s = await api('/api/scraper');
    const el = document.getElementById('scraperStatus');
    const up = s.health && s.health.ok;
    if (el) { el.className = `status ${up ? 'on' : 'off'}`; el.textContent = up ? '● online' : '○ offline'; }
    const url = document.getElementById('scraperUrl'); if (url && s.url) url.value = s.url;
    const en = document.getElementById('scraperEnabled'); if (en) en.checked = s.enabled !== false;
    if (up && s.health.missing && s.health.missing.length) {
      const m = document.getElementById('scraperMsg');
      if (m) m.textContent = 'Online, but missing engines: ' + s.health.missing.join(', ');
    }
  } catch (e) { /* settings still work without it */ }
}

(function () {
  const save = document.getElementById('btnSaveScraper');
  const test = document.getElementById('btnTestScraper');
  if (!save) return;
  save.addEventListener('click', async () => {
    save.disabled = true; save.textContent = 'Saving…';
    await api('/api/scraper', {
      url: document.getElementById('scraperUrl').value.trim() || 'http://127.0.0.1:4791',
      enabled: document.getElementById('scraperEnabled').checked
    });
    save.disabled = false; save.textContent = 'Save';
    loadScraper();
  });
  test.addEventListener('click', async () => {
    test.disabled = true; test.textContent = 'Testing…';
    const msg = document.getElementById('scraperMsg');
    msg.textContent = 'Contacting the crawler and fetching a test page…';
    try {
      const { jobId } = await api('/api/scraper/test', { url: 'https://example.com' });
      const r = await poll(jobId);
      msg.textContent = r.ok
        ? `✓ Crawler online — fetched “${r.title || r.url}” (${r.chars} chars).`
        : `✗ ${r.error}`;
    } catch (e) { msg.textContent = `✗ ${e.message}`; }
    test.disabled = false; test.textContent = 'Test crawl';
    loadScraper();
  });
})();
