// influencer++ front end. Plain JS, no build step, hand-drawn SVG charts (SEOAudit++'s chart kit).
// Routes: #/home · #/new[/projectId] · #/run/:id/:tab · #/reports · #/settings
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n == null || n === '' || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('en-US');
const ico = (n, cls = '') => `<svg class="ico ${cls}"><use href="#i-${n}"/></svg>`;
const fav = d => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(String(d || '').replace(/^https?:\/\//, '').split('/')[0])}&sz=64`;
const PAL = ['#0071e3', '#ff375f', '#30d158', '#ff9f0a', '#5e5ce6', '#64d2ff', '#bf5af2', '#ffd60a', '#8e8e93'];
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
      if (bw > 15) out += `<text x="${x + bw / 2 - 1.5}" y="${H - pad.b - bh - 5}" font-size="9.5" font-weight="700" text-anchor="middle" style="fill:${raw == null ? 'var(--muted)' : 'var(--ink-2)'}">${raw == null ? 'n/m' : (v !== 0 && Math.abs(v) < 1 ? Math.round(v * 100) / 100 : Math.round(v * 10) / 10).toLocaleString('en-US') + (unit === '%' ? '%' : '')}</text>`;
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

/* ================================ influencer++ ================================ */
const STAGES = [
  ['context', 'Reading your brief & files', 'Campaign summary, themes, audience, must-avoids, creators you named', 'file'],
  ['plan', 'Planning the discovery', 'Hashtags, searches and account terms per platform and market, local languages included', 'list'],
  ['discover', 'Discovering creators', 'Instagram, TikTok, YouTube, Facebook crawlers + web creator lists, all in parallel', 'search'],
  ['enrich', 'Measuring every profile', 'Followers and recent posts from each creator\'s own page; independent cross-check', 'eye'],
  ['locate', 'Locating every creator', 'Country, state and city from every signal — Instagram "account based in", post locations, bio, phone codes, script — and an AI reader whose quotes are verified', 'globe'],
  ['classify', 'Classifying into tiers', 'Engagement, reach, cadence, authenticity, geography, fees — computed in code', 'layers'],
  ['scan', 'Scanning the content', 'Platform analysts read posts and real comments: audience, class, quality, sentiment, brands, fit', 'sparkle'],
  ['contacts', 'Finding contact details', 'E-mail, phone, WhatsApp and managers from bios, channel descriptions, Facebook pages and their websites', 'flag'],
  ['optimise', 'Optimising the mix', 'Best creators for your objective and budget, tier by tier', 'target'],
  ['dashboard', 'Preparing your dashboard', 'Putting it all on one screen', 'chart']
];
const STAGE_KEYS = new Set(STAGES.map(s => s[0]));
const TIERS = ['celebrity', 'macro', 'micro', 'nano', 'emerging'];
const TLABEL = { celebrity: 'Celebrity', macro: 'Macro', micro: 'Micro', nano: 'Nano', emerging: 'Small & Emerging', below: 'Below floor' };
const TRANGE = { celebrity: '1M+ followers, or verified and in the top 8% of reach', macro: '100k – 1M followers', micro: '10k – 100k followers', nano: '1k – 10k followers', emerging: 'up to 50k, reach rising fast' };
const TCOL = { celebrity: '#AF52DE', macro: '#007AFF', micro: '#34C759', nano: '#FF9500', emerging: '#FF2D55' };
const PLATS = ['instagram', 'youtube', 'tiktok', 'facebook'];
const PLABEL = { instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook' };
const PICO = { instagram: 'insta', youtube: 'yt', tiktok: 'tiktok', facebook: 'fb' };
const PCOL = { instagram: '#D62976', youtube: '#FF0033', tiktok: '#111111', facebook: '#1877F2' };
const S = { state: null, overview: null, run: null, runId: null, es: null, cf: { platform: '', tier: '', status: '', q: '', scanned: false, inmkt: true, st: '' }, pl: 'instagram' };

function contactHtml(c, { full = false } = {}) {
  if (!c || !['emails', 'phones', 'whatsapp', 'managers'].some(k => (c[k] || []).length)) return full ? '<div class="small muted">No business contact published — reach out by direct message on the platform.</div>' : '';
  const row = (icon, x, href) => `<div class="small" style="margin:3px 0">${icon} ${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(x.value)}</a>` : `<b>${esc(x.value)}</b>`}${full && x.source ? ` <span class="tiny muted">— ${esc(String(x.source).replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))}</span>` : ''}</div>`;
  const lim = full ? 6 : 1;
  return [...(c.emails || []).slice(0, lim).map(x => row('✉️', x, `mailto:${x.value}`)), ...(c.phones || []).slice(0, lim).map(x => row('☎️', x, `tel:${x.value}`)), ...(c.whatsapp || []).slice(0, lim).map(x => row('💬', x, `https://wa.me/${x.value.replace(/\D/g, '')}`)), ...(c.managers || []).slice(0, lim).map(x => row('👤', x)),
    ...(full ? (c.forms || []).map(f => `<div class="small">📝 <a href="${esc(f)}" target="_blank" rel="noopener">contact form</a></div>`) : [])].join('');
}
const plat = (p, label = true) => `<span class="plat ${p}">${ico(PICO[p] || 'globe')}${label ? PLABEL[p] || p : ''}</span>`;
const tierPill = t => `<span class="tier ${t}">${esc(TLABEL[t] || t)}</span>`;
const pctf = x => x == null ? '—' : `${(Math.round(x * 1000) / 10).toLocaleString('en-US')}%`;
const short = n => n == null ? '—' : n >= 1e9 ? `${Math.round(n / 1e8) / 10}B` : n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${Math.round(n / 100) / 10}k` : String(Math.round(n));
const fxOf = () => ((((S.run || {}).dashboard || {}).optimiser || {}).fx) || { currency: 'USD', rate: 1 };
const money = usd => { if (usd == null) return '—'; const f = fxOf(); const v = usd * (f.rate || 1); return `${f.currency} ${v >= 1e6 ? (Math.round(v / 1e4) / 100).toLocaleString('en-US') + 'M' : Math.round(v).toLocaleString('en-US')}`; };
const initials = s => String(s || '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const avBg = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(140deg, hsl(${h} 75% 55%), hsl(${(h + 50) % 360} 75% 50%))`; };
const flag = iso2 => iso2 ? `<img src="https://flagcdn.com/w40/${esc(iso2)}.png" alt="" loading="lazy">` : '';

const stagesDone = run => new Set((run.stages || []).map(s => s.stage).filter(k => STAGE_KEYS.has(k)));
function stagesNow(run, done) {
  const on = new Set();
  for (const l of run.log || []) if (l.stage && STAGE_KEYS.has(l.stage)) { if (l.done) on.delete(l.stage); else on.add(l.stage); }
  const now = STAGES.map((s, n) => n).filter(n => on.has(STAGES[n][0]) && !done.has(STAGES[n][0]));
  const first = STAGES.findIndex(s => !done.has(s[0]));
  return now.length ? now : first >= 0 ? [first] : [];
}

