import { tenantRoute, query } from "@/server/http";
import { getReport } from "@/server/sentiment/jobs";

/** Full sentiment → dealer-demand report (cached; ?refresh=1 recomputes). */
export const GET = tenantRoute(async ({ auth, req }) => {
  return getReport(auth.tenantId, { refresh: query(req).refresh === "1" });
});
