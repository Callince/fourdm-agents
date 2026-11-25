import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { refreshRanks } from "@/server/keywords";

/** Append the newest positions for the tracked keywords (Search Console always; paid rank checks only when live). */
export const POST = tenantRoute(async ({ auth, req }) => {
  const campaign = await activeCampaign(auth.tenantId, query(req).c);
  return refreshRanks(auth.tenantId, campaign.id);
}, { min: "analyst" });
