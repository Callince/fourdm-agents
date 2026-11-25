// Small-area estimation for the geography view. Scales the items whose place
// could be read up to every item collected, place by place, at country, state,
// district, city and pincode level, with 95% intervals and an out-of-sample
// accuracy check.
//
// Method (hierarchical empirical-Bayes beta-binomial):
//  - Every place's share of its parent (city of district, district of state,
//    state of country) gets a Beta prior centred on that share across all
//    other stories, so thin places borrow strength from the parent level and
//    from the corpus instead of swinging on two or three items.
//  - The prior strength κ is chosen by 5-fold cross-validated marginal
//    likelihood: the value that best predicts items the model has not seen.
//  - Scale-up: items with no readable place are allocated stratum by stratum
//    (platform for "From", outlet for "About"), on the assumption that within a
//    stratum they are spread like the items whose place could be read.
//  - Intervals: 2,000 posterior draws through the whole tree, plus binomial
//    noise for the unplaced items.
//  - Accuracy (back-test): the places of known items are hidden at the real
//    missing rate, the model rebuilds each place's total, and the rebuilt totals
//    are scored against the true ones (1 − weighted absolute error). Interval
//    coverage is scored the same way.
import { q } from './db.js';
import { PLACES, chain } from './geo.js';

export const LEVELS = ['country', 'state', 'district', 'city', 'pincode'];
const GRID = [0.5, 1, 2, 5, 10, 20, 50, 100, 200];
const FOLDS = 5, DRAWS = 2000, MIN_PLACED = 10;
export const TARGET = 0.95;
export const FROM_PRIVACY_MIN = 20;     // "From" describes people: cells under this stay pooled
const ROOT = '*';

// ---------- numerics ----------
const LG = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1; let a = 0.99999999999980993; const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += LG[i] / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const lbeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);
const lchoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const lbetabinom = (x, n, a, b) => lchoose(n, x) + lbeta(x + a, n - x + b) - lbeta(a, b);

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
function normal(r) { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }
function gamma(r, k) {                       // Marsaglia–Tsang
  if (k < 1) return gamma(r, k + 1) * Math.pow(r() || 1e-12, 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) { let x, v; do { x = normal(r); v = 1 + c * x; } while (v <= 0); v = v * v * v; const u = r(); if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v; }
}
const beta = (r, a, b) => { const x = gamma(r, Math.max(a, 1e-6)), y = gamma(r, Math.max(b, 1e-6)); return x / (x + y || 1); };
function binom(r, n, p) {
  if (n <= 0 || p <= 0) return 0; if (p >= 1) return n;
  if (n < 60) { let k = 0; for (let i = 0; i < n; i++) if (r() < p) k++; return k; }
  return Math.max(0, Math.min(n, Math.round(n * p + normal(r) * Math.sqrt(n * p * (1 - p)))));
}
const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1) + 0.5)))];

// Central 95% predictive interval of a beta-binomial.
function bbInterval(n, a, b) {
  if (n > 3000) { const m = n * a / (a + b), v = n * a * b * (a + b + n) / ((a + b) ** 2 * (a + b + 1)); return [Math.max(0, Math.floor(m - 1.96 * Math.sqrt(v))), Math.min(n, Math.ceil(m + 1.96 * Math.sqrt(v)))]; }
  let cdf = 0, lo = null; const base = lbeta(a, b);
  for (let x = 0; x <= n; x++) {
    cdf += Math.exp(lchoose(n, x) + lbeta(x + a, n - x + b) - base);
    if (lo == null && cdf >= 0.025) lo = x;
    if (cdf >= 0.975) return [lo, x];
  }
  return [lo ?? 0, n];
}

// ---------- tree ----------
export function parentOf(id) {
  if (id === ROOT) return null;
  const p = PLACES.get(id); if (!p) return null;
  return p.level === 'country' ? ROOT : p.parent || 'C:' + p.country;
}
// Places an item counts towards: its place and every ancestor. A language-only
// guess ("low") says nothing below state level.
export function placeSet(placements) {
  const out = new Set();
  for (const { place, confidence } of placements)
    for (const p of chain(place)) if (confidence !== 'low' || p.level === 'country' || p.level === 'state') out.add(p.id);
  return out;
}
function tally(items) {
  const n = new Map(); let placed = 0;
  for (const it of items) { if (!it.places.size) continue; placed++; for (const p of it.places) n.set(p, (n.get(p) || 0) + 1); }
  n.set(ROOT, placed); return n;
}
function childCounts() { const k = new Map(); for (const p of PLACES.values()) { const par = parentOf(p.id); if (par) k.set(par, (k.get(par) || 0) + 1); } return k; }
// Prior mean share of a place within its parent, from the other stories.
function priorMean(corpus, K) { return (c) => { const par = parentOf(c); return Math.min(0.99, ((corpus.get(c) || 0) + 1 / (K.get(par) || 1)) / ((corpus.get(par) || 0) + 1)); }; }

