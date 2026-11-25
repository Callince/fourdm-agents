import "server-only";
import crypto from "node:crypto";
import { sys, sysOne, tx } from "./db";
import { openAgency, openForTenant, sealAgency, sealForTenant, type Secret } from "./vault";

/**
 * "Sign in with Google" (Google Ads) and "Continue with Facebook" (Meta Ads).
 *
 * The client's own login and 2-step check happen on Google's / Meta's page; Audience+ never
 * sees a password. Each login becomes one encrypted row in oauth_connections (per brand), and
 * the brand then picks which ad account it syncs to. At sync time these rows are turned into
 * exactly the same credential object the manual-token path produces (resolveAdSecret), so the
 * upload, hashing and consent logic downstream is untouched.
 *
 * One OAuth app per platform is owned by the agency (agency_apps): a Google Cloud OAuth client
 * and a Meta app. `developer_token` is optional and may be an empty string — Google retired
 * developer tokens on 9 September 2026 — but the legacy Google Ads API calls below still send
 * the header, so a token someone already holds keeps working. CSRF state is held in this process, so a
 * sign-in link can be opened in a private window (keeping the client's login out of the agency
 * browser) and still complete.
 */

export type Provider = "google" | "meta";
export type GoogleApp = { client_id: string; client_secret: string; developer_token: string; api_version?: string };
export type MetaApp = { app_id: string; app_secret: string; graph_version?: string };

const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/adwords"];
const META_SCOPES = ["ads_management", "ads_read", "business_management"];

// ───────────── agency apps ─────────────
export async function getApp<T extends GoogleApp | MetaApp>(agencyId: string, provider: Provider): Promise<T | null> {
  const r = await sysOne<{ ciphertext: string }>(`select ciphertext from agency_apps where agency_id = $1 and provider = $2`, [agencyId, provider]);
  return r ? openAgency<T>(r.ciphertext) : null;
}
export async function saveApp(agencyId: string, provider: Provider, app: GoogleApp | MetaApp) {
  await sys(
    `insert into agency_apps (agency_id, provider, ciphertext) values ($1,$2,$3)
     on conflict (agency_id, provider) do update set ciphertext = excluded.ciphertext, updated_at = now()`,
    [agencyId, provider, sealAgency(app)],
  );
}
export async function deleteApp(agencyId: string, provider: Provider) {
  await sys(`delete from agency_apps where agency_id = $1 and provider = $2`, [agencyId, provider]);
}
async function agencyOf(tenantId: string) {
  return (await sysOne<{ agency_id: string }>(`select agency_id from tenants where id = $1`, [tenantId]))!.agency_id;
}

// ───────────── HTTP helper ─────────────
type Res<T> = { ok: boolean; status: number; json: T | null; text: string };
async function http<T = Record<string, unknown>>(url: string, init: RequestInit = {}): Promise<Res<T>> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let json: T | null = null;
    try {
      json = JSON.parse(text) as T;
    } catch {}
    return { ok: r.ok, status: r.status, json, text };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: (e as Error).name === "TimeoutError" ? "timeout" : (e as Error).message };
  }
}

