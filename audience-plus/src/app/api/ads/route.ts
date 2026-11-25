import { tenantRoute } from "@/server/http";
import { adsSettings, getApp, listConnections, redirectUri, type GoogleApp, type MetaApp } from "@/server/oauth";
import { windsorKey } from "@/server/windsor";
import { tx } from "@/server/db";

const mask = (s?: string) => (s ? `${s.slice(0, 6)}…${s.slice(-4)}` : null);

/** Everything the Ad accounts panel needs. Never returns secrets. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const [g, m] = await Promise.all([getApp<GoogleApp>(auth.agencyId, "google"), getApp<MetaApp>(auth.agencyId, "meta")]);
  const origin = req.headers.get("origin") || req.nextUrl.origin;
  const manual = await tx([auth.tenantId], (q) => q.q<{ kind: string; status: string }>(`select kind, status from credentials where tenant_id = $1 and kind in ('google_ads','meta_ads','windsor')`, [auth.tenantId]));
  return {
    apps: {
      google: g ? { configured: true, clientId: mask(g.client_id), developerToken: !!g.developer_token, apiVersion: g.api_version ?? null } : { configured: false },
      meta: m ? { configured: true, appId: m.app_id, graphVersion: m.graph_version ?? null } : { configured: false },
    },
    redirectUris: { google: redirectUri(origin, "google"), meta: redirectUri(origin, "meta") },
    connections: await listConnections(auth.tenantId),
    selection: await adsSettings(auth.tenantId),
    manual: Object.fromEntries(manual.map((c) => [c.kind, c.status])),
    windsor: { keySaved: !!(await windsorKey(auth.tenantId)) },
    canManageAgency: auth.role === "agency_admin",
  };
});
