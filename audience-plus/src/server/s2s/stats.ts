/**
 * Search-to-Sale statistics. Pure, dependency-free TypeScript — every number the flagship shows is computed here.
 *
 * The core routine is a PANEL lagged cross-correlation:
 *   - each "cell" (topic × region) contributes two weekly series on a shared week axis: a driver X and an outcome Y;
 *   - both are first-differenced (removes level and linear trend) and z-scored within the cell (so a big state
 *     doesn't drown a small one);
 *   - r(L) = Pearson correlation of the pooled pairs (ΔX_c(w − L), ΔY_c(w)) over every cell c and outcome week w;
 *   - the best lag L* maximises r(L) (the hypothesis is directional: rising X precedes MORE deals);
 *   - significance: block-permutation test of max_L r(L). The week order of ΔX is shuffled in blocks
 *     (same permutation for every cell, so cross-sectional correlation is preserved and within-block
 *     autocorrelation survives), and the maximum over ALL lags is recomputed each time — so choosing the best
 *     lag is paid for in the p-value;
 *   - Granger-style nested OLS F-test at L*: does ΔX(w − L*) improve a model of ΔY(w) that already has ΔY(w − 1)?
 *   - effect size: pooled OLS slope of raw ΔY on raw ΔX(w − L*), expressed per +10 driver units across the scope,
 *     with a cluster bootstrap over cells (or a moving-block bootstrap over weeks when there are < 5 cells).
 */

import { mean, pearson, quantile, rng } from "@/server/assessments/stats";

export { mean, median, quantile, rng } from "@/server/assessments/stats";

// ── distributions ─────────────────────────────────────────────
function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const v of c) ser += v / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betacf(a: number, b: number, x: number) {
  const MAXIT = 300, EPS = 3e-14, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
export function ibeta(a: number, b: number, x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** P(F > f) for F(d1, d2). */
export function fSurvival(f: number, d1: number, d2: number) {
  if (!isFinite(f) || f <= 0) return 1;
  return ibeta(d2 / 2, d1 / 2, d2 / (d2 + d1 * f));
}

// ── small helpers ─────────────────────────────────────────────
export function diff(xs: (number | null)[]): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  for (let i = 1; i < xs.length; i++) {
    const a = xs[i], b = xs[i - 1];
    if (a != null && b != null && isFinite(a) && isFinite(b)) out[i] = a - b;
  }
  return out;
}

/** z-score the finite values in [from, to]; everything else NaN. Null when < 3 values or no variance. */
export function zscore(xs: number[], from = 0, to = xs.length - 1): Float64Array | null {
  const vals: number[] = [];
  for (let i = Math.max(0, from); i <= Math.min(xs.length - 1, to); i++) if (isFinite(xs[i])) vals.push(xs[i]);
  if (vals.length < 3) return null;
  const m = mean(vals);
  const s = Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / (vals.length - 1));
  if (!s || s < 1e-9) return null;
  const out = new Float64Array(xs.length).fill(NaN);
  for (let i = Math.max(0, from); i <= Math.min(xs.length - 1, to); i++) if (isFinite(xs[i])) out[i] = (xs[i] - m) / s;
  return out;
}

/** Fisher-Yates on a seeded PRNG. */
function shuffle<T>(a: T[], rand: () => number) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Block length for the block-permutation / block-bootstrap: ~n^(1/3), at least 2. */
export const blockLength = (n: number) => Math.max(2, Math.round(Math.cbrt(Math.max(1, n))));

/**
 * A block permutation of the indices [from, to] (identity elsewhere): consecutive blocks of `b` weeks are kept
 * intact and their order shuffled. perm[newPosition] = oldIndex.
 */
