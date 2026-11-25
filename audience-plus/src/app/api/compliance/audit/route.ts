import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";

export const GET = tenantRoute(async ({ auth }) => ({
  items: await tx([auth.tenantId], (q) => q.q(`select id::text, actor, action, target, detail, created_at from audit_log where tenant_id = $1 order by created_at desc limit 200`, [auth.tenantId])),
}), { min: "admin" });
