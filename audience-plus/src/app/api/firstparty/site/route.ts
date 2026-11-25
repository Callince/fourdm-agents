import { tenantRoute, query } from "@/server/http";
import { siteOverview } from "@/server/firstparty/queries";

export const GET = tenantRoute(async ({ auth, req }) =>
  siteOverview(auth.tenantId, Math.min(365, Math.max(1, Number(query(req).days) || 90))));
