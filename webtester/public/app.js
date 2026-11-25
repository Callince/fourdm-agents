/* WebTester+ front end — vanilla JS, no build step. */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) }, body: opt.body && typeof opt.body !== 'string' ? JSON.stringify(opt.body) : opt.body });
  const ct = r.headers.get('content-type') || '';
  const j = ct.includes('json') ? await r.json() : await r.text();
  if (r.status === 401 && !url.startsWith('/api/login')) {
    // A protected deployment: ask once for the access token (an HttpOnly cookie is set).
    const t = window.prompt('This WebTester+ is protected. Enter the access token:');
    if (t) { await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }); location.reload(); }
  }
  if (!r.ok) throw Object.assign(new Error((j && j.error) || `HTTP ${r.status}`), { data: j });
  return j;
};
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 4200); }
const scoreClass = s => s == null ? '' : 's' + Math.min(3, Math.floor(s / 25));
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const fmtTime = s => { if (!s) return ''; const d = new Date(s.replace(' ', 'T') + (s.includes('Z') || s.includes('+') ? '' : 'Z')); return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

let STATE = null;
const store = { get: k => { try { return localStorage.getItem('wt_' + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('wt_' + k, v); } catch { /* private mode */ } } };

// ---------------------------------------------------------------- views --
function show(view) {
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'view-' + view));
  store.set('view', view);
  if (view === 'dash') loadDash();
  if (view === 'models') loadModels();
  if (view === 'settings') loadSettings();
  if (view === 'builder') loadBuilder();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.view); });

async function refreshState() {
  STATE = await api('/api/state');
  const k = STATE.keys;
  $('#pills').innerHTML = [
    [`OpenRouter`, k.openrouter.set], ['Apify', k.apify.set], ['PageSpeed', k.psi.set],
    [`Selenium`, STATE.selenium.ok !== false], [`${STATE.catalogue.count} open models`, STATE.catalogue.live]
  ].map(([n, on]) => `<span class="pill ${on ? 'on' : ''}"><i></i>${esc(n)}</span>`).join('') + (STATE.running.length ? `<span class="pill on"><i></i>${STATE.running.length} running</span>` : '');
  return STATE;
}

// ---------------------------------------------------------------- form 1 --
function buildForm() {
  $('#comps').innerHTML = Array.from({ length: 6 }, (_, i) => `<input name="comp${i}" placeholder="Competitor ${i + 1} URL">`).join('');
  $('#checks').innerHTML = STATE.agents.map(a => `<label class="check on"><input type="checkbox" name="scope" value="${a.key}" checked><div><b>${a.n}. ${esc(a.name)}</b><span>${esc(a.objective.split('. ')[0].slice(0, 120))}…</span></div></label>`).join('');
  const t = STATE.tunables, f = $('#form');
  for (const k of ['deep_pages', 'inventory_pages', 'competitor_pages', 'mobile_pages', 'responsive_pages']) f[k].value = t[k];
  // Read-only lock: the one option that sends data to the audited site is hidden unless unlocked.
  $('#liveOpt').disabled = STATE.readOnly; $('#liveOpt').textContent = STATE.readOnly ? 'LIVE submission — locked (read-only mode; unlock in Settings)' : 'LIVE — really submit valid test data';
  $('#apifyNote').textContent = STATE.keys.apify.set ? 'JS-rendered pages via Apify (billed to your Apify account)' : 'add an Apify token in Settings to enable';
  f.apify.disabled = !STATE.keys.apify.set; if (!STATE.keys.apify.set) f.apify.checked = false;
  $('#goNote').textContent = STATE.keys.openrouter.bad ? 'The saved OpenRouter key is not an OpenRouter key — fix it in Settings before running an audit.' : STATE.keys.openrouter.set ? '' : 'No OpenRouter key yet — measurements will run; the AI analysis needs the key (Settings).';
  countScope();
}
function countScope() { const n = $$('input[name=scope]:checked').length; $('#scopeCount').textContent = `${n} of ${STATE.agents.length} selected`; $$('.check').forEach(c => c.classList.toggle('on', c.querySelector('input').checked)); }
$('#checks').addEventListener('change', countScope);
$('#allOn').onclick = () => { $$('input[name=scope]').forEach(i => { i.checked = true; }); countScope(); };
$('#allOff').onclick = () => { $$('input[name=scope]').forEach(i => { i.checked = false; }); countScope(); };
$('#form').forms.onchange = () => $('#liveBox').classList.toggle('hidden', $('#form').forms.value !== 'submit');
$('#loadClient').onclick = async () => {
  const list = await api('/api/clients');
  const sel = $('#clientPick');
  if (!list.length) return toast('No saved clients yet');
  sel.innerHTML = '<option value="">Choose a client…</option>' + list.map(c => `<option value="${c.id}">${esc(c.brand)} — ${esc(host(c.url))}</option>`).join('');
  sel.classList.remove('hidden');
  sel.onchange = () => {
    const c = list.find(x => x.id === +sel.value); if (!c) return;
    const f = $('#form'); f.brand.value = c.brand; f.category.value = c.category; f.url.value = c.url; f.dataset.clientId = c.id;
    for (let i = 0; i < 6; i++) f['comp' + i].value = c.competitors[i] || '';
  };
};
$('#form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = {
    client: { id: f.dataset.clientId || null, brand: f.brand.value, category: f.category.value, url: f.url.value, competitors: Array.from({ length: 6 }, (_, i) => f['comp' + i].value).filter(Boolean) },
    scope: $$('input[name=scope]:checked').map(i => i.value),
    options: { deep_pages: f.deep_pages.value, inventory_pages: f.inventory_pages.value, competitor_pages: f.competitor_pages.value, mobile_pages: f.mobile_pages.value,
      speed: f.speed.value, responsive_pages: f.responsive_pages.value, scale: f.scale ? f.scale.value : 'auto',
      language: f.language.value, forms: f.forms.value, apify: f.apify.checked, test_email: f.test_email.value, confirm_live: f.confirm_live.checked }
  };
  $('#go').disabled = true;
  try {
    const r = await api('/api/audits', { method: 'POST', body });
    store.set('client', r.clientId); store.set('audit', r.id);
    toast(`Audit #${r.id} started`);
    show('dash');
  } catch (err) { toast(err.message, true); } finally { $('#go').disabled = false; }
});

