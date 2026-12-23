import "server-only";
import crypto from "node:crypto";
import { sys, tx } from "../db";
import { getCredential, putCredential } from "../vault";
import { cleanKey, serviceKey } from "../llm";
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

/** What a data call needs to reach the source on a given route. Windsor: every Windsor.ai account the brand can use. */
export type Access = { route: "windsor"; keys: WindsorKey[] } | { route: "direct" | "oauth"; provider: Provider; token: string; serviceEmail?: string };

// ───────────── several Windsor.ai accounts ─────────────
// The main key is the one under Settings → Keys (kind "windsor", with its brand → workspace → shared → env lookup).
// Each further Windsor.ai account is its own credential, kind "windsor:<id>", label in `meta`. Like every key they serve
// the whole agency: one added while working on any brand is used by all of its brands. A selected account remembers
// the id of the Windsor.ai account it was picked from (store.ts Account.windsor) and is only ever read with that key.

export const MAIN_WINDSOR = "main";
const EXTRA = "windsor:";
export type WindsorKey = { id: string; label: string; key: string };

type ExtraRow = { tenant_id: string; kind: string; brand: string; meta: { label?: string } | null; hint: string | null };
const extraRows = (tenantId: string) =>
  sys<ExtraRow>(
    `select c.tenant_id, c.kind, t.name brand, c.meta, c.hint from credentials c join tenants t on t.id = c.tenant_id
      where c.kind like 'windsor:%' and t.agency_id = (select agency_id from tenants where id = $1) order by c.created_at, c.kind`, [tenantId]).catch(() => [] as ExtraRow[]);
const labelOf = (r: ExtraRow) => String(r.meta?.label ?? "").trim() || `Windsor.ai account ${r.kind.slice(EXTRA.length)}`;

/** Every Windsor.ai key the brand can use: the main one first, then the added accounts in the order they were added. */
export async function windsorKeys(tenantId: string): Promise<WindsorKey[]> {
  const out: WindsorKey[] = [];
  const main = await serviceKey(tenantId, "windsor");
  if (main) out.push({ id: MAIN_WINDSOR, label: "Main Windsor.ai account", key: main });
  for (const r of await extraRows(tenantId)) {
    const c = await tx([r.tenant_id], (q) => getCredential(q, r.tenant_id, r.kind)).catch(() => null);
    const key = cleanKey("windsor", c?.secret?.api_key);
    if (key) out.push({ id: r.kind.slice(EXTRA.length), label: labelOf(r), key });
  }
  return out;
}

/** The added Windsor.ai accounts, for Settings. Contains no secret. */
export async function windsorAccountList(tenantId: string) {
  return (await extraRows(tenantId)).map((r) => ({ id: r.kind.slice(EXTRA.length), label: labelOf(r), hint: r.hint, own: r.tenant_id === tenantId, brand: r.brand }));
}

/** Add another Windsor.ai account. The key is checked with Windsor first; nothing is stored if it is refused. */
export async function addWindsorAccount(tenantId: string, label: string, apiKey: string): Promise<{ ok: boolean; message: string }> {
  const key = cleanKey("windsor", apiKey);
  if (key.length < 16) throw new ConnectError("That doesn't look like a Windsor.ai API key", "Copy it from windsor.ai → Account → API key, signed in as the Windsor.ai account you want to add.");
  const have = await windsorKeys(tenantId);
  const same = have.find((k) => k.key === key);
  if (same) throw new ConnectError(`This key is already in use as “${same.label}”`, "Each Windsor.ai account has its own key — sign in to the other Windsor.ai account and copy its key.");
  const t = await testWindsorKey(key);
  if (!t.ok) throw new ConnectError(t.message, "Copy the key again from windsor.ai → Account → API key. Nothing was saved.");
  const name = label.trim().slice(0, 60) || `Windsor.ai account ${have.length + 1}`;
  await tx([tenantId], (q) => putCredential(q, tenantId, `${EXTRA}${crypto.randomBytes(4).toString("hex")}`, { api_key: key }, { label: name }));
  return { ok: true, message: `${t.message} “${name}” is added — its accounts now appear on every Connect card.` };
}

/** Check an added Windsor.ai account's key again. */
export async function testWindsorAccount(tenantId: string, id: string): Promise<{ ok: boolean; message: string }> {
  const k = (await windsorKeys(tenantId)).find((x) => x.id === id && id !== MAIN_WINDSOR);
  if (!k) throw new ConnectError("That Windsor.ai account is not in Settings any more");
  return testWindsorKey(k.key);
}

/** Remove an added Windsor.ai account — only from the brand it was added on (as with every other key). */
export async function removeWindsorAccount(tenantId: string, id: string): Promise<boolean> {
  if (!/^[a-f0-9]{8}$/.test(id)) return false;
  const gone = await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2 returning kind`, [tenantId, `${EXTRA}${id}`]));
  return gone.length > 0;
}

async function cred(tenantId: string, kind: string) {
  return tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
}

export async function resolveAccess(tenantId: string, item: CatalogItem, route: Route): Promise<Access> {
  if (!item.routes.includes(route)) throw new ConnectError(`${item.label} can't be connected through that route`, `Available: ${item.routes.join(", ") || "none"}.`);
  if (route === "windsor") {
    const keys = await windsorKeys(tenantId);
    if (!keys.length) throw new ConnectError("No Windsor.ai API key is saved", "Paste the key from windsor.ai → Account → API key at the top of this page.");
    return { route, keys };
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
  const [own, effective, meta, google, og, om, extra] = await Promise.all([
    cred(tenantId, KIND.windsor), serviceKey(tenantId, "windsor"), cred(tenantId, KIND.meta), cred(tenantId, KIND.google), oauthStatus(tenantId, "google"), oauthStatus(tenantId, "meta"), extraRows(tenantId),
  ]);
  return {
    // `accounts`: how many Windsor.ai accounts are read (the main key plus those added in Settings).
    windsor: { configured: !!effective || extra.length > 0, source: own?.secret?.api_key ? ("brand" as const) : effective ? ("shared" as const) : null, accounts: (effective ? 1 : 0) + extra.length },
    direct: {
      meta: { saved: !!meta?.secret?.access_token, label: (meta?.meta?.name as string | undefined) ?? null },
      // The service-account address is not a secret: it is exactly what the user must add in GA4 / Search Console.
      google: { saved: !!google?.secret?.service_account_json, email: (google?.meta?.client_email as string | undefined) ?? null, project: (google?.meta?.project_id as string | undefined) ?? null },
    },
    oauth: { google: og, meta: om },
  };
}
export type CredentialStatus = Awaited<ReturnType<typeof credentialStatus>>;
