import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { listExports } from "@/server/exports";

/** The files stored for the active brief. Modules register theirs with `saveExport` (src/server/exports.ts). */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return { files: await listExports(auth.tenantId, c.id) };
});
