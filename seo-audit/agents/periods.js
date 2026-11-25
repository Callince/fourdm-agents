// Time windows — the thing that makes this an AUDIT rather than a snapshot.
//
// Every other app in this family answers "what should we do next?". This one
// answers "what happened between these two dates, and how does it compare with
// the period before?". That difference lives here:
//
//   • windowsFor()      turns the four date fields on the brief into concrete,
//                       validated ranges, and says whether a comparison was asked
//                       for at all.
//   • periodBlock()     renders those windows as the hard temporal constraint
//                       every agent prompt is bound by.
//   • gatherPeriods()   pulls the HISTORICAL figures for each window — Ahrefs
//                       metric history, DataForSEO historical rank overviews,
//                       Search Console for the exact range — and lays the two
//                       periods side by side with the delta already computed.
//
// The deltas are computed in code, not asked of a model. A model handed two
// tables will occasionally subtract them wrongly and then reason confidently
// from the wrong number; arithmetic is not what it is for. So the movement
// column arrives already correct, and the model's job is to explain it.
const data = require('./data');
const { mapLimit, LIMITS, singleFlight } = require('./pool');
const { db, getSetting } = require('../db');

const hostOf = data.hostOf;
const MAX_DOMAINS = 5;

// ---- date helpers ------------------------------------------------------------
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const todayISO = () => iso(new Date());
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim());
const isMonth = s => /^\d{4}-\d{2}$/.test(String(s || '').trim());
const isYear = s => /^\d{4}$/.test(String(s || '').trim());

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

// The last day of a given year/month (1-based month).
const endOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// "2026-03" → { from:'2026-03-01', to:'2026-03-31', label:'March 2026' }
// "2025"    → { from:'2025-01-01', to:'2025-12-31', label:'2025' }
function expandPeriod(value, basis) {
  const v = String(value || '').trim();
  if (!v) return null;
  if (isMonth(v) || (basis === 'month' && /^\d{4}-\d{1,2}$/.test(v))) {
    const [y, m] = v.split('-').map(Number);
    if (!y || !m || m < 1 || m > 12) return null;
    return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(endOfMonth(y, m))}`, label: `${MONTHS[m - 1]} ${y}` };
  }
  if (isYear(v)) return { from: `${v}-01-01`, to: `${v}-12-31`, label: v };
  // A full date was typed where a month was expected — treat it as that month.
  if (isDate(v)) {
    const [y, m] = v.split('-').map(Number);
    return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(endOfMonth(y, m))}`, label: `${MONTHS[m - 1]} ${y}` };
  }
  return null;
}

const readable = s => {
  if (!isDate(s)) return s || '';
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const spanDays = (from, to) =>
  Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1);

/* Resolve every window this brief implies.

   Returns:
     { auditType, comparative, audit, previous, current, basis, problems[] }

   `problems` is deliberately part of the return rather than thrown: a brief with
   a reversed date range must still run — the audit is simply told, in the prompt,
   that the range was reversed and what was assumed. An audit that refuses to
   start because a date was typed backwards helps nobody. */
