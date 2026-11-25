import { z } from "zod";
import { authed, body, bad, forbidden } from "@/server/http";
import { deleteApp, getApp, saveApp, type GoogleApp, type MetaApp } from "@/server/oauth";
import { audit } from "@/server/audit";

const G = z.object({ client_id: z.string().trim().min(10, "Paste the OAuth client ID"), client_secret: z.string().trim().optional(), developer_token: z.string().trim().optional() });
const M = z.object({ app_id: z.string().trim().regex(/^\d{6,}$/, "The Meta app ID is numeric"), app_secret: z.string().trim().optional() });

/**
 * Agency-level OAuth apps: one Google Cloud OAuth client and one Meta app.
 *
 * `developer_token` is optional and never gates a save. Google retired developer tokens on
 * 9 September 2026 — Google Ads API access level now belongs to the Cloud project — so a new
 * agency has no way to get one. A token saved before then is kept and still sent on the legacy
 * Google Ads API path; everything downstream tolerates an empty string.
 */
export const PUT = authed<{ provider: string }>(async ({ req, auth, params }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can configure the agency's OAuth apps");
  if (params.provider === "google") {
    const v = await body(req, G);
    const cur = await getApp<GoogleApp>(auth.agencyId, "google");
    const app: GoogleApp = { client_id: v.client_id, client_secret: v.client_secret || cur?.client_secret || "", developer_token: v.developer_token || cur?.developer_token || "", api_version: cur?.api_version };
    if (!app.client_secret) throw bad("The OAuth client secret is required", "Google won't turn a sign-in into a usable token without it. Copy it from Google Cloud → APIs & Services → Credentials.", { client_secret: "Required" });
    await saveApp(auth.agencyId, "google", app);
  } else if (params.provider === "meta") {
    const v = await body(req, M);
    const cur = await getApp<MetaApp>(auth.agencyId, "meta");
    const app: MetaApp = { app_id: v.app_id, app_secret: v.app_secret || cur?.app_secret || "", graph_version: cur?.graph_version };
    if (!app.app_secret) throw bad("The app secret is required", undefined, { app_secret: "Required" });
    await saveApp(auth.agencyId, "meta", app);
  } else throw bad("Unknown provider");
  await audit(null, auth, auth.tenantId, `agency_app.${params.provider}.save`, params.provider);
  return { ok: true };
});

export const DELETE = authed<{ provider: string }>(async ({ auth, params }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can remove the agency's OAuth apps");
  if (params.provider !== "google" && params.provider !== "meta") throw bad("Unknown provider");
  await deleteApp(auth.agencyId, params.provider);
  await audit(null, auth, auth.tenantId, `agency_app.${params.provider}.delete`, params.provider);
  return { ok: true };
});
