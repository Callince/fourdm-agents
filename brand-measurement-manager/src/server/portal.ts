import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { sys, sysOne, sysTx } from "./db";
import { hashPassword, sha256, verifyPassword } from "./auth";
import { ApiError, bad, conflict, notFound } from "./http";
import { currencyOf, type Campaign } from "./campaigns";

/**
 * The client portal (/portal). A client is a users row with role client_user and a "viewer" user_tenants row per brand
 * an admin ticked. Clients sign in here only, with their own cookie; their session rows are keyed 'portal:'+sha256(token),
 * which no sha256 the main app's cookie lookup computes can equal, and getAuth (./auth) refuses a client_user whatever
 * cookie or header it comes with. Only /api/portal/* reads this session.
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

/** One of the client's ticked brands, or a 404: a brand not ticked for them does not exist as far as they can tell. */
export function brandOf(c: PortalClient, id: string | null) {
  const b = c.brands.find((x) => x.id === id);
  if (!b) throw notFound("Brand");
  return b;
}

/** What a client may see of a module's headline: that it could not be measured, not the server's error text. */
export const hideErrors = <T extends { error?: string }>(gs: T[]) => gs.map(({ error, ...g }) => ({ ...g, error: !!error }));

/** The brief as a client sees it, with money in the brief's own currency. */
export const briefFor = (c: Campaign) => ({ name: c.name, start_date: c.start_date, end_date: c.end_date, currency: currencyOf(c) });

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