function windowsFor(project) {
  const p = project || {};
  const basis = (p.compare_basis || 'month').toLowerCase() === 'year' ? 'year' : 'month';
  const type = ['point_in_time', 'comparative', 'both'].includes(p.audit_type) ? p.audit_type : 'point_in_time';
  const problems = [];

  let from = String(p.audit_start || '').trim();
  let to = String(p.audit_end || '').trim();
  if (from && !isDate(from)) { problems.push(`Audit start "${from}" is not a YYYY-MM-DD date and was ignored.`); from = ''; }
  if (to && !isDate(to)) { problems.push(`Audit end "${to}" is not a YYYY-MM-DD date and was ignored.`); to = ''; }
  if (from && to && from > to) {
    problems.push(`The audit range was entered backwards (${readable(from)} → ${readable(to)}); it has been read as ${readable(to)} → ${readable(from)}.`);
    [from, to] = [to, from];
  }
  if (to && to > todayISO()) {
    problems.push(`The audit end date ${readable(to)} is in the future; measurement stops at today (${readable(todayISO())}).`);
    to = todayISO();
  }
  const audit = (from && to)
    ? { from, to, label: `${readable(from)} → ${readable(to)}`, days: spanDays(from, to) }
    : null;
  if (!audit) problems.push('No usable audit date range was supplied — the audit reports the most recent measurable period instead, and says so.');

  const previous = expandPeriod(p.compare_previous, basis);
  const current = expandPeriod(p.compare_current, basis);
  if (p.compare_previous && !previous) problems.push(`Comparison period "${p.compare_previous}" could not be read as a ${basis}.`);
  if (p.compare_current && !current) problems.push(`Comparison period "${p.compare_current}" could not be read as a ${basis}.`);
  if (previous && current && previous.from >= current.from) {
    problems.push(`The "previous" comparison period (${previous.label}) is not earlier than the "current" one (${current.label}) — check which way round they belong.`);
  }

  const wantsComparison = type === 'comparative' || type === 'both';
  const comparative = !!(previous && current);
  if (wantsComparison && !comparative) {
    problems.push('A comparative audit was selected but both comparison periods were not supplied, so only the single-window audit can be produced.');
  }

  return { auditType: type, basis, audit, previous, current, comparative, wantsComparison, problems };
}

/* The temporal contract, written into every prompt.

   This is the single most important constraint in the app. Without it the models
   drift to "the last 12 months" — which is the period they have the most
   material about — and quietly answer a different question from the one the
   client asked. */
function periodBlock(project) {
  const w = windowsFor(project);
  const lines = [];

  lines.push('AUDIT WINDOW (binding — every figure you report must belong to a stated window, and you must name which one):');
  if (w.audit) {
    lines.push(`- Audit period: ${w.audit.label} (${w.audit.days} days). Unless a line explicitly says otherwise, every metric, ranking, backlink, blog and error you report is AS AT or WITHIN this window.`);
  } else {
    lines.push('- Audit period: NOT SUPPLIED. Audit the most recent period the connected data can actually measure, state at the top of your output exactly which dates you used and why, and never present it as the period the client asked for.');
  }

  if (w.comparative) {
    lines.push(`- Audit type: COMPARATIVE (${w.basis}-on-${w.basis}). Two periods are being measured against each other:`);
    lines.push(`    • PREVIOUS: ${w.previous.label} (${w.previous.from} → ${w.previous.to})`);
    lines.push(`    • CURRENT:  ${w.current.label} (${w.current.from} → ${w.current.to})`);
    lines.push('- Every comparative table must carry FOUR columns at minimum: metric · previous · current · movement (absolute and %). Mark improvement GREEN and deterioration RED using the words "GREEN" and "RED" in the cell, since the export is plain text — never rely on colour alone.');
    lines.push('- Attribute every material movement to a cause: an algorithm update in the ledger, a site change, a competitor action, a seasonal pattern in this category, or a measurement artefact. "Traffic fell 18%" with no cause is an unfinished finding.');
    lines.push('- Where a metric cannot be resolved historically for the previous period, say so in the cell as [not measurable historically] and explain the limitation once. Never carry a current-period figure into a previous-period column.');
  } else if (w.wantsComparison) {
    lines.push('- Audit type: a comparison was requested but both periods were not supplied. Produce the single-window audit in full, and state plainly in the opening section that the comparison could not be run and what is needed to run it.');
  } else {
    lines.push('- Audit type: POINT-IN-TIME. One window, audited in depth. Where a trend inside the window is visible in the data (month by month, or start versus end), report it — but do not invent a second period to compare against.');
  }

  if (w.problems.length) {
    lines.push('- Issues found in the dates on the brief, which you must state in your opening section rather than silently work around:');
    for (const pr of w.problems) lines.push(`    • ${pr}`);
  }

  lines.push('- TIME DISCIPLINE: SEO tools report "current" values by default. A current DR, a current backlink count or a live SERP position is NOT a measurement of a past window. Where you use a current value as a proxy for a historical one, label it "current value, used as a proxy" and say what that costs the conclusion.');
  return lines.join('\n');
}

