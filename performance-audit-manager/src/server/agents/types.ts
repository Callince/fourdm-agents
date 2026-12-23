import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import type { LLMResult, TaskKey } from "../llm";
import type { RunCaps } from "../providers/plan";
import type { Cell } from "../cells";

/**
 * The audit is a FIXED pipeline (a directed acyclic graph), not free-roaming agents: the eleven stages always run in
 * this order, model calls are single steps inside a stage, and every stage ends with a gate.
 */
export const AGENT_ORDER = ["brief", "algorithms", "ingest", "market", "features", "indices", "forensics", "audience", "competitors", "strategy", "report"] as const;
export type AgentKey = (typeof AGENT_ORDER)[number];
export type StageKey = AgentKey;

type Meta = { code: string; label: string; blurb: string; engine: string; task: TaskKey; deps: AgentKey[]; gate: string; group: "Understand" | "Data" | "Measure" | "Judge" | "Plan & report" };

export const AGENT_META: Record<AgentKey, Meta> = {
  brief: { code: "S0", group: "Understand", label: "Brief & brand understanding", blurb: "The structured brief plus a light read of the brand: product truth, price tier, audience and brand tension.", engine: "brief + uploaded documents → Claude Sonnet", task: "brief", deps: [], gate: "The objective and the audit window are set" },
  algorithms: { code: "S1", group: "Understand", label: "Algorithm intelligence", blurb: "The versioned rule base of how each platform ranks and delivers today — every rule with its source and date.", engine: "rule base (official sources) → checks used by S5", task: "algorithms", deps: [], gate: "Rules older than 90 days are flagged in the report" },
  ingest: { code: "S2", group: "Data", label: "First-party ingest", blurb: "Every connected account at daily grain through Windsor.ai, reconciled against the platforms' own totals.", engine: "Windsor.ai (Meta, Google Ads, GA4, Search Console, organic social, CRM)", task: "ingest", deps: ["brief"], gate: "Spend matches the platform total within 1%; GA4 paid sessions compared with clicks" },
  market: { code: "S3", group: "Data", label: "Market & competitor procurement", blurb: "Competitor ads, posts and search presence from public sources — cached across brands so a re-run costs nothing.", engine: "Apify ad libraries + official APIs + DataForSEO, shared 7-day cache", task: "market", deps: ["brief"], gate: "Each competitor pull is complete, or the pillar is marked partial" },
  features: { code: "S4", group: "Data", label: "Normalise & build features", blurb: "One canonical schema; names parsed into funnel stage, audience, geography and creative; currency and time aligned.", engine: "pandas + naming-convention parser (rules → model for the unsure ~10%)", task: "features", deps: ["ingest"], gate: "At least 90% of spend sits in rows whose campaign could be classified" },
  indices: { code: "S5", group: "Measure", label: "Measurement indices", blurb: "The index catalogue for every campaign, ad set and creative — benchmarked against the brand's own history and the category.", engine: "pure Python functions with unit tests", task: "indices", deps: ["features", "algorithms", "market"], gate: "Every index is either computed or carries the reason it could not be" },
  forensics: { code: "S6", group: "Judge", label: "Campaign forensics", blurb: "Per campaign: scale, fix or stop; the CPA split into CPM, CTR and conversion-rate effects; what could have been better.", engine: "log decomposition + bootstrap intervals → Claude Sonnet on flagged campaigns", task: "forensics", deps: ["indices"], gate: "Every verdict carries a confidence label and an interval" },
  audience: { code: "S7", group: "Judge", label: "Audience & funnel", blurb: "Intent tiers per campaign, the funnel with its drop-offs, path flows and the segments to build next.", engine: "GA4 aggregates (user level with the BigQuery export) + scikit-learn", task: "audience", deps: ["features"], gate: "The data depth the audit ran at is stated; segment overlap is under 10% or an exclusion is set" },
  competitors: { code: "S8", group: "Judge", label: "Competitor modelling", blurb: "Activity, creative themes, share of voice and spend ranges — each with its measured accuracy, never a promised one.", engine: "tagging ladder + spend model validated leave-one-brand-out", task: "competitors", deps: ["market", "features"], gate: "A metric below its accuracy target is shown as directional, never as a hard number" },
  strategy: { code: "S9", group: "Plan & report", label: "Strategy & next campaign", blurb: "Lessons, course corrections, the KPI tree, budget split from response curves, test plan, audiences and creative direction.", engine: "scipy optimiser + power analysis → Claude Sonnet (Opus in Deep runs)", task: "strategy", deps: ["brief", "algorithms", "indices", "forensics", "audience", "competitors"], gate: "Every target traces to a computed baseline; budget split sums to the budget" },
  report: { code: "S10", group: "Plan & report", label: "Report & QA", blurb: "The report, the board deck, the data workbook and the dashboard — every number traced to the cell it came from.", engine: "python-docx, python-pptx, openpyxl + number-tracing verifier", task: "report", deps: ["strategy"], gate: "Every number in the narrative matches a registered cell; every claim has a source and date" },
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
 * until the user fixes the cause, or overrides the gate — an override is recorded and printed in the report).
 * `hard: false` is a flag that travels into the report.
 */
export type GateCheck = { check: string; passed: boolean; value?: number | string | null; limit?: number | string | null; note?: string };
export type Gate = { name: string; passed: boolean; hard: boolean; reason: string; checks: GateCheck[]; overridden?: boolean; overridden_by?: string; overridden_at?: string };

export type AgentCtx = {
  tenantId: string;
  campaign: Campaign;
  /** The audit's currency (ISO code). */
  currency: string;
  geo: Geo;
  /** This run's allowances after the cost governor priced the plan (competitors, ads per competitor, vision count, write-ups, planner model …). */
  caps: RunCaps;
  /** Finished upstream stages (may be missing if one failed — handle absence). */
  prior: Prior;
  /** Analyses of the brief documents the user uploaded ({filename, analysis}). */
  documents: { filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }[];
  /** Stored path of the optional lead / CRM sheet (.xlsx/.csv), or null. */
  leadSheet: { filename: string; path: string } | null;
  /** Append a line to the live work log shown on the audit page. */
  log: (msg: string) => void;
  /** Run a Python command (python/pam). stderr lines go to the work log. */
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
