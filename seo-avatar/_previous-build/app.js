/* ================= SEO Avatar — frontend application ================= */
'use strict';

const $ = s => document.querySelector(s);
const view = $('#view');

const COUNTRIES = [
  { name: 'India', location_code: 2356, language_code: 'en', tld: 'in' },
  { name: 'United States', location_code: 2840, language_code: 'en', tld: 'com' },
  { name: 'United Kingdom', location_code: 2826, language_code: 'en', tld: 'co.uk' },
  { name: 'United Arab Emirates', location_code: 2784, language_code: 'en', tld: 'ae' },
  { name: 'Singapore', location_code: 2702, language_code: 'en', tld: 'sg' },
  { name: 'Australia', location_code: 2036, language_code: 'en', tld: 'com.au' },
  { name: 'Canada', location_code: 2124, language_code: 'en', tld: 'ca' },
  { name: 'Germany', location_code: 2276, language_code: 'de', tld: 'de' },
  { name: 'France', location_code: 2250, language_code: 'fr', tld: 'fr' },
  { name: 'Saudi Arabia', location_code: 2682, language_code: 'ar', tld: 'sa' },
  { name: 'Malaysia', location_code: 2458, language_code: 'en', tld: 'my' },
  { name: 'Indonesia', location_code: 2360, language_code: 'id', tld: 'co.id' },
  { name: 'Japan', location_code: 2392, language_code: 'ja', tld: 'co.jp' },
  { name: 'Brazil', location_code: 2076, language_code: 'pt', tld: 'com.br' },
  { name: 'South Africa', location_code: 2710, language_code: 'en', tld: 'co.za' },
  { name: 'Netherlands', location_code: 2528, language_code: 'nl', tld: 'nl' },
  { name: 'Spain', location_code: 2724, language_code: 'es', tld: 'es' },
  { name: 'Italy', location_code: 2380, language_code: 'it', tld: 'it' },
  { name: 'Mexico', location_code: 2484, language_code: 'es', tld: 'com.mx' },
  { name: 'Philippines', location_code: 2608, language_code: 'en', tld: 'com.ph' }
];