export function blockPermutation(W: number, from: number, to: number, b: number, rand: () => number) {
  const perm = new Int32Array(W);
  for (let i = 0; i < W; i++) perm[i] = i;
  if (to <= from) return perm;
  const blocks: number[][] = [];
  for (let s = from; s <= to; s += b) blocks.push(Array.from({ length: Math.min(b, to - s + 1) }, (_, k) => s + k));
  shuffle(blocks, rand);
  let pos = from;
  for (const bl of blocks) for (const i of bl) perm[pos++] = i;
  return perm;
}

// ── the panel analysis ─────────────────────────────────────────────
export type PanelCell = { x: (number | null)[]; y: (number | null)[] };
export type PanelOpts = {
  maxLag: number;
  /** Outcome week range (inclusive, global week indices). Driver history may extend earlier. */
  yFrom: number;
  yTo: number;
  permutations: number;
  bootstraps: number;
  seed: number;
  /** Minimum pooled pairs for a lag to count. */
  minPairs: number;
  /** Driver units per effect step (10 → "per +10 points"). */
  effectStep?: number;
};

export type PanelResult = {
  lags: { lag: number; r: number | null; n: number; lo: number | null; hi: number | null }[];
  best: { lag: number; r: number; n: number } | null;
  p: number | null;
  /** 95th percentile of max-over-lags r under the null. */
  threshold: number | null;
  granger: { lag: number; f: number; p: number; n: number } | null;
  effect: { value: number; lo: number; hi: number; beta: number; cells: number; method: "cluster" | "block" } | null;
  cellsUsed: number;
  weeksUsed: number;
};

type Prep = { zx: Float64Array; zy: Float64Array; dx: number[]; dy: number[] };

function prepare(cells: PanelCell[], o: PanelOpts) {
  const W = cells[0]?.x.length ?? 0;
  const out: Prep[] = [];
  let dxFrom = Infinity, dxTo = -Infinity;
  for (const c of cells) {
    const dx = diff(c.x);
    const dyAll = diff(c.y);
    // Outcome differences only inside the outcome window (both weeks inside it).
    const dy = dyAll.map((v, i) => (i >= o.yFrom + 1 && i <= o.yTo ? v : NaN));
    const zx = zscore(dx);
    const zy = zscore(dy, o.yFrom + 1, o.yTo);
    if (!zx || !zy) continue;
    out.push({ zx, zy, dx, dy });
    for (let i = 0; i < W; i++) if (isFinite(zx[i])) { dxFrom = Math.min(dxFrom, i); dxTo = Math.max(dxTo, i); }
  }
  return { W, cells: out, dxFrom, dxTo };
}

/** r(L) for L = 0..maxLag on prepared cells, reading ΔX through `perm` (identity for the observed statistic). */
function scan(p: Prep[], perm: Int32Array | null, o: PanelOpts) {
  const res: { r: number | null; n: number }[] = [];
  for (let L = 0; L <= o.maxLag; L++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (const c of p) {
      for (let w = o.yFrom + 1; w <= o.yTo; w++) {
        const yv = c.zy[w];
        if (!isFinite(yv)) continue;
        const xi = w - L;
        if (xi < 1) continue;
        const xv = c.zx[perm ? perm[xi] : xi];
        if (!isFinite(xv)) continue;
        n++; sx += xv; sy += yv; sxx += xv * xv; syy += yv * yv; sxy += xv * yv;
      }
    }
    if (n < o.minPairs) { res.push({ r: null, n }); continue; }
    const vx = sxx - (sx * sx) / n, vy = syy - (sy * sy) / n;
    res.push({ r: vx > 1e-12 && vy > 1e-12 ? (sxy - (sx * sy) / n) / Math.sqrt(vx * vy) : null, n });
  }
  return res;
}

const maxR = (s: { r: number | null }[]) => s.reduce((m, x) => (x.r != null && x.r > m ? x.r : m), -Infinity);

