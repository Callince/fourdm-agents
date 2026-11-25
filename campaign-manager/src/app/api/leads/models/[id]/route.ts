import { tenantRoute } from "@/server/http";
import { deleteModel, getModel } from "@/server/leads";

/** Status + live progress while training; the full held-out results once finished. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => getModel(auth.tenantId, params.id));

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  await deleteModel(auth.tenantId, params.id);
  return { ok: true };
}, { min: "analyst" });
