import { tenantRoute } from "@/server/http";
import { activateModel } from "@/server/leads";

/** Make this the model that qualifies new leads. */
export const POST = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  await activateModel(auth.tenantId, params.id);
  return { ok: true };
}, { min: "analyst" });
