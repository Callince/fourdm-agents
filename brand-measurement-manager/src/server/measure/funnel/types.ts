// Shapes of the funnel-fill module (client + server safe: types only).
import type { Basis, Delta, FunnelFill, Measured, Period, SegmentFill, StageFill } from "@/lib/measure";

/** Which delivery belongs to a planned segment. Every non-empty rule must match; patterns are case-insensitive substrings. */
export type MatchRules = {
  platforms?: string[]; funnel_stages?: string[]; audience_types?: string[];
  campaign_like?: string[]; adset_like?: string[]; audience_like?: string[];
  /** Declared by the planner: this segment shares no people with the other segments of its platform and stage. */
  non_overlapping?: boolean;
};
export type PlanSegment = {
  id: string; name: string; funnel_stage: string; platform: string;
  available_size: number | null; size_basis: Basis; size_source: string;
  planned_reach: number | null; planned_budget: number | null;
  match: MatchRules; notes: string; sort: number; origin: string; updated_at?: string;
};
export type SegmentInput = Partial<Omit<PlanSegment, "id" | "updated_at">> & { name: string };

export type PaceTarget = { share: number; status: "reached" | "on_pace" | "will_not"; date: string | null; weeks: number | null };
export type Pace = { kind: "saturation" | "linear"; method: string; weekly_new: number; asymptote: number | null; r2: number | null; points: number; basis: Basis; delivering?: boolean; targets: PaceTarget[] };
export type CurvePoint = { date: string; value: number; low: number | null; high: number | null; fill?: number | null };
export type Curve = { basis: Basis; method: string; points: CurvePoint[] };
export type MatchedCampaign = { platform: string; campaign: string; level: "campaign" | "adset"; ad_sets: number; spend: number; impressions: number; reached: Measured };

export type SegmentDetail = SegmentFill & {
  fill_low: number | null; fill_high: number | null; link_clicks: number;
  planned_budget: number | null; notes: string; sort: number; origin: string; match: MatchRules;
  matched: MatchedCampaign[];
  /** The flight so far: brief start → the end of the chosen period. */
  to_date: { reached: Measured; fill: number | null; spend: number } | null;
  before: { reached: Measured; fill: number | null; spend: number } | null;
  curve: Curve | null; pace: Pace | null;
};
export type StageDetail = StageFill & {
  short: string; color: string;
  available_overlap: boolean; available_note: string; fill_low: number | null; fill_high: number | null;
  impressions: number; clicks: number; link_clicks: number; conversions: number; leads: number; video_views: number; engagements: number;
  sessions: number | null; engaged_sessions: number | null; key_events: number | null; ga4_coverage: number | null; ga4_basis: Basis;
  frequency: number | null; curve: Curve | null;
  to_date: { reached: Measured; fill: number | null } | null;
};
export type UnplannedRow = { platform: string; campaign: string; funnel_stage: string; audience_type: string; spend: number; impressions: number; clicks: number; conversions: number; reached: Measured };

export type FunnelDetail = Omit<FunnelFill, "segments" | "stages" | "unplanned"> & {
  segments: SegmentDetail[]; stages: StageDetail[];
  unplanned: FunnelFill["unplanned"] & { clicks: number; conversions: number; rows: UnplannedRow[]; share: number | null };
  currency: string; compare: Period | null; to_date_period: Period | null; curve_period: Period | null;
  has_plan: boolean;
  /** The headline tiles: the top of the funnel when the plan has an awareness segment, otherwise the whole plan. */
  headline: {
    scope: "top_of_funnel" | "plan"; label: string;
    reach: Measured; reach_delta: Delta; available: number | null; fill: Delta; frequency: Delta; cost_per_1000_reached: Delta; spend: Delta; impressions: Delta;
    to_date: { reach: Measured; fill: number | null } | null;
  };
  all_delivery: { spend: number; impressions: number; clicks: number; conversions: number };
  data: { from: string | null; to: string | null; reach_rows: number };
  /** True when some reach is an estimate: the page offers "Get exact reach for these dates". */
  exact_reach_would_help: boolean;
  method: string[];
};

export type Suggestion = SegmentInput & { spend: number; impressions: number; reached: Measured; campaigns: string[]; audiences: string[] };
