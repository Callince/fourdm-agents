import { tenantRoute, body } from "@/server/http";
import { z } from "zod";
import { scoreSessions, trainPropensity } from "@/server/behaviour/propensity";

const Body = z.object({ days: z.number().int().min(7).max(365).optional(), includeSynthetic: z.boolean().optional() });

/**
 * POST /api/experience/propensity/train — refit both variants now (the scheduler does this nightly)
 * and score sessions with whichever passed. Returns a row per variant × k with its verdict.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, Body);
  const models = await trainPropensity(auth.tenantId, b);
  const scored = [
    await scoreSessions(auth.tenantId, { ...b, kind: "propensity" }),
    await scoreSessions(auth.tenantId, { ...b, kind: "propensity_preform" }),
  ];
  return { models, scored };
}, { min: "analyst" });
