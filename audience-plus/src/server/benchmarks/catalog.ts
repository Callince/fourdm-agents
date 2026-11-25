/**
 * Benchmarks catalog: the controlled category taxonomy and the metric definitions.
 * No server-only import — the page imports the types. Rules (minN / roundTo) must match the
 * bench_metrics rows in src/server/schema/benchmarks.sql (scripts/bench-test.mts asserts it).
 */

/** Controlled taxonomy. Free text is not allowed: every spelling variant would split a pool below k. */
export const CATEGORIES = [
  { key: "auto_2w_ev", label: "Automotive — 2W EV", hint: "Electric scooters and motorcycles" },
  { key: "auto_2w_ice", label: "Automotive — 2W ICE", hint: "Petrol scooters and motorcycles" },
  { key: "auto_4w", label: "Automotive — 4W", hint: "Cars and SUVs, any powertrain" },
  { key: "consumer_durables", label: "Consumer durables", hint: "Appliances, electronics, furniture sold through dealers" },
  { key: "real_estate", label: "Real estate", hint: "Residential and commercial projects" },
  { key: "bfsi_lending", label: "BFSI — lending", hint: "Loans, cards and credit products" },
  { key: "education", label: "Education", hint: "Schools, colleges, coaching, ed-tech" },
  { key: "other", label: "Other", hint: "Anything else — pools unrelated businesses, so comparisons are rough" },
] as const;

export type CategoryKey = (typeof CATEGORIES)[number]["key"];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key) as [CategoryKey, ...CategoryKey[]];
export const categoryLabel = (k: string | null | undefined) => CATEGORIES.find((c) => c.key === k)?.label ?? null;

export type Direction = "higher" | "lower" | "neutral";
export type Unit = "ratio" | "days" | "mins" | "multiple" | "inr";
export type MetricGroup = "conversion" | "speed" | "scoring" | "website" | "cost" | "lost";

export type MetricDef = {
  key: string;
  label: string;
  group: MetricGroup;
  unit: Unit;
  direction: Direction;
  /** Minimum observations behind one brand's value before it may enter a pool. */
  minN: number;
  /** Published percentiles (and the own value shown next to them) are rounded to this step. */
  roundTo: number;
  /** What n counts, in plain words. */
  nLabel: string;
  description: string;
};

export const METRICS: MetricDef[] = [
  { key: "lead_to_sale_rate", label: "Dealer lead → sale rate", group: "conversion", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "outcomes", description: "Share of leads with a recorded outcome that became a sale." },
  { key: "time_to_close_days", label: "Median time to close", group: "conversion", unit: "days", direction: "lower", minN: 30, roundTo: 0.5, nLabel: "sales", description: "Days from enquiry to sale, median across won leads." },
  { key: "first_response_mins", label: "Median first response", group: "speed", unit: "mins", direction: "lower", minN: 30, roundTo: 1, nLabel: "leads with an observed first contact", description: "Minutes from enquiry to the dealer's first contact, over leads where that contact was actually recorded. Leads with no recorded contact, and gaps of more than 7 days (clock artefacts, not responses), are left out." },
  { key: "sla_compliance", label: "SLA compliance", group: "speed", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "assigned leads", description: "Share of assigned leads contacted inside the dealer's SLA." },
  { key: "outcome_coverage", label: "Outcome coverage", group: "scoring", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "dealer-shared leads older than 21 days", description: "Share of leads shared with a dealer more than 21 days ago that have a recorded won/lost outcome — the same definition as the coverage card. Leads that never reached a dealer are excluded from both sides." },
  { key: "hot_close_rate", label: "Hot-band close rate", group: "scoring", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "hot-band outcomes", description: "Sale rate of leads the model scored hot." },
  { key: "hot_cold_lift", label: "Scoring lift (hot vs cool/cold)", group: "scoring", unit: "multiple", direction: "higher", minN: 30, roundTo: 0.1, nLabel: "outcomes in the smaller band", description: "How many times more often hot leads close than cool/cold ones — does scoring work?" },
  { key: "engaged_session_rate", label: "Engaged-session rate", group: "website", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "sessions", description: "Sessions with 2+ pages or a minute or more on site." },
  { key: "form_completion_rate", label: "Form completion rate", group: "website", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "sessions that opened a form", description: "Sessions that opened an enquiry form and submitted it." },
  { key: "marketing_consent_rate", label: "Marketing-consent rate", group: "website", unit: "ratio", direction: "higher", minN: 30, roundTo: 0.01, nLabel: "visitors", description: "Visitors whose latest consent covers marketing." },
  { key: "cost_per_sale", label: "Cost per sale", group: "cost", unit: "inr", direction: "lower", minN: 30, roundTo: 500, nLabel: "attributed sales", description: "Paid media spend ÷ sales from leads whose campaign matches a paid campaign (INR brands only)." },
  { key: "lost_share_price", label: "Lost: price", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals lost on price." },
  { key: "lost_share_competitor", label: "Lost: competitor", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals that went to a competitor." },
  { key: "lost_share_no_response", label: "Lost: no response", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals where the buyer stopped responding." },
  { key: "lost_share_financing", label: "Lost: financing", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals lost on financing or loan rejection." },
  { key: "lost_share_timing", label: "Lost: timing", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals delayed or postponed." },
  { key: "lost_share_product", label: "Lost: product fit", group: "lost", unit: "ratio", direction: "neutral", minN: 30, roundTo: 0.01, nLabel: "lost deals with a reason", description: "Share of lost deals lost on range, features or availability." },
];

export const METRIC_BY_KEY = new Map(METRICS.map((m) => [m.key, m]));

export const GROUP_LABELS: Record<MetricGroup, string> = {
  conversion: "Dealer conversion",
  speed: "Dealer speed",
  scoring: "Outcome data & scoring",
  website: "Website & consent",
  cost: "Paid media",
  lost: "Why deals are lost",
};

/** Round to a metric's published precision (numeric-safe for display). */
export function roundTo(v: number, step: number) {
  const r = Math.round(v / step) * step;
  return Number(r.toFixed(Math.max(0, -Math.floor(Math.log10(step)) + 1)));
}

/** Display format shared by the API comparisons and the page. */
export function formatValue(v: number | null, unit: Unit) {
  if (v == null) return "—";
  if (unit === "ratio") return `${Math.round(v * 100)}%`;
  if (unit === "days") return `${v} ${v === 1 ? "day" : "days"}`;
  if (unit === "mins") return `${Math.round(v)} min`;
  if (unit === "multiple") return `${v.toFixed(1)}×`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

export type Band = "top_quartile" | "above_median" | "at_median" | "below_median" | "bottom_quartile";

/**
 * Where a value sits against the pool, direction-aware: for "lower is better" metrics a value
 * under p25 is the top quartile. Neutral metrics (lost-reason mix) only say above/below median.
 */
export function bandOf(v: number, p25: number, p50: number, p75: number, dir: Direction): Band {
  if (dir === "neutral") return v > p50 ? "above_median" : v < p50 ? "below_median" : "at_median";
  const top = dir === "higher" ? v >= p75 && v > p50 : v <= p25 && v < p50;
  const bottom = dir === "higher" ? v <= p25 && v < p50 : v >= p75 && v > p50;
  if (top) return "top_quartile";
  if (bottom) return "bottom_quartile";
  if (v === p50) return "at_median";
  return (dir === "higher" ? v > p50 : v < p50) ? "above_median" : "below_median";
}
