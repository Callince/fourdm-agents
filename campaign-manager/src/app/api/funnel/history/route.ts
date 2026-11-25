import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { history, KEEP_DAYS } from "@/server/firstparty";

/** Every stored snapshot (hourly + report) for the last 14 days, reduced to stage values and bucket sizes. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return { campaign_id: c.id, keep_days: KEEP_DAYS, points: await history(auth.tenantId, c.id) };
});
