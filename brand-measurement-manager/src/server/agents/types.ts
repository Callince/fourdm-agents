import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import type { LLMResult, TaskKey } from "../llm";
import type { RunCaps } from "../providers/plan";
import type { Cell } from "../cells";

/**
 * The data refresh is a FIXED pipeline (a directed acyclic graph), not free-roaming agents: the stages always run in
 * this order, model calls are single steps inside a stage, and every stage ends with a gate.
 * To add a stage: add its key here and in AGENT_META, a TASKS route in llm.ts, a module `./<key>/index.ts` exporting
 * `run(ctx)`, its loader in MODULES (pipeline.ts) and a view in src/components/agents/index.tsx.
 */
export const AGENT_ORDER = ["brief", "ingest", "features"] as const;
export type AgentKey = (typeof AGENT_ORDER)[number];
export type StageKey = AgentKey;

type Meta = { code: string; label: string; blurb: string; engine: string; task: TaskKey; deps: AgentKey[]; gate: string; group: "Understand" | "Data" };

export const AGENT_META: Record<AgentKey, Meta> = {
  brief: { code: "S0", group: "Understand", label: "Measurement brief & brand understanding", blurb: "The structured brief plus a light read of the brand: product truth, price tier, audience and brand tension.", engine: "brief + uploaded documents → Claude Sonnet", task: "brief", deps: [], gate: "The objective and the measurement window are set" },
  ingest: { code: "S1", group: "Data", label: "First-party ingest", blurb: "Every connected account at daily grain through Windsor.ai, reconciled against the platforms' own totals.", engine: "Windsor.ai (Meta, Google Ads, GA4, Search Console, organic social, CRM)", task: "ingest", deps: ["brief"], gate: "Spend matches the platform total within 1%; GA4 paid sessions compared with clicks" },
  features: { code: "S2", group: "Data", label: "Normalise & build features", blurb: "One canonical schema; names parsed into funnel stage, audience, geography and creative; currency and time aligned.", engine: "pandas + naming-convention parser (rules → model for the unsure ~10%)", task: "features", deps: ["ingest"], gate: "At least 90% of spend sits in rows whose campaign could be classified" },
};

/** Every stage always runs (a stage with no data says so and passes that on); kept for the shared builder code. */
export const inScope = (_agent: AgentKey, _campaign?: unknown): boolean => true;

/** Every stage that (transitively) reads `agent`, plus `agent` itself, in order. */
export function downstream(agent: AgentKey): AgentKey[] {
  const set = new Set<AgentKey>([agent]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const k of AGENT_ORDER) if (!set.has(k) && AGENT_META[k].deps.some((d) => set.has(d))) { set.add(k); grew = true; }
  }
  return AGENT_ORDER.filter((k) => set.has(k));
}

export type Prior = Partial<Record<AgentKey, { output: Record<string, unknown>; markdown: string; mode: string | null; gate: Gate | null }>>;

/**
 * The check a stage ends with. `hard: true` + `passed: false` stops the run with `reason` (nothing downstream starts
 * until the user fixes the cause, or overrides the gate — an override is recorded on the stage).
 * `hard: false` is a flag recorded on the stage.
 */
export type GateCheck = { check: string; passed: boolean; value?: number | string | null; limit?: number | string | null; note?: string };
export type Gate = { name: string; passed: boolean; hard: boolean; reason: string; checks: GateCheck[]; overridden?: boolean; overridden_by?: string; overridden_at?: string };

export type AgentCtx = {
  tenantId: string;
  campaign: Campaign;
  /** The brief's currency (ISO code). */
  currency: string;
  geo: Geo;
  /** This run's allowances after the cost governor priced the plan. */
  caps: RunCaps;
  /** Finished upstream stages (may be missing if one failed — handle absence). */
  prior: Prior;
  /** Analyses of the brief documents the user uploaded ({filename, analysis}). */
  documents: { filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }[];
  /** Stored path of the optional lead / CRM sheet (.xlsx/.csv), or null. */
  leadSheet: { filename: string; path: string } | null;
  /** Append a line to the live work log shown on the Refresh data page. */
  log: (msg: string) => void;
  /** Run a Python command (python/bmm). stderr lines go to the work log. */
  py: <T = unknown>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  /** Run a tenant-scoped query and write the rows to a temp CSV; returns its path (pass it to Python, which deletes it). */
  csv: (sql: string, params?: unknown[]) => Promise<{ path: string; rows: number }>;
  /** Register figures in the numbers register (replaces this stage's earlier cells with the same id). */
  cells: (cells: Cell[]) => Promise<void>;
  /**
   * Call this stage's model. Returns null when no key is configured, the call fails, or the run's cost cap leaves no
   * room (the reason is logged) — the stage must then return its code-computed document with mode "rules".
   * `firstParty: true` (the default) keeps the call on Anthropic only; pass false ONLY for public scraped data.
   */
  llm: (o: { system: string; prompt: string; json?: boolean; task?: TaskKey; firstParty?: boolean }) => Promise<LLMResult | null>;
  /** True when the user stopped the run. Long loops should check it. */
  stopped: () => boolean;
};

/** One recommended change. The app only recommends — a person makes the change in the ad account. */
export type Action = {
  id: string;                       // unique within the stage, e.g. "F-014"
  title: string;                    // imperative, specific
  detail: string;                   // what is wrong / the opportunity, with the figures (as {{cell_id}} tokens or exact registered values)
  how_to: string;                   // exact steps for the person doing it in the platform
  kind: "course_correction" | "next_campaign" | "tracking" | "landing_page" | "creative" | "audience" | "budget" | "structure" | "search_terms";
  platform?: string;
  entity_key?: string;              // dim_entity.entity_key it applies to
  when: "now" | "next_campaign";
  effort: "minutes" | "hours" | "days";
  impact: { metric: string; value: number | null; low?: number | null; high?: number | null; unit?: string; basis: "observed" | "modelled" | "assumed"; cell_id?: string } | null;
  priority: 1 | 2 | 3 | 4;          // 1 = do first
  evidence_ids: string[];
};
/** A pointer to the stored rows / document / source a claim rests on. External claims carry url + pulled (date). */
export type Evidence = { id: string; kind: "ads" | "ga4" | "gsc" | "crm" | "market" | "rule" | "doc" | "web" | "model" | "computed"; ref: string; note: string; url?: string; pulled?: string };

export type AgentResult = { output: Record<string, unknown>; markdown: string; mode: "llm" | "rules"; gate: Gate };
export type AgentModule = { run: (ctx: AgentCtx) => Promise<AgentResult> };

/** A gate that passed with nothing to report. */
export const passGate = (name: string, checks: GateCheck[] = [], reason = ""): Gate => ({ name, passed: true, hard: false, reason, checks });
