import crypto from "node:crypto";
import { z } from "zod";
import { tenantRoute, body, forbidden, conflict } from "@/server/http";
import { sys, sysOne, tx } from "@/server/db";
import { sha256 } from "@/server/auth";
import { audit } from "@/server/audit";

export const GET = tenantRoute(async ({ auth }) => {
  const users = await sys<{ id: string; name: string; email: string; role: string; last_login_at: string | null; tenant_role: string | null }>(
    `select u.id, u.name, u.email, u.role, u.last_login_at,
            case when u.role = 'agency_admin' then 'admin' else ut.role end tenant_role
       from users u left join user_tenants ut on ut.user_id = u.id and ut.tenant_id = $2
      where u.agency_id = $1 and (u.role = 'agency_admin' or ut.tenant_id is not null)
      order by u.role, u.name`,
    [auth.agencyId, auth.tenantId],
  );
  const invites = await sys(
    `select id, email, role, tenant_role, created_at from invites where agency_id = $1 and accepted_at is null and $2 = any(tenant_ids) order by created_at desc`,
    [auth.agencyId, auth.tenantId],
  );
  return { users, invites, me: auth.userId, canManage: auth.role === "agency_admin" || auth.tenantRole === "admin" };
});

const Invite = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  role: z.enum(["agency_member", "client_user", "agency_admin"]),
  tenantRole: z.enum(["admin", "analyst", "dealer_ops", "viewer"]),
});

export const POST = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Invite);
  if (input.role === "agency_admin" && auth.role !== "agency_admin") throw forbidden("Only an agency admin can invite another agency admin");
  if (await sysOne(`select 1 from users where email = $1`, [input.email])) throw conflict("That person already has an account", "Grant them access to this brand from the list instead.");
  const token = crypto.randomBytes(24).toString("base64url");
  await sys(
    `insert into invites (agency_id, email, role, tenant_role, tenant_ids, token_hash, invited_by) values ($1,$2,$3,$4,$5,$6,$7)`,
    [auth.agencyId, input.email, input.role, input.tenantRole, [auth.tenantId], sha256(token), auth.userId],
  );
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "team.invite", input.email, { role: input.role, tenantRole: input.tenantRole }));
  const origin = req.headers.get("origin") || req.nextUrl.origin;
  return { link: `${origin}/invite/${token}`, expiresInDays: 7 };
}, { min: "admin" });
