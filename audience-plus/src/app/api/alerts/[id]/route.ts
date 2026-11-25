import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";

/** Resolve (dismiss) a stored alert. */
export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const r = await tx([auth.tenantId], (q) => q.q(`update alerts set resolved_at = now() where tenant_id = $1 and id::text = $2 and resolved_at is null returning id`, [auth.tenantId, params.id]));
  if (!r.length) throw notFound("Alert");
  return { ok: true };
}, { min: "analyst" });
