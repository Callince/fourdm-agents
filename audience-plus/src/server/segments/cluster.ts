/**
 * Audience clustering — statistics, not an LLM.
 *
 * 1. Feature vectors from visitor_features: log-scaled frequency/engagement counts, recency,
 *    engagement score, scroll, funnel-stage ordinal, content-affinity *shares* for the top topics,
 *    device one-hot and region one-hot (top-N + other).
 * 2. z-score standardisation, then per-group weights so one-hot blocks don't swamp the
 *    behavioural block just by having more columns.
 * 3. k-means++ (seeded, several restarts) for k = 3..7 on a sample (k = 2 only if asked); k picked by the silhouette
 *    coefficient on a smaller sample (or the user's k). The winning centroids then seed a
 *    full-data Lloyd pass so every visitor gets a label.
 * 4. Per-cluster centroids reported back in original units + largest standardised deviations.
 *
 * Pure TypeScript, no dependencies. ~50k visitors × ~30 dims runs in a few seconds.
 */

export type VFRow = {
  anon_id: string;
  sessions: number;
  page_views: number;
  total_time_s: number;
  avg_scroll: number;
  video_completes: number;
  downloads: number;
  high_intent_actions: number;
  comparisons: number;
  recency_days: number;
  engagement_score: number;
  affinity: Record<string, number>;
  funnel_stage: string;
  primary_device: string | null;
  geo_region: string | null;
  geo_city: string | null;
  converted: boolean;
  has_marketing_consent: boolean;
};

export const FUNNEL = ["aware", "engaged", "considering", "intent", "converted"];

type Kind = "count" | "score" | "ordinal" | "share" | "onehot";
export type Feature = { key: string; label: string; kind: Kind; group: "behaviour" | "funnel" | "affinity" | "device" | "region"; unit?: string };

/** Everything needed to rebuild vectors for new visitors and assign them to saved centroids. */
export type Model = {
  version: 1;
  topics: string[];
  regions: string[];
  devices: string[];
  features: Feature[];
  means: number[];
  stds: number[];
  weights: number[];
};

const BEHAVIOUR: { key: keyof VFRow | "time_min"; label: string; kind: Kind; unit?: string }[] = [
  { key: "sessions", label: "Sessions", kind: "count" },
  { key: "page_views", label: "Page views", kind: "count" },
  { key: "time_min", label: "Minutes on site", kind: "count", unit: "min" },
  { key: "video_completes", label: "Videos completed", kind: "count" },
  { key: "downloads", label: "Downloads", kind: "count" },
  { key: "high_intent_actions", label: "High-intent actions", kind: "count" },
  { key: "comparisons", label: "Comparisons", kind: "count" },
  { key: "recency_days", label: "Days since last visit", kind: "count", unit: "days" },
  { key: "engagement_score", label: "Engagement score", kind: "score" },
  { key: "avg_scroll", label: "Avg scroll depth", kind: "score", unit: "%" },
];

// Group weights: each block's total contribution to squared distance ≈ its weight² × columns.
const GROUP_WEIGHT = { behaviour: 1, funnel: 1.2, affinity: 1.7, device: 1.2, region: 1.8 };

/** Raw (display) value of a feature for one visitor. */
function rawValue(f: Feature, r: VFRow, affTotal: number): number {
  switch (f.group) {
    case "behaviour":
      return f.key === "time_min" ? (r.total_time_s || 0) / 60 : Number(r[f.key as keyof VFRow]) || 0;
    case "funnel":
      return Math.max(0, FUNNEL.indexOf(r.funnel_stage));
    case "affinity": {
      const t = f.key.slice("affinity:".length);
      return affTotal ? (Number(r.affinity?.[t]) || 0) / affTotal : 0;
    }
    case "device":
      return (r.primary_device ?? "unknown") === f.key.slice("device:".length) ? 1 : 0;
    case "region": {
      const reg = f.key.slice("region:".length);
      return reg === "Other" ? 0 : r.geo_region === reg ? 1 : 0; // "Other" filled in vectorOf
    }
  }
}
/** Model-space value (log-scaled counts). */
const transform = (f: Feature, v: number) => (f.kind === "count" ? Math.log1p(Math.max(0, v)) : v);

