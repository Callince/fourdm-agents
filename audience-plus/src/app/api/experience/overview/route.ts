import { tenantRoute, query } from "@/server/http";
import { overview } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/overview?days= — capture volume, consent, cohort summary, top fixes. */
export const GET = tenantRoute(async ({ auth, req }) => overview(auth.tenantId, filtersFrom(query(req)).days));
