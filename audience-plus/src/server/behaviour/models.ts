/**
 * Models for phase 4 of the Experience science layer: conversion propensity and behaviour
 * archetypes. Pure functions, no I/O — unit-tested in scripts/experience-test.mts, same contract as
 * stats.ts. Nothing here decides what a dashboard shows; the validity gates in propensity.ts and
 * archetypes.ts do that.
 *
 * Two departures from the spec, for the same reason the science layer is TS rather than Python:
 *
 *  - LightGBM → gradient-boosted trees implemented here (Newton boosting on the logistic loss, the
 *    same objective LightGBM optimises, with histogram splits and leaf values -G/(H+λ)). Shallow
 *    trees on a few dozen features and tens of thousands of sessions is well inside what this does
 *    accurately; the AUC ≥ 0.70 and Brier gates are unchanged, so a weaker learner fails the gate
 *    rather than shipping quietly.
 *  - HDBSCAN → DBSCAN. Both are density-based and both label noise, which is the property the spec
 *    actually leans on ("an LLM drafts a name for each cluster"; noise must not get a name). HDBSCAN
 *    additionally picks eps per cluster; here eps is chosen once from the k-distance knee. The
 *    ARI ≥ 0.6 weekly stability gate is unchanged and is what catches a bad clustering.
 */

// ───────────────────────── scoring metrics ─────────────────────────

/**
 * Area under the ROC curve, by ranks so ties are handled exactly (a tie contributes 0.5).
 * Returns null when one class is absent — an AUC over a single class is not defined, and the
 * caller must treat that as "cannot evaluate", never as 0.5.
 */
export function auc(scores: number[], y: number[]): number | null {
  const n = scores.length;
  if (n !== y.length || !n) return null;
  const pos = y.reduce((s, v) => s + (v ? 1 : 0), 0);
  const neg = n - pos;
  if (!pos || !neg) return null;
  const idx = scores.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s);
  const ranks = new Array<number>(n);
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && idx[j + 1].s === idx[i].s) j++;
    const r = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) ranks[idx[k].i] = r;
    i = j + 1;
  }
  let rp = 0;
  for (let i = 0; i < n; i++) if (y[i]) rp += ranks[i];
  return (rp - (pos * (pos + 1)) / 2) / (pos * neg);
}

/** Mean squared error of a probability against the outcome. Lower is better. */
export function brier(p: number[], y: number[]): number {
  if (!p.length) return 1;
  return p.reduce((s, v, i) => s + (v - y[i]) ** 2, 0) / p.length;
}

/**
 * Reliability by decile of predicted probability: what the model promised against what happened.
 * The Experience UI shows this next to the AUC, because a model can rank well and still be
 * systematically over-confident, and a propensity we act on mid-session has to be a real number.
 */
export function calibration(p: number[], y: number[], bins = 10) {
  const out: { bin: number; from: number; to: number; n: number; predicted: number; actual: number }[] = [];
  for (let b = 0; b < bins; b++) {
    const from = b / bins, to = (b + 1) / bins;
    const ix = p.map((v, i) => ({ v, i })).filter(({ v }) => (b === bins - 1 ? v >= from && v <= to : v >= from && v < to));
    if (!ix.length) continue;
    out.push({
      bin: b,
      from,
      to,
      n: ix.length,
      predicted: ix.reduce((s, { v }) => s + v, 0) / ix.length,
      actual: ix.reduce((s, { i }) => s + y[i], 0) / ix.length,
    });
  }
  return out;
}

// ───────────────────────── gradient-boosted trees ─────────────────────────

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-35, Math.min(35, z))));

type Node = { leaf: number } | { feature: number; threshold: number; left: Node; right: Node };

export type Gbdt = {
  base: number;
  trees: Node[];
  featureNames: string[];
  /** Total gain attributed to each feature across every split, normalised to sum to 1. */
  importance: { feature: string; gain: number }[];
};

export type GbdtOpts = {
  trees?: number;
  depth?: number;
  lr?: number;
  l2?: number;
  minChild?: number;
  /** Histogram resolution. 32 bins is enough for behaviour counts and keeps the fit fast. */
  bins?: number;
};

/**
 * Newton boosting on the logistic loss. Each tree is fit to the gradient and hessian of the
 * current margin; a leaf takes the value -G/(H+λ), and the margin is updated by lr × leaf.
 */
