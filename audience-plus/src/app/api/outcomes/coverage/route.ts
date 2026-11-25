import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { selfOrigin } from "@/server/ingest/net";
import { coverageReport } from "@/server/outcomes/coverage";
import { dealerReminders } from "@/server/outcomes/reminders";

/**
 * GET /api/outcomes/coverage — outcome coverage (tenant, per dealer, per region, weekly trend),
 * the overdue close-out list, outcomes learned this month and the learning-loop ("moat") stats.
 * Roles that can chase dealers also get the weekly reminder list with close-out links + WhatsApp text.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const canChase = auth.tenantRole && auth.tenantRole !== "viewer";
  const lite = req.nextUrl.searchParams.get("view") === "card";
  return tx([auth.tenantId], async (q) => {
    const report = await coverageReport(q, auth.tenantId, { overdueLimit: lite ? 1 : 200 });
    if (lite) {
      const { dealers: _d, regions: _r, overdue: _o, ...rest } = report;
      void _d; void _r; void _o;
      return rest;
    }
    return { ...report, reminders: canChase ? await dealerReminders(q, auth.tenantId, selfOrigin(req)) : null };
  });
});
