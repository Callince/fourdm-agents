import { tenantRoute, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { demoBehaviourStatus, startDemoBehaviour } from "@/server/behaviour/demo";

async function requireDemo(tenantId: string) {
  const t = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]));
  if (!t?.is_demo) throw bad("Synthetic behaviour is only for the demo brand", "Real brands collect behaviour through the SDK once Experience analytics is on.");
}

/** GET /api/experience/demo — status of the synthetic-behaviour job for the demo brand. */
export const GET = tenantRoute(async ({ auth }) => ({ job: demoBehaviourStatus(auth.tenantId) }));

/** POST /api/experience/demo — start generating SYNTHETIC behaviour for the demo brand (background job). */
export const POST = tenantRoute(async ({ auth }) => {
  await requireDemo(auth.tenantId);
  const job = startDemoBehaviour(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "experience.demo_seed", "experience", { startedAt: job.startedAt }));
  return { job };
}, { min: "admin" });
