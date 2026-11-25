/**
 * Lead scoring core (§8) — pure functions, no I/O.
 *
 * Two scores are computed and kept separate, then blended:
 *   explicit  (0–100) what the person told us: intent, urgency/timeline, budget, product clarity
 *   implicit  (0–100) what they did before converting: depth/recency of research, high-intent
 *             actions, return visits, comparisons, calculator, dealer locator, video completion.
 *             First-time converters with no history sit at a neutral 50 — never penalised.
 *   combined  = blend.explicit × explicit + blend.implicit × implicit
 * Every feature is normalised to 0..1 so the per-feature weights (defaults below, or a
 * per-tenant model fitted from DealOutcomes) read as "share of the score".
 */

export const EXPLICIT_KEYS = ["intent", "urgency", "budget", "product", "contact"] as const;
export const IMPLICIT_KEYS = ["depth", "time", "returns", "recent", "calculator", "dealer_locator", "whatsapp", "comparisons", "video", "downloads", "intent_pages", "scroll"] as const;
export type ExplicitKey = (typeof EXPLICIT_KEYS)[number];
export type ImplicitKey = (typeof IMPLICIT_KEYS)[number];
export type ExplicitFeatures = Record<ExplicitKey, number> & { vague: number };
export type ImplicitFeatures = Record<ImplicitKey, number>;

export const FEATURE_LABELS: Record<ExplicitKey | ImplicitKey | "vague", string> = {
  intent: "Stated intent (test ride, buy, price/EMI ask)",
  urgency: "Urgency / timeline",
  budget: "Budget or finance clarity",
  product: "Product clarity",
  contact: "Contact completeness",
  vague: "Vague / far-off (penalty)",
  depth: "Research depth (pages)",
  time: "Time spent researching",
  returns: "Return visits",
  recent: "Recent research burst (7 days)",
  calculator: "Price / EMI calculator",
  dealer_locator: "Dealer locator",
  whatsapp: "WhatsApp click-to-chat",
  comparisons: "Model comparisons",
  video: "Video completions",
  downloads: "Brochure / spec downloads",
  intent_pages: "High-intent page visits",
  scroll: "Scroll depth",
};

export type Weights = {
  blend: { explicit: number; implicit: number };
  explicit: Record<ExplicitKey, number>;
  vaguePenalty: number;
  implicit: Record<ImplicitKey, number>;
  /** saturation of the implicit curve: 100·(1−e^(−k·s))/(1−e^(−k)) */
  implicitK: number;
  /** optional win-probability calibration p = σ(a + b·combined/100), fitted on outcomes */
  calib?: { a: number; b: number };
};

export const DEFAULT_WEIGHTS: Weights = {
  blend: { explicit: 0.45, implicit: 0.55 },
  explicit: { intent: 0.3, urgency: 0.25, budget: 0.2, product: 0.15, contact: 0.1 },
  vaguePenalty: 0.35,
  implicit: {
    depth: 0.1, time: 0.08, returns: 0.12, recent: 0.06, calculator: 0.14, dealer_locator: 0.14,
    whatsapp: 0.06, comparisons: 0.1, video: 0.05, downloads: 0.05, intent_pages: 0.06, scroll: 0.04,
  },
  implicitK: 2.2,
};

export const BANDS = [
  { band: "hot", min: 75 },
  { band: "warm", min: 55 },
  { band: "cool", min: 35 },
  { band: "cold", min: 0 },
] as const;
export type Band = "hot" | "warm" | "cool" | "cold";
export const bandOf = (score: number): Band => (score >= 75 ? "hot" : score >= 55 ? "warm" : score >= 35 ? "cool" : "cold");

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);
const round1 = (x: number) => Math.round(x * 10) / 10;

