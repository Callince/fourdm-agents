import "server-only";
import { tx, type Q } from "@/server/db";
import { quantile, rng } from "@/server/assessments/stats";
import { listEvents } from "./store";
import { diso, dnum, dow, todayIST, weekStart } from "./dates";
import {
  METRICS, familyOf, type Analysis, type CalendarEvent, type CurvePoint, type EventStudy, type Lift, type Maturity, type Metric,
  type MetricStudy, type Phase, type StudySummary, type WeddingMetric, type WeddingResult,
} from "./types";

/**
 * Festival Timing engine — every number is computed here in code; the LLM never sees raw rows.
 *
 * DATA (read-only): event_rollup (sessions / engaged_sessions by geo_region, geo_action),
 * session_rollup (product-research sessions), leads (created_at × region), deal_outcomes
 * (won, recorded_at × the lead's region). Day buckets are IST calendar dates.
 *
 * METHOD — an event study per event family × region:
 *  • Window: day −42 … +14 relative to each event start (k = 0 is the first festival day).
 *  • Baseline: days within ±8 weeks of the window, outside the window itself, outside the first 7 days
 *    of tracking, and outside the exclusion zone of every other enabled event touching the region
 *    (purchase festivals −21/+7 days, sales −10/+3, launches/subsidy/custom −14/+7, non-purchase
 *    festivals −3/+2), keeping only days with the same wedding-season status as the event start.
 *    Expected(day) = local level × weekday factor (national weekday profile of that
 *    metric, shrunk toward 1). With clean days on both sides the level is interpolated linearly across
 *    the window (absorbs growth trends); with one side it is flat.
 *  • Natural control: for a regional event (Onam → Kerala), regions that do not celebrate it and have
 *    no differential event overlapping the window (nor a differential wedding season within ±8 weeks). Lift = difference-in-differences on the log scale:
 *    (observed_T / expected_T) / (observed_C / expected_C) − 1. National events (ALL) have no natural
 *    control and use the baseline-only lift, labelled as such.
 *  • Uncertainty: phase lifts get a bootstrap 95% CI (baseline days and window days resampled, treated
 *    and control on the same days; see bootLift). The daily curve is a 7-day centred window with a
 *    quasi-Poisson band (overdispersion estimated on baseline days).
 *  • Pooling: instances of the same family (diwali-2025, diwali-2026 …) are summed day-by-day on k.
 *  • Minimum data: a metric is withheld unless the window has ≥30 events, the baseline ≥20 events on
 *    ≥10 days and ≥50% of the window is observed. Research lead time and peaks are only reported when
 *    the lift's lower bound is above zero.
 *  • Wedding seasons: season vs off-season weekday-adjusted rate ratio per region, festival exclusion
 *    zones removed from both sides, with a DiD against regions that have no wedding season.
 */

const PRE = 42;
const POST = 14;
const PAD = 56;
const WINDOW_LEN = PRE + POST + 1;
const BOOT = 300;
const MIN_REGION_SESSIONS = 60;
const MIN_BASE_DAYS = 10;
const MIN_WINDOW_COUNT = 30;
const MIN_BASE_COUNT = 20;
const MIN_COVERAGE = 0.5;
const MAX_CONTROLS = 8;
/** The first days after tracking starts under-count (tag rollout, consent adoption) — never used as baseline. */
const WARMUP_DAYS = 7;
const ONSET_MIN_LIFT = 10; // %

export const METHOD_CONSTANTS = { PRE, POST, PAD, BOOT, WARMUP_DAYS, MIN_BASE_DAYS, MIN_WINDOW_COUNT, MIN_BASE_COUNT, MIN_COVERAGE, MIN_REGION_SESSIONS, ONSET_MIN_LIFT };

export type SeriesData = {
  from: number;
  n: number;
  regions: { region: string; sessions: number }[];
  y: Map<string, Record<Metric, Float64Array>>;
  /** Weekday factor for each day index, per metric. */
  w: Record<Metric, Float64Array>;
};

const emptyMetrics = (n: number) => Object.fromEntries(METRICS.map((m) => [m, new Float64Array(n)])) as Record<Metric, Float64Array>;

