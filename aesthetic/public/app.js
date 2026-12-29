/* Aesthetic+ front end. No framework: one state object, small render functions,
   and an SSE stream for the live run. */
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const arr = x => Array.isArray(x) ? x : [];
const txt = v => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);

const S = { state: null, run: null, runData: null, es: null, view: 'new', guideline: null, models: null, refs: null, vis: null, visLoading: null };

/* Every call the interface makes.
   A request that cannot reach the server is not an error to show the user —
   it is a pause. It retries, quietly at first and then with a banner, until
   the connection comes back, and only a real HTTP answer (400, 404, 500) is
   ever surfaced as a failure. A GET is safe to retry forever; anything that
   changes something is retried a bounded number of times, because "did my
   study start?" must not become ambiguous. */
async function api(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const safe = method === 'GET' || method === 'HEAD';
  // `retries` lets a caller whose request must not be repeated (a build,
  // which is held open until it finishes) opt out of the automatic retry.
  const { retries, ...init } = opts;
  const limit = safe ? Infinity : (retries != null ? retries : 6);
  let attempt = 0;
  for (;;) {
    try {
      const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...init });
      const ct = r.headers.get('content-type') || '';
      const body = ct.includes('json') ? await r.json() : await r.text();
      if (r.status === 401 && await signIn()) continue;
      if (!r.ok) {
        // 502/503/504 from a proxy mean the server is not there yet, which is
        // the same situation as a dropped connection.
        if ([502, 503, 504].includes(r.status) && attempt < limit) { await offlineBackoff(++attempt, path); continue; }
        goOnline();
        throw new Error((body && body.error) || `HTTP ${r.status}`);
      }
      goOnline();
      return body;
    } catch (e) {
      // A TypeError from fetch is the browser saying it could not connect. An
      // Error we threw ourselves above is a real answer and must propagate.
      const unreachable = (e instanceof TypeError) || /Failed to fetch|NetworkError|Load failed/i.test(e.message || '');
      if (!unreachable || attempt >= limit) { if (!unreachable) goOnline(); throw e; }
      await offlineBackoff(++attempt, path);
    }
  }
}

/* A deployed copy runs with AP_TOKEN, and every API call answers 401 until the
   browser holds the session cookie. One dialog serves every call that hit it,
   so a page load asks once rather than once per request. It resolves only on a
   token the server accepted; there is nothing to do here without one. */
let signingIn = null;
function signIn() {
  return signingIn || (signingIn = new Promise(resolve => {
    const d = document.createElement('dialog');
    d.innerHTML = '<form><p><b>Sign in</b> — this Aesthetic+ is protected by an access token.</p>' +
      '<p><input type="password" autocomplete="current-password" aria-label="Access token" placeholder="Access token" required></p>' +
      '<p class="err" role="alert" hidden>That is not the access token.</p><button>Sign in</button></form>';
    d.oncancel = e => e.preventDefault();
    d.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: d.querySelector('input').value.trim() }) }).catch(() => null);
      if (!r || !r.ok) { d.querySelector('.err').hidden = false; return; }
      d.close(); d.remove(); signingIn = null; resolve(true);
    };
    document.body.append(d);
    d.showModal();
  }));
}

/* A page preview is rendered at desktop width (1200px) and scaled to its box.
   A fixed scale left an empty strip beside it on a wide card and cut the page
   off on a narrow one, so the scale is set from the box's real width (--fit),
   and kept right as the window or the layout changes. One observer serves
   every preview, wherever it is drawn. */
const PREVIEW_W = 1200;
const previewFit = new ResizeObserver(entries => {
  for (const e of entries) e.target.style.setProperty('--fit', (e.contentRect.width / PREVIEW_W).toFixed(4));
});
let previewScan = 0;
new MutationObserver(() => {
  if (previewScan) return;
  previewScan = requestAnimationFrame(() => {
    previewScan = 0;
    for (const el of document.querySelectorAll('.opt-thumb:not([data-fit]), .pv-stage:not([data-fit])')) {
      el.dataset.fit = '1';
      previewFit.observe(el);
    }
  });
}).observe(document.body, { childList: true, subtree: true });

// ---- connection state -------------------------------------------------------
const CONN = { offline: false, since: 0, attempt: 0, timer: null };
function goOffline(path) {
  if (!CONN.offline) { CONN.offline = true; CONN.since = Date.now(); }
  renderConn(path);
}
function goOnline() {
  if (!CONN.offline) return;
  const was = Date.now() - CONN.since;
  CONN.offline = false; CONN.attempt = 0;
  renderConn();
  toast(`Back online after ${was < 60000 ? Math.round(was / 1000) + 's' : Math.round(was / 60000) + 'm'} — nothing was lost.`);
  // Pick up whatever changed while we were away.
  if (S.run) refreshRun().catch(() => {});
  loadRecent().catch(() => {});
}
function renderConn() {
  let el = $('#conn');
  if (!CONN.offline) { if (el) el.remove(); document.body.classList.remove('is-offline'); return; }
  document.body.classList.add('is-offline');
  if (!el) {
    el = document.createElement('div');
    el.id = 'conn';
    el.className = 'conn';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  const secs = Math.round((Date.now() - CONN.since) / 1000);
  el.innerHTML = `<span class="spin" aria-hidden="true"></span>
    <span><strong>Waiting for the connection</strong> — ${secs < 60 ? secs + 's' : Math.floor(secs / 60) + 'm ' + (secs % 60) + 's'}.
    Any study still running on the server keeps going; this page reconnects on its own and nothing is lost.</span>
    <button class="chip" id="connRetry">Try now</button>`;
  const btn = $('#connRetry');
  if (btn) btn.onclick = () => { CONN.attempt = 0; api('/api/health').catch(() => {}); };
}
function offlineBackoff(attempt, path) {
  goOffline(path);
  CONN.attempt = attempt;
  if (!CONN.timer) CONN.timer = setInterval(() => { if (CONN.offline) renderConn(); else { clearInterval(CONN.timer); CONN.timer = null; } }, 1000);
  // Brisk while it is probably brief, then relaxed.
  const wait = attempt <= 5 ? 1500 : attempt <= 12 ? 4000 : 10000;
  return new Promise(r => setTimeout(r, wait));
}
let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast on' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, bad ? 7000 : 3600);
}
function show(view) {
  S.view = view;
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'view-' + view));
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  if (view === 'models') loadModels();
  if (view === 'refs') loadRefs();
  if (view === 'settings') renderSettings();
  if (view === 'figma') loadFigmaRuns();
  // Always fresh: the Studio is not redrawn while hidden, and the Visualiser
  // must not show a build or a plan from before the last change.
  if (view === 'visualiser') loadVis(true);
  if (view === 'studio' && S.run) refreshRun().catch(() => {});
  if (view !== 'visualiser') clearTimeout(VIS.poll);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.view); });

// ------------------------------------------------------------- bootstrap --
async function boot() {
  S.state = await api('/api/state');
  renderPills();
  renderChecks();
  renderTunables();
  for (let i = 0; i < 6; i++) {
    const d = document.createElement('label');
    d.innerHTML = `<input name="competitor" placeholder="competitor ${i + 1}">`;
    $('#comps').appendChild(d);
  }
  const t = S.state.tunables;
  for (const [k, v] of Object.entries({ brand_pages: t.brand_pages, mobile_pages: 2, ref_target: t.ref_target,
    ref_measure: t.ref_measure, options_per_aspect: t.options_per_aspect, competitor_pages: t.competitor_pages, ref_pages: t.ref_pages })) {
    const el = document.querySelector(`[name="${k}"]`);
    if (el) el.value = v;
  }
  loadRecent();
  loadBrands();
  const last = localStorage.getItem('ap-run');
  if (last) openRun(+last, { quiet: true });
}
function renderPills() {
  const s = S.state;
  const h = s.harness || {};
  const or = s.keys.openrouter_key || {}, an = s.keys.anthropic_key || {};
  const p = [];
  const harness = { cls: h.ok ? (h.warning ? 'warn' : 'ok') : 'bad', title: h.warning || h.error || h.python || '',
    text: h.ok ? `Chrome + Selenium${h.scrapy ? ' + Scrapy' : ' (no Scrapy)'}` : 'harness not ready' };
  const openrouter = { cls: or.set && !or.bad ? 'ok' : 'bad', text: `OpenRouter ${or.set ? (or.bad ? 'bad key' : 'ready') : 'missing'}` };
  const anthropic = an.set ? { cls: an.bad ? 'bad' : 'ok', text: `Anthropic ${an.bad ? 'bad key' : 'ready'}` } : null;
  const all = [harness, openrouter, anthropic].filter(Boolean);
  /* Four green pills say one thing — "ready" — and crowd the tabs out of the
     bar. When everything is healthy it is said once, with the detail on hover;
     anything that needs attention still gets a pill of its own. */
  if (all.every(x => x.cls === 'ok')) {
    p.push(`<span class="pill ok" tabindex="0" title="${esc(all.map(x => x.text).join(' · ') + ` · ${s.catalogue.count} models`)}">Ready · ${s.catalogue.count} models</span>`);
  } else {
    for (const x of all) if (x.cls !== 'ok') p.push(`<span class="pill ${x.cls}" title="${esc(x.title || '')}">${esc(x.text)}</span>`);
    p.push(`<span class="pill">${s.catalogue.count} models</span>`);
  }
  $('#pills').innerHTML = p.join('');
}
function renderChecks() {
  const aspects = S.state.agents.filter(a => a.aspect);
  $('#checks').innerHTML = aspects.map(a => `
    <label class="check on" data-key="${a.key}">
      <input type="checkbox" name="scope" value="${esc(a.key)}" checked>
      <span><b>${esc(a.n)}. ${esc(a.name)}</b><em>${esc(a.objective.slice(0, 190))}…</em></span>
    </label>`).join('');
  $('#checks').addEventListener('change', e => {
    const l = e.target.closest('.check');
    if (l) l.classList.toggle('on', e.target.checked);
    countScope();
  });
  countScope();
}
const countScope = () => {
  const n = $$('[name="scope"]:checked').length;
  $('#scopeCount').textContent = `${n} of 6 aspects` + (S.models ? ` · about ${estimate(n)} in model spend` : '');
  estimateNote();
};
/* A rough, honest figure rather than a surprise on the invoice: each aspect
   agent is one call on its own model, plus the four support agents. */
function estimate(aspects) {
  if (!S.models) return '';
  const byKey = Object.fromEntries(S.models.agents.map(a => [a.key, a]));
  const priceOf = k => {
    const a = byKey[k]; if (!a) return 0.2;
    const m = (a.rosters[a.provider] || []).find(x => x.id === a.selected);
    return m ? m.runUsd : 0.2;
  };
  const picked = $$('[name="scope"]:checked').map(c => c.value);
  const total = picked.reduce((t, k) => t + priceOf(k), 0)
    + ['brand', 'reference', 'artdirection', 'critic'].reduce((t, k) => t + priceOf(k) * 0.6, 0);
  return '$' + total.toFixed(2);
}
async function estimateNote() {
  if (!S.models) { try { S.models = await api('/api/models'); } catch { return; } countScope(); }
}
$('#allOn').onclick = () => { $$('[name="scope"]').forEach(c => { c.checked = true; c.closest('.check').classList.add('on'); }); countScope(); };
$('#allOff').onclick = () => { $$('[name="scope"]').forEach(c => { c.checked = false; c.closest('.check').classList.remove('on'); }); countScope(); };

// --------------------------------------------------------------- form 1 ---
$('#uploadBtn').onclick = () => $('#guideline').click();
$('#guideline').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  $('#guidelineOut').innerHTML = `<span class="muted">Reading ${esc(f.name)}…</span>`;
  const data = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
  try {
    const r = await api('/api/upload', { method: 'POST', body: JSON.stringify({ filename: f.name, data }) });
    S.guideline = r;
    const p = r.parsed;
    $('#guidelineOut').innerHTML = `<b>${esc(r.name)}</b> — ${(r.bytes / 1024).toFixed(0)} KB, ${p.chars.toLocaleString()} characters read`
      + (p.needsVision ? `<div class="muted small">No text layer — it will be read by the vision model during the study.</div>` : '')
      + (p.fonts.length ? `<div>${p.fonts.map(x => `<span class="tag">${esc(x.name)}</span>`).join('')}</div>` : '')
      + (p.colours.length ? `<div>${p.colours.map(c => `<span class="tag" style="background:${esc(c.hex)};color:#fff;border:0">${esc(c.hex)}</span>`).join('')}</div>` : '')
      + (p.rules.length ? `<div class="muted small">${p.rules.length} stated rules, e.g. “${esc(p.rules[0].slice(0, 110))}”</div>` : '')
      + (p.error ? `<div class="muted small">${esc(p.error)}</div>` : '');
    if (p.fonts.length && !$('[name="font_family"]').value) $('[name="font_family"]').value = p.fonts[0].name;
  } catch (err) { $('#guidelineOut').innerHTML = `<span class="muted">${esc(err.message)}</span>`; }
};

$('#form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData($('#form'));
  const scope = $$('[name="scope"]:checked').map(c => c.value);
  if (!scope.length) return toast('Tick at least one aspect', true);
  const body = {
    // One key per submission. If the connection drops after the server has
    // created the study but before the answer reaches us, the retry is
    // answered with the study that already exists instead of starting a
    // second one.
    idempotencyKey: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
    brand: {
      id: $('#brandPick').value || undefined,
      brand: f.get('brand'), category: f.get('category'), url: f.get('url'),
      font_family: f.get('font_family'),
      competitors: [...$$('[name="competitor"]')].map(i => i.value).filter(Boolean),
      guideline: S.guideline ? { filename: S.guideline.name, ...S.guideline.parsed } : {}
    },
    scope,
    options: {
      brand_pages: +f.get('brand_pages') || undefined, mobile_pages: f.get('mobile_pages') === '' ? undefined : +f.get('mobile_pages'),
      ref_target: +f.get('ref_target') || undefined, ref_measure: f.get('ref_measure') === '' ? undefined : +f.get('ref_measure'),
      options_per_aspect: +f.get('options_per_aspect') || undefined, competitor_pages: +f.get('competitor_pages') || undefined,
      ref_pages: +f.get('ref_pages') || undefined, refresh_corpus: f.get('refresh_corpus') === 'on',
      guideline_file: S.guideline ? S.guideline.file : ''
    }
  };
  $('#go').disabled = true;
  $('#goNote').textContent = 'Starting…';
  try {
    const r = await api('/api/runs', { method: 'POST', body: JSON.stringify(body) });
    toast(r.deduplicated ? 'That study was already started — opening it' : r.queued ? 'Queued behind a running study' : 'Study started');
    openRun(r.id);
  } catch (err) { toast(err.message, true); $('#goNote').textContent = ''; }
  finally { $('#go').disabled = false; }
});

async function loadBrands() {
  const list = await api('/api/brands');
  $('#brandPick').innerHTML = '<option value="">— new brand —</option>' + list.map(b => `<option value="${b.id}">${esc(b.brand)} — ${esc(b.url || 'no website')}</option>`).join('');
  $('#catlist').innerHTML = [...new Set(list.map(b => b.category).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('');
  $('#loadBrand').onclick = () => $('#brandPick').classList.toggle('hidden');
  $('#brandPick').onchange = () => {
    const b = list.find(x => String(x.id) === $('#brandPick').value);
    if (!b) return;
    $('[name="brand"]').value = b.brand; $('[name="category"]').value = b.category;
    $('[name="url"]').value = b.url; $('[name="font_family"]').value = b.font_family || '';
    $$('[name="competitor"]').forEach((i, n) => { i.value = (b.competitors || [])[n] || ''; });
  };
}
async function loadRecent() {
  const list = await api('/api/runs');
  $('#recentList').innerHTML = list.length ? list.map(r => `
    <div class="runrow" data-id="${r.id}">
      <div><b>${esc(r.brand)}</b> <span class="muted small">#${r.id} · ${esc(r.category || '')}</span></div>
      <div class="muted small">${esc(r.status)}${r.summary && r.summary.options ? ` · ${r.summary.options} options` : ''} · $${Number(r.cost || 0).toFixed(3)}</div>
    </div>`).join('') : '<p class="muted">No studies yet.</p>';
  $$('#recentList .runrow').forEach(x => { x.onclick = () => openRun(+x.dataset.id); });
}

// --------------------------------------------------------------- studio ---
const PHASE = { queued: 5, reading: 22, referencing: 52, designing: 82, done: 100, error: 100, stopped: 100 };
async function openRun(id, { quiet } = {}) {
  try {
    S.run = id;
    localStorage.setItem('ap-run', String(id));
    await refreshRun();
    if (!quiet) show('studio');
    stream(id);
  } catch (e) { if (!quiet) toast(e.message, true); localStorage.removeItem('ap-run'); }
}
async function refreshRun() {
  const d = await api(`/api/runs/${S.run}`);
  S.runData = d;
  $('#studioEmpty').classList.add('hidden');
  $('#studioBody').classList.remove('hidden');
  $('#runBrand').textContent = d.brand.brand;
  const s = d.run.summary || {};
  // The study's recorded spend is the truth — it includes the attempts that
  // failed and the agents that were re-run. Summing the current result rows
  // under-reports it, because a re-run replaces the row it charged for.
  // The code tab writes for the stack the harness MEASURED, which the server
  // reads from the stored measurements and hands over directly.
  S.runStack = arr(d.stack);
  const spent = Number(d.run.cost || 0) || d.results.reduce((t, r) => t + (Number(r.cost) || 0), 0);
  $('#runMeta').textContent = [d.brand.url || 'No website yet', d.brand.category, `study #${d.run.id}`,
    s.refs ? `${s.refs.catalogued} references (${s.refs.measured} measured)` : null,
    s.pages ? `${s.pages} pages measured` : null,
    `$${spent.toFixed(3)}${d.running ? ' so far' : ''}`].filter(Boolean).join(' · ');
  $('#phaseFill').style.width = (PHASE[d.run.status] || 10) + '%';
  const phase = String(d.run.phase || d.run.status || '');
  $('#phaseLabel').textContent = phase.charAt(0).toUpperCase() + phase.slice(1);
  // The bar's colour says how it ended (or that it is still going), not just how far.
  $('.phasebar').dataset.state = d.running ? 'running' : (d.run.status || '');
  renderActions(d);
  renderScores(d);
  renderAspects(d);
}
function renderActions(d) {
  const running = d.running;
  const btn = (label, fn, cls = 'chip') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.onclick = fn; return b; };
  const root = $('#runActions'); root.innerHTML = '';
  /* Eleven equal buttons read as one undifferentiated row. They are four
     different kinds of thing: the next step, the run's controls, the exports,
     and the one destructive action — so they are laid out as four groups. */
  const group = (cls, label) => {
    const g = document.createElement('div'); g.className = `act-group ${cls}`;
    if (label) { g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); }
    root.appendChild(g); return g;
  };
  const next = group('act-next'), controls = group('act-controls', 'Run controls');
  const exportsLabel = group('act-exports', 'Export');
  exportsLabel.innerHTML = '<span class="act-label" aria-hidden="true">Export</span>';
  const exports = document.createElement('div'); exports.className = 'act-seg'; exportsLabel.appendChild(exports);
  const danger = group('act-danger');
  let box = next;

  /* The way out of the Studio: once any aspect has options, the Visualiser is
     where the choosing and the building happen, and it says how far that has
     got so the button is a status as well as a door. */
  const chosen = arr(d.options).filter(o => o.chosen).length;
  const withOptions = new Set(arr(d.options).map(o => o.agent)).size;
  if (withOptions) {
    const go = btn(chosen ? `Design visualiser · ${chosen} of 6 chosen` : 'Design visualiser', () => show('visualiser'),
      chosen ? 'chip primaryish' : 'chip');
    box.appendChild(go);
  }

  /* Stop and Restart are always both available — Stop while it runs, Restart
     at any time. They are deliberately different things and the labels say so:
     Restart measures the site again and re-runs everything; Resume finishes
     what did not complete, from the measurements already on disk. */
  box = controls;
  const stop = btn('Stop', async () => {
    if (!running) return toast('This study is not running.');
    try {
      await api(`/api/runs/${d.run.id}/stop`, { method: 'POST' });
      toast('Stopping — everything measured so far is saved, and Resume will pick it up.');
    } catch (e) { toast(e.message, true); }
  }, running ? 'chip danger' : 'chip is-idle');
  // Still always present, as the controls are meant to be — but plainly idle
  // when there is nothing to stop, rather than a live button labelled "not".
  if (!running) { stop.setAttribute('aria-disabled', 'true'); stop.title = 'This study is not running'; }
  box.appendChild(stop);

  box.appendChild(btn('Restart', async () => {
    const unfinishedNow = (d.run.scope || []).filter(k => !d.results.some(r => r.agent === k && r.status === 'done')).length;
    const warn = running
      ? `Study #${d.run.id} is still running. Restarting stops it first.\n\n`
      : '';
    const cheaper = unfinishedNow && unfinishedNow < (d.run.scope || []).length
      ? `\n\nOnly ${unfinishedNow} agent(s) did not finish — Resume would complete just those, from the measurements already on disk, for a fraction of the cost.`
      : '';
    if (!confirm(`${warn}Restart this study from the beginning?\n\nThe site is measured again, the guideline re-read and every agent run afresh. The ${d.results.filter(r => r.status === 'done').length} finished result(s) and ${arr(d.options).length} option(s) will be cleared.${cheaper}`)) return;
    try {
      await api(`/api/runs/${d.run.id}/restart`, { method: 'POST' });
      toast('Restarted from the beginning');
      stream(d.run.id);
    } catch (e) { toast(e.message, true); }
  }, 'chip'));
  // A study that stopped short — for any reason, a dropped connection most of
  // all — is unfinished, not lost. Resume runs only the agents that did not
  // finish, against the measurements already on disk.
  // Count the way the server does — from the STUDY'S SCOPE, not from the rows
  // that happen to exist. An agent that never started has no row at all, so
  // counting rows promised "1 unfinished" for a study that would run ten.
  const todo = (d.run.scope || []).filter(k => !d.results.some(r => r.agent === k && r.status === 'done'));
  if (!running && todo.length) {
    const n = todo.length;
    box.appendChild(btn(`Resume (${n} unfinished)`, async () => {
      try { await api(`/api/runs/${d.run.id}/resume`, { method: 'POST' }); toast('Resuming — nothing is re-crawled'); stream(d.run.id); }
      catch (e) { toast(e.message, true); }
    }, 'chip'));
  }
  box = exports;
  box.appendChild(btn('Report', () => window.open(`/api/runs/${d.run.id}/report.html`, '_blank')));
  for (const f of ['pdf', 'docx', 'xlsx']) box.appendChild(btn(f.toUpperCase(), () => { window.location = `/api/runs/${d.run.id}/export?format=${f}`; }));
  box.appendChild(btn('Tokens CSS', () => window.open(`/api/runs/${d.run.id}/tokens?format=css`, '_blank')));
  box.appendChild(btn('Tokens DTCG', () => window.open(`/api/runs/${d.run.id}/tokens?format=dtcg`, '_blank')));
  [...exports.children].forEach((b, i) => { b.title = ['Open the full report in a new tab', 'Download as PDF', 'Download as Word', 'Download as Excel', 'Design tokens as CSS custom properties', 'Design tokens as W3C DTCG JSON (Figma, Tokens Studio)'][i]; });
  box = danger;
  box.appendChild(btn('Delete study', async () => {
    if (!confirm(`Delete study #${d.run.id} and its measurements? This cannot be undone.`)) return;
    await api(`/api/runs/${d.run.id}`, { method: 'DELETE' });
    localStorage.removeItem('ap-run'); S.run = null;
    $('#studioBody').classList.add('hidden'); $('#studioEmpty').classList.remove('hidden');
    loadRecent(); show('new');
  }, 'chip danger'));
}
const scoreColour = v => v == null ? 'var(--muted)' : v >= 80 ? 'var(--good)' : v >= 55 ? 'var(--warn)' : 'var(--bad)';
function renderScores(d) {
  const rows = d.results.filter(r => r.score != null);
  $('#scoreRow').innerHTML = rows.map(r => {
    const a = S.state.agents.find(x => x.key === r.agent) || {};
    const n = arr(r.data.options).length;
    return `<div class="scorecard" data-key="${esc(r.agent)}" data-jump="${esc(r.agent)}" role="button" tabindex="0"
        title="Go to ${esc(a.name || r.agent)}">
      <b>${r.score}</b>
      <div class="lbl">${esc(a.short || r.agent)}</div>
      <span>${n} option${n === 1 ? '' : 's'}</span>
      <div class="bar"><i style="width:${Math.max(3, r.score)}%"></i></div>
    </div>`;
  }).join('') || '<p class="muted small">Scores appear as each aspect is measured.</p>';
  // A score is a signpost: clicking it should take you to the work behind it.
  $$('[data-jump]').forEach(el => {
    const go = () => {
      const sec = $(`.aspect[data-key="${el.dataset.jump}"]`);
      if (!sec) return;
      if (!sec.classList.contains('open')) sec.querySelector('.aspect-head').click();
      window.scrollTo({ top: sec.getBoundingClientRect().top + window.scrollY - 70, behavior: 'smooth' });
    };
    el.onclick = go;
    el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  });
}
/* ===========================================================================
   The studio.

   Six aspects, each its own discipline, each with its own colour and mark so a
   page of work can be scanned rather than read. Under each: what the site does
   today, what the best in the category do, and the gap — then the options.

   An option card carries the four things someone actually needs from it:
   a picture, a description, the numbers that decide it, and three ways in —
   the full case, the design specification, and the code.
   =========================================================================== */
