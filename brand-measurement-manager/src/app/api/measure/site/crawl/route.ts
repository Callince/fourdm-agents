import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { crawlState, startCrawl } from "@/server/measure/site/crawl";

/** GET /api/measure/site/crawl?c= — where the site read stands: the newest job, its log, what is stored and whether it is stale. */
export const GET = tenantRoute(async ({ auth, req }) => crawlState(await scopeOf(auth.tenantId, req)));

/** POST /api/measure/site/crawl?c= — start reading the brand's own pages in the background. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  await startCrawl(s);
  return crawlState(s);
}, { min: "analyst" });
