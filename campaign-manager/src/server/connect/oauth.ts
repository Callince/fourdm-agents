import "server-only";
import crypto from "node:crypto";
import { tx } from "../db";
import { getCredential, openForTenant, putCredential, sealForTenant } from "../vault";
import { OAUTH_REDIRECT, type Provider } from "./catalog";
import { ConnectError, GOOGLE_READ_SCOPES, GOOGLE_TOKEN_URL } from "./google";
import { steadyFetch } from "../steady";

/**
 * OAuth sign-in — the LAST-RESORT route (after Windsor.ai and paste-a-key).
 *
 * It needs the agency's own OAuth app: a Google Cloud OAuth client and/or a Meta app, whose
 * client id + secret are saved in the brand's vault (`oauth_app_google`, `oauth_app_meta`). The
 * redirect URI to register is http://localhost:5050/api/oauth/<provider>/callback.
 * The person signs in on Google's / Meta's own page — this app never sees a password. The
 * resulting token is sealed under the brand's data key in `oauth_connections` (one per provider).
 *
 * CSRF: `state` is 24 random bytes, single-use, expires after 15 minutes, is bound to the brand
 * and user that started the flow, and must also match an httpOnly cookie set on /start.
 *
 * NOT exercised against live Google/Meta in this build (no OAuth app exists yet). URL building,
 * state handling and the token exchange are unit-tested against a mocked fetch.
 */

export type OAuthApp = { client_id: string; client_secret: string };
export const APP_KIND: Record<Provider, string> = { google: "oauth_app_google", meta: "oauth_app_meta" };
export const OAUTH_STATE_COOKIE = "pcm_oauth_state";

export const GOOGLE_OAUTH_SCOPES = ["openid", "email", ...GOOGLE_READ_SCOPES];
export const META_OAUTH_SCOPES = ["ads_read", "pages_show_list", "pages_read_engagement", "read_insights", "instagram_basic", "instagram_manage_insights", "business_management"];

export const redirectUri = (provider: Provider, origin?: string) => OAUTH_REDIRECT(provider, process.env.PCM_PUBLIC_URL || origin || "http://localhost:5050");

export async function getOAuthApp(tenantId: string, provider: Provider): Promise<OAuthApp | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, APP_KIND[provider])).catch(() => null);
  return c?.secret?.client_id && c.secret.client_secret ? { client_id: c.secret.client_id, client_secret: c.secret.client_secret } : null;
}
export async function saveOAuthApp(tenantId: string, provider: Provider, app: OAuthApp) {
  const client_id = app.client_id.trim();
  const client_secret = app.client_secret.trim();
  if (!client_id || !client_secret) throw new ConnectError("Both the client id and the client secret are needed");
  if (provider === "google" && !/\.apps\.googleusercontent\.com$/.test(client_id)) throw new ConnectError("That doesn't look like a Google OAuth client id", "A Google client id ends in .apps.googleusercontent.com (Google Cloud → APIs & Services → Credentials → OAuth client ID → Web application).");
  if (provider === "meta" && !/^\d{6,}$/.test(client_id)) throw new ConnectError("That doesn't look like a Meta app id", "A Meta app id is a number (developers.facebook.com → your app → App settings → Basic).");
  await tx([tenantId], (q) => putCredential(q, tenantId, APP_KIND[provider], { client_id, client_secret }, { provider }));
}

/** The provider's consent URL. Pure — exported for the tests. */
export function buildAuthUrl(provider: Provider, app: Pick<OAuthApp, "client_id">, redirect: string, state: string): string {
  if (provider === "google")
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: app.client_id, redirect_uri: redirect, response_type: "code", scope: GOOGLE_OAUTH_SCOPES.join(" "),
      access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true", state,
    })}`;
  const v = process.env.PCM_META_GRAPH_VERSION ? `/${process.env.PCM_META_GRAPH_VERSION}` : "";
  return `https://www.facebook.com${v}/dialog/oauth?${new URLSearchParams({ client_id: app.client_id, redirect_uri: redirect, response_type: "code", scope: META_OAUTH_SCOPES.join(","), state })}`;
}