// Strata: platform for "From", outlet for "About". Strata with fewer than 10
// items are pooled so that a one-post outlet cannot carry its own estimate.
function stratify(items) {
  const size = new Map(); for (const it of items) size.set(it.stratum, (size.get(it.stratum) || 0) + 1);
  return (it) => ((size.get(it.stratum) || 0) >= 10 ? it.stratum : '(small)');
}
const byStratum = (items, key) => { const g = new Map(); for (const it of items) { const k = key(it); if (!g.has(k)) g.set(k, []); g.get(k).push(it); } return g; };

// ---------- choosing the two prior strengths by 5-fold cross-validated marginal likelihood ----------
// k: how far the story's place shares are pulled toward the other stories'.
// ks: how far each stratum's shares are pulled toward the story's.
const KS_GRID = [...GRID, 1000];
function chooseKappa(items, m, level, seed) {
  const key = stratify(items);
  const placed = items.filter((it) => it.places.size);
  const r = rng(seed); const order = placed.map((it) => [r(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const folds = Array.from({ length: FOLDS }, (_, f) => order.filter((_, i) => i % FOLDS === f));
  const cells = [...tally(placed).keys()].filter((c) => c !== ROOT && PLACES.get(c)?.level === level);
  const splits = folds.map((_, f) => [folds.filter((_, g) => g !== f).flat(), folds[f]]);
  const ll = GRID.map(() => 0);
  for (const [trainItems, testItems] of splits) {
    const tr = tally(trainItems), te = tally(testItems);
    for (const c of cells) {
      const P = parentOf(c), nP = te.get(P) || 0; if (!nP) continue;
      const x = te.get(c) || 0, nc = tr.get(c) || 0, nPt = tr.get(P) || 0, mc = m(c);
      GRID.forEach((k, i) => { ll[i] += lbetabinom(x, nP, nc + k * mc, Math.max(1e-9, nPt - nc + k * (1 - mc))); });
    }
  }
  const k = GRID[ll.indexOf(Math.max(...ll))];
  const lls = KS_GRID.map(() => 0);
  for (const [trainItems, testItems] of splits) {
    const tr = tally(trainItems), trS = byStratum(trainItems, key), teS = byStratum(testItems, key);
    for (const [s, test] of teS) {
      const ts = tally(test), trs = tally(trS.get(s) || []);
      for (const c of cells) {
        const P = parentOf(c), nP = ts.get(P) || 0; if (!nP) continue;
        const th = ((tr.get(c) || 0) + k * m(c)) / ((tr.get(P) || 0) + k);
        const x = ts.get(c) || 0, nc = trs.get(c) || 0, nPt = trs.get(P) || 0;
        KS_GRID.forEach((ks, i) => { lls[i] += lbetabinom(x, nP, nc + ks * th, Math.max(1e-9, nPt - nc + ks * (1 - th))); });
      }
    }
  }
  return { k, ks: KS_GRID[lls.indexOf(Math.max(...lls))] };
}

// ---------- back-test: hide places we know, rebuild them, score against the truth ----------
// The places of a random share of the placed items are hidden (the same share
// as is really missing, between 20% and 80%), the model scales the rest back up,
// and each place's rebuilt total is compared with its true total. Five repeats.
const REPEATS = 5, BT_DRAWS = 400;
function backtest(items, m, level, kappa, seed) {
  const placed = items.filter((it) => it.places.size);
  const hidden = Math.min(0.8, Math.max(0.2, 1 - placed.length / Math.max(1, items.length)));
  const truth = tally(placed);
  const cells = [...truth.keys()].filter((c) => c !== ROOT && PLACES.get(c)?.level === level);
  const base = { kappa: kappa.k, kappaStrata: kappa.ks, method: 'back-test', hidden, repeats: REPEATS };
  if (!cells.length) return { ...base, cellsTested: 0, itemsTested: 0, accuracy: null, baseline: null, coverage: null };
  const total = cells.reduce((s, c) => s + truth.get(c), 0);
  const r = rng(seed ^ 0x5bd1e995);
  let err = 0, naiveErr = 0, covered = 0, tested = 0;
  for (let k = 0; k < REPEATS; k++) {
    const masked = placed.map((it) => (r() < hidden ? { stratum: it.stratum, places: new Set() } : it));
    const est = estimator(masked, m, kappa), kept = est.n;
    const bands = new Map(cells.map((c) => [c, []]));
    for (let d = 0; d < BT_DRAWS; d++) { const one = est.draw(r); for (const c of cells) bands.get(c).push(one(c)); }
    for (const c of cells) {
      const t = truth.get(c), p = est.point(c);
      err += Math.abs(p - t);
      naiveErr += Math.abs(((kept.get(c) || 0) / Math.max(1, kept.get(ROOT))) * placed.length - t);
      const s = bands.get(c).sort((a, b) => a - b);
      if (t >= Math.min(quantile(s, 0.025), p) && t <= Math.max(quantile(s, 0.975), p)) covered++;
      tested++;
    }
  }
  return { ...base, cellsTested: cells.length, itemsTested: total,
    accuracy: Math.max(0, 1 - err / (REPEATS * total)), baseline: Math.max(0, 1 - naiveErr / (REPEATS * total)), coverage: covered / tested };
}
export function validateLevel(items, corpus, level, seed = 1) {
  const m = priorMean(corpus, childCounts());
  return backtest(items, m, level, chooseKappa(items, m, level, seed), seed);
}

// ---------- estimation ----------
// Down the tree, stratum by stratum: a place's scaled count in a stratum is what
// was observed there plus its share of the parent's items not yet placed at
// this level. The stratum's share is pulled toward the story's (ks), and the
// story's toward the other stories' (k).
function estimator(items, m, { k, ks }) {
  const n = tally(items), key = stratify(items);
  const strata = [...byStratum(items, key).values()].map((g) => ({ N: g.length, n: tally(g) }));
  const post = (c) => { const P = parentOf(c), nc = n.get(c) || 0, nP = n.get(P) || 0, mc = m(c); return [nc + k * mc, Math.max(1e-9, nP - nc + k * (1 - mc))]; };
  const sPost = (s, c, th) => { const ns = s.n.get(c) || 0; return [ns + ks * th, Math.max(1e-9, (s.n.get(parentOf(c)) || 0) - ns + ks * (1 - th))]; };

  const memo = strata.map(() => new Map());
  const pointS = (i, c) => {
    if (c === ROOT) return strata[i].N;
    if (memo[i].has(c)) return memo[i].get(c);
    const s = strata[i], P = parentOf(c), [a, b] = post(c), [as, bs] = sPost(s, c, a / (a + b));
    const v = (s.n.get(c) || 0) + Math.max(0, pointS(i, P) - (s.n.get(P) || 0)) * as / (as + bs);
    memo[i].set(c, v); return v;
  };
  const point = (c) => strata.reduce((t, _, i) => t + pointS(i, c), 0);

  const draw = (r) => {
    const th = new Map(), dm = strata.map(() => new Map());
    const theta = (c) => { if (!th.has(c)) { const [a, b] = post(c); th.set(c, beta(r, a, b)); } return th.get(c); };
    const oneS = (i, c) => {
      if (c === ROOT) return strata[i].N;
      if (dm[i].has(c)) return dm[i].get(c);
      const s = strata[i], P = parentOf(c), [as, bs] = sPost(s, c, theta(c));
      const v = (s.n.get(c) || 0) + binom(r, Math.max(0, oneS(i, P) - (s.n.get(P) || 0)), beta(r, as, bs));
      dm[i].set(c, v); return v;
    };
    return (c) => strata.reduce((t, _, i) => t + oneS(i, c), 0);
  };
  return { n, N: items.length, placed: n.get(ROOT), point, draw, strata: strata.length };
}

// Pure core: items = [{ stratum, places: Set }], corpus = Map(place -> count in other stories, '*' = placed items).
export function fitModel(items, corpus, level, { seed = 1, privacyMin = 0 } = {}) {
  const placed = items.filter((it) => it.places.size).length;
  if (placed < MIN_PLACED) return { level, total: items.length, placed, error: `Not enough placed items to model yet: ${placed} placed, ${MIN_PLACED} needed.` };
  const m = priorMean(corpus, childCounts());
  const kappa = chooseKappa(items, m, level, seed);
  const validation = backtest(items, m, level, kappa, seed);
  const est = estimator(items, m, kappa);
  const cellsAll = [...est.n.keys()].filter((c) => c !== ROOT && PLACES.get(c)?.level === level);
  const shown = cellsAll.filter((c) => (est.n.get(c) || 0) >= privacyMin);
  const pooled = cellsAll.filter((c) => !shown.includes(c));
  const r = rng(seed ^ 0x9e3779b9);
  const draws = new Map([...shown, '~pooled', '~rest'].map((c) => [c, []]));
  for (let d = 0; d < DRAWS; d++) {
    const one = est.draw(r); let sum = 0;
    for (const c of shown) { const v = one(c); draws.get(c).push(v); sum += v; }
    let pv = 0; for (const c of pooled) pv += one(c); draws.get('~pooled').push(pv);
    draws.get('~rest').push(Math.max(0, est.N - sum - pv));
  }
  const band = (c) => { const s = draws.get(c).sort((a, b) => a - b); return [quantile(s, 0.025), quantile(s, 0.975)]; };
  const cells = shown.map((c) => { const p = PLACES.get(c); const estimate = Math.round(est.point(c)); const [lo, hi] = band(c);
    return { place: c, name: p.name, parent: p.parent ? PLACES.get(p.parent)?.name : null, observed: est.n.get(c) || 0, estimate, lo: Math.min(lo, estimate), hi: Math.max(hi, estimate), share: estimate / est.N };
  }).sort((a, b) => b.estimate - a.estimate);
  const pooledEst = Math.round(pooled.reduce((s, c) => s + est.point(c), 0));
  const restEst = Math.max(0, est.N - cells.reduce((s, c) => s + c.estimate, 0) - pooledEst);
  const [plo, phi] = band('~pooled'), [rlo, rhi] = band('~rest');
  return {
    level, total: est.N, placed: est.placed, strata: est.strata, cells,
    pooled: pooled.length ? { places: pooled.length, observed: pooled.reduce((s, c) => s + (est.n.get(c) || 0), 0), estimate: pooledEst, lo: Math.min(plo, pooledEst), hi: Math.max(phi, pooledEst) } : null,
    rest: { estimate: restEst, lo: Math.min(rlo, restEst), hi: Math.max(rhi, restEst) },
    validation: { ...validation, target: TARGET, met: validation.accuracy != null && validation.accuracy >= TARGET },
  };
}

// ---------- database side ----------
export function loadItems(storyId, axis) {
  const rows = q('SELECT item_kind, item_id, place_id, confidence FROM item_geo WHERE story_id=? AND axis=?').all(storyId, axis);
  const base = axis === 'from'
    ? q('SELECT id, platform s FROM social_items WHERE story_id=?').all(storyId).map((r) => ['social' + r.id, r.s || 'other'])
    : q('SELECT sd.document_id id, d.host s FROM story_documents sd JOIN documents d ON d.id = sd.document_id WHERE sd.story_id=?').all(storyId).map((r) => ['doc' + r.id, r.s || 'other']);
  const byItem = new Map(base.map(([k, s]) => [k, { stratum: s, placements: [] }]));
  for (const r of rows) { const k = r.item_kind + r.item_id; if (!byItem.has(k)) byItem.set(k, { stratum: 'other', placements: [] }); byItem.get(k).placements.push({ place: r.place_id, confidence: r.confidence }); }
  return [...byItem.values()].map((it) => ({ stratum: it.stratum, places: placeSet(it.placements) }));
}

const corpusCache = new Map();
export function loadCorpus(storyId, axis) {
  const key = axis + '|' + storyId, hit = corpusCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.v;
  const v = new Map();
  for (const r of q('SELECT place_id, confidence, COUNT(DISTINCT item_kind || item_id) n FROM item_geo WHERE axis=? AND story_id<>? GROUP BY place_id, confidence').all(axis, storyId))
    for (const p of placeSet([{ place: r.place_id, confidence: r.confidence }])) v.set(p, (v.get(p) || 0) + r.n);
  v.set(ROOT, q('SELECT COUNT(DISTINCT story_id || item_kind || item_id) n FROM item_geo WHERE axis=? AND story_id<>?').get(axis, storyId).n);
  corpusCache.set(key, { at: Date.now(), v });
  return v;
}

export function modelView(storyId, axis, level) {
  if (!LEVELS.includes(level)) return { error: 'Unknown level.' };
  const items = loadItems(storyId, axis), corpus = loadCorpus(storyId, axis), seed = hash(storyId + axis);
  const privacyMin = axis === 'from' ? FROM_PRIVACY_MIN : 0;
  const out = fitModel(items, corpus, level, { seed, privacyMin });
  if (out.error) return { axis, ...out };
  // The deepest level at which the model clears the accuracy target.
  let reliableTo = null;
  for (const L of LEVELS) {
    if (L === 'pincode' && axis === 'from') break;
    const v = L === level ? out.validation : validateLevel(items, corpus, L, seed);
    if (v.accuracy == null) continue;
    if (v.accuracy >= TARGET) reliableTo = L; else break;
  }
  return { axis, privacyMin, reliableTo, ...out };
}
