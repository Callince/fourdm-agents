import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { moveBudget } from "@/server/plan-edit";
import { audit } from "@/server/audit";

/** Move budget between two lines, or between a line and the unallocated holder (from / to = null). */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), from: z.string().uuid().nullable(), to: z.string().uuid().nullable(), amount: z.number().positive().max(1e13) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  const r = await moveBudget(auth.tenantId, c, input.from, input.to, input.amount);
  await audit(null, auth, auth.tenantId, "plan.move", input.from ?? "holder", { to: input.to ?? "holder", amount: input.amount });
  return r;
}, { min: "analyst" });
