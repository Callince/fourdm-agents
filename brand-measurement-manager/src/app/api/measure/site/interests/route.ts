import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { interests } from "@/server/measure/site/who";

/** GET /api/measure/site/interests?c=&from=&to=&cmp= — interest categories and content affinity. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return interests(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
