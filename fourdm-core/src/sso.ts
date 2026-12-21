import "server-only";
import crypto from "node:crypto";
import { corePool } from "./brand-record";

/**
 * One sign-in for every app (step 0.5).
 *
 * A person who is in the Brand Record gets one session, kept in core.sessions, and one cookie, dwf_session.
 * Every app reads that cookie, asks the record which of its own accounts belongs to that person, and acts as
 * that account — so what a person may see and do is still decided by each app's own account and role.
 * Signing out anywhere ends the one session, and with it the sign-in in every app.
 *
 * Someone who is not in the record yet keeps the app's own session, exactly as before.
 * DWF_SSO=off turns all of this off.
 */

export const SSO_COOKIE = "dwf_session";
export const SSO_DAYS = 14;
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** The key an app stores its own row under for a shared session (holds the brand the person is working on). */
export const localKey = (token: string) => sha256(`dwf|${token}`);

export const ssoEnabled = () => process.env.DWF_SSO !== "off";

const SESSIONS_SQL = `
create table if not exists core.sessions (
  token_hash text primary key,
  user_id uuid not null references core.users(id) on delete cascade,
  created_app text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sessions_user_idx on core.sessions (user_id);`;

const g = globalThis as unknown as { __dwfSsoReady?: Promise<boolean> };
/** True once the sessions table is there. False when the record itself does not exist yet (no app has been copied). */
async function ready(): Promise<boolean> {
  if (!g.__dwfSsoReady) {
    g.__dwfSsoReady = (async () => {
      const pool = await corePool();
      const has = (await pool.query(`select to_regclass('core.users') is not null as ok`)).rows[0].ok as boolean;
      if (!has) return false;
      await pool.query(SESSIONS_SQL);
      return true;
    })();
    g.__dwfSsoReady.then((ok) => { if (!ok) g.__dwfSsoReady = undefined; }, () => { g.__dwfSsoReady = undefined; });
  }
  return g.__dwfSsoReady;
}

/** The record's person behind one of an app's accounts, or null when that account has not been copied in. */
export async function corePersonFor(app: string, appUserId: string): Promise<string | null> {
  if (!(await ready())) return null;
  const r = await (await corePool()).query(`select user_id from core.user_links where app = $1 and app_user_id = $2::uuid`, [app, appUserId]);
  return (r.rows[0]?.user_id as string | undefined) ?? null;
}

/** Start the one session for a person. Returns the cookie value and when it ends. */
export async function startSharedSession(app: string, corePersonId: string) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SSO_DAYS * 864e5);
  const pool = await corePool();
  await pool.query(`delete from core.sessions where expires_at < now()`);
  await pool.query(`insert into core.sessions (token_hash, user_id, created_app, expires_at) values ($1,$2,$3,$4)`, [sha256(token), corePersonId, app, expires.toISOString()]);
  await pool.query(`insert into core.audit_log (app, actor, action, detail) values ($1, (select email from core.users where id = $2), 'session.start', '{}')`, [app, corePersonId]);
  return { token, expires };
}

/** Who a shared session belongs to, and which of this app's accounts is theirs (null: they have none here). */
export async function readSharedSession(app: string, token: string): Promise<{ corePersonId: string; appUserId: string | null; expires: Date } | null> {
  if (!(await ready())) return null;
  const r = await (await corePool()).query(
    `select s.user_id, s.expires_at, (select l.app_user_id from core.user_links l where l.app = $2 and l.user_id = s.user_id order by l.last_login_at desc nulls last limit 1) as app_user_id
       from core.sessions s where s.token_hash = $1 and s.expires_at > now()`, [sha256(token), app]);
  const row = r.rows[0] as { user_id: string; expires_at: Date; app_user_id: string | null } | undefined;
  return row ? { corePersonId: row.user_id, appUserId: row.app_user_id, expires: new Date(row.expires_at) } : null;
}

/** End the one session: every app stops accepting its cookie at once. */
export async function endSharedSession(app: string, token: string) {
  if (!(await ready())) return;
  const pool = await corePool();
  const r = await pool.query(`delete from core.sessions where token_hash = $1 returning user_id`, [sha256(token)]);
  if (r.rows[0]) await pool.query(`insert into core.audit_log (app, actor, action, detail) values ($1, (select email from core.users where id = $2), 'session.end', '{}')`, [app, r.rows[0].user_id]);
}

/** End every shared session of the person behind one of an app's accounts (after a password reset). */
export async function endSharedSessionsOf(app: string, appUserId: string) {
  if (!(await ready())) return;
  await (await corePool()).query(`delete from core.sessions where user_id = (select user_id from core.user_links where app = $1 and app_user_id = $2::uuid)`, [app, appUserId]);
}
