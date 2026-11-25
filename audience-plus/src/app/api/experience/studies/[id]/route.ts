import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

type P = { id: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/experience/studies/[id] — config + full result. */
export const GET = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Study");
  const r = await tx([auth.tenantId], (q) =>
    q.one(`select id, name, config, status, error, result, created_at "createdAt", run_at "runAt" from bx_studies where tenant_id = $1 and id = $2`, [auth.tenantId, params.id]),
  );
  if (!r) throw notFound("Study");
  return r;
});

export const DELETE = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Study");
  return tx([auth.tenantId], async (q) => {
    const r = await q.one<{ name: string }>(`delete from bx_studies where tenant_id = $1 and id = $2 returning name`, [auth.tenantId, params.id]);
    if (!r) throw notFound("Study");
    await audit(q, auth, auth.tenantId, "experience.study_delete", params.id, { name: r.name });
    return { ok: true };
  });
}, { min: "analyst" });
