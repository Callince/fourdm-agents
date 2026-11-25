import { tenantRoute, notFound } from "@/server/http";
import { sys, tx } from "@/server/db";
import { audit } from "@/server/audit";

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const r = await sys(`delete from invites where id::text = $1 and agency_id = $2 and accepted_at is null returning email`, [params.id, auth.agencyId]);
  if (!r.length) throw notFound("Invite");
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "team.invite_revoke", String((r[0] as { email: string }).email)));
  return { ok: true };
}, { min: "admin" });
