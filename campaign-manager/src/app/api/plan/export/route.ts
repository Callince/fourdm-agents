import { query, tenantRoute, unprocessable } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { exportPlan, planItems } from "@/server/plan";

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  if (!(await planItems(auth.tenantId, c.id)).length) throw unprocessable("There is no media plan to export yet", "Run the campaign builder through to the Campaign architect first.");
  const { bytes, filename } = await exportPlan(auth.tenantId, c);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "cache-control": "no-store",
    },
  });
});
