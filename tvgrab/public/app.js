// tvgrab+ front end — plain JS, no build step. Hash routes:
//   #/  #/new  #/s/:id  #/s/:id/edit  #/brands  #/settings
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const nf = n => (+n || 0).toLocaleString('en-IN');

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const GET = u => api('GET', u);

function fmtBytes(b) {
  if (b == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; b = +b;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}
const clock = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const hhmm = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayLabel = ymd => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }); };
const dateTime = t => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
function dur(ms) {
  ms = Math.max(0, ms); const m = Math.round(ms / 60000);
  if (m < 1) return 'under a minute'; if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h` : `${h}h ${m % 60}m`;
}
function freqText(s) { return s % 3600 === 0 ? `${s / 3600} h` : s % 60 === 0 ? `${s / 60} min` : `${s} s`; }
const ymd = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const thumbOf = rel => `/files/thumbs/${rel.split('/').map(encodeURIComponent).join('/')}`;
const fileOf = rel => `/files/grabs/${rel.split('/').map(encodeURIComponent).join('/')}`;

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 4000);
}
function openModal(html, narrow) {
  const card = $('#modalCard');
  card.className = 'modal-card' + (narrow ? ' narrow' : '');
  card.innerHTML = html;
  $('#modal').hidden = false;
  return card;
}
function closeModal() { $('#modal').hidden = true; $('#modalCard').innerHTML = ''; viewer = null; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => {
  if ($('#modal').hidden) return;
  if (e.key === 'Escape') closeModal();
  if (viewer && e.key === 'ArrowLeft' && viewer.next) openGrab(viewer.next); // older/newer: list is newest-first
  if (viewer && e.key === 'ArrowRight' && viewer.prev) openGrab(viewer.prev);
});

// ---- global state + live updates -------------------------------------------------------------
let S = null;          // /api/state
let route = { name: 'home' };
let detail = null;     // current schedule detail
let viewer = null;     // open grab
let refreshT = null;

async function loadState() {
  try { S = await GET('/api/state'); } catch { return; }
  const rec = S.recording;
  $('#recDot').classList.toggle('on', rec > 0);
  $('#topStats').innerHTML = `<span><b>${rec}</b>/${S.max_sessions} recording</span><span><b>${nf(S.grabs_today)}</b> grabs today</span>`
    + `<span><b>${fmtBytes(S.disk_free)}</b> free</span><span>AI ${S.ai_key ? '<b class="okc">on</b>' : '<b class="warnc">no key</b>'}</span>`;
}
function softRefresh() {
  clearTimeout(refreshT);
  refreshT = setTimeout(async () => {
    await loadState();
    if (route.name === 'home') renderHome();
    if (route.name === 'sched' && detail) refreshDetail();
  }, 600);
}
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('grab', e => {
    const d = JSON.parse(e.data);
    if (route.name === 'sched' && detail && d.schedule_id === detail.id) onLiveGrab(d.grab);
    softRefresh();
  });
  es.addEventListener('session', softRefresh);
  es.addEventListener('schedule', e => {
    const d = JSON.parse(e.data);
    if (d.deleted && route.name === 'sched' && detail && detail.id === d.id) location.hash = '#/';
    softRefresh();
  });
  es.addEventListener('event', e => {
    const d = JSON.parse(e.data);
    if (route.name === 'sched' && detail && d.schedule_id === detail.id) prependLog(d);
  });
  es.addEventListener('placed', e => {
    const g = JSON.parse(e.data).grab;
    if (!g) return;
    if (viewer && viewer.id === g.id) openGrab(g.id, viewer.view);
    const card = $(`.g[data-id="${g.id}"]`);
    if (card && gal) { gal.items = gal.items.map(x => x.id === g.id ? g : x); card.outerHTML = grabCard(g); }
  });
  es.addEventListener('creative', () => { if (route.name === 'brands') renderBrands(); });
}
setInterval(softRefresh, 20000);

// ---- router ------------------------------------------------------------------------------------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const p = h.split('/');
  if (!h) return { name: 'home' };
  if (p[0] === 'new') return { name: 'form' };
  if (p[0] === 's' && p[2] === 'edit') return { name: 'form', id: p[1] };
  if (p[0] === 's' && p[1]) return { name: 'sched', id: p[1] };
  if (p[0] === 'brands') return { name: 'brands' };
  if (p[0] === 'settings') return { name: 'settings' };
  return { name: 'home' };
}
async function go() {
  route = parseRoute();
  detail = null; gal = null;
  const nav = { home: 'home', sched: 'home', form: route.id ? 'home' : 'new', brands: 'brands', settings: 'settings' }[route.name];
  $$('nav a').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
  window.scrollTo(0, 0);
  try {
    if (route.name === 'home') { await loadState(); renderHome(); }
    else if (route.name === 'form') await renderForm(route.id);
    else if (route.name === 'sched') await renderDetail(route.id);
    else if (route.name === 'brands') await renderBrands();
    else if (route.name === 'settings') await renderSettings();
  } catch (e) { app.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', go);

// ---- schedule status text (shared by cards + detail) ----------------------------------------------
function statusOf(s) {
  const t = Date.now();
  if (s.status === 'paused') return { pill: '<span class="pill warn">Paused</span>', text: 'Paused' };
  if (s.status === 'completed') return { pill: '<span class="pill ok">Completed</span>', text: 'Every band has run' };
  if (s.session) {
    const st = s.session.state;
    if (st === 'playing') return { pill: '<span class="pill live">● REC</span>', text: `Recording · ${s.session.live ? 'LIVE' : 'uploads'}` };
    if (st === 'stalled' || st === 'error') return { pill: `<span class="pill bad">${esc(st)}</span>`, text: s.session.detail || st };
    return { pill: `<span class="pill info">${esc(st)}…</span>`, text: 'Tuning in' };
  }
  if (s.cooling) return { pill: '<span class="pill warn">Retrying</span>', text: `Retrying in ${dur(s.cooling - t)}` };
  if (s.active_window) return { pill: '<span class="pill info">Starting</span>', text: 'Band is open — starting the browser' };
  if (s.next_window) return { pill: '<span class="pill">Scheduled</span>', text: `Next band in ${dur(s.next_window.startMs - t)} · ${dateTime(s.next_window.startMs)}` };
  return { pill: '<span class="pill">Idle</span>', text: '' };
}
const bandsText = s => s.bands.map(b => `${b.start}–${b.end}`).join(', ');

// ---- home --------------------------------------------------------------------------------------------
function renderHome() {
  if (!S) return;
  const sc = S.schedules;
  const stats = `<div class="stats">
    <div class="stat"><b>${S.recording}<span class="muted" style="font-size:14px"> / ${S.max_sessions}</span></b><span>recording now</span></div>
    <div class="stat"><b>${nf(S.grabs_today)}</b><span>grabs today</span></div>
    <div class="stat"><b>${nf(S.grabs_total)}</b><span>grabs in total · ${fmtBytes(S.bytes_total)}</span></div>
    <div class="stat"><b>${fmtBytes(S.disk_free)}</b><span>free on this Mac</span></div>
    <div class="stat"><b>${S.upcoming ? dur(S.upcoming.at - Date.now()) : '—'}</b><span>${S.upcoming ? 'until ' + esc(S.upcoming.name) : 'no band coming up'}</span></div>
  </div>`;
  const warn = !S.ai_key ? `<div class="notice info">No OpenRouter key yet — grabs still record, and L-band / Aston placement uses the code default position. Add a key in <a href="#/settings">Settings</a> to let the vision models choose placement.</div>` : '';
  if (!sc.length) {
    app.innerHTML = stats + warn + `<div class="card empty"><h2>No schedules yet</h2><p class="muted">Pick a YouTube channel, the time bands to watch and how often to grab a frame.<br>tvgrab+ opens the channel at each band and saves a 1080p screen grab on the dot.</p><a class="btn primary" href="#/new">New schedule</a></div>`;
    return;
  }
  app.innerHTML = stats + warn + `<div class="spread" style="margin-bottom:12px"><h1>Schedules</h1><a class="btn primary" href="#/new">+ New schedule</a></div>
    <div class="scheds">${sc.map(schedCard).join('')}</div>`;
}
function schedCard(s) {
  const st = statusOf(s);
  const pct = s.plan.totalGrabs ? Math.min(100, (s.grabs / s.plan.totalGrabs) * 100) : 0;
  const img = s.last ? `style="background-image:url('${thumbOf(s.last.file)}')"` : '';
  return `<a class="sch" href="#/s/${s.id}">
    <div class="frame" ${img}>${s.last ? '' : '<div class="ph">No grabs yet</div>'}<span class="badge">${st.pill}</span>${s.last ? `<span class="when">${dateTime(s.last.taken_at)}</span>` : ''}</div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="body"><div class="av" style="background-image:url('${esc(s.channel_thumb)}')"></div>
      <div class="meta"><h3>${esc(s.channel_name)}</h3>
        <div class="small muted">${esc(bandsText(s))} · every ${freqText(s.freq_sec)} · ${dayLabel(s.start_date)} → ${dayLabel(s.end_date)}</div>
        <div class="small" style="margin-top:6px">${nf(s.grabs)} / ${nf(s.plan.totalGrabs)} grabs · ${fmtBytes(s.bytes)}${s.brand ? ` · <span class="brand-card"><span class="swatch" style="background:${esc(s.brand.color)}"></span></span> ${esc(s.brand.name)}` : ''}</div>
        <div class="small muted" style="margin-top:2px">${esc(st.text)}</div>
      </div></div></a>`;
}

// ---- new / edit schedule ------------------------------------------------------------------------------
let F = null;
async function renderForm(id) {
  const [brands, existing] = await Promise.all([GET('/api/brands'), id ? GET('/api/schedules/' + id) : null]);
  const today = ymd(Date.now());
  const plus6 = ymd(Date.now() + 6 * 86400000);
  if (existing) {
    const f = existing.freq_sec;
    const unit = f % 3600 === 0 ? 3600 : f % 60 === 0 ? 60 : 1;
    F = { id, channel: { channel_id: existing.channel_id, title: existing.channel_name, handle: existing.channel_handle, thumb: existing.channel_thumb },
      source: existing.source, bands: existing.bands.map(b => ({ ...b })), freqN: f / unit, freqU: unit, start_date: existing.start_date, end_date: existing.end_date,
      visible: existing.visible, brand_id: existing.brand_id || '', placement: existing.placement, auto_place: existing.auto_place, pick: existing.pick, hasGrabs: existing.grabs > 0, folder: existing.folder };
  } else {
    F = { channel: null, source: 'auto', bands: [{ start: '19:00', end: '23:00' }], freqN: 1, freqU: 60, start_date: today, end_date: plus6,
      visible: false, brand_id: '', placement: 'none', auto_place: true, pick: 'rotate' };
  }
  const bopts = brands.brands.map(b => `<option value="${b.id}">${esc(b.name)} (${b.creatives.filter(c => c.kind === 'lband').length} L-band · ${b.creatives.filter(c => c.kind === 'aston').length} Aston)</option>`).join('');
  app.innerHTML = `<div class="spread" style="margin-bottom:14px"><h1>${id ? 'Edit schedule' : 'New schedule'}</h1>${id ? `<a class="btn" href="#/s/${id}">Cancel</a>` : ''}</div>
  <div class="form-grid">
    <div>
      <div class="card"><h2>1 · Channel</h2>
        <div id="chosen"></div>
        <div id="searchWrap"><label class="f"><span>Search YouTube for a channel</span><input id="q" placeholder="e.g. Aaj Tak, NDTV 24x7, Sun TV" autocomplete="off"></label><div id="results"></div></div>
        <label class="f" style="margin-top:12px"><span>What to grab</span>
          <div class="seg" id="source">
            <label><input type="radio" name="source" value="auto">Live if on air, else latest uploads</label>
            <label><input type="radio" name="source" value="live">Live stream only</label>
            <label><input type="radio" name="source" value="uploads">Latest uploads only</label>
          </div></label>
      </div>
      <div class="card"><h2>2 · Time bands &amp; frequency</h2>
        <p class="hint" style="margin:0 0 12px">Times are this Mac's local time. A band that ends before it starts runs past midnight.</p>
        <div class="bands" id="bands"></div>
        <button class="btn sm" id="addBand">+ Add band</button>
        <div class="grid2" style="margin-top:16px">
          <label class="f"><span>Take a grab every</span><div class="row" style="flex-wrap:nowrap"><input id="freqN" type="number" min="1" step="1" style="max-width:110px">
            <select id="freqU" style="max-width:130px"><option value="1">seconds</option><option value="60">minutes</option><option value="3600">hours</option></select></div></label>
          <div></div>
          <label class="f"><span>Start date</span><input id="sd" type="date"></label>
          <label class="f"><span>End date</span><input id="ed" type="date"></label>
        </div>
        <label class="check"><input type="checkbox" id="visible"> Show the Chrome window while recording <span class="muted small">(off = runs hidden in the background)</span></label>
      </div>
      <div class="card"><h2>3 · Brand creatives <span class="muted small" style="font-weight:400">— optional</span></h2>
        ${brands.brands.length ? '' : `<div class="notice info">No brands yet. <a href="#/brands">Add a brand and upload its L-band / Aston creatives</a>, then attach it here — or attach one later.</div>`}
        <div class="grid2">
          <label class="f"><span>Brand</span><select id="brand"><option value="">None</option>${bopts}</select></label>
          <label class="f"><span>Place on each grab</span><select id="placement"><option value="none">Nothing</option><option value="lband">L-band</option><option value="aston">Aston</option><option value="both">L-band and Aston</option></select></label>
          <label class="f"><span>Which creative</span><select id="pick"><option value="rotate">Rotate through the brand's creatives</option><option value="ai">Let the AI pick the best fit per frame</option></select></label>
          <div><label class="check" style="margin-top:26px"><input type="checkbox" id="auto"> Place automatically as each grab lands</label></div>
        </div>
      </div>
    </div>
    <div class="sticky">
      <div class="card plan" id="plan"><p class="muted">Fill in the bands and dates to see the plan.</p></div>
      <div class="card"><h3>Channel preview</h3><div class="preview-box" id="pv">Choose a channel, then preview a live frame.</div>
        <button class="btn sm" id="pvBtn" style="margin-top:10px" disabled>Preview a frame</button><div class="small muted" id="pvMsg" style="margin-top:6px"></div></div>
      <div id="formErr"></div>
      <button class="btn primary" id="save" style="width:100%;justify-content:center;margin-top:12px;padding:11px">${id ? 'Save changes' : 'Start schedule'}</button>
      ${F.hasGrabs ? `<p class="hint" style="margin-top:8px">Grabs already exist, so the folder keeps its name: <span class="mono">${esc(F.folder)}</span></p>` : ''}
    </div>
  </div>`;

  // channel
  const drawChosen = () => {
    const c = F.channel;
    $('#chosen').innerHTML = c ? `<div class="chosen"><div class="av" style="background-image:url('${esc(c.thumb)}')"></div><div style="flex:1"><b>${esc(c.title)}</b><div class="small muted">${esc(c.handle || c.channel_id)}</div></div><span id="liveTag"></span>${id ? '' : '<button class="btn sm" id="change">Change</button>'}</div>` : '';
    $('#searchWrap').hidden = !!c;
    $('#pvBtn').disabled = !c;
    if (c) {
      $('#change') && ($('#change').onclick = () => { F.channel = null; drawChosen(); $('#q').focus(); planUpdate(); });
      GET(`/api/channels/${encodeURIComponent(c.channel_id)}/live`).then(l => { const t = $('#liveTag'); if (t) t.innerHTML = l.live ? `<span class="pill live" title="${esc(l.title)}">● LIVE now</span>` : '<span class="pill">not live now</span>'; }).catch(() => {});
    }
  };
  let qT = null, qSeq = 0;
  $('#q').addEventListener('input', e => {
    clearTimeout(qT);
    const v = e.target.value.trim();
    if (v.length < 2) { $('#results').innerHTML = ''; return; }
    qT = setTimeout(async () => {
      const my = ++qSeq;
      $('#results').innerHTML = '<p class="small muted">Searching YouTube…</p>';
      try {
        const r = await GET('/api/channels/search?q=' + encodeURIComponent(v));
        if (my !== qSeq) return;
        $('#results').innerHTML = r.channels.length ? `<div class="results">${r.channels.map((c, i) => `<button data-i="${i}"><div class="av" style="background-image:url('${esc(c.thumb)}')"></div><div style="min-width:0"><b>${esc(c.title)}</b>${c.verified ? ' <span class="okc" title="Verified">✓</span>' : ''}<div class="small muted">${esc([c.handle, c.subs].filter(Boolean).join(' · '))}</div></div></button>`).join('')}</div>` : '<p class="small muted">No channels found.</p>';
        $$('#results button').forEach(b => b.onclick = () => {
          const c = r.channels[+b.dataset.i];
          F.channel = { channel_id: c.id, title: c.title, handle: c.handle, thumb: c.thumb };
          $('#results').innerHTML = ''; $('#q').value = '';
          drawChosen(); planUpdate();
        });
      } catch (err) { if (my === qSeq) $('#results').innerHTML = `<p class="small err">${esc(err.message)}</p>`; }
    }, 350);
  });
  drawChosen();

  // source
  $$('#source input').forEach(r => { r.checked = r.value === F.source; r.onchange = () => { F.source = r.value; }; });

  // bands
  const drawBands = () => {
    $('#bands').innerHTML = F.bands.map((b, i) => `<div class="band"><input type="time" data-i="${i}" data-k="start" value="${esc(b.start)}"><span class="muted">to</span><input type="time" data-i="${i}" data-k="end" value="${esc(b.end)}">
      <span class="small muted" style="min-width:64px">${bandLen(b)}</span><button class="btn sm" data-del="${i}" ${F.bands.length < 2 ? 'disabled' : ''} title="Remove band">✕</button></div>`).join('');
    $$('#bands input').forEach(inp => inp.onchange = () => { F.bands[+inp.dataset.i][inp.dataset.k] = inp.value; drawBands(); planUpdate(); });
    $$('#bands [data-del]').forEach(b => b.onclick = () => { F.bands.splice(+b.dataset.del, 1); drawBands(); planUpdate(); });
  };
  $('#addBand').onclick = () => { F.bands.push({ start: '07:00', end: '10:00' }); drawBands(); planUpdate(); };
  drawBands();

  // freq, dates, options
  $('#freqN').value = F.freqN; $('#freqU').value = String(F.freqU);
  $('#sd').value = F.start_date; $('#ed').value = F.end_date;
  $('#visible').checked = F.visible; $('#brand').value = F.brand_id || ''; $('#placement').value = F.placement;
  $('#auto').checked = F.auto_place; $('#pick').value = F.pick;
  const bind = (sel, fn) => { $(sel).addEventListener('input', fn); $(sel).addEventListener('change', fn); };
  bind('#freqN', e => { F.freqN = +e.target.value; planUpdate(); });
  bind('#freqU', e => { F.freqU = +e.target.value; planUpdate(); });
  bind('#sd', e => { F.start_date = e.target.value; if (F.end_date < F.start_date) { F.end_date = F.start_date; $('#ed').value = F.end_date; } planUpdate(); });
  bind('#ed', e => { F.end_date = e.target.value; planUpdate(); });
  bind('#visible', e => { F.visible = e.target.checked; });
  bind('#brand', e => { F.brand_id = e.target.value; if (F.brand_id && F.placement === 'none') { F.placement = 'lband'; $('#placement').value = 'lband'; } if (!F.brand_id) { F.placement = 'none'; $('#placement').value = 'none'; } planUpdate(); });
  bind('#placement', e => { F.placement = e.target.value; planUpdate(); });
  bind('#auto', e => { F.auto_place = e.target.checked; });
  bind('#pick', e => { F.pick = e.target.value; });

  // preview
  $('#pvBtn').onclick = async () => {
    if (!F.channel) return;
    $('#pvBtn').disabled = true;
    $('#pv').innerHTML = 'Opening the channel in Chrome…<br><span class="small">this takes 30–90 seconds</span>';
    $('#pvMsg').textContent = '';
    try {
      let j = await api('POST', '/api/channels/preview', { channel_id: F.channel.channel_id, source: F.source });
      while (j.status === 'running') { await new Promise(r => setTimeout(r, 2000)); j = await GET('/api/jobs/' + j.id); }
      if (j.status === 'error') throw new Error(j.error);
      const r = j.result;
      $('#pv').innerHTML = `<img src="${r.url}" alt="Preview frame">`;
      $('#pvMsg').innerHTML = `${r.live ? '<span class="pill live">LIVE</span> ' : ''}${esc(r.title || '')} · source ${esc(r.src)}`;
    } catch (e) { $('#pv').textContent = 'Preview failed'; $('#pvMsg').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    $('#pvBtn').disabled = false;
  };

  $('#save').onclick = async () => {
    const b = formBody();
    $('#save').disabled = true; $('#formErr').innerHTML = '';
    try {
      const r = id ? await api('PUT', '/api/schedules/' + id, b) : await api('POST', '/api/schedules', b);
      toast(id ? 'Schedule saved.' : `Scheduled — grabs go to ${r.folder}/`, 'ok');
      (r.notes || []).forEach(n => toast(n));
      location.hash = '#/s/' + r.id;
    } catch (e) { $('#formErr').innerHTML = `<div class="notice bad" style="margin-top:12px">${esc(e.message)}</div>`; $('#save').disabled = false; }
  };
  planUpdate();
}
function bandLen(b) {
  const m = s => { const x = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return x ? +x[1] * 60 + +x[2] : null; };
  const s = m(b.start), e = m(b.end);
  if (s == null || e == null) return '';
  const len = e > s ? e - s : 1440 - s + e;
  return `${Math.floor(len / 60)}h${len % 60 ? ' ' + (len % 60) + 'm' : ''}${e <= s ? ' ↷' : ''}`;
}
function formBody() {
  return { channel: F.channel || {}, channel_name: F.channel ? F.channel.title : '', source: F.source, bands: F.bands, freq_sec: Math.round(F.freqN * F.freqU),
    start_date: F.start_date, end_date: F.end_date, visible: F.visible, brand_id: F.brand_id || null, placement: F.placement, auto_place: F.auto_place, pick: F.pick };
}
let planT = null;
function planUpdate() {
  clearTimeout(planT);
  planT = setTimeout(async () => {
    const el = $('#plan'); if (!el) return;
    const b = formBody();
    try {
      const r = await api('POST', '/api/schedules/plan', b);
      if (!r.plan) { el.innerHTML = `<p class="muted">${esc((r.errors || []).join(' ') || 'Fill in the bands and dates to see the plan.')}</p>`; return; }
      const p = r.plan;
      const storage = p.totalGrabs * r.avg_bytes * (F.placement === 'both' ? 3 : F.placement === 'none' ? 1 : 2);
      const free = S ? S.disk_free : null;
      const ai = F.placement !== 'none' && r.ai_cost_per_grab ? `<dt>AI placement cost</dt><dd>≈ $${(r.ai_cost_per_grab * p.totalGrabs).toFixed(2)}</dd>` : '';
      el.innerHTML = `<h3>Plan</h3><div class="big">${nf(p.totalGrabs)}</div><div class="small muted" style="margin-bottom:12px">screen grabs at 1080p</div>
        <dl><dt>Days</dt><dd>${p.days}</dd><dt>Watching per day</dt><dd>${p.hoursPerDay} h</dd><dt>Grabs per day</dt><dd>${nf(p.grabsPerDay)}</dd>
        <dt>Total watching</dt><dd>${p.totalHours} h</dd><dt>Est. storage</dt><dd>${fmtBytes(storage)}</dd>${ai}</dl>
        <p class="small muted" style="margin:12px 0 0">Folder: <span class="mono">${esc(F.hasGrabs ? F.folder : r.folder)}</span></p>
        ${(r.notes || []).map(n => `<p class="small warnc" style="margin:6px 0 0">${esc(n)}</p>`).join('')}
        ${free != null && storage > free * 0.8 ? `<p class="small err" style="margin:6px 0 0">That is more than the ${fmtBytes(free)} free on this Mac — grabs pause when space runs low.</p>` : ''}`;
    } catch (e) { el.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
  }, 250);
}

// ---- schedule detail ----------------------------------------------------------------------------------
let gal = null; // { day, view, items, more }
async function renderDetail(id) {
  detail = await GET('/api/schedules/' + id);
  gal = { day: null, view: 'grab', items: [], more: false };
  app.innerHTML = `<div id="dHead"></div>
    <div class="monitor"><div><div class="screen" id="screen"></div></div>
      <div class="card" style="margin:0"><div id="dCal"></div></div></div>
    <div class="grid2" style="margin-bottom:16px"><div class="card" style="margin:0"><h3>Activity</h3><div class="log" id="log"></div></div>
      <div class="card" style="margin:0" id="dDl"></div></div>
    <div class="card"><div class="spread"><div class="tabs" id="dayTabs"></div><div class="row" id="viewSel"></div></div>
      <div class="gallery" id="gallery"></div><div style="text-align:center;margin-top:12px" id="more"></div></div>`;
  drawDetail();
  $('#log').innerHTML = detail.events.map(logLine).join('') || '<p class="muted small">Nothing yet.</p>';
  await loadGallery();
}
async function refreshDetail() {
  if (!detail) return;
  try { detail = await GET('/api/schedules/' + detail.id); } catch { return; }
  drawDetail();
}
function drawDetail() {
  const d = detail, st = statusOf(d);
  const paused = d.status === 'paused';
  $('#dHead').innerHTML = `<div class="head"><div class="av" style="background-image:url('${esc(d.channel_thumb)}')"></div>
    <div><h1 style="margin:0">${esc(d.channel_name)} ${st.pill}</h1>
      <div class="small muted">${esc(bandsText(d))} · every ${freqText(d.freq_sec)} · ${dayLabel(d.start_date)} → ${dayLabel(d.end_date)} · ${{ auto: 'live, else uploads', live: 'live only', uploads: 'uploads only' }[d.source]}</div>
      <div class="small" style="margin-top:3px">${nf(d.grabs)} / ${nf(d.plan.totalGrabs)} grabs · ${nf(d.today)} today · ${fmtBytes(d.bytes)}${d.brand ? ` · ${esc(d.brand.name)}: ${{ lband: 'L-band', aston: 'Aston', both: 'L-band + Aston', none: 'nothing' }[d.placement]} (${nf(d.placed)} placed)` : ''} · <span class="mono">${esc(d.folder)}/</span></div></div>
    <div class="actions">
      ${d.status === 'completed' ? '' : `<button class="btn" data-act="${paused ? 'resume' : 'pause'}">${paused ? '▶ Resume' : '❚❚ Pause'}</button>`}
      ${d.session || d.active_window ? '<button class="btn" data-act="retune" title="Stop the browser and re-open the channel">↻ Re-tune</button>' : ''}
      ${d.brand && d.placement !== 'none' ? '<button class="btn" data-act="place-all" title="Place creatives on every grab that has none yet">Place on all</button>' : ''}
      <a class="btn" href="#/s/${d.id}/edit">Edit</a><button class="btn danger" id="del">Delete</button></div></div>`;
  $$('#dHead [data-act]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { const r = await api('POST', `/api/schedules/${d.id}/${b.dataset.act}`); if (r.queued != null) toast(`${r.queued} grab${r.queued === 1 ? '' : 's'} queued for placement.`, 'ok'); softRefresh(); }
    catch (e) { toast(e.message, 'bad'); b.disabled = false; }
  });
  $('#del').onclick = () => deleteDialog(d);

  // screen
  const s = d.session, last = d.last;
  $('#screen').innerHTML = (last ? `<img src="${fileOf(last.file)}" alt="Latest grab">` : `<div class="ph">${esc(st.text || 'No grabs yet')}</div>`)
    + `<div class="osd">${st.pill}<span class="t">${esc((s && s.title) || (last && last.video_title) || '')}</span><span style="margin-left:auto" class="mono">${last ? 'last ' + clock(last.taken_at) : ''}</span></div>`;
  if (last) $('#screen img').onclick = () => openGrab(last.id);

  // calendar
  const days = [...new Set(d.cells.map(c => c.day))];
  const showDays = days.length > 31 ? days.filter(x => x >= ymd(Date.now() - 7 * 86400000)).slice(0, 31) : days;
  const cell = {}; d.cells.forEach(c => { cell[c.day + '|' + c.band] = c; });
  $('#dCal').innerHTML = `<h3>${st.text ? esc(st.text) : 'Bands'}</h3><div class="cal"><table><tr><th></th>${d.bands.map(b => `<th>${b.start}</th>`).join('')}</tr>
    ${showDays.map(day => `<tr><th>${dayLabel(day)}</th>${d.bands.map((b, i) => { const c = cell[day + '|' + i]; if (!c) return '<td></td>';
      const cls = c.status === 'done' ? (c.n >= c.expected * 0.8 ? 'done' : 'low') : c.status;
      return `<td class="${cls}" title="${dayLabel(day)} ${b.start}–${b.end}: ${c.n} of ${c.expected} grabs (${c.status})">${c.n || ''}</td>`; }).join('')}</tr>`).join('')}</table></div>
    <div class="legend"><span><i style="background:var(--live)"></i>recording</span><span><i style="background:rgba(63,185,80,.55)"></i>done</span><span><i style="background:rgba(227,179,65,.6)"></i>under 80%</span><span><i style="background:rgba(248,81,73,.45)"></i>missed</span><span><i style="background:var(--panel2)"></i>upcoming</span></div>
    ${days.length > showDays.length ? `<p class="small muted">Showing ${showDays.length} of ${days.length} days.</p>` : ''}`;

  // downloads
  const part = (p, label) => `<a class="btn sm" href="/api/schedules/${d.id}/download?part=${p}${gal && gal.day ? '&day=' + gal.day : ''}">${label}</a>`;
  $('#dDl').innerHTML = `<h3>Download${gal && gal.day ? ' · ' + dayLabel(gal.day) : ''}</h3><p class="small muted" style="margin-top:0">A zip of the folder with a manifest.csv — works any time, even mid-band.</p>
    <div class="row">${part('all', 'Everything')}${part('grabs', 'Grabs only')}${d.placed ? part('lband', 'L-band composites') + part('aston', 'Aston composites') : ''}</div>
    <h3 style="margin-top:16px">Recent sessions</h3><table class="t">${d.sessions.slice(0, 5).map(x => `<tr><td class="mono">${dateTime(x.started)}</td><td>${x.grabs} grabs${x.skips ? `, ${x.skips} skipped` : ''}</td><td class="small muted">${esc(x.ended ? (x.exit_reason || '') : 'running')}</td></tr>`).join('') || '<tr><td class="muted small">No sessions yet.</td></tr>'}</table>`;

  // day tabs + view selector
  const dayTabs = [`<button data-day="" class="${!gal.day ? 'on' : ''}">All · ${nf(d.grabs)}</button>`]
    .concat([...d.by_day].reverse().map(x => `<button data-day="${x.day}" class="${gal.day === x.day ? 'on' : ''}">${dayLabel(x.day)} · ${nf(x.n)}</button>`));
  $('#dayTabs').innerHTML = dayTabs.join('');
  $$('#dayTabs button').forEach(b => b.onclick = () => { gal.day = b.dataset.day || null; drawDetail(); loadGallery(); });
  $('#viewSel').innerHTML = d.placed ? `<div class="seg">${[['grab', 'Original'], ['lband', 'L-band'], ['aston', 'Aston']].map(([v, l]) => `<label><input type="radio" name="gv" value="${v}" ${gal.view === v ? 'checked' : ''}>${l}</label>`).join('')}</div>` : '';
  $$('#viewSel input').forEach(r => r.onchange = () => { gal.view = r.value; drawGallery(); });
}
async function loadGallery(append) {
  const before = append && gal.items.length ? gal.items[gal.items.length - 1].id : '';
  const r = await GET(`/api/schedules/${detail.id}/grabs?limit=120${gal.day ? '&day=' + gal.day : ''}${before ? '&before=' + before : ''}`);
  gal.items = append ? gal.items.concat(r.grabs) : r.grabs;
  gal.more = r.grabs.length === 120;
  drawGallery();
}
function grabFile(g, view) { return view === 'lband' && g.lband_file ? g.lband_file : view === 'aston' && g.aston_file ? g.aston_file : g.file; }
function grabCard(g, isNew) {
  const v = gal ? gal.view : 'grab';
  const f = g.flags || {};
  const ai = g.ai_status === 'queued' || g.ai_status === 'working' ? `<span>placing…</span>` : g.ai_status === 'error' ? `<span class="err">place failed</span>` : '';
  return `<div class="g${isNew ? ' new' : ''}" data-id="${g.id}"><img loading="lazy" src="${thumbOf(grabFile(g, v))}" alt="">
    <div class="flags">${g.live ? '<span style="color:#ff6b6b">LIVE</span>' : ''}${f.black ? '<span class="warnc">black</span>' : ''}${f.frozen ? `<span class="warnc">frozen ×${f.frozen}</span>` : ''}${g.lband_file ? '<span>L</span>' : ''}${g.aston_file ? '<span>A</span>' : ''}${ai}</div>
    <div class="cap"><span>${clock(g.taken_at)}</span><span>${g.day !== ymd(Date.now()) ? dayLabel(g.day) : ''}</span></div></div>`;
}
function drawGallery() {
  const el = $('#gallery'); if (!el) return;
  el.innerHTML = gal.items.length ? gal.items.map(g => grabCard(g)).join('') : `<p class="muted">${detail.grabs ? 'No grabs on this day.' : 'Grabs appear here the moment they are taken.'}</p>`;
  el.onclick = e => { const c = e.target.closest('.g'); if (c) openGrab(+c.dataset.id, gal.view); };
  $('#more').innerHTML = gal.more ? '<button class="btn" id="moreBtn">Load older grabs</button>' : '';
  if (gal.more) $('#moreBtn').onclick = () => loadGallery(true);
}
function onLiveGrab(g) {
  if (!gal || (gal.day && gal.day !== g.day)) return;
  if (gal.items.some(x => x.id === g.id)) return;
  gal.items.unshift(g);
  const el = $('#gallery');
  if (el) { if (!el.querySelector('.g')) el.innerHTML = ''; el.insertAdjacentHTML('afterbegin', grabCard(g, true)); }
  const scr = $('#screen img');
  if (scr) scr.src = fileOf(g.file);
}
const logLine = e => `<div class="${esc(e.level)}"><span class="mono muted">${hhmm(e.created)}</span><span>${esc(e.msg)}</span></div>`;
function prependLog(e) { const el = $('#log'); if (!el) return; if (!el.querySelector('div')) el.innerHTML = ''; el.insertAdjacentHTML('afterbegin', logLine(e)); }

function deleteDialog(d) {
  const card = openModal(`<h2>Delete ${esc(d.channel_name)}?</h2><p class="muted">This stops recording and removes the schedule and its history from tvgrab+.</p>
    <label class="check"><input type="checkbox" id="delFiles"> Also delete the ${nf(d.grabs)} grab files (${fmtBytes(d.bytes)}) in <span class="mono">${esc(d.folder)}/</span></label>
    <p class="small muted">Leave it unticked to keep the images on disk.</p>
    <div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn" id="dNo">Cancel</button><button class="btn primary" id="dYes" style="background:var(--bad);border-color:var(--bad);color:#fff">Delete schedule</button></div>`, true);
  $('#dNo', card).onclick = closeModal;
  $('#dYes', card).onclick = async () => {
    try { const r = await api('DELETE', `/api/schedules/${d.id}${$('#delFiles').checked ? '?files=1' : ''}`); closeModal(); toast(r.files_kept ? `Deleted — images kept in ${r.folder}/` : 'Deleted, with its images.', 'ok'); location.hash = '#/'; }
    catch (e) { toast(e.message, 'bad'); }
  };
}

