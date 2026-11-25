// Records a finished run's INPUTS (trimmed to what the pure functions read) and
// its key OUTPUTS as a golden pair for test/golden.test.js. Reads the RUNNING
// server's API — never data/seoaudit.sqlite.
//   node test/fixtures/make-golden.js 6 [http://127.0.0.1:5010]
// Re-record only when a change of numbers is intended, and say why in the commit.
const fs = require('fs');
const path = require('path');

const [id = '6', base = 'http://127.0.0.1:5010'] = process.argv.slice(2);
const get = async p => { const r = await fetch(`${base}${p}`); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); };
const pickKeys = (o, ks) => Object.fromEntries(ks.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

(async () => {
  const st = {};
  for (const s of ['keywords', 'rankings', 'portfolio', 'dashboard', 'collect']) st[s] = await get(`/api/runs/${id}/stage/${s}`);
  const { run } = await get(`/api/runs/${id}`);
  const { keywords: kw, rankings: rk, portfolio: pf, dashboard: db, collect } = st;
  const tracked = rk.tracked;
  const uBy = new Map(kw.rows.map(r => [r.keyword, r]));
  const wanted = new Set(tracked.flatMap(k => [k, ...((uBy.get(k) || {}).variants || [])]));
  const gsc = Object.fromEntries(Object.entries(collect.gsc || {}).map(([p, g]) => [p, g && g.ok
    ? { ok: true, from: g.from, to: g.to, queries: g.queries.filter(q => wanted.has(q.query)).map(q => pickKeys(q, ['query', 'clicks', 'impressions', 'position'])) } : { ok: false }]));
  const domains = [db.domain, ...[...new Set(rk.rows.map(r => r.domain))].filter(d => d !== db.domain)];
  const inputs = {
    run: { id: run.id, brand: run.brief.brand, iso2: 'in', period: run.period, started_at: run.started_at },
    periods: db.periods,                       // as recorded (the live flag depends on the run date)
    domains, curve: rk.curve.curve, tracked_cap: 120,
    universe: kw.rows.map(r => pickKeys(r, ['keyword', 'volume', 'volume_proxy', 'monthly', 'variants', 'cluster', 'tier', 'classes', 'intent', 'branded', 'competitor_brand', 'other_brand', 'offcategory', 'offtopic'])),
    rankRows: rk.rows.map(r => pickKeys(r, ['period', 'keyword', 'domain', 'position', 'source', 'ectr', 'via', 'products'])),
    gsc,
    portfolio: {
      buckets: pf.buckets.map(b => ({ name: b.name, signals: b.signals })),
      ranked: pf.ranked.rows.map(r => ({ ...pickKeys(r, ['keyword', 'branded', 'relevant', 'volume', 'position', 'traffic', 'est_clicks']), gsc: r.gsc ? { clicks: r.gsc.clicks, impressions: r.gsc.impressions } : null }))
    }
  };
  const narr = (rk.sovRows || []).filter(x => x.cluster === '__narrative__');
  const sovBy = p => Object.fromEntries(narr.filter(x => x.period === p).map(x => [x.domain, { sov: x.sov, share: x.share, est_clicks: x.est_clicks, demand: x.demand, keywords: x.keywords }]));
  const ct = rk.competitiveTrend;
  const golden = {
    recorded: new Date().toISOString().slice(0, 10), run: Number(id),
    tracked,
    sov: { A: sovBy('A'), B: sovBy('B') },
    brandActual: Object.fromEntries(Object.entries(rk.brandActual || {}).map(([p, a]) => [p, a && pickKeys(a, ['keywords', 'searches', 'clicks', 'impressions', 'click_share', 'impression_share', 'volume_months_estimated'])])),
    competitiveTrend: ct ? { keywords: ct.keywords, of: ct.of, coverage: ct.coverage, bMethod: ct.bMethod, A: ct.A, B: ct.B } : null,
    portfolio: {
      calib: pf.calib, sov_denominator: pf.sov_denominator,
      ranked: { total: pf.ranked.total, est_clicks: pf.ranked.est_clicks, distribution: pf.ranked.distribution },
      narratives_by_keyword: Object.fromEntries(pf.ranked.rows.map(r => [r.keyword, r.narrative])),
      opportunities: pickKeys(pf.opportunities, ['total', 'quick_wins', 'gain_clicks', 'quick_gain', 'quick_sov']),
      problems: pickKeys(pf.problems, ['total', 'gain_clicks', 'sov_pts'])
    },
    narrativeSov: { method: pf.narratives.method, keywords: pf.narratives.keywords, of: pf.narratives.of,
      rows: pf.narratives.rows.map(n => ({ narrative: n.narrative, keywords: n.keywords, demand: n.demand, sov: n.sov, leader: n.leader, leader_sov: n.leader_sov, brand_sov: n.brand_sov, gap_pts: n.gap_pts, examples: n.examples })) }
  };
  const dir = __dirname;
  fs.writeFileSync(path.join(dir, `run${id}-inputs.json`), JSON.stringify(inputs));
  fs.writeFileSync(path.join(dir, `run${id}-golden.json`), JSON.stringify(golden, null, 1));
  for (const f of [`run${id}-inputs.json`, `run${id}-golden.json`]) console.log(f, fs.statSync(path.join(dir, f)).size, 'bytes');
})().catch(e => { console.error(e.message); process.exit(1); });
