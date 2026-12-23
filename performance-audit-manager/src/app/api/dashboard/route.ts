import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { dashboardFor } from "@/server/dashboard";

const clean = (v: string | undefined, max = 400) => (v && v !== "all" ? v.slice(0, max) : null);

/** The live dashboard: stored results and facts only, filterable by campaign, platform and audience type. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const q = query(req);
  const c = await activeCampaign(auth.tenantId, q.c);
  return dashboardFor(auth.tenantId, c.id, { platform: clean(q.platform, 40), campaign: clean(q.campaign), audience: clean(q.audience, 80) });
});
