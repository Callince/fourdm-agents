import "server-only";
import type { Q } from "@/server/db";
import { daysToNextPurchaseEvent, eventsOn } from "@/lib/calendar-reference";
import { festivalCovariates } from "@/server/calendar/engine";
import { median, quantile } from "@/server/assessments/stats";
import { blockBootstrapCI, ccfPermutation, diffBy, grangerPermutation, laggedR, residualize, robustZ, slope, type Num } from "./stats";
import { netOf } from "./lexicon";
import { getConfig } from "./store";
import type { Driver, Label, Maturity, MentionSource, RegionRow, SentimentReport, Spike, WeekPoint } from "./types";

/**
 * Brand sentiment → dealer-locator demand, with lag. Every statistic is computed here in code.
 *
 *   Inputs  brand_mentions_daily (mentions, pos/neu/neg) ⟂ first-party rollups only:
 *           event_rollup geo_action (region|action) for dealer_locator_used / dealer_selected / get_directions_click,
 *           event_rollup sessions (national + geo_region), leads (secondary outcome).
 *   Series  trailing 7-day windows: net sentiment (−100..100), negative share, log mention volume,
 *           log dealer-locator actions per 1,000 sessions, log leads per 1,000 sessions.
 *   Method  week-over-week first differences (removes level/trend) → festival covariate partialled out →
 *           lagged cross-correlation for lags 0–8 weeks with a block-permutation null (1,000+ shuffles; the
 *           family-wise p re-searches every lag, so picking the best lag is paid for) → Granger-style nested OLS
 *           F-test (Δy on its own lag ± Δsentiment at lag L, permutation-calibrated) → effect size = slope of
 *           Δlog(rate) on Δnet at the best lag with a moving-block bootstrap CI.
 *   Spikes  robust z (trailing 28-day median/MAD, Poisson floor) on daily negative / positive mention counts;
 *           event study of the dealer-locator rate 0–6 weeks after vs the 28 days before, against a placebo band
 *           built from every non-spike day.
 *   Modes   ≥ 26 weeks of overlap → non-overlapping weekly windows ("weekly");
 *           6–25 weeks → 7-day windows stepped daily ("rolling", lags still in whole weeks; parametric p invalid,
 *           permutation p only); < 6 weeks → no lag analysis.
 */

export const DEALER_ACTIONS = ["dealer_locator_used", "dealer_selected", "get_directions_click"];
const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayNum = (s: string | Date) => Math.floor(new Date(typeof s === "string" ? `${s.slice(0, 10)}T00:00:00Z` : s).getTime() / DAY);
const fromNum = (n: number) => iso(n * DAY);
const shortLabel = (n: number) => new Date(n * DAY).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const r2 = (x: number) => Math.round(x * 100) / 100;
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

export type MentionRow = { d: string; source: MentionSource; region: string; m: number; pos: number; neu: number; neg: number; themes: { label: string; count: number }[] | null };
export type Inputs = {
  tenantId: string;
  brand: string;
  brandTerms: string[];
  endDay: number; // last full day (UTC day number)
  mentions: MentionRow[];
  sessions: { d: string; region: string | null; n: number }[]; // region null = national
  dealer: { d: string; region: string; n: number }[];
  leads: { d: string; n: number }[];
  /** Brand festival calendar (calendar engine), per day × region: 1 on a purchase event, ramping up over the 21 days before. */
  festival: { source: string; rows: { d: string; region: string; near: number }[] } | null;
};

