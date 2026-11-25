import "server-only";
import { tx } from "../db";
import { getCredential, putCredential } from "../vault";
import { serviceKey } from "../llm";
import { catalogItem, type CatalogItem, type Provider, type Route } from "./catalog";
import { ConnectError, parseServiceAccountKey, serviceAccountToken, type ServiceAccountKey } from "./google";
import { metaWhoAmI } from "./meta";
import { oauthAccessToken, oauthStatus } from "./oauth";
import { testWindsorKey } from "./windsor";

/**
 * Credentials for the three routes. Secrets live only in the vault (`credentials`, sealed under
 * the brand's data key); nothing here returns a secret to a caller that could send it to the browser —
 * `credentialStatus` gives masked hints and non-secret labels only.
 */

export const KIND = { windsor: "windsor", meta: "meta_direct", google: "google_sa" } as const;

/** What a data call needs to reach the source on a given route. */
export type Access = { route: "windsor"; key: string } | { route: "direct" | "oauth"; provider: Provider; token: string; serviceEmail?: string };

async function cred(tenantId: string, kind: string) {
  return tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
}

export async function resolveAccess(tenantId: string, item: CatalogItem, route: Route): Promise<Access> {
  if (!item.routes.includes(route)) throw new ConnectError(`${item.label} can't be connected through that route`, `Available: ${item.routes.join(", ") || "none"}.`);
  if (route === "windsor") {
    const key = await serviceKey(tenantId, "windsor");
    if (!key) throw new ConnectError("No Windsor.ai API key is saved", "Paste the key from windsor.ai → Account → API key at the top of this page.");
    return { route, key };
  }
  const provider = item.provider!;
  if (route === "oauth") return { route, provider, token: await oauthAccessToken(tenantId, provider) };
  if (provider === "meta") {
    const c = await cred(tenantId, KIND.meta);
    if (!c?.secret?.access_token) throw new ConnectError("No Meta access token is saved for this brand", "Paste a system-user token on the Direct tab.");
    return { route, provider, token: c.secret.access_token };
  }
  const c = await cred(tenantId, KIND.google);
  if (!c?.secret?.service_account_json) throw new ConnectError("No Google service-account key is saved for this brand", "Paste the service-account JSON key on the Direct tab.");
  const key = parseServiceAccountKey(c.secret.service_account_json);
  return { route, provider, token: await serviceAccountToken(key), serviceEmail: key.client_email };
}

export const accessFor = (tenantId: string, key: string, route: Route) => {
  const item = catalogItem(key);
  if (!item) throw new ConnectError(`Unknown connection "${key}"`);
  return resolveAccess(tenantId, item, route);
};

// ───────────── saving (each is verified before it is stored) ─────────────

export async function saveWindsorKey(tenantId: string, apiKey: string): Promise<{ ok: boolean; message: string }> {
  const key = apiKey.trim();
  if (key.length < 16) throw new ConnectError("That doesn't look like a Windsor.ai API key", "Copy it from windsor.ai → Account → API key.");
  const t = await testWindsorKey(key);
  if (!t.ok) throw new ConnectError(t.message, "Copy the key again from windsor.ai → Account → API key. Nothing was saved.");
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.windsor, { api_key: key }));
  return t;
}

export async function saveMetaToken(tenantId: string, token: string): Promise<{ ok: boolean; message: string }> {
  const t = token.trim();
  if (t.length < 40 || /\s/.test(t)) throw new ConnectError("That doesn't look like a Meta access token", "Paste the token from Business settings → Users → System users → Generate new token (permissions: ads_read, pages_read_engagement, read_insights).");
  const me = await metaWhoAmI(t); // throws with a clear reason if Meta rejects it
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.meta, { access_token: t }, { name: me.name, id: me.id }));
  return { ok: true, message: `Meta accepted the token (${me.name || "system user"}).` };
}

export async function saveGoogleKey(tenantId: string, raw: string): Promise<{ ok: boolean; message: string; email: string }> {
  const key: ServiceAccountKey = parseServiceAccountKey(raw);
  await serviceAccountToken(key); // proves the key signs and Google accepts it
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.google, { service_account_json: JSON.stringify(key) }, { client_email: key.client_email, project_id: key.project_id }));
  return { ok: true, message: `Google accepted the key. Now give ${key.client_email} access to the GA4 property (Viewer) and the Search Console site (Restricted or Full).`, email: key.client_email };
}

export async function removeCredential(tenantId: string, kind: (typeof KIND)[keyof typeof KIND]) {
  await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]));
}

/** Non-secret status for the page. */
export async function credentialStatus(tenantId: string) {
  const [own, effective, meta, google, og, om] = await Promise.all([
    cred(tenantId, KIND.windsor), serviceKey(tenantId, "windsor"), cred(tenantId, KIND.meta), cred(tenantId, KIND.google), oauthStatus(tenantId, "google"), oauthStatus(tenantId, "meta"),
  ]);
  return {
    windsor: { configured: !!effective, source: own?.secret?.api_key ? ("brand" as const) : effective ? ("shared" as const) : null },
    direct: {
      meta: { saved: !!meta?.secret?.access_token, label: (meta?.meta?.name as string | undefined) ?? null },
      // The service-account address is not a secret: it is exactly what the user must add in GA4 / Search Console.
      google: { saved: !!google?.secret?.service_account_json, email: (google?.meta?.client_email as string | undefined) ?? null, project: (google?.meta?.project_id as string | undefined) ?? null },
    },
    oauth: { google: og, meta: om },
  };
}
export type CredentialStatus = Awaited<ReturnType<typeof credentialStatus>>;
