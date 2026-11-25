import { query, tenantRoute, unprocessable } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { exportFlow } from "@/server/flow/report";

const TYPES = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf" } as const;

/** The desired flow and the website audit as a report: ?format=xlsx | pdf. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = query(req);
  const c = await activeCampaign(auth.tenantId, p.c);
  const format = p.format === "pdf" ? "pdf" : "xlsx";
  const r = await exportFlow(auth.tenantId, c, format);
  if (!r) throw unprocessable("There is no audience flow to export yet", "Design the flow on the Audience flow page first.");
  return new Response(new Uint8Array(r.bytes), {
    headers: {
      "content-type": TYPES[format],
      "content-disposition": `attachment; filename="${r.filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
      "cache-control": "no-store",
    },
  });
});
