import { tenantRoute, query, bad, notFound } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { campaignDetail } from "@/server/forensics";

/** GET /api/forensics/campaign?c=<audit>&key=<entity_key> — one campaign's waterfall, index values, ad sets and fatigue curves. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const { c, key } = query(req);
  if (!key) throw bad("Which campaign?", "Pass the campaign's entity key as ?key=");
  const d = await campaignDetail(auth.tenantId, await activeCampaign(auth.tenantId, c), String(key).slice(0, 600));
  if (!d) throw notFound("Campaign");
  return d;
});
