import { z } from "zod";
import { tenantRoute, body, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { selfOrigin } from "@/server/ingest/net";
import { COLLECTION_MODES, MODE_BODY, MODE_LABEL, modeState, setCollectionMode } from "@/server/ingest/notag/mode";
import { gtmPayload } from "@/server/ingest/notag/gtm";
import { edgePayload } from "@/server/ingest/notag/edge";

/**
 * GET  /api/ingest/import/setup — everything the "No site access" section of Settings → Install
 *      needs in one call: the collection mode, the honest capability matrix, the GTM tag + click-path
 *      + consent guidance, the edge/proxy configs, and the CSV / server-to-server contracts.
 * POST /api/ingest/import/setup — { mode } to change how this brand collects.
 */

type T = { public_key: string; webhook_secret: string; name: string; slug: string; domain: string | null; cname_host: string | null; cname_status: string };

async function tenantRow(tenantId: string) {
  const t = await tx([tenantId], (q) =>
    q.one<T>(`select public_key, webhook_secret, name, slug, domain, cname_host, cname_status from tenants where id = $1`, [tenantId]),
  );
  if (!t) throw notFound("Brand");
  return t;
}

export const GET = tenantRoute(async ({ auth, req }) => {
  const t = await tenantRow(auth.tenantId);
  const appOrigin = selfOrigin(req);
  const st = { publicKey: t.public_key, cnameHost: t.cname_host, cnameStatus: t.cname_status, appOrigin };
  const proxyHost = `collect.${t.domain ?? "your-domain.com"}`.toLowerCase();

  return {
    modes: COLLECTION_MODES.map((m) => ({ key: m, label: MODE_LABEL[m], body: MODE_BODY[m] })),
    state: await modeState(auth.tenantId),
    gtm: gtmPayload(st, t.name, t.slug),
    edge: edgePayload({ proxyHost, upstream: appOrigin, publicKey: t.public_key, domain: t.domain }, appOrigin),
    serverEvents: {
      url: `${appOrigin}/api/ingest/import/events?key=${t.public_key}`,
      signatureHeader: "x-audience-signature: sha256=<hex HMAC-SHA256 of the raw body with this brand's webhook secret>",
      secretHint: auth.tenantRole === "admin" ? `${t.webhook_secret.slice(0, 8)}…` : "visible to admins",
      maxEvents: 500,
      maxBytes: 262144,
      backfillDays: 400,
      example: {
        notice_version: 0,
        consent_source: "checkout, step 3",
        events: [
          {
            idempotency_key: "order-8841-view",
            type: "product_view",
            ts: "2026-09-20T10:04:00Z",
            url: "https://example.com/models/volt-x",
            payload: { product: "Volt X" },
            identity: { phone: "+919876543210" },
            consent: { analytics: true, marketing: false },
          },
        ],
      },
    },
    csv: {
      customers: {
        endpoint: "/api/ingest/import/customers",
        header: "phone,email,name,city,region,pincode,product,source,marketing_consent,analytics_consent,lead_followup_consent,consent_at,first_seen,external_id",
        required: ["phone or email", "marketing_consent (the column must be mapped)"],
        maxRows: 10000,
      },
      leads: {
        endpoint: "/api/ingest/import/leads",
        header: "name,phone,email,model,city,region,pincode,source,created_at,lead_followup_consent,marketing_consent,message,utm_source,utm_campaign,external_id",
        required: ["phone or email", "lead_followup_consent (the column must be mapped)"],
        maxRows: 5000,
      },
    },
  };
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const { mode } = await body(req, z.object({ mode: z.enum(COLLECTION_MODES) }));
  await setCollectionMode(auth.tenantId, mode);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "ingest.collection_mode", mode, { mode }));
  return { mode, state: await modeState(auth.tenantId) };
}, { min: "admin" });