/* ================================ shell ================================ */
document.documentElement.dataset.theme = 'light';
function shell(active) {
  const brands = (S.overview && S.overview.brands) || [];
  const cur = S.run && S.run.run ? S.run.run.project_id : null;
  $('#nav').innerHTML = `
    <a href="#/home" class="${active === 'home' ? 'on' : ''}">${ico('home')}Home</a>
    <a href="#/base" class="${active === 'base' ? 'on' : ''}">${ico('users')}Influencer base${S.baseCount ? `<span class="cnt">${short(S.baseCount)}</span>` : ''}</a>
    <a href="#/reports" class="${active === 'reports' ? 'on' : ''}">${ico('file')}Reports</a>
    <a href="#/settings" class="${active === 'settings' ? 'on' : ''}">${ico('gear')}Settings</a>
    ${brands.length ? '<div class="label">Your brands</div>' : ''}
    ${brands.slice(0, 14).map(b => { const id = (b.latest && b.latest.id) || (b.lastRun && b.lastRun.id); return id ? `<a class="brandlink ${active === 'run' && (b.project_ids || [b.id]).includes(cur) ? 'on' : ''}" href="#/run/${b.running || id}/overview"><img src="${b.website ? fav(b.website) : 'data:,'}" alt="" loading="lazy" style="${b.website ? '' : `background:${avBg(b.brand)}`}">${esc(b.brand)}${b.running ? '<span class="cnt"><span class="dot live"></span></span>' : b.latest ? `<span class="cnt">${b.latest.selected}</span>` : ''}</a>` : ''; }).join('')}`;
  $('#mobilebar').innerHTML = [['home', 'home', 'Home'], ['new', 'plus', 'Discover'], ['base', 'users', 'Base'], ['reports', 'file', 'Reports'], ['settings', 'gear', 'Settings']].map(([r, i, l]) => `<a href="#/${r}" class="${active === r ? 'on' : ''}">${ico(i)}${l}</a>`).join('');
  const running = brands.filter(b => b.running).length;
  $('#footTxt').textContent = running ? `${running} discovery run${running > 1 ? 's' : ''} running` : 'Ready';
  $('#healthDot').className = `dot ${running ? 'live' : 'ok'}`;
}
function crumb(html, right = '') { $('#crumb').innerHTML = html; $('#topRight').innerHTML = right; }
async function loadOverview() { try { S.overview = await api('/api/overview'); } catch { S.overview = S.overview || { brands: [] }; } try { S.baseCount = (await api('/api/base?limit=1')).total; } catch { /* */ } }
async function route() {
  const h = (location.hash.replace(/^#\/?/, '') || 'home').split('?')[0] || 'home';
  const [page, a, b] = h.split('/');
  if (S.es && !(page === 'run' && Number(a) === S.runId)) { S.es.close(); S.es = null; }
  clearInterval(S.tick); closeDrawer();
  window.scrollTo(0, 0);
  await loadOverview();
  if (!S.state) { try { S.state = await api('/api/state'); } catch { /* retry later */ } }
  if (page === 'new') { shell('new'); return wizard(a ? Number(a) : null); }
  if (page === 'run' && a) return runPage(Number(a), b || 'overview');
  if (page === 'base') { shell('base'); return basePage(); }
  if (page === 'reports') { shell('reports'); return reportsLibrary(); }
  if (page === 'settings') { shell('settings'); return settingsPage(); }
  shell('home'); return home();
}
window.addEventListener('hashchange', route);

/* ================================ home ================================ */
function home() {
  crumb(`${ico('home')}<span>Home</span>`, `<a class="btn primary" href="#/new">${ico('plus')}New discovery</a>`);
  const brands = S.overview.brands;
  view().innerHTML = `<div class="page stack">
    <section class="hero-band">
      <h1>Find the creators who move your brand.</h1>
      <p>influencer++ crawls Instagram, YouTube, TikTok and Facebook in every market you name, measures each creator from their own posts, reads their content and comments, and picks the mix that wins your objective for your budget.</p>
      <a class="btn lg" href="#/new">${ico('rocket')}Start a discovery</a>
      <div class="steps-mini"><span><i>1</i>Brand</span><span><i>2</i>Markets & platforms</span><span><i>3</i>Investment & mix</span><span><i>4</i>Context files</span><span>${ico('arrow')}Shortlist in ~10–15 min</span></div>
    </section>
    ${brands.length ? `<div class="between"><h2>Your brands</h2><span class="muted small">one folder per brand · every run is a version (V1, V2…) · Re-run keeps the brief</span></div>
    <div class="grid g3">${brands.map(brandCard).join('')}</div>` : `<div class="card empty"><div class="big">✨</div><h3>No discoveries yet</h3><p>Tell us the brand, markets, budget and the creators you need — the rest is measured.</p><a class="btn primary" href="#/new">${ico('plus')}Start your first discovery</a></div>`}
  </div>`;
  $$('.brand-card').forEach(c => c.onclick = e => { if (e.target.closest('a,button')) return; location.hash = c.dataset.href; });
}
function brandCard(b) {
  const L = b.latest;
  const href = b.running ? `#/run/${b.running}/overview` : L ? `#/run/${L.id}/overview` : b.lastRun ? `#/run/${b.lastRun.id}/overview` : `#/new/${b.id}`;
  const vs = b.versions || [];
  return `<div class="card brand-card" data-href="${href}">
    <div class="between"><div class="bhead">${b.website ? `<img src="${fav(b.website)}" alt="">` : `<div class="avs" style="width:42px;height:42px;background:${avBg(b.brand)}">${initials(b.brand)}</div>`}<div><h3>📁 ${esc(b.brand)}</h3><div class="muted small">${esc(b.category || '')} · ${esc((b.geos || []).join(', '))}</div></div></div>
      ${b.running ? '<span class="pill running"><span class="dot live"></span>running</span>' : L ? `<span class="pill good">${ago(L.at)}</span>` : `<span class="pill ${b.lastRun ? b.lastRun.status : ''}">${b.lastRun ? b.lastRun.status : 'new'}</span>`}</div>
    <div class="row" style="margin-top:10px">${(b.platforms || []).map(p => plat(p, false)).join('')}</div>
    ${L ? `<div class="metrics"><div class="metric"><b>${fmt(L.found)}</b><span>creators found</span></div><div class="metric"><b>${fmt(L.selected)}</b><span>recommended</span></div><div class="metric"><b>${short(L.reach)}</b><span>unique reach</span></div></div>` : '<div class="muted small" style="margin:16px 0">No finished discovery yet.</div>'}
    ${vs.length ? `<div class="versions">${vs.slice(0, 4).map(v => `<a class="ver" href="#/run/${v.run_id}/overview"><span>📂 <b>${esc(v.label)}</b></span><span class="tiny muted">${v.status === 'done' ? `${fmt(v.found)} found` : esc(v.status)}</span></a>`).join('')}</div>` : ''}
    <div class="between"><span></span><span class="row"><a class="btn sm ghost" href="#/reports">${ico('file')}Reports</a><a class="btn sm soft" href="#/new/${b.id}">${ico('refresh')}Re-run</a>${L ? `<a class="btn sm" href="#/run/${L.id}/overview">Open ${ico('arrow')}</a>` : ''}</span></div>
  </div>`;
}

/* ================================ wizard ================================ */
const W = {};
const WSTEPS = [['Brand', 'star'], ['Markets & platforms', 'globe'], ['Investment & mix', 'money'], ['Context', 'file'], ['Review', 'rocket']];
function wizReset(p, files) {
  for (const k of Object.keys(W)) delete W[k];
  const today = new Date(), in6w = new Date(Date.now() + 42 * 864e5);
  Object.assign(W, { step: 0, brand: '', category: '', website: '', brand_handle: '', competitors: [], geos: [], regions: {}, geo_text: '', geo_read: null, platforms: ['instagram', 'youtube', 'tiktok'], budget: '', currency: 'USD', objective: 'awareness',
    tiers: { celebrity: 0, macro: 2, micro: 6, nano: 10, emerging: 4 }, posts_per_creator: 2, period: { from: today.toISOString().slice(0, 10), to: in6w.toISOString().slice(0, 10) }, brief: '', uploads: [], depth: (S.state && S.state.options && S.state.options.depth) || 'standard', project_id: null, rerun: false, sug: null });
  if (p) { Object.assign(W, { brand: p.brand, category: p.category, website: p.website || '', competitors: p.competitors || [], geo_text: p.geo_text || '', geos: p.geos || [], regions: Object.fromEntries(Object.entries(p.regions || {}).map(([k, v]) => [k, v.map(x => x.name || x)])), platforms: p.platforms || [], budget: p.budget, currency: p.currency || 'USD', objective: p.objective || 'awareness', tiers: { ...W.tiers, ...(p.tiers || {}) }, period: p.period && p.period.from ? p.period : W.period, brief: p.brief || '', uploads: files || [], project_id: p.id, rerun: true }); W.step = 4; }
}
async function wizard(projectId) {
  crumb(`${ico('plus')}<span>${projectId ? 'Re-run discovery' : 'New discovery'}</span>`, `<a class="btn ghost" href="#/home">Cancel</a>`);
  if (projectId) { const r = await api(`/api/projects/${projectId}`).catch(() => null); wizReset(r && r.project, r && r.project ? r.project.upload_files : []); }
  else if (!W.active || W.project_id) wizReset();
  W.active = true;
  renderWizard();
}
function renderWizard() {
  const s = W.step;
  view().innerHTML = `<div class="page"><div class="wiz" style="max-width:980px">
    <div class="stepper">${WSTEPS.map(([l, i], k) => `<div class="st ${k < s ? 'done' : ''} ${k === s ? 'on' : ''}" data-step="${k}"><div class="bar"><i></i></div><div class="lb">${k < s ? ico('check') : ico(i)}${l}</div></div>`).join('')}</div>
    ${W.rerun && s === 4 ? `<div class="note info" style="margin-bottom:14px">Re-running <b>${esc(W.brand)}</b> with the same brief. <a href="#" id="wEdit">Change anything</a></div>` : ''}
    <div class="card pad-lg" id="wizBody"></div></div></div>`;
  $$('[data-step]').forEach(e => e.onclick = () => { const k = Number(e.dataset.step); if (k <= W.step || canGo(k)) { W.step = k; renderWizard(); } });
  if ($('#wEdit')) $('#wEdit').onclick = e => { e.preventDefault(); W.step = 0; renderWizard(); };
  [wBrand, wMarkets, wMix, wContext, wReview][s]($('#wizBody'));
}
const tierTotal = () => TIERS.reduce((a, t) => a + (Number(W.tiers[t]) || 0), 0);
function canGo(k) { if (k >= 1 && !(W.brand && W.category)) return false; if (k >= 2 && !(W.geos.length && W.platforms.length)) return false; if (k >= 3 && !(Number(W.budget) > 0 && tierTotal() > 0)) return false; return true; }
function wnav(el, { next = 'Continue', ok = true, onNext } = {}) {
  el.insertAdjacentHTML('beforeend', `<div class="wiz-actions">${W.step ? `<button class="btn ghost" id="wBack">${ico('back')}Back</button>` : '<span></span>'}<button class="btn primary lg" id="wNext" ${ok ? '' : 'disabled'}>${next}${ico('arrow')}</button></div>`);
  if ($('#wBack')) $('#wBack').onclick = () => { W.step--; renderWizard(); };
  $('#wNext').onclick = onNext || (() => { W.step++; renderWizard(); });
}
function wBrand(el) {
  el.innerHTML = `<div class="q">Which brand is the campaign for?</div><div class="qs">The brand, its category and who it competes with — competitors' creators are found and flagged too.</div>
    <div class="grid g2"><label class="field"><span>Brand name</span><input class="input xl" id="wB" value="${esc(W.brand)}" placeholder="e.g. Gymshark"></label>
      <label class="field"><span>Category</span><input class="input xl" id="wC" value="${esc(W.category)}" placeholder="e.g. fitness apparel"></label></div>
    <div class="grid g2" style="margin-top:14px"><label class="field"><span>Website <span class="hint">(optional)</span></span><input class="input" id="wWeb" value="${esc(W.website)}" placeholder="gymshark.com"></label>
      <label class="field"><span>Brand's own handle <span class="hint">(optional — counts existing brand mentions)</span></span><input class="input" id="wH" value="${esc(W.brand_handle)}" placeholder="@gymshark"></label></div>
    <label class="field" style="margin-top:18px"><span>Competitors <span class="hint">— type a name and press Enter; add a handle as name @handle</span></span>
      <div class="taginput" id="wComp">${W.competitors.map((c, i) => `<span class="tag">${esc(c.name)}${c.handle ? ` <small>@${esc(c.handle)}</small>` : ''}<button data-rm="${i}">×</button></span>`).join('')}<input placeholder="e.g. Nike @nike"></div></label>
    <div class="row" style="margin-top:10px"><button class="btn soft sm" id="wSug">${ico('sparkle')}Suggest competitors</button><span class="tiny muted" id="wSugNote"></span></div>
    <div id="wSugBox"></div>`;
  const sync = () => { W.brand = $('#wB').value.trim(); W.category = $('#wC').value.trim(); W.website = $('#wWeb').value.trim(); W.brand_handle = $('#wH').value.trim(); $('#wNext').disabled = !(W.brand && W.category); };
  ['#wB', '#wC', '#wWeb', '#wH'].forEach(s => $(s).oninput = sync);
  const inp = $('#wComp input');
  inp.onkeydown = e => { if (e.key === 'Enter' && inp.value.trim()) { e.preventDefault(); const m = inp.value.trim().match(/^(.*?)\s*@([\w.]+)$/); W.competitors.push(m ? { name: m[1].trim() || m[2], handle: m[2] } : { name: inp.value.trim() }); sync(); renderWizard(); setTimeout(() => $('#wComp input').focus(), 0); } };
  $$('[data-rm]', el).forEach(b => b.onclick = () => { W.competitors.splice(Number(b.dataset.rm), 1); sync(); renderWizard(); });
  $('#wSug').onclick = async () => {
    sync(); if (!W.brand || !W.category) return toast('Enter the brand and category first');
    $('#wSug').innerHTML = '<span class="spin"></span>Thinking…';
    try { W.sug = await api('/api/assist/suggest', { method: 'POST', body: { brand: W.brand, category: W.category, geos: W.geos } }); } catch (e) { toast(e.message); }
    renderSug();
    $('#wSug').innerHTML = `${ico('sparkle')}Suggest competitors`;
  };
  const renderSug = () => { const s = W.sug; if (!s || !(s.competitors || []).length) return; $('#wSugBox').innerHTML = `<div class="suggest"><div class="small muted" style="margin-bottom:8px">Click to add (suggested by ${esc(s.model || 'the planner')}):</div><div class="chips">${s.competitors.map((c, i) => `<span class="chip ${W.competitors.some(x => x.name.toLowerCase() === c.name.toLowerCase()) ? 'added' : ''}" data-sg="${i}">${esc(c.name)}${c.handle ? ` <span class="muted">@${esc(c.handle)}</span>` : ''}</span>`).join('')}</div></div>`;
    $$('[data-sg]').forEach(ch => ch.onclick = () => { const c = s.competitors[Number(ch.dataset.sg)]; W.competitors.push({ name: c.name, handle: c.handle || '' }); renderWizard(); }); };
  wnav(el, { ok: !!(W.brand && W.category), onNext: () => { sync(); if (W.brand && W.category) { W.step = 1; renderWizard(); } } });
  if (W.sug) renderSug();
}
function wMarkets(el) {
  const mk = (S.state && S.state.markets) || [];
  el.innerHTML = `<div class="q">Where, and on which platforms?</div><div class="qs">Creators are searched in each market's own languages and checked for evidence that they really are there.</div>
    <label class="field"><span>Describe your geography <span class="hint">— in your own words; the app reads it into exact countries, states and cities</span></span>
      <div class="row" style="flex-wrap:nowrap;gap:8px"><input class="input xl" id="wGt" value="${esc(W.geo_text || '')}" placeholder="e.g. South India · GCC · Bangalore and Pune · Texas & California · UAE except Dubai" style="flex:1"><button class="btn primary" id="wGtGo">${ico('sparkle')}Understand</button></div></label>
    ${W.geo_read ? `<div class="note info small" style="margin-top:8px"><b>Read as:</b> ${W.geo_read.geos.map(g => `${esc(g)}${(W.geo_read.regions[g] || []).length ? ` — ${W.geo_read.regions[g].map(x => esc(x.name)).join(', ')}` : ' (whole country)'}`).join(' · ') || 'nothing recognised'}${(W.geo_read.unresolved || []).length ? `<br><span style="color:var(--bad)">Not recognised: ${W.geo_read.unresolved.map(esc).join(', ')} — add it below or rephrase</span>` : ''}${(W.geo_read.notes || []).length ? `<br><span class="muted">${W.geo_read.notes.map(esc).join(' · ')}</span>` : ''}<br><span class="tiny muted">Only creators evidenced in these places can be shortlisted. Adjust below if needed.</span></div>` : ''}
    <label class="field" style="margin-top:14px"><span>Markets</span><div class="taginput" id="wGeo">${W.geos.map((g, i) => { const m = mk.find(x => x.name === g) || {}; return `<span class="tag"><span class="mk">${flag(m.iso2)}${esc(g)}</span><button data-rg="${i}">×</button></span>`; }).join('')}<input list="mkList" placeholder="Type a country — United Arab Emirates, United Kingdom, Brazil…"></div>
      <datalist id="mkList">${mk.map(m => `<option value="${esc(m.name)}">`).join('')}</datalist></label>
    <div class="chips" style="margin-top:10px">${['United States', 'United Kingdom', 'United Arab Emirates', 'Saudi Arabia', 'India', 'Singapore', 'Australia', 'Germany', 'France', 'Brazil', 'Indonesia', 'Mexico'].filter(n => !W.geos.includes(n)).map(n => { const m = mk.find(x => x.name === n) || {}; return `<span class="chip" data-ag="${esc(n)}"><span class="mk">${flag(m.iso2)}${esc(n)}</span></span>`; }).join('')}</div>
    <div id="wPlaces">${W.geos.map(g => `<label class="field" style="margin-top:14px"><span>States / cities in ${esc(g)} <span class="hint">(optional — leave empty for the whole country)</span></span>
      <div class="taginput" data-plc="${esc(g)}">${(W.regions[g] || []).map((pl, i) => `<span class="tag">📍 ${esc(pl)}<button data-rp="${esc(g)}|${i}">×</button></span>`).join('')}<input list="pl-${esc((mk.find(x => x.name === g) || {}).iso2 || 'x')}" placeholder="e.g. ${g === 'India' ? 'Maharashtra, Karnataka, Bengaluru' : g === 'United States' ? 'California, Texas, New York City' : g === 'United Arab Emirates' ? 'Dubai, Abu Dhabi' : 'a state, province or city'}"></div>
      <datalist id="pl-${esc((mk.find(x => x.name === g) || {}).iso2 || 'x')}"></datalist></label>`).join('')}</div>
    <div class="field" style="margin-top:22px"><span>Platforms</span><div class="grid g4">${PLATS.map(p => `<div class="opt platopt ${W.platforms.includes(p) ? 'on' : ''}" data-pl="${p}">${plat(p, false)}<div><div class="t">${PLABEL[p]}</div><p>${{ instagram: 'Reels, posts, tags', youtube: 'Long-form & Shorts', tiktok: 'For You reach', facebook: 'Pages & communities' }[p]}</p></div></div>`).join('')}</div></div>`;
  $('#wGtGo').onclick = async () => {
    const t = $('#wGt').value.trim(); if (!t) return toast('Describe the geography first');
    $('#wGtGo').innerHTML = '<span class="spin"></span>Reading…';
    try {
      const r = await api('/api/assist/geography', { method: 'POST', body: { text: t, prefer: W.geos } });
      W.geo_text = t; W.geo_read = r;
      for (const g of r.geos) if (!W.geos.includes(g)) W.geos.push(g);
      for (const [g, pl] of Object.entries(r.regions || {})) W.regions[g] = [...new Set([...(W.regions[g] || []), ...pl.map(x => x.name)])];
      if (W.geos.length && !W.budget) { const m0 = mk.find(x => x.name === W.geos[0]); if (m0) W.currency = m0.currency; }
    } catch (e) { toast(e.message, 6000); }
    renderWizard();
  };
  $('#wGt').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#wGtGo').click(); } };
  const add = v => { const m = mk.find(x => x.name.toLowerCase() === String(v).trim().toLowerCase()); if (!m) return toast('Pick a market from the list'); if (!W.geos.includes(m.name)) W.geos.push(m.name); if (W.geos.length === 1 && !W.budget) W.currency = m.currency; renderWizard(); setTimeout(() => $('#wGeo input') && $('#wGeo input').focus(), 0); };
  const inp = $('#wGeo input');
  inp.onkeydown = e => { if (e.key === 'Enter' && inp.value.trim()) { e.preventDefault(); add(inp.value); } };
  inp.onchange = () => { if (mk.some(x => x.name === inp.value)) add(inp.value); };
  $$('[data-ag]', el).forEach(c => c.onclick = () => add(c.dataset.ag));
  $$('[data-rg]', el).forEach(b => b.onclick = () => { delete W.regions[W.geos[Number(b.dataset.rg)]]; W.geos.splice(Number(b.dataset.rg), 1); renderWizard(); });
  // States / cities per country: suggestions from the GeoNames list; the server checks every entry.
  for (const g of W.geos) {
    const box = $(`[data-plc="${CSS.escape(g)}"]`); if (!box) continue;
    const dl = box.parentElement.querySelector('datalist');
    (S.rl = S.rl || {})[g] ? fillDl(dl, S.rl[g]) : api(`/api/regions?country=${encodeURIComponent(g)}`).then(r => { S.rl[g] = r; fillDl(dl, r); }).catch(() => {});
    const inp = box.querySelector('input');
    const addPl = v => { v = String(v || '').trim(); if (!v) return; const L = S.rl && S.rl[g]; const known = L && [...L.states.map(x => x.name), ...L.states.flatMap(x => x.cities), ...L.cities.map(x => x.name)].find(n => n.toLowerCase() === v.toLowerCase()); W.regions[g] = [...new Set([...(W.regions[g] || []), known || v])]; renderWizard(); setTimeout(() => { const b = $(`[data-plc="${CSS.escape(g)}"] input`); if (b) b.focus(); }, 0); };
    inp.onkeydown = e => { if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) { e.preventDefault(); addPl(inp.value); } };
    inp.onchange = () => { const L = S.rl && S.rl[g]; if (L && [...L.states.map(x => x.name), ...L.cities.map(x => x.name)].includes(inp.value)) addPl(inp.value); };
  }
  $$('[data-rp]', el).forEach(b => b.onclick = () => { const [g, i] = b.dataset.rp.split('|'); W.regions[g].splice(Number(i), 1); if (!W.regions[g].length) delete W.regions[g]; renderWizard(); });
  $$('[data-pl]', el).forEach(o => o.onclick = () => { const p = o.dataset.pl; W.platforms = W.platforms.includes(p) ? W.platforms.filter(x => x !== p) : [...W.platforms, p]; renderWizard(); });
  wnav(el, { ok: W.geos.length > 0 && W.platforms.length > 0 });
}
function wMix(el) {
  const objs = (S.state && S.state.objectives) || [{ key: 'awareness', label: 'Awareness / reach' }];
  const OD = { awareness: 'Most people reached for the money', sov: 'Out-voice competitors in creator content', engagement: 'Most likes, comments, shares', consideration: 'Clicks, saves, profile visits', conversion: 'Trust-led creators who sell', launch: 'Big reach with buzz' };
  const cur = [...new Set([W.currency, 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'INR', 'SGD', 'AUD', 'CAD', 'BRL', 'MXN', 'IDR', 'JPY'])];
  el.innerHTML = `<div class="q">Investment and the creators you need</div><div class="qs">The optimiser fills exactly these numbers with the best creators the budget can buy — and tells you if it can't.</div>
    <div class="grid g3"><label class="field"><span>Investment</span><div class="row" style="flex-wrap:nowrap"><select class="select" id="wCur" style="width:110px">${cur.map(c => `<option ${c === W.currency ? 'selected' : ''}>${c}</option>`).join('')}</select><input class="input xl" id="wBud" type="number" min="0" value="${esc(W.budget)}" placeholder="e.g. 50000"></div></label>
      <label class="field"><span>Campaign starts</span><input class="input" type="date" id="wF" value="${esc(W.period.from)}"></label><label class="field"><span>Campaign ends</span><input class="input" type="date" id="wT" value="${esc(W.period.to)}"></label></div>
    <div class="field" style="margin-top:18px"><span>Objective</span><div class="grid g3">${objs.map(o => `<div class="opt ${W.objective === o.key ? 'on' : ''}" data-ob="${o.key}"><div class="t">${ico(o.key === 'engagement' ? 'heart' : o.key === 'conversion' ? 'money' : o.key === 'sov' ? 'chart' : o.key === 'launch' ? 'rocket' : o.key === 'consideration' ? 'eye' : 'users')}${esc(o.label)}</div><p>${OD[o.key] || ''}</p></div>`).join('')}</div></div>
    <div class="field" style="margin-top:18px"><span>How many creators in each tier <span class="hint">· total <b id="wTot">${tierTotal()}</b></span></span>
      <div class="tierpick">${TIERS.map(t => `<div class="tp ${t} ${W.tiers[t] ? 'has' : ''}"><b>${TLABEL[t]}</b><div class="rng">${TRANGE[t]}</div><div class="stepperin"><button data-dec="${t}">−</button><input data-tier="${t}" type="number" min="0" value="${W.tiers[t] || 0}"><button data-inc="${t}">+</button></div></div>`).join('')}</div></div>
    <div class="grid g3" style="margin-top:16px"><label class="field"><span>Posts per creator <span class="hint">(deliverables in the period)</span></span><input class="input" id="wPpc" type="number" min="1" max="20" value="${W.posts_per_creator}"></label></div>`;
  const sync = () => { W.budget = $('#wBud').value; W.currency = $('#wCur').value; W.period = { from: $('#wF').value, to: $('#wT').value }; W.posts_per_creator = Number($('#wPpc').value) || 2; for (const i of $$('[data-tier]')) W.tiers[i.dataset.tier] = Math.max(0, Number(i.value) || 0); $('#wTot').textContent = tierTotal(); $$('.tp').forEach(x => x.classList.toggle('has', !!W.tiers[TIERS.find(t => x.classList.contains(t))])); $('#wNext').disabled = !(Number(W.budget) > 0 && tierTotal() > 0); };
  $$('input, select', el).forEach(i => i.oninput = sync);
  $$('[data-inc]', el).forEach(b => b.onclick = () => { const i = $(`[data-tier="${b.dataset.inc}"]`); i.value = Number(i.value || 0) + 1; sync(); });
  $$('[data-dec]', el).forEach(b => b.onclick = () => { const i = $(`[data-tier="${b.dataset.dec}"]`); i.value = Math.max(0, Number(i.value || 0) - 1); sync(); });
  $$('[data-ob]', el).forEach(o => o.onclick = () => { sync(); W.objective = o.dataset.ob; renderWizard(); });
  wnav(el, { ok: Number(W.budget) > 0 && tierTotal() > 0, onNext: () => { sync(); if (Number(W.budget) > 0 && tierTotal() > 0) { W.step = 3; renderWizard(); } } });
}
function wContext(el) {
  el.innerHTML = `<div class="q">What sets the context?</div><div class="qs">The brief, the product, the audience, the content you want, what to avoid — and any files (decks, briefs, creator lists). Handles named in files are added to the search.</div>
    <label class="field"><span>Campaign brief <span class="hint">(optional)</span></span><textarea class="input" id="wBr" rows="5" placeholder="e.g. Launch of our new running shoe for women 22–35 in the UAE and KSA. Real runners, not models. Avoid creators working with Nike or Adidas. Reels + one YouTube review.">${esc(W.brief)}</textarea></label>
    <div class="field" style="margin-top:16px"><span>Files that set the context <span class="hint">PDF, Word, PowerPoint, Excel, CSV, text · up to 30 MB each</span></span>
      <div class="drop" id="wDrop"><div class="big">📎</div><b>Drop files here</b> or click to choose<div class="tiny muted" style="margin-top:4px">They're read on this computer; only the extracted text is used.</div><input type="file" id="wFile" multiple hidden accept=".pdf,.docx,.pptx,.xlsx,.xlsm,.csv,.txt,.md,.json"></div>
      <div id="wFiles" style="margin-top:12px">${W.uploads.map(f => fileChip(f)).join('')}</div></div>`;
  $('#wBr').oninput = () => { W.brief = $('#wBr').value; };
  const drop = $('#wDrop'), input = $('#wFile');
  drop.onclick = () => input.click();
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); upload([...e.dataTransfer.files]); };
  input.onchange = () => upload([...input.files]);
  $$('[data-rmf]', el).forEach(b => b.onclick = () => { W.uploads = W.uploads.filter(u => String(u.id) !== b.dataset.rmf); renderWizard(); });
  wnav(el, {});
}
function fillDl(dl, r) { if (dl) dl.innerHTML = [...r.states.map(x => `<option value="${esc(x.name)}">state · ${esc(x.cities.slice(0, 3).join(', '))}</option>`), ...r.cities.map(x => `<option value="${esc(x.name)}">city · ${esc(x.state || '')}</option>`)].join(''); }
function fileChip(f) { const ext = String(f.name).split('.').pop().toLowerCase(); return `<div class="filechip"><div class="fi ${['pdf', 'docx', 'xlsx', 'pptx'].includes(ext) ? ext : 'docx'}">.${esc(ext.toUpperCase())}</div><div style="flex:1;min-width:0"><b class="small">${esc(f.name)}</b><div class="tiny muted">${f.error ? `<span style="color:var(--bad)">${esc(f.error)}</span>` : `${fmt(f.chars)} characters read`}</div></div><button class="btn ghost tiny" data-rmf="${f.id}">${ico('x')}</button></div>`; }
async function upload(files) {
  for (const f of files) {
    const box = $('#wFiles'); box.insertAdjacentHTML('beforeend', `<div class="filechip" id="up-tmp"><span class="spin"></span><span class="small">Reading ${esc(f.name)}…</span></div>`);
    try {
      const r = await fetch('/api/upload', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(f.name), 'Content-Type': f.type || 'application/octet-stream' }, body: f });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'upload failed');
      W.uploads.push(j); toast(`${f.name}: ${fmt(j.chars)} characters read`);
    } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    const t = $('#up-tmp'); if (t) t.remove();
  }
  renderWizard();
}
async function wReview(el) {
  const mk = (S.state && S.state.markets) || [];
  el.innerHTML = `<div class="q">Ready to discover</div><div class="qs">Check the brief, pick how deep to search, and go. You can leave — the run keeps going.</div>
    <dl class="review">
      <dt>Brand</dt><dd><b>${esc(W.brand)}</b> · ${esc(W.category)}${W.website ? ` · ${esc(W.website)}` : ''}</dd>
      <dt>Competitors</dt><dd>${W.competitors.length ? W.competitors.map(c => esc(c.name)).join(', ') : '<span class="muted">none</span>'}</dd>
      <dt>Markets</dt><dd>${W.geos.map(g => `<span class="mk">${flag((mk.find(x => x.name === g) || {}).iso2)}${esc(g)}</span>${(W.regions[g] || []).length ? ` <span class="muted small">— ${W.regions[g].map(esc).join(', ')}</span>` : ''}`).join(' · ')}</dd>
      <dt>Geography gate</dt><dd class="small">Only creators located in ${W.geos.map(g => (W.regions[g] || []).length ? `${esc(W.regions[g].join(', '))} (${esc(g)})` : esc(g)).join(' or ')} are shortlisted${(S.state && S.state.options && S.state.options.geo_min === 'confirmed') ? ' — confirmed locations only' : ' — confirmed or likely'}.</dd>
      <dt>Platforms</dt><dd class="row">${W.platforms.map(p => plat(p)).join('')}</dd>
      <dt>Investment</dt><dd><b>${esc(W.currency)} ${fmt(Number(W.budget))}</b> · ${esc(((S.state && S.state.objectives) || []).find(o => o.key === W.objective)?.label || W.objective)} · ${W.posts_per_creator} posts per creator · ${esc(W.period.from)} → ${esc(W.period.to)}</dd>
      <dt>Creators</dt><dd class="row">${TIERS.filter(t => W.tiers[t]).map(t => `${tierPill(t)} <b>${W.tiers[t]}</b>`).join(' &nbsp; ')}</dd>
      <dt>Context</dt><dd>${W.brief ? esc(W.brief.slice(0, 220)) + (W.brief.length > 220 ? '…' : '') : '<span class="muted">no brief text</span>'}${W.uploads.length ? ` · ${W.uploads.length} file(s)` : ''}</dd>
    </dl>
    <div class="field" style="margin-top:22px"><span>How deep to search</span><div class="seg" id="wDepth">${[['fast', 'Fast'], ['standard', 'Standard'], ['exhaustive', 'Exhaustive']].map(([k, l]) => `<button class="${W.depth === k ? 'on' : ''}" data-d="${k}">${l}</button>`).join('')}</div></div>
    <div class="note info" style="margin-top:12px" id="wEst"><span class="spin"></span> Estimating…</div>`;
  const est = async () => { try { const r = await api('/api/estimate', { method: 'POST', body: { geos: W.geos, platforms: W.platforms, depth: W.depth, budget: W.budget, currency: W.currency } }); $('#wEst').innerHTML = `About <b>${r.minutes} minutes</b>. Crawler data at most <b>$${r.crawl.usd}</b> (${Object.entries(r.crawl.parts).filter(([, v]) => v).map(([k, v]) => `${k} $${v}`).join(' · ')}) — results fetched in the last day are reused free. AI analysts usually add $0.30–$1.50.`; } catch (e) { $('#wEst').textContent = e.message; } };
  $$('[data-d]', el).forEach(b => b.onclick = () => { W.depth = b.dataset.d; $$('[data-d]', el).forEach(x => x.classList.toggle('on', x === b)); est(); });
  est();
  wnav(el, { next: `${ico('search')}Discover`, onNext: deploy });
}
async function deploy() {
  const b = $('#wNext'); b.disabled = true; b.innerHTML = '<span class="spin"></span>Starting…';
  try {
    const r = await api('/api/deploy', { method: 'POST', body: { project_id: W.project_id || undefined, brand: W.brand, category: W.category, website: W.website, brand_handle: W.brand_handle, competitors: W.competitors, geos: W.geos, regions: W.regions, geo_text: W.geo_text, platforms: W.platforms, budget: Number(W.budget), currency: W.currency, objective: W.objective, tiers: W.tiers, posts_per_creator: W.posts_per_creator, period: W.period, brief: W.brief, uploads: W.uploads.map(u => u.id), depth: W.depth } });
    W.active = false; toast('Discovery started'); location.hash = `#/run/${r.run_id}/overview`;
  } catch (e) { toast(e.message, 6000); b.disabled = false; b.innerHTML = `${ico('search')}Discover${ico('arrow')}`; }
}

