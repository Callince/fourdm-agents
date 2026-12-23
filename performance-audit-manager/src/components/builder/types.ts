import type { Depth } from "@/lib/audit";
import type { AuditBrief } from "@/components/brief/types";

/** Client mirror of what GET /api/builder returns (see src/app/api/builder/route.ts, src/server/agents/types.ts, providers/plan.ts, providers/budget.ts). */
export type GateCheck = { check: string; passed: boolean; value?: number | string | null; limit?: number | string | null; note?: string };
export type Gate = { name: string; passed: boolean; hard: boolean; reason: string; checks: GateCheck[]; overridden?: boolean; overridden_by?: string; overridden_at?: string };
export type StageStatus = "idle" | "queued" | "running" | "done" | "error" | "stopped" | "gate_failed" | "blocked" | "skipped";
export type Stage = {
  key: string; n: number; code: string; group: string; label: string; blurb: string; engine: string; gate: string; deps: string[];
  gate_result: Gate | null; house_route?: { provider: string; model: string } | null; status: StageStatus;
  started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null;
  tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; error: string | null; log: { at: string; msg: string }[]; has_output: boolean;
};
export type PlanLine = { key: string; provider: string; what: string; units: string; usd: number; optional: boolean; cached?: boolean };
export type RunPlan = { depth: Depth; cap_usd: number; caps?: Record<string, unknown>; lines: PlanLine[]; total_usd: number; dropped: string[]; fits: boolean; basis: string };
export type Ledger = { budget: number; spent: number; calls: number; refused: number; cap_reached: boolean; by_agent?: { agent: string; usd: number }[]; by_provider: { key: string; usd: number }[]; by_line?: { key: string; usd: number }[] };
export type LastRun = {
  run_id?: string; depth?: Depth; cap_usd?: number; estimate_usd?: number; dropped?: string[]; lines?: PlanLine[]; started_at?: string; stages?: string[];
  finished_at?: string; spent_usd?: number; partial?: boolean; refused_calls?: number; by_provider?: { key: string; usd: number }[]; by_line?: { key: string; usd: number }[];
};
export type RunState = { state?: "gate" | "stopped" | string; stage?: string; gate?: Gate | null; remaining?: string[]; at?: string; reason?: string };
export type BuilderState = {
  campaign: AuditBrief; budget: { usd: number; min: number; max: number }; plan: RunPlan | null; live: { plan: RunPlan; ledger: Ledger | null } | null; last_run: LastRun | null;
  spend: { run_id: string; at: string | null; total_usd: number; by_agent: { agent: string; provider: string; calls: number; usd: number }[] } | null;
  run_state: RunState | null; building: boolean; running: string[]; llm: { off: boolean; openrouter: boolean; anthropic: boolean };
  data: { ads: number; ga4: number; gsc: number; docs: number; leads: number; facts: number; indices: number; cells: number; exports: number };
  connections: { key: string; label: string; status: string; route: string }[]; agents: Stage[];
};
export type StageDetail = { status: string; output: Record<string, unknown> | null; markdown: string | null; mode?: string | null; model?: string | null; error?: string | null; cells?: unknown };

export type GateState = "passed" | "flagged" | "failed" | "overridden" | "pending";
/** How a stage's gate stands. A hard gate that did not pass is "failed"; a soft one is a flag that travels into the report. */
export function gateState(g: Gate | null | undefined): GateState {
  if (!g || typeof g !== "object") return "pending";
  if (g.overridden) return "overridden";
  if (g.passed) return "passed";
  return g.hard ? "failed" : "flagged";
}
export const GATE_LABEL: Record<GateState, string> = { passed: "Gate passed", flagged: "Gate flagged", failed: "Gate failed", overridden: "Gate overridden", pending: "Gate not checked yet" };
export const GATE_BADGE: Record<GateState, "success" | "warning" | "danger" | "muted"> = { passed: "success", flagged: "warning", failed: "danger", overridden: "warning", pending: "muted" };

export const PROVIDER_LABEL: Record<string, string> = { apify: "Apify", dataforseo: "DataForSEO", anthropic: "Anthropic", openrouter: "OpenRouter", pagespeed: "PageSpeed", other: "Other" };
export const PROVIDER_COLOR: Record<string, string> = { apify: "var(--c2)", dataforseo: "var(--c3)", anthropic: "var(--c1)", openrouter: "var(--c4)", pagespeed: "var(--c5)", other: "var(--c8)" };
export const usd = (n: number | null | undefined, digits = 2) => (n == null || !isFinite(n) ? "—" : `$${n.toFixed(digits)}`);
export const secs = (ms: number | null | undefined) => (ms == null ? "—" : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
