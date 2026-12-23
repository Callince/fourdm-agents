import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { estimateBuildCost, providerStatus } from "@/server/providers";

/** What a full build is expected to consume on the paid tools, next to what is left on each key. Shown before the build starts. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [estimate, status] = await Promise.all([estimateBuildCost(auth.tenantId, c.id), providerStatus(auth.tenantId)]);
  return { estimate, status };
});
