/* ============ SEO Avatar — SPA controller ============ */
'use strict';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = {
  async req(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  },
  get: url => api.req('GET', url),
  post: (url, b) => api.req('POST', url, b),
  put: (url, b) => api.req('PUT', url, b),
  del: (url, b) => api.req('DELETE', url, b)
};

const state = {
  projectId: Number(localStorage.getItem('seoavatar_project')) || null,
  keywords: [],
  clusters: [],
  narratives: [],
  discoveryTab: 'all',
  selectionTab: 'all',
  stage: 'input'
};

const TYPE_LABEL = { primary: 'Primary', secondary: 'Secondary', related: 'Related', longtail: 'Long tail', competitor: 'Competitor', ai: 'AI optimization' };
const STEP_ORDER = ['input', 'discovery', 'selection', 'clusters', 'narratives', 'contentplan'];
const STEP_OF = { library: 'contentplan' };   // screens that share a nav step
const fmt = n => (n ?? 0).toLocaleString('en-US');

/* ============ Screen management ============ */
function show(name) {
  $$('.screen').forEach(s => s.classList.remove('active'));
  $(`#screen-${name}`).classList.add('active');
  if (name !== 'progress') state.stage = name;
  const navName = STEP_OF[name === 'progress' ? state.stage : name] || (name === 'progress' ? state.stage : name);
  const cur = STEP_ORDER.indexOf(navName);
  $$('#stepnav .step').forEach((el, i) => {
    el.classList.toggle('current', i === cur);
    el.classList.toggle('done', i < cur);
    el.disabled = i > cur;
  });
  window.scrollTo({ top: 0 });
}
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ============ Splash (3 seconds, then Screen 2) ============ */
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    const sp = $('#screen-splash');
    sp.classList.add('leaving');
    setTimeout(async () => {
      sp.classList.remove('active');
      $('#appbar').classList.remove('hidden');
      $('#app').classList.remove('hidden');
      await restoreSession();
    }, 520);
  }, 3000);
  initForm(); initSettings(); initTables(); initNav();
  refreshHealth();
});

async function restoreSession() {
  if (state.projectId) {
    try {
      const p = await api.get(`/api/projects/${state.projectId}`);
      if (p && p.stage && p.stage !== 'input') {
        state.project = p;
        await loadKeywords();
        if (p.stage === 'discovery') return renderDiscovery(), show('discovery');
        if (p.stage === 'selection') return renderSelection(), show('selection');
        if (p.stage === 'clusters') { await loadClusters(); return renderClusters(), show('clusters'); }
        if (p.stage === 'narratives') { await loadClusters(); await loadNarratives(); return renderNarratives(), show('narratives'); }
        if (p.stage === 'content') { await loadOutputs(); return renderLibrary(), show('library'); }
      }
    } catch { /* stale session */ }
  }
  show('input');
}

async function refreshHealth() {
  try {
    const h = await api.get('/api/health');
    const pill = $('#pill-dfs');
    pill.classList.toggle('on', h.dataforseo === 'connected');
    pill.textContent = h.dataforseo === 'connected' ? 'DataForSEO ●' : 'Demo data';
    pill.title = `DataForSEO: ${h.dataforseo} · Claude: ${h.claude}`;
  } catch { }
}

/* ============ Screen 2 · Brief form ============ */
function competitorInput(v = '') {
  const i = document.createElement('input');
  i.placeholder = 'Competitor brand or URL'; i.value = v; i.className = 'comp';
  return i;
}
function initForm() {
  const box = $('#competitors');
  for (let i = 0; i < 6; i++) box.appendChild(competitorInput());
  $('#add-competitor').onclick = () => box.appendChild(competitorInput());

  $('#brief-form').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#form-error'); err.textContent = '';
    const comps = $$('#competitors .comp').map(i => i.value.trim()).filter(Boolean);
    const body = {
      brand: $('#f-brand').value, category: $('#f-category').value, url: $('#f-url').value,
      country: $('#f-country').value, keyword_target: $('#f-target').value, objective: $('#f-objective').value,
      competitors: comps
    };
    for (const [k, label] of [['brand','Brand'],['category','Brand category'],['url','Brand URL'],['country','Country'],['keyword_target','Keyword target'],['objective','Objective']])
      if (!String(body[k]).trim()) { err.textContent = `${label} is required.`; return; }
    try {
      $('#btn-build').disabled = true;
      const { id } = await api.post('/api/projects', body);
      state.projectId = id;
      localStorage.setItem('seoavatar_project', id);
      state.project = await api.get(`/api/projects/${id}`);
      await runAgent('discover', 'Building Your Keyword Universe',
        'The best possible keyword list is being worked on — the discovery agent is mining primary, secondary, related, long-tail, competitor and AI-optimization keywords…');
      await loadKeywords();
      renderDiscovery(); show('discovery');
    } catch (ex) { err.textContent = ex.message; }
    finally { $('#btn-build').disabled = false; }
  };
}