export function gbdtFit(X: number[][], y: number[], featureNames: string[], opts: GbdtOpts = {}): Gbdt {
  const n = X.length, k = X[0]?.length ?? 0;
  const trees = opts.trees ?? 150, depth = opts.depth ?? 3, lr = opts.lr ?? 0.08;
  const l2 = opts.l2 ?? 1, minChild = opts.minChild ?? 20, nBins = opts.bins ?? 32;
  const gainBy = new Array<number>(k).fill(0);
  if (!n || !k) return { base: 0, trees: [], featureNames, importance: [] };

  // Candidate thresholds per feature, from quantiles of the observed values. Constant features
  // yield no thresholds and are simply never split on.
  const cuts: number[][] = [];
  for (let j = 0; j < k; j++) {
    const vals = [...new Set(X.map((r) => r[j]))].sort((a, b) => a - b);
    if (vals.length <= 1) { cuts.push([]); continue; }
    if (vals.length <= nBins) cuts.push(vals.slice(0, -1).map((v, i) => (v + vals[i + 1]) / 2));
    else {
      const c: number[] = [];
      for (let b = 1; b < nBins; b++) {
        const a = vals[Math.floor((b / nBins) * vals.length) - 1] ?? vals[0];
        const z = vals[Math.floor((b / nBins) * vals.length)] ?? vals[vals.length - 1];
        if (z > a) c.push((a + z) / 2);
      }
      cuts.push([...new Set(c)]);
    }
  }

  const mean = y.reduce((s, v) => s + v, 0) / n;
  const base = Math.log(Math.max(1e-6, mean) / Math.max(1e-6, 1 - mean));
  const margin = new Array<number>(n).fill(base);
  const out: Node[] = [];

  for (let t = 0; t < trees; t++) {
    const g = new Array<number>(n), h = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const p = sigmoid(margin[i]);
      g[i] = p - y[i];
      h[i] = Math.max(1e-6, p * (1 - p));
    }
    const build = (rows: number[], d: number): Node => {
      let G = 0, H = 0;
      for (const i of rows) { G += g[i]; H += h[i]; }
      const leaf = -G / (H + l2);
      if (d >= depth || rows.length < 2 * minChild) return { leaf };
      const parent = (G * G) / (H + l2);
      let best: { feature: number; threshold: number; gain: number; left: number[]; right: number[] } | null = null;
      for (let j = 0; j < k; j++) {
        for (const thr of cuts[j]) {
          let GL = 0, HL = 0, nL = 0;
          for (const i of rows) if (X[i][j] <= thr) { GL += g[i]; HL += h[i]; nL++; }
          const nR = rows.length - nL;
          if (nL < minChild || nR < minChild) continue;
          const GR = G - GL, HR = H - HL;
          const gain = (GL * GL) / (HL + l2) + (GR * GR) / (HR + l2) - parent;
          if (gain > (best?.gain ?? 1e-9)) best = { feature: j, threshold: thr, gain, left: [], right: [] };
        }
      }
      if (!best) return { leaf };
      const left: number[] = [], right: number[] = [];
      for (const i of rows) (X[i][best.feature] <= best.threshold ? left : right).push(i);
      gainBy[best.feature] += best.gain;
      return { feature: best.feature, threshold: best.threshold, left: build(left, d + 1), right: build(right, d + 1) };
    };
    const tree = build(Array.from({ length: n }, (_, i) => i), 0);
    for (let i = 0; i < n; i++) margin[i] += lr * leafOf(tree, X[i]);
    out.push(tree);
    // A tree that found no split adds nothing and every later one would be identical.
    if (!("feature" in tree)) break;
  }

  const total = gainBy.reduce((s, v) => s + v, 0);
  return {
    base,
    trees: out,
    featureNames,
    importance: gainBy
      .map((gain, j) => ({ feature: featureNames[j] ?? `f${j}`, gain: total > 0 ? gain / total : 0 }))
      .filter((f) => f.gain > 0)
      .sort((a, b) => b.gain - a.gain),
  };
}

function leafOf(node: Node, x: number[]): number {
  let cur = node;
  while ("feature" in cur) cur = x[cur.feature] <= cur.threshold ? cur.left : cur.right;
  return cur.leaf;
}

/** Predicted probability for one feature row. `lr` must match the value used to fit. */
export function gbdtPredict(m: Gbdt, x: number[], lr = 0.08): number {
  let z = m.base;
  for (const t of m.trees) z += lr * leafOf(t, x);
  return sigmoid(z);
}

/** Base-rate model: the training conversion rate for every session. The gate's comparison point. */
export function baseRate(y: number[]): number {
  return y.length ? y.reduce((s, v) => s + v, 0) / y.length : 0;
}

// ───────────────────────── clustering ─────────────────────────

/** Column means and standard deviations; a constant column gets sd 1 so it contributes 0 distance. */
export function standardise(X: number[][]): { Z: number[][]; mu: number[]; sd: number[] } {
  const n = X.length, k = X[0]?.length ?? 0;
  const mu = Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[j], 0) / n);
  const sd = Array.from({ length: k }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - mu[j]) ** 2, 0) / n) || 1);
  return { Z: X.map((r) => r.map((v, j) => (v - mu[j]) / sd[j])), mu, sd };
}

