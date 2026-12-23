import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { sys, sysOne, sysTx } from "./db";
import { authorizedTenants, hashPassword, sha256, verifyPassword, type Auth } from "./auth";
import { ApiError, bad, conflict, notFound } from "./http";
import type { Campaign } from "./campaigns";

/**
 * The client portal (/portal). A client is a users row with role client_user and a "viewer" user_tenants row per brand
 * an admin ticked. Clients sign in here only, with their own cookie; their session rows are keyed 'portal:'+sha256(token),
 * which no sha256 the main app's cookie lookup computes can equal. In the main app getAuth (./auth) makes a client of
 * this session (clientAuth) only when no staff identity came with the request, and the route wrappers (./http) let a
 * client do only what clientMay allows: read the pages meant for them. Dashboard headers and main-app cookies never
 * make anyone a client.
 */
export const PORTAL_COOKIE = "bmm_portal";
const DAYS = 14;
const key = (token: string) => `portal:${sha256(token)}`;
const isId = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

export const ClientInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Enter the client's name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(10, "Use at least 10 characters").max(200).optional(),
  brandIds: z.array(z.string().uuid()).max(500),
});

export type ClientRow = { id: string; name: string; email: string; brand_ids: string[]; last_login_at: string | null };

export const listClients = (agencyId: string) =>
  sys<ClientRow>(
    `select u.id, u.name, u.email, u.last_login_at,
            coalesce(array_agg(ut.tenant_id::text) filter (where ut.tenant_id is not null), '{}') as brand_ids
       from users u left join user_tenants ut on ut.user_id = u.id
      where u.agency_id = $1 and u.role = 'client_user' group by u.id order by lower(u.name)`,
    [agencyId],
  );

/** Adds a client (a password is required) or edits one. Their brands become exactly brandIds. A new password signs them out. */
export async function saveClient(agencyId: string, raw: z.input<typeof ClientInput>): Promise<{ id: string }> {
  const c = ClientInput.parse(raw);
  if (!c.id && !c.password) throw bad("A new client needs a password", "Set one here and give it to the client yourself.");
  if (c.id && !(await sysOne(`select 1 as ok from users where id = $1 and agency_id = $2 and role = 'client_user'`, [c.id, agencyId])))
    throw notFound("Client");
  const brands = [...new Set(c.brandIds)];
  const ours = brands.length ? await sys(`select id from tenants where agency_id = $1 and id = any($2::uuid[])`, [agencyId, brands]) : [];
  if (ours.length !== brands.length) throw bad("One of those brands is not in this agency");
  const taken = await sysOne<{ id: string }>(`select id from users where lower(email) = $1`, [c.email]);
  if (taken && taken.id !== c.id) throw conflict("Another account already uses that email", "Each client needs an email of their own.");
  return sysTx(async (q) => {
    const pw = c.password ? hashPassword(c.password) : null;
    const u = c.id
      ? (await q.one<{ id: string }>(`update users set name = $2, email = $3, password_hash = coalesce($4, password_hash) where id = $1 returning id`, [c.id, c.name, c.email, pw]))!
      : (await q.one<{ id: string }>(`insert into users (agency_id, email, name, password_hash, role) values ($1, $2, $3, $4, 'client_user') returning id`, [agencyId, c.email, c.name, pw]))!;
    if (c.id && pw) await q.q(`delete from sessions where user_id = $1`, [u.id]);
    await q.q(`delete from user_tenants where user_id = $1`, [u.id]);
    if (brands.length) await q.q(`insert into user_tenants (user_id, tenant_id, role) select $1, unnest($2::uuid[]), 'viewer'`, [u.id, brands]);
    return { id: u.id };
  });
}

/** Deletes a client of this agency (their sessions and brand ticks go with the account). False when there is no such client. */
export async function deleteClient(agencyId: string, id: string) {
  if (!isId(id)) return false;
  return (await sys(`delete from users where id = $1 and agency_id = $2 and role = 'client_user' returning id`, [id, agencyId])).length > 0;
}

let dummy: string | null = null;
const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString("hex")));

/** A new portal session token for a client's email and password; null when they don't match a client. */
export async function portalSignIn(email: string, password: string): Promise<string | null> {
  const u = await sysOne<{ id: string; password_hash: string }>(
    `select id, password_hash from users where lower(email) = $1 and role = 'client_user'`, [email.trim().toLowerCase()]);
  if (!u) { verifyPassword(password, dummyHash()); return null; } // the same work either way: timing does not tell which emails are clients
  if (!verifyPassword(password, u.password_hash)) return null;
  const token = crypto.randomBytes(32).toString("base64url");
  await sys(`insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1, $2, null, $3)`,
    [key(token), u.id, new Date(Date.now() + DAYS * 864e5).toISOString()]);
  await sys(`update users set last_login_at = now() where id = $1`, [u.id]);
  return token;
}

export type PortalClient = { id: string; name: string; email: string; brands: { id: string; name: string }[] };

