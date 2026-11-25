import { tenantRoute, notFound } from "@/server/http";
import { removeConnection } from "@/server/oauth";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const r = await removeConnection(auth.tenantId, params.id);
  if (!r.length) throw notFound("Connection");
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "oauth.disconnect", params.id));
  return { ok: true };
}, { min: "admin" });
