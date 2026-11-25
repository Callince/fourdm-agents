import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign, getCampaign } from "@/server/campaigns";
import { resolveSites } from "@/server/resolve";

/** Find and verify the official website of every competitor (and the brand) the brief names without one. */
export const POST = tenantRoute(async ({ req, auth }) => {
  const { campaignId } = await body(req, z.object({ campaignId: z.string().uuid() }));
  const c = await activeCampaign(auth.tenantId, campaignId);
  const r = await resolveSites(auth.tenantId, c.id);
  return { ...r, campaign: await getCampaign(auth.tenantId, c.id) };
}, { min: "analyst" });
