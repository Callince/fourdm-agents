import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";

/** What a full build is expected to consume on the paid data tools — shown before the build starts. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  try {
    const { estimateBuildCost } = await import("@/server/providers");
    return await estimateBuildCost(auth.tenantId, c.id);
  } catch (e) {
    return { lines: [], total_usd: null, basis: `No estimate available (${(e as Error).message}).` };
  }
});
