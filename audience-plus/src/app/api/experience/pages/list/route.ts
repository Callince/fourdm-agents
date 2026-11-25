import { tenantRoute, query } from "@/server/http";
import { pageList } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/pages/list?days — page templates with data, for pickers. */
export const GET = tenantRoute(async ({ auth, req }) => ({ pages: await pageList(auth.tenantId, filtersFrom(query(req)).days) }));
