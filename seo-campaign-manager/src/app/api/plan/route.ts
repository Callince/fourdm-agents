import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { planView } from "@/server/plan";
import { reportCatalog } from "@/server/reports";

/** The month-wise work plan with its capacity roll-up (always recomputed from the rows) and the list of downloads. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [plan, reports] = await Promise.all([planView(auth.tenantId, c), reportCatalog(auth.tenantId, c)]);
  return { ...plan, reports };
});
