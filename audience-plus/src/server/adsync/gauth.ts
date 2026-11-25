import "server-only";
import crypto from "node:crypto";
import { call, PlatformError, type RequestLog } from "./http";

/**
 * Google service-account auth, with no new dependencies.
 *
 * The Data Manager API accepts service accounts, so the whole "Sign in with Google" round trip
 * (and the OAuth-verification review a user-credential client for the datamanager scope would
 * need) disappears: the marketer pastes a service-account JSON key, we sign an RS256 JWT with
 * node:crypto and exchange it for an access token at Google's token endpoint.
 *
 * The private key never leaves this module: it is used only to sign, is never logged, never put
 * in an error message, and never returned to the browser. `client_email` is echoed only with its
 * local part masked (maskServiceEmail), because that address is also the identity the marketer
 * must paste into Google Ads → Admin → Access and security.
 */

export const DM_SCOPE = "https://www.googleapis.com/auth/datamanager";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The fields we require from a downloaded service-account key. Anything else in the file is ignored. */
export type ServiceAccountKey = {
  type: string;
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** e.g. "audience-plus-sync@voltra-ads.iam.gserviceaccount.com" → "a••••nc@voltra-ads.iam.gserviceaccount.com" */
export function maskServiceEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim();
  const at = e.lastIndexOf("@");
  if (at < 1) return e ? "••••" : null;
  const local = e.slice(0, at);
  const domain = e.slice(at);
  if (local.length <= 3) return `${local[0]}••••${domain}`;
  return `${local[0]}••••${local.slice(-2)}${domain}`;
}

/**
 * Parse + shape-check a pasted service-account JSON key. Throws a PlatformError whose message is
 * safe to show the user and never contains any part of the key material.
 */
export function parseServiceAccountKey(raw: string): ServiceAccountKey {
  const text = (raw ?? "").trim();
  if (!text) throw new PlatformError("No service-account key was pasted", null, "Paste the whole JSON file you downloaded from Google Cloud, including the outer { }.");
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new PlatformError("That isn't valid JSON", null, "Open the .json file you downloaded from Google Cloud and copy all of it, from the first { to the last }.");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new PlatformError("That JSON isn't a service-account key", null, "The file should be a single JSON object with a \"type\" of \"service_account\".");
  const o = obj as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");

  const type = str("type");
  if (type !== "service_account") {
    const hint =
      type === "authorized_user" || o.refresh_token
        ? "This is a user credential (gcloud application-default login), not a service account. In Google Cloud go to IAM & Admin → Service accounts → Keys → Add key → JSON."
        : "In Google Cloud go to IAM & Admin → Service accounts → Keys → Add key → Create new key → JSON, then paste that file.";
    throw new PlatformError(`This key is "${type || "of an unknown type"}", not a service account`, null, hint);
  }
  const project_id = str("project_id");
  const client_email = str("client_email");
  // Some editors turn the key's real newlines into the two characters \ and n. Put them back.
  const private_key = str("private_key").replace(/\\n/g, "\n");
  const missing = [
    ...(project_id ? [] : ["project_id"]),
    ...(client_email ? [] : ["client_email"]),
    ...(private_key ? [] : ["private_key"]),
  ];
  if (missing.length)
    throw new PlatformError(`The service-account key is missing: ${missing.join(", ")}`, null, "Download a fresh JSON key from Google Cloud → IAM & Admin → Service accounts → Keys and paste the whole file.");
  if (!EMAIL.test(client_email) || !client_email.endsWith(".iam.gserviceaccount.com"))
    throw new PlatformError("The key's client_email doesn't look like a service account", null, "A service account address ends in .iam.gserviceaccount.com — download a new JSON key from the service account itself.");
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(private_key) || !/-----END [A-Z ]*PRIVATE KEY-----/.test(private_key))
    throw new PlatformError("The key's private_key isn't a PEM private key", null, "The file was probably edited or truncated — download a fresh JSON key from Google Cloud and paste it unchanged.");

  const token_uri = str("token_uri") || GOOGLE_TOKEN_URL;
  if (!token_uri.startsWith("https://")) throw new PlatformError("The key's token_uri isn't an https URL", null, "Download a fresh JSON key from Google Cloud and paste it unchanged.");

  const key: ServiceAccountKey = { type, project_id, client_email, private_key, token_uri };
  const kid = str("private_key_id");
  if (kid) key.private_key_id = kid;
  return key;
}

/**
 * What we keep in the vault for credential kind `google_data_manager`. The field names are the
 * ones the Connection Manager's smart paste also writes, so either entry point produces the
 * same credential: the key as one `service_account_json` blob, plus the two non-secret facts
 * worth showing on a board (`client_email`, `project_id`).
 */
export function keyToSecret(k: ServiceAccountKey): Record<string, string> {
  return {
    service_account_json: JSON.stringify({
      type: k.type,
      project_id: k.project_id,
      client_email: k.client_email,
      private_key: k.private_key,
      token_uri: k.token_uri ?? GOOGLE_TOKEN_URL,
      ...(k.private_key_id ? { private_key_id: k.private_key_id } : {}),
    }),
    client_email: k.client_email,
    project_id: k.project_id,
  };
}