// ── Loading ────────────────────────────────────────────────────────────
export async function loadSeries(q: Q, tenantId: string, asOf: string): Promise<SeriesData> {
  const r = await q.one<{ lo: string | null; hi: string | null }>(
    `select min((started_at at time zone 'Asia/Kolkata')::date)::text lo, max((started_at at time zone 'Asia/Kolkata')::date)::text hi
       from session_rollup where tenant_id = $1`,
    [tenantId],
  );
  const last = dnum(asOf) - 1; // today is partial
  if (!r?.lo || !r.hi) return { from: last, n: 0, regions: [], y: new Map(), w: emptyMetrics(0) };
  const from = Math.max(dnum(r.lo), last - 800);
  const to = Math.min(dnum(r.hi), last);
  const n = to - from + 1;
  if (n <= 0) return { from: last, n: 0, regions: [], y: new Map(), w: emptyMetrics(0) };
  const a = diso(from);
  const b = diso(to);
  const y = new Map<string, Record<Metric, Float64Array>>();
  const put = (region: string | null, m: Metric, d: string, v: number) => {
    if (!region || region === "(none)" || region === "(unknown)") return;
    const i = dnum(d) - from;
    if (i < 0 || i >= n) return;
    let rec = y.get(region);
    if (!rec) y.set(region, (rec = emptyMetrics(n)));
    rec[m][i] += v;
  };
  const ts = `($2::date::timestamp at time zone 'Asia/Kolkata')`;
  const te = `(($3::date + 1)::timestamp at time zone 'Asia/Kolkata')`;
  for (const row of await q.q<{ d: string; metric: string; region: string; v: number }>(
    `select (period_start at time zone 'Asia/Kolkata')::date::text d, metric, dim_value region, sum(value)::float v
       from event_rollup
      where tenant_id = $1 and period = 'day' and metric in ('sessions','engaged_sessions') and dim_key = 'geo_region'
        and period_start >= $2::date - 1 and period_start < $3::date + 2
      group by 1, 2, 3`,
    [tenantId, a, b],
  )) put(row.region, row.metric === "sessions" ? "sessions" : "engaged", row.d, row.v);
  for (const row of await q.q<{ d: string; region: string; v: number }>(
    `select (period_start at time zone 'Asia/Kolkata')::date::text d, split_part(dim_value, '|', 1) region, sum(value)::float v
       from event_rollup
      where tenant_id = $1 and period = 'day' and metric = 'geo_action' and period_start >= $2::date - 1 and period_start < $3::date + 2
      group by 1, 2`,
    [tenantId, a, b],
  )) put(row.region, "intent", row.d, row.v);
  for (const row of await q.q<{ d: string; region: string; v: number }>(
    `select (started_at at time zone 'Asia/Kolkata')::date::text d, geo_region region,
            count(*) filter (where cardinality(products) > 0 or comparisons > 0 or downloads > 0 or calc_uses > 0)::float v
       from session_rollup
      where tenant_id = $1 and started_at >= ${ts} and started_at < ${te} and geo_region is not null
      group by 1, 2`,
    [tenantId, a, b],
  )) put(row.region, "research", row.d, row.v);
  for (const row of await q.q<{ d: string; region: string; v: number }>(
    `select (created_at at time zone 'Asia/Kolkata')::date::text d, region, count(*)::float v
       from leads where tenant_id = $1 and created_at >= ${ts} and created_at < ${te} and region is not null group by 1, 2`,
    [tenantId, a, b],
  )) put(row.region, "leads", row.d, row.v);
  for (const row of await q.q<{ d: string; region: string; v: number }>(
    `select (o.recorded_at at time zone 'Asia/Kolkata')::date::text d, l.region, count(*)::float v
       from deal_outcomes o join leads l on l.id = o.lead_id and l.tenant_id = o.tenant_id
      where o.tenant_id = $1 and o.converted and o.recorded_at >= ${ts} and o.recorded_at < ${te} and o.recorded_at <= now() and l.region is not null
      group by 1, 2`,
    [tenantId, a, b],
  )) put(row.region, "deals", row.d, row.v);

  const regions = [...y.entries()].map(([region, rec]) => ({ region, sessions: Math.round(rec.sessions.reduce((s, v) => s + v, 0)) })).sort((p, q2) => q2.sessions - p.sessions);
  // National weekday profile per metric, shrunk toward 1 (4 pseudo-days at the overall mean).
  const w = emptyMetrics(n);
  for (const m of METRICS) {
    const sum = Array(7).fill(0);
    const cnt = Array(7).fill(0);
    let tot = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (const rec of y.values()) v += rec[m][i];
      sum[dow(from + i)] += v;
      cnt[dow(from + i)]++;
      tot += v;
    }
    const mean = tot / n;
    let f = Array(7).fill(1);
    if (mean > 0) {
      f = f.map((_, d) => (cnt[d] ? (sum[d] + 4 * mean) / (cnt[d] + 4) / mean : 1));
      const avg = f.reduce((s, x) => s + x, 0) / 7;
      f = f.map((x) => x / avg);
    }
    for (let i = 0; i < n; i++) w[m][i] = f[dow(from + i)];
  }
  return { from, n, regions, y, w };
}

// ── Helpers ────────────────────────────────────────────────────────────
export const touches = (e: Pick<CalendarEvent, "regions">, r: string) => e.regions.includes("ALL") || e.regions.includes(r);

/** Days before/after an event that other studies treat as "affected" and keep out of their baseline. */
export function exclusionPad(e: Pick<CalendarEvent, "kind" | "purchase">): [number, number] {
  if (e.kind === "wedding_season") return [0, 0];
  if (!e.purchase) return [3, 2];
  return ({ festival: [21, 7], sale: [10, 3], launch: [14, 7], subsidy: [14, 7], custom: [14, 7] } as Record<string, [number, number]>)[e.kind] ?? [14, 7];
}

