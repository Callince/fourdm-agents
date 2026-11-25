import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { testCredential } from "@/server/checks";

export const POST = tenantRoute<{ kind: string }>(async ({ auth, params }) => {
  const r = await testCredential(auth.tenantId, params.kind);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "credential.test", params.kind, { ok: r.ok }));
  return r;
}, { min: "admin" });