// ------------------------------------------------------------- dashboard --
let DASH = { client: null, audit: null, data: null, es: null, poll: null };
async function loadDash() {
  const list = await api('/api/clients');
  $('#dEmpty').classList.toggle('hidden', !!list.length);
  if (!list.length) { $('#dBody').innerHTML = ''; $('#dClient').innerHTML = ''; $('#dAudit').innerHTML = ''; return; }
  const want = +store.get('client') || list[0].id;
  $('#dClient').innerHTML = list.map(c => `<option value="${c.id}" ${c.id === want ? 'selected' : ''}>${esc(c.brand)} — ${esc(host(c.url))} (${c.audits})</option>`).join('');
  await pickClient(+$('#dClient').value);
}
$('#dClient').onchange = () => pickClient(+$('#dClient').value);
$('#dAudit').onchange = () => openAudit(+$('#dAudit').value);
async function pickClient(id) {
  store.set('client', id); DASH.client = id;
  const list = await api(`/api/clients/${id}/audits`);
  const want = list.some(a => a.id === +store.get('audit')) ? +store.get('audit') : (list[0] || {}).id;
  $('#dAudit').innerHTML = list.map(a => `<option value="${a.id}" ${a.id === want ? 'selected' : ''}>#${a.id} · ${fmtTime(a.started_at)} · ${a.status}${a.summary && a.summary.overall != null ? ' · ' + a.summary.overall + '/100' : ''}</option>`).join('');
  if (want) openAudit(want); else { $('#dBody').innerHTML = '<div class="empty">This client has no audits.</div>'; $('#dExport').innerHTML = ''; }
}
async function openAudit(id) {
  store.set('audit', id); DASH.audit = id;
  if (DASH.es) { DASH.es.close(); DASH.es = null; }
  const d = await api(`/api/audits/${id}`);
  DASH.data = d;
  renderAudit(d);
  if (d.running) listen(id);
}
function listen(id) {
  const es = new EventSource(`/api/audits/${id}/events`);
  DASH.es = es;
  es.onmessage = e => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'snapshot') { $('#log') && ($('#log').innerHTML = ev.log.map(logLine).join('')); updateStrip(ev.state); scrollLog(); }
    else if (ev.type === 'log') { const l = $('#log'); if (l) { l.insertAdjacentHTML('beforeend', logLine(ev)); scrollLog(); } }
    else if (ev.type === 'state') { updateStrip(ev.state); if (ev.state.agents && Object.values(ev.state.agents).some(a => a.status === 'done')) debounceReload(); }
    else if (ev.type === 'end') { es.close(); DASH.es = null; setTimeout(() => openAudit(id), 600); refreshState(); }
  };
}
let reloadT;
function debounceReload() {
  clearTimeout(reloadT);
  reloadT = setTimeout(async () => {
    const d = await api(`/api/audits/${DASH.audit}`);
    DASH.data = d;
    const open = $$('details.agent[open]').map(x => x.dataset.key);
    $('#agents').innerHTML = agentsHTML(d);
    open.forEach(k => { const x = $(`details.agent[data-key="${k}"]`); if (x) { x.open = true; } });
    wireAgents();
    $('#headbox').innerHTML = headHTML(d);
  }, 1500);
}
const logLine = l => `<div class="${l.kind || ''}"><time>${String(Math.floor((l.elapsed || 0) / 60)).padStart(2, '0')}:${String((l.elapsed || 0) % 60).padStart(2, '0')}</time>${esc(l.text)}</div>`;
const scrollLog = () => { const l = $('#log'); if (l) l.scrollTop = l.scrollHeight; };
function updateStrip(state) {
  const s = $('#strip'); if (!s || !state) return;
  const ag = state.agents || {};
  s.innerHTML = STATE.agents.filter(a => ag[a.key]).map(a => { const x = ag[a.key]; return `<div class="a ${x.status}"><b>${a.n}. ${esc(a.short)}</b><span class="status st-${x.status}">${x.status === 'done' ? (x.score ?? '✓') : x.status === 'running' ? 'running' : x.status}</span></div>`; }).join('');
  const ph = $('#phase'); if (ph && state.phaseLabel) ph.textContent = state.phase === 'done' ? 'Finished' : state.phaseLabel;
}

function headHTML(d) {
  const a = d.audit, c = d.client, s = a.summary || {}, f = s.findings || {};
  const ov = s.overall;
  return `<div class="head">
    <div class="ring" style="--v:${ov || 0};--c:${ov == null ? '#aab2c5' : ov >= 75 ? 'var(--ok)' : ov >= 50 ? 'var(--med)' : ov >= 25 ? 'var(--high)' : 'var(--crit)'}"><div>${ov ?? '—'}</div></div>
    <div><h1>${esc(c.brand)}</h1><div class="sub">${esc(c.url)} · ${esc(c.category || 'no category')} · audit #${a.id} · ${fmtTime(a.started_at)}</div>
      <div>${(c.competitors || []).map(u => `<span class="comp">${esc(host(u))}</span>`).join('') || '<span class="muted small">no competitors</span>'}</div>
      <div class="counts">${['critical', 'high', 'medium', 'low'].map(k => `<span class="sev ${k}">${f[k] || 0} ${k}</span>`).join('')} <span class="muted small">· ${s.actions || 0} action items · model spend $${(a.cost || 0).toFixed(3)}</span></div></div>
    <div style="text-align:right"><span class="status st-${a.status}">${a.status}</span> <span class="status st-pending">${esc((a.options || {}).speed || 'fast')}</span><div class="muted small" id="phase">${esc(a.phase || '')}</div>${s.timing ? `<div class="muted small">took ${fmtDur(s.timing.total)}${s.timing.brand != null ? ` · pages ready ${fmtDur(s.timing.brand)} · devices ${fmtDur(s.timing.devices || 0)} · all data ${fmtDur(s.timing.data || 0)}` : ''}</div>` : ''}${a.error ? `<div class="small" style="color:var(--bad);max-width:320px">${esc(a.error)}</div>` : ''}</div>
  </div>`;
}
function renderAudit(d) {
  const a = d.audit;
  $('#dExport').innerHTML = `<span class="muted small">Full report:</span><a class="btn" target="_blank" href="/api/audits/${a.id}/report.html">View</a>${['pdf', 'xlsx', 'docx'].map(f => `<a class="btn" href="/api/audits/${a.id}/export?format=${f}">.${f}</a>`).join('')}
    ${d.running ? '' : (() => { const bad = d.results.filter(r => r.status === 'error').length; return bad ? `<button class="btn go" id="reBad" title="Re-run the failed analyses on the stored measurements — nothing is re-crawled">Re-analyse failed (${bad})</button>` : d.results.length ? `<button class="btn" id="reAll" title="Re-run every analysis on the stored measurements — nothing is re-crawled">Re-analyse all</button>` : ''; })()}
    ${d.running ? `<button class="btn danger" id="stopBtn">Stop</button>` : `<button class="btn danger" id="delBtn">Delete audit</button>`}`;
  $('#dBody').innerHTML = `<div class="card"><div class="card-body" id="headbox">${headHTML(d)}</div>
      <div class="card-body" style="padding-top:0">${d.running || a.status !== 'done' ? `<div class="strip" id="strip"></div>` : ''}
      <details ${d.running ? 'open' : ''}><summary class="muted small" style="cursor:pointer;margin-top:10px">Run log</summary><div class="log" id="log">Loading…</div></details></div></div>
    <div id="agents">${agentsHTML(d)}</div>`;
  if (!d.running) api(`/api/audits/${a.id}/log`).then(t => { const l = $('#log'); if (l) { l.innerHTML = String(t).split('\n').filter(Boolean).map(x => `<div class="${/^\[\d+:\d+\] —/.test(x) ? 'phase' : /failed|⚠|unavailable/.test(x) ? 'warn' : ''}">${esc(x)}</div>`).join('') || 'No log.'; } });
  if ($('#strip')) updateStrip({ agents: Object.fromEntries(d.results.map(r => [r.agent, { status: r.status, score: r.score }])) });
  for (const [id, all] of [['reBad', false], ['reAll', true]]) { const b = $('#' + id); if (b) b.onclick = async () => { b.disabled = true; try { const r = await api(`/api/audits/${a.id}/reanalyse`, { method: 'POST', body: { all } }); toast(`Re-analysing ${r.agents} area${r.agents > 1 ? 's' : ''}…`); openAudit(a.id); } catch (e) { toast(e.message, true); b.disabled = false; } }; }
  const stop = $('#stopBtn'); if (stop) stop.onclick = async () => { await api(`/api/audits/${a.id}/stop`, { method: 'POST' }); toast('Stopping…'); };
  const del = $('#delBtn'); if (del) del.onclick = async () => { if (!confirm(`Delete audit #${a.id} and its screenshots? This cannot be undone.`)) return; await api(`/api/audits/${a.id}`, { method: 'DELETE' }); store.set('audit', ''); pickClient(DASH.client); };
  wireAgents();
}

