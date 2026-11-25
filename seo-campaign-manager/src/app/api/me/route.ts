import { authed } from "@/server/http";
import { sysOne } from "@/server/db";
import { demoSeedStatus } from "@/server/demo";

export const GET = authed(async ({ auth }) => {
  const tenant = auth.tenantId ? await sysOne(`select id, name, slug, domain, is_demo, setup_step, settings from tenants where id = $1`, [auth.tenantId]) : null;
  return { user: { id: auth.userId, email: auth.email, name: auth.name, role: auth.role }, tenants: auth.tenants, tenant, tenantRole: auth.tenantRole, demo: demoSeedStatus(auth.agencyId) };
});
