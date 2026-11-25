import type { ChartSpec } from "@/components/ui/charts";

export type Confidence = "low" | "medium" | "high";
export type Fact = { id: string; label: string; value: number | string; unit?: string; source: string };
export type Kpi = { label: string; value: number | string; unit?: string; delta?: number | null; deltaUnit?: "%" | "pts"; factId?: string };
export type Step = { key: string; label: string; status: "pending" | "running" | "done" | "skipped" | "failed"; detail?: string; ms?: number };
export type Citation =
  | { type: "fact"; id: string; label: string; value: number | string; unit?: string; source: string; count: number }
  | { type: "unverified"; text: string; snippet: string }
  | { type: "unknown_ref"; id: string };

export type JobSummary = {
  id: string;
  assessment: string;
  question: string | null;
  title: string | null;
  status: "queued" | "running" | "done" | "failed";
  confidence: Confidence | null;
  narrated_by: "llm" | "rules" | null;
  provider: string | null;
  model: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  created_at: string;
  finished_at: string | null;
  error: string | null;
};

export type Job = JobSummary & {
  params: { from: string; to: string; compareFrom?: string; compareTo?: string; focus?: { city?: string; region?: string }; design?: Record<string, unknown>; cohort?: { label?: string } };
  facts: Fact[] | Record<string, never>;
  charts: ChartSpec[];
  kpis: Kpi[];
  caveats: string[];
  next_steps: string[];
  steps: Step[];
  parts: { key: string; name: string; confidence: Confidence }[];
  narrative: string | null;
  citations: Citation[];
  verification: { checked?: number; unverified?: number; cited?: number; unknownRefs?: string[] };
  tokens_in: number | null;
  tokens_out: number | null;
  override: { provider: string; model: string } | null;
};

export type CatalogItem = { key: string; name: string; question: string; category: string; method: string; needsMarket: boolean; task: string };

export type ModelsInfo = {
  keys: { openrouter: boolean; anthropic: boolean };
  anthropic: { id: string; label: string; inPerM: number; outPerM: number }[];
  openrouter: { id: string; name: string; context: number | null; inPerM: number | null; outPerM: number | null }[];
  catalogError: string | null;
  defaults: Record<string, { provider: string; model: string; locked: string | null; label: string }>;
};

export type Override = { provider: "openrouter" | "anthropic"; model: string };
export type RunParams = { days: number; compare: boolean; design?: Record<string, unknown>; cohort?: { rules?: unknown; label?: string } };
