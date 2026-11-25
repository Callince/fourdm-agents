import { tenantRoute } from "@/server/http";
import { deriveSessions } from "@/server/behaviour/derive";

/** POST /api/experience/derive — recompute sessions and page facts now (the scheduler does this hourly). */
export const POST = tenantRoute(async ({ auth }) => deriveSessions(auth.tenantId), { min: "analyst" });