/* ================================ run page ================================ */
const TABS = [['overview', 'Overview', 'home'], ['creators', 'All creators', 'users'], ['mix', 'Optimal mix', 'target'], ['platforms', 'Platform intelligence', 'layers'], ['competitors', 'Competitors & SOV', 'flag'], ['reports', 'Reports', 'file'], ['data', 'Data & method', 'list']];
async function runPage(id, tab) {
  S.runId = id;
  try { S.run = await api(`/api/runs/${id}`); } catch (e) { shell('run'); view().innerHTML = `<div class="page"><div class="card empty">${esc(e.message)}</div></div>`; return; }
  shell('run');
  const r = S.run.run, d = S.run.dashboard;
  crumb(`<a href="#/home" class="muted" style="text-decoration:none">Brands</a><span class="sl">/</span><span>${esc(r.brief.brand)}</span>`,
    `${S.run.running ? `<button class="btn danger" id="tStop">${ico('stop')}Stop</button>` : ''}${!S.run.running && ['stopped', 'error', 'interrupted'].includes(r.status) ? `<button class="btn soft" id="tResume">${ico('play')}Resume</button>` : ''}
     <a class="btn" href="#/new/${r.project_id}">${ico('refresh')}Re-run</a>${d && !S.run.running ? `<a class="btn primary" href="#/run/${id}/reports">${ico('download')}Report</a>` : ''}`);
  if ($('#tStop')) $('#tStop').onclick = async () => { await api(`/api/runs/${id}/stop`, { method: 'POST' }); toast('Stopping after the current step — everything measured so far is kept.'); };
  if ($('#tResume')) $('#tResume').onclick = async () => { await api(`/api/runs/${id}/resume`, { method: 'POST', body: {} }); route(); };
  if (S.run.running || !d) return progressView();
  const o = d.optimiser || {};
  view().innerHTML = `<div class="page">
    <div class="res-head"><div class="bt"><div class="avs" style="width:52px;height:52px;border-radius:14px;background:${avBg(d.brand)}">${initials(d.brand)}</div><div style="min-width:0"><h1>${esc(d.brand)}</h1>
      <div class="meta"><span>${esc(d.category)}</span><span>·</span>${(d.geos || []).map(g => `<span class="pill">${ico('globe')}${esc(g)}${((d.regions || {})[g] || []).length ? ` · ${esc(d.regions[g].map(x => x.name).join(', '))}` : ''}</span>`).join('')}<span class="pill">${ico('target')}${esc(d.objective)}</span><span class="pill">${ico('money')}${esc(d.budget.currency)} ${fmt(d.budget.amount)}</span></div></div></div>
      <div class="muted small" style="text-align:right">Run #${id} · ${ago(r.finished_at)}<br>${fmt(d.stats.found)} found · ${fmt(d.stats.measured)} measured · ${fmt(d.stats.scanned)} scanned · ${fmt(d.stats.selected)} recommended${S.run.costs ? `<br><a href="#/run/${id}/data">≈ $${S.run.costs.total_usd.toFixed(2)}${S.run.costs.currency !== 'USD' && S.run.costs.total_local != null ? ` · ${esc(S.run.costs.currency)} ${fmt(Math.round(S.run.costs.total_local))}` : ''} this run</a>` : ''}</div></div>
    <nav class="subnav">${TABS.map(([k, l, i]) => `<a href="#/run/${id}/${k}" class="${tab === k ? 'on' : ''}">${ico(i)}${l}</a>`).join('')}</nav>
    <div id="runBody"></div></div>`;
  ({ overview, creators: creatorsView, mix: mixView, platforms: platformsView, competitors: competitorsView, reports: reportsView, data: dataView }[tab] || overview)($('#runBody'), d);
}
function progressView() {
  const r = S.run.run, done = stagesDone(S.run), ms = Object.fromEntries((S.run.stages || []).map(s => [s.stage, s.ms])), now = stagesNow(S.run, done);
  const pct = Math.round(100 * done.size / STAGES.length), started = r.started_at ? new Date(r.started_at) : null, status = S.run.running ? 'running' : r.status;
  const nowText = idx => idx.map(n => STAGES[n][1]).join(' · ') + (idx.length === 1 ? ' — ' + STAGES[idx[0]][2] : '');
  view().innerHTML = `<div class="page"><div class="grid g-hero">
    <div class="card pad-lg"><div class="prog-hero"><div id="pRing">${ring(pct, { size: 140, label: 'progress', sub: 'complete', color: '#0071e3', text: pct + '%' })}</div>
      <div style="flex:1;min-width:220px"><span class="pill ${status}">${S.run.running ? '<span class="dot live"></span>' : ''}${esc(status)}</span>
        <h2 style="margin-top:8px">${S.run.running ? `Discovering creators for ${esc(r.brief.brand)}` : status === 'done' ? 'Finishing up…' : `Discovery ${esc(status)}`}</h2>
        <div class="muted" style="margin-top:4px" id="pNow">${S.run.running ? esc(nowText(now)) : esc(r.error || '')}</div><div class="muted small" style="margin-top:8px" id="elapsed"></div></div></div>
      <div class="live-line" style="margin-top:18px" id="liveLine">${S.run.running ? '<span class="spin"></span>' : ico('check')}<span>${esc(((S.run.log || []).slice(-1)[0] || {}).msg || (S.run.running ? 'Starting…' : r.error || 'Waiting'))}</span></div>
      <details style="margin-top:14px"><summary class="small muted">Show technical log</summary><pre class="log" id="log" style="margin-top:10px">${esc((S.run.log || []).map(l => `${new Date(l.t).toLocaleTimeString()}  ${l.msg}`).join('\n'))}</pre></details>
      ${!S.run.running && status !== 'done' ? `<div class="row" style="margin-top:16px"><button class="btn primary" id="pResume">${ico('play')}Resume from where it stopped</button><span class="muted small">Nothing measured is lost.</span></div>` : ''}</div>
    <div class="card"><div class="card-h"><h3>What's happening</h3><span class="sub">You can leave — the run keeps going.</span></div><div id="pTl">${STAGES.map(([k, t, dsc, i], n) => `<div class="tl-item ${done.has(k) ? 'done' : ''} ${now.includes(n) && S.run.running ? 'now' : ''}"><div class="tl-ic">${done.has(k) ? ico('check') : ico(i)}</div><div><div class="tt">${t}</div><div class="td">${dsc}</div></div><div class="tiny muted">${ms[k] != null ? Math.max(1, Math.round(ms[k] / 1000)) + 's' : ''}</div></div>`).join('')}</div></div></div></div>`;
  if ($('#pResume')) $('#pResume').onclick = async () => { await api(`/api/runs/${S.runId}/resume`, { method: 'POST', body: {} }); route(); };
  const tickEl = () => { const e = $('#elapsed'); if (e && started && S.run.running) { const s = Math.round((Date.now() - started) / 1000); e.textContent = `Running for ${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s · usually 9–15 minutes`; } };
  tickEl(); clearInterval(S.tick); S.tick = setInterval(tickEl, 1000);
  if (S.run.running && !S.es) {
    const runId = S.runId;
    S.es = new EventSource(`/api/runs/${runId}/log`);
    S.es.onmessage = async ev => {
      const l = JSON.parse(ev.data);
      if (l.replay || l.live) return;
      if (l.end) { S.es.close(); S.es = null; return finish(runId); }
      const lg = $('#log'); if (lg) { lg.textContent += `\n${new Date(l.t).toLocaleTimeString()}  ${l.msg}`; lg.scrollTop = lg.scrollHeight; }
      const ll = $('#liveLine span:last-child'); if (ll && l.msg) ll.textContent = l.msg;
      if (l.stage && S.runId === runId) refreshProgress(runId, nowText);
      if (l.final) { if (S.es) S.es.close(); S.es = null; finish(runId, l.error); }
    };
  }
}
async function refreshProgress(runId, nowText) {
  if (!location.hash.startsWith(`#/run/${runId}`)) return;
  S.run = await api(`/api/runs/${runId}`);
  const done = stagesDone(S.run), pct = Math.round(100 * done.size / STAGES.length), now = stagesNow(S.run, done);
  if ($('#pRing')) $('#pRing').innerHTML = ring(pct, { size: 140, label: 'progress', sub: 'complete', color: '#0071e3', text: pct + '%' });
  if ($('#pNow') && now.length) $('#pNow').textContent = nowText(now);
  const ms = Object.fromEntries((S.run.stages || []).map(x => [x.stage, x.ms]));
  $$('#pTl .tl-item').forEach((el, n) => { const k = STAGES[n][0]; el.classList.toggle('done', done.has(k)); el.classList.toggle('now', now.includes(n)); const ic = el.querySelector('.tl-ic'); if (ic) ic.innerHTML = done.has(k) ? ico('check') : ico(STAGES[n][3]); const t = el.querySelector('.tiny.muted'); if (t && ms[k] != null) t.textContent = Math.max(1, Math.round(ms[k] / 1000)) + 's'; });
}
async function finish(runId, error) {
  if (S.finishing === runId) return; S.finishing = runId;
  try {
    for (let i = 0; i < 20; i++) { const r = await api(`/api/runs/${runId}`); if (!r.running && (r.dashboard || r.run.status !== 'done')) break; await new Promise(res => setTimeout(res, 1000)); }
    if (!location.hash.startsWith(`#/run/${runId}`)) return;
    toast(error ? 'The run stopped — you can resume it.' : `${S.run.run.brief.brand}: creators are ready`);
    await route();
  } finally { S.finishing = null; }
}

