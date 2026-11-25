import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "./db";
import { runPy } from "./py";
import type { Campaign } from "./campaigns";

export type PlanItem = {
  id: string; sort: number; platform: string; medium: string; campaign_name: string; campaign_type: string; funnel_stage: string; funnel_outcome: string; audience: string; targeting: string; geo: string;
  narrative: string; formats: string; bidding: string; budget: number; share: number; monthly: { month: string; amount: number }[]; kpi: string; kpi_target: string; objective: string;
  est_impressions: number | null; est_clicks: number | null; est_leads: number | null; cpm: number | null; cpc: number | null; cpl: number | null; is_retargeting: boolean; rationale: string;
  base_budget: number | null; edited_at: string | null;
};

export const planItems = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q<PlanItem>(`select * from plan_items where campaign_id = $1 order by sort`, [campaignId]));

export async function agentOutputs(tenantId: string, campaignId: string) {
  const rows = await tx([tenantId], (q) => q.q<{ agent: string; output: Record<string, unknown>; mode: string | null; model: string | null; finished_at: string | null }>(
    `select agent, output, mode, model, finished_at from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  return rows;
}

/** Build the .xlsx in Python (openpyxl) from the stored plan and agent outputs. Returns the bytes. */
export async function exportPlan(tenantId: string, c: Campaign): Promise<{ bytes: Buffer; filename: string }> {
  const [items, runs] = await Promise.all([planItems(tenantId, c.id), agentOutputs(tenantId, c.id)]);
  const out = path.join(os.tmpdir(), `pcm-plan-${c.id}-${Date.now()}.xlsx`);
  const agents: Record<string, unknown> = {};
  const provenance: Record<string, string> = {};
  for (const r of runs) {
    agents[r.agent] = r.output;
    provenance[r.agent] = r.mode === "llm" ? `model ${r.model ?? "?"} on code-computed figures` : "written from computed figures only (no model)";
  }
  try {
    await runPy("plan_xlsx", { campaign: c, items, agents, provenance, out, generated_at: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" }, { timeoutMs: 60_000 });
    const safe = `${c.brand} - media plan - ${c.start_date ?? ""}`.replace(/[^\w\- .]+/g, "").trim().replace(/\s+/g, " ");
    return { bytes: fs.readFileSync(out), filename: `${safe}.xlsx` };
  } finally {
    fs.rmSync(out, { force: true });
  }
}
