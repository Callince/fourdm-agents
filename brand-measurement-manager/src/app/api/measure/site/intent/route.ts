import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { intent } from "@/server/measure/site/intent";

/** GET /api/measure/site/intent?c=&from=&to=&cmp= — intent tiers, high-intent actions, search intent, intent by geography. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return intent(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