// ───────────── version detection (platforms retire API versions frequently) ─────────────
/** Newest Google Ads API version that answers for these credentials; cached on the agency app. */
export async function googleAdsVersion(agencyId: string, app: GoogleApp, accessToken: string): Promise<string> {
  const cands = [app.api_version, ...Array.from({ length: 12 }, (_, i) => `v${28 - i}`)].filter(Boolean) as string[];
  for (const v of [...new Set(cands)]) {
    const r = await http(`https://googleads.googleapis.com/${v}/customers:listAccessibleCustomers`, {
      headers: { authorization: `Bearer ${accessToken}`, "developer-token": app.developer_token },
    });
    if (r.status === 404 || (r.status === 400 && /version/i.test(r.text))) continue; // not a live version
    if (v !== app.api_version) await saveApp(agencyId, "google", { ...app, api_version: v });
    return v;
  }
  throw new Error(
    "No Google Ads API version answered these credentials. Since 9 September 2026 that usually means the Google Cloud project behind the OAuth client is still at Test access. This route only reads account names anyway — set audience sync up in Connections → Google Data Manager, the file export, or Windsor.ai.",
  );
}
/** Newest Graph API version Meta accepts; cached on the agency app. */
export async function metaGraphVersion(agencyId: string, app: MetaApp, accessToken?: string): Promise<string> {
  if (app.graph_version && !accessToken) return app.graph_version;
  const cands = [app.graph_version, ...Array.from({ length: 8 }, (_, i) => `v${28 - i}.0`)].filter(Boolean) as string[];
  for (const v of [...new Set(cands)]) {
    const r = await http<{ error?: { message?: string; code?: number } }>(
      `https://graph.facebook.com/${v}/me?fields=id${accessToken ? `&access_token=${encodeURIComponent(accessToken)}` : ""}`,
    );
    const msg = r.json?.error?.message ?? "";
    if (/unknown path|version|does not exist/i.test(msg) && r.json?.error?.code !== 190) continue;
    if (v !== app.graph_version) await saveApp(agencyId, "meta", { ...app, graph_version: v });
    return v;
  }
  return app.graph_version || "v26.0";
}

// ───────────── sign-in flow ─────────────
type Pending = { provider: Provider; tenantId: string; userId: string; redirectUri: string; at: number };
const g = globalThis as unknown as { __apOauth?: Map<string, Pending> };
const pending = (g.__apOauth ??= new Map());

export function redirectUri(origin: string, provider: Provider) {
  const base = (process.env.AUDIENCE_PUBLIC_URL || origin).replace(/\/$/, "");
  return `${base}/api/oauth/${provider}/callback`;
}

