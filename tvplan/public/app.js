'use strict';
// Stage 1 console. Hand-built, no framework, no chart library.
//
// One rule runs through the whole interface: no screen shows a number without
// its as-of date. It sounds like a UI detail and it is the single feature that
// keeps the platform credible with an auditor.

const el = document.getElementById('view');
const drawer = document.getElementById('drawer');
const drawerBody = document.getElementById('drawer-body');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
const api = (p) => fetch(p).then((r) => r.json());
const post = (p) => fetch(p, { method: 'POST' }).then((r) => r.json());

let state = { view: 'overview', channelParams: { limit: 100, offset: 0 } };

document.getElementById('nav').addEventListener('click', (e) => {
  const b = e.target.closest('.nav-item');
  if (!b) return;
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n === b));
  state.view = b.dataset.view;
  render();
});

document.getElementById('drawer-close').addEventListener('click', () => { drawer.hidden = true; });
drawer.addEventListener('click', (e) => { if (e.target === drawer) drawer.hidden = true; });

document.getElementById('btn-ingest').addEventListener('click', async () => {
  await post('/api/ingest'); pollJob();
});
document.getElementById('btn-capture').addEventListener('click', async () => {
  await post('/api/capture'); pollJob();
});

async function pollJob() {
  const box = document.getElementById('job-status');
  const j = await api('/api/job');
  if (!j) { box.textContent = ''; return; }
  const lines = (j.log || []).slice(-12).map((l) => l.line).join('\n');
  box.textContent = `${j.kind} · ${j.status}\n${lines}${j.error ? '\n! ' + j.error : ''}`;
  document.getElementById('btn-ingest').disabled = j.status === 'running';
  document.getElementById('btn-capture').disabled = j.status === 'running';
  document.getElementById('btn-cancel').hidden = j.status !== 'running';
  if (j.status === 'running') { wasRunning = true; setTimeout(pollJob, 1200); return; }
  // Only re-render on the transition from running to finished, so an idle poll
  // at page load does not wipe what the user is looking at.
  if (wasRunning) {
    wasRunning = false;
    render();
    if (typeof onJobDone === 'function') onJobDone(j);
  }
}
let wasRunning = false;
document.getElementById('btn-cancel').addEventListener('click', () => post('/api/job/cancel'));

// --- views -----------------------------------------------------------------

