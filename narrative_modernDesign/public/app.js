// Narrative — client. Vanilla modules, no framework: fast first paint, streamed
// updates over Server-Sent Events, real buttons and links throughout.

import * as V from './viz.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const html = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? (Array.isArray(vals[i]) ? vals[i].join('') : vals[i] && vals[i].__raw ? vals[i].v : esc(vals[i])) : ''), '');
const raw = (v) => ({ __raw: true, v });
const store = { get(k, d) { try { const v = localStorage.getItem('nar:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('nar:' + k, JSON.stringify(v)); } catch {} } };

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
  return j;
}

// ---------- Indian English formatting
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ist = (t) => { const o = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false, weekday: 'long' }).formatToParts(new Date(t)).map((p) => [p.type, p.value])); return { y: +o.year, m: +o.month - 1, d: +o.day, h: +o.hour % 24, min: o.minute, wd: o.weekday }; };
const fTime = (t) => { const p = ist(t); return `${p.h % 12 || 12}.${p.min} ${p.h < 12 ? 'am' : 'pm'}`; };
const fDate = (t) => { const p = ist(t); return `${p.d} ${MONTHS[p.m]} ${p.y}`; };
const fWhen = (t) => { if (!t) return ''; const p = ist(t), n = ist(Date.now()); const same = p.y === n.y && p.m === n.m && p.d === n.d; return same ? fTime(t) : `${p.d} ${MONTHS[p.m].slice(0, 3)}, ${fTime(t)}`; };
const ago = (t) => { const s = (Date.now() - t) / 1000; if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' hours ago'; return fWhen(t); };
const indian = (n) => { if (n == null || !isFinite(n)) return '–'; if (n >= 1e7) return (n / 1e7).toFixed(1).replace(/\.0$/, '') + ' crore'; if (n >= 1e5) return (n / 1e5).toFixed(1).replace(/\.0$/, '') + ' lakh'; const s = Math.round(n).toString(); return s.length <= 3 ? s : s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3); };
const pct = (x) => Math.round(100 * x) + '%';
const secs = (ms) => (ms < 1000 ? Math.max(1, Math.round(ms)) + ' ms' : (ms / 1000).toFixed(1) + ' s');
const usd = (x) => (x < 0.01 ? '$' + x.toFixed(4) : '$' + x.toFixed(2));
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII'];
const stCls = (s) => ({ confirmed: 'confirmed', disputed: 'disputed', 'single source': 'single', reported: 'reported', conversation: 'conversation' }[s] || 'reported');
const status = (s) => (s ? html`<span class="st ${stCls(s)}">${s}</span>` : '');
const section = (n, title, body, extra = '') => html`<section class="section rise s${n % 8}"><header><span class="label"><span class="rn">${ROMAN[n]}</span>${title}</span>${raw(extra)}</header>${raw(body)}</section>`;
const toast = (msg) => { const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3600); };
const main = $('#main');
let teardown = null;
// Charts draw in and numbers count up whenever a page or part of one renders.
V.installViz();
let animQ = 0; new MutationObserver(() => { cancelAnimationFrame(animQ); animQ = requestAnimationFrame(() => V.animate(main)); }).observe(main, { childList: true, subtree: true });

// ---------- Theme and layout
const theme = store.get('theme', 'auto');
if (theme !== 'auto') document.documentElement.dataset.theme = theme;
const measureNav = () => document.documentElement.style.setProperty('--navh', (innerWidth < 1024 ? $('#nav').offsetHeight : 0) + 'px');
addEventListener('resize', measureNav); measureNav(); document.fonts?.ready.then(measureNav);
if ('ResizeObserver' in window) new ResizeObserver(measureNav).observe($('#nav'));
$('#edition').textContent = (() => { const p = ist(Date.now()); return `${p.wd}, ${fDate(Date.now())}`; })();

// ---------- Social weightage preference + sheet
const TIERS = [
  { id: 'T1', label: 'Under 10%', items: 250, moe: '±6%', gets: 'One social pulse paragraph: scale, mood, top themes' },
  { id: 'T2', label: '10–30%', items: 1000, moe: '±3%', gets: 'Social section with stance split, top voices, mainstream gap' },
  { id: 'T3', label: '30–50%', items: 2500, moe: '±2%', gets: 'Sub-narratives by platform, emotion, spread over time' },
  { id: 'T4', label: '50–75%', items: 6000, moe: '±1.3%', gets: 'Social-led narrative with geography and language split' },
  { id: 'T5', label: '100%', items: 10000, moe: '±1%', gets: 'Pure social narrative, news used only to label claims' },
];
const pref = { tier: store.get('tier', 'T2'), mode: store.get('mode', 'base') };
const weightLabel = () => { const t = TIERS.find((x) => x.id === pref.tier); $('#weightlbl').textContent = `${t.id} · ${t.label}`; $('#modelbl').textContent = pref.mode === 'base+x' ? ', base sources + X' : ', base sources'; };
weightLabel();

async function openWeight() {
  const sheet = $('#sheet'), panel = $('#sheetpanel');
  const xAvail = await api('/api/settings').then((s) => s.creds.find((c) => c.name === 'x_bearer_token')?.set).catch(() => false);
  const draw = async () => {
    const i = TIERS.findIndex((t) => t.id === pref.tier); const t = TIERS[i];
    let est = null; try { est = await api(`/api/estimate?tier=${pref.tier}&mode=${pref.mode}`); } catch {}
    panel.innerHTML = html`
      <div class="label">Before anything is collected</div>
      <h2 class="h2" id="sheettitle" style="margin-top:6px">How much of the narrative should come from social media?</h2>
      <p class="meta" style="margin-top:8px">The rest comes from news reporting. At 100%, the narrative describes what social media is saying, and news is used only to label claims as confirmed, disputed or unverified.</p>
      <div class="slider"><label class="sr" for="tier">Social weightage tier</label>
        <input id="tier" type="range" min="0" max="4" step="1" value="${i}" aria-valuetext="${t.id}, ${t.label}">
        <div class="ticks">${raw(TIERS.map((x, j) => `<span class="${j === i ? 'on' : ''}">${x.label}</span>`).join(''))}</div></div>
      <p class="lede" style="font-size:17px">${t.gets}.</p>
      <div style="margin:18px 0 6px" class="label">Source mode</div>
      <div class="seg" role="group" aria-label="Source mode">
        <button type="button" data-mode="base" aria-pressed="${pref.mode === 'base'}">Base sources</button>
        <button type="button" data-mode="base+x" aria-pressed="${pref.mode === 'base+x'}" ${xAvail ? '' : 'disabled'} title="${xAvail ? '' : 'Add X API access in Settings to enable'}">Base + X</button>
      </div>
      <div class="kv" style="margin-top:20px">
        <span>Social items targeted per story</span><span>${indian(t.items)}</span>
        <span>Confidence band (95%, on the sample collected)</span><span>${t.moe}</span>
        <span>Platforms reachable now</span><span>${est ? (est.livePlatforms.join(', ') || 'none') : '–'}</span>
        <span>Story data cost, paid once and shared by every reader</span><span>${est ? usd(est.storyData.total) : '–'}</span>
        <span>Cost of one reader view</span><span>${est ? usd(est.viewCost) : '–'}</span>
        <span>Readers needed to stay under $0.005 each</span><span>${est ? indian(est.readersForTarget) : '–'}</span>
        <span>Credits for a private narrative (one reader)</span><span>${est ? usd(est.credits) : '–'}</span>
      </div>
      <p class="meta" style="margin-top:12px">${est?.note || 'If a story does not have enough public conversation to fill the tier, Narrative collects what exists, shows the actual count against the target and lowers the stated weightage. It never pads.'} The margin of error describes the conversation collected, not public opinion.</p>
      <div class="btnrow"><button class="btn" data-close type="button">Use ${t.id}</button></div>`;
    $('#tier', panel).addEventListener('input', (e) => { pref.tier = TIERS[+e.target.value].id; store.set('tier', pref.tier); weightLabel(); draw(); });
    $$('[data-mode]', panel).forEach((b) => b.addEventListener('click', () => { pref.mode = b.dataset.mode; store.set('mode', pref.mode); weightLabel(); draw(); }));
    $$('[data-close]', panel).forEach((b) => b.addEventListener('click', close));
  };
  const close = () => { sheet.classList.remove('open'); $('#weightbtn').focus(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  sheet.classList.add('open'); document.addEventListener('keydown', onKey);
  $('.scrim', sheet).onclick = close;
  await draw(); $('#tier', panel)?.focus();
}
$('#weightbtn').addEventListener('click', openWeight);

// ---------- Time window: whole days in India time; defaults to the last 7 days ending today.
const istDay = (t = Date.now()) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);
const fmtDay = (d) => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return `${dd} ${MONTHS[m - 1].slice(0, 3)} ${y}`; };
const winLabel = (w) => (w?.fromDate ? `${fmtDay(w.fromDate)} – ${fmtDay(w.toDate)}` : '');
(() => { const f = $('#askfrom'), t = $('#askto'); const today = istDay(); t.max = today; f.max = today;
  f.value = store.get('from', '') || istDay(Date.now() - 6 * 86400e3); t.value = store.get('to', '') || today;
  if (t.value > today) t.value = today;
  const keep = () => { if (f.value > t.value) f.value = t.value; store.set('from', f.value); store.set('to', t.value); };
  f.addEventListener('change', keep); t.addEventListener('change', keep); })();