const AGENT_META = {
  market:      { icon: 'M3 12h4l3-8 4 16 3-8h4', desc: 'Market landscape, brand visibility & SWOT' },
  keywords:    { icon: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5', desc: 'Keyword universe, clustering & prioritisation' },
  competitors: { icon: 'M18 20V10M12 20V4M6 20v-6', desc: 'Competitor benchmarks & keyword gaps' },
  backlinks:   { icon: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7', desc: 'Authority profile & link acquisition plan' },
  technical:   { icon: 'M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18v3h3l5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3z', desc: 'On-page health, CWV & crawlability' },
  serp:        { icon: 'M3 5h18M3 12h12M3 19h15', desc: 'Live SERP landscape & intent mapping' },
  content:     { icon: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z', desc: 'Content pillars & 90-day calendar' },
  synthesis:   { icon: 'M12 2l2.4 7.2H22l-6 4.6 2.3 7.2-6.3-4.5-6.3 4.5L8 13.8 2 9.2h7.6z', desc: 'Executive strategy, roadmap & KPIs' }
};

const fmt = n => n == null ? '—' : n >= 1000000 ? (n / 1000000).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kdClass = d => d < 30 ? 'easy' : d < 55 ? 'med' : 'hard';

let pollTimer = null;

/* ---------------- splash ---------------- */
window.addEventListener('DOMContentLoaded', () => {
  refreshStatus();
  setTimeout(() => {
    $('#splash').classList.add('leave');
    $('#app').classList.remove('hidden');
    if (!location.hash) location.hash = '#new';
    route();
    setTimeout(() => $('#splash').remove(), 700);
  }, 3000);
});

async function refreshStatus() {
  try {
    const s = await (await fetch('/api/status')).json();
    const badge = $('#connBadge');
    if (s.dataforseo) { badge.textContent = 'Live Data · DataForSEO'; badge.className = 'conn-badge live'; }
    else { badge.textContent = 'Demo Mode'; badge.className = 'conn-badge demo'; }
    badge.title = `DataForSEO: ${s.dataforseo ? 'connected' : 'not configured'} · Anthropic AI: ${s.anthropic ? 'connected' : 'not configured'} · Ahrefs: ${s.ahrefs ? 'connected' : 'not configured'}`;
  } catch { /* server unreachable */ }
}

/* ---------------- routing ---------------- */
window.addEventListener('hashchange', route);

function route() {
  clearInterval(pollTimer);
  const h = location.hash || '#new';
  document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', h.startsWith('#' + a.dataset.nav)));
  closeSidebar();
  if (h.startsWith('#run/')) return renderRun(Number(h.slice(5)));
  if (h.startsWith('#report/')) return renderReportFromRun(Number(h.slice(8)));
  if (h === '#projects') return renderProjects();
  if (h === '#settings') return renderSettings();
  renderForm();
}

/* ---------------- mobile nav ---------------- */
$('#menuBtn').addEventListener('click', () => { $('#sidebar').classList.toggle('open'); $('#scrim').classList.toggle('show'); });
$('#scrim').addEventListener('click', closeSidebar);
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show'); }

function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

/* ================= SCREEN 2 — INPUT FORM ================= */
let keywordChips = [];

function renderForm() {
  keywordChips = [];
  view.innerHTML = `
  <div class="view-head">
    <h2>New SEO Strategy</h2>
    <p>Give SEO Avatar your brand narrative. Eight AI agents will run in parallel to build a complete, data-backed SEO strategy.</p>
  </div>
  <div class="card form-card">
    <div class="form-error" id="formError"></div>
    <div class="form-grid">
      <div class="field"><label for="fBrand">1 · Brand *</label>
        <input id="fBrand" placeholder="e.g. Levista Coffee" autocomplete="off"></div>
      <div class="field"><label for="fCategory">2 · Brand Category *</label>
        <input id="fCategory" placeholder="e.g. Premium Instant Coffee" autocomplete="off"></div>
      <div class="field full"><label for="fUrl">3 · Brand URL *</label>
        <input id="fUrl" type="url" placeholder="https://www.yourbrand.com" inputmode="url" autocomplete="off"></div>
      <div class="field full">
        <label>4 · Competitors <small>— brand names or URLs, minimum 6</small></label>
        <div class="comp-list" id="compList"></div>
        <button type="button" class="add-comp" id="addComp">+ Add another competitor</button>
      </div>
      <div class="field"><label for="fCountry">5 · Country *</label>
        <select id="fCountry">${COUNTRIES.map((c, i) => `<option value="${i}">${c.name}</option>`).join('')}</select></div>
      <div class="field"><label for="fKeyword">6 · Keyword Targets *</label>
        <div class="chip-input" id="chipBox">
          <input id="fKeyword" placeholder="Type a keyword & press Enter" autocomplete="off">
        </div>
        <span class="hint">Seed keywords the campaign should win. Press Enter after each.</span></div>
      <div class="field full"><label for="fObjective">7 · Objective of SEO Campaign *</label>
        <textarea id="fObjective" placeholder="e.g. Grow non-brand organic traffic by 60% in two quarters and become the top-ranked brand for premium coffee searches in South India."></textarea></div>
    </div>
    <div class="form-actions">
      <button class="btn btn-primary" id="buildBtn">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 3l14 9-14 9V3z"/></svg>
        Build SEO Strategy</button>
      <span class="hint">Runs 8 agents in parallel · results stored in your project database</span>
    </div>
  </div>`;

  const compList = $('#compList');
  const addCompRow = (i) => {
    const row = document.createElement('div'); row.className = 'comp-row';
    row.innerHTML = `<span class="comp-num">${i}</span><input placeholder="Competitor ${i} — name or URL" autocomplete="off">`;
    compList.appendChild(row);
  };
  for (let i = 1; i <= 6; i++) addCompRow(i);
  $('#addComp').addEventListener('click', () => addCompRow(compList.children.length + 1));

  // keyword chips
  const chipBox = $('#chipBox'), kwInput = $('#fKeyword');
  const renderChips = () => {
    chipBox.querySelectorAll('.chip').forEach(c => c.remove());
    keywordChips.forEach((k, i) => {
      const chip = document.createElement('span'); chip.className = 'chip';
      chip.innerHTML = `${esc(k)} <button type="button" aria-label="Remove">×</button>`;
      chip.querySelector('button').addEventListener('click', () => { keywordChips.splice(i, 1); renderChips(); });
      chipBox.insertBefore(chip, kwInput);
    });
  };
  const commitKw = () => {
    const v = kwInput.value.trim().replace(/,+$/, '');
    if (v && !keywordChips.includes(v)) { keywordChips.push(v); renderChips(); }
    kwInput.value = '';
  };
  kwInput.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commitKw(); } });
  kwInput.addEventListener('blur', commitKw);

  $('#buildBtn').addEventListener('click', submitForm);
}

