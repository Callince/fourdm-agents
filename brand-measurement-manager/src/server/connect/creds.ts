import "server-only";
import { tx } from "../db";
import { getCredential, putCredential } from "../vault";
import { serviceKey, workspaceCredential } from "../llm";
import { cleanSecret, decodeBasic, dfsBasicToken, dfsLoginOf } from "../providers/keys";
import { catalogItem, type CatalogItem, type Provider, type Route } from "./catalog";
import { ConnectError, parseServiceAccountKey, serviceAccountToken, type ServiceAccountKey } from "./google";
import { oauthAccessToken, oauthStatus } from "./oauth";
import { joinWindsorKeys, splitWindsorKeys, testWindsorKey } from "./windsor";
import type { GoogleTokens } from "./bigquery";

/**
 * Credentials. Secrets live only in the vault (`credentials`, sealed under the brand's data key) or in
 * the agency's shared key store; nothing here returns a secret to a caller that could send it to the
 * browser — `credentialStatus` gives presence, where the key comes from and non-secret labels only.
 * A password to anyone's Google, Search Console or Analytics account is never asked for or stored.
 */

export const KIND = { windsor: "windsor", google: "google_sa", dataforseo: "dataforseo", apify: "apify", instagram: "instagram", youtube: "youtube" } as const;
export type KeyKind = "dataforseo" | "apify" | "instagram" | "youtube";

/** What a data call needs to reach the source on a given route. */
export type Access = { route: "windsor"; key: string; /** One label per Windsor account in `key`, in order. */ labels?: string[] } | { route: "direct" | "oauth"; provider: Provider; token: string; serviceEmail?: string };

async function cred(tenantId: string, kind: string) {
  return tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
}