/** Merge stored/partial weights over defaults so an older model version never breaks scoring. */
export function normalizeWeights(w: unknown): Weights {
  const src = (w && typeof w === "object" ? w : {}) as Partial<Weights>;
  const out: Weights = JSON.parse(JSON.stringify(DEFAULT_WEIGHTS));
  if (src.blend && Number.isFinite(src.blend.explicit) && Number.isFinite(src.blend.implicit)) {
    const s = src.blend.explicit + src.blend.implicit;
    if (s > 0) out.blend = { explicit: src.blend.explicit / s, implicit: src.blend.implicit / s };
  }
  for (const k of EXPLICIT_KEYS) if (Number.isFinite(src.explicit?.[k])) out.explicit[k] = src.explicit![k];
  for (const k of IMPLICIT_KEYS) if (Number.isFinite(src.implicit?.[k])) out.implicit[k] = src.implicit![k];
  if (Number.isFinite(src.vaguePenalty)) out.vaguePenalty = src.vaguePenalty!;
  if (Number.isFinite(src.implicitK) && src.implicitK! > 0) out.implicitK = src.implicitK!;
  if (src.calib && Number.isFinite(src.calib.a) && Number.isFinite(src.calib.b)) out.calib = src.calib;
  return out;
}

// ───────────────────────── Explicit: rules extractor ─────────────────────────

export type ExplicitInput = {
  message?: string | null;
  productInterest?: string | null;
  preferredDate?: string | Date | null;
  source?: string | null;
  hasPhone?: boolean;
  hasEmail?: boolean;
  hasLocation?: boolean;
  createdAt?: Date;
  /** product names the brand sells, for product-clarity matching */
  catalog?: string[];
};

export type Evidence = { label: string; points: number; kind: "plus" | "minus" | "neutral" };

export type ExplicitResult = {
  features: ExplicitFeatures;
  extracted: { budgetInr: number | null; timeline: string | null; asks: string[] };
  evidence: Evidence[];
};

const FESTIVALS = "diwali|deepavali|dussehra|dasara|navratri|onam|pongal|sankranti|ugadi|gudi padwa|holi|eid|christmas|new year|akshaya tritiya|dhanteras|ganesh chaturthi|durga puja";

/** Parse an Indian-format amount ("1.4 lakh", "₹1,40,000", "140k", "Rs 95000") into rupees. */
export function parseBudgetInr(text: string): number | null {
  const t = text.toLowerCase().replace(/,/g, "");
  const lakh = t.match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:lakhs?|lacs?|lac|l)\b/);
  if (lakh) return Math.round(parseFloat(lakh[1]) * 100000);
  const k = t.match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*k\b/);
  if (k) return Math.round(parseFloat(k[1]) * 1000);
  const cur = t.match(/(?:₹|rs\.?|inr)\s*(\d{4,8})(?:\.\d+)?\b/);
  if (cur) return parseInt(cur[1], 10);
  const budgetWord = t.match(/budget\D{0,20}(\d{4,8})\b/);
  if (budgetWord) return parseInt(budgetWord[1], 10);
  return null;
}

const SOURCE_BASE_INTENT: Record<string, number> = {
  test_ride: 0.6, test_ride_form: 0.6, callback: 0.5, ivr: 0.45, whatsapp: 0.4, web_form: 0.35, manual: 0.4, chat: 0.35,
};

