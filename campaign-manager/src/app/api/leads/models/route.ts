import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { startTraining } from "@/server/leads";

const Start = z.object({
  datasetId: z.string().uuid(),
  target: z.string().min(1).max(80),
  roles: z.record(z.string(), z.enum(["positive", "negative", "open"])),
  targetAccuracy: z.number().min(0.5).max(1).default(0.98),
  forceKeep: z.array(z.string().max(80)).max(100).default([]),
  exclude: z.array(z.string().max(80)).max(200).default([]),
});

/** Start training in the background → { modelId }. Poll GET /api/leads/models/<id>. */
export const POST = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Start);
  return startTraining(auth.tenantId, input.datasetId, { target: input.target, roles: input.roles, targetAccuracy: input.targetAccuracy, forceKeep: input.forceKeep, exclude: input.exclude });
}, { min: "analyst" });
