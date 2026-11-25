import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { pullFirstParty } from "@/server/firstparty/pull";

export const POST = tenantRoute(async ({ auth }) => {
  const r = await pullFirstParty(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "firstparty.pull", "windsor", r));
  return r;
}, { min: "analyst" });
