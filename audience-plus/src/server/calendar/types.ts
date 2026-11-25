/**
 * Festival / wedding-season calendar — shared types and constants.
 * Client-safe (no server imports): the Festivals screen and the Settings panel import types from here.
 */

export const CAL_KINDS = ["festival", "wedding_season", "sale", "custom", "launch", "subsidy"] as const;
export type CalKind = (typeof CAL_KINDS)[number];
export const CAL_SOURCES = ["reference", "custom", "calendarific", "csv"] as const;
export type CalSource = (typeof CAL_SOURCES)[number];

export const KIND_LABEL: Record<CalKind, string> = {
  festival: "Festival",
  wedding_season: "Wedding season",
  sale: "Sale",
  custom: "Custom",
  launch: "Launch",
  subsidy: "Subsidy change",
};

export type CalendarEvent = {
  id: string;
  key: string;
  name: string;
  start: string; // YYYY-MM-DD inclusive
  end: string; // YYYY-MM-DD inclusive
  regions: string[];
  kind: CalKind;
  purchase: boolean;
  source: CalSource;
  verified: boolean;
  enabled: boolean;
  note: string | null;
  updatedAt: string;
};

/** Indian states and UTs, spelled as leads.region / session_rollup.geo_region use them. */
export const INDIAN_REGIONS = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh",
  "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha",
  "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
  "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir",
  "Ladakh", "Lakshadweep", "Puducherry",
] as const;

// ── Analysis ───────────────────────────────────────────────────────────
export const METRICS = ["sessions", "engaged", "research", "intent", "leads", "deals"] as const;
export type Metric = (typeof METRICS)[number];

/** Fact sources match src/server/assessments/types.ts FactSource. */
export const METRIC_META: Record<Metric, { label: string; short: string; source: "event_rollup:sessions" | "event_rollup:engaged_sessions" | "session_rollup" | "event_rollup:geo_action" | "leads" | "deal_outcomes" }> = {
  sessions: { label: "Sessions", short: "Sessions", source: "event_rollup:sessions" },
  engaged: { label: "Engaged sessions", short: "Engaged", source: "event_rollup:engaged_sessions" },
  research: { label: "Product-research sessions (product/spec views, comparisons, downloads, calculator)", short: "Research", source: "session_rollup" },
  intent: { label: "High-intent actions (dealer locator, calculator, WhatsApp, forms, calls)", short: "Intent actions", source: "event_rollup:geo_action" },
  leads: { label: "Leads", short: "Leads", source: "leads" },
  deals: { label: "Closed deals (won outcomes)", short: "Deals", source: "deal_outcomes" },
};

export const PHASES = ["early", "ramp", "event", "after", "overall"] as const;
export type Phase = (typeof PHASES)[number];
export const PHASE_LABEL: Record<Phase, string> = {
  early: "42–22 days before",
  ramp: "21–1 days before",
  event: "During the event",
  after: "After, to day +14",
  overall: "Whole window (−42…+14)",
};

export type Lift = {
  /** % change vs the weekday-adjusted baseline (DiD: relative to the control regions' change). */
  lift: number;
  lo: number;
  hi: number;
  significant: boolean;
  observed: number;
  expected: number;
};

export type CurvePoint = { k: number; lift: number | null; lo: number | null; hi: number | null; observed: number; expected: number };

export type MetricStudy = {
  metric: Metric;
  status: "ok" | "insufficient";
  reason?: string;
  /** "did" = vs natural-control regions; "baseline" = vs the region's own weekday-adjusted baseline. */
  method: "did" | "baseline";
  phases: Partial<Record<Phase, Lift>>;
  curve: CurvePoint[];
  /** Day (relative to event start) with the highest smoothed lift. Negative = before the event. */
  peakK: number | null;
  peakLift: number | null;
  /** Days before the event start when the lift first rises and stays above threshold up to the peak. */
  onsetDays: number | null;
  windowCount: number;
  baselineCount: number;
};

