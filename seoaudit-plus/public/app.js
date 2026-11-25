// SEOAudit++ front end. Plain JS, no build step, hand-drawn SVG charts.
// Routes: #/home · #/new[/projectId] · #/run/:id/:tab · #/news · #/settings
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n == null || n === '' || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('en-IN');
const ico = (n, cls = '') => `<svg class="ico ${cls}"><use href="#i-${n}"/></svg>`;
const fav = d => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(String(d || '').replace(/^https?:\/\//, '').split('/')[0])}&sz=64`;
const AUDITS = { technical: 'Technical', meta: 'Meta data', backend: 'Back end', schema: 'Schema', onpage: 'On-page', backlinks: 'Backlinks', code: 'Code', local: 'Business listings', merchant: 'Merchant / Shopping' };
const CLASSES = ['primary', 'secondary', 'long_tail', 'question', 'new', 'emerging', 'location', 'merchant', 'programmatic'];
const CLS_LABEL = { primary: 'Primary', secondary: 'Secondary', long_tail: 'Long-tail', question: 'Questions', new: 'New', emerging: 'Emerging', location: 'Location', merchant: 'Merchant', programmatic: 'Programmatic', branded: 'Branded', competitor_brand: 'Competitor brand', other_brand: 'Other brand', off_category: 'Not the product', off_topic: 'Off-topic', tracked: 'In share of voice' };
const PAL = ['#0071e3', '#ff375f', '#30d158', '#ff9f0a', '#5e5ce6', '#64d2ff', '#bf5af2', '#ffd60a', '#8e8e93'];
const STAGES = [
  ['resolve', 'Understanding the brief', 'Resolving competitor domains, connecting Search Console & GA4', 'search'],
  ['collect', 'Crawling & collecting data', 'Scrapy crawl, competitor crawls, backlinks, Search Console', 'globe'],
  ['render', 'Rendering in Chrome', 'Selenium measures speed, JavaScript and Core Web Vitals', 'bolt'],
  ['keywords', 'Building the keyword universe', 'Expanding your narrative into every keyword class', 'key'],
  ['rankings', 'Ranking & share of voice', 'Live search results for you and every competitor', 'chart'],
  ['audits', 'Running the 7 audits', 'Technical, meta, back end, schema, on-page, links, code', 'wrench'],
  ['portfolio', 'Keyword portfolio', 'Live Google positions (Python checker), quick wins, erratic keywords, narratives, local', 'layers'],
  ['agents', 'Writing the fixes', 'AI agents prescribe a remedy for every finding', 'sparkle'],
  ['strategy', 'Choosing the strategy', 'Best keyword combination, target and timeframe', 'target'],
  ['workplan', 'Planning the work', 'Sprints by Dev / SEO / Content capacity', 'list'],
  ['dashboard', 'Preparing your dashboard', 'Putting it all on one screen', 'layers']
];
// Stages run in two branches at once (crawl → render beside keywords → rankings;
// portfolio, agents and strategy → work plan together), so several can be "now".
// Only the stages listed above count toward progress (internal ones such as
// `inputs` do not).
const STAGE_KEYS = new Set(STAGES.map(s => s[0]));
const stagesDone = run => new Set((run.stages || []).map(s => s.stage).filter(k => STAGE_KEYS.has(k)));
function stagesNow(run, done) {
  const on = new Set();
  for (const l of run.log || []) if (l.stage && STAGE_KEYS.has(l.stage)) { if (l.done) on.delete(l.stage); else on.add(l.stage); }
  const now = STAGES.map((s, n) => n).filter(n => on.has(STAGES[n][0]) && !done.has(STAGES[n][0]));
  const first = STAGES.findIndex(s => !done.has(s[0]));
  return now.length ? now : first >= 0 ? [first] : [];
}
const nowText = idxs => idxs.map(n => STAGES[n][1]).join(' · ') + (idxs.length === 1 ? ' — ' + STAGES[idxs[0]][2] : '');
const S = { state: null, overview: null, run: null, runId: null, es: null, auditTab: 'technical', kw: { cls: '', cluster: '', q: '' }, news: { cat: '', q: '' } };

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && window.showLogin) { window.showLogin(); throw new Error('Sign in required'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
function toast(m, ms = 3200) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), ms); }
const scoreColor = v => v == null ? '#8e8e93' : v >= 85 ? '#30d158' : v >= 70 ? '#34c759' : v >= 55 ? '#ff9f0a' : v >= 40 ? '#ff9500' : '#ff3b30';
const ago = iso => { if (!iso) return ''; const h = (Date.now() - new Date(iso)) / 36e5; return h < 1 ? 'just now' : h < 24 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };
const view = () => $('#view');

