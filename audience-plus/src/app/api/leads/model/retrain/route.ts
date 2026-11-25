import { tenantRoute, unprocessable } from "@/server/http";
import { audit } from "@/server/audit";
import { tx } from "@/server/db";
import { retrainModel } from "@/server/leads/outcomes";

/** Re-fit the per-tenant scoring weights from every recorded DealOutcome. */
export const POST = tenantRoute(async ({ auth }) => {
  const r = await retrainModel(auth.tenantId, "manual");
  if (!r.trained) throw unprocessable(r.reason ?? "Not enough outcomes to train", "Record won/lost outcomes on closed leads; the default weights stay in use until then.");
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "leads.model_retrain", `v${r.version}`, { auc: r.metrics?.auc ?? null, trainedOn: r.outcomes }));
  return r;
}, { min: "analyst" });
