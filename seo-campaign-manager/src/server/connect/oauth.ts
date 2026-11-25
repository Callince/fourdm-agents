import "server-only";
import crypto from "node:crypto";
import { tx } from "../db";
import { getCredential, openForTenant, putCredential, sealForTenant } from "../vault";
import { OAUTH_REDIRECT, type Provider } from "./catalog";
import { BIGQUERY_SCOPE, ConnectError, GOOGLE_READ_SCOPES, GOOGLE_TOKEN_URL } from "./google";
import { steadyFetch } from "../steady";

/**
 * OAuth sign-in — the LAST-RESORT route (after Windsor.ai and a service-account key).
 *
 * It needs the agency's own Google Cloud OAuth client, whose client id + secret are saved in the
 * brand's vault (`oauth_app_google`). The redirect URI to register is
 * http://localhost:5070/api/oauth/google/callback. The person signs in on Google's own page — this
 * app never sees a password. The refresh token is sealed under the brand's data key in
 * `oauth_connections`. Scopes are read-only: Analytics, Search Console and BigQuery (so the GA4
 * BigQuery export can be found and queried without any further user action).
 *
 * CSRF: `state` is 24 random bytes, single-use, expires after 15 minutes, is bound to the brand
 * and user that started the flow, and must also match an httpOnly cookie set on /start.
 *
 * NOT exercised against live Google in this build (no OAuth client exists yet). URL building and
 * state handling are unit-tested (scripts/s1-test.mts).
 */

export type OAuthApp = { client_id: string; client_secret: string };
export const APP_KIND: Record<Provider, string> = { google: "oauth_app_google" };
export const OAUTH_STATE_COOKIE = "scm_oauth_state";

export const GOOGLE_OAUTH_SCOPES = ["openid", "email", ...GOOGLE_READ_SCOPES, BIGQUERY_SCOPE];

export const redirectUri = (provider: Provider, origin?: string) => OAUTH_REDIRECT(provider, process.env.SCM_PUBLIC_URL || origin || "http://localhost:5070");

export async function getOAuthApp(tenantId: string, provider: Provider): Promise<OAuthApp | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, APP_KIND[provider])).catch(() => null);
  return c?.secret?.client_id && c.secret.client_secret ? { client_id: c.secret.client_id, client_secret: c.secret.client_secret } : null;
}
export async function saveOAuthApp(tenantId: string, provider: Provider, app: OAuthApp) {
  const client_id = app.client_id.trim();
  const client_secret = app.client_secret.trim();
  if (!client_id || !client_secret) throw new ConnectError("Both the client id and the client secret are needed");
  if (!/\.apps\.googleusercontent\.com$/.test(client_id)) throw new ConnectError("That doesn't look like a Google OAuth client id", "A Google client id ends in .apps.googleusercontent.com (Google Cloud → APIs & Services → Credentials → OAuth client ID → Web application).");
  await tx([tenantId], (q) => putCredential(q, tenantId, APP_KIND[provider], { client_id, client_secret }, { provider }));
}

