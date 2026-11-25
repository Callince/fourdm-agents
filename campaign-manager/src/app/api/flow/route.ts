import { z } from "zod";
import { body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { isFlowRunning, runFlow, type FlowKind } from "@/server/flow";
import { llmStatus, TASKS } from "@/server/llm";

type Row = { kind: FlowKind; status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; models: unknown; log: { at: string; msg: string }[]; error: string | null; cost_usd: number | null; ms: number | null; started_at: string | null; finished_at: string | null };

/** The three audience-flow documents for a campaign, with whether each is being produced right now. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [rows, plan, ga4, llm] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<Row>(`select kind, status, output, markdown, mode, models, log, error, cost_usd, ms, started_at, finished_at from flow_docs where campaign_id = $1`, [c.id])),
    tx([auth.tenantId], (q) => q.one<{ n: number; stamp: string }>(`select count(*)::int n, count(*) || ':' || coalesce(sum(budget), 0) stamp from plan_items where campaign_id = $1 and budget > 0`, [c.id])),
    tx([auth.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1`, [auth.tenantId])),
    llmStatus(auth.tenantId),
  ]);
  const doc = (kind: FlowKind) => {
    const r = rows.find((x) => x.kind === kind);
    const running = isFlowRunning(c.id, kind);
    // A document left "running" by a restart is not being produced any more.
    return r ? { ...r, status: r.status === "running" && !running ? (r.output ? "done" : "error") : r.status, error: r.status === "running" && !running && !r.error ? "Interrupted — run it again." : r.error, running, log: (r.log ?? []).slice(-14) } : null;
  };
  const design = doc("design");
  const today = new Date().toISOString().slice(0, 10);
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, brand_url: c.brand_url, landing_url: c.landing_url, start_date: c.start_date, end_date: c.end_date, is_demo: c.is_demo, currency: c.budget?.currency || "INR" },
    has_plan: (plan?.n ?? 0) > 0, ga4_rows: ga4?.n ?? 0, started: c.is_demo || (!!c.start_date && c.start_date <= today), llm,
    // The plan changed after the flow was designed (lines added, removed or re-budgeted).
    design_stale: !!design?.output && !!plan && (design.output as { plan_stamp?: string }).plan_stamp !== plan.stamp,
    design, audit: doc("audit"), live: doc("live"),
    routes: { design: TASKS.flow_design.model, audit: TASKS.flow_audit.model, ideas: TASKS.flow_ideas.model, live: TASKS.flow_live.model },
  };
});

/** Produce one document. Returns at once; poll GET for progress. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), kind: z.enum(["design", "audit", "live"]) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (isFlowRunning(c.id, input.kind)) throw conflict("That is already running", "Wait for it to finish.");
  void runFlow(auth.tenantId, c.id, input.kind);
  return { started: true };
}, { min: "analyst" });
