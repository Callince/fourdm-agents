/**
 * Small, dependency-free statistics used by the assessments. Pure functions only.
 */

export const Z95 = 1.959964;

export function mean(xs: number[]) {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0;
}
export function variance(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
}
export function sd(xs: number[]) {
  return Math.sqrt(variance(xs));
}
export function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const ratio = (a: number, b: number) => (b ? a / b : 0);
/** Rate as a percentage, rounded to 1 decimal (the form every % fact uses). */
export const pctv = (a: number, b: number, d = 1) => round(b ? (100 * a) / b : 0, d);
export function round(x: number, d = 1) {
  if (!isFinite(x)) return 0;
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
/** Sensible rounding for display facts: integers stay integers, small values get 2 d.p. */
export function nice(x: number) {
  if (!isFinite(x)) return 0;
  const a = Math.abs(x);
  if (a >= 100) return Math.round(x);
  if (a >= 10) return round(x, 1);
  return round(x, 2);
}

/** Wald CI for a difference of two proportions. */
export function diffProp(x1: number, n1: number, x2: number, n2: number) {
  const p1 = ratio(x1, n1);
  const p2 = ratio(x2, n2);
  const se = Math.sqrt((n1 ? (p1 * (1 - p1)) / n1 : 0) + (n2 ? (p2 * (1 - p2)) / n2 : 0));
  const d = p1 - p2;
  return { p1, p2, diff: d, se, lo: d - Z95 * se, hi: d + Z95 * se, z: se ? d / se : 0 };
}

/** Welch difference of means with 95% CI and Cohen's d (pooled SD). */
export function diffMeans(a: number[], b: number[]) {
  const ma = mean(a);
  const mb = mean(b);
  const va = variance(a);
  const vb = variance(b);
  const se = Math.sqrt((a.length ? va / a.length : 0) + (b.length ? vb / b.length : 0));
  const pooled = Math.sqrt(((a.length - 1) * va + (b.length - 1) * vb) / Math.max(1, a.length + b.length - 2));
  const d = ma - mb;
  return { ma, mb, diff: d, se, lo: d - Z95 * se, hi: d + Z95 * se, cohenD: pooled ? d / pooled : 0 };
}

export function pearson(x: number[], y: number[]) {
  const n = Math.min(x.length, y.length);
  if (n < 3) return null;
  const mx = mean(x.slice(0, n));
  const my = mean(y.slice(0, n));
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Correlation of x(t) with y(t + lag) for lag = 0..maxLag. */
export function laggedCorrelations(x: number[], y: number[], maxLag: number) {
  const out: { lag: number; r: number | null; n: number }[] = [];
  for (let lag = 0; lag <= maxLag; lag++) {
    const xs = x.slice(0, x.length - lag);
    const ys = y.slice(lag);
    const n = Math.min(xs.length, ys.length);
    out.push({ lag, r: n >= 4 ? pearson(xs.slice(0, n), ys.slice(0, n)) : null, n });
  }
  return out;
}

/** AUC via Mann–Whitney U: P(score of a positive > score of a negative). */
export function auc(pos: number[], neg: number[]) {
  if (!pos.length || !neg.length) return null;
  const all = [...pos.map((v) => ({ v, p: 1 })), ...neg.map((v) => ({ v, p: 0 }))].sort((a, b) => a.v - b.v);
  let rankSum = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j < all.length && all[j].v === all[i].v) j++;
    const r = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) if (all[k].p) rankSum += r;
    i = j;
  }
  return (rankSum - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}

/** Seeded PRNG so bootstrap CIs are reproducible run to run. */
export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function quantile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// ── Text: tokenising, stemming, clustering ─────────────────────────────
const STOP = new Set("a an and are as at be by for from how i in is it me my near of on or the to what when where which who why with vs versus you your can do does get".split(" "));
export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .map(stem);
}
function stem(t: string) {
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("es")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}
export function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i);
}

/**
 * TF-IDF-weighted greedy agglomeration: terms sorted by volume; each joins the first cluster
 * whose token set it overlaps (weighted Jaccard ≥ threshold), else starts a new one.
 */
export function clusterTerms(terms: { term: string; count: number }[], threshold = 0.3) {
  const docs = terms.map((t) => new Set(tokens(t.term)));
  const df = new Map<string, number>();
  for (const d of docs) for (const tok of d) df.set(tok, (df.get(tok) ?? 0) + 1);
  const idf = (tok: string) => Math.log(1 + terms.length / (df.get(tok) ?? 1));
  const wj = (a: Set<string>, b: Set<string>) => {
    let inter = 0, uni = 0;
    for (const x of new Set([...a, ...b])) {
      const w = idf(x);
      uni += w;
      if (a.has(x) && b.has(x)) inter += w;
    }
    return uni ? inter / uni : 0;
  };
  const order = terms.map((_, i) => i).sort((a, b) => terms[b].count - terms[a].count);
  const clusters: { label: string; tokens: Set<string>; members: { term: string; count: number }[] }[] = [];
  for (const i of order) {
    const d = docs[i];
    let best = -1, bestS = 0;
    clusters.forEach((c, ci) => {
      const s = wj(d, c.tokens);
      if (s > bestS) { bestS = s; best = ci; }
    });
    if (best >= 0 && bestS >= threshold) {
      clusters[best].members.push(terms[i]);
      for (const t of d) clusters[best].tokens.add(t);
    } else clusters.push({ label: terms[i].term, tokens: new Set(d), members: [terms[i]] });
  }
  return clusters.map((c) => ({ label: c.label, members: c.members, volume: c.members.reduce((s, m) => s + m.count, 0) })).sort((a, b) => b.volume - a.volume);
}

const INTENT_LEX: [string, RegExp][] = [
  ["Comparison", /\b(vs|versus|compare|comparison|better|difference|alternative)\b/],
  ["Transactional", /\b(price|cost|emi|buy|offer|exchange|booking|book|dealer|showroom|near me|finance|loan|discount|on road|test ride|quote)\b/],
  ["Support / ownership", /\b(service|warranty|repair|charger|spare|manual|center|centre|insurance)\b/],
  ["Informational", /\b(how|what|why|range|time|speed|subsidy|guide|review|spec|battery|km|mileage|charging)\b/],
];
export function intentOf(term: string) {
  const t = term.toLowerCase();
  for (const [name, re] of INTENT_LEX) if (re.test(t)) return name;
  return "Navigational / other";
}