async function submitForm() {
  const btn = $('#buildBtn'); const errBox = $('#formError');
  const competitors = [...document.querySelectorAll('#compList input')].map(i => i.value.trim()).filter(Boolean);
  if ($('#fKeyword').value.trim()) { // commit any un-entered keyword
    const v = $('#fKeyword').value.trim(); if (!keywordChips.includes(v)) keywordChips.push(v); $('#fKeyword').value = '';
  }
  const payload = {
    brand: $('#fBrand').value, category: $('#fCategory').value, url: $('#fUrl').value,
    competitors, country: COUNTRIES[Number($('#fCountry').value)], keywords: keywordChips,
    objective: $('#fObjective').value
  };
  const errors = [];
  if (!payload.brand.trim()) errors.push('Brand is required.');
  if (!payload.category.trim()) errors.push('Brand category is required.');
  if (!/^https?:\/\/.+\..+/.test(payload.url.trim())) errors.push('Enter a valid brand URL (including https://).');
  if (competitors.length < 6) errors.push(`Minimum 6 competitors required — you have ${competitors.length}.`);
  if (!keywordChips.length) errors.push('Add at least one target keyword.');
  if (!payload.objective.trim()) errors.push('Describe the objective of the SEO campaign.');
  if (errors.length) { errBox.innerHTML = errors.map(esc).join('<br>'); errBox.classList.add('show'); errBox.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  errBox.classList.remove('show');
  btn.disabled = true; btn.innerHTML = 'Deploying agents…';
  try {
    const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const json = await res.json();
    if (!res.ok) throw new Error((json.errors || [json.error]).join(', '));
    location.hash = `#run/${json.runId}`;
  } catch (e) {
    errBox.textContent = e.message; errBox.classList.add('show');
    btn.disabled = false; btn.textContent = 'Build SEO Strategy';
  }
}

/* ================= SCREEN 3 — AGENT RUN ================= */
function renderRun(runId) {
  view.innerHTML = `<div class="run-head">
      <div class="run-title"><h2 id="runBrand">Deploying intelligence agents…</h2><p id="runSub"></p></div>
      <div class="overall"><div class="pct"><span>Overall progress</span><span id="pctNum">0%</span></div>
        <div class="progress"><i id="pctBar" style="width:0%"></i></div></div>
    </div>
    <div class="agent-grid" id="agentGrid"></div>`;
  const grid = $('#agentGrid');

  const draw = (run) => {
    $('#runBrand').textContent = `Building strategy for ${run.project.brand}`;
    $('#runSub').textContent = `${run.project.category} · ${run.project.country.name} · ${run.data_source === 'demo' ? 'Demo Mode data' : 'Live DataForSEO data'}`;
    const total = run.agents.reduce((s, a) => s + a.progress, 0) / run.agents.length;
    $('#pctNum').textContent = Math.round(total) + '%';
    $('#pctBar').style.width = total + '%';
    grid.innerHTML = run.agents.map(a => {
      const m = AGENT_META[a.agent_key] || {};
      return `<div class="card agent-card ${a.status}">
        <div class="a-head">
          <div class="a-icon"><svg viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${m.icon}"/></svg></div>
          <div><h4>${esc(a.label)}</h4><span class="a-status ${a.status}">${a.status}</span></div>
        </div>
        <div class="progress"><i style="width:${a.progress}%"></i></div>
        <div class="a-msg">${esc(a.status === 'queued' ? m.desc : a.message || '')}</div>
      </div>`;
    }).join('');
    if (run.status !== 'running') {
      clearInterval(pollTimer);
      setTimeout(() => { location.hash = `#report/${runId}`; }, 900);
    }
  };

  const poll = async () => {
    try {
      const run = await (await fetch(`/api/runs/${runId}`)).json();
      if (run.error) { clearInterval(pollTimer); view.innerHTML = `<div class="empty"><h3>Run not found</h3></div>`; return; }
      draw(run);
    } catch { /* transient */ }
  };
  poll();
  pollTimer = setInterval(poll, 1400);
}

/* ================= SCREEN 4 — STRATEGY REPORT ================= */
async function renderReportFromRun(runId) {
  view.innerHTML = `<div class="empty"><h3>Loading strategy…</h3></div>`;
  const run = await (await fetch(`/api/runs/${runId}`)).json();
  if (run.error) { view.innerHTML = `<div class="empty"><h3>Report not found</h3></div>`; return; }
  const out = {}; run.agents.forEach(a => out[a.agent_key] = a.output);
  const p = run.project;

  const tabs = [
    ['exec', 'Executive Summary'], ['keywords', 'Keyword Strategy'], ['competitors', 'Competitors'],
    ['backlinks', 'Backlinks & Authority'], ['technical', 'Technical SEO'], ['serp', 'SERP Insights'],
    ['content', 'Content Plan'], ['roadmap', '90-Day Roadmap']
  ];

  view.innerHTML = `
  <div class="report-head">
    <div class="rh-top">
      <div><h2>${esc(p.brand)} — SEO Strategy</h2>
        <p class="sub">${esc(p.category)} · ${esc(p.country.name)} · Generated ${new Date((run.finished_at || run.started_at) + 'Z').toLocaleString()}</p></div>
      <div class="rh-actions">
        <button class="btn btn-ghost btn-sm" onclick="window.print()">⤓ Export / Print</button>
        <button class="btn btn-ghost btn-sm" id="rerunBtn">↻ Re-run Analysis</button>
      </div>
    </div>
    <div class="rh-meta">
      <span class="meta-pill">Objective: ${esc(p.objective.slice(0, 90))}${p.objective.length > 90 ? '…' : ''}</span>
      <span class="meta-pill">${p.competitors.length} competitors tracked</span>
      <span class="meta-pill">${p.keywords.length} seed keywords</span>
      <span class="meta-pill">${run.data_source === 'demo' ? 'Demo Mode data' : 'Live DataForSEO data'}</span>
    </div>
  </div>
  <div class="tabs">${tabs.map(([k, l], i) => `<button class="tab ${i === 0 ? 'active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
  <div id="panels"></div>`;

  $('#rerunBtn').addEventListener('click', async () => {
    const r = await (await fetch(`/api/projects/${p.id}/rerun`, { method: 'POST' })).json();
    location.hash = `#run/${r.runId}`;
  });

  const panels = $('#panels');
  const P = {};
  P.exec = panelExec(out, p); P.keywords = panelKeywords(out.keywords); P.competitors = panelCompetitors(out.competitors);
  P.backlinks = panelBacklinks(out.backlinks); P.technical = panelTechnical(out.technical);
  P.serp = panelSerp(out.serp); P.content = panelContent(out.content); P.roadmap = panelRoadmap(out.synthesis);

  const show = key => {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === key));
    panels.innerHTML = `<div class="tab-panel">${P[key] || '<div class="empty">No data</div>'}</div>`;
    animateRings();
  };
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => show(t.dataset.tab)));
  show('exec');
}

