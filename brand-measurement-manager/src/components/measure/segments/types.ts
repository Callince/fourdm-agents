// Shapes of the segments board (client + server safe: types only). Python (bmm.segmodel, bmm.nurture) returns these.
import type { Basis, Delta, Period } from "@/lib/measure";

export type Top = { key: string; label: string; share: number; sessions?: number; index: number | null };
export type Trait = { key: string; label: string; kind: "cont" | "flag"; z: number; value: number; overall: number; display: string; overall_display: string; direction: "higher" | "lower"; text: string };
export type TierKey = "high_intent" | "warming" | "cold" | "at_risk";
export type SegTrend = {
  idx: number; size_before: number; size_now: number; size_change: number | null; share_before: number | null; share_now: number | null; share_change_pts: number | null;
  rate_before: number | null; rate_now: number | null; rate_change: number | null; rate_low: number | null; rate_high: number | null; rate_significant: boolean | null; rate_change_rel: number | null;
  engaged_before: number | null; engaged_now: number | null; rows_before: number;
};
export type Segment = {
  id?: string; idx: number; key: string; draft_name: string; name: string; name_edited?: boolean;
  tier: TierKey; tier_reason: string; size: number; size_unit: "sessions" | "users"; share: number | null; rows: number; sessions: number;
  key_events: number; converting: number; key_event_rate: number | null; key_event_low: number | null; key_event_high: number | null; key_event_index: number | null;
  engaged_rate: number | null; engaged_index: number | null; secs_per_session: number | null; views_per_session: number | null; new_share: number | null; paid_share: number | null;
  traits: Trait[]; landing_pages: Top[]; page_types: Top[]; channels: Top[]; devices: Top[]; cities: Top[]; dayparts: Top[];
  campaigns: { label: string; sessions: number; share: number; key_event_rate: number | null }[];
  stability: number | null; stability_verdict: "stable" | "doubtful" | "unstable" | "unverified";
  dominant: { page_type: string | null; channel: string | null; device: string | null; intent: string };
  xy: { x: number; y: number } | null; trend?: SegTrend | null;
};
export type MethodSide = {
  k: number; silhouette: number | null; stability: number | null; stability_by_segment?: (number | null)[];
  k_scores?: { k: number; silhouette: number | null; min_share: number; valid: boolean }[];
  silhouette_embedding?: number | null; heldout_mse?: number; pca_heldout_mse?: number; epochs?: number; params?: number; holdout_rows?: number; train_rows?: number; architecture?: string;
};
export type Compared = { baseline: MethodSide; autoencoder: MethodSide | null; chosen: "baseline" | "autoencoder"; reason: string; fallback: string | null; rule: string; margins: { stability: number; silhouette: number }; resamples: number };
export type Propensity = {
  shown: boolean; status: "model" | "baseline" | "none"; chosen: string | null; method: string; reason: string; unit?: string;
  auc: Record<string, number | null>; brier: Record<string, number | null>; base_rate?: number | null; holdout_rate?: number | null;
  calibration: { decile: number; predicted: number; observed: number; n: number }[]; drivers: { feature: string; label: string; importance: number }[];
  top_decile?: { rate: number; lift: number | null; display: string } | null; notes?: string[];
  holdout?: { kind: string; holdout_from?: string; holdout_to?: string; train_rows?: number; holdout_rows?: number; train_positives?: number; holdout_positives?: number; holdout_n?: number; note?: string };
  gates?: { auc_min: number; beat_baseline_by: number; min_positives_train: number; min_positives_holdout: number };
};
export type Evidence = { id: string; label: string; display: string; value?: number | null };
export type Learning = { id: string; title: string; body: string; evidence: Evidence[]; confidence: "high" | "medium" | "low"; sample: string; kind: "win" | "risk" | "opportunity" | "learning"; action: string };
export type NurtureCard = {
  idx: number; key: string; name: string; tier: TierKey; stage: string; stage_label: string; next_best_action: string; channel: string; channel_label: string; message_angle: string;
  content: { types: string[]; pages: string[]; text: string }; cadence: string; goal: string; leading_indicator: string; audience_definition: string;
  monthly_volume: { value: number | null; basis: Basis; unit: string; note: string } | null;
};
export type Nurture = {
  cards: NurtureCard[]; stages: { stage: string; label: string; segments: string[]; focus: string }[];
  calendar: { day: string; activity: string; segments: string[] }[]; triggers: { when: string; then: string }[]; method: string; assumed: string[];
};
export type Overall = {
  level: "cell" | "user"; rows: number; size: number; size_unit: "sessions" | "users"; sessions: number; key_events: number; converting: number;
  key_event_rate: number | null; key_event_low: number | null; key_event_high: number | null; engaged_rate: number | null; secs_per_session: number | null; views_per_session: number | null;
};
export type Cut = { key: string; label: string; size: number; n: number; k: number; rate: number | null; low: number | null; high: number | null; engaged_rate: number | null };
export type FitResult = {
  level: "cell" | "user"; fitted: boolean; method: string; compared: Compared | null; segments: Segment[]; overall: Overall | null;
  assignments?: { rows: number; total: number; by_segment: { idx: number; rows: number; size: number }[]; hash: string };
  map?: { points: { x: number; y: number; seg: number; w: number; label: string }[]; centroids: { seg: number; x: number; y: number; w: number }[]; explained: number[] | null; space: string; method: string };
  cuts?: Record<string, Cut[]>; trend?: { segments: SegTrend[]; total_before: number; total_now: number; method: string } | null;
  propensity?: Propensity | null; model?: { path: string; encoder_path: string | null } | null;
  tier_rules?: string; minimums?: Record<string, number | null>; gaps: string[]; seed?: number; k_range?: number[]; ms: number;
  learnings?: { learnings: Learning[]; gates: { rule: string }; skipped: string[] }; nurture?: Nurture;
};
export type Depth = { level: "cell" | "user"; users: number; sessions: number; cells: number; days_with_data: number; first: string | null; last: string | null; note: string };
export type JobLite = { id: string; status: "running" | "done" | "failed"; log: string[]; error: string | null; started_at: string; finished_at: string | null } | null;
export type Board = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean }; period: Period; compare: Period | null;
  fitted: boolean; depth: Depth; fit: { id: string; created_at: string; ms: number | null; level: string; method: string; chosen: string; compare_mode: string } | null;
  result: FitResult | null; gaps: string[]; job: JobLite; can_edit: boolean;
};
export type SummaryItem = { key: string; label: string; unit: "count" | "pct" | "score" | "num"; delta: Delta; good: "up" | "down" | "none"; note?: string };
export type Summary = { items: SummaryItem[]; note: string; band?: { label: string; tone: string; read: string } | null };
