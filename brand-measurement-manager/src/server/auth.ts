import "server-only";
import { headers } from "next/headers";
import { createAuth, sha256, type AgencyRole, type Auth } from "@fourdm/core/auth";
import { SERVICE_HEADERS } from "@fourdm/core/service";
import { clientAuth, portalToken } from "./portal";
import { sys, sysOne } from "./db";

// Sign-in and sessions are shared code (@fourdm/core, ../fourdm-core), set up here with this app's cookie name.
export type { AgencyRole, TenantRole, Auth } from "@fourdm/core/auth";
export { hashPassword, verifyPassword, sha256, loginThrottle, loginFailed, loginOk } from "@fourdm/core/auth";

const core = createAuth({ app: "brand-measurement", cookie: "bmm_session", envPrefix: "BMM", sys, sysOne });
export const { SESSION_COOKIE, createSession, destroySession, destroyAllSessions, authorizedTenants } = core;

/**
 * Behind the Apps Dashboard (BMM_GATEWAY=1, set by docker/k8s-gen.sh) the dashboard signs people in. Its gateway puts
 * the person's email in x-forwarded-user, and "1" in x-forwarded-admin for its admins, on every request, overwriting
 * whatever a browser sent. Dashboard admins are this app's agency admins and see every brand. Anyone else sees only the
 * brands an admin allotted them in the dashboard's Admin page (kept here, in user_tenants); with none, no app at all.
 * Password sign-in is refused in this mode.
 */
// ponytail: trusts any process that can reach 127.0.0.1:<port> on the droplet, as the gateway's own design does; a
// shared secret header from the gateway if that ever needs closing.
export const gatewayMode = () => process.env.BMM_GATEWAY === "1";

export type GatewayPerson = { email: string; isAdmin: boolean };

export async function gatewayPerson(): Promise<GatewayPerson | null> {
  if (!gatewayMode()) return null;
  const h = await headers();
  const email = (h.get("x-forwarded-user") ?? "").trim().toLowerCase();
  return email ? { email, isAdmin: h.get("x-forwarded-admin") === "1" } : null;
}

type UserRow = { id: string; agency_id: string; email: string; name: string; role: AgencyRole; from_dashboard: boolean };
const USER = "id, agency_id, email, name, role, password_hash = '!' as from_dashboard";
// A gateway person has no cookie of this app: the brand they are working on is kept in a sessions row of their own.
const brandKey = (userId: string) => sha256(`gateway|${userId}`);
// Accounts made from the dashboard have no password: verifyPassword never accepts '!'.
const NO_PASSWORD = "!";

/**
 * The dashboard's person as this app's account, or null when they have none here. A dashboard admin is an agency admin
 * here. Losing dashboard admin demotes only an account the dashboard made: one set up here with a password (first-run
 * setup) keeps the role it has.
 */
async function gatewayUser(p: GatewayPerson): Promise<UserRow | null> {
  let u = await sysOne<UserRow>(`select ${USER} from users where lower(email) = $1`, [p.email]);
  if (u?.role === "client_user") return null; // a portal client (./portal) is nobody in the main app
  if (!u && p.isAdmin) {
    const a = await sysOne<{ id: string }>(`select id from agencies order by created_at limit 1`);
    if (!a) return null; // first-run setup has not happened yet
    u = await sysOne<UserRow>(
      `insert into users (agency_id, email, name, password_hash, role) values ($1, $2, $3, $4, 'agency_admin')
       on conflict (email) do update set email = excluded.email returning ${USER}`,
      [a.id, p.email, p.email.split("@")[0], NO_PASSWORD],
    );
  }
  if (!u) return null;
  const role: AgencyRole = p.isAdmin ? "agency_admin" : u.role === "agency_admin" && u.from_dashboard ? "agency_member" : u.role;
  return role === u.role ? u : sysOne<UserRow>(`update users set role = $2 where id = $1 returning ${USER}`, [u.id, role]);
}

