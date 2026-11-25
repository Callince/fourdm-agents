import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { sys, sysOne } from "./db";

export const SESSION_COOKIE = "sb_session";
const SESSION_DAYS = 14;

export type AgencyRole = "agency_admin" | "agency_member" | "client_user";
export type TenantRole = "admin" | "analyst" | "dealer_ops" | "viewer";

export type Auth = {
  userId: string;
  agencyId: string;
  email: string;
  name: string;
  role: AgencyRole;
  /** Every tenant this user may act on — the explicit authorized list RLS checks. */
  tenants: { id: string; name: string; slug: string; role: TenantRole; isDemo: boolean; setupStep: number }[];
  tenantIds: string[];
  tenantId: string | null;
  tenantRole: TenantRole | null;
};

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export function verifyPassword(pw: string, stored: string) {
  const [alg, s, k] = stored.split("$");
  if (alg !== "scrypt" || !s || !k) return false;
  const key = crypto.scryptSync(pw, Buffer.from(s, "base64"), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(k, "base64");
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export async function createSession(userId: string, activeTenantId: string | null) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await sys(`insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1,$2,$3,$4)`, [
    sha256(token),
    userId,
    activeTenantId,
    expires.toISOString(),
  ]);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && process.env.SB_INSECURE_COOKIES !== "1",
    path: "/",
    expires,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const t = jar.get(SESSION_COOKIE)?.value;
  if (t) await sys(`delete from sessions where token_hash = $1`, [sha256(t)]);
  jar.delete(SESSION_COOKIE);
}

/** Tenants a user is authorized for. Agency admins see every brand in their agency. */
export async function authorizedTenants(userId: string, agencyId: string, role: AgencyRole) {
  const rows =
    role === "agency_admin"
      ? await sys<{ id: string; name: string; slug: string; is_demo: boolean; setup_step: number }>(
          `select id, name, slug, is_demo, setup_step from tenants where agency_id = $1 and coalesce(settings->>'workspace', '') <> 'true' order by is_demo, name`,
          [agencyId],
        )
      : await sys<{ id: string; name: string; slug: string; is_demo: boolean; setup_step: number; role: TenantRole }>(
          `select t.id, t.name, t.slug, t.is_demo, t.setup_step, ut.role from user_tenants ut
           join tenants t on t.id = ut.tenant_id where ut.user_id = $1 and t.agency_id = $2 and coalesce(t.settings->>'workspace', '') <> 'true' order by t.is_demo, t.name`,
          [userId, agencyId],
        );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    isDemo: r.is_demo,
    setupStep: r.setup_step,
    role: ((r as { role?: TenantRole }).role ?? "admin") as TenantRole,
  }));
}

export async function getAuth(): Promise<Auth | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const s = await sysOne<{
    user_id: string; active_tenant_id: string | null; agency_id: string; email: string; name: string; role: AgencyRole;
  }>(
    `select s.user_id, s.active_tenant_id, u.agency_id, u.email, u.name, u.role
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [sha256(token)],
  );
  if (!s) return null;
  const tenants = await authorizedTenants(s.user_id, s.agency_id, s.role);
  const active = tenants.find((t) => t.id === s.active_tenant_id) ?? tenants[0] ?? null;
  return {
    userId: s.user_id,
    agencyId: s.agency_id,
    email: s.email,
    name: s.name,
    role: s.role,
    tenants,
    tenantIds: tenants.map((t) => t.id),
    tenantId: active?.id ?? null,
    tenantRole: active?.role ?? null,
  };
}

export async function setActiveTenant(tenantId: string) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return;
  await sys(`update sessions set active_tenant_id = $1 where token_hash = $2`, [tenantId, sha256(token)]);
}

// Login throttling: 8 failures per email+ip per 15 minutes.
const fails = new Map<string, { n: number; until: number }>();
export function loginThrottle(key: string) {
  const f = fails.get(key);
  if (f && f.until > Date.now() && f.n >= 8) return Math.ceil((f.until - Date.now()) / 60000);
  return 0;
}
export function loginFailed(key: string) {
  const f = fails.get(key);
  if (!f || f.until < Date.now()) fails.set(key, { n: 1, until: Date.now() + 15 * 60000 });
  else f.n++;
}
export function loginOk(key: string) {
  fails.delete(key);
}