// ---------- Social depth: how far a run goes into social media, and what it costs.
pref.depth = store.get('depth', 'standard');
let DEPTHS_CACHE = null;
const loadDepths = async () => (DEPTHS_CACHE ||= await api('/api/depths').catch(() => null));
const depthLabel = async () => { const D = await loadDepths(); const d = D?.depths.find((x) => x.id === pref.depth); if (d) $('#depthlbl').textContent = `${d.name} · up to $${(d.id === 'standard' && D.standardBudget != null ? +D.standardBudget : d.budget).toFixed(2)}`; };
depthLabel();
async function openDepth() {
  const sheet = $('#sheet'), panel = $('#sheetpanel'); DEPTHS_CACHE = null; const D = await loadDepths(); if (!D) return toast('Could not load the depth levels.');
  const list = D.depths; const budgetOf = (d) => (d.id === 'standard' && D.standardBudget != null ? +D.standardBudget : d.budget);
  const draw = () => {
    const i = Math.max(0, list.findIndex((d) => d.id === pref.depth)); const d = list[i];
    panel.innerHTML = html`<div class="label">Before anything is collected</div>
      <h2 class="h2" id="sheettitle" style="margin-top:6px">How deep should this run go into social media?</h2>
      <p class="meta" style="margin-top:8px">Every level reads the news coverage in full and the free sources (YouTube comments, Bluesky, Mastodon). Depth sets how much is bought from Facebook, Instagram, Reddit, Quora and Google, and the most a run can cost: the build and every later top-up together.</p>
      <div class="slider"><label class="sr" for="depthr">Social depth</label>
        <input id="depthr" type="range" min="0" max="${list.length - 1}" step="1" value="${i}" aria-valuetext="${d.name}">
        <div class="ticks">${raw(list.map((x, j) => `<span class="${j === i ? 'on' : ''}">${esc(x.name)}</span>`).join(''))}</div></div>
      <p class="lede" style="font-size:17px">${d.gets}</p>
      <div class="kv" style="margin-top:14px">
        <span>Expected cost of a run</span><span><b>$${d.estimate.expected.toFixed(3)}</b></span>
        <span>The most a run can cost (its budget)</span><span>$${budgetOf(d).toFixed(2)}</span>
        <span>Typical cost of past runs at this level</span><span>${d.history ? `$${d.history.median.toFixed(3)} (median of ${d.history.runs} run${d.history.runs === 1 ? '' : 's'}; highest $${d.history.max.toFixed(3)})` : 'no runs yet'}</span>
        <span>Google results read per platform</span><span>${d.sitePages * 10}</span>
        <span>Comments bought per platform, at most</span><span>${d.comments || 'none'}</span>
        <span>Each platform's own keyword search</span><span>${d.keyword ? `yes, up to ${d.perPlatform} results a platform` : 'no'}</span>
        <span>Paid accuracy rounds a day while under 90%</span><span>${d.rounds}</span>
      </div>
      <div class="label" style="margin:16px 0 6px">Every level side by side</div>
      <div class="scroll-x"><table class="tt"><thead><tr><th>Level</th><th class="n">Expected</th><th class="n">At most</th><th class="n">Typical so far</th></tr></thead><tbody>${raw(list.map((x) => `<tr${x.id === d.id ? ' style="font-weight:600"' : ''}><td>${esc(x.name)}</td><td class="n">$${x.estimate.expected.toFixed(3)}</td><td class="n">$${budgetOf(x).toFixed(2)}</td><td class="n">${x.history ? '$' + x.history.median.toFixed(3) : '–'}</td></tr>`).join(''))}</tbody></table></div>
      <p class="meta" style="margin-top:10px">Expected costs use the data providers' published prices and what past runs actually bought; every run is logged and shown on its story. Deeper levels collect more, but most extra keyword-search results are off-topic and are filtered out: the gain is volume, at a falling return.</p>
      <div class="btnrow"><button class="btn" data-close type="button">Use ${d.name}</button></div>`;
    $('#depthr', panel).addEventListener('input', (e) => { pref.depth = list[+e.target.value].id; store.set('depth', pref.depth); depthLabel(); draw(); });
    $$('[data-close]', panel).forEach((b) => b.addEventListener('click', close));
  };
  const close = () => { sheet.classList.remove('open'); $('#depthbtn').focus(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  sheet.classList.add('open'); document.addEventListener('keydown', onKey); $('.scrim', sheet).onclick = close;
  draw(); $('#depthr', panel)?.focus();
}
$('#depthbtn').addEventListener('click', openDepth);
async function ask(question, { reuse = true, from = null, to = null } = {}) {
  try {
    const r = await api('/api/ask', { method: 'POST', body: { question, tier: pref.tier, mode: pref.mode, depth: pref.depth, reuse, from: from || $('#askfrom').value || null, to: to || $('#askto').value || null } });
    location.hash = r.reused ? `#/story/${r.id}/topline` : `#/live/${r.id}`;
    if (r.reused) toast('A fresh build of this story already exists. Opening it.');
  } catch (e) { toast(e.message); }
}
$('#askform').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#askq').value.trim(); if (q) { ask(q); $('#askq').value = ''; $('#askq').blur(); } });

// ---------- Router
const routes = [
  [/^#?\/?$/, today], [/^#\/stories$/, stories], [/^#\/live\/(\w+)$/, live], [/^#\/story\/(\w+)\/spread$/, spread], [/^#\/story\/(\w+)\/insights$/, insights], [/^#\/story\/(\w+)(?:\/(\w+))?$/, story],
  [/^#\/ops$/, ops], [/^#\/score$/, scoreHome], [/^#\/score\/(\w+)$/, scoreView], [/^#\/score\/(\w+)\/check$/, checkView], [/^#\/desk$/, desk], [/^#\/desk\/(\d+)$/, watch], [/^#\/register$/, register], [/^#\/settings(?:\?.*)?$/, settings], [/^#\/connections(?:\?.*)?$/, connections],
];
async function route() {
  measureNav();
  if (teardown) { try { teardown(); } catch {} teardown = null; }
  const hsh = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = hsh.match(re);
    if (m) {
      const active = /^#\/(story|live)\//.test(hsh) ? '#/stories' : /^#\/score\//.test(hsh) ? '#/score' : hsh === '#' || hsh === '#/' ? '#/' : hsh.replace(/\?.*$/, '');
      $$('#navlinks a').forEach((a) => (a.getAttribute('href') === active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
      $('#ask').style.display = /ops|desk|register|settings|score|connections/.test(hsh) ? 'none' : '';
      try { await fn(...m.slice(1)); } catch (e) { main.innerHTML = html`<div class="col"><p class="empty">${e.message}</p></div>`; }
      scrollTo({ top: 0 });
      return;
    }
  }
  main.innerHTML = html`<div class="col"><p class="empty">That page does not exist. <a href="#/">Go to today’s front page.</a></p></div>`;
}
addEventListener('hashchange', route);

// ---------- Control room (modern design): what every crawler, reader and background job is doing, live.
async function ops() {
  let seen = 0, timer = null;
  const me = String(Math.random()); // a newer render of this page retires this one's poll
  const pad = (n) => String(n).padStart(2, '0');
  const clock = (t) => { const p = ist(t); return `${pad(p.h)}:${p.min}:${pad(new Date(t).getSeconds())}`; };
  const money = (x) => '$' + (+x || 0).toFixed(x >= 1 ? 2 : 3);
  main.innerHTML = `<div class="ops">
    <div class="ops-win">
      <div class="ops-chrome"><span class="d r"></span><span class="d y"></span><span class="d g"></span><span class="ops-path">~/digimarks — control room — <span id="opsclock"></span></span></div>
      <div class="ops-head">DIGIMARKS <span class="sep">·</span> <b>CRAWLERS COLLECT</b> <span class="sep">·</span> <i>READERS WRITE</i> <span class="sep">·</span> <u>VERIFIER CHECKS</u></div>
      <div class="ops-legend"><span class="lg b">crawl · news index</span><span class="lg g">collection · social</span><span class="lg v">verifier · on call</span><span class="lg a">spend · ledger</span><span class="lg live" id="opslive">connecting…</span></div>
      <div class="ops-grid">
        <aside class="ops-rail" id="opsrail"></aside>
        <section class="ops-main">
          <div class="ops-box" id="opsnow"><span class="tag">now</span></div>
          <div class="ops-2">
            <div class="ops-box" id="opsplat"><span class="tag">collection · last 7 days</span></div>
            <div class="ops-box" id="opsidx"><span class="tag">index · everything stored</span></div>
          </div>
          <div class="ops-flow" aria-hidden="true"></div>
          <div class="ops-lbl" id="opsjobslbl">background agents</div>
          <div class="ops-agents" id="opsjobs"></div>
          <div class="ops-flow" aria-hidden="true"></div>
          <div class="ops-lbl">pipeline stages · <b>last 24 hours</b></div>
          <div class="ops-agents" id="opsstages"></div>
        </section>
      </div>
      <div class="ops-log" aria-live="off"><div class="ops-loghead">session log <span>[ live · <span class="spin"></span> ]</span></div><div id="opslog"></div></div>
      <form class="ops-prompt" id="opsask" autocomplete="off"><label for="opsq">~/digimarks <span>$</span> ask</label><input id="opsq" maxlength="300" placeholder="what is happening with…" aria-label="Ask about any story"><span class="cur" aria-hidden="true"></span></form>
    </div></div>`;
  main.dataset.ops = me;
  $('#opsask').onsubmit = (e) => { e.preventDefault(); const v = $('#opsq').value.trim(); if (v) ask(v); };
  const bar = (v, max, cls = '') => `<span class="ops-bar ${cls}"><i style="width:${max ? Math.max(2, Math.round(100 * v / max)) : 0}%"></i></span>`;
  const draw = (d) => {
    $('#opsclock').textContent = clock(d.at);
    const P = d.presence, jobs = P.jobs || [], running = jobs.filter((j) => j.running).length;
    $('#opslive').textContent = P.live ? `live · ${P.tabs} tab${P.tabs === 1 ? '' : 's'} open` : 'idle · no tab heard';
    $('#opslive').classList.toggle('on', !!P.live);
    // Verifier rail
    const V = d.verifier, total = V.claims.reduce((a, c) => a + c.n, 0) || 1;
    const lastClaim = V.last ? `» ${esc(V.last.status)}: ${esc(String(V.last.text).slice(0, 110))}${V.last.text.length > 110 ? '…' : ''}` : '» no disputed claims';
    $('#opsrail').innerHTML = `<h3>VERIFIER</h3><div class="sub">claims · sources · on call</div><div class="sel">▸ CODE VERIFIER ARMED</div>
      <p class="note">checks every sentence a reader writes against the claims and sources it cites</p>
      <p class="note">last flag:<br><span class="flag">${lastClaim}</span></p>
      ${V.claims.map((c) => `<div class="kv2"><span>${esc(c.status || 'unlabelled')}</span><b>${indian(c.n)}</b></div>${bar(c.n, total, c.status === 'disputed' ? 'red' : c.status === 'confirmed' ? 'grn' : '')}`).join('')}
      <div class="kv2 gap"><span>lenses written</span><b>${indian(V.lenses)}</b></div>
      <div class="kv2"><span>editor queue</span><b>${indian(V.review)}</b></div>
      <p class="note">never writes the story. it rejects unsourced or off-topic sentences and the reader writes them again.</p>`;
    // Now
    const B = d.building, D = d.day, busy = [...B.stories.map((s) => ({ ...s, k: 'story', h: '#/live/' + s.id })), ...B.scorecards.map((s) => ({ ...s, k: 'scorecard', h: '#/score/' + s.id }))];
    $('#opsnow').innerHTML = `<span class="tag">now</span>${busy.length ? busy.map((b) => `<a class="ops-busy" href="${b.h}"><span class="pulse"></span>${b.k} · ${esc(b.t)}</a>`).join('') : `<div class="ops-idle">no build running · ${indian(d.totals.sources)} sources watched · ${running} background agent${running === 1 ? '' : 's'} working</div>`}
      <div class="ops-kpi"><span>spend 24 h <b>${money(D.cost)}</b></span><span>saved by cache <b>${money(D.saved)}</b></span><span>calls <b>${indian(D.calls)}</b></span><span>pages fetched <b>${indian(D.fetches)}</b></span><span>refused <b class="${D.refused ? 'warnc' : ''}">${indian(D.refused)}</b></span><span>index <b>${indian(d.ingest?.total || d.totals.documents)}</b></span></div>`;
    // Platforms
    const pmax = Math.max(1, ...d.platforms.map((p) => p.n));
    $('#opsplat').innerHTML = `<span class="tag">collection · last 7 days</span>${d.platforms.length ? d.platforms.map((p) => `<div class="ops-meter"><span>${esc(plName(p.platform))}</span>${bar(p.n, pmax, 'grn')}<em>${indian(p.n)}</em></div>`).join('') : '<div class="ops-idle">nothing collected this week</div>'}`;
    const T = d.totals;
    $('#opsidx').innerHTML = `<span class="tag">index · everything stored</span>${[['sources', T.sources], ['documents', T.documents], ['social posts', T.posts], ['claims', T.claims], ['stories', T.stories], ['scorecards', T.scorecards]].map(([k, v]) => `<div class="ops-meter"><span>${k}</span>${bar(Math.log10(v + 1), Math.log10(T.documents + 1), 'amb')}<em>${indian(v)}</em></div>`).join('')}`;
    // Jobs
    $('#opsjobslbl').innerHTML = `background agents · <b>run only while this app is open</b> · [ ${running} / ${jobs.length} working ]`;
    $('#opsjobs').innerHTML = jobs.map((j, i) => { const st = j.paused ? 'paused' : j.running ? 'working' : j.error ? 'error' : j.lastRun ? 'idle' : 'queued';
      const due = j.lastRun ? Math.min(100, Math.round(100 * (d.at - j.lastRun) / (j.everyMin * 60e3 || 1))) : 0;
      return `<div class="ops-box ops-agent ${st}"><span class="tag">${pad(i + 1)} ${st === 'working' ? 'live' : 'job'}</span><div class="n">${esc(j.name.toLowerCase())}</div><div class="m">every ${j.everyMin} min${j.runs ? ` · ${j.runs} run${j.runs === 1 ? '' : 's'}` : ''}</div>${bar(st === 'working' ? 100 : due, 100, st === 'working' ? 'run' : '')}<div class="s">${j.paused ? 'paused in this copy' : j.lastRun ? 'last ' + ago(j.lastRun) : 'not run yet'}</div><div class="st">${st === 'working' ? 'working…' : st}${j.error ? ' · ' + esc(String(j.error).slice(0, 40)) : ''}</div></div>`; }).join('');
    // Stages
    const smax = Math.max(1, ...d.stages.map((s) => s.n));
    $('#opsstages').innerHTML = d.stages.length ? d.stages.map((s, i) => `<div class="ops-box ops-agent ${d.at - s.last < 120e3 ? 'working' : 'done'}"><span class="tag">${pad(i + 1)} stage</span><div class="n">${esc(s.stage)}</div><div class="m">${indian(s.n)} calls · ${money(s.cost)}</div>${bar(s.n, smax, 'grn')}<div class="s">last ${ago(s.last)}</div></div>`).join('') : '<div class="ops-idle">no stage has run in the last 24 hours</div>';
    // Log
    const fresh = d.log.filter((r) => r.t > seen).reverse();
    if (fresh.length) {
      const box = $('#opslog');
      for (const r of fresh.slice(-14)) box.insertAdjacentHTML('afterbegin', `<div class="ops-row ${r.bad ? 'bad' : ''}"><span class="t">${clock(r.t)}</span><span class="w ${r.who}">${esc(r.who)}</span><span class="x">${esc(r.stage)} · ${esc(r.what)}${r.cost ? ` <em>${money(r.cost)}</em>` : ''}</span></div>`);
      while (box.children.length > 14) box.lastElementChild.remove();
      seen = Math.max(seen, ...d.log.map((r) => r.t));
    }
  };
  const alive = () => main.dataset.ops === me && !!$('#opsclock');
  const tick = async () => {
    if (!alive()) return clearInterval(timer);
    try { const d = await api('/api/ops' + (seen ? '?since=' + (seen - 1) : '')); if (alive()) draw(d); }
    catch (e) { if (alive()) $('#opslive').textContent = 'offline · ' + e.message; }
  };
  await tick(); timer = setInterval(tick, 4000);
  teardown = () => { clearInterval(timer); delete main.dataset.ops; };
}

// ---------- Today
async function today() {
  main.innerHTML = html`<div class="col mast"><div class="date"><span class="label">The front page</span><span class="label" id="idx"></span></div>
    <div class="lead"><div class="skel skline" style="width:40%"></div><div class="skel" style="height:96px;margin-top:12px"></div><div class="skel skline" style="margin-top:18px"></div><div class="skel skline" style="width:80%"></div></div></div>`;
  const geo = store.get('geo', '');
  const d = await api('/api/front' + (geo ? '?geo=' + encodeURIComponent(geo) : ''));
  if (geo && !d.geo) store.set('geo', '');
  $('#navfoot').innerHTML = html`${indian(d.indexed)} documents indexed${d.ingest.lastCycle ? ` from ${d.ingest.feedsOk} feeds` : ''}.<br>${d.ingest.running ? 'Collecting from the source register now.' : 'Last collection ' + ago(d.ingest.lastCycle) + '.'}<br>${d.llm ? 'Model writer on, behind the verifier.' : 'Extractive writer: every sentence is the source’s own wording.'}`;
  const [top, ...rest] = d.stories;
  const y = d.yours;
  // Your stories, in two parts: what you searched, then the relevant news picked up since each was built.
  const searched = y.groups.length ? `<div class="label part">What you searched</div><div class="yours">${y.groups.map((g) => `<a class="ycard rise" href="#/${g.status === 'building' ? 'live' : 'story'}/${g.id}${g.status === 'ready' ? '/topline' : ''}">
      <span class="ytop"><span class="cs ${g.status === 'ready' ? 'covered' : g.status === 'building' ? 'partial' : 'notcovered'}">${g.status === 'building' ? 'building now' : g.status === 'ready' ? 'ready' : esc(g.status || 'failed')}</span><span class="meta">${ago(g.when)}${g.builds > 1 ? ` · built ${g.builds} times` : ''}</span></span>
      <span class="yt">${esc(g.title || g.question)}</span>
      ${g.title && g.title !== g.question ? `<span class="yq">“${esc(g.question)}”</span>` : ''}
      <span class="meta">${[g.documents && `${indian(g.documents)} documents`, g.claims && `${indian(g.claims)} claims`, g.sites && `${indian(g.sites)} sites`, g.categories && `${g.categories} source categories`, g.posts && `${indian(g.posts)} posts`, g.place && `about ${esc(g.place)}`].filter(Boolean).join(' · ')}</span>
      ${g.picked?.count ? `<span class="newbadge">${indian(g.picked.count)} new report${g.picked.count === 1 ? '' : 's'} since built</span>` : ''}</a>`).join('')}</div>
      ${y.total > y.groups.length ? `<p class="meta"><a href="#/stories">All ${y.total} of your stories →</a></p>` : ''}` : '';
  const moving = y.groups.filter((g) => g.picked?.count).sort((a, b) => b.picked.last6 - a.picked.last6 || b.picked.count - a.picked.count);
  const pickedHTML = y.groups.length ? `<div class="label part" style="margin-top:26px">Now being picked up · relevant news since each story was built</div>
    ${moving.length ? moving.map((g) => `<div class="pick rise"><div class="ph"><a href="#/story/${g.id}/topline" class="pt-t">${esc(g.title || g.question)}</a>
        <span class="meta"><b>${indian(g.picked.count)} new report${g.picked.count === 1 ? '' : 's'}</b> from ${indian(g.picked.outlets)} outlet${g.picked.outlets === 1 ? '' : 's'} since ${fWhen(g.picked.since)}${g.picked.last6 ? ` · ${indian(g.picked.last6)} in the last 6 hours` : ''}${g.tracked ? ' · on the desk' : ''}</span>
        <button class="btn link" type="button" data-rebuild="${g.id}">Rebuild with these →</button></div>
        ${g.picked.items.map((i) => `<div class="pi"><span class="meta">${fWhen(i.published)}</span><span><a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a><span class="meta"> · ${esc(i.outlet)}${i.category ? ' · ' + esc(i.category) : ''}</span></span></div>`).join('')}</div>`).join('')
      : '<p class="empty" style="padding:8px 0">Nothing new on your stories since they were built. Relevant reports appear here as the sources publish them.</p>'}` : '';
  const yoursHTML = y.groups.length ? searched + pickedHTML : '<p class="empty" style="padding:8px 0">Ask about any story below. Every story you ask for collects here, grouped by question, with the relevant news that arrives after it.</p>';
  const bindYours = () => $$('[data-rebuild]').forEach((b) => b.onclick = async () => { b.disabled = true; const r = await api(`/api/stories/${b.dataset.rebuild}/refresh`, { method: 'POST' }); location.hash = '#/live/' + r.id; });
  if (!d.total) {
    main.innerHTML = html`<div class="col mast">${raw(section(0, 'Your stories', yoursHTML))}<p class="empty">The first collection is still running. Unfolding stories appear here within a minute.</p></div>`; bindYours();
    setTimeout(() => location.hash === '#/' && today(), 15000); return;
  }
  main.innerHTML = html`<div class="col mast">
    <div class="date"><span class="label">The front page</span><span class="label">${indian(d.last24)} reports in 24 hours</span></div>
    <div class="bignums" style="margin-top:18px">${raw([[d.indexed, 'reports indexed from the source register'], [d.last24, 'new reports in the last 24 hours'], [d.stories.length, 'stories unfolding now'], [d.stories.reduce((a, x) => a + x.outletCount, 0), 'outlet reports across them'], [y.total, 'stories you have asked for']].map(([v, k]) => `<div class="bignum"><span class="v num" data-count="${v || 0}">${indian(v || 0)}</span><span class="k">${k}</span></div>`).join(''))}</div>
    ${raw(section(0, 'Your stories', yoursHTML, y.total ? `<span class="meta">${y.total} asked${y.building ? ` · ${y.building} building now` : ''} · <a href="#/stories">all</a></span>` : ''))}
    <section class="section rise" id="unfolding"><header><span class="label"><span class="rn">II</span>Unfolding now, from ${indian(d.indexed)} indexed reports</span></header>
    ${raw(geoBar(d))}
    ${raw(!top ? `<p class="empty">No unfolding story ${d.geo.axis === 'in' ? 'is being carried by outlets in' : 'is about'} ${esc(d.geo.name)} right now. Pick another place, or <a href="#" data-geo="">see everywhere</a>.</p>` : '')}
    ${raw(top ? html`<article class="lead" style="padding-top:6px">
      <div class="kicker"><span class="label"><b>Story of the day</b></span><span class="mom ${top.momentum}">${top.momentum}</span>${raw(top.place ? `<span class="label">About ${esc(top.place)}</span>` : '')}</div>
      <h1 class="display">${top.title}</h1>
      ${raw(top.summary ? `<p class="lede">${esc(top.summary)}</p>` : '')}
      <p class="meta" style="margin-top:12px"><b>${top.independent} independent origins</b> across ${top.outletCount} outlets · ${top.outlets.slice(0, 4).join(', ')} · latest ${fWhen(top.latest)}</p>
      <div class="entry" role="group" aria-label="Ways into this story">
        <button type="button" data-go="read"><span class="h3">Read</span><span class="meta">The story through twelve lenses</span></button>
        <button type="button" data-go="weigh"><span class="h3">Weigh</span><span class="meta">What is confirmed, and what is not</span></button>
        <button type="button" data-go="trace"><span class="h3">Trace</span><span class="meta">Where it started and how it spread</span></button>
      </div>
      ${raw(hereLine(top, d.geo))}${raw(pathLine(top))}
    </article>` : '')}
    ${raw(V.bubbles(d.stories.map((x) => { const h = d.geo?.axis === 'in' && x.here ? x.here : x; const where = h === x ? '' : ` in ${d.geo.name}`;
      return { t: h.latest, y: h.independent, w: h.outletCount, q: x.title, color: MOMC[h.momentum] || V.C(0), tip: `${x.title}\n${h.independent} independent origin${h.independent === 1 ? '' : 's'} · ${h.outletCount} outlet${h.outletCount === 1 ? '' : 's'}${where}${where ? ` (${x.outletCount} everywhere)` : ''}\n${h.momentum}${where}${x.place ? ' · about ' + x.place : ''}\nClick to build this story` }; }),
      { title: d.geo?.axis === 'in' ? `Every story unfolding in ${d.geo.name} at a glance · size is ${d.geo.name} outlets carrying it` : d.geo ? `Every unfolding story about ${d.geo.name} at a glance · size is outlets carrying it` : 'Every unfolding story at a glance · size is outlets carrying it' }))}
    ${raw(d.stories.length > 1 ? `<ul class="vleg" style="margin:-4px 0 6px">${Object.entries(MOMC).map(([k, c]) => `<li><i style="background:${c}"></i><span>${k}</span></li>`).join('')}</ul>` : '')}
    <ol class="unfold">${raw(rest.map((s) => `<li class="rise"><div><a class="t" href="#" data-q="${esc(s.title)}">${esc(s.title)}</a>
      <div class="meta"><span class="mom ${s.momentum}">${s.unfolding ? 'unfolding · ' : ''}${s.momentum}</span><span>${s.independent} independent origins · ${s.outletCount} outlets</span>${s.place ? `<span>About ${esc(s.place)}</span>` : ''}<span>${fWhen(s.latest)}</span></div>${hereLine(s, d.geo)}${pathLine(s)}</div></li>`).join(''))}</ol></section>
    ${raw(d.stories.length ? section(2, d.geo ? `How these stories are spreading, place by place` : 'How the stories are spreading, place by place', spreadHTML(d), `<span class="meta">where each story is being picked up</span>`) : '')}
    ${raw(d.places.length ? section(3, 'Where the conversation is moving', `<p class="meta" style="margin:-6px 0 10px">“About”: where the unfolding stories are happening, by independent origins.</p>${V.treemap(d.places.map((p, i) => ({ label: p.name, value: p.n, cls: 'c' + (i % 8), sub: `${p.n} origin${p.n === 1 ? '' : 's'}` })), { h: 220 })}<div class="places" style="margin-top:14px">${d.places.map((p) => `<div>${esc(p.name)}</div><div class="meta" style="text-align:right">${p.n} independent origin${p.n === 1 ? '' : 's'}</div>`).join('')}</div>`) : '')}
    ${raw(section(4, 'How a story is built', V.flow(BUILD_STEPS, { cls: 'wrap' })))}
    <p class="foot">Narrative collects only through official APIs, open protocols, feeds and pages whose robots.txt allows it, with an honest user agent. Summaries are attributed and link out; articles are never reproduced.</p></div>`;
  bindYours();
  const setGeo = (v) => { store.set('geo', v || ''); today().then(() => $('#unfolding')?.scrollIntoView({ block: 'start' })); };
  $('#geo')?.addEventListener('change', (e) => setGeo(e.target.value));
  $$('[data-geo]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); setGeo(b.dataset.geo); }));
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => { store.set('after', b.dataset.go); ask(top.title); }));
  $$('[data-q]').forEach((a) => { a.addEventListener('click', (e) => { e.preventDefault(); ask(a.dataset.q); }); a.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ask(a.dataset.q); } }); });
}
const MOMC = { accelerating: 'var(--c2)', steady: 'var(--c1)', slowing: 'var(--c3)' };
const span = (ms) => { const m = Math.round(ms / 60000); if (m < 60) return `${m} min`; const h = Math.floor(m / 60); return h < 24 ? `${h}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}` : `${Math.floor(h / 24)}d ${h % 24}h`; };
const pressOf = (m) => (m === 'National' ? 'the national press' : m === 'International' ? 'the international press' : m);
const nth = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
// Geography filter for Unfolding now: where a story is being picked up (the outlets' market) or where it happens.
function geoBar(d) {
  const cur = d.geo ? `${d.geo.axis}:${d.geo.name}` : '';
  const opt = (axis, x) => `<option value="${axis}:${esc(x.name)}" ${cur === `${axis}:${x.name}` ? 'selected' : ''}>${esc(x.name)} · ${x.stories} stor${x.stories === 1 ? 'y' : 'ies'}</option>`;
  const quick = d.geos.in.slice(0, 8).map((x) => `<button type="button" class="gchip${cur === 'in:' + x.name ? ' on' : ''}" data-geo="in:${esc(x.name)}" aria-pressed="${cur === 'in:' + x.name}">${esc(x.name)} <span class="muted">${x.stories}</span></button>`).join('');
  return `<div class="gbar" role="group" aria-label="Geography"><label class="label" for="geo">Geography</label>
    <select id="geo"><option value="">Everywhere · ${d.total} stories</option><optgroup label="Picked up by outlets in">${d.geos.in.map((x) => opt('in', x)).join('')}</optgroup>${d.geos.about.length ? `<optgroup label="Happening in">${d.geos.about.map((x) => opt('about', x)).join('')}</optgroup>` : ''}</select>
    ${d.geo ? `<span class="meta">${d.matched} of ${d.total} unfolding stories ${d.geo.axis === 'in' ? 'carried by outlets in' : 'about'} <b>${esc(d.geo.name)}</b> · <a href="#" data-geo="">clear</a></span>` : `<span class="meta">Choose a place to see what is being picked up there</span>`}
    <div class="gquick">${quick}</div></div>`;
}
// How the story is doing in the chosen market.
function hereLine(s, g) {
  const h = s.here; if (!g || g.axis !== 'in' || !h) return '';
  const when = h.order === 1 ? `broke here first, ${fWhen(h.first)}` : `picked up here ${span(h.lag)} after it broke in ${esc(pressOf(h.origin))} (${nth(h.order)} of ${h.of} places)`;
  return `<div class="here"><span class="mom ${h.momentum}">${h.momentum} here</span><span>${when}</span><span>${h.n} report${h.n === 1 ? '' : 's'} from ${h.outletCount} outlet${h.outletCount === 1 ? '' : 's'} here: ${esc(h.outlets.slice(0, 3).join(', '))}</span>${h.last6 ? `<span>${h.last6} in the last 6 hours</span>` : ''}</div>`;
}
// The order in which places picked the story up.
function pathLine(s) {
  if (!s.spread || s.spread.length < 2) return '';
  const steps = s.spread.slice(0, 7).map((x, i) => `<span data-tip="${esc(x.name)}\nfirst report ${fWhen(x.first)}${i ? ` · ${span(x.first - s.first)} after the first` : ' · first to carry it'}\n${x.n} reports · ${x.outletCount} outlets · ${x.momentum}">${esc(x.name)}${i ? ` <span class="muted">+${span(x.first - s.first)}</span>` : ''}</span>`);
  return `<div class="path"><span class="label">Spread</span>${steps.join('<i aria-hidden="true">→</i>')}${s.spread.length > 7 ? `<span class="muted">+${s.spread.length - 7} more</span>` : ''}</div>`;
}
// Stories × markets: reports from each market's outlets, with the order each picked it up.
function spreadHTML(d) {
  const rows = d.stories.slice(0, 10), cols = d.markets; if (!cols.length) return '<p class="empty">None of these stories can be placed by outlet yet.</p>';
  const max = Math.max(1, ...rows.flatMap((s) => s.spread.map((x) => x.n)));
  const cur = d.geo?.axis === 'in' ? d.geo.name : '';
  const grid = `<div class="sgrid" style="grid-template-columns:minmax(160px,2.4fr) repeat(${cols.length}, minmax(58px,1fr))"><div></div>${cols.map((c) => `<button type="button" class="cl ch2${c === cur ? ' on' : ''}" data-geo="${c === cur ? '' : 'in:' + esc(c)}" title="${c === cur ? 'Show everywhere' : 'Show what is picked up in ' + esc(c)}">${esc(c)}</button>`).join('')}
    ${rows.map((s) => `<div class="cl rl" title="${esc(s.title)}">${esc(s.title)}</div>${cols.map((c) => { const x = s.spread.find((y) => y.name === c); if (!x) return '<div class="sc empty-c" aria-label="not carried">·</div>';
      const o = s.spread.indexOf(x) + 1; const a = Math.round(14 + 56 * Math.sqrt(x.n / max));
      return `<div class="sc${c === cur ? ' on' : ''}" style="background:color-mix(in oklab, var(--c1) ${a}%, var(--surface))" data-tip="${esc(s.title)}\n${esc(c)}: ${x.n} reports from ${x.outletCount} outlets\n${o === 1 ? 'first place to carry it, ' + fWhen(x.first) : `${nth(o)} to pick it up, ${span(x.first - s.first)} after the first`}\n${x.momentum} here${x.last6 ? ` · ${x.last6} in the last 6 hours` : ''}"><b>${x.n}</b><span class="o">${nth(o)}</span></div>`; }).join('')}`).join('')}</div>`;
  const chart = V.columns(d.pulse.buckets, d.pulse.keys, { colors: Object.fromEntries(d.pulse.keys.map((k, i) => [k, k === 'other' ? 'var(--mid)' : V.C(i)])), names: Object.fromEntries(Object.entries(d.pulse.names).map(([k, n]) => [k, n.length > 60 ? n.slice(0, 58) + '…' : n])), unit: 'reports',
    title: `Reports every two hours${d.geo?.axis === 'in' ? ` from outlets in ${d.geo.name}` : ''}, for the leading stories` });
  return `<p class="meta" style="margin:-6px 0 12px">Each cell counts the reports from outlets publishing for that place, and the order in which the place picked the story up (1st broke it). Darker means more reports. Click a place to filter.</p>${grid}<div style="margin-top:22px">${chart}</div>`;
}
const BUILD_STEPS = [
  { label: 'Ask', sub: 'Any story, in any Indian language or English', icon: '01' },
  { label: 'Plan', sub: 'Names, keywords, hashtags and places drawn from the question' },
  { label: 'Search and crawl', sub: '141 sources in 12 categories, at each site’s permitted pace' },
  { label: 'Separate the story', sub: 'Every claim graded central, supporting, background or off-topic' },
  { label: 'Verify', sub: 'Confirmed, reported, single source or disputed, by independent origins' },
  { label: 'Read through 12 lenses', sub: 'Every sentence cites its sources; numbers checked in code' },
  { label: 'Insights and the desk', sub: 'Who it favours, how to respond, and live tracking' },
];

// ---------- Stories list
// Confirmation before a permanent delete: says what goes, and that it cannot be undone.
function confirmDelete(titles, { one = 'story', many = 'stories', what = null } = {}) {
  return new Promise((resolve) => {
    const sheet = $('#sheet'), panel = $('#sheetpanel'); const n = titles.length;
    panel.innerHTML = html`<div class="label">Delete permanently</div>
      <h2 class="h2" id="sheettitle" style="margin-top:6px">Delete ${n === 1 ? 'this ' + one : `these ${n} ${many}`}?</h2>
      <ul class="dellist">${raw(titles.slice(0, 12).map((t) => `<li>${esc(t)}</li>`).join(''))}${raw(n > 12 ? `<li class="meta">and ${n - 12} more</li>` : '')}</ul>
      <p class="meta" style="margin-top:8px">${what ? what(n) : `Its reports, claims, lenses, social posts, narratives and insights brief are removed and cannot be recovered. The cost record of ${n === 1 ? 'its run' : 'their runs'} is kept.`}</p>
      <div class="btnrow"><button class="btn danger" type="button" id="delyes">Delete ${n === 1 ? one : n + ' ' + many}</button><button class="btn ghost" type="button" id="delno">Cancel</button></div>`;
    const done = (v) => { sheet.classList.remove('open'); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    sheet.classList.add('open'); document.addEventListener('keydown', onKey); $('.scrim', sheet).onclick = () => done(false);
    $('#delyes', panel).onclick = () => done(true); $('#delno', panel).onclick = () => done(false); $('#delno', panel).focus();
  });
}
async function deleteStories(items) {
  const bad = []; let ok = 0;
  for (const s of items) { try { await api('/api/stories/' + s.id, { method: 'DELETE' }); ok++; } catch (e) { bad.push(`${s.title || s.question}: ${e.message}`); } }
  toast(bad.length ? `${ok} deleted; ${bad.length} not deleted (${bad[0]})` : `${ok} ${ok === 1 ? 'story' : 'stories'} deleted.`);
}

// ---------- Stories list: select and delete the ones no longer needed.
async function stories() {
  const list = await api('/api/stories');
  const locked = (s) => s.tracked || s.building || s.status === 'building';
  main.innerHTML = html`<div class="col mast"><div class="date"><span class="label">Stories</span><span class="label">${list.length} built</span></div>
    ${raw(list.length ? `<div class="seltools"><label class="selall"><input type="checkbox" id="selall"> Select all</label><span class="meta" id="selcount">None selected</span><button class="btn soft sm danger" type="button" id="delsel" disabled>Delete selected</button></div>
    <div class="rows">${list.map((s) => `<div class="srow"><input type="checkbox" class="sel" data-id="${s.id}" aria-label="Select ${esc(s.title || s.question)}" ${locked(s) ? 'disabled' : ''}>
      <div><a href="#/${s.status === 'building' ? 'live' : 'story'}/${s.id}${s.status === 'ready' ? '/topline' : ''}" style="color:var(--ink);font:500 22px/1.2 var(--display)">${esc(s.title || s.question)}</a>
      <div class="meta" style="margin-top:4px"><span class="q">${esc(s.question)}</span> · ${s.status} · ${ago(s.refreshed)}${s.fromDate ? ` · ${esc(winLabel(s))}` : ''}${s.depth ? ` · ${esc(s.depth)} depth` : ''}${s.cost ? ` · <b>cost ${money(s.cost)}</b>` : ''}${s.tracked ? ' · <b>on the desk</b> (stop tracking to delete)' : ''}${s.building ? ' · building' : ''}</div></div></div>`).join('')}</div>` : '<p class="empty">Nothing asked yet. Use the bar below to ask about any story.</p>')}</div>`;
  if (!list.length) return;
  const boxes = $$('.sel').filter((b) => !b.disabled);
  const update = () => { const n = boxes.filter((b) => b.checked).length; $('#selcount').textContent = n ? `${n} selected` : 'None selected'; $('#delsel').disabled = !n; $('#delsel').textContent = n ? `Delete ${n} selected` : 'Delete selected'; $('#selall').checked = n && n === boxes.length; };
  boxes.forEach((b) => b.addEventListener('change', update));
  $('#selall').addEventListener('change', (e) => { boxes.forEach((b) => (b.checked = e.target.checked)); update(); });
  $('#delsel').onclick = async () => {
    const chosen = list.filter((s) => boxes.find((b) => b.checked && b.dataset.id === s.id));
    if (!chosen.length || !(await confirmDelete(chosen.map((s) => `${s.title || s.question} · built ${ago(s.refreshed)}${s.fromDate ? ' · ' + winLabel(s) : ''}${s.cost ? ' · cost ' + money(s.cost) : ''}`)))) return;
    await deleteStories(chosen); stories();
  };
}

// ---------- Live story
const STAGE_SUB = { plan: 'Reading the question', retrieval: 'The index first', facts: 'Graded by independent origins', crawl: 'Live pages, by category', spread: 'Origin to branches', narratives: 'Grouped claims', social: 'Public conversation', ready: 'Twelve lenses' };
const STAGES = [['plan', 'Plan'], ['retrieval', 'Search'], ['facts', 'First facts'], ['crawl', 'Live crawl'], ['spread', 'Spread'], ['narratives', 'Narratives'], ['social', 'Social'], ['ready', 'Ready']];
async function live(id) {
  main.innerHTML = html`<div class="col">
    <p class="question" id="lq"><span class="skel">Loading the question</span></p>
    <div class="stage"><div class="line"><span class="now breathe" id="now">Reading the first reports</span><span class="label num" id="timer">0.0 s</span></div>
      <div class="progress"><i id="prog" style="width:2%"></i></div>
      <div id="stages" style="margin-top:16px">${raw(V.flow(STAGES.map(([k, l]) => ({ key: k, label: l, sub: STAGE_SUB[k] })), { cls: 'live wrap' }))}</div></div>
    <div class="counters" id="counters">${raw(['Sources', 'Documents', 'Claims', 'Sites', 'Refused', 'Posts'].map((l, i) => `<div><span class="label">${l}</span><span class="big num" data-c="${['sources', 'documents', 'claims', 'sites', 'refused', 'social'][i]}">0</span></div>`).join(''))}</div>
    <section class="section" id="planbox" hidden><header><span class="label"><span class="rn">I</span>Searching for</span><button class="btn link" id="replan" hidden type="button">Search again with these terms</button></header><div class="plan" id="plan"></div><p class="meta" style="margin-top:10px">Remove a term or add one, then search again. The plan is built from your question; nothing else is assumed.</p></section>
    <section class="section" id="lensbox" hidden><header><span class="label"><span class="rn">II</span>Lenses</span><span class="meta">A dot shows a lens is ready</span></header><div class="tabs" style="position:static;margin:0;padding:0;border:0"><div class="track" id="lenspick"></div></div><div id="tlprev" style="margin-top:14px"></div></section>
    <section class="section" id="factbox" hidden><header><span class="label"><span class="rn">III</span>Facts so far</span><span class="meta" id="factmeta"></span></header><div id="facts"></div></section>
    <section class="section" id="crawlbox" hidden><header><span class="label"><span class="rn">IV</span>The trail</span><span class="meta" id="crawlmeta"></span></header><div id="alloc"></div><div class="crawl" id="crawl" aria-live="polite"></div></section>
    <section class="section" id="spreadbox" hidden><header><span class="label"><span class="rn">V</span>How it spread</span></header><div id="tree"></div></section>
    <section class="section" id="narrbox" hidden><header><span class="label"><span class="rn">VI</span>Narratives</span></header><div id="narrs"></div></section>
    <section class="section" id="socbox" hidden><header><span class="label"><span class="rn">VII</span>Social pulse</span></header><div id="soc"></div></section>
    <section class="section" id="covbox" hidden><header><span class="label"><span class="rn">VIII</span>Coverage</span></header><div id="cov"></div></section>
    <div id="readybox"></div></div>`;
  const started = Date.now(); let serverT = 0; let done = false;
  const tick = setInterval(() => { if (!done) $('#timer').textContent = ((Date.now() - started) / 1000).toFixed(1) + ' s'; }, 100);
  const factsByText = new Map(); let planState = null; const lensReady = new Set();
  const show = (sel) => { const el = $(sel); if (el.hidden) { el.hidden = false; el.classList.add('rise'); } };
  api('/api/stories/' + id).then((s) => { $('#lq').textContent = s.question; }).catch(() => {});
  const es = new EventSource(`/api/stories/${id}/events`);
  const on = (type, fn) => es.addEventListener(type, (e) => { const d = JSON.parse(e.data); serverT = d.t || serverT; try { fn(d); } catch (err) { console.error(err); } });
  on('stage', (d) => {
    const i = STAGES.findIndex(([k]) => k === d.stage);
    $('#now').textContent = d.label; $('#now').classList.toggle('breathe', d.stage === 'facts' || d.stage === 'plan');
    $('#prog').style.width = Math.max(4, (100 * (i + 0.5)) / STAGES.length) + '%';
    $$('#stages [data-s]').forEach((s, j) => { s.classList.toggle('done', j < i); s.classList.toggle('on', j === i); });
  });
  on('counters', (c) => { for (const [k, v] of Object.entries(c)) { const el = $(`[data-c="${k}"]`); if (el && el.textContent !== String(v)) { el.textContent = indian(v); el.classList.remove('rise'); void el.offsetWidth; el.classList.add('rise'); } } });
  on('plan', (p) => {
    planState = p; show('#planbox');
    const chip = (kind, v, acc) => `<span class="chip ${acc ? 'acc' : ''}" data-k="${kind}" data-v="${esc(v)}">${esc(v)}<button type="button" aria-label="Remove ${esc(v)}">×</button></span>`;
    $('#plan').innerHTML = [...p.entities.map((e) => chip('entities', e, true)), ...p.keywords.map((k) => chip('keywords', k)), ...p.hashtags.map((h) => chip('hashtags', '#' + h)), ...(p.indic || []).map((k) => chip('indic', k)), ...p.regions.map((r) => `<span class="chip">About ${esc(r)}</span>`), p.fromDate ? `<span class="chip acc">${esc(winLabel(p))}</span>` : `<span class="chip">Last ${p.windowDays} day${p.windowDays > 1 ? 's' : ''}</span>`,
      `<span class="chip"><label class="sr" for="addterm">Add a term</label><input id="addterm" placeholder="+ add a term" style="border:0;background:none;font:inherit;width:110px;outline:none"></span>`].join('');
    $$('#plan .chip button').forEach((b) => b.addEventListener('click', () => { b.parentElement.remove(); $('#replan').hidden = false; }));
    $('#addterm').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.value.trim()) { e.preventDefault(); e.target.parentElement.insertAdjacentHTML('beforebegin', chip('keywords', e.target.value.trim())); e.target.value = ''; $('#replan').hidden = false; } });
    $('#replan').onclick = () => { const terms = $$('#plan .chip[data-v]').map((c) => c.dataset.v.replace(/^#/, '')); ask(terms.join(' '), { reuse: false }); };
  });
  on('retrieval', (r) => { $('#factmeta').textContent = `${r.core} core reports, ${r.side} related`; });
  on('facts', (f) => {
    show('#factbox');
    const box = $('#facts'); const order = [];
    for (const x of f.facts) {
      let el = factsByText.get(x.text);
      const meta = `${x.origins} independent origin${x.origins === 1 ? '' : 's'} · ${x.outlet}`;
      if (el) { const st = $('.st', el); if (st && st.textContent !== x.status) st.outerHTML = status(x.status); $('.meta', el).textContent = meta; }
      else { el = document.createElement('div'); el.className = 'fact rise'; el.innerHTML = html`${raw(status(x.status))}<p>${x.text}</p><div class="meta">${meta}</div>`; factsByText.set(x.text, el); }
      order.push(el);
    }
    box.replaceChildren(...order);
    for (const [k, v] of factsByText) if (!order.includes(v)) factsByText.delete(k);
    if (f.upgraded?.length) toast(`${f.upgraded.length} fact${f.upgraded.length > 1 ? 's' : ''} changed status as more reports arrived.`);
  });
  on('lens', (l) => {
    lensReady.add(l.lens); show('#lensbox'); drawLensPick();
    if (l.lens === 'topline' && l.preview?.length) $('#tlprev').innerHTML = html`<p style="font:500 24px/1.25 var(--display);margin:0">${l.preview[0]}</p>${raw(l.preview[1] ? `<p class="meta" style="margin-top:8px">${esc(l.preview[1])}</p>` : '')}`;
  });
  const drawLensPick = () => { $('#lenspick').innerHTML = LENSES.map((l) => `<button type="button" class="${lensReady.has(l.id) ? 'ready' : ''}" ${done ? `data-l="${l.id}"` : 'disabled'}>${esc(l.name)}<span class="dot" aria-hidden="true"></span><span class="sr">${lensReady.has(l.id) ? ' (ready)' : ''}</span></button>`).join(''); $$('#lenspick [data-l]').forEach((b) => b.onclick = () => location.hash = `#/story/${id}/${b.dataset.l}`); };
  let crawled = 0, failed = 0, allocPlan = null; const byCat = {};
  on('allocation', (a) => { show('#crawlbox'); allocPlan = a.plan; $('#alloc').innerHTML = allocHTML(allocPlan, a.done ? null : byCat); });
  on('crawl', (c) => {
    show('#crawlbox'); crawled++; if (!c.ok) failed++;
    const t = (byCat[c.category] ||= { ok: 0, cached: 0 }); if (c.ok) t[c.cached ? 'cached' : 'ok']++;
    if (allocPlan) $('#alloc').innerHTML = allocHTML(allocPlan, byCat);
    $('#crawl').insertAdjacentHTML('afterbegin', html`<div class="rise"><span class="o">${c.outlet}</span><span class="x ${c.ok ? '' : 'no'}">${c.ok ? (c.primary ? 'Primary document · ' : c.role === 'report' ? '' : c.role + ' · ') + c.title : (c.reason || 'not fetched') + ' · ' + c.title}</span></div>`);
    $('#crawlmeta').textContent = `${crawled} pages${failed ? `, ${failed} not fetched` : ''}`;
  });
  on('spread', (s) => { show('#spreadbox'); $('#tree').innerHTML = treeHTML(s, 14); });
  on('narratives', (n) => { show('#narrbox'); $('#narrs').innerHTML = narrHTML(n.slice ? n : Object.values(n), 5); });
  on('social:platform', (p) => { show('#socbox'); if (p.phase === 'reading') { $('#soc').innerHTML = html`<p class="now breathe" style="font:italic 400 17px/1.4 var(--read)">Reading the posts for tone, stance and comment type…</p>`; return; } if (p.phase === 'collecting') $('#soc').innerHTML = html`<p class="now breathe" style="font:italic 400 17px/1.4 var(--read)">Listening on ${p.platform}: target ${indian(p.target)} posts</p>`; });
  on('social', (s) => { show('#socbox'); $('#soc').innerHTML = pulseHTML(s); });
  on('coverage', (c) => { show('#covbox'); $('#cov').innerHTML = coverageHTML(c, true); });
  on('ready', (r) => {
    done = true; clearInterval(tick); $('#timer').textContent = (r.timings.ready / 1000).toFixed(1) + ' s';
    $('#now').textContent = 'The narrative is ready'; $('#now').classList.remove('breathe'); $('#prog').style.width = '100%';
    $$('#stages [data-s]').forEach((s) => { s.classList.add('done'); s.classList.remove('on'); });
    drawLensPick();
    const after = store.get('after', null); store.set('after', null);
    const target = after === 'weigh' ? 'facts' : after === 'trace' ? 'spread' : 'topline';
    $('#readybox').innerHTML = html`<div class="ready rise"><div class="label">Built in ${(r.timings.ready / 1000).toFixed(1)} seconds · first facts in ${secs(r.timings.facts)}</div>
      <h2 class="display" style="margin-top:10px">The narrative is ready</h2><p class="lede">${r.title}</p>
      <div class="btnrow"><a class="btn" href="#/story/${id}/${target === 'spread' ? 'spread' : target}">${target === 'spread' ? 'Trace the spread' : target === 'facts' ? 'Weigh the facts' : 'Read the story'} <span class="arr" aria-hidden="true">→</span></a>
      <a class="btn ghost" href="#/story/${id}/${target === 'spread' ? 'topline' : 'spread'}">${target === 'spread' ? 'Read the story' : 'Trace the spread'}</a></div></div>`;
    $('#readybox a.btn').focus({ preventScroll: true });
  });
  on('snapshot', (s) => { done = true; clearInterval(tick); if (s.status === 'ready') location.replace(`#/story/${id}/topline`); else $('#now').textContent = 'This story did not finish building. Ask again to rebuild it.'; });
  on('error', (e) => { if (e && e.message) { $('#now').textContent = 'Something went wrong: ' + e.message; $('#now').classList.remove('breathe'); } });
  on('end', () => es.close());
  es.onerror = () => { if (!done) $('#now').textContent = 'Reconnecting to the build…'; };
  teardown = () => { es.close(); clearInterval(tick); };
}

// ---------- Shared renderers
let LENSES = [];
function treeHTML(s, limit = 999) {
  if (!s?.nodes?.length) return '<p class="empty">No reports to trace yet.</p>';
  const byId = new Map(s.nodes.map((n) => [n.id, n]));
  const kids = new Map(); const parentOf = new Map();
  for (const e of s.edges) { if (!kids.has(e.from)) kids.set(e.from, []); kids.get(e.from).push(e); parentOf.set(e.to, e); }
  let count = 0;
  const node = (id, edge, depth) => {
    const n = byId.get(id); if (!n || count >= limit) return '';
    count++;
    const isRoot = id === s.root;
    const cls = ['node', isRoot ? 'origin' : '', n.kind === 'primary' ? 'primary' : '', n.kind === 'wire' ? 'wire' : ''].join(' ');
    const children = (kids.get(id) || []).sort((a, b) => (byId.get(a.to)?.published || 0) - (byId.get(b.to)?.published || 0));
    const why = isRoot ? (n.kind === 'primary' ? 'primary source · origin' : 'origin') : edge ? edge.why + (edge.inferred ? ' (inferred)' : '') : '';
    return `<li class="${edge?.inferred ? 'inferred' : ''}"><div class="${cls}"><span class="pt" aria-hidden="true"></span><div><span class="o">${esc(n.label)} <span class="why">· ${esc(why)}${n.published ? ' · ' + fWhen(n.published) : ''}</span></span>${n.title ? `<a class="t" href="${esc(n.url || '#')}" target="_blank" rel="noopener">${esc(n.title)}</a>` : n.kind === 'wire' ? '<span class="t muted">Wire service copy, credited in the reports below</span>' : ''}</div></div>${children.length ? `<ul>${children.map((c) => node(c.to, c, depth + 1)).join('')}</ul>` : ''}</li>`;
  };
  const shownTotal = s.nodes.length;
  return `<ul class="tree">${node(s.root, null, 0)}</ul>${shownTotal > limit ? `<p class="meta" style="margin-top:8px">Showing ${limit} of ${shownTotal} reports.</p>` : ''}
    <div class="legend"><span><span class="node origin" style="display:inline"><span class="pt" style="display:inline-block;margin:0"></span></span> origin</span><span><i></i> explicit link, wire credit or republication</span><span><i class="d"></i> inferred from similar wording</span><span>${pct(s.explicitShare || 0)} of links are explicit</span></div>`;
}
const NTYPE = { development: 'Development', angle: 'Angle', frame: 'Frame', counter: 'Counter-narrative', reaction: 'Reaction' };
const NCOL = { development: 'var(--c1)', angle: 'var(--c3)', frame: 'var(--c7)', counter: 'var(--c8)', reaction: 'var(--c4)' };
function narrHTML(list, limit = 99) {
  if (!list?.length) return '<p class="empty">Not enough related claims to group into narratives yet.</p>';
  const KIND = { core: 'Core', contested: 'Contested', reaction: 'Reaction', side: 'Side issue', angle: 'Angle' };
  return list.slice(0, limit).map((n) => `<div class="narr rise"><div class="k"><span class="label"><b>${n.type ? NTYPE[n.type] : KIND[n.kind] || n.kind}</b></span><span class="meta">${n.size} claims · ${n.confirmed} confirmed${n.disputed ? ` · ${n.disputed} disputed` : ''} · ${n.outlets.length} outlet${n.outlets.length > 1 ? 's' : ''}${n.social?.n ? ` · ${n.social.n} posts` : ''}</span></div>
    <span class="h3">${esc(n.label)}</span><p>${esc(n.thesis || n.leadText)}</p>${n.thesis && n.leadText ? `<p class="meta">Lead claim: “${esc(n.leadText.slice(0, 220))}”</p>` : ''}<div class="meta">${n.dominance != null ? 'Share of the story' : 'Closeness to the question'} <span class="close" role="img" aria-label="${pct(n.closeness)}"><i style="width:${pct(Math.min(1, n.dominance != null ? n.dominance * 2.5 : n.closeness))}"></i></span></div></div>`).join('');
}
// The narrative map: every narrative around the subject, how well evidenced and how widely shared.
function narrMapHTML(list, meta) {
  if (!list?.length) return '';
  const mapped = !!meta; const byId = new Map(list.map((n) => [n.id, n]));
  const maxShare = Math.max(0.01, ...list.map((n) => n.social?.share || 0));
  const chart = mapped && list.some((n) => n.social?.n) ? V.quadrant(list.map((n) => ({ label: n.label, x: 2 * (n.strength || 0) - 1, y: 2 * Math.min(1, (n.social?.share || 0) / maxShare) - 1, w: n.size, color: NCOL[n.type] || 'var(--c1)',
    tip: `${n.label} · ${NTYPE[n.type] || n.kind}\n${n.size} claims · ${n.outlets.length} outlets · evidence ${Math.round(100 * (n.strength || 0))}/100\n${n.social?.n || 0} public posts (${pct(n.social?.share || 0)} of the conversation)` })),
    { title: 'Narrative landscape · size is claims', xLabel: 'evidence strength', yLabel: 'public traction', quads: ['Evidenced and shared', 'Shared beyond its evidence', 'Thin on both', 'Evidenced, still quiet'] }) : '';
  const card = (n) => `<article class="ncard" style="--nc:${NCOL[n.type] || 'var(--c1)'}"><header><span class="ntype">${esc(NTYPE[n.type] || n.kind)}</span><span class="meta">#${n.rank || ''}${n.momentum ? ` · ${esc(n.momentum)}` : ''}</span></header>
    <h3 class="h3">${esc(n.label)}</h3><p>${esc(n.thesis || n.leadText)}</p>
    ${n.proponents?.length ? `<p class="meta"><b>Pushed by</b> ${n.proponents.map(esc).join(', ')}</p>` : ''}
    <div class="nstats"><span><b>${n.size}</b> claims</span><span><b>${n.outlets.length}</b> outlets</span><span><b>${n.confirmed}</b> confirmed</span>${n.disputed ? `<span><b>${n.disputed}</b> disputed</span>` : ''}<span><b>${indian(n.social?.n || 0)}</b> posts</span></div>
    ${n.strength != null ? `<div class="nbar"><span class="label">Evidence</span><span class="b"><i style="width:${Math.round(100 * n.strength)}%"></i></span><span class="meta">${Math.round(100 * n.strength)}/100</span></div>` : ''}
    ${n.social?.n >= 5 ? V.split([{ label: 'Support', value: n.social.supports, color: 'var(--pos)' }, { label: 'Dispute', value: n.social.disputes, color: 'var(--neg)' }, { label: 'Other', value: Math.max(0, 1 - n.social.supports - n.social.disputes), color: 'var(--mid)' }], { h: 10 }) : ''}
    ${n.opposes && byId.get(n.opposes) ? `<p class="meta nlink">Contradicts “${esc(byId.get(n.opposes).label)}”</p>` : ''}${n.opposedBy?.length ? `<p class="meta nlink">Challenged by ${n.opposedBy.map((x) => `“${esc(byId.get(x)?.label || '')}”`).join(', ')}</p>` : ''}
    ${n.outlets.length ? `<p class="meta">Carried by ${n.outlets.slice(0, 5).map(esc).join(', ')}${n.outlets.length > 5 ? ` and ${n.outlets.length - 5} more` : ''}</p>` : ''}</article>`;
  return `${chart}<ul class="vleg" style="margin:4px 0 14px">${Object.entries(NTYPE).map(([k, l]) => `<li><i style="background:${NCOL[k]}"></i><span>${l}</span></li>`).join('')}</ul>
    <div class="ncards">${list.map(card).join('')}</div>
    <p class="meta" style="margin-top:10px">${mapped ? `Found by reading claims from every outlet and the public posts, then checked in code: each narrative rests on at least two of the story's claims. Measured in code: claims, outlets, confirmed and disputed, momentum over 48 hours, public posts and their stance.` : 'Grouped by shared wording; the full narrative map is being built.'}</p>`;
}

function sparkSVG(series) {
  if (!series || series.length < 2) return '';
  const xs = series.map((p) => p[0]), ys = series.map((p) => p[1]); const x0 = Math.min(...xs), x1 = Math.max(...xs), y1 = Math.max(...ys, 1);
  const pts = series.map(([x, y]) => [((x - x0) / Math.max(1, x1 - x0)) * 300, 44 - (y / y1) * 40]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return `<svg class="spark" viewBox="0 0 300 48" preserveAspectRatio="none" role="img" aria-label="Posts per hour"><path class="area" d="${d} L300 48 L0 48 Z"/><path d="${d}"/></svg>`;
}
// What is stopping social collection, platform by platform, in one box with the fix for each.
function gapsHTML(cov) {
  const rows = (cov?.rows || []).filter((r) => r.state === 'not covered' && !/prohibits|not available|MTProto|No permitted/.test(r.reason || '') || /failed|429|quota/i.test(r.zero || ''));
  if (!rows.length) return '';
  return `<div class="gaps"><b>Why some platforms are missing</b><ul>${rows.map((r) => `<li><span class="cs notcovered">${esc(r.name)}</span> ${esc(r.zero && /failed|429|quota/i.test(r.zero) ? r.zero : r.reason)}</li>`).join('')}</ul><a class="btn link" href="#/settings">Open Settings →</a></div>`;
}
const collectBtn = (id, s) => id ? `<button class="btn soft sm" type="button" data-collect="${id}" ${s?.collecting ? 'disabled' : ''}>${s?.collecting ? 'Collecting more posts…' : 'Collect more posts now'}</button>` : '';
function bindCollect(root = document) {
  $$('[data-collect]', root).forEach((b) => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Collecting more posts…'; await api(`/api/stories/${b.dataset.collect}/social/refresh`, { method: 'POST' }).catch(() => {});
    const poll = setInterval(async () => { const st = await api(`/api/stories/${b.dataset.collect}/social/status`).catch(() => ({})); if (!st.collecting) { clearInterval(poll); toast('Social collection finished. Reloading the pulse.'); route(); } }, 4000);
  });
}
// ---------- Modelled pulse: the collected sample scaled to the universe of public posts
let pulseView = store.get('pulseView', 'model');
let pulseWeight = store.get('pulseWeight', 'equal');
const STANCE_L = { supports: 'Supports', disputes: 'Disputes', questions: 'Questions', discusses: 'Neutral' };
const SRC_L = { 'web page': 'Web pages', 'web post': 'Forum and blog posts', broadcaster: 'News channels', influencer: 'Influencers', creator: 'Creators', public: 'Public figures', audience: 'People', 'news account': 'News and media accounts', 'repeat poster': 'Repeat posters' };
function modelledPulse(s, M) {
  const D = pulseWeight === 'equal' && M.equal ? M.equal.dims : M.dims;
  const U = M.universe.est; const rows = (dim) => (D[dim]?.rows || []).map((r) => ({ key: r.key, n: Math.round(r.est * U), share: r.est, lo: r.lo, hi: r.hi }));
  const tone = Object.fromEntries((D.tone?.rows || []).map((r) => [r.key, r.est]));
  return { ...s, n: Math.round(U), platforms: M.platforms.map((p) => ({ key: p.key, n: Math.round(p.est), share: p.share })), positive: Math.round((tone.positive || 0) * U), neutral: Math.round((tone.neutral || 0) * U), negative: Math.round((tone.negative || 0) * U), toneBase: Math.round(U),
    mood: (tone.positive || 0) - (tone.negative || 0), stance: rows('stance'), emotion: rows('emotion'), types: rows('type'), languages: rows('language'), sourceMix: rows('source').map((r) => ({ ...r, label: SRC_L[r.key] || r.key })), series: M.series, modelled: true };
}
function modelBlock(M, raw) {
  const eq = pulseWeight === 'equal' && M.equal; const v = eq ? { ...M.validation, ...M.equal.validation } : M.validation; const D = eq ? M.equal.dims : M.dims; const max = Math.max(1, ...M.platforms.map((p) => p.hi));
  const cap = (k) => k[0].toUpperCase() + k.slice(1); const P1 = (x) => (100 * x).toFixed(1) + '%';
  const ivl = (label, r, isShare = true, max1 = 1) => `<div class="hbar mbar"><span>${esc(label)}</span><span class="b"><s style="left:${(100 * r.lo) / max1}%;width:${Math.max(0.6, (100 * (r.hi - r.lo)) / max1)}%"></s><i style="width:${(100 * r.est) / max1}%"></i></span><span class="v"><b>${isShare ? pct(r.est) : indian(Math.round(r.est))}</b> <span class="muted">${isShare ? `${pct(r.lo)}–${pct(r.hi)}` : Math.round(r.lo) === Math.round(r.hi) ? 'counted' : `${indian(Math.round(r.lo))}–${indian(Math.round(r.hi))}`}</span></span></div>`;
  return `<div class="modelbox">
    <div class="mhead"><div><span class="label">Modelled universe · public posts and comments on the covered platforms${eq ? ' · shares weight every platform equally' : ''}</span><span class="mbig num">${indian(Math.round(M.universe.est))}</span><span class="meta">95% interval ${indian(Math.round(M.universe.lo))}–${indian(Math.round(M.universe.hi))} · modelled from ${indian(raw.n)} collected (${pct(raw.n / Math.max(1, M.universe.est))} of the universe)</span></div>
      ${V.gauge(v.accuracy || 0, { label: v.met ? 'Back-test accuracy · target met' : 'Back-test accuracy · below 90%', sub: `leading outcome agrees ${pct(v.outcome || 0)} of the time`, color: v.met ? 'var(--c3)' : 'var(--c4)', target: 0.9 })}</div>
    ${v.met ? '' : `<div class="warn" style="margin:10px 0"><b>Indicative.</b> The back-test puts this model at ${P1(v.accuracy)}, under the 90% target. About ${indian(v.morePosts)} more posts from people would take it past 90%; the background top-up keeps collecting, or press “Collect more posts now”.</div>`}
    <div class="vgrid" style="margin-top:12px">
      <div class="vcard vspan"><div class="label vt">Universe by platform, 95% interval</div>${M.platforms.map((p) => `<div ${''}data-tip="${esc(`${cap(p.key)}: ${p.method}\n${p.basis}`)}">${ivl(cap(p.key) + (p.exact ? '' : ''), { est: p.est, lo: p.lo, hi: p.hi }, false, max)}</div>`).join('')}<p class="meta">Hover a platform for how it is modelled.</p></div>
      <div class="vcard vspan"><div class="label vt">Modelled shares, 95% interval</div>
        <div class="label" style="margin:6px 0 2px">Tone</div>${(D.tone?.rows || []).map((r) => ivl(cap(r.key), r)).join('')}
        <div class="label" style="margin:10px 0 2px">Stance</div>${(D.stance?.rows || []).map((r) => ivl(STANCE_L[r.key] || r.key, r)).join('')}
        <div class="label" style="margin:10px 0 2px">Emotion</div>${(D.emotion?.rows || []).slice(0, 5).map((r) => ivl(cap(r.key), r)).join('')}</div>
      ${M.byPlatform?.length > 1 ? `<div class="vcard vspan"><div class="label vt">Platform by platform · modelled tone and stance</div><div class="pcompare">${M.byPlatform.map((p) => { const T = Object.fromEntries((p.tone || []).map((r) => [r.key, r])); const S = Object.fromEntries((p.stance || []).map((r) => [r.key, r]));
          return `<div class="pc"><div class="pcn"><i style="background:${V.platColor(p.key)}"></i><b>${esc(cap(p.key))}</b><span class="meta">${indian(p.people)} from people</span></div>
          ${V.split([{ label: 'Negative', value: T.negative?.est || 0, color: 'var(--neg)' }, { label: 'Neutral', value: T.neutral?.est || 0, color: 'var(--mid)' }, { label: 'Positive', value: T.positive?.est || 0, color: 'var(--pos)' }], { h: 12 })}
          ${V.split(['supports', 'disputes', 'questions', 'discusses'].filter((k) => S[k]).map((k) => ({ label: STANCE_L[k], value: S[k].est, color: { supports: 'var(--pos)', disputes: 'var(--neg)', questions: 'var(--c4)', discusses: 'var(--mid)' }[k] })), { h: 12 })}</div>`; }).join('')}</div>
        <p class="meta">Each platform's own modelled split. Where platforms disagree, the overall figure depends on how they are weighted: switch between conversation size and equal weight below.</p></div>` : ''}
      <div class="vcard vspan">${V.funnel(M.platforms.map((p) => ({ label: cap(p.key), value: p.observed, note: `${p.comments ? `${indian(p.posts)} posts, ${indian(p.comments)} comments` : `${indian(p.observed)} posts`} · universe about ${indian(Math.round(p.est))}${p.anchors?.[0] ? ` · biggest thread ${indian(p.anchors[0].comments)} comments, ${indian(p.anchors[0].read)} read` : ''}`, c: ({ youtube: 0, facebook: 1, bluesky: 2, reddit: 3, instagram: 4, google: 5, mastodon: 6, quora: 7 })[p.key] ?? 5 })), { title: 'Collected sample by platform' })}</div>
    </div>
    <details class="mmethod"><summary>How the universe is modelled</summary>
      <p><b>Size.</b> Each platform is scaled from an anchor its API reports: YouTube's own comment count under every on-story video (unseen videos by capture–recapture between search and channel uploads, Chapman's estimator); Bluesky's search hit count times the share of hits about the story (Beta posterior); for newest-first sources that reach back only part of the window, the share of the story's activity inside the span the sample covers, from the publication times of every report and post (Beta posterior, Poisson noise on the count). A search that ran out is the whole visible universe.</p>
      <p><b>Shares.</b> Each post stands for its share of its platform's universe (post-stratification; inside YouTube, Horvitz–Thompson by the video it sits under), weights trimmed at five times the median. Shares are shrunk toward the pooled shares of ${indian(v.priorPosts)} posts from other stories with a Dirichlet prior of strength ${v.kappa}, chosen by split-half likelihood. Intervals come from ${v.boot} cluster-bootstrap replicates (clusters: the video a comment sits under, else the author), each with a fresh draw of the universe sizes.</p>
      <p><b>Accuracy.</b> ${v.reps} split-half back-tests: the model built from one half of the clusters is compared with the other half. Total-variation distance between two halves is about twice the full sample's error, so accuracy = 1 − TVD/2. By dimension: ${Object.entries(v.dims).map(([k, d]) => `${k} ${P1(d.accuracy)}`).join(', ')}. “Outcome” is how often both halves agree on the leading category, and on the direction of tone.</p>
      <p><b>Limits.</b> The universe is public posts on the covered platforms in the story window, not the population at large, and not private groups, deleted posts or platforms without access.</p></details>
    <div class="viewtog" role="group" aria-label="Weight platforms" style="margin-top:12px;margin-right:8px"><button type="button" data-pweight="size" aria-pressed="${pulseWeight !== 'equal'}">Weight by conversation size</button><button type="button" data-pweight="equal" aria-pressed="${pulseWeight === 'equal'}">Weight platforms equally</button></div>
    <div class="viewtog" role="group" aria-label="Show figures" style="margin-top:12px"><button type="button" data-pview="model" aria-pressed="${pulseView === 'model'}">Modelled figures</button><button type="button" data-pview="collected" aria-pressed="${pulseView === 'collected'}">Collected sample</button></div>
  </div>`;
}
function bindPulseView(root = document) {
  $$('[data-pview]', root).forEach((b) => b.onclick = () => { pulseView = b.dataset.pview; store.set('pulseView', pulseView); route(); });
  $$('[data-pweight]', root).forEach((b) => b.onclick = () => { pulseWeight = b.dataset.pweight; store.set('pulseWeight', pulseWeight); route(); });
}
function pulseHTML(s, cov = null, id = null) {
  const M = s?.model?.ok ? s.model : null;
  if (M && pulseView === 'model' && s?.n) { const raw = s; s = modelledPulse(s, M); s.__raw = raw; }
  if (!s || !s.n) {
    const q0 = s?.quality;
    return `${gapsHTML(cov)}<p class="empty">No on-topic public conversation has been collected yet on the platforms covered. That is not the same as there being none.</p>${q0?.collected ? `<p class="meta">${indian(q0.collected)} posts came back from the searches; ${indian(q0.offTopic)} were about something else and ${indian(q0.duplicates)} were copies, so none are shown.</p>` : ''}${s?.achieved ? `<p class="meta">Collected 0 of ${indian(s.achieved.target)} targeted posts.</p>` : ''}<div class="btnrow">${collectBtn(id, s)}</div>`;
  }
  const cap = (k) => (k ? k[0].toUpperCase() + k.slice(1) : '');
  const P = ['youtube', 'mastodon', 'bluesky', 'instagram', 'facebook', 'reddit', 'x', 'google', 'quora'];
  const bars = (arr, label = cap, k = 6) => (arr || []).filter((x) => x.key !== 'unknown').slice(0, k).map((x) => `<div class="hbar"><span>${esc(label(x.key))}</span><span class="b"><i style="width:${pct(x.share)}"></i></span><span class="v">${pct(x.share)}</span></div>`).join('') || '<p class="meta">Not enough posts.</p>';
  const toneWord = (t) => (t > 0.12 ? 'positive' : t < -0.12 ? 'negative' : 'mixed');
  const vel = s.prev6 ? (s.last6 - s.prev6) / s.prev6 : null;
  const sup = s.stance?.find((x) => x.key === 'supports')?.share || 0, dis = s.stance?.find((x) => x.key === 'disputes')?.share || 0;
  const maxH = Math.max(1, ...(s.series || []).map((h) => h.n));
  const plats = [...new Set((s.series || []).flatMap((h) => Object.keys(h.by || {})))];
  const lang = (k) => ({ en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu' }[k] || k);
  const Q = s.quality || {};
  const quote = (x) => `<div class="pq"><p>“${esc(x.text)}”</p><span class="meta">${esc(cap(x.platform))}${x.author ? ' · ' + esc(x.author) : ''}${x.engagement ? ` · ${indian(x.engagement)} engagement` : ''}</span></div>`;
  const SH = s.shift; const E = s.engagement || {}; const CO = s.coordination || {};
  const lbl = s.modelled ? ' · modelled' : M ? ' · collected sample' : '';
  const deep = `
    ${s.readout?.length ? `<div class="readout"><div class="label">What the conversation says</div><ul>${s.readout.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
    <div class="vgrid">
      ${s.toneSeries?.length >= 3 ? `<div class="vcard vspan">${V.columns(s.toneSeries, ['neg', 'neu', 'pos'], { colors: { pos: 'var(--pos)', neu: 'var(--mid)', neg: 'var(--neg)' }, names: { pos: 'Positive', neu: 'Neutral', neg: 'Negative' }, unit: 'posts', title: 'How the tone moved over the conversation', fmtT: (t) => fWhen(t) })}</div>` : ''}
      ${SH ? `<div class="vcard"><div class="label vt">How opinion shifted</div><div class="shift">${[['Earlier half', SH.earlier], ['Later half', SH.later]].map(([k, h]) => `<div><span class="label">${k}</span><span class="big num">${h.mood > 0 ? '+' : ''}${h.mood.toFixed(2)}</span><span class="meta">mood · ${pct(h.negative)} negative</span>${V.split([{ label: 'Support', value: h.supports, color: 'var(--pos)' }, { label: 'Dispute', value: h.disputes, color: 'var(--neg)' }, { label: 'Other', value: Math.max(0, 1 - h.supports - h.disputes), color: 'var(--mid)' }], { h: 10 })}</div>`).join('<span class="arrow" aria-hidden="true">→</span>')}</div><p class="meta">Split at ${fWhen(SH.split)}; each half has about ${indian(SH.earlier.n)} posts from people.</p></div>` : ''}
      ${s.sourceMix?.length ? `<div class="vcard">${V.donut(s.sourceMix.filter((x) => x.key !== 'unknown').map((x) => ({ label: x.label, value: x.n, color: { broadcaster: 'var(--c1)', influencer: 'var(--c5)', creator: 'var(--c4)', public: 'var(--c7)', audience: 'var(--c3)', 'web post': 'var(--c6)', 'web page': 'var(--mid)', 'news account': 'var(--c2)', 'repeat poster': 'var(--c8)' }[x.key] || 'var(--mid)' })), { title: 'Who is talking' + lbl, fmt: (v) => indian(v) + ' posts', size: 150, thick: 20 })}</div>` : ''}
      ${E.byPlatform?.length ? `<div class="vcard">${V.funnel(E.byPlatform.map((x) => ({ label: cap(x.key), value: x.engagement, note: `${indian(x.posts)} posts · ${indian(Math.round(x.perPost))} per post`, c: { youtube: 0, bluesky: 2, mastodon: 4, instagram: 6, facebook: 1, reddit: 3, google: 5, quora: 7 }[x.key] ?? 5 })), { title: `Engagement · ${indian(E.total)} in all` })}<div style="margin-top:14px">${V.gauge(E.concentration, { label: 'Held by the top 10% of posts', sub: E.concentration >= 0.6 ? 'a few posts drive it' : 'spread across many posts', color: 'var(--c7)' })}</div></div>` : ''}
      ${s.blame?.length ? `<div class="vcard">${V.funnel(s.blame.map((b, i) => ({ label: b.name, value: b.n, c: 1 })), { title: 'Who gets the blame' })}</div>` : ''}
      <div class="vcard"><div class="label vt">Copying and coordination</div>${V.gauge(CO.copyShare || 0, { label: 'Near-identical copies', sub: (CO.copyShare || 0) >= 0.08 ? 'worth checking for coordinated messaging' : 'low: posts are mostly original', color: (CO.copyShare || 0) >= 0.08 ? 'var(--neg)' : 'var(--c3)' })}<p class="meta">${indian(CO.repeatPosters || 0)} posts from accounts posting again and again; ${indian(CO.newsAccounts || 0)} from news and media accounts. Both are kept out of tone and stance.</p>${(CO.copies || []).map((c) => `<div class="pq"><p>“${esc(c.text)}”</p><span class="meta">${c.copies} near-identical copies · ${esc(cap(c.platform || ''))}</span></div>`).join('')}</div>
    </div>
    ${(s.demands?.length || s.experiences?.length || s.misinfo?.samples?.length) ? `<div class="pgrid" style="margin-top:4px">
      ${s.demands?.length ? `<div><div class="label">What people are asking for</div>${s.demands.map(quote).join('')}</div>` : ''}
      ${s.experiences?.length ? `<div><div class="label">Personal experiences</div>${s.experiences.map(quote).join('')}</div>` : ''}
      ${s.misinfo?.samples?.length ? `<div><div class="label">Posts calling it false or misleading (${s.misinfo.n})</div>${s.misinfo.samples.map(quote).join('')}</div>` : ''}</div>` : ''}`;
  const mb = M ? modelBlock(M, s.__raw || s) : '';
  return `${gapsHTML(cov)}${mb}<div class="pulsehead"><p class="meta" style="margin:0">${s.modelled ? '<b>Showing modelled figures.</b> ' : M ? '<b>Showing the collected sample.</b> ' : ''}On the platforms covered, not the public at large.${s.achieved ? ` Collected <b>${indian(s.achieved.collected)}</b> of ${indian(s.achieved.target)} targeted posts; stated social weightage ${pct(s.statedWeight || 0)}${s.tier ? ` (${esc(s.tier.label)})` : ''}.` : ''}</p>${collectBtn(id, s)}</div>
    ${deep}
    <div class="kpis">
      <div><span class="label">Posts${s.modelled ? ' · modelled' : ''}</span><span class="big num">${indian(s.n)}</span><span class="meta">${s.modelled ? `from ${indian(s.__raw.n)} collected` : `${indian(s.people)} from people`} · ${s.platforms.length} platform${s.platforms.length === 1 ? '' : 's'}</span></div>
      <div><span class="label">Last 6 hours</span><span class="big num">${indian(s.last6)}</span><span class="meta">${vel == null ? `${indian(s.last24)} in 24 h` : `${vel >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(100 * vel))}% on the 6 h before`}</span></div>
      <div><span class="label">Tone</span><span class="big">${toneWord(s.mood)}</span><span class="tone3"><i class="pos" style="width:${pct(s.toneBase ? s.positive / s.toneBase : 0)}"></i><i class="neu" style="width:${pct(s.toneBase ? s.neutral / s.toneBase : 0)}"></i><i class="neg" style="width:${pct(s.toneBase ? s.negative / s.toneBase : 0)}"></i></span><span class="meta">${s.positive} positive · ${s.neutral} neutral · ${s.negative} negative</span></div>
      <div><span class="label">Stance on the story</span><span class="big">${sup > dis + 0.05 ? 'backing' : dis > sup + 0.05 ? 'pushing back' : 'divided'}</span><span class="meta">${pct(sup)} support · ${pct(dis)} dispute · ${pct(s.stance?.find((x) => x.key === 'questions')?.share || 0)} ask questions</span></div>
    </div>
    <div class="vgrid" style="margin-top:18px">
      <div class="vcard vspan">${V.columns(s.series || [], plats, { colors: Object.fromEntries(plats.map((p) => [p, V.platColor(p)])), names: Object.fromEntries(plats.map((p) => [p, cap(p)])), title: `Posts per hour, last 48 hours${lbl}${!s.modelled && s.peak ? ` · peak ${s.peak.n} at ${fWhen(s.peak.t)}` : ''}` })}</div>
      <div class="vcard">${V.donut((s.platforms || []).filter((x) => x.key !== 'unknown').map((x) => ({ label: cap(x.key), value: x.n ?? x.share, color: V.platColor(x.key) })), { title: 'Where the conversation is' + lbl, center: indian(s.n), sub: s.modelled ? 'modelled' : 'posts' })}</div>
      <div class="vcard">${V.split([{ label: 'Positive', value: s.positive, color: 'var(--pos)' }, { label: 'Neutral', value: s.neutral, color: 'var(--mid)' }, { label: 'Negative', value: s.negative, color: 'var(--neg)' }], { title: 'Tone of posts from people' + lbl, h: 18 })}
        <div style="margin-top:18px">${V.split((s.stance || []).filter((x) => x.key !== 'unknown').map((x) => ({ label: { supports: 'Supports', disputes: 'Disputes', questions: 'Questions', discusses: 'Neutral' }[x.key] || cap(x.key), value: x.share, color: { supports: 'var(--pos)', disputes: 'var(--neg)', questions: 'var(--c4)', discusses: 'var(--mid)' }[x.key] })), { title: 'Stance on the story' + lbl, h: 18 })}</div></div>
      ${s.emotion?.length ? `<div class="vcard">${V.donut(s.emotion.filter((x) => x.key !== 'unknown').slice(0, 6).map((x) => ({ label: cap(x.key), value: x.share, color: EMOC[x.key] || 'var(--mid)' })), { title: 'Emotion', size: 150, thick: 20 })}</div>` : ''}
      ${s.types?.length ? `<div class="vcard">${V.donut(s.types.filter((x) => x.key !== 'unknown').slice(0, 6).map((x, i) => ({ label: cap(x.key), value: x.share, color: V.C(i) })), { title: 'What kind of comments', size: 150, thick: 20 })}</div>` : ''}
    </div>
    <div class="pgrid">
      <div><div class="label">Languages</div>${bars(s.languages, lang)}</div>
      <div><div class="label">Who the posts are about</div>${s.about?.length ? s.about.slice(0, 6).map((a) => `<div class="hbar"><span>${esc(a.name)}</span><span class="b"><i style="width:${(100 * a.n) / s.about[0].n}%"></i></span><span class="v ${a.tone > 0.12 ? 'pos' : a.tone < -0.12 ? 'neg' : ''}">${a.n} · ${toneWord(a.tone)}</span></div>`).join('') : '<p class="meta">No one named often enough.</p>'}</div>
    </div>
    ${s.threads?.length ? `<div class="label" style="margin:20px 0 6px">Conversation threads</div>${s.threads.map((t) => `<div class="pthread"><div><b>${esc(t.label)}</b> <span class="meta">· ${pct(t.share)} of posts · ${toneWord(t.tone)}${t.stance ? ' · mostly ' + esc({ supports: 'supporting', disputes: 'disputing', questions: 'questioning', discusses: 'neutral' }[t.stance] || t.stance) : ''}</span></div><p>“${esc(t.sample)}”</p></div>`).join('')}` : ''}
    ${(s.samples?.negative?.length || s.samples?.positive?.length || s.samples?.questions?.length) ? `<div class="pgrid" style="margin-top:14px">
      <div><div class="label">Most-engaged critical posts</div>${(s.samples.negative || []).map(quote).join('') || '<p class="meta">None.</p>'}</div>
      <div><div class="label">Most-engaged supportive posts</div>${(s.samples.positive || []).map(quote).join('') || '<p class="meta">None.</p>'}</div>
      <div><div class="label">Questions people are asking</div>${(s.samples.questions || []).map(quote).join('') || '<p class="meta">None.</p>'}</div></div>` : ''}
    ${s.hashtags?.length ? `<p class="meta" style="margin-top:14px"><b>Hashtags:</b> ${s.hashtags.map((h) => `${esc(h.tag)} (${h.n})`).join(' · ')}</p>` : ''}
    ${s.voices?.length ? `<p class="meta"><b>Most-engaged public accounts:</b> ${s.voices.slice(0, 6).map((v) => `${esc(v.author)} <span class="muted">(${esc(cap(v.platform))}, ${toneWord(v.tone)})</span>`).join(' · ')}</p>` : ''}
    ${s.channels?.videos ? `<p class="meta"><b>YouTube:</b> ${indian(s.channels.videos)} videos, ${indian(s.channels.views)} views · ${s.channels.byType.filter((x) => x.videos).map((x) => `${x.key}s ${x.videos}`).join(', ')}</p>` : ''}
    <div class="vcard" style="margin-top:16px">${V.funnel([{ label: 'Posts found by the searches', value: Q.collected || s.n, c: 0 }, { label: 'About this story', value: (Q.collected || s.n) - (Q.offTopic || 0), c: 2 }, { label: 'After merging copies', value: s.n, c: 6, note: `${indian(Q.duplicates || 0)} copies merged` }, { label: 'From people (scored for tone)', value: Math.max(0, s.n - (Q.automated || 0)), c: 4, note: `${indian(Q.automated || 0)} from news or repeat accounts kept out of tone and stance` }], { title: 'From what was found to what is shown' })}</div>
    <div class="quality"><span><b>${indian(Q.collected || 0)}</b> found</span><span>− <b>${indian(Q.offTopic || 0)}</b> off-topic</span><span>− <b>${indian(Q.duplicates || 0)}</b> copies merged</span><span>= <b>${indian(s.n)}</b> shown</span><span><b>${indian(Q.automated || 0)}</b> from news or repeat accounts, kept out of tone and stance</span><span><b>${indian(Q.scored || 0)}</b> read in depth${Q.model ? '' : ' (AI reading is off: English word list only)'}</span></div>`;
}
const EMOC = { anger: 'var(--c8)', joy: 'var(--c4)', hope: 'var(--c3)', humour: 'var(--c5)', sadness: 'var(--c1)', fear: 'var(--c7)', disgust: 'var(--c2)', surprise: 'var(--c6)', neutral: 'var(--mid)' };
const CSC = (s) => ({ covered: 'covered', partial: 'partial', consented: 'consented', pending: 'pending', off: 'off', 'not covered': 'notcovered' }[s] || 'pending');
function coverageHTML(c, open = false) {
  if (!c) return '';
  return `${c.warning ? `<div class="warn"><b>Material gap.</b> ${esc(c.warning)}</div>` : ''}<details class="cov" ${open ? '' : ''}><summary>${esc(c.summary)}</summary><div class="tbl">${c.rows.map((r) => `<div class="covrow"><div class="top"><span class="name">${esc(r.name)}</span><span class="cs ${CSC(r.state)}">${esc(r.state)}</span></div>
    <span class="muted">${esc(r.route)}</span>
    ${r.target != null ? `<span>Collected for this story: <b>${indian(r.collected)} of ${indian(r.target)} target</b>${r.share ? ` · ${pct(r.share)} of the social evidence` : ''}${r.fresh ? ` · last collected ${fWhen(r.fresh)}` : ''}${r.geoShare != null && r.collected ? ` · ${pct(r.geoShare)} placed geographically` : ''}</span>` : ''}
    ${r.zero ? `<span>${esc(r.zero === 'No conversation found' ? 'Covered, but no conversation found' : r.zero)}</span>` : r.reason ? `<span>${esc(r.reason)}</span>` : ''}
    <span class="muted">Excludes: ${esc(r.excludes)}</span></div>`).join('')}</div></details>`;
}

// ---------- Story by lens
async function story(id, lens = 'topline') {
  if (!lens) lens = 'topline';
  const s = await api('/api/stories/' + id);
  LENSES = s.lenses;
  if (s.building) { location.replace('#/live/' + id); return; }
  if (s.status !== 'ready') { main.innerHTML = html`<div class="col"><p class="empty">This story did not finish building.</p><button class="btn" id="rb">Build it again</button></div>`; $('#rb').onclick = () => ask(s.question, { reuse: false }); return; }
  const srcIndex = new Map(s.sources.map((x, i) => [x.id, i + 1]));
  main.innerHTML = html`<div class="col">
    <div class="mast" style="padding-top:28px"><div class="date"><span class="label">${s.counters.documents} documents · ${s.counters.sources} sources · ${s.counters.claims} claims</span><span class="label">Built ${fWhen(s.refreshed)}</span></div></div>
    <p class="question" style="font-size:20px;margin-top:20px;color:var(--ink-2)">${s.question}</p>
    ${raw(s.plan?.fromDate ? `<p class="winbadge"><span class="label">Window</span> ${esc(winLabel(s.plan))} <span class="meta">· every report, post and figure on this page is from these dates</span></p>` : '')}
    <h1 class="display" style="margin-top:8px">${s.title || s.question}</h1>
    <div class="actions" role="group" aria-label="Story actions">
      <a class="btn" href="#/story/${id}/insights">Insights brief <span class="arr" aria-hidden="true">→</span></a>
      <a class="btn ghost" href="#/story/${id}/spread">Trace the spread</a>
      <button class="btn ghost" id="track" type="button">Track this narrative</button>
      <button class="btn ghost" id="refresh" type="button">Rebuild with latest reports</button>
      <button class="btn link danger" id="delstory" type="button">Delete story</button>
      <span class="split" role="group" aria-label="Export"><a class="btn soft sm" href="/api/stories/${id}/export.docx">Export .docx</a><a class="btn soft sm" href="/api/stories/${id}/export.md">.md</a></span>
    </div>
    ${raw(s.thin ? `<div class="warn"><b>Thin coverage in this window.</b> Only ${s.thin.docs} report${s.thin.docs === 1 ? '' : 's'} about this subject ${s.plan?.fromDate ? `were published between ${esc(winLabel(s.plan))}` : 'were found'}, after searching the index, the wider web, Google and following links. <button class="btn link" type="button" id="widen">Rebuild over the last 90 days →</button></div>` : '')}
    ${raw(s.sensitive?.length ? `<div class="warn">This story touches a sensitive category (${esc(s.sensitive.join(', '))}). It is queued for the human desk; pincode views are held at district level until an editor approves.</div>` : '')}
    ${raw(s.plan?.facets?.length ? `<div class="facets"><span class="label">Angles searched</span>${s.plan.facets.map((f) => `<span class="chip">${esc(f.name)}</span>`).join('')}</div>` : '')}
    ${raw(glanceHTML(s))}
    ${raw(costHTML(s.cost))}
    ${raw(s.narratives?.length ? `<details class="glance nmap" open><summary class="label">Narratives around this subject · ${s.narratives.length}</summary><div style="margin-top:12px">${narrMapHTML(s.narratives, s.narrativeMap)}</div></details>` : '')}
    <div class="tabs" role="tablist" aria-label="Lenses"><div class="track">${raw(s.lenses.map((l) => `<button role="tab" type="button" id="tab-${l.id}" aria-selected="${l.id === lens}" aria-controls="lensbody" class="${l.ready ? 'ready' : ''}" data-l="${l.id}">${esc(l.name)}<span class="dot" aria-hidden="true"></span></button>`).join(''))}</div></div>
    <div class="lensbody" id="lensbody" role="tabpanel" aria-labelledby="tab-${lens}"></div>
    <div id="unknown"></div>
    ${raw(section(0, 'Sources', `<ol class="srcs" id="srcs">${s.sources.map((x, i) => `<li id="src-${i + 1}"><div><span class="o">${esc(x.outlet)}</span>${x.primary ? ' · <b>primary document</b>' : ''}${x.wire_credit ? ` · ${esc(x.wire_credit.toUpperCase())} copy` : ''} · ${fWhen(x.published)}<br><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a></div></li>`).join('')}</ol>`))}
    <div class="verify" id="verify"></div></div>`;
  const sel = $(`#tab-${lens}`); sel?.scrollIntoView({ inline: 'center', block: 'nearest' });
  $$('.tabs [data-l]').forEach((b) => b.addEventListener('click', () => { history.replaceState(null, '', `#/story/${id}/${b.dataset.l}`); $$('.tabs [data-l]').forEach((x) => x.setAttribute('aria-selected', x === b)); drawLens(b.dataset.l); }));
  $('.tabs .track').addEventListener('keydown', (e) => { if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return; const tabs = $$('.tabs [data-l]'); const i = tabs.indexOf(document.activeElement); const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]; n.focus(); n.click(); });
  $('#track').onclick = async () => { try { const r = await api('/api/track', { method: 'POST', body: { storyId: id } }); toast(r.already ? 'Already on the narrative desk.' : 'Added to the narrative desk. It refreshes every 30 minutes.'); } catch (e) { toast(e.message); } };
  $('#widen')?.addEventListener('click', () => ask(s.question, { reuse: false, from: istDay(Date.now() - 89 * 86400e3), to: istDay() }));
  $('#delstory').onclick = async () => {
    if (!(await confirmDelete([s.title || s.question]))) return;
    try { await api('/api/stories/' + id, { method: 'DELETE' }); toast('Story deleted.'); location.hash = '#/stories'; } catch (e) { toast(e.message); }
  };
  $('#refresh').onclick = async () => { try { const r = await api(`/api/stories/${id}/refresh`, { method: 'POST' }); location.hash = '#/live/' + r.id; } catch (e) { toast(e.message); } };

  const refs = (docs) => { const ns = [...new Set((docs || []).map((d) => srcIndex.get(d)).filter(Boolean))].sort((a, b) => a - b); return ns.length ? `<sup class="ref">${ns.map((n) => `<a href="#src-${n}" data-src="${n}" aria-label="Source ${n}">${n}</a>`).join(',')}</sup>` : ''; };
  const bindRefs = (root) => $$('[data-src]', root).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const li = $('#src-' + a.dataset.src); li.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); li.style.background = 'var(--accent-soft)'; setTimeout(() => (li.style.background = ''), 1800); }));

  async function drawLens(l) {
    const meta = s.lenses.find((x) => x.id === l);
    const body = $('#lensbody'); body.setAttribute('aria-labelledby', 'tab-' + l);
    body.innerHTML = `<p class="blurb">${esc(meta.blurb)}</p><div class="skel skline"></div><div class="skel skline" style="width:92%"></div><div class="skel skline" style="width:70%"></div>`;
    let r; try { r = await api(`/api/stories/${id}/lens/${l}`); } catch (e) { body.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
    if ((location.hash.split('/')[3] || 'topline') !== l) return;
    $(`#tab-${l}`)?.classList.add('ready');
    let out = `<p class="blurb">${esc(meta.blurb)}</p>`;
    if (l === 'topline') {
      const [lead, ...brief] = r.sentences.filter((x) => !x.label);
      if (lead) out += `<div class="para lead-sentence rise">${status(lead.status)}<p>${esc(lead.text)}${refs(lead.docs)}</p></div>`;
      if (brief.length) out += `<div class="label" style="margin-top:6px">The brief</div><div class="para rise"><p>${brief.map((x) => esc(x.text) + refs(x.docs)).join(' ')}</p></div>`;
      out += r.sentences.filter((x) => x.label).map((x) => `<div class="para labelled"><p>${esc(x.text)}</p></div>`).join('');
    } else {
      if (l === 'social') out += pulseHTML(s.social, s.coverage, id) + `<div style="margin:18px 0 22px">${coverageHTML(s.coverage)}</div>`;
      out += (l === 'social' && !s.social?.n ? [] : r.sentences).map((x, i) => {
        if (x.label) return `<div class="para ${x.text.length < 44 ? 'sub' : 'labelled'} rise" ${x.text.length < 44 ? `id="sec-${i}"` : ''}><p>${esc(x.text)}</p></div>`;
        return `<div class="para rise" style="animation-delay:${Math.min(i, 10) * 30}ms">${l === 'social' || l === 'framing' || l === 'timeline' ? '' : status(x.status)}<p>${esc(x.text)}${refs(x.docs)}</p>${x.meta ? `<div class="meta">${esc(x.meta)}</div>` : ''}</div>`;
      }).join('');
      if (l === 'social') out += `<p class="meta">The margin of error describes the sample of conversation collected (${s.social?.tier ? esc(s.social.tier.moe) : ''} at the full tier target), not public opinion.</p>`;
    }
    const lensViz = lensVizHTML(l, r.sentences, srcIndex, s.sources);
    if (lensViz) out = out.replace('</p>', '</p>' + lensViz);
    body.innerHTML = out; bindRefs(body); bindCollect(body); bindPulseView(body);
    body.classList.toggle('tl', l === 'timeline');
    $$('[data-jump]', body).forEach((b) => b.onclick = () => { const el = $('#' + b.dataset.jump); el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); el?.classList.add('jumped'); setTimeout(() => el?.classList.remove('jumped'), 1800); });
    const st = r.stats || {};
    const C = s.cost; const costLine = C && (C.total || C.saved) ? `<p><b>Cost of this story so far: $${C.total.toFixed(3)}</b>${C.saved ? ` · $${C.saved.toFixed(3)} saved by re-using results already collected` : ''}. ${C.rows.filter((r) => r.cost >= 0.0005 || r.saved >= 0.0005).slice(0, 6).map((r) => `${esc(r.stage)} (${esc(r.kind)}) $${r.cost.toFixed(3)}${r.saved ? `, saved $${r.saved.toFixed(3)}` : ''}`).join(' · ')}</p>` : '';
    const lensCost = r.cost?.calls ? `<p><b>This lens cost ${money(r.cost.cost)}</b> (${r.cost.calls} AI call${r.cost.calls === 1 ? '' : 's'}, ${indian(r.cost.units)} tokens)${r.cost.saved ? `, ${money(r.cost.saved)} saved` : ''}.</p>` : '<p><b>This lens cost nothing to read now:</b> it was already written, or written without AI.</p>';
    $('#verify').innerHTML = lensCost + costLine + `<p><b>Verification.</b> ${st.passed ?? 0} of ${st.total ?? 0} sentences in this lens passed every check${st.dropped ? `; ${st.dropped} dropped (${Object.entries(st.reasons || {}).map(([k, v]) => `${v} ${k}`).join(', ')})` : ''}${st.replacedModelDraft ? '; the AI draft failed too many checks and was replaced by the extractive lens' : ''}. Every sentence carries the claim cards behind it; numbers, names and quotes are checked against them in code.</p>
      <p>${s.coverage ? esc(s.coverage.summary) + '. ' : ''}${(s.notes || []).map(esc).join(' ')}</p>
      <p>Built in ${secs(s.timings.ready || s.timings.social || 0)}: first facts in ${secs(s.timings.facts)}, ${s.crawl?.sites || 0} sites crawled at their permitted pace${s.crawl?.refused ? `, ${s.crawl.refused} refused by robots.txt and routed to licensing` : ''}.</p>`;
    if (l !== 'unknowns') {
      api(`/api/stories/${id}/lens/unknowns`).then((u) => {
        const items = u.sentences.filter((x) => !x.label).slice(0, 3);
        $('#unknown').innerHTML = items.length ? `<aside class="unknown rise" aria-label="Still unknown"><h3 class="h3">Still unknown</h3><ul>${items.map((x) => `<li>${status(x.status)} ${esc(x.text)}${refs(x.docs)}<div class="meta">${esc(x.meta || '')}</div></li>`).join('')}</ul><a class="btn link" href="#/story/${id}/unknowns">All unknowns →</a></aside>` : '';
        bindRefs($('#unknown'));
      }).catch(() => {});
    } else $('#unknown').innerHTML = '';
  }
  drawLens(lens);
}

