import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { PatchSyncZ } from "@/server/segments/schemas";
import { updateDestination, deleteDestination } from "@/server/adsync/destinations";

type P = { id: string };

export const PATCH = tenantRoute<P>(
  async ({ auth, req, params }) => {
    const patch = await body(req, PatchSyncZ);
    const r = await updateDestination(auth.tenantId, params.id, patch);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sync.update", params.id, patch));
    return r;
  },
  { min: "analyst" },
);

export const DELETE = tenantRoute<P>(
  async ({ auth, params }) => {
    const r = await deleteDestination(auth.tenantId, params.id);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sync.disconnect", params.id, {}));
    return r;
  },
  { min: "analyst" },
);
