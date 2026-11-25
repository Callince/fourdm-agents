import { tenantRoute } from "@/server/http";
import { pullAdPerformance } from "@/server/windsor";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

export const POST = tenantRoute(async ({ auth }) => {
  const r = await pullAdPerformance(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "ads.windsor.pull", "windsor", r));
  return r;
}, { min: "analyst" });
