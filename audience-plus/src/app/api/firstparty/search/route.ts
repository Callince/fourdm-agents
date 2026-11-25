import { tenantRoute, query } from "@/server/http";
import { searchOverview } from "@/server/firstparty/queries";

export const GET = tenantRoute(async ({ auth, req }) =>
  searchOverview(auth.tenantId, Math.min(365, Math.max(1, Number(query(req).days) || 90))));