/** Read everything the analysis needs (one tx, no network). */
export async function loadInputs(q: Q, tenantId: string, o: { days?: number } = {}): Promise<Inputs> {
  const days = Math.min(Math.max(o.days ?? 400, 60), 800);
  const { config, brand } = await getConfig(q, tenantId);
  const endDay = Math.floor(Date.now() / DAY) - 1;
  const from = fromNum(endDay - days + 1), to = fromNum(endDay + 1);
  const mentions = await q.q<MentionRow>(
    `select to_char(date, 'YYYY-MM-DD') d, source, region, mentions::int m, positive::int pos, neutral::int neu, negative::int neg, top_themes themes
       from brand_mentions_daily where tenant_id = $1 and date >= $2::date and date < $3::date order by date`,
    [tenantId, from, to],
  );
  const sessions = await q.q<{ d: string; region: string | null; n: number }>(
    `select to_char(period_start at time zone 'UTC', 'YYYY-MM-DD') d, case when dim_key = '' then null else dim_value end region, sum(value)::int n
       from event_rollup where tenant_id = $1 and period = 'day' and metric = 'sessions' and dim_key in ('', 'geo_region')
        and period_start >= $2::timestamptz and period_start < $3::timestamptz group by 1, 2`,
    [tenantId, from, to],
  );
  const dealer = await q.q<{ d: string; region: string; n: number }>(
    `select to_char(period_start at time zone 'UTC', 'YYYY-MM-DD') d, split_part(dim_value, '|', 1) region, sum(value)::int n
       from event_rollup where tenant_id = $1 and period = 'day' and metric = 'geo_action' and dim_key = 'region_action'
        and split_part(dim_value, '|', 2) = any($4::text[]) and period_start >= $2::timestamptz and period_start < $3::timestamptz group by 1, 2`,
    [tenantId, from, to, DEALER_ACTIONS],
  );
  const leads = await q.q<{ d: string; n: number }>(
    `select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') d, count(*)::int n from leads
      where tenant_id = $1 and created_at >= $2::timestamptz and created_at < $3::timestamptz group by 1`,
    [tenantId, from, to],
  );
  // Festival covariates from the brand's own calendar (calendar engine). A savepoint keeps a calendar failure
  // from aborting this transaction; the engine then falls back to the reference festival calendar.
  let festival: Inputs["festival"] = null;
  const regTot = new Map<string, number>();
  for (const s of sessions) if (s.region && s.region !== "(unknown)" && s.region !== "(none)") regTot.set(s.region, (regTot.get(s.region) ?? 0) + s.n);
  const topRegions = [...regTot.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([r]) => r);
  if (topRegions.length) {
    await q.q("savepoint sentiment_cal");
    try {
      const cov = await festivalCovariates(tenantId, topRegions, from, fromNum(endDay), { q });
      festival = {
        source: "Brand festival calendar (Settings → Calendar)",
        rows: cov.daily.map((c) => ({ d: c.date, region: c.region, near: c.inEvent ? 1 : c.daysToNextPurchaseEvent != null && c.daysToNextPurchaseEvent <= 21 ? 1 - c.daysToNextPurchaseEvent / 21 : 0 })),
      };
      await q.q("release savepoint sentiment_cal");
    } catch {
      await q.q("rollback to savepoint sentiment_cal");
    }
  }
  return { tenantId, brand, brandTerms: config.brandTerms, endDay, mentions, sessions, dealer, leads, festival };
}

type Opts = { perms?: number; seed?: number };

/** Build daily series for a set of mention rows + demand rows on [start, end]. */
function grid(inp: Inputs) {
  const real = inp.mentions.filter((m) => m.source !== "demo");
  const used = real.length ? real : inp.mentions;
  const sourcesUsed = [...new Set(used.map((m) => m.source))] as MentionSource[];
  const firstDemand = Math.min(...inp.sessions.filter((s) => s.region === null && s.n > 0).map((s) => dayNum(s.d)), Infinity);
  const mDays = used.map((m) => dayNum(m.d));
  const firstMention = mDays.length ? Math.min(...mDays) : Infinity;
  const lastMention = mDays.length ? Math.max(...mDays) : -Infinity;
  const start = Math.max(inp.endDay - 799, Math.min(firstDemand, firstMention, inp.endDay));
  const N = inp.endDay - start + 1;
  const z = () => new Array<number>(N).fill(0);
  const g = { start, N, m: z(), pos: z(), neg: z(), sess: z(), dl: z(), leads: z(), sourcesUsed, firstMention, lastMention, firstDemand };
  const regM = new Map<string, { m: number[]; pos: number[]; neg: number[] }>();
  const regS = new Map<string, number[]>(), regD = new Map<string, number[]>();
  const themes: Map<number, Map<string, number>> = new Map();
  for (const r of used) {
    const i = dayNum(r.d) - start;
    if (i < 0 || i >= N) continue;
    g.m[i] += r.m; g.pos[i] += r.pos; g.neg[i] += r.neg;
    if (r.region && r.region !== "IN") {
      const x = regM.get(r.region) ?? { m: z(), pos: z(), neg: z() };
      x.m[i] += r.m; x.pos[i] += r.pos; x.neg[i] += r.neg;
      regM.set(r.region, x);
    }
    if (Array.isArray(r.themes)) {
      const t = themes.get(i) ?? new Map();
      for (const th of r.themes) if (th?.label) t.set(th.label, (t.get(th.label) ?? 0) + (Number(th.count) || 0));
      themes.set(i, t);
    }
  }
  for (const s of inp.sessions) {
    const i = dayNum(s.d) - start;
    if (i < 0 || i >= N) continue;
    if (s.region === null) g.sess[i] += s.n;
    else {
      const a = regS.get(s.region) ?? z();
      a[i] += s.n;
      regS.set(s.region, a);
    }
  }
  for (const d of inp.dealer) {
    const i = dayNum(d.d) - start;
    if (i < 0 || i >= N) continue;
    g.dl[i] += d.n;
    const a = regD.get(d.region) ?? z();
    a[i] += d.n;
    regD.set(d.region, a);
  }
  for (const l of inp.leads) {
    const i = dayNum(l.d) - start;
    if (i >= 0 && i < N) g.leads[i] += l.n;
  }
  const inMentions = (i: number) => start + i >= firstMention && start + i <= lastMention;
  const inDemand = (i: number) => start + i >= firstDemand;
  return { ...g, regM, regS, regD, themes, inMentions, inDemand };
}
type Grid = ReturnType<typeof grid>;