export async function startUrl(provider: Provider, tenantId: string, userId: string, origin: string) {
  const agencyId = await agencyOf(tenantId);
  const app = await getApp<GoogleApp & MetaApp>(agencyId, provider);
  if (!app) throw new Error(provider === "google" ? "Add the agency's Google OAuth client first (Settings → Ad accounts)." : "Add the agency's Meta app first (Settings → Ad accounts).");
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60000) pending.delete(k);
  const state = crypto.randomBytes(24).toString("base64url");
  const ru = redirectUri(origin, provider);
  pending.set(state, { provider, tenantId, userId, redirectUri: ru, at: Date.now() });
  if (provider === "google") {
    const p = new URLSearchParams({
      client_id: app.client_id, redirect_uri: ru, response_type: "code", scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true", state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }
  const v = await metaGraphVersion(agencyId, app as MetaApp);
  const p = new URLSearchParams({ client_id: (app as MetaApp).app_id, redirect_uri: ru, state, scope: META_SCOPES.join(","), response_type: "code" });
  return `https://www.facebook.com/${v}/dialog/oauth?${p}`;
}

/** Callback: exchange the code, store the login. Returns the tenant it belongs to. */
export async function finishSignIn(provider: Provider, state: string, code: string) {
  const p = pending.get(state);
  if (!p || p.provider !== provider || Date.now() - p.at > 15 * 60000) throw new Error("This sign-in link expired or was already used. Start again from Settings → Ad accounts.");
  pending.delete(state);
  const agencyId = await agencyOf(p.tenantId);
  let subject: string, label: string, token: Record<string, string>, expiresAt: string | null = null, scopes = "";
  if (provider === "google") {
    const app = (await getApp<GoogleApp>(agencyId, "google"))!;
    const r = await http<{ refresh_token?: string; access_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string }>(
      "https://oauth2.googleapis.com/token",
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: app.client_id, client_secret: app.client_secret, redirect_uri: p.redirectUri, grant_type: "authorization_code" }) },
    );
    if (!r.ok || !r.json?.access_token) throw new Error(`Google refused the sign-in: ${r.json?.error_description ?? r.json?.error ?? r.status}`);
    if (!r.json.refresh_token) throw new Error("Google didn't return a refresh token. Remove Audience+ at myaccount.google.com/permissions for this account, then sign in again.");
    const claims = r.json.id_token ? JSON.parse(Buffer.from(r.json.id_token.split(".")[1], "base64url").toString("utf8")) : {};
    scopes = r.json.scope ?? "";
    if (!scopes.includes("adwords")) throw new Error("The Google Ads permission wasn't granted. Sign in again and allow access to Google Ads.");
    subject = claims.email ?? claims.sub ?? "google-account";
    label = claims.email ?? "Google account";
    token = { refresh_token: r.json.refresh_token };
  } else {
    const app = (await getApp<MetaApp>(agencyId, "meta"))!;
    const v = await metaGraphVersion(agencyId, app);
    const short = await http<{ access_token?: string; error?: { message?: string } }>(
      `https://graph.facebook.com/${v}/oauth/access_token?${new URLSearchParams({ client_id: app.app_id, client_secret: app.app_secret, redirect_uri: p.redirectUri, code })}`,
    );
    if (!short.json?.access_token) throw new Error(`Facebook refused the sign-in: ${short.json?.error?.message ?? short.status}`);
    const long = await http<{ access_token?: string; expires_in?: number; error?: { message?: string } }>(
      `https://graph.facebook.com/${v}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: app.app_id, client_secret: app.app_secret, fb_exchange_token: short.json.access_token })}`,
    );
    const at = long.json?.access_token ?? short.json.access_token;
    if (long.json?.expires_in) expiresAt = new Date(Date.now() + long.json.expires_in * 1000).toISOString();
    const me = await http<{ id?: string; name?: string }>(`https://graph.facebook.com/${v}/me?fields=id,name&access_token=${encodeURIComponent(at)}`);
    const perms = await http<{ data?: { permission: string; status: string }[] }>(`https://graph.facebook.com/${v}/me/permissions?access_token=${encodeURIComponent(at)}`);
    const granted = (perms.json?.data ?? []).filter((x) => x.status === "granted").map((x) => x.permission);
    scopes = granted.join(",");
    if (granted.length && !granted.includes("ads_management")) throw new Error("The ads_management permission wasn't granted. Continue with Facebook again and allow managing ads.");
    subject = me.json?.id ?? "facebook-user";
    label = me.json?.name ?? "Facebook user";
    token = { access_token: at };
  }
  const id = await tx([p.tenantId], async (q) => {
    const sealed = await sealForTenant(q, p.tenantId, token);
    const row = await q.one<{ id: string }>(
      `insert into oauth_connections (tenant_id, provider, subject, label, ciphertext, key_version, scopes, expires_at, created_by, status, last_error)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ok',null)
       on conflict (tenant_id, provider, subject) do update set label = excluded.label, ciphertext = excluded.ciphertext, key_version = excluded.key_version,
         scopes = excluded.scopes, expires_at = excluded.expires_at, status = 'ok', last_error = null, updated_at = now()
       returning id`,
      [p.tenantId, provider, subject, label, sealed.ciphertext, sealed.keyVersion, scopes, expiresAt, p.userId],
    );
    await q.q(`insert into audit_log (tenant_id, user_id, actor, action, target, detail) values ($1,$2,'oauth',$3,$4,$5)`, [
      p.tenantId, p.userId, `oauth.${provider}.connect`, label, JSON.stringify({ scopes }),
    ]);
    return row!.id;
  });
  return { tenantId: p.tenantId, connectionId: id, label };
}

export async function listConnections(tenantId: string) {
  return tx([tenantId], (q) =>
    q.q<{ id: string; provider: Provider; label: string; subject: string; scopes: string; expires_at: string | null; status: string; last_error: string | null; updated_at: string }>(
      `select id, provider, label, subject, scopes, expires_at, status, last_error, updated_at from oauth_connections where tenant_id = $1 order by provider, updated_at desc`,
      [tenantId],
    ),
  );
}

async function connectionToken(tenantId: string, id: string) {
  return tx([tenantId], async (q) => {
    const c = await q.one<{ provider: Provider; ciphertext: string; key_version: number; label: string }>(
      `select provider, ciphertext, key_version, label from oauth_connections where tenant_id = $1 and id = $2`, [tenantId, id]);
    if (!c) return null;
    return { provider: c.provider, label: c.label, token: await openForTenant<Record<string, string>>(q, tenantId, c.ciphertext, c.key_version) };
  });
}