function agentsHTML(d) {
  const byKey = Object.fromEntries(d.results.map(r => [r.agent, r]));
  return STATE.agents.filter(a => byKey[a.key]).map(a => {
    const r = byKey[a.key], x = r.data || {};
    const f = x.findings || [];
    const crit = f.filter(z => z.severity === 'critical').length, high = f.filter(z => z.severity === 'high').length;
    return `<details class="agent" data-key="${a.key}">
      <summary><div class="num">${a.n}</div>
        <div class="sumt"><b>${esc(a.name)}</b><span>${r.status === 'done' ? esc(x.headline || x.summary || '') : r.status === 'error' ? '⚠ ' + esc(r.error) : esc(r.status)}</span></div>
        <div class="small muted" style="text-align:right">${r.status === 'done' ? `${crit ? `<span class="sev critical">${crit}</span> ` : ''}${high ? `<span class="sev high">${high}</span> ` : ''}${f.length} findings` : `<span class="status st-${r.status}">${r.status}</span>`}<br>${esc(x.modelName || '')}</div>
        <div class="score ${scoreClass(r.score)}">${r.score ?? '—'}</div></summary>
      <div class="abody" data-body="${a.key}"></div></details>`;
  }).join('');
}
function wireAgents() {
  $$('details.agent').forEach(det => det.addEventListener('toggle', () => { if (det.open && !det.dataset.rendered) { renderAgent(det.dataset.key); det.dataset.rendered = '1'; } }));
}

const TABS = [['overview', 'Overview'], ['findings', 'Findings'], ['actions', 'Developer actions'], ['load', 'Load analytics'], ['devices', 'Devices'], ['compare', 'Competitors'], ['diagram', 'Diagrams'], ['visual', 'Screenshots'], ['data', 'Measured data'], ['evidence', 'Evidence']];
function renderAgent(key) {
  const r = DASH.data.results.find(x => x.agent === key), x = r.data || {}, box = $(`[data-body="${key}"]`);
  const a = STATE.agents.find(z => z.key === key);
  if (r.status !== 'done') {
    box.innerHTML = r.status === 'error' ? `<p style="color:var(--bad)">${esc(r.error)}</p>${rerunBar(key)}` : `<p class="muted">${esc(r.status)}…</p>`;
    wireBar(box, key); return;
  }
  const has = { load: !!(x.loadAnalytics && x.loadAnalytics.length), devices: !!x.devices, diagram: !!(x.diagrams && (x.diagrams.as_is_mermaid || x.diagrams.to_be_mermaid)), visual: !!x.shots, compare: !!(x.competitor_comparison && (x.competitor_comparison.rows || []).length) || (x.extras && x.extras.section_scores) };
  const tabs = TABS.filter(([k]) => !(k in has) || has[k]);
  box.innerHTML = `<div class="atabs">${tabs.map(([k, n], i) => `<button data-tab="${k}" class="${i ? '' : 'on'}">${n}${k === 'findings' ? ` (${(x.findings || []).length})` : k === 'actions' ? ` (${(x.action_items || []).length})` : ''}</button>`).join('')}</div>
    ${tabs.map(([k], i) => `<div class="apane ${i ? '' : 'on'}" data-pane="${k}"></div>`).join('')}${bar(key)}`;
  const pane = k => box.querySelector(`[data-pane="${k}"]`);
  pane('overview').innerHTML = overviewHTML(x, r, a);
  pane('findings').innerHTML = findingsHTML(x, key);
  pane('actions').innerHTML = actionsHTML(x, key);
  if (pane('compare')) pane('compare').innerHTML = compareHTML(x);
  if (pane('data')) pane('data').innerHTML = dataHTML(x);
  if (pane('visual')) pane('visual').innerHTML = shotsHTML(x);
  if (pane('diagram')) pane('diagram').innerHTML = diagramHTML(x);
  if (pane('load')) pane('load').innerHTML = loadHTML(x);
  if (pane('devices')) pane('devices').innerHTML = devicesHTML(x);
  pane('evidence').innerHTML = `<p class="muted small">${x.evidenceCount} measured facts were given to the agent. Every finding cites these ids; findings citing none were set aside.</p><div class="facts">Loading…</div>`;
  box.querySelector('.atabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    box.querySelectorAll('.atabs button').forEach(z => z.classList.toggle('on', z === b));
    box.querySelectorAll('.apane').forEach(z => z.classList.toggle('on', z.dataset.pane === b.dataset.tab));
    if (b.dataset.tab === 'diagram') renderMermaid(pane('diagram'));
    if (b.dataset.tab === 'evidence' && !pane('evidence').dataset.done) {
      pane('evidence').dataset.done = 1;
      api(`/api/audits/${DASH.audit}/agents/${key}/facts`).then(fs => { pane('evidence').querySelector('.facts').innerHTML = fs.map(f => `<div><b>${f.id}</b> <span class="muted">${esc(f.page)}</span> ${esc(f.text)}</div>`).join(''); });
    }
  });
  pane('findings').addEventListener('click', e => {
    const s = e.target.closest('[data-sev]'); if (s) { pane('findings').querySelectorAll('.finding').forEach(f => { f.style.display = !s.dataset.sev || f.dataset.sev === s.dataset.sev ? '' : 'none'; }); return; }
    const b = e.target.closest('[data-build]'); if (b) openBuilder({ agent: key, findingId: b.dataset.build });
  });
  pane('actions').addEventListener('click', e => { const b = e.target.closest('[data-buildact]'); if (b) openBuilder({ agent: key, actionIndex: +b.dataset.buildact }); });
  wireBar(box, key);
}
const bar = key => `<div class="agentbar"><span class="muted small">This section:</span>${['pdf', 'xlsx', 'docx'].map(f => `<a class="btn" href="/api/audits/${DASH.audit}/export?format=${f}&agent=${key}">.${f}</a>`).join('')}<button class="btn go" data-openbuilder>Open Builder</button>${rerunBar(key, true)}</div>`;
const rerunBar = (key, inline) => `${inline ? '' : '<div class="agentbar">'}<button class="btn" data-rerun="${key}" title="Re-run the analysis on the stored measurements (no re-crawl) — e.g. after switching this agent's model">Re-analyse</button>${inline ? '' : '</div>'}`;
function wireBar(box, key) {
  const rr = box.querySelector('[data-rerun]');
  if (rr) rr.onclick = async () => { try { await api(`/api/audits/${DASH.audit}/rerun`, { method: 'POST', body: { agent: key } }); toast('Re-analysing…'); openAudit(DASH.audit); } catch (e) { toast(e.message, true); } };
  const ob = box.querySelector('[data-openbuilder]'); if (ob) ob.onclick = () => openBuilder({ agent: key });
}

