import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { runStudy, type StudyConfig } from "@/server/behaviour/science";

type P = { id: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/experience/studies/[id]/run — re-run a saved study on the current window. */
export const POST = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Study");
  const s = await tx([auth.tenantId], (q) => q.one<{ config: StudyConfig }>(`select config from bx_studies where tenant_id = $1 and id = $2`, [auth.tenantId, params.id]));
  if (!s) throw notFound("Study");
  await tx([auth.tenantId], (q) => q.q(`update bx_studies set status = 'running' where id = $1`, [params.id]));
  try {
    const result = await runStudy(auth.tenantId, s.config);
    await tx([auth.tenantId], (q) => q.q(`update bx_studies set result = $2, status = 'done', error = null, run_at = now() where id = $1`, [params.id, JSON.stringify(result)]));
    return { id: params.id, status: "done", result };
  } catch (e) {
    await tx([auth.tenantId], (q) => q.q(`update bx_studies set status = 'failed', error = $2, run_at = now() where id = $1`, [params.id, (e as Error).message.slice(0, 500)]));
    throw e;
  }
}, { min: "analyst" });