/* ============================================================================
   HISTORICAL DATA — the figures for each window
   ==========================================================================*/

// Ahrefs metric history for a domain: organic traffic, keywords and value over
// time, so a window can be measured rather than assumed.
async function ahrefsMetricsHistory(target, country, from, to) {
  const host = hostOf(target);
  if (!host || !from || !to) return [];
  const j = await data.ahrefsGet('site-explorer/metrics-history', {
    target: host, mode: 'domain', date_from: from, date_to: to,
    country, history_grouping: 'monthly', volume_mode: 'monthly'
  });
  return (j.metrics || j.history || []).map(m => ({
    date: m.date || '',
    orgTraffic: m.org_traffic ?? '',
    orgKeywords: m.org_keywords ?? '',
    orgCostCents: m.org_cost ?? ''
  }));
}

// Domain Rating over time — the authority trend across the window.
async function ahrefsDrHistory(target, from, to) {
  const host = hostOf(target);
  if (!host || !from || !to) return [];
  const j = await data.ahrefsGet('site-explorer/domain-rating-history', {
    target: host, date_from: from, date_to: to, history_grouping: 'monthly'
  });
  return (j.domain_ratings || j.history || []).map(m => ({ date: m.date || '', dr: m.domain_rating ?? '' }));
}

// Referring domains over time — how the backlink profile actually moved.
async function ahrefsRefdomainsHistory(target, from, to) {
  const host = hostOf(target);
  if (!host || !from || !to) return [];
  const j = await data.ahrefsGet('site-explorer/refdomains-history', {
    target: host, date_from: from, date_to: to, history_grouping: 'monthly'
  });
  return (j.refdomains || j.history || []).map(m => ({ date: m.date || '', refdomains: m.refdomains ?? '' }));
}

// DataForSEO historical rank overview — organic keyword counts, position buckets
// and estimated traffic by month, which is the cleanest cross-check on Ahrefs.
async function dfsHistoricalRankOverview(domain, location) {
  const host = hostOf(domain);
  if (!host) return [];
  const r = await data.dfsPost('/v3/dataforseo_labs/google/historical_rank_overview/live', [{
    target: host, location_code: location, language_code: 'en'
  }]);
  const items = (r && r[0] && r[0].items) || [];
  return items.map(i => {
    const org = (i.metrics && i.metrics.organic) || {};
    return {
      // DataForSEO reports a year+month pair rather than a date string.
      month: i.year && i.month ? `${i.year}-${pad(i.month)}` : (i.date || ''),
      keywords: org.count ?? '',
      etv: org.etv != null ? Math.round(org.etv) : '',
      pos1_3: org.pos_1 != null ? (org.pos_1 + (org.pos_2_3 || 0)) : '',
      pos4_10: org.pos_4_10 ?? '',
      pos11_20: org.pos_11_20 ?? ''
    };
  }).filter(m => m.month);
}

// ---- window arithmetic -------------------------------------------------------
const inWindow = (dateStr, w) => {
  if (!w || !dateStr) return false;
  const d = String(dateStr).slice(0, 10);
  return d >= w.from && d <= w.to;
};
// A month key ("2026-03") falls in a window if any day of it does.
const monthInWindow = (m, w) => {
  if (!w || !m) return false;
  return `${m}-01` <= w.to && `${m}-28` >= w.from;
};

const avg = xs => {
  const n = xs.map(Number).filter(v => Number.isFinite(v));
  return n.length ? Math.round(n.reduce((a, b) => a + b, 0) / n.length) : null;
};
const last = xs => {
  const n = xs.map(Number).filter(v => Number.isFinite(v));
  return n.length ? n[n.length - 1] : null;
};

// The movement between two values, computed here so no model has to subtract.
function movement(prev, curr) {
  if (prev == null || curr == null) return { text: '[not measurable]', dir: 'flat' };
  const delta = curr - prev;
  const pct = prev === 0 ? null : (delta / Math.abs(prev)) * 100;
  const dir = delta > 0 ? 'GREEN' : delta < 0 ? 'RED' : 'flat';
  const sign = delta > 0 ? '+' : '';
  return {
    text: `${sign}${delta.toLocaleString()}${pct == null ? '' : ` (${sign}${pct.toFixed(1)}%)`} ${dir}`,
    dir, delta, pct
  };
}

