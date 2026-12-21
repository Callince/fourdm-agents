import "server-only";
import { getCampaign } from "../campaigns";
import { planFor } from "../agents/pipeline";
import type { PlanLine, RunPlan } from "./plan";

/** What one data refresh is expected to cost — the cost governor's plan, shown before the run starts. */
export type EstimateLine = PlanLine;
export type BuildEstimate = RunPlan;
export async function estimateBuildCost(tenantId: string, campaignId: string): Promise<RunPlan> {
  return planFor(await getCampaign(tenantId, campaignId));
}
