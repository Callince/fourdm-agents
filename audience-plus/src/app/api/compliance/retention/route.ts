import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { RETENTION_CATEGORIES } from "@/server/compliance";

export const PUT = tenantRoute(async ({ req, auth }) => {
  const { policies } = await body(req, z.object({ policies: z.array(z.object({ data_category: z.enum(RETENTION_CATEGORIES.map((c) => c.key) as [string, ...string[]]), days: z.number().int().min(7, "Minimum 7 days").max(3650, "Maximum 10 years") })) }));
  await tx([auth.tenantId], async (q) => {
    for (const p of policies)
      await q.q(`insert into retention_policies (tenant_id, data_category, days) values ($1,$2,$3) on conflict (tenant_id, data_category) do update set days = excluded.days`, [auth.tenantId, p.data_category, p.days]);
    await audit(q, auth, auth.tenantId, "compliance.retention", "policies", { policies });
  });
  return { ok: true };
}, { min: "admin" });
