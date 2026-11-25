import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { rotateTenantKey } from "@/server/vault";
import { audit } from "@/server/audit";

export const POST = tenantRoute(async ({ auth }) =>
  tx([auth.tenantId], async (q) => {
    const r = await rotateTenantKey(q, auth.tenantId);
    await audit(q, auth, auth.tenantId, "vault.rotate", "data_key", r);
    return r;
  }), { min: "admin" });
