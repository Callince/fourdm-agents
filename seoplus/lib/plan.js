// Impact upon correction, keyword targets + timeframes, and the work plan.
// Everything here is arithmetic over measured data with stated assumptions;
// the strategy model chooses among candidates this file has already scored,
// and its choices are re-simulated here so every target number is code's.
const R = require('./rank');
const K = require('./keywords');
const A = require('./audits');

/* ---- impact of fixing each finding ----------------------------------------------
   uplift = share of the affected pages' monthly organic clicks recovered or
   gained once fixed (low–high). `site` = applies to the whole site's clicks,
   scaled by the share of pages affected. These are SEO++ planning assumptions,
   shown on the dashboard; where Search Console gives a direct measure (lost
   clicks from a CTR shortfall) the measure is used instead. */
const UPLIFT = {
  title: [0.08, 0.2], description: [0.04, 0.12], ctr: [0.4, 0.8, 'lost_clicks'], h1: [0.02, 0.05],
  noindex: [0.03, 0.08, 'site'], broken_pages: [0.02, 0.06, 'site'], server_errors: [0.03, 0.1, 'site'], crawl_waste: [0.01, 0.03, 'site'],
  redirect_chain: [0.02, 0.06], internal_links: [0.04, 0.12], orphan: [0.08, 0.25], depth: [0.03, 0.1],
  canonical: [0.05, 0.15], duplicate: [0.05, 0.15], sitemap: [0.01, 0.04, 'site'], robots: [0.02, 0.1, 'site'],
  https: [0.02, 0.05, 'site'], speed: [0.02, 0.06, 'site'], cwv: [0.03, 0.08, 'site'], mobile: [0.03, 0.1, 'site'],
  js_content: [0.1, 0.3], schema: [0.05, 0.15], thin: [0.1, 0.35], content_gap: [0.0, 0.0, 'keywords'],
  cannibal: [0.1, 0.25, 'queries'], authority: [0.05, 0.2, 'site'], toxic: [0, 0.02, 'site'], images: [0.01, 0.03],
  headings: [0.01, 0.02], hreflang: [0.05, 0.15], url: [0.0, 0.02], security: [0, 0.01, 'site'], quality: [0, 0.01, 'site'],
  social: [0, 0.01], lang: [0, 0.01], none: [0, 0]
};

// How far DataForSEO's traffic estimate sits from real clicks, on brands where both are known.
// Seeded with the 2026-11-02 measurement; audits of connected brands add to it. Too few and too spread
// to correct the figure, so it is shown as the range the real number could fall in.
const TRAFFIC_SEED = { 'fybros.com': { domain: 'fybros.com', ratio: 1.02 }, 'kundancab.in': { domain: 'kundancab.in', ratio: 1.27 }, 'komaki.in': { domain: 'komaki.in', ratio: 0.2 } };
function trafficAccuracy(stored = {}, estimate = 0) {
  const by = { ...TRAFFIC_SEED };
  for (const v of Object.values(stored)) if (v && v.domain && v.ratio > 0) by[v.domain] = v;
  const r = Object.values(by).map(v => v.ratio).sort((a, b) => a - b);
  if (!r.length) return null;
  const low = r[0], high = r[r.length - 1];
  return { brands: r.length, ratio_low: low, ratio_high: high, within_30pct: r.filter(x => x >= 0.7 && x <= 1.3).length,
    real_low: estimate ? Math.round(estimate / high) : null, real_high: estimate ? Math.round(estimate / low) : null };
}

function siteClicks(ctx) {
  const g = ctx.gsc && (ctx.gsc.B || ctx.gsc.A);
  if (g && g.ok) return { clicks: Math.round(g.totals.clicks * 30 / Math.max(1, daysBetween(g.from, g.to))), source: 'Search Console clicks (monthly-normalised)', kind: 'measured' };
  const m = ctx.links && ctx.links.brand && ctx.links.brand.org_traffic;
  if (m) return { clicks: m, source: 'Ahrefs estimated organic traffic (third-party estimate — Search Console not connected)', kind: 'estimate' };
  const o = ctx.organic && ctx.organic.latest;
  if (o && o.etv > 0) return { clicks: Math.round(o.etv), source: 'DataForSEO estimated organic traffic (third-party estimate — Search Console not connected; on brands where both exist it ran from 0.2× to 1.3× of real clicks)', kind: 'estimate' };
  // Volume × CTR on a sample of keywords runs several times above real clicks (10× on Komaki,
  // measured against Search Console). With nothing to anchor it, it never becomes a click figure.
  return { clicks: 0, source: 'no measured or estimated traffic — connect Search Console to quantify clicks', kind: 'none' };
}
const daysBetween = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000) + 1);