const ASPECT_MARK = { type: 'Aa', rhythm: '¶', cta: '→', transitions: '⇅', buttons: '▢', aesthetics: '◐',
  brand: 'B', reference: 'R', artdirection: 'AD', critic: '!' };
const ASPECT_SUB = {
  type: 'Family, sizes, weights, the scale',
  rhythm: 'Leading, measure, spacing, the grid',
  cta: 'The action, its look, its placement, its states',
  transitions: 'How one section becomes the next',
  buttons: 'Every control on the site, as one system',
  aesthetics: 'Colour, imagery, depth, the signature detail',
  brand: 'What the brand is, and what may not change',
  reference: 'The category’s best work, assessed',
  artdirection: 'The six aspects, locked into whole directions',
  critic: 'What is wrong with all of it'
};

function renderAspects(d) {
  const order = ['brand', 'reference', 'type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics', 'artdirection', 'critic'];
  const open = new Set($$('.aspect.open').map(x => x.dataset.key));
  const panels = $('#aspectPanels');
  panels.className = 'aspects';
  panels.innerHTML = order.map(key => {
    const r = d.results.find(x => x.agent === key);
    if (!r) return '';
    const a = S.state.agents.find(x => x.key === key) || { name: key };
    const n = arr(r.data.options).length;
    const isOpen = open.has(key) || (open.size === 0 && key === 'type' && r.status === 'done');
    const ring = r.score != null
      ? `<div class="ring" style="--v:${r.score}"><b>${r.score}</b></div>`
      : `<div class="ring na"><b>${r.status === 'done' ? '—' : r.status === 'running' ? '···' : '·'}</b></div>`;
    return `<section class="aspect ${isOpen ? 'open' : ''}" data-key="${key}">
      <button class="aspect-head" data-toggle="${key}" aria-expanded="${isOpen}">
        <span class="aspect-mark">${esc(ASPECT_MARK[key] || '•')}</span>
        <span class="aspect-title">
          <h3>${esc(a.name)}</h3>
          <p>${esc(ASPECT_SUB[key] || '')}${n ? ` · ${n} option${n === 1 ? '' : 's'}` : ''}</p>
        </span>
        <span class="aspect-meta">
          <span class="badge ${r.status === 'done' ? 'done' : r.status === 'running' ? 'running' : r.status === 'error' ? 'error' : ''}">${esc(r.status)}</span>
          <span class="muted small">${esc((r.data.meta || {}).modelName || r.model || '')}</span>
          ${ring}
          <span class="aspect-chev">▸</span>
        </span>
      </button>
      <div class="aspect-body" ${isOpen ? '' : 'hidden'}>${panelHTML(r, a, d)}</div>
    </section>`;
  }).join('');

  $$('[data-toggle]').forEach(b => {
    b.onclick = () => {
      const sec = b.closest('.aspect');
      const body = sec.querySelector('.aspect-body');
      const nowOpen = !sec.classList.contains('open');
      sec.classList.toggle('open', nowOpen);
      body.hidden = !nowOpen;
      b.setAttribute('aria-expanded', String(nowOpen));
    };
  });
  $$('[data-opt]').forEach(el => {
    el.onclick = e => {
      if (e.target.closest('[data-choose]')) return;        // choosing is not opening
      const tab = (e.target.closest('[data-tab]') || {}).dataset;
      openOption(+el.dataset.opt, (tab && tab.tab) || 'details');
    };
  });
  $$('[data-choose]').forEach(b => { b.onclick = e => { e.stopPropagation(); chooseOption(+b.dataset.choose); }; });
  $$('[data-rerun]').forEach(b => { b.onclick = e => { e.stopPropagation(); rerunAgent(b.dataset.rerun, d); }; });
  $$('[data-facts]').forEach(b => { b.onclick = e => { e.stopPropagation(); openFacts(b.dataset.facts); }; });
}

async function rerunAgent(key, d) {
  const opts = arr(d.options).filter(o => o.agent === key);
  const dives = arr(d.deepdives).filter(x => opts.some(o => o.id === x.option_id));
  if (opts.length && !confirm(
    `Re-run this agent on the stored measurements?\n\nIts ${opts.length} current option${opts.length === 1 ? '' : 's'} will be replaced`
    + (dives.length ? `, and the ${dives.length} implementation document${dives.length === 1 ? '' : 's'} written for them will be deleted` : '')
    + `.\n\nNothing is re-crawled — this only runs the model again.`)) return;
  try {
    await api(`/api/runs/${S.run}/rerun`, { method: 'POST', body: JSON.stringify({ agent: key }) });
    toast('Re-running on the stored measurements'); stream(S.run);
  } catch (err) { toast(err.message, true); }
}

/* The numbers that decide a choice, pulled out of the spec and put on the face
   of the card. Different aspects are decided by different numbers, so each
   knows which of its own to show. */