export function buildModel(rows: VFRow[], opts: { topics?: number; regions?: number } = {}): Model {
  const topicCount = new Map<string, number>();
  const regionCount = new Map<string, number>();
  const deviceCount = new Map<string, number>();
  for (const r of rows) {
    for (const k of Object.keys(r.affinity ?? {})) topicCount.set(k, (topicCount.get(k) ?? 0) + 1);
    if (r.geo_region) regionCount.set(r.geo_region, (regionCount.get(r.geo_region) ?? 0) + 1);
    const d = r.primary_device ?? "unknown";
    deviceCount.set(d, (deviceCount.get(d) ?? 0) + 1);
  }
  const top = (m: Map<string, number>, n: number, min: number) =>
    [...m.entries()].filter(([, c]) => c >= min).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  const minSupport = Math.max(5, Math.round(rows.length * 0.01));
  const topics = top(topicCount, opts.topics ?? 8, minSupport);
  const regions = top(regionCount, opts.regions ?? 6, minSupport);
  const devices = top(deviceCount, 4, minSupport);

  const features: Feature[] = [
    ...BEHAVIOUR.map((b) => ({ key: b.key as string, label: b.label, kind: b.kind, group: "behaviour" as const, unit: b.unit })),
    { key: "funnel", label: "Funnel depth", kind: "ordinal", group: "funnel", unit: "stage" },
    ...topics.map((t) => ({ key: `affinity:${t}`, label: `Interest: ${t}`, kind: "share" as const, group: "affinity" as const, unit: "share" })),
    ...devices.map((d) => ({ key: `device:${d}`, label: `Device: ${d}`, kind: "onehot" as const, group: "device" as const, unit: "share" })),
    ...regions.map((g) => ({ key: `region:${g}`, label: `Region: ${g}`, kind: "onehot" as const, group: "region" as const, unit: "share" })),
    ...(regions.length ? [{ key: "region:Other", label: "Region: other", kind: "onehot" as const, group: "region" as const, unit: "share" }] : []),
  ];
  const groupSize = (g: Feature["group"]) => features.filter((f) => f.group === g).length || 1;
  const weights = features.map((f) => (f.group === "behaviour" ? GROUP_WEIGHT.behaviour : GROUP_WEIGHT[f.group] / Math.sqrt(groupSize(f.group))));

  // means / stds in model space
  const d = features.length;
  const sum = new Float64Array(d);
  const sq = new Float64Array(d);
  const v = new Float64Array(d);
  const model: Model = { version: 1, topics, regions, devices, features, means: [], stds: [], weights };
  for (const r of rows) {
    vectorOf(model, r, v, false);
    for (let j = 0; j < d; j++) {
      sum[j] += v[j];
      sq[j] += v[j] * v[j];
    }
  }
  const n = Math.max(1, rows.length);
  model.means = Array.from(sum, (s) => s / n);
  model.stds = Array.from(sq, (s, j) => {
    const varr = s / n - model.means[j] ** 2;
    return varr > 1e-12 ? Math.sqrt(varr) : 1;
  });
  return model;
}

/** Fill `out` with the model-space vector (standardised+weighted when `scaled`). */
export function vectorOf(m: Model, r: VFRow, out: Float64Array, scaled = true) {
  let affTotal = 0;
  for (const k in r.affinity ?? {}) affTotal += Number(r.affinity[k]) || 0;
  const inTopRegion = !!r.geo_region && m.regions.includes(r.geo_region);
  for (let j = 0; j < m.features.length; j++) {
    const f = m.features[j];
    let x = f.key === "region:Other" ? (inTopRegion ? 0 : 1) : transform(f, rawValue(f, r, affTotal));
    if (scaled) x = ((x - m.means[j]) / m.stds[j]) * m.weights[j];
    out[j] = x;
  }
}

export function matrix(m: Model, rows: VFRow[]): Float64Array {
  const d = m.features.length;
  const X = new Float64Array(rows.length * d);
  const v = new Float64Array(d);
  rows.forEach((r, i) => {
    vectorOf(m, r, v);
    X.set(v, i * d);
  });
  return X;
}

