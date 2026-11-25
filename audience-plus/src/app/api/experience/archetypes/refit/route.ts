import { tenantRoute, body } from "@/server/http";
import { z } from "zod";
import { draftArchetypeNames, refitArchetypes } from "@/server/behaviour/archetypes";

const Body = z.object({ days: z.number().int().min(7).max(365).optional(), includeSynthetic: z.boolean().optional() });

/**
 * POST /api/experience/archetypes/refit — recluster now (the scheduler does this weekly). Names are
 * drafted only for a run that passed its stability gate; an unstable run is stored and held back.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const run = await refitArchetypes(auth.tenantId, await body(req, Body));
  const naming = run.runId && run.stable ? await draftArchetypeNames(auth.tenantId, run.runId) : { drafted: 0, reason: "run held back; no names drafted" };
  return { run, naming };
}, { min: "analyst" });