function findingImpact(f, ctx, base, pageClicks, findingsAll) {
  const u = UPLIFT[f.impact_class] || UPLIFT.none;
  const share = f.total ? Math.min(1, f.affected / f.total) : Math.min(1, (f.urls.length || 1) / Math.max(1, ctx.pageCount || 50));
  let baseClicks, basis;
  if (u[2] === 'lost_clicks') {
    baseClicks = (f.evidence.pages || []).reduce((s, p) => s + (p.lost_clicks || 0), 0) * 30 / Math.max(1, ctx.gscDays || 28);
    basis = 'clicks lost to below-curve CTR (Search Console), monthly';
  } else if (u[2] === 'queries') {
    baseClicks = (f.evidence.keywords || []).reduce((s, k) => s + (k.impressions || 0), 0) * 0.03 * 30 / Math.max(1, ctx.gscDays || 28);
    basis = 'impressions of cannibalised queries × 3% CTR';
  } else if (u[2] === 'site') {
    baseClicks = base.clicks * Math.min(1, share + 0.3);
    basis = `${base.source} × share of site affected`;
  } else if (u[2] === 'keywords') {
    return { low: null, high: null, basis: 'quantified in the keyword strategy (new pages for unmapped primaries)' };
  } else {
    const known = f.urls.reduce((s, url) => s + (pageClicks.get(A.strip(url)) || 0), 0);
    baseClicks = known || base.clicks * share;
    basis = known ? 'Search Console clicks of the affected URLs' : `${base.source} × share of pages affected`;
  }
  const without = findingsAll.filter(x => x.id !== f.id && x.audit === f.audit);
  const scoreGain = A.scoreFn(without) - A.scoreFn(findingsAll.filter(x => x.audit === f.audit));
  if (base.kind === 'none' && !(baseClicks > 0)) return { clicks_low: null, clicks_high: null, basis: base.source, score_gain: scoreGain };
  return {
    estimated: base.kind !== 'measured',
    clicks_low: Math.round(baseClicks * u[0]), clicks_high: Math.round(baseClicks * u[1]),
    uplift_pct: [Math.round(u[0] * 100), Math.round(u[1] * 100)], basis, score_gain: scoreGain
  };
}

function impacts(findings, ctx) {
  const base = siteClicks(ctx);
  const pageClicks = new Map();
  const g = ctx.gsc && (ctx.gsc.B || ctx.gsc.A);
  if (g && g.ok) for (const p of g.pages) pageClicks.set(A.strip(p.url), Math.round(p.clicks * 30 / daysBetween(g.from, g.to)));
  for (const f of findings) f.impact = f.severity === 'info' ? { clicks_low: 0, clicks_high: 0, basis: 'informational', score_gain: 0 } : findingImpact(f, ctx, base, pageClicks, findings);
  // Uplifts COMPOUND rather than add: each fix's gain is a fraction of the
  // traffic base, combined as 1 − Π(1 − fraction), so twenty site-wide fixes can
  // never claim more traffic than exists. A 60%-of-base ceiling is applied on top.
  const B = Math.max(1, base.clicks);
  const combine = list => Math.min(0.6, 1 - list.reduce((p, x) => p * (1 - Math.min(0.9, x / B)), 1)) * B;
  const byAudit = {};
  for (const k of new Set(findings.map(f => f.audit))) {
    const fs = findings.filter(f => f.audit === k && f.impact);
    byAudit[k] = { low: Math.round(combine(fs.map(f => f.impact.clicks_low || 0))), high: Math.round(combine(fs.map(f => f.impact.clicks_high || 0))) };
  }
  const total = { low: combine(findings.map(f => (f.impact && f.impact.clicks_low) || 0)), high: combine(findings.map(f => (f.impact && f.impact.clicks_high) || 0)) };
  // Scores recomputed with the fixed findings removed: phase 1 = critical+high fixed, all = every fix.
  const after = keep => Object.fromEntries(Object.keys(A.AUDITS).map(k => [k, ctx.scores[k] == null ? null : A.scoreFn(findings.filter(f => f.audit === k && keep(f)))]));
  const scoresPhase1 = after(f => !['critical', 'high'].includes(f.severity));
  const scoresAfter = after(f => f.severity === 'info');
  return {
    base, byAudit, total: { low: Math.round(total.low), high: Math.round(total.high), method: 'compounded: 1 − Π(1 − gain/base), capped at 60% of base' },
    scoresPhase1, healthPhase1: A.health(scoresPhase1), scoresAfter, healthAfter: A.health(scoresAfter),
    assumptions: Object.fromEntries(Object.entries(UPLIFT).map(([k, v]) => [k, { low: v[0], high: v[1], basis: v[2] || 'affected pages' }]))
  };
}