async function markConnection(tenantId: string, id: string, ok: boolean, err?: string) {
  await tx([tenantId], (q) => q.q(`update oauth_connections set status = $3, last_error = $4, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, id, ok ? "ok" : "error", err ?? null]));
}

async function googleAccess(app: GoogleApp, refresh: string) {
  const r = await http<{ access_token?: string; error?: string; error_description?: string }>("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  if (!r.json?.access_token) throw new Error(r.json?.error === "invalid_grant" ? "Google access was revoked or expired — sign in again." : `Google token refresh failed: ${r.json?.error_description ?? r.status}`);
  return r.json.access_token;
}

export type AdAccount = { id: string; name: string; loginCustomerId?: string; manager?: boolean; currency?: string; status?: string };

/** Ad accounts a login can reach (for the brand's account picker). */
export async function discoverAccounts(tenantId: string, connectionId: string): Promise<AdAccount[]> {
  const c = await connectionToken(tenantId, connectionId);
  if (!c) throw new Error("Connection not found");
  const agencyId = await agencyOf(tenantId);
  try {
    if (c.provider === "google") {
      const app = await getApp<GoogleApp>(agencyId, "google");
      if (!app) throw new Error("The agency's Google OAuth client was removed.");
      const at = await googleAccess(app, c.token.refresh_token);
      const v = await googleAdsVersion(agencyId, app, at);
      const base = `https://googleads.googleapis.com/${v}`;
      const h = { authorization: `Bearer ${at}`, "developer-token": app.developer_token, "content-type": "application/json" };
      const list = await http<{ resourceNames?: string[]; error?: { message?: string } }>(`${base}/customers:listAccessibleCustomers`, { headers: h });
      if (!list.ok)
        throw new Error(
          `Google Ads: ${list.json?.error?.message ?? list.status}${/developer token/i.test(list.text) ? " — Google's wording is out of date: since 9 September 2026 this is the Cloud project's API access level, not your token. Set audience sync up in Connections → Google Data Manager instead." : ""}`,
        );
      const out: AdAccount[] = [];
      for (const rn of (list.json?.resourceNames ?? []).slice(0, 25)) {
        const cid = rn.split("/")[1];
        const me = await http<{ results?: { customer?: { id?: string; descriptiveName?: string; manager?: boolean; currencyCode?: string } }[] }>(`${base}/customers/${cid}/googleAds:search`, {
          method: "POST", headers: { ...h, "login-customer-id": cid },
          body: JSON.stringify({ query: "SELECT customer.id, customer.descriptive_name, customer.manager, customer.currency_code FROM customer LIMIT 1" }),
        });
        const cu = me.json?.results?.[0]?.customer;
        if (!cu) continue;
        if (cu.manager) {
          const kids = await http<{ results?: { customerClient?: { id?: string; descriptiveName?: string; manager?: boolean; currencyCode?: string } }[] }>(`${base}/customers/${cid}/googleAds:search`, {
            method: "POST", headers: { ...h, "login-customer-id": cid },
            body: JSON.stringify({ query: "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, customer_client.currency_code FROM customer_client WHERE customer_client.level <= 1" }),
          });
          for (const k of kids.json?.results ?? []) {
            const cc = k.customerClient;
            if (cc?.id && !cc.manager && cc.id !== cid) out.push({ id: cc.id, name: cc.descriptiveName || cc.id, loginCustomerId: cid, currency: cc.currencyCode });
          }
        } else out.push({ id: String(cu.id), name: cu.descriptiveName || String(cu.id), currency: cu.currencyCode });
      }
      await markConnection(tenantId, connectionId, true);
      return [...new Map(out.map((a) => [a.id, a])).values()];
    }
    const app = await getApp<MetaApp>(agencyId, "meta");
    if (!app) throw new Error("The agency's Meta app was removed.");
    const v = await metaGraphVersion(agencyId, app);
    const r = await http<{ data?: { id: string; name: string; account_status: number; currency: string }[]; error?: { message?: string; code?: number } }>(
      `https://graph.facebook.com/${v}/me/adaccounts?fields=id,name,account_status,currency&limit=200&access_token=${encodeURIComponent(c.token.access_token)}`,
    );
    if (!r.ok) throw new Error(r.json?.error?.code === 190 ? "Facebook access expired — continue with Facebook again." : `Meta: ${r.json?.error?.message ?? r.status}`);
    await markConnection(tenantId, connectionId, true);
    return (r.json?.data ?? []).map((a) => ({ id: a.id, name: a.name, currency: a.currency, status: a.account_status === 1 ? "active" : "inactive" }));
  } catch (e) {
    await markConnection(tenantId, connectionId, false, (e as Error).message);
    throw e;
  }
}