// ---------- What a run cost: every model call, Apify run and YouTube unit for this story, by stage.
const money = (x) => (x >= 1 ? '$' + x.toFixed(2) : x >= 0.01 ? '$' + x.toFixed(3) : '$' + x.toFixed(4));
function costHTML(C) {
  if (!C || !C.rows?.length) return '';
  const byKind = {}; for (const r of C.rows) byKind[r.kind] = (byKind[r.kind] || 0) + r.cost;
  const byStage = {}; for (const r of C.rows) byStage[r.stage] = (byStage[r.stage] || 0) + r.cost;
  const units = (k) => C.rows.filter((r) => r.kind === k).reduce((a, r) => a + r.units, 0);
  const KL = { apify: 'Social and search collection', model: 'AI processing', youtube: 'Video platform (free quota)' };
  return `<details class="glance costbox"><summary class="label">What this run cost · ${money(C.total)}${C.budget != null ? ` of a ${money(C.budget)} budget` : ''}${C.depth ? ` · ${esc(C.depth)} depth` : ''}${C.saved ? ` · ${money(C.saved)} saved by re-use` : ''}</summary>
    <div class="vgrid" style="margin-top:12px">
      <div class="vcard"><div class="bignums" style="margin:0"><div class="bignum"><span class="v">${money(C.total)}</span><span class="k">this story so far: the build and every later top-up</span></div><div class="bignum"><span class="v">${money(C.saved)}</span><span class="k">saved by re-using results already collected</span></div></div>
        <div class="kv" style="margin-top:12px">${Object.entries(byKind).map(([k, v]) => `<span>${esc(KL[k] || k)}</span><span>${money(v)}${k === 'apify' ? ` · ${indian(units('apify'))} items` : k === 'model' ? ` · ${indian(units('model'))} tokens` : ` · ${indian(units('youtube'))} units`}</span>`).join('')}</div></div>
      <div class="vcard"><div class="label vt">By stage</div>${(() => { const st = Object.entries(byStage).sort((a, b) => b[1] - a[1]); const mx = Math.max(1e-9, ...st.map(([, v]) => v));
        return st.map(([k, v]) => `<div class="hbar"><span>${esc(k)}</span><span class="b"><i style="width:${Math.max(1, (100 * v) / mx)}%"></i></span><span class="v">${money(v)}</span></div>`).join(''); })()}<p class="meta">Each lens and the insights brief show their own cost where they are read.</p></div>
    </div></details>`;
}

// ---------- Story at a glance: the evidence pipeline, how coverage built up, who carried it
function glanceHTML(s) {
  const c = s.counters || {}; const ready = s.lenses.filter((l) => l.ready).length;
  const kinds = {}; for (const n of s.narratives || []) kinds[n.kind] = (kinds[n.kind] || 0) + n.size;
  const KN = { core: 'Core story', contested: 'Contested', reaction: 'Reaction', side: 'Side issues' };
  const outlets = s.sources.map((x) => ({ t: x.published, row: x.outlet, color: x.primary ? 'var(--c3)' : x.wire_credit ? 'var(--c7)' : 'var(--c1)', tip: `${x.outlet}\n${x.title}\n${fWhen(x.published)}` }));
  return `<details class="glance" open><summary class="label">The story at a glance</summary><div class="vgrid" style="margin-top:12px">
    <div class="vcard vspan">${V.flow([
      { label: 'Sources', value: c.sources || 0, sub: 'outlets and accounts', c: 0, tip: 'Distinct outlets and accounts in the evidence' },
      { label: 'Documents', value: c.documents || 0, sub: `${indian(c.sites || 0)} sites crawled live`, c: 1, tip: 'Reports, primary documents and pages read' },
      { label: 'Claims', value: c.claims || 0, sub: 'each graded against the story', c: 2, tip: 'Every claim is graded central, supporting, background or off-topic before a lens uses it' },
      { label: 'Social posts', value: c.social || 0, sub: s.social?.n ? `${indian(s.social.n)} on-topic shown` : 'on the platforms covered', c: 4 },
      { label: 'Lenses', value: `${ready} of ${s.lenses.length}`, sub: 'written and verified', c: 5 },
    ], { title: 'From sources to a verified narrative' })}</div>
    <div class="vcard">${V.area(s.sources.map((x) => [x.published, 1]), { title: 'How the coverage built up', unit: 'reports' }) || '<p class="meta">Too few dated reports to chart.</p>'}</div>
    <div class="vcard">${Object.keys(kinds).length ? V.donut(Object.entries(kinds).map(([k, v], i) => ({ label: KN[k] || k, value: v, color: { core: 'var(--c1)', contested: 'var(--c8)', reaction: 'var(--c4)', side: 'var(--mid)' }[k] || V.C(i) })), { title: 'What the claims are about', center: indian((s.narratives || []).length), sub: 'narratives', fmt: (v) => indian(v) + ' claims' }) : '<p class="meta">No narratives grouped yet.</p>'}</div>
    <div class="vcard vspan">${V.dotline(outlets, { title: 'Who carried it, and when · one dot per report' })}<ul class="vleg"><li><i style="background:var(--c1)"></i><span>Report</span></li><li><i style="background:var(--c3)"></i><span>Primary document</span></li><li><i style="background:var(--c7)"></i><span>Wire copy</span></li></ul></div>
  </div></details>`;
}
// What each lens rests on: the status of its sentences and the outlets it cites.
function lensVizHTML(l, sentences, srcIndex, sources) {
  if (l === 'social') return '';
  const body = sentences.filter((x) => !x.label);
  const subs = sentences.map((x, i) => ({ x, i })).filter(({ x }) => x.label && x.text.length < 44);
  const st = {}; for (const x of body) if (x.status) st[x.status] = (st[x.status] || 0) + 1;
  const byOut = {}; for (const x of body) for (const d of new Set(x.docs || [])) { const src = sources[(srcIndex.get(d) || 0) - 1]; if (src) byOut[src.outlet] = (byOut[src.outlet] || 0) + 1; }
  const outs = Object.entries(byOut).sort((a, b) => b[1] - a[1]); const top = outs.slice(0, 5); const rest = outs.slice(5).reduce((a, [, n]) => a + n, 0);
  if (!body.length) return '';
  const statusOrder = ['confirmed', 'reported', 'single source', 'disputed', 'conversation'];
  const left = Object.keys(st).length ? V.split(statusOrder.filter((k) => st[k]).map((k) => ({ label: k[0].toUpperCase() + k.slice(1), value: st[k], color: V.STATUS[k] })), { title: `${body.length} sentences in this lens, by verification`, h: 16 }) : `<div class="label vt">${body.length} sentences</div><p class="meta">This lens describes framing and order rather than verified facts.</p>`;
  const right = top.length ? V.donut([...top.map(([k, v], i) => ({ label: k, value: v, color: V.C(i) })), ...(rest ? [{ label: `${outs.length - 5} other outlets`, value: rest, color: 'var(--mid)' }] : [])], { title: 'Outlets this lens cites', center: indian(outs.length), sub: 'outlets', size: 132, thick: 18, fmt: (v) => indian(v) }) : '';
  const nav = subs.length > 1 ? `<div style="grid-column:1/-1">${V.flow(subs.map(({ x, i }) => ({ label: x.text, jump: 'sec-' + i })), { cls: 'wrap', title: 'Jump to a part of this lens' })}</div>` : '';
  return `<div class="lensviz rise">${left}${right}${nav}</div>`;
}