/* ================================ charts ================================ */
function ring(v, { size = 150, stroke = 14, label = '', sub = '', color, text } = {}) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, f = Math.max(0, Math.min(100, v || 0)) / 100, col = color || scoreColor(v);
  const id = 'g' + Math.random().toString(36).slice(2, 8);
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(label)} ${v ?? ''}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${col}"/><stop offset="1" stop-color="${col === '#0071e3' ? '#bf5af2' : '#64d2ff'}"/></linearGradient></defs>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" style="stroke:var(--line-2)" stroke-width="${stroke}"/>
    ${v == null ? '' : `<circle class="arc" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="url(#${id})" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${c * f} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`}
    <text x="50%" y="${size / 2 + (sub ? 2 : 8)}" text-anchor="middle" font-size="${size / 3.6}" font-weight="700" letter-spacing="-0.02em" style="fill:var(--ink)">${text ?? v ?? '—'}</text>
    ${sub ? `<text x="50%" y="${size / 2 + size / 6.5}" text-anchor="middle" font-size="${size / 13}" style="fill:var(--muted)">${esc(sub)}</text>` : ''}
  </svg>`;
}
function bars(cats, series, { h = 230, unit = '', highlight = null, max = null } = {}) {
  if (!cats.length) return '<div class="empty">No data</div>';
  const W = 600, H = h, pad = { l: 36, r: 8, t: 18, b: 62 };
  const all = series.flatMap(s => s.values.map(Number).filter(x => !isNaN(x)));
  const mx = max || Math.max(1, ...all) * 1.15;
  const gw = (W - pad.l - pad.r) / cats.length, bw = Math.min(40, gw * 0.78 / series.length);
  // Each colour gets a vertical gradient (colour → a brighter tint) for a glossy, vibrant bar.
  const gid = 'b' + Math.random().toString(36).slice(2, 7);
  const cols = [...new Set([...series.map((x, j) => x.color || PAL[j % PAL.length]), PAL[0], '#d2d2d7'])];
  let out = `<svg viewBox="0 0 ${W} ${H}" width="100%"><defs>${cols.map((c, k) => `<linearGradient id="${gid}${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="${c}" stop-opacity=".55"/></linearGradient>`).join('')}</defs>`;
  const fillOf = c => `url(#${gid}${cols.indexOf(c)})`;
  for (let i = 0; i <= 4; i++) { const y = pad.t + (H - pad.t - pad.b) * i / 4; out += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" style="stroke:var(--line-2)"/><text x="${pad.l - 6}" y="${y + 4}" font-size="10" text-anchor="end" style="fill:var(--muted)">${Math.round(mx * (1 - i / 4) * 10) / 10}</text>`; }
  cats.forEach((c, i) => {
    series.forEach((s, j) => {
      const raw = s.values[i], v = Number(raw) || 0;
      const bh = Math.max(raw == null ? 0 : 2, (H - pad.t - pad.b) * v / mx);
      const x = pad.l + gw * i + (gw - bw * series.length) / 2 + bw * j;
      const col = series.length === 1 && highlight != null ? (i === highlight ? PAL[0] : '#d2d2d7') : (s.color || PAL[j % PAL.length]);
      out += `<rect x="${x}" y="${H - pad.b - bh}" width="${bw - 3}" height="${bh}" rx="6" fill="${fillOf(col)}"><title>${esc(c)} · ${esc(s.name)}: ${raw == null ? 'not measured' : v + unit}</title></rect>`;
      if (bw > 15) out += `<text x="${x + bw / 2 - 1.5}" y="${H - pad.b - bh - 5}" font-size="9.5" font-weight="700" text-anchor="middle" style="fill:${raw == null ? 'var(--muted)' : 'var(--ink-2)'}">${raw == null ? 'n/m' : (v !== 0 && Math.abs(v) < 1 ? Math.round(v * 100) / 100 : Math.round(v * 10) / 10).toLocaleString('en-IN') + (unit === '%' ? '%' : '')}</text>`;
    });
    const lab = String(c).length > 18 ? String(c).slice(0, 17) + '…' : c;
    out += `<text transform="translate(${pad.l + gw * i + gw / 2},${H - pad.b + 14}) rotate(${cats.length > 5 ? 26 : 0})" font-size="10.5" text-anchor="${cats.length > 5 ? 'start' : 'middle'}" style="fill:var(--ink-2)">${esc(lab)}</text>`;
  });
  out += '</svg>';
  if (series.length > 1) out += `<div class="legend">${series.map((s, j) => `<span><i style="background:${s.color || PAL[j % PAL.length]}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  return out;
}
function line(cats, series, { h = 220, unit = '' } = {}) {
  if (!cats.length) return '<div class="empty">No data</div>';
  const W = 600, H = h, pad = { l: 38, r: 34, t: 22, b: 28 };
  const all = series.flatMap(s => s.values.filter(v => v != null));
  const mx = Math.max(1, ...all) * 1.18;
  const X = i => pad.l + (W - pad.l - pad.r) * (cats.length === 1 ? 0.5 : i / (cats.length - 1));
  const Y = v => H - pad.b - (H - pad.t - pad.b) * v / mx;
  const gid = 'lg' + Math.random().toString(36).slice(2, 7);
  let out = `<svg viewBox="0 0 ${W} ${H}" width="100%"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PAL[0]}" stop-opacity=".28"/><stop offset="1" stop-color="${PAL[0]}" stop-opacity="0"/></linearGradient><linearGradient id="${gid}s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0071e3"/><stop offset=".55" stop-color="#bf5af2"/><stop offset="1" stop-color="#ff375f"/></linearGradient><filter id="${gid}f"><feGaussianBlur stdDeviation="3"/></filter></defs>`;
  for (let i = 0; i <= 4; i++) { const y = pad.t + (H - pad.t - pad.b) * i / 4; out += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" style="stroke:var(--line-2)"/><text x="${pad.l - 6}" y="${y + 4}" font-size="10" text-anchor="end" style="fill:var(--muted)">${Math.round(mx * (1 - i / 4) * 10) / 10}</text>`; }
  series.forEach((s, j) => {
    const pts = s.values.map((v, i) => v == null ? null : [X(i), Y(v)]).filter(Boolean);
    if (j === 0 && pts.length > 1) out += `<path d="M${pts[0][0]},${H - pad.b} ${pts.map(p => `L${p[0]},${p[1]}`).join(' ')} L${pts[pts.length - 1][0]},${H - pad.b}Z" fill="url(#${gid})"/>`;
    const stroke = j === 0 && !s.color ? `url(#${gid}s)` : (s.color || PAL[j]);
    if (j === 0 && !s.color && pts.length > 1) out += `<polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${stroke}" stroke-width="7" opacity=".35" filter="url(#${gid}f)"/>`;
    out += `<polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${j ? 2 : 3.4}" stroke-linejoin="round" ${s.dash ? 'stroke-dasharray="6 6"' : ''}/>`;
    s.values.forEach((v, i) => { if (v != null && j === 0) out += `<circle cx="${X(i)}" cy="${Y(v)}" r="5" fill="${PAL[1]}" style="stroke:var(--surface)" stroke-width="2"><title>${esc(s.name)} ${cats[i]}: ${v}${unit}</title></circle><text x="${X(i)}" y="${Y(v) - 11}" font-size="10.5" text-anchor="${i === s.values.length - 1 && cats.length > 1 ? 'end' : i === 0 && cats.length > 1 ? 'start' : 'middle'}" font-weight="800" fill="${PAL[0]}">${v}${unit}</text>`; });
  });
  cats.forEach((c, i) => { out += `<text x="${X(i)}" y="${H - 8}" font-size="10.5" text-anchor="middle" style="fill:var(--muted)">${esc(c)}</text>`; });
  out += `</svg><div class="legend">${series.map((s, j) => `<span><i style="background:${s.color || PAL[j]}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  return out;
}
function donut(cats, values, { unit = '%', size = 150 } = {}) {
  const tot = values.reduce((s, v) => s + (v || 0), 0) || 1;
  let a = -Math.PI / 2, out = `<div class="row" style="gap:18px;align-items:center;flex-wrap:nowrap"><svg viewBox="0 0 120 120" width="${size}" style="flex:none">`;
  values.forEach((v, i) => {
    const f = (v || 0) / tot, b = a + f * 2 * Math.PI;
    if (f > 0.0005) {
      const large = f > 0.5 ? 1 : 0, r = 54, ri = 34, p = (ang, rr) => `${60 + rr * Math.cos(ang)},${60 + rr * Math.sin(ang)}`;
      out += f >= 0.999 ? `<circle cx="60" cy="60" r="44" fill="none" stroke="${PAL[i % PAL.length]}" stroke-width="20"/>` : `<path d="M${p(a, r)} A${r},${r} 0 ${large} 1 ${p(b, r)} L${p(b, ri)} A${ri},${ri} 0 ${large} 0 ${p(a, ri)} Z" fill="${PAL[i % PAL.length]}" style="stroke:var(--surface)" stroke-width="1.5"><title>${esc(cats[i])}: ${v}${unit}</title></path>`;
    }
    a = b;
  });
  out += `</svg><div class="legend" style="flex-direction:column;gap:5px;margin:0">${cats.map((c, i) => `<span><i style="background:${PAL[i % PAL.length]}"></i>${esc(c)} <b style="color:var(--ink)">${values[i] ?? 0}${unit}</b></span>`).join('')}</div></div>`;
  return out;
}

/* ================================ shell ================================ */
// The app is always light (user preference): the OS dark setting is ignored and
// any older saved "dark" choice is cleared.
document.documentElement.dataset.theme = 'light';
try { localStorage.removeItem('sp_theme'); } catch { /* private mode */ }

function shell(active) {
  const brands = (S.overview && S.overview.brands) || [];
  const curProject = S.run && S.run.run ? S.run.run.project_id : null;
  $('#nav').innerHTML = `
    <a href="#/home" class="${active === 'home' ? 'on' : ''}">${ico('home')}Home</a>
    <a href="#/reports" class="${active === 'reports' ? 'on' : ''}">${ico('file')}Reports</a>
    <a href="#/news" class="${active === 'news' ? 'on' : ''}">${ico('news')}SEO News</a>
    <a href="#/settings" class="${active === 'settings' ? 'on' : ''}">${ico('gear')}Settings</a>
    ${brands.length ? '<div class="label">Your brands</div>' : ''}
    ${brands.slice(0, 14).map(b => { const id = (b.latest && b.latest.id) || (b.lastRun && b.lastRun.id); return id ? `<a class="brandlink ${active === 'run' && (b.project_ids || [b.id]).includes(curProject) ? 'on' : ''}" href="#/run/${b.running || id}/overview"><img src="${fav(b.domain)}" alt="" loading="lazy">${esc(b.brand)}${b.running ? '<span class="cnt"><span class="dot live"></span></span>' : b.latest && b.latest.health != null ? `<span class="cnt" style="color:${scoreColor(b.latest.health)}">${b.latest.health}</span>` : ''}</a>` : ''; }).join('')}`;
  $('#mobilebar').innerHTML = [['home', 'home', 'Home'], ['new', 'plus', 'New audit'], ['reports', 'file', 'Reports'], ['news', 'news', 'News'], ['settings', 'gear', 'Settings']].map(([r, i, l]) => `<a href="#/${r}" class="${active === r ? 'on' : ''}">${ico(i)}${l}</a>`).join('');
  const running = brands.filter(b => b.running).length;
  $('#footTxt').textContent = running ? `${running} audit${running > 1 ? 's' : ''} running` : 'Ready';
  $('#healthDot').className = `dot ${running ? 'live' : 'ok'}`;
}
function crumb(html, right = '') { $('#crumb').innerHTML = html; $('#topRight').innerHTML = right; }
async function loadOverview() { try { S.overview = await api('/api/overview'); } catch { S.overview = S.overview || { brands: [] }; } }

/* ================================ router ================================ */
async function route() {
  const [h0, q0] = (location.hash.replace(/^#\/?/, '') || 'home').split('?');
  const h = h0 || 'home'; S.hashQuery = new URLSearchParams(q0 || '');
  const [page, a, b] = h.split('/');
  if (S.es && !(page === 'run' && Number(a) === S.runId)) { S.es.close(); S.es = null; }
  clearInterval(S.tick);
  window.scrollTo(0, 0);
  await loadOverview();
  if (page === 'new') { shell('new'); return wizard(a ? Number(a) : null); }
  if (page === 'run' && a) return runPage(Number(a), b || 'overview');
  if (page === 'reports') { shell('reports'); return reportsLibrary(); }
  if (page === 'news') { shell('news'); return newsPage(); }
  if (page === 'settings') { shell('settings'); return settingsPage(); }
  shell('home'); return home();
}
window.addEventListener('hashchange', route);

/* ================================ home ================================ */
function spark(hist) {
  const v = hist.map(h => h.health).filter(x => x != null);
  if (v.length < 2) return '<span class="tiny muted">health over time appears after a second run</span>';
  const W = 120, H = 30, mx = Math.max(...v), mn = Math.min(...v);
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * W},${H - ((x - mn) / (mx - mn || 1)) * (H - 4) + 2}`).join(' ');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline points="${pts}" fill="none" stroke="${PAL[0]}" stroke-width="2.2" stroke-linejoin="round"/></svg>`;
}
function home() {
  crumb(`${ico('home')}<span>Home</span>`, `<a class="btn primary" href="#/new">${ico('plus')}New audit</a>`);
  const brands = S.overview.brands;
  view().innerHTML = `<div class="page stack">
    <section class="hero-band">
      <h1>Audit. Fix. Grow your share of search.</h1>
      <p>SEOAudit++ crawls your site and your competitors, measures every SEO signal, writes the fix for each problem, and plans the work to a share-of-voice target — from four quick answers.</p>
      <a class="btn lg" href="#/new">${ico('rocket')}Start a new audit</a>
      <div class="steps-mini"><span><i>1</i>Your website</span><span><i>2</i>Competitors</span><span><i>3</i>Keywords</span><span><i>4</i>Timeframe</span><span>${ico('arrow')}Results in ~15 min</span></div>
    </section>
    ${brands.length ? `<div class="between"><h2>Your brands</h2><span class="muted small">one folder per brand · every run is a version (V1, V2…) · Re-run keeps everything and only asks for the period</span></div>
    <div class="grid g3">${brands.map(brandCard).join('')}</div>` : `<div class="card empty"><div class="big">🔎</div><h3>No audits yet</h3><p>Your first audit takes four answers and about 15 minutes.</p><a class="btn primary" href="#/new">${ico('plus')}Start your first audit</a></div>`}
    <div id="homeNews"></div>
  </div>`;
  $$('.brand-card').forEach(c => c.onclick = e => { if (e.target.closest('a,button')) return; location.hash = c.dataset.href; });
  newsPanel($('#homeNews'), null);
}
function brandCard(b) {
  const L = b.latest;
  const href = b.running ? `#/run/${b.running}/overview` : L ? `#/run/${L.id}/overview` : b.lastRun ? `#/run/${b.lastRun.id}/overview` : `#/new/${b.id}`;
  const vs = b.versions || [];
  return `<div class="card brand-card" data-href="${href}">
    <div class="between"><div class="bhead"><img src="${fav(b.domain)}" alt=""><div><h3>📁 ${esc(b.brand)}</h3><div class="muted small">${esc(b.domain)} · ${esc(b.category || '')} · ${vs.length} run${vs.length === 1 ? '' : 's'}</div></div></div>
      ${b.running ? '<span class="pill running"><span class="dot live"></span>running</span>' : L ? `<span class="pill ${b.quality ? b.quality.level : ''}" title="${b.quality ? `Data quality: audit ${b.quality.days} day(s) old · ${b.quality.pulls} data pulls · ${b.quality.quarantined} quarantined` : ''}">${b.quality ? (b.quality.level === 'good' ? '● fresh data' : b.quality.level === 'warn' ? '● ageing data' : '● stale data') + ' · ' : ''}${ago(L.at)}</span>` : `<span class="pill ${b.lastRun ? b.lastRun.status : ''}">${b.lastRun ? b.lastRun.status : 'new'}</span>`}</div>
    ${L ? `<div class="metrics">
      <div class="metric"><b style="color:${scoreColor(L.health)}">${L.health ?? '—'}</b><span>SEO health</span></div>
      <div class="metric"><b>${L.sov ?? '—'}%</b><span>SOV · target ${L.target != null ? Math.round(L.target) : '—'}%</span></div>
      <div class="metric"><b>${fmt(L.critical)}</b><span>urgent fixes</span></div></div>` : '<div class="muted small" style="margin:16px 0">No finished audit yet.</div>'}
    ${vs.length ? `<div class="versions">${vs.slice(0, 5).map(v => `<a class="ver" href="#/run/${v.run_id}/overview" title="${esc(v.period)}"><span>📂 <b>${esc(v.label)}</b></span><span class="tiny muted">${v.status === 'done' ? (v.health != null ? `health ${Math.round(v.health)}` : 'done') : esc(v.status)}</span></a>`).join('')}${vs.length > 5 ? `<a class="ver tiny muted" href="#/reports">+${vs.length - 5} older versions</a>` : ''}</div>` : ''}
    <div class="between"><span>${spark(b.history)}</span><span class="row"><a class="btn sm ghost" href="#/reports">${ico('file')}Reports</a><a class="btn sm soft" href="#/new/${b.id}">${ico('refresh')}Re-run</a>${L ? `<a class="btn sm" href="#/run/${L.id}/overview">Open ${ico('arrow')}</a>` : b.lastRun ? `<a class="btn sm" href="#/run/${b.lastRun.id}/overview">${b.lastRun.status === 'stopped' || b.lastRun.status === 'interrupted' ? 'Resume' : 'Open'} ${ico('arrow')}</a>` : ''}</span></div>
  </div>`;
}

/* ================================ wizard ================================ */
const W = {};
const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);   // the local calendar date
const dayShift = n => new Date(Date.now() - n * 86400e3);
const PRESETS = {
  m30: { label: 'Last 30 days vs previous 30', calc: () => ({ b: { from: iso(dayShift(29)), to: iso(dayShift(0)) }, a: { from: iso(dayShift(59)), to: iso(dayShift(30)) } }) },
  yoy: { label: 'Last 30 days vs same time last year', calc: () => ({ b: { from: iso(dayShift(29)), to: iso(dayShift(0)) }, a: { from: iso(dayShift(394)), to: iso(dayShift(365)) } }) },
  q90: { label: 'Last 90 days vs previous 90', calc: () => ({ b: { from: iso(dayShift(89)), to: iso(dayShift(0)) }, a: { from: iso(dayShift(179)), to: iso(dayShift(90)) } }) },
  custom: { label: 'Custom ranges', calc: () => null }
};
function wizReset(project) {
  for (const k of Object.keys(W)) delete W[k];
  Object.assign(W, { step: 0, url: '', site: null, brand: '', category: '', geo: 'India', competitors: [], keywords: [], mode: 'compare', preset: 'm30', date: iso(new Date()), months: 1, project_id: null, compSug: null, kwSug: null, rerun: false }, PRESETS.m30.calc());
  if (project) {
    Object.assign(W, { url: project.url, brand: project.brand, category: project.category, geo: project.geo || 'India', project_id: project.id, rerun: true,
      competitors: (project.competitors || []).map(c => ({ name: c.name, domain: c.domain || '' })),
      keywords: (project.seeds || []).filter(s => s !== String(project.category || '').toLowerCase()) });
    W.step = 3;   // re-run: everything is known — straight to the timeframe
  }
}
async function wizard(projectId) {
  crumb(`${ico('plus')}<span>${projectId ? 'Re-run audit' : 'New audit'}</span>`, `<a class="btn ghost" href="#/home">Cancel</a>`);
  if (projectId) { const p = await api(`/api/projects/${projectId}`).catch(() => null); wizReset(p && p.project); }
  else if (!W.active || W.project_id) wizReset();
  W.active = true;
  renderWizard();
}
const WSTEPS = [['Website', 'globe'], ['Competitors', 'users'], ['Keywords', 'key'], ['Timeframe', 'cal'], ['Review', 'rocket']];
function renderWizard() {
  const s = W.step;
  view().innerHTML = `<div class="page"><div class="wiz">
    <div class="stepper">${WSTEPS.map(([l, i], k) => `<div class="st ${k < s ? 'done' : ''} ${k === s ? 'on' : ''}" data-step="${k}"><div class="bar"><i></i></div><div class="lb">${k < s ? ico('check') : ico(i)}${l}</div></div>`).join('')}</div>
    ${W.rerun && s >= 3 ? `<div class="note info" style="margin-bottom:14px">Re-running <b>${esc(W.brand)}</b> with the same competitors and keywords — just pick the period. <a href="#" id="wEdit">Change anything</a></div>` : ''}
    <div class="card pad-lg" id="wizBody"></div></div></div>`;
  $$('[data-step]').forEach(e => e.onclick = () => { const k = Number(e.dataset.step); if (k <= W.step || canGo(k)) { W.step = k; renderWizard(); } });
  if ($('#wEdit')) $('#wEdit').onclick = e => { e.preventDefault(); W.step = 0; renderWizard(); };
  [wStep1, wStep2, wStep3, wStep4, wStep5][s]($('#wizBody'));
}
function canGo(k) { if (k >= 1 && !(W.url && W.brand && W.category)) return false; if (k >= 2 && !W.competitors.length) return false; if (k >= 3 && !W.keywords.length) return false; return true; }
function wnav(el, { next = 'Continue', ok = true, onNext } = {}) {
  el.insertAdjacentHTML('beforeend', `<div class="wiz-actions">${W.step ? `<button class="btn ghost" id="wBack">${ico('back')}Back</button>` : '<span></span>'}<button class="btn primary lg" id="wNext" ${ok ? '' : 'disabled'}>${next}${ico('arrow')}</button></div>`);
  if ($('#wBack')) $('#wBack').onclick = () => { W.step--; renderWizard(); };
  $('#wNext').onclick = onNext || (() => { W.step++; renderWizard(); });
}

function wStep1(el) {
  el.innerHTML = `<div class="q">Which website should we audit?</div><div class="qs">Paste the address — we'll read the site and fill in what we can.</div>
    <div class="row" style="flex-wrap:nowrap"><input class="input xl" id="wUrl" placeholder="www.yourbrand.com" value="${esc(W.url)}" autocomplete="off" spellcheck="false"><button class="btn lg soft" id="wCheck">${ico('search')}Check</button></div>
    <div id="wSite">${W.site ? sitePreview(W.site) : ''}</div>
    <div class="grid g3" style="margin-top:18px">
      <label class="field"><span>Brand name</span><input class="input" id="wBrand" value="${esc(W.brand)}" placeholder="e.g. Komaki"></label>
      <label class="field"><span>Category <span class="hint">— what you sell</span></span><input class="input" id="wCat" value="${esc(W.category)}" placeholder="e.g. electric scooters"></label>
      <label class="field"><span>Market</span><select class="select" id="wGeo">${['India', 'United States', 'United Kingdom', 'UAE', 'Singapore', 'Australia', 'Canada', 'Saudi Arabia', 'South Africa', 'Germany'].map(g => `<option ${W.geo === g ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    </div>`;
  const upd = () => { W.brand = $('#wBrand').value.trim(); W.category = $('#wCat').value.trim(); W.geo = $('#wGeo').value; $('#wNext').disabled = !(W.url && W.brand && W.category); };
  const check = async () => {
    const u = $('#wUrl').value.trim(); if (!u) return;
    W.url = u; W.compSug = null; W.kwSug = null;
    $('#wCheck').innerHTML = '<span class="spin"></span>Reading';
    try {
      const r = await api('/api/assist/inspect', { method: 'POST', body: { url: u } });
      W.site = r;
      if (r.ok || r.blocked) { W.url = r.url || u; $('#wUrl').value = W.url; if (!$('#wBrand').value) $('#wBrand').value = r.brand || ''; }
      $('#wSite').innerHTML = sitePreview(r);
    } catch (e) { $('#wSite').innerHTML = `<div class="note" style="margin-top:12px">${esc(e.message)}</div>`; }
    $('#wCheck').innerHTML = `${ico('search')}Check`;
    upd();
    if (!$('#wCat').value) $('#wCat').focus();
  };
  $('#wCheck').onclick = check;
  $('#wUrl').onkeydown = e => { if (e.key === 'Enter') check(); };
  $('#wUrl').onblur = () => { const v = $('#wUrl').value.trim(); if (v && v !== W.url) check(); };
  ['#wBrand', '#wCat'].forEach(s => { $(s).oninput = upd; $(s).onkeydown = e => { if (e.key === 'Enter' && !$('#wNext').disabled) $('#wNext').click(); }; });
  $('#wGeo').onchange = upd;
  wnav(el, { ok: !!(W.url && W.brand && W.category) });
  setTimeout(() => $(W.url ? '#wCat' : '#wUrl').focus(), 50);
}
function sitePreview(r) {
  if (!r.ok && !r.blocked) return `<div class="note" style="margin-top:12px">${esc(r.error || `The site answered HTTP ${r.status}`)} — check the address.</div>`;
  return `<div class="site-preview"><img src="${esc(r.favicon)}" alt="" onerror="this.src='${fav(r.host)}'"><div style="min-width:0"><div class="row"><b>${esc(r.title || r.host)}</b>${r.blocked ? '<span class="pill warn">online · behind a bot firewall — the audit will go slowly and may see less</span>' : `<span class="pill good">${ico('check')}reachable</span>`}</div>
    <div class="muted small" style="margin-top:3px">${esc((r.description || '').slice(0, 220))}</div><div class="tiny muted">${esc(r.url)}</div></div></div>`;
}

function tagInput(id, items, render, placeholder) { return `<div class="taginput" id="${id}">${items.map((t, i) => render(t, i)).join('')}<input placeholder="${esc(placeholder)}"></div>`; }
function wStep2(el) {
  const draw = () => {
    el.innerHTML = `<div class="q">Who are you competing with?</div><div class="qs">Add 6–8 brands that fight you for the same searches. Type a name or domain and press Enter — or let us find them from Google.</div>
      ${tagInput('wComp', W.competitors, (c, i) => `<span class="tag">${c.domain ? `<img src="${fav(c.domain)}" alt="">` : ''}${esc(c.name || c.domain)}${c.domain && c.name ? ` <small>${esc(c.domain)}</small>` : ''}<button data-rm="${i}" title="Remove">×</button></span>`, W.competitors.length ? 'Add another…' : 'e.g. Ola Electric, or olaelectric.com')}
      <div class="between" style="margin-top:8px"><span class="small ${W.competitors.length >= 6 ? 'up' : 'muted'}">${W.competitors.length} added${W.competitors.length < 6 ? ' · 6–8 recommended' : ' ✓'}</span>${W.compSug ? '' : `<button class="btn soft" id="wFind">${ico('sparkle')}Find competitors for me</button>`}</div>
      <div id="wCompSug">${W.compSug ? compSug() : ''}</div>`;
    const inp = $('#wComp input');
    inp.onkeydown = e => {
      if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) {
        e.preventDefault();
        const v = inp.value.trim().replace(/,$/, ''), clean = v.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
        const isDom = /\.[a-z]{2,}$/i.test(clean) && !/\s/.test(clean);
        W.competitors.push(isDom ? { name: clean.split('.')[0].replace(/^\w/, c => c.toUpperCase()), domain: clean } : { name: v, domain: '' });
        draw(); $('#wComp input').focus();
      } else if (e.key === 'Backspace' && !inp.value && W.competitors.length) { W.competitors.pop(); draw(); $('#wComp input').focus(); }
      else if (e.key === 'Enter' && !inp.value && W.competitors.length) $('#wNext').click();
    };
    $('#wComp').onclick = e => { const rm = e.target.closest('[data-rm]'); if (rm) { W.competitors.splice(Number(rm.dataset.rm), 1); draw(); } else inp.focus(); };
    if ($('#wFind')) $('#wFind').onclick = async () => {
      $('#wFind').disabled = true; $('#wFind').innerHTML = '<span class="spin"></span>Checking who ranks on Google… (about a minute)';
      try { W.compSug = (await api('/api/assist/competitors', { method: 'POST', body: { category: W.category, geo: W.geo, url: W.url, brand: W.brand } })).suggestions; }
      catch (e) { toast(e.message); W.compSug = []; }
      if (W.step === 1) draw();
    };
    $$('[data-sug]').forEach(c => c.onclick = () => { const s = W.compSug[Number(c.dataset.sug)]; W.competitors.push({ name: s.name, domain: s.domain }); draw(); });
    if ($('#wAddAll')) $('#wAddAll').onclick = () => { const have = new Set(W.competitors.map(c => c.domain)); for (const s of W.compSug.slice(0, 8)) if (!have.has(s.domain) && W.competitors.length < 8) W.competitors.push({ name: s.name, domain: s.domain }); draw(); };
    wnav(el, { ok: W.competitors.length > 0 });
    setTimeout(() => $('#wComp input').focus(), 30);
  };
  draw();
}
function compSug() {
  const have = new Set(W.competitors.map(c => (c.domain || '').toLowerCase()));
  if (!W.compSug.length) return '<div class="note" style="margin-top:12px">No clear competitors came back for that category — add them by name.</div>';
  return `<div class="suggest"><div class="between" style="margin-bottom:8px"><span class="small"><b>${ico('sparkle')} Brands ranking for "${esc(W.category)}"</b> <span class="muted">— click to add</span></span><button class="btn sm" id="wAddAll">Add top ${Math.min(8, W.compSug.length)}</button></div><div class="chips">${W.compSug.map((s, i) => `<span class="chip ${have.has(s.domain) ? 'added' : ''}" data-sug="${i}"><img src="${s.favicon}" alt="">${esc(s.name)} <span class="muted tiny">${esc(s.domain)}</span></span>`).join('')}</div></div>`;
}

function wStep3(el) {
  const draw = () => {
    el.innerHTML = `<div class="q">What should you be known for?</div><div class="qs">Your keyword narrative — the main searches you want to own. We expand them into the full universe: secondary, long-tail, location, merchant, programmatic and more.</div>
      ${tagInput('wKw', W.keywords, (k, i) => `<span class="tag">${esc(k)}<button data-rm="${i}">×</button></span>`, W.keywords.length ? 'Add another…' : 'e.g. electric scooter price')}
      <div class="small muted" style="margin-top:8px">${W.keywords.length} keyword${W.keywords.length === 1 ? '' : 's'} · 4–8 works best</div>
      <div id="wKwSug">${W.kwSug ? kwSug() : `<div class="suggest"><span class="spin"></span> <span class="small">Looking up what people search for "${esc(W.category)}"…</span></div>`}</div>`;
    const inp = $('#wKw input');
    inp.onkeydown = e => {
      if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) { e.preventDefault(); for (const v of inp.value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean)) if (!W.keywords.includes(v)) W.keywords.push(v); draw(); $('#wKw input').focus(); }
      else if (e.key === 'Backspace' && !inp.value && W.keywords.length) { W.keywords.pop(); draw(); $('#wKw input').focus(); }
      else if (e.key === 'Enter' && !inp.value && W.keywords.length) $('#wNext').click();
    };
    $('#wKw').onclick = e => { const rm = e.target.closest('[data-rm]'); if (rm) { W.keywords.splice(Number(rm.dataset.rm), 1); draw(); } else inp.focus(); };
    $$('[data-kw]').forEach(c => c.onclick = () => { const k = c.dataset.kw; if (!W.keywords.includes(k)) W.keywords.push(k); draw(); });
    wnav(el, { ok: W.keywords.length > 0 });
    setTimeout(() => $('#wKw input').focus(), 30);
  };
  draw();
  if (!W.kwSug) api('/api/assist/keywords', { method: 'POST', body: { category: W.category, geo: W.geo, url: W.url, brand: W.brand } })
    .then(r => { W.kwSug = r.suggestions; if (W.step === 2) draw(); }).catch(() => { W.kwSug = []; if (W.step === 2) draw(); });
}
function kwSug() {
  if (!W.kwSug.length) return '';
  const g = W.kwSug.filter(k => k.source === 'Search Console'), s = W.kwSug.filter(k => k.source !== 'Search Console');
  const chip = k => `<span class="chip ${W.keywords.includes(k.keyword) ? 'added' : ''}" data-kw="${esc(k.keyword)}">${esc(k.keyword)}${k.impressions ? ` <span class="tiny muted">${fmt(k.impressions)} impr.</span>` : ''}</span>`;
  return `<div class="suggest">${g.length ? `<div class="small" style="margin-bottom:8px"><b>Your top Search Console searches</b> <span class="muted">— what you already appear for</span></div><div class="chips" style="margin-bottom:14px">${g.map(chip).join('')}</div>` : ''}
    ${s.length ? `<div class="small" style="margin-bottom:8px"><b>${ico('sparkle')} What people search</b> <span class="muted">— Google's own suggestions · click to add</span></div><div class="chips">${s.map(chip).join('')}</div>` : ''}</div>`;
}

function wStep4(el) {
  const draw = () => {
    el.innerHTML = `<div class="q">Which period should we measure?</div><div class="qs">A comparison shows what moved — rankings, share of voice, traffic and links — and why.</div>
      <div class="grid g2">
        <div class="opt ${W.mode === 'compare' ? 'on' : ''}" data-mode="compare"><div class="t">${ico('chart')}Compare two periods <span class="pill running">recommended</span></div><p>What improved, what declined, who gained share.</p></div>
        <div class="opt ${W.mode === 'single' ? 'on' : ''}" data-mode="single"><div class="t">${ico('cal')}SEO health on one date</div><p>Where the brand stands on a chosen day, studied over the last 1 to 12 months.</p></div>
      </div>
      <div style="margin-top:18px" id="wWhen"></div>`;
    $$('[data-mode]').forEach(o => o.onclick = () => { W.mode = o.dataset.mode; draw(); });
    const w = $('#wWhen');
    if (W.mode === 'compare') {
      w.innerHTML = `<div class="chips">${Object.entries(PRESETS).map(([k, p]) => `<span class="chip ${W.preset === k ? 'on' : ''}" data-pre="${k}">${p.label}</span>`).join('')}</div>
        <div class="grid g2" style="margin-top:14px">
          <div class="card" style="box-shadow:none;background:var(--surface-2)"><div class="small muted" style="margin-bottom:8px"><b>Period A</b> · earlier</div><div class="row" style="flex-wrap:nowrap"><input type="date" class="input" id="aF" value="${W.a.from}"><span class="muted">→</span><input type="date" class="input" id="aT" value="${W.a.to}"></div></div>
          <div class="card" style="box-shadow:none;background:var(--surface-2)"><div class="small muted" style="margin-bottom:8px"><b>Period B</b> · later</div><div class="row" style="flex-wrap:nowrap"><input type="date" class="input" id="bF" value="${W.b.from}"><span class="muted">→</span><input type="date" class="input" id="bT" value="${W.b.to}"></div></div>
        </div><div class="tiny muted" style="margin-top:8px">Period B ends today: the crawl, rankings, PageSpeed and listings are measured live today. Search Console and GA4 finalise about 3 days late, so both periods read them 3 days earlier and stay the same length.</div>`;
      $$('[data-pre]').forEach(c => c.onclick = () => { W.preset = c.dataset.pre; const v = PRESETS[W.preset].calc(); if (v) Object.assign(W, v); draw(); });
      ['aF', 'aT', 'bF', 'bT'].forEach(id => $('#' + id).onchange = () => { W.preset = 'custom'; W.a = { from: $('#aF').value, to: $('#aT').value }; W.b = { from: $('#bF').value, to: $('#bT').value }; $$('[data-pre]').forEach(c => c.classList.toggle('on', c.dataset.pre === 'custom')); });
    } else {
      const pastDate = W.date !== iso(new Date());
      w.innerHTML = `<div class="small muted" style="margin-bottom:8px"><b>Health on which date?</b></div><div class="row"><span class="chip ${W.date === iso(new Date()) ? 'on' : ''}" id="wToday">Today (live)</span><span class="muted small">or</span><input type="date" class="input" style="max-width:220px" id="wDate" value="${W.date}" max="${iso(new Date())}"></div>
        <div class="small muted" style="margin:16px 0 8px"><b>Study which period before it?</b></div><div class="chips">${[1, 3, 6, 9, 12].map(n => `<span class="chip ${W.months === n ? 'on' : ''}" data-months="${n}">Last ${n} month${n > 1 ? 's' : ''}</span>`).join('')}</div>
        <div class="tiny muted" style="margin-top:10px">${pastDate ? 'For a past date, Search Console, GA4, traffic estimates and past Google snapshots read that date. A website cannot be crawled as it was, so crawl and speed findings show the site as it is today.' : 'The crawl, rankings, PageSpeed and listings are measured live today. Search Console and GA4 finalise about 3 days late, so they read up to 3 days ago.'}</div>`;
      $$('[data-months]', w).forEach(c => c.onclick = () => { W.months = Number(c.dataset.months); draw(); });
      $('#wToday').onclick = () => { W.date = iso(new Date()); draw(); };
      $('#wDate').onchange = e => { W.date = e.target.value; draw(); };
    }
    wnav(el, { next: 'Review' });
  };
  draw();
}
function wStep5(el) {
  const per = W.mode === 'compare' ? `${W.a.from} → ${W.a.to} <span class="muted">vs</span> ${W.b.from} → ${W.b.to}` : `SEO health on ${W.date}${W.date === iso(new Date()) ? ' (live)' : ''} · last ${W.months} month${W.months > 1 ? 's' : ''}`;
  const o = (S.state && S.state.options) || {};
  el.innerHTML = `<div class="q">Ready to go</div><div class="qs">SEOAudit++ will crawl, render, rank, audit, prescribe and plan. You can close this page — results appear under <b>Your brands</b>.</div>
    <dl class="review">
      <dt>Website</dt><dd class="row"><img src="${fav(W.url)}" width="18" height="18" style="border-radius:4px" alt=""><b>${esc(W.brand)}</b><span class="muted">${esc(W.url)}</span></dd>
      <dt>Category</dt><dd>${esc(W.category)} · ${esc(W.geo)}</dd>
      <dt>Competitors</dt><dd><div class="chips">${W.competitors.map(c => `<span class="tag">${c.domain ? `<img src="${fav(c.domain)}" alt="">` : ''}${esc(c.name || c.domain)}</span>`).join('')}</div></dd>
      <dt>Narrative</dt><dd><div class="chips">${W.keywords.map(k => `<span class="tag">${esc(k)}</span>`).join('')}</div></dd>
      <dt>Period</dt><dd>${per}</dd>
      <dt>What runs</dt><dd class="small muted">Crawl up to ${o.max_pages || 300} pages · ${o.render_pages || 10} rendered in Chrome · ${o.tracked_cap || 120} keywords ranked for ${W.competitors.length + 1} domains · 7 audits with fixes · strategy, target and work plan · usually 12–20 minutes</dd>
    </dl>`;
  wnav(el, { next: 'Deploy audit', onNext: deploy });
}
async function deploy() {
  const b = $('#wNext'); b.disabled = true; b.innerHTML = '<span class="spin"></span>Starting…';
  try {
    const body = { project_id: W.project_id || undefined, brand: W.brand, category: W.category, url: W.url, geo: W.geo, narrative: W.keywords.join(', '), competitors: W.competitors, mode: W.mode, date: W.date, months: W.months, a: W.a, b: W.b };
    const r = await api('/api/deploy', { method: 'POST', body });
    W.active = false;
    toast('Audit started');
    location.hash = `#/run/${r.run_id}/overview`;
  } catch (e) { toast(e.message, 6000); b.disabled = false; b.innerHTML = `Deploy audit${ico('arrow')}`; }
}

/* ================================ run page ================================ */
async function runPage(id, tab) {
  S.runId = id;
  try { S.run = await api(`/api/runs/${id}`); } catch (e) { shell('run'); view().innerHTML = `<div class="page"><div class="card empty">${esc(e.message)}</div></div>`; return; }
  shell('run');
  const r = S.run.run, d = S.run.dashboard;
  const runs = ((S.overview.brands.find(b => (b.project_ids || [b.id]).includes(r.project_id)) || {}).history || []);
  crumb(`<img src="${fav(r.brief.domain || r.brief.url)}" alt=""><a href="#/home" class="muted" style="text-decoration:none">Brands</a><span class="sl">/</span><span>${esc(r.brief.brand)}</span>`,
    `${S.run.running ? `<button class="btn danger" id="tStop">${ico('stop')}Stop</button>` : ''}${!S.run.running && ['stopped', 'error', 'interrupted'].includes(r.status) ? `<button class="btn soft" id="tResume">${ico('play')}Resume</button>` : ''}
     <a class="btn" href="#/new/${r.project_id}">${ico('refresh')}Re-run</a>${d && !S.run.running ? `<a class="btn primary" href="#/run/${id}/reports">${ico('download')}Report</a>` : ''}`);
  if ($('#tStop')) $('#tStop').onclick = async () => { await api(`/api/runs/${id}/stop`, { method: 'POST' }); toast('Stopping after the current step — everything measured so far is kept.'); };
  if ($('#tResume')) $('#tResume').onclick = async () => { await api(`/api/runs/${id}/resume`, { method: 'POST', body: {} }); route(); };
  if (S.run.running || !d) return progressView();
  const per = d.periods;
  view().innerHTML = `<div class="page">
    <div class="res-head"><div class="bt"><img class="fav" src="${fav(d.domain)}" alt=""><div style="min-width:0"><h1>${esc(d.brand)}</h1>
      <div class="meta"><span>${esc(d.domain)}</span><span>·</span><span>${esc(d.category || '')}</span>${per.map(p => `<span class="pill">${ico('cal')}${per.length === 2 ? p.key + ' · ' : ''}${esc(p.label)}${p.live ? ` · live${p.endedDaysAgo > 0 ? ` (ended ${p.endedDaysAgo} d ago)` : ' today'}` : ''}</span>`).join('')}</div></div></div>
      <div class="muted small" style="text-align:right">${d.measurement ? `<b>Audit of ${esc(d.measurement.audit_date)}</b> · ` : ''}Run #${id} · ${ago(r.finished_at)}<br>${fmt(d.stats.crawled)} URLs · ${fmt(d.keywords.total)} keywords · ${esc(d.stack.summary || 'stack unknown')}</div></div>
    <nav class="subnav">${[['overview', 'Overview', 'home'], ['audits', 'Audits & fixes', 'wrench'], ['keywords', 'Keywords & SOV', 'key'], ['portfolio', 'Keyword portfolio', 'layers'], ['strategy', 'Strategy & targets', 'target'], ['plan', 'Work plan', 'list'], ['monitor', 'Monitor & tasks', 'bolt'], ['aivis', 'AI search', 'sparkle'], ['content', 'Content studio', 'news'], ['crawl', 'Logs & links', 'search'], ['local', 'Local & field data', 'globe'], ['data', 'Data provenance', 'layers'], ['reports', 'Reports', 'file']].map(([k, l, i]) => `<a href="#/run/${id}/${k}" class="${tab === k ? 'on' : ''}">${ico(i)}${l}</a>`).join('')}</nav>
    <div id="runBody"></div><div id="runExtra" style="margin-top:18px"></div></div>`;
  if (tab === 'reports' && window.MODVIEWS && window.MODVIEWS.schedules) window.MODVIEWS.schedules($('#runExtra'));
  ({ overview, audits: auditsView, keywords: keywordsView, portfolio: portfolioView, strategy: strategyView, plan: planView, reports: reportsView, ...(window.MODVIEWS || {}) }[tab] || overview)($('#runBody'), d);
}

function progressView() {
  const r = S.run.run;
  const done = stagesDone(S.run);
  const ms = Object.fromEntries((S.run.stages || []).map(s => [s.stage, s.ms]));
  const now = stagesNow(S.run, done);
  const pct = Math.round(100 * done.size / STAGES.length);
  const started = r.started_at ? new Date(r.started_at) : null;
  const status = S.run.running ? 'running' : r.status;
  view().innerHTML = `<div class="page"><div class="grid g-hero">
    <div class="card pad-lg">
      <div class="prog-hero"><div id="pRing">${ring(pct, { size: 140, label: 'progress', sub: 'complete', color: '#0071e3', text: pct + '%' })}</div>
        <div style="flex:1;min-width:220px"><span class="pill ${status}">${S.run.running ? '<span class="dot live"></span>' : ''}${esc(status)}</span>
          <h2 style="margin-top:8px">${S.run.running ? `Auditing ${esc(r.brief.brand)}` : status === 'done' ? 'Finishing up…' : `Audit ${esc(status)}`}</h2>
          <div class="muted" style="margin-top:4px" id="pNow">${S.run.running ? (now.length ? esc(nowText(now)) : 'Wrapping up') : esc(r.error || '')}</div>
          <div class="muted small" style="margin-top:8px" id="elapsed"></div></div></div>
      <div class="live-line" style="margin-top:18px" id="liveLine">${S.run.running ? '<span class="spin"></span>' : ico('check')}<span>${esc(((S.run.log || []).slice(-1)[0] || {}).msg || (S.run.running ? 'Starting…' : r.error || 'Waiting'))}</span></div>
      <details style="margin-top:14px"><summary class="small muted" style="cursor:pointer">Show technical log</summary><pre class="log" id="log" style="margin-top:10px">${esc((S.run.log || []).map(l => `${new Date(l.t).toLocaleTimeString()}  ${l.msg}`).join('\n'))}</pre></details>
      ${!S.run.running && status !== 'done' ? `<div class="row" style="margin-top:16px"><button class="btn primary" id="pResume">${ico('play')}Resume from where it stopped</button><span class="muted small">Nothing measured is lost.</span></div>` : ''}
    </div>
    <div class="card"><div class="card-h"><h3>What's happening</h3><span class="sub">You can leave — the audit keeps running.</span></div>
      <div id="pTl">${tlHtml()}</div>
    </div></div></div>`;
  function tlHtml() { return STAGES.map(([k, t, dsc, i], n) => `<div class="tl-item ${done.has(k) ? 'done' : ''} ${now.includes(n) && S.run.running ? 'now' : ''}"><div class="tl-ic">${done.has(k) ? ico('check') : ico(i)}</div><div><div class="tt">${t}</div><div class="td">${now.includes(n) && S.run.running ? 'In progress — ' : ''}${dsc}</div></div><div class="tiny muted">${ms[k] != null ? Math.max(1, Math.round(ms[k] / 1000)) + 's' : ''}</div></div>`).join(''); }
  if ($('#pResume')) $('#pResume').onclick = async () => { await api(`/api/runs/${S.runId}/resume`, { method: 'POST', body: {} }); route(); };
  const tickEl = () => { const e = $('#elapsed'); if (e && started && S.run.running) { const s = Math.round((Date.now() - started) / 1000); e.textContent = `Running for ${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s · usually 12–20 minutes`; } };
  tickEl(); clearInterval(S.tick); S.tick = setInterval(tickEl, 1000);
  if (S.run.running && !S.es) {
    const runId = S.runId;
    S.es = new EventSource(`/api/runs/${runId}/log`);
    S.es.onmessage = async ev => {
      const l = JSON.parse(ev.data);
      // The log already on screen came with the page; replayed history is never acted on.
      if (l.replay || l.live) return;
      if (l.end) { S.es.close(); S.es = null; return finish(runId); }
      const lg = $('#log'); if (lg) { lg.textContent += `\n${new Date(l.t).toLocaleTimeString()}  ${l.msg}`; lg.scrollTop = lg.scrollHeight; }
      const ll = $('#liveLine span:last-child'); if (ll && l.msg) ll.textContent = l.msg;
      if (l.stage && S.runId === runId) refreshProgress(runId);   // a stage started or finished
      if (l.final) { if (S.es) S.es.close(); S.es = null; finish(runId, l.error); }
    };
  }
}

// In-place progress update: ring, current step and timeline only — no full
// redraw (that, repeated per stage, made the screen flash).
async function refreshProgress(runId) {
  if (!location.hash.startsWith(`#/run/${runId}`)) return;
  S.run = await api(`/api/runs/${runId}`);
  const done = stagesDone(S.run);
  const pct = Math.round(100 * done.size / STAGES.length);
  const now = stagesNow(S.run, done);
  if ($('#pRing')) $('#pRing').innerHTML = ring(pct, { size: 140, label: 'progress', sub: 'complete', color: '#0071e3', text: pct + '%' });
  if ($('#pNow') && now.length) $('#pNow').textContent = nowText(now);
  const ms = Object.fromEntries((S.run.stages || []).map(x => [x.stage, x.ms]));
  $$('#pTl .tl-item').forEach((el, n) => { const k = STAGES[n][0]; el.classList.toggle('done', done.has(k)); el.classList.toggle('now', now.includes(n));
    const ic = el.querySelector('.tl-ic'); if (ic) ic.innerHTML = done.has(k) ? ico('check') : ico(STAGES[n][3]);
    const td = el.querySelector('.td'); if (td) td.textContent = (now.includes(n) ? 'In progress — ' : '') + STAGES[n][2]; const t = el.querySelector('.tiny.muted'); if (t && ms[k] != null) t.textContent = Math.max(1, Math.round(ms[k] / 1000)) + 's'; });
}
// One switch to the results: wait until the server says the run is over and
// the dashboard exists, then render once.
async function finish(runId, error) {
  if (S.finishing === runId) return;
  S.finishing = runId;
  try {
    for (let i = 0; i < 20; i++) {
      const r = await api(`/api/runs/${runId}`);
      if (!r.running && (r.dashboard || r.run.status !== 'done')) break;
      await new Promise(res => setTimeout(res, 1000));
    }
    if (!location.hash.startsWith(`#/run/${runId}`)) return;
    toast(error ? 'The audit stopped — you can resume it.' : `${S.run.run.brief.brand}: results are ready`);
    await route();
  } finally { S.finishing = null; }
}

/* ================================ reports library ================================ */
// Mirrors the folders on disk: <reports folder>/<Brand>/V<n>_<date>/<files>.
async function reportsLibrary() {
  crumb(`${ico('file')}<span>Reports</span>`, `<button class="btn" id="openRoot">${ico('ext')}Open reports folder</button>`);
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:240px"></div></div>';
  const R = await api('/api/reports');
  const FMT = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel' };
  const reveal = async folder => { const r = await api('/api/reports/reveal', { method: 'POST', body: { folder } }); toast(`Opened ${r.folder.replace(R.root, 'SEOAudit++ Reports')}`); };
  view().innerHTML = `<div class="page stack">
    <div class="note info"><b>Where your reports are saved:</b> <code>${esc(R.root)}</code> — one folder per brand, one folder per run named <b>Version_Date</b>. Change the location in <a href="#/settings">Settings</a>.</div>
    ${R.brands.length ? R.brands.map(b => `<div class="card">
      <div class="card-h"><h3 class="row" style="gap:10px">${b.domain ? `<img src="${fav(b.domain)}" alt="" style="width:20px;height:20px;border-radius:5px">` : ''}📁 ${esc(b.brand)}</h3><button class="btn sm ghost" data-reveal="${esc(b.folder)}">${ico('ext')}Show in Finder</button></div>
      <div class="scroll"><table class="t"><thead><tr><th>Version folder</th><th>Run</th><th>Period</th><th>Files</th><th></th></tr></thead><tbody>
      ${b.versions.map(v => `<tr><td><b>📂 ${esc(v.label)}</b></td><td class="small"><a href="#/run/${v.run_id}/overview">Run #${v.run_id}</a> <span class="tiny muted">${esc(v.status)}</span></td><td class="small muted">${esc(v.period)}</td>
        <td>${v.files.length ? `<div class="chips">${v.files.map(f => `<a class="chip" href="/api/exports/file/${f.id}" title="${esc(f.file)} · ${Math.round(f.bytes / 1024)} KB · ${esc(f.at)}">${ico('download')}${FMT[f.format] || f.format}</a>`).join('')}</div>` : `<span class="tiny muted">no reports yet</span>${v.status === 'done' ? ` · <a class="small" href="#/run/${v.run_id}/reports">create</a>` : ''}`}</td>
        <td>${v.files.length ? `<button class="btn sm ghost" data-reveal="${esc(v.folder)}">${ico('ext')}Open</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div></div>`).join('') : '<div class="card empty"><div class="big">📁</div>No runs yet.</div>'}
  </div>`;
  $('#openRoot').onclick = () => reveal(R.root);
  $$('[data-reveal]').forEach(b => b.onclick = () => reveal(b.dataset.reveal));
}

/* ================================ keyword portfolio ================================ */
const PF_TABS = [['ranked', 'Keywords ranked'], ['opportunities', 'Opportunities'], ['problems', 'Problem keywords'], ['competitors', 'Competitor-strong'], ['narratives', 'Narrative insights'], ['local', 'Local SEO']];
function posBadge(p, live) {
  if (p == null) return live && live.products ? `<span class="pb car" title="In the product carousel only">🛒 ${esc(live.products)}</span>` : live && live.local ? '<span class="pb car">📍 pack</span>' : '<span class="muted">—</span>';
  const c = p <= 3 ? 'g' : p <= 10 ? 'b' : p <= 20 ? 'o' : 'r';
  return `<span class="pb ${c}">${Math.round(p * 10) / 10}</span>`;
}
function spark2(series) {
  if (!series || series.length < 2) return '';
  const W = 220, H = 46, v = series.map(x => x[1]), mx = Math.max(...v, 10), mn = Math.min(...v, 1);
  const X = i => 4 + (W - 8) * i / (series.length - 1), Y = p => 4 + (H - 8) * (p - mn) / ((mx - mn) || 1);
  const pts = series.map((x, i) => `${X(i)},${Y(x[1])}`).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="spark"><line x1="4" x2="${W - 4}" y1="${Y(10)}" y2="${Y(10)}" stroke="#d2d2d7" stroke-dasharray="3 3"/><polyline points="${pts}" fill="none" stroke="#0071e3" stroke-width="2" stroke-linejoin="round"/><title>daily average position (lower = better); dashed line = position 10</title></svg>`;
}
async function portfolioView(el, d) {
  el.innerHTML = '<div class="skeleton" style="height:240px"></div>';
  const st = await api(`/api/runs/${S.runId}/stage/portfolio`);
  const P = st.output || st;
  if (!P || !P.ranked) { el.innerHTML = `<div class="card empty"><div class="big">🧭</div>The keyword portfolio has not been built for this run yet.${S.run.running ? '' : ` <a href="#" id="pfBuild">Build it now</a> (about 2–3 minutes).`}</div>`; const b = $('#pfBuild'); if (b) b.onclick = async e => { e.preventDefault(); await api(`/api/runs/${S.runId}/resume`, { method: 'POST', body: { from: 'portfolio' } }); route(); }; return; }
  S.pf = S.pf || { tab: 'ranked', narr: '', q: '', brand: 'all', more: 0 };
  const lv = P.live || {}, ag = lv.agreement;
  const kpis = [
    ['Keywords ranked', fmt(P.ranked.total), `${fmt(P.ranked.distribution.top3)} top 3 · ${fmt(P.ranked.distribution.top10)} in 4–10`, 'k1'],
    ['Quick wins', fmt(P.opportunities.quick_wins), `+${fmt(P.opportunities.quick_gain)} clicks/mo · +${P.opportunities.quick_sov} SOV pts`, 'k2'],
    ['Problem keywords', fmt(P.problems.total), `+${fmt(P.problems.gain_clicks)} clicks/mo if stabilised`, 'k3'],
    ['Competitor-strong', fmt(P.competitors.total), `${P.competitors.by.length} competitors lead where you are off page 1`, 'k4']
  ];
  const pb = trafficBasis(d);
  el.innerHTML = `<div class="stack">
    ${pb.kind === 'measured' ? '' : `<div class="note"><b>Search Console is not connected.</b> Traffic and +clicks here are ${pb.kind === 'estimate' ? 'modelled from search volume × ranking position and scaled to a third-party estimate' : 'modelled from search volume × ranking position, with nothing real to scale them to, so read them as relative size, not clicks'}. Positions are live Google results.</div>`}
    <div class="grid g4">${kpis.map(([l, v, sub, k]) => `<div class="kpi ${k}"><span>${l}</span><b>${v}</b><small>${sub}</small></div>`).join('')}</div>
    <div class="note info small"><b>Live Google check:</b> ${fmt(lv.checked)} of ${fmt(lv.requested)} keywords${lv.reused ? ` (${fmt(lv.reused)} reused from checks in the last 12 h, ${fmt(lv.checked - lv.reused)} fetched now)` : ''}, ${lv.seconds ? Math.round(lv.seconds) + ' s' : ''}, ${esc(lv.device || 'mobile')} · <code>${esc(lv.source || '')}</code>${ag ? ` · Selenium (real Chrome) agreed with the API on ${ag.agree}/${ag.checked} keywords (${ag.rate}%)` : ''}${lv.apify ? ` · <b>cross-check:</b> ${esc(lv.apify.source)} agreed on ${lv.apify.agree}/${lv.apify.checked} keywords (${lv.apify.rate}%, within 2 positions)` : ''}${(lv.notes || []).length ? ` · ${esc(lv.notes.join(' '))}` : ''}</div>
    <div class="seg" id="pfSeg">${PF_TABS.map(([k, l]) => `<button data-pf="${k}" class="${S.pf.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div id="pfBody"></div></div>`;
  $$('[data-pf]', el).forEach(b => b.onclick = () => { S.pf.tab = b.dataset.pf; S.pf.more = 0; portfolioView(el, d); });
  const body = $('#pfBody');
  const T = { ranked: pfRanked, opportunities: pfOpp, problems: pfProblems, competitors: pfComp, narratives: pfNarr, local: pfLocal }[S.pf.tab];
  T(body, P, d, () => portfolioView(el, d));
}
function pfRanked(el, P, d, redo) {
  const R = P.ranked, dist = R.distribution;
  const rows = R.rows.filter(r => (!S.pf.narr || r.narrative === S.pf.narr) && (!S.pf.q || r.keyword.includes(S.pf.q)) && (S.pf.brand === 'all' || (S.pf.brand === 'non' ? !r.branded : r.branded)));
  const shown = rows.slice(0, 200 + S.pf.more);
  const Mk = P.market, Rc = R.reconciliation;
  el.innerHTML = `<div class="stack">
    ${Mk ? `<div class="card"><div class="card-h"><h3>The market on today's Google pages</h3><span class="sub">${fmt(Mk.keywords)} relevant keywords · ${fmt(Mk.demand)} searches/mo</span></div>
      <div class="grid g4">
        <div class="metric"><b class="up">${fmt(Mk.brand)}</b><span>you rank for (${fmt(Mk.brand_demand)} searches/mo)</span></div>
        <div class="metric"><b class="down">${fmt(Mk.competitors_only)}</b><span>only competitors rank for (${fmt(Mk.competitors_only_demand)}/mo)</span></div>
        <div class="metric"><b>${fmt(Mk.neither)}</b><span>none of the set ranks for (${fmt(Mk.neither_demand)}/mo)</span></div>
        <div class="metric"><b class="muted">${fmt(Mk.unchecked)}</b><span>not checked live this run (${fmt(Mk.unchecked_demand)}/mo)</span></div>
      </div></div>` : ''}
    ${Rc ? `<div class="card"><div class="card-h"><h3>How far these rankings are confirmed</h3><span class="sub">${esc(Rc.method)}</span></div>
      <div class="grid g4">
        <div class="metric"><b>${Rc.database_total == null ? fmt(Rc.database_fetched) : fmt(Rc.database_total)}</b><span>keywords in the ranking database${Rc.database_total != null && Rc.database_fetched < Rc.database_total ? ` (top ${fmt(Rc.database_fetched)} read)` : ''}</span></div>
        <div class="metric"><b>${fmt(Rc.checked_live)}</b><span>of its ${fmt(Rc.database_top20)} top-20 checked on Google today</span></div>
        <div class="metric"><b class="up">${fmt(Rc.confirmed_live)}</b><span>confirmed on today's page</span></div>
        <div class="metric"><b class="down">${fmt(Rc.not_found_live)}</b><span>database says ranked, today's page does not</span></div>
      </div>
      ${Rc.not_checked ? `<div class="tiny muted" style="margin-top:8px">${fmt(Rc.not_checked)} lower-demand keywords were beyond the live check limit of ${fmt(Rc.live_cap)}, and are not counted as ranking.</div>` : ''}
      ${Rc.not_found_examples.length ? `<details style="margin-top:8px"><summary class="small muted">Biggest keywords the database lists but today's page does not show</summary><div class="small" style="margin-top:6px">${Rc.not_found_examples.map(x => `${esc(x.keyword)} <span class="muted">(database #${x.database_position}, ${fmt(x.volume)}/mo)</span>`).join(' · ')}</div></details>` : ''}</div>` : ''}
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Where you rank</h3><span class="sub">${fmt(R.total)} keywords · live Google now, else this period's Search Console average</span></div>
        ${bars(['Top 3', '4–10', '11–20', '21–30', 'Carousel / pack only', ...(dist.not_in_top20 ? ['Search Console only'] : [])], [{ name: 'keywords', values: [dist.top3, dist.top10, dist.top20, dist.beyond, dist.carousel_only, ...(dist.not_in_top20 ? [dist.not_in_top20] : [])] }], { h: 200 })}</div>
      <div class="card"><div class="card-h"><h3>Traffic by narrative</h3><span class="sub">share of your search traffic</span></div>
        ${donut(R.narratives.slice(0, 8).map(n => n.narrative), R.narratives.slice(0, 8).map(n => n.traffic_share), { size: 150 })}</div>
    </div>
    <div class="card"><div class="card-h"><h3>Narratives you rank in</h3><span class="sub">click a row to filter the keywords below</span></div><div class="scroll"><table class="t"><thead><tr><th>Narrative</th><th class="num">Keywords</th><th class="num">Searches/mo</th><th class="num" title="share of on-topic, non-competitor search demand you rank for">Volume share</th><th class="num">Traffic/mo</th><th>Traffic share</th><th class="num">Top 3</th><th class="num">4–10</th><th class="num">11–20</th><th class="num">🛒 Carousel</th></tr></thead><tbody>
      ${R.narratives.map(n => `<tr class="click ${S.pf.narr === n.narrative ? 'sel' : ''}" data-narr="${esc(n.narrative)}"><td><b>${esc(n.narrative)}</b></td><td class="num">${fmt(n.keywords)}</td><td class="num">${fmt(n.volume)}</td><td class="num">${n.volume_share ? n.volume_share + '%' : '—'}</td><td class="num"><b>${fmt(n.traffic)}</b></td><td><div class="minibar"><i style="width:${Math.min(100, n.traffic_share)}%"></i><span>${n.traffic_share}%</span></div></td><td class="num">${fmt(n.top3)}</td><td class="num">${fmt(n.top10)}</td><td class="num">${fmt(n.top20)}</td><td class="num">${fmt(n.carousel)}</td></tr>`).join('')}
    </tbody></table></div></div>
    <div class="card"><div class="card-h"><h3>Every keyword you rank for</h3><span class="row"><input class="input" id="pfq" style="width:220px" placeholder="Search keywords… (Enter)" value="${esc(S.pf.q)}"><div class="seg">${[['all', 'All'], ['non', 'Non-brand'], ['brand', 'Brand']].map(([k, l]) => `<button data-br="${k}" class="${S.pf.brand === k ? 'on' : ''}">${l}</button>`).join('')}</div>${S.pf.narr ? `<button class="btn sm soft" id="pfClr">${esc(S.pf.narr)} ✕</button>` : ''}</span></div>
      <div class="tiny muted" style="margin-bottom:6px">${fmt(rows.length)} keywords · showing ${shown.length} · traffic = Search Console clicks/month where measured, else searches × CTR at your position (calibrated ×${P.calib})</div>
      <div class="scroll" style="max-height:640px"><table class="t"><thead><tr><th>Keyword</th><th>Narrative</th><th class="num">Searches/mo</th><th class="num" title="Live Google organic position now">Google now</th><th class="num" title="Position on screen incl. carousels and packs">On screen</th><th class="num" title="Search Console average position A → B">Search Console</th><th class="num">Traffic/mo</th><th class="num">Share</th><th>Ranking URL</th></tr></thead><tbody>
      ${shown.map(r => `<tr><td><b>${esc(r.keyword)}</b>${r.variants.length ? `<div class="tiny muted" title="${esc(r.variants.join(', '))}">+${r.variants.length} close variants</div>` : ''}${r.branded ? ' <span class="pill">brand</span>' : ''}</td><td class="tiny">${esc(r.narrative)}</td><td class="num">${fmt(r.volume)}</td>
        <td class="num">${r.live ? posBadge(r.live.position, r.live) : '<span class="tiny muted">not checked</span>'}${r.live && r.live.local ? ' <span title="in the local pack">📍</span>' : ''}</td><td class="num">${r.live && r.live.absolute ? r.live.absolute : '—'}</td>
        <td class="num">${r.gsc ? `${r.gsc.a_position != null ? r.gsc.a_position + ' → ' : ''}${r.gsc.position}` : '—'}</td><td class="num"><b>${fmt(r.traffic)}</b><div class="tiny muted">${r.traffic_source === 'Search Console' ? 'measured' : 'estimate'}</div></td><td class="num">${r.traffic_share}%</td>
        <td class="tiny">${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https?:\/\/[^/]+/, '') || '/')}</a>` : '—'}${r.live && r.live.title ? `<div class="muted" title="${esc(r.live.snippet || '')}">${esc(r.live.title.slice(0, 70))}</div>` : ''}</td></tr>`).join('')}
      </tbody></table></div>${rows.length > shown.length ? `<div style="text-align:center;margin-top:10px"><button class="btn sm" id="pfMore">Show 300 more</button></div>` : ''}</div></div>`;
  $$('[data-narr]', el).forEach(t => t.onclick = () => { S.pf.narr = S.pf.narr === t.dataset.narr ? '' : t.dataset.narr; S.pf.more = 0; redo(); });
  $$('[data-br]', el).forEach(b => b.onclick = () => { S.pf.brand = b.dataset.br; redo(); });
  $('#pfq').onkeydown = e => { if (e.key === 'Enter') { S.pf.q = e.target.value.trim().toLowerCase(); redo(); } };
  if ($('#pfClr')) $('#pfClr').onclick = () => { S.pf.narr = ''; redo(); };
  if ($('#pfMore')) $('#pfMore').onclick = () => { S.pf.more += 300; redo(); };
}
function pfOpp(el, P) {
  const O = P.opportunities, TY = { 'striking distance': ['b', 'Striking distance'], 'carousel only': ['o', 'Carousel only'], 'competitor gap': ['r', 'Competitor gap'] };
  el.innerHTML = `<div class="stack">
    <div class="grid g3">
      <div class="metric"><b>${fmt(O.quick_wins)}</b><span>quick wins (≤ 4 months)</span></div>
      <div class="metric"><b>+${fmt(O.quick_gain)}</b><span>clicks / month from quick wins</span></div>
      <div class="metric"><b>+${O.quick_sov} pts</b><span>share of voice from quick wins</span></div></div>
    <div class="note small"><b>How these are found:</b> <b>striking distance</b> = you rank 4–20 now; <b>carousel only</b> = you appear in Google's product carousel but have no organic listing; <b>competitor gap</b> = a competitor is in the top 10 and you are not in the top 30 (DataForSEO). Gain = searches × (CTR at target − CTR now) × your measured click ratio (×${P.calib}). SOV pts are points of narrative share of voice.</div>
    <div class="card"><div class="scroll" style="max-height:760px"><table class="t"><thead><tr><th>Keyword</th><th>Type</th><th class="num">Searches/mo</th><th class="num">KD</th><th class="num">Now → target</th><th class="num">Months</th><th class="num">+Clicks/mo</th><th class="num">+SOV pts</th><th>How to optimise it quickly</th></tr></thead><tbody>
    ${O.rows.map(o => `<tr><td><b>${esc(o.keyword)}</b><div class="tiny muted">${esc(o.narrative)}${o.url ? ` · <a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.url.replace(/^https?:\/\/[^/]+/, '') || '/')}</a>` : ''}</div>${o.competitors ? `<div class="tiny muted">${o.competitors.map(c => `${esc(c.domain.split('.')[0])} #${c.position}`).join(' · ')}</div>` : ''}</td>
      <td><span class="pb ${(TY[o.type] || ['b'])[0]}">${(TY[o.type] || [0, o.type])[1]}</span>${o.quick_win ? ' <span class="pill done">quick win</span>' : ''}</td><td class="num">${fmt(o.volume)}</td><td class="num">${o.kd ?? '—'}</td><td class="num">${o.current ?? '—'} → <b>${o.target}</b></td><td class="num">${o.months}</td><td class="num"><b class="up">+${fmt(o.gain_clicks)}</b></td><td class="num">+${o.sov_pts}</td>
      <td class="small"><details><summary>${esc(o.how[0] || '')}</summary><ol style="margin:6px 0 0;padding-left:18px">${o.how.slice(1).map(h => `<li>${esc(h)}</li>`).join('')}</ol></details></td></tr>`).join('')}
    </tbody></table></div></div></div>`;
}
function pfProblems(el, P) {
  const Q = P.problems;
  el.innerHTML = `<div class="stack">
    <div class="grid g3">
      <div class="metric"><b>${fmt(Q.total)}</b><span>keywords with erratic rankings</span></div>
      <div class="metric"><b>+${fmt(Q.gain_clicks)}</b><span>clicks / month if the top ${Q.rows.length} hold their best quartile</span></div>
      <div class="metric"><b>+${Q.sov_pts} pts</b><span>share of voice from stabilising them</span></div></div>
    <div class="card"><div class="card-h"><h3>Root causes found</h3><span class="sub">across the top ${Q.rows.length} problem keywords</span></div><div class="chips">${Q.causes.map(([c, n]) => `<span class="chip">${esc(c)} <b>${n}</b></span>`).join('')}</div>
      <div class="tiny muted" style="margin-top:8px">Erratic = daily position (Search Console) spread ≥ 5 places, frequent jumps between top-3 / page-1 / page-2, shown on &lt; 60% of days, or a ≥ 5-place shift between periods. Causes are evidenced from Search Console query→page data, live Google, the crawl findings and confirmed Google updates.</div></div>
    ${Q.rows.map(p => `<div class="card pcard"><div class="between"><div><h3>${esc(p.keyword)}</h3><div class="tiny muted">${esc(p.narrative)} · ${fmt(p.volume)} searches/mo · ${fmt(p.impressions)} impressions · seen ${p.days_seen}/${p.days} days</div></div>
        <div class="row" style="gap:16px"><div class="tiny" style="text-align:right">median <b>${p.median}</b> · best ${p.best} · worst ${p.worst}${p.a_median != null ? `<br>period A ${p.a_median} → B ${p.median}` : ''}${p.live !== undefined ? `<br>live now: <b>${p.live ?? 'not in top 20'}</b>` : ''}</div>${spark2(p.series)}</div></div>
      <div class="grid g2" style="margin-top:12px"><div><h4>Why it is erratic</h4>${p.diagnosis ? `<p class="small" style="margin:4px 0 8px">${esc(p.diagnosis)}</p>` : ''}<ul class="small ev-list">${p.causes.map(c => `<li><b>${esc(c.code)}</b> — ${esc(c.evidence)}</li>`).join('')}</ul></div>
        <div><h4>Fix</h4><ol class="small" style="padding-left:18px;margin:4px 0">${(p.solution && p.solution.length ? p.solution : p.causes.map(c => c.fix)).map(x => `<li>${esc(x)}</li>`).join('')}</ol>
          <div class="row" style="margin-top:8px"><span class="pill done">+${fmt(p.gain_clicks)} clicks/mo</span><span class="pill">+${p.sov_pts} SOV pts</span>${p.url ? `<a class="tiny" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url.replace(/^https?:\/\/[^/]+/, '') || '/')}</a>` : ''}</div></div></div></div>`).join('') || '<div class="card empty">No erratic keywords found (or Search Console is not connected).</div>'}
  </div>`;
}
function pfComp(el, P, d) {
  const Cm = P.competitors, comps = Cm.by.map(c => c.domain), ba = Cm.brand_authority || {};
  el.innerHTML = `<div class="stack">
    <div class="note small">Non-branded keywords where a competitor is in Google's top 3 and you are not on page 1. Positions: live Google where checked, else the live city sample, else DataForSEO. Traffic = searches × CTR at their position × your measured click ratio (×${P.calib}). Your authority: rank ${ba.rank ?? '—'} · ${fmt(ba.refdomains)} referring domains.</div>
    <div class="grid g3">${Cm.by.map(c => `<div class="card"><div class="bhead"><img src="${fav(c.domain)}" alt=""><div><h3>${esc(c.domain)}</h3><div class="tiny muted">authority rank ${c.authority ? c.authority.rank ?? '—' : '—'} · ${c.authority ? fmt(c.authority.refdomains) : '—'} ref. domains</div></div></div>
      <div class="metrics"><div class="metric"><b>${c.keywords}</b><span>keywords it leads</span></div><div class="metric"><b>${fmt(c.est_clicks)}</b><span>clicks/mo est.</span></div><div class="metric"><b>${c.sov_pts}</b><span>SOV pts</span></div></div>
      <div class="tiny"><b>Strong in:</b> ${c.narratives.map(n => `${esc(n.narrative)} (${fmt(n.demand)})`).join(' · ')}</div>
      ${c.why_strong ? `<p class="small" style="margin:8px 0 4px"><b>Why:</b> ${esc(c.why_strong)}</p>` : ''}${c.counter ? `<p class="small" style="margin:0"><b>Counter:</b> ${esc(c.counter)}</p>` : ''}
      <ul class="tiny" style="margin:8px 0 0;padding-left:16px">${c.top.slice(0, 5).map(t => `<li>${esc(t.keyword)} — #${t.position} · ${fmt(t.volume)}/mo</li>`).join('')}</ul></div>`).join('')}</div>
    ${(Cm.keywords || []).length ? `<div class="card"><div class="card-h"><h3>What each competitor ranks for</h3><span class="row"><select class="select" id="ckSel" style="width:auto">${Cm.keywords.map(c => `<option value="${esc(c.domain)}">${esc(c.domain)}</option>`).join('')}</select></span></div><div id="ckBody"></div></div>` : ''}
    <div class="card"><div class="card-h"><h3>Keyword × competitor map</h3><span class="sub">${fmt(Cm.total)} keywords · top 120 by searches</span></div><div class="scroll" style="max-height:640px"><table class="t heat"><thead><tr><th>Keyword</th><th class="num">Searches/mo</th><th class="num">KD</th><th class="num">You</th>${comps.map(c => `<th class="num">${esc(c.split('.')[0])}</th>`).join('')}<th class="num">+Clicks if you reach #7</th></tr></thead><tbody>
      ${Cm.rows.slice(0, 120).map(r => `<tr><td><b>${esc(r.keyword)}</b><div class="tiny muted">${esc(r.narrative)}</div></td><td class="num">${fmt(r.volume)}</td><td class="num">${r.kd ?? '—'}</td><td class="num">${posBadge(r.brand)}</td>${comps.map(c => { const p = r.positions[c]; return `<td class="h" style="${p != null && p <= 3 ? 'background:rgba(255,55,95,.16);font-weight:700' : p != null && p <= 10 ? 'background:rgba(255,159,10,.12)' : ''}">${p ?? '—'}</td>`; }).join('')}<td class="num up">+${fmt(r.gain_clicks)}</td></tr>`).join('')}
    </tbody></table></div></div></div>`;
  const ckDraw = () => { const c = (Cm.keywords || []).find(x => x.domain === ($('#ckSel') || {}).value); if (!c) return;
    $('#ckBody').innerHTML = `<div class="grid g4" style="margin-bottom:12px"><div class="metric"><b>${c.ranks_total == null ? '—' : fmt(c.ranks_total)}</b><span>keywords it ranks for in total (top 30)</span></div><div class="metric"><b>${fmt(c.relevant)}</b><span>relevant to your market, top 20</span></div><div class="metric"><b>${fmt(c.top10)}</b><span>of those on page 1</span></div><div class="metric"><b class="down">${fmt(c.ahead_of_brand)}</b><span>where it is ahead of you (${fmt(c.brand_absent)} where you are absent)</span></div></div>
      <div class="scroll" style="max-height:520px"><table class="t"><thead><tr><th>Keyword</th><th class="num">Searches/mo</th><th class="num">KD</th><th class="num">${esc(c.domain.split('.')[0])}</th><th class="num">You</th><th>Read from</th></tr></thead><tbody>${c.rows.map(r => `<tr><td><b>${esc(r.keyword)}</b><div class="tiny muted">${esc(r.narrative)}</div></td><td class="num">${fmt(r.volume)}</td><td class="num">${r.kd ?? '—'}</td><td class="num">${posBadge(r.position)}</td><td class="num">${posBadge(r.brand)}</td><td class="tiny muted">${r.source === 'live' ? "today's Google page" : 'ranking database'}</td></tr>`).join('')}</tbody></table></div>${c.relevant > c.rows.length ? `<div class="tiny muted" style="margin-top:6px">Top ${c.rows.length} of ${fmt(c.relevant)} by searches.</div>` : ''}`; };
  if ($('#ckSel')) { $('#ckSel').onchange = ckDraw; ckDraw(); }
}
function pfNarr(el, P, d) {
  const N = P.narratives, doms = N.domains, HZ = { 'short term': 'done', 'long term': '', 'defend (you lead)': 'running' };
  const ST = { leading: ['done', 'Leading'], 'leading but falling': ['stopped', 'Leading · falling'], trailing: ['error', 'Behind'] };
  const falling = N.rows.filter(n => n.status && n.status !== 'leading'), leading = N.rows.filter(n => n.status === 'leading' || !n.status);
  const pc = v => v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`;
  const mom = n => { const g = (n.momentum || {}).gsc; return g ? `demand ${pc(g.demand_change)} · <span class="${(g.impression_share_change || 0) < 0 ? 'down' : 'up'}">impression share ${g.impression_share_a ?? '—'}% → ${g.impression_share_b ?? '—'}%</span> · <span class="${(g.click_share_change || 0) < 0 ? 'down' : 'up'}">click share ${g.click_share_a ?? '—'}% → ${g.click_share_b ?? '—'}%</span> · position ${g.position_a ?? '—'} → ${g.position_b ?? '—'}` : '<span class="muted">no Search Console comparison</span>'; };
  const compTable = n => `<table class="t"><thead><tr><th>Brand</th><th class="num">Share now</th><th class="num">Like-for-like A → B</th><th class="num">Clicks/mo est.</th></tr></thead><tbody>
    <tr><td><b>${esc(d.domain)} (you)</b></td><td class="num"><b>${n.brand_sov}%</b></td><td class="num">${n.momentum && n.momentum.like_for_like ? `${n.momentum.like_for_like.A[d.domain]}% → ${n.momentum.like_for_like.B[d.domain]}%` : '—'}</td><td class="num">${fmt(n.est_clicks[d.domain])}</td></tr>
    ${(n.competitors || []).map(c => `<tr><td>${esc(c.domain)}${c.domain === n.leader && n.leader_sov > n.brand_sov ? ' <span class="pill error">leader</span>' : ''}</td><td class="num">${c.sov}%</td><td class="num ${c.change > 0 ? 'down' : c.change < 0 ? 'up' : ''}">${c.change == null ? '—' : (c.change > 0 ? '+' : '') + c.change + ' pts'}</td><td class="num">${fmt(c.est_clicks)}</td></tr>`).join('')}</tbody></table>
    ${n.momentum && n.momentum.like_for_like ? `<div class="tiny muted">Like-for-like on ${n.momentum.like_for_like.keywords} of ${n.momentum.like_for_like.of} keywords (${esc(n.momentum.like_for_like.method)}); a competitor's rise is shown red.</div>` : '<div class="tiny muted">No like-for-like A → B measurement for this narrative yet — the daily rank tracker fills it in.</div>'}`;
  el.innerHTML = `<div class="stack">
    <div class="note small">The whole category, grouped into narratives (${N.keywords}${N.of ? ` of ${N.of}` : ''} most-searched on-topic keywords, measured ${esc(N.checked)}). ${esc(N.method || '')}. <b>Falling</b> = behind the leader, or your share of the narrative's searches (Search Console impressions or clicks ÷ Google Ads searches in the same months) down ≥ 10% A → B, or average position worse by ≥ 1.5, or your like-for-like share down ≥ 1 pt — so a market that simply searched less is not mistaken for losing ground.</div>
    <div class="grid g3">
      <div class="metric"><b>${leading.length}</b><span>narratives you lead and hold</span></div>
      <div class="metric"><b class="${falling.length ? 'down' : ''}">${falling.length}</b><span>narratives where you are falling or behind</span></div>
      <div class="metric"><b>+${fmt(falling.reduce((a, n) => a + (n.status === 'trailing' ? ((n.lead || {}).gain_clicks || 0) : Math.max((n.recover || {}).clicks || 0, (n.lead || {}).gain_clicks || 0)), 0))}</b><span>clicks/mo from winning back (or taking) every falling narrative</span></div></div>
    <div class="card"><div class="card-h"><h3>Your share vs the leader, by narrative</h3></div>${bars(N.rows.map(n => n.narrative), [{ name: d.brand || 'You', values: N.rows.map(n => n.brand_sov) }, { name: 'Best competitor', values: N.rows.map(n => n.leader_sov), color: '#ff375f' }], { unit: '%', h: 260 })}</div>
    <div class="card"><div class="scroll"><table class="t heat"><thead><tr><th>Narrative</th><th>Status</th><th class="num">Searches/mo</th>${doms.map(x => `<th class="num">${esc(x.split('.')[0])}</th>`).join('')}<th>Your momentum A → B (Search Console)</th></tr></thead><tbody>
      ${N.rows.map(n => `<tr><td><b>${esc(n.narrative)}</b><div class="tiny muted">${esc(n.examples.slice(0, 3).join(' · '))}</div></td><td><span class="pill ${(ST[n.status] || ['', ''])[0]}">${(ST[n.status] || ['', esc(n.horizon)])[1]}</span></td><td class="num">${fmt(n.demand)}</td>
        ${doms.map(x => { const v = n.sov[x]; return `<td class="h" style="background:rgba(0,113,227,${Math.min(0.75, (v || 0) / 40)});color:${(v || 0) / 40 > 0.45 ? '#fff' : 'inherit'};${x === d.domain ? 'font-weight:800' : ''}">${v}%</td>`; }).join('')}
        <td class="tiny">${mom(n)}</td></tr>`).join('')}
    </tbody></table></div></div>

    <h2 style="margin-top:8px">Where you are falling or behind <span class="muted small">(${falling.length})</span></h2>
    ${falling.map(n => `<div class="card nar-fall"><div class="between"><div><h3>${esc(n.narrative)}</h3><div class="tiny muted">${fmt(n.demand)} searches/mo · ${n.keywords} keywords · avg KD ${n.avg_kd ?? '—'}</div></div><span class="pill ${(ST[n.status] || [''])[0]}">${(ST[n.status] || ['', ''])[1]}</span></div>
      <div class="grid g4" style="margin-top:12px">
        <div class="metric"><b>${n.brand_sov}%</b><span>your share now</span></div>
        <div class="metric"><b>${n.leader_sov}%</b><span>best competitor (${esc((n.leader || '').split('.')[0])})</span></div>
        ${n.status === 'trailing'
          ? `<div class="metric"><b class="up">${n.lead ? n.lead.sov_if_lead + '%' : '—'}</b><span>your share once you lead</span></div><div class="metric"><b class="up">+${fmt((n.lead || {}).gain_clicks)}</b><span>clicks/mo once you lead · ${(n.lead || {}).keywords_to_win || 0} keywords to win · ~${(n.lead || {}).months || '—'} months</span></div>`
          : `<div class="metric"><b class="up">+${fmt((n.recover || {}).clicks)}</b><span>clicks/mo back at your period-A share (${(n.recover || {}).click_share ?? '—'}% of searches)</span></div><div class="metric"><b class="up">${n.lead ? n.lead.sov_if_lead + '%' : '—'}</b><span>share if you also out-rank rivals on the ${(n.lead || {}).keywords_to_win || 0} keywords they win (+${fmt((n.lead || {}).gain_clicks)} clicks/mo)</span></div>`}</div>
      <div class="small" style="margin:10px 0 0"><b>Your momentum:</b> ${mom(n)}</div>
      <div class="grid g2" style="margin-top:12px">
        <div><h4>Why you are falling</h4>${n.why_summary ? `<p class="small" style="margin:4px 0 8px">${esc(n.why_summary)}</p>` : ''}<ul class="small ev-list">${(n.why || []).map(w => `<li><b>${esc(w.code)}</b> — ${esc(w.evidence)}</li>`).join('')}</ul></div>
        <div><h4>What to do to lead</h4><ol class="small" style="padding-left:18px;margin:4px 0">${(n.lead_plan && n.lead_plan.length ? n.lead_plan : n.todo || []).map(x => `<li style="margin:3px 0">${esc(x)}</li>`).join('')}</ol>
          ${n.recover && n.status !== 'trailing' ? `<div class="tiny muted" style="margin-top:6px">Recovery estimate: ${esc(n.recover.basis)}.</div>` : ''}
          ${n.lead ? `<div class="tiny muted" style="margin-top:6px">Lead estimate: ${esc(n.lead.basis)}.${n.lead.beats_leader ? '' : ' Even then you would not pass the leader — this narrative needs new pages, not just better positions.'}</div>` : ''}</div></div>
      <h4 style="margin-top:14px">How competitors are faring here</h4>${compTable(n)}
      ${(n.above || []).length ? `<details style="margin-top:10px"><summary class="small"><b>Keywords where a competitor out-ranks you (${n.above.length})</b></summary><table class="t" style="margin-top:6px"><thead><tr><th>Keyword</th><th class="num">Searches/mo</th><th>Out-ranked by</th><th class="num">Their position</th><th class="num">Yours</th></tr></thead><tbody>${n.above.map(a => `<tr><td>${esc(a.keyword)}</td><td class="num">${fmt(a.volume)}</td><td>${esc(a.by)}</td><td class="num">${a.their ?? '—'}</td><td class="num">${a.yours ?? 'not in top 20'}</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${(n.momentum && n.momentum.lost || []).length ? `<details style="margin-top:6px"><summary class="small"><b>Keywords that slipped A → B (${n.momentum.lost.length})</b></summary><table class="t" style="margin-top:6px"><thead><tr><th>Keyword</th><th class="num">Searches/mo</th><th class="num">Position A</th><th class="num">Position B</th></tr></thead><tbody>${n.momentum.lost.map(x => `<tr><td>${esc(x.keyword)}</td><td class="num">${fmt(x.volume)}</td><td class="num">${x.a ?? '—'}</td><td class="num down">${x.b ?? 'gone'}</td></tr>`).join('')}</tbody></table></details>` : ''}
    </div>`).join('') || '<div class="card empty">You are not falling or behind in any narrative.</div>'}

    <h2 style="margin-top:8px">Where you lead <span class="muted small">(${leading.length})</span></h2>
    <div class="grid g2">${leading.map(n => { const threats = (n.competitors || []).filter(c => c.change != null && c.change > 0); return `<div class="card"><div class="between"><h3>${esc(n.narrative)}</h3><span class="pill done">Leading</span></div>
      <div class="tiny muted" style="margin:4px 0 8px">you ${n.brand_sov}% · next ${esc((n.leader || '').split('.')[0])} ${n.leader_sov}% · ${fmt(n.demand)} searches/mo · ${n.brand_striking} of your keywords at 4–20</div>
      <div class="small"><b>Momentum:</b> ${mom(n)}</div>
      ${threats.length ? `<div class="small" style="margin-top:6px"><b>Watch:</b> ${threats.map(c => `${esc(c.domain.split('.')[0])} +${c.change} pts`).join(', ')} like-for-like</div>` : ''}
      ${n.play ? `<p class="small" style="margin:8px 0 6px">${esc(n.play)}</p>` : ''}${(n.actions || []).length ? `<ol class="small" style="padding-left:18px;margin:0">${n.actions.map(a => `<li>${esc(a)}</li>`).join('')}</ol>` : ''}</div>`; }).join('') || '<div class="card empty">You do not lead any narrative yet.</div>'}</div>
  </div>`;
}
function pfLocal(el, P) {
  const Lo = P.local;
  el.innerHTML = `<div class="stack">
    <div class="grid g4">
      <div class="metric"><b>${Lo.pack_rate ?? '—'}%</b><span>in the Google local pack</span></div>
      <div class="metric"><b>${Lo.rank_rate ?? '—'}%</b><span>on page 1 organically</span></div>
      <div class="metric"><b>${Lo.site.city_pages}</b><span>city pages on the site</span></div>
      <div class="metric"><b>+${fmt(Lo.gain_clicks)}</b><span>clicks/mo at top 3 (+${Lo.sov_pts} SOV pts)</span></div></div>
    <div class="grid g2"><div class="card"><h3>Strengths</h3><ul class="small">${Lo.strengths.map(x => `<li>✅ ${esc(x)}</li>`).join('') || '<li class="muted">None measured</li>'}</ul></div>
      <div class="card"><h3>Weaknesses</h3><ul class="small">${Lo.weaknesses.map(x => `<li>⚠️ ${esc(x)}</li>`).join('') || '<li class="muted">None measured</li>'}</ul></div></div>
    <div class="card"><div class="card-h"><h3>Action plan</h3>${Lo.summary ? `<span class="sub">${esc(Lo.summary)}</span>` : ''}</div><ol class="small" style="padding-left:20px">${Lo.plan.map(x => `<li style="margin:4px 0">${esc(x)}</li>`).join('')}</ol></div>
    <div class="card"><div class="card-h"><h3>By city</h3></div><div class="scroll"><table class="t"><thead><tr><th>City</th><th class="num">Keywords</th><th class="num">Searches/mo</th><th class="num">Checked live</th><th class="num">You on page 1</th><th class="num">You in local pack</th><th>Who wins there</th></tr></thead><tbody>
      ${Lo.cities.map(c => `<tr><td><b>${esc(c.city)}</b></td><td class="num">${c.keywords}</td><td class="num">${fmt(c.demand)}</td><td class="num">${c.checked}</td><td class="num">${c.ranked}</td><td class="num">${c.pack}</td><td class="tiny">${c.rivals.map(r => `${esc(r.domain)} (${r.appearances})`).join(' · ') || '—'}</td></tr>`).join('')}
    </tbody></table></div></div>
    <div class="card"><div class="card-h"><h3>Local keywords</h3></div><div class="scroll" style="max-height:560px"><table class="t"><thead><tr><th>Keyword</th><th>City</th><th class="num">Searches/mo</th><th class="num">Google now</th><th>Local pack</th><th>Top 3 results</th></tr></thead><tbody>
      ${Lo.rows.map(r => `<tr><td><b>${esc(r.keyword)}</b></td><td class="tiny">${esc(r.city)}</td><td class="num">${fmt(r.volume)}</td><td class="num">${r.checked ? posBadge(r.live, { products: r.products }) : '<span class="tiny muted">not checked</span>'}</td><td class="tiny">${r.checked ? (r.in_local_pack ? '✅ you' : r.pack.length ? '❌ ' + esc(r.pack.join(' · ')) : '—') : ''}</td><td class="tiny muted">${esc(r.top.join(' · '))}</td></tr>`).join('')}
    </tbody></table></div></div></div>`;
}

/* -------- overview -------- */
function overview(el, d) {
  const per = d.periods, two = per.length === 2;
  const domains = [d.domain, ...(d.competitors || []).filter(c => c.domain && c.domain !== d.domain).map(c => c.domain)];
  const narr = p => domains.map(x => { const r = d.sov.narrative.find(s => s.period === p && s.domain === x); return r ? r.sov : null; });
  const tg = d.strategy.targets || {}, bt = d.sov.brandTrend, mv = d.movement;
  const tot = Object.values(d.severity).reduce((s, x) => s + x, 0);
  const step = (label, v, col) => `<div class="step-up"><b style="color:${col}">${v ?? '—'}</b><div style="flex:1"><div class="small">${label}</div><div class="bar"><i style="width:${v || 0}%;background:${col}"></i></div></div></div>`;
  const tb = trafficBasis(d);
  el.innerHTML = `<div class="stack">
    ${measurementBanner(d, tb)}
    <div class="grid g-hero">
      <div class="card pad-lg"><div class="card-h"><h3>SEO health</h3><span class="sub">${tot} findings measured</span></div>
        <div class="health">${ring(d.health, { size: 168, stroke: 16, sub: 'out of 100', label: 'SEO health' })}
          <div class="after">${step('Today', d.health, scoreColor(d.health))}${step('After critical + high fixes', d.healthPhase1, '#22C55E')}${step('After every fix', d.healthAfter, '#10B981')}
            <div class="row">${['critical', 'high', 'medium', 'low'].map(s => `<span class="sev ${s}">${d.severity[s]} ${s}</span>`).join('')}</div></div></div></div>
      <div class="grid g2">
        <div class="kpi k1"><span>Narrative share of voice</span><b>${(tg.current || {}).sov ?? '—'}% → ${(tg.target || {}).sov ?? '—'}%</b><small>target in ${tg.horizon_months || '?'} months${tg.leader ? ((tg.current || {}).sov >= tg.leader.sov ? ` · you lead; next ${esc(tg.leader.domain)} ${tg.leader.sov}%` : ` · leader ${esc(tg.leader.domain)} ${tg.leader.sov}%`) : ''}</small></div>
        <div class="kpi k2"><span>${tb.kind === 'estimate' ? 'Estimated extra clicks / month' : 'Extra clicks / month once fixed'}</span><b>${tb.kind === 'none' ? 'Not quantified' : `${tb.kind === 'estimate' ? '~' : ''}${fmt(d.impact.total.low)} – ${fmt(d.impact.total.high)}`}</b><small>${tb.kind === 'none' ? 'connect Search Console to measure real clicks' : tb.kind === 'estimate' ? `on ~${fmt(d.impact.base.clicks)} a month, a third-party estimate` : `on ${fmt(d.impact.base.clicks)} today (Search Console)`}</small></div>
        <div class="kpi k3"><span>Keywords to target</span><b>${d.strategy.portfolio.length} keywords</b><small>chosen from ${fmt(d.keywords.total)} in the universe</small></div>
        <div class="kpi k4"><span>The plan</span><b>${d.workplan.totals.tasks} tasks · ${d.workplan.totals.sprints} sprints</b><small>${fmt(d.workplan.totals.hours)} h · ${Object.entries(d.workplan.totals.by_owner).map(([o, h]) => `${o} ${h}h`).join(' · ')}</small></div>
      </div>
    </div>
    ${lookbackCard(d)}
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Do these first</h3><a class="btn sm ghost" href="#/run/${S.runId}/audits">All fixes ${ico('arrow')}</a></div>
        ${d.topFindings.slice(0, 5).map((f, i) => `<div class="action" data-fid="${f.id}" data-audit="${f.audit}"><div class="num-ic">${i + 1}</div><div style="min-width:0"><div class="at">${esc(f.title)}</div><div class="am"><span class="sev ${f.severity}">${f.severity}</span><span>${AUDITS[f.audit]}</span><span>${esc(f.owner)} · ${f.effort_h}h</span></div></div><div class="gain">${f.impact.clicks_high != null ? `<b>${tb.kind === 'estimate' ? '~' : ''}+${fmt(f.impact.clicks_high)}</b><span>${tb.kind === 'estimate' ? 'est. ' : ''}clicks/mo</span>` : `<b>+${f.impact.score_gain || 0}</b><span>score</span>`}</div></div>`).join('')}</div>
      <div id="ovNews"></div>
    </div>
    <div><div class="between" style="margin-bottom:10px"><h3>Scorecards</h3><span class="muted small">click an area to see its fixes</span></div>
      <div class="scorecards">${Object.keys(AUDITS).map(k => `<div class="sc" data-audit="${k}">${ring(d.scores[k], { size: 92, stroke: 9, label: AUDITS[k] })}<div class="n">${AUDITS[k]}</div><div class="s">${d.scores[k] == null ? 'not measured' : `→ ${(d.scoresPhase1 || {})[k]} after phase 1`}</div></div>`).join('')}</div></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Share of voice — your narrative</h3><span class="sub">${esc(per.map(p => p.label).join(' vs '))}</span></div>
        ${sovCard(d, domains, per, two)}</div>
      <div class="card"><div class="card-h"><h3>Path to target</h3><span class="sub">${(tg.milestones || []).map(m => `M${m.month} ${m.sov}%`).join(' · ')}</span></div>
        ${tg.trajectory ? line(tg.trajectory.map(t => `Month ${t.month}`), [{ name: `${d.domain} plan`, values: tg.trajectory.map(t => t.brand) }, ...(tg.leader ? [{ name: `${tg.leader.domain} today`, values: tg.trajectory.map(() => tg.leader.sov), color: '#ff9f0a', dash: true }] : [])], { unit: '%' }) : '<div class="empty">No target</div>'}</div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Keyword universe</h3><a class="btn sm ghost" href="#/run/${S.runId}/keywords">Explore ${ico('arrow')}</a></div>
        ${bars(CLASSES.map(c => CLS_LABEL[c]), [{ name: 'keywords', values: CLASSES.map(c => d.keywords.classes[c] || 0), color: '#8B5CF6' }], { h: 220 })}
        ${mv ? `<div class="chips" style="margin-top:8px"><span class="chip">▲ improved <b class="up">${mv.improved}</b></span><span class="chip">▼ declined <b class="down">${mv.declined}</b></span><span class="chip">＋ new <b>${mv.new}</b></span><span class="chip">− lost <b>${mv.lost}</b></span></div>` : ''}</div>
      <div class="card"><div class="card-h"><h3>Work plan</h3><a class="btn sm ghost" href="#/run/${S.runId}/plan">Open plan ${ico('arrow')}</a></div>
        <div class="gantt">${d.workplan.sprints.slice(0, 10).map(s => { const t = Object.values(s.used).reduce((a, b) => a + b, 0) || 1; return `<div class="sp"><span><b>S${s.n}</b><br><span class="muted tiny">${s.start.slice(5)}</span></span><div><div class="lane">${['Dev', 'SEO', 'Content'].map(o => `<i class="${o}" style="width:${100 * (s.used[o] || 0) / t}%" title="${o} ${Math.round(s.used[o] || 0)}h"></i>`).join('')}</div><div class="tiny muted" style="margin-top:3px">${s.tasks} tasks · ${esc(((s.top[0] || {}).title || '').slice(0, 62))}</div></div></div>`; }).join('')}</div>
        <div class="legend"><span><i style="background:#6366F1"></i>Dev</span><span><i style="background:#F59E0B"></i>SEO</span><span><i style="background:#10B981"></i>Content</span></div></div>
    </div>
    <div class="card"><div class="card-h"><h3>Share of voice by cluster</h3><span class="sub">latest period, estimated${two ? ' · your exact click share A → B' : ''}</span></div><div class="scroll"><table class="t heat"><thead><tr><th>Cluster</th><th class="num">Keywords</th><th class="num">Demand/mo</th>${domains.map(x => `<th class="num">${esc(x.replace(/^www\./, '').split('.')[0])}</th>`).join('')}${two ? '<th class="num" title="Search Console clicks ÷ Google Ads searches in the cluster, measured the same way in both periods">Your clicks share A → B</th>' : ''}</tr></thead><tbody>
      ${d.sov.clusters.map(c => `<tr><td><b>${esc(c.cluster)}</b></td><td class="num">${c.keywords}</td><td class="num">${fmt(c.demand)}</td>${domains.map(x => { const v = (c.sov_b || {})[x]; return v == null ? '<td class="h muted">n/m</td>' : `<td class="h" style="background:rgba(91,75,245,${Math.min(0.85, v / 55)});color:${v / 55 > 0.5 ? '#fff' : 'var(--ink)'}">${v}%</td>`; }).join('')}${two ? (() => { const ba = d.sov.brandActual || {}, f = p => ((ba[p] || {}).clusters || []).find(x => x.cluster === c.cluster), a = f('A'), b = f('B'); return !a || !b ? '<td class="num muted">—</td>' : `<td class="num">${a.click_share}% → <b class="${b.click_share > a.click_share ? 'up' : b.click_share < a.click_share ? 'down' : ''}">${b.click_share}%</b></td>`; })() : ''}</tr>`).join('')}
    </tbody></table></div></div>
    ${(d.cwv || []).length || (d.lab || []).length ? `<div class="card"><div class="card-h"><h3>Speed & Core Web Vitals</h3><span class="sub">${d.cwv.length ? 'PageSpeed Insights (real-user data where available)' : 'SEOAudit++ Chrome lab run'}</span></div><div class="scroll"><table class="t"><thead><tr><th>Page</th><th class="num">LCP</th><th class="num">CLS</th><th class="num">INP / TBT</th><th class="num">TTFB</th></tr></thead><tbody>
      ${(d.cwv.length ? d.cwv.map(p => { const lcp = p.field.lcp ? p.field.lcp.p75 : Math.round(p.lab.lcp || 0); const cls = p.field.cls ? p.field.cls.p75 / 100 : Math.round((p.lab.cls || 0) * 1000) / 1000; return `<tr><td class="small">${esc(p.url)}</td><td class="num ${lcp > 2500 ? 'down' : 'up'}">${fmt(lcp)} ms</td><td class="num ${cls > 0.1 ? 'down' : 'up'}">${cls}</td><td class="num ${p.field.inp && p.field.inp.p75 > 200 ? 'down' : ''}">${p.field.inp ? p.field.inp.p75 + ' ms' : fmt(Math.round(p.lab.tbt || 0)) + ' ms TBT'}</td><td class="num">${fmt(Math.round(p.lab.ttfb || 0))} ms</td></tr>`; }) : d.lab.map(p => `<tr><td class="small">${esc(p.url)}</td><td class="num">${fmt(p.lcp)} ms</td><td class="num">${p.cls}</td><td class="num">${fmt(p.tbt)} ms TBT</td><td class="num">${fmt(p.ttfb)} ms</td></tr>`)).join('')}
    </tbody></table></div></div>` : ''}
    ${(d.dataQuality || []).length ? `<div class="card"><div class="card-h"><h3>What these numbers rest on</h3><span class="sub" id="dqSub">every input, its source and coverage</span></div><table class="t"><tbody id="dqBody">${d.dataQuality.map(q => `<tr><td style="width:24px"><span class="dot ${q.ok ? 'ok' : 'bad'}"></span></td><td><b>${esc(q.k)}</b></td><td>${esc(q.v)}</td><td class="tiny muted">${esc(q.src)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${(d.notes || []).length ? `<div class="note"><b>About the data:</b> ${d.notes.map(esc).join(' · ')}</div>` : ''}
  </div>`;
  $$('.sc', el).forEach(c => c.onclick = () => { S.auditTab = c.dataset.audit; location.hash = `#/run/${S.runId}/audits`; });
  $$('.action', el).forEach(r => r.onclick = () => { S.auditTab = r.dataset.audit; S.openFinding = r.dataset.fid; location.hash = `#/run/${S.runId}/audits`; });
  newsPanel($('#ovNews'), d, { compact: true });
  accuracyChecks(S.runId);
}

// Snapshot audit: how the brand moved inside the studied window, month by month.
function lookbackCard(d) {
  const p = (d.periods || [])[0];
  if (!p || !p.single) return '';
  const days = ((d.gsc || {})[p.key] || {}).daily || [];
  const by = {};
  for (const x of days) { const m = String(x.date).slice(0, 7); const b = by[m] || (by[m] = { c: 0, i: 0, w: 0 }); b.c += Number(x.clicks) || 0; b.i += Number(x.impressions) || 0; b.w += (Number(x.position) || 0) * (Number(x.impressions) || 0); }
  const months = Object.keys(by).sort();
  const start = String(p.from).slice(0, 7), end = String(p.to).slice(0, 7);
  const org = (((d.organic || {})[d.domain] || {}).months || []).map(x => ({ k: `${x.y}-${String(x.m).padStart(2, '0')}`, ...x })).filter(x => x.k >= start && x.k <= end);
  if (!months.length && !org.length) return '';
  return `<div class="card"><div class="card-h"><h3>The last ${p.months || 1} month${(p.months || 1) > 1 ? 's' : ''}, month by month</h3><span class="sub">${esc(p.from)} → ${esc(p.to)}</span></div>
    ${months.length ? `<div class="small" style="margin-bottom:6px"><b>Search Console</b> <span class="muted">— real clicks${(p.gscLagDays || 0) ? `, read through ${esc(p.gscTo)}` : ''}; the first and last month may be part-months</span></div>${line(months, [{ name: 'Clicks', values: months.map(m => by[m].c) }])}
      <div class="scroll" style="margin-top:8px"><table class="t"><thead><tr><th>Month</th><th class="num">Clicks</th><th class="num">Impressions</th><th class="num">CTR</th><th class="num">Avg position</th></tr></thead><tbody>${months.map(m => `<tr><td>${m}</td><td class="num">${fmt(by[m].c)}</td><td class="num">${fmt(by[m].i)}</td><td class="num">${by[m].i ? (100 * by[m].c / by[m].i).toFixed(1) : '—'}%</td><td class="num">${by[m].i ? (by[m].w / by[m].i).toFixed(1) : '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${org.length ? `<div class="small" style="margin:14px 0 6px"><b>Estimated organic visibility</b> <span class="muted">— DataForSEO, an estimate, not real traffic</span></div><div class="scroll"><table class="t"><thead><tr><th>Month</th><th class="num">Ranking keywords</th><th class="num">Top 10</th><th class="num">Top 3</th><th class="num">Est. clicks</th></tr></thead><tbody>${org.map(x => `<tr><td>${x.k}</td><td class="num">${fmt(x.count)}</td><td class="num">${fmt(x.top10)}</td><td class="num">${fmt(x.top3)}</td><td class="num">~${fmt(Math.round(x.etv || 0))}</td></tr>`).join('')}</tbody></table></div>` : ''}</div>`;
}

// What the click figures rest on. Older runs carry no `kind`, so it is read from the source text.
function trafficBasis(d) {
  const b = (d.impact && d.impact.base) || {};
  return { ...b, kind: b.kind || (/Search Console/.test(b.source || '') ? 'measured' : /estimated/i.test(b.source || '') ? 'estimate' : 'none') };
}
function measurementBanner(d, tb) {
  const m = d.measurement || { not_measured: Object.keys(d.gsc || {}).length ? [] : ['Your real clicks, impressions and click-through rate', 'Which pages Google has actually indexed'], old: true };
  const low = m.low_keyword_coverage;
  const last = (d.periods || [])[(d.periods || []).length - 1] || {};
  const pastNote = last.single && last.endedDaysAgo > 0 ? `<div class="note info"><b>Health on ${esc(last.to)}, run on ${esc(m.audit_date || 'a later date')}.</b> Search Console, GA4, traffic estimates and past Google snapshots read that date. A website cannot be crawled as it was, so the crawl, speed, backlinks, listings and keyword portfolio show the site as it is now.</div>` : '';
  if (!m.not_measured.length && !low) return pastNote;
  const lead = m.search_console === false || !Object.keys(d.gsc || {}).length ? 'Search Console is not connected' : 'GA4 is not connected';
  return `${pastNote}<div class="note"><b>${m.not_measured.length ? `${esc(lead)} for ${esc(d.brand)}` : 'Thin keyword coverage'}.</b>
    ${m.not_measured.length ? `${tb.kind === 'estimate' ? `Click figures below are third-party estimates (marked ~), not real traffic.${m.traffic_accuracy ? ` On ${m.traffic_accuracy.brands} brands with real Search Console data this estimate read ${m.traffic_accuracy.ratio_low}× to ${m.traffic_accuracy.ratio_high}× the real clicks (within 30% on ${m.traffic_accuracy.within_30pct}), so real traffic here could be anywhere from about ${fmt(m.traffic_accuracy.real_low)} to ${fmt(m.traffic_accuracy.real_high)} a month.` : ''}` : tb.kind === 'none' ? 'Click figures are not shown because nothing measures them.' : ''} SEO health covers what the crawl, Google's results and speed tests can measure, so it can read better than the site really is.<div class="small" style="margin-top:6px"><b>Not measured:</b> ${m.not_measured.map(esc).join(' · ')}</div>` : ''}
    ${low ? `<div class="small" style="margin-top:6px">Share of voice rests on only ${m.tracked_keywords} keywords, so treat it as indicative.</div>` : ''}
    ${m.old ? '<div class="small" style="margin-top:6px">This run predates the current measurement rules. Re-run it for corrected figures.</div>' : ''}</div>`;
}

// Clean against raw: spam inflates the raw count, sometimes for the whole category.
function linkPanel(d) {
  const L = d.links || {}, rows = [L.brand, ...(L.competitors || [])].filter(Boolean);
  if (!rows.some(c => c.refdomains_clean != null)) return '';
  return `<div class="card"><div class="card-h"><h3>Link profile</h3><span class="sub">clean = spam score under 30 · DataForSEO</span></div><div class="scroll"><table class="t"><thead><tr><th>Domain</th><th class="num">Clean referring domains</th><th class="num">All referring domains</th><th class="num">Authority rank</th></tr></thead><tbody>${rows.map((c, i) => `<tr><td>${i ? esc(c.domain) : `<b>${esc(c.domain)}</b>`}</td><td class="num"><b>${fmt(c.refdomains_clean)}</b></td><td class="num">${fmt(c.refdomains_dfs ?? c.refdomains)}</td><td class="num">${c.rank ?? '—'}</td></tr>`).join('')}</tbody></table></div></div>`;
}

// Accuracy invariants (lib/validate.js): failing checks join "What these
// numbers rest on" as red rows; passing ones are summarised in its subtitle.
async function accuracyChecks(runId) {
  let v; try { v = await api(`/api/runs/${runId}/validate`); } catch { return; }
  const body = $('#dqBody'), sub = $('#dqSub');
  if (!body || runId !== S.runId) return;
  const failed = v.checks.filter(c => c.ok === false);
  body.insertAdjacentHTML('afterbegin', failed.map(c => `<tr style="background:var(--bad-soft)"><td style="width:24px"><span class="dot bad"></span></td><td><b style="color:var(--bad)">Accuracy check failed</b><div class="tiny">${esc(c.title)}</div></td><td>${esc(c.detail)}</td><td class="tiny muted">lib/validate.js · ${esc(c.id)}</td></tr>`).join(''));
  if (sub) sub.textContent = `every input, its source and coverage · accuracy checks: ${v.passed} passed${v.failed ? `, ${v.failed} failed` : ''}${v.skipped ? `, ${v.skipped} n/a` : ''}`;
}
function sovCard(d, domains, per, two) {
  const ba = d.sov.brandActual || {}, A = ba.A, B = ba.B || ba[per[per.length - 1].key];
  const ct = d.sov.competitiveTrend, cal = d.sov.calibration;
  const narrB = domains.map(x => { const r = d.sov.narrative.find(s => s.period === 'B' && s.domain === x); return r ? r.sov : null; });
  const delta = (a, b) => a == null || b == null ? '' : `<span class="${b - a >= 0 ? 'up' : 'down'}">${b - a >= 0 ? '+' : ''}${Math.round((b - a) * 100) / 100} pts</span>`;
  const exact = B ? `<div class="grid g2" style="margin-bottom:14px">
      <div class="metric"><span>Your actual click share <b class="tiny" title="Search Console clicks ÷ Google Ads searches, same months">exact</b></span><b>${two && A ? `${A.click_share}% → ` : ''}${B.click_share}%</b><span>${fmt(B.clicks)} of ${fmt(B.searches)} searches/mo ${two && A ? delta(A.click_share, B.click_share) : ''}</span></div>
      <div class="metric"><span>Your impression share <b class="tiny">exact</b></span><b>${two && A ? `${A.impression_share}% → ` : ''}${B.impression_share}%</b><span>shown in ${fmt(B.impressions)} of ${fmt(B.searches)} searches ${two && A ? delta(A.impression_share, B.impression_share) : ''}</span></div></div>` : '<div class="note" style="margin-bottom:12px">Connect Search Console (Windsor) to measure your exact share of searches.</div>';
  const compChart = ct && ct.keywords
    ? bars(domains.map(x => x.replace(/^www\./, '')), [{ name: `A · Google snapshot ${(ct.datesA || []).slice(-1)[0] || ''}`, values: domains.map(x => ct.A[x] ?? null), color: '#d2d2d7' }, { name: `B · ${ct.bMethod === 'Google snapshot' ? 'Google snapshot' : 'live page'} ${(ct.datesB || []).slice(-1)[0] || ''}`, values: domains.map(x => ct.B[x] ?? null) }], { unit: '%' })
    : bars(domains.map(x => x.replace(/^www\./, '')), [{ name: 'B', values: narrB }], { unit: '%', highlight: 0 });
  const org = Object.entries(d.organic || {}).filter(([, o]) => o && o.latest).sort((a, b) => (b[1].latest.etv || 0) - (a[1].latest.etv || 0));
  const orgT = org.length ? `<div class="small" style="margin:16px 0 6px"><b>Estimated organic visibility</b> <span class="muted">— DataForSEO, one method for every brand and month; an estimate, not real traffic</span></div>
    <div class="scroll"><table class="t"><thead><tr><th>Domain</th><th class="num">Ranking keywords</th><th class="num">Top 10</th><th class="num">Est. clicks/mo</th>${two ? '<th class="num">A → B</th>' : ''}</tr></thead><tbody>${org.map(([x, o]) => { const a = (o.periods.A || {}).etv, b = (o.periods.B || {}).etv; return `<tr><td>${x === d.domain ? `<b>${esc(x)}</b>` : esc(x)}</td><td class="num">${fmt(o.latest.count)}</td><td class="num">${fmt(o.latest.top10)}</td><td class="num">~${fmt(Math.round(o.latest.etv || 0))}</td>${two ? `<td class="num">${a != null && b != null ? `~${fmt(a)} → ~${fmt(b)} <span class="${b >= a ? 'up' : 'down'}">${b >= a ? '▲' : '▼'}</span>` : 'n/m'}</td>` : ''}</tr>`; }).join('')}</tbody></table></div>` : '';
  const ml = d.marketLeaders;
  const leaders = ml && ml.leaders.length ? `<div class="small" style="margin:16px 0 6px"><b>Who actually holds these ${ml.keywords} keywords</b> <span class="muted">— every site in the Google results, named competitor or not</span></div>
    ${ml.leaders.slice(0, 10).map(l => { const top = ml.leaders[0].sov || 1; return `<div class="cmp-bar ${l.domain === d.domain || l.domain.endsWith('.' + d.domain) ? 'me' : ''}"><span title="${esc(l.domain)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.domain)}${l.named ? '' : ' <span class="tiny muted">not in your set</span>'}</span><div class="tr"><i style="width:${Math.max(2, Math.round(l.sov / top * 100))}%"></i></div><span class="num">${l.sov}%</span></div>`; }).join('')}` : '';
  return `${exact}
    <div class="small" style="margin-bottom:4px"><b>Competitive share of voice</b> <span class="muted">— estimated, same method for every brand</span></div>
    ${compChart}
    <div class="tiny muted" style="margin-top:6px">${ct && ct.keywords ? `Like-for-like: the ${ct.keywords} of ${ct.of} tracked keywords that have a Google snapshot in period A; period B fetched the same way (country level, desktop, top 20, product carousels counted by product brand). Current estimate on all ${d.sov.method.tracked} keywords (mobile, ${String(d.sov.method.cities).match(/\d+ cit/) ? String(d.sov.method.cities).match(/(\d+) cit/)[1] + ' cities' : 'city sample'}): ${domains.map((x, i) => `${x.split('.')[0]} ${narrB[i] ?? 'n/m'}%`).join(' · ')}.` : `${esc(d.sov.method.cities)} · ${d.sov.method.tracked} tracked keywords.`} SOV = Σ searches × expected CTR ÷ Σ searches × CTR(1).</div>
    ${cal ? `<div class="note ${cal.gsc_top10_missing_in_sample > cal.gsc_top10 / 2 ? '' : 'info'}" style="margin-top:10px"><b>Method check on ${esc(d.brand)}:</b> Search Console puts you in the top 10 for ${cal.gsc_top10} tracked keywords; the city sample found you on ${cal.gsc_top10 - cal.gsc_top10_missing_in_sample} of them${cal.median_abs_diff != null ? ` (median position gap ${cal.median_abs_diff})` : ''}. ${cal.gsc_top10_missing_in_sample > cal.gsc_top10 / 2 ? 'Your visibility comes largely from places a city sample does not see (SERP features, other towns, other languages) — trust the exact share above for you; the competitive estimate is directional.' : 'The sample agrees well with your real positions.'}</div>` : ''}
    ${orgT}${leaders}`;
}

/* -------- audits -------- */
async function auditsView(el, d) {
  el.innerHTML = `<div class="seg" style="margin-bottom:16px">${Object.entries(AUDITS).map(([k, v]) => `<button class="${S.auditTab === k ? 'on' : ''}" data-a="${k}">${v} <b style="color:${scoreColor(d.scores[k])}">${d.scores[k] ?? '—'}</b></button>`).join('')}</div><div id="aBody"><div class="skeleton" style="height:140px"></div></div>`;
  $$('[data-a]', el).forEach(b => b.onclick = () => { S.auditTab = b.dataset.a; auditsView(el, d); });
  const [fs, ag] = await Promise.all([api(`/api/runs/${S.runId}/findings?audit=${S.auditTab}`), api(`/api/runs/${S.runId}/agents/${S.auditTab}`)]);
  const out = ag.output || {}, k = S.auditTab;
  const sel = f => `<select class="status-sel" data-status="${f.id}">${[['open', 'To do'], ['in_progress', 'In progress'], ['done', 'Done'], ['wont_fix', "Won't fix"]].map(([v, l]) => `<option ${f.status === v ? 'selected' : ''} value="${v}">${l}</option>`).join('')}</select>`;
  $('#aBody').innerHTML = `
    <div class="grid g-hero" style="margin-bottom:16px">
      <div class="card"><div class="health">${ring(d.scores[k], { size: 120, stroke: 12, sub: 'score' })}<div class="after">${[['Today', d.scores[k], scoreColor(d.scores[k])], ['After critical + high', (d.scoresPhase1 || {})[k], '#22C55E'], ['After every fix', (d.scoresAfter || {})[k], '#10B981']].map(([l, v, c]) => `<div class="step-up"><b style="color:${c}">${v ?? '—'}</b><div style="flex:1"><div class="small">${l}</div><div class="bar"><i style="width:${v || 0}%;background:${c}"></i></div></div></div>`).join('')}</div></div></div>
      <div class="summary-box"><div class="between"><h3>${AUDITS[k]} — the diagnosis</h3>${ag.model ? `<span class="tiny muted">${esc(ag.model)}</span>` : ''}</div>
        <div class="lead">${esc(out.summary || (d.scores[k] == null && !fs.length ? 'Not measured in this run.' : ag.status === 'error' ? `The agent failed (${ag.error}). The measured findings and standard fixes are below.` : 'No defects measured here, or no model key — measured findings and standard fixes are below.'))}</div>
        ${(out.quick_wins || []).length ? `<div class="chips" style="margin-top:10px"><span class="small"><b>Quick wins:</b></span>${out.quick_wins.map(q => `<span class="chip" data-jump="${q}">${esc(q)}</span>`).join('')}</div>` : ''}
        ${(out.unverified_numbers || []).length ? `<div class="tiny muted" style="margin-top:6px">⚠ numbers not found in the evidence: ${out.unverified_numbers.join(', ')}</div>` : ''}</div>
    </div>
    ${lmPanel(k, d, fs)}
    ${k === 'backlinks' ? linkPanel(d) : ''}
    ${fs.map(f => {
      const r = f.remedy || {};
      return `<details class="finding" id="f-${f.id.replace('.', '_')}" ${S.openFinding === f.id ? 'open' : ''}><summary><span class="sev ${f.severity}">${f.severity}</span><span><b>${esc(f.title)}</b><div class="tiny muted">${esc(f.id)} · ${esc(r.owner || f.owner)} · ${r.effort_hours || f.effort_h} h</div></span><span class="small">${fmt(f.affected)}${f.total ? ` of ${fmt(f.total)}` : ''} affected</span><span class="small">${f.impact && f.impact.clicks_high != null ? `<b class="up">${f.impact.estimated ? '~' : ''}+${fmt(f.impact.clicks_low)}–${fmt(f.impact.clicks_high)}</b> ${f.impact.estimated ? 'est. ' : ''}clicks/mo<div class="tiny muted">+${f.impact.score_gain || 0} score</div>` : ''}</span><span>${sel(f)}</span></summary>
        <div class="body">
          ${r.diagnosis ? `<h4>What's wrong</h4><div>${esc(r.diagnosis)}</div>` : ''}
          <h4>How to fix it</h4><ol>${(r.steps && r.steps.length ? r.steps : [f.fix]).map(s => `<li>${esc(s)}</li>`).join('')}</ol>
          ${r.code && r.code.snippet ? `<div class="between" style="margin:16px 0 6px"><h4 style="margin:0">Ready-to-use code</h4><button class="btn sm" data-copy="${f.id}">${ico('copy')}Copy</button></div><pre id="code-${f.id.replace('.', '_')}">${esc(r.code.snippet)}</pre>` : ''}
          <div class="grid g2" style="margin-top:6px">${r.validation ? `<div><h4>How to verify</h4><div class="small">${esc(r.validation)}</div></div>` : ''}${r.expected_outcome ? `<div><h4>Expected outcome</h4><div class="small">${esc(r.expected_outcome)}</div></div>` : ''}</div>
          ${f.impact && f.impact.basis ? `<div class="tiny muted" style="margin-top:10px">Impact basis: ${esc(f.impact.basis)}${f.impact.uplift_pct ? ` · uplift ${f.impact.uplift_pct[0]}–${f.impact.uplift_pct[1]}%` : ''}</div>` : ''}
          ${f.urls.length ? `<h4>Affected pages (${f.urls.length}${f.affected > f.urls.length ? ` of ${fmt(f.affected)}` : ''})</h4><div class="urls">${f.urls.slice(0, 80).map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`).join('')}</div>` : ''}
          ${Object.keys(f.evidence || {}).length ? `<details style="margin-top:12px"><summary class="small muted" style="cursor:pointer">Measured evidence</summary><div class="ev" style="margin-top:8px">${esc(JSON.stringify(f.evidence, null, 2)).slice(0, 8000)}</div></details>` : ''}
        </div></details>`;
    }).join('') || (d.scores[k] == null ? `<div class="card empty"><div class="big">🔌</div><b>${AUDITS[k]} was not measured in this run.</b><div class="small" style="margin-top:6px">Connect its data source in Settings and re-run — the area is then audited against your competitors.</div></div>` : `<div class="card empty"><div class="big">✅</div>Nothing to fix in ${AUDITS[k]}.</div>`)}
    ${(out.risks || []).length ? `<div class="note"><b>Watch out while fixing:</b><ul style="margin:6px 0 0">${out.risks.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}`;
  $$('[data-status]').forEach(s => { s.onclick = e => e.stopPropagation(); s.onchange = async () => { await api(`/api/runs/${S.runId}/findings/${s.dataset.status}/status`, { method: 'POST', body: { status: s.value } }); toast('Saved'); }; });
  $$('[data-copy]').forEach(b => b.onclick = e => { e.preventDefault(); navigator.clipboard.writeText($(`#code-${b.dataset.copy.replace('.', '_')}`).textContent).then(() => toast('Code copied')); });
  $$('[data-jump]').forEach(c => c.onclick = () => { const t = $(`#f-${c.dataset.jump.replace('.', '_')}`); if (t) { t.open = true; t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } });
  if (S.openFinding) { const t = $(`#f-${S.openFinding.replace('.', '_')}`); if (t) setTimeout(() => t.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60); S.openFinding = null; }
}


/* -------- Business listings / Merchant: brand vs competitors -------- */
function lmPanel(k, d, fs) {
  if (k !== 'local' && k !== 'merchant') return '';
  const ev = (fs.find(f => f.evidence && Array.isArray(f.evidence.comparison)) || {}).evidence;
  const L = d.localMerchant || {};
  if (!ev) return `<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Brand vs competitors</h3></div><div class="small muted">${k === 'local' ? 'Listing comparison appears once DataForSEO or the browser check has read the Google Business listings (Settings → connections).' : 'Shopping comparison appears once DataForSEO, the browser check or Merchant Center has data for this brand.'}</div></div>`;
  const rows = ev.comparison, me = d.domain;
  const bar = (label, v, max, unit = '', mine = false) => `<div class="cmp-bar ${mine ? 'me' : ''}"><span title="${esc(label)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(label)}</span><div class="tr"><i style="width:${max ? Math.max(2, Math.round((Number(v) || 0) / max * 100)) : 0}%"></i></div><span class="num">${v == null ? '—' : esc(String(v)) + unit}</span></div>`;
  const col = (title, key, unit) => { const max = Math.max(...rows.map(r => Number(r[key]) || 0), 1); return `<div><h4 style="margin-bottom:8px">${title}</h4>${rows.map(r => bar(r.domain, r[key], max, unit, r.domain === me)).join('')}</div>`; };
  const live = ((L.live || {}).results || []).filter(r => r.kind === (k === 'local' ? 'maps' : 'shopping'));
  const blocked = L.live && L.live.status && L.live.status.blocked;
  return `<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>${k === 'local' ? 'Google Business listings' : 'Google Shopping'} — brand vs competitors</h3><span class="sub">${esc((ev.sources || []).join(' · '))}</span></div>
    <div class="grid g3">${k === 'local' ? col('Google rating', 'rating', '★') + col('Reviews', 'reviews', '') + col('Local-pack share', 'local_pack_share_pct', '%')
      : col('Shopping results', 'shopping_results', '') + col("Sold by the brand's own store", 'own_store_results', '') + col('Product-carousel share', 'carousel_share_pct', '%')}</div>
    ${live.length ? `<div class="tiny muted" style="margin-top:12px">Live browser check: ${live.map(r => `${esc(r.who)}${k === 'local' ? (r.name ? ` → "${esc(r.name)}"${r.rating ? ` ${r.rating}★` : ''}${r.claim_prompt ? ' · <b style="color:var(--bad)">unclaimed</b>' : ''}` : ' → not found') : ` → ${r.tiles || 0} products`}`).join(' · ')}</div>` : ''}
    ${blocked ? `<div class="note" style="margin-top:10px">The browser check stopped when Google showed a block page — it never works around one; the API sources above stand.</div>` : ''}</div>`;
}

/* -------- keywords -------- */
async function keywordsView(el, d) {
  const qs = new URLSearchParams({ class: S.kw.cls, cluster: S.kw.cluster, q: S.kw.q, limit: 600 });
  if (!el.innerHTML) el.innerHTML = '<div class="skeleton" style="height:200px"></div>';
  const [k, agR] = await Promise.all([api(`/api/runs/${S.runId}/keywords?${qs}`), api(`/api/runs/${S.runId}/agents/keywords`)]);
  const ag = agR.output || {}, two = d.periods.length === 2;
  const comps = (d.competitors || []).filter(c => c.domain && c.domain !== d.domain).map(c => c.domain);
  const pc = (pos, key) => { const v = pos ? pos[key] : null; return `<td class="num ${v != null && v <= 3 ? 'up' : ''}">${v == null ? '<span class="muted">—</span>' : v}</td>`; };
  el.innerHTML = `<div class="stack">
    ${ag.narrative_summary ? `<div class="summary-box"><h3>Who owns the narrative</h3><div class="lead">${esc(ag.narrative_summary)}</div></div>` : ''}
    <div class="grid g3">
      <div class="card"><div class="card-h"><h3>Share among competitors</h3><span class="sub">latest period</span></div>${donut([d.domain, ...comps].map(x => x.split('.')[0]), [d.domain, ...comps].map(x => ((d.sov.narrative.find(s => s.period === 'B' && s.domain === x)) || {}).share || 0), { size: 140 })}</div>
      <div class="card"><div class="card-h"><h3>What each class tells us</h3></div><div class="scroll" style="max-height:280px">${CLASSES.map(c => `<div style="margin-bottom:10px"><span class="chip" data-c="${c}">${CLS_LABEL[c]} <b>${d.keywords.classes[c] || 0}</b></span><div class="small" style="margin-top:4px">${esc((ag.class_insights || {})[c] || '')}</div></div>`).join('')}</div></div>
      <div class="card"><div class="card-h"><h3>Biggest movers</h3><span class="sub">${two ? 'A → B' : ''}</span></div>${d.movement ? `<table class="t"><tbody>${[...d.movement.winners.slice(0, 5).map(m => `<tr><td>${esc(m.keyword)}</td><td class="num">${m.a} → <b class="up">${m.b}</b></td></tr>`), ...d.movement.losers.slice(0, 5).map(m => `<tr><td>${esc(m.keyword)}</td><td class="num">${m.a} → <b class="down">${m.b}</b></td></tr>`)].join('')}</tbody></table>` : '<div class="muted small">Run a two-period comparison to see movement.</div>'}</div>
    </div>
    <div class="card">
      <div class="chips" style="margin-bottom:12px"><span class="chip ${!S.kw.cls ? 'on' : ''}" data-c="">All <b>${fmt(d.keywords.total)}</b></span><span class="chip ${S.kw.cls === 'tracked' ? 'on' : ''}" data-c="tracked">In share of voice <b>${fmt(d.sov.method.tracked)}</b></span>${[...CLASSES, 'branded'].map(c => `<span class="chip ${S.kw.cls === c ? 'on' : ''}" data-c="${c}">${CLS_LABEL[c]} <b>${fmt(d.keywords.classes[c] || 0)}</b></span>`).join('')}</div>
      <div class="row" style="flex-wrap:nowrap;margin-bottom:10px"><input class="input" id="kwq" placeholder="Search keywords… (Enter)" value="${esc(S.kw.q)}"><select class="select" id="kwcl" style="max-width:300px"><option value="">All clusters</option>${d.sov.clusters.map(c => `<option ${S.kw.cluster === c.cluster ? 'selected' : ''}>${esc(c.cluster)}</option>`).join('')}</select></div>
      <div class="tiny muted" style="margin-bottom:6px">${fmt(k.total)} keywords · showing ${k.rows.length}${k.coverage ? ` · search volume measured for <b>${fmt(k.coverage.measured)}</b> (${esc(k.coverage.source)})` : ''} · positions = mobile Google, top 20</div>
      <div class="scroll" style="max-height:600px"><table class="t"><thead><tr><th>Keyword</th><th>Classes</th><th>Cluster</th><th title="Counted in share of voice, or why not">SOV</th><th class="num" title="Google Ads average monthly searches (one figure per close-variant group)">Searches/mo</th><th class="num" title="Your Search Console impressions per month">Your impr.</th><th class="num">KD</th><th class="num" title="Year-on-year change in searches">YoY</th>${two ? '<th class="num">You A</th>' : ''}<th class="num">You${two ? ' B' : ''}</th>${comps.slice(0, 4).map(c => `<th class="num">${esc(c.split('.')[0])}</th>`).join('')}</tr></thead><tbody>
      ${k.rows.map(r => `<tr><td><b>${esc(r.keyword)}</b>${r.template ? `<div class="tiny muted">template · ${esc(r.template)}</div>` : ''}</td><td class="tiny">${(r.classes || []).filter(c => c !== 'seed').map(c => CLS_LABEL[c] || c).join(', ')}</td><td class="tiny muted">${esc(r.cluster || '')}</td><td class="tiny ${r.sov === 'tracked' ? 'up' : 'muted'}" title="${esc(r.tier_reason || '')}">${r.sov === 'tracked' ? '✓ counted' : esc(r.sov || '')}</td><td class="num" title="${r.variants ? esc('Same Google Ads group: ' + r.variants.slice(0, 12).join(', ')) : ''}"><b>${fmt(r.volume)}</b>${r.variants ? `<div class="tiny muted">+${r.variants.length} variants</div>` : ''}</td><td class="num muted">${fmt(r.impressions)}</td><td class="num">${r.kd ?? '—'}</td><td class="num ${r.trend > 0 ? 'up' : r.trend < 0 ? 'down' : ''}">${r.trend != null ? (r.trend > 0 ? '+' : '') + r.trend + '%' : '—'}</td>${two ? pc(r.pos, 'A:brand') : ''}${pc(r.pos, 'B:brand')}${comps.slice(0, 4).map(c => pc(r.pos, `B:${c}`)).join('')}</tr>`).join('')}
      </tbody></table></div></div>
    ${(k.templates || []).length ? `<div class="card"><div class="card-h"><h3>Programmatic page opportunities</h3><span class="sub">patterns with 5+ searched variants</span></div><div class="scroll"><table class="t"><thead><tr><th>Template</th><th class="num">Variants</th><th class="num">Demand</th><th>Examples</th></tr></thead><tbody>${k.templates.slice(0, 20).map(t => `<tr><td><b>${esc(t.template)}</b></td><td class="num">${t.members.length}</td><td class="num">${fmt(t.volume)}</td><td class="tiny muted">${esc(t.members.slice(0, 5).join(' · '))}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
  </div>`;
  $$('[data-c]', el).forEach(c => c.onclick = () => { S.kw.cls = c.dataset.c; keywordsView(el, d); });
  $('#kwq').onkeydown = e => { if (e.key === 'Enter') { S.kw.q = e.target.value.trim(); keywordsView(el, d); } };
  $('#kwcl').onchange = e => { S.kw.cluster = e.target.value; keywordsView(el, d); };
}

/* -------- strategy -------- */
function strategyView(el, d) {
  const st = d.strategy, tg = st.targets, L = st.llm || {};
  el.innerHTML = `<div class="stack">
    <div class="grid g3">
      <div class="kpi k1"><span>Narrative share of voice</span><b>${tg.current.sov}% → ${(tg.target || {}).sov ?? '—'}%</b><small>in ${tg.horizon_months} months · code-only baseline: ${(st.baselineTargets || {}).sov ?? '—'}%</small></div>
      ${tg.milestones.slice(0, 2).map((m, i) => `<div class="kpi ${i ? 'k3' : 'k2'}"><span>Month ${m.month}</span><b>${m.sov}% SOV</b><small>${m.est_clicks == null ? 'no click figure without Search Console' : `${tg.clicks_basis && /third-party/.test(tg.clicks_basis) ? '~' : ''}${fmt(m.est_clicks)} clicks/mo`} · ${m.share}% of your named set</small></div>`).join('')}
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Trajectory</h3><span class="sub">${esc(tg.clicks_basis || '')}</span></div>${line(tg.trajectory.map(t => `Month ${t.month}`), [{ name: d.domain, values: tg.trajectory.map(t => t.brand) }, ...(tg.leader ? [{ name: `${tg.leader.domain} today`, values: tg.trajectory.map(() => tg.leader.sov), color: '#ff9f0a', dash: true }] : [])], { unit: '%' })}</div>
      <div class="card"><div class="card-h"><h3>Where the gain comes from</h3><span class="sub">${tg.clicks_calibrated === false ? 'modelled reach by cluster, not clicks' : 'clicks/month by cluster'}</span></div>${bars(tg.clusters.slice(0, 8).map(c => c.cluster), [{ name: 'clicks/mo gained', values: tg.clusters.slice(0, 8).map(c => c.gain_clicks), color: '#10B981' }], { h: 240 })}</div>
    </div>
    ${L.rationale ? `<div class="summary-box"><div class="between"><h3>Why this combination</h3><span class="tiny muted">${esc(st.source)}</span></div><div class="lead">${esc(L.rationale)}</div></div>` : `<div class="note info">${esc(st.source)}</div>`}
    ${(L.content_plan || []).length ? `<div class="card"><div class="card-h"><h3>Pages to build or improve</h3><span class="sub">one page per search intent</span></div><div class="grid g2">${L.content_plan.map(c => `<div class="card" style="box-shadow:none;background:var(--surface-2)"><div class="between"><b style="word-break:break-all">${esc(c.page)}</b><span class="pill">${esc(c.type)}</span></div><div class="chips" style="margin:8px 0">${(c.targets || []).slice(0, 6).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div><div class="small">${esc(c.brief)}</div></div>`).join('')}</div></div>` : ''}
    <div class="card"><div class="card-h"><h3>Keyword portfolio to seed</h3><span class="sub">${st.portfolio.length} keywords</span></div><div class="scroll" style="max-height:540px"><table class="t"><thead><tr><th>Keyword</th><th>Role</th><th>Cluster</th><th class="num">Volume</th><th class="num">KD</th><th class="num">Now</th><th class="num">Best rival</th><th class="num">Target</th><th class="num">Months</th><th class="num">Gain/mo</th><th>Why</th></tr></thead><tbody>
      ${st.portfolio.map(p => `<tr><td><b>${esc(p.keyword)}</b><div class="tiny muted">${esc(p.page || p.url || (p.needs_page ? 'new page' : ''))}</div></td><td><span class="pill">${esc(p.role || '')}</span></td><td class="tiny muted">${esc(p.cluster || '')}</td><td class="num">${fmt(p.volume)}</td><td class="num">${p.kd ?? '—'}</td><td class="num">${p.current ?? '—'}</td><td class="num">${p.best_competitor ?? '—'}</td><td class="num up">${p.target}</td><td class="num">${p.months}</td><td class="num">${fmt(p.gain_clicks)}</td><td class="tiny">${esc(p.why || '')}</td></tr>`).join('')}
    </tbody></table></div></div>
    ${(L.link_plan || []).length ? `<div class="card"><div class="card-h"><h3>Link plan</h3></div><ul>${L.link_plan.map(x => `<li style="margin:4px 0">${esc(x)}</li>`).join('')}</ul></div>` : ''}
    <div class="tiny muted">${esc(tg.method)}</div>
  </div>`;
}

/* -------- work plan -------- */
async function planView(el) {
  el.innerHTML = '<div class="skeleton" style="height:200px"></div>';
  const wp = await api(`/api/runs/${S.runId}/stage/workplan`);
  const N = wp.narrative || {};
  el.innerHTML = `<div class="stack">
    ${N.overview ? `<div class="summary-box"><h3>How the plan reaches the target</h3><div class="lead">${esc(N.overview)}</div></div>` : ''}
    <div class="grid g4">${[['Tasks', wp.totals.tasks], ['Hours', fmt(wp.totals.hours)], ['Sprints', `${wp.totals.sprints} × ${wp.sprint_days} days`], ['Team split', Object.entries(wp.totals.by_owner).map(([o, h]) => `${o} ${h}h`).join(' · ')]].map(([l, v], i) => `<div class="card"><div class="muted small">${l}</div><div style="font-size:${i === 3 ? 15 : 24}px;font-weight:850;margin-top:4px">${v}</div></div>`).join('')}</div>
    ${wp.sprints.map(s => { const n = (N.sprints || []).find(x => Number(x.n) === s.n) || {}; return `<div class="card"><div class="card-h"><div><h3>Sprint ${s.n} <span class="muted small" style="font-weight:500">${s.start} → ${s.end}</span></h3>${n.goal ? `<div class="small" style="margin-top:4px"><b>Goal:</b> ${esc(n.goal)}</div>` : ''}</div><div class="row tiny">${['Dev', 'SEO', 'Content'].map(o => `<span class="pill">${o} ${Math.round(s.used[o] || 0)}h</span>`).join('')}</div></div>
      <table class="t"><tbody>${s.tasks.map(t => `<tr><td style="width:92px"><span class="sev ${t.severity}">${t.severity}</span></td><td><b>${esc(t.title)}</b>${t.part ? ' <span class="tiny muted">(continues)</span>' : ''}<div class="tiny muted">${esc(t.id)}</div></td><td style="width:90px">${t.owner}</td><td class="num" style="width:70px">${t.hours} h</td></tr>`).join('')}</tbody></table>
      ${n.kpi ? `<div class="tiny muted" style="margin-top:8px"><b>Check at sprint end:</b> ${esc(n.kpi)}</div>` : ''}</div>`; }).join('')}
    ${(N.governance || []).length ? `<div class="card"><div class="card-h"><h3>Governance</h3></div><ul>${N.governance.map(x => `<li style="margin:4px 0">${esc(x)}</li>`).join('')}</ul></div>` : ''}
  </div>`;
}

/* -------- reports -------- */
function reportsView(el) {
  const a = ((S.state || {}).assignment || {}).designer || {};
  const planner = ((S.state || {}).assignment || {}).strategy || {};
  const sp = ((S.run.dashboard || {}).workplan || {}).sprints || [];
  const PRE = [['actions', 'Action items for a timeframe', 'Give me the action items for the next 4 weeks, with owners and the expected gain'], ['health', 'SEO health synopsis', 'A one-page synopsis of how healthy our SEO is and what matters most'], ['keywords', 'Keyword listing', 'Only the keyword report: what we rank for, opportunities and narratives'], ['full', 'Full report', 'The complete report with everything']];
  const meta = x => { try { return typeof x.design === 'string' ? JSON.parse(x.design) : (x.design || {}); } catch { return {}; } };
  el.innerHTML = `<div class="stack">
    <div class="card pad-lg"><h2>Ask for a report</h2><p class="muted" style="margin:6px 0 14px">Describe the report you need. ${esc(planner.name || 'The planner')} reads your request, picks the sections and filters, and writes an opening page for it — every number still comes from this audit.</p>
      <div class="chips" style="margin-bottom:10px">${PRE.map(([k, l, t]) => `<span class="chip ${S.rq && S.rq.preset === k ? 'on' : ''}" data-pre="${k}" data-text="${esc(t)}">${esc(l)}</span>`).join('')}</div>
      <textarea class="input" id="rqText" rows="3" placeholder="e.g. Action items for November for the Dev team only · A synopsis of our SEO health for the CEO · Keywords where we are falling and how to fix them">${esc((S.rq || {}).text || '')}</textarea>
      <div class="row" style="margin-top:10px;gap:14px;flex-wrap:wrap">
        <label class="small">From <input class="input" type="date" id="rqFrom" style="width:auto" value="${esc((S.rq || {}).from || '')}"></label>
        <label class="small">To <input class="input" type="date" id="rqTo" style="width:auto" value="${esc((S.rq || {}).to || '')}"></label>
        <span class="tiny muted">${sp.length ? `work plan runs ${sp[0].start} → ${sp[sp.length - 1].end}` : ''}</span>
        <span class="row" style="gap:10px;margin-left:auto">${['pdf', 'docx', 'pptx', 'xlsx'].map(f => `<label class="small"><input type="checkbox" data-rqf="${f}" ${f === 'pdf' ? 'checked' : ''}> ${f.toUpperCase()}</label>`).join('')}</span>
        <button class="btn primary" id="rqGo">${ico('sparkle')}Build my report</button></div>
      <div id="rqOut" style="margin-top:12px"></div></div>
    <div class="card pad-lg"><h2>Download the full report</h2><p class="muted" style="margin:6px 0 18px">Designed by ${esc(a.name || 'the Report Designer')} — colour system, cover, executive summary and insight headlines. Every number comes from this audit.</p>
    <div class="export-grid">${[['docx', 'Word', 'Full report with every fix and code'], ['pdf', 'PDF', 'Print-ready, shareable'], ['xlsx', 'Excel', 'Every table, filterable'], ['pptx', 'PowerPoint', 'Presentation deck']].map(([f, n, s]) => `<div class="card export"><div class="fi ${f}">.${f.toUpperCase()}</div><b>${n}</b><div class="small muted">${s}</div><button class="btn primary sm" style="margin-top:8px" data-f="${f}">${ico('download')}Download</button><div class="tiny muted" id="ex-${f}"></div></div>`).join('')}</div>
    <label class="small row" style="margin-top:14px"><input type="checkbox" id="redesign"> Ask the designer for a fresh look</label></div>
    <div class="card"><div class="card-h"><h3>Generated files</h3><span class="row" style="gap:8px">${S.run.reportFolder ? `<span class="tiny muted" title="${esc(S.run.reportFolder.path)}">${esc(S.run.run.brief.brand)} / ${esc(S.run.reportFolder.label)}</span>` : ''}<a class="btn sm ghost" href="#/reports">${ico('file')}All reports</a><button class="btn sm ghost" id="revealDir">${ico('ext')}Show in Finder</button></span></div>${(S.run.exports || []).map(x => { const m = meta(x); return `<div class="between" style="padding:8px 0;border-bottom:1px solid var(--line-2)"><div><a href="/api/exports/file/${x.id}" class="row" style="text-decoration:none">${ico('file')}${esc(x.file)}</a>${m.title ? `<div class="tiny muted" style="margin-left:26px">${esc(m.title)}${m.request ? ` — “${esc(String(m.request).slice(0, 120))}”` : ''}</div>` : ''}</div><span class="tiny muted">${Math.round(x.bytes / 1024)} KB · ${esc(x.at)}</span></div>`; }).join('') || '<div class="muted small">None yet.</div>'}</div></div>`;
  $$('[data-pre]', el).forEach(c => c.onclick = () => { S.rq = { ...(S.rq || {}), preset: c.dataset.pre, text: c.dataset.text }; $('#rqText').value = c.dataset.text; $$('[data-pre]', el).forEach(x => x.classList.toggle('on', x === c));
    if (c.dataset.pre === 'actions' && !$('#rqFrom').value) { const t = new Date(); $('#rqFrom').value = t.toISOString().slice(0, 10); $('#rqTo').value = new Date(t.getTime() + 28 * 864e5).toISOString().slice(0, 10); } });
  $('#rqText').addEventListener('focus', () => engHold('report request'), { once: true });
  $('#rqGo').onclick = async () => {
    engHold('report request');
    const b = $('#rqGo'), out = $('#rqOut');
    const body = { text: $('#rqText').value.trim(), preset: (S.rq || {}).preset || null, from: $('#rqFrom').value || null, to: $('#rqTo').value || null, formats: $$('[data-rqf]', el).filter(x => x.checked).map(x => x.dataset.rqf) };
    S.rq = { ...body };
    if (!body.text && !body.preset) { toast('Describe the report you want, or pick a preset'); return; }
    if (!body.formats.length) body.formats = ['pdf'];
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Planning and building…'; out.innerHTML = '<div class="tiny muted">The planner is reading your request; each format takes 10–60 seconds.</div>';
    try {
      const r = await api(`/api/runs/${S.runId}/report-request`, { method: 'POST', body });
      const F = r.plan.filters || {}, scope = [F.from || F.to ? `${F.from || '…'} → ${F.to || '…'}` : '', (F.severity || []).join(', '), (F.owners || []).join(', '), (F.keyword_classes || []).join(', '), (F.narratives || []).join(', '), F.include_branded === false ? 'non-branded only' : ''].filter(Boolean);
      out.innerHTML = `<div class="note info small"><b>${esc(r.plan.title)}</b>${r.plan.understood ? ` — ${esc(r.plan.understood)}` : ''}<br>Sections: ${r.plan.sections.map(esc).join(' · ')}${scope.length ? `<br>Scope: ${esc(scope.join(' · '))}` : ''}${r.plan.planner ? `<br><span class="tiny muted">planned by ${esc(r.plan.planner)}</span>` : ''}${r.plan.note ? `<br><span class="tiny muted">${esc(r.plan.note)}</span>` : ''}</div>
        <div class="chips" style="margin-top:8px">${r.files.map(f => `<a class="chip" href="${f.url}">${ico('download')}${f.format.toUpperCase()} · ${Math.round(f.bytes / 1024)} KB</a>`).join('')}</div>`;
      toast(`Saved in ${S.run.run.brief.brand} / ${r.version}`);
      S.run = await api(`/api/runs/${S.runId}`);
    } catch (e) { out.innerHTML = `<div class="note small">${esc(e.message)}</div>`; }
    b.disabled = false; b.innerHTML = `${ico('sparkle')}Build my report`;
  };
  if ($('#revealDir')) $('#revealDir').onclick = async () => { const r = await api(`/api/runs/${S.runId}/reveal`, { method: 'POST' }); toast(`Opened ${r.folder.split('/exports/').pop()}`); };
  $$('[data-f]', el).forEach(b => b.onclick = async () => {
    const f = b.dataset.f;
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Designing…'; $(`#ex-${f}`).textContent = 'usually 20–90 seconds';
    try {
      const r = await api(`/api/runs/${S.runId}/export`, { method: 'POST', body: { format: f, redesign: $('#redesign').checked } });
      $(`#ex-${f}`).textContent = `${Math.round(r.bytes / 1024)} KB · ready`;
      location.href = r.url;
      S.run = await api(`/api/runs/${S.runId}`);
      toast(`Saved in ${S.run.run.brief.brand} / ${r.version}`);
      return reportsView(el);
    } catch (e) { $(`#ex-${f}`).textContent = e.message; }
    b.disabled = false; b.innerHTML = `${ico('download')}Download`;
  });
}

/* ================================ news ================================ */
const CAT_LABEL = { algorithm_update: 'Algorithm update', ranking_factors: 'Ranking factors', ai_search: 'AI search', technical: 'Technical', content: 'Content', links: 'Links', local: 'Local', ecommerce: 'E-commerce', serp_features: 'SERP features', measurement: 'Measurement', spam_policy: 'Spam & policy', tools: 'Tools', industry: 'Industry' };
function ncard(r, { compact = false } = {}) {
  const b = r.brief || {};
  return `<div class="ncard ${r.algo ? 'algo' : ''} ${compact ? 'compact' : ''}">
    <div class="meta"><span class="imp ${b.impact || 'low'}">${esc(b.impact || 'low')}</span><span class="cat">${esc(CAT_LABEL[r.category] || r.category || 'news')}</span>${b.confirmed_by && b.confirmed_by !== 'none' ? `<span class="conf">confirmed by ${esc(b.confirmed_by)}</span>` : ''}</div>
    <h4><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(b.headline || r.title)}</a></h4>
    <div class="meta"><img src="${fav(r.url)}" width="14" height="14" style="border-radius:3px" alt="">${esc(r.source)} · ${esc((r.published || r.fetched_at || '').slice(0, 10))}</div>
    ${b.summary ? `<div class="sum">${esc(b.summary)}</div>` : ''}
    ${!compact && (b.takeaways || []).length ? `<ul>${b.takeaways.slice(0, 4).map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${(b.actions || []).length ? `<div class="small" style="margin-top:2px"><b>What to do</b></div><ul class="act">${b.actions.slice(0, compact ? 2 : 4).map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
  </div>`;
}
async function newsPanel(el, d, { compact = false } = {}) {
  if (!el) return;
  el.innerHTML = '<div class="card"><div class="skeleton" style="height:140px"></div></div>';
  let j; try { j = await api('/api/intel?limit=60'); } catch { el.innerHTML = ''; return; }
  const items = j.items || [], algo = items.filter(r => r.algo), st = j.status;
  const weak = d ? Object.entries(d.scores).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1]).slice(0, 3).map(([k]) => k) : [];
  const IMP = { high: 3, medium: 2, low: 1 };
  const relevant = d ? items.filter(r => !r.algo && (r.audits || []).some(a => weak.includes(a)) && !['tools', 'industry'].includes(r.category))
    .map(r => ({ r, s: (r.audits || []).filter(a => weak.includes(a)).length * 2 + (IMP[(r.brief || {}).impact] || 0) })).sort((a, b) => b.s - a.s).map(x => x.r) : [];
  const list = (d && relevant.length ? relevant : items.filter(r => !r.algo)).slice(0, compact ? 2 : 6);
  el.innerHTML = `<div class="card"><div class="card-h"><h3>${ico('news')} What's new in SEO</h3><span class="sub">${st.running ? '<span class="spin"></span> refreshing' : st.last ? `updated ${ago(st.last.at)}` : ''} · <a href="#/news">all news</a></span></div>
    ${algo[0] ? `<div class="algo-ribbon" style="margin-bottom:12px"><span style="font-size:20px">⚡</span><div><b>${esc(algo[0].brief.update_name || algo[0].brief.headline || algo[0].title)}</b> <span class="muted small">· ${esc(algo[0].source)} · ${esc((algo[0].published || '').slice(0, 10))}${algo[0].brief.rollout && algo[0].brief.rollout.status ? ` · ${esc(algo[0].brief.rollout.status)}` : ''}</span><div class="small">${esc((algo[0].brief.takeaways || [])[0] || '')}</div></div></div>` : ''}
    ${d && relevant.length ? `<div class="small muted" style="margin-bottom:8px">Relevant to ${esc(d.brand)}'s weakest areas: <b>${weak.map(k => AUDITS[k]).join(', ')}</b></div>` : ''}
    <div class="news-grid" style="grid-template-columns:repeat(auto-fill,minmax(${compact ? 240 : 300}px,1fr))">${list.map(r => ncard(r, { compact: true })).join('') || '<div class="muted small">No news yet — it refreshes automatically.</div>'}</div></div>`;
}
async function newsPage() {
  crumb(`${ico('news')}<span>SEO News</span>`, `<button class="btn primary" id="nRef">${ico('refresh')}Refresh now</button>`);
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:300px"></div></div>';
  const qs = new URLSearchParams({ category: S.news.cat, q: S.news.q, limit: 150 });
  const [j, al] = await Promise.all([api(`/api/intel?${qs}`), api('/api/intel?algo=1&limit=20')]);
  const st = j.status;
  view().innerHTML = `<div class="page stack">
    <div class="between"><div><h1>SEO News & algorithm watch</h1><div class="muted" style="margin-top:4px">Selenium reads ${st.sources.length} sources · ${esc(st.model.name)} briefs every new article · refreshed every ${st.every_hours} h${st.last ? ` · last ${ago(st.last.at)}` : ''}</div></div>
      ${st.running ? `<span class="pill running"><span class="spin"></span>${esc(st.progress)}</span>` : ''}</div>
    ${al.items.length ? `<div class="card"><div class="card-h"><h3>⚡ Google updates timeline</h3><span class="sub">official, from Google Search Status</span></div><div class="algo-strip">${al.items.map(r => `<div class="algo-card"><b>${esc(r.brief.update_name || r.brief.headline || r.title)}</b><div class="st">${esc((r.published || '').slice(0, 10))}${r.brief.rollout && r.brief.rollout.status ? ` · ${esc(r.brief.rollout.status)}` : ''}</div>${esc(((r.brief.takeaways || [])[0] || r.brief.summary || '').slice(0, 180))}</div>`).join('')}</div></div>` : ''}
    <div class="row"><span class="chip ${!S.news.cat ? 'on' : ''}" data-nc="">All <b>${st.total}</b></span>${Object.entries(CAT_LABEL).filter(([k]) => st.counts[k]).map(([k, v]) => `<span class="chip ${S.news.cat === k ? 'on' : ''}" data-nc="${k}">${v} <b>${st.counts[k]}</b></span>`).join('')}</div>
    <input class="input" id="nQ" placeholder="Search the news — e.g. core update, AI Overviews, INP, schema (Enter)" value="${esc(S.news.q)}">
    <div class="news-grid">${j.items.map(r => ncard(r)).join('') || '<div class="card empty">Nothing yet — press Refresh now.</div>'}</div>
    ${st.last && st.last.health ? `<details class="card"><summary class="small" style="cursor:pointer"><b>Sources</b> <span class="muted">— status of each publication on the last refresh</span></summary><div class="chips" style="margin-top:12px">${Object.entries(st.last.health).map(([n, h]) => `<span class="chip" title="${esc(h.error || h.fallback || '')}"><span class="dot ${h.ok || /apify: \+?[1-9]/.test(h.fallback || '') ? 'ok' : 'bad'}"></span>${esc(n)}${h.ok ? ` · ${h.new} new` : ' · blocked'}</span>`).join('')}</div></details>` : ''}
  </div>`;
  $$('[data-nc]').forEach(c => c.onclick = () => { S.news.cat = c.dataset.nc; newsPage(); });
  $('#nQ').onkeydown = e => { if (e.key === 'Enter') { S.news.q = e.target.value.trim(); newsPage(); } };
  $('#nRef').onclick = async () => { await api('/api/intel/refresh', { method: 'POST' }); toast('Fetching the latest SEO news…'); setTimeout(newsPage, 1500); };
  if (st.running) { clearTimeout(S.nt); S.nt = setTimeout(() => { if (location.hash.startsWith('#/news')) newsPage(); }, 6000); }
}

/* ================================ settings ================================ */
async function settingsPage() {
  crumb(`${ico('gear')}<span>Settings</span>`, '');
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:300px"></div></div>';
  S.state = await api('/api/state');
  const st = S.state, test = st.lastTest || {}, o = st.options;
  const models = await api('/api/models');
  const eng = await api('/api/engine/admin'); eng.cfg = eng.cfg || {};
  const tn = { anthropic_key: 'anthropic', apify_token: 'apify', windsor_api_key: 'windsor', dfs_api_key: 'dataforseo', ahrefs_api_key: 'ahrefs', semrush_key: 'semrush', psi_key: 'pagespeed' };
  const groups = {}; for (const k of st.keys) (groups[k.group] = groups[k.group] || []).push(k);
  const working = Object.values(test).filter(t => t.ok).length;
  view().innerHTML = `<div class="page stack">
    <div class="between"><div><h1>Settings</h1><div class="muted" style="margin-top:4px">Connections, run size and which AI model does what.</div></div>
      <div class="row"><button class="btn soft" id="sImport">${ico('sparkle')}Import keys from my other apps</button><button class="btn" id="sTest">${ico('refresh')}Test connections</button></div></div>
    <div id="sImp"></div>
    <div id="sGoogle"></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Connections</h3><span class="sub">${st.lastTest ? `${working} of ${Object.keys(test).length} working` : 'press Test connections'}</span></div>
        ${Object.entries(groups).map(([g, ks]) => `<div class="tiny muted" style="text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin:14px 0 2px">${esc(g)}</div>${ks.map(k => { const t = test[tn[k.name]]; return `<div class="krow"><div><div class="lbl"><span class="dot ${t ? (t.ok ? 'ok' : 'bad') : ''}"></span>${esc(k.label)}</div><div class="src">${k.set ? `connected · ${esc(k.source)} · ${esc(k.preview)}` : 'not set'}</div></div><input class="input" data-key="${k.name}" type="${k.secret ? 'password' : 'text'}" autocomplete="new-password" placeholder="${k.set ? 'leave blank to keep' : esc(k.hint || 'paste here')}">${t ? `<div class="det ${t.ok ? '' : 'down'}">${esc(t.detail)}</div>` : ''}</div>`; }).join('')}`).join('')}
        <div class="row" style="margin-top:14px"><button class="btn primary" id="sSave">${ico('check')}Save & test</button></div></div>
      <div class="stack">
        <div class="card"><div class="card-h"><h3>Run size & team capacity</h3></div>
          ${[['max_pages', 'Pages to crawl on your site (0 = the whole site)'], ['competitor_pages', 'Pages per competitor'], ['render_pages', 'Pages rendered in Chrome'], ['tracked_cap', 'Keywords ranked for share of voice'], ['portfolio_size', 'Strategy portfolio size'], ['target_horizon', 'Target horizon (months, 0 = AI decides)'], ['cap_dev', 'Dev hours per sprint'], ['cap_seo', 'SEO hours per sprint'], ['cap_content', 'Content hours per sprint'], ['sprint_days', 'Sprint length (days)'], ['intel_hours', 'SEO News refresh (hours)'], ['reports_dir', 'Reports folder (blank = ~/Downloads/SEOAudit++ Reports)'], ['rank_tracking', 'Daily rank tracking for audited brands (on / off)']].map(([k, l]) => `<div class="krow"><div class="lbl">${l}</div><input class="input" data-opt="${k}" value="${esc(o[k])}"></div>`).join('')}
          <div class="krow"><div class="lbl">Browser search fallback</div><select class="select" data-opt="selenium_serp"><option ${o.selenium_serp === 'on' ? 'selected' : ''} value="on">On — only when no search API answers</option><option ${o.selenium_serp === 'off' ? 'selected' : ''} value="off">Off</option></select></div>
          <div class="krow"><div class="lbl">Reuse recent pages in the crawl</div><select class="select" data-opt="crawl_reuse"><option ${o.crawl_reuse !== 'on' ? 'selected' : ''} value="off">Off — every page is fetched on the audit day</option><option ${o.crawl_reuse === 'on' ? 'selected' : ''} value="on">On — pages up to 7 days old are reused (faster, not current)</option></select></div>
          <div class="row" style="margin-top:12px"><button class="btn primary" id="sOpts">${ico('check')}Save</button><span class="tiny muted">Python harness: ${st.python.ok ? `${st.python.arch} · Selenium ${st.python.selenium} · Scrapy ${st.python.scrapy}` : esc(st.python.error)}</span></div></div>
        <div class="card"><div class="card-h"><h3>AI engine</h3><span class="sub">asleep until needed · ${esc(eng.label)} · ${esc(eng.where)}</span></div>
          <div class="krow"><div class="lbl">Wake when someone opens the app</div><select class="select" data-eng="engine_wake_on_login"><option value="off" ${eng.settings.wake_on_login !== 'on' ? 'selected' : ''}>Off — wake only for audits and AI features</option><option value="on" ${eng.settings.wake_on_login === 'on' ? 'selected' : ''}>On</option></select></div>
          <div class="krow"><div class="lbl">Where it runs</div><select class="select" data-eng="engine_provider">${Object.entries(eng.providers).map(([k, l]) => `<option value="${k}" ${eng.provider === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
          <div class="krow"><div class="lbl">Backup GPU if the primary does not start</div><select class="select" data-eng="engine_fallback_provider"><option value="">None</option>${Object.entries(eng.providers).filter(([k]) => k !== eng.provider && k !== 'local').map(([k, l]) => `<option value="${k}" ${eng.cfg.engine_fallback_provider === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
          ${eng.provider === 'runpod' || eng.cfg.engine_fallback_provider === 'runpod' ? `<div class="krow"><div class="lbl">RunPod serverless endpoint id</div><input class="input" data-eng="engine_runpod_endpoint_id" value="${esc(eng.cfg.engine_runpod_endpoint_id || '')}"></div><div class="krow"><div class="lbl">RunPod served model name</div><input class="input" data-eng="engine_runpod_model" value="${esc(eng.cfg.engine_runpod_model || '')}"></div>` : ''}
          ${eng.provider === 'e2e' || eng.cfg.engine_fallback_provider === 'e2e' ? `<div class="krow"><div class="lbl">TIR endpoint root URL</div><input class="input" data-eng="engine_e2e_url" placeholder="https://infer.e2enetworks.net/project/p-…/endpoint/is-…" value="${esc(eng.cfg.engine_e2e_url || '')}"></div>
            <div class="krow"><div class="lbl">Served model name</div><input class="input" data-eng="engine_e2e_model" placeholder="as listed by the endpoint's /v1/models" value="${esc(eng.cfg.engine_e2e_model || '')}"></div>
            <div class="krow"><div class="lbl">Endpoint token</div><input class="input" data-eng="e2e_tir_token" type="password" autocomplete="new-password" placeholder="leave blank to keep"></div>
            <div class="krow"><div class="lbl">TIR idle timeout (seconds, billed)</div><input class="input" data-eng="engine_e2e_idle_s" value="${esc(eng.cfg.engine_e2e_idle_s || '300')}"></div>
            <div class="krow"><div class="lbl">TIR billing rounding (check your invoice)</div><select class="select" data-eng="engine_e2e_billing">${['minute', 'hour'].map(v => `<option ${eng.cfg.engine_e2e_billing === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>` : ''}
          ${eng.provider === 'remote' ? `<div class="krow"><div class="lbl">GPU server address (private)</div><input class="input" data-eng="engine_remote_url" value="${esc(eng.cfg.engine_remote_url || '')}"></div>` : ''}
          ${[['engine_idle_min', 'Sleep after idle (minutes)', eng.settings.idle_min], ['engine_max_session_h', 'Ask to confirm after (hours)', eng.settings.max_session_h], ['engine_cap_daily_usd', 'Daily AI budget (USD, 0 = none)', eng.settings.cap_daily_usd], ['engine_cap_monthly_usd', 'Monthly AI budget (USD, 0 = none)', eng.settings.cap_monthly_usd], ['engine_batch_hour_ist', 'Nightly AI batch (hour, IST)', eng.settings.batch_hour_ist], [`engine_rate_${eng.provider}`, 'GPU rate (USD per hour)', eng.settings.rate]].map(([k, l, v]) => `<div class="krow"><div class="lbl">${l}</div><input class="input" data-eng="${k}" value="${esc(v)}"></div>`).join('')}
          <div class="tiny muted" style="text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin:14px 0 2px">Models per role (admin)</div>
          ${Object.entries(eng.models).map(([r, m]) => `<div class="krow"><div class="lbl">${esc(eng.roles[r])}</div><input class="input" data-eng="engine_model_${r}" value="${esc(m)}"></div>`).join('')}
          <details style="margin-top:12px"${eng.layout === 'multi' ? ' open' : ''}><summary class="small" style="cursor:pointer"><b>GPU layout — several models, one per kind of work</b> · ${eng.endpoints.filter(e => !e.internal).length} endpoint(s)</summary>
            <table class="t" style="margin-top:8px"><thead><tr><th>Tier</th><th>Where</th><th>Model</th><th>Roles</th><th>State</th></tr></thead><tbody>${eng.endpoints.map(e => `<tr><td>${esc(e.tier || e.id)}${e.backupOnly ? ' <span class="tiny muted">(backup)</span>' : ''}${e.fallback ? `<div class="tiny muted">fails over to ${esc(e.fallback)}</div>` : ''}</td><td class="small">${esc(e.label)}${e.gpu ? `<div class="tiny muted">${esc(e.gpu)}</div>` : ''}</td><td class="small">${esc(e.model || (e.provider === 'local' ? 'per role' : '—'))}</td><td class="small">${esc(e.roles.join(', ') || '—')}</td><td class="small">${esc(e.state)}${e.error ? `<div class="tiny" style="color:var(--bad)">${esc(e.error)}</div>` : ''}</td></tr>`).join('')}</tbody></table>
            ${['fast', 'analyst', 'strategist'].map(r => `<div class="krow"><div class="lbl">${esc(eng.roles[r])} runs on</div><select class="select" data-eng="engine_role_${r}">${eng.endpoints.filter(e => !e.backupOnly).map(e => `<option value="${esc(e.id)}" ${eng.role_endpoint[r] === e.id ? 'selected' : ''}>${esc(e.tier || e.id)}</option>`).join('')}</select></div>`).join('')}
            <div class="tiny muted" style="margin:8px 0 4px">Layout (JSON list of endpoints: id, tier, provider local|e2e|runpod|remote, url or endpoint_id, model, token_key, gpu, rate, tail_s, idle_min, fallback)</div>
            <textarea class="input" data-eng="engine_endpoints" rows="9" style="font-family:ui-monospace,monospace;font-size:11.5px;width:100%">${esc(eng.cfg.engine_endpoints || '')}</textarea>
            <div class="row" style="margin-top:8px"><button class="btn ghost" id="sLayout">Fill the recommended SEO++-parity layout</button><span class="tiny muted">then paste your endpoint URLs / ids and tokens</span></div>
          </details>
          <div class="row" style="margin-top:12px"><button class="btn primary" id="sEng">${ico('check')}Save engine settings</button><button class="btn ghost" id="sEngWake">${ico('play')}Wake now</button><button class="btn ghost" id="sEngBatch">Run nightly batch now</button></div>
          ${eng.compare ? `<div class="tiny muted" style="text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin:14px 0 4px">Which GPU is cheaper for your real usage (30 days)</div>
            <table class="t"><thead><tr><th>Provider</th><th>Billed hours</th><th>Cost</th><th>Data</th></tr></thead><tbody>${eng.compare.providers.map(p => `<tr><td>${p.key === eng.compare.cheapest ? '<b>' : ''}${esc(p.name)}${p.key === eng.compare.cheapest ? ' · cheapest</b>' : ''}<div class="tiny muted">$${p.rate}/h · ${p.tail}s billed idle · ~${p.cold}s start · per ${esc(p.round)}</div></td><td>${p.billed_hours}</td><td>$${p.usd_30d} · ₹${fmt(p.inr_30d)}</td><td class="small">${esc(p.region)}<div class="tiny muted">${esc(p.invoice)}</div></td></tr>`).join('')}</tbody></table>
            <div class="tiny muted">${esc(eng.compare.assumptions)}</div>` : ''}
          <div class="tiny muted" style="margin-top:10px">Spend: today $${eng.spend.today} of ${eng.spend.daily_cap ? '$' + eng.spend.daily_cap : 'no cap'} · this month $${eng.spend.month} of ${eng.spend.monthly_cap ? '$' + eng.spend.monthly_cap : 'no cap'} · ${eng.sessions.length} recent sessions${eng.sessions[0] ? ` · last: ${Math.round(eng.sessions[0].seconds || 0)} s, ${esc(eng.sessions[0].end_reason || 'running')}` : ''}</div></div>
        <div class="card"><div class="card-h"><h3>AI capabilities</h3><span class="sub">which engine runs each agent · bulk work on the AI engine, client-facing synthesis on Claude</span></div>
          ${Object.entries(st.agents).map(([k, a]) => `<div class="mrow"><div><b>${esc(a.label)}</b><div class="tiny muted">${esc(models.assignment[k].name)} · ${esc(models.assignment[k].source || '')}${models.assignment[k].fallback ? ` · fallback: ${esc(models.assignment[k].fallback)}` : ''}</div></div><select class="select" data-model="${k}"><option value="">Default (${esc(models.assignment[k].name)})</option>${(models.options[k] || []).map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></div>`).join('')}
          <div class="krow" style="margin-top:12px"><div class="lbl">Independent reviewer (checks every AI write-up)</div><select class="select" id="sReviewer"><option value="claude-sonnet-5-5">Claude Sonnet 5.5</option><option value="claude-opus-5-5">Claude Opus 5.5 — strongest</option><option value="off">Off (one model only — not recommended)</option></select></div>
          <div class="row" style="margin-top:12px"><button class="btn" id="sModels">Save capability choices</button></div>
          <div class="tiny muted" style="text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin:16px 0 4px">Quality parity with SEO++</div>
          <div class="small muted">Each agent's output is compared with SEO++'s for the same brand — measured in code and judged blind by Claude. An agent below SEO++ runs on Claude until it passes.</div>
          <div class="row" style="margin-top:8px"><label class="small">SEOAudit++ run <input class="input" id="pRun" style="width:70px" value="${esc((st.runs.find(r => r.status === 'done') || {}).id || '')}"></label><label class="small">SEO++ run <input class="input" id="pSeo" style="width:70px" placeholder="e.g. 9"></label><button class="btn" id="pGo">${ico('play')}Run parity test</button>
            <select class="select" data-eng-par="parity_enforce"><option value="on">Gate on — agents below SEO++ use Claude</option><option value="off">Gate off (report only)</option></select></div>
          <div id="pOut"></div></div>
      </div></div><div id="setExtra" class="stack" style="margin-top:18px"></div></div>`;
  if (window.MODVIEWS && window.MODVIEWS.settingsExtra) window.MODVIEWS.settingsExtra($('#setExtra'));
  googleCard($('#sGoogle'), st);
  const gq = S.hashQuery || new URLSearchParams();
  if (gq.get('google') === 'ok') toast(`Google connected${gq.get('email') ? ` — ${gq.get('email')}` : ''}${gq.get('missing') ? `. Not granted: ${gq.get('missing')} — sign in again and tick it.` : ''}`, 7000);
  if (gq.get('google') === 'error') toast(gq.get('msg') || 'Google sign-in did not complete', 8000);
  if (gq.get('google')) history.replaceState(null, '', '#/settings');
  $('#sSave').onclick = async () => { const body = {}; $$('[data-key]').forEach(i => { if (i.value.trim()) body[i.dataset.key] = i.value.trim(); }); try { await api('/api/settings', { method: 'POST', body }); toast('Saved — testing…'); await api('/api/connectors/test'); settingsPage(); } catch (e) { toast(e.message, 6000); } };
  $('#sTest').onclick = async () => { $('#sTest').innerHTML = '<span class="spin"></span>Testing…'; await api('/api/connectors/test'); settingsPage(); };
  $('#sImport').onclick = async () => {
    $('#sImport').innerHTML = '<span class="spin"></span>Importing…'; $('#sImp').innerHTML = '<div class="note info">Reading copies of your other apps\' settings and live-testing each key…</div>';
    try { const r = await api('/api/settings/import-siblings', { method: 'POST' }); $('#sImp').innerHTML = `<div class="note info">${Object.entries(r.results).map(([k, v]) => `<div>${v.imported ? '✅' : '·'} <b>${esc(k)}</b> — ${v.imported ? `imported (${esc(v.tested || '')})` : esc(v.reason)}</div>`).join('')}</div>`; setTimeout(settingsPage, 3500); }
    catch (e) { toast(e.message); }
  };
  $('#sOpts').onclick = async () => { const body = {}; $$('[data-opt]').forEach(i => body[i.dataset.opt] = i.value); await api('/api/settings', { method: 'POST', body }); toast('Saved'); };
  api('/api/parity').then(r => { const last = {}; for (const h of r.history) if (!last[h.agent]) last[h.agent] = h; const rows = Object.values(last);
    if (rows.length) $('#pOut').innerHTML = `<table class="t" style="margin-top:8px"><thead><tr><th>Agent</th><th>vs SEO++</th><th>Coverage</th><th>Judge</th><th></th></tr></thead><tbody>${rows.map(h => `<tr><td>${esc(h.agent)}<div class="tiny muted">${esc(h.tier || '')}</div></td><td>${h.score_pct}%</td><td class="small">${h.ours.coverage_pct}% vs ${h.theirs.coverage_pct}%</td><td class="small">${esc(h.judge.better || '')}<div class="tiny muted">${esc(h.judge.why || '')}</div></td><td>${h.passed ? '<span class="pill good">passes</span>' : '<span class="pill bad">below — uses Claude</span>'}</td></tr>`).join('')}</tbody></table>`; }).catch(() => {});
  const pe = $('[data-eng-par="parity_enforce"]'); if (pe) { pe.value = (st.options && st.options.parity_enforce) || 'on'; pe.onchange = async () => { await api('/api/engine/settings', { method: 'POST', body: { parity_enforce: pe.value } }); toast('Saved'); }; }
  $('#pGo').onclick = async () => { const run_id = Number($('#pRun').value), seopp_run_id = Number($('#pSeo').value); if (!run_id || !seopp_run_id) return toast('Enter both run numbers'); $('#pGo').innerHTML = '<span class="spin"></span>Comparing with SEO++…'; try { await api('/api/parity', { method: 'POST', body: { run_id, seopp_run_id } }); } catch (e) { toast(e.message, 6000); } settingsPage(); };
  api('/api/engine/admin').then(a => { const v = (a.cfg && a.cfg.review_mode === 'off') ? 'off' : ((a.cfg && a.cfg.review_model) || 'claude-sonnet-5-5'); if ($('#sReviewer')) $('#sReviewer').value = v; }).catch(() => {});
  if ($('#sReviewer')) $('#sReviewer').onchange = async e => { const v = e.target.value; await api('/api/engine/settings', { method: 'POST', body: v === 'off' ? { review_mode: 'off' } : { review_mode: 'on', review_model: v } }); toast('Reviewer saved'); };
  $('#sModels').onclick = async () => { const body = {}; $$('[data-model]').forEach(s => { if (s.value) body[s.dataset.model] = s.value; }); try { await api('/api/models', { method: 'POST', body }); toast('Saved'); settingsPage(); } catch (e) { toast(e.message); } };
  $('#sEng').onclick = async () => { const body = {}; $$('[data-eng]').forEach(i => { if (i.dataset.eng !== 'e2e_tir_token' || i.value.trim()) body[i.dataset.eng] = i.value; }); try { await api('/api/engine/settings', { method: 'POST', body }); toast('Engine settings saved'); settingsPage(); } catch (e) { toast(e.message); } };
  $('#sLayout').onclick = () => {
    $('[data-eng="engine_endpoints"]').value = JSON.stringify([
      { id: 'fast', tier: 'Fast tier', provider: 'e2e', gpu: '1× L40S 48 GB (vLLM, --quantization fp8)', url: 'https://infer.e2enetworks.net/project/<p-…>/endpoint/<is-…>', model: 'Qwen/Qwen3.8-27B', token_key: 'e2e_tir_token', rate: 1.22, tail_s: 300, idle_min: 10, fallback: 'fast-backup' },
      { id: 'large', tier: 'Large tier', provider: 'e2e', gpu: '8× H100 80 GB (vLLM, FP8 weights)', url: 'https://infer.e2enetworks.net/project/<p-…>/endpoint/<is-…>', model: 'zai-org/GLM-5.3-Flash', token_key: 'e2e_tir_token', rate: 36, tail_s: 300, idle_min: 10, coldstart_s: 1800, fallback: 'large-backup' },
      { id: 'fast-backup', tier: 'Fast backup', provider: 'runpod', backupOnly: true, gpu: '48 GB Flex worker', endpoint_id: '<runpod endpoint id>', model: 'Qwen/Qwen3.8-27B', token_key: 'runpod_key', rate: 1.75, tail_s: 5 },
      { id: 'large-backup', tier: 'Large backup', provider: 'runpod', backupOnly: true, gpu: '8× H100 Flex', endpoint_id: '<runpod endpoint id>', model: 'zai-org/GLM-5.3-Flash', token_key: 'runpod_key', rate: 34, tail_s: 5 }
    ], null, 2);
    $('[data-eng="engine_role_fast"]') && ($('[data-eng="engine_role_fast"]').value = 'fast');
    toast('Recommended layout filled — add your URLs, ids and tokens, set the role tiers, then Save.', 6000);
  };
  $('#sEngWake').onclick = async () => { engPill(await api('/api/engine/wake', { method: 'POST' })); toast('Waking the AI engine — it sleeps again when idle'); };
  $('#sEngBatch').onclick = async () => { const r = await api('/api/engine/batch', { method: 'POST' }); toast(`Nightly batch ran ${r.ran || 0} job(s)`); };
}



/* -------- Settings → Google & first-party data -------- */
async function googleCard(el, st) {
  if (!el) return;
  let g; try { g = await api('/api/google/status'); } catch (e) { el.innerHTML = ''; return; }
  const has = f => g.accounts.some(a => a[f]);
  const bing = (st.keys || []).find(k => k.name === 'bing_wmt_key');
  const tile = (acc, letter, title, on, text, btn) => `<div class="conn ${on ? 'on' : ''}" style="--acc:${acc}"><div class="ct"><i>${letter}</i>${title}<span class="grow" style="flex:1"></span><span class="pill ${on ? 'good' : ''}">${on ? 'Connected' : 'Not connected'}</span></div><p>${text}</p>${btn || ''}</div>`;
  el.innerHTML = `<div class="card"><div class="card-h"><div><h3>Google & first-party data</h3><div class="sub">One read-only Google sign-in per client — passwords are typed on Google's page, never here.</div></div>
      ${g.ready ? `<button class="btn primary" data-gsign="base">${ico('globe')}Sign in with Google</button>` : ''}</div>
    ${g.ready ? '' : `<div class="note info" style="margin-bottom:14px"><b>One-time setup:</b> in Google Cloud create an OAuth client (type <i>Web application</i>) with the redirect URI <code>${esc(g.redirect_uri)}</code>, enable the Search Console API and BigQuery API (plus the three Business Profile APIs and the Merchant API if you use them), then paste its Client ID and secret in <b>Connections → First-party data</b> below and press Save.</div>`}
    <div class="conn-grid">
      ${tile('var(--c-blue)', 'S', 'Search Console API', has('search_console'), 'Query, page and date data straight from Google — replaces Windsor whenever a login can read the property.')}
      ${tile('var(--c-indigo)', 'U', 'URL Inspection', has('search_console'), "Google's own view of up to 200 priority URLs per audit: indexed or not, chosen canonical, last crawl, rich results. 2,000/day quota tracked.")}
      ${tile('var(--c-teal)', 'B', 'BigQuery bulk export', !!(g.bigquery.project && has('bigquery')), 'The complete, unsampled Search Console export — used for every date range it covers.', `<div class="row"><input class="input" id="bqP" placeholder="GCP project id" value="${esc(g.bigquery.project)}" style="flex:1;min-width:120px"><input class="input" id="bqD" placeholder="dataset" value="${esc(g.bigquery.dataset)}" style="width:130px"></div><div class="row"><input class="input" id="bqL" placeholder="location (optional, e.g. US)" value="${esc(g.bigquery.location)}" style="flex:1"><button class="btn sm" id="bqSave">Save & test</button></div>`)}
      ${tile('var(--c-green)', 'G', 'Business Profile', has('business_profile'), 'Locations, searches, calls, directions, reviews and reply rate — the owner view for the Business-listings audit.', g.ready ? `<button class="btn soft sm" data-gsign="gbp">Connect Business Profile</button>` : '')}
      ${tile('var(--c-orange)', 'M', 'Merchant Center', has('merchant_center'), "Products, Google's disapprovals and item issues with their fixes, free-listing performance — for the Merchant audit.", g.ready ? `<button class="btn soft sm" data-gsign="merchant">Connect Merchant Center</button>` : '')}
      ${tile('var(--c-cyan)', 'b', 'Bing Webmaster Tools', !!(bing && bing.set), 'Bing clicks and impressions by query and day (Bing also feeds AI search). Add the API key under Connections.')}
    </div>
    ${g.accounts.length ? `<h4 style="margin:18px 0 8px">Google logins</h4>${g.accounts.map(a => `<div class="acct"><span class="av">${esc((a.email || '?')[0].toUpperCase())}</span><div style="min-width:0;flex:1"><b>${esc(a.email)}</b><div class="tiny muted">${[a.search_console && 'Search Console', a.bigquery && 'BigQuery', a.business_profile && 'Business Profile', a.merchant_center && 'Merchant Center'].filter(Boolean).join(' · ')}</div>${a.error ? `<div class="tiny" style="color:var(--bad)">${esc(a.error)}</div>` : ''}</div><button class="btn ghost sm" data-gout="${a.id}">Disconnect</button></div>`).join('')}` : ''}
    <div class="row" style="margin-top:14px"><label class="small row">URL Inspection per audit <input class="input" id="insMax" style="width:80px" value="${esc(String((st.options || {}).inspect_max ?? 200))}"></label>
      <label class="small row">Browser check of Google listings & Shopping <select class="select" id="plOn" style="width:auto"><option value="on">On</option><option value="off">Off</option></select></label><button class="btn sm" id="gOpts">Save</button></div></div>`;
  if ($('#plOn')) $('#plOn').value = (st.options || {}).places_check || 'on';
  $$('[data-gsign]', el).forEach(b => b.onclick = async () => { try { const r = await api(`/api/google/start?${b.dataset.gsign === 'gbp' ? 'gbp=1' : b.dataset.gsign === 'merchant' ? 'merchant=1' : ''}`); location.href = r.url; } catch (e) { toast(e.message); } });
  $$('[data-gout]', el).forEach(b => b.onclick = async () => { await api('/api/google/disconnect', { method: 'POST', body: { id: Number(b.dataset.gout) } }); toast('Disconnected'); googleCard(el, st); });
  if ($('#bqSave')) $('#bqSave').onclick = async () => { $('#bqSave').innerHTML = '<span class="spin"></span>'; const r = await api('/api/google/bigquery', { method: 'POST', body: { bq_project: $('#bqP').value, bq_dataset: $('#bqD').value, bq_location: $('#bqL').value } });
    toast(r.ok ? (r.coverage ? `Export found: ${r.coverage.first} → ${r.coverage.last}` : 'Saved — no export rows for this site yet') : `BigQuery: ${r.error}`, 7000); googleCard(el, st); };
  if ($('#gOpts')) $('#gOpts').onclick = async () => { await api('/api/settings', { method: 'POST', body: { inspect_max: $('#insMax').value, places_check: $('#plOn').value } }); toast('Saved'); };
}

/* -------- joyful details: numbers count up as a view appears -------- */
(function countUp() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const run = el => {
    if (el.dataset.counted) return; el.dataset.counted = '1';
    const txt = el.textContent; const parts = txt.split(/(\d[\d,]*(?:\.\d+)?)/);
    if (parts.length < 2 || parts.length > 7) return;
    const nums = parts.map((p, i) => i % 2 ? { v: Number(p.replace(/,/g, '')), dec: (p.split('.')[1] || '').length, comma: p.includes(',') } : null);
    const t0 = performance.now(), dur = 700;
    const fmtN = (n, x) => { const s2 = n.toFixed(x.dec); return x.comma ? Number(s2).toLocaleString('en-IN', { minimumFractionDigits: x.dec, maximumFractionDigits: x.dec }) : s2; };
    const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = parts.map((p, i) => nums[i] ? fmtN(nums[i].v * e, nums[i]) : p).join(''); if (k < 1) requestAnimationFrame(step); else el.textContent = txt; };
    requestAnimationFrame(step);
  };
  new MutationObserver(() => document.querySelectorAll('.kpi b, .metric b').forEach(run)).observe(document.getElementById('view'), { childList: true, subtree: true });
})();

/* ============================ AI engine ============================ */
// The engine sleeps until an audit or an AI feature needs it. The pill shows its
// state, the live session time and cost, and a Stop button that releases this
// user's leases (another user's audit is never interrupted).
const ENG = { lease: null, beat: null, poll: null, last: null };
function engPill(e) {
  if (!e) return;
  ENG.last = e;
  const cls = { asleep: 'off', waking: 'warm', ready: 'on', draining: 'warm' }[e.state] || 'off';
  const t = e.session ? `${Math.floor(e.session.seconds / 60)}m ${e.session.seconds % 60}s${e.session.cost_usd ? ` · $${e.session.cost_usd.toFixed(2)}` : ''}` : '';
  $('#engPill').innerHTML = `<div class="eng ${cls}"><span class="dot"></span><div class="grow"><b>AI engine</b> · ${esc(e.label)}${t ? `<div class="tiny muted">${t}${e.busy ? ` · working` : ''}${e.queued ? ` · ${e.queued} waiting` : ''}</div>` : `<div class="tiny muted">${e.state === 'asleep' ? 'wakes when an audit or AI feature needs it' : ''}</div>`}</div>
    ${e.state === 'ready' || e.state === 'waking' ? `<button class="btn ghost tiny" id="engStop" title="Release my AI sessions">${ico('stop')}Stop</button>` : ''}</div>
    ${e.needs_confirm ? `<div class="note warn tiny">The AI engine has run 4 hours. <a href="#" id="engConfirm">Keep it on</a></div>` : ''}
    ${e.spend && e.spend.capped ? `<div class="note warn tiny">AI budget reached — AI steps are paused until it resets.</div>` : ''}
    ${e.error ? `<div class="note warn tiny">${esc(e.error)}</div>` : ''}`;
  const mini = $('#engMini');
  if (mini) { mini.innerHTML = `<span class="eng ${cls}"><span class="dot"></span>AI ${esc(e.label.toLowerCase())}${e.state === 'ready' || e.state === 'waking' ? ` <a href="#" id="engStopM">Stop</a>` : ''}</span>`;
    const sm = $('#engStopM'); if (sm) sm.onclick = async ev => { ev.preventDefault(); await engRelease(); const r = await api('/api/engine/stop', { method: 'POST' }); engPill(r.engine); toast('Your AI sessions are released.'); }; }
  const st = $('#engStop'); if (st) st.onclick = async () => { await engRelease(); const r = await api('/api/engine/stop', { method: 'POST' }); engPill(r.engine); toast(r.released ? 'Your AI sessions are released. Running audits continue.' : 'Nothing of yours was using the AI engine.'); };
  const cf = $('#engConfirm'); if (cf) cf.onclick = async ev => { ev.preventDefault(); engPill(await api('/api/engine/confirm', { method: 'POST' })); };
  clearTimeout(ENG.poll);
  ENG.poll = setTimeout(engRefresh, e.state === 'waking' || e.state === 'draining' ? 2500 : e.state === 'ready' ? 8000 : 20000);
}
async function engRefresh() { try { engPill(await api('/api/engine')); } catch { clearTimeout(ENG.poll); ENG.poll = setTimeout(engRefresh, 20000); } }
// An AI feature page holds a lease while it is open (heartbeat every 60 s; the
// server expires it after 3 missed beats, so a closed laptop cannot keep it on).
async function engHold(kind, wake = true) {
  if (ENG.lease) return;
  try { const r = await api('/api/engine/lease', { method: 'POST', body: { kind, wake } }); ENG.lease = r.lease; engPill(r.engine); } catch { return; }
  clearInterval(ENG.beat);
  ENG.beat = setInterval(async () => { if (!ENG.lease) return; try { const r = await api('/api/engine/heartbeat', { method: 'POST', body: { lease: ENG.lease } }); if (!r.ok) ENG.lease = null; } catch { /* retry next beat */ } }, 60000);
}
async function engRelease() { clearInterval(ENG.beat); const l = ENG.lease; ENG.lease = null; if (l) { try { await api('/api/engine/release', { method: 'POST', body: { lease: l } }); } catch { /* expires */ } } }
window.addEventListener('hashchange', () => { engRelease(); });
window.addEventListener('pagehide', () => { if (ENG.lease) navigator.sendBeacon && navigator.sendBeacon('/api/engine/release', new Blob([JSON.stringify({ lease: ENG.lease })], { type: 'application/json' })); });

/* ================================ boot ================================ */
// A site without a favicon makes the icon service 404 — hide the broken image quietly.
document.addEventListener('error', e => { if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
(async function boot() {
  try { S.state = await api('/api/state'); } catch { /* offline — pages retry */ }
  route();
  // Opening the app does not wake the AI engine — unless an admin turned on "wake on sign-in".
  api('/api/engine').then(e => { engPill(e); if (e.wake_on_login) engHold('session'); }).catch(() => engRefresh());
  setInterval(async () => { const p = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'home'; if (p === 'home' || p === 'news' || p === 'settings') { await loadOverview(); shell(p); } }, 20000);
})();