// ---- grab viewer --------------------------------------------------------------------------------------
async function openGrab(id, view) {
  let g;
  try { g = await GET('/api/grabs/' + id); } catch (e) { toast(e.message, 'bad'); return; }
  view = view && (view === 'grab' || g[view + '_file']) ? view : 'grab';
  viewer = { ...g, view };
  const sch = detail && detail.id === g.schedule_id ? detail : null;
  const band = sch && sch.bands[g.band];
  const ai = g.ai || {};
  const placed = ai.placed || {};
  const views = [['grab', 'Original', g.file], ['lband', 'L-band', g.lband_file], ['aston', 'Aston', g.aston_file]].filter(v => v[2]);
  const f = g.flags || {};
  const canPlace = sch && sch.brand_id;
  const card = openModal(`<div class="spread" style="margin-bottom:12px"><h2 style="margin:0">${dayLabel(g.day)} · ${clock(g.taken_at)}</h2>
      <div class="row"><button class="btn sm" id="vNewer" ${g.next ? '' : 'disabled'}>← Newer</button><button class="btn sm" id="vOlder" ${g.prev ? '' : 'disabled'}>Older →</button><button class="btn sm" id="vClose">✕</button></div></div>
    <div class="viewer"><div><div class="tabs">${views.map(v => `<button data-v="${v[0]}" class="${v[0] === view ? 'on' : ''}">${v[1]}</button>`).join('')}</div>
      <div class="stage"><img id="vImg" src="${fileOf(views.find(v => v[0] === view)[2])}" alt="Grab"></div></div>
      <div class="small">
        <table class="t">
          <tr><th>Band</th><td>${band ? `${band.start}–${band.end}` : g.band}</td></tr>
          <tr><th>Saved at</th><td>${g.w}×${g.h}</td></tr>
          <tr><th>Source</th><td>${g.src_w}×${g.src_h} ${g.live ? '<span class="pill live">LIVE</span>' : ''}</td></tr>
          <tr><th>Size</th><td>${fmtBytes(g.bytes)}</td></tr>
          <tr><th>Video</th><td>${g.video_id ? `<a href="https://www.youtube.com/watch?v=${esc(g.video_id)}" target="_blank" rel="noopener">${esc(g.video_title || g.video_id)}</a>` : esc(g.video_title || '—')}</td></tr>
          ${f.black || f.frozen ? `<tr><th>Flags</th><td class="warnc">${f.black ? 'black frame ' : ''}${f.frozen ? `unchanged ×${f.frozen}` : ''}</td></tr>` : ''}
          ${placed.lband ? `<tr><th>L-band</th><td>${esc(placed.lband.name)} <span class="muted">(${placed.lband.how === 'ai' ? 'AI pick' : 'rotation'})</span></td></tr>` : ''}
          ${placed.aston ? `<tr><th>Aston</th><td>${esc(placed.aston.name)} <span class="muted">(${placed.aston.how === 'ai' ? 'AI pick' : 'rotation'})</span></td></tr>` : ''}
          ${ai.plan && ai.plan.scene ? `<tr><th>Scene</th><td>${esc(ai.plan.scene)}</td></tr>` : ''}
          ${ai.model ? `<tr><th>Model</th><td class="mono">${esc(ai.model)}</td></tr>` : ''}
        </table>
        ${g.ai_status === 'queued' || g.ai_status === 'working' ? '<p class="info">Placing creatives…</p>' : ''}
        ${ai.error ? `<p class="small ${g.ai_status === 'error' ? 'err' : 'muted'}">${esc(ai.error)}</p>` : ''}
        <div class="row" style="margin-top:12px">
          <a class="btn sm" id="vDl" href="${fileOf(views.find(v => v[0] === view)[2])}" download>Download this image</a>
          ${canPlace ? `<button class="btn sm" id="vPlace">${g.lband_file || g.aston_file ? 'Re-place creatives' : 'Place creatives'}</button>` : ''}
        </div>
        ${!canPlace ? '<p class="hint" style="margin-top:10px">Attach a brand to this schedule (Edit) to place L-band / Aston creatives on grabs.</p>' : ''}
      </div></div>`);
  $('#vClose', card).onclick = closeModal;
  $('#vNewer', card).onclick = () => g.next && openGrab(g.next, view);
  $('#vOlder', card).onclick = () => g.prev && openGrab(g.prev, view);
  $$('.tabs button', card).forEach(b => b.onclick = () => openGrab(g.id, b.dataset.v));
  if ($('#vPlace', card)) $('#vPlace', card).onclick = async () => {
    try { await api('POST', `/api/grabs/${g.id}/place`, {}); toast('Queued for placement.', 'ok'); openGrab(g.id, view); } catch (e) { toast(e.message, 'bad'); }
  };
}