/** OLS via normal equations (small k). Returns RSS, or null if singular. */
export function olsRss(X: number[][], y: number[]): number | null {
  const k = X[0]?.length ?? 0;
  const n = y.length;
  if (!k || n <= k) return null;
  const A = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0));
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) A[a][b] += X[i][a] * X[i][b];
      A[a][k] += X[i][a] * y[i];
    }
  }
  // Gauss-Jordan with partial pivoting.
  for (let col = 0; col < k; col++) {
    let piv = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    [A[col], A[piv]] = [A[piv], A[col]];
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let c2 = col; c2 <= k; c2++) A[r][c2] -= f * A[col][c2];
    }
  }
  const beta = A.map((row, i) => row[k] / row[i]);
  let rss = 0;
  for (let i = 0; i < n; i++) {
    let yh = 0;
    for (let a = 0; a < k; a++) yh += X[i][a] * beta[a];
    rss += (y[i] - yh) ** 2;
  }
  return rss;
}

/** Nested F-test: does zx(w − L) add to zy(w) ~ 1 + zy(w − 1)? Pooled over cells. */
function granger(p: Prep[], L: number, o: PanelOpts) {
  const Xr: number[][] = [], Xu: number[][] = [], y: number[] = [];
  for (const c of p) {
    for (let w = o.yFrom + 2; w <= o.yTo; w++) {
      const yv = c.zy[w], y1 = c.zy[w - 1], xv = w - L >= 1 ? c.zx[w - L] : NaN;
      if (!isFinite(yv) || !isFinite(y1) || !isFinite(xv)) continue;
      Xr.push([1, y1]);
      Xu.push([1, y1, xv]);
      y.push(yv);
    }
  }
  const n = y.length;
  if (n < 8) return null;
  const rr = olsRss(Xr, y), ru = olsRss(Xu, y);
  if (rr == null || ru == null || ru <= 1e-12) return null;
  const df2 = n - 3;
  const f = Math.max(0, (rr - ru) / (ru / df2));
  return { lag: L, f, p: fSurvival(f, 1, df2), n };
}

/** Unit sums for the slope ΔY on ΔX(w − L): per cell and per week, so either can be resampled. */
function slopeUnits(p: Prep[], L: number, o: PanelOpts) {
  type S = { n: number; sx: number; sy: number; sxx: number; sxy: number };
  const z = (): S => ({ n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 });
  const byCell: S[] = [];
  const byWeek = new Map<number, S>();
  for (const c of p) {
    const s = z();
    for (let w = o.yFrom + 1; w <= o.yTo; w++) {
      const yv = c.dy[w], xi = w - L;
      if (!isFinite(yv) || xi < 1) continue;
      const xv = c.dx[xi];
      if (!isFinite(xv)) continue;
      s.n++; s.sx += xv; s.sy += yv; s.sxx += xv * xv; s.sxy += xv * yv;
      const ws = byWeek.get(w) ?? z();
      ws.n++; ws.sx += xv; ws.sy += yv; ws.sxx += xv * xv; ws.sxy += xv * yv;
      byWeek.set(w, ws);
    }
    if (s.n) byCell.push(s);
  }
  const slope = (units: S[]) => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const u of units) { n += u.n; sx += u.sx; sy += u.sy; sxx += u.sxx; sxy += u.sxy; }
    const vx = sxx - (sx * sx) / Math.max(1, n);
    return n >= 3 && vx > 1e-12 ? (sxy - (sx * sy) / n) / vx : null;
  };
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  return { byCell, weeks, slope };
}