function hashSeed(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const r1 = (x: number) => Math.round(x * 10) / 10;
const pctOf = (x: number) => r1(x * 100);

type Inst = {
  ev: CalendarEvent;
  s: number;
  /** Clean baseline day indices before and after the window (base = both). */
  pre: number[];
  post: number[];
  base: number[];
  win: { k: number; i: number }[];
};

/**
 * Local baseline level at day index i: when there are clean days on both sides of the window the
 * level is interpolated linearly between the two sides (absorbs growth/decline trends); otherwise flat.
 */
function levelFn(pre: number[], post: number[], y: Float64Array, w: Float64Array): ((i: number) => number) | null {
  const side = (idx: number[]) => {
    let sy = 0, sw = 0, st = 0;
    for (const i of idx) { sy += y[i]; sw += w[i]; st += i; }
    return { sy, sw, t: idx.length ? st / idx.length : 0, n: idx.length };
  };
  const a = side(pre), z = side(post);
  if (a.n >= 5 && z.n >= 5 && a.sw > 0 && z.sw > 0 && z.t > a.t) {
    const la = a.sy / a.sw, lz = z.sy / z.sw;
    const slope = (lz - la) / (z.t - a.t);
    return (i) => Math.max(0, la + slope * (i - a.t));
  }
  const sw = a.sw + z.sw;
  if (sw <= 0) return null;
  const lvl = (a.sy + z.sy) / sw;
  return () => lvl;
}

type Built = { yT: Float64Array; yC: Float64Array | null; w: Float64Array };

function buildArrays(data: SeriesData, region: string, controls: string[], m: Metric): Built {
  const yT = data.y.get(region)?.[m] ?? new Float64Array(data.n);
  let yC: Float64Array | null = null;
  if (controls.length) {
    yC = new Float64Array(data.n);
    for (const c of controls) {
      const a = data.y.get(c)?.[m];
      if (a) for (let i = 0; i < data.n; i++) yC[i] += a[i];
    }
  }
  return { yT, yC, w: data.w[m] };
}

type Sums = { YT: number; ET: number; YC: number; EC: number };

/** Pooled observed/expected for treated and control over the chosen window positions of each instance. */
function sums(insts: Inst[], b: Built, winPos: number[][], baseSel?: (len: number) => number[], winSel?: (pos: number[]) => number[]): Sums {
  let YT = 0, ET = 0, YC = 0, EC = 0;
  insts.forEach((inst, j) => {
    const pre = baseSel ? baseSel(inst.pre.length).map((p) => inst.pre[p]) : inst.pre;
    const post = baseSel ? baseSel(inst.post.length).map((p) => inst.post[p]) : inst.post;
    const lT = levelFn(pre, post, b.yT, b.w);
    if (!lT) return;
    const lC = b.yC ? levelFn(pre, post, b.yC, b.w) : null;
    const pos = winSel ? winSel(winPos[j]) : winPos[j];
    for (const p of pos) {
      const i = inst.win[p].i;
      YT += b.yT[i];
      ET += lT(i) * b.w[i];
      if (b.yC && lC) { YC += b.yC[i]; EC += lC(i) * b.w[i]; }
    }
  });
  return { YT, ET, YC, EC };
}
const liftOf = (s: Sums, did: boolean) => {
  if (s.ET <= 0) return NaN;
  if (!did) return s.YT / s.ET - 1;
  if (s.EC <= 0 || s.YC <= 0) return NaN;
  return s.YT / s.ET / (s.YC / s.EC) - 1;
};

function blockPick(rand: () => number) {
  return (pos: number[]) => {
    const L = pos.length;
    if (L <= 1) return pos.slice();
    const bl = Math.min(7, L);
    const out: number[] = [];
    while (out.length < L) {
      const st = Math.floor(rand() * L);
      for (let j = 0; j < bl && out.length < L; j++) out.push(pos[(st + j) % L]);
    }
    return out;
  };
}
const iidPick = (rand: () => number) => (len: number) => Array.from({ length: len }, () => Math.floor(rand() * len));

/**
 * Bootstrap CI for a phase lift. Each replicate resamples the clean baseline days (iid, pre and post
 * sides separately — this carries the uncertainty of the baseline level and trend) and the phase's
 * window days (iid, treated and control on the same days; deviations rescaled by √(L/(L−1)) for the
 * finite-sample bias). Phases shorter than 7 days can't be resampled meaningfully, so their window
 * totals get a quasi-Poisson draw with the overdispersion measured on the baseline instead.
 * Calibrated on null synthetic series (see scripts/festival-test.mts): ~5% of pseudo-events significant.
 */
function bootLift(insts: Inst[], b: Built, winPos: number[][], did: boolean, seed: number, phi: { T: number; C: number }): Lift | null {
  if (!winPos.some((p) => p.length)) return null;
  const point = sums(insts, b, winPos);
  const lift = liftOf(point, did);
  if (!isFinite(lift)) return null;
  const rand = rng(seed);
  const bp = iidPick(rand);
  const L = winPos.reduce((s, p) => s + p.length, 0);
  const parametric = L < 7;
  const wp = (pos: number[]) => pos.map(() => pos[Math.floor(rand() * pos.length)]);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const scale = parametric ? 1 : Math.sqrt(L / (L - 1));
  const reps: number[] = [];
  for (let i = 0; i < BOOT; i++) {
    const s = sums(insts, b, winPos, bp, parametric ? undefined : wp);
    if (parametric) {
      s.YT = Math.max(0, s.YT + Math.sqrt(phi.T * Math.max(1, s.YT)) * gauss());
      if (did) s.YC = Math.max(0, s.YC + Math.sqrt(phi.C * Math.max(1, s.YC)) * gauss());
    }
    const v = liftOf(s, did);
    if (isFinite(v)) reps.push(lift + (v - lift) * scale);
  }
  if (reps.length < BOOT / 2) return null;
  reps.sort((x, z) => x - z);
  const lo = quantile(reps, 0.025), hi = quantile(reps, 0.975);
  const expected = did ? point.ET * (point.YC / point.EC) : point.ET;
  return { lift: pctOf(lift), lo: pctOf(lo), hi: pctOf(hi), significant: lo > 0 || hi < 0, observed: Math.round(point.YT), expected: r1(expected) };
}

/** Overdispersion (quasi-Poisson φ) of a series around its baseline expectation. */
function dispersion(insts: Inst[], y: Float64Array, w: Float64Array) {
  let s = 0, N = 0;
  for (const inst of insts) {
    const lvl = levelFn(inst.pre, inst.post, y, w);
    if (!lvl) continue;
    for (const i of inst.base) {
      const e = lvl(i) * w[i];
      if (e > 0) { s += (y[i] - e) ** 2 / e; N++; }
    }
    N -= inst.pre.length >= 5 && inst.post.length >= 5 ? 2 : 1;
  }
  return N > 0 ? Math.min(25, Math.max(1, s / N)) : 1;
}

function phaseRanges(durDays: number): Record<Phase, [number, number] | null> {
  const d = Math.max(1, Math.min(durDays, POST + 1));
  return {
    early: [-PRE, -22],
    ramp: [-21, -1],
    event: [0, d - 1],
    after: d <= POST ? [d, POST] : null,
    overall: [-PRE, POST],
  };
}

function studyMetric(data: SeriesData, insts: Inst[], region: string, controls: string[], m: Metric, durDays: number, seedKey: string): MetricStudy {
  const b = buildArrays(data, region, controls, m);
  const empty: MetricStudy = { metric: m, status: "insufficient", method: "baseline", phases: {}, curve: [], peakK: null, peakLift: null, onsetDays: null, windowCount: 0, baselineCount: 0 };
  let baseDays = 0, baseT = 0, baseC = 0, winT = 0, winC = 0, cover = 0;
  for (const inst of insts) {
    baseDays += inst.base.length;
    for (const i of inst.base) { baseT += b.yT[i]; if (b.yC) baseC += b.yC[i]; }
    for (const { i } of inst.win) { winT += b.yT[i]; if (b.yC) winC += b.yC[i]; }
    cover = Math.max(cover, inst.win.length / WINDOW_LEN);
  }
  empty.windowCount = Math.round(winT);
  empty.baselineCount = Math.round(baseT);
  const why: string[] = [];
  if (cover < MIN_COVERAGE) why.push(`only ${Math.round(cover * 100)}% of the −42…+14 window is in the data`);
  if (baseDays < MIN_BASE_DAYS) why.push(`${baseDays} clean baseline days (need ${MIN_BASE_DAYS})`);
  if (baseT < MIN_BASE_COUNT) why.push(`${Math.round(baseT)} events in the baseline (need ${MIN_BASE_COUNT})`);
  if (winT < MIN_WINDOW_COUNT) why.push(`${Math.round(winT)} events in the window (need ${MIN_WINDOW_COUNT})`);
  if (why.length) return { ...empty, reason: why.join("; ") };
  const did = !!b.yC && baseC >= MIN_BASE_COUNT && winC >= MIN_WINDOW_COUNT;
  if (!did) b.yC = null;

  const phiT = dispersion(insts, b.yT, b.w);
  const phiC = b.yC ? dispersion(insts, b.yC, b.w) : 1;
  const ranges = phaseRanges(durDays);
  const phases: MetricStudy["phases"] = {};
  (Object.keys(ranges) as Phase[]).forEach((ph, pi) => {
    const rg = ranges[ph];
    if (!rg) return;
    const winPos = insts.map((inst) => inst.win.map((x, p) => (x.k >= rg[0] && x.k <= rg[1] ? p : -1)).filter((p) => p >= 0));
    const l = bootLift(insts, b, winPos, did, hashSeed(`${seedKey}|${m}|${pi}`), { T: phiT, C: phiC });
    if (l) phases[ph] = l;
  });

  // Daily curve: 7-day centred window, quasi-Poisson band.
  let SyT = 0, SyC = 0;
  for (const inst of insts) for (const i of inst.base) { SyT += b.yT[i]; if (b.yC) SyC += b.yC[i]; }
  const curve: CurvePoint[] = [];
  for (let k = -PRE; k <= POST; k++) {
    const winPos = insts.map((inst) => inst.win.map((x, p) => (Math.abs(x.k - k) <= 3 ? p : -1)).filter((p) => p >= 0));
    const hasDay = insts.some((inst) => inst.win.some((x) => x.k === k));
    const s = sums(insts, b, winPos);
    if (!hasDay || s.ET <= 0 || (did && (s.EC <= 0 || s.YC <= 0))) {
      curve.push({ k, lift: null, lo: null, hi: null, observed: 0, expected: 0 });
      continue;
    }
    const point = liftOf(s, did);
    const lr = Math.log((s.YT + 0.5) / s.ET) - (did ? Math.log((s.YC + 0.5) / s.EC) : 0);
    const v = phiT * (1 / (s.YT + 0.5) + 1 / (SyT + 0.5)) + (did ? phiC * (1 / (s.YC + 0.5) + 1 / (SyC + 0.5)) : 0);
    const sdv = Math.sqrt(v);
    curve.push({ k, lift: pctOf(point), lo: pctOf(Math.exp(lr - 1.96 * sdv) - 1), hi: pctOf(Math.exp(lr + 1.96 * sdv) - 1), observed: Math.round(s.YT), expected: r1(did ? s.ET * (s.YC / s.EC) : s.ET) });
  }

  // Peak (research: on or before the event; others: anywhere in the window) and onset.
  const peakRange: [number, number] = m === "research" || m === "sessions" || m === "engaged" ? [-PRE, 0] : [-PRE, POST];
  let peak: CurvePoint | null = null;
  for (const c of curve) if (c.lift != null && c.k >= peakRange[0] && c.k <= peakRange[1] && (!peak || c.lift > peak.lift!)) peak = c;
  let onsetDays: number | null = null;
  let peakK: number | null = null;
  let peakLift: number | null = null;
  if (peak && peak.lift != null && peak.lo != null && peak.lo > 0 && peak.lift >= ONSET_MIN_LIFT) {
    peakK = peak.k;
    peakLift = peak.lift;
    if (peak.k <= 0) {
      // "Starts rising": walk back from the peak while the smoothed lift stays above a fifth of the peak (and ≥10%).
      const tau = Math.max(ONSET_MIN_LIFT, 0.2 * peak.lift);
      const at = (k: number) => curve[k + PRE];
      let k0 = peak.k;
      while (k0 - 1 >= -PRE && at(k0 - 1).lift != null && at(k0 - 1).lift! >= tau) k0--;
      const ramp = phases.ramp;
      // Require the pre-event lift itself to be distinguishable from zero before calling a lead time.
      // A rise that is already under way at day −42 has no measurable start inside the window (censored).
      if (ramp?.significant && ramp.lift > 0 && k0 > -PRE) onsetDays = -k0;
    }
  }
  return { metric: m, status: "ok", method: did ? "did" : "baseline", phases, curve, peakK, peakLift, onsetDays, windowCount: Math.round(winT), baselineCount: Math.round(baseT) };
}

type StudyInput = { family: string; events: CalendarEvent[] };

function mkWedMask(data: SeriesData, wed: CalendarEvent[]) {
  const cache = new Map<string, Uint8Array>();
  return (r: string) => {
    let m = cache.get(r);
    if (m) return m;
    m = new Uint8Array(data.n);
    for (const e of wed) {
      if (!touches(e, r)) continue;
      const a = Math.max(0, dnum(e.start) - data.from), z = Math.min(data.n - 1, dnum(e.end) - data.from);
      for (let i = a; i <= z; i++) m[i] = 1;
    }
    cache.set(r, m);
    return m;
  };
}

function mkMask(data: SeriesData, others: CalendarEvent[]) {
  const cache = new Map<string, Uint8Array>();
  return (r: string) => {
    let m = cache.get(r);
    if (m) return m;
    m = new Uint8Array(data.n);
    for (const e of others) {
      if (e.kind === "wedding_season" || !touches(e, r)) continue;
      const [pre, post] = exclusionPad(e);
      const a = Math.max(0, dnum(e.start) - pre - data.from), z = Math.min(data.n - 1, dnum(e.end) + post - data.from);
      for (let i = a; i <= z; i++) m[i] = 1;
    }
    cache.set(r, m);
    return m;
  };
}

function studyFamily(data: SeriesData, nonWed: CalendarEvent[], mask: (r: string) => Uint8Array, input: StudyInput, region: string, dataRegions: string[], wed: CalendarEvent[] = []): EventStudy | null {
  const wedMask = mkWedMask(data, wed);
  const { family } = input;
  const to = data.from + data.n - 1;
  const instances = input.events.filter((e) => touches(e, region) && dnum(e.start) - PRE <= to && dnum(e.start) + POST >= data.from);
  if (!instances.length) return null;
  const isAll = input.events.some((e) => e.regions.includes("ALL"));
  const windows = instances.map((e) => [dnum(e.start) - PRE, dnum(e.start) + POST] as [number, number]);
  let controls: string[] = [];
  if (!isAll) {
    controls = dataRegions.filter((c) => {
      if (c === region || input.events.some((e) => touches(e, c))) return false;
      // A differential event (hits the control but not the treated region) during the window would bias the DiD —
      // and so would a differential wedding season anywhere in the window or its ±8-week baseline span.
      const festDiff = nonWed.some((e) => {
        if (familyOf(e.key) === family || !touches(e, c) || touches(e, region)) return false;
        const [pre, post] = exclusionPad(e);
        const a = dnum(e.start) - pre, z = dnum(e.end) + post;
        return windows.some(([w0, w1]) => a <= w1 && z >= w0);
      });
      const wedDiff = wed.some((e) => touches(e, c) !== touches(e, region) && windows.some(([w0, w1]) => dnum(e.start) <= w1 + PAD && dnum(e.end) >= w0 - PAD));
      return !festDiff && !wedDiff;
    });
  }
  const mT = mask(region);
  // Wedding seasons move demand for months: keep only baseline days with the same season status as the event start.
  const wT = !input.events.some((e) => e.kind === "wedding_season") ? wedMask(region) : null;
  const wedAt = (d: number) => (wT && d - data.from >= 0 && d - data.from < data.n ? wT[d - data.from] : 0);
  const baseFor = (e: CalendarEvent, ctl: string[]) => {
    const s = dnum(e.start);
    const pre: number[] = [], post: number[] = [];
    for (let d = s - PRE - PAD; d <= s + POST + PAD; d++) {
      if (d >= s - PRE && d <= s + POST) continue;
      const i = d - data.from;
      if (i < WARMUP_DAYS || i >= data.n || mT[i]) continue;
      if (wT && wT[i] !== wedAt(s)) continue;
      if (ctl.some((c) => mask(c)[i])) continue;
      (d < s ? pre : post).push(i);
    }
    return { pre, post, base: [...pre, ...post] };
  };
  // Keep the controls that cost the treated baseline the fewest days.
  if (controls.length) {
    const baseT = instances.reduce((s, e) => s + baseFor(e, []).base.length, 0);
    const cost = controls.map((c) => ({ c, lost: instances.reduce((s, e) => s + baseFor(e, []).base.filter((i) => mask(c)[i]).length, 0) })).sort((a, z) => a.lost - z.lost);
    const kept: string[] = [];
    for (const { c } of cost) {
      if (kept.length >= MAX_CONTROLS) break;
      const next = [...kept, c];
      const nb = instances.reduce((s, e) => s + baseFor(e, next).base.length, 0);
      if (nb >= Math.max(0.7 * baseT, Math.min(MIN_BASE_DAYS, baseT))) kept.push(c);
    }
    controls = kept;
  }
  const insts: Inst[] = instances.map((e) => {
    const s = dnum(e.start);
    const win: Inst["win"] = [];
    for (let k = -PRE; k <= POST; k++) {
      const i = s + k - data.from;
      if (i >= 0 && i < data.n) win.push({ k, i });
    }
    return { ev: e, s, ...baseFor(e, controls), win };
  }).filter((x) => x.win.length > 0);
  if (!insts.length) return null;

  const latest = insts[insts.length - 1].ev;
  const dur = dnum(latest.end) - dnum(latest.start) + 1;
  const seedKey = `${family}|${region}`;
  const metrics = Object.fromEntries(METRICS.map((m) => [m, studyMetric(data, insts, region, controls, m, dur, seedKey)])) as Record<Metric, MetricStudy>;
  const researchMetric: Metric = metrics.research.status === "ok" ? "research" : "sessions";
  const anyOk = METRICS.some((m) => metrics[m].status === "ok");
  // When everything is withheld, still report the design that would be used (and its controls).
  const method: EventStudy["method"] = isAll || !controls.length ? "baseline" : !anyOk || metrics[researchMetric].method === "did" ? "did" : "baseline";
  if (anyOk && !METRICS.some((m) => metrics[m].method === "did")) controls = [];

  const baseDays = insts.reduce((s, x) => s + x.base.length, 0);
  const coverage = Math.max(...insts.map((x) => x.win.length / WINDOW_LEN));
  const sess = metrics.sessions;
  const twoSided = insts.some((x) => x.pre.length >= 5 && x.post.length >= 5);
  const trendSafe = metrics[researchMetric].method === "did" || twoSided;
  let maturity: Maturity;
  let maturityWhy: string;
  if (sess.status !== "ok") {
    maturity = "insufficient";
    maturityWhy = `Withheld: ${sess.reason ?? "not enough data"}.`;
  } else {
    const thin: string[] = [];
    if (baseDays < 21) thin.push(`${baseDays} baseline days`);
    if (coverage < 0.8) thin.push(`${Math.round(coverage * 100)}% of the window observed`);
    if (sess.windowCount < 300) thin.push(`${sess.windowCount} sessions in the window`);
    if (!trendSafe) thin.push("baseline on one side only and no control region, so a trend can't be separated from the event");
    maturity = thin.length ? "thin" : insts.length >= 2 ? "solid" : "usable";
    maturityWhy = thin.length ? `Thin: ${thin.join(", ")}.` : insts.length >= 2 ? `${insts.length} years pooled with a clean baseline.` : "One year of data; pooling more years will tighten the estimate.";
  }
  const rm = metrics[researchMetric];
  const researchLeadDays = maturity === "insufficient" || !trendSafe ? null : rm.onsetDays;
  // Same measurement when the design can't rule out a trend (national event, one-sided baseline): shown, but labelled provisional.
  const provisionalLeadDays = maturity !== "insufficient" && !trendSafe ? rm.onsetDays : null;
  // Other enabled events touching this region that start inside this event's window — they share its lift.
  const overlaps = [...new Set(nonWed.filter((e) => familyOf(e.key) !== family && touches(e, region) && windows.some(([w0, w1]) => dnum(e.start) >= w0 && dnum(e.start) <= w1)).map((e) => e.name))];
  const researchPeakDaysBefore = maturity !== "insufficient" && rm.peakK != null && rm.peakK <= 0 ? -rm.peakK : null;
  const leadPeakK = metrics.leads.peakK;
  const dealPeakK = metrics.deals.peakK;
  const name = latest.name;
  const label = researchMetric === "research" ? "Product research" : "Site sessions";
  const vs = method === "did" ? ` (vs ${controls.slice(0, 3).join(", ")}${controls.length > 3 ? " …" : ""})` : " (vs its own baseline — national event, no natural control)";
  const summary = maturity === "insufficient"
    ? `Not enough data yet to measure ${name} in ${region}.`
    : researchLeadDays != null
      ? `${label} starts rising about ${researchLeadDays} days before ${name} in ${region}${researchPeakDaysBefore != null ? `, peaking ${researchPeakDaysBefore === 0 ? "on the first day" : `${researchPeakDaysBefore} days before`}` : ""}${vs}.`
      : provisionalLeadDays != null
        ? `${label} appears to start rising about ${provisionalLeadDays} days before ${name} in ${region}${vs} — provisional: with baseline days on one side only, a trend can't be ruled out.`
        : `No pre-event rise in ${label.toLowerCase()} that is distinguishable from noise for ${name} in ${region}${vs}.`;
  return {
    family, name, kind: latest.kind, purchase: latest.purchase, region,
    instances: insts.map((x) => ({ key: x.ev.key, start: x.ev.start, end: x.ev.end, coverage: r1(x.win.length / WINDOW_LEN), baselineDays: x.base.length, verified: x.ev.verified, source: x.ev.source })),
    method, controls, maturity, maturityWhy, trendSafe, overlaps, metrics, researchMetric, researchLeadDays, provisionalLeadDays, researchPeakDaysBefore, leadPeakK, dealPeakK, summary,
  };
}

// ── Wedding seasons ────────────────────────────────────────────────────
function weddingStudy(data: SeriesData, wed: CalendarEvent[], mask: (r: string) => Uint8Array, region: string, dataRegions: string[]): WeddingResult | null {
  const to = data.from + data.n - 1;
  const inData = (e: CalendarEvent) => dnum(e.start) <= to && dnum(e.end) >= data.from;
  const ws = wed.filter((e) => touches(e, region) && inData(e));
  if (!ws.length) return null;
  const season = new Uint8Array(data.n);
  for (const e of ws) for (let d = Math.max(dnum(e.start), data.from); d <= Math.min(dnum(e.end), to); d++) season[d - data.from] = 1;
  const m = mask(region);
  const S: number[] = [], O: number[] = [];
  for (let i = WARMUP_DAYS; i < data.n; i++) if (!m[i]) (season[i] ? S : O).push(i);
  const controls = dataRegions.filter((c) => c !== region && !wed.some((e) => touches(e, c) && inData(e))).slice(0, MAX_CONTROLS);
  const out: WeddingResult = { region, seasons: ws.map((e) => ({ key: e.key, name: e.name, start: e.start, end: e.end })), seasonDays: S.length, offDays: O.length, controls, metrics: {} };
  for (const met of ["sessions", "research", "leads", "deals"] as Metric[]) {
    const b = buildArrays(data, region, controls, met);
    const rate = (y: Float64Array, idx: number[]) => { let a = 0, w = 0; for (const i of idx) { a += y[i]; w += b.w[i]; } return w > 0 ? a / w : NaN; };
    const cnt = (y: Float64Array, idx: number[]) => idx.reduce((s, i) => s + y[i], 0);
    const na: WeddingMetric = { status: "insufficient", ratio: null, lo: null, hi: null, didRatio: null, didLo: null, didHi: null, significant: false };
    if (S.length < 14 || O.length < 14) { out.metrics[met] = { ...na, reason: `${S.length} season / ${O.length} off-season clean days (need 14 each)` }; continue; }
    const cS = cnt(b.yT, S), cO = cnt(b.yT, O);
    if (cS + cO < 30 || cS < 10 || cO < 10) { out.metrics[met] = { ...na, reason: `${Math.round(cS)} in season / ${Math.round(cO)} off season (need 10+ each, 30 total)` }; continue; }
    const hasC = !!b.yC && cnt(b.yC, S) >= 10 && cnt(b.yC, O) >= 10;
    const est = (s: number[], o: number[]) => {
      const rt = rate(b.yT, s) / rate(b.yT, o);
      const rc = hasC ? rate(b.yC!, s) / rate(b.yC!, o) : NaN;
      return [rt, rt / rc];
    };
    const [pt, pd] = est(S, O);
    const rand = rng(hashSeed(`wed|${region}|${met}`));
    const pick = blockPick(rand);
    const rr: number[] = [], dd: number[] = [];
    for (let i = 0; i < BOOT; i++) {
      const [a, z] = est(pick(S), pick(O));
      if (isFinite(a)) rr.push(a);
      if (isFinite(z)) dd.push(z);
    }
    rr.sort((a, z) => a - z);
    dd.sort((a, z) => a - z);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const lo = rr.length ? quantile(rr, 0.025) : NaN, hi = rr.length ? quantile(rr, 0.975) : NaN;
    const dLo = dd.length > BOOT / 2 ? quantile(dd, 0.025) : NaN, dHi = dd.length > BOOT / 2 ? quantile(dd, 0.975) : NaN;
    const didOk = hasC && isFinite(pd) && isFinite(dLo);
    out.metrics[met] = {
      status: isFinite(pt) ? "ok" : "insufficient",
      ratio: isFinite(pt) ? r2(pt) : null,
      lo: isFinite(lo) ? r2(lo) : null,
      hi: isFinite(hi) ? r2(hi) : null,
      didRatio: didOk ? r2(pd) : null,
      didLo: didOk ? r2(dLo) : null,
      didHi: didOk ? r2(dHi) : null,
      // The controlled (DiD) interval decides significance when there is a control; otherwise the raw ratio does.
      significant: didOk ? dLo > 1 || dHi < 1 : isFinite(lo) && (lo > 1 || hi < 1),
    };
  }
  return out;
}

// ── Orchestration ──────────────────────────────────────────────────────
export function analyze(data: SeriesData, events: CalendarEvent[], asOf: string, opts: { families?: string[]; regions?: string[] } = {}): Analysis {
  const enabled = events.filter((e) => e.enabled);
  const nonWed = enabled.filter((e) => e.kind !== "wedding_season");
  const wed = enabled.filter((e) => e.kind === "wedding_season");
  const dataRegions = data.regions.filter((r) => r.sessions >= MIN_REGION_SESSIONS).map((r) => r.region);
  const mask = mkMask(data, nonWed);
  const fams = new Map<string, CalendarEvent[]>();
  for (const e of enabled) {
    const f = familyOf(e.key);
    if (opts.families && !opts.families.includes(f)) continue;
    fams.set(f, [...(fams.get(f) ?? []), e]);
  }
  const studies: EventStudy[] = [];
  if (data.n > 0) {
    for (const [family, evs] of fams) {
      evs.sort((a, z) => a.start.localeCompare(z.start));
      const isAll = evs.some((e) => e.regions.includes("ALL"));
      const regs = isAll ? dataRegions : dataRegions.filter((r) => evs.some((e) => touches(e, r)));
      for (const region of regs) {
        if (opts.regions && !opts.regions.includes(region)) continue;
        const s = studyFamily(data, nonWed, mask, { family, events: evs }, region, dataRegions, wed);
        if (s) studies.push(s);
      }
    }
  }
  const wedding = data.n > 0 ? dataRegions.filter((r) => !opts.regions || opts.regions.includes(r)).map((r) => weddingStudy(data, wed, mask, r, dataRegions)).filter((x): x is WeddingResult => !!x) : [];
  const lo = dnum(asOf) - 400, hi = dnum(asOf) + 120;
  return {
    asOf,
    dataFrom: data.n ? diso(data.from) : null,
    dataTo: data.n ? diso(data.from + data.n - 1) : null,
    days: data.n,
    regions: data.regions,
    studies,
    wedding,
    counts: {
      studies: studies.length,
      measured: studies.filter((s) => s.maturity !== "insufficient").length,
      withheld: studies.filter((s) => s.maturity === "insufficient").length,
      unverifiedInWindow: enabled.filter((e) => !e.verified && dnum(e.start) >= lo && dnum(e.start) <= hi).length,
    },
  };
}

export async function analyzeQ(q: Q, tenantId: string, asOf = todayIST()): Promise<AnalysisBundle & { data: SeriesData }> {
  const events = await listEvents(q, tenantId);
  const data = await loadSeries(q, tenantId, asOf);
  return { analysis: analyze(data, events, asOf), events, data };
}

// In-process cache: the analysis is recomputed when the calendar, the rollups or the outcomes change.
const g = globalThis as unknown as { __apFestCache?: Map<string, { stamp: string; at: number; value: AnalysisBundle }> };
const cache = (g.__apFestCache ??= new Map());
const TTL = 30 * 60_000;

async function stampQ(q: Q, tenantId: string) {
  const r = await q.one<{ s: string }>(
    `select concat_ws('|',
        (select max(finished_at)::text from rollup_runs where tenant_id = $1 and status = 'ok'),
        (select count(*)::text || ':' || coalesce(max(updated_at)::text, '') from calendar_events where tenant_id = $1),
        (select count(*)::text || ':' || coalesce(max(recorded_at)::text, '') from deal_outcomes where tenant_id = $1),
        (select count(*)::text from leads where tenant_id = $1)) s`,
    [tenantId],
  );
  return r?.s ?? "";
}

export type AnalysisBundle = { analysis: Analysis; events: CalendarEvent[] };

/** Cached analysis for a brand. Reads happen in one short tx; the statistics run after it closes (PGlite serialises transactions). */
export async function getAnalysis(tenantId: string, opts: { asOf?: string; fresh?: boolean } = {}): Promise<AnalysisBundle> {
  const asOf = opts.asOf ?? todayIST();
  const loaded = await tx([tenantId], async (q) => {
    const stamp = `${asOf}|${await stampQ(q, tenantId)}`;
    const hit = cache.get(tenantId);
    if (!opts.fresh && hit && hit.stamp === stamp && Date.now() - hit.at < TTL) return { hit: hit.value, stamp };
    return { stamp, events: await listEvents(q, tenantId), data: await loadSeries(q, tenantId, asOf) };
  });
  if ("hit" in loaded && loaded.hit) return loaded.hit;
  const { events, data } = loaded as { events: CalendarEvent[]; data: SeriesData };
  const value = { analysis: analyze(data, events, asOf), events };
  cache.set(tenantId, { stamp: loaded.stamp, at: Date.now(), value });
  return value;
}
/** Same, inside an existing tx (the assessment runs inside computeInternal's tx). */
export async function getAnalysisQ(q: Q, tenantId: string, asOf = todayIST()): Promise<AnalysisBundle> {
  const stamp = `${asOf}|${await stampQ(q, tenantId)}`;
  const hit = cache.get(tenantId);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < TTL) return hit.value;
  const { analysis, events } = await analyzeQ(q, tenantId, asOf);
  const value = { analysis, events };
  cache.set(tenantId, { stamp, at: Date.now(), value });
  return value;
}