export async function resolveAccess(tenantId: string, item: CatalogItem, route: Route): Promise<Access> {
  if (item.kind !== "account" || !item.routes.includes(route)) throw new ConnectError(`${item.label} can't be connected through that route`, `Available: ${item.routes.join(", ") || "none"}.`);
  if (route === "windsor") {
    const key = await serviceKey(tenantId, "windsor");
    if (!key) throw new ConnectError("No Windsor.ai API key is saved", "Paste the key from windsor.ai → Account → API key at the top of this page.");
    return { route, key, labels: (await windsorAccountList(tenantId)).map((a) => a.label) };
  }
  const provider = item.provider!;
  if (route === "oauth") return { route, provider, token: await oauthAccessToken(tenantId, provider) };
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

/** Whatever Google access the brand has, for the automatic BigQuery lookup: the OAuth sign-in first, then the service-account key. */
export async function googleTokens(tenantId: string): Promise<GoogleTokens> {
  const [o, sa] = await Promise.all([oauthStatus(tenantId, "google").catch(() => null), cred(tenantId, KIND.google)]);
  return { ...(o?.connected ? { oauth: () => oauthAccessToken(tenantId, "google") } : {}), serviceAccountJson: sa?.secret?.service_account_json ?? null };
}

// ───────────── saving (each is verified before it is stored) ─────────────

/** The key the brand has always had saved keeps working: it is simply the first Windsor account. */
const labelsOf = (secret: Record<string, string> | undefined, n: number): string[] => {
  let saved: unknown = [];
  try { saved = JSON.parse(secret?.labels ?? "[]"); } catch { /* an unreadable label list is no reason to lose the keys */ }
  const list = Array.isArray(saved) ? saved.map((x) => String(x ?? "").trim()) : [];
  return Array.from({ length: n }, (_v, i) => list[i] || `Windsor account ${i + 1}`);
};

export type WindsorAccountInfo = { n: number; label: string; hint: string; source: "brand" | "workspace" | "shared"; from: string };

/** The Windsor accounts this brand reads through — labels and where each comes from, never a key. */
export async function windsorAccountList(tenantId: string): Promise<WindsorAccountInfo[]> {
  const [effective, ws] = await Promise.all([serviceKey(tenantId, "windsor"), workspaceCredential(tenantId, "windsor").catch(() => null)]);
  const keys = splitWindsorKeys(effective);
  const labels = labelsOf(ws?.secret, keys.length);
  const source = ws?.own ? ("brand" as const) : ws ? ("workspace" as const) : ("shared" as const);
  return keys.map((k, i) => ({ n: i, label: labels[i], hint: `••••${k.slice(-4)}`, source, from: ws && !ws.own ? ws.brand : "" }));
}

/**
 * Add Windsor accounts (API keys) for this brand — one key, or several pasted together (one per line, or separated by
 * commas or spaces). Each key is checked with Windsor on its own: the accepted ones are saved, a rejected one is
 * reported and left out. Keys the brand was already using from the workspace or the agency's shared store are kept
 * alongside, so nothing stops being read.
 */
export async function addWindsorKey(tenantId: string, apiKey: string, label?: string): Promise<{ ok: boolean; message: string; added: number; rejected: number }> {
  const pasted = [...new Set(String(apiKey ?? "").split(/[\s,;]+/).map((k) => cleanSecret(k)).filter(Boolean))];
  if (!pasted.length || pasted.every((k) => k.length < 16)) throw new ConnectError("That doesn't look like a Windsor.ai API key", "Copy it from windsor.ai → Account → API key.");
  if (pasted.length > 20) throw new ConnectError("That is more than 20 keys at once", "Paste them in smaller groups.");
  const checks = await Promise.all(pasted.map(async (k) => ({ k, t: k.length < 16 ? { ok: false, message: "It is too short to be a Windsor.ai API key." } : await testWindsorKey(k) })));
  const good = checks.filter((c) => c.t.ok).map((c) => c.k);
  const bad = checks.filter((c) => !c.t.ok);
  const which = (k: string) => (pasted.length > 1 ? `Key ${pasted.indexOf(k) + 1} (ending ${k.slice(-4)})` : "The key");
  if (!good.length) throw new ConnectError(pasted.length > 1 ? `None of the ${pasted.length} keys was accepted. ${which(bad[0].k)}: ${bad[0].t.message}` : bad[0].t.message, "Copy the key again from windsor.ai → Account → API key. Nothing was saved.");
  const [effective, ws] = await Promise.all([serviceKey(tenantId, "windsor"), workspaceCredential(tenantId, "windsor").catch(() => null)]);
  const keys = splitWindsorKeys(effective);
  const labels = labelsOf(ws?.secret, keys.length);
  const name = (label ?? "").trim().slice(0, 60);
  let added = 0, known = 0;
  good.forEach((key, i) => {
    const title = name ? (good.length > 1 ? `${name} ${i + 1}` : name) : "";
    const at = keys.indexOf(key);
    if (at >= 0) {
      known++;
      if (title) labels[at] = title;
    } else {
      keys.push(key);
      labels.push(title || `Windsor account ${keys.length}`);
      added++;
    }
  });
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.windsor, { api_key: joinWindsorKeys(keys), labels: JSON.stringify(labels) }, { accounts: keys.length }));
  const parts = [
    added ? `${added} Windsor.ai ${added === 1 ? "key" : "keys"} accepted and saved` : "",
    known ? `${known} already saved` : "",
    bad.length ? `${bad.length} not saved — ${bad.map((b) => `${which(b.k)}: ${b.t.message}`).join(" ")}` : "",
  ].filter(Boolean);
  return { ok: !bad.length, added, rejected: bad.length, message: `${parts.join("; ")}${parts.length && !bad.length ? "." : ""} ${keys.length > 1 ? `${keys.length} Windsor accounts are now read together.` : ""}`.trim() };
}

/** Stop reading through one Windsor account. Removing the last one removes the brand's own entry (a workspace or shared key, if any, then takes over). */
export async function removeWindsorKey(tenantId: string, n: number): Promise<void> {
  const [effective, ws] = await Promise.all([serviceKey(tenantId, "windsor"), workspaceCredential(tenantId, "windsor").catch(() => null)]);
  const keys = splitWindsorKeys(effective);
  if (!Number.isInteger(n) || n < 0 || n >= keys.length) throw new ConnectError("That Windsor account is not in the list any more", "Reload the page.");
  const labels = labelsOf(ws?.secret, keys.length);
  keys.splice(n, 1);
  labels.splice(n, 1);
  if (!keys.length) return void (await removeCredential(tenantId, KIND.windsor));
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.windsor, { api_key: joinWindsorKeys(keys), labels: JSON.stringify(labels) }, { accounts: keys.length }));
}

export const saveWindsorKey = (tenantId: string, apiKey: string) => addWindsorKey(tenantId, apiKey);

export async function saveGoogleKey(tenantId: string, raw: string): Promise<{ ok: boolean; message: string; email: string }> {
  const key: ServiceAccountKey = parseServiceAccountKey(raw);
  await serviceAccountToken(key); // proves the key signs and Google accepts it
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND.google, { service_account_json: JSON.stringify(key) }, { client_email: key.client_email, project_id: key.project_id }));
  return { ok: true, message: `Google accepted the key. Now give ${key.client_email} access to the GA4 property (Viewer) and the Search Console property (Restricted or Full). For exact audience flow, also give it BigQuery Data Viewer and BigQuery Job User on the project that holds the GA4 export.`, email: key.client_email };
}

