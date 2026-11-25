/** Shape of `funnel_analyze` (python/pcm/funnel/analyze.py). Types only — safe to `import type` from client code. */
export type Basis = "observed" | "estimated" | "assumed";

export type Stage = {
  key: string; stage: string; value: number; source: "gsc" | "ga4"; from: string | null; rate: number | null; rate_label: string | null;
  rate_low: number | null; rate_high: number | null; drop: number | null; drop_rate: number | null; comparable: boolean; note: string | null; basis: Basis;
};
export type SegRow = {
  label: string; sessions: number; engaged_sessions: number; key_events: number; leads: number; purchases: number; revenue: number; share: number | null;
  engagement_rate: number | null; lead_rate: number | null; lead_rate_low: number | null; lead_rate_high: number | null; lead_per_engaged: number | null;
  vs_overall: number | null; significant: boolean; small_sample: boolean; other: boolean;
};
export type PlatformDetail = { platform: string; family: string; method: string; requires: string; ready: boolean | null; ready_note: string };
export type Bucket = {
  key: string; name: string; size: number; unit: string; basis: Basis; stage: string; window_days: number; days_covered: number | null; definition: string;
  platforms: string[]; platform_details: PlatformDetail[]; users_upper: number | null; caveat: string | null; expected: string;
  expected_detail: { activation_id: string; expected: Expected | null; arithmetic: string | null; basis: Basis } | null;
};
export type Expected = { metric: string; low: number; mid: number; high: number };
export type Activation = {
  id: string; priority: number; bucket_key: string; bucket: string; bucket_size: number; bucket_unit: string; stage: string; platform: string; platform_family: string;
  method: string; tactic: string; how: string; requires: string; ready: boolean | null; ready_note: string; basis: Basis; period_days: number;
  in_brief_mediums: boolean | null; expected: Expected | null; expected_text: string; arithmetic: string | null;
  assumptions: { name: string; low?: number; high?: number; value?: number; basis: Basis; what: string }[];
  cost_ref: { platform: string; cpl: number | null; cpc: number | null; currency: string; basis: Basis; note: string } | null; plan_fit: string[]; plan_note: string | null;
};
export type Insight = { key: string; severity: "good" | "warn" | "bad" | "info"; title: string; detail: string; basis: Basis };
export type Kpi = { key: string; label: string; value: number | null; unit: "count" | "rate"; spark: (number | null)[]; change: number | null; significant: boolean | null; small_sample: boolean | null; basis: Basis };
export type TrendRow = { key: string; label: string; current: number | null; previous: number | null; change: number | null; diff_pp?: number | null; z: number | null; significant: boolean; small_sample: boolean };
export type SearchSide = { impressions: number; clicks: number; ctr: number | null; position: number | null };
export type SearchSplit = { brand: SearchSide; non_brand: SearchSide; total: SearchSide; brand_click_share: number | null; brand_impression_share: number | null };
export type QueryRow = { query: string; type: string; intent: string; clicks: number; impressions: number; ctr: number | null; position: number | null };
export type Drop = { key: string; label: string; segment_dim: string | null; segment: string | null; recent_rate: number; baseline_rate: number; change: number; z: number; text: string };
export type LandingRow = { page: string; sessions: number; leads: number; share: number | null; engagement_rate: number | null; lead_rate: number | null; weighted_lead_rate: number | null; small_sample: boolean; leads_gap_vs_average: number | null; arithmetic: string | null };
export type Narrative = { mode: "llm" | "rules"; headline: string; paragraphs: string[]; actions: string[]; model?: string | null; dropped?: number; at?: string };

export type Analysis = {
  has_data: boolean; as_of: string; reason?: string; data_to?: string; data_from?: string; brand?: string; lite?: boolean;
  sources?: { ga4: boolean; gsc: boolean; ga4_rows?: number; gsc_rows?: number; hourly?: boolean; ga4_latest?: string | null; gsc_latest?: string | null; latest_hour?: number | null };
  window?: { from: string; to: string; days: number; basis: string; label: string; includes_partial_day: boolean };
  funnel: Stage[];
  rates?: Record<string, number | null | (number | null)[]>;
  leak?: { from: string; to: string; to_label: string; rate: number; lost: number; lost_share: number; text: string; worst_segments?: { dim: string; segment: string; rate: number; overall: number; lost: number; arithmetic: string }[] } | null;
  baseline?: { window: { from: string; to: string; days: number }; funnel: Stage[]; rates: Record<string, unknown> };
  kpis?: Kpi[];
  breakdowns?: { window: { from: string; to: string; days: number }; channel: SegRow[]; device: SegRow[]; city: SegRow[]; landing_page: SegRow[] };
  landing_pages?: { leaders: LandingRow[]; laggards: LandingRow[]; method: string | null; site_lead_rate?: number | null; pages?: number };
  heatmap?: {
    available: boolean; reason?: string; from?: string; to?: string; days?: number;
    cells: { dow: string; hour: number; sessions: number; leads: number; avg_sessions: number; avg_leads: number; lead_rate: number | null; small_sample: boolean }[];
    dayparts?: { daypart: string; sessions: number; leads: number; share: number | null; lead_rate: number | null; lead_rate_low: number | null; lead_rate_high: number | null; significant: boolean; small_sample: boolean }[];
    peak?: { dow: string; hour: number; avg_sessions: number }[]; note?: string;
  };
  search?: {
    available: boolean; reason?: string; latest_date?: string; lag_days?: number; window?: { from: string; to: string; days: number }; brand_terms?: string[]; brand_terms_note?: string;
    current?: SearchSplit; previous?: SearchSplit | null; funnel_window?: SearchSplit; change?: Record<string, number | null> | null;
    series?: { date: string; brand_clicks: number; non_brand_clicks: number; brand_impressions: number; non_brand_impressions: number }[];
    top_queries?: QueryRow[]; striking_distance?: QueryRow[];
    intents?: { intent: string; clicks: number; impressions: number; ctr: number | null; position: number | null; impression_share: number | null; top_queries: string[]; basis: Basis }[];
    intent_note?: string; queries?: number;
  };
  trend?: { days: number; method: string; metrics: TrendRow[]; rates: TrendRow[]; window?: { current: { from: string; to: string }; previous: { from: string; to: string } }; previous_available?: boolean; note?: string };
  series?: Record<string, number | string | boolean | null>[];
  fill?: {
    cumulative: { date: string; sessions: number; engaged_sessions: number; key_events: number; leads: number }[];
    today: { hour: number; sessions: number; leads: number; cum_sessions: number; cum_engaged: number; cum_leads: number }[]; today_date?: string;
    bucket_trend: { date: string; visitors_30d: number; engaged_30d: number; leads_30d: number; full_window: boolean }[];
  };
  buckets: Bucket[]; bucket_note?: string;
  activation: Activation[];
  assumptions?: Record<string, { low: number; high: number; basis: Basis }>;
  rate_drops?: { basis: string | null; checks: number; drops: Drop[]; as_of_hour?: string };
  insights: Insight[];
  notes?: string[];
  narrative?: Narrative;
  currency?: string;
};

export type FunnelPayload = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean; running: boolean; start_date: string | null; end_date: string | null; currency: string };
  rows: { ga4: number; gsc: number };
  snapshot: Analysis | null;
  report_at: string | null;
  analysed_at: string | null;
  next_report_at: string | null;
  next_hourly_at: string | null;
  refreshing: boolean;
};
export type HistoryPoint = { id: number; at: string; kind: "hourly" | "report"; values: Record<string, number>; rates: Record<string, number | null>; buckets: Record<string, number> };
