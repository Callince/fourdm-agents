import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign, getCampaign } from "@/server/campaigns";
import { resyncPlan } from "@/server/plan-edit";

/** The final sales conversion of leads (%), from which projected sales and the plan CPA are worked out. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), pct: z.number().gt(0).max(100).nullable() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  await tx([auth.tenantId], (q) => q.q(`update campaigns set sales_conversion_pct = $2, updated_at = now() where id = $1`, [c.id, input.pct]));
  await resyncPlan(auth.tenantId, await getCampaign(auth.tenantId, c.id));
  return { ok: true, pct: input.pct };
}, { min: "analyst" });