/**
 * Save a tool key in the brand's vault. DataForSEO takes a login + API password; when the
 * base64 value from DataForSEO's cURL example is pasted it is recognised and stored decoded, so it is
 * never encoded twice. The value is cleaned of quotes, "Bearer ", line breaks.
 */
export async function saveProviderKey(tenantId: string, kind: KeyKind, input: { login?: string; value: string }): Promise<void> {
  const value = cleanSecret(input.value);
  if (!value) throw new ConnectError("That doesn't contain a key", "Paste the key itself.");
  if (kind === "dataforseo") {
    const pre = decodeBasic(value);
    const login = pre ? pre.slice(0, pre.indexOf(":")) : cleanSecret(input.login);
    const password = pre ? pre.slice(pre.indexOf(":") + 1) : value;
    if (!login) throw new ConnectError("DataForSEO needs the API login as well as the password", "Both are at app.dataforseo.com → API Access. The login is the account e-mail; the password is the API password, not the one used to sign in to the website.");
    if (!dfsBasicToken(login, password)) throw new ConnectError("That DataForSEO login and password can't be used", "Copy both again from app.dataforseo.com → API Access.");
    await tx([tenantId], (q) => putCredential(q, tenantId, KIND.dataforseo, { login, api_key: password }, { login }));
    return;
  }
  if (kind === "apify") {
    const m = value.match(/apify_(?:api|proxy)_[A-Za-z0-9]{20,}/);
    await tx([tenantId], (q) => putCredential(q, tenantId, KIND.apify, { api_token: m ? m[0] : value }));
    return;
  }
  if (kind === "instagram") {
    // A Graph API token is a long opaque string; anything short is a paste of the wrong thing.
    if (value.length < 40) throw new ConnectError("That doesn't look like an Instagram Graph API token", "Paste the long-lived access token (it starts with IGAA… for Instagram Login or EAA… for Facebook Login), not the app id or secret.");
    await tx([tenantId], (q) => putCredential(q, tenantId, KIND.instagram, { access_token: value }, { saved_at: new Date().toISOString() }));
    return;
  }
  await tx([tenantId], (q) => putCredential(q, tenantId, KIND[kind], { api_key: value }));
}

export async function removeCredential(tenantId: string, kind: (typeof KIND)[keyof typeof KIND]) {
  await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]));
}

export type KeyInfo = { configured: boolean; source: "brand" | "workspace" | "shared" | null; from: string; login: string | null };
const maskLogin = (l: string | null) => (l ? l.replace(/^(.).*?(@.*)?$/, (_m, a: string, b?: string) => `${a}•••${b ?? ""}`) : null);

/** Where a paid-tool key comes from — never the key itself. */
async function keyInfo(tenantId: string, kind: KeyKind): Promise<KeyInfo> {
  const [effective, ws] = await Promise.all([serviceKey(tenantId, kind), workspaceCredential(tenantId, kind).catch(() => null)]);
  const login = kind === "dataforseo" ? maskLogin(dfsLoginOf(effective)) : null;
  if (!effective) return { configured: false, source: null, from: "", login: null };
  return { configured: true, source: ws?.own ? "brand" : ws ? "workspace" : "shared", from: ws && !ws.own ? ws.brand : "", login };
}

/** Non-secret status for the page. */
export async function credentialStatus(tenantId: string) {
  const [own, effective, google, og, dfs, apify, instagram, youtube] = await Promise.all([
    cred(tenantId, KIND.windsor), serviceKey(tenantId, "windsor"), cred(tenantId, KIND.google), oauthStatus(tenantId, "google"),
    keyInfo(tenantId, "dataforseo"), keyInfo(tenantId, "apify"), keyInfo(tenantId, "instagram"), keyInfo(tenantId, "youtube"),
  ]);
  return {
    windsor: { configured: !!effective, source: own?.secret?.api_key ? ("brand" as const) : effective ? ("shared" as const) : null },
    direct: {
      // The service-account address is not a secret: it is exactly what the user must add in GA4 / Search Console.
      google: { saved: !!google?.secret?.service_account_json, email: (google?.meta?.client_email as string | undefined) ?? null, project: (google?.meta?.project_id as string | undefined) ?? null },
    },
    oauth: { google: { ...og, bigquery: /bigquery/.test(og.scopes) } },
    keys: { dataforseo: dfs, apify, instagram, youtube },
  };
}
export type CredentialStatus = Awaited<ReturnType<typeof credentialStatus>>;
