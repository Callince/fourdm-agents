/* ═══════════════════════════════════════════════════════════════════════════
   HireAI — SPA console. Zero dependencies; every chart is hand-built SVG.
   ═══════════════════════════════════════════════════════════════════════════ */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = async (m, url, body) => {
  const r = await fetch(url, {
    method: m, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `${r.status}`);
  return d;
};
const fmt = n => (n == null || n === '' ? '—' : typeof n === 'number' ? (Math.round(n * 10) / 10).toLocaleString() : n);
// Durations read as time, not milliseconds. Under a minute stays in seconds
// because that is how a person waits for it.
const dur = ms => {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};
const etaText = ms => ms <= 0 ? 'any moment now' : `~${dur(ms)} left`;
let ESTIMATES = {};

const fmtBytes = b => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b > 1024 ? `${(b / 1024).toFixed(0)} KB` : `${b} B`;

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 4000);
}

/* ── tooltips: one delegated handler for every [data-tip] in the app ───────── */
const tipEl = () => $('#tip');
document.addEventListener('mousemove', e => {
  const host = e.target.closest?.('[data-tip]');
  const t = tipEl();
  if (!host) { t.classList.remove('show'); return; }
  t.innerHTML = host.getAttribute('data-tip');
  t.classList.add('show');
  const r = t.getBoundingClientRect();
  t.style.left = `${Math.min(window.innerWidth - r.width - 10, e.clientX + 14)}px`;
  t.style.top = `${Math.max(8, e.clientY - r.height - 12)}px`;
});

/* ═══════════════════ CHARTS ═══════════════════
   Form follows the data's job: magnitude → bars, part-of-whole → donut,
   distribution → columns, stage-loss → funnel. Categorical colour is capped at
   three validated slots; magnitude uses one sequential hue. Every mark carries a
   direct label, which is also the relief the palette's low-contrast slot needs. */

const SEQ = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)'];
const CAT = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];
const seqFor = (v, max) => SEQ[Math.min(4, Math.max(0, Math.round((v / (max || 1)) * 4)))];
const bandClass = b => /^A/i.test(b) ? 'a' : /^B/i.test(b) ? 'b' : /^C/i.test(b) ? 'c' : 'd';
const bandColor = b => `var(--band-${bandClass(b)})`;

// Horizontal bars — the default for "compare magnitudes across named things".
function barsH(rows, { max, unit = '', color, height = 26, showValue = true } = {}) {
  if (!rows.length) return '<div class="empty">Nothing to chart yet.</div>';
  const hi = max || Math.max(...rows.map(r => r.value || 0)) || 1;
  return `<div>${rows.map(r => {
    const pct = Math.max(1.5, ((r.value || 0) / hi) * 100);
    const c = r.color || (color ? color : seqFor(r.value, hi));
    return `<div class="barrow" data-tip="<b>${esc(r.label)}</b><br><span class='k'>${esc(r.tipLabel || 'Value')}:</span> ${esc(fmt(r.value))}${esc(unit)}${r.note ? `<br>${esc(r.note)}` : ''}">
      <div class="who"><b>${esc(r.label)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div>
      ${showValue ? `<div class="num" style="color:${c}">${fmt(r.value)}${esc(unit)}</div>` : ''}
      <div class="track"><i style="width:${pct}%;background:${c}"></i></div>
    </div>`;
  }).join('')}</div>`;
}

// Donut — part-of-whole for a small, ordinal set. Centre carries the headline.
function donut(slices, { size = 178, centerVal = '', centerLbl = '' } = {}) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  if (!total) return '<div class="empty">No scores yet.</div>';
  const R = size / 2, r = R * 0.62, cx = R, cy = R;
  let a0 = -Math.PI / 2;
  const arcs = slices.filter(s => s.value > 0).map(s => {
    const a1 = a0 + (s.value / total) * Math.PI * 2;
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, ang) => `${cx + rad * Math.cos(ang)} ${cy + rad * Math.sin(ang)}`;
    const d = `M ${p(R - 4, a0)} A ${R - 4} ${R - 4} 0 ${big} 1 ${p(R - 4, a1)} L ${p(r, a1)} A ${r} ${r} 0 ${big} 0 ${p(r, a0)} Z`;
    a0 = a1;
    return `<path class="mark" d="${d}" fill="${s.color}" stroke="var(--chart-surface)" stroke-width="2"
      data-tip="<b>${esc(s.label)}</b><br>${s.value} of ${total} · ${Math.round(s.value / total * 100)}%"/>`;
  }).join('');
  return `<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">
    <svg class="chart" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex:none">
      ${arcs}
      <text x="${cx}" y="${cy - 2}" text-anchor="middle" style="font-size:26px;font-weight:800;fill:var(--text)">${esc(centerVal)}</text>
      <text x="${cx}" y="${cy + 16}" text-anchor="middle" class="axis" style="font-size:10px;letter-spacing:.08em">${esc(centerLbl)}</text>
    </svg>
    <div class="legend" style="flex-direction:column;gap:8px;margin:0">
      ${slices.filter(s => s.value > 0).map(s =>
        `<i><b style="background:${s.color}"></b>${esc(s.label)} · <b style="background:none;width:auto;height:auto;font-weight:700;color:var(--text)">${s.value}</b></i>`).join('')}
    </div>
  </div>`;
}

// Columns — a distribution across ordered buckets.
function columns(buckets, { height = 150, unit = '' } = {}) {
  const hi = Math.max(...buckets.map(b => b.n)) || 1;
  const w = 100 / buckets.length;
  return `<svg class="chart" viewBox="0 0 100 ${height}" preserveAspectRatio="none" style="height:${height}px">
    ${buckets.map((b, i) => {
      const h = b.n ? Math.max(3, (b.n / hi) * (height - 26)) : 0;
      return `<g>
        <rect class="mark" x="${i * w + w * 0.14}" y="${height - 20 - h}" width="${w * 0.72}" height="${h}" rx="1.6"
          fill="${seqFor(i, buckets.length - 1)}" data-tip="<b>${esc(b.bucket)}${esc(unit)}</b><br>${b.n} candidate${b.n === 1 ? '' : 's'}"/>
        ${b.n ? `<text x="${i * w + w / 2}" y="${height - 24 - h}" text-anchor="middle" class="vlabel" style="font-size:7px">${b.n}</text>` : ''}
        <text x="${i * w + w / 2}" y="${height - 6}" text-anchor="middle" class="axis" style="font-size:6px">${esc(b.bucket)}</text>
      </g>`;
    }).join('')}
  </svg>`;
}

// Funnel — stage-to-stage retention, where the loss between steps is the point.
function funnel(stages) {
  const hi = Math.max(...stages.map(s => s.n)) || 1;
  return `<div>${stages.map((s, i) => {
    const pct = Math.max(2, (s.n / hi) * 100);
    const prev = i ? stages[i - 1].n : null;
    const conv = prev ? Math.round((s.n / prev) * 100) : null;
    return `<div style="margin-bottom:11px" data-tip="<b>${esc(s.label)}</b><br>${s.n} candidate${s.n === 1 ? '' : 's'}${conv != null ? `<br><span class='k'>from previous stage:</span> ${conv}%` : ''}">
      <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:4px">
        <span style="color:var(--text-2);font-weight:600">${esc(s.label)}</span>
        <span class="mono" style="font-weight:700">${s.n}${conv != null ? ` <span style="color:var(--muted);font-weight:500">· ${conv}%</span>` : ''}</span>
      </div>
      <div style="height:11px;border-radius:99px;background:var(--surface-3);overflow:hidden">
        <div style="height:100%;width:${pct}%;border-radius:99px;background:${SEQ[Math.min(4, i + 1)]};transition:width .5s"></div>
      </div>
    </div>`;
  }).join('')}</div>`;
}

// Gauge — one bounded 0–100 reading. Used only where the number IS the message.
function gauge(value, label, hint = '') {
  const v = value == null ? null : Math.max(0, Math.min(100, value));
  const R = 46, C = Math.PI * R;
  const dash = v == null ? 0 : (v / 100) * C;
  const col = v == null ? 'var(--muted)' : v >= 70 ? 'var(--ok)' : v >= 45 ? 'var(--series-1)' : 'var(--warn)';
  return `<div style="text-align:center" data-tip="<b>${esc(label)}</b><br>${v == null ? 'Not scored — no public footprint to assess' : `${v} / 100`}${hint ? `<br><span class='k'>${esc(hint)}</span>` : ''}">
    <svg class="chart" viewBox="0 0 110 62" style="height:62px">
      <path d="M9 55 A ${R} ${R} 0 0 1 101 55" fill="none" stroke="var(--surface-3)" stroke-width="9" stroke-linecap="round"/>
      ${v == null ? '' : `<path d="M9 55 A ${R} ${R} 0 0 1 101 55" fill="none" stroke="${col}" stroke-width="9"
        stroke-linecap="round" stroke-dasharray="${dash} ${C}" style="transition:stroke-dasharray .6s"/>`}
      <text x="55" y="52" text-anchor="middle" style="font-size:21px;font-weight:800;fill:var(--text)">${v == null ? '—' : v}</text>
    </svg>
    <div style="font-size:10.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);margin-top:-4px">${esc(label)}</div>
  </div>`;
}

// Salary band with our position marked — magnitude on one axis, one hue.
function benchBar(band, ours) {
  const nums = band.map(b => b.v).filter(Number.isFinite);
  if (!nums.length) return '<div class="empty">No salary benchmark yet.</div>';
  const lo = Math.min(...nums, ours || Infinity), hi = Math.max(...nums, ours || 0);
  const pos = v => ((v - lo) / ((hi - lo) || 1)) * 100;
  return `<div style="padding:10px 4px 4px">
    <div style="position:relative;height:13px;border-radius:99px;background:linear-gradient(90deg,var(--seq-1),var(--seq-4))">
      ${band.filter(b => Number.isFinite(b.v)).map(b => `
        <div style="position:absolute;left:${pos(b.v)}%;top:-4px;width:2px;height:21px;background:var(--chart-surface)"
             data-tip="<b>${esc(b.label)}</b><br>${esc(b.raw)}"></div>`).join('')}
      ${Number.isFinite(ours) ? `<div style="position:absolute;left:${pos(ours)}%;top:-9px;transform:translateX(-50%)"
        data-tip="<b>Your budget</b><br>${esc(String(ours))}">
        <svg width="14" height="31" viewBox="0 0 14 31"><path d="M7 31 L1 12 A6 6 0 1 1 13 12 Z" fill="var(--band-a)" stroke="var(--chart-surface)" stroke-width="1.6"/></svg>
      </div>` : ''}
    </div>
    <div style="display:flex;justify-content:space-between;margin-top:12px;font-size:10.5px;color:var(--muted)">
      ${band.filter(b => Number.isFinite(b.v)).map(b => `<span><b style="display:block;color:var(--text);font-family:var(--mono);font-size:11.5px">${esc(b.raw)}</b>${esc(b.label)}</span>`).join('')}
    </div>
  </div>`;
}

/* ═══════════════════ STATE ═══════════════════ */
let PIPELINE = [], SKILLS = [], OPTS = {}, HEALTH = {}, MANDATES = [];
let MID = null, DASH = null, CANDS = [], CRITERIA = [], MODEL_NAMES = {};
let route = 'dashboard';

const PAGES = {
  start:     { title: 'Start a search', sub: 'Pick a client, or begin a new one', icon: '⌂' },
  dashboard: { title: 'Dashboard', sub: 'The whole mandate at a glance', icon: '▩' },
  mandate:   { title: 'The Mandate', sub: 'What the network runs on', icon: '✎' },
  agents:    { title: 'Agent Network', sub: 'Run the chain, agent by agent', icon: '⚡' },
  talent:    { title: 'All Talent Sourced', sub: 'Every profile the crawler retrieved', icon: '⛁' },
  shortlist: { title: 'Shortlist', sub: 'The candidates put forward', icon: '★' },
  reality:   { title: 'Brief vs Reality', sub: 'What the market says your brief got wrong', icon: '⚖' },
  scorecard: { title: 'Balanced Scorecard', sub: 'Move a weight, re-rank instantly', icon: '◑' },
  jd:        { title: 'Job Description', sub: "The Super CHRO's JD and SOP", icon: '▤' },
  market:    { title: 'Market & Competitors', sub: "Competitor's Eye benchmark", icon: '◈' },
  publish:   { title: 'Publish the JD', sub: 'Post it on every board you screen on', icon: '⇪' },
  reports:   { title: 'Reports', sub: 'Deliverables in every format', icon: '↓' }
};

const modelShort = m => MODEL_NAMES[m] || String(m || '').split('/').pop().replace(/-/g, ' ');
const isOpenModel = m => String(m || '').includes('/');
function indexModels(list) { for (const a of list || []) for (const o of (a.options || [])) MODEL_NAMES[o.id] = o.name; }
function modelOptionsHTML(options, selected) {
  const grp = (label, kind) => {
    const items = (options || []).filter(o => o.kind === kind);
    return items.length ? `<optgroup label="${esc(label)}">${items.map(o =>
      `<option value="${esc(o.id)}" ${o.id === selected ? 'selected' : ''} title="${esc(o.note || '')}">${esc(o.name)}</option>`).join('')}</optgroup>` : '';
  };
  return grp('Open-source', 'open') + grp('Anthropic', 'anthropic');
}

/* ═══════════════════ BOOT ═══════════════════ */
async function boot() {
  const saved = localStorage.getItem('hireai-theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  setTimeout(() => { $('#splash').classList.add('gone'); $('#shell').classList.remove('hidden'); }, 1100);

  const [health, skills, pipeline, opts, mandates, est] = await Promise.all([
    api('GET', '/api/health').catch(() => ({})),
    api('GET', '/api/skills').catch(() => []),
    api('GET', '/api/pipeline').catch(() => []),
    api('GET', '/api/form-options').catch(() => ({})),
    api('GET', '/api/mandates').catch(() => []),
    api('GET', '/api/estimates').catch(() => ({}))
  ]);
  ESTIMATES = est;
  HEALTH = health; SKILLS = skills; PIPELINE = pipeline; OPTS = opts; MANDATES = mandates;
  indexModels(PIPELINE);
  renderNav(); renderStatus(); renderMandatePicker();
  MID = Number(localStorage.getItem('hireai-mid')) || null;
  if (MID && !mandates.some(m => m.id === MID)) MID = null;
  $('#mandate-select').value = MID || '';
  go(location.hash.slice(1) || (MID ? 'dashboard' : 'start'));
}

function renderStatus() {
  const models = HEALTH.openrouter === 'connected' || HEALTH.anthropic === 'connected';
  const src = !!(HEALTH.data && HEALTH.data.apify);
  $('#st-models').classList.toggle('on', models);
  $('#st-models').lastElementChild.textContent = models ? 'Models connected' : 'No model key';
  $('#st-sources').classList.toggle('on', src);
  $('#st-sources').lastElementChild.textContent = src ? 'Talent sources live' : 'No Apify token';
}

function renderNav() {
  const groups = [
    ['Overview', ['start', 'dashboard']],
    ['Set up', ['mandate', 'agents']],
    ['Talent', ['talent', 'shortlist']],
    ['Results', ['reality', 'scorecard', 'jd', 'market']],
    ['Deliver', ['publish', 'reports']]
  ];
  $('#nav').innerHTML = groups.map(([label, keys]) => `
    <div class="rail-sec">${label}</div>
    ${keys.map(k => `<button class="navitem" data-go="${k}">
      <span class="ic">${PAGES[k].icon}</span>${PAGES[k].title}
      ${k === 'talent' ? '<span class="badge" id="nav-pool">0</span>' : ''}
      ${k === 'shortlist' ? '<span class="badge" id="nav-cands">0</span>' : ''}
      ${k === 'reality' ? '<span class="badge hidden" id="nav-adj">0</span>' : ''}
    </button>`).join('')}`).join('');
  $$('#nav .navitem').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
}

function renderMandatePicker() {
  // Grouped by client, because that is how a recruiter holds their book — and
  // a standing "new search" entry so starting the next one is always one click.
  const byClient = {};
  for (const m of MANDATES) (byClient[m.company] ||= []).push(m);
  const groups = Object.entries(byClient).map(([company, list]) =>
    `<optgroup label="${esc(company)}">${list.map(m =>
      `<option value="${m.id}">${esc(m.role_title)}${m.status === 'completed' ? ' ✓' : ''}</option>`).join('')}</optgroup>`).join('');
  $('#mandate-select').innerHTML =
    `<option value="">＋ Start a new search…</option>${groups || '<option value="" disabled>No mandates yet</option>'}`;
  $('#mandate-select').value = MID || '';
}

/* ═══════════════════ ROUTER ═══════════════════ */
async function go(next) {
  if (!PAGES[next]) next = 'dashboard';
  // Without a mandate in hand there is nothing to show but the starting point.
  if (!MID && next !== 'start' && next !== 'mandate') next = 'start';
  route = next;
  location.hash = next;
  $$('#nav .navitem').forEach(b => b.classList.toggle('on', b.dataset.go === next));
  $('#page-title').textContent = PAGES[next].title;
  const m = MANDATES.find(x => x.id === MID);
  $('#page-sub').textContent = m ? `${m.role_title} · ${m.company}` : PAGES[next].sub;
  $('#view').innerHTML = '<div class="empty">Loading…</div>';
  try { await VIEWS[next](); } catch (e) { $('#view').innerHTML = `<div class="callout warn">⚠ ${esc(e.message)}</div>`; }
  window.scrollTo({ top: 0 });
}
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (h && h !== route) go(h); });

async function loadDash() {
  if (!MID) return null;
  DASH = await api('GET', `/api/mandates/${MID}/dashboard`);
  CANDS = await api('GET', `/api/mandates/${MID}/candidates`).catch(() => []);
  CRITERIA = DASH.criteria || [];
  const badge = $('#nav-cands');
  if (badge) badge.textContent = CANDS.length;
  const pb = $('#nav-pool');
  if (pb) pb.textContent = (DASH.pool && DASH.pool.total) || 0;
  const adj = $('#nav-adj');
  if (adj) {
    const n = (DASH.adjustments && DASH.adjustments.pending) || 0;
    adj.textContent = n;
    adj.classList.toggle('hidden', !n);
  }
  return DASH;
}

/* ═══════════════════ VIEWS ═══════════════════ */
const VIEWS = {};