// ---- brands + creatives ---------------------------------------------------------------------------------
async function renderBrands() {
  const r = await GET('/api/brands');
  app.innerHTML = `<div class="spread" style="margin-bottom:14px"><h1>Brand creatives</h1></div>
    <p class="muted" style="margin-top:-6px">An <b>L-band</b> squeezes the TV picture into a window and wraps the brand around it. An <b>Aston</b> is a strip laid over the lower part of the picture. Upload PNGs with transparency for the cleanest result.</p>
    ${r.ai_key ? '' : '<div class="notice info">No OpenRouter key — creatives still work; the AI just won\'t read them or find the L-band window. Add a key in <a href="#/settings">Settings</a>.</div>'}
    <div class="card"><h3>Add a brand</h3><div class="row"><input id="bName" placeholder="Brand name" style="max-width:320px"><input type="color" id="bColor" value="#ff8a3d"><button class="btn primary" id="bAdd">Add brand</button></div></div>
    ${r.brands.map(b => brandBlock(b)).join('')}`;
  $('#bAdd').onclick = async () => {
    const name = $('#bName').value.trim();
    if (!name) return toast('Give the brand a name.', 'bad');
    try { await api('POST', '/api/brands', { name, color: $('#bColor').value }); renderBrands(); } catch (e) { toast(e.message, 'bad'); }
  };
  for (const b of r.brands) wireBrand(b);
}
function brandBlock(b) {
  const sec = kind => {
    const list = b.creatives.filter(c => c.kind === kind);
    return `<h3 style="margin-top:16px">${kind === 'lband' ? 'L-bands' : 'Astons'} <span class="muted small" style="font-weight:400">${list.length}</span></h3>
      <div class="creatives">${list.map(c => creativeCard(c)).join('')}
        <div class="drop" data-drop="${kind}" data-brand="${b.id}">Drop ${kind === 'lband' ? 'L-band' : 'Aston'} images here<br><span class="small">or click to choose · PNG, JPG, WEBP</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></div></div>`;
  };
  return `<div class="card brand-card" data-id="${b.id}"><div class="spread"><div class="row"><span class="swatch" style="background:${esc(b.color)};width:18px;height:18px"></span><h2 style="margin:0">${esc(b.name)}</h2>
      <span class="small muted">${b.schedules.length ? 'Used by ' + b.schedules.map(s => `<a href="#/s/${s.id}">${esc(s.channel_name)}</a>`).join(', ') : 'Not attached to a schedule yet'}</span></div>
      <div class="row"><button class="btn sm" data-rename="${b.id}">Rename</button><button class="btn sm danger" data-delbrand="${b.id}">Delete</button></div></div>
    ${sec('lband')}${sec('aston')}</div>`;
}
function creativeCard(c) {
  const d = c.describe || {};
  const w = c.kind === 'lband' && c.window ? c.window : null;
  const desc = d.summary || d.description || d.text || '';
  const winSrc = { alpha: 'window from transparency', ai: 'window found by AI', manual: 'window set by hand', default: 'default window' }[c.window_src] || '';
  return `<div class="cr" data-cid="${c.id}"><div class="im"><div style="position:relative;display:inline-block;max-width:100%;max-height:100%"><img src="/files/creatives/${c.thumb.split('/').map(encodeURIComponent).join('/')}" alt="" style="max-height:${c.kind === 'aston' ? '80px' : '124px'}">
      ${w ? `<div class="win" style="left:${w.x * 100}%;top:${w.y * 100}%;width:${w.w * 100}%;height:${w.h * 100}%"></div>` : ''}</div></div>
    <div class="b"><b>${esc(c.name)}</b><div class="muted">${c.w}×${c.h}${c.alpha ? ' · transparent' : ''}${winSrc ? ' · ' + winSrc : ''}</div>
      ${d.warn ? `<div class="warnc">${esc(d.warn)}</div>` : ''}${d.error ? `<div class="err">AI read failed: ${esc(d.error)}</div>` : ''}${desc ? `<div class="muted" style="margin-top:3px">${esc(String(desc).slice(0, 160))}</div>` : ''}
      <div class="row" style="margin-top:8px;gap:6px"><button class="btn sm" data-try="${c.id}">Try on a frame</button>${c.kind === 'lband' ? `<button class="btn sm" data-win="${c.id}">Window</button>` : ''}<button class="btn sm danger" data-delcr="${c.id}">✕</button></div></div></div>`;
}
function wireBrand(b) {
  const root = $(`.brand-card[data-id="${b.id}"]`);
  $$('.drop', root).forEach(dz => {
    const inp = $('input', dz);
    dz.onclick = e => { if (e.target !== inp) inp.click(); };
    inp.onchange = () => upload(b.id, dz.dataset.drop, inp.files, dz);
    dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
    dz.ondragleave = () => dz.classList.remove('over');
    dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); upload(b.id, dz.dataset.drop, e.dataTransfer.files, dz); };
  });
  $(`[data-rename="${b.id}"]`, root).onclick = async () => {
    const name = prompt('Brand name', b.name);
    if (!name) return;
    try { await api('PUT', '/api/brands/' + b.id, { name }); renderBrands(); } catch (e) { toast(e.message, 'bad'); }
  };
  $(`[data-delbrand="${b.id}"]`, root).onclick = async () => {
    if (!confirm(`Delete ${b.name} and its ${b.creatives.length} creatives?`)) return;
    try { await api('DELETE', '/api/brands/' + b.id); renderBrands(); } catch (e) { toast(e.message, 'bad'); }
  };
  $$('[data-delcr]', root).forEach(x => x.onclick = async () => {
    if (!confirm('Delete this creative?')) return;
    try { await api('DELETE', '/api/creatives/' + x.dataset.delcr); renderBrands(); } catch (e) { toast(e.message, 'bad'); }
  });
  $$('[data-try]', root).forEach(x => x.onclick = async () => {
    x.disabled = true; x.textContent = 'Compositing…';
    try {
      const r = await api('POST', `/api/creatives/${x.dataset.try}/try`, {});
      openModal(`<div class="spread" style="margin-bottom:10px"><h2 style="margin:0">Tried on the ${esc(r.frame)}</h2><button class="btn sm" id="tClose">✕</button></div><img src="${r.url}" style="width:100%;border-radius:8px;display:block" alt="Try-on">`);
      $('#tClose').onclick = closeModal;
    } catch (e) { toast(e.message, 'bad'); }
    x.disabled = false; x.textContent = 'Try on a frame';
  });
  $$('[data-win]', root).forEach(x => x.onclick = () => windowDialog(b.creatives.find(c => c.id === x.dataset.win)));
}
function windowDialog(c) {
  const w = c.window || { x: 0, y: 0, w: 0.78, h: 0.78 };
  const pct = v => Math.round(v * 1000) / 10;
  const card = openModal(`<h2>TV window for ${esc(c.name)}</h2><p class="muted small">Where the TV picture sits inside the L-band, as a percentage of the frame. The dashed box on the card shows it.</p>
    <div class="grid2">${[['x', 'Left'], ['y', 'Top'], ['w', 'Width'], ['h', 'Height']].map(([k, l]) => `<label class="f"><span>${l} %</span><input type="number" step="0.5" min="0" max="100" id="w_${k}" value="${pct(w[k])}"></label>`).join('')}</div>
    <div class="row" style="justify-content:flex-end"><button class="btn" id="wNo">Cancel</button><button class="btn primary" id="wYes">Save window</button></div>`, true);
  $('#wNo', card).onclick = closeModal;
  $('#wYes', card).onclick = async () => {
    const v = k => +$('#w_' + k, card).value / 100;
    try { await api('PUT', '/api/creatives/' + c.id, { window: { x: v('x'), y: v('y'), w: v('w'), h: v('h') } }); closeModal(); renderBrands(); toast('Window saved.', 'ok'); }
    catch (e) { toast(e.message, 'bad'); }
  };
}
async function upload(brandId, kind, fileList, dz) {
  const files = [...fileList].filter(f => /^image\//.test(f.type));
  if (!files.length) return toast('Choose PNG, JPG or WEBP images.', 'bad');
  const total = files.reduce((a, f) => a + f.size, 0);
  if (total > 80 * 1024 * 1024) return toast('That is over 80 MB — upload fewer images at a time.', 'bad');
  dz.innerHTML = `Uploading ${files.length} image${files.length > 1 ? 's' : ''}…`;
  const read = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res({ name: f.name, data: r.result }); r.onerror = rej; r.readAsDataURL(f); });
  try {
    const payload = await Promise.all(files.map(read));
    const r = await api('POST', `/api/brands/${brandId}/creatives`, { kind, files: payload });
    if (r.created.length) toast(`${r.created.length} creative${r.created.length > 1 ? 's' : ''} added.`, 'ok');
    r.failed.forEach(f => toast(f, 'bad'));
  } catch (e) { toast(e.message, 'bad'); }
  renderBrands();
}