/* ============ Agent job runner with progress screen ============ */
async function runAgent(action, title, subtitle) {
  show('progress');
  $('#progress-title').textContent = title;
  $('#progress-message').textContent = subtitle;
  $('#progress-fill').style.width = '2%'; $('#progress-pct').textContent = '2';
  const { job } = await api.post(`/api/projects/${state.projectId}/${action}`);
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const j = await api.get(`/api/jobs/${job}`);
        $('#progress-fill').style.width = `${Math.max(2, j.progress)}%`;
        $('#progress-pct').textContent = Math.round(j.progress);
        if (j.message) $('#progress-message').textContent = j.message;
        if (j.done) {
          if (j.error) { toast(`Agent error: ${j.error}`, 5000); reject(new Error(j.error)); }
          else resolve(j.result);
          return;
        }
        setTimeout(tick, 700);
      } catch (e) { reject(e); }
    };
    tick();
  });
}

async function loadKeywords() { state.keywords = await api.get(`/api/projects/${state.projectId}/keywords`); }
async function loadClusters() { state.clusters = await api.get(`/api/projects/${state.projectId}/clusters`); }
async function loadNarratives() { state.narratives = await api.get(`/api/projects/${state.projectId}/narratives`); }

/* ============ Shared table helpers ============ */
function kdCell(kd) {
  const cls = kd < 35 ? 'low' : kd < 60 ? 'mid' : 'high';
  return `<span class="kd ${cls}"><span class="kd-bar"><i style="width:${kd}%"></i></span><span class="kd-num">${kd}</span></span>`;
}
function optCell(opt) {
  const cls = /Fully/.test(opt) ? 'full' : /Well/.test(opt) ? 'well' : /Partially/.test(opt) ? 'part' : /Weakly/.test(opt) ? 'weak' : 'none';
  return `<span class="opt ${cls}">${opt}</span>`;
}
function badge(type) { return `<span class="badge ${type}">${TYPE_LABEL[type] || type}</span>`; }

function buildTabs(el, keywords, current, onPick) {
  const counts = { all: keywords.length };
  keywords.forEach(k => counts[k.type] = (counts[k.type] || 0) + 1);
  el.innerHTML = ['all', ...Object.keys(TYPE_LABEL)].map(t =>
    `<button class="tab ${current === t ? 'active' : ''}" data-t="${t}">${t === 'all' ? 'All' : TYPE_LABEL[t]} · ${counts[t] || 0}</button>`).join('');
  el.querySelectorAll('.tab').forEach(b => b.onclick = () => onPick(b.dataset.t));
}

function statCards(el, keywords, extra = []) {
  const byType = {};
  keywords.forEach(k => byType[k.type] = (byType[k.type] || 0) + 1);
  const vol = keywords.reduce((s, k) => s + k.search_volume, 0);
  const cards = [
    { b: fmt(keywords.length), s: 'Total keywords' },
    { b: fmt(vol), s: 'Search vol / mo' },
    ...Object.entries(TYPE_LABEL).map(([t, l]) => ({ b: fmt(byType[t] || 0), s: l })),
    ...extra
  ];
  el.innerHTML = cards.map(c => `<div class="stat"><b>${c.b}</b><span>${c.s}</span></div>`).join('');
}