/** The client behind a portal token, with the brands ticked for them now; null for no, ended or expired session. */
export async function portalClient(token: string | null | undefined): Promise<PortalClient | null> {
  if (!token) return null;
  const u = await sysOne<{ id: string; name: string; email: string; agency_id: string }>(
    `select u.id, u.name, u.email, u.agency_id from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and u.role = 'client_user'`, [key(token)]);
  if (!u) return null;
  const brands = await sys<{ id: string; name: string }>(
    `select t.id, t.name from user_tenants ut join tenants t on t.id = ut.tenant_id where ut.user_id = $1 and t.agency_id = $2 order by t.name`,
    [u.id, u.agency_id]);
  return { id: u.id, name: u.name, email: u.email, brands };
}

/** The signed-in client of this request, or a 401. */
export async function requireClient(): Promise<PortalClient> {
  const c = await portalClient(await portalToken());
  if (!c) throw new ApiError(401, "unauthenticated", "Please sign in", "Your session ended, or you were signed out.");
  return c;
}

/**
 * A client as the main app sees them: their ticked brands, each as a viewer, and the one they last opened (kept on the
 * portal session row), falling back to a ticked one when that brand was unticked. Null for no, ended or expired session.
 */
export async function clientAuth(token: string | null | undefined): Promise<Auth | null> {
  if (!token) return null;
  const u = await sysOne<{ id: string; name: string; email: string; agency_id: string; open: string | null }>(
    `select u.id, u.name, u.email, u.agency_id, s.active_tenant_id as open from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and u.role = 'client_user'`, [key(token)]);
  if (!u) return null;
  const tenants = (await authorizedTenants(u.id, u.agency_id, "client_user")).map((t) => ({ ...t, role: "viewer" as const }));
  const open = tenants.find((t) => t.id === u.open) ?? tenants[0] ?? null;
  return {
    userId: u.id, agencyId: u.agency_id, email: u.email, name: u.name, role: "client_user",
    tenants, tenantIds: tenants.map((t) => t.id), tenantId: open?.id ?? null, tenantRole: open ? "viewer" : null,
  };
}

/** Opens one of the client's ticked brands for this session; any other brand is ignored. */
export async function portalSetBrand(token: string, tenantId: string) {
  if (!isId(tenantId)) return;
  await sys(
    `update sessions s set active_tenant_id = $2 where s.token_hash = $1 and exists (
       select 1 from user_tenants ut join tenants t on t.id = ut.tenant_id join users u on u.id = ut.user_id
        where ut.user_id = s.user_id and ut.tenant_id = $2 and t.agency_id = u.agency_id)`,
    [key(token), tenantId]);
}

// What a client gets of any answer: no server error text (a failed module's or job's `error` becomes "Not available
// yet"), and no run logs or traces, wherever they sit in it. A run's `log` comes back empty rather than missing: the
// pages list it (job.log.map) and would break. Files pass as they are.
const HIDDEN = new Set(["stderr", "stack", "trace"]);
export function forClient<T>(out: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object" || v instanceof Date || v instanceof Response) return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !HIDDEN.has(k))
      .map(([k, x]) => [k, k === "log" ? [] : k === "error" && typeof x === "string" ? "Not available yet" : walk(x)]));
  };
  return walk(out) as T;
}

/** A brief as a client sees it: without the agency's own working notes, cost caps and run state. */
const INTERNAL = new Set(["audit_question", "naming_hint", "next_campaign", "cost_cap_usd", "depth", "run_state", "last_run"]);
export const clientCampaign = (c: Campaign) => Object.fromEntries(Object.entries(c).filter(([k]) => !INTERNAL.has(k)));

// What a client may do in the main app, deny by default: read the pages meant for them (see the menu in
// components/shell/nav.ts), switch between their brands, and one sum that stores nothing. Never a recompute (fresh).
const CLIENT_READS = /^\/api\/(?:overview|me|campaigns|tenants|measure\/[a-z0-9/_-]+|exports\/[0-9a-f-]{36})$/i;
const CLIENT_POSTS = new Set(["/api/me/tenant", "/api/measure/perf/significance"]);
export function clientMay(method: string, pathname: string, search: URLSearchParams) {
  if (search.has("fresh")) return false;
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return CLIENT_READS.test(pathname);
  return m === "POST" && CLIENT_POSTS.has(pathname);
}

export const portalSignOut = (token: string) => sys(`delete from sessions where token_hash = $1`, [key(token)]);

const cookieOpts = (expires: Date) => ({
  httpOnly: true, sameSite: "lax" as const, path: "/", expires,
  secure: process.env.NODE_ENV === "production" && process.env.BMM_INSECURE_COOKIES !== "1",
});
export async function setPortalCookie(token: string) {
  (await cookies()).set(PORTAL_COOKIE, token, cookieOpts(new Date(Date.now() + DAYS * 864e5)));
}
export async function portalToken() {
  return (await cookies()).get(PORTAL_COOKIE)?.value ?? null;
}
export async function clearPortalCookie() {
  (await cookies()).set(PORTAL_COOKIE, "", cookieOpts(new Date(0)));
}
