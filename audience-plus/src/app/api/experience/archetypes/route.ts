import { tenantRoute } from "@/server/http";
import { latestArchetypes } from "@/server/behaviour/archetypes";

/** GET /api/experience/archetypes — the latest clustering run, its stability verdict and clusters. */
export const GET = tenantRoute(async ({ auth }) => (await latestArchetypes(auth.tenantId)) ?? { runId: null, clusters: [] });