/* ---------------- overview ---------------- */
function overview(el, d) {
  if (!S.ovContacts || S.ovRun !== S.runId) { S.ovRun = S.runId; S.ovContacts = {}; api(`/api/runs/${S.runId}/influencers?status=selected&page_size=400`).then(r => { S.ovContacts = Object.fromEntries(r.rows.filter(x => x.contact).map(x => [x.id, x.contact])); if (location.hash.endsWith('/overview')) overview(el, d); }).catch(() => {}); }
  const o = d.optimiser || {}, p = o.projection || {}, sov = o.sov || {};
  const spentPct = d.budget.usd ? Math.round(100 * (p.cost || 0) / d.budget.usd) : 0;
  const maxF = Math.max(1, ...d.funnel.map(f => f.found));
  el.innerHTML = `<div class="stack">
    <div class="grid g-hero">
      <div class="card pad-lg"><div class="card-h"><h3>Budget at work</h3><span class="sub">${esc(d.objective)}</span></div>
        <div class="health">${ring(spentPct, { size: 168, stroke: 16, sub: 'of budget used', label: 'budget', color: '#5856D6', text: spentPct + '%' })}
          <div class="after">${TIERS.filter(t => (d.tiers_requested || {})[t] || (p.by_tier || {})[t]).map(t => { const g = (p.by_tier || {})[t] || { creators: 0, cost: 0 }; const want = (d.tiers_requested || {})[t] || 0; return `<div class="step-up"><b style="color:${TCOL[t]}">${g.creators}</b><div style="flex:1"><div class="small">${TLABEL[t]} <span class="muted">of ${want} asked · ${money(g.cost)}</span></div><div class="bar"><i style="width:${want ? Math.min(100, 100 * g.creators / want) : 100}%;background:${TCOL[t]}"></i></div></div></div>`; }).join('')}
            ${(o.notes || []).length ? `<div class="tiny muted">${o.notes.slice(0, 2).map(esc).join(' · ')}</div>` : ''}</div></div></div>
      <div class="grid g2">
        <div class="kpi k1"><span>Creators found</span><b>${fmt(d.stats.found)}</b><small>${fmt(d.stats.measured)} measured from their own posts · ${fmt(d.stats.scanned)} content-scanned</small></div>
        <div class="kpi k2"><span>Expected unique reach</span><b>${short(p.unique_reach)}</b><small>${short(p.impressions)} impressions · ${short(p.engagements)} engagements</small></div>
        <div class="kpi k3"><span>Recommended spend</span><b>${money(p.cost)}</b><small>CPM $${p.cpm ?? '—'} · cost per engagement $${p.cpe ?? '—'}</small></div>
        <div class="kpi k4"><span>Share of voice</span><b>${(sov.now || [])[0] && sov.now[0].sov != null ? `${sov.now[0].sov}% → ${sov.projected[0].sov}%` : '—'}</b><small>${esc(d.brand)} in creator content, today → with this campaign</small></div>
      </div></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Recommended first</h3><a class="btn sm ghost" href="#/run/${S.runId}/mix">The full mix ${ico('arrow')}</a></div>
        ${(o.selected || []).slice().sort((a, b) => (b.correlation || 0) - (a.correlation || 0)).slice(0, 6).map((s, i) => `<div class="action" data-cid="${esc(s.id)}"><div class="num-ic" style="background:${avBg(s.id)}">${initials(s.name || s.handle)}</div><div style="min-width:0"><div class="at">${esc(s.name || s.handle)} <span class="muted small">@${esc(s.handle)}</span></div><div class="am">${plat(s.platform)}${tierPill(s.tier)}<span>${short(s.followers)} followers</span><span>${money(s.cost)}</span>${(S.ovContacts || {})[s.id] ? `<span>✉️ ${esc(S.ovContacts[s.id].split(' · ')[0])}</span>` : ''}</div></div><div class="gain"><b>${s.correlation ?? '—'}</b><span>correlation</span></div></div>`).join('') || '<div class="empty">No creator fitted the budget and filters.</div>'}</div>
      <div class="card"><div class="card-h"><h3>Discovery funnel</h3><span class="sub">found → measured → qualified → scanned → selected</span></div>
        <div class="funnel">${d.funnel.map(f => `<div class="fr">${plat(f.platform)}<div class="bars">${[['found', 0.35], ['measured', 0.55], ['qualified', 0.7], ['scanned', 0.85], ['selected', 1]].map(([k, a]) => `<div><span>${k} ${fmt(f[k])}</span><i style="width:${Math.max(0.6, 100 * f[k] / maxF)}%;background:${PCOL[f.platform]};opacity:${a}"></i></div>`).join('')}</div></div>`).join('')}</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>The creator landscape</h3><span class="sub">measured creators by platform and tier</span></div>
        <table class="t heat"><thead><tr><th>Platform</th>${TIERS.map(t => `<th class="num">${TLABEL[t]}</th>`).join('')}</tr></thead><tbody>${d.platforms.map(pl => { const g = (d.grid || {})[pl] || {}; const mx = Math.max(1, ...TIERS.map(t => g[t] || 0)); return `<tr><td>${plat(pl)}</td>${TIERS.map(t => `<td class="h" style="background:${TCOL[t]}${Math.round(Math.min(0.75, (g[t] || 0) / mx) * 255).toString(16).padStart(2, '0')};color:${(g[t] || 0) / mx > 0.5 ? '#fff' : 'var(--ink)'}">${fmt(g[t] || 0)}</td>`).join('')}</tr>`; }).join('')}</tbody></table>
        <div class="tiny muted" style="margin-top:8px">Median engagement found: ${d.platforms.map(pl => `${PLABEL[pl]} ${pctf(((d.bench || {})[pl] || {}).all)}`).join(' · ')}</div></div>
      <div class="card"><div class="card-h"><h3>Share of voice in creator content</h3><span class="sub">today vs with this campaign</span></div>
        ${(sov.now || []).length ? bars(sov.now.map(x => x.brand), [{ name: 'Today', values: sov.now.map(x => x.sov || 0), color: '#8e8e93' }, { name: 'With campaign', values: sov.projected.map(x => x.sov || 0), color: '#5856D6' }], { unit: '%', h: 230 }) : '<div class="empty">No brand mentions measured.</div>'}
        <div class="tiny muted">${esc(sov.basis || '')}</div></div>
    </div>
    ${d.geo_gate ? `<div class="card"><div class="card-h"><h3>${ico('globe')} Geography gate</h3><span class="sub">only creators located where you asked can be shortlisted · ${esc(d.geo_gate.rules.min === 'confirmed' ? 'confirmed locations only' : 'confirmed or likely')}${Object.keys(d.regions || {}).length ? ` · ${d.geo_gate.rules.region === 'city' ? 'exact city' : d.geo_gate.rules.region === 'off' ? 'states preferred, not required' : 'state must match'}` : ''}</span></div>
      <div class="grid g4"><div class="metric"><b style="color:var(--good)">${fmt(d.geo_gate.passed)}</b><span>in your geography</span></div>${Object.entries(d.geo_gate.excluded || {}).slice(0, 3).map(([k, v]) => `<div class="metric"><b>${fmt(v)}</b><span>excluded — ${esc(k)}</span></div>`).join('')}</div>
      ${d.location ? `<div class="tiny muted" style="margin-top:8px">Located with: ${fmt(d.location.ig_about_found || 0)} Instagram "account based in" records · ${fmt(d.location.verified || 0)} AI-reader answers with verified quotes (${fmt(d.location.rejected || 0)} rejected) · code evidence for all ${fmt(d.location.checked || 0)}</div>` : ''}
      ${(d.shortfall || []).map(x => `<div class="note small" style="margin-top:8px">⚠ <b>${esc(TLABEL[x.tier] || x.tier)}</b>: ${x.wanted} asked, only ${x.eligible} creators in your geography qualified — the mix is not padded with creators from elsewhere. Widen the geography or run Exhaustive depth.</div>`).join('')}</div>` : ''}
    ${(d.states || []).length ? `<div class="card"><div class="card-h"><h3>Where the creators are</h3><span class="sub">by state, from post locations, bios and captions${Object.keys(d.regions || {}).length ? ' · ✓ = a state you chose' : ''}</span></div>
      <div class="grid g2">${[d.states.slice(0, 8), d.states.slice(8, 16)].filter(x => x.length).map(col => `<div>${col.map(x => { const mx = d.states[0].creators || 1; const chosen = ((d.regions || {})[x.market] || []).some(r => r.state === x.state); return `<div class="cmp-bar ${chosen ? 'me' : ''}"><span>${esc(x.state)}${chosen ? ' ✓' : ''}</span><div class="tr"><i style="width:${100 * x.creators / mx}%"></i></div><b>${x.creators}</b></div>`; }).join('')}</div>`).join('')}</div>
      <div class="tiny muted" style="margin-top:6px">${d.states.reduce((a, x) => a + x.selected, 0)} of the recommended creators are placed in a state · states from GeoNames (CC BY 4.0)</div></div>` : ''}
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Expected impressions by platform</h3></div>${bars(Object.keys(p.by_platform || {}).map(k => PLABEL[k]), [{ name: 'impressions', values: Object.values(p.by_platform || {}).map(v => v.impressions), color: '#007AFF' }, { name: 'unique reach', values: Object.values(p.by_platform || {}).map(v => v.reach), color: '#AF52DE' }], { h: 220 })}</div>
      <div class="card"><div class="card-h"><h3>Brands these creators already endorse</h3><span class="sub">seen in their own recent posts</span></div>${(d.brands_seen || []).length ? `<div class="chips">${d.brands_seen.slice(0, 18).map(b => `<span class="chip">${esc(b.brand)} <b>${b.creators}</b></span>`).join('')}</div>` : '<div class="empty">No brand deals seen in recent posts.</div>'}
        ${o.plan && o.plan.rationale ? `<div class="summary-box" style="margin-top:14px"><div class="eyebrow">Why this mix</div><div class="lead">${esc(o.plan.rationale)}</div></div>` : ''}</div>
    </div>
    <div class="card"><div class="card-h"><h3>What these numbers rest on</h3><span class="sub">every input, its source and coverage</span></div><table class="t"><tbody>${(d.quality || []).map(q => `<tr><td style="width:24px"><span class="dot ${q.ok ? 'ok' : 'bad'}"></span></td><td><b>${esc(q.k)}</b></td><td>${esc(q.v)}</td><td class="tiny muted">${esc(q.src)}</td></tr>`).join('')}</tbody></table></div>
  </div>`;
  $$('[data-cid]', el).forEach(x => x.onclick = () => openCreator(x.dataset.cid));
}