const sum7 = (a: number[], i: number) => (i < 6 ? 0 : a[i] + a[i - 1] + a[i - 2] + a[i - 3] + a[i - 4] + a[i - 5] + a[i - 6]);
const MIN_WIN_MENTIONS = 10;
const MIN_WIN_SESSIONS = 100;
export const SPIKE_Z = 4;

function windowSeries(g: Grid, o: { m?: number[]; pos?: number[]; neg?: number[]; sess?: number[]; dl?: number[]; minSess?: number } = {}) {
  const m = o.m ?? g.m, pos = o.pos ?? g.pos, neg = o.neg ?? g.neg, sess = o.sess ?? g.sess, dl = o.dl ?? g.dl;
  const minSess = o.minSess ?? MIN_WIN_SESSIONS;
  const net: Num[] = [], negShare: Num[] = [], vol: Num[] = [], logRate: Num[] = [], logLeads: Num[] = [];
  for (let i = 0; i < g.N; i++) {
    const mOk = i >= 6 && g.inMentions(i) && g.inMentions(i - 6);
    const dOk = i >= 6 && g.inDemand(i - 6);
    const m7 = sum7(m, i), s7 = sum7(sess, i);
    net.push(mOk && m7 >= MIN_WIN_MENTIONS ? netOf(sum7(pos, i), sum7(neg, i), m7) : null);
    negShare.push(mOk && m7 >= MIN_WIN_MENTIONS ? (100 * sum7(neg, i)) / m7 : null);
    vol.push(mOk ? Math.log(m7 + 1) : null);
    logRate.push(dOk && s7 >= minSess ? Math.log(((sum7(dl, i) + 0.5) / s7) * 1000) : null);
    logLeads.push(dOk && s7 >= minSess ? Math.log(((sum7(g.leads, i) + 0.5) / s7) * 1000) : null);
  }
  return { net, negShare, vol, logRate, logLeads };
}

/** Festival covariate per day: session-weighted share of regions inside a 21-day pre-festival window (or on a purchase festival). */
function festivalSeries(g: Grid, cal: Inputs["festival"]): { f: number[]; applied: boolean; source: string } {
  const tot = [...g.regS.entries()].map(([r, a]) => ({ r, n: a.reduce((s, v) => s + v, 0) })).filter((x) => x.r !== "(unknown)" && x.r !== "(none)").sort((a, b) => b.n - a.n).slice(0, 12);
  const all = tot.reduce((s, x) => s + x.n, 0);
  const f = new Array<number>(g.N).fill(0);
  if (!all) return { f, applied: false, source: "" };
  const weight = new Map(tot.map((x) => [x.r, x.n / all]));
  if (cal?.rows.length) {
    for (const r of cal.rows) {
      const i = dayNum(r.d) - g.start;
      if (i >= 0 && i < g.N) f[i] += (weight.get(r.region) ?? 0) * r.near;
    }
    const w = f.map((_, i) => (i < 6 ? 0 : sum7(f, i) / 7));
    return { f: w, applied: w.some((x) => x > 0), source: `${cal.source}: 21-day pre-festival ramps, session-weighted by state` };
  }
  for (let i = 0; i < g.N; i++) {
    const d = fromNum(g.start + i);
    let v = 0;
    for (const { r, n } of tot) {
      const nx = daysToNextPurchaseEvent(d, r);
      const on = eventsOn(d, r).some((e) => e.purchase && e.kind !== "wedding_season");
      const near = on ? 1 : nx && nx.days <= 21 ? 1 - nx.days / 21 : 0;
      v += (n / all) * near;
    }
    f[i] = v;
  }
  const w: number[] = f.map((_, i) => (i < 6 ? 0 : sum7(f, i) / 7));
  return { f: w, applied: w.some((x) => x > 0), source: "Reference festival calendar: 21-day pre-festival ramps, session-weighted by state" };
}

const at = (a: Num[], idx: number[]) => idx.map((i) => a[i] ?? null);

