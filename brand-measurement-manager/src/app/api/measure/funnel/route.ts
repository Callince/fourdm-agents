import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { funnelDetail } from "@/server/measure/funnel";

export const maxDuration = 300;

/** Funnel fill for the brief and the period: headline, stages, segments with ranges, curves, pace, unplanned delivery, gaps. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const f = await funnelDetail(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
  return { ...f, campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo }, can_edit: auth.tenantRole === "admin" || auth.tenantRole === "analyst" };
});