function overviewHTML(x, r, a) {
  return `${x.headline ? `<p class="headline">${esc(x.headline)}</p>` : ''}
    <p>${esc(x.summary || '')}</p>
    <p class="small"><b>Score ${r.score ?? 'n/a'}/100</b> — <span class="muted">${esc(x.scoreNote || '')}</span>${x.score_commentary ? `<br>${esc(x.score_commentary)}` : ''}</p>
    ${x.google_view || x.user_view ? `<div class="views"><div><h4>Google's view</h4>${esc(x.google_view)}</div><div><h4>The user's view</h4>${esc(x.user_view)}</div></div>` : ''}
    ${(x.strengths || []).length ? `<h4>Strengths</h4><ul>${x.strengths.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${extrasHTML(x.extras || {})}
    ${(x.data_gaps || []).length ? `<h4>Data gaps</h4><ul class="small">${x.data_gaps.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${(x.unverified || []).length ? `<details><summary class="small muted">${x.unverified.length} claim(s) set aside as unverified</summary><ul class="small muted">${x.unverified.map(u => `<li>${esc(u.title || u.original || '')} — ${esc(u.reason)}</li>`).join('')}</ul></details>` : ''}
    <p class="muted small">${x.modelName ? `Analysed by ${esc(x.modelName)} · ` : ''}${x.evidenceCount} measured facts${x.usage ? ` · ${(x.usage.in || 0).toLocaleString()} in / ${(x.usage.out || 0).toLocaleString()} out tokens · $${(x.usage.cost || 0).toFixed(4)}` : ''}${x.ms ? ` · ${Math.round(x.ms / 1000)}s` : ''}${x.mode === 'measured-only' ? ' · measured only (no OpenRouter key)' : ''}</p>`;
}
function tableHTML(cols, rows, max = 300) {
  return `<div class="tbl"><table><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, max).map(r => `<tr>${r.map(c => `<td>${/^https?:\/\//.test(String(c)) ? `<a href="${esc(c)}" target="_blank" rel="noopener">${esc(String(c).slice(0, 90))}</a>` : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${rows.length > max ? `<p class="muted small">${rows.length - max} more rows in the .xlsx export.</p>` : ''}`;
}
function extrasHTML(e) {
  let h = '';
  if (Array.isArray(e.corrections) && e.corrections.length) h += `<h4>Corrections (${e.corrections.length})</h4>${tableHTML(['Original', 'Corrected', 'Where', 'Rule / reference'], e.corrections.map(c => [c.original, c.corrected, `${c.page || ''} ${c.source || ''}`, c.rule || c.reference || '']))}`;
  if (Array.isArray(e.cleared_words) && e.cleared_words.length) h += `<details><summary class="small muted">${e.cleared_words.length} words checked and cleared (names, jargon, variants)</summary><p class="small">${e.cleared_words.map(w => `<b>${esc(w.word)}</b> — ${esc(w.reason)}`).join(' · ')}</p></details>`;
  if (Array.isArray(e.journeys) && e.journeys.length) h += `<h4>User journeys</h4>${tableHTML(['Intent', 'As is', 'Clicks', 'Proposed', 'Clicks'], e.journeys.map(j => [j.intent, j.as_is_path, j.clicks_as_is, j.to_be_path, j.clicks_to_be]))}`;
  if (Array.isArray(e.vitals_table) && e.vitals_table.length) h += `<h4>Vitals</h4>${tableHTML(['Metric', 'Field', 'Lab mobile', 'Lab desktop', 'Status', 'Culprit', 'Fix'], e.vitals_table.map(v => [v.metric, v.field, v.lab_mobile, v.lab_desktop, v.status, v.culprit, v.fix]))}`;
  if (Array.isArray(e.budget) && e.budget.length) h += `<h4>Performance budget</h4>${tableHTML(['Metric', 'Current', 'Target', 'Why'], e.budget.map(v => [v.metric, v.current, v.target, v.why]))}`;
  if (Array.isArray(e.form_scorecard) && e.form_scorecard.length) h += `<h4>Form scorecard</h4>${tableHTML(['Page', 'Form', 'Empty', 'Invalid', 'Valid', 'Verdict'], e.form_scorecard.map(v => [v.page, v.form, v.empty, v.invalid, v.valid, v.verdict]))}`;
  if (Array.isArray(e.redirect_map) && e.redirect_map.length) h += `<h4>Redirect map</h4>${tableHTML(['From', 'To', 'Type'], e.redirect_map.map(v => [v.from, v.to, v.type]))}`;
  if (Array.isArray(e.missing_sections) && e.missing_sections.length) h += `<h4>Missing sections</h4>${tableHTML(['Type', 'Used by', 'Recommendation'], e.missing_sections.map(v => [v.type, (v.used_by || []).join(', '), v.recommendation]))}`;
  for (const [k, v] of Object.entries(e)) if (typeof v === 'string' && v) h += `<h4>${esc(k.replace(/_/g, ' '))}</h4><p>${esc(v)}</p>`;
  if (Array.isArray(e.style_notes) && e.style_notes.length) h += `<h4>Style notes</h4><ul>${e.style_notes.map(s => `<li>${esc(s)}</li>`).join('')}</ul>`;
  return h;
}
function findingsHTML(x, key) {
  const f = x.findings || [];
  if (!f.length) return `<p class="muted">${x.mode === 'measured-only' ? 'No AI analysis — see Measured data.' : 'No verified findings.'}</p>`;
  const c = s => f.filter(z => z.severity === s).length;
  return `<div class="filters"><button class="chip" data-sev="">All ${f.length}</button>${['critical', 'high', 'medium', 'low'].filter(c).map(s => `<button class="chip" data-sev="${s}"><span class="sev ${s}">${c(s)}</span> ${s}</button>`).join('')}</div>` +
    f.map(z => `<div class="finding" data-sev="${z.severity}"><div class="t"><span class="sev ${z.severity}">${z.severity}</span><b>${esc(z.id)} — ${esc(z.title)}</b>${z.effort ? `<span class="muted small">effort ${esc(z.effort)}</span>` : ''}<span class="grow"></span>${z.builder_ready ? `<button class="btn go" data-build="${esc(z.id)}">Build fix</button>` : ''}</div>
      <div class="m">${esc((z.pages || []).join(', '))}${z.element ? ' · ' + esc(z.element) : ''} · evidence ${esc((z.evidence_refs || []).join(' '))}</div>
      <p>${esc(z.detail || '')}</p>${z.fix ? `<div class="fix"><b>Fix:</b> ${esc(z.fix)}</div>` : ''}
      <div class="ga"><div><b>Google:</b> ${esc(z.google_impact || '—')}</div><div><b>User:</b> ${esc(z.user_impact || '—')}</div></div></div>`).join('');
}
function actionsHTML(x) {
  const a = x.action_items || [];
  if (!a.length) return '<p class="muted">No action items.</p>';
  return a.map((z, i) => `<div class="act"><div class="pr">${z.priority}</div><div><b>${esc(z.task)}</b><div class="muted small">${esc(z.owner || '')}${(z.finding_ids || []).length ? ' · ' + z.finding_ids.join(', ') : ''}</div>${z.acceptance_criteria ? `<div class="small">✓ ${esc(z.acceptance_criteria)}</div>` : ''}</div><div>${z.builder_ready !== false ? `<button class="btn go" data-buildact="${i}">Build</button>` : ''}</div></div>`).join('');
}
function compareHTML(x) {
  const c = x.competitor_comparison, e = x.extras || {};
  let h = '';
  if (c && (c.rows || []).length) h += tableHTML(c.columns || [], c.rows) + (c.verdict ? `<p><b>${esc(c.verdict)}</b></p>` : '');
  if (Array.isArray(e.section_scores) && e.section_scores.length) {
    h += `<h4>Section scores (0–10 per criterion, /50)</h4>${tableHTML(['Section', 'Site', 'Heading', 'Clarity', 'Relevance', 'Hierarchy', 'Persuasion', 'CTA', 'Total', 'Note'], e.section_scores.map(s => [s.section_type, s.site, s.heading || '', s.clarity, s.relevance, s.hierarchy, s.persuasion, s.cta, s.total, s.note || '']))}`;
  }
  return h || '<p class="muted">No competitor data.</p>';
}
function dataHTML(x) {
  return (x.tables || []).map(t => `<h4>${esc(t.name)} <span class="muted small">(${t.rows.length} rows)</span></h4>${tableHTML(t.columns, t.rows)}`).join('') || '<p class="muted">No tables.</p>';
}
function shotsHTML(x) {
  const s = x.shots, img = (f, cap) => f ? `<figure><img loading="lazy" src="/api/audits/${DASH.audit}/file/${esc(f)}"><figcaption>${esc(cap)}</figcaption></figure>` : '';
  let h = '';
  if ((s.issues || []).length) h += `<h4>The elements behind the findings</h4><div class="shots">${s.issues.map(z => img(z.file, z.caption)).join('')}</div>`;
  if (s.header || s.footer) h += `<div class="shots">${img(s.header, 'Desktop header')}${img(s.mobileHeader, 'Phone header')}${img(s.footer, 'Footer')}</div>`;
  if (s.brand) {
    h += `<h4>Brand home page sections</h4><div class="shots">${s.brand.map(z => img(z.file, `${z.i + 1}. ${z.kind}`)).join('')}</div>`;
    for (const c of s.competitors || []) h += `<h4>${esc(c.site)}</h4><div class="shots">${(c.sections || []).map(z => img(z.file, `${z.i + 1}. ${z.kind}`)).join('') || '<p class="muted small">no screenshots</p>'}</div>`;
  }
  return h || '<p class="muted">No screenshots.</p>';
}
const fmtDur = sec => sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`;
const kbs = b => b == null ? '—' : b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : Math.round(b / 1024) + ' KB';
const msf = v => v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms';
const BANDS = { LCP: [2500, 4000], FCP: [1800, 3000], TBT: [200, 600], CLS: [0.1, 0.25], SI: [3400, 5800], TTI: [3800, 7300], TTFB: [800, 1800] };
const bandCol = (k, v) => v == null || !BANDS[k] ? '#aab2c5' : v <= BANDS[k][0] ? 'var(--ok)' : v <= BANDS[k][1] ? 'var(--med)' : 'var(--crit)';
const scoreCol = v => v == null ? '#aab2c5' : v >= 90 ? 'var(--ok)' : v >= 50 ? 'var(--med)' : 'var(--crit)';
function loadHTML(x) {
  const la = x.loadAnalytics || [];
  const byPage = {};
  la.forEach(r => { (byPage[r.url] = byPage[r.url] || {})[r.strategy] = r; });
  return `<p class="muted small">Source: <b>${esc((la[0] || {}).source || '')}</b>${/Lighthouse/.test((la[0] || {}).source || '') ? ' — the engine PageSpeed Insights runs, here on this machine. Add a free PageSpeed key in Settings for Google-side runs of every page plus real-user field data.' : ''}</p>` +
    Object.entries(byPage).map(([url, st]) => `<div class="loadpage"><h4>${esc(url)}</h4><div class="loadgrid">${['mobile', 'desktop'].filter(k => st[k]).map(k => { const r = st[k];
      const tot = (r.resources.find(i => i.type === 'total') || {}).bytes || 1;
      return `<div class="loadcard"><div class="row gap wrap"><b style="text-transform:capitalize">${k}</b><span class="grow"></span>${['performance', 'accessibility', 'best-practices', 'seo'].map(c => `<span class="gauge" style="--c:${scoreCol(r.scores[c])}" title="${c}">${r.scores[c] ?? '—'}<small>${c === 'best-practices' ? 'best pr.' : c.slice(0, 6)}</small></span>`).join('')}</div>
        <div class="metrics">${['FCP', 'LCP', 'TBT', 'CLS', 'SI', 'TTI', 'TTFB'].map(m => `<div><small>${m === 'SI' ? 'Speed Index' : m === 'TTFB' ? 'Server' : m}</small><b style="color:${bandCol(m, r.lab[m])}">${m === 'CLS' ? (r.lab[m] != null ? (+r.lab[m]).toFixed(3) : '—') : msf(r.lab[m])}</b></div>`).join('')}</div>
        <div class="small muted" style="margin:6px 0 2px">Page weight by type</div>${r.resources.filter(i => i.type !== 'total' && i.bytes > 0).sort((a, b) => b.bytes - a.bytes).map(i => `<div class="bar"><span>${esc(i.label)} · ${i.requests}</span><i style="width:${Math.max(2, 100 * i.bytes / tot)}%"></i><em>${kbs(i.bytes)}</em></div>`).join('')}
        ${r.opportunities.length ? `<div class="small muted" style="margin:8px 0 2px">Biggest opportunities</div><ul class="small opp">${r.opportunities.map(o => `<li>${esc(o.title)} <b>${o.ms ? '~' + msf(o.ms) : ''}${o.bytes ? ' ' + kbs(o.bytes) : ''}</b></li>`).join('')}</ul>` : ''}
        ${r.heaviest.length ? `<details><summary class="small muted">Heaviest requests</summary>${tableHTML(['URL', 'Type', 'Size', 'Start', 'End'], r.heaviest.map(h => [h.url, h.type, kbs(h.bytes), msf(h.start), msf(h.end)]))}</details>` : ''}
        ${r.mainThread.length ? `<details><summary class="small muted">Main-thread work · third parties</summary><p class="small">${r.mainThread.map(m => `${esc(m.label)} ${msf(m.ms)}`).join(' · ')}</p><p class="small">${r.thirdParty.map(t => `${esc(t.entity)} ${kbs(t.bytes)}${t.blocking ? ' / ' + msf(t.blocking) + ' blocking' : ''}`).join(' · ') || 'no third parties'}</p></details>` : ''}
      </div>`; }).join('')}</div></div>`).join('');
}
function devicesHTML(x) {
  const D = x.devices; if (!D) return '<p class="muted">No device data.</p>';
  const cell = (dv, pi) => D.cells.find(c => c.device === dv.id && c.pi === pi) || {};
  return `<p class="muted small">Every page on every device. Click a screenshot to open it full size. A red border means at least one issue — hover for the details. Apple devices are emulated in Chrome (exact viewport, touch input and Safari identity; Safari's own engine is not run).</p>
    <div class="devwrap"><table class="devtbl"><thead><tr><th>Page</th>${D.devices.map(d => `<th><div>${esc(d.label)}</div><small>${esc(d.group)}</small></th>`).join('')}</tr></thead><tbody>
    ${D.pages.map((u, pi) => `<tr><td class="pg">${esc(u.replace(/^https?:\/\/[^/]+/, '') || '/')}</td>${D.devices.map(d => { const c = cell(d, pi);
      return `<td>${c.shot ? `<a href="/api/audits/${DASH.audit}/file/${esc(c.shot)}" target="_blank" title="${esc(c.issues || 'OK')}"><img loading="lazy" class="${c.issues && c.issues !== 'OK' ? 'bad' : 'ok'}" src="/api/audits/${DASH.audit}/file/${esc(c.shot)}"></a>` : '<span class="muted small">—</span>'}${c.issues && c.issues !== 'OK' ? `<div class="iss">${esc(c.issues.slice(0, 90))}</div>` : ''}</td>`; }).join('')}</tr>`).join('')}
    </tbody></table></div>`;
}
function diagramHTML(x) {
  const d = x.diagrams || {};
  return `<div class="diag">${d.as_is_mermaid ? `<div><h4>As is — from the user's point of view</h4><div class="mermaidbox"><pre class="mermaid">${esc(d.as_is_mermaid)}</pre></div></div>` : ''}${d.to_be_mermaid ? `<div><h4>Proposed</h4><div class="mermaidbox"><pre class="mermaid">${esc(d.to_be_mermaid)}</pre></div></div>` : ''}</div>${d.explanation ? `<p>${esc(d.explanation)}</p>` : ''}`;
}
async function renderMermaid(el) {
  if (!window.mermaid || el.dataset.drawn) return;
  el.dataset.drawn = 1;
  try { window.mermaid.initialize({ startOnLoad: false, securityLevel: 'loose', theme: 'neutral', flowchart: { useMaxWidth: true } }); await window.mermaid.run({ nodes: el.querySelectorAll('pre.mermaid') }); }
  catch (e) { el.insertAdjacentHTML('beforeend', `<p class="muted small">Diagram could not be drawn (${esc(e.message || e)}) — the Mermaid source is in the export.</p>`); }
}

// ---------------------------------------------------------------- builder --
let BUILD = { es: null };
function openBuilder(pre) { show('builder'); loadBuilder(pre); }
async function loadBuilder(pre = {}) {
  const cid = DASH.client || +store.get('client');
  const list = cid ? await api(`/api/clients/${cid}/audits`) : await api('/api/audits');
  const done = list.filter(a => a.status === 'done' || a.status === 'stopped' || a.status === 'error');
  $('#bAudit').innerHTML = done.map(a => `<option value="${a.id}" ${a.id === (DASH.audit || +store.get('audit')) ? 'selected' : ''}>#${a.id} · ${a.brand ? esc(a.brand) + ' · ' : ''}${fmtTime(a.started_at)} · ${a.status}</option>`).join('') || '<option value="">No finished audits yet</option>';
  await fillBuilderFindings(pre);
  if (cid) api(`/api/clients/${cid}/builds`).then(bs => { $('#bList').innerHTML = bs.length ? bs.map(b => `<div class="act" style="grid-template-columns:1fr auto"><div><b>#${b.id}</b> ${esc(b.request.slice(0, 140))}<div class="muted small">${fmtTime(b.created_at)} · ${esc(b.status)}${b.agent ? ' · ' + esc(b.agent) : ''}</div></div><div><button class="btn" data-showbuild="${b.id}">Open</button></div></div>`).join('') : 'None yet.'; });
}
$('#bList').addEventListener('click', e => { const b = e.target.closest('[data-showbuild]'); if (b) showBuild(+b.dataset.showbuild); });
$('#bAudit').onchange = () => fillBuilderFindings({});
async function fillBuilderFindings(pre) {
  const id = +$('#bAudit').value; if (!id) return;
  const d = await api(`/api/audits/${id}`);
  const opts = ['<option value="">— free request —</option>'];
  for (const r of d.results.filter(r => r.status === 'done')) {
    const a = STATE.agents.find(z => z.key === r.agent);
    const fs = ((r.data || {}).findings || []), acts = ((r.data || {}).action_items || []);
    if (!fs.length && !acts.length) continue;
    opts.push(`<optgroup label="${a.n}. ${esc(a.name)}">` + fs.map(f => `<option value="f|${r.agent}|${esc(f.id)}">${esc(f.id)} [${f.severity}] ${esc(f.title.slice(0, 90))}</option>`).join('') + acts.map((x, i) => `<option value="a|${r.agent}|${i}">Action ${x.priority}: ${esc(x.task.slice(0, 90))}</option>`).join('') + '</optgroup>');
  }
  $('#bFinding').innerHTML = opts.join('');
  const urls = new Set([d.client.url]);
  d.results.forEach(r => ((r.data || {}).findings || []).forEach(f => (f.pages || []).forEach(p => urls.add(/^https?:/.test(p) ? p : new URL(p, d.client.url).toString()))));
  $('#bPage').innerHTML = [...urls].slice(0, 80).map(u => `<option>${esc(u)}</option>`).join('');
  if (pre.agent && (pre.findingId || pre.actionIndex != null)) {
    $('#bFinding').value = pre.findingId ? `f|${pre.agent}|${pre.findingId}` : `a|${pre.agent}|${pre.actionIndex}`;
    syncFindingRequest(d);
  } else if (pre.agent) $('#bRequest').value = '';
  $('#bFinding').onchange = () => syncFindingRequest(d);
}
function syncFindingRequest(d) {
  const [t, agent, id] = ($('#bFinding').value || '').split('|');
  if (!t) return;
  const r = d.results.find(x => x.agent === agent), x = r.data || {};
  if (t === 'f') { const f = x.findings.find(z => z.id === id); $('#bRequest').value = `${f.title}. ${f.fix || ''}`; if (f.pages && f.pages[0]) { const u = /^https?:/.test(f.pages[0]) ? f.pages[0] : new URL(f.pages[0], d.client.url).toString(); if ([...$('#bPage').options].some(o => o.value === u)) $('#bPage').value = u; } }
  else { const a = x.action_items[+id]; $('#bRequest').value = `${a.task}${a.acceptance_criteria ? ' — done when: ' + a.acceptance_criteria : ''}`; }
}
$('#bGo').onclick = async () => {
  const auditId = +$('#bAudit').value;
  if (!auditId) return toast('Finish an audit first — the Builder works from its measurements', true);
  const [t, agent, id] = ($('#bFinding').value || '').split('|');
  const files = [];
  for (const f of $('#bFiles').files) { if (f.size > 400000) { toast(`${f.name} is over 400 KB — skipped`, true); continue; } files.push({ name: f.name, content: await f.text() }); }
  const paste = $('#bPaste').value.trim();
  if (paste) { const first = paste.split('\n')[0]; const m = first.match(/^\s*(?:\/\/|#|<!--|\/\*)\s*([\w./-]+\.\w+)/); files.push({ name: m ? m[1] : 'pasted-source.txt', content: paste }); }
  $('#bGo').disabled = true;
  try {
    const r = await api('/api/builder', { method: 'POST', body: { auditId, agent: agent || '', findingId: t === 'f' ? id : null, actionIndex: t === 'a' ? +id : null, request: $('#bRequest').value, targetUrl: $('#bPage').value, files } });
    $('#bOut').innerHTML = `<div class="card"><div class="card-body"><h3>Builder #${r.id} is working…</h3><div class="log" id="blog"></div></div></div>`;
    const es = new EventSource(`/api/builds/${r.id}/events`); BUILD.es = es;
    es.onmessage = e => { const ev = JSON.parse(e.data); const l = $('#blog'); if (ev.type === 'log' && l) { l.insertAdjacentHTML('beforeend', logLine(ev)); l.scrollTop = l.scrollHeight; } if (ev.type === 'snapshot' && l) l.innerHTML = ev.log.map(logLine).join(''); if (ev.type === 'end') { es.close(); setTimeout(() => showBuild(r.id), 400); } };
  } catch (e) { toast(e.message, true); } finally { $('#bGo').disabled = false; }
};
async function showBuild(id) {
  const b = await api(`/api/builds/${id}`);
  if (b.status === 'error') { $('#bOut').innerHTML = `<div class="card"><div class="card-body"><h3>Builder #${b.id} failed</h3><p style="color:var(--bad)">${esc(b.error)}</p></div></div>`; return; }
  if (b.status !== 'done') { $('#bOut').innerHTML = `<div class="card"><div class="card-body">Builder #${b.id} is ${esc(b.status)}…</div></div>`; return; }
  const o = b.output || {};
  const badge = (ok, t) => `<span class="badge ${ok === true ? 'ok' : ok === false ? 'no' : 'na'}">${esc(t)}</span>`;
  const code = (label, txt) => txt ? `<div class="small"><b>${label}</b></div><pre class="code"><button class="copy">Copy</button>${esc(txt)}</pre>` : '';
  $('#bOut').innerHTML = `<div class="card"><div class="card-body">
    <div class="row gap wrap"><h3 class="grow" style="margin:0">Builder #${b.id} — ${esc(o.summary || b.request)}</h3>${['pdf', 'xlsx', 'docx'].map(f => `<a class="btn" href="/api/builds/${b.id}/export?format=${f}">.${f}</a>`).join('')}</div>
    <p class="small muted">${esc(o.modelName || b.model)} · page ${esc(o.pageUrl || b.target_url)} · style measured from ${esc((o.profile || {}).sourceOfStyle || '')} · ${o.validated ? badge(true, 'all automated checks passed') : badge(false, 'some checks failed — read below')}</p>
    ${o.platform ? `<p><b>Platform:</b> ${esc(o.platform)}</p>` : ''}
    ${(o.assumptions || []).length ? `<div class="note"><b>Confirm before applying:</b><ul>${o.assumptions.map(a => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}
    ${(o.changes || []).map((c, i) => { const v = (o.validation || [])[i] || {}; return `<div class="change"><div class="ch"><b>${i + 1}. ${esc(c.file)}</b><span class="muted small">${esc(c.language || '')} · ${esc(c.position || c.action || '')}</span><span class="grow"></span>
        ${v.syntax ? badge(v.syntax.ok, (v.syntax.ok ? '✓ ' : '✗ ') + v.syntax.level + (v.syntax.error ? ': ' + v.syntax.error : '')) : ''}
        ${v.anchor ? (v.anchor.found === true ? badge(true, `anchor found${v.anchor.in ? ' in ' + v.anchor.in.slice(0, 50) : ''}`) : v.anchor.found === false ? badge(false, 'anchor NOT found in the source') : v.anchor.note ? badge(null, v.anchor.note) : '') : ''}</div>
        <div class="cb"><p class="small"><b>Where:</b> ${esc(c.locate || '')}</p>${code('Find this', c.anchor)}${code('Replace this', c.before)}${code(c.before ? 'With this' : 'Add this', c.after)}${c.why ? `<p class="small">${esc(c.why)}</p>` : ''}</div></div>`; }).join('')}
    ${[['integration_steps', 'How to integrate'], ['testing_steps', 'How to test'], ['rollback', 'Rollback'], ['risks', 'Risks']].map(([k, t]) => (o[k] || []).length ? `<h4>${t}</h4><ol class="steps">${o[k].map(s => `<li>${esc(String(s).replace(/^\d+\.\s*/, ''))}</li>`).join('')}</ol>` : '').join('')}
  </div></div>`;
  $$('#bOut .copy').forEach(btn => btn.onclick = () => { navigator.clipboard.writeText(btn.parentElement.textContent.replace(/^Copy/, '')).then(() => toast('Copied')); });
}

// ----------------------------------------------------------------- models --
async function loadModels() {
  const d = await api('/api/models');
  const c = d.catalogue;
  $('#mStatus').innerHTML = `${c.count} open-weight models eligible (${c.source}${c.fetchedAt ? `, fetched ${new Date(c.fetchedAt).toLocaleString()}` : ''}${c.scanned ? `, ${c.scanned} scanned` : ''}). Each agent is offered the eight best for its job — ranked on the Artificial Analysis intelligence / coding / agentic indices OpenRouter publishes, context, output ceiling and price — at most two per lab. ${c.error ? `<span style="color:var(--bad)">Last refresh error: ${esc(c.error)}</span>` : ''}`;
  $('#mGrid').innerHTML = d.agents.map(a => `<div class="mcard"><div class="row gap"><h4 class="grow">${esc(a.name)}</h4><span class="p">${esc(a.profile)}</span></div>
    <p class="small muted" style="margin:4px 0">${a.overridden ? `<b>Your choice is used in both modes.</b>` : `Fast mode: <b>${esc((a.roster.find(m => m.id === a.fast) || { name: a.fast }).name)}</b> · Thorough mode: <b>${esc((a.roster.find(m => m.id === a.default) || { name: a.default }).name)}</b>`}</p>
    <select data-agent="${a.key}"><option value="">Automatic (per mode)</option>${a.roster.map(m => `<option value="${esc(m.id)}" ${a.overridden && m.id === a.selected ? 'selected' : ''}>${m.rank}. ${esc(m.name)} — ${esc(m.vendor)} · $${m.runUsd}/run</option>`).join('')}</select>
    <ol>${a.roster.map(m => `<li class="${m.id === a.selected ? 'sel' : ''}">${esc(m.name)} <span class="x">${esc(m.id)} · score ${m.score}${m.intel ? ' · intel ' + m.intel : ''}${m.code ? ' · code ' + m.code : ''} · ${(m.context / 1000).toFixed(0)}k ctx${m.vision ? ' · vision' : ''}</span></li>`).join('')}</ol></div>`).join('');
}
$('#mGrid').addEventListener('change', async e => { const s = e.target.closest('select[data-agent]'); if (!s) return; try { await api('/api/models', { method: 'POST', body: { agent: s.dataset.agent, model: s.value } }); toast('Saved'); loadModels(); } catch (err) { toast(err.message, true); } });
$('#mRefresh').onclick = async () => { $('#mRefresh').disabled = true; try { const r = await api('/api/models/refresh', { method: 'POST' }); toast(r.refresh.ok ? `${r.refresh.count} open-weight models` : r.refresh.error, !r.refresh.ok); loadModels(); refreshState(); } finally { $('#mRefresh').disabled = false; } };

// --------------------------------------------------------------- settings --
const KEYS = [
  ['openrouter_key', 'OpenRouter API key', 'openrouter', 'Runs every agent, the OCR reader and the Builder. openrouter.ai/keys'],
  ['apify_token', 'Apify API token', 'apify', 'Cloud browser crawl for JavaScript-rendered sites. console.apify.com → Integrations'],
  ['psi_key', 'Google PageSpeed Insights key', 'psi', 'Free. Google Cloud → APIs → PageSpeed Insights API → Credentials. Needed for Google field data (CrUX) — the keyless quota is exhausted.'],
  ['mw_key', 'Merriam-Webster Collegiate key', 'mw', 'Optional. dictionaryapi.com — adds Webster as a spelling reference.'],
  ['mw_thesaurus_key', 'Merriam-Webster Thesaurus key', 'mwThesaurus', 'Optional. The second key dictionaryapi.com issues — synonyms for flagged wording.'],
  ['languagetool_user', 'LanguageTool Premium username (email)', 'languagetool', 'Optional — lifts the free API\'s 20-requests-a-minute limit.'],
  ['languagetool_key', 'LanguageTool Premium API key', 'languagetool', '']
];
async function loadSettings() {
  await refreshState();
  const k = STATE.keys;
  const sib = STATE.siblings;
  const missing = Object.keys(sib).filter(x => !k[x === 'openrouter_key' ? 'openrouter' : 'apify'].set);
  const box = $('#sibling');
  box.classList.toggle('hidden', !missing.length);
  if (missing.length) { box.innerHTML = `Your other fourdm apps already hold ${missing.map(x => x === 'openrouter_key' ? `an OpenRouter key (${esc(sib[x])})` : `an Apify token (${esc(sib[x])})`).join(' and ')}. <button class="btn go" id="imp">Import into WebTester+</button>`; $('#imp').onclick = async () => { const r = await api('/api/settings/import-siblings', { method: 'POST' }); toast(r.imported.length ? `Imported ${r.imported.map(x => x.key).join(', ')}` : 'Nothing to import'); loadSettings(); }; }
  // autocomplete="new-password" + the password-manager opt-outs: a browser that
  // has saved one of these keys must not paste it into every box on the page.
  $('#keys').innerHTML = KEYS.map(([id, label, s, hint]) => `<label>${esc(label)} <span class="badge" data-badge="${id}"></span><input type="${id === 'languagetool_user' ? 'email' : 'password'}" data-key="${id}" name="wt-${id}-${Date.now()}" autocomplete="${id === 'languagetool_user' ? 'off' : 'new-password'}" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" placeholder="paste here">${hint ? `<span class="muted small" style="font-weight:400">${esc(hint)}</span>` : ''}<span class="small kerr" data-err="${id}"></span></label>`).join('');
  verifyKeys();
  const T = { responsive_pages: 'Pages on all devices', deep_pages: 'Pages to deep-test', inventory_pages: 'Pages to inventory', competitor_pages: 'Pages per competitor', mobile_pages: 'Phone-profile pages', coverage_pages: 'Code-coverage pages', link_limit: 'Links to check', agent_width: 'Agents in parallel', psi_pages: 'PageSpeed pages', ocr_images: 'Images to OCR', agent_budget_minutes: 'Minutes per agent', sweep_pages: 'Pages in the site sweep', sweep_minutes: 'Sweep minutes (fast)' };
  $('#tunables').innerHTML = Object.entries(STATE.tunables).map(([key, v]) => `<label>${esc(T[key] || key)}<input type="number" data-tun="${key}" value="${v}" min="1"></label>`).join('');
  $$('.unlockBox').forEach(x => x.remove());          // re-rendered on every load — never stack copies
  $('#tunables').insertAdjacentHTML('afterend', `<label class="warnbox unlockBox" style="margin-top:12px"><span><input type="checkbox" id="allowPrivate" ${STATE.allowPrivate ? 'checked' : ''}> Allow auditing private addresses (localhost, 192.168.x, 10.x — for a local development site). Off = WebTester+ refuses internal and cloud-metadata addresses, even through redirects.</span></label>
    <label class="unlockBox" style="display:block;margin-top:10px">Delete screenshots of audits older than <input type="number" id="retention" min="0" style="width:70px" value="${STATE.retentionDays || 0}"> days (0 = keep all; findings and exports are kept)</label>`);
  $('#tunables').insertAdjacentHTML('afterend', `<label class="warnbox unlockBox" style="margin-top:12px"><span><input type="checkbox" id="unlockLive" ${STATE.readOnly ? '' : 'checked'}> Allow LIVE form submission (off = read-only lock: WebTester+ never sends data to, or changes anything on, the sites it audits)</span></label>`);
  const s = STATE.selenium;
  $('#sys').innerHTML = `Selenium: ${s.ok ? `${esc(s.python)} · selenium ${esc(s.selenium)} · ${esc(s.arch || '')}${s.translated ? ' <b style="color:var(--bad)">UNDER ROSETTA — ' + esc(s.warning || '') + '</b>' : ' (native)'}` : esc(s.error || 'checking…')}<br>Performance source: ${STATE.keys.psi.set ? 'Google PageSpeed Insights (with real-user field data)' : STATE.lighthouse ? 'local Lighthouse (add a PageSpeed key for Google-side runs + field data)' : 'none'}<br>Model catalogue: ${STATE.catalogue.count} models · ${esc(STATE.catalogue.source)}<br>Disk free: ${STATE.diskFreeGb != null ? STATE.diskFreeGb + ' GB' : 'unknown'}${STATE.auth ? ' · access token required' : ''}<br>Credential precedence: this app's settings → ~/.config/fourdm/connectors.json → environment variables.`;
}
// Live check of every saved key: verified / rejected (with the reason) / unchecked.
async function verifyKeys() {
  $$('[data-badge]').forEach(b => { const on = KEYS.find(x => x[0] === b.dataset.badge); const st = on && STATE.keys[on[2]]; b.className = 'badge'; b.textContent = st && st.set ? 'checking…' : ''; });
  let v;
  try { v = await api('/api/settings/verify'); } catch { return; }
  for (const [id, r] of Object.entries(v)) {
    const b = $(`[data-badge="${id}"]`), inp = $(`input[data-key="${id}"]`), err = $(`[data-err="${id}"]`);
    if (!b) continue;
    b.className = 'badge' + (r.ok === true ? ' ok' : r.ok === false ? ' bad' : '');
    b.textContent = !r.set ? '' : r.ok === true ? `✓ verified · ${r.source}` : r.ok === false ? '✗ not working' : `set · ${r.source}`;
    if (inp) inp.placeholder = r.set ? (r.ok === false ? 'paste the correct key here' : '•••••••• (leave blank to keep)') : 'paste here';
    if (err) err.textContent = r.ok === false ? r.message : '';
  }
  const or = v.openrouter_key || {};
  const box = $('#sibling');
  if (or.ok === false && STATE.siblings.openrouter_key) {
    box.classList.remove('hidden');
    box.innerHTML = `The saved OpenRouter key is not working. ${esc(STATE.siblings.openrouter_key)} holds a working-format OpenRouter key. <button class="btn go" id="imp2">Use that key</button>`;
    $('#imp2').onclick = async () => { const r = await api('/api/settings/import-siblings', { method: 'POST' }); toast(r.imported.length ? `Imported ${r.imported.map(x => x.key).join(', ')}` : 'Nothing to import'); loadSettings(); };
  }
}
$('#sSave').onclick = async () => {
  const body = {};
  $$('#keys input[data-key]').forEach(i => { if (i.value.trim()) body[i.dataset.key] = i.value.trim(); });
  $$('#tunables input[data-tun]').forEach(i => { body[i.dataset.tun] = i.value; });
  const ul = $('#unlockLive'); if (ul) body.allow_live_forms = ul.checked;
  const ap = $('#allowPrivate'); if (ap) body.allow_private = ap.checked;
  const rt = $('#retention'); if (rt) body.retention_days = Number(rt.value) || 0;
  $$('[data-err]').forEach(e => { e.textContent = ''; });
  const btn = $('#sSave'); btn.disabled = true; $('#sNote').textContent = Object.keys(body).some(k => KEYS.some(x => x[0] === k)) ? 'Checking the keys with each provider…' : '';
  try {
    const r = await api('/api/settings', { method: 'POST', body });
    const warn = Object.entries(r.warnings || {});
    toast(warn.length ? `Saved — but ${warn.map(([k, m]) => `${k}: ${m}`).join('; ')}` : r.saved && r.saved.length ? `Saved and verified: ${r.saved.length} key${r.saved.length > 1 ? 's' : ''}` : 'Settings saved', warn.length > 0);
    loadSettings();
  } catch (e) {
    // Nothing was saved: keep what was typed, and say which box is wrong.
    for (const [id, msg] of Object.entries((e.data && e.data.fields) || {})) { const x = $(`[data-err="${id}"]`); if (x) x.textContent = msg; }
    toast('Not saved — ' + e.message.split('\n')[0], true);
  } finally { btn.disabled = false; $('#sNote').textContent = ''; }
};

// ------------------------------------------------------------------- boot --
(async () => {
  try {
    await refreshState();
    buildForm();
    const v = store.get('view');
    if (v && v !== 'new') show(v);
    setInterval(refreshState, 15000);
  } catch (e) { toast('Could not reach the WebTester+ server: ' + e.message, true); }
})();