export function summarize(s: EventStudy): StudySummary {
  const metrics = Object.fromEntries(Object.entries(s.metrics).map(([m, v]) => {
    const { curve: _c, ...rest } = v;
    void _c;
    return [m, rest];
  })) as StudySummary["metrics"];
  return { ...s, metrics };
}

/** Find a study by family (or any event key in it) and region. */
export function findStudy(a: Analysis, event: string, region: string) {
  const fam = familyOf(event.toLowerCase());
  return a.studies.find((s) => (s.family === fam || s.instances.some((i) => i.key === event)) && s.region.toLowerCase() === region.toLowerCase()) ?? null;
}

/**
 * Pseudo-event study for validation (false-positive control): the same machinery on arbitrary dates.
 * The pseudo event is not added to the calendar, so it excludes nothing from other studies.
 */
export function studyPseudo(data: SeriesData, events: CalendarEvent[], pseudo: { key: string; start: string; end?: string; regions: string[] }, region: string) {
  const enabled = events.filter((e) => e.enabled);
  const nonWed = enabled.filter((e) => e.kind !== "wedding_season");
  const ev: CalendarEvent = { id: "pseudo", key: pseudo.key, name: pseudo.key, start: pseudo.start, end: pseudo.end ?? pseudo.start, regions: pseudo.regions, kind: "festival", purchase: true, source: "custom", verified: true, enabled: true, note: null, updatedAt: "" };
  const dataRegions = data.regions.filter((r) => r.sessions >= MIN_REGION_SESSIONS).map((r) => r.region);
  return studyFamily(data, nonWed, mkMask(data, nonWed), { family: familyOf(ev.key), events: [ev] }, region, dataRegions, enabled.filter((e) => e.kind === "wedding_season"));
}