/** The provider's consent URL. Pure — exported for the tests. */
export function buildAuthUrl(_provider: Provider, app: Pick<OAuthApp, "client_id">, redirect: string, state: string): string {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: app.client_id, redirect_uri: redirect, response_type: "code", scope: GOOGLE_OAUTH_SCOPES.join(" "),
    access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true", state,
  })}`;
}

// ───────────── state ─────────────
type Pending = { provider: Provider; tenantId: string; userId: string; redirect: string; at: number };
const g = globalThis as unknown as { __scmOauthState?: Map<string, Pending> };
const pending = (g.__scmOauthState ??= new Map<string, Pending>());
const TTL = 15 * 60_000;

export function newState(p: Omit<Pending, "at">, now = Date.now()): string {
  for (const [k, v] of pending) if (now - v.at > TTL) pending.delete(k);
  const state = crypto.randomBytes(24).toString("base64url");
  pending.set(state, { ...p, at: now });
  return state;
}
/** Single use: a state is consumed whether or not it turns out to be valid for this provider. */
export function takeState(state: string, provider: Provider, cookieState: string | null | undefined, now = Date.now()): Pending {
  const p = state ? pending.get(state) : undefined;
  if (state) pending.delete(state);
  if (!p || p.provider !== provider || now - p.at > TTL) throw new ConnectError("This sign-in link expired or was already used", "Start the sign-in again from Connect accounts.");
  const a = Buffer.from(state);
  const b = Buffer.from(cookieState ?? "");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new ConnectError("This sign-in did not start in this browser", "Start the sign-in again from Connect accounts, in the same browser window.");
  return p;
}

export async function startOAuth(tenantId: string, userId: string, provider: Provider, origin: string): Promise<{ url: string; state: string }> {
  const app = await getOAuthApp(tenantId, provider);
  if (!app) throw new ConnectError("No Google OAuth client is saved for this brand", "Add the client id and secret on the OAuth tab first.");
  const redirect = redirectUri(provider, origin);
  const state = newState({ provider, tenantId, userId, redirect });
  return { url: buildAuthUrl(provider, app, redirect, state), state };
}

// ───────────── token exchange ─────────────
type J = Record<string, unknown>;
async function http(url: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; json: J | null }> {
  let r: Response;
  try {
    r = await steadyFetch(new URL(url).host, url, init, { timeoutMs: 30_000, kind: "paid", urgent: true });
  } catch {
    throw new ConnectError("Couldn't reach the sign-in provider", "Check the connection and try again.");
  }
  let json: J | null = null;
  try {
    json = (await r.json()) as J;
  } catch {}
  return { ok: r.ok, status: r.status, json };
}

export type OAuthToken = { refresh_token?: string; access_token?: string; expires_at?: string };

/** Exchange the authorisation code. Returns the token to seal, a label for the account, and the granted scopes. */
export async function exchangeCode(_provider: Provider, app: OAuthApp, code: string, redirect: string): Promise<{ token: OAuthToken; email: string; scopes: string }> {
  const r = await http(GOOGLE_TOKEN_URL, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: app.client_id, client_secret: app.client_secret, redirect_uri: redirect, grant_type: "authorization_code" }),
  });
  if (!r.ok || !r.json?.access_token) throw new ConnectError(`Google refused the sign-in: ${String(r.json?.error_description ?? r.json?.error ?? `HTTP ${r.status}`)}`, "Check that the redirect URI registered on the OAuth client matches exactly, then try again.");
  if (!r.json.refresh_token) throw new ConnectError("Google didn't return a refresh token", "Remove this app at myaccount.google.com/permissions for that account, then sign in again.");
  const scopes = String(r.json.scope ?? "");
  if (!/analytics\.readonly/.test(scopes) && !/webmasters\.readonly/.test(scopes)) throw new ConnectError("Neither the Analytics nor the Search Console permission was granted", "Sign in again and tick the permissions on Google's consent screen.");
  let email = "Google account";
  try {
    const claims = JSON.parse(Buffer.from(String(r.json.id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8"));
    if (claims.email) email = String(claims.email);
  } catch {}
  return { token: { refresh_token: String(r.json.refresh_token) }, email, scopes };
}

export async function saveOAuthConnection(tenantId: string, provider: Provider, token: OAuthToken, email: string, scopes: string) {
  await tx([tenantId], async (q) => {
    const sealed = await sealForTenant(q, tenantId, token);
    await q.q(
      `insert into oauth_connections (tenant_id, provider, account_email, ciphertext, key_version, scopes) values ($1,$2,$3,$4,$5,$6)
       on conflict (tenant_id, provider) do update set account_email = excluded.account_email, ciphertext = excluded.ciphertext, key_version = excluded.key_version, scopes = excluded.scopes, created_at = now()`,
      [tenantId, provider, email, sealed.ciphertext, sealed.keyVersion, scopes],
    );
  });
}

/** Callback: validate state, exchange the code, seal the token. */
export async function finishOAuth(provider: Provider, state: string, code: string, cookieState: string | null | undefined): Promise<{ tenantId: string; userId: string; email: string }> {
  const p = takeState(state, provider, cookieState);
  if (!code) throw new ConnectError("The sign-in was cancelled", "Start the sign-in again from Connect accounts.");
  const app = await getOAuthApp(p.tenantId, provider);
  if (!app) throw new ConnectError("The OAuth app for this brand was removed while signing in", "Add it again on the OAuth tab.");
  const { token, email, scopes } = await exchangeCode(provider, app, code, p.redirect);
  await saveOAuthConnection(p.tenantId, provider, token, email, scopes);
  return { tenantId: p.tenantId, userId: p.userId, email };
}

export async function oauthStatus(tenantId: string, provider: Provider): Promise<{ app: boolean; connected: boolean; account: string | null; scopes: string; expiresAt: string | null }> {
  const app = !!(await getOAuthApp(tenantId, provider));
  const row = await tx([tenantId], async (q) => {
    const c = await q.one<{ account_email: string | null; ciphertext: string; key_version: number; scopes: string }>(
      `select account_email, ciphertext, key_version, scopes from oauth_connections where tenant_id = $1 and provider = $2`, [tenantId, provider]);
    if (!c) return null;
    const t = await openForTenant<OAuthToken>(q, tenantId, c.ciphertext, c.key_version).catch(() => null);
    return { account: c.account_email, scopes: c.scopes, expiresAt: t?.expires_at ?? null };
  });
  return { app, connected: !!row, account: row?.account ?? null, scopes: row?.scopes ?? "", expiresAt: row?.expiresAt ?? null };
}

export async function removeOAuthConnection(tenantId: string, provider: Provider) {
  await tx([tenantId], (q) => q.q(`delete from oauth_connections where tenant_id = $1 and provider = $2`, [tenantId, provider]));
}

/** A usable access token for the signed-in account (Google: refreshed on demand). */
export async function oauthAccessToken(tenantId: string, provider: Provider): Promise<string> {
  const t = await tx([tenantId], async (q) => {
    const c = await q.one<{ ciphertext: string; key_version: number }>(`select ciphertext, key_version from oauth_connections where tenant_id = $1 and provider = $2`, [tenantId, provider]);
    return c ? openForTenant<OAuthToken>(q, tenantId, c.ciphertext, c.key_version) : null;
  });
  if (!t) throw new ConnectError("No Google sign-in is saved for this brand", "Sign in on the OAuth tab first.");
  const app = await getOAuthApp(tenantId, "google");
  if (!app) throw new ConnectError("The Google OAuth client for this brand is missing", "Add it again on the OAuth tab.");
  const r = await http(GOOGLE_TOKEN_URL, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, refresh_token: t.refresh_token ?? "", grant_type: "refresh_token" }),
  });
  if (typeof r.json?.access_token !== "string")
    throw new ConnectError(r.json?.error === "invalid_grant" ? "Google access was revoked or has expired" : `Google token refresh failed: ${String(r.json?.error_description ?? r.status)}`, "Sign in with Google again on the OAuth tab.");
  return r.json.access_token;
}