// ───────────── seeded RNG ─────────────
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleIdx(n: number, m: number, rand: () => number): Int32Array {
  const idx = Int32Array.from({ length: n }, (_, i) => i);
  const k = Math.min(n, m);
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rand() * (n - i));
    const t = idx[i];
    idx[i] = idx[j];
    idx[j] = t;
  }
  return idx.slice(0, k);
}

function dist2(X: Float64Array, i: number, C: Float64Array, c: number, d: number) {
  let s = 0;
  const a = i * d;
  const b = c * d;
  for (let j = 0; j < d; j++) {
    const t = X[a + j] - C[b + j];
    s += t * t;
  }
  return s;
}

/** Index of the nearest centroid for every row. Returns inertia too. */
export function assign(X: Float64Array, n: number, d: number, C: Float64Array, k: number, labels = new Int32Array(n)) {
  let inertia = 0;
  for (let i = 0; i < n; i++) {
    let best = 0;
    let bd = Infinity;
    for (let c = 0; c < k; c++) {
      const dd = dist2(X, i, C, c, d);
      if (dd < bd) {
        bd = dd;
        best = c;
      }
    }
    labels[i] = best;
    inertia += bd;
  }
  return { labels, inertia };
}

function kmeansPP(X: Float64Array, n: number, d: number, k: number, rand: () => number): Float64Array {
  const C = new Float64Array(k * d);
  const first = Math.floor(rand() * n);
  C.set(X.subarray(first * d, first * d + d), 0);
  const D = new Float64Array(n).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let total = 0;
    for (let i = 0; i < n; i++) {
      const dd = dist2(X, i, C, c - 1, d);
      if (dd < D[i]) D[i] = dd;
      total += D[i];
    }
    let r = rand() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      r -= D[i];
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    C.set(X.subarray(pick * d, pick * d + d), c * d);
  }
  return C;
}

/** Lloyd's algorithm from given centroids. Empty clusters are re-seeded at the worst-fit point. */
export function lloyd(X: Float64Array, n: number, d: number, k: number, C0: Float64Array, maxIter = 60) {
  const C = Float64Array.from(C0);
  const labels = new Int32Array(n).fill(-1);
  let inertia = Infinity;
  for (let it = 0; it < maxIter; it++) {
    let changed = 0;
    inertia = 0;
    let worst = 0;
    let worstD = -1;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const dd = dist2(X, i, C, c, d);
        if (dd < bd) {
          bd = dd;
          best = c;
        }
      }
      if (labels[i] !== best) changed++;
      labels[i] = best;
      inertia += bd;
      if (bd > worstD) {
        worstD = bd;
        worst = i;
      }
    }
    const sums = new Float64Array(k * d);
    const counts = new Int32Array(k);
    for (let i = 0; i < n; i++) {
      const c = labels[i];
      counts[c]++;
      const a = i * d;
      const b = c * d;
      for (let j = 0; j < d; j++) sums[b + j] += X[a + j];
    }
    for (let c = 0; c < k; c++) {
      if (!counts[c]) {
        C.set(X.subarray(worst * d, worst * d + d), c * d);
        changed = Math.max(changed, 1);
        continue;
      }
      for (let j = 0; j < d; j++) C[c * d + j] = sums[c * d + j] / counts[c];
    }
    if (!changed) break;
  }
  return { C, labels, inertia };
}

/** Mean silhouette for sample points given their labels, using a precomputed distance matrix. */
function silhouette(D: Float64Array, m: number, labels: Int32Array, k: number): number {
  const counts = new Int32Array(k);
  for (let i = 0; i < m; i++) counts[labels[i]]++;
  let total = 0;
  let used = 0;
  const sums = new Float64Array(k);
  for (let i = 0; i < m; i++) {
    sums.fill(0);
    const row = i * m;
    for (let j = 0; j < m; j++) if (j !== i) sums[labels[j]] += D[row + j];
    const own = labels[i];
    if (counts[own] <= 1) continue; // silhouette of a singleton is 0 by convention
    const a = sums[own] / (counts[own] - 1);
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== own && counts[c]) b = Math.min(b, sums[c] / counts[c]);
    if (!isFinite(b)) continue;
    total += (b - a) / Math.max(a, b, 1e-12);
    used++;
  }
  return used ? total / m : 0;
}

