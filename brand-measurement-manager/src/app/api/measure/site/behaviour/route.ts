import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { behaviour } from "@/server/measure/site/behaviour";

/** GET /api/measure/site/behaviour?c=&from=&to=&cmp= — tiles, engagement by channel / device / landing type / new vs returning, landing pages, hour × weekday. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return behaviour(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