// ---------- Modelled geography: scaled-up estimates, 95% intervals, back-test result
const p1 = (x) => (100 * x).toFixed(1) + '%';
function modelHTML(g, axis) {
  const unit = axis === 'about' ? 'reports' : 'posts';
  if (g.error) return `<p class="empty">${esc(g.error)}</p>`;
  const v = g.validation || {};
  const max = Math.max(1, ...g.cells.map((c) => c.hi), g.pooled?.hi || 0, g.rest?.hi || 0);
  const row = (name, parent, c, cls = '') => `<div class="hbar mbar ${cls}"><span>${esc(name)}${parent ? `<span class="muted">, ${esc(parent)}</span>` : ''}</span><span class="b"><s style="left:${(100 * c.lo) / max}%;width:${Math.max(0.6, (100 * (c.hi - c.lo)) / max)}%"></s><i style="width:${(100 * c.estimate) / max}%"></i></span><span class="v"><b>${indian(c.estimate)}</b> <span class="muted">${c.lo === c.hi ? 'exact' : `${indian(c.lo)}–${indian(c.hi)}`}</span></span></div>`;
  const reliable = g.reliableTo ? `For this story the model clears 95% down to <b>${g.reliableTo}</b> level.` : 'No level clears 95% for this story yet; more placed items are needed.';
  const check = v.accuracy == null
    ? `<div class="mcheck low">No ${unit} could be placed at ${g.level} level, so there is nothing to scale or test here. ${reliable}</div>`
    : `<div class="mcheck ${v.met ? 'ok' : 'low'}"><b>${p1(v.accuracy)} accurate in the back-test</b>, ${v.met ? 'meeting' : 'below'} the 95% target${v.met ? '' : '; read these figures as indicative'}. We hid the places of ${p1(v.hidden)} of the ${unit} whose place we know, rebuilt them five times and compared the rebuilt totals with the true ones (placed share × total scores ${p1(v.baseline)}). The 95% interval held the true figure ${p1(v.coverage)} of the time. ${reliable}</div>`;
  return `<p class="meta"><b>Modelled</b> · ${g.level} level · scaled from ${indian(g.placed)} placed to all ${indian(g.total)} ${unit} · figure, then 95% interval</p>${check}
    ${g.cells.map((c) => row(c.name, c.parent, c)).join('')}
    ${g.pooled ? row(`Other places (${g.pooled.places})`, null, g.pooled, 'rest') + `<p class="meta">Places with fewer than ${g.privacyMin} placed ${unit} are pooled, to protect individuals in small areas.</p>` : ''}
    ${g.cells.length && g.rest ? row(`Not in a ${g.level} above`, null, g.rest, 'rest') : ''}
    <details class="mmethod"><summary>How this is modelled</summary><p>Hierarchical empirical-Bayes small-area estimation. Each place’s share of its parent (city of district, district of state, state of country) has a beta prior centred on that place’s share in every other story, so thin places borrow strength instead of swinging on two or three items. The prior strengths are chosen by five-fold cross-validated likelihood (here ${v.kappa ?? '–'} for the story and ${v.kappaStrata ?? '–'} across its ${g.strata} ${axis === 'about' ? 'outlet' : 'platform'} strata). ${unit[0].toUpperCase() + unit.slice(1)} whose place could not be read are allocated stratum by stratum, assuming that within one ${axis === 'about' ? 'outlet' : 'platform'} they are spread like those whose place could; that assumption cannot be tested from the data. The intervals come from 2,000 posterior draws through the whole tree, and no figure is below what was actually observed.${axis === 'from' ? ' The sample is what was collected on the platforms covered, not the population.' : ''}</p></details>`;
}


// ---------- Crawl allocation across source categories, and YouTube channels
const CHT = { broadcaster: 'Broadcasters', influencer: 'Influencers (100k+ subscribers)', creator: 'Creators' };
function allocHTML(plan, live = null) {
  if (!plan?.length) return '';
  const rows = plan.filter((p) => p.target || p.fetch || p.available || (live && live[p.id]));
  const got = (p) => (live ? (live[p.id]?.ok || 0) + (live[p.id]?.cached || 0) : (p.ok || 0) + (p.cached || 0));
  const max = Math.max(1, ...rows.map((p) => Math.max(p.target, got(p), p.fetch)));
  return `<div class="alloc">${rows.map((p) => `<div class="alrow"><span>${esc(p.name)}<span class="muted"> · ${Math.round(100 * p.share)}%</span></span>
    <span class="b"><s style="width:${(100 * p.target) / max}%"></s><i style="width:${(100 * got(p)) / max}%"></i></span>
    <span class="v"><b>${indian(got(p))}</b> <span class="muted">of ${indian(p.fetch + (p.cached || 0))} planned · ${indian(p.available)} in index</span></span></div>`).join('')}
    <p class="meta">Bar: pages read in this category. Outline: its share of the budget. Budget a category cannot use, because the index holds too few relevant reports from it, moves to the others.</p></div>`;
}
function channelsHTML(c) {
  if (!c?.videos) return '<p class="meta">No YouTube videos collected for this story (YouTube needs its API key in Settings).</p>';
  return `<div class="kv" style="max-width:640px">${c.byType.map((t) => `<span>${CHT[t.key]}</span><span>${indian(t.videos)} videos · ${indian(t.views)} views</span>`).join('')}</div>
    <div class="alloc" style="margin-top:14px">${c.top.map((x) => `<div class="alrow"><span>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.channel)}</a>` : esc(x.channel)}<span class="muted"> · ${esc(CHT[x.type]?.split(' ')[0] || x.type)}</span></span><span class="b"><i style="width:${(100 * x.views) / Math.max(1, c.top[0].views)}%"></i></span><span class="v"><b>${indian(x.views)}</b> <span class="muted">views · ${x.videos} video${x.videos > 1 ? 's' : ''}</span></span></div>`).join('')}</div>`;
}

// ---------- Insights brief
const VERDICT = { plus: 'plus', hit: 'hit', mixed: 'mixed' };
const untag = (t) => String(t || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const VCOL = { plus: 'var(--pos)', hit: 'var(--neg)', mixed: 'var(--mid)' };
async function insights(id) {
  let timer = null;
  const draw = async () => {
    const I = await api(`/api/stories/${id}/insights`);
    const factText = new Map((I.facts || []).map((f) => [f.id, f.text]));
    const claimText = (k) => I.claims?.[k]?.text || null;
    const evid = (list) => { const items = (list || []).map((e) => factText.get(e) || claimText(e)).filter(Boolean); return items.length ? `<details class="ev"><summary>Evidence (${items.length})</summary><ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>` : ''; };
    const points = (list, key = 'text') => (list || []).map((p) => `<div class="pt"><p>${esc(p[key])}</p>${p.why ? `<p class="why">${esc(p.why)}</p>` : ''}${evid(p.evidence)}</div>`).join('');
    const S = I.synth, R = I.rules;
    const pending = I.building && !S ? '<p class="now breathe" style="font:italic 400 17px/1.4 var(--read)">Writing the interpretation from the measured facts…</p>' : '';
    const bar = (v, max = 1) => `<span class="b"><i style="width:${Math.max(1, (100 * v) / (max || 1))}%"></i></span>`;
    const actors = (I.actors || []);
    const actorRows = (type) => actors.filter((a) => a.type === type).map((a) => `<tr><td><b>${esc(a.name)}</b>${evid(a.claims)}</td><td><span class="vd ${a.verdict}">${VERDICT[a.verdict]}</span></td><td class="n">${a.newsTone.toFixed(2)}</td><td class="n">${a.socialTone == null ? '–' : a.socialTone.toFixed(2)}</td><td class="n">${pct(a.voice)}</td><td class="n">${a.news} · ${a.social}</td></tr>`).join('');
    const table = (type, label) => actorRows(type) ? `<div class="label" style="margin:14px 0 6px">${label}</div><div class="scroll-x"><table class="tt"><thead><tr><th>Name</th><th>Reading</th><th class="n">Tone in reports</th><th class="n">Tone in comments</th><th class="n">Quoted voice</th><th class="n">Claims · comments</th></tr></thead><tbody>${actorRows(type)}</tbody></table></div>` : '';
    const strat = S && (S.short_term?.length || S.long_term?.length) ? { short: S.short_term, long: S.long_term } : R ? { short: R.short.map((x) => ({ action: x.action, evidence: x.evidence })), long: R.long.map((x) => ({ action: x.action, evidence: x.evidence })) } : null;
    const counter = S?.counter_narrative?.length ? S.counter_narrative : R?.counter?.map((x) => ({ message: x.message, evidence: x.evidence })) || [];
    main.innerHTML = html`<div class="col mast">
      <div class="date"><span class="label">Insights brief${I.window?.set ? ' · ' + esc(winLabel(I.window)) : ''}</span><a class="label" href="#/story/${id}/topline">← Read the story</a></div>
      <h1 class="display" style="margin-top:22px">${I.story?.title || I.story?.question || ''}</h1>
      <form id="perspform" class="termform" style="margin-top:16px"><input id="persp" type="text" value="${esc(I.perspective || '')}" placeholder="Advise for (optional): brand, person, party…"><button class="btn ghost">${I.building ? 'Building…' : 'Rebuild brief'}</button></form>
      ${raw(section(0, 'The reading', `${pending}${S?.headline ? `<p class="lede" style="margin-top:0">${esc(S.headline.text)}</p>${evid(S.headline.evidence)}` : ''}${S?.risks?.length ? `<div class="label" style="margin:16px 0 4px">How it could escalate</div>${points(S.risks)}` : ''}${I.note ? `<p class="meta">${esc(I.note)}</p>` : ''}`))}
      ${raw(section(1, 'Key figures', I.keyNumbers?.length ? `<div class="bignums">${I.keyNumbers.slice(0, 8).map((k) => `<div class="bignum" data-tip="${esc(untag(k.context).slice(0, 220))}"><span class="v num">${esc(k.value)}</span><span class="k">${esc(untag(k.context).slice(0, 140))}</span><span class="meta">${esc(k.status)} · ${k.outletCount} outlet${k.outletCount === 1 ? '' : 's'}</span></div>`).join('')}</div><details class="ev"><summary>All figures as a table</summary><div class="scroll-x"><table class="tt"><thead><tr><th>Figure</th><th>In context</th><th>Status</th><th class="n">Outlets</th></tr></thead><tbody>${I.keyNumbers.map((k) => `<tr><td><b class="num">${esc(k.value)}</b></td><td>${esc(k.context.slice(0, 200))}<div class="meta">${esc(k.outlets.slice(0, 4).join(', '))}</div></td><td><span class="st ${k.status === 'single source' ? 'single' : k.status}">${esc(k.status)}</span></td><td class="n">${k.outletCount}</td></tr>`).join('')}</tbody></table></div></details>
        ${I.conflicts?.length ? `<div class="label" style="margin:16px 0 4px">Competing figures</div>${I.conflicts.map((c) => `<div class="pt"><p>${esc(c.values.join(' against '))}</p>${evid([c.fact])}</div>`).join('')}` : ''}` : '<p class="empty">No figures in the evidence.</p>'))}
      ${raw(section(2, 'How it is spreading', `${S?.why_it_spread?.length ? points(S.why_it_spread) : ''}<ul class="facts">${(I.spread?.facts || []).map((f) => `<li>${esc(factText.get(f))}</li>`).join('')}${I.spread?.origin ? `<li>${esc(factText.get(I.spread.origin.fact))}</li>` : ''}</ul>
        ${(I.spread?.amplifiers || []).length > 1 ? `<div class="vcard" style="margin:14px 0">${V.donut(I.spread.amplifiers.slice(0, 7).map((a, i) => ({ label: a.name, value: a.n, color: V.C(i) })), { title: 'Share of reports by the biggest carriers', fmt: (v) => indian(v) + ' reports' })}</div>` : ''}
        <div class="label" style="margin:14px 0 6px">Who carried it most</div><div class="alloc">${(I.spread?.amplifiers || []).map((a) => `<div class="alrow"><span>${esc(a.name)}</span>${bar(a.n, I.spread.amplifiers[0].n)}<span class="v"><b>${a.n}</b> <span class="muted">reports</span></span></div>`).join('')}</div>`))}
      ${raw(section(3, 'Where it is spreading', `<ul class="facts">${(I.where?.facts || []).map((f) => `<li>${esc(factText.get(f))}</li>`).join('') || '<li class="muted">No places could be read.</li>'}</ul><p class="meta"><a href="#/story/${id}/spread">Full geography, with modelled figures →</a></p>`))}
      ${raw(section(4, 'What is driving the spread', `${(I.drivers || []).length >= 3 ? `<div class="vgrid"><div class="vcard">${V.radar(I.drivers.map((d) => ({ label: d.name, v: d.score, tip: d.basis })), { title: 'Drivers, each scored out of 100' })}</div><div class="vcard">${V.funnel(I.drivers.slice().sort((a, b) => b.score - a.score).map((d, i) => ({ label: d.name, value: Math.round(100 * d.score), note: d.basis, c: i })), { title: 'Strongest first' })}</div></div>` : ''}<details class="ev"><summary>How each driver is measured</summary><div class="alloc">${(I.drivers || []).map((d) => `<div class="alrow"><span>${esc(d.name)}</span>${bar(d.score)}<span class="v"><b>${Math.round(100 * d.score)}</b> <span class="muted">of 100</span></span></div><p class="meta" style="margin:-2px 0 8px">${esc(d.basis)}.</p>`).join('')}</div></details>`))}
      ${raw(section(5, 'How social media is reacting', `${I.reaction?.model ? (() => { const m = I.reaction.model; const T = Object.fromEntries((m.tone || []).map((r) => [r.key, r.est]));
        return `<div class="modelbox"><div class="mhead"><div><span class="label">Modelled universe · public posts on the covered platforms</span><span class="mbig num">${indian(Math.round(m.universe.est))}</span><span class="meta">95% interval ${indian(Math.round(m.universe.lo))}–${indian(Math.round(m.universe.hi))} · from ${indian(m.observed)} collected</span></div>${V.gauge(m.accuracy || 0, { label: m.met ? 'Back-test accuracy · target met' : 'Back-test accuracy · below 90%', sub: `leading outcome agrees ${pct(m.outcome || 0)}`, color: m.met ? 'var(--c3)' : 'var(--c4)', target: 0.9 })}</div>
          <div class="vgrid" style="margin-top:12px"><div class="vcard">${V.split([{ label: 'Positive', value: T.positive || 0, color: 'var(--pos)' }, { label: 'Neutral', value: T.neutral || 0, color: 'var(--mid)' }, { label: 'Negative', value: T.negative || 0, color: 'var(--neg)' }], { title: 'Modelled tone', h: 16 })}
          <div style="margin-top:14px">${V.split((m.stance || []).map((r) => ({ label: STANCE_L[r.key] || r.key, value: r.est, color: { supports: 'var(--pos)', disputes: 'var(--neg)', questions: 'var(--c4)', discusses: 'var(--mid)' }[r.key] })), { title: 'Modelled stance', h: 16 })}</div></div>
          <div class="vcard">${V.donut(m.platforms.map((p) => ({ label: p.key[0].toUpperCase() + p.key.slice(1), value: p.est, color: V.platColor(p.key) })), { title: 'Modelled universe by platform', fmt: (v) => indian(Math.round(v)), size: 140, thick: 18 })}</div></div>
          <p class="meta" style="margin-top:8px"><a href="#/story/${id}/social">Full modelled pulse, intervals and method →</a></p></div>`; })() : ''}<ul class="facts">${(I.reaction?.facts || []).map((f) => `<li>${esc(factText.get(f))}</li>`).join('')}</ul>
        ${I.reaction?.types?.length ? `<div class="vcard" style="margin:14px 0">${V.donut(I.reaction.types.map((t, i) => ({ label: t.name[0].toUpperCase() + t.name.slice(1), value: t.share, color: V.C(i) })), { title: 'What kind of comments are flowing' })}</div>` : ''}
        ${I.reaction?.types?.length ? `<div class="label" style="margin:14px 0 6px">Examples of each</div>${I.reaction.types.map((t) => `<div class="pt"><p><b>${esc(t.name[0].toUpperCase() + t.name.slice(1))}</b> · ${pct(t.share)} of comments</p>${t.examples.map((e) => `<p class="quote">“${esc(e)}”</p>`).join('')}</div>`).join('')}` : ''}
        ${I.reaction?.themes?.length ? `<div class="label" style="margin:14px 0 6px">Recurring terms</div><div class="kv">${I.reaction.themes.map((t) => `<span>${esc(t.term)}</span><span>${t.n} comments${t.tone == null ? '' : ` · tone ${t.tone.toFixed(2)}`}</span>`).join('')}</div>` : ''}
        <p class="meta" style="margin-top:10px">On the platforms covered, not the public at large. Tone is scored for English comments only; Indian-language comments are counted but not scored.</p>`))}
      ${raw(section(6, 'Who the narrative favours, and who it hurts', `${S?.who_it_favours?.length ? points(S.who_it_favours) : ''}
        ${actors.length ? `<div class="vgrid" style="margin-top:14px">${actors.some((a) => a.socialTone != null) ? `<div class="vcard vspan">${V.quadrant(actors.slice(0, 16).map((a) => ({ label: a.name, x: a.newsTone, y: a.socialTone ?? 0, w: a.voice + 0.02, color: VCOL[a.verdict], tip: `${a.name} · ${a.verdict}\nTone in reports ${a.newsTone.toFixed(2)} · in comments ${a.socialTone == null ? 'none' : a.socialTone.toFixed(2)}\n${pct(a.voice)} of quoted voice` })), { title: 'Reports against comments · size is quoted voice', xLabel: 'tone in reports', yLabel: 'tone in comments ↑', quads: ['Helped in both', 'Comments kinder than reports', 'Hurt in both', 'Reports kinder than comments'] })}</div>` : ''}
          <div class="vcard vspan">${V.diverge(actors.slice(0, 12).map((a) => ({ label: a.name, v: a.socialTone == null ? a.newsTone : (a.newsTone * a.news + a.socialTone * a.social) / Math.max(1, a.news + a.social), tip: `${a.name}: ${a.verdict}\n${a.news} claims · ${a.social} comments` })), { title: 'Combined tone, person by person' })}</div></div>
          <ul class="vleg"><li><i style="background:var(--pos)"></i><span>Plus</span></li><li><i style="background:var(--neg)"></i><span>Hit</span></li><li><i style="background:var(--mid)"></i><span>Mixed</span></li></ul>` : ''}${table('person', 'Personalities')}${table('organisation or brand', 'Brands and organisations')}
        <p class="meta" style="margin-top:10px">Reading: plus or hit when the combined tone is beyond ±0.12 on a −1 to 1 scale. Quoted voice is the share of direct quotes that are theirs: who gets to tell the story.</p>`))}
      ${raw(section(7, 'Narratives and counter-narratives', `${I.narratives?.dominant ? `<div class="ntree"><div class="nroot"><span class="label">Dominant narrative</span><b>${esc(I.narratives.dominant.label)}</b></div>${(I.narratives.counters || []).length ? `<ul>${I.narratives.counters.map((c, i) => `<li class="c${(i + 1) % 8}"><span class="label">${esc(c.kind)}</span><b>${esc(c.label)}</b></li>`).join('')}</ul>` : ''}</div>` : ''}${I.narratives?.dominant ? `<div class="pt"><p><b>Dominant:</b> ${esc(I.narratives.dominant.label)}</p>${evid([I.narratives.dominant.fact])}</div>` : ''}${(I.narratives?.counters || []).map((c) => `<div class="pt"><p><b>${esc(c.kind[0].toUpperCase() + c.kind.slice(1))}:</b> ${esc(c.label)}</p>${evid([c.fact])}</div>`).join('')}
        ${counter.length ? `<div class="label" style="margin:16px 0 4px">Counter-narrative${I.perspective ? ` for ${esc(I.perspective)}` : ''} · advisory</div>${points(counter, 'message')}` : ''}`))}
      ${raw(section(8, 'Key causes', `${S?.key_causes?.length ? points(S.key_causes) : ''}${(I.causes || []).length ? `<div class="label" style="margin:14px 0 6px">Causes the sources state</div>${I.causes.map((c) => `<div class="pt"><p class="quote">“${esc(c.text.slice(0, 260))}”</p><p class="meta">${esc(c.status)} · ${c.origins} independent origin${c.origins === 1 ? '' : 's'}</p></div>`).join('')}` : ''}`))}
      ${raw(section(9, 'Communication strategy · advisory', strat ? `${V.flow([{ label: 'Now', sub: 'Read the brief; agree the line', c: 1 }, { label: 'Next 72 hours', value: (strat.short || []).length, sub: 'actions', c: 3, jump: 'st-short' }, { label: 'Weeks and months', value: (strat.long || []).length, sub: 'actions', c: 2, jump: 'st-long' }, { label: 'Watch', value: (S?.watch_next || []).length || null, sub: 'signals to track on the desk', c: 4 }], { title: 'The response, in time' })}<div class="label" id="st-short" style="margin:18px 0 4px">Next 72 hours</div>${points(strat.short, 'action')}<div class="label" id="st-long" style="margin:18px 0 4px">Weeks and months</div>${points(strat.long, 'action')}` : pending))}
      ${raw(S?.watch_next?.length ? section(10, 'What to watch next', `<ul class="facts">${S.watch_next.map((w) => `<li><b>${esc(w.signal)}</b>${w.why ? ` <span class="muted">${esc(w.why)}</span>` : ''}</li>`).join('')}</ul>`) : '')}
      ${raw(I.ledgerCost?.calls ? `<p class="winbadge" style="margin-top:20px"><span class="label">This brief cost</span> ${money(I.ledgerCost.cost)} <span class="meta">· ${I.ledgerCost.calls} AI call${I.ledgerCost.calls === 1 ? '' : 's'}, ${indian(I.ledgerCost.units)} tokens</span></p>` : '')}
      <p class="foot">Measured in code from ${indian(I.facts?.length || 0)} facts and the story’s claim cards. ${S ? `Interpretation (${usd(I.cost || 0)}); every point cites its evidence, and ${I.dropped?.length || 0} point${I.dropped?.length === 1 ? ' was' : 's were'} dropped in code for citing nothing or using a number not in its evidence.` : 'Pointers follow from the measured drivers by rule.'} Advisory sections are recommendations, not findings.</p>
    </div>`;
    $$('[data-jump]').forEach((b) => b.onclick = () => $('#' + b.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    $('#perspform').onsubmit = async (e) => { e.preventDefault(); await api(`/api/stories/${id}/insights`, { method: 'POST', body: { perspective: $('#persp').value } }); toast('Rebuilding the brief.'); setTimeout(draw, 800); };
    clearTimeout(timer); if (I.building) timer = setTimeout(() => location.hash === `#/story/${id}/insights` && draw(), 5000);
  };
  await draw();
  teardown = () => clearTimeout(timer);
}

// ---------- The spread
async function spread(id) {
  const s = await api('/api/stories/' + id);
  if (s.building) { location.replace('#/live/' + id); return; }
  main.innerHTML = html`<div class="col">
    <div class="mast" style="padding-top:28px"><div class="date"><span class="label">The spread</span><a class="label" href="#/story/${id}/topline">← Read the story</a></div></div>
    <h1 class="display" style="margin-top:22px">${s.title || s.question}</h1>
    ${raw(section(0, 'From origin to branches', `<div id="spreadview">${V.radialSpread(s.spread) || treeHTML(s.spread)}</div>`, `<span class="viewtog" role="group" aria-label="Spread view"><button type="button" data-sv="graph" aria-pressed="true">Graph</button><button type="button" data-sv="list" aria-pressed="false">List</button></span>`))}
    ${raw(section(1, 'Narratives, ranked by closeness to the confirmed story', `${V.treemap((s.narratives || []).map((n) => ({ label: n.label, value: n.size, cls: { core: 'c0', contested: 'c1', reaction: 'c3', side: 'c7' }[n.kind] || 'c4', sub: `${n.kind} · ${n.size} claims · ${n.outlets.length} outlets`, tip: `${n.label}\n${n.kind} · ${n.size} claims · ${n.confirmed} confirmed${n.disputed ? ` · ${n.disputed} disputed` : ''}\nCloseness to the question ${pct(n.closeness)}` })), { h: 300, title: 'Size is the number of claims · colour is the kind of narrative' })}
      <ul class="vleg" style="margin-bottom:18px"><li><i style="background:var(--sky)"></i><span>Core</span></li><li><i style="background:var(--blush)"></i><span>Contested</span></li><li><i style="background:var(--butter)"></i><span>Reaction</span></li><li><i style="background:var(--sage)"></i><span>Side issue</span></li></ul>${narrHTML(s.narratives)}`))}
    <section class="section geo rise"><header><span class="label"><span class="rn">III</span>Geography</span></header>
      <div class="tabs2" role="tablist"><button role="tab" type="button" data-axis="about" aria-selected="true">Where it is happening</button><button role="tab" type="button" data-axis="from" aria-selected="false">Where people are talking from</button></div>
      <div class="levels" id="levels"></div><div id="geo"></div></section>
    ${raw(section(3, 'Where the evidence came from', `${s.crawl?.categories ? allocHTML(s.crawl.categories) : '<p class="meta">This story was built before crawls were allocated by category. Rebuild it to see the split.</p>'}<div class="label" style="margin:22px 0 10px">YouTube channels covering it</div>${channelsHTML(s.social?.channels)}`))}
    ${raw(section(4, 'Coverage', coverageHTML(s.coverage)))}</div>`;
  $$('[data-sv]').forEach((b) => b.onclick = () => { $$('[data-sv]').forEach((x) => x.setAttribute('aria-pressed', x === b)); $('#spreadview').innerHTML = b.dataset.sv === 'graph' ? V.radialSpread(s.spread) || treeHTML(s.spread) : treeHTML(s.spread); });
  let axis = 'about', level = 'state', mode = 'observed';
  const LEVELS = ['country', 'state', 'city', 'district', 'pincode'];
  async function draw() {
    $$('[data-axis]').forEach((b) => b.setAttribute('aria-selected', b.dataset.axis === axis));
    $('#levels').innerHTML = LEVELS.map((l) => `<button type="button" data-level="${l}" aria-pressed="${l === level}" ${axis === 'from' && l === 'pincode' ? 'disabled title="Pincode is offered for “About” only"' : ''}>${l[0].toUpperCase() + l.slice(1)}</button>`).join('')
      + `<span class="sep"></span><button type="button" data-gmode="observed" aria-pressed="${mode === 'observed'}">Observed</button><button type="button" data-gmode="modelled" aria-pressed="${mode === 'modelled'}" title="Scaled up to every item collected, with 95% intervals">Modelled</button>`;
    $$('[data-level]').forEach((b) => b.onclick = () => { level = b.dataset.level; draw(); });
    $$('[data-gmode]').forEach((b) => b.onclick = () => { mode = b.dataset.gmode; draw(); });
    $('#geo').innerHTML = '<div class="skel skline"></div>';
    if (mode === 'modelled') { const m = await api(`/api/stories/${id}/geo/model?axis=${axis}&level=${level}`); $('#geo').innerHTML = (m.notice ? `<div class="warn">${esc(m.notice)}</div>` : '') + modelHTML(m, axis); return; }
    const g = await api(`/api/stories/${id}/geo?axis=${axis}&level=${level}`);
    const max = Math.max(1, ...g.cells.map((c) => c.n));
    const part = (v) => `<p class="meta"><b>${v.label}</b> · ${v.level} level · ${indian(v.placed)} of ${indian(v.total)} ${axis === 'about' ? 'reports' : 'posts'} placed (${pct(v.placedShare)}) · cells need at least ${v.minCell} items</p>
      ${v.cells.length ? v.cells.map((c) => `<div class="hbar" style="grid-template-columns:150px 1fr 50px"><span>${esc(c.name)}${c.parent ? `<span class="muted">, ${esc(c.parent)}</span>` : ''}</span><span class="b"><i style="width:${(100 * c.n) / max}%"></i></span><span class="v">${indian(c.n)}</span></div>`).join('') : ''}
      ${v.note ? `<p class="empty" style="padding:12px 0">${esc(v.note)}</p>` : ''}
      ${v.rollup ? `<div class="label" style="margin:2px 0 6px">Rolled up to ${v.rollup.level} level</div>${v.rollup.cells.map((c) => `<div class="hbar" style="grid-template-columns:150px 1fr 50px"><span>${esc(c.name)}</span><span class="b"><i style="width:${(100 * c.n) / Math.max(1, ...v.rollup.cells.map((x) => x.n))}%"></i></span><span class="v">${indian(c.n)}</span></div>`).join('')}` : ''}
      ${v.belowThreshold?.length && axis === 'about' ? `<p class="meta">Not enough data to show on their own: ${v.belowThreshold.slice(0, 10).map((c) => esc(c.name)).join(', ')}.</p>` : v.belowThreshold?.length ? `<p class="meta">${v.belowThreshold.length} place${v.belowThreshold.length > 1 ? 's' : ''} below the floor are not shown, to protect individuals in small areas.</p>` : ''}`;
    $('#geo').innerHTML = (g.error ? `<p class="empty">${esc(g.error)}</p>` : '') + (g.notice ? `<div class="warn">${esc(g.notice)}</div>` : '') + (g.parent ? `<div class="label" style="margin-top:6px">City view first</div>${part(g.parent)}<div class="label" style="margin-top:18px">District view</div>` : '') + (g.disclaimer ? `<div class="disclaimer">${esc(g.disclaimer)}</div>` : '') + (g.error ? '' : part(g));
  }
  $$('[data-axis]').forEach((b) => b.onclick = () => { axis = b.dataset.axis; if (axis === 'from' && level === 'pincode') level = 'district'; draw(); });
  draw();
}