// ───────────── state ─────────────
type Pending = { provider: Provider; tenantId: string; userId: string; redirect: string; at: number };
const g = globalThis as unknown as { __pcmOauthState?: Map<string, Pending> };
const pending = (g.__pcmOauthState ??= new Map<string, Pending>());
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
  if (!app) throw new ConnectError(`No ${provider === "google" ? "Google OAuth client" : "Meta app"} is saved for this brand`, "Add the client id and secret on the OAuth tab first.");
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
export async function exchangeCode(provider: Provider, app: OAuthApp, code: string, redirect: string): Promise<{ token: OAuthToken; email: string; scopes: string }> {
  if (provider === "google") {
    const r = await http(GOOGLE_TOKEN_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: app.client_id, client_secret: app.client_secret, redirect_uri: redirect, grant_type: "authorization_code" }),
    });
    if (!r.ok || !r.json?.access_token) throw new ConnectError(`Google refused the sign-in: ${String(r.json?.error_description ?? r.json?.error ?? `HTTP ${r.status}`)}`, "Check that the redirect URI registered on the OAuth client matches exactly, then try again.");
    if (!r.json.refresh_token) throw new ConnectError("Google didn't return a refresh token", "Remove this app at myaccount.google.com/permissions for that account, then sign in again.");
    const scopes = String(r.json.scope ?? "");
    if (!/analytics\.readonly/.test(scopes) && !/webmasters\.readonly/.test(scopes)) throw new ConnectError("Neither the Analytics nor the Search Console permission was granted", "Sign in again and tick both permissions on Google's consent screen.");
    let email = "Google account";
    try {
      const claims = JSON.parse(Buffer.from(String(r.json.id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8"));
      if (claims.email) email = String(claims.email);
    } catch {}
    return { token: { refresh_token: String(r.json.refresh_token) }, email, scopes };
  }
  const v = process.env.PCM_META_GRAPH_VERSION ? `/${process.env.PCM_META_GRAPH_VERSION}` : "";
  const base = `https://graph.facebook.com${v}`;
  const short = await http(`${base}/oauth/access_token?${new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, redirect_uri: redirect, code })}`);
  const sat = typeof short.json?.access_token === "string" ? short.json.access_token : "";
  if (!sat) throw new ConnectError(`Facebook refused the sign-in: ${String((short.json?.error as J | undefined)?.message ?? `HTTP ${short.status}`)}`, "Check that the redirect URI is listed under Facebook Login → Settings → Valid OAuth Redirect URIs.");
  // Swap the ~1-hour token for a long-lived (~60-day) one.
  const long = await http(`${base}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: app.client_id, client_secret: app.client_secret, fb_exchange_token: sat })}`);
  const at = typeof long.json?.access_token === "string" ? long.json.access_token : sat;
  const expires = Number(long.json?.expires_in);
  const me = await http(`${base}/me?fields=id,name`, { headers: { authorization: `Bearer ${at}` } });
  const perms = await http(`${base}/me/permissions`, { headers: { authorization: `Bearer ${at}` } });
  const granted = ((perms.json?.data as J[] | undefined) ?? []).filter((x) => x.status === "granted").map((x) => String(x.permission));
  return {
    token: { access_token: at, ...(Number.isFinite(expires) && expires > 0 ? { expires_at: new Date(Date.now() + expires * 1000).toISOString() } : {}) },
    email: String(me.json?.name ?? "Facebook user"),
    scopes: granted.join(","),
  };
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
  if (!t) throw new ConnectError(`No ${provider === "google" ? "Google" : "Facebook"} sign-in is saved for this brand`, "Sign in on the OAuth tab first.");
  if (provider === "meta") {
    if (t.expires_at && new Date(t.expires_at).getTime() < Date.now()) throw new ConnectError("The Facebook sign-in has expired", "Continue with Facebook again (Meta tokens last about 60 days).");
    return t.access_token!;
  }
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