/** Who a gateway person is here; null sends them to the login page, which then says to ask an admin for a brand. */
export async function gatewayAuth(p: GatewayPerson): Promise<Auth | null> {
  const u = await gatewayUser(p);
  if (!u) return null;
  const tenants = await core.authorizedTenants(u.id, u.agency_id, u.role);
  if (u.role !== "agency_admin" && !tenants.length) return null;
  const s = await sysOne<{ active_tenant_id: string | null }>(`select active_tenant_id from sessions where token_hash = $1`, [brandKey(u.id)]);
  const active = tenants.find((t) => t.id === s?.active_tenant_id) ?? tenants[0] ?? null;
  return {
    userId: u.id, agencyId: u.agency_id, email: u.email, name: u.name, role: u.role,
    tenants, tenantIds: tenants.map((t) => t.id), tenantId: active?.id ?? null, tenantRole: active?.role ?? null,
  };
}

/**
 * Who is asking: staff first (the dashboard's person behind the gateway, else this app's own session or a service
 * call), then a client signed in at /portal (./portal clientAuth). A person the dashboard names is never a client.
 */
export async function getAuth(): Promise<Auth | null> {
  const p = await gatewayPerson();
  if (p) return gatewayAuth(p);
  // Behind the dashboard a request without a person is the factory's service call, a client, or nobody. Cookie
  // sessions are never read there, so no crafted cookie that happens to match a sessions row (the rows keyed
  // sha256('gateway|'+id), say) signs anyone in.
  const staff = gatewayMode() && (await headers()).get(SERVICE_HEADERS.token) == null ? null : await core.getAuth();
  if (staff && staff.role !== "client_user") return staff;
  return clientAuth(await portalToken());
}

export async function setActiveTenant(tenantId: string) {
  const p = await gatewayPerson();
  if (!p) return core.setActiveTenant(tenantId);
  const u = await sysOne<{ id: string }>(`select id from users where lower(email) = $1`, [p.email]);
  if (!u) return;
  await sys(
    `insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1, $2, $3, 'infinity')
     on conflict (token_hash) do update set active_tenant_id = excluded.active_tenant_id`,
    [brandKey(u.id), u.id, tenantId],
  );
}

/**
 * Gives a person one brand, or takes it away. Giving one makes their account here (no password) when they have none.
 * False, and nothing changed, when the email is a client login (those are managed on the Clients page, ./portal).
 */
export async function allotBrand(agencyId: string, b: { email: string; name?: string; brandId: string; allowed: boolean }) {
  if ((await sysOne<{ role: AgencyRole }>(`select role from users where lower(email) = $1`, [b.email]))?.role === "client_user") return false;
  if (!b.allowed) {
    await sys(`delete from user_tenants where tenant_id = $2 and user_id = (select id from users where lower(email) = $1)`, [b.email, b.brandId]);
    return true;
  }
  const u = (await sysOne<{ id: string }>(
    `insert into users (agency_id, email, name, password_hash, role) values ($1, $2, $3, $4, 'agency_member')
     on conflict (email) do update set email = excluded.email returning id`,
    [agencyId, b.email, b.name || b.email.split("@")[0], NO_PASSWORD],
  ))!;
  await sys(`insert into user_tenants (user_id, tenant_id) values ($1, $2) on conflict do nothing`, [u.id, b.brandId]);
  return true;
}

/** Every person's allotted brands, for the dashboard's Admin page. */
export const allotments = (agencyId: string) =>
  sys<{ email: string; role: AgencyRole; brand_ids: string[] }>(
    `select u.email, u.role, coalesce(array_agg(ut.tenant_id::text) filter (where ut.tenant_id is not null), '{}') as brand_ids
       from users u left join user_tenants ut on ut.user_id = u.id where u.agency_id = $1 and u.role <> 'client_user'
      group by u.email, u.role order by u.email`,
    [agencyId],
  );
