import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { leadStats } from "@/server/leads/queries";

/** KPI strip: counts by status/band, today's volume, hot leads waiting, SLA compliance, median first response. */
export const GET = tenantRoute(async ({ auth }) => tx([auth.tenantId], (q) => leadStats(q, auth.tenantId)));
