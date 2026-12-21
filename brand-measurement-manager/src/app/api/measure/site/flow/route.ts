import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { flow } from "@/server/measure/site/flow";

/** GET /api/measure/site/flow?c=&from=&to=&cmp=&channel=&campaign=&fresh=1 — the page-to-page flow of the period. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const sp = req.nextUrl.searchParams;
  return flow(s, { channel: sp.get("channel") ?? "", campaign: sp.get("campaign") ?? "", fresh: sp.get("fresh") === "1" });
});
