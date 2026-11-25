/**
 * Statistics for the Experience science layer. Pure functions, no I/O — unit-tested in
 * scripts/experience-test.mts. Everything that reaches a dashboard or a narrative is computed here,
 * never by a model.
 */

/** Standard normal CDF (Zelen & Severo 26.2.17, |error| < 7.5e-8). */
export function normCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/** Two-proportion z-test (pooled), two-sided. */
export function twoPropZ(x1: number, n1: number, x2: number, n2: number): { z: number; p: number; p1: number; p2: number; diff: number; rel: number | null } {
  const p1 = n1 ? x1 / n1 : 0, p2 = n2 ? x2 / n2 : 0;
  const pp = n1 + n2 ? (x1 + x2) / (n1 + n2) : 0;
  const se = Math.sqrt(pp * (1 - pp) * (1 / (n1 || 1) + 1 / (n2 || 1)));
  const z = se > 0 ? (p1 - p2) / se : 0;
  return { z, p: se > 0 ? 2 * (1 - normCdf(Math.abs(z))) : 1, p1, p2, diff: p1 - p2, rel: p2 > 0 ? (p1 - p2) / p2 : null };
}

/**
 * Mann–Whitney U, two-sided, normal approximation with tie correction (valid for n ≥ ~20 per group;
 * the study gate requires 385). Returns the common-language effect size P(A > B) as `cles`.
 */
export function mannWhitney(a: number[], b: number[]): { u: number; z: number; p: number; cles: number } {
  const n1 = a.length, n2 = b.length;
  if (!n1 || !n2) return { u: 0, z: 0, p: 1, cles: 0.5 };
  const all = a.map((v) => ({ v, g: 0 })).concat(b.map((v) => ({ v, g: 1 }))).sort((x, y) => x.v - y.v);
  const ranks = new Array<number>(all.length);
  let tieTerm = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const r = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) ranks[k] = r;
    const t = j - i + 1;
    if (t > 1) tieTerm += t * t * t - t;
    i = j + 1;
  }
  let r1 = 0;
  for (let i = 0; i < all.length; i++) if (all[i].g === 0) r1 += ranks[i];
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const n = n1 + n2;
  const mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm / (n * (n - 1))));
  const z = sigma > 0 ? (u1 - mu - Math.sign(u1 - mu) * 0.5) / sigma : 0;
  return { u: u1, z, p: sigma > 0 ? 2 * (1 - normCdf(Math.abs(z))) : 1, cles: u1 / (n1 * n2) };
}

/** Benjamini–Hochberg adjusted p-values (q-values), same order as the input. */
export function benjaminiHochberg(ps: number[]): number[] {
  const m = ps.length;
  const idx = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const q = new Array<number>(m);
  let min = 1;
  for (let k = m - 1; k >= 0; k--) {
    min = Math.min(min, (idx[k].p * m) / (k + 1));
    q[idx[k].i] = Math.min(1, min);
  }
  return q;
}

/** n = z² p(1−p) / e² (95%, worst case p = 0.5, ±5 points) → 385 after rounding up. */
export function minSample(z = 1.959964, p = 0.5, e = 0.05) {
  return Math.ceil((z * z * p * (1 - p)) / (e * e));
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Logistic regression by batch gradient descent with L2 (λ) on standardised inputs.
 * Used to refit friction weights from a tenant's own conversions. Returns coefficients on the
 * ORIGINAL 0/1 indicator scale (intercept first).
 */
export function logistic(X: number[][], y: number[], opts: { iters?: number; lr?: number; l2?: number } = {}): number[] {
  const n = X.length, k = X[0]?.length ?? 0;
  if (!n || !k) return [];
  const mu = Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[j], 0) / n);
  const sd = Array.from({ length: k }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - mu[j]) ** 2, 0) / n) || 1);
  const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sd[j]));
  const w = new Array<number>(k + 1).fill(0);
  const iters = opts.iters ?? 400, lr = opts.lr ?? 0.5, l2 = opts.l2 ?? 0.01;
  for (let it = 0; it < iters; it++) {
    const g = new Array<number>(k + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let s = w[0];
      for (let j = 0; j < k; j++) s += w[j + 1] * Z[i][j];
      const e = 1 / (1 + Math.exp(-s)) - y[i];
      g[0] += e;
      for (let j = 0; j < k; j++) g[j + 1] += e * Z[i][j];
    }
    w[0] -= (lr * g[0]) / n;
    for (let j = 0; j < k; j++) w[j + 1] -= lr * (g[j + 1] / n + l2 * w[j + 1]);
  }
  const beta = w.slice(1).map((b, j) => b / sd[j]);
  const b0 = w[0] - beta.reduce((s, b, j) => s + b * mu[j], 0);
  return [b0, ...beta];
}

/**
 * First-order Markov chain over page paths with START, CONV and NULL absorbing states.
 * Returns the conversion probability from START and each page's removal effect: the relative drop
 * in that probability when every transition into the page is redirected to NULL.
 */
export function markovRemoval(paths: { pages: string[]; converted: boolean }[], minVisits = 30) {
  const counts = new Map<string, Map<string, number>>();
  const visits = new Map<string, number>();
  const add = (a: string, b: string) => {
    const m = counts.get(a) ?? new Map<string, number>();
    m.set(b, (m.get(b) ?? 0) + 1);
    counts.set(a, m);
  };
  for (const p of paths) {
    const seq: string[] = [];
    for (const s of p.pages) if (seq[seq.length - 1] !== s) seq.push(s);
    if (!seq.length) continue;
    let prev = "(start)";
    for (const s of seq) {
      add(prev, s);
      visits.set(s, (visits.get(s) ?? 0) + 1);
      prev = s;
    }
    add(prev, p.converted ? "(conv)" : "(null)");
  }
  const states = [...counts.keys()];
  const solve = (removed: string | null) => {
    // value iteration on P(reach CONV | state)
    const v = new Map<string, number>(states.map((s) => [s, 0]));
    for (let it = 0; it < 200; it++) {
      let delta = 0;
      for (const s of states) {
        if (s === removed) continue;
        const out = counts.get(s)!;
        let tot = 0, acc = 0;
        for (const [t, c] of out) {
          tot += c;
          if (t === "(conv)") acc += c;
          else if (t !== "(null)" && t !== removed) acc += c * (v.get(t) ?? 0);
        }
        const nv = tot ? acc / tot : 0;
        delta = Math.max(delta, Math.abs(nv - (v.get(s) ?? 0)));
        v.set(s, nv);
      }
      if (delta < 1e-9) break;
    }
    return v.get("(start)") ?? 0;
  };
  const base = solve(null);
  const pages = [...visits.entries()].filter(([, n]) => n >= minVisits).map(([page, n]) => {
    const without = solve(page);
    return { page, visits: n, removalEffect: base > 0 ? Math.max(0, 1 - without / base) : 0 };
  });
  const total = pages.reduce((s, p) => s + p.removalEffect, 0);
  return {
    baseConversion: base,
    pages: pages.map((p) => ({ ...p, share: total > 0 ? p.removalEffect / total : 0 })).sort((a, b) => b.removalEffect - a.removalEffect),
  };
}

/** Direct standardisation: each cohort's rate re-weighted to a common device mix. */
export function mixAdjusted(cells: { device: string; x: number; n: number }[], weights: Map<string, number>): number | null {
  let acc = 0, wsum = 0;
  for (const [dev, w] of weights) {
    const c = cells.find((k) => k.device === dev);
    if (!c || !c.n) continue;
    acc += w * (c.x / c.n);
    wsum += w;
  }
  return wsum > 0 ? acc / wsum : null;
}
