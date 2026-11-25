import { tenantRoute, query, bad } from "@/server/http";
import { attention } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/attention?path&days&channel&device — reach × read depth per tagged section. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qs = query(req);
  if (!qs.path || qs.path.length > 200) throw bad("Pick a page", "Pass ?path=/your/page/template");
  return attention(auth.tenantId, qs.path, filtersFrom(qs));
});