export async function analyse(inp: Inputs, o: Opts = {}): Promise<SentimentReport> {
  const perms = Math.max(1000, o.perms ?? 1000);
  const g = grid(inp);
  const W = windowSeries(g);
  const fest = festivalSeries(g, inp.festival);
  const caveats: string[] = [];
  const demo = g.sourcesUsed.length > 0 && g.sourcesUsed.every((s) => s === "demo");

  // ── maturity ──
  let overlapDays = 0;
  for (let i = 0; i < g.N; i++) if (W.net[i] != null && W.logRate[i] != null) overlapDays++;
  const mentionDays = Number.isFinite(g.firstMention) ? g.lastMention - g.firstMention + 1 : 0;
  const demandDays = Number.isFinite(g.firstDemand) ? inp.endDay - g.firstDemand + 1 : 0;
  const weeklyIdx: number[] = [];
  for (let i = g.N - 1; i >= 6; i -= 7) weeklyIdx.unshift(i);
  const weeklyMentions = weeklyIdx.filter((i) => g.inMentions(i) && g.inMentions(i - 6)).map((i) => sum7(g.m, i));
  const medianWeeklyMentions = Math.round(median(weeklyMentions));
  const overlapWeeks = Math.floor(overlapDays / 7);
  const mode: Maturity["mode"] = overlapDays >= 182 ? "weekly" : overlapDays >= 42 ? "rolling" : "none";
  const level: Maturity["level"] = !inp.mentions.length ? "none" : overlapDays < 42 ? "insufficient" : overlapDays < 182 ? "early" : overlapDays < 364 ? "established" : "mature";
  const notes: string[] = [];
  if (level === "none") notes.push("No mention data yet — fetch from DataForSEO, import a listening-tool CSV, or load demo mentions.");
  if (level === "insufficient") notes.push("Fewer than 6 weeks where mentions and first-party demand overlap — lag analysis needs at least 6.");
  if (level === "early") notes.push("Under 26 weeks of overlap: 7-day windows are stepped daily and only permutation p-values are reported.");
  if (medianWeeklyMentions && medianWeeklyMentions < 20) notes.push("Fewer than 20 mentions in a typical week — weekly net sentiment is noisy.");
  const maturity: Maturity = { level, mode, overlapDays, overlapWeeks, mentionDays, demandDays, medianWeeklyMentions, notes };

  // ── weekly display series (always non-overlapping weeks ending on the last full day) ──
  const weekly: WeekPoint[] = weeklyIdx.map((i) => {
    const s7 = sum7(g.sess, i);
    const mOk = g.inMentions(i) && g.inMentions(i - 6);
    const m7 = sum7(g.m, i);
    return {
      week: fromNum(g.start + i - 6),
      label: shortLabel(g.start + i - 6),
      mentions: mOk ? m7 : 0,
      net: W.net[i] == null ? null : r1(W.net[i] as number),
      negShare: W.negShare[i] == null ? null : r1(W.negShare[i] as number),
      rate: g.inDemand(i - 6) && s7 >= MIN_WIN_SESSIONS ? r2((1000 * sum7(g.dl, i)) / s7) : null,
      sessions: s7,
      leadsRate: g.inDemand(i - 6) && s7 >= MIN_WIN_SESSIONS ? r2((1000 * sum7(g.leads, i)) / s7) : null,
    };
  });

  // Totals over the whole grid.
  const totM = g.m.reduce((s, v) => s + v, 0), totP = g.pos.reduce((s, v) => s + v, 0), totN = g.neg.reduce((s, v) => s + v, 0);
  const totS = g.sess.reduce((s, v) => s + v, 0), totD = g.dl.reduce((s, v) => s + v, 0);
  const totals = { mentions: totM, net: totM ? r1(netOf(totP, totN, totM)) : null, negShare: totM ? r1((100 * totN) / totM) : null, sessions: totS, rate: totS ? r2((1000 * totD) / totS) : null, perms };

  const coverage = g.sourcesUsed.map((s) => {
    const rows = inp.mentions.filter((m) => m.source === s);
    const ds = [...new Set(rows.map((r) => r.d))].sort();
    return { source: s, days: ds.length, mentions: rows.reduce((a, r) => a + r.m, 0), first: ds[0] ?? null, last: ds[ds.length - 1] ?? null };
  });

  const base: SentimentReport = {
    computedAt: new Date().toISOString(),
    brand: inp.brand,
    brandTerms: inp.brandTerms,
    demo,
    sourcesUsed: g.sourcesUsed,
    coverage,
    maturity,
    deseasonalized: { applied: false, source: null },
    headline: null,
    weekly,
    overlay: [],
    lags: [],
    best: null,
    granger: null,
    effect: null,
    drivers: [],
    leads: null,
    spikes: [],
    regional: { scope: "national", note: "", rows: [] },
    totals,
    confidence: "low",
    caveats,
  };
  base.spikes = spikes(g, W, inp);

  if (mode === "none") {
    caveats.push("Not enough overlapping history for a lag analysis yet; the weekly series and spikes are shown for context only.");
    addStandardCaveats(caveats, demo, false);
    return base;
  }

  // ── sampled grid + differences ──
  const idx = mode === "weekly" ? weeklyIdx : Array.from({ length: g.N }, (_, i) => i);
  const stride = mode === "weekly" ? 1 : 7;
  const block = mode === "weekly" ? 4 : 28;
  const dNet0 = diffBy(at(W.net, idx), stride), dRate0 = diffBy(at(W.logRate, idx), stride);
  const dNeg0 = diffBy(at(W.negShare, idx), stride), dVol0 = diffBy(at(W.vol, idx), stride), dLeads0 = diffBy(at(W.logLeads, idx), stride);
  const dFest = diffBy(idx.map((i) => fest.f[i]), stride);
  const deseason = fest.applied ? (s: Num[]) => residualize(s, dFest).res : (s: Num[]) => s;
  const dNet = deseason(dNet0), dRate = deseason(dRate0), dNeg = deseason(dNeg0), dVol = deseason(dVol0), dLeads = deseason(dLeads0);
  base.deseasonalized = { applied: fest.applied, source: fest.applied ? fest.source : null };

  // max lag: keep ≥ 10 weekly pairs (weekly) or ≥ 21 daily-stepped pairs (rolling)
  const pairsAt = (k: number) => laggedR(dNet, dRate, k * stride).n;
  let maxLag = 8;
  while (maxLag > 0 && pairsAt(maxLag) < (mode === "weekly" ? 10 : 21)) maxLag--;
  if (maxLag < 1) {
    base.maturity.notes.push("Too few paired weeks to test any lag above zero.");
    addStandardCaveats(caveats, demo, false);
    return base;
  }
  if (maxLag < 8) caveats.push(`Lags tested only up to ${maxLag} weeks — longer lags need more overlapping history.`);

  const seed = o.seed ?? 7;
  const cc = ccfPermutation(dNet, dRate, { maxLag, stride, block, perms, seed });
  base.lags = cc.rows.map((r) => ({ lag: r.lag, r: r.r == null ? null : r3(r.r), p: r.p == null ? null : r3(r.p), band: r.band == null ? null : r3(r.band), n: r.n }));
  const L = cc.best.lag;
  base.best = { lag: L, r: cc.best.r == null ? null : r3(cc.best.r), p: cc.pBest == null ? null : r3(cc.pBest), pPerLag: cc.best.p == null ? null : r3(cc.best.p), n: cc.best.n };

  const gr = grangerPermutation(dNet, dRate, null, { maxLag, stride, block, perms, seed: seed + 4 });
  if (gr) base.granger = { lag: gr.lag, F: r2(gr.F), p: mode === "weekly" ? r3(gr.p) : null, pPerm: r3(gr.pPerm), n: gr.n, parametricValid: mode === "weekly" };

  // Effect size at the best lag: slope of Δlog(rate) on Δnet; −10 points → (e^(−10β) − 1).
  const xs = dNet.slice(0, dNet.length - L * stride), ys = dRate.slice(L * stride);
  const beta = slope(xs, ys);
  if (beta != null) {
    const pct = (b: number) => (Math.exp(-10 * b) - 1) * 100;
    const ci = blockBootstrapCI(xs, ys, (a, b) => { const s = slope(a, b); return s == null ? null : pct(s); }, { block, reps: 1000, seed: seed + 9 });
    base.effect = { lagWeeks: L, beta: Math.round(beta * 1e5) / 1e5, pctPer10Down: r1(pct(beta)), ci: ci ? [r1(ci.lo), r1(ci.hi)] : null };
  }

  // Drivers: which mention signal carries the lead — net sentiment, negative share, raw volume.
  const drv = (key: Driver["key"], label: string, x: Num[], s: number): Driver => {
    const c = ccfPermutation(x, dRate, { maxLag, stride, block, perms, seed: seed + s });
    return { key, label, bestLag: c.best.lag, r: c.best.r == null ? null : r3(c.best.r), p: c.pBest == null ? null : r3(c.pBest), n: c.best.n };
  };
  base.drivers = [
    { key: "net", label: "Net sentiment", bestLag: L, r: base.best.r, p: base.best.p, n: base.best.n },
    drv("negShare", "Negative share of mentions", dNeg, 2),
    drv("volume", "Mention volume", dVol, 3),
  ];

  // Leads (secondary outcome).
  const lc = ccfPermutation(dNet, dLeads, { maxLag, stride, block, perms, seed: seed + 5 });
  base.leads = { lag: lc.best.lag, r: lc.best.r == null ? null : r3(lc.best.r), p: lc.pBest == null ? null : r3(lc.pBest), n: lc.best.n };

  // Overlay: standardised weekly net sentiment vs the dealer-locator rate shifted back by the best lag.
  const wNet = weeklyIdx.map((i) => W.net[i]), wRate = weeklyIdx.map((i) => W.logRate[i]);
  const zs = (a: Num[]) => {
    const v = a.filter((x): x is number => x != null);
    if (v.length < 3) return a.map(() => null);
    const m = v.reduce((s, x) => s + x, 0) / v.length;
    const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)) || 1;
    return a.map((x) => (x == null ? null : r2((x - m) / sd)));
  };
  const shifted = wRate.map((_, j) => wRate[j + L] ?? null);
  const zN = zs(wNet), zR = zs(shifted);
  base.overlay = weeklyIdx.map((_, j) => ({ label: weekly[j].label, sentiment: zN[j], demand: zR[j] })).filter((p) => p.sentiment != null || p.demand != null);

  base.regional = regional(g, dNetFromRegion(g, idx, stride, W.net), idx, stride, block, L, maxLag, perms, seed);

  // Confidence + headline.
  const pB = base.best.p ?? 1;
  let conf: "low" | "medium" | "high" = pB < 0.01 && (base.granger?.pPerm ?? 1) < 0.05 && mode === "weekly" && overlapWeeks >= 40 ? "high" : pB < 0.05 ? "medium" : "low";
  if (mode === "rolling" && conf === "high") conf = "medium";
  if (mode === "rolling" && pB >= 0.01) conf = "low";
  if (medianWeeklyMentions < 20) conf = "low";
  if (demo && conf === "high") conf = "medium";
  base.confidence = conf;

  const r = base.best.r ?? 0;
  const lagTxt = L === 0 ? "in the same week" : `~${L} week${L > 1 ? "s" : ""} later`;
  const eff = base.effect;
  let text: string;
  if (pB < 0.05 && eff && r > 0) {
    const dir = eff.pctPer10Down < 0 ? "drop" : "rise";
    text = `A 10-point fall in net sentiment precedes a ${Math.abs(eff.pctPer10Down)}% ${dir} in dealer-locator use ${lagTxt} (p=${fmtP(pB)}).`;
  } else if (pB < 0.05 && r < 0) {
    text = `Net sentiment and dealer-locator use move in opposite directions ${lagTxt} (r=${r2(r)}, p=${fmtP(pB)}) — likely a shared driver such as news volume, not sentiment itself.`;
  } else {
    text = `No reliable link yet: the strongest association is ${lagTxt} (r=${r2(r)}), but p=${fmtP(pB)} after testing ${maxLag + 1} lags.`;
  }
  base.headline = { text, lagWeeks: L, r: r3(r), p: r3(pB), effectPct: eff?.pctPer10Down ?? null, confidence: conf };

  if (mode === "rolling") caveats.push("Short history: overlapping 7-day windows are autocorrelated, so only block-permutation p-values are used (no parametric F p-value).");
  if (!fest.applied) caveats.push("No festival covariate overlapped this period, so the series were not deseasonalised.");
  addStandardCaveats(caveats, demo, base.regional.scope !== "regional");
  return base;
}

