import { tenantRoute, query } from "@/server/http";
import { overview } from "@/server/overview";

export const GET = tenantRoute(async ({ auth, req }) => {
  const days = Math.min(365, Math.max(1, Number(query(req).days) || 30));
  return overview(auth.tenantId, days);
});