const noteHtml = o => o && o._note ? `<div class="note">⚠ ${esc(o._note)}</div>` : '';

function panelExec(out, p) {
  const s = out.synthesis || {}; const m = out.market || {};
  return `
  <div class="card section">${noteHtml(s)}<h3>Executive Summary</h3>
    <p class="lead">${esc(s.executiveSummary || '')}</p></div>
  <div class="card section"><h3>Brand Visibility Snapshot</h3>${noteHtml(m)}
    <div class="stat-row">
      <div class="stat"><div class="v">${fmt(m.metrics?.organic_keywords)}</div><div class="l">Organic Keywords</div></div>
      <div class="stat"><div class="v">${fmt(m.metrics?.organic_traffic)}</div><div class="l">Est. Monthly Organic Traffic</div></div>
      <div class="stat"><div class="v">${m.metrics?.domain_rank ?? '—'}</div><div class="l">Domain Authority (est.)</div></div>
      <div class="stat"><div class="v">${m.metrics?.visibility_share ?? '—'}%</div><div class="l">Category Visibility Share</div></div>
    </div></div>
  <div class="card section"><h3>Strategic Objectives</h3>
    <div class="table-wrap"><table><thead><tr><th>Objective</th><th>How We Win</th></tr></thead><tbody>
      ${(s.objectives || []).map(o => `<tr><td><b>${esc(o.objective)}</b></td><td>${esc(o.how)}</td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card section"><h3>SWOT — ${esc(p.brand)}</h3>
    <div class="swot">
      ${['strengths:s:Strengths', 'weaknesses:w:Weaknesses', 'opportunities:o:Opportunities', 'threats:t:Threats'].map(x => {
        const [key, cls, label] = x.split(':');
        return `<div class="box ${cls}"><h5>${label}</h5><ul>${(m.swot?.[key] || []).map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>`;
      }).join('')}
    </div></div>
  <div class="card section"><h3>Market Trends</h3>
    <div class="insight-list">${(m.trends || []).map(t => `<div class="insight">${esc(t)}</div>`).join('')}</div></div>
  <div class="card section"><h3>Key Risks</h3>
    <div class="insight-list">${(out.synthesis?.risks || []).map(t => `<div class="insight">${esc(t)}</div>`).join('')}</div></div>`;
}

function kwTable(kws) {
  return `<div class="table-wrap"><table><thead><tr><th>Keyword</th><th>Volume</th><th>KD</th><th>CPC</th><th>Intent</th></tr></thead><tbody>
    ${kws.map(k => `<tr><td>${esc(k.keyword)}</td><td>${fmt(k.volume)}</td>
      <td><span class="kd ${kdClass(k.difficulty)}">${k.difficulty}</span></td>
      <td>$${k.cpc}</td><td><span class="intent-tag">${esc(k.intent)}</span></td></tr>`).join('')}
  </tbody></table></div>`;
}

function panelKeywords(k) {
  if (!k) return '';
  return `${noteHtml(k)}
  <div class="card section"><h3>Keyword Universe</h3>
    <div class="stat-row">
      <div class="stat"><div class="v">${fmt(k.totalAnalyzed)}</div><div class="l">Keywords Analysed</div></div>
      <div class="stat"><div class="v">${fmt(k.totalVolume)}</div><div class="l">Total Monthly Searches</div></div>
      <div class="stat"><div class="v">${k.quickWins.length}</div><div class="l">Quick-Win Targets</div></div>
      <div class="stat"><div class="v">${k.clusters.length}</div><div class="l">Intent Clusters</div></div>
    </div></div>
  <div class="card section"><h3>Quick Wins — low difficulty, real volume</h3>${kwTable(k.quickWins)}</div>
  ${k.clusters.map(c => `<div class="card section"><h3>${esc(c.name)} <span class="intent-tag" style="margin-left:8px">${esc(c.intent)}</span></h3>${kwTable(c.keywords.slice(0, 12))}</div>`).join('')}
  ${k.longTail?.length ? `<div class="card section"><h3>Long-Tail Opportunities</h3>${kwTable(k.longTail)}</div>` : ''}`;
}

function panelCompetitors(c) {
  if (!c) return '';
  return `${noteHtml(c)}
  <div class="card section"><h3>Competitive Benchmark</h3>
    <div class="table-wrap"><table><thead><tr><th>Competitor</th><th>Organic Keywords</th><th>Est. Traffic</th><th>Common Keywords</th></tr></thead><tbody>
      ${c.table.map(r => `<tr><td><b>${esc(r.domain)}</b></td><td>${fmt(r.organicKeywords)}</td><td>${fmt(r.organicTraffic)}</td><td>${r.commonKeywords == null ? '—' : fmt(r.commonKeywords)}</td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card section"><h3>Keyword Gaps — they rank, you don't</h3>
    <div class="table-wrap"><table><thead><tr><th>Keyword</th><th>Volume</th><th>KD</th><th># Competitors Ranking</th></tr></thead><tbody>
      ${c.gaps.map(g => `<tr><td>${esc(g.keyword)}</td><td>${fmt(g.volume)}</td><td><span class="kd ${kdClass(g.difficulty)}">${g.difficulty}</span></td><td>${g.competitorsRanking}</td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card section"><h3>Competitive Insights</h3>
    <div class="insight-list">${c.insights.map(i => `<div class="insight">${esc(i)}</div>`).join('')}</div></div>`;
}

function panelBacklinks(b) {
  if (!b) return '';
  const rows = [{ ...b.brand, you: true }, ...b.competitors];
  return `${noteHtml(b)}
  <div class="card section"><h3>Authority Benchmark</h3>
    <div class="table-wrap"><table><thead><tr><th>Domain</th><th>Backlinks</th><th>Referring Domains</th><th>Domain Rank</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td><b>${esc(r.domain)}</b>${r.you ? ' <span class="intent-tag">you</span>' : ''}</td><td>${fmt(r.backlinks)}</td><td>${fmt(r.refDomains)}</td><td>${r.domainRank ?? '—'}</td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card section"><h3>Link Acquisition Strategy</h3>
    <div class="insight-list">${b.strategy.map(s => `<div class="insight">${esc(s)}</div>`).join('')}</div></div>`;
}

function panelTechnical(t) {
  if (!t) return '';
  const r = 40, circ = 2 * Math.PI * r;
  return `${noteHtml(t)}
  <div class="card section"><h3>Technical Health — ${esc(t.url)}</h3>
    <div class="score-ring">
      <svg class="ring" viewBox="0 0 100 100">
        <circle class="bg" cx="50" cy="50" r="${r}"/>
        <circle class="fg" cx="50" cy="50" r="${r}" stroke-dasharray="${circ}" stroke-dashoffset="${circ}" data-target="${circ * (1 - t.score / 100)}"/>
        <text x="50" y="58" text-anchor="middle">${t.score}</text>
      </svg>
      <div><b style="color:var(--navy-800)">On-page health score</b>
        <p style="color:var(--muted);font-size:13.5px;margin-top:4px">Composite of security, speed, indexability, markup and content checks${t.live ? ' from a live crawl' : ''}.</p></div>
    </div>
    <div class="check-list">${t.checks.map(c => `<div class="check ${c.status}"><span class="dot"></span><div><b>${esc(c.name)}</b><span>${esc(c.detail)}</span></div></div>`).join('')}</div></div>
  <div class="card section"><h3>Priority Fixes</h3>
    <div class="insight-list">${t.recommendations.map(x => `<div class="insight">${esc(x)}</div>`).join('')}</div></div>`;
}

function panelSerp(s) {
  if (!s) return '';
  return `${noteHtml(s)}
  <div class="card section"><h3>SERP Landscape — target keywords</h3>
    ${s.keywords.map(k => `<div class="serp-block">
      <h4>“${esc(k.keyword)}” ${k.features.map(f => `<span class="intent-tag">${esc(f)}</span>`).join(' ')}</h4>
      <div class="serp-list">${k.topResults.map(r => `<div class="serp-item"><span class="pos">${r.position}</span><span class="dom">${esc(r.domain)}</span><span class="ttl">${esc(r.title || '')}</span></div>`).join('')}</div>
    </div>`).join('')}</div>
  <div class="card section"><h3>SERP Insights</h3>
    <div class="insight-list">${s.insights.map(i => `<div class="insight">${esc(i)}</div>`).join('')}</div></div>`;
}

function panelContent(c) {
  if (!c) return '';
  return `${noteHtml(c)}
  <div class="card section"><h3>Content Pillars</h3>
    ${c.pillars.map(p => `<div class="pillar"><h4>${esc(p.pillar)}</h4><p>${esc(p.description)}</p>
      <div class="tag-row">${p.clusters.map(x => `<span class="tag">${esc(x)}</span>`).join('')}</div>
      <div class="tag-row" style="margin-top:7px">${p.formats.map(x => `<span class="tag" style="background:#E9F0FF">${esc(x)}</span>`).join('')}</div></div>`).join('')}
    <p class="hint" style="margin-top:8px">Recommended cadence: ${esc(c.cadence || '')}</p></div>
  <div class="card section"><h3>90-Day Content Calendar</h3>
    ${c.calendar.map(m => `<h4 style="color:var(--navy-700);margin:14px 0 9px;font-size:14.5px">${esc(m.month)}</h4>
      <div class="table-wrap"><table><thead><tr><th>Asset</th><th>Type</th><th>Target Keyword</th><th>Funnel</th></tr></thead><tbody>
        ${m.items.map(i => `<tr><td>${esc(i.title)}</td><td>${esc(i.type)}</td><td>${esc(i.targetKeyword)}</td><td><span class="intent-tag">${esc(i.funnel)}</span></td></tr>`).join('')}
      </tbody></table></div>`).join('')}</div>`;
}

function panelRoadmap(s) {
  if (!s) return '';
  return `${noteHtml(s)}
  <div class="card section"><h3>90-Day Execution Roadmap</h3>
    <div class="roadmap">${(s.roadmap || []).map(ph => `<div class="phase">
      <div class="phase-head"><h4>${esc(ph.phase)}</h4><span>${esc(ph.timeframe)}</span></div>
      <div class="phase-body"><div class="focus">${esc(ph.focus)}</div>
        <ul>${ph.actions.map(a => `<li>${esc(a)}</li>`).join('')}</ul></div>
    </div>`).join('')}</div></div>
  <div class="card section"><h3>KPIs & Targets</h3>
    <div class="table-wrap"><table><thead><tr><th>Metric</th><th>Baseline</th><th>90-Day Target</th><th>12-Month Target</th></tr></thead><tbody>
      ${(s.kpis || []).map(k => `<tr><td><b>${esc(k.metric)}</b></td><td>${esc(k.baseline)}</td><td>${esc(k.target90d)}</td><td>${esc(k.target12m)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

function animateRings() {
  requestAnimationFrame(() => document.querySelectorAll('.ring .fg').forEach(el => { el.style.strokeDashoffset = el.dataset.target; }));
}

/* ================= PROJECTS ================= */
async function renderProjects() {
  view.innerHTML = `<div class="view-head"><h2>Projects</h2><p>Every strategy is stored in the SEO Avatar database — reopen, re-run or remove them anytime.</p></div><div id="projWrap"></div>`;
  const projects = await (await fetch('/api/projects')).json();
  const wrap = $('#projWrap');
  if (!projects.length) {
    wrap.innerHTML = `<div class="card empty"><h3>No projects yet</h3><p>Create your first strategy to see it here.</p><br><a class="btn btn-primary" href="#new">+ New Strategy</a></div>`;
    return;
  }
  wrap.innerHTML = `<div class="proj-grid">${projects.map(p => `
    <div class="card proj-card">
      <h4>${esc(p.brand)}</h4><div class="cat">${esc(p.category)} · ${esc(p.country.name)}</div>
      <div class="proj-meta"><span>${p.competitors.length} competitors</span><span>${p.keywords.length} keywords</span><span>${new Date(p.created_at + 'Z').toLocaleDateString()}</span></div>
      <div class="proj-actions">
        ${p.last_run_id ? `<a class="btn btn-primary btn-sm" href="${p.last_run_status === 'running' ? '#run/' : '#report/'}${p.last_run_id}">${p.last_run_status === 'running' ? 'View progress' : 'Open strategy'}</a>` : ''}
        <button class="btn btn-ghost btn-sm" data-rerun="${p.id}">↻ Re-run</button>
        <button class="btn btn-ghost btn-sm" data-del="${p.id}" style="color:var(--red)">Delete</button>
      </div>
    </div>`).join('')}</div>`;
  wrap.querySelectorAll('[data-rerun]').forEach(b => b.addEventListener('click', async () => {
    const r = await (await fetch(`/api/projects/${b.dataset.rerun}/rerun`, { method: 'POST' })).json();
    location.hash = `#run/${r.runId}`;
  }));
  wrap.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this project and all its reports?')) return;
    await fetch(`/api/projects/${b.dataset.del}`, { method: 'DELETE' });
    renderProjects(); toast('Project deleted');
  }));
}