export async function removeConnection(tenantId: string, id: string) {
  const c = await connectionToken(tenantId, id).catch(() => null);
  // Best effort: revoke at the platform too.
  if (c?.provider === "google") await http(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(c.token.refresh_token)}`, { method: "POST" });
  return tx([tenantId], (q) => q.q(`delete from oauth_connections where tenant_id = $1 and id = $2 returning id`, [tenantId, id]));
}

// ───────────── the bridge into the existing sync code ─────────────
export type AdsSettings = {
  google?: { source?: "oauth" | "manual" | "windsor"; connectionId?: string; customerId?: string; loginCustomerId?: string; accountName?: string; windsorAccount?: string; windsorAck?: { by: string; at: string } };
  meta?: { source?: "oauth" | "manual"; connectionId?: string; adAccountId?: string; accountName?: string };
  windsor?: { google_ads?: string[]; facebook?: string[]; googleanalytics4?: string[]; searchconsole?: string[];
    lastPull?: { at: string; rows: number; ok: boolean; message: string };
    lastSitePull?: { at: string; rows: number; ok: boolean; message: string } };
};

export async function adsSettings(tenantId: string): Promise<AdsSettings> {
  const t = await tx([tenantId], (q) => q.one<{ settings: { ads?: AdsSettings } }>(`select settings from tenants where id = $1`, [tenantId]));
  return t?.settings?.ads ?? {};
}

/**
 * Build the credential object the sync clients already consume, from an OAuth login + the
 * brand's chosen account. Returns null when the brand uses another source.
 */
export async function oauthSecret(tenantId: string, platform: "google_ads" | "meta"): Promise<{ secret: Secret; label: string } | null> {
  const ads = await adsSettings(tenantId);
  const sel = platform === "google_ads" ? ads.google : ads.meta;
  if (sel?.source !== "oauth" || !sel.connectionId) return null;
  const c = await connectionToken(tenantId, sel.connectionId);
  if (!c) throw new Error("The signed-in account for this brand was removed — sign in again in Settings → Ad accounts.");
  const agencyId = await agencyOf(tenantId);
  if (platform === "google_ads") {
    const g = sel as NonNullable<AdsSettings["google"]>;
    const app = await getApp<GoogleApp>(agencyId, "google");
    if (!app) throw new Error("The agency's Google OAuth client is missing — add it in Settings → Ad accounts.");
    if (!g.customerId) throw new Error("Pick the Google Ads account for this brand in Settings → Ad accounts.");
    return {
      label: `${c.label} · ${g.accountName ?? g.customerId}`,
      secret: {
        developer_token: app.developer_token, client_id: app.client_id, client_secret: app.client_secret,
        refresh_token: c.token.refresh_token, customer_id: g.customerId, login_customer_id: g.loginCustomerId ?? "",
        api_version: app.api_version ?? "",
      },
    };
  }
  const m = sel as NonNullable<AdsSettings["meta"]>;
  const app = await getApp<MetaApp>(agencyId, "meta");
  if (!m.adAccountId) throw new Error("Pick the Meta ad account for this brand in Settings → Ad accounts.");
  return {
    label: `${c.label} · ${m.accountName ?? m.adAccountId}`,
    secret: { access_token: c.token.access_token, ad_account_id: m.adAccountId, api_version: app?.graph_version ?? "" },
  };
}