/* ---- keyword strategy: candidates, targets, timeframe, simulation ------------------ */
const KD_MONTHS = kd => kd == null ? 6 : kd < 20 ? 2 : kd < 40 ? 4 : kd < 60 ? 6 : kd < 80 ? 9 : 12;
function targetPos(cur, kd) {
  if (cur != null && cur <= 3) return 1;
  if (cur != null && cur <= 10) return 3;
  if (cur != null && cur <= 20) return 5;
  return kd != null && kd >= 50 ? 10 : 7;
}

function authorityGap(links) {
  const lb = links && links.brand, useDr = lb && lb.dr != null;
  const authority = x => (useDr ? x.dr : (x.rank != null ? x.rank / 10 : null));
  const brandDr = lb ? authority(lb) : null;
  const compDr = ((links && links.competitors) || []).map(authority).filter(x => x != null);
  return brandDr != null && compDr.length ? Math.max(0, Math.max(...compDr) - brandDr) : 0;
}
// One timeframe rule everywhere: difficulty, +2 months for a new page, stretched by the authority gap.
const monthsFor = (kd, needsPage, gap = 0) => Math.min(18, Math.round((KD_MONTHS(kd) + (needsPage ? 2 : 0)) * (1 + gap / 60)));

function candidates(ctx) {
  const { universe, rankRows, domain, curve } = ctx;
  const posB = new Map(), bestComp = new Map(), urlB = new Map();
  for (const r of rankRows.filter(x => x.period === 'B')) {
    if (r.domain === domain) { posB.set(r.keyword, r.organic_position !== undefined ? r.organic_position : r.position); urlB.set(r.keyword, r.url); }
    else if (r.position != null) bestComp.set(r.keyword, Math.min(bestComp.get(r.keyword) ?? 99, r.position));
  }
  // Authority gap: Ahrefs DR when it covers the brand, else DataForSEO rank (0–1000, ÷10 for the
  // same scale). Without this a brand with no Ahrefs plan got no stretch at all, and targets
  // assumed a new site out-ranks a category leader as fast as an established one.
  const drGap = authorityGap(ctx.links);
  const tracked = new Set(rankRows.map(r => r.keyword));
  const anyMeasured = universe.rows.some(r => r.volume > 0);
  return universe.rows.filter(r => tracked.has(r.keyword) && !r.branded && !r.competitor_brand && !r.offtopic && (anyMeasured ? r.volume > 0 : K.weight(r) > 0)).map(r => {
    const cur = posB.get(r.keyword) ?? null;
    const tgt = targetPos(cur, r.kd);
    const gain = (anyMeasured ? r.volume : K.weight(r)) * Math.max(0, R.ctrAt(curve, tgt) - R.ctrAt(curve, cur)) * ((ctx.clickCalib && ctx.clickCalib.factor) || 1);
    const needsPage = !urlB.get(r.keyword) && cur == null;
    const months = monthsFor(r.kd, needsPage, drGap);
    const feasibility = Math.max(0.1, 1 - (r.kd || 40) / 120 - drGap / 200);
    return {
      keyword: r.keyword, cluster: r.cluster, classes: r.classes, volume: r.volume ?? r.volume_proxy ?? null, volume_source: r.volume != null ? 'measured' : r.volume_proxy ? 'gsc' : 'unmeasured', kd: r.kd, cpc: r.cpc, intent: r.intent,
      current: cur, best_competitor: bestComp.get(r.keyword) ?? null, target: tgt, url: urlB.get(r.keyword) || '', needs_page: needsPage,
      gain_clicks: Math.round(gain), months, feasibility: Math.round(feasibility * 100) / 100,
      score: Math.round(gain * feasibility / Math.max(1, months) * 10) / 10
    };
  }).filter(c => c.gain_clicks > 0).sort((a, b) => b.score - a.score);
}

// The code baseline: best score first, at most 40% of the portfolio from one cluster.
function greedyPortfolio(cands, size = 60) {
  const per = {}, out = [];
  for (const c of cands) {
    if (out.length >= size) break;
    if ((per[c.cluster] || 0) >= Math.ceil(size * 0.4)) continue;
    per[c.cluster] = (per[c.cluster] || 0) + 1;
    out.push({ ...c, role: c.classes.includes('primary') ? 'primary' : c.classes.includes('long_tail') ? 'long_tail' : 'secondary', why: 'highest modelled click gain per month of effort' });
  }
  return out;
}

