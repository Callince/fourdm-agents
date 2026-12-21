import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { demographics } from "@/server/measure/site/who";

/** GET /api/measure/site/who?c=&from=&to=&cmp= — demographics with index against the site, and reached against visited. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return demographics(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
