import { z } from "zod";
import { tenantRoute, body, query, bad } from "@/server/http";
import { audit } from "@/server/audit";
import { guard } from "@/server/connect/api";
import { KIND, credentialStatus, removeCredential, saveGoogleKey, saveProviderKey, saveWindsorKey } from "@/server/connect/creds";
import { APP_KIND, removeOAuthConnection, saveOAuthApp } from "@/server/connect/oauth";
import { verifyConnection } from "@/server/connect/verify";
import { deleteConnection } from "@/server/connect/store";
import { clearProviderStatusCache } from "@/server/providers";
import { tx } from "@/server/db";

const Input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("windsor"), api_key: z.string().min(8).max(200) }),
  z.object({ kind: z.literal("google"), service_account_json: z.string().min(50).max(20000) }),
  z.object({ kind: z.literal("oauth_app"), provider: z.literal("google"), client_id: z.string().min(4).max(300), client_secret: z.string().min(4).max(300) }),
  z.object({ kind: z.literal("key"), provider: z.enum(["dataforseo", "apify", "instagram", "youtube"]), login: z.string().max(200).optional(), value: z.string().min(4).max(4000) }),
]);

/**
 * Save a credential. It goes straight into the vault and is never echoed back — the response is the
 * non-secret status only. Windsor and Google keys are checked with the provider BEFORE they are
 * stored; a tool key is stored and then checked (key accepted; for paid tools the credit left and whether it covers a run),
 * and the result is shown on its card.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  const result = await guard(async () => {
    if (input.kind === "windsor") return saveWindsorKey(auth.tenantId, input.api_key);
    if (input.kind === "google") return saveGoogleKey(auth.tenantId, input.service_account_json);
    if (input.kind === "key") {
      await saveProviderKey(auth.tenantId, input.provider, { login: input.login, value: input.value });
      clearProviderStatusCache();
      const c = await verifyConnection(auth.tenantId, input.provider);
      return { ok: c.status === "ready", message: c.check_result?.message ?? "Saved.", next: c.check_result?.next ?? null };
    }
    await saveOAuthApp(auth.tenantId, input.provider, { client_id: input.client_id, client_secret: input.client_secret });
    return { ok: true, message: "Google OAuth client saved. Register the redirect URI shown, then sign in." };
  });
  await audit(null, auth, auth.tenantId, "connect.credential.save", input.kind === "oauth_app" ? "oauth_app_google" : input.kind === "key" ? input.provider : input.kind);
  return { ...result, credentials: await credentialStatus(auth.tenantId) };
}, { min: "admin" });

/** Remove a credential (?kind=windsor|google|oauth_app_google|oauth_google|dataforseo|apify|instagram|youtube). */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const kind = query(req).kind ?? "";
  if (kind === "windsor" || kind === "google") await removeCredential(auth.tenantId, KIND[kind]);
  else if (kind === "dataforseo" || kind === "apify" || kind === "instagram" || kind === "youtube") {
    await removeCredential(auth.tenantId, KIND[kind]);
    await deleteConnection(auth.tenantId, kind);
    clearProviderStatusCache();
  } else if (kind === "oauth_google") await removeOAuthConnection(auth.tenantId, "google");
  else if (kind === "oauth_app_google") {
    await tx([auth.tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [auth.tenantId, APP_KIND.google]));
    await removeOAuthConnection(auth.tenantId, "google");
  } else throw bad("Unknown credential kind");
  await audit(null, auth, auth.tenantId, "connect.credential.remove", kind);
  return { ok: true, credentials: await credentialStatus(auth.tenantId) };
}, { min: "admin" });