/* ---------------- creators explorer ---------------- */
async function creatorsView(el, d) {
  const F = S.cf;
  el.innerHTML = `<div class="stack"><div class="card"><div class="between" style="gap:14px">
      <div class="row"><div class="seg" id="fPl"><button data-v="" class="${!F.platform ? 'on' : ''}">All</button>${d.platforms.map(p => `<button data-v="${p}" class="${F.platform === p ? 'on' : ''}">${PLABEL[p]}</button>`).join('')}</div>
        <div class="seg" id="fTi"><button data-v="" class="${!F.tier ? 'on' : ''}">All tiers</button>${TIERS.map(t => `<button data-v="${t}" class="${F.tier === t ? 'on' : ''}">${TLABEL[t]}</button>`).join('')}</div></div>
      <div class="row"><select class="select" id="fSt" style="width:auto">${[['', 'Any status'], ['selected', 'Selected'], ['shortlisted', 'Shortlisted'], ['candidate', 'Candidates'], ['rejected', 'Rejected']].map(([k, l]) => `<option value="${k}" ${F.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${(d.states || []).length ? `<select class="select" id="fSt2" style="width:auto"><option value="">Any state</option>${d.states.map(x => `<option value="${esc(x.state)}" ${F.st === x.state ? 'selected' : ''}>${esc(x.state)} (${x.creators})</option>`).join('')}</select>` : ''}
        <label class="small row"><input type="checkbox" id="fSc" ${F.scanned ? 'checked' : ''}> scanned only</label><label class="small row"><input type="checkbox" id="fIn" ${F.inmkt ? 'checked' : ''}> in your geography only</label>
        <input class="input" id="fQ" placeholder="Search name or handle" value="${esc(F.q)}" style="width:220px"></div></div></div>
    <div class="card"><div class="card-h"><h3 id="cTot">Creators</h3><span class="sub">click a row for the full synopsis · sorted by correlation, then followers</span></div><div class="scroll" style="max-height:none"><table class="t"><thead><tr><th>Creator</th><th>Tier</th><th class="num">Followers</th><th class="num">Engagement</th><th class="num">Median views</th><th class="num">Posts/30d</th><th>Geo / state</th><th class="num">Fee / post</th><th class="num">Correlation</th><th>Contact</th><th>Status</th></tr></thead><tbody id="cBody"><tr><td colspan="10"><div class="skeleton" style="height:120px"></div></td></tr></tbody></table></div></div></div>`;
  const load = async () => {
    const qs = new URLSearchParams({ platform: F.platform, tier: F.tier, status: F.status, q: F.q, state: F.st || '', scanned: F.scanned ? '1' : '', geo: F.inmkt ? 'in' : '' });
    const r = await api(`/api/runs/${S.runId}/influencers?${qs}`);
    $('#cTot').textContent = `${fmt(r.total)} creators`;
    $('#cBody').innerHTML = r.rows.map(c => `<tr class="click" data-cid="${esc(c.id)}"><td><div class="row" style="flex-wrap:nowrap;gap:10px"><div class="avs" style="width:34px;height:34px;font-size:12px;background:${avBg(c.id)}">${initials(c.name || c.handle)}</div><div style="min-width:0"><b>${esc(c.name || c.handle)}</b><div class="tiny muted">${plat(c.platform, false)} @${esc(c.handle)}${c.page_class ? ` · ${esc(c.page_class)}` : ''}</div></div></div></td>
      <td>${tierPill(c.tier)}</td><td class="num">${short(c.followers)}</td><td class="num">${pctf(c.er)}</td><td class="num">${short(c.median_views)}</td><td class="num">${c.posts_30d ?? '—'}</td><td><span class="pill ${c.geo === 'confirmed' ? 'good' : c.geo === 'outside' ? 'bad' : c.geo === 'likely' ? '' : 'warn'}">${esc(c.geo)}</span>${c.state ? `<div class="tiny" style="margin-top:3px">📍 ${esc(c.city ? `${c.city}, ${c.state}` : c.state)}</div>` : ''}${c.gate ? `<div class="tiny" style="margin-top:2px;color:${c.gate.ok ? 'var(--good)' : 'var(--bad)'}">${c.gate.ok ? '✓ in your geography' : '✕ ' + esc(c.gate.reason)}</div>` : ''}</td>
      <td class="num">${c.fee ? `${money(c.fee.low)}–${short(c.fee.high * fxOf().rate)}` : '—'}</td><td class="num">${c.correlation != null ? `<b style="color:${scoreColor(c.correlation)}">${c.correlation}</b>` : '<span class="muted">not scanned</span>'}</td><td class="small" style="max-width:200px;word-break:break-all">${c.contact ? esc(c.contact.split(' · ')[0]) : '<span class="muted">DM</span>'}</td><td><span class="pill ${c.status === 'selected' ? 'good' : c.status === 'rejected' ? 'bad' : c.status === 'shortlisted' ? 'running' : ''}">${esc(c.status)}</span></td></tr>`).join('') || '<tr><td colspan="11" class="empty">No creators match these filters.</td></tr>';
    $$('[data-cid]', el).forEach(x => x.onclick = () => openCreator(x.dataset.cid));
  };
  const seg = (id, key) => $$(`#${id} button`).forEach(b => b.onclick = () => { F[key] = b.dataset.v; $$(`#${id} button`).forEach(x => x.classList.toggle('on', x === b)); load(); });
  seg('fPl', 'platform'); seg('fTi', 'tier');
  $('#fSt').onchange = e => { F.status = e.target.value; load(); };
  $('#fSc').onchange = e => { F.scanned = e.target.checked; load(); };
  if ($('#fSt2')) $('#fSt2').onchange = e => { F.st = e.target.value; load(); };
  $('#fIn').onchange = e => { F.inmkt = e.target.checked; load(); };
  let t; $('#fQ').oninput = e => { clearTimeout(t); t = setTimeout(() => { F.q = e.target.value.trim(); load(); }, 250); };
  load();
}

/* ---------------- creator drawer ---------------- */
function closeDrawer() { const d = $('#drawer'), s = $('#scrim'); if (d) d.remove(); if (s) s.remove(); }
async function openCreator(cid) {
  closeDrawer();
  document.body.insertAdjacentHTML('beforeend', `<div class="scrim" id="scrim"></div><aside class="drawer" id="drawer"><div class="db"><div class="skeleton" style="height:300px"></div></div></aside>`);
  $('#scrim').onclick = closeDrawer;
  const c = await api(`/api/runs/${S.runId}/influencer/${encodeURIComponent(cid)}`).catch(e => ({ error: e.message }));
  if (c.error) { $('#drawer').innerHTML = `<div class="db">${esc(c.error)}</div>`; return; }
  const m = c.metrics || {}, s = c.scan || null, a = (s && s.audience) || {}, sent = s && s.sentiment;
  const meter = (l, v) => `<div style="margin:6px 0"><div class="between small"><span>${l}</span><b>${v ?? '—'}</b></div><div class="meter"><i style="width:${v || 0}%"></i></div></div>`;
  $('#drawer').innerHTML = `<div class="dh"><div class="avs" style="width:44px;height:44px;background:${avBg(c.id)}">${initials(c.name || c.handle)}</div><div style="flex:1;min-width:0"><b style="font-size:17px">${esc(c.name || c.handle)}</b><div class="small muted">${plat(c.platform)} <a href="${esc(c.url)}" target="_blank" rel="noopener">@${esc(c.handle)} ${ico('ext')}</a></div></div>${tierPill(c.tier)}<button class="btn ghost" id="dX">${ico('x')}</button></div>
  <div class="db stack">
    <div class="grid g4">${[['Followers', short(c.followers)], ['Engagement', pctf(c.er)], ['Median views', short(c.median_views)], ['Posts / 30 days', m.posts_30d ?? '—']].map(([l, v]) => `<div class="metric"><b>${v}</b><span>${l}</span></div>`).join('')}</div>
    <div class="note info small"><b>Tier:</b> ${esc(c.tier_reason)}${/popularity/.test(c.tier_reason) ? '' : ` · popularity ${c.popularity}/100`} · authenticity ${c.authenticity}/100${(c.auth_flags || []).length ? `<ul class="ev-list">${c.auth_flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}</div>
    ${s ? `<div class="summary-box"><div class="between"><div class="eyebrow">Synopsis · ${esc(s.page_class)}</div><span class="fitring">${ring(c.correlation, { size: 64, stroke: 7, label: 'correlation' })}<small>correlation</small></span></div><div class="lead">${esc(s.synopsis)}</div></div>
      <div class="grid g2"><div class="card"><h4>Audience</h4><p class="small">${esc(a.profile || '—')}</p><div class="chips">${[a.age_band, a.gender_skew, a.geography].filter(x => x && x !== 'unclear').map(x => `<span class="chip">${esc(x)}</span>`).join('')}${(a.interests || []).map(x => `<span class="chip">${esc(x)}</span>`).join('')}</div>${(a.evidence || []).length ? `<ul class="ev-list tiny muted">${a.evidence.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>
        <div class="card"><h4>Content</h4><div class="small muted">${(s.categories || []).map(esc).join(' · ')} · ${esc(s.tone || '')}</div>${meter('Quality', s.quality)}${Object.entries(s.quality_parts || {}).map(([k, v]) => meter(k[0].toUpperCase() + k.slice(1), v)).join('')}</div></div>
      <div class="card"><h4>Audience sentiment</h4>${sent && sent.positive != null ? `<div class="sentbar" style="margin:8px 0"><i class="p" style="width:${sent.positive}%"></i><i class="u" style="width:${sent.neutral}%"></i><i class="n" style="width:${sent.negative}%"></i></div><div class="small">${sent.positive}% positive · ${sent.neutral}% neutral · ${sent.negative}% negative — ${sent.comments} real comments read. ${esc(sent.note || '')}</div>` : `<div class="small muted">${esc((sent || {}).note || 'not measured')}</div>`}</div>
      <div class="card"><h4>Fit with ${esc(S.run.run.brief.brand)}</h4><p class="small">${esc(s.fit_why || '')}</p>${(s.ideas || []).length ? `<div class="small"><b>Content ideas</b><ul class="ev-list">${s.ideas.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}${(s.risks || []).length || (s.safety || []).length ? `<div class="note small"><b>Risks:</b> ${[...(s.risks || []), ...(s.safety || [])].map(esc).join(' · ')}</div>` : ''}</div>`
    : '<div class="note small">Not content-scanned — this creator was measured but did not make the analyst shortlist (relevance, geography or tier quota).</div>'}
    <div class="grid g2"><div class="card"><h4>Brands & competitors</h4><div class="small">${s && (s.brands || []).length ? `Endorsed: ${s.brands.map(b => `<b>${esc(b.brand)}</b> <span class="muted">(${esc(b.type)})</span>`).join(', ')}` : 'No brand deals seen in recent posts'}</div>
        <div class="small" style="margin-top:6px">${(m.competitor_mentions || []).length ? `Competitor content: ${m.competitor_mentions.map(x => `${esc(x.competitor)} ${x.posts}${x.sponsored ? ` (${x.sponsored} sponsored)` : ''}`).join(', ')}` : 'No competitor mentions'}</div>
        <div class="tiny muted" style="margin-top:6px">${m.sponsored_posts} of ${m.posts_used} recent posts sponsored</div></div>
      <div class="card"><h4>Geography · ${esc(c.geo.match)}${c.geo.state ? ` · 📍 ${esc(c.geo.city ? `${c.geo.city}, ${c.geo.state}` : c.geo.state)}` : ''}</h4>${c.geo.region_match ? `<div class="small" style="margin-bottom:4px">${c.geo.region_match === 'elsewhere' ? '<span class="pill warn">outside the states/cities you chose</span>' : c.geo.region_match === 'unknown' ? '<span class="pill">state not evidenced</span>' : '<span class="pill good">in your chosen ' + esc(c.geo.region_match.replace('in ', '')) + '</span>'}</div>` : ''}<ul class="ev-list small">${(c.geo.evidence || []).map(x => `<li>${esc(x)}</li>`).join('') || '<li class="muted">no location evidence</li>'}</ul>${(c.geo.country_scores || []).length ? `<div class="tiny muted">Evidence score by country: ${c.geo.country_scores.map(x => `${esc(x.country)} ${x.score}${x.in_campaign ? '' : ' (not a campaign market)'}`).join(' · ')}</div>` : ''}${c.ig_country ? `<div class="tiny">Instagram says: account based in <b>${esc(c.ig_country)}</b></div>` : ''}${c.llm_geo ? `<div class="tiny">AI reader (${esc(c.llm_geo.confidence)}): ${esc([c.llm_geo.city, c.llm_geo.state, c.llm_geo.country].filter(Boolean).join(', '))} — “${esc((c.llm_geo.quotes || [])[0] || '')}”</div>` : ''}</div></div>
    <div class="card"><h4>How to reach ${esc(c.name || c.handle)}</h4>${contactHtml(c.contacts, { full: true })}${c.contacts && (c.contacts.blocked || []).length ? `<div class="tiny muted" style="margin-top:4px">Not read: ${c.contacts.blocked.map(b => `${esc(String(b.url).replace(/^https?:\/\//, '').slice(0, 40))} (${esc(b.status)})`).join(' · ')}</div>` : ''}</div>
    <div class="card"><div class="between"><h4>Fee</h4><span class="tiny muted">${c.fee ? esc(c.fee.basis) : ''}</span></div>${c.fee ? `<div class="small">${money(c.fee.low)} – ${money(c.fee.high)} per post · expected ${fmt(c.fee.expected_views)} views (${esc(c.fee.views_basis)}) · market index ${c.fee.market_index}</div>` : ''}
      <div class="row" style="margin-top:10px"><label class="small">Quote per post (${esc(fxOf().currency)}) <input class="input" id="dQ" type="number" min="0" style="width:140px" value="${c.quote ?? ''}"></label><button class="btn soft sm" id="dQs">${ico('check')}Use quote & re-optimise</button></div></div>
    <div class="row"><button class="btn ${c.status === 'selected' ? 'primary' : ''} sm" data-st="selected">${ico('check')}Select</button><button class="btn sm" data-st="shortlisted">${ico('star')}Shortlist</button><button class="btn danger sm" data-st="rejected">${ico('x')}Reject (exclude from the mix)</button><span class="tiny muted">status: ${esc(c.status)}</span></div>
    <div class="card"><h4>Recent posts</h4>${(c.posts || []).slice(0, 12).map(p => `<div class="post"><div class="pm">${esc((p.timestamp || '').slice(0, 10))}<br>${esc(p.type || '')}${p.sponsored ? '<br><span class="pill warn">sponsored</span>' : ''}</div><div class="cap">${esc(p.caption || '')}</div><div class="pm" style="text-align:right">${p.views != null ? `${ico('eye')} ${short(p.views)}<br>` : ''}${ico('heart')} ${short(p.likes)}<br>💬 ${short(p.comments)}${p.url ? `<br><a href="${esc(p.url)}" target="_blank" rel="noopener">open</a>` : ''}</div></div>`).join('') || '<div class="muted small">none</div>'}</div>
    <div class="tiny muted">Found via: ${[...new Set((c.sources || []).map(x => `${x.kind}: ${x.q}`))].slice(0, 6).map(esc).join(' · ')}<br>Measured by ${esc(c.data_source || '')} · ${esc((c.measured_at || '').slice(0, 16).replace('T', ' '))}</div>
  </div>`;
  $('#dX').onclick = closeDrawer;
  $$('[data-st]').forEach(b => b.onclick = async () => { await api(`/api/runs/${S.runId}/influencer/${encodeURIComponent(cid)}/status`, { method: 'POST', body: { status: b.dataset.st } }); toast(`Marked ${b.dataset.st}${b.dataset.st === 'rejected' ? ' — re-optimise the mix to replace it' : ''}`); openCreator(cid); });
  $('#dQs').onclick = async () => { const v = $('#dQ').value; $('#dQs').innerHTML = '<span class="spin"></span>Re-optimising…'; try { const r = await api(`/api/runs/${S.runId}/reoptimise`, { method: 'POST', body: { quotes: { [cid]: v === '' ? null : Number(v) } } }); toast(`Mix updated: ${r.selected} creators · ${short(r.projection.impressions)} impressions`); S.run = await api(`/api/runs/${S.runId}`); openCreator(cid); } catch (e) { toast(e.message); $('#dQs').innerHTML = 'Use quote & re-optimise'; } };
}

/* ---------------- optimal mix ---------------- */
async function mixView(el, d) {
  try { const r = await api(`/api/runs/${S.runId}/influencers?status=selected&page_size=400`); S.contactOf = Object.fromEntries(r.rows.map(x => [x.id, x.contact])); } catch { S.contactOf = {}; }
  const o = d.optimiser || {}, p = o.projection || {}, pl = o.plan || {};
  const objs = (S.state && S.state.objectives) || [];
  el.innerHTML = `<div class="stack">
    <div class="card"><div class="card-h"><h3>${ico('sliders')} What if…</h3><span class="sub">re-optimises on the measured creators in seconds — no new crawl</span></div>
      <div class="whatif"><label class="field"><span>Budget (${esc(d.budget.currency)})</span><input class="input" id="xB" type="number" value="${d.budget.amount}"></label>
        <label class="field"><span>Objective</span><select class="select" id="xO">${objs.map(x => `<option value="${x.key}" ${x.label === d.objective ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
        ${TIERS.map(t => `<label class="field"><span>${TLABEL[t]}</span><input class="input" type="number" min="0" data-xt="${t}" value="${(d.tiers_requested || {})[t] || 0}"></label>`).join('')}
        <button class="btn primary" id="xGo">${ico('refresh')}Re-optimise</button></div></div>
    <div class="grid g4"><div class="kpi k1"><span>Creators</span><b>${p.creators || 0}</b><small>${TIERS.map(t => `${((p.by_tier || {})[t] || {}).creators || 0} ${TLABEL[t].split(' ')[0]}`).join(' · ')}</small></div><div class="kpi k2"><span>Impressions</span><b>${short(p.impressions)}</b><small>${short(p.unique_reach)} unique reach</small></div><div class="kpi k3"><span>Engagements</span><b>${short(p.engagements)}</b><small>cost per engagement $${p.cpe ?? '—'}</small></div><div class="kpi k4"><span>Spend</span><b>${money(p.cost)}</b><small>${money(o.unspent)} left · CPM $${p.cpm ?? '—'}</small></div></div>
    ${pl.rationale ? `<div class="summary-box"><div class="eyebrow">Why this mix · ${esc(pl.model || '')}</div><div class="lead">${esc(pl.rationale)}</div></div>` : ''}
    ${TIERS.filter(t => (o.selected || []).some(s => s.tier === t)).map(t => `<div><div class="between" style="margin-bottom:10px"><h3>${tierPill(t)} ${(o.selected || []).filter(s => s.tier === t).length} creators</h3><span class="muted small">${esc((pl.tier_roles || {})[t] || '')}</span></div>
      <div class="ccards">${(o.selected || []).filter(s => s.tier === t).map(s => `<div class="ccard sel" data-cid="${esc(s.id)}"><div class="ctop"><div class="av" style="background:${avBg(s.id)}">${initials(s.name || s.handle)}</div><div style="min-width:0"><div class="nm">${esc(s.name || s.handle)}</div><div class="hd">${plat(s.platform, false)} @${esc(s.handle)}</div></div><span class="fitring">${ring(s.correlation, { size: 54, stroke: 6, label: 'correlation' })}</span></div>
        <div class="stats"><div><b>${short(s.followers)}</b><span>followers</span></div><div><b>${short(s.views)}</b><span>exp. views</span></div><div><b>${money(s.cost)}</b><span>${s.quoted ? 'quoted' : 'benchmark'}</span></div></div><div class="tiny" style="word-break:break-all">${S.contactOf && S.contactOf[s.id] ? esc(S.contactOf[s.id]) : '<span class="muted">no published contact — DM</span>'}</div></div>`).join('')}</div></div>`).join('')}
    <div class="grid g2"><div class="card"><div class="card-h"><h3>By platform</h3></div><table class="t"><thead><tr><th>Platform</th><th class="num">Creators</th><th class="num">Cost</th><th class="num">Impressions</th><th class="num">Unique reach</th><th class="num">Freq.</th></tr></thead><tbody>${Object.entries(p.by_platform || {}).map(([k, v]) => `<tr><td>${plat(k)}</td><td class="num">${v.creators}</td><td class="num">${money(v.cost)}</td><td class="num">${short(v.impressions)}</td><td class="num">${short(v.reach)}</td><td class="num">${v.frequency}</td></tr>`).join('')}</tbody></table><div class="tiny muted" style="margin-top:6px">${esc(p.frequency_basis || '')}</div></div>
      <div class="card"><div class="card-h"><h3>Same budget, other objectives</h3></div><table class="t"><thead><tr><th>Objective</th><th class="num">Creators</th><th class="num">Impressions</th><th class="num">Engagements</th><th class="num">CPM</th></tr></thead><tbody><tr><td><b>${esc(o.objective_label)} (chosen)</b></td><td class="num">${p.creators}</td><td class="num">${short(p.impressions)}</td><td class="num">${short(p.engagements)}</td><td class="num">$${p.cpm}</td></tr>${(o.compare || []).map(c => `<tr><td>${esc(c.objective)}</td><td class="num">${c.creators}</td><td class="num">${short(c.impressions)}</td><td class="num">${short(c.engagements)}</td><td class="num">$${c.cpm ?? '—'}</td></tr>`).join('')}</tbody></table></div></div>
    ${(pl.flighting || []).length || (pl.platform_plan || []).length ? `<div class="grid g2"><div class="card"><div class="card-h"><h3>Flighting</h3></div>${(pl.flighting || []).map((f, i) => `<div class="action"><div class="num-ic">${i + 1}</div><div><div class="at">${esc(f.phase)}</div><div class="am">${esc(f.what)}</div></div><div class="gain"><span>${esc((f.tiers || []).join(', '))}</span></div></div>`).join('')}</div>
      <div class="card"><div class="card-h"><h3>Platform plan</h3></div>${(pl.platform_plan || []).map(x => `<div style="padding:8px 0;border-bottom:1px solid var(--line-2)">${plat(x.platform)} <span class="small">${esc(x.role)}</span><div class="tiny muted">${esc((x.formats || []).join(', '))} · ${esc(x.content || '')}</div></div>`).join('')}
        ${(pl.kpis || []).length ? `<h4 style="margin-top:12px">KPIs</h4><ul class="ev-list small">${pl.kpis.map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}</div></div>` : ''}
    <div class="card"><div class="card-h"><h3>How the mix was chosen</h3></div><p class="small">${esc(o.method || '')}</p>${(o.notes || []).length ? `<ul class="ev-list small">${o.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      ${((o.swaps || {}).accepted || []).length ? `<div class="small"><b>Optimiser model swaps kept:</b> ${o.swaps.accepted.map(s => `${esc(s.out)} → ${esc(s.in)} (${esc(s.reason)})`).join('; ')}</div>` : ''}${((o.swaps || {}).rejected || []).length ? `<div class="tiny muted">Swaps refused by the code check: ${o.swaps.rejected.map(s => `${esc(s.in)}: ${esc(s.why)}`).join('; ')}</div>` : ''}</div>
  </div>`;
  $$('[data-cid]', el).forEach(x => x.onclick = () => openCreator(x.dataset.cid));
  $('#xGo').onclick = async () => { const b = $('#xGo'); b.disabled = true; b.innerHTML = '<span class="spin"></span>Optimising…'; const tiers = {}; $$('[data-xt]').forEach(i => tiers[i.dataset.xt] = Number(i.value) || 0);
    try { const r = await api(`/api/runs/${S.runId}/reoptimise`, { method: 'POST', body: { budget: Number($('#xB').value), objective: $('#xO').value, tiers } }); toast(`New mix: ${r.selected} creators`); route(); } catch (e) { toast(e.message, 5000); b.disabled = false; b.innerHTML = 'Re-optimise'; } };
}

/* ---------------- platform intelligence ---------------- */
async function platformsView(el, d) {
  if (!d.platforms.includes(S.pl)) S.pl = d.platforms[0];
  el.innerHTML = `<div class="stack"><div class="seg" id="pSeg">${d.platforms.map(p => `<button data-p="${p}" class="${S.pl === p ? 'on' : ''}">${PLABEL[p]}</button>`).join('')}</div><div id="pBody"><div class="skeleton" style="height:300px"></div></div></div>`;
  $$('#pSeg button').forEach(b => b.onclick = () => { S.pl = b.dataset.p; platformsView(el, d); });
  const r = await api(`/api/runs/${S.runId}/influencers?platform=${S.pl}&scanned=1&page_size=400`);
  const bench = (d.bench || {})[S.pl] || {};
  $('#pBody').innerHTML = `<div class="grid5" style="margin-bottom:18px">${TIERS.map(t => `<div class="sc" style="--acc:${TCOL[t]}"><div style="font:700 26px/1.1 var(--display)">${fmt(((d.grid || {})[S.pl] || {})[t] || 0)}</div><div class="n">${TLABEL[t]}</div><div class="s">median engagement ${pctf(bench[t])}</div></div>`).join('')}</div>
    ${TIERS.map(t => { const L = r.rows.filter(c => c.tier === t); return L.length ? `<div style="margin-bottom:22px"><div class="between" style="margin-bottom:10px"><h3>${tierPill(t)} ${L.length} scanned</h3></div><div class="ccards">${L.slice(0, 9).map(ccard).join('')}</div></div>` : ''; }).join('') || '<div class="card empty">No creators were content-scanned on this platform.</div>'}`;
  $$('[data-cid]', el).forEach(x => x.onclick = () => openCreator(x.dataset.cid));
}
function ccard(c) {
  return `<div class="ccard ${c.status === 'selected' ? 'sel' : ''}" data-cid="${esc(c.id)}"><div class="ctop"><div class="av" style="background:${avBg(c.id)}">${initials(c.name || c.handle)}</div><div style="min-width:0"><div class="nm">${esc(c.name || c.handle)}</div><div class="hd">@${esc(c.handle)} · ${esc(c.page_class || '')}</div></div><span class="fitring">${ring(c.correlation, { size: 54, stroke: 6, label: 'correlation' })}</span></div>
    <div class="syn">${esc(c.synopsis || '')}</div>
    <div class="stats"><div><b>${short(c.followers)}</b><span>followers</span></div><div><b>${pctf(c.er)}</b><span>engagement</span></div><div><b>${c.quality ?? '—'}</b><span>quality</span></div></div>
    <div class="row tiny muted">${c.status === 'selected' ? '<span class="pill good">in the mix</span>' : ''}<span>sentiment ${c.sentiment ?? '—'}</span><span>· geo ${esc(c.geo)}</span>${c.fee ? `<span>· ${money(c.fee.mid)}/post</span>` : ''}</div></div>`;
}

/* ---------------- competitors ---------------- */
async function competitorsView(el, d) {
  const o = d.optimiser || {}, sov = o.sov || {};
  const r = await api(`/api/runs/${S.runId}/influencers?page_size=3000`);
  const comp = r.rows.filter(c => (c.competitor || []).length);
  el.innerHTML = `<div class="stack"><div class="grid g2">
    <div class="card"><div class="card-h"><h3>Share of voice in creator content</h3><span class="sub">impressions of posts mentioning each brand</span></div>${(sov.now || []).length ? bars(sov.now.map(x => x.brand), [{ name: 'Today', values: sov.now.map(x => x.sov || 0), color: '#8e8e93' }, { name: 'With campaign', values: sov.projected.map(x => x.sov || 0), color: '#5856D6' }], { unit: '%' }) : '<div class="empty">No mentions measured.</div>'}<div class="tiny muted">${esc(sov.basis || '')}</div></div>
    <div class="card"><div class="card-h"><h3>Voice today</h3></div><table class="t"><thead><tr><th>Brand</th><th class="num">Posts</th><th class="num">Creators</th><th class="num">Impressions</th><th class="num">SOV</th></tr></thead><tbody>${(sov.now || []).map(x => `<tr><td><b>${esc(x.brand)}</b></td><td class="num">${fmt(x.posts)}</td><td class="num">${fmt(x.creators)}</td><td class="num">${short(x.impressions)}</td><td class="num">${x.sov ?? '—'}%</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><div class="card-h"><h3>Creators already making competitor content</h3><span class="sub">${comp.length} creators · a competitor deal may mean exclusivity — or a proven fit for the category</span></div><div class="scroll"><table class="t"><thead><tr><th>Creator</th><th>Tier</th><th class="num">Followers</th><th>Competitors mentioned</th><th class="num">Correlation</th></tr></thead><tbody>${comp.slice(0, 200).map(c => `<tr class="click" data-cid="${esc(c.id)}"><td>${plat(c.platform, false)} <b>${esc(c.name || c.handle)}</b> <span class="muted small">@${esc(c.handle)}</span></td><td>${tierPill(c.tier)}</td><td class="num">${short(c.followers)}</td><td>${c.competitor.map(esc).join(', ')}</td><td class="num">${c.correlation ?? '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">None found.</td></tr>'}</tbody></table></div></div>
    <div class="card"><div class="card-h"><h3>Brands endorsed by scanned creators</h3></div>${(d.brands_seen || []).length ? bars(d.brands_seen.slice(0, 14).map(b => b.brand), [{ name: 'creators', values: d.brands_seen.slice(0, 14).map(b => b.creators), color: '#FF2D55' }], { h: 240 }) : '<div class="empty">None seen.</div>'}</div></div>`;
  $$('[data-cid]', el).forEach(x => x.onclick = () => openCreator(x.dataset.cid));
}

/* ---------------- reports ---------------- */
function reportsView(el) {
  const a = ((S.state || {}).assignment || {}).designer || {}, pl = ((S.state || {}).assignment || {}).reporter || {};
  const PRE = [['shortlist', 'Creator shortlist', 'A shortlist of the recommended creators per platform with their synopsis cards'], ['pitch', 'Client pitch deck', 'A short pitch deck for the client: the mix, what it delivers, share of voice and how we run it'], ['competitors', 'Competitor report', 'Which creators work with our competitors and how our share of voice compares'], ['full', 'Full report', 'The complete report with everything']];
  const meta = x => { try { return typeof x.design === 'string' ? JSON.parse(x.design) : (x.design || {}); } catch { return {}; } };
  el.innerHTML = `<div class="stack">
    <div class="card pad-lg"><h2>Ask for a report</h2><p class="muted" style="margin:6px 0 14px">Describe the report you need. ${esc(pl.name || 'Claude')} reads your request, picks the sections and filters, and writes an opening page for exactly that — every number still comes from this run.</p>
      <div class="chips" style="margin-bottom:10px">${PRE.map(([k, l, t]) => `<span class="chip ${S.rq && S.rq.preset === k ? 'on' : ''}" data-pre="${k}" data-text="${esc(t)}">${esc(l)}</span>`).join('')}</div>
      <textarea class="input" id="rqText" rows="3" placeholder="e.g. Only micro and nano creators on Instagram and TikTok with correlation above 70, as a deck for the client · A one-page summary for the CMO">${esc((S.rq || {}).text || '')}</textarea>
      <div class="row" style="margin-top:10px;gap:14px"><span class="row" style="gap:10px">${['pdf', 'pptx', 'docx', 'xlsx'].map(f => `<label class="small"><input type="checkbox" data-rqf="${f}" ${f === 'pdf' || f === 'pptx' ? 'checked' : ''}> ${f.toUpperCase()}</label>`).join('')}</span><button class="btn primary" id="rqGo" style="margin-left:auto">${ico('sparkle')}Build my report</button></div>
      <div id="rqOut" style="margin-top:12px"></div></div>
    <div class="card pad-lg"><h2>Download the full report</h2><p class="muted" style="margin:6px 0 18px">Designed by ${esc(a.name || 'the Report Designer')} — colour system, cover, executive summary and insight headlines. Every number comes from this run.</p>
      <div class="export-grid">${[['pptx', 'PowerPoint', 'Presentation deck'], ['pdf', 'PDF', 'Print-ready, shareable'], ['docx', 'Word', 'Full report with every synopsis'], ['xlsx', 'Excel', 'Every creator and post, filterable']].map(([f, n, s]) => `<div class="card export"><div class="fi ${f}">.${f.toUpperCase()}</div><b>${n}</b><div class="small muted">${s}</div><button class="btn primary sm" style="margin-top:8px" data-f="${f}">${ico('download')}Download</button><div class="tiny muted" id="ex-${f}"></div></div>`).join('')}</div>
      <label class="small row" style="margin-top:14px"><input type="checkbox" id="redesign"> Ask the designer for a fresh look</label></div>
    <div class="card"><div class="card-h"><h3>Generated files</h3><span class="row" style="gap:8px">${S.run.reportFolder ? `<span class="tiny muted">${esc(S.run.run.brief.brand)} / ${esc(S.run.reportFolder.label)}</span>` : ''}<a class="btn sm ghost" href="#/reports">${ico('file')}All reports</a><button class="btn sm ghost" id="revealDir">${ico('ext')}Show in Finder</button></span></div>
      ${(S.run.exports || []).map(x => { const m = meta(x); return `<div class="between" style="padding:8px 0;border-bottom:1px solid var(--line-2)"><div><a href="/api/exports/file/${x.id}" class="row" style="text-decoration:none">${ico('file')}${esc(x.file)}</a>${m.title ? `<div class="tiny muted" style="margin-left:26px">${esc(m.title)}${m.request ? ` — “${esc(String(m.request).slice(0, 120))}”` : ''}</div>` : ''}</div><span class="tiny muted">${Math.round(x.bytes / 1024)} KB · ${esc(x.at)}</span></div>`; }).join('') || '<div class="muted small">Reports are being prepared in the background — refresh in a minute.</div>'}</div></div>`;
  $$('[data-pre]', el).forEach(c => c.onclick = () => { S.rq = { ...(S.rq || {}), preset: c.dataset.pre, text: c.dataset.text }; $('#rqText').value = c.dataset.text; $$('[data-pre]', el).forEach(x => x.classList.toggle('on', x === c)); });
  $('#rqGo').onclick = async () => {
    const b = $('#rqGo'), out = $('#rqOut');
    const body = { text: $('#rqText').value.trim(), preset: (S.rq || {}).preset || null, formats: $$('[data-rqf]', el).filter(x => x.checked).map(x => x.dataset.rqf) };
    S.rq = { ...body };
    if (!body.text && !body.preset) return toast('Describe the report you want, or pick a preset');
    if (!body.formats.length) body.formats = ['pdf'];
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Planning and building…'; out.innerHTML = '<div class="tiny muted">Claude is reading your request; each format takes 10–60 seconds.</div>';
    try {
      const r = await api(`/api/runs/${S.runId}/report-request`, { method: 'POST', body });
      const F = r.plan.filters || {}, scope = [(F.platforms || []).join(', '), (F.tiers || []).join(', '), F.min_fit ? `correlation ≥ ${F.min_fit}` : ''].filter(Boolean);
      out.innerHTML = `<div class="note info small"><b>${esc(r.plan.title)}</b>${r.plan.understood ? ` — ${esc(r.plan.understood)}` : ''}<br>Sections: ${r.plan.sections.map(esc).join(' · ')}${scope.length ? `<br>Scope: ${esc(scope.join(' · '))}` : ''}${r.plan.planner ? `<br><span class="tiny muted">planned by ${esc(r.plan.planner)}</span>` : ''}${r.plan.note ? `<br><span class="tiny muted">${esc(r.plan.note)}</span>` : ''}</div><div class="chips" style="margin-top:8px">${r.files.map(f => `<a class="chip" href="${f.url}">${ico('download')}${f.format.toUpperCase()} · ${Math.round(f.bytes / 1024)} KB</a>`).join('')}</div>`;
      toast(`Saved in ${S.run.run.brief.brand} / ${r.version}`); S.run = await api(`/api/runs/${S.runId}`);
    } catch (e) { out.innerHTML = `<div class="note small">${esc(e.message)}</div>`; }
    b.disabled = false; b.innerHTML = `${ico('sparkle')}Build my report`;
  };
  $('#revealDir').onclick = async () => { const r = await api(`/api/runs/${S.runId}/reveal`, { method: 'POST' }); toast(`Opened ${r.folder.split('/').slice(-2).join(' / ')}`); };
  $$('[data-f]', el).forEach(b => b.onclick = async () => {
    const f = b.dataset.f; b.disabled = true; b.innerHTML = '<span class="spin"></span>Designing…'; $(`#ex-${f}`).textContent = 'usually 20–90 seconds';
    try { const r = await api(`/api/runs/${S.runId}/export`, { method: 'POST', body: { format: f, redesign: $('#redesign').checked } }); $(`#ex-${f}`).textContent = `${Math.round(r.bytes / 1024)} KB · ready`; location.href = r.url; S.run = await api(`/api/runs/${S.runId}`); toast(`Saved in ${S.run.run.brief.brand} / ${r.version}`); return reportsView(el); }
    catch (e) { $(`#ex-${f}`).textContent = e.message; }
    b.disabled = false; b.innerHTML = `${ico('download')}Download`;
  });
}

/* ---------------- data & method ---------------- */
async function dataView(el, d) {
  const u = S.run.usage || [];
  const cl = await api(`/api/runs/${S.runId}/costs`).catch(() => null);
  el.innerHTML = `<div class="stack">
    ${cl && !cl.error ? costCard(cl) : ''}
    <div class="card"><div class="card-h"><h3>What these numbers rest on</h3></div><table class="t"><tbody>${(d.quality || []).map(q => `<tr><td style="width:24px"><span class="dot ${q.ok ? 'ok' : 'bad'}"></span></td><td><b>${esc(q.k)}</b></td><td>${esc(q.v)}</td><td class="tiny muted">${esc(q.src)}</td></tr>`).join('')}</tbody></table></div>
    <div class="grid g2"><div class="card"><div class="card-h"><h3>Data calls and their cost</h3><span class="sub">metered from each crawler run</span></div><table class="t"><thead><tr><th>Source</th><th>What</th><th class="num">Items</th><th class="num">Calls</th><th class="num">USD</th></tr></thead><tbody>${u.map(x => `<tr><td>${esc(x.source)}</td><td class="small">${esc(x.what)}</td><td class="num">${fmt(x.items)}</td><td class="num">${x.calls}</td><td class="num">$${x.usd}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">everything reused from cache</td></tr>'}</tbody></table></div>
      <div class="card"><div class="card-h"><h3>The discovery plan</h3><span class="sub">depth: ${esc(d.plan.depth)}</span></div>${(d.plan.markets || []).map(m => `<h4 style="margin-top:8px">${esc(m.market)}</h4><div class="chips" style="margin:6px 0">${m.hashtags.map(h => `<span class="chip">#${esc(h)}</span>`).join('')}</div><div class="tiny muted">${m.searches.map(esc).join(' · ')}</div>`).join('')}</div></div>
    <div class="card"><div class="card-h"><h3>Campaign as read from your brief and files</h3></div><p class="small">${esc(d.context.summary || '')}</p><div class="chips">${(d.context.themes || []).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>${(d.context.files || []).length ? `<div class="tiny muted" style="margin-top:8px">Files: ${d.context.files.map(f => `${esc(f.name)} (${fmt(f.chars)} chars)`).join(' · ')}</div>` : ''}${(d.context.avoid || []).length ? `<div class="note small" style="margin-top:8px">Avoid: ${d.context.avoid.map(esc).join(' · ')}</div>` : ''}</div>
    <div class="card"><div class="card-h"><h3>How tiers and scores are defined</h3></div><ul class="ev-list small">
      <li>Tier bands (followers): Nano ${fmt(d.bands.nano)}–${fmt(d.bands.micro)} · Micro ${fmt(d.bands.micro)}–${fmt(d.bands.macro)} · Macro ${fmt(d.bands.macro)}–${fmt(d.bands.celebrity)} · Celebrity ${fmt(d.bands.celebrity)}+ (needs popularity ≥ 60 or verification; a verified macro creator in the top 8% of reach is promoted).</li>
      <li>Small & Emerging: up to ${fmt(d.bands.emerging_max)} followers whose recent posts outperform older ones ≥ 1.8×, or views ≥ 1.5× followers, or engagement ≥ 2.2× their band's median.</li>
      <li>Engagement: Instagram/Facebook (likes + comments + shares) ÷ followers; TikTok/YouTube ÷ views — the median over the latest posts.</li>
      <li>Authenticity: anomaly flags against this run's own median for the same platform and tier.</li>
      <li>Correlation = 45% analyst brand fit + 20% category relevance + 10% geography + 10% content quality + 10% sentiment + 5% authenticity − 15 per safety flag − 20 for sponsored competitor content.</li></ul>
      <div class="row"><a class="btn sm ghost" href="#/settings">${ico('gear')}Edit tier bands and the fee benchmark</a></div></div>
  </div>`;
}

/* ================================ influencer base ================================ */
const BF = { q: '', platform: '', tier: '', market: '', state: '', category: '', min: '', max: '', source: '', measured: '', contact: '', sort: 'followers', offset: 0 };
const bqs = (extra = {}) => new URLSearchParams(Object.entries({ ...BF, ...extra }).filter(([, v]) => v !== '' && v != null)).toString();
const ALLP = ['instagram', 'youtube', 'tiktok', 'facebook', 'x', 'linkedin', 'snapchat', 'twitch', 'pinterest', 'threads'];
const PNAME = p => PLABEL[p] || { x: 'X', linkedin: 'LinkedIn', snapchat: 'Snapchat', twitch: 'Twitch', pinterest: 'Pinterest', threads: 'Threads' }[p] || p;
async function basePage() {
  crumb(`${ico('users')}<span>Influencer base</span>`, `<button class="btn soft" id="bImpTop">${ico('upload')}Import a database</button><a class="btn primary" href="#/new">${ico('plus')}New discovery</a>`);
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:300px"></div></div>';
  const st = await api('/api/base/stats');
  const mk = (S.state && S.state.markets) || [];
  const measured = st.by_platform.reduce((a, x) => a + (x.measured || 0), 0);
  view().innerHTML = `<div class="page stack">
    <div class="between"><div><h1>Influencer base</h1><div class="muted" style="margin-top:4px">Every creator any discovery found, plus every list you import — merged per platform and handle, growing with each run.</div></div></div>
    <div class="grid g4"><div class="kpi k1"><span>Creators in the base</span><b>${fmt(st.total)}</b><small>${st.by_platform.map(x => `${PNAME(x.platform)} ${short(x.n)}`).join(' · ') || 'run a discovery or import a list'}</small></div>
      <div class="kpi k2"><span>Measured from their own page</span><b>${fmt(measured)}</b><small>${st.total ? Math.round(100 * measured / st.total) : 0}% of the base · followers, engagement, views</small></div>
      <div class="kpi k3"><span>Imported from your files</span><b>${fmt(st.imported)}</b><small>${st.imports.filter(i => i.status === 'done').length} import(s)</small></div>
      <div class="kpi k4"><span>With contact details</span><b>${fmt(st.contact)}</b><small>email, phone or manager</small></div></div>
    <div id="bImport"></div>
    <div class="card"><div class="stack" style="gap:12px">
      <div class="row" style="gap:12px"><input class="input" id="bQ" placeholder="Search name, handle, bio, category, brand, market…" value="${esc(BF.q)}" style="flex:1;min-width:240px">
        <select class="select" id="bSort" style="width:auto">${[['followers', 'Most followers'], ['er', 'Highest engagement'], ['quality', 'Best content quality'], ['recent', 'Recently seen'], ['name', 'Name A–Z']].map(([k, l]) => `<option value="${k}" ${BF.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="row" style="gap:10px"><div class="seg" id="bPl"><button data-v="" class="${!BF.platform ? 'on' : ''}">All</button>${['instagram', 'youtube', 'tiktok', 'facebook'].map(p => `<button data-v="${p}" class="${BF.platform === p ? 'on' : ''}">${PLABEL[p]}</button>`).join('')}<button data-v="x" class="${BF.platform === 'x' ? 'on' : ''}">X</button><button data-v="linkedin" class="${BF.platform === 'linkedin' ? 'on' : ''}">LinkedIn</button></div>
        <div class="seg" id="bTi"><button data-v="" class="${!BF.tier ? 'on' : ''}">All tiers</button>${[...TIERS, 'below'].map(t => `<button data-v="${t}" class="${BF.tier === t ? 'on' : ''}">${TLABEL[t]}</button>`).join('')}</div></div>
      <div class="whatif" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <label class="field"><span>Market</span><input class="input" id="bMk" list="bMkL" value="${esc(BF.market)}" placeholder="any"><datalist id="bMkL">${mk.map(m => `<option value="${esc(m.name)}">`).join('')}</datalist></label>
        <label class="field"><span>State / city</span><input class="input" id="bSt" list="bStL" value="${esc(BF.state)}" placeholder="any"><datalist id="bStL">${(st.states || []).map(x => `<option value="${esc(x.state)}">${x.n} creators</option>`).join('')}</datalist></label>
        <label class="field"><span>Category</span><input class="input" id="bCat" value="${esc(BF.category)}" placeholder="e.g. fitness"></label>
        <label class="field"><span>Followers from</span><input class="input" id="bMin" type="number" min="0" value="${esc(BF.min)}" placeholder="0"></label>
        <label class="field"><span>Followers to</span><input class="input" id="bMax" type="number" min="0" value="${esc(BF.max)}" placeholder="any"></label>
        <label class="field"><span>Source</span><select class="select" id="bSrc"><option value="">Discovered + imported</option><option value="discovered" ${BF.source === 'discovered' ? 'selected' : ''}>Found by discovery</option><option value="imported" ${BF.source === 'imported' ? 'selected' : ''}>Imported from files</option></select></label>
        <label class="field"><span>Numbers</span><select class="select" id="bMe"><option value="">Any</option><option value="1" ${BF.measured === '1' ? 'selected' : ''}>Measured from their page</option><option value="0" ${BF.measured === '0' ? 'selected' : ''}>Not yet measured</option></select></label>
        <label class="field"><span>Contact</span><select class="select" id="bCo"><option value="">Any</option><option value="1" ${BF.contact === '1' ? 'selected' : ''}>Has contact details</option></select></label>
        <button class="btn ghost" id="bClear">${ico('x')}Clear filters</button></div></div></div>
    <div class="card"><div class="card-h"><h3 id="bTot">Creators</h3><div class="row" style="gap:8px"><span class="small muted">Download these:</span>${[['xlsx', 'Excel'], ['pdf', 'PDF'], ['docx', 'Word'], ['csv', 'CSV']].map(([f, l]) => `<button class="btn sm ${f === 'xlsx' ? 'primary' : ''}" data-dl="${f}">${ico('download')}${l}</button>`).join('')}<button class="btn sm ghost" id="bContacts" title="Collect published contacts for every creator in the base and update every run and its reports (free: our own crawler)">${ico('flag')}Find contacts for everyone</button><button class="btn sm ghost" id="bMeasure" title="Re-read followers, engagement and views from each creator's own page">${ico('refresh')}Refresh numbers</button></div></div>
      <div id="bNote"></div>
      <div class="scroll" style="max-height:none"><table class="t"><thead><tr><th>Creator</th><th>Tier</th><th class="num">Followers</th><th class="num">Engagement</th><th>Country</th><th>State / city</th><th>Categories</th><th>Contact</th><th>Source</th><th>Last seen</th></tr></thead><tbody id="bBody"><tr><td colspan="9"><div class="skeleton" style="height:120px"></div></td></tr></tbody></table></div>
      <div class="between" style="margin-top:12px"><span class="small muted" id="bPage"></span><span class="row"><button class="btn sm" id="bPrev">${ico('back')}Previous</button><button class="btn sm" id="bNext">Next${ico('arrow')}</button></span></div></div>
    ${st.imports.length ? `<div class="card"><div class="card-h"><h3>Imports</h3></div><table class="t"><thead><tr><th>File</th><th>When</th><th>How it was read</th><th class="num">Creators</th><th class="num">New</th><th>Status</th></tr></thead><tbody>${st.imports.map(i => `<tr><td><b>${esc(i.name)}</b></td><td class="small">${esc(i.at)}</td><td class="small muted">${esc(i.method || '')}${i.model ? ` · ${esc(i.model)}` : ''}</td><td class="num">${fmt(i.stats.records)}</td><td class="num">${fmt(i.stats.committed ? i.stats.committed.added : i.stats.new)}</td><td><span class="pill ${i.status === 'done' ? 'good' : 'warn'}">${i.status === 'done' ? 'added' : 'preview — not added'}</span></td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;
  const load = async () => {
    const r = await api(`/api/base?${bqs({ limit: 50 })}`);
    $('#bTot').textContent = `${fmt(r.total)} creators`;
    $('#bBody').innerHTML = r.rows.map(c => `<tr class="click" data-bid="${esc(c.id)}"><td><div class="row" style="flex-wrap:nowrap;gap:10px"><div class="avs" style="width:34px;height:34px;font-size:12px;background:${avBg(c.id)}">${initials(c.name || c.handle)}</div><div style="min-width:0"><b>${esc(c.name || c.handle)}</b><div class="tiny muted">${PICO[c.platform] ? plat(c.platform, false) : `<span class="pill">${esc(PNAME(c.platform))}</span>`} @${esc(c.handle)}</div></div></div></td>
      <td>${c.tier ? tierPill(c.tier) : '<span class="muted">—</span>'}</td><td class="num">${short(c.followers)}<div class="tiny muted">${/^measured/.test(c.followers_src || '') ? 'measured' : c.followers != null ? 'imported' : ''}</div></td><td class="num">${pctf(c.er)}</td>
      <td class="small">${esc([...new Set([c.country, ...(c.markets || [])].filter(Boolean))].slice(0, 2).join(', '))}</td><td class="small">${c.state || c.city ? `📍 ${esc([c.city, c.state].filter(Boolean).join(', '))}` : ''}</td><td class="small">${esc((c.categories || []).slice(0, 3).join(', '))}</td>
      <td class="small">${c.email || c.phone || c.contact ? '<span class="pill good">yes</span>' : ''}</td><td class="tiny">${(c.sources || []).map(x => /^import/.test(x) ? 'import' : x).filter((v, i, a) => a.indexOf(v) === i).map(esc).join(', ')}</td><td class="tiny muted">${esc(String(c.last_seen || '').slice(0, 10))}</td></tr>`).join('') || `<tr><td colspan="10" class="empty">${st.total ? 'No creators match these filters.' : 'The base is empty — run a discovery or import a list.'}</td></tr>`;
    $('#bPage').textContent = r.total ? `${fmt(r.offset + 1)}–${fmt(r.offset + r.rows.length)} of ${fmt(r.total)}` : '';
    $('#bPrev').disabled = r.offset <= 0; $('#bNext').disabled = r.offset + r.rows.length >= r.total;
    $$('[data-bid]').forEach(x => x.onclick = () => openBase(x.dataset.bid));
  };
  const reset = () => { BF.offset = 0; load(); };
  let t; $('#bQ').oninput = e => { clearTimeout(t); t = setTimeout(() => { BF.q = e.target.value.trim(); reset(); }, 250); };
  const seg = (id, key) => $$(`#${id} button`).forEach(b => b.onclick = () => { BF[key] = b.dataset.v; $$(`#${id} button`).forEach(x => x.classList.toggle('on', x === b)); reset(); });
  seg('bPl', 'platform'); seg('bTi', 'tier');
  for (const [id, key] of [['bSort', 'sort'], ['bSrc', 'source'], ['bMe', 'measured'], ['bCo', 'contact']]) $(`#${id}`).onchange = e => { BF[key] = e.target.value; reset(); };
  for (const [id, key] of [['bMk', 'market'], ['bSt', 'state'], ['bCat', 'category'], ['bMin', 'min'], ['bMax', 'max']]) $(`#${id}`).onchange = e => { BF[key] = e.target.value.trim(); reset(); };
  $('#bClear').onclick = () => { Object.assign(BF, { q: '', platform: '', tier: '', market: '', state: '', category: '', min: '', max: '', source: '', measured: '', contact: '', offset: 0 }); basePage(); };
  $('#bPrev').onclick = () => { BF.offset = Math.max(0, BF.offset - 50); load(); };
  $('#bNext').onclick = () => { BF.offset += 50; load(); };
  $$('[data-dl]').forEach(b => b.onclick = async () => {
    const f = b.dataset.dl, label = b.innerHTML;
    if (f === 'csv') { location.href = `/api/base/export?${bqs({ format: 'csv', offset: '' })}`; return; }
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Building…';
    try {
      const r = await fetch(`/api/base/export?${bqs({ format: f, offset: '' })}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      const blob = await r.blob(), name = (r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name ? name[1] : `influencer-base.${f}`; a.click();
      toast(`${fmt(Number(r.headers.get('X-Rows')))} creators · also saved in Reports / Influencer base`);
    } catch (e) { toast(e.message, 6000); }
    b.disabled = false; b.innerHTML = label;
  });
  const pollContacts = async () => { const j = await api('/api/contacts/backfill'); if (j.status === 'running') { $('#bNote').innerHTML = `<div class="note info small"><span class="spin"></span> ${esc((j.log || []).slice(-1)[0] || 'Collecting contact details…')}</div>`; return setTimeout(pollContacts, 4000); } if (j.status === 'done') { $('#bNote').innerHTML = `<div class="note info small">Contacts collected: ${fmt(j.with_contact)} of ${fmt(j.creators)} creators publish one · ${j.runs} run(s) and their reports updated.</div>`; load(); } else if (j.status === 'error') $('#bNote').innerHTML = `<div class="note small">${esc(j.error)}</div>`; };
  $('#bContacts').onclick = async () => { if (!confirm('Collect published contact details (bio, channel description, Facebook page, their websites) for every creator in the base, then update every past run and rebuild its reports?\n\nFree — uses our own crawler. Takes a few minutes.')) return; try { await api('/api/contacts/backfill', { method: 'POST' }); pollContacts(); } catch (e) { toast(e.message, 6000); } };
  api('/api/contacts/backfill').then(j => { if (j.status === 'running') pollContacts(); }).catch(() => {});
  $('#bMeasure').onclick = async () => {
    const n = Math.min(300, Number(($('#bTot').textContent.match(/[\d,]+/) || ['0'])[0].replace(/,/g, '')));
    if (!n) return toast('No creators in this selection');
    if (!confirm(`Re-measure ${n} creator(s) from their own pages (top ${n} of this list by the current sort)?\n\nThis uses the Apify crawlers — roughly $${(n * 0.03).toFixed(2)}–$${(n * 0.05).toFixed(2)}.`)) return;
    try { await api('/api/base/measure', { method: 'POST', body: { filters: { ...BF, offset: 0 }, max: n } }); $('#bNote').innerHTML = '<div class="note info small"><span class="spin"></span> Refreshing numbers from each creator\'s own page — this page updates when it finishes.</div>'; pollMeasure(); } catch (e) { toast(e.message, 6000); }
  };
  const pollMeasure = async () => { const s = await api('/api/base/stats'); const j = s.measure; if (j && j.status === 'running') return setTimeout(pollMeasure, 5000); if (j) $('#bNote').innerHTML = `<div class="note ${j.status === 'done' ? 'info' : ''} small">${j.status === 'done' ? `Refreshed ${fmt(j.measured)} creators (${fmt(j.added)} new, ${fmt(j.updated)} updated).` : `Refresh failed: ${esc(j.error || '')}`}</div>`; load(); };
  if (st.measure && st.measure.status === 'running') { $('#bNote').innerHTML = '<div class="note info small"><span class="spin"></span> A refresh is running…</div>'; pollMeasure(); }
  const showImport = () => { importCard($('#bImport')); $('#bImport').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $('#bImpTop').onclick = showImport;
  if (!st.total) importCard($('#bImport'));
  load();
}

function importCard(el) {
  el.innerHTML = `<div class="card pad-lg"><div class="card-h"><h2>${ico('upload')} Import an influencer database</h2><span class="sub">any format · Excel (.xlsx, .xls), CSV, JSON, Word, PowerPoint, PDF, text</span></div>
    <p class="muted" style="margin:0 0 14px">${esc(((S.state || {}).assignment || {}).importer ? S.state.assignment.importer.name : 'Claude')} reads your file — whatever the columns are called, in any language, one platform per row or several per row, or a media kit with no table at all — and maps it into the base. You see exactly what will be added before anything is saved. Numbers measured from a creator's own page always win over imported ones.</p>
    <div class="drop" id="iDrop"><div class="big">🗂️</div><b>Drop a file here</b> or click to choose<div class="tiny muted" style="margin-top:4px">up to 30 MB · read on this computer</div><input type="file" id="iFile" hidden accept=".xlsx,.xlsm,.xls,.csv,.tsv,.txt,.md,.json,.docx,.pptx,.pdf"></div>
    <div id="iOut" style="margin-top:14px"></div></div>`;
  const drop = $('#iDrop'), input = $('#iFile');
  drop.onclick = () => input.click();
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) go(e.dataTransfer.files[0]); };
  input.onchange = () => input.files[0] && go(input.files[0]);
  async function go(f) {
    const out = $('#iOut');
    out.innerHTML = `<div class="live-line"><span class="spin"></span><span>Uploading ${esc(f.name)}…</span></div>`;
    try {
      const r = await fetch('/api/upload', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(f.name), 'Content-Type': f.type || 'application/octet-stream' }, body: f });
      const up = await r.json(); if (!r.ok) throw new Error(up.error || 'upload failed');
      out.innerHTML = `<div class="live-line"><span class="spin"></span><span>Claude is reading ${esc(f.name)} and mapping its columns… (usually 10–60 seconds; long PDFs longer)</span></div>`;
      const p = await api('/api/base/import', { method: 'POST', body: { upload_id: up.id } });
      const FL = { name: 'Name', handle: 'Handle', url: 'Profile link', platform: 'Platform', followers: 'Followers', er: 'Engagement rate', avg_views: 'Average views', country: 'Country', state: 'State / region', city: 'City', category: 'Category', email: 'Email', phone: 'Phone', contact: 'Contact / manager', rate: 'Rate / fee', notes: 'Notes', bio: 'Bio', verified: 'Verified', ignore: '— ignored —' };
      const fl = v => FL[v] || v.replace(/^(\w+)_(handle|url|followers)$/, (_, pl, k) => `${PNAME(pl)} ${k === 'url' ? 'link' : k}`);
      out.innerHTML = `<div class="stack">
        <div class="grid g4"><div class="metric"><b>${fmt(p.stats.records)}</b><span>creators read</span></div><div class="metric"><b style="color:var(--good)">${fmt(p.stats.new)}</b><span>new to the base</span></div><div class="metric"><b>${fmt(p.stats.already)}</b><span>already in the base (merged)</span></div><div class="metric"><b>${fmt(p.stats.with_contact)}</b><span>with contact details</span></div></div>
        <div class="small muted">${Object.entries(p.stats.per_platform || {}).map(([k, v]) => `${esc(PNAME(k))} ${fmt(v)}`).join(' · ')} · ${p.method === 'text' ? `read from the document text (${p.stats.text_parts} part(s))` : `${p.stats.tables} table(s), ${fmt(p.stats.rows)} rows`} · by ${esc(p.model || '')}</div>
        ${p.mapping.map(m => `<details class="card" ${p.mapping.length === 1 ? 'open' : ''}><summary><b>How "${esc(m.table)}" was understood</b> <span class="muted small">— ${fmt(m.rows)} rows → ${fmt(m.records)} creators${m.default_platform ? ` · whole table is ${esc(PNAME(m.default_platform))}` : ''}${m.followers_multiplier > 1 ? ` · followers ×${fmt(m.followers_multiplier)}` : ''}</span></summary>
          <div class="chips" style="margin-top:10px">${Object.entries(m.mapping).map(([c, v]) => `<span class="chip ${v === 'ignore' ? 'added' : ''}"><b>${esc(c)}</b> → ${esc(fl(v))}</span>`).join('')}</div></details>`).join('')}
        ${p.issues.length ? `<div class="note small"><b>Notes:</b><ul class="ev-list">${p.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>` : ''}
        <div class="scroll" style="max-height:340px"><table class="t"><thead><tr><th>Platform</th><th>Handle</th><th>Name</th><th class="num">Followers</th><th>Category</th><th>Country</th><th>Contact</th></tr></thead><tbody>${p.sample.map(x => `<tr><td>${esc(PNAME(x.platform))}</td><td>@${esc(x.handle)}</td><td>${esc(x.name || '')}</td><td class="num">${short(x.followers)}</td><td class="small">${esc((x.categories || []).join(', '))}</td><td class="small">${esc(x.country || '')}</td><td class="small">${esc([x.email, x.phone, x.contact].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table></div>
        ${p.stats.records > 25 ? `<div class="tiny muted">Showing 25 of ${fmt(p.stats.records)}.</div>` : ''}
        <div class="row">${p.stats.records ? `<button class="btn primary lg" id="iCommit">${ico('check')}Add ${fmt(p.stats.records)} creators to the base</button>` : '<span class="muted">Nothing to add from this file.</span>'}<button class="btn ghost" id="iCancel">Discard</button></div></div>`;
      if ($('#iCommit')) $('#iCommit').onclick = async () => { $('#iCommit').disabled = true; $('#iCommit').innerHTML = '<span class="spin"></span>Adding…'; try { const c = await api(`/api/base/import/${p.id}/commit`, { method: 'POST' }); toast(`${fmt(c.added)} new · ${fmt(c.updated)} merged · ${fmt(c.total)} creators in the base`, 5000); basePage(); } catch (e) { toast(e.message, 6000); } };
      $('#iCancel').onclick = () => { el.innerHTML = ''; };
    } catch (e) { out.innerHTML = `<div class="note">${esc(e.message)}</div>`; }
  }
}

async function openBase(id) {
  closeDrawer();
  document.body.insertAdjacentHTML('beforeend', `<div class="scrim" id="scrim"></div><aside class="drawer" id="drawer"><div class="db"><div class="skeleton" style="height:300px"></div></div></aside>`);
  $('#scrim').onclick = closeDrawer;
  const c = await api(`/api/base/item/${encodeURIComponent(id)}`).catch(e => ({ error: e.message }));
  if (c.error) { $('#drawer').innerHTML = `<div class="db">${esc(c.error)}</div>`; return; }
  const a = c.audience || {};
  const kv = (k, v) => v == null || v === '' || (Array.isArray(v) && !v.length) ? '' : `<tr><td class="muted small" style="width:150px">${k}</td><td class="small">${Array.isArray(v) ? v.map(esc).join(', ') : esc(v)}</td></tr>`;
  $('#drawer').innerHTML = `<div class="dh"><div class="avs" style="background:${avBg(c.id)}">${initials(c.name || c.handle)}</div><div style="flex:1;min-width:0"><b style="font-size:17px">${esc(c.name || c.handle)}</b><div class="small muted">${PICO[c.platform] ? plat(c.platform) : esc(PNAME(c.platform))} ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">@${esc(c.handle)} ${ico('ext')}</a>` : `@${esc(c.handle)}`}</div></div>${c.tier ? tierPill(c.tier) : ''}<button class="btn ghost" id="dX">${ico('x')}</button></div>
  <div class="db stack">
    <div class="grid g4">${[['Followers', short(c.followers)], ['Engagement', pctf(c.er)], ['Median views', short(c.median_views)], ['Posts / 30 days', c.posts_30d ?? '—']].map(([l, v]) => `<div class="metric"><b>${v}</b><span>${l}</span></div>`).join('')}</div>
    <div class="tiny muted">Followers: ${esc(c.followers_src || 'unknown')}${c.measured_at ? ` · last measured ${esc(String(c.measured_at).slice(0, 10))}` : ' · not yet measured from the creator\'s page'}</div>
    ${c.synopsis ? `<div class="summary-box"><div class="eyebrow">Synopsis${c.page_class ? ` · ${esc(c.page_class)}` : ''}</div><div class="lead">${esc(c.synopsis)}</div></div>` : ''}
    <div class="card"><table class="t"><tbody>${kv('Bio', c.bio)}${kv('Country', c.country)}${kv('State', c.state)}${kv('City', c.city)}${kv('Markets', c.markets)}${kv('Categories', c.categories)}${kv('Audience', a.profile)}${kv('Content quality', c.quality != null ? `${c.quality}/100` : null)}${kv('Sentiment', c.sentiment != null ? `${c.sentiment}/100` : null)}${kv('Authenticity', c.authenticity != null ? `${c.authenticity}/100` : null)}${kv('Brands endorsed', c.brands)}
      ${kv('Email', c.email)}${kv('Phone', c.phone)}${kv('Contact', c.contact)}${kv('Rate note', c.rate_note)}${kv('Notes', c.notes)}${kv('Sources', c.sources)}${kv('Found for', c.briefs)}${kv('First seen', String(c.first_seen || '').slice(0, 10))}${kv('Last seen', String(c.last_seen || '').slice(0, 10))}</tbody></table></div>
    <div class="card"><h4>How to reach them</h4>${contactHtml(c.contacts, { full: true })}${c.contacts && c.contacts.checked_at ? `<div class="tiny muted">checked ${esc(String(c.contacts.checked_at).slice(0, 10))}</div>` : ''}</div>
    ${(c.runs || []).length ? `<div class="small">Appeared in runs: ${c.runs.map(r => `<a href="#/run/${r}/creators">#${r}</a>`).join(' · ')}</div>` : ''}
    ${c.profile && (c.profile.posts || []).length ? `<div class="card"><h4>Recent posts (last measurement)</h4>${c.profile.posts.slice(0, 8).map(p => `<div class="post"><div class="pm">${esc((p.timestamp || '').slice(0, 10))}<br>${esc(p.type || '')}</div><div class="cap">${esc(p.caption || '')}</div><div class="pm" style="text-align:right">${p.views != null ? `${ico('eye')} ${short(p.views)}<br>` : ''}${ico('heart')} ${short(p.likes)}${p.url ? `<br><a href="${esc(p.url)}" target="_blank" rel="noopener">open</a>` : ''}</div></div>`).join('')}</div>` : ''}
    <div class="row"><button class="btn danger sm" id="dDel">${ico('x')}Remove from the base</button></div>
  </div>`;
  $('#dX').onclick = closeDrawer;
  $('#dDel').onclick = async () => { if (!confirm(`Remove @${c.handle} from the influencer base? It comes back if a later discovery finds it again.`)) return; await api(`/api/base/item/${encodeURIComponent(id)}`, { method: 'DELETE' }); closeDrawer(); toast('Removed'); basePage(); };
}

function costCard(cl) {
  return `<div class="card"><div class="card-h"><h3>${ico('money')} Cost log</h3><span class="sub">approximate · every paid call of this run, metered as it happened</span></div>
    <div class="grid g4"><div class="metric"><b>$${cl.total_usd.toFixed(2)}</b><span>total${cl.currency !== 'USD' && cl.total_local != null ? ` · ≈ ${esc(cl.currency)} ${fmt(Math.round(cl.total_local))}` : ''}</span></div><div class="metric"><b>$${cl.data_usd.toFixed(2)}</b><span>crawlers & data</span></div><div class="metric"><b>$${cl.ai_usd.toFixed(2)}</b><span>AI models</span></div><div class="metric"><b>${cl.estimate_usd != null ? '$' + cl.estimate_usd : '—'}</b><span>crawler estimate before the run${cl.minutes ? ` · ran ${cl.minutes} min` : ''}</span></div></div>
    <div class="grid g2" style="margin-top:14px"><table class="t"><thead><tr><th>Stage</th><th class="num">Calls</th><th class="num">USD</th></tr></thead><tbody>${cl.by_stage.map(x => `<tr><td>${esc(x.label)}</td><td class="num">${x.calls}${x.reused ? ` <span class="tiny muted">(${x.reused} reused)</span>` : ''}</td><td class="num">$${x.usd.toFixed(3)}</td></tr>`).join('')}</tbody></table>
      <table class="t"><thead><tr><th>Source</th><th class="num">Calls</th><th class="num">USD</th></tr></thead><tbody>${cl.by_source.map(x => `<tr><td class="small">${esc(x.source)}</td><td class="num">${x.calls}</td><td class="num">$${x.usd.toFixed(3)}</td></tr>`).join('')}</tbody></table></div>
    <details style="margin-top:10px"><summary class="small">Every call (${cl.calls.length})</summary><div class="scroll"><table class="t"><thead><tr><th>When</th><th>Stage</th><th>What</th><th>Model / actor</th><th class="num">Items</th><th class="num">USD</th></tr></thead><tbody>${cl.calls.map(c => `<tr><td class="tiny">${esc(String(c.at).slice(11, 19))}</td><td class="small">${esc(c.stage)}</td><td class="small">${esc(c.what)}</td><td class="tiny muted">${esc(c.model)}</td><td class="num">${fmt(c.items)}</td><td class="num">${c.reused ? '<span class="muted">reused</span>' : '$' + c.usd.toFixed(4)}</td></tr>`).join('')}</tbody></table></div></details>
    <ul class="ev-list tiny muted">${cl.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`;
}

/* ================================ reports library ================================ */
async function reportsLibrary() {
  crumb(`${ico('file')}<span>Reports</span>`, `<button class="btn" id="openRoot">${ico('ext')}Open reports folder</button>`);
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:240px"></div></div>';
  const R = await api('/api/reports');
  const FMT = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel' };
  const reveal = async folder => { const r = await api('/api/reports/reveal', { method: 'POST', body: { folder } }); toast(`Opened ${r.folder.replace(R.root, 'influencer++ Reports')}`); };
  view().innerHTML = `<div class="page stack"><div class="note info"><b>Where your reports are saved:</b> <code>${esc(R.root)}</code> — one folder per brand, one folder per run named <b>Version_Date</b>. Change it in <a href="#/settings">Settings</a>.</div>
    ${R.brands.length ? R.brands.map(b => `<div class="card"><div class="card-h"><h3>📁 ${esc(b.brand)}</h3><button class="btn sm ghost" data-reveal="${esc(b.folder)}">${ico('ext')}Show in Finder</button></div>
      <div class="scroll"><table class="t"><thead><tr><th>Version folder</th><th>Run</th><th>Scope</th><th>Files</th><th></th></tr></thead><tbody>${b.versions.map(v => `<tr><td><b>📂 ${esc(v.label)}</b></td><td class="small"><a href="#/run/${v.run_id}/overview">Run #${v.run_id}</a> <span class="tiny muted">${esc(v.status)}</span></td><td class="small muted">${esc(v.scope)}</td>
        <td>${v.files.length ? `<div class="chips">${v.files.map(f => `<a class="chip" href="/api/exports/file/${f.id}" title="${esc(f.file)}">${ico('download')}${FMT[f.format] || f.format}</a>`).join('')}</div>` : `<span class="tiny muted">no reports yet</span>`}</td><td>${v.files.length ? `<button class="btn sm ghost" data-reveal="${esc(v.folder)}">${ico('ext')}Open</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`).join('') : '<div class="card empty"><div class="big">📁</div>No runs yet.</div>'}</div>`;
  $('#openRoot').onclick = () => reveal(R.root);
  $$('[data-reveal]').forEach(b => b.onclick = () => reveal(b.dataset.reveal));
}

/* ================================ settings ================================ */
async function settingsPage() {
  crumb(`${ico('gear')}<span>Settings</span>`, '');
  view().innerHTML = '<div class="page"><div class="skeleton" style="height:300px"></div></div>';
  S.state = await api('/api/state');
  const st = S.state, test = st.lastTest || {}, o = st.options;
  const [models, rc] = await Promise.all([api('/api/models'), api('/api/rate-card')]);
  const tn = { openrouter_key: 'openrouter', anthropic_key: 'anthropic', apify_token: 'apify', youtube_api_key: 'youtube', meta_access_token: 'meta', dfs_api_key: 'dataforseo' };
  const groups = {}; for (const k of st.keys) (groups[k.group] = groups[k.group] || []).push(k);
  const working = Object.values(test).filter(t => t.ok).length;
  view().innerHTML = `<div class="page stack">
    <div class="between"><div><h1>Settings</h1><div class="muted" style="margin-top:4px">Connections, search depth, tiers, the fee benchmark and which AI model does what.</div></div>
      <div class="row"><button class="btn soft" id="sImport">${ico('sparkle')}Import keys from my other apps</button><button class="btn" id="sTest">${ico('refresh')}Test connections</button></div></div>
    <div id="sImp"></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Connections</h3><span class="sub">${st.lastTest ? `${working} of ${Object.keys(test).length} working` : 'press Test connections'}</span></div>
        ${Object.entries(groups).map(([g, ks]) => `<div class="tiny muted" style="text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin:14px 0 2px">${esc(g)}</div>${ks.map(k => { const t = test[tn[k.name]]; return `<div class="krow"><div><div class="lbl"><span class="dot ${t ? (t.ok ? 'ok' : 'bad') : ''}"></span>${esc(k.label)}</div><div class="src">${k.set ? `connected · ${esc(k.source)} · ${esc(k.preview)}` : 'not set'}</div></div><input class="input" data-key="${k.name}" type="${k.secret ? 'password' : 'text'}" autocomplete="new-password" placeholder="${k.set ? 'leave blank to keep' : esc(k.hint || 'paste here')}">${t ? `<div class="det ${t.ok ? '' : 'down'}">${esc(t.detail)}</div>` : ''}</div>`; }).join('')}`).join('')}
        <div class="note info small" style="margin-top:12px"><b>YouTube Data API key</b> (free, no OAuth): console.cloud.google.com → enable "YouTube Data API v3" → Credentials → Create API key. It adds channel country, the paid-placement flag and real comments at no cost.</div>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="sSave">${ico('check')}Save & test</button></div></div>
      <div class="stack">
        <div class="card"><div class="card-h"><h3>Search depth & speed</h3></div>
          <div class="krow"><div class="lbl">Default depth</div><select class="select" data-opt="depth">${['fast', 'standard', 'exhaustive'].map(v => `<option ${o.depth === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
          ${[['scan_cap', 'Creators content-scanned per run (max)'], ['scan_parallel', 'Analyst batches in parallel'], ['apify_parallel', 'Crawler runs in parallel (Apify memory)'], ['creator_ttl_days', 'Reuse a creator\'s measurement for (days)'], ['reports_dir', 'Reports folder (blank = ~/Downloads/influencer++ Reports)']].map(([k, l]) => `<div class="krow"><div class="lbl">${l}</div><input class="input" data-opt="${k}" value="${esc(o[k])}"></div>`).join('')}
          <div class="krow"><div class="lbl">Sample real audience comments</div><select class="select" data-opt="comment_sample"><option value="on" ${o.comment_sample !== 'off' ? 'selected' : ''}>On — sentiment is counted from real comments</option><option value="off" ${o.comment_sample === 'off' ? 'selected' : ''}>Off (cheaper)</option></select></div>
          <div class="krow"><div class="lbl">Country evidence needed to be shortlisted</div><select class="select" data-opt="geo_min"><option value="likely" ${o.geo_min !== 'confirmed' ? 'selected' : ''}>Confirmed or likely</option><option value="confirmed" ${o.geo_min === 'confirmed' ? 'selected' : ''}>Confirmed only (strictest)</option></select></div>
          <div class="krow"><div class="lbl">When you choose states / cities</div><select class="select" data-opt="region_strict"><option value="on" ${!['city', 'off'].includes(o.region_strict) ? 'selected' : ''}>The creator's state must be one you chose</option><option value="city" ${o.region_strict === 'city' ? 'selected' : ''}>For cities: the exact city must be evidenced</option><option value="off" ${o.region_strict === 'off' ? 'selected' : ''}>Prefer them, but allow the rest of the country</option></select></div>
          <div class="krow"><div class="lbl">Ask Instagram where unclear accounts are based ("About this account", ~$0.008 per profile)</div><select class="select" data-opt="ig_about"><option value="on" ${o.ig_about !== 'off' ? 'selected' : ''}>On (most accurate)</option><option value="off" ${o.ig_about === 'off' ? 'selected' : ''}>Off</option></select></div>
          <div class="row" style="margin-top:12px"><button class="btn primary" id="sOpts">${ico('check')}Save</button><span class="tiny muted">Python harness: ${st.python.ok ? `${st.python.arch} · Selenium ${st.python.selenium} · Scrapy ${st.python.scrapy}` : esc(st.python.error)}</span></div></div>
        <div class="card"><div class="card-h"><h3>AI models</h3><span class="sub">open-weight models via OpenRouter for the bulk work · Claude for reports</span></div>
          ${Object.entries(st.agents).map(([k, a]) => `<div class="mrow"><div><b>${esc(a.label)}</b><div class="tiny muted">${esc(models.assignment[k].name)} · ${esc(models.assignment[k].source || '')}</div></div><select class="select" data-model="${k}"><option value="">Default (${esc(models.assignment[k].name)})</option>${(models.options[k] || []).map(m => `<option value="${esc(m.id)}">${esc(m.name)}${m.usd ? ` · $${m.usd[0]}/$${m.usd[1]}` : ''}</option>`).join('')}</select></div>`).join('')}
          <div class="row" style="margin-top:12px"><button class="btn" id="sModels">Save model choices</button><button class="btn ghost" id="sRefresh">${ico('refresh')}Refresh the model catalogue</button></div></div>
      </div></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Tier bands</h3><span class="sub">followers · JSON</span></div><textarea class="input" data-opt="tier_bands" rows="4" style="font-family:var(--mono);font-size:12px">${esc(o.tier_bands || JSON.stringify({ nano: 1000, micro: 10000, macro: 100000, celebrity: 1000000, emerging_max: 50000 }))}</textarea></div>
      <div class="card"><div class="card-h"><h3>Fee benchmark (rate card)</h3><span class="sub">USD, US market = 1.0 · JSON</span></div><textarea class="input" data-opt="rate_card" rows="9" style="font-family:var(--mono);font-size:12px">${esc(o.rate_card || JSON.stringify({ cpm_usd: rc.card.cpm_usd, floor_usd: rc.card.floor_usd, celebrity_premium: rc.card.celebrity_premium }, null, 1))}</textarea><div class="tiny muted">${esc(rc.card.source)}</div><div class="row" style="margin-top:8px"><button class="btn" id="sRc">${ico('check')}Save tiers & rate card</button></div></div></div>
  </div>`;
  $('#sSave').onclick = async () => { const body = {}; $$('[data-key]').forEach(i => { if (i.value.trim()) body[i.dataset.key] = i.value.trim(); }); try { await api('/api/settings', { method: 'POST', body }); toast('Saved — testing…'); await api('/api/connectors/test'); settingsPage(); } catch (e) { toast(e.message, 6000); } };
  $('#sTest').onclick = async () => { $('#sTest').innerHTML = '<span class="spin"></span>Testing…'; await api('/api/connectors/test'); settingsPage(); };
  $('#sImport').onclick = async () => { $('#sImport').innerHTML = '<span class="spin"></span>Importing…'; $('#sImp').innerHTML = '<div class="note info">Reading copies of your other apps\' settings and live-testing each key…</div>';
    try { const r = await api('/api/settings/import-siblings', { method: 'POST' }); $('#sImp').innerHTML = `<div class="note info">${Object.entries(r.results).map(([k, v]) => `<div>${v.imported ? '✅' : '·'} <b>${esc(k)}</b> — ${v.imported ? `imported (${esc(v.tested || '')})` : esc(v.reason)}</div>`).join('')}</div>`; setTimeout(settingsPage, 3500); } catch (e) { toast(e.message); } };
  $('#sOpts').onclick = async () => { const body = {}; $$('.select[data-opt], input[data-opt]').forEach(i => body[i.dataset.opt] = i.value); try { await api('/api/settings', { method: 'POST', body }); toast('Saved'); } catch (e) { toast(e.message); } };
  $('#sRc').onclick = async () => { const body = {}; $$('textarea[data-opt]').forEach(i => body[i.dataset.opt] = i.value.trim()); try { await api('/api/settings', { method: 'POST', body }); toast('Tier bands and rate card saved — they apply to the next run'); } catch (e) { toast(e.message, 6000); } };
  $('#sModels').onclick = async () => { const body = {}; $$('[data-model]').forEach(s => { if (s.value) body[s.dataset.model] = s.value; }); try { await api('/api/models', { method: 'POST', body }); toast('Saved'); settingsPage(); } catch (e) { toast(e.message); } };
  $('#sRefresh').onclick = async () => { const r = await api('/api/models/refresh', { method: 'POST' }); toast(r.ok ? `${r.count} eligible open-weight models` : r.error); settingsPage(); };
}

/* ================================ boot ================================ */
document.addEventListener('error', e => { if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
(async function boot() {
  try { S.state = await api('/api/state'); } catch { /* pages retry */ }
  route();
  setInterval(async () => { const p = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'home'; if (p === 'home' || p === 'settings') { await loadOverview(); shell(p); } }, 20000);
})();
