import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { runRetention } from "@/server/compliance";

export const POST = tenantRoute(async ({ auth }) => {
  const r = await runRetention(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "compliance.purge_manual", "retention", r));
  return { purged: r };
}, { min: "admin" });
