import { COST_CAP_USD, DEPTHS, type Depth } from "@/lib/audit";

/**
 * The cost governor's plan. Before a run starts it prices the plan — one line per paid step of the pipeline — and the
 * run's ledger (budget.ts) then holds every line to its allowance and the whole run to the cap.
 * Pure function: no I/O, so the estimate shown before the run is the plan the run then follows.
 *
 * A data refresh pays for two model steps only (reading the brand's own accounts costs nothing per call). A module
 * that adds a paid step adds its line in `price()`, keyed "llm:<stage key>" for a stage's model calls or
 * "<provider>:<what>" for a provider line — the same key the call is charged under.
 */
export const UNIT = {
  brief: 0.03,                                          // Sonnet: the brand reading from the brief and the documents
  naming: { lite: 0.01, standard: 0.04, deep: 0.06 },   // Haiku: campaign names the parser was unsure about
} as const;

/** This run's allowances. The data refresh uses none of the public-data ones; they are carried for the measurement modules. */
export type RunCaps = {
  depth: Depth;
  competitors: number; meta_ads_each: number; google_ads_each: number; fb_posts_each: number; comments: number;
  vision_creatives: number; forensic_writeups: number; planner: "sonnet" | "opus";
  /** USD allowance for DataForSEO in this run. */
  dfs_usd: number;
};
export type PlanLine = { key: string; provider: "apify" | "dataforseo" | "anthropic" | "openrouter"; what: string; units: string; usd: number; optional: boolean; cached?: boolean };
export type RunPlan = { depth: Depth; cap_usd: number; caps: RunCaps; lines: PlanLine[]; total_usd: number; dropped: string[]; fits: boolean; basis: string };

const r4 = (n: number) => Math.round(n * 10000) / 10000;

function price(caps: RunCaps): PlanLine[] {
  return [
    { key: "llm:brief", provider: "anthropic", what: "Brand reading from the brief and its documents (Sonnet)", units: "1", usd: UNIT.brief, optional: false },
    { key: "llm:features", provider: "anthropic", what: "Campaign names the parser was unsure about (Haiku)", units: "about 10% of names", usd: UNIT.naming[caps.depth], optional: false },
  ];
}

export function planRun(o: { depth: Depth; capUsd?: number; competitors: number }): RunPlan {
  const depth: Depth = DEPTHS[o.depth] ? o.depth : "standard";
  const d = DEPTHS[depth];
  const cap = Math.min(COST_CAP_USD, Math.max(0.25, o.capUsd ?? COST_CAP_USD));
  const caps: RunCaps = { depth, competitors: Math.max(0, Math.min(o.competitors, d.competitors)), meta_ads_each: d.meta_ads_each, google_ads_each: d.google_ads_each, fb_posts_each: d.fb_posts_each, comments: d.comments,
    vision_creatives: d.vision_creatives, forensic_writeups: d.forensic_writeups, planner: d.planner, dfs_usd: 0 };
  const lines = price(caps);
  const sum = r4(lines.reduce((s, l) => s + l.usd, 0));
  return { depth, cap_usd: cap, caps, lines, total_usd: sum, dropped: [], fits: sum <= cap + 1e-9,
    basis: "Estimated from list prices; the run meters what each service actually charges. Reading the brand's own accounts costs nothing per call." };
}

/** Line allowances for the ledger. */
export const lineCaps = (p: RunPlan): Record<string, number> => Object.fromEntries(p.lines.filter((l) => l.usd > 0).map((l) => [l.key, l.usd]));
