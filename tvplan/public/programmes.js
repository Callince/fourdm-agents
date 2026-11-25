'use strict';
// Programme layer screens: programme charts, programme search, the programme
// drawer with its assessment, TV ratings upload, and Settings.
//
// Loaded after app.js and shares its globals (VIEWS, state, api, esc, num, drawer).

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PX_PER_MIN = 0.75;
const IST = 5.5 * 3600 * 1000;

state.chart = { ref: null, q: '', half: 'past' };
state.openProgramme = null;

function istHm(ts) {
  const d = new Date(ts * 1000 + IST);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}
function istMinutes(ts) { const d = new Date(ts * 1000 + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
function dayLabel(iso) { const d = new Date(iso + 'T00:00:00Z'); return WD[d.getUTCDay()] + ' ' + iso.slice(8, 10) + '/' + iso.slice(5, 7); }
const pctOf = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');
const post2 = (p, body) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());

Object.assign(VIEWS, {
  async charts() {
    const [stats, chans] = await Promise.all([api('/api/programme-stats'), api('/api/programme-channels?q=' + encodeURIComponent(state.chart.q))]);
    if (!state.chart.ref && chans.length) state.chart.ref = chans[0].ref;
    let body = '<div class="sub">Pick a channel.</div>';
    if (state.chart.ref) {
      const c = await api('/api/chart?ref=' + encodeURIComponent(state.chart.ref));
      const progs = await api('/api/programmes?ref=' + encodeURIComponent(state.chart.ref));
      body = chartBlock(c) + programmeTable(progs, c);
    }
    const resolved = Object.fromEntries((stats.resolved || []).map((r) => [r.m || 'unmatched', r.c]));
    return `
      <div>
        <h1>Programme charts</h1>
        <p class="sub">A fifteen-day schedule for every channel on JioTV — seven days observed, seven days announced.
        ${num(stats.channels)} channels, ${num(stats.programmes)} programmes. ${num(stats.placeholders)} placeholder titles
        (a film listed only as "Movie") and ${num(stats.filler)} filler slots are excluded from assessment.
        ${num((resolved.exact || 0) + (resolved.feed || 0))} channels resolve to the MIB register; the rest carry platform facts only.</p>
      </div>
      <div class="split">
        <div class="card" style="padding:12px">
          <input type="search" id="chan-q" placeholder="Search channels" value="${esc(state.chart.q)}" style="width:100%;min-width:0;margin-bottom:8px">
          <div class="chan-list">
            ${chans.map((c) => `
              <button class="chan-item ${c.ref === state.chart.ref ? 'active' : ''}" data-ref="${esc(c.ref)}">
                <div>${esc(c.name)}${c.hd ? ' <span class="pill muted">HD</span>' : ''}</div>
                <div class="meta">${esc(c.genre || '')} · ${esc(c.language || '')} · ${num(c.programmes)} programmes${c.channel_id ? '' : ' · not in register'}</div>
              </button>`).join('')}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:14px">${body}</div>
      </div>`;
  },

  async programmes() {
    const q = state.progQ || '';
    const rows = q ? await api('/api/programmes?q=' + encodeURIComponent(q)) : [];
    const stats = await api('/api/programme-stats');
    return `
      <div>
        <h1>Programme search</h1>
        <p class="sub">Find any programme across all channels. ${num(stats.programmes)} programmes in the catalogue;
        ${num((stats.assessed || []).reduce((a, b) => a + b.c, 0))} assessed so far, $${stats.spent_usd} spent.</p>
      </div>
      <div class="card">
        <div class="filters"><input type="search" id="prog-q" placeholder="Programme or channel name" value="${esc(q)}"></div>
        ${rows.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Programme</th><th>Channel</th><th>Primary slot</th><th class="num">Weekly minutes</th><th class="num">Days seen</th><th>Assessment</th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr class="clickable" data-prog="${r.id}">
              <td><strong>${esc(r.title)}</strong></td><td>${esc(r.channel_name || '')}</td>
              <td class="mono">${esc(r.primary_slot || r.modal_start || "—")}</td><td class="num">${num(r.weekly_minutes)}</td><td class="num">${num(r.days_seen)}</td>
              <td>${assessPill(r.assessment_status)}</td>
            </tr>`).join('')}</tbody></table></div>` : `<p class="sub">${q ? 'No programmes match.' : 'Type a title — try "Anupamaa", "Bigg Boss" or "Kaun Banega".'}</p>`}
      </div>`;
  },

  async ratings() {
    const ups = await api('/api/ratings/uploads');
    return `
      <div>
        <h1>TV ratings</h1>
        <p class="sub">BARC has no API, and its licence forbids a third party from holding a central ratings corpus or
        redistributing the data. So TV ratings enter this platform one way: you export a programme report from your own
        licensed YUMI workstation and upload it here. The rows stay internal-only. Rat% and Cume Reach% are recognised but
        flagged — fair usage bars them from any external artefact.</p>
      </div>
      <div class="card">
        <h2>Upload a YUMI export (CSV or tab-separated)</h2>
        <p class="sub">Columns are matched by header, not position. The file needs a channel column, a programme column and at
        least one metric — AMA (000), Rat%, Share%, Cume Reach, viewing minutes or GRP. Week, TG and market columns are
        used when present.</p>
        <div class="filters"><input type="file" id="ratings-file" accept=".csv,.tsv,.txt"><button class="btn primary" id="ratings-go">Upload</button></div>
        <div id="ratings-result"></div>
      </div>
      <div class="card">
        <h2>Uploads</h2>
        ${ups.length ? `<div class="table-wrap"><table><thead><tr><th>File</th><th>Uploaded</th><th class="num">Observations</th><th>Metrics</th></tr></thead>
        <tbody>${ups.map((u) => `<tr><td>${esc(u.filename)}</td><td class="mono">${esc(String(u.uploaded_at).slice(0, 16).replace('T', ' '))}</td><td class="num">${num(u.rows)}</td><td>${esc(u.metrics || '')}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="sub">Nothing uploaded. Until you upload, every assessment reports TV ratings as unavailable rather than estimating them.</p>'}
      </div>`;
  },

  async settings() {
    const s = await api('/api/settings');
    return `
      <div>
        <h1>Settings</h1>
        <p class="sub">Keys are read from this page first, then the shared store at <code>${esc(s.shared_store)}</code>, then
        environment variables. Values are never shown back — only whether each is set and where it came from.</p>
      </div>
      <div class="card">
        <h2>Keys</h2>
        <div class="grid" style="gap:14px">
          ${s.keys.map((k) => `
            <div>
              <div class="section-title"><strong>${esc(k.label)}</strong>
                ${k.set ? `<span class="pill ok">set · ${esc(k.source)}</span>` : '<span class="pill warn">not set</span>'}</div>
              <p class="sub" style="margin:2px 0 6px">Used for ${esc(k.used_for)}.</p>
              <input type="password" data-key="${esc(k.name)}" placeholder="${k.set ? 'Paste to replace' : 'Paste key'}" autocomplete="off">
            </div>`).join('')}
        </div>
      </div>
      <div class="card">
        <h2>Assessment model</h2>
        <div class="filters">
          <select id="set-model">${s.models.map((m) => `<option value="${esc(m.id)}" ${m.id === s.model ? 'selected' : ''}>${esc(m.id)} — $${m.input_per_mtok} / $${m.output_per_mtok} per million tokens</option>`).join('')}</select>
          <select id="set-effort">${['low', 'medium', 'high', 'xhigh', 'max'].map((e) => `<option ${e === s.effort ? 'selected' : ''}>${e}</option>`).join('')}</select>
        </div>
        <p class="sub">Estimated cost per programme: <strong>$${s.estimate.per_programme}</strong> (${esc(s.estimate.basis)}).
        Your architecture document routes bulk per-programme scoring to Sonnet 5 and audience definition and synthesis to Opus 5;
        Opus 5 is the default here because the assessment does both.</p>
      </div>
      <div><button class="btn primary" id="settings-save">Save settings</button> <span id="settings-msg" class="sub"></span></div>`;
  },
});

// --- chart -------------------------------------------------------------------

function chartBlock(c) {
  const days = c.days.filter((d) => state.chart.half === 'past' ? d.date <= c.today : d.date >= c.today).slice(state.chart.half === 'past' ? -8 : 0, state.chart.half === 'past' ? undefined : 8);
  const height = 1440 * PX_PER_MIN;
  const nowMin = istMinutes(Date.now() / 1000);
  const cols = `56px repeat(${days.length}, minmax(110px, 1fr))`;
  const hours = Array.from({ length: 13 }, (_, i) => i * 2);
  return `
    <div class="card">
      <div class="section-title">
        <div><h2 style="margin:0">${esc(c.channel ? c.channel.name : c.ref)}</h2>
          <div class="sub">${esc(c.channel && c.channel.genre || '')} · ${esc(c.channel && c.channel.language || '')}${c.channel && c.channel.lcn ? ' · JioTV LCN ' + c.channel.lcn : ''}
          · ${c.channel && c.channel.match_method ? 'register match: ' + esc(c.channel.match_method) : 'not in the MIB register'}</div></div>
        <div class="seg"><button data-half="past" class="${state.chart.half === 'past' ? 'on' : ''}">Past week · observed</button><button data-half="future" class="${state.chart.half === 'future' ? 'on' : ''}">Next week · announced</button></div>
      </div>
      <div class="legend" style="margin:8px 0 10px">
        <span><span class="sw" style="background:var(--accent-soft)"></span>observed</span>
        <span><span class="sw" style="background-image:repeating-linear-gradient(45deg,transparent 0 3px,rgba(127,127,127,.35) 3px 6px)"></span>announced — may change</span>
        <span><span class="sw" style="border-left:3px solid var(--warn)"></span>starts 18:00–23:00</span>
        <span><span class="sw" style="opacity:.45"></span>filler or placeholder</span>
        <span>Times are IST. Click a programme to assess it.</span>
      </div>
      <div class="chart-wrap">
        <div class="chart" style="grid-template-columns:${cols}">
          <div class="col-head"></div>
          ${days.map((d) => `<div class="col-head ${d.date === c.today ? 'today' : ''}">${dayLabel(d.date)}${d.date === c.today ? ' · today' : ''}</div>`).join('')}
          <div class="axis" style="height:${height}px">${hours.map((h) => `<span style="top:${h * 60 * PX_PER_MIN}px">${String(h).padStart(2, '0')}:00</span>`).join('')}</div>
          ${days.map((d) => `
            <div class="day" style="height:${height}px">
              ${hours.map((h) => `<div class="hourline" style="top:${h * 60 * PX_PER_MIN}px"></div>`).join('')}
              ${d.date === c.today ? `<div class="nowline" style="top:${nowMin * PX_PER_MIN}px" title="now"></div>` : ''}
              ${d.items.map((it) => {
                const start = istMinutes(it.start_ts);
                const mins = it.end_ts ? Math.max(5, Math.round((it.end_ts - it.start_ts) / 60)) : 30;
                const h = Math.max(10, Math.min(mins, 1440 - start) * PX_PER_MIN - 1);
                const prime = start >= 1080 && start < 1380;
                return `<div class="blk ${it.kind === 'announced' ? 'announced' : ''} ${it.filler ? 'filler' : ''} ${prime ? 'prime' : ''}"
                  style="top:${start * PX_PER_MIN}px;height:${h}px" ${it.programme_id ? `data-prog="${it.programme_id}"` : ''}
                  title="${esc(istHm(it.start_ts) + ' ' + it.title + (it.episode ? ' · ep ' + it.episode : '') + ' · ' + it.kind)}">${h >= 14 ? `<b>${istHm(it.start_ts)}</b> ${esc(it.title)}` : ''}</div>`;
              }).join('')}
            </div>`).join('')}
        </div>
      </div>
    </div>`;
}

function programmeTable(rows, c) {
  return `
    <div class="card">
      <div class="section-title"><h2 style="margin:0">Programmes on this channel (${rows.length})</h2>
        <div class="filters" style="margin:0"><select id="batch-n">${[5, 10, 15, 25].map((n) => `<option value="${n}">Top ${n}</option>`).join('')}</select>
        <button class="btn" id="batch-plan">Assess top programmes…</button></div></div>
      <div id="batch-box"></div>
      <div class="table-wrap" style="margin-top:10px"><table>
        <thead><tr><th>Programme</th><th>Primary slot</th><th>Days</th><th class="num">Weekly min</th><th class="num">Prime-time</th><th class="num">Fresh episodes</th><th>Genre</th><th>Assessment</th></tr></thead>
        <tbody>${rows.slice(0, 80).map((p) => `
          <tr class="clickable" data-prog="${p.id}">
            <td><strong>${esc(p.title)}</strong>${p.is_filler === 2 ? ' <span class="pill muted">placeholder</span>' : ''}</td>
            <td class="mono">${esc(p.primary_slot || p.modal_start || '—')}</td>
            <td>${p.weekdays.length === 7 ? 'daily' : p.weekdays.map((d) => WD[d]).join(' ')}</td>
            <td class="num">${num(p.weekly_minutes)}</td>
            <td class="num">${pctOf(p.prime_share)}</td>
            <td class="num">${pctOf(p.fresh_share)}</td>
            <td>${esc((p.genres || []).join(', '))}</td>
            <td>${assessPill(p.assessment_status)}</td>
          </tr>`).join('')}</tbody></table></div>
      <p class="footnote">Figures are computed from the captured schedule. Primary slot is where fresh episodes premiere; fresh episodes is the share of airings carrying the newest episodes rather than library re-runs.</p>
    </div>`;
}

function assessPill(s) {
  if (!s) return '<span class="pill muted">not assessed</span>';
  const m = { done: 'ok', needs_review: 'warn', failed: 'danger' };
  return `<span class="pill ${m[s] || 'muted'}">${esc(s.replace('_', ' '))}</span>`;
}

// --- programme drawer ------------------------------------------------------

async function openProgramme(id) {
  state.openProgramme = Number(id);
  const d = await api('/api/programmes/' + id);
  const p = d.programme;
  const a = d.assessment;
  const settings = await api('/api/settings');
  const hasKey = settings.keys.find((k) => k.name === 'anthropic_key').set;
  drawerBody.innerHTML = `
    <h1>${esc(p.title)}</h1>
    <p class="sub">${esc(p.channel_name || '')} · ${esc((p.genres || []).join(', '))} · ${esc(p.language || '')}</p>
    <div class="card" style="margin-top:12px">
      <h2>Schedule facts <span class="pill muted">computed from the chart</span></h2>
      <div class="kvrow">
        <div>Primary slot</div><div class="mono">${esc(p.primary_slot || '—')} IST</div>
        <div>Airs on</div><div>${p.weekdays.length === 7 ? 'every day' : p.weekdays.map((x) => WD[x]).join(', ')}</div>
        <div>Most common starts</div><div class="mono">${(p.slots || []).map((s) => `${s.start} (${s.airings})`).join(' · ')}</div>
        <div>Weekly airtime</div><div>${num(p.weekly_minutes)} minutes</div>
        <div>Median length</div><div>${num(p.median_minutes)} minutes</div>
        <div>Prime-time share</div><div>${pctOf(p.prime_share)}</div>
        <div>Fresh episodes</div><div>${pctOf(p.fresh_share)}${p.fresh_share != null && p.fresh_share < 0.3 ? ' — mostly library re-runs' : ''}</div>
        <div>Episodes in window</div><div>${p.episode_min != null ? p.episode_min + ' – ' + p.episode_max : '—'}</div>
        <div>Window</div><div class="mono">${esc(p.first_air)} → ${esc(p.last_air)} (${p.observed} observed, ${p.announced} announced)</div>
      </div>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="section-title"><h2 style="margin:0">Assessment</h2>
        <div>${a ? `<button class="btn" id="assess-go" data-force="1">Re-assess</button>` : `<button class="btn primary" id="assess-go">Run assessment</button>`}</div></div>
      ${!hasKey ? `<div class="note warn" style="margin-top:10px">No Anthropic API key is set. Add one in <a href="#" data-goto="settings">Settings</a> to run assessments. Everything else on this page works without it.</div>` : ''}
      ${p.is_filler ? `<div class="note warn" style="margin-top:10px">This is a ${p.is_filler === 2 ? 'placeholder title — JioTV lists the slot generically, so an assessment would describe a slot type, not a show' : 'filler slot'}.</div>` : ''}
      <p class="sub" style="margin-top:8px">Estimated cost: $${settings.estimate.per_programme} with ${esc(settings.model)} (${esc(settings.estimate.basis)}). Re-running on unchanged evidence is free — it is served from the database.</p>
      <div id="assess-body">${a ? renderAssessment(a, d.currency) : '<p class="sub">Not assessed yet.</p>'}</div>
    </div>`;
  drawer.hidden = false;
  const go = document.getElementById('assess-go');
  if (go) go.addEventListener('click', async () => {
    const r = await post2('/api/programmes/' + id + '/assess' + (go.dataset.force ? '?force=1' : ''));
    if (r.error) { document.getElementById('assess-body').innerHTML = `<div class="note danger">${esc(r.error)}</div>`; return; }
    document.getElementById('assess-body').innerHTML = '<p class="sub">Running — gathering evidence, then assessing. This takes one to two minutes; progress shows in the sidebar.</p>';
    pollJob();
  });
  const gs = drawerBody.querySelector('[data-goto="settings"]');
  if (gs) gs.addEventListener('click', (e) => { e.preventDefault(); drawer.hidden = true; goto('settings'); });
}

function cites(ids, items) {
  return (ids || []).map((id) => {
    const it = (items || []).find((x) => x.id === id);
    return `<span class="cite" title="${esc(it ? it.source : 'unknown source')}">${esc(id)}</span>`;
  }).join('');
}

function renderAssessment(a, currency) {
  if (a.status === 'failed') return `<div class="note danger">Failed: ${esc(a.error || 'unknown error')}</div>`;
  const r = a.result;
  const items = (a.evidence && a.evidence.items) || [];
  const v = a.validation || { issues: [] };
  const conf = (c) => c ? `<span class="pill ${c === 'high' ? 'ok' : c === 'medium' ? 'info' : 'muted'}">${esc(c)} confidence</span>` : '';
  const status = (s) => `<span class="pill ${s === 'measured' ? 'ok' : s === 'indicative' ? 'info' : 'muted'}">${esc(s)}</span>`;
  const digital = items.find((i) => i.kind === 'digital');
  return `
    ${v.issues.length
      ? `<div class="note warn">Flagged for review — ${v.issues.length} check${v.issues.length === 1 ? '' : 's'} failed:<ul style="margin:6px 0 0 16px;padding:0">${v.issues.map((i) => `<li>${esc(i.where)}: ${esc(i.detail)}</li>`).join('')}</ul></div>`
      : '<div class="note ok">Passed every check: each number traces to the evidence, each citation exists, missing sources are reported as missing.</div>'}
    <p class="footnote">${esc(a.model)} · ${esc(String(a.created_at).slice(0, 16).replace('T', ' '))} · $${a.cost_usd ?? '—'} · ${a.duration_ms ? Math.round(a.duration_ms / 1000) + 's' : ''}</p>

    <h2 style="margin-top:14px">Verdict</h2>
    <p>${esc(r.verdict)}</p>

    <h2 style="margin-top:14px">Content ${conf(r.content.confidence)}</h2>
    <p><span class="pill info">${esc(r.content.format)}</span> <span class="pill muted">${esc(r.content.run_status)}</span> ${esc(r.content.genre)} · ${esc(r.content.tone)}</p>
    <p>${esc(r.content.summary)}${cites(r.content.evidence, items)}</p>
    ${r.content.themes.length ? `<p class="sub">Themes: ${r.content.themes.map(esc).join(' · ')}</p>` : ''}

    <h2 style="margin-top:14px">Audience type ${conf(r.audience_type.confidence)} <span class="pill muted">inferred</span></h2>
    <div class="tg">
      <span class="pill ok">${esc(r.audience_type.primary.sex)}</span><span class="pill ok">${esc(r.audience_type.primary.age_band)}</span>
      <span class="pill ok">NCCS ${esc(r.audience_type.primary.nccs)}</span><span class="pill ok">${esc(r.audience_type.primary.platform)} TV</span>
      <span class="pill muted">${esc(r.audience_type.primary.geography)}</span>
    </div>
    <p>${esc(r.audience_type.description)}${cites(r.audience_type.evidence, items)}</p>
    <p class="sub">Why: ${esc(r.audience_type.rationale)}</p>
    ${r.audience_type.secondary.length ? `<p class="sub">Secondary: ${r.audience_type.secondary.map(esc).join(' · ')}</p>` : ''}
    <p class="footnote">The target group is limited to BARC's fair-usage demographic cuts, so it can be bought against as written.</p>

    <h2 style="margin-top:14px">Audience scale ${status(r.audience_scale.status)} ${conf(r.audience_scale.confidence)}</h2>
    <p>${esc(r.audience_scale.reading)}${cites(r.audience_scale.evidence, items)}</p>

    <h2 style="margin-top:14px">TV ratings ${status(r.tv_ratings.status)}</h2>
    <p>${esc(r.tv_ratings.reading)}${cites(r.tv_ratings.evidence, items)}</p>
    ${currency && currency.length ? `<div class="table-wrap"><table><thead><tr><th>Metric</th><th class="num">Value</th><th>Period</th><th>TG</th><th>Market</th><th>External use</th></tr></thead>
      <tbody>${currency.slice(0, 20).map((c) => `<tr><td>${esc(c.metric)}</td><td class="num">${esc(c.value)}</td><td>${esc(c.period || '')}</td><td>${esc(c.target_group || '')}</td><td>${esc(c.market || '')}</td><td>${esc(c.external_use)}</td></tr>`).join('')}</tbody></table></div>` : ''}

    <h2 style="margin-top:14px">Digital ${status(r.digital.status)} ${conf(r.digital.confidence)}</h2>
    <p>${esc(r.digital.reading)}${cites(r.digital.evidence, items)}</p>
    ${digital ? `<div class="table-wrap"><table><thead><tr><th>Content owner</th><th>Owner</th><th class="num">Videos</th><th class="num">Median views</th><th class="num">Views / day</th><th class="num">Engagement</th><th>Newest</th></tr></thead>
      <tbody>${digital.data.per_owner.map((o) => `<tr><td>${o.owner_url ? `<a href="${esc(o.owner_url)}" target="_blank" rel="noopener">${esc(o.owner)}</a>` : esc(o.owner)}</td><td>${esc(o.owner_type)}</td><td class="num">${num(o.videos)}</td><td class="num">${num(o.median_views)}</td><td class="num">${num(o.median_views_per_day)}</td><td class="num">${o.median_engagement_rate != null ? o.median_engagement_rate + '%' : '—'}</td><td class="mono">${esc(String(o.newest_upload || '').slice(0, 10))}</td></tr>`).join('')}</tbody></table></div>
      <p class="footnote">Per content owner, never summed across owners (YouTube developer policy). Purged after 30 days.</p>` : ''}

    <h2 style="margin-top:14px">Brand and category fit</h2>
    ${r.brand_fit.categories.length ? `<div class="table-wrap"><table><thead><tr><th>Category</th><th>Fit</th><th>Why</th></tr></thead>
      <tbody>${r.brand_fit.categories.map((c) => `<tr><td><strong>${esc(c.category)}</strong></td><td><span class="pill ${c.fit === 'strong' ? 'ok' : c.fit === 'good' ? 'info' : 'warn'}">${esc(c.fit)}</span></td><td>${esc(c.why)}${cites(c.evidence, items)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sub">No category recommended.</p>'}
    ${r.brand_fit.avoid.length ? `<p style="margin-top:10px"><strong>Avoid</strong></p><ul>${r.brand_fit.avoid.map((x) => `<li>${esc(x.category)} — ${esc(x.why)}</li>`).join('')}</ul>` : ''}
    ${r.brand_fit.brand_safety.length ? `<p><strong>Brand safety</strong></p><ul>${r.brand_fit.brand_safety.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${r.brand_fit.integration_ideas.length ? `<p><strong>Integration ideas</strong></p><ul>${r.brand_fit.integration_ideas.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}

    ${r.gaps.length ? `<h2 style="margin-top:14px">What this assessment could not see</h2><ul>${r.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}

    <h2 style="margin-top:14px">Evidence</h2>
    <div class="table-wrap"><table><thead><tr><th>Id</th><th>Source</th><th>As of</th><th>Licence</th></tr></thead>
      <tbody>${items.map((i) => `<tr><td class="mono">${esc(i.id)}</td><td>${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.source)}</a>` : esc(i.source)}</td><td class="mono">${esc(i.as_of || '—')}</td><td>${licencePill(i.licence_class === 'CC BY-SA 4.0' ? 'public' : i.licence_class)}</td></tr>`).join('')}</tbody></table></div>
    ${a.evidence && a.evidence.gaps && a.evidence.gaps.length ? `<p class="footnote">Unavailable at assessment time: ${a.evidence.gaps.map(esc).join(' · ')}</p>` : ''}`;
}

function goto(view) {
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  state.view = view;
  render();
}

// --- wiring ----------------------------------------------------------------

function afterRender(view) {
  document.querySelectorAll('[data-prog]').forEach((n) => n.addEventListener('click', (e) => { e.stopPropagation(); openProgramme(n.dataset.prog); }));

  if (view === 'charts') {
    const q = document.getElementById('chan-q');
    if (q) q.addEventListener('change', () => { state.chart.q = q.value.trim(); state.chart.ref = null; render(); });
    document.querySelectorAll('.chan-item').forEach((b) => b.addEventListener('click', () => { state.chart.ref = b.dataset.ref; render(); }));
    document.querySelectorAll('[data-half]').forEach((b) => b.addEventListener('click', () => { state.chart.half = b.dataset.half; render(); }));
    const bp = document.getElementById('batch-plan');
    if (bp) bp.addEventListener('click', async () => {
      const n = document.getElementById('batch-n').value;
      const plan = await api(`/api/batch-plan?ref=${encodeURIComponent(state.chart.ref)}&limit=${n}`);
      document.getElementById('batch-box').innerHTML = `
        <div class="note" style="margin-top:10px">
          ${plan.to_run} of ${plan.programmes.length} programmes need assessing (${plan.already_assessed} already done) with ${esc(plan.model)}.
          Estimated cost <strong>$${plan.estimated_cost_usd}</strong> (${esc(plan.estimate_basis)}). Capped at ${plan.cap} per batch.
          <div style="margin-top:8px"><button class="btn primary" id="batch-go" ${plan.to_run ? '' : 'disabled'}>Run ${plan.to_run} assessments</button></div>
        </div>`;
      const go = document.getElementById('batch-go');
      if (go) go.addEventListener('click', async () => {
        const r = await post2(`/api/batch?ref=${encodeURIComponent(state.chart.ref)}&limit=${n}`);
        if (r.error) { alert(r.error); return; }
        pollJob();
      });
    });
  }
  if (view === 'programmes') {
    const q = document.getElementById('prog-q');
    if (q) q.addEventListener('change', () => { state.progQ = q.value.trim(); render(); });
  }
  if (view === 'ratings') {
    const go = document.getElementById('ratings-go');
    if (go) go.addEventListener('click', async () => {
      const f = document.getElementById('ratings-file').files[0];
      const out = document.getElementById('ratings-result');
      if (!f) { out.innerHTML = '<div class="note warn">Choose a file first.</div>'; return; }
      const text = await f.text();
      const r = await fetch('/api/ratings/upload?filename=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'content-type': 'text/csv' }, body: text }).then((x) => x.json());
      if (r.error) { out.innerHTML = `<div class="note danger">${esc(r.error)}</div>`; return; }
      out.innerHTML = `<div class="note ok">Imported ${num(r.observations)} observations.</div>
        <dl class="kv" style="margin-top:10px">${Object.entries(r.dimensions).map(([k, v]) => `<dt>${esc(k)}</dt><dd>column "${esc(v)}"</dd>`).join('')}
        ${r.metrics.map((m) => `<dt>${esc(m.name)}</dt><dd>column "${esc(m.header)}" — external use ${esc(m.external_use)}</dd>`).join('')}</dl>
        ${r.ignored_columns.length ? `<p class="footnote">Ignored: ${r.ignored_columns.map(esc).join(', ')}</p>` : ''}`;
    });
  }
  if (view === 'settings') {
    const save = document.getElementById('settings-save');
    if (save) save.addEventListener('click', async () => {
      const body = { assessment_model: document.getElementById('set-model').value, assessment_effort: document.getElementById('set-effort').value };
      document.querySelectorAll('input[data-key]').forEach((i) => { if (i.value.trim()) body[i.dataset.key] = i.value.trim(); });
      const r = await post2('/api/settings', body);
      document.getElementById('settings-msg').textContent = r.error ? r.error : 'Saved.';
      if (!r.error) setTimeout(render, 600);
    });
  }
}

// Called by app.js when a job finishes. Re-opens the programme drawer after an
// assessment, so the result appears where the user asked for it.
function onJobDone(j) {
  if (j && /assessment/.test(j.kind || '') && state.openProgramme && !drawer.hidden) openProgramme(state.openProgramme);
}
