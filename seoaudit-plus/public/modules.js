/* SEOAudit++ module views (plan v4 modules 5, 9–14 and the provenance layer).
   Loaded before app.js; uses its helpers ($, esc, fmt, ico, api, toast, ago) at call time.
   Every view reads its own API; every number on screen comes from stored data. */
window.MODVIEWS = {};
const MV = window.MODVIEWS;
const pid = () => S.run.run.project_id;
const when = t => t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const range = w => w && w.rate != null ? `${w.rate}% <span style="font-size:12px;opacity:.85">(${w.low}–${w.high}%)</span>` : '—';
const sevPill = s => `<span class="pill ${s === 'critical' || s === 'high' ? 'bad' : s === 'medium' ? 'warn' : ''}">${esc(s || '')}</span>`;
const loading = el => { el.innerHTML = '<div class="skeleton" style="height:240px"></div>'; };
const failBox = (el, e) => { el.innerHTML = `<div class="card empty">${esc(e.message || e)}</div>`; };

/* ---------------- Monitor & tasks (modules 13, 14) ---------------- */
MV.monitor = async function (el) {
  loading(el);
  let A, M, T;
  try { [A, M, T] = await Promise.all([api(`/api/projects/${pid()}/alerts`), api(`/api/projects/${pid()}/monitor`), api(`/api/projects/${pid()}/tasks`)]); } catch (e) { return failBox(el, e); }
  const open = A.alerts.filter(a => a.status === 'open'), unconf = A.alerts.filter(a => a.status === 'unconfirmed' || a.status === 'dismissed');
  const tStat = T.tasks.reduce((o, t) => (o[t.status] = (o[t.status] || 0) + 1, o), {});
  el.innerHTML = `<div class="stack">
    <div class="grid g4">
      <div class="kpi k1"><span>Open verified alerts</span><b>${open.length}</b></div>
      <div class="kpi k2"><span>False-positive rate (28 days)</span><b>${A.stats.false_positive_rate == null ? '—' : A.stats.false_positive_rate + '%'}</b><small>target below 10%</small></div>
      <div class="kpi k3"><span>Pages watched</span><b>${M.urls.filter(u => u.active).length}</b><small>checked every 3 hours</small></div>
      <div class="kpi k4"><span>Tasks verified fixed</span><b>${tStat.verified || 0}<span style="font-size:14px;opacity:.85"> / ${T.tasks.length}</span></b></div>
    </div>
    <div class="card"><div class="card-h"><h3>Alerts</h3><span class="sub">each one re-checked before it is shown (second fetch, or a second results-page vendor)</span></div>
      ${A.alerts.length ? `<table class="t"><thead><tr><th>When</th><th>Alert</th><th>Severity</th><th>Verified by</th><th>Explanation</th><th></th></tr></thead><tbody>
      ${A.alerts.slice(0, 80).map(a => `<tr><td class="small">${when(a.created_at)}</td><td>${esc(a.title)}<div class="tiny muted">${esc(a.kind.replace('_', ' '))} · ${esc(a.status)}</div></td><td>${sevPill(a.severity)}</td>
        <td class="small">${a.verification ? esc(a.verification.method || '') : '<span class="muted">pending</span>'}</td>
        <td class="small">${a.explain ? `${esc(a.explain.what_happened || '')}${(a.explain.first_steps || []).length ? `<ul class="tiny">${a.explain.first_steps.slice(0, 3).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}` : `<span class="muted">written in the nightly AI batch</span> <a href="#" data-exp="${a.id}">now</a>`}</td>
        <td>${a.status === 'open' ? `<button class="btn ghost tiny" data-ack="${a.id}">Acknowledge</button><button class="btn ghost tiny" data-res="${a.id}">Resolved</button>` : ''}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty muted">No alerts yet. Page checks run every 3 hours; ranking and traffic checks once a day.</div>'}
      ${unconf.length ? `<div class="tiny muted" style="margin-top:8px">${unconf.length} candidate(s) did not survive verification and were not shown.</div>` : ''}</div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Priority pages</h3><span class="sub">status, noindex, canonical, robots.txt and title</span></div>
        <table class="t"><thead><tr><th>Page</th><th>Last state</th><th></th></tr></thead><tbody>
        ${M.urls.filter(u => u.active).map(u => `<tr><td class="small" style="word-break:break-all">${esc(u.url)}<div class="tiny muted">${esc(u.why || '')}</div></td>
          <td class="small">${u.last_state ? `${u.last_state.status}${u.last_state.noindex ? ' · <b>noindex</b>' : ''}${u.last_state.blocked ? ' · <b>blocked</b>' : ''}<div class="tiny muted">${when(u.last_check)}</div>` : '<span class="muted">not checked yet</span>'}</td>
          <td><button class="btn ghost tiny" data-rm="${u.id}">${ico('x')}</button></td></tr>`).join('')}</tbody></table>
        <div class="row" style="margin-top:10px"><input class="input" id="monUrl" placeholder="https://… add a page to watch"><button class="btn" id="monAdd">Add</button><button class="btn ghost" id="monCheck">${ico('refresh')}Check now</button></div></div>
      <div class="card"><div class="card-h"><h3>Tasks</h3><span class="sub">close only on verified evidence (re-crawl, or the next audit)</span></div>
        <div style="max-height:520px;overflow:auto"><table class="t"><thead><tr><th>Task</th><th>Owner</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
        ${T.tasks.map(t => `<tr><td class="small">${esc(t.title)}<div class="tiny muted">${esc(t.finding_id)}${t.check_result ? ` · ${esc(t.check_result.method || '')}${(t.check_result.still_failing || []).length ? ` · still failing on ${t.check_result.still_failing.length} URL(s)` : ''}` : ''}</div></td>
          <td class="small">${esc(t.owner || '')}</td><td class="small">${esc(t.due || '—')}</td>
          <td><select class="select tiny" data-ts="${t.id}">${['todo', 'doing', 'done', 'verified', 'reopened'].map(s => `<option ${t.status === s ? 'selected' : ''} value="${s}" ${s === 'verified' ? 'disabled' : ''}>${s}</option>`).join('')}</select></td>
          <td>${t.status !== 'verified' ? `<button class="btn ghost tiny" data-tv="${t.id}">Verify fix</button>` : ico('check')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Tasks appear when an audit with a work plan finishes.</td></tr>'}</tbody></table></div></div>
    </div></div>`;
  api(`/api/projects/${pid()}/changes`).then(c => { const box = document.createElement('div'); box.className = 'card'; box.style.marginTop = '18px';
    box.innerHTML = `<div class="card-h"><h3>Crawl-to-crawl changes</h3><span class="sub">${c.ok ? `run #${c.from_run} → #${c.to_run}` : ''}</span></div>${c.ok ? `<div class="small">${fmt(c.pages.before)} → ${fmt(c.pages.after)} pages · ${fmt(c.added_count)} new · ${fmt(c.removed_count)} gone · ${fmt(c.changed_count)} changed · ${c.new_findings.length} new issues · ${c.fixed_findings.length} fixed</div>
      <table class="t" style="margin-top:8px"><tbody>${c.changed.slice(0, 40).map(x => `<tr><td class="small" style="word-break:break-all">${esc(x.url)}</td><td class="small">${x.changes.map(y => `${esc(y.field)}: ${esc(String(y.from))} → <b>${esc(String(y.to))}</b>`).join('<br>')}</td></tr>`).join('')}</tbody></table>` : `<div class="muted small">${esc(c.error)}</div>`}`;
    el.querySelector('.stack').appendChild(box); }).catch(() => {});
  const re = () => MV.monitor(el);
  $$('[data-ack]', el).forEach(b => b.onclick = async () => { await api(`/api/alerts/${b.dataset.ack}`, { method: 'POST', body: { status: 'acknowledged' } }); re(); });
  $$('[data-res]', el).forEach(b => b.onclick = async () => { await api(`/api/alerts/${b.dataset.res}`, { method: 'POST', body: { status: 'resolved' } }); re(); });
  $$('[data-exp]', el).forEach(b => b.onclick = async e => { e.preventDefault(); b.textContent = 'writing…'; await engHold('alert explanation'); await api(`/api/alerts/${b.dataset.exp}/explain`, { method: 'POST' }); re(); });
  $$('[data-rm]', el).forEach(b => b.onclick = async () => { await api(`/api/projects/${pid()}/monitor`, { method: 'POST', body: { remove: b.dataset.rm } }); re(); });
  $('#monAdd').onclick = async () => { const v = $('#monUrl').value.trim(); if (!/^https?:\/\//.test(v)) return toast('Enter a full URL'); await api(`/api/projects/${pid()}/monitor`, { method: 'POST', body: { url: v } }); re(); };
  $('#monCheck').onclick = async () => { $('#monCheck').innerHTML = '<span class="spin"></span>Checking…'; try { const r = await api(`/api/projects/${pid()}/monitor`, { method: 'POST', body: { check: true } }); toast(`Checked ${r.checked} page(s) · ${r.fired || 0} verified alert(s)`); } catch (e) { toast(e.message); } re(); };
  $$('[data-ts]', el).forEach(s => s.onchange = async () => { await api(`/api/tasks/${s.dataset.ts}`, { method: 'POST', body: { status: s.value } }); if (s.value === 'done') { toast('Checking the fix…'); await api(`/api/tasks/${s.dataset.ts}/verify`, { method: 'POST' }); } re(); });
  $$('[data-tv]', el).forEach(b => b.onclick = async () => { b.innerHTML = '<span class="spin"></span>'; try { const r = await api(`/api/tasks/${b.dataset.tv}/verify`, { method: 'POST' }); toast(r.pending ? 'Site-level issue — the next audit confirms it.' : r.verified ? 'Verified fixed on the live pages.' : `Still failing on ${r.still_failing.length} URL(s) — reopened.`, 5000); } catch (e) { toast(e.message); } re(); });
};

/* ---------------- AI search visibility (module 9) ---------------- */
MV.aivis = async function (el) {
  loading(el);
  let R; try { R = await api(`/api/projects/${pid()}/aivis`); } catch (e) { return failBox(el, e); }
  const eng = Object.values(R.by_engine || {});
  el.innerHTML = `<div class="stack">
    <div class="note info">${esc(R.method)}</div>
    <div class="grid g4">
      <div class="kpi k1"><span>Brand mentioned in AI answers</span><b>${range(R.overall)}</b><small>${fmt(R.answers)} answers · ${esc(R.latest || 'no sample yet')}</small></div>
      <div class="kpi k2"><span>Brand site cited as a source</span><b>${range(R.citation)}</b></div>
      <div class="kpi k3"><span>Share of voice in AI answers</span><b>${(R.share_of_voice.find(s => s.me) || {}).share ?? '—'}${(R.share_of_voice.find(s => s.me) || {}).share != null ? '%' : ''}</b></div>
      <div class="kpi k4"><span>Cost of this sample</span><b>$${R.cost_usd}</b></div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>By AI platform</h3></div>
        ${eng.length ? `<table class="t"><thead><tr><th>Platform</th><th>Mention rate</th><th>Citation rate</th><th>Avg. order</th></tr></thead><tbody>${eng.map(e => `<tr><td>${esc(e.label)}<div class="tiny muted">${e.answers} answers</div></td><td>${range(e.mention)}</td><td>${range(e.citation)}</td><td>${e.avg_position ?? '—'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty muted">No sample yet.</div>'}</div>
      <div class="card"><div class="card-h"><h3>Share of voice</h3><span class="sub">share of all brand mentions</span></div>
        ${R.share_of_voice.length ? `<table class="t"><tbody>${R.share_of_voice.map(s => `<tr><td>${s.me ? '<b>' : ''}${esc(s.name)}${s.me ? '</b>' : ''}</td><td>${s.share}%</td><td class="small muted">in ${range(s.answer_rate)} of answers</td></tr>`).join('')}</tbody></table>` : '<div class="empty muted">—</div>'}</div>
    </div>
    <div class="card"><div class="card-h"><h3>Prompts</h3><span class="sub">built from this brand's audit keywords; edit freely</span></div>
      <table class="t"><thead><tr><th>Prompt</th><th>Mention rate</th><th></th></tr></thead><tbody>${(R.prompt_list || []).map(p => { const x = (R.prompts || []).find(y => y.id === p.id) || {}; return `<tr><td>${esc(p.prompt)}</td><td>${range(x.mention)}</td><td><button class="btn ghost tiny" data-prm="${p.id}">${ico('x')}</button></td></tr>`; }).join('') || '<tr><td colspan="3" class="muted">No prompts yet — create them from the audit.</td></tr>'}</tbody></table>
      <div class="row" style="margin-top:10px"><input class="input" id="aiP" placeholder="Add a prompt, e.g. Which electric scooter is best for city commutes?"><button class="btn" id="aiAdd">Add</button><button class="btn ghost" id="aiSeed">From audit keywords</button></div>
      <div class="row" style="margin-top:12px"><label class="small">Samples per prompt <input class="input" id="aiN" value="3" style="width:60px"></label><label class="small">Budget (USD) <input class="input" id="aiB" value="3" style="width:70px"></label>
        ${Object.entries({ chat_gpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity', claude: 'Claude' }).map(([k, l]) => `<label class="small"><input type="checkbox" data-ae="${k}" checked> ${l}</label>`).join('')}
        <button class="btn primary" id="aiRun">${ico('sparkle')}Run AI search sample</button><button class="btn ghost" id="aiAgg">LLM mention totals</button></div></div>
    ${R.cited_pages.length ? `<div class="card"><div class="card-h"><h3>Pages AI answers cite</h3></div><table class="t"><tbody>${R.cited_pages.map(c => `<tr><td class="small" style="word-break:break-all">${c.own ? '<b>' : ''}${esc(c.url)}${c.own ? '</b>' : ''}</td><td>${c.n}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${R.trend.length > 1 ? `<div class="card"><div class="card-h"><h3>Trend</h3></div><table class="t"><tbody>${R.trend.map(t => `<tr><td>${esc(t.batch)}</td><td>${range(t.mention)}</td><td class="muted small">${t.answers} answers</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${(R.aggregate || []).length ? `<div class="card"><div class="card-h"><h3>LLM mention totals (DataForSEO)</h3></div><table class="t"><tbody>${R.aggregate.map(a => `<tr><td>${esc(a.domain)}</td><td>${esc(a.platform)}</td><td>${fmt(a.data.total)}</td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;
  const re = () => MV.aivis(el);
  $$('[data-prm]', el).forEach(b => b.onclick = async () => { await api(`/api/projects/${pid()}/aivis`, { method: 'POST', body: { remove: b.dataset.prm } }); re(); });
  $('#aiAdd').onclick = async () => { const v = $('#aiP').value.trim(); if (v) { await api(`/api/projects/${pid()}/aivis`, { method: 'POST', body: { prompt: v } }); re(); } };
  $('#aiSeed').onclick = async () => { await api(`/api/projects/${pid()}/aivis`, { method: 'POST', body: { seed: true } }); re(); };
  $('#aiAgg').onclick = async () => { $('#aiAgg').innerHTML = '<span class="spin"></span>'; try { await api(`/api/projects/${pid()}/aivis`, { method: 'POST', body: { aggregate: true } }); } catch (e) { toast(e.message); } re(); };
  $('#aiRun').onclick = async () => {
    const engines = $$('[data-ae]', el).filter(c => c.checked).map(c => c.dataset.ae);
    $('#aiRun').innerHTML = '<span class="spin"></span>Asking the AI platforms…';
    try { const r = await api(`/api/projects/${pid()}/aivis`, { method: 'POST', body: { samples: Number($('#aiN').value) || 3, budget_usd: Number($('#aiB').value) || 3, engines } }); toast(`${r.answers} answers · ${r.errors} errors · $${r.cost_usd}`, 6000); } catch (e) { toast(e.message, 6000); }
    re();
  };
};

/* ---------------- Content studio (module 10) ---------------- */
MV.content = async function (el) {
  loading(el);
  let L; try { L = await api(`/api/projects/${pid()}/content`); } catch (e) { return failBox(el, e); }
  const cur = S.contentId ? await api(`/api/content/${S.contentId}`).then(r => r.item).catch(() => null) : null;
  const gateBox = it => it && it.gate ? `<div class="note ${it.gate.ok ? 'info' : 'warn'}"><b>Verification gate: ${it.gate.ok ? 'passed' : 'blocked'}</b>
      ${(it.gate.numbers.unverified_numbers || []).length ? `<div class="small">Numbers not in the data: ${it.gate.numbers.unverified_numbers.map(esc).join(', ')}</div>` : ''}
      ${(it.gate.style.issues || []).length ? `<div class="small">House style: ${it.gate.style.issues.map(esc).join(' · ')}</div>` : ''}</div>` : '';
  el.innerHTML = `<div class="grid g2"><div class="stack">
    <div class="card"><div class="card-h"><h3>New brief</h3><span class="sub">from the live results page, People Also Ask and this audit's gap data</span></div>
      <div class="row"><input class="input" id="cKw" placeholder="Target keyword, e.g. best electric scooter for college students"><button class="btn primary" id="cNew">${ico('plus')}Build brief</button></div></div>
    <div class="card"><div class="card-h"><h3>Content items</h3></div>
      <table class="t"><thead><tr><th>Keyword</th><th>Stage</th><th>Grade</th><th>Review</th></tr></thead><tbody>
      ${L.items.map(i => `<tr data-ci="${i.id}" style="cursor:pointer" class="${cur && cur.id === i.id ? 'on' : ''}"><td>${esc(i.keyword)}</td><td>${esc(i.stage)}</td><td>${i.grade ? i.grade.score + '/100' : '—'}</td><td>${esc(i.review)}${i.gate ? (i.gate.ok ? ' ' + ico('check') : ' ⚠︎') : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No content yet.</td></tr>'}</tbody></table></div></div>
    <div>${cur ? `<div class="card"><div class="card-h"><h3>${esc(cur.title || cur.keyword)}</h3><span class="sub">${esc(cur.stage)} · review: ${esc(cur.review)}</span></div>
      <div class="small muted">Volume ${fmt(cur.brief.volume)} · difficulty ${fmt(cur.brief.difficulty)} · current position ${cur.brief.current_position ?? '—'} · target ${fmt(cur.brief.target_words)} words · ${cur.brief.paa.length} PAA questions · top result: ${esc((cur.brief.top_results[0] || {}).domain || '—')}</div>
      <div class="row" style="margin:12px 0">
        <button class="btn" data-step="outline">1 · Outline</button><button class="btn" data-step="draft">2 · Draft</button><button class="btn" data-step="final">3 · Final edit</button>
        <button class="btn soft" data-rev="approve">Approve</button><button class="btn ghost" data-rev="changes">Request changes</button><button class="btn primary" id="cExp">${ico('download')}Export</button></div>
      ${gateBox(cur)}
      ${cur.grade ? `<div class="small" style="margin:8px 0"><b>On-page grade ${cur.grade.score}/100</b> · ${fmt(cur.grade.words)} words<ul class="tiny">${cur.grade.checks.map(c => `<li>${c.ok ? '✓' : '✗'} ${esc(c.check)}</li>`).join('')}</ul></div>` : ''}
      ${cur.outline && !cur.draft ? `<pre class="log" style="white-space:pre-wrap">${esc(JSON.stringify(cur.outline, null, 2))}</pre>` : ''}
      ${cur.final || cur.draft ? `<textarea class="input" id="cMd" rows="22" style="font-family:ui-monospace,monospace;font-size:12.5px">${esc(cur.final || cur.draft)}</textarea><div class="row" style="margin-top:8px"><button class="btn" id="cSave">Save edits & re-check</button></div>` : ''}
    </div>` : '<div class="card empty muted">Pick or create a content item.</div>'}</div></div>`;
  const re = () => MV.content(el);
  $$('[data-ci]', el).forEach(r => r.onclick = () => { S.contentId = Number(r.dataset.ci); re(); });
  $('#cNew').onclick = async () => { const k = $('#cKw').value.trim(); if (!k) return; $('#cNew').innerHTML = '<span class="spin"></span>Reading the results page…'; try { const r = await api(`/api/projects/${pid()}/content`, { method: 'POST', body: { keyword: k } }); S.contentId = r.item.id; } catch (e) { toast(e.message); } re(); };
  $$('[data-step]', el).forEach(b => b.onclick = async () => { b.innerHTML = '<span class="spin"></span>Writing…'; await engHold('content studio'); try { await api(`/api/content/${cur.id}/${b.dataset.step}`, { method: 'POST' }); } catch (e) { toast(e.message, 6000); } re(); });
  $$('[data-rev]', el).forEach(b => b.onclick = async () => { try { await api(`/api/content/${cur.id}/review`, { method: 'POST', body: { decision: b.dataset.rev } }); } catch (e) { toast(e.message, 6000); } re(); });
  if ($('#cSave')) $('#cSave').onclick = async () => { await api(`/api/content/${cur.id}`, { method: 'POST', body: { markdown: $('#cMd').value } }); toast('Saved and re-checked'); re(); };
  if ($('#cExp')) $('#cExp').onclick = async () => { try { const r = await api(`/api/content/${cur.id}/export`, { method: 'POST' }); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.markdown], { type: 'text/markdown' })); a.download = `${(r.title || 'page').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`; a.click(); } catch (e) { toast(e.message, 6000); } };
  if (cur) engHold('content studio', false);
};

/* ---------------- Logs & internal links (modules 5, 11) ---------------- */
MV.crawl = async function (el) {
  loading(el);
  let G; try { G = await api(`/api/projects/${pid()}/logs`); } catch (e) { return failBox(el, e); }
  el.innerHTML = `<div class="stack">
    <div class="card"><div class="card-h"><h3>Server logs</h3><span class="sub">Googlebot and Bingbot verified by reverse DNS + forward lookup; spoofed bots labelled unverified</span></div>
      <div class="row"><input type="file" id="lgF" accept=".log,.txt,.gz,.json,.jsonl"><button class="btn primary" id="lgUp">${ico('download')}Upload access log</button><span class="tiny muted">nginx / Apache combined, Cloudflare or JSON lines · up to 200 MB · .gz accepted</span></div>
      ${G.uploads.length ? `<div class="tiny muted" style="margin-top:8px">Last upload: ${esc(G.uploads[0].name)} · ${fmt(G.uploads[0].bot_lines)} bot lines · ${esc(G.uploads[0].from_day)} → ${esc(G.uploads[0].to_day)}</div>` : ''}</div>
    ${G.totals.googlebot_verified || G.totals.unverified ? `<div class="grid g4">
      <div class="kpi k1"><span>Verified Googlebot hits (${G.window_days} d)</span><b>${fmt(G.totals.googlebot_verified)}</b></div>
      <div class="kpi k2"><span>Verified Bingbot hits</span><b>${fmt(G.totals.bingbot_verified)}</b></div>
      <div class="kpi k3"><span>Unverified (spoofed) bot hits</span><b>${fmt(G.totals.unverified)}</b></div>
      <div class="kpi k4"><span>Crawl budget waste</span><b>${G.crawl_budget_waste.share}%</b><small>non-200 ${fmt(G.crawl_budget_waste.by_reason.non_200)} · parameters ${fmt(G.crawl_budget_waste.by_reason.parameter_urls)} · non-indexable ${fmt(G.crawl_budget_waste.by_reason.non_indexable)}</small></div></div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h3>Pages Google ignores</h3><span class="sub">${fmt(G.pages_google_ignores.count)} of ${fmt(G.pages_google_ignores.of)} indexable pages had no verified Googlebot visit</span></div><div class="small" style="max-height:300px;overflow:auto">${G.pages_google_ignores.sample.map(u => `<div style="word-break:break-all">${esc(u)}</div>`).join('')}</div></div>
      <div class="card"><div class="card-h"><h3>Wasted crawl</h3></div><table class="t"><tbody>${G.crawl_budget_waste.top.map(w => `<tr><td class="small" style="word-break:break-all">${esc(w.url)}</td><td>${w.status}</td><td>${fmt(w.hits)}</td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="card"><div class="card-h"><h3>Orphan pages</h3><span class="sub">bots reach them but no internal link points to them</span></div><div class="small">${G.orphan_pages.sample.map(u => `<div style="word-break:break-all">${esc(u)}</div>`).join('') || '<span class="muted">none found</span>'}</div></div>` : `<div class="card empty muted">${esc(G.note)} Upload a log to see how search bots really crawl the site.</div>`}
    <div class="card"><div class="card-h"><h3>Internal link suggestions</h3><span class="sub">page embeddings × internal authority; only pairs that do not link yet</span></div><div id="lkBody"><button class="btn" id="lkGo">${ico('sparkle')}Find link opportunities</button></div></div>
  </div>`;
  $('#lgUp').onclick = async () => {
    const f = $('#lgF').files[0]; if (!f) return toast('Choose a log file');
    $('#lgUp').innerHTML = '<span class="spin"></span>Parsing and verifying bots…';
    try { const r = await fetch(`/api/projects/${pid()}/logs?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f }).then(x => x.json()); if (r.error) throw new Error(r.error); toast(`${fmt(r.bot_lines)} bot lines · ${fmt(r.verified_hits)} verified · ${fmt(r.unverified_hits)} unverified`, 6000); } catch (e) { toast(e.message, 6000); }
    MV.crawl(el);
  };
  $('#lkGo').onclick = async () => {
    $('#lkBody').innerHTML = '<div class="muted"><span class="spin"></span>Embedding pages on the AI engine…</div>';
    await engHold('internal links');
    try {
      const r = await api(`/api/projects/${pid()}/links`);
      $('#lkBody').innerHTML = `<div class="tiny muted">${esc(r.method)} · ${fmt(r.pages)} pages</div><table class="t"><thead><tr><th>Page that needs links</th><th>Link to it from</th></tr></thead><tbody>
        ${r.suggestions.map(s => `<tr><td class="small" style="word-break:break-all"><b>${esc(s.title || '')}</b><div>${esc(s.target)}</div><div class="tiny muted">${s.inlinks} internal links now · anchor: "${esc(s.anchor_hint || '')}"</div></td>
          <td class="small">${s.sources.map(x => `<div style="word-break:break-all">${esc(x.url)} <span class="tiny muted">sim ${x.similarity} · ${x.source_inlinks} inlinks</span></div>`).join('')}</td></tr>`).join('')}</tbody></table>
        ${r.broken_and_orphans.length ? `<div class="card-h" style="margin-top:12px"><h3>Broken / orphan link findings</h3></div>${r.broken_and_orphans.map(f => `<div class="small">${esc(f.title)} · ${fmt(f.affected)} URLs</div>`).join('')}` : ''}`;
    } catch (e) { $('#lkBody').innerHTML = `<div class="note warn">${esc(e.message)}</div>`; }
  };
};

/* ---------------- Local & field data (modules 2, 4, 12) ---------------- */
MV.local = async function (el) {
  loading(el);
  let Lc, Bg, Cx;
  try { [Lc, Bg, Cx] = await Promise.all([api(`/api/projects/${pid()}/local`), api(`/api/projects/${pid()}/bing`), api(`/api/projects/${pid()}/crux`)]); } catch (e) { return failBox(el, e); }
  const m = (r, k) => r && r.ok && r.metrics[k] ? `${k === 'cumulative_layout_shift' ? r.metrics[k].p75 : fmt(r.metrics[k].p75) + ' ms'} ${r.metrics[k].good ? '<span class="pill good">good</span>' : '<span class="pill bad">needs work</span>'}` : '—';
  el.innerHTML = `<div class="stack">
    <div class="card"><div class="card-h"><h3>Real-user Core Web Vitals (CrUX)</h3><span class="sub">p75, last 28 days · read directly from CrUX</span></div>
      ${Cx.origin && (Cx.origin.phone.ok || Cx.origin.desktop.ok) ? `<table class="t"><thead><tr><th></th><th>LCP</th><th>INP</th><th>CLS</th><th>TTFB</th></tr></thead><tbody>
        ${[['Origin · phone', Cx.origin.phone], ['Origin · desktop', Cx.origin.desktop], ...Cx.urls.map(u => [u.target, u])].map(([l, r]) => `<tr><td class="small" style="word-break:break-all">${esc(l)}${r.ok ? '' : `<div class="tiny muted">${esc(r.error)}</div>`}</td><td>${m(r, 'largest_contentful_paint')}</td><td>${m(r, 'interaction_to_next_paint')}</td><td>${m(r, 'cumulative_layout_shift')}</td><td>${m(r, 'experimental_time_to_first_byte')}</td></tr>`).join('')}</tbody></table>`
        : `<div class="note warn">${esc((Cx.origin && Cx.origin.phone.error) || Cx.error || 'No CrUX data')}</div>`}</div>
    <div class="card"><div class="card-h"><h3>Bing performance</h3><span class="sub">first-party, from Bing Webmaster Tools</span></div>
      ${Bg.ok ? `<div class="small">${fmt(Bg.totals.clicks)} clicks · ${fmt(Bg.totals.impressions)} impressions over ${Bg.totals.days} days</div><table class="t" style="margin-top:8px"><thead><tr><th>Query</th><th>Clicks</th><th>Impressions</th><th>Avg. position</th></tr></thead><tbody>${Bg.queries.slice(0, 40).map(q => `<tr><td>${esc(q.query)}</td><td>${fmt(q.clicks)}</td><td>${fmt(q.impressions)}</td><td>${q.position ?? '—'}</td></tr>`).join('')}</tbody></table>` : `<div class="note warn">${esc(Bg.error)}</div>`}</div>
    <div class="card"><div class="card-h"><h3>Local pack visibility by city</h3><span class="sub">${esc(Lc.local_pack.source || '')}</span></div>
      ${Lc.local_pack.ok && Lc.local_pack.cities.length ? `<table class="t"><thead><tr><th>City</th><th>Keywords checked</th><th>In the local pack</th></tr></thead><tbody>${Lc.local_pack.cities.map(c => `<tr><td>${esc(c.city)}</td><td>${fmt(c.keywords)}</td><td>${fmt(c.in_pack)} (${c.share}%)</td></tr>`).join('')}</tbody></table>` : `<div class="empty muted">${esc(Lc.local_pack.error || 'No local-pack observations in this audit.')}</div>`}</div>
    <div class="card"><div class="card-h"><h3>Google Business Profile</h3></div><div class="note ${Lc.gbp.ok ? 'info' : 'warn'}">${esc(Lc.gbp.error || 'Connected')}</div></div>
  </div>`;
};

/* ---------------- Data & provenance (accuracy principles) ---------------- */
MV.data = async function (el) {
  loading(el);
  let Pv; try { Pv = await api(`/api/runs/${S.runId}/provenance`); } catch (e) { return failBox(el, e); }
  const tot = Pv.rows.reduce((a, r) => (a.n += r.n, a.cost += r.cost || 0, a.bytes += r.bytes || 0, a), { n: 0, cost: 0, bytes: 0 });
  el.innerHTML = `<div class="stack">
    <div class="row" style="justify-content:flex-end"><a class="btn" href="/api/projects/${pid()}/export-data">${ico('download')}Export this brand's data (JSON)</a></div>
    <div class="note info">Every number in this audit comes from a recorded data pull. Each pull keeps its source, endpoint, parameters, cost and the raw response, unchanged — so any figure can be re-derived without paying for the data again. Pulls that fail quality checks are quarantined, never used.</div>
    <div class="grid g4">
      <div class="kpi k1"><span>Data pulls recorded</span><b>${fmt(tot.n)}</b></div>
      <div class="kpi k2"><span>Quarantined</span><b>${fmt(Pv.rows.filter(r => r.status === 'quarantined').reduce((a, r) => a + r.n, 0))}</b></div>
      <div class="kpi k3"><span>Data cost of this audit</span><b>$${tot.cost.toFixed(2)}</b></div>
      <div class="kpi k4"><span>Raw payloads kept</span><b>${(tot.bytes / 1e6).toFixed(1)} MB</b></div></div>
    <div class="card"><div class="card-h"><h3>By source</h3></div><table class="t"><thead><tr><th>Source</th><th>Status</th><th>Pulls</th><th>Cost</th><th>Raw size</th></tr></thead><tbody>
      ${Pv.rows.map(r => `<tr><td>${esc(r.source)}</td><td>${r.status === 'ok' ? 'ok' : '<span class="pill bad">quarantined</span>'}</td><td>${fmt(r.n)}</td><td>$${(r.cost || 0).toFixed(3)}</td><td>${((r.bytes || 0) / 1e6).toFixed(2)} MB</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No pulls recorded for this run.</td></tr>'}</tbody></table></div>
    ${Pv.quarantined.length ? `<div class="card"><div class="card-h"><h3>Quarantined pulls</h3></div><table class="t"><tbody>${Pv.quarantined.map(q => `<tr><td class="small">${when(q.at)}</td><td>${esc(q.source)}</td><td class="small">${esc(q.endpoint)}</td><td class="small">${esc(q.quality)}</td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;
};

/* ---------------- Scheduled white-label reports (module 15) ---------------- */
MV.schedules = async function (el) {
  let R; try { R = await api(`/api/projects/${pid()}/schedules`); } catch (e) { return; }
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  el.innerHTML = `<div class="card"><div class="card-h"><h3>Scheduled reports</h3><span class="sub">built from the latest audit, under your organisation's branding, saved to the report library</span></div>
    ${R.schedules.length ? `<table class="t"><thead><tr><th>When</th><th>What</th><th>Formats</th><th>Last</th><th>Next</th><th></th></tr></thead><tbody>${R.schedules.map(s => `<tr>
      <td class="small">${s.cadence === 'weekly' ? `Every ${days[s.weekday]}` : `Monthly, day ${s.monthday}`} · ${String(s.hour).padStart(2, '0')}:00 IST</td>
      <td class="small">${esc(s.request || ('Preset: ' + (s.preset || 'full')))}</td><td class="small">${s.formats.map(f => f.toUpperCase()).join(' · ')}</td>
      <td class="small">${s.last_at ? `${when(s.last_at)}${s.last_result && !s.last_result.ok ? ` · <span class="pill bad">${esc(s.last_result.error)}</span>` : ''}` : '—'}</td><td class="small">${when(s.next_at)}</td>
      <td><button class="btn ghost tiny" data-srun="${s.id}">Run now</button><button class="btn ghost tiny" data-srm="${s.id}">${ico('x')}</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted small">No schedules yet.</div>'}
    <div class="row" style="margin-top:12px;flex-wrap:wrap">
      <select class="select" id="scC"><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
      <select class="select" id="scW">${days.map((d, i) => `<option value="${i}" ${i === 1 ? 'selected' : ''}>${d}</option>`).join('')}</select>
      <input class="input" id="scD" value="1" style="width:60px" title="day of month">
      <input class="input" id="scH" value="8" style="width:60px" title="hour (IST)">
      <select class="select" id="scP"><option value="full">Full report</option><option value="health">SEO health synopsis</option><option value="actions">Action items</option><option value="keywords">Keyword listing</option></select>
      <input class="input" id="scR" placeholder="…or describe the report (optional)" style="min-width:260px">
      ${['pdf', 'docx', 'pptx', 'xlsx'].map(f => `<label class="small"><input type="checkbox" data-scf="${f}" ${f === 'pdf' ? 'checked' : ''}> ${f.toUpperCase()}</label>`).join('')}
      <button class="btn primary" id="scAdd">${ico('cal')}Schedule</button></div></div>`;
  const re = () => MV.schedules(el);
  $$('[data-srm]', el).forEach(b => b.onclick = async () => { await api(`/api/projects/${pid()}/schedules`, { method: 'POST', body: { remove: b.dataset.srm } }); re(); });
  $$('[data-srun]', el).forEach(b => b.onclick = async () => { b.innerHTML = '<span class="spin"></span>'; await engHold('scheduled report'); try { const r = await api(`/api/projects/${pid()}/schedules`, { method: 'POST', body: { run: b.dataset.srun } }); toast(`Built: ${(r.files || []).map(f => f.file).join(', ')}`, 6000); } catch (e) { toast(e.message, 6000); } re(); });
  $('#scAdd').onclick = async () => {
    const body = { cadence: $('#scC').value, weekday: Number($('#scW').value), monthday: Number($('#scD').value), hour: Number($('#scH').value), preset: $('#scP').value, request: $('#scR').value.trim(), formats: $$('[data-scf]', el).filter(c => c.checked).map(c => c.dataset.scf) };
    await api(`/api/projects/${pid()}/schedules`, { method: 'POST', body }); toast('Scheduled'); re();
  };
};

/* ---------------- Settings: workspace, team, API, usage, evaluations ---------------- */
MV.settingsExtra = async function (el) {
  let me, usage, ev;
  try { [me, usage, ev] = await Promise.all([api('/api/me'), api('/api/usage'), api('/api/evals')]); } catch (e) { return; }
  const org = me.orgs[0]; if (!org) return;
  let mem = { members: [] }, tok = { tokens: [] }, aud = { log: [] };
  try { [mem, tok, aud] = await Promise.all([api(`/api/orgs/${org.id}/members`), api(`/api/orgs/${org.id}/tokens`), api(`/api/orgs/${org.id}/audit`)]); } catch { /* not admin */ }
  const b = org.branding || {};
  const tot = usage.rows.reduce((a, r) => a + (r.cost || 0), 0);
  el.innerHTML = `<div class="grid g2">
    <div class="card"><div class="card-h"><h3>Workspace & branding</h3><span class="sub">${esc(org.name)} · your role: ${esc(org.role)}</span></div>
      ${[['product', 'Product name on reports & portal', b.product || 'SEOAudit++'], ['logo_url', 'Logo URL (https)', b.logo_url || ''], ['accent', 'Accent colour (#rrggbb)', b.accent || ''], ['footer', 'Report footer', b.footer || '']].map(([k, l, v]) => `<div class="krow"><div class="lbl">${l}</div><input class="input" data-br="${k}" value="${esc(v)}"></div>`).join('')}
      <div class="row" style="margin-top:10px"><button class="btn" id="brSave">Save branding</button></div>
      <div class="krow" style="margin-top:14px"><div class="lbl">Sign-in</div><select class="select" id="authMode"><option value="off" ${me.auth ? '' : 'selected'}>Off — this Mac only</option><option value="on" ${me.auth ? 'selected' : ''}>On — team and client logins</option></select></div></div>
    <div class="card"><div class="card-h"><h3>Team & client access</h3><span class="sub">owner · admin · analyst · client viewer (only the brands you assign)</span></div>
      <table class="t"><tbody>${mem.members.map(m => `<tr><td class="small">${esc(m.email)}</td><td>${esc(m.role)}</td><td class="small muted">${m.projects.length ? m.projects.length + ' brand(s)' : ''} ${m.last_login ? 'last in ' + when(m.last_login) : ''}</td></tr>`).join('')}</tbody></table>
      <div class="row" style="margin-top:10px;flex-wrap:wrap"><input class="input" id="mE" placeholder="email"><input class="input" id="mP" type="password" placeholder="password (10+ chars)" autocomplete="new-password">
        <select class="select" id="mR"><option>analyst</option><option>admin</option><option>client</option></select><input class="input" id="mB" placeholder="brand ids for clients, e.g. 1,3" style="width:150px"><button class="btn" id="mAdd">Add person</button></div></div>
    <div class="card"><div class="card-h"><h3>Public API</h3><span class="sub">read-only · /api/v1/… with "Authorization: Bearer &lt;token&gt;"</span></div>
      <table class="t"><tbody>${tok.tokens.map(t => `<tr><td>${esc(t.label)}</td><td class="small muted">${when(t.created_at)} · ${t.last_used ? 'used ' + when(t.last_used) : 'never used'}</td><td>${t.revoked ? '<span class="pill">revoked</span>' : `<button class="btn ghost tiny" data-rv="${t.id}">Revoke</button>`}</td></tr>`).join('') || '<tr><td class="muted">No tokens.</td></tr>'}</tbody></table>
      <div class="row" style="margin-top:10px"><input class="input" id="tkL" placeholder="label, e.g. Looker Studio"><button class="btn" id="tkNew">Create token</button></div><div id="tkOut"></div></div>
    <div class="card"><div class="card-h"><h3>Usage & spend (30 days)</h3><span class="sub">billing-ready ledger · $${tot.toFixed(2)} total</span></div>
      <table class="t"><thead><tr><th>Source</th><th>Kind</th><th>Units</th><th>Cost</th></tr></thead><tbody>${usage.rows.slice(0, 20).map(r => `<tr><td>${esc(r.source)}</td><td class="small">${esc(r.kind)}</td><td>${fmt(Math.round(r.units))}</td><td>$${(r.cost || 0).toFixed(3)}</td></tr>`).join('')}</tbody></table></div>
    <div class="card"><div class="card-h"><h3>AI evaluations</h3><span class="sub">gold-set accuracy before any model or prompt change · targets: ${Object.entries(ev.targets).map(([k, v]) => `${k} ${v * 100}%`).join(', ')}</span></div>
      <table class="t"><tbody>${ev.history.slice(0, 8).map(h => `<tr><td>${esc(h.capability)}</td><td>${Math.round(h.accuracy * 1000) / 10}%</td><td>${h.passed ? '<span class="pill good">passed</span>' : '<span class="pill bad">below target</span>'}</td><td class="small muted">${h.n} items · ${when(h.at)}</td></tr>`).join('') || '<tr><td class="muted">Not run yet.</td></tr>'}</tbody></table>
      <div class="row" style="margin-top:10px"><button class="btn" id="evRun">${ico('play')}Run intent evaluation</button></div></div>
    <div class="card"><div class="card-h"><h3>Audit log</h3><span class="sub">sign-ins, exports, connection and role changes</span></div>
      <div style="max-height:300px;overflow:auto"><table class="t"><tbody>${aud.log.slice(0, 60).map(a => `<tr><td class="small">${when(a.at)}</td><td class="small">${esc(a.email || a.actor || '')}</td><td class="small">${esc(a.action)}</td></tr>`).join('') || '<tr><td class="muted">Nothing yet.</td></tr>'}</tbody></table></div></div>
  </div>`;
  api('/api/accuracy').then(a => { const box = document.createElement('div'); box.className = 'card'; box.style.marginTop = '18px';
    box.innerHTML = `<div class="card-h"><h3>Accuracy dashboard</h3><span class="sub">plan acceptance metrics, last ${a.window_days} days, from stored data</span></div><table class="t"><thead><tr><th>Metric</th><th>Now</th><th>Target</th><th></th></tr></thead><tbody>${a.metrics.map(x => `<tr><td>${esc(x.name)}<div class="tiny muted">${esc(x.note)}</div></td><td>${x.value == null ? '—' : esc(String(x.value)) + (/rate|completion|time|quarantined|closed|passing/.test(x.name) && x.value != null && !/minutes/.test(x.name) ? '%' : '')}</td><td class="small">${esc(x.target)}</td><td>${x.ok == null ? '<span class="pill">no data yet</span>' : x.ok ? '<span class="pill good">on target</span>' : '<span class="pill bad">off target</span>'}</td></tr>`).join('')}</tbody></table>`;
    el.prepend(box); }).catch(() => {});
  const re = () => MV.settingsExtra(el);
  $('#brSave').onclick = async () => { const body = {}; $$('[data-br]', el).forEach(i => body[i.dataset.br] = i.value.trim()); try { await api(`/api/orgs/${org.id}/branding`, { method: 'POST', body }); toast('Branding saved'); } catch (e) { toast(e.message); } re(); };
  $('#authMode').onchange = async e => { try { await api('/api/auth/mode', { method: 'POST', body: { mode: e.target.value } }); toast(e.target.value === 'on' ? 'Sign-in is on' : 'Sign-in is off'); } catch (err) { toast(err.message, 6000); re(); } };
  $('#mAdd').onclick = async () => { try { await api(`/api/orgs/${org.id}/members`, { method: 'POST', body: { email: $('#mE').value, password: $('#mP').value, role: $('#mR').value, projects: $('#mB').value.split(',').map(x => Number(x.trim())).filter(Boolean) } }); toast('Added'); re(); } catch (e) { toast(e.message, 6000); } };
  $$('[data-rv]', el).forEach(x => x.onclick = async () => { await api(`/api/orgs/${org.id}/tokens`, { method: 'POST', body: { revoke: x.dataset.rv } }); re(); });
  $('#tkNew').onclick = async () => { const r = await api(`/api/orgs/${org.id}/tokens`, { method: 'POST', body: { label: $('#tkL').value || 'API token' } }); $('#tkOut').innerHTML = `<div class="note info" style="margin-top:10px">Copy it now — it is shown once:<br><code style="word-break:break-all">${esc(r.token)}</code></div>`; };
  $('#evRun').onclick = async () => { $('#evRun').innerHTML = '<span class="spin"></span>Running…'; await engHold('evaluation'); try { const r = await api('/api/evals', { method: 'POST', body: { capability: 'intent' } }); toast(`Intent: ${r.accuracy}% (${r.passed ? 'passed' : 'below target'})`, 6000); } catch (e) { toast(e.message); } re(); };
};

/* ---------------- Sign-in (when sign-in is on) + white-label shell ---------------- */
window.showLogin = async function () {
  if (document.getElementById('loginBox')) return;
  let b = {}; try { b = (await fetch('/api/branding').then(r => r.json())).branding || {}; } catch { /* default */ }
  const d = document.createElement('div');
  d.id = 'loginBox';
  d.style.cssText = 'position:fixed;inset:0;z-index:100;display:grid;place-items:center;background:var(--bg)';
  d.innerHTML = `<form class="card" style="width:min(380px,92vw);padding:26px" id="lgForm">
    ${b.logo_url ? `<img src="${esc(b.logo_url)}" alt="" style="max-height:40px;margin-bottom:12px">` : ''}<h2 style="margin:0 0 14px">${esc(b.product || 'SEOAudit++')}</h2>
    <input class="input" id="lgE" type="email" placeholder="Email" autocomplete="username" style="width:100%;margin-bottom:8px">
    <input class="input" id="lgP" type="password" placeholder="Password" autocomplete="current-password" style="width:100%;margin-bottom:12px">
    <button class="btn primary" style="width:100%">Sign in</button><div id="lgErr" class="small" style="color:var(--bad);margin-top:8px"></div></form>`;
  document.body.appendChild(d);
  $('#lgForm').onsubmit = async e => {
    e.preventDefault();
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#lgE').value, password: $('#lgP').value }) });
    if (r.ok) { d.remove(); location.reload(); } else $('#lgErr').textContent = (await r.json().catch(() => ({}))).error || 'Sign-in failed';
  };
};
// White-label the shell for the signed-in organisation (product name, accent).
(async () => {
  try {
    const r = await fetch('/api/branding').then(x => x.json());
    const b = r.branding || {};
    if (b.product && b.product !== 'SEOAudit++') { document.title = b.product; const l = document.querySelector('.logo span'); if (l) l.textContent = b.product; }
    if (b.logo_url) { const i = document.querySelector('.logo i'); if (i) i.outerHTML = `<img src="${esc(b.logo_url)}" alt="" style="height:28px;border-radius:6px">`; }
    if (b.accent) document.documentElement.style.setProperty('--brand', b.accent);
    if (r.auth && !r.signed_in) window.showLogin();
  } catch { /* offline */ }
})();
