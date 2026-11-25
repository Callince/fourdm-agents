import { tenantRoute, query } from "@/server/http";
import { journeys } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/journeys?days&channel&device — Markov removal effect per page + top paths. */
export const GET = tenantRoute(async ({ auth, req }) => journeys(auth.tenantId, filtersFrom(query(req))));