const num = v => (v === 0 || v ? Number(v).toLocaleString() : '—');

/* Assemble the historical block for this brief.

   Best-effort throughout: a connector that is missing or refuses simply does not
   contribute a row, and the block says which sources answered. It is never
   allowed to fail an agent — an audit with fewer historical rows is worth far
   more than no audit. */
/* ---- caching ------------------------------------------------------------------

   The period measurement is IDENTICAL for every agent on a brief: the same
   windows, the same domains, the same Ahrefs and DataForSEO history calls. It
   was being re-fetched by all nineteen of them — dozens of API calls and minutes
   of latency, repeated, for a byte-identical answer, and it burned Ahrefs units
   nineteen times over.

   Now it is computed once per (brief, windows, domains) and reused: in memory
   for the process, in the database so it survives a restart, and through
   single-flight so concurrent agents share one fetch instead of starting
   nineteen. The key includes everything that changes the answer, so editing the
   dates or the competitor set re-measures rather than serving a stale window. */
const PERIOD_VERSION = 'v1';
const memoCache = new Map();

const periodKey = (project) => {
  const w = windowsFor(project);
  const wins = [w.audit, w.previous, w.current].filter(Boolean).map(x => `${x.from}_${x.to}`).join('|');
  const handles = project.competitor_handles && typeof project.competitor_handles === 'object'
    ? Object.keys(project.competitor_handles).sort().join(',') : '';
  return `${PERIOD_VERSION}:${project.id}:${wins}:${hostOf(project.url || '')}:${handles}:${project.geography || ''}`;
};

// The same TTL discipline as the connector snapshot: a historical window does
// not change, but the "current value at window end" parts of it do.
const TTL_HOURS = () => {
  const raw = Number(getSetting('context_ttl_hours'));
  return Number.isFinite(raw) && raw > 0 ? raw : 6;
};

function fromDb(key) {
  try {
    const row = db.prepare(
      `SELECT payload FROM context_cache WHERE cache_key = ? AND created_at > datetime('now', ?)`
    ).get(key, `-${TTL_HOURS()} hours`);
    return row ? JSON.parse(row.payload) : null;
  } catch { return null; }
}
function toDb(key, projectId, result) {
  try {
    db.prepare(
      `INSERT INTO context_cache(cache_key, project_id, payload, created_at)
       VALUES(?, ?, ?, datetime('now'))
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`
    ).run(key, projectId, JSON.stringify(result));
  } catch { /* a cache write must never fail a run */ }
}

async function gatherPeriods(project, progress = () => {}) {
  const key = periodKey(project);
  if (memoCache.has(key)) return memoCache.get(key);
  const stored = fromDb(key);
  if (stored) {
    progress(20, 'Reusing this brief\u2019s period measurements — the window is already measured.');
    memoCache.set(key, stored);
    return stored;
  }
  return singleFlight(`periods:${key}`, async () => {
    const out = await gatherPeriodsUncached(project, progress);
    // Only cache a measurement that actually contains figures. Caching an empty
    // result would freeze a transient connector outage in for six hours.
    if (out && out.text) { memoCache.set(key, out); toDb(key, project.id, out); }
    return out;
  });
}

