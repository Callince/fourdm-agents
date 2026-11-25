import { tenantRoute } from "@/server/http";
import { batchCsv } from "@/server/leads";

/** Scored leads as CSV: qualification, probability, band, top reasons, then every original column. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const { filename, csv } = await batchCsv(auth.tenantId, params.id);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"`, "cache-control": "no-store" } });
}, { min: "analyst" });