// Project SOV month by month as each picked keyword moves linearly from its
// current position to its target over its own timeframe.
function simulate(ctx, picks, horizons = [3, 6, 12]) {
  const { rankRows, universe, curve, domain, competitorDomains } = ctx;
  const domains = [domain, ...competitorDomains];
  const pick = new Map(picks.map(p => [p.keyword, p]));
  const B = rankRows.filter(r => r.period === 'B');
  const out = {};
  for (const h of [0, ...horizons]) {
    const rows = B.map(r => {
      if (r.domain !== domain || !pick.has(r.keyword)) return r;
      const p = pick.get(r.keyword);
      const start = r.position ?? 30, end = p.target;
      const t = Math.min(1, h / Math.max(1, p.months));
      const pos = start + (end - start) * t;
      const position = pos > 20 ? null : Math.max(1, Math.round(pos * 10) / 10);
      // SOV reads the measured expected CTR (city presence × result share), so a
      // moved keyword must carry the CTR of its new position — never below what
      // was measured. Without this every projection equalled today.
      // From the measured value at month 0 to the target position's CTR.
      const m = r.ectr != null ? r.ectr : (r.position != null ? R.ctrAt(curve, r.position) : 0);
      const ectr = Math.max(m, m + (R.ctrAt(curve, end) - m) * t);
      return { ...r, position, ectr };
    });
    const s = R.sov(rows, universe.rows, [], curve, domains).filter(x => x.cluster === '__narrative__');
    const k = (ctx.clickCalib && ctx.clickCalib.factor) || 1;
    // Modelled clicks are only ever shown scaled to something real; otherwise there is no click figure.
    out[h] = Object.fromEntries(s.map(x => [x.domain, { sov: x.sov, share: x.share, est_clicks: ctx.clickCalib ? Math.round(x.est_clicks * k) : null }]));
  }
  return out;
}

function targets(ctx, picks, horizonMonths = 12) {
  const sim = simulate(ctx, picks, [3, 6, 9, 12, 18].filter(h => h <= Math.max(12, horizonMonths)));
  // A brand that ranks for none of the narrative keywords yet has no SOV row at some
  // horizons — that is 0 %, not a missing value (crashed SEOAudit++ run 11).
  // No results pages at all (a past date with no snapshots) is "not measured", not 0 %.
  const ZERO = { sov: Object.keys(sim[0] || {}).length ? 0 : null, share: Object.keys(sim[0] || {}).length ? 0 : null, est_clicks: ctx.clickCalib ? 0 : null };
  const at0 = m => (sim[m] && sim[m][ctx.domain]) || ZERO;
  const now = at0(0);
  const at = sim[horizonMonths] || sim[12] || {};
  const leader = Object.entries(sim[0] || {}).filter(([d]) => d !== ctx.domain).sort((a, b) => b[1].sov - a[1].sov)[0];
  const byCluster = {};
  for (const p of picks) {
    const c = byCluster[p.cluster] || (byCluster[p.cluster] = { cluster: p.cluster, keywords: 0, gain_clicks: 0, months: 0 });
    c.keywords++; c.gain_clicks += p.gain_clicks; c.months = Math.max(c.months, p.months);
  }
  return {
    horizon_months: horizonMonths,
    current: now, target: at[ctx.domain] || ZERO, leader: leader ? { domain: leader[0], ...leader[1] } : null,
    trajectory: Object.entries(sim).map(([m, v]) => ({ month: Number(m), brand: v[ctx.domain] ? v[ctx.domain].sov : 0, leader: leader && v[leader[0]] ? v[leader[0]].sov : null, clicks: v[ctx.domain] ? v[ctx.domain].est_clicks : null })),
    milestones: [3, 6, 12].filter(m => sim[m]).map(m => ({ month: m, ...at0(m) })),
    clusters: Object.values(byCluster).sort((a, b) => b.gain_clicks - a.gain_clicks),
    clicks_calibrated: !!ctx.clickCalib,
    clicks_basis: ctx.clickCalib ? (ctx.clickCalib.source === 'estimate' ? `clicks calibrated to a third-party estimate (DataForSEO: ${ctx.clickCalib.actual} clicks/mo vs ${ctx.clickCalib.modelled} modelled, ×${ctx.clickCalib.factor}) — not Search Console, treat as indicative` : `clicks calibrated to Search Console: ${ctx.clickCalib.actual} real clicks/mo vs ${ctx.clickCalib.modelled} modelled on the same keywords (×${ctx.clickCalib.factor})`) : 'no click figure: Search Console is not connected and no third-party traffic estimate exists for this site',
    method: 'Each chosen keyword moves linearly from its measured position to its target over a timeframe set by keyword difficulty (2/4/6/9/12 months for KD <20/<40/<60/<80/80+), +2 months when a new page is needed, stretched by the Domain Rating gap to the category leader. SOV is recomputed with the same volumes and CTR curve as the measured SOV.'
  };
}