/* ============ Screen 3 · Discovery dashboard ============ */
function renderDiscovery() {
  const kws = state.keywords;
  $('#discovery-sub').textContent = `${fmt(kws.length)} keywords discovered for ${state.project.brand} · ${state.project.country}. Edit inline, delete, or add before selection.`;
  statCards($('#discovery-stats'), kws);
  buildTabs($('#discovery-tabs'), kws, state.discoveryTab, t => { state.discoveryTab = t; renderDiscovery(); });
  const q = $('#discovery-search').value.trim().toLowerCase();
  const rows = kws
    .filter(k => state.discoveryTab === 'all' || k.type === state.discoveryTab)
    .filter(k => !q || k.keyword.includes(q));
  $('#discovery-table tbody').innerHTML = rows.map(k => `
    <tr data-id="${k.id}">
      <td class="kw" contenteditable="true" data-f="keyword">${k.keyword}</td>
      <td>${badge(k.type)}</td>
      <td class="num" contenteditable="true" data-f="search_volume">${fmt(k.search_volume)}</td>
      <td>${kdCell(k.difficulty)}</td>
      <td>${optCell(k.optimization)}</td>
      <td class="num">${k.brand_rank ? '#' + k.brand_rank : '—'}</td>
      <td><button class="btn danger" data-del="${k.id}" title="Delete keyword">✕</button></td>
    </tr>`).join('');
}

/* ============ Screen 4 · Selection dashboard ============ */
function renderSelection() {
  const kws = state.keywords.filter(k => k.selected);
  const total = state.keywords.length;
  $('#selection-sub').textContent = `${fmt(kws.length)} of ${fmt(total)} keywords selected to achieve: “${state.project.objective.slice(0, 90)}${state.project.objective.length > 90 ? '…' : ''}”`;
  const vol = kws.reduce((s, k) => s + k.search_volume, 0);
  const avgKd = kws.length ? Math.round(kws.reduce((s, k) => s + k.difficulty, 0) / kws.length) : 0;
  statCards($('#selection-stats'), kws, [{ b: avgKd, s: 'Avg difficulty' }]);
  buildTabs($('#selection-tabs'), kws, state.selectionTab, t => { state.selectionTab = t; renderSelection(); });
  const q = $('#selection-search').value.trim().toLowerCase();
  const rows = kws
    .filter(k => state.selectionTab === 'all' || k.type === state.selectionTab)
    .filter(k => !q || k.keyword.includes(q))
    .sort((a, b) => b.selection_score - a.selection_score);
  $('#selection-table tbody').innerHTML = rows.map(k => `
    <tr data-id="${k.id}">
      <td class="kw">${k.keyword}</td>
      <td>${badge(k.type)}</td>
      <td class="num">${fmt(k.search_volume)}</td>
      <td>${kdCell(k.difficulty)}</td>
      <td class="num"><b>${(k.selection_score ?? 0).toFixed(2)}</b></td>
      <td class="reason">${k.selection_reason || '—'}</td>
      <td><button class="btn danger" data-unselect="${k.id}" title="Remove from selection">✕</button></td>
    </tr>`).join('');
}

