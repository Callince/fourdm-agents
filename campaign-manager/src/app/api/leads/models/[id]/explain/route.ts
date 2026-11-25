import { tenantRoute } from "@/server/http";
import { explainModel } from "@/server/leads";

export const maxDuration = 120;

/** Optional plain-language reading of the measured results. { explanation: null } when no model key is configured. */
export const POST = tenantRoute<{ id: string }>(async ({ auth, params }) => ({ explanation: await explainModel(auth.tenantId, params.id) }), { min: "analyst" });
