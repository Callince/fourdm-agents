import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { getOutcomeSettings, saveOutcomeSettings } from "@/server/outcomes/settings";

/** GET/PUT /api/outcomes/settings — coverage window, alert thresholds, link lifetime, price bands, lost reasons. */
export const GET = tenantRoute(async ({ auth }) => tx([auth.tenantId], (q) => getOutcomeSettings(q, auth.tenantId)));

const Patch = z.object({
  coverageDays: z.number().int().min(3).max(120).optional(),
  windowDays: z.number().int().min(30).max(730).optional(),
  warnBelow: z.number().min(0).max(1).optional(),
  criticalBelow: z.number().min(0).max(1).optional(),
  dealerOverdueAlert: z.number().int().min(1).max(1000).optional(),
  portalTtlDays: z.number().int().min(1).max(365).optional(),
  priceBands: z.array(z.object({ label: z.string().trim().min(1).max(40), min: z.number().nullable(), max: z.number().nullable() })).min(1).max(8).optional(),
  lostReasons: z.array(z.string().trim().min(1).max(60)).min(1).max(12).optional(),
});

export const PUT = tenantRoute(async ({ auth, req }) => {
  const patch = await body(req, Patch);
  return tx([auth.tenantId], async (q) => {
    const next = await saveOutcomeSettings(q, auth.tenantId, patch);
    await audit(q, auth, auth.tenantId, "outcomes.settings_update", "outcomes", patch);
    return next;
  });
}, { min: "admin" });
