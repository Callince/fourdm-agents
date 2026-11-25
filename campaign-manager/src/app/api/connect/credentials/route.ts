import { z } from "zod";
import { tenantRoute, body, query, bad } from "@/server/http";
import { audit } from "@/server/audit";
import { guard } from "@/server/connect/api";
import { KIND, credentialStatus, removeCredential, saveGoogleKey, saveMetaToken, saveWindsorKey } from "@/server/connect/creds";
import { APP_KIND, removeOAuthConnection, saveOAuthApp } from "@/server/connect/oauth";
import { tx } from "@/server/db";

const Input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("windsor"), api_key: z.string().min(8).max(200) }),
  z.object({ kind: z.literal("meta"), access_token: z.string().min(20).max(1000) }),
  z.object({ kind: z.literal("google"), service_account_json: z.string().min(50).max(20000) }),
  z.object({ kind: z.literal("oauth_app"), provider: z.enum(["google", "meta"]), client_id: z.string().min(4).max(300), client_secret: z.string().min(4).max(300) }),
]);

/**
 * Save a credential. Each one is checked with the provider BEFORE it is stored, goes straight into
 * the vault, and is never echoed back — the response is the masked status only.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  const result = await guard(async () => {
    if (input.kind === "windsor") return saveWindsorKey(auth.tenantId, input.api_key);
    if (input.kind === "meta") return saveMetaToken(auth.tenantId, input.access_token);
    if (input.kind === "google") return saveGoogleKey(auth.tenantId, input.service_account_json);
    await saveOAuthApp(auth.tenantId, input.provider, { client_id: input.client_id, client_secret: input.client_secret });
    return { ok: true, message: `${input.provider === "google" ? "Google OAuth client" : "Meta app"} saved. Register the redirect URI shown, then sign in.` };
  });
  await audit(null, auth, auth.tenantId, "connect.credential.save", input.kind === "oauth_app" ? `oauth_app_${input.provider}` : input.kind);
  return { ok: result.ok, message: result.message, credentials: await credentialStatus(auth.tenantId) };
}, { min: "admin" });

/** Remove a credential (?kind=windsor|meta|google|oauth_app_google|oauth_app_meta|oauth_google|oauth_meta). */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const kind = query(req).kind ?? "";
  if (kind === "windsor" || kind === "meta" || kind === "google") await removeCredential(auth.tenantId, KIND[kind]);
  else if (kind === "oauth_google" || kind === "oauth_meta") await removeOAuthConnection(auth.tenantId, kind === "oauth_google" ? "google" : "meta");
  else if (kind === "oauth_app_google" || kind === "oauth_app_meta") {
    const provider = kind === "oauth_app_google" ? "google" : "meta";
    await tx([auth.tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [auth.tenantId, APP_KIND[provider]]));
    await removeOAuthConnection(auth.tenantId, provider);
  } else throw bad("Unknown credential kind");
  await audit(null, auth, auth.tenantId, "connect.credential.remove", kind);
  return { ok: true, credentials: await credentialStatus(auth.tenantId) };
}, { min: "admin" });
