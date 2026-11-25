import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { suggestScope } from "@/server/brief";
import { activeCampaign } from "@/server/campaigns";

export const POST = tenantRoute(async ({ req, auth }) => {
  const { campaignId } = await body(req, z.object({ campaignId: z.string().uuid() }));
  const c = await activeCampaign(auth.tenantId, campaignId);
  return suggestScope(auth.tenantId, c.id);
}, { min: "analyst" });