const dist = (a: number[], b: number[]) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
};

/**
 * eps from the knee of the sorted k-nearest-neighbour distance curve: the point of greatest
 * perpendicular distance from the straight line joining the curve's ends. This is the standard
 * heuristic and replaces HDBSCAN's per-cluster eps selection.
 */
export function epsFromKnee(Z: number[][], minPts: number): number {
  const d = Z.map((p) => {
    const ds = Z.map((o) => dist(p, o)).sort((a, b) => a - b);
    return ds[Math.min(minPts, ds.length - 1)];
  }).sort((a, b) => a - b);
  if (d.length < 3) return d[d.length - 1] ?? 1;
  const x1 = 0, y1 = d[0], x2 = d.length - 1, y2 = d[d.length - 1];
  const den = Math.hypot(y2 - y1, x2 - x1) || 1;
  let bi = 0, bd = -1;
  for (let i = 0; i < d.length; i++) {
    const dd = Math.abs((y2 - y1) * i - (x2 - x1) * d[i] + x2 * y1 - y2 * x1) / den;
    if (dd > bd) { bd = dd; bi = i; }
  }
  return d[bi] || d[d.length - 1];
}

/** DBSCAN. Labels are 0..n-1 for clusters and -1 for noise, which never gets an archetype name. */
export function dbscan(Z: number[][], eps: number, minPts: number): number[] {
  const n = Z.length;
  const labels = new Array<number>(n).fill(-2); // -2 unvisited, -1 noise
  const neighbours = (i: number) => {
    const out: number[] = [];
    for (let j = 0; j < n; j++) if (dist(Z[i], Z[j]) <= eps) out.push(j);
    return out;
  };
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (labels[i] !== -2) continue;
    const nb = neighbours(i);
    if (nb.length < minPts) { labels[i] = -1; continue; }
    labels[i] = c;
    const queue = nb.filter((j) => j !== i);
    for (let qi = 0; qi < queue.length; qi++) {
      const j = queue[qi];
      if (labels[j] === -1) labels[j] = c;
      if (labels[j] !== -2) continue;
      labels[j] = c;
      const nb2 = neighbours(j);
      if (nb2.length >= minPts) for (const m of nb2) if (labels[m] === -2 || labels[m] === -1) queue.push(m);
    }
    c++;
  }
  return labels.map((l) => (l === -2 ? -1 : l));
}

/**
 * Adjusted Rand Index between two labellings of the same items. The spec's weekly stability gate:
 * below 0.6 the archetypes are held back rather than shown. Noise (-1) is treated as its own group,
 * because a session moving in or out of noise is exactly the instability we want to catch.
 */
export function adjustedRandIndex(a: number[], b: number[]): number {
  const n = a.length;
  if (n !== b.length || n < 2) return 0;
  const table = new Map<string, number>();
  const ra = new Map<number, number>(), rb = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const k = `${a[i]}|${b[i]}`;
    table.set(k, (table.get(k) ?? 0) + 1);
    ra.set(a[i], (ra.get(a[i]) ?? 0) + 1);
    rb.set(b[i], (rb.get(b[i]) ?? 0) + 1);
  }
  const c2 = (x: number) => (x * (x - 1)) / 2;
  const sumIj = [...table.values()].reduce((s, v) => s + c2(v), 0);
  const sumA = [...ra.values()].reduce((s, v) => s + c2(v), 0);
  const sumB = [...rb.values()].reduce((s, v) => s + c2(v), 0);
  const total = c2(n);
  const expected = (sumA * sumB) / total;
  const max = (sumA + sumB) / 2;
  return max - expected === 0 ? 1 : (sumIj - expected) / (max - expected);
}

/** Mean silhouette over clustered points (noise excluded). Reported, not gated. */
export function silhouette(Z: number[][], labels: number[]): number | null {
  const ix = labels.map((l, i) => ({ l, i })).filter(({ l }) => l >= 0);
  const groups = new Map<number, number[]>();
  for (const { l, i } of ix) groups.set(l, [...(groups.get(l) ?? []), i]);
  if (groups.size < 2) return null;
  let acc = 0;
  for (const { l, i } of ix) {
    const own = groups.get(l)!.filter((j) => j !== i);
    const a = own.length ? own.reduce((s, j) => s + dist(Z[i], Z[j]), 0) / own.length : 0;
    let b = Infinity;
    for (const [m, js] of groups) {
      if (m === l) continue;
      b = Math.min(b, js.reduce((s, j) => s + dist(Z[i], Z[j]), 0) / js.length);
    }
    const s = Math.max(a, b) > 0 ? (b - a) / Math.max(a, b) : 0;
    acc += s;
  }
  return acc / ix.length;
}
