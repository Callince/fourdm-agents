// Accuracy invariants over a FINISHED run. Every check is a property that must
// hold whatever the data — each one is a bug class that once reached a report
// unnoticed (variant double counting, Search Console averages scored as
// organic, sparse snapshots standing in for a recent period B, …).
//
// check(stages) is pure: it takes the stage JSON exactly as
// GET /api/runs/:id/stage/<name> returns it. The server calls it in-process;
// from a shell use the CLI, which reads the RUNNING server's API and never
// opens data/seoaudit.sqlite (a second sqlite process unlinks the live WAL):
//   node lib/validate.js 6 [http://127.0.0.1:5010]
const STAGES = ['rankings', 'keywords', 'portfolio', 'strategy', 'dashboard'];
const LIVE_DAYS = 14;
const EXCLUDED = ['branded', 'competitor_brand', 'other_brand', 'offcategory', 'offtopic'];

const series = r => r && Array.isArray(r.monthly) && r.monthly.length >= 12
  ? [...r.monthly].sort((a, b) => (a.y - b.y) || (a.m - b.m)).slice(-12).map(m => m.v).join(',') : null;
// A Google Ads close-variant group: the same volume AND the same 12-month
// series. A flat series on a tiny volume (10,10,10…) is too weak a signature.
const variantSig = (volume, r) => {
  const s = series(r);
  if (!s || !(volume >= 50) || new Set(s.split(',')).size < 3) return null;
  return `${volume}|${s}`;
};
function dupGroups(keywords, volOf, rowOf) {
  const by = new Map();
  for (const k of keywords) { const sg = variantSig(volOf(k), rowOf(k)); if (sg) (by.get(sg) || by.set(sg, []).get(sg)).push(k); }
  return [...by.values()].filter(g => g.length > 1);
}
// One measurement method per source string: "dfs:serp(mobile, 6 cities)" →
// "dfs:serp", "dfs:historical@2026-07-14" → "dfs:historical", "gsc avg …" → "gsc".
const methodOf = s => {
  s = String(s || '');
  if (/^(no data|not measured)$/.test(s)) return null;
  if (/^gsc/.test(s)) return 'gsc';
  if (/^not in top 20/.test(s)) return 'serp';
  if (/historical/.test(s)) return 'serp-snapshot';
  return 'serp';
};
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);