/* ---- work plan --------------------------------------------------------------------- */
const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 9 };
function workplan(findings, strategy, { startDate = new Date(), sprintDays = 14, capacity = { Dev: 40, SEO: 30, Content: 40 } } = {}) {
  const tasks = [];
  for (const f of findings.filter(x => x.severity !== 'info')) {
    const mid = ((f.impact && f.impact.clicks_low) || 0) / 2 + ((f.impact && f.impact.clicks_high) || 0) / 2;
    tasks.push({ id: f.id, kind: 'fix', audit: f.audit, title: f.title, owner: f.owner || 'SEO', severity: f.severity, hours: Math.max(0.5, f.effort_h || 1),
      impact_mid: Math.round(mid), priority: SEV_RANK[f.severity] * 1000 - Math.min(999, mid / Math.max(1, f.effort_h)), fix: f.fix });
  }
  // Content work from the keyword strategy: one task per new page, one per page to optimise.
  const picks = (strategy && strategy.portfolio) || [];
  const byPage = new Map();
  for (const p of picks) {
    const key = p.needs_page ? `new:${p.cluster}` : `opt:${p.url || p.cluster}`;
    const t = byPage.get(key) || { id: `kw.${byPage.size + 1}`, kind: p.needs_page ? 'new_page' : 'optimise', audit: 'keywords', owner: 'Content', severity: 'high',
      title: p.needs_page ? `Create a page for the "${p.cluster}" cluster` : `Optimise ${p.url || 'the ranking page'} for "${p.cluster}"`, keywords: [], hours: p.needs_page ? 10 : 4, impact_mid: 0 };
    t.keywords.push(p.keyword); t.impact_mid += p.gain_clicks;
    byPage.set(key, t);
  }
  for (const t of byPage.values()) { t.priority = 1500 - Math.min(999, t.impact_mid / t.hours); tasks.push(t); }
  if (picks.length) tasks.push({ id: 'kw.links', kind: 'links', audit: 'backlinks', owner: 'SEO', severity: 'high', title: 'Link acquisition for target clusters (link-gap list)', hours: 60, impact_mid: 0, priority: 1600 });
  tasks.sort((a, b) => a.priority - b.priority);

  const sprints = [];
  const sprintAt = i => sprints[i] || (sprints[i] = { n: i + 1, start: new Date(startDate.getTime() + i * sprintDays * 86400000).toISOString().slice(0, 10),
    end: new Date(startDate.getTime() + ((i + 1) * sprintDays - 1) * 86400000).toISOString().slice(0, 10), used: { Dev: 0, SEO: 0, Content: 0 }, tasks: [] });
  for (const t of tasks) {
    let left = t.hours, i = 0;
    while (left > 0 && i < 40) {
      const s = sprintAt(i);
      const free = (capacity[t.owner] || 30) - s.used[t.owner];
      if (free > 0.5) {
        const take = Math.min(left, free);
        s.used[t.owner] += take; left -= take;
        s.tasks.push({ id: t.id, title: t.title, owner: t.owner, hours: Math.round(take * 10) / 10, severity: t.severity, kind: t.kind, part: left > 0 || take < t.hours });
        if (t.first == null) t.first = i + 1;
        t.last = i + 1;
      }
      i++;
    }
  }
  return {
    tasks, sprints, sprint_days: sprintDays, capacity,
    totals: { tasks: tasks.length, hours: Math.round(tasks.reduce((s, t) => s + t.hours, 0)), sprints: sprints.length,
      by_owner: tasks.reduce((o, t) => { o[t.owner] = Math.round((o[t.owner] || 0) + t.hours); return o; }, {}) }
  };
}

module.exports = { trafficAccuracy, TRAFFIC_SEED, authorityGap, monthsFor, impacts, candidates, greedyPortfolio, simulate, targets, workplan, UPLIFT, KD_MONTHS, targetPos };