export type KScore = { k: number; silhouette: number; inertia: number };
export type ClusterFit = {
  k: number;
  auto: boolean;
  silhouette: number;
  scores: KScore[];
  centroids: number[][]; // model space (standardised + weighted)
  labels: Int32Array; // per input row, 0..k-1, clusters ordered by size desc
  sizes: number[];
  ms: number;
  sample: { fit: number; silhouette: number };
};

/**
 * Fit k-means. `k` fixed ⇒ just that k; otherwise k = 3..7 chosen by silhouette.
 */
export function fitClusters(model: Model, rows: VFRow[], opts: { k?: number; minK?: number; maxK?: number; seed?: number; restarts?: number; fitSample?: number; silSample?: number } = {}): ClusterFit {
  const t0 = Date.now();
  const n = rows.length;
  const d = model.features.length;
  if (n < 20) throw new Error(`Need at least 20 visitors with features to cluster (have ${n}). Run the rollup or collect more traffic first.`);
  const X = matrix(model, rows);
  const rand = rng(opts.seed ?? 42);
  const restarts = opts.restarts ?? 4;

  // sample for fitting candidate k's
  const fitIdx = sampleIdx(n, opts.fitSample ?? 6000, rand);
  const fn = fitIdx.length;
  const XS = new Float64Array(fn * d);
  fitIdx.forEach((src, i) => XS.set(X.subarray(src * d, src * d + d), i * d));

  // silhouette sample (subset of the fit sample) + its distance matrix
  const sm = Math.min(fn, opts.silSample ?? 1500);
  const Dm = new Float64Array(sm * sm);
  for (let i = 0; i < sm; i++) {
    for (let j = i + 1; j < sm; j++) {
      const v = Math.sqrt(dist2(XS, i, XS, j, d));
      Dm[i * sm + j] = v;
      Dm[j * sm + i] = v;
    }
  }

  // Auto mode searches k = 3..7: two clusters (engaged vs not) is rarely actionable for marketers.
  // k = 2 is only used when the caller asks for it explicitly.
  const maxK = Math.max(3, Math.min(opts.maxK ?? 7, Math.floor(n / 10)));
  const minK = Math.min(maxK, Math.max(2, opts.minK ?? 3));
  const ks = opts.k ? [Math.max(2, Math.min(12, Math.round(opts.k)))] : Array.from({ length: maxK - minK + 1 }, (_, i) => minK + i);

  const scores: KScore[] = [];
  let best: { k: number; C: Float64Array; sil: number } | null = null;
  for (const k of ks) {
    let bestFit: { C: Float64Array; labels: Int32Array; inertia: number } | null = null;
    for (let r = 0; r < restarts; r++) {
      const fit = lloyd(XS, fn, d, k, kmeansPP(XS, fn, d, k, rand), 60);
      if (!bestFit || fit.inertia < bestFit.inertia) bestFit = fit;
    }
    const sil = silhouette(Dm, sm, bestFit!.labels.subarray(0, sm), k);
    scores.push({ k, silhouette: round(sil, 4), inertia: round(bestFit!.inertia / fn, 4) });
    if (!best || sil > best.sil) best = { k, C: bestFit!.C, sil };
  }

  // full-data pass from the winning centroids
  const k = best!.k;
  const full = lloyd(X, n, d, k, best!.C, 40);
  // order clusters by size desc
  const counts = Array.from({ length: k }, (_, c) => ({ c, n: 0 }));
  for (let i = 0; i < n; i++) counts[full.labels[i]].n++;
  counts.sort((a, b) => b.n - a.n);
  const remap = new Int32Array(k);
  counts.forEach((x, newIdx) => (remap[x.c] = newIdx));
  const labels = full.labels.map((l) => remap[l]);
  const centroids = counts.map((x) => Array.from(full.C.subarray(x.c * d, x.c * d + d), (v) => round(v, 6)));

  // silhouette of the final full-data labelling on the same sample
  const finalSampleLabels = new Int32Array(sm);
  for (let i = 0; i < sm; i++) finalSampleLabels[i] = labels[fitIdx[i]];
  const finalSil = silhouette(Dm, sm, finalSampleLabels, k);

  return {
    k,
    auto: !opts.k,
    silhouette: round(finalSil, 4),
    scores,
    centroids,
    labels,
    sizes: counts.map((x) => x.n),
    ms: Date.now() - t0,
    sample: { fit: fn, silhouette: sm },
  };
}

