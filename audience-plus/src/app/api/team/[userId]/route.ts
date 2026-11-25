import { z } from "zod";
import { tenantRoute, body, bad, notFound } from "@/server/http";
import { sys, sysOne, tx } from "@/server/db";
import { audit } from "@/server/audit";

async function target(agencyId: string, userId: string) {
  const u = await sysOne<{ id: string; role: string; email: string }>(`select id, role, email from users where id::text = $1 and agency_id = $2`, [userId, agencyId]);
  if (!u) throw notFound("Team member");
  if (u.role === "agency_admin") throw bad("Agency admins have access to every brand", "Change their agency role instead.");
  return u;
}

export const PATCH = tenantRoute<{ userId: string }>(async ({ req, auth, params }) => {
  const { tenantRole } = await body(req, z.object({ tenantRole: z.enum(["admin", "analyst", "dealer_ops", "viewer"]) }));
  const u = await target(auth.agencyId, params.userId);
  await sys(`insert into user_tenants (user_id, tenant_id, role) values ($1,$2,$3) on conflict (user_id, tenant_id) do update set role = excluded.role`, [u.id, auth.tenantId, tenantRole]);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "team.role", u.email, { tenantRole }));
  return { ok: true };
}, { min: "admin" });

export const DELETE = tenantRoute<{ userId: string }>(async ({ auth, params }) => {
  const u = await target(auth.agencyId, params.userId);
  if (u.id === auth.userId) throw bad("You can't remove your own access");
  await sys(`delete from user_tenants where user_id = $1 and tenant_id = $2`, [u.id, auth.tenantId]);
  await sys(`update sessions set active_tenant_id = null where user_id = $1 and active_tenant_id = $2`, [u.id, auth.tenantId]);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "team.remove", u.email));
  return { ok: true };
}, { min: "admin" });
