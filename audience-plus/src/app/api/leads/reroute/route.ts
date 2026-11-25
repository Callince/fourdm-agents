import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { MAX_REROUTE, countReroutable, rerouteUnassigned } from "@/server/leads/reroute";

/**
 * Bulk re-route of leads parked without a dealer (`no_dealer` / `no_capacity`).
 *   GET  → { total, byFlag, oldest, max } — what the "Re-route N unassigned leads" button offers.
 *   POST → { limit? } → a run summary. Idempotent: a second run finds nothing left to assign.
 * Leads parked for `no_consent` / `no_location` are never touched — a retry cannot fix those.
 */
export const GET = tenantRoute(async ({ auth }) => {
  const c = await tx([auth.tenantId], (q) => countReroutable(q, auth.tenantId));
  return { ...c, max: MAX_REROUTE };
});

const Run = z.object({ limit: z.coerce.number().int().min(1).max(MAX_REROUTE).optional() });

export const POST = tenantRoute(async ({ auth, req }) => {
  const { limit } = await body(req, Run);
  const summary = await rerouteUnassigned(auth.tenantId, { limit, actor: `reroute:${auth.email}` });
  if (summary.considered) {
    await tx([auth.tenantId], (q) =>
      audit(q, auth, auth.tenantId, "leads.reroute", `${summary.considered} leads`, {
        considered: summary.considered, assigned: summary.assigned, stillParked: summary.stillParked, byFlag: summary.byFlag, capacityBasis: summary.capacityBasis,
      }),
    );
  }
  return summary;
}, { allow: ["dealer_ops", "analyst"] });
