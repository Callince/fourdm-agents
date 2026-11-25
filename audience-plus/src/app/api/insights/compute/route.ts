import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { computeInsights } from "@/server/firstparty/insights";

/** Recompute every scenario. Spawns the Python engine, so it is analyst-gated and not cheap. */
export const POST = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, z.object({ days: z.number().int().min(30).max(730).optional() }).optional());
  const r = await computeInsights(auth.tenantId, v?.days ?? 180);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "insights.compute", "insights", r));
  return r;
}, { min: "analyst" });
