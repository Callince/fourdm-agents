/**
 * Time-series statistics for the sentiment → demand analysis. Pure, dependency-free, seeded.
 * Series are arrays aligned on one grid; `null` marks a missing observation (pairs with a null are dropped).
 */
import { mean, median, quantile, rng } from "@/server/assessments/stats";

export type Num = number | null;

export function pearsonPairs(x: Num[], y: Num[]): { r: number | null; n: number } {
  let n = 0, sx = 0, sy = 0;
  const px: number[] = [], py: number[] = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const a = x[i], b = y[i];
    if (a == null || b == null || !isFinite(a) || !isFinite(b)) continue;
    px.push(a); py.push(b); sx += a; sy += b; n++;
  }
  if (n < 4) return { r: null, n };
  const mx = sx / n, my = sy / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (px[i] - mx) * (py[i] - my);
    sxx += (px[i] - mx) ** 2;
    syy += (py[i] - my) ** 2;
  }
  return { r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null, n };
}

/** corr(x[t], y[t + shift]) — x leads y by `shift` grid steps. */
export function laggedR(x: Num[], y: Num[], shift: number) {
  const xs = x.slice(0, Math.max(0, x.length - shift));
  const ys = y.slice(shift);
  return pearsonPairs(xs, ys);
}

/** x[t] − x[t − step]. */
export function diffBy(x: Num[], step: number): Num[] {
  return x.map((v, i) => (i >= step && v != null && x[i - step] != null ? v - (x[i - step] as number) : null));
}

/** Residuals of y on [1, z] (Frisch–Waugh deseasonalisation). Returns y unchanged if z has no variance. */
export function residualize(y: Num[], z: Num[]): { res: Num[]; beta: number | null } {
  const idx: number[] = [];
  for (let i = 0; i < y.length; i++) if (y[i] != null && z[i] != null) idx.push(i);
  if (idx.length < 6) return { res: y, beta: null };
  const my = mean(idx.map((i) => y[i] as number)), mz = mean(idx.map((i) => z[i] as number));
  let szz = 0, szy = 0;
  for (const i of idx) {
    szz += ((z[i] as number) - mz) ** 2;
    szy += ((z[i] as number) - mz) * ((y[i] as number) - my);
  }
  if (szz < 1e-12) return { res: y, beta: null };
  const b = szy / szz;
  return { res: y.map((v, i) => (v == null || z[i] == null ? v : v - my - b * ((z[i] as number) - mz))), beta: b };
}

/** Shuffle contiguous blocks of `block` observations (random circular start), preserving within-block autocorrelation. */
export function blockPermute<T>(x: T[], block: number, rnd: () => number): T[] {
  const n = x.length;
  if (n === 0) return [];
  const b = Math.max(1, Math.min(block, n));
  const off = Math.floor(rnd() * n);
  const rot = [...x.slice(off), ...x.slice(0, off)];
  const blocks: T[][] = [];
  for (let i = 0; i < n; i += b) blocks.push(rot.slice(i, i + b));
  for (let i = blocks.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  }
  return blocks.flat();
}

export type LagRow = { lag: number; r: number | null; n: number; p: number | null; band: number | null };

/**
 * Cross-correlation for lags 0..maxLag (in units of `stride` grid steps) with a block-permutation null.
 * Per-lag p = share of permutations with |r*| ≥ |r|; `band` = 95th percentile of |r*| at that lag;
 * pBest = family-wise p for the best lag (max |r| over all lags recomputed in every permutation).
 */
export function ccfPermutation(x: Num[], y: Num[], o: { maxLag: number; stride: number; block: number; perms?: number; seed?: number }) {
  const perms = o.perms ?? 1000;
  const rnd = rng(o.seed ?? 7);
  const lags = Array.from({ length: o.maxLag + 1 }, (_, k) => k);
  const obs = lags.map((k) => laggedR(x, y, k * o.stride));
  const absObs = obs.map((v) => (v.r == null ? 0 : Math.abs(v.r)));
  let best = 0;
  absObs.forEach((a, i) => { if (a > absObs[best]) best = i; });
  const ge = lags.map(() => 0);
  const dist: number[][] = lags.map(() => []);
  let geMax = 0;
  for (let p = 0; p < perms; p++) {
    const xp = blockPermute(x, o.block, rnd);
    let mx = 0;
    lags.forEach((k, i) => {
      const r = laggedR(xp, y, k * o.stride).r;
      const a = r == null ? 0 : Math.abs(r);
      dist[i].push(a);
      if (a >= absObs[i] - 1e-12) ge[i]++;
      if (a > mx) mx = a;
    });
    if (mx >= absObs[best] - 1e-12) geMax++;
  }
  const rows: LagRow[] = lags.map((k, i) => ({
    lag: k,
    r: obs[i].r,
    n: obs[i].n,
    p: obs[i].r == null ? null : (ge[i] + 1) / (perms + 1),
    band: dist[i].length ? quantile([...dist[i]].sort((a, b) => a - b), 0.95) : null,
  }));
  return { rows, best: rows[best], pBest: obs[best].r == null ? null : (geMax + 1) / (perms + 1), perms };
}

// ── OLS + F test ──────────────────────────────────────────────
/** Least squares via normal equations (small k). Returns null when singular. */
export function ols(X: number[][], y: number[]): { beta: number[]; rss: number; n: number; k: number } | null {
  const n = y.length, k = X[0]?.length ?? 0;
  if (!n || n <= k) return null;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) A[a][b] += X[i][a] * X[i][b];
      A[a][k] += X[i][a] * y[i];
    }
  }
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-12) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
    }
  }
  const beta = A.map((row, i) => row[k] / row[i]);
  let rss = 0;
  for (let i = 0; i < n; i++) rss += (y[i] - X[i].reduce((s, v, j) => s + v * beta[j], 0)) ** 2;
  return { beta, rss, n, k };
}

