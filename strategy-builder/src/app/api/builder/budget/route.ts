import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { clampBudget } from "@/server/providers/budget";

/** Set the hard paid-data limit (Apify crawlers + DataForSEO) for one builder run. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const { campaignId, usd } = await body(req, z.object({ campaignId: z.string().uuid(), usd: z.number().finite() }));
  const c = await activeCampaign(auth.tenantId, campaignId);
  const v = clampBudget(usd);
  await tx([auth.tenantId], (q) => q.q(`update campaigns set dfs_budget_usd = $2, updated_at = now() where id = $1`, [c.id, v]));
  return { usd: v };
}, { min: "analyst" });
