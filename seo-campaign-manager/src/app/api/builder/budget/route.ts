import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { MAX_BUDGET, MIN_BUDGET, clampBudget } from "@/server/providers/budget";

/** Set the hard DataForSEO spend limit for one builder run of this campaign. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), usd: z.number().min(MIN_BUDGET, `The limit cannot be below $${MIN_BUDGET}`).max(MAX_BUDGET, `The limit cannot be above $${MAX_BUDGET}`) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  const usd = Math.round(clampBudget(input.usd) * 100) / 100;
  await tx([auth.tenantId], (q) => q.q(`update campaigns set dfs_budget_usd = $2, updated_at = now() where id = $1`, [c.id, usd]));
  return { usd };
}, { min: "analyst" });