/** Assign rows to the nearest of saved centroids (scheduled refresh of cluster segments). */
export function assignToCentroids(model: Model, centroids: number[][], rows: VFRow[]): Int32Array {
  const d = model.features.length;
  const k = centroids.length;
  const C = new Float64Array(k * d);
  centroids.forEach((c, i) => {
    if (c.length !== d) throw new Error("Saved cluster model doesn't match its centroids — re-run cluster discovery.");
    C.set(c, i * d);
  });
  const X = matrix(model, rows);
  return assign(X, rows.length, d, C, k).labels;
}

export type Deviation = { key: string; label: string; group: Feature["group"]; z: number; value: number; overall: number; unit?: string; text: string };
export type CentroidStat = { key: string; label: string; value: number; overall: number; unit?: string };

/**
 * Describe each cluster in original units: mean of the raw feature per member vs overall,
 * and the features whose standardised centroid deviates most from 0.
 */
export function describeClusters(model: Model, rows: VFRow[], labels: Int32Array, k: number) {
  const d = model.features.length;
  const n = rows.length;
  const rawSum = Array.from({ length: k }, () => new Float64Array(d));
  const zSum = Array.from({ length: k }, () => new Float64Array(d));
  const rawAll = new Float64Array(d);
  const counts = new Int32Array(k);
  const v = new Float64Array(d);
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const c = labels[i];
    counts[c]++;
    let affTotal = 0;
    for (const key in r.affinity ?? {}) affTotal += Number(r.affinity[key]) || 0;
    const inTop = !!r.geo_region && model.regions.includes(r.geo_region);
    vectorOf(model, r, v, false);
    for (let j = 0; j < d; j++) {
      const f = model.features[j];
      const raw = f.key === "region:Other" ? (inTop ? 0 : 1) : rawValue(f, r, affTotal);
      rawSum[c][j] += raw;
      rawAll[j] += raw;
      zSum[c][j] += (v[j] - model.means[j]) / model.stds[j];
    }
  }
  return Array.from({ length: k }, (_, c) => {
    const cnt = Math.max(1, counts[c]);
    const stats: CentroidStat[] = model.features.map((f, j) => ({
      key: f.key,
      label: f.label,
      value: round(rawSum[c][j] / cnt, 3),
      overall: round(rawAll[j] / Math.max(1, n), 3),
      unit: f.unit,
    }));
    const devs: Deviation[] = model.features
      .map((f, j) => {
        const z = zSum[c][j] / cnt;
        const s = stats[j];
        return { key: f.key, label: f.label, group: f.group, z: round(z, 3), value: s.value, overall: s.overall, unit: f.unit, text: devText(f, s.value, s.overall) };
      })
      // one-hot/share "absences" (Karnataka 0% vs 17%) are noise next to what the cluster IS
      .filter((x) => x.key !== "region:Other" && Math.abs(x.z) >= 0.25 && !((x.group === "region" || x.group === "device" || x.group === "affinity") && x.z < 0))
      .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
      .slice(0, 6);
    return { index: c, size: counts[c], stats, deviations: devs };
  });
}

function devText(f: Feature, value: number, overall: number) {
  const name = f.label.replace(/^(Interest|Device|Region): /, "");
  if (f.kind === "share" || f.kind === "onehot") return `${name} ${(value * 100).toFixed(0)}% vs ${(overall * 100).toFixed(0)}%`;
  if (f.kind === "ordinal") return `Funnel depth ${value.toFixed(1)} vs ${overall.toFixed(1)} (of 4)`;
  const unit = f.unit === "%" ? "%" : f.unit === "min" ? " min" : f.unit === "days" ? " days" : "";
  const dp = Math.abs(value) >= 10 ? 0 : 1;
  return `${name} ${value.toFixed(dp)}${unit} vs ${overall.toFixed(dp)}${unit}`;
}

const round = (x: number, dp: number) => {
  const p = 10 ** dp;
  return Math.round(x * p) / p;
};
