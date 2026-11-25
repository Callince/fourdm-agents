import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { agentOutputs, planItems } from "@/server/plan";
import { planReference, summarise } from "@/server/plan-edit";

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [items, runs] = await Promise.all([planItems(auth.tenantId, c.id), agentOutputs(auth.tenantId, c.id)]);
  const arch = runs.find((r) => r.agent === "architect");
  const o = (arch?.output ?? {}) as Record<string, unknown>;
  const t = (o.totals ?? {}) as { target?: number | null; target_name?: string | null };
  // Roll-ups always come from the line items as they are now — never from a stored copy.
  const s = summarise(items, { value: t.target ?? null, name: t.target_name ?? null }, c.budget?.total ?? 0, c.sales_conversion_pct);
  return {
    campaign: c, items, built_at: arch?.finished_at ?? null, mode: arch?.mode ?? null, model: arch?.model ?? null, ...s,
    edited: items.filter((i) => i.base_budget != null).length,
    // Money taken off lines and not yet placed (negative = the plan is over its budget).
    holding: Math.round(planReference(items, c.budget?.total ?? 0) - items.reduce((n, i) => n + i.budget, 0)),
    strategy: o.strategy ?? "", audience_flow: o.audience_flow ?? [], saved_audiences: o.saved_audiences ?? [],
    retargeting_plan: o.retargeting_plan ?? [], launch_sequence: o.launch_sequence ?? [], left_out: o.left_out ?? [], estimates_note: o.estimates_note ?? "",
  };
});