function fmtP(p: number) {
  return p < 0.001 ? "<0.001" : String(r3(p));
}

function addStandardCaveats(c: string[], demo: boolean, nationalOnly: boolean) {
  if (demo) c.push("Mentions are synthetic demo data with a planted relationship — they illustrate the method, not the brand's reputation.");
  c.push("Observational: sentiment leading demand is consistent with an effect but does not prove one — launches, price changes, campaigns or news volume can move both.");
  if (nationalOnly) c.push("Mentions are national while dealer-locator demand is regional; a national news cycle may not reach every state equally.");
  c.push("Coverage depends on the sources connected: news and review indexes miss most WhatsApp, Instagram and offline word of mouth.");
}

/** Region-level net sentiment Δ series when region-tagged mentions exist, keyed by region. */
function dNetFromRegion(g: Grid, idx: number[], stride: number, national: Num[]) {
  const out = new Map<string, Num[]>();
  for (const [region, a] of g.regM) {
    const ws = windowSeries(g, { m: a.m, pos: a.pos, neg: a.neg });
    const covered = ws.net.filter((v) => v != null).length;
    if (covered >= Math.max(42, 0.5 * national.filter((v) => v != null).length)) out.set(region, diffBy(at(ws.net, idx), stride));
  }
  return out;
}