/**
 * Read one back out of the vault, re-validating the shape (a hand-edited row fails loudly).
 * Accepts both storage forms: the flattened fields keyToSecret writes, and a single
 * `service_account_json` blob, which is what the generic Settings → Credentials form saves.
 */
export function secretToKey(secret: Record<string, string> | null | undefined): ServiceAccountKey {
  if (secret?.service_account_json?.trim()) return parseServiceAccountKey(secret.service_account_json);
  if (!secret?.private_key)
    throw new PlatformError("No Google service-account key is saved for this brand", null, "Paste the service-account JSON key in the Google Data Manager card under Settings → Ad accounts.");
  return parseServiceAccountKey(JSON.stringify(secret));
}

const b64u = (b: Buffer | string) => Buffer.from(b as never).toString("base64url");

/** The signed JWT we exchange for an access token. Exported so tests can inspect it. */
export function buildAssertion(key: ServiceAccountKey, scope = DM_SCOPE, nowSec = Math.floor(Date.now() / 1000), lifetimeSec = 3600): string {
  const aud = key.token_uri ?? GOOGLE_TOKEN_URL;
  const header = { alg: "RS256", typ: "JWT", ...(key.private_key_id ? { kid: key.private_key_id } : {}) };
  const claims = { iss: key.client_email, scope, aud, iat: nowSec, exp: nowSec + lifetimeSec };
  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  let signature: string;
  try {
    signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(key.private_key, "base64url");
  } catch {
    // Never surface the underlying OpenSSL text — it can quote key bytes.
    throw new PlatformError("The service-account private key couldn't be used to sign", null, "The key may be corrupt or of an unsupported type. Create a new JSON key in Google Cloud → IAM & Admin → Service accounts → Keys and paste it here.");
  }
  return `${signingInput}.${signature}`;
}

// ───────────── access-token cache (in memory, per process) ─────────────

type Cached = { token: string; expiresAtMs: number };
const g = globalThis as unknown as { __apDmTokens?: Map<string, Cached> };
const cache = (g.__apDmTokens ??= new Map<string, Cached>());

const SKEW_MS = 5 * 60_000; // refresh ~5 minutes before Google's stated expiry

export const tokenCacheKey = (key: ServiceAccountKey, scope: string) => `${key.client_email}|${key.private_key_id ?? ""}|${scope}`;
/** Test/rotation helper: drop cached tokens (all, or just this service account's). */
export function clearTokenCache(key?: ServiceAccountKey, scope = DM_SCOPE) {
  if (key) cache.delete(tokenCacheKey(key, scope));
  else cache.clear();
}

/**
 * Mint (or reuse) an access token for `scope`. Cached until ~5 min before expiry, keyed by the
 * service account, so a 10k-member sync of 30 batches signs one JWT, not thirty.
 */
export async function serviceAccountToken(log: RequestLog, key: ServiceAccountKey, scope = DM_SCOPE): Promise<string> {
  const ck = tokenCacheKey(key, scope);
  const hit = cache.get(ck);
  if (hit && hit.expiresAtMs - SKEW_MS > Date.now()) return hit.token;

  const assertion = buildAssertion(key, scope);
  const r = await call<{ access_token?: string; expires_in?: number; error?: string; error_description?: string }>(log, "POST", key.token_uri ?? GOOGLE_TOKEN_URL, {
    // The assertion travels in the form body, which the request log never records.
    form: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion },
  });
  if (!r.ok || !r.json?.access_token) {
    const code = r.json?.error ?? "";
    const desc = r.json?.error_description ?? "";
    let why = desc || code || `HTTP ${r.status}`;
    let hint = "Check the service-account key in Settings → Ad accounts → Google Data Manager.";
    if (code === "invalid_grant" && /jwt|iat|exp|clock|early|late/i.test(desc)) {
      why = "Google rejected the signed request as out of time";
      hint = "This server's clock is off by more than a few minutes. Fix the system time, then press Test again.";
    } else if (code === "invalid_grant") {
      why = "Google rejected the service-account key";
      hint = "The key was probably deleted or the service account disabled. Create a new JSON key in Google Cloud → IAM & Admin → Service accounts → Keys and paste it here.";
    } else if (code === "unauthorized_client" || code === "invalid_client") {
      why = "Google didn't recognise this service account";
      hint = "Confirm the service account still exists in the Google Cloud project shown on this card, then paste a fresh JSON key.";
    } else if (/invalid_scope/i.test(code)) {
      why = "Google refused the Data Manager scope";
      hint = "Enable the Data Manager API in this Google Cloud project, then press Test again.";
    }
    throw new PlatformError(`Google service-account sign-in failed: ${why}`, r.status, hint);
  }
  const ttl = Number(r.json.expires_in);
  cache.set(ck, { token: r.json.access_token, expiresAtMs: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 3600) * 1000 });
  return r.json.access_token;
}