export type Maturity = "insufficient" | "thin" | "usable" | "solid";

export type EventStudy = {
  family: string;
  name: string;
  kind: CalKind;
  purchase: boolean;
  region: string;
  instances: { key: string; start: string; end: string; coverage: number; baselineDays: number; verified: boolean; source: CalSource }[];
  method: "did" | "baseline";
  controls: string[];
  maturity: Maturity;
  maturityWhy: string;
  /** False when there is no control region and the baseline sits on one side of the window only — a trend can't be told apart from the event. */
  trendSafe: boolean;
  /** Other enabled events for this region that start inside this event's −42…+14 window (their lift is mixed in). */
  overlaps: string[];
  metrics: Record<Metric, MetricStudy>;
  /** The metric used for the research lead time: product research, or sessions when research is too thin. */
  researchMetric: Metric;
  researchLeadDays: number | null;
  /** Lead time measured where a trend can't be ruled out (national event, one-sided baseline) — shown as provisional. */
  provisionalLeadDays: number | null;
  researchPeakDaysBefore: number | null;
  leadPeakK: number | null;
  dealPeakK: number | null;
  summary: string | null;
};

export type StudySummary = Omit<EventStudy, "metrics"> & {
  metrics: Record<Metric, Omit<MetricStudy, "curve">>;
};

export type WeddingMetric = {
  status: "ok" | "insufficient";
  reason?: string;
  /** Season vs off-season rate ratio (weekday-adjusted, festival windows removed). 1.2 = +20%. */
  ratio: number | null;
  lo: number | null;
  hi: number | null;
  /** Same ratio relative to regions with no wedding season on those dates. */
  didRatio: number | null;
  didLo: number | null;
  didHi: number | null;
  significant: boolean;
};

export type WeddingResult = {
  region: string;
  seasons: { key: string; name: string; start: string; end: string }[];
  seasonDays: number;
  offDays: number;
  controls: string[];
  metrics: Partial<Record<Metric, WeddingMetric>>;
};

export type Analysis = {
  asOf: string;
  dataFrom: string | null;
  dataTo: string | null;
  days: number;
  regions: { region: string; sessions: number }[];
  studies: EventStudy[];
  wedding: WeddingResult[];
  counts: { studies: number; measured: number; withheld: number; unverifiedInWindow: number };
};

export type PlaybookRow = {
  eventKey: string;
  family: string;
  name: string;
  kind: CalKind;
  purchase: boolean;
  region: string;
  eventStart: string;
  eventEnd: string;
  daysUntil: number;
  recommendedStart: string;
  leadDays: number;
  basis: "measured" | "measured_other_regions" | "provisional" | "default";
  basisNote: string;
  expectedLift: { metric: Metric; point: number; lo: number; hi: number } | null;
  peaks: { researchDaysBefore: number | null; leadK: number | null; dealK: number | null };
  maturity: Maturity | "none";
  status: "planned" | "start_now" | "in_progress";
  verified: boolean;
  source: CalSource;
  hasData: boolean;
};

export type Playbook = {
  asOf: string;
  days: number;
  rows: PlaybookRow[];
  unverified: number;
  defaults: Record<string, number>;
};

/** Default campaign lead times (days before event start) used when a brand's own data is too thin. */
export const DEFAULT_LEAD_DAYS = {
  festival: 21,
  sale: 10,
  wedding_season: 30,
  launch: 14,
  subsidy: 14,
  custom: 14,
  non_purchase: 7,
} as const;

export function defaultLeadDays(kind: CalKind, purchase: boolean) {
  if (!purchase && kind !== "wedding_season") return DEFAULT_LEAD_DAYS.non_purchase;
  return DEFAULT_LEAD_DAYS[kind];
}

/** Stable family key: the event key without its trailing year (diwali-2026 → diwali, wedding-north-2026a → wedding-north). */
export function familyOf(key: string) {
  return key.replace(/-(?:19|20)\d{2}(?:-\d{2}-\d{2})?[a-z]?$/, "") || key;
}
