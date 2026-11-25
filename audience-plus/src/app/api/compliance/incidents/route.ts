import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

export const POST = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, z.object({ title: z.string().trim().min(3).max(160), severity: z.enum(["low", "medium", "high", "critical"]), affected: z.number().int().min(0).optional(), drill: z.boolean().default(false) }));
  return tx([auth.tenantId], async (q) => {
    const row = await q.one<{ id: string }>(
      `insert into incidents (tenant_id, title, severity, affected_estimate, is_drill, timeline) values ($1,$2,$3,$4,$5,$6) returning id`,
      [auth.tenantId, input.title, input.severity, input.affected ?? null, input.drill, JSON.stringify([{ at: new Date().toISOString(), step: "detected", by: auth.email }])],
    );
    await audit(q, auth, auth.tenantId, input.drill ? "compliance.drill_start" : "compliance.incident_open", row!.id, input);
    return { id: row!.id };
  });
}, { min: "admin" });