function regional(g: Grid, regionalNet: Map<string, Num[]>, idx: number[], stride: number, block: number, L: number, maxLag: number, perms: number, seed: number): SentimentReport["regional"] {
  const nat = windowSeries(g);
  const dNatNet = diffBy(at(nat.net, idx), stride);
  const regs = [...g.regS.entries()]
    .map(([r, a]) => ({ r, n: a.reduce((s, v) => s + v, 0) }))
    .filter((x) => x.r !== "(unknown)" && x.r !== "(none)" && x.n >= 600)
    .sort((a, b) => b.n - a.n)
    .slice(0, 10);
  const rows: RegionRow[] = [];
  for (const { r: region, n } of regs) {
    const sess = g.regS.get(region)!, dl = g.regD.get(region) ?? new Array<number>(g.N).fill(0);
    const ws = windowSeries(g, { sess, dl, minSess: 40 });
    const dy = diffBy(at(ws.logRate, idx), stride);
    const own = regionalNet.get(region);
    const x = own ?? dNatNet;
    const c = ccfPermutation(x, dy, { maxLag: Math.min(maxLag, Math.max(L, 1)), stride, block, perms, seed: seed + region.length });
    const row = c.rows[Math.min(L, c.rows.length - 1)];
    if (row.n < 8) continue;
    const mentions = own ? (g.regM.get(region)?.m ?? []).reduce((s, v) => s + v, 0) : 0;
    rows.push({ region, scope: own ? "regional" : "national", sessions: n, rate: r2((1000 * dl.reduce((s, v) => s + v, 0)) / Math.max(1, n)), r: row.r == null ? null : r3(row.r), p: row.p == null ? null : r3(row.p), lag: L, n: row.n, mentions });
  }
  const nReg = rows.filter((r) => r.scope === "regional").length;
  const scope = nReg === 0 ? "national" : nReg === rows.length ? "regional" : "mixed";
  const note =
    scope === "national"
      ? "No region-tagged mentions: national net sentiment is compared with each state's dealer-locator demand at the national best lag."
      : scope === "regional"
        ? "Each state's own mention sentiment is compared with its dealer-locator demand at the national best lag."
        : "States with enough region-tagged mentions use their own sentiment; the rest use national sentiment.";
  return { scope, note, rows };
}