// ── Covariates for other engines ───────────────────────────────────────
export type CovariateDay = {
  date: string;
  region: string;
  /** An enabled purchase event (festival, sale, launch, subsidy, custom) is running. */
  inEvent: boolean;
  /** Within the default research lead window before a purchase event (festival 21 d, sale 10 d, …). */
  inPreWindow: boolean;
  inWeddingSeason: boolean;
  /** Any enabled event incl. non-purchase festivals. */
  anyEvent: boolean;
  daysToNextPurchaseEvent: number | null;
  nextPurchaseEvent: string | null;
  activeKeys: string[];
};
export type CovariateWeek = { week: string; region: string; eventDays: number; preWindowDays: number; weddingDays: number; minDaysToNext: number | null };

/**
 * Festival covariates for deseasonalising other series (Search-to-Sale, sentiment).
 *   const cov = await festivalCovariates(tenantId, ["Maharashtra","Kerala"], "2026-01-01", "2026-09-30");
 *   cov.daily  → one row per region × date with event / pre-window / wedding indicators and days to the next purchase event
 *   cov.weekly → one row per region × ISO week (Monday) with counts of affected days
 * Use the indicators as regressors (or drop affected days) before comparing periods. Pass `q` to run
 * inside an existing tenant tx. Regions are matched against event regions with "ALL" = every region.
 * Days-to-next looks up to 400 days ahead and considers purchase events only (not wedding seasons).
 */
