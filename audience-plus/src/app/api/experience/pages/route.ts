import { tenantRoute, query } from "@/server/http";
import { pages } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/pages?days&channel&device — friction, conversion and fix priority per page template. */
export const GET = tenantRoute(async ({ auth, req }) => pages(auth.tenantId, filtersFrom(query(req))));