// ---------- Narrative desk
async function desk() {
  const d = await api('/api/desk');
  const alerts = d.tracked.filter((t) => t.alert);
  main.innerHTML = html`<div class="wide mast">
    <div class="date"><span class="label">Narrative desk</span><span class="label">${d.tracked.length} tracked</span></div>
    <form id="trackform" class="field" style="max-width:640px;margin-top:22px"><label class="label" for="tq">Track a narrative: brand, category, competitor, leader or issue</label>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px"><input id="tq" type="text" placeholder="For example: E20 petrol ethanol blending" required><button class="btn">Track</button></div>
      <div class="dates" style="margin-top:10px"><label for="tfrom">Track from</label><input type="date" id="tfrom" value="${istDay()}"><label for="tto">to</label><input type="date" id="tto" value="${istDay(Date.now() + 13 * 86400e3)}"><span class="meta">Tracking starts on the first date and stops after the second; reports cover only these dates.</span></div></form>
    ${raw(alerts.map((a) => `<div class="alert rise"><span class="label" style="color:var(--disputed)"><b style="color:var(--disputed)">Alert</b> · ${esc(a.title || a.query)}</span><p style="margin:6px 0 0">${esc(a.alert)}</p><a class="btn link" href="#/story/${a.story}/spread">See the origin and spread →</a></div>`).join(''))}
    ${raw(d.tracked.length ? `<div class="bignums" style="margin-top:22px">${[[d.tracked.length, 'narratives tracked'], [alerts.length, 'alerts raised'], [d.tracked.filter((t) => t.momentum === 'accelerating').length, 'accelerating now'], [d.tracked.reduce((a, t) => a + (t.last6 || 0), 0), 'reports in the last 6 hours'], [d.tracked.reduce((a, t) => a + (t.socialN || 0), 0), 'social posts read']].map(([v, k]) => `<div class="bignum"><span class="v num" data-count="${v}">${indian(v)}</span><span class="k">${k}</span></div>`).join('')}</div>
      <div class="vgrid"><div class="vcard">${V.diverge(d.tracked.filter((t) => t.mood != null).map((t) => ({ label: t.title || t.query, v: t.mood, tip: `${t.title || t.query}\nmood ${t.mood.toFixed(2)} across ${t.socialN} posts` })), { title: 'Mood of the conversation, narrative by narrative' }) || '<p class="meta">No social posts on the tracked narratives yet.</p>'}</div>
      <div class="vcard">${V.funnel(d.tracked.slice().sort((a, b) => (b.last6 || 0) - (a.last6 || 0)).slice(0, 8).map((t, i) => ({ label: t.title || t.query, value: t.last6 || 0, note: t.momentum, c: { accelerating: 1, steady: 0, slowing: 2 }[t.momentum] ?? i })), { title: 'Reports in the last 6 hours' })}</div></div>` : '')}
    <div class="desk-grid"><div>
    ${raw(section(0, 'Tracked narratives', d.tracked.length ? `<div class="scroll-x"><table class="tt"><thead><tr><th>Narrative</th><th>Status</th><th>Momentum</th><th>Mood</th><th>Place</th><th></th></tr></thead><tbody>${d.tracked.map((t) => `<tr><td><a class="h3" href="#/desk/${t.id}" style="color:var(--ink)">${esc(t.title || t.query)}</a><div class="meta">${t.window ? `<b>${esc(winLabel(t.window))}</b> · ${esc(t.window.state)} · ` : ''}${esc(t.query)} · refreshed ${t.refreshed ? ago(t.refreshed) : '–'}${t.coverage ? ' · ' + esc(t.coverage) : ''}</div></td><td>${esc(t.status || '–')}</td><td><span class="mom ${t.momentum}">${t.momentum}</span><div class="meta">${t.last6} in 6 h</div></td><td>${t.mood == null ? '<span class="muted">no posts</span>' : t.mood > 0.12 ? 'positive' : t.mood < -0.12 ? 'negative' : 'mixed'}<div class="meta">${t.socialN} posts</div></td><td>${esc(t.place || '–')}</td><td><button class="btn link" data-untrack="${t.id}" type="button">Stop</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nothing tracked yet. Track a narrative above, or use “Track this narrative” on any story.</p>'))}
    </div><div>
    ${raw(section(1, 'Where to respond', d.tracked.length ? d.tracked.map((t) => `<div style="padding:10px 0;border-top:1px solid var(--hair)"><div class="meta"><b>${esc(t.title || t.query)}</b></div>${t.respond.map((r) => `<div class="hbar" style="grid-template-columns:1fr 70px 30px"><span>${esc(r.name)}</span><span class="b"><i style="width:${Math.min(100, r.n * 20)}%"></i></span><span class="v">${r.n}</span></div>`).join('') || '<span class="meta">No outlets yet.</span>'}</div>`).join('') : '<p class="meta">Outlets carrying each tracked narrative, ranked by reports, appear here.</p>'))}
    ${raw(section(2, 'Human desk queue', d.review.length ? d.review.map((r) => `<div style="padding:12px 0;border-top:1px solid var(--hair)"><a href="#/story/${r.story_id}/topline" style="color:var(--ink);font:500 18px/1.25 var(--display)">${esc(r.title || r.story_id)}</a><div class="meta">Sensitive: ${esc(r.reason)} · ${ago(r.created)}</div><div style="display:flex;gap:16px"><button class="btn link" data-review="${r.id}" data-s="approved" type="button">Approve</button><button class="btn link" data-review="${r.id}" data-s="held" type="button">Hold</button></div></div>`).join('') : '<p class="meta">No stories waiting for an editor. Elections, communal issues, caste, crime, court matters and health stories are queued here automatically.</p>'))}
    </div></div></div>`;
  $('#trackform').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/track', { method: 'POST', body: { query: $('#tq').value, from: $('#tfrom').value || null, to: $('#tto').value || null } }); toast('Tracking. The first build takes about half a minute.'); desk(); } catch (err) { toast(err.message); } };
  $$('[data-untrack]').forEach((b) => b.onclick = async () => { await api('/api/track/' + b.dataset.untrack, { method: 'DELETE' }); desk(); });
  $$('[data-review]').forEach((b) => b.onclick = async () => { await api('/api/review/' + b.dataset.review, { method: 'POST', body: { status: b.dataset.s } }); desk(); });
  const t = setInterval(() => location.hash === '#/desk' && !document.activeElement?.matches('input') && desk(), 60000); teardown = () => clearInterval(t);
}

// ---------- Narrative desk: one tracked narrative, unfolding
const TYPE_HELP = { social_story: '24-hour Instagram, Facebook and Snapchat stories have no API for accounts you do not own, so they cannot be tracked.' };
const CAT_NAME = { major: 'Major newspapers', tv: 'TV (web and apps)', regional: 'Regional-language', regional_portal: 'Regional portals', smaller: 'Smaller newspapers', city: 'City pages', portal: 'News portals', digital: 'Digital publishers', official: 'Official', pr: 'PR and brand news', global: 'International', other: 'Elsewhere on the web' };
async function watch(id) {
  let type = null;
  const draw = async () => {
    const w = await api(`/api/desk/${id}${type ? '?type=' + type : ''}`);
    const maxH = Math.max(1, ...w.hours.map((h) => h.n));
    const cats = Object.entries(w.byCategory).sort((a, b) => b[1] - a[1]); const plats = Object.entries(w.byPlatform).sort((a, b) => b[1] - a[1]);
    const last = w.sweeps[0];
    main.innerHTML = html`<div class="wide mast">
      <div class="date"><span class="label"><a href="#/desk">Narrative desk</a> · watching</span><span class="label">${w.sweeping ? 'Sweeping now…' : w.lastSweep ? `Last sweep ${ago(w.lastSweep)} · next ${fWhen(w.nextSweep)}` : 'First sweep starting'}</span></div>
      <h1 class="display" style="margin-top:20px">${w.title || w.query}</h1>
      ${raw(w.window ? `<p class="winbadge"><span class="label">Tracking window</span> ${esc(winLabel(w.window))} <span class="meta">· ${esc(w.window.state === 'scheduled' ? 'starts on the first date' : w.window.state === 'ended' ? 'ended; showing what was tracked in these dates' : 'tracking now')}</span></p>` : '')}
      <p class="meta" style="margin-top:8px"><b>${indian(w.total)} mentions tracked</b> · ${indian(w.last24)} in the last 24 hours against ${indian(w.prev24)} the day before · <span class="mom ${w.momentum}">${w.momentum}</span>${raw(w.story ? ` · <a href="#/story/${w.story}/topline">Read the story</a> · <a href="#/story/${w.story}/insights">Insights</a>` : '')}</p>
      <div class="btnrow" style="margin-top:14px"><button class="btn" id="sweepnow" type="button" ${w.sweeping ? 'disabled' : ''}>Sweep now <span class="arr" aria-hidden="true">→</span></button></div>
      ${raw(section(0, 'Terms being watched', `<p class="meta" style="margin:-6px 0 10px;max-width:760px">A mention needs two of these (names, hashtags or keywords), or one brand term. Terms marked emerging were added because new mentions kept using them. Remove any that drift; removed terms are not re-added.</p>
        <div class="terms">${w.terms.map((t) => `<span class="term k-${t.kind}"><span>${esc(t.term)}</span><span class="tk">${t.kind}${t.auto ? '' : ' · yours'}</span><button type="button" aria-label="Stop watching ${esc(t.term)}" data-rmterm="${esc(t.term)}">×</button></span>`).join('')}</div>
        <form id="termform" class="termform"><input id="newterm" type="text" placeholder="Add a term, name, brand or #hashtag" required><select id="newkind">${w.termKinds.filter((k) => k !== 'emerging').map((k) => `<option value="${k}">${k}</option>`).join('')}</select><button class="btn ghost">Add</button></form>`))}
      ${raw(section(1, 'What is being said, by type', `${V.donut(w.counts.filter((c) => c.total).map((c, i) => ({ label: c.name, value: c.total, color: V.C(i) })), { title: 'Every mention, by type', center: indian(w.total), sub: 'mentions', fmt: (v) => indian(v) })}<div class="types" style="margin-top:16px">${w.counts.map((c) => `<button type="button" class="tcard ${type === c.id ? 'on' : ''}" data-type="${c.id}" ${c.id === 'social_story' ? 'disabled' : ''}><span class="label">${esc(c.name)}</span><span class="big num">${indian(c.total)}</span><span class="meta">${c.id === 'social_story' ? 'not trackable' : `${c.last24} today · ${c.prev24} yesterday`}</span></button>`).join('')}</div>
        <p class="meta">${esc(TYPE_HELP.social_story)}</p>`))}
      ${raw(section(2, 'How it is unfolding, last 48 hours', `${V.columns(w.hours.map((h) => ({ t: h.t, by: { news: h.news, social: h.social } })), ['news', 'social'], { colors: { news: 'var(--c1)', social: 'var(--c5)' }, names: { news: 'News and web', social: 'Social and video' }, unit: 'mentions', title: 'Mentions per hour, by publication time' })}
        <div class="vgrid" style="margin-top:18px"><div class="vcard">${V.donut(cats.map(([k, n]) => ({ label: CAT_NAME[k] || k, value: n, color: V.C(Object.keys(CAT_NAME).indexOf(k)) })), { title: 'Where it is appearing', fmt: (v) => indian(v), size: 150, thick: 20 }) || '<p class="meta">Nothing yet.</p>'}</div><div class="vcard">${V.donut(plats.map(([k, n]) => ({ label: k[0].toUpperCase() + k.slice(1), value: n, color: V.platColor(k) })), { title: 'Social and video', fmt: (v) => indian(v), size: 150, thick: 20 }) || '<p class="meta">Nothing yet.</p>'}</div></div>
        <div class="desk-grid" style="margin-top:18px"><div><div class="label" style="margin-bottom:8px">Where it is appearing</div><div class="kv">${cats.map(([k, n]) => `<span>${esc(CAT_NAME[k] || k)}</span><span>${indian(n)}</span>`).join('') || '<span class="muted">Nothing yet</span><span></span>'}</div></div>
        <div><div class="label" style="margin-bottom:8px">Social and video</div><div class="kv">${plats.map(([k, n]) => `<span>${esc(k[0].toUpperCase() + k.slice(1))}</span><span>${indian(n)}</span>`).join('') || '<span class="muted">Nothing yet</span><span></span>'}</div></div></div>`))}
      ${raw(section(3, type ? `Timeline · ${w.types.find((x) => x.id === type)?.name}` : 'Timeline', `${type ? '<button class="btn link" id="alltypes" type="button">Show every type</button>' : ''}<div class="wtl">${w.items.length ? w.items.map((i) => `<div class="wi"><span class="when meta">${fWhen(i.posted)}</span><span><span class="chip-t t-${i.type}">${esc(w.types.find((x) => x.id === i.type)?.name.replace(/s$/, '').replace(/ies$/, 'y') || i.type)}</span> ${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a>` : esc(i.title)}
          <div class="meta">${esc(i.author || i.source || '')}${i.category ? ' · ' + esc(CAT_NAME[i.category] || i.category) : ''}${i.platform ? ' · ' + esc(i.platform) : ''}${i.reach ? ` · ${indian(i.reach)} ${i.platform === 'youtube' && i.author ? 'views' : 'engagement'}` : ''}${i.matched.length ? ' · matched ' + esc(i.matched.slice(0, 4).join(', ')) : ''}</div></span></div>`).join('') : '<p class="empty">No mentions yet. The first sweep reads the last three days.</p>'}</div>`))}
      ${raw(section(4, 'Routes and gaps', `<div class="kv" style="max-width:760px">${last ? Object.entries(last.routes).filter(([k]) => !['reason', 'emerging', 'error'].includes(k)).map(([k, v]) => `<span>${esc({ index: 'Source index (270+ outlets)', gdelt: 'Wider web', mastodon: 'Mastodon', bluesky: 'Bluesky', youtube: 'YouTube' }[k] || k)}</span><span>${typeof v === 'number' ? `${indian(v)} matched in the last sweep` : esc(v)}</span>`).join('') : '<span>No sweep yet</span><span></span>'}</div>
        ${last?.routes?.emerging?.length ? `<p class="meta">New terms from the last sweep: ${last.routes.emerging.map(esc).join(', ')}.</p>` : ''}
        <p class="meta" style="margin-top:12px;max-width:760px"><b>Not visible to this desk:</b> ${w.gaps.map((g) => `${esc(g.name)} (${esc(g.reason || g.state)})`).join('; ')}. Mentions there are not counted, so read the totals as the covered web, not all of it.</p>`))}
    </div>`;
    $('#sweepnow').onclick = async () => { await api(`/api/track/${id}/sweep`, { method: 'POST' }); toast('Sweeping every route now.'); setTimeout(draw, 1500); };
    $('#termform').onsubmit = async (e) => { e.preventDefault(); try { await api(`/api/track/${id}/terms`, { method: 'POST', body: { add: $('#newterm').value, kind: $('#newkind').value } }); toast('Added. The next sweep uses it.'); draw(); } catch (err) { toast(err.message); } };
    $$('[data-rmterm]').forEach((b) => b.onclick = async () => { await api(`/api/track/${id}/terms`, { method: 'POST', body: { remove: b.dataset.rmterm } }); draw(); });
    $$('[data-type]').forEach((b) => b.onclick = () => { type = type === b.dataset.type ? null : b.dataset.type; draw(); });
    $('#alltypes')?.addEventListener('click', () => { type = null; draw(); });
  };
  await draw();
  const t = setInterval(() => location.hash === `#/desk/${id}` && !document.activeElement?.matches('input,select') && draw(), 30000); teardown = () => clearInterval(t);
}

// ---------- Sources & coverage register
async function register() {
  const r = await api('/api/register');
  const dec = Object.fromEntries(r.gate.decisions.map((x) => [x.decision, x.n]));
  main.innerHTML = html`<div class="wide mast">
    <div class="date"><span class="label">Sources &amp; coverage</span><span class="label">${r.sources.length} outlets in the register</span></div>
    ${raw(section(0, 'Compliance gate, last hour', `<div class="kv" style="max-width:640px"><span>Fetched</span><span>${indian(dec.fetched || 0)}</span><span>Not modified (conditional request)</span><span>${indian(dec['not-modified'] || 0)}</span><span>Refused by robots.txt or policy</span><span>${indian(Object.entries(dec).filter(([k]) => k.startsWith('refused')).reduce((a, [, v]) => a + v, 0))}</span><span>Backed off (429 or 503)</span><span>${indian(dec.backoff || 0)}</span></div>
      <p class="meta" style="margin-top:12px">User agent: <code>${esc(r.ua)}</code>. robots.txt is checked and cached per host, crawl-delay honoured, one request every two seconds per domain. Hosts that refuse are logged and routed to licensing, never worked around.</p>
      ${r.gate.refusedHosts.length ? `<p class="meta"><b>Refused hosts:</b> ${r.gate.refusedHosts.map((h) => esc(h.host)).join(', ')}</p>` : ''}`))}
    ${raw(section(1, 'Platform coverage register', `<div style="max-width:760px">${r.platforms.map((p) => `<div class="covrow"><div class="top"><span class="name">${esc(p.name)}</span><span class="cs ${CSC(p.state)}">${esc(p.state)}</span></div><span class="muted">${esc(p.route)}</span>${p.reason ? `<span>${esc(p.reason)}</span>` : ''}<span class="muted">Excludes: ${esc(p.excludes)}</span></div>`).join('')}</div>`))}
    ${raw(section(2, 'News source register', `<div class="scroll-x"><table class="tt"><thead><tr><th>Outlet</th><th>Owner</th><th>Region</th><th>Lang.</th><th>Lean</th><th>robots.txt</th><th>Last poll</th><th class="n">Docs</th></tr></thead><tbody>${[...r.sources].sort((a, b) => r.categories.findIndex((c) => c.id === a.category) - r.categories.findIndex((c) => c.id === b.category) || a.name.localeCompare(b.name)).map((s) => `<tr><td><b>${esc(s.name)}</b><div class="meta">${esc(r.categories.find((c) => c.id === s.category)?.name || s.category)} · ${esc(s.host)} · ${s.feeds} feed${s.feeds === 1 ? '' : 's'}${s.sitemap ? ' + news sitemap' : ''}</div></td><td>${esc(s.owner)}</td><td>${esc(s.region)}</td><td>${esc(s.language)}</td><td class="muted">${esc(s.lean)}</td><td>${esc(s.robots || '–')}</td><td><span class="meta">${s.last_polled ? ago(s.last_polled) : '–'}</span><div class="meta ${/^ok/.test(s.last_status || '') ? '' : 'bad'}">${esc(s.last_status || '')}</div></td><td class="n">${indian(s.docs)}</td></tr>`).join('')}</tbody></table></div>
      ${r.refused?.length ? `<p class="meta" style="margin-top:12px"><b>Not crawled (${r.refused.length}):</b> ${r.refused.map((x) => esc(x.name)).join(', ')}. These refuse automated access, through robots.txt or by blocking non-browser clients, and are reached only through licensing or an allow-list for this crawler, never by disguising it.</p>` : ''}
      <p class="meta" style="margin-top:12px">Editorial lean and factuality stay “unrated” until the published methodology rates them. Wire copy (PTI, ANI, IANS, UNI, Reuters, AFP, AP) and same-owner outlets count once toward corroboration.</p>`))}</div>`;
}

// ---------- Settings
function ytBlock(s) {
  const c = Object.fromEntries(s.creds.filter((k) => k.name.startsWith('youtube_')).map((k) => [k.name, k]));
  const mode = s.youtube.mode;
  const row = (name, label, type = 'password') => `<div class="credrow"><span><b>${label}</b><br><code class="muted">${name}</code></span><input type="${type}" data-cred="${name}" placeholder="${c[name]?.set ? 'Set' + (c[name].local ? ' here' : ' (shared store)') + ' · paste to replace' : 'Not set'}" autocomplete="off" aria-label="${label}"><button class="btn ghost" type="button" data-save="${name}">Save</button><span></span></div>`;
  return `<div style="margin:18px 0 8px;border-top:1px solid var(--ink);padding-top:14px"><div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap"><span class="h3">YouTube Data API</span>
    <span class="cs ${mode ? 'covered' : 'notcovered'}">${mode === 'key' ? 'connected · API key' : mode === 'oauth' ? 'connected · Google sign-in' : 'not connected'}</span></div>
    ${mode ? `<div class="kv" style="max-width:720px;margin-top:12px"><span>Searches today (Google allows ${s.youtube.searchDaily} a day; reset 1.30 pm IST)</span><span>${indian(s.youtube.searchesToday || 0)} of ${s.youtube.searchDaily}${s.youtube.searchOut ? ' · <b>search limit reached</b>' : ''}</span>
      <span>Other calls today (10,000-unit quota)</span><span>${indian(s.youtube.unitsToday || 0)} units${s.youtube.quotaOut ? ' · <b>quota used up</b>' : ''}</span>
      <span>News and large channels watched (uploads read hourly)</span><span>${s.youtube.feeds?.channels ? `${indian(s.youtube.feeds.withUploads)} of ${indian(s.youtube.feeds.channels)} channels · ${indian(s.youtube.feeds.videos)} recent videos${s.youtube.feeds.at ? ' · read ' + ago(s.youtube.feeds.at) : ''}` : 'loading shortly after start'}</span></div>
      <p class="meta" style="max-width:720px">Each new story uses one search; the desk leaves the last 50 searches of the day for new stories. Videos also come from the uploads of the watched channels, which costs no searches, so YouTube keeps flowing after the search limit. Comments cost 1 unit a page.</p>
      ${s.youtube.errors?.length ? `<details class="cov"><summary>Recent YouTube errors (${s.youtube.errors.length})</summary><div class="tbl">${s.youtube.errors.map((e) => `<div class="covrow"><div class="top"><span class="name">${esc(e.method)} · HTTP ${e.status}${e.reason ? ' · ' + esc(e.reason) : ''}</span><span class="meta">${ago(e.at)}</span></div><span class="muted">${esc(e.message)}</span></div>`).join('')}</div></details>` : ''}` : ''}
    <div class="label" style="margin-top:14px"><b>Option 1 · API key</b> (recommended: public search and comments need nothing more)</div>
    <div class="credrow"><span><b>YouTube Data API key</b><br><code class="muted">youtube_api_key</code></span><input type="password" data-cred="youtube_api_key" placeholder="${c.youtube_api_key?.set ? 'Set' + (c.youtube_api_key.local ? ' here' : ' (shared store)') + ' · paste to replace' : 'Paste your API key'}" autocomplete="off" aria-label="YouTube Data API key"><button class="btn ghost" type="button" data-save="youtube_api_key">Save</button><button class="btn link" type="button" data-test="youtube_api_key" ${c.youtube_api_key?.set ? '' : 'disabled'}>Test</button></div>
    <div class="label" style="margin-top:22px"><b>Option 2 · Google sign-in</b> with an OAuth client ID and secret</div>
    <p class="meta" style="max-width:720px">Save both, then press <b>Connect with Google</b> and approve read-only access. Only the refresh token is kept. If an API key is saved, the key is used instead.</p>
    ${row('youtube_client_id', 'OAuth client ID', 'text')}${row('youtube_client_secret', 'OAuth client secret')}
    <div class="field" style="max-width:720px;margin-top:16px"><label class="label" for="ytredir">Redirect URI — must match Google character for character</label>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px"><input id="ytredir" type="text" value="${esc(s.youtube.redirect)}" spellcheck="false" style="font:500 14px/1.3 ui-monospace,Menlo,monospace"><button class="btn ghost" type="button" id="saveredir">Save</button></div>
      <span class="meta">Copy the exact URI listed under <b>Authorised redirect URIs</b> on your OAuth client (Google Cloud Console → APIs &amp; Services → Credentials) and save it here, or add this one there instead. Slashes, port and <code>localhost</code> vs <code>127.0.0.1</code> all count. It must use port 5040. A “Desktop app” client accepts any localhost address.${s.youtube.redirect !== s.youtube.defaultRedirect ? ` Default: <code>${esc(s.youtube.defaultRedirect)}</code>.` : ''}</span></div>
    <div class="btnrow" style="margin-top:6px"><a class="btn" href="/oauth/youtube/start" ${c.youtube_client_id?.set && c.youtube_client_secret?.set ? '' : 'aria-disabled="true" style="pointer-events:none;opacity:.45"'}>Connect with Google <span class="arr" aria-hidden="true">→</span></a>
      ${mode === 'oauth' ? '<button class="btn ghost" type="button" id="ytdisc">Disconnect</button>' : ''}<button class="btn link" type="button" data-test="youtube_oauth" ${mode ? '' : 'disabled'}>Test</button></div>
  </div>`;
}

function apifyBlock(s) {
  const a = s.apify, k = s.creds.find((x) => x.name === 'apify_token') || {};
  const on = Object.entries(a.config.enabled).filter(([, v]) => v).map(([id]) => a.platforms[id].name);
  return `<div style="margin:18px 0 8px;border-top:1px solid var(--ink);padding-top:14px"><div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap"><span class="h3">Apify · Instagram, Facebook, Reddit, Google, Quora</span>
    <span class="cs ${a.token && on.length ? 'partial' : 'notcovered'}">${!a.token ? 'no token' : on.length ? 'collecting · ' + on.join(', ') : 'token set · no platform on'}</span></div>
    ${!a.token && on.length ? `<div class="warn" style="margin-top:12px"><b>Nothing is being collected from ${esc(on.join(', '))} yet.</b> These platforms are switched on, but no Apify token is saved. Copy the token from console.apify.com → Settings → API &amp; Integrations, paste it below, press Save, then Test.</div>` : ''}
    <p class="meta" style="max-width:760px">Apify runs third-party collectors (actors) on its own servers and bills your Apify account per result. Only public posts are collected; text is shortened and authors are anonymised unless their reach marks them as public figures. Turn on only the platforms you need. Reddit uses its official API instead whenever Reddit keys are set.</p>
    <div class="credrow"><span><b>Apify API token</b><br><code class="muted">apify_token</code></span><input type="password" data-cred="apify_token" placeholder="${k.set ? 'Set' + (k.local ? ' here' : ' (shared store)') + ' · paste to replace' : 'Not set'}" autocomplete="off" aria-label="Apify API token"><button class="btn ghost" type="button" data-save="apify_token">Save</button><button class="btn link" type="button" data-test="apify_token" ${k.set ? '' : 'disabled'}>Test</button></div>
    <div class="field" style="max-width:760px;margin:12px 0"><span class="label">Budget per run (a story: its build and every later top-up)</span>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:6px"><input id="runbudget" type="number" min="0.01" step="0.01" placeholder="No budget" value="${s.runBudget ?? ''}" style="width:140px"><button class="btn ghost" type="button" id="saverb">Save</button><span class="meta">Covers Apify and the AI models. Every paid call is sized to what is left; about 2.5 cents is kept for the model calls.</span></div></div>
    <div class="field" style="max-width:760px;margin:12px 0"><span class="label">How Facebook, Instagram, Reddit and Quora are collected</span>
      <div class="seg" role="group" aria-label="Collection mode" style="margin-top:6px"><button type="button" data-cmode="lean" aria-pressed="${s.collectionMode !== 'deep'}">Lean: find through Google, pay for on-topic only</button><button type="button" data-cmode="deep" aria-pressed="${s.collectionMode === 'deep'}">Deep: each platform's own keyword search</button></div>
      <span class="meta">Lean finds each platform's posts through one Google search (about $0.02) and spends the rest of the budget only on comments under on-topic posts. Deep pays for every result keyword search returns; on Facebook, Instagram and Reddit about 95% of those were off-topic.</span></div>
    <div class="field" style="max-width:760px;margin:12px 0"><span class="label">Balance of social collection</span>
      <div class="seg" role="group" aria-label="Balance of social collection" style="margin-top:6px"><button type="button" data-bal="equal" aria-pressed="${s.socialBalance !== 'reach'}">Equal share for every platform</button><button type="button" data-bal="reach" aria-pressed="${s.socialBalance === 'reach'}">By platform reach (YouTube half)</button></div>
      <span class="meta">Equal gives Facebook, Instagram, Reddit, Google and Quora the same sample as YouTube, so each platform is read as deeply. Facebook and Instagram include the comments under their most-discussed posts. Figures are still modelled to each platform's real size.</span></div>
    <div class="aprows">${Object.entries(a.platforms).filter(([, p]) => !p.sub && !p.group).map(([id, p]) => `<label class="aprow"><input type="checkbox" data-apify="${id}" ${a.config.enabled[id] ? 'checked' : ''}><span><b>${esc(p.name)}</b> <span class="muted">· ${esc(p.actor)} · about $${p.perResult.toFixed(4)} a result${p.start ? ` + $${p.start} a run` : ''}</span><br><span class="meta">${esc(p.note)}</span></span></label>`).join('')}</div>
    <div style="display:flex;gap:28px;flex-wrap:wrap;margin-top:10px"><div class="field" style="width:220px"><label class="label" for="apper">Posts per platform per run</label><input id="apper" type="number" min="10" max="5000" step="10" value="${a.config.perStory}"></div>
    <div class="field" style="width:220px"><label class="label" for="aprounds">Accuracy rounds a day, per story</label><input id="aprounds" type="number" min="0" max="6" step="1" value="${a.config.accuracyRounds ?? 2}"><span class="meta">Extra paid collection while the social model is under 90%</span></div>
    <div class="field" style="width:220px"><label class="label" for="apcap">Monthly cap (USD)</label><input id="apcap" type="number" min="0" step="1" placeholder="No cap" value="${a.config.monthlyCap ?? ''}"><span class="meta">$${a.spend.toFixed(2)} spent this month${a.config.monthlyCap == null ? ' · no monthly cap' : ''}</span></div></div>
    <p class="meta">At ${a.config.perStory} posts a platform, a story costs about $${Object.entries(a.platforms).filter(([id]) => a.config.enabled[id] && !['meta_ads', 'google_ads'].includes(id)).filter(([, p]) => !p.sub).reduce((t, [, p]) => t + p.start + p.perResult * (p.perPage ? Math.ceil(a.config.perStory / 10) : a.config.perStory), 0).toFixed(2)} on Apify; the desk runs Apify for a tracked narrative at most every two hours. ${a.config.monthlyCap == null ? 'There is no monthly cap; every run is logged with its cost below.' : 'Runs stop at the monthly cap.'}</p>
    <button class="btn ghost" id="saveapify" type="button">Save Apify settings</button>
    ${a.config.monthlyCap != null && a.spend >= a.config.monthlyCap ? `<div class="warn" style="margin-top:12px"><b>The monthly cap of $${a.config.monthlyCap} is reached ($${a.spend.toFixed(2)} spent).</b> Facebook, Instagram, Reddit, Google and Quora collect nothing more this month; YouTube, Bluesky and Mastodon continue.</div>` : ''}
    ${a.runs?.length ? `<details class="cov" style="margin-top:12px"><summary>Recent Apify runs and their cost (${a.runs.length})</summary><div class="tbl">${a.runs.map((r) => `<div class="covrow"><div class="top"><span class="name">${esc(r.actor)}</span><span class="meta">${ago(r.at)}</span></div><span>${indian(r.items)} items · $${r.spent.toFixed(3)} · ${esc(String(r.status || '').toLowerCase())}</span></div>`).join('')}</div></details>` : ''}</div>`;
}
async function settings() {
  const [s, c] = await Promise.all([api('/api/settings'), api('/api/costs')]);
  const NAMES = { openrouter_key: 'OpenRouter API key', anthropic_key: 'Anthropic API key', youtube_api_key: 'YouTube Data API key', x_bearer_token: 'X API bearer token', reddit_client_id: 'Reddit client ID', reddit_client_secret: 'Reddit client secret', bluesky_handle: 'Bluesky handle (e.g. name.bsky.social)', bluesky_app_password: 'Bluesky app password (xxxx-xxxx-xxxx-xxxx)', telegram_api_id: 'Telegram API ID', telegram_api_hash: 'Telegram API hash', meta_ppca_token: 'Meta Page Public Content Access token', meta_ig_token: 'Instagram Graph token', whatsapp_tipline: 'WhatsApp tip line number', windsor_api_key: 'Windsor.ai API key (Search Console, GA4, pages and reviews already connected there)' };
  const th = store.get('theme', 'auto');
  main.innerHTML = html`<div class="wide mast">
    <div class="date"><span class="label">Settings</span><span class="label">${s.llm ? 'Model path on' : 'Extractive mode'}</span></div>
    ${raw(section(0, 'Edition', `<div class="seg" role="group" aria-label="Edition">${['auto', 'light', 'dark'].map((t) => `<button type="button" data-theme="${t}" aria-pressed="${th === t}">${t === 'auto' ? 'Follow the device' : t === 'light' ? 'Light' : 'Dark'}</button>`).join('')}</div><div id="bgwork" style="margin-top:16px;max-width:760px"></div>`))}
    ${raw(section(1, 'Access and keys', `<p class="meta" style="margin-top:-4px;max-width:720px">Keys are stored on this machine only, and read in this order: this app, then the shared fourdm store, then the environment. A saved key proves nothing until it is tested. Without a model key, lenses are written extractively from the sources’ own sentences and every check still runs.</p>
      ${ytBlock(s)}
      ${apifyBlock(s)}
      <p class="meta" style="max-width:720px">The brand’s own pages, apps and marketplace listings are connected on the <a href="#/connections">Connections</a> page.</p>
      <div style="margin:18px 0 6px;border-top:1px solid var(--ink);padding-top:12px"><span class="h3">Windsor.ai accounts</span><p class="meta" style="max-width:720px">Add one key per Windsor account. Each client account you import on <a href="#/connections">Connections</a> remembers its key, and every read checks that key still holds it.</p><div id="wskeys-settings"></div></div>
      ${s.creds.filter((k) => !k.name.startsWith('youtube_') && k.name !== 'apify_token' && k.name !== 'windsor_api_key' && !(s.connectCreds || []).includes(k.name)).map((k) => `<div class="credrow"><span><b>${esc(NAMES[k.name] || k.name)}</b><br><code class="muted">${esc(k.name)}</code></span><input type="password" data-cred="${k.name}" placeholder="${k.set ? 'Set' + (k.local ? ' here' : ' (shared store)') + ' · paste to replace' : 'Not set'}" autocomplete="off" aria-label="${esc(NAMES[k.name] || k.name)}"><button class="btn ghost" type="button" data-save="${k.name}">Save</button><button class="btn link" type="button" data-test="${k.name}" ${k.set ? '' : 'disabled'}>Test</button></div>`).join('')}
      <div class="field" style="max-width:320px"><label class="label" for="xcap">X monthly read cap (fixed budget)</label><input id="xcap" type="number" min="0" step="1000" value="${s.xCap}"><span class="meta">${indian(s.xUsed)} reads used this month · $0.005 per read</span></div><button class="btn ghost" id="savecap" type="button">Save cap</button>`))}
    ${raw(section(2, 'Crawl allocation', `<p class="meta" style="max-width:720px;margin-top:-4px">How a story’s crawl budget is split across source categories. Shares are rescaled to 100%. Budget per story: ${Object.entries(s.crawl.budget).map(([t, n]) => `${t} ${n} pages in ${s.crawl.window[t]} s`).join(' · ')}.</p><div class="sharegrid">${s.crawl.categories.map((c) => `<div class="field"><label class="label" for="sh-${c.id}">${esc(c.name)}</label><input id="sh-${c.id}" data-share="${c.id}" type="number" min="0" max="100" step="1" value="${Math.round(100 * s.crawl.shares[c.id])}"></div>`).join('')}</div><button class="btn ghost" id="saveshares" type="button">Save shares</button>`))}
    ${raw(section(2, 'Geography reporting floor', `<p class="meta" style="max-width:720px;margin-top:-4px">The smallest number of items a place needs before it is shown on its own; smaller places roll up to the parent level. “From” describes people, so its floor cannot go below 20.</p><div style="display:flex;gap:28px;flex-wrap:wrap"><div class="field" style="width:220px"><label class="label" for="gma">“About” floor (reports)</label><input id="gma" type="number" min="1" max="500" value="${s.geoMinAbout}"></div><div class="field" style="width:220px"><label class="label" for="gmf">“From” floor (posts)</label><input id="gmf" type="number" min="20" max="500" value="${s.geoMinFrom}"></div></div><button class="btn ghost" id="savegeo" type="button">Save floors</button>`))}
    ${raw(section(3, 'Model routing', `<div class="kv" style="max-width:720px">${Object.entries(s.models).map(([role, m]) => `<span>${esc({ writer: 'Extraction and lens writing', checker: 'Classification and second opinion', alt: 'Alternative family', escalate: 'Escalation' }[role] || role)}</span><span>${esc(m.name)} · $${m.in} / $${m.out} per M</span>`).join('')}</div><p class="meta" style="margin-top:10px">Temperature 0, fixed providers with fallbacks off, schema-locked output with one retry. Per-run ceiling $0.005.</p>`))}
    ${raw(section(4, 'Cost ledger, last 30 days', `<div class="kv" style="max-width:720px"><span>Runs</span><span>${indian(c.totals.runs)}</span><span>Model spend</span><span>${usd(c.totals.cost)}</span><span>Tokens in / out</span><span>${indian(c.totals.tin)} / ${indian(c.totals.tout)}</span>${c.byKind.map((k) => `<span>${esc(k.k)} runs</span><span>${indian(k.n)} · ${usd(k.cost)} · ${k.ms ? (k.ms / 1000).toFixed(1) + ' s avg' : ''}</span>`).join('')}</div>
      ${c.ledger ? `<div class="label" style="margin:16px 0 6px">Every model call, Apify run and YouTube unit, by kind</div><div class="kv" style="max-width:720px">${c.ledger.byKind.map((k) => `<span>${esc(k.kind)}</span><span>${usd(k.cost || 0)} spent${k.saved ? ` · ${usd(k.saved)} saved by re-use` : ''} · ${indian(k.n)} calls</span>`).join('') || '<span>Nothing recorded yet</span><span></span>'}</div>
      <div class="label" style="margin:16px 0 6px">By stage</div><div class="kv" style="max-width:720px">${c.ledger.byStage.map((r) => `<span>${esc(r.stage)} · ${esc(r.kind)}</span><span>${usd(r.cost || 0)}${r.saved ? ` · saved ${usd(r.saved)}` : ''}</span>`).join('')}</div>
      <div class="label" style="margin:16px 0 6px">By story</div><div class="kv" style="max-width:720px">${c.ledger.stories.map((r) => `<span>${esc(r.title || r.story_id)}</span><span>${usd(r.cost || 0)}${r.saved ? ` · saved ${usd(r.saved)}` : ''}</span>`).join('')}</div>` : ''}`))}</div>`;
  api('/api/presence').then((p) => { const el = $('#bgwork'); if (!el) return;
    el.innerHTML = `<span class="label">Background work</span><p class="meta">Crawling, scraping, account collection and refreshes run only while this app is open in a browser tab, and stop when the last tab closes. Opening it again runs whatever fell due. Runs you start yourself finish even if you close the tab.</p><div class="kv">${p.jobs.map((j) => `<span>${esc(j.name)} <span class="muted">· every ${j.everyMin} min</span></span><span>${j.running ? 'running now' : j.lastRun ? 'last ran ' + ago(j.lastRun) : 'not run yet'}${j.error ? ` <span class="warn" style="display:inline">${esc(j.error)}</span>` : ''}</span>`).join('')}</div>`; }).catch(() => {});
  const wsBox = $('#wskeys-settings'); const wsDraw = () => windsorKeys(wsBox, wsDraw); if (wsBox) { wsBox.innerHTML = '<p class="meta">Reading your Windsor keys…</p>'; wsDraw(); }
  $$('[data-theme]').forEach((b) => b.onclick = () => { const t = b.dataset.theme; store.set('theme', t); if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; settings(); });
  $$('[data-save]').forEach((b) => b.onclick = async () => { const inp = $(`[data-cred="${b.dataset.save}"]`); await api('/api/settings', { method: 'POST', body: { name: b.dataset.save, value: inp.value } }); toast(inp.value ? 'Saved. Test it to confirm it authenticates.' : 'Cleared.'); settings(); });
  $$('[data-test]').forEach((b) => b.onclick = async () => { b.textContent = 'Testing…'; const r = await api('/api/settings/test', { method: 'POST', body: { name: b.dataset.test } }); b.textContent = r.ok ? 'Authenticated' : r.ok === false ? 'Rejected' : 'Saved'; b.className = 'btn link ' + (r.ok ? 'ok' : r.ok === false ? 'bad' : ''); toast(r.message); });
  $('#saveredir').onclick = async () => { try { await api('/api/settings', { method: 'POST', body: { youtubeRedirect: $('#ytredir').value } }); toast('Redirect URI saved. Press Connect with Google again.'); settings(); } catch (e) { toast(e.message); } };
  $('#ytdisc')?.addEventListener('click', async () => { await api('/api/youtube/disconnect', { method: 'POST' }); toast('YouTube disconnected.'); settings(); });
  const yt = new URLSearchParams(location.hash.split('?')[1] || '').get('yt');
  if (yt) { toast(yt === 'connected' ? 'YouTube connected. Comments will be collected on the next story.' : 'YouTube: ' + yt); history.replaceState(null, '', '#/settings'); }
  $('#saverb').onclick = async () => { const v = $('#runbudget').value; await api('/api/settings', { method: 'POST', body: { runBudget: v === '' ? null : +v } }); toast(v === '' ? 'No per-run budget.' : `Each run now stays within $${(+v).toFixed(2)}.`); settings(); };
  $$('[data-cmode]').forEach((b) => b.onclick = async () => { await api('/api/settings', { method: 'POST', body: { collectionMode: b.dataset.cmode } }); toast(b.dataset.cmode === 'lean' ? 'Lean collection: Google first, then on-topic comments only.' : 'Deep collection: each platform\'s own keyword search.'); settings(); });
  $$('[data-bal]').forEach((b) => b.onclick = async () => { await api('/api/settings', { method: 'POST', body: { socialBalance: b.dataset.bal } }); toast(b.dataset.bal === 'equal' ? 'Every platform now gets an equal share of the sample.' : 'Collection follows platform reach.'); settings(); });
  $('#saveapify').onclick = async () => { await api('/api/settings', { method: 'POST', body: { apify: { enabled: Object.fromEntries($$('[data-apify]').map((i) => [i.dataset.apify, i.checked])), perStory: +$('#apper').value, monthlyCap: $('#apcap').value === '' ? null : +$('#apcap').value, accuracyRounds: +$('#aprounds').value } } }); toast('Apify settings saved.'); settings(); };
  $('#saveshares').onclick = async () => { await api('/api/settings', { method: 'POST', body: { crawlShares: Object.fromEntries($$('[data-share]').map((i) => [i.dataset.share, +i.value])) } }); toast('Crawl shares saved.'); settings(); };
  $('#savegeo').onclick = async () => { await api('/api/settings', { method: 'POST', body: { geoMinAbout: +$('#gma').value, geoMinFrom: +$('#gmf').value } }); toast('Geography floors saved.'); settings(); };
  $('#savecap').onclick = async () => { await api('/api/settings', { method: 'POST', body: { xCap: +$('#xcap').value } }); toast('X read cap saved.'); };
}

// ---------- Connections: the brand's own accounts and review listings (a Settings page: platforms are named here)
const CONN_CRED = { meta_app_id: 'Meta app ID', meta_app_secret: 'Meta app secret', linkedin_client_id: 'LinkedIn client ID', linkedin_client_secret: 'LinkedIn client secret', x_client_id: 'X OAuth 2.0 client ID', x_client_secret: 'X OAuth 2.0 client secret (optional for a public client)', asc_issuer_id: 'App Store Connect issuer ID', asc_key_id: 'App Store Connect key ID', asc_private_key: 'Private key (contents of the .p8 file)' };
const ITEM_NAME = { post: ['post', 'posts'], comment: ['comment', 'comments'], mention: ['mention', 'mentions'], review: ['review', 'reviews'], dm: ['message', 'messages'] };
const MKT_PRICE = { amazon: 0.0009, flipkart: 0.002, nykaa: 0.00243 };
// What an account brought in through Windsor reads (Windsor passes less than each platform's own login).
const WINDSOR_READS = { facebook: 'Page posts and top-level comments (Windsor does not say who wrote a comment, so reply threads, where the Page answers, are left out)', instagram: 'Posts and the comments on them, without the account’s own replies',
  linkedin: 'Company posts with likes, comments and shares', youtube: 'The channel’s videos with views and likes (Windsor passes no comment text)', gbp: 'Reviews, stars and whether the owner replied', gsc: 'Searches for the brand’s name a day, read for each scorecard’s window', ga4: 'Sessions a day and the sites that sent them, read for each scorecard’s window' };
const METRIC = ['gsc', 'ga4'];
// Windsor.ai keys: several Windsor accounts (one per agency unit or client), each named. Used on Settings and Connections.
async function windsorKeys(box, after = () => {}) {
  let w; try { w = await api('/api/settings/windsor'); } catch (e) { box.innerHTML = `<p class="warn">${esc(e.message)}</p>`; return null; }
  const count = (x) => (x.connectors || []).reduce((a, c) => a + c.accounts.length, 0);
  box.innerHTML = (w.workspaces || []).map((x) => `<div class="credrow" data-ws="${x.id}"><span><b>${esc(x.label)}</b><br><span class="muted">key ${esc(x.masked)} · ${x.error ? `<span class="warn" style="display:inline">${esc(x.error)}</span>` : `${indian(count(x))} client accounts`}</span></span>
      <input data-wslabel="${x.id}" value="${esc(x.label)}" aria-label="Name for this Windsor account" style="width:180px"><input type="password" data-wskey="${x.id}" placeholder="Paste to replace the key" autocomplete="off" aria-label="Replace key for ${esc(x.label)}">
      <span style="display:flex;gap:6px"><button class="btn ghost" type="button" data-wssave="${x.id}">Save</button>${x.id === 'main' && !x.local ? '' : `<button class="btn link" type="button" data-wsdel="${x.id}">Remove</button>`}</span></div>`).join('')
    + `<div class="credrow"><span><b>Add a Windsor account</b><br><span class="muted">Each key opens the client accounts connected on that Windsor account</span></span><input id="ws-new-label" placeholder="Name, e.g. 4DM main or Komaki’s own" style="width:220px" aria-label="Name for the new Windsor account"><input type="password" id="ws-new-key" placeholder="API key from onboard.windsor.ai" autocomplete="off" aria-label="New Windsor API key"><button class="btn" type="button" id="ws-add">Add</button></div>`;
  $$('[data-wssave]', box).forEach((b) => b.onclick = async () => { const id = b.dataset.wssave;
    try { await api('/api/settings/windsor/keys/' + id, { method: 'PUT', body: { label: $(`[data-wslabel="${id}"]`, box).value, key: $(`[data-wskey="${id}"]`, box).value } }); toast('Saved.'); after(); } catch (e) { toast(e.message); } });
  $$('[data-wsdel]', box).forEach((b) => b.onclick = async () => { const x = w.workspaces.find((y) => y.id === b.dataset.wsdel);
    if (!confirm(`Remove the key for “${x.label}”? Accounts imported through it stay; each is looked up in your other Windsor keys on its next read, and marked if none holds it.`)) return;
    try { const r = await api('/api/settings/windsor/keys/' + x.id, { method: 'DELETE' }); toast(`Key removed.${r.using ? ` ${r.using} account${r.using === 1 ? '' : 's'} will be looked up in your other Windsor keys.` : ''}`); after(); } catch (e) { toast(e.message); } });
  $('#ws-add', box).onclick = async (ev) => { ev.target.disabled = true; ev.target.textContent = 'Checking…';
    try { const r = await api('/api/settings/windsor/keys', { method: 'POST', body: { label: $('#ws-new-label', box).value, key: $('#ws-new-key', box).value } }); toast(`Added. ${indian(r.accounts)} client accounts found on it.`); after(); }
    catch (e) { ev.target.disabled = false; ev.target.textContent = 'Add'; toast(e.message); } };
  return w;
}
// The Windsor.ai section of Connections: the keys, then every client account under each, picked by brand in one step.
async function windsorSection(box) {
  box.innerHTML = '<p class="meta">Reading the accounts on your Windsor keys…</p>';
  const intro = '<p class="meta" style="max-width:760px">Public collection stays the base: every scorecard and story still scrapes public posts and comments as before. Windsor adds the brand’s own data on top: Facebook and Instagram pages with their comments, LinkedIn pages, YouTube, Google Business Profile reviews, Search Console and GA4, with no developer apps or sign-ins. When a post was also scraped publicly, the two are merged into one. Each key holds several clients, so nothing is read until you tick an account; each account remembers which key it came from, and every read checks that key still holds it, finding it under another key if it moved.</p>';
  box.innerHTML = intro + '<div id="wskeys"></div><div id="wspick"></div>';
  const w = await windsorKeys($('#wskeys', box), () => windsorSection(box));
  if (!w?.ready) return;
  const label = Object.fromEntries(w.workspaces.map((x) => [x.id, x.label]));
  const row = (ws, c, a) => `<label class="aprow" data-wrow data-name="${esc((a.name + ' ' + a.guess).toLowerCase())}"><input type="checkbox" data-wpick data-ws="${esc(ws.id)}" data-c="${esc(c.connector)}" data-id="${esc(a.id)}" data-n="${esc(a.name)}" ${a.added ? 'disabled' : ''}>
    <span style="flex:1;min-width:0"><b style="overflow-wrap:anywhere">${esc(a.name)}</b>${a.added ? ` <span class="cs covered">added · ${esc(a.added.brand)}${a.added.ws !== ws.id ? ' · read through ' + esc(label[a.added.ws] || 'another key') : ''}</span>` : ''}</span>
    ${a.added ? '' : `<input data-wbrand="${esc(ws.id)}|${esc(c.connector)}|${esc(a.id)}" value="${esc(a.guess)}" style="width:190px" aria-label="Brand for ${esc(a.name)}">`}</label>`;
  const usable = w.workspaces.filter((x) => !x.error);
  const pick = $('#wspick', box);
  pick.innerHTML = `<div class="field" style="max-width:760px;margin-top:16px"><label class="label" for="w-brand">Brand</label><div style="display:flex;gap:10px;flex-wrap:wrap"><input id="w-brand" placeholder="Type a brand to tick its accounts, e.g. Komaki" style="flex:1;min-width:220px"><button class="btn" type="button" data-wadd>Add ticked accounts</button><button class="btn link" type="button" data-wfresh>Refresh lists</button></div><span class="meta" id="w-note"></span></div>`
    + usable.map((x) => { const on = (x.connectors || []).filter((c) => c.connected && c.accounts.length);
      return `<details ${usable.length === 1 ? 'open' : ''} style="margin-top:14px" data-wsgroup><summary class="h3" style="cursor:pointer">${esc(x.label)} <span class="meta">· ${indian(on.reduce((a, c) => a + c.accounts.length, 0))} accounts</span></summary>`
        + on.map((c) => `<div style="margin-top:10px"><span class="label">${esc(c.label)} · ${c.accounts.length}</span><div class="aprows">${c.accounts.map((a) => row(x, c, a)).join('')}</div></div>`).join('')
        + ((x.connectors || []).some((c) => !c.connected) ? `<p class="meta" style="margin-top:8px">Not connected on this Windsor account: ${(x.connectors || []).filter((c) => !c.connected).map((c) => c.connectUrl ? `<a href="${esc(c.connectUrl)}" target="_blank" rel="noopener">${esc(c.label)}</a>` : esc(c.label)).join(', ')}.</p>` : '') + '</details>'; }).join('');
  $('#w-brand').oninput = () => { const t = $('#w-brand').value.trim().toLowerCase(); let n = 0; const seen = new Set();
    $$('[data-wrow]', pick).forEach((r) => { const cb = r.querySelector('[data-wpick]'); if (cb.disabled) return;
      // The same client account under two keys is ticked once, under the first key that holds it.
      const k = cb.dataset.c + '|' + cb.dataset.id; const hit = t.length >= 3 && r.dataset.name.includes(t) && !seen.has(k); cb.checked = hit;
      if (hit) { seen.add(k); n++; r.querySelector('[data-wbrand]').value = $('#w-brand').value.trim(); r.closest('details').open = true; } });
    $('#w-note').textContent = t.length >= 3 ? `${n} account${n === 1 ? '' : 's'} ticked for “${$('#w-brand').value.trim()}”. Check the ticks, then add.` : ''; };
  $('[data-wfresh]').onclick = () => { api('/api/settings/windsor?fresh=1').finally(() => windsorSection(box)); };
  $('[data-wadd]').onclick = async (ev) => {
    const picks = $$('[data-wpick]:checked', pick).map((cb) => ({ ws: cb.dataset.ws, connector: cb.dataset.c, id: cb.dataset.id, name: cb.dataset.n, brand: $(`[data-wbrand="${cb.dataset.ws}|${cb.dataset.c}|${cb.dataset.id}"]`, pick)?.value || cb.dataset.n }));
    if (!picks.length) return toast('Tick at least one account.');
    ev.target.disabled = true; try { const r = await api('/api/settings/windsor/import', { method: 'POST', body: { picks } }); toast(`${r.added} account${r.added === 1 ? '' : 's'} added. Pages and reviews are being read now.`); connections(); } catch (e) { ev.target.disabled = false; toast(e.message); } };
}

async function connections() {
  const d = await api('/api/settings/connections');
  const conns = (p) => d.connections.filter((c) => c.provider === p);
  const credRows = (p) => p.creds.filter((k) => !k.name.startsWith('youtube_')).map((k) => `<div class="credrow"><span><b>${esc(CONN_CRED[k.name] || k.name)}</b><br><code class="muted">${esc(k.name)}</code></span>${k.name === 'asc_private_key' ? `<textarea data-cred="${k.name}" rows="3" placeholder="${k.set ? 'Set · paste to replace' : '-----BEGIN PRIVATE KEY----- …'}" aria-label="${esc(CONN_CRED[k.name])}"></textarea>` : `<input type="password" data-cred="${k.name}" placeholder="${k.set ? 'Set · paste to replace' : 'Not set'}" autocomplete="off" aria-label="${esc(CONN_CRED[k.name] || k.name)}">`}<button class="btn ghost" type="button" data-save="${k.name}">Save</button><span></span></div>`).join('');
  const grants = (p) => d.grants.filter((g) => g.provider === p.id).map((g) => `<div class="covrow"><div class="top"><span class="name">Signed in as ${esc(g.label)}</span><span class="cs ${g.status === 'active' ? 'covered' : 'notcovered'}">${esc(g.status)}</span></div><span class="muted">${esc(g.scopes.split(' ').map((s) => s.replace(/^https:\/\/www\.googleapis\.com\/auth\//, '')).join(', '))}${g.expires ? ' · token renews ' + (g.expires > Date.now() ? 'by ' + fWhen(g.expires) : 'at next use') : ''}</span><span><button class="btn link" type="button" data-ungrant="${g.id}">Disconnect</button></span></div>`).join('');
  const signIn = (p) => {
    if (p.key) return `<div class="field" style="max-width:640px;margin-top:10px"><label class="label" for="asc-add">Add an app by bundle ID or Apple ID</label><div style="display:flex;gap:10px;flex-wrap:wrap"><input id="asc-add" placeholder="com.brand.app" style="flex:1;min-width:220px"><input id="asc-brand" placeholder="Brand (optional)" style="width:200px"><button class="btn ghost" type="button" data-add="appstore" ${p.ready ? '' : 'disabled'}>Add app</button><button class="btn link" type="button" data-ctest="apple" ${p.ready ? '' : 'disabled'}>Test key</button></div></div>`;
    const opts = p.id === 'google' ? `<label class="aprow"><input type="checkbox" data-gopt="gbp" checked><span><b>Business Profile locations</b> <span class="muted">· reviews and stars of every location this Google account manages</span></span></label><label class="aprow"><input type="checkbox" data-gopt="play"><span><b>Play Console apps</b> <span class="muted">· reviews of the apps this account can see in Play Console</span></span></label>`
      : p.messages ? `<label class="aprow"><input type="checkbox" data-msgs="${p.id}"><span><b>Include messages</b> <span class="muted">· ${p.id === 'meta' ? 'Messenger and Instagram conversations' : 'direct messages'} with the brand. Only what customers wrote is read, names are never kept, and messages never appear word for word in reports or exports.</span></span></label>` : '';
    return `<div class="aprows">${opts}</div><div class="btnrow" style="margin-top:10px"><button class="btn" type="button" data-signin="${p.id}" ${p.ready ? '' : 'disabled'}>Sign in with ${esc(p.id === 'meta' ? 'Facebook' : p.id === 'google' ? 'Google' : p.id === 'x' ? 'X' : 'LinkedIn')}</button>${p.id === 'meta' ? `<button class="btn link" type="button" data-ctest="meta" ${p.ready ? '' : 'disabled'}>Test app ID and secret</button>` : ''}${p.ready ? '' : '<span class="meta">Save the app credentials first.</span>'}</div>`;
  };
  const provider = (p) => { const n = conns(p.id).length;
    return `<div style="margin:22px 0 8px;border-top:1px solid var(--ink);padding-top:14px"><div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap"><span class="h3">${esc(p.name)}</span><span class="cs ${n ? 'covered' : p.ready ? 'partial' : 'notcovered'}">${n ? `${n} account${n === 1 ? '' : 's'}` : p.ready ? 'ready to sign in' : 'app credentials needed'}</span></div>
      <p class="meta" style="max-width:760px">${esc(p.setup)}</p>
      ${p.id === 'google' ? `<p class="meta">Google OAuth client: ${p.creds.every((k) => k.set) ? 'set (shared with YouTube)' : 'not set; add it under YouTube on the <a href="#/settings">Settings</a> page'}.</p>` : credRows(p)}
      ${p.redirect ? `<div class="field" style="max-width:760px;margin:10px 0"><span class="label">Redirect URI to register with ${esc(p.name.split(' (')[0])}</span><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><code style="overflow-wrap:anywhere;min-width:0">${esc(p.redirect)}</code>${p.id === 'google' ? '<span class="meta">(the one set for YouTube)</span>' : `<input data-redir="${p.id}" placeholder="Change it (leave blank for the default)" style="flex:1;min-width:220px"><button class="btn link" type="button" data-saveredir="${p.id}">Save</button>`}</div></div>` : ''}
      ${signIn(p)}${grants(p)}</div>`; };
  const counts = (c) => METRIC.includes(c.kind) ? 'read when a scorecard runs' : Object.entries(c.counts).filter(([k]) => k !== '_last').map(([k, n]) => `${indian(n)} ${ITEM_NAME[k]?.[n === 1 ? 0 : 1] || k}`).join(' · ') || 'nothing collected yet';
  const acct = (c) => { const K = d.kinds[c.kind] || {}; const paidK = !!MKT_PRICE[c.kind]; const viaW = c.provider === 'windsor'; const metric = METRIC.includes(c.kind);
    return `<div class="covrow" data-conn="${c.id}"><div class="top"><span class="name">${esc(c.name)}</span><span class="cs ${c.status === 'active' ? (c.last_error ? 'partial' : 'covered') : 'notcovered'}">${esc(c.status !== 'active' ? c.status : metric ? 'linked' : c.last_sync ? 'collected ' + ago(c.last_sync) : 'waiting for first collection')}</span></div>
      <span class="muted">${esc(K.name || c.kind)}${viaW ? ' · through Windsor.ai (' + esc((d.windsor || []).find((x) => x.id === (c.options.ws || 'main'))?.label || 'key removed') + ')' : ''} · ${esc(viaW ? WINDSOR_READS[c.kind] || '' : K.reads || '')}</span><span>${esc(counts(c))}</span>${c.last_error ? `<span class="warn" style="margin:4px 0">${esc(c.last_error)}</span>` : ''}
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:6px"><label class="meta" for="br-${c.id}">Brand</label><input id="br-${c.id}" data-brand="${c.id}" value="${esc(c.brand || '')}" style="width:220px" aria-label="Brand this account belongs to">
        ${['facebook', 'instagram', 'x'].includes(c.kind) && !viaW ? `<label class="meta"><input type="checkbox" data-copt="messages" data-id="${c.id}" ${c.options.messages ? 'checked' : ''}> messages</label>` : ''}
        ${metric ? '' : paidK ? `<label class="meta"><input type="checkbox" data-copt="auto" data-id="${c.id}" ${c.options.auto ? 'checked' : ''}> collect daily (about ${money(MKT_PRICE[c.kind] * (c.options.max || 100))} a day)</label>` : `<label class="meta"><input type="checkbox" data-copt="paused" data-id="${c.id}" ${c.options.paused ? 'checked' : ''}> paused</label>`}
        ${metric ? `<button class="btn ghost" type="button" data-sync="${c.id}">Check last 7 days</button>` : `<button class="btn ghost" type="button" data-sync="${c.id}">${paidK ? `Collect now (about ${money(MKT_PRICE[c.kind] * (c.options.max || 100))})` : 'Collect now'}</button>`}<button class="btn link" type="button" data-unconn="${c.id}">Remove</button></div></div>`; };
  const msg = new URLSearchParams(location.hash.split('?')[1] || '').get('c');
  main.innerHTML = html`<div class="wide mast">
    <div class="date"><span class="label">Settings · Connections</span><span class="label">${d.connections.length} account${d.connections.length === 1 ? '' : 's'} connected</span></div>
    <p class="lede" style="max-width:760px">The brand’s own pages, profiles, apps and listings. The brand signs in through each platform’s official login in their own browser; no password passes through this app, and only the tokens the platform returns are kept, on this machine. A scorecard reads every account whose brand matches its subject: own posts, the comments on them, tags and mentions, messages where allowed, and reviews with their stars.</p>
    ${raw(section(0, 'Windsor.ai · every account in one step', '<div id="windsorbox"></div>'))}
    ${raw(section(1, 'Connected accounts', d.connections.length ? d.connections.map(acct).join('') : '<p class="empty">Nothing connected yet. Pick accounts from Windsor above, sign in below, or add a channel, app or listing by hand.</p>'))}
    ${raw(section(2, 'Sign in', d.providers.map(provider).join('')))}
    ${raw(section(3, 'Add by hand', `<div class="field" style="max-width:760px"><label class="label" for="yt-add">YouTube channel (handle, channel ID or link)</label><div style="display:flex;gap:10px;flex-wrap:wrap"><input id="yt-add" placeholder="@brand" style="flex:1;min-width:220px"><input id="yt-brand" placeholder="Brand (optional)" style="width:200px"><button class="btn ghost" type="button" data-add="youtube">Add channel</button></div><span class="meta">Read with the YouTube access set in Settings: recent videos and their comments, about 15 units of the daily quota an hour.</span></div>
      <div class="field" style="max-width:760px;margin-top:16px"><label class="label" for="play-add">Google Play app (package name or Play Store link)</label><div style="display:flex;gap:10px;flex-wrap:wrap"><input id="play-add" placeholder="com.brand.app" style="flex:1;min-width:220px"><input id="play-brand" placeholder="Brand (optional)" style="width:200px"><button class="btn ghost" type="button" data-add="play">Add app</button></div><span class="meta">Needs a Google sign-in with “Play Console apps” ticked, by someone who can see the app in Play Console.</span></div>
      <div style="margin-top:22px;border-top:1px solid var(--ink);padding-top:14px"><span class="h3">Marketplace reviews · Amazon India, Flipkart, Nykaa</span>
        <div class="warn"><b>Third-party collection.</b> These marketplaces offer no review API to brands, and their terms forbid scraping. Reviews are collected through Apify, billed to your Apify account per review, within its monthly cap. Use it for your own listings, knowing that risk.</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end"><div class="field" style="width:160px"><label class="label" for="mk-kind">Marketplace</label><select id="mk-kind"><option value="amazon">Amazon India</option><option value="flipkart">Flipkart</option><option value="nykaa">Nykaa</option></select></div>
          <div class="field" style="width:200px"><label class="label" for="mk-brand">Brand</label><input id="mk-brand" placeholder="Brand name"></div><div class="field" style="width:150px"><label class="label" for="mk-max">Reviews a collection</label><input id="mk-max" type="number" min="10" max="2000" value="100"></div></div>
        <div class="field" style="max-width:760px"><label class="label" for="mk-products">Product links (Amazon: links or ASINs; Nykaa: links or product IDs), one per line</label><textarea id="mk-products" rows="4" placeholder="https://www.amazon.in/dp/B0XXXXXXXX"></textarea><span class="meta" id="mk-cost"></span></div>
        <label class="aprow"><input type="checkbox" id="mk-auto"><span><b>Collect daily</b> <span class="muted">· otherwise only when you press Collect now, or when a scorecard for this brand runs</span></span></label>
        <button class="btn ghost" type="button" data-add="market">Add listings</button></div>`))}</div>`;
  if (msg) { toast(msg); history.replaceState(null, '', '#/connections'); }
  windsorSection($('#windsorbox'));
  const mkCost = () => { const p = MKT_PRICE[$('#mk-kind').value]; $('#mk-cost').textContent = `About ${money(p * (+$('#mk-max').value || 100))} each collection (${money(p)} a review).`; };
  $('#mk-kind').onchange = mkCost; $('#mk-max').oninput = mkCost; mkCost();
  $$('[data-save]').forEach((b) => b.onclick = async () => { const inp = $(`[data-cred="${b.dataset.save}"]`); await api('/api/settings', { method: 'POST', body: { name: b.dataset.save, value: inp.value } }); toast(inp.value ? 'Saved.' : 'Cleared.'); connections(); });
  $$('[data-saveredir]').forEach((b) => b.onclick = async () => { try { await api('/api/settings/connections/redirect', { method: 'POST', body: { provider: b.dataset.saveredir, uri: $(`[data-redir="${b.dataset.saveredir}"]`).value } }); toast('Redirect URI saved.'); connections(); } catch (e) { toast(e.message); } });
  $$('[data-ctest]').forEach((b) => b.onclick = async () => { b.textContent = 'Testing…'; const r = await api('/api/settings/connections/test', { method: 'POST', body: { provider: b.dataset.ctest } }); b.textContent = r.ok ? 'Authenticated' : r.ok === false ? 'Rejected' : 'Test'; b.className = 'btn link ' + (r.ok ? 'ok' : r.ok === false ? 'bad' : ''); toast(r.message); });
  $$('[data-signin]').forEach((b) => b.onclick = () => { const p = b.dataset.signin; const o = new URLSearchParams();
    if ($(`[data-msgs="${p}"]`)?.checked) o.set('messages', '1');
    if (p === 'google') { o.set('gbp', $('[data-gopt="gbp"]').checked ? '1' : '0'); o.set('play', $('[data-gopt="play"]').checked ? '1' : '0'); }
    location.href = `/oauth/${p}/start?${o}`; });
  $$('[data-ungrant]').forEach((b) => b.onclick = async () => { if (!confirm('Disconnect this sign-in? Its accounts stop collecting and its tokens are deleted; what was already collected is kept.')) return; await api('/api/settings/grants/' + b.dataset.ungrant, { method: 'DELETE' }); toast('Disconnected.'); connections(); });
  $$('[data-add]').forEach((b) => b.onclick = async () => {
    const k = b.dataset.add; b.disabled = true;
    const body = k === 'market' ? { kind: $('#mk-kind').value, value: $('#mk-products').value, brand: $('#mk-brand').value, options: { max: +$('#mk-max').value, auto: $('#mk-auto').checked } }
      : { kind: k, value: $(`#${k === 'appstore' ? 'asc' : k === 'youtube' ? 'yt' : 'play'}-add`).value, brand: $(`#${k === 'appstore' ? 'asc' : k === 'youtube' ? 'yt' : 'play'}-brand`).value };
    try { await api('/api/settings/connections', { method: 'POST', body }); toast(k === 'market' ? 'Listings added. Press Collect now to read their reviews.' : 'Added. Collecting now.'); connections(); } catch (e) { b.disabled = false; toast(e.message); }
  });
  $$('[data-brand]').forEach((i) => i.onchange = async () => { await api('/api/settings/connections/' + i.dataset.brand, { method: 'PUT', body: { brand: i.value } }); toast('Brand saved. Scorecards for “' + i.value + '” will read this account.'); });
  $$('[data-copt]').forEach((i) => i.onchange = async () => { await api('/api/settings/connections/' + i.dataset.id, { method: 'PUT', body: { options: { [i.dataset.copt]: i.checked } } }); toast(i.dataset.copt === 'messages' && i.checked ? 'Messages will be read if this sign-in allowed them; if not, sign in again with “Include messages” ticked.' : 'Saved.'); });
  $$('[data-sync]').forEach((b) => b.onclick = async () => { b.disabled = true; b.textContent = 'Collecting…'; const r = await api(`/api/settings/connections/${b.dataset.sync}/sync`, { method: 'POST' }); toast(r.error ? 'Collection failed: ' + r.error : r.check ? r.note : `${indian(r.added)} new item${r.added === 1 ? '' : 's'} (${indian(r.read)} read).${r.note ? ' ' + r.note : ''}`); connections(); });
  $$('[data-unconn]').forEach((b) => b.onclick = async () => { const c = d.connections.find((x) => x.id === b.dataset.unconn);
    if (!(await confirmDelete([`${c.name} · ${counts(c)}`], { one: 'account', many: 'accounts', what: () => 'Everything collected from it is removed and cannot be recovered. Scorecards already built keep their own copy of its mentions until they are refreshed.' }))) return;
    await api('/api/settings/connections/' + c.id, { method: 'DELETE' }); toast('Account removed.'); connections(); });
}

// Presence: background crawling, collection and refreshes run only while the app is open in some tab.
// Each tab says it is here every 30 seconds, and says goodbye when it closes.
const TAB = (() => { try { return sessionStorage.tab ||= Math.random().toString(36).slice(2, 10); } catch { return Math.random().toString(36).slice(2, 10); } })();
const beat = (closing = false) => { const body = JSON.stringify({ tab: TAB, closing });
  if (closing && navigator.sendBeacon) return navigator.sendBeacon('/api/presence', new Blob([body], { type: 'application/json' }));
  fetch('/api/presence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {}); };
beat(); setInterval(() => beat(), 30e3);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') beat(); });
addEventListener('pagehide', () => beat(true)); addEventListener('pageshow', (e) => { if (e.persisted) beat(); });
api('/api/tiers').then((t) => { LENSES = t.lenses; }).catch(() => {}).finally(route);

// ---------- Scorecards: a brand, a personality or a problem, scored across every channel we can reach.
const CH_NAME = { news: 'News', pr: 'PR & press releases', official: 'Official', blogs: 'Blogs', websites: 'Websites', forums: 'Forums & reviews', 'owned site': 'Own website', 'owned social': 'Own social accounts', reviews: 'Reviews & ratings', messages: 'Messages to the brand',
  social: 'Social posts', comments: 'Comments', video: 'Video', reddit: 'Reddit', quora: 'Quora', search: 'Search (People also ask)', paid: 'Paid ads', ai: 'AI answers', podcast: 'Podcasts & audio' };
const ucf = (k) => (k ? String(k)[0].toUpperCase() + String(k).slice(1) : '');
const chName = (c) => CH_NAME[c] || ucf(c);
const PL_NAME = { youtube: 'YouTube', reddit: 'Reddit', instagram: 'Instagram', facebook: 'Facebook', google: 'Google web results', quora: 'Quora', bluesky: 'Bluesky', mastodon: 'Mastodon', x: 'X', 'web news': 'News sites', pr: 'Press releases', websites: 'Websites', blogs: 'Blogs', forums: 'Forums', official: 'Official sites' };
const plName = (p) => PL_NAME[p] || p;
const DRILL_KEY = { Channel: 'channel', Audience: 'segment', Place: 'geo', Language: 'lang', Narrative: 'narrative', 'Media type': 'media', Platform: 'platform' };
const DIM_NAME = { channel: 'Channel', media: 'Media type', segment: 'Audience', geo: 'Place', lang: 'Language', narrative: 'Narrative', tone: 'Tone', platform: 'Platform' };
const LANGS = { 'hi-latn': 'Hinglish (Hindi in Latin letters)', 'ta-latn': 'Tanglish (Tamil in Latin letters)', 'te-latn': 'Telugu in Latin letters', en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu', or: 'Odia' };
const SC_STAGES = [['story', 'Story build', 'News, PR, blogs, websites, video, social, comments, Reddit, Quora'], ['ai', 'AI answer engines', 'The leading AI assistants and answer engines'], ['search', 'Search page', 'Search ads, People also ask, AI overview'],
  ['ads', 'Ad libraries', 'Meta Ad Library, Google Ads Transparency'], ['podcasts', 'Podcasts', 'Apple Podcasts episodes'], ['owned', 'Own accounts and reviews', 'Connected pages, comments, messages where allowed, reviews and stars'], ['attention', 'Attention', 'Wikipedia page views a day'], ['firstparty', 'Your own data', 'Search Console brand searches and GA4 sessions'], ['dealers', 'Dealers and stores', 'The brand’s dealer pages and business profiles'], ['apps', 'App reviews', 'Public Google Play reviews of the subject’s own app'], ['press', 'Press archive', 'Every article about the subject, kept across runs and read once'], ['sample', 'Enough mentions', 'More collection until the score can be read to ±5 points'], ['topup', 'Top-up', 'More social posts after the first round'], ['tagging', 'Reading every mention', 'Tone, stance, emotion, narrative, framing'], ['analysis', 'Analysis', 'Scores, correlations, crosstabs, drivers'], ['reading', 'Reading the numbers', 'What each section means, and what to do'], ['audit', 'Accuracy audit', 'An independent reader checks a sample of the readings']];
const signed = (v, d = 2) => (v == null ? '–' : (v > 0 ? '+' : '') + (+v).toFixed(d));
const toneCls = (v) => (v > 0.15 ? 'pos' : v < -0.15 ? 'neg' : '');
// A diverging cell colour: blue for positive, red for negative, neutral grey near zero.
const divColor = (v, max = 1) => { const k = Math.min(1, Math.abs(v || 0) / max); return v == null ? 'transparent' : `color-mix(in oklab, ${v >= 0 ? 'var(--pos)' : 'var(--neg)'} ${Math.round(8 + 72 * k)}%, var(--surface))`; };

async function scoreHome() {
  const [L, D, TR] = await Promise.all([api('/api/scorecards'), api('/api/scorecards/depths'), api('/api/tracked').catch(() => ({ tracked: [] }))]);
  const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const types = L.types; let type = store.get('sctype', 'brand');
  const depths = D.depths; let di = Math.max(0, depths.findIndex((d) => d.id === store.get('scdepth', 'standard')));
  const today = istDay(); const from = istDay(Date.now() - 29 * 86400e3);
  const locked = (s) => s.running || s.status === 'collecting' || s.status === 'analysing';
  main.innerHTML = html`<div class="col mast"><div class="date"><span class="label">Scorecards</span><span class="label">${L.scorecards.length} built</span></div>
    <h1 class="h1" style="margin-top:6px">Score a brand, a person or a problem</h1>
    <p class="lede" style="max-width:760px">Type a name or a problem statement and the dates to study. Every mention we can reach in those dates — news, PR, blogs, websites, video, social posts, comments, Reddit, Quora, forums, Google’s results page, search and social ads, podcasts and AI answer engines — is read for tone, stance, emotion, narrative and place, then scored and cut every way you can filter.</p>
    <form id="scform" class="scform" autocomplete="off">
      <div class="seg sctype" role="radiogroup" aria-label="What to score">${raw(Object.entries(types).map(([k, t]) => `<button type="button" role="radio" data-t="${k}" aria-checked="${k === type}">${esc(t.name)}</button>`).join(''))}</div>
      <div class="field"><label class="label" for="scent" id="scentl">Name</label><input id="scent" required maxlength="160" placeholder="Casagrand"></div>
      <div class="field"><label class="label" for="scctx" id="scctxl"></label><input id="scctx" maxlength="160"></div>
      <div class="field" id="scown" hidden></div>
      <div class="scrow"><div class="field"><label class="label" for="scfrom">From</label><input type="date" id="scfrom" value="${from}" max="${today}"></div><div class="field"><label class="label" for="scto">To</label><input type="date" id="scto" value="${today}" max="${today}"></div>
        </div>
      <div class="scdepth"><div class="sdh"><label class="label" for="scdepthr">Scrape depth</label><span class="meta" id="scdepthsum"></span></div>
        <input type="range" id="scdepthr" min="0" max="${depths.length - 1}" step="1" value="${di}" aria-describedby="scdepthsum">
        <div class="sdticks">${raw(depths.map((d, i) => `<button type="button" data-di="${i}">${esc(d.name)}<span>$${(+d.budget).toFixed(2)}</span></button>`).join(''))}</div>
        <div id="scdepthinfo" class="sdinfo"></div></div>
      <div class="field" id="sctracked" hidden></div>
      <div class="btnrow"><button class="btn go" type="submit">Build the scorecard <span class="arr" aria-hidden="true">→</span></button><span class="meta" id="scnote"></span></div>
    </form>
    ${raw(TR.tracked.length ? `<div style="margin-top:22px"><span class="label">Tracked: collected on a schedule while the app is open, so their scorecards open in seconds</span><div class="tbl" style="margin-top:8px">${TR.tracked.map((t) => `<div class="covrow"><div class="top"><span class="name"><a href="${t.latest ? '#/score/' + t.latest.id : '#/score'}">${esc(t.entity)}</a></span><span class="num">every ${t.every_h} h · last ${t.window_days} days</span></div><span class="meta">${t.running ? '<b>collecting now</b> · ' : ''}${t.latest ? `latest round ${esc(ago(t.latest.at))}, ${indian(t.latest.mentions)} mentions` : 'first round pending'} · next ${t.next <= Date.now() ? 'when due (the app must be open)' : esc(fWhen(t.next))}${t.perRound != null ? ` · about ${money(t.perRound)} a round, up to ${money(t.perMonth)} a month if open all day` : ''}${t.error ? ` · <span class="warn" style="display:inline">${esc(t.error)}</span>` : ''} · <button class="btn link" type="button" data-trackrun="${t.id}">Collect now</button> <button class="btn link" type="button" data-untrack-brand="${t.id}">Stop tracking</button></span></div>`).join('')}</div></div>` : '')}
    <details class="limits"><summary>What it can and cannot see</summary><ul>
      <li>No tool sees every mention. Private groups, closed messaging apps, most of TikTok and paywalled pages are out of reach; what is covered is read in full and the social universe is modelled from it.</li>
      <li>AI engines are asked the same neutral questions through their APIs. Answers there can differ from the consumer apps, which personalise; some answer engines search the web live.</li>
      <li>Age and gender are not published for public posts and are not guessed. Audience means the kind of speaker (people, creators, journalists, officials, brands, advertisers); places come from where a post is from and what it names; language is detected.</li>
      <li>Standard depth keeps a run at about 10 cents. Each deeper level collects several times more from every channel; the budget shown is a hard ceiling.</li></ul></details></div>
    <div class="col">${raw(L.scorecards.length ? `<div class="seltools"><label class="selall"><input type="checkbox" id="selall"> Select all</label><span class="meta" id="selcount">None selected</span><button class="btn soft sm danger" type="button" id="delsel" disabled>Delete selected</button></div>
    <div class="rows">${L.scorecards.map((s) => `<div class="srow"><input type="checkbox" class="sel" data-id="${s.id}" aria-label="Select ${esc(s.entity)}" ${locked(s) ? 'disabled' : ''}>
      <div><a href="#/score/${s.id}" style="color:var(--ink);font:500 22px/1.2 var(--display)">${esc(s.entity)}</a>
      <div class="meta" style="margin-top:4px">${esc(types[s.type]?.name || s.type)} · ${esc(winLabel(s))} · ${esc(s.depth)} depth · ${s.status === 'ready' ? `${indian(s.mentions)} mentions` : esc(s.status)} · ${ago(s.created)}${s.cost ? ` · <b>cost ${money(s.cost)}</b>` : ''} · <a href="#/score/${s.id}/check">${s.labelled >= 200 ? 'check set complete' : `${s.labelled} of 200 labelled`}</a>${s.supersededBy ? ` · <a href="#/score/${s.supersededBy}">rebuilt: see the new one</a>` : ''}</div></div></div>`).join('')}</div>` : '<p class="empty">No scorecards yet.</p>')}</div>`;
  const setType = (t) => { type = t; store.set('sctype', t); $$('.sctype [data-t]').forEach((b) => b.setAttribute('aria-checked', b.dataset.t === t));
    $('#scentl').textContent = t === 'problem' ? 'Problem statement' : t === 'personality' ? 'Name of the person' : 'Brand name';
    $('#scent').placeholder = t === 'problem' ? 'Water shortage in Chennai' : t === 'personality' ? 'Vijay Sethupathi' : 'Casagrand';
    $('#scctxl').textContent = types[t].context; };
  $$('.sctype [data-t]').forEach((b) => (b.onclick = () => setType(b.dataset.t))); setType(type);
  const drawDepth = () => {
    const d = depths[di]; store.set('scdepth', d.id); $('#scdepthr').value = di;
    $$('.sdticks [data-di]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.di === di));
    $('#scdepthsum').innerHTML = `<b>${esc(d.name)}</b> · estimated <b>${money(d.estimate)}</b> a run, never more than $${(+d.budget).toFixed(2)}${d.history ? ` · past runs: median ${money(d.history.median)} (${d.history.runs})` : ''}`;
    const P = d.parts; const tot = Object.values(P).reduce((a, b) => a + b, 0) || 1; const G = d.gets;
    const part = (k, name) => `<div class="hbar" style="grid-template-columns:150px 1fr 64px"><span>${name}</span><span class="b"><i style="width:${(100 * P[k]) / tot}%"></i></span><span class="v">${money(P[k])}</span></div>`;
    $('#scdepthinfo').innerHTML = `<div class="sdgrid"><div><div class="label vt">What it collects</div><ul class="facts">
        <li>Up to <b>${indian(G.crawl)}</b> news, PR and web pages crawled, and a social sample targeting <b>${indian(G.social)}</b> posts</li>
        <li><b>${G.googlePages}</b> Google page${G.googlePages > 1 ? 's' : ''} per platform; ${G.comments ? `up to <b>${indian(G.comments)}</b> comments bought under on-topic posts` : 'no paid comments'}${G.keyword ? '; each platform\'s own keyword search for volume' : ''}</li>
        <li><b>${indian(G.aiAnswers)}</b> AI answers: ${G.engines} engines × ${G.prompts} questions${G.repeats > 1 ? ` × ${G.repeats} runs each (measures how stable answers are)` : ''}</li>
        <li>${G.metaAds || G.googleAds ? `<b>${indian(G.metaAds)}</b> Meta ads${G.googleAds ? ` and <b>${indian(G.googleAds)}</b> Google ads` : ''}` : 'No ad libraries'}; podcasts from ${G.podcastStores} store${G.podcastStores > 1 ? 's' : ''}</li>
        <li>Up to <b>${indian(G.read)}</b> mentions are read in depth for tone, stance, emotion and narrative</li></ul></div>
      <div><div class="label vt">Where the money goes</div>${part('story', 'Social collection and story')}${part('ai', 'AI answer engines')}${part('ads', 'Ad libraries')}${part('reading', 'Reading mentions')}<p class="meta">${tot > d.budget + 0.001 ? `Together these would come to ${money(tot)}; the run stops at its $${(+d.budget).toFixed(2)} ceiling, so ads run only when there is room and the social sample is trimmed to fit. ` : ''}News crawling, the search page, podcasts and Wikipedia are free. Estimates use measured per-call costs; the budget is a hard ceiling.</p></div></div>`;
  };
  // The subject's own accounts and review listings: ticked when their brand matches the name typed, until the user chooses.
  api('/api/connections/brief').then(({ connections: C }) => {
    if (!C.length) return; const box = $('#scown'); box.hidden = false; let touched = false;
    box.innerHTML = `<span class="label">Own accounts and reviews to include</span><div class="aprows">${C.map((c) => `<label class="aprow"><input type="checkbox" data-own="${c.id}" data-brand="${esc(String(c.brand || '').toLowerCase())}"><span><b>${esc(c.name)}</b> <span class="muted">· ${esc(c.kindName)}${c.brand ? ' · ' + esc(c.brand) : ''}</span></span></label>`).join('')}</div><span class="meta">Accounts are connected on the <a href="#/connections">Connections</a> page. Paid marketplace listings are collected again for the scorecard’s dates.</span>`;
    // Same rule as the server: the brand label is the name typed, or contains it as whole words.
    const words = (x) => ' ' + String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
    const match = () => { if (touched) return; const names = $('#scent').value.split(/\s*[,;|/]\s*/).map((x) => words(x).trim()).filter((x) => x.length >= 3); $$('[data-own]').forEach((b) => (b.checked = names.some((n) => words(b.dataset.brand).includes(' ' + n + ' ')))); };
    $$('[data-own]').forEach((b) => b.addEventListener('change', () => { touched = true; }));
    $('#scent').addEventListener('input', match); match();
  }).catch(() => {});
  // A tracked subject: say it will be built from stored data, with a way to ask for a fresh build.
  const trackNote = () => { const t = TR.tracked.find((x) => x.type === type && norm(x.entity) === norm($('#scent').value)); const box = $('#sctracked'); box.hidden = !t;
    box.innerHTML = t ? `<p class="meta"><b>Tracked:</b> data collected ${t.latest ? esc(ago(t.latest.at)) : '(first round pending)'} for the last ${t.window_days} days. Dates inside that window are built from stored data in seconds, at no collection cost.</p><label class="meta"><input type="checkbox" id="scfresh"> Build fresh instead (collects again; minutes, and costs a run)</label>` : ''; };
  $('#scent').addEventListener('input', trackNote); trackNote();
  $$('[data-trackrun]').forEach((b) => (b.onclick = async () => { await api(`/api/tracked/${b.dataset.trackrun}/run`, { method: 'POST' }); toast('Collecting now; the new round appears when it is ready.'); setTimeout(route, 1500); }));
  $$('[data-untrack-brand]').forEach((b) => (b.onclick = async () => { await api(`/api/tracked/${b.dataset.untrackBrand}`, { method: 'DELETE' }); toast('No longer tracked. Its scorecards stay.'); route(); }));
  $('#scdepthr').addEventListener('input', (e) => { di = +e.target.value; drawDepth(); });
  $$('.sdticks [data-di]').forEach((b) => (b.onclick = () => { di = +b.dataset.di; drawDepth(); }));
  drawDepth();
  $('#scform').onsubmit = async (e) => {
    e.preventDefault(); const btn = $('#scform .go'); btn.disabled = true;
    const own = $$('[data-own]'); const connections = own.length ? own.filter((b) => b.checked).map((b) => b.dataset.own) : null;
    try { const r = await api('/api/scorecards', { method: 'POST', body: { entity: $('#scent').value, type, context: $('#scctx').value, from: $('#scfrom').value, to: $('#scto').value, depth: depths[di].id, connections, fresh: !!$('#scfresh')?.checked } }); if (r.instant) toast('Built from stored data.'); location.hash = '#/score/' + r.id; }
    catch (err) { btn.disabled = false; $('#scnote').textContent = err.message; }
  };
  const boxes = $$('.sel').filter((b) => !b.disabled); if (!boxes.length) return;
  const update = () => { const n = boxes.filter((b) => b.checked).length; $('#selcount').textContent = n ? `${n} selected` : 'None selected'; $('#delsel').disabled = !n; $('#delsel').textContent = n ? `Delete ${n} selected` : 'Delete selected'; $('#selall').checked = n && n === boxes.length; };
  boxes.forEach((b) => b.addEventListener('change', update));
  $('#selall').addEventListener('change', (e) => { boxes.forEach((b) => (b.checked = e.target.checked)); update(); });
  $('#delsel').onclick = async () => {
    const chosen = L.scorecards.filter((s) => boxes.find((b) => b.checked && b.dataset.id === s.id));
    if (!chosen.length || !(await confirmDelete(chosen.map((s) => `${s.entity} · ${winLabel(s)}${s.cost ? ' · cost ' + money(s.cost) : ''}`), SC_DELETE))) return;
    await deleteScorecards(chosen); scoreHome();
  };
}
const SC_DELETE = { one: 'scorecard', many: 'scorecards', what: (n) => `Its mentions, AI answers and analysis, and the story built for it, are removed and cannot be recovered. The cost record of ${n === 1 ? 'its run' : 'their runs'} is kept.` };
async function deleteScorecards(items) {
  const bad = []; let ok = 0;
  for (const s of items) { try { await api('/api/scorecards/' + s.id, { method: 'DELETE' }); ok++; } catch (e) { bad.push(`${s.entity}: ${e.message}`); } }
  toast(bad.length ? `${ok} deleted; ${bad.length} not deleted (${bad[0]})` : `${ok} ${ok === 1 ? 'scorecard' : 'scorecards'} deleted.`);
}

async function scoreView(id) {
  const v = await api('/api/scorecards/' + id);
  if (v.status !== 'ready') return scoreProgress(v);
  const F = {}; let A = null; let sort = 'reach'; let page = 0;
  const qs = () => Object.entries(F).filter(([, x]) => x.length).map(([k, x]) => `${k}=${encodeURIComponent(x.join('|'))}`).join('&');
  const head = () => `<div class="col mast"><div class="date"><span class="label">${esc(v.typeName)} scorecard · ${esc(winLabel(v))} · ${esc(v.depth.name)} depth</span><a class="label" href="#/score">← All scorecards</a></div>
    <h1 class="h1" style="margin-top:6px">${esc(v.entity)}</h1>${v.context ? `<p class="lede">${esc(v.context)}</p>` : ''}
    ${v.instantFrom ? `<p class="meta"><b>Built in seconds from stored data</b>, collected ${esc(ago(v.collectedAt))} for this tracked subject (<a href="#/score/${v.instantFrom}">the round it comes from</a>); no new collection, so no collection cost.</p>` : ''}
    ${v.preliminary ? `<p class="warn"><span class="spin" aria-hidden="true"></span> First result: social posts and comments are still arriving. This page updates itself when they land, usually within a few minutes.</p>` : ''}
    ${v.supersededBy ? `<p class="warn">Replaced by a rebuild: <a href="#/score/${v.supersededBy}">see the new scorecard</a>.</p>` : ''}${v.rebuiltFrom ? `<p class="meta">Rebuilt from <a href="#/score/${v.rebuiltFrom}">an earlier scorecard</a>.</p>` : ''}
    <div class="meta">${indian(v.mentions)} mentions · cost <b>${money(v.cost.total)}</b>${v.depth.budget != null ? ` of a $${(+v.depth.budget).toFixed(2)} budget` : ''} · updated ${ago(v.updated)} · <a href="#/story/${v.story.id}/topline">the story behind it</a></div>
    <div class="btnrow" style="margin-top:12px"><button class="btn ghost sm" id="screfresh" type="button">Refresh with new mentions</button><button class="btn ghost sm" id="screread" type="button" title="Reads every mention again with the current reading rules, then re-runs the analysis">Read again with current rules</button><button class="btn ghost sm" id="sctrack" type="button" title="Collect this subject on a schedule while the app is open, so its scorecards open in seconds">Track this ${esc(v.typeName.toLowerCase())}</button><button class="btn ghost sm" id="screbuild" type="button" title="A new build of the same subject, dates and depth, with every source and rule added since">Rebuild from scratch</button><button class="btn sm" id="scdl" type="button">Download report (PDF or Word)</button><a class="btn ghost sm" href="/api/scorecards/${id}/export.csv" download>Mentions (CSV)</a><a class="btn ghost sm" href="#/score/${id}/check">Check accuracy (label mentions)</a><button class="btn soft sm danger" id="scdel" type="button">Delete</button></div></div>`;
  const draw = async () => {
    $('#scbody').innerHTML = '<div class="col"><p class="meta">Running the analysis…</p></div>';
    try { A = await api(`/api/scorecards/${id}/analysis${qs() ? '?' + qs() : ''}`); } catch (e) { $('#scbody').innerHTML = html`<div class="col"><p class="empty">${e.message}</p></div>`; return; }
    $('#scfilters').innerHTML = filterBar(A, F);
    bindFilters();
    if (A.empty) { $('#scbody').innerHTML = '<div class="col"><p class="empty">No mentions match these filters.</p></div>'; return; }
    $('#scbody').innerHTML = scoreBody(A, v);
    bindBody(); loadMentions(); addXpl(); loadExplain();
    $$('[data-secdl]').forEach((b) => (b.onclick = () => openReport(id, v, F, b.dataset.secdl, A)));
    $$('[data-dealers]').forEach((b) => b.addEventListener('click', async () => { const maps = b.dataset.dealers === 'maps'; if (maps && !confirm('Read this brand’s showrooms and their ratings from Google Maps? About $0.40 for up to 100 listings; the list is kept for 30 days and shared by every scorecard of the brand.')) return; b.disabled = true; b.textContent = maps ? 'Reading Google Maps… (a few minutes)' : 'Reading the dealer pages… (can take a while)'; try { const r = await api(`/api/scorecards/${id}/dealers/find`, { method: 'POST', body: { maps, force: !maps } }); toast(r.summary ? `${r.summary.n} dealers and stores in ${r.summary.cities} cities.` : 'No dealers found.'); route(); } catch (e) { toast(e.message); b.disabled = false; } }));
    $('#scaudit')?.addEventListener('click', async (e) => { e.target.disabled = true; e.target.textContent = 'Auditing…'; try { await api(`/api/scorecards/${id}/audit`, { method: 'POST', body: {} }); toast('Audited.'); draw(); } catch (er) { toast(er.message); e.target.disabled = false; } });
    $('#screl')?.addEventListener('click', async (e) => { e.target.disabled = true; e.target.textContent = 'Reading the sample twice…'; try { await api(`/api/scorecards/${id}/reliability`, { method: 'POST', body: {} }); toast('Reliability checked.'); draw(); } catch (er) { toast(er.message); e.target.disabled = false; } });
    $('#scdealsave')?.addEventListener('click', async () => { try { const r = await api(`/api/scorecards/${id}/dealers`, { method: 'PUT', body: { dealers: $('#scdealers').value } }); v.dealers = r.dealers; toast(`${r.dealers.length} locations saved; they place mentions on the next refresh.`); } catch (e) { toast(e.message); } });
  };
  const bindFilters = () => {
    $$('#scfilters input[type=checkbox]').forEach((c) => c.addEventListener('change', () => { const k = c.dataset.k; F[k] = $$(`#scfilters input[data-k="${k}"]:checked`).map((x) => x.value); page = 0; draw(); }));
    $$('#scfilters [data-clear]').forEach((b) => (b.onclick = () => { const k = b.dataset.clear; if (k === 'all') Object.keys(F).forEach((x) => delete F[x]); else delete F[k]; page = 0; draw(); }));
  };
  const bindBody = () => {
    $$('[data-corr]').forEach((b) => (b.onclick = () => { $$('[data-corr]').forEach((x) => x.setAttribute('aria-pressed', x === b)); $('#corrbox').innerHTML = corrHTML(A.corr[b.dataset.corr]); }));
    $$('[data-ct]').forEach((b) => (b.onclick = () => { $$('[data-ct]').forEach((x) => x.setAttribute('aria-pressed', x === b)); $('#ctbox').innerHTML = crossHTML(A.crosstabs[+b.dataset.ct]); }));
    $$('[data-drill]').forEach((el) => (el.onclick = () => { const [k, val] = el.dataset.drill.split('::'); F[k] = [val]; page = 0; draw(); scrollTo({ top: $('#scfilters').offsetTop - 10, behavior: 'smooth' }); }));
    $$('[data-sort]').forEach((b) => (b.onclick = () => { sort = b.dataset.sort; page = 0; $$('[data-sort]').forEach((x) => x.setAttribute('aria-pressed', x === b)); loadMentions(); }));
  };
  let xpTimer = null;
  const loadExplain = async () => {
    clearTimeout(xpTimer); const X = await api(`/api/scorecards/${id}/explain${qs() ? '?' + qs() : ''}`).catch(() => null); if (!X || !$('#xplan')) return;
    if (X.state === 'ready') return fillExplain(X);
    const est = `about ${money(X.estimate.est)}`;
    $('#xplan').innerHTML = X.state === 'running' ? `<p class="meta"><span class="spin" aria-hidden="true"></span> Writing what these numbers mean and what to do (${esc(est)})… this takes a minute or two.</p>`
      : `${X.state === 'failed' ? `<p class="meta">The last attempt failed: ${esc(X.error)}</p>` : ''}${X.state === 'stale' ? `<p class="warn">The written reading was made from earlier numbers (written ${esc(fWhen(X.at))}); the scorecard has changed since, so it is hidden rather than shown with figures that are no longer true.</p>` : ''}<p class="meta">${X.state === 'stale' ? 'Write it again from the current numbers.' : qs() ? 'These filters have no written reading yet.' : 'No written reading yet.'} Each section can be read for you: how to read its numbers, what they mean for ${v.type === 'problem' ? 'the problem' : 'the ' + esc(v.typeName.toLowerCase())}, and what to do.</p><button class="btn" type="button" id="xgo">Explain these numbers and suggest actions <span class="arr" aria-hidden="true">→</span></button> <span class="meta">${esc(est)}</span>`;
    $('#xgo')?.addEventListener('click', async () => { await api(`/api/scorecards/${id}/explain${qs() ? '?' + qs() : ''}`, { method: 'POST' }); loadExplain(); });
    if (X.state === 'running') xpTimer = setTimeout(loadExplain, 5000);
  };
  teardown = () => clearTimeout(xpTimer);
  const loadMentions = async () => {
    const box = $('#mentbox'); if (!box) return;
    const r = await api(`/api/scorecards/${id}/mentions?${qs()}&sort=${sort}&limit=25&offset=${page * 25}`);
    box.innerHTML = r.rows.map((m) => `<div class="ment"><div class="meta"><span class="chtag">${esc(chName(m.channel))}</span> ${esc(m.platform && m.platform !== m.channel ? plName(m.platform) : '')}${m.outlet ? ' · <b>' + esc(m.outlet) + '</b>' : ''}${m.posted ? ' · ' + fDate(m.posted) : ''}${m.geo_about || m.geo_from ? ' · ' + esc(m.city || m.geo_about || m.geo_from) : ''} · ${esc(m.segment)}</div>
      <p>${esc(String(m.text || '').slice(0, 420))}${m.url ? ` <a href="${esc(m.url)}" target="_blank" rel="noopener">source ↗</a>` : ''}</p>
      <div class="meta"><span class="v ${toneCls(m.sentiment)}">tone ${signed(m.sentiment)}</span> · ${esc(m.stance)} · ${esc(m.emotion)}${m.frame ? ' · “' + esc(m.frame) + '”' : ''}${m.tagged ? '' : ' · read by word list'}</div></div>`).join('') || '<p class="meta">No mentions.</p>';
    $('#mentpage').innerHTML = `<span class="meta">${indian(r.total)} mentions · page ${page + 1} of ${Math.max(1, Math.ceil(r.total / 25))}</span>${page ? '<button class="btn link" id="mprev" type="button">← Previous</button>' : ''}${(page + 1) * 25 < r.total ? '<button class="btn link" id="mnext" type="button">Next →</button>' : ''}`;
    $('#mprev')?.addEventListener('click', () => { page--; loadMentions(); }); $('#mnext')?.addEventListener('click', () => { page++; loadMentions(); });
  };
  main.innerHTML = head() + '<div class="col"><div id="scfilters" class="scfilters"></div></div><div id="scbody"></div>';
  // A preliminary scorecard reloads itself once the complete one is in.
  if (v.preliminary) { const poll = setInterval(async () => { const w = await api('/api/scorecards/' + id).catch(() => null); if (w && !w.preliminary && w.status === 'ready') { clearInterval(poll); route(); } }, 10000); const prev = teardown; teardown = () => { clearInterval(poll); prev?.(); }; }
  $('#screread').onclick = async () => { try { await api(`/api/scorecards/${id}/refresh`, { method: 'POST', body: { reread: true } }); toast('Reading every mention again with the current rules, then re-running the analysis.'); setTimeout(() => route(), 1500); } catch (e) { toast(e.message); } };
  $('#sctrack').onclick = async () => {
    const h = prompt(`Track ${v.entity}: collect every how many hours while the app is open (6, 12 or 24)? Each round is a full ${v.depth.name} build, about ${money(v.cost.total || 0.1)}; scorecards for dates in the last 30 days then open in seconds.`, '24'); if (!h) return;
    try { await api(`/api/scorecards/${id}/track`, { method: 'POST', body: { every_h: +h, window_days: 30 } }); toast(`Tracked every ${h} hours. This scorecard counts as its first round.`); } catch (e) { toast(e.message); } };
  $('#screbuild').onclick = async () => { if (!confirm(`Rebuild ${v.entity} from scratch at ${v.depth.name} depth, for the same dates? It collects again, so it costs about as much as the first build (${money(v.cost.total)}). This scorecard stays, marked as replaced.`)) return; try { const r = await api(`/api/scorecards/${id}/rebuild`, { method: 'POST' }); location.hash = '#/score/' + r.id; } catch (e) { toast(e.message); } };
  $('#screfresh').onclick = async () => { try { await api(`/api/scorecards/${id}/refresh`, { method: 'POST' }); toast('Refreshing: new mentions are being read and the analysis re-run.'); setTimeout(() => route(), 1500); } catch (e) { toast(e.message); } };
  $('#scdl').onclick = () => openReport(id, v, F, null, A);
  $('#scdel').onclick = async () => { if (!(await confirmDelete([`${v.entity} · ${winLabel(v)} · cost ${money(v.cost.total)}`], SC_DELETE))) return; try { await api('/api/scorecards/' + id, { method: 'DELETE' }); toast('Scorecard deleted.'); location.hash = '#/score'; } catch (e) { toast(e.message); } };
  draw();
}

function scoreProgress(v) {
  const draw = (v) => {
    const st = v.stages || {};
    main.innerHTML = html`<div class="col mast"><div class="date"><span class="label">${v.typeName} scorecard · ${winLabel(v)} · ${v.depth.name} depth</span><a class="label" href="#/score">← All scorecards</a></div>
      <h1 class="h1" style="margin-top:6px">${v.entity}</h1>
      <p class="lede">${v.status === 'failed' ? 'This scorecard did not finish: ' + (v.error || 'an error stopped it') + '.' : 'Collecting from every channel at once. The story build streams its own progress; the other channels run alongside it.'}</p>
      <div class="meta">Cost so far <b>${money(v.cost.total)}</b>${v.depth.budget != null ? ` of $${(+v.depth.budget).toFixed(2)}` : ''} · <a href="#/live/${v.story.id}">watch the story build</a></div>
      <ol class="scstages">${raw(SC_STAGES.map(([k, name, sub]) => { const s = st[k] || {}; const state = s.state || 'waiting';
        const prog = s.total ? ` · ${s.done || 0} of ${s.total}` : s.n != null ? ` · ${indian(s.n)}` : '';
        return `<li class="sc-${state}"><span class="dot" aria-hidden="true"></span><div><b>${esc(name)}</b> <span class="meta">${esc(state)}${prog}</span><div class="meta">${esc(s.note || sub)}</div></div></li>`; }).join(''))}</ol></div>`;
  };
  draw(v);
  if (v.status === 'failed') return;
  const t = setInterval(async () => { try { const n = await api('/api/scorecards/' + v.id); if (n.status === 'ready') { clearInterval(t); route(); } else draw(n); } catch {} }, 3000);
  teardown = () => clearInterval(t);
}

function filterBar(A, F) {
  const O = A.options || {}; const any = Object.values(F).some((x) => x?.length);
  const label = (k, x) => (k === 'channel' ? chName(x) : k === 'platform' ? plName(x) : k === 'lang' ? LANGS[x] || x : k === 'narrative' ? (A.narratives?.find((n) => n.id === x)?.label || x) : ucf(x));
  const dd = (k) => { const list = (O[k] || []).filter((o) => o.value && o.value !== 'Unknown' && o.value !== 'Unassigned'); if (list.length < 2 && !F[k]?.length) return ''; const sel = F[k] || [];
    return `<details class="fdd"><summary>${DIM_NAME[k]}${sel.length ? ` <b>${sel.length}</b>` : ''}</summary><div class="fpop">${list.slice(0, 40).map((o) => `<label><input type="checkbox" data-k="${k}" value="${esc(o.value)}" ${sel.includes(o.value) ? 'checked' : ''}> ${esc(label(k, o.value))} <span class="muted">${indian(o.n)}</span></label>`).join('')}${sel.length ? `<button class="btn link" type="button" data-clear="${k}">Clear</button>` : ''}</div></details>`; };
  return `<div class="fbar" role="group" aria-label="Filters"><span class="label">Filter</span>${['channel', 'platform', 'media', 'segment', 'geo', 'lang', 'narrative', 'tone'].map(dd).join('')}${any ? '<button class="btn link" type="button" data-clear="all">Clear all</button>' : ''}<span class="meta fcount">${indian(A.n ?? 0)} of ${indian(A.total)} mentions</span></div>`;
}

// The labelled check set: mentions read blind (the model's reading is not shown) and labelled by hand.
async function checkView(id) {
  const v = await api('/api/scorecards/' + id);
  let C = null, i = 0;
  const load = async () => { C = await api(`/api/scorecards/${id}/checkset?limit=30`); i = 0; draw(); };
  const acc = () => { const a = C.accuracy; const r = (x) => (x?.value == null ? '–' : `${pct(x.value)} (${pct(x.lo)}–${pct(x.hi)}, ${x.n})`);
    return a.labelled ? `<div class="kv"><span>Tone right</span><span>${r(a.tone?.accuracy)}</span><span>Kept mentions about the subject</span><span>${r(a.relevance?.precision)}</span><span>Dropped mentions that were about it</span><span>${r(a.relevance?.wrongly_dropped)}</span><span>Narrative right</span><span>${r(a.narrative?.agreement)}</span></div>` : ''; };
  const draw = () => {
    const m = C.items[i];
    main.innerHTML = `<div class="col mast"><div class="date"><span class="label">Check set · ${esc(v.entity)}</span><a class="label" href="#/score/${id}">← Back to the scorecard</a></div>
      <h1 class="h1" style="margin-top:6px">Label mentions by hand</h1>
      <p class="lede">Read each mention and say what it is. The model’s reading is hidden so the labels are independent. Labels are kept for this subject and count on every scorecard of it.</p>
      <div class="meta"><b>${indian(C.labelled)}</b> of ${C.target} labelled</div>
      <div class="btnrow" style="margin-top:10px"><a class="btn ghost sm" href="/api/scorecards/${id}/checkset.csv" download>Download ${C.target} to label in a spreadsheet</a><label class="btn ghost sm" style="cursor:pointer">Upload the labelled sheet<input type="file" id="labcsv" accept=".csv,text/csv" hidden></label></div>
      <p class="meta">For a team: fill the “label” column (negative, neutral, positive, or not about it) and, if you can, the narrative, then upload. Rows left blank are skipped, so a half-done sheet can be uploaded and finished later.</p><div class="mini" style="max-width:420px;margin-top:6px"><i class="pos" style="width:${Math.min(100, (100 * C.labelled) / C.target)}%"></i></div>${acc()}</div>
      <div class="col">${m ? `<div class="ment" style="max-width:760px"><div class="meta"><span class="chtag">${esc(chName(m.channel))}</span> ${esc(m.platform && m.platform !== m.channel ? plName(m.platform) : '')}${m.url ? ` · <a href="${esc(m.url)}" target="_blank" rel="noopener">source ↗</a>` : ''}</div>${m.under ? `<p class="meta">A comment under: “${esc(m.under)}”</p>` : ''}<p style="font-size:18px">${esc(m.text)}</p></div>
        <div class="label vt" style="margin-top:14px">Is it about ${esc(v.entity)}, and what is its tone toward it?</div>
        <div class="btnrow"><button class="btn sm" data-lab="-1" type="button">Negative</button><button class="btn sm" data-lab="0" type="button">Neutral</button><button class="btn sm" data-lab="1" type="button">Positive</button><button class="btn ghost sm" data-lab="x" type="button">Not about it</button><button class="btn link" id="labskip" type="button">Skip</button></div>
        ${C.narratives.length ? `<div class="label vt" style="margin-top:14px">Narrative it belongs to (optional)</div><select id="labnarr"><option value="none">None of these</option>${C.narratives.map((n) => `<option value="${esc(n.id)}">${esc(n.label)}${n.source === 'conversation' ? ' (conversation)' : ''}</option>`).join('')}</select>` : ''}
        <p class="meta" style="margin-top:14px">Tone is toward the subject, not the mood of the topic: news of a scandal that the subject exposes is not negative toward it. Keys: 1 negative, 2 neutral, 3 positive, 0 not about it.</p>`
        : `<p class="empty">${C.labelled >= C.target ? 'The check set is complete for this subject.' : 'No more unlabelled mentions in this scorecard.'}</p>`}</div>`;
    $$('[data-lab]').forEach((b) => (b.onclick = () => save(b.dataset.lab)));
    $('#labcsv')?.addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; try { const r = await api(`/api/scorecards/${id}/checkset/import`, { method: 'POST', body: { csv: await f.text() } }); toast(`${r.saved} labels saved${r.skipped ? `, ${r.skipped} blank rows skipped` : ''}${r.problems.length ? `; ${r.problems.length} rows had problems: ${r.problems.slice(0, 2).join(' ')}` : ''}.`); load(); } catch (er) { toast(er.message); } });
    $('#labskip')?.addEventListener('click', () => { i++; i < C.items.length ? draw() : load(); });
  };
  const save = async (x) => {
    const m = C.items[i]; if (!m) return;
    const r = await api(`/api/scorecards/${id}/checkset`, { method: 'POST', body: { hash: m.hash, text: m.text, channel: m.channel, relevant: x !== 'x', tone: x === 'x' ? null : +x, narrative: $('#labnarr')?.value || 'none' } }).catch((e) => { toast(e.message); return null; });
    if (!r) return; C.accuracy = r.accuracy; C.labelled++; i++; i < C.items.length ? draw() : load();
  };
  const keys = (e) => { if (e.target.closest('input,textarea,select')) return; const k = { 1: '-1', 2: '0', 3: '1', 0: 'x' }[e.key]; if (k != null) save(k); };
  document.addEventListener('keydown', keys); teardown = () => document.removeEventListener('keydown', keys);
  load();
}

// The brand's dealers by state, with Google Maps ratings where read, and the lowest-rated showrooms.
function dealerHTML(v) {
  const D = v.dealerList;
  const btn = `<div class="btnrow" style="margin-top:8px"><button class="btn ghost sm" type="button" data-dealers="maps">Read dealer ratings from Google Maps</button><span class="meta">about $0.40 for up to 100 showrooms, kept 30 days for the brand</span><button class="btn link" type="button" data-dealers="site">Read the brand’s dealer pages again</button></div>`;
  if (!D) return `<div class="label vt" style="margin-top:16px">Dealers and stores</div><p class="meta">None found yet on the brand’s sites or connected business profiles.</p>${btn}`;
  return `<div class="label vt" style="margin-top:16px">Dealers and stores: ${indian(D.n)} in ${indian(D.cities)} cities <span class="muted">from ${esc(D.sources.join(', '))}, ${esc(ago(D.at))}</span></div>
    <table class="dtab"><thead><tr><th>State</th><th>Dealers</th><th>Rated</th><th>Rating</th><th>Reviews</th><th>Below 4★</th></tr></thead><tbody>${D.byState.slice(0, 15).map((g) => `<tr data-drill="geo::${esc(g.state)}" class="drill"><td>${esc(g.state)}</td><td class="n">${g.dealers}</td><td class="n">${g.rated}</td><td class="n">${g.rating == null ? '–' : g.rating.toFixed(2) + '★'}</td><td class="n">${indian(g.reviews)}</td><td class="n">${g.lowRated || ''}</td></tr>`).join('')}</tbody></table>
    ${D.lowest?.length ? `<div class="label vt" style="margin-top:12px">Lowest-rated showrooms (20 reviews or more)</div><ul class="facts">${D.lowest.map((d) => `<li><b>${esc(d.name)}</b>, ${esc(d.city || d.state || '')}: ${d.rating}★ from ${indian(d.reviews)} reviews${d.url ? ` <a href="${esc(d.url)}" target="_blank" rel="noopener">map ↗</a>` : ''}</li>`).join('')}</ul>` : ''}${btn}`;
}

// Decision readiness: the grade, what it allows, and every check with its fix.
// The subject profile the planner built from the request: what every step of the build was told about the subject.
const LANGN = { en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu', or: 'Odia', as: 'Assamese' };
function profileHTML(P) {
  const row = (k, v) => (v ? `<span>${k}</span><span>${v}</span>` : '');
  return `<div class="kv prose">${row('Talked about mostly in', `<b>${esc(LANGN[P.primary_language] || P.primary_language)}</b>${P.language_mix?.length ? ` <span class="muted">(${P.language_mix.map((m) => `${esc(LANGN[m.lang] || m.lang)} ${pct(m.share)}`).join(', ')})</span>` : ''}`)}${row('Name in its script', esc((P.native_names || []).map((n) => n.name).join(', ')))}${row('Sector', esc(P.sector))}${row('Audience', esc([P.region, P.audience].filter(Boolean).join(' · ')))}${row('Covered by', esc((P.outlets || []).join(', ')))}${row('Compared with', esc((P.competitors || []).join(', ')))}</div>${P.reading_notes ? `<p class="meta">${esc(P.reading_notes)}</p>` : ''}<p class="meta">Built from the request before collection. Searches ran in these languages and with the name in its script, mentions were matched and read with it, and the checks compare what was collected against it.</p>`;
}
// The press archive's view of the window: positive, neutral and negative shares with 90% intervals, a press score,
// and the articles behind it.
function pressHTML(P) {
  if (!P.found) return `<p class="meta">No articles about this subject in the window, in an archive of ${P.archive} kept for it across runs. The archive grows every ingest cycle and every build.</p>`;
  const bar = (k, label, cls) => { const r = P[k]; return `<span>${label}</span><span><b class="${cls}">${r.value == null ? '–' : pct(r.value)}</b> <span class="muted">${r.value == null ? '' : `(${pct(r.lo)}–${pct(r.hi)}, ${r.n})`}</span></span>`; };
  return `<div class="kv prose">${bar('positive', 'Positive', 'pos')}${bar('neutral', 'Neutral', '')}${bar('negative', 'Negative', 'neg')}<span>Press score</span><span>${P.score ? `<b>${Math.round(P.score.lo)}–${Math.round(P.score.hi)}</b> <span class="muted">best estimate ${Math.round(P.score.value)}${P.score.indicative ? '; fewer than 10 articles, so indicative' : ''}</span>` : '–'}</span>${P.outlets.length ? `<span>Outlets</span><span>${P.outlets.map((o) => `${esc(o.name)} (${o.n})`).join(', ')}</span>` : ''}</div>
    <p class="meta">${P.n} of ${P.found} articles in the window are about the subject (${P.passing} only mention it in passing${P.unread ? `, ${P.unread} not read yet` : ''}); the archive holds ${P.archive} for this subject across runs. Each article is read once for tone toward the subject; intervals are Wilson 90%.</p>
    ${P.articles.length ? `<ul class="facts">${P.articles.slice(0, 12).map((a) => `<li><b class="${a.tone === 'positive' ? 'pos' : a.tone === 'negative' ? 'neg' : ''}">${esc(a.tone)}</b> · <a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title || a.url)}</a> <span class="muted">${esc(a.outlet)}${a.published ? ', ' + esc(fDate(a.published)) : ''}</span></li>`).join('')}</ul>` : ''}`;
}
function readyHTML(R) {
  const ICON = { ok: '✓', warn: '!', fail: '✕', missing: '○' }; const CLS = { ok: 'pos', warn: '', fail: 'neg', missing: 'muted' };
  return `<div class="h3" style="margin-bottom:6px">${esc(R.name)}</div><p>${esc(R.use)}</p>
    <div class="tbl" style="margin-top:10px">${R.checks.map((c) => `<div class="covrow"><div class="top"><span class="name"><b class="${CLS[c.state]}" aria-hidden="true">${ICON[c.state]}</b> ${esc(c.name)}</span><span class="cs ${c.state === 'ok' ? 'covered' : ''}">${{ ok: 'passes', warn: 'caution', fail: 'fails', missing: 'not done' }[c.state]}</span></div><span class="meta">${esc(c.detail)}${c.fix ? ` <b>${esc(c.fix)}</b>` : ''}</span></div>`).join('')}</div>`;
}

function scoreBody(A, v) {
  const S = A.score; const isProb = A.type === 'problem';
  const comp = S.components.map((c) => `<div class="hbar sccomp" data-tip="${esc(c.how)}"><span>${esc(c.name)} <span class="muted">${Math.round(100 * c.weight)}%</span></span><span class="b"><i style="width:${c.value == null ? 0 : c.value}%;background:${c.value == null ? 'var(--mid)' : isProb ? 'var(--neg)' : 'var(--pos)'}"></i></span><span class="v">${c.value == null ? 'n/a' : Math.round(c.value)}</span></div>`).join('');
  const toneSplit = V.split([{ label: 'Positive', value: A.tone.positive, color: 'var(--pos)' }, { label: 'Neutral', value: A.tone.neutral, color: 'var(--mid)' }, { label: 'Negative', value: A.tone.negative, color: 'var(--neg)' }], { title: 'Tone of every mention' });
  const sov = (k, title) => V.donut(Object.entries(A.share_of_voice[k] || {}).slice(0, 8).map(([key, val], i) => ({ label: k === 'channel' ? chName(key) : ucf(key), value: val, color: V.C(i) })), { title, center: '', size: 150, thick: 22 });
  const byRows = (k, lab = (x) => ucf(x)) => (A.by[k] || []).map((r) => `<tr data-drill="${k}::${esc(r.key)}" class="drill"><td>${esc(lab(r.key))}</td><td class="n">${indian(r.n)}</td><td class="n">${pct(r.share)}</td><td class="n"><span class="v ${toneCls(r.net)}">${signed(r.net)}</span></td><td><span class="mini"><i class="pos" style="width:${pct(r.positive)}"></i><i class="neg" style="width:${pct(r.negative)}"></i></span></td><td class="n">${pct(r.negative)}</td></tr>`).join('');
  const tbl = (k, title, lab) => (A.by[k]?.length ? `<div><div class="label vt">${title}</div><table class="dtab"><thead><tr><th>${title}</th><th>Mentions</th><th>Share</th><th>Net tone</th><th>Positive / negative</th><th>Negative</th></tr></thead><tbody>${byRows(k, lab)}</tbody></table></div>` : '');
  const ser = A.series; let timeline = '';
  if (ser?.days?.length >= 2) {
    const chs = Object.keys(ser.cols).filter((c) => c.endsWith(' volume')).map((c) => c.replace(' volume', ''));
    const buckets = ser.days.map((d, i) => ({ t: Date.parse(d + 'T12:00:00+05:30'), by: Object.fromEntries(chs.map((c) => [c, ser.cols[c + ' volume'][i] || 0])) }));
    timeline = V.columns(buckets, chs, { title: 'Mentions a day, by channel', unit: 'mentions', names: Object.fromEntries(chs.map((c) => [c, chName(c)])), fmtT: (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) });
    timeline += `<div class="label vt" style="margin-top:14px">Net tone a day (3-day average)</div><div class="tonestrip">${ser.days.map((d, i) => { const x = ser.cols['Net sentiment (3-day)'][i]; return `<i style="background:${divColor(x, 0.6)}" data-tip="${esc(fDate(Date.parse(d + 'T12:00:00+05:30')))}\nnet tone ${signed(x)}\n${ser.cols['All mentions'][i]} mentions"></i>`; }).join('')}</div>`;
    if (ser.cols['Wikipedia views']) { const mx = Math.max(1, ...ser.cols['Wikipedia views'].map((x) => x || 0)); timeline += `<div class="label vt" style="margin-top:14px">Attention: Wikipedia page views a day${v.attention?.article ? ' (' + esc(v.attention.article) + ')' : ''}</div><div class="spark">${ser.cols['Wikipedia views'].map((x, i) => `<i style="height:${Math.max(2, (100 * (x || 0)) / mx)}%" data-tip="${esc(ser.days[i])}: ${indian(x || 0)} views"></i>`).join('')}</div>`; }
  }
  // The subject's own Search Console and GA4 (through Windsor), beside the mentions.
  const spark = (col, title, unit) => { const xs = ser?.cols?.[col]; if (!xs) return ''; const mx = Math.max(1, ...xs.map((x) => x || 0));
    return `<div class="label vt" style="margin-top:14px">${title}</div><div class="spark">${xs.map((x, i) => `<i style="height:${Math.max(2, (100 * (x || 0)) / mx)}%" data-tip="${esc(ser.days[i])}: ${x == null ? 'no data' : indian(x) + ' ' + unit}"></i>`).join('')}</div>`; };
  timeline += spark('Brand searches', 'Your own data: Google searches showing the brand’s name a day (Search Console impressions)', 'impressions') + spark('Website sessions', 'Your own data: website sessions a day (GA4)', 'sessions');
  const fp = v.firstParty; let own = '';
  if (fp?.search || fp?.traffic) {
    const S = fp.search, T = fp.traffic;
    own = `<div class="label vt" style="margin-top:18px">From your own Search Console and GA4</div><ul class="facts">`
      + (S ? `<li><b>${indian(S.impressions)}</b> searches showed the brand’s name and <b>${indian(S.clicks)}</b> clicked through${S.brandShareOfClicks != null ? `, ${pct(S.brandShareOfClicks)} of all the site’s search clicks` : ''}. <span class="muted">Queries containing ${S.terms.map((t) => '“' + esc(t) + '”').join(', ')}.</span></li>` : '')
      + (T ? `<li><b>${indian(T.sessions)}</b> website sessions${T.fromCoverage ? `; <b>${indian(T.fromCoverage)}</b> came from sites that wrote about the subject in these dates` : ''}.</li>` : '')
      + (A.demand || []).map((d) => `<li>${d.survives && Math.abs(d.r) >= 0.3 ? `Days with more mentions were followed by ${d.r > 0 ? 'more' : 'fewer'} ${d.series === 'Brand searches' ? 'brand searches' : 'website sessions'} ${d.lag ? d.lag + ' day' + (d.lag > 1 ? 's' : '') + ' later' : 'the same day'}` : `Mentions did not measurably move ${d.series === 'Brand searches' ? 'brand searches' : 'website sessions'}`} <span class="muted">(r ${signed(d.r)}, q ${d.q == null ? '–' : d.q < 0.001 ? '< 0.001' : d.q.toFixed(3)}, ${d.n} days)</span></li>`).join('')
      + `</ul>`
      + (S?.queries?.length ? `<div class="label vt" style="margin-top:12px">Top searches for the brand</div><div class="tbl">${S.queries.slice(0, 10).map((x) => `<div class="covrow"><div class="top"><span class="name">${esc(x.query)}</span><span class="num">${indian(x.impressions)} shown · ${indian(x.clicks)} clicks</span></div></div>`).join('')}</div>` : '')
      + (T?.referrals?.length ? `<div class="label vt" style="margin-top:12px">Sites that sent visitors</div><div class="tbl">${T.referrals.slice(0, 10).map((x) => `<div class="covrow"><div class="top"><span class="name">${esc(x.source)}${x.covered ? ' <span class="cs covered">covered you</span>' : ''}</span><span class="num">${indian(x.sessions)} sessions</span></div></div>`).join('')}</div>` : '')
      + (fp.notes?.length ? `<p class="warn">${esc(fp.notes.join('; '))}</p>` : '');
  }
  // Spikes the data can vouch for (above the collection trend, significant after testing every day, carried by more
  // than one channel), and below them the busier days that are only fluctuation, so nobody acts on those.
  const conf = (A.anomalies || []).filter((a) => a.confirmed), fluc = (A.anomalies || []).filter((a) => !a.confirmed);
  const anom = (conf.length ? `<ul class="facts">${conf.map((a) => `<li><b>${esc(fDate(Date.parse(a.day + 'T12:00:00+05:30')))}</b>: ${a.n} mentions against about ${Math.round(a.expected)} on the days around it (${a.ratio.toFixed(1)}×, q ${a.q < 0.01 ? '< 0.01' : a.q.toFixed(2)}), across ${Object.keys(a.channels || {}).length} channels; net tone ${signed(a.net)}. <span class="muted">${esc(a.top[0] || '')}</span></li>`).join('')}</ul>` : '<p class="meta">No day is a confirmed spike: none stands above the days around it in more than one channel once every day is tested together.</p>')
    + (fluc.length ? `<p class="meta">Fluctuation, not spikes (do not act on these): ${fluc.slice(0, 6).map((a) => `${esc(fDate(Date.parse(a.day + 'T12:00:00+05:30')))} (${a.n} mentions, ${esc(a.why || '')})`).join('; ')}.</p>` : '');
  const rc = A.recency; const recHTML = rc?.leaning ? `<p class="warn">${esc(rc.note)}</p>` : rc?.late_share != null ? `<p class="meta">Collection is spread across the window: ${pct(rc.late_share)} of dated mentions fall in its last third.</p>` : '';
  const nc = A.narrative_coverage; const ncHTML = nc ? `<p class="meta"><b>${pct(nc.unassigned)} of mentions (${indian(nc.unassigned_n)}) belong to no named narrative</b>${nc.unassigned_reach != null ? `, ${pct(nc.unassigned_reach)} of weighted reach` : ''}; narrative shares are of all mentions, so they add up to ${pct(nc.assigned)}.</p>` : '';
  const RL = A.reliability;
  const relHTML = () => `<div class="label vt" style="margin-top:16px">Run-to-run reliability</div>${RL ? `<div class="kv"><span>Two readings agree on tone</span><span>${rr(RL.tone.agree)} <span class="muted">kappa ${RL.tone.kappa == null ? '–' : RL.tone.kappa.toFixed(2)}</span></span><span>Both call it negative</span><span>${rr(RL.tone.negative)}</span><span>Agree on relevance</span><span>${rr(RL.relevance.agree)}</span><span>Agree on narrative</span><span>${rr(RL.narrative.agree)}</span><span>A fresh reading agrees with the stored tone</span><span>${rr(RL.stored?.tone)}</span><span>Sentiment part across readings</span><span><b>${RL.sentiment_part.a?.toFixed(0)}, ${RL.sentiment_part.b?.toFixed(0)} and ${RL.sentiment_part.stored?.toFixed(0)} (stored)</b> <span class="muted">on this sample: smaller differences between runs are not meaningful</span></span></div><p class="meta">${RL.n} mentions read twice from scratch with the current rules, ${esc(ago(RL.at))}. Agreement is how often the readers repeat themselves, not whether they are right: that is the measured accuracy above.</p>` : '<p class="meta">Not checked yet. The check reads a sample of these mentions twice from scratch and reports how often the two readings agree.</p>'}<button class="btn ghost sm" id="screl" type="button">${RL ? 'Check again' : 'Check reliability'}</button> <span class="meta">about a cent</span>`;
  const AC = A.accuracy; const rr = (r) => (r?.value == null ? '–' : `<b>${pct(r.value)}</b> <span class="muted">(${pct(r.lo)}–${pct(r.hi)}, ${r.n})</span>`);
  const accHTML = AC?.labelled ? `<div class="kv"><span>Tone right</span><span>${rr(AC.tone?.accuracy)}</span><span>Negative readings that are negative</span><span>${rr(AC.tone?.negative?.precision)}</span><span>Negatives found</span><span>${rr(AC.tone?.negative?.recall)}</span><span>Kept mentions that are about the subject</span><span>${rr(AC.relevance?.precision)}</span><span>Dropped mentions that were about it</span><span>${rr(AC.relevance?.wrongly_dropped)}</span><span>Narrative right</span><span>${rr(AC.narrative?.agreement)}</span></div><p class="meta">Against ${indian(AC.labelled)} mentions of this subject labelled by hand, blind to the model’s reading${AC.labelled < AC.target ? `; the check set aims for ${AC.target}, so intervals are still wide` : ''}. Intervals are Wilson 95%. <a href="#/score/${v.id}/check">Label more</a></p>`
    : A.audit?.tone ? `<div class="kv"><span>Tone agrees with the audit</span><span>${rr(A.audit.tone)}</span><span>Both call it negative</span><span>${rr(A.audit.negative)}</span><span>About the subject or not</span><span>${rr(A.audit.relevance)}</span><span>Narrative agrees</span><span>${rr(A.audit.narrative)}</span></div><p class="meta">An independent reader checked ${A.audit.n} of these mentions on their own, ${esc(ago(A.audit.at))}: negative, positive, neutral and dropped readings in equal parts. It is a careful second reader, not ground truth; <a href="#/score/${v.id}/check">hand labels</a> replace it once 100 are done. Intervals are Wilson 95%.</p>${A.audit.disagreements?.length ? `<details><summary class="meta">Where they disagree (${A.audit.disagreements.length})</summary>${A.audit.disagreements.map((d) => `<p class="meta"><b>Scorecard: ${esc(d.ours)} · audit: ${esc(d.audit)}</b> — ${esc(d.text)}${d.url ? ` <a href="${esc(d.url)}" target="_blank" rel="noopener">source</a>` : ''}</p>`).join('')}</details>` : ''}<button class="btn ghost sm" id="scaudit" type="button">Audit again</button> <span class="meta">about a cent</span>`
    : A.audit?.error ? `<p class="meta">The accuracy audit could not run: ${esc(A.audit.error)}</p><button class="btn ghost sm" id="scaudit" type="button">Try again</button>`
    : `<p class="meta">The accuracy audit is running: an independent reader is checking a sample of these mentions. Open the scorecard again in a minute.</p>`;
  const narr = (A.narratives || []).filter((n) => n.id !== 'Unassigned').slice(0, 9).map((n, i) => `<div class="ncard sc" data-drill="narrative::${esc(n.id)}" role="button" tabindex="0"><div class="label" style="color:${V.C(i)}">${pct(n.share)} of mentions · ${indian(n.n)} · ${n.source === 'conversation' ? 'found in the conversation' : 'from the reporting'}</div><b>${esc(n.label)}</b>${n.thesis ? `<p class="meta">${esc(n.thesis)}</p>` : ''}
      <div class="meta">Net tone <span class="v ${toneCls(n.net)}">${signed(n.net)}</span> · ${pct(n.negative)} negative · ${n.late_share >= 0.5 ? 'growing late in the window' : n.late_share < 0.2 ? 'mostly early in the window' : 'steady'}</div>
      <div class="meta">${Object.entries(n.channels).map(([c, x]) => `${esc(chName(c))} ${x}`).join(' · ')}</div></div>`).join('');
  // Only groups that survive the false-discovery correction are shown; the rest are counted.
  const tested = (A.drivers || []).filter((d) => d.p != null); const drivers = tested.filter((d) => d.survives !== false).slice(0, 14); const dHidden = tested.length - tested.filter((d) => d.survives !== false).length;
  const dmax = Math.max(1, ...drivers.map((d) => d.hi || 0));
  const drvHTML = drivers.length ? `<table class="dtab"><thead><tr><th>Where</th><th>Mentions</th><th>Negative (95% interval)</th><th>Lift</th><th>q</th></tr></thead><tbody>${drivers.map((d) => `<tr ${DRILL_KEY[d.dim] ? `class="drill" data-drill="${DRILL_KEY[d.dim]}::${esc(d.value)}"` : ''}><td><span class="muted">${esc(d.dim)}</span> ${esc(d.dim === 'Channel' ? chName(d.value) : d.dim === 'Narrative' ? (A.narratives.find((n) => n.id === d.value)?.label || d.value) : d.value)}</td><td class="n">${d.n}</td>
      <td><span class="ci"><s style="left:${(100 * d.lo) / dmax}%;width:${(100 * (d.hi - d.lo)) / dmax}%"></s><i style="left:${(100 * d.neg) / dmax}%"></i></span> ${pct(d.neg)}</td><td class="n"><b class="${d.lift >= 1.3 ? 'neg' : d.lift <= 0.7 ? 'pos' : ''}">${d.lift == null ? '–' : d.lift.toFixed(2) + '×'}</b></td><td class="n">${d.q == null ? '–' : d.q < 0.001 ? '<0.001' : d.q.toFixed(3)}</td></tr>`).join('')}</tbody></table>` : `<p class="meta">${tested.length ? 'No group differs from the rest once the correction for testing many groups is applied.' : 'Not enough mentions in any group.'}</p>`;
  const lagOK = (A.lagged || []).filter((l) => l.survives !== false); const lagHidden = (A.lagged || []).length - lagOK.length;
  const lag = lagOK.length ? `<ul class="facts">${lagOK.slice(0, 8).map((l) => `<li>${l.lag === 0 ? `<b>${esc(chName(l.a))}</b> and <b>${esc(chName(l.b))}</b> move on the same days` : `<b>${esc(chName(l.lag > 0 ? l.a : l.b))}</b> moves first; <b>${esc(chName(l.lag > 0 ? l.b : l.a))}</b> follows ${Math.abs(l.lag)} day${Math.abs(l.lag) > 1 ? 's' : ''} later`} <span class="muted">r ${l.r.toFixed(2)}, q ${l.q < 0.001 ? '<0.001' : l.q.toFixed(3)}, ${l.n} days${l.r < 0 ? ', inverse' : ''}</span></li>`).join('')}</ul>${lagHidden ? `<p class="meta">${lagHidden} other pair${lagHidden > 1 ? 's' : ''} did not survive the correction for searching seven lags across every pair of channels.</p>` : ''}` : (A.lagged || []).length ? '<p class="meta">No channel pair survives the correction for searching seven lags across every pair of channels.</p>' : '<p class="meta">Needs at least eight days with mentions on two or more channels.</p>';
  const corrKeys = [['daily_pearson', 'Daily series (Pearson)'], ['daily_spearman', 'Daily series (Spearman)'], ['features', 'Mention features']].filter(([k]) => A.corr[k]);
  const ai = A.ai; const aiHTML = ai ? `<table class="dtab"><thead><tr><th>Engine</th><th>Answers</th><th>${isProb ? 'Recognises it' : 'Knows or names it'}</th><th>Place in a top-10 list</th><th>Tone</th><th>How it frames ${isProb ? 'it' : 'the subject'}</th></tr></thead><tbody>${ai.engines.map((e) => `<tr><td><b>${esc(e.engine)}</b></td><td class="n">${e.answers}</td><td><span class="mini"><i class="pos" style="width:${pct(e.mention_rate)}"></i></span> ${pct(e.mention_rate)}</td><td class="n">${e.position ? '#' + (+e.position.toFixed(1)) : '–'}</td><td class="n"><span class="v ${toneCls(e.sentiment)}">${signed(e.sentiment)}</span></td><td class="meta">${esc((e.framing || []).join('; '))}</td></tr>`).join('')}</tbody></table>
    ${ai.by_prompt?.length ? `<div class="label vt" style="margin-top:14px">By question</div><div class="chips">${ai.by_prompt.map((b) => `<span class="chip" data-tip="${esc(b.prompt === 'discovery' ? 'Asked for the best in the category without naming the subject: this is unprompted visibility.' : 'The question names the subject; this measures whether the engine knows it.')}">${esc({ about: 'Who or what it is', reputation: 'Reputation', discovery: 'Unprompted (category list)', news: 'Recent news', causes: 'Causes', solutions: 'Solutions', compare: 'Against competitors', trust: 'Trust and controversies', recommend: 'Would recommend', service: 'Customer service', controversies: 'Controversies', achievements: 'Achievements', influence: 'Influence', affected: 'Who is affected', accountability: 'Who is responsible', data: 'Figures', outlook: 'Outlook' }[b.prompt] || b.prompt)} <b>${pct(b.mention_rate)}</b></span>`).join('')}</div>` : ''}
    ${ai.stability ? `<p class="meta" style="margin-top:10px">Asked each question ${ai.stability.runs} times: the same verdict in <b>${pct(ai.stability.same_verdict)}</b> of ${ai.stability.pairs} cases${ai.stability.tone_sd != null ? `; tone varied by ${ai.stability.tone_sd.toFixed(2)}` : ''}.</p>` : ''}
    ${ai.citations?.length ? `<div class="label vt" style="margin-top:14px">Sources the engines cite</div><div class="chips">${ai.citations.map((c) => `<span class="chip">${esc(c.host)} <b>${c.n}</b></span>`).join('')}</div>` : ''}
    <details class="answers"><summary>Read every answer (${v.ai.length})</summary>${v.ai.map((a) => `<div class="ans"><div class="meta"><b>${esc(a.engine)}</b> · ${esc(a.prompt_kind)} · ${money(a.cost || 0)}</div><p class="meta"><i>${esc(a.prompt)}</i></p><p>${esc(a.answer).replace(/\n/g, '<br>')}</p>${a.citations?.length ? `<p class="meta">${a.citations.slice(0, 8).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc((u.match(/\/\/([^/]+)/) || [])[1] || u)}</a>`).join(' · ')}</p>` : ''}</div>`).join('')}</details>` : '<p class="meta">No AI answers were collected (AI access is not set up in Settings).</p>';
  const sp = v.serp; const serpHTML = sp ? `<div class="kv"><span>Results read</span><span>${sp.results}</span><span>${isProb ? 'Results from official or own sites' : 'Own-site results'}</span><span>${sp.owned}${sp.topOwned ? ` · best at #${sp.topOwned}` : ''}</span><span>Search ads shown</span><span>${sp.ads}</span><span>Google AI overview</span><span>${sp.overview ? 'shown, read as an AI answer' : 'not shown'}</span></div>
    ${sp.paa?.length ? `<div class="label vt" style="margin-top:14px">What people also ask</div><ul class="facts">${sp.paa.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${sp.related?.length ? `<div class="label vt" style="margin-top:14px">Related searches</div><div class="chips">${sp.related.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}` : '<p class="meta">The search page was not read.</p>';
  const words = A.words ? `<div class="twocol"><div><div class="label vt">Words that mark negative mentions</div><div class="chips">${A.words.negative.map((w) => `<span class="chip neg" data-tip="z ${w.z.toFixed(1)} · ${w.neg} negative, ${w.pos} positive">${esc(w.word)}</span>`).join('') || '<span class="meta">None stand out.</span>'}</div></div><div><div class="label vt">Words that mark positive mentions</div><div class="chips">${A.words.positive.map((w) => `<span class="chip pos" data-tip="z ${w.z.toFixed(1)} · ${w.pos} positive, ${w.neg} negative">${esc(w.word)}</span>`).join('') || '<span class="meta">None stand out.</span>'}</div></div></div>` : '<p class="meta">Needs more positive and negative mentions.</p>';
  const tags = A.hashtags?.length ? `<table class="dtab"><thead><tr><th>Hashtag</th><th>Uses</th><th>Tone</th><th>Channels</th></tr></thead><tbody>${A.hashtags.map((t) => `<tr><td><b>${esc(t.tag)}</b></td><td class="n">${t.n}</td><td class="n"><span class="v ${toneCls(t.sentiment)}">${signed(t.sentiment)}</span></td><td class="meta">${Object.entries(t.channels).map(([c, n]) => `${esc(chName(c))} ${n}`).join(' · ')}</td></tr>`).join('')}</tbody></table>` : '<p class="meta">No hashtags in these mentions.</p>';
  const cost = v.cost.rows.length ? v.cost.rows.slice(0, 10).map((r) => `<div class="hbar" style="grid-template-columns:220px 1fr 70px"><span>${esc(r.stage.replace(/^scorecard: /, ''))} <span class="muted">${esc({ apify: 'collection', model: 'AI', youtube: 'video API' }[r.kind] || r.kind)}</span></span><span class="b"><i style="width:${Math.max(1, (100 * r.cost) / Math.max(0.0001, v.cost.rows[0].cost))}%"></i></span><span class="v">${money(r.cost)}</span></div>`).join('') : '';
  return `<div class="col">
    ${A.readiness ? section(0, 'Can you decide on this?', readyHTML(A.readiness)) : ''}
    ${A.profile ? section(0, 'What we understood about the request', profileHTML(A.profile)) : ''}
    ${section(0, S.name, `<div class="schero"><div class="scgauge"><svg viewBox="0 0 140 140" width="160" height="160" role="img" aria-label="${esc(S.name)} ${S.value == null ? 'not available' : Math.round(S.value)} of 100"><circle r="58" cx="70" cy="70" fill="none" stroke="var(--track)" stroke-width="14"/><circle class="arc" r="58" cx="70" cy="70" fill="none" stroke="${isProb ? 'var(--neg)' : 'var(--pos)'}" stroke-width="14" stroke-linecap="round" stroke-dasharray="${(S.value || 0) / 100 * 364.4} 364.4" transform="rotate(-90 70 70)"/>${S.lo != null ? `<text x="70" y="72" text-anchor="middle" class="dc" style="font-size:26px">${Math.round(S.lo)}–${Math.round(S.hi)}</text><text x="70" y="92" text-anchor="middle" class="ds">of 100 · best ${Math.round(S.value)}</text>` : `<text x="70" y="74" text-anchor="middle" class="dc">${S.value == null ? '–' : '~' + Math.round(S.value)}</text><text x="70" y="94" text-anchor="middle" class="ds">of 100, rough</text>`}</svg>
      <div><div class="h3">${esc(S.band || '')}</div><div class="meta">${S.lo != null ? `Between <b>${Math.round(S.lo)} and ${Math.round(S.hi)}</b> (90% range over the mentions); ${Math.round(S.value)} is only the best estimate` : 'Too few mentions for a range: a rough indication only'} · ${indian(S.n)} mentions</div>${S.core ? `<div class="meta"><b>Core score ${S.core.lo != null ? `${Math.round(S.core.lo)}–${Math.round(S.core.hi)}` : '~' + Math.round(S.core.value)}</b>: the parts every run measures, comparable across runs and subjects</div>` : ''}${A.movement ? `<div class="meta" style="margin-top:6px">${A.movement.real ? '<b>Real change:</b> ' : '<b>No real change:</b> '}${esc(A.movement.statement)}</div>` : ''}${S.missing?.length ? `<div class="meta">Measures ${Math.round(100 * S.measured)}% of its formula; not measured, counted as neutral: ${esc(S.missing.join(', ').toLowerCase())}</div>` : ''}${S.own ? `<div class="meta">Tone leaves out the subject’s own ${indian(S.own)} posts and ads</div>` : ''}</div></div>
      <div class="sccomps">${comp}</div></div>${toneSplit}<p class="meta">Each component is shown with its weight; hover for how it is computed. ${isProb ? 'Higher means more severe.' : 'Higher means a stronger reputation.'} The score is computed statistically from the mentions, not written by AI.</p>`)}
    ${A.press ? section(0, 'Press and earned media', pressHTML(A.press)) : ''}
    ${section(0, 'Measured accuracy', accHTML + relHTML())}
    ${section(1, 'What the numbers say', `<ul class="facts big">${A.statements.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`)}
    ${section(2, 'Share of voice', `<div class="threecol">${sov('channel', 'By channel')}${sov('media', 'Earned, owned, paid, shared, AI')}${sov('segment', 'By audience')}</div><p class="meta">Shares are weighted by reach and source tier. Click a row in any table below to filter by it.</p>`)}
    ${section(3, 'Every channel', (v.ratings?.length ? `<div class="label vt">Star ratings in these dates, from connected accounts and listings</div><div class="tbl">${v.ratings.map((r) => `<div class="covrow"><div class="top"><span class="name">${esc(r.platform)}</span><span class="num"><b>${r.avg.toFixed(1)}</b> ★ average</span></div><span class="meta">${indian(r.n)} rated review${r.n === 1 ? '' : 's'} · ${Math.round(100 * r.high)}% four or five stars · ${Math.round(100 * r.low)}% one or two</span></div>`).join('')}</div>` : '') + tbl('channel', 'Channel', chName) + tbl('platform', 'Platform', plName))}
    ${section(4, 'Over time', `${timeline || '<p class="meta">Mentions fall on too few days to draw.</p>'}${own}${recHTML}<div class="label vt" style="margin-top:14px">Days that stand out</div>${anom}`)}
    ${section(5, 'Narratives', narr ? `${ncHTML}<div class="ncards">${narr}</div>` : '<p class="meta">No narratives were mapped for these mentions.</p>')}
    ${section(6, 'Audience, places and language', `${tbl('segment', 'Audience')}${tbl('geo', 'Place')}${tbl('lang', 'Language', (x) => LANGS[x] || x)}${tbl('emotion', 'Emotion')}<p class="meta">Audience is the kind of speaker; age and gender are not published for public posts and are not guessed. Place is what a mention names, where its author or outlet is from, or, for a brand, the city of the dealer or store it names.</p>${isProb ? '' : dealerHTML(v)}${isProb ? '' : `<details class="ev"><summary>Dealer and store locations${v.dealers?.length ? ` (${v.dealers.length})` : ''}</summary><p class="meta">One per line, name then city: “Classic Legends Indiranagar, Bengaluru”. A mention that names one is placed in its city on the next refresh. Connected business profiles are used as well.</p><textarea id="scdealers" rows="5" style="width:100%">${esc((v.dealers || []).join('\n'))}</textarea><button class="btn ghost sm" id="scdealsave" type="button">Save locations</button></details>`}`)}
    ${section(7, 'What drives negativity', `${drvHTML}<p class="meta">Lift is a group’s negative share against the overall share. Each group is tested against the rest (chi-square, or Fisher exact for small counts), and q is its p-value after the Benjamini–Hochberg correction for testing ${tested.length} groups at once; groups with q of 0.05 or more are left out${dHidden ? ` (${dHidden} here)` : ''}. Intervals are Wilson 95%.</p>`)}
    ${section(8, 'Correlations', `<div class="seg" role="group" aria-label="Matrix">${corrKeys.map(([k, n], i) => `<button type="button" data-corr="${k}" aria-pressed="${i === 0}">${n}</button>`).join('')}</div><div id="corrbox">${corrKeys.length ? corrHTML(A.corr[corrKeys[0][0]]) : '<p class="meta">Needs at least five days, or twenty mentions.</p>'}</div>
      <div class="label vt" style="margin-top:18px">Which channel moves first (lagged correlation of day-to-day changes, up to three days)</div>${lag}`)}
    ${section(9, 'Crosstabs', A.crosstabs.length ? `<div class="seg" role="group" aria-label="Crosstab">${A.crosstabs.map((c, i) => `<button type="button" data-ct="${i}" aria-pressed="${i === 0}">${esc(DIM_NAME[c.row] || ucf(c.row))} × ${esc(DIM_NAME[c.col] || ucf(c.col))}</button>`).join('')}</div><div id="ctbox">${crossHTML(A.crosstabs[0])}</div>` : '<p class="meta">Not enough variety for a crosstab.</p>')}
    ${section(10, 'AI answer engines', aiHTML)}
    ${section(11, 'Google’s results page', serpHTML)}
    ${section(12, 'Words and hashtags', `${words}<div class="label vt" style="margin-top:18px">Hashtags</div>${tags}`)}
    ${section(13, 'Outlets and voices', `<div>${tbl('outlet', 'Outlet or account')}${A.voices?.length ? `<div><div class="label vt">Named public accounts</div><table class="dtab"><thead><tr><th>Account</th><th>Mentions</th><th>Net tone</th></tr></thead><tbody>${A.voices.map((r) => `<tr><td>${esc(r.key)}</td><td class="n">${r.n}</td><td class="n"><span class="v ${toneCls(r.net)}">${signed(r.net)}</span></td></tr>`).join('')}</tbody></table></div>` : ''}</div>`)}
    ${section(14, 'Every mention', `<div class="seg" role="group" aria-label="Sort">${[['reach', 'Most reach'], ['recent', 'Most recent'], ['negative', 'Most negative'], ['positive', 'Most positive']].map(([k, n], i) => `<button type="button" data-sort="${k}" aria-pressed="${i === 0}">${n}</button>`).join('')}</div><div id="mentbox" class="ments"></div><div id="mentpage" class="btnrow"></div>`)}
    ${section(15, 'Cost of this run', `${cost}<p class="meta">Every AI call, collection run and API unit, from the cost ledger. Total ${money(v.cost.total)}${v.cost.saved ? `; ${money(v.cost.saved)} saved by re-using cached results` : ''}.</p>`)}
  </div>`;
}

function corrHTML(M) {
  if (!M?.vars?.length) return '<p class="meta">Not enough data for this matrix.</p>';
  const n = M.vars.length; const short = (s) => s.replace(' volume', '').replace('Channel: ', '').replace('Emotion: ', '').replace('Media: ', '');
  const cells = M.vars.map((a, i) => `<div class="cl rl" title="${esc(a)}">${esc(chName(short(a)) || short(a))}</div>${M.vars.map((b, j) => { const r = M.r[i][j], p = M.p[i][j];
    return `<div class="cc${i === j ? ' diag' : ''}" style="background:${i === j ? 'var(--track)' : divColor(r)}" data-tip="${esc(a)} × ${esc(b)}\n${r == null ? 'not enough data' : `r ${r.toFixed(2)}, p ${p < 0.001 ? '<0.001' : p.toFixed(3)}${p < 0.05 ? ' (significant)' : ''}`}">${i === j || r == null ? '' : `${r.toFixed(1).replace('-0.0', '0.0').replace(/^0\./, '.').replace(/^-0\./, '−.')}${p < 0.05 ? '<sup>•</sup>' : ''}`}</div>`; }).join('')}`).join('');
  return `<div class="corr" style="grid-template-columns:minmax(110px,170px) repeat(${n}, minmax(24px, 1fr))"><div></div>${M.vars.map((b) => `<div class="cl ch"><span>${esc(chName(short(b)) || short(b))}</span></div>`).join('')}${cells}</div>
    <div class="corrleg meta"><span class="sw" style="background:${divColor(-1)}"></span> −1 move apart <span class="sw" style="background:${divColor(0)}"></span> 0 <span class="sw" style="background:${divColor(1)}"></span> +1 move together · • p &lt; 0.05 · ${M.n} ${M.vars.some((x) => x.includes('volume')) ? 'days' : 'mentions'}</div>`;
}

function crossHTML(C) {
  if (!C) return '';
  const lab = (k, x) => (k === 'channel' ? chName(x) : k === 'lang' ? LANGS[x] || x : ucf(x));
  return `<div class="ctab" style="grid-template-columns:minmax(120px,190px) repeat(${C.cols.length}, minmax(64px,1fr))"><div></div>${C.cols.map((c) => `<div class="cl ch2">${esc(lab(C.col, c))}</div>`).join('')}
    ${C.rows.map((r, i) => `<div class="cl rl">${esc(lab(C.row, r))}</div>${C.cols.map((c, j) => { const z = C.resid[i][j]; return `<div class="cc" style="background:${divColor(z, 4)}" data-tip="${esc(lab(C.row, r))} × ${esc(lab(C.col, c))}\n${C.counts[i][j]} mentions, ${pct(C.rowpct[i][j])} of the row\nstandardised residual ${z.toFixed(1)}${Math.abs(z) >= 2 ? ' (over- or under-represented)' : ''}">${pct(C.rowpct[i][j])}</div>`; }).join('')}`).join('')}</div>
    <p class="meta">Cells show the share of each row; colour is the standardised residual (blue: more than chance, red: fewer). Chi-square ${C.chi2.toFixed(1)}, ${C.dof} degrees of freedom, p ${C.p < 0.001 ? '<0.001' : C.p.toFixed(3)}, q ${C.q == null ? '–' : C.q < 0.001 ? '<0.001' : C.q.toFixed(3)} after correcting for the eight crosstabs${C.survives === false ? ' — <b>not a finding</b>: it does not survive the correction (or too many cells are small)' : ''}; Cramér’s V ${C.cramers_v.toFixed(2)} (${C.cramers_v >= 0.3 ? 'strong' : C.cramers_v >= 0.15 ? 'moderate' : 'weak'} association); ${C.n} mentions.</p>`;
}

// ---------- Written readings: how to read each section, what it means, what to do.
const SEC_KEY = { 'Reputation score': 'score', 'Severity score': 'score', 'What the numbers say': 'findings', 'Share of voice': 'share_of_voice', 'Every channel': 'channels', 'Over time': 'time', Narratives: 'narratives',
  'Audience, places and language': 'audience', 'What drives negativity': 'drivers', Correlations: 'correlations', Crosstabs: 'crosstabs', 'AI answer engines': 'ai', 'Google’s results page': 'search', 'Words and hashtags': 'words', 'Outlets and voices': 'outlets' };
const SEC_NAME = Object.fromEntries(Object.entries(SEC_KEY).filter(([n]) => n !== 'Severity score').map(([n, k]) => [k, n === 'Reputation score' ? 'The score' : n]));
function addXpl() {
  $$('#scbody section').forEach((sec) => { const t = ($('header .label', sec)?.textContent || '').replace(/^[IVXL]+/, '').trim(); const k = SEC_KEY[t]; if (k) { sec.id = 'sec-' + k; sec.insertAdjacentHTML('beforeend', `<div class="xpl" data-x="${k}"></div>`);
    $('header', sec).insertAdjacentHTML('beforeend', `<button type="button" class="btn link secdl" data-secdl="${k}" title="Download this section as PDF or Word">Download section</button>`); } });
  $('#scbody section')?.insertAdjacentHTML('afterend', `<section class="section planbox" id="sec-plan"><header><span class="label">What it means and what to do</span></header><div id="xplan"></div></section>`);
}
const PRI = { high: 'High', medium: 'Medium', low: 'Low' };
const actList = (acts) => (acts?.length ? `<ol class="acts">${acts.map((a) => `<li><span class="pri p-${a.priority}">${PRI[a.priority] || ''}</span><div><b>${esc(a.do)}</b><div class="meta">${esc(a.why)}</div><div class="meta">Owner: ${esc(a.owner)} · Measure: ${esc(a.measure)}</div></div></li>`).join('')}</ol>` : '<p class="meta">Nothing in this section calls for action.</p>');
function fillExplain(X) {
  // Readings written before p-values were quoted as <0.001 say "p 0".
  X = JSON.parse(JSON.stringify(X).replace(/\bp( =)? 0(?![.\d])/g, 'p < 0.001'));
  const P = X.plan;
  $('#xplan').innerHTML = `<h3 class="h3">${esc(P.headline)}</h3><p class="lede" style="font-size:17px">${esc(P.summary)}</p>
    <div class="twocol" style="margin-top:12px"><div><div class="label vt">Strengths</div><ul class="facts">${P.strengths.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">None stand out.</li>'}</ul></div><div><div class="label vt">Shortcomings</div><ul class="facts">${P.shortcomings.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">None stand out.</li>'}</ul></div></div>
    <div class="label vt" style="margin-top:8px">Action plan, most important first</div>
    <table class="dtab plan"><thead><tr><th>Priority</th><th>Action</th><th>Owner</th><th>When</th><th>Measure</th></tr></thead><tbody>${P.priorities.map((a) => `<tr><td><span class="pri p-${a.priority}">${PRI[a.priority]}</span></td><td><b>${esc(a.do)}</b><div class="meta">${esc(a.why)} <a href="#sec-${a.section}" data-jump="${a.section}">${esc(SEC_NAME[a.section] || '')} →</a></div></td><td>${esc(a.owner)}</td><td>${esc(a.horizon)}</td><td class="meta">${esc(a.measure)}</td></tr>`).join('')}</tbody></table>
    <p class="meta">Written from the numbers on this page. Every figure it used was checked against the analysis${X.removed ? `; ${X.removed} sentence${X.removed > 1 ? 's' : ''} carrying a figure not in the data ${X.removed > 1 ? 'were' : 'was'} removed` : ''}. Cost ${money(X.cost || 0)}.</p>`;
  $$('[data-jump]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); $('#sec-' + a.dataset.jump)?.scrollIntoView({ behavior: 'smooth' }); }));
  $$('.xpl[data-x]').forEach((el) => { const S = X.sections?.[el.dataset.x]; if (!S) return;
    el.innerHTML = `<details class="xpl-box" open><summary><span>How to read this · what it means · what to do</span><span class="conf c-${S.confidence}">${esc(S.confidence)} confidence</span></summary>
      <div class="xg"><div><div class="label">How to read it</div><p>${esc(S.read)}</p></div><div><div class="label">What it means</div><p>${esc(S.means)}</p></div></div>
      <div class="label" style="margin-top:6px">What to do</div>${actList(S.actions)}${S.caveat ? `<p class="meta"><b>Caveat:</b> ${esc(S.caveat)}</p>` : ''}</details>`; });
}

// ---------- Report downloads: PDF or Word, for everything or the current slice, any sections.
function openReport(id, v, F, only, A) {
  const sheet = $('#sheet'), panel = $('#sheetpanel');
  const has = Object.values(F).some((x) => x?.length);
  const sliceText = has ? Object.entries(F).filter(([, x]) => x?.length).map(([k, x]) => `${DIM_NAME[k]}: ${x.map((y) => (k === 'channel' ? chName(y) : k === 'narrative' ? (A?.narratives?.find((n) => n.id === y)?.label || y) : y)).join(', ')}`).join(' · ') : '';
  const keys = Object.keys(SEC_NAME);
  panel.innerHTML = `<div class="label">Download a report</div><h2 class="h2" id="sheettitle" style="margin-top:6px">${esc(v.entity)}</h2>
    <div class="dlgrid">
      <fieldset><legend class="label">Format</legend><label class="opt"><input type="radio" name="dlf" value="pdf" checked> <b>PDF</b> <span class="meta">designed for reading and printing, A4</span></label><label class="opt"><input type="radio" name="dlf" value="docx"> <b>Word (.docx)</b> <span class="meta">editable, same charts and tables</span></label></fieldset>
      <fieldset><legend class="label">Slice</legend>${has ? `<label class="opt"><input type="radio" name="dls" value="view" checked> <b>This view</b> <span class="meta">${esc(sliceText)}</span></label>` : ''}<label class="opt"><input type="radio" name="dls" value="all" ${has ? '' : 'checked'}> <b>Everything</b> <span class="meta">all ${indian(v.mentions)} mentions, no filters</span></label></fieldset>
      <fieldset class="secs"><legend class="label">Sections <button type="button" class="btn link" id="dlall">All</button> <button type="button" class="btn link" id="dlnone">None</button></legend>${keys.map((k) => `<label class="opt"><input type="checkbox" name="dlsec" value="${k}" ${!only || only === k ? 'checked' : ''}> ${esc(SEC_NAME[k])}</label>`).join('')}</fieldset>
      <fieldset><legend class="label">Include</legend><label class="opt"><input type="checkbox" name="dlx" value="plan" checked> What it means and the action plan</label><label class="opt"><input type="checkbox" name="dlx" value="readings" checked> The reading under each section</label><label class="opt"><input type="checkbox" name="dlx" value="mentions" ${only ? '' : 'checked'}> Appendix: mentions with most reach <select id="dlm"><option>20</option><option selected>40</option><option>100</option><option>200</option></select></label>
        <p class="meta" id="dlxnote"></p></fieldset>
    </div>
    <div class="btnrow"><button class="btn" type="button" id="dlgo">Download <span class="arr" aria-hidden="true">→</span></button><button class="btn ghost" type="button" id="dlno">Cancel</button><span class="meta" id="dlstat"></span></div>`;
  const filters = () => ($('input[name=dls]:checked', panel)?.value === 'view' ? F : {});
  const qsOf = (f) => Object.entries(f).filter(([, x]) => x?.length).map(([k, x]) => `${k}=${encodeURIComponent(x.join('|'))}`).join('&');
  // Readings exist per slice: say so when the chosen slice has none yet.
  const note = async () => { const X = await api(`/api/scorecards/${id}/explain${qsOf(filters()) ? '?' + qsOf(filters()) : ''}`).catch(() => null); $('#dlxnote').innerHTML = X?.state === 'ready' ? 'This slice has a written reading.' : `This slice has no written reading yet, so the report will carry the numbers and charts only. <button type="button" class="btn link" id="dlwrite">Write it first (about ${money(X?.estimate?.est || 0)})</button>`;
    $('#dlwrite')?.addEventListener('click', async () => { await api(`/api/scorecards/${id}/explain${qsOf(filters()) ? '?' + qsOf(filters()) : ''}`, { method: 'POST' }); $('#dlxnote').textContent = 'Writing the reading; download when it is ready (a minute or two).'; const t = setInterval(async () => { const X2 = await api(`/api/scorecards/${id}/explain${qsOf(filters()) ? '?' + qsOf(filters()) : ''}`).catch(() => null); if (X2?.state !== 'running') { clearInterval(t); note(); } }, 5000); }); };
  note(); $$('input[name=dls]', panel).forEach((r) => r.addEventListener('change', note));
  $('#dlall').onclick = () => $$('input[name=dlsec]', panel).forEach((c) => (c.checked = true));
  $('#dlnone').onclick = () => $$('input[name=dlsec]', panel).forEach((c) => (c.checked = false));
  const done = () => { sheet.classList.remove('open'); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  sheet.classList.add('open'); document.addEventListener('keydown', onKey); $('.scrim', sheet).onclick = done; $('#dlno').onclick = done;
  $('#dlgo').onclick = async () => {
    const secs = $$('input[name=dlsec]:checked', panel).map((c) => c.value); if (!secs.length) { $('#dlstat').textContent = 'Choose at least one section.'; return; }
    const fmt = $('input[name=dlf]:checked', panel).value; const ex = $$('input[name=dlx]:checked', panel).map((c) => c.value);
    const url = `/api/scorecards/${id}/report.${fmt}?${[qsOf(filters()), `sections=${secs.length === keys.length ? '' : secs.join(',')}`, `extras=${ex.join(',')}`, `mentions=${$('#dlm').value}`].filter(Boolean).join('&')}`;
    $('#dlgo').disabled = true; $('#dlstat').innerHTML = `<span class="spin" aria-hidden="true"></span> Building the ${fmt === 'pdf' ? 'PDF' : 'Word file'}… about ${fmt === 'pdf' ? '15' : '8'} seconds.`;
    try {
      const r = await fetch(url); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Download failed (' + r.status + ')');
      const blob = await r.blob(); const name = (r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `scorecard.${fmt}`;
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      $('#dlstat').textContent = `Downloaded ${name}.`; setTimeout(done, 900);
    } catch (e) { $('#dlstat').textContent = e.message; } finally { $('#dlgo').disabled = false; }
  };
}

// The DigiMarks mark animates with SMIL; for readers who ask for reduced motion it holds still at the moment every
// channel is lit and every footprint is down.
{
  const mark = document.querySelector('.dm-mark');
  const still = () => { try { mark.pauseAnimations(); mark.setCurrentTime(5.9); } catch {} };
  const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (mark && mq?.matches) still();
  mq?.addEventListener?.('change', (e) => { if (!mark) return; if (e.matches) still(); else try { mark.unpauseAnimations(); } catch {} });
}