export async function festivalCovariates(tenantId: string, regions: string[], fromDate: string, toDate: string, opts: { q?: Q } = {}) {
  const run = async (q: Q) => (await listEvents(q, tenantId, { enabledOnly: true }));
  const events = opts.q ? await run(opts.q) : await tx([tenantId], run);
  return covariatesFrom(events, regions, fromDate, toDate);
}

export function covariatesFrom(events: CalendarEvent[], regions: string[], fromDate: string, toDate: string) {
  const a = dnum(fromDate), z = dnum(toDate);
  if (!(z >= a) || z - a > 1500) throw new RangeError("Covariate range must be 0–1500 days");
  const enabled = events.filter((e) => e.enabled);
  const purchase = enabled.filter((e) => e.purchase && e.kind !== "wedding_season").map((e) => ({ e, s: dnum(e.start), t: dnum(e.end), pre: exclusionPad(e)[0] })).sort((x, y) => x.s - y.s);
  const daily: CovariateDay[] = [];
  const weekly = new Map<string, CovariateWeek>();
  for (const region of regions) {
    const pr = purchase.filter((p) => touches(p.e, region));
    const wd = enabled.filter((e) => e.kind === "wedding_season" && touches(e, region)).map((e) => [dnum(e.start), dnum(e.end)] as const);
    const all = enabled.filter((e) => touches(e, region)).map((e) => ({ key: e.key, s: dnum(e.start), t: dnum(e.end) }));
    for (let d = a; d <= z; d++) {
      const active = all.filter((x) => d >= x.s && d <= x.t).map((x) => x.key);
      const inEvent = pr.some((p) => d >= p.s && d <= p.t);
      const inPre = pr.some((p) => d >= p.s - p.pre && d < p.s);
      const inWed = wd.some(([s, t]) => d >= s && d <= t);
      const next = pr.find((p) => p.s >= d && p.s - d <= 400);
      const row: CovariateDay = { date: diso(d), region, inEvent, inPreWindow: inPre, inWeddingSeason: inWed, anyEvent: active.length > 0, daysToNextPurchaseEvent: next ? next.s - d : null, nextPurchaseEvent: next?.e.key ?? null, activeKeys: active };
      daily.push(row);
      const wk = weekStart(row.date);
      const id = `${region}|${wk}`;
      const w = weekly.get(id) ?? { week: wk, region, eventDays: 0, preWindowDays: 0, weddingDays: 0, minDaysToNext: null };
      w.eventDays += inEvent ? 1 : 0;
      w.preWindowDays += inPre ? 1 : 0;
      w.weddingDays += inWed ? 1 : 0;
      if (row.daysToNextPurchaseEvent != null) w.minDaysToNext = w.minDaysToNext == null ? row.daysToNextPurchaseEvent : Math.min(w.minDaysToNext, row.daysToNextPurchaseEvent);
      weekly.set(id, w);
    }
  }
  return { from: fromDate, to: toDate, regions, daily, weekly: [...weekly.values()].sort((x, y) => x.region.localeCompare(y.region) || x.week.localeCompare(y.week)) };
}

