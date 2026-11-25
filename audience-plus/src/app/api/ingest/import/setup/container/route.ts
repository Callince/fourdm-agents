import { tenantRoute, notFound, ApiError } from "@/server/http";
import { tx } from "@/server/db";
import { selfOrigin } from "@/server/ingest/net";
import { CONTAINER_EXPORT, containerExportJson, containerFilename, gtmTag } from "@/server/ingest/notag/gtm";

/**
 * GET /api/ingest/import/setup/container — the GTM container export file for this brand.
 * Downloaded, then imported with GTM → Admin → Import Container → Merge.
 *
 * It contains the brand's public key and the collector host and nothing else: no webhook secret, no
 * credential, nothing that is not already public in the page source once the tag is live.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  if (!CONTAINER_EXPORT.verified) {
    throw new ApiError(503, "container_unavailable", "The GTM import file is not available", "Use the snippet and the click-path instead — they do exactly the same thing.");
  }
  const t = await tx([auth.tenantId], (q) =>
    q.one<{ public_key: string; name: string; slug: string; cname_host: string | null; cname_status: string }>(
      `select public_key, name, slug, cname_host, cname_status from tenants where id = $1`,
      [auth.tenantId],
    ),
  );
  if (!t) throw notFound("Brand");
  const tag = gtmTag({ publicKey: t.public_key, cnameHost: t.cname_host, cnameStatus: t.cname_status, appOrigin: selfOrigin(req) }, t.name);
  return new Response(containerExportJson(tag, t.name), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${containerFilename(t.slug)}"`,
      "cache-control": "no-store",
    },
  });
});