export function extractExplicit(inp: ExplicitInput): ExplicitResult {
  const msg = (inp.message ?? "").trim();
  const t = msg.toLowerCase();
  const asks: string[] = [];
  const ev: Evidence[] = [];
  let intent = SOURCE_BASE_INTENT[(inp.source ?? "web_form").toLowerCase()] ?? 0.35;
  let intentWhy = `Submitted an enquiry (${inp.source ?? "web form"})`;
  const bump = (v: number, why: string, ask?: string) => {
    if (ask && !asks.includes(ask)) asks.push(ask);
    if (v > intent) {
      intent = v;
      intentWhy = why;
    }
  };
  if (/\btest[\s-]?(ride|drive)\b|\bdemo ride\b|\btrial ride\b/.test(t)) bump(1, "Asked for a test ride", "test_ride");
  if (/\b(buy|purchase|booking|book it|book one|ready to|finali[sz]e|want to (buy|get|purchase)|place (an )?order|pay (the )?token)\b/.test(t)) bump(0.9, "Talks about buying / booking", "purchase");
  if (/\b(visit|come to) (the |your )?(showroom|dealer|store|outlet)\b/.test(t)) bump(0.85, "Wants to visit a showroom", "visit");
  if (/\bemi\b|\bloan\b|financ|down ?payment|instal+ment|no[-\s]cost/.test(t)) bump(0.7, "Asked about EMI / finance", "emi");
  if (/on[-\s]?road|\bprice\b|\bcost\b|quot(e|ation)|\boffers?\b|discount|best deal/.test(t)) bump(0.6, "Asked for price / offers", "price");
  if (/exchange|trade[-\s]?in|old (scooter|bike|vehicle)/.test(t)) bump(0.6, "Asked about exchange", "exchange");
  if (/call (me|back)|please call|contact me|reach (out|me)|callback|call after|call before/.test(t)) bump(0.55, "Asked for a call back", "callback");
  if (/subsidy|\bfame\b|pm e-?drive|state incentive/.test(t)) bump(0.45, "Asked about subsidy", "subsidy");
  if (/\binterested\b/.test(t)) bump(0.4, "Said they are interested");

  // Urgency / timeline
  let urgency = 0;
  let timeline: string | null = null;
  const urg = (v: number, label: string) => {
    if (v > urgency) {
      urgency = v;
      timeline = label;
    }
  };
  const m1 = t.match(/\b(today|tomorrow|tonight|this weekend|this week|asap|immediately|urgent(ly)?|right away|within (a|one|1) week|within \d{1,2} days|in \d{1,2} days)\b/);
  if (m1) urg(1, m1[0]);
  const m2 = t.match(new RegExp(`\\b(within (a|one|1) month|this month|next week|in (2|two|3|three) weeks|within (15|fifteen) days|before (${FESTIVALS})|by (${FESTIVALS}))\\b`));
  if (m2) urg(0.8, m2[0]);
  const m3 = t.match(/\b(next month|in (2|two|3|three|a couple of|couple of|few) months|within (2|two|3|three) months|this quarter)\b/);
  if (m3) urg(0.5, m3[0]);
  if (inp.preferredDate) {
    const pd = new Date(inp.preferredDate);
    const base = inp.createdAt ?? new Date();
    const days = (pd.getTime() - base.getTime()) / 864e5;
    if (Number.isFinite(days)) {
      const label = `preferred date ${pd.toISOString().slice(0, 10)}`;
      if (days <= 7) urg(1, label);
      else if (days <= 30) urg(0.8, label);
      else urg(0.4, label);
      if (!asks.includes("preferred_date")) asks.push("preferred_date");
      bump(0.75, "Picked a preferred date");
    }
  }

  // Vague / far-off penalty
  let vague = 0;
  let vagueWhy = "";
  const v1 = t.match(/\b(maybe next year|next year|someday|some day|in (the )?future|no hurry|not in a hurry|later this year|after (a )?few months)\b/);
  if (v1) {
    vague = 1;
    vagueWhy = v1[0];
    urgency = Math.min(urgency, 0.2);
  }
  const v2 = t.match(/\b(just (checking|looking|browsing|enquiring)|only (checking|enquiry)|not sure|window shopping|maybe)\b/);
  if (v2) {
    vague = Math.max(vague, 0.6);
    vagueWhy = vagueWhy || v2[0];
  }

  // Budget
  const budgetInr = msg ? parseBudgetInr(msg) : null;
  let budget = 0;
  if (budgetInr) budget = 1;
  else if (asks.includes("emi")) budget = 0.6;
  else if (asks.includes("price") || asks.includes("exchange")) budget = 0.5;
  else if (/\bbudget\b/.test(t)) budget = 0.5;

  // Product clarity
  let product = 0;
  let productWhy = "";
  const catalog = (inp.catalog ?? []).map((c) => c.toLowerCase());
  const pi = (inp.productInterest ?? "").trim();
  if (pi) {
    product = 1;
    productWhy = `Chose ${pi}`;
  } else if (catalog.some((c) => t.includes(c)) || /\b(s1 pro|s1|x3|cargo|model [a-z0-9]+)\b/.test(t)) {
    product = 0.8;
    productWhy = "Named a model in the message";
  } else if (/\b(scooter|bike|ev|electric|vehicle|motorcycle|car)\b/.test(t)) {
    product = 0.5;
    productWhy = "Mentioned the category only";
  }

  const contact = (inp.hasPhone ? 0.5 : 0) + (inp.hasEmail ? 0.25 : 0) + (inp.hasLocation ? 0.25 : 0);

  const features: ExplicitFeatures = {
    intent: clamp01(intent), urgency: clamp01(urgency), budget: clamp01(budget), product: clamp01(product), contact: clamp01(contact), vague: clamp01(vague),
  };
  const w = DEFAULT_WEIGHTS;
  ev.push({ label: intentWhy, points: round1(100 * w.explicit.intent * features.intent), kind: features.intent >= 0.55 ? "plus" : "neutral" });
  if (urgency > 0) ev.push({ label: `Timeline: “${timeline}”`, points: round1(100 * w.explicit.urgency * features.urgency), kind: "plus" });
  else ev.push({ label: "No timeline given", points: 0, kind: "neutral" });
  if (budgetInr) ev.push({ label: `Budget stated: ₹${budgetInr.toLocaleString("en-IN")}`, points: round1(100 * w.explicit.budget), kind: "plus" });
  else if (budget > 0) ev.push({ label: asks.includes("emi") ? "Finance question (budget-aware)" : "Price-aware (asked price/offers)", points: round1(100 * w.explicit.budget * budget), kind: "plus" });
  if (product > 0) ev.push({ label: productWhy, points: round1(100 * w.explicit.product * product), kind: product >= 0.8 ? "plus" : "neutral" });
  else ev.push({ label: "No product chosen", points: 0, kind: "minus" });
  if (vague > 0) ev.push({ label: `Vague / far-off: “${vagueWhy}”`, points: -round1(100 * w.vaguePenalty * vague), kind: "minus" });
  if (!msg) ev.push({ label: "No message typed", points: 0, kind: "neutral" });

  return { features, extracted: { budgetInr, timeline, asks }, evidence: ev };
}