async function gatherPeriodsUncached(project, progress = () => {}) {
  const w = windowsFor(project);
  if (!w.audit && !w.comparative) return { text: '', sources: [], windows: w };
  if (!data.hasAhrefs() && !data.hasDFS() && !data.hasWindsor()) return { text: '', sources: [], windows: w };

  const sources = [];
  const parts = [];
  const cc = data.iso2For(project.geography);
  const loc = data.locationCode(project.geography);

  // Which domains to measure: the brand first, then every competitor whose
  // domain has been resolved. Names that never resolved are excluded rather than
  // queried as if they were hostnames.
  const handles = (project.competitor_handles && typeof project.competitor_handles === 'object')
    ? project.competitor_handles : {};
  const compDomains = Object.entries(handles)
    .map(([name, h]) => ({ name, host: hostOf((h || {}).website || '') }))
    .filter(c => c.host);
  const targets = [
    ...(project.url ? [{ name: project.brand, host: hostOf(project.url), brand: true }] : []),
    ...compDomains
  ].slice(0, MAX_DOMAINS);
  if (!targets.length) return { text: '', sources: [], windows: w };

  // The full span we need history across — from the earliest window we care
  // about to the latest, so one call per domain covers every window.
  const allWindows = [w.audit, w.previous, w.current].filter(Boolean);
  const spanFrom = allWindows.map(x => x.from).sort()[0];
  const spanTo = allWindows.map(x => x.to).sort().slice(-1)[0];

  progress(12, `Pulling historical SEO metrics for ${targets.length} domain(s) across ${readable(spanFrom)} → ${readable(spanTo)}…`);

  const rows = await mapLimit(targets, LIMITS.domains, async (t) => {
    const out = { ...t, ahrefs: [], dr: [], rd: [], dfs: [] };
    if (data.hasAhrefs()) {
      out.ahrefs = await ahrefsMetricsHistory(t.host, cc, spanFrom, spanTo).catch(() => []);
      out.dr = await ahrefsDrHistory(t.host, spanFrom, spanTo).catch(() => []);
      out.rd = await ahrefsRefdomainsHistory(t.host, spanFrom, spanTo).catch(() => []);
    }
    if (data.hasDFS()) {
      out.dfs = await dfsHistoricalRankOverview(t.host, loc).catch(() => []);
    }
    return out;
  });

  const got = rows.filter(r => r.ahrefs.length || r.dfs.length || r.dr.length);
  if (got.length) sources.push(`Historical metrics (${got.length} domain(s), ${readable(spanFrom)} → ${readable(spanTo)})`);

  // ---- per-window figures, per domain ---------------------------------------
  const windowStats = (r, win) => {
    if (!win) return null;
    const a = r.ahrefs.filter(m => inWindow(m.date, win));
    const d = r.dfs.filter(m => monthInWindow(m.month, win));
    const dr = r.dr.filter(m => inWindow(m.date, win));
    const rd = r.rd.filter(m => inWindow(m.date, win));
    return {
      traffic: avg(a.map(x => x.orgTraffic)),
      keywords: avg(a.map(x => x.orgKeywords)),
      dfsKeywords: avg(d.map(x => x.keywords)),
      dfsEtv: avg(d.map(x => x.etv)),
      top3: avg(d.map(x => x.pos1_3)),
      top10: avg(d.map(x => x.pos4_10)),
      dr: last(dr.map(x => x.dr)),
      refdomains: last(rd.map(x => x.refdomains)),
      months: Math.max(a.length, d.length)
    };
  };

  if (w.audit) {
    const lines = [];
    for (const r of got) {
      const s = windowStats(r, w.audit);
      if (!s || !s.months) continue;
      lines.push(`  - ${r.name} (${r.host})${r.brand ? ' ← THE BRAND' : ''}: ` + [
        s.traffic != null ? `~${num(s.traffic)} est. organic traffic/mo (Ahrefs)` : null,
        s.keywords != null ? `${num(s.keywords)} organic keywords (Ahrefs)` : null,
        s.dfsEtv != null ? `~${num(s.dfsEtv)} est. traffic (DataForSEO)` : null,
        s.dfsKeywords != null ? `${num(s.dfsKeywords)} ranked keywords (DataForSEO)` : null,
        s.top3 != null ? `${num(s.top3)} keywords in positions 1–3` : null,
        s.dr != null ? `DR ${s.dr} at window end` : null,
        s.refdomains != null ? `${num(s.refdomains)} referring domains at window end` : null
      ].filter(Boolean).join(' · '));
    }
    if (lines.length) {
      parts.push(`AUDIT-WINDOW MEASUREMENTS — ${w.audit.label} (monthly values averaged across the window; end-of-window values for DR and referring domains):\n${lines.join('\n')}`);
    }
  }

  // ---- the comparison table, with movement already computed -----------------
  if (w.comparative) {
    const METRICS = [
      ['Est. organic traffic / mo (Ahrefs)', 'traffic'],
      ['Organic keywords (Ahrefs)', 'keywords'],
      ['Ranked keywords (DataForSEO)', 'dfsKeywords'],
      ['Est. traffic value proxy — ETV (DataForSEO)', 'dfsEtv'],
      ['Keywords in positions 1–3', 'top3'],
      ['Keywords in positions 4–10', 'top10'],
      ['Domain Rating (end of period)', 'dr'],
      ['Referring domains (end of period)', 'refdomains']
    ];
    const blocks = [];
    for (const r of got) {
      const prev = windowStats(r, w.previous);
      const curr = windowStats(r, w.current);
      if (!prev || !curr) continue;
      const lines = METRICS.map(([label, key]) => {
        const mv = movement(prev[key], curr[key]);
        return `    ${label}: ${prev[key] == null ? '—' : num(prev[key])} → ${curr[key] == null ? '—' : num(curr[key])}  |  ${mv.text}`;
      });
      blocks.push(`  ${r.name} (${r.host})${r.brand ? ' ← THE BRAND' : ''}\n${lines.join('\n')}`);
    }
    if (blocks.length) {
      parts.push(`PERIOD-ON-PERIOD MOVEMENT — ${w.previous.label} (previous) → ${w.current.label} (current).\n` +
        'The movement column is COMPUTED ARITHMETIC, not an estimate: quote these figures directly, do not recalculate them, and mark GREEN/RED exactly as given.\n' +
        blocks.join('\n\n'));
      sources.push(`Period-on-period movement (${w.previous.label} → ${w.current.label})`);
    }
  }

  // ---- Search Console for the exact windows ---------------------------------
  // This is the only first-party truth in the app, and the only place a real
  // CTR, a real impression count or a real click number can come from.
  if (data.hasWindsor()) {
    progress(24, 'Pulling Search Console for the audit window…');
    const pull = async (win, label) => {
      if (!win) return;
      try {
        const gsc = await data.windsorSearchConsoleRange(win.from, win.to, 25);
        if (gsc.queries.length) {
          parts.push(`GOOGLE SEARCH CONSOLE — ${label} (${win.from} → ${win.to}) · top queries (impressions · clicks · CTR% · avg position):\n` +
            gsc.queries.map(q => `  - ${q.key}: ${num(q.impressions)} · ${num(q.clicks)} · ${q.ctr || '—'}% · pos ${q.position || '—'}`).join('\n'));
          sources.push(`GSC queries — ${label} (${gsc.queries.length})`);
        }
        if (gsc.pages.length) {
          parts.push(`GOOGLE SEARCH CONSOLE — ${label} · top pages (impressions · clicks · CTR% · avg position):\n` +
            gsc.pages.map(q => `  - ${q.key}: ${num(q.impressions)} · ${num(q.clicks)} · ${q.ctr || '—'}% · pos ${q.position || '—'}`).join('\n'));
          sources.push(`GSC pages — ${label} (${gsc.pages.length})`);
        }
      } catch (e) { sources.push(`GSC ${label}: skipped (${e.message})`); }
    };
    await pull(w.audit, 'audit window');
    if (w.comparative) { await pull(w.previous, `previous — ${w.previous.label}`); await pull(w.current, `current — ${w.current.label}`); }
  } else {
    parts.push('GOOGLE SEARCH CONSOLE: not connected for this workspace. Real impressions, clicks, CTR and average position for the audit window are therefore NOT available. Where a deliverable calls for one of those, write [data needed — connect Search Console] rather than substituting a third-party estimate, and use the Ahrefs/DataForSEO estimates only where an estimate is what is being asked for.');
  }

  return { text: parts.join('\n\n'), sources, windows: w };
}

module.exports = {
  windowsFor, periodBlock, gatherPeriods, expandPeriod, movement,
  readable, isDate, isMonth, isYear, todayISO
};