export function panelAnalysis(cellsIn: PanelCell[], o: PanelOpts): PanelResult {
  const { W, cells, dxFrom, dxTo } = prepare(cellsIn, o);
  const lagsEmpty = Array.from({ length: o.maxLag + 1 }, (_, lag) => ({ lag, r: null, n: 0, lo: null, hi: null }));
  const none: PanelResult = { lags: lagsEmpty, best: null, p: null, threshold: null, granger: null, effect: null, cellsUsed: cells.length, weeksUsed: Math.max(0, o.yTo - o.yFrom) };
  if (!cells.length || !isFinite(dxFrom)) return none;

  const obs = scan(cells, null, o);
  const T = maxR(obs);
  if (!isFinite(T)) return { ...none, lags: obs.map((x, lag) => ({ lag, r: x.r, n: x.n, lo: null, hi: null })) };
  const bestLag = obs.findIndex((x) => x.r === T);

  // Block-permutation null of max-over-lags r (and pointwise per-lag bands for the chart).
  const rand = rng(o.seed);
  const b = blockLength(dxTo - dxFrom + 1);
  const nullMax: number[] = [];
  const perLag: number[][] = Array.from({ length: o.maxLag + 1 }, () => []);
  let exceed = 0;
  for (let k = 0; k < o.permutations; k++) {
    const perm = blockPermutation(W, dxFrom, dxTo, b, rand);
    const s = scan(cells, perm, o);
    const m = maxR(s);
    const mv = isFinite(m) ? m : -1;
    nullMax.push(mv);
    if (mv >= T - 1e-12) exceed++;
    s.forEach((x, L) => { if (x.r != null) perLag[L].push(x.r); });
  }
  const p = (1 + exceed) / (1 + o.permutations);
  const sortedMax = [...nullMax].sort((a, c) => a - c);
  const lags = obs.map((x, lag) => {
    const d = perLag[lag].sort((a, c) => a - c);
    return { lag, r: x.r, n: x.n, lo: d.length >= 20 ? quantile(d, 0.025) : null, hi: d.length >= 20 ? quantile(d, 0.975) : null };
  });

  const g = granger(cells, Math.max(1, bestLag), o);

  // Effect size with bootstrap CI.
  const step = o.effectStep ?? 10;
  const u = slopeUnits(cells, bestLag, o);
  const beta = u.slope(u.byCell);
  let effect: PanelResult["effect"] = null;
  if (beta != null) {
    const nCells = u.byCell.length;
    const boots: number[] = [];
    const brand = rng(o.seed + 7);
    const cluster = nCells >= 5;
    if (cluster) {
      for (let k = 0; k < o.bootstraps; k++) {
        const pick = Array.from({ length: nCells }, () => u.byCell[Math.floor(brand() * nCells)]);
        const s = u.slope(pick);
        if (s != null) boots.push(step * s * nCells);
      }
    } else {
      const bl = blockLength(u.weeks.length);
      for (let k = 0; k < o.bootstraps; k++) {
        const pick: typeof u.weeks = [];
        while (pick.length < u.weeks.length) {
          const s0 = Math.floor(brand() * Math.max(1, u.weeks.length - bl + 1));
          for (let j = 0; j < bl && pick.length < u.weeks.length; j++) pick.push(u.weeks[Math.min(u.weeks.length - 1, s0 + j)]);
        }
        const s = u.slope(pick);
        if (s != null) boots.push(step * s * nCells);
      }
    }
    boots.sort((a, c) => a - c);
    effect = { value: step * beta * nCells, lo: boots.length ? quantile(boots, 0.025) : NaN, hi: boots.length ? quantile(boots, 0.975) : NaN, beta, cells: nCells, method: cluster ? "cluster" : "block" };
  }

  return {
    lags,
    best: { lag: bestLag, r: T, n: obs[bestLag].n },
    p,
    threshold: sortedMax.length ? quantile(sortedMax, 0.95) : null,
    granger: g,
    effect,
    cellsUsed: cells.length,
    weeksUsed: o.yTo - o.yFrom,
  };
}

/** Plain Pearson on aligned arrays (nulls dropped pairwise). */
export function pairPearson(a: (number | null)[], b: (number | null)[]) {
  const x: number[] = [], y: number[] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] != null && b[i] != null) { x.push(a[i]!); y.push(b[i]!); }
  return pearson(x, y);
}

export function percentile(xs: number[], p: number) {
  if (!xs.length) return null;
  return quantile([...xs].sort((a, b) => a - b), p);
}