function lnGamma(z: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  const x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const v of c) ser += v / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betacf(a: number, b: number, x: number) {
  const MAXIT = 200, EPS = 3e-14, FPMIN = 1e-300;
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
/** Regularised incomplete beta I_x(a, b). */
export function incBeta(x: number, a: number, b: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
/** Upper-tail p-value of F(d1, d2). */
export function fPValue(F: number, d1: number, d2: number) {
  if (!isFinite(F) || F <= 0 || d2 <= 0) return 1;
  return incBeta(d2 / (d2 + d1 * F), d2 / 2, d1 / 2);
}

/**
 * Granger-style nested OLS on aligned series: Δy_t ~ 1 + Δy_{t−s} [+ z_t]  vs  … + Δx_{t−L}.
 * Returns F (1 restriction), parametric p and n.
 */
export function grangerF(x: Num[], y: Num[], z: Num[] | null, lagSteps: number, arStep: number) {
  const Xr: number[][] = [], Xu: number[][] = [], yy: number[] = [];
  for (let t = Math.max(lagSteps, arStep); t < y.length; t++) {
    const yt = y[t], ya = y[t - arStep], xl = x[t - lagSteps], zt = z ? z[t] : 0;
    if (yt == null || ya == null || xl == null || zt == null) continue;
    const base = z ? [1, ya, zt] : [1, ya];
    Xr.push(base);
    Xu.push([...base, xl]);
    yy.push(yt);
  }
  const r = ols(Xr, yy), u = ols(Xu, yy);
  if (!r || !u || u.n - u.k < 3) return null;
  const d2 = u.n - u.k;
  const F = u.rss > 0 ? (r.rss - u.rss) / (u.rss / d2) : 0;
  return { F: Math.max(0, F), p: fPValue(Math.max(0, F), 1, d2), n: u.n, df2: d2, beta: u.beta[u.beta.length - 1] };
}

/** Granger F with a block-permutation null that re-searches lags 1..maxLag in every permutation. */
export function grangerPermutation(x: Num[], y: Num[], z: Num[] | null, o: { maxLag: number; stride: number; block: number; perms?: number; seed?: number }) {
  const perms = o.perms ?? 1000;
  const rnd = rng(o.seed ?? 11);
  const fit = (xs: Num[]) => {
    let best: (ReturnType<typeof grangerF> & { lag: number }) | null = null;
    for (let k = 1; k <= Math.max(1, o.maxLag); k++) {
      const g = grangerF(xs, y, z, k * o.stride, o.stride);
      if (g && (!best || g.F > best.F)) best = { ...g, lag: k };
    }
    return best;
  };
  const obs = fit(x);
  if (!obs) return null;
  let ge = 0;
  for (let p = 0; p < perms; p++) {
    const g = fit(blockPermute(x, o.block, rnd));
    if (g && g.F >= obs.F - 1e-12) ge++;
  }
  return { ...obs, pPerm: (ge + 1) / (perms + 1), perms };
}

/** Slope of y on x (pairs with nulls dropped). */
export function slope(x: Num[], y: Num[]) {
  const px: number[] = [], py: number[] = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] != null && y[i] != null) { px.push(x[i] as number); py.push(y[i] as number); }
  if (px.length < 4) return null;
  const mx = mean(px), my = mean(py);
  let sxx = 0, sxy = 0;
  for (let i = 0; i < px.length; i++) { sxx += (px[i] - mx) ** 2; sxy += (px[i] - mx) * (py[i] - my); }
  return sxx > 0 ? sxy / sxx : null;
}

/** Moving-block bootstrap percentile CI for a statistic of aligned (x, y) pairs. */
export function blockBootstrapCI(x: Num[], y: Num[], stat: (x: Num[], y: Num[]) => number | null, o: { block: number; reps?: number; seed?: number; level?: number }) {
  const pairs: [number, number][] = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] != null && y[i] != null) pairs.push([x[i] as number, y[i] as number]);
  const n = pairs.length;
  if (n < 6) return null;
  const rnd = rng(o.seed ?? 23);
  const b = Math.max(1, Math.min(o.block, n));
  const out: number[] = [];
  for (let r = 0; r < (o.reps ?? 1000); r++) {
    const bx: Num[] = [], by: Num[] = [];
    while (bx.length < n) {
      const s = Math.floor(rnd() * (n - b + 1));
      for (let j = s; j < s + b && bx.length < n; j++) { bx.push(pairs[j][0]); by.push(pairs[j][1]); }
    }
    const v = stat(bx, by);
    if (v != null && isFinite(v)) out.push(v);
  }
  if (out.length < 50) return null;
  out.sort((a, c) => a - c);
  const a = (1 - (o.level ?? 0.95)) / 2;
  return { lo: quantile(out, a), hi: quantile(out, 1 - a), reps: out.length };
}

/** Robust z of each point vs the trailing window's median / MAD (needs `minPrior` prior points). */
export function robustZ(x: number[], window = 28, minPrior = 14): (number | null)[] {
  return x.map((v, i) => {
    const prior = x.slice(Math.max(0, i - window), i);
    if (prior.length < minPrior) return null;
    const med = median(prior);
    const mad = median(prior.map((p) => Math.abs(p - med))) * 1.4826;
    // Counts: never let the scale drop below the Poisson SD, or quiet days turn noise into "spikes".
    const scale = Math.max(mad, Math.sqrt(Math.max(med, 1)), 1);
    return (v - med) / scale;
  });
}
