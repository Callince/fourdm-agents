import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { siteFunnel } from "@/server/measure/site/behaviour";

/** GET /api/measure/site/funnel?c=&from=&to=&cmp= — the site funnel with drop-offs, by channel, and paid against organic behaviour per campaign. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return siteFunnel(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
