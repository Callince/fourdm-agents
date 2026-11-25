import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { resetBudgets } from "@/server/plan-edit";

/** Put every edited line back to the architect's budget. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { campaignId } = await body(req, z.object({ campaignId: z.string().uuid() }));
  return resetBudgets(auth.tenantId, await activeCampaign(auth.tenantId, campaignId));
}, { min: "analyst" });
