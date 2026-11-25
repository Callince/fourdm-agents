import type { Q } from "@/server/db";
import type { TaskKey } from "@/server/llm";
import type { ChartSpec } from "@/components/ui/charts";

/**
 * Shared types for the first-party assessment catalog (§5).
 * Every number an assessment reports is computed here in SQL/TS from the rollup tables and
 * registered as a Fact with a stable id (F1…Fn). The LLM only ever sees the facts table.
 */

export type FactSource =
  | `event_rollup:${string}`
  | "session_rollup"
  | "visitor_features"
  | "deal_outcomes"
  | "leads"
  | `dataforseo:${string}`
  | `ahrefs:${string}`
  | "ad_performance"
  | "search_visibility"
  | "calendar"
  | `brand_mentions:${string}`;

export type Fact = { id: string; label: string; value: number | string; unit?: string; source: FactSource };
export type Kpi = { label: string; value: number | string; unit?: string; delta?: number | null; deltaUnit?: "%" | "pts"; factId?: string };
export type Confidence = "low" | "medium" | "high";

export type Cohort = { rules?: unknown; segmentId?: string; label?: string };
export type UpliftDesign = {
  campaign?: string;
  exposed?: string[];
  holdout?: string[];
  testFrom?: string;
  testTo?: string;
  preFrom?: string;
  preTo?: string;
};

export type AssessmentParams = {
  from: string;
  to: string;
  compareFrom?: string;
  compareTo?: string;
  cohort?: Cohort;
  /** Optional geographic focus extracted from a free-text question ("Chennai", "Tamil Nadu"). */
  focus?: { city?: string; region?: string };
  design?: UpliftDesign;
};

export type AssessmentResult = {
  facts: Fact[];
  charts: ChartSpec[];
  kpis: Kpi[];
  caveats: string[];
  confidence: Confidence;
  /** Code-written sentences with [F#] citations — the rule-based narrative is built from these. */
  highlights: string[];
  /** What would strengthen the read (more data, a proper test, a connector). */
  next: string[];
  /** Carried from compute() to enrich() (outside the tx) — never shown or sent to the LLM. */
  state?: Record<string, unknown>;
};

export type Category = "Flagship" | "Engagement" | "Journeys" | "Content & search" | "Geography & time" | "Audience" | "Leads & outcomes" | "Acquisition" | "Causal" | "Seasonality" | "Brand & reputation";

export type Assessment = {
  key: string;
  name: string;
  question: string;
  category: Category;
  method: string;
  needsMarket?: boolean;
  task: TaskKey;
  keywords: string[];
  compute: (q: Q, tenantId: string, params: AssessmentParams) => Promise<AssessmentResult>;
  /** Optional market-data step. Runs OUTSIDE any transaction; must never throw for missing creds. */
  enrich?: (tenantId: string, params: AssessmentParams, base: AssessmentResult) => Promise<AssessmentResult>;
};

export type AssessmentMeta = Omit<Assessment, "compute" | "enrich" | "keywords">;
