import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { PatchSegmentZ } from "@/server/segments/schemas";
import { getSegment, updateSegment, deleteSegment } from "@/server/segments/service";

type P = { id: string };

export const GET = tenantRoute<P>(async ({ auth, params }) => getSegment(auth.tenantId, params.id));

export const PATCH = tenantRoute<P>(
  async ({ auth, req, params }) => {
    const patch = await body(req, PatchSegmentZ);
    const r = await updateSegment(auth.tenantId, params.id, patch);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "segments.update", params.id, { fields: Object.keys(patch) }));
    return r;
  },
  { min: "analyst" },
);

export const DELETE = tenantRoute<P>(
  async ({ auth, params }) => {
    const r = await deleteSegment(auth.tenantId, params.id);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "segments.delete", params.id, { name: r.name }));
    return r;
  },
  { min: "analyst" },
);
