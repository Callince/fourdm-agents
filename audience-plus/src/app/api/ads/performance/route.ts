import { tenantRoute, query } from "@/server/http";
import { adPerformance } from "@/server/ads";

export const GET = tenantRoute(async ({ auth, req }) => adPerformance(auth.tenantId, Math.min(365, Math.max(1, Number(query(req).days) || 30))));