function specHighlights(o, aspect) {
  const sp = o.spec || {};
  const out = [];
  const add = (k, v) => { if (v != null && String(v).trim() && String(v).length < 40) out.push({ k, v: String(v).trim() }); };
  const first = x => Array.isArray(x) ? x[0] : (x && typeof x === 'object' ? Object.values(x)[0] : null);
  const hex = v => { const m = /#[0-9a-fA-F]{3,8}/.exec(String(v || '')); return m ? m[0] : null; };

  if (aspect === 'type') {
    const f = first(sp.families) || {};
    add('family', f.family);
    const sc = sp.scale || {};
    if (sc.ratio) add('scale', `${sc.ratio}${sc.method && /modular|major|minor|perfect|golden/i.test(sc.method) ? '' : ''}`);
    if (sc.base_px) add('base', `${sc.base_px}px`);
    const steps = arr(sc.steps);
    const big = steps.filter(x => x.px_desktop).sort((a, b) => b.px_desktop - a.px_desktop)[0];
    if (big) add('display', `${big.px_desktop}px`);
    add('weights', arr(f.weights).join('/'));
  } else if (aspect === 'rhythm') {
    const m = sp.measure || {};
    add('measure', m.body_ch_desktop ? `${m.body_ch_desktop}ch` : null);
    add('phone', m.body_ch_mobile ? `${m.body_ch_mobile}ch` : null);
    const body = arr(sp.leading).find(l => /body/i.test(String(l.role)));
    add('leading', body && body.line_height);
    const sc = sp.spacing_scale || {};
    add('grid', sc.base_px ? `${sc.base_px}px` : null);
    add('steps', arr(sc.steps).length || null);
  } else if (aspect === 'cta' || aspect === 'buttons') {
    const an = sp.anatomy || {};
    const sz = first(sp.sizes) || {};
    add('height', (an.height_px || sz.height_px) ? `${an.height_px || sz.height_px}px` : null);
    add('radius', an.radius_px != null ? `${an.radius_px}px` : null);
    add('target', (an.min_tap_px || sz.min_target_px) ? `${an.min_tap_px || sz.min_target_px}px` : null);
    const h = arr(sp.hierarchy).concat(arr(sp.variants))[0];
    if (h && h.contrast_ratio) add('contrast', `${h.contrast_ratio}:1`);
    add('variants', (arr(sp.hierarchy).length || arr(sp.variants).length) || null);
    const st = arr(sp.states).find(x => /hover/i.test(String(x.state)));
    add('hover', st && st.duration_ms ? `${st.duration_ms}ms` : null);
  } else if (aspect === 'transitions') {
    const t = first(sp.transitions) || {};
    add('duration', t.duration_ms ? `${t.duration_ms}ms` : null);
    add('travel', t.distance_px ? `${t.distance_px}px` : null);
    const im = sp.implementation || {};
    add('js', im.js_kb != null ? `${im.js_kb}KB` : null);
    add('moves', arr(sp.transitions).length || null);
    const pf = sp.performance || {};
    add('main thread', pf.main_thread_ms_estimate != null ? `${pf.main_thread_ms_estimate}ms` : null);
  } else if (aspect === 'aesthetics') {
    const roles = arr((sp.colour || {}).roles);
    const acc = roles.find(r => /accent/i.test(String(r.token)));
    const surf = roles.find(r => /^surface$/i.test(String(r.token)));
    add('accent', hex(acc && acc.value));
    add('ground', hex(surf && surf.value) || hex((sp.colour || {}).ground));
    add('colours', roles.length || null);
    const rad = arr((sp.depth || {}).radius_scale_px).filter(x => Number(x) > 0)[0];
    add('radius', rad != null ? `${rad}px` : null);
    const comp = sp.composition || {};
    add('container', comp.container_px ? `${comp.container_px}px` : null);
  }
  if (o.effort) add('effort', o.effort);
  return out.slice(0, 6);
}

function panelHTML(r, a, d) {
  if (r.status === 'error') {
    return `<div class="aspect-lead"><p>${esc(r.error)}</p></div>
      <button class="chip" data-rerun="${r.agent}">Try this agent again</button>`;
  }
  if (r.status !== 'done') {
    return `<div class="aspect-lead"><p class="muted">${r.status === 'running' ? 'Working — this agent is reading the evidence and designing its options.' : 'Waiting its turn.'}</p></div>`;
  }
  const x = r.data;
  const opts = arr(x.options);
  const recRef = (x.recommendation || {}).option;
  const dbOpts = arr(d.options).filter(o => o.agent === r.agent);
  let h = '';

  if (x.headline) h += `<div class="aspect-lead"><p><strong>${esc(x.headline)}</strong></p></div>`;

  const readings = [['current_state', 'Where the site is today'], ['benchmark', 'What the best in the category do'], ['gap', 'The gap']]
    .filter(([k]) => x[k]);
  if (readings.length) {
    h += `<div class="readings">` + readings.map(([k, label]) =>
      `<div class="reading"><h4>${label}</h4><p>${esc(txt(x[k]))}</p></div>`).join('') + `</div>`;
  }
  for (const [k, label] of [['summary', 'Summary'], ['opportunity', 'The opportunity'], ['biggest_implementation_risk', 'Biggest implementation risk']]) {
    if (x[k]) h += `<h3>${label}</h3><p>${esc(txt(x[k]))}</p>`;
  }
  if (arr(x.strengths).length) h += `<h3>Already good</h3><ul>${x.strengths.map(s => `<li>${esc(txt(s))}</li>`).join('')}</ul>`;

  if (opts.length) {
    h += `<div class="opts-head"><h4>${opts.length} design option${opts.length === 1 ? '' : 's'}</h4>`;
    if (x.recommendation) h += `<p class="rec-line"><strong>Recommended: ${esc(recRef || '')}</strong> — ${esc(txt(x.recommendation.why).slice(0, 220))}</p>`;
    h += `</div>`;
    h += `<div class="opts">` + opts.map(o => {
      const row = dbOpts.find(z => z.ref === o.ref) || {};
      const id = row.id || 0;
      const thumb = id ? `<div class="opt-thumb"><iframe loading="lazy" tabindex="-1" aria-hidden="true"
          sandbox="allow-same-origin" scrolling="no" title="Preview of ${esc(o.name || o.ref)}"
          src="/api/options/${id}/preview.html"></iframe></div>` : '';
      const chips = specHighlights(o, r.agent);
      const descriptor = txt(o.why_it_fits_brand) || txt(o.one_liner) || '';
      return `<article class="opt ${row.chosen ? 'chosen' : ''}" data-opt="${id}">
        ${thumb}
        <div class="opt-body">
          <div class="ref"><span>${esc(o.ref)}</span>${o.ref === recRef ? '<span class="rec-pill">RECOMMENDED</span>' : ''}${row.chosen ? '<span class="rec-pill">CHOSEN</span>' : ''}</div>
          <h4>${esc(o.name || '')}</h4>
          <p class="descriptor">${esc(descriptor.slice(0, 230))}${descriptor.length > 230 ? '…' : ''}</p>
          <div class="mood">${arr(o.mood).slice(0, 3).map(m => `<span>${esc(m)}</span>`).join('')}${o.suits ? `<span title="${esc(o.suits)}">suits: ${esc(String(o.suits).slice(0, 26))}…</span>` : ''}</div>
          ${chips.length ? `<div class="specchips">${chips.map(c => `<span><b>${esc(c.k)}</b> ${esc(c.v)}</span>`).join('')}</div>` : ''}
          <div class="opt-actions">
            <button data-tab="details"><i>◨</i>Full details<small>the case for it</small></button>
            <button data-tab="specs"><i>⌗</i>Design specs<small>pixels &amp; placement</small></button>
            <button data-tab="code"><i>&lt;/&gt;</i>Code<small>for your stack</small></button>
          </div>
          <button class="opt-choose ${row.chosen ? 'on' : ''}" data-choose="${id}" ${id ? '' : 'disabled'}
            aria-pressed="${row.chosen ? 'true' : 'false'}">
            <span class="tick" aria-hidden="true">${row.chosen ? '✓' : ''}</span>
            <span>${row.chosen ? 'Chosen for the design' : 'Use this one'}</span>
            <small>${row.chosen ? 'click to clear' : 'adds it to the Design visualiser'}</small>
          </button>
        </div>
      </article>`;
    }).join('') + `</div>`;
  }

  if (arr(x.unverified).length) {
    h += `<div class="callout warn"><b>${x.unverified.length} option(s) not verified</b>
      ${x.unverified.map(u => `${esc(u.ref)} ${esc(u.name || '')} — ${esc(u.reason)}`).join('<br>')}</div>`;
  }
  if (arr(x.findings).length) h += `<h3>Findings</h3><table class="data"><tr><th>#</th><th>Finding</th><th>So what</th></tr>` +
    x.findings.map(f => `<tr><td>${esc(f.id)}</td><td><b>${esc(f.title || '')}</b><br><span class="muted">${esc(txt(f.detail).slice(0, 320))}</span></td><td>${esc(txt(f.so_what).slice(0, 200))}</td></tr>`).join('') + `</table>`;
  for (const [key, title] of [['directions', 'Whole-site directions'], ['verdicts', 'Critic verdicts'], ['top_references', 'References to study'],
    ['patterns', 'Patterns in the corpus'], ['guideline_mandates', 'Guideline mandates'], ['rollout', 'Rollout']]) {
    const v = x[key];
    if (!arr(v).length) continue;
    const cols = [...new Set(v.flatMap(o => Object.keys(o || {})))].slice(0, 6);
    h += `<h3>${title}</h3><table class="data"><tr>${cols.map(c => `<th>${esc(c.replace(/_/g, ' '))}</th>`).join('')}</tr>` +
      v.slice(0, 25).map(o => `<tr>${cols.map(c => `<td>${esc(txt(o[c]).slice(0, 220))}</td>`).join('')}</tr>`).join('') + `</table>`;
  }
  if (arr(x.scoreParts).length) {
    h += `<h3>How the score was computed</h3><table class="data"><tr><th>Criterion</th><th>Result</th><th>Weight</th><th>Measured</th></tr>` +
      x.scoreParts.map(p => `<tr><td>${esc(p.name)}</td><td>${p.pct}%</td><td>${p.weight}</td><td class="muted">${esc(p.detail || '')}</td></tr>`).join('') + `</table>`;
  }
  if (arr(x.data_gaps).length) h += `<h3>What could not be measured</h3><ul class="muted small">${x.data_gaps.map(g => `<li>${esc(txt(g))}</li>`).join('')}</ul>`;
  h += `<div class="row gap" style="margin-top:20px">
    <button class="chip" data-facts="${r.agent}">See the ${x.factCount || arr(x.facts).length} measurements</button>
    <button class="chip" data-rerun="${r.agent}">Re-run this agent</button>
    <button class="chip" onclick="window.open('/api/runs/${S.run}/report.html?agent=${r.agent}','_blank')">Report</button>
  </div>`;
  return h;
}

/* ===========================================================================
   One option, three ways in.

     Full details  — the case for it: what it is, why it fits this brand, what
                     it learned from, what it costs, what could go wrong.
     Design specs  — the handoff. Every value a designer or developer needs:
                     pixels, placements, states, breakpoints, tokens, the
                     accessibility figures, and what to check before shipping.
     Code          — written for the stack the site is ACTUALLY built on,
                     which the harness measured rather than assumed.
   =========================================================================== */
const SHEET = { id: null, option: null, data: null, tab: 'details' };

async function openOption(id, tab = 'details') {
  if (!id) return toast('This option was not stored separately — see the report', true);
  $('#sheetBody').innerHTML = `<p class="muted">Opening…</p>`;
  $('#sheet').classList.add('on');
  const d = await api(`/api/options/${id}`);
  SHEET.id = id; SHEET.data = d; SHEET.option = d.option.data; SHEET.tab = tab;
  renderSheet();
}

function renderSheet() {
  const d = SHEET.data, o = SHEET.option, id = SHEET.id;
  const aspect = d.option.agent;
  const aName = (S.state.agents.find(a => a.key === aspect) || {}).name || aspect;
  const dive = (d.dives || []).find(x => x.status === 'done');

  const head = `<div class="sheet-scope" data-key="${esc(aspect)}">
    <h2>${esc(o.name || d.option.ref)}</h2>
    <p class="muted">${esc(aName)} · option ${esc(d.option.ref)}${d.option.chosen ? ' · chosen' : ''}</p>
    ${o.one_liner ? `<p><strong>${esc(o.one_liner)}</strong></p>` : ''}
    <div class="sheet-tabs">
      <button data-sheet="details" class="${SHEET.tab === 'details' ? 'on' : ''}">Full details<small>the case for it</small></button>
      <button data-sheet="specs" class="${SHEET.tab === 'specs' ? 'on' : ''}">Design specs<small>pixels, placement, states</small></button>
      <button data-sheet="code" class="${SHEET.tab === 'code' ? 'on' : ''}">Code<small>${dive ? 'implementation ready' : 'for your stack'}</small></button>
      <button class="tab-close" data-close-sheet title="Close (Esc)" aria-label="Close">✕</button>
    </div>
    <div class="tabpane ${SHEET.tab === 'details' ? 'on' : ''}" id="pane-details">${detailsPane(o, d, id, aspect)}</div>
    <div class="tabpane ${SHEET.tab === 'specs' ? 'on' : ''}" id="pane-specs">${specsPane(o, d, aspect)}</div>
    <div class="tabpane ${SHEET.tab === 'code' ? 'on' : ''}" id="pane-code">${codePane(o, d, dive, id)}</div>
  </div>`;
  $('#sheetBody').innerHTML = head;

  $$('[data-sheet]').forEach(b => {
    b.onclick = () => {
      SHEET.tab = b.dataset.sheet;
      $$('[data-sheet]').forEach(x => x.classList.toggle('on', x === b));
      $$('.tabpane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + SHEET.tab));
      $('#sheet').scrollTop = 0;
      if (SHEET.tab === 'details') wirePreview(id);
    };
  });
  wirePreview(id);
  wireSheetActions(id, d);
  // Close lives in the sticky tab bar while a sheet is open, so it is still
  // there after a thousand pixels of specification.
  $$('[data-close-sheet]').forEach(b => { b.onclick = () => $('#sheet').classList.remove('on'); });
}

// ---- the preview, with its viewport and scheme toggles ---------------------
function wirePreview(id) {
  const pv = { vp: 'desktop', sc: 'auto' };
  const src = () => `/api/options/${id}/preview.html?viewport=${pv.vp}&scheme=${pv.sc}`;
  const set = () => {
    const f = $('#pvFrame'); if (!f) return;
    f.src = src();
    $('#pvStage').classList.toggle('phone', pv.vp === 'phone');
    const open = $('#pvOpen'); if (open) open.href = src();
  };
  $$('[data-pv-vp]').forEach(b => { b.onclick = () => { pv.vp = b.dataset.pvVp; $$('[data-pv-vp]').forEach(x => x.classList.toggle('on', x === b)); set(); }; });
  $$('[data-pv-sc]').forEach(b => { b.onclick = () => { pv.sc = b.dataset.pvSc; $$('[data-pv-sc]').forEach(x => x.classList.toggle('on', x === b)); set(); }; });
}

function previewHTML(id, note) {
  return `<div class="pv">
    <div class="pv-bar">
      <div class="seg" role="group" aria-label="Viewport"><button class="chip on" data-pv-vp="desktop">Desktop</button><button class="chip" data-pv-vp="phone">Phone</button></div>
      <div class="seg" role="group" aria-label="Colour scheme"><button class="chip on" data-pv-sc="auto">Light</button><button class="chip" data-pv-sc="dark">Dark</button></div>
      <a class="chip" id="pvOpen" href="/api/options/${id}/preview.html" target="_blank" rel="noopener noreferrer">Open full size</a>
    </div>
    <div class="pv-stage" id="pvStage"><iframe id="pvFrame" sandbox="allow-same-origin" title="Option preview" src="/api/options/${id}/preview.html"></iframe></div>
    <p class="muted small">${esc(note || 'Built from this option’s own specification and CSS, set in your site’s real headings, copy and button labels.')}</p>
  </div>`;
}

// ---- 1. the case for it ----------------------------------------------------
function detailsPane(o, d, id, aspect) {
  let h = previewHTML(id, (o.preview || {}).note);
  if (arr(o.mood).length || o.suits) {
    h += `<div class="specgrid">
      ${arr(o.mood).length ? `<div class="specbox"><div class="k">Mood</div><div class="v" style="font-family:var(--sans);font-size:15px">${arr(o.mood).map(esc).join(' · ')}</div></div>` : ''}
      ${o.suits ? `<div class="specbox"><div class="k">Suits</div><div class="v" style="font-family:var(--sans);font-size:14px;font-weight:500">${esc(o.suits)}</div></div>` : ''}
      ${o.effort ? `<div class="specbox"><div class="k">Build effort</div><div class="v">${esc(o.effort)}</div></div>` : ''}
    </div>`;
  }
  if (o.why_it_fits_brand) h += `<h3>Why it fits this brand</h3><p>${esc(txt(o.why_it_fits_brand))}</p>`;
  if (arr(o.inspiration).length) {
    h += `<h3>What it learned from</h3><table class="data"><tr><th>Ref</th><th>Site</th><th>What we take</th><th>What we deliberately leave</th></tr>` +
      o.inspiration.map(i => `<tr><td><code>${esc(i.ref || '')}</code></td><td>${esc(i.site || '')}</td><td>${esc(txt(i.take))}</td><td class="muted">${esc(txt(i.leave))}</td></tr>`).join('') + `</table>`;
  }
  if (arr(o.minute_details).length) {
    h += `<h3>The minute detail</h3>` + o.minute_details.map((x, i) =>
      `<div class="rule"><div class="num">${i + 1}</div><div>${esc(txt(x))}</div></div>`).join('');
  }
  if (o.performance_cost) h += `<div class="callout"><b>What it costs</b>${esc(txt(o.performance_cost))}</div>`;
  if (arr(o.risks).length) h += `<div class="callout warn"><b>Risks</b>${o.risks.map(r => esc(txt(r))).join('<br>')}</div>`;
  if (arr(o.evidence_refs).length) {
    h += `<p class="muted small">Evidence: ${o.evidence_refs.map(r => `<code>${esc(r)}</code>`).join(' ')}
      — ${(o.cited || {}).brand || 0} measurement(s) of your site, ${(o.cited || {}).reference || 0} reference(s).</p>`;
  }
  h += `<div class="row gap" style="margin-top:18px">
    <button class="chip ${d.option.chosen ? 'on' : ''}" id="chooseGo">${d.option.chosen ? 'Chosen for the token set' : 'Choose this option'}</button>
    <button class="chip" data-gotab="specs">See the design specs →</button>
  </div>`;
  return h;
}

// ---- 2. the design specification ------------------------------------------
const PRETTY = k => String(k).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const isColour = v => /^#[0-9a-fA-F]{3,8}$/.test(String(v || '').trim());

/* ===========================================================================
   The CTA and button work, shown rather than tabulated.

   A table of "primary — filled accent, 8px radius, 5.9:1" tells a designer
   nothing about whether the thing is any good. These two aspects are about how
   a control LOOKS and how it FEELS under the pointer, so they get drawn:
   real buttons, built from the option's own values, that you can hover, focus
   and press — plus every state side by side, and a diagram of where the action
   sits on the page.
   =========================================================================== */
const SHAPE_RADIUS = { pill: '999px', rounded: '10px', square: '0px', 'cut-corner': '0px', circle: '999px', underline: '0px' };

/* One specimen's inline custom properties. Everything is taken from the
   option; anything it did not state falls back to the rest of the spec rather
   than to a house style, so what is drawn is what was specified. */
/* The brand's own accent, taken from the token set this option carries, so a
   specimen is drawn in the client's colour rather than in this app's. */
function brandAccent() {
  const tk = arr((SHEET.data || {}).tokens);
  const hit = tk.find(t => /accent|primary|brand/i.test(t.name) && /^#|^rgb|^hsl|^oklch/i.test(String(t.value || '')))
    || tk.find(t => t.type === 'color');
  return hit ? hit.value : 'var(--accent)';
}
function brandInk() {
  const tk = arr((SHEET.data || {}).tokens);
  const hit = tk.find(t => /accent-ink|on-accent|accent-fg/i.test(t.name));
  return hit ? hit.value : '#fff';
}

function specimenStyle(sp, item, aspect) {
  const an = sp.anatomy || {};
  const size = (arr(sp.sizes).find(x => /md|medium|default/i.test(x.size)) || arr(sp.sizes)[0] || {});
  const hex = v => { const m = /#[0-9a-fA-F]{3,8}/.exec(String(v == null ? '' : v)); return m ? m[0] : null; };
  const px = v => { const m = /-?[\d.]+/.exec(String(v == null ? '' : v)); return m ? m[0] + 'px' : null; };
  const name = String(item.variant || item.level || '').toLowerCase();
  const named = /primary|secondary|tertiary|quiet|text|link|ghost|outline|destructive|danger|icon/.test(name);
  const describe = named ? name : `${name} ${item.shape || ''} ${item.appearance || ''}`.toLowerCase();
  const destructive = /destruct|danger|delete|remove/.test(describe);
  const quiet = !destructive && /\bquiet\b|\btext\b|\blink\b|tertiary|underline/.test(describe);
  const outline = !destructive && !quiet && /second|outline|ghost|stroke/.test(describe);
  const explicit = item.fill && item.fill !== 'none' ? hex(item.fill) : null;
  const fill = explicit
    || (quiet || outline ? 'transparent'
      : destructive ? '#b3261e'
      : (hex((sp.colour || {}).accent) || brandAccent()));
  const ink = hex(item.ink) || (fill === 'transparent' ? 'var(--ink)' : brandInk());
  const radius = SHAPE_RADIUS[item.shape] || px(an.radius_px) || px(item.radius)
    || px((arr(sp.variants).find(v => new RegExp(name, 'i').test(v.variant || '')) || {}).radius_px) || '10px';
  const height = px(an.height_px) || px(size.height_px) || '48px';
  const padX = px(String(an.padding || '').split(/\s+/).pop()) || px(size.padding_x_px) || '24px';
  const font = px(size.font_px) || px(String(an.font || '').match(/\d+/)) || '15px';
  const stroke = item.stroke && item.stroke !== 'none' ? item.stroke
    : (outline ? `1.5px ${hex(item.ink) || 'currentColor'}` : '');
  // An icon-only control is square and has no label room.
  const iconOnly = /icon.?only/.test(describe);
  /* One box-shadow value, built here. `box-shadow: var(--a), var(--b)` with
     either half set to `none` is an invalid list, and the browser drops the
     whole declaration — which is why the outlined variant had no outline. */
  const layers = [];
  if (stroke) layers.push(`inset 0 0 0 ${stroke}`);
  if (item.shadow && item.shadow !== 'none') layers.push(item.shadow);
  return [
    `--sp-fill:${fill}`, `--sp-ink:${ink}`, `--sp-radius:${radius}`, `--sp-h:${height}`,
    `--sp-pad:${padX}`, `--sp-font:${font}`,
    `--sp-shadow:${layers.length ? layers.join(', ') : 'none'}`,
    item.shape === 'cut-corner' ? '--sp-clip:polygon(12px 0,100% 0,100% calc(100% - 12px),calc(100% - 12px) 100%,0 100%,0 12px)' : '--sp-clip:none',
    quiet ? '--sp-underline:underline' : '--sp-underline:none',
    iconOnly ? `--sp-pad:0;--sp-w:${height}` : ''
  ].filter(Boolean).join(';');
}

const ICONS = {
  arrow: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>',
  download: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m0 0l3-3m-3 3L5 7M3 13h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};

function specimenButton(sp, item, aspect, { state = '', label } = {}) {
  const text = label || item.label || item.variant || item.level || 'Action';
  const icon = ICONS[item.icon] || '';
  const right = String(item.icon_side || 'right').toLowerCase() !== 'left';
  return `<button type="button" class="specimen ${state ? 'is-' + state : ''}" style="${esc(specimenStyle(sp, item, aspect))}"
    ${state === 'disabled' ? 'disabled' : ''} tabindex="${state ? '-1' : '0'}">
    ${!right && icon ? `<i class="sp-icon">${icon}</i>` : ''}<span>${esc(text)}</span>${right && icon ? `<i class="sp-icon">${icon}</i>` : ''}
  </button>`;
}

/* The whole specimen block for a CTA or a button option. */
function specimensPane(o, aspect) {
  const sp = o.spec || {};
  const isLabel = t => { const x = String(t || '').trim(); return x && x.length <= 26 && !/[.;:]|\be\.g\.|\bwhen\b|\bwhere\b/i.test(x); };
  const labels = arr(sp.copy).map(c => c.use).filter(isLabel);
  const labelFor = (item, i) => {
    if (isLabel(item.label)) return item.label;
    if (i === 0 && isLabel((sp.specimen || {}).label)) return sp.specimen.label;
    if (labels[i]) return labels[i];
    if (labels[0] && i === 0) return labels[0];
    const name = String(item.variant || item.level || 'Action');
    return name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, ' ');
  };
  const items = aspect === 'cta'
    ? (sp.specimen ? [{ ...sp.specimen, variant: 'primary' }] : [])
        .concat(arr(sp.hierarchy).map(x => ({ variant: x.level, note: x.use, appearance: x.appearance, ratio: x.contrast_ratio })))
    : (arr(sp.specimens).length ? arr(sp.specimens)
        : arr(sp.variants).map(x => ({ variant: x.variant, note: x.use, appearance: x.appearance, ratio: x.contrast_ratio })));
  const unique = [];
  for (const it of items) {
    const key = String(it.variant || it.label || '').toLowerCase();
    if (!key || unique.some(u => String(u.variant || '').toLowerCase() === key)) continue;
    unique.push(it);
  }
  if (!unique.length) return '';

  const lead = unique[0];
  const states = arr(sp.states).filter(x => x.state).slice(0, 6);
  const STATE_LABEL = { rest: 'Rest', hover: 'Hover', 'focus-visible': 'Keyboard focus', focus: 'Keyboard focus',
    active: 'Pressed', disabled: 'Disabled', loading: 'Loading' };

  let h = `<div class="specimens">
    <div class="specimens-head">
      <h4>Try it</h4>
      <p class="muted small">Drawn from this option's own values. Hover it, tab to it, press it —
      this is what the control actually does.</p>
    </div>
    <div class="sp-stage">${unique.slice(0, 5).map((it, i) => `<div class="sp-cell">
      ${specimenButton(sp, it, aspect, { label: labelFor(it, i) })}
      <span class="sp-label">${esc(it.variant || it.level || '')}${it.ratio ? ` · ${esc(String(it.ratio))}:1` : ''}</span>
      ${it.note ? `<span class="sp-note">${esc(String(it.note).slice(0, 80))}</span>` : ''}
    </div>`).join('')}</div>`;

  if (states.length) {
    h += `<div class="specimens-head"><h4>Every state, side by side</h4>
      <p class="muted small">Each one forced on so they can be compared, with the timing the option specified.</p></div>
      <div class="sp-stage sp-stage--states">${states.map(st => {
        const key = String(st.state).toLowerCase().replace(/[^a-z-]/g, '');
        return `<div class="sp-cell">
          ${specimenButton(sp, lead, aspect, { state: key, label: labelFor(lead, 0) })}
          <span class="sp-label">${esc(STATE_LABEL[key] || st.state)}${st.duration_ms ? ` · ${esc(String(st.duration_ms))}ms` : ''}</span>
          <span class="sp-note">${esc(String(st.change || '').slice(0, 70))}</span>
        </div>`;
      }).join('')}</div>`;
  }

  const placement = arr(sp.placement).filter(x => x.page_type);
  if (placement.length) {
    h += `<div class="specimens-head"><h4>Where it sits</h4>
      <p class="muted small">One diagram per page type, as the option placed it.</p></div>
      <div class="sp-maps">${placement.slice(0, 6).map(pl => {
        const where = String(pl.position || '').toLowerCase();
        const band = /hero|top|above|header|first/.test(where) ? 'top'
          : /footer|end|bottom|closing|final/.test(where) ? 'bottom'
          : /sticky|fixed|persistent/.test(where) ? 'sticky' : 'middle';
        return `<figure class="sp-map">
          <div class="sp-page sp-page--${band}">
            <span class="sp-bar"></span><span class="sp-line"></span><span class="sp-line short"></span>
            <span class="sp-dot" title="${esc(pl.primary_cta || '')}"></span>
          </div>
          <figcaption><b>${esc(pl.page_type)}</b>${esc(String(pl.primary_cta || '').slice(0, 34))}
            <span class="muted">${esc(String(pl.position || '').slice(0, 60))}</span>
            ${pl.repeat_after_px ? `<span class="muted">repeats every ${esc(String(pl.repeat_after_px))}px</span>` : ''}
            ${pl.sticky && !/^no$/i.test(String(pl.sticky)) ? `<span class="muted">sticky: ${esc(String(pl.sticky).slice(0, 40))}</span>` : ''}
          </figcaption>
        </figure>`;
      }).join('')}</div>`;
  }

  const family = sp.family_resemblance || (sp.creative_treatment || {}).idea;
  if (family) h += `<p class="sp-family">${esc(family)}</p>`;
  return h + `</div>`;
}

function specsPane(o, d, aspect) {
  const sp = o.spec || {};
  // The two aspects that are about how a control looks and feels are drawn
  // before they are tabulated.
  let h = (aspect === 'cta' || aspect === 'buttons') ? specimensPane(o, aspect) : '';
  h += `<p class="muted">Everything a designer or developer needs to build this exactly: the values, where they
    apply, what happens in every state, and what to check before it ships. Figures come from the option itself —
    nothing here is a default.</p>`;

  const chips = specHighlights(o, aspect);
  if (chips.length) {
    h += `<div class="specgrid">` + chips.map(c =>
      `<div class="specbox"><div class="k">${esc(c.k)}</div><div class="v">${esc(c.v)}</div></div>`).join('') + `</div>`;
  }

  // Colour roles get swatches, because a hex in a table is not a colour.
  const roles = arr((sp.colour || {}).roles);
  if (roles.length) {
    h += `<h3>Colour roles</h3><div class="swatchrow">` + roles.map(r => {
      const v = (String(r.value || '').match(/#[0-9a-fA-F]{3,8}/) || [])[0] || '';
      return `<figure><i style="background:${esc(v || 'transparent')}"></i>
        <figcaption><b>${esc(r.token || '')}</b>${esc(v)}${r.ratio ? `<br>${esc(r.ratio)}:1` : ''}</figcaption></figure>`;
    }).join('') + `</div>`;
    h += `<table class="data"><tr><th>Token</th><th>Value</th><th>Where it is used</th><th>On</th><th>Ratio</th></tr>` +
      roles.map(r => `<tr><td><code>${esc(r.token || '')}</code></td><td><code>${esc(txt(r.value))}</code></td><td>${esc(txt(r.use))}</td><td class="muted">${esc(txt(r.contrast_on))}</td><td>${esc(txt(r.ratio))}</td></tr>`).join('') + `</table>`;
  }

  // Everything else in the spec, rendered by shape.
  for (const [k, v] of Object.entries(sp)) {
    if (k === 'colour' && roles.length) {
      const rest = { ...(sp.colour || {}) }; delete rest.roles;
      if (Object.keys(rest).some(x => rest[x])) h += `<h3>Colour — the rest</h3>` + kvHTML(rest);
      continue;
    }
    if (v == null || v === '') continue;
    h += `<h3>${PRETTY(k)}</h3>` + shapeHTML(v);
  }

  if (o.accessibility) h += `<div class="callout good"><b>Accessibility</b>${esc(txt(o.accessibility))}</div>`;
  if (arr(o.alternatives).length) {
    h += `<h3>Alternatives — when not to use the value above</h3><table class="data"><tr><th>When</th><th>Use instead</th><th>Why</th></tr>` +
      o.alternatives.map(a => `<tr><td>${esc(txt(a.when))}</td><td><code>${esc(txt(a.instead))}</code></td><td class="muted">${esc(txt(a.why))}</td></tr>`).join('') + `</table>`;
  }
  if (arr(o.acceptance_criteria).length) {
    h += `<h3>Before it ships — what a tester checks</h3>` + o.acceptance_criteria.map((c, i) =>
      `<div class="rule"><div class="num">✓</div><div>${esc(txt(c))}</div></div>`).join('');
  }
  if (arr(d.tokens).length) {
    h += `<h3>Design tokens</h3><table class="data"><tr><th>Token</th><th>Value</th><th>Note</th></tr>` +
      d.tokens.map(t => `<tr><td><code>${esc(t.name)}</code></td><td>${isColour(t.value) ? `<span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${esc(t.value)};border:1px solid var(--line);vertical-align:-1px;margin-right:6px"></span>` : ''}<code>${esc(t.value)}</code></td><td class="muted">${esc(t.note || '')}</td></tr>`).join('') + `</table>
      <div class="row gap">
        <button class="chip" onclick="window.open('/api/options/${SHEET.id}/tokens?format=css','_blank')">CSS custom properties</button>
        <button class="chip" onclick="window.open('/api/options/${SHEET.id}/tokens?format=dtcg','_blank')">W3C DTCG JSON</button>
        <button class="chip" onclick="window.open('/api/options/${SHEET.id}/tokens?format=figma','_blank')">Figma variables</button>
      </div>`;
  }
  h += `<div class="row gap" style="margin-top:18px"><button class="chip" data-gotab="code">Now the code →</button></div>`;
  return h;
}

/* A spec field is an array of objects (a table), an array of values (a list),
   an object (key/value), or a value. Rendering it by shape keeps every aspect's
   own vocabulary intact instead of flattening six disciplines into one form. */
function shapeHTML(v) {
  if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
    const cols = [...new Set(v.flatMap(o => Object.keys(o || {})))].slice(0, 8);
    return `<table class="data"><tr>${cols.map(c => `<th>${esc(PRETTY(c))}</th>`).join('')}</tr>` +
      v.slice(0, 50).map(o => `<tr>${cols.map(c => {
        const cell = o[c];
        if (isColour(cell)) return `<td><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${esc(cell)};border:1px solid var(--line);vertical-align:-1px;margin-right:6px"></span><code>${esc(cell)}</code></td>`;
        const s = txt(cell);
        return `<td>${/^[\d.]+(px|ms|s|em|rem|ch|%)?$/.test(s) || /^#|cubic-bezier|clamp\(/.test(s) ? `<code>${esc(s)}</code>` : esc(s.slice(0, 300))}</td>`;
      }).join('')}</tr>`).join('') + `</table>`;
  }
  if (Array.isArray(v)) return `<ul>${v.slice(0, 40).map(i => `<li>${esc(txt(i))}</li>`).join('')}</ul>`;
  if (typeof v === 'object') return kvHTML(v);
  return `<p>${esc(txt(v))}</p>`;
}
function kvHTML(obj) {
  const simple = Object.entries(obj).filter(([, v]) => v != null && v !== '' && typeof v !== 'object');
  const complex = Object.entries(obj).filter(([, v]) => v && typeof v === 'object');
  let h = '';
  if (simple.length) {
    h += `<div class="specgrid">` + simple.map(([k, v]) =>
      `<div class="specbox"><div class="k">${esc(PRETTY(k))}</div><div class="v">${isColour(v) ? `<span style="display:inline-block;width:14px;height:14px;border-radius:4px;background:${esc(v)};border:1px solid var(--line);vertical-align:-2px;margin-right:6px"></span>` : ''}${esc(txt(v).slice(0, 90))}</div></div>`).join('') + `</div>`;
  }
  for (const [k, v] of complex) h += `<h4>${esc(PRETTY(k))}</h4>` + shapeHTML(v);
  return h;
}

// ---- 3. the code -----------------------------------------------------------
function codeBlock(path, lang, code) {
  const key = 'c' + Math.random().toString(36).slice(2, 9);
  return `<div class="codeblock">
    <div class="bar"><span class="lang">${esc(lang || 'css')}</span><span class="path">${esc(path || '')}</span>
      <button data-copy="${key}">Copy</button></div>
    <pre><code id="${key}">${esc(code)}</code></pre></div>`;
}

function codePane(o, d, dive, id) {
  const stackList = (S.runStack || []);
  let h = `<div class="stackline">
    <span class="tag">${esc(stackList.length ? stackList.join(' · ') : 'stack not detected')}</span>
    <span>${stackList.length
      ? 'The code below is written for what the harness measured your site to be — not for a generic page.'
      : 'The harness could not name the stack, so the code is framework-neutral CSS you can drop in anywhere.'}</span>
  </div>`;

  const own = [['css', 'CSS'], ['html', 'HTML'], ['js', 'JavaScript']]
    .map(([k, lang]) => [k, lang, (o.code || {})[k]])
    .filter(([, , c]) => c && String(c).trim().length > 4);
  if (own.length) {
    h += `<h3>The option, in code</h3><p class="muted small">The lines that carry the idea. The full implementation is below.</p>`;
    for (const [k, lang, code] of own) h += codeBlock(`${d.option.agent}-${d.option.ref}.${k}`, lang, code);
  }

  if (dive) {
    const x = dive.data || {};
    h += `<h3>Full implementation</h3>`;
    if (x.summary) h += `<p>${esc(txt(x.summary))}</p>`;
    if (x.stack_notes) h += `<div class="callout"><b>Written for your stack</b>${esc(txt(x.stack_notes))}</div>`;
    if ((x.tokens || {}).css) h += codeBlock('tokens.css', 'css', x.tokens.css);
    for (const f of arr(x.files)) {
      h += `<h4>${esc(f.path || 'file')}</h4>`;
      if (f.purpose) h += `<p class="muted small">${esc(f.purpose)}${f.replaces ? ` — replaces <code>${esc(f.replaces)}</code>` : ''}</p>`;
      h += codeBlock(f.path, f.language || 'css', f.content || '');
    }
    for (const c of arr(x.components)) {
      h += `<h4>Component — ${esc(c.name)}</h4>`;
      if (c.usage) h += `<p class="muted small">${esc(c.usage)}</p>`;
      if (c.markup) h += codeBlock(`${c.name}.html`, 'html', c.markup);
      if (arr(c.props).length) h += `<table class="data"><tr><th>Property</th><th>Does</th></tr>` +
        c.props.map(p => `<tr><td><code>${esc(p.name)}</code></td><td>${esc(txt(p.does))}</td></tr>`).join('') + `</table>`;
    }
    for (const [k, title, cols] of [['responsive', 'Responsive behaviour', ['breakpoint', 'behaviour']],
      ['qa_checklist', 'QA checklist', ['check', 'how', 'pass_when']], ['alternatives', 'Alternatives', ['instead_of', 'use', 'when']]]) {
      if (!arr(x[k]).length) continue;
      h += `<h4>${title}</h4><table class="data"><tr>${cols.map(c => `<th>${esc(PRETTY(c))}</th>`).join('')}</tr>` +
        x[k].map(r => `<tr>${cols.map(c => `<td>${esc(txt(r[c]))}</td>`).join('')}</tr>`).join('') + `</table>`;
    }
    if (x.migration) { h += `<h4>Migration — how to ship it without a regression on every page at once</h4>`; h += shapeHTML(x.migration); }
    if (x.performance_budget) { h += `<h4>Performance budget</h4>`; h += shapeHTML(x.performance_budget); }
    if (x.accessibility) { h += `<h4>Accessibility</h4>`; h += shapeHTML(x.accessibility); }
    if (arr(x.open_questions).length) h += `<div class="callout warn"><b>Open questions</b>${x.open_questions.map(q => esc(txt(q))).join('<br>')}</div>`;
    h += `<div class="row gap" style="margin-top:16px"><button class="chip" id="diveGo">Write it again</button>
      <span class="muted small">Produced by ${esc((x.meta || {}).modelName || '')}</span></div>`;
  } else {
    h += `<div class="callout"><b>No implementation written yet</b>
      The Implementation Engineer takes this one option and writes the complete files, the tokens, the migration
      from what your site has today, the QA checklist and the performance budget — for
      ${stackList.length ? `<strong>${esc(stackList.join(' · '))}</strong>, which is what your site is actually built on` : 'a framework-neutral stack'}.</div>
      <textarea id="diveReq" rows="2" placeholder="Anything to add? (optional — e.g. “we use CSS modules, no Tailwind”)"></textarea>
      <div class="row gap"><button class="chip" id="diveGo">Write the implementation</button></div>`;
  }
  h += `<div id="diveLog" class="log hidden" style="height:180px;margin-top:12px"></div><div id="diveOut"></div>`;
  return h;
}

function wireSheetActions(id, d) {
  $$('[data-copy]').forEach(b => {
    b.onclick = async () => {
      const el = document.getElementById(b.dataset.copy);
      try { await navigator.clipboard.writeText(el.textContent); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1600); }
      catch { toast('Could not copy — select the text instead', true); }
    };
  });
  $$('[data-gotab]').forEach(b => { b.onclick = () => { const t = $(`[data-sheet="${b.dataset.gotab}"]`); if (t) t.click(); }; });
  const choose = $('#chooseGo');
  // The same exclusive choice as the card's button: one option per aspect.
  if (choose) choose.onclick = async () => {
    try {
      await api(`/api/options/${id}/select`, { method: 'POST', body: JSON.stringify({ chosen: !d.option.chosen }) });
      toast(d.option.chosen ? 'Cleared' : 'Chosen — it replaces any other choice for this aspect');
      S.vis = null;
      $('#sheet').classList.remove('on'); refreshRun();
    } catch (e) { toast(e.message, true); }
  };
  const go = $('#diveGo');
  if (go) go.onclick = async () => {
    try {
      const req = ($('#diveReq') || {}).value || '';
      await api(`/api/options/${id}/deepdive`, { method: 'POST', body: JSON.stringify({ request: req }) });
      go.disabled = true; go.textContent = 'Writing…';
      $('#diveLog').classList.remove('hidden');
      $('#diveLog').innerHTML = '<div>Starting — this reads your site’s stack and writes the files for it.</div>';
      const es = new EventSource(`/api/options/${id}/dive-events`);
      es.onmessage = async ev => {
        const m = JSON.parse(ev.data);
        if (m.type === 'log') { $('#diveLog').insertAdjacentHTML('beforeend', `<div class="${esc(m.kind || '')}">${esc(m.text)}</div>`); $('#diveLog').scrollTop = 1e6; }
        if (m.type === 'end') {
          es.close();
          const fresh = await api(`/api/options/${id}`);
          SHEET.data = fresh; SHEET.option = fresh.option.data; SHEET.tab = 'code';
          renderSheet(); refreshRun();
        }
      };
    } catch (err) { toast(err.message, true); go.disabled = false; go.textContent = 'Write the implementation'; }
  };
}

/* Choosing is a single click and it is exclusive within the aspect — a site
   ships one typography system. Clicking the chosen one again clears it. */
async function chooseOption(id) {
  if (!id) return toast('This option was not stored separately', true);
  try {
    /* The desired state, not a toggle: api() retries a lost POST, and a
       retried toggle would flip the choice straight back. */
    const before = ((S.runData && S.runData.options) || []).find(o => o.id === id);
    const r = await api(`/api/options/${id}/select`, { method: 'POST', body: JSON.stringify({ chosen: !(before && before.chosen) }) });
    const row = (S.runData.options || []).find(o => o.id === id);
    if (row) {
      for (const o of S.runData.options) if (o.agent === row.agent) o.chosen = 0;
      row.chosen = r.chosen ? 1 : 0;
    }
    renderAspects(S.runData);
    renderActions(S.runData);
    S.vis = null;
    toast(r.chosen ? `Chosen — ${r.chosenInRun.length} of 6 aspects decided` : 'Cleared');
  } catch (e) { toast(e.message, true); }
}

/* ===========================================================================
   The Design Visualiser.

   Three steps on one screen: the design system you chose, the pages and
   sections the Site Architect planned (on DeepSeek, through OpenRouter) with
   everything tickable, and the three things that get built from them.
   =========================================================================== */
const VIS = { openPage: null };

async function loadVis(force) {
  if (!S.run) { $('#visEmpty').classList.remove('hidden'); $('#visBody').classList.add('hidden'); return; }
  $('#visEmpty').classList.add('hidden'); $('#visBody').classList.remove('hidden');
  if (S.vis && !force) return renderVis();
  // One request at a time. A reload asked for while another is in flight (a
  // choice made during the 15-second refresh) waits for it and then runs, so
  // a choice is never drawn from the answer to an earlier request.
  if (S.visLoading) { await S.visLoading.catch(() => {}); return loadVis(true); }
  // "Reading…" only for a study that is not on screen yet. Every edit used to
  // blank the study being edited first (S.vis = null), which emptied the page
  // and made the browser jump back to the top.
  if (VIS.shown !== S.run) { $('#visChosen').innerHTML = `<p class="muted">Reading your choices…</p>`; VIS.cards = null; }
  const run = S.run;
  S.visLoading = api(`/api/runs/${run}/visualiser`);
  try { S.vis = await S.visLoading; if (run === S.run) { VIS.shown = run; renderVis(); } }
  catch (e) { $('#visChosen').innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; VIS.cards = null; }
  finally { S.visLoading = null; }
}

function renderVis() {
  const v = S.vis;
  if (!v) return;
  // A redraw must never move the reader: not after a choice, not on the
  // refresh that runs every 15 seconds while something is building.
  const y = window.scrollY;
  renderVisSections(v);
  if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
}

function renderVisSections(v) {
  const d = v.doc || {};
  $('#visBrand').textContent = v.brand.brand;
  const decided = (d.chosen || []).filter(c => c.chosen).length;
  $('#visMeta').textContent = `${v.brand.category || ''} · study #${v.run.id} · ${decided} of 6 aspects chosen`
    + ((d.counts && d.counts.pages) ? ` · ${d.counts.pages} pages, ${d.counts.sections} sections selected` : '');

  const archReady = v.architect.status === 'done' && v.architect.architecture;
  $('#visSteps').innerHTML = [
    ['1', 'Choose', `${decided}/6 aspects`, decided > 0],
    ['2', 'Plan the pages', archReady ? `${(v.architect.architecture.pages || []).length} pages planned`
      : v.architect.status === 'running' ? 'the architect is reading your site…'
      : v.architect.status === 'error' ? 'it failed — try again' : 'not run yet', archReady],
    ['3', 'Art-direct', (() => {
      const r = v.render || {};
      if (r.plan) return `${r.plan.covered} of ${r.plan.total} sections directed`;
      return (r.agents || []).some(a => a.status === 'running') ? 'directing the build…' : 'not run yet';
    })(), !!((v.render || {}).plan)],
    ['4', 'Build', (v.builds || []).filter(b => b.status === 'done').length ? `${(v.builds || []).filter(b => b.status === 'done').length} built` : 'nothing built yet', (v.builds || []).some(b => b.status === 'done')]
  ].map(([n, label, note, on]) => `<div class="vstep ${on ? 'on' : ''}"><b>${n}</b><span>${label}<small>${esc(note)}</small></span></div>`).join('');

  $('#visActions').innerHTML = `<button class="chip" onclick="window.open('/api/runs/${v.run.id}/tokens','_blank')">Tokens (CSS)</button>
    <button class="chip" id="visRefresh">Refresh</button>`;
  $('#visRefresh').onclick = () => loadVis(true);

  renderChosenGrid(v);
  renderSystem(v);
  renderAudit(v);
  renderArch(v);
  renderDirection(v);
  renderBuild(v);
  renderPrompt(v);
  renderLive(v);
  scheduleVisPoll(v);
}

/* ONE refresh timer for the whole Visualiser, while something is running.
   Each running step used to schedule its own, so they multiplied, and each
   redraw wiped the progress on screen. */
function scheduleVisPoll(v) {
  clearTimeout(VIS.poll);
  if (!v || !v.running) return;
  if (!S.es) stream(S.run);
  VIS.poll = setTimeout(() => { if (S.view === 'visualiser' && S.run === v.run.id) loadVis(true); }, 15000);
}

const TASK_NAMES = { visualdirector: 'Visual Director', visualcopy: 'Page Copy & Detail', architect: 'Site Architect' };
/* The live panel: what is running, each agent's progress, the whole log. */
function renderLive(v) {
  const box = $('#visLive');
  if (!box) return;
  const running = !!(v && v.running);
  box.classList.toggle('hidden', !running);
  if (!running) { S.jobState = null; return; }
  if (!S.jobState && v.job && v.job.state) S.jobState = v.job.state;
  const logEl = $('#visLiveLog');
  if (logEl && !logEl.children.length && v.job && (v.job.log || []).length) {
    logEl.innerHTML = v.job.log.map(l => `<div class="${esc(l.kind || '')}">[${Math.floor((l.elapsed || 0) / 60)}:${String((l.elapsed || 0) % 60).padStart(2, '0')}] ${esc(l.text)}</div>`).join('');
    logEl.scrollTop = 1e6;
  }
  renderLiveHead();
}
function renderLiveHead() {
  const head = $('#visLiveHead');
  if (!head) return;
  const st = S.jobState || {};
  const started = ((S.vis || {}).job || {}).started;
  const mins = started ? Math.max(0, Math.round((Date.now() - started) / 60000)) : null;
  const agents = Object.entries(st.agents || {}).filter(([k]) => TASK_NAMES[k]);
  head.innerHTML = `<span class="spin"></span><b>${esc(st.taskLabel || st.phaseLabel || 'Working')}</b>
    ${mins != null ? `<span class="muted small">${mins} min so far</span>` : ''}
    ${agents.map(([k, a]) => `<span class="pill ${a.status === 'done' ? 'ok' : a.status === 'error' ? 'bad' : 'warn'}">${esc(TASK_NAMES[k])}
      ${a.status === 'done' ? 'done' : a.status === 'error' ? 'failed' : a.of ? `${a.done || 0} of ${a.of} batches` : 'working'}</span>`).join('')}`;
}

const ASPECT_ORDER = ['type', 'rhythm', 'cta', 'transitions', 'buttons', 'aesthetics'];

/* Each card carries a live preview, so redrawing all six on every choice
   reloaded six previews and made the page flash and jump. Only a card whose
   markup actually changed is replaced; the rest are left exactly as they are. */
function renderChosenGrid(v) {
  const box = $('#visChosen');
  const cards = ASPECT_ORDER.map(key => [key, chosenCard(v, key)]);
  const onScreen = box.querySelectorAll('article[data-key]');
  if (onScreen.length !== cards.length || !VIS.cards) {
    box.innerHTML = cards.map(([, html]) => html).join('');
  } else {
    for (const [key, html] of cards) {
      if (VIS.cards[key] === html) continue;
      const el = box.querySelector(`article[data-key="${key}"]`);
      if (el) el.outerHTML = html;
    }
  }
  VIS.cards = Object.fromEntries(cards);

  $$('[data-swap]').forEach(b => { b.onclick = async () => {
    const card = b.closest('.chosen-card');
    const wasOn = b.classList.contains('on');
    // Show the choice at once; the server and the redraw follow.
    card.querySelectorAll('.swap:not(.ghost)').forEach(x => { x.classList.toggle('on', x === b && !wasOn); x.disabled = true; });
    card.classList.add('saving');
    try {
      await api(`/api/options/${b.dataset.swap}/select`, { method: 'POST', body: JSON.stringify({ toggle: true }) });
      S.runData = null;
      await loadVis(true);            // the current screen stays up until the new one is ready
      // A card whose markup came back unchanged was not redrawn: give it back its buttons.
      if (card.isConnected && VIS.cards) { delete VIS.cards[card.dataset.key]; renderChosenGrid(S.vis); }
      toast('Design system updated');
    } catch (e) {
      toast(e.message, true);
      VIS.cards = null; renderChosenGrid(S.vis);   // put the card back as it was
    }
  }; });
  $$('[data-open]').forEach(b => { b.onclick = () => { if (b.dataset.open) openOption(+b.dataset.open, 'specs'); }; });
}

function chosenCard(v, key) {
    const a = (v.aspects || []).find(x => x.key === key) || { options: [], status: 'pending' };
    const chosen = a.options.find(o => o.chosen);
    const rec = a.options.find(o => o.ref === ((a.recommended || {}).option));
    const show = chosen || rec;
    const sub = ASPECT_SUB[key] || '';
    if (!a.options.length) {
      return `<article class="chosen-card empty" data-key="${key}">
        <div class="chosen-top"><span class="aspect-mark">${esc(ASPECT_MARK[key])}</span><h4>${esc(a.name)}</h4></div>
        <p class="muted small">${a.status === 'done' ? 'No options survived verification.' : 'This aspect has not produced options yet.'}</p></article>`;
    }
    return `<article class="chosen-card ${chosen ? 'picked' : 'fallback'}" data-key="${key}">
      <div class="chosen-top">
        <span class="aspect-mark">${esc(ASPECT_MARK[key])}</span>
        <div><h4>${esc(a.name)}</h4><p class="muted small">${esc(sub)}</p></div>
        <span class="pill ${chosen ? 'ok' : 'warn'}" title="${chosen ? 'You chose this option' : 'You have not chosen one, so the agent’s own recommendation is being used'}">${chosen ? 'CHOSEN' : 'DEFAULT'}</span>
      </div>
      ${show ? `<div class="chosen-pick">
        <span class="thumbbox"><iframe class="chosen-thumb" loading="lazy" tabindex="-1" aria-hidden="true"
          sandbox="allow-same-origin" scrolling="no" title="Preview of ${esc(show.name || show.ref)}"
          src="/api/options/${show.id}/preview.html"></iframe></span>
        <div class="chosen-words">
          <p class="ref"><span>${esc(show.ref)}</span> ${esc(show.name)}</p>
          <p class="descriptor">${esc(String(show.one_liner || show.why || '').slice(0, 170))}</p>
          <div class="mood">${(show.mood || []).slice(0, 3).map(m => `<span>${esc(m)}</span>`).join('')}</div>
        </div>
      </div>` : ''}
      <div class="chosen-swap">
        ${a.options.map(o => `<button class="swap ${o.chosen ? 'on' : ''}" data-swap="${o.id}" title="${esc(o.name)}">${esc(o.ref)}</button>`).join('')}
        <button class="swap ghost" data-open="${show ? show.id : ''}">Open</button>
      </div>
    </article>`;
}

function renderSystem(v) {
  const sys = ((v.doc || {}).system) || {};
  const vars = sys.vars || {};
  const asp = sys.aspects || {};
  const roles = ((asp.aesthetics || {}).roles || []);
  const steps = ((asp.type || {}).steps || []);
  const fams = ((asp.type || {}).families || []);
  $('#visTokenCount').textContent = `${(sys.tokens || []).length} tokens · ${Object.keys(vars).length} resolved values`;
  let h = '';
  if (roles.length) {
    h += `<div class="swatchrow">${roles.slice(0, 8).map(r => `<figure><i style="background:${esc(r.value)}"></i>
      <figcaption><b>${esc(r.token)}</b>${esc(r.value)}</figcaption></figure>`).join('')}</div>`;
  }
  if (fams.length) {
    h += `<table class="data"><tr><th>Role</th><th>Typeface</th><th>Weights</th><th>Source</th></tr>` +
      fams.map(f => `<tr><td>${esc(f.role)}</td><td style="font-weight:600">${esc(f.family)}</td>
        <td>${esc((f.weights || []).join(', '))}</td><td class="muted">${esc(f.source || '')}</td></tr>`).join('') + `</table>`;
  }
  if (steps.length) {
    h += `<table class="data"><tr><th>Step</th><th>Desktop</th><th>Mobile</th><th>Weight</th><th>Use</th></tr>` +
      steps.slice(0, 10).map(x => `<tr><td><b>${esc(x.token)}</b></td><td>${esc(x.px ? x.px + 'px' : x.clamp || '')}</td>
        <td>${esc(x.pxMobile ? x.pxMobile + 'px' : '—')}</td><td>${esc(x.weight || '')}</td>
        <td class="muted">${esc(String(x.use || '').slice(0, 60))}</td></tr>`).join('') + `</table>`;
  }
  const key = [['--ap-btn-h', 'Primary action height'], ['--ap-btn-radius', 'Corner radius'], ['--ap-measure', 'Line length'],
    ['--ap-section-space', 'Section padding'], ['--ap-container', 'Container'], ['--ap-leading-body', 'Body leading']]
    .filter(([k]) => vars[k]);
  if (key.length) h += `<div class="specchips vis">${key.map(([k, label]) => `<span><b>${esc(label)}</b> ${esc(vars[k])}
    <i>${esc((sys.varSource || {})[k] || '')}</i></span>`).join('')}</div>`;
  if (!h) h = `<p class="muted">Nothing has been chosen yet, and no aspect has produced options to fall back on.</p>`;
  $('#visSystem').innerHTML = h;
}

function renderAudit(v) {
  const rows = v.audit || [];
  if (!rows.length) return $('#visAudit').innerHTML = `<p class="muted">Nothing to check until an aspect has been chosen.</p>`;
  $('#visAudit').innerHTML = `<table class="data audit">` + rows.map(r =>
    `<tr class="${r.pass ? 'pass' : 'fail'}"><td><span class="dot"></span>${esc(r.check)}</td>
      <td><b>${esc(r.value)}</b></td><td class="muted">${esc(r.want)}</td>
      <td class="muted small">${esc(r.detail || '')}</td></tr>`).join('') + `</table>`;
}

function renderArch(v) {
  const a = v.architect;
  const model = `${v.architectModel.model} on ${v.architectModel.provider}`;
  if (a.status === 'running' || (v.running && a.status !== 'done')) {
    $('#visArch').innerHTML = `<div class="card"><div class="card-body"><p class="muted">
      The Site Architect is reading the whole crawled site and planning its pages — on ${esc(model)}. This takes a few minutes;
      its progress is shown live at the top of this page.</p></div></div>`;
    return;
  }
  if (a.status !== 'done' || !a.architecture) {
    $('#visArch').innerHTML = `<div class="card"><div class="card-body">
      <p class="nom">The architect analyses <strong>your crawled website</strong> — every page Scrapy found, its template, its length,
      its headings and its forms — and plans what each page should carry to be comprehensive, plus the pages the site does not have yet.
      It runs on <strong>${esc(model)}</strong>.</p>
      ${a.error ? `<div class="callout bad">${esc(a.error)}</div>` : ''}
      <div class="actions"><button class="primary" id="runArch">Plan the pages and sections</button>
      <span class="muted small">Reads the stored crawl — nothing is re-measured.</span></div></div></div>`;
    $('#runArch').onclick = async () => {
      $('#runArch').disabled = true;
      try { await api(`/api/runs/${S.run}/architecture`, { method: 'POST', retries: 0 }); toast('The Site Architect is reading your site'); stream(S.run); S.vis = null; await loadVis(true); }
      catch (e) { toast(e.message, true); $('#runArch').disabled = false; }
    };
    return;
  }

  const arch = a.architecture;
  const picks = v.picks || {};
  const on = (pk, sk) => { const x = picks[`${pk}::${sk || ''}`]; return x ? x.on : true; };
  const pages = arch.pages || [];
  if (!VIS.openPage) VIS.openPage = (pages[0] || {}).key;
  const totalOn = pages.reduce((n, p) => n + (p.sections || []).filter(s => on(p.key, s.key)).length, 0);

  $('#visArchSub').innerHTML = `${esc(a.headline || arch.site_type || '')} <span class="muted">— planned by ${esc(a.model || model)}. ${totalOn} sections ticked.</span>`;

  $('#visArch').innerHTML = `<div class="arch">
    <aside class="arch-pages">
      <div class="arch-pages-head"><h4>${pages.length} pages</h4>
        <button class="chip" id="pickAll">All</button><button class="chip" id="pickEssential">Essential only</button></div>
      ${pages.map(p => {
        const sel = (p.sections || []).filter(s => on(p.key, s.key)).length;
        const inProject = on(p.key);
        return `<div class="arch-row ${inProject ? '' : 'off'}">
          <button class="arch-tick" data-pagepick="${esc(p.key)}" aria-pressed="${inProject}"
            title="${inProject ? 'In the project — click to leave it out' : 'Left out — click to put it back'}"><span>${inProject ? '✓' : ''}</span></button>
          <button class="arch-page ${VIS.openPage === p.key ? 'on' : ''}" data-page="${esc(p.key)}">
            <span class="arch-page-name">${esc(p.name)}${p.source === 'user' ? '<i class="newtag yours">YOURS</i>' : p.status === 'new'
              ? (p.claimed_status === 'existing' ? '<i class="newtag tmpl">TEMPLATE</i>' : '<i class="newtag">NEW</i>') : ''}</span>
            <span class="muted small">${esc(p.url || '')}</span>
            <span class="arch-count">${sel}/${(p.sections || []).length}</span>
          </button></div>`;
      }).join('')}
      <button class="arch-add ${VIS.openPage === '__new' ? 'on' : ''}" id="addPageOpen">+ Add a page of your own</button>
      ${(arch.flows || []).length ? `<div class="arch-flows"><h4>Visitor journeys</h4>
        ${arch.flows.map(f => `<div class="flow"><b>${esc(f.name)}</b>
          <span>${(f.steps || []).map(st => esc((pages.find(x => x.key === st.page_key) || {}).name || st.page_key)).join(' → ')}</span></div>`).join('')}</div>` : ''}
    </aside>
    <div class="arch-body" id="archBody"></div>
  </div>`;

  $$('[data-page]').forEach(b => { b.onclick = () => { VIS.openPage = b.dataset.page; renderArch(v); }; });
  $('#addPageOpen').onclick = () => { VIS.openPage = '__new'; renderArch(v); };
  $$('[data-pagepick]').forEach(b => { b.onclick = async () => {
    const key = b.dataset.pagepick;
    const next = b.getAttribute('aria-pressed') !== 'true';
    try {
      await api(`/api/runs/${S.run}/picks`, { method: 'POST', body: JSON.stringify({ page: key, section: '', on: next }) });
      S.vis = null; await loadVis(true);
      toast(next ? 'Page added to the project' : 'Page left out — nothing downstream will build it');
    } catch (e) { toast(e.message, true); }
  }; });
  $('#pickAll').onclick = () => bulkPick(v, () => true);
  $('#pickEssential').onclick = () => bulkPick(v, s => s.priority === 'essential');
  if (VIS.openPage === '__new') renderAddPage(v);
  else renderArchPage(v, pages.find(p => p.key === VIS.openPage) || pages[0]);
}

/* ---------------------------------------------------------------------------
   The user's own pages and sections. Name a page and every section such a page
   could carry is suggested (the architect's model, or the page-type library);
   tick what you want, add sections of your own, and it joins the project like
   any page the architect planned. */
const ADD = { name: '', purpose: '', suggestions: null, source: '', note: '', picked: null, own: [], loading: false };

const patternSelect = (v, value, attr) => `<select ${attr}>${Object.entries(v.patterns || {}).map(([k, label]) =>
  `<option value="${esc(k)}"${k === value ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;

function ownRows(v, list, prefix) {
  return list.map((o, i) => `<div class="own-row">
    <input placeholder="Section name" value="${esc(o.name)}" data-${prefix}name="${i}">
    <input placeholder="What it is for (optional)" value="${esc(o.purpose)}" data-${prefix}purpose="${i}">
    ${patternSelect(v, o.pattern || 'editorial', `data-${prefix}pattern="${i}"`)}
    <button class="chip" data-${prefix}drop="${i}" title="Remove this row">✕</button></div>`).join('');
}
function wireOwnRows(list, prefix, rerender, onType = () => {}) {
  $$(`[data-${prefix}name]`).forEach(el => { el.oninput = () => { list[+el.dataset[prefix + 'name']].name = el.value; onType(); }; });
  $$(`[data-${prefix}purpose]`).forEach(el => { el.oninput = () => { list[+el.dataset[prefix + 'purpose']].purpose = el.value; }; });
  $$(`[data-${prefix}pattern]`).forEach(el => { el.onchange = () => { list[+el.dataset[prefix + 'pattern']].pattern = el.value; }; });
  $$(`[data-${prefix}drop]`).forEach(el => { el.onclick = () => { list.splice(+el.dataset[prefix + 'drop'], 1); rerender(); }; });
}
function suggestionList(sugg, picked) {
  return `<div class="sugg">${sugg.map((x, i) => `<label class="sugg-row ${picked.has(i) ? 'on' : ''}">
    <input type="checkbox" data-sugg="${i}" ${picked.has(i) ? 'checked' : ''}>
    <span class="sugg-main"><b>${esc(x.name)}</b> <span class="prio ${esc(x.priority)}">${esc(PRIO[x.priority] || x.priority)}</span>
      <span class="muted small">${esc(x.pattern)}</span>
      <span class="sugg-purpose">${esc(x.purpose)}</span>${x.content ? `<span class="muted small">${esc(x.content)}</span>` : ''}</span></label>`).join('')}</div>`;
}

function renderAddPage(v) {
  const host = $('#archBody');
  if (ADD.run !== S.run) Object.assign(ADD, { run: S.run, name: '', purpose: '', suggestions: null, source: '', note: '', picked: null, own: [], loading: false });
  const sugg = ADD.suggestions || [];
  if (!ADD.picked) ADD.picked = new Set();
  const count = ADD.picked.size + ADD.own.filter(o => o.name.trim()).length;
  host.innerHTML = `<div class="arch-head"><div>
      <p class="eyebrow">A page of your own</p><h3>Add a page</h3>
      <p class="nom">Name the page. Every section such a page could carry is suggested — tick the ones you want, and add any of your own.</p></div></div>
    <div class="addpage">
      <label>Page name<input id="addName" placeholder="e.g. Trade fairs, Recipes, Sustainability" value="${esc(ADD.name)}"></label>
      <label>What it is for <span class="muted small">(optional — sharpens the suggestions)</span>
        <input id="addPurpose" placeholder="e.g. invite distributors to meet us at trade fairs" value="${esc(ADD.purpose)}"></label>
      <div class="row gap"><button class="chip" id="addSuggest" ${ADD.loading ? 'disabled' : ''}>${ADD.loading ? 'Suggesting sections…' : sugg.length ? 'Suggest again' : 'Suggest sections'}</button></div>
      ${ADD.note ? `<p class="muted small">${esc(ADD.note)}</p>` : ''}
      ${sugg.length ? `<h4>Suggested sections <span class="muted small">${ADD.source === 'model' ? 'from the Site Architect' : 'from the page-type library'} · ${ADD.picked.size} of ${sugg.length} ticked</span></h4>
        <div class="row gap"><button class="chip" id="suggAll">Tick all</button><button class="chip" id="suggNone">Untick all</button></div>
        ${suggestionList(sugg, ADD.picked)}` : ''}
      <h4>Your own sections</h4>
      <div id="ownRows">${ownRows(v, ADD.own, 'own')}</div>
      <button class="chip" id="ownAdd">+ Add a section of your own</button>
      <div class="actions"><button class="primary" id="addPageGo" ${ADD.name.trim() && count ? '' : 'disabled'}>
        Add the page${count ? ` with ${count} section${count === 1 ? '' : 's'}` : ''}</button>
        ${ADD.name.trim() && !count ? '<span class="muted small">Tick a suggestion or add a section of your own.</span>' : ''}</div>
    </div>`;
  const rerender = () => renderAddPage(v);
  /* No redraw while typing or on leaving the field: a redraw replaces the
     inputs, so whatever was typed next into "What it is for" was lost. The
     button is updated in place instead. */
  const syncGo = () => {
    const go = $('#addPageGo');
    if (!go) return;
    const n = ADD.picked.size + ADD.own.filter(o => o.name.trim()).length;
    go.disabled = !(ADD.name.trim() && n);
    go.textContent = `Add the page${n ? ` with ${n} section${n === 1 ? '' : 's'}` : ''}`;
  };
  $('#addName').oninput = e => { ADD.name = e.target.value; syncGo(); };
  $('#addPurpose').oninput = e => { ADD.purpose = e.target.value; };
  $('#addSuggest').onclick = async () => {
    if (!ADD.name.trim()) return toast('Name the page first', true);
    ADD.loading = true; rerender();
    try {
      const r = await api(`/api/runs/${S.run}/pages/suggest`, { method: 'POST', body: JSON.stringify({ name: ADD.name, purpose: ADD.purpose }) });
      ADD.suggestions = r.sections; ADD.source = r.source; ADD.note = r.source === 'model' ? '' : r.note;
      ADD.picked = new Set(r.sections.map((x, i) => x.priority !== 'optional' ? i : -1).filter(i => i >= 0));
    } catch (e) { toast(e.message, true); }
    ADD.loading = false; rerender();
  };
  $$('[data-sugg]').forEach(el => { el.onchange = () => { const i = +el.dataset.sugg; if (el.checked) ADD.picked.add(i); else ADD.picked.delete(i); rerender(); }; });
  if ($('#suggAll')) $('#suggAll').onclick = () => { ADD.picked = new Set(sugg.map((x, i) => i)); rerender(); };
  if ($('#suggNone')) $('#suggNone').onclick = () => { ADD.picked = new Set(); rerender(); };
  wireOwnRows(ADD.own, 'own', rerender, syncGo);
  $('#ownAdd').onclick = () => { ADD.own.push({ name: '', purpose: '', pattern: 'editorial' }); rerender(); };
  $('#addPageGo').onclick = async () => {
    const sections = [...sugg.filter((x, i) => ADD.picked.has(i)), ...ADD.own.filter(o => o.name.trim())];
    $('#addPageGo').disabled = true;
    try {
      const r = await api(`/api/runs/${S.run}/additions`, { method: 'POST', retries: 0,
        body: JSON.stringify({ page: { name: ADD.name, purpose: ADD.purpose }, sections }) });
      toast(`${ADD.name} added with ${r.sections.length} section${r.sections.length === 1 ? '' : 's'}`);
      Object.assign(ADD, { name: '', purpose: '', suggestions: null, source: '', note: '', picked: null, own: [] });
      VIS.openPage = r.page; S.vis = null; await loadVis(true);
    } catch (e) { toast(e.message, true); $('#addPageGo').disabled = false; }
  };
}

/* Sections added to a page that already exists — the architect's or the user's. */
const MORE = { page: null, suggestions: null, picked: null, own: [], loading: false, source: '', note: '' };
function renderAddSections(v, page) {
  const host = $('#addSecs');
  if (!host) return;
  if (MORE.page !== page.key) Object.assign(MORE, { page: page.key, suggestions: null, picked: null, own: [], loading: false, source: '', note: '' });
  const sugg = MORE.suggestions || [];
  if (!MORE.picked) MORE.picked = new Set();
  const count = MORE.picked.size + MORE.own.filter(o => o.name.trim()).length;
  host.innerHTML = `<h4>Add sections to this page</h4>
    <p class="muted small">Suggestions leave out what the page already has. Anything you add is built like the architect's own sections.</p>
    <div class="row gap"><button class="chip" id="moreSuggest" ${MORE.loading ? 'disabled' : ''}>${MORE.loading ? 'Suggesting…' : sugg.length ? 'Suggest again' : 'Suggest more sections'}</button>
      <button class="chip" id="moreOwn">+ A section of your own</button></div>
    ${MORE.note ? `<p class="muted small">${esc(MORE.note)}</p>` : ''}
    ${sugg.length ? suggestionList(sugg, MORE.picked) : ''}
    <div>${ownRows(v, MORE.own, 'more')}</div>
    ${(count || MORE.own.length) ? `<div class="actions"><button class="primary" id="moreGo" ${count ? '' : 'disabled'}>Add ${count} section${count === 1 ? '' : 's'} to ${esc(page.name)}</button></div>` : ''}`;
  const rerender = () => renderAddSections(v, page);
  $('#moreSuggest').onclick = async () => {
    MORE.loading = true; rerender();
    try {
      const r = await api(`/api/runs/${S.run}/pages/suggest`, { method: 'POST', body: JSON.stringify({ page: page.key }) });
      MORE.suggestions = r.sections; MORE.source = r.source; MORE.note = r.source === 'model' ? '' : r.note;
      MORE.picked = new Set();
      if (!r.sections.length) MORE.note = 'Nothing new to suggest — this page already carries every section its type usually has.';
    } catch (e) { toast(e.message, true); }
    MORE.loading = false; rerender();
  };
  $('#moreOwn').onclick = () => { MORE.own.push({ name: '', purpose: '', pattern: 'editorial' }); rerender(); };
  $$('#addSecs [data-sugg]').forEach(el => { el.onchange = () => { const i = +el.dataset.sugg; if (el.checked) MORE.picked.add(i); else MORE.picked.delete(i); rerender(); }; });
  // Typing a section name should offer the Add button without losing focus:
  // it is shown in place rather than by a redraw.
  wireOwnRows(MORE.own, 'more', rerender, () => {
    const n = MORE.picked.size + MORE.own.filter(o => o.name.trim()).length;
    const go = $('#moreGo');
    if (go) { go.textContent = `Add ${n} section${n === 1 ? '' : 's'} to ${page.name}`; go.disabled = !n; }
  });
  if ($('#moreGo')) $('#moreGo').onclick = async () => {
    const sections = [...sugg.filter((x, i) => MORE.picked.has(i)), ...MORE.own.filter(o => o.name.trim())];
    $('#moreGo').disabled = true;
    try {
      const r = await api(`/api/runs/${S.run}/additions`, { method: 'POST', retries: 0, body: JSON.stringify({ pageKey: page.key, sections }) });
      toast(`${r.sections.length} section${r.sections.length === 1 ? '' : 's'} added to ${page.name}`);
      MORE.page = null; S.vis = null; await loadVis(true);
    } catch (e) { toast(e.message, true); $('#moreGo').disabled = false; }
  };
}

async function removeAddition(pageKey, sectionKey) {
  try {
    await api(`/api/runs/${S.run}/additions?page=${encodeURIComponent(pageKey)}${sectionKey ? `&section=${encodeURIComponent(sectionKey)}` : ''}`, { method: 'DELETE', retries: 0 });
    toast(sectionKey ? 'Section removed' : 'Page removed');
    if (!sectionKey) VIS.openPage = null;
    S.vis = null; await loadVis(true);
  } catch (e) { toast(e.message, true); }
}

async function bulkPick(v, want) {
  const pages = ((v.architect.architecture || {}).pages) || [];
  const list = [];
  for (const p of pages) for (const s of (p.sections || [])) list.push({ page: p.key, section: s.key, on: !!want(s, p) });
  try { await api(`/api/runs/${S.run}/picks`, { method: 'POST', body: JSON.stringify({ picks: list }) }); S.vis = null; await loadVis(true); }
  catch (e) { toast(e.message, true); }
}

const PRIO = { essential: 'Essential', recommended: 'Recommended', optional: 'Optional' };

function renderArchPage(v, page) {
  if (!page) return $('#archBody').innerHTML = '';
  const picks = v.picks || {};
  const on = (pk, sk) => { const x = picks[`${pk}::${sk || ''}`]; return x ? x.on : true; };
  const pages = ((v.architect.architecture || {}).pages) || [];
  $('#archBody').innerHTML = `
    <div class="arch-head">
      <div>
        <p class="eyebrow">${page.status === 'new'
          ? (page.claimed_status === 'existing'
            ? `Template · ${esc(page.url || '')} — not matched to a single crawled page`
            : 'A page your site does not have yet')
          : `Existing page · ${esc(page.url || '')}`}</p>
        <h3>${esc(page.name)}</h3>
        <p class="nom">${esc(page.intent || '')}</p>
        ${page.source === 'user' ? `<button class="chip danger" data-dropadd="${esc(page.key)}|">Remove this page</button>` : ''}
      </div>
      <div class="arch-head-meta">
        ${page.primary_action ? `<div><b>Primary action</b><span>${esc(page.primary_action)}</span></div>` : ''}
        ${page.business_goal ? `<div><b>Business goal</b><span>${esc(page.business_goal)}</span></div>` : ''}
        ${page.template ? `<div><b>Template</b><span>${esc(page.template)}</span></div>` : ''}
      </div>
    </div>
    <div class="secs">${(page.sections || []).map((sec, i) => {
      const yes = on(page.key, sec.key);
      return `<article class="sec-card ${yes ? 'on' : ''} p-${esc(sec.priority)}">
        <button class="sec-tick" data-pick="${esc(page.key)}|${esc(sec.key)}" aria-pressed="${yes}">
          <span>${yes ? '✓' : ''}</span></button>
        <div class="sec-main">
          <div class="sec-top">
            <span class="sec-n">${String(i + 1).padStart(2, '0')}</span>
            <h4>${esc(sec.name)}</h4>
            <span class="prio ${esc(sec.priority)}">${esc(PRIO[sec.priority] || sec.priority)}</span>
            ${sec.source === 'user' ? `<span class="newtag yours">YOURS</span><button class="chip danger small" data-dropadd="${esc(page.key)}|${esc(sec.key)}">Remove</button>`
              : sec.present_today === false ? '<span class="newtag">NEW SECTION</span>' : '<span class="muted small">on the page today</span>'}
          </div>
          <p class="sec-purpose">${esc(sec.purpose || '')}</p>
          ${sec.content ? `<p class="sec-copy"><b>What goes in it</b> ${esc(String(sec.content).slice(0, 420))}</p>` : ''}
          <div class="sec-meta">
            ${sec.pattern ? `<span><b>Pattern</b> ${esc(sec.pattern)}</span>` : ''}
            ${(sec.components || []).length ? `<span><b>Needs</b> ${esc(sec.components.join(', '))}</span>` : ''}
            ${sec.media ? `<span><b>Media</b> ${esc(String(sec.media).slice(0, 60))}</span>` : ''}
            ${(sec.links_to || []).length ? `<span><b>Links to</b> ${esc(sec.links_to.map(k => (pages.find(x => x.key === k) || {}).name || k).join(', '))}</span>` : ''}
            ${sec.reference ? `<span><b>Learned from</b> ${esc(sec.reference)}</span>` : ''}
          </div>
          ${sec.why ? `<p class="sec-why">${esc(sec.why)}</p>` : ''}
          ${(sec.alternatives || []).length ? `<details class="sec-alt"><summary>${sec.alternatives.length} alternative${sec.alternatives.length === 1 ? '' : 's'}</summary>
            <ul>${sec.alternatives.map(x => `<li><b>${esc(x.when || 'instead')}</b> — ${esc(x.instead || '')}</li>`).join('')}</ul></details>` : ''}
        </div>
      </article>`;
    }).join('')}</div>
    <div class="addsecs" id="addSecs"></div>`;
  renderAddSections(v, page);
  $$('[data-dropadd]').forEach(b => { b.onclick = () => {
    const [pk, sk] = b.dataset.dropadd.split('|');
    if (!sk && !confirm('Remove this page and every section you added to it?')) return;
    removeAddition(pk, sk);
  }; });

  $$('[data-pick]').forEach(b => { b.onclick = async () => {
    const [pk, sk] = b.dataset.pick.split('|');
    const next = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(next));
    b.closest('.sec-card').classList.toggle('on', next);
    b.querySelector('span').textContent = next ? '✓' : '';
    try {
      await api(`/api/runs/${S.run}/picks`, { method: 'POST', body: JSON.stringify({ page: pk, section: sk, on: next }) });
      if (S.vis) S.vis.picks[`${pk}::${sk}`] = { on: next, note: '' };
      const v2 = S.vis;
      const pg = (((v2.architect.architecture || {}).pages) || []).find(x => x.key === pk);
      const el = document.querySelector(`[data-page="${pk}"] .arch-count`);
      if (el && pg) el.textContent = `${pg.sections.filter(s2 => (v2.picks[`${pk}::${s2.key}`] || { on: true }).on).length}/${pg.sections.length}`;
    } catch (e) { toast(e.message, true); }
  }; });
}

/* Step 3 — the two models that art-direct what is actually built. The brief
   names them: Claude Opus 5.5 composes the pages, Kimi K3 writes what they
   say. Either can be changed on the Models panel; the build works without
   them, it just falls back to the renderer's own defaults. */
function renderDirection(v) {
  const r = v.render || {};
  const agents = r.agents || [];
  const running = agents.some(a => a.status === 'running') || (v.running && !r.plan);
  const ready = ((v.doc || {}).counts || {}).pages > 0;
  const host = $('#visDirect');
  if (!host) return;

  if (running) {
    host.innerHTML = `<div class="card"><div class="card-body">
      <p class="muted">${agents.map(a => `<strong>${esc(a.name)}</strong> on ${esc(a.model)}`).join(' and ')} are going through the
      sections in batches of pages — the composition and the words, at the same time. Their progress and the full log are shown
      live at the top of this page; this step fills in when they finish.</p></div></div>`;
    return;
  }

  const p = r.plan;
  host.innerHTML = `<div class="direct ${p ? 'done' : ''}">
    <div class="direct-head">
      <span class="aspect-mark">✻</span>
      <div><h3>Art-direct the build</h3>
        <p class="muted small">${agents.map(a => `<b>${esc(a.name)}</b> · ${esc(a.model)}`).join(' &nbsp;·&nbsp; ')}</p></div>
      ${p ? `<span class="pill ok">${p.covered}/${p.total} sections</span>` : ''}
    </div>
    <p class="nom">The design system says what things look like and the architecture says what is on the page.
      Neither decides how a given section is <em>composed</em> — which ground it sits on, how wide it runs,
      which one section a page turns on, and the exact words it shows. That is this step.</p>
    ${agents.filter(a => a.status === 'error').map(a => /stopped|interrupted/i.test(a.error || '')
      ? `<p class="muted small"><b>${esc(a.name)}</b> was stopped before it finished — direct again to complete it.</p>`
      : `<div class="callout bad small"><b>${esc(a.name)} failed</b>${esc(a.error)}</div>`).join('')}
    ${p ? `
      ${p.principle ? `<blockquote class="principle">${esc(p.principle)}</blockquote>` : ''}
      ${p.voice ? `<p class="muted small"><b>Voice:</b> ${esc(p.voice)}</p>` : ''}
      <div class="direct-meta">
        ${(p.meta && p.meta.director) ? `<span><b>Composition</b> ${esc((p.meta.director.model) || p.meta.director.error || '—')}</span>` : ''}
        ${(p.meta && p.meta.copy) ? `<span><b>Copy</b> ${esc((p.meta.copy.model) || p.meta.copy.error || '—')}</span>` : ''}
        ${(p.dropped || []).length ? `<span><b>Dropped</b> ${p.dropped.length} unbuildable instruction${p.dropped.length === 1 ? '' : 's'}</span>` : ''}
      </div>
      <details class="direct-detail"><summary>What it directed, page by page</summary>
        ${Object.entries(p.pages || {}).map(([k, pg]) => {
          const page = ((v.doc || {}).pages || []).find(x => x.key === k) || { name: k, sections: [] };
          return `<div class="direct-page"><h4>${esc(page.name)}${pg.moment ? ` <span class="moment">moment: ${esc(pg.moment)}</span>` : ''}</h4>
            ${pg.whyMoment ? `<p class="muted small">${esc(pg.whyMoment)}</p>` : ''}
            <table class="data"><tr><th>Section</th><th>Rendered as</th><th>Ground</th><th>Width</th><th>Density</th><th>Says</th></tr>
            ${Object.entries(pg.sections || {}).map(([sk, sv]) => {
              const sec = (page.sections || []).find(x => x.key === sk) || { name: sk };
              return `<tr${sv.emphasis ? ' class="em"' : ''}><td><b>${esc(sec.name)}</b></td>
                <td>${esc(sv.pattern || '—')}</td><td>${esc(sv.ground || '—')}</td>
                <td>${esc(sv.width || '—')}</td><td>${esc(sv.space || '—')}</td>
                <td class="muted">${esc(String(sv.headline || sv.note || '').slice(0, 90))}${sv.written ? ' <i class="newtag tmpl">WRITTEN</i>' : ''}</td></tr>`;
            }).join('')}</table></div>`;
        }).join('')}
      </details>` : ''}
    <div class="actions">
      ${!p || !(r.state || {}).current
        ? `<button class="primary" id="goDirect" ${ready && !v.running ? '' : 'disabled'}>${p ? 'Direct what needs it' : 'Art-direct the build'}</button>` : ''}
      ${p ? `<button class="chip" id="goDirectAll" ${ready && !v.running ? '' : 'disabled'}>Direct it all again</button>` : ''}
      <span class="muted small">${!ready ? 'Tick at least one page in step 2 first.'
        : v.running ? 'Something else is running for this study — wait for it to finish.'
        : p && (r.state || {}).current ? 'Every ticked section is directed.'
        : p ? `${esc((r.state || {}).why || '')} — only the pages that need it are directed.`
        : 'Runs on the sections you ticked. Both models at once.'}</span>
    </div>
  </div>`;

  const start = async (btn, all) => {
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      const res = await api(`/api/runs/${S.run}/art-direct`, { method: 'POST', retries: 0, body: JSON.stringify(all ? { all: true } : {}) });
      if (res.nothing) { toast(res.note); S.vis = null; return loadVis(true); }
      toast(res.scope === 'gaps' ? `Directing the ${res.pages} page${res.pages === 1 ? '' : 's'} that need it` : 'Directing every ticked page');
      stream(S.run);
      S.vis = null; await loadVis(true);
    } catch (e) { toast(e.message, true); S.vis = null; loadVis(true); }
  };
  if ($('#goDirect')) $('#goDirect').onclick = () => start($('#goDirect'), false);
  if ($('#goDirectAll')) $('#goDirectAll').onclick = () => start($('#goDirectAll'), true);
}

/* The selection, written as a prompt.
 *
 * Figma's REST API cannot create design content and there is no Figma Make
 * endpoint, so this is not something the app can submit on anyone's behalf.
 * What it can do is write the brief properly — every chosen value, the real
 * copy, the art direction and the constraints — and hand it over ready to
 * paste. One page at a time, because that is how these tools do their best
 * work.
 */
const PROMPT = { page: '', text: '', loading: false };

async function loadPrompt(v, pageKey) {
  PROMPT.page = pageKey || '';
  PROMPT.loading = true;
  renderPrompt(v);
  try {
    const r = await fetch(`/api/runs/${S.run}/make-prompt.txt${pageKey ? `?page=${encodeURIComponent(pageKey)}` : ''}`);
    PROMPT.text = r.ok ? await r.text() : `Could not build the prompt: ${(await r.json().catch(() => ({}))).error || r.status}`;
  } catch (e) { PROMPT.text = `Could not build the prompt: ${e.message}`; }
  PROMPT.loading = false;
  renderPrompt(v);
}

function renderPrompt(v) {
  const host = $('#visPrompt');
  if (!host) return;
  const scope = ((v.doc || {}).scope || []);
  const ready = scope.length > 0;
  const words = PROMPT.text ? PROMPT.text.trim().split(/\s+/).length : 0;
  host.innerHTML = `<div class="promptbox">
    <div class="promptbox-head">
      <span class="aspect-mark">✎</span>
      <div><h3>Hand it to Figma Make</h3>
        <p class="muted small">Your selection written as a prompt — the typefaces, the hex values, the spacing grid,
        the button anatomy, the motion, and every section in order with its real copy.</p></div>
    </div>
    <div class="callout small"><b>This one is paste, not push.</b>
      Figma's REST API cannot create design content and there is no Figma Make endpoint, so nothing can submit
      this for you. Open <a href="https://www.figma.com/make" target="_blank" rel="noopener">figma.com/make</a>,
      paste, and run it. The routes that <em>do</em> build a file for you are the plugin above and a local Dev
      Mode MCP server.</div>
    <div class="row gap">
      <label class="promptpick">For
        <select id="promptPage" ${ready ? '' : 'disabled'}>
          <option value="">the whole site (${scope.length} page${scope.length === 1 ? '' : 's'})</option>
          ${scope.map(p => `<option value="${esc(p.key)}" ${PROMPT.page === p.key ? 'selected' : ''}>${esc(p.name)} only</option>`).join('')}
        </select>
      </label>
      <button class="chip" id="promptCopy" ${PROMPT.text ? '' : 'disabled'}>Copy</button>
      <a class="chip" href="/api/runs/${(v.run || {}).id}/make-prompt.txt?download=1${PROMPT.page ? `&page=${encodeURIComponent(PROMPT.page)}` : ''}">Download .txt</a>
      <a class="chip" href="/api/runs/${(v.run || {}).id}/build-spec.html" target="_blank">Build specification</a>
      <span class="muted small">${PROMPT.loading ? 'Writing…' : words ? `${words} words` : ''}</span>
    </div>
    <textarea class="promptText" id="promptText" readonly spellcheck="false"
      placeholder="${ready ? 'Choose a page to write the prompt for.' : 'Tick at least one page in step 2 first.'}">${esc(PROMPT.text)}</textarea>
  </div>`;

  const sel = $('#promptPage');
  if (sel) sel.onchange = () => loadPrompt(v, sel.value);
  const copy = $('#promptCopy');
  if (copy) copy.onclick = async () => {
    try { await navigator.clipboard.writeText(PROMPT.text); toast('Prompt copied — paste it into Figma Make'); }
    catch { const t = $('#promptText'); t.removeAttribute('readonly'); t.select(); document.execCommand('copy'); t.setAttribute('readonly', ''); toast('Prompt copied'); }
  };
  if (!PROMPT.text && !PROMPT.loading && ready) loadPrompt(v, PROMPT.page);
}

const BUILD_CARDS = [
  { kind: 'site', title: 'The website', mark: '◻',
    what: 'Every page you ticked, built as a real clickable site — your type ramp, your colours, your buttons, your motion, and working links between the pages. It is then checked in Chrome at three widths, every fix the check finds is applied and re-checked, and a final specification document is written for you to download.' },
  { kind: 'figma', title: 'Figma', mark: '◈',
    what: 'A page per website page, desktop and phone frames, your text and colour styles as real styles, the button as a component, and the nav wired as a clickable prototype.' }
];

/* Which pages this build covers. Separate from the project scope on purpose:
   leaving a page out of the project means it is not part of the design; leaving
   it out of a build just means you did not want to wait for it this time. */
function buildPages(v) {
  const scope = ((v.doc || {}).scope || []).map(p => p.key);
  if (!VIS.buildPages) return scope;
  const keep = scope.filter(k => VIS.buildPages.has(k));
  return keep.length ? keep : scope;
}

function renderBuildScope(v) {
  const scope = ((v.doc || {}).scope || []);
  if (scope.length < 2) return '';
  const chosen = new Set(buildPages(v));
  const all = chosen.size === scope.length;
  return `<div class="buildscope">
    <div class="buildscope-head">
      <h4>What to build</h4>
      <p class="muted small">${all ? `All ${scope.length} pages.` : `${chosen.size} of ${scope.length} pages — the rest stay in the project and can be built later.`}
        Building fewer pages art-directs fewer pages, so it is quicker and cheaper.</p>
      <div class="row gap"><button class="chip" data-scope="all">All pages</button>
        <button class="chip" data-scope="first">Just the first page</button></div>
    </div>
    <div class="pagechips">${scope.map(p => `<button class="pagechip ${chosen.has(p.key) ? 'on' : ''}" data-scopepage="${esc(p.key)}">
      <span class="tick">${chosen.has(p.key) ? '✓' : ''}</span>${esc(p.name)}
      <small>${p.sections.length} section${p.sections.length === 1 ? '' : 's'}</small></button>`).join('')}</div>
  </div>`;
}

function wireBuildScope(v) {
  const scope = ((v.doc || {}).scope || []).map(p => p.key);
  $$('[data-scopepage]').forEach(b => { b.onclick = () => {
    const key = b.dataset.scopepage;
    if (!VIS.buildPages) VIS.buildPages = new Set(scope);
    if (VIS.buildPages.has(key)) VIS.buildPages.delete(key); else VIS.buildPages.add(key);
    if (!VIS.buildPages.size) VIS.buildPages = new Set(scope);
    renderBuild(v);
  }; });
  $$('[data-scope]').forEach(b => { b.onclick = () => {
    VIS.buildPages = b.dataset.scope === 'all' ? null : new Set(scope.slice(0, 1));
    renderBuild(v);
  }; });
}

function renderBuild(v) {
  const latest = {};
  for (const b of (v.builds || [])) if (!latest[b.kind]) latest[b.kind] = b;
  const ready = ((v.doc || {}).counts || {}).pages > 0;
  const st = (v.render || {}).state || { current: false, why: 'the build has not been art-directed yet' };
  /* Pressing Build is enough. If the art direction is missing or no longer
     matches what is ticked, the build runs it first and says so — nobody has to
     remember a step. Skipping it is a deliberate choice, not an oversight. */
  $('#visBuildOut').innerHTML = st.current ? '' :
    `<div class="callout"><b>Build will art-direct first</b>
      ${esc(st.why)}, so pressing Build runs Claude Opus 5.5 and Kimi K3 over the ticked sections and then builds from their plan.
      That takes a few minutes and costs a few dollars.
      <label class="skipdirect"><input type="checkbox" id="skipDirect"> Build without it, from the renderer's own defaults</label></div>`;
  $('#visBuildScope').innerHTML = renderBuildScope(v);
  wireBuildScope(v);
  const only = buildPages(v);
  const partial = only.length < (((v.doc || {}).scope || []).length || 0);
  /* The card's state comes from the SERVER: a build in progress is shown as
     building on every redraw, its buttons stay disabled, and a build stopped
     by a restart reads as stopped rather than as a fault. */
  const job = ((v.job || {}).running && (v.job.state || {})) || {};
  const buildingKind = job.task === 'build' ? job.buildKind : null;
  const busy = !!v.running;
  $('#visBuild').innerHTML = BUILD_CARDS.map(c => {
    const all = (v.builds || []).filter(x => x.kind === c.kind);
    const building = buildingKind === c.kind;
    // What the card shows is the latest FINISHED build; a stopped attempt
    // after it does not hide the site that was built before.
    const lastDone = all.find(x => x.status === 'done');
    const lastTry = all[0];
    const b = lastDone || lastTry;
    const okd = !!lastDone;
    const stopped = lastTry && lastTry.status === 'error' && /stopped|interrupted/i.test(lastTry.error || '');
    const failed = lastTry && lastTry.status === 'error' && !stopped && lastTry !== lastDone;
    return `<article class="build-card ${okd ? 'built' : ''}">
      <div class="build-top"><span class="aspect-mark">${c.mark}</span><h4>${c.title}</h4>
        ${building ? '<span class="pill warn">building…</span>'
          : okd ? '<span class="pill ok">built</span>'
          : stopped ? '<span class="pill warn">stopped</span>'
          : failed ? '<span class="pill bad">failed</span>' : ''}</div>
      <p class="muted small">${c.what}</p>
      ${building ? `<div class="callout small"><span class="spin"></span> ${esc(job.taskLabel || 'Building')} — the progress and the log are shown live at the top of this page.</div>` : ''}
      ${!building && failed ? `<div class="callout bad small"><b>The last attempt failed</b> ${esc(lastTry.error)}</div>` : ''}
      ${!building && stopped ? `<p class="muted small">The last attempt was stopped before it finished${okd ? ' — the build below is the previous one' : ''}. Build it again to carry on.</p>` : ''}
      ${c.kind === 'figma' && ready ? `<div class="figma-push" id="figmaPush" data-run="${v.run.id}"></div>` : ''}
      ${okd ? buildLinks(v, c.kind, b) : ''}
      <button class="${okd ? 'chip' : (c.kind === 'figma' ? 'chip' : 'primary')}" data-build="${c.kind}"
        ${ready && !busy && (!c.needs || latest[c.needs]) ? '' : 'disabled'}>
        ${c.kind === 'figma' ? (okd ? 'Rewrite the payload + Make prompts' : 'Write the payload + Make prompts') : okd ? 'Build it again' : `Build ${c.title.toLowerCase()}`}${partial ? ` · ${only.length} page${only.length === 1 ? '' : 's'}` : ''}</button>
      ${okd && (b.data || {}).direction && (b.data.direction.ran || b.data.direction.directed)
        ? `<p class="muted small">${b.data.direction.directed ? 'Art-directed' : 'Built from the renderer’s defaults'}${b.data.direction.ran ? ' — directed by this build' : ''}</p>` : ''}
      ${!ready ? '<p class="muted small">Tick at least one page in step 2 first.</p>'
        : busy && !building ? `<p class="muted small">${esc(job.taskLabel || 'Something else')} is running for this study — this can be built when it finishes.</p>` : ''}
    </article>`;
  }).join('');
  $$('[data-build]').forEach(b => { b.onclick = () => runBuild(b.dataset.build, b, only); });
  FIGMA.only = only;
  FIGMA.scope = ((v.doc || {}).scope || []).length;
  startFigmaPanel();
  $$('[data-claude]').forEach(b => { b.onclick = () => openInClaude(b.dataset.claude, b); });
  $$('[data-export]').forEach(b => { b.onclick = async () => {
    const label = b.textContent; b.disabled = true; b.textContent = 'Copying…';
    try {
      const r = await api(`/api/runs/${b.dataset.export}/export`, { method: 'POST', body: '{}' });
      toast(`Copied to ${r.relative} — ${r.files} files`);
    } catch (e) { toast(e.message, true); }
    b.disabled = false; b.textContent = label;
  }; });
}

/* What the quality gate found. Shown on the build itself, because a check
   whose result lives in a log is a check nobody reads. */
/* The fidelity report: how much of the specification the rendered page actually
   carries. "It matches the design" as a count rather than a claim. */
/* The engineered build, next to the generated one it replaced. The comparison
   is the point: "better" is a delta anyone can read, not an adjective. */
function engineeredBlock(d, runId) {
  const v = d.verdict || {};
  const q = d.qa || {};
  const g = d.generatedQa || {};
  const f = q.fidelity || {};
  const gf = g.fidelity || {};
  const delta = (a, b) => {
    if (a == null || b == null) return '';
    const n = b - a;
    return `<i class="${n < 0 ? 'better' : n > 0 ? 'worse' : 'same'}">${n === 0 ? 'no change' : n < 0 ? `${-n} fewer` : `${n} more`}</i>`;
  };
  return `<div class="qa ${v.worse ? 'qa--fail' : 'qa--clean'}"><span class="qa-dot"></span>
    <div style="min-width:0">
      <b>${v.worse ? 'The engineered build is worse on at least one measure' : q.clean && f.faithful ? 'Built, checked and faithful' : 'Built and checked'}</b>
      <span class="muted">${esc(d.pages)} page${d.pages === 1 ? '' : 's'} by ${esc(d.model || '')}${d.failed ? `, ${d.failed} failed` : ''} · ${Math.round((d.ms || 0) / 1000)}s · $${esc(String(d.cost || 0))}</span>
      <table class="data compare">
        <tr><th></th><th>Generated</th><th>Engineered</th><th></th></tr>
        <tr><td>Standards errors</td><td>${esc(String(g.errors ?? '—'))}</td><td><b>${esc(String(q.errors ?? '—'))}</b></td><td>${delta(g.errors, q.errors)}</td></tr>
        <tr><td>Warnings</td><td>${esc(String(g.warnings ?? '—'))}</td><td><b>${esc(String(q.warnings ?? '—'))}</b></td><td>${delta(g.warnings, q.warnings)}</td></tr>
        <tr><td>Divergences from the spec</td><td>${esc(String(gf.diverged ?? '—'))}</td><td><b>${esc(String(f.diverged ?? '—'))}</b></td><td>${delta(gf.diverged, f.diverged)}</td></tr>
      </table>
      ${(q.issues || []).filter(i => i.level === 'error').length ? `<ul class="qa-list">${(q.issues || []).filter(i => i.level === 'error').slice(0, 6).map(i =>
        `<li class="qa-error"><b>${esc(i.rule)}</b> ${esc(i.detail)}<span class="qa-where">${esc(i.where || '')}</span></li>`).join('')}</ul>` : ''}
      <div class="build-out" style="margin-top:11px">
        <a class="btnlink" href="/api/runs/${runId}/engineered/index.html" target="_blank">Open it</a>
        <a class="btnlink ghost" href="/api/runs/${runId}/engineered.zip">Download .zip</a>
        <a class="btnlink ghost" href="/api/runs/${runId}/build-spec.html" target="_blank">The specification it was built from</a>
        <button class="btnlink ghost" data-export="${runId}">Copy to websites_devp</button>
        <div class="pagelinks">${(d.pageLinks || []).map(p => `<a href="${esc(p.href)}" target="_blank">${esc(p.name)}</a>`).join('')}</div>
      </div>
      ${d.exported ? `<p class="muted small" style="margin-top:9px">Handed over at
        <code>${esc(d.exported.relative)}</code> — ${esc(d.exported.files)} files,
        ${esc((d.exported.bytes / 1048576).toFixed(1))} MB, with the specification and the quality report in <code>_docs/</code>.</p>` : ''}
      ${d.notes ? `<details class="eng-notes"><summary>What the engineer changed, in its own words</summary><pre>${esc(d.notes.slice(0, 6000))}</pre></details>` : ''}
    </div></div>`;
}

function fidelityBlock(f, runId) {
  if (!f) return '';
  const spec = `<a class="chip" href="/api/runs/${runId}/build-spec.html" target="_blank">The build specification</a>`;
  if (f.faithful) {
    return `<div class="qa qa--clean"><span class="qa-dot"></span>
      <div><b>Built exactly to specification</b>
        <span class="muted">${f.matched} of ${f.checked} specified values read back out of the browser and every one matches.
        ${f.unchecked ? `${f.unchecked} are not comparable to a computed style; ` : ''}${f.absent ? `${f.absent} do not appear on these pages.` : ''}</span>
        <div class="row gap" style="margin-top:9px">${spec}</div></div></div>`;
  }
  return `<div class="qa qa--fail"><span class="qa-dot"></span>
    <div style="min-width:0"><b>${f.diverged} value${f.diverged === 1 ? '' : 's'} differ from the specification</b>
      <span class="muted">${f.matched} of ${f.checked} match (${f.percent}%)</span>
      <ul class="qa-list">${(f.divergences || []).slice(0, 6).map(d => `<li class="qa-error">
        <b>${esc(d.selector)} { ${esc(d.property)} }</b>
        specified <code>${esc(d.want)}</code>, rendered <code>${esc(d.got)}</code>
        <span class="muted">${esc((d.widths || []).join('/'))}px</span></li>`).join('')}</ul>
      <div class="row gap" style="margin-top:9px">${spec}</div></div></div>`;
}

/* What the build repaired after checking itself — the fixes the quality gate
   found, applied and confirmed by a second check. */
function repairBlock(qa) {
  const r = (qa || {}).repairs;
  if (!r) return '';
  const b = qa.before || {};
  if (!r.count) return '';
  const items = (r.items || []).slice(0, 8);
  return `<div class="qa qa--repaired"><span class="qa-dot"></span>
    <div style="min-width:0"><b>Repaired ${r.count} thing${r.count === 1 ? '' : 's'} the check found</b>
      <span class="muted">Before repair: ${b.errors || 0} error${b.errors === 1 ? '' : 's'}, ${b.warnings || 0} warning${b.warnings === 1 ? '' : 's'}, ${b.diverged || 0} value${b.diverged === 1 ? '' : 's'} off the specification.
        After: ${qa.errors} error${qa.errors === 1 ? '' : 's'}, ${qa.warnings} warning${qa.warnings === 1 ? '' : 's'}, ${(qa.fidelity || {}).diverged || 0} off.</span>
      <ul class="qa-list">${items.map(x => `<li class="qa-fixed"><b>${esc(x.rule)}</b> ${esc(x.change)}
        <span class="qa-where">${esc(String(x.selector).slice(0, 90))}</span>
        <span class="muted">${esc((x.pages || []).slice(0, 3).join(', '))} at ${esc((x.widths || []).join('/'))}px</span></li>`).join('')}</ul>
      ${r.count > items.length ? `<p class="muted small">…and ${r.count - items.length} more — every one is listed in the final specification.</p>` : ''}
    </div></div>`;
}

function finalSpecBlock(f) {
  if (!f) return '';
  return `<div class="finalspec"><div><b>Final specification</b>
      <span class="muted small">What the site was built from, every repair the build made, and the final check — the document to hand over.</span></div>
    <div class="row gap">
      ${f.pdf ? `<a class="btnlink" href="${esc(f.pdf)}" download>Download the final specification (PDF)</a>` : ''}
      <a class="btnlink ghost" href="${esc(f.html)}" target="_blank">Read it</a>
      <a class="btnlink ghost" href="${esc(f.html)}?download=1">Download as HTML</a>
    </div>
    ${f.error ? `<p class="muted small">The PDF could not be printed (${esc(f.error.slice(0, 140))}); the HTML version is complete.</p>` : ''}</div>`;
}

function qaBlock(qa) {
  if (!qa) return '';
  if (qa.error) return `<div class="callout warn small"><b>The quality check did not run</b>${esc(qa.error)}</div>`;
  if (qa.clean) {
    return `<div class="qa qa--clean">
      <span class="qa-dot"></span>
      <div><b>Checked clean</b>
        <span class="muted">${qa.pages} page${qa.pages === 1 ? '' : 's'} at ${qa.widths.join('px, ')}px — layout, contrast, target sizes, headings, labels, alt text and the reading measure.</span></div>
    </div>`;
  }
  const errs = (qa.issues || []).filter(i => i.level === 'error');
  const warns = (qa.issues || []).filter(i => i.level === 'warn');
  const row = i => `<li class="qa-${esc(i.level)}"><b>${esc(i.rule)}</b> ${esc(i.detail)}
    ${i.where ? `<span class="qa-where">${esc(i.where)}</span>` : ''}
    <span class="muted">${esc((i.pages || []).slice(0, 3).join(', '))} at ${esc((i.widths || []).join('/'))}px</span></li>`;
  return `<div class="qa ${errs.length ? 'qa--fail' : 'qa--warn'}">
    <span class="qa-dot"></span>
    <div style="min-width:0">
      <b>${errs.length ? `${errs.length} thing${errs.length === 1 ? '' : 's'} to fix` : `${warns.length} thing${warns.length === 1 ? '' : 's'} worth a look`}</b>
      <span class="muted">found at ${qa.widths.join('px, ')}px across ${qa.pages} page${qa.pages === 1 ? '' : 's'}</span>
      <ul class="qa-list">${[...errs, ...warns].slice(0, 8).map(row).join('')}</ul>
      ${(errs.length + warns.length) > 8 ? `<p class="muted small">…and ${errs.length + warns.length - 8} more.</p>` : ''}
    </div>
  </div>`;
}

function buildLinks(v, kind, b) {
  const d = b.data || {};
  const id = v.run.id;
  if (kind === 'site') {
    return `${repairBlock(d.qa)}${fidelityBlock((d.qa || {}).fidelity, v.run.id)}${qaBlock(d.qa)}${finalSpecBlock(d.finalSpec)}<div class="build-out">
      <a class="btnlink" href="/api/runs/${id}/site/index.html" target="_blank">Open the website</a>
      <a class="btnlink ghost" href="/api/runs/${id}/design.zip">Download .zip</a>
      <button class="btnlink claude" data-claude="${id}">Open in Claude</button>
      <div class="pagelinks">${(d.pages || []).map(p => `<a href="${esc(p.href)}" target="_blank">${esc(p.name)}${p.status === 'new' ? ' <i class="newtag">NEW</i>' : ''}</a>`).join('')}</div>
    </div>`;
  }
  return `<div class="build-out">
    <a class="btnlink ghost" href="/api/runs/${id}/figma.json" target="_blank">The payload</a>
    <a class="btnlink ghost" href="/api/runs/${id}/make-prompt.txt" target="_blank">Figma Make prompt</a>
    <div class="muted small">${esc(String((d.counts || {}).frames || 0))} frames · ${esc(String((d.counts || {}).textStyles || 0))} text styles · ${esc(String((d.counts || {}).colours || 0))} colour roles</div>
  </div>`;
}

/* ---------------------------------------------------------------- Push to Figma
   The plugin in Figma checks in with the app every two seconds while it is
   open. Pushing queues the design; the plugin builds it and reports back, and
   this panel shows that conversation as it happens. */
const FIGMA = { timer: null, run: null, only: null, data: null, open: null };

function startFigmaPanel() {
  const el = $('#figmaPush');
  clearTimeout(FIGMA.timer);
  if (!el) return;
  FIGMA.run = +el.dataset.run;
  refreshFigmaPanel();
}

async function refreshFigmaPanel() {
  clearTimeout(FIGMA.timer);
  const el = $('#figmaPush');
  if (!el || +el.dataset.run !== FIGMA.run) return;   // the panel has gone; stop polling
  try { FIGMA.data = await api(`/api/figma/link-status?run=${FIGMA.run}`); }
  catch (e) { FIGMA.data = FIGMA.data || null; }
  renderFigmaPanel(el);
  const busy = FIGMA.data && FIGMA.data.pushes.some(p => p.status === 'waiting' || p.status === 'building');
  FIGMA.timer = setTimeout(refreshFigmaPanel, busy ? 1500 : 4000);
}

function figmaAgo(t) {
  if (!t) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleString();
}

function renderFigmaPanel(el) {
  const d = FIGMA.data;
  if (!d) { el.innerHTML = '<p class="muted small">Checking the Figma link…</p>'; return; }
  const pl = d.plugin || {};
  const pages = (FIGMA.only || []).length;
  const latest = d.pushes[0];
  const active = d.pushes.find(p => p.status === 'waiting' || p.status === 'building');
  const neverSeen = !pl.lastSeen;
  const stateRow = pl.connected
    ? `<span class="pill ok">Plugin connected</span><span class="muted small">in <b>${esc((pl.file || {}).name || 'a Figma file')}</b>${pl.user ? ` · ${esc(pl.user)}` : ''}</span>`
    : `<span class="pill warn">Plugin not open</span><span class="muted small">${neverSeen ? 'Set it up once — steps below.' : `Last seen ${figmaAgo(pl.lastSeen)}. Open it in Figma: Plugins → Development → Aesthetic+.`}</span>`;

  const pushRow = p => {
    const tone = p.status === 'done' ? 'ok' : p.status === 'error' || p.status === 'stalled' ? 'bad' : p.status === 'cancelled' ? '' : 'warn';
    const label = { waiting: pl.connected ? 'starting…' : 'waiting for the plugin', building: 'building', done: 'built', error: 'failed', stalled: 'stalled', cancelled: 'cancelled' }[p.status] || p.status;
    const r = p.result || {};
    const tail = (p.log || []).slice(-6).map(l => `<div class="${l.bad ? 'bad' : ''}">${esc(l.text)}</div>`).join('');
    return `<div class="figma-pushrow">
      <div class="figma-pushhead"><span class="pill ${tone}">${esc(label)}</span>
        <span class="small">Push #${p.id}${p.pages ? ` · ${p.pages.length} page${p.pages.length === 1 ? '' : 's'}` : ' · all ticked pages'}${p.replace ? ' · replaces the last push' : ''}</span>
        <span class="muted small">${figmaAgo(p.finished || p.claimed || p.created)}</span>
        ${p.status === 'waiting' || p.status === 'building' ? `<button class="chip" data-fcancel="${p.id}">Cancel</button>` : ''}</div>
      ${p.status === 'building' || (p.status === 'waiting' && tail) ? `<div class="log figma-log">${tail || '<div>Starting…</div>'}</div>` : ''}
      ${p.status === 'done' ? `<p class="small">${esc(r.summary || '')}${r.file && r.file.name ? ` — in <b>${esc(r.file.name)}</b>` : ''}</p>
        ${r.url ? `<div class="pagelinks">${(r.pages || []).filter(x => x.url).map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>`).join('')}</div>
          <a class="btnlink" href="${esc(r.url)}" target="_blank" rel="noopener">Open in Figma</a>`
          : '<p class="muted small">Figma did not share this file’s link with the plugin — the pages are in the file you had open.</p>'}` : ''}
      ${p.error ? `<div class="callout bad small">${esc(p.error)}</div>` : ''}
    </div>`;
  };

  const setupOpen = FIGMA.open != null ? FIGMA.open : neverSeen;
  el.innerHTML = `
    <div class="figma-state">${stateRow}</div>
    <div class="figma-actions">
      <button class="primary" id="figmaPushBtn" ${active ? 'disabled' : ''}>${active ? 'Push in progress…' : `Push to Figma${pages ? ` · ${pages} page${pages === 1 ? '' : 's'}` : ''}`}</button>
      <label class="small"><input type="checkbox" id="figmaReplace" ${FIGMA.replace === false ? '' : 'checked'}> Replace the pages from the last push</label>
    </div>
    ${latest ? d.pushes.slice(0, active && active !== latest ? 2 : 1).map(pushRow).join('') : ''}
    <details class="figma-setup" ${setupOpen ? 'open' : ''}>
      <summary>${neverSeen ? 'Set up the Figma plugin (once)' : 'Plugin setup and connection code'}</summary>
      <ol class="small">
        <li><a href="/api/figma/plugin.zip">Download the plugin</a> and unzip it. This copy is already paired with this Aesthetic+.</li>
        <li>In the <b>Figma desktop app</b>: Menu → Plugins → Development → <b>Import plugin from manifest…</b> → choose <code>manifest.json</code> from the unzipped folder.</li>
        <li>Open the Figma file you want the design in, then run Plugins → Development → <b>Aesthetic+ — build this design</b>. Leave its window open.</li>
        <li>Press <b>Push to Figma</b> here. Every push from now on builds automatically.</li>
      </ol>
      <p class="small muted">Why a plugin: Figma lets no outside app write into a file — its REST API cannot create layers, and its MCP server only admits Figma's approved clients. A plugin is the route Figma provides.</p>
      <div class="figma-code small">Connection code <code id="figmaCode">${esc(d.code || '')}</code>
        <button class="chip" id="figmaCopy">Copy</button>
        <button class="chip" id="figmaRotate" title="Disconnects every plugin paired with the current code">Make a new code</button></div>
    </details>`;

  $('#figmaPushBtn').onclick = pushToFigma;
  $('#figmaReplace').onchange = e => { FIGMA.replace = e.target.checked; };
  const det = el.querySelector('details'); det.ontoggle = () => { FIGMA.open = det.open; };
  $$('[data-fcancel]').forEach(b => { b.onclick = async () => {
    b.disabled = true;
    try { await api(`/api/figma/push/${b.dataset.fcancel}`, { method: 'DELETE' }); } catch (e) { toast(e.message, true); }
    refreshFigmaPanel();
  }; });
  $('#figmaCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(d.code || ''); toast('Connection code copied'); } catch (e) { toast('Select the code and copy it', true); }
  };
  $('#figmaRotate').onclick = async () => {
    if (!confirm('Make a new connection code? Plugins paired with the current code will stop connecting until you download the plugin again or paste the new code into it.')) return;
    try { await api('/api/figma/link-key/rotate', { method: 'POST', body: '{}' }); toast('New code made — download the plugin again'); } catch (e) { toast(e.message, true); }
    refreshFigmaPanel();
  };
}

async function pushToFigma() {
  const btn = $('#figmaPushBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Pushing…'; }
  try {
    const scope = FIGMA.scope || 0;
    const only = FIGMA.only || [];
    const r = await api('/api/figma/push', { method: 'POST', body: JSON.stringify({
      run: FIGMA.run, pages: only.length && only.length < scope ? only : null, replace: FIGMA.replace !== false }) });
    toast(r.plugin && r.plugin.connected ? 'Pushed — Figma is building it now' : 'Queued — open the Aesthetic+ plugin in Figma and it builds automatically');
  } catch (e) { toast(e.message, true); }
  refreshFigmaPanel();
}

/* Open the built folder in Claude.
 *
 * The same files the zip contains, written out as a folder with a CLAUDE.md
 * briefing in it, and then the desktop app is asked to open it. The folder and
 * the command are always shown, because a button that depends on an app being
 * installed should still be useful when it is not. */
/* The live log, next to the button that started it, so a long build is visibly
   working rather than visibly stuck. */

async function openInClaude(id, btn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Preparing the folder…';
  try {
    const r = await api(`/api/runs/${id}/open-in-claude`, { method: 'POST', body: '{}' });
    const box = btn.closest('.build-card') || btn.parentElement;
    const out = document.createElement('div');
    out.className = `callout ${r.opened ? '' : 'warn'} small claude-out`;
    out.innerHTML = `<b>${r.opened ? 'Opened in Claude' : 'The folder is ready'}</b>
      ${r.files} files at <code>${esc(r.relative)}</code>${r.opened ? '' : `${r.why ? ` — ${esc(r.why)}` : ''}.
        Open it yourself with:`}
      ${r.opened ? '' : `<pre class="claude-cmd">${esc(r.command)}</pre>`}
      <p class="muted">It carries <code>CLAUDE.md</code> with the brief, and the specification, quality report
      and photography credits in <code>_docs/</code>. Paste this to start:</p>
      <pre class="claude-cmd">${esc(r.prompt)}</pre>
      <button class="chip" data-copyprompt>Copy the opening prompt</button>`;
    const old = (box || document).querySelector('.claude-out');
    if (old) old.remove();
    btn.insertAdjacentElement('afterend', out);
    const copy = out.querySelector('[data-copyprompt]');
    if (copy) copy.onclick = async () => {
      try { await navigator.clipboard.writeText(r.prompt); toast('Copied'); } catch { toast('Select and copy it', true); }
    };
    toast(r.opened ? 'Claude is opening the folder' : `Folder ready at ${r.relative}`);
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = label;
}

async function runBuild(kind, btn, pages = null) {
  const label = btn.textContent;
  const skip = $('#skipDirect') && $('#skipDirect').checked;
  const willDirect = !skip && !(((S.vis || {}).render || {}).state || {}).current;
  btn.disabled = true;
  btn.textContent = willDirect ? 'Art-directing, then building…'
      : kind === 'figma' ? 'Writing the Figma payload…' : 'Building…';
  /* Every build streams its log. A thirteen-minute job behind a spinner is
     indistinguishable from one that has hung — which is exactly how this
     looked before. */
  /* The build request is held open until the build finishes, and the job it
     creates does not exist until the server has received it — so the log is
     attached once the request is under way, and re-attached while the build
     is still pending if the stream says it has nothing (yet) to show. */
  const run = S.run;
  S.buildPending = run;
  const request = api(`/api/runs/${run}/build`, { method: 'POST', retries: 0,
    body: JSON.stringify({ kind, direct: skip ? false : undefined, pages: pages || undefined }) });
  // The request stays open until the build is done; the job exists a moment
  // after it is sent. Then the live panel and the card show it as building —
  // from the server's own record, so a redraw cannot wipe it.
  setTimeout(() => { if (S.buildPending === run) { stream(run); S.vis = null; loadVis(true).catch(() => {}); } }, 800);
  try {
    await request;
    toast(`${kind === 'site' ? 'Website' : 'Figma payload'} built`);
    S.vis = null; await loadVis(true);
  } catch (e) {
    const lost = (e instanceof TypeError) || /Failed to fetch|NetworkError|Load failed/i.test(e.message || '');
    if (lost) {
      // The connection dropped, not the build: it carries on in the app, and
      // the live log reports when it is done.
      toast('The connection dropped — the build carries on; the log below follows it');
      S.afterBuild = run;
    } else toast(e.message, true);
    btn.disabled = false; btn.textContent = label;
  }
  finally { if (S.buildPending === run) S.buildPending = null; }
}

async function openFacts(agent) {
  const d = await api(`/api/runs/${S.run}/agents/${agent}/facts`);
  const rows = (list, title) => list.length ? `<h3>${title}</h3><table class="data"><tr><th>id</th><th>where</th><th>measurement</th></tr>` +
    list.map(f => `<tr><td><code>${esc(f.id)}</code></td><td class="muted">${esc(f.page)}</td><td>${esc(f.text)}</td></tr>`).join('') + `</table>` : '';
  $('#sheetBody').innerHTML = `<h2>What was measured</h2><p class="muted">Every option is checked against these. An option that cites none of them is moved out of the report.</p>`
    + rows(d.facts, `${d.facts.length} measurements of this site`) + rows(d.refFacts, `${d.refFacts.length} reference records`);
  $('#sheet').classList.add('on');
}
$('#sheetClose').onclick = () => $('#sheet').classList.remove('on');
$('#sheet').onclick = e => { if (e.target.id === 'sheet') $('#sheet').classList.remove('on'); };
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#sheet').classList.remove('on'); });

// ------------------------------------------------------------------ SSE ---
function stream(id) {
  if (S.es) { S.es.close(); S.es = null; }
  const log = $('#log');
  log.innerHTML = '';
  const es = new EventSource(`/api/runs/${id}/events`);
  S.es = es;
  let dirty = false;
  // The Studio is redrawn only while it is on screen: rebuilding three dozen
  // live previews every four seconds behind the Visualiser slowed everything.
  const tick = setInterval(() => { if (dirty && S.view === 'studio') { dirty = false; refreshRun().catch(() => {}); } }, 4000);
  es.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'snapshot') {
      // The snapshot is the whole recent log: replace, never append, so a
      // re-attached stream does not print every line twice.
      for (const el of [log, $('#visLiveLog')]) if (el) el.innerHTML = '';
      for (const l of m.log) line(l);
      if (m.state) { S.jobState = m.state; renderLiveHead(); }
    }
    if (m.type === 'log') { line(m); dirty = true; }
    if (m.type === 'state') { dirty = true; S.jobState = m.state; renderLiveHead(); }
    if (m.type === 'end') {
      clearInterval(tick); es.close(); S.es = null;
      // A build whose request is still open has not finished — the stream
      // just reached the server before the job did, or found the previous one.
      if (S.buildPending === id) { setTimeout(() => { if (S.buildPending === id && !S.es) stream(id); }, 900); return; }
      S.afterBuild = null; S.jobState = null;
      // Whatever finished — art direction, a build, the architect — the
      // Visualiser shows its result now rather than at the next poll.
      if (S.view === 'visualiser' && S.run === id) { S.vis = null; loadVis(true).catch(() => {}); }
      if (S.view === 'studio') refreshRun();
      loadRecent();
    }
  };
  /* The event stream is the first thing to notice a dropped connection and the
     last thing anyone wants to have to reload the page to restore. It reopens
     itself, and the server replays the log from the start of the job, so the
     narration is complete rather than resuming mid-sentence. */
  es.onerror = () => {
    if (S.es !== es) return;                       // superseded by a newer stream
    es.close(); S.es = null; clearInterval(tick);
    goOffline(`the live log for study #${id}`);
    const again = () => {
      if (S.run !== id) return;                    // the user moved on
      fetch('/api/health').then(() => { goOnline(); stream(id); })
        .catch(() => setTimeout(again, 2500));
    };
    setTimeout(again, 1500);
  };
  function line(l) {
    const t = Math.floor((l.elapsed || 0) / 60) + ':' + String((l.elapsed || 0) % 60).padStart(2, '0');
    const html = `<div class="${esc(l.kind || '')}">[${t}] ${esc(l.text)}</div>`;
    for (const el of [log, $('#visLiveLog')]) {
      if (!el) continue;
      el.insertAdjacentHTML('beforeend', html);
      el.scrollTop = 1e6;
    }
  }
}
$('#logToggle').onclick = e => {
  const l = $('#log'); const hidden = l.classList.toggle('hidden');
  e.target.textContent = hidden ? 'Show' : 'Hide';
};

// --------------------------------------------------------------- models ---
async function loadModels() {
  const d = await api('/api/models');
  S.models = d;
  $('#catStatus').textContent = `${d.catalogue.count} open-weight models from ${d.catalogue.source}${d.catalogue.fetchedAt ? `, read ${new Date(d.catalogue.fetchedAt).toLocaleString()}` : ''}${d.catalogue.anthropic.available ? ` · ${d.catalogue.anthropic.count} Anthropic models` : ' · no Anthropic key'}`;
  $('#modelPanel').innerHTML = d.agents.map(a => `
    <div class="aspect"><div class="aspect-head" style="cursor:default">
      <h3>${esc(a.name)}</h3>
      <div class="meta">
        <select data-prov="${a.key}" style="width:auto;margin:0">
          <option value="openrouter" ${a.provider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
          <option value="anthropic" ${a.provider === 'anthropic' ? 'selected' : ''} ${a.anthropicAvailable ? '' : 'disabled'}>Anthropic${a.anthropicAvailable ? '' : ' (no key)'}</option>
        </select>
        <select data-model="${a.key}" style="width:auto;margin:0">
          ${(a.rosters[a.provider] || []).map(m => `<option value="${esc(m.id)}" ${m.id === a.selected ? 'selected' : ''}>${m.rank}. ${esc(m.name)} — $${m.runUsd}/run${m.vision ? ' · vision' : ''}</option>`).join('')}
        </select>
        <span class="badge">${esc(a.profile)}</span>
      </div>
    </div></div>`).join('');
  $$('[data-prov]').forEach(s => { s.onchange = () => setModel(s.dataset.prov, undefined, s.value); });
  $$('[data-model]').forEach(s => { s.onchange = () => setModel(s.dataset.model, s.value); });
}
async function setModel(agent, model, provider) {
  try { await api('/api/models', { method: 'POST', body: JSON.stringify({ agent, model, provider }) }); toast('Model set'); loadModels(); }
  catch (e) { toast(e.message, true); }
}
$('#refreshModels').onclick = async () => { await api('/api/models/refresh', { method: 'POST' }); toast('Catalogues refreshed'); loadModels(); };

// ----------------------------------------------------------- references ---
async function loadRefs() {
  const brandsList = await api('/api/brands');
  const cats = [...new Set(brandsList.map(b => b.category).filter(Boolean))];
  const cur = $('#refCat').value;
  $('#refCat').innerHTML = cats.map(c => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('') || '<option value="">(no categories yet)</option>';
  await showRefs();
}
async function showRefs() {
  const cat = $('#refCat').value;
  if (!cat) { $('#refTable').innerHTML = '<p class="muted">Run a study to build a corpus.</p>'; $('#refStats').textContent = ''; return; }
  const d = await api('/api/refs?category=' + encodeURIComponent(cat));
  S.refs = d;
  $('#refStats').textContent = `${d.count} sites catalogued for "${d.category}", ${d.measured} measured in Chrome.`;
  $('#refTable').innerHTML = `<table class="data"><tr><th>Site</th><th>Class</th><th>Why it is here</th><th>Score</th><th>Measured</th></tr>` +
    d.refs.map(r => `<tr><td><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.host)}</a><br><span class="muted small">${esc((r.title || '').slice(0, 60))}</span></td>
      <td>${esc(r.class)}</td><td class="muted small">${esc((r.why || '').slice(0, 120))}</td><td>${r.score}</td><td>${r.hasMeasurement ? 'yes' : '—'}</td></tr>`).join('') + `</table>`;
}
$('#refCat').onchange = showRefs;
$('#refReload').onclick = showRefs;
$('#refPurge').onclick = async () => {
  const cat = $('#refCat').value;
  if (!cat || !confirm(`Discard the cached corpus for "${cat}"? The next study in this category will discover it again from scratch.`)) return;
  await api('/api/refs?category=' + encodeURIComponent(cat), { method: 'DELETE' });
  toast('Corpus discarded'); showRefs();
};

// ---------------------------------------------------------------- figma ---
$('#figmaCheck').onclick = async () => {
  $('#figmaStatus').innerHTML = '<p class="muted">Checking…</p>';
  const s = await api('/api/figma/status');
  let h = `<p><strong>REST</strong> — ${s.token.set ? (s.token.ok ? `connected as ${esc(s.token.email || s.token.handle || 'your account')}` : `token rejected: ${esc(s.token.error || '')}`) : 'no token saved (Settings)'}</p>`;
  h += `<p><strong>MCP</strong> — ${s.mcp.ok ? `connected to ${esc(s.mcp.url)} (${esc((s.mcp.server || {}).name || 'server')}), ${s.mcp.tools.length} tools` : 'not connected'}</p>`;
  if (s.mcp.ok) h += `<table class="data"><tr><th>Tool</th><th>What it does</th></tr>` + s.mcp.tools.map(t => `<tr><td><code>${esc(t.name)}</code></td><td class="muted">${esc(t.description)}</td></tr>`).join('') + `</table>`;
  else h += `<ul class="muted small">${(s.mcp.tried || []).map(t => `<li><code>${esc(t.url)}</code> — ${esc(t.error)}</li>`).join('')}</ul><p class="muted small">${esc(s.mcp.hint || '')}</p>`;
  $('#figmaStatus').innerHTML = h;
};
$('#figmaRead').onclick = async () => {
  try {
    $('#figmaFile').innerHTML = '<p class="muted">Reading…</p>';
    const f = await api('/api/figma/file', { method: 'POST', body: JSON.stringify({ link: $('#figmaLink').value }) });
    $('#figmaFile').innerHTML = `<p><strong>${esc(f.name)}</strong> — ${f.pages.length} pages, ${f.styles.length} styles, ${f.variables.length} variables</p>`
      + (f.typography.length ? `<h4>Text styles</h4><p class="muted small">${f.typography.map(esc).join(' · ')}</p>` : '')
      + (f.colours.length ? `<h4>Colour variables</h4><table class="data"><tr><th>Name</th><th>Collection</th><th>Value</th></tr>` +
        f.colours.slice(0, 40).map(v => `<tr><td>${esc(v.name)}</td><td class="muted">${esc(v.collection)}</td><td>${v.values.map(x => `<code>${esc(x.value)}</code>`).join(' ')}</td></tr>`).join('') + `</table>` : '')
      + (f.variablesNote ? `<p class="muted small">${esc(f.variablesNote)}</p>` : '');
  } catch (e) { $('#figmaFile').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
};
async function loadFigmaRuns() {
  const list = await api('/api/runs');
  $('#figmaRun').innerHTML = '<option value="">— pick a finished study to summarise —</option>' +
    list.filter(r => r.status === 'done').map(r => `<option value="${r.id}">#${r.id} ${esc(r.brand)}</option>`).join('');
  $('#figmaRun').onchange = async () => {
    const id = $('#figmaRun').value;
    if (!id) return;
    const d = await api(`/api/runs/${id}`);
    const dir = (d.results.find(r => r.agent === 'artdirection') || {}).data || {};
    const rec = (dir.recommendation || {});
    const chosen = arr(dir.directions).find(x => x.ref === rec.direction) || arr(dir.directions)[0];
    $('#figmaMsg').value = chosen
      ? `Aesthetic+ study #${id} — recommended direction ${chosen.ref} "${chosen.name}"\n\n${chosen.one_line || ''}\n\nMood: ${arr(chosen.mood).join(', ')}\nPicks: ${Object.entries(chosen.picks || {}).map(([k, v]) => `${k} ${v}`).join(', ')}\n\nWhy: ${rec.why || chosen.why_it_coheres || ''}\n\nFull study: see the Aesthetic+ report for study #${id}.`
      : `Aesthetic+ study #${id} — see the full report for the recommended direction.`;
  };
}
$('#figmaPost').onclick = async () => {
  const link = $('#figmaLink').value, message = $('#figmaMsg').value;
  if (!link || !message) return toast('A Figma file link and a message are both needed', true);
  if (!confirm('Post this comment onto the Figma file? Everyone with access to that file will see it.')) return;
  try {
    const r = await api('/api/figma/comment', { method: 'POST', body: JSON.stringify({ link, message }) });
    $('#figmaPostOut').innerHTML = `<p>Posted. <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Open it in Figma</a></p>`;
    toast('Comment posted to Figma');
  } catch (e) { toast(e.message, true); }
};

// -------------------------------------------------------------- settings --
function renderSettings() {
  const s = S.state;
  const LABELS = { openrouter_key: ['OpenRouter API key', 'sk-or-…  — the open-weight models every agent can run on'],
    anthropic_key: ['Anthropic API key', 'sk-ant-…  — switch any agent to Claude in the Models panel'],
    figma_token: ['Figma personal access token', 'figd_…  — reads a file\'s styles and variables, and posts comments'],
    figma_mcp_url: ['Figma MCP server URL', 'optional — defaults to the Figma desktop app on 127.0.0.1:3845, then the remote server'] };
  $('#keyRows').innerHTML = Object.entries(LABELS).map(([k, [label, hint]]) => {
    const st = s.keys[k] || {};
    return `<label>${esc(label)}
      <input data-key="${k}" placeholder="${st.set ? '•••••••••••• (saved' + (st.source ? ' — ' + esc(st.source) : '') + ')' : esc(hint)}">
      <span class="muted small">${st.bad ? '⚠ ' + esc(st.bad) : esc(hint)}</span></label>`;
  }).join('');
  // The server only looks in the other apps when Import is pressed.
  $('#siblingNote').textContent = s.siblings == null ? 'Press Import to look for keys in your other fourdm apps'
    : Object.keys(s.siblings).length ? `Found in ${[...new Set(Object.values(s.siblings))].join(', ')}` : 'No sibling app keys found';
  $('#allowPrivate').checked = !!s.allowPrivate;
  $('#retention').value = s.retentionDays || 0;
  const h = s.harness || {};
  $('#systemInfo').innerHTML = `Python: <code>${esc(h.python || '—')}</code> (${esc(h.arch || '?')}${h.translated ? ', RUNNING UNDER ROSETTA' : ''})<br>`
    + `Selenium ${esc(h.selenium || '—')} · Scrapy ${esc(h.scrapy || 'not installed')}<br>`
    + `Free disk: ${s.diskFreeGb ?? '?'} GB · data in this app's <code>data/</code> folder<br>`
    + (h.warning ? `<span style="color:var(--warn)">${esc(h.warning)}</span>` : '');
}
function renderTunables() {
  const t = S.state.tunables;
  const LABEL = { brand_pages: 'Pages of the brand site', competitor_pages: 'Pages per competitor', ref_target: 'Reference sites to assemble',
    ref_measure: 'Reference sites to measure', ref_pages: 'Pages per reference', options_per_aspect: 'Options per aspect',
    agent_width: 'Agents in parallel', harness_workers: 'Chrome workers', agent_budget_minutes: 'Minutes per agent',
    scroll_steps: 'Scroll samples per page', gallery_pages: 'Gallery pages to walk' };
  $('#tunables').innerHTML = Object.entries(LABEL).map(([k, label]) =>
    `<label>${esc(label)}<input type="number" data-tunable="${k}" value="${t[k]}" min="1"></label>`).join('');
}
$('#importSiblings').onclick = async () => {
  const r = await api('/api/settings/import-siblings', { method: 'POST' });
  S.state = r.state; renderPills(); renderSettings();
  toast(r.imported.length ? `Imported ${r.imported.map(i => i.key.replace('_key', '').replace('_token', '')).join(', ')}` : 'Nothing to import');
};
$('#saveSettings').onclick = async () => {
  const body = { allow_private: $('#allowPrivate').checked, retention_days: +$('#retention').value || 0 };
  // Only the key inputs: data-key is also on aspect labels and cards, which
  // have no value and made this line throw before anything was sent.
  $$('#keyRows input[data-key]').forEach(i => { if (i.value.trim()) body[i.dataset.key] = i.value.trim(); });
  $$('[data-tunable]').forEach(i => { if (+i.value > 0) body[i.dataset.tunable] = +i.value; });
  $('#settingsNote').textContent = 'Checking the keys with their providers…';
  try {
    const r = await api('/api/settings', { method: 'POST', body: JSON.stringify(body) });
    S.state = r; renderPills(); renderSettings();
    $('#settingsNote').textContent = (r.saved.length ? `Saved ${r.saved.length} key(s). ` : 'Saved. ') + (r.warnings || []).join(' ');
    toast('Settings saved');
  } catch (e) { $('#settingsNote').textContent = ''; toast(e.message, true); }
};

boot().catch(e => toast('Could not start: ' + e.message, true));