/* ── DASHBOARD ─────────────────────────────────────────────────────────────── */
VIEWS.dashboard = async () => {
  const d = await loadDash();
  const c = d.counts, s = d.scores;
  const tile = (cls, lbl, val, sub) => `<div class="tile ${cls}"><div class="lbl">${lbl}</div><div class="val">${val}</div><div class="sub">${sub}</div></div>`;

  const bands = ['A · Strong hire', 'B · Interview', 'C · Possible', 'D · Not now']
    .map(b => ({ label: b, value: s.bands[b] || 0, color: bandColor(b) }));

  const topRows = s.top.map(t => ({
    label: t.name, sub: t.company, value: t.score, unit: '', tipLabel: 'Score',
    color: bandColor(t.band), note: t.band
  }));

  const critRows = (d.perCriterion || []).filter(x => x.avg != null).map(x => ({
    label: x.criterion, sub: `weight ${x.weight}%`, value: x.avg, tipLabel: 'Average score',
    note: `across ${x.n} candidate${x.n === 1 ? '' : 's'} · scored 1–5`
  }));

  const stages = [
    { label: 'Sourced', n: c.candidates },
    { label: 'Socially validated', n: c.validated },
    { label: 'Benchmarked vs competitors', n: c.benchmarked },
    { label: 'Scored', n: c.scored }
  ];

  const cat = (d.market && d.market.category) || {};
  const money = v => { const n = Number(String(v || '').replace(/[^\d.]/g, '')); return Number.isFinite(n) && n ? n : null; };
  const salaryBand = [
    { label: 'P25', raw: cat.salary_p25 || '—', v: money(cat.salary_p25) },
    { label: 'P50', raw: cat.salary_p50 || '—', v: money(cat.salary_p50) },
    { label: 'P75', raw: cat.salary_p75 || '—', v: money(cat.salary_p75) },
    { label: 'P90', raw: cat.salary_p90 || '—', v: money(cat.salary_p90) }
  ];

  const pend = (d.adjustments && d.adjustments.pending) || 0;
  $('#view').innerHTML = `
    ${pend ? `<div class="callout warn" id="adj-banner" style="cursor:pointer"><span>⚖</span><div>
      <b>${pend} finding${pend === 1 ? '' : 's'} where your brief and the market disagree.</b>
      The agents hit something the mandate got wrong. Review them — accepting a change rewrites the brief, and every agent below it re-runs against the corrected version.
      <button class="link-cta">Review now →</button></div></div>` : ''}
    ${chainCard(d)}
    <div class="tiles">
      ${tile('', 'Sourced', c.scraped || 0, `${c.candidates} shortlisted · ${c.rejected || 0} not put forward`)}
      ${tile('', 'Shortlist', c.candidates, `target ${c.target} · ${c.openings} opening${c.openings === 1 ? '' : 's'}`)}
      ${tile('t2', 'Scored', c.scored, s.average != null ? `average <b>${fmt(s.average)}</b> / 100` : 'not scored yet')}
      ${tile('t3', 'Top score', s.best != null ? fmt(s.best) : '—', s.top[0] ? esc(s.top[0].name) : 'run The Scorer')}
      ${tile('t4', 'At competitors', c.atCompetitors, `${c.benchmarked} benchmarked`)}
      ${tile('t5', 'Contactable', c.withEmail, `${c.withPhone} with phone`)}
      ${(() => { const a = CANDS.filter(x => x.intent_band).length, l = CANDS.filter(x => x.intent_band === 'Likely to move').length;
        return tile('t3', 'Likely to move', a ? l : '—', a ? `${a} assessed · <a class="link-cta" data-go="shortlist" style="padding:0">see who</a>` : 'not assessed yet'); })()}
    </div>

    <div class="g-2-1" style="margin-bottom:16px">
      <div class="card">
        <div class="card-head"><div><h3>Top candidates</h3><p>Ranked by the balanced scorecard. Colour marks the band.</p></div>
          <div class="right"><button class="btn ghost small" data-go="shortlist">See all ${c.candidates} →</button></div></div>
        <div class="card-body">${topRows.length ? barsH(topRows, { max: 100 }) : '<div class="empty">No scored candidates yet — run the chain to populate the shortlist.</div>'}</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Band mix</h3><p>Where the shortlist lands.</p></div></div>
        <div class="card-body">${donut(bands, { centerVal: String(c.scored), centerLbl: 'SCORED' })}</div>
      </div>
    </div>

    <div class="g2" style="margin-bottom:16px">
      <div class="card">
        <div class="card-head"><div><h3>Scorecard profile</h3><p>Average 1–5 across the shortlist, per criterion. Where the pool is strong and where it is thin.</p></div>
          <div class="right"><button class="btn ghost small" data-go="scorecard">Adjust weights →</button></div></div>
        <div class="card-body">${critRows.length ? barsH(critRows, { max: 5, color: 'var(--series-1)' }) : '<div class="empty">Run The Scorer to populate the profile.</div>'}</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Score distribution</h3><p>How the shortlist spreads across the 0–100 range.</p></div></div>
        <div class="card-body">${s.scored ? columns(s.distribution) : '<div class="empty">No scores yet.</div>'}</div>
      </div>
    </div>

    <div class="g3" style="margin-bottom:16px">
      <div class="card">
        <div class="card-head"><div><h3>Pipeline</h3><p>Stage by stage.</p></div></div>
        <div class="card-body">${funnel(stages)}</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Social validation</h3><p>Shortlist averages from public professional signal.</p></div></div>
        <div class="card-body" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">
          ${gauge(d.social.sentiment, 'Sentiment', 'Tone of public professional engagement')}
          ${gauge(d.social.intelligence, 'Intelligence', 'Substance of public conversation')}
          ${gauge(d.social.knowledge, 'Knowledge', 'Effort to acquire professional standards')}
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Where they come from</h3><p>Current employers on the shortlist.</p></div></div>
        <div class="card-body">${d.mix.company.length
          ? barsH(d.mix.company.slice(0, 6).map(x => ({ label: x.label, value: x.n, tipLabel: 'Candidates' })), { color: 'var(--series-1)' })
          : '<div class="empty">No candidates yet.</div>'}</div>
      </div>
    </div>

    ${(d.work && d.work.totalMs) ? `<div class="card" style="margin-bottom:16px">
      <div class="card-head"><div><h3>Work done</h3>
        <p>What the network actually did for this mandate, and how long it took. ${d.work.cached ? `${d.work.cached} agent${d.work.cached === 1 ? '' : 's'} served from the database at no cost.` : ''}</p></div>
        <div class="right"><span class="etapill">⏱ <b>${dur(d.work.totalMs)}</b> total</span></div></div>
      <div class="card-body">
        <div class="workgrid">
          ${[['profiles sourced', d.counts.scraped], ['LinkedIn searches', d.work.linkedinSearches],
             ['web searches', d.work.webSearches], ['pages crawled', d.work.pagesCrawled],
             ['sites crawled', d.work.sitesCrawled], ['job postings read', d.work.jobPostings],
             ['posts read', d.work.postsRead], ['tables produced', d.work.tables],
             ['table rows', d.work.rows]].filter(([, v]) => v)
            .map(([l, v]) => `<div class="workstat"><b>${v}</b><span>${l}</span></div>`).join('')}
        </div>
        <div class="section-label" style="margin-top:20px">Time per agent</div>
        ${barsH(d.work.agents.map(a => ({
          label: (PIPELINE.find(x => x.key === a.agent) || {}).name || a.agent,
          value: Math.round(a.ms / 1000), unit: 's', tipLabel: 'Run time',
          note: a.mode === 'cached' ? 'served from the database' : `${dur(a.ms)} of live deep research`,
          color: a.mode === 'cached' ? 'var(--band-d)' : undefined
        })), {})}
      </div>
    </div>` : ''}

    ${salaryBand.some(b => b.v) ? `<div class="card">
      <div class="card-head"><div><h3>Compensation benchmark</h3><p>The category band for this role against your budget${cat.budget_vs_p50_pct != null ? ` — <b>${cat.budget_vs_p50_pct > 0 ? '+' : ''}${cat.budget_vs_p50_pct}%</b> vs the median` : ''}.</p></div>
        <div class="right"><button class="btn ghost small" data-go="market">Market detail →</button></div></div>
      <div class="card-body">${benchBar(salaryBand, money(cat.our_budget))}</div>
    </div>` : ''}`;

  $$('#view [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
  $('#adj-banner')?.addEventListener('click', () => go('reality'));
};

function chainCard(d) {
  const agents = d.agents.filter(a => a.n >= 2);
  const firstUndone = agents.find(a => !a.done);
  // Consult the same in-flight registry the runner uses, so the Dashboard also
  // shows a run that is genuinely still going — not just "done" vs "not yet" —
  // no matter which page you navigated here from.
  const chainActive = CHAIN_RUNNING.has(MID);
  return `<div class="card" style="margin-bottom:18px">
    <div class="card-head">
      <div><h3>The chain</h3><p>Each agent reads the complete output of every agent above it. ${d.progress}% complete.${chainActive ? ' <b>Running now — this keeps going in the background wherever you navigate.</b>' : ''}</p></div>
      <div class="right"><button class="btn ghost small" data-go="agents">Open the runner →</button></div>
    </div>
    <div class="card-body"><div class="chain">
      ${agents.map((a, i) => {
        const running = !!RUN_META[rk(MID, a.key)];
        return `<div class="chain-step">
        ${i ? `<div class="chain-link ${a.done || agents[i - 1].done ? 'done' : ''}"></div>` : ''}
        <div class="chain-node m${i % 5} ${running ? 'running' : a.done ? 'done' : (firstUndone && firstUndone.key === a.key ? 'active' : '')}"
             data-tip="<b>${esc(a.name)}</b><br>${esc(a.role)}${running ? `<br><span class="k">Running now — still going in the background${a.done ? ' (re-running)' : ''}.</span>` : a.blocked ? `<br><span class='k'>${esc(a.blocked)}</span>` : ''}">
          <div class="chain-dot">${running ? '⋯' : a.done ? '✓' : a.n}</div>
          <div class="nm">${esc(a.name)}</div>
        </div>
      </div>`;
      }).join('')}
    </div></div>
  </div>`;
}

/* ── ALL TALENT SOURCED ────────────────────────────────────────────────────────
   Everyone the crawler retrieved. This is the market, not the recommendation —
   and it is a separate page from the shortlist on purpose, because "how deep is
   this pool?" and "who should I call?" are different questions asked at
   different moments. */
let POOL = { stats: {}, profiles: [] };

VIEWS.talent = async () => {
  await loadDash();
  POOL = await api('GET', `/api/mandates/${MID}/pool`).catch(() => ({ stats: {}, profiles: [] }));
  const st = POOL.stats || {};
  const profiles = POOL.profiles || [];

  if (!profiles.length) {
    $('#view').innerHTML = `<div class="callout warn"><span>⛁</span><div>
      <b>No talent sourced yet.</b> The Talent Churner's crawl writes every profile it retrieves here — shortlisted or not — so you can see the real depth of the market and exactly who the agent chose to leave out.
      <button class="link-cta" data-go="agents">Run the chain →</button></div></div>`;
    $('#view [data-go]').addEventListener('click', () => go('agents'));
    return;
  }

  $('#view').innerHTML = `
    ${st.backfilled ? `<div class="callout warn"><span>⚠</span><div>
      <b>This list was reconstructed from the shortlist, not from a crawl record.</b>
      These ${st.total} people were sourced before the app kept the raw pool, so everything here is marked shortlisted and nothing was retained about who else the searches surfaced. ReRun The Talent Churner and this page will show the full pool it retrieved.
      <button class="link-cta" data-go="agents">Open the runner →</button></div></div>` : ''}
    <div class="tiles">
      <div class="tile"><div class="lbl">Sourced</div><div class="val">${st.total}</div><div class="sub">profiles retrieved by the crawl</div></div>
      <div class="tile t2"><div class="lbl">Put forward</div><div class="val">${st.shortlisted}</div><div class="sub">${st.total ? Math.round(st.shortlisted / st.total * 100) : 0}% of the pool</div></div>
      <div class="tile t4"><div class="lbl">Not put forward</div><div class="val">${st.rejected}</div><div class="sub">screened out by the agent</div></div>
      <div class="tile t3"><div class="lbl">Search passes</div><div class="val">${(st.passes || []).length}</div><div class="sub">complementary searches run</div></div>
    </div>

    <div class="g-2-1" style="margin-bottom:16px">
      <div class="card">
        <div class="card-head"><div><h3>Where the pool came from</h3><p>Each pass targets a different slice of the market — one query never surfaces the whole pool.</p></div></div>
        <div class="card-body">${barsH((st.passes || []).map(x => ({
          label: x.pass || 'unattributed', value: x.n, tipLabel: 'Profiles'
        })), { color: 'var(--series-1)' })}</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>The agent's cut</h3></div></div>
        <div class="card-body">${donut([
          { label: 'Put forward', value: st.shortlisted, color: 'var(--band-a)' },
          { label: 'Screened out', value: st.rejected, color: 'var(--band-d)' }
        ], { centerVal: String(st.total), centerLbl: 'SOURCED' })}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h3>All talent sourced <span class="tag">${st.total}</span></h3>
        <p>Every person the crawl retrieved, with the search that found them. If you disagree with an omission, they are right here — this is what makes the agent's judgement auditable rather than a black box.</p></div>
        <div class="right"><a class="btn ghost small" href="/api/mandates/${MID}/pool.csv" download>Download all as CSV</a></div>
      </div>
      <div class="card-body">
        <div class="filters">
          <input id="t-search" placeholder="Search name, company, title, headline…">
          <select id="t-status"><option value="">Everyone</option><option value="1">Put forward only</option><option value="0">Not put forward only</option></select>
          <select id="t-pass"><option value="">All searches</option>${(st.passes || []).map(x => `<option value="${esc(x.pass)}">${esc(x.pass || 'unattributed')} (${x.n})</option>`).join('')}</select>
          <span class="hint" id="t-count" style="margin-left:auto"></span>
        </div>
        <div id="t-table"></div>
      </div>
    </div>`;
  $$('#view [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));

  const paint = () => {
    const q = $('#t-search').value.toLowerCase().trim();
    const stt = $('#t-status').value, pass = $('#t-pass').value;
    const rows = profiles.filter(p => {
      if (stt === '1' && !p.shortlisted) return false;
      if (stt === '0' && p.shortlisted) return false;
      if (pass && p.search_pass !== pass) return false;
      if (!q) return true;
      return [p.name, p.current_company, p.current_title, p.headline, p.location].join(' ').toLowerCase().includes(q);
    });
    $('#t-count').textContent = `${rows.length} of ${profiles.length}`;
    $('#t-table').innerHTML = rows.length ? `<div class="tablewrap"><table class="dt">
      <thead><tr><th>Status</th><th>Name</th><th>Headline</th><th>Current designation</th><th>Company</th>
      <th>Exp</th><th>Location</th><th>Found by</th><th>Profile</th><th>Data</th></tr></thead>
      <tbody>${rows.map(p => `<tr>
        <td>${p.shortlisted ? '<span class="bandtag a">shortlisted</span>' : '<span class="tag">sourced</span>'}</td>
        <td class="strong">${esc(p.name)}${p.open_to_work ? ' <span class="tag ok">open</span>' : ''}</td>
        <td>${esc(String(p.headline || '').slice(0, 64))}</td>
        <td>${esc(p.current_title)}</td><td>${esc(p.current_company)}</td>
        <td class="num">${esc(p.experience_years)}</td><td>${esc(p.location)}</td>
        <td><span class="tag">${esc(p.search_pass || p.source)}</span></td>
        <td>${p.profile_url ? `<a href="${esc(p.profile_url)}" target="_blank" rel="noopener">open ↗</a>` : '—'}</td>
        <td><button class="btn ghost small" data-perase="${esc(p.ident)}" title="Erase this person everywhere — ledger, sourced pool, run outputs and exports (data-subject request)">Forget</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No profiles match this filter.</div>';
    $$('#t-table [data-perase]').forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      const ident = b.dataset.perase; const person = profiles.find(x => x.ident === ident) || {};
      if (!confirm(`Erase ${person.name || 'this person'} completely?\n\nRemoves them from the sourced pool, the ledger, all agent run outputs, and any exported files for this mandate. This cannot be undone, and existing exports are deleted (regenerate a clean one after).`)) return;
      try {
        const r = await api('POST', `/api/mandates/${MID}/erase`, { ident, reason: 'data subject erasure request' });
        if (r.ok) { toast(`Erased ${r.name || 'person'} — ${r.runsScrubbed} run output(s) scrubbed, ${r.exportsRemoved} export(s) removed`); await go('talent'); }
        else toast(r.error || 'Erase failed', true);
      } catch (err) { toast(err.message, true); }
    }));
  };
  ['#t-search', '#t-status', '#t-pass'].forEach(x => $(x).addEventListener('input', paint));
  paint();
};

/* ── SHORTLIST ─────────────────────────────────────────────────────────────────
   Only the people the Churner put forward, fully assessed. */
/* ── WILL THEY MOVE? ───────────────────────────────────────────────────────── */
const MOVE_CLS = { 'Likely to move': 'likely', 'Open to the right offer': 'open', 'Settled': 'settled', 'Not enough signal': 'unk' };
const moveChip = c => c.intent_band
  ? `<span class="mv ${MOVE_CLS[c.intent_band] || 'unk'}" data-tip="<b>${esc(c.intent_band)}</b><br>${esc(((c.intent && c.intent.signals) || []).filter(x => x.points).slice(0, 3).map(x => `${x.points > 0 ? '+' : ''}${x.points} ${x.label}`).join(' · ') || 'Open the candidate for the reasoning')}">${esc(c.intent_band)} · ${Math.round(c.intent_score)}</span>`
  : '<span class="none">Not assessed</span>';

function moveStrip() {
  const n = b => CANDS.filter(c => c.intent_band === b).length;
  const assessed = CANDS.filter(c => c.intent_band).length;
  return `<div class="mvstrip" id="mvstrip">
    <div class="mvtxt"><b>Will they move?</b>
      <span>Who is worth calling first — from public career history, the offer against their estimated pay, the open-to-work flag and recent news on their employer. An indication, never a fact about a person.</span></div>
    <div class="mvcounts">
      ${[['Likely to move', 'likely'], ['Open to the right offer', 'open'], ['Settled', 'settled'], ['Not enough signal', 'unk']].map(([b, k]) =>
        `<span class="mv ${k}">${assessed ? n(b) : '–'} <i>${b}</i></span>`).join('')}
    </div>
    <div class="mvact">
      <button class="btn small" id="mv-now" ${CANDS.length ? '' : 'disabled'}>${assessed ? 'Re-assess' : 'Assess now'}</button>
      <button class="btn ghost small" id="mv-research" ${CANDS.length ? '' : 'disabled'} data-tip="Adds recent public news on each candidate's employer (layoffs, funding stress, acquisitions…). One web-enabled model call for all employers; every item must carry a source link.">+ Check employer news</button>
    </div>
    <div class="mvprog hidden" id="mv-prog"></div>
  </div>`;
}
function wireMoveStrip() {
  const run = async (research) => {
    const prog = $('#mv-prog'); const btns = $$('#mvstrip button');
    btns.forEach(b => { b.disabled = true; });
    try {
      if (!research) {
        const r = await api('POST', `/api/mandates/${MID}/intent`, { research: false });
        toast(`Assessed ${r.assessed} candidate${r.assessed === 1 ? '' : 's'} from what is already known`);
      } else {
        prog.classList.remove('hidden'); prog.textContent = 'Starting…';
        const { job } = await api('POST', `/api/mandates/${MID}/intent`, { research: true });
        const res = await pollJob(job, (p, msg) => { const el = $('#mv-prog'); if (el) el.textContent = `${msg || ''} ${Math.round(p)}%`; });
        const r = res.research || {};
        toast(res.researchError ? `Scored from career history — employer news failed: ${res.researchError}`
          : `Assessed ${res.assessed} · employer news checked for ${r.checked || 0} compan${r.checked === 1 ? 'y' : 'ies'}${r.cached ? ` (${r.cached} already on file)` : ''}`, !!res.researchError);
      }
      await loadDash();
      if (route === 'shortlist') await VIEWS.shortlist();
    } catch (e) { toast(e.message, true); btns.forEach(b => { b.disabled = !CANDS.length; }); prog && prog.classList.add('hidden'); }
  };
  $('#mv-now')?.addEventListener('click', () => run(false));
  $('#mv-research')?.addEventListener('click', () => run(true));
}