function check(st, { run } = {}) {
  const rk = st.rankings || {}, kw = st.keywords || {}, pf = st.portfolio || {}, sg = st.strategy || {}, db = st.dashboard || {};
  const out = [];
  const add = (id, title, ok, detail, extra = {}) => out.push({ id, title, ok: ok === null ? null : !!ok, detail, ...extra });
  const uRows = kw.rows || [];
  const uBy = new Map();
  for (const r of uRows) { uBy.set(r.keyword, r); for (const v of r.variants || []) if (!uBy.has(v)) uBy.set(v, r); }
  const tracked = rk.tracked || [];
  const domain = db.domain || (run && run.brief && run.brief.domain) || '';

  /* 1. close variants counted once ------------------------------------------------ */
  {
    const tg = dupGroups(tracked, k => (uBy.get(k) || {}).volume, k => uBy.get(k));
    const ranked = ((pf.ranked || {}).rows || []);
    const rv = new Map(ranked.map(r => [r.keyword, r.volume]));
    const pgAll = dupGroups(ranked.map(r => r.keyword), k => rv.get(k), k => uBy.get(k));
    // Two ranked rows that are the brand vs a competitor's name never share a group.
    const pg = pgAll.filter(g => new Set(g.map(k => { const r = ranked.find(x => x.keyword === k); return r ? r.narrative : ''; })).size === 1);
    const ex = [...tg, ...pg].slice(0, 5).map(g => g.join(' = ')).join('; ');
    add('variants.once', 'Close-variant groups counted once (same volume + 12-month series)', !tg.length && !pg.length,
      tg.length || pg.length ? `${tg.length} duplicate group(s) in the tracked set, ${pg.length} in the portfolio ranked rows: ${ex}` : `${tracked.length} tracked, ${ranked.length} ranked rows — no duplicate group`,
      { examples: [...tg, ...pg].slice(0, 20) });
  }

  /* 2. SOV per period ≤ 100 --------------------------------------------------------- */
  {
    const narr = (rk.sovRows || []).filter(x => x.cluster === '__narrative__');
    const bad = [];
    for (const p of [...new Set(narr.map(x => x.period))]) {
      const rows = narr.filter(x => x.period === p);
      const share = rows.reduce((s, x) => s + (x.share || 0), 0), sov = rows.reduce((s, x) => s + (x.sov || 0), 0);
      if (share > 100.05) bad.push(`${p}: shares sum to ${share.toFixed(2)}%`);
      if (sov > 100.05) bad.push(`${p}: SOVs sum to ${sov.toFixed(2)}%`);
      for (const x of rows) if (x.sov != null && (x.sov < 0 || x.sov > 100)) bad.push(`${p} ${x.domain} SOV ${x.sov}%`);
    }
    for (const n of ((pf.narratives || {}).rows || [])) {
      const t = Object.values(n.sov || {}).reduce((s, v) => s + (v || 0), 0);
      if (t > 100.05) bad.push(`narrative "${n.narrative}": SOVs sum to ${t.toFixed(2)}%`);
    }
    add('sov.le100', 'Share of voice per period ≤ 100%', !bad.length, bad.length ? bad.slice(0, 6).join('; ') : `${narr.length} narrative SOV rows + ${((pf.narratives || {}).rows || []).length} portfolio narratives within 0–100%`);
  }

  /* 3. Search Console clicks ≤ impressions ------------------------------------------ */
  {
    const bad = [];
    for (const [p, g] of Object.entries(db.gsc || {})) if (g && g.totals && g.totals.clicks > g.totals.impressions) bad.push(`${p} totals ${g.totals.clicks} > ${g.totals.impressions}`);
    for (const [p, a] of Object.entries(rk.brandActual || {})) if (a && a.clicks > a.impressions) bad.push(`brandActual ${p}: ${a.clicks} clicks > ${a.impressions} impressions`);
    for (const r of ((pf.ranked || {}).rows || [])) if (r.gsc && r.gsc.clicks > r.gsc.impressions) bad.push(`"${r.keyword}": ${r.gsc.clicks} > ${r.gsc.impressions}`);
    add('gsc.clicks_le_impr', 'Search Console clicks ≤ impressions', !bad.length, bad.length ? `${bad.length} violation(s): ${bad.slice(0, 5).join('; ')}` : 'totals, brand actuals and every ranked row hold');
  }

  /* 4. tracked set is contestable, on-topic demand ------------------------------------- */
  {
    const bad = tracked.map(k => { const r = uBy.get(k); const f = r ? EXCLUDED.filter(x => r[x]) : []; return f.length ? `"${k}" (${f.join(', ')})` : null; }).filter(Boolean);
    add('tracked.clean', 'Tracked set has no brand / competitor / other-brand / off-category / off-topic keywords', !bad.length, bad.length ? `${bad.length}: ${bad.slice(0, 8).join(', ')}` : `${tracked.length} tracked keywords, none excluded`);
  }

  /* 5. opportunities: non-negative gain, target better than current ------------------ */
  {
    const bad = [];
    const rows = [...((pf.opportunities || {}).rows || []).map(o => ['portfolio', o]), ...(sg.portfolio || []).map(o => ['strategy', o])];
    for (const [src, o] of rows) {
      if (!(o.gain_clicks >= 0)) bad.push(`${src} "${o.keyword}": gain ${o.gain_clicks}`);
      if (o.target == null || (o.current != null && !(o.target < o.current))) bad.push(`${src} "${o.keyword}": target ${o.target} vs current ${o.current}`);
    }
    add('opps.sane', 'Every opportunity has gain ≥ 0 and a target better than current', !bad.length, bad.length ? `${bad.length}: ${bad.slice(0, 6).join('; ')}` : `${rows.length} opportunities checked`);
  }

  /* 6. narrative SOV: one method for every domain ---------------------------------- */
  {
    const bad = [];
    for (const p of [...new Set((rk.rows || []).map(r => r.period))]) {
      const by = new Map();
      for (const r of rk.rows.filter(x => x.period === p)) { const m = methodOf(r.source); (by.get(r.keyword) || by.set(r.keyword, new Map()).get(r.keyword)).set(r.domain, m); }
      let mixed = 0; const ex = [];
      for (const [k, m] of by) {
        const ms = [...m.values()];
        const set = new Set(ms.filter(Boolean));
        // Mixed: two methods, or one domain measured while another is "no data"
        // on the same keyword (that keyword stays in the denominator for all).
        if (set.size > 1 || (set.size === 1 && ms.some(x => x == null))) { mixed++; if (ex.length < 4) ex.push(`"${k}" ${[...m].slice(0, 3).map(([d, x]) => `${d.split('.')[0]}:${x || 'none'}`).join(',')}`); }
      }
      if (mixed) bad.push(`period ${p}: ${mixed} keyword(s) measured by different methods across domains (${ex.join('; ')})`);
    }
    const nm = (pf.narratives || {}).method;
    add('sov.one_method', 'Narrative SOV uses one method for every domain', !bad.length, bad.length ? bad.join(' · ') : `rankings: one method per keyword per period; portfolio narratives: ${nm || '—'}`);
  }

  /* 7. click calibration factor ---------------------------------------------------- */
  {
    const f = (sg.clickCalib || {}).factor, pc = pf.calib;
    const ok = f == null ? null : f >= 0.01 && f <= 1 && (pc == null || (pc >= 0.01 && pc <= 1));
    add('calib.range', 'Click calibration factor within 0.01–1', ok, f == null ? 'not calibrated (no Search Console clicks on the tracked set)' : `strategy ×${f} (${sg.clickCalib.actual} actual ÷ ${sg.clickCalib.modelled} modelled) · portfolio ×${pc}`);
  }

  /* 8. live-check coverage --------------------------------------------------------- */
  {
    const lv = pf.live || {}, cB = (rk.coverage || {}).B || {};
    const parts = [], bad = [];
    if (lv.requested) { const pct = Math.round(1000 * lv.checked / lv.requested) / 10; parts.push(`portfolio live ${lv.checked}/${lv.requested} (${pct}%)`); if (lv.checked < 0.9 * lv.requested) bad.push('portfolio'); }
    if (cB.of) { const pct = Math.round(1000 * cB.serp / cB.of) / 10; parts.push(`tracked SERPs ${cB.serp}/${cB.of} (${pct}%)`); if (cB.serp < 0.9 * cB.of) bad.push('tracked'); }
    add('live.coverage', 'Live-check coverage ≥ 90% of requested', parts.length ? !bad.length : null, parts.join(' · ') || 'no live checks recorded');
  }

  /* 9. a recent period B is measured live ------------------------------------------ */
  {
    const pers = db.periods || [];
    const B = pers.find(p => p.key === 'B');
    const ref = (run && (run.started_at || run.created_at)) || null;
    if (!B || !ref) add('periodB.live', `Period B marked live when it ended ≤ ${LIVE_DAYS} days ago`, null, 'no period B / run date');
    else {
      const ago = daysBetween(B.to, ref.slice(0, 10));
      const should = ago <= LIVE_DAYS;
      const bRows = (rk.rows || []).filter(r => r.period === 'B' && methodOf(r.source));
      const snap = bRows.filter(r => methodOf(r.source) === 'serp-snapshot').length;
      const ok = should ? B.live === true && snap === 0 : true;
      add('periodB.live', `Period B marked live when it ended ≤ ${LIVE_DAYS} days ago`, ok,
        `B ended ${B.to}, ${ago} day(s) before the run · marked ${B.live ? 'live' : 'historical'}${should ? ` · ${snap} of ${bRows.length} B rows from snapshots` : ''}`);
    }
  }
  const failed = out.filter(c => c.ok === false);
  return { ok: !failed.length, passed: out.filter(c => c.ok === true).length, failed: failed.length, skipped: out.filter(c => c.ok == null).length, checks: out };
}

// Reads a run through the running server's HTTP API (never the sqlite file).
async function fromApi(id, base = 'http://127.0.0.1:5010') {
  const get = async p => { const r = await fetch(`${base}${p}`); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); };
  const st = {};
  for (const s of STAGES) st[s] = await get(`/api/runs/${id}/stage/${s}`);
  const { run } = await get(`/api/runs/${id}`);
  return check(st, { run });
}

module.exports = { check, fromApi, STAGES, methodOf, variantSig };

if (require.main === module) {
  const [id, base] = process.argv.slice(2);
  fromApi(Number(id), base).then(r => {
    for (const c of r.checks) console.log(`${c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : 'SKIP'}  ${c.title}\n      ${c.detail}`);
    console.log(`\n${r.passed} passed · ${r.failed} failed · ${r.skipped} skipped`);
    process.exit(r.ok ? 0 : 1);
  }).catch(e => { console.error(e.message); process.exit(2); });
}
