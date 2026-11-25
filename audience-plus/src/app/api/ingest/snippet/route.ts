import { CNAME_TARGET } from "@/server/settings";
import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { selfOrigin } from "@/server/ingest/net";
import { MARKUP_HINTS, collectorBase, installSnippet, sameOriginRewrite, sdkUrl } from "@/sdk/snippet";
import { getExperienceSettings } from "@/server/behaviour/service";

/**
 * GET /api/ingest/snippet — the install snippet for the active brand, where it is served from, and
 * the DNS record that makes the identity cookie first-party (id.<brand domain> CNAME → this app).
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const t = await tx([auth.tenantId], (q) =>
    q.one<{ public_key: string; domain: string | null; cname_host: string | null; cname_status: string; slug: string }>(
      `select public_key, domain, cname_host, cname_status, slug from tenants where id = $1`,
      [auth.tenantId],
    ),
  );
  if (!t) throw notFound("Brand");
  const appOrigin = selfOrigin(req);
  const xp = await tx([auth.tenantId], (q) => getExperienceSettings(q, auth.tenantId));
  const siteOrigin = t.domain ? `https://${t.domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}` : null;
  const st = {
    publicKey: t.public_key, cnameHost: t.cname_host, cnameStatus: t.cname_status, appOrigin,
    sameOriginPath: xp.settings.sameOriginPath, siteOrigin,
  };
  const appHost = new URL(appOrigin).hostname;
  return {
    snippet: installSnippet(st),
    sdkUrl: sdkUrl(st),
    collectorBase: collectorBase(st),
    publicKey: t.public_key,
    domain: t.domain,
    cnameHost: t.cname_host,
    cnameStatus: t.cname_status,
    usingCname: collectorBase(st) !== appOrigin,
    sameOrigin: st.sameOriginPath && siteOrigin ? { path: st.sameOriginPath, rewrite: sameOriginRewrite(st) } : null,
    dnsRecord: t.cname_host ? { type: "CNAME", name: t.cname_host, value: CNAME_TARGET } : null,
    webhooks: {
      whatsapp: `${appOrigin}/api/ingest/webhook/whatsapp?key=${t.public_key}`,
      ivr: `${appOrigin}/api/ingest/webhook/ivr?key=${t.public_key}`,
      ads: `${appOrigin}/api/ingest/webhook/ads?key=${t.public_key}`,
      signatureHeader: "x-audience-signature: sha256=<hex HMAC-SHA256 of the raw body with the brand's webhook secret>",
    },
    demoSite: `${appOrigin}/demo/${t.slug}`,
    markup: MARKUP_HINTS,
  };
});
