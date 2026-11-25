import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { resetBudgets, setLineBudget } from "@/server/plan-edit";
import { audit } from "@/server/audit";

/** Change one line's budget; every derivative of the plan is recomputed. */
export const PATCH = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), budget: z.number().min(0).max(1e13), mode: z.enum(["free", "keep_total"]).default("free") }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  await setLineBudget(auth.tenantId, c, params.id, input.budget, input.mode);
  await audit(null, auth, auth.tenantId, "plan.budget", params.id, { budget: input.budget, mode: input.mode });
  return { ok: true };
}, { min: "analyst" });

/** Put this line back to the architect's budget. */
export const DELETE = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const c = await activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c"));
  return resetBudgets(auth.tenantId, c, params.id);
}, { min: "analyst" });
