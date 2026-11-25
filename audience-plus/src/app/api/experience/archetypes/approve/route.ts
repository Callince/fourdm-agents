import { tenantRoute, body } from "@/server/http";
import { z } from "zod";
import { approveArchetype } from "@/server/behaviour/archetypes";
import { notFound } from "@/server/http";

const Body = z.object({ runId: z.number().int(), label: z.number().int().min(0), name: z.string().min(1).max(60) });

/**
 * POST /api/experience/archetypes/approve — a strategist approves (or rewrites) the drafted name.
 * Only this path writes `name`, and the approving user is recorded: the spec asks for a human in
 * this loop, so we keep the evidence.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, Body);
  const ok = await approveArchetype(auth.tenantId, b.runId, b.label, b.name, auth.userId);
  if (!ok) throw notFound("Archetype");
  return { approved: true, ...b };
}, { min: "analyst" });
