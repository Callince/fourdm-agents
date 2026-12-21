import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { takeFromGsc } from "@/server/measure/seo/keywords";

const Body = z.object({ limit: z.number().int().min(1).max(500).optional(), brand_limit: z.number().int().min(0).max(100).optional(), days: z.number().int().min(7).max(480).optional() });
/** "Take from Search Console": track the top queries by clicks over the last 90 stored days. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, Body);
  return takeFromGsc(auth.tenantId, await activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c")), { limit: b.limit, brandLimit: b.brand_limit, days: b.days });
}, { min: "analyst" });
