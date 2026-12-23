import type { Campaign } from "../campaigns";
import type { LLMResult, TaskKey } from "../llm";

export type AgentKey = "brand" | "past" | "objective" | "competitors" | "budget" | "algorithms" | "benchmarks" | "architect" | "firstparty";
export const AGENT_ORDER: AgentKey[] = ["brand", "past", "objective", "competitors", "budget", "algorithms", "benchmarks", "architect", "firstparty"];

export const AGENT_META: Record<AgentKey, { label: string; blurb: string; engine: string; task: TaskKey }> = {
  brand: { label: "Brand & category", blurb: "Crawls the brand's site and category — and, when no brand & strategy document is uploaded, researches the brand online — then writes the brand & strategy document the plan is built on.", engine: "Scrapy + Selenium + Apify → OpenRouter", task: "brand" },
  past: { label: "Past campaigns", blurb: "Every connected account's history, computed in pandas: what worked, what didn't, what to keep and drop.", engine: "pandas → Anthropic", task: "past" },
  objective: { label: "Objective", blurb: "Turns the stated objective into measurable targets for this period.", engine: "Anthropic", task: "objective" },
  competitors: { label: "Competitors", blurb: "Six months of competitor advertising across the mediums, observed where public and estimated where not.", engine: "Scrapy + Selenium + Apify + pandas → OpenRouter", task: "competitors" },
  budget: { label: "Budget", blurb: "Splits the budget across platforms and months against the objective, costs and season.", engine: "pandas → OpenRouter", task: "budget" },
  algorithms: { label: "Platform algorithms", blurb: "What each chosen platform's delivery system rewards, and what the other agents must respect.", engine: "OpenRouter", task: "algorithms" },
  benchmarks: { label: "Cost benchmarks", blurb: "Realistic CPM / CPC / CPL per platform from own history, competitors and season — and the least-cost path.", engine: "pandas → OpenRouter", task: "benchmarks" },
  architect: { label: "Campaign architect", blurb: "The media plan: every line item with audience, funnel stage, budget, KPI and narrative.", engine: "Anthropic", task: "architect" },
  firstparty: { label: "First-party audience", blurb: "GA4 and Search Console as a live funnel with audience buckets and what to target now.", engine: "pandas → OpenRouter, hourly", task: "firstparty" },
};

export type Prior = Partial<Record<AgentKey, { output: Record<string, unknown>; markdown: string; mode: string | null }>>;

export type AgentCtx = {
  tenantId: string;
  campaign: Campaign;
  /** Finished upstream agents (may be missing if one failed — handle absence). */
  prior: Prior;
  /** Analyses of the brief documents the user uploaded ({filename, analysis}). */
  documents: { filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }[];
  /** The user's review remarks on the built plan (architect only) — requirements the rebuild must honour. */
  review?: import("../review").ReviewCtx | null;
  /** Append a line to the live work log shown in the builder. */
  log: (msg: string) => void;
  /** Run a Python command (python/pcm). stderr lines go to the work log. */
  py: <T = unknown>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  /**
   * Call this agent's model. Returns null when no key is configured or the call fails (the reason is
   * logged) — the agent must then return its code-computed document with mode "rules".
   */
  llm: (o: { system: string; prompt: string; json?: boolean; task?: TaskKey }) => Promise<LLMResult | null>;
};

export type AgentResult = { output: Record<string, unknown>; markdown: string; mode: "llm" | "rules" };
export type AgentModule = { run: (ctx: AgentCtx) => Promise<AgentResult> };
