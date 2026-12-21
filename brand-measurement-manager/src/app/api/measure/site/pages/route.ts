import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { sitePages } from "@/server/measure/site/crawl";

/** GET /api/measure/site/pages?c=&from=&to= — the pages that were read (type, topic, intent) with their views in the period. */
export const GET = tenantRoute(async ({ auth, req }) => ({ pages: await sitePages(await scopeOf(auth.tenantId, req)) }));