/** Negative- and positive-coverage spikes with an event study of the dealer-locator rate. */
function spikes(g: Grid, W: ReturnType<typeof windowSeries>, inp: Inputs): Spike[] {
  void W;
  const out: Spike[] = [];
  const idxM: number[] = [];
  for (let i = 0; i < g.N; i++) if (g.inMentions(i)) idxM.push(i);
  if (idxM.length < 21) return out;
  const i0 = idxM[0];
  const avgDaily = (i: number) => {
    const a = Math.max(0, i - 27);
    let s = 0, d = 0;
    for (let k = a; k < i; k++) { s += g.dl[k]; d += g.sess[k]; }
    return { a: s, s: d };
  };
  // placebo distribution of relative change per follow-up week, from every eligible anchor day
  const firstDemandIdx = Number.isFinite(g.firstDemand) ? g.firstDemand - g.start : g.N;
  const relAt = (s: number, k: number) => {
    const b = avgDaily(s);
    const a0 = s + 7 * k, a1 = a0 + 6;
    if (a1 >= g.N || b.s < 200 || s - 28 < firstDemandIdx) return null;
    let ac = 0, sc = 0;
    for (let j = a0; j <= a1; j++) { ac += g.dl[j]; sc += g.sess[j]; }
    if (sc < 50) return null;
    const rb = b.a / b.s, rk = ac / sc;
    const rel = rb > 0 ? (rk / rb - 1) * 100 : null;
    const se = Math.sqrt(1 / Math.max(ac, 0.5) + 1 / Math.max(b.a, 0.5));
    return { rate: 1000 * rk, rel, lo: rb > 0 ? (Math.exp(Math.log(Math.max(rk, 1e-9) / rb) - 1.96 * se) - 1) * 100 : null, hi: rb > 0 ? (Math.exp(Math.log(Math.max(rk, 1e-9) / rb) + 1.96 * se) - 1) * 100 : null, rb };
  };

  const series = { negative: idxM.map((i) => g.neg[i]), positive: idxM.map((i) => g.pos[i]) };
  const events: { kind: "negative" | "positive"; s: number; e: number; peak: number; z: number }[] = [];
  for (const kind of ["negative", "positive"] as const) {
    const x = series[kind];
    const zz = robustZ(x, 28, 14);
    let cur: { s: number; e: number; peak: number; z: number } | null = null;
    zz.forEach((z, j) => {
      const prior = x.slice(Math.max(0, j - 28), j);
      const med = prior.length ? median(prior) : 0;
      // The share must move too: a pure volume burst raises every count and is not a sentiment spike.
      const i = idxM[j];
      const share = g.m[i] ? x[j] / g.m[i] : 0;
      const priorIdx = idxM.slice(Math.max(0, j - 28), j);
      const priorShare = median(priorIdx.map((k) => (g.m[k] ? (kind === "negative" ? g.neg[k] : g.pos[k]) / g.m[k] : 0)));
      const hit = z != null && z >= SPIKE_Z && x[j] >= Math.max(5, 2 * med) && share >= priorShare + 0.05;
      if (hit) {
        if (cur && i - cur.e <= 2) { cur.e = i; if ((z as number) > cur.z) { cur.z = z as number; cur.peak = i; } }
        else { if (cur) events.push({ kind, ...cur }); cur = { s: i, e: i, peak: i, z: z as number }; }
      }
    });
    if (cur) events.push({ kind, ...(cur as { s: number; e: number; peak: number; z: number }) });
  }
  const top = [...events.filter((e) => e.kind === "negative").sort((a, b) => b.z - a.z).slice(0, 4), ...events.filter((e) => e.kind === "positive").sort((a, b) => b.z - a.z).slice(0, 4)];
  const spikeStarts = events.map((e) => e.s);
  const anchors: number[] = [];
  for (let a = Math.max(i0, 28); a < g.N; a++) if (!spikeStarts.some((s) => Math.abs(s - a) <= 21)) anchors.push(a);
  const placebo = Array.from({ length: 7 }, (_, k) => {
    const v = anchors.map((a) => relAt(a, k)?.rel).filter((x): x is number => x != null && isFinite(x)).sort((a, b) => a - b);
    return v.length >= 20 ? { lo: quantile(v, 0.05), hi: quantile(v, 0.95) } : null;
  });

  for (const e of top) {
    let m = 0, p = 0, n = 0;
    for (let i = e.s; i <= e.e; i++) { m += g.m[i]; p += g.pos[i]; n += g.neg[i]; }
    const prior = idxM.filter((i) => i < e.s && i >= e.s - 28).map((i) => g.m[i]);
    const th = new Map<string, number>();
    for (let i = e.s; i <= e.e; i++) for (const [k, v] of g.themes.get(i) ?? []) th.set(k, (th.get(k) ?? 0) + v);
    const rows = Array.from({ length: 7 }, (_, k) => {
      const v = relAt(e.s, k);
      return { week: k, rate: v ? r2(v.rate) : null, relPct: v?.rel == null ? null : r1(v.rel), lo: v?.lo == null ? null : r1(v.lo), hi: v?.hi == null ? null : r1(v.hi), placeboLo: placebo[k] ? r1(placebo[k]!.lo) : null, placeboHi: placebo[k] ? r1(placebo[k]!.hi) : null };
    });
    const have = rows.filter((r) => r.relPct != null);
    const bl = avgDaily(e.s);
    const inDemand = e.s - 28 >= firstDemandIdx;
    out.push({
      kind: e.kind,
      start: fromNum(g.start + e.s),
      end: fromNum(g.start + e.e),
      peak: fromNum(g.start + e.peak),
      z: r1(e.z),
      mentions: m,
      net: m ? r1(netOf(p, n, m)) : null,
      baselineMentions: r1(prior.length ? prior.reduce((s, v) => s + v, 0) / prior.length : 0),
      themes: [...th.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k),
      samples: [],
      study: have.length ? rows : null,
      baselineRate: bl.s >= 200 && inDemand ? r2((1000 * bl.a) / bl.s) : null,
      minRelPct: have.length ? Math.min(...have.map((r) => r.relPct as number)) : null,
      ...(have.length ? {} : { studyNote: inDemand ? "Too recent — follow-up weeks are not complete yet." : "Before first-party demand data starts, so there is no baseline to compare." }),
    });
  }
  void inp;
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Attach up to 3 example snippets to each spike (same sentiment, spike days). */
export async function attachSamples(q: Q, tenantId: string, rep: SentimentReport) {
  for (const s of rep.spikes) {
    const label: Label = s.kind === "negative" ? "negative" : "positive";
    const rows = await q.q<{ text: string; title: string | null; url: string | null; domain: string | null; sentiment: Label; source: string }>(
      `select text, title, url, domain, sentiment, source from brand_mention_samples
        where tenant_id = $1 and date between $2::date and $3::date and sentiment = $4 and source = any($5::text[])
        order by date, fetched_at limit 3`,
      [tenantId, s.start, s.end, label, rep.sourcesUsed],
    );
    s.samples = rows;
  }
  return rep;
}

/** Load + analyse + samples, all in the caller's tx (pure CPU otherwise — no network). */
export async function computeReport(q: Q, tenantId: string, o: Opts & { days?: number } = {}) {
  const inp = await loadInputs(q, tenantId, { days: o.days });
  const rep = await analyse(inp, o);
  return attachSamples(q, tenantId, rep);
}