// ---- settings ---------------------------------------------------------------------------------------------
async function renderSettings() {
  const s = await GET('/api/settings');
  const src = { app: 'saved in tvgrab+', shared: 'shared 4DM connector key', env: 'environment variable', none: 'none' }[s.key_source];
  app.innerHTML = `<h1>Settings</h1>
  <div class="grid2" style="align-items:start">
    <div class="card" style="margin:0"><h2>AI placement</h2>
      <p class="small muted" style="margin-top:0">Vision models read each grab and decide where the L-band and Aston go. They never draw — the compositor does. Without a key, a code default position is used.</p>
      <p class="small">Key in use: <b>${esc(src)}</b> ${s.key_hint ? `<span class="mono">${esc(s.key_hint)}</span>` : ''}</p>
      <label class="f"><span>OpenRouter key for tvgrab+ only</span><input id="sKey" type="password" autocomplete="off" placeholder="${s.key_source === 'app' ? 'saved — type to replace, or clear to remove' : 'leave blank to use the shared key'}"></label>
      <label class="check"><input type="checkbox" id="sKeyClear"> Remove the tvgrab+ key (fall back to the shared one)</label>
      <label class="f"><span>Vision model</span><input id="sM1" value="${esc(s.models.vision)}"></label>
      <label class="f"><span>Fallback model (different lab)</span><input id="sM2" value="${esc(s.models.vision_fallback)}"></label>
      <p class="hint">Defaults: <span class="mono">${esc(s.defaults.vision)}</span> · <span class="mono">${esc(s.defaults.vision_fallback)}</span></p>
      <button class="btn" id="sTest">Test the key</button> <span id="sTestOut" class="small"></span>
    </div>
    <div class="card" style="margin:0"><h2>Recording</h2>
      <label class="f"><span>Channels recording at once</span><input id="sMax" type="number" min="1" max="6" value="${s.max_sessions}"></label>
      <p class="hint">Each recording is a Chrome window; 2 is safe on this Mac.</p>
      <label class="f"><span>Grab size</span><select id="sOut"><option value="1920x1080">1920 × 1080</option><option value="1280x720">1280 × 720</option></select></label>
      <label class="f"><span>JPEG quality</span><input id="sQ" type="number" min="60" max="100" value="${s.jpeg_quality}"></label>
      <label class="f"><span>Pause grabbing when free space falls below (MB)</span><input id="sFree" type="number" min="200" step="100" value="${s.min_free_mb}"></label>
      <p class="small muted">Free now: <b>${fmtBytes(s.disk_free)}</b> · data folder <span class="mono">${esc(s.data_dir)}</span></p>
    </div>
  </div>
  <div class="row" style="margin-top:16px"><button class="btn primary" id="sSave">Save settings</button></div>
  <div class="card" style="margin-top:16px"><h2>AI usage</h2>${s.usage.length ? `<table class="t"><tr><th>Model</th><th>Calls</th><th>Cost</th><th>Avg time</th></tr>${s.usage.map(u => `<tr><td class="mono">${esc(u.model)}</td><td>${nf(u.calls)}</td><td>$${(+u.cost).toFixed(4)}</td><td>${(u.ms / 1000).toFixed(1)} s</td></tr>`).join('')}</table>` : '<p class="muted small">No AI calls yet.</p>'}</div>`;
  $('#sOut').value = s.out;
  $('#sSave').onclick = async () => {
    const b = { models: { vision: $('#sM1').value, vision_fallback: $('#sM2').value }, max_sessions: +$('#sMax').value, jpeg_quality: +$('#sQ').value, min_free_mb: +$('#sFree').value, out: $('#sOut').value };
    if ($('#sKeyClear').checked) b.openrouter_key = '';
    else if ($('#sKey').value.trim()) b.openrouter_key = $('#sKey').value.trim();
    try { await api('PUT', '/api/settings', b); toast('Settings saved.', 'ok'); renderSettings(); loadState(); } catch (e) { toast(e.message, 'bad'); }
  };
  $('#sTest').onclick = async () => {
    $('#sTestOut').textContent = 'Testing…';
    try { const r = await api('POST', '/api/settings/test'); $('#sTestOut').innerHTML = r.ok ? `<span class="okc">Works · ${(r.ms / 1000).toFixed(1)} s</span>` : '<span class="err">The model did not answer properly.</span>'; }
    catch (e) { $('#sTestOut').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  };
}

connect();
go();
