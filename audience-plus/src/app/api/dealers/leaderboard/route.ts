import { tenantRoute, query } from "@/server/http";
import { tx } from "@/server/db";
import { dealerLeaderboard } from "@/server/leads/queries";

/** Per dealer over the window (default 30 days): assigned, % contacted within SLA, median response, conversion, escalations. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const days = Math.min(365, Math.max(1, Number(query(req).days) || 30));
  return { days, items: await tx([auth.tenantId], (q) => dealerLeaderboard(q, auth.tenantId, days)) };
});