const VIEWS = {
  async overview() {
    const d = await api('/api/overview');
    const rec = d.reconciliation;
    const cells = d.cells || [];
    const cellFor = (m) => cells.find((c) => c.metric === m);

    return `
      <div>
        <h1>Stage 1 — channel universe, taxonomy and geography</h1>
        <p class="sub">The most accurate machine-readable map of the Indian television channel universe that
        officially-sourced free data supports, state-mapped, at zero data cost. Everything else in the platform joins to this.</p>
      </div>

      <div class="grid k4">
        ${statCard('Permitted channels', d.counts.permitted, cellFor('channel_count'))}
        ${statCard('Doordarshan services', d.counts.doordarshan, cellFor('dd_universe'))}
        ${statCard('Cancelled (aged out)', d.counts.cancelled, null, 'Without the cancelled register the universe silently inflates')}
        ${statCard('Registered MSOs', d.counts.msos, null)}
      </div>

      <div class="grid k2">
        <div class="card">
          <h2>Verification gate</h2>
          ${rec ? `
            <p class="sub">${rec.total} checks, <strong>${rec.unexplained}</strong> unexplained.</p>
            ${rec.unexplained === 0
              ? `<div class="note ok">Every discrepancy between sources is explained.</div>`
              : `<div class="note warn">${rec.unexplained} discrepanc${rec.unexplained === 1 ? 'y is' : 'ies are'} not yet explained. Stage 1's exit criterion is that every one is explained rather than smoothed — open the Verification gate to see them.</div>`}
            <p class="footnote">Last run ${esc(rec.ran_at)}</p>
          ` : '<div class="note">No reconciliation has been run yet.</div>'}
        </div>

        <div class="card">
          <h2>D-1 schedule accumulation</h2>
          <p class="sub">${d.d1.days_with_data} day${d.d1.days_with_data === 1 ? '' : 's'} captured.
          ${d.d1.week_complete ? 'A complete week is held.' : 'A complete week needs seven days — yesterday alone is one weekday.'}</p>
          <div class="timeline">${(d.d1.days || []).slice().reverse().map((x) => `<div class="tick ${x.airings > 0 ? 'ok' : 'failed'}" title="${esc(x.air_date)}: ${num(x.airings)} airings"></div>`).join('') || '<span class="sub">nothing captured yet</span>'}</div>
          <p class="footnote">The Fixed Point Chart needs thirteen weeks. Collection starts now so Stage 2 gets it for free.</p>
        </div>
      </div>

      <div class="grid k2">
        <div class="card">
          <h2>Geography coverage</h2>
          ${barChart([
            ['Direct', d.geography.direct || 0],
            ['Dominant', d.geography.dominant || 0],
            ['Shared', d.geography.shared || 0],
            ['Sales region', d.geography.sales_region || 0],
            ['Not reported', d.geography.not_reported || 0],
          ], 36)}
          <p class="footnote">36 states and union territories. A cluster figure may be displayed against a state and may never be apportioned to it.</p>
        </div>
        <div class="card">
          <h2>Carriage composite</h2>
          ${barChart([
            ['High', d.carriage.high || 0],
            ['Medium', d.carriage.medium || 0],
            ['Low', d.carriage.low || 0],
            ['Unclassified', d.carriage.unknown || 0],
            ['None (cancelled)', d.carriage.none || 0],
          ])}
          <p class="footnote">An ordinal proxy, not a household figure. No public channel-level distribution dataset exists in India.</p>
        </div>
      </div>

      <div class="card">
        <h2>Sources</h2>
        ${sourceTable(d.sources)}
        <p class="footnote">${esc(d.footnote || '')}</p>
      </div>`;
  },

  async channels() {
    const p = new URLSearchParams(state.channelParams);
    const d = await api('/api/channels?' + p);
    const f = d.facets;
    return `
      <div>
        <h1>Channel universe</h1>
        <p class="sub">${num(d.total)} channels matching. Names differ across every source, so all of them are kept and resolved to one canonical record — open a row to see which source named it what.</p>
      </div>
      <div class="card">
        <div class="filters">
          <input type="search" id="q" placeholder="Search channel or broadcaster" value="${esc(state.channelParams.q || '')}">
          <select id="status">
            <option value="">All statuses</option>
            ${f.statuses.map((s) => `<option value="${esc(s.v)}" ${state.channelParams.status === s.v ? 'selected' : ''}>${esc(s.v)} (${num(s.c)})</option>`).join('')}
          </select>
          <select id="genre">
            <option value="">All TRAI genres</option>
            ${f.genres.map((g) => `<option value="${esc(g.v)}" ${state.channelParams.genre === g.v ? 'selected' : ''}>${esc(g.v)} (${num(g.c)})</option>`).join('')}
          </select>
          <select id="lang">
            <option value="">All languages</option>
            ${f.languages.map((l) => `<option value="${esc(l.v)}" ${state.channelParams.lang === l.v ? 'selected' : ''}>${esc(l.label)} (${num(l.c)})</option>`).join('')}
          </select>
          <select id="pay_fta">
            <option value="">Pay and FTA</option>
            <option value="pay" ${state.channelParams.pay_fta === 'pay' ? 'selected' : ''}>Pay</option>
            <option value="fta" ${state.channelParams.pay_fta === 'fta' ? 'selected' : ''}>Free to air</option>
          </select>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>Channel</th><th>Broadcaster</th><th>Status</th><th>MIB</th><th>TRAI genre</th>
              <th>Languages</th><th>Pay/FTA</th><th class="num">MRP</th><th class="num">Free Dish</th><th>Named by</th>
            </tr></thead>
            <tbody>
              ${d.rows.map((r) => `
                <tr class="clickable" data-id="${r.id}">
                  <td><strong>${esc(r.canonical_name)}</strong>${r.sd_hd ? ` <span class="pill muted">${esc(r.sd_hd)}</span>` : ''}</td>
                  <td>${esc(r.broadcaster || '—')}</td>
                  <td>${statusPill(r.status)}</td>
                  <td>${esc(r.mib_category || '—')}</td>
                  <td>${esc(r.trai_genre || '—')}</td>
                  <td>${esc(r.languages || (r.lang_catchalls ? 'catch-all only' : '—'))}</td>
                  <td>${r.pay_fta ? esc(r.pay_fta) : '<span class="pill muted">unclassified</span>'}</td>
                  <td class="num">${r.mrp != null ? '₹' + r.mrp : '—'}</td>
                  <td class="num">${r.freedish_lcn != null ? r.freedish_lcn : '—'}</td>
                  <td class="mono">${esc((r.named_by || '').split(',').join(' · '))}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${pager(d)}
      </div>`;
  },

  async geography() {
    const d = await api('/api/geography');
    return `
      <div>
        <h1>Geography</h1>
        <p class="sub">State-primary, supported by BARC clusters. A cluster number may be displayed against a state
        and must never be apportioned to it: splitting a Bihar–Jharkhand figure into a Bihar figure is interpolation,
        which fair usage forbids, and the two states have different channel ecosystems. The guard is in the query
        planner, not the interface.</p>
      </div>
      <div class="grid k4">
        ${['direct', 'dominant', 'shared', 'sales_region', 'not_reported'].map((k) =>
          `<div class="card stat"><div class="n">${d.summary[k] || 0}</div><div class="l">${k.replace('_', ' ')}</div></div>`).join('')}
      </div>
      <div class="card">
        <h2>All 36 states and union territories</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>State / UT</th><th>BARC market or state group</th><th>Coverage class</th><th>What the interface may show</th></tr></thead>
            <tbody>
              ${d.states.map((s) => `
                <tr class="clickable" data-state="${esc(s.state_code)}">
                  <td><strong>${esc(s.state)}</strong></td>
                  <td>${esc(s.market || '—')}</td>
                  <td>${coveragePill(s.coverage_class)}</td>
                  <td>${esc(s.label)}${s.co_members && s.co_members.length ? `<div class="footnote">with ${esc(s.co_members.join(', '))}</div>` : ''}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h2>Permitted town classes</h2>
        <p class="sub">A combination outside this list — a single city, or a state crossed with a town class — is expressly prohibited and the whitelist blocks it.</p>
        <p>${d.town_classes.map((t) => `<span class="pill info">${esc(t)}</span>`).join(' ')}</p>
        <p>${d.town_aggregates.map((t) => `<span class="pill muted">${esc(t)}</span>`).join(' ')}</p>
      </div>`;
  },

  async taxonomy() {
    const d = await api('/api/taxonomy');
    return `
      <div>
        <h1>Taxonomy crosswalk</h1>
        <p class="sub">Four incompatible taxonomies are in simultaneous use. TRAI's nine are canonical; BARC's twelve
        are the analytical layer and arrive with a tenant licence; MIB's binary is a regulatory flag, not a genre;
        platform genres stay per-platform and are never merged into canonical.</p>
      </div>
      <div class="grid k2">
        <div class="card">
          <h2>TRAI genre — canonical</h2>
          ${barChart(d.counts.map((c) => [c.v, c.c]))}
          <p class="footnote">Covers pay channels only: TRAI's genre is reported by broadcasters on the pay list.</p>
        </div>
        <div class="card">
          <h2>MIB category — regulatory flag</h2>
          ${barChart(d.mib_counts.map((c) => [c.v, c.c]))}
          <p class="footnote">Two values, held separately from genre. It answers a licensing question, not a planning one.</p>
        </div>
      </div>
      <div class="card">
        <h2>BARC classification rules, replicated</h2>
        <p class="sub">So that channels outside the rated universe are classified on the same basis as channels inside it.</p>
        <dl class="kv">
          ${Object.entries(d.rules).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
        </dl>
      </div>
      <div class="card">
        <h2>BARC broad genres (analytical layer)</h2>
        <p>${d.barc.map((g) => `<span class="pill muted">${esc(g)}</span>`).join(' ')}</p>
        <div class="note">Held as a schema now and populated in Stage 4, under each tenant's own BARC licence. The platform holds no central BARC corpus.</div>
      </div>`;
  },

  async languages() {
    const d = await api('/api/languages');
    const catchallTotal = d.catchalls.reduce((a, b) => a + b.c, 0);
    return `
      <div>
        <h1>Languages</h1>
        <p class="sub">The register carries ${num(d.raw_variants)} distinct free-text language strings — including the
        ministry's own persistent misspelling, "All Indian Scheduled langauge". Language is multi-valued, so it is
        stored as rows rather than a column, and a blanket permission string is recorded as a catch-all rather than
        counted as a language.</p>
      </div>
      <div class="grid k2">
        <div class="card">
          <h2>Resolved languages</h2>
          ${barChart(d.counts.slice(0, 20).map((c) => [c.label, c.c]))}
        </div>
        <div class="card">
          <h2>Catch-alls, not languages</h2>
          ${barChart(d.catchalls.map((c) => [c.v.replace(/_/g, ' '), c.c]))}
          <div class="note">${num(catchallTotal)} channels carry a blanket permission string. Counting these as languages would claim a channel broadcasts in Santali because a licence said "all scheduled languages".</div>
        </div>
      </div>`;
  },

  async carriage() {
    const d = await api('/api/carriage');
    return `
      <div>
        <h1>Carriage composite</h1>
        <p class="sub">There is no public channel-level distribution dataset in India, so carriage is a composite
        proxy built from Free Dish slot, TRAI pay/FTA status, bouquet membership and MRP. It ranks channels against
        each other. It is not a subscriber count, and the scope gate blocks it from any external artefact because it
        is a derived figure.</p>
      </div>
      <div class="grid k4">
        ${Object.entries(d.distribution).map(([k, v]) => `<div class="card stat"><div class="n">${num(v)}</div><div class="l">${esc(k)}</div></div>`).join('')}
      </div>
      <div class="card">
        <h2>Highest-scoring channels</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Channel</th><th>Genre</th><th>Band</th><th class="num">Score</th><th>Contributing signals</th></tr></thead>
            <tbody>
              ${d.rows.filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 60).map((r) => `
                <tr class="clickable" data-id="${r.channel_id}">
                  <td><strong>${esc(r.name)}</strong></td>
                  <td>${esc(r.genre || '—')}</td>
                  <td>${bandPill(r.band)}</td>
                  <td class="num">${r.score}</td>
                  <td class="footnote">${r.parts.map((p) => esc(p.signal + ' ' + p.value + ' (+' + p.points + ')')).join(' · ')}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  },

  async d1() {
    const d = await api('/api/d1');
    return `
      <div>
        <h1>D-1 schedule capture</h1>
        <p class="sub">Yesterday's schedule is observed fact and is available daily. Accumulating it produces a
        complete week in seven days and the Fixed Point Chart in thirteen weeks, at no additional collection cost.
        Titles and times only: synopses, cast and artwork are original expression and are sourced separately.</p>
      </div>
      <div class="grid k4">
        <div class="card stat"><div class="n">${d.days_with_data}</div><div class="l">days captured</div></div>
        <div class="card stat"><div class="n">${d.week_complete ? 'Yes' : 'No'}</div><div class="l">complete week held</div><div class="asof">seven days is the minimum useful unit</div></div>
        <div class="card stat"><div class="n">${d.fpc_ready ? 'Yes' : 'No'}</div><div class="l">Fixed Point Chart ready</div><div class="asof">needs 91 days (thirteen weeks)</div></div>
        <div class="card stat"><div class="n">${Math.max(0, 91 - d.days_with_data)}</div><div class="l">days still to accumulate</div></div>
      </div>
      <div class="card">
        <h2>Capture log</h2>
        <p class="sub">A gap is recorded, not inferred. A missing day appears here with a reason rather than as an absence of rows that reads like a quiet night.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th class="num">Channels</th><th class="num">Airings</th><th>Platforms</th></tr></thead>
            <tbody>
              ${d.days.length ? d.days.map((x) => `
                <tr><td class="mono">${esc(x.air_date)}</td><td class="num">${num(x.channels)}</td>
                <td class="num">${num(x.airings)}</td><td class="footnote">${esc(String(x.statuses || '').split(',').join(' · '))}</td></tr>`).join('')
                : '<tr><td colspan="4" class="sub">Nothing captured yet. Use “Capture D-1”.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  },

  async reconciliation() {
    const d = await api('/api/reconciliation');
    return `
      <div>
        <h1>Verification gate</h1>
        <p class="sub">Stage 1's exit criterion is not that the ingest ran. It is that every discrepancy between
        sources is explained rather than smoothed. A check that comes back unexplained is the product working: it is
        the platform telling you what it does not know.</p>
      </div>
      ${d.unexplained > 0
        ? `<div class="note warn">${d.unexplained} of ${d.checks.length} checks are unexplained.</div>`
        : `<div class="note ok">All ${d.checks.length} checks are explained.</div>`}
      <div class="grid">
        ${d.checks.map((c) => `
          <div class="card">
            <h2>${esc(c.check_key)} ${verdictPill(c.verdict)}</h2>
            <dl class="kv">
              <dt>${esc(c.left_src)}</dt><dd class="mono">${esc(c.left_value)}</dd>
              <dt>${esc(c.right_src)}</dt><dd class="mono">${esc(c.right_value)}</dd>
              ${c.delta != null ? `<dt>delta</dt><dd class="mono">${esc(c.delta)}</dd>` : ''}
            </dl>
            <p class="sub" style="margin-top:10px">${esc(c.explanation)}</p>
          </div>`).join('')}
      </div>`;
  },

  async sources() {
    const [srcs, snaps] = await Promise.all([api('/api/sources'), api('/api/snapshots')]);
    return `
      <div>
        <h1>Sources and provenance</h1>
        <p class="sub">Every ingested row names the snapshot it came from. Provenance is a foreign key, not a comment,
        because an auditor's job is to reproduce a number and a cell that cannot say where it came from cannot be
        reproduced.</p>
      </div>
      <div class="card">
        <h2>Source register</h2>
        ${sourceTable(srcs, true)}
      </div>
      <div class="card">
        <h2>Snapshot history</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Source</th><th>Fetched</th><th>As on</th><th>Status</th><th class="num">Rows</th><th class="num">Bytes</th><th>SHA-256</th><th>Note</th></tr></thead>
            <tbody>
              ${snaps.map((s) => `
                <tr>
                  <td class="mono">${esc(s.source_key)}</td>
                  <td class="mono">${esc(String(s.fetched_at).slice(0, 19).replace('T', ' '))}</td>
                  <td class="mono">${esc(s.as_on || '—')}</td>
                  <td>${statusPill(s.status)}</td>
                  <td class="num">${num(s.row_count)}</td>
                  <td class="num">${s.bytes ? (s.bytes / 1048576).toFixed(1) + ' MB' : '—'}</td>
                  <td class="mono">${esc((s.sha256 || '').slice(0, 12) || '—')}</td>
                  <td class="footnote">${esc(s.note || '')}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  },

  async guardrails() {
    const d = await api('/api/guardrails');
    return `
      <div>
        <h1>Guardrails</h1>
        <p class="sub">"The policy engine blocks derived figures from external artefacts" is a claim, and a claim you
        cannot watch fire is a claim you do not have. Each guard below is run against live data every time this page
        loads, and reports what it actually did.</p>
      </div>
      ${d.all_firing
        ? '<div class="note ok">All guards fired. Nothing here is theoretical.</div>'
        : '<div class="note danger">A guard did not fire. That is a defect, not a configuration choice.</div>'}
      <div class="grid">
        ${d.guards.map((g) => `
          <div class="card">
            <h2>${esc(g.guard)} ${g.fired ? '<span class="pill ok">blocked</span>' : '<span class="pill danger">did not fire</span>'}</h2>
            ${g.code ? `<p><code>${esc(g.code)}</code>${g.rule ? ` · <code>${esc(g.rule)}</code>` : ''}</p>` : ''}
            <p class="sub">${esc(g.detail)}</p>
          </div>`).join('')}
      </div>
      <p class="footnote">Checked ${esc(d.checked_at)}</p>`;
  },
};

// --- fragments -------------------------------------------------------------

function statCard(label, n, cell, note) {
  return `<div class="card stat">
    <div class="n">${num(n)}</div>
    <div class="l">${esc(label)}</div>
    ${cell ? `<div class="asof">${esc(cell.provenance.source_name)} · ${esc(cell.as_of_label)}${cell.provenance.stale ? ' · STALE' : ''}</div>` : ''}
    ${note ? `<div class="asof">${esc(note)}</div>` : ''}
  </div>`;
}

function barChart(rows, forceMax) {
  const max = forceMax || Math.max(1, ...rows.map((r) => r[1]));
  return `<div class="bars">${rows.map(([label, v]) => `
    <div class="bar-row">
      <div>${esc(label)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round((v / max) * 100)}%"></div></div>
      <div class="v">${num(v)}</div>
    </div>`).join('')}</div>`;
}

function sourceTable(rows, full) {
  return `<div class="table-wrap"><table>
    <thead><tr><th>Source</th><th>Class</th><th>Licence</th><th>As on</th><th>Status</th>${full ? '<th class="num">Rows</th>' : ''}<th>Note</th></tr></thead>
    <tbody>${rows.map((s) => `
      <tr>
        <td><strong>${esc(s.name)}</strong><div class="footnote mono">${esc(s.key)}</div></td>
        <td>${esc(s.class)}</td>
        <td>${licencePill(s.licence_class)}</td>
        <td class="mono">${esc(s.as_on || (s.fetched_at ? String(s.fetched_at).slice(0, 10) : '—'))}${ageLabel(s.as_on)}</td>
        <td>${s.status ? statusPill(s.status) : '<span class="pill muted">never fetched</span>'}</td>
        ${full ? `<td class="num">${num(s.row_count)}</td>` : ''}
        <td class="footnote">${esc(s.note || '')}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

function ageLabel(asOn) {
  if (!asOn) return '';
  const days = Math.round((Date.now() - Date.parse(asOn)) / 86400000);
  if (!Number.isFinite(days)) return '';
  const cls = days > 365 ? 'danger' : days > 120 ? 'warn' : 'muted';
  return ` <span class="pill ${cls}">${days}d</span>`;
}

function licencePill(l) {
  // Licence class is the field that decides whether something may ever leave the
  // building, so it gets a colour rather than being buried in a tooltip.
  const map = { public: 'ok', platform_terms: 'warn', licensed: 'info', tenant_vault: 'danger' };
  const label = { public: 'public', platform_terms: 'platform terms', licensed: 'licensed', tenant_vault: 'tenant vault' };
  return `<span class="pill ${map[l] || 'muted'}">${esc(label[l] || l || '—')}</span>`;
}

function statusPill(s) {
  const map = { permitted: 'ok', ok: 'ok', cancelled: 'muted', unverified: 'warn', partial: 'warn', failed: 'danger', skipped: 'muted' };
  return `<span class="pill ${map[s] || 'muted'}">${esc(s)}</span>`;
}
function verdictPill(v) {
  const map = { explained: 'ok', unexplained: 'warn', informational: 'info' };
  return `<span class="pill ${map[v] || 'muted'}">${esc(v)}</span>`;
}
function coveragePill(c) {
  const map = { direct: 'ok', dominant: 'info', shared: 'warn', sales_region: 'warn', not_reported: 'muted' };
  return `<span class="pill ${map[c] || 'muted'}">${esc(String(c).replace('_', ' '))}</span>`;
}
function bandPill(b) {
  const map = { high: 'ok', medium: 'info', low: 'muted', unknown: 'muted', none: 'danger' };
  return `<span class="pill ${map[b] || 'muted'}">${esc(b)}</span>`;
}
function pager(d) {
  const from = d.offset + 1, to = Math.min(d.offset + d.limit, d.total);
  return `<div class="filters" style="margin:12px 0 0">
    <button class="btn" id="prev" ${d.offset === 0 ? 'disabled' : ''}>Previous</button>
    <span class="sub">${num(from)}–${num(to)} of ${num(d.total)}</span>
    <button class="btn" id="next" ${to >= d.total ? 'disabled' : ''}>Next</button>
  </div>`;
}

// --- drawers ---------------------------------------------------------------

async function openChannel(id) {
  const d = await api('/api/channels/' + id);
  const c = d.channel;
  drawerBody.innerHTML = `
    <h1>${esc(c.canonical_name)}</h1>
    <p class="sub">${esc(c.broadcaster || 'broadcaster unresolved')}${c.cin ? ` · <code>${esc(c.cin)}</code>` : ''}</p>
    <div class="card" style="margin-top:14px">
      <h2>Record</h2>
      <dl class="kv">
        <dt>Status</dt><dd>${statusPill(c.status)}${c.cancelled_on ? ` cancelled ${esc(c.cancelled_on)} — ${esc(c.cancel_reason || '')}` : ''}</dd>
        <dt>MIB category</dt><dd>${esc(c.mib_category || '—')} <span class="pill muted">regulatory flag</span></dd>
        <dt>TRAI genre</dt><dd>${esc(c.trai_genre || '—')} <span class="pill info">canonical</span></dd>
        <dt>BARC genre</dt><dd><span class="pill muted">requires a tenant licence (Stage 4)</span></dd>
        <dt>Pay / FTA</dt><dd>${esc(c.pay_fta || 'unclassified')}${c.mrp != null ? ` · ₹${c.mrp}` : ''}${c.sd_hd ? ` · ${esc(c.sd_hd)}` : ''}</dd>
        <dt>Satellite</dt><dd>${esc(c.satellite || '—')} ${c.satellite_type ? `(${esc(c.satellite_type)})` : ''}</dd>
        <dt>Permission</dt><dd>${esc(c.permission_type || '—')}</dd>
        <dt>First / last seen</dt><dd class="mono">${esc(c.first_seen)} → ${esc(c.last_seen)}</dd>
      </dl>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Names by source</h2>
      <div class="table-wrap"><table><thead><tr><th>Source</th><th>Name as written</th><th>As on</th></tr></thead>
      <tbody>${d.names.map((n) => `<tr><td class="mono">${esc(n.source_key)}</td><td>${esc(n.name_raw)}</td><td class="mono">${esc(n.as_on || String(n.fetched_at || '').slice(0, 10))}</td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Languages</h2>
      ${d.languages.length ? d.languages.map((l) => l.is_catchall
        ? `<div><span class="pill warn">catch-all</span> ${esc(l.name)} <span class="footnote">(${esc(l.catchall_kind)}) — a blanket permission, not a language</span></div>`
        : `<div><span class="pill ok">${esc(l.iso639_3)}</span> ${esc(l.name)}</div>`).join('') : '<p class="sub">none recorded</p>'}
      ${c.lang_raw ? `<p class="footnote">as written: ${esc(c.lang_raw)}</p>` : ''}
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Carriage</h2>
      ${d.carriage ? `<p>${bandPill(d.carriage.band)} score ${d.carriage.score}</p>
        <ul class="sub">${d.carriage.parts.map((p) => `<li>${esc(p.signal)}: ${esc(p.value)} (+${p.points})</li>`).join('')}</ul>
        <div class="note">${esc(d.carriage.basis)}</div>` : '<p class="sub">not scored</p>'}
      ${d.bouquets.length ? `<h2 style="margin-top:14px">Bouquets (${d.bouquets.length})</h2>
        <div class="table-wrap"><table><thead><tr><th>Broadcaster</th><th>Bouquet</th><th class="num">Bouquet MRP</th><th class="num">À la carte</th></tr></thead>
        <tbody>${d.bouquets.map((b) => `<tr><td>${esc(b.broadcaster)}</td><td>${esc(b.name)}</td><td class="num">${b.mrp != null ? '₹' + b.mrp : '—'}</td><td class="num">${b.alacarte_mrp != null ? '₹' + b.alacarte_mrp : '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>
    ${d.airings.length ? `<div class="card" style="margin-top:14px">
      <h2>Observed airings (titles and times only)</h2>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Start</th><th>Title</th></tr></thead>
      <tbody>${d.airings.map((a) => `<tr><td class="mono">${esc(a.air_date)}</td><td class="mono">${new Date(a.start_ts * 1000).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</td><td>${esc(a.title_raw)}</td></tr>`).join('')}</tbody></table></div>
      <p class="footnote">Synopses, cast and artwork are original expression and are deliberately not captured from this source.</p>
    </div>` : ''}`;
  drawer.hidden = false;
}

async function openState(code) {
  const d = await api('/api/geography/' + code);
  drawerBody.innerHTML = `
    <h1>${esc(d.state)}</h1>
    <p class="sub">${coveragePill(d.coverage_class)} ${esc(d.label)}</p>
    ${d.note ? `<div class="note warn">${esc(d.note)}</div>` : ''}
    <div class="card" style="margin-top:14px">
      <h2>Currency</h2>
      <div class="note">${esc(d.currency.reason)}</div>
      ${d.co_members.length ? `<p class="sub" style="margin-top:10px">Any figure shown for the ${esc(d.market)} market also covers ${esc(d.co_members.join(', '))}. It is the cluster's number, not this state's, and it may not be apportioned.</p>` : ''}
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Registered MSOs (${num(d.msos)})</h2>
      ${d.mso_sample.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Registration</th><th>Valid to</th></tr></thead>
      <tbody>${d.mso_sample.map((m) => `<tr><td>${esc(m.name)}</td><td>${esc(m.entity_type || '—')}</td><td class="mono">${esc(m.registration_no || '—')}</td><td class="mono">${esc(m.valid_upto || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sub">none recorded</p>'}
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Channel data</h2>
      <div class="note">${esc(d.commons_note || '')}</div>
    </div>`;
  drawer.hidden = false;
}

// --- render ----------------------------------------------------------------

async function render() {
  el.innerHTML = '<div class="loading">Loading…</div>';
  try {
    el.innerHTML = await VIEWS[state.view]();
  } catch (e) {
    el.innerHTML = `<div class="note danger">${esc(e.message)}</div>`;
    return;
  }
  el.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openChannel(tr.dataset.id)));
  el.querySelectorAll('tr[data-state]').forEach((tr) => tr.addEventListener('click', () => openState(tr.dataset.state)));

  const bind = (id, key, ev) => {
    const n = document.getElementById(id);
    if (!n) return;
    n.addEventListener(ev, () => {
      const v = n.value.trim();
      if (v) state.channelParams[key] = v; else delete state.channelParams[key];
      state.channelParams.offset = 0;
      render();
    });
  };
  bind('q', 'q', 'change');
  bind('status', 'status', 'change');
  bind('genre', 'genre', 'change');
  bind('lang', 'lang', 'change');
  bind('pay_fta', 'pay_fta', 'change');
  if (typeof afterRender === 'function') afterRender(state.view);
  const prev = document.getElementById('prev'), next = document.getElementById('next');
  if (prev) prev.addEventListener('click', () => { state.channelParams.offset = Math.max(0, (state.channelParams.offset || 0) - state.channelParams.limit); render(); });
  if (next) next.addEventListener('click', () => { state.channelParams.offset = (state.channelParams.offset || 0) + state.channelParams.limit; render(); });
}

render();
pollJob();