function intentBlock(c) {
  const i = c.intent;
  if (!c.intent_band || !i || !Array.isArray(i.signals)) return '';
  const kind = { explicit: 'stated on profile', profile: 'from profile', derived: 'from career history', modelled: 'modelled estimate', researched: 'sourced news' };
  return `<div class="dblock"><h5>Will they move? <span class="mv ${MOVE_CLS[c.intent_band] || 'unk'}">${esc(c.intent_band)} · ${Math.round(c.intent_score)}</span>
      <span class="tag">${esc(i.confidence)} confidence</span></h5>
    <p class="mvbase">Starts at ${i.base} (most people are not looking on any given day), then each signal moves it:</p>
    <ul class="mvsig">${i.signals.map(sg => `<li><b class="pts ${sg.points > 0 ? 'up' : sg.points < 0 ? 'down' : ''}">${sg.points > 0 ? '+' : ''}${sg.points}</b>
      <span><b>${esc(sg.label)}</b> <em>${esc(kind[sg.kind] || '')}</em><br>${esc(sg.evidence)}${(sg.urls || []).map((u, n) => ` <a href="${esc(u)}" target="_blank" rel="noopener">source ${n + 1} ↗</a>`).join('')}</span></li>`).join('') || '<li style="color:var(--muted)">No signals could be evaluated.</li>'}</ul>
    ${(i.unknown || []).length ? `<p class="mvunk"><b>Could not evaluate:</b> ${i.unknown.map(u => esc(u.why)).join(' ')}</p>` : ''}
    ${(i.pitch || []).length ? `<h6>How to approach</h6><ul class="mvlist">${i.pitch.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${(i.probes || []).length ? `<h6>Worth asking</h6><ul class="mvlist">${i.probes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <p class="mvcaveat">${esc(i.caveat)}</p></div>`;
}

/* ── PUBLISH THE JD ────────────────────────────────────────────────────────── */
let PUB_SALARY = false;
const PUB_COPY = {};
async function copyText(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(`${what} — paste it into the board`); }
  catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); toast(`${what} — paste it into the board`); } catch { toast('Copy failed — select the text and copy it by hand', true); } t.remove(); }
}
VIEWS.publish = async () => {
  const kit = await api('GET', `/api/mandates/${MID}/publish${PUB_SALARY ? '?salary=1' : ''}`);
  const boards = kit.platforms.filter(p => !p.share), shares = kit.platforms.filter(p => p.share);
  const tr = k => kit.tracker[k] || {};
  const onBoard = kit.platforms.filter(p => ['posted', 'live'].includes(tr(p.key).status)).length;
  const applicants = Object.values(kit.tracker).reduce((a, r) => a + (r.applicants || 0), 0);
  const stCls = { live: 'ok', posted: 'ok', paused: 'warn', closed: '', draft: '' };
  let n = 0;
  const board = p => {
    const t = tr(p.key), fields = Object.entries(p.fields);
    const id = k => { const key = `c${++n}`; PUB_COPY[key] = k; return key; };
    return `<div class="card pubcard" data-p="${p.key}">
      <div class="card-head">
        <div><h3>${esc(p.label)} ${p.holdsAccess ? '<span class="tag ok">you have access</span>' : ''} ${t.status ? `<span class="tag ${stCls[t.status] || ''}">${esc(t.status)}</span>` : ''}</h3><p>${esc(p.how)}</p></div>
        <div class="right">${p.postUrl ? `<a class="btn ghost small" href="${esc(p.postUrl)}" target="_blank" rel="noopener">Open ${esc(p.label)} ↗</a>` : ''}
          <button class="btn small" data-copy="${id(p.body)}" data-what="${esc(p.label)} ${p.format === 'html' ? 'HTML' : 'text'}">Copy ${p.format === 'html' ? 'HTML' : 'text'}</button></div>
      </div>
      <div class="card-body">
        ${fields.length ? `<div class="pubfields">${fields.map(([k, v]) => `<div class="pf"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span>
          <button class="btn ghost small" data-copy="${id(v)}" data-what="${esc(k)}">Copy</button></div>`).join('')}</div>` : ''}
        <details class="pubdet"><summary>Preview the ${p.share ? 'message' : 'full text'} <span class="hint">${p.words} words</span></summary>
          <textarea class="pubbody" readonly rows="11">${esc(p.body)}</textarea></details>
        ${(p.tips || []).length ? `<ul class="pubtips">${p.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${p.share ? '' : `<div class="pubtrack">
          <label>Status<select data-st>${kit.statuses.map(x => `<option ${t.status === x || (!t.status && x === 'draft') ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
          <label class="grow">Link to the live posting<input data-url placeholder="https://…" value="${esc(t.posting_url || '')}"></label>
          <label>Applicants<input data-ap type="number" min="0" value="${t.applicants ?? ''}" placeholder="—"></label>
          <label class="grow">Notes<input data-nt value="${esc(t.notes || '')}" placeholder="e.g. sponsored, expires 30 Oct"></label>
          <button class="btn small" data-save="${p.key}">Save</button>
        </div>`}
      </div></div>`;
  };
  $('#view').innerHTML = `
    ${kit.hasJD ? '' : `<div class="callout warn"><span>▤</span><div><b>No JD document yet.</b> This posting is built from the mandate form alone. Run The Super CHRO for a fuller, better-written JD, then come back.</div></div>`}
    <div class="card" style="margin-bottom:16px"><div class="card-head">
      <div><h3>Publish “${esc(kit.posting.title || 'this role')}”</h3>
      <p>One public-safe posting, tailored to each board. <b>You press the final Post button</b> — HireAI never posts for you, because most boards offer no posting API to outside tools and automating a logged-in session breaches their terms. ${esc(kit.internalOnly)}</p></div>
      <div class="right"><label class="chip ${PUB_SALARY ? 'on' : ''}"><input type="checkbox" id="pub-salary" ${PUB_SALARY ? 'checked' : ''}><span class="tick">✓</span>Show the salary band</label></div></div>
      <div class="card-body">
        <div class="tiles" style="margin-bottom:${kit.issues.length || kit.wording.length ? 14 : 0}px">
          <div class="tile"><div class="lbl">On a board</div><div class="val">${onBoard}</div><div class="sub">of ${boards.length} boards tracked</div></div>
          <div class="tile t2"><div class="lbl">Applicants entered</div><div class="val">${applicants || '—'}</div><div class="sub">typed in by you — never estimated</div></div>
        </div>
        ${kit.wording.map(w => `<div class="callout warn"><span>⚠</span><div><b>${esc(w.category)} wording: “${esc(w.term)}”.</b> ${esc(w.why)} ${esc(w.suggestion)} Edit the JD before you post.</div></div>`).join('')}
        ${kit.issues.map(i => `<div class="callout ${i.level === 'info' ? 'info' : 'warn'}"><span>${i.level === 'block' ? '⛔' : i.level === 'info' ? 'ℹ' : '⚠'}</span><div>${i.level === 'block' ? '<b>Fix before posting:</b> ' : ''}${esc(i.text)}</div></div>`).join('')}
      </div></div>
    <div class="section-label">Job boards</div>
    ${boards.map(board).join('')}
    <div class="section-label" style="margin-top:20px">Spread the word</div>
    ${shares.map(board).join('')}`;
  $('#pub-salary').addEventListener('change', e => { PUB_SALARY = e.target.checked; VIEWS.publish(); });
  $$('#view [data-copy]').forEach(b => b.addEventListener('click', () => copyText(PUB_COPY[b.dataset.copy], `${b.dataset.what || 'Text'} copied`)));
  $$('#view [data-save]').forEach(b => b.addEventListener('click', async () => {
    const root = b.closest('.pubcard');
    try {
      await api('POST', `/api/mandates/${MID}/posting`, { platform: b.dataset.save, status: $('[data-st]', root).value,
        url: $('[data-url]', root).value, applicants: $('[data-ap]', root).value, notes: $('[data-nt]', root).value });
      toast('Saved'); const y = window.scrollY; await VIEWS.publish(); window.scrollTo({ top: y });
    } catch (e) { toast(e.message, true); }
  }));
};


VIEWS.shortlist = async () => {
  await loadDash();
  const poolTotal = (DASH.pool && DASH.pool.total) || 0;
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <div><h3>Shortlist <span class="tag">${CANDS.length}</span></h3>
        <p>The candidates The Talent Churner put forward${poolTotal ? `, from ${poolTotal} sourced` : ''} — then validated, benchmarked and scored by the agents below it. Click any row for the full assessment.
        ${poolTotal > CANDS.length ? `<button class="link-cta" data-go="talent" style="padding:0;margin-left:4px">See all ${poolTotal} sourced →</button>` : ''}</p></div>
        <div class="right"><a class="btn ghost small" href="/api/mandates/${MID}/candidates.csv" download>Download CSV</a></div>
      </div>
      <div class="card-body">
        ${moveStrip()}
        <div class="filters">
          <input id="f-search" placeholder="Search name, company, title, skill…">
          <select id="f-move"><option value="">Any movement signal</option><option>Likely to move</option><option>Open to the right offer</option><option>Settled</option><option>Not enough signal</option><option>Not assessed</option></select>
          <select id="f-band"><option value="">All bands</option><option>A</option><option>B</option><option>C</option><option>D</option></select>
          <select id="f-stage"><option value="">All stages</option><option value="sourced">Sourced</option><option value="validated">Validated</option><option value="benchmarked">Benchmarked</option><option value="scored">Scored</option></select>
          <label class="chip"><input type="checkbox" id="f-comp"><span class="tick">✓</span>At a competitor</label>
          <label class="chip"><input type="checkbox" id="f-mail"><span class="tick">✓</span>Has email</label>
          <span class="hint" id="f-count" style="margin-left:auto"></span>
        </div>
        <div id="cand-table"></div>
      </div>
    </div>`;
  $$('#view [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));

  const paint = () => {
    const q = $('#f-search').value.toLowerCase().trim();
    const band = $('#f-band').value, stage = $('#f-stage').value, move = $('#f-move').value;
    const onlyComp = $('#f-comp').checked, onlyMail = $('#f-mail').checked;
    const rows = CANDS.filter(c => {
      if (band && !String(c.band || '').toUpperCase().startsWith(band)) return false;
      if (stage && c.stage !== stage) return false;
      if (move && (c.intent_band || 'Not assessed') !== move) return false;
      if (onlyComp && !c.is_competitor) return false;
      if (onlyMail && !c.email) return false;
      if (!q) return true;
      return [c.name, c.current_company, c.current_title, c.location, (c.skills || []).join(' ')]
        .join(' ').toLowerCase().includes(q);
    });
    $('#f-count').textContent = `${rows.length} of ${CANDS.length}`;
    $('#cand-table').innerHTML = rows.length ? `<div class="tablewrap"><table class="dt">
      <thead><tr><th>#</th><th>Score</th><th>Band</th><th>Name</th><th>Current designation</th><th>Company</th>
      <th>Exp</th><th>Email</th><th>Phone</th><th>Bench fit</th><th>Will they move?</th><th>Stage</th><th>Data</th></tr></thead>
      <tbody>${rows.map(c => `<tr class="cand-row" data-id="${c.id}">
        <td><span class="rankbubble">${c.rank ?? '—'}</span></td>
        <td>${c.score != null ? `<span class="scorechip">${fmt(c.score)}<i><b style="width:${c.score}%;background:${bandColor(c.band)}"></b></i></span>` : '<span style="color:var(--muted)">—</span>'}</td>
        <td>${c.band ? `<span class="bandtag ${bandClass(c.band)}">${esc(c.band.split('·')[0].trim())}</span>` : ''}</td>
        <td class="strong">${esc(c.name)}${c.is_competitor ? ' <span class="tag warn">comp</span>' : ''}</td>
        <td>${esc(c.current_title)}</td><td>${esc(c.current_company)}</td>
        <td class="num">${esc(c.experience_years)}</td>
        <td>${c.email ? `<a href="mailto:${esc(c.email)}" class="mailcell">${esc(c.email)}</a>${c.contact_confidence === 'pattern' ? ' <span class="tag warn">pattern</span>' : ''}` : '<span class="none">Not available</span>'}</td>
        <td>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '<span class="none">Not available</span>'}</td>
        <td class="num">${c.competitor_fit != null ? `${c.competitor_fit}/5` : '—'}</td>
        <td>${moveChip(c)}</td>
        <td><span class="tag ${c.stage === 'scored' ? 'ok' : ''}">${esc(c.stage)}</span></td>
        <td style="white-space:nowrap"><button class="btn ghost small" data-notice="${c.id}" title="Generate the Article-14 privacy notice for this candidate">Notice</button> <button class="btn ghost small" data-erase="${c.id}" title="Erase this candidate everywhere — ledger, pool, run outputs and exports (data-subject request)">Forget</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No candidates match these filters.</div>';
    $$('#cand-table .cand-row').forEach(r => r.addEventListener('click', () => openDrawer(Number(r.dataset.id))));
    $$('#cand-table [data-erase]').forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      const id = Number(b.dataset.erase); const c = CANDS.find(x => x.id === id) || {};
      if (!confirm(`Erase ${c.name || 'this candidate'} completely?\n\nRemoves them from the ledger, the sourced pool, all agent run outputs, and any exported files for this mandate. This cannot be undone, and existing exports are deleted (regenerate a clean one after).`)) return;
      try {
        const r = await api('POST', `/api/mandates/${MID}/erase`, { id, reason: 'data subject erasure request' });
        if (r.ok) { toast(`Erased ${r.name || 'candidate'} — ${r.runsScrubbed} run output(s) scrubbed, ${r.exportsRemoved} export(s) removed`); await loadDash().catch(() => {}); }
        else toast(r.error || 'Erase failed', true);
      } catch (err) { toast(err.message, true); }
    }));
    $$('#cand-table [data-notice]').forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        const r = await api('GET', `/api/mandates/${MID}/notice?id=${Number(b.dataset.notice)}`);
        if (r.notice) noticeModal(r.notice, r.region); else toast('Could not generate notice', true);
      } catch (err) { toast(err.message, true); }
    }));
  };
  ['#f-search', '#f-band', '#f-stage', '#f-move'].forEach(x => $(x).addEventListener('input', paint));
  wireMoveStrip();
  ['#f-comp', '#f-mail'].forEach(x => $(x).addEventListener('change', e => {
    e.target.closest('.chip').classList.toggle('on', e.target.checked); paint();
  }));
  paint();
};

/* ── BRIEF vs REALITY ──────────────────────────────────────────────────────── */
VIEWS.reality = async () => {
  const d = await api('GET', `/api/mandates/${MID}/adjustments`).catch(() => ({ adjustments: [], pending: 0 }));
  const all = d.adjustments || [];
  const pending = all.filter(a => a.status === 'pending');
  const done = all.filter(a => a.status !== 'pending');
  const SEV = { blocking: ['bad', 'Blocking'], high: ['warn', 'High'], medium: ['', 'Medium'], low: ['', 'Low'] };

  const card = a => {
    const [cls, lbl] = SEV[a.severity] || ['', a.severity];
    const advisory = String(a.field).startsWith('advisory:');
    return `<div class="adj ${a.status}" data-adj="${a.id}">
      <div class="adj-head">
        <span class="tag ${cls}">${lbl}</span>
        <b>${esc(a.label)}</b>
        <span class="tag">${esc(a.agent.replace(/_/g, ' '))}</span>
        ${a.status !== 'pending' ? `<span class="tag ${a.status === 'accepted' ? 'ok' : ''}">${a.status}</span>` : ''}
      </div>
      <div class="adj-diff">
        <div class="side now"><span class="l">Brief says</span><div class="v">${esc(a.current_value) || '<i>empty</i>'}</div></div>
        <div class="arrow">→</div>
        <div class="side next"><span class="l">${advisory ? 'Advisory' : 'Market says'}</span>
          ${a.status === 'pending' && !advisory
            ? `<textarea class="v edit" data-val="${a.id}">${esc(a.proposed_value)}</textarea>`
            : `<div class="v">${esc(a.applied_value || a.proposed_value)}</div>`}</div>
      </div>
      ${a.reason ? `<p class="adj-why"><b>Why:</b> ${esc(a.reason)}</p>` : ''}
      ${a.evidence ? `<p class="adj-why"><b>Evidence:</b> ${esc(a.evidence)}</p>` : ''}
      ${a.impact ? `<p class="adj-why"><b>If accepted:</b> ${esc(a.impact)}</p>` : ''}
      ${advisory ? '<p class="adj-why" style="color:var(--muted)">This one names no mandate field, so it cannot be applied automatically — change the mandate yourself if you agree.</p>' : ''}
      ${a.status === 'pending' && !advisory ? `<div class="adj-acts">
        <button class="btn small" data-accept="${a.id}">Accept &amp; update the brief</button>
        <button class="btn ghost small" data-reject="${a.id}">Keep the brief as-is</button>
      </div>` : ''}
    </div>`;
  };

  $('#view').innerHTML = `
    <div class="callout ${pending.length ? 'warn' : 'ok'}"><span>⚖</span><div>
      ${pending.length
        ? `<b>${pending.length} open finding${pending.length === 1 ? '' : 's'}.</b> Each agent checks the mandate against what it actually found in the market. Accepting a change <b>writes it into the brief</b>, and every agent below it re-runs against the corrected version instead of serving its stored answer. You can edit the proposed value before accepting.`
        : `<b>No open findings.</b> Either the agents haven't run yet, or the brief holds up against what they found in the market.`}
    </div></div>
    ${pending.length ? `<div style="display:flex;gap:9px;margin-bottom:16px">
      <button class="btn" id="adj-all-accept">Accept all ${pending.length}</button>
      <button class="btn ghost" id="adj-all-reject">Reject all</button>
      <span class="hint" style="margin-left:auto" id="adj-stale"></span>
    </div>` : ''}
    <div id="adj-list">${pending.map(card).join('')}</div>
    ${done.length ? `<div class="section-label">Already decided</div><div id="adj-done">${done.map(card).join('')}</div>` : ''}`;

  const wire = () => {
    $$('#view [data-accept]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.accept;
      const edited = $(`[data-val="${id}"]`);
      resolveAdj({ id: Number(id), status: 'accepted', value: edited ? edited.value : null });
    }));
    $$('#view [data-reject]').forEach(b => b.addEventListener('click', () =>
      resolveAdj({ id: Number(b.dataset.reject), status: 'rejected' })));
    $('#adj-all-accept')?.addEventListener('click', () => resolveAdj({ all: 'accept' }));
    $('#adj-all-reject')?.addEventListener('click', () => resolveAdj({ all: 'reject' }));
  };
  wire();
};

async function resolveAdj(body) {
  try {
    const r = await api('POST', `/api/mandates/${MID}/adjustments`, body);
    MANDATES = await api('GET', '/api/mandates').catch(() => MANDATES);
    if (r.stale && r.stale.length) {
      toast(`Brief updated — ${r.staleNames.join(', ')} now sit on an outdated brief. ReRun them for output that matches.`);
    } else {
      toast('Recorded.');
    }
    await VIEWS.reality();
    await loadDash();
  } catch (e) { toast(e.message, true); }
}

/* ── SCORECARD ─────────────────────────────────────────────────────────────── */
VIEWS.scorecard = async () => {
  await loadDash();
  const render = () => {
    const total = CRITERIA.reduce((a, c) => a + Number(c.weight || 0), 0);
    $('#view').innerHTML = `
      <div class="callout info">
        <span>◑</span><div><b>Move a weight and the whole shortlist re-ranks instantly.</b> The Scorer's job is the 1–5 judgement on each criterion with its evidence; the arithmetic lives here. Changing a weight costs nothing — no model call, no tokens — so try the versions of this decision your leadership team would argue for.</div>
      </div>
      <div class="g-2-1">
        <div class="card">
          <div class="card-head">
            <div><h3>Criteria &amp; weights</h3><p>Proposed by The Super CHRO against category norms. Yours to change.</p></div>
            <div class="right"><button class="btn ghost small" id="w-even">Even out</button><button class="btn ghost small" id="w-reset">Reset to CHRO</button></div>
          </div>
          <div class="card-body">
            <div class="wgrid">${CRITERIA.map(c => `
              <div class="wrow" data-crit="${esc(c.name)}">
                <div><div class="wname">${esc(c.name)}${c.owner && c.owner !== 'chro' && c.owner !== 'default' ? ` <span class="tag">${esc(c.owner.replace('_', ' '))}</span>` : ''}</div>
                  ${c.description ? `<div class="wdesc">${esc(c.description)}</div>` : ''}
                  ${c.category_norm ? `<div class="wdesc"><b>Category norm:</b> ${esc(c.category_norm)}</div>` : ''}</div>
                <input type="range" min="0" max="50" step="1" value="${c.weight}" data-w="${esc(c.name)}">
                <div class="wnum"><input type="number" min="0" max="100" value="${c.weight}" data-n="${esc(c.name)}"><span style="color:var(--muted)">%</span></div>
              </div>`).join('')}</div>
            <div class="wtotal">Total weight <b class="${total === 100 ? 'ok' : 'warn'}" id="w-total">${total}</b>%
              <span style="color:var(--muted)">${total === 100 ? '· balanced' : '· scores are normalised to 100, so any total works — but 100 keeps the weights readable'}</span>
              <button class="btn small" id="w-apply" style="margin-left:auto">Apply &amp; re-rank</button></div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3>Live ranking</h3><p id="rank-note">Updates the moment you apply a change.</p></div></div>
          <div class="card-body" id="live-rank"></div>
        </div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><h3>Scoring anchors</h3><p>What a 1, a 3 and a 5 mean on each criterion — the rubric The Scorer applied.</p></div></div>
        <div class="card-body"><div class="tablewrap"><table class="dt">
          <thead><tr><th>Criterion</th><th>Weight</th><th>Score 1</th><th>Score 3</th><th>Score 5</th><th>Admissible evidence</th></tr></thead>
          <tbody>${CRITERIA.map(c => `<tr><td class="strong">${esc(c.name)}</td><td class="num">${c.weight}%</td>
            <td>${esc(c.anchor_1) || '—'}</td><td>${esc(c.anchor_3) || '—'}</td><td>${esc(c.anchor_5) || '—'}</td><td>${esc(c.evidence) || '—'}</td></tr>`).join('')}</tbody>
        </table></div></div>
      </div>`;
    paintRank();
    wireWeights();
  };
  const paintRank = () => {
    const scored = CANDS.filter(c => c.score != null).slice(0, 12);
    $('#live-rank').innerHTML = scored.length
      ? barsH(scored.map(c => ({ label: c.name, sub: c.current_company, value: c.score, color: bandColor(c.band), tipLabel: 'Score', note: c.band })), { max: 100 })
      : '<div class="empty">Run The Scorer to see the ranking.</div>';
  };
  const wireWeights = () => {
    const sync = (name, val) => {
      const r = $(`[data-w="${CSS.escape(name)}"]`), n = $(`[data-n="${CSS.escape(name)}"]`);
      if (r) r.value = val; if (n) n.value = val;
      const c = CRITERIA.find(x => x.name === name); if (c) c.weight = Number(val);
      const t = CRITERIA.reduce((a, x) => a + Number(x.weight || 0), 0);
      const el = $('#w-total'); el.textContent = t; el.className = t === 100 ? 'ok' : 'warn';
    };
    $$('[data-w]').forEach(r => r.addEventListener('input', e => sync(e.target.dataset.w, e.target.value)));
    $$('[data-n]').forEach(n => n.addEventListener('input', e => sync(e.target.dataset.n, e.target.value)));
    $('#w-apply').addEventListener('click', apply);
    $('#w-even').addEventListener('click', () => {
      const each = Math.round(100 / CRITERIA.length);
      CRITERIA.forEach(c => sync(c.name, each)); apply();
    });
    $('#w-reset').addEventListener('click', async () => {
      await api('POST', `/api/mandates/${MID}/weights`, { criteria: CRITERIA.map(c => ({ ...c, weight: c.weight })) });
      toast('Reset needs The Super CHRO to have run — re-run that agent to restore its weights', true);
    });
  };
  const apply = async () => {
    const weights = Object.fromEntries(CRITERIA.map(c => [c.name, Number(c.weight) || 0]));
    const btn = $('#w-apply'); btn.disabled = true; btn.textContent = 'Re-ranking…';
    try {
      const r = await api('POST', `/api/mandates/${MID}/weights`, { weights });
      CANDS = r.candidates; CRITERIA = r.criteria;
      paintRank();
      $('#rank-note').textContent = `Re-ranked ${r.recomputed} candidate${r.recomputed === 1 ? '' : 's'} from the stored judgements — no model call.`;
      toast(`Re-ranked ${r.recomputed} candidates instantly`);
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = 'Apply & re-rank'; }
  };
  render();
};

/* ── JOB DESCRIPTION ───────────────────────────────────────────────────────── */
VIEWS.jd = async () => {
  const jd = await api('GET', `/api/mandates/${MID}/jd`).catch(() => ({ empty: true }));
  if (jd.empty) {
    $('#view').innerHTML = `<div class="callout warn"><span>▤</span><div><b>No job description yet.</b> The Super CHRO writes it — run agent 3 and it appears here as an editable document, and as the doctrine The Talent Churner sources against.</div></div>
      <button class="btn" data-go="agents">Open the runner →</button>`;
    $('#view [data-go]').addEventListener('click', () => go('agents'));
    return;
  }
  const list = (t, a) => (a && a.length) ? `<h4>${t}</h4><ul>${a.map(x => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ul>` : '';
  const sal = jd.salary_benchmark || {};
  const exp = jd.experience || {}, sk = jd.skills || {}, edu = jd.education || {}, sw = jd.swot || {};
  $('#view').innerHTML = `
    <div class="card"><div class="card-head">
      <div><h3>${esc(jd.title || 'Job Description')}</h3><p>${esc(jd.objective || '')}</p></div>
      <div class="right"><button class="btn ghost small" data-go="reports">Export →</button></div></div>
      <div class="card-body jd">
        <div class="kvgrid" style="margin-bottom:18px">
          <dt>Reports to</dt><dd>${esc(jd.reports_to) || '—'}</dd>
          <dt>Team</dt><dd>${esc(jd.team) || '—'}</dd>
          <dt>Location</dt><dd>${esc(jd.location) || '—'}</dd>
          <dt>Work model</dt><dd>${esc(jd.work_model) || '—'}</dd>
          <dt>Experience</dt><dd>${esc(exp.years) || '—'}</dd>
          <dt>Education</dt><dd>${esc(edu.required) || '—'}${edu.preferred ? ` · preferred: ${esc(edu.preferred)}` : ''}</dd>
        </div>
        ${edu.note ? `<div class="callout info"><span>◆</span><div>${esc(edu.note)}</div></div>` : ''}
        ${list('Responsibilities', jd.responsibilities)}
        ${list('First 30 / 60 / 90 days', jd.day_one_to_ninety)}
        ${list('Must-have experience', exp.must_have)}
        ${list('Good to have', exp.good_to_have)}
        ${list('Disqualifying', exp.disqualifying)}
        ${list('Core skills', sk.core)}
        ${list('Additional skills — what separates strong from average', sk.additional)}
        ${list('Emerging skills — what will matter in 24 months', sk.emerging)}
        ${list('The kinds of work they must have done', jd.work_aspects)}
        ${list('Screening questions', jd.screening_questions)}
        ${jd.category_context ? `<h4>Category context</h4><p>${esc(jd.category_context)}</p>` : ''}
      </div>
    </div>

    <div class="g2" style="margin-top:16px">
      <div class="card"><div class="card-head"><div><h3>Salary benchmark</h3></div></div>
        <div class="card-body"><div class="kvgrid">
          <dt>Market P50</dt><dd>${esc(sal.market_p50) || '—'}</dd>
          <dt>Market P75</dt><dd>${esc(sal.market_p75) || '—'}</dd>
          <dt>Your budget</dt><dd>${esc(sal.mandate_budget) || '—'}</dd>
          <dt>Recommended position</dt><dd>${esc(sal.position) || '—'}</dd>
          <dt>Structure</dt><dd>${esc(sal.structure) || '—'}</dd>
        </div></div></div>
      <div class="card"><div class="card-head"><div><h3>SWOT — the role as a talent offer</h3></div></div>
        <div class="card-body"><div class="swot">
          ${[['s', 'Strengths', sw.strengths], ['w', 'Weaknesses', sw.weaknesses], ['o', 'Opportunities', sw.opportunities], ['t', 'Threats', sw.threats]]
            .map(([k, t, arr]) => `<div class="q ${k}"><h6>${t}</h6><ul style="padding-left:15px;margin:0">${(arr || []).map(x => `<li style="font-size:12px">${esc(x)}</li>`).join('') || '<li style="color:var(--muted)">—</li>'}</ul></div>`).join('')}
        </div></div></div>
    </div>

    ${(jd.where_to_look || []).length ? `<div class="card" style="margin-top:16px">
      <div class="card-head"><div><h3>Where to look for this talent</h3><p>The Talent Churner sources against exactly this list.</p></div></div>
      <div class="card-body"><div class="tablewrap"><table class="dt">
        <thead><tr><th>Source</th><th>What it holds</th><th>How to search it</th><th>Expected yield</th></tr></thead>
        <tbody>${jd.where_to_look.map(w => `<tr><td class="strong">${esc(w.source)}</td><td>${esc(w.why)}</td><td>${esc(w.how)}</td><td class="num">${esc(w.expected_yield)}</td></tr>`).join('')}</tbody>
      </table></div></div></div>` : ''}

    ${(jd.sop || []).length ? `<div class="card" style="margin-top:16px">
      <div class="card-head"><div><h3>Sourcing SOP</h3><p>The step-by-step process The Talent Churner executes as doctrine.</p></div></div>
      <div class="card-body"><div class="sop">${jd.sop.map((s, i) => `<div class="sopstep">
        <div class="n">${s.step || i + 1}</div>
        <div><b>${esc(s.name)}</b><p>${esc(s.action)}</p>
        <small>Owner: ${esc(s.owner) || '—'} · Output: ${esc(s.output) || '—'}${s.quality_bar ? ` · Bar: ${esc(s.quality_bar)}` : ''}</small></div>
      </div>`).join('')}</div></div></div>` : ''}`;
  $$('#view [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
};

/* ── MARKET ────────────────────────────────────────────────────────────────── */
VIEWS.market = async () => {
  const mk = await api('GET', `/api/mandates/${MID}/market`).catch(() => ({ empty: true }));
  if (mk.empty) {
    $('#view').innerHTML = `<div class="callout warn"><span>◈</span><div><b>No market map yet.</b> Competitor's Eye builds it — run agent 6 to see how the category demands, staffs, pays and educates this role, and who holds it at each competitor.</div></div>
      <button class="btn" data-go="agents">Open the runner →</button>`;
    $('#view [data-go]').addEventListener('click', () => go('agents'));
    return;
  }
  const c = mk.category || {}, comps = mk.competitors || [];
  const money = v => { const n = Number(String(v || '').replace(/[^\d.]/g, '')); return Number.isFinite(n) && n ? n : null; };
  const band = [
    { label: 'P25', raw: c.salary_p25 || '—', v: money(c.salary_p25) },
    { label: 'P50', raw: c.salary_p50 || '—', v: money(c.salary_p50) },
    { label: 'P75', raw: c.salary_p75 || '—', v: money(c.salary_p75) },
    { label: 'P90', raw: c.salary_p90 || '—', v: money(c.salary_p90) }
  ];
  const align = String(c.jd_alignment || '').toLowerCase();
  const alignCls = align.startsWith('aligned') ? 'ok' : align.includes('mis') ? 'warn' : 'info';
  $('#view').innerHTML = `
    <div class="tiles">
      <div class="tile"><div class="lbl">Category demand</div><div class="val" style="font-size:17px;line-height:1.35">${esc(String(c.demand || '—')).slice(0, 90)}</div></div>
      <div class="tile t2"><div class="lbl">Avg in role / company</div><div class="val">${esc(c.avg_headcount_per_company) || '—'}</div><div class="sub">typical team size for this role</div></div>
      <div class="tile t3"><div class="lbl">Category median</div><div class="val" style="font-size:22px">${esc(c.salary_p50) || '—'}</div><div class="sub">your budget: <b>${esc(c.our_budget) || '—'}</b></div></div>
      <div class="tile t4"><div class="lbl">Budget vs median</div><div class="val" style="color:${Number(c.budget_vs_p50_pct) < 0 ? 'var(--bad)' : 'var(--ok)'}">${c.budget_vs_p50_pct != null ? `${c.budget_vs_p50_pct > 0 ? '+' : ''}${c.budget_vs_p50_pct}%` : '—'}</div><div class="sub">${esc(c.budget_percentile) || ''}</div></div>
    </div>

    <div class="callout ${alignCls}"><span>◆</span><div><b>Is our JD in line with how the category uses this profile?</b> ${esc(c.jd_alignment) || 'Not assessed.'}</div></div>

    <div class="g2" style="margin-bottom:16px">
      <div class="card"><div class="card-head"><div><h3>Compensation band</h3><p>The category range, with your budget marked.</p></div></div>
        <div class="card-body">${benchBar(band, money(c.our_budget))}</div></div>
      <div class="card"><div class="card-head"><div><h3>How the category uses this profile</h3></div></div>
        <div class="card-body"><p style="font-size:13px;color:var(--text-2);line-height:1.65;margin:0 0 12px">${esc(c.usage) || '—'}</p>
          <div class="kvgrid"><dt>Education expected</dt><dd>${esc(c.education_expected) || '—'}</dd></div></div></div>
    </div>

    <div class="card">
      <div class="card-head"><div><h3>Who holds this role at the competitors</h3><p>The bench your shortlist is measured against.</p></div></div>
      <div class="card-body">${comps.length ? `<div class="tablewrap"><table class="dt">
        <thead><tr><th>Company</th><th>Incumbent</th><th>Actual designation</th><th>Exp</th><th>Education</th><th>Previous employers</th><th>Achievements</th><th>Est. salary</th><th>Hired via</th><th>Manpower quality</th></tr></thead>
        <tbody>${comps.map(x => `<tr>
          <td class="strong">${esc(x.company)}</td><td>${esc(x.incumbent) || '—'}</td><td>${esc(x.designation) || '—'}</td>
          <td class="num">${esc(x.experience_years) || '—'}</td><td>${esc(x.education) || '—'}</td>
          <td>${esc(x.previous_employers) || '—'}</td><td>${esc(x.achievements) || '—'}</td>
          <td class="num">${esc(x.est_salary) || '—'}</td><td>${esc(x.hired_via) || '—'}</td><td>${esc(x.manpower_quality) || '—'}</td>
        </tr>`).join('')}</tbody></table></div>` : '<div class="empty">No competitor incumbents recorded.</div>'}</div>
    </div>`;
};

/* ── REPORTS ───────────────────────────────────────────────────────────────── */
VIEWS.reports = async () => {
  const [outputs, d] = await Promise.all([
    api('GET', `/api/mandates/${MID}/outputs`).catch(() => []),
    loadDash()
  ]);
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head"><div><h3>Generate the deliverable</h3>
        <p>Compiles the ranked shortlist, every scorecard with its reasoning, the job description and all agent output into one file.</p></div></div>
      <div class="card-body">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <select id="exp-format" style="padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface)">
            <option value="pptx">.pptx — Presentation</option><option value="docx">.docx — Document</option>
            <option value="xlsx">.xlsx — Spreadsheet</option><option value="pdf">.pdf — PDF</option>
          </select>
          <button class="btn" id="exp-btn">Generate &amp; download</button>
          <a class="btn ghost" href="/api/mandates/${MID}/candidates.csv" download>Shortlist CSV</a>
          <span class="hint">${d.counts.candidates} candidates · ${d.agents.filter(a => a.done && a.n >= 2).length} of ${d.agents.length - 1} agents complete</span>
        </div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><div><h3>Previously generated</h3></div></div>
      <div class="card-body"><div class="filelist" id="out-list">${outputs.length ? outputs.map(f => `
        <div class="filerow"><span class="ic">${esc(f.format.toUpperCase())}</span>
          <div style="min-width:0"><b>${esc(f.filename)}</b><small>${esc(f.summary || '')} · ${esc((f.created_at || '').slice(0, 10))}</small></div>
          <div class="acts"><a href="/api/outputs/${f.id}/download" download>Download</a></div></div>`).join('')
        : '<div class="empty">Nothing generated yet.</div>'}</div></div>
    </div>`;
  $('#exp-btn').addEventListener('click', doExport);
};

async function doExport() {
  const btn = $('#exp-btn'); btn.disabled = true; btn.textContent = 'Generating…';
  const mid = MID;
  try {
    const { job } = await api('POST', `/api/mandates/${mid}/export`, { format: $('#exp-format').value });
    const res = await pollJob(job);
    const a = document.createElement('a');
    a.href = `/api/outputs/${res.id}/download`; a.download = res.filename;
    document.body.appendChild(a); a.click(); a.remove();
    // The deliverable is out, so the mandate is closed out and the app offers
    // the next search. Nothing is discarded — it moves into the client history.
    const done = await api('POST', `/api/mandates/${mid}/complete`, {}).catch(() => null);
    MANDATES = await api('GET', '/api/mandates').catch(() => MANDATES);
    renderMandatePicker();
    openCompletion(res, done && done.stored);
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Generate & download'; }
}

// The close-out. States plainly what was stored, then resets the app to the
// start screen so the next search begins from the client book.
function openCompletion(res, stored) {
  const m = MANDATES.find(x => x.id === MID) || {};
  $('#decision').innerHTML = `
    <div class="dec-box">
      <div class="dec-head ok">
        <div class="dec-sev"><span class="tag ok">Run complete</span></div>
        <h2>${esc(res.filename)}</h2>
        <p>Downloaded, and everything from this search is saved against <b>${esc(m.company || 'this client')}</b>. You can come back to it any time from the client list — re-open it, change the weights, or export it again in another format.</p>
      </div>
      <div class="dec-body">
        <div class="donegrid">
          <div class="donestat"><b>${stored ? stored.agents : res.agents}</b><span>agents run</span></div>
          <div class="donestat"><b>${stored ? stored.sourced : '—'}</b><span>talent sourced</span></div>
          <div class="donestat"><b>${stored ? stored.candidates : res.candidates}</b><span>shortlisted</span></div>
          <div class="donestat"><b>${stored ? stored.reports : 1}</b><span>report${stored && stored.reports === 1 ? '' : 's'}</span></div>
        </div>
        <p class="af-note" style="margin-top:16px">Stored in the database: every agent's full output, the sourced pool, the shortlist with its scorecards and reasoning, the job description, the market benchmark, and every file you have generated.</p>
      </div>
      <div class="dec-foot">
        <button class="btn grad" id="done-new">Start the next search</button>
        <button class="btn ghost" id="done-stay">Stay on this mandate</button>
      </div>
    </div>`;
  $('#decision').classList.remove('hidden');
  $('#done-new').addEventListener('click', () => { closeDecision(); startNewSearch(); });
  $('#done-stay').addEventListener('click', () => { closeDecision(); VIEWS.reports(); });
}

/* ═══════════════════ CANDIDATE DRAWER ═══════════════════ */
function openDrawer(id) {
  const c = CANDS.find(x => x.id === id);
  if (!c) return;
  const s = c.social || {}, ss = c.social_scores || {};
  const list = (t, a) => (a && a.length) ? `<div class="dblock"><h5>${t}</h5><ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
  const para = (t, v) => v ? `<div class="dblock"><h5>${t}</h5><p>${esc(v)}</p></div>` : '';
  const card = (c.scorecard || []).filter(x => x.criterion);
  $('#drawer').innerHTML = `
    <div class="drawer-head">
      <button class="iconbtn close" id="dr-close">✕</button>
      <h2>${esc(c.name)}</h2>
      <div class="meta">${esc([c.current_title, c.current_company, c.location].filter(Boolean).join(' · '))}</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
        ${c.score != null ? `<span class="bandtag ${bandClass(c.band)}" style="font-size:12px;padding:4px 12px">${fmt(c.score)} · ${esc(c.band)}</span>` : ''}
        ${c.rank ? `<span class="tag">Rank ${c.rank}</span>` : ''}
        ${c.is_competitor ? '<span class="tag warn">At a competitor</span>' : ''}
        ${c.competitor_fit != null ? `<span class="tag">Bench fit ${c.competitor_fit}/5</span>` : ''}
      </div>
    </div>
    <div class="drawer-body">
      <div class="dblock"><h5>Contact</h5>
        <div class="kvgrid">
          <dt>Email</dt><dd>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '<span style="color:var(--muted)">not found</span>'}</dd>
          <dt>Phone</dt><dd>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '<span style="color:var(--muted)">not found</span>'}</dd>
          <dt>Profile</dt><dd>${c.profile_url ? `<a href="${esc(c.profile_url)}" target="_blank" rel="noopener">${esc(c.profile_url.replace(/^https?:\/\//, ''))}</a>` : '—'}</dd>
          ${c.contact_source ? `<dt>Source</dt><dd>${esc(c.contact_source)}</dd>` : ''}
        </div>
        ${!c.email && !c.phone ? '<p style="font-size:11.5px;color:var(--muted);margin-top:7px">Contact details are looked up from verified sources, never generated. An empty field means none was found.</p>' : ''}
      </div>
      <div class="dblock"><h5>Profile</h5>
        <div class="kvgrid">
          <dt>Experience</dt><dd>${esc(c.experience_years) || '—'} years</dd>
          <dt>Education</dt><dd>${esc(c.education) || '—'}</dd>
          <dt>Est. compensation</dt><dd>${esc(c.est_comp) || '—'}</dd>
          <dt>Sourced via</dt><dd>${esc(c.source) || '—'}${c.source_detail ? ` · ${esc(c.source_detail)}` : ''}</dd>
        </div>
      </div>
      ${intentBlock(c)}
      ${(c.skills || []).length ? `<div class="dblock"><h5>Skills</h5><div class="chips">${c.skills.map(k => `<span class="chip" style="cursor:default">${esc(k)}</span>`).join('')}</div></div>` : ''}
      ${para('Career track', c.career_track)}
      ${para('Why they were surfaced', c.fit_notes)}
      ${(ss.sentiment != null || ss.intelligence != null || ss.professional_knowledge != null) ? `<div class="dblock"><h5>Social validation</h5>
        <div class="miniscores">
          <div class="miniscore"><div class="v">${ss.sentiment ?? '—'}</div><div class="l">Sentiment</div></div>
          <div class="miniscore"><div class="v">${ss.intelligence ?? '—'}</div><div class="l">Intelligence</div></div>
          <div class="miniscore"><div class="v">${ss.professional_knowledge ?? '—'}</div><div class="l">Knowledge</div></div>
        </div>${ss.sentiment_label ? `<p style="font-size:12px;color:var(--text-2);margin-top:9px">${esc(ss.sentiment_label)}</p>` : ''}</div>` : ''}
      ${para('Beyond the resume', c.beyond_resume)}
      ${list('Verified achievements', s.achievements)}
      ${list('Knowledge groups & communities', s.communities)}
      ${list('Speaking & publications', s.speaking)}
      ${list('Professional knowledge pursued', s.professional_knowledge)}
      ${list('Content focus', s.content)}
      ${para('Claim verification', s.verification)}
      ${para('Market position vs the bench', c.competitor_notes)}
      ${card.length ? `<div class="dblock"><h5>Balanced scorecard</h5>
        <div class="tablewrap"><table class="dt" style="min-width:0">
        <thead><tr><th>Criterion</th><th>Score</th><th>Weight</th><th>Pts</th><th>Evidence</th></tr></thead>
        <tbody>${card.map(r => `<tr><td class="strong">${esc(r.criterion)}</td>
          <td class="num">${esc(r.score)}/5</td><td class="num">${esc(r.weight ?? '')}${r.weight != null ? '%' : ''}</td>
          <td class="num">${esc(r.weighted ?? '')}</td><td>${esc(r.evidence)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
      ${para('Panel reasoning', c.rationale)}
      ${list('Flags & watch-outs', c.flags)}
      ${list('Evidence', c.evidence)}
    </div>`;
  $('#drawer').classList.add('open');
  $('#drawer-scrim').classList.add('open');
  $('#dr-close').addEventListener('click', closeDrawer);
}
function closeDrawer() { $('#drawer').classList.remove('open'); $('#drawer-scrim').classList.remove('open'); }
$('#drawer-scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

/* ═══════════════════ THEME / SHELL WIRING ═══════════════════ */
$('#btn-theme').addEventListener('click', () => {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  document.documentElement.setAttribute('data-theme', dark ? 'light' : 'dark');
  localStorage.setItem('hireai-theme', dark ? 'light' : 'dark');
});
$('#mandate-select').addEventListener('change', e => {
  const v = Number(e.target.value) || null;
  if (!v) { startNewSearch(); return; }
  MID = v;
  localStorage.setItem('hireai-mid', MID);
  go('dashboard');
});
function startNewSearch() {
  MID = null; PREFILL = null;
  localStorage.removeItem('hireai-mid');
  renderMandatePicker();
  go('start');
}
$('#burger').addEventListener('click', () => $('#rail').classList.toggle('open'));
$('#btn-runall').addEventListener('click', () => { go('agents').then(() => runAll()); });


/* ═══════════════════ START · CLIENT HISTORY ═══════════════════
   Where the app lands when nothing is in flight. A recruiter's next action is
   almost always another role for a client they already know, so the history is
   the primary surface and a blank form is the secondary one. */

let PREFILL = null;   // values to seed a NEW mandate with (never an edit of an old one)

VIEWS.start = async () => {
  const clients = await api('GET', '/api/clients').catch(() => []);
  const totals = clients.reduce((a, c) => ({
    mandates: a.mandates + c.mandates, sourced: a.sourced + (c.sourced || 0),
    candidates: a.candidates + (c.candidates || 0), reports: a.reports + (c.reports || 0)
  }), { mandates: 0, sourced: 0, candidates: 0, reports: 0 });

  $('#view').innerHTML = `
    <div class="hero">
      <div class="hero-copy">
        <span class="eyebrow">Start a search</span>
        <h2>Who are you hiring for?</h2>
        <p>Pick a client you have worked with and carry their last mandate over, or begin a new one. Everything from every previous run stays in the database — nothing is lost by starting again.</p>
        <div class="hero-acts">
          <button class="btn grad" id="new-client">＋ New client</button>
          ${clients.length ? `<span class="hint">${totals.mandates} mandate${totals.mandates === 1 ? '' : 's'} · ${totals.sourced} sourced · ${totals.candidates} shortlisted · ${totals.reports} report${totals.reports === 1 ? '' : 's'} on file</span>` : ''}
        </div>
      </div>
    </div>

    ${clients.length ? `
      <div class="section-label">Your clients</div>
      <div class="clientgrid">${clients.map((c, i) => `
        <button class="clientcard" data-client="${esc(c.company)}">
          <div class="cc-top">
            <div class="cc-mark m${i % 5}">${esc(c.company.slice(0, 2).toUpperCase())}</div>
            <div class="cc-id">
              <b>${esc(c.company)}</b>
              <span>${esc(c.industry || '—')}</span>
            </div>
            ${c.completed ? `<span class="tag ok">${c.completed} closed</span>` : ''}
          </div>
          <div class="cc-roles">${c.roles.slice(0, 3).map(r =>
            `<span class="cc-role ${r.status === 'completed' ? 'done' : ''}">${esc(r.role_title || 'Untitled role')}</span>`).join('')}
            ${c.roles.length > 3 ? `<span class="cc-role more">+${c.roles.length - 3}</span>` : ''}</div>
          <div class="cc-stats">
            <span><b>${c.mandates}</b> mandate${c.mandates === 1 ? '' : 's'}</span>
            <span><b>${c.sourced || 0}</b> sourced</span>
            <span><b>${c.candidates || 0}</b> shortlisted</span>
            <span><b>${c.reports || 0}</b> report${c.reports === 1 ? '' : 's'}</span>
          </div>
          <div class="cc-foot">Last activity ${esc((c.last_activity || '').slice(0, 10))} <span class="cc-go">Start a search →</span></div>
        </button>`).join('')}</div>` : `
      <div class="card"><div class="card-body"><div class="empty">
        No clients yet. Start your first search and this becomes your client book.
      </div></div></div>`}`;

  $('#new-client').addEventListener('click', () => { PREFILL = null; MID = null; go('mandate'); });
  $$('#view .clientcard').forEach(b => b.addEventListener('click', () => openAutofill(b.dataset.client)));
};

// The prompt. Selecting a client never silently rewrites the form — it asks,
// and it shows exactly what would be carried over before the user agrees.
async function openAutofill(company) {
  const r = await api('GET', `/api/clients/prefill?company=${encodeURIComponent(company)}`).catch(() => ({ found: false }));
  if (!r.found) { PREFILL = { company }; MID = null; return go('mandate'); }
  const m = r.mandate;

  $('#decision').innerHTML = `
    <div class="dec-box">
      <div class="dec-head">
        <div class="dec-sev"><span class="tag">Existing client</span></div>
        <h2>${esc(company)}</h2>
        <p>Your last mandate for this client was <b>${esc(m.role_title)}</b>${m.updated_at ? `, ${esc(String(m.updated_at).slice(0, 10))}` : ''}. Carry those settings over, or start this role from scratch?</p>
      </div>
      <div class="dec-body">
        <div class="af-note">Autofill copies the settings below into a <b>new</b> mandate. The old one is untouched and stays in your history.</div>
        <div class="tablewrap"><table class="dt" style="min-width:0">
          <tbody>${r.summary.map(([k, v]) =>
            `<tr><td class="strong" style="width:38%">${esc(k)}</td><td>${esc(String(v).slice(0, 160))}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="dec-foot">
        <button class="btn" id="af-yes">Autofill from this mandate</button>
        <button class="btn ghost" id="af-fresh">Start fresh for this client</button>
        <span class="dec-spacer"></span>
        <button class="btn ghost" id="af-cancel">Cancel</button>
      </div>
      <div class="dec-note">Starting fresh still keeps the client's own details — company, website, industry, size and stage — because those describe the company, not the role. Everything role-specific is left blank for you to fill.</div>
    </div>`;
  $('#decision').classList.remove('hidden');

  const begin = (values, msg) => {
    PREFILL = values; MID = null;
    localStorage.removeItem('hireai-mid');
    closeDecision(); renderMandatePicker(); go('mandate');
    toast(msg);
  };
  $('#af-yes').addEventListener('click', () => begin(m, `Prefilled from “${m.role_title}” — review it, change what differs, then save`));
  $('#af-fresh').addEventListener('click', () => begin(r.client_only, `${company} details carried over — fill in the new role`));
  $('#af-cancel').addEventListener('click', closeDecision);
}

/* ═══════════════════ MANDATE FORM ═══════════════════ */
let DISCOVERED = { brand: {}, competitors: {} };
let discoTimer = null, discoSeq = 0, lastDiscoKey = '';

VIEWS.mandate = async () => {
  // Editing a saved mandate loads it; a new one starts from PREFILL (a copy of a
  // previous mandate, or just the client's details) — never by editing the old
  // record, so history is never overwritten by the next search.
  const m = MID ? await api('GET', `/api/mandates/${MID}`).catch(() => null) : PREFILL;
  const sel = (name, list, val) => `<select name="${name}"><option value="">—</option>${(list || []).map(o =>
    `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  const v = k => esc(m ? (m[k] ?? '') : '');
  const arr = k => esc(m && Array.isArray(m[k]) ? m[k].join('\n') : '');

  $('#view').innerHTML = `
    <form id="mform">
      <div class="g-2-1">
        <div class="stack">
          <div class="card"><div class="card-head"><div><span class="eyebrow">Agent 1</span><h3>The role</h3>
            <p>The single input the whole network runs on. Saved to the database the moment you save, and reused until you change it.</p></div></div>
            <div class="card-body">
              <div class="row3">
                <div class="field"><label>Hiring company <span class="req">*</span></label><input name="company" id="f-company" value="${v('company')}" placeholder="e.g. Levista Coffee" required></div>
                <div class="field"><label>Role being hired <span class="req">*</span></label><input name="role_title" id="f-role" value="${v('role_title')}" placeholder="e.g. Head of Digital Marketing" required></div>
                <div class="field"><label>Job domain</label><input name="job_domain" list="domainlist" value="${v('job_domain')}" placeholder="e.g. Marketing"><datalist id="domainlist">${(OPTS.domains || []).map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>
              </div>
              <div class="row3">
                <div class="field"><label>Seniority</label>${sel('seniority', OPTS.seniority, m && m.seniority)}</div>
                <div class="field"><label>Openings</label><input name="openings" value="${v('openings')}" placeholder="e.g. 2"></div>
                <div class="field"><label>Work model</label>${sel('work_model', OPTS.work_model, m && m.work_model)}</div>
              </div>
              <div class="field"><label>Hiring locations</label><textarea name="locations" placeholder="One per line — e.g. Bengaluru">${arr('locations')}</textarea>
                <div class="hint">Used verbatim as the LinkedIn location filter, so use full names ("United Kingdom", not "UK").</div></div>
            </div>
          </div>

          <div class="card"><div class="card-head"><div><h3>The company</h3></div></div><div class="card-body">
            <div class="row3">
              <div class="field"><label>Website</label><input name="url" value="${v('url')}" placeholder="https://…"></div>
              <div class="field"><label>Careers page <span class="opt">found automatically</span></label><input name="careers_url" id="f-careers" value="${v('careers_url')}" placeholder="https://…/careers"></div>
              <div class="field"><label>Industry</label><input name="industry" value="${v('industry')}" placeholder="e.g. Packaged coffee"></div>
            </div>
            <div class="row2">
              <div class="field"><label>Company size</label>${sel('company_size', OPTS.company_size, m && m.company_size)}</div>
              <div class="field"><label>Company stage</label>${sel('company_stage', OPTS.company_stage, m && m.company_stage)}</div>
            </div>
            <div class="field"><label>Talent competitors</label><textarea name="competitors" placeholder="Who you lose people to and hire from">${arr('competitors')}</textarea>
              <div class="hint">Not product competitors — the companies that hold this talent. Competitor's Eye profiles their bench.</div></div>
            <div class="field"><label>Company pages <span class="opt">found automatically</span><span class="disco-state" id="disco-state"></span></label>
              <div class="disco" id="disco"><div class="empty" id="disco-empty" style="padding:8px">Enter a company and its LinkedIn, careers and employer-review pages are detected automatically.</div><div id="disco-groups"></div></div>
              <input type="hidden" name="company_handles" id="f-handles" value="${esc(m && m.company_handles ? Object.entries(m.company_handles).filter(([k]) => k !== '_method').map(([k, x]) => `${k}: ${x}`).join('\n') : '')}"></div>
          </div></div>

          <div class="card"><div class="card-head"><div><h3>The requirement</h3></div></div><div class="card-body">
            <div class="row3">
              <div class="field"><label>Experience from (yrs)</label><input name="experience_min" value="${v('experience_min')}" placeholder="6"></div>
              <div class="field"><label>Experience to (yrs)</label><input name="experience_max" value="${v('experience_max')}" placeholder="10"></div>
              <div class="field"><label>Education</label><input name="education" value="${v('education')}" placeholder="e.g. MBA preferred"></div>
            </div>
            <div class="row2">
              <div class="field"><label>Must-have skills <span class="opt">non-negotiable</span></label><textarea name="must_have_skills" placeholder="One per line — keep each short, they become search terms">${arr('must_have_skills')}</textarea>
                <div class="hint">Short skill phrases work far better than sentences — they are compacted into the LinkedIn query.</div></div>
              <div class="field"><label>Good-to-have skills</label><textarea name="good_to_have_skills" placeholder="One per line">${arr('good_to_have_skills')}</textarea></div>
            </div>
            <div class="field"><label>Responsibilities — what they will own</label><textarea name="responsibilities">${v('responsibilities')}</textarea></div>
            <div class="field"><label>Success metrics <span class="opt">6 and 12 months</span></label><textarea name="success_metrics">${v('success_metrics')}</textarea></div>
            <div class="row2">
              <div class="field"><label>Reports to</label><input name="reporting_to" value="${v('reporting_to')}"></div>
              <div class="field"><label>Deal-breakers</label><input name="deal_breakers" value="${v('deal_breakers')}" placeholder="Hard exclusions"></div>
            </div>
            <div class="row2">
              <div class="field"><label>Team context</label><textarea name="team_context">${v('team_context')}</textarea></div>
              <div class="field"><label>Culture &amp; values signals</label><textarea name="culture_notes">${v('culture_notes')}</textarea></div>
            </div>
          </div></div>

          <div class="card"><div class="card-head"><div><h3>Compensation &amp; timeline</h3></div></div><div class="card-body">
            <div class="row3">
              <div class="field"><label>Currency</label><input name="comp_currency" value="${v('comp_currency')}" placeholder="INR"></div>
              <div class="field"><label>Budgeted band</label><input name="comp_range" value="${v('comp_range')}" placeholder="35–50 LPA"></div>
              <div class="field"><label>Acceptable notice</label><input name="notice_period" value="${v('notice_period')}"></div>
            </div>
            <div class="row2">
              <div class="field"><label>Compensation structure</label><textarea name="comp_structure">${v('comp_structure')}</textarea></div>
              <div class="field"><label>Timeline to close</label><textarea name="timeline">${v('timeline')}</textarea></div>
            </div>
            <div class="field"><label>Diversity goals <span class="opt">met by widening the pool, never by scoring an individual</span></label><textarea name="diversity_goals">${v('diversity_goals')}</textarea></div>
          </div></div>
        </div>

        <div class="stack">
          <div class="card"><div class="card-head"><div><h3>Talent sources</h3><p>Tick only what you genuinely have. The agents never plan around a seat you don't hold.</p></div></div>
            <div class="card-body">
              <div class="chips" id="portals">${(OPTS.portals || []).map(pp => {
                const on = m && m.portal_access && m.portal_access[pp.key];
                return `<label class="chip ${on ? 'on' : ''}"><input type="checkbox" value="${esc(pp.key)}" ${on ? 'checked' : ''}><span class="tick">✓</span>${esc(pp.label)}</label>`;
              }).join('')}</div>
              <div class="field" style="margin-top:12px"><label>Anything else</label>
                <textarea id="portal-other" placeholder="Internal ATS, a niche community…">${esc(m && m.portal_access ? (m.portal_access.other_detail || '') : '')}</textarea></div>
            </div></div>

          <div class="card"><div class="card-head"><div><h3>Contact lookup</h3><p>Six sources, tried in order until every shortlisted candidate has an email.</p></div></div>
            <div class="card-body">
              <div class="chips">
                <label class="chip ${m && m.enrich_contacts ? 'on' : ''}"><input type="checkbox" id="f-enrich" ${m && m.enrich_contacts ? 'checked' : ''}><span class="tick">✓</span>Find emails</label>
                <label class="chip ${m && m.pdl_enabled ? 'on' : ''}"><input type="checkbox" id="f-pdl" ${m && m.pdl_enabled ? 'checked' : ''}><span class="tick">✓</span>Find phones <span style="color:var(--muted)">· needs PDL key</span></label>
                <label class="chip ${m && m.accept_pattern_emails ? 'on' : ''}"><input type="checkbox" id="f-pattern" ${m && m.accept_pattern_emails ? 'checked' : ''}><span class="tick">✓</span>Accept pattern-derived</label>
              </div>
              <div class="hint" style="margin-top:10px">Runs after The Talent Churner. Each source only sees the people the previous ones couldn't resolve: LinkedIn email search → company-domain resolution → real-time verification → verified finder → name+company lookup → PDL.</div>
              <div class="hint"><b>Pattern-derived</b> means the address was built from the company's known email format and checked, rather than found published. It is a good lead, not a guarantee — those rows are flagged <span class="tag warn">pattern</span> in the shortlist. Leave it off if you only want confirmed addresses.</div>
              <div class="hint">A model is never allowed to write a contact detail. An empty field means nothing was found, not that nothing exists.</div>
            </div></div>

          <div class="card"><div class="card-head"><div><h3>Output</h3></div></div><div class="card-body">
            <div class="field"><label>Shortlist size</label><input name="shortlist_size" value="${esc(m ? m.shortlist_size : '25')}" placeholder="25">
              <div class="hint">The Churner sources 3× this many profiles, then works down to your number.</div></div>
            <div class="field"><label>Output format</label><select name="output_format">
              ${['pptx', 'docx', 'xlsx', 'pdf'].map(f => `<option value="${f}" ${m && m.output_format === f ? 'selected' : ''}>.${f}</option>`).join('')}</select></div>
          </div></div>

          <div class="card"><div class="card-head"><div><h3>Methods</h3><p>Attached as hard requirements in every agent prompt.</p></div></div>
            <div class="card-body"><div id="skills"></div>
              <div class="hint" style="margin-top:10px"><b id="skills-count">0</b> selected</div></div></div>

          <div class="card"><div class="card-head"><div><h3>Context files</h3><p>JD, org chart, comp bands, past scorecards — text is extracted and given to every agent as ground truth.</p></div></div>
            <div class="card-body">
              <label class="dropzone" id="dropzone"><input type="file" id="ctx-input" multiple hidden><b>Drop files</b> or click to browse · any extension</label>
              <div class="filelist" id="ctx-files"></div>
            </div></div>
        </div>
      </div>

      <div style="display:flex;gap:10px;margin-top:20px;position:sticky;bottom:16px">
        <button class="btn grad" type="submit" id="m-save">${MID ? 'Update mandate' : 'Save mandate & build'}</button>
        <button class="btn ghost" type="button" id="m-new">Start over</button>
      </div>
    </form>`;

  renderSkills(m && m.skills);
  DISCOVERED = { brand: { ...(m && m.company_handles || {}) }, competitors: (m && m.competitor_handles) || {} };
  renderDiscovered();
  if (MID) loadContext();
  ['#f-enrich', '#f-pdl', '#f-pattern'].forEach(sl => $(sl).addEventListener('change', e => e.target.closest('.chip').classList.toggle('on', e.target.checked)));
  $$('#portals .chip').forEach(ch => $('input', ch).addEventListener('change', e => ch.classList.toggle('on', e.target.checked)));
  ['company', 'url', 'competitors', 'industry', 'locations'].forEach(n => {
    const el = $('#mform')[n]; if (!el) return;
    el.addEventListener('blur', () => scheduleDiscovery(150));
    el.addEventListener('input', () => scheduleDiscovery(1400));
  });
  $('#mform').addEventListener('submit', saveMandate);
  $('#m-new').addEventListener('click', startNewSearch);
  $('#ctx-input').addEventListener('change', e => { uploadContext(e.target.files); e.target.value = ''; });
  const dz = $('#dropzone');
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) uploadContext(e.dataTransfer.files); });
};

function renderSkills(selected) {
  const set = new Set(selected || []);
  const groups = {};
  for (const s of SKILLS) (groups[s.group] ||= []).push(s);
  $('#skills').innerHTML = Object.entries(groups).map(([g, items]) => `
    <div style="margin-bottom:13px"><div style="font-size:10.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:6px">${esc(g)}</div>
    <div class="chips">${items.map(s => `<label class="chip ${set.has(s.id) ? 'on' : ''}" title="${esc(s.id)}">
      <input type="checkbox" value="${esc(s.id)}" ${set.has(s.id) ? 'checked' : ''}><span class="tick">✓</span>${esc(s.name)}</label>`).join('')}</div></div>`).join('');
  const count = () => { $('#skills-count').textContent = $$('#skills input:checked').length; };
  $$('#skills .chip').forEach(ch => $('input', ch).addEventListener('change', e => { ch.classList.toggle('on', e.target.checked); count(); }));
  count();
}

function collectMandate() {
  const f = $('#mform');
  const out = {};
  for (const el of f.elements) if (el.name) out[el.name] = el.value.trim();
  out.portal_access = {};
  $$('#portals input:checked').forEach(i => { out.portal_access[i.value] = true; });
  const other = $('#portal-other').value.trim(); if (other) out.portal_access.other_detail = other;
  out.skills = $$('#skills input:checked').map(i => i.value);
  out.competitor_handles = DISCOVERED.competitors || {};
  out.enrich_contacts = $('#f-enrich').checked;
  out.pdl_enabled = $('#f-pdl').checked;
  out.accept_pattern_emails = $('#f-pattern').checked;
  return out;
}

async function saveMandate(e) {
  e.preventDefault();
  for (const [sel, label] of [['#f-company', 'Hiring company'], ['#f-role', 'Role']]) {
    if (!$(sel).value.trim()) { $(sel).closest('.field').classList.add('invalid'); $(sel).focus(); return toast(`${label} is required`, true); }
    $(sel).closest('.field').classList.remove('invalid');
  }
  const wasNew = !MID;
  const btn = $('#m-save'); btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const saved = MID ? await api('PUT', `/api/mandates/${MID}`, collectMandate())
                      : await api('POST', '/api/mandates', collectMandate());
    MID = saved.id; PREFILL = null; localStorage.setItem('hireai-mid', MID);
    MANDATES = await api('GET', '/api/mandates').catch(() => MANDATES);
    renderMandatePicker(); $('#mandate-select').value = MID;
    toast(wasNew ? `New mandate saved — ${saved.role_title} at ${saved.company}` : `Mandate updated`);
    go('dashboard');
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = MID ? 'Update mandate' : 'Save mandate & build'; }
}

/* ── company page discovery ─────────────────────────────────────────────────── */
const PAGE_URL = {
  linkedin: h => (/^https?:/i.test(h) ? h : `https://linkedin.com/${h}`),
  glassdoor: h => (/^https?:/i.test(h) ? h : `https://www.glassdoor.com/Overview/${h}`),
  ambitionbox: h => (/^https?:/i.test(h) ? h : `https://www.ambitionbox.com/overview/${h}`),
  careers: h => h, website: h => h
};
const pageLink = (k, v) => (PAGE_URL[k] ? PAGE_URL[k](v) : (/^https?:/i.test(v) ? v : '#'));

function renderDiscovered() {
  const groups = $('#disco-groups'), empty = $('#disco-empty');
  if (!groups) return;
  const ents = [];
  if (Object.keys(DISCOVERED.brand || {}).length) ents.push({ name: $('#f-company')?.value.trim() || 'Company', h: DISCOVERED.brand, own: true });
  for (const [n, h] of Object.entries(DISCOVERED.competitors || {})) ents.push({ name: n, h, own: false });
  if (!ents.length) { groups.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  groups.innerHTML = ents.map(e => {
    const pairs = Object.entries(e.h).filter(([k]) => k !== '_method');
    return `<div class="disco-ent"><div class="de-name">${esc(e.name)} <span class="tag ${e.own ? 'open' : ''}">${e.own ? 'hiring company' : 'competitor'}</span></div>
      ${pairs.length ? `<div class="disco-h">${pairs.map(([k, x]) =>
        `<a href="${esc(pageLink(k, x))}" target="_blank" rel="noopener" title="${esc(x)}"><b>${esc(k)}</b>${esc(String(x).replace(/^https?:\/\//, '').slice(0, 30))}</a>`).join('')}</div>`
        : '<span class="hint">Nothing found — the bench search falls back to a name match, which is weaker.</span>'}</div>`;
  }).join('');
  const hidden = $('#f-handles');
  const pairs = Object.entries(DISCOVERED.brand || {}).filter(([k]) => k !== '_method' && k !== 'website');
  if (hidden && pairs.length) hidden.value = pairs.map(([k, x]) => `${k}: ${x}`).join('\n');
  const careers = $('#f-careers');
  if (careers && !careers.value.trim() && DISCOVERED.brand.careers) careers.value = DISCOVERED.brand.careers;
}

function scheduleDiscovery(delay = 900) { clearTimeout(discoTimer); discoTimer = setTimeout(discoverPages, delay); }
async function discoverPages() {
  const f = $('#mform'); if (!f) return;
  const company = $('#f-company').value.trim(); if (!company) return;
  const key = ['company', 'url', 'competitors', 'industry', 'locations'].map(k => f[k]?.value || '').join('|');
  if (key === lastDiscoKey) return;
  lastDiscoKey = key;
  const seq = ++discoSeq;
  const st = $('#disco-state'); st.textContent = '· detecting…'; st.className = 'disco-state working';
  try {
    const { job } = await api('POST', '/api/discover-pages', {
      company, url: f.url?.value || '', competitors: f.competitors?.value || '',
      industry: f.industry?.value || '', locations: f.locations?.value || ''
    });
    const res = await pollJob(job);
    if (seq !== discoSeq) return;
    DISCOVERED = res || { brand: {}, competitors: {} };
    renderDiscovered();
    const n = Object.keys(DISCOVERED.brand).filter(k => k !== '_method').length;
    const li = DISCOVERED.brand.linkedin ? ' · LinkedIn found' : '';
    st.textContent = n ? `· ${n} page${n > 1 ? 's' : ''}${li}` : '· none found';
    st.className = `disco-state ${n ? 'ok' : 'warn'}`;
  } catch (e) {
    if (seq !== discoSeq) return;
    st.textContent = `· ${e.message}`; st.className = 'disco-state warn';
  }
}

/* ── context files ──────────────────────────────────────────────────────────── */
const KIND = { text: 'TXT', office: 'DOC', pdf: 'PDF', binary: 'BIN' };
async function loadContext() {
  if (!MID) return;
  const files = await api('GET', `/api/mandates/${MID}/context`).catch(() => []);
  const el = $('#ctx-files'); if (!el) return;
  el.innerHTML = files.map(f => `<div class="filerow"><span class="ic">${KIND[f.kind] || 'BIN'}</span>
    <div style="min-width:0"><b>${esc(f.filename)}</b><small>${fmtBytes(f.bytes)} · ${f.chars ? `${f.chars.toLocaleString()} chars extracted` : 'no text extracted'}</small></div>
    <div class="acts"><a href="/api/context/${f.id}/download" download>Download</a><button data-rm="${f.id}">Remove</button></div></div>`).join('');
  $$('#ctx-files [data-rm]').forEach(b => b.addEventListener('click', async () => {
    await api('DELETE', `/api/context/${b.dataset.rm}`).catch(() => {}); loadContext(); toast('File removed');
  }));
}
async function uploadContext(fileList) {
  const files = [...fileList]; if (!files.length) return;
  if (!MID) {
    if (!$('#f-company').value.trim() || !$('#f-role').value.trim()) return toast('Enter the company and role first, then add files', true);
    try {
      const saved = await api('POST', '/api/mandates', collectMandate());
      MID = saved.id; localStorage.setItem('hireai-mid', MID);
      MANDATES = await api('GET', '/api/mandates'); renderMandatePicker(); $('#mandate-select').value = MID;
      toast(`Mandate saved — ${saved.role_title}`);
    } catch (e) { return toast(e.message, true); }
  }
  for (const f of files) {
    try {
      const r = await fetch(`/api/mandates/${MID}/context?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    } catch (e) { toast(`${f.name}: ${e.message}`, true); }
  }
  loadContext(); toast(`${files.length} file(s) attached`);
}

/* ═══════════════════ AGENT RUNNER ═══════════════════
   Every run is tracked by (mandate, agent), never by agent name alone — two
   mandates share the same agent keys, so a bare-key registry would let a run
   for one mandate paint its progress onto another mandate's row the moment the
   user switches the picker mid-run.

   Nothing here is tied to the DOM. Navigating away only replaces #view's HTML;
   the poll loop below and the clocks that track it keep running in memory
   regardless of what page is showing, and the moment the right page is back on
   screen it repaints from this state instead of from a blank slate. That is
   what makes a run survive navigation instead of merely surviving in spirit
   while looking dead. */
const rk = (mid, key) => `${mid}:${key}`;
const RUNNING = new Set(), JOB_OF = {}, STOPPED = new Set(), CLOCKS = {};
// What each in-flight run has done so far, keyed the same way — read by
// VIEWS.agents() and chainCard() on every entry so they can repaint the true
// state immediately rather than waiting for the next poll tick.
const RUN_META = {};
// The live promise behind a run, so a second trigger (a duplicate click, or
// "Run the whole chain" reaching a step someone already started by hand)
// attaches to the SAME outcome instead of being told nothing happened — which
// is what used to make runAll misread an already-running agent as a failure
// and halt the entire chain.
const RUN_PROMISE = {};
// Mandate ids currently running the whole chain, and their progress — plural
// and mandate-scoped, so starting a chain for one mandate never blocks a
// manual run on a different one.
const CHAIN_RUNNING = new Set();
const CHAIN_META = {};
let runnerBusy = false;   // legacy alias some older code paths may still read
const agentName = k => (PIPELINE.find(a => a.key === k) || {}).name || k;
const RUN_AGENTS = () => PIPELINE.filter(a => a.n >= 2);
// True only when the given mandate's row is the one actually on screen right
// now — every DOM-touching update from a background run checks this first.
const isLiveView = mid => route === 'agents' && MID === mid;

VIEWS.agents = async () => {
  const [chain, cached, runs, est] = await Promise.all([
    api('GET', `/api/mandates/${MID}/chain`).catch(() => ({})),
    api('GET', `/api/mandates/${MID}/cached`).catch(() => ({})),
    api('GET', `/api/mandates/${MID}/runs`).catch(() => []),
    api('GET', '/api/estimates').catch(() => ESTIMATES)
  ]);
  ESTIMATES = est;
  const byAgent = Object.fromEntries(runs.map(r => [r.agent, r]));
  const remaining = RUN_AGENTS().filter(a => !(chain[a.key] || {}).done)
    .reduce((t, a) => t + ((ESTIMATES[a.key] || {}).ms || 0), 0);
  const noModel = RUN_AGENTS().every(a => a.blocked);
  const noApify = !(HEALTH.data && HEALTH.data.apify);
  $('#view').innerHTML = `
    ${noModel ? `<div class="callout warn"><span>⚠</span><div><b>Agents can't run.</b> ${esc(RUN_AGENTS()[0].blocked)} This app is live-only — it never emits placeholder output. <button class="link-cta" id="cta-set">Open Settings</button></div></div>`
      : noApify ? `<div class="callout warn"><span>⚠</span><div><b>No Apify token.</b> The agents will run, but with no crawler they cannot retrieve real profiles — they will refuse to name candidates and hand you the pool definition and the searches to run instead. <button class="link-cta" id="cta-set">Add the token</button></div></div>`
      : `<div class="callout ok"><span>✓</span><div><b>Deep research, run as a chain.</b> Agents run one at a time, top to bottom — each inherits the full context of everything above it. Maximum reasoning effort with live web search and live talent-source crawling, so a single agent typically takes several minutes. Results are stored and reused until you ReRun.</div></div>`}
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:16px;flex-wrap:wrap">
      <button class="btn grad" id="run-all">Run selected agents</button>
      <label class="chip" id="pa-chip" title="Tick / untick every agent"><input type="checkbox" id="pick-all" checked><span class="tick">✓</span>Select all</label>
      <button class="btn" id="verify-btn" title="Run the Fact Reconciler — traces every candidate fact to a source and flags the unverified ones on the shortlist you take">✓ Verify &amp; flag facts</button>
      <button class="btn" id="sharpen-btn" title="Score the research &amp; hiring-strategy agents on the 11-point rubric and refine them toward the Anthropic-calibrated bar">✨ Sharpen to the bar</button>
      <button class="btn" id="calibrate-btn" title="One-time: run those agents on Claude for this mandate and set each bar to what Claude scores (Anthropic-billable)">Calibrate bar</button>
      <label class="chip" id="ff-chip"><input type="checkbox" id="force-fresh"><span class="tick">✓</span>Force re-run</label>
      ${remaining ? `<span class="etapill" data-tip="Estimated from your own run history, agent by agent. Deep research with live crawling is variable — treat it as a guide, not a promise.">⏱ about <b>${dur(remaining)}</b> to finish the chain</span>` : ''}
      <span class="hint" style="margin-left:auto">Run serves the stored result · ReRun forces a fresh model call</span>
    </div>
    <div id="agent-list">${RUN_AGENTS().map((a, i) => {
      const st = chain[a.key] || {};
      return `<div class="agent ${st.done ? 'done' : ''} ${st.blocked && !st.done ? 'blocked' : ''}" id="ag-${a.key}" data-key="${a.key}">
        <div class="agent-top">
          <input type="checkbox" class="agent-pick" data-pick="${a.key}" checked title="Include this agent when you Run selected">
          <div class="agent-num m${i % 5}">${st.done ? '✓' : a.n}</div>
          <div class="agent-meta">
            <div class="agent-name">${esc(a.name)}
              <span class="tag ${isOpenModel(a.model) ? 'open' : 'opus'}">${esc(modelShort(a.model))}</span>
              ${cached[a.key] ? '<span class="tag ok">saved</span>' : ''}</div>
            <div class="agent-role">${esc(a.role)}</div>
            <div class="agent-work" id="work-${a.key}">${workLine(byAgent[a.key], a.key)}</div>
          </div>
          <div class="agent-act">
            <select data-model="${a.key}">${modelOptionsHTML(a.options, a.model)}</select>
            <span class="state">${st.done ? 'done' : st.blocked ? 'waiting' : 'idle'}</span>
            <button class="runbtn primary" data-run="${a.key}" ${st.blocked && !st.done ? 'disabled' : ''}>Run</button>
            <button class="runbtn" data-rerun="${a.key}" ${st.blocked && !st.done ? 'disabled' : ''}>ReRun</button>
            <button class="runbtn stop hidden" data-stop="${a.key}">Stop</button>
            <span class="caret">▶</span>
          </div>
        </div>
        <div class="prog"><i style="width:${st.done ? 100 : 0}%"></i></div>
        <div class="agent-body"><div class="empty">${st.blocked && !st.done ? `Waiting for ${esc((st.missingNames || []).join(', '))} — every agent works from the complete output of the agents above it.` : 'Not run yet.'}</div></div>
      </div>`;
    }).join('')}</div>`;

  $('#cta-set')?.addEventListener('click', openSettings);
  $('#run-all').addEventListener('click', runAll);
  $('#verify-btn')?.addEventListener('click', verifyAndClean);
  $('#sharpen-btn')?.addEventListener('click', sharpenToBar);
  $('#calibrate-btn')?.addEventListener('click', calibrateBar);
  $('#force-fresh').addEventListener('change', e => e.target.closest('.chip').classList.toggle('on', e.target.checked));
  $('#pick-all')?.addEventListener('change', e => { [...document.querySelectorAll('#agent-list [data-pick]')].forEach(b => b.checked = e.target.checked); syncPickAll(); });
  $$('#agent-list .agent').forEach(row => {
    const k = row.dataset.key;
    $('[data-pick]', row)?.addEventListener('click', e => e.stopPropagation());
    $('[data-pick]', row)?.addEventListener('change', syncPickAll);
    $('.agent-top', row).addEventListener('click', e => {
      if (e.target.closest('button,select,[data-pick]')) return;
      row.classList.toggle('open');
      if (row.classList.contains('open')) loadOutput(k);
    });
    $(`[data-run="${k}"]`, row).addEventListener('click', e => { e.stopPropagation(); runOne(k); });
    $(`[data-rerun="${k}"]`, row).addEventListener('click', e => { e.stopPropagation(); runOne(k, false, true); });
    $(`[data-stop="${k}"]`, row).addEventListener('click', e => { e.stopPropagation(); stopOne(k); });
    $(`[data-model="${k}"]`, row).addEventListener('change', e => setAgentModel(k, e.target.value));
  });

  // The HTML above was built purely from the server's "done" state, so a run
  // that is genuinely still in progress for this mandate would otherwise render
  // as idle the instant you navigate back to it. Repaint every row that has a
  // live entry in RUN_META, and re-attach its clock so elapsed time picks up
  // from where it actually started rather than resetting to zero.
  for (const a of RUN_AGENTS()) {
    const meta = RUN_META[rk(MID, a.key)];
    if (!meta) continue;
    setState(a.key, 'running', dur(Date.now() - meta.startedAt));
    setProg(a.key, meta.progress || 6);
    attachAgentClock(MID, a.key, meta.startedAt);
  }
  // Likewise for a whole-chain run: the button and the ETA pill repaint from
  // CHAIN_META instead of defaulting to an idle "Run the whole chain", which
  // would invite a confusing second click on a run that is already going.
  if (CHAIN_RUNNING.has(MID)) paintChainButton(MID);
};

// One line under each agent: what it did, and how long it took. Cached runs say
// so — "0s" would read as a suspiciously fast run rather than a database hit.
function workLine(run, key) {
  const est = ESTIMATES[key] || {};
  if (!run) return est.ms ? `<span class="wk est">⏱ usually ${dur(est.ms)}</span>` : '';
  const a = run.activity || {};
  if (a.cached || run.mode === 'cached') return '<span class="wk cached">⚡ served from the database · no tokens, no crawl</span>';
  const bits = [];
  if (run.duration_ms) bits.push(`<span class="wk time">⏱ ${dur(run.duration_ms)}</span>`);
  const c = a.crawl || {};
  const add = (n, one, many) => { if (n) bits.push(`<span class="wk">${n} ${n === 1 ? one : (many || one + 's')}</span>`); };
  add(c.profiles, 'profile');
  add(c.linkedinSearches, 'LinkedIn search', 'LinkedIn searches');
  add(c.webSearches, 'web search', 'web searches');
  add(c.pagesCrawled, 'page crawled', 'pages crawled');
  add(c.jobPostings, 'job posting');
  add(c.postsRead, 'post read');
  add(a.tables, 'table');
  if (a.rows) bits.push(`<span class="wk">${a.rows} rows</span>`);
  if (a.continuations) bits.push('<span class="wk warn">continued past the token ceiling</span>');
  return bits.join('');
}

// While an agent runs, the row shows elapsed time against the estimate rather
// than a spinner. A recruiter deciding whether to wait or come back needs the
// number, and a bare spinner on a nine-minute job reads as a hang.
//
// The interval itself is NOT tied to the DOM. The old version checked whether
// its target element still existed and killed itself the instant it didn't —
// which is exactly what happened on every navigation away from this page, so
// the clock (and the visible sense that anything was still happening) died the
// moment you looked away, even though the run underneath never stopped. Now
// the only thing that stops the interval is the run itself ending (RUN_META
// being cleared); everything else is just "don't bother touching the DOM this
// tick if nobody's looking," which is free to skip and free to resume.
function attachAgentClock(mid, key, startedAt) {
  const ck = rk(mid, key);
  stopAgentClock(ck);
  const est = (ESTIMATES[key] || {}).ms || 0;
  CLOCKS[ck] = setInterval(() => {
    if (!RUN_META[ck]) return stopAgentClock(ck);   // the run ended — this is the real signal, not DOM presence
    const ms = Date.now() - startedAt;
    RUN_META[ck].elapsedMs = ms;
    if (!isLiveView(mid)) return;                    // still running, just not the page on screen — nothing to paint
    const el = $(`#ag-${key} .state`);
    if (el) el.textContent = dur(ms);
    const w = $(`#work-${key}`);
    if (w && est) {
      const left = est - ms;
      w.innerHTML = `<span class="wk running">⏱ ${dur(ms)} elapsed · ${left > 0 ? etaText(left) : 'running longer than usual — deep research varies'}</span>`;
    }
  }, 1000);
}
const stopAgentClock = ck => { if (CLOCKS[ck]) { clearInterval(CLOCKS[ck]); delete CLOCKS[ck]; } };

// A whole-chain run repaints the same way: from stored progress, on every
// entry to this page, rather than from a stale captured button reference that
// goes dead the moment the DOM it pointed at is replaced by navigation.
function paintChainButton(mid) {
  const meta = CHAIN_META[mid]; if (!meta) return;
  const btn = $('#run-all');
  if (btn) { btn.disabled = true; btn.textContent = `Running ${meta.i + 1}/${meta.total}…`; }
  const order = RUN_AGENTS().map(a => a.key);
  const remaining = order.slice(meta.i).reduce((t, k) => t + ((ESTIMATES[k] || {}).ms || 0), 0);
  const pill = $('.etapill');
  if (pill) pill.innerHTML = `⏱ ${dur(Date.now() - meta.chainStart)} elapsed · about <b>${dur(remaining)}</b> left`;
}

// A run that has lost the network says so, loudly and unmistakably, rather than
// showing a progress bar that has silently stopped moving.
function showOffline(state) {
  let el = $('#offline');
  if (!state || !state.offline) {
    if (el) {
      if (state && state.message && !state.offline) {
        el.className = 'offlinebar back';
        el.innerHTML = `<span class="obar-dot"></span><b>Back online</b> — resuming where it left off.`;
        setTimeout(() => el && el.remove(), 2600);
      } else el.remove();
    }
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'offline'; el.className = 'offlinebar';
    document.body.appendChild(el);
  }
  el.className = 'offlinebar';
  const left = Math.max(0, Math.round(((state.maxMs || 180000) - (state.waitedMs || 0)) / 1000));
  el.innerHTML = `<span class="obar-dot"></span>
    <b>${esc(state.message || 'No Network Found. Connect to Wifi')}</b>
    <span class="obar-sub">${state.gaveUp
      ? 'Gave up waiting — the run stopped here. Reconnect and press Run to carry on; nothing already finished was lost.'
      : `The run is paused, not cancelled${state.label ? ` (${esc(state.label)})` : ''}. Waiting up to ${left}s for the connection to come back, then it resumes automatically.`}</span>`;
}

// Run the Fact Reconciler over the current shortlist, then refresh so the flagged
// (unverified) candidate facts show under the Ranked Shortlist the user takes.
async function verifyAndClean() {
  if (!MID) { toast('Open a mandate and run the chain first', true); return; }
  const mid = MID;
  const btn = $('#verify-btn'); if (btn) { btn.disabled = true; var label = btn.textContent; btn.textContent = 'Verifying…'; }
  try {
    const { job } = await api('POST', `/api/mandates/${mid}/verify-apply`);
    await pollJob(job, (pct, msg) => { if (btn) btn.textContent = msg ? `Verifying… ${pct || 0}%` : 'Verifying…'; });
    if (MID === mid) await loadDash().catch(() => {});
    toast('Reconciled — unverified candidate facts are now flagged on the shortlist.');
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

// Sharpen the research & hiring-strategy agents toward the bar; refresh to show it.
async function sharpenToBar() {
  if (!MID) { toast('Run the chain first, then sharpen', true); return; }
  const mid = MID;
  const btn = $('#sharpen-btn'); if (btn) { btn.disabled = true; var label = btn.textContent; btn.textContent = 'Sharpening…'; }
  try {
    const { job } = await api('POST', `/api/mandates/${mid}/sharpen`);
    const res = await pollJob(job, (pct, msg) => { if (btn) btn.textContent = msg ? `Sharpening… ${pct}%` : 'Sharpening…'; });
    if (MID === mid) await loadDash().catch(() => {});
    const changed = (res.agents || []).filter(a => a.improved);
    if (!changed.length) toast(res.message || 'Already at the bar — nothing needed sharpening.');
    else toast('Sharpened: ' + changed.map(a => `${a.name} ${a.before}→${a.after}${a.met ? ' ✓' : ''}`).join(' · '));
  } catch (err) { toast(err.message, true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}
async function calibrateBar() {
  if (!MID) { toast('Run the chain first, then calibrate', true); return; }
  if (!confirm('Calibrate the quality bar by running the research and hiring-strategy agents on Claude for this mandate. This uses Anthropic credits. Continue?')) return;
  const mid = MID;
  const btn = $('#calibrate-btn'); if (btn) { btn.disabled = true; var label = btn.textContent; btn.textContent = 'Calibrating…'; }
  try {
    const { job } = await api('POST', `/api/mandates/${mid}/calibrate`);
    const res = await pollJob(job, (pct, msg) => { if (btn) btn.textContent = msg ? `Calibrating… ${pct}%` : 'Calibrating…'; });
    const ok = (res.bars || []).filter(b => b.bar != null);
    if (!ok.length) toast('Calibration could not set a bar — check the Anthropic key/credits. Default bar (8.5) stays in effect.', true);
    else toast('Bar calibrated on Claude: ' + ok.map(b => `${b.name} ${b.bar}`).join(' · '));
  } catch (err) { toast(err.message, true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}

async function pollJob(jobId, onProg) {
  let prompted = false;
  for (;;) {
    const j = await api('GET', `/api/jobs/${jobId}`).catch(() => null);
    if (!j) throw new Error('job lost');
    if (onProg) onProg(j.progress, j.message);
    showOffline(j.network);
    // A paused run is the whole point of the gate — surface it the instant it
    // appears rather than making the user go looking for it.
    if (j.awaiting && j.awaiting.findings && j.awaiting.findings.length && !prompted) {
      prompted = true;
      const fresh = await api('GET', `/api/mandates/${MID}/adjustments`).catch(() => ({ adjustments: [] }));
      const urgent = (fresh.adjustments || []).filter(a =>
        a.status === 'pending' && (a.severity === 'blocking' || a.severity === 'high'));
      openDecision(urgent.length ? urgent : j.awaiting.findings, jobId,
        { mandatory: j.awaiting.mandatory, agent: j.awaiting.agent, agentName: j.awaiting.agentName });
    }
    if (!j.awaiting) prompted = false;
    if (j.done) {
      showOffline(null);
      if (j.error) { const e = new Error(j.error); e.offline = j.offline; throw e; }
      return j.result;
    }
    await new Promise(r => setTimeout(r, 800));
  }
}

function setState(k, state, label) {
  const row = $(`#ag-${k}`); if (!row) return;
  row.classList.remove('running', 'done', 'error');
  if (['running', 'done', 'error'].includes(state)) row.classList.add(state);
  const st = $('.state', row); if (st) st.textContent = label || state;
  $$('[data-run],[data-rerun]', row).forEach(b => { b.disabled = state === 'running'; });
  const sb = $('[data-stop]', row); if (sb) sb.classList.toggle('hidden', state !== 'running');
}
const setProg = (k, p) => { const i = $(`#ag-${k} .prog i`); if (i) i.style.width = `${p}%`; };

async function runOne(k, silent = false, fresh = null) {
  if (!MID) { if (!silent) toast('Save a mandate first', true); return; }
  // Pin the mandate this run belongs to at the moment it starts. Everything
  // below reads `mid`, never the live `MID` — if the user switches the mandate
  // picker three minutes into a nine-minute agent, this run keeps writing to
  // ITS mandate's state and never bleeds into whatever is now on screen.
  const mid = MID;
  const ck = rk(mid, k);

  if (RUNNING.has(ck)) {
    // Already running for this exact mandate+agent — hand back the SAME
    // promise instead of a bare "already running" no-op. That is what lets
    // "Run the whole chain" attach to an agent someone started by hand a
    // moment earlier instead of reading it as a failure and halting the chain.
    if (!silent) toast(`${agentName(k)} is already running — watching it finish`);
    return RUN_PROMISE[ck] || null;
  }
  if (CHAIN_RUNNING.has(mid) && !silent) return toast('The chain is running — wait for it to finish', true);

  const f = fresh !== null ? fresh : $('#force-fresh')?.checked;
  const startedAt = Date.now();
  RUNNING.add(ck);
  RUN_META[ck] = { startedAt, progress: 6, mandateId: mid, agentKey: k };
  // Only touch the DOM when this mandate+agent is the one actually on screen —
  // otherwise just update the in-memory state above, which VIEWS.agents() and
  // the clock read back the instant the right page comes into view.
  const paint = fn => { if (isLiveView(mid)) fn(); };
  paint(() => { setState(k, 'running', 'starting…'); setProg(k, 6); });
  attachAgentClock(mid, k, startedAt);

  const run = (async () => {
    try {
      const { job } = await api('POST', `/api/mandates/${mid}/run/${k}${f ? '?fresh=1' : ''}`);
      JOB_OF[ck] = job;
      const res = await pollJob(job, p => {
        if (RUN_META[ck]) RUN_META[ck].progress = Math.max(6, p);
        paint(() => setProg(k, Math.max(6, p)));
      });
      stopAgentClock(ck);
      paint(() => {
        setProg(k, 100);
        setState(k, 'done', res.cached ? 'from database' : dur(res.durationMs));
        const wl = $(`#work-${k}`);
        if (wl) wl.innerHTML = workLine({ mode: res.mode, duration_ms: res.durationMs, activity: res.work || {} }, k);
      });
      ESTIMATES = await api('GET', '/api/estimates').catch(() => ESTIMATES);
      if (isLiveView(mid)) await loadOutput(k, true);
      if (!silent) {
        toast(`${agentName(k)} complete in ${dur(res.durationMs)}${res.candidates ? ` · ${res.candidates} candidates in the ledger` : ''}${res.cached ? ' (served from the database)' : ''}`);
        if (isLiveView(mid)) { await VIEWS.agents(); await promptIfUrgent(k); }
        // Finished while the user was looking at something else — no forced
        // modal for a mandate that isn't on screen, but keep the sidebar's
        // pending-findings badge honest so nothing sits undiscovered.
        else await loadDash().catch(() => {});
      }
      return res;
    } catch (e) {
      stopAgentClock(ck);
      const stopped = STOPPED.has(ck) || /stopped by user/i.test(e.message);
      STOPPED.delete(ck);
      const offline = e.offline || /No Network Found/i.test(e.message);
      paint(() => {
        setState(k, stopped ? 'idle' : 'error', stopped ? 'stopped' : 'error');
        const body = $(`#ag-${k} .agent-body`);
        if (body) body.innerHTML = stopped
          ? '<div class="empty">Stopped by you. Nothing was saved — press Run to start again.</div>'
          : offline
            ? `<div class="callout warn" style="margin:14px 0 0"><span>⚠</span><div><b>No Network Found. Connect to Wifi</b><br>
               This agent waited three minutes for the connection and it did not come back, so it stopped here rather than failing outright.
               Every agent that finished before it is saved — reconnect and press Run, and the chain carries on from this point.</div></div>`
            : `<div class="callout warn" style="margin:14px 0 0"><span>⚠</span><div>${esc(e.message)}</div></div>`;
        $(`#ag-${k}`)?.classList.add('open');
      });
      if (!silent) toast(stopped ? `${agentName(k)} stopped` : e.message, !stopped);
      if (offline) showOffline({ offline: true, message: 'No Network Found. Connect to Wifi', gaveUp: true });
      throw e;
    } finally {
      RUNNING.delete(ck); delete JOB_OF[ck]; delete RUN_META[ck]; delete RUN_PROMISE[ck]; stopAgentClock(ck);
      paint(() => {
        const row = $(`#ag-${k}`);
        if (row) { $$('[data-run],[data-rerun]', row).forEach(b => { b.disabled = false; }); $('[data-stop]', row)?.classList.add('hidden'); }
      });
    }
  })();

  RUN_PROMISE[ck] = run;
  return run;
}

// After any run, if something urgent is outstanding, ask now rather than leaving
// it for the user to discover on a tab they may never open.
// Resolves once any decision this call opens has been fully answered — so a
// caller like runAll() can `await` it and genuinely pause the chain here,
// not just pop a modal and race ahead to the next agent regardless.
async function promptIfUrgent(justRan, mid = MID) {
  const r = await api('GET', `/api/mandates/${mid}/adjustments`).catch(() => null);
  if (!r) return;
  const pending = (r.adjustments || []).filter(a => a.status === 'pending');
  // Running the first agent on its own gets the same mandatory review as running
  // it inside the chain — the trigger is the agent, not how it was started.
  const first = justRan && justRan === RUN_AGENTS()[0]?.key;
  const list = first ? pending : pending.filter(a => a.severity === 'blocking' || a.severity === 'high');
  if (mid === MID) await loadDash().catch(() => {});
  if (!list.length) return;
  return new Promise(resolve => {
    GATE_RESOLVE = resolve;
    openDecision(list, null, first
      ? { mandatory: true, agent: justRan, agentName: agentName(justRan) }
      : {});
  });
}

// Lightweight modal for the Article-14 candidate notice.
function noticeModal(text, region) {
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px';
  const box = document.createElement('div');
  box.style.cssText = 'background:var(--surface-2,#fff);max-width:680px;width:100%;max-height:80vh;overflow:auto;border-radius:12px;padding:20px;box-shadow:0 10px 40px rgba(0,0,0,.3)';
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b>Candidate privacy notice${region ? ' · ' + esc(region) : ''}</b><span style="cursor:pointer;font-size:20px" data-x aria-label="close">✕</span></div><pre style="white-space:pre-wrap;font:13px/1.6 system-ui;margin:0 0 12px">${esc(text)}</pre><div style="display:flex;gap:8px"><button class="btn" data-copy>Copy notice</button><button class="btn ghost" data-close>Close</button></div>`;
  ov.appendChild(box); document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  box.querySelector('[data-x]').addEventListener('click', close);
  box.querySelector('[data-close]').addEventListener('click', close);
  box.querySelector('[data-copy]').addEventListener('click', () => { try { navigator.clipboard.writeText(text); } catch {} toast('Notice copied'); });
}

// Checkbox agent-selection — tick a subset, run only those (still in chain order).
const isPicked = k => { const el = document.querySelector(`[data-pick="${k}"]`); return !el || el.checked; };
function syncPickAll() {
  const boxes = [...document.querySelectorAll('#agent-list [data-pick]')];
  const all = $('#pick-all'); if (!all || !boxes.length) return;
  const on = boxes.filter(b => b.checked).length;
  all.checked = on === boxes.length; all.indeterminate = on > 0 && on < boxes.length;
}

async function runAll() {
  if (!MID) return;
  // Pin the mandate this chain run belongs to, exactly like runOne — a switch
  // of the mandate picker mid-chain must not redirect the rest of the sequence
  // onto whatever is now on screen, and starting a second chain for a DIFFERENT
  // mandate must not be blocked by this one still running.
  const mid = MID;
  if (CHAIN_RUNNING.has(mid)) return;   // already going for this mandate — a second click is a no-op, not an error
  const order = RUN_AGENTS().map(a => a.key).filter(isPicked);   // only the ticked agents, still in chain order
  if (!order.length) { toast('Tick at least one agent to run', true); return; }
  if (route !== 'agents') await go('agents');
  CHAIN_RUNNING.add(mid);
  const chainStart = Date.now();
  CHAIN_META[mid] = { chainStart, i: 0, total: order.length };
  const paint = () => { if (isLiveView(mid)) paintChainButton(mid); };

  if (isLiveView(mid)) order.forEach(k => { setState(k, 'running', 'queued'); setProg(k, 3); });
  paint();
  try {
    for (let i = 0; i < order.length; i++) {
      CHAIN_META[mid].i = i;
      paint();
      const r = await runOne(order[i], true).catch(() => null);
      if (!r) {
        const waiting = order.slice(i + 1);
        if (isLiveView(mid)) waiting.forEach(k => { setState(k, 'idle', 'waiting'); setProg(k, 0); });
        const whose = (MANDATES.find(x => x.id === mid) || {}).company || 'this mandate';
        toast(`Chain halted at ${agentName(order[i])} for ${whose} — ${waiting.length} agent(s) below are waiting for its output. Fix or ReRun it, then run the chain again.`, true);
        return;
      }
      // The gate that matters most: after the FIRST agent, every deviation it
      // found — any severity — needs an answer before the strategy agent below
      // it reasons from a brief that may already be wrong. Later agents only
      // interrupt for blocking/high findings. This genuinely pauses the loop —
      // promptIfUrgent() doesn't resolve until every finding in the batch has
      // been accepted, rejected, or acknowledged (see GATE_RESOLVE).
      await promptIfUrgent(order[i], mid);
    }
    const whose = (MANDATES.find(x => x.id === mid) || {}).company || 'the mandate';
    toast(`Chain complete in ${dur(Date.now() - chainStart)} for ${whose} — the dashboard and shortlist are populated`);
    if (MID === mid) go('dashboard'); else await loadDash().catch(() => {});   // elsewhere — don't yank the user back to a mandate they've moved on from
  } finally {
    CHAIN_RUNNING.delete(mid); delete CHAIN_META[mid];
    if (isLiveView(mid)) {
      const btn = $('#run-all');
      if (btn) { btn.disabled = false; btn.textContent = 'Run the whole chain'; }
    }
  }
}

async function stopOne(k) {
  const ck = rk(MID, k);
  const job = JOB_OF[ck]; if (!job) return toast(`${agentName(k)} is not running`, true);
  STOPPED.add(ck);
  try { await api('POST', `/api/jobs/${job}/stop`); toast(`Stopping ${agentName(k)}…`); }
  catch (e) { STOPPED.delete(ck); toast(e.message, true); }
}

async function setAgentModel(k, model) {
  try {
    const r = await api('POST', '/api/agent-model', { agent: k, model });
    const a = PIPELINE.find(x => x.key === k);
    if (a) { a.model = r.model; a.blocked = r.blocked; }
    if (r.name) MODEL_NAMES[r.model] = r.name;
    const tag = $(`#ag-${k} .agent-name .tag`);
    if (tag) { tag.className = `tag ${isOpenModel(r.model) ? 'open' : 'opus'}`; tag.textContent = modelShort(r.model); }
    toast(r.blocked ? `${agentName(k)}: ${r.blocked}` : `${agentName(k)} → ${modelShort(r.model)}`, !!r.blocked);
  } catch (e) { toast(e.message, true); }
}

async function loadOutput(k, open = false) {
  const out = await api('GET', `/api/mandates/${MID}/runs/${k}`).catch(() => null);
  const row = $(`#ag-${k}`); if (!row || !out) return;
  $('.agent-body', row).innerHTML = renderSections(out.data);
  if (open) row.classList.add('open');
}

function renderSections(d) {
  if (!d || !d.sections) return '<div class="empty">No structured output.</div>';
  let h = d.summary ? `<div class="osummary">${esc(d.summary)}</div>` : '';
  for (const s of d.sections) {
    h += `<div class="osec"><h4>${esc(s.heading || '')}</h4>`;
    if (s.bullets) h += `<ul>${s.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>`;
    else if (s.table) h += `<div class="tablewrap"><table class="dt"><thead><tr>${(s.table.columns || []).map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${(s.table.rows || []).map(r => `<tr>${(r || []).map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    else if (s.text) h += `<p>${esc(s.text)}</p>`;
    h += '</div>';
  }
  return h;
}

/* ═══════════════════ THE DECISION PROMPT ═══════════════════
   When a run pauses on a finding, this is what the user actually sees. It is a
   decision surface, not a notification: the gap is shown, the consequence is
   quantified, the proposed value is editable, and the run does not move until
   they answer. */

let GATE_JOB = null, GATE_OPTS = {}, GATE_ACCEPTED = 0, GATE_RESOLVE = null;

function severityMeta(sev) {
  return ({
    blocking: { cls: 'bad', label: 'Blocking', line: 'This will stop the search from succeeding as briefed.' },
    high:     { cls: 'warn', label: 'High', line: 'This will materially cost you pool size, speed or offer-accept.' },
    medium:   { cls: '', label: 'Medium', line: 'Worth a decision, but the search can proceed either way.' },
    low:      { cls: '', label: 'Low', line: 'For your awareness.' }
  })[sev] || { cls: '', label: sev, line: '' };
}

// A gap shown as a bar rather than a sentence — the point lands faster.
function gapVisual(a) {
  if (a.field !== 'comp_range') return '';
  const n = t => { const m = String(t || '').match(/(\d+(?:\.\d+)?)/g); return m ? m.map(Number) : []; };
  const cur = n(a.current_value), prop = n(a.proposed_value);
  if (!cur.length || !prop.length) return '';
  const lo = Math.min(...cur, ...prop), hi = Math.max(...cur, ...prop);
  const span = (hi - lo) || 1;
  const bar = (vals, color, label) => {
    const a0 = ((Math.min(...vals) - lo) / span) * 100;
    const w = Math.max(4, ((Math.max(...vals) - Math.min(...vals)) / span) * 100);
    return `<div class="gapbar-row"><span class="gapbar-l">${label}</span>
      <div class="gapbar-track"><i style="left:${a0}%;width:${w}%;background:${color}"></i></div>
      <span class="gapbar-v">${esc(vals.join('–'))}</span></div>`;
  };
  return `<div class="gapviz">
    ${bar(cur, 'var(--bad)', 'Your budget')}
    ${bar(prop, 'var(--ok)', 'Market')}
  </div>`;
}

function openDecision(findings, jobId = null, opts = {}) {
  GATE_JOB = jobId;
  GATE_OPTS = opts;
  const list = findings.filter(f => f.status === 'pending' || !f.status);
  if (!list.length) return finishDecisions();
  const a = list[0];
  const sev = severityMeta(a.severity);
  const advisory = String(a.field).startsWith('advisory:');
  const total = list.length;
  // After the first agent every deviation must be answered — no deferring, no
  // dismissing. That agent is the one that met the market, and a brief corrected
  // here saves every agent below it from reasoning off a wrong number.
  const must = !!opts.mandatory;

  $('#decision').innerHTML = `
    <div class="dec-box">
      <div class="dec-head ${sev.cls}">
        <div class="dec-sev"><span class="tag ${sev.cls}">${sev.label}</span>
          ${jobId ? '<span class="tag">Run paused</span>' : ''}
          ${must ? '<span class="tag bad">Decision required</span>' : ''}
          ${total > 1 ? `<span class="dec-count">1 of ${total}</span>` : ''}</div>
        <h2>${esc(a.label)}</h2>
        <p>${esc(sev.line)} Raised by <b>${esc(String(a.agent).replace(/^check:/, 'the app, checking ').replace(/_/g, ' '))}</b>.</p>
        ${must && opts.agentName ? `<p class="dec-lead"><b>${esc(opts.agentName)}</b> has finished and compared your brief to what it actually found in the market. Every deviation it reported needs your call before the rest of the chain runs — and anything you accept is folded back into its output, so the agents below read the corrected version.</p>` : ''}
      </div>
      <div class="dec-body">
        ${gapVisual(a)}
        <div class="dec-diff">
          <div class="side now"><span class="l">Your brief says</span><div class="v">${esc(a.current_value) || '<i>empty</i>'}</div></div>
          <div class="arrow">→</div>
          <div class="side next"><span class="l">Change it to</span>
            ${advisory ? `<div class="v">${esc(a.proposed_value)}</div>`
              : `<textarea id="dec-val" rows="${String(a.proposed_value).includes('\n') ? 4 : 2}">${esc(a.proposed_value)}</textarea>
                 <span class="dec-editnote">Editable — put in your own number if you disagree with the proposal.</span>`}</div>
        </div>
        ${a.reason ? `<div class="dec-block"><h5>Why this came up</h5><p>${esc(a.reason)}</p></div>` : ''}
        ${a.evidence ? `<div class="dec-block"><h5>The evidence</h5><p class="mono-ish">${esc(a.evidence)}</p></div>` : ''}
        ${a.impact ? `<div class="dec-block impact"><h5>What changes if you accept</h5><p>${esc(a.impact)}</p></div>` : ''}
        ${advisory ? '<div class="dec-block"><p style="color:var(--muted)">This one names no editable field, so it cannot be applied automatically. Note it and change the mandate yourself if you agree.</p></div>' : ''}
      </div>
      <div class="dec-foot">
        ${advisory
          ? `<button class="btn" id="dec-ack">Noted — continue</button>`
          : `<button class="btn" id="dec-accept">Accept &amp; update the brief</button>
             <button class="btn ghost" id="dec-reject">Keep my brief</button>`}
        ${total > 1 && !must ? `<button class="btn ghost" id="dec-skip">Decide later</button>` : ''}
        <span class="dec-spacer"></span>
        ${must ? '' : jobId ? `<button class="btn ghost" id="dec-stop">Stop the run</button>` : `<button class="btn ghost" id="dec-close">Close</button>`}
      </div>
      ${must
        ? `<div class="dec-note">Answer each finding to continue — there ${total === 1 ? 'is 1' : `are ${total}`} to go. Accepting rewrites the brief and then revises ${esc(opts.agentName || 'this agent')}'s output to match, so nothing downstream inherits a contradiction.</div>`
        : jobId ? `<div class="dec-note">The chain is paused here. Whatever you decide is applied before the next agent starts, so the rest of the run works from the corrected brief.</div>` : ''}
    </div>`;
  $('#decision').classList.remove('hidden');

  const next = async () => {
    const rest = list.slice(1);
    if (rest.length) return openDecision(rest, jobId, opts);
    await finishDecisions();
  };
  const decide = async (status) => {
    try {
      const val = $('#dec-val') ? $('#dec-val').value : null;
      const r = await api('POST', `/api/mandates/${MID}/adjustments`, { id: a.id, status, value: val });
      MANDATES = await api('GET', '/api/mandates').catch(() => MANDATES);
      if (status === 'accepted') GATE_ACCEPTED++;
      toast(status === 'accepted' ? `Brief updated — ${a.label} is now "${val || a.proposed_value}"` : 'Kept your brief as written');
    } catch (e) { toast(e.message, true); }
    next();
  };
  $('#dec-accept')?.addEventListener('click', () => decide('accepted'));
  $('#dec-reject')?.addEventListener('click', () => decide('rejected'));
  $('#dec-ack')?.addEventListener('click', next);
  $('#dec-skip')?.addEventListener('click', next);
  $('#dec-close')?.addEventListener('click', closeDecision);
  $('#dec-stop')?.addEventListener('click', async () => { closeDecision(); await continueRun('abort'); });
}

// Every finding has been answered. If any were accepted, the agent's own output
// is now arguing from a superseded brief — so it is revised before the run is
// allowed to continue.
async function finishDecisions() {
  const opts = GATE_OPTS || {};
  const jobId = GATE_JOB;
  const accepted = GATE_ACCEPTED;
  GATE_ACCEPTED = 0; GATE_OPTS = {};

  if (accepted && opts.agent) {
    await runRevision(opts.agent, opts.agentName || agentName(opts.agent), accepted);
  } else {
    closeDecision();
  }
  if (jobId) { GATE_JOB = jobId; await continueRun('continue'); }
  await loadDash();
  // Unblock whoever is waiting on this decision — chiefly runAll(), which pauses
  // the chain right here until every finding this batch raised has an answer.
  if (GATE_RESOLVE) { const done = GATE_RESOLVE; GATE_RESOLVE = null; done(); }
}

// The revision pass, with its own progress panel — it is a model call, so it
// takes a moment and the user should see why they are waiting.
async function runRevision(agentKey, name, accepted) {
  $('#decision').innerHTML = `
    <div class="dec-box">
      <div class="dec-head ok">
        <div class="dec-sev"><span class="tag ok">Applying your changes</span></div>
        <h2>Revising ${esc(name)}</h2>
        <p>You accepted ${accepted} correction${accepted === 1 ? '' : 's'}. The brief is updated — now the output is being brought in line with it, so nothing below inherits a contradiction.</p>
      </div>
      <div class="dec-body">
        <div class="revbar"><i id="rev-bar"></i></div>
        <p class="dec-block" id="rev-msg" style="margin-top:12px;color:var(--text-2);font-size:13px">
          Starting… <span id="rev-elapsed" style="font-family:var(--mono);color:var(--muted)"></span></p>
        <p class="af-note" style="margin-top:14px">This is a revision, not a re-run — the research and the crawl are already done, so it re-derives the affected analysis rather than paying for all of it again. A deep-reasoning model can sit silently "thinking" for several minutes before any text appears — that is normal, not stuck; the clock below is proof it is still working.</p>
      </div>
    </div>`;
  $('#decision').classList.remove('hidden');
  // A silent "thinking" phase with no progress-percentage change used to look
  // indistinguishable from a genuine hang — this ticking clock is the fix: it
  // moves every second regardless of whether the server has anything new to
  // report, so "still working" stays visibly true the whole time.
  const revStart = Date.now();
  const revClock = setInterval(() => {
    const el = $('#rev-elapsed'); if (el) el.textContent = `· ${dur(Date.now() - revStart)} elapsed`;
  }, 1000);
  try {
    const { job } = await api('POST', `/api/mandates/${MID}/revise`, { agent: agentKey });
    const res = await pollJob(job, (p, msg) => {
      const bar = $('#rev-bar'); if (bar) bar.style.width = `${Math.max(8, p)}%`;
      const m = $('#rev-msg'); if (m && msg) m.firstChild.textContent = `${msg} `;
    });
    toast(`${name} revised in ${dur(res.durationMs)} — ${res.corrections} correction${res.corrections === 1 ? '' : 's'} folded in`);
    if (route === 'agents') await loadOutput(agentKey, false);
  } catch (e) {
    toast(`Could not revise ${name}: ${e.message}`, true);
  } finally {
    clearInterval(revClock);
  }
  closeDecision();
}

function closeDecision() {
  $('#decision').classList.add('hidden'); GATE_JOB = null;
  // Closing without answering everything still has to unblock a chain waiting
  // on this gate — otherwise runAll() hangs forever on a promise that never
  // resolves. Only reachable for a non-mandatory gate; the mandatory one after
  // the first agent has no close button, so it can't be dismissed this way.
  if (GATE_RESOLVE) { const done = GATE_RESOLVE; GATE_RESOLVE = null; done(); }
}
async function continueRun(action) {
  if (!GATE_JOB && action !== 'abort') return;
  const job = GATE_JOB; GATE_JOB = null;
  try { await api('POST', `/api/jobs/${job}/continue`, { action }); }
  catch (e) { toast(e.message, true); }
}

/* ═══════════════════ SETTINGS ═══════════════════ */
async function openSettings() {
  const s = await api('GET', '/api/settings').catch(() => ({}));
  const stat = (id, on) => { const e = $(id); e.textContent = on ? 'Connected.' : 'Not connected.'; e.style.color = on ? 'var(--ok)' : 'var(--muted)'; };
  $('#s-openrouter').value = ''; stat('#s-open-note', s.openrouter_configured);
  $('#s-key').value = ''; stat('#s-key-note', s.anthropic_configured);
  $('#s-apify').value = ''; stat('#s-apify-note', s.apify_configured);
  $('#s-pdl').value = ''; stat('#s-pdl-note', s.pdl_configured);
  $('#s-dfs-login').value = s.dfs_login || ''; $('#s-dfs-pass').value = ''; stat('#s-dfs-note', s.dfs_configured);
  $('#s-brain').value = s.project_brain || ''; $('#s-brain-chars').textContent = s.brain_chars || 0;
  const LBL = { linkedin_search: 'LinkedIn people search', linkedin_profile: 'Profile detail', linkedin_posts: 'Posts',
    linkedin_comments: 'Comments', naukri: 'Naukri',
    email_crust: 'Email · company domain', email_bounce: 'Email · real-time verify',
    email_pequod: 'Email · verified finder', email_byname: 'Email · name + company',
    email_finder: 'Email · legacy finder', person_enrich: 'Phone · people data labs',
    web: 'Open web', serp: 'Search results', site: 'Site crawl' };
  $('#apify-auto').innerHTML = Object.entries(s.apify_actors_auto || {}).map(([k, a]) =>
    `<span class="aa"><span class="pl">${esc(LBL[k] || k)}</span><span class="ac">${esc(a)}</span></span>`).join('');
  indexModels(s.agent_models);
  $('#s-models').innerHTML = (s.agent_models || []).filter(m => m.key !== 'form').map(m => `
    <div class="model-row"><div class="mr-name">${esc(m.name)}<small>Agent ${m.n} · ${esc(m.tier_label || 'Deep research')}</small></div>
      <select data-key="${esc(m.key)}">${modelOptionsHTML(m.options, m.model)}</select></div>`).join('');
  loadBrain();
  api('GET', '/api/compliance/settings').then(cs => {
    $('#s-retention').value = cs.retention_days || 0;
    $('#s-eugate').checked = !!cs.eu_sourcing_gate;
    $('#s-eugate-chip')?.classList.toggle('on', !!cs.eu_sourcing_gate);
  }).catch(() => {});
  $('#settings-modal').classList.remove('hidden');
}
async function loadBrain() {
  const r = await api('GET', '/api/brain').catch(() => ({ files: [] }));
  $('#s-brain-chars').textContent = r.brain_chars || 0;
  $('#brain-list').innerHTML = r.files.length ? r.files.map(f => `<div class="filerow">
    <span class="ic">BR</span><div style="min-width:0"><b>${esc(f.name)}</b><small>${fmtBytes(f.bytes)}</small></div>
    <div class="acts"><button data-brm="${esc(f.name)}">Remove</button></div></div>`).join('') : '<div class="empty">No brain files yet.</div>';
  $$('#brain-list [data-brm]').forEach(b => b.addEventListener('click', async () => {
    await api('DELETE', `/api/brain?name=${encodeURIComponent(b.dataset.brm)}`).catch(() => {}); loadBrain(); toast('Removed');
  }));
}
async function uploadBrain(fileList) {
  let ok = 0;
  for (const f of [...fileList]) {
    try {
      const r = await fetch(`/api/brain?name=${encodeURIComponent(f.webkitRelativePath || f.name)}`, { method: 'POST', body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
      ok++;
    } catch (e) { toast(e.message, true); }
  }
  loadBrain(); toast(`${ok} file(s) added to Project Brain`);
}
$('#s-eugate')?.addEventListener('change', e => $('#s-eugate-chip')?.classList.toggle('on', e.target.checked));
$('#s-comp-save')?.addEventListener('click', async () => {
  try {
    const r = await api('POST', '/api/compliance/settings', { retention_days: Number($('#s-retention').value) || 0, eu_sourcing_gate: $('#s-eugate').checked });
    $('#s-comp-note').textContent = `Saved · retention ${r.retention_days}d · EU gate ${r.eu_sourcing_gate ? 'on' : 'off'}`;
  } catch (err) { $('#s-comp-note').textContent = err.message; }
});
$('#btn-settings').addEventListener('click', openSettings);
$('#settings-close').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-cancel').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-modal').addEventListener('click', e => { if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden'); });
$('#brain-folder').webkitdirectory = true;
$('#brain-files').addEventListener('change', e => { uploadBrain(e.target.files); e.target.value = ''; });
$('#brain-folder').addEventListener('change', e => { uploadBrain(e.target.files); e.target.value = ''; });
$('#settings-save').addEventListener('click', async () => {
  const agent_models = {};
  $$('#s-models select').forEach(i => { agent_models[i.dataset.key] = i.value.trim(); });
  const body = { project_brain: $('#s-brain').value, agent_models, dfs_login: $('#s-dfs-login').value.trim() };
  const put = (id, key) => { const v = $(id).value.trim(); if (v) body[key] = v; };
  put('#s-key', 'anthropic_key'); put('#s-openrouter', 'openrouter_key'); put('#s-apify', 'apify_token');
  put('#s-dfs-pass', 'dfs_password'); put('#s-pdl', 'pdl_api_key');
  try {
    await api('POST', '/api/settings', body);
    $('#settings-modal').classList.add('hidden');
    toast('Settings saved');
    [HEALTH, PIPELINE] = await Promise.all([api('GET', '/api/health'), api('GET', '/api/pipeline')]);
    indexModels(PIPELINE); renderStatus(); go(route);
  } catch (e) { toast(e.message, true); }
});

boot();
