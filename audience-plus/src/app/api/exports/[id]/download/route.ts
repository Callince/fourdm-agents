import { tenantRoute, clientIp, query } from "@/server/http";
import { downloadExport } from "@/server/exportaudience/service";

/**
 * Stream one export part as CSV. The signed token is single-use and expires 30 minutes after the
 * export was created; the bytes are generated here and never stored. Every download writes audit_log.
 */
export const GET = tenantRoute<{ id: string }>(
  async ({ auth, req, params }) => {
    const r = await downloadExport(auth.tenantId, params.id, query(req).t, { userId: auth.userId, email: auth.email }, clientIp(req));
    return new Response(new Uint8Array(r.bytes), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${r.filename}"`,
        "content-length": String(r.bytes.length),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-audience-rows": String(r.rows),
        "x-audience-sha256": r.sha256,
        ...(r.drift ? { "x-audience-regenerated": "segment-changed" } : {}),
      },
    });
  },
  { min: "analyst" },
);