/* ============ Screen 5 · Clusters ============ */
function renderClusters() {
  const cl = state.clusters;
  const vol = cl.reduce((s, c) => s + c.total_volume, 0);
  const est = cl.reduce((s, c) => s + c.est_traffic, 0);
  const sov = cl.reduce((s, c) => s + c.sov_target_traffic, 0);
  $('#cluster-stats').innerHTML = [
    { b: fmt(cl.length), s: 'Clusters' },
    { b: fmt(vol), s: 'Consolidated vol / mo' },
    { b: fmt(est), s: 'Est. traffic (phase 1)' },
    { b: fmt(sov), s: 'SOV target traffic' }
  ].map(c => `<div class="stat"><b>${c.b}</b><span>${c.s}</span></div>`).join('');
  $('#cluster-list').innerHTML = cl.map((c, i) => `
    <div class="card cluster" data-ci="${i}">
      <div class="cluster-head">
        <div class="cluster-num">${i + 1}</div>
        <div class="cluster-title"><h3>${c.name}</h3><span>${c.keywords.length} keywords</span></div>
        <div class="cluster-metrics">
          <div class="cmetric"><b>${fmt(c.total_volume)}</b><span>Vol / mo</span></div>
          <div class="cmetric"><b>${fmt(c.est_traffic)}</b><span>Est. traffic</span></div>
          <div class="cmetric"><b>${fmt(c.sov_target_traffic)}</b><span>SOV target</span></div>
        </div>
        <div class="chev">▾</div>
      </div>
      <div class="cluster-body">
        <h4>Why this cluster</h4><p>${c.logic}</p>
        <h4>SOV strategy</h4><p>${c.reasoning}</p>
        <div class="sovbox">${c.sov_plan}</div>
        <h4>Keywords in cluster</h4>
        <div class="table-scroll"><table>
          <thead><tr><th>Keyword</th><th>Category</th><th>Vol / mo</th><th>KD</th><th>Intent</th></tr></thead>
          <tbody>${c.keywords.map(k => `<tr><td class="kw">${k.keyword}</td><td>${badge(k.type)}</td><td class="num">${fmt(k.search_volume)}</td><td>${kdCell(k.difficulty)}</td><td>${k.intent}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
    </div>`).join('');
  $$('.cluster-head').forEach(h => h.onclick = () => h.parentElement.classList.toggle('open'));
}

/* ============ Screen 6 · Narratives ============ */
function renderNarratives() {
  $('#narrative-list').innerHTML = state.narratives.map((n, i) => {
    const d = n.data;
    return `
    <div class="card narrative">
      <div class="narrative-head">
        <div><h3>${i + 1}. ${d.narrative}</h3></div>
        <span class="cluster-tag">${d.cluster} · ${fmt(n.total_volume)} vol/mo</span>
      </div>
      <p class="story">${d.story}</p>
      <div class="nsection"><h4>Sub-narratives</h4>
        ${d.sub_narratives.map(s => `
          <div class="subnarr"><b>${s.title}</b> <span class="num" style="color:var(--muted)">· ${fmt(s.volume)} vol/mo</span>
            <p>${s.story}</p>
            <div class="chipset">${s.keywords.map(k => `<span class="chip">${k}</span>`).join('')}</div>
          </div>`).join('')}
      </div>
      <div class="nsection"><h4>Hooks</h4><ul class="hooklist">${d.hooks.map(h => `<li>${h}</li>`).join('')}</ul></div>
      <div class="nsection"><h4>CTA lines</h4><ul class="ctalist">${d.ctas.map(c => `<li>${c}</li>`).join('')}</ul></div>
      <div class="nsection"><h4>Where &amp; how to use</h4>
        <div class="table-scroll"><table class="placements">
          <thead><tr><th>Placement</th><th>How to deploy this narrative</th></tr></thead>
          <tbody>${d.placements.map(p => `<tr><td class="kw">${p.area}</td><td>${p.how}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="nsection"><h4>Projected optimization scores</h4>
        ${[['Content relevance', d.scores.content_relevance], ['On-page optimization', d.scores.onpage_optimization],
           ['AI / answer-engine visibility', d.scores.ai_visibility], ['SOV projection', d.scores.sov_projection]]
          .map(([l, v]) => `<div class="scorebar-row"><label>${l}</label><div class="scorebar"><i style="width:${v}%"></i></div><span class="num">${v}</span></div>`).join('')}
        <span class="rankband">Expected: ${d.scores.expected_rank_band}</span>
      </div>
    </div>`;
  }).join('');
}

/* ============ Table interactions ============ */
function initTables() {
  $('#discovery-search').oninput = () => renderDiscovery();
  $('#selection-search').oninput = () => renderSelection();

  // inline edit + delete on discovery table
  $('#discovery-table').addEventListener('click', async e => {
    const del = e.target.closest('[data-del]');
    if (del) {
      await api.del(`/api/keywords/${del.dataset.del}`);
      state.keywords = state.keywords.filter(k => k.id != del.dataset.del);
      renderDiscovery(); toast('Keyword deleted');
    }
  });
  $('#discovery-table').addEventListener('blur', async e => {
    const td = e.target.closest('[contenteditable]');
    if (!td) return;
    const id = td.closest('tr').dataset.id;
    const f = td.dataset.f;
    let v = td.textContent.trim();
    if (f === 'search_volume') v = parseInt(v.replace(/[^\d]/g, '')) || 0;
    await api.put(`/api/keywords/${id}`, { [f]: v });
    const kw = state.keywords.find(k => k.id == id);
    if (kw) kw[f] = v;
    toast('Saved');
  }, true);

  $('#selection-table').addEventListener('click', async e => {
    const un = e.target.closest('[data-unselect]');
    if (un) {
      await api.put(`/api/keywords/${un.dataset.unselect}`, { selected: 0 });
      const kw = state.keywords.find(k => k.id == un.dataset.unselect);
      if (kw) kw.selected = 0;
      renderSelection(); toast('Removed from selection');
    }
  });

  $('#btn-add-kw').onclick = () => addKeyword('#add-kw', '#add-type', false);
  $('#btn-sel-add-kw').onclick = () => addKeyword('#sel-add-kw', '#sel-add-type', true);

  $('#btn-run-selection').onclick = async () => {
    await runAgent('select', 'Optimizing Your Right Set of Keywords',
      'The selection agent is studying your objective, SERP dynamics, competitor keyword strategy, difficulty and volumes to pick the optimal portfolio…');
    await loadKeywords(); renderSelection(); show('selection');
  };
  $('#btn-run-cluster').onclick = async () => {
    await runAgent('cluster', 'Clustering Your Keywords',
      'The clustering agent is grouping keywords into ownable topic clusters and computing SOV economics…');
    await loadClusters(); renderClusters(); show('clusters');
  };
  $('#btn-run-narratives').onclick = async () => {
    await runAgent('narratives', 'Building Your Keyword Narratives',
      'The narrative agent is converting clusters into content storylines with hooks, CTAs and placement plans…');
    await loadNarratives(); renderNarratives(); show('narratives');
  };
  $('#btn-write-content').onclick = async () => {
    await loadContentPlan(); renderContentPlan(); show('contentplan');
  };
  $('#btn-submit-plan').onclick = submitContentPlan;
  $('#btn-more-content').onclick = async () => { await loadContentPlan(); renderContentPlan(); show('contentplan'); };
  $('#btn-finish').onclick = () => {
    exportPlanXlsx();
    toast('SEO Avatar strategy complete — full plan workbook exported. All deliverables are in your Content Library.', 6000);
  };

  $$('[data-back]').forEach(b => b.onclick = async () => {
    const target = b.dataset.back;
    if (target === 'discovery') { await loadKeywords(); renderDiscovery(); }
    if (target === 'selection') renderSelection();
    if (target === 'clusters') renderClusters();
    if (target === 'narratives') { await loadNarratives(); renderNarratives(); }
    if (target === 'contentplan') { await loadContentPlan(); renderContentPlan(); }
    show(target);
  });

  $('#btn-xlsx-discovery').onclick = () => exportKeywordsXlsx(state.keywords, 'SEO-Avatar-Keywords');
  $('#btn-xlsx-selection').onclick = () => exportKeywordsXlsx(state.keywords.filter(k => k.selected), 'SEO-Avatar-Selected-Keywords');
  $('#btn-xlsx-clusters').onclick = () => exportClustersXlsx();
  $('#btn-xlsx-narratives').onclick = () => exportPlanXlsx();
}

async function addKeyword(inputSel, typeSel, selected) {
  const input = $(inputSel);
  const kw = input.value.trim();
  if (!kw) return;
  const row = await api.post(`/api/projects/${state.projectId}/keywords`, { keyword: kw, type: $(typeSel).value, selected });
  state.keywords.push(row);
  input.value = '';
  selected ? renderSelection() : renderDiscovery();
  toast(`Added “${kw}”`);
}

function initNav() {
  $$('#stepnav .step').forEach(b => b.onclick = async () => {
    if (b.disabled) return;
    const t = b.dataset.goto;
    if (t === 'discovery') { await loadKeywords(); renderDiscovery(); }
    if (t === 'selection') renderSelection();
    if (t === 'clusters') { await loadClusters(); renderClusters(); }
    if (t === 'narratives') { await loadNarratives(); renderNarratives(); }
    if (t === 'contentplan') {
      if (state.stage === 'library') return;            // already past the plan — stay
      await loadContentPlan(); renderContentPlan();
    }
    show(t);
  });
}

/* ============ Screen 7 · Content requirements form ============ */
async function loadContentPlan() {
  const r = await api.get(`/api/projects/${state.projectId}/contentplan`);
  state.plan = r.plan;
  // restore prior selections if the user submitted before
  if (r.lastRequest) {
    const prev = {};
    r.lastRequest.forEach(i => prev[`${i.cluster_id}:${i.agent}`] = i);
    for (const g of state.plan) for (const b of g.buckets) {
      const p = prev[`${g.cluster_id}:${b.agent}`];
      if (p) { b.checked = true; b.count = p.count; b.words = p.words; b.format = p.format; b.source = p.source; }
    }
  }
}

function planCount() {
  let n = 0;
  for (const g of state.plan || []) for (const b of g.buckets) if (b.checked) n += Math.max(1, Number(b.count) || 1);
  $('#plan-count').textContent = `${n} deliverable${n === 1 ? '' : 's'}`;
  return n;
}

function renderContentPlan() {
  const list = $('#plan-list');
  list.innerHTML = (state.plan || []).map((g, gi) => `
    <div class="card plan-group ${gi === 0 ? 'open' : ''}" data-g="${gi}">
      <div class="cluster-head plan-toggle">
        <div class="cluster-num">${gi + 1}</div>
        <div class="cluster-title"><h3>${g.narrative}</h3><span>${g.cluster} · ${fmt(g.volume)} vol/mo</span></div>
        <div class="chev">▾</div>
      </div>
      <div class="plan-body">
        ${g.buckets.map((b, bi) => `
          <div class="plan-row ${b.checked ? '' : 'off'}" data-g="${gi}" data-b="${bi}">
            <input type="checkbox" data-f="checked" ${b.checked ? 'checked' : ''} aria-label="Include ${b.label}">
            <div class="pinfo"><div class="plabel">${b.label}</div><div class="pnote">${b.note}</div></div>
            <div class="pctrls">
              <label class="pctrl"><span>Units required</span><input type="number" data-f="count" min="1" max="10" value="${b.count}"></label>
              <label class="pctrl"><span>Word count</span><input type="number" data-f="words" min="0" step="100" value="${b.words}" ${b.agent === 'meta' ? 'disabled' : ''}></label>
              <label class="pctrl"><span>Output format</span><select data-f="format">${['docx', 'pdf', 'xlsx', 'pptx'].map(f => `<option value="${f}" ${b.format === f ? 'selected' : ''}>.${f}</option>`).join('')}</select></label>
            </div>
            ${b.needsSource && b.checked ? `
              <div class="plan-source"><textarea data-f="source" placeholder="Paste the existing blog content to rewrite…">${b.source || ''}</textarea></div>` : ''}
          </div>`).join('')}
      </div>
    </div>`).join('');
  planCount();

  list.querySelectorAll('.plan-toggle').forEach(h => h.onclick = () => h.parentElement.classList.toggle('open'));
  list.querySelectorAll('.plan-row [data-f]').forEach(el => {
    el.onchange = () => {
      const row = el.closest('.plan-row');
      const b = state.plan[row.dataset.g].buckets[row.dataset.b];
      const f = el.dataset.f;
      b[f] = f === 'checked' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
      if (f === 'checked') renderContentPlan();
      else planCount();
    };
  });
}

async function submitContentPlan() {
  // Content is written ONLY by Claude — prompt for setup if not connected.
  const s = await api.get('/api/settings').catch(() => ({}));
  if (!s.claude_configured) {
    toast('Content is written only by Claude — add your Anthropic API key to continue', 6000);
    $('#btn-settings').click();
    setTimeout(() => { const f = $('#s-claude'); if (f) f.focus(); }, 150);
    return;
  }
  const items = [];
  for (const g of state.plan || []) for (const b of g.buckets) if (b.checked) {
    items.push({ cluster_id: g.cluster_id, agent: b.agent, count: b.count, words: b.words, format: b.format, source: b.source || '' });
  }
  if (!items.length) return toast('Select at least one content type first');
  try {
    show('progress');
    $('#progress-title').textContent = 'Claude Is Writing Your Content';
    $('#progress-message').textContent = 'Each piece is written by Claude using its expert persona and your Project Brain…';
    $('#progress-fill').style.width = '2%'; $('#progress-pct').textContent = '2';
    const { job } = await api.post(`/api/projects/${state.projectId}/write`, { items });
    await new Promise((resolve, reject) => {
      const tick = async () => {
        const j = await api.get(`/api/jobs/${job}`);
        $('#progress-fill').style.width = `${Math.max(2, j.progress)}%`;
        $('#progress-pct').textContent = Math.round(j.progress);
        if (j.message) $('#progress-message').textContent = j.message;
        if (j.done) return j.error ? reject(new Error(j.error)) : resolve(j.result);
        setTimeout(tick, 700);
      };
      tick();
    });
    await loadOutputs(); renderLibrary(); show('library');
    toast('Claude finished — files are ready to download');
  } catch (e) {
    show('contentplan');
    toast(`Content writing stopped: ${e.message}`, 8000);
    if (/API key|Claude|model|Settings/i.test(e.message)) { $('#btn-settings').click(); setTimeout(() => { const f = $('#s-claude'); if (f) f.focus(); }, 150); }
  }
}

/* ============ Screen 8 · Content library ============ */
async function loadOutputs() { state.outputs = await api.get(`/api/projects/${state.projectId}/outputs`); }

function renderLibrary() {
  const outs = state.outputs || [];
  const byFmt = {};
  outs.forEach(o => byFmt[o.format] = (byFmt[o.format] || 0) + 1);
  $('#library-stats').innerHTML = [
    { b: fmt(outs.length), s: 'Deliverables' },
    { b: fmt(outs.reduce((s, o) => s + (o.words || 0), 0)), s: 'Words written' },
    ...['docx', 'pdf', 'xlsx', 'pptx'].map(f => ({ b: fmt(byFmt[f] || 0), s: '.' + f }))
  ].map(c => `<div class="stat"><b>${c.b}</b><span>${c.s}</span></div>`).join('');
  $('#library-list').innerHTML = outs.map(o => `
    <div class="card libitem">
      <div class="fmt ${o.format}">${o.format.toUpperCase()}</div>
      <div class="libmeta">
        <b title="${o.title}">${o.title}</b>
        <span>${o.summary || ''}</span>
        <div class="libtags">
          <span class="chip">${o.content_type}</span>
          ${o.cluster_name ? `<span class="chip">${o.cluster_name}</span>` : ''}
          ${o.words ? `<span class="chip">${fmt(o.words)} words</span>` : ''}
        </div>
      </div>
      <a class="btn primary" href="/api/outputs/${o.id}/download">⬇ Download</a>
    </div>`).join('') || '<div class="card" style="padding:26px;text-align:center;color:var(--muted)">No content written yet — go back and submit the content plan.</div>';
}

/* ============ Project Brain & settings ============ */

// Render the document list for the current scope, with per-doc delete.
async function renderBrainDocs() {
  const pid = state.projectId;
  const d = await api.get('/api/brain' + (pid ? `?project_id=${pid}` : ''));
  $('#s-brain').value = d.pasted || '';
  $('#brain-status').textContent =
    `Project Brain: ${(d.total_chars || 0).toLocaleString()} characters — read by every AI action (selection, clusters, narratives, content)` +
    (d.total_chars >= 60000 ? ' · at the 60,000 cap: the shared base is truncated first, project documents are kept' : '');

  const box = $('#b-docs');
  if (!d.docs.length) { box.innerHTML = '<p class="muted">No documents yet.</p>'; return; }
  box.innerHTML = d.docs.map(x => `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)">
      <span class="pill ${x.scope === 'shared' ? '' : 'on'}" style="flex:0 0 auto">${x.scope === 'shared' ? 'shared' : 'this project'}</span>
      <span style="flex:1 1 auto">${x.name}</span>
      <span class="muted" style="flex:0 0 auto">${(x.chars || 0).toLocaleString()} chars</span>
      <button class="btn ghost b-del" data-id="${x.id}" style="flex:0 0 auto;padding:2px 8px">Remove</button>
    </div>`).join('');
  box.querySelectorAll('.b-del').forEach(b => {
    b.onclick = async () => {
      await api.del('/api/brain', { id: Number(b.dataset.id) });
      await renderBrainDocs();
      toast('Document removed from the Project Brain');
    };
  });
}

function initSettings() {
  const modal = $('#settings-modal');

  $('#btn-settings').onclick = async () => {
    // Reveal first, populate second. Both fetches cross to Turso in ap-south-1, so
    // awaiting them before showing the modal left the gear looking dead for ~1s.
    $('#conn-status').textContent = 'Checking connections…';
    $('#b-docs').innerHTML = '<p class="muted">Loading…</p>';
    $('#b-upload-status').textContent = '';
    $('#b-scope').querySelector('option[value="project"]').disabled = !state.projectId;
    if (!state.projectId) $('#b-scope').value = 'shared';
    modal.classList.remove('hidden');

    try {
      const s = await api.get('/api/settings');
      // Credentials are env vars now — report their state, don't offer to edit them.
      $('#conn-status').innerHTML =
        `DataForSEO: <b>${s.dfs_configured ? 'connected' : 'not configured'}</b> · ` +
        `Claude: <b>${s.claude_configured ? 'connected' : 'no API key'}</b> · model <b>${s.anthropic_model}</b><br>` +
        `<small>Set via environment variables (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD, ANTHROPIC_API_KEY) — not editable here.</small>`;
      await renderBrainDocs();
    } catch (e) {
      $('#conn-status').textContent = 'Could not load settings: ' + e.message;
      $('#b-docs').innerHTML = '';
    }
  };

  $('#b-file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const scope = $('#b-scope').value;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('project_id', scope === 'project' && state.projectId ? String(state.projectId) : 'shared');
    $('#b-upload-status').textContent = `Extracting text from ${file.name}…`;
    try {
      const res = await fetch('/api/brain/upload', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Upload failed');
      $('#b-upload-status').textContent = `Added ${j.name} — ${j.chars.toLocaleString()} characters of text extracted.`;
      await renderBrainDocs();
      toast('Added to the Project Brain');
    } catch (err) {
      $('#b-upload-status').textContent = '';
      toast('Upload failed: ' + err.message);
    }
    e.target.value = '';
  };

  $('#s-cancel').onclick = () => modal.classList.add('hidden');
  modal.onclick = e => { if (e.target === modal) modal.classList.add('hidden'); };

  $('#s-save').onclick = async () => {
    await api.post('/api/settings', { project_brain: $('#s-brain').value });
    await renderBrainDocs();
    modal.classList.add('hidden');
    await refreshHealth();
    toast('Project Brain saved');
  };
}

/* ============ XLSX export (SheetJS lazy-loaded, CSV fallback) ============ */
let xlsxLoading = null;
function loadSheetJS() {
  if (window.XLSX) return Promise.resolve();
  if (!xlsxLoading) xlsxLoading = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = res; s.onerror = () => rej(new Error('offline'));
    document.head.appendChild(s);
  });
  return xlsxLoading;
}
function downloadCSV(rows, name) {
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = rows.map(r => r.map(esc).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = `${name}.csv`; a.click();
}
async function exportSheets(sheets, name) {
  try {
    await loadSheetJS();
    const wb = XLSX.utils.book_new();
    for (const [sheetName, rows] of sheets)
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheetName.slice(0, 31));
    XLSX.writeFile(wb, `${name}.xlsx`);
  } catch {
    downloadCSV(sheets[0][1], name);
    toast('Offline — exported as CSV instead');
  }
}
function kwRows(kws) {
  return [
    ['Keyword', 'Category', 'Search volume / mo', 'KW difficulty', 'CPC', 'Intent', 'Current optimization', 'Brand rank', 'Selected', 'Selection score', 'Selection reason'],
    ...kws.map(k => [k.keyword, TYPE_LABEL[k.type] || k.type, k.search_volume, k.difficulty, k.cpc, k.intent, k.optimization, k.brand_rank || '', k.selected ? 'Yes' : 'No', k.selection_score || '', k.selection_reason || ''])
  ];
}
const exportKeywordsXlsx = (kws, name) => exportSheets([['Keywords', kwRows(kws)]], name);
function exportClustersXlsx() {
  const rows = [['Cluster', 'Keyword', 'Category', 'Search volume / mo', 'KW difficulty', 'Intent']];
  for (const c of state.clusters) for (const k of c.keywords)
    rows.push([c.name, k.keyword, TYPE_LABEL[k.type] || k.type, k.search_volume, k.difficulty, k.intent]);
  const summary = [['Cluster', 'Keywords', 'Consolidated volume / mo', 'Est. traffic', 'SOV target traffic', 'Logic'],
    ...state.clusters.map(c => [c.name, c.keywords.length, c.total_volume, c.est_traffic, c.sov_target_traffic, c.logic])];
  exportSheets([['Cluster summary', summary], ['Cluster keywords', rows]], 'SEO-Avatar-Clusters');
}
function exportPlanXlsx() {
  const nrows = [['Cluster', 'Narrative', 'Story', 'Hooks', 'CTAs', 'Content relevance', 'On-page score', 'AI visibility', 'SOV projection', 'Expected rank band']];
  for (const n of state.narratives) {
    const d = n.data;
    nrows.push([d.cluster, d.narrative, d.story, d.hooks.join(' | '), d.ctas.join(' | '),
      d.scores.content_relevance, d.scores.onpage_optimization, d.scores.ai_visibility, d.scores.sov_projection, d.scores.expected_rank_band]);
  }
  const sheets = [['Narratives', nrows]];
  if (state.clusters.length) {
    sheets.push(['Clusters', [['Cluster', 'Keywords', 'Volume', 'Est. traffic', 'SOV target'],
      ...state.clusters.map(c => [c.name, c.keywords.length, c.total_volume, c.est_traffic, c.sov_target_traffic])]]);
  }
  sheets.push(['All keywords', kwRows(state.keywords)]);
  exportSheets(sheets, 'SEO-Avatar-Strategy');
}