/* ================= SETTINGS ================= */
async function renderSettings() {
  const [settings, status] = await Promise.all([
    (await fetch('/api/settings')).json(), (await fetch('/api/status')).json()
  ]);
  const dot = on => `<span class="status-dot ${on ? 'on' : 'off'}">${on ? 'CONNECTED' : 'NOT CONFIGURED'}</span>`;
  view.innerHTML = `
  <div class="view-head"><h2>Settings & API Connectors</h2>
    <p>Connect live data sources. Without credentials SEO Avatar runs in Demo Mode with modelled estimates — the full workflow still works end-to-end.</p></div>
  <div class="card settings-card">
    <div class="set-group"><h4>DataForSEO ${dot(status.dataforseo)}</h4>
      <p class="desc">Powers live keyword volumes, SERPs, competitor domains, backlinks and on-page crawls. Get credentials at app.dataforseo.com → API Access.</p>
      <div class="form-grid">
        <div class="field"><label>API Login (email)</label><input id="sDfsLogin" value="${esc(settings.dataforseo_login || '')}" autocomplete="off"></div>
        <div class="field"><label>API Password</label><input id="sDfsPass" type="password" value="${esc(settings.dataforseo_password || '')}" placeholder="••••••••" autocomplete="new-password"></div>
      </div></div>
    <div class="set-group"><h4>Anthropic — Claude AI ${dot(status.anthropic)}</h4>
      <p class="desc">Lets the Synthesis Agent write a bespoke executive narrative, roadmap and KPIs from the collected data using Claude.</p>
      <div class="form-grid">
        <div class="field"><label>API Key</label><input id="sAnthropic" type="password" value="${esc(settings.anthropic_api_key || '')}" placeholder="sk-ant-…" autocomplete="new-password"></div>
        <div class="field"><label>Model</label><input id="sModel" value="${esc(settings.anthropic_model || 'claude-sonnet-5')}"></div>
      </div></div>
    <div class="set-group"><h4>Ahrefs (optional) ${dot(status.ahrefs)}</h4>
      <p class="desc">Supplementary domain-rating and backlink stats via the Ahrefs v3 API (Enterprise API key required).</p>
      <div class="form-grid">
        <div class="field full"><label>API Key</label><input id="sAhrefs" type="password" value="${esc(settings.ahrefs_api_key || '')}" placeholder="Bearer token" autocomplete="new-password"></div>
      </div></div>
    <div class="form-actions"><button class="btn btn-primary" id="saveSettings">Save Settings</button>
      <span class="hint">Stored locally in the SEO Avatar database on this machine.</span></div>
  </div>`;
  $('#saveSettings').addEventListener('click', async () => {
    const body = {
      dataforseo_login: $('#sDfsLogin').value.trim(),
      dataforseo_password: $('#sDfsPass').value.trim(),
      anthropic_api_key: $('#sAnthropic').value.trim(),
      anthropic_model: $('#sModel').value.trim() || 'claude-sonnet-5',
      ahrefs_api_key: $('#sAhrefs').value.trim()
    };
    await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    toast('Settings saved');
    refreshStatus(); renderSettings();
  });
}