// ───────────────────────── Implicit: behaviour at conversion ─────────────────────────

export type SessionLite = {
  started_at: Date | string;
  duration_s: number;
  page_views: number;
  path: string[];
  products: string[];
  max_scroll: number;
  video_completes: number;
  downloads: number;
  calc_uses: number;
  dealer_locator: number;
  whatsapp: number;
  comparisons: number;
};

export type ImplicitResult = {
  features: ImplicitFeatures;
  raw: {
    sessions: number; pageViews: number; totalTimeS: number; calcUses: number; dealerLocator: number; whatsapp: number;
    comparisons: number; videoCompletes: number; downloads: number; intentPages: number; avgScroll: number;
    recentSessions: number; spanDays: number; products: string[];
  };
  baseline: boolean;
  confidence: number;
  evidence: Evidence[];
};

const INTENT_PAGE = /(emi-calculator|\/compare|\/dealers?|\/price|\/offers|\/learn\/pricing|\/learn\/subsidy|\/finance|\/exchange)/;

export function computeImplicit(sessions: SessionLite[], convertedAt: Date): ImplicitResult {
  const s = sessions.filter((x) => new Date(x.started_at).getTime() <= convertedAt.getTime() + 1000);
  const n = s.length;
  const sum = (f: (x: SessionLite) => number) => s.reduce((a, x) => a + (Number(f(x)) || 0), 0);
  const pv = sum((x) => x.page_views);
  const secs = sum((x) => x.duration_s);
  const calc = sum((x) => x.calc_uses);
  const dealer = sum((x) => x.dealer_locator);
  const wa = sum((x) => x.whatsapp);
  const comp = sum((x) => x.comparisons);
  const vid = sum((x) => x.video_completes);
  const dl = sum((x) => x.downloads);
  const intentPages = s.reduce((a, x) => a + (x.path ?? []).filter((p) => INTENT_PAGE.test(p)).length, 0);
  const avgScroll = n ? sum((x) => x.max_scroll) / n : 0;
  const recent = s.filter((x) => convertedAt.getTime() - new Date(x.started_at).getTime() <= 7 * 864e5).length;
  const first = n ? Math.min(...s.map((x) => new Date(x.started_at).getTime())) : convertedAt.getTime();
  const spanDays = (convertedAt.getTime() - first) / 864e5;
  const products = [...new Set(s.flatMap((x) => x.products ?? []))];

  const features: ImplicitFeatures = {
    depth: clamp01(Math.log(1 + pv) / Math.log(31)),
    time: clamp01(secs / 1800),
    returns: clamp01((n - 1) / 4),
    recent: clamp01((recent - 1) / 2),
    calculator: clamp01(calc / 2),
    dealer_locator: clamp01(dealer / 2),
    whatsapp: clamp01(wa),
    comparisons: clamp01(comp / 3),
    video: clamp01(vid / 2),
    downloads: clamp01(dl / 2),
    intent_pages: clamp01(intentPages / 4),
    scroll: clamp01(avgScroll / 100),
  };

  const ev: Evidence[] = [];
  const pts = (k: ImplicitKey) => round1(100 * DEFAULT_WEIGHTS.implicit[k] * features[k]);
  if (n === 0) {
    ev.push({ label: "First-time converter — no browsing history, neutral baseline (50)", points: 0, kind: "neutral" });
  } else {
    ev.push({ label: n === 1 ? "Enquired on the first visit (no earlier history → floor at neutral 50)" : `${n} sessions over ${Math.max(1, Math.round(spanDays))} day${Math.round(spanDays) === 1 ? "" : "s"} before enquiring`, points: pts("returns"), kind: n >= 3 ? "plus" : "neutral" });
    ev.push({ label: `${pv} page views, ${Math.round(secs / 60)} min researching`, points: round1(pts("depth") + pts("time")), kind: pv >= 8 ? "plus" : "neutral" });
    if (calc) ev.push({ label: `Used the price/EMI calculator ${calc}×`, points: pts("calculator"), kind: "plus" });
    if (dealer) ev.push({ label: `Used the dealer locator ${dealer}×`, points: pts("dealer_locator"), kind: "plus" });
    if (comp) ev.push({ label: `Compared models (${comp} comparison actions)`, points: pts("comparisons"), kind: "plus" });
    if (wa) ev.push({ label: "Clicked WhatsApp to chat", points: pts("whatsapp"), kind: "plus" });
    if (vid) ev.push({ label: `Watched ${vid} video${vid > 1 ? "s" : ""} to the end`, points: pts("video"), kind: "plus" });
    if (dl) ev.push({ label: `Downloaded ${dl} brochure/spec file${dl > 1 ? "s" : ""}`, points: pts("downloads"), kind: "plus" });
    if (intentPages) ev.push({ label: `${intentPages} high-intent page visits (pricing, compare, dealers)`, points: pts("intent_pages"), kind: "plus" });
    if (recent >= 2) ev.push({ label: `${recent} sessions in the 7 days before enquiring`, points: pts("recent"), kind: "plus" });
    if (!calc && !dealer && !comp && !wa && n >= 2) ev.push({ label: "Returned but took no high-intent actions", points: 0, kind: "minus" });
  }
  return {
    features,
    raw: { sessions: n, pageViews: pv, totalTimeS: secs, calcUses: calc, dealerLocator: dealer, whatsapp: wa, comparisons: comp, videoCompletes: vid, downloads: dl, intentPages, avgScroll: round1(avgScroll), recentSessions: recent, spanDays: round1(spanDays), products },
    baseline: n <= 1,
    confidence: n >= 3 ? 1 : n === 2 ? 0.85 : n === 1 ? 0.7 : 0,
    evidence: ev,
  };
}

