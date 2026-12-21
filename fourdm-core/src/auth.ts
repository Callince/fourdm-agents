import "server-only";
import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { SERVICE_HEADERS, appTenantFor, isServiceToken } from "./service";
import { SSO_COOKIE, corePersonFor, endSharedSession, endSharedSessionsOf, localKey, readSharedSession, ssoEnabled, startSharedSession } from "./sso";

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

export type AuthOptions = {
  /** Name of the session cookie, for example "qcomm_session". */
  cookie: string;
  /** Upper-case app prefix: <PREFIX>_INSECURE_COOKIES=1 allows the cookie over plain http. */
  envPrefix: string;
  /** The app's superuser queries (from createDb). */
  sys: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
  sysOne: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T | null>;
  /** This app's name in the Brand Record ("qcomm", "seo", …). Given, the app joins the one sign-in; left out, it keeps only its own. */
  app?: string;
  /** Leave out brands whose settings mark them as an internal workspace (Strategy Builder keeps one per agency). */
  hideWorkspaceTenants?: boolean;
};

/** Sessions for one app: its own cookie name, its own database. */
export function createAuth(opts: AuthOptions) {
  const SESSION_COOKIE = opts.cookie;
  const { sys, sysOne } = opts;
  const notWorkspace = (alias: string) => (opts.hideWorkspaceTenants ? ` and coalesce(${alias}settings->>'workspace', '') <> 'true'` : "");

  const sso = () => (opts.app && ssoEnabled() ? opts.app : null);
  const cookieOpts = (expires: Date) => ({
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && process.env[`${opts.envPrefix}_INSECURE_COOKIES`] !== "1",
    path: "/",
    expires,
    ...(process.env.DWF_COOKIE_DOMAIN ? { domain: process.env.DWF_COOKIE_DOMAIN } : {}),
  });
  let warned = 0;
  const ssoDown = (e: unknown) => {
    if (Date.now() - warned > 60_000) { warned = Date.now(); console.error(`[sso] the shared sign-in is unavailable, using this app's own: ${(e as Error).message}`); }
  };

  /** A person in the Brand Record gets the one shared session; returns false when they are not in it (or it is down). */
  async function createSharedSession(userId: string, activeTenantId: string | null): Promise<boolean> {
    const app = sso();
    if (!app) return false;
    try {
      const person = await corePersonFor(app, userId);
      if (!person) return false;
      const jar = await cookies();
      const had = jar.get(SSO_COOKIE)?.value;
      const current = had ? await readSharedSession(app, had) : null;
      let token = had, expires = current?.expires;
      if (!current || current.corePersonId !== person || !token || !expires) {
        if (had) await endSharedSession(app, had);
        ({ token, expires } = await startSharedSession(app, person));
        jar.set(SSO_COOKIE, token, cookieOpts(expires));
      }
      await sys(
        `insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1,$2,$3,$4)
         on conflict (token_hash) do update set user_id = excluded.user_id, active_tenant_id = excluded.active_tenant_id, expires_at = excluded.expires_at`,
        [localKey(token), userId, activeTenantId, expires.toISOString()]);
      // The app's own cookie is no longer needed: the shared one signs this person in.
      const own = jar.get(SESSION_COOKIE)?.value;
      if (own) { await sys(`delete from sessions where token_hash = $1`, [sha256(own)]); jar.delete(SESSION_COOKIE); }
      return true;
    } catch (e) {
      ssoDown(e);
      return false;
    }
  }

  async function createSession(userId: string, activeTenantId: string | null) {
    if (await createSharedSession(userId, activeTenantId)) return;
    const token = crypto.randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
    await sys(`insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1,$2,$3,$4)`, [
      sha256(token),
      userId,
      activeTenantId,
      expires.toISOString(),
    ]);
    const jar = await cookies();
    const { domain: _d, ...own } = cookieOpts(expires) as ReturnType<typeof cookieOpts> & { domain?: string };
    jar.set(SESSION_COOKIE, token, own);
  }

  async function destroySession() {
    const jar = await cookies();
    const t = jar.get(SESSION_COOKIE)?.value;
    if (t) await sys(`delete from sessions where token_hash = $1`, [sha256(t)]);
    jar.delete(SESSION_COOKIE);
    // Signing out ends the one shared session, so every app signs this person out.
    const shared = jar.get(SSO_COOKIE)?.value;
    if (shared) {
      await sys(`delete from sessions where token_hash = $1`, [localKey(shared)]);
      const app = sso();
      if (app) {
        try { await endSharedSession(app, shared); } catch (e) { ssoDown(e); }
        jar.set(SSO_COOKIE, "", cookieOpts(new Date(0)));
      }
    }
  }

  /** End every session of one account, here and in the shared sign-in (after a password reset). */
  async function destroyAllSessions(userId: string) {
    await sys(`delete from sessions where user_id = $1`, [userId]);
    const app = sso();
    if (app) { try { await endSharedSessionsOf(app, userId); } catch (e) { ssoDown(e); } }
  }

  /** The key of this request's session row in the app's own store: its own cookie first, else the shared one. */
  async function sessionKey(): Promise<string | null> {
    const jar = await cookies();
    const own = jar.get(SESSION_COOKIE)?.value;
    if (own && (await sysOne(`select 1 as ok from sessions where token_hash = $1 and expires_at > now()`, [sha256(own)]))) return sha256(own);
    const app = sso();
    const shared = app ? jar.get(SSO_COOKIE)?.value : undefined;
    if (!app || !shared) return null;
    let s: Awaited<ReturnType<typeof readSharedSession>>;
    try { s = await readSharedSession(app, shared); } catch (e) { ssoDown(e); return null; }
    const key = localKey(shared);
    if (!s?.appUserId) {
      // Ended elsewhere, or this person has no account in this app.
      await sys(`delete from sessions where token_hash = $1`, [key]);
      return null;
    }
    // The person's account must still exist here; the row keeps which brand they are working on.
    const ok = await sysOne(
      `insert into sessions (token_hash, user_id, active_tenant_id, expires_at) select $1, u.id, null, $3 from users u where u.id = $2
       on conflict (token_hash) do update set user_id = excluded.user_id, expires_at = excluded.expires_at,
         active_tenant_id = case when sessions.user_id = excluded.user_id then sessions.active_tenant_id else null end
       returning 1 as ok`, [key, s.appUserId, s.expires.toISOString()]);
    return ok ? key : null;
  }

  /** Tenants a user is authorized for. Agency admins see every brand in their agency. */
  async function authorizedTenants(userId: string, agencyId: string, role: AgencyRole) {
    const rows =
      role === "agency_admin"
        ? await sys<{ id: string; name: string; slug: string; is_demo: boolean; setup_step: number }>(
            `select id, name, slug, is_demo, setup_step from tenants where agency_id = $1${notWorkspace("")} order by is_demo, name`,
            [agencyId],
          )
        : await sys<{ id: string; name: string; slug: string; is_demo: boolean; setup_step: number; role: TenantRole }>(
            `select t.id, t.name, t.slug, t.is_demo, t.setup_step, ut.role from user_tenants ut
             join tenants t on t.id = ut.tenant_id where ut.user_id = $1 and t.agency_id = $2${notWorkspace("t.")} order by t.is_demo, t.name`,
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

  /**
   * A request from the factory (see ./service): acts as the named person's own account here, on the one brand the
   * request names. undefined: not a service request. null: a service request that is refused.
   */
  async function serviceAuth(): Promise<Auth | null | undefined> {
    if (!opts.app) return undefined;
    const h = await headers();
    const given = h.get(SERVICE_HEADERS.token);
    if (given == null) return undefined;
    if (!isServiceToken(given)) return null;
    const email = (h.get(SERVICE_HEADERS.user) ?? "").trim().toLowerCase();
    if (!email) return null;
    const u = await sysOne<{ id: string; agency_id: string; email: string; name: string; role: AgencyRole }>(`select id, agency_id, email, name, role from users where lower(email) = $1`, [email]);
    if (!u) return null;
    const tenants = await authorizedTenants(u.id, u.agency_id, u.role);
    const brand = h.get(SERVICE_HEADERS.brand);
    // The brand must be one this person may act on here. No brand named, or one they cannot reach: no brand at all —
    // never a fall-back to some other brand.
    // The brand is named by its Brand Record id; the app's own id for it is the fall-back when the two are not linked yet.
    const tenantId = (brand ? await appTenantFor(opts.app, brand).catch(() => null) : null) ?? (brand ? h.get(SERVICE_HEADERS.tenant) : null);
    const active = tenantId ? tenants.find((t) => t.id === tenantId) ?? null : null;
    return { userId: u.id, agencyId: u.agency_id, email: u.email, name: u.name, role: u.role, tenants, tenantIds: tenants.map((t) => t.id), tenantId: active?.id ?? null, tenantRole: active?.role ?? null };
  }

  async function getAuth(): Promise<Auth | null> {
    const service = await serviceAuth();
    if (service !== undefined) return service;
    const key = await sessionKey();
    if (!key) return null;
    const s = await sysOne<{
      user_id: string; active_tenant_id: string | null; agency_id: string; email: string; name: string; role: AgencyRole;
    }>(
      `select s.user_id, s.active_tenant_id, u.agency_id, u.email, u.name, u.role
         from sessions s join users u on u.id = s.user_id
        where s.token_hash = $1 and s.expires_at > now()`,
      [key],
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

  async function setActiveTenant(tenantId: string) {
    const key = await sessionKey();
    if (!key) return;
    await sys(`update sessions set active_tenant_id = $1 where token_hash = $2`, [tenantId, key]);
  }

  return { SESSION_COOKIE, createSession, destroySession, destroyAllSessions, authorizedTenants, getAuth, setActiveTenant };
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
