// Shapes of the narratives module (client + server safe: types only).
import type { Delta, Period, VerdictKey } from "@/lib/measure";

export type Sums = { spend: number; impressions: number; clicks: number; link_clicks: number; conversions: number; video_views: number; engagements: number; sessions: number; engaged_sessions: number };
/** One narrative against the rest of its platform and funnel stage, on one metric. delta is relative (+0.12 = 12% above the rest). */
export type MetricRead = {
  metric: string; label: string; kind: "rate" | "cost"; higher_is_better: boolean;
  value: number | null; baseline: number | null; delta: number | null; low: number | null; high: number | null;
  outcome: "better" | "worse" | "similar" | "thin"; sample: string; method: string; reason?: string;
};
export type Cell = {
  key: string; platform: string; stage: string; verdict: VerdictKey; reason: string; totals: Sums;
  ctr: number | null; cvr: number | null; cpa: number | null; primary: string[]; lead: MetricRead | null; metrics: Record<string, MetricRead>;
  stages: { stage: string; verdict: VerdictKey; spend: number; impressions: number; lead: MetricRead | null; others: number }[];
};
export type Fatigue = {
  status: "fatiguing" | "steady" | "improving" | "thin"; slope: number | null; low: number | null; high: number | null; change: number | null; n: number;
  weeks: { week: string; ctr: number | null; impressions: number }[]; platforms: Record<string, { status: string; change: number | null; n: number }>;
};
export type Creative = {
  entity_key: string; platform: string; campaign: string; ad: string; text: string; creative_url: string; format: string; stage: string;
  theme: string; sub_theme: string; hook: string; offer: string; tone: string; cta: string; method: string; confidence: number | null;
  spend: number; impressions: number; clicks: number; conversions: number; ctr: number | null; cvr: number | null; cpa: number | null;
};
export type ThemeRow = {
  key: string; label: string; color: string; spend: number; spend_share: number | null; impressions: number; clicks: number; conversions: number;
  ctr: number | null; cvr: number | null; cpa: number | null; ads: number; messages: number;
  verdict: VerdictKey; platforms: Cell[]; works_on: string[]; not_on: string[]; best_platform: string | null;
  sub_themes: { label: string; ads: number; spend: number; ctr: number | null; cvr: number | null }[];
  top_creatives: Creative[]; fatigue: Fatigue | null;
};
export type AttrRow = { key: string; label: string; spend: number; spend_share: number | null; impressions: number; ctr: number | null; cvr: number | null; cpa: number | null; ads: number; platforms: Cell[] };
export type NarrativeBoard = {
  period: Period; compare: Period | null; currency: string;
  themes: ThemeRow[];
  matrix: { platforms: string[]; rows: { theme: string; label: string; color: string; cells: Record<string, Cell | null> }[] };
  hooks: AttrRow[]; offers: AttrRow[]; tones: AttrRow[];
  classified: { total: number; distinct: number; by_method: Record<string, number>; low_confidence: number };
  tiles: {
    in_play: Delta; working_spend_share: Delta; judged_spend_share: number | null;
    best: { theme: string; label: string; platform: string; lead: MetricRead | null } | null;
    most_fatigued: { theme: string; label: string; change: number | null } | null;
  };
  items: Creative[];
  total_spend: number;
  minimums: Record<string, number>; metrics: Record<string, { label: string; higher_is_better: boolean; kind: string }>;
  method: string[]; gaps: string[];
};
export type ClassifyResult = { total: number; distinct: number; by_method: Record<string, number>; low_confidence: number; model: "used" | "unavailable" | "not_needed" | "skipped"; model_note: string };