// ───────────────────────── Scoring ─────────────────────────

export function explicitScore(f: ExplicitFeatures, w: Weights): number {
  const tot = EXPLICIT_KEYS.reduce((a, k) => a + w.explicit[k], 0) || 1;
  const pos = EXPLICIT_KEYS.reduce((a, k) => a + (w.explicit[k] / tot) * (f[k] ?? 0), 0);
  return round1(100 * Math.max(0, Math.min(1, pos - w.vaguePenalty * (f.vague ?? 0))));
}

/** Implicit score: saturating curve over weighted behaviour, shrunk toward 50 when evidence is thin; first-timers never below 50. */
export function implicitScore(f: ImplicitFeatures, sessions: number, w: Weights): number {
  if (sessions <= 0) return 50;
  const tot = IMPLICIT_KEYS.reduce((a, k) => a + w.implicit[k], 0) || 1;
  const s = IMPLICIT_KEYS.reduce((a, k) => a + (w.implicit[k] / tot) * (f[k] ?? 0), 0);
  const k = w.implicitK;
  const raw = (100 * (1 - Math.exp(-k * s))) / (1 - Math.exp(-k));
  const conf = sessions >= 3 ? 1 : sessions === 2 ? 0.85 : 0.7;
  let v = 50 + (raw - 50) * conf;
  if (sessions === 1) v = Math.max(50, v);
  return round1(Math.max(0, Math.min(100, v)));
}

export function combine(explicit: number, implicit: number, w: Weights) {
  const c = round1(w.blend.explicit * explicit + w.blend.implicit * implicit);
  return { combined: c, band: bandOf(c) };
}

export function winProbability(combined: number, w: Weights): number | null {
  if (!w.calib) return null;
  return 1 / (1 + Math.exp(-(w.calib.a + (w.calib.b * combined) / 100)));
}

export function rulesRationale(e: number, i: number, c: number, band: Band, exp: ExplicitResult, imp: ImplicitResult, w: Weights) {
  const eBits = exp.evidence.filter((x) => x.kind === "plus").map((x) => x.label.replace(/^Timeline: /, "timeline ")).slice(0, 3);
  const iBits = imp.evidence.filter((x) => x.kind === "plus").map((x) => x.label).slice(0, 3);
  const vag = exp.evidence.find((x) => x.kind === "minus" && x.points < 0);
  const ePart = `Explicit ${Math.round(e)}: ${eBits.length ? eBits.join("; ") : "little stated intent"}${vag ? `; ${vag.label.toLowerCase()}` : ""}.`;
  const iPart = imp.raw.sessions === 0
    ? `Implicit 50: first-time converter, neutral baseline.`
    : `Implicit ${Math.round(i)}: ${iBits.length ? iBits.join("; ") : `${imp.raw.sessions} session(s), no high-intent actions`}${imp.baseline ? " (first visit — floored at neutral)" : ""}.`;
  return `${ePart} ${iPart} Combined ${Math.round(c)} (${Math.round(w.blend.explicit * 100)}% explicit / ${Math.round(w.blend.implicit * 100)}% implicit) → ${band}.`;
}

// ───────────────────────── Training helpers (logistic regression, AUC) ─────────────────────────

export function sigmoid(z: number) {
  return 1 / (1 + Math.exp(-z));
}

/** L2-regularised logistic regression by full-batch gradient descent. Returns [intercept, ...coefs]. */
export function fitLogistic(X: number[][], y: number[], opts: { lambda?: number; lr?: number; iters?: number } = {}): number[] {
  const lambda = opts.lambda ?? 0.01;
  const lr = opts.lr ?? 0.5;
  const iters = opts.iters ?? 4000;
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const w = new Array(d + 1).fill(0);
  const mean = y.reduce((a, b) => a + b, 0) / Math.max(1, n);
  w[0] = Math.log(Math.max(1e-3, mean) / Math.max(1e-3, 1 - mean));
  for (let it = 0; it < iters; it++) {
    const g = new Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let z = w[0];
      for (let j = 0; j < d; j++) z += w[j + 1] * X[i][j];
      const err = sigmoid(z) - y[i];
      g[0] += err;
      for (let j = 0; j < d; j++) g[j + 1] += err * X[i][j];
    }
    w[0] -= (lr * g[0]) / n;
    for (let j = 0; j < d; j++) w[j + 1] -= lr * (g[j + 1] / n + lambda * w[j + 1]);
  }
  return w;
}

/** Area under the ROC curve (Mann–Whitney, ties count half). */
export function auc(scores: number[], labels: number[]): number | null {
  const pos: number[] = [];
  const neg: number[] = [];
  scores.forEach((s, i) => (labels[i] ? pos : neg).push(s));
  if (!pos.length || !neg.length) return null;
  const all = scores.map((s, i) => ({ s, y: labels[i] })).sort((a, b) => a.s - b.s);
  let rankSumPos = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j < all.length && all[j].s === all[i].s) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (all[k].y) rankSumPos += avgRank;
    i = j;
  }
  return (rankSumPos - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}
